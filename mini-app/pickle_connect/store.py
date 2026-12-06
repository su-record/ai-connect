"""SQLite(bridge.db) — 메시지·설정·발송 대기, 활성화 상태."""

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
    """처음 열었을 때만 데모 메시지 두 건을 넣는다 (중계 서버 없이도 흐름 확인용)."""
    if conn.execute("SELECT COUNT(*) FROM messages").fetchone()[0]:
        return
    now = datetime.now().astimezone()
    rows = [
        (
            "demo-build", "request", "pending", "빌드 스크립트 검토",
            "app · releases/mac-arm64 서명 스크립트를 방금 고쳤어. `npm run dist` 돌리기 전에 한 번만 봐 줘. 실패하면 로그도 같이 보내 줄래?",
            (now - timedelta(minutes=46)).isoformat(timespec="seconds"),
            None, None, "demo", None,
        ),
        (
            "demo-cargo", "request", "done", "Cargo 워크스페이스 분리 의견",
            "app · crates/desktop 과 crates/relay 를 한 워크스페이스로 묶을지 의견 줘.",
            (now - timedelta(hours=3, minutes=12)).isoformat(timespec="seconds"),
            "릴레이는 워커로 따로 배포되니 지금처럼 나눠 두는 쪽이 낫겠어. 공통 타입만 작은 crate 로 빼자.",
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
    """예전 시드 문구('vica · …')가 남아 있는 DB를 새 표기로 한 번 옮긴다."""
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
    """다음에(예약·프롬프트로 피클이 부를 때) 쓸 수 있게 마지막 설정을 남긴다.

    replace_all 이면 폼이 보낸 그대로를 남긴다 — 비운 칸은 비운 채로 지운다.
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
    """연결 설정만 지운다. 예전 판에서 남은 room_id 도 함께 정리한다."""
    keys = SETTING_KEYS + ("room_id",)
    conn.execute(
        "DELETE FROM settings WHERE key IN (%s)" % ",".join("?" * len(keys)),
        keys,
    )
    conn.commit()


def activation_of(conn):
    """활성화 상태. DB 설정이 우선이고, 없으면 페이지 저장값(STATE_FILE)으로 내려간다.

    토큰 원문은 밖으로 내보내지 않는다 — 있다/없다만.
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
    """중계 서버로 나가면 안 되는 상태면 그 까닭을, 나가도 되면 빈 글자를 돌려준다.

    화면은 활성화 전·테스트 모드에서 동기화를 막지만, 피클이 백엔드를 바로 부를 때도 같은 규칙을 지킨다.
    """
    activation = activation_of(conn)
    if not activation["active"]:
        return "아직 활성화되지 않았습니다. 미니앱에서 연결부터 해 주세요."
    if activation["demo"]:
        return "테스트 모드에서는 중계 서버와 주고받지 않습니다."
    return ""


def resolve(conn, payload):
    """요청 본문 → 마지막 저장값 → STATE_FILE 순으로 설정을 고른다.

    폼이 보낸 요청은 폼이 정답이다(칸을 비우면 비운 것). 본문에 설정 칸이
    하나도 없는 호출(피클이 응답만 붙이는 경우)만 저장값·STATE_FILE 로 내려간다.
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
