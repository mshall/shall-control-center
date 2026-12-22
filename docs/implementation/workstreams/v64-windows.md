# V6.4 - Windows x64 portable distribution (worker 204)

> **Status:** BUILT + STATIC_VERIFIED + LAUNCHER_HOST_TESTED (local Node on macOS).
> **Real Windows execution is UNVERIFIED.**
> **Timeline:** tree `tree-4f4d64d567ae884a`, task `v64-windows`.
> **Branch:** `swarm/v64-windows` (base `3e6e867`), worktree `.worktrees/worker-204-windows`.
> **As of:** 2026-12-22 (Asia/Dubai).

## 1. What was delivered

The first Windows x64 target for Shall Control Center: a **portable ZIP** per
channel that bundles the official Node.js win-x64 runtime and the unchanged
runtime JS, with `.cmd` -> Windows PowerShell 5.1 launchers that start the one
loopback server, wait for health, open an Edge/Chrome app window, and stop
cleanly.

| File (new - no existing file modified) | Purpose |
| --- | --- |
| `scripts/build-windows-portable.mjs` | Cross-platform builder: pinned Node win-x64 download/cache, staging, `npm ci`, workspace-link materialisation, manifest/SHA256SUMS, deterministic ZIP writer/reader (Node built-ins only), static verifier (`--verify`), PE32+ x64 check |
| `packaging/windows/launch.ps1` | Per-channel launcher: runtime config under `%LOCALAPPDATA%`, named mutex + healthy-instance reuse, port probe, hidden host start, 45 s health wait, Edge/Chrome `--app=` window with per-channel `--user-data-dir`, default-browser fallback |
| `packaging/windows/stop.ps1` | PID + command-line identity check, token-protected control POST, wait for graceful exit, `-Force` fallback after re-check |
| `packaging/windows/launcher-host.mjs` | In-process host run by the bundled `node.exe`: exclusive run lock, existing-runtime health check, append-only log, `runtime-config.json` -> `SHALL_*` env, token-protected loopback control server (`GET /status`, `POST /shutdown` -> `process.emit('SIGINT')` -> the server's own `shutdown()`), metadata cleanup |
| `packaging/windows/launch.cmd`, `packaging/windows/stop.cmd` | `.cmd` templates, rendered per channel into `<App Name>.cmd` / `Stop <App Name>.cmd` |
| `packaging/windows/README.md` | End-user README copied to the ZIP root |
| `apps/local-runtime/test/v64-windows-package.test.js` | Default static/unit + launcher-host lifecycle tests; full build test behind `SHALL_WINDOWS_PACKAGE_E2E=1` |
| `docs/implementation/workstreams/v64-windows.md` | This handoff |

No file owned by w200/w201/w202/w203 (or any existing file) was touched.
`artifacts/` is gitignored: the ZIPs are build outputs and are **not committed**.

## 2. Distribution design

### Channels, ports, profiles

| Channel | Loopback port | `%LOCALAPPDATA%` state dir | Launcher / stop launcher | ZIP root dir |
| --- | --- | --- | --- | --- |
| stable | 3997 | `ShallControlCenter\shall-control-center` | `Shall Control Center.cmd` / `Stop Shall Control Center.cmd` | `Shall-Control-Center-<version>-windows-x64-portable` |
| development | 3998 | `ShallControlCenter\shall-control-center-dev` | `Shall Control Center Dev.cmd` / `Stop Shall Control Center Dev.cmd` | `Shall-Control-Center-Dev-<version>-windows-x64-portable` |

Ports 3997/3998 deliberately differ from the macOS staging ports (3995/3996)
and from the runtime CLI default (3985); a channel package has one port,
one mutex (`Local\ShallControlCenter-<channel>`), one state directory, one
browser profile and one runtime metadata file. Each ZIP is one channel
(`--channel stable | development | all` builds one or both directories).

Under `%LOCALAPPDATA%\ShallControlCenter\<profile>` (never the install dir):

| Path | Purpose |
| --- | --- |
| `runtime-config.json` | per-user runtime config written by `launch.ps1` on every launch (channel, port, absolute package + state paths, version) |
| `logs\runtime.log` | append-only runtime + launcher-host log |
| `logs\launcher.log` | launcher decisions, errors, opened browser mode |
| `data\` | SQLite (`node:sqlite`) database and all user data |
| `run\runtime.json` | live metadata: `pid`, `port`, `url`, `controlPort`, random 64-hex `token`, channel, start time |
| `run\runtime.lock` | exclusive single-instance run lock (`pid`, createdAt) |
| `browser-profile\` | dedicated Edge/Chrome `--user-data-dir` |

`launch.ps1` passes the config path and `--port` to `launcher-host.mjs`. The
host removes ambient `SHALL_*`/`PORT` values before setting
`SHALL_DATA_DIR=<state>\data`, `SHALL_STATE_DIR=<state>`, `SHALL_HOST=127.0.0.1`,
`SHALL_PORT`/`PORT=<port>`, `SHALL_COCKPIT_AUTOSTART=0`, then imports
`app/apps/local-runtime/src/server.js` **in-process** (the unchanged server).

### Single instance and port behaviour

1. `launch.ps1` takes the per-channel named mutex for the check-and-start
   window (30 s timeout), so two quick double-clicks cannot both start a host.
2. If `run\runtime.json` names a live PID whose `/api/v1/health` answers
   (`status=ok`, `app` starts with `Shall Control Center`), the launcher reuses
   it and only opens the window. A live-but-unhealthy PID is an error, never a
   silent second start.
3. Before starting, both the launcher (`TcpListener` probe) and the host
   (`net.createServer` probe) require the channel port to be free. This avoids
   the runtime's "port busy -> try the next port" fallback, which would break
   one-port-per-channel isolation. A busy port produces a clear message and
   suggests `-Port <n>`.
4. `launcher-host.mjs` also checks existing metadata/health and creates
   `run\runtime.lock` with `wx` (stale locks/metadata with dead PIDs are
   removed; a live owner refuses a second host).

`scripts/shall.mjs start/stop/status` is POSIX-oriented (`ps` for process
identity, SIGTERM for stop) and is therefore **not** used by the Windows
launchers; only the runtime server entry itself is shared.

### Clean stop

`stop.ps1` reads `run\runtime.json`, requires the PID to be alive, checks
`Get-CimInstance Win32_Process` command line contains `node.exe`,
`launcher-host.mjs` and `runtime-config.json`, then `POST`s
`http://127.0.0.1:<controlPort>/shutdown` with `Authorization: Bearer <token>`
(loopback only, constant-time token compare, random 32-byte token stored in
the per-user run metadata). The host responds 202 and calls
`process.emit('SIGINT')`, which invokes the runtime's own `shutdown(signal)`
handler (`scheduler.stop`, `server.close`, `db.close`, `process.exit(0)`);
the host's exit cleanup removes `runtime.json` + `runtime.lock`. Stop waits up
to 25 s; if it has not exited the user is told to re-run with `-Force`, which
re-checks the command line before `Stop-Process -Force` (SQLite WAL recovers
on next start). Logs and `data\` are never removed. The host has a 12 s
failsafe exit after a shutdown request.

### Browser window / WebView2 fallback

`launch.ps1` looks for `msedge.exe` (`Microsoft\Edge\Application`) first, then
`chrome.exe` (`Google\Chrome\Application`) in the per-user and both Program
Files locations, and starts
`--app=http://127.0.0.1:<port>/ --user-data-dir="<state>\browser-profile"
--no-first-run --no-default-browser-check --window-size=1440,960`.
With neither Edge nor Chrome the launcher prints a notice and opens the same
URL in the default browser as a **normal tab** (`Start-Process $url`).
`-Browser auto|edge|chrome|default` and `-NoBrowser` exist for tests/manual
runs. A WebView2 runtime alone is not a browser fallback; a future
WinUI/WPF/WebView2 native shell would reuse this loopback URL + launcher
contract and is **not** included. The runtime stays browser-hosted.

### Icon

The existing brand `brand/shall-53B/derivatives/web/favicon.ico`
(3 PNG-compressed entries: 16x16, 32x32, 48x48; sha256
`9e80b9d5920eedb605889d1d2b28c3ed6093058b912873a4c432314d2edae904`) is copied
to the package root as `<App Name>.ico` and is in `app/brand/.../web/` for the
runtime's own `/favicon.ico` routes. `.cmd` files cannot display a custom
Explorer icon; the `.ico` is provided for shortcuts the user creates. The
white-background icon variant pending from **w203** is a follow-up: swap the
source icon and rebuild (the manifest records the icon hash and this note).

### Bundled Node.js runtime (win-x64)

| Item | Value |
| --- | --- |
| Version / target | **v24.24.0** `win-x64` (LTS Krypton), satisfies `engines.node >= 22.5` |
| Source | `https://nodejs.org/dist/v24.24.0/node-v24.24.0-win-x64.zip` |
| SHASUMS256 source | `https://nodejs.org/dist/v24.24.0/SHASUMS256.txt` (fetched 2026-12-22) |
| ZIP SHA-256 (pinned in builder) | `97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc` |
| `node.exe` SHA-256 | `48d1892809ac34d21aed7b21b3fbf6d6a4273b34a6637215e02f2d8fcefcb38e` (91,081,032 bytes) |
| `node.exe` header | PE32+ (`0x20b`), machine AMD64 (`0x8664`), `e_lfanew=120` |
| `LICENSE` | `runtime/node/LICENSE`, 160,555 bytes, sha256 `64baf6633cdbe45fcb8c0cabcb9c278b325b1ff1f828b51481d4e4e2b4c8c7c6` |
| Local cache used | `~/.cache/shall-windows-node/node-v24.24.0-win-x64.zip` (not in repo) |

`--node-zip <path>` uses a local copy, `--node-cache <dir>` overrides the
cache, `--node-version`/`--node-sha256` allow another pinned version. The
builder refuses the archive if its sha256 differs from the pinned value
(removing a bad cache entry). Only `node.exe` + `LICENSE` from the Node zip
are packaged (no npm/corepack/corepack shims). `node:sqlite` is built into
Node 24, so the runtime needs no native addon (`better-sqlite3` is not used).

### Runtime payload

- Reuses `copyRuntimePayload()` from `scripts/v64-package-helpers.mjs` (same
  payload shape as the macOS package): `package.json`, `package-lock.json`,
  `LICENSE`, `NOTICE`, `apps/`, `packages/`, `brand/`, `game/`, `assets/`,
  `scripts/`. Excludes `test`, `tests`, `node_modules`, `.git`, `.cache`,
  `.DS_Store`, `.env*`, logs, SQLite files, keys.
- The Windows staging additionally deletes
  `app/brand/shall-53B/derivatives/macos` (`.icns` derivative); the verifier
  fails on any `.icns`/`.dmg`/`.dylib`/`Contents/MacOS`/`ShallHost` path.
- `npm ci --omit=dev --ignore-scripts --no-audit --no-fund` runs inside
  `app/` (65 packages added; no install scripts, no optional/native deps in
  the lockfile). All 28 `@shall/*` workspace symlinks (26 packages + 2 apps)
  are then materialised as real directories (ZIP has no symlinks), and
  `.bin/` + `.package-lock.json` are removed. Verified: 0 symlinks remain,
  0 `.node`/`.dll`/`.exe` in `node_modules`, and
  `node_modules/hono`, `@hono/node-server`, `@shall/shall-store`,
  `@shall/local-runtime` are present as real files.
- `scripts/build-windows-portable.mjs` itself is copied into `app/scripts/`
  by the shared payload (harmless, same as other scripts).

### Archive format, manifest, checksums

- ZIP written by our own Node-built-in writer: sorted entries, fixed DOS
  timestamp `2026-01-01 00:00:00`, deflate (store when smaller), UTF-8 names
  (flag 0x0800), mode 100644, **no symlink entries**, no ZIP64 (builder fails
  above 65,535 entries / 4 GiB). `unzip -t` on macOS: no errors.
- One top-level directory (`<rootDirectory>/`), 1,717 entries for the tested
  builds: 1,715 manifest files + `package-manifest.json` + `SHA256SUMS.txt`.
  `package-manifest.json`: channel, appName, version, port, executable
  launchers, `sources.git` (commit/branch/dirty), builder/helper/lock/package
  hashes, template hashes, Node version/source/checksums/PE facts, icon
  hash+note, full per-file `{path,size,sha256}` table, limits.
  `SHA256SUMS.txt` covers every other file **and** `package-manifest.json`.
- Next to the ZIP in the output directory: `<base>.manifest.json` (same
  manifest + `artifact.size`/`artifact.sha256`) and `<base>.zip.sha256`
  (`sha256  file.zip`, `shasum -c` compatible).
- `node scripts/build-windows-portable.mjs --verify <zip>` re-reads the ZIP
  (CRC/size for every entry), checks manifest/SHA256SUMS hashes, required
  layout, channel metadata, ASCII+CRLF `.cmd`, PowerShell/host contract
  needles, exactly one `.exe` = PE32+ x64 `runtime/node/node.exe`, and rejects
  any ELF/Mach-O magic anywhere else. Sidecars are checked when present.

## 3. Build and artifacts

```bash
node scripts/build-windows-portable.mjs --channel stable
node scripts/build-windows-portable.mjs --channel development
node scripts/build-windows-portable.mjs --verify artifacts/windows/<zip>
```

Artifacts (in this worktree, gitignored):

| Channel | ZIP | Bytes | SHA-256 |
| --- | --- | --- | --- |
| stable | `artifacts/windows/Shall-Control-Center-0.1.0-windows-x64-portable.zip` | 45,795,083 | `125ab5398a3c3839ce94361958f7184ccdce79a0a7d25f9351b8b44f81281c78` |
| development | `artifacts/windows/Shall-Control-Center-Dev-0.1.0-windows-x64-portable.zip` | 45,808,890 | `6e359b581067f7d67ee2eda1c250f431b4ee5139e30365ab9f156082563eb06e` |

Sidecar sha256: stable manifest `4c9435f540ff5687b85c4d2e424a2db8f3aef9f096972a2dbbfe5225fefef564`, dev manifest `7f416fa8a3df1b997f823ddf61301f1363e0cc0cf7642625e13ebe325671db2e`.
Each has a sibling `<name>.manifest.json` and `<name>.zip.sha256`. Both were
rebuilt on a clean tree at code commit `0ceccbb2f6feb66e95c1dc30650aa53031ca6dac`
(`sources.git.dirty=false`; the docs-only commit that fills this table is the
tip and is not part of the packaged runtime). Version is `package.json`'s
`0.1.0` (override with `--version`).

## 4. Verification evidence (what actually ran here)

| Check | Command | Observed result |
| --- | --- | --- |
| New test file, default | `node --test apps/local-runtime/test/v64-windows-package.test.js` | **10 pass, 1 skipped** (opt-in build), 0 fail, ~1-2 s |
| New test file, full build | `SHALL_WINDOWS_PACKAGE_E2E=1 node --test apps/local-runtime/test/v64-windows-package.test.js` | **11 pass, 0 fail, 0 skipped** (~10 s): builds a stable ZIP in a temp dir with cached Node win-x64 + `npm ci`, then verifies it |
| Builder verify CLI | `node scripts/build-windows-portable.mjs --verify <zip>` (both channels) | `ok: true`, `problems: []`, 1,717 entries, 1,715 manifest files, port 3997 / 3998 |
| System unzip | `unzip -t <zip>` | "No errors detected in compressed data" |
| Sidecar checksum | `shasum -a 256 -c <zip>.sha256` | `OK` |
| PowerShell parse | PowerShell **7.7.1** (downloaded to `~/.cache/pwsh-7.7.1`, macOS x64) `[Parser]::ParseFile` | `launch.ps1`: 1,770 tokens, **0 parse errors**; `stop.ps1`: 984 tokens, 0 errors; ASCII-only, balanced braces/parens (also asserted by the Node test) |
| PowerShell helpers on macOS pwsh 7.7.1 | AST-extracted `Test-LoopbackPortFree` / `Get-RuntimeHealth` invoked against local sockets + a mock HTTP server | free port -> True, bound port -> False; no server -> null; mock `{status:ok,app:"Shall Control Center"}` -> object returned |

### launcher-host lifecycle test (local Node.js on macOS, unchanged runtime)

The test starts `packaging/windows/launcher-host.mjs` with `process.execPath`
and the repo runtime entry (config in a temp state dir, free loopback port,
ambient `SHALL_HOST=0.0.0.0`, `SHALL_PORT=1`, `SHALL_DATA_DIR=<bogus>`,
`SHALL_COCKPIT_AUTOSTART=1`). Asserted:

- `/api/v1/health` answers with `status=ok`; the bogus ambient data dir was
  never created (ambient `SHALL_*` ignored);
- `run/runtime.json` has `pid` = host PID, `port`, `url`, channel, a 64-hex
  token, and a separate `controlPort`; `run/runtime.lock` and `data/` exist;
- a second host with the same config exits **0** without starting anything,
  logs `already running: pid ...`, and the original runtime stays healthy;
- `GET /status` without a token -> **401**; `POST /shutdown` with a wrong
  token -> **401** and the process stays alive; authorized `GET /status` ->
  200 with matching pid/port;
- authorized `POST /shutdown` -> **202** `{stopping:true}`; the child exits
  **0** within 25 s; `runtime.log` contains `shutdown requested through the
  control endpoint`, `emitting SIGINT so the runtime runs its own graceful
  shutdown`, and the runtime's own `received SIGINT` line;
- after exit `run/runtime.json` and `run/runtime.lock` are gone while
  `logs/runtime.log` and `data/` are preserved.

This proves the Node host + control + shutdown wiring on macOS with Node
v24.15.0. It does **not** prove Windows PowerShell, `node.exe`, or Windows
process behaviour.

### Existing tests

- `npm test --workspace @shall/local-runtime` (after `npm ci` in this
  worktree): **1,033 tests, 1,005 pass, 0 fail, 28 skipped, exit 0** (76 s).
  That run includes `v64-windows-package.test.js` (10 default pass + 1 opt-in
  skip) and the existing macOS package/installer/runtime tests.
- Whole-workspace `npm test` result: **1,168 tests, 1,140 pass, 0 fail, 28 skipped, exit 0** (5 workspaces; includes the local-runtime suite above)

## 5. UNVERIFIED on Windows - manual acceptance matrix (required before claiming a Windows app)

No Windows VM, Wine or Windows container exists in this environment. The
bundled `node.exe`, the `.cmd` files and the `.ps1` scripts were **not
executed on Windows**. Windows PowerShell 5.1 (as opposed to PowerShell 7
parsing) and the Windows-only cmdlets (`System.Threading.Mutex` named mutex,
`TcpListener`, `Get-CimInstance`, `Invoke-WebRequest`, `Start-Process`
`-WindowStyle Hidden`, `[Environment]::GetFolderPath`) are unverified. SmartScreen, Edge/Chrome
app mode and real DB/file locking on Windows are unverified. Treat the
Windows target as **BUILT + static/fixture-tested, execution UNVERIFIED**
until a tester executes the matrix below on a real Windows x64 machine and
records the results.

### 5.1 Prep and archive integrity (PowerShell 5.1; path with spaces on purpose)

```powershell
$zip  = 'C:\Path\To\Shall-Control-Center-0.1.0-windows-x64-portable.zip'
$dest = 'C:\Shall Windows Test'
$root = Join-Path $dest 'Shall-Control-Center-0.1.0-windows-x64-portable'
'{0}.{1}' -f $PSVersionTable.PSVersion.Major, $PSVersionTable.PSVersion.Minor   # expect 5.1
Get-FileHash -Algorithm SHA256 -LiteralPath $zip | Format-List                   # compare with 125ab5398a3c3839ce94361958f7184ccdce79a0a7d25f9351b8b44f81281c78
Expand-Archive -LiteralPath $zip -DestinationPath $dest -Force
$manifest = Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $root 'package-manifest.json') | ConvertFrom-Json
$bad = @()
foreach ($entry in $manifest.files) {
  $path = Join-Path $root $entry.path
  if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { $bad += "MISSING $($entry.path)"; continue }
  $hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $path).Hash.ToLowerInvariant()
  if ($hash -ne $entry.sha256) { $bad += "HASH $($entry.path)" }
}
if ($bad.Count) { $bad | Select-Object -First 20; 'HASH CHECK FAILED' } else { "file hashes OK ($($manifest.fileCount) files)" }
& (Join-Path $root 'runtime\node\node.exe') --version        # expect v24.24.0
(Get-Item (Join-Path $root 'runtime\node\node.exe')).Length  # expect 91081032
```

### 5.2 Start, health, window, data location

```powershell
Start-Process -FilePath (Join-Path $root 'Shall Control Center.cmd')
# wait up to 45 s, then:
Invoke-RestMethod 'http://127.0.0.1:3997/api/v1/health' | Format-List   # status ok; app Shall Control Center
$state = Join-Path $env:LOCALAPPDATA 'ShallControlCenter\shall-control-center'
Get-Content -Tail 20 -LiteralPath (Join-Path $state 'logs\launcher.log')
Get-Content -Tail 30 -LiteralPath (Join-Path $state 'logs\runtime.log')
Test-Path -LiteralPath (Join-Path $state 'runtime-config.json')        # True
Get-Content -Raw -LiteralPath (Join-Path $state 'runtime-config.json') # runtime config under LOCALAPPDATA
Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
  Where-Object { $_.CommandLine -like '*launcher-host.mjs*' } |
  Select-Object ProcessId, ExecutablePath, CommandLine | Format-List
Get-CimInstance Win32_Process -Filter "Name='msedge.exe' OR Name='chrome.exe'" |
  Where-Object { $_.CommandLine -like '*--app=http://127.0.0.1:3997/*' } |
  Select-Object Name, ProcessId, CommandLine | Format-List
Get-NetTCPConnection -LocalPort 3997 -State Listen | Select-Object LocalAddress, LocalPort, OwningProcess
```

Expected: one hidden `node.exe` from `$root\runtime\node\node.exe` running
`launcher-host.mjs`; an Edge/Chrome app window (no tabs/address bar) titled
"Shall Control Center" showing the workspace; the only listener on 3997 is
that PID on `127.0.0.1`; no new files under `$root` (config/log/data/browser
profile all under `$state`); creating a project/item in the UI survives.

### 5.3 Single instance, reuse, port conflict

```powershell
Start-Process -FilePath (Join-Path $root 'Shall Control Center.cmd')   # second launch
Start-Sleep 3
(Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
  Where-Object { $_.CommandLine -like '*launcher-host.mjs*' } | Measure-Object).Count   # expect 1
Get-Content -Tail 8 -LiteralPath (Join-Path $state 'logs\launcher.log')               # "runtime reused: pid=..."
```

Then occupy 3997 with a dummy listener, launch once and expect a clear
`127.0.0.1:3997 is already in use ... -Port <n>` error (no second runtime),
release it, and start with a free port from PowerShell:

```powershell
$blocker = Start-Process powershell -WindowStyle Hidden -PassThru -ArgumentList '-NoProfile','-Command',
  "`$l=[System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback,3997); `$l.Start(); Start-Sleep 90"
Start-Sleep 1
powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $root 'packaging\windows\launch.ps1') -Channel stable -NoPause
# expect non-zero exit and the "already in use" message
Stop-Process -Id $blocker.Id -Force
```

### 5.4 Clean stop, preserved data, restart

```powershell
$meta = Get-Content -Raw -LiteralPath (Join-Path $state 'run\runtime.json') | ConvertFrom-Json
$meta.pid; $meta.port; $meta.url
powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $root 'packaging\windows\stop.ps1') -Channel stable -NoPause
# expect exit 0 and "Shall Control Center stopped (pid ...). Logs and data were preserved"
Get-Process -Id $meta.pid -ErrorAction SilentlyContinue                 # expect nothing
Test-Path -LiteralPath (Join-Path $state 'run\runtime.json')            # False
Test-Path -LiteralPath (Join-Path $state 'run\runtime.lock')            # False
Test-Path -LiteralPath (Join-Path $state 'logs\runtime.log')            # True
Get-ChildItem -LiteralPath (Join-Path $state 'data')                    # DB kept
```

Repeat start -> stop once and confirm data written before the stop is visible
after restart. Check the runtime log contains the graceful `received SIGINT`
line, not a forced kill. Corrupt/hold the control port and confirm the 25 s
error + explicit `-Force` path (only after the command-line re-check) works.

### 5.5 Development channel + coexistence

```powershell
Expand-Archive -LiteralPath 'C:\Path\To\Shall-Control-Center-Dev-0.1.0-windows-x64-portable.zip' -DestinationPath $dest -Force
$dev = Join-Path $dest 'Shall-Control-Center-Dev-0.1.0-windows-x64-portable'
Start-Process -FilePath (Join-Path $dev 'Shall Control Center Dev.cmd')
Invoke-RestMethod 'http://127.0.0.1:3998/api/v1/health'
Test-Path -LiteralPath (Join-Path $env:LOCALAPPDATA 'ShallControlCenter\shall-control-center-dev\runtime-config.json')
# both channels up: 2 launcher-host node.exe processes, ports 3997+3998, separate state dirs/logs/data/browser profiles
```

Stop both with their own `Stop ... .cmd`. Confirm stopping one does not stop
the other and that Development data is not in the Stable state dir.

### 5.6 Evidence to record

For each numbered step above capture: command, exit code, the relevant
health JSON, `launcher.log`/`runtime.log` tail, screenshots of the app window
and Task Manager/process command lines, file paths under `%LOCALAPPDATA%`.
Only after all of 5.1-5.5 pass should the Windows target be labelled VERIFIED.

## 6. Follow-ups and known limits

- **w203 icon:** pending white-background brand icon. Current package uses
  `brand/shall-53B/derivatives/web/favicon.ico` (16/32/48 px). Swap source +
  rebuild when w203 lands; manifest records icon sha and the follow-up note.
- **Signing:** no Authenticode/code-signing certificate; SmartScreen warning
  expected. Not a signed release.
- **Native shell:** no WinUI/WPF/WebView2 window, tray, native notifications,
  deep links, file associations or multiple app windows; Edge/Chrome `--app`
  window is the app-window mode, default-browser tab is the fallback.
- **Packaging:** no installer (MSIX/MSI/NSIS), no auto-update, no Start-menu
  shortcut/launch-at-login, no ARM64 Windows build (win-x64 only).
- **Windows PowerShell 5.1** runtime behaviour and Windows-only cmdlets are
  unverified (parsed with PowerShell 7.7.1; pure helper smoke on macOS only).
- **Not tested on Windows:** bundled `node.exe --version`, the runtime server
  with `node:sqlite` on Windows, `process.emit('SIGINT')` graceful shutdown,
  named mutex/port probe/`-WindowStyle Hidden`, real Edge/Chrome app-mode
  flag handling, path quoting with spaces/Unicode, antivirus/SmartScreen.
- **`scripts/shall.mjs`** ops CLI stays POSIX-oriented; Windows users get
  start/stop via the `.cmd` launchers and logs/health via `%LOCALAPPDATA%`.

## 7. Integrator notes

- Branch `swarm/v64-windows`; only the new files in section 1; no existing
  files changed and no scope overlap with w200-w203.
- ZIPs are gitignored under `artifacts/windows/` in this worktree, with
  sidecar `.manifest.json` and `.zip.sha256`. Rebuild with the commands in
  section 3 (Node win-x64 zip is already cached at
  `~/.cache/shall-windows-node/node-v24.24.0-win-x64.zip`; `npm ci` needs
  network or `--modules-from <production node_modules>`).
- The default test file is part of `npm test --workspace
  @shall/local-runtime`; the full-build assertion is opt-in via
  `SHALL_WINDOWS_PACKAGE_E2E=1`.
- Recommended merge order: none required (purely additive files).
