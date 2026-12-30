# syntax=docker/dockerfile:1

# ---------- build the web client ----------
FROM node:22-alpine AS build
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY tsconfig.json vite.config.ts index.html ./
COPY public ./public
COPY src ./src
RUN npm run build

# ---------- runtime: API + Socket.IO + static client ----------
FROM node:22-alpine AS runtime
WORKDIR /app

ENV NODE_ENV=production \
    PORT=3000 \
    HOST=0.0.0.0 \
    DATA_DIR=/app/data \
    CLIPS_DIR=/app/clips

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

# ffmpeg is used to read clip audio for talk-part detection and to mix the MP4 dub download (no AI).
RUN apk add --no-cache ffmpeg

COPY server ./server
COPY clips ./clips
COPY --from=build /app/dist ./dist

# Writable folders for uploaded videos, community clips and the clips folder.
RUN mkdir -p /app/data /app/clips && chown -R node:node /app
USER node

EXPOSE 3000
VOLUME ["/app/data", "/app/clips"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/healthz').then((r) => { if (!r.ok) process.exit(1); }).catch(() => process.exit(1));"

CMD ["node", "server/index.js"]
