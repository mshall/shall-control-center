# V6.4 Final DMG 14 — latest-main Stable + Development full package verification at main `c3dc762`

**Status:** VERIFIED_TEST (staging, ad-hoc only) · **Date:** 2026-12-22 GST (2026-12-22 10:59–11:03 UTC) · **Branch:** `swarm/v64-final-dmg14` · **Base/commit:** `c3dc762b1a0da5373586a69d6d5680632bd1e675`
**Timeline:** tree `tree-4f4d64d567ae884a` · task `v64-final-dmg14`.
**Scope:** new `reports/evidence/v64-final-dmg14-2026-12-22.json` and this handoff only. `scripts/package-macos-dmg.sh`, `scripts/v64-package-helpers.mjs`, Swift, `app.js`, `v3-client.js`, `memory.js`, `templates.js`, tests, installed apps and owner runtime were **not** edited by this worker. The worktree was clean at `c3dc762` before the builds; only the two scope files were added after verification. Nothing was merged, pushed or installed.

## Result

Both channels were packaged from the same clean commit `c3dc762` in fresh temp output directories with an `env -i` minimal environment: a full `.app` + UDZO DMG + `package-manifest.json` each. Both manifests re-verified explicitly with `--verify` exit 0 (JSON `"ok":true`). Independent walks of the staged apps matched the manifests exactly (files, symlinks, bytes, hashes), and both DMGs mounted read-only with app trees byte-identical to the staged apps (`hdiutil verify` VALID, attach/detach exit 0). Default package + regression suites: **34 tests — 32 pass, 0 fail, 2 skipped (opt-in GUI only)**, all on the first attempt. Additional changed-scope suites for the w189 v3-client `draftPendingKey` delta: **49 tests — 49 pass, 0 fail, 0 skipped**, all on the first attempt (includes the opt-in real-Chromium `v65-draft-live-e2e` E2E, 1 pass). No packaging defect reproduced.

This report **supersedes** `reports/evidence/v64-final-dmg13-2026-12-22.json` and `docs/implementation/workstreams/v64-final-dmg13.md` (base `35dc24f01eac0f0890257155016d6270c455a051`). Against final-dmg13 app builds the manifest path set has **0 added files, 0 removed files, 5 changed files per channel**, and **+633 bytes per channel** (app files 1,450 → 1,450). Changed files (same both channels): `Contents/Resources/PACKAGE-NOTICE.md`, `Contents/Resources/package-info.json`, `Contents/Resources/runtime/apps/local-runtime/src/v3-client.js`, `Contents/_CodeSignature/CodeDirectory`, `Contents/_CodeSignature/CodeResources`. These match the source moved between `35dc24f` and `c3dc762`: w189's `draftPendingKey` composer-debounce guard in `v3-client.js` (plus the regenerated commit-stamped notice/info/seal). Migration count remains **66** (unchanged) with head **`0066_v64_template_ownership.sql`**; the symlink set is unchanged (30, same digest); `ShallHost`, launcher and bundled Node hashes are unchanged. All app/DMG/manifest/tree hashes and outer CDHashes are new per channel because the bundled runtime content and stamping changed.

> **DMG size note:** the Stable DMG is **101,774,137** bytes vs **106,462,612** in final-dmg13 (−4,688,475), and Development is **101,772,113** bytes vs **107,461,318** (−5,689,205), while both staged apps grew 633 bytes each. `hdiutil imageinfo` shows compressed-in-use Stable 94,833,155 → 94,840,718, wasted 11,604,407 → 6,908,426; Development compressed-in-use 94,831,764 → 94,832,130, wasted 12,604,263 → 6,914,990; total bytes 319,639,552 → 319,639,552. `hdiutil verify` passes and both mounted app trees equal their staged apps exactly (no added payload). Recorded as hdiutil chunking/compression variance (DMG bytes are not claimed bit-reproducible), not as a packaging defect.

**Evidence:** `reports/evidence/v64-final-dmg14-2026-12-22.json` — **55,656 bytes**, SHA-256 `29085cb5b98863ebbc577569548a9a817dc8e311b094b71f1f8cfe47a1d26204`, `verdict: "pass"`, `generatedAt: 2026-12-22T11:03:38.977Z`.
**Temp base kept (not committed, may disappear):** `/private/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v64-final-dmg14-2026-12-22.dktRYB/` (realpath; `stable/`, `development/`, `logs/`, `attach-stable/`, `attach-development/`, `probe-home-stable/`, `probe-home-development/`, `tmpbuild/`, `screenshots-w189/`, `independent-verify.mjs`, `attach-check.mjs`, `facts-capture.sh`, `run-timed.sh`, `make-evidence14.mjs`).

## Commands (build-time, minimal env)

```bash
env -i HOME=/Users/shall PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin \
  TMPDIR=/private/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v64-final-dmg14-2026-12-22.dktRYB/tmpbuild LANG=en_US.UTF-8 \
  /bin/bash scripts/package-macos-dmg.sh --channel stable --output /private/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v64-final-dmg14-2026-12-22.dktRYB/stable

env -i HOME=/Users/shall PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin \
  TMPDIR=/private/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v64-final-dmg14-2026-12-22.dktRYB/tmpbuild LANG=en_US.UTF-8 \
  /bin/bash scripts/package-macos-dmg.sh --channel development --output /private/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v64-final-dmg14-2026-12-22.dktRYB/development

env -i HOME=/Users/shall PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin \
  TMPDIR=/private/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v64-final-dmg14-2026-12-22.dktRYB/tmpbuild LANG=en_US.UTF-8 \
  /bin/bash scripts/package-macos-dmg.sh --verify /private/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v64-final-dmg14-2026-12-22.dktRYB/<channel>/package-manifest.json
```

`env -i` was used (no ambient `PORT`/`SHALL_*`/other variables). `HOME` was kept only for npm cache/git tooling; the packager's launcher self-check uses a throwaway probe HOME inside its own work dir. No app window was launched and nothing connected to 3995/3996 or wrote either owner profile. Builds ran from the assigned worktree at `c3dc762`; `git status` was empty before the builds (only the tracked revision `c3dc762`) and showed only the two new scope files after them.

## Artifacts (one build per channel, from `c3dc762`)

| | Stable | Development |
|---|---|---|
| App | `Shall Control Center.app` | `Shall Control Center Dev.app` |
| Bundle ID | `com.shall.controlcenter.personal` | `com.shall.controlcenter.dev` |
| Channel / profile | `stable` / `shall-control-center` | `development` / `shall-control-center-dev` |
| Default port (plist/launcher) | **3995** | **3996** |
| Version / build | `3.1.0` / `301` | `3.1.0` / `301` |
| App files / symlinks | **1,450 / 30** | **1,450 / 30** |
| App total bytes | **269,384,442** | **269,384,482** |
| App tree SHA-256 | `161c569773d80bb717ad2805318fb791bd5e3aeeab749addae13bb289301916c` | `d62892f90a45c43bee4124035f5438efdc873f6fa8434e7908734dcdaa84a1ba` |
| Symlinks SHA-256 (both) | `2014bf518c857db335c0797b4a351359ab0507a234c980b527ff034f1d839547` | same |
| DMG file | `Shall-Control-Center-3.1.0.dmg` | `Shall-Control-Center-Dev-3.1.0.dmg` |
| DMG size / SHA-256 | **101,774,137** / `c7d7afb2461de800a5d2a4a5684f553f2ce0550e2b450b4b88173c7efb4af07f` | **101,772,113** / `bd5dd0d1b7a4e6be2600da86825556b7a85747961a6580a866c8bc611e6cd3a0` |
| Manifest size / SHA-256 | **322,818** / `e8d094ea120a7975bf6d2615d173b9e78b05b522ed13e476c70da5d5507ac042` | **322,829** / `370a07308ad6d7cdc6db27dc1551b70663a5bc8a3a3280faf8a5b32897822184` |
| Manifest `generatedAt` | `2026-12-22T10:59:51.369Z` | `2026-12-22T11:00:21.044Z` |
| Build exit / time, manifest `--verify` | 0 / 41,565 ms; exit 0, 1,153 ms | 0 / 28,040 ms; exit 0, 501 ms |
| Bundled Node | **v24.15.0**, `darwin arm64` executed; binary universal **x86_64 + arm64** | same |
| Node SHA-256 | `ee9769a4925b98eeedb8b971d6d20a366ef4dc4a6b650c1cc4251a8ed1098ce8` | same |
| `ShallHost` SHA-256 | `808b03d1dc1fe9eb69589d8d4de778c4313141ca597859e6ea2398599e16979f` | `103da895499ed6a8c1436f79994ad4e065f6501ea5d2ff88fd67225e870d0e7c` |
| Launcher `Shall` SHA-256 | `5f17817be73abb8993ff08b3d479e280ffc605c224ee7d431eb336e93631a8df` | `5e75aff089d124c15e489fa6dc930cc0143dbac3d7355fadbf9db6bca5285cac` |
| Outer app CDHash | `624b128024d7d7e5e05f9b53495ed027c24e4ed3` | `718a435a0051daaa9d66a32dbe35f87a8c663aa1` |
| `packageInfoSha256` (manifest input) | `36ea3a2bf82829b1cb2e36fc43aa3613194093b87857a27c475e9b95374243a8` | `ea2ccead12e5919be2556c3f34a416047d13caa47375e34fefadbabdf68bfb61` |

`app tree SHA-256` = SHA-256 over the independent walk's file lines `<fileSha256>  <path relative to .app root>\n` in walk order (same walker/order as the manifest and the prior final-dmg reports); `symlinks SHA-256` = same for lines `<linkPath> -> <target>\n`. An independent walk of each staged app produced exactly the same file/symlink lists as the manifest, and the manifest-derived digest equals the disk digest.

Both channels' embedded `package-info.json` records `sourceCommit: c3dc762b1a0da5373586a69d6d5680632bd1e675`, `sourceBranch: swarm/v64-final-dmg14`, `sourceTrackedDirty: false`, `staging: true`, `signing: "ad-hoc"`, `notarized: false`, `developerId: false`. Input hashes in both manifests: host Swift source `c5aede11…cb4316`, host build script `fe601927…03108`, package script `2cd30aaf…b7756`, helpers `0b25866c…8d69d`, package-lock `1eeb40ac…2eaa8` — all unchanged since final-dmg13 at `35dc24f`; `packageInfoSha256` differs per channel (see table). Delta vs final-dmg13: 0 added, 0 removed, 5 changed per channel (+633 total bytes per channel; app files 1,450 → 1,450); migrations 66 → 66 with head `0066_v64_template_ownership.sql`. DMG deltas: Stable −4,688,475 bytes, Development −5,689,205 bytes (see size note above).

### Manifest verification block (both channels)

`plistLint: true`, `codesignVerified: true`, `noPersonalData: true`, `structureMissing: []`, `dmgHdiutilVerify: true`, `dmgAttachCheck: true`; `bundleId` = channel id. All boolean verification flags true (`structure.verificationFlagsAllTrue: true`). Explicit `--verify` runs after the builds returned exit 0 with JSON `{"ok":true,"appFiles":1450,"symlinks":30,"totalBytes":269384442|269384482,"plistLint":true,"codesignVerified":true,"dmg":{…}}` matching the manifest + DMG hashes above. The packaging script also re-hashes its own finished output via the same verify code path at the end of each build.

## Structure, plist, signing

- **Structure:** all 20 required entries present (the helper's `verifyAppStructure` list has 20 entries; `requiredEntriesAllPresentOnDisk: true`), `structureMissing: []`; **66 SQL migrations (equals repo count 66; bundled migration filename list equals repo list)**, head **`0066_v64_template_ownership.sql`**; 28 `@shall/*` workspace symlinks pointing inside the bundle, bundled `hono` / `@hono/node-server` package files plus the `@shall/shall-store` workspace symlink, Arabic font, brand assets, game reference dist. No workspace `test(s)` paths, no `runtime-config` / `cli-profile-config` / `.env` / `.sqlite` / `.db` / `.pem` / `.key` / `.git` inside either bundle. Independent payload scan: **0** forbidden-path matches, **0** traversal entries, **0** home/source-path content hits (also `grep -a -r -l` over every staged file incl. the ~241 MB node binary: 0 files per channel), **0** dangling/escaping symlinks, no DB/env/runtime-config files. `noPersonalData: true`, `hasPrebakedRuntimeConfig: false`. `vendor/cezar` has 0 bundled files (uninitialized submodule). Note: `structure.hasBundledHono` is `true` (hono and @hono/node-server are file entries; @shall/shall-store is a workspace symlink). New in this delta: the w189 `draftPendingKey` source change is present in both bundles (`Contents/Resources/runtime/apps/local-runtime/src/v3-client.js`); no files were added or removed.
- **Plist (both, 21 keys each; `plutil -lint` OK):** `CFBundleExecutable=Shall`, `CFBundlePackageType=APPL`, `CFBundleShortVersionString=3.1.0`, `CFBundleVersion=301`, `LSMinimumSystemVersion=13.0`, `NSHighResolutionCapable=true`, `LSUIElement=false`, `NSPrincipalClass=NSApplication`, `NSAppTransportSecurity` allows local networking and insecure HTTP for `127.0.0.1`/`localhost`. Channel keys differ:
  - Stable: `CFBundleIdentifier=com.shall.controlcenter.personal`, `CFBundleName`/`CFBundleDisplayName=Shall Control Center`, `ShallChannel=stable`, `ShallProfileName=shall-control-center`, `ShallDefaultPort=3995`, `ShallBundledNodeVersion=v24.15.0`.
  - Development: `com.shall.controlcenter.dev`, `Shall Control Center Dev`, `development`, `shall-control-center-dev`, `3996`, `v24.15.0`.
- **Signing:** outer app, nested `ShallHost` and nested `Helpers/node` are all **ad-hoc** — `CodeDirectory flags=0x2(adhoc)`, `Signature=adhoc`, `TeamIdentifier=not set`. Outer identifiers are the channel ids; outer CDHash `624b128024d7d7e5e05f9b53495ed027c24e4ed3` (Stable) / `718a435a0051daaa9d66a32dbe35f87a8c663aa1` (Development); sealed resources files 1,474 each; `Info.plist entries=21`. `codesign --verify --deep --strict --verbose=4` exit 0 for both apps ("valid on disk", "satisfies its Designated Requirement"). `ShallHost` is Mach-O thin arm64 (CDHash `bd78473f…` stable / `cadffc81…` dev); Node is Mach-O universal x86_64+arm64 (CDHash `5bcdbde6…`). Entitlements: none emitted. **DMG: unsigned** (`codesign --verify <dmg>` exit 1, "code object is not signed at all"); `hdiutil verify` passes; `hdiutil imageinfo` → `Format: UDZO`.
- **Gatekeeper limit recorded:** `/usr/sbin/spctl --assess --type execute` on each app returns exit 3 / **rejected** — expected for an ad-hoc, non-notarized staging build; not a release and not a pass criterion.

## Bundled Node and throwaway-HOME launcher probe

`Contents/Helpers/node --version` → `v24.15.0`, `process.platform=darwin`, `process.arch=arm64`; `lipo -archs` → `x86_64 arm64`. Only the arm64 slice was executed.

For each built app, `Contents/MacOS/Shall` was invoked with a **throwaway HOME** under the temp base (`<temp-base>/probe-home-<channel>`) and `env -i HOME=… PATH=/usr/bin:/bin:/usr/sbin:/sbin TMPDIR=<temp-base>/tmpbuild LANG=en_US.UTF-8`:

- `--print-config` exit 0 → `<HOME>/Library/Application Support/<profile>/runtime-config` (Stable `shall-control-center`, Development `shall-control-center-dev`; printed path equals expected); config mode `0600`, `cli-profile-config` mode `0600`, profile dir `0700`; `cli-profile-config` also written; stderr empty.
- `--check-config` exit 0 → `configuration ok`, `port=3995` (Stable) / `port=3996` (Development); config `SHALL_ROOT` / `SHALL_NODE_BIN` point inside its own staged app; log path inside its throwaway HOME. No window opened, no runtime started, owner profiles untouched.
- Probe timings: Stable --print-config 51 ms, --check-config 63 ms; Development --print-config 56 ms, --check-config 84 ms.

## Independent DMG attach check (no launch)

For each DMG: `hdiutil attach -nobrowse -noautoopen -readonly -mountpoint <temp-mount> …` exit 0, root holds `<app>` and `Applications -> /Applications` (exact), mounted plist identity matches the channel, and an independent tree hash of the **mounted app equals the staged app** (files/symlinks/bytes/tree SHA exactly; file list and symlink list both equal). `ShallHost`, launcher, `node` and `package-info.json` `cmp`-identical. `hdiutil detach` exit 0; mount dirs empty afterwards; no temp image remains attached and `hdiutil info` has 0 entries matching the temp base. Stable attach 296 ms / detach 621 ms; Development attach 237 ms / detach 302 ms; `hdiutil imageinfo` → `Format: UDZO`. Mounted tree SHA-256 equals the staged values above (Stable `161c5697…01916c`, Development `d62892f9…a84a1ba`).

## Default package tests + regression (run after the artifact builds)

| Command | Result | Runner duration |
|---|---|---|
| `node --test apps/local-runtime/test/v64-package.test.js` | **6 pass / 0 fail / 0 skipped**, exit 0 (includes Development app+DMG build, start via bundled Node on an isolated free port, health, stop; Stable staging build `--no-dmg`) | 56,600.416 ms (wall 56,675 ms) |
| `node --test apps/local-runtime/test/v64-stable-package-cold.test.js` | **2 tests — 1 pass / 0 fail / 1 skipped**, exit 0 — launcher HOME contract passed; GUI cold-launch skipped by design (`SHALL_V64_COLD_GUI=1` opt-in) | 68.002 ms (wall 128 ms) |
| `node --test apps/local-runtime/test/v64-channel-isolation.test.js` | **3 tests — 2 pass / 0 fail / 1 skipped**, exit 0 — launcher channel-isolation contract and owner-log leak check passed; two-GUI-app test skipped by design (`SHALL_V64_CHANNEL_ISOLATION=1` opt-in) | 83.412 ms (wall 139 ms) |
| `node --test apps/local-runtime/test/v63-installer.test.js apps/local-runtime/test/v63-native-host-static.test.js apps/local-runtime/test/v63-runtime-profile.test.js` | **23 pass / 0 fail / 0 skipped**, exit 0 (regression) | 6,894.325 ms (wall 6,957 ms) |

**Total: 34 tests — 32 pass, 0 fail, 2 skipped (opt-in GUI only); wall 63,899 ms (sum runner duration 63,646.154918 ms).** All four commands exited 0 on the first attempt under the shell ambient env (`TMPDIR=/var/folders/67/.../T/`, `LANG=C.UTF-8`); `testAttempts` is `[]` (no retry needed). The tests use their own temp dirs/HOME and free ports; `v64-package.test.js` starts only a packaged Development runtime in a temp HOME and never connects to 3995 or 3996.

**Additional changed-scope tests at `c3dc762` (not counted in the 34-test default set; cover the w189 `v3-client.js` `draftPendingKey` delta):**

| Command | Result | Runner duration |
|---|---|---|
| `SHALL_V65_DRAFT_LIVE_E2E=1 SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core node --test --test-reporter=spec apps/local-runtime/test/v65-draft-live-e2e.test.js` | **1 pass / 0 fail / 0 skipped**, exit 0 — real Chromium + loopback IdP + deterministic worker: in-progress composer typing survives a poll-triggered `restoreDraft`; 183-char draft restored across tabs/queue/goal/409/send/delete/reload; transcript Queued→Running→Completed; 23 screenshots written to temp only | 18,902.124 ms (wall 18,945 ms) |
| `node --test --test-concurrency=1 apps/local-runtime/test/v62-nav-ui.test.js` | **15 pass / 0 fail / 0 skipped**, exit 0 (nav/draft UI VM + source-contract suite) | 98.879 ms (wall 146 ms) |
| `node --test --test-concurrency=1 apps/local-runtime/test/v65-queue-goals-ui.test.js` | **15 pass / 0 fail / 0 skipped**, exit 0 (queue/goal composer UI keeps draft-restore contract) | 143.617 ms (wall 179 ms) |
| `node --test --test-concurrency=1 apps/local-runtime/test/v64-account-ui.test.js` | **18 pass / 0 fail / 0 skipped**, exit 0 (account UI draft mirrors cleared on sign-out/switch) | 165.612 ms (wall 201 ms) |

**Delta total: 49 tests — 49 pass, 0 fail, 0 skipped; wall 19,471 ms (runner sum 19,310.231875 ms); all exit 0 on the first attempt** (`additionalChangedScopeTotals` in the evidence). The opt-in Chromium E2E used a temp-only screenshot dir and temp-only evidence file (`<temp-base>/logs/w189-live-e2e-evidence.json`); nothing was added to the repo by it.

## Owner runtime / 3995–3996 isolation

No build, verify, launcher probe or test connected to port 3995/3996 or wrote either owner profile. Owner listeners were observed read-only with `lsof -nP -iTCP:<port> -sTCP:LISTEN` before the builds (`2026-12-22T10:59:07Z`, after creating the temp base) and after tests (`2026-12-22T11:03:13Z`): **127.0.0.1:3995 PID 46525 (node)** and **127.0.0.1:3996 PID 46659 (node)**, both unchanged during this run. (The PIDs differ from the final-dmg13 snapshot's 8598/8728 because the owner listeners were restarted between the two runs; only stability within this run is claimed.) Stable's default 3995 and Development's 3996 are only baked into plist/launcher metadata in the temp output; the probe's generated configs live under throwaway HOME directories in the temp base. No temp-app process remains running, no temp DMG is mounted (post-checks at 11:03:13Z: 0 hdiutil entries matching the temp base, 0 temp app processes, attach dirs empty), and `/Applications` has no Shall entry. (`tmpbuild` retains only the npm `node-compile-cache` directory.)

## Honest limits (not claimed)

- **Ad-hoc staging only.** No Developer ID, no notarization, no Gatekeeper distribution claim; `spctl --assess` rejected both apps (exit 3), as expected. Nothing installed into `/Applications`. DMGs themselves are unsigned.
- **macOS 27.0.1 (26A434) arm64 only.** Bundled Node is universal but only the arm64 slice was executed.
- **No GUI window smoke of these final artifacts.** Build self-check and this report ran `Shall --check-config` only; default `v64-package.test.js` started a separately built packaged Development runtime via the bundled Node CLI (health/stop) and passed, but the two opt-in GUI suites were skipped. Separately, the w189 `v65-draft-live-e2e` real Chromium E2E passed against the source runtime at `c3dc762` (1 test, 183-char draft retention, 23 temp screenshots) as an additional changed-scope check — it is **not** a packaged-app GUI smoke. Prior GUI evidence for other builds remains in `v64-stable-package-cold-2026-12-21.json` / `v64-channel-isolation-2026-12-21.json`; it is not re-proven here.
- **`vendor/cezar` is an uninitialized empty submodule** (0 bundled files); Cezar cockpit and git-worktree features in the packaged runtime remain unavailable as previously documented.
- **DMG bytes are not claimed bit-reproducible** across runs (hdiutil UUID/timestamps); one build per channel is hashed here. DMG deltas vs final-dmg13: Stable −4,688,475 bytes, Development −5,689,205 bytes; `hdiutil imageinfo` shows compressed-in-use 94,833,155 → 94,840,718 (Stable) and 94,831,764 → 94,832,130 (Development) while wasted bytes dropped sharply (see size note), `hdiutil verify` passes, and each mounted app tree equals its staged app exactly — chunking/compression variance, not added payload.
- **DMG is not code-signed** (`codesign --verify` reports "code object is not signed at all"); only the app bundle and its nested binaries are ad-hoc signed. `hdiutil verify` and read-only attach checks passed.
- **Build used host npm 11.12.1 and Node v24.15.0** (`/usr/local/bin`), `npm ci --omit=dev --ignore-scripts --no-audit --no-fund`; no dependency install scripts executed; npm cache/network assumed available.
- **Temp outputs/logs are kept only in the temp base and are not committed**; no app/DMG/manifest binaries are in git. Only the two new files in `Scope` were added.
- **Packaging scripts, host source and host build script unchanged** (hash-identical to final-dmg13 at `35dc24f`). Since `35dc24f` only bundled app runtime content and its signature/manifest stamping changed: 0 added files, 0 removed, 5 changed per channel, +633 bytes (the `v3-client.js` w189 `draftPendingKey` change); migrations 66 → 66 with head `0066_v64_template_ownership.sql`.
- **Default package suites** ran on the first attempt with the shell default TMPDIR: 34 tests, 32 pass, 0 fail, 2 skipped (opt-in GUI only); no `testAttempts` retry was needed.
- **Additional changed-scope suites** ran on the first attempt: 49 tests, 49 pass, 0 fail, 0 skipped (opt-in real-Chromium w189 E2E 1 pass; v62-nav-ui 15; v65-queue-goals-ui 15; v64-account-ui 18).
- **Superseded prior report:** `v64-final-dmg13` at `35dc24f` (66 migrations, w185 memory scoping) is retained as history; this report reflects current `c3dc762` main and records the merged w189 `v3-client` `draftPendingKey` fix and the round-82 docs/evidence.

## Reproduce / resume

1. From `.worktrees/worker-191-final-dmg14` at `c3dc762` (branch `swarm/v64-final-dmg14`), run the two build commands and the two `--verify` commands above (fresh temp output dirs).
2. Run the four default test commands above under the shell default TMPDIR; totals 32 pass / 2 skip / 0 fail. Optionally run the four changed-scope suites above; totals 49 pass / 0 skip / 0 fail.
3. Inspect `reports/evidence/v64-final-dmg14-2026-12-22.json` (`artifacts.stable` / `artifacts.development`, `shared`, `tests`, `additionalChangedScopeTests`, `testAttempts`, `limits`, `ownerRuntimeIsolation`, `priorReportComparison`).
4. Outstanding (not in this scope): GUI launch smoke of these exact final temp artifacts; opt-in GUI cold/channel-isolation suites; Developer ID signing/notarization; x86_64 execution; committing/publishing DMGs (binaries deliberately not committed). Lead should inspect and merge this branch; do not merge/push from the worker.
