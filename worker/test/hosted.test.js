/**
 * Tests for hosted (monthly subscription) mode and storage — `node --test test/hosted.test.js`
 *
 *  · with the subscription key store (SUBSCRIPTIONS) bound, no token means 401; only active subscription keys and owner tokens get in
 *  · unknown id lookup, pending request cap (429), text length cap, malformed percent-encoding
 *  · one storage key per message, migrating the old single "state" key, pruning the oldest answered first past 300
 */
import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";
import { makeEnv, call } from "./fake-env.js";

const ACTIVE_KEY = "vica_" + "a".repeat(32);
const CANCELED_KEY = "vica_" + "b".repeat(32);
const HOSTED = () =>
  makeEnv({ tokens: ["owner-token"], subscriptions: { [ACTIVE_KEY]: "active", [CANCELED_KEY]: "canceled" } });
const bearer = (token) => ({ Authorization: "Bearer " + token });

const mcp = (env, id, name, args, token) =>
  call(worker, env, "/mcp", {
    method: "POST",
    headers: token ? bearer(token) : {},
    body: { jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } },
  });

test("hosted: /health is open and auth is token", async () => {
  const res = await call(worker, makeEnv({ subscriptions: {} }), "/health");
  assert.equal(res.status, 200);
  assert.equal(res.data.auth, "token");
});

test("hosted: no token, unknown token or cancelled subscription key is 401", async () => {
  const env = HOSTED();
  for (const headers of [{}, bearer("nope"), bearer(CANCELED_KEY), bearer("vica_" + "c".repeat(32))]) {
    const res = await call(worker, env, "/api/pickle/inbox", { headers });
    assert.equal(res.status, 401);
  }
});

test("hosted: active subscription key and owner token get in, with separate queues", async () => {
  const env = HOSTED();
  const asked = await call(worker, env, "/api/ask", {
    method: "POST",
    headers: bearer(ACTIVE_KEY),
    body: { text: "subscription key queue only" },
  });
  assert.equal(asked.status, 202);

  const mine = await call(worker, env, "/api/pickle/inbox", { headers: bearer(ACTIVE_KEY) });
  assert.equal(mine.status, 200);
  assert.equal(mine.data.count, 1);

  const owner = await call(worker, env, "/api/pickle/inbox", { headers: bearer("owner-token") });
  assert.equal(owner.status, 200);
  assert.equal(owner.data.count, 0);
});

test("MCP check_pickle_reply — unknown id gives a message, not a TypeError", async () => {
  const res = await mcp(makeEnv(), 1, "check_pickle_reply", { id: "m_nope" });
  assert.equal(res.data.result.isError, true);
  assert.match(res.data.result.content[0].text, /No message with id m_nope/);
});

test("with 200 pending requests, new requests get 429 and MCP gets an error result", async () => {
  const env = makeEnv();
  for (let i = 0; i < 200; i += 1) {
    const res = await call(worker, env, "/api/ask", { method: "POST", body: { text: "request " + i } });
    assert.equal(res.status, 202);
  }
  const full = await call(worker, env, "/api/ask", { method: "POST", body: { text: "overflow" } });
  assert.equal(full.status, 429);
  assert.equal(full.data.error, "queue_full");

  const viaMcp = await mcp(env, 2, "ask_pickle", { text: "overflow" });
  assert.equal(viaMcp.data.result.isError, true);
});

test("requests and replies are cut at 8000 characters", async () => {
  const env = makeEnv();
  const asked = await call(worker, env, "/api/ask", { method: "POST", body: { text: "é".repeat(9000) } });
  await call(worker, env, "/api/pickle/reply", {
    method: "POST",
    body: { id: asked.data.id, text: "ñ".repeat(9000) },
  });
  const status = await call(worker, env, `/api/status?id=${asked.data.id}`);
  assert.equal(status.data.text.length, 8000);
  assert.equal(status.data.reply.length, 8000);
});

test("malformed percent-encoding is 400, not 500", async () => {
  const res = await call(worker, makeEnv(), "/api/ask/%E0");
  assert.equal(res.status, 400);
});

test("stores one key per message and migrates the old single state key on first open", async () => {
  const env = makeEnv();
  const storage = env.storageOf("personal");
  await storage.put("state", {
    messages: [
      { id: "m_old1", from: "app", title: "old", text: "old request", status: "pending", at: "2026-12-01T00:00:00.000Z" },
      { id: "m_old2", from: "app", title: "old", text: "old answered request", status: "answered", reply: "answer", at: "2026-12-01T00:01:00.000Z" },
    ],
  });

  const inbox = await call(worker, env, "/api/pickle/inbox");
  assert.deepEqual(inbox.data.messages.map((m) => m.id), ["m_old1"]);
  assert.equal(await storage.get("state"), undefined);
  assert.deepEqual([...storage.map.keys()].sort(), ["m:m_old1", "m:m_old2"]);

  const status = await call(worker, env, "/api/status?id=m_old2");
  assert.equal(status.data.reply, "answer");
});

test("past 300, deletes the oldest answered messages first and keeps pending requests", async () => {
  const env = makeEnv();
  const waiting = await call(worker, env, "/api/ask", { method: "POST", body: { text: "no reply yet" } });
  const ids = [];
  for (let i = 0; i < 305; i += 1) {
    const asked = await call(worker, env, "/api/ask", { method: "POST", body: { text: "q" + i } });
    await call(worker, env, "/api/pickle/reply", {
      method: "POST",
      body: { id: asked.data.id, text: "a" + i, at: new Date(Date.UTC(2026, 11, 7, 0, 0, i)).toISOString() },
    });
    ids.push(asked.data.id);
  }
  const keys = [...env.storageOf("personal").map.keys()];
  assert.ok(keys.length <= 301, `keys left: ${keys.length}`);
  assert.ok(keys.includes("m:" + waiting.data.id), "pending request is kept");
  assert.ok(keys.includes("m:" + ids[304]), "most recent answer is kept");
  assert.ok(!keys.includes("m:" + ids[0]), "oldest answer is deleted");
});
