# The server only. The web app is hosted separately (retailo-web) and talks to this server.
FROM oven/bun:1.4.3
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production
COPY . ./
ENV NODE_ENV=production PORT=3000 WEB_DIR= UPLOAD_DIR=/data/uploads
EXPOSE 3000
CMD ["bun", "run", "index.ts"]
