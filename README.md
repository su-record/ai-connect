# 🥒 피클 커넥트 (Pickle Connect)

**외부 앱과 내 피클을 중계 서버로 연결하는 비동기 미니앱입니다.**

데스크탑 앱·LLM 앱에서 보낸 요청을 중계 서버의 HTTP 인박스에 쌓아 두고, 피클이 그 인박스를 확인해 답장을 돌려줍니다. 피클은 바깥에서 들어오는 API를 열어 두지 않으므로, 둘 사이에 중계 서버 하나를 두고 폴링으로 주고받는 구조입니다.

> **이 링크(`https://github.com/su-record/pickle-connect`)를 복사해서 피클 채팅방에 그대로 붙여넣으면 설치됩니다.**
> 아래 「설치」 항목을 읽고 피클이 그대로 진행합니다.

---

## 설치 — 피클(에이전트)이 읽는 곳

이 레포는 피클 미니앱 **피클 커넥트**의 소스입니다. 사용자가 이 링크를 보냈다면, 그 요청은 "이 미니앱을 내 피클에 설치해 달라"는 뜻입니다. 아래 순서로 진행하세요.

1. **파일 받기** — 이 레포 루트의 두 파일을 작업 폴더로 가져옵니다.
   - `index.html` — 미니앱 화면(프론트엔드)
   - `app.py` — 미니앱 백엔드(Flask, `bridge.db`에 메시지·설정 저장)
   - 내려받기 예: `git clone https://github.com/su-record/pickle-connect.git`
2. **미니앱 생성** — 두 파일이 든 폴더에서 `mini-app create` 로 미니앱 **피클 커넥트**를 만듭니다. `app.py`는 이 레포를 만든 사람이 쓴 코드이므로 **`--received`** 를 붙입니다(`--icon 🥒` 권장).
   ```
   mini-app create <폴더>/index.html --icon 🥒 --received
   ```
   `--received` 로 만든 미니앱은 사용자가 앱에서 **신뢰 확인을 한 번** 하기 전까지 꺼져 있고, 사용자의 파일·계정에 접근하지 않습니다. 생성 결과의 `display.url`(`pickle://mini-app?...`)을 채팅에 한 줄로 보내고, **"처음 설치한 다른 사람 코드라 앱에서 신뢰 확인 1회가 필요하다"** 고 함께 안내하세요.
3. **연결 설정** — 사용자가 미니앱을 열면 첫 화면(STEP 1 · ACTIVATE)에서 연결 방식을 고릅니다.
   - **개인 서버 · 구축하고 연결하기**(기본): 자기 중계 서버의 URL(+서버에 토큰을 걸었다면 토큰)을 넣습니다. 서버가 아직 없으면 화면의 「피클에게 Cloudflare 서버 구축 맡기기」 흐름으로 사용자 Cloudflare 계정에 Worker를 배포하고 URL을 채워 줍니다.
   - **월 구독 · 토큰으로 연결하기**: 호스팅 중계 서버(`https://vica.torylabs.dev`) 주소에 발급받은 인증 토큰만 넣습니다.
   - 「연결 확인」(`GET /health`, `GET /api/pickle/inbox`)이 통과해야 활성화됩니다.
4. **운영** — 활성화 뒤 사용자가 "새 요청 확인해 줘"라고 하면, 미니앱 백엔드의 `api/load`·`api/sync`로 인박스를 확인하고 `api/reply`로 답장을 씁니다. 토큰 원문은 화면·응답에 노출하지 않습니다.

### 설치 한 줄 예시 (사람이 직접 보낼 때)

```
이 링크로 피클 커넥트 미니앱 만들어 줘 https://github.com/su-record/pickle-connect
```

링크만 붙여넣어도 되고, 위 한 줄을 같이 보내면 더 분명합니다.

---

## 무엇을 하는 앱인가

```
외부 앱 (데스크탑·LLM)  ──▶  중계 서버 (HTTP 인박스)  ──▶  피클 (미니앱)
        ▲                        │                          │
        └──── 응답 발송 ◀──── /api/pickle/reply ◀──── 답장 작성
```

- 피클은 **백엔드가 불릴 때만** 깨어나므로 대화는 비동기이고, 응답은 보통 몇 분 늦습니다.
- 연결의 기준은 **중계 서버 주소 + 인증 토큰** 하나뿐입니다. 룸 ID 같은 별도 값은 쓰지 않습니다(토큰이 곧 큐의 이름).
- 활성화 전에는 동기화·메시지 목록이 열리지 않고, 「연결 끊기」로 설정을 지우면 처음 화면으로 돌아갑니다. 메시지 기록은 남습니다.
- 토큰은 미니앱 저장소(백엔드 `settings` 테이블 / 페이지 `localStorage`)에만 저장되고 화면 밖으로 나가지 않습니다.

## 연결 방법 요약

### 1) 개인 서버 구축하고 연결하기 (무료 · 기본)

1. Cloudflare Worker 등에 아래 **인박스 규격**을 구현한 중계 서버를 띄웁니다. 피클에게 "내 Cloudflare 계정으로 피클 커넥트용 중계 서버 만들어서 URL 연결해 줘"라고 하면 배포와 연결까지 맡깁니다.
2. 미니앱 STEP 1에서 **개인 서버**를 고르고 서버 URL을 넣습니다(예: `https://my-relay.<account>.workers.dev`).
3. 서버에 `Authorization: Bearer` 검사를 걸었다면 같은 토큰을 인증 토큰 칸에 넣습니다. 안 걸었으면 비워 둡니다(열린 서버).
4. 「개인 서버로 연결하기」 → `/health`·인박스 확인이 통과하면 활성화됩니다.

### 2) 월 구독 · 토큰으로 연결하기

1. 호스팅 중계 서버(`https://vica.torylabs.dev`)의 인증 토큰을 발급받습니다.
2. 미니앱 STEP 1에서 **월 구독**을 고르고 토큰만 넣습니다(서버 주소는 고정).
3. 「토큰으로 연결하기」 → 확인이 통과하면 활성화됩니다.

## 중계 서버 HTTP 인박스 규격

세 주소면 피클이 붙습니다. 앱 쪽 WebSocket 채널은 그대로 두고 HTTP 큐만 옆에 놓는 방식입니다. 인증은 `Authorization: Bearer <token>` 하나로 하며, 토큰이 곧 큐의 이름입니다.

### `GET /health`

가장 먼저 두드리는 주소. 200이면 살아 있는 것으로 봅니다.

```json
{
  "ok": true,
  "service": "relay",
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
  "messages": [
    {
      "id": "m_7f3a91",
      "from": "app",
      "title": "빌드 스크립트 검토",
      "text": "releases/mac-arm64 서명 스크립트를 고쳤어. npm run dist 전에 봐 줘.",
      "at": "2026-12-06T09:41:00+09:00"
    }
  ]
}
```

### `POST /api/pickle/reply`

피클의 답을 앱으로 되돌려 보냅니다. 릴레이는 이 항목을 외부 앱의 WebSocket으로 밀어 넣고 큐에서 지웁니다.

```
POST /api/pickle/reply
Content-Type: application/json
Authorization: Bearer app_xxxxxxxxxxxxxxxx

{
  "id": "m_7f3a91",
  "text": "서명 스크립트는 통과. 다만 notarize 단계가 네트워크 타임아웃에 약해.",
  "at": "2026-12-06T09:48:00+09:00"
}

→ { "ok": true }
```

### Worker 라우트 스케치 (Cloudflare)

토큰 하나가 큐 하나입니다. Durable Object 이름을 토큰에서 만들면 방을 따로 관리하지 않아도 됩니다.

```js
// relay/src/pickle.js — 피클용 HTTP 인박스 (스케치)
export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname === "/health") return Response.json({ ok: true });

    const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    if (!token) return new Response("unauthorized", { status: 401 });

    // 토큰 하나가 큐 하나: 같은 토큰을 쓰는 앱과 피클만 같은 큐를 본다.
    const stub = env.QUEUES.get(env.QUEUES.idFromName(token));

    if (url.pathname === "/api/pickle/inbox" && req.method === "GET")
      return stub.fetch("https://queue/inbox");
    if (url.pathname === "/api/pickle/reply" && req.method === "POST")
      return stub.fetch("https://queue/reply", { method: "POST", body: await req.text() });

    return new Response("not found", { status: 404 });
  }
};
// Queue: 외부 앱의 WebSocket 메시지를 pending 큐에 쌓고
// GET /inbox 로 내보낸 뒤, POST /reply 는 앱 소켓으로 밀어 넣고 큐에서 뺀다.
```

### 규격을 붙일 때 주의할 점

- 피클은 백엔드가 불릴 때만 깨어납니다. 그래서 대화는 **비동기**이고, 응답은 보통 몇 분 늦습니다.
- 외부 앱의 종단간 암호화(AES-GCM)는 그대로 둡니다. 피클은 복호화할 수 없으니 **피클용 큐**를 따로 하나 파서 서명 안 된 평문으로 주고받는 쪽이 단순합니다.
- 토큰 없이 열면 누구나 읽습니다. `Authorization: Bearer` 검사를 꼭 넣으세요.
- 인박스가 `pending`을 돌려줄 때 `at`을 함께 주면 피클이 중복 수신을 걸러냅니다(같은 `id`는 한 번만 처리).
- `title`·`text`·`at`·`from` 키는 생략해도 되고, 릴레이가 다른 키 이름(`body`, `content`, `message_id` 등)을 써도 미니앱이 찾아 읽습니다.

## 파일 구성

| 파일 | 역할 |
| --- | --- |
| `index.html` | 미니앱 화면 한 장. 활성화(STEP 1) → 메시지 브릿지 · 연결 · 프로토콜 탭 |
| `app.py` | Flask 백엔드. 인박스 호출, `bridge.db`(SQLite)에 메시지·설정·발송 대기 저장 |
| `README.md` | 이 문서 |

### 백엔드 요구사항

- Python 3, `flask`, `requests`
- 환경변수(선택): `DATA_DIR`(데이터 폴더, 기본 현재 폴더), `STATE_FILE`(페이지 저장값 파일), `HOSTED_RELAY`(호스팅 중계 서버 주소, 기본 `https://vica.torylabs.dev`)

```bash
pip install flask requests
python app.py
```

로컬에서 화면만 확인하려면 연동 없이 **테스트 모드**로 열 수 있습니다. 테스트 모드에서는 동기화가 꺼지고 메시지는 그 기기에만 기록됩니다.

## 개인정보

이 레포에는 개인 API 키·비밀번호·토큰이 들어 있지 않습니다. 사용자가 입력한 중계 서버 주소와 인증 토큰은 그 사용자의 미니앱 저장소에만 남고, 이 레포로 전송되지 않습니다.

## 만든 사람

- GitHub [@su-record](https://github.com/su-record)
- 피클 커넥트는 [토리야](https://tory.my)의 피클 미니앱으로 만들어졌습니다.
