# syntax=docker/dockerfile:1
#
# Follows the homelab container contract (homelab services/_template/Dockerfile):
#   1. Listen on $PORT.
#   2. /healthz returns 2xx only when the app can serve.
#   3. Run as non-root uid 1000 (the NAS appdata directory is owned by uid 1000).
#   4. Write nothing outside /tmp and the /data volume, so the stack can run read_only.

FROM docker.io/library/node:22-alpine AS build
WORKDIR /src
# Dependencies first, so a source-only change does not reinstall them.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY server.js ./
COPY src ./src
COPY public ./public
COPY packs ./packs


FROM docker.io/library/node:22-alpine
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8080 \
    DATA_DIR=/data \
    HEALTH_PATH=/healthz
WORKDIR /app
COPY --from=build --chown=node:node /src /app
RUN mkdir -p /data && chown node:node /data
VOLUME ["/data"]

# busybox wget ships with alpine, so the healthcheck needs no extra layer.
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD wget -qO- "http://127.0.0.1:${PORT}${HEALTH_PATH}" >/dev/null 2>&1 || exit 1

EXPOSE 8080
USER node
CMD ["node", "server.js"]
