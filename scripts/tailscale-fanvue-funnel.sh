#!/usr/bin/env bash
# Expose this machine's Fanvue/Telegram/WhatsApp backend to the public internet via Tailscale Funnel.
# Prerequisites: Tailscale installed, logged in, and Funnel allowed for this node (ACL / admin console).
# Docs: https://tailscale.com/kb/1247/funnel-serve-use-cases
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TS_BIN="$(bash "${SCRIPT_DIR}/tailscale-resolve-bin.sh")" || exit 1
echo "Using Tailscale CLI: ${TS_BIN}"

PORT=3000
if [[ -f .env ]]; then
  line="$(grep -E '^PORT=' .env 2>/dev/null | tail -1 || true)"
  if [[ -n "${line}" ]]; then
    PORT="${line#PORT=}"
    PORT="${PORT%\"}"
    PORT="${PORT#\"}"
    PORT="${PORT%\'}"
    PORT="${PORT#\'}"
  fi
fi

echo "Funnel target: http://127.0.0.1:${PORT} (from .env PORT= or default 3000)"

if ! curl -sf "http://127.0.0.1:${PORT}/health" >/dev/null 2>&1; then
  echo "WARNING: http://127.0.0.1:${PORT}/health did not respond."
  echo "  Start the backend first, e.g.:  screen -dmS fanvue-ai-backend zsh -lc 'cd \"$ROOT\" && node dist/server.js'"
  echo "  Or:  cd \"$ROOT\" && npm run start"
  echo "  Then:  curl -sS http://127.0.0.1:${PORT}/health"
  echo ""
fi

"${TS_BIN}" funnel --bg --yes "${PORT}"
echo ""
"${TS_BIN}" funnel status
