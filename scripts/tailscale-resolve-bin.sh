#!/usr/bin/env bash
# Print the tailscale CLI path to use on this machine.
#
# Homebrew's /opt/homebrew/bin/tailscale often cannot talk to the Tailscale GUI
# daemon (different IPC). Prefer the binary inside the real .app bundle.
#
# Override: TAILSCALE_BIN=/path/to/Tailscale
set -euo pipefail

if [[ -n "${TAILSCALE_BIN:-}" && -x "${TAILSCALE_BIN}" ]]; then
  printf '%s\n' "${TAILSCALE_BIN}"
  exit 0
fi

try_exe() {
  local exe="$1"
  [[ -n "${exe}" && -x "${exe}" ]] || return 1
  printf '%s\n' "${exe}"
  exit 0
}

# Bundled CLI next to a .app (Spotlight finds non-/Applications installs too)
if [[ "$(uname -s)" == "Darwin" ]] && command -v mdfind >/dev/null 2>&1; then
  while IFS= read -r app; do
    [[ -z "${app}" ]] && continue
    try_exe "${app}/Contents/MacOS/Tailscale" || true
  done < <(
    mdfind "kMDItemCFBundleIdentifier == 'io.tailscale.ipn.macsys' || kMDItemCFBundleIdentifier == 'io.tailscale.ipn.macos'" 2>/dev/null || true
  )
fi

for candidate in \
  "/Applications/Tailscale.app/Contents/MacOS/Tailscale" \
  "/Applications/Tailscale.localized/Tailscale.app/Contents/MacOS/Tailscale"
do
  try_exe "${candidate}" || true
done

if command -v tailscale >/dev/null 2>&1; then
  echo "note: using PATH tailscale (often Homebrew). If you see tailscaled.socket errors, install the macOS app from https://pkgs.tailscale.com/stable/#macos or set TAILSCALE_BIN to the app binary from: mdfind \"kMDItemCFBundleIdentifier == 'io.tailscale.ipn.macsys'\"" >&2
  command -v tailscale
  exit 0
fi

echo "tailscale: no CLI found. Install Tailscale for macOS or set TAILSCALE_BIN." >&2
exit 1
