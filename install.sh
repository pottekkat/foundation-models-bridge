#!/bin/sh
# Installs the latest Foundation Models Bridge release:
#
#   curl -fsSL https://raw.githubusercontent.com/pottekkat/foundation-models-bridge/main/install.sh | sh
#
# The app isn't notarized. Files downloaded with curl don't get the quarantine
# flag that makes Gatekeeper block an app, so the app opens without a warning.
#
# Set INSTALL_DIR to install somewhere other than /Applications, and
# NO_OPEN=1 to skip opening the app afterwards.

set -eu

APP="Foundation Models Bridge.app"
URL="https://github.com/pottekkat/foundation-models-bridge/releases/latest/download"

fail() {
  echo "Error: $1" >&2
  exit 1
}

[ "$(uname -s)" = "Darwin" ] || fail "Foundation Models Bridge runs only on macOS."
[ "$(uname -m)" = "arm64" ] || fail "Foundation Models Bridge needs a Mac with Apple silicon."

version=$(sw_vers -productVersion)
major=${version%%.*}
minor=$(echo "$version" | cut -d. -f2)
if [ "$major" -lt 26 ] || { [ "$major" -eq 26 ] && [ "${minor:-0}" -lt 4 ]; }; then
  fail "Foundation Models Bridge needs macOS 26.4 or later. This Mac has $version."
fi

if [ -z "${INSTALL_DIR:-}" ]; then
  if [ -w /Applications ]; then
    INSTALL_DIR=/Applications
  else
    INSTALL_DIR="$HOME/Applications"
  fi
fi
mkdir -p "$INSTALL_DIR"

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

echo "Downloading Foundation Models Bridge..."
curl -fsSL -o "$tmp/FoundationModelsBridge.zip" "$URL/FoundationModelsBridge.zip"
curl -fsSL -o "$tmp/FoundationModelsBridge.zip.sha256" "$URL/FoundationModelsBridge.zip.sha256"
(cd "$tmp" && shasum -a 256 -c -s FoundationModelsBridge.zip.sha256) ||
  fail "The download doesn't match its checksum."

ditto -x -k "$tmp/FoundationModelsBridge.zip" "$tmp/unzipped"
[ -d "$tmp/unzipped/$APP" ] || fail "The download doesn't contain $APP."

# Quit a running copy before replacing it.
pkill -f "$APP/Contents/MacOS/Foundation Models Bridge" 2>/dev/null || true

rm -rf "${INSTALL_DIR:?}/$APP"
ditto "$tmp/unzipped/$APP" "$INSTALL_DIR/$APP"
xattr -dr com.apple.quarantine "$INSTALL_DIR/$APP" 2>/dev/null || true

echo "Installed $INSTALL_DIR/$APP"

if [ -z "${NO_OPEN:-}" ]; then
  open "$INSTALL_DIR/$APP"
else
  echo "Open the app once so it can register with your browsers."
fi
