#!/usr/bin/env bash
set -euo pipefail

REPO_URL="${ALMA_MAGPIE_REPO_URL:-https://github.com/KOP-XIAO/alma-magpie-bridge.git}"
INSTALL_DIR="${ALMA_MAGPIE_INSTALL_DIR:-$HOME/.local/share/alma-magpie-bridge}"
BIN_DIR="${HOME}/.local/bin"
HERDR_MOD_REPO="${HERDR_MAGPIE_REPO:-dorokuma/herdr-magpie}"
HERDR_MOD_REF="${HERDR_MAGPIE_REF:-latest}"

need_cmd() {
  if ! command -v "$1" >/dev/null 2>&1; then
    echo "Missing required command: $1" >&2
    exit 1
  fi
}

need_cmd git
need_cmd node
need_cmd curl
need_cmd tar

NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
if [ "${NODE_MAJOR:-0}" -lt 20 ]; then
  echo "Node.js >= 20 is required (found $(node -v))." >&2
  exit 1
fi

if [ "$(uname -s)" = "Darwin" ]; then
  if ! xcrun --find swiftc >/dev/null 2>&1; then
    echo "Warning: Xcode Command Line Tools (swiftc) not found." >&2
    echo "The native Magpie menu and floating window require \`xcode-select --install\`." >&2
  fi
fi

mkdir -p "$(dirname "$INSTALL_DIR")" "$BIN_DIR"

if [ -d "$INSTALL_DIR/.git" ]; then
  echo "Updating alma-magpie-bridge in $INSTALL_DIR..."
  git -C "$INSTALL_DIR" pull --ff-only
else
  echo "Cloning alma-magpie-bridge into $INSTALL_DIR..."
  git clone --depth 1 "$REPO_URL" "$INSTALL_DIR"
fi

chmod +x "$INSTALL_DIR/bin/alma-magpie.mjs"
ln -sf "$INSTALL_DIR/bin/alma-magpie.mjs" "$BIN_DIR/alma-magpie"

DEFAULT_MOD_MAIN="${HERDR_APP_HOME:-$HOME/.config/herdr-app}/mods/routing/main.js"
if [ ! -f "$DEFAULT_MOD_MAIN" ]; then
  echo "Syncing herdr-magpie (${HERDR_MOD_REPO}@${HERDR_MOD_REF})..."
  "$BIN_DIR/alma-magpie" sync-mod --repo "$HERDR_MOD_REPO" --ref "$HERDR_MOD_REF"
else
  echo "Found existing herdr-magpie at: $DEFAULT_MOD_MAIN"
fi

if [ "$(uname -s)" = "Darwin" ]; then
  "$BIN_DIR/alma-magpie" install-plugin --github
fi

CLI_CMD="alma-magpie"
echo ""
echo "Installed CLI: $BIN_DIR/alma-magpie"
if ! printf '%s\n' ":$PATH:" | grep -q ":$BIN_DIR:"; then
  CLI_CMD="$BIN_DIR/alma-magpie"
  echo "Note: add $BIN_DIR to your PATH (e.g. export PATH=\"\$HOME/.local/bin:\$PATH\")"
fi
echo ""
echo "Next steps:"
echo "  1. Enable background LaunchAgent: $CLI_CMD install-service"
echo "  2. Verify setup anytime:          $CLI_CMD doctor"
echo "  3. Click Magpie in Alma’s status bar and choose Sidebar or Floating Window, or run:"
echo "       $CLI_CMD open   # Dock in Alma Browser panel"
echo "       $CLI_CMD pip    # Open independent floating window"
