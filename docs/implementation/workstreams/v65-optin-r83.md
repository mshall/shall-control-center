# V6.5 opt-in acceptance E2E regression sweep at d26b9c2 (round 83)

**Status:** ALL GREEN — 27/27 opt-in env-gated single-var E2E gates (including the NEW `SHALL_V65_REAL_MODEL_QUEUE_E2E` real-model queue/Goals gate, plus `SHALL_V65_DRAFT_LIVE_E2E`, `SHALL_V64_RESTART_RECOVERY_E2E`, `SHALL_V64_BUNDLE_UI_E2E` and `SHALL_V64_MODEL_RELEASE_E2E`) plus the optional playwright adapter probe pass on one sequential sweep at `d26b9c2` (28/28 runs, 65/65 node tests, 0 fail, 0 skipped); default full `npm test` exit 0 (1967 tests / 1938 pass / 0 fail / 29 skipped, 26 workspaces). Gate inventory **changed since r82**: 29 `=== '1'` matches = 28 unique vars = **27 single-var gates** + 1 non-gate keep-temp flag (`SHALL_V64_CHANNEL_ISOLATION_KEEP`). Range `c3dc762..d26b9c2` adds 1 opt-in gate (real-model queue/Goals, w193) — 13 commits. All evidence/screenshot writes went to `/tmp/w195-optin` only — 0 report writes, no restore needed. No code/test edits.
**Worker:** w195-optin-r83 · **Branch:** `swarm/v65-optin-r83` · **Base:** `d26b9c28acc86056b997ffebb0bffdc88e77a367` (`merge(v65): registers and gap review at 771f3ff incorporating real-model queue/Goal evidence from w194`)
**Worktree:** `.worktrees/worker-195-optin-r83` · **Timeline:** tree `tree-4f4d64d567ae884a` · task `v65-optin-r83`
**As of:** 2026-12-22 11:36:14 UTC (15:36 Asia/Dubai)
**Machine-readable report:** `reports/evidence/v65-optin-r83-2026-12-22.json` (per-run command, env, duration, counts, evidence metadata, evidence digest and highlights)

> **Headline:** every gate that passed at r82 (`c3dc762`) still passes at `d26b9c2` — 28/28 runs, 65/65 node tests, 0 fail, 0 skipped, summed runner wall 430.3s — and the NEW real local-model queue/Goals gate passes live with `qwen2.5:0.5b` (`status passed`, `outputText "Pong!"`, one Goal dispatch round, clean unload). Previous-vs-current evidence comparison: 26 shared evidence JSONs (25 opt-in + updater) → **3,046 boolean leaves, 5 flips**, all `battery.charging false → true` host-state booleans (battery at 100% and charging this round; not an assertion), 0 flips in test/assertion booleans, check-group and screenshot counts identical. Default baseline grew **+1 test / +0 pass / +0 fail / +1 skipped** vs r82 (1966/1938/0/28 → 1967/1938/0/29), all in `@shall/local-runtime` from the new opt-in `v65-real-model-queue-e2e.test.js` (1 test, skipped by default). No migration added in range (head remains `0066_v64_template_ownership`).

> **Note:** host load at preflight 7.56 / memory normal (code 1) / thermal nominal, then 8.99 / memory warning (code 2) / thermal fair after the sweep and 13.1 / warning (code 2) / thermal fair after the suite; **0 other `node --test` processes at preflight**. No run failed. Both model gates proceeded under their own guards (memory warning + thermal fair is not critical; target `qwen2.5:0.5b` was installed and not resident): model-release-live preflight 11:33:10.886Z thermal fair / memory warning / load 10.75; real-model-queue preflight 11:34:08.340Z thermal fair / memory warning / load 8.5. Both unloaded only `qwen2.5:0.5b` and cleaned up; `/api/ps` was `[]` at preflight, after every one of the 28 runs, after sweep and after suite; `/api/tags` was 4 at all times. Owner port 3995 listener PID **46525** unchanged at all snapshots and after every run. No product defect observed.

## 1. Scope files

Only these two files are new (no code/test edits, no other docs):

| File | Change |
| --- | --- |
| `reports/evidence/v65-optin-r83-2026-12-22.json` | New machine-readable report: environment, host snapshots, method, gate inventory, per-run order/command/env/exitCode/duration/node counts/evidence metadata/evidence digest/highlights, key-gate summaries, totals, default full suite, repeats (probe correction), observations, evidence comparison vs r82 and limits. |
| `docs/implementation/workstreams/v65-optin-r83.md` | This handoff. |

`npm ci --no-audit --no-fund` created `node_modules/` in this worktree (gitignored; 65 packages, 738ms). No manifest, lockfile or other file changed. `git status --porcelain` was empty before the sweep, after the sweep and after the default suite — until the two scoped files were added. No merge, no push, no `main` edit.

## 2. Environment and method

- `darwin arm64`, macOS 27.0.1 (26A434); `node v24.15.0`; `npm 11.12.1`; **`playwright-core 1.66.1`** from the root dependency installed in this worktree via `npm ci`; Chromium `161.0.8219.4` (`~/Library/Caches/ms-playwright/chromium-1260/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`).
- Gate inventory: `grep -rhoE "process\.env\.[A-Z0-9_]+ *=== *'1'" apps/local-runtime/test packages/*/test` → **29 matches = 28 unique vars = 27 single-var `SHALL_V64_*`/`SHALL_V65_*` E2E gates + 1 non-gate keep-temp option (`SHALL_V64_CHANNEL_ISOLATION_KEEP`)**, plus the optional two-var playwright adapter probe (path vars, not `=== '1'` gates). **CHANGED since r82: +1 gate `SHALL_V65_REAL_MODEL_QUEUE_E2E`** in `apps/local-runtime/test/v65-real-model-queue-e2e.test.js` (1 test). All 27 gates and the probe were re-run at `d26b9c2`. All 75 env keys in the 28-run plan were checked against the current sources before the sweep (0 missing).
- Range `c3dc762..d26b9c2`: **13 commits**. w193 new opt-in real local-model queue + Goals E2E (`apps/local-runtime/test/v65-real-model-queue-e2e.test.js`, 1017 lines, 1 test); its evidence (status passed, ok true, `outputText "Pong!"`, 1 Goal dispatch round) and handoff; round-83 registers/gap review (w194); round-82 opt-in report/handoff merge. Test-file diff over the range: only the new opt-in file; no always-on test added or removed. No product code change in range.
- **Sequential**, one test file per `node --test --test-reporter=spec <file>` invocation (optional probe with `--test-name-pattern=playwright live probe`); all evidence/screenshot env overrides pointed at `/tmp/w195-optin` (see report for exact strings). All inherited `SHALL_*` vars were stripped; only the per-run env overrides were added. After each run: `git status --porcelain -- reports` was empty after every one of the 28 runs (0 report writes, 0 restore actions, 0 dirty after restore); `/api/ps`, `/api/tags`, owner port 3995 listener PID, load average were also re-checked and recorded per run. Full `git status --porcelain` was empty after the sweep and after the default suite.
- No real Google/OAuth credentials, owner data, owner ports or installed apps were used (gated loopback test IdP/OAuth provider, temp SQLite, dynamic ports, as authored). Installed owner app (port 3995 listener PID 46525) was left untouched; channel-isolation used temp ports **49487/49488** and verified owner PID 46525 unchanged.
- Evidence caveat: most evidence JSONs embed **static branch/baseCommit constants** from the worker that authored the test — not this run's provenance (the new real-model queue evidence embeds `swarm/v65-real-model-queue` / `edd7686`; draft-live embeds `swarm/v65-draft-live` / `bd57847`). Only `v64-channel-isolation.json` records live provenance: `source.branch swarm/v65-optin-r83`, `source.commit d26b9c28acc86056b997ffebb0bffdc88e77a367`, `trackedDirty false`. All 26 opt-in evidence files were freshly written during this sweep; the app-bundle-updater evidence was written during the default suite.
- Artefacts: `/tmp/w195-optin/logs` (29 logs: 28 sweep logs + the default-suite log), `/tmp/w195-optin/evidence` (26 opt-in JSON + 1 app-bundle-updater JSON from the default suite), `/tmp/w195-optin/screenshots` (174 files) — **not committed**. The report JSON carries per-run command/env strings plus counts and highlights.
- Host snapshots (`hostSnapshots` in the report): preflight 11:26:38.784Z load 7.56 / memory normal (code 1) / thermal nominal / swap 15,247,930,818.56 of 16,106,127,360 (94.67%), 0 other `node --test` processes; after sweep 11:34:33.231Z load 8.99 / memory warning (code 2) / thermal fair; after suite 11:36:14.962Z load 13.1 / memory warning (code 2) / thermal fair. `/api/ps` was `[]` and `/api/tags` listed 4 installed models at all snapshots (`qwen2.5:0.5b` installed); owner port 3995 listener PID 46525 unchanged at all snapshots and per run.

### Exact command pattern

```bash
# representative opt-in gate (all 28 exact command+env strings are in report optInRuns[])
SHALL_V64_AUTH_UI_E2E=1 \
SHALL_V64_AUTH_UI_E2E_EVIDENCE=/tmp/w195-optin/evidence/v64-auth-ui-reload-live-e2e-2026-12-22.json \
SHALL_V64_AUTH_UI_E2E_SCREENSHOT_DIR=/tmp/w195-optin/screenshots/auth-ui-reload \
node --test --test-reporter=spec apps/local-runtime/test/v64-auth-ui-reload.test.js

# NEW real-model queue/Goals gate (27th recorded run)
SHALL_V65_REAL_MODEL_QUEUE_E2E=1 \
SHALL_V65_REAL_MODEL_QUEUE_E2E_EVIDENCE=/tmp/w195-optin/evidence/v65-real-model-queue-e2e-2026-12-22.json \
node --test --test-reporter=spec apps/local-runtime/test/v65-real-model-queue-e2e.test.js

# draft live gate (26th run)
SHALL_V65_DRAFT_LIVE_E2E=1 \
SHALL_V65_DRAFT_LIVE_E2E_EVIDENCE=/tmp/w195-optin/evidence/v65-draft-live-e2e-2026-12-22.json \
SHALL_V65_DRAFT_LIVE_E2E_SCREENSHOT_DIR=/tmp/w195-optin/screenshots/draft-live \
node --test --test-reporter=spec apps/local-runtime/test/v65-draft-live-e2e.test.js

# restart recovery (combined real-process restart recovery; no screenshot env)
SHALL_V64_RESTART_RECOVERY_E2E=1 \
SHALL_V64_RESTART_RECOVERY_EVIDENCE=/tmp/w195-optin/evidence/v64-restart-recovery-2026-12-22.json \
node --test --test-reporter=spec apps/local-runtime/test/v64-restart-recovery.test.js

# gates whose evidence/screenshot env names do NOT carry the _E2E suffix (see report optInRuns[].env)
SHALL_V65_GOALS_LIFECYCLE_E2E=1 \
SHALL_V65_GOALS_LIFECYCLE_EVIDENCE=/tmp/w195-optin/evidence/v65-goals-lifecycle-e2e-2026-12-22.json \
SHALL_V65_GOALS_LIFECYCLE_SCREENSHOT_DIR=/tmp/w195-optin/screenshots/goals \
node --test --test-reporter=spec apps/local-runtime/test/v65-goals-lifecycle-e2e.test.js

SHALL_V65_LIVE_UI_E2E=1 \
SHALL_V65_E2E_EVIDENCE=/tmp/w195-optin/evidence/v65-live-ui-e2e-2026-12-22.json \
SHALL_V65_E2E_SCREENSHOT_DIR=/tmp/w195-optin/screenshots/live-ui \
node --test --test-reporter=spec apps/local-runtime/test/v65-live-ui-e2e.test.js

SHALL_V65_A11Y_E2E=1 \
SHALL_V65_A11Y_EVIDENCE=/tmp/w195-optin/evidence/v65-a11y-matrix-2026-12-22.json \
SHALL_V65_A11Y_SCREENSHOT_DIR=/tmp/w195-optin/screenshots/a11y \
node --test --test-reporter=spec apps/local-runtime/test/v65-a11y-matrix.test.js

# model release live gate (qwen2.5:0.5b installed + not resident first)
SHALL_V64_MODEL_RELEASE_E2E=1 \
SHALL_V64_MODEL_RELEASE_E2E_EVIDENCE=/tmp/w195-optin/evidence/v64-model-release-live-e2e-2026-12-22.json \
node --test --test-reporter=spec apps/local-runtime/test/v64-model-release-live-e2e.test.js

# optional adapter probe (28th recorded run, exact --test-name-pattern filter)
SHALL_V65_PLAYWRIGHT_CORE_PATH="$PWD/node_modules/playwright-core" \
SHALL_V65_PLAYWRIGHT_EXECUTABLE_PATH="$HOME/Library/Caches/ms-playwright/chromium-1260/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing" \
node --test --test-reporter=spec '--test-name-pattern=playwright live probe' \
  packages/shall-plugins/test/v65-local-adapters.test.js

# baseline (all opt-in SHALL_* stripped; only the path-only evidence override for the default-on updater test)
SHALL_V64_APP_BUNDLE_UPDATER_EVIDENCE=/tmp/w195-optin/evidence/v64-app-bundle-updater-2026-12-22.json \
npm test
```

## 3. Opt-in run results (batch, sequential, at d26b9c2)

| # | Gate | Test file | Result | Wall | Tests → P/F/S | Evidence |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `SHALL_V64_AUTH_UI_E2E=1` | `v64-auth-ui-reload.test.js` | ✅ pass | 3.8s | 11 → 11/0/0 | ok, 10 groups, 4 shots |
| 2 | `SHALL_V64_EMERGENCY_E2E=1` | `v64-emergency-e2e.test.js` | ✅ pass | 5.2s | 1 → 1/0/0 | ok, 17 groups, 6 shots |
| 3 | `SHALL_V64_REPAIR_E2E=1` | `v64-repair-live-e2e.test.js` | ✅ pass | 3s | 1 → 1/0/0 | ok, 12 groups, 7 shots |
| 4 | `SHALL_V64_SHARES_E2E=1` | `v64-shares-live-e2e.test.js` | ✅ pass | 2.6s | 1 → 1/0/0 | ok, 17 groups, 5 shots |
| 5 | `SHALL_V64_MYSHARES_E2E=1` | `v64-myshares-live-e2e.test.js` | ✅ pass | 6.3s | 1 → 1/0/0 | ok, 14 groups, 6 shots |
| 6 | `SHALL_V64_MIGRATION_E2E=1` | `v64-owner-migration-live-e2e.test.js` | ✅ pass | 5.2s | 1 → 1/0/0 | ok, 11 groups, 9 shots |
| 7 | `SHALL_V64_UPDATES_E2E=1` | `v64-updates-apply-e2e.test.js` | ✅ pass | 5.8s | 3 → 3/0/0 | ok, 10 groups, 9 shots |
| 8 | `SHALL_V65_CONNECTIONS_E2E=1` | `v65-connections-live-e2e.test.js` | ✅ pass | 4.3s | 1 → 1/0/0 | ok, 16 groups, 7 shots |
| 9 | `SHALL_V65_LIVE_UI_E2E=1` | `v65-live-ui-e2e.test.js` | ✅ pass | 13.2s | 1 → 1/0/0 | ok, 13 groups, 10 shots |
| 10 | `SHALL_V65_ICON_E2E=1` | `v65-icon-live-e2e.test.js` | ✅ pass | 20.3s | 1 → 1/0/0 | ok, 13 groups, 12 shots |
| 11 | `SHALL_V65_QUEUE_E2E=1` | `v65-queue-browser-e2e.test.js` | ✅ pass | 12.1s | 1 → 1/0/0 | ok, 11 groups, 13 shots |
| 12 | `SHALL_V65_GOALS_LIFECYCLE_E2E=1` | `v65-goals-lifecycle-e2e.test.js` | ✅ pass | 2.9s | 1 → 1/0/0 | ok, 9 groups, 3 shots |
| 13 | `SHALL_V65_A11Y_E2E=1` | `v65-a11y-matrix.test.js` | ✅ pass | 82.3s | 1 → 1/0/0 | ok, summary 28/28, 19 shots |
| 14 | `SHALL_V64_SWITCH_E2E=1` | `v64-switch-live-e2e.test.js` | ✅ pass | 18.1s | 2 → 2/0/0 | ok, 13 groups, 5 shots |
| 15 | `SHALL_V64_RESOURCE_CLAIMS_E2E=1` | `v64-resource-claims-e2e.test.js` | ✅ pass | 5.7s | 1 → 1/0/0 | ok, 0 shots |
| 16 | `SHALL_V64_CAPTURE_E2E=1` | `v64-capture-live-e2e.test.js` | ✅ pass | 10.5s | 1 → 1/0/0 | ok, 23 groups, 11 shots |
| 17 | `SHALL_V64_OUTBOX_E2E=1` | `v64-outbox-live-e2e.test.js` | ✅ pass | 41.9s | 1 → 1/0/0 | ok, 9 groups, 8 shots |
| 18 | `SHALL_V64_APP_BUNDLE_E2E=1` | `v64-app-bundle-update-e2e.test.js` | ✅ pass | 3.2s | 1 → 1/0/0 | ok, safety-guard verdict, 0 shots |
| 19 | `SHALL_V64_SIMNAME_E2E=1` | `v64-simname-isolation.test.js` | ✅ pass | 5.6s | 10 → 10/0/0 | written (no ok field), 11 groups, 6 shots |
| 20 | `SHALL_V64_CHANNEL_ISOLATION=1` | `v64-channel-isolation.test.js` | ✅ pass | 76.9s | 3 → 3/0/0 | verdict `pass`, live provenance, 0 shots |
| 21 | `SHALL_V64_COLD_GUI=1` | `v64-stable-package-cold.test.js` | ✅ pass | 32.1s | 2 → 2/0/0 | log only (0 evidence JSON) |
| 22 | `SHALL_V64_PROVIDER_UI_E2E=1` | `v64-provider-ui-live-e2e.test.js` | ✅ pass | 6.4s | 1 → 1/0/0 | ok, 9 groups, 9 shots |
| 23 | `SHALL_V64_MODEL_RELEASE_E2E=1` | `v64-model-release-live-e2e.test.js` | ✅ pass | 17.7s | 1 → 1/0/0 | status `passed`, ok, 0 shots (n/a) |
| 24 | `SHALL_V64_BUNDLE_UI_E2E=1` | `v64-bundle-ui.test.js` | ✅ pass | 4.8s | 12 → 12/0/0 | ok, 3 groups, 2 shots |
| 25 | `SHALL_V64_RESTART_RECOVERY_E2E=1` | `v64-restart-recovery.test.js` | ✅ pass | 12.3s | 2 → 2/0/0 | status `VERIFIED_TEST`, 15 checks, 0 shots |
| 26 | `SHALL_V65_DRAFT_LIVE_E2E=1` | `v65-draft-live-e2e.test.js` | ✅ pass | 22s | 1 → 1/0/0 | ok, 20 groups, 23 shots |
| 27 | **`SHALL_V65_REAL_MODEL_QUEUE_E2E=1` (NEW)** | `v65-real-model-queue-e2e.test.js` | ✅ pass | 4.8s | 1 → 1/0/0 | status `passed`, ok, 0 shots (n/a) |
| 28 | `SHALL_V65_PLAYWRIGHT_CORE_PATH` + `SHALL_V65_PLAYWRIGHT_EXECUTABLE_PATH` (optional, name-filtered) | `v65-local-adapters.test.js` | ✅ pass | 1.3s | 1 → 1/0/0 | log only (0 evidence JSON) |

**Totals:** 28 recorded runs, **28 pass, 0 fail**; 65 tests, **65 pass, 0 fail, 0 skipped**; **430.3s** summed runner wall (450.1s sweep runner window) / 429,239.2ms summed Node-reported test duration; 174 screenshot files; 26 opt-in evidence JSON files (+1 app-bundle-updater JSON from the default suite); **0 report writes / 0 restores needed**; `git status --porcelain` empty after the sweep and after the default suite. One extra superseded unfiltered probe invocation (10 extra tests, all pass) is documented in `repeats.probeCorrection` and excluded from these totals — see §5.

### Key evidence outputs (per gate, condensed; full JSON and digest in the report)

- **auth-ui-reload** — 11/11 tests pass (10 always-on A08 VM/static + 1 live Chromium two-account IdP E2E); 10 evidence groups; 4 shots. Historical `defectsFound` entries are earlier-round fixes, not new; ownerA diagnostics: `pageErrors []`, `expected423 ["423 GET /api/v1/prompts"]`, only the expected 423 console error, `requestFailures []`, `expectedReloadAborts []`; otherB all empty.
- **emergency** — 17 check groups; 6 shots; `defectsFound []`; `pageErrors []`, `requestFailures []`, consoleErrors only the expected `409 POST /api/v1/emergency/stops/…/confirm`.
- **repair** — 12 check groups; 7 shots; `defectsFound []`; apply `httpStatus 200`, `outcome applied`, `verified true`, `actions 5`, `allVerificationPassed true`, `backupCopies 4`; `filesystem.archiveBytes 5,244,928` with `archiveDigestMatchesOriginalLog true`; `ownerDb.byteIdentical true`; console pageErrors `[]`, requestFailures `[]`, serverErrors `[503 GET /api/v1/updates/status, 409 POST /api/v1/repairs/apply]` (pre-existing expected).
- **shares** — 17 check groups; 5 shots; historical `defectsFound` entries are earlier-round fixes, not new.
- **myshares** — 14 check groups; 6 shots; historical `defectsFoundAndFixed` entries are earlier-round fixes, not new.
- **migration** — 11 check groups; 9 shots; `defectsFound []`.
- **updates** — 3 tests (2 unit + 1 live); 10 check groups; 9 shots; checkNow `1.1.0` candidate `1.1.0-d080c5552ada`; apply `ok true`, `toVersion 1.1.0`, `dataPreserved true`; applyAfterIdle `ok true`, `toVersion 1.1.0`, `ownerDataSha256Unchanged true`.
- **connections** — 16 check groups; 7 shots; historical `defectsFoundAndFixed` entries are earlier-round fixes, not new.
- **live-ui** — 13 check groups; 10 shots; `updates {installed 1.0.0, candidate 1.1.0, previewReady true, consentTokenRendered false, autoInstall disabled}`.
- **icon** — 13 check groups; 12 shots; `http {all40 true, count 40, totalBytes 44722, allSha256Match true}`.
- **queue** — 11 check groups; 13 shots; `defectsFound []`; `console.pageErrors []`, `requestFailures []`, expected conflicts `[409 PATCH /api/v1/prompts/…/queue, 409 POST /api/v1/prompts/…/send-now]` only.
- **goals-lifecycle** — 9 check groups; 3 shots; console pageErrors/consoleErrors/requestFailures `[]`.
- **a11y** — **28/28** combinations (7 viewports × light/dark × en/ar); **536 Tab stops checked**; **1,164 contrast text nodes, 0 failures**; 56 modal dialogs; 28 Tools picker; 28 share tablist; 19 screenshots; all summary flags true.
- **switch** — 2/2 tests pass (1 always-on A07 static + 1 live Chromium E2E); 13 check groups; 5 shots; checks `signInOwnerUI`, `ownerAState`, `signOutClearsA`, `lateResponseAfterSignOut`, `signInOtherB`, `serverIsolation`, `bOwnData`, `jobContinuesServerSide`, `twoSimultaneousSessions`, `switchBackA`, `afterSwitchBackA`, `authEpoch`, `redirectsAndAborts`.
- **resource-claims** — evidence ok true. Flag-off baseline: `configuredConcurrency 4`, `observed.maxActive 4`, `claimsStarted 4`, endpoint disabled/effectiveConcurrency 4. Flag-on real host facts sampled **2026-12-22T11:30:08.716Z** (load average **19.7**, memory pressure **warning code 2**, thermal **nominal**, battery 100% on AC, cpuCount 18, swap 15,164,044,738.56 / 16,106,127,360 = **94.15%**) → `beforeTighten` endpointEffectiveConcurrency **1** (configured 4, profileCap 1, cpuShareCap 1, effectiveCap 1), pressure `constrained` reasonCodes `[memory-warning, cpu-load-caution, swap-used-high, indexing-postponed]`; live tighten to `battery_saver`: capBefore 1 → capAfter 1 (`capWasLowered false`), afterRelease newClaimsStarted **2**; `processKillCallsObserved 0`; `modelUnloadObserved false`; `indexingDeferralObserved false`; shutdown abortsAfterStop 1 with reason `shutdown`.
- **capture** — 23 check groups; 11 shots; `defectsFound []`.
- **outbox-live** — 9 check groups; 8 shots; checks signIn, indicator, onlineSend, trulyOffline, offlineQueue, reconnect, conflictAcceptRemote, failedDiscard, diagnostics.
- **app-bundle-update** — 1 characterization test pass; evidence `ok true`, verdict `SAFETY GUARD — app-bundle updates are refused unsupported_app_bundle before consent/mutation; the ad-hoc signature is preserved; D08 is still NOT a real app-bundle updater`; refusalCode `unsupported_app_bundle`.
- **simname** — 10/10 tests pass (9 always-on + 1 live Chromium E2E); 11 check groups; 6 shots; evidence JSON has no top-level `ok` field (written after all assertions).
- **channel-isolation** — 2 always-on contract tests + 1 live packaged-app E2E pass; verdict **`pass`**; live provenance `source.branch swarm/v65-optin-r83`, `source.commit d26b9c28acc86056b997ffebb0bffdc88e77a367`, `trackedDirty false`; staged Stable + Development launched via LaunchServices on temp ports **49487 / 49488** (`launchToBothHealthyMs 2029`); owner port 3995 listener PID **46525** untouched before/after (`ownerListenerPidsOn3995AtStart [46525]`); both quit cleanly and restarted independently; `tempBaseKept false`.
- **cold-gui** — 1 always-on launcher test + 1 live packaged GUI test pass; log only (0 evidence JSON); 32.1s wall.
- **provider-ui** — 9 check groups; 9 shots; checks signInAndConnectionsA, installedTabNonOwner, aConnect, aSecondDefaultDisconnect, bEmptyAndIsolation, bConnect, aAfterB, secretHygiene, console.
- **model-release-live** — evidence `status passed`, `ok true`. Preflight at **2026-12-22T11:33:10.886Z**: `qwen2.5:0.5b` installed, not running, `/api/ps []`, 4 tags, otherRunningModels []; host thermal **fair**, memory pressure **warning (code 2)**, load average **10.75**, battery 100% on AC (charging) — not critical → proceeded. `postUnload.psModelNames []`, `targetStillInstalled true`; cleanup `attempted true`, `unloadOk true`, `targetStillListedAfterCleanup false`, `psModelNamesAfter []`, `tempDirRemoved true`, `envRestored true`, `dbClosed true`. Independent `/api/ps` re-check after sweep: `[]`; `/api/tags` still 4 installed models.
- **bundle-ui-live** — 12/12 tests pass (11 always-on D08 UI tests + 1 live Chromium E2E); 3 evidence check groups; 2 shots; evidence ok true. Real `GET /api/v1/updates/status` (no browser route interception) returns `appBundleSafety {ok false, code unsupported_app_bundle, scope managed_app_tree, reason info_plist, path Contents/Info.plist, target null, requiredCapability signed_app_bundle_updater}`. statusBlockOnOpen `appBundle disabled`, source status, phase blocked, checkDisabled true, 0 previewEnabled, 0 apply/ask-install/confirm-install controls, exactStatementVisible true; same after reload; 0 check/preview/apply POSTs (2 status GETs only); final installedVersion 3.0.0, revision 0, pendingConsent false, candidateTargetWritten false, appSnapshotUnchanged true, ownerDataUnchanged true, consoleErrors/pageErrors/requestFailures 0, serverConsoleMessages 0.
- **restart-recovery-live** — 2/2 tests pass (1 always-on static seam test + 1 opt-in combined real-process E2E); evidence `status VERIFIED_TEST`, 15 checks, 0 shots (n/a); runAt 11:33:34.159Z → completedAt 11:33:37.927Z; 3 real child generations on temp dataDir/SQLite + temp HOME/TMPDIR; `migrationsCount 66` (head `0066_v64_template_ownership`), `tableCount 174`. Graceful SIGTERM: live session survives; locked session stays locked. SIGKILL of a held running prompt → after lease expiry gen3 startup recovery claims **B-next → A-HOLD (attempts 2) → C-high → D2-active**; paused-goal D1 stays waiting with no claim until explicit resume releases **1** (`pausedHeldAcrossRestart true`, `resumeReleased 1`, `stateAfterResume active`). Rows: 7 prompts / 2 goalIds / 2 sessions; `coreCountsUnchanged true`, `duplicates false`, `sqliteIntegrity ok`; `orphanCleanup`: `tempRootRemoved true`, `childProcessesExited 3`, `leftoverMatchingTempDirs 0`.
- **draft-live** — 1/1 test pass in 22s; evidence `ok true`, 20 check groups, 23 screenshots; 183-char multi-line draft (`exactValue true`, `multiline true`, `emojiAndArabic true`, `trailingSpace true`, `storedEqualsTyped true`) survived tabs, Queue view, Goal picker, inline-edit 409 `queue/revision-conflict` → retry, Send-now 409 `queue/lane-busy` → 202 `run_next_pending`, Delete + Undo, and a real reload (`composerValueAfterReload true`, `indexedDBDatabases []`, `memoryOnly false`); live typing probe 91 chars at 25ms cadence (`valueRightAfterTypingEqualsTyped true`, `debounceStoredExactAfter true`); transcript `Queued → Running → Completed` (`renderedEqualsApiOutput true`), no SSE/EventSource/model tokens; console pageErrors 0, requestFailures 0, total console errors only the two intentional 409s. `defectsFound[0]` is the w189 historical defect fixed before this base, not a new defect.
- **real-model-queue (NEW)** — 1/1 test pass in 4.8s; evidence `status passed`, `ok true`, `LIVE_LOCAL_OLLAMA (loopback only) + REAL DEFAULT runPromptRun WORKER + REAL DurablePromptScheduler + REAL AUTH GATE + GATED LOOPBACK IdP SESSION + TEMP_SQLITE + TEMP_DATA_DIR`. Preflight at 2026-12-22T11:34:08.340Z: `qwen2.5:0.5b` installed true, running false, ps `[]`, 4 tags, otherRunningModels []; host thermal fair / memory warning (code 2) / load 8.5 / battery 100% charging (not critical → proceeded). Auth: gated loopback IdP + session cookie; unauthenticated `GET /api/v1/goals` → 401 `auth/not-signed-in`; principal is owner. `POST /models/sync-local` synced 4 (target `m_36b0e5c6`). Scheduler polling observed `queued(attempts 0, active 0) → running(1,1) → completed(1,0)`; `idle true`, default worker (not overridden) ran for 855ms. `prompt_runs`: `status completed`, `attempts 1`, `claimedOnce true`, `model qwen2.5:0.5b`, `error null`, `workItemId null`, `outputText "Pong!"` (5 chars, sha256 `3289e67a…`); steps `Queued → Goal dispatch claimed → Prompt received → Context → Classification → Dispatch → Answered`. Goal `roundGuard {maxRounds 25, roundsUsed 1, remaining 24, exhausted false}`, exactly one `dispatch_claimed` event (round 1, promptRunId `pr_7ec55dc5`); automatic progress after run 0% (evidence-verified semantics); explicit test-attested `/evidence` + `/verify` → 100% (criterion 1/1). `ollamaAfterRun ps ["qwen2.5:0.5b"]` contextWindow 16384 (model was really loaded); cleanup `attempted true`, `unloadOk true`, `targetListedAfterUnload false`, `psModelNamesAfter []`, `targetStillInstalled true`, `installedSetUnchanged true`, `tempDirRemoved true`, `envRestored true`, `dbClosed true`, `idpClosed true`, `schedulerStopped true`; `defectsFound []`; independent `/api/ps []` after this and every later run.
- **playwright-probe** — real Chromium via plugin adapter: 1 filtered test pass, 1.3s, log only.

## 4. Baseline default full suite (`npm test`, no opt-in env)

| Metric | Value |
| --- | --- |
| Exit code | **0** |
| Duration | 95s wall (11:34:37.161Z → 11:36:12.162Z UTC); summed workspace `duration_ms` 93,323.86 |
| Workspaces run | 26 |
| Tests | **1967** |
| Pass | **1938** |
| Fail | **0** |
| Skipped | **29** |
| Cancelled / todo | 0 / 0 |

At r82 (`c3dc762`) the baseline was 1966 tests / 1938 pass / 0 fail / 28 skipped. Now: **1967 / 1938 / 0 / 29** (+1 test, +0 pass, +0 fail, +1 skipped). All delta is in `@shall/local-runtime` (1013 → 1014 tests, 987 → 987 pass, 26 → 27 skipped): the new opt-in `v65-real-model-queue-e2e.test.js` (1 test, default skip). The other 25 workspaces are unchanged. Skipped 29 = **27 opt-in env-gated E2E tests** (all 27 run and passed in the sweep) + `vendor/cezar` submodule uninitialized + optional playwright adapter probe (env not set in baseline). Verified against the skipped lines in the suite log. Largest workspaces: `@shall/local-runtime` 1014 / 987 pass / 27 skipped; `@shall/shall-product` 435; `@shall/shall-execute` 89 / 88 pass / 1 skip (vendor); `@shall/shall-plugins` 70 / 69 pass / 1 skip (optional probe). Per-workspace counts are in the report JSON `defaultFullSuite.perWorkspace`.

> **Note:** the always-on `v64-app-bundle-updater.test.js` writes evidence by default on macOS; the baseline was run with the **path-only** override `SHALL_V64_APP_BUNDLE_UPDATER_EVIDENCE=/tmp/w195-optin/evidence/v64-app-bundle-updater-2026-12-22.json` (not a gate). `reports/` stayed untouched; the /tmp evidence file exists (16,982 B; ok true, PROTOTYPE verdict); `git status --porcelain` empty after the suite. The tracked `reports/evidence/v64-bundle-ui-2026-12-22.json` was not modified by the default tests.

## 5. Repeats

No repeat runs were assigned for round 83; this sweep is one sequential pass per gate plus one default full suite. **One command (name-filter) correction was needed for the optional probe:** the first invocation of run 28 ran the whole `packages/shall-plugins/test/v65-local-adapters.test.js` file (10/10 tests pass, 0 fail, 5.3s, exit 0) because the plan generator read `argsExtra` from the r82 report's `optInRuns` entry, which embeds the pattern only inside `command`. After setting run 28 `argsExtra` to `--test-name-pattern=playwright live probe`, the probe was rerun (1/1 probe test pass, 0 fail, 1.3s). The recorded `optInRuns[order 28]` is the corrected filtered probe; both invocations passed. The extra 10 unfiltered tests are **not** counted in totals; the first-invocation record is preserved at `/tmp/w195-optin/runs-before-probe-filter-fix.json` and described in report `repeats.probeCorrection`. No env correction, no product/test change, no test weakened.

## 6. Defects and non-defect observations

**No new product defect observed at `d26b9c2`.** No failing assertion, error, skip or flake in the 28-run sweep; baseline `npm test` exited 0 with 0 failures. No test was weakened and no code/test edit was made. No new failure/root-cause entry to report. (Historical `defectsFound`/`defectsFoundAndFixed` entries inside some evidence JSONs are earlier-round fixed defects from the authoring workers, not new at this base; the new real-model-queue evidence has `defectsFound []`.)

Observations:

- **Gate inventory changed vs r82: +1 opt-in gate.** 29 `=== '1'` matches = 28 unique `SHALL_*` vars = 27 single-var opt-in gates + 1 non-gate keep-temp flag (`SHALL_V64_CHANNEL_ISOLATION_KEEP`). NEW `SHALL_V65_REAL_MODEL_QUEUE_E2E` in `apps/local-runtime/test/v65-real-model-queue-e2e.test.js` (1 test; optional `_EVIDENCE` only). All 27 gates and the optional probe re-ran at `d26b9c2`.
- **Range `c3dc762..d26b9c2`: 13 commits** — w193 new opt-in real local-model queue/Goals E2E and evidence/handoff; w194 round-83 registers/gap review; r82 opt-in report/handoff merge. Test diff over the range: only the new `v65-real-model-queue-e2e.test.js`; no always-on test added/removed; no product code change.
- **Default-suite growth vs r82:** 1966 / 1938 / 0 / 28 → 1967 / 1938 / 0 / 29 (+1 test, +0 pass, +0 fail, +1 skipped), all in `@shall/local-runtime`; other 25 workspaces unchanged (26 workspaces total). Skipped 29 = 27 opt-in env-gated E2E tests (all passed in sweep) + vendor + optional probe.
- **draft-live:** 1/1 pass in 22s; evidence ok true, 20 groups, 23 shots; 183-char draft survived tabs, queue view, goal picker, 409 conflict → retry, 409 lane-busy → Run next 202, delete+undo, reload; live typing probe 91 chars whole; transcript Queued → Running → Completed with deterministic worker output; no SSE/EventSource/model tokens; only the two intentional 409 console entries. `defectsFound[0]` = a defect fixed before this base (historical).
- **real-model-queue (NEW gate):** 1/1 pass in 4.8s; evidence `status passed`, ok true; preflight target installed true / not running / ps `[]`; host thermal fair, memory warning (code 2), load 8.5, battery 100% charging → not critical, proceeded; real default `runPromptRun` + real scheduler against loopback Ollama `qwen2.5:0.5b`: `attempts 1`, `status completed`, `outputText "Pong!"` (5 chars, sha256 `3289e67a…`), `workItemId null` (conversational ask only), no error; Goal `roundGuard 1/25` + exactly one `dispatch_claimed` (round 1, promptRunId `pr_7ec55dc5`); auto progress 0% then explicit test-attested `/evidence`+`/verify` → 100%; `ps ["qwen2.5:0.5b"]` after run (contextWindow 16384); cleanup all true, `/api/ps []` after; `defectsFound []`.
- **restart-recovery-live:** 2/2 tests pass in 12.3s; evidence status `VERIFIED_TEST`, 15 checks, runAt 11:33:34.159Z → completedAt 11:33:37.927Z; generations 3; `migrationsCount 66` / head `0066_v64_template_ownership` / `tableCount 174`; SIGKILL recovery claims `B-next → A-HOLD (attempts 2) → C-high → D2-active`; paused goal held across restart (resumeReleased 1); rows 7 prompts / 2 goalIds / 2 session rows, `coreCountsUnchanged true`, `duplicates false`, `sqliteIntegrity ok`; orphanCleanup `tempRootRemoved true`, `childProcessesExited 3`, `leftoverMatchingTempDirs 0`.
- **bundle-ui-live:** 12/12 tests pass in 4.8s; 3 evidence groups, 2 shots, ok true. Real `/api/v1/updates/status` returns `appBundleSafety` blocked (`unsupported_app_bundle`, reason `info_plist`, scope `managed_app_tree`, requiredCapability `signed_app_bundle_updater`); banner blocked with Check disabled, 0 enabled Preview, 0 check/preview/apply POSTs (2 status GETs only), appSnapshotUnchanged true, ownerDataUnchanged true, zero browser errors.
- **model-release-live safety:** preflight 2026-12-22T11:33:10.886Z — `qwen2.5:0.5b` installed, not resident (`/api/ps []`), tags 4 models, otherRunningModels []; thermal fair, memory pressure warning (code 2), load average 10.75, battery 100% on AC charging (not critical → proceeded). `postUnload.psModelNames []`, targetStillInstalled true; cleanup all true (unloadOk, targetStillListedAfterCleanup false, psModelNamesAfter [], tempDirRemoved, envRestored, dbClosed). Independent `/api/ps []` per run and at preflight (11:26:38Z), after sweep (11:34:33Z) and after suite (11:36:14Z); `/api/tags` 4 at all snapshots; owner port 3995 PID 46525 untouched.
- **Channel-isolation live provenance:** `source.branch swarm/v65-optin-r83`, `source.commit d26b9c28acc86056b997ffebb0bffdc88e77a367`, `trackedDirty false`; temp ports 49487/49488, `launchToBothHealthyMs 2029`; owner port 3995 listener PID 46525 untouched before/after; tempBaseKept false; both staged apps quit cleanly and restarted independently; 3/3 tests pass in 76.9s.
- **A11y counts unchanged from r82:** 28/28 combinations (7 viewports × light/dark × en/ar); 536 tab stops; 1,164 contrast text nodes with 0 failures; 56 modal dialogs; 28 Tools picker; 28 share tablist; 19 shots; all summary flags true. 82.3s wall.
- **Resource-claims host facts at 2026-12-22T11:30:08.716Z:** load average 19.7, memory pressure warning (code 2), thermal nominal, swap 15,164,044,738.56 / 16,106,127,360 = 94.15%, battery 100% on AC, cpuCount 18. Flag off: configuredConcurrency 4, observed.maxActive 4, claimsStarted 4. Flag on: beforeTighten endpointEffectiveConcurrency 1 (configured 4, profileCap 1, cpuShareCap 1, effectiveCap 1), pressure constrained with reasonCodes `[memory-warning, cpu-load-caution, swap-used-high, indexing-postponed]`; live tighten to `battery_saver`: capBefore 1 → capAfter 1 (`capWasLowered false`), afterRelease newClaimsStarted 2; processKillCallsObserved 0; modelUnloadObserved false; indexingDeferralObserved false; shutdown abortsAfterStop 1 with reason shutdown.
- **Tolerated diagnostics vary run to run; no assertion booleans flipped.** This round: auth-ui-reload ownerA expected423 `[423 GET /api/v1/prompts]` and `requestFailures []` (expectedReloadAborts [] this round); repair serverErrors `[503 GET /api/v1/updates/status, 409 POST /api/v1/repairs/apply]` with pageErrors [] and requestFailures []; queue expected conflicts `[409 PATCH /api/v1/prompts/…/queue, 409 POST /api/v1/prompts/…/send-now]` with pageErrors [] and requestFailures []; emergency only the expected 409 console entry; goals pageErrors/consoleErrors/requestFailures all [].
- **Previous-vs-current evidence comparison vs r82:** 26 shared evidence JSONs → **3,046 boolean leaves, 5 flips**; all 5 are `battery.charging false → true` in `v64-model-release-live-e2e` (`preflight`, `firstReportHostFacts`) and `v64-resource-claims` (`probeAtTestTime`, `reportFacts`, `beforeTighten.report.facts`) — host battery was at 100% and "finishing charge" this round; host-state observation, not an assertion. Check-group counts and screenshot counts identical (0 deltas). New real-model-queue evidence JSON did not exist in r82; no r82-only evidence files remain.
- **Host conditions during the sweep:** loadAverage1m 7.56 at 11:26:38Z preflight (memory normal code 1, thermal nominal, swap 15,247,930,818.56 = 94.67%) → 19.7 at resource-claims probe 11:30:08Z (warning, nominal, swap 94.15%; pressure codes include cpu-load-caution) → 8.99 after sweep 11:34:33Z (warning, fair) → 13.1 after suite 11:36:14Z (warning, fair). 0 other `node --test` processes at preflight. `/api/ps []` at all three snapshots and after every run; `/api/tags` 4; owner port 3995 PID 46525 unchanged. Sweep summed 430.3s (runner window 450.1s); default suite 95s.
- **Default-suite default writer:** the always-on `v64-app-bundle-updater.test.js` writes evidence by default on macOS; the baseline was run with the path-only override `SHALL_V64_APP_BUNDLE_UPDATER_EVIDENCE=/tmp/w195-optin/evidence/v64-app-bundle-updater-2026-12-22.json` (not a gate). `reports/` stayed untouched; the /tmp evidence file exists (16,982 B; ok true; PROTOTYPE verdict).
- **No report writes:** 0 of 28 runs had entries under `reports/` after the run; 0 restores; `dirtyAfterAllRestores 0`; full `git status --porcelain` empty after sweep and after default suite, before adding the two scoped files.
- **Evidence caveat:** most evidence JSONs embed static branch/baseCommit constants from the worker that authored the test — not this run provenance. Only `v64-channel-isolation.json` records live provenance.
- **Migration head in fresh evidence:** `0066_v64_template_ownership` (migrationsCount 66 where recorded; tableCount 174 in restart-recovery) — no migration added in this range.
- **Optional probe correction:** the first order-28 invocation (unfiltered, 10/10 pass, 5.3s) was superseded by a rerun with `--test-name-pattern=playwright live probe` (1/1 pass, 1.3s); both passed; totals count only the corrected probe run. See §5.
- **Timeline note:** the delegation depth has no timeline tool; the assigned tree/task IDs were recorded in the report only (tree `tree-4f4d64d567ae884a`, task `v65-optin-r83`).

## 7. Limits

- Single sequential run per gate at `d26b9c2` (28 recorded runs: 27 opt-in gates including the new `SHALL_V65_REAL_MODEL_QUEUE_E2E` + optional playwright probe); no assigned repeat runs. One extra superseded unfiltered probe invocation (10 tests, all pass) is documented in `repeats.probeCorrection` and not counted in totals.
- Most evidence JSONs' `branch`/`baseCommit` fields are static constants from the authoring worker, not live provenance; only channel isolation records live provenance. All opt-in evidence files were freshly produced at worktree HEAD `d26b9c2` during this sweep; updater evidence during the default suite.
- Cold GUI and channel isolation launch real AppKit apps via LaunchServices. Both passed and quit cleanly; no staged test hosts remained. Installed owner app (port 3995 listener PID 46525) was not touched; per-run owner PID stayed the same.
- a11y matrix is automated headless Chromium only (no VoiceOver/screen-reader, physical device, WKWebView, or WCAG-conformance claim).
- Real Google accounts / external SaaS / owner data were not used; loopback test IdP/OAuth and temp SQLite only.
- Resource-claims E2E reads point-in-time real host facts and asserts cap derivation, not fixed magnitudes. At 11:30:08Z host load 19.7 / swap 94.15% / memory warning / thermal nominal produced cpuShareCap 1 and pressure `constrained` with `cpu-load-caution`/`memory-warning`/`swap-used-high`/`indexing-postponed`. No model unload or indexing-deferral consumer exists at this base.
- model-release-live: single live run against local Ollama loopback (`127.0.0.1:11434`). Only pre-installed `qwen2.5:0.5b` was loaded and unloaded; idle time compressed by injecting `scheduler.now` rather than waiting 10 real minutes. Host at preflight was thermal fair / memory warning / load avg 10.75 (not critical, so it ran). No pull/download/install/delete/external network.
- real-model-queue (NEW): single live run on this Mac against local Ollama loopback (`127.0.0.1:11434`) only; pre-installed tiny `qwen2.5:0.5b`; one conversational `ask` prompt in the real auth-gated temp runtime with the default `runPromptRun` worker and `DurablePromptScheduler`. No pull/download/install/delete; only warm-residency unload of `qwen2.5:0.5b` in `finally` (target was not resident at preflight). Conversational ask mode only: no execute/autonomous coding agent, no tools, no work item, no shell; no UI/browser (in-process `app.request` + loopback IdP). Goal progress was evidence-verified by an explicit test-attested `/evidence` + `/verify` call, not automatic; after-run progress was 0%. Not a soak/multi-model/restart test. Output is model-generated and was asserted non-empty + contains requested token `pong` (exact content not guaranteed).
- provider-ui: headless Chromium 1440×900; loopback auth IdP + OAuth provider; injected per-account memory vault seam (not macOS Keychain); same-browser-profile account switching and shared-workspace browser behavior not exercised.
- outbox-live: headless Chromium 1440×900 light theme; a truly offline context cannot reach the loopback runtime, so enqueue/reconnect is exercised with `navigator.onLine=false` + a real offline event while only `POST /api/v1/prompts` is network-aborted via `page.route`; `autoStartScheduler:false`; no physical device/service-worker/lost-connection test.
- bundle-ui-live: headless Chromium 1440×900 desktop viewport + a 1440×2400 screenshot viewport; light theme only; real `/v3` UI, real `GET /api/v1/updates/status`, real engine on a temp bundle-shaped managed install; no browser-level route interception.
- restart-recovery-live: deterministic injected fake model worker only (no LLM/real execution correctness); per-child injected in-memory credential vault (not real Keychain); loopback test IdP + loopback PKCE OAuth provider test seams only; at-least-once for the interrupted work item (no exactly-once external side effects claimed); compressed scheduler timing (leaseMs 2000, heartbeatMs 200, pollMs 15, concurrency 1); no browser UI.
- draft-live: headless Chromium 1440×900 desktop only; deterministic gated worker body via the existing `scheduler.worker` seam (no model inference/provider/tool/network); real auth gate + loopback IdP + real `DurablePromptScheduler` + real client DOM; localStorage persistence verified across a same-context page reload only (not app quit/restart, not IndexedDB, not cross-device sync); transcript updates are polling `GET /conversations/:id/messages` (no SSE/EventSource/model tokens); the two 409s are intentional; `queueUndoWindowMs 120000`; timing-driven in-progress typing probe.
- Default suite duration 95s / sweep summed runner wall 430.3s are single observations (0 other `node --test` processes at preflight; host load 7.56–19.7).
- Logs/evidence/screenshots live under `/tmp/w195-optin` (not committed): 29 logs, 27 evidence JSONs (26 opt-in + 1 updater), 174 screenshots. This report JSON and handoff are the only committed artifacts. `node_modules/` is present in this worktree (gitignored, from `npm ci`).
- Timeline IDs from the assignment: tree `tree-4f4d64d567ae884a`, task `v65-optin-r83` (no timeline tool at this delegation depth).
