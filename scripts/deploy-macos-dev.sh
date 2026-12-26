#!/bin/bash
# VANTHOR-ABOUT-DEPLOY — local-only, guarded deployment of the Development
# channel app (Vanthor Dev) from a clean, committed checkout.
#
# This is the permanent safe local deployment rule for the actual app:
#   1. clean committed tree + matching local L4 evidence (or a loud skip)
#   2. build the staging development package (no DMG) from HEAD
#   3. verify manifest + package-info.json + Info.plist against HEAD
#   4. refuse while a prompt run is active or a child model process is alive
#   5. back up old app + runtime database + runtime config + Dock prefs
#   6. stop the verified old host/runtime gracefully (SIGTERM, --restart)
#   7. retire a stale run/local-runtime.json whose validated schema-1 metadata
#      names the retired legacy app runtime root (only when its recorded PID is
#      dead and its recorded port is closed); otherwise fail closed. The stale
#      record is quarantined in the deploy backup directory.
#   8. replace ~/Applications/Vanthor Dev.app by rename in the same directory;
#      a legacy ~/Applications/Shall Control Center Dev.app is preserved as a
#      hidden backup and replaced by the canonical bundle, keeping the bundle
#      id and the runtime profile/data/log directories
#   9. register with LaunchServices, update the Dock tile file-label
#  10. relaunch with `open`, wait for loopback health (app/version) and the
#      "/" title, verify the installed package-info.json still names HEAD
#  11. roll the old app back on any post-replacement failure; rollback also
#      retires a run PID record written by the failed new app for the new root
#      (again only when its PID is dead and its port is closed) so the restored
#      old bundle can start
#
# Local only: loopback HTTP + local git/plutil/sqlite3. No network, no push,
# no credentials/Keychain/OAuth, no signing identity change, no real-data
# access beyond aggregate read-only prompt_runs counts.
set -euo pipefail

SCRIPT_PATH="$0"
while [ -L "$SCRIPT_PATH" ]; do
  LINK_TARGET="$(readlink "$SCRIPT_PATH" 2>/dev/null)" || break
  case "$LINK_TARGET" in
    /*) SCRIPT_PATH="$LINK_TARGET" ;;
    *) SCRIPT_PATH="$(dirname "$SCRIPT_PATH")/$LINK_TARGET" ;;
  esac
done
SCRIPT_DIR="$(cd -P "$(dirname "$SCRIPT_PATH")" && pwd)"
ROOT="$(cd -P "$SCRIPT_DIR/.." && pwd)"
HELPER="$ROOT/scripts/local/deploy-macos-dev-helpers.mjs"
PACKAGE_SCRIPT="$ROOT/scripts/package-macos-dmg.sh"

APP_NAME="Vanthor Dev"
BUNDLE_ID="com.shall.controlcenter.dev"
PROFILE_NAME="shall-control-center-dev"
APP_FILE_NAME="Vanthor Dev.app"
LEGACY_APP_FILE_NAME="Shall Control Center Dev.app"
LEGACY_APP_NAME="Shall Control Center Dev"
DOCK_LABEL="Vanthor Dev"

usage() {
  cat <<'EOF'
Usage: scripts/deploy-macos-dev.sh [options]

Safely build and install the Development channel (Vanthor Dev) at
~/Applications/Vanthor Dev.app. Bundle id (com.shall.controlcenter.dev), runtime
profile, data and log directories are preserved.

Migration: if only the legacy installed bundle
~/Applications/Shall Control Center Dev.app exists, it is stopped (with
--restart) and moved to a hidden .Shall Control Center Dev.app.backup-* entry in
the same directory, then the canonical Vanthor Dev.app is installed. A failed
deployment restores the legacy bundle at its original path. Old legacy health
labels (Shall Control Center Dev) and old process paths are accepted only while
migrating; new packages always report Vanthor Dev.
Because the renamed bundle has a new bundled-runtime root, a validated stale
run/local-runtime.json left behind by the stopped previous app is moved to the
deploy backup directory before the swap; its recorded PID must be dead and its
recorded port closed. Records that are invalid, belong to another root, or
still have a live/answering process fail closed without being deleted.

Guards (all refuse before anything is replaced):
  - a dirty/untracked worktree is always refused (there is no --allow-dirty)
  - local L4 evidence is required unless --skip-l4-check is passed explicitly
  - an active prompt run (prompt_runs.status = 'running'), a child model
    process, or a port answered by another app refuses the deployment
  - a running Vanthor Dev is only stopped when --restart is passed

Options:
  --l4-log <file>      Local L4 evidence log. Must contain "[L4] PASSED
                       (verified)" and the deployed commit SHA (for example
                       "sha=<40-hex>" on the marker line, or the full SHA
                       elsewhere in the log).
  --sha <sha>          Optional expected commit; must resolve to HEAD.
  --skip-l4-check      Deploy without L4 evidence. Prints a clear warning.
  --restart            Required while Vanthor Dev is running: authorises
                       SIGTERM of the verified old host/runtime, then relaunch.
  --dry-run            Validate preconditions and print the plan. Writes
                       nothing, builds nothing, signals no process, launches
                       nothing.
  --target-root <dir>  Applications directory (default: ~/Applications).
  --state-root <dir>   Channel state directory
                       (default: ~/Library/Application Support/<profile>).
  --port <n>           Development loopback port (default: 3996).
  --build <n>          CFBundleVersion integer (default: 301).
  --version <x.y.z>    Optional explicit version (must match runtime sources).
  --node <path>        Node binary to bundle (default: node on PATH).
  --dock-plist <path>  Dock preferences path for the tile file-label rewrite
                       (default: ~/Library/Preferences/com.apple.dock.plist).
  --health-timeout <s> Seconds to wait for health + title (default: 60).
  --stop-timeout <s>   Seconds to wait for graceful SIGTERM exit (default: 20).
  --keep-stage         Keep the temporary staging/work directories.
  -h, --help           Show this help.

Deployment command (development channel, local only):
  scripts/deploy-macos-dev.sh --l4-log ~/dev-l4.log --restart

The only network calls are loopback health (127.0.0.1:<port>) and the loopback
"/" title check. No push/PR/merge/fetch, no credentials/Keychain/OAuth, no
signing identity change, no paid signing/notarization.
EOF
}

die() {
  printf 'deploy-macos-dev: %s\n' "$1" >&2
  exit 1
}
say() {
  printf 'deploy-macos-dev: %s\n' "$1" >&2
}
warn() {
  printf 'deploy-macos-dev: WARNING: %s\n' "$1" >&2
}

TARGET_ROOT=""
STATE_ROOT=""
PORT="3996"
BUILD="301"
VERSION=""
BUNDLE_NODE=""
L4_LOG=""
EXPECT_SHA=""
SKIP_L4=0
RESTART=0
DRY_RUN=0
KEEP_STAGE=0
DOCK_PLIST=""
HEALTH_TIMEOUT="60"
STOP_TIMEOUT="20"

while [ "$#" -gt 0 ]; do
  case "$1" in
    --target-root)
      [ "$#" -ge 2 ] || die "--target-root needs a directory"
      TARGET_ROOT="$2"; shift 2 ;;
    --target-root=*) TARGET_ROOT="${1#--target-root=}"; shift ;;
    --state-root)
      [ "$#" -ge 2 ] || die "--state-root needs a directory"
      STATE_ROOT="$2"; shift 2 ;;
    --state-root=*) STATE_ROOT="${1#--state-root=}"; shift ;;
    --port)
      [ "$#" -ge 2 ] || die "--port needs a value"
      PORT="$2"; shift 2 ;;
    --port=*) PORT="${1#--port=}"; shift ;;
    --build)
      [ "$#" -ge 2 ] || die "--build needs a value"
      BUILD="$2"; shift 2 ;;
    --build=*) BUILD="${1#--build=}"; shift ;;
    --version)
      [ "$#" -ge 2 ] || die "--version needs a value"
      VERSION="$2"; shift 2 ;;
    --version=*) VERSION="${1#--version=}"; shift ;;
    --node)
      [ "$#" -ge 2 ] || die "--node needs a path"
      BUNDLE_NODE="$2"; shift 2 ;;
    --node=*) BUNDLE_NODE="${1#--node=}"; shift ;;
    --l4-log)
      [ "$#" -ge 2 ] || die "--l4-log needs a file"
      L4_LOG="$2"; shift 2 ;;
    --l4-log=*) L4_LOG="${1#--l4-log=}"; shift ;;
    --sha)
      [ "$#" -ge 2 ] || die "--sha needs a commit SHA"
      EXPECT_SHA="$2"; shift 2 ;;
    --sha=*) EXPECT_SHA="${1#--sha=}"; shift ;;
    --skip-l4-check) SKIP_L4=1; shift ;;
    --restart) RESTART=1; shift ;;
    --dry-run) DRY_RUN=1; shift ;;
    --keep-stage) KEEP_STAGE=1; shift ;;
    --dock-plist)
      [ "$#" -ge 2 ] || die "--dock-plist needs a path"
      DOCK_PLIST="$2"; shift 2 ;;
    --dock-plist=*) DOCK_PLIST="${1#--dock-plist=}"; shift ;;
    --health-timeout)
      [ "$#" -ge 2 ] || die "--health-timeout needs seconds"
      HEALTH_TIMEOUT="$2"; shift 2 ;;
    --health-timeout=*) HEALTH_TIMEOUT="${1#--health-timeout=}"; shift ;;
    --stop-timeout)
      [ "$#" -ge 2 ] || die "--stop-timeout needs seconds"
      STOP_TIMEOUT="$2"; shift 2 ;;
    --stop-timeout=*) STOP_TIMEOUT="${1#--stop-timeout=}"; shift ;;
    -h|--help) usage; exit 0 ;;
    --) shift; break ;;
    -*) die "unknown option: $1 (see --help)" ;;
    *) die "unexpected argument: $1 (see --help)" ;;
  esac
done
[ "$#" -eq 0 ] || die "unexpected argument: $1 (see --help)"

# --- tool + path resolution ---------------------------------------------------
command -v git >/dev/null 2>&1 || die "git was not found on PATH"
command -v node >/dev/null 2>&1 || die "node was not found on PATH"
NODE_TOOL="$(command -v node)"
case "$NODE_TOOL" in /*) ;; *) NODE_TOOL="$(cd -P "$(dirname "$NODE_TOOL")" && pwd)/$(basename "$NODE_TOOL")" ;; esac
[ -x "$NODE_TOOL" ] || die "node on PATH is not executable: $NODE_TOOL"
[ -f "$ROOT/package.json" ] || die "not a Vanthor checkout (package.json missing): $ROOT"
[ -f "$ROOT/apps/local-runtime/package.json" ] || die "not a Vanthor checkout (apps/local-runtime missing): $ROOT"
[ -f "$ROOT/packaging/macos/native/ShallHost.swift" ] || die "native host source missing: $ROOT/packaging/macos/native/ShallHost.swift"
[ -f "$PACKAGE_SCRIPT" ] || die "packaging script missing: $PACKAGE_SCRIPT"
[ -f "$HELPER" ] || die "deployment helper missing: $HELPER"
"$NODE_TOOL" "$HELPER" check-node >/dev/null || die "node is too old for this checkout (need >=22.5)"

case "$PORT" in ''|*[!0-9]*) die "--port must be an integer from 1 to 65535" ;; esac
[ "${#PORT}" -le 5 ] && [ "$PORT" -ge 1 ] && [ "$PORT" -le 65535 ] || die "--port must be an integer from 1 to 65535"
PORT="$((10#$PORT))"
case "$BUILD" in ''|*[!0-9]*) die "--build must be a non-negative integer" ;; esac
case "$HEALTH_TIMEOUT" in ''|*[!0-9]*) die "--health-timeout must be a non-negative integer" ;; esac
case "$STOP_TIMEOUT" in ''|*[!0-9]*) die "--stop-timeout must be a non-negative integer" ;; esac
if [ -n "$VERSION" ]; then
  case "$VERSION" in
    *[!0-9A-Za-z.+-]*|.*|-*|*..*) die "--version is not a dotted version" ;;
  esac
fi
if [ "$BUNDLE_NODE" != "" ]; then
  [ -x "$BUNDLE_NODE" ] || die "--node is not an executable file: $BUNDLE_NODE"
fi

if [ -z "$TARGET_ROOT" ]; then
  [ -n "${HOME:-}" ] || die "HOME is not set; pass --target-root and --state-root"
  TARGET_ROOT="$HOME/Applications"
fi
if [ -z "$STATE_ROOT" ]; then
  [ -n "${HOME:-}" ] || die "HOME is not set; pass --target-root and --state-root"
  STATE_ROOT="$HOME/Library/Application Support/$PROFILE_NAME"
fi
if [ -z "$DOCK_PLIST" ]; then
  [ -n "${HOME:-}" ] || die "HOME is not set; pass --dock-plist"
  DOCK_PLIST="$HOME/Library/Preferences/com.apple.dock.plist"
fi

to_abs() {
  local p="$1" parent base
  case "$p" in /*) ;; *) p="$(pwd -P)/$p" ;; esac
  if [ -d "$p" ]; then
    (cd -P "$p" && pwd -P)
    return 0
  fi
  parent="$(dirname "$p")"
  base="$(basename "$p")"
  if [ -d "$parent" ]; then
    printf '%s/%s\n' "$(cd -P "$parent" && pwd -P)" "$base"
  else
    printf '%s\n' "$p"
  fi
}
TARGET_ROOT="$(to_abs "$TARGET_ROOT")" || die "cannot resolve --target-root"
STATE_ROOT="$(to_abs "$STATE_ROOT")" || die "cannot resolve --state-root"
DOCK_PLIST="$(to_abs "$DOCK_PLIST")" || die "cannot resolve --dock-plist"
APP="$TARGET_ROOT/$APP_FILE_NAME"
LEGACY_APP="$TARGET_ROOT/$LEGACY_APP_FILE_NAME"
DB="$STATE_ROOT/data/shall-control-center.db"
RUN_JSON="$STATE_ROOT/run/local-runtime.json"
APP_RUNTIME_ROOT="$APP/Contents/Resources/runtime"
LEGACY_RUNTIME_ROOT="$LEGACY_APP/Contents/Resources/runtime"
[ "$TARGET_ROOT" != "/" ] || die "refusing to use / as --target-root"
[ "$STATE_ROOT" != "/" ] || die "refusing to use / as --state-root"
if [ -n "$L4_LOG" ]; then
  L4_LOG="$(to_abs "$L4_LOG")" || die "cannot resolve --l4-log"
fi

OPEN_BIN="${SHALL_DEPLOY_OPEN_BIN:-/usr/bin/open}"
LSREGISTER_BIN="${SHALL_DEPLOY_LSREGISTER_BIN:-/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister}"
KILLALL_BIN="${SHALL_DEPLOY_KILLALL_BIN:-/usr/bin/killall}"

json_field() {
  "$NODE_TOOL" -e 'const v=JSON.parse(process.argv[1]); let x=v; for (const k of process.argv[2].split(".")) { if (x === null || x === undefined) { x = undefined; break; } x = x[k]; } if (Array.isArray(x)) process.stdout.write(x.join(" ")); else if (x === undefined || x === null) process.stdout.write(""); else process.stdout.write(String(x));' "$1" "$2"
}
model_summary() {
  printf '%s' "$1" | "$NODE_TOOL" -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>{try{const v=JSON.parse(d);process.stdout.write((v.modelProcesses||[]).map(p=>p.pid+"("+p.executable+")").join(" "));}catch{}});'
}

# --- state shared with cleanup/rollback ---------------------------------------
STAGE=""
WORK_DIR=""
BACKUP_DIR=""
BACKUP_OLD_APP=""
BACKUP_CANONICAL_APP=""
BACKUP_LEGACY_APP=""
TS="$(date +%Y%m%d-%H%M%S)"
ROLLBACK_PENDING=0
REPLACED_AT_TARGET=0
OLD_WAS_RUNNING=0
DOCK_BACKED_UP=0
DOCK_CHANGED=0
DB_BACKED_UP=0
LAUNCH_ATTEMPTED=0
NEW_VERSION=""

rollback_deploy() {
  set +e
  ROLLBACK_PENDING=0
  say "deployment failed after replacement — ROLLING BACK to the previous app"
  local scan host runtime pids failed_dir restored_old candidate
  local rollback_keep_root rollback_owned_root rollback_pid_json rollback_pid_err rollback_pid_action rollback_pid_to
  if [ -d "$APP" ]; then
    scan="$("$NODE_TOOL" "$HELPER" scan-processes --app "$APP" --legacy-app "$LEGACY_APP" --run-json "$RUN_JSON" 2>/dev/null)"
    host="$(json_field "$scan" hostPids 2>/dev/null)"
    runtime="$(json_field "$scan" runtimePids 2>/dev/null)"
    pids="$(printf '%s %s' "$host" "$runtime" | xargs)"
    if [ -n "$pids" ]; then
      say "rollback: stopping failed new host/runtime (SIGTERM): $pids"
      for pid in $pids; do /bin/kill -TERM "$pid" 2>/dev/null; done
      "$NODE_TOOL" "$HELPER" wait-stopped --pids "$pids" --timeout "$STOP_TIMEOUT" --port "$PORT" --app "$APP_NAME" >/dev/null 2>&1
    fi
  fi
  restored_old=""
  if [ "$REPLACED_AT_TARGET" = "1" ] && { [ -e "$APP" ] || [ -L "$APP" ]; }; then
    failed_dir="$TARGET_ROOT/.$APP_FILE_NAME.failed-$TS-$$"
    mv "$APP" "$failed_dir" 2>/dev/null && say "rollback: failed new app kept at $failed_dir"
  fi
  if [ -n "$BACKUP_CANONICAL_APP" ] && [ -d "$BACKUP_CANONICAL_APP" ]; then
    if mv "$BACKUP_CANONICAL_APP" "$APP"; then
      say "rollback: previous app restored at $APP"
      BACKUP_CANONICAL_APP=""
      restored_old="$APP"
    else
      warn "ROLLBACK INCOMPLETE: could not restore $BACKUP_CANONICAL_APP to $APP; backup is preserved"
    fi
  fi
  if [ -n "$BACKUP_LEGACY_APP" ] && [ -d "$BACKUP_LEGACY_APP" ]; then
    if [ -e "$LEGACY_APP" ] || [ -L "$LEGACY_APP" ]; then
      warn "ROLLBACK INCOMPLETE: unexpected entry at $LEGACY_APP; legacy backup preserved at $BACKUP_LEGACY_APP"
    elif mv "$BACKUP_LEGACY_APP" "$LEGACY_APP"; then
      say "rollback: previous legacy app restored at $LEGACY_APP"
      BACKUP_LEGACY_APP=""
      if [ -z "$restored_old" ]; then restored_old="$LEGACY_APP"; fi
    else
      warn "ROLLBACK INCOMPLETE: could not restore legacy app $BACKUP_LEGACY_APP to $LEGACY_APP; backup is preserved"
    fi
  fi
  if [ "$LAUNCH_ATTEMPTED" = "1" ] && [ "$DB_BACKED_UP" = "1" ] && [ -f "$BACKUP_DIR/shall-control-center.db" ]; then
    if cp -p "$BACKUP_DIR/shall-control-center.db" "$DB.rollback.$$" && rm -f "$DB-wal" "$DB-shm" && mv -f "$DB.rollback.$$" "$DB"; then
      say "rollback: runtime database restored from the pre-launch snapshot"
    else
      warn "rollback: could not restore the database snapshot at $BACKUP_DIR/shall-control-center.db"
    fi
  fi
  # The new launcher rewrites runtime-config/cli-profile-config to its own
  # runtime root on launch. Restore both profiles whenever a launch was
  # attempted (not only when a database existed) so the restored old app sees
  # its previous configuration again.
  if [ "$LAUNCH_ATTEMPTED" = "1" ]; then
    local cfg
    for cfg in runtime-config cli-profile-config; do
      if [ -f "$BACKUP_DIR/$cfg" ]; then
        cp -p "$BACKUP_DIR/$cfg" "$STATE_ROOT/$cfg" 2>/dev/null || warn "rollback: could not restore $cfg from $BACKUP_DIR/$cfg"
      fi
    done
  fi
  if [ "$DOCK_CHANGED" = "1" ] && [ "$DOCK_BACKED_UP" = "1" ] && [ -f "$BACKUP_DIR/com.apple.dock.plist" ]; then
    if /usr/bin/defaults import "$DOCK_PLIST" "$BACKUP_DIR/com.apple.dock.plist" >/dev/null 2>&1; then
      "$KILLALL_BIN" Dock >/dev/null 2>&1 || true
      say "rollback: Dock preferences restored from backup"
    else
      warn "rollback: could not restore Dock preferences from $BACKUP_DIR/com.apple.dock.plist"
    fi
    DOCK_CHANGED=0
  fi
  for candidate in "$APP" "$LEGACY_APP"; do
    if [ -d "$candidate" ] && [ -x "$LSREGISTER_BIN" ]; then "$LSREGISTER_BIN" -f "$candidate" >/dev/null 2>&1 || true; fi
  done
  # The failed new app may have rewritten run/local-runtime.json for the new
  # canonical runtime root. The old bundle restored above runs from its own
  # root and would refuse that mismatched record, so retire it first -- only
  # when it is validated as the failed new root, its PID is dead and its port
  # is closed. A record already naming the restored root is left for the CLI's
  # own stale-PID replacement; anything else fails closed with a warning.
  if [ -n "$restored_old" ] && [ -d "$restored_old" ]; then
    rollback_keep_root="$restored_old/Contents/Resources/runtime"
    rollback_owned_root="$APP/Contents/Resources/runtime"
    rollback_pid_err="$WORK_DIR/rollback-run-pid.err"
    if rollback_pid_json="$("$NODE_TOOL" "$HELPER" retire-stale-run-pid --run-json "$RUN_JSON" --owned-root "$rollback_owned_root" --keep-root "$rollback_keep_root" --quarantine-dir "$BACKUP_DIR" --label after-rollback 2>"$rollback_pid_err")"; then
      rollback_pid_action="$(json_field "$rollback_pid_json" action 2>/dev/null)"
      if [ "$rollback_pid_action" = "retired" ]; then
        rollback_pid_to="$(json_field "$rollback_pid_json" retiredTo 2>/dev/null)"
        say "rollback: stale run PID record from the failed new app retired: $RUN_JSON -> $rollback_pid_to"
      fi
    else
      warn "rollback: could not safely retire the run PID record before relaunching the previous app ($(tr '\n' ' ' < "$rollback_pid_err" 2>/dev/null)); inspect $RUN_JSON if the previous app refuses to start"
    fi
  fi
  if [ -n "$restored_old" ] && [ -d "$restored_old" ]; then
    if [ "$OLD_WAS_RUNNING" = "1" ]; then
      if [ -x "$OPEN_BIN" ]; then
        "$OPEN_BIN" -n "$restored_old" >/dev/null 2>&1 || warn "rollback: could not relaunch the old app; open it manually: $restored_old"
      fi
    fi
  fi
  say "ROLLED BACK. Backups remain at $BACKUP_DIR${BACKUP_CANONICAL_APP:+ and $BACKUP_CANONICAL_APP}${BACKUP_LEGACY_APP:+ and $BACKUP_LEGACY_APP}"
  set -e
}

cleanup() {
  local status=$?
  trap - EXIT HUP INT TERM
  set +e
  if [ "$ROLLBACK_PENDING" = "1" ] && [ "$status" -ne 0 ]; then
    rollback_deploy
  fi
  if [ "$KEEP_STAGE" = "1" ]; then
    if [ -n "$STAGE" ] || [ -n "$WORK_DIR" ]; then
      say "kept staging/work directories: ${STAGE:-none} ${WORK_DIR:-none}"
    fi
  else
    if [ -n "$STAGE" ] && [ -d "$STAGE" ]; then
      case "$STAGE" in "$TARGET_ROOT"/.shall-deploy-dev.*) rm -rf -- "$STAGE" ;; esac
    fi
    if [ -n "$WORK_DIR" ] && [ -d "$WORK_DIR" ]; then
      case "$WORK_DIR" in */shall-deploy-work.*) rm -rf -- "$WORK_DIR" ;; esac
    fi
  fi
  exit "$status"
}
trap cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

# --- repository identity + clean tree -----------------------------------------
GIT_TOP="$(git -C "$ROOT" rev-parse --show-toplevel 2>/dev/null)" || die "not a git checkout: $ROOT"
[ "$(cd -P "$GIT_TOP" && pwd -P)" = "$ROOT" ] || die "git top-level ($GIT_TOP) does not match the checkout root ($ROOT)"
HEAD_SHA="$(git -C "$ROOT" rev-parse HEAD 2>/dev/null)" || die "cannot resolve HEAD"
case "$HEAD_SHA" in
  *[!0-9a-f]*) die "unexpected HEAD revision: $HEAD_SHA" ;;
esac
[ "${#HEAD_SHA}" -eq 40 ] || die "unexpected HEAD revision: $HEAD_SHA"
BRANCH_NAME="$(git -C "$ROOT" branch --show-current 2>/dev/null || true)"
if [ -z "$BRANCH_NAME" ]; then
  BRANCH_NAME="(detached)"
  warn "HEAD is detached; package-info sourceBranch will be empty"
fi

if [ -n "$EXPECT_SHA" ]; then
  case "$EXPECT_SHA" in
    *[!0-9a-fA-F]*) die "--sha must be a hexadecimal commit SHA" ;;
  esac
  [ "${#EXPECT_SHA}" -ge 7 ] && [ "${#EXPECT_SHA}" -le 40 ] || die "--sha must be 7..40 hex characters"
  RESOLVED_SHA="$(git -C "$ROOT" rev-parse --verify "${EXPECT_SHA}^{commit}" 2>/dev/null)" || die "--sha $EXPECT_SHA is not a commit in this checkout"
  [ "$RESOLVED_SHA" = "$HEAD_SHA" ] || die "--sha $EXPECT_SHA resolves to $RESOLVED_SHA, not HEAD $HEAD_SHA (only HEAD can be deployed)"
fi

DIRTY_STATUS="$(git -C "$ROOT" status --porcelain --untracked-files=normal 2>/dev/null)" || die "git status failed"
if [ -n "$DIRTY_STATUS" ]; then
  DIRTY_COUNT="$(printf '%s\n' "$DIRTY_STATUS" | wc -l | tr -d ' ')"
  printf '%s\n' "$DIRTY_STATUS" | head -12 >&2
  die "working tree is not clean ($DIRTY_COUNT path(s) modified/untracked); commit or stash before deploying — there is no --allow-dirty"
fi

# --- local L4 evidence ---------------------------------------------------------
if [ "$SKIP_L4" = "1" ]; then
  warn "--skip-l4-check: local L4 verified evidence is NOT checked for this deployment"
else
  [ -n "$L4_LOG" ] || die "local L4 evidence required: pass --l4-log <file> containing \"[L4] PASSED (verified)\" and SHA $HEAD_SHA (or pass --skip-l4-check to deploy without evidence)"
  [ -f "$L4_LOG" ] || die "L4 evidence log not found: $L4_LOG"
  "$NODE_TOOL" "$HELPER" verify-l4-log --log "$L4_LOG" --head "$HEAD_SHA" || die "L4 evidence verification failed; refusing to deploy"
fi

# --- preflight: installed app, port health, processes, active work ------------
PRE_INFO="$("$NODE_TOOL" "$HELPER" inspect-bundle --app "$APP")" || die "existing target at $APP is not a inspectable app bundle; refusing to replace it"
APP_EXISTS="$(json_field "$PRE_INFO" exists)"
PRE_LEGACY_INFO="$("$NODE_TOOL" "$HELPER" inspect-bundle --app "$LEGACY_APP")" || die "existing legacy target at $LEGACY_APP is not an inspectable app bundle; refusing to replace it"
LEGACY_APP_EXISTS="$(json_field "$PRE_LEGACY_INFO" exists)"
OLD_VERSION=""
OLD_COMMIT=""
if [ "$APP_EXISTS" = "true" ]; then
  IS_DEV_BUNDLE="$(json_field "$PRE_INFO" isDevBundle)"
  [ "$IS_DEV_BUNDLE" = "true" ] || die "refusing to replace an unrelated app at $APP (not bundle $BUNDLE_ID with a Shall/ShallHost executable)"
  OLD_VERSION="$(json_field "$PRE_INFO" packageInfo.version)"
  OLD_COMMIT="$(json_field "$PRE_INFO" packageInfo.sourceCommit)"
  [ -n "$OLD_VERSION" ] || OLD_VERSION="$(json_field "$PRE_INFO" shortVersion)"
  say "existing app: $APP (version ${OLD_VERSION:-unknown}, commit ${OLD_COMMIT:-unknown})"
elif [ "$LEGACY_APP_EXISTS" != "true" ]; then
  say "existing app: none at $APP (first install)"
fi
if [ "$LEGACY_APP_EXISTS" = "true" ]; then
  IS_LEGACY_DEV_BUNDLE="$(json_field "$PRE_LEGACY_INFO" isDevBundle)"
  [ "$IS_LEGACY_DEV_BUNDLE" = "true" ] || die "refusing to replace an unrelated legacy app at $LEGACY_APP (not bundle $BUNDLE_ID with a Shall/ShallHost executable)"
  LEGACY_VERSION="$(json_field "$PRE_LEGACY_INFO" packageInfo.version)"
  LEGACY_COMMIT="$(json_field "$PRE_LEGACY_INFO" packageInfo.sourceCommit)"
  [ -n "$LEGACY_VERSION" ] || LEGACY_VERSION="$(json_field "$PRE_LEGACY_INFO" shortVersion)"
  if [ "$APP_EXISTS" = "true" ]; then
    say "legacy app: $LEGACY_APP (version ${LEGACY_VERSION:-unknown}, commit ${LEGACY_COMMIT:-unknown}) will also be moved to a hidden backup"
  else
    OLD_VERSION="$LEGACY_VERSION"
    OLD_COMMIT="$LEGACY_COMMIT"
    say "existing legacy app: $LEGACY_APP (version ${OLD_VERSION:-unknown}, commit ${OLD_COMMIT:-unknown}) — migrating to $APP_FILE_NAME"
  fi
fi

PRE_HEALTH="$("$NODE_TOOL" "$HELPER" health --port "$PORT")" || die "loopback health probe failed"
HEALTH_REACHABLE="$(json_field "$PRE_HEALTH" reachable)"
HEALTH_APP="$(json_field "$PRE_HEALTH" health.app)"
if [ "$HEALTH_REACHABLE" = "true" ] && [ "$HEALTH_APP" != "$APP_NAME" ] && [ "$HEALTH_APP" != "$LEGACY_APP_NAME" ]; then
  die "port $PORT is answering as '${HEALTH_APP:-unknown}' (not $APP_NAME); refusing to stop or replace anything (legacy alias '$LEGACY_APP_NAME' is accepted only while migrating)"
fi

SCAN="$("$NODE_TOOL" "$HELPER" scan-processes --app "$APP" --legacy-app "$LEGACY_APP" --run-json "$RUN_JSON")" || die "could not inspect running processes"
HOST_PIDS="$(json_field "$SCAN" hostPids)"
RUNTIME_PIDS="$(json_field "$SCAN" runtimePids)"
MODEL_SUMMARY="$(model_summary "$SCAN")"

if [ -n "$MODEL_SUMMARY" ]; then
  die "child model process(es) still running under the $APP_NAME runtime: $MODEL_SUMMARY — wait for them to finish; refusing to stop the app"
fi

IS_RUNNING=0
if [ "$HEALTH_REACHABLE" = "true" ] || [ -n "$HOST_PIDS" ] || [ -n "$RUNTIME_PIDS" ]; then
  IS_RUNNING=1
fi
if [ "$IS_RUNNING" = "1" ] && [ "$RESTART" != "1" ]; then
  die "$APP_NAME is running (health reachable=${HEALTH_REACHABLE}, host pids=[${HOST_PIDS}], runtime pids=[${RUNTIME_PIDS}]); pass --restart to stop it gracefully (SIGTERM) and relaunch after install"
fi

RUNNING_PROMPTS=0
QUEUED_PROMPTS=0
WAITING_PROMPTS=0
if [ -f "$DB" ]; then
  DATA_STATUS="$("$NODE_TOOL" "$HELPER" data-status --db "$DB")" || die "cannot verify active prompt runs read-only; refusing to deploy"
  RUNNING_PROMPTS="$(json_field "$DATA_STATUS" running)"
  QUEUED_PROMPTS="$(json_field "$DATA_STATUS" queued)"
  WAITING_PROMPTS="$(json_field "$DATA_STATUS" waiting)"
  if [ -z "$RUNNING_PROMPTS" ]; then RUNNING_PROMPTS=0; fi
  [ "$RUNNING_PROMPTS" -eq 0 ] || die "active work: $RUNNING_PROMPTS prompt run(s) have status 'running' in $DB; wait for them to finish before deploying"
  if [ "${QUEUED_PROMPTS:-0}" -gt 0 ] || [ "${WAITING_PROMPTS:-0}" -gt 0 ]; then
    say "note: ${QUEUED_PROMPTS:-0} queued and ${WAITING_PROMPTS:-0} waiting prompt run(s) exist (not running; continuing)"
  fi
else
  say "no runtime database at $DB — active prompt run check skipped (fresh state)"
fi

# --- migration preflight: stale run PID record ---------------------------------
# Read-only. The PID record may still belong to the verified old app that is
# about to be stopped, so this only validates metadata shape and root ownership;
# liveness and the closed recorded port are re-checked after wait-stopped.
if ! RUN_PID_PREFLIGHT="$("$NODE_TOOL" "$HELPER" retire-stale-run-pid --run-json "$RUN_JSON" --owned-root "$LEGACY_RUNTIME_ROOT" --keep-root "$APP_RUNTIME_ROOT" --preflight)"; then
  die "cannot migrate safely: the run PID record could not be validated for the retired previous-app runtime root and the new runtime root; nothing was stopped or replaced"
fi
RUN_PID_PREFLIGHT_ACTION="$(json_field "$RUN_PID_PREFLIGHT" action)"
RUN_PID_PREFLIGHT_ENDPOINT="$(json_field "$RUN_PID_PREFLIGHT" recordedEndpoint)"

# --- dry run: plan only --------------------------------------------------------
if [ "$DRY_RUN" = "1" ]; then
  say "DRY RUN — no files written, nothing built, no process signalled, no app launched"
  say "target: $APP"
  say "source: HEAD $HEAD_SHA ($BRANCH_NAME), tree clean"
  if [ "$SKIP_L4" = "1" ]; then
    say "L4 evidence: SKIPPED (--skip-l4-check)"
  else
    say "L4 evidence: verified from $L4_LOG for $HEAD_SHA"
  fi
  if [ "$APP_EXISTS" = "true" ]; then
    say "would back up old app -> $TARGET_ROOT/.$APP_FILE_NAME.backup-<timestamp> (version ${OLD_VERSION:-unknown}, commit ${OLD_COMMIT:-unknown})"
  fi
  if [ "$LEGACY_APP_EXISTS" = "true" ]; then
    say "would migrate legacy app -> $TARGET_ROOT/.$LEGACY_APP_FILE_NAME.backup-<timestamp> (version ${LEGACY_VERSION:-unknown}, commit ${LEGACY_COMMIT:-unknown}); install new app at $APP"
  fi
  say "would build: scripts/package-macos-dmg.sh --channel development --output $TARGET_ROOT/.shall-deploy-dev.<tmp> --port $PORT --build $BUILD --no-dmg${VERSION:+ --version $VERSION}${BUNDLE_NODE:+ --node $BUNDLE_NODE}"
  say "would verify manifest + package-info.json against HEAD $HEAD_SHA (channel development, port $PORT, build $BUILD)"
  say "would back up data DB, runtime-config/cli-profile-config and Dock prefs -> $STATE_ROOT/deploy-backups/<timestamp>"
  if [ "$IS_RUNNING" = "1" ]; then
    say "would stop verified old host/runtime gracefully (SIGTERM): host=[$HOST_PIDS] runtime=[$RUNTIME_PIDS] (--restart accepted)"
  fi
  case "$RUN_PID_PREFLIGHT_ACTION" in
    would-retire)
      say "would retire the stale run PID record $RUN_JSON -> $STATE_ROOT/deploy-backups/<timestamp>/local-runtime.json.retired-before-migration-pid$(json_field "$RUN_PID_PREFLIGHT" recordedPid).json after the old host/runtime stops and the recorded port is closed (recorded root $(json_field "$RUN_PID_PREFLIGHT" recordedRoot); recorded endpoint ${RUN_PID_PREFLIGHT_ENDPOINT:-none})"
      ;;
    compatible)
      say "run PID record already names the runtime root that will start ($(json_field "$RUN_PID_PREFLIGHT" recordedRoot)); it is left for the CLI's own stale-PID replacement"
      ;;
  esac
  say "would replace the app bundle by same-directory rename at $APP_FILE_NAME, register with LaunchServices, update the Dock tile file-label to '$DOCK_LABEL' (a legacy tile path is relocated to $APP)"
  say "would relaunch with open, wait up to ${HEALTH_TIMEOUT}s for health app='$APP_NAME' and '/' title, and verify installed package-info.json sourceCommit == HEAD"
  say "dry run OK — nothing changed"
  exit 0
fi

# --- build the staging Development package (no DMG) ----------------------------
mkdir -p "$TARGET_ROOT" || die "cannot create target root: $TARGET_ROOT"
STAGE="$(mktemp -d "$TARGET_ROOT/.shall-deploy-dev.XXXXXX")" || die "cannot create staging directory under $TARGET_ROOT"
WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/shall-deploy-work.XXXXXX")" || die "cannot create work directory"
say "building staging development package from $HEAD_SHA ..."
BUILD_ARGS=(--channel development --output "$STAGE" --port "$PORT" --build "$BUILD" --no-dmg)
if [ -n "$VERSION" ]; then BUILD_ARGS+=(--version "$VERSION"); fi
if [ -n "$BUNDLE_NODE" ]; then BUILD_ARGS+=(--node "$BUNDLE_NODE"); fi
if ! "$PACKAGE_SCRIPT" "${BUILD_ARGS[@]}"; then
  die "package-macos-dmg.sh failed; nothing was installed"
fi
SRC_APP="$STAGE/$APP_FILE_NAME"
MANIFEST="$STAGE/package-manifest.json"
[ -d "$SRC_APP" ] || die "package script did not produce $SRC_APP; nothing installed"
[ -f "$MANIFEST" ] || die "package script did not produce $MANIFEST; nothing installed"

VERIFY_ARGS=(--manifest "$MANIFEST" --app "$SRC_APP" --head "$HEAD_SHA" --port "$PORT" --build "$BUILD")
if [ -n "$VERSION" ]; then VERIFY_ARGS+=(--version "$VERSION"); fi
VERIFY_STAGE_JSON="$("$NODE_TOOL" "$HELPER" verify-stage "${VERIFY_ARGS[@]}")" || die "staging package verification failed; nothing installed"
NEW_VERSION="$(json_field "$VERIFY_STAGE_JSON" version)"
[ -n "$NEW_VERSION" ] || die "staging verification returned no version; nothing installed"
/usr/bin/plutil -lint "$SRC_APP/Contents/Info.plist" >/dev/null || die "staged Info.plist failed plutil -lint; nothing installed"
/usr/bin/codesign --verify --deep --strict "$SRC_APP" >/dev/null 2>&1 || die "staged app failed codesign verification; nothing installed"
say "staging verified: $APP_NAME $NEW_VERSION ($BUILD), channel development, port $PORT, sourceCommit $HEAD_SHA"

# --- backups (before anything is stopped or replaced) -------------------------
mkdir -p "$STATE_ROOT/deploy-backups" || die "cannot create state backup directory under $STATE_ROOT"
BACKUP_DIR="$STATE_ROOT/deploy-backups/$TS"
suffix=1
while [ -e "$BACKUP_DIR" ]; do
  BACKUP_DIR="$STATE_ROOT/deploy-backups/$TS-$suffix"
  suffix=$((suffix + 1))
done
mkdir -m 700 "$BACKUP_DIR" || die "cannot create backup directory: $BACKUP_DIR"

if [ -f "$DB" ]; then
  "$NODE_TOOL" "$HELPER" backup-db --src "$DB" --dest "$BACKUP_DIR/shall-control-center.db" >/dev/null || die "could not back up the runtime database; nothing was stopped or replaced"
  DB_BACKED_UP=1
  say "backed up runtime database -> $BACKUP_DIR/shall-control-center.db"
fi
for cfg in runtime-config cli-profile-config; do
  if [ -f "$STATE_ROOT/$cfg" ]; then
    cp -p "$STATE_ROOT/$cfg" "$BACKUP_DIR/$cfg" || die "could not back up $cfg; nothing was stopped or replaced"
  fi
done
if [ -f "$DOCK_PLIST" ]; then
  if /usr/bin/defaults export "$DOCK_PLIST" "$BACKUP_DIR/com.apple.dock.plist" >/dev/null 2>&1; then
    DOCK_BACKED_UP=1
  else
    warn "could not export Dock preferences from $DOCK_PLIST; Dock label update will be skipped"
  fi
fi
if [ "$APP_EXISTS" = "true" ]; then
  BACKUP_CANONICAL_APP="$TARGET_ROOT/.$APP_FILE_NAME.backup-$TS-$$"
  suffix=1
  while [ -e "$BACKUP_CANONICAL_APP" ] || [ -L "$BACKUP_CANONICAL_APP" ]; do
    BACKUP_CANONICAL_APP="$TARGET_ROOT/.$APP_FILE_NAME.backup-$TS-$$-$suffix"
    suffix=$((suffix + 1))
  done
fi
if [ "$LEGACY_APP_EXISTS" = "true" ]; then
  BACKUP_LEGACY_APP="$TARGET_ROOT/.$LEGACY_APP_FILE_NAME.backup-$TS-$$"
  suffix=1
  while [ -e "$BACKUP_LEGACY_APP" ] || [ -L "$BACKUP_LEGACY_APP" ]; do
    BACKUP_LEGACY_APP="$TARGET_ROOT/.$LEGACY_APP_FILE_NAME.backup-$TS-$$-$suffix"
    suffix=$((suffix + 1))
  done
fi
if [ "$APP_EXISTS" = "true" ]; then
  BACKUP_OLD_APP="$BACKUP_CANONICAL_APP"
elif [ "$LEGACY_APP_EXISTS" = "true" ]; then
  # The legacy bundle is the previous install being migrated; the receipt
  # records it as previousAppBackup and also in legacyAppBackup.
  BACKUP_OLD_APP="$BACKUP_LEGACY_APP"
fi
say "backups: $BACKUP_DIR${BACKUP_OLD_APP:+ (old app -> $BACKUP_OLD_APP after stop)}"

# --- stop the verified old host/runtime gracefully (SIGTERM only) -------------
if [ "$IS_RUNNING" = "1" ]; then
  # Refresh the verified process view right before signalling.
  SCAN="$("$NODE_TOOL" "$HELPER" scan-processes --app "$APP" --legacy-app "$LEGACY_APP" --run-json "$RUN_JSON")" || die "could not re-inspect running processes; nothing was stopped"
  HOST_PIDS="$(json_field "$SCAN" hostPids)"
  RUNTIME_PIDS="$(json_field "$SCAN" runtimePids)"
  MODEL_SUMMARY="$(model_summary "$SCAN")"
  [ -z "$MODEL_SUMMARY" ] || die "child model process(es) appeared before stop: $MODEL_SUMMARY; nothing was stopped"
  STOP_PIDS="$(printf '%s %s' "$HOST_PIDS" "$RUNTIME_PIDS" | xargs)"
  if [ -n "$STOP_PIDS" ]; then
    say "stopping verified old host/runtime gracefully (SIGTERM): $STOP_PIDS"
    for pid in $STOP_PIDS; do /bin/kill -TERM "$pid" 2>/dev/null || true; done
  fi
  if ! "$NODE_TOOL" "$HELPER" wait-stopped --pids "$STOP_PIDS" --timeout "$STOP_TIMEOUT" --port "$PORT" --app "$APP_NAME"; then
    if [ -x "$OPEN_BIN" ]; then
      if [ -d "$APP" ]; then "$OPEN_BIN" -n "$APP" >/dev/null 2>&1 || true
      elif [ -d "$LEGACY_APP" ]; then "$OPEN_BIN" -n "$LEGACY_APP" >/dev/null 2>&1 || true
      fi
    fi
    die "old host/runtime did not stop gracefully within ${STOP_TIMEOUT}s; app bundle was not replaced"
  fi
  OLD_WAS_RUNNING=1
  say "old host/runtime stopped gracefully"

  # Refresh the DB backup now that the runtime has stopped cleanly: this is the
  # exact pre-launch snapshot used for rollback if the new app fails to verify.
  if [ "$DB_BACKED_UP" = "1" ] && [ -f "$DB" ]; then
    if "$NODE_TOOL" "$HELPER" backup-db --src "$DB" --dest "$BACKUP_DIR/shall-control-center.db.post-stop" >/dev/null 2>&1; then
      if mv -f "$BACKUP_DIR/shall-control-center.db.post-stop" "$BACKUP_DIR/shall-control-center.db"; then
        say "refreshed DB backup after graceful stop"
      fi
    else
      warn "could not refresh the DB backup after stop; keeping the pre-stop snapshot"
    fi
  fi
fi

# --- retire a stale run PID record that names the previous app root -----------
# Runs only after wait-stopped confirmed every verified old PID exited and the
# loopback health endpoint is gone (or when nothing was running at all). The
# helper re-validates schema-1 metadata, ownership of the retired legacy app
# runtime root, that the recorded PID is dead, and that the recorded port is
# closed before moving the stale record into the deploy backup directory.
if ! RUN_PID_RESULT="$("$NODE_TOOL" "$HELPER" retire-stale-run-pid --run-json "$RUN_JSON" --owned-root "$LEGACY_RUNTIME_ROOT" --keep-root "$APP_RUNTIME_ROOT" --quarantine-dir "$BACKUP_DIR" --label before-migration)"; then
  if [ "$IS_RUNNING" = "1" ] && [ -x "$OPEN_BIN" ]; then
    if [ -d "$LEGACY_APP" ] && [ ! -e "$APP" ]; then
      "$OPEN_BIN" -n "$LEGACY_APP" >/dev/null 2>&1 || true
      warn "old app bundle was not replaced; attempted to relaunch the intact previous app: $LEGACY_APP"
    elif [ -d "$APP" ]; then
      "$OPEN_BIN" -n "$APP" >/dev/null 2>&1 || true
      warn "old app bundle was not replaced; attempted to relaunch the intact previous app: $APP"
    fi
  fi
  die "could not safely retire the stale run PID record; app bundles were not replaced"
fi
RUN_PID_ACTION="$(json_field "$RUN_PID_RESULT" action)"
if [ "$RUN_PID_ACTION" = "retired" ]; then
  RUN_PID_RETIRED_TO="$(json_field "$RUN_PID_RESULT" retiredTo)"
  say "stale run PID record retired: $RUN_JSON -> $RUN_PID_RETIRED_TO (recorded root $(json_field "$RUN_PID_RESULT" recordedRoot); pid $(json_field "$RUN_PID_RESULT" recordedPid) not running; recorded port closed)"
elif [ "$RUN_PID_ACTION" = "compatible" ]; then
  say "run PID record already names the runtime root that will start; left for the CLI's own stale-PID replacement"
fi

# --- atomic same-directory swap ------------------------------------------------
ROLLBACK_PENDING=1
if [ "$APP_EXISTS" = "true" ]; then
  mv "$APP" "$BACKUP_CANONICAL_APP" || die "could not move old app to $BACKUP_CANONICAL_APP; nothing was replaced"
  say "old app moved to backup: $BACKUP_CANONICAL_APP"
fi
if [ "$LEGACY_APP_EXISTS" = "true" ]; then
  mv "$LEGACY_APP" "$BACKUP_LEGACY_APP" || die "could not move legacy app to $BACKUP_LEGACY_APP; rolling back"
  say "legacy app migrated to hidden backup: $BACKUP_LEGACY_APP"
fi
if ! mv "$SRC_APP" "$APP"; then
  die "could not move the staged app into place: $APP"
fi
REPLACED_AT_TARGET=1
say "new app installed at $APP (same-directory rename)"

# --- installed verification ----------------------------------------------------
INSTALL_ARGS=(--app "$APP" --head "$HEAD_SHA" --port "$PORT" --build "$BUILD")
if [ -n "$VERSION" ]; then INSTALL_ARGS+=(--version "$VERSION"); fi
INSTALLED_JSON="$("$NODE_TOOL" "$HELPER" verify-installed "${INSTALL_ARGS[@]}")" || die "installed app metadata verification failed"
NEW_VERSION="$(json_field "$INSTALLED_JSON" version)"
/usr/bin/plutil -lint "$APP/Contents/Info.plist" >/dev/null || die "installed Info.plist failed plutil -lint"
/usr/bin/codesign --verify --deep --strict "$APP" >/dev/null 2>&1 || die "installed app failed codesign verification"
say "installed metadata verified: version $NEW_VERSION, build $BUILD, sourceCommit $HEAD_SHA"

# --- LaunchServices registration ------------------------------------------------
[ -x "$LSREGISTER_BIN" ] || die "lsregister not executable: $LSREGISTER_BIN"
"$LSREGISTER_BIN" -f "$APP" >/dev/null 2>&1 || die "LaunchServices registration failed for $APP"
say "LaunchServices registered"

# --- Dock tile file-label (backup retained) ------------------------------------
if [ "$DOCK_BACKED_UP" = "1" ] && [ -f "$BACKUP_DIR/com.apple.dock.plist" ]; then
  DOCK_NEW="$WORK_DIR/dock-new.plist"
  if DOCK_RESULT="$("$NODE_TOOL" "$HELPER" update-dock --exported-plist "$BACKUP_DIR/com.apple.dock.plist" --out "$DOCK_NEW" --app-path "$APP" --legacy-app-path "$LEGACY_APP" --label "$DOCK_LABEL")"; then
    DOCK_MATCHED="$(json_field "$DOCK_RESULT" matched)"
    DOCK_CHANGED_COUNT="$(json_field "$DOCK_RESULT" changed)"
    if [ "${DOCK_CHANGED_COUNT:-0}" -gt 0 ]; then
      if /usr/bin/defaults import "$DOCK_PLIST" "$DOCK_NEW" >/dev/null 2>&1; then
        DOCK_CHANGED=1
        if [ -x "$KILLALL_BIN" ]; then
          "$KILLALL_BIN" Dock >/dev/null 2>&1 || warn "killall Dock failed; the Dock label will refresh on next Dock restart"
        fi
        say "Dock tile file-label updated to '$DOCK_LABEL' (backup in $BACKUP_DIR/com.apple.dock.plist)"
      else
        warn "could not import the updated Dock preferences; original Dock settings untouched"
      fi
    else
      say "Dock tile file-label: no update needed (matched tiles: ${DOCK_MATCHED:-0})"
    fi
  else
    warn "Dock tile file-label update skipped (could not process exported Dock plist)"
  fi
else
  say "Dock tile file-label update skipped (no exported Dock preferences)"
fi

# --- relaunch via open + wait for health/title/commit --------------------------
[ -x "$OPEN_BIN" ] || die "open command is not executable: $OPEN_BIN"
LAUNCH_ATTEMPTED=1
"$OPEN_BIN" -n "$APP" || die "open failed for $APP"
say "relaunched with open; waiting up to ${HEALTH_TIMEOUT}s for health app='$APP_NAME', version '$NEW_VERSION' and '/' title ..."
if ! "$NODE_TOOL" "$HELPER" wait-health --port "$PORT" --app "$APP_NAME" --version "$NEW_VERSION" --head "$HEAD_SHA" --app-path "$APP" --timeout "$HEALTH_TIMEOUT" > "$WORK_DIR/health.json"; then
  die "new app did not pass loopback health/title/commit verification within ${HEALTH_TIMEOUT}s"
fi
HEALTH_RESULT="$(cat "$WORK_DIR/health.json")"
HEALTH_TITLE="$(json_field "$HEALTH_RESULT" title)"
say "health verified: app=$APP_NAME version=$NEW_VERSION title=${HEALTH_TITLE:-(empty)} sourceCommit=$HEAD_SHA (installed package-info.json)"

# --- success -------------------------------------------------------------------
ROLLBACK_PENDING=0
"$NODE_TOOL" -e 'const fs=require("fs"); const [receipt, sha, branch, version, build, target, oldApp, legacyApp, legacyMigrated, dataDir, l4, skipped] = process.argv.slice(1); fs.writeFileSync(receipt, JSON.stringify({ schema: 1, deployedAt: new Date().toISOString(), sourceCommit: sha, sourceBranch: branch, appName: "Vanthor Dev", version, build, target, previousAppBackup: oldApp || null, legacyAppBackup: legacyApp || null, legacyAppMigrated: legacyMigrated === "true", backupDirectory: dataDir, l4Log: l4 || null, l4Skipped: skipped === "1" }, null, 2) + "\n", { mode: 0o600 });' "$BACKUP_DIR/deploy-receipt.json" "$HEAD_SHA" "$BRANCH_NAME" "$NEW_VERSION" "$BUILD" "$APP" "$BACKUP_OLD_APP" "$BACKUP_LEGACY_APP" "$LEGACY_APP_EXISTS" "$BACKUP_DIR" "$L4_LOG" "$SKIP_L4" || warn "could not write deploy receipt"
say "DEPLOYED $APP_NAME $NEW_VERSION ($BUILD) commit $HEAD_SHA -> $APP"
say "old app backup: ${BACKUP_OLD_APP:-none (first install)}; data/dock backup: $BACKUP_DIR"
if [ "$LEGACY_APP_EXISTS" = "true" ]; then
  say "migration: legacy $LEGACY_APP_FILE_NAME preserved at ${BACKUP_LEGACY_APP:-none}; canonical $APP_FILE_NAME is now active; data/profile/log directories unchanged"
fi
say "rollback: on any failure after replacement the old app is restored and relaunched"
exit 0
