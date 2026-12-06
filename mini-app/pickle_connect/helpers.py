"""Small helpers — timestamps, error messages, URL cleanup, reading the saved state file."""

import json
import os
import re
from datetime import datetime


def now_iso():
    return datetime.now().astimezone().isoformat(timespec="seconds")


def short_error(exc):
    """Short enough to show on screen as is. Say what happened first, not a raw stack trace."""
    name = exc.__class__.__name__
    friendly = {
        "ConnectionError": "Cannot connect",
        "ConnectTimeout": "Connection timed out",
        "ReadTimeout": "Response timed out",
        "Timeout": "Response timed out",
        "SSLError": "TLS error",
        "InvalidURL": "Invalid address",
        "MissingSchema": "Invalid address",
        "InvalidSchema": "Invalid address",
    }.get(name)
    if friendly:
        return friendly + " (" + name + ")"
    return name + ": " + (str(exc) or name)[:180]


# Relay server endpoint paths pasted into the address field by mistake. Strip them and keep only the server address.
_RELAY_PATH = re.compile(r"/(health|mcp|openapi\.json|api(/.*)?)$", re.IGNORECASE)


def norm_url(url):
    """Accept only http(s) URLs. Assume https when the scheme is missing; the scheme is case-insensitive."""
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
    """Read the values the mini app saved (STATE_FILE). Quietly skip a missing or broken file."""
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


def first_str(item, *keys):
    for key in keys:
        value = item.get(key)
        if isinstance(value, bool):
            continue
        if isinstance(value, (str, int, float)) and str(value).strip():
            return str(value).strip()
    return ""
