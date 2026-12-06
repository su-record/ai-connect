/**
 * AI 커넥트 중계 서버 — 일반 Node.js 완제품 (AWS · VPS · 홈서버 · Docker)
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
import path from "node:path";
import { fileURLToPath } from "node:url";
import { handleAsk, handleInbox, handleMessages, handleReply, handleStatus } from "./api.js";
import { presentedToken, queueNameFor, tokenAllowed, tokensOf } from "./auth.js";
import { handleMcp } from "./mcp.js";
import { openapiSpec } from "./openapi.js";
import { CORS_HEADERS, SERVICE, VERSION, sendJson } from "./shared.js";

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
      let id;
      try {
        id = decodeURIComponent(asked[1]);
      } catch {
        return sendJson(res, { ok: false, error: "bad_id", detail: "id 형식이 잘못됐습니다." }, 400);
      }
      return handleStatus(res, settings, queue, id, origin);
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
