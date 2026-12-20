#!/usr/bin/env bash
# Vicena Bridge - Linux launcher
set -e
cd "$(dirname "$0")"

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js 20+ is required. Install it from https://nodejs.org"
  exit 1
fi

NODE_MAJOR=$(node -p "process.versions.node.split('.')[0]")
if [ "$NODE_MAJOR" -lt 20 ]; then
  echo "Node.js 20+ is required (found $NODE_MAJOR)."
  exit 1
fi

PORT="${VICENA_PORT:-8788}"
HOST="${VICENA_HOST:-127.0.0.1}"

echo "Starting Vicena Bridge..."
node src/server.js &
SERVER_PID=$!

for i in $(seq 1 30); do
  if curl -s "http://${HOST}:${PORT}/health" >/dev/null 2>&1; then
    break
  fi
  sleep 0.3
done

URL="http://${HOST}:${PORT}"
echo "Open the panel: ${URL}"
if command -v xdg-open >/dev/null 2>&1; then
  xdg-open "$URL" >/dev/null 2>&1 || true
fi

wait $SERVER_PID
