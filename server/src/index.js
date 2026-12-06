/**
 * AI Connect relay server — complete plain Node.js build (AWS · VPS · home server · Docker)
 *
 * Implements **the same HTTP, MCP and OpenAPI contract** as the Cloudflare Worker (`worker/src/index.js`)
 * using only Node built-in modules, with no external npm dependencies.
 *
 *   1) Pickle side       GET /health · GET|POST /api/pickle/inbox · POST /api/pickle/reply
 *   2) External AI side  POST /api/ask · GET /api/status?id= · GET /api/ask/:id · GET /api/messages
 *   3) Standard          POST /mcp (Streamable HTTP MCP JSON-RPC 2.0) · GET /openapi.json
 *
 * Each queue is one file, `DATA_DIR/queues/<queue name>.json`. With tokens set, each token
 * gets its own queue (named by a hash); without tokens it runs in single-user personal mode
 * with one queue ("personal"). Writes are serialized per queue and swapped in atomically
 * via temp file → rename, so concurrent requests and restarts never corrupt messages.
 *
 * Environment variables
 *   PORT         default 8787
 *   HOST         default 0.0.0.0
 *   DATA_DIR     default ./data
 *   RELAY_TOKEN  a single token (enables token mode)
 *   RELAY_TOKENS comma-separated tokens (merged with RELAY_TOKEN)
 *   RELAY_NAME   name shown on /health (default ai-connect-relay)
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
 * Create the server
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
    // Drain any unread body so endpoints that skip it (e.g. 401, inbox POST) don't stall the connection.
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
 * Request handling — same order as the Worker's fetch()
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

    // ---- Endpoints below touch the queue: check the token ----
    const token = presentedToken(req, url);
    if (!tokenAllowed(token, settings.tokens)) {
      return sendJson(
        res,
        {
          ok: false,
          error: "unauthorized",
          detail: "This relay server requires an auth token. Send Authorization: Bearer <token>.",
        },
        401,
        { "WWW-Authenticate": 'Bearer realm="ai-connect"' },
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
        return sendJson(res, { ok: false, error: "bad_id", detail: "Invalid id format." }, 400);
      }
      return handleStatus(res, settings, queue, id, origin);
    }

    return sendJson(res, { ok: false, error: "not_found", detail: `${req.method} ${pathname} not found.` }, 404);
  } catch (err) {
    return sendJson(
      res,
      { ok: false, error: "server_error", detail: String((err && err.message) || err).slice(0, 300) },
      500,
    );
  }
}

/** The origin the request actually arrived at. Yields the https URL even behind a reverse proxy. */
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
 * Run
 * ------------------------------------------------------------------------ */

export function start() {
  const server = createRelayServer();
  const port = Number(process.env.PORT || 8787);
  const host = process.env.HOST || "0.0.0.0";
  const dataDir = path.resolve(process.env.DATA_DIR || "./data");

  server.listen(port, host, () => {
    const auth = tokensOf(process.env).length ? "token" : "open";
    console.log(`[ai-connect] listening on http://${host}:${port} (auth: ${auth}, data: ${dataDir})`);
  });

  const shutdown = (signal) => {
    console.log(`[ai-connect] ${signal} — shutting down.`);
    server.close(() => process.exit(0));
    // Don't let lingering keep-alive connections delay shutdown.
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
