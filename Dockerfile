# syntax=docker/dockerfile:1

# ==============================================================================
# Stage 1: Build frontend assets and install frozen production dependencies
# ==============================================================================
FROM oven/bun:1.4.5-slim AS builder

WORKDIR /app

COPY package.json bun.lock ./
RUN bun install --frozen-lockfile

COPY tsconfig.json vite.config.ts index.html ./
COPY public ./public
COPY src ./src
COPY server ./server
COPY server.ts ./
COPY plugins ./plugins

RUN bun run build \
    && rm -rf node_modules \
    && bun install --frozen-lockfile --production

# ==============================================================================
# Stage 2: Minimal non-root production runtime with FFmpeg/FFprobe
# ==============================================================================
FROM node:22-bookworm-slim AS runtime

# Security: server.ts refuses to start on HOST=0.0.0.0 unless STUDIO_ACCESS_TOKEN is set
# (or ALLOW_UNAUTHENTICATED_NETWORK_BIND=1 is explicitly provided for isolated testing).
# Example: docker run -e STUDIO_ACCESS_TOKEN="<strong-random-token>" -p 3000:3000 <image>
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000

RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg fonts-dejavu-core ca-certificates \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY --from=builder --chown=node:node /app/package.json ./package.json
COPY --from=builder --chown=node:node /app/node_modules ./node_modules
COPY --from=builder --chown=node:node /app/dist ./dist
COPY --from=builder --chown=node:node /app/public ./public
COPY --from=builder --chown=node:node /app/server ./server
COPY --from=builder --chown=node:node /app/server.ts ./server.ts
COPY --from=builder --chown=node:node /app/src ./src

RUN mkdir -p /app/.cache/media && chown -R node:node /app/.cache

USER node

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/api/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]

CMD ["node", "server.ts"]
