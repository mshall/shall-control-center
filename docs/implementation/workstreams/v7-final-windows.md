# V7 final Windows x64 portable artifacts (worker 241)

> **Status:** BUILT + STATIC_VERIFIED + PACKAGE_TESTED (macOS host, local Node.js only) — **Windows runtime execution is UNVERIFIED**.
> **Timeline:** tree `tree-5b69afa374319480` · tasks `g-windows-run`, `v7-windows-artifact`.
> **Branch / worktree / base:** `swarm/v7-final-windows` · `.worktrees/worker-241-v7-windows` · `4ff938aa1090bbce44b6c6acd3f28f3050584d46`.
> **As of:** 2026-12-22 (Asia/Dubai). Host Node v24.15.0, npm 11.12.1, macOS arm64.

## 1. Outcome

Both Windows x64 portable channels were rebuilt from the clean `4ff938a` worktree
with the existing, unchanged builder:

```bash
node scripts/build-windows-portable.mjs --channel all
```

Exit code **0**. The builder wrote both ZIPs, both external manifests and both
`.zip.sha256` sidecars under `artifacts/windows/` (gitignored, not committed).
No existing source, test, script, packaging template or documentation file was
changed. This handoff and the evidence JSON are the only new committed files.

> **Warning:** nothing was executed on Windows. The manual acceptance matrix in
> section 5 is still required before any Windows execution claim. The prior
> `v64-windows.md` remains the original V6.4 baseline; this document records the
> V7 final rebuild, static content checks and the current (unverified) runtime
> position.

### 1.1 ZIPs and sidecars (exact)

| Channel | ZIP | Bytes | SHA-256 |
| --- | --- | ---: | --- |
| stable | `artifacts/windows/Shall-Control-Center-0.1.0-windows-x64-portable.zip` | 46,728,346 | `9fa159c9fe68b219f16ef5be545b36ba8c15fa1352e667a463f836b28431181f` |
| development | `artifacts/windows/Shall-Control-Center-Dev-0.1.0-windows-x64-portable.zip` | 46,742,447 | `5477f56f1bf092c9faf172e02cc76ddf37c26ed47b5a105720ee08f3c09619f5` |

| Channel | External `.manifest.json` | Bytes | SHA-256 | `.zip.sha256` sidecar |
| --- | --- | ---: | --- | --- |
| stable | `artifacts/windows/Shall-Control-Center-0.1.0-windows-x64-portable.manifest.json` | 331,288 | `32b011e125e7c838ddcf374b92d366295e0e7d36d69b5deebef5216cb821c891` | 118 bytes; matches ZIP |
| development | `artifacts/windows/Shall-Control-Center-Dev-0.1.0-windows-x64-portable.manifest.json` | 331,345 | `b3270f1a205b151c60dda87f563b404246f41e3943596528e2ac01948fbf25d3` | 122 bytes; matches ZIP |

The external manifest is the in-archive manifest plus `artifact.size` and
`artifact.sha256`; it is otherwise byte-for-byte equivalent (verified).

### 1.2 In-archive manifest and checksums (exact)

| Channel | `package-manifest.json` bytes | `package-manifest.json` SHA-256 | `SHA256SUMS.txt` bytes | `SHA256SUMS.txt` SHA-256 |
| --- | ---: | --- | ---: | --- |
| stable | 331,222 | `1b029ea2c7b100ead4245f4c1a023e548545dd12b99afc97c28045241fc4611e` | 210,027 | `1156871d6dbffd1016c073deb80ba11ff8d4c781103a7a8d9ba4297b456aafc3` |
| development | 331,279 | `7dc1b077f71f173ad5112f4c0cc6d58f0dc623f0912c90bfaf5d02b8d6767e25` | 210,039 | `fb70dbc1886a71eebd8278fb92373a82bf735804faae496bf6b9ad24825ded17` |

| Channel | ZIP entries | `manifest.files` | `manifest.totalBytes` (manifest files only) | Extracted bytes incl. manifest + sums | `filesOutsideRoot` | Symlink entries |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| stable | 1,755 | 1,753 | 128,602,977 | 129,144,226 | 0 | 0 |
| development | 1,755 | 1,753 | 128,603,030 | 129,144,348 | 0 | 0 |

`SHA256SUMS.txt` has 1,754 lines in each ZIP: the 1,753 manifest files plus
`package-manifest.json`. The 1,755th entry is `SHA256SUMS.txt` itself.

### 1.3 Channel identity and provenance in both manifests

| Field | stable | development |
| --- | --- | --- |
| `channel` | `stable` | `development` |
| `appName` | `Shall Control Center` | `Shall Control Center Dev` |
| `port` | 3997 | 3998 |
| `version` | `0.1.0` | `0.1.0` |
| `windows-channel.json` SHA-256 | `701e170d404b3100450dc89cca8bb4b0e5e72d6ca6f798530365875ed71cc357` | `194e08457542dbdc9535f32a8be47fd28b0c001e650c95dcf3c1258078a73246` |
| `sources.git.commit` | `4ff938aa1090bbce44b6c6acd3f28f3050584d46` | same |
| `sources.git.branch` | `swarm/v7-final-windows` | same |
| `sources.git.dirty` | `false` | same |
| `generatedAt` (UTC) | `2026-12-22T16:30:32.881Z` | `2026-12-22T16:30:38.366Z` |

The manifest records builder SHA-256
`85af59750131012ccc8d63056fa19643fd3c31b2e152065dd0320569a2cacaf2`, shared
helper SHA-256 `0b25866c59d8ae1c3c92051fadf373841347b00764bd842aea36d0754d88d69d`,
`package.json` SHA-256 `88d23430aeb29278cb2b05bde03be9bc58193c7fb87b7e2bee68bb130b86f9a1`,
and `package-lock.json` SHA-256
`1eeb40ac8eb8390529087685dc8f22eb42b513132a64f1d6a1bfc36d3992eaa8`.
Template/launcher hashes are in the evidence JSON.

Stable and Development runtime JS is byte-identical (the existing v64 Windows
builder does not patch runtime branding). Only launcher/stop `.cmd` names and
contents, icon file name, `windows-channel.json`, `package-manifest.json` and
`SHA256SUMS.txt` differ between the two ZIPs.

### 1.4 Bundled runtime (static provenance only)

| Item | Value |
| --- | --- |
| Version / target | **v24.24.0** `win-x64` |
| Source URL | `https://nodejs.org/dist/v24.24.0/node-v24.24.0-win-x64.zip` |
| Official Node ZIP SHA-256 (pinned, cache verified) | `97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc` |
| `runtime/node/node.exe` SHA-256 | `48d1892809ac34d21aed7b21b3fbf6d6a4273b34a6637215e02f2d8fcefcb38e` |
| `node.exe` bytes | 91,081,032 |
| PE header (archive copy) | PE32+ (`0x20b`), AMD64 (`0x8664`), `peOffset=120`, `ok=true` |
| `runtime/node/LICENSE` SHA-256 | `64baf6633cdbe45fcb8c0cabcb9c278b325b1ff1f828b51481d4e4e2b4c8c7c6` |
| Version claim method | pinned official ZIP SHA-256 → `node.exe` SHA-256/size → PE check; **`node.exe --version` was not executed** |

Exactly one `.exe` exists in each ZIP (`runtime/node/node.exe`); there are no
`.dll`, `.node`, `.icns`, `.dmg` or `.dylib` entries.

## 2. Verification performed here

All commands below ran in this worktree on macOS arm64 with Node v24.15.0.

| Check | Command / input | Observed |
| --- | --- | --- |
| Build | `node scripts/build-windows-portable.mjs --channel all` | exit 0; 2 channels; 1,755 entries each; 28 materialised workspace links per channel |
| Builder verify | `node scripts/build-windows-portable.mjs --verify <zip>` for both ZIPs | `ok: true`, `problems: []`, ports 3997/3998, entryCount 1,755, manifestFileCount 1,753 |
| ZIP CRC test | `unzip -t <zip>` for both | "No errors detected in compressed data" |
| Sidecar checksum | `shasum -a 256 -c <zip>.zip.sha256` (both) | `OK` |
| Extracted file hashes | `shasum -a 256 -c SHA256SUMS.txt` in both extracted roots | exit 0; 1,754 lines OK per channel, 0 failures |
| Independent recount | Node re-read of both ZIPs + manifests | 416/416 expected app files present, 0 missing/extra/hash mismatches outside `node_modules`; 0 symlink entries; 0 files outside root |
| Manifest consistency | independent parse of both manifests | `SHA256SUMS.txt` mismatches 0; covers `package-manifest.json`; external manifest equals internal except `artifact.size`/`artifact.sha256` |
| PowerShell parse | PowerShell **7.7.1** on macOS, `Parser::ParseFile` on all four extracted `.ps1` | `launch.ps1` 1,770 tokens / **0 errors**; `stop.ps1` 984 tokens / **0 errors**; both channels — total 0 parse errors |
| PE check | `inspectPeX64` on archive `node.exe` | `ok=true`; machine `0x8664`; optional magic `0x20b`; `peOffset=120` |
| Node cache | SHA-256 of cached official Node ZIP | matches the pinned value above |
| Default test | `node --test apps/local-runtime/test/v64-windows-package.test.js` | **10 pass, 1 skipped, 0 fail** (11 tests, 1.04 s) |
| Opt-in full-build test | `SHALL_WINDOWS_PACKAGE_E2E=1 node --test apps/local-runtime/test/v64-windows-package.test.js` | **11 pass, 0 skipped, 0 fail** (11 tests, 8.34 s) |

The default and opt-in test runs used a worktree-local, gitignored
`node_modules` installed after the main build with
`npm ci --ignore-scripts --no-audit --no-fund` (exit 0, 65 packages). The opt-in
test builds its own **temp** stable ZIP (verified and removed by the test); the
main `artifacts/windows` ZIPs above came from the prior clean-tree build. The
launcher-host lifecycle test ran the local macOS Node.js, not PowerShell or
Windows.

### 2.1 Latest Settings / V7 content in both ZIPs

The shipped files are hash-identical to the clean-base sources:

| Shipped file | SHA-256 |
| --- | --- |
| `app/apps/local-runtime/src/v3-client.js` | `70f4d7ad1b4f57dac883bc9e2a0f6f392e0e939ecee2be0b28fe44332ce6b6d6` |
| `app/apps/local-runtime/src/v3-style.css` | `a88df09189f6598466d63acdf2560abab4844fff56ddd441d276ede5f11ee6cf` |
| `app/apps/local-runtime/src/app.js` | `8a73f821d502634e535deae186591ca6d4251b6d2382ffeba02b13cd5c641727` |
| `app/apps/local-runtime/src/v7RoutingTeamRuntime.js` | `026bf7b2afc67639c683aabae8ff7e68f32e8d32d28dac5d144ba3beb6921380` |

Confirmed in **both** channels:

- `v3-client.js` contains all 11 fixed settings card ids, including
  `data-settings-card="v7-routing"`; the routing card id
  `id="v3-settings-v7-routing"`, the additive nav/group
  (`data-v7-routing-nav="v7-routing"`, `data-v7-routing-nav-group="v7-routing"`),
  `SETTINGS_V7_ROUTING_SEARCH`, `v7RoutingMatch` and `ownerOnlyUiAllowed`.
- The shipped card markup includes routing, team, decision, reviews and
  plan-detail sections (`data-v7rt-section` values) and the client calls the
  real `/api/v1/v7/routing/*` and `/api/v1/v7/team/*` routes (status,
  inventory, decide, handoff/plan, team status/workspaces/agents/plans/reviews).
- `v3-style.css` includes the V7 routing form/JSON/responsive rules
  (`.v7rt-wide`, `.v7rt-json`, `[data-v7rt-section]`).
- `app.js` imports and creates `createV7RoutingTeamRuntime`, and contains
  **53** V7 routing/team route registrations (15 routing + 38 team lines).
- All 34 files under `apps/local-runtime/src` are present and hash-match the
  clean-base source; all 5 `v7*.js` modules
  (`v7ContextBackup.js`, `v7Orchestration.js`, `v7RemoteRuntime.js`,
  `v7RoutingTeamRuntime.js`, `v7Runtime.js`) are present and hash-match.
- Payload completeness: 737 tracked files under `apps/`, `packages/`, `brand/`,
  `game/`, `assets/`, `scripts/`; 314 test-directory files and 11 tracked
  macOS `.icns` derivative files were excluded; 412 source payload files plus
  the 4 top-level manifest files = **416 app files outside `node_modules`**,
  all present with matching hashes.

### 2.2 Test / platform-artifact scan (including residuals)

- **0 first-party project test paths** are in either ZIP. 314 tracked files
  under `test`/`tests` directories were excluded by the existing payload copy.
- **One third-party dependency test file is present**:
  `app/node_modules/dijkstrajs/test/dijkstra.test.js`. It is published inside
  the production `dijkstrajs` package and the builder's test-leak check
  deliberately excludes `app/node_modules/`. It is not a project test.
- **0 macOS binary/asset entries**: no `.app/`, `Contents/MacOS`, `ShallHost`,
  `.dmg`, `.icns`, `.dylib`; the tracked `brand/.../derivatives/macos/` tree
  (11 files) was removed from staging.
- **0 ELF/Mach-O magic hits** other than the PE32+ `node.exe`; no `.dll` or
  native `.node` addons.
- **No generated iOS artifacts**: no `ios/build/`, `.ipa`, `.app`,
  `.xcodeproj`, `Info.plist` or Podfile entry. The shared payload does copy the
  tracked `game/reference` source tree, which includes one plain Swift source,
  `app/game/reference/ios/LanternMeadows/LanternMeadowsApp.swift`; this is
  inherited tracked source, not generated iOS build output.

## 3. Windows runtime execution — UNVERIFIED

No Windows VM, Wine or Windows container was available in this environment.
The bundled `node.exe`, the `.cmd` files, the `.ps1` scripts and every
Windows-only behaviour (named mutex, `TcpListener` probe, `Get-CimInstance`,
`-WindowStyle Hidden`, Edge/Chrome app mode, SQLite/file locking, graceful
`SIGINT` shutdown, data persistence) were **not executed on Windows**.

The PowerShell scripts were parsed only with PowerShell 7.7.1 on macOS, not
Windows PowerShell 5.1. The bundled Node version is verified statically by
hash and PE facts; `node.exe --version` has not been run. The archives are
unsigned portable ZIPs; inherited v64 limits (no installer, auto-update,
signing, native WinUI/WebView2 shell, Start-menu registration, file
association or ARM64 build) still apply.

## 4. Exact manual acceptance matrix (run on a real Windows x64 host)

Mark a row **PASS** only on the real Windows host with the stated evidence.
Record OS build, tester, date, PowerShell version, machine name and each
command/exit code. Any failure means the Windows target remains **UNVERIFIED**.

| ID | Test | Exact action / expected PASS evidence |
| --- | --- | --- |
| W0 | Preconditions | 64-bit Windows 10/11 with Windows PowerShell 5.1 and Edge or Chrome; record `$PSVersionTable.PSVersion` = 5.1.x; unhide the app window. |
| W1 | ZIP integrity | Compare both `Get-FileHash -Algorithm SHA256` values with §1.1; expect exact match (case-insensitive). |
| W2 | Extract + manifest hashes | `Expand-Archive` both to a path with spaces; run `Test-PackageManifest` (§4.1) on both roots → `fileCount=1753`, `bad=0`. Confirm `manifest.sources.git.commit=4ff938a...`, `dirty=false`; `windows-channel.json` ports 3997/3998. |
| W3 | Runtime static + version | In both roots `node.exe` size = 91,081,032, SHA-256 = `48d18928...`, and `& node.exe --version` prints `v24.24.0`. |
| W4 | Windows PowerShell 5.1 parse | `Parser::ParseFile` on both scripts in both roots → `errors=0` for all four. |
| W5 | Stable launch/health/port | Start `Shall Control Center.cmd`; within 45 s `http://127.0.0.1:3997/api/v1/health` returns `status=ok`, app starts with `Shall Control Center`; exactly one bundled `node.exe` runs `launcher-host.mjs` from `$sr\runtime\node\node.exe`; only `127.0.0.1:3997` is listening for that PID; Edge/Chrome app window opens with no new files under `$sr`. |
| W6 | Latest V7 Settings/Auto Team UI (owner) | Sign in as instance owner; Settings → search `V7 Routing & Auto Team` → one matching panel/card, owner-only note, card contains routing inventory, decision tester, handoff preview, Auto Team workspaces/agents/plans/reviews; DevTools Network shows real GETs to `/api/v1/v7/routing/status`, `/inventory` and `/api/v1/v7/team/{status,workspaces,agents,plans,reviews}` returning 200 (not 404/503/invalid); no page errors; pre-existing V7 controls/data/mission, schedules and remote cards still open. |
| W7 | Owner-only gate (if a non-owner sign-in exists) | Signed-in non-owner opens Settings → card shows the blocked owner-only state, no live V7 data/forms; no requests to `/api/v1/v7/routing/*` or `/api/v1/v7/team/*` (DevTools network). |
| W8 | Single instance / reuse | Launch stable a second time; still exactly one stable `launcher-host.mjs` PID; `launcher.log` shows `runtime reused: pid=...`; no second listener. |
| W9 | Port conflict | With stable stopped, occupy 3997 with a loopback `TcpListener`; run `launch.ps1 -Channel stable -NoPause` → non-zero exit and clear `127.0.0.1:3997 is already in use ... -Port <n>` message; no new runtime. Release blocker. |
| W10 | Clean stop + data persists | Create a persisted project/record (and, if exercised, a V7 workspace/plan). Run `Stop Shall Control Center.cmd` (or `stop.ps1 -Channel stable -NoPause`) → exit 0, message `... stopped (pid ...). Logs and data were preserved`, PID gone, `run\runtime.json` and `run\runtime.lock` removed, `logs\runtime.log` + `data\` remain, log contains `received SIGINT`. Restart; health ok and saved data visible. |
| W11 | Development + coexistence | Expand dev ZIP; start `Shall Control Center Dev.cmd`; health on 3998 ok; state at `%LOCALAPPDATA%\ShallControlCenter\shall-control-center-dev`; repeat W6 in dev; with stable also running, both hosts/ports/state dirs are separate; stopping dev does not stop stable. |
| W12 | Cleanup/record | Stop both; capture screenshots (app window, Settings V7 card, Task Manager/process command lines, DevTools network), all command transcripts/exit codes, health JSON, log tails, `%LOCALAPPDATA%` paths. Remove the extracted test tree only after evidence is saved. |

### 4.1 Prep, hashes and manifest check (PowerShell 5.1)

```powershell
$base = 'C:\Path\To'
$stableZip = Join-Path $base 'Shall-Control-Center-0.1.0-windows-x64-portable.zip'
$devZip    = Join-Path $base 'Shall-Control-Center-Dev-0.1.0-windows-x64-portable.zip'
$dest = 'C:\Shall Windows Test'
$PSVersionTable.PSVersion.ToString()                                                     # 5.1.x
(Get-FileHash -Algorithm SHA256 -LiteralPath $stableZip).Hash.ToLowerInvariant()          # 9fa159c9...
(Get-FileHash -Algorithm SHA256 -LiteralPath $devZip).Hash.ToLowerInvariant()             # 5477f56f...
Expand-Archive -LiteralPath $stableZip -DestinationPath $dest -Force
Expand-Archive -LiteralPath $devZip    -DestinationPath $dest -Force
$sr = Join-Path $dest 'Shall-Control-Center-0.1.0-windows-x64-portable'
$dr = Join-Path $dest 'Shall-Control-Center-Dev-0.1.0-windows-x64-portable'

function Test-PackageManifest([string]$root) {
  $manifest = Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $root 'package-manifest.json') | ConvertFrom-Json
  $bad = @()
  foreach ($entry in $manifest.files) {
    $p = Join-Path $root $entry.path
    if (-not (Test-Path -LiteralPath $p -PathType Leaf)) { $bad += "MISSING $($entry.path)"; continue }
    if ((Get-FileHash -Algorithm SHA256 -LiteralPath $p).Hash.ToLowerInvariant() -ne $entry.sha256) { $bad += "HASH $($entry.path)" }
  }
  [pscustomobject]@{ root = $root; checked = $manifest.files.Count; fileCount = $manifest.fileCount; bad = $bad.Count; badSample = @($bad | Select-Object -First 5) }
}
Test-PackageManifest $sr      # expect checked=1753 fileCount=1753 bad=0
Test-PackageManifest $dr      # expect checked=1753 fileCount=1753 bad=0

foreach ($root in @($sr, $dr)) {
  $m = Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $root 'package-manifest.json') | ConvertFrom-Json
  $m.sources.git.commit; $m.sources.git.dirty; $m.channel; $m.port; $m.node.version
  (Get-Item -LiteralPath (Join-Path $root 'runtime\node\node.exe')).Length                                  # 91081032
  (Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $root 'runtime\node\node.exe')).Hash.ToLowerInvariant() # 48d18928...
  & (Join-Path $root 'runtime\node\node.exe') --version                                                     # v24.24.0
}

foreach ($root in @($sr, $dr)) {
  foreach ($script in @('launch.ps1', 'stop.ps1')) {
    $tokens = $null; $errors = $null
    [void][System.Management.Automation.Language.Parser]::ParseFile((Join-Path $root "packaging\windows\$script"), [ref]$tokens, [ref]$errors)
    '{0} {1}: tokens={2} errors={3}' -f (Split-Path $root -Leaf), $script, $tokens.Count, $errors.Count
  }
}
```

### 4.2 Stable launch, health and V7 Settings UI

```powershell
Start-Process -FilePath (Join-Path $sr 'Shall Control Center.cmd')
Start-Sleep -Seconds 10   # poll up to 45 s in a real run
Invoke-RestMethod 'http://127.0.0.1:3997/api/v1/health' | ConvertTo-Json -Depth 6
$state = Join-Path $env:LOCALAPPDATA 'ShallControlCenter\shall-control-center'
Get-Content -Tail 20 -LiteralPath (Join-Path $state 'logs\launcher.log')
Get-Content -Tail 30 -LiteralPath (Join-Path $state 'logs\runtime.log')
Get-Content -Raw -LiteralPath (Join-Path $state 'runtime-config.json')
Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
  Where-Object { $_.CommandLine -like '*launcher-host.mjs*' } |
  Select-Object ProcessId, ExecutablePath, CommandLine | Format-List
Get-NetTCPConnection -LocalPort 3997 -State Listen | Select-Object LocalAddress, LocalPort, OwningProcess
```

For W6, sign in as owner, open Settings, search `V7 Routing & Auto Team`, and
open that card. Add the following DevTools checks after the UI is loaded:

```javascript
document.querySelector('[data-settings-card="v7-routing"]')?.id
// expect "v3-settings-v7-routing"
document.querySelectorAll('[data-v7rt-section]').length
// expect the routing/team/decision/reviews sections to be present after load
```

The Network panel filtered by `/api/v1/v7/` must show successful (200) responses
from the real runtime routes and no 404/503/payload-invalid state. Screenshot
the card and the network responses. For W7 use a non-owner identity and confirm
zero V7 routing/team requests.

### 4.3 Single instance, port conflict and clean stop

```powershell
# W8: launch stable again, wait 3 s, then count the stable launcher host
Start-Process -FilePath (Join-Path $sr 'Shall Control Center.cmd')
Start-Sleep -Seconds 3
(Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
  Where-Object { $_.CommandLine -like '*launcher-host.mjs*' -and $_.CommandLine -like '*shall-control-center\runtime-config.json*' } |
  Measure-Object).Count                                                                    # expect 1
Get-Content -Tail 8 -LiteralPath (Join-Path $state 'logs\launcher.log')                   # runtime reused: pid=...

# W9 (after stopping stable): occupy 3997 and launch once
$blocker = Start-Process powershell -WindowStyle Hidden -PassThru -ArgumentList '-NoProfile','-Command',
  "`$l=[System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback,3997); `$l.Start(); Start-Sleep 90"
Start-Sleep -Seconds 1
& powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $sr 'packaging\windows\launch.ps1') -Channel stable -NoPause
"exit=$LASTEXITCODE"                                                                       # non-zero, clear "already in use ... -Port" error
Stop-Process -Id $blocker.Id -Force

# W10: stop stable via its stop launcher / script
$meta = Get-Content -Raw -LiteralPath (Join-Path $state 'run\runtime.json') | ConvertFrom-Json
$stop = Start-Process -FilePath (Join-Path $sr 'Stop Shall Control Center.cmd') -PassThru -Wait
"stop exit=$($stop.ExitCode)"                                                              # expect 0
Start-Sleep -Seconds 1
Get-Process -Id $meta.pid -ErrorAction SilentlyContinue                                    # expect nothing
Test-Path -LiteralPath (Join-Path $state 'run\runtime.json')                               # False
Test-Path -LiteralPath (Join-Path $state 'run\runtime.lock')                               # False
Test-Path -LiteralPath (Join-Path $state 'logs\runtime.log')                               # True
Get-ChildItem -LiteralPath (Join-Path $state 'data')                                       # still present
Select-String -LiteralPath (Join-Path $state 'logs\runtime.log') -Pattern 'received SIGINT' | Select-Object -Last 1
```

Create a persisted record before the stop; restart stable and confirm it is
still there after W10.

### 4.4 Development channel and coexistence

```powershell
Start-Process -FilePath (Join-Path $dr 'Shall Control Center Dev.cmd')
Start-Sleep -Seconds 10
Invoke-RestMethod 'http://127.0.0.1:3998/api/v1/health' | ConvertTo-Json -Depth 6
$devState = Join-Path $env:LOCALAPPDATA 'ShallControlCenter\shall-control-center-dev'
Test-Path -LiteralPath (Join-Path $devState 'runtime-config.json')                         # True
# Start stable too, repeat W6 in dev, then verify both processes/ports/state dirs are separate.
# Stop dev with its own Stop Shall Control Center Dev.cmd; stable must stay healthy.
```

Record the W0–W12 result table plus all artifacts listed in W12 in the test
evidence. Only after every required row passes should the Windows runtime be
labelled VERIFIED.

## 5. Scope and handoff notes

- New committed files/scope: `reports/evidence/v7-final-windows-2026-12-22.json`
  and `docs/implementation/workstreams/v7-final-windows.md` only.
- Build outputs remain gitignored in **this** worktree:
  `artifacts/windows/` contains both ZIPs, both external manifests and both
  `.zip.sha256` sidecars. They are not part of the commit and must not be
  copied from another worktree.
- No source, test, script or packaging template was modified; no packaging
  defect was encountered. No merge, push or change to `main` was performed.
- Reproduce: `node scripts/build-windows-portable.mjs --channel all` from this
  base with Node >= 22.5 and the cached/pinned Node win-x64 ZIP; verify with
  `--verify <zip>`.
- Full machine-readable checks and exact hashes live in
  `reports/evidence/v7-final-windows-2026-12-22.json`.
