# V6.4 Final DMG 8 — latest-main Stable + Development full package verification at main `95b2654`

**Status:** VERIFIED_TEST (staging, ad-hoc only) · **Date:** 2026-12-22 GST (2026-12-22 07:35–07:39 UTC) · **Branch:** `swarm/v64-final-dmg8` · **Base/commit:** `95b26545efe5cab6b1130be04b03aee841b0d2d5`
**Scope:** new `reports/evidence/v64-final-dmg8-2026-12-22.json` and this handoff only. `scripts/package-macos-dmg.sh`, `scripts/v64-package-helpers.mjs`, Swift, `app.js`, `v3-client`, tests, installed apps and owner runtime were **not** edited. Worktree was clean at `95b2654` before the builds; only the two scope files were added after verification. Nothing was merged, pushed or installed.

## Result

Both channels were packaged from the same clean commit `95b2654` in fresh temp output directories with `env -i` minimal environment: a full `.app` + UDZO DMG + `package-manifest.json` each. Both manifests re-verified explicitly with `--verify` exit 0 (JSON `"ok":true`). Independent walks of the staged apps matched the manifests exactly (files, symlinks, bytes, hashes), and both DMGs mounted read-only with app trees byte-identical to the staged apps (`hdiutil verify` VALID, attach/detach exit 0). Default package + regression suites: **34 tests — 32 pass, 0 fail, 2 skipped (opt-in GUI only)**, all on the first attempt. No packaging defect reproduced; packaging scripts, host source, host build script, launcher and bundled Node are hash-identical to final-dmg7 at `0933435`.

This report **supersedes** `reports/evidence/v64-final-dmg7-2026-12-22.json` and `docs/implementation/workstreams/v64-final-dmg7.md` (base `0933435`). Against the final-dmg7 app builds the manifest path set has **0 added files, 0 removed files, 6 changed files per channel**, and **+2,083 bytes per channel**. Changed files (same both channels): `Contents/Resources/PACKAGE-NOTICE.md`, `Contents/Resources/package-info.json`, `Contents/Resources/runtime/apps/local-runtime/src/app.js` (+724 bytes), `Contents/Resources/runtime/packages/shall-product/src/specs.js` (+1,359 bytes), `Contents/_CodeSignature/CodeDirectory`, `Contents/_CodeSignature/CodeResources`. These match the source moved between `0933435` and `95b2654` (w155 principal-aware spec APPROVE, w159 concurrency test files, docs; 19 files changed, +6,141/−60). Migration count stays **65** (`0065_v64_ownership_columns.sql` last); the symlink set is unchanged (30, same digest); `ShallHost`, launcher and bundled Node hashes are unchanged. All app/DMG/manifest/tree hashes and outer CDHashes are new per channel because the bundled runtime content and stamping changed.

> **Development DMG size note:** the Development DMG is **107,701,445** bytes vs **106,652,502** in final-dmg7 (+1,048,943) although its staged app grew only 2,083 bytes. `hdiutil imageinfo` shows near-identical compressed-in-use bytes (94,805,291 → 94,804,935) and higher `CUDIFEncoding-bytes-wasted` (11,821,981 → 12,871,219); total bytes 319,531,520 both. `hdiutil verify` passes and the mounted Development app tree equals the staged app exactly (no added payload). Recorded as hdiutil chunking/compression variance (DMG bytes are not claimed bit-reproducible), not as a packaging defect.

**Evidence:** `reports/evidence/v64-final-dmg8-2026-12-22.json` — **51,612 bytes**, SHA-256 `4d42872c99e4be901e52018931b10d899238a38bde270e84cf4f55d974912fea`, `verdict: "pass"`, `generatedAt: 2026-12-22T07:39:12.493Z`.
**Temp base kept (not committed, may disappear):** `/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v64-final-dmg8-2026-12-22.AfPatf/` (`stable/`, `development/`, `logs/`, `attach-stable/`, `attach-development/`, `probe-home-stable/`, `probe-home-development/`, `tmpbuild/`, `independent-verify.mjs`, `attach-check.mjs`, `make-evidence.mjs`, `make-evidence8.mjs`, `facts-capture.sh`).

## Commands (build-time, minimal env)

```bash
env -i HOME=/Users/shall PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin \
  TMPDIR=/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v64-final-dmg8-2026-12-22.AfPatf/tmpbuild LANG=en_US.UTF-8 \
  /bin/bash scripts/package-macos-dmg.sh --channel stable --output /var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v64-final-dmg8-2026-12-22.AfPatf/stable

env -i HOME=/Users/shall PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin \
  TMPDIR=/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v64-final-dmg8-2026-12-22.AfPatf/tmpbuild LANG=en_US.UTF-8 \
  /bin/bash scripts/package-macos-dmg.sh --channel development --output /var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v64-final-dmg8-2026-12-22.AfPatf/development

env -i HOME=/Users/shall PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin \
  TMPDIR=/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v64-final-dmg8-2026-12-22.AfPatf/tmpbuild LANG=en_US.UTF-8 \
  /bin/bash scripts/package-macos-dmg.sh --verify <temp-base>/<channel>/package-manifest.json
```

`env -i` was used (no ambient `PORT`/`SHALL_*`/other variables). `HOME` was kept only for npm cache/git tooling; the packager's launcher self-check uses a throwaway probe HOME inside its own work dir. No app window was launched and nothing connected to 3995/3996 or wrote either owner profile. Builds ran from the assigned worktree at `95b2654`; `git status` was empty before the builds (only tracked revision `95b2654`) and showed only the two new scope files after them.

## Artifacts (one build per channel, from `95b2654`)

| | Stable | Development |
|---|---|---|
| App | `Shall Control Center.app` | `Shall Control Center Dev.app` |
| Bundle ID | `com.shall.controlcenter.personal` | `com.shall.controlcenter.dev` |
| Channel / profile | `stable` / `shall-control-center` | `development` / `shall-control-center-dev` |
| Default port (plist/launcher) | **3995** | **3996** |
| Version / build | `3.1.0` / `301` | `3.1.0` / `301` |
| App files / symlinks | **1,447 / 30** | **1,447 / 30** |
| App total bytes | **269,292,812** | **269,292,852** |
| App tree SHA-256 | `d7177ea74cdfa760cd83f2d35765574c80959b5916ab163dbfa478551630a2ee` | `d2c532cb56581842e08fbc0e846f7df3366ffbd9af3c13ca0f1702f3952ab754` |
| Symlinks SHA-256 (both) | `2014bf518c857db335c0797b4a351359ab0507a234c980b527ff034f1d839547` | same |
| DMG file | `Shall-Control-Center-3.1.0.dmg` | `Shall-Control-Center-Dev-3.1.0.dmg` |
| DMG size / SHA-256 | **106,652,769** / `ebd18f7db5c0ad4913739de3e71f514da09089787061b085c21d5e82dd937cc7` | **107,701,445** / `1f7149c285e743d2e87a068cc99170eaff5007473dde39f4b19a7d54fc44dc42` |
| Manifest size / SHA-256 | **322,155** / `0c2d2f1979134f6259f66714ef8d84c061b6bddb9c89dce8b5b2f8a050151ab9` | **322,166** / `261baff3fb8cb620ba19fcfdbf08ac81e05a5e83c1e0b0017aae820bc37b0678` |
| Manifest `generatedAt` | `2026-12-22T07:35:39.053Z` | `2026-12-22T07:36:08.070Z` |
| Build exit / time, manifest `--verify` | 0 / 31,137 ms; exit 0, 1,087 ms | 0 / 26,926 ms; exit 0, 533 ms |
| Bundled Node | **v24.15.0**, `darwin arm64` executed; binary universal **x86_64 + arm64** | same |
| Node SHA-256 | `ee9769a4925b98eeedb8b971d6d20a366ef4dc4a6b650c1cc4251a8ed1098ce8` | same |
| `ShallHost` SHA-256 | `808b03d1dc1fe9eb69589d8d4de778c4313141ca597859e6ea2398599e16979f` | `103da895499ed6a8c1436f79994ad4e065f6501ea5d2ff88fd67225e870d0e7c` |
| Launcher `Shall` SHA-256 | `5f17817be73abb8993ff08b3d479e280ffc605c224ee7d431eb336e93631a8df` | `5e75aff089d124c15e489fa6dc930cc0143dbac3d7355fadbf9db6bca5285cac` |
| Outer app CDHash | `588f9e0dab005501ca85c6c63f29fb95a46fa70d` | `dadfea3ff5de222a063cbc62b3e0430db1ca23ee` |
| `packageInfoSha256` (manifest input) | `3a62048b1edd56524c5dec2490512d2bb3bf98d8e298447d2947f545ecd4aa45` | `930809a2266451032582f96b74598c94568fcc379c226104a20c7027db926e72` |

`app tree SHA-256` = SHA-256 over the independent walk's file lines `<fileSha256>  <path relative to .app root>\n` in walk order (same walker/order as the manifest and the prior final-dmg reports); `symlinks SHA-256` = same for lines `<linkPath> -> <target>\n`. An independent walk of each staged app produced exactly the same file/symlink lists as the manifest, and the manifest-derived digest equals the disk digest.

Both channels' embedded `package-info.json` records `sourceCommit: 95b26545efe5cab6b1130be04b03aee841b0d2d5`, `sourceBranch: swarm/v64-final-dmg8`, `sourceTrackedDirty: false`, `staging: true`, `signing: "ad-hoc"`, `notarized: false`, `developerId: false`. Input hashes in both manifests: host Swift source `c5aede11…4316`, host build script `fe601927…3108`, package script `2cd30aaf…b7756`, helpers `0b25866c…8d69d`, package-lock `1eeb40ac…2eaa8` — all unchanged since final-dmg7 at `0933435`; `packageInfoSha256` differs per channel (see table). Sizes vs final-dmg7: DMG Stable 106,651,430 -> 106,652,769; Development 106,652,502 -> 107,701,445 (see size note above). App totals vs final-dmg7: Stable 269,290,729 -> 269,292,812 (+2,083); Development 269,290,769 -> 269,292,852 (+2,083). DMG bytes are not claimed bit-reproducible across runs.

### Manifest verification block (both channels)

`plistLint: true`, `codesignVerified: true`, `noPersonalData: true`, `structureMissing: []`, `dmgHdiutilVerify: true`, `dmgAttachCheck: true`; `bundleId` = channel id. All boolean verification flags true (`structure.verificationFlagsAllTrue: true`). Explicit `--verify` runs after the builds returned exit 0 with JSON `{"ok":true,"appFiles":1447,"symlinks":30,"totalBytes":…,"plistLint":true,"codesignVerified":true,"dmg":{…}}` matching the manifest + DMG hashes above. The packaging script also re-hashes its own finished output via the same verify code path at the end of each build.

## Structure, plist, signing

- **Structure:** all 20 required entries present (the helper's `verifyAppStructure` list has 20 entries; `requiredEntriesAllPresentOnDisk: true`), `structureMissing: []`; **65 SQL migrations (equals repo count 65)**, 28 `@shall/*` workspace symlinks pointing inside the bundle, bundled `hono` / `@hono/node-server` / `@shall/shall-store`, Arabic font, brand assets, game reference dist. No workspace `test(s)` paths, no `runtime-config` / `cli-profile-config` / `.env` / `.sqlite` / `.db` / `.pem` / `.key` / `.git` inside either bundle. Independent payload scan: **0** forbidden-path matches, **0** traversal entries, **0** home/source-path content hits (also `grep -a -r -l` over every staged file incl. the 241 MB node binary: 0 files per channel), **0** dangling/escaping symlinks, no DB/env/runtime-config files. `noPersonalData: true`, `hasPrebakedRuntimeConfig: false`. `vendor/cezar` has 0 bundled files (uninitialized submodule). Note: the generator's `structure.hasBundledHono` boolean is `false` in this report (as in final-dmg5/6/7) because it checks `@shall/shall-store/package.json` as a *file* entry, while workspace `@shall/*` packages are symlinks; `hono/package.json` and `@hono/node-server/package.json` are file entries and the `@shall/shall-store` symlink exists (28 workspace symlinks).
- **Plist (both, 21 keys each; `plutil -lint` OK):** `CFBundleExecutable=Shall`, `CFBundlePackageType=APPL`, `CFBundleShortVersionString=3.1.0`, `CFBundleVersion=301`, `LSMinimumSystemVersion=13.0`, `NSHighResolutionCapable=true`, `LSUIElement=false`, `NSPrincipalClass=NSApplication`, `NSAppTransportSecurity` allows local networking and insecure HTTP for `127.0.0.1`/`localhost`. Channel keys differ:
  - Stable: `CFBundleIdentifier=com.shall.controlcenter.personal`, `CFBundleName`/`CFBundleDisplayName=Shall Control Center`, `ShallChannel=stable`, `ShallProfileName=shall-control-center`, `ShallDefaultPort=3995`, `ShallBundledNodeVersion=v24.15.0`.
  - Development: `com.shall.controlcenter.dev`, `Shall Control Center Dev`, `development`, `shall-control-center-dev`, `3996`, `v24.15.0`.
- **Signing:** outer app, nested `ShallHost` and nested `Helpers/node` are all **ad-hoc** — `CodeDirectory flags=0x2(adhoc)`, `Signature=adhoc`, `TeamIdentifier=not set`. Outer identifiers are the channel ids; outer CDHash `588f9e0dab005501ca85c6c63f29fb95a46fa70d` (Stable) / `dadfea3ff5de222a063cbc62b3e0430db1ca23ee` (Development); sealed resources files 1,471 each. `codesign --verify --deep --strict --verbose=4` exit 0 for both apps ("valid on disk", "satisfies its Designated Requirement"). `ShallHost` is Mach-O thin arm64 (CDHash `bd78473f…` stable / `cadffc81…` dev); Node is Mach-O universal x86_64+arm64 (CDHash `5bcdbde6…`). Entitlements: none emitted. **DMG: unsigned** (`codesign --verify <dmg>` exit 1, "code object is not signed at all"); `hdiutil verify` passes; `hdiutil imageinfo` → `Format: UDZO`.
- **Gatekeeper limit recorded:** `/usr/sbin/spctl --assess --type execute` on each app returns exit 3 / **rejected** — expected for an ad-hoc, non-notarized staging build; not a release and not a pass criterion.

## Bundled Node and throwaway-HOME launcher probe

`Contents/Helpers/node --version` → `v24.15.0`, `process.platform=darwin`, `process.arch=arm64`; `lipo -archs` → `x86_64 arm64`. Only the arm64 slice was executed.

For each built app, `Contents/MacOS/Shall` was invoked with a **throwaway HOME** under the temp base (`<temp-base>/probe-home-<channel>`) and `env -i HOME=… PATH=/usr/bin:/bin:/usr/sbin:/sbin TMPDIR=<temp-base>/tmpbuild LANG=en_US.UTF-8`:

- `--print-config` exit 0 → `<HOME>/Library/Application Support/<profile>/runtime-config` (Stable `shall-control-center`, Development `shall-control-center-dev`; printed path equals expected); config mode `0600`, `cli-profile-config` mode `0600`, profile dir `0700`; `cli-profile-config` also written; stderr empty.
- `--check-config` exit 0 → `configuration ok`, `port=3995` (Stable) / `port=3996` (Development); config `SHALL_ROOT` / `SHALL_NODE_BIN` point inside its own staged app; log path inside its throwaway HOME. No window opened, no runtime started, owner profiles untouched.

## Independent DMG attach check (no launch)

For each DMG: `hdiutil attach -nobrowse -noautoopen -readonly -mountpoint <temp-mount> …` exit 0, root holds `<app>` and `Applications -> /Applications` (exact), mounted plist identity matches the channel, and an independent tree hash of the **mounted app equals the staged app** (files/symlinks/bytes/tree SHA exactly; file list and symlink list both equal). `ShallHost`, launcher, `node` and `package-info.json` `cmp`-identical. `hdiutil detach` exit 0; mount dirs empty afterwards; no temp image remains attached and `hdiutil info` has 0 entries matching the temp base. Stable attach 254 ms / detach 143 ms; Development attach 229 ms / detach 127 ms; `hdiutil imageinfo` → `Format: UDZO`.

## Default package tests + regression (run after the artifact builds)

| Command | Result | Runner duration |
|---|---|---|
| `node --test apps/local-runtime/test/v64-package.test.js` | **6 pass / 0 fail / 0 skipped**, exit 0 (includes Development app+DMG build, start via bundled Node on isolated free port, health, stop; Stable staging build `--no-dmg`) | 44,848.636375 ms (wall 44,947 ms) |
| `node --test apps/local-runtime/test/v64-stable-package-cold.test.js` | **1 pass / 0 fail / 1 skipped**, exit 0 — launcher HOME contract passed; GUI cold-launch skipped by design (`SHALL_V64_COLD_GUI=1` opt-in) | 54.222375 ms (wall 111 ms) |
| `node --test apps/local-runtime/test/v64-channel-isolation.test.js` | **2 pass / 0 fail / 1 skipped**, exit 0 — launcher channel-isolation contract and owner-log leak check passed; two-GUI-app test skipped by design (`SHALL_V64_CHANNEL_ISOLATION=1` opt-in) | 64.118417 ms (wall 111 ms) |
| `node --test apps/local-runtime/test/v63-installer.test.js apps/local-runtime/test/v63-native-host-static.test.js apps/local-runtime/test/v63-runtime-profile.test.js` | **23 pass / 0 fail / 0 skipped**, exit 0 (regression) | 5,263.125958 ms (wall 5,307 ms) |

**Total: 34 tests — 32 pass, 0 fail, 2 skipped (opt-in GUI only); wall 50,476 ms (sum runner duration 50,230.103125 ms).** All four commands exited 0 on the first attempt under the shell ambient env (`TMPDIR=/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/`, `LANG=C.UTF-8`); `testAttempts` is `[]` (no retry needed). The tests use their own temp dirs/HOME and free ports; `v64-package.test.js` starts only a packaged Development runtime in a temp HOME and never connects to 3995 or 3996.

**Additional changed-scope tests at `95b2654` (not counted in the 34-test default set):** `node --test apps/local-runtime/test/v64-spec-approval.test.js` 3/3 pass (wall 1,569 ms); `node --test packages/shall-product/test/specs.test.js` 4/4 pass (wall 425 ms); `node --test apps/local-runtime/test/v65-concurrency-stress.test.js` 16/16 pass (wall 5,480 ms). **Total 23 tests — 23 pass, 0 fail, 0 skipped**; exit 0 on first attempt; `additionalChangedScopeTotals` in the evidence (wall 7,474 ms, runner 7,338.685917 ms).

## Owner runtime / 3995–3996 isolation

No build, verify, launcher probe or test connected to port 3995/3996 or wrote either owner profile. Owner listeners were observed read-only with `lsof -nP -iTCP:<port> -sTCP:LISTEN` before the builds (`2026-12-22T07:34:54Z`, immediately before the temp base was created at `07:35:01Z`) and after tests (`2026-12-22T07:38:23Z`): **127.0.0.1:3995 PID 56832 (node)** and **127.0.0.1:3996 PID 56976 (node)**, both unchanged. Stable's default 3995 and Development's 3996 are only baked into plist/launcher metadata in the temp output; the probe's generated configs live under throwaway HOME directories in the temp base. No temp-app process remains running, no temp DMG is mounted, and `/Applications` has no Shall entry.

## Honest limits (not claimed)

- **Ad-hoc staging only.** No Developer ID, no notarization, no Gatekeeper distribution claim; `spctl --assess` rejected both apps (exit 3), as expected. Nothing installed into `/Applications`. DMGs themselves are unsigned.
- **macOS 27.0.1 (26A434) arm64 only.** Bundled Node is universal but only the arm64 slice was executed.
- **No GUI window smoke of these final artifacts.** Build self-check and this report ran `Shall --check-config` only; default `v64-package.test.js` started a separately built packaged Development runtime via the bundled Node CLI (health/stop) and passed, but the two opt-in GUI suites were skipped. Prior GUI evidence for other builds remains in `v64-stable-package-cold-2026-12-21.json` / `v64-channel-isolation-2026-12-21.json`; it is not re-proven here.
- **`vendor/cezar` is an uninitialized empty submodule** (0 bundled files); Cezar cockpit and git-worktree features in the packaged runtime remain unavailable as previously documented.
- **DMG bytes are not claimed bit-reproducible** across runs (hdiutil UUID/timestamps); one build per channel is hashed here. The Development DMG's +1,048,943-byte size delta vs final-dmg7 is hdiutil compression/chunking variance (same compressed-in-use bytes, identical mounted app tree, `hdiutil verify` passes), not added payload.
- **Build used host npm 11.12.1 and Node v24.15.0** (`/usr/local/bin`), `npm ci --omit=dev --ignore-scripts`; no dependency install scripts executed; npm cache/network assumed available.
- **Temp outputs/logs are kept only in the temp base and are not committed**; no app/DMG/manifest binaries are in git. Only the two new files in `Scope` were added.
- **Packaging scripts, host source and host build script unchanged** (hash-identical to final-dmg7 at `0933435`). Since `0933435` only bundled app runtime content changed: 0 added files, 0 removed, 6 changed per channel, +2,083 bytes; migrations stay 65.
- **Superseded prior report:** `v64-final-dmg7` at `0933435` is retained as history; this report reflects current `95b2654` main.

## Reproduce / resume

1. From `.worktrees/worker-162-final-dmg8` at `95b2654` (branch `swarm/v64-final-dmg8`), run the two build commands and the two `--verify` commands above (fresh temp output dirs).
2. Run the four test commands above under the shell default TMPDIR; totals 32 pass / 2 skip / 0 fail. Optionally run the three changed-scope suites above; totals 23/23 pass.
3. Inspect `reports/evidence/v64-final-dmg8-2026-12-22.json` (`artifacts.stable` / `artifacts.development`, `shared`, `tests`, `additionalChangedScopeTests`, `testAttempts`, `limits`, `ownerRuntimeIsolation`, `priorReportComparison`).
4. Outstanding (not in this scope): GUI launch smoke of these exact final temp artifacts; Developer ID signing/notarization; x86_64 execution; committing/publishing DMGs (binaries deliberately not committed). Lead should inspect and merge this branch; do not merge/push from the worker.
