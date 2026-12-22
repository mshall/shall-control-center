# V6.4 Final DMG 9 — latest-main Stable + Development full package verification at main `719391e`

**Status:** VERIFIED_TEST (staging, ad-hoc only) · **Date:** 2026-12-22 GST (2026-12-22 08:12–08:18 UTC) · **Branch:** `swarm/v64-final-dmg9` · **Base/commit:** `719391e50f6321a8dbd4a3d09ebe17ec90545743`
**Scope:** new `reports/evidence/v64-final-dmg9-2026-12-22.json` and this handoff only. `scripts/package-macos-dmg.sh`, `scripts/v64-package-helpers.mjs`, Swift, `app.js`, `v3-client`, tests, installed apps and owner runtime were **not** edited. Worktree was clean at `719391e` before the builds; only the two scope files were added after verification. Nothing was merged, pushed or installed.

## Result

Both channels were packaged from the same clean commit `719391e` in fresh temp output directories with `env -i` minimal environment: a full `.app` + UDZO DMG + `package-manifest.json` each. Both manifests re-verified explicitly with `--verify` exit 0 (JSON `"ok":true`). Independent walks of the staged apps matched the manifests exactly (files, symlinks, bytes, hashes), and both DMGs mounted read-only with app trees byte-identical to the staged apps (`hdiutil verify` VALID, attach/detach exit 0). Default package + regression suites: **34 tests — 32 pass, 0 fail, 2 skipped (opt-in GUI only)**, all on the first attempt. No packaging defect reproduced; packaging scripts, host source, host build script, launcher and bundled Node are hash-identical to final-dmg8 at `95b2654`.

This report **supersedes** `reports/evidence/v64-final-dmg8-2026-12-22.json` and `docs/implementation/workstreams/v64-final-dmg8.md` (base `95b2654`). Against final-dmg8 app builds the manifest path set has **0 added files, 0 removed files, 6 changed files per channel**, and **+21,523 bytes per channel**. Changed files (same both channels): `Contents/Resources/PACKAGE-NOTICE.md`, `Contents/Resources/package-info.json`, `Contents/Resources/runtime/apps/local-runtime/src/app.js`, `Contents/Resources/runtime/apps/local-runtime/src/repairExecutor.js`, `Contents/_CodeSignature/CodeDirectory`, `Contents/_CodeSignature/CodeResources`. These match the source moved between `95b2654` and `719391e` (app.js/repairExecutor.js, the w164 isolation-last and w165 security-matrix/concurrency test files, docs; 21 files changed, +9,701/−80). Migration count stays **65** (`0065_v64_ownership_columns.sql` last); the symlink set is unchanged (30, same digest); `ShallHost`, launcher and bundled Node hashes are unchanged. All app/DMG/manifest/tree hashes and outer CDHashes are new per channel because the bundled runtime content and stamping changed.

> **Development DMG size note:** the Development DMG is **106,599,830** bytes vs **107,701,445** in final-dmg8 (−1,101,615) although its staged app grew 21,523 bytes. `hdiutil imageinfo` shows compressed-in-use 94,804,935 → 94,814,441 (+9,506) and lower `CUDIFEncoding-bytes-wasted` (12,871,219 → 11,759,804, −1,111,415); total bytes 319,531,520 → 319,549,440. Stable DMG is 106,671,053 bytes vs 106,652,769 (+18,284), compressed-in-use 94,802,052 → 94,799,804, wasted 11,825,487 → 11,845,778. `hdiutil verify` passes and both mounted app trees equal their staged apps exactly (no added payload). Recorded as hdiutil chunking/compression variance (DMG bytes are not claimed bit-reproducible), not as a packaging defect.

**Evidence:** `reports/evidence/v64-final-dmg9-2026-12-22.json` — **54,539 bytes**, SHA-256 `c0327faeb54f13be9ec86b15bcc46079007bc064342dfd7c9ef499f9676a3046`, `verdict: "pass"`, `generatedAt: 2026-12-22T08:18:10.854Z`.
**Temp base kept (not committed, may disappear):** `/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v64-final-dmg9-2026-12-22.FVXfML/` (`stable/`, `development/`, `logs/`, `attach-stable/`, `attach-development/`, `probe-home-stable/`, `probe-home-development/`, `tmpbuild/`, `independent-verify.mjs`, `attach-check.mjs`, `facts-capture.sh`, `make-evidence9.mjs`).

## Commands (build-time, minimal env)

```bash
env -i HOME=/Users/shall PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin \
  TMPDIR=/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v64-final-dmg9-2026-12-22.FVXfML/tmpbuild LANG=en_US.UTF-8 \
  /bin/bash scripts/package-macos-dmg.sh --channel stable --output /var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v64-final-dmg9-2026-12-22.FVXfML/stable

env -i HOME=/Users/shall PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin \
  TMPDIR=/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v64-final-dmg9-2026-12-22.FVXfML/tmpbuild LANG=en_US.UTF-8 \
  /bin/bash scripts/package-macos-dmg.sh --channel development --output /var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v64-final-dmg9-2026-12-22.FVXfML/development

env -i HOME=/Users/shall PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin \
  TMPDIR=/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v64-final-dmg9-2026-12-22.FVXfML/tmpbuild LANG=en_US.UTF-8 \
  /bin/bash scripts/package-macos-dmg.sh --verify /var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v64-final-dmg9-2026-12-22.FVXfML/<channel>/package-manifest.json
```

`env -i` was used (no ambient `PORT`/`SHALL_*`/other variables). `HOME` was kept only for npm cache/git tooling; the packager's launcher self-check uses a throwaway probe HOME inside its own work dir. No app window was launched and nothing connected to 3995/3996 or wrote either owner profile. Builds ran from the assigned worktree at `719391e`; `git status` was empty before the builds (only tracked revision `719391e`) and showed only the two new scope files after them.

## Artifacts (one build per channel, from `719391e`)

| | Stable | Development |
|---|---|---|
| App | `Shall Control Center.app` | `Shall Control Center Dev.app` |
| Bundle ID | `com.shall.controlcenter.personal` | `com.shall.controlcenter.dev` |
| Channel / profile | `stable` / `shall-control-center` | `development` / `shall-control-center-dev` |
| Default port (plist/launcher) | **3995** | **3996** |
| Version / build | `3.1.0` / `301` | `3.1.0` / `301` |
| App files / symlinks | **1,447 / 30** | **1,447 / 30** |
| App total bytes | **269,314,335** | **269,314,375** |
| App tree SHA-256 | `68494d354c2dba5211342e542b70bda7f05540cb5af09a21d12e2eba4db1db7f` | `84bf861129fb48d15d0157177a7889ba2d78c7548402fd14240c8674158bd60f` |
| Symlinks SHA-256 (both) | `2014bf518c857db335c0797b4a351359ab0507a234c980b527ff034f1d839547` | same |
| DMG file | `Shall-Control-Center-3.1.0.dmg` | `Shall-Control-Center-Dev-3.1.0.dmg` |
| DMG size / SHA-256 | **106,671,053** / `8db655134e81b6345f703b80ee1a7005fa766ac998a04ba1ab9917f3f017c2ef` | **106,599,830** / `597186c58be91c1a0c789ebddff36559b0d703021bab9f2628d09313b9d484f8` |
| Manifest size / SHA-256 | **322,155** / `951a7c5ee5c7ebb25eb727756dfc90531f2447f7ea07494d874459715ce432ad` | **322,166** / `b55982e428ce6871f56256b95cf0f4208908399e6b755e7d0a2a62dce40fef41` |
| Manifest `generatedAt` | `2026-12-22T08:13:27.073Z` | `2026-12-22T08:13:56.043Z` |
| Build exit / time, manifest `--verify` | 0 / 29,871 ms; exit 0, 670 ms | 0 / 25,069 ms; exit 0, 501 ms |
| Bundled Node | **v24.15.0**, `darwin arm64` executed; binary universal **x86_64 + arm64** | same |
| Node SHA-256 | `ee9769a4925b98eeedb8b971d6d20a366ef4dc4a6b650c1cc4251a8ed1098ce8` | same |
| `ShallHost` SHA-256 | `808b03d1dc1fe9eb69589d8d4de778c4313141ca597859e6ea2398599e16979f` | `103da895499ed6a8c1436f79994ad4e065f6501ea5d2ff88fd67225e870d0e7c` |
| Launcher `Shall` SHA-256 | `5f17817be73abb8993ff08b3d479e280ffc605c224ee7d431eb336e93631a8df` | `5e75aff089d124c15e489fa6dc930cc0143dbac3d7355fadbf9db6bca5285cac` |
| Outer app CDHash | `e2e1a78f3942dea04eec6c80d9e6fa06c1e3cc03` | `b16848ba9bc3871087289255314662344899ec5c` |
| `packageInfoSha256` (manifest input) | `2376a5d3f42d461006187b61e06493c08b254e1f23cac99d80c7e7381c8ed544` | `12f1b47c67ff2b44e0bcff4a977d53670e7e5c167047ecd41c94af741a989f03` |

`app tree SHA-256` = SHA-256 over the independent walk's file lines `<fileSha256>  <path relative to .app root>\n` in walk order (same walker/order as the manifest and the prior final-dmg reports); `symlinks SHA-256` = same for lines `<linkPath> -> <target>\n`. An independent walk of each staged app produced exactly the same file/symlink lists as the manifest, and the manifest-derived digest equals the disk digest.

Both channels' embedded `package-info.json` records `sourceCommit: 719391e50f6321a8dbd4a3d09ebe17ec90545743`, `sourceBranch: swarm/v64-final-dmg9`, `sourceTrackedDirty: false`, `staging: true`, `signing: "ad-hoc"`, `notarized: false`, `developerId: false`. Input hashes in both manifests: host Swift source `c5aede11…4316`, host build script `fe601927…3108`, package script `2cd30aaf…b7756`, helpers `0b25866c…8d69d`, package-lock `1eeb40ac…2eaa8` — all unchanged since final-dmg8 at `95b2654`; `packageInfoSha256` differs per channel (see table). Sizes vs final-dmg8: DMG Stable 106,652,769 → 106,671,053; Development 107,701,445 → 106,599,830 (see size note above). App totals vs final-dmg8: Stable 269,292,812 → 269,314,335 (+21,523); Development 269,292,852 → 269,314,375 (+21,523).

### Manifest verification block (both channels)

`plistLint: true`, `codesignVerified: true`, `noPersonalData: true`, `structureMissing: []`, `dmgHdiutilVerify: true`, `dmgAttachCheck: true`; `bundleId` = channel id. All boolean verification flags true (`structure.verificationFlagsAllTrue: true`). Explicit `--verify` runs after the builds returned exit 0 with JSON `{"ok":true,"appFiles":1447,"symlinks":30,"totalBytes":…,"plistLint":true,"codesignVerified":true,"dmg":{…}}` matching the manifest + DMG hashes above. The packaging script also re-hashes its own finished output via the same verify code path at the end of each build.

## Structure, plist, signing

- **Structure:** all 20 required entries present (the helper's `verifyAppStructure` list has 20 entries; `requiredEntriesAllPresentOnDisk: true`), `structureMissing: []`; **65 SQL migrations (equals repo count 65)**, 28 `@shall/*` workspace symlinks pointing inside the bundle, bundled `hono` / `@hono/node-server` package files plus the `@shall/shall-store` workspace symlink, Arabic font, brand assets, game reference dist. No workspace `test(s)` paths, no `runtime-config` / `cli-profile-config` / `.env` / `.sqlite` / `.db` / `.pem` / `.key` / `.git` inside either bundle. Independent payload scan: **0** forbidden-path matches, **0** traversal entries, **0** home/source-path content hits (also `grep -a -r -l` over every staged file incl. the ~241 MB node binary: 0 files per channel), **0** dangling/escaping symlinks, no DB/env/runtime-config files. `noPersonalData: true`, `hasPrebakedRuntimeConfig: false`. `vendor/cezar` has 0 bundled files (uninitialized submodule). Note: this report's `structure.hasBundledHono` is `true` (hono and @hono/node-server are file entries; @shall/shall-store is a workspace symlink); the prior report's `false` was a check artifact that required the symlink target to be a file entry, not missing content.
- **Plist (both, 21 keys each; `plutil -lint` OK):** `CFBundleExecutable=Shall`, `CFBundlePackageType=APPL`, `CFBundleShortVersionString=3.1.0`, `CFBundleVersion=301`, `LSMinimumSystemVersion=13.0`, `NSHighResolutionCapable=true`, `LSUIElement=false`, `NSPrincipalClass=NSApplication`, `NSAppTransportSecurity` allows local networking and insecure HTTP for `127.0.0.1`/`localhost`. Channel keys differ:
  - Stable: `CFBundleIdentifier=com.shall.controlcenter.personal`, `CFBundleName`/`CFBundleDisplayName=Shall Control Center`, `ShallChannel=stable`, `ShallProfileName=shall-control-center`, `ShallDefaultPort=3995`, `ShallBundledNodeVersion=v24.15.0`.
  - Development: `com.shall.controlcenter.dev`, `Shall Control Center Dev`, `development`, `shall-control-center-dev`, `3996`, `v24.15.0`.
- **Signing:** outer app, nested `ShallHost` and nested `Helpers/node` are all **ad-hoc** — `CodeDirectory flags=0x2(adhoc)`, `Signature=adhoc`, `TeamIdentifier=not set`. Outer identifiers are the channel ids; outer CDHash `e2e1a78f3942dea04eec6c80d9e6fa06c1e3cc03` (Stable) / `b16848ba9bc3871087289255314662344899ec5c` (Development); sealed resources files 1,471 each. `codesign --verify --deep --strict --verbose=4` exit 0 for both apps ("valid on disk", "satisfies its Designated Requirement"). `ShallHost` is Mach-O thin arm64 (CDHash `bd78473f…` stable / `cadffc81…` dev); Node is Mach-O universal x86_64+arm64 (CDHash `5bcdbde6…`). Entitlements: none emitted. **DMG: unsigned** (`codesign --verify <dmg>` exit 1, "code object is not signed at all"); `hdiutil verify` passes; `hdiutil imageinfo` → `Format: UDZO`.
- **Gatekeeper limit recorded:** `/usr/sbin/spctl --assess --type execute` on each app returns exit 3 / **rejected** — expected for an ad-hoc, non-notarized staging build; not a release and not a pass criterion.

## Bundled Node and throwaway-HOME launcher probe

`Contents/Helpers/node --version` → `v24.15.0`, `process.platform=darwin`, `process.arch=arm64`; `lipo -archs` → `x86_64 arm64`. Only the arm64 slice was executed.

For each built app, `Contents/MacOS/Shall` was invoked with a **throwaway HOME** under the temp base (`<temp-base>/probe-home-<channel>`) and `env -i HOME=… PATH=/usr/bin:/bin:/usr/sbin:/sbin TMPDIR=<temp-base>/tmpbuild LANG=en_US.UTF-8`:

- `--print-config` exit 0 → `<HOME>/Library/Application Support/<profile>/runtime-config` (Stable `shall-control-center`, Development `shall-control-center-dev`; printed path equals expected); config mode `0600`, `cli-profile-config` mode `0600`, profile dir `0700`; `cli-profile-config` also written; stderr empty.
- `--check-config` exit 0 → `configuration ok`, `port=3995` (Stable) / `port=3996` (Development); config `SHALL_ROOT` / `SHALL_NODE_BIN` point inside its own staged app; log path inside its throwaway HOME. No window opened, no runtime started, owner profiles untouched.

## Independent DMG attach check (no launch)

For each DMG: `hdiutil attach -nobrowse -noautoopen -readonly -mountpoint <temp-mount> …` exit 0, root holds `<app>` and `Applications -> /Applications` (exact), mounted plist identity matches the channel, and an independent tree hash of the **mounted app equals the staged app** (files/symlinks/bytes/tree SHA exactly; file list and symlink list both equal). `ShallHost`, launcher, `node` and `package-info.json` `cmp`-identical. `hdiutil detach` exit 0; mount dirs empty afterwards; no temp image remains attached and `hdiutil info` has 0 entries matching the temp base. Stable attach 388 ms / detach 175 ms; Development attach 203 ms / detach 210 ms; `hdiutil imageinfo` → `Format: UDZO`. Mounted tree SHA-256 equals the staged values above (Stable `68494d35…1db7f`, Development `84bf8611…d60f`).

## Default package tests + regression (run after the artifact builds)

| Command | Result | Runner duration |
|---|---|---|
| `node --test apps/local-runtime/test/v64-package.test.js` | **6 pass / 0 fail / 0 skipped**, exit 0 (includes Development app+DMG build, start via bundled Node on isolated free port, health, stop; Stable staging build `--no-dmg`) | 52,004.904792 ms (wall 52,042 ms) |
| `node --test apps/local-runtime/test/v64-stable-package-cold.test.js` | **2 tests — 1 pass / 0 fail / 1 skipped**, exit 0 — launcher HOME contract passed; GUI cold-launch skipped by design (`SHALL_V64_COLD_GUI=1` opt-in) | 42.955458 ms (wall 77 ms) |
| `node --test apps/local-runtime/test/v64-channel-isolation.test.js` | **3 tests — 2 pass / 0 fail / 1 skipped**, exit 0 — launcher channel-isolation contract and owner-log leak check passed; two-GUI-app test skipped by design (`SHALL_V64_CHANNEL_ISOLATION=1` opt-in) | 50.003916 ms (wall 84 ms) |
| `node --test apps/local-runtime/test/v63-installer.test.js apps/local-runtime/test/v63-native-host-static.test.js apps/local-runtime/test/v63-runtime-profile.test.js` | **23 pass / 0 fail / 0 skipped**, exit 0 (regression) | 5,002.472708 ms (wall 5,038 ms) |

**Total: 34 tests — 32 pass, 0 fail, 2 skipped (opt-in GUI only); wall 57,241 ms (sum runner duration 57,100.336874 ms).** All four commands exited 0 on the first attempt under the shell ambient env (`TMPDIR=/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/`, `LANG=C.UTF-8`); `testAttempts` is `[]` (no retry needed). The tests use their own temp dirs/HOME and free ports; `v64-package.test.js` starts only a packaged Development runtime in a temp HOME and never connects to 3995 or 3996.

**Additional changed-scope tests at `719391e` (not counted in the 34-test default set):** `node --test --test-concurrency=1 apps/local-runtime/test/v64-isolation-last.test.js` 8/8 pass (wall 3,171 ms); `node --test --test-concurrency=1 apps/local-runtime/test/v64-security-matrix.test.js` 11/11 pass (wall 1,905 ms); `node --test apps/local-runtime/test/v65-concurrency-fixes.test.js` 3/3 pass (wall 1,256 ms); `node --test apps/local-runtime/test/v65-concurrency-stress.test.js` 16/16 pass (wall 4,859 ms); isolation families (`v64-isolation-remain` + `v64-isolation-families` + `v64-owner-columns` + `v64-simname-isolation`, `--test-concurrency=1`) 33 tests — 32 pass / 0 fail / 1 skipped (pre-existing opt-in live test; wall 5,554 ms); repair/backup recovery (`v64-repair-api` + `v64-repair-planner` + `v64-backup-recovery`) 43/43 pass (wall 1,428 ms). **Total: 114 tests — 113 pass, 0 fail, 1 skipped**; all exit 0 on the first attempt; wall 18,173 ms; runner sum 17,913.744667 ms (`additionalChangedScopeTotals` in the evidence).

## Owner runtime / 3995–3996 isolation

No build, verify, launcher probe or test connected to port 3995/3996 or wrote either owner profile. Owner listeners were observed read-only with `lsof -nP -iTCP:<port> -sTCP:LISTEN` before the builds (`2026-12-22T08:12:56Z`, after creating the temp base) and after tests (`2026-12-22T08:16:15Z`): **127.0.0.1:3995 PID 34153 (node)** and **127.0.0.1:3996 PID 34259 (node)**, both unchanged. Stable's default 3995 and Development's 3996 are only baked into plist/launcher metadata in the temp output; the probe's generated configs live under throwaway HOME directories in the temp base. No temp-app process remains running, no temp DMG is mounted (post-checks at 08:17:20Z: 0 hdiutil entries matching the temp base, 0 temp app processes, attach dirs empty), and `/Applications` has no Shall entry.

## Honest limits (not claimed)

- **Ad-hoc staging only.** No Developer ID, no notarization, no Gatekeeper distribution claim; `spctl --assess` rejected both apps (exit 3), as expected. Nothing installed into `/Applications`. DMGs themselves are unsigned.
- **macOS 27.0.1 (26A434) arm64 only.** Bundled Node is universal but only the arm64 slice was executed.
- **No GUI window smoke of these final artifacts.** Build self-check and this report ran `Shall --check-config` only; default `v64-package.test.js` started a separately built packaged Development runtime via the bundled Node CLI (health/stop) and passed, but the two opt-in GUI suites were skipped. Prior GUI evidence for other builds remains in `v64-stable-package-cold-2026-12-21.json` / `v64-channel-isolation-2026-12-21.json`; it is not re-proven here.
- **`vendor/cezar` is an uninitialized empty submodule** (0 bundled files); Cezar cockpit and git-worktree features in the packaged runtime remain unavailable as previously documented.
- **DMG bytes are not claimed bit-reproducible** across runs (hdiutil UUID/timestamps); one build per channel is hashed here. DMG deltas vs final-dmg8: Stable +18,284 bytes, Development −1,101,615 bytes; `hdiutil imageinfo` shows changed compressed-in-use/wasted bytes (Development wasted 12,871,219 → 11,759,804) while `hdiutil verify` passes and each mounted app tree equals its staged app exactly — chunking/compression variance, not added payload.
- **DMG is not code-signed** (`codesign --verify` reports "code object is not signed at all"); only the app bundle and its nested binaries are ad-hoc signed. `hdiutil verify` and read-only attach checks passed.
- **Build used host npm 11.12.1 and Node v24.15.0** (`/usr/local/bin`), `npm ci --omit=dev --ignore-scripts`; no dependency install scripts executed; npm cache/network assumed available.
- **Temp outputs/logs are kept only in the temp base and are not committed**; no app/DMG/manifest binaries are in git. Only the two new files in `Scope` were added.
- **Packaging scripts, host source and host build script unchanged** (hash-identical to final-dmg8 at `95b2654`). Since `95b2654` only bundled app runtime content and its signature/manifest stamping changed: 0 added files, 0 removed, 6 changed per channel, +21,523 bytes; migrations stay 65.
- **Superseded prior report:** `v64-final-dmg8` at `95b2654` is retained as history; this report reflects current `719391e` main.
- **Default package suites** ran on the first attempt with the shell default TMPDIR: 34 tests, 32 pass, 0 fail, 2 skipped (opt-in GUI only); no `testAttempts` retry was needed.

## Reproduce / resume

1. From `.worktrees/worker-167-final-dmg9` at `719391e` (branch `swarm/v64-final-dmg9`), run the two build commands and the two `--verify` commands above (fresh temp output dirs).
2. Run the four test commands above under the shell default TMPDIR; totals 32 pass / 2 skip / 0 fail. Optionally run the six changed-scope suites above; totals 113 pass / 1 skip / 0 fail (114 tests).
3. Inspect `reports/evidence/v64-final-dmg9-2026-12-22.json` (`artifacts.stable` / `artifacts.development`, `shared`, `tests`, `additionalChangedScopeTests`, `testAttempts`, `limits`, `ownerRuntimeIsolation`, `priorReportComparison`).
4. Outstanding (not in this scope): GUI launch smoke of these exact final temp artifacts; Developer ID signing/notarization; x86_64 execution; committing/publishing DMGs (binaries deliberately not committed). Lead should inspect and merge this branch; do not merge/push from the worker.
