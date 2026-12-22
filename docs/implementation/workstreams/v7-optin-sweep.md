# V7 final opt-in acceptance E2E full sweep at 14a47e5 (w247)

**Status:** ALL GREEN — 41/41 current opt-in env-gated single-var gates (1 new since 4ff938a: `SHALL_V7_MOBILE_E2E`) plus the optional Playwright adapter probe passed on one sequential sweep at `14a47e5` (42/42 runs, 89/89 Node tests, 0 fail, 0 skipped); default full `npm test` exit 0 (2414 tests / 2371 pass / 0 fail / 43 skipped, 26 workspaces). Gate inventory is now **43 `=== '1'` matches / 42 unique vars = 41 gates + 1 non-gate keep-temp flag** (`SHALL_V64_CHANNEL_ISOLATION_KEEP`). All evidence/screenshot writes redirected to `/tmp/w247-optin` — **0 report writes, 0 restores**. No code/test edits. Evidence comparison vs the 4ff938a sweep: 39 shared evidence JSONs, **0 boolean flips**, +6 added boolean leaves (remote-ui), +1 new gate evidence file (mobile-transport-live).

**Worker:** w247-final-sweep · **Branch:** `swarm/v7-tip-optin` · **Base:** `14a47e5891b028897d1a4d1267f72b32589f7016` (`docs(v7): record paired mobile transport/UI truth and Windows white-tile icon`)
**Worktree:** `.worktrees/worker-247-final-sweep` · **Timeline:** tree `tree-5b69afa374319480` · task `O06/e3-release-gates` (the assignment message carried no new task ID)
**As of:** 2026-12-22 17:20 UTC (21:20 Asia/Dubai)
**Machine-readable report:** `reports/evidence/v7-optin-sweep-2026-12-22.json` (per-run command, env, exit, duration, counts, evidence digest and key result)

> **Headline:** all 41 current opt-in gates ran and passed at `14a47e5`, including the new `SHALL_V7_MOBILE_E2E` live mobile-transport gate and the Windows package full build with the white-tiled ICO. 42/42 runs, 89/89 tests, 0 fail, 0 skipped, summed runner wall **512.6s** (runner window **518.0s**); **236 screenshots**; **40 evidence JSON files** (39 gate evidence + 1 updater from the default suite). Default suite **2414 / 2371 pass / 0 fail / 43 skipped** in 82.6s — +12 tests / +11 pass / 0 fail / +1 skipped vs 4ff938a (all in `@shall/local-runtime`).
>
> **Note:** host memory pressure was **warning (code 2)** and thermal **nominal** at preflight, after the sweep and after the suite (never critical). The three model gates (`SHALL_V64_MODEL_RELEASE_E2E`, `SHALL_V65_REAL_MODEL_QUEUE_E2E`, `SHALL_V7_OVERNIGHT_E2`) each saw pre-installed `qwen2.5:0.5b` installed and not resident, loaded only it, and warm-unloaded only it: `/api/ps` was `[]` at preflight, after every one of the 42 runs and at all snapshots; `/api/tags` stayed at the same 4 models; no pull/delete. Owner port 3995 listener PID **47013** was unchanged throughout. No product defect observed.

## 1. Scope files

Only these two files are modified (no code/test edits, no other docs):

| File | Change |
| --- | --- |
| `reports/evidence/v7-optin-sweep-2026-12-22.json` | Updated machine-readable report for the 14a47e5 re-sweep: environment, method, gate inventory (41 gates + probe, 1 new since 4ff938a), host snapshots, per-run order/command/env/exit/duration/Node counts/evidence digest/key result, totals, default full suite, key-gate summaries, observations, defects, limits, evidence comparison vs 4ff938a. |
| `docs/implementation/workstreams/v7-optin-sweep.md` | This updated handoff. |

`npm ci --no-audit --no-fund` created `node_modules/` in this worktree (gitignored; 65 packages, 749ms). No manifest, lockfile or other file changed. `git status --porcelain` was empty before the sweep, after the sweep and after the default suite — until these two scoped files were updated. No merge, no push, no `main` edit, no edits to the parallel w246/w248/w249 workstreams.

## 2. Gate inventory — 41 gates, 1 new since 4ff938a

Command (runs over every file, not just `*.test.js`; double-quote `=== "1"` form checked separately: 0 matches; numeric `=== 1`: 0 matches):

```bash
grep -rhoE "process\.env\.[A-Z0-9_]+ *=== *'1'" apps/local-runtime/test packages/*/test | sort | uniq -c
```

- **43 matches = 42 unique `SHALL_*` vars = 41 single-var opt-in gates + 1 non-gate keep-temp option** `SHALL_V64_CHANNEL_ISOLATION_KEEP` (left unset).
- **1 gate new since 4ff938a:** `SHALL_V7_MOBILE_E2E` (`apps/local-runtime/test/v7-mobile-transport-live-e2e.test.js`). **0 removed.** The 40 gates already present at 4ff938a were all re-run at 14a47e5 with identical check-group and screenshot counts.
- Plus the optional two-var Playwright adapter probe (`SHALL_V65_PLAYWRIGHT_CORE_PATH` + `SHALL_V65_PLAYWRIGHT_EXECUTABLE_PATH`, path vars, not `=== '1'` gates) in `packages/shall-plugins/test/v65-local-adapters.test.js`, run filtered with `--test-name-pattern=playwright live probe`.
- `SHALL_V64_NPM_OFFLINE` is a packaging helper flag in `scripts/v64-package-helpers.mjs`, not a test gate. No other `=== '1'` gates or alternate truthy gate style were found.
- Every gate var, evidence env and screenshot env in the 42-run plan was checked against its test source at 14a47e5 before the sweep (0 missing; 0 extra gate vars vs the grep). All 41 gates were run — none skipped.

## 3. Sweep method

- **Sequential**, one test file per `node --test --test-reporter=spec <file>` invocation. All 42 runs (41 gates + probe) were recorded once; no repeats, no interruption, no env-correction reruns. New mobile gate placed after routing-ui and before perf-targets (then model gates remained last).
- All inherited `SHALL_*` env vars were stripped for every run; only that run's gate var + its evidence/screenshot path overrides were added. `SHALL_V7_STRESS_E2` ran with `--expose-gc` (its documented committed-evidence command) to record the forced-GC checkpoint; all other gates used plain `node --test`.
- Evidence/screenshot overrides pointed at `/tmp/w247-optin/evidence/<name>.json` and `/tmp/w247-optin/screenshots/<name>`; logs at `/tmp/w247-optin/logs`. Full exact strings are in report `optInRuns[].command`, `[].env`.
- After each run: `git status --porcelain` (full) and `git status --porcelain -- reports` were inspected; `/api/ps`, `/api/tags`, owner port 3995 listener PID and load average were recorded (`optInRuns[].afterRun`).

Representative command pattern (all 42 exact command/env strings are in the report):

```bash
SHALL_V7_MOBILE_E2E=1 \
SHALL_V7_MOBILE_E2E_EVIDENCE=/tmp/w247-optin/evidence/mobile-transport-live.json \
SHALL_V7_MOBILE_E2E_SCREENSHOT_DIR=/tmp/w247-optin/screenshots/mobile-transport \
node --test --test-reporter=spec apps/local-runtime/test/v7-mobile-transport-live-e2e.test.js

SHALL_V7_STRESS_E2=1 \
SHALL_V7_STRESS_E2_EVIDENCE=/tmp/w247-optin/evidence/stress.json \
node --expose-gc --test --test-reporter=spec apps/local-runtime/test/v7-stress-exercise.test.js

SHALL_V65_PLAYWRIGHT_CORE_PATH="$PWD/node_modules/playwright-core" \
SHALL_V65_PLAYWRIGHT_EXECUTABLE_PATH="$HOME/Library/Caches/ms-playwright/chromium-1260/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing" \
node --test --test-reporter=spec '--test-name-pattern=playwright live probe' \
  packages/shall-plugins/test/v65-local-adapters.test.js

# baseline (all opt-in SHALL_* stripped; path-only override for the always-on updater evidence writer)
SHALL_V64_APP_BUNDLE_UPDATER_EVIDENCE=/tmp/w247-optin/evidence/v64-app-bundle-updater-2026-12-22.json \
npm test
```

- Host: `darwin arm64`, macOS 27.0.1 (26A434); node v24.15.0; npm 11.12.1; playwright-core 1.66.1 from the root dependency installed in this worktree; Chromium 161.0.8219.4.
- Preflight: load 6.73, memory pressure warning (code 2), thermal nominal; `/api/ps []`; `/api/tags` 4 with `qwen2.5:0.5b` installed; owner port 3995 listener PID 47013; 0 ambient `SHALL_*`; **2 other `node --test` processes at preflight** (host shared with parallel workers). The host was shared with parallel workers during the sweep (per-run load 5.75–14.21, recorded in the report).

## 4. Opt-in run results (one sequential pass at 14a47e5)

| # | Gate | Test file | Result | Wall | Tests → P/F/S | Evidence |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `SHALL_V64_AUTH_UI_E2E=1` | `v64-auth-ui-reload.test.js` | ✅ pass | 3.3s | 11 → 11/0/0 | ok=true, 10 groups, 4 shots |
| 2 | `SHALL_V64_EMERGENCY_E2E=1` | `v64-emergency-e2e.test.js` | ✅ pass | 4.5s | 1 → 1/0/0 | ok=true, 17 groups, 6 shots |
| 3 | `SHALL_V64_REPAIR_E2E=1` | `v64-repair-live-e2e.test.js` | ✅ pass | 3.2s | 1 → 1/0/0 | ok=true, 12 groups, 7 shots |
| 4 | `SHALL_V64_SHARES_E2E=1` | `v64-shares-live-e2e.test.js` | ✅ pass | 2.9s | 1 → 1/0/0 | ok=true, 17 groups, 5 shots |
| 5 | `SHALL_V64_MYSHARES_E2E=1` | `v64-myshares-live-e2e.test.js` | ✅ pass | 5.6s | 1 → 1/0/0 | ok=true, 14 groups, 6 shots |
| 6 | `SHALL_V64_MIGRATION_E2E=1` | `v64-owner-migration-live-e2e.test.js` | ✅ pass | 5.5s | 1 → 1/0/0 | ok=true, 11 groups, 9 shots |
| 7 | `SHALL_V64_UPDATES_E2E=1` | `v64-updates-apply-e2e.test.js` | ✅ pass | 5.9s | 3 → 3/0/0 | ok=true, 10 groups, 9 shots |
| 8 | `SHALL_V65_CONNECTIONS_E2E=1` | `v65-connections-live-e2e.test.js` | ✅ pass | 4.3s | 1 → 1/0/0 | ok=true, 16 groups, 7 shots |
| 9 | `SHALL_V65_LIVE_UI_E2E=1` | `v65-live-ui-e2e.test.js` | ✅ pass | 13.3s | 1 → 1/0/0 | ok=true, 13 groups, 10 shots |
| 10 | `SHALL_V65_ICON_E2E=1` | `v65-icon-live-e2e.test.js` | ✅ pass | 20.4s | 1 → 1/0/0 | ok=true, 13 groups, 12 shots |
| 11 | `SHALL_V65_QUEUE_E2E=1` | `v65-queue-browser-e2e.test.js` | ✅ pass | 12.2s | 1 → 1/0/0 | ok=true, 11 groups, 13 shots |
| 12 | `SHALL_V65_GOALS_LIFECYCLE_E2E=1` | `v65-goals-lifecycle-e2e.test.js` | ✅ pass | 3s | 1 → 1/0/0 | ok=true, 9 groups, 3 shots |
| 13 | `SHALL_V65_A11Y_E2E=1` | `v65-a11y-matrix.test.js` | ✅ pass | 88.4s | 1 → 1/0/0 | ok=true, 19 shots |
| 14 | `SHALL_V65_SETTINGS_UX_E2E=1` | `v65-settings-live-e2e.test.js` | ✅ pass | 4.4s | 1 → 1/0/0 | ok=true, 11 groups, 7 shots |
| 15 | `SHALL_V65_MODELS_MARKETPLACE_E2E=1` | `v65-models-live-e2e.test.js` | ✅ pass | 7.5s | 1 → 1/0/0 | ok=true, 14 groups, 5 shots |
| 16 | `SHALL_V64_SWITCH_E2E=1` | `v64-switch-live-e2e.test.js` | ✅ pass | 12.6s | 2 → 2/0/0 | ok=true, 13 groups, 5 shots |
| 17 | `SHALL_V64_RESOURCE_CLAIMS_E2E=1` | `v64-resource-claims-e2e.test.js` | ✅ pass | 3.7s | 1 → 1/0/0 | ok=true |
| 18 | `SHALL_V64_CAPTURE_E2E=1` | `v64-capture-live-e2e.test.js` | ✅ pass | 7.1s | 1 → 1/0/0 | ok=true, 23 groups, 11 shots |
| 19 | `SHALL_V64_OUTBOX_E2E=1` | `v64-outbox-live-e2e.test.js` | ✅ pass | 41.3s | 1 → 1/0/0 | ok=true, 9 groups, 8 shots |
| 20 | `SHALL_V64_APP_BUNDLE_E2E=1` | `v64-app-bundle-update-e2e.test.js` | ✅ pass | 2.4s | 1 → 1/0/0 | ok=true |
| 21 | `SHALL_V64_SIMNAME_E2E=1` | `v64-simname-isolation.test.js` | ✅ pass | 5.5s | 10 → 10/0/0 | written (no `ok` field), 11 groups, 6 shots |
| 22 | `SHALL_V64_CHANNEL_ISOLATION=1` | `v64-channel-isolation.test.js` | ✅ pass | 74.5s | 3 → 3/0/0 | verdict pass |
| 23 | `SHALL_V64_COLD_GUI=1` | `v64-stable-package-cold.test.js` | ✅ pass | 31.8s | 2 → 2/0/0 | log only (0 evidence JSON) |
| 24 | `SHALL_WINDOWS_PACKAGE_E2E=1` | `v64-windows-package.test.js` | ✅ pass | 8.6s | 11 → 11/0/0 | log only (0 evidence JSON) |
| 25 | `SHALL_V64_PROVIDER_UI_E2E=1` | `v64-provider-ui-live-e2e.test.js` | ✅ pass | 5.9s | 1 → 1/0/0 | ok=true, 9 groups, 9 shots |
| 26 | `SHALL_V64_BUNDLE_UI_E2E=1` | `v64-bundle-ui.test.js` | ✅ pass | 2.4s | 12 → 12/0/0 | ok=true, 3 groups, 2 shots |
| 27 | `SHALL_V64_RESTART_RECOVERY_E2E=1` | `v64-restart-recovery.test.js` | ✅ pass | 11.8s | 2 → 2/0/0 | status VERIFIED_TEST, 15 groups |
| 28 | `SHALL_V65_DRAFT_LIVE_E2E=1` | `v65-draft-live-e2e.test.js` | ✅ pass | 19s | 1 → 1/0/0 | ok=true, 20 groups, 23 shots |
| 29 | `SHALL_V7_CONTROLS_UI_E2E=1` | `v7-controls-live-e2e.test.js` | ✅ pass | 6.7s | 1 → 1/0/0 | ok=true, 9 groups, 4 shots |
| 30 | `SHALL_V7_MISSION_UI_E2E=1` | `v7-mission-ui-live-e2e.test.js` | ✅ pass | 6.8s | 1 → 1/0/0 | ok=true, 15 groups, 7 shots |
| 31 | `SHALL_V7_APPROVALS_UI_E2E=1` | `v7-approvals-ui-live-e2e.test.js` | ✅ pass | 3s | 1 → 1/0/0 | ok=true, 9 groups, 4 shots |
| 32 | `SHALL_V7_CONTEXT_BACKUP_UI_E2E=1` | `v7-context-backup-ui-live-e2e.test.js` | ✅ pass | 11.6s | 1 → 1/0/0 | ok=true, 14 groups, 7 shots |
| 33 | `SHALL_V7_SCHEDULES_UI_E2E=1` | `v7-schedules-ui-live-e2e.test.js` | ✅ pass | 6.3s | 1 → 1/0/0 | ok=true, 18 groups, 6 shots |
| 34 | `SHALL_V7_REMOTE_UI_E2E=1` | `v7-remote-ui-live-e2e.test.js` | ✅ pass | 7s | 1 → 1/0/0 | ok=true, 13 groups, 9 shots |
| 35 | `SHALL_V7_ROUTING_UI_E2E=1` | `v7-routing-ui-live-e2e.test.js` | ✅ pass | 11.9s | 1 → 1/0/0 | ok=true, 23 groups, 5 shots |
| 36 | `SHALL_V7_MOBILE_E2E=1` | `v7-mobile-transport-live-e2e.test.js` | ✅ pass | 14.5s | 1 → 1/0/0 | ok=true, 15 groups, 8 shots |
| 37 | `SHALL_V7_PERF_TARGETS_E2=1` | `v7-perf-targets.test.js` | ✅ pass | 6.6s | 1 → 1/0/0 | ok=true |
| 38 | `SHALL_V7_STRESS_E2=1` | `v7-stress-exercise.test.js` | ✅ pass | 5.6s | 1 → 1/0/0 | ok=true |
| 39 | `SHALL_V64_MODEL_RELEASE_E2E=1` | `v64-model-release-live-e2e.test.js` | ✅ pass | 15.7s | 1 → 1/0/0 | ok=true |
| 40 | `SHALL_V65_REAL_MODEL_QUEUE_E2E=1` | `v65-real-model-queue-e2e.test.js` | ✅ pass | 1.6s | 1 → 1/0/0 | ok=true |
| 41 | `SHALL_V7_OVERNIGHT_E2=1` | `v7-overnight-exercise.test.js` | ✅ pass | 3.1s | 1 → 1/0/0 | ok=true |
| 42 | `SHALL_V65_PLAYWRIGHT_CORE_PATH` + `SHALL_V65_PLAYWRIGHT_EXECUTABLE_PATH` | `v65-local-adapters.test.js` | ✅ pass | 1.3s | 1 → 1/0/0 | log only (0 evidence JSON) |

**Totals:** 42 recorded runs (41 gates + optional probe), **42 pass, 0 fail**; **89 tests → 89 pass, 0 fail, 0 skipped, 0 cancelled**; **512.6s** summed runner wall (518.0s runner window, 17:10:28.728Z → 17:19:06.730Z) / 511,281.9ms summed Node-reported duration; **236 screenshot files**; **40 evidence JSON files** (39 gate evidence + app-bundle-updater from the default suite); **0 report writes, 0 restore actions, 0 dirty entries after any run**.

### Key evidence outputs

- **mobile-transport live** (`SHALL_V7_MOBILE_E2E`, new): 1/1 pass; evidence ok=true; **15 check groups; 8 screenshots**; 390×844 phone context with no owner cookie + loopback-IdP owner. pairScreen overflowX 0 / scrollWidth 390, claim → owner confirm → paired bearer session (localStorage keys 0, sessionStorage credential present), prompt receipt, offline queue → reconnect flush, refresh, emergency stop with host receipt, honest travel readiness, revoke; phonePageErrors 0, ownerErrors 0, unexpectedPhoneConsoleErrors 0, unexpectedPhoneErrorResponses 0; only expected post-revoke 403 (phoneErrorResponses 1) plus expected offline fetch failures; no raw credential/claim token in evidence.
- **windows-package** (`SHALL_WINDOWS_PACKAGE_E2E`): 11/11 pass in 8.6s — 10 static/launcher-host tests + the opt-in **full Windows ZIP build** (7,496.644ms) with the cached Node win-x64 zip, PE32+ x64 verification, manifest/zip checksum checks. The full build verifies the **new white-tiled 53B PNG-in-ICO at 16/24/32/48/64/128/256 px** (`inspectIco` inside `verifyPackageContents`) and the manifest icon source (`brand/shall-53B/derivatives/windows/Shall.ico`) / sha256. Always-on `v64-win-icon.test.js` also passed in the default suite. Nothing was executed on Windows (real Windows execution UNVERIFIED).
- **perf-targets** (`SHALL_V7_PERF_TARGETS_E2`): 1/1 pass; evidence ok=true; warm interaction feedback p50 33.7 / **p95 35.5 ms** (n=20, target p95 ≤200); cold composer p50 108.641 / **p95 118.594 ms** (n=12, ≤5000); persisted stop barrier p50 1.059 / **p95 2.345 ms** (n=12, ≤1000); `allTargetsMet:true`; cleanup browserClosed/serverClosed/runtimeDbClosed/tempRootRemoved all true; live git head 14a47e5891b028897d1a4d1267f72b32589f7016 / branch swarm/v7-tip-optin / dirty 0.
- **stress** (`SHALL_V7_STRESS_E2`, `--expose-gc`): 1/1 pass; ok=true; `synthetic_scale_fixture_only`; `durationMs` 5404; `forcedGcAvailable:true`; checkpoint `after_forced_gc_when_exposed`; cleanup tempRootRemoved/schedulerStopped/dbClosed all true.
- **overnight** (`SHALL_V7_OVERNIGHT_E2`): 1/1 pass; ok=true; **10/10 rows verified**, `candidate_with_limitations` (6 runtime-wired / 4 not runtime-wired per its classification); row 4 `runtime_e2e_with_real_local_model` through the default real `runPromptRun`: 102-char summary sha256 `1b8698d53a0ef65c31d4fafe869a37fd386880f0a75057f2fa3766639860ef5f`; `paidProviderCalls 0`, `nonLoopbackFetchCalls 0`; deliberately failing assertion handled; local model loaded then warm-unloaded, `/api/ps []`, tags unchanged.
- **model-release-live** (`SHALL_V64_MODEL_RELEASE_E2E`): 1/1 pass; ok=true; preflight 2026-12-22T17:18:44.597Z: qwen2.5:0.5b installed, not resident (`/api/ps []`), load 9.54, memory warning (code 2), thermal nominal; real load → injected idle advance → real request → adapter unload; `postUnload.psModelNames []`, `targetStillInstalled true`; cleanup unloadOk=true, tempDirRemoved=true, envRestored=true, dbClosed=true.
- **real-model-queue** (`SHALL_V65_REAL_MODEL_QUEUE_E2E`): 1/1 pass; ok=true; preflight 2026-12-22T17:19:00.459Z: installed, not resident, `/api/ps []`, load 8.18, memory warning (code 2), thermal nominal; real `DurablePromptScheduler` + default `runPromptRun`: completed, attempts 1, claimedOnce true, output `PONG!` (5 chars, sha256 25833f98cee10429275b61e3da2fb1a8cb7f09fb985bc44a8aaef658a703678e), 647ms; goal progress 100% after explicit evidence+verify; cleanup unloadOk=true, psModelNamesAfter [], installedSetUnchanged=true, tempDirRemoved=true, dbClosed=true, idpClosed=true, schedulerStopped=true.
- **a11y** (`SHALL_V65_A11Y_E2E`): 28/28 combinations (7 viewports × light/dark × en/ar); 536 Tab stops; 1164 contrast text nodes / 0 failures; 56 modal dialogs; 19 shots.
- **channel-isolation** (`SHALL_V64_CHANNEL_ISOLATION`): 3/3 pass in 74.5s; verdict `pass`; live provenance `swarm/v7-tip-optin` / `14a47e5891b028897d1a4d1267f72b32589f7016` / `trackedDirty:false`; temp ports 64857/64859; `tempBaseKept:false`; owner PID 47013 preserved.
- **cold-gui** (`SHALL_V64_COLD_GUI`): 2/2 pass in 31.8s — Stable app + DMG cold launch via LaunchServices, `/v3` served, Apple-event quit stops bundled runtime; log only.
- **resource-claims** (`SHALL_V64_RESOURCE_CLAIMS_E2E`): 1/1 pass; real host facts sampled 2026-12-22T17:13:49.118Z (load 5.75, memory warning code 2, thermal nominal); flag-off maxActive 4; beforeTighten effectiveConcurrency 1 (configured 4, profileCap 1, cpuShareCap 7, effectiveCap 1); tightening capBefore 1 → capAfter 1 (effectiveProfile performance → battery_saver); processKillCallsObserved 0; modelUnloadObserved false; shutdown {"abortsBeforeStop":0,"abortsAfterStop":1,"abortReasonsAfterStop":["shutdown"],"activeAfterStop":0}.
- **new live UI gates (unchanged gates, all passed):** settings-ux (11 groups/7 shots), models-marketplace (14/5), controls-ui (9/4), mission-ui (15/7), approvals-ui (9/4), context-backup-ui (14/7), schedules-ui (18/6), remote-ui (13/9), routing-ui (23/5). Every new live UI gate reported pageErrors 0 / requestFailures 0 and only baseline `/api/v1/updates/status` 503s plus intentional 4xx where authored (models 3 intentional 4xx); routing also has intentional 409/400 responses in its checks. Remote-ui now includes the w245 phone transport/readiness fields (6 new boolean leaves, no flips).

## 5. Baseline default full suite (`npm test`, no opt-in env)

| Metric | Value |
| --- | --- |
| Exit code | **0** |
| Duration | **82.6s** wall (17:19:07.041Z → 17:20:29.646Z); summed workspace `duration_ms` 81,550.25 |
| Workspaces run | 26 |
| Tests | **2414** |
| Pass | **2371** |
| Fail | **0** |
| Skipped | **43** |
| Cancelled / todo | 0 / 0 |

vs 4ff938a baseline (2402 / 2360 / 0 / 42): **+12 tests, +11 pass, +0 fail, +1 skipped** — all in `@shall/local-runtime` (1201→1213 tests, 1161→1172 pass, 40→41 skipped); other 25 workspaces unchanged. Skipped 43 = **41 opt-in env-gated E2E tests** (all 41 ran and passed in the sweep) + vendor/cezar uninitialized submodule + optional Playwright probe (2 path env vars unset). The delta includes the new always-on `v64-win-icon.test.js` and `v7-mobile-transport.test.js` unit tests, plus the new opt-in mobile E2E skip. Per-workspace counts are in report `defaultFullSuite.perWorkspace`.

> **Note:** the always-on `v64-app-bundle-updater.test.js` writes evidence by default on macOS; the baseline was run with the path-only override `SHALL_V64_APP_BUNDLE_UPDATER_EVIDENCE=/tmp/w247-optin/evidence/v64-app-bundle-updater-2026-12-22.json` (not a gate). `reports/` stayed untouched; `git status --porcelain` empty after the suite.

## 6. Host and model-gate safety

- Gate-status observations: `/api/ps` was `[]` at preflight, after every one of the 42 runs, and after sweep/suite; `/api/tags` was the same 4 installed models at every check (`qwen2.5:0.5b`, `qwen2.5-coder:7b`, `gpt-oss:20b`, `qwen3-coder:30b`); `qwen2.5:0.5b` installed=true throughout. Owner port 3995 listener PID 47013 unchanged at all snapshots and all 42 afterRun checks.
- Host snapshots: preflight 2026-12-22T17:10:28.613Z load 6.73 / memory warning (code 2) / thermal nominal; after sweep 2026-12-22T17:19:06.908Z load 7.85 / warning / nominal; after default suite 2026-12-22T17:20:29.883Z load 8.45 / warning / nominal; 0 ambient `SHALL_*` at preflight; 2 other node --test processes at preflight, 0 after sweep/suite. Per-run load 5.75–14.21.
- **model-release-live** — preflight 2026-12-22T17:18:44.597Z: `qwen2.5:0.5b` installed, not running, `/api/ps []`, host load 9.54 / warning (code 2) / thermal nominal (not critical → proceeded); loaded via the real app path then idle-advanced via injected `scheduler.now` to trigger real release; `postUnload.psModelNames []`, `targetStillInstalled true`; cleanup `unloadOk:true`, `targetStillListedAfterCleanup:false`, `tempDirRemoved:true`, `envRestored:true`, `dbClosed:true`.
- **real-model-queue** — preflight 2026-12-22T17:19:00.459Z: installed, not resident, `/api/ps []`, load 8.18 / warning (code 2) / thermal nominal; real `DurablePromptScheduler` + default `runPromptRun`: completed, attempts 1, claimedOnce true, output `PONG!` (5 chars, sha256 25833f98cee10429275b61e3da2fb1a8cb7f09fb985bc44a8aaef658a703678e, 647ms), goal progress 100% after explicit evidence+verify; cleanup `unloadOk:true`, `psModelNamesAfter:[]`, `installedSetUnchanged:true`, `tempDirRemoved:true`, `dbClosed:true`, `idpClosed:true`, `schedulerStopped:true`.
- **overnight** — row-4 preflight at 2026-12-22T17:19:03.668Z: installed, not resident, `/api/ps []`, load 7.85, memory warning (code 2), thermal nominal; after run `/api/ps ["qwen2.5:0.5b"]` then cleanup warm-unloaded only `qwen2.5:0.5b`: `unloadOk:true`, `psModelNamesAfter:[]`, `targetListedAfterUnload:false`, tagsAfterNames same 4, `installedSetUnchanged:true`.
- No pull/download/delete, no other model touched. All three gates ran once, sequentially, after all non-model gates (mobile was the last UI gate before perf/stress/model gates).

## 7. Defects and non-defect observations

**No new product defect observed at `14a47e5`.** No failing assertion, error, skip, timeout or flake in the 42-run sweep; baseline `npm test` exited 0 with 0 failures. No test was weakened and no code/test edit was made. (`defectsFound` entries inside some evidence JSONs are historical findings from authoring workers, not new at this base.)

- **Gate inventory grew 40 → 41** (43 matches / 42 unique vars; 1 non-gate keep flag). The one new gate is `SHALL_V7_MOBILE_E2E`. All 41 gates ran and passed; none skipped.
- **New mobile gate:** 1/1 test, evidence ok=true, 15 check groups / 8 screenshots. It proves the paired-device phone page flows against a temp runtime: claim → desktop confirm → paired bearer session, prompt receipt, offline queue → reconnect flush, refresh, emergency stop with host receipt, honest travel-readiness, revoke; phonePageErrors 0, ownerErrors 0, unexpectedPhoneConsoleErrors 0, unexpectedPhoneErrorResponses 0; expected only a post-revoke 403 (phoneErrorResponses 1) and offline fetch failures. No raw credential/claim token appears in evidence.
- **Windows package:** 11/11 in 8.6s including the opt-in full build (7,496.644ms) with cached Node win-x64 zip and PE32+ validation; full build now also validates the **new white-tiled 7-size Windows ICO** (16/24/32/48/64/128/256 px; PNG-in-ICO) and its manifest metadata. Always-on win-icon tests passed in the default suite. Still **nothing executed on Windows** (PowerShell launchers/node.exe UNVERIFIED on Windows).
- **Default suite growth** is entirely in `@shall/local-runtime` (+12 tests, +11 pass, +1 opt-in skip); all other 25 workspaces unchanged; 0 failures.
- **Perf-targets** MET all 3 targets in one synthetic loopback fixture (p95 35.5 / 118.594 / 2.345 ms). This is not a 14-day qualification and does not cover remote/network cancellation latency or CPU/battery/streaming; E3 remains Pending overall. The run shared the host with parallel workers (afterRun load 10.20).
- **Stress** is `synthetic_scale_fixture_only` (no UI/network); **overnight** is `candidate_with_limitations` with 10/10 verified at each row's own evidence level (6 runtime-wired / 4 not runtime-wired), 0 paid provider calls, 0 non-loopback fetches. Neither claims production readiness.
- **Migration head** in fresh restart-recovery evidence is `0067_v66_schedules` (67 migrations, 178 tables), unchanged from 4ff938a.
- **Live UI gates:** the 9 previously new V7/Settings/Models gates all passed with unchanged check-group and screenshot counts; every live UI gate reported pageErrors 0 / requestFailures 0, with baseline `/api/v1/updates/status` 503s and intentional 4xx recorded in checks.
- **Evidence comparison vs 4ff938a sweep:** 39 shared evidence JSONs → 3,581 prior / 3,587 now boolean leaves, **0 flips**; 6 added boolean leaves all in `remote-ui.json` (phoneLinkVisible + phoneProbe.hasTitle/hasPairForm + mobileTransport tls=false/offLanVerified=false/ownerCookieAccepted=false from w245); 0 removed; only-now = 1 new gate evidence file (`mobile-transport-live.json`, 22 booleans: 16 true / 6 false); only-4ff938a = none. Check/screenshot counts unchanged for shared gate evidence.
- **Writes:** 0 report writes during the 42 runs, 0 restore actions; `git status --porcelain` empty after the sweep and after the default suite, before adding only the 2 scoped files.

## 8. Limits

- Single sequential pass at `14a47e5` (42 recorded runs: 41 gates + optional probe); no repeat runs, no interrupted invocation or rerun.
- Most evidence JSONs embed static `branch`/`baseCommit` constants from the authoring worker, not live provenance. Only `v64-channel-isolation` (`source.branch` / `source.commit` / `trackedDirty`) and `v7-perf-targets` (`git.branch` / `git.head` / `git.dirty`) record live provenance at `14a47e5`; all evidence JSONs were freshly written during this sweep.
- Host memory pressure was warning (code 2) throughout (not critical); thermal nominal. Model gates proceeded because the gate guard refuses only critical memory/thermal and the target was installed and not resident. Host was shared with parallel workers (per-run load 5.75–14.21); 2 other node --test processes were present at preflight. perf-targets is one point-in-time run under that load.
- No real Google accounts, external SaaS, owner data or owner ports used: gated loopback test IdP/OAuth provider + temp SQLite + dynamic ports only. Installed owner app (port 3995 PID 47013) untouched; cold-gui/channel-isolation staged their own apps and quit them.
- Model gates: only pre-installed tiny `qwen2.5:0.5b`, loopback Ollama only; preflight + cleanup asserted; `model-release-live` compresses idle time via injected `scheduler.now`; `real-model-queue` is one conversational ask (no tools/work item, `"PONG!"` 5 chars); `overnight` is synthetic (`candidate_with_limitations`; model output non-deterministic — row 4 102 chars sha256 1b8698d53a0ef65c31d4fafe869a37fd386880f0a75057f2fa3766639860ef5f). Not a soak/multi-model/restart qualification or 14-day E3 claim.
- a11y matrix is automated headless Chromium only (no VoiceOver/screen reader, physical device, WKWebView or WCAG-conformance claim). V7 UI gates are headless Chromium with deterministic seams, loopback IdP and temp runtimes — no physical device, pixel-diff baseline or long soak.
- New mobile gate is a 390×844 Chromium context without owner cookie on a loopback temp runtime — no physical phone, iOS Safari, TLS, relay, push, Tailscale/WireGuard, off-LAN verification; no real provider/model inference beyond the 3 model gates.
- `perf-targets`: only the 3 measured latency targets for one synthetic fixture; no remote/network cancellation latency, CPU/battery/streaming run, or 14-day qualification. `stress`: synthetic, in-process, single run with `--expose-gc`; memory checkpoints are not allocator-level leak proofs; no 14-day soak.
- `windows-package`: Windows ZIP build + static/launcher-host/PE checks (including white-tiled 7-size ICO) only; real Windows execution UNVERIFIED. cold-gui/channel-isolation launch real AppKit apps via LaunchServices on this Mac only.
- Temp artifacts/logs/evidence/screenshots live under `/tmp/w247-optin` only (not committed): 42 sweep logs + default-suite log, 40 evidence JSON (39 gate + 1 updater), 236 screenshots. This report JSON and handoff are the only committed artifacts. `node_modules/` exists in the worktree (gitignored, from `npm ci`).
- Timeline IDs: tree `tree-5b69afa374319480`, task `O06/e3-release-gates` (the assignment message carried no task ID; no timeline tool at this delegation depth — recorded in report only).
- Scope: only `reports/evidence/v7-optin-sweep-2026-12-22.json` + `docs/implementation/workstreams/v7-optin-sweep.md` were updated. No code/tests changed, no merge/push/main edit, no edits to w246/w248/w249 workstreams. The base 14a47e5 already contains the mobile-transport and white-tile Windows icon changes from w243/w244 (not made by this worker).

## 9. Evidence comparison vs 4ff938a sweep (summary)

- Files compared: **39** (38 shared gate evidence JSONs + `v64-app-bundle-updater` from the default suite); boolean leaves: **3,581 prior / 3,587 now**; flips: **0**; added boolean leaves: **6** (all `remote-ui.json`: `/checks/initialStatus/phoneLinkVisible`, `mobileTransport.tls`, `mobileTransport.offLanVerified`, `mobileTransport.ownerCookieAccepted`, `phoneProbe.hasTitle`, `phoneProbe.hasPairForm`); removed: **0**; only-4ff938a: none; only-now: 1 new gate evidence file `mobile-transport-live.json` (22 booleans: 16 true / 6 false). Check-group and screenshot counts identical for shared files.
