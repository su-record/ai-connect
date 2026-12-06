# 중계 서버 (Cloudflare Worker)

피클 커넥트 미니앱이 쓰는 HTTP 인박스를 **완제품**으로 담았습니다. Cloudflare 무료 플랜에서
그대로 돌아가고, 별도 빌드 없이 `npx wrangler deploy` 한 번으로 배포됩니다.

> Cloudflare 없이 AWS·VPS·홈서버·Docker 에서 돌리려면 [`../server/`](../server/README.md) 를 쓰세요.
> 계약(`/health`·`/api/*`·`/mcp`·`/openapi.json`)은 같고, `node src/index.js` 또는 `docker compose up -d` 로 뜹니다.

```
외부 AI (MCP·OpenAPI)  ──▶  이 Worker  ──▶  피클 (GET /api/pickle/inbox)
        ▲                      │                     │
        └── 답장 확인 ◀── /api/status ◀── POST /api/pickle/reply
```

## 배포 — 한 번에

```bash
cd worker
npx wrangler login      # 브라우저가 열리면 Cloudflare 계정으로 로그인
npx wrangler deploy     # → https://pickle-connect-relay.<account>.workers.dev
```

- 첫 배포 때 `PickleQueue` Durable Object 가 함께 만들어집니다(`wrangler.jsonc` 의 `migrations`).
  무료 플랜은 SQLite 기반 Durable Object 를 쓰므로 `new_sqlite_classes` 로 선언되어 있습니다.
- 배포 결과의 주소를 미니앱 STEP 1 의 **개인 서버** 칸에 넣으면 연결 끝입니다.
- 커스텀 도메인을 쓰려면 `wrangler.jsonc` 에 `routes` 를 추가하거나 Cloudflare 대시보드의
  **Workers → Settings → Domains & Routes** 에서 붙이면 됩니다.

## 인증 토큰 (선택)

토큰을 걸지 않으면 **개인 모드**(토큰 없이 동작, 큐 이름 `personal`)입니다.
공개 주소에 올렸다면 토큰을 거는 쪽을 권합니다.

```bash
# 1) 시크릿 등록 (값은 프롬프트에서 입력)
npx wrangler secret put RELAY_TOKEN

# 2) 로컬 개발용은 .dev.vars 사용
cp .dev.vars.example .dev.vars    # RELAY_TOKEN=... 채우기
```

- 토큰이 설정되면 `Authorization: Bearer <token>` 이 없거나 틀릴 때 `401` 을 돌려줍니다.
- 토큰이 곧 큐의 이름입니다. 토큰마다 별도 큐가 생기므로 한 Worker 로 여러 사람을 나눌 수 있습니다.
  여러 개는 `RELAY_TOKENS="tok_a,tok_b"` 처럼 쉼표로 넣습니다.
- 헤더를 넣을 수 없는 앱(일부 커스텀 커넥터)을 위해 `?token=<token>` 쿼리도 받습니다.
  다만 쿼리 문자열은 로그에 남을 수 있으니 헤더 쪽을 먼저 쓰세요.

## 확인

```bash
curl -s https://<worker>/health
# {"ok":true,"service":"pickle-connect-relay","version":"1.2.0","auth":"open","at":"..."}

# 외부 앱이 피클에게 요청 넣기
curl -s -X POST https://<worker>/api/ask \
  -H 'Content-Type: application/json' \
  -d '{"text":"내일 일정 정리해 줘","title":"일정"}'
# {"ok":true,"id":"m_3f8a91c2d0","status":"pending", ...}

# 피클 쪽 인박스 (미니앱이 부르는 주소)
curl -s https://<worker>/api/pickle/inbox

# 피클의 답 쓰기
curl -s -X POST https://<worker>/api/pickle/reply \
  -H 'Content-Type: application/json' \
  -d '{"id":"m_3f8a91c2d0","text":"내일은 10시 미팅 하나야."}'

# 외부 앱이 답 확인
curl -s 'https://<worker>/api/status?id=m_3f8a91c2d0'
```

## 엔드포인트

| 주소 | 누가 | 하는 일 |
| --- | --- | --- |
| `GET /health` | 모두 | 살아 있는지 확인 (`{ ok, service, version, auth }`) |
| `GET /api/pickle/inbox` | 피클(미니앱) | 아직 답하지 않은 요청 목록. `?include=all` 이면 답한 것도 |
| `POST /api/pickle/reply` | 피클(미니앱) | `{ id, text }` 로 답장 저장 (`reply`·`status` 키도 허용) |
| `POST /api/ask` | 외부 AI·봇 | `{ text, title? }` 로 요청을 넣고 `id` 를 받음 (`202`) |
| `GET /api/status?id=` | 외부 AI·봇 | `{ status: pending\|answered, reply }` |
| `GET /api/ask/:id` | 외부 AI·봇 | 위와 같은 조회 (경로형) |
| `GET /api/messages` | 외부 AI·봇 | `?status=all\|pending\|answered&limit=20` 최근 목록 |
| `POST /mcp` | MCP 클라이언트 | Streamable HTTP MCP (JSON-RPC 2.0) — Claude Code·Claude 앱·Codex CLI·ChatGPT |
| `GET /openapi.json` | ChatGPT·Grok | OpenAPI 3.1 스펙. `servers[0].url` 이 요청한 주소로 채워져 나옴 |

인박스 응답은 미니앱 `mini-app/app.py` 가 읽는 모양과 같습니다.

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

## MCP 도구

`POST /mcp` 하나로 아래 세 도구를 제공합니다.

| 도구 | 인자 | 하는 일 |
| --- | --- | --- |
| `ask_pickle` | `text`, `title?`, `wait_seconds?` | 피클에게 요청을 넣고 `id` 반환 (원하면 잠깐 대기) |
| `check_pickle_reply` | `id`, `wait_seconds?` | 그 `id` 의 답장 확인 |
| `list_pickle_messages` | `status?`, `limit?` | 최근 요청·답장 목록 |

```bash
claude mcp add --transport http pickle-connect https://<worker>/mcp \
  --header "Authorization: Bearer <token>"
```

## 저장 구조

- Durable Object `PickleQueue`(`src/queue.js`) 하나가 큐 하나이고, 메시지마다 저장 칸(`m:<id>`) 하나에 담습니다.
  예전 판처럼 큐 전체를 한 칸에 담으면 칸 크기 제한(8MB)에 걸려 큐가 멈출 수 있어서입니다. 예전 칸은 처음 열릴 때 옮깁니다.
- 메시지는 최대 300건까지 남기고, 넘으면 오래 전에 답한 것부터 정리합니다(답하지 않은 요청은 지우지 않음).
  답을 기다리는 요청이 200건이면 새 요청은 `429` 로 거절합니다. 요청·답장은 8000자에서 자릅니다.
- 메시지: `id`, `from`, `title`, `text`, `status`(`pending`/`answered`), `at`, `reply`, `reply_at`.
- 개인 배포는 바인딩이 `QUEUES` 하나뿐이라 무료 플랜 한도 안에서 돌아갑니다.
- 코드: `src/index.js`(주소 분기) · `api.js`(인박스·요청·상태) · `mcp.js` · `openapi.js` · `auth.js`(출입) · `queue.js`(저장) · `shared.js`

## 배포 절차 · 호스팅 서버와의 관계

이 Worker 는 미니앱이 기대하는 인박스 규격(`/health`, `/api/pickle/inbox`, `/api/pickle/reply`)을
그대로 구현합니다. 그래서 미니앱의 **개인 서버** 칸에 이 Worker 주소를 넣으면 바로 붙고,
호스팅 서버(`https://vica.torylabs.dev`)를 쓰는 **월 구독** 모드와도 같은 화면·같은 코드로 동작합니다.

배포 절차는 Tory Labs 연결 서버 구축 가이드(`https://torylabs.dev/ko/relay`)와 같습니다:
`npx wrangler login` → `npx wrangler deploy`, 나온 주소를 **경로 없이**(`/ws` 같은 것 붙이지 않고) 넣습니다.

추가로 이 Worker 는 `/mcp` 와 `/openapi.json` 까지 열어 두어서 외부 AI 앱이 바로 붙을 수 있습니다.

### 호스팅(월 구독) 배포 — `wrangler.hosted.jsonc`

`vica.torylabs.dev` 에는 비카 중계가 Custom Domain 으로 올라가 있습니다. 호스팅용 설정은 같은 코드를
`pickle-connect-hosted` 라는 다른 Worker 로 올리고, 경로 규칙으로 피클 경로(`/health`·`/api/*`·`/mcp`·`/openapi.json`)만 맡습니다.
경로 규칙으로 붙은 Worker 가 Custom Domain 보다 먼저 실행되므로 나머지 경로는 그대로 비카로 갑니다.

```bash
npx wrangler deploy --config wrangler.hosted.jsonc
npx wrangler secret put RELAY_TOKENS --config wrangler.hosted.jsonc   # 선택: 주인이 따로 쓸 토큰
```

- 비카 구독 키 저장소(`SUBSCRIPTIONS`)를 읽기용으로 붙입니다. 이 바인딩이 있으면 토큰 없이는 `401` 이고,
  **사용 중인 비카 구독 키(`vica_` + 32자리)** 나 `RELAY_TOKENS` 에 넣은 토큰만 들어옵니다. 그 값이 곧 피클 미니앱의 「월 구독」 토큰입니다.
- 여러 사람이 쓰므로 요청 기록(Workers Logs)은 끕니다. 큐 이름은 토큰의 SHA-256 해시입니다.

## 로컬 테스트

```bash
cd worker
npm test                      # 인박스·답장·MCP·OpenAPI·호스팅 출입·저장 단위 테스트 25개 (의존성 없음)
python3 test/app_rules.py     # app.py 규칙: 틀린 토큰 거절·주소 정리·요청 분류·테스트 모드 차단 (flask·requests)
npx wrangler dev              # http://localhost:8787 에서 실제 Worker 실행
```

미니앱(`mini-app/app.py`)과의 왕복 호환성까지 확인하려면:

```bash
python3 test/app_compat.py    # flask·requests 필요. Worker 를 로컬에 띄워 실제 sync/reply 를 검증
```
