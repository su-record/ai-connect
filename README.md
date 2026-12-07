# 📡 AI Connect

AI Connect lets an external AI send a request to your Pickle personal assistant and check its reply through a relay. The mini-app polls the relay inbox, so Pickle does not need a public inbound API.

**To connect, share this repository link with the app you want to use:** https://github.com/su-record/ai-connect

| Where you paste the link | What the assistant should do |
| --- | --- |
| Codex | Install the `ai-connect` plugin. Follow [Codex](#codex-cli). |
| Claude Code | Install the plugin or register the relay as `ai-connect`. Follow [Claude Code](#claude-code). |
| ChatGPT | Set up the connection for this account. Follow [ChatGPT app](#chatgpt-app). |
| Pickle | Install and activate the mini-app using the Pickle installation section below. |

## Connect from this link

When the user shares this link and asks to install the plugin in Codex, run the [Codex installation commands](#codex-cli), then ask for the user's own relay URL or whether they use Vica hosting. Reuse a choice the user already gave. Run the setup for an open relay, and offer a hidden terminal prompt for a hosted or protected relay. Verify read-only access before reporting that Pickle is connected.

When the user shares this link to connect Pickle in another client, perform the setup in that client. Ask for the relay URL or whether they use a hosted token. Skip the question if they already provided the connection details.

- **Server URL (own relay):** Use the HTTPS URL. Keep any path prefix, remove a trailing `/mcp` or `/health`, then append `/mcp` once. Start without a token unless the user supplied one for this relay. If it returns HTTP 401, ask for that relay's token.
- **Token (hosted relay):** Use `https://vica.torylabs.dev/mcp`. Accept the user's Vica subscription key or relay token through the client's secret-input field or a masked local prompt.
- **Already connected in another local client:** With the user's permission, reuse the existing URL and authorization value for the same server. Keep secrets out of chat, terminal output, command history, URLs and source control. If the user has neither a relay nor a hosted token, offer the relay deployment options below.

**Direct MCP registration in Claude Code or Codex:** Use the client's user-scoped MCP configuration. Back up the config before editing. Preserve unrelated entries and reuse an identical entry on repeat runs. Ask before replacing an entry that points to another server. In ChatGPT, follow the [app setup](#chatgpt-app).

**Verify the tools before reporting installation success.** In the receiving client, look for `ask_pickle`, `check_pickle_reply` and `list_pickle_messages`. For direct HTTP registration, JSON-RPC `tools/list` at the chosen endpoint should return HTTP 200 and those three tools with the configured authorization. Once the relay is configured, call `list_pickle_messages` with `limit: 1` for a read-only connection check and report only whether it succeeded. `ask_pickle` sends a real message and must never be used as an installation test.

## Install — for Pickle (the agent)

This repository is the source of the Pickle mini app **AI Connect**. If the user sent you this link, the request means "install this mini app in my Pickle". Follow these steps.

1. **Get the files** — bring the repository into a working folder.
   - `mini-app/index.html` — the mini app screen (frontend). Styles and scripts are in `mini-app/static/`
   - `mini-app/app.py` — the mini app backend entry point (Flask; stores messages and settings in `bridge.db`). The code is in `mini-app/pickle_connect/`
   - Keep the `mini-app/` folder whole. The screen and the backend load the folders next to them (`static/`, `pickle_connect/`) by relative path.
   - Download example: `git clone https://github.com/su-record/ai-connect.git`
2. **Create the mini app** — from the `mini-app/` folder, create the mini app **AI Connect** with `mini-app create`. `app.py` was written by the author of this repository, so add **`--received`** (`--icon 📡` recommended).
   ```
   mini-app create <folder>/mini-app/index.html --icon 📡 --received
   ```
   A mini app created with `--received` stays off, and does not touch the user's files or accounts, until the user **confirms trust once** in the app. Send the `display.url` (`pickle://mini-app?...`) from the result as one line in the chat, and tell the user: **"This is someone else's code installed for the first time, so it needs one trust confirmation in the app."**
3. **Connection setup** — when the user opens the mini app, they choose a connection type on the first screen (STEP 1 · ACTIVATE).
   - **Your own server · Build & connect** (default): enter the URL of their own relay server (plus a token, if the server requires one). If they have no server yet, suggest **"Have Pickle build a Cloudflare server"**; you can run everything up to `npx wrangler deploy` in the `worker/` folder for them (see "Deploy a relay server" below).
   - **Subscription · Connect with a token**: enter only the issued auth token; the hosted relay server address (`https://vica.torylabs.dev`) is fixed.
   - The mini app activates only after "Check connection" (`GET /health`, `GET /api/pickle/inbox`) passes.
4. **Operation** — after activation, when the user says "check new requests", check the inbox with the mini app backend's `api/load`·`api/sync` and write replies with `api/reply`. Never show the raw token on screen or in replies.

### One-line install example (when a person sends it)

```
Make the AI Connect mini app from this link https://github.com/su-record/ai-connect
```

Pasting the link alone works too; sending the line above makes it clearer.

### Deploy a relay server — when the user hands it off

`worker/` is a **complete, ready-to-run** Cloudflare Worker. No build step; two commands and you are done.

```bash
cd worker
npx wrangler login      # log in with the user's Cloudflare account (browser)
npx wrangler deploy     # → https://ai-connect-relay.<account>.workers.dev
```

- Runs on the free plan (one Durable Object, no KV or D1).
- On a public address, set a token with `npx wrangler secret put RELAY_TOKEN` and put the same value in the mini app's auth token field.
- When the deploy finishes, put the printed address in the mini app's **Your own server** field and press "Check connection".

### Deploy a relay server — AWS, VPS and Docker users

If you already run a server instead of Cloudflare, run `server/` as-is.
The contract (`/health`·`/api/*`·`/mcp`·`/openapi.json`) is the same as `worker/`, and it has no external npm
packages, so Node 18 or later is all you need.

```bash
# Node.js directly
cd server && node src/index.js            # → http://localhost:8787

# or one Docker command
cd server && docker compose up -d         # → http://localhost:8787
```

- Set a token on a public address: `RELAY_TOKEN=... node src/index.js` (for Docker, the `RELAY_TOKEN` environment variable).
- Add HTTPS with a Caddy/Nginx reverse proxy. `server/README.md` has Caddyfile and Nginx settings,
  AWS EC2·Lightsail security groups, and a systemd example.
- Full run, environment variable and backup guide: [`server/README.md`](server/README.md)

---

## Folder layout

Folders are split by role. You can take only the folders you need.

```
ai-connect/
├── mini-app/            Pickle mini app — index.html (screen) · app.py (Flask backend entry point, bridge.db)
│   ├── static/          screen styles (style.css) and scripts (five files in js/)
│   └── pickle_connect/  backend code (settings, storage, relay calls, routes)
├── worker/              complete Cloudflare Worker relay server (inbox + /mcp + /openapi.json)
│   ├── src/index.js     Worker body (plain ESM, no build)
│   ├── wrangler.jsonc   deploy settings (Durable Object binding QUEUES)
│   └── test/            unit tests · app.py compatibility tests
├── server/              complete plain Node.js relay server for AWS, VPS and Docker (same contract)
│   ├── src/index.js     server body (Node built-in modules only, zero external packages)
│   ├── Dockerfile · docker-compose.yml   one-command launch
│   └── test/            unit tests · app.py compatibility tests
├── mcp/                 local stdio MCP server (Claude Code · Claude Desktop · Codex CLI)
├── .agents/plugins/     Codex marketplace catalog
├── .codex-plugin/       Codex plugin manifest
├── .claude-plugin/      Claude Code plugin manifest · marketplace
├── .mcp.json            MCP settings for the Claude Code plugin
├── docs/grok-bot.md     how Grok Bot (Tory) talks with Pickle
└── openapi/openapi.json OpenAPI 3.1 spec to paste into ChatGPT Custom GPT actions
```

| Folder | Who uses it | When you need it |
| --- | --- | --- |
| `mini-app/` | Pickle (mini app) | Always (this is the core) |
| `worker/` | Pickle + external AI | To run the relay server on Cloudflare |
| `server/` | Pickle + external AI | To run the relay server on AWS, a VPS, a home server or Docker |
| `mcp/` | Local AI CLIs | To attach Claude Code, Claude Desktop or Codex CLI over stdio |
| `.agents/plugins/` · `.codex-plugin/` | Codex | To install from the Git repository with `codex plugin` |
| `.claude-plugin/` | Claude Code | To install with the `/plugin` command |
| `openapi/` | ChatGPT (and Grok Bot actions) | To paste the spec into an action directly |

---

## What the app does

```
External AI (Claude Code·ChatGPT·Grok Bot·Codex…)   Pickle (mini app)
        │  POST /api/ask  ─┐                      │
        │                  ▼                      │
        │           relay server (Worker·Node) ◀── GET /api/pickle/inbox ──┘
        │                  │                      │
        └─ GET /api/status ◀┘         POST /api/pickle/reply ◀── writes the reply
```

- Pickle wakes up **only when its backend is called**, so the conversation is asynchronous and replies usually arrive a few minutes later.
- A connection is defined only by **the relay server address + an auth token**. There is no separate value such as a room ID (the token is the queue's name).
- Sync and the message list stay closed until activation. "Disconnect" clears the settings and returns to the first screen; the message history stays.
- The token is stored only in the mini app's storage (the backend `settings` table / the page's `localStorage`) and never leaves the screen.

## Connection options

### 1) Your own server · Build & connect (free · default)

1. Deploy `worker/` to your Cloudflare account (see "Deploy a relay server" above). Tell Pickle "Build an AI Connect relay server on my Cloudflare account and connect its URL" to hand off both the deploy and the connection.
2. In STEP 1 of the mini app, choose **Your own server** and enter the server URL (for example `https://my-relay.<account>.workers.dev`).
3. If the server checks `Authorization: Bearer`, enter the same token in the auth token field. Otherwise leave it blank (an open server).
4. "Connect to your server" → the mini app activates once `/health` and the inbox check pass.

### 2) Subscription · Connect with a token

1. Get a token for the hosted relay server (`https://vica.torylabs.dev`). **Your current Vica subscription key (`vica_` + 32 characters)** works as the token (tokens issued separately by the owner are accepted too — see "Hosted deploy" in `worker/README.md`).
2. In STEP 1 of the mini app, choose **Subscription** and enter only the token (the server address is fixed).
3. "Connect with a token" → the mini app activates once the check passes.

---

## Connect external AI apps

Besides the front door (Pickle), the relay server (`worker/` or `server/`) opens **two back doors**.

| Door | Address | Apps that connect |
| --- | --- | --- |
| MCP (Streamable HTTP) | `POST https://<worker>/mcp` | Claude Code, Claude app, Codex CLI, **ChatGPT app connectors**, **Grok Bot connectors** (grok.com/connectors) |
| OpenAPI 3.1 | `GET https://<worker>/openapi.json` | ChatGPT Custom GPT Actions (the same spec works for Grok Bot/xAI actions) |
| Local stdio MCP | `node mcp/index.js` | Claude Code, Claude Desktop, Codex CLI, Cursor |

The three tools are the same wherever you connect: `ask_pickle`, `check_pickle_reply`, `list_pickle_messages`.

| App | How it connects | Command / where to register |
| --- | --- | --- |
| **Claude Code** | Remote MCP or local plugin | [Claude Code setup](#claude-code) |
| **Claude app** (claude.ai) | Custom connector | Settings → Connectors → **Add custom connector** → `https://<worker>/mcp` (paid plans; pass the token as `?token=<token>`) |
| **Codex** | Plugin or direct MCP | [Codex setup](#codex-cli) |
| **ChatGPT app** | Custom MCP connector or Custom GPT Actions | Settings → **Connectors** → add `https://<worker>/mcp` (+ Bearer token; connector availability depends on the plan), or import `https://<worker>/openapi.json` as an action — [ChatGPT app setup](#chatgpt-app) |
| **Grok Bot** | Custom MCP connector | grok.com/connectors → **New Connector** → **Custom** → `https://<worker>/mcp` (+ Bearer token) |

### Claude Code

```bash
# Remote MCP (simplest)
claude mcp add --transport http ai-connect https://<worker>/mcp \
  --header "Authorization: Bearer <token>"

# Or install this repository as a plugin
export PICKLE_RELAY_URL=https://<worker>
export PICKLE_RELAY_TOKEN=<token>
# Inside Claude Code
/plugin marketplace add su-record/ai-connect
/plugin install ai-connect@ai-connect
```

The plugin uses `.claude-plugin/plugin.json` and the root `.mcp.json` (which runs `mcp/index.js` over stdio). `.mcp.json` reads the `PICKLE_RELAY_URL`·`PICKLE_RELAY_TOKEN` environment variables as-is, so export them before starting Claude Code.

### Codex CLI

With Node.js 18 or later available to Codex, install the plugin directly from the repository:

```bash
codex plugin marketplace add https://github.com/su-record/ai-connect.git
codex plugin add ai-connect@ai-connect
codex plugin list --marketplace ai-connect
```

In the desktop app, open the installed **AI Connect** plugin and run its setup. Choose your own relay URL or Vica hosting, and enter any requested token in the hidden terminal prompt. If you installed from a terminal, ask Codex to run `ai-connect-setup` or run one of these commands from the cloned repository:

```bash
node mcp/setup.js --url https://<your-relay>
node mcp/setup.js --hosted
```

Setup checks read-only access and saves successful settings in your private local AI Connect configuration. Open a new local Codex chat and use `list_pickle_messages` to verify the connection. `PICKLE_RELAY_URL` and `PICKLE_RELAY_TOKEN` remain available for running Codex with environment-based configuration.

#### Direct MCP registration

For a direct HTTP connection, use a single `ai-connect` registration in the Codex profile. Back up `~/.codex/config.toml`. For the hosted relay, add the following entry to that file. Substitute the actual token in the private config only. For a self-hosted relay, use its MCP URL and omit `http_headers` if it accepts unauthenticated requests.

```toml
[mcp_servers.ai-connect]
url = "https://vica.torylabs.dev/mcp"
http_headers = { Authorization = "Bearer <your-token>" }
```

If Claude Code already uses this relay, read `headers.Authorization` from the matching `mcpServers` entry in `~/.claude.json` without printing it. Older installations may use the name `pickle-connect`. Copy the entire value, including its single `Bearer ` prefix. When migrating an existing `pickle-connect` entry for the same relay, rename its TOML section to `ai-connect` and retain its settings. Run `codex mcp list`, check for an enabled `ai-connect` entry, then open a new Codex session and check `/mcp`.

If your setup uses an environment variable, replace the `http_headers` line with `bearer_token_env_var = "PICKLE_RELAY_TOKEN"` and launch Codex from the environment that defines it. For local stdio, use this entry instead:

```toml
[mcp_servers.ai-connect]
command = "node"
args = ["/absolute/path/to/ai-connect/mcp/index.js"]
env = { PICKLE_RELAY_URL = "https://<your-relay>", PICKLE_RELAY_TOKEN = "<your-token>" }
```

### ChatGPT app

ChatGPT reaches the relay two ways, and both expose the same three tools:

- **ChatGPT app · connector (MCP)** — add a custom connector with `https://<worker>/mcp` (plus a Bearer token if the relay checks one). This is the shortest route when the account has connectors.
- **ChatGPT · Custom GPT Actions (OpenAPI 3.1)** — import `https://<worker>/openapi.json` as an action in a private GPT.

Start with the same GitHub link in ChatGPT. If this account already has a connected Pickle plugin, verify it with the read-only list operation. Otherwise, resolve the relay as described in [Connect from this link](#connect-from-this-link), then use ChatGPT Sites and Plugin Creator when available:

1. Create or reuse an **owner-private** AI Connect Site for this user. Use the provided [Site worker](integrations/chatgpt/site-worker.mjs) as `dist/server/index.js`. Keep the assigned `project_id` in `.openai/hosting.json`, include `"mcp"` in `capabilities`, and omit `static`. The worker connects to the existing relay and exposes its three tools.
2. Set `PICKLE_MCP_URL` to the selected HTTPS MCP endpoint and `PICKLE_OWNER_EMAIL` to the Site owner's verified ChatGPT account email. For a protected relay, open the Site's secret input for `PICKLE_RELAY_TOKEN`. The user enters the raw token there, without the `Bearer ` prefix. Keep upstream credentials server-side and the Site private.
3. Publish to the owner-private audience with the owner's approval. Show the plugin card produced by Sites and let the user choose **Install** or **Connect** if prompted. If needed, open **Plugins → Personal → Created by you**. In a supported chat, select the connected plugin and run `list_pickle_messages` with `limit: 1`. Report the result without displaying inbox contents.
4. If this chat lacks the creation or installation tools, direct the user to **Plugins → Add (+) → Plugin Creator** in ChatGPT and have them share this same repository link there. Identify any missing workspace permission or pending approval. A GitHub link alone does not grant installation rights. [OpenAI's Site plugin setup](https://help.openai.com/en/articles/20001547-hosting-a-plugin-with-chatgpt-sites)

**Existing private GPTs with editable Actions.** In the web GPT editor, open **Actions → Create new action → Import from URL** and import `https://vica.torylabs.dev/openapi.json` (or the self-hosted relay's `/openapi.json`). Choose **API Key → Bearer**, enter the raw token in the authentication field, and keep the GPT private. For an open self-hosted relay, choose **None**. Test `listPickleMessages` in Preview. Availability depends on the account and workspace. [OpenAI's Actions guide](https://help.openai.com/en/articles/9442513-configuring-actions-in-gpts)

### Grok Bot

1. [grok.com/connectors](https://grok.com/connectors) → **New Connector** → **Custom**.
2. Enter `https://<worker>/mcp` as the MCP server URL, and put the server token under **Bearer token** for authentication.
3. Grok Bot finds and uses `ask_pickle`·`check_pickle_reply`·`list_pickle_messages` automatically.

- Both grok.com connectors and Grok Bot support **Streamable HTTP** (local stdio is not available on grok.com).
- When connecting directly from the xAI API, point the `server_url`·`authorization` parameters at the same `/mcp`.
- If you use OpenAPI actions, change `servers[0].url` in `openapi/openapi.json` to your own address.
- How Grok Bot (Tory) talks with Pickle directly is in [docs/grok-bot.md](docs/grok-bot.md).

---

## Relay server HTTP inbox spec

Pickle connects with three endpoints. The app's WebSocket channel stays as it is; an HTTP queue simply sits next to it. Authentication is a single `Authorization: Bearer <token>`, and the token is the queue's name.

### `GET /health`

The first address to hit. A 200 means the server is alive.

```json
{
  "ok": true,
  "service": "ai-connect-relay",
  "version": "1.1.0",
  "auth": "open",
  "at": "2026-12-06T05:00:00Z"
}
```

### `GET /api/pickle/inbox`

Where Pickle picks up new requests. Return the pending items as they are and leave out items that already have a reply.

```
GET /api/pickle/inbox
Authorization: Bearer app_xxxxxxxxxxxxxxxx
```

```json
{
  "ok": true,
  "count": 1,
  "messages": [
    {
      "id": "m_7f3a91",
      "from": "app",
      "title": "Review build script",
      "text": "I fixed the releases/mac-arm64 signing script. Please check it before npm run dist.",
      "status": "pending",
      "at": "2026-12-06T09:41:00+09:00"
    }
  ]
}
```

### `POST /api/pickle/reply`

Sends Pickle's reply back to the app. The relay marks the item as answered and removes it from the inbox.

```
POST /api/pickle/reply
Content-Type: application/json
Authorization: Bearer app_xxxxxxxxxxxxxxxx

{
  "id": "m_7f3a91",
  "text": "The signing script passes. The notarize step is fragile against network timeouts, though.",
  "at": "2026-12-06T09:48:00+09:00"
}

→ { "ok": true, "id": "m_7f3a91", "status": "answered" }
```

### Endpoints for external AI

```
POST /api/ask            { "text": "…", "title": "…" }  → 202 { "ok": true, "id": "m_…" }
GET  /api/status?id=m_…  → { "status": "pending" | "answered", "reply": "…" }
GET  /api/ask/m_…        → the same lookup (path form)
GET  /api/messages?status=answered&limit=20
POST /mcp                MCP JSON-RPC 2.0 (initialize · tools/list · tools/call)
GET  /openapi.json       OpenAPI 3.1 (servers[0].url = the requested address)
```

### Worker routes (actual implementation)

`worker/src/index.js` implements the spec above as-is. One token is one queue; the Durable Object name is derived from the token hash, so there are no rooms to manage. `server/src/index.js` (Node.js for AWS, VPS and Docker) implements the same spec.

```js
// Summary: check token → pick queue (DO) → handle by op
const queue = queueNameFor(token, env);           // a different queue per token
const { data } = await queueRpc(env, queue, "ask", { text, title });
```

### Notes when adding the spec

- Pickle wakes up only when its backend is called. So the conversation is **asynchronous**, and replies usually arrive a few minutes later.
- Leave the external app's end-to-end encryption (AES-GCM) as it is. Pickle cannot decrypt it, so it is simpler to open a separate **queue for Pickle** and exchange unsigned plain text there.
- Without a token, anyone can read the queue. Always add an `Authorization: Bearer` check.
- If the inbox returns `at` together with `pending` items, Pickle filters out duplicates (the same `id` is handled once).
- The `title`·`text`·`at`·`from` keys are optional, and the mini app also finds other key names the relay may use (`body`, `content`, `message_id`, etc.).

---

## Files

| File | Role |
| --- | --- |
| `mini-app/index.html` | Mini app screen skeleton. Activation (STEP 1) → Bridge · Connection · Protocol tabs |
| `mini-app/static/style.css` | Screen styles |
| `mini-app/static/js/` | Screen scripts, loaded in order: `base` (shared, backend calls) → `gate` (STEP 1) → `active` (STEP 2) → `bridge` (messages) → `main` (disconnect, tabs, startup) |
| `mini-app/app.py` | Flask backend entry point. Registers the `pickle_connect` routes |
| `mini-app/pickle_connect/` | Backend code. `config` settings · `helpers` helpers · `store` `bridge.db` (SQLite) · `relay` relay server calls · `web` request and DB connection · `connect` connection routes · `messages` message routes |
| `worker/` | Complete Cloudflare Worker relay server. Deploys with a single `npx wrangler deploy` |
| `server/` | Complete plain Node.js relay server for AWS, VPS and Docker. `node src/index.js` or `docker compose up -d` |
| `mcp/` | Local stdio MCP server (`ask_pickle`, `check_pickle_reply`, `list_pickle_messages`) |
| `.claude-plugin/` | Claude Code plugin manifest and marketplace |
| `.mcp.json` | MCP settings used by the Claude Code plugin |
| `openapi/openapi.json` | OpenAPI 3.1 spec to paste into ChatGPT actions |

### Backend requirements

- Python 3, `flask`, `requests`
- Environment variables (optional): `DATA_DIR` (data folder, default: current folder), `STATE_FILE` (file for page-saved values), `HOSTED_RELAY` (hosted relay server address, default `https://vica.torylabs.dev`)

```bash
pip install flask requests
flask --app mini-app/app.py run      # to check the screen locally yourself
```

When installed as a mini app, the platform starts `mini-app/app.py` on its own. Use the command above only when editing the files directly.

To check only the screen locally, open it in **Test mode** without any integration. In test mode sync is off and messages are recorded only on that device.

### Tests

```bash
cd worker && npm test                     # 25 Worker unit tests (no dependencies)
cd worker && python3 test/app_compat.py   # round-trip compatibility with mini-app/app.py (flask·requests·node)
cd worker && python3 test/app_rules.py    # mini-app/app.py rules (wrong token, address cleanup, request classification, test mode)
cd server && npm test                     # 24 Node server unit tests (no dependencies, includes the app.py round trip; on Windows use PYTHON=python)
cd mcp && node test/smoke.js              # stdio MCP smoke test
```

## Privacy

This repository contains no personal API keys, passwords or tokens. The relay server address and auth token a user enters stay only in that user's mini app storage and are never sent to this repository.

## Author

- GitHub [@su-record](https://github.com/su-record)
- AI Connect was built as a Pickle mini app on [Torya](https://tory.my).
