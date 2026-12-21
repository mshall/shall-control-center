#!/bin/bash
# Install the lightweight personal macOS app wrapper for the one local Shall runtime.
set -euo pipefail
SCRIPT_PATH="$0"
while [ -L "$SCRIPT_PATH" ]; do
  LINK_TARGET="$(readlink "$SCRIPT_PATH")" || {
    printf 'install-macos-app: cannot resolve installer symlink: %s\n' "$SCRIPT_PATH" >&2
    exit 1
  }
  case "$LINK_TARGET" in
    /*) SCRIPT_PATH="$LINK_TARGET" ;;
    *) SCRIPT_PATH="$(dirname "$SCRIPT_PATH")/$LINK_TARGET" ;;
  esac
done
SCRIPT_DIR="$(cd -P "$(dirname "$SCRIPT_PATH")" && pwd)" || {
  printf 'install-macos-app: cannot resolve installer directory.\n' >&2
  exit 1
}
ROOT="$(cd -P "$SCRIPT_DIR/.." && pwd)" || {
  printf 'install-macos-app: cannot resolve repository root.\n' >&2
  exit 1
}
usage() {
  printf 'usage: %s [--target <Applications directory>]\n' "$0"
}
die() {
  printf 'install-macos-app: %s\n' "$1" >&2
  exit 1
}

TARGET_ROOT=""
while [ $# -gt 0 ]; do
  case "$1" in
    --target)
      [ $# -ge 2 ] || die "--target needs a directory"
      [ -n "$2" ] || die "--target needs a non-empty directory"
      TARGET_ROOT="$2"
      shift 2
      ;;
    --target=*)
      TARGET_ROOT="${1#--target=}"
      [ -n "$TARGET_ROOT" ] || die "--target needs a non-empty directory"
      shift
      ;;
    -h | --help)
      usage
      exit 0
      ;;
    *)
      usage >&2
      exit 2
      ;;
  esac
done
if [ -z "$TARGET_ROOT" ]; then
  [ -n "${HOME:-}" ] || die "HOME is not set; pass --target <Applications directory>"
  TARGET_ROOT="$HOME/Applications"
fi
case "$TARGET_ROOT" in
  /*) ;;
  *) TARGET_ROOT="$(pwd -P)/$TARGET_ROOT" ;;
esac
if [ "$(/usr/bin/uname -s)" != "Darwin" ]; then die "This installer is for macOS only."; fi

SRC="$ROOT/packaging/macos/Shall Control Center.app"
[ -d "$SRC" ] || die "app template missing: $SRC"
[ -f "$SRC/Contents/Info.plist" ] || die "app template Info.plist missing: $SRC"
[ -f "$SRC/Contents/MacOS/Shall" ] || die "app template launcher missing: $SRC"
[ -f "$ROOT/scripts/shall.mjs" ] || die "runtime CLI missing: $ROOT/scripts/shall.mjs"

# Resolve Node with the caller's PATH, then pin commands to system paths.
NODE_BIN="$(command -v node)" || NODE_BIN=""
[ -n "$NODE_BIN" ] || die "node was not found on PATH"
case "$NODE_BIN" in
  /*) ;;
  *) NODE_BIN="$(cd -P "$(dirname "$NODE_BIN")" && pwd)/$(basename "$NODE_BIN")" ;;
esac
[ -f "$NODE_BIN" ] && [ -x "$NODE_BIN" ] || die "node is not an executable file: $NODE_BIN"
PATH="/usr/bin:/bin:/usr/sbin:/sbin"
export PATH
case "$ROOT$NODE_BIN" in
  *$'\n'* | *$'\r'*) die "repository and Node paths must not contain newlines" ;;
esac

PORT_VALUE="${SHALL_PORT:-3995}"
case "$PORT_VALUE" in
  '' | *[!0-9]*) die "SHALL_PORT must be an integer from 1 to 65535" ;;
esac
if [ "${#PORT_VALUE}" -gt 5 ] || [ "$((10#$PORT_VALUE))" -lt 1 ] || [ "$((10#$PORT_VALUE))" -gt 65535 ]; then
  die "SHALL_PORT must be an integer from 1 to 65535"
fi
PORT_VALUE="$((10#$PORT_VALUE))"

if ! mkdir -p "$TARGET_ROOT"; then die "cannot create target directory: $TARGET_ROOT"; fi
TARGET_ROOT="$(cd -P "$TARGET_ROOT" && pwd)" || die "cannot resolve target directory: $TARGET_ROOT"
APP="$TARGET_ROOT/Shall Control Center.app"
SRC_REAL="$(cd -P "$SRC" && pwd)" || die "cannot resolve app template: $SRC"
[ "$APP" != "$SRC_REAL" ] || die "refusing to install over the app template: $APP"

is_our_bundle() {
  local app="$1" plist identifier executable
  [ -d "$app" ] && [ ! -L "$app" ] || return 1
  plist="$app/Contents/Info.plist"
  [ -f "$plist" ] && [ ! -L "$plist" ] || return 1
  identifier="$(/usr/bin/plutil -extract CFBundleIdentifier raw -o - "$plist" 2>/dev/null)" || return 1
  executable="$(/usr/bin/plutil -extract CFBundleExecutable raw -o - "$plist" 2>/dev/null)" || return 1
  [ "$identifier" = "com.shall.controlcenter.personal" ] || return 1
  case "$executable" in
    Shall) [ -f "$app/Contents/MacOS/Shall" ] || return 1 ;;
    ShallHost) [ -f "$app/Contents/MacOS/ShallHost" ] || return 1 ;;
    *) return 1 ;;
  esac
  return 0
}

HAD_PREVIOUS=0
if [ -e "$APP" ] || [ -L "$APP" ]; then
  if [ -L "$APP" ] || [ ! -d "$APP" ] || ! is_our_bundle "$APP"; then
    die "refusing to replace an unrelated target: $APP"
  fi
  HAD_PREVIOUS=1
fi

# Stage inside the destination directory so the final rename is on one
# filesystem. Nothing in an existing target is touched until validation passes.
WORK_DIR="$(mktemp -d "$TARGET_ROOT/.shall-macos-install.XXXXXX")" || die "cannot create staging directory under $TARGET_ROOT"
cleanup() {
  if [ -n "${WORK_DIR:-}" ] && [ -d "$WORK_DIR" ]; then
    case "$WORK_DIR" in
      "$TARGET_ROOT"/.shall-macos-install.*) rm -rf -- "$WORK_DIR" ;;
      *) printf 'install-macos-app: refusing to clean unexpected staging path: %s\n' "$WORK_DIR" >&2 ;;
    esac
  fi
  if [ -n "${BACKUP:-}" ] && [ -e "$BACKUP" ] && [ ! -e "$APP" ]; then
    mv "$BACKUP" "$APP" || printf 'install-macos-app: automatic rollback failed; backup remains at %s\n' "$BACKUP" >&2
  fi
}
trap cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM
STAGE_APP="$WORK_DIR/Shall Control Center.app"
EXECUTABLE_NAME="Shall"
if [ -f "$ROOT/packaging/macos/native/ShallHost.swift" ] && [ -x "$ROOT/scripts/build-macos-native-host.sh" ]; then
  echo "Building native AppKit/WKWebView host (ad-hoc signed)..."
  /bin/bash "$ROOT/scripts/build-macos-native-host.sh" --output "$WORK_DIR/native-build" >/dev/null || die "native macOS host build failed"
  [ -d "$WORK_DIR/native-build/Shall Control Center.app" ] || die "native host build did not produce an app"
  mv "$WORK_DIR/native-build/Shall Control Center.app" "$STAGE_APP" || die "could not stage native host app"
  EXECUTABLE_NAME="ShallHost"
else
  cp -R "$SRC" "$STAGE_APP" || die "could not copy the app template into staging"
fi

chmod +x "$STAGE_APP/Contents/MacOS/$EXECUTABLE_NAME" || die "could not mark the staged launcher executable"
mkdir -p "$STAGE_APP/Contents/Resources" || die "could not create the staged Resources directory"
quote_config_value() {
  local value="$1" out="'" i=0 ch
  for ((i = 0; i < ${#value}; i++)); do
    ch="${value:i:1}"
    if [ "$ch" = "'" ]; then
      out+="'\\''"
    else
      out+="$ch"
    fi
  done
  out+="'"
  CONFIG_QUOTED="$out"
}
quote_config_value "$ROOT"
CONFIG_ROOT_LINE="$CONFIG_QUOTED"
quote_config_value "$NODE_BIN"
CONFIG_NODE_LINE="$CONFIG_QUOTED"
quote_config_value "$PORT_VALUE"
CONFIG_PORT_LINE="$CONFIG_QUOTED"
CONFIG_FILE="$STAGE_APP/Contents/Resources/runtime-config"
(
  umask 022
  printf 'SHALL_ROOT=%s\n' "$CONFIG_ROOT_LINE"
  printf 'SHALL_NODE_BIN=%s\n' "$CONFIG_NODE_LINE"
  printf 'SHALL_PORT=%s\n' "$CONFIG_PORT_LINE"
) > "$CONFIG_FILE" || die "could not write the staged runtime-config"
chmod 644 "$CONFIG_FILE" || die "could not make the staged runtime-config readable"
if [ "$EXECUTABLE_NAME" = "ShallHost" ]; then
  # The profile is added after the build script signs; re-sign the complete staged bundle.
  codesign --force --timestamp=none --sign - "$STAGE_APP" >/dev/null 2>&1 || die "could not ad-hoc sign the staged native app with its runtime profile"
fi

# Validate the complete staged bundle, including identity, before replacing.
/usr/bin/plutil -lint "$STAGE_APP/Contents/Info.plist" >/dev/null || die "staged Info.plist failed plutil -lint"
if [ "$EXECUTABLE_NAME" = "ShallHost" ]; then
  codesign --verify --deep --strict "$STAGE_APP" >/dev/null 2>&1 || die "staged native app failed codesign verification"
else
  /bin/bash -n "$STAGE_APP/Contents/MacOS/Shall" || die "staged launcher failed bash -n"
fi
[ -x "$STAGE_APP/Contents/MacOS/$EXECUTABLE_NAME" ] || die "staged launcher is not executable"
[ -f "$CONFIG_FILE" ] && [ -r "$CONFIG_FILE" ] || die "staged runtime-config is missing or unreadable"
is_our_bundle "$STAGE_APP" || die "staged bundle identity does not match Shall Control Center"

BACKUP=""
if [ "$HAD_PREVIOUS" -eq 1 ]; then
  BACKUP="$TARGET_ROOT/.Shall Control Center.app.backup-$(date +%Y%m%d-%H%M%S)-$$"
  BACKUP_COUNTER=1
  while [ -e "$BACKUP" ] || [ -L "$BACKUP" ]; do
    BACKUP="$TARGET_ROOT/.Shall Control Center.app.backup-$(date +%Y%m%d-%H%M%S)-$$-$BACKUP_COUNTER"
    BACKUP_COUNTER=$((BACKUP_COUNTER + 1))
  done
  mv "$APP" "$BACKUP" || die "could not move the previous bundle to a backup; nothing was replaced"
fi
if ! mv "$STAGE_APP" "$APP"; then
  if [ -n "$BACKUP" ] && [ -e "$BACKUP" ]; then
    mv "$BACKUP" "$APP" || die "install failed and rollback failed; backup remains at $BACKUP"
  fi
  die "could not move the staged bundle into place"
fi

# Post-move verification; restore the previous bundle if the installed copy is
# somehow incomplete.
if ! is_our_bundle "$APP" || [ ! -x "$APP/Contents/MacOS/$EXECUTABLE_NAME" ] || [ ! -r "$APP/Contents/Resources/runtime-config" ]; then
  mv "$APP" "$WORK_DIR/failed-install.app" || die "post-install validation failed; could not remove the broken install"
  if [ -n "$BACKUP" ] && [ -e "$BACKUP" ]; then
    mv "$BACKUP" "$APP" || die "post-install validation failed and rollback failed; backup remains at $BACKUP"
  fi
  die "post-install validation failed; the previous bundle was restored"
fi

printf 'Installed: %s\nRepository: %s\nNode: %s\nConfig: %s\n' "$APP" "$ROOT" "$NODE_BIN" "$APP/Contents/Resources/runtime-config"
if [ -n "$BACKUP" ]; then
  printf 'Backup: %s\n' "$BACKUP"
fi
printf 'Open: open "%s"\n' "$APP"
