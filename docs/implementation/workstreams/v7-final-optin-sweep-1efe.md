# V7 final opt-in acceptance E2E sweep at 1efe84b (w261)

**Status:** ALL GREEN AFTER 1 RERUN — 42/42 current opt-in single-var gates plus the optional Playwright adapter probe have a passing run at `1efe84b`. First single pass: **42/43 runs exit 0, 89/90 Node tests pass, 1 failed** — `SHALL_V65_SETTINGS_UX_E2E` failed its first attempt on `AssertionError: account is current by default (null !== 'true')` after 2.7s; **3 sequential reruns of only that gate passed** (1/1, evidence ok=true, 7 screenshots each). Default full `npm test` exit 0: **2472 tests / 2428 pass / 0 fail / 44 skipped**, 26 workspaces. Gate inventory 44 `=== '1'` matches / 43 unique vars = **42 gates + 1 keep flag** (unchanged from 0946eb3). No code/test edits. Evidence/screenshots written only under fresh `/tmp/w261-optin`; `/tmp/w253-optin` left intact (281-file SHA-256 manifest unchanged). Comparison vs w253: 41 shared evidence JSONs, 3619 → 3619 boolean leaves, **7 flips — all host `power.onAc` true→false (the machine was on battery); 0 gate-result flips**, 0 added / 0 removed.

**Worker:** w261-final-sweep · **Branch:** `swarm/v7-final-sweep-1efe` · **Base:** `1efe84b2b664ca84c95c9283946b754bc89307f0` (`docs(v7): record Hardware Intelligence idle unload wiring`)
**Worktree:** `.worktrees/worker-261-final-sweep` · **Timeline:** tree `tree-5b69afa374319480` · no task ID in the assignment message (recorded as missing; no timeline tool at this delegation depth)
**As of:** 2026-12-22T18:58:44.644Z
**Machine-readable report:** `reports/evidence/v7-final-optin-sweep-1efe-2026-12-22.json` (per-run command, env, exit, duration, tests, evidence digest and key result)

> **Headline:** all 42 current opt-in gates have a passing run at `1efe84b`; the initial single pass was not clean (one timing-sensitive `settings-ux` aria-current assertion failed after 2.7s) and passed 3/3 sequential reruns with the same env and no code/test change. The default suite is green at **2472/2428/0/44**. The 3 model gates touched only the pre-installed `qwen2.5:0.5b` on loopback Ollama, with `/api/ps` empty before/after every run and the same 4-model tag set. Windows package full build passed. Host was on battery (all 7 boolean evidence flips vs w253 are `power.onAc true→false`).

## 1. Scope files

Only these two NEW files are added (no code/test edits, no other docs, no edits to the previous sweep report/handoff):

| File | Change |
| --- | --- |
| `reports/evidence/v7-final-optin-sweep-1efe-2026-12-22.json` | New machine-readable report: environment, method, gate inventory + source flags, host snapshots, per-run order/command/env/exit/duration/Node counts/evidence digest/key result, reruns/flake, totals, default full suite, key-gate summaries, evidence comparison vs the intact w253 0946eb3 evidence, limits. |
| `docs/implementation/workstreams/v7-final-optin-sweep-1efe.md` | This new handoff. |

`npm ci --no-audit --no-fund` created `node_modules/` in this worktree (gitignored; added 65 packages in 883ms). No manifest, lockfile or other file changed. `git status --porcelain` was empty before the sweep, after every run, after the default suite and before adding these two scoped files. No merge, no push, no `main` edit.

## 2. Gate inventory and source flags

```bash
grep -rhoE "process\.env\.[A-Z0-9_]+ *=== *'1'" apps/local-runtime/test packages/*/test | sort | uniq -c
```

- **44 matches = 43 unique `SHALL_*` vars = 42 single-var opt-in gates + 1 non-gate keep-temp option** `SHALL_V64_CHANNEL_ISOLATION_KEEP` (left unset).
- Double-quote `=== "1"` gates: 0 matches. Numeric `=== 1`: 0 matches. **Unchanged from 0946eb3: 0 added, 0 removed; all 42 gates re-run.** No gate skipped.
- **Source-level flags (NOT test gates):** `apps/local-runtime/src/app.js:689` — `autoRunNightShift = process.env.SHALL_NIGHT_SHIFT_EXECUTOR === '1'` (default OFF); `apps/local-runtime/src/app.js:714` — `v7HardwareUnload = process.env.SHALL_V7_HARDWARE_UNLOAD === '1'` (default OFF; `SHALL_V7_HARDWARE_UNLOAD_TIMEOUT_MS` default 5000 at :715 and `SHALL_V7_HARDWARE_UNLOAD_COOLDOWN_MS` default 30000 at :716 are numeric options). None was set during the sweep or default suite. `SHALL_V7_HARDWARE_UNLOAD=1` appears only as a test name and inside a test body via `withEnv()` in `v7-hardware-unload.test.js`, not as a `process.env... === '1'` gate.
- Plus the optional two-var Playwright adapter probe (`SHALL_V65_PLAYWRIGHT_CORE_PATH` + `SHALL_V65_PLAYWRIGHT_EXECUTABLE_PATH`, path vars) run filtered with `--test-name-pattern=playwright live probe` in `packages/shall-plugins/test/v65-local-adapters.test.js`.
- Every gate var, evidence env and screenshot env in the 43-run plan was checked against its test source at `1efe84b` before the sweep (0 missing; 0 extra gate vars vs the grep). The plan was derived from the committed 0946eb3 43-run plan with only path rewriting to `/tmp/w261-optin`.

## 3. Sweep method and the one retry

- **Sequential**, one test file per `node --test --test-reporter=spec <file>` invocation, all 43 runs in the committed 0946eb3 order (42 gates + optional probe). No repeats inside the first pass; no interrupted invocation; no env/command correction.
- All inherited `SHALL_*` env vars were stripped for every run; only that run's gate var + its evidence/screenshot path overrides (all under `/tmp/w261-optin`) were added. `SHALL_V7_STRESS_E2` ran with `--expose-gc`; all other gates used plain `node --test`.
- After each run: `git status --porcelain`, `git status --porcelain -- reports` (0 dirty entries, 0 restore actions), `/api/ps`, `/api/tags`, owner port 3995 listener PID and load average recorded (`optInRuns[].preRun` / `.afterRun`).
- **Retry after the first pass:** run 14 `settings-ux` (`SHALL_V65_SETTINGS_UX_E2E`) failed the first attempt on `AssertionError: account is current by default (null !== 'true')` at `apps/local-runtime/test/v65-settings-live-e2e.test.js:287` after 2.7s (evidence `ok=false`, only `signIn` recorded, 0 screenshots). It was then rerun **3 times sequentially, alone** in this worktree with the same env except fresh evidence/screenshot paths under `/tmp/w261-optin/rerun-1`, `rerun-2`, `rerun-3`: **3/3 passed** (1/1 test, evidence ok=true, 7 screenshots each, 4.4s / 3.8s / 3.6s). No other gate was rerun; no test/code change. The lead also independently reran the gate standalone in main with fresh temp outputs: pass 1/1 (4.3s, no code change). Root cause not determined from the failing snapshot; classified as a timing-sensitive initial-active (aria-current=account) / scroll-spy race under host load, consistent with the same gate passing unchanged.
- **Default full suite:** `npm test` once after the sweep with all `SHALL_*` stripped and only the path-only updater override `SHALL_V64_APP_BUNDLE_UPDATER_EVIDENCE=/tmp/w261-optin/evidence/v64-app-bundle-updater-2026-12-22.json`.
- Representative commands (exact strings and env for all 43 first-pass runs are in the report JSON):

```bash
SHALL_V7_MOBILE_COMMANDS_E2E=1 \
SHALL_V7_MOBILE_COMMANDS_E2E_EVIDENCE=/tmp/w261-optin/evidence/mobile-commands-live.json \
SHALL_V7_MOBILE_COMMANDS_E2E_SCREENSHOT_DIR=/tmp/w261-optin/screenshots/mobile-commands \
node --test --test-reporter=spec apps/local-runtime/test/v7-mobile-commands-live-e2e.test.js

SHALL_V7_STRESS_E2=1 \
SHALL_V7_STRESS_E2_EVIDENCE=/tmp/w261-optin/evidence/stress.json \
node --expose-gc --test --test-reporter=spec apps/local-runtime/test/v7-stress-exercise.test.js

SHALL_V65_PLAYWRIGHT_CORE_PATH="$PWD/node_modules/playwright-core" \
SHALL_V65_PLAYWRIGHT_EXECUTABLE_PATH="$HOME/Library/Caches/ms-playwright/chromium-1260/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing" \
node --test --test-reporter=spec '--test-name-pattern=playwright live probe' packages/shall-plugins/test/v65-local-adapters.test.js

# baseline (all opt-in SHALL_* stripped; path-only override for the always-on updater evidence writer)
SHALL_V64_APP_BUNDLE_UPDATER_EVIDENCE=/tmp/w261-optin/evidence/v64-app-bundle-updater-2026-12-22.json \
npm test

# settings-ux retry 1 of 3 (rerun-2/3 identical except paths; all passed)
SHALL_V65_SETTINGS_UX_E2E=1 \
SHALL_V65_SETTINGS_UX_E2E_EVIDENCE=/tmp/w261-optin/rerun-1/evidence/settings-ux.json \
SHALL_V65_SETTINGS_UX_E2E_SCREENSHOT_DIR=/tmp/w261-optin/rerun-1/screenshots/settings-ux \
node --test --test-reporter=spec apps/local-runtime/test/v65-settings-live-e2e.test.js
```

- Host: `darwin arm64`, macOS 27.0.1 (26A434); node v24.15.0; npm 11.12.1; playwright-core 1.66.1; Chromium 161.0.8219.4.
- Preflight: load 8.6, memory pressure normal (code 1), thermal nominal; `/api/ps []`; `/api/tags` 4 with `qwen2.5:0.5b` installed; owner port 3995 listener PID 64366; 0 ambient `SHALL_*`; 0 other `node --test` processes. Host on battery at every snapshot (`power.onAc=false`, source battery, present true); `pmset -g batt` checked ~22:55 GST showed 76% discharging. The host was shared with the parallel w260 build and other host activity; per-run afterRun load 5.87–10.44, recorded in the report.

## 4. First-pass opt-in run results (one sequential pass; 43 runs at 1efe84b)

| # | Gate | Test file | Result | Wall | Tests → P/F/S | Evidence |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `SHALL_V64_AUTH_UI_E2E` | `v64-auth-ui-reload.test.js` | ✅ pass | 3.8s | 11 → 11/0/0 | ok=true, 10 groups, 4 shots |
| 2 | `SHALL_V64_EMERGENCY_E2E` | `v64-emergency-e2e.test.js` | ✅ pass | 4.8s | 1 → 1/0/0 | ok=true, 17 groups, 6 shots |
| 3 | `SHALL_V64_REPAIR_E2E` | `v64-repair-live-e2e.test.js` | ✅ pass | 3.5s | 1 → 1/0/0 | ok=true, 12 groups, 7 shots |
| 4 | `SHALL_V64_SHARES_E2E` | `v64-shares-live-e2e.test.js` | ✅ pass | 3.3s | 1 → 1/0/0 | ok=true, 17 groups, 5 shots |
| 5 | `SHALL_V64_MYSHARES_E2E` | `v64-myshares-live-e2e.test.js` | ✅ pass | 5.9s | 1 → 1/0/0 | ok=true, 14 groups, 6 shots |
| 6 | `SHALL_V64_MIGRATION_E2E` | `v64-owner-migration-live-e2e.test.js` | ✅ pass | 5.6s | 1 → 1/0/0 | ok=true, 11 groups, 9 shots |
| 7 | `SHALL_V64_UPDATES_E2E` | `v64-updates-apply-e2e.test.js` | ✅ pass | 6s | 3 → 3/0/0 | ok=true, 10 groups, 9 shots |
| 8 | `SHALL_V65_CONNECTIONS_E2E` | `v65-connections-live-e2e.test.js` | ✅ pass | 4.6s | 1 → 1/0/0 | ok=true, 16 groups, 7 shots |
| 9 | `SHALL_V65_LIVE_UI_E2E` | `v65-live-ui-e2e.test.js` | ✅ pass | 14s | 1 → 1/0/0 | ok=true, 13 groups, 10 shots |
| 10 | `SHALL_V65_ICON_E2E` | `v65-icon-live-e2e.test.js` | ✅ pass | 20.7s | 1 → 1/0/0 | ok=true, 13 groups, 12 shots |
| 11 | `SHALL_V65_QUEUE_E2E` | `v65-queue-browser-e2e.test.js` | ✅ pass | 12.2s | 1 → 1/0/0 | ok=true, 11 groups, 13 shots |
| 12 | `SHALL_V65_GOALS_LIFECYCLE_E2E` | `v65-goals-lifecycle-e2e.test.js` | ✅ pass | 2.8s | 1 → 1/0/0 | ok=true, 9 groups, 3 shots |
| 13 | `SHALL_V65_A11Y_E2E` | `v65-a11y-matrix.test.js` | ✅ pass | 90.2s | 1 → 1/0/0 | ok=true, 19 shots |
| 14 | `SHALL_V65_SETTINGS_UX_E2E` | `v65-settings-live-e2e.test.js` | ❌ fail → ✅ 3/3 reruns | 2.7s | 1 → 0/1/0 | ok=false, 1 groups |
| 15 | `SHALL_V65_MODELS_MARKETPLACE_E2E` | `v65-models-live-e2e.test.js` | ✅ pass | 7.7s | 1 → 1/0/0 | ok=true, 14 groups, 5 shots |
| 16 | `SHALL_V64_SWITCH_E2E` | `v64-switch-live-e2e.test.js` | ✅ pass | 13s | 2 → 2/0/0 | ok=true, 13 groups, 5 shots |
| 17 | `SHALL_V64_RESOURCE_CLAIMS_E2E` | `v64-resource-claims-e2e.test.js` | ✅ pass | 3.9s | 1 → 1/0/0 | ok=true |
| 18 | `SHALL_V64_CAPTURE_E2E` | `v64-capture-live-e2e.test.js` | ✅ pass | 8.6s | 1 → 1/0/0 | ok=true, 23 groups, 11 shots |
| 19 | `SHALL_V64_OUTBOX_E2E` | `v64-outbox-live-e2e.test.js` | ✅ pass | 41.7s | 1 → 1/0/0 | ok=true, 9 groups, 8 shots |
| 20 | `SHALL_V64_APP_BUNDLE_E2E` | `v64-app-bundle-update-e2e.test.js` | ✅ pass | 2.8s | 1 → 1/0/0 | ok=true |
| 21 | `SHALL_V64_SIMNAME_E2E` | `v64-simname-isolation.test.js` | ✅ pass | 5.9s | 10 → 10/0/0 | no ok field, 11 groups, 6 shots |
| 22 | `SHALL_V64_CHANNEL_ISOLATION` | `v64-channel-isolation.test.js` | ✅ pass | 57.2s | 3 → 3/0/0 | no ok field |
| 23 | `SHALL_V64_COLD_GUI` | `v64-stable-package-cold.test.js` | ✅ pass | 27.3s | 2 → 2/0/0 | log only |
| 24 | `SHALL_WINDOWS_PACKAGE_E2E` | `v64-windows-package.test.js` | ✅ pass | 9.3s | 11 → 11/0/0 | log only |
| 25 | `SHALL_V64_PROVIDER_UI_E2E` | `v64-provider-ui-live-e2e.test.js` | ✅ pass | 6.3s | 1 → 1/0/0 | ok=true, 9 groups, 9 shots |
| 26 | `SHALL_V64_BUNDLE_UI_E2E` | `v64-bundle-ui.test.js` | ✅ pass | 2.8s | 12 → 12/0/0 | ok=true, 3 groups, 2 shots |
| 27 | `SHALL_V64_RESTART_RECOVERY_E2E` | `v64-restart-recovery.test.js` | ✅ pass | 12.3s | 2 → 2/0/0 | no ok field, 15 groups |
| 28 | `SHALL_V65_DRAFT_LIVE_E2E` | `v65-draft-live-e2e.test.js` | ✅ pass | 19.2s | 1 → 1/0/0 | ok=true, 20 groups, 23 shots |
| 29 | `SHALL_V7_CONTROLS_UI_E2E` | `v7-controls-live-e2e.test.js` | ✅ pass | 6.7s | 1 → 1/0/0 | ok=true, 9 groups, 4 shots |
| 30 | `SHALL_V7_MISSION_UI_E2E` | `v7-mission-ui-live-e2e.test.js` | ✅ pass | 6.7s | 1 → 1/0/0 | ok=true, 15 groups, 7 shots |
| 31 | `SHALL_V7_APPROVALS_UI_E2E` | `v7-approvals-ui-live-e2e.test.js` | ✅ pass | 3.3s | 1 → 1/0/0 | ok=true, 9 groups, 4 shots |
| 32 | `SHALL_V7_CONTEXT_BACKUP_UI_E2E` | `v7-context-backup-ui-live-e2e.test.js` | ✅ pass | 12s | 1 → 1/0/0 | ok=true, 14 groups, 7 shots |
| 33 | `SHALL_V7_SCHEDULES_UI_E2E` | `v7-schedules-ui-live-e2e.test.js` | ✅ pass | 6.8s | 1 → 1/0/0 | ok=true, 18 groups, 6 shots |
| 34 | `SHALL_V7_REMOTE_UI_E2E` | `v7-remote-ui-live-e2e.test.js` | ✅ pass | 7.3s | 1 → 1/0/0 | ok=true, 13 groups, 9 shots |
| 35 | `SHALL_V7_ROUTING_UI_E2E` | `v7-routing-ui-live-e2e.test.js` | ✅ pass | 12.1s | 1 → 1/0/0 | ok=true, 23 groups, 5 shots |
| 36 | `SHALL_V7_MOBILE_E2E` | `v7-mobile-transport-live-e2e.test.js` | ✅ pass | 14.6s | 1 → 1/0/0 | ok=true, 15 groups, 8 shots |
| 37 | `SHALL_V7_MOBILE_COMMANDS_E2E` | `v7-mobile-commands-live-e2e.test.js` | ✅ pass | 2.8s | 1 → 1/0/0 | ok=true, 5 groups, 4 shots |
| 38 | `SHALL_V7_PERF_TARGETS_E2` | `v7-perf-targets.test.js` | ✅ pass | 6.7s | 1 → 1/0/0 | ok=true |
| 39 | `SHALL_V7_STRESS_E2` | `v7-stress-exercise.test.js` | ✅ pass | 6s | 1 → 1/0/0 | ok=true |
| 40 | `SHALL_V64_MODEL_RELEASE_E2E` | `v64-model-release-live-e2e.test.js` | ✅ pass | 15.8s | 1 → 1/0/0 | ok=true |
| 41 | `SHALL_V65_REAL_MODEL_QUEUE_E2E` | `v65-real-model-queue-e2e.test.js` | ✅ pass | 1.9s | 1 → 1/0/0 | ok=true |
| 42 | `SHALL_V7_OVERNIGHT_E2` | `v7-overnight-exercise.test.js` | ✅ pass | 3.7s | 1 → 1/0/0 | ok=true |
| 43 | `SHALL_V65_PLAYWRIGHT_CORE_PATH+SHALL_V65_PLAYWRIGHT_EXECUTABLE_PATH` | `v65-local-adapters.test.js` | ✅ pass | 1.6s | 1 → 1/0/0 | log only (probe) |

**First-pass totals:** 43 recorded runs (42 gates + optional probe), **42 exit 0 / 1 exit 1**, **89 pass / 1 fail / 0 skipped / 0 cancelled**, summed runner wall **505.9s** (runner window 512.6s, 2026-12-22T18:45:12.394Z → 2026-12-22T18:53:44.987Z), 233 screenshots written, 41 evidence JSON files (40 gate evidence + app-bundle-updater from the default suite), 0 report entries changed, 0 restores.

**After the passed settings-ux retry:** all **90/90 unique gate tests pass**, 42/42 gates + probe have a passing run; canonical successful screenshot set **240** (233 first pass + 7 from rerun-1); artifacts across all 3 rerun dirs total **254**; summed wall including reruns **517.6s**.

### Retry record

| Attempt | Started | Exit | Tests → P/F | Wall | Evidence | Shots | Log |
| --- | --- | --- | --- | --- | --- | --- | --- |
| first pass #14 | 2026-12-22T18:48:11.696Z | 1 | 1 → 0/1 | 2.7s | ok=false, only signIn | 0 | `/tmp/w261-optin/logs/14-settings-ux.log` |
| rerun 1 | 2026-12-22T18:55:16.367Z | 0 | 1 → 1/0 | 4.4s | ok=true | 7 | `/tmp/w261-optin/rerun-1/14-settings-ux-rerun.log` |
| rerun 2 | 2026-12-22T18:55:26.838Z | 0 | 1 → 1/0 | 3.8s | ok=true | 7 | `/tmp/w261-optin/rerun-2/14-settings-ux-rerun.log` |
| rerun 3 | 2026-12-22T18:55:30.674Z | 0 | 1 → 1/0 | 3.6s | ok=true | 7 | `/tmp/w261-optin/rerun-3/14-settings-ux-rerun.log` |

Rerun env is identical to the first-pass env except `SHALL_V65_SETTINGS_UX_E2E_EVIDENCE` and `SHALL_V65_SETTINGS_UX_E2E_SCREENSHOT_DIR` point under `/tmp/w261-optin/rerun-N`. The full rerun records are in the report JSON `reruns[]` / `flakes[]`.

### Key result highlights (full per-run `keyResult` is in the report JSON)

- **mobile-commands-live**: 1/1 test pass; evidence ok=true; 5 check groups; 4 screenshots; owner Settings → Remote Control Command inbox with 2 pending submit_prompt commands (inbox rows 2, execDisabled false); Execute once → confirm dialog → one real prompt row (promptRows 1, promptId pr_e5383b77), host receipt to phone (mobileExecuted true, mobileReceiptPromptId pr_e5383b77); Reject with reason → rejected with no prompt (mobileStatus rejected, mobileExecuted false, promptTotal 1); 390px mobile documentOverflow 0, viewOverflow 0, inboxEmptyVisible true; dialogs 2; pageErrors 0, requestFailures 0, serverErrors 1 (baseline updates/status 503 only), consoleErrors 1.
- **mobile-transport-live**: 1/1 test pass; evidence ok=true; 15 check groups; 8 screenshots; 390×844 phone context with no owner cookie vs loopback-IdP owner; phonePageErrors 0, ownerErrors 0, phoneConsoleErrors 1, phoneErrorResponses 1; only expected post-revoke 403 and expected offline fetch failures (2 expected entries); no raw credential/claim token in evidence.
- **windows-package**: 11/11 tests pass; opt-in full Windows ZIP build passed (8043.174917ms) plus 10 static/launcher-host tests; cached Node win-x64 zip checksum + PE32+ x64 checked; full-build verification includes the white-tiled 53B PNG-in-ICO at 16/24/32/48/64/128/256 px and manifest icon source/sha256; no Windows execution (PowerShell/node.exe on Windows UNVERIFIED).
- **perf-targets**: 1/1 test pass; evidence ok=true; warm interaction feedback p50 34 / p95 36.6 ms (n=20, target p95 <= 200 ms); cold composer p50 123.794 / p95 145.177 ms (n=12, target p95 <= 5000 ms); persisted stop barrier p50 1.381 / p95 6.859 ms (n=12, target p95 <= 1000 ms); allTargetsMet true; cleanup browserClosed=true serverClosed=true runtimeDbClosed=true tempRootRemoved=true; live git head 1efe84b2b664ca84c95c9283946b754bc89307f0 branch swarm/v7-final-sweep-1efe dirty 0.
- **stress**: 1/1 test pass; evidence ok=true; classification synthetic_scale_fixture_only; durationMs 5633; forcedGcAvailable true (--expose-gc; checkpoint after_forced_gc_when_exposed); cleanup tempRootRemoved=true schedulerStopped=true dbClosed=true.
- **overnight**: 1/1 test pass; evidence ok=true; 10/10 rows verified (candidate_with_limitations), row 4 runtime_e2e_with_real_local_model 112-char summary sha256 4d550ae30d0231d1ce62f45e0858ac90f469ca5f4723e3073f0fbad4ee21333f (default real runPromptRun, qwen2.5:0.5b); paidProviderCalls 0, nonLoopbackFetchCalls 0; deliberate expected-fail assertion handled true; cleanup unloadOk true, /api/ps [], installedSetUnchanged true, targetStillInstalled true.
- **model-release-live**: 1/1 test pass; evidence status passed / ok=true; preflight 2026-12-22T18:53:21.756Z qwen2.5:0.5b installed+not resident, /api/ps [], load 6.84, memory warning (code 2), thermal fair; real load → idle → request → adapter unload; postUnload /api/ps [] and targetStillInstalled true; cleanup unloadOk=true, tempDirRemoved=true, envRestored=true, dbClosed=true.
- **real-model-queue**: 1/1 test pass; evidence status passed / ok=true; preflight 2026-12-22T18:53:37.796Z installed+not resident, /api/ps [], load 7.67, memory warning (code 2), thermal fair; real scheduler + default runPromptRun: completed, attempts 1, claimedOnce true, output "Pong!" (5 chars, sha256 3289e67adf7e25df3415cdbf8526352b57262c96938768527a22b92a783d2127), 650ms, model qwen2.5:0.5b; goal progress 100% after explicit evidence+verify; cleanup unloadOk=true, /api/ps [], installedSetUnchanged=true, tempDirRemoved=true, dbClosed=true, idpClosed=true, schedulerStopped=true.
- **a11y**: 1/1 test pass; evidence ok=true; 28/28 combinations (7 viewports × light/dark × en/ar); 536 Tab stops; 1164 contrast text nodes / 0 failures; 56 modal dialogs; 19 shots; allHorizontalOverflowFree=true.
- **channel-isolation**: 3/3 tests pass; verdict pass; live provenance branch swarm/v7-final-sweep-1efe / commit 1efe84b2b664ca84c95c9283946b754bc89307f0 / trackedDirty false; temp ports 49552/49553; tempBaseKept false; owner PID before/after [64366]/[64366] (unchanged true).
- **resource-claims**: 1/1 test pass; evidence ok=true; real host facts sampled 2026-12-22T18:48:37.186Z (load 8.94, memory warning code 2, thermal nominal); flag-off maxActive 4; beforeTighten effectiveConcurrency 1 (configured 4, profileCap 1, cpuShareCap 1, effectiveCap 1); tightening capBefore 1 → capAfter 1 (effectiveProfile performance → battery_saver, capWasLowered false); shutdown abortsAfterStop 1; processKillCallsObserved 0; modelUnloadObserved false.
- **cold-gui**: 2/2 tests pass; log only (no evidence JSON); Stable app + DMG cold-launched via LaunchServices in 27.1s, /v3 served, Apple-event quit stops bundled runtime.

Live UI gates (all passed on first pass except settings-ux as noted above; the settings-ux summary in the report uses the passing rerun evidence):

| Gate | ok | check groups | screenshots | dialogs | pageErrors | requestFailures | consoleErrors | serverErrors |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| settings-ux | true | 11 | 7 | — | 0 | 0 | 3 | 3 |
| models-marketplace | true | 14 | 5 | — | 0 | 0 | 4 | 4 |
| controls-ui | true | 9 | 4 | 1 | 0 | 0 | 3 | 3 |
| mission-ui | true | 15 | 7 | 3 | 0 | 0 | 2 | 2 |
| approvals-ui | true | 9 | 4 | 3 | 0 | 0 | 1 | 1 |
| context-backup-ui | true | 14 | 7 | 15 | 0 | 0 | 2 | 2 |
| schedules-ui | true | 18 | 6 | 4 | 0 | 0 | 2 | 2 |
| remote-ui | true | 13 | 9 | 1 | 0 | 0 | 2 | 2 |
| routing-ui | true | 23 | 5 | 4 | 0 | 0 | 4 | 4 |
| mobile-transport-live | true | 15 | 8 | 1 | — | — | — | — |
| mobile-commands-live | true | 5 | 4 | 2 | 0 | 0 | 1 | 1 |

## 5. Baseline default full suite (`npm test`, no opt-in env)

| Metric | Value |
| --- | --- |
| Exit code | **0** |
| Duration | **77.9s** wall (2026-12-22T18:53:45.361Z → 2026-12-22T18:55:03.284Z); summed workspace duration 76765.82ms |
| Workspaces run | 26 |
| Tests | **2472** |
| Pass | **2428** |
| Fail | **0** |
| Skipped | **44** |
| Cancelled / todo | 0 / 0 |

vs 0946eb3 baseline (2420 / 2376 / 0 / 44): **+52 tests, +52 pass, 0 fail, 0 skipped**. Workspace deltas: `[{"workspace":"@shall/shall-product","tests":28,"pass":28,"fail":0,"skipped":0},{"workspace":"@shall/local-runtime","tests":24,"pass":24,"fail":0,"skipped":0}]`. The +52 tests are the new default-only unit tests from w255 (12 Night Shift executor), w256 (28 provider-update core) and w259 (12 hardware unload); none are env-gated gates. Skipped 44 = 42 opt-in env-gated E2E tests (all 42 have a passing run in this sweep) + vendor/cezar uninitialized submodule + optional Playwright adapter probe. Per-workspace counts are in report `defaultFullSuite.perWorkspace`.

> **Note:** the always-on `v64-app-bundle-updater.test.js` writes evidence by default on macOS; the baseline was run with the path-only override `SHALL_V64_APP_BUNDLE_UPDATER_EVIDENCE=/tmp/w261-optin/evidence/v64-app-bundle-updater-2026-12-22.json` (not a gate). `reports/` stayed untouched (`git status --porcelain` empty after the suite).

## 6. Host and model-gate safety

- Host snapshots: preflight 2026-12-22T18:45:12.115Z load 8.55 / memory normal (code 1) / thermal nominal; after sweep 2026-12-22T18:53:45.213Z load 8.90 / memory warning (code 2) / thermal nominal; after default suite 2026-12-22T18:55:03.540Z load 10.60 / memory warning (code 2) / thermal nominal.
- `/api/ps` was `[]` at every preRun and after every one of the 43 runs, after the sweep and after the default suite: **true**; `/api/tags` was 4 with `qwen2.5:0.5b` installed at every check: **true**. Owner port 3995 listener PID **64366** was unchanged at every snapshot and all 43 afterRun checks.
- **Model gates (3):** preflights showed `qwen2.5:0.5b` installed and not resident (`/api/ps []`), memory warning (code 2), host-fact thermal **fair** (noncritical; snapshotHost thermal nominal), load 6.84 (model-release-live at 18:53:21.756Z), 7.67 (real-model-queue at 18:53:37.796Z), 8.9 (overnight row 4 at 18:53:41.610Z). Each loaded only `qwen2.5:0.5b` through the real local path and warm-unloaded only that residency: `unloadOk` true, `psModelNamesAfter []`, target still installed, `/api/tags` stays the same 4 models, temp dirs removed. No pull/download/delete and no other model touched.
- **model-release-live:** real load → injected idle advance → real request → adapter unload; postUnload `/api/ps []`, targetStillInstalled true; cleanup unloadOk/tempDirRemoved/envRestored/dbClosed all true.
- **real-model-queue:** real DurablePromptScheduler + default runPromptRun completed, attempts 1, claimedOnce true, output "Pong!" (5 chars, sha256 3289e67adf7e25df3415cdbf8526352b57262c96938768527a22b92a783d2127), 650ms, model qwen2.5:0.5b; goal progress 100% after explicit evidence+verify; cleanup unloadOk true, `/api/ps []`, installedSetUnchanged true, tempDirRemoved/dbClosed/idpClosed/schedulerStopped all true.
- **overnight:** 10/10 rows verified (`candidate_with_limitations`; runtime-wired 1,2,4,6,7,8; not runtime-wired 3,5,9,10). Row 4 `runtime_e2e_with_real_local_model`: real default runPromptRun through qwen2.5:0.5b, 112-char output sha256 `4d550ae30d0231d1ce62f45e0858ac90f469ca5f4723e3073f0fbad4ee21333f`; paidProviderCalls 0, nonLoopbackFetchCalls 0; deliberately failing assertion handled true; cleanup unloadOk true, `/api/ps []`, installedSetUnchanged true.
- **Power:** host was on battery at every snapshot (`power.onAc=false`), so all 7 boolean flips vs the w253 0946eb3 evidence are `power.onAc true→false`; no functional/gate-result flip.

## 7. Evidence comparison vs the intact w253 0946eb3 evidence

- Source: `/tmp/w253-optin/evidence` (41 JSON files) was intact before and after w261: SHA-256 manifest of 281 files (41 evidence + 240 screenshots) identical, 0 changed/added/removed.
- Comparison set: `/tmp/w261-optin/evidence-final` = first-pass gate evidence with the passing settings-ux rerun evidence in place of the failed first-pass settings-ux evidence (41 files, 40 gate evidence + updater).
- **41 shared files; 3619 prior / 3619 now boolean leaves; 7 flips — all 7 are host `power.onAc` true→false, 0 gate-result flips; 0 added / 0 removed; only-now [] / only-prior [].** The 7 flips are in model-release-live.json (2), overnight.json (1), real-model-queue.json (1), resource-claims.json (3). (The w253 report's 3587 leaves figure counted its 39 files shared with 4ff938a; this comparison covers all 41 shared files = 3619 leaves.)
- First-pass-only comparison (with the failed settings-ux evidence): leaves 3619 → 3598, 8 flips (the 7 host `power.onAc` flips plus settings-ux `ok` true→false), 21 removed (failed evidence recorded only signIn).

## 8. Observations, defects and limits

- Gate inventory at 1efe84b: 44 === '1' matches / 43 unique SHALL_* variables = 42 single-var opt-in gates + 1 non-gate keep-temp flag SHALL_V64_CHANNEL_ISOLATION_KEEP. Unchanged from 0946eb3 (0 added, 0 removed); all 42 gates re-run. Source-level default-OFF flags SHALL_NIGHT_SHIFT_EXECUTOR (app.js:689 autoRunNightShift) and SHALL_V7_HARDWARE_UNLOAD (app.js:714 v7HardwareUnload; also timeout/cooldown numeric envs) are NOT test gates; they were left unset and are not part of the 43 runs. SHALL_V7_HARDWARE_UNLOAD=1 appears only inside a test body via withEnv(), not as a process.env === '1' gate.
- Sweep at 1efe84b: 42/43 runs exit 0; 42 gates + 1 optional probe; 89/90 Node tests pass, 1 fail, 0 skipped, 0 cancelled; summed runner wall 505.9s, runner window 512.6s (2026-12-22T18:45:12.394Z → 2026-12-22T18:53:44.987Z); 233 screenshots written (233 files on disk), 41 evidence JSON files (40 gate evidence + 1 v64-app-bundle-updater from the default suite). vs 0946eb3 sweep: +0 runs, +0 tests, -7 screenshots, +0 evidence files.
- First-pass flake + retries: settings-ux (SHALL_V65_SETTINGS_UX_E2E) failed its first attempt (exit 1, 1/1 test failed in 2.7s) on AssertionError "account is current by default" (null !== 'true') at v65-settings-live-e2e.test.js:287; evidence ok=false with only signIn check and 0 screenshots. Lead independently reran it standalone in main with fresh temp outputs: pass 1/1 (4.3s, no code change). In this worktree it was rerun 3 times sequentially (fresh /tmp/w261-optin/rerun-1..3, env identical except evidence/screenshot paths): 3/3 passed, 1/1 test each, evidence ok=true, 7 screenshots each, 4.4s / 3.8s / 3.6s. Likely timing-sensitive initial-active/scroll-spy assertion under host load; root cause not determined; no test/code change. After reruns the suite of unique gates has all 90 tests passing (89 first-pass passes + settings-ux): canonical screenshots 240 (233 first pass + 7 from the first passing rerun); all 3 rerun dirs add 21 screenshots (254 artifacts total across attempts); summed wall including reruns 517.6s.
- Default npm test: exit 0; 2472 tests / 2428 pass / 0 fail / 44 skipped / 0 cancelled / 0 todo; 26 workspaces; 77.9s wall (2026-12-22T18:53:45.361Z → 2026-12-22T18:55:03.284Z); summed workspace duration 76765.82ms. vs 0946eb3 (2420/2376/0/44): +52 tests, +52 pass, 0 fail, +0 skipped. Workspace deltas: [{"workspace":"@shall/shall-product","tests":28,"pass":28,"fail":0,"skipped":0},{"workspace":"@shall/local-runtime","tests":24,"pass":24,"fail":0,"skipped":0}]. The +52 tests / +52 pass vs the 0946eb3 sweep are the new default-only unit tests from w255 (12 Night Shift executor), w256 (28 provider-update core) and w259 (12 hardware unload); none are env-gated gates. Skipped stays 44 = 42 opt-in gates + vendor/cezar + optional Playwright probe.
- Host snapshots: preflight 2026-12-22T18:45:12.115Z load 8.6 / memory normal (code 1) / thermal nominal; after sweep 2026-12-22T18:53:45.213Z load 8.9 / warning (code 2) / nominal; after default suite 2026-12-22T18:55:03.540Z load 10.6 / warning (code 2) / nominal. /api/ps was [] at every preRun/afterRun check: true; /api/tags stayed 4 with qwen2.5:0.5b installed: true; owner port 3995 listener PID set ["64366"] (unchanged); 0 ambient SHALL_* and 0 other node --test processes at preflight; per-run afterRun load 5.87–10.44.
- Mobile commands live (SHALL_V7_MOBILE_COMMANDS_E2E): 1/1 test, evidence ok=true, 5 check groups / 4 screenshots. 2 pending submit_prompt; Execute once → confirm dialog → one real prompt (1 row, promptId pr_e5383b77) and host receipt to phone (mobileExecuted true); Reject with reason → rejected, no prompt (1 total); 390×844 empty inbox documentOverflow 0 / viewOverflow 0; pageErrors 0 / requestFailures 0; serverErrors 1 and consoleErrors 1 are the baseline /api/v1/updates/status 503 only.
- Mobile transport live (SHALL_V7_MOBILE_E2E): 1/1 test, evidence ok=true, 15 check groups / 8 screenshots; 390×844 Chromium phone context without owner cookie vs loopback-IdP owner; phonePageErrors 0, ownerErrors 0, phoneConsoleErrors 1, phoneErrorResponses 1 (expected post-revoke 403 only) plus expected offline fetch failures.
- Windows package gate (SHALL_WINDOWS_PACKAGE_E2E): 11/11 tests in 9.3s including the opt-in full Windows ZIP build (8043.174917ms) with the cached Node win-x64 zip and PE32+ x64 checks; full build verifies the white-tiled 53B PNG-in-ICO at 16/24/32/48/64/128/256 px plus manifest icon source/sha256. Nothing was executed on Windows (real Windows execution UNVERIFIED).
- Model gates (3): preflights showed qwen2.5:0.5b installed, not resident (/api/ps []). model-release-live at 2026-12-22T18:53:21.756Z: memory warning (code 2), thermal fair, load 6.84; real-model-queue at 2026-12-22T18:53:37.796Z: memory warning (code 2), thermal fair, load 7.67; overnight row 4 at 2026-12-22T18:53:41.610Z: memory warning (code 2), thermal fair, load 8.9. The snapshotHost probe reported thermal nominal after the sweep; the shared host-fact probe inside the three model-gate preflights reported thermal fair (noncritical, below the refusal threshold). Each loaded only qwen2.5:0.5b through the real local path and warm-unloaded only that residency: unloadOk true, psModelNamesAfter [], target still installed, /api/tags stays the same 4 models, temp dirs removed. No pull/download/delete and no other model touched. Independent /api/ps [] after every gate run: true.
- Perf targets: warm interaction feedback p50 34 / p95 36.6 ms (n=20, target p95 <= 200); cold composer p50 123.794 / p95 145.177 ms (n=12, <= 5000); persisted stop barrier p50 1.381 / p95 6.859 ms (n=12, <= 1000); allTargetsMet true; cleanup browserClosed=true serverClosed=true runtimeDbClosed=true tempRootRemoved=true; live git swarm/v7-final-sweep-1efe / 1efe84b2b664ca84c95c9283946b754bc89307f0 / dirty 0. One point-in-time run under shared host load (afterRun load 5.87).
- Stress (SHALL_V7_STRESS_E2, --expose-gc): 1/1 pass; ok=true; classification synthetic_scale_fixture_only; durationMs 5633; forced-GC checkpoint after_forced_gc_when_exposed present=true; cleanup tempRootRemoved=true schedulerStopped=true dbClosed=true.
- Overnight (SHALL_V7_OVERNIGHT_E2): 1/1 pass; ok=true; 10/10 rows verified (candidate_with_limitations; runtimeWired 1,2,4,6,7,8 / not runtime-wired 3,5,9,10); row 4 local runtime_e2e_with_real_local_model 112-char output sha256 4d550ae30d0231d1ce62f45e0858ac90f469ca5f4723e3073f0fbad4ee21333f (sha256 matches row localSummaryDigest: true); paidProviderCalls 0, nonLoopbackFetchCalls 0; deliberately failing assertion handled=true; row-4 cleanup unloadOk=true, ps after [], installedSetUnchanged=true.
- a11y (SHALL_V65_A11Y_E2E): 28/28 combinations (7 viewports × light/dark × en/ar); 536 Tab stops; 1164 contrast text nodes / 0 failures; 56 modal dialogs; 19 shots; allHorizontalOverflowFree=true.
- Channel isolation (SHALL_V64_CHANNEL_ISOLATION): 3/3 pass; verdict pass; live provenance swarm/v7-final-sweep-1efe / 1efe84b2b664ca84c95c9283946b754bc89307f0 / trackedDirty false; temp ports 49552/49553; tempBaseKept false; owner PID before/after [64366]/[64366] (unchanged true).
- Resource claims (SHALL_V64_RESOURCE_CLAIMS_E2E): 1/1 pass; real host facts sampled 2026-12-22T18:48:37.186Z (load 8.94, memory warning code 2, thermal nominal); flag-off maxActive 4; beforeTighten effectiveConcurrency 1 (configured 4, profileCap 1, cpuShareCap 1, effectiveCap 1); tightening capBefore 1 → capAfter 1 (effectiveProfile performance → battery_saver, capWasLowered false); shutdown abortsAfterStop 1; processKillCallsObserved 0; modelUnloadObserved false.
- Evidence comparison vs intact /tmp/w253-optin (0946eb3), successful settings-ux rerun evidence in place: 41 shared files → 3619 prior / 3619 now boolean leaves, 7 flips (all 7 host power.onAc true→false because the host is on battery; 0 gate-result flips); 0 added / 0 removed; only-now []; only-prior []. First-pass-only comparison (failed settings-ux evidence included): 8 flips, 0 added, 21 removed (the extra flip is settings-ux /ok true→false; failed evidence recorded only signIn). Prior temp evidence integrity: 281 files SHA-256-identical before/after=true.
- Writes: 0 report writes and 0 restores across all 43 runs and the default suite (reports entries changed 0); git status --porcelain was empty after every run and after the suite (dirty after restores 0). Only these two scoped NEW files were added: reports/evidence/v7-final-optin-sweep-1efe-2026-12-22.json and docs/implementation/workstreams/v7-final-optin-sweep-1efe.md.

**Defects:** no product defect observed at `1efe84b`. The only first-pass failure was the transient settings-ux aria-current assertion recorded above; no test weakened, no code/test edit. Historical `defectsFound` entries inside some evidence JSONs are fixed findings from their authoring workers, not new at this base.

- Single sequential pass at 1efe84b (43 recorded runs: 42 gates + optional probe): 42 runs passed on the first pass, 1 failed — settings-ux first-attempt aria-current assertion. Post-pass: settings-ux only was rerun 3 times sequentially (fresh /tmp/w261-optin/rerun-1..3); 3/3 passed (4.4s / 3.8s / 3.6s). Root cause of the first failure not determined (suspected timing-sensitive scroll-spy/initial-render race under host load); no code/test change. No other gate retried, no interrupted invocation, no env correction.
- Evidence comparison basis: the final comparison uses the successful settings-ux rerun evidence (/tmp/w261-optin/rerun-1/evidence/settings-ux.json) in place of the failed first-pass settings-ux evidence (assembled as /tmp/w261-optin/evidence-final); the first-pass-only comparison is also recorded in evidenceComparisonVsW253Sweep.firstPassComparison. All 7 boolean flips are host power.onAc true→false (the machine was on battery during w261: 76% discharging; w253 was on AC); 0 gate-result flips.
- Most evidence JSONs embed static branch/baseCommit constants from the authoring worker, not this run provenance. Only v64-channel-isolation (source.branch/source.commit/trackedDirty) and v7-perf-targets (git.branch/git.head/git.dirty) record live provenance at 1efe84b; all evidence JSONs were freshly written during this sweep into /tmp/w261-optin.
- Fresh /tmp/w261-optin used for all evidence/screenshots/logs; all prior env paths (/tmp/w247-optin, /tmp/w253-optin) were rewritten. /tmp/w253-optin was left untouched (SHA-256 manifest of 281 files identical before/after; 0 changed, 0 removed, 0 added). The boolean evidence comparison is direct against /tmp/w253-optin; values may reflect run-specific IDs/timings in non-boolean fields.
- Host memory pressure at preflight was normal (code 1); during/after snapshots: afterSweep warning (code 2), afterSuite warning (code 2). snapshotHost thermal stayed nominal across snapshots, while the shared host-fact probe inside the three model-gate preflights reported thermal fair (noncritical — the gates refuse only critical memory/thermal and require the target installed+not resident; all three proceeded and passed). Host was shared with the parallel w260 build and other host activity; per-run afterRun load 5.87–10.44. perf-targets is one point-in-time run under that load. The host was on battery at every snapshot (power.onAc=false, source battery, present true); pmset -g batt checked at ~22:55 GST showed 76% discharging. All 7 boolean evidence flips vs w253 are host power.onAc true→false.
- No real Google accounts/external SaaS/owner data/owner ports used: loopback test IdP/OAuth provider + temp SQLite + dynamic ports. Installed owner app (port 3995 listener PID 64366) was never touched; channel-isolation and cold-gui staged their own apps and quit them.
- Model gates: only pre-installed tiny qwen2.5:0.5b via loopback Ollama 127.0.0.1:11434; no pull/download/install/delete; only warm-residency unload of qwen2.5:0.5b after each gate; preflights verified not resident and cleanup verified /api/ps [] + tags unchanged (4 models). model-release-live compresses idle time via injected scheduler.now. real-model-queue is one conversational ask (no tools/work item; output "Pong!", 5 chars). overnight is synthetic (candidate_with_limitations; row-4 model output is non-deterministic — 112 chars sha256 4d550ae30d0231d1ce62f45e0858ac90f469ca5f4723e3073f0fbad4ee21333f). None of these is a soak/multi-model/restart qualification or a 14-day E3 claim.
- a11y matrix is automated headless Chromium only: no VoiceOver/screen-reader, physical device, WKWebView or WCAG-conformance claim.
- V7 UI gates are headless Chromium against temp runtimes with loopback IdP and deterministic seams. Mobile-transport is a 390×844 Chromium context; mobile-commands is a 1440×900 desktop context plus 390×844 empty-inbox width check, with the phone submit coming from Node via the real /api/v1/remote-mobile/commands route. No physical phone, iOS Safari, TLS, relay, push, Tailscale/WireGuard, off-LAN verification or long soak. No real provider/model inference except the 3 model gates.
- perf-targets: only the 3 measured latency targets (warm interaction feedback, cold composer, persisted stop barrier) are judged for one synthetic loopback fixture; no remote/network cancellation latency, CPU/battery/streaming run, or 14-day qualification; overall E3 remains Pending. Values are single-run measurements under shared host load.
- stress: synthetic_scale_fixture_only; in-process API benchmark + synthetic leases/watchdog, not UI rendering or network; memory checkpoints are not allocator-level leak proofs; single run with --expose-gc; no 14-day soak.
- windows-package: Windows ZIP build + static/launcher-host contracts + PE32+ x64 check only (including the white-tiled 7-size ICO); PowerShell launchers/node.exe were not executed on Windows (real Windows execution UNVERIFIED). cold-gui/channel-isolation launched real AppKit apps via LaunchServices on this Mac only.
- Temp artifacts/logs/evidence/screenshots live under /tmp/w261-optin only (not committed): 43 first-pass sweep logs + default-suite log + 3 rerun logs, 41 first-pass evidence JSON (40 gate + 1 updater) plus 3 rerun settings-ux evidence copies, 233 first-pass screenshots plus 21 across the 3 rerun dirs (254 files total; canonical successful set 240). This report JSON and its handoff are the only committed artifacts. node_modules/ exists in the worktree (gitignored, from npm ci).
- Timeline: tree tree-5b69afa374319480 came from session context; the assignment message carried no task ID (no timeline tool at this delegation depth — recorded in report only).
- Scope: only NEW reports/evidence/v7-final-optin-sweep-1efe-2026-12-22.json + NEW docs/implementation/workstreams/v7-final-optin-sweep-1efe.md were added. No code/tests changed, no merge/push/main edit. Base 1efe84b already contains w255 Night Shift executor, w256 provider-update core, w259 hardware unload wiring, and the w253 sweep report (not made by this worker).

---

**Next action:** Lead to review this w261 report and use the after-rerun totals (42/42 gates + probe passing; first-pass settings-ux flake disclosed) in the final register/docs; do not merge/push from this worker.

