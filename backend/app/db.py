from __future__ import annotations

import json
import re
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timezone
from typing import Any, Iterator

from .config import settings


def _init_sqlite_schema(conn: sqlite3.Connection) -> None:
    conn.executescript(
        """
        CREATE TABLE IF NOT EXISTS license_keys (
            key_id TEXT PRIMARY KEY,
            plan TEXT NOT NULL DEFAULT 'CM Tools AI Pro',
            lifetime INTEGER NOT NULL DEFAULT 0,
            hours_valid INTEGER NOT NULL DEFAULT 0,
            days_valid INTEGER NOT NULL DEFAULT 0,
            months_valid INTEGER NOT NULL DEFAULT 0,
            years_valid INTEGER NOT NULL DEFAULT 0,
            bound_email TEXT,
            device_hash TEXT,
            device_platform TEXT,
            device_label TEXT,
            token_version INTEGER NOT NULL DEFAULT 1,
            status TEXT NOT NULL DEFAULT 'active',
            created_at TEXT NOT NULL,
            bound_at TEXT,
            last_seen_at TEXT,
            expires_at TEXT
        );

        CREATE TABLE IF NOT EXISTS users (
            email TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            provider TEXT NOT NULL DEFAULT 'google',
            avatar_url TEXT NOT NULL DEFAULT '',
            active_key TEXT,
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS activation_logs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            key_id TEXT NOT NULL,
            device_hash TEXT,
            ip_hash TEXT,
            action TEXT NOT NULL,
            timestamp TEXT NOT NULL
        );
        """
    )


def _init_pg_schema(conn: Any) -> None:
    statements = [
        """
        CREATE TABLE IF NOT EXISTS license_keys (
            key_id TEXT PRIMARY KEY,
            plan TEXT NOT NULL DEFAULT 'CM Tools AI Pro',
            lifetime INTEGER NOT NULL DEFAULT 0,
            hours_valid INTEGER NOT NULL DEFAULT 0,
            days_valid INTEGER NOT NULL DEFAULT 0,
            months_valid INTEGER NOT NULL DEFAULT 0,
            years_valid INTEGER NOT NULL DEFAULT 0,
            bound_email TEXT,
            device_hash TEXT,
            device_platform TEXT,
            device_label TEXT,
            token_version INTEGER NOT NULL DEFAULT 1,
            status TEXT NOT NULL DEFAULT 'active',
            created_at TEXT NOT NULL,
            bound_at TEXT,
            last_seen_at TEXT,
            expires_at TEXT
        )
        """,
        """
        CREATE TABLE IF NOT EXISTS users (
            email TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            provider TEXT NOT NULL DEFAULT 'google',
            avatar_url TEXT NOT NULL DEFAULT '',
            active_key TEXT,
            updated_at TEXT NOT NULL
        )
        """,
        """
        CREATE TABLE IF NOT EXISTS activation_logs (
            id SERIAL PRIMARY KEY,
            key_id TEXT NOT NULL,
            device_hash TEXT,
            ip_hash TEXT,
            action TEXT NOT NULL,
            timestamp TEXT NOT NULL
        )
        """,
    ]
    with conn.cursor() as cur:
        for stmt in statements:
            cur.execute(stmt)
    conn.commit()


class _PgCompatConn:
    """Thin compatibility wrapper so SQLite-style ? queries work on PostgreSQL."""

    def __init__(self, raw_conn: Any) -> None:
        self._conn = raw_conn

    @staticmethod
    def _translate_sql(sql: str) -> str:
        out = sql.replace("?", "%s")
        if re.search(r"INSERT\s+OR\s+IGNORE\s+INTO", out, re.IGNORECASE):
            out = re.sub(r"INSERT\s+OR\s+IGNORE\s+INTO", "INSERT INTO", out, flags=re.IGNORECASE)
            out = out.rstrip().rstrip(";") + " ON CONFLICT DO NOTHING"
        if re.search(r"INSERT\s+OR\s+REPLACE\s+INTO\s+users", out, re.IGNORECASE):
            out = re.sub(r"INSERT\s+OR\s+REPLACE\s+INTO", "INSERT INTO", out, flags=re.IGNORECASE)
            out = (
                out.rstrip().rstrip(";")
                + " ON CONFLICT (email) DO UPDATE SET "
                "name = EXCLUDED.name, provider = EXCLUDED.provider, "
                "avatar_url = EXCLUDED.avatar_url, active_key = EXCLUDED.active_key, "
                "updated_at = EXCLUDED.updated_at"
            )
        return out

    def execute(self, sql: str, params: tuple[Any, ...] = ()) -> Any:
        pg_sql = self._translate_sql(sql)
        cur = self._conn.cursor()
        cur.execute(pg_sql, params)
        return cur

    def commit(self) -> None:
        self._conn.commit()

    def close(self) -> None:
        self._conn.close()


def _migrate_legacy_json(conn: Any) -> None:
    if not settings.DB_FILE.exists():
        return
    count_row = conn.execute("SELECT COUNT(*) AS cnt FROM license_keys").fetchone()
    count = count_row["cnt"] if isinstance(count_row, dict) else count_row[0]
    if count > 0:
        return
    try:
        legacy = json.loads(settings.DB_FILE.read_text(encoding="utf-8"))
    except Exception:
        return

    now_iso = datetime.now(timezone.utc).isoformat()
    for key_id, entry in legacy.get("keys", {}).items():
        conn.execute(
            """
            INSERT OR IGNORE INTO license_keys (
                key_id, plan, lifetime, hours_valid, days_valid, months_valid, years_valid,
                bound_email, status, created_at, expires_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)
            """,
            (
                key_id,
                entry.get("plan", "CM Tools AI Pro"),
                1 if entry.get("lifetime") else 0,
                int(entry.get("hours_valid", 0)),
                int(entry.get("days_valid", 0)),
                int(entry.get("months_valid", 0)),
                int(entry.get("years_valid", 0)),
                entry.get("bound_email"),
                entry.get("activated_at") or now_iso,
                entry.get("expires_at"),
            ),
        )

    for email, u in legacy.get("users", {}).items():
        conn.execute(
            """
            INSERT OR IGNORE INTO users (email, name, provider, avatar_url, active_key, updated_at)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (
                email.strip().lower(),
                u.get("name", email.split("@")[0]),
                u.get("provider", "google"),
                u.get("avatar_url", ""),
                u.get("active_key"),
                now_iso,
            ),
        )
    conn.commit()


_PG_SCHEMA_READY = False


@contextmanager
def get_db() -> Iterator[Any]:
    global _PG_SCHEMA_READY
    db_url = settings.DATABASE_URL.strip()
    if db_url:
        import psycopg
        from psycopg.rows import dict_row

        raw = psycopg.connect(db_url, row_factory=dict_row)
        if not _PG_SCHEMA_READY:
            _init_pg_schema(raw)
            _PG_SCHEMA_READY = True
        compat = _PgCompatConn(raw)
        try:
            _migrate_legacy_json(compat)
            yield compat
            compat.commit()
        finally:
            compat.close()
        return

    conn = sqlite3.connect(str(settings.SQLITE_DB_FILE), check_same_thread=False)
    conn.row_factory = sqlite3.Row
    try:
        _init_sqlite_schema(conn)
        _migrate_legacy_json(conn)
        yield conn
        conn.commit()
    finally:
        conn.close()
