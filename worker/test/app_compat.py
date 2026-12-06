"""Round-trip compatibility test: mini app (app.py) ↔ relay server (worker).

Loads `mini-app/app.py` for real, drives it with the Flask test client, starts
`worker/test/serve.js` (the same Worker code wrapped in Node http) in front of it,
and checks activation → sync → reply over real HTTP.

    cd worker && python3 test/app_compat.py

Requires: python3, flask, requests, node (18+)
"""

import importlib.util
import json
import os
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

WORKER_DIR = Path(__file__).resolve().parents[1]
REPO_ROOT = WORKER_DIR.parent
sys.path.insert(0, str(WORKER_DIR))


def free_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def wait_health(base, timeout=15.0):
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            with urllib.request.urlopen(base + "/health", timeout=1) as res:
                return json.load(res)
        except Exception:
            time.sleep(0.15)
    raise RuntimeError("worker test server did not start: " + base)


def http_json(url, method="GET", payload=None):
    data = None if payload is None else json.dumps(payload).encode("utf-8")
    request = urllib.request.Request(url, data=data, method=method)
    if data is not None:
        request.add_header("Content-Type", "application/json")
    with urllib.request.urlopen(request, timeout=5) as res:
        return res.status, json.load(res)


def load_app(data_dir):
    os.environ["DATA_DIR"] = data_dir
    os.environ.pop("STATE_FILE", None)
    # The app code lives in the mini-app/pickle_connect package. Drop already loaded modules so settings (DATA_DIR) are read again.
    for name in [n for n in sys.modules if n == "pickle_connect" or n.startswith("pickle_connect.")]:
        del sys.modules[name]
    spec = importlib.util.spec_from_file_location("pickle_connect_app", REPO_ROOT / "mini-app" / "app.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def main():
    port = free_port()
    base = f"http://127.0.0.1:{port}"
    proc = subprocess.Popen(
        [os.environ.get("NODE", "node"), "test/serve.js", str(port)],
        cwd=str(WORKER_DIR),
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
    )
    checks = []

    def check(name, condition, detail=""):
        checks.append((name, bool(condition), detail))
        mark = "PASS" if condition else "FAIL"
        print(f"[{mark}] {name}" + (f" — {detail}" if detail and not condition else ""))

    try:
        health = wait_health(base)
        check("/health ok", health.get("ok") is True, str(health))
        check("service name", health.get("service") == "ai-connect-relay", str(health))

        with tempfile.TemporaryDirectory() as data_dir:
            app_module = load_app(data_dir)
            client = app_module.app.test_client()

            # 1) The mini app connects to (activates on) the relay server — app.py's run_checks calls the real /health and inbox.
            res = client.post("/api/activate", json={"relay_url": base, "mode": "byos"})
            body = res.get_json()
            check("app.py /api/activate passes", body.get("activated") is True and body.get("reachable") is True, str(body)[:300])

            # 2) An external AI sends Pickle a request (Worker /api/ask).
            status, asked = http_json(base + "/api/ask", "POST", {"text": "Summarize the schedule for tomorrow", "title": "Schedule"})
            check("/api/ask 202 + id", status == 202 and asked.get("id"), str(asked)[:200])
            mid = asked["id"]

            # 3) The mini app syncs and pulls that request into its own DB.
            res = client.post("/api/sync", json={})
            sync = res.get_json()
            check("app.py /api/sync ok", sync.get("ok") is True, str(sync)[:300])
            check("1 new request added", sync.get("added") == 1, f"added={sync.get('added')}")

            loaded = client.get("/api/load").get_json()
            message = next((m for m in loaded["messages"] if m["id"] == mid), None)
            check("id saved in mini app DB", message is not None)
            if message:
                check("body matches", message["body"] == "Summarize the schedule for tomorrow", message["body"])
                check("title matches", message["title"] == "Schedule", message.get("title", ""))
                check("source=relay", message["source"] == "relay", message.get("source", ""))
                check("status=pending", message["status"] == "pending", message.get("status", ""))

            # 4) The mini app writes a reply → app.py POSTs /api/pickle/reply to the Worker.
            res = client.post("/api/reply", json={"id": mid, "text": "One meeting at 10 tomorrow."})
            replied = res.get_json()
            check("app.py /api/reply delivered", replied.get("delivered") is True, str(replied)[:300])
            check("status=done", replied.get("status") == "done", str(replied.get("status")))

            # 5) The external AI looks up the reply.
            status, checked = http_json(base + f"/api/status?id={mid}")
            check("/api/status answered", checked.get("status") == "answered", str(checked)[:300])
            check("reply text matches", checked.get("reply") == "One meeting at 10 tomorrow.", str(checked.get("reply"))[:120])

            # 6) An answered request does not come back on the next sync.
            sync2 = client.post("/api/sync", json={}).get_json()
            check("re-sync added=0", sync2.get("added") == 0, f"added={sync2.get('added')}")

            # 7) Put a request into the same queue via MCP; the mini app syncs that too.
            status, mcp = http_json(
                base + "/mcp",
                "POST",
                {
                    "jsonrpc": "2.0",
                    "id": 1,
                    "method": "tools/call",
                    "params": {"name": "ask_pickle", "arguments": {"text": "Request via MCP"}},
                },
            )
            mcp_id = (mcp.get("result", {}).get("structuredContent") or {}).get("id")
            check("MCP ask_pickle id", bool(mcp_id), str(mcp)[:300])
            sync3 = client.post("/api/sync", json={}).get_json()
            check("MCP request synced too", sync3.get("added") == 1, f"added={sync3.get('added')}")
            check(
                "same queue shared",
                any(m["id"] == mcp_id for m in client.get("/api/load").get_json()["messages"]),
            )

        failed = [name for name, ok, _ in checks if not ok]
        print()
        print(f"{len(checks) - len(failed)}/{len(checks)} passed")
        return 1 if failed else 0
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()


if __name__ == "__main__":
    sys.exit(main())
