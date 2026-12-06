# 로컬 MCP 서버 (stdio)

Claude Code · Claude Desktop · Codex CLI 처럼 **로컬에서 도는** MCP 클라이언트에 피클을 붙이는
작은 서버입니다. 외부 의존성이 없고 Node 18+ 의 내장 `fetch` 만 씁니다.

```
Claude Code ──stdio──▶ mcp/index.js ──HTTP──▶ 중계 서버(worker/) ──▶ 피클
```

원격 `/mcp` 를 바로 붙일 수 있는 앱(Claude Code·Claude 앱·ChatGPT 등)은 이 패키지 없이
`https://<worker>/mcp` 만 등록해도 됩니다. 이 패키지는 **로컬 stdio 만 지원하는 클라이언트**나
`npx` 로 띄우고 싶을 때 씁니다.

## 환경변수

| 이름 | 필수 | 설명 |
| --- | --- | --- |
| `PICKLE_RELAY_URL` | ✅ | 중계 서버 주소. 예: `https://pickle-connect-relay.my.workers.dev` |
| `PICKLE_RELAY_TOKEN` | | 서버에 `RELAY_TOKEN` 을 걸었을 때 그 값 |
| `PICKLE_RELAY_TIMEOUT` | | 요청 타임아웃 ms (기본 15000) |

## 도구

| 도구 | 인자 | 하는 일 |
| --- | --- | --- |
| `ask_pickle` | `text`, `title?`, `wait_seconds?` | 피클에게 요청을 넣고 `id` 반환 |
| `check_pickle_reply` | `id`, `wait_seconds?` | 그 `id` 의 답장 확인 |
| `list_pickle_messages` | `status?`, `limit?` | 최근 요청·답장 목록 |

피클은 비동기로 답합니다. `wait_seconds` 는 최대 25초까지만 기다립니다.

## 등록

### Claude Code

원격 HTTP 쪽이 더 간단합니다.

```bash
claude mcp add --transport http ai-connect https://<worker>/mcp \
  --header "Authorization: Bearer <token>"
```

로컬 stdio 로 붙이려면:

```bash
claude mcp add ai-connect \
  --env PICKLE_RELAY_URL=https://<worker> \
  --env PICKLE_RELAY_TOKEN=<token> \
  -- node /절대경로/ai-connect/mcp/index.js
```

Verify the connection with `claude mcp list`. If inspecting the entry, keep authorization headers out of output.

### Claude Desktop

`claude_desktop_config.json` (macOS: `~/Library/Application Support/Claude/`, Windows: `%APPDATA%\Claude\`):

```json
{
  "mcpServers": {
    "ai-connect": {
      "command": "node",
      "args": ["/절대경로/ai-connect/mcp/index.js"],
      "env": {
        "PICKLE_RELAY_URL": "https://<worker>",
        "PICKLE_RELAY_TOKEN": "<token>"
      }
    }
  }
}
```

앱을 완전히 종료했다가 다시 열면 도구 목록에 `ask_pickle` 등이 뜹니다.
(Claude 유료 플랜은 **Settings → Connectors → Add custom connector** 에 `https://<worker>/mcp` 를
넣는 원격 방식도 됩니다. 토큰은 URL 에 `?token=...` 로 붙일 수 있습니다.)

### Codex CLI

`~/.codex/config.toml`:

```toml
[mcp_servers.ai-connect]
command = "node"
args = ["/절대경로/ai-connect/mcp/index.js"]
env = { PICKLE_RELAY_URL = "https://<worker>", PICKLE_RELAY_TOKEN = "<token>" }
```

```bash
codex mcp list
```

### 그 밖의 stdio 클라이언트 (Cursor·Windsurf 등)

`command: node`, `args: ["/절대경로/ai-connect/mcp/index.js"]`, 위 env 를 그대로 넣으면 됩니다.

## 손으로 확인

```bash
PICKLE_RELAY_URL=https://<worker> node index.js
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"me","version":"0"}}}
{"jsonrpc":"2.0","id":2,"method":"tools/list"}
```

stdout 은 JSON-RPC 전용입니다. 로그는 stderr 로 나갑니다.

## 문제가 생기면

- `PICKLE_RELAY_URL 이 없습니다` — MCP 클라이언트 설정의 `env` 에 주소가 들어갔는지 확인.
- `중계 서버 응답 401` — 서버에 토큰이 걸려 있는데 `PICKLE_RELAY_TOKEN` 이 비었거나 다름.
- `중계 서버 응답 시간 초과` — Worker 가 잠들어 있거나 주소가 틀림. 브라우저로 `https://<worker>/health` 확인.

## 테스트

```bash
cd mcp && node test/smoke.js
```
