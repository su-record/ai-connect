"""Mini app (app.py) rule tests — run against a relay server that requires a token.

    cd worker && python3 test/app_rules.py

  · A wrong token does not activate (/health is open without a token, so the inbox must pass too)
  · An uppercase scheme (HTTPS://) and an endpoint path appended by mistake (/api/pickle/inbox) are cleaned up
  · Requests from MCP or other apps are also classified as 'request' (APP → PICKLE)
  · In test mode, sync, connection check and reply sending never reach the relay server

Requires: python3, flask, requests, node (18+)
"""

import json
import os
import subprocess
import sys
import tempfile
import urllib.request

from app_compat import WORKER_DIR, free_port, http_json, load_app, wait_health

TOKEN = "rules-secret"


def main():
    port = free_port()
    base = f"http://127.0.0.1:{port}"
    env = dict(os.environ, RELAY_TOKEN=TOKEN)
    proc = subprocess.Popen(
        [os.environ.get("NODE", "node"), "test/serve.js", str(port)],
        cwd=str(WORKER_DIR), env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
    )
    checks = []

    def check(name, condition, detail=""):
        checks.append((name, bool(condition)))
        print(f"[{'PASS' if condition else 'FAIL'}] {name}" + (f" — {detail}" if detail and not condition else ""))

    try:
        wait_health(base)
        with tempfile.TemporaryDirectory() as data_dir:
            client = load_app(data_dir).app.test_client()

            wrong = client.post("/api/activate", json={"relay_url": base, "auth_token": "nope"}).get_json()
            check("wrong token does not activate", wrong.get("activated") is False, str(wrong)[:300])

            messy = "HTTP" + base[len("http"):] + "/api/pickle/inbox"  # HTTP://127.0.0.1:<port>/api/pickle/inbox
            right = client.post("/api/activate", json={"relay_url": messy, "auth_token": TOKEN}).get_json()
            check("activates after cleaning up uppercase scheme and trailing path", right.get("activated") is True, str(right)[:300])
            check("saved address is the server address only", right.get("activation", {}).get("relay_url") == base,
                  str(right.get("activation")))

            call = {"jsonrpc": "2.0", "id": 1, "method": "tools/call",
                    "params": {"name": "ask_pickle", "arguments": {"text": "Hello from Claude Code"}}}
            req = urllib.request.Request(base + "/mcp", method="POST", data=json.dumps(call).encode(),
                                         headers={"Authorization": "Bearer " + TOKEN, "Content-Type": "application/json"})
            with urllib.request.urlopen(req, timeout=5) as res:
                mid = json.load(res)["result"]["structuredContent"]["id"]
            client.post("/api/sync", json={})
            row = next((m for m in client.get("/api/load").get_json()["messages"] if m["id"] == mid), {})
            check("MCP request classified as 'request'", row.get("direction") == "request", str(row)[:200])

            client.post("/api/disconnect", json={})
            demo = client.post("/api/activate", json={"relay_url": base, "auth_token": TOKEN, "demo": True}).get_json()
            check("opens in test mode", demo.get("demo") is True, str(demo)[:200])
            sync = client.post("/api/sync", json={}).get_json()
            check("test mode blocks sync", sync.get("ok") is False and "Test mode" in sync.get("detail", ""), str(sync)[:200])
            ping = client.post("/api/ping", json={}).get_json()
            check("test mode blocks connection check too", ping.get("reachable") is False and not ping.get("checks"), str(ping)[:200])
            reply = client.post("/api/reply", json={"id": mid, "text": "reply"}).get_json()
            check("test mode reply is queued", reply.get("delivered") is False and reply.get("status") == "queued", str(reply)[:200])
            _, status = http_json(base + f"/api/status?id={mid}&token={TOKEN}")
            check("reply does not reach the relay server", status.get("status") == "pending", str(status)[:200])

        failed = [name for name, ok in checks if not ok]
        print(f"\n{len(checks) - len(failed)}/{len(checks)} passed")
        return 1 if failed else 0
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()


if __name__ == "__main__":
    sys.exit(main())
