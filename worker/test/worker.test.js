/**
 * Worker unit tests — run with `node test/worker.test.js`, no dependencies.
 *
 * What it checks
 *  · /health, CORS, 401
 *  · /api/ask → /api/pickle/inbox → /api/pickle/reply → /api/status round trip
 *  · the keys mini-app/app.py reads (id·title·text·at·from) stay the same
 *  · /mcp initialize·tools/list·tools/call
 *  · /openapi.json (servers[0].url is the request origin)
 */
import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";
import { makeEnv, call } from "./fake-env.js";

const OPEN = () => makeEnv();
const LOCKED = () => makeEnv({ tokens: ["secret-token"] });

test("GET /health — 200 and service name", async () => {
  const res = await call(worker, OPEN(), "/health");
  assert.equal(res.status, 200);
  assert.equal(res.data.ok, true);
  assert.equal(res.data.service, "ai-connect-relay");
  assert.equal(res.data.auth, "open");
});

test("CORS preflight — OPTIONS 204", async () => {
  const res = await call(worker, OPEN(), "/api/ask", { method: "OPTIONS" });
  assert.equal(res.status, 204);
  assert.equal(res.headers.get("access-control-allow-origin"), "*");
  assert.match(res.headers.get("access-control-allow-headers"), /Authorization/i);
});

test("with a token set, no header means 401", async () => {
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

test("accepts a query token too (?token=)", async () => {
  const res = await call(worker, LOCKED(), "/api/pickle/inbox?token=secret-token");
  assert.equal(res.status, 200);
});

test("each token gets its own queue", async () => {
  const env = makeEnv({ tokens: ["a-token", "b-token"] });
  await call(worker, env, "/api/ask", {
    method: "POST",
    headers: { Authorization: "Bearer a-token" },
    body: { text: "A queue only" },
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

test("round trip: ask → inbox → reply → status", async () => {
  const env = OPEN();

  const asked = await call(worker, env, "/api/ask", {
    method: "POST",
    body: { text: "Take a look at the build script", title: "Build" },
  });
  assert.equal(asked.status, 202);
  assert.equal(asked.data.ok, true);
  assert.match(asked.data.id, /^m_[0-9a-f]{10}$/);
  const id = asked.data.id;

  const inbox = await call(worker, env, "/api/pickle/inbox");
  assert.equal(inbox.data.count, 1);
  const item = inbox.data.messages[0];
  // keys read by upsert_relay in mini-app/app.py
  assert.equal(item.id, id);
  assert.equal(item.title, "Build");
  assert.equal(item.text, "Take a look at the build script");
  assert.equal(item.from, "app");
  assert.ok(!Number.isNaN(Date.parse(item.at)));
  assert.equal(item.status, "pending");

  const replied = await call(worker, env, "/api/pickle/reply", {
    method: "POST",
    body: { id, text: "Signing script passes. Just check the notarize step." },
  });
  assert.equal(replied.status, 200);
  assert.equal(replied.data.ok, true);

  const status = await call(worker, env, `/api/status?id=${id}`);
  assert.equal(status.data.status, "answered");
  assert.equal(status.data.pending, false);
  assert.match(status.data.reply, /notarize/);

  const after = await call(worker, env, "/api/pickle/inbox");
  assert.equal(after.data.count, 0, "answered requests leave the inbox");

  const all = await call(worker, env, "/api/pickle/inbox?include=all");
  assert.equal(all.data.count, 1);
});

test("path lookup /api/ask/:id and unknown id", async () => {
  const env = OPEN();
  const asked = await call(worker, env, "/api/ask", { method: "POST", body: { text: "hello" } });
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

test("reply accepts a reply key instead of text, plus an at field (app.py format)", async () => {
  const env = OPEN();
  const asked = await call(worker, env, "/api/ask", { method: "POST", body: { text: "question" } });
  const res = await call(worker, env, "/api/pickle/reply", {
    method: "POST",
    body: { id: asked.data.id, text: "answer", at: "2026-12-06T10:00:00+09:00", status: "done" },
  });
  assert.equal(res.status, 200);
  const status = await call(worker, env, `/api/status?id=${asked.data.id}`);
  assert.equal(status.data.status, "answered");
  assert.equal(status.data.status === "answered", true);
});

test("messages list and filters", async () => {
  const env = OPEN();
  await call(worker, env, "/api/ask", { method: "POST", body: { text: "one" } });
  const second = await call(worker, env, "/api/ask", { method: "POST", body: { text: "two" } });
  await call(worker, env, "/api/pickle/reply", {
    method: "POST",
    body: { id: second.data.id, text: "reply to two" },
  });

  const pending = await call(worker, env, "/api/messages?status=pending");
  assert.equal(pending.data.count, 1);
  assert.equal(pending.data.messages[0].text, "one");

  const answered = await call(worker, env, "/api/messages?status=answered");
  assert.equal(answered.data.count, 1);
  assert.equal(answered.data.messages[0].reply, "reply to two");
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
  assert.equal(init.data.result.serverInfo.name, "ai-connect");
  assert.ok(init.headers.get("mcp-session-id"));

  const list = await call(worker, env, "/mcp", {
    method: "POST",
    body: { jsonrpc: "2.0", id: 2, method: "tools/list" },
  });
  const names = list.data.result.tools.map((tool) => tool.name).sort();
  assert.deepEqual(names, ["ask_pickle", "check_pickle_reply", "list_pickle_messages"]);
});

test("MCP notifications get 202 and no response", async () => {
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
      params: { name: "ask_pickle", arguments: { text: "Summarize tomorrow's schedule", title: "Schedule" } },
    },
  });
  assert.equal(asked.data.result.isError, false);
  const id = asked.data.result.structuredContent.id;
  assert.match(id, /^m_/);
  assert.equal(asked.data.result.structuredContent.status, "pending");

  // Pickle has replied
  await call(worker, env, "/api/pickle/reply", {
    method: "POST",
    body: { id, text: "One meeting at 10 tomorrow." },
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
  assert.match(checked.data.result.content[0].text, /meeting at 10/);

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

test("MCP unknown methods and tools are errors", async () => {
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

test("MCP GET is 405 (no SSE)", async () => {
  const res = await call(worker, OPEN(), "/mcp");
  assert.equal(res.status, 405);
});

test("GET /openapi.json — servers[0].url is the request origin", async () => {
  const res = await call(worker, OPEN(), "/openapi.json");
  assert.equal(res.status, 200);
  assert.equal(res.data.openapi, "3.1.0");
  assert.equal(res.data.servers[0].url, "https://relay.test");
  assert.ok(res.data.paths["/api/ask"].post.operationId);
  assert.ok(res.data.paths["/api/status"].get.operationId);
  assert.ok(res.data.paths["/api/messages"].get.operationId);
  // ChatGPT Actions rejects duplicate operationIds.
  const ids = Object.values(res.data.paths)
    .flatMap((path) => Object.values(path))
    .map((op) => op.operationId);
  assert.equal(new Set(ids).size, ids.length);
});

test("unknown path is 404 JSON", async () => {
  const res = await call(worker, OPEN(), "/nope");
  assert.equal(res.status, 404);
  assert.equal(res.data.error, "not_found");
});
