# V7 final artifacts at `ac1f434` — macOS Stable + Development apps/DMGs and Windows x64 portable ZIPs (w257)

> **Status:** VERIFIED_TEST — macOS staging apps+DMGs (ad-hoc, no GUI/live claim) · BUILT + STATIC_VERIFIED + PACKAGE_TESTED — Windows x64 portable ZIPs · **Windows runtime execution UNVERIFIED**.
> **Timeline:** tree `tree-5b69afa374319480` · tasks `v7-qualification`, `e3-release-gates`, `g-windows-run` (IDs from the lead assignment).
> **Branch / worktree / base:** `swarm/v7-final-artifacts-ac1` · `.worktrees/worker-257-final-artifacts` · `ac1f434843feb38dcbbc033322fbdb72312d989d` (clean).
> **As of:** 2026-12-22 ~18:26 UTC (Asia/Dubai). Host macOS 27.0.1 (26A434) arm64, Node v24.15.0, npm 11.12.1, PowerShell 7.7.1 (macOS, parse only).
> **Scope:** NEW `reports/evidence/v7-final-artifacts-ac1-2026-12-22.json` and this handoff only. No source, script, test, template or packaging file was edited; no merge/push.

## 1. Outcome

From the clean `ac1f434` worktree, one build per target was made and verified:

- **macOS:** both channels were built in fresh temp output dirs with an `env -i` minimal environment — full `.app` + UDZO DMG + `package-manifest.json`. Explicit `--verify` returned exit 0 with JSON `"ok":true` for both; independent app walks matched the manifests exactly (files, symlinks, bytes, hashes); both DMGs mounted read-only with app trees byte-identical to the staged apps; `hdiutil verify` passed. Migrations **67** (head `0067_v66_schedules.sql`), white macOS icon unchanged, all verification flags true, no personal-data/secret-path hits.
- **Windows:** `node scripts/build-windows-portable.mjs --channel all` (unchanged builder) wrote both ZIPs, both external manifests and both `.zip.sha256` sidecars under gitignored `artifacts/windows/`. Builder `--verify` returned exit 0 / `ok:true` / `problems:[]` for both. ZIP CRC, extracted `SHA256SUMS.txt` (1,771 OK lines each), independent manifest recount, white-tile ICO `89163d6a…fc2b46`, `/remote` PWA assets, V7 modules, the latest `nightShiftExecutor.js` + `providerUpdates.js` and the mobile command-inbox routes were all verified statically. All four extracted PowerShell scripts parsed with 0 errors.
- **Code delta vs prior tip at `0946eb3`:** 11 commits (w255 Night Shift executor, w256 provider update core, docs/register). Shipped runtime source changed in exactly 3 files: `app.js` (M, +164/-6), `nightShiftExecutor.js` (A, NEW), `packages/shall-product/src/providerUpdates.js` (A, NEW). Packaging scripts/helpers/host/launcher/Node/icons are hash-identical to prior tip.
- **Tests:** macOS default package suites **34 tests — 32 pass, 0 fail, 2 skipped (opt-in GUI only)**; Windows default **11 tests — 10 pass, 1 skipped**; Windows opt-in full-build **11 pass, 0 skipped**; new-scope Night Shift + provider-update suites **40 pass, 0 skipped**; regression **20 pass**; prior changed-scope suites **21 pass**. Total **137 tests — 134 pass, 0 fail, 3 skipped**. Every command exited 0 on its first attempt.
- **Prior report retained as history for `0946eb3`:** `reports/evidence/v7-exact-tip-artifacts-2026-12-22.json`. This file supersedes its artifact values for `ac1f434` only.

> **Warning:** nothing was executed on Windows. No app window/GUI or live `/remote/` request was exercised from these exact artifacts. Do not read the static Windows checks as a Windows runtime verification. `providerUpdates.js` is a pure module and is **not wired** into `app.js`; Night Shift execution remains default OFF.

## 2. macOS artifacts (one build per channel, from clean `ac1f434`)

| | Stable | Development |
|---|---|---|
| App | `Shall Control Center.app` | `Shall Control Center Dev.app` |
| Bundle ID | `com.shall.controlcenter.personal` | `com.shall.controlcenter.dev` |
| Channel / profile | `stable` / `shall-control-center` | `development` / `shall-control-center-dev` |
| Default port (plist/launcher) | **3995** | **3996** |
| Version / build | `3.1.0` / `301` | `3.1.0` / `301` |
| App files / symlinks | **1,479 / 30** | **1,479 / 30** |
| App total bytes | **271,931,054** | **271,931,094** |
| App tree SHA-256 | `d8088249a2a7ad1d76afd81f7127b40004df45d64516357bfac8ab171d2183d2` | `cfcca24d576026ae483c02bae3e8933fe4f15757187ffb9d29b1408b481f7a86` |
| Symlinks SHA-256 (both) | `2014bf518c857db335c0797b4a351359ab0507a234c980b527ff034f1d839547` | same |
| DMG file | `Shall-Control-Center-3.1.0.dmg` | `Shall-Control-Center-Dev-3.1.0.dmg` |
| DMG size / SHA-256 | **107,546,441** / `d6ca7188677a4a4c02358c7fcbe6b01327a51dd90eaa7aa51448c1d684a224ea` | **108,330,295** / `bf26c29e8fe7f02b3a464bef64e5713955abeda2893df811a210bbb71b787895` |
| Manifest size / SHA-256 | **329,064** / `adc65e24d83da6b3e2b91eb71ccfa0d37b199c21b10c638982d2a1d0b5de9e03` | **329,075** / `261193cda19d55604aa0f774a87d3f55df0c7ff00a116093f595eb9fe46b4863` |
| Manifest `generatedAt` | `2026-12-22T18:17:56.096Z` | `2026-12-22T18:18:37.057Z` |
| Build exit / wall | 0 / 42,740 ms | 0 / 38,700 ms |
| Manifest `--verify` | exit 0, 1,181 ms | exit 0, 904 ms |
| Bundled Node | **v24.15.0**, `darwin arm64` executed; universal x86_64+arm64 | same |
| Node SHA-256 | `ee9769a4925b98eeedb8b971d6d20a366ef4dc4a6b650c1cc4251a8ed1098ce8` | same |
| `ShallHost` SHA-256 | `54e21a1fe17da9c50adcf8039bd9f2ed065ed6f02caf4c0689ff767fa09cafae` | `398f7936e2af6a5262943c29a3e8011dade826535f63ca1341dc97b311826524` |
| Launcher `Shall` SHA-256 | `5f17817be73abb8993ff08b3d479e280ffc605c224ee7d431eb336e93631a8df` | `5e75aff089d124c15e489fa6dc930cc0143dbac3d7355fadbf9db6bca5285cac` |
| Outer app CDHash | `42089ca716a1a02e71fa6817507cc7fe76bad0c6` | `b5bc09c3aaf8f251b37b16918638b142705f3588` |
| `packageInfoSha256` (manifest input) | `f48c8c3853a7a77189be4e23b99290a07ab21c79afe0f4fcee6250f4a76c8b4b` | `05c188b64ac82cee9c5392322216711cb5c263168e0f2ea599ac1bdd7e3e9d6d` |

`app tree SHA-256` = SHA-256 over the independent walk's file lines `<fileSha256>  <path relative to .app root>\n` in recursive sorted walk order (same walker/order as the manifest). The independent walk of each staged app produced exactly the manifest file/symlink lists, and the manifest-derived digest equals the disk digest.

Both channels' embedded `package-info.json` records `sourceCommit: ac1f434843feb38dcbbc033322fbdb72312d989d`, `sourceBranch: swarm/v7-final-artifacts-ac1`, `sourceTrackedDirty: false`, `staging: true`, `signing: "ad-hoc"`, `notarized: false`, `developerId: false`. Manifest inputs are unchanged from prior tip except `packageInfoSha256` per channel: host Swift `1896b0d0…`, host build script `fe601927…`, package script `2cd30aaf…`, helpers `0b25866c…`, package-lock `1eeb40ac…`.

### Build commands (minimal env)

```bash
env -i HOME=/Users/shall PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin \
  TMPDIR=<TEMP_BASE>/tmpbuild LANG=en_US.UTF-8 \
  /bin/bash scripts/package-macos-dmg.sh --channel stable --output <TEMP_BASE>/stable

env -i HOME=/Users/shall PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin \
  TMPDIR=<TEMP_BASE>/tmpbuild LANG=en_US.UTF-8 \
  /bin/bash scripts/package-macos-dmg.sh --channel development --output <TEMP_BASE>/development

env -i HOME=/Users/shall PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin \
  TMPDIR=<TEMP_BASE>/tmpbuild LANG=en_US.UTF-8 \
  /bin/bash scripts/package-macos-dmg.sh --verify <TEMP_BASE>/<channel>/package-manifest.json
```

`<TEMP_BASE>` = `/private/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v7-final-artifacts-2026-12-22.6cs7VS` (kept, not committed). The `env -i` environment had no ambient `PORT`/`SHALL_*`; `HOME` was kept only for npm cache/git tooling. No app window was launched and nothing connected to 3995/3996 or wrote either owner profile.

## 3. macOS verification performed

`plistLint: true`, `codesignVerified: true`, `noPersonalData: true`, `structureMissing: []`, `dmgHdiutilVerify: true`, `dmgAttachCheck: true` in both manifests. Explicit `--verify` after the builds returned exit 0 with JSON `{"ok":true,"appFiles":1479,"symlinks":30,"totalBytes":271931054|271931094,"plistLint":true,"codesignVerified":true,"dmg":{…}}` matching the manifest + DMG hashes above. Computed structure flags are all true (`verificationFlagsAllTrue: true`).

- **Structure:** all 20 required entries present; **67 SQL migrations equals repo count 67 and exact filename list**, head `0067_v66_schedules.sql`; **28** `@shall/*` workspace symlinks pointing inside the bundle; bundled `hono` + `@hono/node-server` package files and `@shall/shall-store` symlink; Arabic font; brand assets; game reference dist. No workspace `test(s)` paths, no `runtime-config` / `cli-profile-config` / `.env` / `.sqlite` / `.db` / `.pem` / `.key` / `.git` inside either bundle; `vendor/cezar` has 0 files.
- **No personal data / secrets in payload:** independent payload scan → **0** forbidden-path matches, **0** symlink escape/dangling, **0** content hits for `/Users/shall` and the worktree path; full `grep -a -r -l` over every staged file (incl. the ~241 MB node binary) → **0 files** per channel. `noPersonalData: true`, `hasPrebakedRuntimeConfig: false`, no DB/env files. Repo `node scripts/secret-scan.mjs` → 0 findings (before adding these two files: 1329 tracked text files; after: 1331, 0 findings both times; see evidence `secretScan`).
- **White `Shall.icns`:** `Contents/Resources/Shall.icns` and `Contents/Resources/runtime/brand/shall-53B/derivatives/macos/Shall.icns` are both **`d2e0451c260e6c72bdd8d6b84b8c8a2e6830a736ecbc7858a9c2b5735c63484c`** in both channels, equal to repo template and brand source, unchanged from prior tip.
- **PWA + V7 content in the app list:** all **6** `/remote` PWA assets (5 `remote-mobile/*` + `remoteMobile.js`) and all **6** V7 modules (`v7ContextBackup.js`, `v7Orchestration.js`, `v7RemoteRuntime.js`, `v7RoutingTeamRuntime.js`, `v7Runtime.js`, `remoteMobile.js`) are present and sha256-equal to repo source in both channels.
- **New in this tip (static only):**
  - `nightShiftExecutor.js` present in both apps: **42,868 B**, SHA-256 `5c6890476c2beef26e65fbbbd2c290220bc7b37d19d828f4fa0703cb0b28f76f` (equals repo); `app.js` **973,727 B**, SHA-256 `9d6ceaa582bfc21d62e5f1a1cf2fc7146067a47c269256eead1ec50a84c93e7f` (equals repo).
  - Shipped `app.js` imports `NightShiftExecutor`, registers `POST /api/v1/v7/night-shift/execute` and `POST /api/v1/v7/night-shift/unknown-costs/:unknownId/resolve` once each, reads `SHALL_NIGHT_SHIFT_EXECUTOR=1` / `autoRunNightShift` (default OFF), sets `scheduler.worker = nightShiftExecutor.wrapWorker(scheduler.worker)`, exposes `v7NightShiftActualCost`, and emits `executionAcks`. `nightShiftExecutor.js` exports `NightShiftExecutor`, `nightShiftCommandId`, `buildNightShiftPromptText`, `nightShiftPromptTitle` and the ack/state keys. **Static presence only — no live request.**
  - `packages/shall-product/src/providerUpdates.js` present in both apps: **57,633 B**, SHA-256 `c7c6adf73546fb13c40ca013c546bf2443d796124da904984ceddc9baa62052e` (equals repo), with the w256 exports (`buildUpdateInventory`, `checkProviderUpdates`, `checkUpdateEligibility`, `planProviderUpdate`, `beginProviderUpdate`, `verifyUpdateChecksum`, `startUpdateSmokeTest`, `recordUpdateSmokeResult`, `switchProviderUpdate`, `commitProviderUpdate`, `rollbackProviderUpdate`, `prunePreviousVersion`, `resumeProviderUpdate`). **Pure module; `app.js` has 0 references to `providerUpdates` — not wired.**
- **Mobile command inbox (w251) in the shipped files:** `app.js` registers all three owner routes exactly once — `GET /api/v1/remote-control/command-inbox`, `POST …/:deviceId/:clientCommandId/execute`, `POST …/:deviceId/:clientCommandId/reject` — and contains all 11 `command_*` error markers; `v3-client.js` has `data-remote-section="command-inbox"`, row/project/reason/execute/reject controls and `commandInboxBase`; CSS has `.v7r-inbox-*`; `v7RemoteRuntime.js` has the inbox schema/constants/list helpers. **Static content check only — no live request.**
- **Plist / signing:** both Info.plists lint clean (21 keys): `CFBundleExecutable=Shall`, `CFBundleShortVersionString=3.1.0`, `CFBundleVersion=301`, `LSMinimumSystemVersion=13.0`, `NSHighResolutionCapable=true`, `LSUIElement=false`, `CFBundleIconFile=Shall.icns`, channel identity keys differ per channel. Outer app + nested `ShallHost` + nested `node` are all **ad-hoc** (`flags=0x2(adhoc)`, `Signature=adhoc`, `TeamIdentifier=not set`); `codesign --verify --deep --strict --verbose=2` exit 0; sealed resources files 1,503; entitlements none emitted. **DMG unsigned** (`codesign --verify` exit 1, code object is not signed at all). `spctl --assess --type execute --verbose` returns exit 3 / rejected for both (expected for ad-hoc staging).
- **DMG attach (read-only, no launch):** each DMG `hdiutil verify` VALID, `hdiutil attach -nobrowse -noautoopen -readonly` exit 0, root holds its app + `Applications -> /Applications`, mounted channel identity/port matches, mounted source commit `ac1f434`, mounted app tree/symlink lists and hashes equal the staged app, `ShallHost`/launcher/node/package-info identical; detach exit 0, mount dir empty. Attach/detach: Stable 373/776 ms, Development 578/249 ms. `hdiutil imageinfo` → Format **UDZO** (`UDIF read-only compressed (zlib)`). Mount entries read-only, no app launched.
- **Bundled Node + launcher probe (throwaway HOME, no GUI):** `Contents/Helpers/node --version` → `v24.15.0`, `darwin arm64` executed; `lipo -archs` → `x86_64 arm64`. `Contents/MacOS/Shall --print-config`/`--check-config` exit 0 for both channels with config path under the throwaway probe HOME, config/profile modes `0600`/`0700`, `port=3995`/`3996`, `SHALL_ROOT`/`SHALL_NODE_BIN` inside the staged app, stderr empty. Probe timings Stable 170/93 ms, Development 76/75 ms.

## 4. Windows x64 portable artifacts (one build, `--channel all`, from clean `ac1f434`)

### 4.1 ZIPs and sidecars (exact)

| Channel | ZIP | Bytes | SHA-256 |
| --- | --- | ---: | --- |
| stable | `artifacts/windows/Shall-Control-Center-0.1.0-windows-x64-portable.zip` | 46,896,696 | `70fed4a0ee48bf6d01558f96f8dde573a535a04fe0d3c972f46be52319512497` |
| development | `artifacts/windows/Shall-Control-Center-Dev-0.1.0-windows-x64-portable.zip` | 46,910,943 | `5faf3382afb77783584f9cab3ea5457d2d0e1ee82f73322b0d6003cee4806434` |

| Channel | External `.manifest.json` | Bytes | SHA-256 | `.zip.sha256` sidecar |
| --- | --- | ---: | --- | --- |
| stable | `…-windows-x64-portable.manifest.json` | 334,911 | `092efa91351aa8109d00220b48dee3ce0e2338137aaf39c9552950c02fe608b9` | 118 bytes; matches ZIP |
| development | `…-Dev-…-windows-x64-portable.manifest.json` | 334,968 | `dc9997d69918006af76c2f31d9d9e34420e9037e7f9e36dc3fcbc17fef9cebef` | 122 bytes; matches ZIP |

External manifest equals the in-archive manifest with `artifact.size` / `artifact.sha256` filled (the internal ones are `null`), both matching the ZIP; all other fields identical.

### 4.2 In-archive manifest and checksums (exact)

| Channel | `package-manifest.json` bytes | SHA-256 | `SHA256SUMS.txt` bytes | SHA-256 |
| --- | ---: | --- | ---: | --- |
| stable | 334,845 | `75ff03c4c6bb3d5ae46199c121a03b767acd6a02e86c97b6a75812453f1b7d5b` | 212,119 | `78c0d519beb060e061f78a70b2220fea0ba0470e8472184a321ff0a41c428169` |
| development | 334,902 | `f22f4e0eee27956b98e91a7c0957d9a9f5c0c94a22904fa35e83e1f311cd678a` | 212,131 | `668efd313ec2df9485bde5df2ee17f4126f72703347b18adbf6b29ca796a4de3` |

| Channel | ZIP entries | `manifest.files` | `manifest.totalBytes` (files only) | Extracted bytes incl. manifest + sums | Files outside root | Symlink entries |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| stable | 1,772 | 1,770 | 129,186,961 | 129,733,925 | 0 | 0 |
| development | 1,772 | 1,770 | 129,187,014 | 129,734,047 | 0 | 0 |

`SHA256SUMS.txt` has 1,771 lines each (the 1,770 manifest files + `package-manifest.json`), all OK; the 1,772nd archive entry is `SHA256SUMS.txt` itself. Manifest `sources.git`: commit `ac1f434…`, branch `swarm/v7-final-artifacts-ac1`, `dirty:false`; `generatedAt` stable `2026-12-22T18:19:28.087Z`, development `2026-12-22T18:19:42.434Z`. Ports **3997** / **3998**, app names `Shall Control Center` / `Shall Control Center Dev`, version `0.1.0`. Builder SHA-256 `6d3d828b0ba75a2926afb10563d43e08829e21549a70da11b17d34ba866abc79`, helpers `0b25866c…`, package.json `88d23430…`, package-lock `1eeb40ac…` (unchanged).

### 4.3 Windows verification performed (macOS host, static only)

- **Build:** `node scripts/build-windows-portable.mjs --channel all` exit 0, 33,590 ms; 1,772 entries each; 28 workspace links materialised per channel. **Builder `--verify`** both exit 0 (`ok:true`, `problems:[]`, ports 3997/3998, entries 1,772, manifest files 1,770; 1,091/1,092 ms). **ZIP CRC** `unzip -t` both: no errors. **Sidecar** hashes match ZIP. **Extracted hashes** `shasum -a 256 -c SHA256SUMS.txt`: exit 0, 1,771/1,771 OK per channel. **Independent recount:** 1,770/1,770 manifest entries present with matching size + hash; 0 missing; 0 symlink entries; 0 files outside root; the only files not in `manifest.files` are `package-manifest.json` and `SHA256SUMS.txt`.
- **White-tile Windows icon:** both `<App Name>.ico` are **15,284 B**, SHA-256 **`89163d6aa431d7a938e42551cc0875c67d59f28ec146306c923f0d7a06fc2b46`**, 7 PNG-in-ICO sizes `[16,24,32,48,64,128,256]`, `inspectIco().ok=true`, byte-equal to repo `brand/shall-53B/derivatives/windows/Shall.ico` and staged `app/brand/…/Shall.ico`; `manifest.icon.background='#FFFFFF'`.
- **`/remote` PWA assets (5, both channels):** `remote-mobile/app.js`, `index.html`, `manifest.webmanifest`, `style.css`, `sw.js` — all present and hash-equal to repo source.
- **V7 modules (6, both channels):** `v7ContextBackup.js`, `v7Orchestration.js`, `v7RemoteRuntime.js`, `v7RoutingTeamRuntime.js`, `v7Runtime.js`, `remoteMobile.js` — all hash-equal to repo source. All **41** `app/apps/local-runtime/src` files are present and match the repo (was 40; + `nightShiftExecutor.js`); runtime JS is byte-identical across both channels.
- **New in this tip (static only):** `app/apps/local-runtime/src/nightShiftExecutor.js` (42,868 B, `5c689047…8f76f`, equals repo), `app/packages/shall-product/src/providerUpdates.js` (57,633 B, `c7c6adf7…2052e`, equals repo), `app/apps/local-runtime/src/app.js` (973,727 B, `9d6ceaa5…93e7f`, equals repo). The shipped `app.js` has the Night Shift `execute` and `unknown-costs/:unknownId/resolve` routes, `SHALL_NIGHT_SHIFT_EXECUTOR` / `autoRunNightShift` wiring markers, and all 3 mobile command-inbox routes with the 11 `command_*` error markers; `nightShiftExecutor.js` has the executor class + pure helpers; `providerUpdates.js` has the 13 w256 exports. `app.js` has 0 `providerUpdates` references — **pure module present, not wired**.
- **Latest mobile command inbox in shipped `app.js`:** all three routes registered exactly once (`GET /api/v1/remote-control/command-inbox`, `POST …/execute`, `POST …/reject`), all 11 `command_*` error markers present; shipped `v3-client.js` has `data-remote-section="command-inbox"`, row/project/reason/execute/reject controls and `commandInboxBase`; CSS has `.v7r-inbox-*`; `v7RemoteRuntime.js` has the inbox schema/constants/helpers. Static checks only — no live request.
- **Payload completeness:** **425** app files outside `node_modules` == repo source (was 423; 0 missing/hash mismatch); **0 first-party project test paths**; one published third-party test file exists (`app/node_modules/dijkstrajs/test/dijkstra.test.js`, from the production dependency, not a project test); 0 macOS asset entries; exactly one `.exe` (`runtime/node/node.exe`); no `.dll`/native `.node` addons.
- **Node runtime (static):** v24.24.0 `win-x64`, pinned official ZIP SHA-256 `97cde0e6…` (cache verified), `node.exe` 91,081,032 B SHA-256 `48d18928…`, PE32+ x64 (`0x20b`/`0x8664`, ok); `node.exe --version` **not executed**. LICENSE `64baf663…`.
- **PowerShell parse (PowerShell 7.7.1, macOS, `/Users/shall/.cache/pwsh-7.7.1/pwsh`):** all four extracted `.ps1` — `launch.ps1` 1,770 tokens / 0 errors, `stop.ps1` 984 tokens / 0 errors, both channels; **4 scripts, 0 total parse errors**. Windows PowerShell 5.1 not used.
- **Channel diff:** runtime JS identical; top-level names differ for the `.cmd`/`.ico` files (`Shall Control Center*` vs `Shall Control Center Dev*`); content differs for `windows-channel.json`, plus the channel-specific manifest/sums (not in `manifest.files`). Stable-only: `Shall Control Center.cmd`, `.ico`, `Stop Shall Control Center.cmd`; Development-only equivalents with `Dev`.

## 5. Tests (run after the artifact builds from this worktree)

| Command | Result | Wall |
|---|---|---:|
| `node --test apps/local-runtime/test/v64-package.test.js` | **6 pass / 0 fail / 0 skipped**, exit 0 — includes Development app+DMG build in temp, start via bundled Node on isolated port, health, stop; Stable staging build `--no-dmg` | 63,073 ms |
| `node --test apps/local-runtime/test/v64-stable-package-cold.test.js` | **2 tests — 1 pass / 0 fail / 1 skipped** (GUI cold-launch opt-in) | 129 ms |
| `node --test apps/local-runtime/test/v64-channel-isolation.test.js` | **3 tests — 2 pass / 0 fail / 1 skipped** (GUI opt-in) | 125 ms |
| `node --test apps/local-runtime/test/v63-installer.test.js apps/local-runtime/test/v63-native-host-static.test.js apps/local-runtime/test/v63-runtime-profile.test.js` | **23 pass / 0 fail / 0 skipped** | 5,701 ms |
| **macOS default totals** | **34 tests — 32 pass, 0 fail, 2 skipped** | 69,028 ms |
| `node --test apps/local-runtime/test/v64-windows-package.test.js` | **11 tests — 10 pass, 0 fail, 1 skipped** (full-build opt-in only) | 1,423 ms |
| `SHALL_WINDOWS_PACKAGE_E2E=1 node --test apps/local-runtime/test/v64-windows-package.test.js` | **11 pass / 0 fail / 0 skipped** — builds its own temp ZIP, verifies, removes; launcher-host lifecycle runs on local macOS Node.js | 13,072 ms |
| `node --test apps/local-runtime/test/v7-nightshift-execution.test.js` | **12 pass / 0 fail / 0 skipped** — w255 Night Shift executor, temp SQLite through all 67 migrations, loopback IdP, injected deterministic worker | 7,414 ms |
| `node --test packages/shall-product/test/providerUpdates.test.js` | **28 pass / 0 fail / 0 skipped** — w256 provider update manager core | 140 ms |
| `node --test apps/local-runtime/test/v7-orchestration-wiring.test.js apps/local-runtime/test/v7-schedule-executor.test.js` | **20 pass / 0 fail / 0 skipped** — regression | 6,352 ms |
| `node --test apps/local-runtime/test/v7-mobile-commands.test.js apps/local-runtime/test/v64-win-icon.test.js apps/local-runtime/test/v64-icon-white.test.js apps/local-runtime/test/v7-remote-ui.test.js` | **21 pass / 0 fail / 0 skipped** — w251 inbox unit/UI-contract, white icons, w245 remote UI | 3,299 ms |

All commands exited 0 on the first attempt; `testAttempts: []`. **All tests: 137 tests — 134 pass, 0 fail, 3 skipped.** No live browser/UI was exercised by these runs (opt-in live/GUI suites were not rerun; prior evidence remains for prior builds). `node scripts/secret-scan.mjs` passed with 0 findings; `node --check` on `app.js`, `nightShiftExecutor.js`, `providerUpdates.js` and `git diff --check` passed.

## 6. Owner runtime / 3995–3996 isolation

No build, verify, probe or test connected to ports 3995/3996 or wrote either owner profile. Read-only `lsof` before the builds (`18:16Z`) and after all tests: **127.0.0.1:3995 PID 36439 (node)** and **127.0.0.1:3996 PID 36750 (node)**, unchanged during this run. Post-checks: 0 `hdiutil info` entries matching the temp base, 0 processes matching the temp base, both attach dirs removed/empty, 0 Shall entries in `/Applications`. Temp artifacts: macOS `<TEMP_BASE>/stable|development`; Windows `artifacts/windows/` (gitignored). Neither is committed. Docker Desktop exists but its daemon OSType is `linux` (no Windows containers).

## 7. Honest limits (not claimed)

- **macOS ad-hoc staging only.** No Developer ID, no notarization, no Gatekeeper distribution claim; `spctl --assess` rejected both apps (exit 3), as expected. Nothing installed. DMGs unsigned.
- **macOS 27.0.1 arm64 only**; bundled Node universal but only arm64 slice executed.
- **No GUI/live verification of these exact `ac1f434` artifacts.** Only `--print-config`/`--check-config` probes; default `v64-package.test.js` started a separately built temp Development runtime (health/stop); opt-in GUI suites skipped; changed-scope suites are unit/source-contract checks only. `/remote/` PWA and inbox routes are static presence/hash checks, not served/loaded from these exact artifacts.
- **Windows runtime execution is UNVERIFIED.** No Windows VM, Wine or Windows container; `node.exe` not executed; `.cmd`/`.ps1` not executed on Windows; Windows PowerShell 5.1 not used; named mutex, TcpListener probe, Get-CimInstance, window styles, Edge/Chrome app mode, SQLite/file locking, graceful shutdown and persistence remain untested. The bundled Node version comes from pinned ZIP hash + `node.exe` hash/size + PE facts only (`node.exe --version` not run).
- **Windows package tests ran on macOS host Node.js** (default 10 pass/1 skip; opt-in 11 pass). The opt-in test builds its own temp ZIP, not the main artifacts. PowerShell parse is 7.7.1 on macOS only.
- Windows ZIPs are unsigned portable archives; inherited v64 limits (no installer, auto-update, signing, native WinUI/WebView2 shell, Start-menu registration, file association, ARM64 build).
- `vendor/cezar` is an uninitialized empty submodule (0 bundled files).
- DMG bytes are not claimed bit-reproducible (hdiutil UUID/timestamps/chunking). One build per channel hashed. Deltas vs prior tip `0946eb3`: Stable DMG **-782,487 B**, Development DMG **+1,181 B**; both `hdiutil verify` and mounted-tree equality pass.
- The Windows archive contains one third-party dependency test file (`app/node_modules/dijkstrajs/test/dijkstra.test.js`); 0 first-party app/package test paths.
- Builds used host Node v24.15.0 / npm 11.12.1; macOS used minimal env, Windows used ambient shell env; official Node win-x64 ZIP came from local cache; `npm ci --omit=dev --ignore-scripts` ran inside the temp staged payloads. The worktree had no local `node_modules`; tests resolved dependencies from the parent checkout `node_modules` (read-only). No source/lockfile change.
- Packaging/build tooling unchanged. Only shipped runtime changes vs `0946eb3`: `app.js` (M, +164/-6), `nightShiftExecutor.js` (NEW 42,868 B), `providerUpdates.js` (NEW 57,633 B); app file count 1,479 (was 1,477), migrations 67, icons/ShallHost/launcher/Node hashes unchanged.
- `providerUpdates.js` is the w256 pure module and is **NOT wired into `app.js`** (0 references) — static presence only; no provider update UI/route/execution is claimed.
- Night Shift executor is default OFF (`autoRunNightShift` defaults false; env `SHALL_NIGHT_SHIFT_EXECUTOR=1` opt-in). Static presence + deterministic unit tests only; no live Night Shift execution from these exact artifacts is claimed.
- ZIP sizes vs prior: Stable **46,896,696** (+52,982), Development **46,910,943** (+53,023); app bytes +110,560 per channel; Windows manifest `totalBytes` stable 129,186,961, development 129,187,014 (each +219,876).
- Build logs/temp outputs not committed; no GUI/live claim. No paid provider/model call was made by tests.

## 8. Reproduce / handoff

1. From `.worktrees/worker-257-final-artifacts` at `ac1f434` (branch `swarm/v7-final-artifacts-ac1`), run the two minimal-env macOS build commands and the two `--verify` commands above with fresh temp output dirs.
2. Run `node scripts/build-windows-portable.mjs --channel all` from the clean worktree; verify both ZIPs with `--verify`; `unzip -t`; `unzip` and `shasum -a 256 -c SHA256SUMS.txt`; parse both `packaging/windows/launch.ps1`/`stop.ps1` with PowerShell 7.7.1 `[System.Management.Automation.Language.Parser]::ParseFile`.
3. Run the test commands in §5 and `node scripts/secret-scan.mjs`.
4. Inspect `reports/evidence/v7-final-artifacts-ac1-2026-12-22.json`: `macos.channels.stable|development` (`app`, `dmg.attachCheck`, `manifest.verification`, `structure.remotePwaAssets`, `structure.mobileCommandInbox`, `structure.nightShiftExecutor`, `structure.providerUpdates`, `icon`, `structure.payloadScan`), `windows.channels.stable|development` (`zip`, `counts`, `sha256sums`, `contentVerification`, `icon`, `powershellParseRows`), `checksSummary`, `tests`, `limits`.
5. **Outstanding (not in this scope):** real Windows x64 host execution (manual acceptance matrix in `v7-final-windows-tip.md` §4), live GUI smoke of these exact `ac1f434` macOS artifacts, live `/remote/` + command-inbox load from them, live Night Shift execute flow from the artifacts (covered by unit tests only), providerUpdates wiring (pure module only), Developer ID signing/notarization, x86_64 execution, publishing DMGs/ZIPs. Lead should inspect and merge this branch (evidence commit SHA reported in the worker completion message); do not merge/push from this worker.
