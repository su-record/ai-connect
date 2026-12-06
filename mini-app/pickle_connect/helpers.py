"""작은 도우미 — 시각, 오류 문구, 주소 정리, 저장값 파일 읽기."""

import json
import os
import re
from datetime import datetime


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


def first_str(item, *keys):
    for key in keys:
        value = item.get(key)
        if isinstance(value, bool):
            continue
        if isinstance(value, (str, int, float)) and str(value).strip():
            return str(value).strip()
    return ""
