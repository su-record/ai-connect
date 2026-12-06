/**
 * Node 중계 서버 테스트 — 의존성 없이 `node --test test/server.test.js` 로 실행.
 *
 * 실제로 `node src/index.js` 를 자식 프로세스로 띄워 HTTP 로 확인합니다.
 * 확인하는 것
 *  · /health, CORS, 401, X-Relay-Token·쿼리 토큰, 토큰별 큐 격리
 *  · /api/ask → /api/pickle/inbox → /api/pickle/reply → /api/status 왕복
 *  · mini-app/app.py 가 읽는 키(id·title·text·at·from) 그대로인지
 *  · /mcp initialize·tools/list·tools/call·알림·오류·405/204
 *  · /openapi.json (servers[0].url 이 요청 origin 인지)
 *  · DATA_DIR 파일 영속성(재시작), 동시 요청 직렬화
 *  · mini-app/app.py 와의 왕복 스모크(python3 + flask + requests)
 */
import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SERVER_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ENTRY = path.join(SERVER_DIR, "src", "index.js");

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

async function startRelay({ env = {}, dataDir } = {}) {
  const dir = dataDir || (await fs.mkdtemp(path.join(os.tmpdir(), "pickle-relay-")));
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const proc = spawn(process.execPath, [ENTRY], {
    cwd: SERVER_DIR,
    env: {
      ...process.env,
      PORT: String(port),
      HOST: "127.0.0.1",
      DATA_DIR: dir,
      RELAY_TOKEN: "",
      RELAY_TOKENS: "",
      ...env,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  let output = "";
  proc.stdout.on("data", (chunk) => {
    output += chunk;
  });
  proc.stderr.on("data", (chunk) => {
    output += chunk;
  });
  const exited = new Promise((resolve) => proc.once("exit", resolve));

  const deadline = Date.now() + 10000;
  for (;;) {
    if (proc.exitCode !== null) {
      throw new Error(`서버가 뜨지 않았습니다(exit ${proc.exitCode}):\n${output}`);
    }
    try {
      const res = await fetch(base + "/health");
      if (res.ok) break;
    } catch {
      // 아직 listen 전
    }
    if (Date.now() > deadline) {
      proc.kill("SIGKILL");
      throw new Error(`서버 준비 시간 초과:\n${output}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  return {
    base,
    dataDir: dir,
    port,
    logs: () => output,
    async stop() {
      if (proc.exitCode !== null) return;
      proc.kill("SIGTERM");
      const timer = setTimeout(() => proc.kill("SIGKILL"), 4000);
      await exited;
      clearTimeout(timer);
    },
    async cleanup() {
      await this.stop();
      await fs.rm(dir, { recursive: true, force: true });
    },
  };
}

async function call(base, urlPath, { method = "GET", body, headers = {}, token } = {}) {
  const init = { method, headers: { ...headers } };
  if (token) init.headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) {
    init.headers["Content-Type"] = "application/json";
    init.body = typeof body === "string" ? body : JSON.stringify(body);
  }
  const response = await fetch(base + urlPath, init);
  const text = await response.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return { status: response.status, headers: response.headers, data, text };
}

test("GET /health — 200 과 서비스 이름 (open 모드)", async (t) => {
  const relay = await startRelay();
  t.after(() => relay.cleanup());

  const res = await call(relay.base, "/health");
  assert.equal(res.status, 200);
  assert.equal(res.data.ok, true);
  assert.equal(res.data.service, "pickle-connect-relay");
  assert.equal(res.data.name, "pickle-connect-relay");
  assert.equal(res.data.version, "1.1.0");
  assert.equal(res.data.auth, "open");
  assert.ok(!Number.isNaN(Date.parse(res.data.at)));
});

test("루트(/)는 주소 안내를 돌려준다", async (t) => {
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

test("토큰이 걸리면 헤더가 없거나 틀리면 401, 맞으면 200", async (t) => {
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

test("토큰마다 큐가 분리된다 (RELAY_TOKENS)", async (t) => {
  const relay = await startRelay({ env: { RELAY_TOKENS: "a-token,b-token" } });
  t.after(() => relay.cleanup());

  const asked = await call(relay.base, "/api/ask", {
    method: "POST",
    token: "a-token",
    body: { text: "A 큐에만" },
  });
  assert.equal(asked.status, 202);
  assert.equal(asked.data.message.from, "app");

  const inboxB = await call(relay.base, "/api/pickle/inbox", { token: "b-token" });
  assert.equal(inboxB.data.count, 0);

  const inboxA = await call(relay.base, "/api/pickle/inbox", { token: "a-token" });
  assert.equal(inboxA.data.count, 1);

  // 토큰이 다르면 status 도 서로의 메시지를 보지 못한다.
  const cross = await call(relay.base, `/api/status?id=${asked.data.id}`, { token: "b-token" });
  assert.equal(cross.status, 404);
});

test("왕복: ask → inbox → reply → status", async (t) => {
  const relay = await startRelay();
  t.after(() => relay.cleanup());

  const asked = await call(relay.base, "/api/ask", {
    method: "POST",
    body: { text: "빌드 스크립트 봐 줘", title: "빌드" },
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
  // mini-app/app.py 의 upsert_relay 가 읽는 키들
  assert.equal(item.id, id);
  assert.equal(item.title, "빌드");
  assert.equal(item.text, "빌드 스크립트 봐 줘");
  assert.equal(item.from, "app");
  assert.ok(!Number.isNaN(Date.parse(item.at)));
  assert.equal(item.status, "pending");

  const replied = await call(relay.base, "/api/pickle/reply", {
    method: "POST",
    body: { id, text: "서명 스크립트는 통과. notarize 단계만 봐." },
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
  assert.equal(after.data.count, 0, "답한 요청은 인박스에서 빠진다");

  // 인박스는 POST 로도 같은 결과 (일부 앱이 POST 로 폴링한다)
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

test("경로형 조회 /api/ask/:id 와 없는 id", async (t) => {
  const relay = await startRelay();
  t.after(() => relay.cleanup());

  const asked = await call(relay.base, "/api/ask", { method: "POST", body: { text: "안녕" } });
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

test("reply 는 text 대신 reply 키, at 을 줘도 받는다 (app.py 형식)", async (t) => {
  const relay = await startRelay();
  t.after(() => relay.cleanup());

  const asked = await call(relay.base, "/api/ask", { method: "POST", body: { text: "질문" } });
  const res = await call(relay.base, "/api/pickle/reply", {
    method: "POST",
    body: { id: asked.data.id, reply: "답", at: "2026-12-06T10:00:00+09:00", status: "done" },
  });
  assert.equal(res.status, 200);
  const status = await call(relay.base, `/api/status?id=${asked.data.id}`);
  assert.equal(status.data.status, "answered");
  assert.equal(status.data.reply, "답");
  assert.equal(status.data.answered_at, "2026-12-06T10:00:00+09:00");
});

test("messages 목록과 목록 필터", async (t) => {
  const relay = await startRelay();
  t.after(() => relay.cleanup());

  await call(relay.base, "/api/ask", { method: "POST", body: { text: "하나" } });
  const second = await call(relay.base, "/api/ask", { method: "POST", body: { text: "둘" } });
  await call(relay.base, "/api/pickle/reply", {
    method: "POST",
    body: { id: second.data.id, text: "둘 답" },
  });

  const pending = await call(relay.base, "/api/messages?status=pending");
  assert.equal(pending.data.count, 1);
  assert.equal(pending.data.messages[0].text, "하나");

  const answered = await call(relay.base, "/api/messages?status=answered");
  assert.equal(answered.data.count, 1);
  assert.equal(answered.data.messages[0].reply, "둘 답");

  const limited = await call(relay.base, "/api/messages?limit=1");
  assert.equal(limited.data.count, 1);
});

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

test("GET /openapi.json — servers[0].url 이 요청 origin", async (t) => {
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
  // ChatGPT Actions 는 operationId 가 중복되면 거절한다.
  const ids = Object.values(res.data.paths)
    .flatMap((pathEntry) => Object.values(pathEntry))
    .map((op) => op.operationId);
  assert.equal(new Set(ids).size, ids.length);
});

test("없는 주소·허용하지 않는 메서드는 404 JSON", async (t) => {
  const relay = await startRelay();
  t.after(() => relay.cleanup());

  const res = await call(relay.base, "/nope");
  assert.equal(res.status, 404);
  assert.equal(res.data.error, "not_found");

  const wrongMethod = await call(relay.base, "/api/ask");
  assert.equal(wrongMethod.status, 404);
});

test("파일 영속성 — 서버를 재시작해도 메시지가 남는다", async (t) => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "pickle-relay-persist-"));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));

  const first = await startRelay({ dataDir });
  const asked = await call(first.base, "/api/ask", { method: "POST", body: { text: "재시작 후에도" } });
  const id = asked.data.id;
  await first.stop();

  // 큐 파일이 실제로 DATA_DIR 아래에 생겼는지
  const files = await fs.readdir(path.join(dataDir, "queues"));
  assert.deepEqual(files, ["personal.json"]);

  const second = await startRelay({ dataDir });
  t.after(() => second.cleanup());
  const status = await call(second.base, `/api/status?id=${id}`);
  assert.equal(status.status, 200);
  assert.equal(status.data.status, "pending");
  assert.equal(status.data.text, "재시작 후에도");

  await call(second.base, "/api/pickle/reply", { method: "POST", body: { id, text: "답" } });
  await second.stop();

  const third = await startRelay({ dataDir });
  t.after(() => third.cleanup());
  const after = await call(third.base, `/api/status?id=${id}`);
  assert.equal(after.data.status, "answered");
  assert.equal(after.data.reply, "답");
});

test("동시 요청에도 큐가 깨지지 않는다 (파일 쓰기 직렬화)", async (t) => {
  const relay = await startRelay();
  t.after(() => relay.cleanup());

  const asked = await Promise.all(
    Array.from({ length: 30 }, (_, i) =>
      call(relay.base, "/api/ask", { method: "POST", body: { text: `동시 ${i}` } }),
    ),
  );
  const ids = new Set(asked.map((res) => res.data.id));
  assert.equal(ids.size, 30);

  const inbox = await call(relay.base, "/api/pickle/inbox");
  assert.equal(inbox.data.count, 30);

  // 답장도 동시에
  await Promise.all(
    [...ids].map((id) => call(relay.base, "/api/pickle/reply", { method: "POST", body: { id, text: "ok" } })),
  );
  const stats = await call(relay.base, "/api/status");
  assert.equal(stats.data.total, 30);
  assert.equal(stats.data.answered, 30);
});

test("mini-app/app.py 왕복 스모크 (python3 + flask + requests)", async (t) => {
  const probe = spawnSync("python3", ["-c", "import flask, requests"], { encoding: "utf8" });
  if (probe.status !== 0) {
    t.skip("python3/flask/requests 가 없어 건너뜁니다.");
    return;
  }

  const relay = await startRelay();
  t.after(() => relay.cleanup());

  const run = spawnSync("python3", [path.join(SERVER_DIR, "test", "app_compat.py"), relay.base], {
    encoding: "utf8",
    timeout: 60000,
  });
  assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
  assert.match(run.stdout, /통과/);
  assert.doesNotMatch(run.stdout, /\[FAIL\]/);
});
