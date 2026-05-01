#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

echo "==> npm run build"
npm run build

echo "==> stop screen fanvue-ai-backend (ignore errors if none)"
screen -S fanvue-ai-backend -X quit 2>/dev/null || true
sleep 1

echo "==> start screen fanvue-ai-backend"
screen -dmS fanvue-ai-backend /bin/bash -c "cd \"$ROOT\" && exec node dist/server.js"

sleep 2

PORT=3000
if [[ -f .env ]]; then
  line="$(grep -E '^PORT=' .env 2>/dev/null | tail -1 || true)"
  if [[ -n "${line}" ]]; then
    PORT="${line#PORT=}"
    PORT="${PORT%\"}"
    PORT="${PORT#\"}"
  fi
fi

echo "==> curl http://127.0.0.1:${PORT}/health"
curl -sS "http://127.0.0.1:${PORT}/health"
echo ""
echo "==> curl http://127.0.0.1:${PORT}/health/deps"
curl -sS "http://127.0.0.1:${PORT}/health/deps"
echo ""
