# Vanthor — interim macOS browser wrapper

This directory contains the **interim personal-install macOS app wrapper**, not a second application and not the V6.3 native host:

- It launches/reuses the **one authoritative local runtime** through `scripts/shall.mjs start --profile-config <bundle config> --timeout 30000 --json`.
- It opens the V3 workspace (`http://127.0.0.1:<effective-port>/v3`) in the default browser after a bounded loopback health check.
- The runtime is detached, so closing the browser window or quitting the launcher **keeps authorized background work running**.
- Re-opening the app reuses the healthy runtime (PID/health verified) and opens the workspace again.
- No paid signing, notarization, distribution service, Docker or Tauri build toolchain is required for personal installation.

The **V6.3 native Swift/WKWebView host** is a separate implementation and is not built or installed by this script. This wrapper is the browser-hosted interim option; starting this app does not launch or embed the native host.

The template bundle path is **`packaging/macos/Vanthor.app`**. New builds, the native-host build script and the staging packager emit **`Vanthor.app`** for the Stable channel and **`Vanthor Dev.app`** for the Development channel.

> **Compatibility path (legacy installed bundle alias):** the previous installed filename `~/Applications/Shall Control Center.app` (and the Development channel's `Shall Control Center Dev.app`) is accepted only as a migration alias. When the installer or Development deploy finds that legacy bundle, it moves it to a hidden timestamped backup in the same directory (`.Shall Control Center.app.backup-<timestamp>-<pid>`), then installs the canonical `Vanthor.app` / `Vanthor Dev.app`. A failed install restores the legacy bundle at its original path; a successful migration keeps the hidden backup for manual rollback. Existing bundle id `com.shall.controlcenter.personal`, native host executable `ShallHost`, launcher executable `Shall`, icon file `Shall.icns`, launcher log directory and runtime profile/data/log directories are **not renamed**, so existing installs and data keep working without a data migration.

## Install locally

```bash
bash scripts/install-macos-app.sh
open "$HOME/Applications/Vanthor.app"
```

The installer creates `~/Applications/Vanthor.app` (or `<target>/Vanthor.app`). If a legacy `Shall Control Center.app` bundle from an earlier install is present in the target directory it is moved to a hidden backup and replaced by `Vanthor.app`; the backup stays in place for manual rollback. The installer records the local repository path, the absolute Node executable path and the preferred port in the bundle's `Contents/Resources/runtime-config` (mode `0644`, shell-compatible quoted values). The launcher reads that bundle config as data — it never sources or evaluates it. `SHALL_PORT=4123 bash scripts/install-macos-app.sh` sets a different preferred port.

`--target <Applications directory>` installs into another directory (used by tests and supported for space/Unicode paths). The installer stages inside that directory, validates the Info.plist (`plutil -lint`), launcher syntax (`bash -n`) and bundle identity before replacing anything. An existing owned bundle is moved to a hidden timestamped backup entry in the same directory; it is restored automatically if the new bundle fails post-install validation, and is kept afterwards for manual rollback. An unrelated target or a bundle with another identity is refused and left untouched — at both the canonical `Vanthor.app` path and the legacy compatibility path. The installer does not modify system security settings, launch-at-login or network configuration. It writes no fixed shared `/tmp` log. Runtime profile, database and log directories (`~/Library/Application Support/shall-control-center*`, `~/Library/Logs/Shall Control Center*`) are never moved or rewritten by the installer.

Launcher output and errors go to `~/Library/Application Support/Shall Control Center/Logs/launcher.log` (or `Contents/Resources/Logs` inside the bundle if `HOME` is unavailable). That log directory is a stable compatibility identifier. Runtime logs remain under the operations CLI (`node scripts/shall.mjs logs`).

## What is verified

- `Info.plist` passes `plutil -lint`.
- Launcher shell passes `bash -n`.
- `node --test apps/local-runtime/test/v63-installer.test.js` runs temp-HOME/temp-target installs with spaces, apostrophes and Unicode paths and a minimal `PATH`; it checks config mode/quoting, canonical `--profile-config` invocation, effective-port handling, bounded health failure, loud logged errors, legacy `%q` config, backup/rollback safety, migration of a legacy `Shall Control Center.app` install, refusal of unrelated targets and that a stray `~/Applications/Contents` config is never read or executed. The tests never use the real `~/Applications`.
- The underlying runtime start/reuse and `/v3` rendering are covered by the runtime tests and browser audit.

## Limitations

- This is a browser-hosted workspace inside a real macOS `.app` bundle, **not** a native Tauri/AppKit/WKWebView window. The separate V6.3 native host adds a real native webview; this README does not claim this wrapper provides one.
- No multi-window/project windows, Finder "open project", deep-link registration, native menus, menu-bar status, launch-at-login or notarized distribution. Personal local use only; no public distribution claim.
- The runtime must be running on this Mac for work to execute. If the Mac sleeps, cellular remote clients see the relay/host as unavailable until it wakes.
- The installer is a personal local installer: no signed package, pkg installer, App Store distribution or automatic update channel.
