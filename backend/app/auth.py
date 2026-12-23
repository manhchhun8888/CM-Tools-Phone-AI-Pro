from __future__ import annotations

import base64
import hashlib
import json
import secrets
from datetime import datetime, timedelta, timezone
from typing import Optional

import httpx
import jwt
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from fastapi import Header, HTTPException

from .config import settings
from .db import get_db


def _b64url_encode(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _get_ed25519_keys() -> tuple[Ed25519PrivateKey, str]:
    key_path = settings.ED25519_PRIVATE_KEY_FILE
    if key_path.exists():
        priv = serialization.load_pem_private_key(key_path.read_bytes(), password=None)
        if not isinstance(priv, Ed25519PrivateKey):
            raise RuntimeError("Invalid Ed25519 key")
    else:
        priv = Ed25519PrivateKey.generate()
        pem = priv.private_bytes(
            encoding=serialization.Encoding.PEM,
            format=serialization.PrivateFormat.PKCS8,
            encryption_algorithm=serialization.NoEncryption(),
        )
        key_path.write_bytes(pem)

    raw_pub = priv.public_key().public_bytes(
        encoding=serialization.Encoding.Raw,
        format=serialization.PublicFormat.Raw,
    )
    return priv, base64.b64encode(raw_pub).decode("ascii")


def get_offline_public_key_b64() -> str:
    _, pub_b64 = _get_ed25519_keys()
    return pub_b64


def compute_device_hash(device_id: str) -> str:
    return hashlib.sha256(f"{settings.DEVICE_PEPPER}:{device_id}".encode("utf-8")).hexdigest()


def compute_ip_hash(ip_addr: str) -> str:
    return hashlib.sha256(f"{settings.DEVICE_PEPPER}:{ip_addr or 'unknown'}".encode("utf-8")).hexdigest()


def _log_activation(conn, key_id: str, device_hash: Optional[str], ip_hash: Optional[str], action: str) -> None:
    conn.execute(
        "INSERT INTO activation_logs (key_id, device_hash, ip_hash, action, timestamp) VALUES (?, ?, ?, ?, ?)",
        (key_id, device_hash, ip_hash, action, datetime.now(timezone.utc).isoformat()),
    )


def create_access_token(email: str, name: str, provider: str) -> str:
    payload = {
        "typ": "user",
        "sub": email,
        "name": name,
        "provider": provider,
        "exp": datetime.now(timezone.utc) + timedelta(days=30),
    }
    return jwt.encode(payload, settings.SECRET_KEY, algorithm="HS256")


def issue_device_token(key_id: str, device_hash: str, token_version: int, email: str = "") -> str:
    payload = {
        "typ": "device",
        "sub": email,
        "key_id": key_id,
        "device_hash": device_hash,
        "ver": token_version,
        "exp": datetime.now(timezone.utc) + timedelta(seconds=settings.DEVICE_TOKEN_TTL_SECONDS),
    }
    return jwt.encode(payload, settings.SECRET_KEY, algorithm="HS256")


def issue_offline_grace_token(
    key_id: str,
    device_hash: str,
    expires_at: Optional[str],
    lifetime: bool,
) -> str:
    priv, _ = _get_ed25519_keys()
    grace_exp = int((datetime.now(timezone.utc) + timedelta(seconds=settings.OFFLINE_GRACE_TTL_SECONDS)).timestamp())
    if not lifetime and expires_at:
        key_exp_ts = int(datetime.fromisoformat(expires_at).timestamp())
        grace_exp = min(grace_exp, key_exp_ts)
    body = {
        "key_id": key_id,
        "device_hash": device_hash,
        "exp": grace_exp,
        "lifetime": lifetime,
    }
    payload_b64 = _b64url_encode(json.dumps(body, separators=(",", ":")).encode("utf-8"))
    sig = priv.sign(payload_b64.encode("ascii"))
    return f"{payload_b64}.{_b64url_encode(sig)}"


def verify_token(authorization: Optional[str] = Header(default=None)) -> dict:
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="សូមចូលគណនីជាមុនសិន")
    token = authorization.split(" ", 1)[1].strip()
    try:
        return jwt.decode(token, settings.SECRET_KEY, algorithms=["HS256"])
    except jwt.PyJWTError as exc:
        raise HTTPException(status_code=401, detail="Session ផុតកំណត់ សូមចូលគណនីម្តងទៀត") from exc


def verify_device_access(authorization: Optional[str] = Header(default=None)) -> dict:
    """Verify device_token + device_hash + live key status/token_version on every protected route."""
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="ត្រូវការ Device Token ដើម្បីប្រើប្រាស់")
    token = authorization.split(" ", 1)[1].strip()
    try:
        payload = jwt.decode(token, settings.SECRET_KEY, algorithms=["HS256"])
    except jwt.PyJWTError as exc:
        raise HTTPException(status_code=401, detail="Device Token ផុតកំណត់ សូមផ្ទៀងផ្ទាត់ Key ម្តងទៀត") from exc

    if payload.get("typ") != "device":
        raise HTTPException(status_code=401, detail="សូម Activate Key ជាមួយឧបករណ៍នេះជាមុនសិន")

    key_id = payload.get("key_id", "")
    dev_hash = payload.get("device_hash", "")
    ver = int(payload.get("ver", 0))

    with get_db() as conn:
        row = conn.execute("SELECT * FROM license_keys WHERE key_id = ?", (key_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=403, detail="រកមិនឃើញ Key នេះទេ")
        if row["status"] == "revoked":
            raise HTTPException(status_code=403, detail="Key នេះត្រូវបានបិទ (Revoked) ដោយ Admin")
        if int(row["token_version"]) != ver or not row["device_hash"] or row["device_hash"] != dev_hash:
            raise HTTPException(status_code=403, detail="ឧបករណ៍ត្រូវបានផ្លាស់ប្តូរ ឬ Reset ដោយ Admin សូម Activate ម្តងទៀត")

        now = datetime.now(timezone.utc)
        if not row["lifetime"] and row["expires_at"]:
            exp_dt = datetime.fromisoformat(row["expires_at"])
            if exp_dt <= now:
                conn.execute("UPDATE license_keys SET status = 'expired' WHERE key_id = ?", (key_id,))
                raise HTTPException(status_code=403, detail="Key ដំណើរការនេះបានផុតកំណត់ហើយ")

        conn.execute("UPDATE license_keys SET last_seen_at = ? WHERE key_id = ?", (now.isoformat(), key_id))
        return {
            "sub": payload.get("sub") or row["bound_email"] or "",
            "key_id": key_id,
            "device_hash": dev_hash,
        }


def verify_admin(x_admin_secret: Optional[str] = Header(default=None)) -> bool:
    if not x_admin_secret or x_admin_secret != settings.ADMIN_SECRET:
        raise HTTPException(status_code=403, detail="មានតែ Admin ប៉ុណ្ណោះដែលមានសិទ្ធិ")
    return True


def sign_in_social(
    email: str,
    name: str,
    provider: str = "google",
    avatar_url: str = "",
    google_access_token: str = "",
    device_id: str = "",
) -> dict:
    if google_access_token:
        resp = httpx.get(
            "https://www.googleapis.com/oauth2/v3/userinfo",
            headers={"Authorization": f"Bearer {google_access_token}"},
            timeout=10.0,
        )
        if resp.status_code != 200:
            raise HTTPException(status_code=401, detail="Google token មិនត្រឹមត្រូវទេ")
        g_info = resp.json()
        email = g_info.get("email", email)
        name = g_info.get("name", name)
        avatar_url = g_info.get("picture", avatar_url)

    email_norm = email.strip().lower()
    if not email_norm or "@" not in email_norm:
        raise HTTPException(status_code=400, detail="សូមបញ្ចូលគណនី Gmail ឱ្យបានត្រឹមត្រូវ")

    now_iso = datetime.now(timezone.utc).isoformat()
    display_name = name or email_norm.split("@")[0]

    with get_db() as conn:
        conn.execute(
            """
            INSERT INTO users (email, name, provider, avatar_url, updated_at)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(email) DO UPDATE SET
                name = excluded.name,
                provider = excluded.provider,
                avatar_url = COALESCE(NULLIF(excluded.avatar_url, ''), users.avatar_url),
                updated_at = excluded.updated_at
            """,
            (email_norm, display_name, provider, avatar_url, now_iso),
        )
        row = conn.execute("SELECT * FROM users WHERE email = ?", (email_norm,)).fetchone()
        user_obj = {
            "email": row["email"],
            "name": row["name"],
            "provider": row["provider"],
            "avatar_url": row["avatar_url"],
        }

    token = create_access_token(email_norm, display_name, provider)
    license_info = get_license_status(email_norm)
    extra_tokens: dict = {}

    if device_id.strip():
        dev_hash = compute_device_hash(device_id.strip())
        with get_db() as conn:
            krow = conn.execute(
                """
                SELECT * FROM license_keys
                WHERE device_hash = ? AND status = 'active' AND (bound_email = ? OR bound_email IS NULL OR bound_email = '')
                ORDER BY bound_at DESC LIMIT 1
                """,
                (dev_hash, email_norm),
            ).fetchone()
            if krow:
                lic_fmt = _format_license_info(krow)
                if lic_fmt["unlocked"]:
                    conn.execute(
                        "UPDATE license_keys SET last_seen_at = ? WHERE key_id = ?",
                        (now_iso, krow["key_id"]),
                    )
                    license_info = lic_fmt
                    extra_tokens = {
                        "device_token": issue_device_token(
                            krow["key_id"], dev_hash, int(krow["token_version"] or 1)
                        ),
                        "offline_grace_token": issue_offline_grace_token(
                            krow["key_id"], dev_hash, krow["expires_at"]
                        ),
                        "public_key": get_ed25519_public_b64(),
                    }

    return {
        "access_token": token,
        "user": user_obj,
        "license": license_info,
        **extra_tokens,
    }


def _compute_duration_delta(
    hours_valid: int = 0,
    days_valid: int = 0,
    months_valid: int = 0,
    years_valid: int = 0,
) -> timedelta:
    total_days = days_valid + (months_valid * 30) + (years_valid * 365)
    return timedelta(hours=hours_valid, days=total_days)


def _format_license_row(row) -> dict:
    if not row:
        return {
            "unlocked": False,
            "lifetime": False,
            "remaining_days": 0,
            "remaining_label": "មិនទាន់មាន Key",
            "expires_at": None,
            "key": None,
        }

    if row["status"] == "revoked":
        return {
            "unlocked": False,
            "lifetime": bool(row["lifetime"]),
            "remaining_days": 0,
            "remaining_label": "ត្រូវបានបិទ (Revoked)",
            "expires_at": None,
            "key": row["key_id"],
            "status": "revoked",
        }

    if row["lifetime"]:
        return {
            "unlocked": True,
            "lifetime": True,
            "remaining_days": 99999,
            "remaining_label": "ប្រើបានរៀងរហូត (Lifetime)",
            "expires_at": "Lifetime",
            "key": row["key_id"],
            "plan": row["plan"],
            "status": row["status"],
        }

    expires_at = datetime.fromisoformat(row["expires_at"])
    now = datetime.now(timezone.utc)
    if expires_at <= now or row["status"] == "expired":
        return {
            "unlocked": False,
            "lifetime": False,
            "remaining_days": 0,
            "remaining_label": "ផុតកំណត់",
            "expires_at": expires_at.strftime("%d/%m/%Y %H:%M"),
            "key": row["key_id"],
            "status": "expired",
        }

    diff = expires_at - now
    total_hours = int(diff.total_seconds() // 3600)
    remaining_days = diff.days
    if remaining_days < 1:
        label = f"នៅសល់ {max(1, total_hours)} ម៉ោង ({expires_at.strftime('%H:%M %d/%m/%Y')})"
    else:
        label = f"នៅសល់ {remaining_days} ថ្ងៃ ({expires_at.strftime('%d/%m/%Y')})"

    return {
        "unlocked": True,
        "lifetime": False,
        "remaining_days": remaining_days,
        "remaining_label": label,
        "expires_at": expires_at.strftime("%d/%m/%Y"),
        "key": row["key_id"],
        "plan": row["plan"],
        "status": row["status"],
    }


def activate_key_for_device(
    key: str,
    device_id: str,
    platform: str = "web",
    device_label: str = "",
    email: str = "",
    client_ip: str = "",
) -> dict:
    clean_key = key.strip().upper()
    if not clean_key or not device_id.strip():
        raise HTTPException(status_code=400, detail="សូមបញ្ចូល Key និង Device ID ឱ្យបានត្រឹមត្រូវ")

    dev_hash = compute_device_hash(device_id.strip())
    ip_hash = compute_ip_hash(client_ip)
    now = datetime.now(timezone.utc)
    now_iso = now.isoformat()

    with get_db() as conn:
        row = conn.execute("SELECT * FROM license_keys WHERE key_id = ?", (clean_key,)).fetchone()
        if not row:
            raise HTTPException(status_code=400, detail="Key ដំណើរការមិនត្រឹមត្រូវទេ។ សូមទាក់ទង Admin។")

        if row["status"] == "revoked":
            raise HTTPException(status_code=403, detail="Key នេះត្រូវបានបិទ (Revoked) ដោយ Admin។")

        is_lifetime = bool(row["lifetime"])
        expires_at_str = row["expires_at"]
        if not is_lifetime and expires_at_str:
            if datetime.fromisoformat(expires_at_str) <= now:
                conn.execute("UPDATE license_keys SET status = 'expired' WHERE key_id = ?", (clean_key,))
                raise HTTPException(status_code=403, detail="Key ដំណើរការនេះបានផុតកំណត់ហើយ។")

        existing_dev = row["device_hash"]
        if not existing_dev:
            # First-time bind to this device
            if not is_lifetime and not expires_at_str:
                delta = _compute_duration_delta(
                    row["hours_valid"], row["days_valid"], row["months_valid"], row["years_valid"]
                )
                if delta.total_seconds() <= 0:
                    delta = timedelta(days=30)
                expires_at_str = (now + delta).isoformat()

            bound_email = (email.strip().lower() if email else None) or row["bound_email"]
            conn.execute(
                """
                UPDATE license_keys
                SET device_hash = ?, device_platform = ?, device_label = ?,
                    bound_at = ?, last_seen_at = ?, bound_email = ?, expires_at = ?
                WHERE key_id = ?
                """,
                (dev_hash, platform, device_label, now_iso, now_iso, bound_email, expires_at_str, clean_key),
            )
            _log_activation(conn, clean_key, dev_hash, ip_hash, "bind")
        elif existing_dev == dev_hash:
            # Same device re-activating / refreshing token
            bound_email = (email.strip().lower() if email else None) or row["bound_email"]
            conn.execute(
                """
                UPDATE license_keys
                SET last_seen_at = ?, device_platform = COALESCE(NULLIF(?, ''), device_platform),
                    device_label = COALESCE(NULLIF(?, ''), device_label),
                    bound_email = COALESCE(?, bound_email)
                WHERE key_id = ?
                """,
                (now_iso, platform, device_label, bound_email, clean_key),
            )
            _log_activation(conn, clean_key, dev_hash, ip_hash, "verify_ok")
        else:
            # Strict 1-Key = 1-Device mismatch
            _log_activation(conn, clean_key, dev_hash, ip_hash, "mismatch_blocked")
            conn.commit()
            raise HTTPException(
                status_code=409,
                detail={
                    "error": "DEVICE_MISMATCH",
                    "message": "Key is already bound to another device.",
                },
            )

        if email and email.strip():
            email_norm = email.strip().lower()
            conn.execute(
                """
                INSERT INTO users (email, name, provider, active_key, updated_at)
                VALUES (?, ?, 'google', ?, ?)
                ON CONFLICT(email) DO UPDATE SET active_key = excluded.active_key, updated_at = excluded.updated_at
                """,
                (email_norm, email_norm.split("@")[0], clean_key, now_iso),
            )

        updated = conn.execute("SELECT * FROM license_keys WHERE key_id = ?", (clean_key,)).fetchone()
        lic_info = _format_license_row(updated)
        dev_token = issue_device_token(
            clean_key, dev_hash, int(updated["token_version"]), updated["bound_email"] or ""
        )
        grace_token = issue_offline_grace_token(clean_key, dev_hash, updated["expires_at"], is_lifetime)

    return {
        "unlocked": True,
        "key_id": clean_key,
        "device_hash": dev_hash,
        "device_token": dev_token,
        "offline_grace_token": grace_token,
        "public_key": get_offline_public_key_b64(),
        "license": lic_info,
    }


def get_license_status(email: str) -> dict:
    email_norm = email.strip().lower()
    with get_db() as conn:
        u = conn.execute("SELECT active_key FROM users WHERE email = ?", (email_norm,)).fetchone()
        if not u or not u["active_key"]:
            return _format_license_row(None)
        row = conn.execute("SELECT * FROM license_keys WHERE key_id = ?", (u["active_key"],)).fetchone()
        return _format_license_row(row)


def get_license_status_by_key(key_id: str) -> dict:
    with get_db() as conn:
        row = conn.execute("SELECT * FROM license_keys WHERE key_id = ?", (key_id,)).fetchone()
        return _format_license_row(row)


def list_saved_accounts() -> list[dict]:
    with get_db() as conn:
        rows = conn.execute("SELECT * FROM users ORDER BY updated_at DESC").fetchall()
        accounts = []
        for u in rows:
            lic = get_license_status(u["email"])
            accounts.append({
                "email": u["email"],
                "name": u["name"],
                "provider": u["provider"],
                "avatar_url": u["avatar_url"],
                "unlocked": lic.get("unlocked", False),
                "remaining_label": lic.get("remaining_label", ""),
            })
        return accounts


def remove_saved_account(email: str) -> bool:
    email_norm = email.strip().lower()
    with get_db() as conn:
        cur = conn.execute("DELETE FROM users WHERE email = ?", (email_norm,))
        return cur.rowcount > 0


def generate_admin_key(
    hours_valid: int = 0,
    days_valid: int = 0,
    months_valid: int = 0,
    years_valid: int = 0,
    lifetime: bool = False,
    plan: str = "CM Tools AI Pro",
) -> str:
    if lifetime:
        tag = "LIFE"
    elif years_valid > 0:
        tag = f"{years_valid}Y"
    elif months_valid > 0:
        tag = f"{months_valid}M"
    elif days_valid > 0:
        tag = f"{days_valid}D"
    else:
        hours_valid = max(1, hours_valid)
        tag = f"{hours_valid}H"

    new_key = f"CM-{secrets.token_hex(3).upper()}-{tag}"
    now = datetime.now(timezone.utc)
    delta = _compute_duration_delta(hours_valid, days_valid, months_valid, years_valid)
    expires_at = None if lifetime else (now + delta).isoformat()

    with get_db() as conn:
        conn.execute(
            """
            INSERT INTO license_keys (
                key_id, plan, lifetime, hours_valid, days_valid, months_valid, years_valid,
                status, created_at, expires_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)
            """,
            (
                new_key,
                f"{plan} ({tag})",
                1 if lifetime else 0,
                hours_valid,
                days_valid,
                months_valid,
                years_valid,
                now.isoformat(),
                expires_at,
            ),
        )
    return new_key


def admin_unbind_key(key_id: str, client_ip: str = "") -> dict:
    clean_key = key_id.strip().upper()
    with get_db() as conn:
        row = conn.execute("SELECT * FROM license_keys WHERE key_id = ?", (clean_key,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="រកមិនឃើញ Key នេះទេ")
        conn.execute(
            """
            UPDATE license_keys
            SET device_hash = NULL, device_platform = NULL, device_label = NULL,
                bound_at = NULL, token_version = token_version + 1
            WHERE key_id = ?
            """,
            (clean_key,),
        )
        _log_activation(conn, clean_key, row["device_hash"], compute_ip_hash(client_ip), "unbind")
    return {"unbound": True, "key_id": clean_key}


def admin_revoke_key(key_id: str, client_ip: str = "") -> dict:
    clean_key = key_id.strip().upper()
    with get_db() as conn:
        row = conn.execute("SELECT * FROM license_keys WHERE key_id = ?", (clean_key,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="រកមិនឃើញ Key នេះទេ")
        conn.execute(
            "UPDATE license_keys SET status = 'revoked', token_version = token_version + 1 WHERE key_id = ?",
            (clean_key,),
        )
        _log_activation(conn, clean_key, row["device_hash"], compute_ip_hash(client_ip), "revoke")
    return {"revoked": True, "key_id": clean_key}


def admin_delete_key(key_id: str, client_ip: str = "") -> dict:
    clean_key = key_id.strip().upper()
    with get_db() as conn:
        row = conn.execute("SELECT * FROM license_keys WHERE key_id = ?", (clean_key,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="រកមិនឃើញ Key នេះទេ")
        conn.execute("UPDATE users SET active_key = NULL WHERE active_key = ?", (clean_key,))
        conn.execute("DELETE FROM license_keys WHERE key_id = ?", (clean_key,))
        _log_activation(conn, clean_key, row["device_hash"], compute_ip_hash(client_ip), "delete")
    return {"deleted": True, "key_id": clean_key}


def admin_list_keys_and_logs() -> dict:
    with get_db() as conn:
        key_rows = conn.execute("SELECT * FROM license_keys ORDER BY created_at DESC").fetchall()
        log_rows = conn.execute("SELECT * FROM activation_logs ORDER BY id DESC LIMIT 50").fetchall()
        keys = {}
        for r in key_rows:
            keys[r["key_id"]] = {
                "key_id": r["key_id"],
                "plan": r["plan"],
                "lifetime": bool(r["lifetime"]),
                "bound_email": r["bound_email"],
                "bound": bool(r["device_hash"]),
                "device_platform": r["device_platform"],
                "device_label": r["device_label"],
                "bound_at": r["bound_at"],
                "last_seen_at": r["last_seen_at"],
                "status": r["status"],
                "expires_at": r["expires_at"],
            }
        logs = [dict(l) for l in log_rows]
        return {"keys": keys, "logs": logs}
