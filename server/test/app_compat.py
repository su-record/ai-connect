"""미니앱(app.py) ↔ 이 Node 중계 서버 왕복 스모크 테스트.

`server/test/server.test.js` 가 띄운 서버 주소를 받아서, `mini-app/app.py` 를
Flask 테스트 클라이언트로 실제 실행하고 활성화 → 동기화 → 답장까지 진짜 HTTP 로
확인합니다.

    python3 server/test/app_compat.py http://127.0.0.1:8787

필요: python3, flask, requests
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
    # 앱 코드는 mini-app/pickle_connect 패키지에 있다. 설정(DATA_DIR)을 새로 읽도록 앞서 불러온 것을 지운다.
    for name in [n for n in sys.modules if n == "pickle_connect" or n.startswith("pickle_connect.")]:
        del sys.modules[name]
    spec = importlib.util.spec_from_file_location("pickle_connect_app", REPO_ROOT / "mini-app" / "app.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def main():
    if len(sys.argv) < 2:
        print("사용법: python3 server/test/app_compat.py <중계 서버 주소>")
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
        # 토큰 발급 페이지 확인 코드는 pickle_connect.relay 에 있다. 바꿔치기는 그 모듈에 한다.
        relay = sys.modules["pickle_connect.relay"]

        # 0) 발급 페이지 상태 확인 — 네트워크 없이 응답 코드별 판단 규칙만 본다.
        class _Resp:
            def __init__(self, code):
                self.status_code = code

        original_get = relay.requests.get
        original_enabled = relay.TOKEN_ISSUE_ENABLED
        try:
            relay.TOKEN_ISSUE_ENABLED = False
            status_body = client.get("/api/hosted-status").get_json()
            check(
                "/api/hosted-status 기본 응답 모양",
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

        # 1) 미니앱이 중계 서버에 연결(활성화)한다 — app.py 의 run_checks 가 실제 /health 와 인박스를 부른다.
        res = client.post("/api/activate", json={"relay_url": base, "mode": "byos"})
        body = res.get_json()
        check(
            "app.py /api/activate 통과",
            body.get("activated") is True and body.get("reachable") is True,
            str(body)[:300],
        )

        # 2) 외부 AI 가 피클에게 요청을 넣는다 (POST /api/ask).
        status, asked = http_json(base + "/api/ask", "POST", {"text": "내일 일정 정리해 줘", "title": "일정"})
        check("/api/ask 202 + id", status == 202 and asked.get("id"), str(asked)[:200])
        mid = asked.get("id")

        # 3) 미니앱이 동기화해서 그 요청을 자기 DB 로 가져온다.
        sync = client.post("/api/sync", json={}).get_json()
        check("app.py /api/sync ok", sync.get("ok") is True, str(sync)[:300])
        check("새 요청 1건 반영", sync.get("added") == 1, f"added={sync.get('added')}")

        loaded = client.get("/api/load").get_json()
        message = next((m for m in loaded.get("messages", []) if m["id"] == mid), None)
        check("미니앱 DB 에 id 저장", message is not None)
        if message:
            check("본문 일치", message["body"] == "내일 일정 정리해 줘", message["body"])
            check("제목 일치", message["title"] == "일정", message.get("title", ""))
            check("source=relay", message["source"] == "relay", message.get("source", ""))
            check("status=pending", message["status"] == "pending", message.get("status", ""))

        # 4) 미니앱이 답장을 쓴다 → app.py 가 POST /api/pickle/reply.
        replied = client.post("/api/reply", json={"id": mid, "text": "내일 10시 미팅 하나야."}).get_json()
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
            any(m["id"] == mcp_id for m in client.get("/api/load").get_json().get("messages", [])),
        )

    failed = [name for name, ok, _ in checks if not ok]
    print()
    print(f"{len(checks) - len(failed)}/{len(checks)} 통과")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
