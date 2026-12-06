# 중계 서버 (일반 Node.js · AWS · VPS · Docker)

피클 커넥트의 HTTP 인박스를 **Cloudflare 없이** 돌리는 완제품입니다. `worker/` 와
**같은 HTTP · MCP · OpenAPI 계약**을 그대로 구현했고, 외부 npm 패키지가 없어
Node 18 이상만 있으면 바로 뜹니다. AWS EC2·Lightsail, 일반 VPS, 홈서버, NAS,
Docker 어디서든 같은 방식으로 실행합니다.

```
외부 AI (MCP·OpenAPI)  ──▶  이 서버  ──▶  피클 (GET /api/pickle/inbox)
        ▲                      │                     │
        └── 답장 확인 ◀── /api/status ◀── POST /api/pickle/reply
```

## 빠른 시작 — Node.js 직접 실행

```bash
cd server
node src/index.js          # 또는 npm start
# [pickle-connect] listening on http://0.0.0.0:8787 (auth: open, data: .../data)
```

다른 터미널에서:

```bash
curl -s http://localhost:8787/health
# {"ok":true,"service":"pickle-connect-relay","name":"pickle-connect-relay","version":"1.2.0","auth":"open","at":"..."}
```

공개 주소에 올릴 때는 토큰을 거세요.

```bash
RELAY_TOKEN='바꿔_주세요' node src/index.js
# 또는 여러 개: RELAY_TOKENS='tok_a,tok_b'
```

토큰을 걸면 모든 큐 주소(`/api/*`, `/mcp`)가 `Authorization: Bearer <token>`
(또는 `X-Relay-Token`, `?token=`)을 요구하고, **토큰마다 큐가 하나씩** 생깁니다.

## 빠른 시작 — Docker

```bash
cd server
docker compose up -d
docker compose logs -f relay
curl -s http://localhost:8787/health
```

토큰은 `docker-compose.yml` 의 `RELAY_TOKEN` 주석을 풀고 값을 넣은 뒤
`docker compose up -d` 로 다시 올리면 됩니다. 큐는 `relay-data` 볼륨에 남아
컨테이너를 지웠다 다시 만들어도 유지됩니다.

compose 없이 한 줄로:

```bash
docker build -t pickle-connect-relay .
docker run -d --name pickle-connect-relay \
  -p 8787:8787 \
  -v relay-data:/data \
  -e RELAY_TOKEN='바꿔_주세요' \
  --restart unless-stopped \
  pickle-connect-relay
```

이미지에는 `HEALTHCHECK` 가 들어 있어 `docker ps` 에서 상태가 보입니다.

## 환경변수

| 이름 | 기본값 | 설명 |
| --- | --- | --- |
| `PORT` | `8787` | 듣는 포트 |
| `HOST` | `0.0.0.0` | 듣는 주소. 리버스 프록시 뒤에서만 쓴다면 `127.0.0.1` |
| `DATA_DIR` | `./data` | 큐 JSON 파일이 사는 폴더(Docker 이미지는 `/data`) |
| `RELAY_TOKEN` | (없음) | 토큰 하나. 설정하면 token 모드 |
| `RELAY_TOKENS` | (없음) | 쉼표로 여러 토큰. `RELAY_TOKEN` 과 합쳐서 읽음 |
| `RELAY_NAME` | `pickle-connect-relay` | `/health` 의 `name` 에 보일 이름 |

토큰이 하나도 없으면 **open 모드**(토큰 없이 URL 만으로 사용)입니다. 개인 서버를
집·회사 내부망에만 둘 때는 open 모드도 괜찮지만, 인터넷에 열었다면 토큰을 거세요.

## 데이터 보관

- 큐 하나가 파일 하나: `DATA_DIR/queues/personal.json`(open 모드) 또는
  `DATA_DIR/queues/q-<해시>-<길이>.json`(토큰별).
- 쓰기는 **큐별로 직렬화**하고, 임시 파일에 쓴 뒤 `rename` 으로 바꿉니다. 동시에
  여러 요청이 들어와도 파일이 반쯤 쓰인 상태로 남지 않고, 서버를 재시작해도
  대기 중인 요청과 답장이 그대로 있습니다.
- 큐는 최대 **300건**까지 보관하고, 넘으면 오래 전에 답한 `answered` 부터 정리합니다. 답을 기다리는 요청이 200건이면 새 요청은 `429` 로 거절합니다
  (`pending` 은 남김).
- 백업은 `DATA_DIR` 폴더를 복사하면 끝입니다. Docker 면
  `docker run --rm -v relay-data:/data -v "$PWD":/backup alpine tar czf /backup/relay-data.tgz -C /data .`

## HTTPS 붙이기 (Caddy — 가장 짧음)

공개 주소는 HTTPS 여야 미니앱·ChatGPT·Grok 커넥터가 붙습니다. Caddy 는 도메인만
있으면 인증서를 자동으로 받습니다.

```caddyfile
relay.example.com {
    reverse_proxy 127.0.0.1:8787
}
```

```bash
sudo caddy run --config Caddyfile     # 또는 systemd 로 등록
curl -s https://relay.example.com/health
```

서버는 `X-Forwarded-Proto`·`X-Forwarded-Host` 를 읽어 `/openapi.json` 의
`servers[0].url` 과 `/api/ask` 의 폴링 주소에 실제 `https://` 주소를 넣습니다.

## HTTPS 붙이기 (Nginx)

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

인증서는 `sudo certbot --nginx -d relay.example.com` 으로 받으면 됩니다.
프록시 뒤에서는 `HOST=127.0.0.1` 로 두어 8787 포트를 밖에 열지 마세요. Docker 는 컨테이너 안에서
`HOST=0.0.0.0` 이어야 하므로 대신 `docker-compose.yml` 의 포트를 `127.0.0.1:8787:8787`(기본값)로 둡니다.

## AWS (EC2 · Lightsail) 에서

1. 인스턴스를 만들고 보안 그룹/방화벽에서 **80·443 만** 엽니다(8787 은 열지 않음).
2. Docker 를 설치하고 이 폴더를 올린 뒤 `docker compose up -d`.
3. 도메인 A 레코드를 인스턴스 IP(Elastic IP 권장)로 돌리고, 위 Caddy/Nginx 로 HTTPS.
4. 미니앱 STEP 1 의 **개인 서버** 칸에 `https://relay.example.com` 을 넣고
   토큰을 걸었다면 같은 값을 인증 토큰 칸에 넣습니다.

systemd 로 Node 를 직접 돌릴 때:

```ini
# /etc/systemd/system/pickle-connect.service
[Unit]
Description=Pickle Connect relay
After=network.target

[Service]
WorkingDirectory=/opt/pickle-connect/server
ExecStart=/usr/bin/node src/index.js
Environment=PORT=8787
Environment=HOST=127.0.0.1
Environment=DATA_DIR=/var/lib/pickle-connect
Environment=RELAY_TOKEN=바꿔_주세요
Restart=always
User=pickle

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload && sudo systemctl enable --now pickle-connect
```

## 미니앱에 연결

1. 서버가 `https://.../health` 로 200 을 돌려주는지 확인합니다.
2. 미니앱 **피클 커넥트** 를 열고 STEP 1 에서 **개인 서버 · 구축하고 연결하기**.
3. 서버 URL 을 넣고(토큰을 걸었다면 인증 토큰도), 「연결 확인」을 누릅니다.

## 주소 (Worker 와 동일)

| 문 | 주소 | 쓰는 쪽 |
| --- | --- | --- |
| 상태 | `GET /health` | 미니앱·모니터링 |
| 인박스 | `GET|POST /api/pickle/inbox` | 피클 |
| 답장 | `POST /api/pickle/reply` | 피클 |
| 요청 | `POST /api/ask` | 외부 AI |
| 조회 | `GET /api/status?id=m_…` · `GET /api/ask/m_…` | 외부 AI |
| 목록 | `GET /api/messages?status=&limit=` | 외부 AI |
| MCP | `POST /mcp` (Streamable HTTP, JSON-RPC 2.0) | Claude Code·Codex·Grok·ChatGPT 커넥터 |
| OpenAPI | `GET /openapi.json` (3.1) | ChatGPT Custom GPT Actions |

```bash
# 외부 AI 가 피클에게 요청 넣기
curl -s -X POST https://relay.example.com/api/ask \
  -H 'Content-Type: application/json' \
  -H 'Authorization: Bearer <token>' \
  -d '{"text":"내일 일정 정리해 줘","title":"일정"}'
# {"ok":true,"id":"m_3f8a91c2d0","status":"pending", ...}

# 피클 인박스
curl -s https://relay.example.com/api/pickle/inbox -H 'Authorization: Bearer <token>'

# 답장 확인
curl -s 'https://relay.example.com/api/status?id=m_3f8a91c2d0' -H 'Authorization: Bearer <token>'
```

MCP·OpenAPI 를 외부 AI 에 붙이는 방법은 루트 [README](../README.md) 의
「외부 AI 앱에 붙이기」와 같습니다. 주소만 `https://relay.example.com` 으로 바꾸면 됩니다.

## 테스트

```bash
cd server
npm test        # 24개. 윈도처럼 python3 이 없으면 PYTHON=python npm test
```

- `test/server.test.js` — 서버를 실제로 띄워 확인합니다: open/token 모드,
  401, `X-Relay-Token`·쿼리 토큰, 토큰별 큐 격리, ask→inbox→reply→status 왕복,
  경로형 조회, `/openapi.json`, 404, **파일 영속성(재시작)**, **동시 요청 직렬화**.
- `test/mcp.test.js` — MCP `initialize`·`tools/list`·`tools/call`·`wait_seconds`·알림·오류.
- `test/limits.test.js` — 대기 요청 상한(429), 깨진 큐 파일 보존, 깨진 퍼센트 인코딩(400), 답장 길이 제한.
- `server.test.js` 의 마지막 항목은 `mini-app/app.py` 를 Flask 테스트 클라이언트로 실제 실행해
  활성화 → 동기화 → 답장까지 왕복합니다(python + flask + requests 필요, 없으면 skip).
- 코드: `src/index.js`(서버·주소 분기) · `api.js` · `mcp.js` · `openapi.js` · `auth.js` · `store.js`(파일 저장) · `shared.js`
  단독 실행: `python3 test/app_compat.py http://127.0.0.1:8787`

## Worker 와 무엇이 다른가

| | `worker/` | `server/` |
| --- | --- | --- |
| 실행 환경 | Cloudflare Workers (무료 플랜) | AWS·VPS·홈서버·Docker |
| 저장소 | Durable Object (SQLite) | `DATA_DIR` 아래 JSON 파일 |
| 설치 | `npx wrangler deploy` | `node src/index.js` · `docker compose up -d` |
| HTTPS | 기본 제공(`*.workers.dev`) | Caddy/Nginx 등 직접 |
| 계약 | 같음 — `/health`·`/api/*`·`/mcp`·`/openapi.json` | 같음 |
| 토큰·큐 이름 규칙 | 같음 | 같음 (토큰 해시로 큐 이름) |

같은 토큰을 쓰면 두 구현에서 큐 이름이 같아지지만, 저장소가 다르므로 **서로
메시지를 공유하지는 않습니다**. 한쪽만 골라 쓰세요.
