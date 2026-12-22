# V7 opt-in acceptance E2E full sweep at 4ff938a (w242)

**Status:** ALL GREEN — 40/40 current opt-in env-gated single-var gates (13 new since r93: Settings UX, Models marketplace, the 10 V7 gates, and Windows package) plus the optional Playwright adapter probe passed on one sequential sweep at `4ff938a` (41/41 runs, 88/88 Node tests, 0 fail, 0 skipped); default full `npm test` exit 0 (2402 tests / 2360 pass / 0 fail / 42 skipped, 26 workspaces). Gate inventory is now **42 `=== '1'` matches / 41 unique vars = 40 gates + 1 non-gate keep-temp flag** (`SHALL_V64_CHANNEL_ISOLATION_KEEP`). All evidence/screenshot writes redirected to `/tmp/w242-optin` — **0 report writes, 0 restores**. No code/test edits.

**Worker:** w242-v7-optin · **Branch:** `swarm/v7-optin-sweep` · **Base:** `4ff938aa1090bbce44b6c6acd3f28f3050584d46` (`docs(v7): record performance targets, routing/team UI and bilingual handover`)
**Worktree:** `.worktrees/worker-242-v7-optin` · **Timeline:** tree `tree-5b69afa374319480` · task `O06/e3-release-gates`
**As of:** 2026-12-22 16:44 UTC (20:44 Asia/Dubai)
**Machine-readable report:** `reports/evidence/v7-optin-sweep-2026-12-22.json` (per-run command, env, exit, duration, counts, evidence digest and key result)

> **Headline:** every one of the 40 current opt-in gates ran and passed at `4ff938a`, including all 13 gates added since r93. 41/41 runs, 88/88 tests, 0 fail, 0 skipped, summed runner wall **500.2s** (runner window **507.3s**); **228 screenshots** written to `/tmp`; **39 evidence JSON files** (38 gate evidence + 1 updater evidence from the default suite). Default suite **2402 / 2360 pass / 0 fail / 42 skipped** in 84.2s — +427 tests / +414 pass / +13 skipped vs r93.
>
> **Note:** host memory pressure was **warning (code 2)** and thermal **nominal** at preflight, after the sweep and after the suite (never critical). The three model gates (`SHALL_V64_MODEL_RELEASE_E2E`, `SHALL_V65_REAL_MODEL_QUEUE_E2E`, `SHALL_V7_OVERNIGHT_E2`) each saw pre-installed `qwen2.5:0.5b` installed and not resident, loaded only it, and warm-unloaded only it: `/api/ps` was `[]` at preflight, after every one of the 41 runs and at every snapshot; `/api/tags` stayed at the same 4 models; no pull/delete. Owner port 3995 listener PID **19306** was unchanged throughout. No product defect observed.

## 1. Scope files

Only these two files are new (no code/test edits, no other docs):

| File | Change |
| --- | --- |
| `reports/evidence/v7-optin-sweep-2026-12-22.json` | NEW machine-readable report: environment, method, gate inventory (40 gates + probe, 13 new since r93), host snapshots, per-run order/command/env/exit/duration/Node counts/evidence digest/key result, totals, default full suite, key-gate summaries, observations, defects, limits, evidence comparison vs r93. |
| `docs/implementation/workstreams/v7-optin-sweep.md` | NEW — this handoff. |

`npm ci --no-audit --no-fund` created `node_modules/` in this worktree (gitignored; 65 packages, 826ms). No manifest, lockfile or other file changed. `git status --porcelain` was empty before the sweep, after the sweep and after the default suite — until these two scoped files were added. No merge, no push, no `main` edit, no edits to the parallel w240 packaging or w241 Windows static workstreams.

## 2. Gate inventory — 40 gates, 13 new since r93

Command (runs over every file, not just `*.test.js`; double-quote `=== "1"` form checked separately: 0 matches):

```bash
grep -rhoE "process\.env\.[A-Z0-9_]+ *=== *'1'" apps/local-runtime/test packages/*/test | sort | uniq -c
```

- **42 matches = 41 unique `SHALL_*` vars = 40 single-var opt-in gates + 1 non-gate keep-temp option** `SHALL_V64_CHANNEL_ISOLATION_KEEP` (left unset).
- **13 gates new since r93** (which had 27 gates / 29 matches / 28 unique vars): `SHALL_V65_SETTINGS_UX_E2E`, `SHALL_V65_MODELS_MARKETPLACE_E2E`, `SHALL_V7_CONTROLS_UI_E2E`, `SHALL_V7_MISSION_UI_E2E`, `SHALL_V7_APPROVALS_UI_E2E`, `SHALL_V7_CONTEXT_BACKUP_UI_E2E`, `SHALL_V7_SCHEDULES_UI_E2E`, `SHALL_V7_REMOTE_UI_E2E`, `SHALL_V7_ROUTING_UI_E2E`, `SHALL_V7_PERF_TARGETS_E2`, `SHALL_V7_STRESS_E2`, `SHALL_V7_OVERNIGHT_E2`, `SHALL_WINDOWS_PACKAGE_E2E`. **0 removed.**
- Plus the optional two-var Playwright adapter probe (`SHALL_V65_PLAYWRIGHT_CORE_PATH` + `SHALL_V65_PLAYWRIGHT_EXECUTABLE_PATH`, path vars, not `=== '1'` gates) in `packages/shall-plugins/test/v65-local-adapters.test.js`, run filtered with `--test-name-pattern=playwright live probe`.
- `SHALL_V64_NPM_OFFLINE` is a packaging helper flag in `scripts/v64-package-helpers.mjs`, not a test gate. No other `=== '1'` gates or alternate truthy gate style were found.
- Every gate var, evidence env and screenshot env in the 41-run plan was checked against its test source at `4ff938a` before the sweep (0 missing; 0 extra gate vars vs the grep). All 40 gates were run — none skipped.

## 3. Sweep method

- **Sequential**, one test file per `node --test --test-reporter=spec <file>` invocation. Order 1 was smoke-run through the same runner; orders 2–41 followed sequentially. No repeats, no interruption, no env-correction reruns.
- All inherited `SHALL_*` env vars were stripped for every run; only that run's gate var + its evidence/screenshot path overrides were added. `SHALL_V7_STRESS_E2` ran with `--expose-gc` (its documented committed-evidence command) to record the forced-GC checkpoint; all other gates used plain `node --test`.
- Evidence/screenshot overrides pointed at `/tmp/w242-optin/evidence/<name>.json` and `/tmp/w242-optin/screenshots/<name>`; logs at `/tmp/w242-optin/logs`. Full exact strings are in report `optInRuns[].command`, `[].env`.
- After each run: `git status --porcelain` (full) and `git status --porcelain -- reports` were inspected; `/api/ps`, `/api/tags`, owner port 3995 listener PID and load average were recorded (`optInRuns[].afterRun`).

Representative command pattern (all 41 exact command/env strings are in the report):

```bash
SHALL_V65_SETTINGS_UX_E2E=1 \
SHALL_V65_SETTINGS_UX_E2E_EVIDENCE=/tmp/w242-optin/evidence/settings-ux.json \
SHALL_V65_SETTINGS_UX_E2E_SCREENSHOT_DIR=/tmp/w242-optin/screenshots/settings-ux \
node --test --test-reporter=spec apps/local-runtime/test/v65-settings-live-e2e.test.js

SHALL_V7_STRESS_E2=1 \
SHALL_V7_STRESS_E2_EVIDENCE=/tmp/w242-optin/evidence/stress.json \
node --expose-gc --test --test-reporter=spec apps/local-runtime/test/v7-stress-exercise.test.js

SHALL_V65_PLAYWRIGHT_CORE_PATH="$PWD/node_modules/playwright-core" \
SHALL_V65_PLAYWRIGHT_EXECUTABLE_PATH="$HOME/Library/Caches/ms-playwright/chromium-1260/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing" \
node --test --test-reporter=spec '--test-name-pattern=playwright live probe' \
  packages/shall-plugins/test/v65-local-adapters.test.js

# baseline (all opt-in SHALL_* stripped; path-only override for the always-on updater evidence writer)
SHALL_V64_APP_BUNDLE_UPDATER_EVIDENCE=/tmp/w242-optin/evidence/v64-app-bundle-updater-2026-12-22.json \
npm test
```

- Host: `darwin arm64`, macOS 27.0.1 (26A434); node v24.15.0; npm 11.12.1; playwright-core 1.66.1 from the root dependency installed in this worktree; Chromium 161.0.8219.4.
- Preflight: load 10.49, memory pressure warning (code 2), thermal nominal; `/api/ps []`; `/api/tags` 4 with `qwen2.5:0.5b` installed; owner port 3995 listener PID 19306; 0 other `node --test` processes; 0 ambient `SHALL_*`. The host was shared with parallel worker processes during the sweep (per-run load 6.14–13.95, recorded in the report).

## 4. Opt-in run results (one sequential pass at 4ff938a)

| # | Gate | Test file | Result | Wall | Tests → P/F/S | Evidence |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `SHALL_V64_AUTH_UI_E2E=1` | `v64-auth-ui-reload.test.js` | ✅ pass | 3.7s | 11 → 11/0/0 | ok, 10 groups, 4 shots |
| 2 | `SHALL_V64_EMERGENCY_E2E=1` | `v64-emergency-e2e.test.js` | ✅ pass | 4.9s | 1 → 1/0/0 | ok, 17 groups, 6 shots |
| 3 | `SHALL_V64_REPAIR_E2E=1` | `v64-repair-live-e2e.test.js` | ✅ pass | 3.6s | 1 → 1/0/0 | ok, 12 groups, 7 shots |
| 4 | `SHALL_V64_SHARES_E2E=1` | `v64-shares-live-e2e.test.js` | ✅ pass | 3.0s | 1 → 1/0/0 | ok, 17 groups, 5 shots |
| 5 | `SHALL_V64_MYSHARES_E2E=1` | `v64-myshares-live-e2e.test.js` | ✅ pass | 6.5s | 1 → 1/0/0 | ok, 14 groups, 6 shots |
| 6 | `SHALL_V64_MIGRATION_E2E=1` | `v64-owner-migration-live-e2e.test.js` | ✅ pass | 5.5s | 1 → 1/0/0 | ok, 11 groups, 9 shots |
| 7 | `SHALL_V64_UPDATES_E2E=1` | `v64-updates-apply-e2e.test.js` | ✅ pass | 5.8s | 3 → 3/0/0 | ok, 10 groups, 9 shots |
| 8 | `SHALL_V65_CONNECTIONS_E2E=1` | `v65-connections-live-e2e.test.js` | ✅ pass | 4.4s | 1 → 1/0/0 | ok, 16 groups, 7 shots |
| 9 | `SHALL_V65_LIVE_UI_E2E=1` | `v65-live-ui-e2e.test.js` | ✅ pass | 13.7s | 1 → 1/0/0 | ok, 13 groups, 10 shots |
| 10 | `SHALL_V65_ICON_E2E=1` | `v65-icon-live-e2e.test.js` | ✅ pass | 20.1s | 1 → 1/0/0 | ok, 13 groups, 12 shots |
| 11 | `SHALL_V65_QUEUE_E2E=1` | `v65-queue-browser-e2e.test.js` | ✅ pass | 11.9s | 1 → 1/0/0 | ok, 11 groups, 13 shots |
| 12 | `SHALL_V65_GOALS_LIFECYCLE_E2E=1` | `v65-goals-lifecycle-e2e.test.js` | ✅ pass | 3.0s | 1 → 1/0/0 | ok, 9 groups, 3 shots |
| 13 | `SHALL_V65_A11Y_E2E=1` | `v65-a11y-matrix.test.js` | ✅ pass | 89.0s | 1 → 1/0/0 | ok, summary 28/28, 19 shots |
| 14 | `SHALL_V65_SETTINGS_UX_E2E=1` | `v65-settings-live-e2e.test.js` | ✅ pass | 4.3s | 1 → 1/0/0 | ok, 11 groups, 7 shots |
| 15 | `SHALL_V65_MODELS_MARKETPLACE_E2E=1` | `v65-models-live-e2e.test.js` | ✅ pass | 7.6s | 1 → 1/0/0 | ok, 14 groups, 5 shots |
| 16 | `SHALL_V64_SWITCH_E2E=1` | `v64-switch-live-e2e.test.js` | ✅ pass | 12.9s | 2 → 2/0/0 | ok, 13 groups, 5 shots |
| 17 | `SHALL_V64_RESOURCE_CLAIMS_E2E=1` | `v64-resource-claims-e2e.test.js` | ✅ pass | 3.8s | 1 → 1/0/0 | ok, host facts sampled, 0 shots |
| 18 | `SHALL_V64_CAPTURE_E2E=1` | `v64-capture-live-e2e.test.js` | ✅ pass | 7.3s | 1 → 1/0/0 | ok, 23 groups, 11 shots |
| 19 | `SHALL_V64_OUTBOX_E2E=1` | `v64-outbox-live-e2e.test.js` | ✅ pass | 41.3s | 1 → 1/0/0 | ok, 9 groups, 8 shots |
| 20 | `SHALL_V64_APP_BUNDLE_E2E=1` | `v64-app-bundle-update-e2e.test.js` | ✅ pass | 2.5s | 1 → 1/0/0 | ok, safety-guard verdict, 0 shots |
| 21 | `SHALL_V64_SIMNAME_E2E=1` | `v64-simname-isolation.test.js` | ✅ pass | 5.9s | 10 → 10/0/0 | written (no `ok` field), 11 groups, 6 shots |
| 22 | `SHALL_V64_CHANNEL_ISOLATION=1` | `v64-channel-isolation.test.js` | ✅ pass | 68.8s | 3 → 3/0/0 | verdict `pass`, live provenance, 0 shots |
| 23 | `SHALL_V64_COLD_GUI=1` | `v64-stable-package-cold.test.js` | ✅ pass | 34.2s | 2 → 2/0/0 | log only (0 evidence JSON) |
| 24 | `SHALL_WINDOWS_PACKAGE_E2E=1` | `v64-windows-package.test.js` | ✅ pass | 8.7s | 11 → 11/0/0 | log only (0 evidence JSON) |
| 25 | `SHALL_V64_PROVIDER_UI_E2E=1` | `v64-provider-ui-live-e2e.test.js` | ✅ pass | 5.6s | 1 → 1/0/0 | ok, 9 groups, 9 shots |
| 26 | `SHALL_V64_BUNDLE_UI_E2E=1` | `v64-bundle-ui.test.js` | ✅ pass | 2.6s | 12 → 12/0/0 | ok, 3 groups, 2 shots |
| 27 | `SHALL_V64_RESTART_RECOVERY_E2E=1` | `v64-restart-recovery.test.js` | ✅ pass | 11.9s | 2 → 2/0/0 | status `VERIFIED_TEST`, 15 checks |
| 28 | `SHALL_V65_DRAFT_LIVE_E2E=1` | `v65-draft-live-e2e.test.js` | ✅ pass | 19.2s | 1 → 1/0/0 | ok, 20 groups, 23 shots |
| 29 | `SHALL_V7_CONTROLS_UI_E2E=1` | `v7-controls-live-e2e.test.js` | ✅ pass | 7.1s | 1 → 1/0/0 | ok, 9 groups, 4 shots |
| 30 | `SHALL_V7_MISSION_UI_E2E=1` | `v7-mission-ui-live-e2e.test.js` | ✅ pass | 6.6s | 1 → 1/0/0 | ok, 15 groups, 7 shots |
| 31 | `SHALL_V7_APPROVALS_UI_E2E=1` | `v7-approvals-ui-live-e2e.test.js` | ✅ pass | 3.0s | 1 → 1/0/0 | ok, 9 groups, 4 shots |
| 32 | `SHALL_V7_CONTEXT_BACKUP_UI_E2E=1` | `v7-context-backup-ui-live-e2e.test.js` | ✅ pass | 11.6s | 1 → 1/0/0 | ok, 14 groups, 7 shots |
| 33 | `SHALL_V7_SCHEDULES_UI_E2E=1` | `v7-schedules-ui-live-e2e.test.js` | ✅ pass | 6.3s | 1 → 1/0/0 | ok, 18 groups, 6 shots |
| 34 | `SHALL_V7_REMOTE_UI_E2E=1` | `v7-remote-ui-live-e2e.test.js` | ✅ pass | 6.8s | 1 → 1/0/0 | ok, 13 groups, 9 shots |
| 35 | `SHALL_V7_ROUTING_UI_E2E=1` | `v7-routing-ui-live-e2e.test.js` | ✅ pass | 12.2s | 1 → 1/0/0 | ok, 23 groups, 5 shots |
| 36 | `SHALL_V7_PERF_TARGETS_E2=1` | `v7-perf-targets.test.js` | ✅ pass | 6.7s | 1 → 1/0/0 | ok, 3 targets MET |
| 37 | `SHALL_V7_STRESS_E2=1` | `v7-stress-exercise.test.js` | ✅ pass | 5.7s | 1 → 1/0/0 | ok, synthetic, --expose-gc |
| 38 | `SHALL_V64_MODEL_RELEASE_E2E=1` | `v64-model-release-live-e2e.test.js` | ✅ pass | 15.6s | 1 → 1/0/0 | ok, status passed, unload clean |
| 39 | `SHALL_V65_REAL_MODEL_QUEUE_E2E=1` | `v65-real-model-queue-e2e.test.js` | ✅ pass | 1.7s | 1 → 1/0/0 | ok, status passed, /api/ps [] |
| 40 | `SHALL_V7_OVERNIGHT_E2=1` | `v7-overnight-exercise.test.js` | ✅ pass | 3.9s | 1 → 1/0/0 | ok, 10/10 rows verified |
| 41 | `SHALL_V65_PLAYWRIGHT_CORE_PATH` + `SHALL_V65_PLAYWRIGHT_EXECUTABLE_PATH` | `v65-local-adapters.test.js` | ✅ pass | 1.3s | 1 → 1/0/0 | log only (0 evidence JSON) |

**Totals:** 41 recorded runs (40 gates + optional probe), **41 pass, 0 fail**; **88 tests → 88 pass, 0 fail, 0 skipped, 0 cancelled**; **500.2s** summed runner wall (507.3s runner window, 16:32:20.095Z → 16:40:47.394Z) / 497,528.6ms summed Node-reported duration; **228 screenshot files**; **39 evidence JSON files** (38 gate evidence + app-bundle-updater from the default suite); **0 report writes, 0 restore actions, 0 dirty entries after any run**.

### Key evidence outputs for the 13 new gates

- **settings-ux** (`SHALL_V65_SETTINGS_UX_E2E`, w202 line): 1/1 pass; evidence ok=true; 11 check groups; 7 screenshots. Search `1 of 20` sections, sidebar navigation, plugin enable consent dialog → runtime-enabled; system permissions honest "Unknown — not verified"; theme picker `#aa3300` persisted reload, dark-theme survived, reset; mobile 390×844 no horizontal overflow; pageErrors 0, requestFailures 0; only baseline `/api/v1/updates/status` 503 (3).
- **models-marketplace** (`SHALL_V65_MODELS_MARKETPLACE_E2E`, w205 line): 1/1 pass; ok=true; 14 check groups; 5 screenshots. Auto-detect on open (fake seams: 10 marketplace cards), toggle disable → `400 model/unsupported` and excluded from selector → re-enable; curated install spawns `ollama pull qwen3:0.6b` via injected child seam (no real pull), progress 35%, duplicate 409, non-allowlisted 400, failed pull safe error; mobile 390 no overflow; pageErrors 0; only baseline updates 503 (1) + 3 intentional 4xx.
- **controls-ui** (`SHALL_V7_CONTROLS_UI_E2E`): 1/1 pass; ok=true; 9 check groups; 4 screenshots; 1 confirm dialog. Budget limit created (`201`) / removed (`200`), budget+watchdog observation states, hardware profile `eco` applied (advisoryOnly), mobile 390×844 no overflow; pageErrors 0; only baseline updates 503 (3).
- **mission-ui** (`SHALL_V7_MISSION_UI_E2E`): 1/1 pass; ok=true; 15 check groups; 7 screenshots; 3 dialogs. Night-shift window/preview/start requires checkbox (refused without → started), tick, stop, approval decide over real routes; mobile no overflow; pageErrors 0; only baseline updates 503 (2).
- **approvals-ui** (`SHALL_V7_APPROVALS_UI_E2E`): 1/1 pass; ok=true; 9 check groups; 4 screenshots; 3 dialogs (confirm, prompt, confirm). Approve once and Request changes over real HTTP with API truth; mobile overflow 0 / Approve button 38px; pageErrors 0; only baseline updates 503 (1).
- **context-backup-ui** (`SHALL_V7_CONTEXT_BACKUP_UI_E2E`): 1/1 pass; ok=true; 14 check groups; 7 screenshots; 15 confirm dialogs (incl. 2 for apply-to-live commit). Context approve/pin/review/exclude/revoke/delete; query policy; backup create; stage restore, restore-dir commit, live commit, discard, retention apply; mobile no overflow; pageErrors 0; only baseline updates 503 (2).
- **schedules-ui** (`SHALL_V7_SCHEDULES_UI_E2E`): 1/1 pass; ok=true; 18 check groups; 6 screenshots; 4 confirms. Preview/create/update/pause/resume/skip/history/soft-delete/includeDeleted over real schedules routes (no executor dispatched by the UI); mobile no overflow; pageErrors 0; only baseline updates 503 (2).
- **remote-ui** (`SHALL_V7_REMOTE_UI_E2E`): 1/1 pass; ok=true; 13 check groups; 9 screenshots; 1 confirm. Pairing challenge → claim → confirm → device/credential revoke, commands list (buttons in rows 0, no ack controls), travel audit; ephemeral codes redacted; mobile no overflow; pageErrors 0; only baseline updates 503 (2).
- **routing-ui** (`SHALL_V7_ROUTING_UI_E2E`): 1/1 pass; ok=true; 23 check groups; 5 screenshots; 4 confirms. Decision auto/strict/quota-wait read-only; inventory stale 409 retry; plan dependency cycle 400; handoff redaction; ownership transfer/revoke; review resolve; mobile no overflow; pageErrors 0; only baseline updates 503 (2).
- **perf-targets** (`SHALL_V7_PERF_TARGETS_E2`): 1/1 pass; ok=true; warm interaction feedback p50 33.9 / **p95 36.2 ms** (n=20, target p95 ≤200); cold composer p50 103.428 / **p95 113.457 ms** (n=12, ≤5000); persisted stop barrier p50 1.1 / **p95 2.555 ms** (n=12, ≤1000); `allTargetsMet:true`; cleanup browserClosed/serverClosed/runtimeDbClosed/tempRootRemoved true. One point-in-time run under shared host load (afterRun load 9.09).
- **stress** (`SHALL_V7_STRESS_E2`, `--expose-gc`): 1/1 pass; ok=true; `synthetic_scale_fixture_only`; `durationMs` 5446; `forcedGcAvailable:true`; cleanup tempRootRemoved/schedulerStopped/dbClosed true.
- **overnight** (`SHALL_V7_OVERNIGHT_E2`): 1/1 pass; ok=true; **10/10 rows verified**, `candidate_with_limitations` (6 runtime-wired / 4 not runtime-wired per its classification); row 4 `runtime_e2e_with_real_local_model` through the default real `runPromptRun`: 88-char summary sha256 `1f8400fb12d1b56a5d80bd295ec7a832c3ae8571209e24598ab3fc5766196e27`; `paidProviderCalls 0`, `nonLoopbackFetchCalls 0`; deliberately failing assertion handled; local model loaded then warm-unloaded, `/api/ps []`, tags unchanged.
- **windows-package** (`SHALL_WINDOWS_PACKAGE_E2E`): 11/11 pass in 8.7s — 10 static/launcher-host tests + the opt-in **full Windows ZIP build** (7,581ms) with the cached Node win-x64 zip, PE32+ x64 verification, manifest/zip checksum checks. Nothing was executed on Windows (real Windows execution UNVERIFIED).

Also unchanged-shape gates worth noting: a11y — 28/28 combinations, 536 Tab stops, 1,164 contrast text nodes / 0 failures, 56 modal dialogs, 19 shots (89.0s). channel-isolation — 3/3 pass, verdict `pass`, live provenance `swarm/v7-optin-sweep` / `4ff938a…` / `trackedDirty:false`, temp ports 59977/59978, `tempBaseKept:false`. cold-gui — 2/2 pass in 34.2s (Stable app + DMG cold launch via LaunchServices, `/v3` served, Apple-event quit). resource-claims — sampled 16:35:45.832Z load 7.28 / warning / nominal, flag-off maxActive 4, flag-on effectiveCap 1 (configured 4, profileCap 1, cpuShareCap 6), tightening cap 1→1, shutdown abortsAfterStop 1, `processKillCallsObserved 0`. Fresh restart-recovery evidence records migration head **`0067_v66_schedules`** (67 migrations, 178 tables) vs 0066 at r93.

## 5. Baseline default full suite (`npm test`, no opt-in env)

| Metric | Value |
| --- | --- |
| Exit code | **0** |
| Duration | **84.2s** wall (16:41:01.744Z → 16:42:25.949Z); summed workspace `duration_ms` 83,004.87 |
| Workspaces run | 26 |
| Tests | **2402** |
| Pass | **2360** |
| Fail | **0** |
| Skipped | **42** |
| Cancelled / todo | 0 / 0 |

vs r93 baseline (1975 / 1946 / 0 / 29): **+427 tests, +414 pass, +0 fail, +13 skipped**. Delta by workspace: `@shall/local-runtime` 1022→1201 (+166 pass, +13 skipped), `@shall/shall-backup` 41→65, `@shall/shall-benchmarks` 11→12, `@shall/shall-execute` 89→106, `@shall/shall-product` 435→615, `@shall/shall-remote` 5→31; other 20 workspaces unchanged. Skipped 42 = **40 opt-in env-gated E2E tests** (all 40 ran and passed in the sweep) + vendor/cezar uninitialized submodule + optional Playwright probe (2 path env vars unset). Per-workspace counts are in report `defaultFullSuite.perWorkspace`.

> **Note:** the always-on `v64-app-bundle-updater.test.js` writes evidence by default on macOS; the baseline was run with the path-only override `SHALL_V64_APP_BUNDLE_UPDATER_EVIDENCE=/tmp/w242-optin/evidence/v64-app-bundle-updater-2026-12-22.json` (not a gate). `reports/` stayed untouched; `git status --porcelain` empty after the suite.

## 6. Host and model-gate safety

- Gate-status observations: `/api/ps` was `[]` at preflight, after every one of the 41 runs, and after sweep/suite; `/api/tags` was the same 4 installed models at every check (`qwen2.5:0.5b`, `qwen2.5-coder:7b`, `gpt-oss:20b`, `qwen3-coder:30b`); `qwen2.5:0.5b` installed=true throughout. Owner port 3995 listener PID 19306 unchanged at all snapshots and after all 41 runs.
- Host snapshots: preflight 16:31:52.703Z load 10.49 / memory warning (code 2) / thermal nominal; after sweep 16:40:52.239Z load 8.5 / warning / nominal; after default suite 16:42:31.471Z load 11.58 / warning / nominal; 0 `node --test` processes and 0 ambient `SHALL_*` at snapshots.
- **model-release-live** — preflight 16:40:24.755Z: `qwen2.5:0.5b` installed, not running, `/api/ps []`, host load 9.08 / warning (code 2) / thermal nominal (not critical → proceeded); loaded via the real app path then idle-advanced via injected `scheduler.now` (660s) to trigger real release; `postUnload.psModelNames []`, `targetStillInstalled true`; cleanup `unloadOk:true`, `targetStillListedAfterCleanup:false`, `tempDirRemoved:true`, `envRestored:true`, `dbClosed:true`.
- **real-model-queue** — preflight 16:40:40.580Z: installed, not resident, `/api/ps []`, load 8.75 / warning (code 2) / thermal nominal; real `DurablePromptScheduler` + default `runPromptRun`: `completed`, `attempts 1`, `claimedOnce true`, output `"Pong!"` (5 chars, sha256 `3289e67a…`, 633ms), goal progress 100% after explicit evidence+verify; cleanup `unloadOk:true`, `psModelNamesAfter:[]`, `installedSetUnchanged:true`, `tempDirRemoved:true`, `dbClosed:true`, `idpClosed:true`, `schedulerStopped:true`.
- **overnight** — row-4 preflight 16:40:43.809Z: installed, not resident, `/api/ps []`, load 8.75 / warning (code 2) / thermal nominal; `targetInstalled true`, `targetRunning false`, `blockedReason null`; after run `/api/ps ["qwen2.5:0.5b"]` then cleanup warm-unloaded only `qwen2.5:0.5b`: `unloadOk:true`, `psModelNamesAfter:[]`, `targetListedAfterUnload:false`, `tagsAfterNames` same 4, `installedSetUnchanged:true`.
- No pull/download/delete, no other model touched. All three gates ran once, sequentially, after all non-model gates.

## 7. Defects and non-defect observations

**No new product defect observed at `4ff938a`.** No failing assertion, error, skip, timeout or flake in the 41-run sweep; baseline `npm test` exited 0 with 0 failures. No test was weakened and no code/test edit was made. (`defectsFound` entries inside some evidence JSONs are historical findings from authoring workers, not new at this base.)

- **Gate inventory grew 27 → 40** (42 matches / 41 unique vars; 1 non-gate keep flag). All 13 new gates and all 27 previously covered gates ran and passed. No gate skipped for safety.
- **Scope:** only the two scoped files added. Parallel w240 packaging evidence and w241 Windows static workstreams untouched. w240 test processes were observed on the host during this sweep (recorded contention via per-run load 6.14–13.95).
- **Default suite growth** is concentrated in `@shall/local-runtime` (+179 tests incl. +13 new opt-in skips) and `@shall/shall-product` (+180), with smaller additions in 4 other workspaces; 0 failures. Skipped 42 = 40 gates + vendor + optional probe.
- **New live UI gates** all reported `pageErrors 0`, `requestFailures 0`, and only the pre-existing `/api/v1/updates/status` 503 baseline (and intentional 4xx where authored: models 3, routing expected 409/400 in check fields). They cover Settings UX/search/theme/plugin consent, Models marketplace auto-detect/toggle/install seam, V7 Controls budget/hardware profile, Mission Control/Night Shift start/stop/decide, Approvals approve/request-changes, Data & Memory context/backup/restore/retention, Schedules CRUD/history, Remote pairing/revoke, Routing decisions/conflicts/ownership/review — all at desktop 1440×900 + mobile 390×844 where authored.
- **Perf-targets** MET all 3 initial targets in one synthetic loopback fixture (p95 36.2 / 113.457 / 2.555 ms). This is not a 14-day qualification and does not cover remote/network cancellation latency or CPU/battery/streaming; E3 remains Pending overall. The run shared the host with parallel workers (load 9.09 after run).
- **Stress** is `synthetic_scale_fixture_only` (no UI/network); **overnight** is `candidate_with_limitations` with 10/10 verified at each row's own evidence level, 4 rows not runtime-wired, 0 paid provider calls, 0 non-loopback fetches. Neither claims production readiness.
- **Windows package gate** ran the opt-in full build after static tests; 11/11 pass in 8.7s with cached Node win-x64 zip. Still **nothing executed on Windows** (PowerShell launchers/node.exe unverified on Windows).
- **Evidence comparison vs r93:** 27 shared evidence JSONs (26 shared opt-in-run evidence files + `v64-app-bundle-updater` from the default suite) → **3,124 boolean leaves, 0 flips**; only-r93: none; only-now: 12 new gate evidence JSONs (cold-gui/windows-package have no evidence JSON; probe is log-only). Check-group and screenshot counts unchanged for shared files.
- **Fresh migration head:** `0067_v66_schedules` (67 migrations, 178 tables) in restart-recovery evidence; r93 reported `0066_v64_template_ownership`.
- **Writes:** 0 report writes during the 41 runs; 0 restores needed; full `git status --porcelain` empty after sweep and after default suite, before adding only the 2 scoped files.

## 8. Limits

- Single sequential pass at `4ff938a` (41 recorded runs: 40 gates + optional probe); no repeat runs. Order-1 smoke run is included once as order 1; no interrupted invocation or rerun.
- Most evidence JSONs embed static `branch`/`baseCommit` constants from the authoring worker, not live provenance. Only `v64-channel-isolation` (`source.branch` / `source.commit` / `trackedDirty`) and `v7-perf-targets` (`git.branch` / `git.head` / `git.dirty`) record live provenance at `4ff938a`; all evidence JSONs were freshly written during this sweep.
- Host memory pressure was warning (code 2) throughout, thermal nominal; model gates were allowed because their guard refuses only critical memory/thermal and `qwen2.5:0.5b` was installed and not resident. Host was shared with parallel workers (load 6.14–13.95); perf-targets is a single point-in-time run under that load.
- No real Google accounts, external SaaS, owner data or owner ports used: gated loopback test IdP/OAuth provider + temp SQLite + dynamic ports only. Installed owner app (port 3995 PID 19306) untouched; cold-gui/channel-isolation staged their own apps and quit them.
- Model gates: only pre-installed tiny `qwen2.5:0.5b`, loopback Ollama only; preflight + cleanup asserted; `model-release-live` compresses idle time via injected `scheduler.now`; `real-model-queue` is one conversational ask (no tools/work item, `"Pong!"` 5 chars); `overnight` is synthetic (candidate_with_limitations; model output non-deterministic). Not a soak/multi-model/restart qualification or 14-day E3 claim.
- a11y matrix is automated headless Chromium only (no VoiceOver/screen reader, physical device, WKWebView or WCAG-conformance claim). V7 UI gates are headless Chromium with deterministic seams, loopback IdP and temp runtimes — no physical device, pixel-diff baseline or long soak.
- `perf-targets`: only the 3 measured latency targets for one synthetic fixture; no remote/network cancellation latency, CPU/battery/streaming run, or 14-day qualification. `stress`: synthetic, in-process, single run with `--expose-gc`; memory checkpoints are not allocator-level leak proofs; no 14-day soak.
- `windows-package`: Windows ZIP build + static/launcher-host/PE checks only; real Windows execution UNVERIFIED. cold-gui/channel-isolation launch real AppKit apps via LaunchServices on this Mac only.
- Temp artifacts/logs/evidence/screenshots live under `/tmp/w242-optin` only (not committed): 41 sweep logs + default-suite log, 39 evidence JSON (38 gate + 1 updater), 228 screenshots. This report JSON and handoff are the only committed artifacts. `node_modules/` exists in the worktree (gitignored, from `npm ci`).
- Timeline IDs from the assignment: tree `tree-5b69afa374319480`, task `O06/e3-release-gates` (no timeline tool at this delegation depth; recorded in report only).
- Scope: only `reports/evidence/v7-optin-sweep-2026-12-22.json` + `docs/implementation/workstreams/v7-optin-sweep.md` were added. No code/tests changed, no merge/push/main edit, no edits to w240/w241 workstreams.

## 9. Evidence comparison vs r93 (summary)

- Files compared: **27** (26 shared opt-in-run evidence JSONs + `v64-app-bundle-updater` from the default suite); boolean leaves: **3,124**; flips: **0**; only-r93: `[]`; only-now: 12 new gate evidence JSONs. Per-file `screenshots` / `checks` counts identical for shared files.
