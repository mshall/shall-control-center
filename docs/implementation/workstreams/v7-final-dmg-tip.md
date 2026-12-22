# V7 Final DMG Tip — latest-main Stable + Development full package verification at main `14a47e5`

**Status:** VERIFIED_TEST (staging, ad-hoc only) · **Date:** 2026-12-22 GST (17:08–17:13 UTC) · **Branch:** `swarm/v7-tip-dmg` · **Base/commit:** `14a47e5891b028897d1a4d1267f72b32589f7016`
**Timeline:** tree `tree-5b69afa374319480` · task `v7-qualification/e3-release-gates`.
**Scope:** new `reports/evidence/v7-final-dmg-tip-2026-12-22.json` and this handoff only. `scripts/package-macos-dmg.sh`, `scripts/v64-package-helpers.mjs`, Swift, `app.js`, `v3-client.js`, tests, installed apps and owner runtime were **not** edited by this worker. The worktree was clean at `14a47e5` before the builds; only the two scope files were added after verification. Nothing was merged, pushed or installed.

## Result

Both channels were packaged from the same clean commit `14a47e5` in fresh temp output directories with an `env -i` minimal environment: a full `.app` + UDZO DMG + `package-manifest.json` each. Both manifests re-verified explicitly with `--verify` exit 0 (JSON `"ok":true`). Independent walks of the staged apps matched the manifests exactly (files, symlinks, bytes, hashes), and both DMGs mounted read-only with app trees byte-identical to the staged apps (`hdiutil verify` VALID, attach/detach exit 0). Default package + regression suites: **34 tests — 32 pass, 0 fail, 2 skipped (opt-in GUI only)**, all on the first attempt. Additional changed-scope unit suites for the tip deltas: **17 tests — 17 pass, 0 fail, 0 skipped**.

This report **supersedes** `reports/evidence/v7-final-dmg-2026-12-22.json` and `docs/implementation/workstreams/v7-final-dmg.md` (base `4ff938aa1090bbce44b6c6acd3f28f3050584d46`; prior evidence sha256 `e08d61b1d3dc8f0d0a9a2146b1fe4b4380a7c7ef054829b4056083a00f359fda`, prior handoff sha256 `3f23e66d2c68a3d9ce6f1adbd1fd14cf6dc2f39fc6556a21a9fc63b00f2518a4`). Between the two bases are **16 commits** and they include **w243** (paired-device mobile transport + installable `/remote/` PWA shell), **w244** (white-tiled Windows `.ico`; the macOS `.icns` is **unchanged**) and **w245** (Remote Control Settings reads the additive `mobileTransport` truth and links `/remote/` with honest deployment limits). Against the v7-final-dmg app builds the manifest path set has **7 added files, 0 removed files, 11 changed files per channel**, and **+143,976 bytes per channel** (app files 1,470 → **1,477**; symlinks 30 unchanged). Migrations remain **67**, head **`0067_v66_schedules.sql`**. Scripts/helpers/host source/host build script/package-lock are hash-identical to v7-final-dmg; manifest inputs that changed are `packageInfoSha256` per channel only. **The white mac icon is unchanged at `d2e0451c…484c`.**

## Commands (build-time, minimal env)

```bash
env -i HOME=/Users/shall PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin \
  TMPDIR=/private/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v7-final-dmg-tip-2026-12-22.ZhagkM/tmpbuild LANG=en_US.UTF-8 \
  /bin/bash scripts/package-macos-dmg.sh --channel stable --output /private/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v7-final-dmg-tip-2026-12-22.ZhagkM/stable

env -i HOME=/Users/shall PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin \
  TMPDIR=/private/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v7-final-dmg-tip-2026-12-22.ZhagkM/tmpbuild LANG=en_US.UTF-8 \
  /bin/bash scripts/package-macos-dmg.sh --channel development --output /private/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v7-final-dmg-tip-2026-12-22.ZhagkM/development

env -i HOME=/Users/shall PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin \
  TMPDIR=/private/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v7-final-dmg-tip-2026-12-22.ZhagkM/tmpbuild LANG=en_US.UTF-8 \
  /bin/bash scripts/package-macos-dmg.sh --verify /private/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v7-final-dmg-tip-2026-12-22.ZhagkM/<channel>/package-manifest.json
```

`env -i` was used (no ambient `PORT`/`SHALL_*`/other variables). `HOME` was kept only for npm cache/git tooling; the packager's launcher self-check uses a throwaway probe HOME inside its own work dir. No app window was launched and nothing connected to 3995/3996 or wrote either owner profile. Builds ran from the assigned worktree at `14a47e5`; `git status` was empty before the builds (only the tracked revision `14a47e5`) and showed only the two new scope files after them.

## Artifacts (one build per channel, from `14a47e5`)

| | Stable | Development |
|---|---|---|
| App | `Shall Control Center.app` | `Shall Control Center Dev.app` |
| Bundle ID | `com.shall.controlcenter.personal` | `com.shall.controlcenter.dev` |
| Channel / profile | `stable` / `shall-control-center` | `development` / `shall-control-center-dev` |
| Default port (plist/launcher) | **3995** | **3996** |
| Version / build | `3.1.0` / `301` | `3.1.0` / `301` |
| App files / symlinks | **1,477 / 30** | **1,477 / 30** |
| App total bytes | **271,776,247** | **271,776,287** |
| App tree SHA-256 | `7d086b5ca8077770d5af791a236cb29a904ae9fe12a4d6f5fa06f53d284cf6e0` | `cb3f78490fa6c67a4badad335065868f9f686b027681928c601c70fceac847a7` |
| Symlinks SHA-256 (both) | `2014bf518c857db335c0797b4a351359ab0507a234c980b527ff034f1d839547` | same |
| DMG file | `Shall-Control-Center-3.1.0.dmg` | `Shall-Control-Center-Dev-3.1.0.dmg` |
| DMG size / SHA-256 | **108,320,432** / `574c0d9b5d4e6db2338ca68496f0381c285ddac1e339681b52b08eaf499f32ce` | **107,885,607** / `dc7dcdd003e2680e76b4c5cef6fc524a95148e309d6d31e7405952695802a703` |
| Manifest size / SHA-256 | **328,619** / `8cf415ce67302a45180fd792ccd3aec64c9c1d5979fb2dd42bcfd4237d5220dd` | **328,630** / `9c8b47a9cf2b048bb3bd1cdf7a4c5a91406357db6e7a2c3425286f421d920182` |
| Manifest `generatedAt` | `2026-12-22T17:09:23.072Z` | `2026-12-22T17:09:50.056Z` |
| Build exit / time, manifest `--verify` | 0 / 23,738 ms; exit 0, 646 ms | 0 / 24,659 ms; exit 0, 407 ms |
| Bundled Node | **v24.15.0**, `darwin arm64` executed; binary universal **x86_64 + arm64** | same |
| Node SHA-256 | `ee9769a4925b98eeedb8b971d6d20a366ef4dc4a6b650c1cc4251a8ed1098ce8` | same |
| `ShallHost` SHA-256 | `54e21a1fe17da9c50adcf8039bd9f2ed065ed6f02caf4c0689ff767fa09cafae` | `398f7936e2af6a5262943c29a3e8011dade826535f63ca1341dc97b311826524` |
| Launcher `Shall` SHA-256 | `5f17817be73abb8993ff08b3d479e280ffc605c224ee7d431eb336e93631a8df` | `5e75aff089d124c15e489fa6dc930cc0143dbac3d7355fadbf9db6bca5285cac` |
| Outer app CDHash | `7f8533814260b234f68e766409463258ed89599f` | `d7e57783b29654294a7c1c40c39d1084c2468340` |
| `packageInfoSha256` (manifest input) | `951495295144e28fd7353cfb8bf967bd8642c7d7bc43323dec9da716f9577bf7` | `d46ba4ef73927d5525fca5e46805118d319af9cabd4d5b53b384337066f65793` |

`app tree SHA-256` = SHA-256 over the independent walk's file lines `<fileSha256>  <path relative to .app root>\n` in walk order (same walker/order as the manifest and the prior final-dmg reports); `symlinks SHA-256` = same for lines `<linkPath> -> <target>\n`. An independent walk of each staged app produced exactly the same file/symlink lists as the manifest, and the manifest-derived digest equals the disk digest.

Both channels' embedded `package-info.json` records `sourceCommit: 14a47e5891b028897d1a4d1267f72b32589f7016`, `sourceBranch: swarm/v7-tip-dmg`, `sourceTrackedDirty: false`, `staging: true`, `signing: "ad-hoc"`, `notarized: false`, `developerId: false`. Input hashes in both manifests: host Swift source `1896b0d0fba71164ac2791eb8c3ac9967877f09b0b23304adc13600b42fd9e64`, host build script `fe601927ad031e17444651a78abf0e6e0e5125221dd7973383e555b1d0033108`, package script `2cd30aafb9a333bd8f0cde13438dea9a6039f03164caf25ece404e4b6ceb7756`, helpers `0b25866c59d8ae1c3c92051fadf373841347b00764bd842aea36d0754d88d69d`, package-lock `1eeb40ac8eb8390529087685dc8f22eb42b513132a64f1d6a1bfc36d3992eaa8` — all identical to v7-final-dmg. Only `packageInfoSha256` changed per channel.

### Delta vs v7-final-dmg at `4ff938a`

- **Added (7):** the six w243 `/remote` PWA assets — `Contents/Resources/runtime/apps/local-runtime/src/remote-mobile/{app.js,index.html,manifest.webmanifest,style.css,sw.js}` and `Contents/Resources/runtime/apps/local-runtime/src/remoteMobile.js` — plus the w244 Windows icon `Contents/Resources/runtime/brand/shall-53B/derivatives/windows/Shall.ico` (15,284 bytes, sha256 `89163d6aa431d7a938e42551cc0875c67d59f28ec146306c923f0d7a06fc2b46`).
- **Removed:** 0.
- **Changed (11):** `Contents/Resources/PACKAGE-NOTICE.md`, `Contents/Resources/package-info.json`, `Contents/Resources/runtime/apps/local-runtime/src/app.js`, `.../v3-client.js`, `.../v3-style.css`, `.../v7RemoteRuntime.js`, `.../brand/shall-53B/manifest.json`, `.../scripts/build-brand-assets.mjs`, `.../scripts/build-windows-portable.mjs`, `Contents/_CodeSignature/CodeDirectory`, `Contents/_CodeSignature/CodeResources`.
- **Unchanged:** 67 migrations (head `0067_v66_schedules.sql`), `Contents/Resources/Shall.icns` + runtime brand `macos/Shall.icns` (still `d2e0451c260e6c72bdd8d6b84b8c8a2e6830a736ecbc7858a9c2b5735c63484c`), `ShallHost`, launcher `Shall`, bundled Node. App total bytes **+143,976** per channel.
- **DMG size delta:** Stable `107,224,513 → 108,320,432` (**+1,095,919** bytes), Development `107,224,210 → 107,885,607` (**+661,397** bytes). App growth is +143,976 both channels; `hdiutil imageinfo` compressed-in-use `95,517,478 → 95,574,274` (Stable), `95,519,136 → 95,578,822` (Dev); wasted `11,681,682 → 12,720,805` (Stable), `11,679,721 → 12,280,779` (Dev); image total `322,230,272 → 322,446,848` both. `hdiutil verify` passes and each mounted app tree equals its staged app exactly. DMG bytes are not claimed bit-reproducible; the per-channel file-size delta is recorded as hdiutil chunking/compression variance, not a packaging defect. Manifest sizes `327,103/327,114 → 328,619/328,630`.

### Remote `/remote/` PWA assets in the app list (new in this tip)

Both channels' `app.files` contain all six w243 files; each is sha256-equal to its repo source:

| Bundled path (under `Contents/Resources/runtime/`) | Bytes | SHA-256 |
|---|---:|---|
| `apps/local-runtime/src/remote-mobile/app.js` | 40,769 | `1c36e3648ec2937d0fea5193ac9c3aae260843d18b633bd37f7b49f8837cb4dd` |
| `apps/local-runtime/src/remote-mobile/index.html` | 9,949 | `7c60640d993a099e0adb1300ec7c10695fd714e7b782286c2effdfc5e64d7d6b` |
| `apps/local-runtime/src/remote-mobile/manifest.webmanifest` | 858 | `ff8fbac8933ed1743047d86d025908d5a7477da8dc01740f71f80893be9ac605` |
| `apps/local-runtime/src/remote-mobile/style.css` | 8,774 | `eeaff846a666c25f3415bf67811b7f89b95b39d8c094d38e8b96ca6841c33b87` |
| `apps/local-runtime/src/remote-mobile/sw.js` | 1,776 | `6d40f4e250e71f182f7482cbf2af606e77e6602a5535eeb775e98badd99af0f9` |
| `apps/local-runtime/src/remoteMobile.js` | 35,846 | `acc0b47ce12f830fae10e483a6fdeb6c69c8e05081bab14fdd60b65754e48558` |
| `brand/shall-53B/derivatives/windows/Shall.ico` | 15,284 | `89163d6aa431d7a938e42551cc0875c67d59f28ec146306c923f0d7a06fc2b46` |

This is a file-list/content check only — the packaged app was **not** launched and `/remote/` was not served or loaded from these exact artifacts. Live Chromium evidence for the w243 page remains in `reports/evidence/v7-mobile-transport-live-e2e.json` for its own build and is not re-proven here.

### White `Shall.icns`

`Contents/Resources/Shall.icns` and `Contents/Resources/runtime/brand/shall-53B/derivatives/macos/Shall.icns` are both **`d2e0451c260e6c72bdd8d6b84b8c8a2e6830a736ecbc7858a9c2b5735c63484c`** in both channels, equal to the repo template and brand source icon, and unchanged from v7-final-dmg. w244 only added `derivatives/windows/Shall.ico`; the macOS icon has not changed.

## Manifest verification block (both channels)

`plistLint: true`, `codesignVerified: true`, `noPersonalData: true`, `structureMissing: []`, `dmgHdiutilVerify: true`, `dmgAttachCheck: true`; `bundleId` = channel id. All boolean verification flags true (`structure.verificationFlagsAllTrue: true`). Explicit `--verify` runs after the builds returned exit 0 with JSON `{"ok":true,"appFiles":1477,"symlinks":30,"totalBytes":271776247|271776287,"plistLint":true,"codesignVerified":true,"dmg":{…}}` matching the manifest + DMG hashes above. The packaging script also re-hashes its own finished output via the same verify code path at the end of each build.

## Structure, plist, signing

- **Structure:** all 20 required entries present (`requiredEntriesAllPresentOnDisk: true`), `structureMissing: []`; **67 SQL migrations (equals repo count 67; bundled migration filename list equals repo list)**, head **`0067_v66_schedules.sql`**; 28 `@shall/*` workspace symlinks pointing inside the bundle, bundled `hono` / `@hono/node-server` package files plus the `@shall/shall-store` workspace symlink, Arabic font, brand assets, game reference dist. No workspace `test(s)` paths, no `runtime-config` / `cli-profile-config` / `.env` / `.sqlite` / `.db` / `.pem` / `.key` / `.git` inside either bundle. Independent payload scan: **0** forbidden-path matches, **0** traversal entries, **0** symlink escape/dangling, **0** content hits (needles `/Users/shall` and the worktree path) in 1,151 text-scan candidate files, and `grep -a -r -l` over every staged file (incl. the ~241 MB node binary) → **0 files** per channel. `noPersonalData: true`, `hasPrebakedRuntimeConfig: false`. `vendor/cezar` has 0 bundled files (uninitialized submodule). `structure.hasBundledHono` is `true`.
- **Plist (both, 21 keys each; `plutil -lint` OK):** `CFBundleExecutable=Shall`, `CFBundlePackageType=APPL`, `CFBundleShortVersionString=3.1.0`, `CFBundleVersion=301`, `LSMinimumSystemVersion=13.0`, `NSHighResolutionCapable=true`, `LSUIElement=false`, `NSPrincipalClass=NSApplication`, `NSAppTransportSecurity` allows local networking and insecure HTTP for `127.0.0.1`/`localhost`; `CFBundleIconFile=Shall.icns`. Channel keys differ:
  - Stable: `CFBundleIdentifier=com.shall.controlcenter.personal`, `CFBundleName`/`CFBundleDisplayName=Shall Control Center`, `ShallChannel=stable`, `ShallProfileName=shall-control-center`, `ShallDefaultPort=3995`, `ShallBundledNodeVersion=v24.15.0`.
  - Development: `com.shall.controlcenter.dev`, `Shall Control Center Dev`, `development`, `shall-control-center-dev`, `3996`, `v24.15.0`.
- **Signing:** outer app, nested `ShallHost` and nested `Helpers/node` are all **ad-hoc** — `CodeDirectory flags=0x2(adhoc)`, `Signature=adhoc`, `TeamIdentifier=not set`. Outer identifiers are the channel ids; outer CDHash `7f8533814260b234f68e766409463258ed89599f` (Stable) / `d7e57783b29654294a7c1c40c39d1084c2468340` (Development); sealed resources files 1,501 each; `Info.plist entries=21`. `codesign --verify --deep --strict --verbose=4` exit 0 for both apps. `ShallHost` is Mach-O thin arm64 (CDHash `26a812e2…` stable / `cc368860…` dev); Node is Mach-O universal x86_64+arm64 (CDHash `5bcdbde6…`). Entitlements: none emitted. **DMG: unsigned** (`codesign --verify <dmg>` exit 1, "code object is not signed at all"); `hdiutil verify` passes; `hdiutil imageinfo` → `Format: UDZO`.
- **Gatekeeper limit recorded:** `/usr/sbin/spctl --assess --type execute` on each app returns exit 3 / **rejected** — expected for an ad-hoc, non-notarized staging build; not a release and not a pass criterion.

## Bundled Node and throwaway-HOME launcher probe

`Contents/Helpers/node --version` → `v24.15.0`, `process.platform=darwin`, `process.arch=arm64`; `lipo -archs` → `x86_64 arm64`. Only the arm64 slice was executed.

For each built app, `Contents/MacOS/Shall` was invoked with a **throwaway HOME** under the temp base (`<temp-base>/probe-home-<channel>`) and `env -i HOME=… PATH=/usr/bin:/bin:/usr/sbin:/sbin TMPDIR=<temp-base>/tmpbuild LANG=en_US.UTF-8`:

- `--print-config` exit 0 → `<HOME>/Library/Application Support/<profile>/runtime-config` (Stable `shall-control-center`, Development `shall-control-center-dev`; printed path equals expected); config mode `0600`, `cli-profile-config` mode `0600`, profile dir `0700`; `cli-profile-config` also written; stderr empty.
- `--check-config` exit 0 → `configuration ok`, `port=3995` (Stable) / `port=3996` (Development); config `SHALL_ROOT` / `SHALL_NODE_BIN` point inside its own staged app; log path inside its throwaway HOME. No window opened, no runtime started, owner profiles untouched.
- Probe timings: Stable --print-config 54 ms, --check-config 55 ms; Development --print-config 63 ms, --check-config 55 ms.

## Independent DMG attach check (no launch)

For each DMG: `hdiutil attach -nobrowse -noautoopen -readonly -mountpoint <temp-mount> …` exit 0, root holds `<app>` and `Applications -> /Applications` (exact), mounted bundle id/channel/profile/port match the channel (`mountedSourceCommit` `14a47e5`), mounted plist identity matches the channel, and an independent tree hash of the **mounted app equals the staged app** (files/symlinks/bytes/tree SHA exactly; file list and symlink list both equal). `ShallHost`, launcher, `node` and `package-info.json` `cmp`-identical. `hdiutil detach` exit 0; mount dirs empty afterwards; no temp image remains attached and `hdiutil info` has 0 entries matching the temp base. Stable attach 215 ms / detach 143 ms; Development attach 191 ms / detach 146 ms; `hdiutil imageinfo` → `Format: UDZO`. Mounted tree SHA-256 equals the staged values above (Stable `7d086b5c…84cf6e0`, Development `cb3f7849…ac847a7`).

## Default package tests + regression (run after the artifact builds)

| Command | Result | Runner duration |
|---|---|---|
| `node --test apps/local-runtime/test/v64-package.test.js` | **6 pass / 0 fail / 0 skipped**, exit 0 (includes Development app+DMG build, start via bundled Node on an isolated free port, health, stop; Stable staging build `--no-dmg`) | 40,876.420958 ms (wall 40,918 ms) |
| `node --test apps/local-runtime/test/v64-stable-package-cold.test.js` | **2 tests — 1 pass / 0 fail / 1 skipped**, exit 0 — launcher HOME contract passed; GUI cold-launch skipped by design (`SHALL_V64_COLD_GUI=1` opt-in) | 59.039542 ms (wall 103 ms) |
| `node --test apps/local-runtime/test/v64-channel-isolation.test.js` | **3 tests — 2 pass / 0 fail / 1 skipped**, exit 0 — launcher channel-isolation contract and owner-log leak check passed; two-GUI-app test skipped by design (`SHALL_V64_CHANNEL_ISOLATION=1` opt-in) | 51.242875 ms (wall 86 ms) |
| `node --test apps/local-runtime/test/v63-installer.test.js apps/local-runtime/test/v63-native-host-static.test.js apps/local-runtime/test/v63-runtime-profile.test.js` | **23 pass / 0 fail / 0 skipped**, exit 0 (regression) | 5,290.924625 ms (wall 5,334 ms) |

**Total: 34 tests — 32 pass, 0 fail, 2 skipped (opt-in GUI only); wall 46,441 ms (sum runner duration 46,277.628 ms).** All four commands exited 0 on the first attempt under the shell ambient env (`TMPDIR=/var/folders/67/.../T/`, `LANG=C.UTF-8`); `testAttempts` is `[]` (no retry needed). The tests use their own temp dirs/HOME and free ports; `v64-package.test.js` starts only a packaged Development runtime in a temp HOME and never connects to 3995 or 3996.

**Additional changed-scope unit suites at `14a47e5` (not counted in the 34-test default set):**

| Command | Result | Runner duration |
|---|---|---|
| `node --test apps/local-runtime/test/v7-mobile-transport.test.js apps/local-runtime/test/v64-win-icon.test.js apps/local-runtime/test/v7-remote-ui.test.js` | **17 pass / 0 fail / 0 skipped**, exit 0 — w243 mobile transport/PWA auth + endpoints unit coverage; w244 white-tiled Windows `.ico` size/inspector + Windows builder icon validation; w245 additive `mobileTransport` Settings truth, `/remote/` link with `noopener`, honest limitations | 1,166.602917 ms (wall 1,207 ms) |

**Delta total: 17 tests — 17 pass, 0 fail, 0 skipped; wall 1,207 ms (runner sum 1,166.602917 ms); exit 0 on the first attempt** (`additionalChangedScopeTotals` in the evidence). These are unit/source-contract checks only; **no live browser or GUI was exercised**. Other opt-in suites (e.g. `v7-mobile-transport-live-e2e.test.js`, GUI cold/channel isolation) were not rerun in this packaging pass; their committed evidence remains prior evidence for other builds.

## Owner runtime / 3995–3996 isolation

No build, verify, launcher probe or test connected to port 3995/3996 or wrote either owner profile. Owner listeners were observed read-only with `lsof -nP -iTCP:<port> -sTCP:LISTEN` before the builds (`2026-12-22T17:08:56Z`, after creating the temp base) and after tests (`2026-12-22T17:11:33Z`): **127.0.0.1:3995 PID 47013 (node)** and **127.0.0.1:3996 PID 47132 (node)**, both unchanged during this run. (PIDs differ from earlier snapshots because owner listeners were restarted between runs; only stability within this run is claimed.) Stable's default 3995 and Development's 3996 are only baked into plist/launcher metadata in the temp output; the probe's generated configs live under throwaway HOME directories in the temp base. Post-checks at 17:11:33Z: 0 hdiutil entries matching the temp base, 0 temp app processes, attach dirs empty, `/Applications` has no Shall entry. (`tmpbuild` retains only the npm `node-compile-cache` directory.)

## Honest limits (not claimed)

- **Ad-hoc staging only.** No Developer ID, no notarization, no Gatekeeper distribution claim; `spctl --assess` rejected both apps (exit 3), as expected. Nothing installed into `/Applications`. DMGs themselves are unsigned.
- **macOS 27.0.1 (26A434) arm64 only.** Bundled Node is universal but only the arm64 slice was executed.
- **No GUI/live verification of these exact final `14a47e5` artifacts.** Build self-check and this report ran `Shall --print-config`/`--check-config` only; default `v64-package.test.js` started a separately built packaged Development runtime via the bundled Node CLI (health/stop) and passed, but the two opt-in GUI suites were skipped. The additional changed-scope suites are unit/source-contract checks only, no live browser/UI. Prior GUI evidence for other builds remains in prior evidence files; it is not re-proven here.
- **`/remote/` PWA assets in the app list are a file-list/content check only** (present + sha256-equal to repo source). The packaged app was not launched; `/remote/` was not served/loaded at runtime from these exact artifacts; the w243 live Chromium evidence is for its own build and not re-proven here.
- **`vendor/cezar` is an uninitialized empty submodule** (0 bundled files); Cezar cockpit and git-worktree features in the packaged runtime remain unavailable as previously documented.
- **DMG bytes are not claimed bit-reproducible** across runs (hdiutil UUID/timestamps); one build per channel is hashed here. DMG deltas vs v7-final-dmg: Stable +1,095,919 bytes, Development +661,397 bytes; `hdiutil imageinfo` shows compressed-in-use 95,517,478 → 95,574,274 (Stable) and 95,519,136 → 95,578,822 (Development), wasted 11,681,682 → 12,720,805 / 11,679,721 → 12,280,779, total 322,230,272 → 322,446,848; `hdiutil verify` passes, and each mounted app tree equals its staged app exactly — chunking/compression variance, not added payload beyond the recorded app delta.
- **DMG is not code-signed** (`codesign --verify` reports "code object is not signed at all"); only the app bundle and its nested binaries are ad-hoc signed. `hdiutil verify` and read-only attach checks passed.
- **Build used host npm 11.12.1 and Node v24.15.0** (`/usr/local/bin`), `npm ci --omit=dev --ignore-scripts --no-audit --no-fund`; no dependency install scripts executed; npm cache/network assumed available.
- **Temp outputs/logs are kept only in the temp base and are not committed**; no app/DMG/manifest binaries are in git. Only the two new files in `Scope` were added.
- **Packaging/build tooling unchanged; source deltas only.** `scripts/package-macos-dmg.sh`, `scripts/v64-package-helpers.mjs`, `scripts/build-macos-native-host.sh`, `packaging/macos/native/ShallHost.swift` and `package-lock.json` are hash-identical to v7-final-dmg at `4ff938a`. The 16 intervening commits add w243 mobile transport/PWA, w244 Windows icon and w245 Settings link plus docs. Delta vs v7-final-dmg: 7 added files, 0 removed, 11 changed per channel, +143,976 bytes; migrations 67 unchanged, head `0067_v66_schedules.sql`; launcher/bundled Node/ShallHost/macOS icon hashes unchanged. Manifest inputs changed: `packageInfoSha256` per channel only.
- **Default package suites** ran on the first attempt with the shell default TMPDIR: 34 tests, 32 pass, 0 fail, 2 skipped (opt-in GUI only); no `testAttempts` retry was needed.
- **Additional changed-scope suites** ran on the first attempt: `v7-mobile-transport.test.js`, `v64-win-icon.test.js`, `v7-remote-ui.test.js` — 17 tests, 17 pass, 0 fail, 0 skipped (unit/source contracts; no live browser or GUI). Not counted in `testTotals`; `additionalChangedScopeTotals` records them.
- **Superseded prior report:** `v7-final-dmg` at `4ff938a` (1470 app files, 67 migrations, white icon) is retained as history; this report reflects current `14a47e5` main and supersedes it.

## Reproduce / resume

1. From `.worktrees/worker-246-final-dmg` at `14a47e5` (branch `swarm/v7-tip-dmg`), run the two build commands and the two `--verify` commands above (fresh temp output dirs).
2. Run the four default test commands above under the shell default TMPDIR; totals 32 pass / 2 skip / 0 fail. Optionally run the changed-scope suites `node --test apps/local-runtime/test/v7-mobile-transport.test.js apps/local-runtime/test/v64-win-icon.test.js apps/local-runtime/test/v7-remote-ui.test.js`; totals 17 pass / 0 skip / 0 fail.
3. Inspect `reports/evidence/v7-final-dmg-tip-2026-12-22.json` (`artifacts.stable` / `artifacts.development`, `shared`, `structure.remotePwaAssets`, `tests`, `additionalChangedScopeTests`, `testAttempts`, `limits`, `ownerRuntimeIsolation`, `priorReportComparison`).
4. Outstanding (not in this scope): GUI launch smoke of these exact final temp artifacts; opt-in GUI cold/channel-isolation suites; live `/remote/` load from these exact packaged artifacts; Developer ID signing/notarization; x86_64 execution; committing/publishing DMGs (binaries deliberately not committed). Lead should inspect and merge this branch (evidence commit SHA is reported in the worker completion message); do not merge/push from the worker.
