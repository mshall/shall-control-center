# V6.4 — macOS staging package + drag-to-Applications DMG workflow

**Status:** BUILT + TESTED (staging, ad-hoc only) · **Branch:** `swarm/v64-dmg-package` (base `f5e00a6b53414635339c65227c1dd26561e19acb`) · **Scope:** new files only.

This workstream adds a reproducible, scripted macOS **staging** package workflow for the two channels:
`stable` (the personal app) and `development` (an isolated dev-channel app). Each build produces a
self-contained `.app` plus a UDZO **DMG with an `Applications` symlink** (drag to Applications) and a
**size + SHA-256 manifest**. Nothing is installed into `/Applications`, no paid identity is used, and
nothing is notarized or claimed to be notarized.

## Files added (no existing files modified)

| File | Purpose |
|---|---|
| `scripts/package-macos-dmg.sh` | Driver: temp-by-default staging output, host build, app assembly, hdiutil DMG create/verify/attach-check, manifest finalize, `--verify` mode. |
| `scripts/v64-package-helpers.mjs` | Channel plan, host source transform, plist/launcher generation, payload allowlist copy, npm production install, ad-hoc re-sign, manifest writer/verifier. |
| `apps/local-runtime/test/v64-package.test.js` | 4 cross-platform contract tests + 2 macOS end-to-end tests. |
| `docs/implementation/workstreams/v64-dmg-package.md` | This handoff. |

## Usage

```bash
# Development: full staging .app + DMG + manifest in a fresh temp directory (default output)
bash scripts/package-macos-dmg.sh --channel development

# Stable staging app (no DMG), explicit empty output directory
bash scripts/package-macos-dmg.sh --channel stable --output /tmp/shall-stable-staging --no-dmg

# Re-verify an existing output directory from its manifest
bash scripts/package-macos-dmg.sh --verify /tmp/shall-stable-staging/package-manifest.json

# Tests (macOS runs the full e2e; other platforms run only the contract tests)
node --test apps/local-runtime/test/v64-package.test.js
```

Options: `--channel stable|development`, `--output <new-or-empty-dir>`, `--port <1..65535>`,
`--version <x.y.z>` (default `3.1.0`), `--build <int>` (default `301`), `--node <path>`,
`--no-dmg`, `--keep-work`, `--verify <manifest.json>`, `--help`.

Default output is `mktemp -d "${TMPDIR:-/tmp}/shall-v64-dmg-<channel>.XXXXXX"` and is **kept** for
inspection. `--output` must be new or empty (an existing non-empty directory is refused; there is no
overwrite mode). Intermediate work (builder root, host build, DMG root, mount point) is a separate
temp directory removed on exit unless `--keep-work` is passed.

## Channel plan

| | Stable | Development |
|---|---|---|
| App / window / menu title | `Shall Control Center` | `Shall Control Center Dev` |
| Bundle id (`CFBundleIdentifier`) | `com.shall.controlcenter.personal` | `com.shall.controlcenter.dev` |
| Per-user profile root (`SHALL_STATE_DIR`) | `~/Library/Application Support/shall-control-center` | `~/Library/Application Support/shall-control-center-dev` |
| Native host log dir | `~/Library/Logs/Shall Control Center` | `~/Library/Logs/Shall Control Center Dev` |
| Preferred port (`SHALL_PORT`) | `3995` | `3996` (override with `--port`) |
| App bundle name | `Shall Control Center.app` | `Shall Control Center Dev.app` |
| DMG / volume | `Shall-Control-Center-<ver>.dmg` / `Shall Control Center` | `Shall-Control-Center-Dev-<ver>.dmg` / `Shall Control Center Dev` |
| Web brand `appName` + health `app` | `Shall Control Center` | `Shall Control Center Dev` |

`package-info.json` (inside `Contents/Resources`) and `package-manifest.json` (next to the app/DMG)
record channel, app name, bundle id, version/build, port, profile name, source commit/branch,
tracked-dirty flag, bundled Node version/hash, file counts/bytes.

Stable's profile root deliberately matches the runtime's existing default
(`~/Library/Application Support/shall-control-center`), so Stable data is not relocated. Development
uses its own state root and default port so both channels can coexist without sharing a data dir,
PID/lock files, or selecting the same loopback port.

## What is inside `<App>.app`

```
Contents/
  Info.plist                      channel id/name/version + ShallChannel/ShallProfileName/
                                  ShallDefaultPort/ShallBundledNodeVersion (executable = Shall)
  MacOS/Shall                     generated relocating bash launcher (the CFBundleExecutable)
  MacOS/ShallHost                 compiled native AppKit/WKWebView host, ad-hoc signed
  Helpers/node                    bundled Node runtime (default: the build machine's node), ad-hoc signed
  Resources/Shall.icns            approved 53B brand icon
  Resources/package-info.json     channel/build provenance (no personal data)
  Resources/PACKAGE-NOTICE.md     ad-hoc/notarization + Node license notice
  Resources/runtime/              SHALL_ROOT (entire staged runtime, below)
    package.json, package-lock.json, LICENSE, NOTICE
    apps/local-runtime/{package.json,src/**}     src includes editor/prompt-editor-core.js
    apps/remote-relay/{package.json,src/**}
    packages/shall-*/{package.json,src/**,migrations/**}   (migrations: 61 SQL files)
    brand/shall-53B/**              owner-approved brand assets incl. shall-logo.js + manifest
    game/reference/**               game reference dist + sources used by build jobs
    assets/fonts/**                 NotoSansArabic font + OFL
    scripts/**                      scripts/shall.mjs + build helpers (game build scripts, etc.)
    node_modules/**                 production dependency tree from npm ci + workspace symlinks
```

### What is deliberately NOT copied

Tests (`apps/*/test`, `packages/*/test`), `docs/`, `reports/`, `vendor/` (empty submodule),
`.git`, `node_modules` caches, `.env*`, logs, sqlite/db files, `.pem`/`.key`/key material, `.DS_Store`,
any pre-existing runtime config or data. `assertNoPersonalData()` walks the staged bundle and fails
if it finds a forbidden path, a symlink escaping the bundle or dangling, the current user's home
path, the source checkout path, or a baked `runtime-config`/`cli-profile-config`/`brand.json`.

## Build steps

1. **Verified native host.** `prepare-host` copies the existing `scripts/build-macos-native-host.sh`
   + `packaging/macos/native/ShallHost.swift` + approved icons into a temp *builder root* and runs that
   unchanged build script there (it resolves ROOT from its own location). For Stable the Swift source
   is copied byte-for-byte; for Development the staged copy renames the literal
   `Shall Control Center` → `Shall Control Center Dev` (window title, menus, alerts, host log dir and
   the health `app` identity check). The helper asserts the expected literals exist and fails loudly
   instead of half-patching. The build script's output (`com.shall.controlcenter.personal`) is checked
   with `codesign --verify --deep --strict` and plutil before it is copied; this is not a prebuilt
   or downloaded binary.
2. **Stage app.** Copies that built `.app` into `<output>/<App Name>.app`, rewrites `Info.plist`
   (bundle id, display/name, executable `Shall`, version/build, channel keys), writes the launcher at
   `Contents/MacOS/Shall` (bash -n checked, 0755), copies the Node binary to `Contents/Helpers/node`
   (version ≥ 22.5, darwin, `--version` probed), then copies the runtime allowlist above.
3. **Dependencies.** Runs `npm ci --omit=dev --ignore-scripts --no-audit --no-fund` in the staged
   runtime root against the repository `package.json` + `package-lock.json` (workspace symlinks
   `node_modules/@shall/* -> ../../packages/*` are recreated inside the bundle). `SHALL_V64_NPM_OFFLINE=1`
   adds `--offline` for a warm npm cache. No dependency install scripts are executed. Nothing is
   installed at runtime and the bundled runtime never resolves modules from the source checkout.
4. **Development-only brand/CLI identity, staged copies only.**
   - `apps/local-runtime/src/brand.js`: `appName: 'Shall Control Center',` → Development name (so
     `/api/v1/brand`, `/v3`, the PWA manifest and `/api/v1/health.app` speak the dev name).
   - `scripts/shall.mjs`: the one health-identity literal `body.app !== 'Shall Control Center'` →
     dev name (the CLI also verifies `health.app` on start/status/stop).
   - The dev Swift transform above makes the native host expect that same health identity.
5. **Staged CLI space-path adaptation (both channels).** The repository CLI's
   `isLocalRuntimeCommand()` tokenizes `ps -o command=` on whitespace, which cannot parse a runtime
   path that contains spaces (`…/Shall Control Center Dev.app/…`). The staged copy of
   `scripts/shall.mjs` first matches the exact `nodePath` + entry-path prefix that the packaging
   itself wrote into the PID metadata, and only then falls back to the original token check. This is
   applied with a literal-site count assertion; the repository file is untouched. Without it
   `shall.mjs stop` refuses with `command-mismatch` when the runtime lives in the `.app` path.
6. **Provenance + signing.** Writes `package-info.json` / `PACKAGE-NOTICE.md`. Then ad-hoc signs
   (nested `ShallHost`, nested `node`, outer bundle): `codesign --force --timestamp=none --sign -`.
   `ShallHost` must be re-signed because the bundle's main executable is now the launcher and the
   Info.plist rewrite invalidates the host's previous bundle-bound signature. Verifies with
   `codesign --verify --deep --strict` and `plutil -lint`.
7. **Self-check with a throwaway HOME.** During assembly the launcher is run with
   `HOME=<temp>`, `PATH=/usr/bin:/bin:/usr/sbin:/sbin` to write a config, then
   `Shall --check-config` must print `configuration ok`. `--check-config` never opens a window or
   starts a runtime.
8. **DMG via hdiutil.** Copies the app into `<work>/dmg-root/`, adds a `Applications -> /Applications`
   symlink (no write to `/Applications`), runs
   `hdiutil create -volname <name> -srcfolder <root> -ov -format UDZO <output>/<dmg>`, `hdiutil verify`,
   attaches read-only at a temp mountpoint, asserts the app is present, the Applications symlink target
   is exactly `/Applications`, and staged files compare equal (`cmp`), then detaches.
   (`hdiutil` prints deprecation warnings on macOS 27 but succeeds; hdiutil is used because the task
   asks for it.)
9. **Manifest + validation.** Writes `package-manifest.json` from a fresh walk of the app: every
   regular file with `size` + `sha256`, every symlink with its target, counts, total bytes, DMG size +
   sha256, source/Node/script hashes, and a `verification` block (`plistLint`, `codesignVerified`,
   `bundleId`, `noPersonalData`, `structureMissing`, `dmgHdiutilVerify`, `dmgAttachCheck`). The script
   then re-runs `verify` against the manifest before printing the summary. `--verify` re-hashes the
   app + DMG, checks for extra/missing files and symlinks, runs `plutil` and codesign again, and exits
   non-zero with a `sha256 mismatch` style message on any difference.

## Per-user config and relocation (drag-to-Applications)

A static `Contents/Resources/runtime-config` cannot contain absolute bundle paths because the app is
dragged to `/Applications` after packaging, and the Swift host rejects relative SHALL_ROOT/SHALL_NODE_BIN.
So the bundle carries **no config with absolute paths** (asserted); the relocating launcher computes
paths at each launch from its own resolved location (`cd -P`), and writes, atomically and mode 0600
inside a 0700 directory:

- `~/Library/Application Support/<profile>/runtime-config` — native-host profile with four keys:
  `SHALL_ROOT`, `SHALL_NODE_BIN`, `SHALL_PORT`, `SHALL_STATE_DIR` (the Swift host accepts state keys
  and injects them into the CLI environment).
- `~/Library/Application Support/<profile>/cli-profile-config` — a 3-key CLI-compatible profile
  (`SHALL_ROOT`, `SHALL_NODE_BIN`, `SHALL_PORT`). `scripts/shall.mjs --profile-config` rejects unknown
  keys, so operator CLI use combines this file with `SHALL_STATE_DIR=<profile root>`.

Nothing is evaluated: values are shell-style single-quoted data, compatible with the Swift parser
(including apostrophes via `'\''`). On launch the launcher reuses the existing config only if
SHALL_ROOT, SHALL_NODE_BIN and SHALL_STATE_DIR still match the current app location and the port is
valid (so a manually edited `SHALL_PORT` survives); otherwise it rewrites the profiles. It then
`exec`s `Contents/MacOS/ShallHost --config <profile> "$@"` (so `--check-config` works through it and
the native host remains the process macOS runs). A test moves the app to `Moved O'Brien Dev/` (spaces
+ apostrophe), re-runs the launcher: the profile is rewritten to the new paths and
`--check-config` still prints `configuration ok`.

## Verification evidence (2026-12-21, macOS 27.0.1, arm64)

Commands and results:

| Command | Result |
|---|---|
| `node --test apps/local-runtime/test/v64-package.test.js` | **6 pass / 0 fail**, ~36.6 s |
| `node --test apps/local-runtime/test/v63-installer.test.js apps/local-runtime/test/v63-native-host-static.test.js apps/local-runtime/test/v63-runtime-profile.test.js` | **23 pass / 0 fail** (no regression) |
| `bash scripts/package-macos-dmg.sh --channel development --output /tmp/shall-v64-dmg-dev.gpM1z6 --port 58285` | exit 0; app + DMG + manifest; `hdiutil verify` VALID |
| `bash scripts/package-macos-dmg.sh --channel stable --output /tmp/shall-v64-manual-stable.6rxEif --no-dmg` | exit 0; Stable staging app + manifest |
| `bash scripts/package-macos-dmg.sh --verify <dev manifest>` | `{"ok":true,…}` exit 0 |

Kept staging artifacts (temp, not committed, built from this tree with `--node` = local
`/usr/local/bin/node` v24.15.0, 242 MB universal binary, sha256 `ee9769a4…1098ce8`):

- **Development full package:** `/tmp/shall-v64-dmg-dev.gpM1z6/`
  - `Shall Control Center Dev.app` — 1,238 files, 29 symlinks, **251,553,584 bytes**
  - `Shall-Control-Center-Dev-3.1.0.dmg` — **98,214,316 bytes**,
    sha256 `c8c72c3689747cf011c1b4157b96e0317d41983567f5f693d18ed62643b140e2`
  - `package-manifest.json` — channel `development`, bundle id `com.shall.controlcenter.dev`,
    port 58285 (test-chosen free port), profile `shall-control-center-dev`,
    verification `{plistLint:true, codesignVerified:true, noPersonalData:true, dmgHdiutilVerify:true, dmgAttachCheck:true}`.
- **Stable staging only:** `/tmp/shall-v64-manual-stable.6rxEif/`
  - `Shall Control Center.app` — 1,238 files, 29 symlinks, 251,553,541 bytes
  - `package-manifest.json` — channel `stable`, bundle id `com.shall.controlcenter.personal`,
    port 3995, profile `shall-control-center`, `dmg: null`.

The automated Development e2e test builds with `--channel development --port <free port>` and then:

- asserts the `.app`, `.dmg`, manifest exist; manifest hashes match disk; `--verify` passes; a
  deliberately tampered manifest is rejected (`sha256 mismatch`);
- checks `Info.plist` fields (dev id/name/executable/version/channel/port/node version) and that no
  `runtime-config` / `cli-profile-config` is inside the bundle;
- runs `codesign --verify --deep --strict` (pass) and `codesign -dv` (`Signature=adhoc`,
  `TeamIdentifier=not set`, `Identifier=com.shall.controlcenter.dev`);
- checks the bundled payload: `scripts/shall.mjs`, server/app/brand, editor core,
  `brand/shall-53B` manifest/logo/icons, `game/reference/dist`, Arabic font + OFL,
  `node_modules/hono`, `@hono/node-server`, 61 migrations, and the `@shall/*` workspace symlinks
  (targets stay inside the bundle); asserts no workspace tests/profile/secrets-like paths;
- generates the per-user profile with the launcher using `HOME=<temp>` and
  `PATH=/usr/bin:/bin:/usr/sbin:/sbin`; checks SHALL_ROOT/SHALL_NODE_BIN point inside the staged app
  (not the checkout, not build-time node), SHALL_STATE_DIR is the temp-home dev profile, mode 0600;
  runs `Shall --check-config` → `configuration ok`, `port=<free port>`;
- confirms `/usr/bin/env node --version` fails under that PATH (no system node), then starts the real
  runtime with the **bundled Node** and the CLI-compatible profile on the test-chosen port:
  start JSON `ok`, `nodePath` = bundled node, `repoRoot` = bundled runtime; `ps` shows the bundled
  node + bundled server path; `/api/v1/health` → `{status:ok, app:"Shall Control Center Dev"}`;
  `/api/v1/brand` → dev appName; `/v3` HTML carries the dev title; `/v3/client.js`,
  `/v3/style.css`, `/assets/brand/icon-192.png`, `/assets/brand/logo-light.svg` and `/game/` are 200;
  PID metadata lives under the temp profile; stop via bundled node succeeds, health goes down and
  the PID is gone;
- mounts the **DMG** read-only via hdiutil: contains `Shall Control Center Dev.app` and
  `Applications -> /Applications`, volume name `Shall Control Center Dev`, bundle id dev, then detaches;
- moves the app to a space + apostrophe path, checks codesign survives, launcher rewrites
  `SHALL_ROOT`/`SHALL_NODE_BIN`, `--check-config` still passes, moves it back and re-verifies the
  manifest.

The Stable e2e test builds `--channel stable --no-dmg` (it never starts a runtime, so the owner's
port 3995 is not touched): asserts the Stable manifest/plist identity, profile root
`~/Library/Application Support/shall-control-center`, port 3995, stable brand default, stable CLI
health literal, no Development strings in the host binary, codesign + verify pass, and the launcher
writes a temp-home profile that the built host accepts via `--check-config` (`port=3995`).

No process from these tests is left running; tests use only their temp HOME/output directories.

## Honest limits / remaining gaps

- **Ad-hoc only. No Developer ID, no notarization, no Gatekeeper distribution claim.** A downloaded
  DMG will be quarantined and Gatekeeper-blocked on other Macs until the user explicitly overrides;
  this is a staging artifact, not a release. `spctl --assess` is not claimed. No auto-update, no
  `.pkg`, no App Store, no universal-release packaging beyond copying the build machine's binary.
- **The native host's GUI window was not launched by the automated test.** Evidence is: Swift build,
  `codesign --verify --deep --strict`, `plutil -lint`, and the real host binary's
  `--check-config` accepting the generated profile. A WKWebView/window smoke test of the packaged
  host is still outstanding.
- **`vendor/cezar` is an uninitialized empty submodule in this checkout and is not bundled.**
  Cezar cockpit/bridge features will not work from the packaged runtime as-is; the runtime still
  starts (cockpit autostart is off by default). If a release needs the cockpit, the pinned submodule
  and its build (`npm ci && npm run build:server`) must be added.
- **Source-checkout-dependent features.** `packages/shall-execute/src/worktrees.js` and `context.js`
  default their source root to the repository root, and the app's `SOURCE_ROOT` expects
  `vendor/cezar`. In the packaged app that root is inside the bundle (not a git repo), so git
  worktree operations are unavailable unless `SHALL_SOURCE_ROOT` is set in the environment the app
  is launched with (not exposed in `runtime-config`; Swift only accepts the documented profile keys).
  Game build jobs that need Android/iOS/Godot SDKs or browser runners were not exercised in the
  packaged context.
- **Bundled Node provenance/licence.** The default is the build machine's `node` binary (here
  v24.15.0, universal x86_64+arm64; only arm64 was executed). The bundle carries a notice pointing
  to Node's upstream MIT/third-party licence, not a full licence text file. For a real release,
  pin an official Node distribution and ship its licence bundle; verify x86_64 too.
- **Reproducibility caveat.** Inputs (source allowlist, transforms, lockfile, manifest ordering) are
  deterministic and the manifest records input + output hashes, but DMG bytes are not promised to be
  bit-identical across runs (hdiutil volume UUID/timestamps; Swift build artifacts may embed build
  paths). Two runs should produce the same file manifest except `generatedAt`; this was not asserted
  as a byte-equality guarantee.
- **Build-time requirements:** macOS with `swiftc`, `codesign`, `plutil`, `hdiutil`, `xattr`, `ditto`,
  `npm` on `PATH` and a `node` (≥22.5) to run the helper; `npm ci` needs network or a populated npm
  cache (no scripts are run, `--ignore-scripts`). Runtime uses only the bundled Node/source; the
  Development e2e proves `PATH` with no `node`.
- **Maintenance coupling:** the staged-copy patches assert exact literal occurrence counts in
  `packaging/macos/native/ShallHost.swift`, `apps/local-runtime/src/brand.js` and
  `scripts/shall.mjs`; if those upstream strings change, assembly fails loudly rather than shipping
  a half-renamed channel. Update the helper then.
- `--output` never overwrites; the default temp output is kept by design. The retained `/tmp`
  artifacts above are not committed and will disappear on reboot/temp cleanup.

## Suggested follow-ups (not in this scope)

- GUI smoke of the packaged native host (launch, WKWebView `/v3`, Cmd+Q stops the verified profile).
- Optional prebuilt-host reuse / universal build matrix; official Node distribution bundling.
- Full Stable DMG build in CI (the workflow is identical once `--channel stable` is chosen).
- Wire a release checklist that records the DMG SHA-256 in the acceptance register (existing docs
  were intentionally untouched in this worker scope).
