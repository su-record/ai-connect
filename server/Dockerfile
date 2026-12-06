# AI Connect relay server — plain Node.js
# No external npm packages, so it runs as-is without `npm install`.
FROM node:20-alpine

WORKDIR /app

# package.json is for reference (scripts, engines); only src is actually needed.
COPY package.json ./
COPY src ./src

ENV NODE_ENV=production \
    PORT=8787 \
    HOST=0.0.0.0 \
    DATA_DIR=/data

# Where the queues (JSON files) live. Mount it with docker run -v to keep them across restarts and redeploys.
VOLUME ["/data"]
EXPOSE 8787

# Check that the container itself is alive (uses node fetch, no external dependencies)
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8787)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "src/index.js"]
