# Relay server (plain Node.js · AWS · VPS · Docker)

A complete package that runs the AI Connect HTTP inbox **without Cloudflare**. It implements the
**same HTTP · MCP · OpenAPI contract** as `worker/`, and since it has no external npm packages it starts
right away on Node 18 or later. It runs the same way on AWS EC2·Lightsail, a regular VPS, a home server, a NAS,
or Docker.

```
External AI (MCP·OpenAPI)  ──▶  this server  ──▶  Pickle (GET /api/pickle/inbox)
        ▲                          │                 │
        └── check reply ◀── /api/status ◀── POST /api/pickle/reply
```

## Quick start — run with Node.js

```bash
cd server
node src/index.js          # or npm start
# [ai-connect] listening on http://0.0.0.0:8787 (auth: open, data: .../data)
```

In another terminal:

```bash
curl -s http://localhost:8787/health
# {"ok":true,"service":"ai-connect-relay","name":"ai-connect-relay","version":"1.2.0","auth":"open","at":"..."}
```

When you put it on a public URL, set a token.

```bash
RELAY_TOKEN='change_me' node src/index.js
# or several: RELAY_TOKENS='tok_a,tok_b'
```

With a token set, every queue path (`/api/*`, `/mcp`) requires `Authorization: Bearer <token>`
(or `X-Relay-Token`, `?token=`), and **each token gets its own queue**.

## Quick start — Docker

```bash
cd server
docker compose up -d
docker compose logs -f relay
curl -s http://localhost:8787/health
```

For a token, uncomment `RELAY_TOKEN` in `docker-compose.yml`, fill in the value, and
bring it up again with `docker compose up -d`. Queues live in the `relay-data` volume, so they survive
removing and recreating the container.

Without compose, in a single command:

```bash
docker build -t ai-connect-relay .
docker run -d --name ai-connect-relay \
  -p 8787:8787 \
  -v relay-data:/data \
  -e RELAY_TOKEN='change_me' \
  --restart unless-stopped \
  ai-connect-relay
```

The image includes a `HEALTHCHECK`, so its status shows up in `docker ps`.

## Environment variables

| Name | Default | Description |
| --- | --- | --- |
| `PORT` | `8787` | Port to listen on |
| `HOST` | `0.0.0.0` | Address to listen on. `127.0.0.1` if used only behind a reverse proxy |
| `DATA_DIR` | `./data` | Folder for the queue JSON files (`/data` in the Docker image) |
| `RELAY_TOKEN` | (none) | A single token. Setting it enables token mode |
| `RELAY_TOKENS` | (none) | Several tokens, comma-separated. Read together with `RELAY_TOKEN` |
| `RELAY_NAME` | `ai-connect-relay` | Name shown in the `name` field of `/health` |

With no tokens at all, it runs in **open mode** (used with just the URL, no token). Open mode is fine when your own server
stays on a home or office internal network, but if it is open to the internet, set a token.

## Data storage

- One file per queue: `DATA_DIR/queues/personal.json` (open mode) or
  `DATA_DIR/queues/q-<hash>-<length>.json` (per token).
- Writes are **serialized per queue**: written to a temp file, then swapped in with `rename`. Even when
  many requests arrive at once, no file is left half-written, and after a server restart
  pending requests and replies are still there.
- A queue keeps up to **300** messages; beyond that, the `answered` ones answered longest ago are cleaned up first. When 200 requests are waiting for a reply, new requests are rejected with `429`
  (`pending` ones are kept).
- To back up, just copy the `DATA_DIR` folder. With Docker:
  `docker run --rm -v relay-data:/data -v "$PWD":/backup alpine tar czf /backup/relay-data.tgz -C /data .`

## Adding HTTPS (Caddy — the shortest)

The public URL must be HTTPS for the mini app and the ChatGPT·Grok Bot connectors to connect. Caddy gets a certificate
automatically as long as you have a domain.

```caddyfile
relay.example.com {
    reverse_proxy 127.0.0.1:8787
}
```

```bash
sudo caddy run --config Caddyfile     # or register it with systemd
curl -s https://relay.example.com/health
```

The server reads `X-Forwarded-Proto`·`X-Forwarded-Host` and puts the real `https://` URL into
`servers[0].url` of `/openapi.json` and into the polling URL returned by `/api/ask`.

## Adding HTTPS (Nginx)

```nginx
server {
    listen 443 ssl;
    server_name relay.example.com;

    ssl_certificate     /etc/letsencrypt/live/relay.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/relay.example.com/privkey.pem;

    location / {
        proxy_pass http://127.0.0.1:8787;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        client_max_body_size 2m;
    }
}
```

Get the certificate with `sudo certbot --nginx -d relay.example.com`.
Behind a proxy, set `HOST=127.0.0.1` so port 8787 is not exposed. Docker needs `HOST=0.0.0.0` inside the
container, so instead keep the port in `docker-compose.yml` as `127.0.0.1:8787:8787` (the default).

## On AWS (EC2 · Lightsail)

1. Create an instance and open **only 80 and 443** in the security group/firewall (do not open 8787).
2. Install Docker, upload this folder, and run `docker compose up -d`.
3. Point your domain's A record at the instance IP (Elastic IP recommended), and add HTTPS with Caddy/Nginx as above.
4. Put `https://relay.example.com` into the **Your own server** field in STEP 1 of the mini app, and
   if you set a token, put the same value into the auth token field.

When running Node directly with systemd:

```ini
# /etc/systemd/system/ai-connect.service
[Unit]
Description=AI Connect relay
After=network.target

[Service]
WorkingDirectory=/opt/ai-connect/server
ExecStart=/usr/bin/node src/index.js
Environment=PORT=8787
Environment=HOST=127.0.0.1
Environment=DATA_DIR=/var/lib/ai-connect
Environment=RELAY_TOKEN=change_me
Restart=always
User=pickle

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload && sudo systemctl enable --now ai-connect
```

## Connecting the mini app

1. Check that the server returns 200 at `https://.../health`.
2. Open the **AI Connect** mini app and, in STEP 1, choose **Your own server · Build & connect**.
3. Enter the server URL (and the auth token, if you set one), then press "Check connection".

## Paths (same as the Worker)

| Endpoint | Path | Used by |
| --- | --- | --- |
| Health | `GET /health` | Mini app, monitoring |
| Inbox | `GET|POST /api/pickle/inbox` | Pickle |
| Reply | `POST /api/pickle/reply` | Pickle |
| Request | `POST /api/ask` | External AI |
| Lookup | `GET /api/status?id=m_…` · `GET /api/ask/m_…` | External AI |
| List | `GET /api/messages?status=&limit=` | External AI |
| MCP | `POST /mcp` (Streamable HTTP, JSON-RPC 2.0) | Claude Code·Codex·Grok Bot·ChatGPT app connectors |
| OpenAPI | `GET /openapi.json` (3.1) | ChatGPT Custom GPT Actions |

```bash
# An external AI sends Pickle a request
curl -s -X POST https://relay.example.com/api/ask \
  -H 'Content-Type: application/json' \
  -H 'Authorization: Bearer <token>' \
  -d '{"text":"Summarize my schedule for tomorrow","title":"Schedule"}'
# {"ok":true,"id":"m_3f8a91c2d0","status":"pending", ...}

# Pickle's inbox
curl -s https://relay.example.com/api/pickle/inbox -H 'Authorization: Bearer <token>'

# Check the reply
curl -s 'https://relay.example.com/api/status?id=m_3f8a91c2d0' -H 'Authorization: Bearer <token>'
```

To connect MCP·OpenAPI to an external AI, follow the section on connecting external AI apps in the root
[README](../README.md). Only the URL changes, to `https://relay.example.com`.

## Tests

```bash
cd server
npm test        # 24 tests. If python3 is missing, as on Windows: PYTHON=python npm test
```

- `test/server.test.js` — starts the real server and checks: open/token modes,
  401, `X-Relay-Token`·query token, per-token queue isolation, the ask→inbox→reply→status round trip,
  path-form lookup, `/openapi.json`, 404, **file persistence (restart)**, **serialization of concurrent requests**.
- `test/mcp.test.js` — MCP `initialize`·`tools/list`·`tools/call`·`wait_seconds`·notifications·errors.
- `test/limits.test.js` — pending request cap (429), preserving a corrupted queue file, malformed percent-encoding (400), reply length limit.
- The last case in `server.test.js` actually runs `mini-app/app.py` with the Flask test client and
  goes through activation → sync → reply (needs python + flask + requests; skipped if missing).
- Code: `src/index.js` (server, routing) · `api.js` · `mcp.js` · `openapi.js` · `auth.js` · `store.js` (file storage) · `shared.js`
  Standalone run: `python3 test/app_compat.py http://127.0.0.1:8787`

## How it differs from the Worker

| | `worker/` | `server/` |
| --- | --- | --- |
| Runtime | Cloudflare Workers (free plan) | AWS·VPS·home server·Docker |
| Storage | Durable Object (SQLite) | JSON files under `DATA_DIR` |
| Install | `npx wrangler deploy` | `node src/index.js` · `docker compose up -d` |
| HTTPS | Built in (`*.workers.dev`) | Set up yourself with Caddy/Nginx, etc. |
| Contract | Same — `/health`·`/api/*`·`/mcp`·`/openapi.json` | Same |
| Token and queue naming | Same | Same (queue name from the token hash) |

With the same token, both implementations derive the same queue name, but since their storage differs they **do not
share messages with each other**. Pick one.
