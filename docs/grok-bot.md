# Talking to Pickle from Grok Bot (Tory)

Grok Bot adds remote MCP servers by URL and uses them as connectors. The AI Connect Worker's `POST /mcp`
works as that connector as-is. There is no need to build a new server or write any code.

```
Grok Bot (Tory)  ──ask_pickle──▶  Worker /mcp  ──▶  Pickle (polls GET /api/pickle/inbox)
        ▲                                                  │
        └──── check_pickle_reply ◀── reply saved ◀── POST /api/pickle/reply
```

## When Grok Bot receives this repo (connection steps)

A Grok Bot that receives a link to this repo completes the connection with the user in the order below.

1. **Ask which relay server to use.** Ask one question at a time, with options.
   - A relay server is already running → get its HTTPS URL.
   - Deploy a new one on Cloudflare → `worker/` (`worker/README.md`, `npx wrangler deploy`)
   - Deploy on AWS, a VPS, a home server or Docker → `server/` (`server/README.md`, `docker compose up -d`)
   - Just try it on this computer → run `server/` locally (connectors only attach to public HTTPS URLs, so test through the Shell only).
   If a new deployment is needed, it requires the user's account. Proceed only if the user does it, or after they tell you to.
2. **Check the URL.** See whether `GET <url>/health` returns `{"ok":true,...}`, and read the `auth` value.
   - `"auth":"open"` means it connects without a token.
   - `"auth":"token"` means go to step 3.
3. **Get the token.** Ask the user for the `RELAY_TOKEN` value through a secret input field, not the chat,
   and keep it in the `PICKLE_RELAY_TOKEN` environment variable. Never leave the value in output, docs or chat.
   This value must match the one entered in the auth token field of the Pickle mini app.
4. **Add the connector.** The URL is `<url>/mcp` and the auth header is `Authorization: Bearer <token>` (see the table below).
   Once connected, check that `ask_pickle`, `check_pickle_reply` and `list_pickle_messages` appear in the tool list.
5. **Send a test message.** Send a short greeting with `ask_pickle`. If a reply comes back, pass it on as is; if not,
   tell the user it is `pending` and give the `id`. Until a reply arrives, say only that the connection is done, not that Pickle has replied.

`worker/` and `server/` share the same `/health`·`/api/*`·`/mcp`·`/openapi.json` contract, so wherever
`<worker>` appears below, use the HTTPS URL of whichever server you run.

## Connector settings

| Field | Value |
| --- | --- |
| URL | `https://<worker>/mcp` |
| Transport | Streamable HTTP (POST, JSON-RPC 2.0) |
| Auth header | `Authorization: Bearer <RELAY_TOKEN value>` |

- In personal mode with no token set, it connects without an auth header.
- If the input field does not allow headers, `https://<worker>/mcp?token=<RELAY_TOKEN value>` is also accepted.
  Queries can end up in logs, so prefer the header.
- The token is the queue name. Put the **same value** in the Pickle mini app's auth token field so both see the same queue.

## How to talk to Pickle

There are three tools.

| Tool | When |
| --- | --- |
| `ask_pickle` | Talk to Pickle. `text` (required), `title`, `wait_seconds` (0–25) |
| `check_pickle_reply` | Check the reply to a sent message's `id`. You can wait with `wait_seconds` |
| `list_pickle_messages` | See recent messages and replies |

1. Send with `ask_pickle` and `wait_seconds: 25`. If Pickle replies in the meantime, the reply comes back right away.
2. If there is no reply, you get `pending` and an `id`. Pickle only wakes up when the mini app is called, so it usually takes a few minutes.
   Check that `id` later with `check_pickle_reply`.
3. While there is no reply, do not talk as if Pickle has replied. Say truthfully that there is "no reply yet".

There are no conversation threads. Each message stands alone, so when following up, include the earlier context in `text`.

## Over HTTP without MCP (Shell · curl)

```bash
# Send → id
curl -s -X POST https://<worker>/api/ask \
  -H "Authorization: Bearer $PICKLE_RELAY_TOKEN" -H 'Content-Type: application/json' \
  -d '{"text":"Hi Pickle, tell me my schedule for today","title":"Tory","from":"tory"}'

# Check the reply
curl -s "https://<worker>/api/status?id=<id>" -H "Authorization: Bearer $PICKLE_RELAY_TOKEN"
```

## Verify

Keep the token in the `PICKLE_RELAY_TOKEN` environment variable and do not print it.

```bash
curl -s -X POST https://<worker>/mcp \
  -H "Authorization: Bearer $PICKLE_RELAY_TOKEN" \
  -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
# → ask_pickle, check_pickle_reply, list_pickle_messages
```

Locally, you can send the same request to the URL started by `cd worker && npx wrangler dev` (`http://127.0.0.1:8787`).
The local URL is reachable only when Grok Bot works in this PC's Shell; to attach it as a connector, a public HTTPS URL is needed.
