from fastapi.testclient import TestClient

from app.config import settings
from app.db import get_db
from app.main import app


client = TestClient(app)


def _generate_key(days_valid: int = 30) -> str:
    res = client.post(
        "/api/license/generate",
        json={"days_valid": days_valid},
        headers={"X-Admin-Secret": settings.ADMIN_SECRET},
    )
    assert res.status_code == 200
    return res.json()["key"]


def test_strict_one_key_one_device_binding_lifecycle():
    key = _generate_key(days_valid=14)
    admin_headers = {"X-Admin-Secret": settings.ADMIN_SECRET}

    # 1. First bind succeeds & logs "bind"
    res1 = client.post(
        "/api/keys/activate",
        json={
            "key": key,
            "device_id": "device-alpha-001",
            "platform": "android",
            "device_label": "Pixel 8 Pro",
            "email": "user1@cmtools.ai",
        },
    )
    assert res1.status_code == 200
    data1 = res1.json()
    assert data1["unlocked"] is True
    assert data1["key_id"] == key
    token1 = data1["device_token"]
    assert token1
    assert data1["offline_grace_token"]
    assert data1["public_key"]

    # Protected route works with token1
    status_res = client.get("/api/keys/status", headers={"Authorization": f"Bearer {token1}"})
    assert status_res.status_code == 200
    assert status_res.json()["unlocked"] is True

    # 2. Same device re-activates cleanly & logs "verify_ok"
    res1_again = client.post(
        "/api/keys/activate",
        json={
            "key": key,
            "device_id": "device-alpha-001",
            "platform": "android",
            "device_label": "Pixel 8 Pro",
        },
    )
    assert res1_again.status_code == 200
    token1_refreshed = res1_again.json()["device_token"]
    assert token1_refreshed

    # 3. Second device is blocked with 409 DEVICE_MISMATCH & logs "mismatch_blocked"
    res2 = client.post(
        "/api/keys/activate",
        json={
            "key": key,
            "device_id": "device-beta-002",
            "platform": "ios",
            "device_label": "iPhone 15",
        },
    )
    assert res2.status_code == 409
    detail2 = res2.json()["detail"]
    assert detail2["error"] == "DEVICE_MISMATCH"
    assert "another device" in detail2["message"].lower()

    # 4. Admin unbind clears device_hash, invalidates old device_token, and allows new device
    unbind_res = client.post(f"/api/admin/keys/{key}/unbind", headers=admin_headers)
    assert unbind_res.status_code == 200
    assert unbind_res.json()["unbound"] is True

    # Old token from device 1 is immediately rejected
    old_status = client.get("/api/keys/status", headers={"Authorization": f"Bearer {token1_refreshed}"})
    assert old_status.status_code in (401, 403)

    # New device 2 can now bind
    res2_after_unbind = client.post(
        "/api/keys/activate",
        json={
            "key": key,
            "device_id": "device-beta-002",
            "platform": "ios",
            "device_label": "iPhone 15",
        },
    )
    assert res2_after_unbind.status_code == 200
    token2 = res2_after_unbind.json()["device_token"]
    assert token2

    # 5. Admin revoke immediately blocks active device_token & future activations
    revoke_res = client.post(f"/api/admin/keys/{key}/revoke", headers=admin_headers)
    assert revoke_res.status_code == 200
    assert revoke_res.json()["revoked"] is True

    revoked_status = client.get("/api/keys/status", headers={"Authorization": f"Bearer {token2}"})
    assert revoked_status.status_code == 403

    reactivate_revoked = client.post(
        "/api/keys/activate",
        json={
            "key": key,
            "device_id": "device-beta-002",
            "platform": "ios",
            "device_label": "iPhone 15",
        },
    )
    assert reactivate_revoked.status_code == 403

    # Verify activation_logs recorded bind, verify_ok, mismatch_blocked, unbind, revoke
    with get_db() as conn:
        rows = conn.execute(
            "SELECT action FROM activation_logs WHERE key_id = ? ORDER BY id ASC",
            (key,),
        ).fetchall()
    actions = [r["action"] for r in rows]
    assert "bind" in actions
    assert "verify_ok" in actions
    assert "mismatch_blocked" in actions
    assert "unbind" in actions
    assert "revoke" in actions
