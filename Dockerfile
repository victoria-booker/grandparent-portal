# Grandparent Portal: standalone container image.
# All persistent data (SQLite database and media) lives in /data, which must be a mounted volume.

# --- Build: install dependencies, type-check and bundle the frontend ---
FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build && npm prune --omit=dev

# --- Runtime ---
FROM node:24-bookworm-slim

# ffmpeg/ffprobe (libx264 + AAC) compress oversized Special Delivery videos.
# curl serves the container health check; tini forwards stop signals so the server shuts down promptly.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg curl tini \
 && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production \
    BOOKERS_HOST=0.0.0.0 \
    PORT=4173 \
    BOOKERS_HTTPS=1 \
    BOOKERS_PHOTO_DB=/data/photos.sqlite

WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/server ./server

# A new named volume copies this ownership, so the unprivileged node user (uid 1000) can write to it.
RUN mkdir -p /data && chown node:node /data
USER node

EXPOSE 4173
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD curl -fsS "http://127.0.0.1:${PORT}/health" || exit 1

ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "server/start.mjs"]
