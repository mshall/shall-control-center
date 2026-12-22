# V7 exact-tip opt-in acceptance E2E full sweep at 0946eb3 (w253)

**Status:** ALL GREEN — 42/42 current opt-in env-gated single-var gates (1 added since 14a47e5: `SHALL_V7_MOBILE_COMMANDS_E2E`) plus the optional Playwright adapter probe passed on one sequential sweep at `0946eb3` (43/43 runs, 90/90 Node tests, 0 fail, 0 skipped); default full `npm test` exit 0 (2420 tests / 2376 pass / 0 fail / 44 skipped, 26 workspaces). Gate inventory is **44 `=== '1'` matches / 43 unique vars = 42 gates + 1 non-gate keep-temp flag** (`SHALL_V64_CHANNEL_ISOLATION_KEEP`). All evidence/screenshot writes went to `/tmp` — the 41 pre-existing gate runs used the carried-forward `/tmp/w247-optin` paths (overwriting the prior temp-only evidence), the new gate and default-suite updater wrote to `/tmp/w253-optin`; all fresh outputs were consolidated under `/tmp/w253-optin`. **0 report writes, 0 restores** in the repo. No code/test edits. Evidence comparison vs the intact 4ff938a baseline: 39 shared evidence JSONs, **0 boolean flips**, 6 added / 0 removed boolean leaves vs 4ff938a (same 4ff938a-relative delta as 14a47e5), inferred **0 flips / 0 added / 0 removed vs 14a47e5**, +1 new gate evidence file (mobile-commands-live). The carried-forward evidence env paths overwrote the temp-only 14a47e5 /tmp/w247-optin evidence; repo reports/ untouched, 0 report writes.

**Worker:** w253-tip-sweep · **Branch:** `swarm/v7-exact-tip-optin` · **Base:** `0946eb3cdcbd20a7e5162e187d036e8eb9f3afde` (`docs(v7): record owner mobile command inbox and secret scan fix`)
**Worktree:** `.worktrees/worker-253-tip-sweep` · **Timeline:** tree `tree-5b69afa374319480` · no task ID in the assignment message (recorded as missing in the report)
**As of:** 2026-12-22T17:54:41.712Z
**Machine-readable report:** `reports/evidence/v7-exact-tip-optin-sweep-2026-12-22.json` (per-run command, env, exit, duration, counts, evidence digest and key result)

> **Headline:** all 42 current opt-in gates ran and passed at `0946eb3`, including the new `SHALL_V7_MOBILE_COMMANDS_E2E` live owner Command-inbox gate and the Windows package full build. 43/43 runs, 90/90 tests, 0 fail, 0 skipped, summed runner wall **499.5s** (runner window **504.9s**); **240 screenshots**; **41 evidence JSON files** (40 gate evidence + 1 updater from the default suite). Default suite **2420 / 2376 pass / 0 fail / 44 skipped** in 78.1s — +6 tests / +5 pass / 0 fail / +1 skipped vs 14a47e5 ([{"workspace":"@shall/local-runtime","tests":6,"pass":5,"fail":0,"skipped":1}]).
>
> **Note:** host memory pressure was **warning (code 2)** and thermal **nominal** at preflight, after the sweep and after the suite (never critical). The three model gates (`SHALL_V64_MODEL_RELEASE_E2E`, `SHALL_V65_REAL_MODEL_QUEUE_E2E`, `SHALL_V7_OVERNIGHT_E2`) each saw pre-installed `qwen2.5:0.5b` installed and not resident, loaded only it, and warm-unloaded only it: `/api/ps` was `[]` at preflight, after every one of the 43 runs and at all snapshots; `/api/tags` stayed at the same 4 models; no pull/delete. Owner port 3995 listener PID **75841** was unchanged throughout. No product defect observed.

## 1. Scope files

Only these two NEW files are added (no code/test edits, no other docs, no edits to the previous sweep report/handoff):

| File | Change |
| --- | --- |
| `reports/evidence/v7-exact-tip-optin-sweep-2026-12-22.json` | New machine-readable report for the exact-tip 0946eb3 sweep: environment, method, gate inventory (42 gates + probe, 1 new since 14a47e5), host snapshots, per-run order/command/env/exit/duration/Node counts/evidence digest/key result, totals, default full suite, key-gate summaries, observations, defects, limits, evidence comparison vs the 4ff938a baseline and inferred vs 14a47e5. |
| `docs/implementation/workstreams/v7-exact-tip-optin-sweep.md` | This new handoff. |

`npm ci --no-audit --no-fund` created `node_modules/` in this worktree (gitignored; added 65 packages in 869ms). No manifest, lockfile or other file changed. `git status --porcelain` was empty before the sweep, after the sweep and after the default suite — until these two scoped files were added. No merge, no push, no `main` edit, no edits to the parallel w252 artifact build.

## 2. Gate inventory — 42 gates, 1 new since 14a47e5

Command (runs over every file, not just `*.test.js`; double-quote `=== "1"` form checked separately: 0 matches; numeric `=== 1`: 0 matches):

```bash
grep -rhoE "process\.env\.[A-Z0-9_]+ *=== *'1'" apps/local-runtime/test packages/*/test | sort | uniq -c
```

- **44 matches = 43 unique `SHALL_*` vars = 42 single-var opt-in gates + 1 non-gate keep-temp option** `SHALL_V64_CHANNEL_ISOLATION_KEEP` (left unset).
- **1 gate new since 14a47e5:** `SHALL_V7_MOBILE_COMMANDS_E2E` (`apps/local-runtime/test/v7-mobile-commands-live-e2e.test.js`). **0 removed.** The 41 gates already present at 14a47e5 were all re-run at 0946eb3.
- Plus the optional two-var Playwright adapter probe (`SHALL_V65_PLAYWRIGHT_CORE_PATH` + `SHALL_V65_PLAYWRIGHT_EXECUTABLE_PATH`, path vars, not `=== '1'` gates) in `packages/shall-plugins/test/v65-local-adapters.test.js`, run filtered with `--test-name-pattern=playwright live probe`.
- `SHALL_V64_NPM_OFFLINE` is a packaging helper flag in `scripts/v64-package-helpers.mjs`, not a test gate. No other `=== '1'` gates or alternate truthy gate style were found.
- Every gate var, evidence env and screenshot env in the 43-run plan was checked against its test source at 0946eb3 before the sweep (0 missing; 0 extra gate vars vs the grep). All 42 gates were run — none skipped.

## 3. Sweep method

- **Sequential**, one test file per `node --test --test-reporter=spec <file>` invocation. All 43 runs (42 gates + probe) were recorded once; no repeats, no interruption, no env-correction reruns. New mobile-commands gate placed after mobile-transport-live and before perf-targets (then model gates remained last).
- All inherited `SHALL_*` env vars were stripped for every run; only that run's gate var + its evidence/screenshot path overrides were added. `SHALL_V7_STRESS_E2` ran with `--expose-gc` (its documented committed-evidence command) to record the forced-GC checkpoint; all other gates used plain `node --test`.
- Evidence/screenshot overrides pointed at `/tmp/w253-optin/evidence/<name>.json` and `/tmp/w253-optin/screenshots/<name>`; logs at `/tmp/w253-optin/logs`. Full exact strings are in report `optInRuns[].command`, `[].env`.
- After each run: `git status --porcelain` (full) and `git status --porcelain -- reports` were inspected; `/api/ps`, `/api/tags`, owner port 3995 listener PID and load average were recorded (`optInRuns[].afterRun`).

Representative command pattern (all 43 exact command/env strings are in the report):

```bash
SHALL_V7_MOBILE_COMMANDS_E2E=1 \
SHALL_V7_MOBILE_COMMANDS_E2E_EVIDENCE=/tmp/w253-optin/evidence/mobile-commands-live.json \
SHALL_V7_MOBILE_COMMANDS_E2E_SCREENSHOT_DIR=/tmp/w253-optin/screenshots/mobile-commands \
node --test --test-reporter=spec apps/local-runtime/test/v7-mobile-commands-live-e2e.test.js

SHALL_V7_STRESS_E2=1 \
SHALL_V7_STRESS_E2_EVIDENCE=/tmp/w253-optin/evidence/stress.json \
node --expose-gc --test --test-reporter=spec apps/local-runtime/test/v7-stress-exercise.test.js

SHALL_V65_PLAYWRIGHT_CORE_PATH="$PWD/node_modules/playwright-core" \
SHALL_V65_PLAYWRIGHT_EXECUTABLE_PATH="$HOME/Library/Caches/ms-playwright/chromium-1260/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing" \
node --test --test-reporter=spec '--test-name-pattern=playwright live probe' \
  packages/shall-plugins/test/v65-local-adapters.test.js

# baseline (all opt-in SHALL_* stripped; path-only override for the always-on updater evidence writer)
SHALL_V64_APP_BUNDLE_UPDATER_EVIDENCE=/tmp/w253-optin/evidence/v64-app-bundle-updater-2026-12-22.json \
npm test
```

- Host: `darwin arm64`, macOS 27.0.1 (26A434); node v24.15.0; npm 11.12.1; playwright-core 1.66.1 from the root dependency installed in this worktree; Chromium 161.0.8219.4.
- Preflight: load 6.07, memory pressure warning (code 2), thermal nominal; `/api/ps []`; `/api/tags` 4 with `qwen2.5:0.5b` installed; owner port 3995 listener PID 75841; 0 ambient `SHALL_*`; **0 other `node --test` processes at preflight** (host shared with the parallel w252 artifact build). The host was shared during the sweep (per-run load 6.22–21.73, recorded in the report).

## 4. Opt-in run results (one sequential pass at 0946eb3)

| # | Gate | Test file | Result | Wall | Tests → P/F/S | Evidence |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `SHALL_V64_AUTH_UI_E2E=1` | `v64-auth-ui-reload.test.js` | ✅ pass | 4.1s | 11 → 11/0/0 | ok=true, 10 groups, 4 shots |
| 2 | `SHALL_V64_EMERGENCY_E2E=1` | `v64-emergency-e2e.test.js` | ✅ pass | 4.7s | 1 → 1/0/0 | ok=true, 17 groups, 6 shots |
| 3 | `SHALL_V64_REPAIR_E2E=1` | `v64-repair-live-e2e.test.js` | ✅ pass | 3.6s | 1 → 1/0/0 | ok=true, 12 groups, 7 shots |
| 4 | `SHALL_V64_SHARES_E2E=1` | `v64-shares-live-e2e.test.js` | ✅ pass | 2.9s | 1 → 1/0/0 | ok=true, 17 groups, 5 shots |
| 5 | `SHALL_V64_MYSHARES_E2E=1` | `v64-myshares-live-e2e.test.js` | ✅ pass | 5.4s | 1 → 1/0/0 | ok=true, 14 groups, 6 shots |
| 6 | `SHALL_V64_MIGRATION_E2E=1` | `v64-owner-migration-live-e2e.test.js` | ✅ pass | 5.3s | 1 → 1/0/0 | ok=true, 11 groups, 9 shots |
| 7 | `SHALL_V64_UPDATES_E2E=1` | `v64-updates-apply-e2e.test.js` | ✅ pass | 5.7s | 3 → 3/0/0 | ok=true, 10 groups, 9 shots |
| 8 | `SHALL_V65_CONNECTIONS_E2E=1` | `v65-connections-live-e2e.test.js` | ✅ pass | 4.3s | 1 → 1/0/0 | ok=true, 16 groups, 7 shots |
| 9 | `SHALL_V65_LIVE_UI_E2E=1` | `v65-live-ui-e2e.test.js` | ✅ pass | 13.7s | 1 → 1/0/0 | ok=true, 13 groups, 10 shots |
| 10 | `SHALL_V65_ICON_E2E=1` | `v65-icon-live-e2e.test.js` | ✅ pass | 20.3s | 1 → 1/0/0 | ok=true, 13 groups, 12 shots |
| 11 | `SHALL_V65_QUEUE_E2E=1` | `v65-queue-browser-e2e.test.js` | ✅ pass | 12.1s | 1 → 1/0/0 | ok=true, 11 groups, 13 shots |
| 12 | `SHALL_V65_GOALS_LIFECYCLE_E2E=1` | `v65-goals-lifecycle-e2e.test.js` | ✅ pass | 2.9s | 1 → 1/0/0 | ok=true, 9 groups, 3 shots |
| 13 | `SHALL_V65_A11Y_E2E=1` | `v65-a11y-matrix.test.js` | ✅ pass | 86.8s | 1 → 1/0/0 | ok=true, 19 shots |
| 14 | `SHALL_V65_SETTINGS_UX_E2E=1` | `v65-settings-live-e2e.test.js` | ✅ pass | 4.2s | 1 → 1/0/0 | ok=true, 11 groups, 7 shots |
| 15 | `SHALL_V65_MODELS_MARKETPLACE_E2E=1` | `v65-models-live-e2e.test.js` | ✅ pass | 7.4s | 1 → 1/0/0 | ok=true, 14 groups, 5 shots |
| 16 | `SHALL_V64_SWITCH_E2E=1` | `v64-switch-live-e2e.test.js` | ✅ pass | 13s | 2 → 2/0/0 | ok=true, 13 groups, 5 shots |
| 17 | `SHALL_V64_RESOURCE_CLAIMS_E2E=1` | `v64-resource-claims-e2e.test.js` | ✅ pass | 3.7s | 1 → 1/0/0 | ok=true |
| 18 | `SHALL_V64_CAPTURE_E2E=1` | `v64-capture-live-e2e.test.js` | ✅ pass | 6.7s | 1 → 1/0/0 | ok=true, 23 groups, 11 shots |
| 19 | `SHALL_V64_OUTBOX_E2E=1` | `v64-outbox-live-e2e.test.js` | ✅ pass | 41.3s | 1 → 1/0/0 | ok=true, 9 groups, 8 shots |
| 20 | `SHALL_V64_APP_BUNDLE_E2E=1` | `v64-app-bundle-update-e2e.test.js` | ✅ pass | 2.5s | 1 → 1/0/0 | ok=true |
| 21 | `SHALL_V64_SIMNAME_E2E=1` | `v64-simname-isolation.test.js` | ✅ pass | 5.8s | 10 → 10/0/0 | written (no `ok` field), 11 groups, 6 shots |
| 22 | `SHALL_V64_CHANNEL_ISOLATION=1` | `v64-channel-isolation.test.js` | ✅ pass | 59.4s | 3 → 3/0/0 | verdict pass |
| 23 | `SHALL_V64_COLD_GUI=1` | `v64-stable-package-cold.test.js` | ✅ pass | 30.9s | 2 → 2/0/0 | log only (0 evidence JSON) |
| 24 | `SHALL_WINDOWS_PACKAGE_E2E=1` | `v64-windows-package.test.js` | ✅ pass | 8.6s | 11 → 11/0/0 | log only (0 evidence JSON) |
| 25 | `SHALL_V64_PROVIDER_UI_E2E=1` | `v64-provider-ui-live-e2e.test.js` | ✅ pass | 5.9s | 1 → 1/0/0 | ok=true, 9 groups, 9 shots |
| 26 | `SHALL_V64_BUNDLE_UI_E2E=1` | `v64-bundle-ui.test.js` | ✅ pass | 2.7s | 12 → 12/0/0 | ok=true, 3 groups, 2 shots |
| 27 | `SHALL_V64_RESTART_RECOVERY_E2E=1` | `v64-restart-recovery.test.js` | ✅ pass | 12.1s | 2 → 2/0/0 | status VERIFIED_TEST, 15 groups |
| 28 | `SHALL_V65_DRAFT_LIVE_E2E=1` | `v65-draft-live-e2e.test.js` | ✅ pass | 18.9s | 1 → 1/0/0 | ok=true, 20 groups, 23 shots |
| 29 | `SHALL_V7_CONTROLS_UI_E2E=1` | `v7-controls-live-e2e.test.js` | ✅ pass | 6.8s | 1 → 1/0/0 | ok=true, 9 groups, 4 shots |
| 30 | `SHALL_V7_MISSION_UI_E2E=1` | `v7-mission-ui-live-e2e.test.js` | ✅ pass | 6.8s | 1 → 1/0/0 | ok=true, 15 groups, 7 shots |
| 31 | `SHALL_V7_APPROVALS_UI_E2E=1` | `v7-approvals-ui-live-e2e.test.js` | ✅ pass | 3.1s | 1 → 1/0/0 | ok=true, 9 groups, 4 shots |
| 32 | `SHALL_V7_CONTEXT_BACKUP_UI_E2E=1` | `v7-context-backup-ui-live-e2e.test.js` | ✅ pass | 11.7s | 1 → 1/0/0 | ok=true, 14 groups, 7 shots |
| 33 | `SHALL_V7_SCHEDULES_UI_E2E=1` | `v7-schedules-ui-live-e2e.test.js` | ✅ pass | 6.4s | 1 → 1/0/0 | ok=true, 18 groups, 6 shots |
| 34 | `SHALL_V7_REMOTE_UI_E2E=1` | `v7-remote-ui-live-e2e.test.js` | ✅ pass | 7s | 1 → 1/0/0 | ok=true, 13 groups, 9 shots |
| 35 | `SHALL_V7_ROUTING_UI_E2E=1` | `v7-routing-ui-live-e2e.test.js` | ✅ pass | 12.1s | 1 → 1/0/0 | ok=true, 23 groups, 5 shots |
| 36 | `SHALL_V7_MOBILE_E2E=1` | `v7-mobile-transport-live-e2e.test.js` | ✅ pass | 14.6s | 1 → 1/0/0 | ok=true, 15 groups, 8 shots |
| 37 | `SHALL_V7_MOBILE_COMMANDS_E2E=1` | `v7-mobile-commands-live-e2e.test.js` | ✅ pass | 2.7s | 1 → 1/0/0 | ok=true, 5 groups, 4 shots |
| 38 | `SHALL_V7_PERF_TARGETS_E2=1` | `v7-perf-targets.test.js` | ✅ pass | 6.1s | 1 → 1/0/0 | ok=true |
| 39 | `SHALL_V7_STRESS_E2=1` | `v7-stress-exercise.test.js` | ✅ pass | 5.4s | 1 → 1/0/0 | ok=true |
| 40 | `SHALL_V64_MODEL_RELEASE_E2E=1` | `v64-model-release-live-e2e.test.js` | ✅ pass | 15.7s | 1 → 1/0/0 | ok=true |
| 41 | `SHALL_V65_REAL_MODEL_QUEUE_E2E=1` | `v65-real-model-queue-e2e.test.js` | ✅ pass | 1.6s | 1 → 1/0/0 | ok=true |
| 42 | `SHALL_V7_OVERNIGHT_E2=1` | `v7-overnight-exercise.test.js` | ✅ pass | 3.1s | 1 → 1/0/0 | ok=true |
| 43 | `SHALL_V65_PLAYWRIGHT_CORE_PATH` + `SHALL_V65_PLAYWRIGHT_EXECUTABLE_PATH` | `v65-local-adapters.test.js` | ✅ pass | 1.2s | 1 → 1/0/0 | log only (0 evidence JSON) |

**Totals:** 43 recorded runs (42 gates + optional probe), **43 pass, 0 fail**; **90 tests → 90 pass, 0 fail, 0 skipped, 0 cancelled**; **499.5s** summed runner wall (504.9s runner window, 2026-12-22T17:43:35.002Z → 2026-12-22T17:51:59.871Z) / 498131.2ms summed Node-reported duration; **240 screenshot files**; **41 evidence JSON files** (40 gate evidence + app-bundle-updater from the default suite); **0 report writes, 0 restore actions, 0 dirty entries after all runs**.

### Key evidence outputs

- **mobile-commands live** (`SHALL_V7_MOBILE_COMMANDS_E2E`, new): 1/1 pass; evidence ok=true; **5 check groups; 4 screenshots**; owner Settings → Remote Control Command inbox with 2 pending `submit_prompt` commands (inbox rows 2, execDisabled false); **Execute once** → confirm dialog → exactly 1 real prompt row created (promptId pr_30ec8edc) and host receipt returned to phone (mobileExecuted true, mobileReceiptPromptId pr_30ec8edc); **Reject with reason** → rejected with no prompt (mobileStatus rejected, mobileExecuted false, promptTotal 1); 390×844 empty-inbox layout: documentOverflow 0, viewOverflow 0, inboxEmptyVisible true; 2 dialogs; pageErrors 0, requestFailures 0, serverErrors 1 (baseline updates/status 503 only), consoleErrors 1.
- **mobile-transport live** (`SHALL_V7_MOBILE_E2E`): 1/1 pass; evidence ok=true; **15 check groups; 8 screenshots**; 390×844 phone context with no owner cookie + loopback-IdP owner; phonePageErrors 0, ownerErrors 0, unexpectedPhoneConsoleErrors 0, unexpectedPhoneErrorResponses 0; only expected post-revoke 403 (phoneErrorResponses 1) plus expected offline fetch failures.
- **windows-package** (`SHALL_WINDOWS_PACKAGE_E2E`): 11/11 pass in 8.6s — 10 static/launcher-host tests + the opt-in **full Windows ZIP build** (7542.112667ms) with the cached Node win-x64 zip, PE32+ x64 verification, manifest/zip checksum checks. The full build verifies the **white-tiled 53B PNG-in-ICO at 16/24/32/48/64/128/256 px** (`inspectIco` inside `verifyPackageContents`) and the manifest icon source (`brand/shall-53B/derivatives/windows/Shall.ico`) / sha256. Nothing was executed on Windows (real Windows execution UNVERIFIED).
- **perf-targets** (`SHALL_V7_PERF_TARGETS_E2`): 1/1 pass; evidence ok=true; warm interaction feedback p50 33.5 / **p95 36.8 ms** (n=20, target p95 ≤200); cold composer p50 105.703 / **p95 143.914 ms** (n=12, ≤5000); persisted stop barrier p50 1.038 / **p95 2.479 ms** (n=12, ≤1000); `allTargetsMet:true`; cleanup browserClosed/serverClosed/runtimeDbClosed/tempRootRemoved all true; live git head 0946eb3cdcbd20a7e5162e187d036e8eb9f3afde / branch swarm/v7-exact-tip-optin / dirty 0.
- **stress** (`SHALL_V7_STRESS_E2`, `--expose-gc`): 1/1 pass; ok=true; `synthetic_scale_fixture_only`; `durationMs` 5183; `forcedGcAvailable:true`; checkpoint `after_forced_gc_when_exposed`; cleanup tempRootRemoved/schedulerStopped/dbClosed all true.
- **overnight** (`SHALL_V7_OVERNIGHT_E2`): 1/1 pass; ok=true; **10/10 rows verified**, `candidate_with_limitations` (6 runtime-wired / 4 not runtime-wired per its classification); row 4 `runtime_e2e_with_real_local_model` through the default real `runPromptRun`: 104-char summary sha256 `2adaf8a76a7885f2cfa8ec81f34e01de926192095eac73b264a131efd821a6e9`; `paidProviderCalls 0`, `nonLoopbackFetchCalls 0`; deliberately failing assertion handled; local model loaded then warm-unloaded, `/api/ps []`, tags unchanged.
- **model-release-live** (`SHALL_V64_MODEL_RELEASE_E2E`): 1/1 pass; ok=true; preflight 2026-12-22T17:51:37.908Z: qwen2.5:0.5b installed, not resident (`/api/ps []`), load 7.9, memory warning (code 2), thermal nominal; real load → injected idle advance → real request → adapter unload; `postUnload.psModelNames []`, `targetStillInstalled true`; cleanup unloadOk=true, tempDirRemoved=true, envRestored=true, dbClosed=true.
- **real-model-queue** (`SHALL_V65_REAL_MODEL_QUEUE_E2E`): 1/1 pass; ok=true; preflight 2026-12-22T17:51:53.788Z: installed, not resident, `/api/ps []`, load 6.81, memory warning (code 2), thermal nominal; real `DurablePromptScheduler` + default `runPromptRun`: completed, attempts 1, claimedOnce true, output `Pong!` (5 chars, sha256 3289e67adf7e25df3415cdbf8526352b57262c96938768527a22b92a783d2127), 643ms; goal progress 100% after explicit evidence+verify; cleanup unloadOk=true, psModelNamesAfter [], installedSetUnchanged=true, tempDirRemoved=true, dbClosed=true, idpClosed=true, schedulerStopped=true.
- **a11y** (`SHALL_V65_A11Y_E2E`): 28/28 combinations (7 viewports × light/dark × en/ar); 536 Tab stops; 1164 contrast text nodes / 0 failures; 56 modal dialogs; 19 shots.
- **channel-isolation** (`SHALL_V64_CHANNEL_ISOLATION`): 3/3 pass in 59.4s; verdict `pass`; live provenance `swarm/v7-exact-tip-optin` / `0946eb3cdcbd20a7e5162e187d036e8eb9f3afde` / `trackedDirty:false`; temp ports 49221/49222; `tempBaseKept:false`; owner PID 75841 preserved.
- **cold-gui** (`SHALL_V64_COLD_GUI`): 2/2 pass in 30.9s — Stable app + DMG cold launch via LaunchServices, `/v3` served, Apple-event quit stops bundled runtime; log only.
- **resource-claims** (`SHALL_V64_RESOURCE_CLAIMS_E2E`): 1/1 pass; real host facts sampled 2026-12-22T17:46:55.140Z (load 8.22, memory warning code 2, thermal nominal); flag-off maxActive 4; beforeTighten effectiveConcurrency 1 (configured 4, profileCap 1, cpuShareCap 5, effectiveCap 1); tightening capBefore 1 → capAfter 1 (effectiveProfile performance → battery_saver); processKillCallsObserved 0; modelUnloadObserved false; shutdown {"abortsBeforeStop":0,"abortsAfterStop":1,"abortReasonsAfterStop":["shutdown"],"activeAfterStop":0}.
- **live UI gates (all passed):** settings-ux (11 groups/7 shots), models-marketplace (14/5), controls-ui (9/4), mission-ui (15/7), approvals-ui (9/4), context-backup-ui (14/7), schedules-ui (18/6), remote-ui (13/9), routing-ui (23/5), mobile-transport-live (15/8), mobile-commands-live (5/4). Every live UI gate reported pageErrors 0 / requestFailures 0 and only baseline `/api/v1/updates/status` 503s plus intentional 4xx where authored.

## 5. Baseline default full suite (`npm test`, no opt-in env)

| Metric | Value |
| --- | --- |
| Exit code | **0** |
| Duration | **78.1s** wall (2026-12-22T17:52:00.230Z → 2026-12-22T17:53:18.364Z); summed workspace `duration_ms` 77070.76 |
| Workspaces run | 26 |
| Tests | **2420** |
| Pass | **2376** |
| Fail | **0** |
| Skipped | **44** |
| Cancelled / todo | 0 / 0 |

vs 14a47e5 baseline (2414 / 2371 / 0 / 43): **+6 tests, +5 pass, 0 fail, +1 skipped**. Workspace deltas: `[{"workspace":"@shall/local-runtime","tests":6,"pass":5,"fail":0,"skipped":1}]`. Skipped 44 = **42 opt-in env-gated E2E tests** (all 42 ran and passed in the sweep) + vendor/cezar uninitialized submodule + optional Playwright probe (2 path env vars unset). Per-workspace counts are in report `defaultFullSuite.perWorkspace`.

> **Note:** the always-on `v64-app-bundle-updater.test.js` writes evidence by default on macOS; the baseline was run with the path-only override `SHALL_V64_APP_BUNDLE_UPDATER_EVIDENCE=/tmp/w253-optin/evidence/v64-app-bundle-updater-2026-12-22.json` (not a gate). `reports/` stayed untouched; `git status --porcelain` empty after the suite.

## 6. Host and model-gate safety

- Gate-status observations: `/api/ps` was `[]` at preflight, after every one of the 43 runs, and after sweep/suite; `/api/tags` was the same 4 installed models at every check (`qwen2.5:0.5b`, `qwen2.5-coder:7b`, `gpt-oss:20b`, `qwen3-coder:30b`); `qwen2.5:0.5b` installed=true throughout. Owner port 3995 listener PID 75841 unchanged at all snapshots and all 43 afterRun checks.
- Host snapshots: preflight 2026-12-22T17:43:34.839Z load 6.07 / warning (code 2) / nominal; after sweep 2026-12-22T17:52:00.075Z load 6.85 / warning / nominal; after default suite 2026-12-22T17:53:18.648Z load 12.54 / warning / nominal; 0 ambient `SHALL_*` at preflight; 0 other node --test processes at preflight; per-run load 6.22–21.73.
- **model-release-live** — preflight 2026-12-22T17:51:37.908Z: `qwen2.5:0.5b` installed, not running, `/api/ps []`, host load 7.9 / warning (code 2) / nominal (not critical → proceeded); loaded via the real app path then idle-advanced via injected `scheduler.now` to trigger real release; `postUnload.psModelNames []`, `targetStillInstalled true`; cleanup `unloadOk:true`, `tempDirRemoved:true`, `envRestored:true`, `dbClosed:true`.
- **real-model-queue** — preflight 2026-12-22T17:51:53.788Z: installed, not resident, `/api/ps []`, load 6.81 / warning (code 2) / nominal; real `DurablePromptScheduler` + default `runPromptRun`: completed, attempts 1, claimedOnce true, output `Pong!` (5 chars, sha256 3289e67adf7e25df3415cdbf8526352b57262c96938768527a22b92a783d2127, 643ms), goal progress 100% after explicit evidence+verify; cleanup `unloadOk:true`, `psModelNamesAfter:[]`, `installedSetUnchanged:true`, `tempDirRemoved:true`, `dbClosed:true`, `idpClosed:true`, `schedulerStopped:true`.
- **overnight** — row-4 preflight at 2026-12-22T17:51:56.955Z: installed, not resident, `/api/ps []`, load 6.75, memory warning (code 2), thermal nominal; after run `/api/ps ["qwen2.5:0.5b"]` then cleanup warm-unloaded only `qwen2.5:0.5b`: `unloadOk:true`, `psModelNamesAfter:[]`, tagsAfterNames same 4, `installedSetUnchanged:true`.
- No pull/download/delete, no other model touched. All three gates ran once, sequentially, after all non-model gates (mobile-commands-live was the last UI gate before perf/stress/model gates).

## 7. Defects and non-defect observations

**No new product defect observed at `0946eb3`.** No failing assertion, error, skip, timeout or flake in the 43-run sweep; baseline `npm test` exited 0 with 0 failures. No test was weakened and no code/test edit was made. (`defectsFound` entries inside some evidence JSONs are historical findings from authoring workers, not new at this base.)

- **Gate inventory grew 41 → 42** (44 matches / 43 unique vars; 1 non-gate keep flag). The one new gate is `SHALL_V7_MOBILE_COMMANDS_E2E`. All 42 gates ran and passed; none skipped.
- **New mobile-commands gate:** 1/1 test, evidence ok=true, 5 check groups / 4 screenshots. It proves the owner Settings → Remote Control Command inbox: Execute once (confirm dialog) creates exactly one real prompt + host receipt to the phone; Reject with reason creates no prompt; 390px empty-inbox layout has no overflow; pageErrors 0 / requestFailures 0; only baseline `/api/v1/updates/status` 503 console/server entries.
- **Windows package:** 11/11 in 8.6s including the opt-in full build (7542.112667ms) with cached Node win-x64 zip and PE32+ validation; full build also validates the **white-tiled 7-size Windows ICO** (16/24/32/48/64/128/256 px; PNG-in-ICO) and its manifest metadata. Still **nothing executed on Windows** (PowerShell launchers/node.exe UNVERIFIED on Windows).
- **Default suite delta:** +6 tests, +5 pass, 0 fail, +1 skipped in `[{"workspace":"@shall/local-runtime","tests":6,"pass":5,"fail":0,"skipped":1}]`.
- **Perf-targets** MET all 3 targets in one synthetic loopback fixture (p95 36.8 / 143.914 / 2.479 ms). This is not a 14-day qualification and does not cover remote/network cancellation latency or CPU/battery/streaming; E3 remains Pending overall. The run shared the host with the parallel artifact build (afterRun load 8.07).
- **Stress** is `synthetic_scale_fixture_only` (no UI/network); **overnight** is `candidate_with_limitations` with 10/10 verified at each row's own evidence level (6 runtime-wired / 4 not runtime-wired), 0 paid provider calls, 0 non-loopback fetches. Neither claims production readiness.
- **Migration head** in fresh restart-recovery evidence is `0067_v66_schedules` (67 migrations).
- **Live UI gates:** the 10 prior V7/Settings/Models/mobile gates plus the new mobile-commands-live gate all passed; every live UI gate reported pageErrors 0 / requestFailures 0, with baseline `/api/v1/updates/status` 503s and intentional 4xx recorded in checks.
- **Evidence comparison vs intact 4ff938a baseline:** 39 shared evidence JSONs → 3581 prior / 3587 now boolean leaves, **0 flips**; 6 added / 0 removed boolean leaves vs 4ff938a; only-now = ["mobile-commands-live","mobile-transport-live"]; only-4ff938a = []. Added leaves: [{"file":"remote-ui.json","pointer":"/checks/initialStatus/phoneLinkVisible","now":true},{"file":"remote-ui.json","pointer":"/checks/initialStatus/mobileTransport/tls","now":false},{"file":"remote-ui.json","pointer":"/checks/initialStatus/mobileTransport/offLanVerified","now":false},{"file":"remote-ui.json","pointer":"/checks/initialStatus/mobileTransport/ownerCookieAccepted","now":false},{"file":"remote-ui.json","pointer":"/checks/initialStatus/phoneProbe/hasTitle","now":true},{"file":"remote-ui.json","pointer":"/checks/initialStatus/phoneProbe/hasPairForm","now":true}]. The prior 14a47e5 report recorded the identical 4ff938a-relative boolean delta (same 6 added leaves, 0 flips), so the shared boolean leaf set and values match 14a47e5 as well: inferred **0 flips / 0 added / 0 removed vs 14a47e5**; only additional evidence file = mobile-commands-live.json (new gate). **Direct 14a47e5 comparison unavailable:** the sweep's carried-forward evidence env paths overwrote the temp-only /tmp/w247-optin evidence/screenshots (repo reports/ untouched, 0 report writes). Check/screenshot counts unchanged for shared gate evidence.
- **Writes:** 0 report writes during the 43 runs, 0 restore actions; `git status --porcelain` empty after the sweep and after the default suite, before adding only the 2 new scoped files.

## 8. Limits

- Single sequential pass at `0946eb3` (43 recorded runs: 42 gates + optional probe); no repeat runs, no interrupted invocation or rerun.
- Most evidence JSONs embed static `branch`/`baseCommit` constants from the authoring worker, not live provenance. Only `v64-channel-isolation` (`source.branch` / `source.commit` / `trackedDirty`) and `v7-perf-targets` (`git.branch` / `git.head` / `git.dirty`) record live provenance at `0946eb3`; all evidence JSONs were freshly written during this sweep.
- Evidence path reuse: the prior plan's evidence/screenshot override values pointed to /tmp/w247-optin and were carried forward for the 41 pre-existing gate runs, so the 14a47e5 sweep's temp-only evidence/screenshots were overwritten (never committed). Repo `reports/` was untouched (0 report writes); fresh outputs were consolidated to `/tmp/w253-optin`. The boolean evidence comparison is therefore direct against the intact 4ff938a baseline (/tmp/w242-optin) and inferred against 14a47e5 via the identical 4ff938a-relative delta recorded in the prior report (0 flips, 6 added leaves, 0 removed).
- Host memory pressure was warning (code 2) throughout (not critical); thermal nominal. Model gates proceeded because the gate guard refuses only critical memory/thermal and the target was installed and not resident. Host was shared with the parallel w252 artifact build (per-run load 6.22–21.73); 0 other node --test processes were present at preflight. perf-targets is one point-in-time run under that load.
- No real Google accounts, external SaaS, owner data or owner ports used: gated loopback test IdP/OAuth provider + temp SQLite + dynamic ports only. Installed owner app (port 3995 PID 75841) untouched; cold-gui/channel-isolation staged their own apps and quit them.
- Model gates: only pre-installed tiny `qwen2.5:0.5b`, loopback Ollama only; preflight + cleanup asserted; `model-release-live` compresses idle time via injected `scheduler.now`; `real-model-queue` is one conversational ask (no tools/work item, `"Pong!"` 5 chars); `overnight` is synthetic (`candidate_with_limitations`; model output non-deterministic — row 4 104 chars sha256 2adaf8a76a7885f2cfa8ec81f34e01de926192095eac73b264a131efd821a6e9). Not a soak/multi-model/restart qualification or 14-day E3 claim.
- a11y matrix is automated headless Chromium only (no VoiceOver/screen reader, physical device, WKWebView or WCAG-conformance claim). V7 UI gates are headless Chromium with deterministic seams, loopback IdP and temp runtimes — no physical device, pixel-diff baseline or long soak.
- The new mobile-commands gate is a 1440×900 desktop Chromium context (then 390×844 empty-inbox width check) against a temp runtime + loopback IdP; the phone submits via Node against the real `/api/v1/remote-mobile/commands` route. No physical phone, iOS Safari, TLS, relay, push, Tailscale/WireGuard or off-LAN verification. The mobile-transport gate is a 390×844 Chromium context without owner cookie on a loopback temp runtime. No real provider/model inference beyond the 3 model gates.
- `perf-targets`: only the 3 measured latency targets for one synthetic fixture; no remote/network cancellation latency, CPU/battery/streaming run, or 14-day qualification. `stress`: synthetic, in-process, single run with `--expose-gc`; memory checkpoints are not allocator-level leak proofs; no 14-day soak.
- `windows-package`: Windows ZIP build + static/launcher-host/PE checks (including white-tiled 7-size ICO) only; real Windows execution UNVERIFIED. cold-gui/channel-isolation launch real AppKit apps via LaunchServices on this Mac only.
- Temp artifacts/logs/evidence/screenshots live under `/tmp/w253-optin` only (not committed): 43 sweep logs + default-suite log, 41 evidence JSON (40 gate + 1 updater), 240 screenshots. This report JSON and handoff are the only committed artifacts. `node_modules/` exists in the worktree (gitignored, from `npm ci`).
- Timeline: tree `tree-5b69afa374319480` came from session context; the assignment message carried no task ID (no timeline tool at this delegation depth — recorded in report only).
- Scope: only NEW `reports/evidence/v7-exact-tip-optin-sweep-2026-12-22.json` + NEW `docs/implementation/workstreams/v7-exact-tip-optin-sweep.md` were added. No code/tests changed, no merge/push/main edit. The base 0946eb3 already contains the w251 mobile command inbox and secret scan fix (not made by this worker).

## 9. Evidence comparison vs 4ff938a (direct) and 14a47e5 (inferred) summary

- Files compared (direct, vs intact 4ff938a baseline): **39** (38 shared gate evidence JSONs + `v64-app-bundle-updater` from the default suite); boolean leaves: **3581 prior / 3587 now**; flips: **0**; added boolean leaves: **6** (same 6 remote-ui phone/mobileTransport leaves the 14a47e5 report recorded); removed: **0**; only-4ff938a: none; only-now: ["mobile-commands-live","mobile-transport-live"].
- Inferred vs 14a47e5: **0 flips, 0 added, 0 removed** on shared evidence files (identical 4ff938a-relative boolean delta); only-now = mobile-commands-live.json (new gate). Direct comparison unavailable because carried-forward evidence env paths overwrote the temp-only /tmp/w247-optin 14a47e5 evidence. Repo reports/ untouched: 0 report writes.
