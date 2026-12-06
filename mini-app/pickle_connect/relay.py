"""Talking to the relay server — connection check, inbox sync, sending replies, token page check."""

import hashlib
import json
import os
import time

import requests

from .config import HOSTED_RELAY, TIMEOUT, UA
from .helpers import first_str, now_iso, short_error


# Address of the subscription token page (subscription checkout). To change it, set only the TOKEN_ISSUE_URL environment variable.
TOKEN_ISSUE_URL = (
    os.environ.get("TOKEN_ISSUE_URL") or HOSTED_RELAY + "/subscribe"
).strip()
# Switch to turn on once the token page actually opens. When on, the page counts as open without a status check.
TOKEN_ISSUE_ENABLED = str(os.environ.get("TOKEN_ISSUE_ENABLED") or "").lower() in (
    "1",
    "true",
    "yes",
    "on",
)
# Timeout (seconds) for checking whether the token page is open, and how long (seconds) to reuse the answer.
ISSUE_PROBE_TIMEOUT = float(os.environ.get("TOKEN_ISSUE_PROBE_TIMEOUT") or 2)
ISSUE_PROBE_TTL = 30
_issue_probe = {"at": 0.0, "open": False}


def http_get(url, token, timeout=TIMEOUT):
    headers = {"Accept": "application/json", "User-Agent": UA}
    if token:
        headers["Authorization"] = "Bearer " + token
    started = time.monotonic()
    try:
        response = requests.get(url, headers=headers, timeout=timeout, allow_redirects=True)
        return {
            "ok": 200 <= response.status_code < 300,
            "status": response.status_code,
            "ms": int((time.monotonic() - started) * 1000),
            "body": response.text[:2000],
            "error": None,
        }
    except requests.RequestException as exc:
        return {
            "ok": False,
            "status": None,
            "ms": int((time.monotonic() - started) * 1000),
            "body": "",
            "error": short_error(exc),
        }


def run_checks(url, token):
    """Connection check: hit /health and the inbox with the token. Status comes only from real responses."""
    checks = []

    health = http_get(url + "/health", token)
    checks.append({
        "name": "GET /health",
        "target": url + "/health",
        "ok": health["ok"],
        "status": health["status"],
        "ms": health["ms"],
        "error": health["error"],
        "preview": health["body"][:180],
    })

    inbox = http_get(url + "/api/pickle/inbox", token)
    checks.append({
        "name": "GET /api/pickle/inbox",
        "target": url + "/api/pickle/inbox",
        "ok": inbox["ok"],
        "status": inbox["status"],
        "ms": inbox["ms"],
        "error": inbox["error"],
        "preview": inbox["body"][:180],
    })

    # The relay server's /health is open without a token. The token is valid only if the inbox passes too.
    reachable = health["ok"] and inbox["ok"]
    if health["ok"] and inbox["ok"]:
        detail = "Relay server and inbox are responding"
    elif health["ok"]:
        detail = "Server is up but the inbox is not responding" + (
            " (HTTP %s)" % inbox["status"] if inbox["status"] else ""
        )
    else:
        failures = [c for c in checks if not c["ok"]]
        first = failures[0] if failures else None
        if failures and all(c["status"] == 404 for c in failures):
            detail = "Server responds but has no Pickle inbox endpoints (HTTP 404) — add /health and /api/pickle/inbox"
        elif first and first["error"]:
            detail = first["error"]
        elif first and first["status"]:
            detail = "Relay server returned " + str(first["status"])
        else:
            detail = "Could not reach the relay server"
    return reachable, detail, checks


def post_reply(url, token, mid, text):
    body = {"id": mid, "text": text, "at": now_iso()}
    headers = {"Content-Type": "application/json", "Accept": "application/json", "User-Agent": UA}
    if token:
        headers["Authorization"] = "Bearer " + token
    try:
        response = requests.post(url + "/api/pickle/reply", json=body, headers=headers, timeout=TIMEOUT)
        if 200 <= response.status_code < 300:
            return True, response.status_code, ""
        return False, response.status_code, "Relay returned " + str(response.status_code)
    except requests.RequestException as exc:
        return False, None, short_error(exc)


def extract_items(body):
    """Find the message list whatever shape the relay replies in."""
    try:
        data = json.loads(body)
    except (TypeError, ValueError):
        return []
    if isinstance(data, list):
        return data
    if isinstance(data, dict):
        for key in ("messages", "items", "inbox", "queue", "data"):
            if isinstance(data.get(key), list):
                return data[key]
        if first_str(data, "id", "message_id"):
            return [data]
    return []


def upsert_relay(conn, item):
    """Apply a message from the relay server locally. Returns only the count of new messages."""
    if not isinstance(item, dict):
        return 0
    text = first_str(item, "text", "body", "message", "content", "prompt")
    mid = first_str(item, "id", "message_id", "key", "uid")
    at = first_str(item, "at", "created_at", "ts", "time", "queued_at")
    if not (text or mid):
        return 0
    if not mid:
        mid = "relay-" + hashlib.sha1((at + "|" + text).encode("utf-8")).hexdigest()[:10]
    title = first_str(item, "title", "subject") or "App request"
    # The inbox holds only requests to Pickle. Whatever the sender's name (app, mcp, tory…), it is a request.
    direction = "request"

    current = conn.execute("SELECT status FROM messages WHERE id = ?", (mid,)).fetchone()
    if current is None:
        conn.execute(
            "INSERT INTO messages (id, direction, status, title, body, at, source, updated_at) "
            "VALUES (?, ?, 'pending', ?, ?, ?, 'relay', ?)",
            (mid, direction, title, text, at or now_iso(), now_iso()),
        )
        return 1
    if current["status"] in ("pending", "queued"):
        conn.execute(
            "UPDATE messages SET title = ?, body = ?, at = COALESCE(NULLIF(?, ''), at), updated_at = ? "
            "WHERE id = ?",
            (title, text, at, now_iso(), mid),
        )
    return 0


def flush_outbox(conn, url, token):
    """Resend replies that could not be sent to the relay."""
    rows = conn.execute("SELECT message_id, text, at FROM outbox ORDER BY at").fetchall()
    sent = 0
    for row in rows:
        ok, _status, detail = post_reply(url, token, row["message_id"], row["text"])
        if ok:
            conn.execute("DELETE FROM outbox WHERE message_id = ?", (row["message_id"],))
            conn.execute(
                "UPDATE messages SET status = 'done', delivery = 'relay', reply_at = ?, updated_at = ? WHERE id = ?",
                (row["at"], now_iso(), row["message_id"]),
            )
            sent += 1
        else:
            conn.execute(
                "UPDATE outbox SET tries = tries + 1, last_error = ? WHERE message_id = ?",
                (detail, row["message_id"]),
            )
    conn.commit()
    return sent


def probe_issue_page():
    """Check whether the token (subscription) page is actually open.

    2xx/3xx count as open; 404, 503 (billing not set up) and network errors count as closed.
    The page loads often, so the same answer is reused for a short time.
    """
    if TOKEN_ISSUE_ENABLED:
        return True
    now = time.monotonic()
    if _issue_probe["at"] and now - _issue_probe["at"] < ISSUE_PROBE_TTL:
        return _issue_probe["open"]
    opened = False
    try:
        response = requests.get(
            TOKEN_ISSUE_URL,
            headers={"Accept": "text/html,application/json;q=0.9,*/*;q=0.8", "User-Agent": UA},
            timeout=ISSUE_PROBE_TIMEOUT,
            allow_redirects=False,
        )
        opened = 200 <= response.status_code < 400
    except requests.RequestException:
        opened = False
    _issue_probe.update(at=now, open=opened)
    return opened
