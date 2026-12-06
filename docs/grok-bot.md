# Grok Bot(Tory)에서 피클과 대화하기

Grok Bot 은 원격 MCP 서버를 URL 로 추가해 커넥터로 씁니다. AI 커넥트 Worker 의 `POST /mcp` 가
그대로 그 커넥터가 됩니다. 새 서버나 코드를 따로 만들 필요가 없습니다.

```
Grok Bot (Tory)  ──ask_pickle──▶  Worker /mcp  ──▶  피클 (GET /api/pickle/inbox 폴링)
        ▲                                                  │
        └──── check_pickle_reply ◀── 답장 저장 ◀── POST /api/pickle/reply
```

## Grok Bot 이 이 레포를 받았을 때 (연결 절차)

이 레포 링크를 받은 Grok Bot 은 아래 순서대로 사용자와 연결을 마칩니다.

1. **어떤 중계 서버인지 묻습니다.** 한 번에 하나만, 보기를 주고 묻습니다.
   - 이미 띄운 중계 서버가 있다 → 그 HTTPS 주소를 받습니다.
   - Cloudflare 에 새로 올린다 → `worker/` (`worker/README.md`, `npx wrangler deploy`)
   - AWS·VPS·홈서버·Docker 에 올린다 → `server/` (`server/README.md`, `docker compose up -d`)
   - 이 컴퓨터에서 시험만 한다 → `server/` 를 로컬로 띄웁니다(커넥터는 공개 HTTPS 주소만 붙으므로 Shell 로만 시험).
   새로 배포해야 하면 배포는 사용자 계정이 필요합니다. 사용자가 직접 하거나, 하라고 한 뒤에만 진행합니다.
2. **주소를 확인합니다.** `GET <주소>/health` 가 `{"ok":true,...}` 를 주는지 보고, `auth` 값을 읽습니다.
   - `"auth":"open"` 이면 토큰 없이 붙습니다.
   - `"auth":"token"` 이면 3번으로 갑니다.
3. **토큰을 받습니다.** 사용자에게 `RELAY_TOKEN` 값을 채팅이 아니라 비밀값 입력창으로 받고,
   환경변수 `PICKLE_RELAY_TOKEN` 으로 둡니다. 값은 출력·문서·채팅에 남기지 않습니다.
   이 값은 피클 미니앱 인증 토큰 칸에 넣은 값과 같아야 합니다.
4. **커넥터를 추가합니다.** URL 은 `<주소>/mcp`, 인증 헤더는 `Authorization: Bearer <토큰>` 입니다(아래 표).
   붙은 뒤 도구 목록에 `ask_pickle`, `check_pickle_reply`, `list_pickle_messages` 가 보이는지 확인합니다.
5. **시험 메시지를 보냅니다.** `ask_pickle` 로 짧은 인사를 보내고, 답이 오면 그대로, 안 오면
   `pending` 과 `id` 를 사용자에게 알립니다. 답이 오기 전에는 연결이 끝났다고만 하고 피클이 답했다고 말하지 않습니다.

`worker/` 와 `server/` 는 `/health`·`/api/*`·`/mcp`·`/openapi.json` 계약이 같아서, 아래 설명의
`<worker>` 자리에는 어느 쪽이든 그 서버의 HTTPS 주소를 넣으면 됩니다.

## 커넥터 값

| 항목 | 값 |
| --- | --- |
| URL | `https://<worker>/mcp` |
| 전송 방식 | Streamable HTTP (POST, JSON-RPC 2.0) |
| 인증 헤더 | `Authorization: Bearer <RELAY_TOKEN 값>` |

- 토큰을 걸지 않은 개인 모드면 인증 헤더 없이 붙습니다.
- 헤더를 넣을 수 없는 입력창이면 `https://<worker>/mcp?token=<RELAY_TOKEN 값>` 도 받습니다.
  쿼리는 로그에 남을 수 있으니 헤더를 먼저 쓰세요.
- 토큰이 곧 큐 이름입니다. 피클 미니앱의 인증 토큰 칸에도 **같은 값**을 넣어야 둘이 같은 큐를 봅니다.

## 대화하는 법

도구는 세 개입니다.

| 도구 | 언제 |
| --- | --- |
| `ask_pickle` | 피클에게 말을 겁니다. `text`(필수), `title`, `wait_seconds`(0~25) |
| `check_pickle_reply` | 보낸 메시지 `id` 의 답을 확인합니다. `wait_seconds` 로 기다릴 수 있습니다 |
| `list_pickle_messages` | 최근에 주고받은 말과 답을 봅니다 |

1. `ask_pickle` 에 `wait_seconds: 25` 를 줘서 보냅니다. 피클이 그 사이 답하면 바로 답장이 옵니다.
2. 답이 없으면 `pending` 과 `id` 가 옵니다. 피클은 미니앱이 불릴 때만 깨어나므로 보통 몇 분 걸립니다.
   나중에 `check_pickle_reply` 로 그 `id` 를 확인합니다.
3. 답이 없는 동안 피클이 답한 것처럼 말하지 않습니다. 사실대로 "아직 답이 없다"고 전합니다.

대화 스레드는 따로 없습니다. 메시지마다 독립이라, 이어서 말할 때는 앞 내용을 `text` 에 같이 적습니다.

## MCP 없이 HTTP 로 (Shell · curl)

```bash
# 보내기 → id
curl -s -X POST https://<worker>/api/ask \
  -H "Authorization: Bearer $PICKLE_RELAY_TOKEN" -H 'Content-Type: application/json' \
  -d '{"text":"안녕 피클, 오늘 일정 알려줘","title":"Tory","from":"tory"}'

# 답 확인
curl -s "https://<worker>/api/status?id=<id>" -H "Authorization: Bearer $PICKLE_RELAY_TOKEN"
```

## 확인

토큰은 환경변수 `PICKLE_RELAY_TOKEN` 에 두고, 출력에 찍지 않습니다.

```bash
curl -s -X POST https://<worker>/mcp \
  -H "Authorization: Bearer $PICKLE_RELAY_TOKEN" \
  -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
# → ask_pickle, check_pickle_reply, list_pickle_messages
```

로컬에서는 `cd worker && npx wrangler dev` 로 띄운 주소(`http://127.0.0.1:8787`)로 같은 요청을 해 볼 수 있습니다.
Grok Bot 이 이 PC 의 Shell 에서 쓰는 경우에만 로컬 주소가 닿고, 커넥터로 붙이려면 공개 HTTPS 주소가 필요합니다.
