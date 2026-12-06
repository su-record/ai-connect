#!/usr/bin/env node
/**
 * 피클 커넥트 — 로컬 stdio MCP 서버
 *
 * 중계 서버(worker/)에 붙어서 피클에게 요청을 넣고 답을 확인하는 세 도구를
 * 로컬 MCP 클라이언트(Claude Code·Claude Desktop·Codex CLI·Cursor 등)에 제공합니다.
 * 외부 의존성 없음 — Node 18+ 의 내장 fetch 만 씁니다.
 *
 * 환경변수
 *   PICKLE_RELAY_URL     중계 서버 주소 (필수. 예: https://my-relay.workers.dev)
 *   PICKLE_RELAY_TOKEN   서버에 토큰을 걸었다면 그 토큰 (선택)
 *   PICKLE_RELAY_TIMEOUT 요청 타임아웃 ms (선택, 기본 15000)
 */

import readline from "node:readline";

const VERSION = "1.1.0";
const PROTOCOLS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const MAX_WAIT_MS = 25000;

const RELAY_URL = (process.env.PICKLE_RELAY_URL || "").trim().replace(/\/+$/, "");
const RELAY_TOKEN = (process.env.PICKLE_RELAY_TOKEN || "").trim();
const TIMEOUT = Number(process.env.PICKLE_RELAY_TIMEOUT || 15000) || 15000;

function log(...args) {
  // stdout 은 JSON-RPC 전용. 로그는 반드시 stderr.
  process.stderr.write(args.join(" ") + "\n");
}

function headers() {
  const out = { Accept: "application/json", "User-Agent": "pickle-connect-mcp/" + VERSION };
  if (RELAY_TOKEN) out.Authorization = "Bearer " + RELAY_TOKEN;
  return out;
}

async function relay(path, { method = "GET", body } = {}) {
  if (!RELAY_URL) {
    throw new Error("PICKLE_RELAY_URL 이 설정되지 않았습니다. 중계 서버 주소를 환경변수로 넣어 주세요.");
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
      throw new Error(`중계 서버 응답 ${response.status}: ${detail}`);
    }
    return data;
  } catch (err) {
    if (err && err.name === "AbortError") throw new Error(`중계 서버 응답 시간 초과 (${TIMEOUT}ms)`);
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

const TOOLS = [
  {
    name: "ask_pickle",
    title: "피클에게 요청 보내기",
    description:
      "사용자의 피클(개인 AI 비서)에게 비동기 요청을 보내고 메시지 id를 받습니다. " +
      "피클은 즉시 답하지 않고 보통 몇 분 뒤에 답합니다. 받은 id로 check_pickle_reply를 불러 답을 확인하세요.",
    inputSchema: {
      type: "object",
      properties: {
        text: { type: "string", description: "피클에게 전달할 요청 내용" },
        title: { type: "string", description: "목록에 보일 짧은 제목(선택)" },
        wait_seconds: {
          type: "number",
          description: "답이 올 때까지 기다릴 초(0~25). 0이면 바로 id만 돌려줍니다.",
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
    title: "피클 답장 확인",
    description:
      "ask_pickle로 보낸 메시지 id의 상태와 답장을 확인합니다. wait_seconds를 주면 그 시간 동안 답을 기다립니다(최대 25초).",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "ask_pickle이 돌려준 메시지 id (예: m_7f3a91ab)" },
        wait_seconds: { type: "number", description: "답이 올 때까지 기다릴 초(0~25).", minimum: 0, maximum: 25, default: 0 },
      },
      required: ["id"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "list_pickle_messages",
    title: "피클 메시지 목록",
    description: "이 중계 서버 큐에 있는 요청과 답장 목록을 최근 순으로 봅니다.",
    inputSchema: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["all", "pending", "answered"], description: "가져올 상태", default: "all" },
        limit: { type: "number", description: "최대 개수(1~100, 기본 20)", minimum: 1, maximum: 100, default: 20 },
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
    if (!text) return errorResult("text 가 필요합니다.");
    const data = await relay("/api/ask", {
      method: "POST",
      body: { text: text.slice(0, 8000), title: String(args.title || "").slice(0, 120) },
    });
    let message = data.message || { id: data.id, status: data.status };
    const wait = clampSeconds(args.wait_seconds);
    if (wait) message = (await waitForReply(message.id, wait)) || message;
    return textResult(
      message.status === "answered"
        ? `요청을 피클에게 넘겼습니다. (id: ${message.id})\n\n피클의 답장:\n${message.reply}`
        : `요청을 피클에게 넘겼습니다. (id: ${message.id})\n\n피클은 아직 답하지 않았습니다. check_pickle_reply 로 id 를 다시 확인하세요.`,
      { id: message.id, status: message.status, reply: message.reply || null },
    );
  }

  if (name === "check_pickle_reply") {
    const id = String(args.id || "").trim();
    if (!id) return errorResult("id 가 필요합니다.");
    let data = await relay(`/api/status?id=${encodeURIComponent(id)}`);
    const wait = clampSeconds(args.wait_seconds);
    if (wait && data.status === "pending") data = (await waitForReply(id, wait)) || data;
    return textResult(
      data.status === "answered"
        ? `피클의 답장:\n${data.reply}`
        : "아직 답이 없습니다. 피클이 답하면 이 id 로 다시 확인할 수 있습니다.",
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
      : "큐에 메시지가 없습니다.";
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

  if (isNotification) return null; // 알림에는 응답하지 않는다.

  const id = message.id;

  try {
    if (method === "initialize") {
      return {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: negotiateProtocol(params.protocolVersion),
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "pickle-connect", title: "Pickle Connect", version: VERSION },
          instructions:
            "사용자의 피클(개인 AI 비서)에게 비동기로 요청을 보내는 도구입니다. " +
            "ask_pickle 로 보내면 id 를 돌려주고, 피클의 답은 보통 몇 분 뒤에 옵니다. " +
            "check_pickle_reply 로 답을 확인하고, list_pickle_messages 로 최근 요청·답을 봅니다. " +
            "답이 아직 없으면 사용자에게 '피클이 아직 답하지 않았다'고 사실대로 말하세요.",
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
    if (method === "prompts/list") return { jsonrpc: "2.0", id, result: { prompts: [] } };
    return { jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } };
  } catch (err) {
    if (err && err.code === -32602) {
      return { jsonrpc: "2.0", id, error: { code: -32602, message: err.message } };
    }
    // 도구 실행 실패는 프로토콜 오류가 아니라 도구 결과(isError)로 돌려준다.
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
        "pickle-connect MCP (stdio)",
        "",
        "환경변수:",
        "  PICKLE_RELAY_URL     중계 서버 주소 (필수)",
        "  PICKLE_RELAY_TOKEN   인증 토큰 (서버에 토큰을 걸었을 때)",
        "",
        "예) PICKLE_RELAY_URL=https://my-relay.workers.dev node mcp/index.js",
        "",
      ].join("\n"),
    );
    return;
  }

  if (!RELAY_URL) {
    log("[pickle-connect] PICKLE_RELAY_URL 이 없습니다. MCP 클라이언트 설정의 env 를 확인하세요.");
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
    // 요청이 뒤엉키지 않게 순서대로 처리한다.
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
