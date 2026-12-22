#!/bin/bash
# No -e on purpose: the monitor loop below has to survive service crashes.
set -uo pipefail

echo "╔════════════════════════════════════════════════════╗"
echo "║        Lidarr-Deemix container starting...         ║"
echo "╚════════════════════════════════════════════════════╝"
echo ""

# Default ports
export MITM_PORT=${MITM_PORT:-8080}
export PROXY_PORT=${PROXY_PORT:-7171}
# Extra mitmdump arguments, e.g. '--proxyauth user:pass'
MITM_EXTRA_ARGS=${MITM_EXTRA_ARGS:-}

if [ -n "${DEEMIX_ARL:-}" ]; then
    echo "ℹ️  DEEMIX_ARL is no longer used - please remove it, it gives access to your Deezer account."
    unset DEEMIX_ARL
fi

NODE_PID=""
MITM_PID=""

start_node() {
    node ./dist/index.js &
    NODE_PID=$!
}

start_mitm() {
    # allow-hosts matches against "host:port" (e.g. api.lidarr.audio:443);
    # everything else is passed through as a raw TCP tunnel.
    # shellcheck disable=SC2086
    mitmdump -s ./python/http-redirect-request.py \
        --set stream_large_bodies=10m \
        --listen-port "$MITM_PORT" \
        --allow-hosts "^(api\.lidarr\.audio|ws\.audioscrobbler\.com)(:\\d+)?$" \
        $MITM_EXTRA_ARGS &
    MITM_PID=$!
}

# Graceful shutdown
cleanup() {
    echo ""
    echo "Shutting down services..."
    [ -n "$NODE_PID" ] && kill "$NODE_PID" 2>/dev/null
    [ -n "$MITM_PID" ] && kill "$MITM_PID" 2>/dev/null
    wait $NODE_PID $MITM_PID 2>/dev/null
    echo "All services stopped."
    exit "${1:-0}"
}

trap cleanup SIGTERM SIGINT

cd /app || exit 1

# --- Node API server ---
echo "→ Starting NodeJS API server on port $PROXY_PORT..."
start_node

NODE_UP=false
for _ in $(seq 1 10); do
    if ! kill -0 "$NODE_PID" 2>/dev/null; then
        break
    fi
    if curl -sf "http://127.0.0.1:$PROXY_PORT/health" > /dev/null 2>&1; then
        NODE_UP=true
        break
    fi
    sleep 1
done
if [ "$NODE_UP" = true ]; then
    echo "  ✓ NodeJS API server is up"
else
    echo "  ✗ NodeJS API server failed to start!"
    cleanup 1
fi

# --- mitmproxy ---
echo "→ Starting mitmproxy on port $MITM_PORT..."
start_mitm
sleep 2

if kill -0 "$MITM_PID" 2>/dev/null; then
    echo "  ✓ mitmproxy is up"
else
    echo "  ✗ mitmproxy failed to start!"
    cleanup 1
fi

echo ""
echo "╔════════════════════════════════════════════════════╗"
echo "║             All services started!                  ║"
echo "╠════════════════════════════════════════════════════╣"
echo "║  Proxy port:     $MITM_PORT (external)              "
echo "║  API port:       $PROXY_PORT (internal)             "
echo "║                                                    ║"
echo "║  Configure Lidarr:                                 ║"
echo "║  → Settings → General → Use Proxy: ✓              ║"
echo "║  → Proxy Type: HTTP(S)                            ║"
echo "║  → Hostname: <container-ip>                       ║"
echo "║  → Port: $MITM_PORT                                 "
echo "║  → Certificate Validation: Disabled               ║"
echo "╚════════════════════════════════════════════════════╝"
echo ""

# Watch the processes
while true; do
    if ! kill -0 "$MITM_PID" 2>/dev/null; then
        echo "[$(date)] WARNING: mitmproxy crashed! Restarting..."
        start_mitm
    fi

    if ! kill -0 "$NODE_PID" 2>/dev/null; then
        echo "[$(date)] WARNING: NodeJS API server crashed! Restarting..."
        start_node
    fi

    # sleep in the background so SIGTERM is handled immediately instead
    # of after up to 10s (docker stop only grants a 10s grace period)
    sleep 10 &
    wait $!
done
