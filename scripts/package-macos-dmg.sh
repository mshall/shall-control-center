#!/bin/bash
# V6.4 — reproducible macOS staging package + drag-to-Applications DMG workflow.
#
# Builds a self-contained .app for one channel (Stable | Development):
#   - the ad-hoc-signed native AppKit/WKWebView host (built from the verified
#     Swift source via scripts/build-macos-native-host.sh)
#   - a bundled Node runtime, bundled runtime source and production dependencies
#   - approved brand assets, editor assets, game reference assets and migrations
#   - one validated offline help bundle + static site built from docs/help,
#     plus the source copy at the runtime's module-relative help path
#   - channel bundle id / app name / window title / profile directory / port
# Then wraps the .app with an /Applications symlink into a UDZO DMG via hdiutil
# and writes a size + sha256 manifest for every staged file and the DMG.
#
# Staging only: the default output is a fresh temp directory. Nothing is copied
# to /Applications, no paid signing/notarization is used or claimed, and the
# owner's runtime profile (port 3995) is never touched.
set -euo pipefail

SCRIPT_DIR="$(cd -P "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd -P "$SCRIPT_DIR/.." && pwd)"
HELPER="$ROOT/scripts/v64-package-helpers.mjs"
HELP_BUILDER="$ROOT/scripts/build-help-bundle.mjs"

usage() {
  cat <<'EOF'
Usage: scripts/package-macos-dmg.sh [options]
       scripts/package-macos-dmg.sh --verify <package-manifest.json>

Builds a staging .app and drag-to-Applications .dmg for one channel.

Options:
  --channel <stable|development>  Channel to package (default: stable).
  --output <directory>            Output directory. Must be new or empty.
                                  Default: a fresh temp directory (mktemp -d).
  --port <1..65535>               Preferred loopback port baked into the profile.
                                  Default: stable 3995, development 3996.
  --version <x.y.z>               Package version override. Must match the runtime
                                  source version (default: derived from package.json,
                                  scripts/shall.mjs VERSION and the runtime health version).
  --build <integer>               CFBundleVersion (default 301).
  --node <path>                   Node >=22.5 binary to bundle (default: node on PATH).
  --no-dmg                        Assemble and validate the staging .app only.
  --keep-work                     Keep the intermediate work directory.
  --verify <manifest.json>        Re-hash an existing package from its manifest.
  -h, --help                      Show this help.

Outputs (in --output):  Vanthor.app / Vanthor Dev.app, <dmg file>, package-manifest.json
Default channel plan (visible app name and canonical Vanthor app filename):
  stable       Vanthor        Vanthor.app      com.shall.controlcenter.personal  port 3995
  development  Vanthor Dev    Vanthor Dev.app  com.shall.controlcenter.dev       port 3996

Legacy compatibility alias: an already-installed ~/Applications/Shall Control
Center*.app bundle is migrated only by scripts/install-macos-app.sh or
scripts/deploy-macos-dev.sh (hidden backup + rollback); packaging never emits
the legacy filename. Stable identifiers (bundle id, ShallHost, Shall.icns,
profile/data/log directories) are unchanged.

Signing: ad-hoc only. This workflow never claims a Developer ID signature or
notarization. The DMG is a staging artifact, not a Gatekeeper-approved release.
EOF
}

die() {
  printf 'package-macos-dmg: %s\n' "$1" >&2
  exit 1
}

CHANNEL="stable"
OUTPUT_DIR=""
PORT=""
VERSION=""
VERSION_SET=0
BUILD="301"
NODE_BIN=""
MAKE_DMG=1
KEEP_WORK=0
VERIFY_MANIFEST=""

while [ "$#" -gt 0 ]; do
  case "$1" in
    --channel)
      [ "$#" -ge 2 ] || die "--channel needs a value"
      CHANNEL="$2"; shift 2 ;;
    --channel=*) CHANNEL="${1#--channel=}"; shift ;;
    --output)
      [ "$#" -ge 2 ] || die "--output needs a directory"
      OUTPUT_DIR="$2"; shift 2 ;;
    --output=*) OUTPUT_DIR="${1#--output=}"; shift ;;
    --port)
      [ "$#" -ge 2 ] || die "--port needs a value"
      PORT="$2"; shift 2 ;;
    --port=*) PORT="${1#--port=}"; shift ;;
    --version)
      [ "$#" -ge 2 ] || die "--version needs a value"
      VERSION="$2"; VERSION_SET=1; shift 2 ;;
    --version=*) VERSION="${1#--version=}"; VERSION_SET=1; shift ;;
    --build)
      [ "$#" -ge 2 ] || die "--build needs a value"
      BUILD="$2"; shift 2 ;;
    --build=*) BUILD="${1#--build=}"; shift ;;
    --node)
      [ "$#" -ge 2 ] || die "--node needs a path"
      NODE_BIN="$2"; shift 2 ;;
    --node=*) NODE_BIN="${1#--node=}"; shift ;;
    --no-dmg) MAKE_DMG=0; shift ;;
    --keep-work) KEEP_WORK=1; shift ;;
    --verify)
      [ "$#" -ge 2 ] || die "--verify needs a manifest path"
      VERIFY_MANIFEST="$2"; shift 2 ;;
    --verify=*) VERIFY_MANIFEST="${1#--verify=}"; shift ;;
    -h|--help) usage; exit 0 ;;
    --) shift; break ;;
    -*) die "unknown option: $1 (see --help)" ;;
    *) die "unexpected argument: $1 (see --help)" ;;
  esac
done
[ "$#" -eq 0 ] || die "unexpected argument: $1 (see --help)"
if [ "$VERSION_SET" = "1" ] && [ -z "$VERSION" ]; then
  die "--version needs a non-empty value"
fi

if ! command -v node >/dev/null 2>&1; then
  die "node was not found on PATH (build-time tool; the packaged app bundles its own runtime)"
fi
BUILD_NODE="$(command -v node)"
[ -x "$BUILD_NODE" ] || die "node on PATH is not executable: $BUILD_NODE"

if [ -n "$VERIFY_MANIFEST" ]; then
  exec "$BUILD_NODE" "$HELPER" verify --manifest "$VERIFY_MANIFEST"
fi

[ "$(uname -s)" = "Darwin" ] || die "this packaging workflow requires macOS"
for tool in hdiutil codesign plutil xattr ditto swiftc npm git awk; do
  command -v "$tool" >/dev/null 2>&1 || die "required build tool not found on PATH: $tool"
done
[ -f "$HELPER" ] || die "packaging helper missing: $HELPER"
[ -f "$HELP_BUILDER" ] || die "help bundle builder missing: $HELP_BUILDER"

if [ -n "$NODE_BIN" ]; then
  case "$NODE_BIN" in
    /*) ;;
    *) NODE_BIN="$(pwd -P)/$NODE_BIN" ;;
  esac
else
  NODE_BIN="$BUILD_NODE"
fi
[ -x "$NODE_BIN" ] || die "--node is not an executable file: $NODE_BIN"

PLAN_ARGS=(plan --channel "$CHANNEL" --build "$BUILD")
if [ "$VERSION_SET" = "1" ]; then PLAN_ARGS+=(--version "$VERSION"); fi
if [ -n "$PORT" ]; then PLAN_ARGS+=(--port "$PORT"); fi
plan_field() { "$BUILD_NODE" "$HELPER" "${PLAN_ARGS[@]}" --field "$1"; }

APP_NAME="$(plan_field appName)"
APP_FILE_NAME="$(plan_field appFileName)"
BUNDLE_ID="$(plan_field bundleId)"
PROFILE_NAME="$(plan_field profileName)"
VOLUME_NAME="$(plan_field volumeName)"
DMG_FILE_NAME="$(plan_field dmgFileName)"
PORT_VALUE="$(plan_field port)"

# --- output + work directories ------------------------------------------------
if [ -z "$OUTPUT_DIR" ]; then
  OUTPUT_DIR="$(mktemp -d "${TMPDIR:-/tmp}/shall-v64-dmg-${CHANNEL}.XXXXXX")" || die "cannot create temp output directory"
  OUTPUT_IS_TEMP=1
else
  case "$OUTPUT_DIR" in
    /*) ;;
    *) OUTPUT_DIR="$(pwd -P)/$OUTPUT_DIR" ;;
  esac
  if [ -e "$OUTPUT_DIR" ]; then
    [ -d "$OUTPUT_DIR" ] || die "output path exists and is not a directory: $OUTPUT_DIR"
    [ -z "$(ls -A "$OUTPUT_DIR")" ] || die "output directory is not empty (refusing to overwrite): $OUTPUT_DIR"
  else
    mkdir -p "$OUTPUT_DIR" || die "cannot create output directory: $OUTPUT_DIR"
  fi
  OUTPUT_DIR="$(cd -P "$OUTPUT_DIR" && pwd)" || die "cannot resolve output directory: $OUTPUT_DIR"
  OUTPUT_IS_TEMP=0
fi

WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/shall-v64-dmg-work-${CHANNEL}.XXXXXX")" || die "cannot create work directory"
MOUNT_DIR=""
MOUNTED=0

cleanup() {
  local status=$?
  if [ "$MOUNTED" = "1" ] && [ -n "$MOUNT_DIR" ]; then
    /usr/bin/hdiutil detach "$MOUNT_DIR" -force >/dev/null 2>&1 || true
  fi
  if [ "$KEEP_WORK" = "1" ]; then
    printf 'Work directory kept: %s\n' "$WORK_DIR" >&2
  elif [ -n "$WORK_DIR" ] && [ -d "$WORK_DIR" ]; then
    case "$WORK_DIR" in
      "${TMPDIR:-/tmp}"/shall-v64-dmg-work-*) rm -rf -- "$WORK_DIR" ;;
    esac
  fi
  exit "$status"
}
trap cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

APP_DIR="$OUTPUT_DIR/$APP_FILE_NAME"
DMG_PATH="$OUTPUT_DIR/$DMG_FILE_NAME"

printf '==> Channel %s: %s (%s), port %s\n' "$CHANNEL" "$APP_NAME" "$BUNDLE_ID" "$PORT_VALUE" >&2
printf '==> Output: %s\n' "$OUTPUT_DIR" >&2

# --- 1. verified native host, built from the checkout Swift source -----------
printf '==> Building verified native host (ad-hoc signed) ...\n' >&2
HOST_SUMMARY="$("$BUILD_NODE" "$HELPER" prepare-host --channel "$CHANNEL" --work "$WORK_DIR")"
BUILT_APP="$WORK_DIR/host-build/Vanthor.app"
[ -x "$BUILT_APP/Contents/MacOS/ShallHost" ] || die "native host build did not produce an executable"

# --- 2. assemble the channel .app (runtime, node, launcher, metadata) --------
printf '==> Assembling staging app: %s\n' "$APP_DIR" >&2
ASSEMBLE_ARGS=(assemble-app --channel "$CHANNEL" --built-app "$BUILT_APP" --app "$APP_DIR" --node "$NODE_BIN" --build "$BUILD" --work-root "$WORK_DIR")
if [ "$VERSION_SET" = "1" ]; then ASSEMBLE_ARGS+=(--version "$VERSION"); fi
if [ -n "$PORT" ]; then ASSEMBLE_ARGS+=(--port "$PORT"); fi
APP_SUMMARY="$("$BUILD_NODE" "$HELPER" "${ASSEMBLE_ARGS[@]}")"

# --- 3. DMG: app + Applications symlink, hdiutil create/verify/attach-check ---
if [ "$MAKE_DMG" -eq 1 ]; then
  printf '==> Creating DMG: %s\n' "$DMG_PATH" >&2
  DMG_ROOT="$WORK_DIR/dmg-root"
  mkdir -p "$DMG_ROOT"
  /usr/bin/ditto "$APP_DIR" "$DMG_ROOT/$APP_FILE_NAME" || die "could not stage the app for the DMG"
  ln -s /Applications "$DMG_ROOT/Applications" || die "could not create the Applications symlink"
  /usr/bin/hdiutil create -volname "$VOLUME_NAME" -srcfolder "$DMG_ROOT" -ov -format UDZO "$DMG_PATH" >/dev/null \
    || die "hdiutil create failed"
  /usr/bin/hdiutil verify "$DMG_PATH" >/dev/null || die "hdiutil verify failed"
  MOUNT_DIR="$WORK_DIR/dmg-mount"
  mkdir -p "$MOUNT_DIR"
  /usr/bin/hdiutil attach -nobrowse -noautoopen -readonly -mountpoint "$MOUNT_DIR" "$DMG_PATH" >/dev/null \
    || die "hdiutil attach failed"
  MOUNTED=1
  [ -d "$MOUNT_DIR/$APP_FILE_NAME" ] || die "mounted DMG does not contain $APP_FILE_NAME"
  [ -L "$MOUNT_DIR/Applications" ] || die "mounted DMG is missing the Applications symlink"
  [ "$(readlink "$MOUNT_DIR/Applications")" = "/Applications" ] || die "Applications symlink does not target /Applications"
  cmp -s "$APP_DIR/Contents/MacOS/ShallHost" "$MOUNT_DIR/$APP_FILE_NAME/Contents/MacOS/ShallHost" \
    || die "DMG copy of the native host differs from the staged app"
  cmp -s "$APP_DIR/Contents/MacOS/Shall" "$MOUNT_DIR/$APP_FILE_NAME/Contents/MacOS/Shall" \
    || die "DMG copy of the launcher differs from the staged app"
  cmp -s "$APP_DIR/Contents/Resources/package-info.json" "$MOUNT_DIR/$APP_FILE_NAME/Contents/Resources/package-info.json" \
    || die "DMG copy of package-info.json differs from the staged app"
  /usr/bin/hdiutil detach "$MOUNT_DIR" >/dev/null || die "hdiutil detach failed"
  MOUNTED=0
  MOUNT_DIR=""
else
  printf '==> Skipping DMG creation (--no-dmg)\n' >&2
fi

# --- 4. manifest: every file size + sha256, DMG hash and verification results --
printf '==> Writing manifest + validation ...\n' >&2
FINAL_ARGS=(finalize --output-dir "$OUTPUT_DIR" --app "$APP_DIR" --channel "$CHANNEL" --build "$BUILD")
if [ "$VERSION_SET" = "1" ]; then FINAL_ARGS+=(--version "$VERSION"); fi
if [ -n "$PORT" ]; then FINAL_ARGS+=(--port "$PORT"); fi
if [ "$MAKE_DMG" -eq 1 ]; then FINAL_ARGS+=(--dmg "$DMG_PATH" --dmg-mount-verified); fi
FINAL_SUMMARY="$("$BUILD_NODE" "$HELPER" "${FINAL_ARGS[@]}")"
MANIFEST_PATH="$OUTPUT_DIR/package-manifest.json"
[ -f "$MANIFEST_PATH" ] || die "manifest was not written: $MANIFEST_PATH"

# Re-hash the finished output from the manifest (same code path as --verify).
"$BUILD_NODE" "$HELPER" verify --manifest "$MANIFEST_PATH" >/dev/null \
  || die "post-write manifest verification failed"

# --- 5. summary (machine-readable lines + honest limits) ----------------------
"$BUILD_NODE" -e '
const fs = require("node:fs");
const m = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
const out = process.argv[2];
const lines = [
  `Channel: ${m.channel}`,
  `App: ${out}/${m.app.directory}`,
  m.dmg ? `DMG: ${out}/${m.dmg.file}` : "DMG: not created (--no-dmg)",
  m.dmg ? `DMG size: ${m.dmg.size} bytes` : null,
  m.dmg ? `DMG SHA-256: ${m.dmg.sha256}` : null,
  `App files: ${m.app.fileCount} (${m.app.totalBytes} bytes), symlinks: ${m.app.symlinkCount}`,
  m.help ? `Help bundle: v${m.help.bundle.version} from help source ${m.help.source.version} · export digest ${m.help.bundle.exportDigest}` : null,
  m.help ? `Help review: reviewed=${m.help.review.reviewed}, pendingReview=${m.help.review.pendingReview}, static pages=${m.help.static.pages.length}` : null,
  m.reviewStoreTemplate ? `Help review template: ${m.reviewStoreTemplate.relativePath} sha256=${m.reviewStoreTemplate.sha256} · decisions=${m.reviewStoreTemplate.decidedArticles} · critical pending=${m.reviewStoreTemplate.criticalPending}/${m.reviewStoreTemplate.criticalCount} · events=${m.reviewStoreTemplate.events}` : null,
  `Manifest: ${out}/package-manifest.json`,
  `Bundle ID: ${m.bundleId}`,
  `Port: ${m.port} (profile: ${m.profileName})`,
  `Signing: ${m.signing.mode} only — not Developer ID signed and not notarized`,
  "Staging artifact only — nothing was installed into /Applications",
];
for (const line of lines.filter(Boolean)) console.log(line);
' "$MANIFEST_PATH" "$OUTPUT_DIR"

if [ "$OUTPUT_IS_TEMP" = "1" ]; then
  printf 'Output is a temporary staging directory (default): %s\n' "$OUTPUT_DIR"
fi
