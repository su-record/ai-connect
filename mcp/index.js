#!/usr/bin/env node
/**
 * AI Connect — local stdio MCP server
 *
 * Connects to the relay server (worker/) and gives local MCP clients (Claude Code, Claude Desktop,
 * Codex CLI, Cursor, etc.) three tools for sending requests to Pickle and checking replies.
 * No external dependencies — uses only Node 18+'s built-in fetch.
 *
 * Environment variables
 *   PICKLE_RELAY_URL     relay server URL (required, e.g. https://my-relay.workers.dev)
 *   PICKLE_RELAY_TOKEN   the token, if the server requires one (optional)
 *   PICKLE_RELAY_TIMEOUT request timeout in ms (optional, default 15000)
 */

import readline from "node:readline";
import { readRelayConfig } from "./relay-config.js";

const VERSION = "1.1.0";
const PROTOCOLS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const MAX_WAIT_MS = 25000;

const environmentUrl = (process.env.PICKLE_RELAY_URL || "").trim();
const savedRelay = !environmentUrl && process.argv.includes("--use-local-config") ? readRelayConfig() : {};
const RELAY_URL = (environmentUrl || savedRelay.url || "").replace(/\/+$/, "");
const RELAY_TOKEN = (environmentUrl ? process.env.PICKLE_RELAY_TOKEN || "" : savedRelay.token || "").trim();
const TIMEOUT = Number(process.env.PICKLE_RELAY_TIMEOUT || 15000) || 15000;

function log(...args) {
  // stdout is for JSON-RPC only. Logs must go to stderr.
  process.stderr.write(args.join(" ") + "\n");
}

function headers() {
  const out = { Accept: "application/json", "User-Agent": "ai-connect-mcp/" + VERSION };
  if (RELAY_TOKEN) out.Authorization = "Bearer " + RELAY_TOKEN;
  return out;
}

async function relay(path, { method = "GET", body } = {}) {
  if (!RELAY_URL) {
    throw new Error("No AI Connect relay is configured. Run AI Connect setup or provide PICKLE_RELAY_URL.");
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT);
  try {
    const response = await fetch(RELAY_URL + path, {
      method,
      headers: {
        ...headers(),
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
    const text = await response.text();
    let data;
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      data = { ok: false, error: "bad_response", detail: text.slice(0, 300) };
    }
    if (!response.ok) {
      const detail = (data && (data.detail || data.error)) || `HTTP ${response.status}`;
      throw new Error(`Relay server responded ${response.status}: ${detail}`);
    }
    return data;
  } catch (err) {
    if (err && err.name === "AbortError") throw new Error(`Relay server timed out (${TIMEOUT}ms)`);
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

const TOOLS = [
  {
    name: "ask_pickle",
    title: "Send a request to Pickle",
    description:
      "Sends an asynchronous request to the user's Pickle (personal AI assistant) and returns a message id. " +
      "Pickle does not reply right away; it usually replies within a few minutes. Call check_pickle_reply with the id to get the reply.",
    inputSchema: {
      type: "object",
      properties: {
        text: { type: "string", description: "The request to pass to Pickle" },
        title: { type: "string", description: "Short title shown in the list (optional)" },
        wait_seconds: {
          type: "number",
          description: "Seconds to wait for a reply (0-25). 0 returns just the id right away.",
          minimum: 0,
          maximum: 25,
          default: 0,
        },
      },
      required: ["text"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, openWorldHint: false },
  },
  {
    name: "check_pickle_reply",
    title: "Check Pickle's reply",
    description:
      "Checks the status and reply for a message id sent with ask_pickle. With wait_seconds, waits that long for a reply (up to 25 seconds).",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Message id returned by ask_pickle (e.g. m_7f3a91ab)" },
        wait_seconds: { type: "number", description: "Seconds to wait for a reply (0-25).", minimum: 0, maximum: 25, default: 0 },
      },
      required: ["id"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "list_pickle_messages",
    title: "List Pickle messages",
    description: "Lists requests and replies in this relay server's queue, newest first.",
    inputSchema: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["all", "pending", "answered"], description: "Status to fetch", default: "all" },
        limit: { type: "number", description: "Max count (1-100, default 20)", minimum: 1, maximum: 100, default: 20 },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
];

function clampSeconds(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return 0;
  return Math.min(Math.floor(number), 25);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForReply(id, seconds) {
  const deadline = Date.now() + Math.min(seconds * 1000, MAX_WAIT_MS);
  for (;;) {
    const data = await relay(`/api/status?id=${encodeURIComponent(id)}`);
    if (data && data.status === "answered") return data;
    if (Date.now() >= deadline) return null;
    await sleep(Math.min(1500, Math.max(200, deadline - Date.now())));
  }
}

function textResult(text, structured) {
  return {
    content: [{ type: "text", text }],
    ...(structured ? { structuredContent: structured } : {}),
    isError: false,
  };
}

function errorResult(text) {
  return { content: [{ type: "text", text }], isError: true };
}

async function callTool(name, args = {}) {
  if (name === "ask_pickle") {
    const text = String(args.text || "").trim();
    if (!text) return errorResult("text is required.");
    const data = await relay("/api/ask", {
      method: "POST",
      body: { text: text.slice(0, 8000), title: String(args.title || "").slice(0, 120) },
    });
    let message = data.message || { id: data.id, status: data.status };
    const wait = clampSeconds(args.wait_seconds);
    if (wait) message = (await waitForReply(message.id, wait)) || message;
    return textResult(
      message.status === "answered"
        ? `Request sent to Pickle. (id: ${message.id})\n\nPickle's reply:\n${message.reply}`
        : `Request sent to Pickle. (id: ${message.id})\n\nPickle has not replied yet. Check the id again with check_pickle_reply.`,
      { id: message.id, status: message.status, reply: message.reply || null },
    );
  }

  if (name === "check_pickle_reply") {
    const id = String(args.id || "").trim();
    if (!id) return errorResult("id is required.");
    let data = await relay(`/api/status?id=${encodeURIComponent(id)}`);
    const wait = clampSeconds(args.wait_seconds);
    if (wait && data.status === "pending") data = (await waitForReply(id, wait)) || data;
    return textResult(
      data.status === "answered"
        ? `Pickle's reply:\n${data.reply}`
        : "No reply yet. Once Pickle replies, check again with this id.",
      {
        id: data.id,
        status: data.status,
        reply: data.reply || null,
        title: data.title || null,
        at: data.at || null,
        answered_at: data.answered_at || null,
      },
    );
  }

  if (name === "list_pickle_messages") {
    const status = ["all", "pending", "answered"].includes(String(args.status || "").toLowerCase())
      ? String(args.status).toLowerCase()
      : "all";
    const limit = Math.min(Math.max(parseInt(args.limit, 10) || 20, 1), 100);
    const data = await relay(`/api/messages?status=${status}&limit=${limit}`);
    const messages = (data.messages || []).map((m) => ({
      id: m.id,
      status: m.status,
      title: m.title || null,
      text: m.text,
      at: m.at,
      reply: m.reply || null,
    }));
    const text = messages.length
      ? messages
          .map(
            (m) =>
              `- [${m.status}] ${m.at}  ${m.title ? m.title + " — " : ""}${String(m.text).slice(0, 120)}` +
              (m.reply ? `\n    ↳ ${String(m.reply).slice(0, 160)}` : ""),
          )
          .join("\n")
      : "The queue has no messages.";
    return textResult(text, { count: messages.length, messages });
  }

  throw Object.assign(new Error(`Unknown tool: ${name}`), { code: -32602 });
}

function negotiateProtocol(asked) {
  return asked && PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0];
}

async function handle(message) {
  const method = String(message.method || "");
  const params = message.params || {};
  const isNotification = !Object.prototype.hasOwnProperty.call(message, "id");

  if (isNotification) return null; // Notifications get no response.

  const id = message.id;

  try {
    if (method === "initialize") {
      return {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: negotiateProtocol(params.protocolVersion),
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "ai-connect", title: "AI Connect", version: VERSION },
          instructions:
            "Tools for sending asynchronous requests to the user's Pickle (personal AI assistant). " +
            "ask_pickle returns an id, and Pickle usually replies a few minutes later. " +
            "Use check_pickle_reply to check the reply, and list_pickle_messages to see recent requests and replies. " +
            "If there is no reply yet, tell the user plainly that Pickle has not replied yet.",
        },
      };
    }
    if (method === "ping") return { jsonrpc: "2.0", id, result: {} };
    if (method === "tools/list") return { jsonrpc: "2.0", id, result: { tools: TOOLS } };
    if (method === "tools/call") {
      const result = await callTool(String(params.name || ""), params.arguments || {});
      return { jsonrpc: "2.0", id, result };
    }
    if (method === "resources/list") return { jsonrpc: "2.0", id, result: { resources: [] } };
    if (method === "resources/templates/list") return { jsonrpc: "2.0", id, result: { resourceTemplates: [] } };
    if (method === "prompts/list") return { jsonrpc: "2.0", id, result: { prompts: [] } };
    return { jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } };
  } catch (err) {
    if (err && err.code === -32602) {
      return { jsonrpc: "2.0", id, error: { code: -32602, message: err.message } };
    }
    // Tool failures are returned as tool results (isError), not protocol errors.
    if (method === "tools/call") {
      return { jsonrpc: "2.0", id, result: errorResult(String((err && err.message) || err)) };
    }
    return { jsonrpc: "2.0", id, error: { code: -32603, message: String((err && err.message) || err) } };
  }
}

function send(message) {
  process.stdout.write(JSON.stringify(message) + "\n");
}

function main() {
  if (process.argv.includes("--help") || process.argv.includes("-h")) {
    process.stderr.write(
      [
        "ai-connect MCP (stdio)",
        "",
        "Environment variables:",
        "  PICKLE_RELAY_URL     relay server URL (required)",
        "  PICKLE_RELAY_TOKEN   auth token (when the server requires one)",
        "",
        "Example: PICKLE_RELAY_URL=https://my-relay.workers.dev node mcp/index.js",
        "",
      ].join("\n"),
    );
    return;
  }

  if (!RELAY_URL) {
    log("[ai-connect] Run AI Connect setup or set PICKLE_RELAY_URL in the MCP client environment.");
  }

  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  let queue = Promise.resolve();

  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let message;
    try {
      message = JSON.parse(trimmed);
    } catch {
      send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
      return;
    }
    // Handle requests in order so they don't interleave.
    queue = queue
      .then(() => handle(message))
      .then((response) => {
        if (response) send(response);
      })
      .catch((err) => {
        send({
          jsonrpc: "2.0",
          id: message && Object.prototype.hasOwnProperty.call(message, "id") ? message.id : null,
          error: { code: -32603, message: String((err && err.message) || err) },
        });
      });
  });

  rl.on("close", () => {
    queue.finally(() => process.exit(0));
  });
}

main();
