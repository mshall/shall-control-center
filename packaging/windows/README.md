# Shall Control Center - Windows x64 portable package

This ZIP is a **portable, per-channel Windows x64 build**: the bundled Node.js
runtime plus the unchanged Shall Control Center local runtime, started by a
PowerShell launcher and shown in an Edge/Chrome app window. There is no
installer, no Windows service, no registry writes and no admin requirement.

> **Verification status:** the archive structure, PE headers, launcher text and
> hashes are checked on the build machine, and the Node launcher host is tested
> with the local Node.js. **Running the `.cmd`/`.ps1` launchers and the bundled
> `node.exe` on a real Windows x64 machine is still UNVERIFIED.** The manual
> matrix to run on Windows is recorded in the source repository at
> `docs/implementation/workstreams/v64-windows.md`.

## Start

1. Extract the whole ZIP (keep the folder structure) to a folder you can write
   to, for example `D:\Apps\Shall Control Center`.
2. Double-click **`Shall Control Center.cmd`** (Development builds use
   `Shall Control Center Dev.cmd`).

The launcher:

- creates the per-user runtime profile under `%LOCALAPPDATA%`, never inside the
  application folder;
- refuses to start a second runtime for the channel (reuses the healthy one);
- starts the bundled `runtime\node\node.exe` hidden, running
  `packaging\windows\launcher-host.mjs`;
- waits up to 45 seconds for `http://127.0.0.1:<port>/api/v1/health`;
- opens the workspace in a Microsoft Edge or Google Chrome app window
  (`--app=http://127.0.0.1:<port>/`) with a per-channel browser profile, or
  falls back to a normal default-browser tab if neither is installed.

Closing the app window does **not** stop the runtime (background work keeps
running). Use the Stop launcher to stop it.

## Stop

Double-click **`Stop Shall Control Center.cmd`** (or
`Stop Shall Control Center Dev.cmd`).

The stop script verifies the recorded PID and command line, then asks the
launcher host over its token-protected loopback control endpoint to shut down.
The runtime runs its own graceful shutdown (`scheduler.stop`, `server.close`,
`db.close`). If that does not finish within 25 seconds it reports an error;
`-Force` (run from PowerShell) force-terminates only after the same identity
re-check. Logs and user data are never deleted by the stop script.

## Channels and ports

| Channel | Start launcher | Loopback port | State directory under `%LOCALAPPDATA%` |
| --- | --- | --- | --- |
| Stable | `Shall Control Center.cmd` | `3997` | `ShallControlCenter\shall-control-center` |
| Development | `Shall Control Center Dev.cmd` | `3998` | `ShallControlCenter\shall-control-center-dev` |

Each channel has its own port, state directory, runtime log, runtime metadata
and browser profile. A ZIP contains exactly one channel; build or download the
other channel separately. Use `-Port <n>` (from PowerShell) only when the
default channel port is occupied by an unrelated service.

## Where things live

Inside the extracted package:

| Path | Purpose |
| --- | --- |
| `Shall Control Center.cmd`, `Stop Shall Control Center.cmd` | double-click launchers |
| `packaging\windows\launch.ps1`, `stop.ps1` | launcher / clean-stop logic |
| `packaging\windows\launcher-host.mjs` | Node host: single instance, logging, control endpoint, runtime import |
| `runtime\node\node.exe`, `runtime\node\LICENSE` | bundled official Node.js win-x64 runtime |
| `app\` | unchanged runtime payload (local runtime source, packages, brand assets, production `node_modules`) |
| `windows-channel.json` | channel defaults used by the launchers (name, profile, port) |
| `Shall Control Center.ico` | bundled white-tiled 53B brand icon for shortcuts, 16/24/32/48/64/128/256 px PNG-in-ICO with transparent corners (the `.cmd` files themselves cannot show a custom icon) |
| `package-manifest.json`, `SHA256SUMS.txt` | file hashes, Node source/checksums, build metadata |

Under `%LOCALAPPDATA%\ShallControlCenter\<profile>` (never the install folder):

| Path | Purpose |
| --- | --- |
| `runtime-config.json` | per-user runtime configuration written by the launcher |
| `logs\runtime.log` | append-only runtime + launcher-host log |
| `logs\launcher.log` | launcher decisions and errors |
| `data\` | SQLite database and all user data (preserved across restarts) |
| `run\runtime.json`, `run\runtime.lock` | live runtime metadata (PID, port, token) and single-instance lock |
| `browser-profile\` | dedicated Edge/Chrome user-data directory for the app window |

To remove the app, stop it and delete both the extracted folder and
`%LOCALAPPDATA%\ShallControlCenter\<profile>`. Deleting the profile deletes your
data and logs.

## Requirements and limits

- 64-bit Windows 10 or 11, Windows PowerShell 5.1 (built in), and enough disk
  space for the extracted runtime.
- Microsoft Edge or Google Chrome for the app-window mode. If neither is found,
  the default browser opens the same URL in a normal tab. A WebView2 runtime is
  **not** a browser fallback by itself: the package ships no WinUI/WPF/WebView2
  native shell (that is a documented follow-up; it would reuse the same
  loopback URL and launcher contract).
- The ZIP is **not code-signed**. Windows SmartScreen or an antivirus product
  may warn on first launch; this build does not claim a trusted publisher.
- No installer, auto-update, Start-menu/desktop shortcut, file association,
  URL scheme or launch-at-login is registered. The `.ico` is provided for
  shortcuts you create yourself: it is the opaque white rounded-square 53B
  tile behind the approved mark, with transparent corners, matching the macOS
  app-icon treatment. The in-app browser/PWA favicons remain the original
  transparent web derivatives.
- The runtime stays browser-hosted (Edge/Chrome `--app` window); there is no
  native Windows window, tray icon or native notifications integration.
- No admin rights are required; nothing is written outside `%LOCALAPPDATA%`
  and the extracted package folder (the browser profile is under the state dir).
- Windows execution has not yet been verified on real Windows hardware; see
  the handoff document for the exact manual commands and the current evidence
  level.

## Troubleshooting

- **The window does not open / the launcher closes immediately.** Open
  `%LOCALAPPDATA%\ShallControlCenter\<profile>\logs\launcher.log` and
  `runtime.log`. From PowerShell, run the launcher directly to see the message
  and keep the console open:

  ```powershell
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\packaging\windows\launch.ps1 -Channel stable -NoPause
  ```

- **Port already in use.** Stop the other service, or start once from
  PowerShell with a free port, for example `-Port 4021`. The launcher then
  records and reuses that port for the running instance.
- **"runtime PID ... is alive but its health check failed".** Inspect
  `runtime.log`, then run the Stop launcher (add `-Force` only if graceful stop
  times out).
- **Execution policy.** The `.cmd` launchers call PowerShell with
  `-ExecutionPolicy Bypass -File ...`. If a machine-wide Group Policy blocks
  that, ask your administrator or run the script under an allowed policy; the
  package does not change system policy.
- **No app window, only a browser tab.** Edge/Chrome was not found at its
  standard install location, or `-Browser default` was passed. Install Edge or
  Chrome, or pass `-Browser edge` / `-Browser chrome` from PowerShell.

## Rebuilding

From the source repository (Node.js >= 22.5, network for the Node runtime and
`npm ci`):

```bash
node scripts/build-windows-portable.mjs --channel stable
node scripts/build-windows-portable.mjs --channel development
node scripts/build-windows-portable.mjs --verify artifacts/windows/Shall-Control-Center-<version>-windows-x64-portable.zip
```

The builder downloads the pinned official `node-v<version>-win-x64.zip`,
verifies its SHA-256, runs `npm ci --omit=dev --ignore-scripts` in the staged
runtime, materialises workspace links into real directories, writes the
manifest/checksums and builds the fixed-timestamp ZIP (byte-reproducible when
`SOURCE_DATE_EPOCH` is set, because `generatedAt` is the only wall-clock
field). `package-manifest.json` records the exact Node source URL, checksums
and every file hash.
