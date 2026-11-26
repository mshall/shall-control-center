#!/bin/bash
# install-device-agent.sh — opt-in installation of the Shall Device Agent as a
# user-space launchd agent (spec §23; no admin privileges, no system daemons).
# Usage:
#   scripts/install-device-agent.sh install <PAIRING_CODE>
#   scripts/install-device-agent.sh uninstall
#   scripts/install-device-agent.sh status
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
LABEL="com.shall.control-center.device-agent"
PLIST_DIR="$HOME/Library/LaunchAgents"
PLIST="$PLIST_DIR/$LABEL.plist"
NODE_BIN="$(command -v node)"

cmd="${1:-status}"

case "$cmd" in
  install)
    code="${2:?pairing code required — create one in the shell (My Devices → New pairing code)}"
    node "$ROOT/scripts/shall-device-agent.mjs" enroll "$code"
    mkdir -p "$PLIST_DIR"
    cat > "$PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>$NODE_BIN</string>
    <string>$ROOT/scripts/shall-device-agent.mjs</string>
    <string>run</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>30</integer>
  <key>StandardOutPath</key><string>$HOME/Library/Application Support/shall-control-center/device-agent/agent.log</string>
  <key>StandardErrorPath</key><string>$HOME/Library/Application Support/shall-control-center/device-agent/agent.log</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>SHALL_RUNTIME_URL</key><string>\${SHALL_RUNTIME_URL:-http://localhost:3000}</string>
  </EnvironmentVariables>
</dict>
</plist>
PLIST
    launchctl bootstrap "gui/$(id -u)" "$PLIST" 2>/dev/null || launchctl load "$PLIST"
    echo "device agent installed and started (user agent, revocable at any time: $0 uninstall)"
    ;;
  uninstall)
    launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || launchctl unload "$PLIST" 2>/dev/null || true
    rm -f "$PLIST"
    echo "device agent stopped and removed (enrollment state preserved; revoke the device in the shell to fully decommission)"
    ;;
  status)
    if [ -f "$PLIST" ]; then echo "installed: $PLIST"; launchctl print "gui/$(id -u)/$LABEL" 2>/dev/null | grep -E "state|pid" || true; else echo "not installed"; fi
    node "$ROOT/scripts/shall-device-agent.mjs" status
    ;;
  *)
    echo "usage: $0 install <PAIRING_CODE> | uninstall | status" >&2; exit 2;;
esac
