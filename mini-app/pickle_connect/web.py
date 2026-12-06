"""요청 하나 동안 쓰는 것 — 요청 본문 읽기, DB 연결 열고 닫기."""

import os
import sqlite3

from flask import g, request

from .config import DATA_DIR, DB_PATH
from .store import SCHEMA, retitle_demo, seed


def get_json(silent=True):
    data = request.get_json(silent=silent)
    return data if isinstance(data, dict) else {}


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


def close_db(_error):
    conn = g.pop("db", None)
    if conn is not None:
        conn.close()
