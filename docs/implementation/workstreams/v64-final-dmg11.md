# V6.4 Final DMG 11 — latest-main Stable + Development full package verification at main `ef04174`

**Status:** VERIFIED_TEST (staging, ad-hoc only) · **Date:** 2026-12-22 GST (2026-12-22 09:24–09:29 UTC) · **Branch:** `swarm/v64-final-dmg11` · **Base/commit:** `ef04174031805c938c4478bbd1d3851deb36807d`
**Scope:** new `reports/evidence/v64-final-dmg11-2026-12-22.json` and this handoff only. `scripts/package-macos-dmg.sh`, `scripts/v64-package-helpers.mjs`, Swift, `app.js`, `v3-client`, tests, installed apps and owner runtime were **not** edited. Worktree was clean at `ef04174` before the builds; only the two scope files were added after verification. Nothing was merged, pushed or installed.

## Result

Both channels were packaged from the same clean commit `ef04174` in fresh temp output directories with `env -i` minimal environment: a full `.app` + UDZO DMG + `package-manifest.json` each. Both manifests re-verified explicitly with `--verify` exit 0 (JSON `"ok":true`). Independent walks of the staged apps matched the manifests exactly (files, symlinks, bytes, hashes), and both DMGs mounted read-only with app trees byte-identical to the staged apps (`hdiutil verify` VALID, attach/detach exit 0). Default package + regression suites: **34 tests — 32 pass, 0 fail, 2 skipped (opt-in GUI only)**, all on the first attempt. Default-mode delta suites for w176/w177: **6 tests — 5 pass, 0 fail, 1 skipped (opt-in restart E2E)**, all on the first attempt. No packaging defect reproduced; packaging scripts, host source, host build script, launcher and bundled Node are hash-identical to final-dmg10 at `6c660c5`.

This report **supersedes** `reports/evidence/v64-final-dmg10-2026-12-22.json` and `docs/implementation/workstreams/v64-final-dmg10.md` (base `6c660c5`). Against final-dmg10 app builds the manifest path set has **1 added file, 0 removed files, 7 changed files per channel**, and **+13,733 bytes per channel** (app files 1,448 → 1,449). Added (both channels): `Contents/Resources/runtime/packages/shall-execute/src/executionEnvironment.js` (**8,783 bytes**, w176 per-execution environment isolation). Changed files (same both channels): `Contents/Resources/PACKAGE-NOTICE.md`, `Contents/Resources/package-info.json`, `Contents/Resources/runtime/apps/local-runtime/src/app.js`, `Contents/Resources/runtime/packages/shall-execute/src/codingAgent.js`, `Contents/Resources/runtime/packages/shall-execute/src/index.js`, `Contents/_CodeSignature/CodeDirectory`, `Contents/_CodeSignature/CodeResources` (changed files net **+4,950 bytes**). These match the source moved between `6c660c5` and `ef04174`: w176 `executionEnvironment.js` (new), `codingAgent.js`, `index.js`, `app.js` (w177 restart recovery wiring), plus the regenerated notice/info/seal. Migration count stays **65** (`0065_v64_ownership_columns.sql` last); the symlink set is unchanged (30, same digest); `ShallHost`, launcher and bundled Node hashes are unchanged. All app/DMG/manifest/tree hashes and outer CDHashes are new per channel because the bundled runtime content and stamping changed.

> **DMG size note:** the Stable DMG is **105,980,952** bytes vs **104,645,921** in final-dmg10 (+1,335,031), and Development is **107,733,671** bytes vs **107,732,006** (+1,665), while both staged apps grew 13,733 bytes. `hdiutil imageinfo` shows compressed-in-use Stable 94,829,988 → 94,833,568 (+3,580), wasted 9,790,462 → 11,122,154; Development compressed-in-use 94,813,040 → 94,815,749 (+2,709), wasted 12,893,675 → 12,892,039; total bytes 319,590,400 → 319,612,928. `hdiutil verify` passes and both mounted app trees equal their staged apps exactly (no added payload). Recorded as hdiutil chunking/compression variance (DMG bytes are not claimed bit-reproducible), not as a packaging defect.

**Evidence:** `reports/evidence/v64-final-dmg11-2026-12-22.json` — **53,602 bytes**, SHA-256 `aa3db1675a483797bf69572963b30440fd4121d6c19d43e0a7bc4b54f862548f`, `verdict: "pass"`, `generatedAt: 2026-12-22T09:29:18.615Z`.
**Temp base kept (not committed, may disappear):** `/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v64-final-dmg11-2026-12-22.a4ZsfB/` (realpath `/private/var/...`; `stable/`, `development/`, `logs/`, `attach-stable/`, `attach-development/`, `probe-home-stable/`, `probe-home-development/`, `tmpbuild/`, `independent-verify.mjs`, `attach-check.mjs`, `facts-capture.sh`, `run-timed.sh`, `make-evidence11.mjs`).

## Commands (build-time, minimal env)

```bash
env -i HOME=/Users/shall PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin \
  TMPDIR=/private/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v64-final-dmg11-2026-12-22.a4ZsfB/tmpbuild LANG=en_US.UTF-8 \
  /bin/bash scripts/package-macos-dmg.sh --channel stable --output /private/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v64-final-dmg11-2026-12-22.a4ZsfB/stable

env -i HOME=/Users/shall PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin \
  TMPDIR=/private/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v64-final-dmg11-2026-12-22.a4ZsfB/tmpbuild LANG=en_US.UTF-8 \
  /bin/bash scripts/package-macos-dmg.sh --channel development --output /private/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v64-final-dmg11-2026-12-22.a4ZsfB/development

env -i HOME=/Users/shall PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin \
  TMPDIR=/private/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v64-final-dmg11-2026-12-22.a4ZsfB/tmpbuild LANG=en_US.UTF-8 \
  /bin/bash scripts/package-macos-dmg.sh --verify /private/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v64-final-dmg11-2026-12-22.a4ZsfB/<channel>/package-manifest.json
```

`env -i` was used (no ambient `PORT`/`SHALL_*`/other variables). `HOME` was kept only for npm cache/git tooling; the packager's launcher self-check uses a throwaway probe HOME inside its own work dir. No app window was launched and nothing connected to 3995/3996 or wrote either owner profile. Builds ran from the assigned worktree at `ef04174`; `git status` was empty before the builds (only tracked revision `ef04174`) and showed only the two new scope files after them.

## Artifacts (one build per channel, from `ef04174`)

| | Stable | Development |
|---|---|---|
| App | `Shall Control Center.app` | `Shall Control Center Dev.app` |
| Bundle ID | `com.shall.controlcenter.personal` | `com.shall.controlcenter.dev` |
| Channel / profile | `stable` / `shall-control-center` | `development` / `shall-control-center-dev` |
| Default port (plist/launcher) | **3995** | **3996** |
| Version / build | `3.1.0` / `301` | `3.1.0` / `301` |
| App files / symlinks | **1,449 / 30** | **1,449 / 30** |
| App total bytes | **269,363,574** | **269,363,614** |
| App tree SHA-256 | `4d66e0bc011c1fff273c9e5532a118186e774cd525b596ba2751b417ba0b407c` | `50c3af1b3facde5cee82384e99c7e929796c152eab1df23863ce7683762e2032` |
| Symlinks SHA-256 (both) | `2014bf518c857db335c0797b4a351359ab0507a234c980b527ff034f1d839547` | same |
| DMG file | `Shall-Control-Center-3.1.0.dmg` | `Shall-Control-Center-Dev-3.1.0.dmg` |
| DMG size / SHA-256 | **105,980,952** / `7a4c1784de9c561ffa524bbc2e618f9645444a25ff1b0f6a54a353ccc2f5c476` | **107,733,671** / `bd24dc118a3ebfc09bdbb94f54e5c5f96b18d4e3d051daed1e2132fbf66adea5` |
| Manifest size / SHA-256 | **322,584** / `68d7dd44ce28a5a596a0bc36a9180d0c4144ccb5c6a84ef3eda3c31f677dbed2` | **322,595** / `2c290c6acc7eccfc5caeae7d16d2a169e3583f63047265828173291520ca7925` |
| Manifest `generatedAt` | `2026-12-22T09:25:58.070Z` | `2026-12-22T09:26:29.063Z` |
| Build exit / time, manifest `--verify` | 0 / 51,721 ms; exit 0, 1,014 ms | 0 / 29,161 ms; exit 0, 546 ms |
| Bundled Node | **v24.15.0**, `darwin arm64` executed; binary universal **x86_64 + arm64** | same |
| Node SHA-256 | `ee9769a4925b98eeedb8b971d6d20a366ef4dc4a6b650c1cc4251a8ed1098ce8` | same |
| `ShallHost` SHA-256 | `808b03d1dc1fe9eb69589d8d4de778c4313141ca597859e6ea2398599e16979f` | `103da895499ed6a8c1436f79994ad4e065f6501ea5d2ff88fd67225e870d0e7c` |
| Launcher `Shall` SHA-256 | `5f17817be73abb8993ff08b3d479e280ffc605c224ee7d431eb336e93631a8df` | `5e75aff089d124c15e489fa6dc930cc0143dbac3d7355fadbf9db6bca5285cac` |
| Outer app CDHash | `ee3e711020eb71a576bacb95283c9702d0f9d8c1` | `04e81e9b52173401e60b4b2a52c41fd730267e7f` |
| `packageInfoSha256` (manifest input) | `372e43beb305d3edda608955a2d336549251b4469ab84b0e508b175b98a19d6e` | `ed50084265959dcf67dffda32ae0e9762a60650addc329684c377952cf839791` |

`app tree SHA-256` = SHA-256 over the independent walk's file lines `<fileSha256>  <path relative to .app root>\n` in walk order (same walker/order as the manifest and the prior final-dmg reports); `symlinks SHA-256` = same for lines `<linkPath> -> <target>\n`. An independent walk of each staged app produced exactly the same file/symlink lists as the manifest, and the manifest-derived digest equals the disk digest.

Both channels' embedded `package-info.json` records `sourceCommit: ef04174031805c938c4478bbd1d3851deb36807d`, `sourceBranch: swarm/v64-final-dmg11`, `sourceTrackedDirty: false`, `staging: true`, `signing: "ad-hoc"`, `notarized: false`, `developerId: false`. Input hashes in both manifests: host Swift source `c5aede11…4316`, host build script `fe601927…3108`, package script `2cd30aaf…b7756`, helpers `0b25866c…8d69d`, package-lock `1eeb40ac…2eaa8` — all unchanged since final-dmg10 at `6c660c5`; `packageInfoSha256` differs per channel (see table). Delta vs final-dmg10: 1 added file (`executionEnvironment.js`, 8,783 bytes), 0 removed, 7 changed per channel (+4,950 changed bytes; +13,733 total bytes per channel); migrations stay 65. DMG deltas: Stable +1,335,031 bytes, Development +1,665 bytes (see size note above).

### Manifest verification block (both channels)

`plistLint: true`, `codesignVerified: true`, `noPersonalData: true`, `structureMissing: []`, `dmgHdiutilVerify: true`, `dmgAttachCheck: true`; `bundleId` = channel id. All boolean verification flags true (`structure.verificationFlagsAllTrue: true`). Explicit `--verify` runs after the builds returned exit 0 with JSON `{"ok":true,"appFiles":1449,"symlinks":30,"totalBytes":…,"plistLint":true,"codesignVerified":true,"dmg":{…}}` matching the manifest + DMG hashes above. The packaging script also re-hashes its own finished output via the same verify code path at the end of each build.

## Structure, plist, signing

- **Structure:** all 20 required entries present (the helper's `verifyAppStructure` list has 20 entries; `requiredEntriesAllPresentOnDisk: true`), `structureMissing: []`; **65 SQL migrations (equals repo count 65)**, 28 `@shall/*` workspace symlinks pointing inside the bundle, bundled `hono` / `@hono/node-server` package files plus the `@shall/shall-store` workspace symlink, Arabic font, brand assets, game reference dist. No workspace `test(s)` paths, no `runtime-config` / `cli-profile-config` / `.env` / `.sqlite` / `.db` / `.pem` / `.key` / `.git` inside either bundle. Independent payload scan: **0** forbidden-path matches, **0** traversal entries, **0** home/source-path content hits (also `grep -a -r -l` over every staged file incl. the ~241 MB node binary: 0 files per channel), **0** dangling/escaping symlinks, no DB/env/runtime-config files. `noPersonalData: true`, `hasPrebakedRuntimeConfig: false`. `vendor/cezar` has 0 bundled files (uninitialized submodule). Note: `structure.hasBundledHono` is `true` (hono and @hono/node-server are file entries; @shall/shall-store is a workspace symlink). New in this delta: `Contents/Resources/runtime/packages/shall-execute/src/executionEnvironment.js` is present in both bundles (w176 per-execution environment isolation).
- **Plist (both, 21 keys each; `plutil -lint` OK):** `CFBundleExecutable=Shall`, `CFBundlePackageType=APPL`, `CFBundleShortVersionString=3.1.0`, `CFBundleVersion=301`, `LSMinimumSystemVersion=13.0`, `NSHighResolutionCapable=true`, `LSUIElement=false`, `NSPrincipalClass=NSApplication`, `NSAppTransportSecurity` allows local networking and insecure HTTP for `127.0.0.1`/`localhost`. Channel keys differ:
  - Stable: `CFBundleIdentifier=com.shall.controlcenter.personal`, `CFBundleName`/`CFBundleDisplayName=Shall Control Center`, `ShallChannel=stable`, `ShallProfileName=shall-control-center`, `ShallDefaultPort=3995`, `ShallBundledNodeVersion=v24.15.0`.
  - Development: `com.shall.controlcenter.dev`, `Shall Control Center Dev`, `development`, `shall-control-center-dev`, `3996`, `v24.15.0`.
- **Signing:** outer app, nested `ShallHost` and nested `Helpers/node` are all **ad-hoc** — `CodeDirectory flags=0x2(adhoc)`, `Signature=adhoc`, `TeamIdentifier=not set`. Outer identifiers are the channel ids; outer CDHash `ee3e711020eb71a576bacb95283c9702d0f9d8c1` (Stable) / `04e81e9b52173401e60b4b2a52c41fd730267e7f` (Development); sealed resources files 1,473 each; `Info.plist entries=21`. `codesign --verify --deep --strict --verbose=4` exit 0 for both apps ("valid on disk", "satisfies its Designated Requirement"). `ShallHost` is Mach-O thin arm64 (CDHash `bd78473f…` stable / `cadffc81…` dev); Node is Mach-O universal x86_64+arm64 (CDHash `5bcdbde6…`). Entitlements: none emitted. **DMG: unsigned** (`codesign --verify <dmg>` exit 1, "code object is not signed at all"); `hdiutil verify` passes; `hdiutil imageinfo` → `Format: UDZO`.
- **Gatekeeper limit recorded:** `/usr/sbin/spctl --assess --type execute` on each app returns exit 3 / **rejected** — expected for an ad-hoc, non-notarized staging build; not a release and not a pass criterion.

## Bundled Node and throwaway-HOME launcher probe

`Contents/Helpers/node --version` → `v24.15.0`, `process.platform=darwin`, `process.arch=arm64`; `lipo -archs` → `x86_64 arm64`. Only the arm64 slice was executed.

For each built app, `Contents/MacOS/Shall` was invoked with a **throwaway HOME** under the temp base (`<temp-base>/probe-home-<channel>`) and `env -i HOME=… PATH=/usr/bin:/bin:/usr/sbin:/sbin TMPDIR=<temp-base>/tmpbuild LANG=en_US.UTF-8`:

- `--print-config` exit 0 → `<HOME>/Library/Application Support/<profile>/runtime-config` (Stable `shall-control-center`, Development `shall-control-center-dev`; printed path equals expected); config mode `0600`, `cli-profile-config` mode `0600`, profile dir `0700`; `cli-profile-config` also written; stderr empty.
- `--check-config` exit 0 → `configuration ok`, `port=3995` (Stable) / `port=3996` (Development); config `SHALL_ROOT` / `SHALL_NODE_BIN` point inside its own staged app; log path inside its throwaway HOME. No window opened, no runtime started, owner profiles untouched.
- Probe timings: Stable --print-config 306 ms, --check-config 83 ms; Development --print-config 514 ms, --check-config 168 ms.

## Independent DMG attach check (no launch)

For each DMG: `hdiutil attach -nobrowse -noautoopen -readonly -mountpoint <temp-mount> …` exit 0, root holds `<app>` and `Applications -> /Applications` (exact), mounted plist identity matches the channel, and an independent tree hash of the **mounted app equals the staged app** (files/symlinks/bytes/tree SHA exactly; file list and symlink list both equal). `ShallHost`, launcher, `node` and `package-info.json` `cmp`-identical. `hdiutil detach` exit 0; mount dirs empty afterwards; no temp image remains attached and `hdiutil info` has 0 entries matching the temp base. Stable attach 328 ms / detach 767 ms; Development attach 332 ms / detach 389 ms; `hdiutil imageinfo` → `Format: UDZO`. Mounted tree SHA-256 equals the staged values above (Stable `4d66e0bc…b407c`, Development `50c3af1b…e2032`).

## Default package tests + regression (run after the artifact builds)

| Command | Result | Runner duration |
|---|---|---|
| `node --test apps/local-runtime/test/v64-package.test.js` | **6 pass / 0 fail / 0 skipped**, exit 0 (includes Development app+DMG build, start via bundled Node on an isolated free port, health, stop; Stable staging build `--no-dmg`) | 51,059.342 ms (wall 51,125 ms) |
| `node --test apps/local-runtime/test/v64-stable-package-cold.test.js` | **2 tests — 1 pass / 0 fail / 1 skipped**, exit 0 — launcher HOME contract passed; GUI cold-launch skipped by design (`SHALL_V64_COLD_GUI=1` opt-in) | 64.319 ms (wall 103 ms) |
| `node --test apps/local-runtime/test/v64-channel-isolation.test.js` | **3 tests — 2 pass / 0 fail / 1 skipped**, exit 0 — launcher channel-isolation contract and owner-log leak check passed; two-GUI-app test skipped by design (`SHALL_V64_CHANNEL_ISOLATION=1` opt-in) | 71.341 ms (wall 110 ms) |
| `node --test apps/local-runtime/test/v63-installer.test.js apps/local-runtime/test/v63-native-host-static.test.js apps/local-runtime/test/v63-runtime-profile.test.js` | **23 pass / 0 fail / 0 skipped**, exit 0 (regression) | 5,220.006 ms (wall 5,261 ms) |

**Total: 34 tests — 32 pass, 0 fail, 2 skipped (opt-in GUI only); wall 56,599 ms (sum runner duration 56,415.008 ms).** All four commands exited 0 on the first attempt under the shell ambient env (`TMPDIR=/var/folders/67/.../T/`, `LANG=C.UTF-8`); `testAttempts` is `[]` (no retry needed). The tests use their own temp dirs/HOME and free ports; `v64-package.test.js` starts only a packaged Development runtime in a temp HOME and never connects to 3995 or 3996.

**Additional delta-scope tests at `ef04174` (not counted in the 34-test default set; cover the w176/w177 delta; default mode):**

| Command | Result | Runner duration |
|---|---|---|
| `node --test apps/local-runtime/test/v64-exec-env.test.js` | **4 pass / 0 fail / 0 skipped**, exit 0 (w176 per-execution environment isolation: allow-list policy, scrubbed spawn env, shared-B owner sentinel isolation, scheduled prompt env) | 1,599.206 ms (wall 1,657 ms) |
| `node --test apps/local-runtime/test/v64-restart-recovery.test.js` | **2 tests — 1 pass / 0 fail / 1 skipped**, exit 0 (w177 static restart-recovery seams passed; real-process SIGTERM/SIGKILL E2E skipped by design, opt-in `SHALL_V64_RESTART_RECOVERY_E2E=1`) | 62.227 ms (wall 103 ms) |

**Delta total: 6 tests — 5 pass, 0 fail, 1 skipped; wall 1,760 ms (runner sum 1,661.433 ms); both exit 0 on the first attempt** (`additionalChangedScopeTotals` in the evidence).

## Owner runtime / 3995–3996 isolation

No build, verify, launcher probe or test connected to port 3995/3996 or wrote either owner profile. Owner listeners were observed read-only with `lsof -nP -iTCP:<port> -sTCP:LISTEN` before the builds (`2026-12-22T09:25:06Z`, after creating the temp base) and after tests (`2026-12-22T09:28:28Z`): **127.0.0.1:3995 PID 11836 (node)** and **127.0.0.1:3996 PID 11987 (node)**, both unchanged. Stable's default 3995 and Development's 3996 are only baked into plist/launcher metadata in the temp output; the probe's generated configs live under throwaway HOME directories in the temp base. No temp-app process remains running, no temp DMG is mounted (post-checks at 09:28:28Z: 0 hdiutil entries matching the temp base, 0 temp app processes, attach dirs empty), and `/Applications` has no Shall entry.

## Honest limits (not claimed)

- **Ad-hoc staging only.** No Developer ID, no notarization, no Gatekeeper distribution claim; `spctl --assess` rejected both apps (exit 3), as expected. Nothing installed into `/Applications`. DMGs themselves are unsigned.
- **macOS 27.0.1 (26A434) arm64 only.** Bundled Node is universal but only the arm64 slice was executed.
- **No GUI window smoke of these final artifacts.** Build self-check and this report ran `Shall --check-config` only; default `v64-package.test.js` started a separately built packaged Development runtime via the bundled Node CLI (health/stop) and passed, but the two opt-in GUI suites were skipped. Prior GUI evidence for other builds remains in `v64-stable-package-cold-2026-12-21.json` / `v64-channel-isolation-2026-12-21.json`; it is not re-proven here. The opt-in restart-recovery E2E (w177) was also skipped in default mode.
- **`vendor/cezar` is an uninitialized empty submodule** (0 bundled files); Cezar cockpit and git-worktree features in the packaged runtime remain unavailable as previously documented.
- **DMG bytes are not claimed bit-reproducible** across runs (hdiutil UUID/timestamps); one build per channel is hashed here. DMG deltas vs final-dmg10: Stable +1,335,031 bytes, Development +1,665 bytes; `hdiutil imageinfo` shows changed compressed-in-use/wasted bytes (see size note) while `hdiutil verify` passes and each mounted app tree equals its staged app exactly — chunking/compression variance, not added payload.
- **DMG is not code-signed** (`codesign --verify` reports "code object is not signed at all"); only the app bundle and its nested binaries are ad-hoc signed. `hdiutil verify` and read-only attach checks passed.
- **Build used host npm 11.12.1 and Node v24.15.0** (`/usr/local/bin`), `npm ci --omit=dev --ignore-scripts`; no dependency install scripts executed; npm cache/network assumed available.
- **Temp outputs/logs are kept only in the temp base and are not committed**; no app/DMG/manifest binaries are in git. Only the two new files in `Scope` were added.
- **Packaging scripts, host source and host build script unchanged** (hash-identical to final-dmg10 at `6c660c5`). Since `6c660c5` only bundled app runtime content and its signature/manifest stamping changed: 1 added file, 0 removed, 7 changed per channel, +13,733 bytes (added script 8,783 + changed files net 4,950); migrations stay 65.
- **Superseded prior report:** `v64-final-dmg10` at `6c660c5` is retained as history; this report reflects current `ef04174` main and adds w176 `executionEnvironment.js` + w177 restart-recovery code.
- **Default package suites** ran on the first attempt with the shell default TMPDIR: 34 tests, 32 pass, 0 fail, 2 skipped (opt-in GUI only); no `testAttempts` retry was needed.
- **Additional delta-scope suites** ran on the first attempt: 6 tests, 5 pass, 0 fail, 1 skipped (opt-in restart E2E).

## Reproduce / resume

1. From `.worktrees/worker-180-final-dmg11` at `ef04174` (branch `swarm/v64-final-dmg11`), run the two build commands and the two `--verify` commands above (fresh temp output dirs).
2. Run the four default test commands above under the shell default TMPDIR; totals 32 pass / 2 skip / 0 fail. Optionally run the two delta suites above; totals 5 pass / 1 skip / 0 fail (6 tests).
3. Inspect `reports/evidence/v64-final-dmg11-2026-12-22.json` (`artifacts.stable` / `artifacts.development`, `shared`, `tests`, `additionalChangedScopeTests`, `testAttempts`, `limits`, `ownerRuntimeIsolation`, `priorReportComparison`).
4. Outstanding (not in this scope): GUI launch smoke of these exact final temp artifacts; opt-in w177 SIGTERM/SIGKILL E2E; Developer ID signing/notarization; x86_64 execution; committing/publishing DMGs (binaries deliberately not committed). Lead should inspect and merge this branch; do not merge/push from the worker.
