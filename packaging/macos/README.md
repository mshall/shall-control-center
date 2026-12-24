# Vanthor — interim macOS browser wrapper

This directory contains the **interim personal-install macOS app wrapper**, not a second application and not the V6.3 native host:

- It launches/reuses the **one authoritative local runtime** through `scripts/shall.mjs start --profile-config <bundle config> --timeout 30000 --json`.
- It opens the V3 workspace (`http://127.0.0.1:<effective-port>/v3`) in the default browser after a bounded loopback health check.
- The runtime is detached, so closing the browser window or quitting the launcher **keeps authorized background work running**.
- Re-opening the app reuses the healthy runtime (PID/health verified) and opens the workspace again.
- No paid signing, notarization, distribution service, Docker or Tauri build toolchain is required for personal installation.

The **V6.3 native Swift/WKWebView host** is a separate implementation and is not built or installed by this script. This wrapper is the browser-hosted interim option; starting this app does not launch or embed the native host.

> **Compatibility path:** the bundle directory, executable and icon filename keep their original technical names (`Shall Control Center.app`, `Contents/MacOS/Shall`, `Shall.icns`) so existing install, update and launcher scripts keep working. Finder, the Dock, menus, windows and alerts show **Vanthor** through `CFBundleDisplayName`/`CFBundleName` and the native host strings. Renaming those technical paths needs a coordinated installer/updater migration.

## Install locally

```bash
bash scripts/install-macos-app.sh
open "$HOME/Applications/Shall Control Center.app"
```

The installer creates `~/Applications/Shall Control Center.app` and records the local repository path, the absolute Node executable path and the preferred port in the bundle's `Contents/Resources/runtime-config` (mode `0644`, shell-compatible quoted values). The launcher reads that bundle config as data — it never sources or evaluates it. `SHALL_PORT=4123 bash scripts/install-macos-app.sh` sets a different preferred port.

`--target <Applications directory>` installs into another directory (used by tests and supported for space/Unicode paths). The installer stages inside that directory, validates the Info.plist (`plutil -lint`), launcher syntax (`bash -n`) and bundle identity before replacing anything. An existing wrapper is moved to a timestamped `.Shall Control Center.app.backup-...` entry in the same directory; it is restored automatically if the new bundle fails post-install validation, and is kept afterwards for manual rollback. An unrelated target or a bundle with another identity is refused and left untouched. The installer does not modify system security settings, launch-at-login or network configuration. It writes no fixed shared `/tmp` log.

Launcher output and errors go to `~/Library/Application Support/Shall Control Center/Logs/launcher.log` (or `Contents/Resources/Logs` inside the bundle if `HOME` is unavailable). Runtime logs remain under the operations CLI (`node scripts/shall.mjs logs`).

## What is verified

- `Info.plist` passes `plutil -lint`.
- Launcher shell passes `bash -n`.
- `node --test apps/local-runtime/test/v63-installer.test.js` runs a temp-HOME/temp-target install with spaces, apostrophes and Unicode paths and a minimal `PATH`; it checks config mode/quoting, canonical `--profile-config` invocation, effective-port handling, bounded health failure, loud logged errors, legacy `%q` config, backup/rollback safety, refusal of unrelated targets and that a stray `~/Applications/Contents` config is never read or executed. The tests never use the real `~/Applications`.
- The underlying runtime start/reuse and `/v3` rendering are covered by the runtime tests and browser audit.

## Limitations

- This is a browser-hosted workspace inside a real macOS `.app` bundle, **not** a native Tauri/AppKit/WKWebView window. The separate V6.3 native host adds a real native webview; this README does not claim this wrapper provides one.
- No multi-window/project windows, Finder "open project", deep-link registration, native menus, menu-bar status, launch-at-login or notarized distribution. Personal local use only; no public distribution claim.
- The runtime must be running on this Mac for work to execute. If the Mac sleeps, cellular remote clients see the relay/host as unavailable until it wakes.
- The installer is a personal local installer: no signed package, pkg installer, App Store distribution or automatic update channel.
