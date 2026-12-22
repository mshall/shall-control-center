# V6.4 Final DMG 7 — latest-main Stable + Development full package verification at main `0933435`

**Status:** VERIFIED_TEST (staging, ad-hoc only) · **Date:** 2026-12-22 GST (2026-12-22 06:48–06:53 UTC) · **Branch:** `swarm/v64-final-dmg7` · **Base/commit:** `09334351cbd68f233d95f642a6f5956656dc294a`
**Scope:** new `reports/evidence/v64-final-dmg7-2026-12-22.json` and this handoff only. `scripts/package-macos-dmg.sh`, `scripts/v64-package-helpers.mjs`, Swift, `app.js`, `v3-client`, tests, installed apps and owner runtime were **not** edited. Worktree was clean at `0933435` before the builds; only the two scope files were added after verification. Nothing was merged, pushed or installed.

## Result

Both channels were packaged from the same clean commit `0933435` in fresh temp output directories with `env -i` minimal environment: a full `.app` + UDZO DMG + `package-manifest.json` each. Both manifests re-verified explicitly with `--verify` exit 0 (JSON `"ok":true`). Independent walks of the staged apps matched the manifests exactly (files, symlinks, bytes, hashes), and both DMGs mounted read-only with app trees byte-identical to the staged apps (`hdiutil verify` VALID, attach/detach exit 0). Default package + regression suites: **34 tests — 32 pass, 0 fail, 2 skipped (opt-in GUI only)**, all on the first attempt. No packaging defect reproduced; packaging scripts, host source, host build script and package-lock are hash-identical to final-dmg6 at `cbeda01`.

This report **supersedes** `reports/evidence/v64-final-dmg6-2026-12-22.json` and `docs/implementation/workstreams/v64-final-dmg6.md` (base `cbeda01`). Against the final-dmg6 app builds the manifest path set has **2 added files and 0 removed files per channel**, **9 files changed per channel**, and **+97,264 bytes per channel**. Added files: `Contents/Resources/runtime/apps/local-runtime/src/modelReleaseAdapter.js` and `Contents/Resources/runtime/scripts/app-bundle-updater.mjs`. Changed files (same both channels): `Contents/Resources/PACKAGE-NOTICE.md`, `Contents/Resources/package-info.json`, `Contents/Resources/runtime/apps/local-runtime/src/app.js`, `Contents/Resources/runtime/apps/local-runtime/src/v3-client.js`, `Contents/Resources/runtime/apps/local-runtime/src/v3-style.css`, `Contents/Resources/runtime/packages/shall-execute/src/scheduler.js`, `Contents/Resources/runtime/packages/shall-inference/src/runtimeManagement.js`, `Contents/_CodeSignature/CodeDirectory`, `Contents/_CodeSignature/CodeResources`. Migration count stays **65** (`0065_v64_ownership_columns.sql` last); the symlink set is unchanged (30, same digest); `ShallHost`, launcher and bundled Node hashes are unchanged. All app/DMG/manifest/tree hashes and outer CDHashes are new per channel because the bundled runtime content and stamping changed.

**Evidence:** `reports/evidence/v64-final-dmg7-2026-12-22.json` — **48,997 bytes**, SHA-256 `b18bf765ccf3fa36bdc38d74542934582e278ef1d05279fb5efbfb938605d723`, `verdict: "pass"`, `generatedAt: 2026-12-22T06:52:34.787Z`.
**Temp base kept (not committed, may disappear):** `/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v64-final-dmg7-2026-12-22.mEqDik/` (`stable/`, `development/`, `logs/`, `attach-stable/`, `attach-development/`, `probe-home-stable/`, `probe-home-development/`, `tmpbuild/`, `independent-verify.mjs`, `attach-check.mjs`, `make-evidence.mjs`, `facts-capture.sh`).

## Commands (build-time, minimal env)

```bash
env -i HOME=/Users/shall PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin \
  TMPDIR=/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v64-final-dmg7-2026-12-22.mEqDik/tmpbuild LANG=en_US.UTF-8 \
  /bin/bash scripts/package-macos-dmg.sh --channel stable --output /var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v64-final-dmg7-2026-12-22.mEqDik/stable

env -i HOME=/Users/shall PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin \
  TMPDIR=/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v64-final-dmg7-2026-12-22.mEqDik/tmpbuild LANG=en_US.UTF-8 \
  /bin/bash scripts/package-macos-dmg.sh --channel development --output /var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v64-final-dmg7-2026-12-22.mEqDik/development

env -i HOME=/Users/shall PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin \
  TMPDIR=/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v64-final-dmg7-2026-12-22.mEqDik/tmpbuild LANG=en_US.UTF-8 \
  /bin/bash scripts/package-macos-dmg.sh --verify <temp-base>/<channel>/package-manifest.json
```

`env -i` was used (no ambient `PORT`/`SHALL_*`/other variables). `HOME` was kept only for npm cache/git tooling; the packager's launcher self-check uses a throwaway probe HOME inside its own work dir. No app window was launched and nothing connected to 3995/3996 or wrote either owner profile. Builds ran from the assigned worktree at `0933435`; `git status` was empty before the builds (only tracked revision `0933435`) and showed only the two new scope files after them.

## Artifacts (one build per channel, from `0933435`)

| | Stable | Development |
|---|---|---|
| App | `Shall Control Center.app` | `Shall Control Center Dev.app` |
| Bundle ID | `com.shall.controlcenter.personal` | `com.shall.controlcenter.dev` |
| Channel / profile | `stable` / `shall-control-center` | `development` / `shall-control-center-dev` |
| Default port (plist/launcher) | **3995** | **3996** |
| Version / build | `3.1.0` / `301` | `3.1.0` / `301` |
| App files / symlinks | **1,447 / 30** | **1,447 / 30** |
| App total bytes | **269,290,729** | **269,290,769** |
| App tree SHA-256 | `681fdfd96f3efc83c59819f949f577da979df716fb08eb6578058a2b597495ff` | `86dbe532afff4137d215ed976863be47f6f038f48a155049a5893481166f74ba` |
| Symlinks SHA-256 (both) | `2014bf518c857db335c0797b4a351359ab0507a234c980b527ff034f1d839547` | same |
| DMG file | `Shall-Control-Center-3.1.0.dmg` | `Shall-Control-Center-Dev-3.1.0.dmg` |
| DMG size / SHA-256 | **106,651,430** / `ca2693b0ae90cf3939fdcca9ac91427e3b5d5bce3f871176b4f3cb0f7de4488d` | **106,652,502** / `4323445058b5d388ed429f8e5a49a86e077f2f6a96afa03a51844c78109597f8` |
| Manifest size / SHA-256 | **322,155** / `c0a1ae914f5f8cf56a0c1d1838d5214a99282a1108dd74e4bb4b6bea2199f729` | **322,166** / `cd003945839813bfa0fdcbd8449bcc1b4a42e286bd6af491f81fe1a669eb374b` |
| Manifest `generatedAt` | `2026-12-22T06:49:29.050Z` | `2026-12-22T06:49:50.325Z` |
| Build exit / time, manifest `--verify` | 0 / 24,607 ms; exit 0, 619 ms | 0 / 21,332 ms; exit 0, 450 ms |
| Bundled Node | **v24.15.0**, `darwin arm64` executed; binary universal **x86_64 + arm64** | same |
| Node SHA-256 | `ee9769a4925b98eeedb8b971d6d20a366ef4dc4a6b650c1cc4251a8ed1098ce8` | same |
| `ShallHost` SHA-256 | `808b03d1dc1fe9eb69589d8d4de778c4313141ca597859e6ea2398599e16979f` | `103da895499ed6a8c1436f79994ad4e065f6501ea5d2ff88fd67225e870d0e7c` |
| Launcher `Shall` SHA-256 | `5f17817be73abb8993ff08b3d479e280ffc605c224ee7d431eb336e93631a8df` | `5e75aff089d124c15e489fa6dc930cc0143dbac3d7355fadbf9db6bca5285cac` |
| Outer app CDHash | `830a596c6e2fd6c40639389f370f642d2ca662c2` | `5ac31f6c09326112bd2e63f93e10dbf13ce270c6` |
| `packageInfoSha256` (manifest input) | `fdb26f13d0cbb88014e4a603025f2e4b0ec5e58d204d3fdac487f10de2128a03` | `abce3186e426036be9a024bea275ed7776ebf76e8458bd2ec7765e0a48635ae3` |

`app tree SHA-256` = SHA-256 over the independent walk's file lines `<fileSha256>  <path relative to .app root>\n` in walk order (same walker/order as the manifest and the prior final-dmg reports); `symlinks SHA-256` = same for lines `<linkPath> -> <target>\n`. An independent walk of each staged app produced exactly the same file/symlink lists as the manifest, and the manifest-derived digest equals the disk digest.

Both channels' embedded `package-info.json` records `sourceCommit: 09334351cbd68f233d95f642a6f5956656dc294a`, `sourceBranch: swarm/v64-final-dmg7`, `sourceTrackedDirty: false`, `staging: true`, `signing: "ad-hoc"`, `notarized: false`, `developerId: false`. Input hashes in both manifests: host Swift source `c5aede11…4316`, host build script `fe601927…3108`, package script `2cd30aaf…b7756`, helpers `0b25866c…8d69d`, package-lock `1eeb40ac…2eaa8` — all unchanged since final-dmg6 at `cbeda01`; `packageInfoSha256` differs per channel (see table). Sizes vs final-dmg6: DMG Stable 106,535,785 -> 106,651,430; Development 107,516,035 -> 106,652,502. App totals vs final-dmg6: Stable 269,193,465 -> 269,290,729 (+97,264); Development 269,193,505 -> 269,290,769 (+97,264). DMG bytes are not claimed bit-reproducible across runs.

### Manifest verification block (both channels)

`plistLint: true`, `codesignVerified: true`, `noPersonalData: true`, `structureMissing: []`, `dmgHdiutilVerify: true`, `dmgAttachCheck: true`; `bundleId` = channel id. All boolean verification flags true (`structure.verificationFlagsAllTrue: true`). Explicit `--verify` runs after the builds returned exit 0 with JSON `{"ok":true,"appFiles":1447,"symlinks":30,"totalBytes":…,"plistLint":true,"codesignVerified":true,"dmg":{…}}` matching the manifest + DMG hashes above. The packaging script also re-hashes its own finished output via the same verify code path at the end of each build.

## Structure, plist, signing

- **Structure:** all 20 required entries present (the helper's `verifyAppStructure` list has 20 entries; `requiredEntriesAllPresentOnDisk: true`), `structureMissing: []`; **65 SQL migrations (equals repo count 65)**, 28 `@shall/*` workspace symlinks pointing inside the bundle, bundled `hono` / `@hono/node-server` / `@shall/shall-store`, Arabic font, brand assets, game reference dist. No workspace `test(s)` paths, no `runtime-config` / `cli-profile-config` / `.env` / `.sqlite` / `.db` / `.pem` / `.key` / `.git` inside either bundle. Independent payload scan: **0** forbidden-path matches, **0** traversal entries, **0** home/source-path content hits (also `grep -a -r -l` over every staged file incl. the 241 MB node binary: 0 files per channel), **0** dangling/escaping symlinks, no DB/env/runtime-config files. `noPersonalData: true`, `hasPrebakedRuntimeConfig: false`. `vendor/cezar` has 0 bundled files (uninitialized submodule). Note: the generator's `structure.hasBundledHono` boolean is `false` in this report (as in final-dmg5/6) because it checks `@shall/shall-store/package.json` as a *file* entry, while workspace `@shall/*` packages are symlinks; `hono/package.json` and `@hono/node-server/package.json` are file entries and the `@shall/shall-store` symlink exists (28 workspace symlinks).
- **Plist (both, 21 keys each; `plutil -lint` OK):** `CFBundleExecutable=Shall`, `CFBundlePackageType=APPL`, `CFBundleShortVersionString=3.1.0`, `CFBundleVersion=301`, `LSMinimumSystemVersion=13.0`, `NSHighResolutionCapable=true`, `LSUIElement=false`, `NSPrincipalClass=NSApplication`, `NSAppTransportSecurity` allows local networking and insecure HTTP for `127.0.0.1`/`localhost`. Channel keys differ:
  - Stable: `CFBundleIdentifier=com.shall.controlcenter.personal`, `CFBundleName`/`CFBundleDisplayName=Shall Control Center`, `ShallChannel=stable`, `ShallProfileName=shall-control-center`, `ShallDefaultPort=3995`, `ShallBundledNodeVersion=v24.15.0`.
  - Development: `com.shall.controlcenter.dev`, `Shall Control Center Dev`, `development`, `shall-control-center-dev`, `3996`, `v24.15.0`.
- **Signing:** outer app, nested `ShallHost` and nested `Helpers/node` are all **ad-hoc** — `CodeDirectory flags=0x2(adhoc)`, `Signature=adhoc`, `TeamIdentifier=not set`. Outer identifiers are the channel ids; outer CDHash `830a596c6e2fd6c40639389f370f642d2ca662c2` (Stable) / `5ac31f6c09326112bd2e63f93e10dbf13ce270c6` (Development); sealed resources files 1,471 each. `codesign --verify --deep --strict --verbose=4` exit 0 for both apps ("valid on disk", "satisfies its Designated Requirement"). `ShallHost` is Mach-O thin arm64 (CDHash `bd78473f…` stable / `cadffc81…` dev); Node is Mach-O universal x86_64+arm64 (CDHash `5bcdbde6…`). Entitlements: none emitted. **DMG: unsigned** (`codesign --verify <dmg>` exit 1, "code object is not signed at all"); `hdiutil verify` passes; `hdiutil imageinfo` → `Format: UDZO`.
- **Gatekeeper limit recorded:** `/usr/sbin/spctl --assess --type execute` on each app returns exit 3 / **rejected** — expected for an ad-hoc, non-notarized staging build; not a release and not a pass criterion.

## Bundled Node and throwaway-HOME launcher probe

`Contents/Helpers/node --version` → `v24.15.0`, `process.platform=darwin`, `process.arch=arm64`; `lipo -archs` → `x86_64 arm64`. Only the arm64 slice was executed.

For each built app, `Contents/MacOS/Shall` was invoked with a **throwaway HOME** under the temp base (`<temp-base>/probe-home-<channel>`) and `env -i HOME=… PATH=/usr/bin:/bin:/usr/sbin:/sbin TMPDIR=<temp-base>/tmpbuild LANG=en_US.UTF-8`:

- `--print-config` exit 0 → `<HOME>/Library/Application Support/<profile>/runtime-config` (Stable `shall-control-center`, Development `shall-control-center-dev`; printed path equals expected); config mode `0600`, `cli-profile-config` mode `0600`, profile dir `0700`; `cli-profile-config` also written; stderr empty.
- `--check-config` exit 0 → `configuration ok`, `port=3995` (Stable) / `port=3996` (Development); config `SHALL_ROOT` / `SHALL_NODE_BIN` point inside its own staged app; log path inside its throwaway HOME. No window opened, no runtime started, owner profiles untouched.

## Independent DMG attach check (no launch)

For each DMG: `hdiutil attach -nobrowse -noautoopen -readonly -mountpoint <temp-mount> …` exit 0, root holds `<app>` and `Applications -> /Applications` (exact), mounted plist identity matches the channel, and an independent tree hash of the **mounted app equals the staged app** (files/symlinks/bytes/tree SHA exactly; file list and symlink list both equal). `ShallHost`, launcher, `node` and `package-info.json` `cmp`-identical. `hdiutil detach` exit 0; mount dirs empty afterwards; no temp image remains attached and `hdiutil info` has 0 entries matching the temp base. Stable attach 299 ms / detach 184 ms; Development attach 167 ms / detach 160 ms; `hdiutil imageinfo` → `Format: UDZO`.

## Default package tests + regression (run after the artifact builds)

| Command | Result | Runner duration |
|---|---|---|
| `node --test apps/local-runtime/test/v64-package.test.js` | **6 pass / 0 fail / 0 skipped**, exit 0 (includes Development app+DMG build, start via bundled Node on isolated free port, health, stop; Stable staging build `--no-dmg`) | 39,937.485583 ms (wall 39,976 ms) |
| `node --test apps/local-runtime/test/v64-stable-package-cold.test.js` | **1 pass / 0 fail / 1 skipped**, exit 0 — launcher HOME contract passed; GUI cold-launch skipped by design (`SHALL_V64_COLD_GUI=1` opt-in) | 43.905833 ms (wall 80 ms) |
| `node --test apps/local-runtime/test/v64-channel-isolation.test.js` | **2 pass / 0 fail / 1 skipped**, exit 0 — launcher channel-isolation contract and owner-log leak check passed; two-GUI-app test skipped by design (`SHALL_V64_CHANNEL_ISOLATION=1` opt-in) | 49.255459 ms (wall 83 ms) |
| `node --test apps/local-runtime/test/v63-installer.test.js apps/local-runtime/test/v63-native-host-static.test.js apps/local-runtime/test/v63-runtime-profile.test.js` | **23 pass / 0 fail / 0 skipped**, exit 0 (regression) | 4,916.832208 ms (wall 4,953 ms) |

**Total: 34 tests — 32 pass, 0 fail, 2 skipped (opt-in GUI only); wall 45,092 ms (sum runner duration 44,947.479083 ms).** All four commands exited 0 on the first attempt under the shell ambient env (`TMPDIR=/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/`, `LANG=C.UTF-8`); `testAttempts` is `[]` (no retry needed). The tests use their own temp dirs/HOME and free ports; `v64-package.test.js` starts only a packaged Development runtime in a temp HOME and never connects to 3995 or 3996.

## Owner runtime / 3995–3996 isolation

No build, verify, launcher probe or test connected to port 3995/3996 or wrote either owner profile. Owner listeners were observed read-only with `lsof -nP -iTCP:<port> -sTCP:LISTEN` before the builds (`2026-12-22T06:48:48Z`, immediately before the temp base was created at `06:49:00Z`) and after tests (`2026-12-22T06:51:21Z`): **127.0.0.1:3995 PID 29238 (node)** and **127.0.0.1:3996 PID 29383 (node)**, both unchanged. Stable's default 3995 and Development's 3996 are only baked into plist/launcher metadata in the temp output; the probe's generated configs live under throwaway HOME directories in the temp base. No temp-app process remains running, no temp DMG is mounted, and `/Applications` has no Shall entry.

## Honest limits (not claimed)

- **Ad-hoc staging only.** No Developer ID, no notarization, no Gatekeeper distribution claim; `spctl --assess` rejected both apps (exit 3), as expected. Nothing installed into `/Applications`. DMGs themselves are unsigned.
- **macOS 27.0.1 (26A434) arm64 only.** Bundled Node is universal but only the arm64 slice was executed.
- **No GUI window smoke of these final artifacts.** Build self-check and this report ran `Shall --check-config` only; default `v64-package.test.js` started a separately built packaged Development runtime via the bundled Node CLI (health/stop) and passed, but the two opt-in GUI suites were skipped. Prior GUI evidence for other builds remains in `v64-stable-package-cold-2026-12-21.json` / `v64-channel-isolation-2026-12-21.json`; it is not re-proven here.
- **`vendor/cezar` is an uninitialized empty submodule** (0 bundled files); Cezar cockpit and git-worktree features in the packaged runtime remain unavailable as previously documented.
- **DMG bytes are not claimed bit-reproducible** across runs (hdiutil UUID/timestamps); one build per channel is hashed here.
- **Build used host npm 11.12.1 and Node v24.15.0** (`/usr/local/bin`), `npm ci --omit=dev --ignore-scripts`; no dependency install scripts executed; npm cache/network assumed available.
- **Temp outputs/logs are kept only in the temp base and are not committed**; no app/DMG/manifest binaries are in git. Only the two new files in `Scope` were added.
- **Packaging scripts, host source and host build script unchanged** (hash-identical to final-dmg6 at `cbeda01`). Since `cbeda01` only bundled app runtime content changed: 2 added files, 0 removed, 9 changed per channel, +97,264 bytes; migrations stay 65.
- **Superseded prior report:** `v64-final-dmg6` at `cbeda01` is retained as history; this report reflects the current `0933435` main.

## Reproduce / resume

1. From `.worktrees/worker-156-final-dmg7` at `0933435` (branch `swarm/v64-final-dmg7`), run the two build commands and the two `--verify` commands above (fresh temp output dirs).
2. Run the four test commands above under the shell default TMPDIR; totals 32 pass / 2 skip / 0 fail.
3. Inspect `reports/evidence/v64-final-dmg7-2026-12-22.json` (`artifacts.stable` / `artifacts.development`, `shared`, `tests`, `testAttempts`, `limits`, `ownerRuntimeIsolation`, `priorReportComparison`).
4. Outstanding (not in this scope): GUI launch smoke of these exact final temp artifacts; Developer ID signing/notarization; x86_64 execution; committing/publishing DMGs (binaries deliberately not committed). Lead should inspect and merge this branch; do not merge/push from the worker.
