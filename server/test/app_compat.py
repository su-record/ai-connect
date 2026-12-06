"""Round-trip smoke test: mini app (app.py) ↔ this Node relay server.

Takes the server address started by `server/test/server.test.js`, runs
`mini-app/app.py` for real with the Flask test client, and checks
activation → sync → reply over real HTTP.

    python3 server/test/app_compat.py http://127.0.0.1:8787

Requires: python3, flask, requests
"""

import importlib.util
import json
import os
import sys
import tempfile
import urllib.request
from pathlib import Path

SERVER_DIR = Path(__file__).resolve().parents[1]
REPO_ROOT = SERVER_DIR.parent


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
    if len(sys.argv) < 2:
        print("usage: python3 server/test/app_compat.py <relay server URL>")
        return 2
    base = sys.argv[1].rstrip("/")
    checks = []

    def check(name, condition, detail=""):
        checks.append((name, bool(condition), detail))
        mark = "PASS" if condition else "FAIL"
        print(f"[{mark}] {name}" + (f" — {detail}" if detail and not condition else ""))

    with tempfile.TemporaryDirectory() as data_dir:
        app_module = load_app(data_dir)
        client = app_module.app.test_client()
        # The token page check lives in pickle_connect.relay, so patch that module.
        relay = sys.modules["pickle_connect.relay"]

        # 0) Token page status — check only the per-status-code rules, without the network.
        class _Resp:
            def __init__(self, code):
                self.status_code = code

        original_get = relay.requests.get
        original_enabled = relay.TOKEN_ISSUE_ENABLED
        try:
            relay.TOKEN_ISSUE_ENABLED = False
            status_body = client.get("/api/hosted-status").get_json()
            check(
                "/api/hosted-status default response shape",
                isinstance(status_body.get("subscribe_open"), bool) and bool(status_body.get("url")),
                str(status_body)[:200],
            )
            for code, want in ((200, True), (204, True), (302, True), (404, False), (503, False)):
                relay.requests.get = lambda *a, **k: _Resp(code)
                relay._issue_probe.update(at=0.0, open=not want)
                got = client.get("/api/hosted-status").get_json()
                check(
                    f"/api/hosted-status {code} → subscribe_open={want}",
                    got.get("subscribe_open") is want,
                    str(got)[:200],
                )
        finally:
            relay.requests.get = original_get
            relay.TOKEN_ISSUE_ENABLED = original_enabled
            relay._issue_probe.update(at=0.0, open=False)

        # 1) The mini app connects to (activates on) the relay server — app.py's run_checks calls the real /health and inbox.
        res = client.post("/api/activate", json={"relay_url": base, "mode": "byos"})
        body = res.get_json()
        check(
            "app.py /api/activate passes",
            body.get("activated") is True and body.get("reachable") is True,
            str(body)[:300],
        )

        # 2) An external AI sends Pickle a request (POST /api/ask).
        status, asked = http_json(base + "/api/ask", "POST", {"text": "Summarize the schedule for tomorrow", "title": "Schedule"})
        check("/api/ask 202 + id", status == 202 and asked.get("id"), str(asked)[:200])
        mid = asked.get("id")

        # 3) The mini app syncs and pulls that request into its own DB.
        sync = client.post("/api/sync", json={}).get_json()
        check("app.py /api/sync ok", sync.get("ok") is True, str(sync)[:300])
        check("1 new request added", sync.get("added") == 1, f"added={sync.get('added')}")

        loaded = client.get("/api/load").get_json()
        message = next((m for m in loaded.get("messages", []) if m["id"] == mid), None)
        check("id saved in mini app DB", message is not None)
        if message:
            check("body matches", message["body"] == "Summarize the schedule for tomorrow", message["body"])
            check("title matches", message["title"] == "Schedule", message.get("title", ""))
            check("source=relay", message["source"] == "relay", message.get("source", ""))
            check("status=pending", message["status"] == "pending", message.get("status", ""))

        # 4) The mini app writes a reply → app.py POSTs /api/pickle/reply.
        replied = client.post("/api/reply", json={"id": mid, "text": "One meeting at 10 tomorrow."}).get_json()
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
            any(m["id"] == mcp_id for m in client.get("/api/load").get_json().get("messages", [])),
        )

    failed = [name for name, ok, _ in checks if not ok]
    print()
    print(f"{len(checks) - len(failed)}/{len(checks)} passed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
