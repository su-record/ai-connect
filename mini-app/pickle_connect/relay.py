"""중계 서버와 주고받기 — 연결 확인, 인박스 반영, 답장 전송, 토큰 발급 페이지 확인."""

import hashlib
import json
import os
import time

import requests

from .config import HOSTED_RELAY, TIMEOUT, UA
from .helpers import first_str, now_iso, short_error


# 월 구독 토큰 발급(구독 결제) 페이지 주소. 바꿀 때는 환경변수 TOKEN_ISSUE_URL 만 고치면 된다.
TOKEN_ISSUE_URL = (
    os.environ.get("TOKEN_ISSUE_URL") or HOSTED_RELAY + "/subscribe"
).strip()
# 발급 페이지를 실제로 열 때 켜는 스위치. 이 값이 켜져 있으면 상태 확인 없이 항상 열린 것으로 본다.
TOKEN_ISSUE_ENABLED = str(os.environ.get("TOKEN_ISSUE_ENABLED") or "").lower() in (
    "1",
    "true",
    "yes",
    "on",
)
# 발급 페이지가 열렸는지 확인하는 타임아웃(초)과 같은 답을 재사용하는 시간(초).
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
    """연결 확인: /health 와 인박스를 토큰으로 두드린다. 실제 응답만 상태로 쓴다."""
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

    # 중계 서버의 /health 는 토큰 없이도 열려 있다. 인박스까지 통과해야 토큰이 맞는 것이다.
    reachable = health["ok"] and inbox["ok"]
    if health["ok"] and inbox["ok"]:
        detail = "중계 서버와 인박스가 응답합니다"
    elif health["ok"]:
        detail = "서버는 살아 있지만 인박스가 응답하지 않습니다" + (
            " (HTTP %s)" % inbox["status"] if inbox["status"] else ""
        )
    else:
        failures = [c for c in checks if not c["ok"]]
        first = failures[0] if failures else None
        if failures and all(c["status"] == 404 for c in failures):
            detail = "서버는 응답하지만 피클 인박스 규격이 없습니다 (HTTP 404) — /health 와 /api/pickle/inbox 를 붙여야 합니다"
        elif first and first["error"]:
            detail = first["error"]
        elif first and first["status"]:
            detail = "중계 서버 응답 " + str(first["status"])
        else:
            detail = "중계 서버에 닿지 못했습니다"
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
        return False, response.status_code, "릴레이 응답 " + str(response.status_code)
    except requests.RequestException as exc:
        return False, None, short_error(exc)


def extract_items(body):
    """릴레이가 어떤 모양으로 답해도 메시지 목록을 찾아낸다."""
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
    """중계 서버에서 받은 메시지를 로컬에 반영. 새로 들어온 건수만 돌려준다."""
    if not isinstance(item, dict):
        return 0
    text = first_str(item, "text", "body", "message", "content", "prompt")
    mid = first_str(item, "id", "message_id", "key", "uid")
    at = first_str(item, "at", "created_at", "ts", "time", "queued_at")
    if not (text or mid):
        return 0
    if not mid:
        mid = "relay-" + hashlib.sha1((at + "|" + text).encode("utf-8")).hexdigest()[:10]
    title = first_str(item, "title", "subject") or "앱 요청"
    # 인박스에는 피클에게 온 요청만 들어온다. 보낸 쪽 이름(app·mcp·tory…)과 상관없이 요청이다.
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
    """릴레이에 못 보낸 응답을 다시 보낸다."""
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
    """토큰 발급(구독) 페이지가 실제로 열렸는지 확인한다.

    2xx·3xx 면 열린 것으로, 404·503(결제 미설정)·네트워크 오류는 닫힌 것으로 본다.
    페이지가 자주 열리므로 짧은 시간 동안은 같은 답을 재사용한다.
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
