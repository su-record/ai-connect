"""피클 커넥트 — 외부 데스크탑·LLM 앱 ↔ 피클 비동기 릴레이 브릿지.

피클은 바깥에서 들어오는 API를 열어 두지 않는다. 그래서 외부 앱과 피클은
중계 서버의 HTTP 인박스를 사이에 두고 폴링으로 메시지를 주고받는다.
이 백엔드는 그 인박스를 대신 호출하고, 마지막으로 받은 메시지를 SQLite 에 남긴다.

화면 흐름은 활성화가 먼저다.
  1) /api/activate — 연결을 확인하고 활성화한다.
       · 기본: 직접 만든 서버 — 서버 URL (+ 서버에 토큰을 걸었을 때만 토큰)
       · 월 구독: 호스팅 서버 — 고정 주소(vica.torylabs.dev) + 인증 토큰
  2) 활성화된 뒤에만 동기화·메시지 브릿지가 열린다.
  3) /api/disconnect — 설정을 지우고 처음(활성화) 화면으로 돌아간다.

연결의 기준은 서버 주소와 인증 토큰뿐이다. 룸 ID 같은 별도 값은 쓰지 않는다.
"""

import hashlib
import json
import os
import re
import sqlite3
import time
from datetime import datetime, timedelta

import requests
from flask import Flask, g, jsonify, request

app = Flask(__name__)

DATA_DIR = os.environ.get("DATA_DIR") or os.getcwd()
DB_PATH = os.path.join(DATA_DIR, "bridge.db")
TIMEOUT = 3  # 초. 중계 서버가 죽어 있어도 화면이 멈추지 않게 짧게.
UA = "pickle-connect/1.2"
LIST_LIMIT = 80

# 호스팅(내 서버 쓰기) 중계 서버의 고정 주소.
HOSTED_RELAY = (os.environ.get("HOSTED_RELAY") or "https://vica.torylabs.dev").rstrip("/")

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

# settings 테이블에서 연결/활성화에 쓰는 키. disconnect 가 지우는 범위이기도 하다.
SETTING_KEYS = ("relay_url", "auth_token", "mode", "active")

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


# --------------------------------------------------------------------------
# 작은 도우미들
# --------------------------------------------------------------------------

def now_iso():
    return datetime.now().astimezone().isoformat(timespec="seconds")


def short_error(exc):
    """화면에 그대로 보여 줄 수 있게 짧게. 영어 스택 대신 무슨 일인지 먼저."""
    name = exc.__class__.__name__
    friendly = {
        "ConnectionError": "연결할 수 없음",
        "ConnectTimeout": "연결 시간 초과",
        "ReadTimeout": "응답 시간 초과",
        "Timeout": "응답 시간 초과",
        "SSLError": "TLS 오류",
        "InvalidURL": "주소 형식 오류",
        "MissingSchema": "주소 형식 오류",
        "InvalidSchema": "주소 형식 오류",
    }.get(name)
    if friendly:
        return friendly + " (" + name + ")"
    return name + ": " + (str(exc) or name)[:180]


# 주소 칸에 실수로 붙여 넣은 중계 서버의 문 경로. 떼어 내고 서버 주소만 남긴다.
_RELAY_PATH = re.compile(r"/(health|mcp|openapi\.json|api(/.*)?)$", re.IGNORECASE)


def norm_url(url):
    """http(s) 주소만 받는다. 스킴이 없으면 https 로 보고, 대소문자는 가리지 않는다."""
    url = (url or "").strip()
    if not url:
        return ""
    if "://" not in url:
        url = "https://" + url
    scheme, rest = url.split("://", 1)
    if scheme.lower() not in ("http", "https") or not rest.strip("/"):
        return ""
    url = scheme.lower() + "://" + rest.rstrip("/")
    return _RELAY_PATH.sub("", url).rstrip("/")


def host_of(url):
    return (url or "").replace("https://", "").replace("http://", "").rstrip("/")


def _unquote_value(value):
    value = (value or "").strip()
    if len(value) > 1 and value.startswith('"') and value.endswith('"'):
        try:
            inner = json.loads(value)
            if isinstance(inner, str):
                return inner.strip()
        except ValueError:
            pass
    return value


def read_state():
    """미니앱에 저장된 값(STATE_FILE)을 읽는다. 없거나 깨져도 조용히 넘어간다."""
    path = os.environ.get("STATE_FILE")
    if not path or not os.path.exists(path):
        return {}
    try:
        with open(path, encoding="utf-8") as handle:
            raw = json.load(handle)
    except (OSError, ValueError):
        return {}
    if not isinstance(raw, dict):
        return {}
    out = {}
    for key, value in raw.items():
        if isinstance(value, str):
            out[key] = _unquote_value(value)
        elif isinstance(value, dict) and isinstance(value.get("value"), str):
            out[key] = _unquote_value(value["value"])
    return out


def get_json(silent=True):
    data = request.get_json(silent=silent)
    return data if isinstance(data, dict) else {}


# --------------------------------------------------------------------------
# 데이터베이스
# --------------------------------------------------------------------------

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


def db():
    """요청 하나에 연결 하나. 요청이 끝나면 close_db 가 닫는다."""
    if "db" in g:
        return g.db
    os.makedirs(DATA_DIR, exist_ok=True)
    conn = sqlite3.connect(DB_PATH, timeout=10)
    conn.row_factory = sqlite3.Row
    conn.executescript(SCHEMA)
    seed(conn)
    retitle_demo(conn)
    g.db = conn
    return conn


@app.teardown_appcontext
def close_db(_error):
    conn = g.pop("db", None)
    if conn is not None:
        conn.close()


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


# --------------------------------------------------------------------------
# 바깥으로 나가는 HTTP
# --------------------------------------------------------------------------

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


def first_str(item, *keys):
    for key in keys:
        value = item.get(key)
        if isinstance(value, bool):
            continue
        if isinstance(value, (str, int, float)) and str(value).strip():
            return str(value).strip()
    return ""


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


# --------------------------------------------------------------------------
# 라우트
# --------------------------------------------------------------------------

@app.get("/api/load")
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


@app.get("/api/hosted-status")
def hosted_status():
    """월 구독·토큰 발급 페이지가 지금 열려 있는지 알려 준다. 화면은 이 답으로 버튼을 켜고 끈다."""
    return jsonify(
        subscribe_open=probe_issue_page(),
        url=TOKEN_ISSUE_URL,
        checked_at=datetime.now().isoformat(timespec="seconds"),
    )


@app.get("/api/settings")
def settings_form():
    """입력 폼을 채우는 값. 페이지 자신의 fetch 로만 닿는다(보기 링크는 백엔드에 못 닿음)."""
    conn = db()
    url, token, _explicit = resolve(conn, {})
    return jsonify(relay_url=url, auth_token=token, hosted_relay=HOSTED_RELAY)


@app.post("/api/ping")
def ping():
    """이미 활성화된 연결이 지금도 살아 있는지 확인한다(상태는 바꾸지 않는다)."""
    conn = db()
    blocked = relay_blocked(conn)
    if blocked:
        return jsonify(ok=False, reachable=False, detail=blocked, checks=[])
    url, token, explicit = resolve(conn, get_json())
    if not url:
        if explicit:
            remember(conn, "", "", replace_all=True)
        return jsonify(
            ok=False, reachable=False, detail="중계 서버 URL이 비어 있습니다.", checks=[]
        )
    reachable, detail, checks = run_checks(url, token)
    remember(conn, url, token, replace_all=explicit)
    note = {
        "at": now_iso(),
        "reachable": bool(reachable),
        "detail": detail,
        "checks": [{k: c[k] for k in ("name", "target", "ok", "status", "ms", "error")} for c in checks],
    }
    store_note(conn, "last_ping", note)
    return jsonify(ok=True, reachable=bool(reachable), detail=detail, checks=checks)


@app.post("/api/activate")
def activate():
    """연결을 확인하고 활성화한다. demo=true 면 확인 없이 테스트 모드로만 연다."""
    payload = get_json()
    conn = db()
    # 모드를 보내지 않은 호출은 개인 서버(구축·연결) 모드가 기본이다.
    mode = "hosted" if str(payload.get("mode") or "") == "hosted" else "byos"
    token = _unquote_value(str(payload.get("auth_token") or ""))
    if mode == "byos":
        url = norm_url(_unquote_value(str(payload.get("relay_url") or "")))
    else:
        # 호스팅 서버는 주소가 고정이다. 주소는 받지 않고 토큰만 쓴다.
        url = HOSTED_RELAY
    demo = bool(payload.get("demo"))

    if not url:
        return jsonify(
            ok=False, activated=False, demo=False, reachable=False,
            detail="중계 서버 URL을 넣어 주세요.", checks=[], activation=activation_of(conn),
        )
    if mode == "hosted" and not token and not demo:
        return jsonify(
            ok=False, activated=False, demo=False, reachable=False,
            detail="호스팅 서버는 인증 토큰이 필요합니다.", checks=[], activation=activation_of(conn),
        )

    if demo:
        remember(conn, url, token, replace_all=True, mode=mode, active="demo")
        store_note(conn, "last_ping", {
            "at": now_iso(), "reachable": False,
            "detail": "테스트 모드 · 중계 서버 미연결", "checks": [],
        })
        return jsonify(
            ok=True, activated=True, demo=True, reachable=False,
            detail="테스트 모드로 열었습니다. 중계 서버에는 연결되지 않았습니다.",
            checks=[], activation=activation_of(conn), messages=fetch_messages(conn),
        )

    reachable, detail, checks = run_checks(url, token)
    if not reachable:
        # 연결이 확인되지 않으면 활성화하지 않는다. 실제 결과만 그대로 알린다.
        store_note(conn, "last_ping", {
            "at": now_iso(), "reachable": False, "detail": detail,
            "checks": [{k: c[k] for k in ("name", "target", "ok", "status", "ms", "error")} for c in checks],
        })
        return jsonify(
            ok=False, activated=False, demo=False, reachable=False, detail=detail,
            checks=checks, activation=activation_of(conn),
        )

    remember(conn, url, token, replace_all=True, mode=mode, active="1")
    store_note(conn, "last_ping", {
        "at": now_iso(), "reachable": True, "detail": detail,
        "checks": [{k: c[k] for k in ("name", "target", "ok", "status", "ms", "error")} for c in checks],
    })
    return jsonify(
        ok=True, activated=True, demo=False, reachable=True, detail=detail,
        checks=checks, activation=activation_of(conn), messages=fetch_messages(conn),
    )


@app.post("/api/disconnect")
def disconnect():
    """활성화를 해제한다. 설정(URL·토큰)을 지우고 메시지 기록은 남긴다."""
    conn = db()
    clear_settings(conn)
    return jsonify(ok=True, detail="연결을 끊었습니다", activation=activation_of(conn))


@app.post("/api/sync")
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


@app.post("/api/test-request")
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


@app.post("/api/reply")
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
