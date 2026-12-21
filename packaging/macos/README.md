# Shall Control Center — lightweight macOS application wrapper

This is a local personal-install app bundle, not a second application:

- It launches/reuses the **one authoritative local runtime** (`scripts/shall.mjs start --port 3995`).
- It opens the V3 workspace (`http://127.0.0.1:3995/v3`) in the default browser.
- The runtime is detached, so closing the browser window or quitting the launcher **keeps authorized background work running**.
- Re-opening the app reuses the healthy runtime (PID/health verified) and opens the workspace again.
- No paid signing, notarization, distribution service, Docker or Tauri build toolchain is required for personal installation.

## Install locally

```bash
bash scripts/install-macos-app.sh
open "$HOME/Applications/Shall Control Center.app"
```

The installer creates `~/Applications/Shall Control Center.app` and records the local repository path and Node executable inside the bundle. It does not modify system security settings, launch-at-login or network configuration.

## What is verified

- `Info.plist` passes `plutil -lint`.
- Launcher shell passes `bash -n`.
- `scripts/install-macos-app.sh --target <temp>` creates a complete bundle with configured runtime path, Node path and executable launcher.
- The underlying runtime start/reuse and `/v3` rendering are covered by the runtime tests and browser audit.

## Limitations

- This is a browser-hosted workspace inside a real macOS `.app` bundle, not a native Tauri/native webview window. Tauri/native packaging remains a future choice if the owner wants true native windows, a menu-bar item, native notifications or launch-at-login.
- No multi-window/project windows, Finder "open project", deep-link registration, native menus, menu-bar status or notarized distribution. Personal local use only; no public distribution claim.
- The runtime must be running on this Mac for work to execute. If the Mac sleeps, cellular remote clients see the relay/host as unavailable until it wakes.
- Dock icon/bundle uses the default application icon until an `.icns` asset is added.
