# V6.4 Final DMG 10 — latest-main Stable + Development full package verification at main `6c660c5`

**Status:** VERIFIED_TEST (staging, ad-hoc only) · **Date:** 2026-12-22 GST (2026-12-22 08:52–08:57 UTC) · **Branch:** `swarm/v64-final-dmg10` · **Base/commit:** `6c660c54168a2933fecd93d7ae7072fa5a8881b4`
**Scope:** new `reports/evidence/v64-final-dmg10-2026-12-22.json` and this handoff only. `scripts/package-macos-dmg.sh`, `scripts/v64-package-helpers.mjs`, Swift, `app.js`, `v3-client`, tests, installed apps and owner runtime were **not** edited. Worktree was clean at `6c660c5` before the builds; only the two scope files were added after verification. Nothing was merged, pushed or installed.

## Result

Both channels were packaged from the same clean commit `6c660c5` in fresh temp output directories with `env -i` minimal environment: a full `.app` + UDZO DMG + `package-manifest.json` each. Both manifests re-verified explicitly with `--verify` exit 0 (JSON `"ok":true`). Independent walks of the staged apps matched the manifests exactly (files, symlinks, bytes, hashes), and both DMGs mounted read-only with app trees byte-identical to the staged apps (`hdiutil verify` VALID, attach/detach exit 0). Default package + regression suites: **34 tests — 32 pass, 0 fail, 2 skipped (opt-in GUI only)**, all on the first attempt. Additional changed-scope suites for the w169–w172 delta: **47 tests — 46 pass, 0 fail, 1 skipped (opt-in live Chromium)**, all on the first attempt. No packaging defect reproduced; packaging scripts, host source, host build script, launcher and bundled Node are hash-identical to final-dmg9 at `719391e`.

This report **supersedes** `reports/evidence/v64-final-dmg9-2026-12-22.json` and `docs/implementation/workstreams/v64-final-dmg9.md` (base `719391e`). Against final-dmg9 app builds the manifest path set has **1 added file, 0 removed files, 10 changed files per channel**, and **+35,506 bytes per channel**. Added (both channels): `Contents/Resources/runtime/scripts/shall-app-bundle-update.mjs` (+18,515 bytes, w170). Changed files (same both channels): `Contents/Resources/PACKAGE-NOTICE.md`, `Contents/Resources/package-info.json`, `Contents/Resources/runtime/apps/local-runtime/src/app.js`, `Contents/Resources/runtime/apps/local-runtime/src/updateCenter.js`, `Contents/Resources/runtime/packages/shall-product/src/commercialReadiness.js`, `Contents/Resources/runtime/packages/shall-product/src/designStudio.js`, `Contents/Resources/runtime/packages/shall-product/src/outcomeEconomics.js`, `Contents/Resources/runtime/scripts/shall-updates.mjs`, `Contents/_CodeSignature/CodeDirectory`, `Contents/_CodeSignature/CodeResources` (changed files net +16,991 bytes). These match the source moved between `719391e` and `6c660c5`: `app.js`/`updateCenter.js` (w171/w172), `shall-updates.mjs` + new `shall-app-bundle-update.mjs` (w170), the three `shall-product` files (w169), and the regenerated notice/info/seal. Migration count stays **65** (`0065_v64_ownership_columns.sql` last); the symlink set is unchanged (30, same digest); `ShallHost`, launcher and bundled Node hashes are unchanged. All app/DMG/manifest/tree hashes and outer CDHashes are new per channel because the bundled runtime content and stamping changed.

> **DMG size note:** the Stable DMG is **104,645,921** bytes vs **106,671,053** in final-dmg9 (−2,025,132), and Development is **107,732,006** bytes vs **106,599,830** (+1,132,176), while both staged apps grew 35,506 bytes. `hdiutil imageinfo` shows compressed-in-use Stable 94,799,804 → 94,829,988 (+30,184), wasted 11,845,778 → 9,790,462; Development compressed-in-use 94,814,441 → 94,813,040 (−1,401), wasted 11,759,804 → 12,893,675; total bytes 319,549,440 → 319,590,400. `hdiutil verify` passes and both mounted app trees equal their staged apps exactly (no added payload). Recorded as hdiutil chunking/compression variance (DMG bytes are not claimed bit-reproducible), not as a packaging defect.

**Evidence:** `reports/evidence/v64-final-dmg10-2026-12-22.json` — **54,672 bytes**, SHA-256 `9c2f532e38abdd64b76c9eb131dc84523e84cb1490cce16ab8108f84e8e0933f`, `verdict: "pass"`, `generatedAt: 2026-12-22T08:57:33.735Z`.
**Temp base kept (not committed, may disappear):** `/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v64-final-dmg10-2026-12-22.jm4ua0/` (realpath `/private/var/...`; `stable/`, `development/`, `logs/`, `attach-stable/`, `attach-development/`, `probe-home-stable/`, `probe-home-development/`, `tmpbuild/`, `independent-verify.mjs`, `attach-check.mjs`, `facts-capture.sh`, `run-timed.sh`, `make-evidence10.mjs`, `transform-evidence10.mjs`).

## Commands (build-time, minimal env)

```bash
env -i HOME=/Users/shall PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin \
  TMPDIR=/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v64-final-dmg10-2026-12-22.jm4ua0/tmpbuild LANG=en_US.UTF-8 \
  /bin/bash scripts/package-macos-dmg.sh --channel stable --output /var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v64-final-dmg10-2026-12-22.jm4ua0/stable

env -i HOME=/Users/shall PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin \
  TMPDIR=/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v64-final-dmg10-2026-12-22.jm4ua0/tmpbuild LANG=en_US.UTF-8 \
  /bin/bash scripts/package-macos-dmg.sh --channel development --output /var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v64-final-dmg10-2026-12-22.jm4ua0/development

env -i HOME=/Users/shall PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin \
  TMPDIR=/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v64-final-dmg10-2026-12-22.jm4ua0/tmpbuild LANG=en_US.UTF-8 \
  /bin/bash scripts/package-macos-dmg.sh --verify /var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v64-final-dmg10-2026-12-22.jm4ua0/<channel>/package-manifest.json
```

`env -i` was used (no ambient `PORT`/`SHALL_*`/other variables). `HOME` was kept only for npm cache/git tooling; the packager's launcher self-check uses a throwaway probe HOME inside its own work dir. No app window was launched and nothing connected to 3995/3996 or wrote either owner profile. Builds ran from the assigned worktree at `6c660c5`; `git status` was empty before the builds (only tracked revision `6c660c5`) and showed only the two new scope files after them.

## Artifacts (one build per channel, from `6c660c5`)

| | Stable | Development |
|---|---|---|
| App | `Shall Control Center.app` | `Shall Control Center Dev.app` |
| Bundle ID | `com.shall.controlcenter.personal` | `com.shall.controlcenter.dev` |
| Channel / profile | `stable` / `shall-control-center` | `development` / `shall-control-center-dev` |
| Default port (plist/launcher) | **3995** | **3996** |
| Version / build | `3.1.0` / `301` | `3.1.0` / `301` |
| App files / symlinks | **1,448 / 30** | **1,448 / 30** |
| App total bytes | **269,349,841** | **269,349,881** |
| App tree SHA-256 | `8753a39871366a49b92d54d2c18e68f4ee52b1bdcf4b492a8dc9ab1146869fa7` | `96ecd333f56b63d6a7a3a336606a4cf1b70120e55ab396fc124cf88229893752` |
| Symlinks SHA-256 (both) | `2014bf518c857db335c0797b4a351359ab0507a234c980b527ff034f1d839547` | same |
| DMG file | `Shall-Control-Center-3.1.0.dmg` | `Shall-Control-Center-Dev-3.1.0.dmg` |
| DMG size / SHA-256 | **104,645,921** / `91d1cfdac69d386697ce411d395b610359f06877232981d506a22678f36d8c0e` | **107,732,006** / `86dd82fda195abb0b09566883f69f6647e942f6c4cea2e3ce311a22ed6b1642f` |
| Manifest size / SHA-256 | **322,363** / `8233fc450bfb7f59f83e9639c3c84086e73d0d9ef2476ce71d96e4a6310813c9` | **322,374** / `8841d69444d342dc4d95fb66de062d9ee79063a557e0134a80a09bccfb177845` |
| Manifest `generatedAt` | `2026-12-22T08:53:53.076Z` | `2026-12-22T08:54:36.047Z` |
| Build exit / time, manifest `--verify` | 0 / 52,408 ms; exit 0, 953 ms | 0 / 38,791 ms; exit 0, 635 ms |
| Bundled Node | **v24.15.0**, `darwin arm64` executed; binary universal **x86_64 + arm64** | same |
| Node SHA-256 | `ee9769a4925b98eeedb8b971d6d20a366ef4dc4a6b650c1cc4251a8ed1098ce8` | same |
| `ShallHost` SHA-256 | `808b03d1dc1fe9eb69589d8d4de778c4313141ca597859e6ea2398599e16979f` | `103da895499ed6a8c1436f79994ad4e065f6501ea5d2ff88fd67225e870d0e7c` |
| Launcher `Shall` SHA-256 | `5f17817be73abb8993ff08b3d479e280ffc605c224ee7d431eb336e93631a8df` | `5e75aff089d124c15e489fa6dc930cc0143dbac3d7355fadbf9db6bca5285cac` |
| Outer app CDHash | `6e5a427758a44cc07bd6ec40e1e29146e2f1e1b6` | `2a50e2f50bec3770155b786be04a16f0210eaff6` |
| `packageInfoSha256` (manifest input) | `fde0d6bd25a2184fd2e044efc43ecce77fb6c674acf229e4d6dc3590eabdda07` | `f7ccfc91f93b9f8927862b0768ad44d60750152031dd504ed951461971c1dd32` |

`app tree SHA-256` = SHA-256 over the independent walk's file lines `<fileSha256>  <path relative to .app root>\n` in walk order (same walker/order as the manifest and the prior final-dmg reports); `symlinks SHA-256` = same for lines `<linkPath> -> <target>\n`. An independent walk of each staged app produced exactly the same file/symlink lists as the manifest, and the manifest-derived digest equals the disk digest.

Both channels' embedded `package-info.json` records `sourceCommit: 6c660c54168a2933fecd93d7ae7072fa5a8881b4`, `sourceBranch: swarm/v64-final-dmg10`, `sourceTrackedDirty: false`, `staging: true`, `signing: "ad-hoc"`, `notarized: false`, `developerId: false`. Input hashes in both manifests: host Swift source `c5aede11…4316`, host build script `fe601927…3108`, package script `2cd30aaf…b7756`, helpers `0b25866c…8d69d`, package-lock `1eeb40ac…2eaa8` — all unchanged since final-dmg9 at `719391e`; `packageInfoSha256` differs per channel (see table). Sizes vs final-dmg9: DMG Stable 106,671,053 → 104,645,921 (−2,025,132); Development 106,599,830 → 107,732,006 (+1,132,176) (see size note above). App totals vs final-dmg9: Stable 269,314,335 → 269,349,841 (+35,506); Development 269,314,375 → 269,349,881 (+35,506).

### Manifest verification block (both channels)

`plistLint: true`, `codesignVerified: true`, `noPersonalData: true`, `structureMissing: []`, `dmgHdiutilVerify: true`, `dmgAttachCheck: true`; `bundleId` = channel id. All boolean verification flags true (`structure.verificationFlagsAllTrue: true`). Explicit `--verify` runs after the builds returned exit 0 with JSON `{"ok":true,"appFiles":1448,"symlinks":30,"totalBytes":…,"plistLint":true,"codesignVerified":true,"dmg":{…}}` matching the manifest + DMG hashes above. The packaging script also re-hashes its own finished output via the same verify code path at the end of each build.

## Structure, plist, signing

- **Structure:** all 20 required entries present (the helper's `verifyAppStructure` list has 20 entries; `requiredEntriesAllPresentOnDisk: true`), `structureMissing: []`; **65 SQL migrations (equals repo count 65)**, 28 `@shall/*` workspace symlinks pointing inside the bundle, bundled `hono` / `@hono/node-server` package files plus the `@shall/shall-store` workspace symlink, Arabic font, brand assets, game reference dist. No workspace `test(s)` paths, no `runtime-config` / `cli-profile-config` / `.env` / `.sqlite` / `.db` / `.pem` / `.key` / `.git` inside either bundle. Independent payload scan: **0** forbidden-path matches, **0** traversal entries, **0** home/source-path content hits (also `grep -a -r -l` over every staged file incl. the ~241 MB node binary: 0 files per channel), **0** dangling/escaping symlinks, no DB/env/runtime-config files. `noPersonalData: true`, `hasPrebakedRuntimeConfig: false`. `vendor/cezar` has 0 bundled files (uninitialized submodule). Note: `structure.hasBundledHono` is `true` (hono and @hono/node-server are file entries; @shall/shall-store is a workspace symlink). New in this delta: `Contents/Resources/runtime/scripts/shall-app-bundle-update.mjs` is present in both bundles (w170 explicit lookup CLI).
- **Plist (both, 21 keys each; `plutil -lint` OK):** `CFBundleExecutable=Shall`, `CFBundlePackageType=APPL`, `CFBundleShortVersionString=3.1.0`, `CFBundleVersion=301`, `LSMinimumSystemVersion=13.0`, `NSHighResolutionCapable=true`, `LSUIElement=false`, `NSPrincipalClass=NSApplication`, `NSAppTransportSecurity` allows local networking and insecure HTTP for `127.0.0.1`/`localhost`. Channel keys differ:
  - Stable: `CFBundleIdentifier=com.shall.controlcenter.personal`, `CFBundleName`/`CFBundleDisplayName=Shall Control Center`, `ShallChannel=stable`, `ShallProfileName=shall-control-center`, `ShallDefaultPort=3995`, `ShallBundledNodeVersion=v24.15.0`.
  - Development: `com.shall.controlcenter.dev`, `Shall Control Center Dev`, `development`, `shall-control-center-dev`, `3996`, `v24.15.0`.
- **Signing:** outer app, nested `ShallHost` and nested `Helpers/node` are all **ad-hoc** — `CodeDirectory flags=0x2(adhoc)`, `Signature=adhoc`, `TeamIdentifier=not set`. Outer identifiers are the channel ids; outer CDHash `6e5a427758a44cc07bd6ec40e1e29146e2f1e1b6` (Stable) / `2a50e2f50bec3770155b786be04a16f0210eaff6` (Development); sealed resources files 1,472 each; `Info.plist entries=21`. `codesign --verify --deep --strict --verbose=4` exit 0 for both apps ("valid on disk", "satisfies its Designated Requirement"). `ShallHost` is Mach-O thin arm64 (CDHash `bd78473f…` stable / `cadffc81…` dev); Node is Mach-O universal x86_64+arm64 (CDHash `5bcdbde6…`). Entitlements: none emitted. **DMG: unsigned** (`codesign --verify <dmg>` exit 1, "code object is not signed at all"); `hdiutil verify` passes; `hdiutil imageinfo` → `Format: UDZO`.
- **Gatekeeper limit recorded:** `/usr/sbin/spctl --assess --type execute` on each app returns exit 3 / **rejected** — expected for an ad-hoc, non-notarized staging build; not a release and not a pass criterion.

## Bundled Node and throwaway-HOME launcher probe

`Contents/Helpers/node --version` → `v24.15.0`, `process.platform=darwin`, `process.arch=arm64`; `lipo -archs` → `x86_64 arm64`. Only the arm64 slice was executed.

For each built app, `Contents/MacOS/Shall` was invoked with a **throwaway HOME** under the temp base (`<temp-base>/probe-home-<channel>`) and `env -i HOME=… PATH=/usr/bin:/bin:/usr/sbin:/sbin TMPDIR=<temp-base>/tmpbuild LANG=en_US.UTF-8`:

- `--print-config` exit 0 → `<HOME>/Library/Application Support/<profile>/runtime-config` (Stable `shall-control-center`, Development `shall-control-center-dev`; printed path equals expected); config mode `0600`, `cli-profile-config` mode `0600`, profile dir `0700`; `cli-profile-config` also written; stderr empty.
- `--check-config` exit 0 → `configuration ok`, `port=3995` (Stable) / `port=3996` (Development); config `SHALL_ROOT` / `SHALL_NODE_BIN` point inside its own staged app; log path inside its throwaway HOME. No window opened, no runtime started, owner profiles untouched.

## Independent DMG attach check (no launch)

For each DMG: `hdiutil attach -nobrowse -noautoopen -readonly -mountpoint <temp-mount> …` exit 0, root holds `<app>` and `Applications -> /Applications` (exact), mounted plist identity matches the channel, and an independent tree hash of the **mounted app equals the staged app** (files/symlinks/bytes/tree SHA exactly; file list and symlink list both equal). `ShallHost`, launcher, `node` and `package-info.json` `cmp`-identical. `hdiutil detach` exit 0; mount dirs empty afterwards; no temp image remains attached and `hdiutil info` has 0 entries matching the temp base. Stable attach 555 ms / detach 374 ms; Development attach 377 ms / detach 232 ms; `hdiutil imageinfo` → `Format: UDZO`. Mounted tree SHA-256 equals the staged values above (Stable `8753a398…69fa7`, Development `96ecd333…3752`).

## Default package tests + regression (run after the artifact builds)

| Command | Result | Runner duration |
|---|---|---|
| `node --test apps/local-runtime/test/v64-package.test.js` | **6 pass / 0 fail / 0 skipped**, exit 0 (includes Development app+DMG build, start via bundled Node on an isolated free port, health, stop; Stable staging build `--no-dmg`) | 48,814.869 ms (wall 48,867 ms) |
| `node --test apps/local-runtime/test/v64-stable-package-cold.test.js` | **2 tests — 1 pass / 0 fail / 1 skipped**, exit 0 — launcher HOME contract passed; GUI cold-launch skipped by design (`SHALL_V64_COLD_GUI=1` opt-in) | 43.115 ms (wall 76 ms) |
| `node --test apps/local-runtime/test/v64-channel-isolation.test.js` | **3 tests — 2 pass / 0 fail / 1 skipped**, exit 0 — launcher channel-isolation contract and owner-log leak check passed; two-GUI-app test skipped by design (`SHALL_V64_CHANNEL_ISOLATION=1` opt-in) | 43.839 ms (wall 75 ms) |
| `node --test apps/local-runtime/test/v63-installer.test.js apps/local-runtime/test/v63-native-host-static.test.js apps/local-runtime/test/v63-runtime-profile.test.js` | **23 pass / 0 fail / 0 skipped**, exit 0 (regression) | 5,160.549 ms (wall 5,195 ms) |

**Total: 34 tests — 32 pass, 0 fail, 2 skipped (opt-in GUI only); wall 54,213 ms (sum runner duration 54,062.371 ms).** All four commands exited 0 on the first attempt under the shell ambient env (`TMPDIR=/var/folders/67/.../T/`, `LANG=C.UTF-8`); `testAttempts` is `[]` (no retry needed). The tests use their own temp dirs/HOME and free ports; `v64-package.test.js` starts only a packaged Development runtime in a temp HOME and never connects to 3995 or 3996.

**Additional changed-scope tests at `6c660c5` (not counted in the 34-test default set; cover w169–w172):**

| Command | Result | Runner duration |
|---|---|---|
| `node --test apps/local-runtime/test/v64-actor-template.test.js` | **5 pass / 0 fail / 0 skipped**, exit 0 (w169 actor/template attribution) | 1,232.590 ms (wall 1,291 ms) |
| `node --test apps/local-runtime/test/v64-updater-cli.test.js` | **7 pass / 0 fail / 0 skipped**, exit 0 (w170 explicit app-bundle updater CLI, temp fixtures only) | 3,072.123 ms (wall 3,126 ms) |
| `node --test apps/local-runtime/test/v64-bundle-status.test.js` | **5 pass / 0 fail / 0 skipped**, exit 0 (w172 status appBundleSafety) | 619.403 ms (wall 658 ms) |
| `node --test apps/local-runtime/test/v64-bundle-ui.test.js` | **12 tests — 11 pass / 0 fail / 1 skipped**, exit 0 (w171 bundle honesty UI; live Chromium skipped by design `SHALL_V64_BUNDLE_UI_E2E=1` opt-in) | 262.595 ms (wall 297 ms) |
| `node --test --test-concurrency=1 apps/local-runtime/test/v64-isolation-remain.test.js apps/local-runtime/test/v64-isolation-families.test.js` | **18 pass / 0 fail / 0 skipped**, exit 0 (modified isolation families) | 2,910.581 ms (wall 2,949 ms) |

**Additional total: 47 tests — 46 pass, 0 fail, 1 skipped; wall 8,321 ms (runner sum 8,097.292 ms); all exit 0 on the first attempt** (`additionalChangedScopeTotals` in the evidence).

## Owner runtime / 3995–3996 isolation

No build, verify, launcher probe or test connected to port 3995/3996 or wrote either owner profile. Owner listeners were observed read-only with `lsof -nP -iTCP:<port> -sTCP:LISTEN` before the builds (`2026-12-22T08:52:55Z`, after creating the temp base) and after tests (`2026-12-22T08:56:51Z`): **127.0.0.1:3995 PID 64796 (node)** and **127.0.0.1:3996 PID 64936 (node)**, both unchanged. Stable's default 3995 and Development's 3996 are only baked into plist/launcher metadata in the temp output; the probe's generated configs live under throwaway HOME directories in the temp base. No temp-app process remains running, no temp DMG is mounted (post-checks at 08:56:51Z: 0 hdiutil entries matching the temp base, 0 temp app processes, attach dirs empty), and `/Applications` has no Shall entry.

## Honest limits (not claimed)

- **Ad-hoc staging only.** No Developer ID, no notarization, no Gatekeeper distribution claim; `spctl --assess` rejected both apps (exit 3), as expected. Nothing installed into `/Applications`. DMGs themselves are unsigned.
- **macOS 27.0.1 (26A434) arm64 only.** Bundled Node is universal but only the arm64 slice was executed.
- **No GUI window smoke of these final artifacts.** Build self-check and this report ran `Shall --check-config` only; default `v64-package.test.js` started a separately built packaged Development runtime via the bundled Node CLI (health/stop) and passed, but the two opt-in GUI suites were skipped. Prior GUI evidence for other builds remains in `v64-stable-package-cold-2026-12-21.json` / `v64-channel-isolation-2026-12-21.json`; it is not re-proven here. The w171 live Chromium bundle-UI test was also skipped (default-run module/controller tests passed).
- **`vendor/cezar` is an uninitialized empty submodule** (0 bundled files); Cezar cockpit and git-worktree features in the packaged runtime remain unavailable as previously documented.
- **DMG bytes are not claimed bit-reproducible** across runs (hdiutil UUID/timestamps); one build per channel is hashed here. DMG deltas vs final-dmg9: Stable −2,025,132 bytes, Development +1,132,176 bytes; `hdiutil imageinfo` shows changed compressed-in-use/wasted bytes (see size note) while `hdiutil verify` passes and each mounted app tree equals its staged app exactly — chunking/compression variance, not added payload.
- **DMG is not code-signed** (`codesign --verify` reports "code object is not signed at all"); only the app bundle and its nested binaries are ad-hoc signed. `hdiutil verify` and read-only attach checks passed.
- **Build used host npm 11.12.1 and Node v24.15.0** (`/usr/local/bin`), `npm ci --omit=dev --ignore-scripts`; no dependency install scripts executed; npm cache/network assumed available.
- **Temp outputs/logs are kept only in the temp base and are not committed**; no app/DMG/manifest binaries are in git. Only the two new files in `Scope` were added.
- **Packaging scripts, host source and host build script unchanged** (hash-identical to final-dmg9 at `719391e`). Since `719391e` only bundled app runtime content and its signature/manifest stamping changed: 1 added file, 0 removed, 10 changed per channel, +35,506 bytes (added script +18,515, changed files +16,991); migrations stay 65.
- **Superseded prior report:** `v64-final-dmg9` at `719391e` is retained as history; this report reflects current `6c660c5` main and adds w169–w172.
- **Default package suites** ran on the first attempt with the shell default TMPDIR: 34 tests, 32 pass, 0 fail, 2 skipped (opt-in GUI only); no `testAttempts` retry was needed.
- **Additional changed-scope suites** ran on the first attempt: 47 tests, 46 pass, 0 fail, 1 skipped (opt-in live Chromium).

## Reproduce / resume

1. From `.worktrees/worker-175-final-dmg10` at `6c660c5` (branch `swarm/v64-final-dmg10`), run the two build commands and the two `--verify` commands above (fresh temp output dirs).
2. Run the four default test commands above under the shell default TMPDIR; totals 32 pass / 2 skip / 0 fail. Optionally run the five changed-scope suites above; totals 46 pass / 1 skip / 0 fail (47 tests).
3. Inspect `reports/evidence/v64-final-dmg10-2026-12-22.json` (`artifacts.stable` / `artifacts.development`, `shared`, `tests`, `additionalChangedScopeTests`, `testAttempts`, `limits`, `ownerRuntimeIsolation`, `priorReportComparison`).
4. Outstanding (not in this scope): GUI launch smoke of these exact final temp artifacts; Developer ID signing/notarization; x86_64 execution; committing/publishing DMGs (binaries deliberately not committed). Lead should inspect and merge this branch; do not merge/push from the worker.
