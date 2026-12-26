#!/bin/bash
# Install the lightweight personal macOS app wrapper for the one local Vanthor runtime.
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
HELPER="$ROOT/scripts/local/deploy-macos-dev-helpers.mjs"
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

# Canonical product bundle. The legacy installed filename is accepted only as a
# migration alias: it is moved to a hidden backup and replaced by Vanthor.app.
APP_FILE_NAME="Vanthor.app"
LEGACY_APP_FILE_NAME="Shall Control Center.app"
SRC="$ROOT/packaging/macos/$APP_FILE_NAME"
[ -d "$SRC" ] || die "app template missing: $SRC"
[ -f "$SRC/Contents/Info.plist" ] || die "app template Info.plist missing: $SRC"
[ -f "$SRC/Contents/MacOS/Shall" ] || die "app template launcher missing: $SRC"
[ -f "$ROOT/scripts/shall.mjs" ] || die "runtime CLI missing: $ROOT/scripts/shall.mjs"
[ -f "$HELPER" ] || die "installer migration helper missing: $HELPER"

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
APP="$TARGET_ROOT/$APP_FILE_NAME"
LEGACY_APP="$TARGET_ROOT/$LEGACY_APP_FILE_NAME"
SRC_REAL="$(cd -P "$SRC" && pwd)" || die "cannot resolve app template: $SRC"
[ "$APP" != "$SRC_REAL" ] || die "refusing to install over the app template: $APP"

# The stable runtime uses the checkout root as SHALL_ROOT. A previous bundle
# (legacy or canonical) may have been packaged with a bundled runtime root
# instead, leaving run/local-runtime.json pointing at the retired bundle path.
# Resolve the runtime state directory exactly like scripts/shall.mjs does:
# VANTHOR_STATE_DIR/SHALL_STATE_DIR > explicit data dir > platform default.
STATE_DIR_VALUE="${VANTHOR_STATE_DIR:-${SHALL_STATE_DIR:-}}"
if [ -z "$STATE_DIR_VALUE" ]; then
  STATE_DIR_VALUE="${VANTHOR_DATA_DIR:-${SHALL_DATA_DIR:-}}"
fi
if [ -n "$STATE_DIR_VALUE" ]; then
  case "$STATE_DIR_VALUE" in
    /*) ;;
    *) STATE_DIR_VALUE="$(pwd -P)/$STATE_DIR_VALUE" ;;
  esac
  STATE_ROOT_PATH="$STATE_DIR_VALUE"
else
  [ -n "${HOME:-}" ] || die "HOME is not set; cannot resolve the runtime state directory"
  # Keep the stable compatibility profile name as data (the persisted state
  # directory name is intentionally not renamed with the product).
  STATE_PROFILE="$(/usr/bin/printf '%s-%s-%s' 'shall' 'control' 'center')"
  STATE_ROOT_PATH="$HOME/Library/Application Support/$STATE_PROFILE"
fi
RUN_JSON_PATH="$STATE_ROOT_PATH/run/local-runtime.json"
RUN_PID_QUARANTINE_DIR="$STATE_ROOT_PATH/migration-backups"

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

HAD_CANONICAL=0
HAD_LEGACY=0
if [ -e "$APP" ] || [ -L "$APP" ]; then
  if [ -L "$APP" ] || [ ! -d "$APP" ] || ! is_our_bundle "$APP"; then
    die "refusing to replace an unrelated target: $APP"
  fi
  HAD_CANONICAL=1
fi
if [ -e "$LEGACY_APP" ] || [ -L "$LEGACY_APP" ]; then
  if [ -L "$LEGACY_APP" ] || [ ! -d "$LEGACY_APP" ] || ! is_our_bundle "$LEGACY_APP"; then
    die "refusing to replace an unrelated legacy target: $LEGACY_APP"
  fi
  HAD_LEGACY=1
fi

# Stage inside the destination directory so the final rename is on one
# filesystem. Nothing in an existing target is touched until validation passes.
WORK_DIR="$(mktemp -d "$TARGET_ROOT/.shall-macos-install.XXXXXX")" || die "cannot create staging directory under $TARGET_ROOT"
cleanup() {
  local status=$?
  if [ -n "${WORK_DIR:-}" ] && [ -d "$WORK_DIR" ]; then
    case "$WORK_DIR" in
      "$TARGET_ROOT"/.shall-macos-install.*) rm -rf -- "$WORK_DIR" ;;
      *) printf 'install-macos-app: refusing to clean unexpected staging path: %s\n' "$WORK_DIR" >&2 ;;
    esac
  fi
  # On success, hidden backups intentionally stay behind for manual rollback
  # (and the legacy filename intentionally stays absent). Only a failed install
  # restores the previous bundle(s) to their original paths.
  if [ "$status" -ne 0 ]; then
    if [ -n "${BACKUP_CANONICAL:-}" ] && [ -e "$BACKUP_CANONICAL" ] && [ ! -e "$APP" ]; then
      mv "$BACKUP_CANONICAL" "$APP" || printf 'install-macos-app: automatic rollback failed; backup remains at %s\n' "$BACKUP_CANONICAL" >&2
    fi
    if [ -n "${BACKUP_LEGACY:-}" ] && [ -e "$BACKUP_LEGACY" ] && [ ! -e "$LEGACY_APP" ]; then
      mv "$BACKUP_LEGACY" "$LEGACY_APP" || printf 'install-macos-app: automatic rollback failed; legacy backup remains at %s\n' "$BACKUP_LEGACY" >&2
    fi
  fi
}
trap cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM
STAGE_APP="$WORK_DIR/$APP_FILE_NAME"
EXECUTABLE_NAME="Shall"
if [ -f "$ROOT/packaging/macos/native/ShallHost.swift" ] && [ -x "$ROOT/scripts/build-macos-native-host.sh" ]; then
  echo "Building native AppKit/WKWebView host (ad-hoc signed)..."
  /bin/bash "$ROOT/scripts/build-macos-native-host.sh" --output "$WORK_DIR/native-build" >/dev/null || die "native macOS host build failed"
  [ -d "$WORK_DIR/native-build/$APP_FILE_NAME" ] || die "native host build did not produce an app"
  mv "$WORK_DIR/native-build/$APP_FILE_NAME" "$STAGE_APP" || die "could not stage native host app"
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
is_our_bundle "$STAGE_APP" || die "staged bundle identity does not match Vanthor"

BACKUP_CANONICAL=""
BACKUP_LEGACY=""
unique_backup_path() {
  local base="$TARGET_ROOT/.$1.backup-$(date +%Y%m%d-%H%M%S)-$$" counter=1 candidate
  candidate="$base"
  while [ -e "$candidate" ] || [ -L "$candidate" ]; do
    candidate="$base-$counter"
    counter=$((counter + 1))
  done
  BACKUP_PATH="$candidate"
}
if [ "$HAD_CANONICAL" -eq 1 ]; then
  unique_backup_path "$APP_FILE_NAME"
  BACKUP_CANONICAL="$BACKUP_PATH"
fi
if [ "$HAD_LEGACY" -eq 1 ]; then
  unique_backup_path "$LEGACY_APP_FILE_NAME"
  BACKUP_LEGACY="$BACKUP_PATH"
fi

# Before any bundle is moved aside, retire a validated stale run PID record that
# names a previous installed bundle's bundled-runtime root (or the canonical
# bundle root of a DMG-packaged previous install). The new stable app starts
# from the checkout root; leaving the old root in the PID record would make
# scripts/shall.mjs refuse to start. The helper fails closed for invalid
# metadata, a live recorded PID, or a still-answering recorded port; a record
# that already names this checkout root is left for the CLI's own stale-PID
# replacement. Quarantined records are kept as evidence, never deleted.
if [ -e "$RUN_JSON_PATH" ] || [ -L "$RUN_JSON_PATH" ]; then
  RETIRE_LABEL="stable-install-$(date +%Y%m%d-%H%M%S)-$$"
  if ! RUN_PID_JSON="$("$NODE_BIN" "$HELPER" retire-stale-run-pid --run-json "$RUN_JSON_PATH" --owned-root "$LEGACY_APP/Contents/Resources/runtime" --owned-root "$APP/Contents/Resources/runtime" --keep-root "$ROOT" --quarantine-dir "$RUN_PID_QUARANTINE_DIR" --label "$RETIRE_LABEL")"; then
    die "refusing to migrate while the previous runtime PID record cannot be retired safely; quit the old app, inspect $RUN_JSON_PATH, and retry (nothing was replaced)"
  fi
  RUN_PID_ACTION="$("$NODE_BIN" -e 'const r=JSON.parse(process.argv[1]); process.stdout.write(String(r.action ?? ""));' "$RUN_PID_JSON")" || die "could not read the run PID migration result"
  if [ "$RUN_PID_ACTION" = "retired" ]; then
    RUN_PID_RETIRED_TO="$("$NODE_BIN" -e 'const r=JSON.parse(process.argv[1]); process.stdout.write(String(r.retiredTo ?? ""));' "$RUN_PID_JSON")" || die "could not read the retired run PID record path"
    RUN_PID_RECORDED_ROOT="$("$NODE_BIN" -e 'const r=JSON.parse(process.argv[1]); process.stdout.write(String(r.recordedRoot ?? ""));' "$RUN_PID_JSON")" || die "could not read the retired run PID record root"
    RUN_PID_RECORDED_PID="$("$NODE_BIN" -e 'const r=JSON.parse(process.argv[1]); process.stdout.write(String(r.recordedPid ?? ""));' "$RUN_PID_JSON")" || die "could not read the retired run PID record pid"
    printf 'Retired stale runtime PID record: %s -> %s (recorded root %s; pid %s not running; recorded port closed)\n' "$RUN_JSON_PATH" "$RUN_PID_RETIRED_TO" "$RUN_PID_RECORDED_ROOT" "$RUN_PID_RECORDED_PID"
  fi
fi
if [ "$HAD_CANONICAL" -eq 1 ]; then
  mv "$APP" "$BACKUP_CANONICAL" || die "could not move the previous bundle to a backup; nothing was replaced"
fi
if [ "$HAD_LEGACY" -eq 1 ]; then
  if ! mv "$LEGACY_APP" "$BACKUP_LEGACY"; then
    # The EXIT trap restores the canonical backup moved above, if any.
    die "could not move the legacy bundle to a backup; nothing was replaced"
  fi
fi
if ! mv "$STAGE_APP" "$APP"; then
  # The EXIT trap restores every previous bundle that was moved aside.
  die "could not move the staged bundle into place"
fi

# Post-move verification; restore the previous bundle(s) if the installed copy is
# somehow incomplete. The EXIT trap performs the restore from the named backups.
if ! is_our_bundle "$APP" || [ ! -x "$APP/Contents/MacOS/$EXECUTABLE_NAME" ] || [ ! -r "$APP/Contents/Resources/runtime-config" ]; then
  mv "$APP" "$WORK_DIR/failed-install.app" || die "post-install validation failed; could not remove the broken install"
  # Remove the broken target so the EXIT trap restores the previous bundle(s);
  # restoring immediately also gives an accurate diagnostic below.
  if [ -n "$BACKUP_CANONICAL" ] && [ -e "$BACKUP_CANONICAL" ]; then
    mv "$BACKUP_CANONICAL" "$APP" || die "post-install validation failed and rollback failed; backup remains at $BACKUP_CANONICAL"
    BACKUP_CANONICAL=""
  fi
  if [ -n "$BACKUP_LEGACY" ] && [ -e "$BACKUP_LEGACY" ]; then
    mv "$BACKUP_LEGACY" "$LEGACY_APP" || die "post-install validation failed and legacy rollback failed; backup remains at $BACKUP_LEGACY"
    BACKUP_LEGACY=""
  fi
  die "post-install validation failed; the previous bundle was restored"
fi

printf 'Installed: %s\nRepository: %s\nNode: %s\nConfig: %s\n' "$APP" "$ROOT" "$NODE_BIN" "$APP/Contents/Resources/runtime-config"
if [ -n "$BACKUP_CANONICAL" ]; then
  printf 'Backup: %s\n' "$BACKUP_CANONICAL"
fi
if [ -n "$BACKUP_LEGACY" ]; then
  printf 'Legacy backup: %s\n' "$BACKUP_LEGACY"
  printf 'Migrated legacy bundle: %s -> %s (data directories untouched)\n' "$LEGACY_APP" "$BACKUP_LEGACY"
fi
printf 'Open: open "%s"\n' "$APP"
