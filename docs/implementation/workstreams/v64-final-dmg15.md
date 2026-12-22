# V6.4 Final DMG 15 — latest-main Stable + Development full package verification at main `405121d`

**Status:** VERIFIED_TEST (staging, ad-hoc only) · **Date:** 2026-12-22 GST (2026-12-22 11:59–12:04 UTC) · **Branch:** `swarm/v64-final-dmg15` · **Base/commit:** `405121d8381e1058a27b572a03db1c15520b851c`
**Timeline:** tree `tree-4f4d64d567ae884a` · task `v64-final-dmg15`.
**Scope:** new `reports/evidence/v64-final-dmg15-2026-12-22.json` and this handoff only. `scripts/package-macos-dmg.sh`, `scripts/v64-package-helpers.mjs`, Swift, `app.js`, `v3-client.js`, `memory.js`, `templates.js`, tests, installed apps and owner runtime were **not** edited by this worker. The worktree was clean at `405121d` before the builds; only the two scope files were added after verification. Nothing was merged, pushed or installed.

## Result

Both channels were packaged from the same clean commit `405121d` in fresh temp output directories with an `env -i` minimal environment: a full `.app` + UDZO DMG + `package-manifest.json` each. Both manifests re-verified explicitly with `--verify` exit 0 (JSON `"ok":true`). Independent walks of the staged apps matched the manifests exactly (files, symlinks, bytes, hashes), and both DMGs mounted read-only with app trees byte-identical to the staged apps (`hdiutil verify` VALID, attach/detach exit 0). Default package + regression suites: **34 tests — 32 pass, 0 fail, 2 skipped (opt-in GUI only)**, all on the first attempt. Additional changed-scope suite for the w197 Swift multi-window host: **8 tests — 8 pass, 0 fail, 0 skipped**, including the opt-in-by-host `swiftc` typecheck of `ShallHost.swift`. No packaging defect reproduced.

This report **supersedes** `reports/evidence/v64-final-dmg14-2026-12-22.json` and `docs/implementation/workstreams/v64-final-dmg14.md` (base `c3dc762b1a0da5373586a69d6d5680632bd1e675`). Source between the two bases includes **w193**'s opt-in real-model queue/Goal test + evidence + docs (no packaged runtime content change) and **w197**'s Swift native-host multi-window implementation (`packaging/macos/native/ShallHost.swift`; rebuilt `ShallHost` binary). Against final-dmg14 app builds the manifest path set has **0 added files, 0 removed files, 5 changed files per channel**, and **+48,480 bytes per channel** (app files 1,450 → 1,450). Changed files (same both channels): `Contents/MacOS/ShallHost`, `Contents/Resources/PACKAGE-NOTICE.md`, `Contents/Resources/package-info.json`, `Contents/_CodeSignature/CodeDirectory`, `Contents/_CodeSignature/CodeResources`. These match the source moved between `c3dc762` and `405121d`: only `packaging/macos/native/ShallHost.swift` (w197) changed as a package input; the other four files are the regenerated commit-stamped notice/info and code seal. Migration count remains **66** (unchanged) with head **`0066_v64_template_ownership.sql`**; the symlink set is unchanged (30, same digest); launcher, bundled Node and node hash are unchanged. All app/DMG/manifest/tree hashes and outer CDHashes are new per channel because the host binary and the bundled runtime content/stamping changed.

> **DMG size note:** the Stable DMG is **106,569,313** bytes vs **101,774,137** in final-dmg14 (+4,795,176), and Development is **106,571,786** bytes vs **101,772,113** (+4,799,673), while both staged apps grew 48,480 bytes each. `hdiutil imageinfo` shows compressed-in-use Stable 94,840,718 → 94,857,585, wasted 6,908,426 → 11,686,498; Development compressed-in-use 94,832,130 → 94,858,720, wasted 6,914,990 → 11,687,415; total bytes 319,639,552 → 319,693,824. `hdiutil verify` passes and both mounted app trees equal their staged apps exactly (no added payload). Recorded as hdiutil chunking/compression variance (DMG bytes are not claimed bit-reproducible), not as a packaging defect.

**Evidence:** `reports/evidence/v64-final-dmg15-2026-12-22.json` — **55,962 bytes**, SHA-256 `0d18ccb11d3220927b2f6e3ee91fd432d8f0d8bced97c072cd66300c324f1b6e`, `verdict: "pass"`, `generatedAt: 2026-12-22T12:04:25.220Z`.
**Temp base kept (not committed, may disappear):** `/private/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v64-final-dmg15-2026-12-22.8sk1KA/` (realpath; `stable/`, `development/`, `logs/`, `attach-stable/`, `attach-development/`, `probe-home-stable/`, `probe-home-development/`, `tmpbuild/`, `independent-verify.mjs`, `attach-check.mjs`, `facts-capture.sh`, `run-timed.sh`, `make-evidence15.mjs`).

## Commands (build-time, minimal env)

```bash
env -i HOME=/Users/shall PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin \
  TMPDIR=/private/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v64-final-dmg15-2026-12-22.8sk1KA/tmpbuild LANG=en_US.UTF-8 \
  /bin/bash scripts/package-macos-dmg.sh --channel stable --output /private/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v64-final-dmg15-2026-12-22.8sk1KA/stable

env -i HOME=/Users/shall PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin \
  TMPDIR=/private/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v64-final-dmg15-2026-12-22.8sk1KA/tmpbuild LANG=en_US.UTF-8 \
  /bin/bash scripts/package-macos-dmg.sh --channel development --output /private/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v64-final-dmg15-2026-12-22.8sk1KA/development

env -i HOME=/Users/shall PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin \
  TMPDIR=/private/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v64-final-dmg15-2026-12-22.8sk1KA/tmpbuild LANG=en_US.UTF-8 \
  /bin/bash scripts/package-macos-dmg.sh --verify /private/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v64-final-dmg15-2026-12-22.8sk1KA/<channel>/package-manifest.json
```

`env -i` was used (no ambient `PORT`/`SHALL_*`/other variables). `HOME` was kept only for npm cache/git tooling; the packager's launcher self-check uses a throwaway probe HOME inside its own work dir. No app window was launched and nothing connected to 3995/3996 or wrote either owner profile. Builds ran from the assigned worktree at `405121d`; `git status` was empty before the builds (only the tracked revision `405121d`) and showed only the two new scope files after them.

## Artifacts (one build per channel, from `405121d`)

| | Stable | Development |
|---|---|---|
| App | `Shall Control Center.app` | `Shall Control Center Dev.app` |
| Bundle ID | `com.shall.controlcenter.personal` | `com.shall.controlcenter.dev` |
| Channel / profile | `stable` / `shall-control-center` | `development` / `shall-control-center-dev` |
| Default port (plist/launcher) | **3995** | **3996** |
| Version / build | `3.1.0` / `301` | `3.1.0` / `301` |
| App files / symlinks | **1,450 / 30** | **1,450 / 30** |
| App total bytes | **269,432,922** | **269,432,962** |
| App tree SHA-256 | `d0c162d4a4c80f94e73fef40f0ed2978f3d7a48201b0e73ffe4980268c9a5af6` | `119a9ff1a19915b4574f4ce3ad531950d9d72b300639857079a13e750076c315` |
| Symlinks SHA-256 (both) | `2014bf518c857db335c0797b4a351359ab0507a234c980b527ff034f1d839547` | same |
| DMG file | `Shall-Control-Center-3.1.0.dmg` | `Shall-Control-Center-Dev-3.1.0.dmg` |
| DMG size / SHA-256 | **106,569,313** / `44de00f11dd0552d693d17debc1ea80a645a6506cf05f764109da3bc8d7e9a81` | **106,571,786** / `b47a101f595833ae75c5223e6a5fdef7e1d9b87c0dd58f97ef7b415efde8a8dd` |
| Manifest size / SHA-256 | **322,818** / `e985c599d18940764d69c906759c36803085b731b491d790a1e26ad1f4541432` | **322,829** / `50e26376d5192ed432e913268c0666307af58b8f48b66a1ec9b79e063a673028` |
| Manifest `generatedAt` | `2026-12-22T12:00:18.188Z` | `2026-12-22T12:01:00.068Z` |
| Build exit / time, manifest `--verify` | 0 / 38,043 ms; exit 0, 887 ms | 0 / 35,178 ms; exit 0, 525 ms |
| Bundled Node | **v24.15.0**, `darwin arm64` executed; binary universal **x86_64 + arm64** | same |
| Node SHA-256 | `ee9769a4925b98eeedb8b971d6d20a366ef4dc4a6b650c1cc4251a8ed1098ce8` | same |
| `ShallHost` SHA-256 | `e516c6c5fc2c874c7c6338133d1afe15230c7b110d10c9b68f0d1dda49416de0` | `e5ef31af840063b85f273da0c2e0679613990e5301cbda0ef2c76f1594785c42` |
| Launcher `Shall` SHA-256 | `5f17817be73abb8993ff08b3d479e280ffc605c224ee7d431eb336e93631a8df` | `5e75aff089d124c15e489fa6dc930cc0143dbac3d7355fadbf9db6bca5285cac` |
| Outer app CDHash | `f9789b6725077bc6fc46fec63fb2acf1832c6279` | `9755151f4cb4c6d49f3e620eba0dbce973b84e92` |
| `packageInfoSha256` (manifest input) | `7cd89ed3c07f1d55d66a51f783d5f9c3c8fa97ba0087fad3b9cd92a72c1a5679` | `6d8dfe2f61b0032d3046beff57d2238cbe02c76833d0ef042b2abe27af209cde` |

`app tree SHA-256` = SHA-256 over the independent walk's file lines `<fileSha256>  <path relative to .app root>\n` in walk order (same walker/order as the manifest and the prior final-dmg reports); `symlinks SHA-256` = same for lines `<linkPath> -> <target>\n`. An independent walk of each staged app produced exactly the same file/symlink lists as the manifest, and the manifest-derived digest equals the disk digest.

Both channels' embedded `package-info.json` records `sourceCommit: 405121d8381e1058a27b572a03db1c15520b851c`, `sourceBranch: swarm/v64-final-dmg15`, `sourceTrackedDirty: false`, `staging: true`, `signing: "ad-hoc"`, `notarized: false`, `developerId: false`. Input hashes in both manifests: host Swift source `67f96c79…d3be1f` (**changed** from `c5aede11…cb4316` at final-dmg14), host build script `fe601927…03108`, package script `2cd30aaf…b7756`, helpers `0b25866c…8d69d`, package-lock `1eeb40ac…2eaa8` — all others unchanged since final-dmg14. `packageInfoSha256` differs per channel (see table). Delta vs final-dmg14: 0 added, 0 removed, 5 changed per channel (+48,480 total bytes per channel; app files 1,450 → 1,450); migrations 66 → 66 with head `0066_v64_template_ownership.sql`. DMG deltas: Stable +4,795,176 bytes, Development +4,799,673 bytes (see size note above). `git log c3dc762..405121d` has 22 commits; the only package-input source change is `packaging/macos/native/ShallHost.swift`.

### Manifest verification block (both channels)

`plistLint: true`, `codesignVerified: true`, `noPersonalData: true`, `structureMissing: []`, `dmgHdiutilVerify: true`, `dmgAttachCheck: true`; `bundleId` = channel id. All boolean verification flags true (`structure.verificationFlagsAllTrue: true`). Explicit `--verify` runs after the builds returned exit 0 with JSON `{"ok":true,"appFiles":1450,"symlinks":30,"totalBytes":269432922|269432962,"plistLint":true,"codesignVerified":true,"dmg":{…}}` matching the manifest + DMG hashes above. The packaging script also re-hashes its own finished output via the same verify code path at the end of each build.

## Structure, plist, signing

- **Structure:** all 20 required entries present (the helper's `verifyAppStructure` list has 20 entries; `requiredEntriesAllPresentOnDisk: true`), `structureMissing: []`; **66 SQL migrations (equals repo count 66; bundled migration filename list equals repo list)**, head **`0066_v64_template_ownership.sql`**; 28 `@shall/*` workspace symlinks pointing inside the bundle, bundled `hono` / `@hono/node-server` package files plus the `@shall/shall-store` workspace symlink, Arabic font, brand assets, game reference dist. No workspace `test(s)` paths, no `runtime-config` / `cli-profile-config` / `.env` / `.sqlite` / `.db` / `.pem` / `.key` / `.git` inside either bundle. Independent payload scan: **0** forbidden-path matches, **0** traversal entries, **0** home/worktree-path content hits (also `grep -a -r -l` over every staged file incl. the ~241 MB node binary: 0 files per channel), **0** dangling/escaping symlinks, no DB/env/runtime-config files. `noPersonalData: true`, `hasPrebakedRuntimeConfig: false`. `vendor/cezar` has 0 bundled files (uninitialized submodule). Note: `structure.hasBundledHono` is `true` (hono and @hono/node-server are file entries; @shall/shall-store is a workspace symlink). The w197 Swift multi-window host change is present in both bundles as the rebuilt `Contents/MacOS/ShallHost` binary; no files were added or removed.
- **Plist (both, 21 keys each; `plutil -lint` OK):** `CFBundleExecutable=Shall`, `CFBundlePackageType=APPL`, `CFBundleShortVersionString=3.1.0`, `CFBundleVersion=301`, `LSMinimumSystemVersion=13.0`, `NSHighResolutionCapable=true`, `LSUIElement=false`, `NSPrincipalClass=NSApplication`, `NSAppTransportSecurity` allows local networking and insecure HTTP for `127.0.0.1`/`localhost`. Channel keys differ:
  - Stable: `CFBundleIdentifier=com.shall.controlcenter.personal`, `CFBundleName`/`CFBundleDisplayName=Shall Control Center`, `ShallChannel=stable`, `ShallProfileName=shall-control-center`, `ShallDefaultPort=3995`, `ShallBundledNodeVersion=v24.15.0`.
  - Development: `com.shall.controlcenter.dev`, `Shall Control Center Dev`, `development`, `shall-control-center-dev`, `3996`, `v24.15.0`.
- **Signing:** outer app, nested `ShallHost` and nested `Helpers/node` are all **ad-hoc** — `CodeDirectory flags=0x2(adhoc)`, `Signature=adhoc`, `TeamIdentifier=not set`. Outer identifiers are the channel ids; outer CDHash `f9789b6725077bc6fc46fec63fb2acf1832c6279` (Stable) / `9755151f4cb4c6d49f3e620eba0dbce973b84e92` (Development); sealed resources files 1,474 each; `Info.plist entries=21`. `codesign --verify --deep --strict --verbose=4` exit 0 for both apps ("valid on disk", "satisfies its Designated Requirement"). `ShallHost` is Mach-O thin arm64 (CDHash `4e4c5094…` stable / `f50a1017…` dev); Node is Mach-O universal x86_64+arm64 (CDHash `5bcdbde6…`). Entitlements: none emitted. **DMG: unsigned** (`codesign --verify <dmg>` exit 1, "code object is not signed at all"); `hdiutil verify` passes; `hdiutil imageinfo` → `Format: UDZO`.
- **Gatekeeper limit recorded:** `/usr/sbin/spctl --assess --type execute` on each app returns exit 3 / **rejected** — expected for an ad-hoc, non-notarized staging build; not a release and not a pass criterion.

## Bundled Node and throwaway-HOME launcher probe

`Contents/Helpers/node --version` → `v24.15.0`, `process.platform=darwin`, `process.arch=arm64`; `lipo -archs` → `x86_64 arm64`. Only the arm64 slice was executed.

For each built app, `Contents/MacOS/Shall` was invoked with a **throwaway HOME** under the temp base (`<temp-base>/probe-home-<channel>`) and `env -i HOME=… PATH=/usr/bin:/bin:/usr/sbin:/sbin TMPDIR=<temp-base>/tmpbuild LANG=en_US.UTF-8`:

- `--print-config` exit 0 → `<HOME>/Library/Application Support/<profile>/runtime-config` (Stable `shall-control-center`, Development `shall-control-center-dev`; printed path equals expected); config mode `0600`, `cli-profile-config` mode `0600`, profile dir `0700`; `cli-profile-config` also written; stderr empty.
- `--check-config` exit 0 → `configuration ok`, `port=3995` (Stable) / `port=3996` (Development); config `SHALL_ROOT` / `SHALL_NODE_BIN` point inside its own staged app; log path inside its throwaway HOME. No window opened, no runtime started, owner profiles untouched.
- Probe timings: Stable --print-config 58 ms, --check-config 59 ms; Development --print-config 50 ms, --check-config 58 ms.

## Independent DMG attach check (no launch)

For each DMG: `hdiutil attach -nobrowse -noautoopen -readonly -mountpoint <temp-mount> …` exit 0, root holds `<app>` and `Applications -> /Applications` (exact), mounted plist identity matches the channel, and an independent tree hash of the **mounted app equals the staged app** (files/symlinks/bytes/tree SHA exactly; file list and symlink list both equal). `ShallHost`, launcher, `node` and `package-info.json` `cmp`-identical. `hdiutil detach` exit 0; mount dirs empty afterwards; no temp image remains attached and `hdiutil info` has 0 entries matching the temp base. Stable attach 298 ms / detach 224 ms; Development attach 306 ms / detach 172 ms; `hdiutil imageinfo` → `Format: UDZO`. Mounted tree SHA-256 equals the staged values above (Stable `d0c162d4…c9a5af6`, Development `119a9ff1…076c315`).

## Default package tests + regression (run after the artifact builds)

| Command | Result | Runner duration |
|---|---|---|
| `node --test apps/local-runtime/test/v64-package.test.js` | **6 pass / 0 fail / 0 skipped**, exit 0 (includes Development app+DMG build, start via bundled Node on an isolated free port, health, stop; Stable staging build `--no-dmg`) | 64,047.382833 ms (wall 64,137 ms) |
| `node --test apps/local-runtime/test/v64-stable-package-cold.test.js` | **2 tests — 1 pass / 0 fail / 1 skipped**, exit 0 — launcher HOME contract passed; GUI cold-launch skipped by design (`SHALL_V64_COLD_GUI=1` opt-in) | 52.397792 ms (wall 92 ms) |
| `node --test apps/local-runtime/test/v64-channel-isolation.test.js` | **3 tests — 2 pass / 0 fail / 1 skipped**, exit 0 — launcher channel-isolation contract and owner-log leak check passed; two-GUI-app test skipped by design (`SHALL_V64_CHANNEL_ISOLATION=1` opt-in) | 50.462458 ms (wall 91 ms) |
| `node --test apps/local-runtime/test/v63-installer.test.js apps/local-runtime/test/v63-native-host-static.test.js apps/local-runtime/test/v63-runtime-profile.test.js` | **23 pass / 0 fail / 0 skipped**, exit 0 (regression) | 5,493.812458 ms (wall 5,533 ms) |

**Total: 34 tests — 32 pass, 0 fail, 2 skipped (opt-in GUI only); wall 69,853 ms (sum runner duration 69,644.055541 ms).** All four commands exited 0 on the first attempt under the shell ambient env (`TMPDIR=/var/folders/67/.../T/`, `LANG=C.UTF-8`); `testAttempts` is `[]` (no retry needed). The tests use their own temp dirs/HOME and free ports; `v64-package.test.js` starts only a packaged Development runtime in a temp HOME and never connects to 3995 or 3996.

**Additional changed-scope tests at `405121d` (not counted in the 34-test default set; cover the w197 Swift host delta and handoff):**

| Command | Result | Runner duration |
|---|---|---|
| `node --test apps/local-runtime/test/v64-multiwindow.test.js` | **8 pass / 0 fail / 0 skipped**, exit 0 — source contracts for the single NSWindow/WKWebView factory, explicit File/Dock/toolbar New Window + Open Project in New Window, per-window title/toolbar/frame autosave, close isolation, unchanged single host/runtime/lifecycle, handoff honesty; includes `swiftc` typecheck of `ShallHost.swift` for macOS 13+ | 1,224.391125 ms (wall 1,262 ms) |

**Delta total: 8 tests — 8 pass, 0 fail, 0 skipped; wall 1,262 ms (runner sum 1,224.391125 ms); exit 0 on the first attempt** (`additionalChangedScopeTotals` in the evidence). These are source-contract and compile checks only; **no live GUI was exercised**. The w193 `v65-real-model-queue-e2e.test.js` is opt-in (`SHALL_V65_REAL_MODEL_QUEUE_E2E=1`, local Ollama) and was not rerun in this packaging pass; its committed evidence remains `reports/evidence/v65-real-model-queue-e2e-2026-12-22.json`.

## Owner runtime / 3995–3996 isolation

No build, verify, launcher probe or test connected to port 3995/3996 or wrote either owner profile. Owner listeners were observed read-only with `lsof -nP -iTCP:<port> -sTCP:LISTEN` before the builds (`2026-12-22T11:59:41Z`, after creating the temp base) and after tests (`2026-12-22T12:03:13Z`): **127.0.0.1:3995 PID 59006 (node)** and **127.0.0.1:3996 PID 59123 (node)**, both unchanged during this run. (The PIDs differ from the final-dmg14 snapshot's 46525/46659 because the owner listeners were restarted between the two runs; only stability within this run is claimed.) Stable's default 3995 and Development's 3996 are only baked into plist/launcher metadata in the temp output; the probe's generated configs live under throwaway HOME directories in the temp base. No temp-app process remains running, no temp DMG is mounted (post-checks at 12:03:13Z: 0 hdiutil entries matching the temp base, 0 temp app processes, attach dirs empty), and `/Applications` has no Shall entry. (`tmpbuild` retains only the npm `node-compile-cache` directory.)

## Honest limits (not claimed)

- **Ad-hoc staging only.** No Developer ID, no notarization, no Gatekeeper distribution claim; `spctl --assess` rejected both apps (exit 3), as expected. Nothing installed into `/Applications`. DMGs themselves are unsigned.
- **macOS 27.0.1 (26A434) arm64 only.** Bundled Node is universal but only the arm64 slice was executed.
- **No GUI/live verification of these exact final artifacts.** Build self-check and this report ran `Shall --check-config` only; default `v64-package.test.js` started a separately built packaged Development runtime via the bundled Node CLI (health/stop) and passed, but the two opt-in GUI suites were skipped. The additional w197 multi-window suite is source-contract + `swiftc` typecheck only, no live UI. Prior GUI evidence for other builds remains in `v64-stable-package-cold-2026-12-21.json` / `v64-channel-isolation-2026-12-21.json`; it is not re-proven here.
- **`vendor/cezar` is an uninitialized empty submodule** (0 bundled files); Cezar cockpit and git-worktree features in the packaged runtime remain unavailable as previously documented.
- **DMG bytes are not claimed bit-reproducible** across runs (hdiutil UUID/timestamps); one build per channel is hashed here. DMG deltas vs final-dmg14: Stable +4,795,176 bytes, Development +4,799,673 bytes; `hdiutil imageinfo` shows compressed-in-use 94,840,718 → 94,857,585 (Stable) and 94,832,130 → 94,858,720 (Development) while wasted bytes rose sharply (see size note), `hdiutil verify` passes, and each mounted app tree equals its staged app exactly — chunking/compression variance, not added payload.
- **DMG is not code-signed** (`codesign --verify` reports "code object is not signed at all"); only the app bundle and its nested binaries are ad-hoc signed. `hdiutil verify` and read-only attach checks passed.
- **Build used host npm 11.12.1 and Node v24.15.0** (`/usr/local/bin`), `npm ci --omit=dev --ignore-scripts --no-audit --no-fund`; no dependency install scripts executed; npm cache/network assumed available.
- **Temp outputs/logs are kept only in the temp base and are not committed**; no app/DMG/manifest binaries are in git. Only the two new files in `Scope` were added.
- **Packaging/build tooling unchanged; only host Swift source changed.** `scripts/package-macos-dmg.sh`, `scripts/v64-package-helpers.mjs`, `scripts/build-macos-native-host.sh` and `package-lock.json` are hash-identical to final-dmg14 at `c3dc762`. Only `packaging/macos/native/ShallHost.swift` changed (`c5aede11…cb4316` → `67f96c79…d3be1f`, from the merged w197 multi-window host). Delta vs final-dmg14: 0 added files, 0 removed, 5 changed per channel, +48,480 bytes; migrations 66 → 66, head `0066_v64_template_ownership.sql`. w193's real-model queue/Goal test + evidence + docs landed in source between the bases but added no packaged runtime content; its opt-in live Ollama suite was not rerun here.
- **Default package suites** ran on the first attempt with the shell default TMPDIR: 34 tests, 32 pass, 0 fail, 2 skipped (opt-in GUI only); no `testAttempts` retry was needed.
- **Additional changed-scope suite** ran on the first attempt: `v64-multiwindow.test.js` 8 tests, 8 pass, 0 fail, 0 skipped (source contracts + `swiftc` typecheck; no live GUI). It is not counted in `testTotals`; `additionalChangedScopeTotals` records it.
- **Superseded prior report:** `v64-final-dmg14` at `c3dc762` (66 migrations, w189 `draftPendingKey` delta) is retained as history; this report reflects current `405121d` main and records the merged w193 test/evidence/docs and w197 Swift multi-window host implementation.

## Reproduce / resume

1. From `.worktrees/worker-199-final-dmg15` at `405121d` (branch `swarm/v64-final-dmg15`), run the two build commands and the two `--verify` commands above (fresh temp output dirs).
2. Run the four default test commands above under the shell default TMPDIR; totals 32 pass / 2 skip / 0 fail. Optionally run the changed-scope suite `node --test apps/local-runtime/test/v64-multiwindow.test.js`; totals 8 pass / 0 skip / 0 fail.
3. Inspect `reports/evidence/v64-final-dmg15-2026-12-22.json` (`artifacts.stable` / `artifacts.development`, `shared`, `tests`, `additionalChangedScopeTests`, `testAttempts`, `limits`, `ownerRuntimeIsolation`, `priorReportComparison`).
4. Outstanding (not in this scope): GUI launch smoke of these exact final temp artifacts; opt-in GUI cold/channel-isolation suites; Developer ID signing/notarization; x86_64 execution; committing/publishing DMGs (binaries deliberately not committed). Lead should inspect and merge this branch (evidence commit SHA is reported in the worker completion message); do not merge/push from the worker.
