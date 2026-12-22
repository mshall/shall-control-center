# V6.4 Final DMG 13 — latest-main Stable + Development full package verification at main `35dc24f`

**Status:** VERIFIED_TEST (staging, ad-hoc only) · **Date:** 2026-12-22 GST (2026-12-22 10:31–10:36 UTC) · **Branch:** `swarm/v64-final-dmg13` · **Base/commit:** `35dc24f01eac0f0890257155016d6270c455a051`
**Timeline:** tree `tree-4f4d64d567ae884a` · task `v64-final-dmg13`.
**Scope:** new `reports/evidence/v64-final-dmg13-2026-12-22.json` and this handoff only. `scripts/package-macos-dmg.sh`, `scripts/v64-package-helpers.mjs`, Swift, `app.js`, `memory.js`, `templates.js`, `v3-client`, tests, installed apps and owner runtime were **not** edited by this worker. The worktree was clean at `35dc24f` before the builds; only the two scope files were added after verification. Nothing was merged, pushed or installed.

## Result

Both channels were packaged from the same clean commit `35dc24f` in fresh temp output directories with an `env -i` minimal environment: a full `.app` + UDZO DMG + `package-manifest.json` each. Both manifests re-verified explicitly with `--verify` exit 0 (JSON `"ok":true`). Independent walks of the staged apps matched the manifests exactly (files, symlinks, bytes, hashes), and both DMGs mounted read-only with app trees byte-identical to the staged apps (`hdiutil verify` VALID, attach/detach exit 0). Default package + regression suites: **34 tests — 32 pass, 0 fail, 2 skipped (opt-in GUI only)**, all on the first attempt. Additional changed-scope default suites for the w185 memory-scoping delta: **48 tests — 48 pass, 0 fail, 0 skipped**, all on the first attempt. No packaging defect reproduced.

This report **supersedes** `reports/evidence/v64-final-dmg12-2026-12-22.json` and `docs/implementation/workstreams/v64-final-dmg12.md` (base `f56c0042a60526b58afbf241e58494a1e4b61d5e`). Against final-dmg12 app builds the manifest path set has **0 added files, 0 removed files, 6 changed files per channel**, and **+9,886 bytes per channel** (app files 1,450 → 1,450). Changed files (same both channels): `Contents/Resources/PACKAGE-NOTICE.md`, `Contents/Resources/package-info.json`, `Contents/Resources/runtime/apps/local-runtime/src/app.js`, `Contents/Resources/runtime/packages/shall-product/src/memory.js`, `Contents/_CodeSignature/CodeDirectory`, `Contents/_CodeSignature/CodeResources`. These match the source moved between `f56c004` and `35dc24f`: w185 project-scoped personal-memory read/write/export routes (`app.js`, `memory.js`), plus the regenerated notice/info/seal. Migration count remains **66** (unchanged) with head **`0066_v64_template_ownership.sql`**; the symlink set is unchanged (30, same digest); `ShallHost`, launcher and bundled Node hashes are unchanged. All app/DMG/manifest/tree hashes and outer CDHashes are new per channel because the bundled runtime content and stamping changed.

> **DMG size note:** the Stable DMG is **106,462,612** bytes vs **102,382,528** in final-dmg12 (+4,080,084), and Development is **107,461,318** bytes vs **106,702,999** (+758,319), while both staged apps grew 9,886 bytes each. `hdiutil imageinfo` shows compressed-in-use Stable 94,838,342 → 94,833,155, wasted 7,518,776 → 11,604,407; Development compressed-in-use 94,832,260 → 94,831,764, wasted 11,844,509 → 12,604,263; total bytes 319,626,240 → 319,639,552. `hdiutil verify` passes and both mounted app trees equal their staged apps exactly (no added payload). Recorded as hdiutil chunking/compression variance (DMG bytes are not claimed bit-reproducible), not as a packaging defect.

**Evidence:** `reports/evidence/v64-final-dmg13-2026-12-22.json` — **55,181 bytes**, SHA-256 `c7926c306b64a71b223c9af3ef1254dac9c63270d8fe2cb67b9758a9fe795b26`, `verdict: "pass"`, `generatedAt: 2026-12-22T10:36:00.640Z`.
**Temp base kept (not committed, may disappear):** `/private/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v64-final-dmg13-2026-12-22.N7xgUM/` (realpath; `stable/`, `development/`, `logs/`, `attach-stable/`, `attach-development/`, `probe-home-stable/`, `probe-home-development/`, `tmpbuild/`, `independent-verify.mjs`, `attach-check.mjs`, `facts-capture.sh`, `run-timed.sh`, `make-evidence13.mjs`).

## Commands (build-time, minimal env)

```bash
env -i HOME=/Users/shall PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin \
  TMPDIR=/private/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v64-final-dmg13-2026-12-22.N7xgUM/tmpbuild LANG=en_US.UTF-8 \
  /bin/bash scripts/package-macos-dmg.sh --channel stable --output /private/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v64-final-dmg13-2026-12-22.N7xgUM/stable

env -i HOME=/Users/shall PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin \
  TMPDIR=/private/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v64-final-dmg13-2026-12-22.N7xgUM/tmpbuild LANG=en_US.UTF-8 \
  /bin/bash scripts/package-macos-dmg.sh --channel development --output /private/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v64-final-dmg13-2026-12-22.N7xgUM/development

env -i HOME=/Users/shall PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin \
  TMPDIR=/private/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v64-final-dmg13-2026-12-22.N7xgUM/tmpbuild LANG=en_US.UTF-8 \
  /bin/bash scripts/package-macos-dmg.sh --verify /private/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v64-final-dmg13-2026-12-22.N7xgUM/<channel>/package-manifest.json
```

`env -i` was used (no ambient `PORT`/`SHALL_*`/other variables). `HOME` was kept only for npm cache/git tooling; the packager's launcher self-check uses a throwaway probe HOME inside its own work dir. No app window was launched and nothing connected to 3995/3996 or wrote either owner profile. Builds ran from the assigned worktree at `35dc24f`; `git status` was empty before the builds (only the tracked revision `35dc24f`) and showed only the two new scope files after them.

## Artifacts (one build per channel, from `35dc24f`)

| | Stable | Development |
|---|---|---|
| App | `Shall Control Center.app` | `Shall Control Center Dev.app` |
| Bundle ID | `com.shall.controlcenter.personal` | `com.shall.controlcenter.dev` |
| Channel / profile | `stable` / `shall-control-center` | `development` / `shall-control-center-dev` |
| Default port (plist/launcher) | **3995** | **3996** |
| Version / build | `3.1.0` / `301` | `3.1.0` / `301` |
| App files / symlinks | **1,450 / 30** | **1,450 / 30** |
| App total bytes | **269,383,809** | **269,383,849** |
| App tree SHA-256 | `e1c5102a5b887681b30cd8b616571a0208e697bb5a2349cd8e2bedba50124bda` | `26642be50af847666ab97103be72e45260fabbdd97bc620997f787d5ead9aad9` |
| Symlinks SHA-256 (both) | `2014bf518c857db335c0797b4a351359ab0507a234c980b527ff034f1d839547` | same |
| DMG file | `Shall-Control-Center-3.1.0.dmg` | `Shall-Control-Center-Dev-3.1.0.dmg` |
| DMG size / SHA-256 | **106,462,612** / `a6c443bf3b8bea4069d6cd363214a2267d2451a06672b791c600607a5b24de40` | **107,461,318** / `4830f6840101f30f9d5f3dbb59b38c5030f2c40ee68a48bd400b6b9cbd2ef5dc` |
| Manifest size / SHA-256 | **322,818** / `852aa51a513ae12e5aa831f2433a4c83cf831767aa0ee5166a383d9a0bc49bc9` | **322,829** / `5549a4c727674bc00d2c139195965a387760c7f556699d33626b730eeee84885` |
| Manifest `generatedAt` | `2026-12-22T10:32:32.079Z` | `2026-12-22T10:33:08.101Z` |
| Build exit / time, manifest `--verify` | 0 / 52,744 ms; exit 0, 1,950 ms | 0 / 34,323 ms; exit 0, 687 ms |
| Bundled Node | **v24.15.0**, `darwin arm64` executed; binary universal **x86_64 + arm64** | same |
| Node SHA-256 | `ee9769a4925b98eeedb8b971d6d20a366ef4dc4a6b650c1cc4251a8ed1098ce8` | same |
| `ShallHost` SHA-256 | `808b03d1dc1fe9eb69589d8d4de778c4313141ca597859e6ea2398599e16979f` | `103da895499ed6a8c1436f79994ad4e065f6501ea5d2ff88fd67225e870d0e7c` |
| Launcher `Shall` SHA-256 | `5f17817be73abb8993ff08b3d479e280ffc605c224ee7d431eb336e93631a8df` | `5e75aff089d124c15e489fa6dc930cc0143dbac3d7355fadbf9db6bca5285cac` |
| Outer app CDHash | `b3a4c148ecb5f375e67b90425d9c0987d430482c` | `4bc92a17608bb9a7e123b4d844d029d31328e9f9` |
| `packageInfoSha256` (manifest input) | `bbd956a9cae787430bb962df22c15992a075ef3a52295ecb9cdc790338556371` | `45845876818b2db861ca989c65c47cb089ebe816a7b54ba30ef44cf5a66d4fbd` |

`app tree SHA-256` = SHA-256 over the independent walk's file lines `<fileSha256>  <path relative to .app root>\n` in walk order (same walker/order as the manifest and the prior final-dmg reports); `symlinks SHA-256` = same for lines `<linkPath> -> <target>\n`. An independent walk of each staged app produced exactly the same file/symlink lists as the manifest, and the manifest-derived digest equals the disk digest.

Both channels' embedded `package-info.json` records `sourceCommit: 35dc24f01eac0f0890257155016d6270c455a051`, `sourceBranch: swarm/v64-final-dmg13`, `sourceTrackedDirty: false`, `staging: true`, `signing: "ad-hoc"`, `notarized: false`, `developerId: false`. Input hashes in both manifests: host Swift source `c5aede11…cb4316`, host build script `fe601927…03108`, package script `2cd30aaf…b7756`, helpers `0b25866c…8d69d`, package-lock `1eeb40ac…2eaa8` — all unchanged since final-dmg12 at `f56c004`; `packageInfoSha256` differs per channel (see table). Delta vs final-dmg12: 0 added, 0 removed, 6 changed per channel (+9,886 total bytes per channel; app files 1,450 → 1,450); migrations 66 → 66 with head `0066_v64_template_ownership.sql`. DMG deltas: Stable +4,080,084 bytes, Development +758,319 bytes (see size note above).

### Manifest verification block (both channels)

`plistLint: true`, `codesignVerified: true`, `noPersonalData: true`, `structureMissing: []`, `dmgHdiutilVerify: true`, `dmgAttachCheck: true`; `bundleId` = channel id. All boolean verification flags true (`structure.verificationFlagsAllTrue: true`). Explicit `--verify` runs after the builds returned exit 0 with JSON `{"ok":true,"appFiles":1450,"symlinks":30,"totalBytes":269383809|269383849,"plistLint":true,"codesignVerified":true,"dmg":{…}}` matching the manifest + DMG hashes above. The packaging script also re-hashes its own finished output via the same verify code path at the end of each build.

## Structure, plist, signing

- **Structure:** all 20 required entries present (the helper's `verifyAppStructure` list has 20 entries; `requiredEntriesAllPresentOnDisk: true`), `structureMissing: []`; **66 SQL migrations (equals repo count 66; bundled migration filename list equals repo list)**, head **`0066_v64_template_ownership.sql`**; 28 `@shall/*` workspace symlinks pointing inside the bundle, bundled `hono` / `@hono/node-server` package files plus the `@shall/shall-store` workspace symlink, Arabic font, brand assets, game reference dist. No workspace `test(s)` paths, no `runtime-config` / `cli-profile-config` / `.env` / `.sqlite` / `.db` / `.pem` / `.key` / `.git` inside either bundle. Independent payload scan: **0** forbidden-path matches, **0** traversal entries, **0** home/source-path content hits (also `grep -a -r -l` over every staged file incl. the ~241 MB node binary: 0 files per channel), **0** dangling/escaping symlinks, no DB/env/runtime-config files. `noPersonalData: true`, `hasPrebakedRuntimeConfig: false`. `vendor/cezar` has 0 bundled files (uninitialized submodule). Note: `structure.hasBundledHono` is `true` (hono and @hono/node-server are file entries; @shall/shall-store is a workspace symlink). New in this delta: the w185 memory-scope source change is present in both bundles (`Contents/Resources/runtime/apps/local-runtime/src/app.js`, `Contents/Resources/runtime/packages/shall-product/src/memory.js`); no files were added or removed.
- **Plist (both, 21 keys each; `plutil -lint` OK):** `CFBundleExecutable=Shall`, `CFBundlePackageType=APPL`, `CFBundleShortVersionString=3.1.0`, `CFBundleVersion=301`, `LSMinimumSystemVersion=13.0`, `NSHighResolutionCapable=true`, `LSUIElement=false`, `NSPrincipalClass=NSApplication`, `NSAppTransportSecurity` allows local networking and insecure HTTP for `127.0.0.1`/`localhost`. Channel keys differ:
  - Stable: `CFBundleIdentifier=com.shall.controlcenter.personal`, `CFBundleName`/`CFBundleDisplayName=Shall Control Center`, `ShallChannel=stable`, `ShallProfileName=shall-control-center`, `ShallDefaultPort=3995`, `ShallBundledNodeVersion=v24.15.0`.
  - Development: `com.shall.controlcenter.dev`, `Shall Control Center Dev`, `development`, `shall-control-center-dev`, `3996`, `v24.15.0`.
- **Signing:** outer app, nested `ShallHost` and nested `Helpers/node` are all **ad-hoc** — `CodeDirectory flags=0x2(adhoc)`, `Signature=adhoc`, `TeamIdentifier=not set`. Outer identifiers are the channel ids; outer CDHash `b3a4c148ecb5f375e67b90425d9c0987d430482c` (Stable) / `4bc92a17608bb9a7e123b4d844d029d31328e9f9` (Development); sealed resources files 1,474 each; `Info.plist entries=21`. `codesign --verify --deep --strict --verbose=4` exit 0 for both apps ("valid on disk", "satisfies its Designated Requirement"). `ShallHost` is Mach-O thin arm64 (CDHash `bd78473f…` stable / `cadffc81…` dev); Node is Mach-O universal x86_64+arm64 (CDHash `5bcdbde6…`). Entitlements: none emitted. **DMG: unsigned** (`codesign --verify <dmg>` exit 1, "code object is not signed at all"); `hdiutil verify` passes; `hdiutil imageinfo` → `Format: UDZO`.
- **Gatekeeper limit recorded:** `/usr/sbin/spctl --assess --type execute` on each app returns exit 3 / **rejected** — expected for an ad-hoc, non-notarized staging build; not a release and not a pass criterion.

## Bundled Node and throwaway-HOME launcher probe

`Contents/Helpers/node --version` → `v24.15.0`, `process.platform=darwin`, `process.arch=arm64`; `lipo -archs` → `x86_64 arm64`. Only the arm64 slice was executed.

For each built app, `Contents/MacOS/Shall` was invoked with a **throwaway HOME** under the temp base (`<temp-base>/probe-home-<channel>`) and `env -i HOME=… PATH=/usr/bin:/bin:/usr/sbin:/sbin TMPDIR=<temp-base>/tmpbuild LANG=en_US.UTF-8`:

- `--print-config` exit 0 → `<HOME>/Library/Application Support/<profile>/runtime-config` (Stable `shall-control-center`, Development `shall-control-center-dev`; printed path equals expected); config mode `0600`, `cli-profile-config` mode `0600`, profile dir `0700`; `cli-profile-config` also written; stderr empty.
- `--check-config` exit 0 → `configuration ok`, `port=3995` (Stable) / `port=3996` (Development); config `SHALL_ROOT` / `SHALL_NODE_BIN` point inside its own staged app; log path inside its throwaway HOME. No window opened, no runtime started, owner profiles untouched.
- Probe timings: Stable --print-config 259 ms, --check-config 100 ms; Development --print-config 144 ms, --check-config 74 ms.

## Independent DMG attach check (no launch)

For each DMG: `hdiutil attach -nobrowse -noautoopen -readonly -mountpoint <temp-mount> …` exit 0, root holds `<app>` and `Applications -> /Applications` (exact), mounted plist identity matches the channel, and an independent tree hash of the **mounted app equals the staged app** (files/symlinks/bytes/tree SHA exactly; file list and symlink list both equal). `ShallHost`, launcher, `node` and `package-info.json` `cmp`-identical. `hdiutil detach` exit 0; mount dirs empty afterwards; no temp image remains attached and `hdiutil info` has 0 entries matching the temp base. Stable attach 479 ms / detach 537 ms; Development attach 282 ms / detach 391 ms; `hdiutil imageinfo` → `Format: UDZO`. Mounted tree SHA-256 equals the staged values above (Stable `e1c5102a…124bda`, Development `26642be5…aad9`).

## Default package tests + regression (run after the artifact builds)

| Command | Result | Runner duration |
|---|---|---|
| `node --test apps/local-runtime/test/v64-package.test.js` | **6 pass / 0 fail / 0 skipped**, exit 0 (includes Development app+DMG build, start via bundled Node on an isolated free port, health, stop; Stable staging build `--no-dmg`) | 67,586.817375 ms (wall 67,663 ms) |
| `node --test apps/local-runtime/test/v64-stable-package-cold.test.js` | **2 tests — 1 pass / 0 fail / 1 skipped**, exit 0 — launcher HOME contract passed; GUI cold-launch skipped by design (`SHALL_V64_COLD_GUI=1` opt-in) | 89.666083 ms (wall 155 ms) |
| `node --test apps/local-runtime/test/v64-channel-isolation.test.js` | **3 tests — 2 pass / 0 fail / 1 skipped**, exit 0 — launcher channel-isolation contract and owner-log leak check passed; two-GUI-app test skipped by design (`SHALL_V64_CHANNEL_ISOLATION=1` opt-in) | 90.850583 ms (wall 153 ms) |
| `node --test apps/local-runtime/test/v63-installer.test.js apps/local-runtime/test/v63-native-host-static.test.js apps/local-runtime/test/v63-runtime-profile.test.js` | **23 pass / 0 fail / 0 skipped**, exit 0 (regression) | 8,105.22125 ms (wall 8,168 ms) |

**Total: 34 tests — 32 pass, 0 fail, 2 skipped (opt-in GUI only); wall 76,139 ms (sum runner duration 75,872.555291 ms).** All four commands exited 0 on the first attempt under the shell ambient env (`TMPDIR=/var/folders/67/.../T/`, `LANG=C.UTF-8`); `testAttempts` is `[]` (no retry needed). The tests use their own temp dirs/HOME and free ports; `v64-package.test.js` starts only a packaged Development runtime in a temp HOME and never connects to 3995 or 3996.

**Additional changed-scope tests at `35dc24f` (not counted in the 34-test default set; cover the w185 memory-scoping delta; default mode):**

| Command | Result | Runner duration |
|---|---|---|
| `node --test --test-concurrency=1 apps/local-runtime/test/v64-memory-scope.test.js` | **6 pass / 0 fail / 0 skipped**, exit 0 (w185 new 6-test suite: unscoped reads, revoked rows, mutations/shares/spoof, resolve/retrieve/summary, export digest, signed-out + legacy) | 2,232.070583 ms (wall 2,303 ms) |
| `node --test --test-concurrency=1 apps/local-runtime/test/v64-isolation-last.test.js apps/local-runtime/test/v64-isolation-families.test.js` | **18 pass / 0 fail / 0 skipped**, exit 0 (updated expectations: unscoped memory export is now readable-project filtered and re-digested; owner-only families stay fail-closed) | 6,801.135917 ms (wall 6,858 ms) |
| `node --test --test-concurrency=1 apps/local-runtime/test/v5-memory-api.test.js apps/local-runtime/test/v5-memory-integration.test.js` | **2 pass / 0 fail / 0 skipped**, exit 0 (legacy v5 personal-memory API/context regressions) | 1,509.418167 ms (wall 1,556 ms) |
| `node --test --test-concurrency=1 packages/shall-product/test/memory.test.js packages/shall-product/test/principalAuthorization.test.js` | **22 pass / 0 fail / 0 skipped**, exit 0 (memory service + principal authorization regressions) | 3,241.047292 ms (wall 3,286 ms) |

**Delta total: 48 tests — 48 pass, 0 fail, 0 skipped; wall 14,003 ms (runner sum 13,783.671959 ms); all exit 0 on the first attempt** (`additionalChangedScopeTotals` in the evidence).

## Owner runtime / 3995–3996 isolation

No build, verify, launcher probe or test connected to port 3995/3996 or wrote either owner profile. Owner listeners were observed read-only with `lsof -nP -iTCP:<port> -sTCP:LISTEN` before the builds (`2026-12-22T10:31:37Z`, after creating the temp base) and after tests (`2026-12-22T10:35:38Z`): **127.0.0.1:3995 PID 8598 (node)** and **127.0.0.1:3996 PID 8728 (node)**, both unchanged. Stable's default 3995 and Development's 3996 are only baked into plist/launcher metadata in the temp output; the probe's generated configs live under throwaway HOME directories in the temp base. No temp-app process remains running, no temp DMG is mounted (post-checks at 10:35:38Z: 0 hdiutil entries matching the temp base, 0 temp app processes, attach dirs empty), and `/Applications` has no Shall entry. (`tmpbuild` retains only the npm `node-compile-cache` directory.)

## Honest limits (not claimed)

- **Ad-hoc staging only.** No Developer ID, no notarization, no Gatekeeper distribution claim; `spctl --assess` rejected both apps (exit 3), as expected. Nothing installed into `/Applications`. DMGs themselves are unsigned.
- **macOS 27.0.1 (26A434) arm64 only.** Bundled Node is universal but only the arm64 slice was executed.
- **No GUI window smoke of these final artifacts.** Build self-check and this report ran `Shall --check-config` only; default `v64-package.test.js` started a separately built packaged Development runtime via the bundled Node CLI (health/stop) and passed, but the two opt-in GUI suites were skipped. Prior GUI evidence for other builds remains in `v64-stable-package-cold-2026-12-21.json` / `v64-channel-isolation-2026-12-21.json`; it is not re-proven here.
- **`vendor/cezar` is an uninitialized empty submodule** (0 bundled files); Cezar cockpit and git-worktree features in the packaged runtime remain unavailable as previously documented.
- **DMG bytes are not claimed bit-reproducible** across runs (hdiutil UUID/timestamps); one build per channel is hashed here. DMG deltas vs final-dmg12: Stable +4,080,084 bytes, Development +758,319 bytes; `hdiutil imageinfo` shows changed compressed-in-use/wasted bytes (see size note) while `hdiutil verify` passes and each mounted app tree equals its staged app exactly — chunking/compression variance, not added payload.
- **DMG is not code-signed** (`codesign --verify` reports "code object is not signed at all"); only the app bundle and its nested binaries are ad-hoc signed. `hdiutil verify` and read-only attach checks passed.
- **Build used host npm 11.12.1 and Node v24.15.0** (`/usr/local/bin`), `npm ci --omit=dev --ignore-scripts --no-audit --no-fund`; no dependency install scripts executed; npm cache/network assumed available.
- **Temp outputs/logs are kept only in the temp base and are not committed**; no app/DMG/manifest binaries are in git. Only the two new files in `Scope` were added.
- **Packaging scripts, host source and host build script unchanged** (hash-identical to final-dmg12 at `f56c004`). Since `f56c004` only bundled app runtime content and its signature/manifest stamping changed: 0 added files, 0 removed, 6 changed per channel, +9,886 bytes; migrations 66 → 66 with head `0066_v64_template_ownership.sql`.
- **Default package suites** ran on the first attempt with the shell default TMPDIR: 34 tests, 32 pass, 0 fail, 2 skipped (opt-in GUI only); no `testAttempts` retry was needed.
- **Additional changed-scope suites** ran on the first attempt: 48 tests, 48 pass, 0 fail, 0 skipped (w185 project-scoped memory routes / `memory.js` + updated isolation expectations + legacy memory/principal authorization regressions in default mode).
- **Superseded prior report:** `v64-final-dmg12` at `f56c004` (66 migrations, w181 template ownership) is retained as history; this report reflects current `35dc24f` main and records the merged w185 project-scoped memory routes.

## Reproduce / resume

1. From `.worktrees/worker-187-final-dmg13` at `35dc24f` (branch `swarm/v64-final-dmg13`), run the two build commands and the two `--verify` commands above (fresh temp output dirs).
2. Run the four default test commands above under the shell default TMPDIR; totals 32 pass / 2 skip / 0 fail. Optionally run the four changed-scope suites above; totals 48 pass / 0 skip / 0 fail.
3. Inspect `reports/evidence/v64-final-dmg13-2026-12-22.json` (`artifacts.stable` / `artifacts.development`, `shared`, `tests`, `additionalChangedScopeTests`, `testAttempts`, `limits`, `ownerRuntimeIsolation`, `priorReportComparison`).
4. Outstanding (not in this scope): GUI launch smoke of these exact final temp artifacts; opt-in GUI cold/channel-isolation suites; Developer ID signing/notarization; x86_64 execution; committing/publishing DMGs (binaries deliberately not committed). Lead should inspect and merge this branch; do not merge/push from the worker.
