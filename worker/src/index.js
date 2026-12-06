/**
 * AI 커넥트 중계 서버 — Cloudflare Worker 완제품
 *
 * 한 개의 Worker 가 세 종류의 문을 함께 엽니다.
 *   1) 피클 쪽 문   GET  /health · GET /api/pickle/inbox · POST /api/pickle/reply
 *   2) 외부 AI 쪽 문 POST /api/ask · GET /api/status?id= · GET /api/ask/:id · GET /api/messages
 *   3) 표준 문      POST /mcp (Streamable HTTP MCP JSON-RPC 2.0) · GET /openapi.json
 *
 * 큐는 Durable Object 에 메시지마다 한 칸씩 담습니다(queue.js · SQLite 백엔드, 무료 플랜 호환).
 * 토큰을 걸면 토큰마다 큐가 하나씩 생기고(해시로 이름을 만듦), 토큰이 없으면
 * 개인 단일 사용자 모드로 큐 하나("personal")를 씁니다. 출입 확인은 auth.js 에 있습니다.
 *
 * 별도 빌드 스텝 없음: `npx wrangler deploy` 로 그대로 배포됩니다.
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

      // ---- 여기부터는 큐에 닿는 문: 토큰 검사 ----
      const token = presentedToken(request, url);
      if (!(await tokenAllowed(token, env))) {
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
              return json({ ok: false, error: "bad_id", detail: "id 형식이 잘못됐습니다." }, 400);
            }
            return handleStatus(env, queue, id, url.origin);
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
