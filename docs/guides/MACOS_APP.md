# Vanthor — installed macOS app guide

> **State as recorded at V6.3 (2026-12-21).** The installed bundle still uses the stable legacy app identifiers (`Shall Control Center.app`, `ShallHost`, `com.shall.controlcenter.personal`, `Shall.icns`, the legacy 53B icon). They are compatibility identifiers, not current branding; the canonical product identity is **Vanthor** (Arabic **فانثور**). See [Vanthor identity and RTL usage](vanthor-identity.md).

## Current installed state (V6.3, 2026-12-21)

- **Installed app:** `~/Applications/Shall Control Center.app` (native AppKit + WKWebView host `ShallHost`, bundle id `com.shall.controlcenter.personal`, version 3.1.0, legacy 53B icon as a compatibility asset, local ad-hoc signature verified by `codesign --verify --deep --strict`).
- **Runtime profile:** `~/Applications/Shall Control Center.app/Contents/Resources/runtime-config` — `SHALL_ROOT` points to the active development checkout `~/Documents/Peraonal/Work/ShallControlCenter`, Node `/usr/local/bin/node`, port `3995`.
- **Runtime authority:** canonical `vanthor` CLI (implementation path `scripts/shall.mjs`; `shall-control-center` is the deprecated compatibility alias); profile precedence explicit `--port` > profile `SHALL_PORT` > env `PORT` > generic 3985. A healthy managed runtime is reused; starting again with 3985 while profile runtime 3995 is healthy returns `alreadyRunning` (exit 3, actual 3995) and does not spawn another runtime.
- **Previous install preserved:** `~/Applications/.Shall Control Center.app.backup-20261221-221907-63853` (old browser-wrapper bundle). A generic rollback is: quit the current app, move the installed bundle aside, move the chosen backup back to `~/Applications/Shall Control Center.app`, and relaunch. Nothing outside ~/Applications or the separate old Chrome PWA was modified.
- **Old Chrome shortcut:** `~/Applications/Chrome Apps.localized/Shall Control Center.app` and its existing Dock pin were left in place as rollback; the Dock pin still targets the Chrome shortcut. The native app is not yet the pinned Dock target.
- **Logs:** `~/Library/Logs/Shall Control Center/native-host.log` (host) and `~/Library/Application Support/shall-control-center/logs/local-runtime.log` (runtime).

## What was actually verified

1. Native host built with `scripts/build-macos-native-host.sh`, ad-hoc signed, values validated by `--check-config`.
2. Isolated temp install on port 3997 / temp state dir with spaces: cold start created one runtime, warm start reused same PID, quit stopped the runtime, owner runtime on 3995 stayed healthy.
3. Installer upgrade to the real `~/Applications` bundle succeeded and kept the old bundle as backup.
4. Installed app launched against the owner profile: it reused the existing healthy runtime on 3995 and host log recorded `workspace loaded path=/v3` with one host and one runtime.
5. With no active prompt runs, actual installed app was deliberately quit via its Apple event: host exited, owned runtime 3995 stopped, health went down. Cold launch via LaunchServices (`open -n`) then started one runtime (pid 77789) and loaded `/v3` (host pid 77604).
6. Quit is a full stop; closing a window is designed to keep the detached runtime alive (native source/static tests only for physical Cmd+W/minimize/hide/Dock focus so far).

## Dock re-pin — manual owner step still required

The actual pinned Dock icon is still the old Chrome app shortcut. To finish the one-click Dock acceptance:

1. In Finder choose Go → Go to Folder and open `~/Applications`.
2. Open `Shall Control Center.app` directly in that folder (outside `Chrome Apps.localized`).
3. Use **Options → Keep in Dock** on the running native app, or drag that verified `.app` into the Dock.
4. Verify **Options → Show in Finder** resolves to `~/Applications/Shall Control Center.app`, not Chrome Apps.localized.
5. Quit the native app fully, then click the **new** pinned Dock icon and confirm the app opens the working UI without Terminal/manual server start. Only after that observation can the answer to the owner's exact question be **Yes**. Remove only the old Chrome shortcut once the new pin works; keep the old PWA/backup until then.

`sharing`, OS login-item registration, Launch at Login real sign-in test, physical Cmd+Q/Cmd+W dialog interactions, and menu-bar status are not yet verified. No paid activation, Dock database rewrite, unrelated Dock item change or global security change was performed.

## Safe repair / diagnostics

- Rebuild native host: `bash scripts/build-macos-native-host.sh` (outputs ad-hoc staging under `packaging/macos/native/build`).
- Reinstall/upgrade safely: `bash scripts/install-macos-app.sh` (stages and validates before replacing; backup created; no deletion of unrelated apps).
- CLI status: `vanthor status --profile-config "$HOME/Applications/Shall Control Center.app/Contents/Resources/runtime-config" --json`.
- Stop only the verified profile runtime: `vanthor stop --profile-config "$HOME/Applications/Shall Control Center.app/Contents/Resources/runtime-config" --json`.
- The equivalent legacy invocation `node scripts/shall.mjs …` accepts the same arguments. The profile-path variable is canonical `VANTHOR_PROFILE_CONFIG` with legacy `SHALL_PROFILE_CONFIG` fallback; the profile file’s `SHALL_ROOT`, `SHALL_NODE_BIN` and `SHALL_PORT` keys remain the unchanged legacy format.
- If node/checkout move, update profile values via the installer or edit `runtime-config` using the documented `SHALL_ROOT='…'`, `SHALL_NODE_BIN='…'`, `SHALL_PORT='3995'` format; the host rejects malformed/unknown values and safe-expands nothing.
