# V6.4 Final DMG 5 — latest-main Stable + Development full package verification at main `02c4c73`

**Status:** VERIFIED_TEST (staging, ad-hoc only) · **Date:** 2026-12-22 GST (2026-12-22 04:42–04:45 UTC) · **Branch:** `swarm/v64-final-dmg5` · **Base/commit:** `02c4c73d8c501685b28728c66c48817cbc1ff60b`
**Scope:** new `reports/evidence/v64-final-dmg5-2026-12-22.json` and this handoff only. `scripts/package-macos-dmg.sh`, `scripts/v64-package-helpers.mjs`, Swift, `app.js`, `v3-client`, tests, installed apps and owner runtime were **not** edited. Worktree was clean at `02c4c73` before the builds; only the two scope files were added after verification. Nothing was merged, pushed or installed.

## Result

Both channels were packaged from the same clean commit `02c4c73` in fresh temp output directories with `env -i` minimal environment: a full `.app` + UDZO DMG + `package-manifest.json` each. Both manifests re-verified explicitly with `--verify` exit 0 (JSON `"ok":true`). Independent walks of the staged apps matched the manifests exactly (files, symlinks, bytes, hashes), and both DMGs mounted read-only with app trees byte-identical to the staged apps (`hdiutil verify` VALID, attach/detach exit 0). Default package + regression suites: **34 tests — 32 pass, 0 fail, 2 skipped (opt-in GUI only)**, all on the first attempt. No packaging defect reproduced; both packaging scripts and the host source are hash-identical to base (`2cd30aaf…b7756` / `0b25866c…8d69d` / `c5aede11…4316`).

This report **supersedes** `reports/evidence/v64-final-dmg4-2026-12-22.json` and `docs/implementation/workstreams/v64-final-dmg4.md` (base `69f30a9`), after 27 commits merged into `02c4c73` (capture consent service/routes + Settings panel, migration 0065 event ownership columns, per-prompt local tool selection, switch isolation, verification fixes). Against the final-dmg4 app builds the manifest path set grew by **3 files (0 removed, 10 changed) and 159,382 bytes per channel**; migration count grew **64 -> 65** (`0065_v64_ownership_columns.sql`), symlink set is unchanged (30, same digest). Added files: `captureService.js`, `shall-execute/src/toolPolicy.js`, `migrations/0065_v64_ownership_columns.sql`. Changed files: `PACKAGE-NOTICE.md`, `package-info.json`, `app.js`, `v3-client.js`, `v3-style.css`, `shall-execute/src/index.js`, `shall-execute/src/scheduler.js`, `verify-backup-roundtrip.mjs`, `CodeDirectory`, `CodeResources`. All app/DMG/manifest/tree hashes and outer CDHashes are new per channel; `ShallHost`, launcher and bundled Node hashes are unchanged (host/node CDHashes unchanged).

**Evidence:** `reports/evidence/v64-final-dmg5-2026-12-22.json` — **49,578 bytes**, SHA-256 `eb36fa6caa69e68d7bdbbd0ee385fc5ee646a850c91577f2b80b2074de653cf3`, `verdict: "pass"`, `generatedAt: 2026-12-22T04:45:08.165Z`.
**Temp base kept (not committed, may disappear):** `/private/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v64-final-dmg5-2026-12-22.2opNjs/` (`stable/`, `development/`, `logs/`, `attach-stable/`, `attach-development/`, `probe-home-stable/`, `probe-home-development/`, `tmpbuild/`, `independent-verify.mjs`, `attach-check.mjs`, `make-evidence.mjs`, `facts-capture.sh`).

## Commands (build-time, minimal env)

```bash
env -i HOME=/Users/shall PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin \
  TMPDIR=/private/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v64-final-dmg5-2026-12-22.2opNjs/tmpbuild LANG=en_US.UTF-8 \
  /bin/bash scripts/package-macos-dmg.sh --channel stable --output /private/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v64-final-dmg5-2026-12-22.2opNjs/stable

env -i HOME=/Users/shall PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin \
  TMPDIR=/private/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v64-final-dmg5-2026-12-22.2opNjs/tmpbuild LANG=en_US.UTF-8 \
  /bin/bash scripts/package-macos-dmg.sh --channel development --output /private/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v64-final-dmg5-2026-12-22.2opNjs/development

env -i HOME=/Users/shall PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin \
  TMPDIR=/private/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v64-final-dmg5-2026-12-22.2opNjs/tmpbuild LANG=en_US.UTF-8 \
  /bin/bash scripts/package-macos-dmg.sh --verify <temp-base>/<channel>/package-manifest.json
```

`env -i` was used (no ambient `PORT`/`SHALL_*`/other variables). `HOME` was kept only for npm cache/git tooling; the packager's launcher self-check uses a throwaway probe HOME inside its own work dir. No app window was launched and nothing connected to 3995/3996 or wrote either owner profile. Builds ran from the assigned worktree at `02c4c73`; `git status` was empty before the builds (only tracked revisions `02c4c73`) and showed only the two new scope files after them.

## Artifacts (one build per channel, from `02c4c73`)

| | Stable | Development |
|---|---|---|
| App | `Shall Control Center.app` | `Shall Control Center Dev.app` |
| Bundle ID | `com.shall.controlcenter.personal` | `com.shall.controlcenter.dev` |
| Channel / profile | `stable` / `shall-control-center` | `development` / `shall-control-center-dev` |
| Default port (plist/launcher) | **3995** | **3996** |
| Version / build | `3.1.0` / `301` | `3.1.0` / `301` |
| App files / symlinks | **1,445 / 30** | **1,445 / 30** |
| App total bytes | **269,158,733** | **269,158,773** |
| App tree SHA-256 | `84171110298a98ef8e474007b4919d82d5e650b879ea12ed102b5fdd7ecd8452` | `a83dd64f63c8b166571465aee6c4f376e945bb20c99cd236e671a23e48764bfe` |
| Symlinks SHA-256 (both) | `2014bf518c857db335c0797b4a351359ab0507a234c980b527ff034f1d839547` | same |
| DMG file | `Shall-Control-Center-3.1.0.dmg` | `Shall-Control-Center-Dev-3.1.0.dmg` |
| DMG size / SHA-256 | **106,503,489** / `4ee5bd88a1373a94e50f8b9833f745974b6542b5ef297e79d23d6a5d252ce167` | **107,471,920** / `c808705ed0160c6495ec07836b69b081ba063bfbf914bfc03a605739df0fea86` |
| Manifest size / SHA-256 | **321,736** / `84db23acb320213b2d917cc6c6127681284d699e04de070b924015ab0384e30c` | **321,747** / `7870f4793d6a5f91372fff98e1cdd7d06076081cf63c294d02e130a2522a4e1d` |
| Manifest `generatedAt` | `2026-12-22T04:42:40.998Z` | `2026-12-22T04:43:05.378Z` |
| Build exit / time, manifest `--verify` | 0 / 18,929 ms; exit 0, 1,361 ms | 0 / 24,961 ms; exit 0, 653 ms |
| Bundled Node | **v24.15.0**, `darwin arm64` executed; binary universal **x86_64 + arm64** | same |
| Node SHA-256 | `ee9769a4925b98eeedb8b971d6d20a366ef4dc4a6b650c1cc4251a8ed1098ce8` | same |
| `ShallHost` SHA-256 | `808b03d1dc1fe9eb69589d8d4de778c4313141ca597859e6ea2398599e16979f` | `103da895499ed6a8c1436f79994ad4e065f6501ea5d2ff88fd67225e870d0e7c` |
| Launcher `Shall` SHA-256 | `5f17817be73abb8993ff08b3d479e280ffc605c224ee7d431eb336e93631a8df` | `5e75aff089d124c15e489fa6dc930cc0143dbac3d7355fadbf9db6bca5285cac` |
| Outer app CDHash | `118e21a6d901ab9db4c5b00e0591f73a4071fcb8` | `27dce951e0d7de5da8c612d70287cbb962279c54` |
| `packageInfoSha256` (manifest input) | `876d7e0e492649addcf2e71ebefed05322ecd0b073390aba7b5f9b78ae3b0e9f` | `894dd4646608d8f2acc77d24cc27d4d862513f012032cfa9ca4aa1ef7cc2b86c` |

`app tree SHA-256` = SHA-256 over the independent walk's file lines `<fileSha256>  <path relative to .app root>\n` in walk order (same walker/order as the manifest and the prior final-dmg reports); `symlinks SHA-256` = same for lines `<linkPath> -> <target>\n`. An independent walk of each staged app produced exactly the same file/symlink lists as the manifest, and the manifest-derived digest equals the disk digest.

Both channels' embedded `package-info.json` records `sourceCommit: 02c4c73d8c501685b28728c66c48817cbc1ff60b`, `sourceBranch: swarm/v64-final-dmg5`, `sourceTrackedDirty: false`, `staging: true`, `signing: "ad-hoc"`, `notarized: false`, `developerId: false`. Input hashes in both manifests: host Swift source `c5aede11…4316`, host build script `fe601927…3108`, package script `2cd30aaf…b7756`, helpers `0b25866c…8d69d`, package-lock `1eeb40ac…2eaa8` — all unchanged since `69f30a9`; `packageInfoSha256` differs per channel (see table). DMG sizes vs final-dmg4: Stable 106,397,446 -> 106,503,489; Development 107,445,908 -> 107,471,920.

### Manifest verification block (both channels)

`plistLint: true`, `codesignVerified: true`, `noPersonalData: true`, `structureMissing: []`, `dmgHdiutilVerify: true`, `dmgAttachCheck: true`; `bundleId` = channel id. All boolean verification flags true (`structure.verificationFlagsAllTrue: true`). Explicit `--verify` runs after the builds returned exit 0 with JSON `{"ok":true,"appFiles":1445,"symlinks":30,"totalBytes":…,"plistLint":true,"codesignVerified":true,"dmg":{…}}` matching the manifest + DMG hashes above. The packaging script also re-hashes its own finished output via the same verify code path at the end of each build.

## Structure, plist, signing

- **Structure:** all 20 required entries present (`structureMissing: []`); **65 SQL migrations (equals repo count 65)**, 28 `@shall/*` workspace symlinks pointing inside the bundle, bundled `hono` / `@hono/node-server` / `@shall/shall-store`, Arabic font, brand assets, game reference dist. No workspace `test(s)` paths, no `runtime-config` / `cli-profile-config` / `.env` / `.sqlite` / `.db` / `.pem` / `.key` / `.git` inside either bundle. Independent payload scan: **0** forbidden-path matches, **0** traversal entries, **0** home/source-path content hits (also `grep -a -r -l` over every staged file incl. the 241 MB node binary: 0 files per channel), **0** dangling/escaping symlinks, no DB/env/runtime-config files. `noPersonalData: true`, `hasPrebakedRuntimeConfig: false`. `vendor/cezar` has 0 bundled files (uninitialized submodule). Note: the generator's `structure.hasBundledHono` boolean is `false` in both this report and final-dmg4 because it checks `@shall/shall-store/package.json` as a *file* entry, while workspace `@shall/*` packages are symlinks; `hono/package.json` and `@hono/node-server/package.json` are file entries and the `@shall/shall-store` symlink exists (28 workspace symlinks).
- **Plist (both, 21 keys each; `plutil -lint` OK):** `CFBundleExecutable=Shall`, `CFBundlePackageType=APPL`, `CFBundleShortVersionString=3.1.0`, `CFBundleVersion=301`, `LSMinimumSystemVersion=13.0`, `NSHighResolutionCapable=true`, `LSUIElement=false`, `NSPrincipalClass=NSApplication`, `NSAppTransportSecurity` allows local networking and insecure HTTP for `127.0.0.1`/`localhost`. Channel keys differ:
  - Stable: `CFBundleIdentifier=com.shall.controlcenter.personal`, `CFBundleName`/`CFBundleDisplayName=Shall Control Center`, `ShallChannel=stable`, `ShallProfileName=shall-control-center`, `ShallDefaultPort=3995`, `ShallBundledNodeVersion=v24.15.0`.
  - Development: `com.shall.controlcenter.dev`, `Shall Control Center Dev`, `development`, `shall-control-center-dev`, `3996`, `v24.15.0`.
- **Signing:** outer app, nested `ShallHost` and nested `Helpers/node` are all **ad-hoc** — `CodeDirectory flags=0x2(adhoc)`, `Signature=adhoc`, `TeamIdentifier=not set`. Outer identifiers are the channel ids; outer CDHash `118e21a6d901ab9db4c5b00e0591f73a4071fcb8` (Stable) / `27dce951e0d7de5da8c612d70287cbb962279c54` (Development); sealed resources files 1,469 each. `codesign --verify --deep --strict --verbose=4` exit 0 for both apps ("valid on disk", "satisfies its Designated Requirement"). `ShallHost` is Mach-O thin arm64 (CDHash `bd78473f…` stable / `cadffc81…` dev); Node is Mach-O universal x86_64+arm64 (CDHash `5bcdbde6…`). Entitlements: none emitted. **DMG: unsigned** (`codesign --verify <dmg>` exit 1, "code object is not signed at all"); `hdiutil verify` passes; `hdiutil imageinfo` → `Format: UDZO`.
- **Gatekeeper limit recorded:** `/usr/sbin/spctl --assess --type execute` on each app returns exit 3 / **rejected** — expected for an ad-hoc, non-notarized staging build; not a release and not a pass criterion.

## Bundled Node and throwaway-HOME launcher probe

`Contents/Helpers/node --version` → `v24.15.0`, `process.platform=darwin`, `process.arch=arm64`; `lipo -archs` → `x86_64 arm64`. Only the arm64 slice was executed.

For each built app, `Contents/MacOS/Shall` was invoked with a **throwaway HOME** under the temp base (`<temp-base>/probe-home-<channel>`) and `env -i HOME=… PATH=/usr/bin:/bin:/usr/sbin:/sbin TMPDIR=<temp-base>/tmpbuild LANG=en_US.UTF-8`:

- `--print-config` exit 0 → `<HOME>/Library/Application Support/<profile>/runtime-config` (Stable `shall-control-center`, Development `shall-control-center-dev`; printed path equals expected); config mode `0600`, `cli-profile-config` mode `0600`, profile dir `0700`; `cli-profile-config` also written; stderr empty.
- `--check-config` exit 0 → `configuration ok`, `port=3995` (Stable) / `port=3996` (Development); config `SHALL_ROOT` / `SHALL_NODE_BIN` point inside its own staged app; log path inside its throwaway HOME. No window opened, no runtime started, owner profiles untouched.

## Independent DMG attach check (no launch)

For each DMG: `hdiutil attach -nobrowse -noautoopen -readonly -mountpoint <temp-mount> …` exit 0, root holds `<app>` and `Applications -> /Applications` (exact), mounted plist identity matches the channel, and an independent tree hash of the **mounted app equals the staged app** (files/symlinks/bytes/tree SHA exactly; file list and symlink list both equal). `ShallHost`, launcher, `node` and `package-info.json` `cmp`-identical. `hdiutil detach` exit 0; mount dirs empty afterwards; no temp image remains attached and `hdiutil info` has 0 entries matching the temp base. Stable attach 219 ms / detach 128 ms; Development attach 216 ms / detach 130 ms; `hdiutil imageinfo` → `Format: UDZO`.

## Default package tests + regression (run after the artifact builds)

| Command | Result | Runner duration |
|---|---|---|
| `node --test apps/local-runtime/test/v64-package.test.js` | **6 pass / 0 fail / 0 skipped**, exit 0 (includes Development app+DMG build, start via bundled Node on isolated free port, health, stop; Stable staging build `--no-dmg`) | 34,201.568417 ms (wall 34,240 ms) |
| `node --test apps/local-runtime/test/v64-stable-package-cold.test.js` | **1 pass / 0 fail / 1 skipped**, exit 0 — launcher HOME contract passed; GUI cold-launch skipped by design (`SHALL_V64_COLD_GUI=1` opt-in) | 41.980417 ms (wall 76 ms) |
| `node --test apps/local-runtime/test/v64-channel-isolation.test.js` | **2 pass / 0 fail / 1 skipped**, exit 0 — launcher channel-isolation contract and owner-log leak check passed; two-GUI-app test skipped by design (`SHALL_V64_CHANNEL_ISOLATION=1` opt-in) | 43.852083 ms (wall 77 ms) |
| `node --test apps/local-runtime/test/v63-installer.test.js apps/local-runtime/test/v63-native-host-static.test.js apps/local-runtime/test/v63-runtime-profile.test.js` | **23 pass / 0 fail / 0 skipped**, exit 0 (regression) | 4,793.687791 ms (wall 4,830 ms) |

**Total: 34 tests — 32 pass, 0 fail, 2 skipped (opt-in GUI only); wall 39,223 ms (sum runner duration 39,081.088708 ms).** All four commands exited 0 on the first attempt under the shell ambient env (`TMPDIR=/var/folders/...T/`, `LANG=C.UTF-8`); `testAttempts` is `[]` (no retry needed). The tests use their own temp dirs/HOME and free ports; `v64-package.test.js` starts only a packaged Development runtime in a temp HOME and never connects to 3995 or 3996.

## Owner runtime / 3995–3996 isolation

No build, verify, launcher probe or test connected to port 3995/3996 or wrote either owner profile. Owner listeners were observed read-only with `lsof -nP -iTCP:<port> -sTCP:LISTEN` at `2026-12-22T04:42:16Z` (before builds) and at `2026-12-22T04:44:19Z` (after tests): **127.0.0.1:3995 PID 28083 (node)** and **127.0.0.1:3996 PID 28178 (node)**, both unchanged. Stable's default 3995 and Development's 3996 are only baked into plist/launcher metadata in the temp output; the probe's generated configs live under throwaway HOME directories in the temp base. No temp-app process remains running, no temp DMG is mounted, and `/Applications` has no Shall entry.

## Honest limits (not claimed)

- **Ad-hoc staging only.** No Developer ID, no notarization, no Gatekeeper distribution claim; `spctl --assess` rejected both apps (exit 3), as expected. Nothing installed into `/Applications`. DMGs themselves are unsigned.
- **macOS 27.0.1 (26A434) arm64 only.** Bundled Node is universal but only the arm64 slice was executed.
- **No GUI window smoke of these final artifacts.** Build self-check and this report ran `Shall --check-config` only; default `v64-package.test.js` started a separately built packaged Development runtime via the bundled Node CLI (health/stop) and passed, but the two opt-in GUI suites were skipped. Prior GUI evidence for other builds remains in `v64-stable-package-cold-2026-12-21.json` / `v64-channel-isolation-2026-12-21.json`; it is not re-proven here.
- **`vendor/cezar` is an uninitialized empty submodule** (0 bundled files); Cezar cockpit and git-worktree features in the packaged runtime remain unavailable as previously documented.
- **DMG bytes are not claimed bit-reproducible** across runs (hdiutil UUID/timestamps); one build per channel is hashed here.
- **Build used host npm 11.12.1 and Node v24.15.0** (`/usr/local/bin`), `npm ci --omit=dev --ignore-scripts`; no dependency install scripts executed; npm cache/network assumed available.
- **Temp outputs/logs are kept only in the temp base and are not committed**; no app/DMG/manifest binaries are in git. Only the two new files in `Scope` were added.
- **Packaging scripts and host source unchanged** (hash-identical to base `69f30a9` and to the final-dmg4 report). Since `69f30a9`, only bundled app runtime source changed (3 added files, 10 changed files per channel, +159,382 bytes, migrations 64 -> 65).
- **Superseded prior report:** `v64-final-dmg4` at `69f30a9` is retained as history; this report reflects the current `02c4c73` main.

## Reproduce / resume

1. From `.worktrees/worker-137-final-dmg5` at `02c4c73` (branch `swarm/v64-final-dmg5`), run the two build commands and the two `--verify` commands above (fresh temp output dirs).
2. Run the four test commands above under the shell default TMPDIR; totals 32 pass / 2 skip / 0 fail.
3. Inspect `reports/evidence/v64-final-dmg5-2026-12-22.json` (`artifacts.stable` / `artifacts.development`, `shared`, `tests`, `testAttempts`, `limits`, `ownerRuntimeIsolation`, `priorReportComparison`).
4. Outstanding (not in this scope): GUI launch smoke of these exact final temp artifacts; Developer ID signing/notarization; x86_64 execution; committing/publishing DMGs (binaries deliberately not committed). Lead should inspect and merge this branch; do not merge/push from the worker.
