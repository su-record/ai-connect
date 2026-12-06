"""메시지 경로 — 첫 화면, 동기화, 테스트 요청, 답장."""

import hashlib
import os
from datetime import datetime

from flask import Blueprint, jsonify

from .config import HOSTED_RELAY
from .helpers import norm_url, now_iso, read_state
from .relay import TOKEN_ISSUE_ENABLED, TOKEN_ISSUE_URL, extract_items, flush_outbox, http_get, post_reply, upsert_relay
from .store import activation_of, fetch_message, fetch_messages, read_note, relay_blocked, remember, resolve, saved_settings, stats_of, store_note
from .web import db, get_json


bp = Blueprint("messages", __name__)


@bp.get("/api/load")
def load():
    """모두가 함께 보는 첫 화면. 매번 달라지는 값(시각·난수)은 넣지 않는다."""
    conn = db()
    saved = saved_settings(conn)
    state = read_state()
    url = norm_url(saved.get("relay_url") or state.get("relay_url") or "")
    has_token = bool((saved.get("auth_token") or state.get("auth_token") or "").strip())
    activation = activation_of(conn)
    messages = fetch_messages(conn)
    return jsonify(
        activation=activation,
        hosted_relay=HOSTED_RELAY,
        token_issue_url=TOKEN_ISSUE_URL,
        token_issue_enabled=TOKEN_ISSUE_ENABLED,
        settings={
            "relay_url": url,
            "has_token": has_token,
            "configured": activation["active"],
        },
        stats=stats_of(messages),
        messages=messages,
        last_sync=read_note(conn, "last_sync"),
        last_ping=read_note(conn, "last_ping"),
    )


@bp.post("/api/sync")
def sync():
    conn = db()
    messages = fetch_messages(conn)
    blocked = relay_blocked(conn)
    if blocked:
        return jsonify(ok=False, reachable=False, detail=blocked, added=0, flushed=0, messages=messages)
    url, token, explicit = resolve(conn, get_json())

    if not url:
        if explicit:
            remember(conn, url, token, replace_all=True)
        return jsonify(
            ok=False,
            reachable=False,
            detail="중계 서버 URL이 설정되지 않았습니다.",
            added=0,
            flushed=0,
            messages=messages,
        )

    result = http_get(url + "/api/pickle/inbox", token)
    remember(conn, url, token, replace_all=explicit)

    if not result["ok"]:
        detail = (
            "릴레이 응답 " + str(result["status"]) if result["status"] else (result["error"] or "연결 실패")
        )
        store_note(conn, "last_sync", {"at": now_iso(), "ok": False, "added": 0, "detail": detail})
        return jsonify(
            ok=False,
            reachable=False,
            status=result["status"],
            detail=detail,
            added=0,
            flushed=0,
            messages=fetch_messages(conn),
        )

    added = 0
    for item in extract_items(result["body"]):
        added += upsert_relay(conn, item)
    conn.commit()

    flushed = flush_outbox(conn, url, token)
    detail = "새 요청 " + str(added) + "건" if added else "새 요청 없음"
    if flushed:
        detail += " · 응답 " + str(flushed) + "건 전송"
    store_note(conn, "last_sync", {"at": now_iso(), "ok": True, "added": added, "detail": detail})

    messages = fetch_messages(conn)
    return jsonify(
        ok=True,
        reachable=True,
        status=result["status"],
        ms=result["ms"],
        added=added,
        flushed=flushed,
        detail=detail,
        stats=stats_of(messages),
        messages=messages,
    )


@bp.post("/api/test-request")
def test_request():
    """중계 서버 없이 화면 흐름을 확인하려고 로컬에 요청을 하나 넣는다."""
    payload = get_json()
    text = str(payload.get("text") or "").strip()[:1000]
    if not text:
        text = "테스트 요청 · 이 메시지를 피클이 처리하면 왕복 흐름이 닫힙니다."
    title = str(payload.get("title") or "").strip()[:80] or "테스트 요청"
    conn = db()
    mid = "test-" + datetime.now().strftime("%m%d%H%M%S") + "-" + hashlib.sha1(os.urandom(8)).hexdigest()[:4]
    conn.execute(
        "INSERT INTO messages (id, direction, status, title, body, at, source, updated_at) "
        "VALUES (?, 'request', 'pending', ?, ?, ?, 'local', ?)",
        (mid, title, text, now_iso(), now_iso()),
    )
    conn.commit()
    messages = fetch_messages(conn)
    return jsonify(ok=True, message=fetch_message(conn, mid), stats=stats_of(messages), messages=messages)


@bp.post("/api/reply")
def reply():
    """피클의 응답을 메시지에 붙이고, 중계 서버에 보낸다(못 보내면 발송 대기)."""
    payload = get_json()
    mid = str(payload.get("id") or "").strip()
    text = str(payload.get("text") or "").strip()[:4000]
    if not mid or not text:
        return jsonify(ok=False, detail="메시지 id와 응답 내용이 필요합니다."), 400

    conn = db()
    row = conn.execute("SELECT * FROM messages WHERE id = ?", (mid,)).fetchone()
    if row is None:
        return jsonify(ok=False, detail="해당 메시지가 없습니다."), 404

    url, token, _explicit = resolve(conn, payload)
    at = now_iso()
    conn.execute(
        "UPDATE messages SET reply_text = ?, reply_at = ?, updated_at = ? WHERE id = ?",
        (text, at, at, mid),
    )
    conn.commit()

    if row["source"] != "relay":
        conn.execute("UPDATE messages SET status = 'done', delivery = 'local' WHERE id = ?", (mid,))
        conn.commit()
        return jsonify(
            ok=True, delivered=False, status="done",
            detail="데모 메시지 · 기기에만 기록했습니다",
            message=fetch_message(conn, mid),
        )

    blocked = relay_blocked(conn)
    if blocked or not url:
        reason = blocked or "중계 서버 미설정"
        conn.execute("UPDATE messages SET status = 'queued', delivery = 'unsent' WHERE id = ?", (mid,))
        conn.execute(
            "INSERT INTO outbox (message_id, text, at, tries, last_error) VALUES (?, ?, ?, 0, ?) "
            "ON CONFLICT(message_id) DO UPDATE SET text = excluded.text, at = excluded.at",
            (mid, text, at, reason),
        )
        conn.commit()
        return jsonify(
            ok=True, delivered=False, status="queued",
            detail=reason + " · 발송 대기에 두었습니다",
            message=fetch_message(conn, mid),
        )

    ok, _status, detail = post_reply(url, token, mid, text)
    if ok:
        conn.execute("UPDATE messages SET status = 'done', delivery = 'relay' WHERE id = ?", (mid,))
        conn.execute("DELETE FROM outbox WHERE message_id = ?", (mid,))
        message = "릴레이로 전송했습니다"
    else:
        conn.execute("UPDATE messages SET status = 'queued', delivery = 'retry' WHERE id = ?", (mid,))
        conn.execute(
            "INSERT INTO outbox (message_id, text, at, tries, last_error) VALUES (?, ?, ?, 1, ?) "
            "ON CONFLICT(message_id) DO UPDATE SET text = excluded.text, at = excluded.at, "
            "tries = tries + 1, last_error = excluded.last_error",
            (mid, text, at, detail),
        )
        message = (detail or "전송 실패") + " · 발송 대기에 두었습니다"
    conn.commit()

    return jsonify(
        ok=True, delivered=ok, status="done" if ok else "queued",
        detail=message, message=fetch_message(conn, mid),
    )
