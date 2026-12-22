# V6.4 Final DMG 3 — latest-main Stable + Development full package verification at main `816cf38`

**Status:** VERIFIED_TEST (staging, ad-hoc only) · **Date:** 2026-12-22 GST (2026-12-22 01:03–01:06 UTC) · **Branch:** `swarm/v64-final-dmg3` · **Base/commit:** `816cf380e977ec5af737a43885de9997a7bb6b5d`
**Scope:** new `reports/evidence/v64-final-dmg3-2026-12-22.json` and this handoff only. `scripts/package-macos-dmg.sh`, `scripts/v64-package-helpers.mjs`, Swift, `app.js`, `v3-client`, tests, installed apps and owner runtime were **not** edited. Worktree was clean before the builds; only the two scope files were added after verification. Nothing was merged, pushed or installed.

## Result

Both channels were packaged from the same clean commit `816cf38` in fresh temp output directories with `env -i` minimal environment: a full `.app` + UDZO DMG + `package-manifest.json` each. Both manifests re-verified explicitly with `--verify` exit 0 (JSON `"ok":true`). Independent walks of the staged apps matched the manifests exactly (files, symlinks, bytes, hashes), and both DMGs mounted read-only with app trees byte-identical to the staged apps (`hdiutil verify` VALID, attach/detach exit 0). Default package + regression suites: **34 tests — 32 pass, 0 fail, 2 skipped (opt-in GUI only)**, all on the first attempt. No packaging defect reproduced; both packaging scripts are hash-identical to base (`2cd30aaf…b7756` / `0b25866c…8d69d`).

This report **supersedes** `reports/evidence/v64-final-dmg2-2026-12-22.json` and `docs/implementation/workstreams/v64-final-dmg2.md` (base `0562148`), after the w101/w103 code fixes merged into `816cf38`. Against the final-dmg2 app builds the manifest path set is unchanged (1,393 files, 30 symlinks, 64 migrations); six files differ per channel — `app.js`, `v3-client.js` (w101/w103 fixes), `package-info.json` (branch/commit), `PACKAGE-NOTICE.md`, `CodeDirectory`, `CodeResources`. App total bytes grew by 5,434 per channel (268,385,537 / 268,385,577 vs 268,380,103 / 268,380,143). All app/DMG/manifest hashes are new.

**Evidence:** `reports/evidence/v64-final-dmg3-2026-12-22.json` — **43,672 bytes**, SHA-256 `f0c311b1091ddfd45b65d7edc3d9450eeb5b84558f53b5d6d59a8e2d749fb9c1`, `verdict: "pass"`, `generatedAt: 2026-12-22T01:06:24.857Z`.
**Temp base kept (not committed, may disappear):** `/private/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v64-final-dmg3-2026-12-22.djrXuK/` (`stable/`, `development/`, `logs/`, `attach-*`, `probe-home-*`, `hash-tree.mjs`, `summarize.mjs`, `collect.sh`, `attach-check.sh`, `make-evidence.mjs`).

## Commands (build-time, minimal env)

```bash
env -i HOME=/Users/shall PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin \
  TMPDIR=/private/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v64-final-dmg3-2026-12-22.djrXuK/tmpbuild LANG=en_US.UTF-8 \
  /bin/bash scripts/package-macos-dmg.sh --channel stable --output /private/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v64-final-dmg3-2026-12-22.djrXuK/stable

env -i HOME=/Users/shall PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin \
  TMPDIR=/private/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v64-final-dmg3-2026-12-22.djrXuK/tmpbuild LANG=en_US.UTF-8 \
  /bin/bash scripts/package-macos-dmg.sh --channel development --output /private/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v64-final-dmg3-2026-12-22.djrXuK/development

env -i HOME=/Users/shall PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin \
  TMPDIR=/private/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v64-final-dmg3-2026-12-22.djrXuK/tmpbuild LANG=en_US.UTF-8 \
  /bin/bash scripts/package-macos-dmg.sh --verify <temp-base>/<channel>/package-manifest.json
```

`env -i` was used (no ambient `PORT`/`SHALL_*`/other variables). `HOME` was kept only for npm cache/git tooling; the packager's launcher self-check uses a throwaway probe HOME inside its own work dir. No app window was launched and nothing connected to 3995/3996 or wrote either owner profile. Builds ran from the assigned worktree at `816cf38`; `git status` was empty before the builds and showed only the two new scope files after them.

## Artifacts (one build per channel, from `816cf38`)

| | Stable | Development |
|---|---|---|
| App | `Shall Control Center.app` | `Shall Control Center Dev.app` |
| Bundle ID | `com.shall.controlcenter.personal` | `com.shall.controlcenter.dev` |
| Channel / profile | `stable` / `shall-control-center` | `development` / `shall-control-center-dev` |
| Default port (plist/launcher) | **3995** | **3996** |
| Version / build | `3.1.0` / `301` | `3.1.0` / `301` |
| App files / symlinks | **1,393 / 30** | **1,393 / 30** |
| App total bytes | **268,385,537** | **268,385,577** |
| App tree SHA-256 | `4fe70dce8353ddfb65e6eda21cf5f89b4dab63c93cd9042da56fef9f97cdd9f4` | `62ab917e96ffa155a599ad0268ba69223251b0ef2d9972c5224b888bac5dc793` |
| Symlinks SHA-256 (both) | `2014bf518c857db335c0797b4a351359ab0507a234c980b527ff034f1d839547` | same |
| DMG file | `Shall-Control-Center-3.1.0.dmg` | `Shall-Control-Center-Dev-3.1.0.dmg` |
| DMG size / SHA-256 | **107,415,068** / `6835474f6aa42964839dc21599859e0955ca48110e1b20ce32724b30c4db541e` | **107,427,362** / `5cdf448e40fff2ea4edabe2521361ead9f190b895b0e3244fff5e170265b34c8` |
| Manifest size / SHA-256 | **310,346** / `cdb5f08ce7d0b87a61abff21da582738054255566daf8fd1859fbcaa24514168` | **310,357** / `179ed5654e452a0d4e7d57011f4b72b6040db1eabe6586eb7de78086328f97e3` |
| Manifest `generatedAt` | `2026-12-22T01:04:20.050Z` | `2026-12-22T01:04:42.335Z` |
| Build exit / time, manifest `--verify` | 0 / 35,245 ms; exit 0, 724 ms | 0 / 20,569 ms; exit 0, 615 ms |
| Bundled Node | **v24.15.0**, `darwin arm64` executed; binary universal **x86_64 + arm64** | same |
| Node SHA-256 | `ee9769a4925b98eeedb8b971d6d20a366ef4dc4a6b650c1cc4251a8ed1098ce8` | same |
| `ShallHost` SHA-256 | `bd7105842d2215131a7851d7676f307c76d2329310766b0b5de3be393a0a6148` | `125fc7543299a2650f13026aae85d8ffe161f5f56a538dea4b1853bf7221b298` |
| Launcher `Shall` SHA-256 | `5f17817be73abb8993ff08b3d479e280ffc605c224ee7d431eb336e93631a8df` | `5e75aff089d124c15e489fa6dc930cc0143dbac3d7355fadbf9db6bca5285cac` |
| Outer app CDHash | `78721651cfffd83ff1c493809135ef44e33ce725` | `39ffa288c3c280a9a7195fe680ce57f817c599de` |
| `packageInfoSha256` (manifest input) | `1f3c205ada9edcae3396e59e9caf928053f25d61b329a280350aabfc901bb081` | `339276f094ae0852efe753821a5b1619f82c853c799ad164bcc06fe81a0df34a` |

`app tree SHA-256` = SHA-256 over the independent walk's file lines `<fileSha256>  <path relative to .app root>\n` in walk order (same walker as the prior final-dmg reports); `symlinks SHA-256` = same for lines `<linkPath> -> <target>\n`. An independent walk of each staged app produced exactly the same file/symlink lists as the manifest, and the manifest-derived digest equals the disk digest. The walker is at `<temp-base>/hash-tree.mjs`; comparison/scan output at `<temp-base>/logs/summary-<channel>.json`.

Both channels' embedded `package-info.json` records `sourceCommit: 816cf380e977ec5af737a43885de9997a7bb6b5d`, `sourceBranch: swarm/v64-final-dmg3`, `sourceTrackedDirty: false`, `staging: true`, `signing: "ad-hoc"`, `notarized: false`, `developerId: false`. Input hashes in both manifests: host Swift source `1dae8d55…`, host build script `fe601927…`, package script `2cd30aaf…b7756`, helpers `0b25866c…8d69d`, package-lock `35bb74bc…4b37`; `packageInfoSha256` differs per channel (see table).

### Manifest verification block (both channels)

`plistLint: true`, `codesignVerified: true`, `noPersonalData: true`, `structureMissing: []`, `dmgHdiutilVerify: true`, `dmgAttachCheck: true`; `bundleId` = channel id. All boolean verification flags true (`structure.verificationFlagsAllTrue: true`). Explicit `--verify` runs after the builds returned exit 0 with JSON `{"ok":true,…,"appFiles":1393,"symlinks":30,"plistLint":true,"codesignVerified":true,"dmg":{…}}` matching the manifest + DMG hashes above. The packaging script also re-hashes its own finished output via the same verify code path at the end of each build.

## Structure, plist, signing

- **Structure:** all 20 required entries present (`structureMissing: []`); **64 SQL migrations (equals repo count 64)**, 28 `@shall/*` workspace symlinks pointing inside the bundle, bundled `hono` / `@hono/node-server` / `@shall/shall-store`, Arabic font, brand assets, game reference dist. No workspace `test(s)` paths, no `runtime-config` / `cli-profile-config` / `.env` / `.sqlite` / `.db` / `.pem` / `.key` / `.git` inside either bundle. Independent payload scan: **0** forbidden-path matches, **0** home/source-path content hits, **0** dangling/escaping symlinks, no DB/env/runtime-config files. `noPersonalData: true`, `hasPrebakedRuntimeConfig: false`. `vendor/cezar` has 0 bundled files (uninitialized submodule).
- **Plist (both, 21 keys each; `plutil -lint` true):** `CFBundleExecutable=Shall`, `CFBundlePackageType=APPL`, `CFBundleShortVersionString=3.1.0`, `CFBundleVersion=301`, `LSMinimumSystemVersion=13.0`, `NSHighResolutionCapable=true`, `LSUIElement=false`, `NSPrincipalClass=NSApplication`, `NSAppTransportSecurity` allows local networking and insecure HTTP for `127.0.0.1`/`localhost`. Channel keys differ:
  - Stable: `CFBundleIdentifier=com.shall.controlcenter.personal`, `CFBundleName`/`CFBundleDisplayName=Shall Control Center`, `ShallChannel=stable`, `ShallProfileName=shall-control-center`, `ShallDefaultPort=3995`, `ShallBundledNodeVersion=v24.15.0`.
  - Development: `com.shall.controlcenter.dev`, `Shall Control Center Dev`, `development`, `shall-control-center-dev`, `3996`, `v24.15.0`.
- **Signing:** outer app, nested `ShallHost` and nested `Helpers/node` are all **ad-hoc** — `CodeDirectory flags=0x2(adhoc)`, `Signature=adhoc`, `TeamIdentifier=not set`. Outer identifiers are the channel ids; outer CDHash `78721651cfffd83ff1c493809135ef44e33ce725` (Stable) / `39ffa288c3c280a9a7195fe680ce57f817c599de` (Development); sealed resources files 1,417 each. `codesign --verify --deep --strict --verbose=4` exit 0 for both apps ("valid on disk", "satisfies its Designated Requirement"). `ShallHost` is Mach-O thin arm64; Node is Mach-O universal x86_64+arm64. Entitlements: none emitted. **DMG: unsigned** (`codesign --verify <dmg>` exit 1, "code object is not signed at all"); `hdiutil verify` passes.
- **Gatekeeper limit recorded:** `/usr/sbin/spctl --assess --type execute` on each app returns exit 3 / **rejected** — expected for an ad-hoc, non-notarized staging build; not a release and not a pass criterion.

## Bundled Node and throwaway-HOME launcher probe

`Contents/Helpers/node --version` → `v24.15.0`, `process.platform=darwin`, `process.arch=arm64`; `lipo -archs` → `x86_64 arm64`. Only the arm64 slice was executed.

For each built app, `Contents/MacOS/Shall` was invoked with a **throwaway HOME** under the temp base (`<temp-base>/probe-home-<channel>`) and `env -i HOME=… PATH=/usr/bin:/bin:/usr/sbin:/sbin TMPDIR=<temp-base>/tmpbuild LANG=en_US.UTF-8`:

- `--print-config` exit 0 → `<HOME>/Library/Application Support/<profile>/runtime-config` (Stable `shall-control-center`, Development `shall-control-center-dev`; printed path equals expected); config mode `0600`, profile dir `0700`; `cli-profile-config` also written.
- `--check-config` exit 0 → `configuration ok`, `port=3995` (Stable) / `port=3996` (Development); config `SHALL_ROOT` / `SHALL_NODE_BIN` point inside its own staged app. No window opened, no runtime started, owner profiles untouched.

## Independent DMG attach check (no launch)

For each DMG: `hdiutil attach -nobrowse -noautoopen -readonly -mountpoint <temp-mount> …` exit 0, root holds `<app>` and `Applications -> /Applications` (exact), mounted plist identity matches the channel, and an independent tree hash of the **mounted app equals the staged app** (files/symlinks/bytes/tree SHA exactly). `ShallHost`, launcher and `package-info.json` `cmp`-identical. `hdiutil detach` exit 0; mount dirs empty afterwards; no temp image remains attached. Stable attach 327 ms / detach 179 ms; Development attach 220 ms / detach 154 ms. `hdiutil imageinfo` → `Format: UDZO` (`UDIF read-only compressed (zlib)`).

## Default package tests + regression (run after the artifact builds)

| Command | Result | Runner duration |
|---|---|---|
| `node --test apps/local-runtime/test/v64-package.test.js` | **6 pass / 0 fail / 0 skipped**, exit 0 (includes Development app+DMG build, start via bundled Node on isolated free port, health, stop; Stable staging build `--no-dmg`) | 36,277.153584 ms (wall 36,344 ms) |
| `node --test apps/local-runtime/test/v64-stable-package-cold.test.js` | **1 pass / 0 fail / 1 skipped**, exit 0 — launcher HOME contract passed; GUI cold-launch skipped by design (`SHALL_V64_COLD_GUI=1` opt-in) | 41.282542 ms (wall 77 ms) |
| `node --test apps/local-runtime/test/v64-channel-isolation.test.js` | **2 pass / 0 fail / 1 skipped**, exit 0 — launcher channel-isolation contract and owner-log leak check passed; two-GUI-app test skipped by design (`SHALL_V64_CHANNEL_ISOLATION=1` opt-in) | 46.500791 ms (wall 82 ms) |
| `node --test apps/local-runtime/test/v63-installer.test.js apps/local-runtime/test/v63-native-host-static.test.js apps/local-runtime/test/v63-runtime-profile.test.js` | **23 pass / 0 fail / 0 skipped**, exit 0 (regression) | 5,274.800792 ms (wall 5,313 ms) |

**Total: 34 tests — 32 pass, 0 fail, 2 skipped (opt-in GUI only); wall 41,816 ms.** All four commands exited 0 on the first attempt under the shell ambient env (`TMPDIR=/var/folders/...T/`, `LANG=C.UTF-8`); `testAttempts` is `[]` (no retry needed). The tests use their own temp dirs/HOME and free ports; `v64-package.test.js` starts only a packaged Development runtime in a temp HOME and never connects to 3995 or 3996.

## Owner runtime / 3995–3996 isolation

No build, verify, launcher probe or test connected to port 3995/3996 or wrote either owner profile. Owner listeners were observed read-only with `lsof -nP -iTCP:<port> -sTCP:LISTEN` at `2026-12-22T01:03:27Z` (before builds) and at `2026-12-22T01:05:59Z` / `01:06:24Z` (after tests): **127.0.0.1:3995 PID 81758 (node)** and **127.0.0.1:3996 PID 82523 (node)**, both unchanged. Stable's default 3995 and Development's 3996 are only baked into plist/launcher metadata in the temp output; the probe's generated configs live under throwaway HOME directories in the temp base. No temp-app process remains running and no temp DMG is mounted.

## Honest limits (not claimed)

- **Ad-hoc staging only.** No Developer ID, no notarization, no Gatekeeper distribution claim; `spctl --assess` rejected both apps (exit 3), as expected. Nothing installed into `/Applications`. DMGs themselves are unsigned.
- **macOS 27.0.1 (26A434) arm64 only.** Bundled Node is universal but only the arm64 slice was executed.
- **No GUI window smoke of these final artifacts.** Build self-check and this report ran `Shall --check-config` only; default `v64-package.test.js` started a separately built packaged Development runtime via the bundled Node CLI (health/stop) and passed, but the two opt-in GUI suites were skipped. Prior GUI evidence for other builds remains in `v64-stable-package-cold-2026-12-21.json` / `v64-channel-isolation-2026-12-21.json`; it is not re-proven here.
- **`vendor/cezar` is an uninitialized empty submodule** (0 bundled files); Cezar cockpit and git-worktree features in the packaged runtime remain unavailable as previously documented.
- **DMG bytes are not claimed bit-reproducible** across runs (hdiutil UUID/timestamps); one build per channel is hashed here.
- **Build used host npm 11.12.1 and Node v24.15.0** (`/usr/local/bin`), `npm ci --omit=dev --ignore-scripts`; no dependency install scripts executed; npm cache/network assumed available.
- **Temp outputs/logs are kept only in the temp base and are not committed**; no app/DMG/manifest binaries are in git. Only the two new files in `Scope` were added.
- **Packaging scripts unchanged** (hash-identical to base `816cf38` and to the final-dmg2 report at `0562148`). No code, tests, installed app or owner runtime were touched.
- **Superseded prior report:** `v64-final-dmg2` at `0562148` is retained as history; this report reflects the current `816cf38` main with w101/w103 fixes.

## Reproduce / resume

1. From `.worktrees/worker-107-final-dmg3` at `816cf38` (branch `swarm/v64-final-dmg3`), run the two build commands and the two `--verify` commands above (fresh temp output dirs).
2. Run the four test commands above under the shell default TMPDIR; totals 32 pass / 2 skip / 0 fail.
3. Inspect `reports/evidence/v64-final-dmg3-2026-12-22.json` (`artifacts.stable` / `artifacts.development`, `shared`, `tests`, `testAttempts`, `limits`, `ownerRuntimeIsolation`, `priorReportComparison`).
4. Outstanding (not in this scope): GUI launch smoke of these exact final temp artifacts; Developer ID signing/notarization; x86_64 execution; committing/publishing DMGs (binaries deliberately not committed). Lead should inspect and merge this branch; do not merge/push from the worker.
