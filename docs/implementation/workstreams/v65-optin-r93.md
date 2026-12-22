# V6.5 opt-in acceptance E2E regression sweep at 3e6e867 (round 93)

**Status:** ALL GREEN — 27/27 opt-in env-gated single-var E2E gates (including `SHALL_V65_DRAFT_LIVE_E2E`, `SHALL_V65_REAL_MODEL_QUEUE_E2E`, `SHALL_V64_RESTART_RECOVERY_E2E`, `SHALL_V64_BUNDLE_UI_E2E` and `SHALL_V64_MODEL_RELEASE_E2E`) plus the optional playwright adapter probe pass on one sequential sweep at `3e6e867` (28/28 runs, 65/65 node tests, 0 fail, 0 skipped); default full `npm test` exit 0 (1975 tests / 1946 pass / 0 fail / 29 skipped, 26 workspaces). Gate inventory **unchanged since r83**: 29 `=== '1'` matches = 28 unique vars = **27 single-var gates** + 1 non-gate keep-temp flag (`SHALL_V64_CHANNEL_ISOLATION_KEEP`). Range `d26b9c2..3e6e867` is 14 commits: w197 U05 native multi-window (`packaging/macos/native/ShallHost.swift` +449/−29 and the NEW always-on `apps/local-runtime/test/v64-multiwindow.test.js`, 8 tests), w198/w199 final DMG evidence and round-92 register reconciliation; **no opt-in gate or opt-in test changed**. All evidence/screenshot writes went to `/tmp/w200-optin` only — 0 report writes, no restore needed. No code/test edits.
**Worker:** w200-optin-r93 · **Branch:** `swarm/v65-optin-r93` · **Base:** `3e6e8671a9f3709578f82d1e369dfd3311a61687` (`docs(v64): point D01 at w199 DMG and note sweep tip delta`)
**Worktree:** `.worktrees/worker-200-optin-r93` · **Timeline:** tree `tree-4f4d64d567ae884a` · task `v65-optin-r93`
**As of:** 2026-12-22 12:18 UTC (16:18 Asia/Dubai)
**Machine-readable report:** `reports/evidence/v65-optin-r93-2026-12-22.json` (per-run command, env, duration, counts, evidence metadata, evidence digest and highlights)

> **Headline:** every gate that passed at r83 (`d26b9c2`) still passes at `3e6e867` — 28/28 runs, 65/65 node tests, 0 fail, 0 skipped, summed runner wall 407.3s (runner window 416.1s) — and the default suite grew **+8 tests / +8 pass / +0 fail / +0 skipped** vs r83 (1967/1938/0/29 → 1975/1946/0/29), all from the new always-on multi-window test file in `@shall/local-runtime`, including the real `swiftc` typecheck of `ShallHost.swift` (passed, not skipped). Previous-vs-current evidence comparison: **27 shared evidence JSONs → 3,124 boolean leaves, 6 flips**, all `battery.charging true → false` host-state booleans (battery still 100% on AC); 0 flips in test/assertion booleans, check-group and screenshot counts identical. No migration added in range (head remains `0066_v64_template_ownership`).
>
> **Note:** host load at preflight 9.15 / memory warning (code 2) / thermal nominal, then 13.31 / warning / nominal after the sweep and 15.5 / warning / fair after the suite; **0 other `node --test` processes at preflight**. No run failed. Both model gates proceeded under their own guards (memory warning + thermal nominal/fair is not critical; target `qwen2.5:0.5b` was installed and not resident): model-release-live preflight 12:14:18.884Z thermal nominal / memory warning / load 10.78; real-model-queue preflight 12:15:11.619Z thermal nominal / memory warning / load 13.84. Both unloaded only `qwen2.5:0.5b` and cleaned up; `/api/ps` was `[]` at preflight, after every one of the 28 runs, after sweep and after suite; `/api/tags` was 4 at all times. Owner port 3995 listener PID **59006** unchanged at all snapshots and after every run. No product defect observed.

## 1. Scope files

Only these two files are new (no code/test edits, no other docs):

| File | Change |
| --- | --- |
| `reports/evidence/v65-optin-r93-2026-12-22.json` | New machine-readable report: environment, host snapshots, method, gate inventory, per-run order/command/env/exitCode/duration/node counts/evidence metadata/evidence digest/highlights, key-gate summaries, totals, default full suite, repeats (probe-plan / interrupted-run notes), observations, evidence comparison vs r83 and limits. |
| `docs/implementation/workstreams/v65-optin-r93.md` | This handoff. |

`npm ci --no-audit --no-fund` created `node_modules/` in this worktree (gitignored; 65 packages, 806ms). No manifest, lockfile or other file changed. `git status --porcelain` was empty before the sweep, after the sweep and after the default suite — until the two scoped files were added. No merge, no push, no `main` edit.

## 2. Environment and method

- `darwin arm64`, macOS 27.0.1 (26A434); `node v24.15.0`; `npm 11.12.1`; **`playwright-core 1.66.1`** from the root dependency installed in this worktree via `npm ci`; Chromium `161.0.8219.4` (`~/Library/Caches/ms-playwright/chromium-1260/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`).
- Gate inventory: `grep -rhoE "process\.env\.[A-Z0-9_]+ *=== *'1'" apps/local-runtime/test packages/*/test` → **29 matches = 28 unique vars = 27 single-var `SHALL_V64_*`/`SHALL_V65_*` E2E gates + 1 non-gate keep-temp option (`SHALL_V64_CHANNEL_ISOLATION_KEEP`)**, plus the optional two-var playwright adapter probe (path vars, not `=== '1'` gates). **UNCHANGED since r83** — no opt-in gate added or removed in `d26b9c2..3e6e867`. All 27 gates and the probe were re-run at `3e6e867`. All 75 env keys in the 28-run plan were checked against the current sources before the sweep (0 missing); the 27 gate vars match the inventory exactly (0 missing from plan, 0 extra).
- Range `d26b9c2..3e6e867`: **14 commits**. w197 U05 native multi-project windows: `packaging/macos/native/ShallHost.swift` (+449/−29) and the NEW always-on `apps/local-runtime/test/v64-multiwindow.test.js` (405 lines; 8 tests = 7 source-contract + 1 optional `swiftc` typecheck, no opt-in env); its handoff/evidence; w198/w199 final DMG/Stable/Development evidence; round-92 register/gap-review reconciliations; round-83 opt-in report/handoff merge. Test-file diff over the range: only the new always-on `v64-multiwindow.test.js`; no opt-in test file changed; no other product code change than `ShallHost.swift`. No migration added (head `0066_v64_template_ownership`).
- **Sequential**, one test file per `node --test --test-reporter=spec <file>` invocation (optional probe with `--test-name-pattern=playwright live probe`); all evidence/screenshot env overrides pointed at `/tmp/w200-optin` (see report for exact strings). All inherited `SHALL_*` vars were stripped; only the per-run env overrides were added. After each run: `git status --porcelain -- reports` was empty after every one of the 28 runs (0 report writes, 0 restore actions, 0 dirty after restore); `/api/ps`, `/api/tags`, owner port 3995 listener PID, load average were also re-checked and recorded per run. Full `git status --porcelain` was empty after the sweep and after the default suite.
- No real Google/OAuth credentials, owner data, owner ports or installed apps were used (gated loopback test IdP/OAuth provider, temp SQLite, dynamic ports, as authored). Installed owner app (port 3995 listener PID 59006) was left untouched; channel-isolation used temp ports **63630/63631** and verified owner PID 59006 unchanged.
- Evidence caveat: most evidence JSONs embed **static branch/baseCommit constants** from the worker that authored the test — not this run's provenance (the real-model queue evidence embeds `swarm/v65-real-model-queue` / `edd7686`; draft-live embeds `swarm/v65-draft-live` / `bd57847`). Only `v64-channel-isolation.json` records live provenance: `source.branch swarm/v65-optin-r93`, `source.commit 3e6e8671a9f3709578f82d1e369dfd3311a61687`, `trackedDirty false`. All 27 evidence JSONs were freshly written during this sweep / the default suite (26 opt-in write during the sweep + app-bundle-updater during the default suite).
- Artefacts: `/tmp/w200-optin/logs` (29 logs: 28 sweep logs + the default-suite log), `/tmp/w200-optin/evidence` (26 opt-in JSON + 1 app-bundle-updater JSON from the default suite), `/tmp/w200-optin/screenshots` (174 files) — **not committed**. The report JSON carries per-run command/env strings plus counts and highlights.
- Host snapshots (`hostSnapshots` in the report): preflight 12:08:20.077Z load 9.15 / memory warning (code 2) / thermal nominal / swap 15,480,064,573.44 of 17,179,869,184 (90.11%), 0 other `node --test` processes; after sweep 12:15:20.961Z load 13.31 / memory warning (code 2) / thermal nominal; after suite 12:17:30.399Z load 15.5 / memory warning (code 2) / thermal fair. `/api/ps` was `[]` and `/api/tags` listed 4 installed models at all snapshots (`qwen2.5:0.5b` installed); owner port 3995 listener PID 59006 unchanged at all snapshots and per run.

### Exact command pattern

```bash
# representative opt-in gate (all 28 exact command+env strings are in report optInRuns[])
SHALL_V64_AUTH_UI_E2E=1 \
SHALL_V64_AUTH_UI_E2E_EVIDENCE=/tmp/w200-optin/evidence/v64-auth-ui-reload-live-e2e-2026-12-22.json \
SHALL_V64_AUTH_UI_E2E_SCREENSHOT_DIR=/tmp/w200-optin/screenshots/auth-ui-reload \
node --test --test-reporter=spec apps/local-runtime/test/v64-auth-ui-reload.test.js

# real-model queue/Goals gate (27th recorded run)
SHALL_V65_REAL_MODEL_QUEUE_E2E=1 \
SHALL_V65_REAL_MODEL_QUEUE_E2E_EVIDENCE=/tmp/w200-optin/evidence/v65-real-model-queue-e2e-2026-12-22.json \
node --test --test-reporter=spec apps/local-runtime/test/v65-real-model-queue-e2e.test.js

# draft live gate (26th run)
SHALL_V65_DRAFT_LIVE_E2E=1 \
SHALL_V65_DRAFT_LIVE_E2E_EVIDENCE=/tmp/w200-optin/evidence/v65-draft-live-e2e-2026-12-22.json \
SHALL_V65_DRAFT_LIVE_E2E_SCREENSHOT_DIR=/tmp/w200-optin/screenshots/draft-live \
node --test --test-reporter=spec apps/local-runtime/test/v65-draft-live-e2e.test.js

# restart recovery (combined real-process restart recovery; no screenshot env)
SHALL_V64_RESTART_RECOVERY_E2E=1 \
SHALL_V64_RESTART_RECOVERY_EVIDENCE=/tmp/w200-optin/evidence/v64-restart-recovery-2026-12-22.json \
node --test --test-reporter=spec apps/local-runtime/test/v64-restart-recovery.test.js

# gates whose evidence/screenshot env names do NOT carry the _E2E suffix (see report optInRuns[].env)
SHALL_V65_GOALS_LIFECYCLE_E2E=1 \
SHALL_V65_GOALS_LIFECYCLE_EVIDENCE=/tmp/w200-optin/evidence/v65-goals-lifecycle-e2e-2026-12-22.json \
SHALL_V65_GOALS_LIFECYCLE_SCREENSHOT_DIR=/tmp/w200-optin/screenshots/goals \
node --test --test-reporter=spec apps/local-runtime/test/v65-goals-lifecycle-e2e.test.js

SHALL_V65_LIVE_UI_E2E=1 \
SHALL_V65_E2E_EVIDENCE=/tmp/w200-optin/evidence/v65-live-ui-e2e-2026-12-22.json \
SHALL_V65_E2E_SCREENSHOT_DIR=/tmp/w200-optin/screenshots/live-ui \
node --test --test-reporter=spec apps/local-runtime/test/v65-live-ui-e2e.test.js

SHALL_V65_A11Y_E2E=1 \
SHALL_V65_A11Y_EVIDENCE=/tmp/w200-optin/evidence/v65-a11y-matrix-2026-12-22.json \
SHALL_V65_A11Y_SCREENSHOT_DIR=/tmp/w200-optin/screenshots/a11y \
node --test --test-reporter=spec apps/local-runtime/test/v65-a11y-matrix.test.js

# model release live gate (qwen2.5:0.5b installed + not resident first)
SHALL_V64_MODEL_RELEASE_E2E=1 \
SHALL_V64_MODEL_RELEASE_E2E_EVIDENCE=/tmp/w200-optin/evidence/v64-model-release-live-e2e-2026-12-22.json \
node --test --test-reporter=spec apps/local-runtime/test/v64-model-release-live-e2e.test.js

# optional adapter probe (28th recorded run, exact --test-name-pattern filter)
SHALL_V65_PLAYWRIGHT_CORE_PATH="$PWD/node_modules/playwright-core" \
SHALL_V65_PLAYWRIGHT_EXECUTABLE_PATH="$HOME/Library/Caches/ms-playwright/chromium-1260/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing" \
node --test --test-reporter=spec '--test-name-pattern=playwright live probe' \
  packages/shall-plugins/test/v65-local-adapters.test.js

# baseline (all opt-in SHALL_* stripped; only the path-only evidence override for the default-on updater test)
SHALL_V64_APP_BUNDLE_UPDATER_EVIDENCE=/tmp/w200-optin/evidence/v64-app-bundle-updater-2026-12-22.json \
npm test
```

## 3. Opt-in run results (batch, sequential, at 3e6e867)

| # | Gate | Test file | Result | Wall | Tests → P/F/S | Evidence |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `SHALL_V64_AUTH_UI_E2E=1` | `v64-auth-ui-reload.test.js` | ✅ pass | 3.6s | 11 → 11/0/0 | ok, 10 groups, 4 shots |
| 2 | `SHALL_V64_EMERGENCY_E2E=1` | `v64-emergency-e2e.test.js` | ✅ pass | 4.9s | 1 → 1/0/0 | ok, 17 groups, 6 shots |
| 3 | `SHALL_V64_REPAIR_E2E=1` | `v64-repair-live-e2e.test.js` | ✅ pass | 3s | 1 → 1/0/0 | ok, 12 groups, 7 shots |
| 4 | `SHALL_V64_SHARES_E2E=1` | `v64-shares-live-e2e.test.js` | ✅ pass | 2.8s | 1 → 1/0/0 | ok, 17 groups, 5 shots |
| 5 | `SHALL_V64_MYSHARES_E2E=1` | `v64-myshares-live-e2e.test.js` | ✅ pass | 6.3s | 1 → 1/0/0 | ok, 14 groups, 6 shots |
| 6 | `SHALL_V64_MIGRATION_E2E=1` | `v64-owner-migration-live-e2e.test.js` | ✅ pass | 5.4s | 1 → 1/0/0 | ok, 11 groups, 9 shots |
| 7 | `SHALL_V64_UPDATES_E2E=1` | `v64-updates-apply-e2e.test.js` | ✅ pass | 6.2s | 3 → 3/0/0 | ok, 10 groups, 9 shots |
| 8 | `SHALL_V65_CONNECTIONS_E2E=1` | `v65-connections-live-e2e.test.js` | ✅ pass | 4.3s | 1 → 1/0/0 | ok, 16 groups, 7 shots |
| 9 | `SHALL_V65_LIVE_UI_E2E=1` | `v65-live-ui-e2e.test.js` | ✅ pass | 13.2s | 1 → 1/0/0 | ok, 13 groups, 10 shots |
| 10 | `SHALL_V65_ICON_E2E=1` | `v65-icon-live-e2e.test.js` | ✅ pass | 20.4s | 1 → 1/0/0 | ok, 13 groups, 12 shots |
| 11 | `SHALL_V65_QUEUE_E2E=1` | `v65-queue-browser-e2e.test.js` | ✅ pass | 12.3s | 1 → 1/0/0 | ok, 11 groups, 13 shots |
| 12 | `SHALL_V65_GOALS_LIFECYCLE_E2E=1` | `v65-goals-lifecycle-e2e.test.js` | ✅ pass | 3.1s | 1 → 1/0/0 | ok, 9 groups, 3 shots |
| 13 | `SHALL_V65_A11Y_E2E=1` | `v65-a11y-matrix.test.js` | ✅ pass | 79.8s | 1 → 1/0/0 | ok, summary 28/28, 19 shots |
| 14 | `SHALL_V64_SWITCH_E2E=1` | `v64-switch-live-e2e.test.js` | ✅ pass | 17.8s | 2 → 2/0/0 | ok, 13 groups, 5 shots |
| 15 | `SHALL_V64_RESOURCE_CLAIMS_E2E=1` | `v64-resource-claims-e2e.test.js` | ✅ pass | 5.5s | 1 → 1/0/0 | ok, 0 shots |
| 16 | `SHALL_V64_CAPTURE_E2E=1` | `v64-capture-live-e2e.test.js` | ✅ pass | 7.4s | 1 → 1/0/0 | ok, 23 groups, 11 shots |
| 17 | `SHALL_V64_OUTBOX_E2E=1` | `v64-outbox-live-e2e.test.js` | ✅ pass | 41.4s | 1 → 1/0/0 | ok, 9 groups, 8 shots |
| 18 | `SHALL_V64_APP_BUNDLE_E2E=1` | `v64-app-bundle-update-e2e.test.js` | ✅ pass | 2.7s | 1 → 1/0/0 | ok, safety-guard verdict, 0 shots |
| 19 | `SHALL_V64_SIMNAME_E2E=1` | `v64-simname-isolation.test.js` | ✅ pass | 5.4s | 10 → 10/0/0 | written (no ok field), 11 groups, 6 shots |
| 20 | `SHALL_V64_CHANNEL_ISOLATION=1` | `v64-channel-isolation.test.js` | ✅ pass | 65.4s | 3 → 3/0/0 | verdict `pass`, live provenance, 0 shots |
| 21 | `SHALL_V64_COLD_GUI=1` | `v64-stable-package-cold.test.js` | ✅ pass | 31.8s | 2 → 2/0/0 | log only (0 evidence JSON) |
| 22 | `SHALL_V64_PROVIDER_UI_E2E=1` | `v64-provider-ui-live-e2e.test.js` | ✅ pass | 6.3s | 1 → 1/0/0 | ok, 9 groups, 9 shots |
| 23 | `SHALL_V64_MODEL_RELEASE_E2E=1` | `v64-model-release-live-e2e.test.js` | ✅ pass | 17.9s | 1 → 1/0/0 | status `passed`, ok, 0 shots (n/a) |
| 24 | `SHALL_V64_BUNDLE_UI_E2E=1` | `v64-bundle-ui.test.js` | ✅ pass | 3s | 12 → 12/0/0 | ok, 3 groups, 2 shots |
| 25 | `SHALL_V64_RESTART_RECOVERY_E2E=1` | `v64-restart-recovery.test.js` | ✅ pass | 11.7s | 2 → 2/0/0 | status `VERIFIED_TEST`, 15 checks, 0 shots |
| 26 | `SHALL_V65_DRAFT_LIVE_E2E=1` | `v65-draft-live-e2e.test.js` | ✅ pass | 19.6s | 1 → 1/0/0 | ok, 20 groups, 23 shots |
| 27 | `SHALL_V65_REAL_MODEL_QUEUE_E2E=1` | `v65-real-model-queue-e2e.test.js` | ✅ pass | 4.6s | 1 → 1/0/0 | status `passed`, ok, 0 shots (n/a) |
| 28 | `SHALL_V65_PLAYWRIGHT_CORE_PATH+SHALL_V65_PLAYWRIGHT_EXECUTABLE_PATH` | `v65-local-adapters.test.js` | ✅ pass | 1.5s | 1 → 1/0/0 | log only (0 evidence JSON) |

**Totals:** 28 recorded runs, **28 pass, 0 fail**; 65 tests, **65 pass, 0 fail, 0 skipped**; **407.3s** summed runner wall (416.1s runner window) / 406,039.4ms summed Node-reported test duration; 166 screenshot files counted as newly written (174 on disk; the difference is the migration counter artifact explained in §5 — evidence-listed screenshots and on-disk count unchanged vs r83) ; 26 opt-in evidence JSON files (+1 app-bundle-updater JSON from the default suite); **0 report writes / 0 restores needed**; `git status --porcelain` empty after the sweep and after the default suite. No repeat runs; one interrupted invocation of order 6 (not recorded) is documented in §5 and excluded from totals.

### Key evidence outputs (per gate, condensed; full JSON and digest in the report)

- **auth-ui-reload** — 11/11 tests pass (10 always-on A08 VM/static + 1 live Chromium two-account IdP E2E); 10 evidence groups; 4 shots.
- **emergency** — 17 check groups; 6 shots.
- **repair** — 12 check groups; 7 shots.
- **shares** — 17 check groups; 5 shots.
- **myshares** — 14 check groups; 6 shots.
- **migration** — 11 check groups; 9 shots.
- **updates** — 3 tests (2 unit + 1 live); 10 check groups; 9 shots.
- **connections** — 16 check groups; 7 shots.
- **live-ui** — 13 check groups; 10 shots.
- **icon** — 13 check groups; 12 shots.
- **queue** — 11 check groups; 13 shots.
- **goals-lifecycle** — 9 check groups; 3 shots.
- **a11y** — **28/28** combinations (7 viewports × light/dark × en/ar); **536 Tab stops**; **1,164 contrast text nodes, 0 failures**; 56 modal dialogs; 28 Tools picker; 28 share tablist; 19 screenshots; all summary flags true; 79.8s wall.
- **switch** — 2/2 tests pass (1 always-on A07 static + 1 live Chromium E2E); 13 check groups; 5 shots.
- **resource-claims** — evidence ok true; flag-off baseline configuredConcurrency 4, observed.maxActive 4, claimsStarted 4; flag-on real host facts sampled **2026-12-22T12:11:33.153Z**: load 7.93, memory pressure warning (code 2), thermal nominal, swap 15,471,675,965.44 / 17,179,869,184, cpuCount 18, battery 100% on AC → `beforeTighten` endpointEffectiveConcurrency 1 (configured 4, profileCap 1, cpuShareCap 5, effectiveCap 1), pressure `constrained` reasonCodes `[memory-warning, swap-used-high, indexing-postponed]`; live tighten to `battery_saver`: capBefore 1 → capAfter 1 (`capWasLowered false`), afterRelease newClaimsStarted 2; processKillCallsObserved 0; modelUnloadObserved false; indexingDeferralObserved false; shutdown abortsAfterStop 1 reason `shutdown`.
- **capture** — 23 check groups; 11 shots.
- **outbox-live** — 9 check groups; 8 shots.
- **app-bundle-update** — 1 characterization test pass; evidence `ok true`, safety-guard verdict; refusalCode `unsupported_app_bundle`.
- **simname** — 10/10 tests pass (9 always-on + 1 live Chromium E2E); 11 check groups; 6 shots; evidence JSON written without a top-level `ok` field.
- **channel-isolation** — 2 always-on contract tests + 1 live packaged-app E2E pass; verdict **`pass`**; live provenance `source.branch swarm/v65-optin-r93`, `source.commit 3e6e8671a9f3709578f82d1e369dfd3311a61687`, `trackedDirty false`; staged Stable + Development built from the current packaging sources (including the changed `ShallHost.swift`) and launched via LaunchServices on temp ports **63630 / 63631** (`launchToBothHealthyMs 1686`); owner port 3995 listener PID **59006** untouched before/after; both quit cleanly and restarted independently; `tempBaseKept false`; 65.4s wall.
- **cold-gui** — 1 always-on launcher test + 1 live packaged GUI test pass; log only (0 evidence JSON); 31.8s wall; builds the Stable staging app + DMG from current packaging sources (including the changed `ShallHost.swift`) and cold-launches via LaunchServices.
- **provider-ui** — 9 check groups; 9 shots.
- **model-release-live** — evidence `status passed`, `ok true`. Preflight at **2026-12-22T12:14:18.884Z**: `qwen2.5:0.5b` installed, not running, `/api/ps []`, 4 tags, otherRunningModels []; host thermal **nominal**, memory pressure **warning (code 2)**, load average **10.78**, battery 100% on AC (charging false) — not critical → proceeded. `postUnload.psModelNames []`, `targetStillInstalled true`; cleanup attempted true, unloadOk true, targetStillListedAfterCleanup false, psModelNamesAfter [], tempDirRemoved true, envRestored true, dbClosed true. Independent `/api/ps` re-check after sweep: `[]`; `/api/tags` still 4 installed models.
- **bundle-ui-live** — 12/12 tests pass (11 always-on D08 UI tests + 1 live Chromium E2E); 3 evidence check groups; 2 shots; evidence ok true. Real `GET /api/v1/updates/status` returns `appBundleSafety {ok false, code unsupported_app_bundle, scope managed_app_tree, reason info_plist, path Contents/Info.plist, target null, requiredCapability signed_app_bundle_updater}`; statusBlockOnOpen blocked with Check disabled, 0 enabled Preview, 0 check/preview/apply POSTs (2 status GETs only); final installedVersion 3.0.0, revision 0, pendingConsent false, candidateTargetWritten false, appSnapshotUnchanged true, ownerDataUnchanged true, consoleErrors/pageErrors/requestFailures 0, serverConsoleMessages 0.
- **restart-recovery-live** — 2/2 tests pass (1 always-on static seam test + 1 opt-in combined real-process E2E); evidence `status VERIFIED_TEST`, 15 checks, 0 shots (n/a); runAt 12:14:40.222Z → completedAt 12:14:43.641Z; 3 real child generations on temp dataDir/SQLite + temp HOME/TMPDIR; `migrationsCount 66` (head `0066_v64_template_ownership`), `tableCount 174`. Graceful SIGTERM: live session survives; locked session stays locked. SIGKILL of a held running prompt → after lease expiry gen3 startup recovery claims **B-next → A-HOLD (attempts 2) → C-high → D2-active**; paused-goal D1 stays waiting with no claim until explicit resume releases **1** (`pausedHeldAcrossRestart true`, `resumeReleased 1`, `stateAfterResume active`). Rows: 7 prompts / 2 goalIds / 2 session rows; `coreCountsUnchanged true`, `duplicates false`, `sqliteIntegrity ok`; `orphanCleanup`: `tempRootRemoved true`, `childProcessesExited 3`, `leftoverMatchingTempDirs 0`.
- **draft-live** — 1/1 test pass in 19.6s; evidence `ok true`, 20 check groups, 23 screenshots; 183-char multi-line draft (exactValue true, storedEqualsTyped true); edit conflict `queue/revision-conflict` (rev 2, composerDraftKept true) → retry rev 3; send-now busy 409 `queue/lane-busy` → 202 `run_next_pending` accepted; delete+undo tombstone → restored; reload composerValueAfterReload true, indexedDBDatabases [], memoryOnly false; live typing probe 91 chars at 25ms cadence; transcript transition Queued → Running → Completed renderedEqualsApiOutput true; no SSE/EventSource/model tokens; console pageErrors 0, requestFailures 0, total console errors only the two intentional 409s. `defectsFound[0]` is the w189 historical defect fixed before this base, not new.
- **real-model-queue** — 1/1 test pass in 4.6s; evidence `status passed`, `ok true`, `LIVE_LOCAL_OLLAMA (loopback only) + REAL DEFAULT runPromptRun WORKER + REAL DurablePromptScheduler + REAL AUTH GATE + GATED LOOPBACK IdP SESSION + TEMP_SQLITE + TEMP_DATA_DIR`. Preflight at 2026-12-22T12:15:11.619Z: `qwen2.5:0.5b` installed true, running false, ps `[]`, 4 tags, otherRunningModels []; host thermal nominal / memory warning (code 2) / load 13.84 / battery 100% charging false (not critical → proceeded). Auth: gated loopback IdP + session cookie; unauthenticated `GET /api/v1/goals` → 401 `auth/not-signed-in`; principal is owner. `POST /models/sync-local` synced 4; scheduler polling observed `queued(attempts 0, active 0) → running(1,1) → completed(1,0)`; idle true. `prompt_runs`: `status completed`, `attempts 1`, `claimedOnce true`, `model qwen2.5:0.5b`, `error null`, `workItemId null`, `outputText "Pong!"` (5 chars, sha256 `3289e67a…`); steps `Queued → Goal dispatch claimed → Prompt received → Context → Classification → Dispatch → Answered`; durationMs 575. Goal `roundGuard {maxRounds 25, roundsUsed 1, remaining 24, exhausted false}`, exactly one `dispatch_claimed` event (round 1, promptRunId `pr_921525f1`); automatic progress after run 0% then explicit test-attested `/evidence` + `/verify` → 100% (criterion 1/1). `ollamaAfterRun ps ["qwen2.5:0.5b"]` (model was really loaded); cleanup attempted true, unloadOk true, targetListedAfterUnload false, psModelNamesAfter [], targetStillInstalled true, installedSetUnchanged true, tempDirRemoved true, envRestored true, dbClosed true, idpClosed true, schedulerStopped true; `defectsFound []`; independent `/api/ps []` after this and every later run.
- **playwright-probe** — real Chromium via plugin adapter: 1 filtered test pass, 1.5s, log only.

## 4. Baseline default full suite (`npm test`, no opt-in env)

| Metric | Value |
| --- | --- |
| Exit code | **0** |
| Duration | 123.4s wall (12:15:22.694Z → 12:17:26.072Z UTC); summed workspace `duration_ms` 121,810.56 |
| Workspaces run | 26 |
| Tests | **1975** |
| Pass | **1946** |
| Fail | **0** |
| Skipped | **29** |
| Cancelled / todo | 0 / 0 |

At r83 (`d26b9c2`) the baseline was 1967 tests / 1938 pass / 0 fail / 29 skipped. Now: **1975 / 1946 / 0 / 29** (+8 tests, +8 pass, +0 fail, +0 skipped). All delta is in `@shall/local-runtime` (1014 → 1022 tests, 987 → 995 pass, 27 → 27 skipped): the new always-on `v64-multiwindow.test.js` (8 tests: 7 source-contract + 1 swiftc typecheck). The other 25 workspaces are unchanged. Skipped 29 = **27 opt-in env-gated E2E tests** (all 27 run and passed in the sweep) + `vendor/cezar` submodule uninitialized + optional playwright adapter probe (env not set in baseline). Verified against the skipped lines in the suite log. Largest workspaces: `@shall/local-runtime` 1022 / 995 pass / 27 skipped; `@shall/shall-product` 435; `@shall/shall-execute` 89 / 88 pass / 1 skip (vendor); `@shall/shall-plugins` 70 / 69 pass / 1 skip (optional probe). Per-workspace counts are in the report JSON `defaultFullSuite.perWorkspace`.

> **Note:** the always-on `v64-app-bundle-updater.test.js` writes evidence by default on macOS; the baseline was run with the **path-only** override `SHALL_V64_APP_BUNDLE_UPDATER_EVIDENCE=/tmp/w200-optin/evidence/v64-app-bundle-updater-2026-12-22.json` (not a gate). `reports/` stayed untouched; the /tmp evidence file exists (16,982 B; ok true, PROTOTYPE verdict); `git status --porcelain` empty after the suite.

## 5. Repeats / runner interruption

No repeat runs were assigned for round 93; one sequential pass per gate plus one default full suite. **One plan correction and one interrupted invocation are recorded:**

- The r83 report `optInRuns` record does not store `argsExtra` separately (the `--test-name-pattern=playwright live probe` filter lives only in its `command` string), so the first generated r93 plan had `argsExtra: []` for the optional probe. This was caught **before the probe ran**: the runner was stopped after recorded order 5, `plan.json` was corrected to add the filter, and the runner restarted, skipping already-recorded orders 1–5 and continuing at order 6. The probe then ran once, filtered (1/1 pass, 1.5s).
- The stop landed while **order 6 (migration)** was in progress, so the first invocation of order 6 was interrupted and **not recorded** (`runs.json` held orders 1–5 only; 8 of its 9 screenshots were already on disk and the completed rerun overwrote all 9 — evidence `startedAt 12:08:48.324Z`, `finishedAt 12:08:53.516Z`). The completed rerun is the recorded order 6 and passed 1/1; its `screenshotsWritten` is 1 because 8 files already existed (`screenshotsTotalInGateDir` 9, `evidence.screenshots` 9). No assertion from the interrupted attempt is used; the gate was not weakened. After the sweep no `node --test` process remained; `/api/ps []` and owner PID 59006 after every recorded run. The summed `screenshotsWritten` 166 vs r83 174 is entirely this counter artifact (migration 9→1); on-disk screenshots are 174 and evidence-listed screenshot counts match r83.

## 6. Defects and non-defect observations

**No new product defect observed at `3e6e867`.** No failing assertion, error, skip or flake in the 28-run sweep; baseline `npm test` exited 0 with 0 failures. No test was weakened and no code/test edit was made. (Historical `defectsFound`/`defectsFoundAndFixed` entries inside some evidence JSONs are earlier-round fixed defects from the authoring workers, not new at this base.)

Observations:

- **Gate inventory unchanged since r83.** 29 `=== '1'` matches = 28 unique `SHALL_*` vars = 27 single-var opt-in gates + 1 non-gate keep-temp flag (`SHALL_V64_CHANNEL_ISOLATION_KEEP`). No opt-in gate or opt-in test changed in `d26b9c2..3e6e867`. All 27 gates + the optional probe re-ran at `3e6e867`.
- **Range `d26b9c2..3e6e867`: 14 commits** — w197 U05 native multi-project windows (`packaging/macos/native/ShallHost.swift` +449/−29; new always-on `apps/local-runtime/test/v64-multiwindow.test.js`, 405 lines, 8 tests = 7 source-contract + 1 swiftc typecheck), its handoff/evidence; w198/w199 final DMG/Stable/Development evidence; round-92 register/gap-review reconciliations; round-83 opt-in report/handoff merge. Only test file added in range: `v64-multiwindow.test.js` (always-on, no opt-in gate env).
- **U05 multi-window (w197) packaged-host coverage:** the new always-on `v64-multiwindow.test.js` passed all 8 tests in the default suite, including `'ShallHost.swift typechecks with swiftc for macOS 13+ (source contract compile)'` (3,663ms; not skipped, `swiftc` available). The packaged-host live gates rebuilt the staged apps from the current packaging sources including the changed `ShallHost.swift`: **cold-gui** 2/2 pass in 31.8s (Stable app + DMG cold launch via LaunchServices, `/v3` served, Apple-event quit) and **channel-isolation** 3/3 pass in 65.4s (both channels built, launchToBothHealthyMs 1686, temp ports 63630/63631, owner PID 59006 untouched, tempBaseKept false, live provenance commit 3e6e867). **No actual multi-window UI interaction was exercised** — the always-on tests are source contract + `swiftc` typecheck only; live U05 window actions remain unverified (U05 stays Partial per w197).
- **Default-suite growth vs r83:** 1967 / 1938 / 0 / 29 → 1975 / 1946 / 0 / 29 (+8 tests, +8 pass, +0 fail, +0 skipped), all in `@shall/local-runtime`; other 25 workspaces unchanged (26 workspaces total). Skipped 29 = 27 opt-in env-gated E2E tests (all passed in sweep) + vendor + optional probe.
- **draft-live:** 1/1 pass in 19.6s; evidence ok true, 20 check groups, 23 shots; 183-char draft (exactValue true, storedEqualsTyped true); tabs restored (chat/code/game true); queueView hidden→restored; conflict `queue/revision-conflict` rev 2 → retry rev 3; send-now busy 409 → 202 `run_next_pending` accepted; delete+undo tombstone→restored; reload composerValueAfterReload true, indexedDBDatabases [], memoryOnly false; live typing probe 91 chars; transcript Queued → Running → Completed renderedEqualsApiOutput true; streamBoundary sse [] / eventSourceUrls [] / modelTokensStreamed false; console errors are only the two intentional 409s; `defectsFound[0]` = w189 historical fixed defect.
- **real-model-queue:** 1/1 pass in 4.6s; evidence `status passed`, ok true; preflight target installed true / not running / ps `[]`; host thermal nominal, memory warning (code 2), load 13.84, battery 100% (charging false) → not critical, proceeded; real default `runPromptRun` + real scheduler against loopback Ollama `qwen2.5:0.5b`: `attempts 1`, `status completed`, `outputText "Pong!"` (5 chars, sha256 `3289e67a…`), `workItemId null` (conversational ask only), no error, durationMs 575; Goal `roundGuard 1/25` + exactly one `dispatch_claimed` (round 1, promptRunId `pr_921525f1`); auto progress 0% then explicit test-attested `/evidence`+`/verify` → 100%; `ps ["qwen2.5:0.5b"]` after run; cleanup all true, `/api/ps []` after; `defectsFound []`.
- **restart-recovery-live:** 2/2 tests pass in 11.7s; evidence status `VERIFIED_TEST`, 15 checks, runAt 12:14:40.222Z → completedAt 12:14:43.641Z; generations 3; `migrationsCount 66` / head `0066_v64_template_ownership` / `tableCount 174`; SIGKILL recovery claims `B-next → A-HOLD (attempts 2) → C-high → D2-active`; paused goal held across restart (resumeReleased 1); rows 7 prompts / 2 goalIds / 2 session rows, `coreCountsUnchanged true`, `duplicates false`, `sqliteIntegrity ok`; orphanCleanup `tempRootRemoved true`, `childProcessesExited 3`, `leftoverMatchingTempDirs 0`.
- **bundle-ui-live:** 12/12 tests pass in 3s; 3 evidence groups, 2 shots, ok true. Real `/api/v1/updates/status` returns `appBundleSafety` blocked (`unsupported_app_bundle`, reason `info_plist`, scope `managed_app_tree`, requiredCapability `signed_app_bundle_updater`); banner blocked with Check disabled, 0 enabled Preview, 0 check/preview/apply POSTs (2 status GETs only), appSnapshotUnchanged true, ownerDataUnchanged true, zero browser errors; final installedVersion 3.0.0, revision 0, pendingConsent false.
- **model-release-live safety:** preflight 2026-12-22T12:14:18.884Z — `qwen2.5:0.5b` installed, not resident (`/api/ps []`), tags 4 models, otherRunningModels []; thermal nominal, memory pressure warning (code 2), load average 10.78, battery 100% on AC (charging false; not critical → proceeded). `postUnload.psModelNames []`, targetStillInstalled true; cleanup all true. Independent `/api/ps []` per run and at preflight (12:08:20Z), after sweep (12:15:20Z) and after suite (12:17:30Z); `/api/tags` 4 at all snapshots; owner port 3995 PID 59006 untouched.
- **Channel-isolation live provenance:** `source.branch swarm/v65-optin-r93`, `source.commit 3e6e8671a9f3709578f82d1e369dfd3311a61687`, `trackedDirty false`; temp ports 63630/63631, `launchToBothHealthyMs 1686`; owner port 3995 listener PID 59006 untouched before/after; tempBaseKept false; both staged apps quit cleanly and restarted independently; 3/3 tests pass in 65.4s.
- **A11y counts unchanged from r83:** 28/28 combinations (7 viewports × light/dark × en/ar); 536 tab stops; 1,164 contrast text nodes with 0 failures; 56 modal dialogs; 28 Tools picker; 28 share tablist; 19 shots; all summary flags true. 79.8s wall.
- **Resource-claims host facts at 2026-12-22T12:11:33.153Z:** load average 7.93, memory pressure warning (code 2), thermal nominal, swap 15,471,675,965.44 / 17,179,869,184 = 90.06%, battery 100% on AC, cpuCount 18. Flag off: configuredConcurrency 4, observed.maxActive 4, claimsStarted 4. Flag on: beforeTighten endpointEffectiveConcurrency 1 (configured 4, profileCap 1, cpuShareCap 5, effectiveCap 1), pressure constrained with reasonCodes `[memory-warning, swap-used-high, indexing-postponed]`; live tighten to `battery_saver`: capBefore 1 → capAfter 1 (`capWasLowered false`), afterRelease newClaimsStarted 2; processKillCallsObserved 0; modelUnloadObserved false; indexingDeferralObserved false; shutdown abortsAfterStop 1 with reason shutdown.
- **Previous-vs-current evidence comparison vs r83:** 27 shared evidence JSONs → **3,124 boolean leaves, 6 flips**; all 6 are `battery.charging true → false` in `v64-model-release-live-e2e` (`preflight`, `firstReportHostFacts`), `v64-resource-claims` (`probeAtTestTime`, `reportFacts`, `beforeTighten.report.facts`) and `v65-real-model-queue-e2e` (`preflight.hostFacts`) — host-state observation (battery 100% on AC, not charging this round), not an assertion. Check-group and screenshot counts identical (0 deltas). No evidence-only files on either side.
- **Host conditions during the sweep:** loadAverage1m 9.15 at 12:08:20Z preflight (memory warning, thermal nominal, swap 90.11%) → 7.93 at resource-claims probe 12:11:33Z → 13.31 after sweep 12:15:20Z (warning, nominal) → 15.5 after suite 12:17:30Z (warning, fair). 0 other `node --test` processes at preflight. `/api/ps []` at all three snapshots and after every run; `/api/tags` 4; owner port 3995 PID 59006 unchanged. Sweep summed 407.3s (runner window 416.1s); default suite 123.4s.
- **Default-suite default writer:** the always-on `v64-app-bundle-updater.test.js` writes evidence by default on macOS; the baseline was run with the path-only override `SHALL_V64_APP_BUNDLE_UPDATER_EVIDENCE=/tmp/w200-optin/evidence/v64-app-bundle-updater-2026-12-22.json` (not a gate). `reports/` stayed untouched; the /tmp evidence file exists (16,982 B; ok true; PROTOTYPE verdict).
- **No report writes:** 0 of 28 runs had entries under `reports/` after the run; 0 restores; `dirtyAfterAllRestores 0`; full `git status --porcelain` empty after sweep and after default suite, before adding the two scoped files.
- **Evidence caveat:** most evidence JSONs embed static branch/baseCommit constants from the worker that authored the test — not this run provenance. Only `v64-channel-isolation.json` records live provenance.
- **Migration head in fresh evidence:** `0066_v64_template_ownership` (migrationsCount 66 where recorded; tableCount 174 in restart-recovery) — no migration added in this range.
- **Timeline note:** the delegation depth has no timeline tool; the assigned tree/task IDs were recorded in the report only (tree `tree-4f4d64d567ae884a`, task `v65-optin-r93`).

## 7. Limits

- Single sequential run per gate at `3e6e867` (28 recorded runs: 27 opt-in gates + optional playwright probe); no repeat runs assigned. One plan correction and one interrupted invocation of order 6 (migration, not recorded) are documented in §5; no assertion from the interrupted attempt is used; no gate or probe was re-run after completion (the probe ran once, filtered).
- Most evidence JSONs' `branch`/`baseCommit` fields are static constants from the authoring worker, not live provenance; only channel isolation records live provenance. All opt-in evidence files were freshly produced at worktree HEAD `3e6e867` during this sweep; updater evidence during the default suite.
- Cold GUI and channel isolation launch real AppKit apps via LaunchServices; both passed and quit cleanly; no staged test hosts remained. Installed owner app (port 3995 listener PID 59006) was not touched; per-run owner PID stayed the same. These gates rebuild the staged host from current packaging sources including w197's `ShallHost.swift`, but they exercise cold launch/serve/quit and channel isolation only — **no multi-window UI action (New Window / Open Project in New Window / toolbar / window close) was clicked live**; the always-on multi-window tests are source contracts + swiftc typecheck. U05 remains Partial (live UI UNVERIFIED).
- a11y matrix is automated headless Chromium only (no VoiceOver/screen-reader, physical device, WKWebView, or WCAG-conformance claim).
- Real Google accounts / external SaaS / owner data were not used; loopback test IdP/OAuth and temp SQLite only.
- Resource-claims E2E reads point-in-time real host facts and asserts cap derivation, not fixed magnitudes (sampled 2026-12-22T12:11:33Z: load 7.93, memory warning, thermal nominal, swap 15,471,675,965.44/17,179,869,184). No model unload or indexing-deferral consumer exists at this base.
- model-release-live: single live run against local Ollama loopback (`127.0.0.1:11434`). Only pre-installed `qwen2.5:0.5b` was loaded and unloaded; idle time compressed by injecting `scheduler.now` rather than waiting 10 real minutes. Host at preflight was thermal nominal / memory warning / load avg 10.78 (not critical, so it ran). No pull/download/install/delete/external network.
- real-model-queue: single live run on this Mac against local Ollama loopback (`127.0.0.1:11434`) only; pre-installed tiny `qwen2.5:0.5b`; one conversational `ask` prompt in the real auth-gated temp runtime with the default `runPromptRun` worker and `DurablePromptScheduler`. No pull/download/install/delete; only warm-residency unload of `qwen2.5:0.5b` in `finally` (target was not resident at preflight). Conversational ask mode only: no execute/autonomous coding agent, no tools, no work item, no shell; no UI/browser (in-process `app.request` + loopback IdP). Goal progress was evidence-verified by an explicit test-attested `/evidence` + `/verify` call, not automatic; after-run progress was 0%. Not a soak/multi-model/restart test. Output is model-generated and was asserted as non-empty + contains requested token `pong` (exact content not guaranteed).
- provider-ui: headless Chromium 1440×900; loopback auth IdP + OAuth provider; injected per-account memory vault seam (not macOS Keychain); same-browser-profile account switching and shared-workspace browser behavior not exercised.
- outbox-live: headless Chromium 1440×900 light theme; a truly offline context cannot reach the loopback runtime, so enqueue/reconnect is exercised with `navigator.onLine=false` + a real offline event while only `POST /api/v1/prompts` is network-aborted via `page.route`; `autoStartScheduler:false`; no physical device/service-worker/lost-connection test.
- bundle-ui-live: headless Chromium 1440×900 desktop viewport + a 1440×2400 screenshot viewport; light theme only; real `/v3` UI, real `GET /api/v1/updates/status`, real engine on a temp bundle-shaped managed install; no browser-level route interception.
- restart-recovery-live: deterministic injected fake model worker only (no LLM/real execution correctness); per-child injected in-memory credential vault (not real Keychain); loopback test IdP + loopback PKCE OAuth provider test seams only; at-least-once for the interrupted work item (no exactly-once external side effects claimed); compressed scheduler timing (leaseMs 2000, heartbeatMs 200, pollMs 15, concurrency 1); no browser UI.
- draft-live: headless Chromium 1440×900 desktop only; deterministic gated worker body via the existing `scheduler.worker` seam (no model inference/provider/tool/network); real auth gate + loopback IdP + real `DurablePromptScheduler` + real client DOM; localStorage persistence verified across a same-context page reload only (not app quit/restart, not IndexedDB, not cross-device sync); transcript updates are polling `GET /conversations/:id/messages` (no SSE/EventSource/model tokens); the two 409s are intentional; `queueUndoWindowMs 120000`; timing-driven in-progress typing probe.
- Default suite duration 123.4s / sweep summed runner wall 407.3s are single observations (0 other `node --test` processes at preflight; host load 7.93–15.5).
- Logs/evidence/screenshots live under `/tmp/w200-optin` (not committed): 29 logs, 27 evidence JSONs (26 opt-in + 1 updater), 174 screenshots. This report JSON and handoff are the only committed artifacts. `node_modules/` is present in this worktree (gitignored, from `npm ci`).
- Timeline IDs from the assignment: tree `tree-4f4d64d567ae884a`, task `v65-optin-r93` (no timeline tool at this delegation depth).

## 8. Evidence comparison vs r83 (summary)

- Files compared: 27; boolean leaves: 3,124; flips: 6 (all `battery.charging true → false` host-state observations — `v64-model-release-live-e2e` preflight + firstReportHostFacts, `v64-resource-claims` probeAtTestTime + reportFacts + beforeTighten.report.facts, `v65-real-model-queue-e2e` preflight.hostFacts); only-r93: []; only-r83: []; per-file check-group/screenshot deltas: none.
