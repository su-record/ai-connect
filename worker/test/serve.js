/**
 * Local runner — wraps the Worker in a Node http server.
 *
 *   node worker/test/serve.js 8787
 *
 * Use it to check the round trip with the mini app (app.py) before deploying to Cloudflare.
 * Starts in personal mode (no token). Set the RELAY_TOKEN=... environment variable to require a token.
 */
import http from "node:http";
import worker from "../src/index.js";
import { makeEnv } from "./fake-env.js";

const port = Number(process.argv[2] || process.env.PORT || 8787);
const tokens = (process.env.RELAY_TOKEN || "")
  .split(",")
  .map((value) => value.trim())
  .filter(Boolean);
const env = makeEnv({ tokens });

const server = http.createServer(async (req, res) => {
  try {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = chunks.length ? Buffer.concat(chunks) : undefined;
    const headers = {};
    for (const [key, value] of Object.entries(req.headers)) {
      if (value !== undefined) headers[key] = Array.isArray(value) ? value.join(", ") : value;
    }
    const request = new Request(`http://127.0.0.1:${port}${req.url}`, {
      method: req.method,
      headers,
      body,
    });
    const response = await worker.fetch(request, env);
    const out = Buffer.from(await response.arrayBuffer());
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(out);
  } catch (err) {
    res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ ok: false, error: String((err && err.message) || err) }));
  }
});

server.listen(port, "127.0.0.1", () => {
  console.log(`READY http://127.0.0.1:${port}`);
});
