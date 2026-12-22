# V6.5 opt-in acceptance E2E regression sweep at 8c239d2 (round 68)

**Status:** ALL GREEN — 22/22 opt-in env-gated E2E gates plus the optional playwright adapter probe pass (23/23 runs, 48/48 node tests, 0 fail, 0 skipped) on one sequential sweep at `8c239d2`; default full `npm test` exit 0 (1877 tests / 1853 pass / 0 fail / 24 skipped, 26 workspaces). No code/test edits; no product defect observed at this base.
**Worker:** w154-optin-r68 · **Branch:** `swarm/v65-optin-r68` · **Base:** `8c239d2c50eeb2d14211b841b4cf3dabbbdf8d72` (`docs(v64): record round 67 live model unload, cold-load defaults and updater prototype`)
**Worktree:** `.worktrees/worker-154-optin-r68` · **Timeline:** tree `tree-4f4d64d567ae884a` · task `v65-optin-r68`
**As of:** 2026-12-22 06:44 UTC (10:44 Asia/Dubai)
**Machine-readable report:** `reports/evidence/v65-optin-r68-2026-12-22.json` (per-run command, env, duration, counts, evidence metadata and highlights)

> **Headline:** the 20 gates from r65 all pass again at `8c239d2`, and the **2 new opt-in gates** since r65 pass on first run: **`SHALL_V64_PROVIDER_UI_E2E=1`** (two-owner provider connections UI) and **`SHALL_V64_MODEL_RELEASE_E2E=1`** (live qwen2.5:0.5b idle model unload; cleanup verified). The new **app-bundle-updater prototype test is default-on (not an opt-in gate)** and ran inside the green default suite. The default baseline grew to **1877 tests, 1853 pass, 0 fail, 24 skipped**.

## 1. Scope files

Only these two files are new (no code/test edits, no other docs):

| File | Change |
| --- | --- |
| `reports/evidence/v65-optin-r68-2026-12-22.json` | New machine-readable report: environment, method, gate inventory, per-run order/command/env/exitCode/duration/node counts/evidence metadata/highlights, totals, default full suite, shares repeats, observations and limits. |
| `docs/implementation/workstreams/v65-optin-r68.md` | This handoff. |

`npm ci --no-audit --no-fund` created `node_modules/` in this worktree (gitignored; 65 packages). No manifest, lockfile or other file changed. `git status --porcelain` was empty before and after the sweep and after the default suite. One report write happened in the goals-lifecycle first attempt (4 files, restored; see §6) — all other runs wrote 0 report files. No merge, no push, no `main` edit.

## 2. Environment and method

- `darwin arm64`, macOS 27.0.1 (26A434); `node v24.15.0`; `npm 11.12.1`; **`playwright-core 1.66.1`** from the root dependency after `npm ci` (default node_modules resolution); Chromium `161.0.8219.4` (Playwright chromium revision 1260, `~/Library/Caches/ms-playwright/chromium-1260`).
- Gate inventory (grep for `process.env.<NAME> === '1'` across `apps/local-runtime/test` and `packages/*/test`): **23 matches = 23 unique vars = 22 single-variable `SHALL_V64_*`/`SHALL_V65_*` E2E gates + 1 non-gate keep-temp option (`SHALL_V64_CHANNEL_ISOLATION_KEEP`)**, plus the optional two-var playwright adapter probe (path vars, not `=== '1'` gates). At r65 there were 21 matches / 20 gates.
- **New since r65 (`fdfd528`):**
  - `SHALL_V64_PROVIDER_UI_E2E=1` → `v64-provider-ui-live-e2e.test.js` (1 live test, 9 evidence check groups, 9 screenshots).
  - `SHALL_V64_MODEL_RELEASE_E2E=1` → `v64-model-release-live-e2e.test.js` (1 live test; evidence `status passed`; loads/unloads only the pre-installed tiny `qwen2.5:0.5b` via loopback Ollama).
  - **Not a gate (default-on, macOS):** `v64-app-bundle-updater.test.js` (10 tests, D08 ad-hoc updater prototype) — it writes `reports/evidence/v64-app-bundle-updater-2026-12-22.json` by default, so the default suite was run with the path-only override `SHALL_V64_APP_BUNDLE_UPDATER_EVIDENCE=/tmp/w154-optin/evidence/v64-app-bundle-updater-2026-12-22.json`. Also new default-on: `v64-model-release.test.js` (13 unit tests) + 3 `runtimeManagement` timeout regression tests.
  - The previous 20 gates were all re-run.
- **Sequential**, one test file per `node --test --test-reporter=spec <file>` invocation; all evidence/screenshot env overrides pointed at `/tmp/w154-optin/...`. All inherited `SHALL_*` vars were stripped; only the per-run env overrides were added. After each run: inspect `git status --porcelain -- reports`, then remove untracked report files / `git checkout -- reports`; `git status --porcelain` was empty after every run.
- No real Google/OAuth credentials, owner data, owner ports or installed apps were used (gated loopback test IdP/OAuth provider, temp SQLite, dynamic ports, as authored). Installed owner apps (port 3995 listener PID 8155; Dev app) were left untouched.
- Evidence caveat: most evidence JSONs embed **static branch/baseCommit constants** from the worker that authored the test — not this run's provenance. Only `v64-channel-isolation.json` records live provenance: `source.branch swarm/v65-optin-r68`, `source.commit 8c239d2c50eeb2d14211b841b4cf3dabbbdf8d72`, `trackedDirty false`. All evidence files were freshly written during this run (2026-12-22 06:36–06:41Z).
- Artefacts: `/tmp/w154-optin/logs` (25 logs), `/tmp/w154-optin/evidence` (21 opt-in JSON + 1 app-bundle-updater JSON from the default suite), `/tmp/w154-optin/screenshots` (141 files) and `/tmp/w154-optin/repeats` (shares repeats) — **not committed**. The report JSON carries captured counts/highlights; full per-run command + env strings are in `optInRuns[]`.

### Exact command pattern

```bash
# representative opt-in gate (all 23 exact command+env strings are in optInRuns[])
SHALL_V64_SWITCH_E2E=1 \
SHALL_V64_SWITCH_E2E_EVIDENCE=/tmp/w154-optin/evidence/v64-switch-live-e2e-2026-12-22.json \
SHALL_V64_SWITCH_E2E_SCREENSHOT_DIR=/tmp/w154-optin/screenshots/switch \
node --test --test-reporter=spec apps/local-runtime/test/v64-switch-live-e2e.test.js

# new provider UI gate
SHALL_V64_PROVIDER_UI_E2E=1 \
SHALL_V64_PROVIDER_UI_E2E_EVIDENCE=/tmp/w154-optin/evidence/v64-provider-ui-live-e2e-2026-12-22.json \
SHALL_V64_PROVIDER_UI_E2E_SCREENSHOT_DIR=/tmp/w154-optin/screenshots/provider-ui \
node --test --test-reporter=spec apps/local-runtime/test/v64-provider-ui-live-e2e.test.js

# new model release live gate (qwen2.5:0.5b installed + not resident first)
SHALL_V64_MODEL_RELEASE_E2E=1 \
SHALL_V64_MODEL_RELEASE_E2E_EVIDENCE=/tmp/w154-optin/evidence/v64-model-release-live-e2e-2026-12-22.json \
node --test --test-reporter=spec apps/local-runtime/test/v64-model-release-live-e2e.test.js

# goals-lifecycle uses names WITHOUT the extra _E2E on the path vars (see §6)
SHALL_V65_GOALS_LIFECYCLE_E2E=1 \
SHALL_V65_GOALS_LIFECYCLE_EVIDENCE=/tmp/w154-optin/evidence/v65-goals-lifecycle-e2e-2026-12-22.json \
SHALL_V65_GOALS_LIFECYCLE_SCREENSHOT_DIR=/tmp/w154-optin/screenshots/goals \
node --test --test-reporter=spec apps/local-runtime/test/v65-goals-lifecycle-e2e.test.js

# optional adapter probe
SHALL_V65_PLAYWRIGHT_CORE_PATH="$PWD/node_modules/playwright-core" \
SHALL_V65_PLAYWRIGHT_EXECUTABLE_PATH="$HOME/Library/Caches/ms-playwright/chromium-1260/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing" \
node --test --test-reporter=spec '--test-name-pattern=playwright live probe' \
  packages/shall-plugins/test/v65-local-adapters.test.js

# baseline (all opt-in SHALL_* stripped; only the path-only evidence override for the default-on updater test)
SHALL_V64_APP_BUNDLE_UPDATER_EVIDENCE=/tmp/w154-optin/evidence/v64-app-bundle-updater-2026-12-22.json \
npm test
```

## 3. Opt-in run results (batch, sequential, at 8c239d2)

| # | Gate | Test file | Result | Wall | Tests → P/F/S | Evidence |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `SHALL_V64_AUTH_UI_E2E=1` | `v64-auth-ui-reload.test.js` | ✅ pass | 3.9s | 11 → 11/0/0 | ok, 10 groups, 4 shots |
| 2 | `SHALL_V64_EMERGENCY_E2E=1` | `v64-emergency-e2e.test.js` | ✅ pass | 5.1s | 1 → 1/0/0 | ok, 17 groups, 6 shots |
| 3 | `SHALL_V64_REPAIR_E2E=1` | `v64-repair-live-e2e.test.js` | ✅ pass | 3.1s | 1 → 1/0/0 | ok, 12 groups, 7 shots |
| 4 | `SHALL_V64_SHARES_E2E=1` | `v64-shares-live-e2e.test.js` | ✅ pass | 2.6s | 1 → 1/0/0 | ok, 17 groups, 5 shots |
| 5 | `SHALL_V64_MYSHARES_E2E=1` | `v64-myshares-live-e2e.test.js` | ✅ pass | 6.6s | 1 → 1/0/0 | ok, 14 groups, 6 shots |
| 6 | `SHALL_V64_MIGRATION_E2E=1` | `v64-owner-migration-live-e2e.test.js` | ✅ pass | 5.1s | 1 → 1/0/0 | ok, 11 groups, 9 shots |
| 7 | `SHALL_V64_UPDATES_E2E=1` | `v64-updates-apply-e2e.test.js` | ✅ pass | 5.6s | 3 → 3/0/0 | ok, 10 groups, 9 shots |
| 8 | `SHALL_V65_CONNECTIONS_E2E=1` | `v65-connections-live-e2e.test.js` | ✅ pass | 4.5s | 1 → 1/0/0 | ok, 16 groups, 7 shots |
| 9 | `SHALL_V65_LIVE_UI_E2E=1` | `v65-live-ui-e2e.test.js` | ✅ pass | 13.8s | 1 → 1/0/0 | ok, 13 groups, 10 shots |
| 10 | `SHALL_V65_ICON_E2E=1` | `v65-icon-live-e2e.test.js` | ✅ pass | 20.1s | 1 → 1/0/0 | ok, 13 groups, 12 shots |
| 11 | `SHALL_V65_QUEUE_E2E=1` | `v65-queue-browser-e2e.test.js` | ✅ pass | 12.5s | 1 → 1/0/0 | ok, 11 groups, 13 shots |
| 12 | `SHALL_V65_GOALS_LIFECYCLE_E2E=1` | `v65-goals-lifecycle-e2e.test.js` | ✅ pass | 2.5s | 1 → 1/0/0 | ok, 9 groups, 3 shots (re-run with corrected env names) |
| 13 | `SHALL_V65_A11Y_E2E=1` | `v65-a11y-matrix.test.js` | ✅ pass | 78.3s | 1 → 1/0/0 | ok, summary 28/28, 19 shots |
| 14 | `SHALL_V64_SWITCH_E2E=1` | `v64-switch-live-e2e.test.js` | ✅ pass | 17.4s | 2 → 2/0/0 | ok, 13 groups, 5 shots |
| 15 | `SHALL_V64_RESOURCE_CLAIMS_E2E=1` | `v64-resource-claims-e2e.test.js` | ✅ pass | 5.5s | 1 → 1/0/0 | ok, 0 shots |
| 16 | `SHALL_V64_CAPTURE_E2E=1` | `v64-capture-live-e2e.test.js` | ✅ pass | 7.5s | 1 → 1/0/0 | ok, 23 groups, 11 shots |
| 17 | `SHALL_V64_APP_BUNDLE_E2E=1` | `v64-app-bundle-update-e2e.test.js` | ✅ pass | 2.2s | 1 → 1/0/0 | ok, refusal `unsupported_app_bundle`, 0 shots |
| 18 | `SHALL_V64_SIMNAME_E2E=1` | `v64-simname-isolation.test.js` | ✅ pass | 4.9s | 10 → 10/0/0 | written (no ok field), 11 groups, 6 shots |
| 19 | `SHALL_V64_CHANNEL_ISOLATION=1` | `v64-channel-isolation.test.js` | ✅ pass | 61.5s | 3 → 3/0/0 | verdict `pass`, live provenance, 0 shots |
| 20 | `SHALL_V64_COLD_GUI=1` | `v64-stable-package-cold.test.js` | ✅ pass | 28.4s | 2 → 2/0/0 | log only (0 evidence JSON) |
| 21 | `SHALL_V64_PROVIDER_UI_E2E=1` | `v64-provider-ui-live-e2e.test.js` | ✅ pass | 5.5s | 1 → 1/0/0 | ok, 9 groups, 9 shots |
| 22 | `SHALL_V64_MODEL_RELEASE_E2E=1` | `v64-model-release-live-e2e.test.js` | ✅ pass | 17.6s | 1 → 1/0/0 | status `passed`, ok, 0 shots (n/a) |
| 23 | `SHALL_V65_PLAYWRIGHT_CORE_PATH + SHALL_V65_PLAYWRIGHT_EXECUTABLE_PATH` (optional) | `v65-local-adapters.test.js` | ✅ pass | 1.3s | 1 → 1/0/0 | log only (0 evidence JSON) |

**Totals:** 23 runs, **23 pass, 0 fail**; 48 tests, **48 pass, 0 fail, 0 skipped**; **315.5s** summed runner wall (316.0s sweep runner incl. overhead) / 314,636.9ms summed Node-reported test duration; 141 screenshot files; 21 opt-in evidence JSON files; 4 report files written by the goals-lifecycle env-name first attempt and restored (0 remaining); `git status --porcelain` empty after every run.

### Key evidence outputs (per gate, condensed; full JSON in the report)

- **auth-ui-reload** — 11/11 tests pass (10 always-on A08 VM/static + 1 live Chromium two-account IdP E2E); 10 evidence groups; 4 shots. ownerA pageErrors 0; only the expected `423 GET /api/v1/prompts` console entry; otherB clean; **`expectedReloadAborts []` this run** (no tolerated reload abort observed). Revoking the other session leaves it `401 session/revoked`.
- **emergency** — 17 check groups; 6 shots. 7 emergency controls with scope matrix; mobile 390 `innerWidth 390 == docScrollWidth 390`; `zeroPageErrors true`.
- **repair** — 12 check groups; 7 shots. Preview `needsConfirmation 5` + `manual 1`; stale → **409 `repair/plan-stale`**; apply **200 `applied` `verified true`** (5 actions, 4 backup copies, no mutations remain); owner SQLite DB + WAL **byte-identical** (65 migrations); log archive **5,244,928 B** with matching digest; fresh files/notes/credentials/backups unchanged.
- **shares** — 17 check groups; 5 shots. Duplicate share → **409 `shares/already-exists`**; owner console recorded the tolerated background `GET /api/v1/plugins/adapters/status net::ERR_ABORTED` abort; recipient clean.
- **myshares** — 14 check groups; 6 shots. Owner tolerated background adapters-status abort; recipient expected 403s on non-shared optional reads; pageErrors 0 for both; no `/shares/mine` failures.
- **migration** — 11 check groups; 9 shots. `consoleErrorCount 0`, `pageErrorCount 0`, no requestFailures.
- **updates** — 3 tests (2 unit + 1 live); 10 check groups; 9 shots. Preview `1.1.0` (candidate `1.1.0-d080c5552ada`); apply 200 `dataPreserved true`; rollback; final installed 1.1.0; `ownerDataSha256Unchanged true`; browser consoleErrors/pageErrors/requestFailures 0.
- **connections** — 16 check groups; 7 shots. 9 provider cards; 3 expected callback-page console entries (400 wrong state, 403 denied, 409 replayed), consoleErrorsNonExpected 0; pageErrors 0, requestFailures 0; replay 409 `attempt_replayed`; denied 403 `authorization_denied`; wrongState 400 `state_mismatch`.
- **live-ui** — 13 check groups; 10 shots. Mobile 390 no horizontal overflow (`innerWidth 390 == docScrollWidth 390`).
- **icon** — 13 check groups; 12 shots. All 40 `/plugin-icons/*.svg` 200, total **44,722 B**, all sha256 match; mobile 390 all 40 cards bundled, no overflow.
- **queue** — 11 check groups; 13 shots. Two expected 409 console entries (queue revision conflict, lane busy), consoleErrorsNonConflict 0; pageErrors 0, requestFailures 0.
- **goals-lifecycle** — 9 check groups; 3 shots (re-run with corrected env names; see §6). 6 goal route mutations all 200 (activate, transition, meet-checkpoint, complete, archive, restore); pageErrors/consoleErrors/requestFailures 0.
- **a11y** — **28/28** combinations (7 viewports × light/dark × en/ar); 524 Tab stops checked; **1140 contrast text nodes, 0 failures**; 56 modal dialogs; 28 Tools picker; 28 share tablist; 19 screenshots; all summary flags true.
- **switch** — 1 always-on A07 static contract + 1 live Chromium E2E pass; 13 check groups; 5 shots. 3 redirect chains; `navigationAborts []`; main-frame paths only `/v3`; mainPage and simultaneousAPage pageErrors 0.
- **resource-claims** — evidence ok true. Flag off: maxActive 4. Flag on real host facts at 06:38:11Z (load avg **7.85**, memory pressure **normal**, thermal **nominal**, battery 100% on AC, swap 9,966,977,024 / 10,737,418,240 = **92.82%**) → **effectiveConcurrency 1** (configured 4, profileCap 1, cpuShareCap 5); live tighten to `battery_saver`: capBefore 1 → capAfter 1 (`capWasLowered false`); `processKillCallsObserved 0`; no model-unload/indexing-deferral consumer exists at this base (not observed).
- **capture** — 23 check groups; 11 shots; `defectsFound []`. Audit sink 26 rows (9 actions), `noPathOrDigest true`.
- **app-bundle-update** — 1 characterization test pass; evidence ok true. Verdict: **SAFETY GUARD — app-bundle updates are refused `unsupported_app_bundle` before consent/mutation; ad-hoc signature preserved; `signedAppBundleUpdater false`** (D08 is still not a real app-bundle updater).
- **simname** — 10/10 tests pass (9 always-on + 1 live Chromium E2E); 11 check groups; 6 shots; evidence JSON has no top-level `ok` field (written after all assertions).
- **channel-isolation** — 2 always-on contract tests + 1 live packaged-app E2E pass; verdict **`pass`**; live provenance `source.branch swarm/v65-optin-r68`, `source.commit 8c239d2c50eeb2d14211b841b4cf3dabbbdf8d72`, `trackedDirty false`. Staged Stable + Development launched via LaunchServices on temp ports **51096 / 51097** (`launchToBothHealthyMs 1094`); owner port 3995 listener PID **8155** untouched before/after; both quit cleanly and restarted independently.
- **cold-gui** — 1 always-on launcher test + 1 live packaged GUI test pass; log only (0 evidence JSON).
- **provider-ui (new)** — 9 check groups; 9 shots. Two org-owner Chromium contexts A/B with separate sessions; A connects **Provider Account A-One**, adds A-Two, Make default (200), disconnects A-Two (credential removed from A's vault), restores A-One default (200); B isolated and connects B-One; A after B sees only its own 2 history rows (`aStatusConnectedCount 1`); Installed-tab non-owner note shown with 0 Create plugin controls and 0 denied owner-only requests; 18 secret values checked, 0 leaks; both contexts console `allZero` (0 consoleErrors / pageErrors / serverErrors / requestFailures); 3 real PKCE token exchanges.
- **model-release-live (new)** — evidence `status passed`, `ok true`. Preflight: `qwen2.5:0.5b` installed, not running, `/api/ps []`; host thermal nominal, memory pressure normal, load average 7.22. Load via `POST /api/v1/runtime/ollama/load` 200 done (`routeDefaultContextWindowObserved 4096`, keepAlive `10m`); before idle advance `idleMs 6000` with `releaseIdleModelIds []`; injected-clock advance **660000 ms** (expected idle 666000 ms) → `releaseIdleModelIds ['qwen2.5:0.5b']`, `unloadModel('qwen2.5:0.5b')` only; postUnload `/api/ps []`, `targetStillInstalled true`; cleanup `unloadOk true`, `targetStillListedAfterCleanup false`, `psModelNamesAfter []`, `tempDirRemoved true`, `envRestored true`, `dbClosed true`. External `/api/ps` re-check after the whole sweep: `[]`; `/api/tags` still lists 4 installed models.
- **playwright-probe** — real Chromium via plugin adapter: 1 test pass, 1.3s; log only.

## 4. Baseline default full suite (`npm test`, no opt-in env)

| Metric | Value |
| --- | --- |
| Exit code | **0** |
| Duration | 89.8s wall (06:40:53.9Z → 06:42:23.8Z UTC); summed workspace `duration_ms` 88,582.3 |
| Workspaces run | 26 |
| Tests | **1877** |
| Pass | **1853** |
| Fail | **0** |
| Skipped | **24** |
| Cancelled / todo | 0 / 0 |

At `fdfd528` r65 had 1849 tests / 1827 pass / 0 fail / 22 skipped. Now: **1877 / 1853 / 0 / 24** (+28 tests, +26 pass, +2 skipped): 10 app-bundle-updater + 13 model-release unit + 3 runtimeManagement timeout regression tests = 26 new passes, and 2 new opt-in live gates (provider-ui, model-release-live) = +2 skips.

Skipped 24 = **22 opt-in env-gated E2E tests** (all 22 run and passed in the sweep) + `vendor/cezar` submodule uninitialized + optional playwright adapter probe (env not set in baseline). Per-workspace counts are in the report JSON `defaultFullSuite.perWorkspace` (largest: `@shall/local-runtime` 925 tests / 903 pass / 22 skipped; `@shall/shall-product` 434; `@shall/shall-execute` 89 / 88 pass / 1 skip; `@shall/shall-plugins` 70 / 69 pass / 1 skip).

> **Note:** the default-on `v64-app-bundle-updater.test.js` writes evidence by default on macOS; the baseline was run with the **path-only** override `SHALL_V64_APP_BUNDLE_UPDATER_EVIDENCE=/tmp/w154-optin/evidence/v64-app-bundle-updater-2026-12-22.json` (not a gate). `reports/` stayed untouched; the /tmp evidence file exists (16,982 B).

## 5. Repeats — shares gate

`SHALL_V64_SHARES_E2E=1` was repeated **5 more times** sequentially after the sweep + baseline (fresh screenshot dir + evidence path, `git status` restored after each): **5/5 pass**, 1 test / 1 pass / 0 fail / 0 skipped each, 17 check groups each, 5 screenshots each. Wall: 3.2s, 2.6s, 2.6s, 2.4s, 2.5s. Combined with the batch run: **6/6 pass at `8c239d2`**.

Tolerated background navigation aborts: owner `GET /api/v1/plugins/adapters/status net::ERR_ABORTED` appeared in the batch run and repeats 2–5 (**5/6**), absent in repeat 1; recipient none. Every functional share assertion passed — the w126 `OPTIN-REG-1` tolerance path is exercised and the flake remains unreproduced as a failure.

The w126 queue undo millisecond race (`OPTIN-REG-2`, fixed in c5343c7) is covered by the green default full suite. No isolated 20-run clock loop was repeated.

## 6. Defects and non-defect observations

**No product defect observed at `8c239d2`.** No failing assertion, error, skip or flake in the 23-run sweep; baseline `npm test` exited 0 with 0 failures. No test was weakened and no code/test edit was made. No failure/root-cause entry to report.

Observations:

- **Goals-lifecycle env-name mismatch inherited from the r65 report (report-only issue).** The r65 report listed `SHALL_V65_GOALS_LIFECYCLE_E2E_EVIDENCE` / `SHALL_V65_GOALS_LIFECYCLE_E2E_SCREENSHOT_DIR`. The test only reads `SHALL_V65_GOALS_LIFECYCLE_EVIDENCE` / `SHALL_V65_GOALS_LIFECYCLE_SCREENSHOT_DIR` (no `_E2E` on the path vars). Reusing the r65 strings: the first goals-lifecycle run **still exited 0 / 1 test passed**, but wrote its evidence + 3 screenshots to the default `reports/` paths (4 files). Those were removed / `git checkout -- reports` restored (`git status --porcelain` clean). The gate was then re-run with the exact env names the test reads: **exit 0, 1 pass, 9 check groups, 3 screenshots, evidence in /tmp**. The report run entry and command use the corrected names; r65's env strings for this gate are inaccurate.
- **New gates since r65:** inventory grew 21 matches → 23 matches (22 gates + 1 keep-temp flag). New: `SHALL_V64_PROVIDER_UI_E2E` (1 live test, 9 groups, 9 shots, console allZero, 18 secrets checked 0 leaks) and `SHALL_V64_MODEL_RELEASE_E2E` (1 live test, status passed; qwen2.5:0.5b only; cleanup verified). `v64-app-bundle-updater.test.js` (10 tests) is default-on, not an opt-in gate.
- **Model-release-live safety:** qwen2.5:0.5b was installed and not resident before the gate (`/api/ps []`); host thermal nominal, memory pressure normal, load average 7.22. The test loaded only that model via the real load route (200, default context 4096, keepAlive 10m), advanced the injected scheduler clock +6s then +660s, and observed the real evaluator request + adapter unload only that model. After the gate `/api/ps []`, `/api/tags` still lists 4 installed models (`targetStillInstalled true`); cleanup `unloadOk true`, `psModelNamesAfter []`, `tempDirRemoved true`, `envRestored true`. External `/api/ps` re-check after the whole sweep: `[]`. No other model touched; no pull/remove; loopback only.
- **Shares repeats:** 5/5 pass; the owner tolerated adapters-status abort appears in the batch and repeats 2–5 (5/6). No functional flake.
- **Default suite new default writer:** the new always-on app-bundle-updater test writes `reports/evidence/v64-app-bundle-updater-2026-12-22.json` by default; redirected with `SHALL_V64_APP_BUNDLE_UPDATER_EVIDENCE` to /tmp for the baseline. `git status --porcelain` empty after the suite.
- **Channel isolation provenance:** only this evidence records live provenance (branch `swarm/v65-optin-r68`, commit `8c239d2…`, trackedDirty false). Owner 3995 listener PID 8155 untouched; temp ports 51096/51097.
- **Resource-claims host facts:** load avg 7.85, memory pressure normal, thermal nominal, swap 92.82% → effectiveConcurrency 1; live tightening capBefore 1 → capAfter 1; no model-unload/indexing-deferral consumer at this base.
- **Auth reload diagnostics:** `expectedReloadAborts []` this run (no tolerated reload abort observed).

## 7. Limits

- Single sequential run per gate at `8c239d2` (23 runs: 22 opt-in gates + optional playwright probe); only shares got 5 extra sequential repeats. New gates were not repeated.
- Most evidence JSONs' `branch`/`baseCommit` fields are static constants from the authoring worker, not live provenance; only channel isolation records live provenance. All files were produced at worktree HEAD `8c239d2`.
- Cold GUI and channel isolation launch real AppKit apps via LaunchServices (foreground). Both passed and quit cleanly; no staged test hosts remained. Installed owner apps were not touched.
- a11y matrix is automated headless Chromium only (no VoiceOver/screen-reader, physical device, WKWebView, or WCAG-conformance claim).
- Real Google accounts / external SaaS / owner data were not used; loopback test IdP/OAuth and temp SQLite only.
- Resource-claims E2E reads point-in-time real host facts and asserts cap derivation, not fixed magnitudes. No model unload or indexing-deferral consumer exists at this base.
- model-release-live: single live run against local Ollama loopback (`127.0.0.1:11434`). Only the pre-installed `qwen2.5:0.5b` was loaded and unloaded; idle time was compressed by injecting `scheduler.now` (+6s then +660s) rather than waiting 10 real minutes. No pull/download/install/delete/external network.
- provider-ui: headless Chromium 1440×900; loopback auth IdP + OAuth provider; injected per-account memory vault seam (not macOS Keychain); same-browser-profile account switching and shared-workspace browser behavior not exercised.
- Default suite duration 89.8s / sweep 315.5s summed runner wall are single observations while other workers were active.
- Logs/evidence/screenshots live under `/tmp/w154-optin` (not committed). This report JSON and handoff are the only committed artifacts. `node_modules/` is present in this worktree (gitignored, from `npm ci`).
- Timeline IDs from the assignment: `tree-4f4d64d567ae884a`, task `v65-optin-r68` (no timeline tool at this delegation depth).

## 8. Session state / next action

- Worktree `.worktrees/worker-154-optin-r68`, branch `swarm/v65-optin-r68`: base `8c239d2` → commit adding only this report JSON + handoff.
- Sweep complete and green; nothing further is pending in this workstream. The integrator may review/merge the branch.
- No product-authorization regression was found at `8c239d2`.
