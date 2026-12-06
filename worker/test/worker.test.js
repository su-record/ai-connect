/**
 * Worker 단위 테스트 — 의존성 없이 `node test/worker.test.js` 로 실행.
 *
 * 확인하는 것
 *  · /health, CORS, 401
 *  · /api/ask → /api/pickle/inbox → /api/pickle/reply → /api/status 왕복
 *  · mini-app/app.py 가 읽는 키(id·title·text·at·from) 그대로인지
 *  · /mcp initialize·tools/list·tools/call
 *  · /openapi.json (servers[0].url 이 요청 origin 인지)
 */
import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";
import { makeEnv, call } from "./fake-env.js";

const OPEN = () => makeEnv();
const LOCKED = () => makeEnv({ tokens: ["secret-token"] });

test("GET /health — 200 과 서비스 이름", async () => {
  const res = await call(worker, OPEN(), "/health");
  assert.equal(res.status, 200);
  assert.equal(res.data.ok, true);
  assert.equal(res.data.service, "pickle-connect-relay");
  assert.equal(res.data.auth, "open");
});

test("CORS preflight — OPTIONS 204", async () => {
  const res = await call(worker, OPEN(), "/api/ask", { method: "OPTIONS" });
  assert.equal(res.status, 204);
  assert.equal(res.headers.get("access-control-allow-origin"), "*");
  assert.match(res.headers.get("access-control-allow-headers"), /Authorization/i);
});

test("토큰이 걸리면 헤더 없이는 401", async () => {
  const env = LOCKED();
  const denied = await call(worker, env, "/api/pickle/inbox");
  assert.equal(denied.status, 401);
  assert.match(denied.headers.get("www-authenticate"), /Bearer/);

  const allowed = await call(worker, env, "/api/pickle/inbox", {
    headers: { Authorization: "Bearer secret-token" },
  });
  assert.equal(allowed.status, 200);

  const wrong = await call(worker, env, "/api/pickle/inbox", {
    headers: { Authorization: "Bearer nope" },
  });
  assert.equal(wrong.status, 401);
});

test("쿼리 토큰도 받는다 (?token=)", async () => {
  const res = await call(worker, LOCKED(), "/api/pickle/inbox?token=secret-token");
  assert.equal(res.status, 200);
});

test("토큰마다 큐가 분리된다", async () => {
  const env = makeEnv({ tokens: ["a-token", "b-token"] });
  await call(worker, env, "/api/ask", {
    method: "POST",
    headers: { Authorization: "Bearer a-token" },
    body: { text: "A 큐에만" },
  });
  const inboxB = await call(worker, env, "/api/pickle/inbox", {
    headers: { Authorization: "Bearer b-token" },
  });
  assert.equal(inboxB.data.count, 0);

  const inboxA = await call(worker, env, "/api/pickle/inbox", {
    headers: { Authorization: "Bearer a-token" },
  });
  assert.equal(inboxA.data.count, 1);
});

test("왕복: ask → inbox → reply → status", async () => {
  const env = OPEN();

  const asked = await call(worker, env, "/api/ask", {
    method: "POST",
    body: { text: "빌드 스크립트 봐 줘", title: "빌드" },
  });
  assert.equal(asked.status, 202);
  assert.equal(asked.data.ok, true);
  assert.match(asked.data.id, /^m_[0-9a-f]{10}$/);
  const id = asked.data.id;

  const inbox = await call(worker, env, "/api/pickle/inbox");
  assert.equal(inbox.data.count, 1);
  const item = inbox.data.messages[0];
  // mini-app/app.py 의 upsert_relay 가 읽는 키들
  assert.equal(item.id, id);
  assert.equal(item.title, "빌드");
  assert.equal(item.text, "빌드 스크립트 봐 줘");
  assert.equal(item.from, "app");
  assert.ok(!Number.isNaN(Date.parse(item.at)));
  assert.equal(item.status, "pending");

  const replied = await call(worker, env, "/api/pickle/reply", {
    method: "POST",
    body: { id, text: "서명 스크립트는 통과. notarize 단계만 봐." },
  });
  assert.equal(replied.status, 200);
  assert.equal(replied.data.ok, true);

  const status = await call(worker, env, `/api/status?id=${id}`);
  assert.equal(status.data.status, "answered");
  assert.equal(status.data.pending, false);
  assert.match(status.data.reply, /notarize/);

  const after = await call(worker, env, "/api/pickle/inbox");
  assert.equal(after.data.count, 0, "답한 요청은 인박스에서 빠진다");

  const all = await call(worker, env, "/api/pickle/inbox?include=all");
  assert.equal(all.data.count, 1);
});

test("경로형 조회 /api/ask/:id 와 없는 id", async () => {
  const env = OPEN();
  const asked = await call(worker, env, "/api/ask", { method: "POST", body: { text: "안녕" } });
  const viaPath = await call(worker, env, `/api/ask/${asked.data.id}`);
  assert.equal(viaPath.data.id, asked.data.id);

  const missing = await call(worker, env, "/api/status?id=m_nope");
  assert.equal(missing.status, 404);

  const badReply = await call(worker, env, "/api/pickle/reply", {
    method: "POST",
    body: { id: "m_nope", text: "x" },
  });
  assert.equal(badReply.status, 404);
});

test("reply 는 text 대신 reply 키, at 을 줘도 받는다 (app.py 형식)", async () => {
  const env = OPEN();
  const asked = await call(worker, env, "/api/ask", { method: "POST", body: { text: "질문" } });
  const res = await call(worker, env, "/api/pickle/reply", {
    method: "POST",
    body: { id: asked.data.id, text: "답", at: "2026-12-06T10:00:00+09:00", status: "done" },
  });
  assert.equal(res.status, 200);
  const status = await call(worker, env, `/api/status?id=${asked.data.id}`);
  assert.equal(status.data.status, "answered");
  assert.equal(status.data.status === "answered", true);
});

test("messages 목록과 목록 필터", async () => {
  const env = OPEN();
  await call(worker, env, "/api/ask", { method: "POST", body: { text: "하나" } });
  const second = await call(worker, env, "/api/ask", { method: "POST", body: { text: "둘" } });
  await call(worker, env, "/api/pickle/reply", {
    method: "POST",
    body: { id: second.data.id, text: "둘 답" },
  });

  const pending = await call(worker, env, "/api/messages?status=pending");
  assert.equal(pending.data.count, 1);
  assert.equal(pending.data.messages[0].text, "하나");

  const answered = await call(worker, env, "/api/messages?status=answered");
  assert.equal(answered.data.count, 1);
  assert.equal(answered.data.messages[0].reply, "둘 답");
});

test("MCP initialize · tools/list", async () => {
  const env = OPEN();
  const init = await call(worker, env, "/mcp", {
    method: "POST",
    body: {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "0" } },
    },
  });
  assert.equal(init.status, 200);
  assert.equal(init.data.result.protocolVersion, "2025-06-18");
  assert.equal(init.data.result.serverInfo.name, "pickle-connect");
  assert.ok(init.headers.get("mcp-session-id"));

  const list = await call(worker, env, "/mcp", {
    method: "POST",
    body: { jsonrpc: "2.0", id: 2, method: "tools/list" },
  });
  const names = list.data.result.tools.map((tool) => tool.name).sort();
  assert.deepEqual(names, ["ask_pickle", "check_pickle_reply", "list_pickle_messages"]);
});

test("MCP 알림은 202 로 받고 응답하지 않는다", async () => {
  const res = await call(worker, OPEN(), "/mcp", {
    method: "POST",
    body: { jsonrpc: "2.0", method: "notifications/initialized" },
  });
  assert.equal(res.status, 202);
  assert.equal(res.text, "");
});

test("MCP tools/call — ask_pickle → check_pickle_reply → list", async () => {
  const env = OPEN();

  const asked = await call(worker, env, "/mcp", {
    method: "POST",
    body: {
      jsonrpc: "2.0",
      id: 10,
      method: "tools/call",
      params: { name: "ask_pickle", arguments: { text: "내일 일정 정리해 줘", title: "일정" } },
    },
  });
  assert.equal(asked.data.result.isError, false);
  const id = asked.data.result.structuredContent.id;
  assert.match(id, /^m_/);
  assert.equal(asked.data.result.structuredContent.status, "pending");

  // 피클이 답한 상황
  await call(worker, env, "/api/pickle/reply", {
    method: "POST",
    body: { id, text: "내일 10시 미팅 하나야." },
  });

  const checked = await call(worker, env, "/mcp", {
    method: "POST",
    body: {
      jsonrpc: "2.0",
      id: 11,
      method: "tools/call",
      params: { name: "check_pickle_reply", arguments: { id } },
    },
  });
  assert.equal(checked.data.result.structuredContent.status, "answered");
  assert.match(checked.data.result.content[0].text, /10시 미팅/);

  const list = await call(worker, env, "/mcp", {
    method: "POST",
    body: {
      jsonrpc: "2.0",
      id: 12,
      method: "tools/call",
      params: { name: "list_pickle_messages", arguments: { status: "all", limit: 5 } },
    },
  });
  assert.equal(list.data.result.structuredContent.count, 1);
});

test("MCP 모르는 메서드·도구는 오류", async () => {
  const env = OPEN();
  const unknown = await call(worker, env, "/mcp", {
    method: "POST",
    body: { jsonrpc: "2.0", id: 3, method: "nope/nope" },
  });
  assert.equal(unknown.data.error.code, -32601);

  const badTool = await call(worker, env, "/mcp", {
    method: "POST",
    body: { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "nope", arguments: {} } },
  });
  assert.equal(badTool.data.error.code, -32602);
});

test("MCP GET 은 405 (SSE 없음)", async () => {
  const res = await call(worker, OPEN(), "/mcp");
  assert.equal(res.status, 405);
});

test("GET /openapi.json — servers[0].url 이 요청 origin", async () => {
  const res = await call(worker, OPEN(), "/openapi.json");
  assert.equal(res.status, 200);
  assert.equal(res.data.openapi, "3.1.0");
  assert.equal(res.data.servers[0].url, "https://relay.test");
  assert.ok(res.data.paths["/api/ask"].post.operationId);
  assert.ok(res.data.paths["/api/status"].get.operationId);
  assert.ok(res.data.paths["/api/messages"].get.operationId);
  // ChatGPT Actions 는 operationId 가 중복되면 거절한다.
  const ids = Object.values(res.data.paths)
    .flatMap((path) => Object.values(path))
    .map((op) => op.operationId);
  assert.equal(new Set(ids).size, ids.length);
});

test("없는 주소는 404 JSON", async () => {
  const res = await call(worker, OPEN(), "/nope");
  assert.equal(res.status, 404);
  assert.equal(res.data.error, "not_found");
});
