"""SQLite (bridge.db) — messages, settings, outbox, activation state."""

import json
from datetime import datetime, timedelta

from .config import LIST_LIMIT, SETTING_KEYS
from .helpers import _unquote_value, host_of, norm_url, read_state


SCHEMA = """
CREATE TABLE IF NOT EXISTS messages (
    id         TEXT PRIMARY KEY,
    direction  TEXT NOT NULL DEFAULT 'request',   -- request: app -> pickle / reply: pickle -> app
    status     TEXT NOT NULL DEFAULT 'pending',   -- pending | queued | done
    title      TEXT,
    body       TEXT,
    at         TEXT,
    reply_text TEXT,
    reply_at   TEXT,
    source     TEXT DEFAULT 'demo',               -- demo | local | relay
    delivery   TEXT,                              -- local | relay | retry | unsent
    updated_at TEXT
);
CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY,
    value TEXT
);
CREATE TABLE IF NOT EXISTS outbox (
    message_id TEXT PRIMARY KEY,
    text       TEXT,
    at         TEXT,
    tries      INTEGER DEFAULT 0,
    last_error TEXT
);
"""


def seed(conn):
    """Insert two demo messages on first open only (to check the flow without a relay server)."""
    if conn.execute("SELECT COUNT(*) FROM messages").fetchone()[0]:
        return
    now = datetime.now().astimezone()
    rows = [
        (
            "demo-build", "request", "pending", "Review build script",
            "app · I just fixed the signing script in releases/mac-arm64. Could you take a quick look before I run `npm run dist`? If it fails, send me the logs too.",
            (now - timedelta(minutes=46)).isoformat(timespec="seconds"),
            None, None, "demo", None,
        ),
        (
            "demo-cargo", "request", "done", "Thoughts on splitting the Cargo workspace",
            "app · Should crates/desktop and crates/relay share one workspace? What do you think?",
            (now - timedelta(hours=3, minutes=12)).isoformat(timespec="seconds"),
            "The relay is deployed separately as a worker, so keep them split as they are. Let's move only the shared types into a small crate.",
            (now - timedelta(hours=2, minutes=58)).isoformat(timespec="seconds"),
            "demo", "local",
        ),
    ]
    conn.executemany(
        "INSERT OR IGNORE INTO messages "
        "(id, direction, status, title, body, at, reply_text, reply_at, source, delivery) "
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        rows,
    )
    conn.commit()


def retitle_demo(conn):
    """One-time migration of DBs that still hold the old seed text ('vica · …') to the new label."""
    stale = conn.execute(
        "SELECT 1 FROM messages WHERE source = 'demo' AND body LIKE 'vica · %' LIMIT 1"
    ).fetchone()
    if not stale:
        return
    conn.execute(
        "UPDATE messages SET body = REPLACE(body, 'vica · ', 'app · ') "
        "WHERE source = 'demo' AND body LIKE 'vica · %'"
    )
    conn.commit()


def fetch_messages(conn, limit=LIST_LIMIT):
    rows = conn.execute(
        "SELECT id, direction, status, title, body, at, reply_text, reply_at, source, delivery "
        "FROM messages ORDER BY COALESCE(at, '') DESC, id DESC LIMIT ?",
        (limit,),
    ).fetchall()
    return [dict(row) for row in rows]


def fetch_message(conn, mid):
    row = conn.execute(
        "SELECT id, direction, status, title, body, at, reply_text, reply_at, source, delivery "
        "FROM messages WHERE id = ?",
        (mid,),
    ).fetchone()
    return dict(row) if row else None


def stats_of(messages):
    pending = sum(1 for m in messages if m["status"] in ("pending", "queued"))
    done = sum(1 for m in messages if m["status"] == "done")
    return {"pending": pending, "done": done, "total": len(messages)}


def saved_settings(conn):
    rows = conn.execute("SELECT key, value FROM settings").fetchall()
    return {row["key"]: row["value"] for row in rows if row["value"]}


def remember(conn, url, token, replace_all=False, mode=None, active=None):
    """Keep the latest settings for later use (when Pickle calls in from a schedule or prompt).

    With replace_all, store exactly what the form sent — empty fields are cleared.
    """
    items = [("relay_url", url), ("auth_token", token)]
    pairs = items if replace_all else [item for item in items if item[1]]
    if mode:
        pairs.append(("mode", mode))
    if active:
        pairs.append(("active", active))
    if pairs:
        conn.executemany(
            "INSERT INTO settings (key, value) VALUES (?, ?) "
            "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            pairs,
        )
        conn.commit()


def clear_settings(conn):
    """Clear only the connection settings. Also removes room_id left over from older versions."""
    keys = SETTING_KEYS + ("room_id",)
    conn.execute(
        "DELETE FROM settings WHERE key IN (%s)" % ",".join("?" * len(keys)),
        keys,
    )
    conn.commit()


def activation_of(conn):
    """Activation state. DB settings come first; otherwise fall back to the page's saved values (STATE_FILE).

    Never send the raw token out — only whether one exists.
    """
    saved = saved_settings(conn)
    state = read_state()

    def pick(key):
        return (saved.get(key) or state.get(key) or "").strip()

    flag = pick("active") or pick("activation")
    mode = "hosted" if pick("mode") == "hosted" else "byos"
    url = norm_url(pick("relay_url"))
    return {
        "active": flag in ("1", "active", "demo"),
        "demo": flag == "demo",
        "mode": mode,
        "relay_url": url,
        "host": host_of(url),
        "has_token": bool(pick("auth_token")),
    }


def store_note(conn, key, payload):
    conn.execute(
        "INSERT INTO settings (key, value) VALUES (?, ?) "
        "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        (key, json.dumps(payload, ensure_ascii=False)),
    )
    conn.commit()


def read_note(conn, key):
    raw = conn.execute("SELECT value FROM settings WHERE key = ?", (key,)).fetchone()
    if not raw or not raw["value"]:
        return None
    try:
        value = json.loads(raw["value"])
    except ValueError:
        return None
    return value if isinstance(value, dict) else None


def relay_blocked(conn):
    """Return why requests must not go to the relay server, or an empty string if they may.

    The screen blocks sync before activation and in test mode; the same rule holds when Pickle calls the backend directly.
    """
    activation = activation_of(conn)
    if not activation["active"]:
        return "Not activated yet. Connect from the mini app first."
    if activation["demo"]:
        return "Test mode does not talk to the relay server."
    return ""


def resolve(conn, payload):
    """Pick settings in this order: request body → last saved values → STATE_FILE.

    A request from the form is authoritative (an empty field means empty). Only calls
    with no settings fields in the body (Pickle only attaching a reply) fall back to saved values / STATE_FILE.
    """
    state = read_state()
    saved = saved_settings(conn)
    explicit = any(key in payload for key in ("relay_url", "auth_token"))

    def pick(key):
        if explicit and key in payload:
            return _unquote_value(str(payload.get(key) or ""))
        value = _unquote_value(saved.get(key) or "")
        if value:
            return value
        return _unquote_value(state.get(key) or "")

    return norm_url(pick("relay_url")), pick("auth_token"), explicit
