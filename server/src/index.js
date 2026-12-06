/**
 * 피클 커넥트 중계 서버 — 일반 Node.js 완제품 (AWS · VPS · 홈서버 · Docker)
 *
 * Cloudflare Worker(`worker/src/index.js`)와 **같은 HTTP·MCP·OpenAPI 계약**을
 * 외부 npm 의존성 없이 Node 내장 모듈만으로 구현합니다.
 *
 *   1) 피클 쪽 문   GET /health · GET|POST /api/pickle/inbox · POST /api/pickle/reply
 *   2) 외부 AI 쪽 문 POST /api/ask · GET /api/status?id= · GET /api/ask/:id · GET /api/messages
 *   3) 표준 문      POST /mcp (Streamable HTTP MCP JSON-RPC 2.0) · GET /openapi.json
 *
 * 큐는 `DATA_DIR/queues/<큐 이름>.json` 파일 하나에 담습니다. 토큰을 걸면 토큰마다
 * 큐가 하나씩 생기고(해시로 이름을 만듦), 토큰이 없으면 개인 단일 사용자 모드로
 * 큐 하나("personal")를 씁니다. 쓰기는 큐별로 직렬화하고 임시 파일 → rename 으로
 * 원자적으로 바꿔, 동시 요청이나 재시작에도 메시지가 깨지지 않습니다.
 *
 * 환경변수
 *   PORT         기본 8787
 *   HOST         기본 0.0.0.0
 *   DATA_DIR     기본 ./data
 *   RELAY_TOKEN  토큰 하나 (설정하면 token 모드)
 *   RELAY_TOKENS 쉼표로 여러 개 (RELAY_TOKEN 과 합쳐서 읽음)
 *   RELAY_NAME   /health 에 보일 이름 (기본 pickle-connect-relay)
 */

import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const VERSION = "1.1.0";
const SERVICE = "pickle-connect-relay";
const MAX_MESSAGES = 300;
const MCP_PROTOCOLS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const MAX_BODY_BYTES = 2 * 1024 * 1024;
const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers":
    "Authorization, Content-Type, Accept, X-Relay-Token, Mcp-Session-Id, MCP-Protocol-Version",
  "Access-Control-Expose-Headers": "Mcp-Session-Id, MCP-Protocol-Version",
  "Access-Control-Max-Age": "86400",
};

/* --------------------------------------------------------------------------
 * 서버 만들기
 * ------------------------------------------------------------------------ */

/**
 * @param {{ dataDir?: string, tokens?: string[], relayName?: string, port?: number, host?: string }} [config]
 */
export function createRelayServer(config = {}) {
  const settings = {
    dataDir: path.resolve(config.dataDir || process.env.DATA_DIR || "./data"),
    tokens: config.tokens || tokensOf(process.env),
    relayName: config.relayName || process.env.RELAY_NAME || "",
    port: config.port !== undefined ? config.port : Number(process.env.PORT || 8787),
    host: config.host || process.env.HOST || "0.0.0.0",
  };

  const server = http.createServer((req, res) => {
    // 본문을 읽지 않는 문(예: 401·인박스 POST)에서도 연결이 막히지 않게 남은 바디를 흘려보낸다.
    res.on("finish", () => {
      if (!req.readableEnded) req.resume();
    });
    handle(req, res, settings).catch((err) => {
      if (!res.headersSent) {
        sendJson(res, { ok: false, error: "server_error", detail: String((err && err.message) || err).slice(0, 300) }, 500);
      } else {
        res.end();
      }
    });
  });

  return server;
}

function tokensOf(env) {
  return [env.RELAY_TOKEN, env.RELAY_TOKENS]
    .filter(Boolean)
    .join(",")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
}

/* --------------------------------------------------------------------------
 * 요청 처리 — Worker 의 fetch() 와 같은 순서
 * ------------------------------------------------------------------------ */

async function handle(req, res, settings) {
  const url = new URL(req.url, "http://relay.local");
  const pathname = url.pathname.replace(/\/+$/, "") || "/";
  const origin = originOf(req, settings);

  if (req.method === "OPTIONS") {
    res.writeHead(204, CORS_HEADERS);
    res.end();
    return;
  }

  try {
    if (pathname === "/health" && req.method === "GET") {
      return sendJson(res, {
        ok: true,
        service: SERVICE,
        name: settings.relayName || SERVICE,
        version: VERSION,
        auth: settings.tokens.length ? "token" : "open",
        at: new Date().toISOString(),
      });
    }

    if (pathname === "/" && req.method === "GET") {
      return sendJson(res, {
        ok: true,
        service: SERVICE,
        version: VERSION,
        endpoints: {
          health: "/health",
          inbox: "GET /api/pickle/inbox",
          reply: "POST /api/pickle/reply",
          ask: "POST /api/ask",
          status: "GET /api/status?id=<id>",
          mcp: "POST /mcp",
          openapi: "/openapi.json",
        },
      });
    }

    if (pathname === "/openapi.json" && req.method === "GET") {
      return sendJson(res, openapiSpec(origin), 200, { "Cache-Control": "public, max-age=300" });
    }

    // ---- 여기부터는 큐에 닿는 문: 토큰 검사 ----
    const token = presentedToken(req, url);
    if (!tokenAllowed(token, settings.tokens)) {
      return sendJson(
        res,
        {
          ok: false,
          error: "unauthorized",
          detail: "이 중계 서버에는 인증 토큰이 걸려 있습니다. Authorization: Bearer <token> 을 보내 주세요.",
        },
        401,
        { "WWW-Authenticate": 'Bearer realm="pickle-connect"' },
      );
    }
    const queue = queueNameFor(token, settings.tokens);

    if (pathname === "/api/pickle/inbox" && (req.method === "GET" || req.method === "POST")) {
      return handleInbox(res, settings, queue, url);
    }

    if (pathname === "/api/pickle/reply" && req.method === "POST") {
      return handleReply(res, req, settings, queue);
    }

    if (pathname === "/api/ask" && req.method === "POST") {
      return handleAsk(res, req, settings, queue, origin);
    }

    if (pathname === "/api/status" && req.method === "GET") {
      return handleStatus(res, settings, queue, url.searchParams.get("id") || "", origin);
    }

    if (pathname === "/api/messages" && req.method === "GET") {
      return handleMessages(res, settings, queue, url);
    }

    if (pathname === "/mcp") {
      return handleMcp(res, req, settings, queue);
    }

    const asked = pathname.match(/^\/api\/ask\/([^/]+)$/);
    if (asked && req.method === "GET") {
      return handleStatus(res, settings, queue, decodeURIComponent(asked[1]), origin);
    }

    return sendJson(res, { ok: false, error: "not_found", detail: `${req.method} ${pathname} 는 없습니다.` }, 404);
  } catch (err) {
    return sendJson(
      res,
      { ok: false, error: "server_error", detail: String((err && err.message) || err).slice(0, 300) },
      500,
    );
  }
}

/** 요청이 실제로 도착한 origin. 리버스 프록시 뒤에서도 https 주소가 나오게 한다. */
function originOf(req, settings) {
  const header = (name) => {
    const value = req.headers[name];
    if (Array.isArray(value)) return value[0];
    return value || "";
  };
  const proto = header("x-forwarded-proto").split(",")[0].trim() || "http";
  const host = header("x-forwarded-host").split(",")[0].trim() || header("host") || `127.0.0.1:${settings.port}`;
  return `${proto}://${host}`;
}

/* --------------------------------------------------------------------------
 * 인증 · 큐 이름 (Worker 와 동일)
 * ------------------------------------------------------------------------ */

function presentedToken(req, url) {
  const auth = req.headers.authorization || "";
  const match = auth.match(/^Bearer\s+(.+)$/i);
  if (match) return match[1].trim();
  const header = req.headers["x-relay-token"];
  if (header && String(header).trim()) return String(header).trim();
  // 헤더를 못 넣는 앱(커스텀 커넥터 URL 등)을 위한 대비책.
  return (url.searchParams.get("token") || url.searchParams.get("key") || "").trim();
}

function tokenAllowed(token, expected) {
  if (!expected.length) return true; // 개인 모드 · 열린 서버
  if (!token) return false;
  return expected.some((value) => constantTimeEqual(value, token));
}

function constantTimeEqual(a, b) {
  const left = Buffer.from(String(a), "utf8");
  const right = Buffer.from(String(b), "utf8");
  if (left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

function queueNameFor(token, expected) {
  if (!expected.length) return "personal";
  // 토큰이 곧 큐의 이름. 토큰 원문을 파일 이름에 남기지 않으려고 해시만 쓴다.
  return "q-" + fnv1a("" + token).toString(16).padStart(8, "0") + "-" + token.length;
}

function fnv1a(text) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/* --------------------------------------------------------------------------
 * 파일 저장소 — 큐 하나가 JSON 파일 하나, 큐별 직렬화 + atomic write
 * ------------------------------------------------------------------------ */

const locks = new Map();

function queueFile(dataDir, queueName) {
  const safe = queueName.replace(/[^a-zA-Z0-9._-]/g, "_");
  return path.join(dataDir, "queues", `${safe}.json`);
}

/** 같은 큐에 대한 요청을 순서대로 처리한다(read-modify-write 경쟁 방지). */
function withQueue(settings, queueName, fn) {
  const previous = locks.get(queueName) || Promise.resolve();
  const run = previous.then(async () => {
    const data = await loadQueue(settings.dataDir, queueName);
    return fn(data);
  });
  const tail = run.then(
    () => undefined,
    () => undefined,
  );
  locks.set(queueName, tail);
  // 마지막 대기자가 지나간 뒤에는 map 이 큐 이름만큼만 남게 정리한다.
  tail.then(() => {
    if (locks.get(queueName) === tail) locks.delete(queueName);
  });
  return run;
}

async function loadQueue(dataDir, queueName) {
  const file = queueFile(dataDir, queueName);
  let raw;
  try {
    raw = await fs.readFile(file, "utf8");
  } catch (err) {
    if (err && err.code === "ENOENT") return { messages: [] };
    throw err;
  }
  try {
    const saved = JSON.parse(raw);
    if (saved && Array.isArray(saved.messages)) return saved;
  } catch {
    // 깨진 파일은 비어 있는 큐로 취급한다(Worker 도 저장값이 이상하면 빈 큐를 쓴다).
    console.warn(`[pickle-connect] 큐 파일을 읽지 못했습니다: ${file}`);
  }
  return { messages: [] };
}

async function saveQueue(dataDir, queueName, data) {
  if (data.messages.length > MAX_MESSAGES) {
    // 오래된 answered 부터 덜어낸다. pending 은 남긴다.
    const answered = data.messages.filter((m) => m.status !== "pending");
    const drop = data.messages.length - MAX_MESSAGES;
    const dropIds = new Set(answered.slice(0, drop).map((m) => m.id));
    data.messages = data.messages.filter((m) => !dropIds.has(m.id));
  }
  const file = queueFile(dataDir, queueName);
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(data, null, 2), "utf8");
  await fs.rename(tmp, file);
}

/* --------------------------------------------------------------------------
 * 피클 쪽 문
 * ------------------------------------------------------------------------ */

async function handleInbox(res, settings, queue, url) {
  const includeAnswered = ["1", "all", "answered", "true"].includes(
    (url.searchParams.get("all") || url.searchParams.get("include") || "").toLowerCase(),
  );
  const data = await withQueue(settings, queue, async (state) => {
    const list = state.messages
      .filter((m) => (includeAnswered ? true : m.status === "pending"))
      .sort((a, b) => String(a.at).localeCompare(String(b.at)));
    return { messages: list.map(publicMessage) };
  });
  return sendJson(res, {
    ok: true,
    count: data.messages.length,
    messages: data.messages, // [{ id, from, title, text, at, status }]
    at: new Date().toISOString(),
  });
}

async function handleReply(res, req, settings, queue) {
  const body = await readJson(req);
  const id = str(body.id || body.message_id);
  const text = str(body.text || body.reply || body.answer);
  if (!id) return sendJson(res, { ok: false, error: "missing_id", detail: "id 가 필요합니다." }, 400);
  if (!text) return sendJson(res, { ok: false, error: "missing_text", detail: "text(또는 reply) 가 필요합니다." }, 400);

  const result = await withQueue(settings, queue, async (state) => {
    const index = state.messages.findIndex((m) => m.id === id);
    if (index === -1) return { code: 404 };
    const message = state.messages[index];
    message.reply = text;
    message.reply_at = str(body.at) || new Date().toISOString();
    message.status = "answered";
    await saveQueue(settings.dataDir, queue, state);
    return { code: 200, message: publicMessage(message) };
  });

  if (result.code === 404) {
    return sendJson(res, { ok: false, error: "message_not_found", detail: `id ${id} 메시지가 없습니다.` }, 404);
  }
  return sendJson(res, { ok: true, id, status: "answered", message: result.message });
}

/* --------------------------------------------------------------------------
 * 외부 AI 쪽 문
 * ------------------------------------------------------------------------ */

async function handleAsk(res, req, settings, queue, origin) {
  const body = await readJson(req);
  const text = str(body.text || body.prompt || body.message || body.body || body.content);
  if (!text) {
    return sendJson(res, { ok: false, error: "missing_text", detail: "text(또는 prompt/message) 가 필요합니다." }, 400);
  }
  const title = str(body.title || body.subject).slice(0, 120);
  const from = str(body.from || body.source).slice(0, 40) || "app";

  const message = await withQueue(settings, queue, async (state) => {
    const now = new Date().toISOString();
    const item = {
      id: "m_" + randomHex(5),
      from,
      title: title || "앱 요청",
      text: text.slice(0, 8000),
      status: "pending",
      reply: null,
      reply_at: null,
      at: now,
      created_at: now,
    };
    state.messages.push(item);
    await saveQueue(settings.dataDir, queue, state);
    return publicMessage(item);
  });

  return sendJson(
    res,
    {
      ok: true,
      id: message.id,
      status: message.status,
      message,
      poll: {
        method: "GET",
        url: `${origin}/api/status?id=${encodeURIComponent(message.id)}`,
      },
      hint: "피클은 비동기로 답합니다. 몇 분 뒤 status 로 확인하세요.",
    },
    202,
  );
}

async function handleStatus(res, settings, queue, id, origin) {
  if (!id) {
    const data = await withQueue(settings, queue, async (state) => {
      const pending = state.messages.filter((m) => m.status === "pending").length;
      return { pending, answered: state.messages.length - pending, total: state.messages.length };
    });
    return sendJson(res, { ok: true, ...data, at: new Date().toISOString() });
  }

  const message = await withQueue(settings, queue, async (state) => {
    const found = state.messages.find((m) => m.id === id);
    return found ? publicMessage(found) : null;
  });
  if (!message) {
    return sendJson(res, { ok: false, error: "message_not_found", id, detail: `id ${id} 메시지가 없습니다.` }, 404);
  }

  return sendJson(res, {
    ok: true,
    id: message.id,
    status: message.status, // pending | answered
    pending: message.status === "pending",
    reply: message.reply || null,
    title: message.title,
    text: message.text,
    from: message.from,
    at: message.at,
    answered_at: message.reply_at || null,
    message,
    ...(message.status === "pending" ? { poll_url: `${origin}/api/status?id=${encodeURIComponent(id)}` } : {}),
  });
}

async function handleMessages(res, settings, queue, url) {
  const status = (url.searchParams.get("status") || "all").toLowerCase();
  const limit = Math.min(Math.max(parseInt(url.searchParams.get("limit") || "20", 10) || 20, 1), 100);
  const messages = await withQueue(settings, queue, async (state) => {
    const list = state.messages
      .filter((m) => status === "all" || m.status === status)
      .slice()
      .sort((a, b) => String(b.at).localeCompare(String(a.at)))
      .slice(0, limit);
    return list.map(publicMessage);
  });
  return sendJson(res, { ok: true, count: messages.length, messages });
}

/* --------------------------------------------------------------------------
 * MCP (Streamable HTTP · JSON-RPC 2.0)
 * ------------------------------------------------------------------------ */

async function handleMcp(res, req, settings, queue) {
  if (req.method === "DELETE") {
    // 세션 종료 요청. 상태를 들고 있지 않으므로 그냥 받아 준다.
    res.writeHead(204, { ...CORS_HEADERS, "Mcp-Session-Id": "" });
    res.end();
    return;
  }
  if (req.method === "GET") {
    // 이 서버는 서버→클라이언트 SSE 스트림을 열지 않는다. 규격상 405 로 알린다.
    return sendJson(
      res,
      { jsonrpc: "2.0", error: { code: -32000, message: "SSE 스트림 없음. POST /mcp 로 요청하세요." }, id: null },
      405,
      { Allow: "POST, DELETE" },
    );
  }
  if (req.method !== "POST") {
    return sendJson(res, { jsonrpc: "2.0", error: { code: -32600, message: "Invalid Request" }, id: null }, 405, {
      Allow: "POST, DELETE",
    });
  }

  const raw = await readBody(req);
  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    return rpcResponse(res, null, null, { code: -32700, message: "Parse error" });
  }

  const batch = Array.isArray(payload);
  const requests = batch ? payload : [payload];
  const responses = [];
  let sessionId = headerOf(req, "mcp-session-id");

  for (const message of requests) {
    if (!message || typeof message !== "object") {
      responses.push({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request" } });
      continue;
    }
    const id = Object.prototype.hasOwnProperty.call(message, "id") ? message.id : undefined;
    const method = String(message.method || "");
    const params = message.params || {};

    if (id === undefined) {
      // 알림(notification)은 응답하지 않는다.
      continue;
    }

    try {
      if (method === "initialize") {
        sessionId = sessionId || `mcp-${randomHex(16)}`;
        responses.push(
          rpcResult(id, {
            protocolVersion: negotiateProtocol(params.protocolVersion),
            capabilities: { tools: { listChanged: false } },
            serverInfo: {
              name: "pickle-connect",
              title: "Pickle Connect",
              version: VERSION,
            },
            instructions:
              "사용자의 피클(개인 AI 비서)에게 비동기로 요청을 보내는 도구입니다. " +
              "ask_pickle 로 보내면 id 를 돌려주고, 피클의 답은 보통 몇 분 뒤에 옵니다. " +
              "check_pickle_reply 로 id 의 답을 확인하고, list_pickle_messages 로 최근 요청·답을 봅니다. " +
              "답이 아직 없으면 사용자에게 '피클이 아직 답하지 않았다'고 사실대로 말하세요.",
          }),
        );
      } else if (method === "ping") {
        responses.push(rpcResult(id, {}));
      } else if (method === "tools/list") {
        responses.push(rpcResult(id, { tools: toolDefinitions() }));
      } else if (method === "tools/call") {
        responses.push(await callTool(id, params, settings, queue));
      } else if (method === "resources/list") {
        responses.push(rpcResult(id, { resources: [] }));
      } else if (method === "resources/templates/list") {
        responses.push(rpcResult(id, { resourceTemplates: [] }));
      } else if (method === "prompts/list") {
        responses.push(rpcResult(id, { prompts: [] }));
      } else {
        responses.push({
          jsonrpc: "2.0",
          id,
          error: { code: -32601, message: `Method not found: ${method}` },
        });
      }
    } catch (err) {
      responses.push({
        jsonrpc: "2.0",
        id,
        error: { code: -32603, message: String((err && err.message) || err).slice(0, 300) },
      });
    }
  }

  if (!responses.length) {
    res.writeHead(202, { ...CORS_HEADERS, ...(sessionId ? { "Mcp-Session-Id": sessionId } : {}) });
    res.end();
    return;
  }

  const body = batch ? responses : responses[0];
  return sendJson(res, body, 200, {
    ...(sessionId ? { "Mcp-Session-Id": sessionId } : {}),
    "MCP-Protocol-Version": negotiateProtocol(headerOf(req, "mcp-protocol-version")),
  });
}

function negotiateProtocol(asked) {
  if (asked && MCP_PROTOCOLS.includes(asked)) return asked;
  return MCP_PROTOCOLS[0];
}

function rpcResult(id, result) {
  return { jsonrpc: "2.0", id, result };
}

function rpcResponse(res, id, result, error) {
  const base = { jsonrpc: "2.0", id };
  return sendJson(res, error ? { ...base, error } : { ...base, result }, error ? 400 : 200);
}

function toolDefinitions() {
  return [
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
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    {
      name: "check_pickle_reply",
      title: "피클 답장 확인",
      description:
        "ask_pickle(또는 외부 앱)로 보낸 메시지 id의 상태와 답장을 확인합니다. " +
        "wait_seconds를 주면 그 시간 동안 답을 기다립니다(최대 25초).",
      inputSchema: {
        type: "object",
        properties: {
          id: { type: "string", description: "ask_pickle이 돌려준 메시지 id (예: m_7f3a91ab)" },
          wait_seconds: {
            type: "number",
            description: "답이 올 때까지 기다릴 초(0~25).",
            minimum: 0,
            maximum: 25,
            default: 0,
          },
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
          status: {
            type: "string",
            enum: ["all", "pending", "answered"],
            description: "가져올 상태 (기본 all)",
            default: "all",
          },
          limit: { type: "number", description: "최대 개수(1~100, 기본 20)", minimum: 1, maximum: 100, default: 20 },
        },
        additionalProperties: false,
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
  ];
}

async function callTool(id, params, settings, queue) {
  const name = str(params.name);
  const args = params.arguments && typeof params.arguments === "object" ? params.arguments : {};

  try {
    if (name === "ask_pickle") {
      const text = str(args.text);
      if (!text) return toolError(id, "text 가 필요합니다.");
      let message = await withQueue(settings, queue, async (state) => {
        const now = new Date().toISOString();
        const item = {
          id: "m_" + randomHex(5),
          from: "mcp",
          title: str(args.title).slice(0, 120) || "앱 요청",
          text: text.slice(0, 8000),
          status: "pending",
          reply: null,
          reply_at: null,
          at: now,
          created_at: now,
        };
        state.messages.push(item);
        await saveQueue(settings.dataDir, queue, state);
        return publicMessage(item);
      });
      const wait = clampSeconds(args.wait_seconds);
      if (wait) message = (await waitForReply(settings, queue, message.id, wait)) || message;

      const lines = [
        `요청을 피클에게 넘겼습니다. (id: ${message.id})`,
        message.status === "answered"
          ? `피클의 답장:\n${message.reply}`
          : "피클은 아직 답하지 않았습니다. check_pickle_reply 로 id 를 다시 확인하세요.",
      ];
      return toolResult(id, lines.join("\n\n"), {
        id: message.id,
        status: message.status,
        reply: message.reply || null,
      });
    }

    if (name === "check_pickle_reply") {
      const messageId = str(args.id);
      if (!messageId) return toolError(id, "id 가 필요합니다.");
      const wait = clampSeconds(args.wait_seconds);
      let message = await withQueue(settings, queue, async (state) => {
        const found = state.messages.find((m) => m.id === messageId);
        return found ? publicMessage(found) : null;
      });
      if (!message) {
        return toolError(id, `id ${messageId} 메시지가 없습니다.`);
      }
      if (wait && message.status === "pending") {
        message = (await waitForReply(settings, queue, messageId, wait)) || message;
      }
      const text =
        message.status === "answered"
          ? `피클의 답장:\n${message.reply}`
          : "아직 답이 없습니다. 피클이 답하면 이 id 로 다시 확인할 수 있습니다.";
      return toolResult(id, text, {
        id: message.id,
        status: message.status,
        reply: message.reply || null,
        title: message.title || null,
        at: message.at || null,
        answered_at: message.reply_at || null,
      });
    }

    if (name === "list_pickle_messages") {
      const status = ["all", "pending", "answered"].includes(str(args.status).toLowerCase())
        ? str(args.status).toLowerCase()
        : "all";
      const limit = Math.min(Math.max(parseInt(args.limit, 10) || 20, 1), 100);
      const messages = await withQueue(settings, queue, async (state) => {
        return state.messages
          .filter((m) => status === "all" || m.status === status)
          .slice()
          .sort((a, b) => String(b.at).localeCompare(String(a.at)))
          .slice(0, limit)
          .map((m) => ({
            id: m.id,
            status: m.status,
            title: m.title || null,
            text: m.text,
            at: m.at,
            reply: m.reply || null,
          }));
      });
      const text = messages.length
        ? messages
            .map(
              (m) =>
                `- [${m.status}] ${m.at}  ${m.title ? m.title + " — " : ""}${trim(m.text, 120)}` +
                (m.reply ? `\n    ↳ ${trim(m.reply, 160)}` : ""),
            )
            .join("\n")
        : "큐에 메시지가 없습니다.";
      return toolResult(id, text, { count: messages.length, messages });
    }

    return {
      jsonrpc: "2.0",
      id,
      error: { code: -32602, message: `Unknown tool: ${name}` },
    };
  } catch (err) {
    return toolError(id, String((err && err.message) || err));
  }
}

function toolResult(id, text, structured) {
  return {
    jsonrpc: "2.0",
    id,
    result: {
      content: [{ type: "text", text }],
      ...(structured ? { structuredContent: structured } : {}),
      isError: false,
    },
  };
}

function toolError(id, text) {
  return {
    jsonrpc: "2.0",
    id,
    result: { content: [{ type: "text", text }], isError: true },
  };
}

async function waitForReply(settings, queue, id, seconds) {
  const deadline = Date.now() + Math.min(seconds, 25) * 1000;
  for (;;) {
    const message = await withQueue(settings, queue, async (state) => {
      const found = state.messages.find((m) => m.id === id);
      return found ? publicMessage(found) : null;
    });
    if (message && message.status === "answered") return message;
    if (Date.now() >= deadline) return null;
    await sleep(Math.min(1500, Math.max(200, deadline - Date.now())));
  }
}

function clampSeconds(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return 0;
  return Math.min(Math.floor(number), 25);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/* --------------------------------------------------------------------------
 * OpenAPI 3.1 (ChatGPT Custom GPT Actions · Grok 커스텀 액션)
 * ------------------------------------------------------------------------ */

function openapiSpec(origin) {
  const messageSchema = {
    type: "object",
    properties: {
      id: { type: "string" },
      status: { type: "string", enum: ["pending", "answered"] },
      title: { type: "string" },
      text: { type: "string" },
      from: { type: "string" },
      at: { type: "string" },
      reply: { type: ["string", "null"] },
      reply_at: { type: ["string", "null"] },
    },
    required: ["id", "status", "text"],
  };

  return {
    openapi: "3.1.0",
    info: {
      title: "Pickle Connect Relay",
      version: VERSION,
      description:
        "사용자의 피클(개인 AI 비서)에게 비동기로 요청을 보내고 답장을 확인하는 중계 서버입니다. " +
        "ask_pickle 로 보내면 id 를 받고, status 로 답장을 폴링합니다. 피클의 답은 보통 몇 분 걸립니다.",
    },
    servers: [{ url: origin, description: "이 중계 서버" }],
    paths: {
      "/api/ask": {
        post: {
          operationId: "askPickle",
          summary: "피클에게 요청 보내기",
          description:
            "피클에게 비동기 요청을 넣고 메시지 id를 받습니다. 답장은 즉시 오지 않으며 보통 몇 분 걸립니다.",
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    text: { type: "string", description: "피클에게 전달할 요청 내용" },
                    title: { type: "string", description: "짧은 제목(선택)" },
                  },
                  required: ["text"],
                },
              },
            },
          },
          responses: {
            "202": {
              description: "요청 접수",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    properties: {
                      ok: { type: "boolean" },
                      id: { type: "string" },
                      status: { type: "string" },
                      message: messageSchema,
                      hint: { type: "string" },
                    },
                    required: ["ok", "id", "status"],
                  },
                },
              },
            },
            "400": { description: "text 가 없음" },
            "401": { description: "토큰 필요" },
          },
        },
      },
      "/api/status": {
        get: {
          operationId: "checkPickleReply",
          summary: "피클 답장 확인",
          description: "요청 id의 상태와 피클의 답장을 확인합니다. status가 answered 이면 reply에 답이 들어 있습니다.",
          parameters: [
            {
              name: "id",
              in: "query",
              required: true,
              description: "askPickle 이 돌려준 메시지 id",
              schema: { type: "string" },
            },
          ],
          responses: {
            "200": {
              description: "메시지 상태",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    properties: {
                      ok: { type: "boolean" },
                      id: { type: "string" },
                      status: { type: "string", enum: ["pending", "answered"] },
                      pending: { type: "boolean" },
                      reply: { type: ["string", "null"] },
                      title: { type: "string" },
                      text: { type: "string" },
                      at: { type: "string" },
                      answered_at: { type: ["string", "null"] },
                      message: messageSchema,
                    },
                    required: ["ok", "id", "status", "pending"],
                  },
                },
              },
            },
            "404": { description: "해당 id 없음" },
            "401": { description: "토큰 필요" },
          },
        },
      },
      "/api/messages": {
        get: {
          operationId: "listPickleMessages",
          summary: "피클 메시지 목록",
          description: "최근 요청과 답장을 최신 순으로 봅니다. status 로 pending/answered/all 을 고를 수 있습니다.",
          parameters: [
            {
              name: "status",
              in: "query",
              required: false,
              schema: { type: "string", enum: ["all", "pending", "answered"], default: "all" },
            },
            { name: "limit", in: "query", required: false, schema: { type: "integer", default: 20, minimum: 1, maximum: 100 } },
          ],
          responses: {
            "200": {
              description: "메시지 목록",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    properties: {
                      ok: { type: "boolean" },
                      count: { type: "integer" },
                      messages: { type: "array", items: messageSchema },
                    },
                    required: ["ok", "count", "messages"],
                  },
                },
              },
            },
            "401": { description: "토큰 필요" },
          },
        },
      },
      "/health": {
        get: {
          operationId: "relayHealth",
          summary: "중계 서버 상태",
          description: "중계 서버가 살아 있는지 확인합니다.",
          responses: {
            "200": {
              description: "정상",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    properties: {
                      ok: { type: "boolean" },
                      service: { type: "string" },
                      version: { type: "string" },
                      auth: { type: "string", enum: ["token", "open"] },
                    },
                    required: ["ok"],
                  },
                },
              },
            },
          },
        },
      },
    },
  };
}

/* --------------------------------------------------------------------------
 * 작은 도우미들
 * ------------------------------------------------------------------------ */

function readBody(req, limit = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(Object.assign(new Error("요청 본문이 너무 큽니다."), { code: "body_too_large" }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

async function readJson(req) {
  try {
    const raw = await readBody(req);
    const data = JSON.parse(raw);
    return data && typeof data === "object" ? data : {};
  } catch {
    return {};
  }
}

function headerOf(req, name) {
  const value = req.headers[name];
  if (Array.isArray(value)) return value[0] || "";
  return value || "";
}

function str(value) {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return "";
}

function trim(text, max) {
  const value = str(text).replace(/\s+/g, " ");
  return value.length > max ? value.slice(0, max - 1) + "…" : value;
}

function randomHex(bytes) {
  return crypto.randomBytes(bytes).toString("hex");
}

function publicMessage(message) {
  return {
    id: message.id,
    from: message.from || "app",
    title: message.title || "",
    text: message.text,
    status: message.status,
    at: message.at,
    reply: message.reply || null,
    reply_at: message.reply_at || null,
  };
}

function sendJson(res, data, status = 200, headers = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...CORS_HEADERS,
    ...headers,
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
}

/* --------------------------------------------------------------------------
 * 실행
 * ------------------------------------------------------------------------ */

export function start() {
  const server = createRelayServer();
  const port = Number(process.env.PORT || 8787);
  const host = process.env.HOST || "0.0.0.0";
  const dataDir = path.resolve(process.env.DATA_DIR || "./data");

  server.listen(port, host, () => {
    const auth = tokensOf(process.env).length ? "token" : "open";
    console.log(`[pickle-connect] listening on http://${host}:${port} (auth: ${auth}, data: ${dataDir})`);
  });

  const shutdown = (signal) => {
    console.log(`[pickle-connect] ${signal} — 종료합니다.`);
    server.close(() => process.exit(0));
    // keep-alive 로 남아 있는 연결 때문에 종료가 늦어지지 않게.
    server.closeIdleConnections?.();
    setTimeout(() => {
      server.closeAllConnections?.();
      process.exit(0);
    }, 3000).unref();
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));

  return server;
}

const invokedDirectly = (() => {
  try {
    return process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
})();

if (invokedDirectly) start();
