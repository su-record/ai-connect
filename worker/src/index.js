/**
 * AI Connect relay server — complete Cloudflare Worker
 *
 * A single Worker serves three kinds of endpoints.
 *   1) Pickle side       GET  /health · GET /api/pickle/inbox · POST /api/pickle/reply
 *   2) External AI side  POST /api/ask · GET /api/status?id= · GET /api/ask/:id · GET /api/messages
 *   3) Standard          POST /mcp (Streamable HTTP MCP JSON-RPC 2.0) · GET /openapi.json
 *
 * The queue lives in a Durable Object, one storage key per message (queue.js, SQLite backend, works on the free plan).
 * With tokens set, each token gets its own queue (named by a hash); without tokens it
 * runs in single-user personal mode with one queue ("personal"). Access checks live in auth.js.
 *
 * No build step: deploy as-is with `npx wrangler deploy`.
 */

import { locked, presentedToken, queueNameFor, tokenAllowed } from "./auth.js";
import { openapiSpec } from "./openapi.js";
import { handleAsk, handleInbox, handleMessages, handleReply, handleStatus } from "./api.js";
import { handleMcp } from "./mcp.js";
import { CORS_HEADERS, SERVICE, VERSION, json } from "./shared.js";

export { PickleQueue } from "./queue.js";

export default {
  /**
   * @param {Request} request
   * @param {{ RELAY_TOKEN?: string, RELAY_TOKENS?: string, RELAY_NAME?: string, SUBSCRIPTIONS?: KVNamespace, QUEUES: DurableObjectNamespace }} env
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
          auth: locked(env) ? "token" : "open",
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
        return json(openapiSpec(url.origin, VERSION), 200, { "Cache-Control": "public, max-age=300" });
      }

      // ---- Endpoints below touch the queue: check the token ----
      const token = presentedToken(request, url);
      if (!(await tokenAllowed(token, env))) {
        return json(
          {
            ok: false,
            error: "unauthorized",
            detail: "This relay server requires an auth token. Send Authorization: Bearer <token>.",
          },
          401,
          { "WWW-Authenticate": 'Bearer realm="ai-connect"' },
        );
      }
      const queue = await queueNameFor(token, env);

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
            let id;
            try {
              id = decodeURIComponent(asked[1]);
            } catch {
              return json({ ok: false, error: "bad_id", detail: "Invalid id format." }, 400);
            }
            return handleStatus(env, queue, id, url.origin);
          }
        }
      }

      return json({ ok: false, error: "not_found", detail: `${request.method} ${path} not found.` }, 404);
    } catch (err) {
      return json(
        { ok: false, error: "server_error", detail: String((err && err.message) || err).slice(0, 300) },
        500,
      );
    }
  },
};
