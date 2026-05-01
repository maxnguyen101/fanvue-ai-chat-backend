#!/usr/bin/env bash
# Remove Funnel configuration from this node (stop exposing local ports to the internet).
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TS_BIN="$(bash "${SCRIPT_DIR}/tailscale-resolve-bin.sh")" || exit 1
echo "Using Tailscale CLI: ${TS_BIN}"

"${TS_BIN}" funnel reset
echo "Funnel config cleared."
"${TS_BIN}" funnel status || true
