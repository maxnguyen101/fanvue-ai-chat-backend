#!/usr/bin/env bash
# Show Tailscale Funnel and Serve configuration for this node.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TS_BIN="$(bash "${SCRIPT_DIR}/tailscale-resolve-bin.sh")" || exit 1
echo "Using Tailscale CLI: ${TS_BIN}"
echo ""

echo "=== tailscale funnel status ==="
"${TS_BIN}" funnel status || true
echo ""
echo "=== tailscale serve status ==="
"${TS_BIN}" serve status || true
