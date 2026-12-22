# V7 tip Windows x64 portable artifacts at 14a47e5 (worker 249)

> **Status:** BUILT + STATIC_VERIFIED + PACKAGE_TESTED (macOS host, local Node.js only) — **Windows runtime execution is UNVERIFIED**.
> **Timeline:** tree `tree-5b69afa374319480` · tasks `g-windows-run`, `v7-windows-artifact` (the latest assignment carried no replacement task ids).
> **Branch / worktree / base:** `swarm/v7-tip-windows` · `.worktrees/worker-249-final-windows` · `14a47e5891b028897d1a4d1267f72b32589f7016`.
> **As of:** 2026-12-22 (Asia/Dubai). Host Node v24.15.0, npm 11.12.1, macOS arm64; PowerShell 7.7.1 on macOS for parsing only.

## 1. Outcome

Both Windows x64 portable channels were rebuilt from the clean `14a47e5` worktree with
the existing, unchanged builder:

```bash
node scripts/build-windows-portable.mjs --channel all
```

Exit code **0**. The builder wrote both ZIPs, both external manifests and both
`.zip.sha256` sidecars under `artifacts/windows/` (gitignored, not committed).
No source, test, script, packaging template or documentation file was changed.
This handoff and `reports/evidence/v7-final-windows-tip-2026-12-22.json` are the
only new committed files.

> **Warning:** nothing was executed on Windows. The manual acceptance matrix in
> section 4 is still required before any Windows execution claim. The w241
> `v7-final-windows.md` remains the record for base `4ff938a`; this document
> supersedes its artifact values for the V7 tip `14a47e5` (white-tile icon,
> V7 Routing & Auto Team modules and the `/remote/` PWA + settings copy) in this
> new file only.

### 1.1 ZIPs and sidecars (exact)

| Channel | ZIP | Bytes | SHA-256 |
| --- | --- | ---: | --- |
| stable | `artifacts/windows/Shall-Control-Center-0.1.0-windows-x64-portable.zip` | 46,825,310 | `9ebcbbe062d273e9099dcee0a0c70bc22c6fafcd34368e1456b888e01d18f44b` |
| development | `artifacts/windows/Shall-Control-Center-Dev-0.1.0-windows-x64-portable.zip` | 46,839,505 | `38912bbc1b4e7e64c2fc15b290fed8f3df4331cc92195a804455b9b3470942c5` |

| Channel | External `.manifest.json` | Bytes | SHA-256 | `.zip.sha256` sidecar |
| --- | --- | ---: | --- | --- |
| stable | `artifacts/windows/Shall-Control-Center-0.1.0-windows-x64-portable.manifest.json` | 334,143 | `b6634812851f093ea5fb3ab28b45c1789e534bcf4bfa0751ba5d3a7c7ffa719f` | 118 bytes; matches ZIP |
| development | `artifacts/windows/Shall-Control-Center-Dev-0.1.0-windows-x64-portable.manifest.json` | 334,200 | `c40e61ad3e60255cd6ad91e7c8a01ebc030f6c05b94a21362294193556893387` | 122 bytes; matches ZIP |

The external manifest is the in-archive manifest plus `artifact.size` and
`artifact.sha256`; it is otherwise byte-equivalent (verified for both channels).

### 1.2 In-archive manifest and checksums (exact)

| Channel | `package-manifest.json` bytes | `package-manifest.json` SHA-256 | `SHA256SUMS.txt` bytes | `SHA256SUMS.txt` SHA-256 |
| --- | ---: | --- | ---: | --- |
| stable | 334,077 | `7c14f7bd5908e760cbac5eddddb068846023e00c913abf86b766c6bd25c0057e` | 211,631 | `f4af159f6663ddee8745b18606f320e2e2c581b76f040ec6a7e89ff41faec9b5` |
| development | 334,134 | `319812852df440cc1676faeb4d6d7e575f5b815a7a1935700bd162ab9432624f` | 211,643 | `3403d9139ce0fee92f34c1a8083485e87a3bc93c573a2ef535c522de844f3e07` |

| Channel | ZIP entries | `manifest.files` | `manifest.totalBytes` (manifest files only) | Extracted bytes incl. manifest + sums | `filesOutsideRoot` | Symlink entries |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| stable | 1,768 | 1,766 | 128,878,615 | 129,424,323 | 0 | 0 |
| development | 1,768 | 1,766 | 128,878,668 | 129,424,445 | 0 | 0 |

`SHA256SUMS.txt` has 1,767 lines in each ZIP: the 1,766 manifest files plus
`package-manifest.json`. The 1,768th entry is `SHA256SUMS.txt` itself.

### 1.3 Channel identity and provenance in both manifests

| Field | stable | development |
| --- | --- | --- |
| `channel` | `stable` | `development` |
| `appName` | `Shall Control Center` | `Shall Control Center Dev` |
| `port` | 3997 | 3998 |
| `version` | `0.1.0` | `0.1.0` |
| `windows-channel.json` SHA-256 | `701e170d404b3100450dc89cca8bb4b0e5e72d6ca6f798530365875ed71cc357` | `194e08457542dbdc9535f32a8be47fd28b0c001e650c95dcf3c1258078a73246` |
| `sources.git.commit` | `14a47e5891b028897d1a4d1267f72b32589f7016` | same |
| `sources.git.branch` | `swarm/v7-tip-windows` | same |
| `sources.git.dirty` | `false` | same |
| `generatedAt` (UTC) | `2026-12-22T17:08:43.319Z` | `2026-12-22T17:08:48.971Z` |

The manifest records builder SHA-256
`6d3d828b0ba75a2926afb10563d43e08829e21549a70da11b17d34ba866abc79`, shared
helper SHA-256 `0b25866c59d8ae1c3c92051fadf373841347b00764bd842aea36d0754d88d69d`,
`package.json` SHA-256 `88d23430aeb29278cb2b05bde03be9bc58193c7fb87b7e2bee68bb130b86f9a1`,
and `package-lock.json` SHA-256
`1eeb40ac8eb8390529087685dc8f22eb42b513132a64f1d6a1bfc36d3992eaa8`.
Template hashes are unchanged: `launch.ps1`
`39bbdfb0706ea443785c4418f333321321e9abc371eaf21dfb1ca0355435a745`,
`stop.ps1` `742711bc6efa8a2703f08ac7f19fcc53e162fcd259730cb312a38f477d708966`,
`launcher-host.mjs` `494060fe922c60852bb57be73dec60dccbccfe5ce913d5021bb7b97127adeff8`;
stable `.cmd` `e4f5245b…` / `bb94b68b…`, development `.cmd` `b4abbd31…` / `db9e5eb6…`
(full values in the evidence JSON).

Stable and Development runtime JS is byte-identical (the existing v64 Windows
builder does not patch runtime branding). Files that differ by name/content:
`SHA256SUMS.txt`, launcher/stop `.cmd` names and contents, icon file name,
`package-manifest.json`, `windows-channel.json`. Files only in one channel:
stable `Shall Control Center.cmd`, `Shall Control Center.ico`,
`Stop Shall Control Center.cmd`; development `Shall Control Center Dev.cmd`,
`Shall Control Center Dev.ico`, `Stop Shall Control Center Dev.cmd`.

### 1.4 Bundled runtime (static provenance only)

| Item | Value |
| --- | --- |
| Version / target | **v24.24.0** `win-x64` |
| Source URL | `https://nodejs.org/dist/v24.24.0/node-v24.24.0-win-x64.zip` |
| Official Node ZIP SHA-256 (pinned, cache verified) | `97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc` |
| `runtime/node/node.exe` SHA-256 | `48d1892809ac34d21aed7b21b3fbf6d6a4273b34a6637215e02f2d8fcefcb38e` |
| `node.exe` bytes | 91,081,032 |
| PE header (archive copy) | PE32+ (`0x20b`), AMD64 (`0x8664`), `peOffset=120`, `ok=true` |
| `runtime/node/LICENSE` SHA-256 | `64baf6633cdbe45fcb8c0cabcb9c278b325b1ff1f828b51481d4e4e2b4c8c7c6` (160,555 bytes) |
| Version claim method | pinned official ZIP SHA-256 → `node.exe` SHA-256/size → PE check; **`node.exe --version` was not executed** |

Exactly one `.exe` exists in each ZIP (`runtime/node/node.exe`); there are no
`.dll`, `.node`, `.icns`, `.dmg` or `.dylib` entries.

## 2. Verification performed here

All commands below ran in this worktree on macOS arm64 with Node v24.15.0.

| Check | Command / input | Observed |
| --- | --- | --- |
| Build | `node scripts/build-windows-portable.mjs --channel all` | exit 0; 2 channels; 1,768 entries each; 28 materialised workspace links per channel; `generatedAt` above |
| Builder verify | `node scripts/build-windows-portable.mjs --verify <zip>` for both ZIPs | exit 0; `ok: true`, `problems: []`, ports 3997/3998, `entryCount` 1,768, `manifestFileCount` 1,766 |
| ZIP CRC test | `unzip -t <zip>` for both | "No errors detected in compressed data" |
| Sidecar checksum | `shasum -a 256 -c <zip>.zip.sha256` (both) | `OK` |
| Extracted file hashes | `shasum -a 256 -c SHA256SUMS.txt` in both extracted roots | exit 0; 1,767 lines OK per channel, 0 failures |
| Independent recount | Node re-read of both ZIPs + manifests | 1,766/1,766 manifest entries present with matching size + hash; 0 extra root files; 0 symlink entries; 0 files outside root |
| Manifest consistency | independent parse of both manifests | `SHA256SUMS.txt` mismatches 0; covers `package-manifest.json` and all 1,766 manifest files; external manifest equals internal except `artifact.size`/`artifact.sha256`; both match ZIP |
| Icon structure | `inspectIco()` on both bundled ICOs + SHA-256 | `ok: true`, 7 sizes `[16,24,32,48,64,128,256]`, 15,284 B, SHA-256 `89163d6a…fc2b46`, byte-equal to repo `brand/shall-53B/derivatives/windows/Shall.ico` |
| PowerShell parse | PowerShell **7.7.1** on macOS, `Parser::ParseFile` on all four extracted `.ps1` | `launch.ps1` 1,770 tokens / **0 errors**; `stop.ps1` 984 tokens / **0 errors**; both channels — total 0 parse errors |
| PE check | `inspectPeX64` on archive `node.exe` | `ok=true`; machine `0x8664`; optional magic `0x20b`; `peOffset=120` |
| Node cache | SHA-256 of cached official Node ZIP | matches the pinned value above |
| Default test | `node --test apps/local-runtime/test/v64-windows-package.test.js` | **10 pass, 1 skipped, 0 fail** (11 tests, 1.06 s) |
| Opt-in full-build test | `SHALL_WINDOWS_PACKAGE_E2E=1 node --test apps/local-runtime/test/v64-windows-package.test.js` | **11 pass, 0 skipped, 0 fail** (11 tests, 8.43 s) |

The default and opt-in test runs used a worktree-local, gitignored `node_modules`
installed after the main build with `npm ci --ignore-scripts --no-audit --no-fund`
(exit 0). The opt-in test builds its own **temp** stable ZIP (verified and removed
by the test); the main `artifacts/windows` ZIPs above came from the prior
clean-tree build. The launcher-host lifecycle test ran the local macOS Node.js,
not PowerShell or Windows.

### 2.1 Latest V7 content in both ZIPs

The shipped files are hash-identical to the clean-base `14a47e5` sources; all
**40** files under `app/apps/local-runtime/src` (including the 5 `remote-mobile/*`
assets) are present and hash-match, and are byte-identical in both channels.

| Shipped file | SHA-256 |
| --- | --- |
| `app/apps/local-runtime/src/v3-client.js` | `6b5ed9459faea3879a4af341c6ec8f7758e1be23d266279cb0df07b780ff02b0` |
| `app/apps/local-runtime/src/v3-style.css` | `e6176b59bda375ce78622e7277dbee7a7aba549608f36c1a0503aad678d2628c` |
| `app/apps/local-runtime/src/app.js` | `7a241b4a0b2a70e182d529caf3de474a395e69c29ed9dd40be4a4a1d31b32e39` |
| `app/apps/local-runtime/src/v7RemoteRuntime.js` | `294e1c9f245742a0e2af1f7cde8ee5a744cf10c67d8c8c4521bed70397e318d2` |
| `app/apps/local-runtime/src/remoteMobile.js` | `acc0b47ce12f830fae10e483a6fdeb6c69c8e05081bab14fdd60b65754e48558` |
| `app/apps/local-runtime/src/v7RoutingTeamRuntime.js` | `026bf7b2afc67639c683aabae8ff7e68f32e8d32d28dac5d144ba3beb6921380` |

**V7 modules (6, all present/hash-match in both channels):**
`v7ContextBackup.js`, `v7Orchestration.js`, `v7RemoteRuntime.js`,
`v7RoutingTeamRuntime.js`, `v7Runtime.js`, and the mobile transport
`remoteMobile.js`.

**`/remote/` PWA assets (5, all present/hash-match in both channels):**

| Shipped path | SHA-256 |
| --- | --- |
| `app/apps/local-runtime/src/remote-mobile/index.html` | `7c60640d993a099e0adb1300ec7c10695fd714e7b782286c2effdfc5e64d7d6b` |
| `app/apps/local-runtime/src/remote-mobile/app.js` | `1c36e3648ec2937d0fea5193ac9c3aae260843d18b633bd37f7b49f8837cb4dd` |
| `app/apps/local-runtime/src/remote-mobile/style.css` | `eeaff846a666c25f3415bf67811b7f89b95b39d8c094d38e8b96ca6841c33b87` |
| `app/apps/local-runtime/src/remote-mobile/manifest.webmanifest` | `ff8fbac8933ed1743047d86d025908d5a7477da8dc01740f71f80893be9ac605` |
| `app/apps/local-runtime/src/remote-mobile/sw.js` | `6d40f4e250e71f182f7482cbf2af606e77e6602a5535eeb775e98badd99af0f9` |

Shipped `app.js` imports `./remoteMobile.js`, reads all five `remote-mobile`
assets from the payload, registers **15** `/api/v1/remote-mobile/...` route
handlers and all five `/remote/` static routes (`/remote/`, `/remote/app.js`,
`/remote/style.css`, `/remote/manifest.webmanifest`, `/remote/sw.js`), and the
public auth-gate prefix includes `/api/v1/remote-mobile/`.

Shipped `v7RemoteRuntime.js` carries the additive `status.mobileTransport` block
(`state: 'wired_local_loopback_lan_http'`, `phonePage: '/remote/'`,
`apiBase: '/api/v1/remote-mobile'`, `tls: false`, `offLanVerified: false`).
`remoteMobile.js` carries the same public transport honesty block and
`ownerCookieAccepted: false`.

**Settings copy (w245) in shipped `v3-client.js`:** the 11 fixed settings card ids
are present (`capture`, `plugins`, `remote-control`, `schedules`, `sharing`,
`system-permissions`, `themes`, `v7-controls`, `v7-data`, `v7-mission`,
`v7-routing`); all W245 phone-transport markers are present —
`v7RemotePhonePagePath`, `v7RemoteMobileTransportView`,
`data-remote-phone-link=`, `data-remote-phone-link-row=`, `Open phone page`,
`wired_local_loopback_lan_http`, `data-remote-mobile-transport=`,
`data-remote-section="phone-transport"`,
`Local loopback/LAN HTTP only — not off-LAN verified.`,
`HTTPS is required for the service worker`. The stale copy "There is no mobile
network transport in this slice" / "no mobile transport is included" is absent.
Shipped `v3-style.css` contains the `.v7r-phone-link-row`, `.v7r-phone-link`,
`.v7rt-wide`, `.v7rt-json` and `[data-v7rt-section]` rules.

The pre-existing V7 Routing & Auto Team UI markers are also all present
(`data-settings-card="v7-routing"`, `id="v3-settings-v7-routing"`, the additive
nav/group markers, `SETTINGS_V7_ROUTING_SEARCH`, `v7RoutingMatch`,
`ownerOnlyUiAllowed`, all five `data-v7rt-section` values and the real
`/api/v1/v7/routing/*` + `/api/v1/v7/team/*` paths). Shipped `app.js` registers
15 routing + 38 team + 75 other `/api/v1/v7/*` routes (128 total).

**White-tile Windows icon in both channels:** archive `<App Name>.ico` is
15,284 B, SHA-256 **`89163d6aa431d7a938e42551cc0875c67d59f28ec146306c923f0d7a06fc2b46`**
(7 PNG-in-ICO sizes 16/24/32/48/64/128/256, `inspectIco().ok=true`, transparent
corners), byte-equal to `brand/shall-53B/derivatives/windows/Shall.ico` and to
`app/brand/shall-53B/derivatives/windows/Shall.ico`. `manifest.icon` has
`file` = `<App Name>.ico` (stable `Shall Control Center.ico`, development
`Shall Control Center Dev.ico`), `source` = `brand/shall-53B/derivatives/windows/Shall.ico`,
same `sha256`/`bytes`, `format: 'ico'`, `sizes: [16,24,32,48,64,128,256]`,
`background: '#FFFFFF'`; `manifest.executable.icon` and `windows-channel.json.icon`
equal that file name; the `manifest.files[]` entry has the same size/SHA; the
`limits[]` icon sentence describes the white rounded-square tile (no
pending/favicon wording). The web
`app/brand/shall-53B/derivatives/web/favicon.ico` remains the original transparent
derivative (`9e80b9d5920eedb605889d1d2b28c3ed6093058b912873a4c432314d2edae904`).

### 2.2 Payload completeness and scans

- **Payload completeness:** 751 tracked files under `apps/`, `packages/`,
  `brand/`, `game/`, `assets/`, `scripts/` (+ top-level package files); 317
  test-directory files and 11 tracked macOS `.icns` derivative files were
  excluded; **423 expected app files == 423 actual files outside
  `node_modules`**; 0 missing, 0 extra, 0 hash mismatches.
- **0 first-party project test paths** in either ZIP (317 test-directory files
  excluded). **One third-party dependency test file is present**:
  `app/node_modules/dijkstrajs/test/dijkstra.test.js` (published inside the
  production `dijkstrajs` package; builder's test-leak check excludes
  `app/node_modules/`; not a project test).
- **0 macOS binary/asset entries** (no `.app/`, `Contents/MacOS`, `ShallHost`,
  `.dmg`, `.icns`, `.dylib`; `brand/.../derivatives/macos/` removed).
- **0 ELF/Mach-O magic hits** other than the PE32+ `node.exe`; **0 `.dll` or
  native `.node` addons**; exactly one `.exe` (`runtime/node/node.exe`).
- **0 generated iOS build paths**. The shared payload copies one tracked Swift
  reference source, `app/game/reference/ios/LanternMeadows/LanternMeadowsApp.swift`;
  not generated iOS build output (no `ios/build`, `.ipa`, `.app`, `.xcodeproj` or
  `Info.plist`).

## 3. Windows runtime execution — UNVERIFIED

No Windows VM, Wine or Windows container was available in this environment.
The bundled `node.exe`, the `.cmd` files, the `.ps1` scripts and every
Windows-only behaviour (named mutex, `TcpListener` probe, `Get-CimInstance`,
`-WindowStyle Hidden`, Edge/Chrome app mode, SQLite/file locking, graceful
`SIGINT` shutdown, data persistence) were **not executed on Windows**.

The PowerShell scripts were parsed only with PowerShell 7.7.1 on macOS, not
Windows PowerShell 5.1. The bundled Node version is verified statically by hash
and PE facts; `node.exe --version` has not been run. The archives are unsigned
portable ZIPs; inherited v64 limits (no installer, auto-update, signing, native
WinUI/WebView2 shell, Start-menu registration, file association or ARM64 build)
still apply.

The `/remote/` PWA assets and `mobileTransport` status/copy are **statically
present only** in this archive verification. No phone/Windows runtime, LAN,
TLS, service-worker install or off-LAN check was performed here. PWA install
over plain-HTTP LAN remains expected to be unavailable (HTTPS required).

## 4. Exact manual acceptance matrix (run on a real Windows x64 host)

Mark a row **PASS** only on the real Windows host with the stated evidence.
Record OS build, tester, date, PowerShell version, machine name and each
command/exit code. Any failure means the Windows target remains **UNVERIFIED**.

| ID | Test | Exact action / expected PASS evidence |
| --- | --- | --- |
| W0 | Preconditions | 64-bit Windows 10/11 with Windows PowerShell 5.1 and Edge or Chrome; record `$PSVersionTable.PSVersion` = 5.1.x; unhide the app window. |
| W1 | ZIP integrity | Compare both `Get-FileHash -Algorithm SHA256` values with §1.1 (stable `9ebcbbe0…f44b`, development `38912bbc…c5`); expect exact match. |
| W2 | Extract + manifest hashes | `Expand-Archive` both to a path with spaces; run `Test-PackageManifest` (§4.1) on both roots → `fileCount=1766`, `bad=0`. Confirm `manifest.sources.git.commit=14a47e5…`, `dirty=false`; `windows-channel.json` ports 3997/3998, icon field `<App Name>.ico`. |
| W3 | Runtime static + version | In both roots `node.exe` size = 91,081,032, SHA-256 = `48d18928…`, and `& node.exe --version` prints `v24.24.0`. |
| W4 | Windows PowerShell 5.1 parse | `Parser::ParseFile` on both scripts in both roots → `errors=0` for all four. |
| W5 | Stable launch/health/port | Start `Shall Control Center.cmd`; within 45 s `http://127.0.0.1:3997/api/v1/health` returns `status=ok`, app starts with `Shall Control Center`; exactly one bundled `node.exe` runs `launcher-host.mjs` from `$sr\runtime\node\node.exe`; only `127.0.0.1:3997` is listening for that PID; Edge/Chrome app window opens with no new files under `$sr`. |
| W6 | Latest V7 Settings/Auto Team UI (owner) | Sign in as instance owner; Settings → search `V7 Routing & Auto Team` → one matching panel/card, owner-only note, card contains routing inventory, decision tester, handoff preview, Auto Team workspaces/agents/plans/reviews; DevTools Network shows real GETs to `/api/v1/v7/routing/status`, `/inventory` and `/api/v1/v7/team/{status,workspaces,agents,plans,reviews}` returning 200 (not 404/503/invalid); no page errors; pre-existing V7 controls/data/mission, schedules and remote cards still open. |
| W7 | Owner-only gate (if a non-owner sign-in exists) | Signed-in non-owner opens Settings → card shows the blocked owner-only state, no live V7 data/forms; no requests to `/api/v1/v7/routing/*` or `/api/v1/v7/team/*` (DevTools network). |
| W8 | Single instance / reuse | Launch stable a second time; still exactly one stable `launcher-host.mjs` PID; `launcher.log` shows `runtime reused: pid=...`; no second listener. |
| W9 | Port conflict | With stable stopped, occupy 3997 with a loopback `TcpListener`; run `launch.ps1 -Channel stable -NoPause` → non-zero exit and clear `127.0.0.1:3997 is already in use ... -Port <n>` message; no new runtime. Release blocker. |
| W10 | Clean stop + data persists | Create a persisted project/record (and, if exercised, a V7 workspace/plan). Run `Stop Shall Control Center.cmd` (or `stop.ps1 -Channel stable -NoPause`) → exit 0, message `... stopped (pid ...). Logs and data were preserved`, PID gone, `run\runtime.json` and `run\runtime.lock` removed, `logs\runtime.log` + `data\` remain, log contains `received SIGINT`. Restart; health ok and saved data visible. |
| W11 | Development + coexistence | Expand dev ZIP; start `Shall Control Center Dev.cmd`; health on 3998 ok; state at `%LOCALAPPDATA%\ShallControlCenter\shall-control-center-dev`; repeat W6 in dev; with stable also running, both hosts/ports/state dirs are separate; stopping dev does not stop stable. |
| W12 | Cleanup/record | Stop both; capture screenshots (app window, Settings V7 card, Task Manager/process command lines, DevTools network), all command transcripts/exit codes, health JSON, log tails, `%LOCALAPPDATA%` paths. Remove the extracted test tree only after evidence is saved. |
| W13 | `/remote/` PWA + phone transport copy | As owner open Settings → Remote Control: the Phone transport section reports `mobileTransport.state` `wired_local_loopback_lan_http`, `phonePage` `/remote/` and an `Open phone page /remote/` link, with the no-TLS / not-off-LAN / HTTPS-required-for-PWA caveat. Open `/remote/` (same origin): HTTP 200 phone page with manual-code input; `/remote/manifest.webmanifest` and `/remote/sw.js` return 200; page loads at a 390×844 viewport with zero horizontal overflow; DevTools network shows no owner cookie on `/api/v1/remote-mobile/*`. This is a static/runtime smoke — do not claim real-phone, off-LAN or PWA-install proof without separate evidence. |

### 4.1 Prep, hashes and manifest check (PowerShell 5.1)

```powershell
$base = 'C:\Path\To'
$stableZip = Join-Path $base 'Shall-Control-Center-0.1.0-windows-x64-portable.zip'
$devZip    = Join-Path $base 'Shall-Control-Center-Dev-0.1.0-windows-x64-portable.zip'
$dest = 'C:\Shall Windows Test'
$PSVersionTable.PSVersion.ToString()                                                     # 5.1.x
(Get-FileHash -Algorithm SHA256 -LiteralPath $stableZip).Hash.ToLowerInvariant()          # 9ebcbbe0...f44b
(Get-FileHash -Algorithm SHA256 -LiteralPath $devZip).Hash.ToLowerInvariant()             # 38912bbc...c5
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
Test-PackageManifest $sr      # expect checked=1766 fileCount=1766 bad=0
Test-PackageManifest $dr      # expect checked=1766 fileCount=1766 bad=0

foreach ($root in @($sr, $dr)) {
  $m = Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $root 'package-manifest.json') | ConvertFrom-Json
  $m.sources.git.commit; $m.sources.git.dirty; $m.channel; $m.port; $m.node.version
  $m.icon.file; $m.icon.sha256; $m.icon.sizes -join ','
  (Get-Item -LiteralPath (Join-Path $root 'runtime\node\node.exe')).Length                                  # 91081032
  (Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $root 'runtime\node\node.exe')).Hash.ToLowerInvariant() # 48d18928...
  & (Join-Path $root 'runtime\node\node.exe') --version                                                     # v24.24.0
  foreach ($ico in @((Join-Path $root 'Shall Control Center.ico'), (Join-Path $root 'Shall Control Center Dev.ico'))) {
    if (Test-Path -LiteralPath $ico) { (Get-FileHash -Algorithm SHA256 -LiteralPath $ico).Hash.ToLowerInvariant() } # 89163d6a...fc2b46
  }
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
from the real runtime routes and no 404/503/payload-invalid state. For the new
Remote Control phone transport section, DevTools checks:

```javascript
document.querySelector('[data-remote-mobile-transport]')?.dataset.remoteMobileTransportState
// expect "wired_local_loopback_lan_http"
document.querySelector('[data-remote-phone-link]')?.getAttribute('href')
// expect "/remote/"
```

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

Record the W0–W13 result table plus all artifacts listed in W12 in the test
evidence. Only after every required row passes should the Windows runtime be
labelled VERIFIED.

## 5. Scope and handoff notes

- New committed files/scope: `reports/evidence/v7-final-windows-tip-2026-12-22.json`
  and `docs/implementation/workstreams/v7-final-windows-tip.md` only.
- Build outputs remain gitignored in **this** worktree:
  `artifacts/windows/` contains both ZIPs, both external manifests and both
  `.zip.sha256` sidecars. They are not part of the commit and must not be
  copied from another worktree.
- No source, test, script or packaging template was modified; no genuine build
  defect was encountered. No merge, push or change to `main` was performed.
- w241's `reports/evidence/v7-final-windows-2026-12-22.json` and
  `docs/implementation/workstreams/v7-final-windows.md` were **not** overwritten;
  they remain valid for base `4ff938a`. This new file records the tip `14a47e5`
  state.
- Reproduce: `node scripts/build-windows-portable.mjs --channel all` from
  `14a47e5` with Node >= 22.5 and the cached/pinned Node win-x64 ZIP; verify
  with `--verify <zip>`.
- Full machine-readable checks, exact hashes and per-script PowerShell parse
  rows live in `reports/evidence/v7-final-windows-tip-2026-12-22.json`.
