#!/bin/bash
# Build the native Vanthor macOS host (AppKit + WKWebView) with
# swiftc into a local, ad-hoc-signed staging .app. No paid signing is used.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BUILD_DIR="$ROOT/packaging/macos/native/build"
CONFIG_SRC=""

usage() {
  cat <<'EOF'
Usage: scripts/build-macos-native-host.sh [--output <directory>] [--config <runtime-config>]

Builds:
  <output>/Shall Control Center.app

--output defaults to packaging/macos/native/build. --config optionally copies an
isolated or installed runtime-config into Contents/Resources/runtime-config.
Without --config the staged app has no profile and shows a configuration alert.
The build is ad-hoc signed ("codesign --sign -"); it requires no paid identity.
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --output)
      [ "$#" -ge 2 ] || { echo "--output requires a directory" >&2; exit 2; }
      BUILD_DIR="$2"
      shift 2
      ;;
    --config)
      [ "$#" -ge 2 ] || { echo "--config requires a file" >&2; exit 2; }
      CONFIG_SRC="$2"
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown argument: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

if [ "$(uname -s)" != "Darwin" ]; then
  echo "The native macOS host can only be built on macOS." >&2
  exit 1
fi

SOURCE="$ROOT/packaging/macos/native/ShallHost.swift"
TEMPLATE="$ROOT/packaging/macos/Shall Control Center.app"
ICON_SRC="$TEMPLATE/Contents/Resources/Shall.icns"
BRAND_ICON="$ROOT/brand/vanthor/app-icons/macos/Vanthor.icns"
# Transitional fallback while the approved w702 icon master is not present.
[ -f "$BRAND_ICON" ] || BRAND_ICON="$ROOT/brand/shall-53B/derivatives/macos/Shall.icns"

[ -f "$SOURCE" ] || { echo "Host source missing: $SOURCE" >&2; exit 1; }
[ -f "$ICON_SRC" ] || { echo "Approved icon resource missing: $ICON_SRC" >&2; exit 1; }
[ -f "$BRAND_ICON" ] || { echo "Approved Vanthor brand icon missing: $BRAND_ICON" >&2; exit 1; }
if ! cmp -s "$ICON_SRC" "$BRAND_ICON"; then
  echo "The app-template icon does not match the approved Vanthor brand icon." >&2
  exit 1
fi

mkdir -p "$BUILD_DIR"
BUILD_DIR="$(cd "$BUILD_DIR" && pwd)"
if [ "$BUILD_DIR" = "/" ]; then
  echo "Refusing to use / as the build output directory." >&2
  exit 1
fi
APP="$BUILD_DIR/Shall Control Center.app"
case "$APP" in
  "$BUILD_DIR"/*) ;;
  *) echo "Refusing an unexpected build target: $APP" >&2; exit 1 ;;
esac

SWIFTC="$(xcrun --find swiftc 2>/dev/null || command -v swiftc || true)"
if [ -z "$SWIFTC" ]; then
  echo "swiftc was not found. Install the Xcode Command Line Tools (xcode-select --install)." >&2
  exit 1
fi
if ! command -v codesign >/dev/null 2>&1; then
  echo "codesign was not found; ad-hoc bundle signing is required for the staged app." >&2
  exit 1
fi
if [ -n "$CONFIG_SRC" ] && [ ! -f "$CONFIG_SRC" ]; then
  echo "Profile config not found: $CONFIG_SRC" >&2
  exit 1
fi

rm -rf -- "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp "$ICON_SRC" "$APP/Contents/Resources/Shall.icns"

SDKROOT="$(xcrun --sdk macosx --show-sdk-path 2>/dev/null || true)"
COMPILE_ARGS=(
  -O
  -whole-module-optimization
  -swift-version 5
  -strict-concurrency=minimal
  -target "$(uname -m)-apple-macos13.0"
  -framework AppKit
  -framework WebKit
)
if [ -n "$SDKROOT" ]; then
  COMPILE_ARGS+=(-sdk "$SDKROOT")
fi

"$SWIFTC" "${COMPILE_ARGS[@]}" -o "$APP/Contents/MacOS/ShallHost" "$SOURCE"
chmod 755 "$APP/Contents/MacOS/ShallHost"

cat > "$APP/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key><string>en</string>
  <key>CFBundleDisplayName</key><string>Vanthor</string>
  <key>CFBundleExecutable</key><string>ShallHost</string>
  <key>CFBundleIconFile</key><string>Shall.icns</string>
  <key>CFBundleIdentifier</key><string>com.shall.controlcenter.personal</string>
  <key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
  <key>CFBundleName</key><string>Vanthor</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>3.1.0</string>
  <key>CFBundleVersion</key><string>301</string>
  <key>LSApplicationCategoryType</key><string>public.app-category.developer-tools</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>NSAppTransportSecurity</key>
  <dict>
    <key>NSAllowsLocalNetworking</key><true/>
    <key>NSExceptionDomains</key>
    <dict>
      <key>127.0.0.1</key>
      <dict>
        <key>NSExceptionAllowsInsecureHTTPLoads</key><true/>
        <key>NSIncludesSubdomains</key><false/>
      </dict>
      <key>localhost</key>
      <dict>
        <key>NSExceptionAllowsInsecureHTTPLoads</key><true/>
        <key>NSIncludesSubdomains</key><false/>
      </dict>
    </dict>
  </dict>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSHumanReadableCopyright</key><string>Personal local workspace. Private use only.</string>
  <key>NSPrincipalClass</key><string>NSApplication</string>
  <key>LSUIElement</key><false/>
</dict>
</plist>
PLIST

/usr/bin/plutil -lint "$APP/Contents/Info.plist" >/dev/null

if [ -n "$CONFIG_SRC" ]; then
  install -m 600 "$CONFIG_SRC" "$APP/Contents/Resources/runtime-config"
fi

# Ad-hoc signing only. This is deliberately not a Developer ID/notarization claim.
/usr/bin/xattr -cr "$APP" 2>/dev/null || true
codesign --force --timestamp=none --sign - "$APP" >/dev/null
codesign --verify --deep --strict --verbose=2 "$APP" >/dev/null

EXECUTABLE="$APP/Contents/MacOS/ShallHost"
[ -x "$EXECUTABLE" ] || { echo "Built executable is missing or not executable: $EXECUTABLE" >&2; exit 1; }

printf 'Built: %s\n' "$APP"
printf 'Executable: %s\n' "$EXECUTABLE"
printf 'Bundle ID: com.shall.controlcenter.personal\n'
printf 'Signing: ad-hoc only (no paid signing)\n'
printf 'Executable SHA-256: %s\n' "$(shasum -a 256 "$EXECUTABLE" | awk '{print $1}')"
if [ -n "$CONFIG_SRC" ]; then
  printf 'Profile config: %s\n' "$APP/Contents/Resources/runtime-config"
else
  printf 'Profile config: not staged (pass --config <runtime-config> to include one)\n'
fi
