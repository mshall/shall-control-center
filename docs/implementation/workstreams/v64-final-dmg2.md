# V6.4 Final DMG 2 — latest-main Stable + Development full package verification at main `0562148`

**Status:** VERIFIED_TEST (staging, ad-hoc only) · **Date:** 2026-12-22 GST (2026-12-21 23:05–23:10 UTC) · **Branch:** `swarm/v64-final-dmg2` · **Base/commit:** `056214835fe6d941539b07f579383e8a54f0c548`
**Scope:** new `reports/evidence/v64-final-dmg2-2026-12-22.json` and this handoff only. `scripts/package-macos-dmg.sh`, `scripts/v64-package-helpers.mjs`, Swift, `app.js`, `v3-client`, tests, installed app and owner runtime were **not** edited. Worktree was clean before the builds; only the two scope files were added after verification. Nothing was merged, pushed or installed.

## Result

Both channels were packaged from the same clean commit `0562148` in fresh temp output directories with `env -i` minimal environment: a full `.app` + UDZO DMG + `package-manifest.json` each. Both manifests re-verified with `--verify` exit 0. Independent walks of the staged apps matched the manifests exactly (files, symlinks, bytes, hashes), and both DMGs mounted read-only with trees byte-identical to the staged apps. Default package suites: **34 tests — 32 pass, 0 fail, 2 skipped (opt-in GUI only)**. No packaging defect reproduced; scripts are hash-identical to base (`2cd30aaf…b7756` / `0b25866c…8d69d`).

Compared with the previous report at `a8289cc`: apps now hold **1,393 files (was 1,389)**, **64 migration SQL files (was 63)**, the channel-isolation default suite now has **3 tests (was 2)**, and all app/DMG/manifest hashes are new. This report **supersedes** `reports/evidence/v64-final-dmg-2026-12-22.json` (base `a8289cc`).

**Evidence:** `reports/evidence/v64-final-dmg2-2026-12-22.json` — **43,331 bytes**, SHA-256 `55f13bca020ba513d7c6e9cf0baa466a8292029e3ecfe9d40212b39d1f579a3c`, `verdict: "pass"`, `generatedAt: 2026-12-21T23:10:38.295Z`.
**Temp base kept (not committed, may disappear):** `/private/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v64-final-dmg2-2026-12-22.NGCqcN/` (`stable/`, `development/`, `logs/`, `attach-*`, `probe-home-*`, helper analysis scripts).

## Commands (build-time, minimal env)

```bash
env -i HOME=/Users/shall PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin \
  TMPDIR=/private/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v64-final-dmg2-2026-12-22.NGCqcN/tmpbuild LANG=en_US.UTF-8 \
  /bin/bash scripts/package-macos-dmg.sh --channel stable --output /private/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v64-final-dmg2-2026-12-22.NGCqcN/stable

env -i HOME=/Users/shall PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin \
  TMPDIR=/private/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v64-final-dmg2-2026-12-22.NGCqcN/tmpbuild LANG=en_US.UTF-8 \
  /bin/bash scripts/package-macos-dmg.sh --channel development --output /private/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v64-final-dmg2-2026-12-22.NGCqcN/development

env -i HOME=/Users/shall PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin \
  TMPDIR=/private/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v64-final-dmg2-2026-12-22.NGCqcN/tmpbuild LANG=en_US.UTF-8 \
  /bin/bash scripts/package-macos-dmg.sh --verify <temp-base>/<channel>/package-manifest.json
```

`env -i` was used (no ambient `PORT`/`SHALL_*`/other variables). `HOME` was kept only for npm cache/git tooling; the packager's launcher self-check uses a throwaway probe HOME inside its own work dir. No app window was launched and nothing connected to 3995 or wrote the owner profile. Builds were run from the assigned worktree at `0562148`; `git status` was empty before the builds and showed only the two new scope files after them.

## Artifacts (one build per channel, from `0562148`)

| | Stable | Development |
|---|---|---|
| App | `Shall Control Center.app` | `Shall Control Center Dev.app` |
| Bundle ID | `com.shall.controlcenter.personal` | `com.shall.controlcenter.dev` |
| Channel / profile | `stable` / `shall-control-center` | `development` / `shall-control-center-dev` |
| Default port (plist/launcher) | **3995** | **3996** |
| Version / build | `3.1.0` / `301` | `3.1.0` / `301` |
| App files / symlinks | **1,393 / 30** | **1,393 / 30** |
| App total bytes | **268,380,103** | **268,380,143** |
| App tree SHA-256 | `4f7ddc09e99e9534f85c74fb5c0ce71d7fee32063144393a23d962306e9e8f43` | `06654d879f1fd1e5e93470ccbd13117c0a00d60afd2e399c9b2ab02c0c8cacf4` |
| Symlinks SHA-256 (both) | `2014bf518c857db335c0797b4a351359ab0507a234c980b527ff034f1d839547` | same |
| DMG file | `Shall-Control-Center-3.1.0.dmg` | `Shall-Control-Center-Dev-3.1.0.dmg` |
| DMG size / SHA-256 | **107,402,073** / `1208eec6f6b91b29968139da362c60f8ad6a7ddb506ffb2271b7bb19f6fa5da0` | **106,319,178** / `d54f7ef8ea6ec39eaf6146f7b362b25eff6a134660ad0c40fe825fc8524a5248` |
| Manifest size / SHA-256 | **310,346** / `b884c297dbf51bd010f32e645120f4055e48fd384845a22952d91e475deb4391` | **310,357** / `99864a39119d03e4568d81f938c217204f4154d75e93243c1f6b9173ee096ed9` |
| Manifest `generatedAt` | `2026-12-21T23:06:13.086Z` | `2026-12-21T23:06:40.068Z` |
| Build exit / time, manifest `--verify` | 0 / 23,735 ms; exit 0, 421 ms | 0 / 23,254 ms; exit 0, 434 ms |
| Bundled Node | **v24.15.0**, `darwin arm64` executed; binary universal **x86_64 + arm64** | same |
| Node SHA-256 | `ee9769a4925b98eeedb8b971d6d20a366ef4dc4a6b650c1cc4251a8ed1098ce8` | same |
| `ShallHost` SHA-256 | `bd7105842d2215131a7851d7676f307c76d2329310766b0b5de3be393a0a6148` | `125fc7543299a2650f13026aae85d8ffe161f5f56a538dea4b1853bf7221b298` |
| Launcher `Shall` SHA-256 | `5f17817be73abb8993ff08b3d479e280ffc605c224ee7d431eb336e93631a8df` | `5e75aff089d124c15e489fa6dc930cc0143dbac3d7355fadbf9db6bca5285cac` |
| Outer app CDHash | `4c7ad1980892be993fbc8571c16b9d28c7ee22eb` | `893587ef80fc48d6fc17c784a79c1605f91ce8d7` |

`app tree SHA-256` = SHA-256 over the independent walk's file lines `<fileSha256>  <path relative to .app root>\n` in walk order (same walker as the `a8289cc` report); `symlinks SHA-256` = same for lines `<linkPath> -> <target>\n`. An independent walk of each staged app produced exactly the same file/symlink lists as the manifest, and the manifest-derived digest equals the disk digest. The walker is at `<temp-base>/hash-tree.mjs`; comparison/scan output at `<temp-base>/logs/summary-<channel>.json`.

Both channels' embedded `package-info.json` records `sourceCommit: 056214835fe6d941539b07f579383e8a54f0c548`, `sourceBranch: swarm/v64-final-dmg2`, `sourceTrackedDirty: false`, `staging: true`, `signing: "ad-hoc"`, `notarized: false`, `developerId: false`. Input hashes in both manifests: host Swift source `1dae8d55…`, host build script `fe601927…`, package script `2cd30aaf…b7756`, helpers `0b25866c…8d69d`, package-lock `35bb74bc…4b37`; `packageInfoSha256` differs per channel (stable `ab921eb8…c1767`, development `60c49565…437e4`).

### Manifest verification block (both channels)

`plistLint: true`, `codesignVerified: true`, `noPersonalData: true`, `structureMissing: []`, `dmgHdiutilVerify: true`, `dmgAttachCheck: true`; `bundleId` = channel id. All boolean verification flags true. `--verify` was run immediately after each build (exit 0) and again explicitly with millisecond timing (exit 0, JSON `{"ok":true,…}` matching the manifest + DMG hashes above). The packaging script also re-hashes its own finished output via the same verify code path at the end of each build.

## Structure, plist, signing

- **Structure:** all 20 required entries present (`structureMissing: []`); **64 SQL migrations (equals repo count 64)**, 28 `@shall/*` workspace symlinks pointing inside the bundle, bundled `hono` / `@hono/node-server` / `@shall/shall-store`, Arabic font, brand assets, game reference dist. No workspace `test(s)` paths, no `runtime-config` / `cli-profile-config` / `.env` / `.sqlite` / `.db` / `.pem` / `.key` / `.git` inside either bundle. An independent payload scan found **0** forbidden-path matches, **0** home/source-path content hits, **0** dangling/escaping symlinks, and no DB/env/runtime-config files. `noPersonalData: true`, `hasPrebakedRuntimeConfig: false`. `vendor/cezar` has 0 bundled files (uninitialized submodule).
- **Plist (both, 21 keys each; `plutil -lint` true):** `CFBundleExecutable=Shall`, `CFBundlePackageType=APPL`, `CFBundleShortVersionString=3.1.0`, `CFBundleVersion=301`, `LSMinimumSystemVersion=13.0`, `NSHighResolutionCapable=true`, `LSUIElement=false`, `NSPrincipalClass=NSApplication`, `NSAppTransportSecurity` allows local networking and insecure HTTP for `127.0.0.1`/`localhost`. Channel keys differ:
  - Stable: `CFBundleIdentifier=com.shall.controlcenter.personal`, `CFBundleName`/`CFBundleDisplayName=Shall Control Center`, `ShallChannel=stable`, `ShallProfileName=shall-control-center`, `ShallDefaultPort=3995`, `ShallBundledNodeVersion=v24.15.0`.
  - Development: `com.shall.controlcenter.dev`, `Shall Control Center Dev`, `development`, `shall-control-center-dev`, `3996`, `v24.15.0`.
- **Signing:** outer app, nested `ShallHost` and nested `Helpers/node` are all **ad-hoc** — `CodeDirectory flags=0x2(adhoc)`, `Signature=adhoc`, `TeamIdentifier=not set`. Outer identifiers are the channel ids; outer CDHash `4c7ad1980892be993fbc8571c16b9d28c7ee22eb` (Stable) / `893587ef80fc48d6fc17c784a79c1605f91ce8d7` (Development); sealed resources files 1,417 each. `codesign --verify --deep --strict --verbose=4` exit 0 for both apps ("valid on disk", "satisfies its Designated Requirement"; nested `ShallHost` and `node` prepared/validated). `ShallHost` is Mach-O thin arm64; Node is Mach-O universal x86_64+arm64. Entitlements: none emitted. **DMG: unsigned** (`codesign --verify <dmg>` exit 1, "code object is not signed at all"); `hdiutil verify` passes.
- **Gatekeeper limit recorded:** `/usr/sbin/spctl --assess --type execute` on each app returns exit 3 / **rejected** — expected for an ad-hoc, non-notarized staging build; not a release and not a pass criterion.

## Bundled Node and throwaway-HOME launcher probe

`Contents/Helpers/node --version` → `v24.15.0`, `process.platform=darwin`, `process.arch=arm64`; `lipo -archs` → `x86_64 arm64`. Only the arm64 slice was executed.

For each built app, `Contents/MacOS/Shall` was invoked with a **throwaway HOME** under the temp base (`<temp-base>/probe-home-<channel>`) and `env -i HOME=… PATH=/usr/bin:/bin:/usr/sbin:/sbin TMPDIR=<temp-base>/tmpbuild LANG=en_US.UTF-8`:

- `--print-config` exit 0 → `<HOME>/Library/Application Support/<profile>/runtime-config` (Stable `shall-control-center`, Development `shall-control-center-dev`); config mode `0600`, profile dir `0700`; `cli-profile-config` also written.
- `--check-config` exit 0 → `configuration ok`, `port=3995` (Stable) / `port=3996` (Development); config `SHALL_ROOT` / `SHALL_NODE_BIN` point inside its own staged app. No window opened, no runtime started, owner profile untouched.

## Independent DMG attach check (no launch)

For each DMG: `hdiutil attach -nobrowse -noautoopen -readonly -mountpoint <temp-mount> …` exit 0, root holds `<app>` and `Applications -> /Applications` (exact), mounted plist identity matches the channel, and an independent tree hash of the **mounted app equals the staged app** (files/symlinks/bytes/tree SHA exactly). `ShallHost`, launcher and `package-info.json` `cmp`-identical. `hdiutil detach` exit 0; mount dirs empty afterwards; no temp image remains attached. Stable attach 294 ms / detach 215 ms; Development attach 225 ms / detach 145 ms. `hdiutil imageinfo` → `Format: UDZO` (`UDIF read-only compressed (zlib)`).

## Default package tests + regression (run after the artifact builds)

| Command | Result | Runner duration |
|---|---|---|
| `node --test apps/local-runtime/test/v64-package.test.js` | **6 pass / 0 fail / 0 skipped**, exit 0 (includes Development app+DMG build, start via bundled Node on isolated free port, health, stop; Stable staging build `--no-dmg`) | 40,895.312042 ms (wall 40,943 ms) |
| `node --test apps/local-runtime/test/v64-stable-package-cold.test.js` | **1 pass / 0 fail / 1 skipped**, exit 0 — launcher HOME contract passed; GUI cold-launch skipped by design (`SHALL_V64_COLD_GUI=1` opt-in) | 42.450875 ms (wall 78 ms) |
| `node --test apps/local-runtime/test/v64-channel-isolation.test.js` | **2 pass / 0 fail / 1 skipped**, exit 0 — launcher channel-isolation contract and owner-log leak check passed; two-GUI-app test skipped by design (`SHALL_V64_CHANNEL_ISOLATION=1` opt-in) | 60.813542 ms (wall 99 ms) |
| `node --test apps/local-runtime/test/v63-installer.test.js apps/local-runtime/test/v63-native-host-static.test.js apps/local-runtime/test/v63-runtime-profile.test.js` | **23 pass / 0 fail / 0 skipped**, exit 0 (regression) | 5,172.899792 ms (wall 5,210 ms) |

**Total: 34 tests — 32 pass, 0 fail, 2 skipped (opt-in GUI only); wall 46,330 ms.** The tests use their own temp dirs/HOME and free ports; `v64-package.test.js` starts only a packaged Development runtime in a temp HOME and never connects to 3995.

**TMPDIR note (recorded in `testAttempts`):** the first `v64-package.test.js` attempt used `env -i` with `TMPDIR=<temp-base>/tmpbuild` (the `/private/var/...` spelling) and failed 2 of 6 exact-string path assertions (Development `root=` path, Stable `log=` path): the test derived its temp HOME/output paths with the `/private/var/...` spelling, while native host `--check-config` printed the equivalent `/var/folders/...` spelling. The counted rerun under the shell default `TMPDIR=/var/folders/...T/` (ambient env, same as the previous report) passed **6/6**. Not a packaging defect; a test-harness path-string sensitivity when TMPDIR is overridden to the `/private/var` alias. The failed attempt's logs are kept at `<temp-base>/logs/test-v64-package.attempt1.*`.

## Owner runtime / 3995 isolation

No build, verify, launcher probe or test connected to port 3995 or wrote the owner profile. The owner listener was observed read-only with `lsof -nP -iTCP:3995 -sTCP:LISTEN` before builds at `2026-12-21T23:05:46Z` and after tests at `2026-12-21T23:09:53Z`: **127.0.0.1:3995, PID 65508 (node), unchanged**. Stable's default 3995 is only baked into plist/launcher metadata in the temp output; the probe's generated configs live under throwaway HOME directories in the temp base. No temp-app process remains running and no temp DMG is mounted.

## Honest limits (not claimed)

- **Ad-hoc staging only.** No Developer ID, no notarization, no Gatekeeper distribution claim; `spctl --assess` rejected both apps (exit 3), as expected. Nothing installed into `/Applications`. DMGs themselves are unsigned.
- **macOS 27.0.1 (26A434) arm64 only.** Bundled Node is universal but only the arm64 slice was executed.
- **No GUI window smoke of these final artifacts.** Build self-check and this report ran `Shall --check-config` only; default `v64-package.test.js` started a separately built packaged Development runtime via the bundled Node CLI (health/stop) and passed, but the two opt-in GUI suites were skipped. Prior GUI evidence for other builds remains in `v64-stable-package-cold-2026-12-21.json` / `v64-channel-isolation-2026-12-21.json`; it is not re-proven here.
- **`vendor/cezar` is an uninitialized empty submodule** (0 bundled files); Cezar cockpit and git-worktree features in the packaged runtime remain unavailable as previously documented.
- **DMG bytes are not claimed bit-reproducible** across runs (hdiutil UUID/timestamps); one build per channel is hashed here.
- **Build used host npm 11.12.1 and Node v24.15.0** (`/usr/local/bin`), `npm ci --omit=dev --ignore-scripts`; no dependency install scripts executed; npm cache/network assumed available.
- **Temp outputs/logs are kept only in the temp base and are not committed**; no app/DMG/manifest binaries are in git. Only the two new files in `Scope` were added.
- **`v64-package.test.js` has a TMPDIR path-spelling sensitivity** documented above (`testAttempts`); the counted run under the default TMPDIR passed 6/6.

## Reproduce / resume

1. From `.worktrees/worker-102-final-dmg2` at `0562148` (branch `swarm/v64-final-dmg2`), run the two build commands and the two `--verify` commands above (fresh temp output dirs).
2. Run the four test commands above **with the shell default TMPDIR** (do not override TMPDIR to the `/private/var` spelling for `v64-package.test.js`); totals 32 pass / 2 skip / 0 fail.
3. Inspect `reports/evidence/v64-final-dmg2-2026-12-22.json` (`artifacts.stable` / `artifacts.development`, `shared`, `tests`, `testAttempts`, `limits`, `ownerRuntimeIsolation`).
4. Outstanding (not in this scope): GUI launch smoke of these exact final temp artifacts; Developer ID signing/notarization; x86_64 execution; committing/publishing DMGs (binaries deliberately not committed). Lead should inspect and merge this branch; do not merge/push from the worker.
