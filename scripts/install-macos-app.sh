#!/bin/bash
# Install the lightweight personal macOS app wrapper for the one local Shall runtime.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TARGET_ROOT="${HOME}/Applications"
while [ $# -gt 0 ]; do
  case "$1" in
    --target) TARGET_ROOT="${2:?--target needs a directory}"; shift 2 ;;
    *) echo "usage: $0 [--target <Applications directory>]" >&2; exit 2 ;;
  esac
done
if [ "$(uname -s)" != "Darwin" ]; then echo "This installer is for macOS only." >&2; exit 1; fi
NODE_BIN="$(command -v node || true)"
if [ -z "$NODE_BIN" ]; then echo "node was not found on PATH" >&2; exit 1; fi
APP="$TARGET_ROOT/Shall Control Center.app"
SRC="$ROOT/packaging/macos/Shall Control Center.app"
if [ ! -d "$SRC" ]; then echo "app template missing: $SRC" >&2; exit 1; fi
mkdir -p "$TARGET_ROOT"
if [ -e "$APP" ]; then
  # Only replace our own previously installed bundle.
  if [ ! -f "$APP/Contents/MacOS/Shall" ]; then echo "refusing to replace an unrelated directory: $APP" >&2; exit 1; fi
  rm -rf "$APP"
fi
cp -R "$SRC" "$APP"
chmod +x "$APP/Contents/MacOS/Shall"
mkdir -p "$APP/Contents/Resources"
{
  printf 'SHALL_ROOT=%q\n' "$ROOT"
  printf 'SHALL_NODE_BIN=%q\n' "$NODE_BIN"
  printf 'SHALL_PORT=%q\n' "${SHALL_PORT:-3995}"
} > "$APP/Contents/Resources/runtime-config"
chmod 644 "$APP/Contents/Resources/runtime-config"
/usr/bin/plutil -lint "$APP/Contents/Info.plist" >/dev/null
bash -n "$APP/Contents/MacOS/Shall"
printf 'Installed: %s\nRepository: %s\nNode: %s\nOpen: open %q\n' "$APP" "$ROOT" "$NODE_BIN" "$APP"
