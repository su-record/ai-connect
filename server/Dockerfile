# AI 커넥트 중계 서버 — 일반 Node.js
# 외부 npm 패키지가 없어서 `npm install` 없이 그대로 실행됩니다.
FROM node:20-alpine

WORKDIR /app

# package.json 은 참고용(스크립트·엔진 표기)이고, 실제로 필요한 건 src 하나입니다.
COPY package.json ./
COPY src ./src

ENV NODE_ENV=production \
    PORT=8787 \
    HOST=0.0.0.0 \
    DATA_DIR=/data

# 큐(JSON 파일)가 사는 곳. docker run -v 로 붙이면 재시작·재배포에도 남습니다.
VOLUME ["/data"]
EXPOSE 8787

# 컨테이너 자체가 살아 있는지 확인 (외부 의존성 없이 node fetch 사용)
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8787)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "src/index.js"]
