"""미니앱(app.py) 규칙 시험 — 토큰이 걸린 중계 서버 앞에서 확인합니다.

    cd worker && python3 test/app_rules.py

  · 틀린 토큰으로는 활성화되지 않는다(/health 는 토큰 없이도 열려 있으므로 인박스까지 통과해야 한다)
  · 대문자 스킴(HTTPS://)과 실수로 붙인 문 경로(/api/pickle/inbox)는 정리해서 받는다
  · MCP·다른 앱이 보낸 요청도 '요청'(APP → PICKLE)으로 분류한다
  · 테스트 모드에서는 동기화·연결 확인·답장 전송이 중계 서버로 나가지 않는다

필요: python3, flask, requests, node (18+)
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
            check("틀린 토큰은 활성화 안 됨", wrong.get("activated") is False, str(wrong)[:300])

            messy = "HTTP" + base[len("http"):] + "/api/pickle/inbox"  # HTTP://127.0.0.1:포트/api/pickle/inbox
            right = client.post("/api/activate", json={"relay_url": messy, "auth_token": TOKEN}).get_json()
            check("대문자 스킴·꼬리 경로 정리 후 활성화", right.get("activated") is True, str(right)[:300])
            check("저장된 주소는 서버 주소만", right.get("activation", {}).get("relay_url") == base,
                  str(right.get("activation")))

            call = {"jsonrpc": "2.0", "id": 1, "method": "tools/call",
                    "params": {"name": "ask_pickle", "arguments": {"text": "클로드 코드에서 안녕"}}}
            req = urllib.request.Request(base + "/mcp", method="POST", data=json.dumps(call).encode(),
                                         headers={"Authorization": "Bearer " + TOKEN, "Content-Type": "application/json"})
            with urllib.request.urlopen(req, timeout=5) as res:
                mid = json.load(res)["result"]["structuredContent"]["id"]
            client.post("/api/sync", json={})
            row = next((m for m in client.get("/api/load").get_json()["messages"] if m["id"] == mid), {})
            check("MCP 요청은 '요청'으로 분류", row.get("direction") == "request", str(row)[:200])

            client.post("/api/disconnect", json={})
            demo = client.post("/api/activate", json={"relay_url": base, "auth_token": TOKEN, "demo": True}).get_json()
            check("테스트 모드로 열림", demo.get("demo") is True, str(demo)[:200])
            sync = client.post("/api/sync", json={}).get_json()
            check("테스트 모드 동기화는 막힘", sync.get("ok") is False and "테스트 모드" in sync.get("detail", ""), str(sync)[:200])
            ping = client.post("/api/ping", json={}).get_json()
            check("테스트 모드 연결 확인도 막힘", ping.get("reachable") is False and not ping.get("checks"), str(ping)[:200])
            reply = client.post("/api/reply", json={"id": mid, "text": "답"}).get_json()
            check("테스트 모드 답장은 발송 대기", reply.get("delivered") is False and reply.get("status") == "queued", str(reply)[:200])
            _, status = http_json(base + f"/api/status?id={mid}&token={TOKEN}")
            check("중계 서버에는 답장이 가지 않음", status.get("status") == "pending", str(status)[:200])

        failed = [name for name, ok in checks if not ok]
        print(f"\n{len(checks) - len(failed)}/{len(checks)} 통과")
        return 1 if failed else 0
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()


if __name__ == "__main__":
    sys.exit(main())
