"""연결 화면이 부르는 경로 — 설정 채우기, 연결 확인, 활성화, 연결 끊기, 토큰 발급 페이지 상태."""

from datetime import datetime

from flask import Blueprint, jsonify

from .config import HOSTED_RELAY
from .helpers import _unquote_value, norm_url, now_iso
from .relay import TOKEN_ISSUE_URL, probe_issue_page, run_checks
from .store import activation_of, clear_settings, fetch_messages, relay_blocked, remember, resolve, store_note
from .web import db, get_json


bp = Blueprint("connect", __name__)


@bp.get("/api/hosted-status")
def hosted_status():
    """월 구독·토큰 발급 페이지가 지금 열려 있는지 알려 준다. 화면은 이 답으로 버튼을 켜고 끈다."""
    return jsonify(
        subscribe_open=probe_issue_page(),
        url=TOKEN_ISSUE_URL,
        checked_at=datetime.now().isoformat(timespec="seconds"),
    )


@bp.get("/api/settings")
def settings_form():
    """입력 폼을 채우는 값. 페이지 자신의 fetch 로만 닿는다(보기 링크는 백엔드에 못 닿음)."""
    conn = db()
    url, token, _explicit = resolve(conn, {})
    return jsonify(relay_url=url, auth_token=token, hosted_relay=HOSTED_RELAY)


@bp.post("/api/ping")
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


@bp.post("/api/activate")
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


@bp.post("/api/disconnect")
def disconnect():
    """활성화를 해제한다. 설정(URL·토큰)을 지우고 메시지 기록은 남긴다."""
    conn = db()
    clear_settings(conn)
    return jsonify(ok=True, detail="연결을 끊었습니다", activation=activation_of(conn))
