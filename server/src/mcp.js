/**
 * MCP (Streamable HTTP · JSON-RPC 2.0) — ask_pickle · check_pickle_reply · list_pickle_messages.
 */

import { CORS_HEADERS, VERSION, headerOf, randomHex, readBody, sendJson, str, trim } from "./shared.js";
import { QUEUE_FULL, addMessage, publicMessage, withQueue } from "./store.js";

const MCP_PROTOCOLS = ["2025-06-18", "2025-03-26", "2024-11-05"];

export async function handleMcp(res, req, settings, queue) {
  if (req.method === "DELETE") {
    // Session termination request. No state is kept, so just accept it.
    res.writeHead(204, { ...CORS_HEADERS, "Mcp-Session-Id": "" });
    res.end();
    return;
  }
  if (req.method === "GET") {
    // This server never opens a server-to-client SSE stream. Per the spec, answer 405.
    return sendJson(
      res,
      { jsonrpc: "2.0", error: { code: -32000, message: "No SSE stream. Send requests with POST /mcp." }, id: null },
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
      // Notifications get no response.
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
              name: "ai-connect",
              title: "AI Connect",
              version: VERSION,
            },
            instructions:
              "Tools for sending asynchronous requests to the user's Pickle (personal AI assistant). " +
              "ask_pickle returns an id, and Pickle usually replies a few minutes later. " +
              "Use check_pickle_reply to check the reply for an id, and list_pickle_messages to see recent requests and replies. " +
              "If there is no reply yet, tell the user plainly that Pickle has not replied yet.",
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
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    {
      name: "check_pickle_reply",
      title: "Check Pickle's reply",
      description:
        "Checks the status and reply for a message id sent with ask_pickle (or by an external app). " +
        "With wait_seconds, waits that long for a reply (up to 25 seconds).",
      inputSchema: {
        type: "object",
        properties: {
          id: { type: "string", description: "Message id returned by ask_pickle (e.g. m_7f3a91ab)" },
          wait_seconds: {
            type: "number",
            description: "Seconds to wait for a reply (0-25).",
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
      title: "List Pickle messages",
      description: "Lists requests and replies in this relay server's queue, newest first.",
      inputSchema: {
        type: "object",
        properties: {
          status: {
            type: "string",
            enum: ["all", "pending", "answered"],
            description: "Status to fetch (default all)",
            default: "all",
          },
          limit: { type: "number", description: "Max count (1-100, default 20)", minimum: 1, maximum: 100, default: 20 },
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
      if (!text) return toolError(id, "text is required.");
      let message = await addMessage(settings, queue, { from: "mcp", title: str(args.title).slice(0, 120), text });
      if (!message) return toolError(id, QUEUE_FULL);
      const wait = clampSeconds(args.wait_seconds);
      if (wait) message = (await waitForReply(settings, queue, message.id, wait)) || message;

      const lines = [
        `Request sent to Pickle. (id: ${message.id})`,
        message.status === "answered"
          ? `Pickle's reply:\n${message.reply}`
          : "Pickle has not replied yet. Check the id again with check_pickle_reply.",
      ];
      return toolResult(id, lines.join("\n\n"), {
        id: message.id,
        status: message.status,
        reply: message.reply || null,
      });
    }

    if (name === "check_pickle_reply") {
      const messageId = str(args.id);
      if (!messageId) return toolError(id, "id is required.");
      const wait = clampSeconds(args.wait_seconds);
      let message = await withQueue(settings, queue, async (state) => {
        const found = state.messages.find((m) => m.id === messageId);
        return found ? publicMessage(found) : null;
      });
      if (!message) {
        return toolError(id, `No message with id ${messageId}.`);
      }
      if (wait && message.status === "pending") {
        message = (await waitForReply(settings, queue, messageId, wait)) || message;
      }
      const text =
        message.status === "answered"
          ? `Pickle's reply:\n${message.reply}`
          : "No reply yet. Once Pickle replies, check again with this id.";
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
        : "The queue has no messages.";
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
