"""Routes the connection screen calls — form values, connection check, activation, disconnect, token page status."""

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
    """Report whether the subscription token page is open right now. The screen turns its buttons on or off from this."""
    return jsonify(
        subscribe_open=probe_issue_page(),
        url=TOKEN_ISSUE_URL,
        checked_at=datetime.now().isoformat(timespec="seconds"),
    )


@bp.get("/api/settings")
def settings_form():
    """Values that fill the input form. Reached only by the page's own fetch (view links cannot reach the backend)."""
    conn = db()
    url, token, _explicit = resolve(conn, {})
    return jsonify(relay_url=url, auth_token=token, hosted_relay=HOSTED_RELAY)


@bp.post("/api/ping")
def ping():
    """Check that an already activated connection is still alive (does not change state)."""
    conn = db()
    blocked = relay_blocked(conn)
    if blocked:
        return jsonify(ok=False, reachable=False, detail=blocked, checks=[])
    url, token, explicit = resolve(conn, get_json())
    if not url:
        if explicit:
            remember(conn, "", "", replace_all=True)
        return jsonify(
            ok=False, reachable=False, detail="Relay server URL is empty.", checks=[]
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
    """Check the connection and activate. With demo=true, open in test mode only, without checking."""
    payload = get_json()
    conn = db()
    # Calls without a mode default to your-own-server (build and connect) mode.
    mode = "hosted" if str(payload.get("mode") or "") == "hosted" else "byos"
    token = _unquote_value(str(payload.get("auth_token") or ""))
    if mode == "byos":
        url = norm_url(_unquote_value(str(payload.get("relay_url") or "")))
    else:
        # The hosted server has a fixed address. Take no address, only the token.
        url = HOSTED_RELAY
    demo = bool(payload.get("demo"))

    if not url:
        return jsonify(
            ok=False, activated=False, demo=False, reachable=False,
            detail="Enter the relay server URL.", checks=[], activation=activation_of(conn),
        )
    if mode == "hosted" and not token and not demo:
        return jsonify(
            ok=False, activated=False, demo=False, reachable=False,
            detail="The hosted server requires an auth token.", checks=[], activation=activation_of(conn),
        )

    if demo:
        remember(conn, url, token, replace_all=True, mode=mode, active="demo")
        store_note(conn, "last_ping", {
            "at": now_iso(), "reachable": False,
            "detail": "Test mode · not connected to a relay server", "checks": [],
        })
        return jsonify(
            ok=True, activated=True, demo=True, reachable=False,
            detail="Opened in test mode. Not connected to a relay server.",
            checks=[], activation=activation_of(conn), messages=fetch_messages(conn),
        )

    reachable, detail, checks = run_checks(url, token)
    if not reachable:
        # Don't activate unless the connection is confirmed. Report the actual result as is.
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
    """Deactivate. Clear the settings (URL, token) and keep the message history."""
    conn = db()
    clear_settings(conn)
    return jsonify(ok=True, detail="Disconnected", activation=activation_of(conn))
