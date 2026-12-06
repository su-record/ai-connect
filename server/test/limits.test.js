/**
 * Limit and recovery tests — `node --test test/limits.test.js`
 *
 *  · with 200 pending requests, new requests get 429 and MCP gets an error result
 *  · a broken queue file is moved aside, not overwritten
 *  · malformed percent-encoding is 400, not 500
 *  · replies are cut at 8000 characters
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

test("with 200 pending requests, new requests get 429 and MCP gets an error result", async () => {
  await withRelay(async ({ call }) => {
    for (let i = 0; i < 200; i += 1) {
      const res = await call("/api/ask", { method: "POST", body: { text: "request " + i } });
      assert.equal(res.status, 202);
    }
    const full = await call("/api/ask", { method: "POST", body: { text: "overflow" } });
    assert.equal(full.status, 429);
    assert.equal(full.data.error, "queue_full");

    const viaMcp = await call("/mcp", {
      method: "POST",
      body: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "ask_pickle", arguments: { text: "overflow" } } },
    });
    assert.equal(viaMcp.data.result.isError, true);
  });
});

test("a broken queue file is moved aside and an empty queue takes over", async () => {
  await withRelay(async ({ call, dataDir }) => {
    const dir = path.join(dataDir, "queues");
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, "personal.json"), '{"messages":[{"id":"m_lost"', "utf8");

    const asked = await call("/api/ask", { method: "POST", body: { text: "new request" } });
    assert.equal(asked.status, 202);

    const files = await fs.readdir(dir);
    const broken = files.filter((f) => f.startsWith("personal.json.broken-"));
    assert.equal(broken.length, 1, `files left: ${files.join(", ")}`);
    assert.match(await fs.readFile(path.join(dir, broken[0]), "utf8"), /m_lost/);
  });
});

test("malformed percent-encoding is 400", async () => {
  await withRelay(async ({ call }) => {
    const res = await call("/api/ask/%E0");
    assert.equal(res.status, 400);
  });
});

test("replies are cut at 8000 characters", async () => {
  await withRelay(async ({ call }) => {
    const asked = await call("/api/ask", { method: "POST", body: { text: "question" } });
    await call("/api/pickle/reply", { method: "POST", body: { id: asked.data.id, text: "é".repeat(9000) } });
    const status = await call(`/api/status?id=${asked.data.id}`);
    assert.equal(status.data.reply.length, 8000);
  });
});
