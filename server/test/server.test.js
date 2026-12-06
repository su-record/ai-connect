/**
 * Node relay server tests — run with `node --test test/server.test.js`, no dependencies.
 *
 * Starts a real `node src/index.js` child process and checks it over HTTP.
 * What it checks (MCP is in mcp.test.js, limits and recovery in limits.test.js)
 *  · /health, CORS, 401, X-Relay-Token and query tokens, per-token queue isolation
 *  · /api/ask → /api/pickle/inbox → /api/pickle/reply → /api/status round trip
 *  · the keys mini-app/app.py reads (id·title·text·at·from) stay the same
 *  · /openapi.json (servers[0].url is the request origin)
 *  · DATA_DIR file persistence (restart), serialized concurrent requests
 *  · round-trip smoke test with mini-app/app.py (python3 + flask + requests)
 */
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { SERVER_DIR, call, startRelay } from "./relay-harness.js";

// Where there is no python3 (e.g. Windows), pick the interpreter with PYTHON=python.
const PYTHON = process.env.PYTHON || "python3";

test("GET /health — 200 and service name (open mode)", async (t) => {
  const relay = await startRelay();
  t.after(() => relay.cleanup());

  const res = await call(relay.base, "/health");
  assert.equal(res.status, 200);
  assert.equal(res.data.ok, true);
  assert.equal(res.data.service, "ai-connect-relay");
  assert.equal(res.data.name, "ai-connect-relay");
  assert.equal(res.data.version, "1.2.0");
  assert.equal(res.data.auth, "open");
  assert.ok(!Number.isNaN(Date.parse(res.data.at)));
});

test("root (/) returns the endpoint guide", async (t) => {
  const relay = await startRelay();
  t.after(() => relay.cleanup());

  const res = await call(relay.base, "/");
  assert.equal(res.status, 200);
  assert.equal(res.data.ok, true);
  assert.equal(res.data.endpoints.inbox, "GET /api/pickle/inbox");
});

test("CORS preflight — OPTIONS 204", async (t) => {
  const relay = await startRelay();
  t.after(() => relay.cleanup());

  const res = await call(relay.base, "/api/ask", { method: "OPTIONS" });
  assert.equal(res.status, 204);
  assert.equal(res.headers.get("access-control-allow-origin"), "*");
  assert.match(res.headers.get("access-control-allow-headers"), /Authorization/i);
  assert.match(res.headers.get("access-control-allow-methods"), /DELETE/);
});

test("with a token set, a missing or wrong header is 401 and the right one is 200", async (t) => {
  const relay = await startRelay({ env: { RELAY_TOKEN: "secret-token" } });
  t.after(() => relay.cleanup());

  const health = await call(relay.base, "/health");
  assert.equal(health.data.auth, "token");

  const denied = await call(relay.base, "/api/pickle/inbox");
  assert.equal(denied.status, 401);
  assert.equal(denied.data.error, "unauthorized");
  assert.match(denied.headers.get("www-authenticate"), /Bearer/);

  const allowed = await call(relay.base, "/api/pickle/inbox", { token: "secret-token" });
  assert.equal(allowed.status, 200);

  const wrong = await call(relay.base, "/api/pickle/inbox", { token: "nope" });
  assert.equal(wrong.status, 401);

  const viaHeader = await call(relay.base, "/api/pickle/inbox", {
    headers: { "X-Relay-Token": "secret-token" },
  });
  assert.equal(viaHeader.status, 200);

  const viaQuery = await call(relay.base, "/api/pickle/inbox?token=secret-token");
  assert.equal(viaQuery.status, 200);
});

test("each token gets its own queue (RELAY_TOKENS)", async (t) => {
  const relay = await startRelay({ env: { RELAY_TOKENS: "a-token,b-token" } });
  t.after(() => relay.cleanup());

  const asked = await call(relay.base, "/api/ask", {
    method: "POST",
    token: "a-token",
    body: { text: "A queue only" },
  });
  assert.equal(asked.status, 202);
  assert.equal(asked.data.message.from, "app");

  const inboxB = await call(relay.base, "/api/pickle/inbox", { token: "b-token" });
  assert.equal(inboxB.data.count, 0);

  const inboxA = await call(relay.base, "/api/pickle/inbox", { token: "a-token" });
  assert.equal(inboxA.data.count, 1);

  // With different tokens, status can't see each other's messages either.
  const cross = await call(relay.base, `/api/status?id=${asked.data.id}`, { token: "b-token" });
  assert.equal(cross.status, 404);
});

test("round trip: ask → inbox → reply → status", async (t) => {
  const relay = await startRelay();
  t.after(() => relay.cleanup());

  const asked = await call(relay.base, "/api/ask", {
    method: "POST",
    body: { text: "Take a look at the build script", title: "Build" },
  });
  assert.equal(asked.status, 202);
  assert.equal(asked.data.ok, true);
  assert.match(asked.data.id, /^m_[0-9a-f]{10}$/);
  assert.equal(asked.data.message.from, "app");
  assert.match(asked.data.poll.url, /\/api\/status\?id=m_/);
  const id = asked.data.id;

  const inbox = await call(relay.base, "/api/pickle/inbox");
  assert.equal(inbox.data.count, 1);
  const item = inbox.data.messages[0];
  // keys read by upsert_relay in mini-app/app.py
  assert.equal(item.id, id);
  assert.equal(item.title, "Build");
  assert.equal(item.text, "Take a look at the build script");
  assert.equal(item.from, "app");
  assert.ok(!Number.isNaN(Date.parse(item.at)));
  assert.equal(item.status, "pending");

  const replied = await call(relay.base, "/api/pickle/reply", {
    method: "POST",
    body: { id, text: "Signing script passes. Just check the notarize step." },
  });
  assert.equal(replied.status, 200);
  assert.equal(replied.data.ok, true);
  assert.equal(replied.data.status, "answered");

  const status = await call(relay.base, `/api/status?id=${id}`);
  assert.equal(status.data.status, "answered");
  assert.equal(status.data.pending, false);
  assert.match(status.data.reply, /notarize/);
  assert.ok(!Number.isNaN(Date.parse(status.data.answered_at)));

  const after = await call(relay.base, "/api/pickle/inbox");
  assert.equal(after.data.count, 0, "answered requests leave the inbox");

  // The inbox gives the same result over POST (some apps poll with POST)
  const posted = await call(relay.base, "/api/pickle/inbox", { method: "POST" });
  assert.equal(posted.status, 200);
  assert.equal(posted.data.count, 0);

  const all = await call(relay.base, "/api/pickle/inbox?include=all");
  assert.equal(all.data.count, 1);

  const stats = await call(relay.base, "/api/status");
  assert.equal(stats.data.total, 1);
  assert.equal(stats.data.pending, 0);
  assert.equal(stats.data.answered, 1);
});

test("path lookup /api/ask/:id and unknown id", async (t) => {
  const relay = await startRelay();
  t.after(() => relay.cleanup());

  const asked = await call(relay.base, "/api/ask", { method: "POST", body: { text: "hello" } });
  const viaPath = await call(relay.base, `/api/ask/${asked.data.id}`);
  assert.equal(viaPath.data.id, asked.data.id);

  const missing = await call(relay.base, "/api/status?id=m_nope");
  assert.equal(missing.status, 404);
  assert.equal(missing.data.error, "message_not_found");

  const badReply = await call(relay.base, "/api/pickle/reply", {
    method: "POST",
    body: { id: "m_nope", text: "x" },
  });
  assert.equal(badReply.status, 404);

  const noText = await call(relay.base, "/api/ask", { method: "POST", body: {} });
  assert.equal(noText.status, 400);
  assert.equal(noText.data.error, "missing_text");

  const noId = await call(relay.base, "/api/pickle/reply", { method: "POST", body: { text: "x" } });
  assert.equal(noId.status, 400);
  assert.equal(noId.data.error, "missing_id");
});

test("reply accepts a reply key instead of text, plus an at field (app.py format)", async (t) => {
  const relay = await startRelay();
  t.after(() => relay.cleanup());

  const asked = await call(relay.base, "/api/ask", { method: "POST", body: { text: "question" } });
  const res = await call(relay.base, "/api/pickle/reply", {
    method: "POST",
    body: { id: asked.data.id, reply: "answer", at: "2026-12-06T10:00:00+09:00", status: "done" },
  });
  assert.equal(res.status, 200);
  const status = await call(relay.base, `/api/status?id=${asked.data.id}`);
  assert.equal(status.data.status, "answered");
  assert.equal(status.data.reply, "answer");
  assert.equal(status.data.answered_at, "2026-12-06T10:00:00+09:00");
});

test("messages list and filters", async (t) => {
  const relay = await startRelay();
  t.after(() => relay.cleanup());

  await call(relay.base, "/api/ask", { method: "POST", body: { text: "one" } });
  const second = await call(relay.base, "/api/ask", { method: "POST", body: { text: "two" } });
  await call(relay.base, "/api/pickle/reply", {
    method: "POST",
    body: { id: second.data.id, text: "reply to two" },
  });

  const pending = await call(relay.base, "/api/messages?status=pending");
  assert.equal(pending.data.count, 1);
  assert.equal(pending.data.messages[0].text, "one");

  const answered = await call(relay.base, "/api/messages?status=answered");
  assert.equal(answered.data.count, 1);
  assert.equal(answered.data.messages[0].reply, "reply to two");

  const limited = await call(relay.base, "/api/messages?limit=1");
  assert.equal(limited.data.count, 1);
});

test("GET /openapi.json — servers[0].url is the request origin", async (t) => {
  const relay = await startRelay();
  t.after(() => relay.cleanup());

  const res = await call(relay.base, "/openapi.json");
  assert.equal(res.status, 200);
  assert.equal(res.data.openapi, "3.1.0");
  assert.equal(res.data.servers[0].url, relay.base);
  assert.equal(res.headers.get("cache-control"), "public, max-age=300");
  assert.ok(res.data.paths["/api/ask"].post.operationId);
  assert.ok(res.data.paths["/api/status"].get.operationId);
  assert.ok(res.data.paths["/api/messages"].get.operationId);
  // ChatGPT Actions rejects duplicate operationIds.
  const ids = Object.values(res.data.paths)
    .flatMap((pathEntry) => Object.values(pathEntry))
    .map((op) => op.operationId);
  assert.equal(new Set(ids).size, ids.length);
});

test("unknown paths and disallowed methods are 404 JSON", async (t) => {
  const relay = await startRelay();
  t.after(() => relay.cleanup());

  const res = await call(relay.base, "/nope");
  assert.equal(res.status, 404);
  assert.equal(res.data.error, "not_found");

  const wrongMethod = await call(relay.base, "/api/ask");
  assert.equal(wrongMethod.status, 404);
});

test("file persistence — messages survive a server restart", async (t) => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "pickle-relay-persist-"));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));

  const first = await startRelay({ dataDir });
  const asked = await call(first.base, "/api/ask", { method: "POST", body: { text: "after restart" } });
  const id = asked.data.id;
  await first.stop();

  // The queue file was really created under DATA_DIR
  const files = await fs.readdir(path.join(dataDir, "queues"));
  assert.deepEqual(files, ["personal.json"]);

  const second = await startRelay({ dataDir });
  t.after(() => second.cleanup());
  const status = await call(second.base, `/api/status?id=${id}`);
  assert.equal(status.status, 200);
  assert.equal(status.data.status, "pending");
  assert.equal(status.data.text, "after restart");

  await call(second.base, "/api/pickle/reply", { method: "POST", body: { id, text: "answer" } });
  await second.stop();

  const third = await startRelay({ dataDir });
  t.after(() => third.cleanup());
  const after = await call(third.base, `/api/status?id=${id}`);
  assert.equal(after.data.status, "answered");
  assert.equal(after.data.reply, "answer");
});

test("concurrent requests don't corrupt the queue (serialized file writes)", async (t) => {
  const relay = await startRelay();
  t.after(() => relay.cleanup());

  const asked = await Promise.all(
    Array.from({ length: 30 }, (_, i) =>
      call(relay.base, "/api/ask", { method: "POST", body: { text: `concurrent ${i}` } }),
    ),
  );
  const ids = new Set(asked.map((res) => res.data.id));
  assert.equal(ids.size, 30);

  const inbox = await call(relay.base, "/api/pickle/inbox");
  assert.equal(inbox.data.count, 30);

  // Replies concurrently too
  await Promise.all(
    [...ids].map((id) => call(relay.base, "/api/pickle/reply", { method: "POST", body: { id, text: "ok" } })),
  );
  const stats = await call(relay.base, "/api/status");
  assert.equal(stats.data.total, 30);
  assert.equal(stats.data.answered, 30);
});

test("mini-app/app.py round-trip smoke (python3 + flask + requests)", async (t) => {
  const probe = spawnSync(PYTHON, ["-c", "import flask, requests"], { encoding: "utf8" });
  if (probe.status !== 0) {
    t.skip("python3/flask/requests not available, skipping.");
    return;
  }

  const relay = await startRelay();
  t.after(() => relay.cleanup());

  const run = spawnSync(PYTHON, [path.join(SERVER_DIR, "test", "app_compat.py"), relay.base], {
    encoding: "utf8",
    timeout: 60000,
  });
  assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
  assert.match(run.stdout, /passed/);
  assert.doesNotMatch(run.stdout, /\[FAIL\]/);
});
