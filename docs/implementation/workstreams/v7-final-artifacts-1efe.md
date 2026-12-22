# V7 final artifacts at `1efe84b` — macOS Stable + Development apps/DMGs and Windows x64 portable ZIPs (w260)

> **Status:** VERIFIED_TEST — macOS staging apps+DMGs (ad-hoc, no GUI/live claim) · BUILT + STATIC_VERIFIED + PACKAGE_TESTED — Windows x64 portable ZIPs · **Windows runtime execution UNVERIFIED**.
> **Timeline:** tree `tree-5b69afa374319480` · tasks `v7-qualification`, `e3-release-gates`, `g-windows-run` (IDs from the lead assignment).
> **Branch / worktree / base:** `swarm/v7-final-artifacts-1efe` · `.worktrees/worker-260-final-artifacts` · `1efe84b2b664ca84c95c9283946b754bc89307f0` (clean).
> **As of:** 2026-12-22 ~18:50 UTC (Asia/Dubai). Host macOS 27.0.1 (26A434) arm64, Node v24.15.0, npm 11.12.1, PowerShell 7.7.1 (macOS, parse only).
> **Scope:** NEW `reports/evidence/v7-final-artifacts-1efe-2026-12-22.json` and this handoff only. No source, script, test, template or packaging file was edited; no merge/push.

## 1. Outcome

From the clean `1efe84b` worktree, one build per target was made and verified:

- **macOS:** both channels were built in fresh temp output dirs with an `env -i` minimal environment — full `.app` + UDZO DMG + `package-manifest.json`. Explicit `--verify` returned exit 0 with JSON `"ok":true` for both; independent app walks matched the manifests exactly (files, symlinks, bytes, hashes); both DMGs mounted read-only with app trees byte-identical to the staged apps; `hdiutil verify` passed. Migrations **67** (head `0067_v66_schedules.sql`), white macOS icon unchanged, all verification flags true, no personal-data/secret-path hits.
- **Windows:** `node scripts/build-windows-portable.mjs --channel all` (unchanged builder) wrote both ZIPs, both external manifests and both `.zip.sha256` sidecars under gitignored `artifacts/windows/`. Builder `--verify` returned exit 0 / `ok:true` / `problems:[]` for both. ZIP CRC, extracted `SHA256SUMS.txt` (1,771 OK lines each), independent manifest recount, white-tile ICO `89163d6a…fc2b46`, `/remote` PWA assets, V7 modules, the latest `nightShiftExecutor.js` + `providerUpdates.js`, the **w259 hardware idle-model unload wiring** and the mobile command-inbox routes were all verified statically. All four extracted PowerShell scripts parsed with 0 errors.
- **Code delta vs prior tip at `ac1f434`:** 8 commits (merge of w259 opt-in Hardware Intelligence idle-release → managed Ollama unload + its handoff/register docs). Shipped runtime source changed in exactly **2 files**: `app.js` (+43/−7, 976,388 B) and `v7Runtime.js` (+487/−12, 98,011 B). Packaging scripts/helpers/host/launcher/Node/icons are hash-identical to prior tip. `nightShiftExecutor.js` (42,868 B) and `providerUpdates.js` (57,633 B) are unchanged from `ac1f434`.
- **Tests:** macOS default package suites **34 tests — 32 pass, 0 fail, 2 skipped (opt-in GUI only)**; Windows default **11 tests — 10 pass, 1 skipped**; Windows opt-in full-build **11 pass, 0 skipped**; new-scope hardware-unload/runtime wiring/enforcement + Night Shift + provider-update suites **70 pass, 0 skipped**; regression **20 pass**; prior changed-scope suites **21 pass**. Total **167 tests — 164 pass, 0 fail, 3 skipped**. Every command exited 0 on its first attempt.
- **Prior report retained as history for `ac1f434`:** `reports/evidence/v7-final-artifacts-ac1-2026-12-22.json`. This file supersedes its artifact values for `1efe84b` only.

> **Warning:** nothing was executed on Windows. No app window/GUI or live `/remote/` request was exercised from these exact artifacts. Do not read the static Windows checks as a Windows runtime verification. `providerUpdates.js` is a pure module and is **not wired** into `app.js`; Night Shift execution and the V7 hardware idle-model unload remain default OFF.

## 2. macOS artifacts (one build per channel, from clean `1efe84b`)

| | Stable | Development |
|---|---|---|
| App | `Shall Control Center.app` | `Shall Control Center Dev.app` |
| Bundle ID | `com.shall.controlcenter.personal` | `com.shall.controlcenter.dev` |
| Channel / profile | `stable` / `shall-control-center` | `development` / `shall-control-center-dev` |
| Default port (plist/launcher) | **3995** | **3996** |
| Version / build | `3.1.0` / `301` | `3.1.0` / `301` |
| App files / symlinks | **1,479 / 30** | **1,479 / 30** |
| App total bytes | **271,955,318** | **271,955,358** |
| App tree SHA-256 | `bba1d88cb87d9113ef4472a36f4918adc0067591330ba232d0deca20375f19d2` | `1c55bacf2abf44cd13db972c1bde177cf8e904df6649cf7655679dfbfdd0ca11` |
| Symlinks SHA-256 (both) | `2014bf518c857db335c0797b4a351359ab0507a234c980b527ff034f1d839547` | same |
| DMG file | `Shall-Control-Center-3.1.0.dmg` | `Shall-Control-Center-Dev-3.1.0.dmg` |
| DMG size / SHA-256 | **108,350,890** / `474b37fdea006e19e5a0736489763f0909e8bfa8685ef2ea2354b5a1b7307d0e` | **101,531,169** / `690a6af4fa1d1bdbaeda7dabfd6adbb0a884d7459b39a9a363f6f1eb8e20d0a1` |
| Manifest size / SHA-256 | **329,065** / `292dbed65747368a23ec53b6a0f0e89fc12903390d76c9adf7fcbe59d9b4328a` | **329,076** / `e687803372987eddb6af71d70e381f4d6b59860627144fdbcbe1393fe5422200` |
| Manifest `generatedAt` | `2026-12-22T18:44:24.333Z` | `2026-12-22T18:44:47.370Z` |
| Build exit / wall | 0 / 22,390 ms | 0 / 21,546 ms |
| Manifest `--verify` | exit 0, 640 ms | exit 0, 502 ms |
| Bundled Node | **v24.15.0**, `darwin arm64` executed; universal x86_64+arm64 | same |
| Node SHA-256 | `ee9769a4925b98eeedb8b971d6d20a366ef4dc4a6b650c1cc4251a8ed1098ce8` | same |
| `ShallHost` SHA-256 | `54e21a1fe17da9c50adcf8039bd9f2ed065ed6f02caf4c0689ff767fa09cafae` | `398f7936e2af6a5262943c29a3e8011dade826535f63ca1341dc97b311826524` |
| Launcher `Shall` SHA-256 | `5f17817be73abb8993ff08b3d479e280ffc605c224ee7d431eb336e93631a8df` | `5e75aff089d124c15e489fa6dc930cc0143dbac3d7355fadbf9db6bca5285cac` |
| Outer app CDHash | `c90f4a3eb985a0a18f21006a3213c4eeafcd52b5` | `3dcf8bc9bbc2b19e8b1ce51dbb9740e9eb18395e` |
| `packageInfoSha256` (manifest input) | `1e0e041cfadf3de28fcee5982abb2e598f9d2566f171aae0d6eea35a4de60866` | `8543c5250e788dbdd9a78ed61dbfeadae1268eedb4f48aaf0bd91cc16d38ce1e` |

`app tree SHA-256` = SHA-256 over the independent walk's file lines `<fileSha256>  <path relative to .app root>\n` in lexicographic walk order (same file order as the manifest). The independent walk of each staged app produced exactly the manifest file/symlink lists, and the manifest-derived digest equals the disk digest.

Both channels' embedded `package-info.json` records `sourceCommit: 1efe84b2b664ca84c95c9283946b754bc89307f0`, `sourceBranch: swarm/v7-final-artifacts-1efe`, `sourceTrackedDirty: false`, `staging: true`, `signing: "ad-hoc"`, `notarized: false`, `developerId: false`. Manifest inputs are unchanged from prior tip except `packageInfoSha256` per channel: host Swift `1896b0d0…`, host build script `fe601927…`, package script `2cd30aaf…`, helpers `0b25866c…`, package-lock `1eeb40ac…`.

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

`<TEMP_BASE>` = `/private/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v7-final-artifacts-1efe-2026-12-22.kZWfEQ` (kept, not committed). The `env -i` environment had no ambient `PORT`/`SHALL_*`; `HOME` was kept only for npm cache/git tooling. No app window was launched and nothing connected to 3995/3996 or wrote either owner profile.

## 3. macOS verification performed

`plistLint: true`, `codesignVerified: true`, `noPersonalData: true`, `structureMissing: []`, `dmgHdiutilVerify: true`, `dmgAttachCheck: true` in both manifests. Explicit `--verify` after the builds returned exit 0 with JSON `{"ok":true,"appFiles":1479,"symlinks":30,"totalBytes":271955318|271955358,"plistLint":true,"codesignVerified":true,"dmg":{…}}` matching the manifest + DMG hashes above. Computed structure flags are all true (`verificationFlagsAllTrue: true`).

- **Structure:** all required entries present; **67 SQL migrations equals repo count 67 and exact filename list**, head `0067_v66_schedules.sql`; **28** `@shall/*` workspace symlinks pointing inside the bundle; bundled `hono` + `@hono/node-server` package files and `@shall/shall-store` symlink; Arabic font; brand assets; game reference dist. No workspace `test(s)` paths, no `runtime-config` / `cli-profile-config` / `.env` / `.sqlite` / `.db` / `.pem` / `.key` / `.git` inside either bundle; `vendor/cezar` has 0 files.
- **No personal data / secrets in payload:** independent payload scan → **0** forbidden-path matches, **0** symlink escape/dangling, **0** content hits for `/Users/shall` and the worktree path; full read of every staged file (incl. the ~241 MB node binary) → **0 files** per channel. `noPersonalData: true`, no DB/env/runtime-config files. Repo `node scripts/secret-scan.mjs` → 0 findings over 1333 tracked text files before adding these two scope files (1335 after staging them, also 0 findings; prior ac1f434 report recorded 1331; the two added files since then are the w259 hardware-unload test + doc).
- **White `Shall.icns`:** `Contents/Resources/Shall.icns` and `Contents/Resources/runtime/brand/shall-53B/derivatives/macos/Shall.icns` are both **`d2e0451c260e6c72bdd8d6b84b8c8a2e6830a736ecbc7858a9c2b5735c63484c`** in both channels, equal to repo template and brand source, unchanged from prior tip.
- **PWA + V7 content in the app list:** all **6** `/remote` PWA assets (5 `remote-mobile/*` + `remoteMobile.js`) and all **6** V7 modules (`v7ContextBackup.js`, `v7Orchestration.js`, `v7RemoteRuntime.js`, `v7RoutingTeamRuntime.js`, `v7Runtime.js`, `remoteMobile.js`) are present and sha256-equal to repo source in both channels.
- **Changed in this tip (static only, both channels):**
  - `app.js` **976,388 B**, SHA-256 `cba554e6c552bf4a9ead6185644dd26154544eb9ba5769c23d535c6ce389264d` (equals repo).
  - `v7Runtime.js` **98,011 B**, SHA-256 `c4f29bca07fc9db4c5a91b43f9120afaf985d2338d236fbb8393bbeea53dfa0c` (equals repo).
  - Shipped `app.js` has the w259 hardware unload opt-in: `v7HardwareUnload = process.env.SHALL_V7_HARDWARE_UNLOAD === '1'` (**default OFF**, timeout/cooldown env flags `SHALL_V7_HARDWARE_UNLOAD_TIMEOUT_MS` / `_COOLDOWN_MS`), passes `ollamaRuntime.unloadModel`, and `releaseIdle: true` on the evaluate paths. Shipped `v7Runtime.js` has the injected `unloadModel` callback path, `releaseIdleModel`, and the four audit markers `v7.model_unload_requested|unloaded|failed|skipped`; no `removeModel`/`pullModel`/`/api/delete`/`/api/pull`/`process.kill`/`child_process`. **Static presence only — no live request, no Ollama model unloaded.**
  - `nightShiftExecutor.js` **42,868 B**, SHA-256 `5c6890476c2beef26e65fbbbd2c290220bc7b37d19d828f4fa0703cb0b28f76f` (equals repo, unchanged); `providerUpdates.js` **57,633 B**, SHA-256 `c7c6adf73546fb13c40ca013c546bf2443d796124da904984ceddc9baa62052e` (equals repo, unchanged).
  - `app.js` registers each Night Shift route once (`POST /api/v1/v7/night-shift/execute`, `POST …/unknown-costs/:unknownId/resolve`), reads `SHALL_NIGHT_SHIFT_EXECUTOR=1` / `autoRunNightShift` (default OFF), and wraps `scheduler.worker = nightShiftExecutor.wrapWorker(scheduler.worker)`. **Static only.** `providerUpdates.js` is the w256 pure module; `app.js` has **0** `providerUpdates` references — not wired.
- **Mobile command inbox (w251) in the shipped files:** `app.js` registers all three owner routes exactly once — `GET /api/v1/remote-control/command-inbox`, `POST …/:deviceId/:clientCommandId/execute`, `POST …/:deviceId/:clientCommandId/reject` — and contains 20 distinct `command_*` tokens; `v3-client.js` has `data-remote-section="command-inbox"`, row/project/reason/execute/reject controls and `commandInboxBase`; CSS has `.v7r-inbox-*`; `v7RemoteRuntime.js` has the inbox schema/constants/list helpers (`V7_REMOTE_COMMAND_INBOX_SCHEMA`). **Static content check only — no live request.**
- **Plist / signing:** both Info.plists lint clean (21 keys): `CFBundleExecutable=Shall`, `CFBundleShortVersionString=3.1.0`, `CFBundleVersion=301`, `LSMinimumSystemVersion=13.0`, `NSHighResolutionCapable=true`, `LSUIElement=false`, `CFBundleIconFile=Shall.icns`, channel identity keys differ per channel. Outer app + nested `Contents/MacOS/ShallHost` + `Contents/Helpers/node` are all **ad-hoc** (`flags=0x2(adhoc)`, `Signature=adhoc`, `TeamIdentifier=not set`); `codesign --verify --deep --strict --verbose=2` exit 0; sealed resources files 1,503; entitlements none emitted. **DMG unsigned** (`codesign --verify` exit 1, code object is not signed at all). `spctl --assess --type execute --verbose` returns exit 3 / rejected for both (expected for ad-hoc staging).
- **DMG attach (read-only, no launch):** each DMG `hdiutil verify` VALID, `hdiutil attach -nobrowse -noautoopen -readonly` exit 0, root holds its app + `Applications -> /Applications`, mounted app tree/symlink lists and hashes equal the staged app (1,479 files / 30 symlinks / 271,955,318|358 B; same tree SHA), detach exit 0, mount dir empty/removed. Verify/attach/detach: Stable 2,757/221/141 ms, Development 923/245/164 ms. `hdiutil imageinfo` → Format **UDZO** / `UDIF read-only compressed (zlib)` for both channels; manifest `dmg` flags `dmgHdiutilVerify: true`, `dmgAttachCheck: true`.
- **Bundled Node + launcher probe (throwaway HOME, no GUI):** `Contents/Helpers/node --version` → `v24.15.0`, `darwin arm64` executed; `lipo -archs` → `x86_64 arm64`. `Contents/MacOS/Shall --print-config`/`--check-config` exit 0 for both channels with config path under the throwaway probe HOME, config mode `0600`, profile dir mode `0700`, cli-profile-config `0600`, port=3995/3996, `SHALL_ROOT`/`SHALL_NODE_BIN` inside the staged app, stderr empty. Probe timings Stable 35/39 ms, Development 41/41 ms.

## 4. Windows x64 portable artifacts (one build, `--channel all`, from clean `1efe84b`)

### 4.1 ZIPs and sidecars (exact)

| Channel | ZIP | Bytes | SHA-256 |
| --- | --- | ---: | --- |
| stable | `artifacts/windows/Shall-Control-Center-0.1.0-windows-x64-portable.zip` | 46,909,378 | `488f1e4404b5ce9fa65428e426dc7b1f133abaf8419e31311d963f7de2e7be7e` |
| development | `artifacts/windows/Shall-Control-Center-Dev-0.1.0-windows-x64-portable.zip` | 46,923,632 | `0175e8617a6a8c54889a665edae2cb6d64b52b04515a1e960797d14791244b22` |

| Channel | External `.manifest.json` | Bytes | SHA-256 | `.zip.sha256` sidecar |
| --- | --- | ---: | --- | --- |
| stable | `…-windows-x64-portable.manifest.json` | 334,912 | `e45b82b5b6f91017de53ffabe1d52b958ca0b5071934d062e63f7fab7cd24dec` | 118 bytes; matches ZIP |
| development | `…-Dev-…-windows-x64-portable.manifest.json` | 334,969 | `022371c66d429c47a2d6b1afad0f04e1fde27a23da19098814cde83f286fb61a` | 122 bytes; matches ZIP |

External manifest equals the in-archive manifest with `artifact.size` / `artifact.sha256` filled (the internal ones are `null`), both matching the ZIP; all other fields identical.

### 4.2 In-archive manifest and checksums (exact)

| Channel | `package-manifest.json` bytes | SHA-256 | `SHA256SUMS.txt` bytes | SHA-256 |
| --- | ---: | --- | ---: | --- |
| stable | 334,846 | `426b66c80660e9f57a17bc099a7e6cb67d8ecdbda150baa42acc7b55b09c8002` | 212,119 | `f6954c9376eab11d9f65cae96a07d11d851590c396d1d325486378573156e95d` |
| development | 334,903 | `11122aeab81bf16f92591320860b0d4cbcf63373a6945b3718c1aab2aa080cb6` | 212,131 | `15abc1b2c60e34285cfdbb264e1c4b30b5b6bb221a44a1b0dcf6e4f3d96d2dc2` |

| Channel | ZIP entries | `manifest.files` | `manifest.totalBytes` (files only) | Extracted bytes incl. manifest + sums | Files outside root | Symlink entries |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| stable | 1,772 | 1,770 | 129,235,487 | 129,782,452 | 0 | 0 |
| development | 1,772 | 1,770 | 129,235,540 | 129,782,574 | 0 | 0 |

`SHA256SUMS.txt` has 1,771 lines each (the 1,770 manifest files + `package-manifest.json`), all OK; the 1,772nd archive entry is `SHA256SUMS.txt` itself. Manifest `sources.git`: commit `1efe84b…`, branch `swarm/v7-final-artifacts-1efe`, `dirty:false`; `generatedAt` stable `2026-12-22T18:46:24.882Z`, development `2026-12-22T18:46:30.724Z`. Ports **3997** / **3998**, app names `Shall Control Center` / `Shall Control Center Dev`, version `0.1.0`. Builder SHA-256 `6d3d828b…`, helpers `0b25866c…`, package.json `88d23430…`, package-lock `1eeb40ac…` (unchanged).

### 4.3 Windows verification performed (macOS host, static only)

- **Build:** `node scripts/build-windows-portable.mjs --channel all` exit 0, 12,647 ms; 1,772 entries each; 28 workspace links materialised per channel. **Builder `--verify`** both exit 0 (`ok:true`, `problems:[]`, ports 3997/3998, entries 1,772, manifest files 1,770; 687/734 ms). **ZIP CRC** `unzip -t` both: no errors (911/706 ms). **Sidecar** hashes match ZIP. **Extracted hashes** `shasum -a 256 -c SHA256SUMS.txt`: exit 0, 1,771/1,771 OK per channel. **Independent recount:** 1,770/1,770 manifest entries present with matching size + hash; 0 missing; 0 symlink entries; 0 files outside root; the only files not in `manifest.files` are `package-manifest.json` and `SHA256SUMS.txt`.
- **White-tile Windows icon:** both `<App Name>.ico` are **15,284 B**, SHA-256 **`89163d6aa431d7a938e42551cc0875c67d59f28ec146306c923f0d7a06fc2b46`**, 7 PNG-in-ICO sizes `[16,24,32,48,64,128,256]`, ICO header parse ok (reserved 0, type 1, 7 entries, no problems), byte-equal to repo `brand/shall-53B/derivatives/windows/Shall.ico` and staged `app/brand/…/Shall.ico`; `manifest.icon.background='#FFFFFF'`.
- **`/remote` PWA assets (5, both channels):** `remote-mobile/app.js`, `index.html`, `manifest.webmanifest`, `style.css`, `sw.js` — all present and hash-equal to repo source.
- **V7 modules (6, both channels):** `v7ContextBackup.js`, `v7Orchestration.js`, `v7RemoteRuntime.js`, `v7RoutingTeamRuntime.js`, `v7Runtime.js`, `remoteMobile.js` — all hash-equal to repo source. All **41** `app/apps/local-runtime/src` files are present and match the repo; runtime JS is byte-identical across both channels.
- **Changed in this tip (static only):** `app/apps/local-runtime/src/v7Runtime.js` (98,011 B, `c4f29bca…53dfa0c`, equals repo) and `app/apps/local-runtime/src/app.js` (976,388 B, `cba554e6…389264d`, equals repo) carry the w259 hardware unload wiring (`SHALL_V7_HARDWARE_UNLOAD` default OFF, `v7HardwareUnload`, timeout/cooldown env, `ollamaRuntime.unloadModel`, `releaseIdle: true`; `v7JsUnloadModel`, `releaseIdleModel`, the four `v7.model_unload_*` audit markers, and no forbidden remove/pull/kill calls). `nightShiftExecutor.js` (42,868 B, `5c689047…8f76f`) and `packages/shall-product/src/providerUpdates.js` (57,633 B, `c7c6adf7…2052e`) are present/equal to repo; `app.js` has 0 `providerUpdates` references — **pure module present, not wired**. Static checks only — no live request.
- **Latest mobile command inbox in shipped `app.js`:** all three routes registered exactly once (`GET /api/v1/remote-control/command-inbox`, `POST …/execute`, `POST …/reject`), 20 distinct `command_*` tokens present; shipped `v3-client.js` has `data-remote-section="command-inbox"`, row/project/reason/execute/reject controls and `commandInboxBase`; CSS has `.v7r-inbox-*`; `v7RemoteRuntime.js` has the inbox schema/constants/helpers. Static checks only — no live request.
- **Payload completeness:** **425** app files outside `node_modules` == repo source (0 missing/hash mismatch); **0 first-party project test paths**; one published third-party test file exists (`app/node_modules/dijkstrajs/test/dijkstra.test.js`, from the production dependency, not a project test); 0 macOS asset entries; exactly one `.exe` (`runtime/node/node.exe`); no `.dll`/native `.node` addons.
- **Node runtime (static):** v24.24.0 `win-x64`, pinned official ZIP SHA-256 `97cde0e6…`, `node.exe` 91,081,032 B SHA-256 `48d18928…`, PE32+ x64 (`0x20b`/`0x8664`, ok); `node.exe --version` **not executed**. LICENSE `64baf663…`.
- **PowerShell parse (PowerShell 7.7.1, macOS, `/Users/shall/.cache/pwsh-7.7.1/pwsh`):** all four extracted `.ps1` — `launch.ps1` 1,770 tokens / 0 errors, `stop.ps1` 984 tokens / 0 errors, both channels; **4 scripts, 0 total parse errors**. Windows PowerShell 5.1 not used.
- **Channel diff:** runtime JS identical; top-level names differ for the `.cmd`/`.ico` files (`Shall Control Center*` vs `Shall Control Center Dev*`); content differs for `windows-channel.json`, plus the channel-specific manifest/sums (not in `manifest.files`). Stable-only: `Shall Control Center.cmd`, `.ico`, `Stop Shall Control Center.cmd`; Development-only equivalents with `Dev`.

## 5. Tests (run after the artifact builds from this worktree)

| Command | Result | Wall |
|---|---|---:|
| `node --test apps/local-runtime/test/v64-package.test.js` | **6 pass / 0 fail / 0 skipped**, exit 0 — includes Development app+DMG build in temp, start via bundled Node on isolated port, health, stop; Stable staging build `--no-dmg` | 40,475 ms |
| `node --test apps/local-runtime/test/v64-stable-package-cold.test.js` | **2 tests — 1 pass / 0 fail / 1 skipped** (GUI cold-launch opt-in) | 106 ms |
| `node --test apps/local-runtime/test/v64-channel-isolation.test.js` | **3 tests — 2 pass / 0 fail / 1 skipped** (GUI opt-in) | 116 ms |
| `node --test apps/local-runtime/test/v63-installer.test.js apps/local-runtime/test/v63-native-host-static.test.js apps/local-runtime/test/v63-runtime-profile.test.js` | **23 pass / 0 fail / 0 skipped** | 5,251 ms |
| **macOS default totals** | **34 tests — 32 pass, 0 fail, 2 skipped** | 45,948 ms |
| `node --test apps/local-runtime/test/v64-windows-package.test.js` | **11 tests — 10 pass, 0 fail, 1 skipped** (full-build opt-in only) | 1,149 ms |
| `SHALL_WINDOWS_PACKAGE_E2E=1 node --test apps/local-runtime/test/v64-windows-package.test.js` | **11 pass / 0 fail / 0 skipped** — builds its own temp ZIP, verifies, removes; launcher-host lifecycle runs on local macOS Node.js | 9,649 ms |
| `node --test apps/local-runtime/test/v7-hardware-unload.test.js` | **12 pass / 0 fail / 0 skipped** — w259 opt-in hardware idle-model unload, fake Ollama runtime, temp SQLite through all 67 migrations | 4,550 ms |
| `node --test apps/local-runtime/test/v7-runtime-wiring.test.js` | **8 pass / 0 fail / 0 skipped** — existing V7 runtime wiring regression | 5,635 ms |
| `node --test apps/local-runtime/test/v7-runtime-enforcement.test.js` | **10 pass / 0 fail / 0 skipped** — enforcement status regression (now includes hardware.release) | 3,089 ms |
| `node --test apps/local-runtime/test/v7-nightshift-execution.test.js` | **12 pass / 0 fail / 0 skipped** — w255 Night Shift executor | 4,428 ms |
| `node --test packages/shall-product/test/providerUpdates.test.js` | **28 pass / 0 fail / 0 skipped** — w256 provider update manager core | 103 ms |
| `node --test apps/local-runtime/test/v7-orchestration-wiring.test.js apps/local-runtime/test/v7-schedule-executor.test.js` | **20 pass / 0 fail / 0 skipped** — regression | 3,883 ms |
| `node --test apps/local-runtime/test/v7-mobile-commands.test.js apps/local-runtime/test/v64-win-icon.test.js apps/local-runtime/test/v64-icon-white.test.js apps/local-runtime/test/v7-remote-ui.test.js` | **21 pass / 0 fail / 0 skipped** — w251 inbox unit/UI-contract, white icons, w245 remote UI | 1,099 ms |

All commands exited 0 on the first attempt; `testAttempts: []`. **All tests: 167 tests — 164 pass, 0 fail, 3 skipped.** No live browser/UI was exercised by these runs (opt-in live/GUI suites were not rerun; prior evidence remains for prior builds). `node scripts/secret-scan.mjs` passed with 0 findings; `node --check` on `app.js`, `v7Runtime.js`, `nightShiftExecutor.js`, `providerUpdates.js` and `git diff --check` passed.

## 6. Owner runtime / 3995–3996 isolation

No build, verify, probe or test connected to ports 3995/3996 or wrote either owner profile. Read-only `lsof` before the builds (`18:43:59Z`) and after all tests (`18:49:10Z`): **127.0.0.1:3995 PID 64366 (node)** and **127.0.0.1:3996 PID 64493 (node)**, unchanged during this run. Post-checks: 0 `hdiutil info` entries matching the temp base, 0 processes matching the temp base, 0 mount dirs left, both attach dirs removed/empty, 0 Shall entries in `/Applications`. Temp artifacts: macOS `<TEMP_BASE>/stable|development`; Windows `artifacts/windows/` (gitignored). Neither is committed. Docker Desktop exists but its daemon OSType is `linux` (no Windows containers).

## 7. Honest limits (not claimed)

- **macOS ad-hoc staging only.** No Developer ID, no notarization, no Gatekeeper distribution claim; `spctl --assess` rejected both apps (exit 3), as expected. Nothing installed. DMGs unsigned.
- **macOS 27.0.1 arm64 only**; bundled Node universal but only arm64 slice executed.
- **No GUI/live verification of these exact `1efe84b` artifacts.** Only `--print-config`/`--check-config` probes; default `v64-package.test.js` started a separately built temp Development runtime (health/stop); opt-in GUI suites skipped; changed-scope suites are unit/source-contract checks only. `/remote/` PWA and inbox routes are static presence/hash checks, not served/loaded from these exact artifacts.
- **Windows runtime execution is UNVERIFIED.** No Windows VM, Wine or Windows container; `node.exe` not executed; `.cmd`/`.ps1` not executed on Windows; Windows PowerShell 5.1 not used; named mutex, TcpListener probe, Get-CimInstance, window styles, Edge/Chrome app mode, SQLite/file locking, graceful shutdown and persistence remain untested. The bundled Node version comes from pinned ZIP hash + `node.exe` hash/size + PE facts only (`node.exe --version` not run).
- **Windows package tests ran on macOS host Node.js** (default 10 pass/1 skip; opt-in 11 pass). The opt-in test builds its own temp ZIP, not the main artifacts. PowerShell parse is 7.7.1 on macOS only (4 scripts, 0 errors).
- Windows ZIPs are unsigned portable archives; inherited v64 limits (no installer, auto-update, signing, native WinUI/WebView2 shell, Start-menu registration, file association, ARM64 build).
- `vendor/cezar` is an uninitialized empty submodule (0 bundled files).
- **DMG bytes are not claimed bit-reproducible** (hdiutil UUID/timestamps/chunking). One build per channel hashed. Deltas vs prior tip `ac1f434`: Stable DMG **+804,449 B**, Development DMG **−6,799,126 B** (hdiutil compression/UUID variance; app payload grew only +24,264 B in both channels and mounted-tree equality passes). Both `hdiutil verify` pass; Stable 108,350,890 B, Development 101,531,169 B.
- The Windows archive contains one third-party dependency test file (`app/node_modules/dijkstrajs/test/dijkstra.test.js`); 0 first-party app/package test paths.
- Builds used host Node v24.15.0 / npm 11.12.1; macOS used minimal env, Windows used ambient shell env; official Node win-x64 ZIP came from local cache; `npm ci --omit=dev --ignore-scripts` ran inside the temp staged payloads. The worktree had no local `node_modules`; tests resolved dependencies from the parent checkout `node_modules` (read-only). No source/lockfile change.
- Packaging/build tooling unchanged. Only shipped runtime changes vs `ac1f434`: `app.js` (+43/−7, 976,388 B) and `v7Runtime.js` (+487/−12, 98,011 B) — the w259 opt-in hardware idle-model unload wiring. App file count 1,479 (unchanged), migrations 67, icons/ShallHost/launcher/Node hashes unchanged.
- `providerUpdates.js` is the w256 pure module and is **NOT wired into `app.js`** (0 references) — static presence only; no provider update UI/route/execution is claimed.
- Night Shift executor is default OFF (`autoRunNightShift` defaults false; env `SHALL_NIGHT_SHIFT_EXECUTOR=1` opt-in). Static presence + deterministic unit tests only; no live Night Shift execution from these exact artifacts is claimed.
- **V7 hardware idle-model unload is explicit opt-in, default OFF** (`SHALL_V7_HARDWARE_UNLOAD=1`). Static presence + fixture tests only; **no real Ollama model was loaded or unloaded and no live host was probed**. All unload observations are against a deterministic fake `ollamaRuntime` (temp SQLite, loopback IdP). Timeout stops waiting but cannot abort the underlying HTTP request; ownership proof is the existing process-local allow-list / Shall load-use markers; a tiny race remains between final re-validation and the HTTP call; no live-unload claim for O02.
- ZIP sizes vs prior: Stable **46,909,378** (+12,682), Development **46,923,632** (+12,689); app bytes +24,264 per channel; Windows manifest `totalBytes` stable 129,235,487, development 129,235,540 (each +48,526).
- Build logs/temp outputs not committed; no GUI/live claim. No paid provider/model call was made by tests.

## 8. Reproduce / handoff

1. From `.worktrees/worker-260-final-artifacts` at `1efe84b` (branch `swarm/v7-final-artifacts-1efe`), run the two minimal-env macOS build commands and the two `--verify` commands above with fresh temp output dirs.
2. Run `node scripts/build-windows-portable.mjs --channel all` from the clean worktree; verify both ZIPs with `--verify`; `unzip -t`; `unzip` and `shasum -a 256 -c SHA256SUMS.txt`; parse both `packaging/windows/launch.ps1`/`stop.ps1` with PowerShell 7.7.1 `[System.Management.Automation.Language.Parser]::ParseFile`.
3. Run the test commands in §5 and `node scripts/secret-scan.mjs`.
4. Inspect `reports/evidence/v7-final-artifacts-1efe-2026-12-22.json`: `macos.channels.stable|development` (`app`, `dmg.attachCheck`, `manifest.verification`, `sourceFiles`, `wiring`, `icon`, `migrations`, `structure.payloadScan`), `windows.channels.stable|development` (`zip`, `counts`, `sha256sums`, `contentVerification`, `icon`, `nodeFacts`, `powershellParseRows`), `tests`, `checksSummary`, `limits`.
5. **Outstanding (not in this scope):** real Windows x64 host execution (manual acceptance matrix in `v7-final-windows-tip.md` §4), live GUI smoke of these exact `1efe84b` macOS artifacts, live `/remote/` + command-inbox load from them, live Night Shift execute flow from the artifacts (covered by unit tests only), live Ollama unload from the artifacts (O02; covered by fixture tests only), providerUpdates wiring (pure module only), Developer ID signing/notarization, x86_64 execution, publishing DMGs/ZIPs. Lead should inspect and merge this branch (evidence commit SHA reported in the worker completion message); do not merge/push from this worker.
