# 📡 AI Connect

AI Connect lets an external AI send a request to your Pickle personal assistant and check its reply through a relay. The mini-app polls the relay inbox, so Pickle does not need a public inbound API.

**To connect, share this repository link with the app you want to use:** https://github.com/su-record/ai-connect

| Where you paste the link | What the assistant should do |
| --- | --- |
| Claude Code or Codex | Register the relay as `ai-connect` in that client. Follow [Connect from this link](#connect-from-this-link). |
| ChatGPT | Set up the connection for this account. Follow [ChatGPT app](#chatgpt-app). |
| Pickle | Install and activate the mini-app using the Pickle installation section below. |

## Connect from this link

When the user shares this link to connect Pickle, perform the setup in the receiving client. Ask in the user's language: **“Do you have your own relay URL, or a token for the hosted relay?”** Skip the question if the answer is already available.

- **Hosted token:** Use `https://vica.torylabs.dev/mcp`. Accept the user's Vica subscription key or relay token through the client's secret-input field or a masked local prompt.
- **Own relay:** Ask for its HTTPS URL. Keep any path prefix, remove a trailing `/mcp` or `/health`, then append `/mcp` once. Start without a token unless the user supplied one for this relay. If it returns HTTP 401, ask for that relay's token.
- **Already connected in another local client:** With the user's permission, reuse the existing URL and authorization value for the same server. Keep secrets out of chat, terminal output, command history, URLs and source control. If the user has neither a relay nor a hosted token, offer the relay deployment options below.

**Claude Code and Codex:** Use the client's user-scoped MCP configuration. Back up the config before editing. Preserve unrelated entries and reuse an identical entry on repeat runs. Ask before replacing an entry that points to another server. Use [Claude Code](#claude-code) or [Codex CLI](#codex-cli) below. In ChatGPT, follow the [app setup](#chatgpt-app) instead.

**Verify before reporting success.** Send JSON-RPC `tools/list` to the chosen endpoint with the configured authorization. Expect HTTP 200 and the three names `ask_pickle`, `check_pickle_reply` and `list_pickle_messages`. Confirm that the receiving client lists the connection. A read-only end-to-end check can call `list_pickle_messages` with `limit: 1` and report only whether it succeeded. `ask_pickle` sends a real message and must never be used as an installation test.

## 설치 — 피클(에이전트)이 읽는 곳

이 레포는 피클 미니앱 **AI 커넥트**의 소스입니다. 사용자가 이 링크를 보냈다면, 그 요청은 "이 미니앱을 내 피클에 설치해 달라"는 뜻입니다. 아래 순서로 진행하세요.

1. **파일 받기** — 레포를 작업 폴더로 가져옵니다.
   - `mini-app/index.html` — 미니앱 화면(프론트엔드). 스타일·스크립트는 `mini-app/static/` 에 있다
   - `mini-app/app.py` — 미니앱 백엔드 시작점(Flask, `bridge.db`에 메시지·설정 저장). 코드는 `mini-app/pickle_connect/` 에 있다
   - `mini-app/` 폴더는 통째로 둡니다. 화면과 백엔드가 옆 폴더(`static/`, `pickle_connect/`)를 상대 경로로 불러옵니다.
   - 내려받기 예: `git clone https://github.com/su-record/ai-connect.git`
2. **미니앱 생성** — `mini-app/` 폴더에서 `mini-app create` 로 미니앱 **AI 커넥트**를 만듭니다. `app.py`는 이 레포를 만든 사람이 쓴 코드이므로 **`--received`** 를 붙입니다(`--icon 📡` 권장).
   ```
   mini-app create <폴더>/mini-app/index.html --icon 📡 --received
   ```
   `--received` 로 만든 미니앱은 사용자가 앱에서 **신뢰 확인을 한 번** 하기 전까지 꺼져 있고, 사용자의 파일·계정에 접근하지 않습니다. 생성 결과의 `display.url`(`pickle://mini-app?...`)을 채팅에 한 줄로 보내고, **"처음 설치한 다른 사람 코드라 앱에서 신뢰 확인 1회가 필요하다"** 고 함께 안내하세요.
3. **연결 설정** — 사용자가 미니앱을 열면 첫 화면(STEP 1 · ACTIVATE)에서 연결 방식을 고릅니다.
   - **개인 서버 · 구축하고 연결하기**(기본): 자기 중계 서버의 URL(+서버에 토큰을 걸었다면 토큰)을 넣습니다. 서버가 아직 없으면 사용자에게 **"피클에게 Cloudflare 서버 구축 맡기기"** 를 권하고, `worker/` 폴더로 `npx wrangler deploy` 까지 대신 해 줄 수 있습니다(아래 「중계 서버 배포」).
   - **월 구독 · 토큰으로 연결하기**: 호스팅 중계 서버(`https://vica.torylabs.dev`) 주소에 발급받은 인증 토큰만 넣습니다.
   - 「연결 확인」(`GET /health`, `GET /api/pickle/inbox`)이 통과해야 활성화됩니다.
4. **운영** — 활성화 뒤 사용자가 "새 요청 확인해 줘"라고 하면, 미니앱 백엔드의 `api/load`·`api/sync`로 인박스를 확인하고 `api/reply`로 답장을 씁니다. 토큰 원문은 화면·응답에 노출하지 않습니다.

### 설치 한 줄 예시 (사람이 직접 보낼 때)

```
이 링크로 AI 커넥트 미니앱 만들어 줘 https://github.com/su-record/ai-connect
```

링크만 붙여넣어도 되고, 위 한 줄을 같이 보내면 더 분명합니다.

### 중계 서버 배포 — 사용자가 맡길 때

`worker/` 는 Cloudflare Worker **완제품**입니다. 빌드 없이 두 줄이면 끝입니다.

```bash
cd worker
npx wrangler login      # 사용자 Cloudflare 계정으로 로그인(브라우저)
npx wrangler deploy     # → https://pickle-connect-relay.<account>.workers.dev
```

- 무료 플랜에서 동작합니다(Durable Object 1개, KV·D1 없음).
- 공개 주소에 올릴 때는 `npx wrangler secret put RELAY_TOKEN` 으로 토큰을 걸고, 같은 값을 미니앱 인증 토큰 칸에 넣습니다.
- 배포가 끝나면 나온 주소를 미니앱 **개인 서버** 칸에 넣고 「연결 확인」까지 눌러 주세요.

### 중계 서버 배포 — AWS·VPS·Docker 사용자

Cloudflare 대신 이미 쓰는 서버가 있다면 `server/` 를 그대로 돌리면 됩니다.
계약(`/health`·`/api/*`·`/mcp`·`/openapi.json`)은 `worker/` 와 같고, 외부 npm
패키지가 없어 Node 18 이상만 있으면 됩니다.

```bash
# Node.js 직접
cd server && node src/index.js            # → http://localhost:8787

# 또는 Docker 한 줄
cd server && docker compose up -d         # → http://localhost:8787
```

- 공개 주소에는 토큰을 거세요: `RELAY_TOKEN=... node src/index.js` (Docker 는 `RELAY_TOKEN` 환경변수).
- HTTPS 는 Caddy/Nginx 리버스 프록시로 붙입니다. `server/README.md` 에 Caddyfile·Nginx 설정,
  AWS EC2·Lightsail 보안 그룹, systemd 예시까지 있습니다.
- 자세한 실행·환경변수·백업 안내: [`server/README.md`](server/README.md)

---

## 폴더 구조

역할별로 폴더가 나뉘어 있습니다. 필요한 폴더만 가져다 써도 됩니다.

```
ai-connect/
├── mini-app/            피클 미니앱 — index.html(화면) · app.py(Flask 백엔드 시작점, bridge.db)
│   ├── static/          화면 스타일(style.css)과 스크립트(js/ 다섯 개)
│   └── pickle_connect/  백엔드 코드 (설정·저장소·중계 호출·경로)
├── worker/              Cloudflare Worker 중계 서버 완제품 (인박스 + /mcp + /openapi.json)
│   ├── src/index.js     Worker 본체 (순수 ESM, 빌드 없음)
│   ├── wrangler.jsonc   배포 설정 (Durable Object 바인딩 QUEUES)
│   └── test/            단위 테스트 · app.py 호환성 테스트
├── server/              AWS·VPS·Docker용 일반 Node.js 중계 서버 완제품 (같은 계약)
│   ├── src/index.js     서버 본체 (Node 내장 모듈만, 외부 패키지 0개)
│   ├── Dockerfile · docker-compose.yml   한 줄 실행
│   └── test/            단위 테스트 · app.py 호환성 테스트
├── mcp/                 로컬 stdio MCP 서버 (Claude Code·Claude Desktop·Codex CLI)
├── .claude-plugin/      Claude Code 플러그인 매니페스트 · 마켓플레이스
├── .mcp.json            Claude Code 플러그인용 MCP 설정
├── docs/grok-bot.md     Grok Bot(Tory)이 피클과 대화하는 연결 안내
└── openapi/openapi.json ChatGPT Custom GPT 액션에 붙여 넣는 OpenAPI 3.1 스펙
```

| 폴더 | 누가 쓰나 | 언제 필요 |
| --- | --- | --- |
| `mini-app/` | 피클(미니앱) | 항상 (이게 본체) |
| `worker/` | 피클 + 외부 AI | Cloudflare 에 중계 서버를 올릴 때 |
| `server/` | 피클 + 외부 AI | AWS·VPS·홈서버·Docker 에 중계 서버를 올릴 때 |
| `mcp/` | 로컬 AI CLI | Claude Code·Claude Desktop·Codex CLI 에 stdio 로 붙일 때 |
| `.claude-plugin/` | Claude Code | `/plugin` 명령으로 설치할 때 |
| `openapi/` | ChatGPT (·Grok 액션) | 액션에 스펙을 직접 붙여 넣을 때 |

---

## 무엇을 하는 앱인가

```
외부 AI (Claude Code·ChatGPT·Grok·Codex…)      피클 (미니앱)
        │  POST /api/ask  ─┐                      │
        │                  ▼                      │
        │           중계 서버 (Worker·Node)  ◀── GET /api/pickle/inbox ──┘
        │                  │                      │
        └─ GET /api/status ◀┘         POST /api/pickle/reply ◀── 답장 작성
```

- 피클은 **백엔드가 불릴 때만** 깨어나므로 대화는 비동기이고, 응답은 보통 몇 분 늦습니다.
- 연결의 기준은 **중계 서버 주소 + 인증 토큰** 하나뿐입니다. 룸 ID 같은 별도 값은 쓰지 않습니다(토큰이 곧 큐의 이름).
- 활성화 전에는 동기화·메시지 목록이 열리지 않고, 「연결 끊기」로 설정을 지우면 처음 화면으로 돌아갑니다. 메시지 기록은 남습니다.
- 토큰은 미니앱 저장소(백엔드 `settings` 테이블 / 페이지 `localStorage`)에만 저장되고 화면 밖으로 나가지 않습니다.

## 연결 방법 요약

### 1) 개인 서버 구축하고 연결하기 (무료 · 기본)

1. `worker/` 를 내 Cloudflare 계정에 배포합니다(위 「중계 서버 배포」). 피클에게 "내 Cloudflare 계정으로 AI 커넥트용 중계 서버 만들어서 URL 연결해 줘"라고 하면 배포와 연결까지 맡깁니다.
2. 미니앱 STEP 1에서 **개인 서버**를 고르고 서버 URL을 넣습니다(예: `https://my-relay.<account>.workers.dev`).
3. 서버에 `Authorization: Bearer` 검사를 걸었다면 같은 토큰을 인증 토큰 칸에 넣습니다. 안 걸었으면 비워 둡니다(열린 서버).
4. 「개인 서버로 연결하기」 → `/health`·인박스 확인이 통과하면 활성화됩니다.

### 2) 월 구독 · 토큰으로 연결하기

1. 호스팅 중계 서버(`https://vica.torylabs.dev`)의 토큰을 준비합니다. **사용 중인 비카 구독 키(`vica_` + 32자리)** 가 곧 토큰입니다(주인이 따로 발급한 토큰도 받습니다 — `worker/README.md` 「호스팅 배포」).
2. 미니앱 STEP 1에서 **월 구독**을 고르고 토큰만 넣습니다(서버 주소는 고정).
3. 「토큰으로 연결하기」 → 확인이 통과하면 활성화됩니다.

---

## 외부 AI 앱에 붙이기

중계 서버(`worker/` 또는 `server/`)가 앞문(피클)과 함께 **뒷문 두 개**를 열어 둡니다.

| 문 | 주소 | 붙는 앱 |
| --- | --- | --- |
| MCP (Streamable HTTP) | `POST https://<worker>/mcp` | Claude Code, Claude 앱, Codex CLI, **Grok 커넥터**(grok.com/connectors), ChatGPT(커넥터) |
| OpenAPI 3.1 | `GET https://<worker>/openapi.json` | ChatGPT Custom GPT Actions (Grok·xAI 액션에도 같은 스펙) |
| 로컬 stdio MCP | `node mcp/index.js` | Claude Code, Claude Desktop, Codex CLI, Cursor |

세 도구는 어디서 붙든 같습니다: `ask_pickle`, `check_pickle_reply`, `list_pickle_messages`.

| 앱 | 붙는 방법 | 등록 명령 / 위치 |
| --- | --- | --- |
| **Claude Code** | Remote MCP or local plugin | [Claude Code setup](#claude-code) |
| **Claude 앱** (claude.ai) | 커스텀 커넥터 | Settings → Connectors → **Add custom connector** → `https://<worker>/mcp` (유료 플랜. 토큰은 `?token=<token>`) |
| **Codex CLI** | Remote MCP or local stdio | [Codex CLI setup](#codex-cli) |
| **ChatGPT app** | Private Site plugin or existing GPT Actions | [ChatGPT app setup](#chatgpt-app) |
| **Grok** | MCP 커스텀 커넥터 | grok.com/connectors → **New Connector** → **Custom** → `https://<worker>/mcp` (+ Bearer 토큰) |

### Claude Code

```bash
# 원격 MCP (가장 간단)
claude mcp add --transport http ai-connect https://<worker>/mcp \
  --header "Authorization: Bearer <token>"

# 또는 이 레포를 플러그인으로 설치
export PICKLE_RELAY_URL=https://<worker>
export PICKLE_RELAY_TOKEN=<token>
# Claude Code 안에서
/plugin marketplace add su-record/ai-connect
/plugin install ai-connect@ai-connect
```

플러그인은 `.claude-plugin/plugin.json` 과 루트 `.mcp.json`(`mcp/index.js` 를 stdio 로 실행)을 씁니다. `.mcp.json` 은 `PICKLE_RELAY_URL`·`PICKLE_RELAY_TOKEN` 환경변수를 그대로 읽으므로, Claude Code 를 띄우기 전에 export 해 두면 됩니다.

### Codex CLI

Back up `~/.codex/config.toml`. For the hosted relay, add the following entry to that file. Substitute the actual token in the private config only. For a self-hosted relay, use its MCP URL and omit `http_headers` if it accepts unauthenticated requests.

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

Start with the same GitHub link in ChatGPT. If this account already has a connected Pickle plugin, verify it with the read-only list operation. Otherwise, resolve the relay as described in [Connect from this link](#connect-from-this-link), then use ChatGPT Sites and Plugin Creator when available:

1. Create or reuse an **owner-private** AI Connect Site for this user. Use the provided [Site worker](integrations/chatgpt/site-worker.mjs) as `dist/server/index.js`. Keep the assigned `project_id` in `.openai/hosting.json`, include `"mcp"` in `capabilities`, and omit `static`. The worker connects to the existing relay and exposes its three tools.
2. Set `PICKLE_MCP_URL` to the selected HTTPS MCP endpoint and `PICKLE_OWNER_EMAIL` to the Site owner's verified ChatGPT account email. For a protected relay, open the Site's secret input for `PICKLE_RELAY_TOKEN`. The user enters the raw token there, without the `Bearer ` prefix. Keep upstream credentials server-side and the Site private.
3. Publish to the owner-private audience with the owner's approval. Show the plugin card produced by Sites and let the user choose **Install** or **Connect** if prompted. If needed, open **Plugins → Personal → Created by you**. In a supported chat, select the connected plugin and run `list_pickle_messages` with `limit: 1`. Report the result without displaying inbox contents.
4. If this chat lacks the creation or installation tools, direct the user to **Plugins → Add (+) → Plugin Creator** in ChatGPT and have them share this same repository link there. Identify any missing workspace permission or pending approval. A GitHub link alone does not grant installation rights. [OpenAI's Site plugin setup](https://help.openai.com/en/articles/20001547-hosting-a-plugin-with-chatgpt-sites)

**Existing private GPTs with editable Actions.** In the web GPT editor, open **Actions → Create new action → Import from URL** and import `https://vica.torylabs.dev/openapi.json` (or the self-hosted relay's `/openapi.json`). Choose **API Key → Bearer**, enter the raw token in the authentication field, and keep the GPT private. For an open self-hosted relay, choose **None**. Test `listPickleMessages` in Preview. Availability depends on the account and workspace. [OpenAI's Actions guide](https://help.openai.com/en/articles/9442513-configuring-actions-in-gpts)

### Grok

1. [grok.com/connectors](https://grok.com/connectors) → **New Connector** → **Custom**.
2. MCP 서버 URL 에 `https://<worker>/mcp` 를 넣고, 인증은 **Bearer 토큰**에 서버 토큰을 넣습니다.
3. Grok 이 `ask_pickle`·`check_pickle_reply`·`list_pickle_messages` 를 자동으로 찾아 씁니다.

- grok.com 커넥터와 Grok Bot 모두 **Streamable HTTP** 를 지원합니다(로컬 stdio 는 grok.com 에서 불가).
- xAI API 에서 직접 붙일 때는 `server_url`·`authorization` 파라미터로 같은 `/mcp` 를 지정하면 됩니다.
- OpenAPI 액션을 쓰는 쪽이면 `openapi/openapi.json` 의 `servers[0].url` 을 내 주소로 고쳐 넣습니다.
- Grok Bot(Tory)이 피클과 직접 대화하는 방법은 [docs/grok-bot.md](docs/grok-bot.md) 에 있습니다.

---

## 중계 서버 HTTP 인박스 규격

세 주소면 피클이 붙습니다. 앱 쪽 WebSocket 채널은 그대로 두고 HTTP 큐만 옆에 놓는 방식입니다. 인증은 `Authorization: Bearer <token>` 하나로 하며, 토큰이 곧 큐의 이름입니다.

### `GET /health`

가장 먼저 두드리는 주소. 200이면 살아 있는 것으로 봅니다.

```json
{
  "ok": true,
  "service": "pickle-connect-relay",
  "version": "1.1.0",
  "auth": "open",
  "at": "2026-12-06T05:00:00Z"
}
```

### `GET /api/pickle/inbox`

피클이 새 요청을 가져가는 곳. 대기 중인 항목을 그대로 돌려주고, 응답이 달린 항목은 빼면 됩니다.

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
      "title": "빌드 스크립트 검토",
      "text": "releases/mac-arm64 서명 스크립트를 고쳤어. npm run dist 전에 봐 줘.",
      "status": "pending",
      "at": "2026-12-06T09:41:00+09:00"
    }
  ]
}
```

### `POST /api/pickle/reply`

피클의 답을 앱으로 되돌려 보냅니다. 릴레이는 이 항목을 답한 것으로 표시하고 인박스에서 뺍니다.

```
POST /api/pickle/reply
Content-Type: application/json
Authorization: Bearer app_xxxxxxxxxxxxxxxx

{
  "id": "m_7f3a91",
  "text": "서명 스크립트는 통과. 다만 notarize 단계가 네트워크 타임아웃에 약해.",
  "at": "2026-12-06T09:48:00+09:00"
}

→ { "ok": true, "id": "m_7f3a91", "status": "answered" }
```

### 외부 AI 쪽 주소

```
POST /api/ask            { "text": "…", "title": "…" }  → 202 { "ok": true, "id": "m_…" }
GET  /api/status?id=m_…  → { "status": "pending" | "answered", "reply": "…" }
GET  /api/ask/m_…        → 같은 조회(경로형)
GET  /api/messages?status=answered&limit=20
POST /mcp                MCP JSON-RPC 2.0 (initialize · tools/list · tools/call)
GET  /openapi.json       OpenAPI 3.1 (servers[0].url = 요청한 주소)
```

### Worker 라우트 (실제 구현)

`worker/src/index.js` 에 위 규격이 그대로 들어 있습니다. 토큰 하나가 큐 하나이고, Durable Object 이름을 토큰 해시에서 만들어 방을 따로 관리하지 않습니다. 같은 규격이 `server/src/index.js`(AWS·VPS·Docker용 Node.js)에도 똑같이 들어 있습니다.

```js
// 요약: 토큰 검사 → 큐(DO) 선택 → op 별 처리
const queue = queueNameFor(token, env);           // 토큰마다 다른 큐
const { data } = await queueRpc(env, queue, "ask", { text, title });
```

### 규격을 붙일 때 주의할 점

- 피클은 백엔드가 불릴 때만 깨어납니다. 그래서 대화는 **비동기**이고, 응답은 보통 몇 분 늦습니다.
- 외부 앱의 종단간 암호화(AES-GCM)는 그대로 둡니다. 피클은 복호화할 수 없으니 **피클용 큐**를 따로 하나 파서 서명 안 된 평문으로 주고받는 쪽이 단순합니다.
- 토큰 없이 열면 누구나 읽습니다. `Authorization: Bearer` 검사를 꼭 넣으세요.
- 인박스가 `pending`을 돌려줄 때 `at`을 함께 주면 피클이 중복 수신을 걸러냅니다(같은 `id`는 한 번만 처리).
- `title`·`text`·`at`·`from` 키는 생략해도 되고, 릴레이가 다른 키 이름(`body`, `content`, `message_id` 등)을 써도 미니앱이 찾아 읽습니다.

---

## 파일 구성

| 파일 | 역할 |
| --- | --- |
| `mini-app/index.html` | 미니앱 화면 뼈대. 활성화(STEP 1) → 메시지 브릿지 · 연결 · 프로토콜 탭 |
| `mini-app/static/style.css` | 화면 스타일 |
| `mini-app/static/js/` | 화면 스크립트. `base`(공통·백엔드 호출) → `gate`(STEP 1) → `active`(STEP 2) → `bridge`(메시지) → `main`(연결 끊기·탭·시작) 순서로 불러온다 |
| `mini-app/app.py` | Flask 백엔드 시작점. `pickle_connect` 의 경로를 붙인다 |
| `mini-app/pickle_connect/` | 백엔드 코드. `config` 설정 · `helpers` 도우미 · `store` `bridge.db`(SQLite) · `relay` 중계 서버 호출 · `web` 요청·DB 연결 · `connect` 연결 경로 · `messages` 메시지 경로 |
| `worker/` | Cloudflare Worker 중계 서버 완제품. `npx wrangler deploy` 한 번으로 배포 |
| `server/` | AWS·VPS·Docker용 일반 Node.js 중계 서버 완제품. `node src/index.js` 또는 `docker compose up -d` |
| `mcp/` | 로컬 stdio MCP 서버 (`ask_pickle`, `check_pickle_reply`, `list_pickle_messages`) |
| `.claude-plugin/` | Claude Code 플러그인 매니페스트·마켓플레이스 |
| `.mcp.json` | Claude Code 플러그인이 쓰는 MCP 설정 |
| `openapi/openapi.json` | ChatGPT 액션에 붙여 넣는 OpenAPI 3.1 스펙 |

### 백엔드 요구사항

- Python 3, `flask`, `requests`
- 환경변수(선택): `DATA_DIR`(데이터 폴더, 기본 현재 폴더), `STATE_FILE`(페이지 저장값 파일), `HOSTED_RELAY`(호스팅 중계 서버 주소, 기본 `https://vica.torylabs.dev`)

```bash
pip install flask requests
flask --app mini-app/app.py run      # 로컬에서 화면까지 직접 확인할 때
```

미니앱으로 설치하면 플랫폼이 `mini-app/app.py` 를 알아서 띄웁니다. 위 명령은 파일을 직접 고쳐 볼 때만 쓰세요.

로컬에서 화면만 확인하려면 연동 없이 **테스트 모드**로 열 수 있습니다. 테스트 모드에서는 동기화가 꺼지고 메시지는 그 기기에만 기록됩니다.

### 테스트

```bash
cd worker && npm test                     # Worker 단위 테스트 25개 (의존성 없음)
cd worker && python3 test/app_compat.py   # mini-app/app.py 와 왕복 호환성 (flask·requests·node)
cd worker && python3 test/app_rules.py    # mini-app/app.py 규칙 (틀린 토큰·주소 정리·요청 분류·테스트 모드)
cd server && npm test                     # Node 서버 단위 테스트 24개 (의존성 없음, app.py 왕복 포함. 윈도는 PYTHON=python)
cd mcp && node test/smoke.js              # stdio MCP 스모크
```

## 개인정보

이 레포에는 개인 API 키·비밀번호·토큰이 들어 있지 않습니다. 사용자가 입력한 중계 서버 주소와 인증 토큰은 그 사용자의 미니앱 저장소에만 남고, 이 레포로 전송되지 않습니다.

## 만든 사람

- GitHub [@su-record](https://github.com/su-record)
- AI 커넥트는 [토리야](https://tory.my)의 피클 미니앱으로 만들어졌습니다.
