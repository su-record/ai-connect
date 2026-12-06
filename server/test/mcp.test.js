/**
 * Node 중계 서버 MCP 시험 — /mcp initialize·tools/list·tools/call·알림·오류·405/204.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { call, startRelay } from "./relay-harness.js";

test("MCP initialize · tools/list", async (t) => {
  const relay = await startRelay();
  t.after(() => relay.cleanup());

  const init = await call(relay.base, "/mcp", {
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

  const list = await call(relay.base, "/mcp", {
    method: "POST",
    headers: { "MCP-Protocol-Version": "2025-03-26", "Mcp-Session-Id": "mcp-abc" },
    body: { jsonrpc: "2.0", id: 2, method: "tools/list" },
  });
  const names = list.data.result.tools.map((tool) => tool.name).sort();
  assert.deepEqual(names, ["ask_pickle", "check_pickle_reply", "list_pickle_messages"]);
  assert.equal(list.headers.get("mcp-session-id"), "mcp-abc");
  assert.equal(list.headers.get("mcp-protocol-version"), "2025-03-26");
});

test("MCP 알림은 202 로 받고 응답하지 않는다", async (t) => {
  const relay = await startRelay();
  t.after(() => relay.cleanup());

  const res = await call(relay.base, "/mcp", {
    method: "POST",
    body: { jsonrpc: "2.0", method: "notifications/initialized" },
  });
  assert.equal(res.status, 202);
  assert.equal(res.text, "");
});

test("MCP tools/call — ask_pickle → check_pickle_reply → list", async (t) => {
  const relay = await startRelay();
  t.after(() => relay.cleanup());

  const asked = await call(relay.base, "/mcp", {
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
  await call(relay.base, "/api/pickle/reply", {
    method: "POST",
    body: { id, text: "내일 10시 미팅 하나야." },
  });

  const checked = await call(relay.base, "/mcp", {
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

  const list = await call(relay.base, "/mcp", {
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

test("MCP wait_seconds — 피클이 그 사이에 답하면 기다렸다가 답을 돌려준다", async (t) => {
  const relay = await startRelay();
  t.after(() => relay.cleanup());

  const waiting = call(relay.base, "/mcp", {
    method: "POST",
    body: {
      jsonrpc: "2.0",
      id: 20,
      method: "tools/call",
      params: { name: "ask_pickle", arguments: { text: "기다려 줄래", wait_seconds: 10 } },
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 400));

  const inbox = await call(relay.base, "/api/pickle/inbox");
  const id = inbox.data.messages[0].id;
  await call(relay.base, "/api/pickle/reply", { method: "POST", body: { id, text: "바로 답" } });

  const result = await waiting;
  assert.equal(result.data.result.structuredContent.status, "answered");
  assert.equal(result.data.result.structuredContent.reply, "바로 답");
});

test("MCP 모르는 메서드·도구·깨진 JSON", async (t) => {
  const relay = await startRelay();
  t.after(() => relay.cleanup());

  const unknown = await call(relay.base, "/mcp", {
    method: "POST",
    body: { jsonrpc: "2.0", id: 3, method: "nope/nope" },
  });
  assert.equal(unknown.data.error.code, -32601);

  const badTool = await call(relay.base, "/mcp", {
    method: "POST",
    body: { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "nope", arguments: {} } },
  });
  assert.equal(badTool.data.error.code, -32602);

  const parse = await call(relay.base, "/mcp", { method: "POST", body: "{not json" });
  assert.equal(parse.status, 400);
  assert.equal(parse.data.error.code, -32700);

  const batch = await call(relay.base, "/mcp", {
    method: "POST",
    body: [
      { jsonrpc: "2.0", id: 5, method: "ping" },
      { jsonrpc: "2.0", id: 6, method: "resources/list" },
    ],
  });
  assert.ok(Array.isArray(batch.data));
  assert.equal(batch.data.length, 2);
});

test("MCP GET 은 405 (SSE 없음), DELETE 는 204", async (t) => {
  const relay = await startRelay();
  t.after(() => relay.cleanup());

  const res = await call(relay.base, "/mcp");
  assert.equal(res.status, 405);
  assert.equal(res.data.error.code, -32000);

  const deleted = await call(relay.base, "/mcp", { method: "DELETE" });
  assert.equal(deleted.status, 204);
});
