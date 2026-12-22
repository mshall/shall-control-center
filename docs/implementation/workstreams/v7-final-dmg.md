# V7 Final DMG — latest-main Stable + Development full package verification at main `4ff938a`

**Status:** VERIFIED_TEST (staging, ad-hoc only) · **Date:** 2026-12-22 GST (16:30–16:34 UTC) · **Branch:** `swarm/v7-final-dmg` · **Base/commit:** `4ff938aa1090bbce44b6c6acd3f28f3050584d46`
**Timeline:** tree `tree-5b69afa374319480` · task `v7-qualification/e3-release-gates`.
**Scope:** new `reports/evidence/v7-final-dmg-2026-12-22.json` and this handoff only. `scripts/package-macos-dmg.sh`, `scripts/v64-package-helpers.mjs`, Swift, `app.js`, `v3-client.js`, tests, installed apps and owner runtime were **not** edited by this worker. The worktree was clean at `4ff938a` before the builds; only the two scope files were added after verification. Nothing was merged, pushed or installed.

## Result

Both channels were packaged from the same clean commit `4ff938a` in fresh temp output directories with an `env -i` minimal environment: a full `.app` + UDZO DMG + `package-manifest.json` each. Both manifests re-verified explicitly with `--verify` exit 0 (JSON `"ok":true`). Independent walks of the staged apps matched the manifests exactly (files, symlinks, bytes, hashes), and both DMGs mounted read-only with app trees byte-identical to the staged apps (`hdiutil verify` VALID, attach/detach exit 0). Default package + regression suites: **34 tests — 32 pass, 0 fail, 2 skipped (opt-in GUI only)**, all on the first attempt. Additional changed-scope suites for the white icon and Swift host deltas (incl. `swiftc` typechecks): **20 tests — 20 pass, 0 fail, 0 skipped**. No packaging defect reproduced.

This report **supersedes** `reports/evidence/v64-final-dmg15-2026-12-22.json` and `docs/implementation/workstreams/v64-final-dmg15.md` (base `405121d8381e1058a27b572a03db1c15520b851c`). Source between the two bases is **102 commits** and now includes all V7 code: the V7 runtime/UI modules, the white rounded-square native macOS app icon, and the U05 multi-window restoration follow-up. Against final-dmg15 app builds the manifest path set has **20 added files, 0 removed files, 26 changed files per channel**, and **+2,199,349 bytes per channel** (app files 1,450 → 1,470; symlinks 30 unchanged). Migrations **66 → 67**, head **`0067_v66_schedules.sql`**. Scripts/helpers/host-build-script/package-lock are hash-identical to final-dmg15; manifest inputs that changed are `hostSourceSha256` and `packageInfoSha256` per channel (the white `Shall.icns` is a bundle resource, not a manifest input hash).

## Commands (build-time, minimal env)

```bash
env -i HOME=/Users/shall PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin \
  TMPDIR=/private/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v7-final-dmg-2026-12-22.aWrCDs/tmpbuild LANG=en_US.UTF-8 \
  /bin/bash scripts/package-macos-dmg.sh --channel stable --output /private/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v7-final-dmg-2026-12-22.aWrCDs/stable

env -i HOME=/Users/shall PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin \
  TMPDIR=/private/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v7-final-dmg-2026-12-22.aWrCDs/tmpbuild LANG=en_US.UTF-8 \
  /bin/bash scripts/package-macos-dmg.sh --channel development --output /private/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v7-final-dmg-2026-12-22.aWrCDs/development

env -i HOME=/Users/shall PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin \
  TMPDIR=/private/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v7-final-dmg-2026-12-22.aWrCDs/tmpbuild LANG=en_US.UTF-8 \
  /bin/bash scripts/package-macos-dmg.sh --verify /private/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v7-final-dmg-2026-12-22.aWrCDs/<channel>/package-manifest.json
```

`env -i` was used (no ambient `PORT`/`SHALL_*`/other variables). `HOME` was kept only for npm cache/git tooling; the packager's launcher self-check uses a throwaway probe HOME inside its own work dir. No app window was launched and nothing connected to 3995/3996 or wrote either owner profile. Builds ran from the assigned worktree at `4ff938a`; `git status` was empty before the builds (only the tracked revision `4ff938a`) and showed only the two new scope files after them.

## Artifacts (one build per channel, from `4ff938a`)

| | Stable | Development |
|---|---|---|
| App | `Shall Control Center.app` | `Shall Control Center Dev.app` |
| Bundle ID | `com.shall.controlcenter.personal` | `com.shall.controlcenter.dev` |
| Channel / profile | `stable` / `shall-control-center` | `development` / `shall-control-center-dev` |
| Default port (plist/launcher) | **3995** | **3996** |
| Version / build | `3.1.0` / `301` | `3.1.0` / `301` |
| App files / symlinks | **1,470 / 30** | **1,470 / 30** |
| App total bytes | **271,632,271** | **271,632,311** |
| App tree SHA-256 | `9e6c00f45bca00d7cc8c8aefad4130fa486411b390c383ca1f455fe19267fceb` | `88996a776763698e992cb0f5d4164e47049fd35fbccdfc8874a45c55831790c8` |
| Symlinks SHA-256 (both) | `2014bf518c857db335c0797b4a351359ab0507a234c980b527ff034f1d839547` | same |
| DMG file | `Shall-Control-Center-3.1.0.dmg` | `Shall-Control-Center-Dev-3.1.0.dmg` |
| DMG size / SHA-256 | **107,224,513** / `fc29d09c0438db1ad9ad24760af13d73812e9e66d3aa453e21cde9138722cd4f` | **107,224,210** / `e229bb0cc5e6255c166e44322fc99fcc35b9fbd854493271d45e106082eee7e7` |
| Manifest size / SHA-256 | **327,103** / `ac8d6fb715f0b60c37f2e6b19f5347377d446012a393b85e942793e7815ca9d9` | **327,114** / `4a43a6b0b67f7f15b3a425bf905ba307ecb0323eb6a73c93a4002a7cb8512b0e` |
| Manifest `generatedAt` | `2026-12-22T16:31:07.044Z` | `2026-12-22T16:31:33.074Z` |
| Build exit / time, manifest `--verify` | 0 / 25,045 ms; exit 0, 633 ms | 0 / 24,359 ms; exit 0, 476 ms |
| Bundled Node | **v24.15.0**, `darwin arm64` executed; binary universal **x86_64 + arm64** | same |
| Node SHA-256 | `ee9769a4925b98eeedb8b971d6d20a366ef4dc4a6b650c1cc4251a8ed1098ce8` | same |
| `ShallHost` SHA-256 | `54e21a1fe17da9c50adcf8039bd9f2ed065ed6f02caf4c0689ff767fa09cafae` | `398f7936e2af6a5262943c29a3e8011dade826535f63ca1341dc97b311826524` |
| Launcher `Shall` SHA-256 | `5f17817be73abb8993ff08b3d479e280ffc605c224ee7d431eb336e93631a8df` | `5e75aff089d124c15e489fa6dc930cc0143dbac3d7355fadbf9db6bca5285cac` |
| Outer app CDHash | `24a10cc8033313d5e3541f1fe6cbde37f4e6c611` | `dda39538c35c1115192db7cc160fd7c83fbab3cf` |
| `packageInfoSha256` (manifest input) | `558df1da60b6ed0f4f1da9185d30cef0a23af26bdf3f7cd6310834fbe20dd82f` | `84c1e58b08fde18ea426386dc49f5a57a2c52147417326ce3d5886c257d201a7` |

`app tree SHA-256` = SHA-256 over the independent walk's file lines `<fileSha256>  <path relative to .app root>\n` in walk order (same walker/order as the manifest and the prior final-dmg reports); `symlinks SHA-256` = same for lines `<linkPath> -> <target>\n`. An independent walk of each staged app produced exactly the same file/symlink lists as the manifest, and the manifest-derived digest equals the disk digest.

Both channels' embedded `package-info.json` records `sourceCommit: 4ff938aa1090bbce44b6c6acd3f28f3050584d46`, `sourceBranch: swarm/v7-final-dmg`, `sourceTrackedDirty: false`, `staging: true`, `signing: "ad-hoc"`, `notarized: false`, `developerId: false`. Input hashes in both manifests: host Swift source `1896b0d0…fd9e64` (**changed** from `67f96c79…d3be1f` at final-dmg15), host build script `fe601927…03108`, package script `2cd30aaf…b7756`, helpers `0b25866c…8d69d`, package-lock `1eeb40ac…2eaa8` — all others unchanged since final-dmg15. `packageInfoSha256` differs per channel (see table). Delta vs final-dmg15: **20 added, 0 removed, 26 changed** per channel (app files 1,450 → 1,470; +2,199,349 bytes per channel); migrations 66 → 67 with head `0067_v66_schedules.sql`. Added files are the V7 runtime modules (`modelMarketplace.js`, `scheduleExecutor.js`, `v7ContextBackup.js`, `v7Orchestration.js`, `v7RemoteRuntime.js`, `v7RoutingTeamRuntime.js`, `v7Runtime.js`, `encryptedBackup.js`, `runWatchdog.js`, `autoTeam.js`, `budgetLedger.js`, `contextManager.js`, `hardwareIntelligence.js`, `missionControl.js`, `nightShift.js`, `providerRouting.js`, `schedules.js`, `remoteControl.js`), migration `0067_v66_schedules.sql`, and `scripts/build-windows-portable.mjs`. Changed files include the white `Shall.icns` template/iconset/brand manifest, the rebuilt `ShallHost` (U05 multi-window restoration), `app.js`, `v3-client.js`, `v3-style.css`, `fixtures.js`, `scheduler.js`, `principalAuthorization.js`, `build-brand-assets.mjs`, `verify-backup-roundtrip.mjs`, and the re-stamped notice/package-info/code seal. DMG deltas: Stable **+655,200** bytes, Development **+652,424** bytes (see size note below).

### White `Shall.icns`

`Contents/Resources/Shall.icns` and `Contents/Resources/runtime/brand/shall-53B/derivatives/macos/Shall.icns` are both **`d2e0451c260e6c72bdd8d6b84b8c8a2e6830a736ecbc7858a9c2b5735c63484c`** in both channels, equal to the repo template and brand source icon. The prior final-dmg15 embedded `5dee1c570ef7b0ee9993c12b1987f280e8824255eb9a4fe02d535a734a60adb4` (old icon). The changed-scope `v64-icon-white.test.js` passed (template/app-resource hash assertions, iconset, web derivatives unchanged, macOS iconutil round-trip).

### Size note

App growth is +2,199,349 bytes per channel (20 added files, 26 changed). DMG size grew +655,200 (Stable) / +652,424 (Development), larger than the app growth, consistent with hdiutil chunking/compression variance. `hdiutil imageinfo`: Stable compressed-in-use 94,857,585 → 95,517,478, wasted 11,686,498 → 11,681,682, total 319,693,824 → 322,230,272; Development compressed-in-use 94,858,720 → 95,519,136, wasted 11,687,415 → 11,679,721, total 319,693,824 → 322,230,272. `hdiutil verify` passes and each mounted app tree equals its staged app exactly (no added payload beyond the recorded app delta). Recorded as hdiutil size variance, not a packaging defect; DMG bytes are not claimed bit-reproducible.

**Evidence:** `reports/evidence/v7-final-dmg-2026-12-22.json` — **62,099 bytes**, SHA-256 `e08d61b1d3dc8f0d0a9a2146b1fe4b4380a7c7ef054829b4056083a00f359fda`, `verdict: "pass"`, `generatedAt: 2026-12-22T16:34:25.790Z`.
**Temp base kept (not committed, may disappear):** `/private/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v7-final-dmg-2026-12-22.aWrCDs/` (realpath; `stable/`, `development/`, `logs/`, `attach-stable/`, `attach-development/`, `probe-home-stable/`, `probe-home-development/`, `tmpbuild/`, `independent-verify.mjs`, `attach-check.mjs`, `facts-capture.sh`, `run-timed.sh`, `make-evidence-v7.mjs`).

### Manifest verification block (both channels)

`plistLint: true`, `codesignVerified: true`, `noPersonalData: true`, `structureMissing: []`, `dmgHdiutilVerify: true`, `dmgAttachCheck: true`; `bundleId` = channel id. All boolean verification flags true (`structure.verificationFlagsAllTrue: true`). Explicit `--verify` runs after the builds returned exit 0 with JSON `{"ok":true,"appFiles":1470,"symlinks":30,"totalBytes":271632271|271632311,"plistLint":true,"codesignVerified":true,"dmg":{…}}` matching the manifest + DMG hashes above. The packaging script also re-hashes its own finished output via the same verify code path at the end of each build.

## Structure, plist, signing

- **Structure:** all 20 required entries present (the helper's `verifyAppStructure` list has 20 entries; `requiredEntriesAllPresentOnDisk: true`), `structureMissing: []`; **67 SQL migrations (equals repo count 67; bundled migration filename list equals repo list)**, head **`0067_v66_schedules.sql`**; 28 `@shall/*` workspace symlinks pointing inside the bundle, bundled `hono` / `@hono/node-server` package files plus the `@shall/shall-store` workspace symlink, Arabic font, brand assets, game reference dist. No workspace `test(s)` paths, no `runtime-config` / `cli-profile-config` / `.env` / `.sqlite` / `.db` / `.pem` / `.key` / `.git` inside either bundle. Independent payload scan: **0** forbidden-path matches, **0** traversal entries, **0** home/worktree-path content hits (also `grep -a -r -l` over every staged file incl. the ~241 MB node binary: 0 files per channel), **0** dangling/escaping symlinks, no DB/env/runtime-config files. `noPersonalData: true`, `hasPrebakedRuntimeConfig: false`. `vendor/cezar` has 0 bundled files (uninitialized submodule). Note: `structure.hasBundledHono` is `true` (hono and @hono/node-server are file entries; @shall/shall-store is a workspace symlink).
- **Plist (both, 21 keys each; `plutil -lint` OK):** `CFBundleExecutable=Shall`, `CFBundlePackageType=APPL`, `CFBundleShortVersionString=3.1.0`, `CFBundleVersion=301`, `LSMinimumSystemVersion=13.0`, `NSHighResolutionCapable=true`, `LSUIElement=false`, `NSPrincipalClass=NSApplication`, `NSAppTransportSecurity` allows local networking and insecure HTTP for `127.0.0.1`/`localhost`; `CFBundleIconFile=Shall.icns`. Channel keys differ:
  - Stable: `CFBundleIdentifier=com.shall.controlcenter.personal`, `CFBundleName`/`CFBundleDisplayName=Shall Control Center`, `ShallChannel=stable`, `ShallProfileName=shall-control-center`, `ShallDefaultPort=3995`, `ShallBundledNodeVersion=v24.15.0`.
  - Development: `com.shall.controlcenter.dev`, `Shall Control Center Dev`, `development`, `shall-control-center-dev`, `3996`, `v24.15.0`.
- **Signing:** outer app, nested `ShallHost` and nested `Helpers/node` are all **ad-hoc** — `CodeDirectory flags=0x2(adhoc)`, `Signature=adhoc`, `TeamIdentifier=not set`. Outer identifiers are the channel ids; outer CDHash `24a10cc8033313d5e3541f1fe6cbde37f4e6c611` (Stable) / `dda39538c35c1115192db7cc160fd7c83fbab3cf` (Development); sealed resources files 1,494 each; `Info.plist entries=21`. `codesign --verify --deep --strict --verbose=4` exit 0 for both apps ("valid on disk", "satisfies its Designated Requirement"). `ShallHost` is Mach-O thin arm64 (CDHash `26a812e2…` stable / `cc368860…` dev); Node is Mach-O universal x86_64+arm64 (CDHash `5bcdbde6…`). Entitlements: none emitted. **DMG: unsigned** (`codesign --verify <dmg>` exit 1, "code object is not signed at all"); `hdiutil verify` passes; `hdiutil imageinfo` → `Format: UDZO`.
- **Gatekeeper limit recorded:** `/usr/sbin/spctl --assess --type execute` on each app returns exit 3 / **rejected** — expected for an ad-hoc, non-notarized staging build; not a release and not a pass criterion.

## Bundled Node and throwaway-HOME launcher probe

`Contents/Helpers/node --version` → `v24.15.0`, `process.platform=darwin`, `process.arch=arm64`; `lipo -archs` → `x86_64 arm64`. Only the arm64 slice was executed.

For each built app, `Contents/MacOS/Shall` was invoked with a **throwaway HOME** under the temp base (`<temp-base>/probe-home-<channel>`) and `env -i HOME=… PATH=/usr/bin:/bin:/usr/sbin:/sbin TMPDIR=<temp-base>/tmpbuild LANG=en_US.UTF-8`:

- `--print-config` exit 0 → `<HOME>/Library/Application Support/<profile>/runtime-config` (Stable `shall-control-center`, Development `shall-control-center-dev`; printed path equals expected); config mode `0600`, `cli-profile-config` mode `0600`, profile dir `0700`; `cli-profile-config` also written; stderr empty.
- `--check-config` exit 0 → `configuration ok`, `port=3995` (Stable) / `port=3996` (Development); config `SHALL_ROOT` / `SHALL_NODE_BIN` point inside its own staged app; log path inside its throwaway HOME. No window opened, no runtime started, owner profiles untouched.
- Probe timings: Stable --print-config 48 ms, --check-config 53 ms; Development --print-config 43 ms, --check-config 55 ms.

## Independent DMG attach check (no launch)

For each DMG: `hdiutil attach -nobrowse -noautoopen -readonly -mountpoint <temp-mount> …` exit 0, root holds `<app>` and `Applications -> /Applications` (exact), mounted plist identity matches the channel, and an independent tree hash of the **mounted app equals the staged app** (files/symlinks/bytes/tree SHA exactly; file list and symlink list both equal). `ShallHost`, launcher, `node` and `package-info.json` `cmp`-identical. `hdiutil detach` exit 0; mount dirs empty afterwards; no temp image remains attached and `hdiutil info` has 0 entries matching the temp base. Stable attach 307 ms / detach 327 ms; Development attach 243 ms / detach 161 ms; `hdiutil imageinfo` → `Format: UDZO`. Mounted tree SHA-256 equals the staged values above (Stable `9e6c00f4…267fceb`, Development `88996a77…31790c8`).

## Default package tests + regression (run after the artifact builds)

| Command | Result | Runner duration |
|---|---|---|
| `node --test apps/local-runtime/test/v64-package.test.js` | **6 pass / 0 fail / 0 skipped**, exit 0 (includes Development app+DMG build, start via bundled Node on an isolated free port, health, stop; Stable staging build `--no-dmg`) | 38,766.737791 ms (wall 38,820 ms) |
| `node --test apps/local-runtime/test/v64-stable-package-cold.test.js` | **2 tests — 1 pass / 0 fail / 1 skipped**, exit 0 — launcher HOME contract passed; GUI cold-launch skipped by design (`SHALL_V64_COLD_GUI=1` opt-in) | 50.912125 ms (wall 95 ms) |
| `node --test apps/local-runtime/test/v64-channel-isolation.test.js` | **3 tests — 2 pass / 0 fail / 1 skipped**, exit 0 — launcher channel-isolation contract and owner-log leak check passed; two-GUI-app test skipped by design (`SHALL_V64_CHANNEL_ISOLATION=1` opt-in) | 72.871292 ms (wall 110 ms) |
| `node --test apps/local-runtime/test/v63-installer.test.js apps/local-runtime/test/v63-native-host-static.test.js apps/local-runtime/test/v63-runtime-profile.test.js` | **23 pass / 0 fail / 0 skipped**, exit 0 (regression) | 5,519.747125 ms (wall 5,558 ms) |

**Total: 34 tests — 32 pass, 0 fail, 2 skipped (opt-in GUI only); wall 44,583 ms (sum runner duration 44,410.268333 ms).** All four commands exited 0 on the first attempt under the shell ambient env (`TMPDIR=/var/folders/67/.../T/`, `LANG=C.UTF-8`); `testAttempts` is `[]` (no retry needed). The tests use their own temp dirs/HOME and free ports; `v64-package.test.js` starts only a packaged Development runtime in a temp HOME and never connects to 3995 or 3996.

**Additional changed-scope tests at `4ff938a` (not counted in the 34-test default set; cover the white icon and Swift host deltas and handoff):**

| Command | Result | Runner duration |
|---|---|---|
| `node --test apps/local-runtime/test/v64-icon-white.test.js apps/local-runtime/test/v64-multiwindow.test.js apps/local-runtime/test/v64-multiwindow2.test.js` | **20 pass / 0 fail / 0 skipped**, exit 0 — white app icon source/derivative/template assertions incl. macOS iconutil round-trip; w197 multi-window host source contracts; U05 restoration-follow-up source contracts; includes `swiftc` typechecks of `ShallHost.swift` for macOS 13+ | 1,324.129542 ms (wall 1,360 ms) |

**Delta total: 20 tests — 20 pass, 0 fail, 0 skipped; wall 1,360 ms (runner sum 1,324.129542 ms); exit 0 on the first attempt** (`additionalChangedScopeTotals` in the evidence). These are source-contract and compile checks only; **no live GUI was exercised**. Other opt-in suites (e.g. `v65-real-model-queue-e2e.test.js`, GUI cold/channel isolation) were not rerun in this packaging pass; their committed evidence remains prior evidence for other builds.

## Owner runtime / 3995–3996 isolation

No build, verify, launcher probe or test connected to port 3995/3996 or wrote either owner profile. Owner listeners were observed read-only with `lsof -nP -iTCP:<port> -sTCP:LISTEN` before the builds (`2026-12-22T16:30:40Z`, after creating the temp base) and after tests (`2026-12-22T16:33:13Z`): **127.0.0.1:3995 PID 19306 (node)** and **127.0.0.1:3996 PID 19486 (node)**, both unchanged during this run. (PIDs differ from earlier snapshots because owner listeners were restarted between runs; only stability within this run is claimed.) Stable's default 3995 and Development's 3996 are only baked into plist/launcher metadata in the temp output; the probe's generated configs live under throwaway HOME directories in the temp base. No temp-app process remains running, no temp DMG is mounted (post-checks at 16:33:13Z: 0 hdiutil entries matching the temp base, 0 temp app processes, attach dirs empty), and `/Applications` has no Shall entry. (`tmpbuild` retains only the npm `node-compile-cache` directory.)

## Honest limits (not claimed)

- **Ad-hoc staging only.** No Developer ID, no notarization, no Gatekeeper distribution claim; `spctl --assess` rejected both apps (exit 3), as expected. Nothing installed into `/Applications`. DMGs themselves are unsigned.
- **macOS 27.0.1 (26A434) arm64 only.** Bundled Node is universal but only the arm64 slice was executed.
- **No GUI/live verification of these exact final `4ff938a` artifacts.** Build self-check and this report ran `Shall --print-config`/`--check-config` only; default `v64-package.test.js` started a separately built packaged Development runtime via the bundled Node CLI (health/stop) and passed, but the two opt-in GUI suites were skipped. The additional icon/multiwindow suites are source-contract + `swiftc` typecheck only, no live UI. Prior GUI evidence for other builds remains in prior evidence files; it is not re-proven here.
- **`vendor/cezar` is an uninitialized empty submodule** (0 bundled files); Cezar cockpit and git-worktree features in the packaged runtime remain unavailable as previously documented.
- **DMG bytes are not claimed bit-reproducible** across runs (hdiutil UUID/timestamps); one build per channel is hashed here. DMG deltas vs final-dmg15: Stable +655,200 bytes, Development +652,424 bytes; `hdiutil imageinfo` shows compressed-in-use 94,857,585 → 95,517,478 (Stable) and 94,858,720 → 95,519,136 (Development); `hdiutil verify` passes, and each mounted app tree equals its staged app exactly — chunking/compression variance, not added payload beyond the recorded app delta.
- **DMG is not code-signed** (`codesign --verify` reports "code object is not signed at all"); only the app bundle and its nested binaries are ad-hoc signed. `hdiutil verify` and read-only attach checks passed.
- **Build used host npm 11.12.1 and Node v24.15.0** (`/usr/local/bin`), `npm ci --omit=dev --ignore-scripts --no-audit --no-fund`; no dependency install scripts executed; npm cache/network assumed available.
- **Temp outputs/logs are kept only in the temp base and are not committed**; no app/DMG/manifest binaries are in git. Only the two new files in `Scope` were added.
- **Packaging/build tooling unchanged; source deltas only.** `scripts/package-macos-dmg.sh`, `scripts/v64-package-helpers.mjs`, `scripts/build-macos-native-host.sh` and `package-lock.json` are hash-identical to final-dmg15 at `405121d`. Between the bases (102 commits) source adds all V7 runtime/UI code, the white `Shall.icns`, and the U05 `ShallHost.swift` restoration follow-up. Delta vs final-dmg15: 20 added files, 0 removed, 26 changed per channel, +2,199,349 bytes; migrations 66 → 67, head `0067_v66_schedules.sql`; launcher/bundled Node hashes unchanged. The manifest inputs that changed are `hostSourceSha256` and `packageInfoSha256` per channel.
- **Default package suites** ran on the first attempt with the shell default TMPDIR: 34 tests, 32 pass, 0 fail, 2 skipped (opt-in GUI only); no `testAttempts` retry was needed.
- **Additional changed-scope suites** ran on the first attempt: `v64-icon-white.test.js`, `v64-multiwindow.test.js`, `v64-multiwindow2.test.js` — 20 tests, 20 pass, 0 fail, 0 skipped (source contracts + `swiftc` typechecks; no live GUI). Not counted in `testTotals`; `additionalChangedScopeTotals` records them.
- **Superseded prior report:** `v64-final-dmg15` at `405121d` (66 migrations, 1,450 app files, old icon) is retained as history; this report reflects current `4ff938a` main and records the V7 code, white icon and U05 restoration follow-up.

## Reproduce / resume

1. From `.worktrees/worker-240-v7-dmg` at `4ff938a` (branch `swarm/v7-final-dmg`), run the two build commands and the two `--verify` commands above (fresh temp output dirs).
2. Run the four default test commands above under the shell default TMPDIR; totals 32 pass / 2 skip / 0 fail. Optionally run the changed-scope suites `node --test apps/local-runtime/test/v64-icon-white.test.js apps/local-runtime/test/v64-multiwindow.test.js apps/local-runtime/test/v64-multiwindow2.test.js`; totals 20 pass / 0 skip / 0 fail.
3. Inspect `reports/evidence/v7-final-dmg-2026-12-22.json` (`artifacts.stable` / `artifacts.development`, `shared`, `tests`, `additionalChangedScopeTests`, `testAttempts`, `limits`, `ownerRuntimeIsolation`, `priorReportComparison`).
4. Outstanding (not in this scope): GUI launch smoke of these exact final temp artifacts; opt-in GUI cold/channel-isolation suites; Developer ID signing/notarization; x86_64 execution; committing/publishing DMGs (binaries deliberately not committed). Lead should inspect and merge this branch (evidence commit SHA is reported in the worker completion message); do not merge/push from the worker.
