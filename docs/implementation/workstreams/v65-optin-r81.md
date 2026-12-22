# V6.5 opt-in acceptance E2E regression sweep at 35dc24f (round 81)

**Status:** ALL GREEN — 25/25 opt-in env-gated single-var E2E gates (including `SHALL_V64_RESTART_RECOVERY_E2E`, `SHALL_V64_BUNDLE_UI_E2E` and `SHALL_V64_MODEL_RELEASE_E2E`) plus the optional playwright adapter probe pass on one sequential sweep at `35dc24f` (26/26 runs, 63/63 node tests, 0 fail, 0 skipped); default full `npm test` exit 0 (1965 tests / 1938 pass / 0 fail / 27 skipped, 26 workspaces). Gate inventory **unchanged since r80**: 27 `=== '1'` matches = 26 unique vars = 25 single-var gates + 1 non-gate keep-temp flag (`SHALL_V64_CHANNEL_ISOLATION_KEEP`). Range `f56c004..35dc24f` adds 6 always-on memory-scope tests (w185 scoped personal memory routes) — no new opt-in gate. All evidence/screenshot writes went to `/tmp/w188-optin` only — 0 report writes, no `git checkout -- reports` needed. No code/test edits.
**Worker:** w188-optin-r81 · **Branch:** `swarm/v65-optin-r81` · **Base:** `35dc24f01eac0f0890257155016d6270c455a051` (`docs(v64): record round 81 scoped memory routes`)
**Worktree:** `.worktrees/worker-188-optin-r81` · **Timeline:** tree `tree-4f4d64d567ae884a` · task `v65-optin-r81`
**As of:** 2026-12-22 10:42 UTC (14:42 Asia/Dubai)
**Machine-readable report:** `reports/evidence/v65-optin-r81-2026-12-22.json` (per-run command, env, duration, counts, evidence metadata, evidence digest and highlights)

> **Headline:** every gate that passed at r80 (`f56c004`) still passes at `35dc24f` — 26/26 runs, 63/63 node tests, 0 fail, 0 skipped, summed runner wall 415.6s. A previous-vs-current evidence comparison over all 24 previously existing evidence JSONs: **2,916 boolean leaves, 0 flips**; check-group and screenshot counts identical. Default baseline grew **+6 tests / +6 pass** vs r80 (1959 / 1932 / 0 / 27 → 1965 / 1938 / 0 / 27), all in `@shall/local-runtime` from the new always-on `v64-memory-scope.test.js` (6 tests, no gate). Migration head in fresh evidence stays **0066_v64_template_ownership** (no migration added in this range).

> **Note:** host load at preflight 11.83 / normal memory pressure / nominal thermal, then 17.2 / memory warning (code 2) / fair after the sweep and 17.41 / warning / fair after the suite; another worker was running tests concurrently (19 `node --test` processes observed at preflight). No run failed. `model-release-live` proceeded under its own guard (memory warning / thermal fair is not critical; target `qwen2.5:0.5b` was installed and not resident) and cleaned up; `/api/ps` was `[]` at preflight, after sweep, after suite and on an independent re-check right after the gate. No product defect observed.

## 1. Scope files

Only these two files are new (no code/test edits, no other docs):

| File | Change |
| --- | --- |
| `reports/evidence/v65-optin-r81-2026-12-22.json` | New machine-readable report: environment, host snapshots, method, gate inventory, per-run order/command/env/exitCode/duration/node counts/evidence metadata/evidence digest/highlights, totals, default full suite, observations and limits. |
| `docs/implementation/workstreams/v65-optin-r81.md` | This handoff. |

`npm ci --no-audit --no-fund` created `node_modules/` in this worktree (gitignored; 65 packages, 8s). No manifest, lockfile or other file changed. `git status --porcelain` was empty before the sweep, after the sweep and after the default suite — until the two scoped files were added. No merge, no push, no `main` edit.

## 2. Environment and method

- `darwin arm64`, macOS 27.0.1 (26A434); `node v24.15.0`; `npm 11.12.1`; **`playwright-core 1.66.1`** from the root dependency after `npm ci`; Chromium `161.0.8219.4` (`~/Library/Caches/ms-playwright/chromium-1260/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`).
- Gate inventory: `grep -rhoE "process\.env\.[A-Z0-9_]+ *=== *'1'" apps/local-runtime/test packages/*/test` → **27 matches = 26 unique vars = 25 single-var `SHALL_V64_*`/`SHALL_V65_*` E2E gates + 1 non-gate keep-temp option (`SHALL_V64_CHANNEL_ISOLATION_KEEP`)**, plus the optional two-var playwright adapter probe (path vars, not `=== '1'` gates). **Identical set to r80**; all 25 gates and the probe were re-run.
- Range `f56c004..35dc24f`: **11 commits**. w185 project-scoped personal memory read/write/export routes with session actors and NULL-project fail-closed (`apps/local-runtime/src/app.js`, `packages/shall-product/src/memory.js`), new always-on `apps/local-runtime/test/v64-memory-scope.test.js` (6 tests), expectation updates in `v64-isolation-families.test.js` / `v64-isolation-last.test.js` (unscoped `/api/v1/memory/export` is now a scoped session read: 200 with readable-project filtering, not owner-only 403), plus acceptance registers, round-80 gap review, final-dmg12 evidence and the r80 opt-in report/handoff merge. No opt-in gate added, removed or renamed; the sweep plan's env names were re-checked against the 35dc24f sources (0 missing).
- **Sequential**, one test file per `node --test --test-reporter=spec <file>` invocation (optional probe with `--test-name-pattern='playwright live probe'`); all evidence/screenshot env overrides pointed at `/tmp/w188-optin` (see report for exact strings). All inherited `SHALL_*` vars were stripped; only the per-run env overrides were added. After each run: inspect `git status --porcelain -- reports` — it was empty after every one of the 26 runs (`reportsChangedBeforeRestore 0`, `dirtyAfterRestore 0`); no untracked report removal or `git checkout -- reports` was needed. Full `git status --porcelain` was empty after the sweep and after the default suite.
- No real Google/OAuth credentials, owner data, owner ports or installed apps were used (gated loopback test IdP/OAuth provider, temp SQLite, dynamic ports, as authored). Installed owner app (port 3995 listener PID 8598; owner PID unchanged at preflight, after sweep and after suite) was left untouched; channel-isolation used temp ports 59402/59403 and verified owner PID 8598 unchanged.
- Evidence caveat: most evidence JSONs embed **static branch/baseCommit constants** from the worker that authored the test — not this run's provenance. Only `v64-channel-isolation.json` records live provenance: `source.branch swarm/v65-optin-r81`, `source.commit 35dc24f01eac0f0890257155016d6270c455a051`, `trackedDirty false`. All 24 opt-in evidence files were freshly written during this sweep; the app-bundle-updater evidence was written during the default suite.
- Artefacts: `/tmp/w188-optin/logs` (27 logs: 26 sweep logs + the default-suite log), `/tmp/w188-optin/evidence` (24 opt-in JSON + 1 app-bundle-updater JSON from the default suite), `/tmp/w188-optin/screenshots` (151 files) — **not committed**. The report JSON carries per-run command/env strings plus counts and highlights.
- Host snapshots (`hostSnapshots` in the report): preflight 10:31:50Z load 11.83 / memory normal (code 1) / thermal nominal / swap 15.40 GB of 16.11 GB (95.65%); after sweep 10:39:47Z load 17.2 / memory warning (code 2) / thermal fair / swap 95.27%; after suite 10:42:00Z load 17.41 / memory warning / thermal fair. `/api/ps` was `[]` and `/api/tags` listed 4 installed models at all snapshots (qwen2.5:0.5b installed); owner port 3995 listener PID 8598 unchanged at all snapshots. Another worker's tests were running concurrently (19 `node --test` processes at preflight).

### Exact command pattern

```bash
# representative opt-in gate (all 26 exact command+env strings are in report optInRuns[])
SHALL_V64_AUTH_UI_E2E=1 \
SHALL_V64_AUTH_UI_E2E_EVIDENCE=/tmp/w188-optin/evidence/v64-auth-ui-reload-live-e2e-2026-12-22.json \
SHALL_V64_AUTH_UI_E2E_SCREENSHOT_DIR=/tmp/w188-optin/screenshots/auth-ui-reload \
node --test --test-reporter=spec apps/local-runtime/test/v64-auth-ui-reload.test.js

# restart recovery (combined real-process restart recovery; no screenshot env)
SHALL_V64_RESTART_RECOVERY_E2E=1 \
SHALL_V64_RESTART_RECOVERY_EVIDENCE=/tmp/w188-optin/evidence/v64-restart-recovery-2026-12-22.json \
node --test --test-reporter=spec apps/local-runtime/test/v64-restart-recovery.test.js

# gates whose evidence/screenshot env names do NOT carry the _E2E suffix (see report optInRuns[].env)
SHALL_V65_GOALS_LIFECYCLE_E2E=1 \
SHALL_V65_GOALS_LIFECYCLE_EVIDENCE=/tmp/w188-optin/evidence/v65-goals-lifecycle-e2e-2026-12-22.json \
SHALL_V65_GOALS_LIFECYCLE_SCREENSHOT_DIR=/tmp/w188-optin/screenshots/goals \
node --test --test-reporter=spec apps/local-runtime/test/v65-goals-lifecycle-e2e.test.js

SHALL_V65_LIVE_UI_E2E=1 \
SHALL_V65_E2E_EVIDENCE=/tmp/w188-optin/evidence/v65-live-ui-e2e-2026-12-22.json \
SHALL_V65_E2E_SCREENSHOT_DIR=/tmp/w188-optin/screenshots/live-ui \
node --test --test-reporter=spec apps/local-runtime/test/v65-live-ui-e2e.test.js

SHALL_V65_A11Y_E2E=1 \
SHALL_V65_A11Y_EVIDENCE=/tmp/w188-optin/evidence/v65-a11y-matrix-2026-12-22.json \
SHALL_V65_A11Y_SCREENSHOT_DIR=/tmp/w188-optin/screenshots/a11y \
node --test --test-reporter=spec apps/local-runtime/test/v65-a11y-matrix.test.js

# model release live gate (qwen2.5:0.5b installed + not resident first)
SHALL_V64_MODEL_RELEASE_E2E=1 \
SHALL_V64_MODEL_RELEASE_E2E_EVIDENCE=/tmp/w188-optin/evidence/v64-model-release-live-e2e-2026-12-22.json \
node --test --test-reporter=spec apps/local-runtime/test/v64-model-release-live-e2e.test.js

# optional adapter probe
SHALL_V65_PLAYWRIGHT_CORE_PATH="$PWD/node_modules/playwright-core" \
SHALL_V65_PLAYWRIGHT_EXECUTABLE_PATH="$HOME/Library/Caches/ms-playwright/chromium-1260/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing" \
node --test --test-reporter=spec '--test-name-pattern=playwright live probe' \
  packages/shall-plugins/test/v65-local-adapters.test.js

# baseline (all opt-in SHALL_* stripped; only the path-only evidence override for the default-on updater test)
SHALL_V64_APP_BUNDLE_UPDATER_EVIDENCE=/tmp/w188-optin/evidence/v64-app-bundle-updater-2026-12-22.json \
npm test
```

## 3. Opt-in run results (batch, sequential, at 35dc24f)

| # | Gate | Test file | Result | Wall | Tests → P/F/S | Evidence |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `SHALL_V64_AUTH_UI_E2E=1` | `v64-auth-ui-reload.test.js` | ✅ pass | 7.7s | 11 → 11/0/0 | ok, 10 groups, 4 shots |
| 2 | `SHALL_V64_EMERGENCY_E2E=1` | `v64-emergency-e2e.test.js` | ✅ pass | 8.4s | 1 → 1/0/0 | ok, 17 groups, 6 shots |
| 3 | `SHALL_V64_REPAIR_E2E=1` | `v64-repair-live-e2e.test.js` | ✅ pass | 4.2s | 1 → 1/0/0 | ok, 12 groups, 7 shots |
| 4 | `SHALL_V64_SHARES_E2E=1` | `v64-shares-live-e2e.test.js` | ✅ pass | 3.5s | 1 → 1/0/0 | ok, 17 groups, 5 shots |
| 5 | `SHALL_V64_MYSHARES_E2E=1` | `v64-myshares-live-e2e.test.js` | ✅ pass | 6.8s | 1 → 1/0/0 | ok, 14 groups, 6 shots |
| 6 | `SHALL_V64_MIGRATION_E2E=1` | `v64-owner-migration-live-e2e.test.js` | ✅ pass | 5.8s | 1 → 1/0/0 | ok, 11 groups, 9 shots |
| 7 | `SHALL_V64_UPDATES_E2E=1` | `v64-updates-apply-e2e.test.js` | ✅ pass | 6.7s | 3 → 3/0/0 | ok, 10 groups, 9 shots |
| 8 | `SHALL_V65_CONNECTIONS_E2E=1` | `v65-connections-live-e2e.test.js` | ✅ pass | 5s | 1 → 1/0/0 | ok, 16 groups, 7 shots |
| 9 | `SHALL_V65_LIVE_UI_E2E=1` | `v65-live-ui-e2e.test.js` | ✅ pass | 13.8s | 1 → 1/0/0 | ok, 13 groups, 10 shots |
| 10 | `SHALL_V65_ICON_E2E=1` | `v65-icon-live-e2e.test.js` | ✅ pass | 22s | 1 → 1/0/0 | ok, 13 groups, 12 shots |
| 11 | `SHALL_V65_QUEUE_E2E=1` | `v65-queue-browser-e2e.test.js` | ✅ pass | 13.9s | 1 → 1/0/0 | ok, 11 groups, 13 shots |
| 12 | `SHALL_V65_GOALS_LIFECYCLE_E2E=1` | `v65-goals-lifecycle-e2e.test.js` | ✅ pass | 4.8s | 1 → 1/0/0 | ok, 9 groups, 3 shots |
| 13 | `SHALL_V65_A11Y_E2E=1` | `v65-a11y-matrix.test.js` | ✅ pass | 91.6s | 1 → 1/0/0 | ok, summary 28/28, 19 shots |
| 14 | `SHALL_V64_SWITCH_E2E=1` | `v64-switch-live-e2e.test.js` | ✅ pass | 19.5s | 2 → 2/0/0 | ok, 13 groups, 5 shots |
| 15 | `SHALL_V64_RESOURCE_CLAIMS_E2E=1` | `v64-resource-claims-e2e.test.js` | ✅ pass | 6.1s | 1 → 1/0/0 | ok, 0 shots |
| 16 | `SHALL_V64_CAPTURE_E2E=1` | `v64-capture-live-e2e.test.js` | ✅ pass | 8.8s | 1 → 1/0/0 | ok, 23 groups, 11 shots |
| 17 | `SHALL_V64_OUTBOX_E2E=1` | `v64-outbox-live-e2e.test.js` | ✅ pass | 42s | 1 → 1/0/0 | ok, 9 groups, 8 shots |
| 18 | `SHALL_V64_APP_BUNDLE_E2E=1` | `v64-app-bundle-update-e2e.test.js` | ✅ pass | 4.6s | 1 → 1/0/0 | ok, safety-guard verdict, 0 shots |
| 19 | `SHALL_V64_SIMNAME_E2E=1` | `v64-simname-isolation.test.js` | ✅ pass | 5.5s | 10 → 10/0/0 | written (no ok field), 11 groups, 6 shots |
| 20 | `SHALL_V64_CHANNEL_ISOLATION=1` | `v64-channel-isolation.test.js` | ✅ pass | 63.9s | 3 → 3/0/0 | verdict `pass`, live provenance, 0 shots |
| 21 | `SHALL_V64_COLD_GUI=1` | `v64-stable-package-cold.test.js` | ✅ pass | 31.3s | 2 → 2/0/0 | log only (0 evidence JSON) |
| 22 | `SHALL_V64_PROVIDER_UI_E2E=1` | `v64-provider-ui-live-e2e.test.js` | ✅ pass | 5.9s | 1 → 1/0/0 | ok, 9 groups, 9 shots |
| 23 | `SHALL_V64_MODEL_RELEASE_E2E=1` | `v64-model-release-live-e2e.test.js` | ✅ pass | 17.6s | 1 → 1/0/0 | status `passed`, ok, 0 shots (n/a) |
| 24 | `SHALL_V64_BUNDLE_UI_E2E=1` | `v64-bundle-ui.test.js` | ✅ pass | 3s | 12 → 12/0/0 | ok, 3 groups, 2 shots |
| 25 | `SHALL_V64_RESTART_RECOVERY_E2E=1` | `v64-restart-recovery.test.js` | ✅ pass | 11.6s | 2 → 2/0/0 | status `VERIFIED_TEST`, 15 checks, 0 shots |
| 26 | `SHALL_V65_PLAYWRIGHT_CORE_PATH` + `SHALL_V65_PLAYWRIGHT_EXECUTABLE_PATH` (optional) | `v65-local-adapters.test.js` | ✅ pass | 1.6s | 1 → 1/0/0 | log only (0 evidence JSON) |

**Totals:** 26 runs, **26 pass, 0 fail**; 63 tests, **63 pass, 0 fail, 0 skipped**; **415.6s** summed runner wall (416.9s sweep runner window) / 414,323.4ms summed Node-reported test duration; 151 screenshot files; 24 opt-in evidence JSON files (+1 app-bundle-updater JSON from the default suite); **0 report writes / 0 restores needed**; `git status --porcelain` empty after the sweep and after the default suite.

### Key evidence outputs (per gate, condensed; full JSON and digest in the report)

- **auth-ui-reload** — 11/11 tests pass (10 always-on A08 VM/static + 1 live Chromium two-account IdP E2E); 10 evidence groups; 4 shots. Historical `defectsFound` entries A08-UI-1/A08-UI-2 are earlier-round fixes, not new; ownerA diagnostics `pageErrors []`, `requestFailures []`, `expected423 ["423 GET /api/v1/prompts"]`, `expectedReloadAborts []`; otherB all empty; consoleErrors ownerA only the expected 423.
- **emergency** — 17 check groups; 6 shots; `defectsFound []`; pageErrors `[]`, requestFailures `[]`, consoleErrors only the expected `409 POST /api/v1/emergency/stops/…/confirm`.
- **repair** — 12 check groups; 7 shots; `defectsFound []`; apply `httpStatus 200`, `outcome applied`, `verified true`, `actions 5`, `allVerificationPassed true`, `backupCopies 4`; `filesystem.archiveBytes 5,244,928` with digest/size matching the original log; `ownerDb.byteIdentical true`; console pageErrors `[]`, requestFailures `[]`, serverErrors `[503 GET /api/v1/updates/status, 409 POST /api/v1/repairs/apply]` (pre-existing expected).
- **shares** — 17 check groups; 5 shots; historical `defectsFoundAndFixed` entries are earlier-round fixes, not new.
- **myshares** — 14 check groups; 6 shots; historical `defectsFoundAndFixed` entries are earlier-round fixes, not new.
- **migration** — 11 check groups; 9 shots; `defectsFound []`.
- **updates** — 3 tests (2 unit + 1 live); 10 check groups; 9 shots; checkNow `1.1.0` candidate `1.1.0-d080c5552ada`; apply `ok true`, `toVersion 1.1.0`, `dataPreserved true`; activeTaskGate present; applyAfterIdle `ok true`, `toVersion 1.1.0`, `ownerDataSha256Unchanged true`.
- **connections** — 16 check groups; 7 shots; historical `defectsFoundAndFixed` entries are earlier-round fixes, not new.
- **live-ui** — 13 check groups; 10 shots; mobile 390 `innerWidth 390 == docScrollWidth 390 == bodyScrollWidth 390` (also `overflowAfterQueue` 390); `desktopConsoleErrors 0`; `updates {installed 1.0.0, candidate 1.1.0, previewReady true, consentTokenRendered false, autoInstall disabled}`.
- **icon** — 13 check groups; 12 shots; `http {all40 true, count 40, totalBytes 44722, allSha256Match true}`; desktop console all zero (from checks).
- **queue** — 11 check groups; 13 shots; `defectsFound []`; `console.pageErrors []`, `requestFailures []`, expected conflicts `[409 PATCH /api/v1/prompts/…/queue, 409 POST /api/v1/prompts/…/send-now]` and only those console errors.
- **goals-lifecycle** — 9 check groups; 3 shots; 6 goal route mutations all `200` (activate, transition, meet-checkpoint, complete, archive, restore); console pageErrors/consoleErrors/requestFailures `[]`.
- **a11y** — **28/28** combinations (7 viewports × light/dark × en/ar); **536 Tab stops checked**; **1,164 contrast text nodes, 0 failures**; 56 modal dialogs; 28 Tools picker; 28 share tablist; 19 screenshots; all summary flags true.
- **switch** — 2/2 tests pass (1 always-on A07 static + 1 live Chromium E2E); 13 check groups; 5 shots; `checks` includes sign-in owner UI state, sign-out clears A, late response after sign-out, B isolation, two simultaneous sessions, switch back to A, authEpoch, redirectsAndAborts.
- **resource-claims** — evidence ok true. Flag off baseline: `configuredConcurrency 4`, `observed.maxActive 4`, `claimsStarted 4`, endpoint disabled/effectiveConcurrency 4. Flag on real host facts sampled **2026-12-22T10:35:32.379Z** (load average **15.78**, memory pressure **warning code 2**, thermal **fair**, battery 100% on AC, cpuCount 18, swap 15,371,274,813.44 / 16,106,127,360 = **95.44%**) → `beforeTighten` endpointEffectiveConcurrency **1** (configured 4, profileCap 1, cpuShareCap 1, effectiveCap 1), pressure `constrained` reasonCodes `[thermal-fair, memory-warning, swap-used-high, indexing-postponed]`; live tighten to `battery_saver`: capBefore 1 → capAfter 1 (`capWasLowered false`), afterRelease newClaimsStarted **2**; `processKillCallsObserved 0`; `modelUnloadObserved false`; `indexingDeferralObserved false`; shutdown aborts 1 with reason `shutdown`.
- **capture** — 23 check groups; 11 shots; `defectsFound []`.
- **outbox-live** — 9 check groups; 8 shots; checks signIn, indicator, onlineSend, trulyOffline, offlineQueue, reconnect, conflictAcceptRemote, failedDiscard, diagnostics.
- **app-bundle-update** — 1 characterization test pass; evidence `ok true`, verdict `SAFETY GUARD — app-bundle updates are refused unsupported_app_bundle before consent/mutation; the ad-hoc signature is preserved; D08 is still NOT a real app-bundle updater`; refusalCode `unsupported_app_bundle`.
- **simname** — 10/10 tests pass (9 always-on + 1 live Chromium E2E); 11 check groups; 6 shots; evidence JSON has no top-level `ok` field (written after all assertions).
- **channel-isolation** — 2 always-on contract tests + 1 live packaged-app E2E pass; verdict **`pass`**; live provenance `source.branch swarm/v65-optin-r81`, `source.commit 35dc24f01eac0f0890257155016d6270c455a051`, `trackedDirty false`; staged Stable + Development launched via LaunchServices on temp ports **59402 / 59403** (`launchToBothHealthyMs 1366`); owner port 3995 listener PID **8598** untouched before/after (`ownerListenerPidsOn3995AtStart [8598]`); both quit cleanly and restarted independently; `tempBaseKept false`.
- **cold-gui** — 1 always-on launcher test + 1 live packaged GUI test pass; log only (0 evidence JSON); 31.3s wall.
- **provider-ui** — 9 check groups; 9 shots; checks signInAndConnectionsA, installedTabNonOwner, aConnect, aSecondDefaultDisconnect, bEmptyAndIsolation, bConnect, aAfterB, secretHygiene, console; 9 provider cards (1 configured / 8 not configured) on the fixture account.
- **model-release-live** — evidence `status passed`, `ok true`. Preflight at **2026-12-22T10:38:19.020Z**: `qwen2.5:0.5b` installed, not running, `/api/ps []`, 4 tags, otherRunningModels []; host thermal **fair**, memory pressure **warning (code 2)**, load average **12.51**, battery 100% on AC — not critical → proceeded. `postUnload.psModelNames []`, `targetStillInstalled true`; cleanup `attempted true`, `unloadOk true`, `targetStillListedAfterCleanup false`, `psModelNamesAfter []`, `tempDirRemoved true`, `envRestored true`, `dbClosed true`. Independent `/api/ps` re-check right after the gate: `[]`; `/api/tags` still 4 installed models.
- **bundle-ui-live** — 12/12 tests pass (11 always-on D08 UI tests + 1 live Chromium E2E); 3 evidence check groups; 2 shots; evidence ok true. Real `GET /api/v1/updates/status` (no browser route interception) returns `appBundleSafety {ok false, code unsupported_app_bundle, scope managed_app_tree, reason info_plist, path Contents/Info.plist, target null, requiredCapability signed_app_bundle_updater}`. statusBlockOnOpen `appBundle disabled`, source status, phase blocked, checkDisabled true, 0 previewEnabled, 0 apply/ask-install/confirm-install controls, exactStatementVisible true; same after reload; 0 check/preview/apply POSTs (2 status GETs only); final installedVersion 3.0.0, revision 0, pendingConsent false, candidateTargetWritten false, appSnapshotUnchanged true, ownerDataUnchanged true, consoleErrors/pageErrors/requestFailures 0, serverConsoleMessages 0.
- **restart-recovery-live** — 2/2 tests pass (1 always-on static seam test + 1 opt-in combined real-process E2E); evidence `status VERIFIED_TEST`, 15 checks, 0 shots (n/a); runAt 10:38:39.753Z → completedAt 10:38:43.257Z. 3 real child generations on a temp dataDir/SQLite + temp HOME/TMPDIR; `migrationsCount 66` (head `0066_v64_template_ownership`), `tableCount 174`. Graceful SIGTERM: live session survives; locked session stays locked; hydrated connection keeps the same id and reports Reconnect required (`credential_missing`) then loopback PKCE reconnect reuses the same id → Connected. SIGKILL of a held running prompt → after lease expiry gen3 startup recovery claims **B-next → A-HOLD (attempts 2) → C-high → D2-active**; paused-goal D1 stays waiting with no claim until explicit resume releases **1** → D1 completes attempts 1. Rows: 7 prompts / 2 goals / 2 sessions; `coreCountsUnchanged true`, `duplicates false`, `sqliteIntegrity ok`; `activeProjectPersisted true` and queue command ledger replay idempotent; `orphanCleanup`: `tempRootRemoved true`, `childProcessesExited 3`, `leftoverMatchingTempDirs 0`.
- **playwright-probe** — real Chromium via plugin adapter: 1 test pass, 1.6s; log only.

## 4. Baseline default full suite (`npm test`, no opt-in env)

| Metric | Value |
| --- | --- |
| Exit code | **0** |
| Duration | 95.9s wall (10:39:48.984Z → 10:41:24.892Z UTC); summed workspace `duration_ms` 95,095.1 |
| Workspaces run | 26 |
| Tests | **1965** |
| Pass | **1938** |
| Fail | **0** |
| Skipped | **27** |
| Cancelled / todo | 0 / 0 |

At r80 (`f56c004`) the baseline was 1959 tests / 1932 pass / 0 fail / 27 skipped. Now: **1965 / 1938 / 0 / 27** (+6 tests, +6 pass, +0 skipped, +0 fail). All delta is in `@shall/local-runtime` (1006 → 1012 tests, 981 → 987 pass, 25 → 25 skipped): the new always-on `v64-memory-scope.test.js` (6 tests). The other 25 workspaces are unchanged. Skipped 27 = **25 opt-in env-gated E2E tests** (all 25 run and passed in the sweep) + `vendor/cezar` submodule uninitialized + optional playwright adapter probe (env not set in baseline). Verified against the skipped lines in the suite log. Largest workspaces: `@shall/local-runtime` 1012 / 987 pass / 25 skipped; `@shall/shall-product` 435; `@shall/shall-execute` 89 / 88 pass / 1 skip (vendor); `@shall/shall-plugins` 70 / 69 pass / 1 skip (optional probe). Per-workspace counts are in the report JSON `defaultFullSuite.perWorkspace`.

> **Note:** the always-on `v64-app-bundle-updater.test.js` writes evidence by default on macOS; the baseline was run with the **path-only** override `SHALL_V64_APP_BUNDLE_UPDATER_EVIDENCE=/tmp/w188-optin/evidence/v64-app-bundle-updater-2026-12-22.json` (not a gate). `reports/` stayed untouched; the /tmp evidence file exists (16,982 B; ok true, PROTOTYPE verdict); `git status --porcelain` empty after the suite. The tracked `reports/evidence/v64-bundle-ui-2026-12-22.json` was not modified by the default tests.

## 5. Repeats

No repeat runs were assigned for round 81; this sweep is one sequential pass per gate plus one default full suite. No env correction or other rerun was needed.

## 6. Defects and non-defect observations

**No new product defect observed at `35dc24f`.** No failing assertion, error, skip or flake in the 26-run sweep; baseline `npm test` exited 0 with 0 failures. No test was weakened and no code/test edit was made. No new failure/root-cause entry to report. (Historical `defectsFound`/`defectsFoundAndFixed` entries inside some evidence JSONs are earlier-round fixed defects from the authoring workers, not new at this base.)

Observations:

- **Gate inventory unchanged.** 27 `=== '1'` matches = 26 unique `SHALL_*` vars = 25 single-var opt-in gates + 1 non-gate keep-temp flag (`SHALL_V64_CHANNEL_ISOLATION_KEEP`). No opt-in gate was added, removed or renamed in `f56c004..35dc24f`; 0 plan env names missing against current sources. All 25 gates re-ran and passed; the optional playwright probe passed.
- **Range `f56c004..35dc24f`: 11 commits** — w185 project-scoped memory routes (`apps/local-runtime/src/app.js`, `packages/shall-product/src/memory.js`), `v64-memory-scope.test.js` (6 always-on tests), expectation updates to the two isolation test files (unscoped `/api/v1/memory/export` is now a scoped session read: 200 with readable-project filtering), round-80 acceptance registers/gap review, final-dmg12 evidence, and the r80 opt-in report/handoff merge. No `=== '1'` env gate added.
- **Default-suite growth vs r80:** 1959 / 1932 / 0 / 27 → 1965 / 1938 / 0 / 27 (+6 tests, +6 pass, +0 skipped, +0 fail), all in `@shall/local-runtime`; other 25 workspaces unchanged (26 workspaces total).
- **Migration head unchanged at 0066:** fresh evidence from capture, restart-recovery, repair, shares, myshares, migration and simname reports `migrationsHead 0066_v64_template_ownership` / `migrationCount 66` where present; restart-recovery `tableCount 174`. No migration added in this range.
- **restart-recovery-live:** 2/2 tests pass in 11.6s; evidence status `VERIFIED_TEST`, 15 checks, runAt 10:38:39.753Z → completedAt 10:38:43.257Z. 3 real child generations; `migrationsCount 66` / `tableCount 174`; graceful SIGTERM keeps live session, locked session stays locked, hydrated connection Reconnect required then loopback PKCE reconnect same id; SIGKILL recovery claims `B-next → A-HOLD (attempts 2) → C-high → D2-active`, paused-goal D1 held then resume releases 1; rows 7 prompts / 2 goals / 2 sessions, `coreCountsUnchanged true`, `duplicates false`, `sqliteIntegrity ok`; orphanCleanup `tempRootRemoved true`, `childProcessesExited 3`, `leftoverMatchingTempDirs 0`.
- **bundle-ui-live:** 12/12 tests pass in 3s; 3 evidence check groups, 2 shots, ok true. Real `/api/v1/updates/status` returns appBundleSafety blocked (`unsupported_app_bundle`, reason `info_plist`, scope `managed_app_tree`); Settings shows the blocked banner with Check disabled, 0 enabled Preview, 0 check/preview/apply POSTs (2 status GETs only), appSnapshotUnchanged true, ownerDataUnchanged true, zero browser errors.
- **Model-release-live safety:** preflight 2026-12-22T10:38:19.020Z — `qwen2.5:0.5b` installed, not resident (`/api/ps []`), tags 4 models, otherRunningModels []; thermal fair, memory pressure warning (code 2), load average 12.51, battery 100% on AC (not critical → proceeded). `postUnload.psModelNames []`, targetStillInstalled true; cleanup all true (unloadOk, targetStillListedAfterCleanup false, psModelNamesAfter [], tempDirRemoved, envRestored, dbClosed). Independent `/api/ps []` right after the gate; `/api/ps []` at preflight (10:31:50Z), after sweep (10:39:47Z) and after suite (10:42:00Z); `/api/tags` 4 at all snapshots; owner port 3995 PID 8598 untouched.
- **Channel-isolation live provenance:** `source.branch swarm/v65-optin-r81`, `source.commit 35dc24f01eac0f0890257155016d6270c455a051`, `trackedDirty false`; temp ports 59402/59403, launchToBothHealthyMs 1366; owner port 3995 listener PID 8598 untouched before/after; tempBaseKept false; both staged apps quit cleanly and restarted independently; 3/3 tests pass in 63.9s.
- **A11y counts unchanged from r80:** 28/28 combinations (7 viewports × light/dark × en/ar); 536 tab stops; 1,164 contrast text nodes with 0 failures; 56 modal dialogs; 28 Tools picker; 28 share tablist; 19 shots; all summary flags true. 91.6s wall.
- **Resource-claims host facts at 2026-12-22T10:35:32.379Z:** load average 15.78, memory pressure warning (code 2), thermal fair, swap 15,371,274,813.44 / 16,106,127,360 = 95.44%, battery 100% on AC, cpuCount 18. Flag off: configuredConcurrency 4, observed.maxActive 4, claimsStarted 4. Flag on: beforeTighten endpointEffectiveConcurrency 1 (configured 4, profileCap 1, cpuShareCap 1, effectiveCap 1), pressure constrained with reasonCodes `[thermal-fair, memory-warning, swap-used-high, indexing-postponed]` (cpu-load-caution not emitted this round at load 15.78); live tighten to `battery_saver` capBefore 1 → capAfter 1 (`capWasLowered false`), afterRelease newClaimsStarted 2; processKillCallsObserved 0; modelUnloadObserved false; indexingDeferralObserved false; shutdown aborts 1 with reason shutdown.
- **Tolerated diagnostics vary run to run; booleans unchanged (0 flips).** This round: auth-ui-reload ownerA expected423 `[423 GET /api/v1/prompts]` (1 expected console entry), requestFailures [] and expectedReloadAborts [], otherB all empty; repair serverErrors `[503 GET /api/v1/updates/status, 409 POST /api/v1/repairs/apply]` with pageErrors [] and requestFailures []; queue expected conflicts `[409 PATCH /api/v1/prompts/…/queue, 409 POST /api/v1/prompts/…/send-now]` with pageErrors [] and requestFailures []; emergency/goals console pageErrors [] and (for goals) empty consoleErrors. All tests assert against these allowed sets and passed.
- **Previous-vs-current evidence comparison vs r80:** 24 previously existing evidence JSONs; 2,916 boolean leaves per side, all shared; **0 flips**; check-group counts and screenshot counts identical. (See report `evidenceComparisonVsR80`.)
- **Host conditions during the sweep:** loadAverage1m 11.83 at 10:31:50Z preflight (memory normal code 1, thermal nominal, swap 15,404,829,245.44 / 16,106,127,360 = 95.65%) → 15.78 at resource-claims probe 10:35:32Z (warning, fair, swap 95.44%) → 17.2 after sweep 10:39:47Z (warning, fair) → 17.41 after suite 10:42:00Z (warning, fair). Another worker's tests were running concurrently (19 `node --test` processes at preflight). `/api/ps []` at all three snapshots; owner port 3995 PID 8598 unchanged. Single-observation wall: sweep summed 415.6s (runner window 416.9s); default suite 95.9s.
- **Default-suite default writer:** the always-on `v64-app-bundle-updater.test.js` writes evidence by default on macOS; the baseline was run with the path-only override `SHALL_V64_APP_BUNDLE_UPDATER_EVIDENCE=/tmp/w188-optin/evidence/v64-app-bundle-updater-2026-12-22.json` (not a gate). `reports/` stayed untouched; the /tmp evidence file exists (16,982 B; ok true; PROTOTYPE verdict); `git status --porcelain` empty after the suite.
- **Evidence caveat:** most evidence JSONs embed static branch/baseCommit constants from the worker that authored the test — not this run provenance. Only `v64-channel-isolation.json` records live provenance. All 24 opt-in evidence files were freshly written during this sweep; the updater evidence during the default suite.
- **No report writes:** `reportsChangedBeforeRestore 0` and `dirtyAfterRestore 0` for all 26 runs; full `git status --porcelain` was empty after the sweep and after the default suite, before adding the two scoped files. No `git checkout -- reports` was needed.
- **Timeline note:** the delegation depth has no timeline tool; the assigned tree/task IDs were recorded in the report only (tree `tree-4f4d64d567ae884a`, task `v65-optin-r81`).

## 7. Limits

- Single sequential run per gate at `35dc24f` (26 runs: 25 opt-in gates + optional playwright probe); no repeat runs this round.
- Most evidence JSONs' `branch`/`baseCommit` fields are static constants from the authoring worker, not live provenance; only channel isolation records live provenance. All opt-in evidence files were freshly produced at worktree HEAD `35dc24f` during this sweep; updater evidence during the default suite.
- Cold GUI and channel isolation launch real AppKit apps via LaunchServices. Both passed and quit cleanly; no staged test hosts remained. Installed owner app (port 3995 listener PID 8598) was not touched.
- a11y matrix is automated headless Chromium only (no VoiceOver/screen-reader, physical device, WKWebView, or WCAG-conformance claim).
- Real Google accounts / external SaaS / owner data were not used; loopback test IdP/OAuth and temp SQLite only.
- Resource-claims E2E reads point-in-time real host facts and asserts cap derivation, not fixed magnitudes. At 10:35:32Z host load 15.78 / swap 95.44% / memory warning produced cpuShareCap 1 and pressure `constrained` with 4 reasonCodes. No model unload or indexing-deferral consumer exists at this base.
- model-release-live: single live run against local Ollama loopback (`127.0.0.1:11434`). Only pre-installed `qwen2.5:0.5b` was loaded and unloaded; idle time compressed by injecting `scheduler.now` rather than waiting 10 real minutes. Host at preflight was thermal fair / memory warning / load avg 12.51 (not critical, so it ran). No pull/download/install/delete/external network.
- provider-ui: headless Chromium 1440×900; loopback auth IdP + OAuth provider; injected per-account memory vault seam (not macOS Keychain); same-browser-profile account switching and shared-workspace browser behavior not exercised.
- outbox-live: headless Chromium 1440×900 light theme; a truly offline context cannot reach the loopback runtime, so enqueue/reconnect is exercised with `navigator.onLine=false` + a real offline event while only `POST /api/v1/prompts` is network-aborted via `page.route`; `autoStartScheduler:false`; no physical device/service-worker/lost-connection test.
- bundle-ui-live: headless Chromium 1440×900 desktop viewport + a 1440×2400 screenshot viewport; light theme only; real `/v3` UI, real `GET /api/v1/updates/status`, real engine on a temp bundle-shaped managed install; no browser-level route interception. The real status block disables Check before any check result exists, so no Preview button is rendered and 0 check/preview/apply POSTs happen; no consent token, no apply, no downloader/signer/codesign, no owner data.
- restart-recovery-live: deterministic injected fake model worker only (no LLM/real execution correctness); per-child injected in-memory credential vault (not real Keychain); loopback test IdP + loopback PKCE OAuth provider test seams only; at-least-once for the interrupted work item (no exactly-once external side effects claimed); compressed scheduler timing (leaseMs 2000, heartbeatMs 200, pollMs 15, concurrency 1); no browser UI, no vendor network, no real user data.
- Default suite duration 95.9s / sweep summed runner wall 415.6s are single observations while other workers were active (19 `node --test` processes at preflight; load avg 11.8–17.4).
- Logs/evidence/screenshots live under `/tmp/w188-optin` (not committed): 27 logs, 25 evidence JSONs (24 opt-in + 1 updater), 151 screenshots. This report JSON and handoff are the only committed artifacts. `node_modules/` is present in this worktree (gitignored, from `npm ci`).
- Timeline IDs from the assignment: tree `tree-4f4d64d567ae884a`, task `v65-optin-r81` (no timeline tool at this delegation depth).
