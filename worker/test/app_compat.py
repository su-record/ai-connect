"""미니앱(app.py) ↔ 중계 서버(worker) 왕복 호환성 테스트.

`mini-app/app.py` 를 실제로 불러 Flask 테스트 클라이언트로 돌리고, 그 앞에
`worker/test/serve.js`(같은 Worker 코드를 Node http 로 감싼 것)를 띄워서
활성화 → 동기화 → 답장 까지 진짜 HTTP 로 확인합니다.

    cd worker && python3 test/app_compat.py

필요: python3, flask, requests, node (18+)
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
    raise RuntimeError("worker 테스트 서버가 뜨지 않았습니다: " + base)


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
    # 앱 코드는 mini-app/pickle_connect 패키지에 있다. 설정(DATA_DIR)을 새로 읽도록 앞서 불러온 것을 지운다.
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
        check("서비스 이름", health.get("service") == "pickle-connect-relay", str(health))

        with tempfile.TemporaryDirectory() as data_dir:
            app_module = load_app(data_dir)
            client = app_module.app.test_client()

            # 1) 미니앱이 중계 서버에 연결(활성화)한다 — app.py 의 run_checks 가 실제 /health 와 인박스를 부른다.
            res = client.post("/api/activate", json={"relay_url": base, "mode": "byos"})
            body = res.get_json()
            check("app.py /api/activate 통과", body.get("activated") is True and body.get("reachable") is True, str(body)[:300])

            # 2) 외부 AI 가 피클에게 요청을 넣는다 (Worker /api/ask).
            status, asked = http_json(base + "/api/ask", "POST", {"text": "내일 일정 정리해 줘", "title": "일정"})
            check("/api/ask 202 + id", status == 202 and asked.get("id"), str(asked)[:200])
            mid = asked["id"]

            # 3) 미니앱이 동기화해서 그 요청을 자기 DB 로 가져온다.
            res = client.post("/api/sync", json={})
            sync = res.get_json()
            check("app.py /api/sync ok", sync.get("ok") is True, str(sync)[:300])
            check("새 요청 1건 반영", sync.get("added") == 1, f"added={sync.get('added')}")

            loaded = client.get("/api/load").get_json()
            message = next((m for m in loaded["messages"] if m["id"] == mid), None)
            check("미니앱 DB 에 id 저장", message is not None)
            if message:
                check("본문 일치", message["body"] == "내일 일정 정리해 줘", message["body"])
                check("제목 일치", message["title"] == "일정", message.get("title", ""))
                check("source=relay", message["source"] == "relay", message.get("source", ""))
                check("status=pending", message["status"] == "pending", message.get("status", ""))

            # 4) 미니앱이 답장을 쓴다 → app.py 가 Worker 로 POST /api/pickle/reply.
            res = client.post("/api/reply", json={"id": mid, "text": "내일 10시 미팅 하나야."})
            replied = res.get_json()
            check("app.py /api/reply 전송", replied.get("delivered") is True, str(replied)[:300])
            check("status=done", replied.get("status") == "done", str(replied.get("status")))

            # 5) 외부 AI 가 답을 조회한다.
            status, checked = http_json(base + f"/api/status?id={mid}")
            check("/api/status answered", checked.get("status") == "answered", str(checked)[:300])
            check("답장 내용 일치", checked.get("reply") == "내일 10시 미팅 하나야.", str(checked.get("reply"))[:120])

            # 6) 답한 요청은 다음 동기화에서 다시 들어오지 않는다.
            sync2 = client.post("/api/sync", json={}).get_json()
            check("재동기화 added=0", sync2.get("added") == 0, f"added={sync2.get('added')}")

            # 7) MCP 로 같은 큐에 요청을 넣고, 미니앱이 그것도 동기화한다.
            status, mcp = http_json(
                base + "/mcp",
                "POST",
                {
                    "jsonrpc": "2.0",
                    "id": 1,
                    "method": "tools/call",
                    "params": {"name": "ask_pickle", "arguments": {"text": "MCP 쪽 요청"}},
                },
            )
            mcp_id = (mcp.get("result", {}).get("structuredContent") or {}).get("id")
            check("MCP ask_pickle id", bool(mcp_id), str(mcp)[:300])
            sync3 = client.post("/api/sync", json={}).get_json()
            check("MCP 요청도 동기화", sync3.get("added") == 1, f"added={sync3.get('added')}")
            check(
                "같은 큐 공유",
                any(m["id"] == mcp_id for m in client.get("/api/load").get_json()["messages"]),
            )

        failed = [name for name, ok, _ in checks if not ok]
        print()
        print(f"{len(checks) - len(failed)}/{len(checks)} 통과")
        return 1 if failed else 0
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()


if __name__ == "__main__":
    sys.exit(main())
