/**
 * 호스팅(월 구독) 모드와 저장 방식 시험 — `node --test test/hosted.test.js`
 *
 *  · 구독 키 저장소(SUBSCRIPTIONS)를 붙이면 토큰 없이는 401, 사용 중인 구독 키·주인 토큰만 통과
 *  · 없는 id 확인, 대기 요청 상한(429), 글자 수 상한, 깨진 퍼센트 인코딩
 *  · 메시지마다 한 칸 저장, 예전 "state" 한 칸 형식 옮기기, 300건 넘으면 오래 전에 답한 것부터 정리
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

test("호스팅: /health 는 열려 있고 auth 는 token", async () => {
  const res = await call(worker, makeEnv({ subscriptions: {} }), "/health");
  assert.equal(res.status, 200);
  assert.equal(res.data.auth, "token");
});

test("호스팅: 토큰 없음·모르는 토큰·해지된 구독 키는 401", async () => {
  const env = HOSTED();
  for (const headers of [{}, bearer("nope"), bearer(CANCELED_KEY), bearer("vica_" + "c".repeat(32))]) {
    const res = await call(worker, env, "/api/pickle/inbox", { headers });
    assert.equal(res.status, 401);
  }
});

test("호스팅: 사용 중인 구독 키와 주인 토큰은 통과하고 큐가 서로 나뉜다", async () => {
  const env = HOSTED();
  const asked = await call(worker, env, "/api/ask", {
    method: "POST",
    headers: bearer(ACTIVE_KEY),
    body: { text: "구독 키 큐에만" },
  });
  assert.equal(asked.status, 202);

  const mine = await call(worker, env, "/api/pickle/inbox", { headers: bearer(ACTIVE_KEY) });
  assert.equal(mine.status, 200);
  assert.equal(mine.data.count, 1);

  const owner = await call(worker, env, "/api/pickle/inbox", { headers: bearer("owner-token") });
  assert.equal(owner.status, 200);
  assert.equal(owner.data.count, 0);
});

test("MCP check_pickle_reply — 없는 id 는 TypeError 대신 안내", async () => {
  const res = await mcp(makeEnv(), 1, "check_pickle_reply", { id: "m_nope" });
  assert.equal(res.data.result.isError, true);
  assert.match(res.data.result.content[0].text, /m_nope 메시지가 없습니다/);
});

test("대기 요청이 200건이면 새 요청은 429, MCP 는 오류 결과", async () => {
  const env = makeEnv();
  for (let i = 0; i < 200; i += 1) {
    const res = await call(worker, env, "/api/ask", { method: "POST", body: { text: "요청 " + i } });
    assert.equal(res.status, 202);
  }
  const full = await call(worker, env, "/api/ask", { method: "POST", body: { text: "넘침" } });
  assert.equal(full.status, 429);
  assert.equal(full.data.error, "queue_full");

  const viaMcp = await mcp(env, 2, "ask_pickle", { text: "넘침" });
  assert.equal(viaMcp.data.result.isError, true);
});

test("요청·답장은 8000자에서 자른다", async () => {
  const env = makeEnv();
  const asked = await call(worker, env, "/api/ask", { method: "POST", body: { text: "가".repeat(9000) } });
  await call(worker, env, "/api/pickle/reply", {
    method: "POST",
    body: { id: asked.data.id, text: "나".repeat(9000) },
  });
  const status = await call(worker, env, `/api/status?id=${asked.data.id}`);
  assert.equal(status.data.text.length, 8000);
  assert.equal(status.data.reply.length, 8000);
});

test("깨진 퍼센트 인코딩은 500 이 아니라 400", async () => {
  const res = await call(worker, makeEnv(), "/api/ask/%E0");
  assert.equal(res.status, 400);
});

test("메시지마다 한 칸에 저장하고, 예전 state 한 칸 형식은 처음 열 때 옮긴다", async () => {
  const env = makeEnv();
  const storage = env.storageOf("personal");
  await storage.put("state", {
    messages: [
      { id: "m_old1", from: "app", title: "옛", text: "옛 요청", status: "pending", at: "2026-12-01T00:00:00.000Z" },
      { id: "m_old2", from: "app", title: "옛", text: "옛 답", status: "answered", reply: "답", at: "2026-12-01T00:01:00.000Z" },
    ],
  });

  const inbox = await call(worker, env, "/api/pickle/inbox");
  assert.deepEqual(inbox.data.messages.map((m) => m.id), ["m_old1"]);
  assert.equal(await storage.get("state"), undefined);
  assert.deepEqual([...storage.map.keys()].sort(), ["m:m_old1", "m:m_old2"]);

  const status = await call(worker, env, "/api/status?id=m_old2");
  assert.equal(status.data.reply, "답");
});

test("300건을 넘으면 오래 전에 답한 메시지부터 지우고 대기 요청은 남긴다", async () => {
  const env = makeEnv();
  const waiting = await call(worker, env, "/api/ask", { method: "POST", body: { text: "아직 답 없음" } });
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
  assert.ok(keys.length <= 301, `남은 칸 ${keys.length}`);
  assert.ok(keys.includes("m:" + waiting.data.id), "대기 요청은 남는다");
  assert.ok(keys.includes("m:" + ids[304]), "가장 최근 답은 남는다");
  assert.ok(!keys.includes("m:" + ids[0]), "가장 오래 전 답은 지워진다");
});
