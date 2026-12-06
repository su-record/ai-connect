/**
 * 로컬 확인용 실행기 — Worker 를 Node http 서버로 감싸서 띄웁니다.
 *
 *   node worker/test/serve.js 8787
 *
 * 실제 Cloudflare 에 올리기 전에 미니앱(app.py)과의 왕복을 확인할 때 씁니다.
 * 개인 모드(토큰 없음)로 뜹니다. 토큰을 걸려면 RELAY_TOKEN=... 환경변수를 주세요.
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
