"""Per-request helpers — reading the request body, opening and closing the DB connection."""

import os
import sqlite3

from flask import g, request

from .config import DATA_DIR, DB_PATH
from .store import SCHEMA, retitle_demo, seed


def get_json(silent=True):
    data = request.get_json(silent=silent)
    return data if isinstance(data, dict) else {}


def db():
    """One connection per request. close_db closes it when the request ends."""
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
