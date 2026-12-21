# V6.4 Final DMG — Stable + Development full package verification at main `a8289cc`

**Status:** VERIFIED_TEST (staging, ad-hoc only) · **Date:** 2026-12-22 GST (2026-12-21 20:50–20:54 UTC) · **Branch:** `swarm/v64-final-dmg` · **Base/commit:** `a8289ccf23ee95b24484caea7df68ed1b9122d2e`
**Scope:** new `reports/evidence/v64-final-dmg-2026-12-22.json` and this handoff only. `scripts/package-macos-dmg.sh`, `scripts/v64-package-helpers.mjs`, Swift, `app.js`, `v3-client`, tests, installed app and owner runtime were **not** edited. Worktree was clean before and after; nothing was merged, pushed or installed.

## Result

Both channels were packaged from the same clean commit in fresh temp output directories with `env -i` minimal environment, a full `.app` + UDZO DMG + `package-manifest.json` each. Both manifests re-verified with `--verify` exit 0. Independent walks of the staged apps matched the manifests exactly (files, symlinks, bytes, hashes), and both DMGs mounted read-only with trees byte-identical to the staged apps. Default package suites: **31 pass / 2 skipped (opt-in GUI) / 0 fail**. No packaging defect reproduced; scripts are hash-identical to base (`2cd30aaf…b7756` / `0b25866c…8d69d`).

**Evidence:** `reports/evidence/v64-final-dmg-2026-12-22.json` — 36,915 bytes, SHA-256 `7024140a186d41d5789b464b1b01032ce1151aa793bed3d8b7c5189d76443b8c`, `verdict: "pass"`, `generatedAt: 2026-12-21T20:54:09.581Z`.
**Temp base kept (not committed, may disappear):** `/private/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v64-final-dmg-2026-12-22.LextxT/` (`stable/`, `development/`, `logs/`, `probe-home-*`).

## Commands (build-time, minimal env)

```bash
env -i HOME=/Users/shall PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin \
  TMPDIR=<temp-base>/tmpbuild LANG=en_US.UTF-8 \
  /bin/bash scripts/package-macos-dmg.sh --channel stable --output <temp-base>/stable

env -i HOME=/Users/shall PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin \
  TMPDIR=<temp-base>/tmpbuild LANG=en_US.UTF-8 \
  /bin/bash scripts/package-macos-dmg.sh --channel development --output <temp-base>/development

env -i HOME=/Users/shall PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin \
  TMPDIR=<temp-base>/tmpbuild LANG=en_US.UTF-8 \
  /bin/bash scripts/package-macos-dmg.sh --verify <temp-base>/<channel>/package-manifest.json
```

`env -i` was used (no ambient `PORT`/`SHALL_*`/other variables). `HOME` was kept only for npm cache/git tooling; the packager's launcher self-check uses a throwaway probe HOME inside its own work dir. No app was launched and nothing connected to 3995 or wrote the owner profile. Builds were run from the assigned worktree at `a8289cc`; `git status` was empty before/after.

## Artifacts (one build per channel, from `a8289cc`)

| | Stable | Development |
|---|---|---|
| App | `Shall Control Center.app` | `Shall Control Center Dev.app` |
| Bundle ID | `com.shall.controlcenter.personal` | `com.shall.controlcenter.dev` |
| Channel / profile | `stable` / `shall-control-center` | `development` / `shall-control-center-dev` |
| Default port (plist/launcher) | **3995** | **3996** |
| Version / build | `3.1.0` / `301` | `3.1.0` / `301` |
| App files / symlinks | **1,389 / 30** | **1,389 / 30** |
| App total bytes | **267,919,350** | **267,919,390** |
| App tree SHA-256 | `40c64b762cda5078e721b6bfa4e99665eb20f2b85d28cd0e0bb6fbc35c928807` | `cc3a16191f923f895e13a8a97db634a357d968d69d7691d2a0f1d0f209320315` |
| Symlinks SHA-256 (both) | `2014bf518c857db335c0797b4a351359ab0507a234c980b527ff034f1d839547` | same |
| DMG file | `Shall-Control-Center-3.1.0.dmg` | `Shall-Control-Center-Dev-3.1.0.dmg` |
| DMG size / SHA-256 | **106,079,625** / `f91ff6c9d53cf3d330caea4386ada6f3b4e1f9d6b6d78c9f7e916c5ccf43531b` | **107,127,038** / `ccbd88d9324cd1fd9672d65cc87f90e7bffbb115485379f89c80b125a9e90f29` |
| Manifest size / SHA-256 | **309,473** / `7936855184bf6e0d6177b3b3befcd219194f27363cc541708a6fbc584c585e2f` | **309,484** / `ebbeeb0996d8a524bdb5dbfdfd5206c62ee3eb4c198c580fee4549f8863fbc50` |
| Manifest `generatedAt` | `2026-12-21T20:51:17.075Z` | `2026-12-21T20:51:42.077Z` |
| Build exit / time, manifest `--verify` | 0 / 23,000 ms; exit 0, 1204 ms | 0 / 23,000 ms; exit 0, 613 ms |
| Bundled Node | **v24.15.0**, `darwin arm64` executed; binary universal **x86_64 + arm64** | same |
| Node SHA-256 | `ee9769a4925b98eeedb8b971d6d20a366ef4dc4a6b650c1cc4251a8ed1098ce8` | same |
| `ShallHost` SHA-256 | `bd7105842d2215131a7851d7676f307c76d2329310766b0b5de3be393a0a6148` | `125fc7543299a2650f13026aae85d8ffe161f5f56a538dea4b1853bf7221b298` |
| Launcher `Shall` SHA-256 | `5f17817be73abb8993ff08b3d479e280ffc605c224ee7d431eb336e93631a8df` | `5e75aff089d124c15e489fa6dc930cc0143dbac3d7355fadbf9db6bca5285cac` |

`app tree SHA-256` = SHA-256 over sorted lines `<fileSha256>  <path relative to .app root>\n` for the 1,389 files (equals the digest derived from the manifest's `app.files`). `symlinks SHA-256` = same for sorted `<linkPath> -> <target>\n` lines. An independent walk of each staged app produced identical file/symlink lists to the manifest.

Both channels' embedded `package-info.json` records `sourceCommit: a8289ccf23ee95b24484caea7df68ed1b9122d2e`, `sourceBranch: swarm/v64-final-dmg`, `sourceTrackedDirty: false`, `staging: true`, `signing: "ad-hoc"`, `notarized: false`, `developerId: false`. Input hashes in both manifests: host Swift source `1dae8d55…`, host build script `fe601927…`, package script `2cd30aaf…404e4b6ceb7756`, helpers `0b25866c…a36d0754d88d69d`, package-lock `35bb74bc…50136fef994ae4b37`.

### Manifest verification block (both channels)

`plistLint: true`, `codesignVerified: true`, `noPersonalData: true`, `structureMissing: []`, `dmgHdiutilVerify: true`, `dmgAttachCheck: true`, `bundleId` = channel id. `--verify` was run immediately after each build (exit 0) and again with millisecond timing afterwards (exit 0, JSON `{"ok":true,…}` matching the manifest + DMG hashes above).

## Structure, plist, signing

- **Structure:** all 20 required entries present (`structureMissing: []`); 63 SQL migrations (equals repo count), 28 `@shall/*` workspace symlinks pointing inside the bundle, bundled `hono` / `@hono/node-server` / `@shall/shall-store`, Arabic font, brand assets, game reference dist. No workspace `test(s)` paths, no `runtime-config` / `cli-profile-config` / `.env` / DB / `.git` inside either bundle (`noPersonalData: true`). `vendor/cezar` has 0 bundled files (uninitialized submodule).
- **Plist (both, 21 keys each; `plutil -lint` true):** `CFBundleExecutable=Shall`, `CFBundlePackageType=APPL`, `CFBundleShortVersionString=3.1.0`, `CFBundleVersion=301`, `LSMinimumSystemVersion=13.0`, `NSHighResolutionCapable=true`, `LSUIElement=false`, `NSPrincipalClass=NSApplication`, `NSAppTransportSecurity` allows local networking and insecure HTTP for `127.0.0.1`/`localhost`. Channel keys differ:
  - Stable: `CFBundleIdentifier=com.shall.controlcenter.personal`, `CFBundleName`/`CFBundleDisplayName=Shall Control Center`, `ShallChannel=stable`, `ShallProfileName=shall-control-center`, `ShallDefaultPort=3995`, `ShallBundledNodeVersion=v24.15.0`.
  - Development: `com.shall.controlcenter.dev`, `Shall Control Center Dev`, `development`, `shall-control-center-dev`, `3996`, `v24.15.0`.
- **Signing:** outer app, nested `ShallHost` and nested `Helpers/node` are all **ad-hoc** — `CodeDirectory flags=0x2(adhoc)`, `Signature=adhoc`, `TeamIdentifier=not set`. Outer identifiers are the channel ids; outer CDHash `082c11ba8d08263c86a9d5844c782f122141caa5` (Stable) / `e6e559a7bd5ee5efe7c88b9dd6ea684d001d07a9` (Development). `codesign --verify --deep --strict --verbose=4` exit 0 for both apps ("valid on disk", "satisfies its Designated Requirement"; nested `ShallHost` and `node` prepared/validated). `ShallHost` is Mach-O thin arm64; Node is Mach-O universal x86_64+arm64. Entitlements: none emitted. **DMG: unsigned** (`codesign --verify <dmg>` exit 1, "code object is not signed at all"); `hdiutil verify` passes.
- **Gatekeeper limit recorded:** `/usr/sbin/spctl --assess --type execute` on each app returns exit 3 / **rejected** — expected for an ad-hoc, non-notarized staging build; not a release and not a pass criterion.

## Bundled Node and throwaway-HOME launcher probe

`Contents/Helpers/node --version` → `v24.15.0`, `process.platform=darwin`, `process.arch=arm64`; `lipo -archs` → `x86_64 arm64`. Only the arm64 slice was executed.

For each built app, `Contents/MacOS/Shall` was invoked with a **throwaway HOME** under the temp base (`<temp-base>/probe-home-<channel>`) and `env -i HOME=… PATH=/usr/bin:/bin:/usr/sbin:/sbin TMPDIR=<temp-base>/tmpbuild LANG=en_US.UTF-8`:

- `--print-config` exit 0 → `<HOME>/Library/Application Support/<profile>/runtime-config` (Stable `shall-control-center`, Development `shall-control-center-dev`); config mode `0600`, profile dir `0700`; `cli-profile-config` also written. Config `SHALL_ROOT` / `SHALL_NODE_BIN` point inside its own staged app.
- `--check-config` exit 0 → `configuration ok`, `port=3995` (Stable) / `port=3996` (Development). No window opened, no runtime started, owner profile untouched.

## Independent DMG attach check (no launch)

For each DMG: `hdiutil attach -nobrowse -noautoopen -readonly -mountpoint <temp-mount> …` exit 0, root holds `<app>` and `Applications -> /Applications` (exact), mounted plist identity matches the channel, and an independent tree hash of the **mounted app equals the staged app** (files/symlinks/bytes/tree SHA exactly). `ShallHost`, launcher and `package-info.json` `cmp`-identical. `hdiutil detach` exit 0; no temp image remains attached. Stable attach 304 ms / detach 206 ms; Development attach 198 ms / detach 184 ms. `hdiutil imageinfo` → `Format: UDZO` (`UDIF read-only compressed (zlib)`). (The build script also runs its own hdiutil verify + attach check inside the build; both passed.)

## Default package tests + regression (run after the artifact builds)

| Command | Result | Runner duration |
|---|---|---|
| `node --test apps/local-runtime/test/v64-package.test.js` | **6 pass / 0 fail / 0 skipped**, exit 0 (includes Development app+DMG build, start via bundled Node on isolated free port, health, stop; Stable staging build `--no-dmg`) | 33,750.64 ms (wall 33,803 ms) |
| `node --test apps/local-runtime/test/v64-stable-package-cold.test.js` | **1 pass / 0 fail / 1 skipped**, exit 0 — launcher HOME contract passed; GUI cold-launch skipped by design (`SHALL_V64_COLD_GUI=1` opt-in) | 40.30 ms (wall 93 ms) |
| `node --test apps/local-runtime/test/v64-channel-isolation.test.js` | **1 pass / 0 fail / 1 skipped**, exit 0 — launcher channel-isolation contract passed; two-GUI-app test skipped by design (`SHALL_V64_CHANNEL_ISOLATION=1` opt-in) | 42.73 ms (wall 89 ms) |
| `node --test apps/local-runtime/test/v63-installer.test.js apps/local-runtime/test/v63-native-host-static.test.js apps/local-runtime/test/v63-runtime-profile.test.js` | **23 pass / 0 fail / 0 skipped**, exit 0 (regression) | 4,603.69 ms (wall 4,659 ms) |

**Total: 33 tests — 31 pass, 0 fail, 2 skipped (opt-in GUI only); wall 38,644 ms.** The tests use their own temp dirs/HOME and free ports; `v64-package.test.js` starts only a packaged Development runtime in a temp HOME and never connects to 3995.

## Owner runtime / 3995 isolation

No build, verify, launcher probe or test connected to port 3995 or wrote the owner profile. The owner listener was observed read-only with `lsof -nP -iTCP:3995 -sTCP:LISTEN` before builds and after tests: **127.0.0.1:3995, PID 73412, unchanged**. Stable's default 3995 is only baked into plist/launcher metadata in the temp output; the probe's generated configs live under throwaway HOME directories in the temp base. No temp-app process remains running.

## Honest limits (not claimed)

- **Ad-hoc staging only.** No Developer ID, no notarization, no Gatekeeper distribution claim; `spctl --assess` rejected both apps (exit 3), as expected. Nothing installed into `/Applications`. DMGs themselves are unsigned.
- **macOS 27.0.1 (26A434) arm64 only.** Bundled Node is universal but only the arm64 slice was executed.
- **No GUI window smoke of these final artifacts.** Build self-check and this report ran `Shall --check-config` only; default `v64-package.test.js` started the packaged Development runtime via the bundled Node CLI (health/stop) and passed, but the two opt-in GUI suites were skipped. Prior GUI evidence for other builds remains in `v64-stable-package-cold-2026-12-21.json` / `v64-channel-isolation-2026-12-21.json`; it is not re-proven here.
- **`vendor/cezar` is an uninitialized empty submodule** (0 bundled files); Cezar cockpit and git-worktree features in the packaged runtime remain unavailable as previously documented.
- **DMG bytes are not claimed bit-reproducible** across runs (hdiutil UUID/timestamps); one build per channel is hashed here.
- Build used host npm 11.12.1 and Node v24.15.0 (`/usr/local/bin`), `npm ci --omit=dev --ignore-scripts`; no dependency install scripts executed; npm cache/network assumed available.
- Temp outputs/logs are kept only in the temp base and are **not committed**; no app/DMG/manifest binaries are in git. Only the two new files in `Scope` were added.

## Reproduce / resume

1. From `.worktrees/worker-83-final-dmg` at `a8289cc` (branch `swarm/v64-final-dmg`), run the two build commands and the two `--verify` commands above (temp output dirs).
2. Run the four test commands above; totals 31 pass / 2 skip / 0 fail.
3. Inspect `reports/evidence/v64-final-dmg-2026-12-22.json` (`artifacts.stable` / `artifacts.development`, `tests`, `limits`, `ownerRuntimeIsolation`).
4. Outstanding (not in this scope): GUI launch smoke of these exact final temp artifacts; Developer ID signing/notarization; x86_64 execution; committing/publishing DMGs (binaries deliberately not committed). Lead should inspect and merge this branch; do not merge/push from the worker.
