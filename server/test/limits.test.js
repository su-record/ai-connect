/**
 * 상한·복구 시험 — `node --test test/limits.test.js`
 *
 *  · 답을 기다리는 요청이 200건이면 새 요청은 429, MCP 는 오류 결과
 *  · 깨진 큐 파일은 덮어쓰지 않고 옆으로 옮겨 남긴다
 *  · 깨진 퍼센트 인코딩은 500 이 아니라 400
 *  · 답장은 8000자에서 자른다
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createRelayServer } from "../src/index.js";

async function withRelay(fn) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "pickle-limits-"));
  const server = createRelayServer({ dataDir, tokens: [], port: 0, host: "127.0.0.1" });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (urlPath, { method = "GET", body } = {}) => {
    const init = { method, headers: {} };
    if (body !== undefined) {
      init.headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(body);
    }
    const res = await fetch(base + urlPath, init);
    const text = await res.text();
    return { status: res.status, data: text ? JSON.parse(text) : null };
  };
  try {
    await fn({ call, dataDir });
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(dataDir, { recursive: true, force: true });
  }
}

test("대기 요청이 200건이면 새 요청은 429, MCP 는 오류 결과", async () => {
  await withRelay(async ({ call }) => {
    for (let i = 0; i < 200; i += 1) {
      const res = await call("/api/ask", { method: "POST", body: { text: "요청 " + i } });
      assert.equal(res.status, 202);
    }
    const full = await call("/api/ask", { method: "POST", body: { text: "넘침" } });
    assert.equal(full.status, 429);
    assert.equal(full.data.error, "queue_full");

    const viaMcp = await call("/mcp", {
      method: "POST",
      body: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "ask_pickle", arguments: { text: "넘침" } } },
    });
    assert.equal(viaMcp.data.result.isError, true);
  });
});

test("깨진 큐 파일은 옆으로 옮겨 남기고 빈 큐로 이어 간다", async () => {
  await withRelay(async ({ call, dataDir }) => {
    const dir = path.join(dataDir, "queues");
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, "personal.json"), '{"messages":[{"id":"m_lost"', "utf8");

    const asked = await call("/api/ask", { method: "POST", body: { text: "새 요청" } });
    assert.equal(asked.status, 202);

    const files = await fs.readdir(dir);
    const broken = files.filter((f) => f.startsWith("personal.json.broken-"));
    assert.equal(broken.length, 1, `남은 파일: ${files.join(", ")}`);
    assert.match(await fs.readFile(path.join(dir, broken[0]), "utf8"), /m_lost/);
  });
});

test("깨진 퍼센트 인코딩은 400", async () => {
  await withRelay(async ({ call }) => {
    const res = await call("/api/ask/%E0");
    assert.equal(res.status, 400);
  });
});

test("답장은 8000자에서 자른다", async () => {
  await withRelay(async ({ call }) => {
    const asked = await call("/api/ask", { method: "POST", body: { text: "질문" } });
    await call("/api/pickle/reply", { method: "POST", body: { id: asked.data.id, text: "가".repeat(9000) } });
    const status = await call(`/api/status?id=${asked.data.id}`);
    assert.equal(status.data.reply.length, 8000);
  });
});
