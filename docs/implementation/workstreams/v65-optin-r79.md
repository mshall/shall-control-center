# V6.5 opt-in acceptance E2E regression sweep at ef04174 (round 79)

**Status:** ALL GREEN — 25/25 opt-in env-gated E2E gates (including the **new** `SHALL_V64_RESTART_RECOVERY_E2E` combined real-process restart recovery gate) plus the optional playwright adapter probe pass on one sequential sweep at `ef04174` (26/26 runs, 63/63 node tests, 0 fail, 0 skipped); default full `npm test` exit 0 (1955 tests / 1928 pass / 0 fail / 27 skipped, 26 workspaces). Gate inventory vs r76: **27 `=== '1'` matches = 26 unique vars = 25 single-var gates + 1 non-gate keep-temp flag** (`SHALL_V64_CHANNEL_ISOLATION_KEEP`); new gate = `SHALL_V64_RESTART_RECOVERY_E2E`. `SHALL_V64_EXEC_ENV` does **not** exist — the new `v64-exec-env.test.js` has 4 always-on tests that passed in the default suite. All runs wrote to `/tmp/w179-optin` only — 0 report writes, no `git checkout -- reports` needed. No code/test edits.
**Worker:** w179-optin-r79 · **Branch:** `swarm/v65-optin-r79` · **Base:** `ef04174031805c938c4478bbd1d3851deb36807d` (`docs(v64): record combined restart recovery E2E merge`)
**Worktree:** `.worktrees/worker-179-optin-r79` · **Timeline:** tree `tree-4f4d64d567ae884a` · task `v65-optin-r79`
**As of:** 2026-12-22 09:37 UTC (13:37 Asia/Dubai)
**Machine-readable report:** `reports/evidence/v65-optin-r79-2026-12-22.json` (per-run command, env, duration, counts, evidence metadata, evidence digest and highlights)

> **Headline:** every gate that passed at r76 (`6c660c5`) still passes at `ef04174`, plus the new `SHALL_V64_RESTART_RECOVERY_E2E` gate: 2/2 tests (1 always-on static seam + 1 live combined restart E2E) against 3 real child generations and a production `src/server.js` env-only smoke. All boolean evidence leaves present in both r76 and r79 evidence JSONs are unchanged (0 flips); evidence check-group and screenshot counts are identical. Default baseline grew **+6 tests / +5 pass / +1 skipped** vs r76 (1949 / 1923 / 0 / 26 → 1955 / 1928 / 0 / 27), all in `@shall/local-runtime` (new always-on `v64-exec-env.test.js` 4 tests + `v64-restart-recovery.test.js` 2 tests: 1 always-on, 1 opt-in skipped in baseline).
>
> **Note:** the host was under load ~8.7–15.2 (memory pressure warning code 2; thermal fair) throughout the sweep; another worker was active. No run failed. `model-release-live` proceeded under its own guard (thermal fair / memory warning is not critical) and cleaned up; `/api/ps` was `[]` before the sweep, after the sweep and after the suite. No product defect observed.

## 1. Scope files

Only these two files are new (no code/test edits, no other docs):

| File | Change |
| --- | --- |
| `reports/evidence/v65-optin-r79-2026-12-22.json` | New machine-readable report: environment, host snapshots, method, gate inventory, per-run order/command/env/exitCode/duration/node counts/evidence metadata/evidence digest/highlights, totals, default full suite, observations and limits. |
| `docs/implementation/workstreams/v65-optin-r79.md` | This handoff. |

`npm ci --no-audit --no-fund` created `node_modules/` in this worktree (gitignored; 65 packages, 1s). No manifest, lockfile or other file changed. `git status --porcelain` was empty before the sweep, after the sweep and after the default suite — until the two scoped files were added. No merge, no push, no `main` edit.

## 2. Environment and method

- `darwin arm64`, macOS 27.0.1 (26A434); `node v24.15.0`; `npm 11.12.1`; **`playwright-core 1.66.1`** from the root dependency after `npm ci`; Chromium `161.0.8219.4` (`~/Library/Caches/ms-playwright/chromium-1260/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`).
- Gate inventory: `grep -rhoE "process\.env\.[A-Z0-9_]+ *=== *'1'" apps/local-runtime/test packages/*/test` → **27 matches = 26 unique vars = 25 single-var `SHALL_V64_*`/`SHALL_V65_*` E2E gates + 1 non-gate keep-temp option (`SHALL_V64_CHANNEL_ISOLATION_KEEP`)**, plus the optional two-var playwright adapter probe (path vars, not `=== '1'` gates). **New since r76: `SHALL_V64_RESTART_RECOVERY_E2E`** (`apps/local-runtime/test/v64-restart-recovery.test.js`, 2 matches / 1 var). All 24 prior gates re-run unchanged, plus this one.
- **No `SHALL_V64_EXEC_ENV` gate exists** (`grep` → 0 matches in `apps/local-runtime/test` + `packages/shall-plugins/test`). New `v64-exec-env.test.js` = 4 always-on A09 env tests, no `=== '1'` gate; it ran and passed inside the default full suite.
- Env/screenshot names were re-checked per test file against source before the sweep: the sweep plan was generated from r76's verified env map, with all paths remapped to `/tmp/w179-optin` and this worktree; the new gate uses `SHALL_V64_RESTART_RECOVERY_E2E` / `SHALL_V64_RESTART_RECOVERY_EVIDENCE` only (no screenshot env).
- **Sequential**, one test file per `node --test --test-reporter=spec <file>` invocation (optional probe with `--test-name-pattern='playwright live probe'`); all evidence/screenshot env overrides pointed at `/tmp/w179-optin` (see report for exact strings). All inherited `SHALL_*` vars were stripped; only the per-run env overrides were added. After each run: inspect `git status --porcelain -- reports` — it was empty after every one of the 26 runs (`reportsChangedBeforeRestore 0`, `dirtyAfterRestore 0`); no untracked report removal or `git checkout -- reports` was needed. Full `git status --porcelain` was empty after the sweep and after the default suite.
- No real Google/OAuth credentials, owner data, owner ports or installed apps were used (gated loopback test IdP/OAuth provider, temp SQLite, dynamic ports, as authored). Installed owner apps (port 3995 listener PID 11836; Dev on 3996) were left untouched before/after.
- Evidence caveat: most evidence JSONs embed **static branch/baseCommit constants** from the worker that authored the test — not this run's provenance. Only `v64-channel-isolation.json` records live provenance: `source.branch swarm/v65-optin-r79`, `source.commit ef04174031805c938c4478bbd1d3851deb36807d`, `trackedDirty false`. All 24 opt-in evidence files were freshly written during this sweep (2026-12-22 09:25:47–09:32:43Z); the app-bundle-updater evidence was written during the default suite (09:33:50Z).
- Artefacts: `/tmp/w179-optin/logs` (27 logs: 26 sweep logs + the default-suite log), `/tmp/w179-optin/evidence` (24 opt-in JSON + 1 app-bundle-updater JSON from the default suite), `/tmp/w179-optin/screenshots` (151 files) — **not committed**. The report JSON carries per-run command/env strings plus counts and highlights.
- Host snapshots (`hostSnapshots` in the report): preflight 09:24:41Z load 15.22 / memory warning (code 2) / thermal fair; after sweep 09:32:59Z load 9.54 / warning / fair; after suite 09:34:59Z load 9.34 / warning / fair. `/api/ps` was `[]` and `/api/tags` listed 4 installed models at all snapshots (qwen2.5:0.5b installed); owner port 3995 listener PID 11836 unchanged at all snapshots.

### Exact command pattern

```bash
# representative opt-in gate (all 26 exact command+env strings are in report optInRuns[])
SHALL_V64_AUTH_UI_E2E=1 \
SHALL_V64_AUTH_UI_E2E_EVIDENCE=/tmp/w179-optin/evidence/v64-auth-ui-reload-live-e2e-2026-12-22.json \
SHALL_V64_AUTH_UI_E2E_SCREENSHOT_DIR=/tmp/w179-optin/screenshots/auth-ui-reload \
node --test --test-reporter=spec apps/local-runtime/test/v64-auth-ui-reload.test.js

# the NEW gate (combined real-process restart recovery)
SHALL_V64_RESTART_RECOVERY_E2E=1 \
SHALL_V64_RESTART_RECOVERY_EVIDENCE=/tmp/w179-optin/evidence/v64-restart-recovery-2026-12-22.json \
node --test --test-reporter=spec apps/local-runtime/test/v64-restart-recovery.test.js

# gates whose evidence/screenshot env names do NOT carry the _E2E suffix (see report optInRuns[].env)
SHALL_V65_GOALS_LIFECYCLE_E2E=1 \
SHALL_V65_GOALS_LIFECYCLE_EVIDENCE=/tmp/w179-optin/evidence/v65-goals-lifecycle-e2e-2026-12-22.json \
SHALL_V65_GOALS_LIFECYCLE_SCREENSHOT_DIR=/tmp/w179-optin/screenshots/goals \
node --test --test-reporter=spec apps/local-runtime/test/v65-goals-lifecycle-e2e.test.js

SHALL_V65_LIVE_UI_E2E=1 \
SHALL_V65_E2E_EVIDENCE=/tmp/w179-optin/evidence/v65-live-ui-e2e-2026-12-22.json \
SHALL_V65_E2E_SCREENSHOT_DIR=/tmp/w179-optin/screenshots/live-ui \
node --test --test-reporter=spec apps/local-runtime/test/v65-live-ui-e2e.test.js

SHALL_V65_A11Y_E2E=1 \
SHALL_V65_A11Y_EVIDENCE=/tmp/w179-optin/evidence/v65-a11y-matrix-2026-12-22.json \
SHALL_V65_A11Y_SCREENSHOT_DIR=/tmp/w179-optin/screenshots/a11y \
node --test --test-reporter=spec apps/local-runtime/test/v65-a11y-matrix.test.js

# model release live gate (qwen2.5:0.5b installed + not resident first)
SHALL_V64_MODEL_RELEASE_E2E=1 \
SHALL_V64_MODEL_RELEASE_E2E_EVIDENCE=/tmp/w179-optin/evidence/v64-model-release-live-e2e-2026-12-22.json \
node --test --test-reporter=spec apps/local-runtime/test/v64-model-release-live-e2e.test.js

# optional adapter probe
SHALL_V65_PLAYWRIGHT_CORE_PATH="$PWD/node_modules/playwright-core" \
SHALL_V65_PLAYWRIGHT_EXECUTABLE_PATH="$HOME/Library/Caches/ms-playwright/chromium-1260/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing" \
node --test --test-reporter=spec '--test-name-pattern=playwright live probe' \
  packages/shall-plugins/test/v65-local-adapters.test.js

# baseline (all opt-in SHALL_* stripped; only the path-only evidence override for the default-on updater test)
SHALL_V64_APP_BUNDLE_UPDATER_EVIDENCE=/tmp/w179-optin/evidence/v64-app-bundle-updater-2026-12-22.json \
npm test
```

## 3. Opt-in run results (batch, sequential, at ef04174)

| # | Gate | Test file | Result | Wall | Tests → P/F/S | Evidence |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `SHALL_V64_AUTH_UI_E2E=1` | `v64-auth-ui-reload.test.js` | ✅ pass | 5.6s | 11 → 11/0/0 | ok, 10 groups, 4 shots |
| 2 | `SHALL_V64_EMERGENCY_E2E=1` | `v64-emergency-e2e.test.js` | ✅ pass | 6.4s | 1 → 1/0/0 | ok, 17 groups, 6 shots |
| 3 | `SHALL_V64_REPAIR_E2E=1` | `v64-repair-live-e2e.test.js` | ✅ pass | 3.4s | 1 → 1/0/0 | ok, 12 groups, 7 shots |
| 4 | `SHALL_V64_SHARES_E2E=1` | `v64-shares-live-e2e.test.js` | ✅ pass | 3s | 1 → 1/0/0 | ok, 17 groups, 5 shots |
| 5 | `SHALL_V64_MYSHARES_E2E=1` | `v64-myshares-live-e2e.test.js` | ✅ pass | 6.6s | 1 → 1/0/0 | ok, 14 groups, 6 shots |
| 6 | `SHALL_V64_MIGRATION_E2E=1` | `v64-owner-migration-live-e2e.test.js` | ✅ pass | 5.7s | 1 → 1/0/0 | ok, 11 groups, 9 shots |
| 7 | `SHALL_V64_UPDATES_E2E=1` | `v64-updates-apply-e2e.test.js` | ✅ pass | 6.6s | 3 → 3/0/0 | ok, 10 groups, 9 shots |
| 8 | `SHALL_V65_CONNECTIONS_E2E=1` | `v65-connections-live-e2e.test.js` | ✅ pass | 4.8s | 1 → 1/0/0 | ok, 16 groups, 7 shots |
| 9 | `SHALL_V65_LIVE_UI_E2E=1` | `v65-live-ui-e2e.test.js` | ✅ pass | 14.1s | 1 → 1/0/0 | ok, 13 groups, 10 shots |
| 10 | `SHALL_V65_ICON_E2E=1` | `v65-icon-live-e2e.test.js` | ✅ pass | 20.8s | 1 → 1/0/0 | ok, 13 groups, 12 shots |
| 11 | `SHALL_V65_QUEUE_E2E=1` | `v65-queue-browser-e2e.test.js` | ✅ pass | 13.7s | 1 → 1/0/0 | ok, 11 groups, 13 shots |
| 12 | `SHALL_V65_GOALS_LIFECYCLE_E2E=1` | `v65-goals-lifecycle-e2e.test.js` | ✅ pass | 4.1s | 1 → 1/0/0 | ok, 9 groups, 3 shots |
| 13 | `SHALL_V65_A11Y_E2E=1` | `v65-a11y-matrix.test.js` | ✅ pass | 84.1s | 1 → 1/0/0 | ok, summary 28/28, 19 shots |
| 14 | `SHALL_V64_SWITCH_E2E=1` | `v64-switch-live-e2e.test.js` | ✅ pass | 18s | 2 → 2/0/0 | ok, 13 groups, 5 shots |
| 15 | `SHALL_V64_RESOURCE_CLAIMS_E2E=1` | `v64-resource-claims-e2e.test.js` | ✅ pass | 5.9s | 1 → 1/0/0 | ok, 0 shots |
| 16 | `SHALL_V64_CAPTURE_E2E=1` | `v64-capture-live-e2e.test.js` | ✅ pass | 9s | 1 → 1/0/0 | ok, 23 groups, 11 shots |
| 17 | `SHALL_V64_OUTBOX_E2E=1` | `v64-outbox-live-e2e.test.js` | ✅ pass | 41.8s | 1 → 1/0/0 | ok, 9 groups, 8 shots |
| 18 | `SHALL_V64_APP_BUNDLE_E2E=1` | `v64-app-bundle-update-e2e.test.js` | ✅ pass | 3.5s | 1 → 1/0/0 | ok, refusal `unsupported_app_bundle`, 0 shots |
| 19 | `SHALL_V64_SIMNAME_E2E=1` | `v64-simname-isolation.test.js` | ✅ pass | 5.6s | 10 → 10/0/0 | written (no ok field), 11 groups, 6 shots |
| 20 | `SHALL_V64_CHANNEL_ISOLATION=1` | `v64-channel-isolation.test.js` | ✅ pass | 81.3s | 3 → 3/0/0 | verdict `pass`, live provenance, 0 shots |
| 21 | `SHALL_V64_COLD_GUI=1` | `v64-stable-package-cold.test.js` | ✅ pass | 38.6s | 2 → 2/0/0 | log only (0 evidence JSON) |
| 22 | `SHALL_V64_PROVIDER_UI_E2E=1` | `v64-provider-ui-live-e2e.test.js` | ✅ pass | 7s | 1 → 1/0/0 | ok, 9 groups, 9 shots |
| 23 | `SHALL_V64_MODEL_RELEASE_E2E=1` | `v64-model-release-live-e2e.test.js` | ✅ pass | 18.7s | 1 → 1/0/0 | status `passed`, ok, 0 shots (n/a) |
| 24 | `SHALL_V64_BUNDLE_UI_E2E=1` | `v64-bundle-ui.test.js` | ✅ pass | 4.2s | 12 → 12/0/0 | ok, 3 groups, 2 shots |
| 25 | **`SHALL_V64_RESTART_RECOVERY_E2E=1`** (NEW) | `v64-restart-recovery.test.js` | ✅ pass | 15.6s | 2 → 2/0/0 | status `VERIFIED_TEST`, 15 checks, 0 shots |
| 26 | `SHALL_V65_PLAYWRIGHT_CORE_PATH` + `SHALL_V65_PLAYWRIGHT_EXECUTABLE_PATH` (optional) | `v65-local-adapters.test.js` | ✅ pass | 2.4s | 1 → 1/0/0 | log only (0 evidence JSON) |

**Totals:** 26 runs, **26 pass, 0 fail**; 63 tests, **63 pass, 0 fail, 0 skipped**; **430.5s** summed final runner wall (431.9s sweep runner window 09:25:41.800–09:32:53.744Z) / 429,424.2ms summed Node-reported test duration; 151 screenshot files; 24 opt-in evidence JSON files (+1 app-bundle-updater JSON from the default suite); **0 report writes / 0 restores needed**; `git status --porcelain` empty after the sweep and after the default suite.

### Key evidence outputs (per gate, condensed; full JSON and digest in the report)

- **auth-ui-reload** — 11/11 tests pass (10 always-on A08 VM/static + 1 live Chromium two-account IdP E2E); 10 evidence groups; 4 shots. ownerA pageErrors 0, one tolerated background navigation abort (requestFailures = expectedReloadAborts = `GET /api/v1/plugins/adapters/status net::ERR_ABORTED`), only the expected 423 `GET /api/v1/prompts` console entry; otherB diagnostics all zero; revoking the other session leaves it 401 session/revoked, current session still works; wrong-account reauth → 403 `auth/reauth-account-mismatch`, stays locked; unlock rotates the session and other account stays signed in.
- **emergency** — 17 check groups; 6 shots. 7 emergency controls with scope matrix; confirm-while-pending **409**; acknowledge → `confirmed`; resume; Pause Workspace freeze; audit mirror 4 rows; effects report 2 irreversible; mobile 390 `innerWidth 390 == scrollWidth 390`; `zeroPageErrors true`; desktop console only the expected 409.
- **repair** — 12 check groups; 7 shots. Preview `needsConfirmation 5` + `manual 1`; stale → **409 `repair/plan-stale`**; apply **200 `applied` `verified true`** (5 actions, 4 backup copies, `allVerificationPassed`); `ownerDb.byteIdentical true`; log archive **5,244,928 B** with matching digest; audit newest applied/verified, previous refused `repair/plan-stale`; browser pageErrors 0, requestFailures 0, only the pre-existing unrelated 503 updates/status and the expected 409 apply entry.
- **shares** — 17 check groups; 5 shots. Create share 201; duplicate → **409 `shares/already-exists`**; revoke 200; B access after revoke 404 `authz/not-found`; owner requestFailures = 1 tolerated background abort (`GET /api/v1/plugins/adapters/status net::ERR_ABORTED`), toleratedNavigationAborts owner = that same abort, recipient `[]`; console only the expected 409 `POST /api/v1/shares`; recipient clean before/after revoke; read-only recipient write 404 and manage-shares 403.
- **myshares** — 14 check groups; 6 shots. Recipient B empty → active share after grant → revoked; `recipientCannotUseOwnerRevoke` 403 `shares/forbidden`; owner revoke 200; recipient next context 404 `authz/not-found`; owner consoleErrors/pageErrors/httpErrors/requestFailures all 0; recipient 3 expected 403s (2 auth/migration/status + 1 updates/status), pageErrors 0, requestFailures 0.
- **migration** — 11 check groups; 9 shots. `consoleErrorCount 0`, `pageErrorCount 0`, no httpErrors, no requestFailures; signed-out preview → verify loopback Google identity → ready preview → link → normal sign-in and status → rollback → blocked `account/inactive` preview → recovery and re-link.
- **updates** — 3 tests (2 unit + 1 live); 10 check groups; 9 shots. Preview `1.1.0` (candidate `1.1.0-d080c5552ada`); apply 200 `dataPreserved true`; rollback to 1.0.0; **activeTaskGate blocks** (UI Install blocked — active tasks are running, `active_tasks_running`); applyAfterIdle 200 to 1.1.0; final installed 1.1.0; `ownerDataSha256Unchanged true`; browser consoleErrors/pageErrors/requestFailures/httpErrors 0.
- **connections** — 16 check groups; 7 shots. 9 provider cards; 3 intentional callback server errors (400 wrong state, 403 denied, 409 replayed); pageErrors 0, requestFailures 0; replay 409 `attempt_replayed`; denied 403 `authorization_denied`; wrongState 400 `state_mismatch`; binding-only admission 200; 18 secret values checked, 0 leaks.
- **live-ui** — 13 check groups; 10 shots. Mobile 390 no horizontal overflow (`innerWidth 390 == docScrollWidth 390 == bodyScrollWidth 390`, also after queue); mobile plugins no overflow; `desktopConsoleErrors 0`; unconfigured updates root shows `update_root_not_configured` with 1 expected 503 console entry.
- **icon** — 13 check groups; 12 shots. All 40 `/plugin-icons/*.svg` 200, total **44,722 B**, all sha256 match; mobile 390 all 40 cards bundled, `innerWidth 390 == docScrollWidth 390`; desktop console all zero; externalRequests 0.
- **queue** — 11 check groups; 13 shots. Two expected 409 console entries (queue revision conflict, lane busy), `consoleErrorsNonConflict 0`; pageErrors 0, requestFailures 0; edit conflict → saved revision 3 → delete/undo → send-now parallel → goal attach/pause/resume → progress 50%.
- **goals-lifecycle** — 9 check groups; 3 shots. 6 goal route mutations all 200 (activate, transition, meet-checkpoint, complete, archive, restore); pageErrors/consoleErrors/requestFailures 0; exact env names `SHALL_V65_GOALS_LIFECYCLE_EVIDENCE` / `SHALL_V65_GOALS_LIFECYCLE_SCREENSHOT_DIR`, `/tmp` only, no rerun.
- **a11y** — **28/28** combinations (7 viewports × light/dark × en/ar); **536 Tab stops checked**; **1,164 contrast text nodes, 0 failures**; 56 modal dialogs; 28 Tools picker; 28 share tablist; 19 screenshots; all summary flags true (same counts as r76).
- **switch** — 1 always-on A07 static contract + 1 live Chromium E2E pass; 13 check groups; 5 shots. 3 redirect chains; main-frame paths only `/v3`; **`navigationAborts []`**; mainPage and simultaneousAPage pageErrors/consoleErrors/httpErrors/requestFailures 0; other-account requests 404 `authz/not-found`; authEpoch captured.
- **resource-claims** — evidence ok true. Flag off: maxActive 4. Flag on real host facts at **2026-12-22T09:29:01.484Z** (load avg **8.69**, memory pressure **warning code 2**, thermal **fair**, battery 100% on AC, cpuCount 18, swap 11,340,024,381.44 / 12,884,901,888 = **88.01%**) → `beforeTighten` endpointEffectiveConcurrency **1** (configured 4, profileCap 1, cpuShareCap 4, derivedCpuShareCap 4, effectiveCap 1), pressure `constrained` (`thermal-fair`, `memory-warning`, `swap-used-high`, `indexing-postponed`); live tighten to `battery_saver`: capBefore 1 → capAfter 1 (`capWasLowered false`), afterRelease newClaimsStarted 2; `processKillCallsObserved 0`; `modelUnloadObserved false`, `indexingDeferralObserved false`; shutdown aborts 1 with reason `shutdown`.
- **capture** — 23 check groups; 11 shots; `defectsFound []`. Audit sink 26 rows (9 actions), `noPathOrDigest true`; audit event sequence preview_created → permission_requested → permission_resolved → consent_granted → preview_revoked; no path/fileName/digest in the audit panel; owner 5 expected 400/403 console entries and recipient 3 expected (1 capture 404 + 2 background 403); pageErrors 0, owner 1 tolerated background navigation abort (`GET /api/v1/emergency/stops net::ERR_ABORTED`), recipient requestFailures 0.
- **outbox-live** — 9 check groups; 8 shots. Indicator visible in unified sidebar at **251×53**. Online send → outbox 0. Truly offline (`context.setOffline(true)`) → indicator `offline`; `navigator.onLine=false` + aborted `POST /api/v1/prompts` → fallback `POST /api/v1/outbox` with the **same commandId + deep-equal payload**; pending 1; duplicate 200 `duplicate true`. Reconnect → `acked`, exactly 1 prompt row; conflict → Accept server version → `accepted_remote` + `acked`; failed (`model/not-found`) → Discard. Diagnostics: pageErrors 0, unexpectedConsoleErrors 0, unexpectedHttpErrors 0, consoleErrorsAllowed 3, `navigationAbortedRequests 1` (background GET adapters/status) and 3 deliberate requestFailures.
- **app-bundle-update** — 1 characterization test pass; evidence ok true. Verdict: **SAFETY GUARD — app-bundle updates are refused `unsupported_app_bundle` before consent/mutation; ad-hoc signature preserved; `signedAppBundleUpdater false`**.
- **simname** — 10/10 tests pass (9 always-on + 1 live Chromium E2E); 11 check groups; 6 shots; evidence JSON has no top-level `ok` field (written after all assertions); two Chromium contexts kept sidebar/search/backlog/draft data separate; notification scoping: own 200 and foreign 404 for both accounts; owner-only background paths skipped for the live scoping account; unchanged 10 tests at this base.
- **channel-isolation** — 2 always-on contract tests + 1 live packaged-app E2E pass; verdict **`pass`**; live provenance `source.branch swarm/v65-optin-r79`, `source.commit ef04174031805c938c4478bbd1d3851deb36807d`, `trackedDirty false`. Staged Stable + Development launched via LaunchServices on temp ports **50950 / 50951** (`launchToBothHealthyMs 2019`); owner port 3995 listener PID **11836** untouched before/after; both quit cleanly and restarted independently; `tempBaseKept false`.
- **cold-gui** — 1 always-on launcher test + 1 live packaged GUI test pass; log only (0 evidence JSON); 38.6s wall.
- **provider-ui** — 9 check groups; 9 shots. Two org-owner Chromium contexts A/B with separate sessions; A connects **Provider Account A-One**, adds A-Two, Make default (200), disconnects A-Two, restores A-One default (200); B isolated and connects B-One; Installed-tab non-owner note shown with 0 Create plugin controls and 0 denied owner-only requests; 18 secret values checked, 0 leaks; both contexts console `allZero`; 3 PKCE token exchanges.
- **model-release-live** — evidence `status passed`, `ok true`. Preflight at **09:32:12.811Z**: `qwen2.5:0.5b` installed, not running, `/api/ps []`, 4 tags, otherRunningModels []; host thermal **fair**, memory pressure **warning (code 2)**, load average **10.88**, battery 100% on AC, swap 87.95% (not critical → proceeded). Load via `POST /api/v1/runtime/ollama/load` 200 done (`routeDefaultContextWindowObserved 4096`, keepAlive `10m`); before idle advance `idleMs 6000` with `releaseIdleModelIds []`; injected-clock advance **660000 ms** (expected idle 666000 ms) → `releaseIdleModelIds ['qwen2.5:0.5b']`; postUnload `/api/ps []`, `targetStillInstalled true`; cleanup `unloadOk true`, `targetStillListedAfterCleanup false`, `psModelNamesAfter []`, `tempDirRemoved true`, `envRestored true`, `dbClosed true`. External `/api/ps` re-check after the whole sweep (09:32:59Z) and after the default suite (09:34:59Z): `[]`; `/api/tags` still lists 4 installed models.
- **bundle-ui-live** — 12/12 tests pass (11 always-on D08 UI tests + 1 live Chromium E2E); 3 evidence check groups; 2 shots; evidence ok true. Real `GET /api/v1/updates/status` (no browser route interception) returns `appBundleSafety {ok false, code unsupported_app_bundle, scope managed_app_tree, reason info_plist, path Contents/Info.plist, target null, requiredCapability signed_app_bundle_updater}`. Settings opens with `data-update-app-bundle=disabled` + `data-update-app-bundle-source=status`, phase `blocked`, exact statement visible, **Check disabled**, 0 enabled Preview, 0 apply/ask-install/confirm-install controls; same after reload. **0 check/preview/apply POSTs** (2 status GETs only); final installedVersion 3.0.0, revision 0, pendingConsent false, `candidateTargetWritten false`, `appSnapshotUnchanged true`, `ownerDataUnchanged true`, consoleErrors/pageErrors/requestFailures 0, serverConsoleMessages 0. Screenshots under `/tmp/w179-optin/screenshots/bundle-ui`.
- **restart-recovery-live (NEW)** — 2/2 tests pass (1 always-on static seam test + 1 opt-in combined real-process E2E); evidence `status VERIFIED_TEST`, 15 checks, 0 shots (n/a); runAt 09:32:38.090Z → completedAt 09:32:43.407Z. 3 real child generations on a temp dataDir/SQLite + temp HOME/TMPDIR, plus a production `src/server.js` env-only smoke (booted; PORT=0 health 200, workspaces 200, dataDir honored, SIGTERM exit 0); `migrationsCount 65` (head `0065_v64_ownership_columns`), `tableCount 174`. Graceful SIGTERM: live session survives; locked session stays locked (423 data, 401 `session/locked` on `/me`); hydrated connection keeps the same `conn_…` id and reports **Reconnect required** (`credential_missing`) until a loopback PKCE reconnect reuses the same id → Connected. SIGKILL of a held running prompt → after lease expiry gen3 startup recovery claims **B-next → A-HOLD (attempts 2) → C-high → D2-active**; paused-goal D1 stays waiting with no claim until explicit resume releases **1** → D1 completes attempts 1. 7 prompts / 2 goals / 2 sessions; `coreCountsUnchanged true`, `duplicates false`, `sqliteIntegrity ok`; `activeProjectPersisted true` and queue command ledger replay idempotent; `orphanCleanup`: `tempRootRemoved true`, `childProcessesExited 3`, `leftoverMatchingTempDirs 0`.
- **playwright-probe** — real Chromium via plugin adapter: 1 test pass, 2.4s; log only.

## 4. Baseline default full suite (`npm test`, no opt-in env)

| Metric | Value |
| --- | --- |
| Exit code | **0** |
| Duration | 103.8s wall (09:33:05.661Z → 09:34:49.438Z UTC); summed workspace `duration_ms` 102,058.2 |
| Workspaces run | 26 |
| Tests | **1955** |
| Pass | **1928** |
| Fail | **0** |
| Skipped | **27** |
| Cancelled / todo | 0 / 0 |

At r76 (`6c660c5`) the baseline was 1949 tests / 1923 pass / 0 fail / 26 skipped. Now: **1955 / 1928 / 0 / 27** (+6 tests, +5 pass, +1 skipped, +0 fail). All delta is in `@shall/local-runtime` (996 → 1002 tests, 972 → 977 pass, 24 → 25 skipped): new test files `v64-exec-env.test.js` (4 always-on tests) and `v64-restart-recovery.test.js` (2: 1 always-on static + 1 opt-in live skipped in baseline). The other 25 workspaces are unchanged. Skipped 27 = **25 opt-in env-gated E2E tests** (all 25 run and passed in the sweep) + `vendor/cezar` submodule uninitialized + optional playwright adapter probe (env not set in baseline). Verified against the 27 skipped lines in the suite log. Largest workspaces: `@shall/local-runtime` 1002 / 977 pass / 25 skipped; `@shall/shall-product` 435; `@shall/shall-execute` 89 / 88 pass / 1 skip (vendor); `@shall/shall-plugins` 70 / 69 pass / 1 skip (optional probe). Per-workspace counts are in the report JSON `defaultFullSuite.perWorkspace`.

> **Note:** the always-on `v64-app-bundle-updater.test.js` writes evidence by default on macOS; the baseline was run with the **path-only** override `SHALL_V64_APP_BUNDLE_UPDATER_EVIDENCE=/tmp/w179-optin/evidence/v64-app-bundle-updater-2026-12-22.json` (not a gate). `reports/` stayed untouched; the /tmp evidence file exists (16,982 B; ok true, PROTOTYPE verdict); `git status --porcelain` empty after the suite. The tracked `reports/evidence/v64-bundle-ui-2026-12-22.json` was not modified by the default tests.

## 5. Repeats

No repeat runs were assigned for round 79; this sweep is one sequential pass per gate plus one default full suite. No env correction or other rerun was needed.

## 6. Defects and non-defect observations

**No new product defect observed at `ef04174`.** No failing assertion, error, skip or flake in the 26-run sweep; baseline `npm test` exited 0 with 0 failures. No test was weakened and no code/test edit was made. No new failure/root-cause entry to report. (Historical `defectsFound`/`defectsFoundAndFixed` entries inside some evidence JSONs are earlier-round fixed defects from the authoring workers, not new at this base.)

Observations:

- **Gate inventory: one new gate.** 27 `=== '1'` matches = 26 unique `SHALL_*` vars = 25 single-var opt-in gates + 1 non-gate keep-temp flag (`SHALL_V64_CHANNEL_ISOLATION_KEEP`). New since r76: `SHALL_V64_RESTART_RECOVERY_E2E` in `v64-restart-recovery.test.js` (the same var appears twice — RUN definition + the pure flag assertion). All 24 prior gates re-ran and passed; the optional playwright probe passed.
- **No `SHALL_V64_EXEC_ENV` gate exists** (grep → 0). New `v64-exec-env.test.js` = 4 always-on A09 env tests (no `=== '1'` gate), all 4 passed inside the default full suite. The new `v64-restart-recovery.test.js` = 2 tests (1 always-on static seam passed in baseline, 1 opt-in live skipped in baseline/passed in sweep).
- **Range `6c660c5..ef04174`:** 15 commits, including scrubbed per-execution child environment for shared/non-owner executions (`2a4f935`, `fbd9701`), combined real-process SIGTERM/SIGKILL restart recovery E2E (`885e9f7`, `d03ce97`), the r76 opt-in report/handoff merge (`dec2af2`, `a7e4a69`), round-75/76 acceptance registers and final DMG docs.
- **Default-suite growth vs r76:** +6 tests / +5 pass / +1 skipped in `@shall/local-runtime` from two new test files (4 + 2); same 26 workspaces; skipped 24 → 25 opt-in tests (+ vendor/cezar + optional probe = 27).
- **New restart-recovery-live gate:** see §3 bullet — 3 real child generations, graceful SIGTERM then SIGKILL lease recovery, sendNowNext order (B→A→C→D2), paused-goal hold + resume, provider/auth persistence, row counts/integrity, orphan cleanup all verified.
- **Evidence comparison vs r76:** every boolean leaf present in both evidence JSONs for the 24 previously existing gates is unchanged (0 flips); check-group and screenshot counts are identical; numeric differences are run-specific (ports, pids, host facts, timestamps).
- **Model-release-live safety.** At its preflight (09:32:12.811Z) `qwen2.5:0.5b` was installed and not resident (`/api/ps []`), `otherRunningModels []`, `/api/tags` 4 models. Host facts: thermal **fair**, memory pressure **warning (code 2)**, load avg **10.88**, battery 100% on AC, swap 87.95%. The test's own guard refuses only when memory pressure or thermal is **critical** or the target was already running; warning/fair is not critical, so it proceeded. It loaded only `qwen2.5:0.5b` via the real load route (200 done, context default 4096, keepAlive 10m), advanced the injected clock +6s (`idleMs 6000`, `releaseIdleModelIds []`) then +660s (expected idle 666000ms) → `releaseIdleModelIds ['qwen2.5:0.5b']`, unloaded only that model. After: `/api/ps []`, target still installed; cleanup all true. External `/api/ps` remained `[]` at preflight, after sweep and after suite; `/api/tags` still 4.
- **Tolerated background aborts vary run to run.** This run: auth-ui-reload owner `GET /api/v1/plugins/adapters/status net::ERR_ABORTED` (expectedReloadAborts); shares owner same abort, recipient `[]`; myshares owner requestFailures 0; capture owner `GET /api/v1/emergency/stops net::ERR_ABORTED`; switch `navigationAborts []`; outbox `navigationAbortedRequests 1` (background GET adapters/status) + 3 deliberate failures. All tests tolerate these documented background aborts; all assertions passed.
- **Default-suite default writer.** The always-on `v64-app-bundle-updater.test.js` writes `reports/evidence/v64-app-bundle-updater-2026-12-22.json` by default on macOS; redirected with `SHALL_V64_APP_BUNDLE_UPDATER_EVIDENCE` to /tmp for the baseline. `git status --porcelain` empty after the suite. Evidence: 16,982 B, ok true, PROTOTYPE verdict.
- **a11y counts:** 28/28 combinations; 536 tab stops; 1,164 contrast text nodes with 0 failures; 56 modal dialogs; 28 Tools picker; 28 share tablist; 19 shots; all summary flags true (same counts as r76).
- **Channel-isolation provenance:** only this evidence records live provenance — `source.branch swarm/v65-optin-r79`, `source.commit ef04174031805c938c4478bbd1d3851deb36807d`, `trackedDirty false`. Temp ports **50950 / 50951**, `launchToBothHealthyMs 2019`; owner 3995 listener PID **11836** untouched before/after; `tempBaseKept false`; both restarted independently.
- **Resource-claims host facts:** flag-on at 09:29:01.484Z — load avg 8.69, memory pressure warning (code 2), thermal fair, swap 88.01%, battery 100% on AC, cpuCount 18 → endpoint effectiveConcurrency 1 (configured 4, profileCap 1, cpuShareCap 4, derivedCpuShareCap 4, effectiveCap 1); flag off maxActive 4; live tighten to battery_saver capBefore 1 → capAfter 1 (`capWasLowered false`), afterRelease newClaimsStarted 2; `processKillCallsObserved 0`; no unload/indexing-deferral consumer exercised (none exists at this base).
- **Host load during the sweep:** loadAverage1m 15.22 at 09:24:41Z preflight → 8.69 during the resource-claims gate (09:29:01Z) → 9.54 after the sweep (09:32:59Z) → 9.34 after the suite (09:34:59Z); memory pressure warning (code 2) throughout; thermal fair at all snapshots; swap used 11.34 GB → 11.33 GB → 11.85 GB. No failure attributed to load; all runs passed. Wall times: summed runner wall 430.5s vs r76 428.8s; default suite 103.8s vs r76 88.8s while other workers were active.
- **Goals-lifecycle env names:** the sweep used `SHALL_V65_GOALS_LIFECYCLE_EVIDENCE` / `SHALL_V65_GOALS_LIFECYCLE_SCREENSHOT_DIR` (no `_E2E` suffix): 1 pass, 9 check groups, 3 screenshots, /tmp only, reportsChanged 0.
- **Timeline note:** the delegation depth has no timeline tool; the assigned tree/task IDs were recorded in the report only.

## 7. Limits

- Single sequential run per gate at `ef04174` (26 runs: 25 opt-in gates + optional playwright probe); no repeat runs this round.
- Most evidence JSONs' `branch`/`baseCommit` fields are static constants from the authoring worker, not live provenance; only channel isolation records live provenance. All opt-in evidence files were freshly produced at worktree HEAD `ef04174` (09:25–09:32Z); the updater evidence during the default suite (09:33Z).
- Cold GUI and channel isolation launch real AppKit apps via LaunchServices. Both passed and quit cleanly; no staged test hosts remained. Installed owner apps (port 3995 listener PID 11836; Dev on 3996) were not touched.
- a11y matrix is automated headless Chromium only (no VoiceOver/screen-reader, physical device, WKWebView, or WCAG-conformance claim).
- Real Google accounts / external SaaS / owner data were not used; loopback test IdP/OAuth and temp SQLite only.
- Resource-claims E2E reads point-in-time real host facts and asserts cap derivation, not fixed magnitudes. No model unload or indexing-deferral consumer exists at this base.
- model-release-live: single live run against local Ollama loopback (`127.0.0.1:11434`). Only pre-installed `qwen2.5:0.5b` was loaded and unloaded; idle time compressed by injecting `scheduler.now` (+6s then +660s) rather than waiting 10 real minutes. Host was thermal fair / memory warning / load avg 10.88 at preflight (not critical, so it ran). No pull/download/install/delete/external network.
- provider-ui: headless Chromium 1440×900; loopback auth IdP + OAuth provider; injected per-account memory vault seam (not macOS Keychain); same-browser-profile account switching and shared-workspace browser behavior not exercised.
- outbox-live: headless Chromium 1440×900 light theme; a truly offline context (`context.setOffline(true)`) cannot reach the loopback runtime, so enqueue/reconnect is exercised with `navigator.onLine=false` + a real offline event while only `POST /api/v1/prompts` is network-aborted via `page.route`; `autoStartScheduler:false` (prompt rows inserted but not executed); Retry click round-trip not exercised (accept_remote and discard are); conflict/failed seeded through the real API; no physical device/service-worker/lost-connection test.
- bundle-ui-live: headless Chromium 1440×900 desktop viewport + a 1440×2400 screenshot viewport; light theme only; real `/v3` UI, real `GET /api/v1/updates/status` (emits `appBundleSafety` from the engine detector), real engine on a temp bundle-shaped managed install; no browser-level route interception. The real status block disables Check before any check result exists, so no Preview button is rendered and 0 check/preview/apply POSTs happen; no consent token, no apply, no downloader/signer/codesign, no owner data.
- restart-recovery-live (NEW gate): deterministic injected fake model worker only (no LLM/real execution correctness); per-child injected in-memory credential vault (not real Keychain); loopback test IdP + loopback PKCE OAuth provider test seams only; at-least-once for the interrupted work item (no exactly-once external side effects claimed); `server.js` covered by env-only smoke + static seam test while generations import `createApp` + `serve`; compressed scheduler timing (`leaseMs 2000`, `heartbeatMs 200`, `pollMs 15`, concurrency 1); no browser UI, no vendor network, no real user data.
- Default suite duration 103.8s / sweep summed runner wall 430.5s are single observations while other workers were active (load avg ~8.7–15.2, memory warning throughout).
- Logs/evidence/screenshots live under `/tmp/w179-optin` (not committed). This report JSON and handoff are the only committed artifacts. `node_modules/` is present in this worktree (gitignored, from `npm ci`).
- Timeline IDs from the assignment: `tree-4f4d64d567ae884a`, task `v65-optin-r79` (no timeline tool at this delegation depth).

## 8. Session state / next action

- Worktree `.worktrees/worker-179-optin-r79`, branch `swarm/v65-optin-r79`: base `ef04174` → commit adding only this report JSON + handoff.
- Sweep complete and green; nothing further is pending in this workstream. The integrator may review/merge the branch.
- No product-authorization regression was found at `ef04174`; all 25 opt-in gates (including the new restart-recovery live gate) and the optional playwright probe passed; default suite green with +6 new tests vs r76.
