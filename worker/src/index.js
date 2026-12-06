/**
 * 피클 커넥트 중계 서버 — Cloudflare Worker 완제품
 *
 * 한 개의 Worker 가 세 종류의 문을 함께 엽니다.
 *   1) 피클 쪽 문   GET  /health · GET /api/pickle/inbox · POST /api/pickle/reply
 *   2) 외부 AI 쪽 문 POST /api/ask · GET /api/status?id= · GET /api/ask/:id · GET /api/messages
 *   3) 표준 문      POST /mcp (Streamable HTTP MCP JSON-RPC 2.0) · GET /openapi.json
 *
 * 큐는 Durable Object 하나에 JSON 으로 담습니다(SQLite 백엔드, 무료 플랜 호환).
 * 토큰을 걸면 토큰마다 큐가 하나씩 생기고(해시로 이름을 만듦), 토큰이 없으면
 * 개인 단일 사용자 모드로 큐 하나("personal")를 씁니다.
 *
 * 별도 빌드 스텝 없음: `npx wrangler deploy` 로 그대로 배포됩니다.
 */

const VERSION = "1.1.0";
const SERVICE = "pickle-connect-relay";
const MAX_MESSAGES = 300;
const MCP_PROTOCOLS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers":
    "Authorization, Content-Type, Accept, X-Relay-Token, Mcp-Session-Id, MCP-Protocol-Version",
  "Access-Control-Expose-Headers": "Mcp-Session-Id, MCP-Protocol-Version",
  "Access-Control-Max-Age": "86400",
};

export default {
  /**
   * @param {Request} request
   * @param {{ RELAY_TOKEN?: string, RELAY_TOKENS?: string, RELAY_NAME?: string, QUEUES: DurableObjectNamespace }} env
   */
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    try {
      if (path === "/health" && request.method === "GET") {
        return json({
          ok: true,
          service: SERVICE,
          name: env.RELAY_NAME || SERVICE,
          version: VERSION,
          auth: tokensOf(env).length ? "token" : "open",
          at: new Date().toISOString(),
        });
      }

      if (path === "/" && request.method === "GET") {
        return json({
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

      if (path === "/openapi.json" && request.method === "GET") {
        return json(openapiSpec(url.origin), 200, { "Cache-Control": "public, max-age=300" });
      }

      // ---- 여기부터는 큐에 닿는 문: 토큰 검사 ----
      const token = presentedToken(request, url);
      if (!tokenAllowed(token, env)) {
        return json(
          {
            ok: false,
            error: "unauthorized",
            detail: "이 중계 서버에는 인증 토큰이 걸려 있습니다. Authorization: Bearer <token> 을 보내 주세요.",
          },
          401,
          { "WWW-Authenticate": 'Bearer realm="pickle-connect"' },
        );
      }
      const queue = queueNameFor(token, env);

      switch (path) {
        case "/api/pickle/inbox":
          if (request.method !== "GET" && request.method !== "POST") break;
          return handleInbox(env, queue, url);

        case "/api/pickle/reply":
          if (request.method !== "POST") break;
          return handleReply(request, env, queue);

        case "/api/ask":
          if (request.method !== "POST") break;
          return handleAsk(request, env, queue, url);

        case "/api/status":
          if (request.method !== "GET") break;
          return handleStatus(env, queue, url.searchParams.get("id") || "", url.origin);

        case "/api/messages":
          if (request.method !== "GET") break;
          return handleMessages(env, queue, url);

        case "/mcp":
          return handleMcp(request, env, queue);

        default: {
          const asked = path.match(/^\/api\/ask\/([^/]+)$/);
          if (asked && request.method === "GET") {
            return handleStatus(env, queue, decodeURIComponent(asked[1]), url.origin);
          }
        }
      }

      return json({ ok: false, error: "not_found", detail: `${request.method} ${path} 는 없습니다.` }, 404);
    } catch (err) {
      return json(
        { ok: false, error: "server_error", detail: String((err && err.message) || err).slice(0, 300) },
        500,
      );
    }
  },
};

/* --------------------------------------------------------------------------
 * 인증 · 큐 이름
 * ------------------------------------------------------------------------ */

function tokensOf(env) {
  return [env.RELAY_TOKEN, env.RELAY_TOKENS]
    .filter(Boolean)
    .join(",")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
}

function presentedToken(request, url) {
  const auth = request.headers.get("Authorization") || "";
  const match = auth.match(/^Bearer\s+(.+)$/i);
  if (match) return match[1].trim();
  const header = request.headers.get("X-Relay-Token");
  if (header && header.trim()) return header.trim();
  // 헤더를 못 넣는 앱(커스텀 커넥터 URL 등)을 위한 대비책.
  return (url.searchParams.get("token") || url.searchParams.get("key") || "").trim();
}

function tokenAllowed(token, env) {
  const expected = tokensOf(env);
  if (!expected.length) return true; // 개인 모드 · 열린 서버
  if (!token) return false;
  return expected.some((value) => constantTimeEqual(value, token));
}

function constantTimeEqual(a, b) {
  const left = new TextEncoder().encode(a);
  const right = new TextEncoder().encode(b);
  if (left.length !== right.length) return false;
  let diff = 0;
  for (let i = 0; i < left.length; i += 1) diff |= left[i] ^ right[i];
  return diff === 0;
}

function queueNameFor(token, env) {
  if (!tokensOf(env).length) return "personal";
  // 토큰이 곧 큐의 이름. 토큰 원문을 DO 이름에 남기지 않으려고 해시만 쓴다.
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
 * Durable Object 호출 도우미
 * ------------------------------------------------------------------------ */

async function queueRpc(env, queueName, op, payload) {
  const id = env.QUEUES.idFromName(queueName);
  const stub = env.QUEUES.get(id);
  const response = await stub.fetch("https://pickle-queue/rpc", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ op, payload: payload || {} }),
  });
  const data = await response.json();
  return { status: response.status, data };
}

/* --------------------------------------------------------------------------
 * 피클 쪽 문
 * ------------------------------------------------------------------------ */

async function handleInbox(env, queue, url) {
  const includeAnswered = ["1", "all", "answered", "true"].includes(
    (url.searchParams.get("all") || url.searchParams.get("include") || "").toLowerCase(),
  );
  const { data } = await queueRpc(env, queue, "inbox", { includeAnswered });
  return json({
    ok: true,
    count: data.messages.length,
    messages: data.messages, // [{ id, from, title, text, at, status }]
    at: new Date().toISOString(),
  });
}

async function handleReply(request, env, queue) {
  const body = await readJson(request);
  const id = str(body.id || body.message_id);
  const text = str(body.text || body.reply || body.answer);
  const status = str(body.status) || "answered";
  if (!id) return json({ ok: false, error: "missing_id", detail: "id 가 필요합니다." }, 400);
  if (!text) return json({ ok: false, error: "missing_text", detail: "text(또는 reply) 가 필요합니다." }, 400);

  const { status: code, data } = await queueRpc(env, queue, "reply", {
    id,
    text,
    at: str(body.at) || new Date().toISOString(),
    status,
  });
  if (code === 404) {
    return json({ ok: false, error: "message_not_found", detail: `id ${id} 메시지가 없습니다.` }, 404);
  }
  return json({ ok: true, id, status: "answered", message: data.message });
}

/* --------------------------------------------------------------------------
 * 외부 AI 쪽 문
 * ------------------------------------------------------------------------ */

async function handleAsk(request, env, queue, url) {
  const body = await readJson(request);
  const text = str(body.text || body.prompt || body.message || body.body || body.content);
  if (!text) {
    return json(
      { ok: false, error: "missing_text", detail: "text(또는 prompt/message) 가 필요합니다." },
      400,
    );
  }
  const title = str(body.title || body.subject).slice(0, 120);
  const from = str(body.from || body.source).slice(0, 40) || "app";

  const { data } = await queueRpc(env, queue, "ask", { text: text.slice(0, 8000), title, from });
  const message = data.message;
  return json(
    {
      ok: true,
      id: message.id,
      status: message.status,
      message,
      poll: {
        method: "GET",
        url: `${url.origin}/api/status?id=${encodeURIComponent(message.id)}`,
      },
      hint: "피클은 비동기로 답합니다. 몇 분 뒤 status 로 확인하세요.",
    },
    202,
  );
}

async function handleStatus(env, queue, id, origin) {
  if (!id) {
    const { data } = await queueRpc(env, queue, "stats", {});
    return json({ ok: true, ...data, at: new Date().toISOString() });
  }
  const { status, data } = await queueRpc(env, queue, "status", { id });
  if (status === 404) {
    return json({ ok: false, error: "message_not_found", id, detail: `id ${id} 메시지가 없습니다.` }, 404);
  }
  const message = data.message;
  return json({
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

async function handleMessages(env, queue, url) {
  const status = (url.searchParams.get("status") || "all").toLowerCase();
  const limit = Math.min(Math.max(parseInt(url.searchParams.get("limit") || "20", 10) || 20, 1), 100);
  const { data } = await queueRpc(env, queue, "messages", { status, limit });
  return json({ ok: true, count: data.messages.length, messages: data.messages });
}

/* --------------------------------------------------------------------------
 * MCP (Streamable HTTP · JSON-RPC 2.0)
 * ------------------------------------------------------------------------ */

async function handleMcp(request, env, queue) {
  if (request.method === "DELETE") {
    // 세션 종료 요청. 상태를 들고 있지 않으므로 그냥 받아 준다.
    return new Response(null, { status: 204, headers: { ...CORS_HEADERS, "Mcp-Session-Id": "" } });
  }
  if (request.method === "GET") {
    // 이 서버는 서버→클라이언트 SSE 스트림을 열지 않는다. 규격상 405 로 알린다.
    return json(
      { jsonrpc: "2.0", error: { code: -32000, message: "SSE 스트림 없음. POST /mcp 로 요청하세요." }, id: null },
      405,
      { Allow: "POST, DELETE" },
    );
  }
  if (request.method !== "POST") {
    return json({ jsonrpc: "2.0", error: { code: -32600, message: "Invalid Request" }, id: null }, 405, {
      Allow: "POST, DELETE",
    });
  }

  let payload;
  try {
    payload = await request.json();
  } catch {
    return rpcResponse(null, null, { code: -32700, message: "Parse error" });
  }

  const batch = Array.isArray(payload);
  const requests = batch ? payload : [payload];
  const responses = [];
  let sessionId = request.headers.get("Mcp-Session-Id") || "";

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
        responses.push(await callTool(id, params, env, queue));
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
    return new Response(null, {
      status: 202,
      headers: { ...CORS_HEADERS, ...(sessionId ? { "Mcp-Session-Id": sessionId } : {}) },
    });
  }

  const body = batch ? responses : responses[0];
  return json(body, 200, {
    ...(sessionId ? { "Mcp-Session-Id": sessionId } : {}),
    "MCP-Protocol-Version": negotiateProtocol(request.headers.get("MCP-Protocol-Version")),
  });
}

function negotiateProtocol(asked) {
  if (asked && MCP_PROTOCOLS.includes(asked)) return asked;
  return MCP_PROTOCOLS[0];
}

function rpcResult(id, result) {
  return { jsonrpc: "2.0", id, result };
}

function rpcResponse(id, result, error) {
  const base = { jsonrpc: "2.0", id };
  return json(error ? { ...base, error } : { ...base, result }, error ? 400 : 200);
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

async function callTool(id, params, env, queue) {
  const name = str(params.name);
  const args = params.arguments && typeof params.arguments === "object" ? params.arguments : {};

  try {
    if (name === "ask_pickle") {
      const text = str(args.text);
      if (!text) return toolError(id, "text 가 필요합니다.");
      const { data } = await queueRpc(env, queue, "ask", {
        text: text.slice(0, 8000),
        title: str(args.title).slice(0, 120),
        from: "mcp",
      });
      let message = data.message;
      const wait = clampSeconds(args.wait_seconds);
      if (wait) message = await waitForReply(env, queue, message.id, wait) || message;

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
      let message = (await queueRpc(env, queue, "status", { id: messageId })).data.message;
      if (wait && message && message.status === "pending") {
        message = (await waitForReply(env, queue, messageId, wait)) || message;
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
      const { data } = await queueRpc(env, queue, "messages", { status, limit });
      const messages = data.messages.map((m) => ({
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

async function waitForReply(env, queue, id, seconds) {
  const deadline = Date.now() + Math.min(seconds, 25) * 1000;
  for (;;) {
    const { data } = await queueRpc(env, queue, "status", { id });
    if (data.message && data.message.status === "answered") return data.message;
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

async function readJson(request) {
  try {
    const data = await request.json();
    return data && typeof data === "object" ? data : {};
  } catch {
    return {};
  }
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
  const buffer = new Uint8Array(bytes);
  crypto.getRandomValues(buffer);
  return Array.from(buffer, (b) => b.toString(16).padStart(2, "0")).join("");
}

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...CORS_HEADERS,
      ...headers,
    },
  });
}

/* --------------------------------------------------------------------------
 * Durable Object — 토큰 하나가 큐 하나
 * ------------------------------------------------------------------------ */

export class PickleQueue {
  constructor(state, env) {
    this.state = state;
    this.env = env;
  }

  async load() {
    const saved = await this.state.storage.get("state");
    if (saved && Array.isArray(saved.messages)) return saved;
    return { messages: [] };
  }

  async save(data) {
    if (data.messages.length > MAX_MESSAGES) {
      // 오래된 answered 부터 덜어낸다. pending 은 남긴다.
      const answered = data.messages.filter((m) => m.status !== "pending");
      const drop = data.messages.length - MAX_MESSAGES;
      const dropIds = new Set(answered.slice(0, drop).map((m) => m.id));
      data.messages = data.messages.filter((m) => !dropIds.has(m.id));
    }
    await this.state.storage.put("state", data);
  }

  async fetch(request) {
    let body;
    try {
      body = await request.json();
    } catch {
      return json({ ok: false, error: "bad_request" }, 400);
    }
    const op = str(body.op);
    const payload = body.payload && typeof body.payload === "object" ? body.payload : {};
    const data = await this.load();

    if (op === "inbox") {
      const list = data.messages
        .filter((m) => (payload.includeAnswered ? true : m.status === "pending"))
        .sort((a, b) => String(a.at).localeCompare(String(b.at)));
      return json({ ok: true, messages: list.map(publicMessage) });
    }

    if (op === "ask") {
      const now = new Date().toISOString();
      const message = {
        id: "m_" + randomHex(5),
        from: str(payload.from) || "app",
        title: str(payload.title) || "앱 요청",
        text: str(payload.text),
        status: "pending",
        reply: null,
        reply_at: null,
        at: now,
        created_at: now,
      };
      data.messages.push(message);
      await this.save(data);
      return json({ ok: true, message: publicMessage(message) });
    }

    if (op === "reply") {
      const index = data.messages.findIndex((m) => m.id === payload.id);
      if (index === -1) return json({ ok: false, error: "message_not_found" }, 404);
      const message = data.messages[index];
      message.reply = str(payload.text);
      message.reply_at = str(payload.at) || new Date().toISOString();
      message.status = "answered";
      await this.save(data);
      return json({ ok: true, message: publicMessage(message) });
    }

    if (op === "status") {
      const message = data.messages.find((m) => m.id === payload.id);
      if (!message) return json({ ok: false, error: "message_not_found" }, 404);
      return json({ ok: true, message: publicMessage(message) });
    }

    if (op === "messages") {
      const status = str(payload.status) || "all";
      const limit = Math.min(Math.max(parseInt(payload.limit, 10) || 20, 1), 100);
      const list = data.messages
        .filter((m) => status === "all" || m.status === status)
        .slice()
        .sort((a, b) => String(b.at).localeCompare(String(a.at)))
        .slice(0, limit);
      return json({ ok: true, messages: list.map(publicMessage) });
    }

    if (op === "stats") {
      const pending = data.messages.filter((m) => m.status === "pending").length;
      return json({
        ok: true,
        pending,
        answered: data.messages.length - pending,
        total: data.messages.length,
      });
    }

    return json({ ok: false, error: "unknown_op" }, 400);
  }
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
