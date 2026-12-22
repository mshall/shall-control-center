# V6.5 opt-in acceptance E2E regression sweep at 6c660c5 (round 76)

**Status:** ALL GREEN — 24/24 opt-in env-gated E2E gates (including the **new** `SHALL_V64_BUNDLE_UI_E2E` live real-status gate) plus the optional playwright adapter probe pass on one sequential sweep at `6c660c5` (25/25 runs, 61/61 node tests, 0 fail, 0 skipped); default full `npm test` exit 0 (1949 tests / 1923 pass / 0 fail / 26 skipped, 26 workspaces). Gate inventory vs r73: **25 `=== '1'` matches = 25 unique vars = 24 single-var gates + 1 non-gate keep-temp flag** (`SHALL_V64_CHANNEL_ISOLATION_KEEP`); new gate = `SHALL_V64_BUNDLE_UI_E2E`. All runs wrote to `/tmp/w174-optin` only — 0 report writes, no `git checkout -- reports` needed. No code/test edits.
**Worker:** w174-optin-r76 · **Branch:** `swarm/v65-optin-r76` · **Base:** `6c660c54168a2933fecd93d7ae7072fa5a8881b4` (`docs(v64): record round 75 backend update status appBundleSafety`)
**Worktree:** `.worktrees/worker-174-optin-r76` · **Timeline:** tree `tree-4f4d64d567ae884a` · task `v65-optin-r76`
**As of:** 2026-12-22 09:03 UTC (13:03 Asia/Dubai)
**Machine-readable report:** `reports/evidence/v65-optin-r76-2026-12-22.json` (per-run command, env, duration, counts, evidence metadata, evidence digests and highlights)

> **Headline:** every gate that passed at r73 still passes at `6c660c5`, plus the new `SHALL_V64_BUNDLE_UI_E2E` gate: 12/12 tests (11 always-on D08 UI tests + 1 live Chromium E2E), real `GET /api/v1/updates/status` → `appBundleSafety.code unsupported_app_bundle` → Settings opens app-bundle-blocked with 0 check/preview/apply POSTs. Default baseline grew **+29 tests / +28 pass / +1 skipped** vs r73 (1949 / 1923 / 0 / 26), all in `@shall/local-runtime`.
>
> **Note:** the host was under 1-minute load ~10–16 throughout (memory pressure warning code 2; thermal fair) while another worker ran the default suite concurrently. No run failed. Wall times were higher than r73. `model-release-live` proceeded under its own guard (thermal fair / memory warning is not critical) and cleaned up; `/api/ps` was `[]` before the sweep, after the sweep and after the suite.

## 1. Scope files

Only these two files are new (no code/test edits, no other docs):

| File | Change |
| --- | --- |
| `reports/evidence/v65-optin-r76-2026-12-22.json` | New machine-readable report: environment, host snapshots, method, gate inventory, per-run order/command/env/exitCode/duration/node counts/evidence metadata/evidence digest/highlights, totals, default full suite, observations and limits. |
| `docs/implementation/workstreams/v65-optin-r76.md` | This handoff. |

`npm ci --no-audit --no-fund` created `node_modules/` in this worktree (gitignored; 65 packages, 2s). No manifest, lockfile or other file changed. `git status --porcelain` was empty before the sweep, after every run and after the default suite — until the two scoped files were added. No merge, no push, no `main` edit.

## 2. Environment and method

- `darwin arm64`, macOS 27.0.1 (26A434); `node v24.15.0`; `npm 11.12.1`; **`playwright-core 1.66.1`** from the root dependency after `npm ci`; Chromium `161.0.8219.4` (`~/Library/Caches/ms-playwright/chromium-1260/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`).
- Gate inventory: `grep -rhoE "process\.env\.[A-Z0-9_]+ *=== *'1'" apps/local-runtime/test packages/*/test` → **25 matches = 25 unique vars = 24 single-var `SHALL_V64_*`/`SHALL_V65_*` E2E gates + 1 non-gate keep-temp option (`SHALL_V64_CHANNEL_ISOLATION_KEEP`)**, plus the optional two-var playwright adapter probe (path vars, not `=== '1'` gates). **New since r73: `SHALL_V64_BUNDLE_UI_E2E`** (`apps/local-runtime/test/v64-bundle-ui.test.js`) — all 23 prior gates re-run unchanged, plus this one.
- Env/screenshot names were re-checked per test file against source before the sweep: all 26 existing override keys present, and the new gate uses `SHALL_V64_BUNDLE_UI_E2E` / `SHALL_V64_BUNDLE_UI_E2E_EVIDENCE` / `SHALL_V64_BUNDLE_UI_E2E_SCREENSHOT_DIR`.
- **Sequential**, one test file per `node --test --test-reporter=spec <file>` invocation (optional probe with `--test-name-pattern='playwright live probe'`); all evidence/screenshot env overrides pointed at `/tmp/w174-optin` (see report for exact strings). All inherited `SHALL_*` vars were stripped; only the per-run env overrides were added. After each run: inspect `git status --porcelain -- reports` — it was empty after every one of the 25 runs (`reportsChangedBeforeRestore 0`, `dirtyAfterRestore 0`); no untracked report removal or `git checkout -- reports` was needed.
- No real Google/OAuth credentials, owner data, owner ports or installed apps were used (gated loopback test IdP/OAuth provider, temp SQLite, dynamic ports, as authored). Installed owner apps (port 3995 listener PID 64796; Dev on 3996) were left untouched.
- Evidence caveat: most evidence JSONs embed **static branch/baseCommit constants** from the worker that authored the test — not this run's provenance. Only `v64-channel-isolation.json` records live provenance: `source.branch swarm/v65-optin-r76`, `source.commit 6c660c54168a2933fecd93d7ae7072fa5a8881b4`, `trackedDirty false`. All 23 opt-in evidence files were freshly written during this sweep (2026-12-22 08:52:49–08:59:38Z); the app-bundle-updater evidence was written during the default suite (08:59:49–09:01:18Z).
- Artefacts: `/tmp/w174-optin/logs` (26 logs: 25 sweep logs + the default-suite log), `/tmp/w174-optin/evidence` (23 opt-in JSON + 1 app-bundle-updater JSON from the default suite), `/tmp/w174-optin/screenshots` (151 files) — **not committed**. The report JSON carries captured counts/highlights plus a compact `evidenceDigest` per gate; full per-run command + env strings are in `optInRuns[]`.
- Host snapshots (`hostSnapshots` in the report): preflight 08:52:29Z load 10.54 / memory warning (code 2) / thermal fair; after sweep 08:59:46Z load 11.09 / warning / fair; after suite 09:01:29Z load 9.91 / warning / fair. `/api/ps` was `[]` and `/api/tags` listed 4 installed models at all three snapshots (qwen2.5:0.5b installed); owner port 3995 listener PID 64796 unchanged at all three.

### Exact command pattern

```bash
# representative opt-in gate (all 25 exact command+env strings are in optInRuns[])
SHALL_V64_AUTH_UI_E2E=1 \
SHALL_V64_AUTH_UI_E2E_EVIDENCE=/tmp/w174-optin/evidence/v64-auth-ui-reload-live-e2e-2026-12-22.json \
SHALL_V64_AUTH_UI_E2E_SCREENSHOT_DIR=/tmp/w174-optin/screenshots/auth-ui-reload \
node --test --test-reporter=spec apps/local-runtime/test/v64-auth-ui-reload.test.js

# the NEW gate (real-status bundle UI live)
SHALL_V64_BUNDLE_UI_E2E=1 \
SHALL_V64_BUNDLE_UI_E2E_EVIDENCE=/tmp/w174-optin/evidence/v64-bundle-ui-live-e2e-2026-12-22.json \
SHALL_V64_BUNDLE_UI_E2E_SCREENSHOT_DIR=/tmp/w174-optin/screenshots/bundle-ui \
node --test --test-reporter=spec apps/local-runtime/test/v64-bundle-ui.test.js

# gates whose evidence/screenshot env names do NOT carry the _E2E suffix (see report optInRuns[].env)
SHALL_V65_GOALS_LIFECYCLE_E2E=1 \
SHALL_V65_GOALS_LIFECYCLE_EVIDENCE=/tmp/w174-optin/evidence/v65-goals-lifecycle-e2e-2026-12-22.json \
SHALL_V65_GOALS_LIFECYCLE_SCREENSHOT_DIR=/tmp/w174-optin/screenshots/goals \
node --test --test-reporter=spec apps/local-runtime/test/v65-goals-lifecycle-e2e.test.js

SHALL_V65_LIVE_UI_E2E=1 \
SHALL_V65_E2E_EVIDENCE=/tmp/w174-optin/evidence/v65-live-ui-e2e-2026-12-22.json \
SHALL_V65_E2E_SCREENSHOT_DIR=/tmp/w174-optin/screenshots/live-ui \
node --test --test-reporter=spec apps/local-runtime/test/v65-live-ui-e2e.test.js

SHALL_V65_A11Y_E2E=1 \
SHALL_V65_A11Y_EVIDENCE=/tmp/w174-optin/evidence/v65-a11y-matrix-2026-12-22.json \
SHALL_V65_A11Y_SCREENSHOT_DIR=/tmp/w174-optin/screenshots/a11y \
node --test --test-reporter=spec apps/local-runtime/test/v65-a11y-matrix.test.js

# model release live gate (qwen2.5:0.5b installed + not resident first)
SHALL_V64_MODEL_RELEASE_E2E=1 \
SHALL_V64_MODEL_RELEASE_E2E_EVIDENCE=/tmp/w174-optin/evidence/v64-model-release-live-e2e-2026-12-22.json \
node --test --test-reporter=spec apps/local-runtime/test/v64-model-release-live-e2e.test.js

# optional adapter probe
SHALL_V65_PLAYWRIGHT_CORE_PATH="$PWD/node_modules/playwright-core" \
SHALL_V65_PLAYWRIGHT_EXECUTABLE_PATH="$HOME/Library/Caches/ms-playwright/chromium-1260/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing" \
node --test --test-reporter=spec '--test-name-pattern=playwright live probe' \
  packages/shall-plugins/test/v65-local-adapters.test.js

# baseline (all opt-in SHALL_* stripped; only the path-only evidence override for the default-on updater test)
SHALL_V64_APP_BUNDLE_UPDATER_EVIDENCE=/tmp/w174-optin/evidence/v64-app-bundle-updater-2026-12-22.json \
npm test
```

## 3. Opt-in run results (batch, sequential, at 6c660c5)

| # | Gate | Test file | Result | Wall | Tests → P/F/S | Evidence |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `SHALL_V64_AUTH_UI_E2E=1` | `v64-auth-ui-reload.test.js` | ✅ pass | 5.7s | 11 → 11/0/0 | ok, 10 groups, 4 shots |
| 2 | `SHALL_V64_EMERGENCY_E2E=1` | `v64-emergency-e2e.test.js` | ✅ pass | 10.1s | 1 → 1/0/0 | ok, 17 groups, 6 shots |
| 3 | `SHALL_V64_REPAIR_E2E=1` | `v64-repair-live-e2e.test.js` | ✅ pass | 7s | 1 → 1/0/0 | ok, 12 groups, 7 shots |
| 4 | `SHALL_V64_SHARES_E2E=1` | `v64-shares-live-e2e.test.js` | ✅ pass | 6.4s | 1 → 1/0/0 | ok, 17 groups, 5 shots |
| 5 | `SHALL_V64_MYSHARES_E2E=1` | `v64-myshares-live-e2e.test.js` | ✅ pass | 13.3s | 1 → 1/0/0 | ok, 14 groups, 6 shots |
| 6 | `SHALL_V64_MIGRATION_E2E=1` | `v64-owner-migration-live-e2e.test.js` | ✅ pass | 9.1s | 1 → 1/0/0 | ok, 11 groups, 9 shots |
| 7 | `SHALL_V64_UPDATES_E2E=1` | `v64-updates-apply-e2e.test.js` | ✅ pass | 8.9s | 3 → 3/0/0 | ok, 10 groups, 9 shots |
| 8 | `SHALL_V65_CONNECTIONS_E2E=1` | `v65-connections-live-e2e.test.js` | ✅ pass | 5.1s | 1 → 1/0/0 | ok, 16 groups, 7 shots |
| 9 | `SHALL_V65_LIVE_UI_E2E=1` | `v65-live-ui-e2e.test.js` | ✅ pass | 14.3s | 1 → 1/0/0 | ok, 13 groups, 10 shots |
| 10 | `SHALL_V65_ICON_E2E=1` | `v65-icon-live-e2e.test.js` | ✅ pass | 23.5s | 1 → 1/0/0 | ok, 13 groups, 12 shots |
| 11 | `SHALL_V65_QUEUE_E2E=1` | `v65-queue-browser-e2e.test.js` | ✅ pass | 13.3s | 1 → 1/0/0 | ok, 11 groups, 13 shots |
| 12 | `SHALL_V65_GOALS_LIFECYCLE_E2E=1` | `v65-goals-lifecycle-e2e.test.js` | ✅ pass | 3.9s | 1 → 1/0/0 | ok, 9 groups, 3 shots |
| 13 | `SHALL_V65_A11Y_E2E=1` | `v65-a11y-matrix.test.js` | ✅ pass | 87.7s | 1 → 1/0/0 | ok, summary 28/28, 19 shots |
| 14 | `SHALL_V64_SWITCH_E2E=1` | `v64-switch-live-e2e.test.js` | ✅ pass | 18.4s | 2 → 2/0/0 | ok, 13 groups, 5 shots |
| 15 | `SHALL_V64_RESOURCE_CLAIMS_E2E=1` | `v64-resource-claims-e2e.test.js` | ✅ pass | 5.8s | 1 → 1/0/0 | ok, 0 shots |
| 16 | `SHALL_V64_CAPTURE_E2E=1` | `v64-capture-live-e2e.test.js` | ✅ pass | 7.8s | 1 → 1/0/0 | ok, 23 groups, 11 shots |
| 17 | `SHALL_V64_OUTBOX_E2E=1` | `v64-outbox-live-e2e.test.js` | ✅ pass | 41.2s | 1 → 1/0/0 | ok, 9 groups, 8 shots |
| 18 | `SHALL_V64_APP_BUNDLE_E2E=1` | `v64-app-bundle-update-e2e.test.js` | ✅ pass | 2.5s | 1 → 1/0/0 | ok, refusal `unsupported_app_bundle`, 0 shots |
| 19 | `SHALL_V64_SIMNAME_E2E=1` | `v64-simname-isolation.test.js` | ✅ pass | 5.2s | 10 → 10/0/0 | written (no ok field), 11 groups, 6 shots |
| 20 | `SHALL_V64_CHANNEL_ISOLATION=1` | `v64-channel-isolation.test.js` | ✅ pass | 65.1s | 3 → 3/0/0 | verdict `pass`, live provenance, 0 shots |
| 21 | `SHALL_V64_COLD_GUI=1` | `v64-stable-package-cold.test.js` | ✅ pass | 40.5s | 2 → 2/0/0 | log only (0 evidence JSON) |
| 22 | `SHALL_V64_PROVIDER_UI_E2E=1` | `v64-provider-ui-live-e2e.test.js` | ✅ pass | 7.7s | 1 → 1/0/0 | ok, 9 groups, 9 shots |
| 23 | `SHALL_V64_MODEL_RELEASE_E2E=1` | `v64-model-release-live-e2e.test.js` | ✅ pass | 17.7s | 1 → 1/0/0 | status `passed`, ok, 0 shots (n/a) |
| 24 | **`SHALL_V64_BUNDLE_UI_E2E=1`** (NEW) | `v64-bundle-ui.test.js` | ✅ pass | 5.2s | 12 → 12/0/0 | ok, 3 groups, 2 shots |
| 25 | `SHALL_V65_PLAYWRIGHT_CORE_PATH + SHALL_V65_PLAYWRIGHT_EXECUTABLE_PATH` (optional) | `v65-local-adapters.test.js` | ✅ pass | 3.4s | 1 → 1/0/0 | log only (0 evidence JSON) |

**Totals:** 25 runs, **25 pass, 0 fail**; 61 tests, **61 pass, 0 fail, 0 skipped**; **428.8s** summed final runner wall (429.6s sweep runner incl. overhead; sweep window 08:52:32–08:59:41Z) / 427,630.2ms summed Node-reported test duration; 151 screenshot files; 23 opt-in evidence JSON files (+1 app-bundle-updater JSON from the default suite); **0 report writes / 0 restores needed**; `git status --porcelain` empty after every run.

### Key evidence outputs (per gate, condensed; full JSON and digest in the report)

- **auth-ui-reload** — 11/11 tests pass (10 always-on A08 VM/static + 1 live Chromium two-account IdP E2E); 10 evidence groups; 4 shots. ownerA pageErrors 0, one tolerated background navigation abort (requestFailures = expectedReloadAborts = `GET /api/v1/plugins/adapters/status net::ERR_ABORTED`), only the expected 423 `GET /api/v1/prompts` console entry; otherB diagnostics all zero; revoking the other session leaves it 401 session/revoked, current session still works; wrong-account reauth → 403 `auth/reauth-account-mismatch`, stays locked; unlock rotates the session and other account stays signed in.
- **emergency** — 17 check groups; 6 shots. 7 emergency controls with scope matrix; confirm-while-pending **409**; acknowledge → `confirmed`; resume; Pause Workspace freeze; audit mirror 4 rows; effects report 2 irreversible; mobile 390 `innerWidth 390 == scrollWidth 390`; `zeroPageErrors true`; desktop console only the expected 409.
- **repair** — 12 check groups; 7 shots. Preview `needsConfirmation 5` + `manual 1`; stale → **409 `repair/plan-stale`**; apply **200 `applied` `verified true`** (5 actions, 4 backup copies, `allVerificationPassed`); `ownerDb.byteIdentical true`; log archive **5,244,928 B** with matching digest; audit newest applied/verified, previous refused `repair/plan-stale`; browser pageErrors 0, requestFailures 0, only the pre-existing unrelated 503 updates/status and the expected 409 apply entry.
- **shares** — 17 check groups; 5 shots. Create share 201; duplicate → **409 `shares/already-exists`**; revoke 200; B access after revoke 404 `authz/not-found`; owner requestFailures 0, console only the expected 409; `toleratedNavigationAborts` owner/recipient both `[]`; recipient clean before/after revoke; read-only recipient write 404 and manage-shares 403.
- **myshares** — 14 check groups; 6 shots. Recipient B empty → active share after grant → revoked; `recipientCannotUseOwnerRevoke` 403 `shares/forbidden`; owner revoke 200; recipient next context 404 `authz/not-found`; owner consoleErrors/pageErrors/httpErrors 0 with 1 tolerated background requestFailure (`GET /api/v1/projects net::ERR_ABORTED`); recipient 3 expected 403s (2 auth/migration/status + 1 updates/status), pageErrors 0, requestFailures 0.
- **migration** — 11 check groups; 9 shots. `consoleErrorCount 0`, `pageErrorCount 0`, no httpErrors, no requestFailures; signed-out preview → verify loopback Google identity → ready preview → link → normal sign-in and status → rollback → blocked `account/inactive` preview → recovery and re-link.
- **updates** — 3 tests (2 unit + 1 live); 10 check groups; 9 shots. Preview `1.1.0` (candidate `1.1.0-d080c5552ada`); apply 200 `dataPreserved true`; rollback to 1.0.0; **activeTaskGate blocks** (UI Install blocked — active tasks are running, `active_tasks_running`); applyAfterIdle 200 to 1.1.0; final installed 1.1.0; `ownerDataSha256Unchanged true`; browser consoleErrors/pageErrors/requestFailures/httpErrors 0.
- **connections** — 16 check groups; 7 shots. 9 provider cards; 3 intentional callback server errors (400 wrong state, 403 denied, 409 replayed); pageErrors 0, requestFailures 0; replay 409 `attempt_replayed`; denied 403 `authorization_denied`; wrongState 400 `state_mismatch`; binding-only admission 200; 18 secret values checked, 0 leaks.
- **live-ui** — 13 check groups; 10 shots. Mobile 390 no horizontal overflow (`innerWidth 390 == docScrollWidth 390 == bodyScrollWidth 390`, also after queue); mobile plugins no overflow; `desktopConsoleErrors 0`; unconfigured updates root shows `update_root_not_configured` with 1 expected 503 console entry.
- **icon** — 13 check groups; 12 shots. All 40 `/plugin-icons/*.svg` 200, total **44,722 B**, all sha256 match; mobile 390 all 40 cards bundled, `innerWidth 390 == docScrollWidth 390`; desktop console all zero; externalRequests 0.
- **queue** — 11 check groups; 13 shots. Two expected 409 console entries (queue revision conflict, lane busy), `consoleErrorsNonConflict 0`; pageErrors 0, requestFailures 0; edit conflict → saved revision 3 → delete/undo → send-now parallel → goal attach/pause/resume → progress 50%.
- **goals-lifecycle** — 9 check groups; 3 shots. 6 goal route mutations all 200 (activate, transition, meet-checkpoint, complete, archive, restore); pageErrors/consoleErrors/requestFailures 0; exact env names `SHALL_V65_GOALS_LIFECYCLE_EVIDENCE` / `SHALL_V65_GOALS_LIFECYCLE_SCREENSHOT_DIR`, `/tmp` only, no rerun.
- **a11y** — **28/28** combinations (7 viewports × light/dark × en/ar); **536 Tab stops checked**; **1,164 contrast text nodes, 0 failures**; 56 modal dialogs; 28 Tools picker; 28 share tablist; 19 screenshots; all summary flags true (same counts as r73).
- **switch** — 1 always-on A07 static contract + 1 live Chromium E2E pass; 13 check groups; 5 shots. 3 redirect chains; main-frame paths only `/v3`; **`navigationAborts []`**; mainPage and simultaneousAPage pageErrors/consoleErrors/httpErrors/requestFailures 0; other-account requests 404 `authz/not-found`; authEpoch captured.
- **resource-claims** — evidence ok true. Flag off: maxActive 4. Flag on real host facts at **08:56:20.971Z** (load avg **15.78**, memory pressure **warning code 2**, thermal **fair**, battery 100% on AC, cpuCount 18, swap 11,245,977,600 / 12,884,901,888 = **87.28%**) → `beforeTighten` endpointEffectiveConcurrency **1** (configured 4, profileCap 1, cpuShareCap 1, derivedCpuShareCap 1, effectiveCap 1), pressure `constrained` (`thermal-fair`, `memory-warning`, `swap-used-high`, `indexing-postponed`); live tighten to `battery_saver`: capBefore 1 → capAfter 1 (`capWasLowered false`), afterRelease newClaimsStarted 2; `processKillCallsObserved 0`; `modelUnloadObserved false`, `indexingDeferralObserved false`; shutdown aborts 1 with reason `shutdown`.
- **capture** — 23 check groups; 11 shots; `defectsFound []`. Audit sink 26 rows (9 actions), `noPathOrDigest true`; audit event sequence preview_created → permission_requested → permission_resolved → consent_granted → preview_revoked; no path/fileName/digest in the audit panel; owner 5 expected 400/403 console entries and recipient 3 expected (1 capture 404 + 2 background 403); pageErrors 0, owner 1 tolerated background navigation abort (`GET /api/v1/workspaces net::ERR_ABORTED`), recipient requestFailures 0.
- **outbox-live** — 9 check groups; 8 shots. Indicator visible in unified sidebar at **251×53**. Online send → outbox 0. Truly offline (`context.setOffline(true)`) → indicator `offline`; `navigator.onLine=false` + aborted `POST /api/v1/prompts` → fallback `POST /api/v1/outbox` with the **same commandId + deep-equal payload**; pending 1; duplicate 200 `duplicate true`. Reconnect → `acked`, exactly 1 prompt row; conflict → Accept server version → `accepted_remote` + `acked`; failed (`model/not-found`) → Discard. Diagnostics: pageErrors 0, unexpectedConsoleErrors 0, unexpectedHttpErrors 0, consoleErrorsAllowed 3 (deliberate offline/abort entries), requestFailures include 3 deliberate failures.
- **app-bundle-update** — 1 characterization test pass; evidence ok true. Verdict: **SAFETY GUARD — app-bundle updates are refused `unsupported_app_bundle` before consent/mutation; ad-hoc signature preserved; `signedAppBundleUpdater false`**.
- **simname** — 10/10 tests pass (9 always-on + 1 live Chromium E2E); 11 check groups; 6 shots; evidence JSON has no top-level `ok` field (written after all assertions); two Chromium contexts kept sidebar/search/backlog/draft data separate; notification scoping: own 200 and foreign 404 for both accounts; owner-only background paths skipped for the live scoping account; isolation expected-grant tests changed in range (`v64-isolation-families`, `v64-isolation-remain`), this file still passes 10 tests.
- **channel-isolation** — 2 always-on contract tests + 1 live packaged-app E2E pass; verdict **`pass`**; live provenance `source.branch swarm/v65-optin-r76`, `source.commit 6c660c54168a2933fecd93d7ae7072fa5a8881b4`, `trackedDirty false`. Staged Stable + Development launched via LaunchServices on temp ports **58931 / 58932** (`launchToBothHealthyMs 1426`); owner port 3995 listener PID **64796** untouched before/after; both quit cleanly and restarted independently; `tempBaseKept false`.
- **cold-gui** — 1 always-on launcher test + 1 live packaged GUI test pass; log only (0 evidence JSON); 40.5s wall.
- **provider-ui** — 9 check groups; 9 shots. Two org-owner Chromium contexts A/B with separate sessions; A connects **Provider Account A-One**, adds A-Two, Make default (200), disconnects A-Two, restores A-One default (200); B isolated and connects B-One; Installed-tab non-owner note shown with 0 Create plugin controls and 0 denied owner-only requests; 18 secret values checked, 0 leaks; both contexts console `allZero`; 3 PKCE token exchanges.
- **model-release-live** — evidence `status passed`, `ok true`. Preflight at **08:59:15.378Z**: `qwen2.5:0.5b` installed, not running, `/api/ps []`, 4 tags; host thermal **fair**, memory pressure **warning (code 2)**, load average **12.9**, battery 100% on AC, swap 87.28% (not critical → proceeded). Load via `POST /api/v1/runtime/ollama/load` 200 done (`routeDefaultContextWindowObserved 4096`, keepAlive `10m`); before idle advance `idleMs 6000` with `releaseIdleModelIds []`; injected-clock advance **660000 ms** (expected idle 666000 ms) → `releaseIdleModelIds ['qwen2.5:0.5b']`; postUnload `/api/ps []`, `targetStillInstalled true`; cleanup `unloadOk true`, `targetStillListedAfterCleanup false`, `psModelNamesAfter []`, `tempDirRemoved true`, `envRestored true`, `dbClosed true`. External `/api/ps` re-check after the whole sweep (08:59:46Z) and after the default suite (09:01:29Z): `[]`; `/api/tags` still lists 4 installed models.
- **bundle-ui-live (NEW)** — 12/12 tests pass (11 always-on D08 UI tests + 1 live Chromium E2E); 3 evidence check groups (`statusBlockOnOpen`, `statusBlockAfterReload`, `final`); 2 shots; evidence ok true. Real `GET /api/v1/updates/status` (no browser route interception) returns `appBundleSafety {ok false, code unsupported_app_bundle, scope managed_app_tree, reason info_plist, path Contents/Info.plist, target null, requiredCapability signed_app_bundle_updater}`. Settings opens with `data-update-app-bundle=disabled` + `data-update-app-bundle-source=status`, phase `blocked`, exact statement visible, **Check disabled**, 0 enabled Preview, 0 apply/ask-install/confirm-install controls; same after reload. **0 check/preview/apply POSTs** (2 status GETs only); final installedVersion 3.0.0, revision 0, pendingConsent false, `candidateTargetWritten false`, `appSnapshotUnchanged true`, `ownerDataUnchanged true`, consoleErrors/pageErrors/requestFailures 0, serverConsoleMessages 0. Screenshots under `/tmp/w174-optin/screenshots/bundle-ui`.
- **playwright-probe** — real Chromium via plugin adapter: 1 test pass, 3.4s; log only.

## 4. Baseline default full suite (`npm test`, no opt-in env)

| Metric | Value |
| --- | --- |
| Exit code | **0** |
| Duration | 88.8s wall (08:59:49.327Z → 09:01:18.113Z UTC); summed workspace `duration_ms` 87,253.1 |
| Workspaces run | 26 |
| Tests | **1949** |
| Pass | **1923** |
| Fail | **0** |
| Skipped | **26** |
| Cancelled / todo | 0 / 0 |

At r73 (`719391e`) the baseline was 1920 tests / 1895 pass / 0 fail / 25 skipped. Now: **1949 / 1923 / 0 / 26** (+29 tests, +28 pass, +1 skipped, +0 fail). All delta is in `@shall/local-runtime` (967 → 996 tests, 944 → 972 pass, 23 → 24 skipped): new test files `v64-actor-template.test.js` (5 tests), `v64-bundle-status.test.js` (5), `v64-bundle-ui.test.js` (12: 11 always-on + 1 opt-in live skipped in baseline) and `v64-updater-cli.test.js` (7) = 29 tests. `v64-isolation-families.test.js` and `v64-isolation-remain.test.js` changed assertions in the range (own-scope outcomes/usage, actor attribution) without a net test-count change. Other workspaces are unchanged. Skipped 26 = **24 opt-in env-gated E2E tests** (all 24 run and passed in the sweep) + `vendor/cezar` submodule uninitialized + optional playwright adapter probe (env not set in baseline). Verified against the 26 skipped lines in the suite log. Largest workspaces: `@shall/local-runtime` 996 / 972 pass / 24 skipped; `@shall/shall-product` 435; `@shall/shall-execute` 89 / 88 pass / 1 skip (vendor); `@shall/shall-plugins` 70 / 69 pass / 1 skip (optional probe). Per-workspace counts are in the report JSON `defaultFullSuite.perWorkspace`.

> **Note:** the always-on `v64-app-bundle-updater.test.js` writes evidence by default on macOS; the baseline was run with the **path-only** override `SHALL_V64_APP_BUNDLE_UPDATER_EVIDENCE=/tmp/w174-optin/evidence/v64-app-bundle-updater-2026-12-22.json` (not a gate). `reports/` stayed untouched; the /tmp evidence file exists (16,982 B; ok true, PROTOTYPE verdict, 10 cases); `git status --porcelain` empty after the suite. The tracked `reports/evidence/v64-bundle-ui-2026-12-22.json` was not modified by the default tests.

## 5. Repeats

No repeat runs were assigned for round 76; this sweep is one sequential pass per gate plus one default full suite. No env correction or other rerun was needed.

## 6. Defects and non-defect observations

**No new product defect observed at `6c660c5`.** No failing assertion, error, skip or flake in the 25-run sweep; baseline `npm test` exited 0 with 0 failures. No test was weakened and no code/test edit was made. No new failure/root-cause entry to report. (Historical `defectsFound`/`defectsFoundAndFixed` entries inside some evidence JSONs are earlier-round fixed defects from the authoring workers, not new at this base.)

Observations:

- **Gate inventory: one new gate.** 25 `=== '1'` matches = 25 unique `SHALL_*` vars = 24 single-var opt-in gates + 1 non-gate keep-temp flag (`SHALL_V64_CHANNEL_ISOLATION_KEEP`). New since r73: `SHALL_V64_BUNDLE_UI_E2E` in `v64-bundle-ui.test.js` (live real-status D08 bundle UI). All 23 prior gates re-ran and passed; the optional playwright probe passed.
- **Range `719391e..6c660c5`:** 20 commits, including the D08 explicit ad-hoc updater CLI (`18f4eb4` and related), D08 bundle UI honesty (`3c4508d`, `633bcf5`), real-status `appBundleSafety` emission from updates status on Settings open (`36592fe`, `6859acc`, `6c660c5`) and session actor attribution for commercial/design/outcome services (`cb7ef5b`, `2d856ff`). The new bundle-ui live gate exercises the real-status `appBundleSafety` path end to end.
- **Default-suite growth vs r73:** +29 tests / +28 pass / +1 skipped in `@shall/local-runtime` from four new test files (5 + 5 + 12 + 7); same 26 workspaces; skipped 23 → 24 opt-in tests (+ vendor/cezar + optional probe = 26).
- **New bundle-ui-live gate:** see §3 bullet — real status GET returned `unsupported_app_bundle` / `info_plist`; Settings blocked from open and after reload; 0 mutation POSTs; no owner data or app-tree change; strongest direct evidence for the D08 honesty change at this base.
- **Model-release-live safety.** At its preflight (08:59:15.378Z) `qwen2.5:0.5b` was installed and not resident (`/api/ps []`), `otherRunningModels []`, `/api/tags` 4 models (`gpt-oss:20b`, `qwen2.5-coder:7b`, `qwen2.5:0.5b`, `qwen3-coder:30b`). Host facts: thermal **fair**, memory pressure **warning (code 2)**, load avg **12.9**, battery 100% on AC, swap 87.28%. The test's own guard refuses only when memory pressure or thermal is **critical** or the target was already running; warning/fair is not critical, so it proceeded. It loaded only `qwen2.5:0.5b` via the real load route (200 done, context default 4096, keepAlive 10m), advanced the injected clock +6s (`idleMs 6000`, `releaseIdleModelIds []`) then +660s (expected idle 666000ms) → `releaseIdleModelIds ['qwen2.5:0.5b']`, unloaded only that model. After: `/api/ps []`, target still installed; cleanup all true (`unloadOk`, `targetStillListedAfterCleanup false`, `psModelNamesAfter []`, `tempDirRemoved`, `envRestored`, `dbClosed`). No other model loaded/unloaded, no pull/remove, loopback only; external `/api/ps` remained `[]` after sweep and after suite.
- **Tolerated background aborts vary run to run.** This run: auth-ui-reload owner requestFailures = expectedReloadAborts = `GET /api/v1/plugins/adapters/status net::ERR_ABORTED`; myshares owner 1 tolerated `GET /api/v1/projects net::ERR_ABORTED`; capture owner 1 tolerated `GET /api/v1/workspaces net::ERR_ABORTED`; shares owner/recipient `toleratedNavigationAborts []` with requestFailures 0; switch `navigationAborts []`; outbox 3 deliberate failures (offline/abort). All tests tolerate these documented background aborts; all assertions passed.
- **Default-suite default writer.** The always-on `v64-app-bundle-updater.test.js` writes `reports/evidence/v64-app-bundle-updater-2026-12-22.json` by default on macOS; redirected with `SHALL_V64_APP_BUNDLE_UPDATER_EVIDENCE` to /tmp for the baseline. `git status --porcelain` empty after the suite. Evidence: 16,982 B, ok true, PROTOTYPE verdict, 10 cases.
- **a11y counts:** 28/28 combinations; 536 tab stops; 1,164 contrast text nodes with 0 failures; 56 modal dialogs; 28 Tools picker; 28 share tablist; 19 shots; all summary flags true (same counts as r73).
- **Channel-isolation provenance:** only this evidence records live provenance — `source.branch swarm/v65-optin-r76`, `source.commit 6c660c54168a2933fecd93d7ae7072fa5a8881b4`, `trackedDirty false`. Temp ports **58931 / 58932**, `launchToBothHealthyMs 1426`; owner 3995 listener PID **64796** untouched before/after; `tempBaseKept false`; both restarted independently.
- **Resource-claims host facts:** flag-on at 08:56:20.971Z — load avg 15.78, memory pressure warning (code 2), thermal fair, swap 87.28%, battery 100% on AC, cpuCount 18 → endpoint effectiveConcurrency 1 (configured 4, profileCap 1, cpuShareCap 1, derivedCpuShareCap 1, effectiveCap 1); flag off maxActive 4; live tighten to battery_saver capBefore 1 → capAfter 1 (`capWasLowered false`), afterRelease newClaimsStarted 2; `processKillCallsObserved 0`; no unload/indexing-deferral consumer exercised (none exists at this base).
- **Host load during the sweep:** loadAverage1m 10.54 at 08:52:29Z preflight → 15.78 during the resource-claims gate (08:56:20Z) → 11.09 after the sweep (08:59:46Z) → 9.91 after the suite (09:01:29Z); memory pressure warning (code 2) throughout; thermal fair at all three snapshots. No failure attributed to load; all runs passed. Wall times were higher than r73 (summed runner wall 429.6s vs 364.8s; default suite 88.8s vs 78.7s) while another worker ran the default suite concurrently on the host.
- **Goals-lifecycle env names:** the sweep used `SHALL_V65_GOALS_LIFECYCLE_EVIDENCE` / `SHALL_V65_GOALS_LIFECYCLE_SCREENSHOT_DIR` (no `_E2E` suffix): 1 pass, 9 check groups, 3 screenshots, /tmp only, reportsChanged 0.
- **Timeline note:** the delegation depth has no timeline tool; the assigned tree/task IDs were recorded in the report only.

## 7. Limits

- Single sequential run per gate at `6c660c5` (25 runs: 24 opt-in gates + optional playwright probe); no repeat runs this round.
- Most evidence JSONs' `branch`/`baseCommit` fields are static constants from the authoring worker, not live provenance; only channel isolation records live provenance. All opt-in evidence files were freshly produced at worktree HEAD `6c660c5` (08:52–08:59Z); the updater evidence during the default suite (08:59–09:01Z).
- Cold GUI and channel isolation launch real AppKit apps via LaunchServices. Both passed and quit cleanly; no staged test hosts remained. Installed owner apps (port 3995 listener PID 64796; Dev on 3996) were not touched.
- a11y matrix is automated headless Chromium only (no VoiceOver/screen-reader, physical device, WKWebView, or WCAG-conformance claim).
- Real Google accounts / external SaaS / owner data were not used; loopback test IdP/OAuth and temp SQLite only.
- Resource-claims E2E reads point-in-time real host facts and asserts cap derivation, not fixed magnitudes. No model unload or indexing-deferral consumer exists at this base.
- model-release-live: single live run against local Ollama loopback (`127.0.0.1:11434`). Only pre-installed `qwen2.5:0.5b` was loaded and unloaded; idle time compressed by injecting `scheduler.now` (+6s then +660s) rather than waiting 10 real minutes. Host was thermal fair / memory warning / load avg 12.9 at preflight (not critical, so it ran). No pull/download/install/delete/external network.
- provider-ui: headless Chromium 1440×900; loopback auth IdP + OAuth provider; injected per-account memory vault seam (not macOS Keychain); same-browser-profile account switching and shared-workspace browser behavior not exercised.
- outbox-live: headless Chromium 1440×900 light theme; a truly offline context (`context.setOffline(true)`) cannot reach the loopback runtime, so enqueue/reconnect is exercised with `navigator.onLine=false` + a real offline event while only `POST /api/v1/prompts` is network-aborted via `page.route`; `autoStartScheduler:false` (prompt rows inserted but not executed); Retry click round-trip not exercised (accept_remote and discard are); conflict/failed seeded through the real API; no physical device/service-worker/lost-connection test.
- bundle-ui-live (new gate): headless Chromium 1440×900 desktop viewport + a 1440×2400 screenshot viewport; light theme only; real `/v3` UI, real `GET /api/v1/updates/status` (emits `appBundleSafety` from the engine detector), real engine on a temp bundle-shaped managed install; no browser-level route interception. The real status block disables Check before any check result exists, so no Preview button is rendered and 0 check/preview/apply POSTs happen; no consent token, no apply, no downloader/signer/codesign, no owner data.
- Default suite duration 88.8s / sweep summed runner wall 429.6s are single observations while other workers were active (load avg ~10–16, memory warning throughout).
- Logs/evidence/screenshots live under `/tmp/w174-optin` (not committed). This report JSON and handoff are the only committed artifacts. `node_modules/` is present in this worktree (gitignored, from `npm ci`).
- Timeline IDs from the assignment: `tree-4f4d64d567ae884a`, task `v65-optin-r76` (no timeline tool at this delegation depth).

## 8. Session state / next action

- Worktree `.worktrees/worker-174-optin-r76`, branch `swarm/v65-optin-r76`: base `6c660c5` → commit adding only this report JSON + handoff.
- Sweep complete and green; nothing further is pending in this workstream. The integrator may review/merge the branch.
- No product-authorization regression was found at `6c660c5`; all 24 opt-in gates (including the new bundle-ui live real-status gate) and the optional playwright probe passed; default suite green with +29 new tests vs r73.
