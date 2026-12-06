"""Message routes — first screen, sync, test request, reply."""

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
    """The first screen everyone shares. Leave out values that change on every call (time, random)."""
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
            detail="Relay server URL is not set.",
            added=0,
            flushed=0,
            messages=messages,
        )

    result = http_get(url + "/api/pickle/inbox", token)
    remember(conn, url, token, replace_all=explicit)

    if not result["ok"]:
        detail = (
            "Relay returned " + str(result["status"]) if result["status"] else (result["error"] or "Connection failed")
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
    detail = "New requests: " + str(added) if added else "No new requests"
    if flushed:
        detail += " · replies sent: " + str(flushed)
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
    """Insert one local request to check the screen flow without a relay server."""
    payload = get_json()
    text = str(payload.get("text") or "").strip()[:1000]
    if not text:
        text = "Test request · once Pickle handles this message, the round trip is complete."
    title = str(payload.get("title") or "").strip()[:80] or "Test request"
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
    """Attach Pickle's reply to the message and send it to the relay server (queued in the outbox if sending fails)."""
    payload = get_json()
    mid = str(payload.get("id") or "").strip()
    text = str(payload.get("text") or "").strip()[:4000]
    if not mid or not text:
        return jsonify(ok=False, detail="Message id and reply text are required."), 400

    conn = db()
    row = conn.execute("SELECT * FROM messages WHERE id = ?", (mid,)).fetchone()
    if row is None:
        return jsonify(ok=False, detail="Message not found."), 404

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
            detail="Demo message · saved on this device only",
            message=fetch_message(conn, mid),
        )

    blocked = relay_blocked(conn)
    if blocked or not url:
        reason = blocked or "Relay server not set"
        conn.execute("UPDATE messages SET status = 'queued', delivery = 'unsent' WHERE id = ?", (mid,))
        conn.execute(
            "INSERT INTO outbox (message_id, text, at, tries, last_error) VALUES (?, ?, ?, 0, ?) "
            "ON CONFLICT(message_id) DO UPDATE SET text = excluded.text, at = excluded.at",
            (mid, text, at, reason),
        )
        conn.commit()
        return jsonify(
            ok=True, delivered=False, status="queued",
            detail=reason + " · queued for sending",
            message=fetch_message(conn, mid),
        )

    ok, _status, detail = post_reply(url, token, mid, text)
    if ok:
        conn.execute("UPDATE messages SET status = 'done', delivery = 'relay' WHERE id = ?", (mid,))
        conn.execute("DELETE FROM outbox WHERE message_id = ?", (mid,))
        message = "Sent to the relay"
    else:
        conn.execute("UPDATE messages SET status = 'queued', delivery = 'retry' WHERE id = ?", (mid,))
        conn.execute(
            "INSERT INTO outbox (message_id, text, at, tries, last_error) VALUES (?, ?, ?, 1, ?) "
            "ON CONFLICT(message_id) DO UPDATE SET text = excluded.text, at = excluded.at, "
            "tries = tries + 1, last_error = excluded.last_error",
            (mid, text, at, detail),
        )
        message = (detail or "Send failed") + " · queued for sending"
    conn.commit()

    return jsonify(
        ok=True, delivered=ok, status="done" if ok else "queued",
        detail=message, message=fetch_message(conn, mid),
    )
