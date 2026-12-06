/**
 * MCP (Streamable HTTP · JSON-RPC 2.0) — ask_pickle · check_pickle_reply · list_pickle_messages.
 */

import { CORS_HEADERS, VERSION, headerOf, randomHex, readBody, sendJson, str, trim } from "./shared.js";
import { QUEUE_FULL, addMessage, publicMessage, withQueue } from "./store.js";

const MCP_PROTOCOLS = ["2025-06-18", "2025-03-26", "2024-11-05"];

export async function handleMcp(res, req, settings, queue) {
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
      let message = await addMessage(settings, queue, { from: "mcp", title: str(args.title).slice(0, 120), text });
      if (!message) return toolError(id, QUEUE_FULL);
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
