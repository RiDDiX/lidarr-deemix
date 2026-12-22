# =============================================================================
#  Lidarr-Deemix - Multi-Stage Docker Build
# =============================================================================
# Pinned to the Alpine release on purpose: this also pins the apk versions of
# mitmproxy (Alpine 3.24 -> mitmproxy 11.0.x) and Node.js.

# =================
#  Stage 1: Builder
# =================
FROM alpine:3.24 AS builder

WORKDIR /app

RUN apk add --no-cache \
    nodejs \
    npm

# --- Node.js dependencies ---
COPY package.json package-lock.json ./
RUN npm ci

# --- TypeScript compilation ---
COPY tsconfig.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

# =================
#  Stage 2: Runtime
# =================
FROM alpine:3.24

ARG VERSION=3.0.0

LABEL org.opencontainers.image.title="Lidarr-Deemix"
LABEL org.opencontainers.image.description="Enrich Lidarr with Deezer metadata via proxy"
LABEL org.opencontainers.image.version="${VERSION}"
LABEL org.opencontainers.image.source="https://github.com/RiDDiX/lidarr-deemix"
LABEL org.opencontainers.image.licenses="MIT"

WORKDIR /app

RUN apk add --no-cache \
    bash \
    curl \
    nodejs \
    mitmproxy

# Copy Node modules from builder
COPY --from=builder /app/node_modules ./node_modules

# Copy compiled JavaScript
COPY --from=builder /app/dist ./dist

# Copy mitmproxy addon
COPY python/http-redirect-request.py ./python/

COPY package.json ./
COPY --chmod=755 run.sh ./

# mitmproxy writes its CA to the home directory
RUN adduser -D app
USER app

# Environment defaults
ENV MITM_PORT=8080 \
    PROXY_PORT=7171 \
    LOG_LEVEL=info \
    NODE_ENV=production

# Expose proxy port (mitmproxy)
EXPOSE 8080

# Health check (check NodeJS API server; follows PROXY_PORT overrides)
HEALTHCHECK --interval=30s --timeout=10s --start-period=40s --retries=3 \
    CMD curl -sf "http://127.0.0.1:${PROXY_PORT:-7171}/health" || exit 1

# Start application
CMD ["/app/run.sh"]
