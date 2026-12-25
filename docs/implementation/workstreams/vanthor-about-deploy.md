# VANTHOR-ABOUT-DEPLOY — native About provenance + safe local development deployment

**Status:** **BUILT · FIXTURE_TESTED · LOCAL ONLY.**
**Task:** `VANTHOR-ABOUT-DEPLOY` (w724) · **Branch:** `swarm/vanthor-about-deploy`
**Base SHA:** `1a6c8272652343365d14342575045cc247696691`
**Worktree:** `.worktrees/worker-724-about-deploy` · **As of:** 2026-12-25 (Asia/Dubai) · Node v24.15.0
**Evidence labels:** BUILT, FIXTURE_TESTED. **No live install, no live app restart, no live data access, no network/deploy of the real app.**
**No push/PR/merge/fetch/gh, no Kiorly, no credentials/Keychain/OAuth, no spend, no signing change. No pins/R01/ledger edits.**

## 1. Why

P0 founder steer: the actual running app still showed the old build while source had
moved ahead. Product requirement §4 needs the app to expose its current version,
build identifier and commit SHA in About/diagnostics, and the flow that installs a
validated improvement into the real Development app must be a permanent, safe,
repeatable local rule rather than an ad-hoc copy.

This slice delivers:

1. a native **About** panel that reads the installed bundle's `package-info.json`
   (AppKit custom options + credits; stock panel fallback), and
2. a guarded local-only deployment script for the Development channel
   (`Vanthor Dev`), with dry-run, evidence/active-work/running-app guards,
   backups, graceful SIGTERM stop, same-directory swap, LaunchServices +
   Dock-label update, relaunch, health/title/commit verification and rollback.

The lead owns the live install/restart of the owner's app. This worker never
touched the installed app, its profile/data/DB, Dock preferences or running
processes.

## 2. Files

| File | Change |
| --- | --- |
| `packaging/macos/native/ShallHost.swift` | AppDelegate `showAboutPanel(_:)`; `AboutPackageInfo` read-only JSON loader; `AboutPresentation` pure model; About menu item targets AppDelegate instead of `NSApplication.orderFrontStandardAboutPanel(_:)`; read-only `--about-info` diagnostic. |
| `scripts/deploy-macos-dev.sh` | NEW. Guarded local Development deployment driver (args, git/HEAD/dirty checks, L4 log gate, preflight guards, staging build, backup, SIGTERM stop, swap, verify, LaunchServices, Dock, `open`, health/title/commit wait, rollback, receipt). |
| `scripts/local/deploy-macos-dev-helpers.mjs` | NEW. Pure helpers: L4 log verification, bundle/`package-info.json`/manifest checks, loopback health/title polling, process scan (verified PIDs + model-runner descendants), read-only `node:sqlite` prompt_runs counts, `sqlite3 .backup`, exported Dock plist label rewrite. |
| `apps/local-runtime/test/vanthor-about-deploy.test.js` | NEW. 11 tests: real Swift host build + `--about-info` valid/missing/malformed/wrong-type fixtures, Development host transform, helper sanity, and 8 fake-repo/fake-bundle/loopback-stub deployment scenarios. |
| `docs/guides/LOCAL_DEPLOYMENT.md` | NEW guide: permanent rule, standard command, guards, what deploy does, rollback, About, flags, tests, non-goals. |
| `docs/implementation/workstreams/vanthor-about-deploy.md` | NEW. This record. |

**Not changed:** `packaging/macos/Shall Control Center.app/Contents/Info.plist`,
`scripts/package-macos-dmg.sh`, `scripts/build-macos-native-host.sh`,
`scripts/v64-package-helpers.mjs`, app/UI code, other docs, pins, R01 evidence,
ledgers. `package-info.json` already carried every field About needs
(`appName`, `product`, `version`, `build`, `sourceCommit`, `sourceBranch`,
`channel`) — no packaging metadata change was required.

## 3. Native About — behavior

- Menu: **About Vanthor** (Development host transform: **About Vanthor Dev**) →
  `@objc showAboutPanel(_:)` on `AppDelegate` (`aboutItem.target = self`).
- Source: `Bundle.main` → `Contents/Resources/package-info.json`; read-only
  `Data(contentsOf:)` + `JSONSerialization`; max 256 KiB; strings (or numbers for
  text fields) trimmed/clamped; commit must match `^[0-9a-f]{7,64}$` after
  lowercasing. No `URLSession`, `Process`, `NSTask`, `NSAppleScript`, workspace
  call or file write in the About path.
- Panel options: `.applicationName`, `.applicationVersion` (short version),
  `.version` (build), `.credits` (centered 11 pt secondary-label attributed
  string). Approved icon handling (`Shall.icns` → `NSApp.applicationIconImage`)
  is unchanged and not overridden in the panel.
- Shown for the current dev metadata (sample):
  - name: **Vanthor Dev**
  - **Version 0.1.0 (301)**
  - credits: `Commit 1a6c8272652343365d14342575045cc247696691` /
    `1a6c8272 · Build 301 · development` / `Product Vanthor` /
    `Branch local-first/2026-12-24-steer`
- Fallback: `package-info.json` absent/unreadable/malformed/non-object →
  `NSApp.orderFrontStandardAboutPanel(nil)` (stock AppKit About) without crash.
  Valid JSON with missing fields falls back per field to `CFBundleDisplayName`
  / `CFBundleName`, `CFBundleShortVersionString`, `CFBundleVersion`; missing or
  non-hex commit is omitted. A missing `sourceCommit` never invents a SHA.
- `--about-info [path]` (no window, no runtime start, read-only) prints the same
  presentation fields and exits 0: `about: package-info` … or
  `about: standard fallback`. This is how the built Swift binary is tested for
  valid/missing/malformed/wrong-type fixtures.

## 4. Deploy flow and guards

Full operator documentation: [`docs/guides/LOCAL_DEPLOYMENT.md`](../../guides/LOCAL_DEPLOYMENT.md).

Standard command (lead/owner, from the clean committed integration checkout):

```bash
scripts/deploy-macos-dev.sh \
  --l4-log "$HOME/Library/Application Support/shall-control-center-dev/deploy-evidence/l4-<sha>.log" \
  --sha "$(git rev-parse HEAD)" --restart
```

Guards before any build/stop/backup:

- clean committed tree (`git status --porcelain --untracked-files=normal` empty;
  **no `--allow-dirty`**);
- HEAD only; `--sha` must resolve to HEAD;
- local L4 log must contain `[L4] PASSED (verified)` and the matching commit SHA;
  `--skip-l4-check` is the only bypass and prints a clear warning;
- read-only `node:sqlite` query refuses any `prompt_runs.status = 'running'`
  (queued/waiting are reported only; missing DB = fresh state note; unreadable DB
  refuses);
- descendants of verified host/runtime naming a local model runner
  (`ollama`, llama.cpp server/cli, `mlx_lm`, `vllm`, LM Studio, litellm) refuse;
- port 3996 must be free or answer `app === 'Vanthor Dev'`; a foreign app on the
  port refuses;
- running `Vanthor Dev` requires `--restart`; no `--force-restart`;
- existing target must be the Development bundle id with a `Shall`/`ShallHost`
  executable; no symlinks/unrelated apps replaced.

Flow: build via `scripts/package-macos-dmg.sh --channel development --output
<target-root>/.shall-deploy-dev.* --port <port> --build <build> --no-dmg` →
verify manifest + `package-info.json` + `Info.plist` + `plutil` + `codesign`
against HEAD → back up old app (same-directory rename path
`.Shall Control Center Dev.app.backup-<ts>-<pid>`), DB (`sqlite3 .backup`),
`runtime-config`, `cli-profile-config`, exported Dock plist under
`<state>/deploy-backups/<ts>[-n]/` → SIGTERM verified old host/runtime only →
refresh DB snapshot → same-directory old→backup / staged→installed renames →
verify installed metadata/codesign → `lsregister -f` → Dock tile `file-label`
`Vanthor Dev` (plist copy via `plutil -replace`, import + `killall Dock`, other
keys/data preserved) → `open -n <app>` → wait for loopback health
`status:'ok'`, `app:'Vanthor Dev'`, package-info `version`, installed
`sourceCommit === HEAD`, and `/` `<title>` containing `Vanthor` → write
`deploy-receipt.json` and print `DEPLOYED …`.

Commit identity is verified from the installed
`Contents/Resources/package-info.json` (`sourceCommit === HEAD`) before and after
launch; `/api/v1/health` has no commit field and is used for app/version/status.
The same metadata drives the native About panel.

Rollback (automatic on any failure after the swap): SIGTERM + wait for the failed
new host/runtime, move the failed bundle to `.…app.failed-<ts>-<pid>`, restore
the old app backup, restore the pre-launch DB snapshot + profile configs when a
launch had been attempted, restore Dock plist + `killall Dock` when changed,
re-register with `lsregister`, relaunch the old app if it was running before, and
exit non-zero with `ROLLED BACK`. Backups are retained.

## 5. Verification (local, 2026-12-25)

New suite:

```bash
node --test --test-concurrency=1 --test-timeout=300000 apps/local-runtime/test/vanthor-about-deploy.test.js
```

→ **11 tests, 11 pass, 0 fail** (`VANTHOR ABOUT` ×3, `VANTHOR DEPLOY` ×8).

It includes:

- **real Swift build** via `scripts/build-macos-native-host.sh --output <tmp>`
  and the built `ShallHost --about-info`:
  - valid dev metadata → `appName=Vanthor Dev`,
    `versionLine=Version 0.1.0 (301)`, both `fullCommit` and `shortCommit`,
    `build=301`, `channel=development`, credit lines with commit/short/build/
    channel/product/branch;
  - missing path and malformed JSON → `about: standard fallback`, exit 0;
  - wrong-type fields → ignored safely, exit 0;
  - `{}` → per-field Info.plist fallback (`appName=Vanthor`), exit 0;
  - built binary contains `package-info` and `sourceCommit` strings.
- Development host transform: `About Vanthor Dev`, About action preserved,
  no `Vanthor Dev Dev`, health allowlist unchanged.
- fake-repo deployment scenarios (temp git repos, fake old/new bundles, temp
  SQLite DB, fake packager, fake `open`/`lsregister`/`killall`, loopback HTTP
  stub servers, temp Dock plist):
  - dirty/untracked refusal before build/stop/backup; no `--allow-dirty`;
  - missing marker / mismatched SHA / `--sha` mismatch refusal; `--skip-l4-check`
    warning; prefix `--sha` accepted only when it resolves to HEAD;
  - `--dry-run` no writes/build/stop/launch; running app refused without
    `--restart`; dry-run with `--restart` still stops nothing;
  - active `prompt_runs.status='running'` refusal before build; queued/waiting
    reported only;
  - child model process refusal; foreign app on port refusal;
  - success: old app backup, DB/config/Dock backup, receipt, installed
    metadata sourceCommit === HEAD, version/build/channel, Dock label +
    preserved data blob + other tile, old runtime stopped by SIGTERM, new
    runtime healthy at 0.1.0, `/` title `Vanthor Dev — Workspace`, `open`/
    `lsregister`/`killall` invocation logs, data row counts preserved;
  - rollback: bad title → `ROLLING BACK`/`ROLLED BACK`, old app restored,
    failed new bundle kept as `.failed-*`, old app relaunched, Dock label
    restored, DB snapshot restored (sentinel row written by the failed launch
    is gone; old relaunch’s own row remains), no success receipt.

Existing focused tests (same run, 2026-12-25):

```bash
node --test --test-concurrency=1 --test-timeout=600000 \
  apps/local-runtime/test/v63-native-host-static.test.js \
  apps/local-runtime/test/v63-native-menubar.test.js \
  apps/local-runtime/test/v64-package.test.js
```

→ **24 tests, 24 pass, 0 fail** (includes both real v64-suite staging builds:
Stable and Development DMG/no-DMG flows, Development host transform
expectations, and the stable host binary check that it does not carry the
Development About title).

Also run: `apps/local-runtime/test/v64-native-startup.test.js`,
`apps/local-runtime/test/v64-native-notifications.test.js`,
`apps/local-runtime/test/v65-native-dock-quickchat.test.js` (together with the
new suite: **35 tests, 35 pass, 0 fail**). The `--about-info` diagnostic was
placed below the `--check-config` block so the existing notification section
slice (which forbids `print()`/`NSLog()`) stays clean; it has no window/timer
path.

Final combined focused run on the committed tree (all seven files above plus
`vanthor-packaging-identity.test.js`): **55 tests, 55 pass, 0 fail**.

Cross-platform runs: the two pure source/model About tests are
hardware-independent. On non-darwin the real Swift host build test (AppKit /
WKWebView) and all 8 `VANTHOR DEPLOY` tests skip with explicit reasons, because
the fixtures spawn `/usr/bin/plutil`, `codesign`, `defaults` and the macOS
`open` bundle path; no assertion is changed or removed. A simulated non-darwin
run (`process.platform` override via `--import`) reports **2 pass, 9 skipped,
0 fail**; darwin reports **11 pass, 0 skipped, 0 fail**.

Real staging integration (no install, no live app):

```bash
BASE=$(mktemp -d "${TMPDIR:-/tmp}/w724-real-dev.XXXXXX")
scripts/package-macos-dmg.sh --channel development --output "$BASE/out" \
  --port 3996 --build 301 --no-dmg
node scripts/local/deploy-macos-dev-helpers.mjs verify-stage \
  --manifest "$BASE/out/package-manifest.json" \
  --app "$BASE/out/Shall Control Center Dev.app" \
  --head "$(git rev-parse HEAD)" --port 3996 --build 301
"$BASE/out/Shall Control Center Dev.app/Contents/MacOS/ShallHost" \
  --about-info "$BASE/out/Shall Control Center Dev.app/Contents/Resources/package-info.json"
```

→ real packager exit 0 (1511 files, ad-hoc signed, development channel);
`verify-stage` exit 0 with `sourceCommit` = committed HEAD; the real
Development-transformed host prints `Vanthor Dev`, `Version 0.1.0 (301)`,
full+short commit, `build=301`, `channel=development`, `Product Vanthor` and
branch; its binary carries the transformed `About Vanthor Dev` title. The
temp staging directory was removed afterwards.

`vanthor-packaging-identity.test.js` initially could not load in the fresh
worker worktree because its transitive runtime import (`marketplaceRoutes.js` →
`@shall/shall-marketplace`) needed installed node_modules. After `npm ci
--ignore-scripts --no-audit --no-fund --offline` (67 packages in the gitignored
worktree `node_modules`), the file ran → **7 tests, 7 pass, 0 fail**. It was
not edited.

Syntax/static checks: `bash -n scripts/deploy-macos-dev.sh`, `node --check
scripts/local/deploy-macos-dev-helpers.mjs`, `node --check
apps/local-runtime/test/vanthor-about-deploy.test.js` all exit 0. Real host build
with `scripts/build-macos-native-host.sh --output <tmp>` exits 0 and passes
ad-hoc `codesign --verify --deep --strict`.

**Not run in this worker:** any live deployment/install/restart, any real
`--l4-log` L4 execution, any real app/state/Dock inspection beyond listing
layouts, `git push`/PR/merge/fetch, full L4 suite, or R01 refresh. Lead handles
the live install. Because `packaging/macos/native/ShallHost.swift` is covered
by the recorded R01 real-source manifest, the lead must refresh R01 evidence
when integrating this source change (not done here, per scope).

## 6. Deployment command for the lead (once integrated/committed and L4 verified)

```bash
# from the clean committed integration checkout with local L4 evidence captured:
scripts/deploy-macos-dev.sh --dry-run \
  --l4-log "$HOME/Library/Application Support/shall-control-center-dev/deploy-evidence/l4-$(git rev-parse HEAD).log" \
  --sha "$(git rev-parse HEAD)" --restart

scripts/deploy-macos-dev.sh \
  --l4-log "$HOME/Library/Application Support/shall-control-center-dev/deploy-evidence/l4-$(git rev-parse HEAD).log" \
  --sha "$(git rev-parse HEAD)" --restart
```

Then open **Vanthor Dev → About Vanthor Dev** and expect `Vanthor Dev`,
`Version 0.1.0 (301)`, the full/short deployed commit, `Build 301` and
`development`; the same commit must be in
`~/Applications/Shall Control Center Dev.app/Contents/Resources/package-info.json`.

## 7. Honest limits

- Live app restart/health verification of the founder's actual process is
  **not executed here** by design; evidence is local fixture + real Swift build.
- The L4 marker convention is consumed, not generated: the operator must capture
  a real local L4 pass for the exact HEAD. `--skip-l4-check` is a loud escape
  hatch, not normal practice.
- Dock label update relies on the user's own `defaults import`/`killall Dock`;
  macOS may cache Dock preferences briefly. It is best-effort with backup,
  warning-only so a cosmetic failure does not roll back a health-verified app.
- `/api/v1/health` lacks a commit field; commit verification depends on the
  installed bundle's `package-info.json` (the same file About displays).
- Model-process detection covers descendants of the verified host/runtime whose
  argv names known local runners; a custom arbitrary model binary outside those
  patterns would rely on the active `prompt_runs` guard.
- DB restore on rollback happens only when a new launch had been attempted and
  the pre-launch snapshot exists; backups remain for manual recovery.
