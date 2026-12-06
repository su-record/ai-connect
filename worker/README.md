# Relay server (Cloudflare Worker)

The HTTP inbox used by the AI Connect mini app, as a **complete, ready-to-run package**. It runs as-is on the
Cloudflare free plan and deploys with a single `npx wrangler deploy`, with no separate build step.

> To run it on AWS, a VPS, a home server or Docker without Cloudflare, use [`../server/`](../server/README.md).
> The contract (`/health`·`/api/*`·`/mcp`·`/openapi.json`) is the same, and it starts with `node src/index.js` or `docker compose up -d`.

```
External AI (MCP·OpenAPI)  ──▶  this Worker  ──▶  Pickle (GET /api/pickle/inbox)
        ▲                          │                 │
        └── check reply ◀── /api/status ◀── POST /api/pickle/reply
```

## Deploy in one step

```bash
cd worker
npx wrangler login      # log in with your Cloudflare account when the browser opens
npx wrangler deploy     # → https://ai-connect-relay.<account>.workers.dev
```

- On the first deploy, the `PickleQueue` Durable Object is created along with it (`migrations` in `wrangler.jsonc`).
  The free plan uses SQLite-backed Durable Objects, so it is declared with `new_sqlite_classes`.
- Put the URL from the deploy output into the **Your own server** field in STEP 1 of the mini app, and you are connected.
- If you deployed before under the old name `pickle-connect-relay`, set `"name"` in `wrangler.jsonc` back to it before
  redeploying. Otherwise the deploy creates a separate `ai-connect-relay` Worker with a new URL and an empty queue.
- To use a custom domain, add `routes` to `wrangler.jsonc`, or attach it in the Cloudflare dashboard under
  **Workers → Settings → Domains & Routes**.

## Auth token (optional)

Without a token, it runs in **personal mode** (works without a token, queue name `personal`).
If you put it on a public URL, setting a token is recommended.

```bash
# 1) Register the secret (enter the value at the prompt)
npx wrangler secret put RELAY_TOKEN

# 2) For local development, use .dev.vars
cp .dev.vars.example .dev.vars    # fill in RELAY_TOKEN=...
```

- Once a token is set, requests get `401` when `Authorization: Bearer <token>` is missing or wrong.
- The token is the queue's name. Each token gets its own queue, so one Worker can serve several people separately.
  For several tokens, separate them with commas, like `RELAY_TOKENS="tok_a,tok_b"`.
- For apps that cannot set headers (some custom connectors), a `?token=<token>` query is also accepted.
  Query strings can end up in logs, though, so prefer the header.

## Verify

```bash
curl -s https://<worker>/health
# {"ok":true,"service":"ai-connect-relay","version":"1.2.0","auth":"open","at":"..."}

# An external app sends Pickle a request
curl -s -X POST https://<worker>/api/ask \
  -H 'Content-Type: application/json' \
  -d '{"text":"Summarize my schedule for tomorrow","title":"Schedule"}'
# {"ok":true,"id":"m_3f8a91c2d0","status":"pending", ...}

# Pickle's inbox (the URL the mini app calls)
curl -s https://<worker>/api/pickle/inbox

# Write Pickle's reply
curl -s -X POST https://<worker>/api/pickle/reply \
  -H 'Content-Type: application/json' \
  -d '{"id":"m_3f8a91c2d0","text":"Tomorrow you have one meeting at 10."}'

# The external app checks the reply
curl -s 'https://<worker>/api/status?id=m_3f8a91c2d0'
```

## Endpoints

| Path | Who | What it does |
| --- | --- | --- |
| `GET /health` | Everyone | Liveness check (`{ ok, service, version, auth }`) |
| `GET /api/pickle/inbox` | Pickle (mini app) | Requests not yet answered. With `?include=all`, answered ones too |
| `POST /api/pickle/reply` | Pickle (mini app) | Saves a reply with `{ id, text }` (`reply`·`status` keys also accepted) |
| `POST /api/ask` | External AI / bots | Submits a request with `{ text, title? }` and gets an `id` back (`202`) |
| `GET /api/status?id=` | External AI / bots | `{ status: pending\|answered, reply }` |
| `GET /api/ask/:id` | External AI / bots | Same lookup as above (path form) |
| `GET /api/messages` | External AI / bots | Recent list, `?status=all\|pending\|answered&limit=20` |
| `POST /mcp` | MCP clients | Streamable HTTP MCP (JSON-RPC 2.0) — Claude Code·Claude app·Codex CLI·ChatGPT app·Grok Bot |
| `GET /openapi.json` | ChatGPT·Grok Bot | OpenAPI 3.1 spec. `servers[0].url` is filled in with the URL that was requested |

The inbox response has the same shape that the mini app's `mini-app/app.py` reads.

```json
{
  "ok": true,
  "count": 1,
  "messages": [
    {
      "id": "m_7f3a91",
      "from": "app",
      "title": "Review build script",
      "text": "I fixed the signing script for releases/mac-arm64. Take a look before npm run dist.",
      "status": "pending",
      "at": "2026-12-06T09:41:00+09:00"
    }
  ]
}
```

## MCP tools

A single `POST /mcp` provides the three tools below.

| Tool | Arguments | What it does |
| --- | --- | --- |
| `ask_pickle` | `text`, `title?`, `wait_seconds?` | Sends Pickle a request and returns an `id` (optionally waits briefly) |
| `check_pickle_reply` | `id`, `wait_seconds?` | Checks the reply for that `id` |
| `list_pickle_messages` | `status?`, `limit?` | Recent requests and replies |

```bash
claude mcp add --transport http ai-connect https://<worker>/mcp \
  --header "Authorization: Bearer <token>"
```

## Storage layout

- One Durable Object `PickleQueue` (`src/queue.js`) is one queue, and each message is stored in its own slot (`m:<id>`).
  Storing the whole queue in one slot, as older versions did, can hit the slot size limit (8MB) and stall the queue. The old slot is migrated the first time the queue is opened.
- Up to 300 messages are kept; beyond that, the ones answered longest ago are cleaned up first (unanswered requests are never deleted).
  When 200 requests are waiting for a reply, new requests are rejected with `429`. Requests and replies are truncated at 8000 characters.
- Message: `id`, `from`, `title`, `text`, `status` (`pending`/`answered`), `at`, `reply`, `reply_at`.
- Your own deployment has only one binding, `QUEUES`, so it stays within the free plan limits.
- Code: `src/index.js` (routing) · `api.js` (inbox, requests, status) · `mcp.js` · `openapi.js` · `auth.js` (access) · `queue.js` (storage) · `shared.js`

## Deployment steps and the hosted server

This Worker implements the inbox spec the mini app expects (`/health`, `/api/pickle/inbox`, `/api/pickle/reply`)
exactly. So putting this Worker's URL into the mini app's **Your own server** field connects it right away, and it works
with the same screens and the same code as the **subscription** mode that uses the hosted server (`https://vica.torylabs.dev`).

The deployment steps are the same as in the Tory Labs relay server setup guide (`https://torylabs.dev/ko/relay`):
`npx wrangler login` → `npx wrangler deploy`, then enter the resulting URL **without a path** (do not append anything like `/ws`).

On top of that, this Worker also exposes `/mcp` and `/openapi.json`, so external AI apps can connect directly.

### Hosted (subscription) deployment — `wrangler.hosted.jsonc`

`vica.torylabs.dev` serves the Vica relay as a Custom Domain. The hosted config deploys the same code
as a separate Worker named `ai-connect-hosted`, which takes only the Pickle paths (`/health`·`/api/*`·`/mcp`·`/openapi.json`) through route rules.
A Worker attached by a route runs before the Custom Domain, so all other paths still go to Vica.

```bash
npx wrangler deploy --config wrangler.hosted.jsonc
npx wrangler secret put RELAY_TOKENS --config wrangler.hosted.jsonc   # optional: tokens for the owner's own use
```

- It binds the Vica subscription key store (`SUBSCRIPTIONS`) read-only. With this binding, requests without a token get `401`,
  and only **active Vica subscription keys (`vica_` + 32 characters)** or tokens listed in `RELAY_TOKENS` get in. That value is the Pickle mini app's "Subscription" token.
- Because many people share it, request logging (Workers Logs) is turned off. The queue name is the SHA-256 hash of the token.

## Local testing

```bash
cd worker
npm test                      # 25 unit tests: inbox, reply, MCP, OpenAPI, hosted access, storage (no dependencies)
python3 test/app_rules.py     # app.py rules: rejecting wrong tokens, URL cleanup, request classification, blocking test mode (flask, requests)
npx wrangler dev              # run the real Worker at http://localhost:8787
```

To also check round-trip compatibility with the mini app (`mini-app/app.py`):

```bash
python3 test/app_compat.py    # needs flask, requests. Runs the Worker locally and checks real sync/reply
```
