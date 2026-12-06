// Deploy this module only behind ChatGPT Sites' authenticated, owner-private gateway.
const serverInfo = { name: "ai-connect", version: "1.0.0" };
const capabilities = { tools: {} };
const toolNames = new Set(["ask_pickle", "check_pickle_reply", "list_pickle_messages"]);

function json(body, status = 200) {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

function error(id, code, message, status = 200) {
  return json({ jsonrpc: "2.0", id, error: { code, message } }, status);
}

async function callRelay(env, method, params, id) {
  const target = new URL(env.PICKLE_MCP_URL);
  if (target.protocol !== "https:" || target.username || target.password || target.search || target.hash) {
    throw new Error("Expected an HTTPS MCP endpoint without credentials or a query string.");
  }
  const headers = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" };
  if (env.PICKLE_RELAY_TOKEN) headers.Authorization = "Bearer " + env.PICKLE_RELAY_TOKEN;
  const response = await fetch(target, {
    method: "POST",
    redirect: "error",
    headers,
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
    signal: AbortSignal.timeout(35000),
  });
  if (!response.ok) return error(id, -32000, "Pickle relay returned HTTP " + response.status);
  const rpc = await response.json(); // Both Pickle relay implementations return JSON for requests.
  if (rpc.jsonrpc !== "2.0" || rpc.id !== id) throw new Error("Invalid relay response.");
  if (rpc.error) return error(id, -32000, "The relay rejected this request.");
  if (method === "tools/list") {
    return { tools: rpc.result.tools.filter((tool) => toolNames.has(tool.name)) };
  }
  if (!Array.isArray(rpc.result?.content)) throw new Error("Invalid tool result.");
  return rpc.result;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname !== "/mcp") return new Response("AI Connect", { status: url.pathname === "/" ? 200 : 404 });
    if (request.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST" } });
    const origin = request.headers.get("Origin");
    if (origin && origin !== url.origin) return new Response(null, { status: 403 });
    if (request.headers.get("Content-Type")?.split(";")[0].trim() !== "application/json") {
      return new Response(null, { status: 415 });
    }
    let rpc;
    try { rpc = await request.json(); } catch { return error(null, -32700, "Invalid JSON.", 400); }
    if (rpc?.jsonrpc !== "2.0" || typeof rpc.method !== "string") return error(null, -32600, "Invalid request.", 400);
    const { id, method, params = {} } = rpc;
    if (id === undefined) return new Response(null, { status: 202 });
    let result;
    if (method === "server/discover") {
      result = { supportedVersions: ["2026-07-28"], capabilities };
    } else if (method === "initialize") {
      result = { protocolVersion: "2025-06-18", capabilities, serverInfo };
    } else if (method === "ping") {
      result = {};
    } else if (method === "tools/list" || method === "tools/call") {
      let relayParams = {};
      if (method === "tools/call") {
        const caller = request.headers.get("oai-authenticated-user-email")?.trim().toLowerCase();
        if (!caller || caller !== env.PICKLE_OWNER_EMAIL?.trim().toLowerCase()) {
          return error(id, -32001, "Only the Site owner can use this relay.", 403);
        }
        if (!toolNames.has(params?.name)) return error(id, -32602, "Unknown Pickle tool.");
        relayParams = { name: params.name, arguments: params.arguments ?? {} };
      }
      try {
        result = await callRelay(env, method, relayParams, id);
      } catch {
        return error(id, -32000, "Could not read the configured Pickle relay response.");
      }
      if (result instanceof Response) return result;
    } else {
      return error(id, -32601, "Method not found.");
    }
    return json({ jsonrpc: "2.0", id, result: {
      ...result, resultType: "complete", _meta: { "io.modelcontextprotocol/serverInfo": serverInfo },
    } });
  },
};
