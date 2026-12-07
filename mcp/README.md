# Local MCP server (stdio)

A small server that connects Pickle to MCP clients that **run locally**, such as Claude Code · Claude Desktop · Codex CLI.
It has no external dependencies and uses only the built-in `fetch` of Node 18+.

```
Claude Code ──stdio──▶ mcp/index.js ──HTTP──▶ relay server (worker/) ──▶ Pickle
```

Apps that can connect to a remote `/mcp` directly (Claude Code, the Claude app, ChatGPT, etc.) can simply register
`https://<worker>/mcp` without this package. Use this package for **clients that only support local stdio**
or when you want to launch it with `npx`.

## Environment variables

| Name | Required | Description |
| --- | --- | --- |
| `PICKLE_RELAY_URL` | ✅ | Relay server URL. Example: `https://ai-connect-relay.my.workers.dev` |
| `PICKLE_RELAY_TOKEN` | | The `RELAY_TOKEN` value, if one is set on the server |
| `PICKLE_RELAY_TIMEOUT` | | Request timeout in ms (default 15000) |

## Tools

| Tool | Arguments | What it does |
| --- | --- | --- |
| `ask_pickle` | `text`, `title?`, `wait_seconds?` | Sends Pickle a request and returns an `id` |
| `check_pickle_reply` | `id`, `wait_seconds?` | Checks the reply for that `id` |
| `list_pickle_messages` | `status?`, `limit?` | Recent requests and replies |

Pickle replies asynchronously. `wait_seconds` waits at most 25 seconds.

## Register

### Claude Code

The remote HTTP route is simpler.

```bash
claude mcp add --transport http ai-connect https://<worker>/mcp \
  --header "Authorization: Bearer <token>"
```

To connect over local stdio:

```bash
claude mcp add ai-connect \
  --env PICKLE_RELAY_URL=https://<worker> \
  --env PICKLE_RELAY_TOKEN=<token> \
  -- node /absolute/path/ai-connect/mcp/index.js
```

Verify the connection with `claude mcp list`. If inspecting the entry, keep authorization headers out of output.

### Claude Desktop

`claude_desktop_config.json` (macOS: `~/Library/Application Support/Claude/`, Windows: `%APPDATA%\Claude\`):

```json
{
  "mcpServers": {
    "ai-connect": {
      "command": "node",
      "args": ["/absolute/path/ai-connect/mcp/index.js"],
      "env": {
        "PICKLE_RELAY_URL": "https://<worker>",
        "PICKLE_RELAY_TOKEN": "<token>"
      }
    }
  }
}
```

Fully quit the app and reopen it, and `ask_pickle` and the other tools appear in the tool list.
(On paid Claude plans, the remote option also works: under **Settings → Connectors → Add custom connector**, enter
`https://<worker>/mcp`. The token can be appended to the URL as `?token=...`.)

### Codex CLI

Use the [Codex plugin installation and relay setup](../README.md#codex-cli) to run the bundled stdio server. To register a local checkout manually, use the configuration below.

`~/.codex/config.toml`:

```toml
[mcp_servers.ai-connect]
command = "node"
args = ["/absolute/path/ai-connect/mcp/index.js"]
env = { PICKLE_RELAY_URL = "https://<worker>", PICKLE_RELAY_TOKEN = "<token>" }
```

```bash
codex mcp list
```

### Other stdio clients (Cursor, Windsurf, etc.)

Use `command: node`, `args: ["/absolute/path/ai-connect/mcp/index.js"]`, and the same env as above.

## Check by hand

```bash
PICKLE_RELAY_URL=https://<worker> node index.js
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"me","version":"0"}}}
{"jsonrpc":"2.0","id":2,"method":"tools/list"}
```

stdout is for JSON-RPC only. Logs go to stderr.

## Troubleshooting

- `No AI Connect relay is configured` — run the Codex setup or check `PICKLE_RELAY_URL` in your MCP client's environment.
- `Relay server responded 401` — the server has a token set, but `PICKLE_RELAY_TOKEN` is empty or different.
- `Relay server timed out` — the Worker is asleep or the URL is wrong. Open `https://<worker>/health` in a browser to check.

## Tests

```bash
cd mcp && node test/smoke.js
```
