/**
 * stdio MCP smoke test — `node test/smoke.js`
 *
 * Starts a fake relay server, runs mcp/index.js as a real child process,
 * and checks initialize · tools/list · tools/call (ask_pickle/check_pickle_reply/list).
 */
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { spawn } from "node:child_process";
import readline from "node:readline";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SERVER = path.join(HERE, "..", "index.js");

function startRelay() {
  const messages = [];
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const json = (status, data) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(data));
    };
    if (req.method === "POST" && url.pathname === "/api/ask") {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString("utf-8"));
      const message = {
        id: "m_test000001",
        title: body.title || "App request",
        text: body.text,
        status: "pending",
        at: new Date().toISOString(),
        reply: null,
      };
      messages.push(message);
      return json(202, { ok: true, id: message.id, status: "pending", message });
    }
    if (req.method === "GET" && url.pathname === "/api/status") {
      const message = messages.find((m) => m.id === url.searchParams.get("id"));
      if (!message) return json(404, { ok: false, error: "message_not_found" });
      return json(200, { ok: true, ...message, pending: message.status === "pending" });
    }
    if (req.method === "GET" && url.pathname === "/api/messages") {
      return json(200, { ok: true, count: messages.length, messages });
    }
    return json(404, { ok: false });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve({ server, port: server.address().port, messages }));
  });
}

function startMcp(port) {
  const child = spawn(process.execPath, [SERVER], {
    env: { ...process.env, PICKLE_RELAY_URL: `http://127.0.0.1:${port}`, PICKLE_RELAY_TOKEN: "" },
    stdio: ["pipe", "pipe", "pipe"],
  });
  const pending = new Map();
  const rl = readline.createInterface({ input: child.stdout });
  rl.on("line", (line) => {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    const waiter = pending.get(message.id);
    if (waiter) {
      pending.delete(message.id);
      waiter(message);
    }
  });
  child.stderr.resume();
  let seq = 0;
  const request = (method, params) =>
    new Promise((resolve, reject) => {
      const id = ++seq;
      const timer = setTimeout(() => reject(new Error(`timeout: ${method}`)), 5000);
      pending.set(id, (message) => {
        clearTimeout(timer);
        resolve(message);
      });
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
  return { child, request };
}

test("stdio MCP — initialize, tools/list, tools/call", async () => {
  const { server, port, messages } = await startRelay();
  const { child, request } = startMcp(port);

  try {
    const init = await request("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "smoke", version: "0" },
    });
    assert.equal(init.result.serverInfo.name, "ai-connect");
    assert.equal(init.result.protocolVersion, "2025-06-18");

    const list = await request("tools/list", {});
    assert.deepEqual(
      list.result.tools.map((tool) => tool.name).sort(),
      ["ask_pickle", "check_pickle_reply", "list_pickle_messages"],
    );

    const templates = await request("resources/templates/list", {});
    assert.deepEqual(templates.result, { resourceTemplates: [] });

    const asked = await request("tools/call", {
      name: "ask_pickle",
      arguments: { text: "Summarize tomorrow's schedule", title: "Schedule" },
    });
    assert.equal(asked.result.isError, false);
    assert.equal(asked.result.structuredContent.id, "m_test000001");
    assert.equal(asked.result.structuredContent.status, "pending");
    assert.equal(messages[0].text, "Summarize tomorrow's schedule");

    // Pickle has replied
    messages[0].status = "answered";
    messages[0].reply = "One meeting at 10 tomorrow.";

    const checked = await request("tools/call", {
      name: "check_pickle_reply",
      arguments: { id: "m_test000001" },
    });
    assert.equal(checked.result.structuredContent.status, "answered");
    assert.match(checked.result.content[0].text, /meeting at 10/);

    const listed = await request("tools/call", {
      name: "list_pickle_messages",
      arguments: { status: "all" },
    });
    assert.equal(listed.result.structuredContent.count, 1);

    const missing = await request("tools/call", {
      name: "check_pickle_reply",
      arguments: { id: "m_nope" },
    });
    assert.equal(missing.result.isError, true, "unknown id gives an isError result");
  } finally {
    child.stdin.end();
    child.kill();
    server.close();
  }
});

test("stdio MCP — unknown method is a JSON-RPC error", async () => {
  const { server, port } = await startRelay();
  const { child, request } = startMcp(port);
  try {
    const response = await request("nope/nope", {});
    assert.equal(response.error.code, -32601);
  } finally {
    child.stdin.end();
    child.kill();
    server.close();
  }
});
