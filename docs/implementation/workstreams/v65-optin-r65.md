# V6.5 opt-in acceptance E2E regression sweep at fdfd528 (round 65)

**Status:** ALL GREEN — 20/20 opt-in env-gated E2E gates plus the optional playwright adapter probe pass (21/21 runs, 46/46 node tests, 0 fail, 0 skipped) on one sequential sweep at `fdfd528`; default full `npm test` exit 0 (1849 tests / 1827 pass / 0 fail / 22 skipped, 26 workspaces). No code/test edits; no defects observed at this base.
**Worker:** w147-optin-r65 · **Branch:** `swarm/v65-optin-r65` · **Base:** `fdfd528` (`docs(v64): record round 64 provider connections and capture polish`)
**Worktree:** `.worktrees/worker-147-optin-r65` · **Timeline:** tree `tree-4f4d64d567ae884a` · task `v65-optin-r65`
**As of:** 2026-12-22 06:02 UTC (10:02 Asia/Dubai)
**Machine-readable report:** `reports/evidence/v65-optin-r65-2026-12-22.json` (per-run command, env, duration, counts, evidence metadata and highlights)

> **Headline:** every opt-in acceptance gate available at `fdfd528` was re-run sequentially with real `playwright-core@1.66.1` / Chromium `161.0.8219.4` and no test weakening. **All pass**, including the three gates added since r60 (`SHALL_V64_CAPTURE_E2E`, `SHALL_V64_APP_BUNDLE_E2E`, `SHALL_V64_SIMNAME_E2E`). The default `npm test` baseline is green: **1849 tests, 1827 pass, 0 fail, 22 skipped**.

## 1. Scope files

Only these two files are new (no code/test edits, no other docs):

| File | Change |
| --- | --- |
| `reports/evidence/v65-optin-r65-2026-12-22.json` | New machine-readable report: environment, method, gate inventory, per-run order/command/env/exitCode/duration/node counts/evidence metadata/highlights, totals, default full suite, shares repeats, observations and limits. |
| `docs/implementation/workstreams/v65-optin-r65.md` | This handoff. |

`npm ci --no-audit --no-fund` created `node_modules/` in this worktree (gitignored; 65 packages). No manifest, lockfile or other file changed. `git status --porcelain` was empty before and after every run; **0 report writes by any run** (0 files changed under `reports/`, so no `git checkout -- reports` was needed). No merge, no push, no `main` edit.

## 2. Environment and method

- `darwin arm64`, macOS 27.0.1 (26A434); `node v24.15.0`; `npm 11.12.1`; **`playwright-core 1.66.1`** from the root dependency after `npm ci` (default node_modules resolution, no `SHALL_PLAYWRIGHT_CORE_PATH` override); Chromium `161.0.8219.4` (Playwright chromium revision 1260, `~/Library/Caches/ms-playwright/chromium-1260`).
- Gate inventory (grep for `process.env.<NAME> === '1'` across `apps/local-runtime/test` and `packages/*/test`): **21 matches = 21 unique vars = 20 single-variable `SHALL_V64_*`/`SHALL_V65_*` E2E gates + 1 non-gate keep-temp option (`SHALL_V64_CHANNEL_ISOLATION_KEEP`)**, plus the optional two-var playwright adapter probe. **New since r60 (`a81a7df`)**: `SHALL_V64_CAPTURE_E2E=1` (`v64-capture-live-e2e.test.js`, 1 live test, 23 evidence check groups, 11 screenshots), `SHALL_V64_APP_BUNDLE_E2E=1` (`v64-app-bundle-update-e2e.test.js`, 1 characterization test; refusal `unsupported_app_bundle`), `SHALL_V64_SIMNAME_E2E=1` (`v64-simname-isolation.test.js`, 10 tests: 9 always-on + 1 live). The previous 17 gates were all re-run.
- **Sequential**, one test file per `node --test --test-reporter=spec <file>` invocation; all evidence/screenshot env overrides pointed at `/tmp/w147-optin/...`. All inherited `SHALL_*` vars were stripped; only the per-run env overrides were added. After each run: inspect `git status --porcelain -- reports`, then `git checkout -- reports`; `git status --porcelain` was empty after every run.
- No real Google/OAuth credentials, owner data, owner ports or installed apps were used (gated loopback test IdP/OAuth provider, temp SQLite, dynamic ports, as authored). Installed owner apps on 3995/3996 were left untouched (fresh channel evidence records owner port 3995 listener PID 6008 at start).
- Evidence caveat: most evidence JSONs embed **static branch/baseCommit constants** from the worker that authored the test — not this run's provenance. Only `v64-channel-isolation.json` records live provenance: `source.branch swarm/v65-optin-r65`, `source.commit fdfd528220f8f2ba6a048727f6ac445e519b4ce9`, `trackedDirty false`. All evidence files were freshly written during this run (2026-12-22 05:50–05:55Z).
- Artefacts: `/tmp/w147-optin/logs` (21 logs), `/tmp/w147-optin/evidence` (19 JSON), `/tmp/w147-optin/screenshots` (132 files) and `/tmp/w147-optin/repeats` (shares repeats) — **not committed**. The report JSON carries captured counts/highlights; full per-run command + env strings are in `optInRuns[]`.

### Exact command pattern

```bash
# representative opt-in gate (all 21 exact command+env strings are in optInRuns[])
SHALL_V64_SWITCH_E2E=1 \
SHALL_V64_SWITCH_E2E_EVIDENCE=/tmp/w147-optin/evidence/v64-switch-live-e2e-2026-12-22.json \
SHALL_V64_SWITCH_E2E_SCREENSHOT_DIR=/tmp/w147-optin/screenshots/switch \
node --test --test-reporter=spec apps/local-runtime/test/v64-switch-live-e2e.test.js

# new capture gate
SHALL_V64_CAPTURE_E2E=1 \
SHALL_V64_CAPTURE_E2E_EVIDENCE=/tmp/w147-optin/evidence/v64-capture-live-e2e-2026-12-22.json \
SHALL_V64_CAPTURE_E2E_SCREENSHOT_DIR=/tmp/w147-optin/screenshots/capture \
node --test --test-reporter=spec apps/local-runtime/test/v64-capture-live-e2e.test.js

# new app-bundle characterization gate (evidence only, no screenshots)
SHALL_V64_APP_BUNDLE_E2E=1 \
SHALL_V64_APP_BUNDLE_E2E_EVIDENCE=/tmp/w147-optin/evidence/v64-app-bundle-update-e2e-2026-12-22.json \
node --test --test-reporter=spec apps/local-runtime/test/v64-app-bundle-update-e2e.test.js

# new similar-name gate
SHALL_V64_SIMNAME_E2E=1 \
SHALL_V64_SIMNAME_E2E_EVIDENCE=/tmp/w147-optin/evidence/v64-simname-isolation-2026-12-22.json \
SHALL_V64_SIMNAME_E2E_SCREENSHOT_DIR=/tmp/w147-optin/screenshots/simname \
node --test --test-reporter=spec apps/local-runtime/test/v64-simname-isolation.test.js

# packaged gates
SHALL_V64_CHANNEL_ISOLATION=1 \
SHALL_V64_CHANNEL_ISOLATION_EVIDENCE=/tmp/w147-optin/evidence/v64-channel-isolation.json \
node --test --test-reporter=spec apps/local-runtime/test/v64-channel-isolation.test.js
SHALL_V64_COLD_GUI=1 node --test --test-reporter=spec apps/local-runtime/test/v64-stable-package-cold.test.js

# optional adapter probe
SHALL_V65_PLAYWRIGHT_CORE_PATH="$PWD/node_modules/playwright-core" \
SHALL_V65_PLAYWRIGHT_EXECUTABLE_PATH="$HOME/Library/Caches/ms-playwright/chromium-1260/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing" \
node --test --test-reporter=spec '--test-name-pattern=playwright live probe' \
  packages/shall-plugins/test/v65-local-adapters.test.js

# baseline (default env, all SHALL_* stripped)
npm test
```

## 3. Opt-in run results (batch, sequential, at fdfd528)

| # | Gate | Test file | Result | Wall | Tests → P/F/S | Evidence |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `SHALL_V64_AUTH_UI_E2E=1` | `v64-auth-ui-reload.test.js` | ✅ pass | 6.2s | 11 → 11/0/0 | ok, 10 groups, 4 shots |
| 2 | `SHALL_V64_EMERGENCY_E2E=1` | `v64-emergency-e2e.test.js` | ✅ pass | 6.1s | 1 → 1/0/0 | ok, 17 groups, 6 shots |
| 3 | `SHALL_V64_REPAIR_E2E=1` | `v64-repair-live-e2e.test.js` | ✅ pass | 3.7s | 1 → 1/0/0 | ok, 12 groups, 7 shots |
| 4 | `SHALL_V64_SHARES_E2E=1` | `v64-shares-live-e2e.test.js` | ✅ pass | 4.6s | 1 → 1/0/0 | ok, 17 groups, 5 shots |
| 5 | `SHALL_V64_MYSHARES_E2E=1` | `v64-myshares-live-e2e.test.js` | ✅ pass | 6.5s | 1 → 1/0/0 | ok, 14 groups, 6 shots |
| 6 | `SHALL_V64_MIGRATION_E2E=1` | `v64-owner-migration-live-e2e.test.js` | ✅ pass | 5.8s | 1 → 1/0/0 | ok, 11 groups, 9 shots |
| 7 | `SHALL_V64_UPDATES_E2E=1` | `v64-updates-apply-e2e.test.js` | ✅ pass | 6.4s | 3 → 3/0/0 | ok, 10 groups, 9 shots |
| 8 | `SHALL_V65_CONNECTIONS_E2E=1` | `v65-connections-live-e2e.test.js` | ✅ pass | 4.5s | 1 → 1/0/0 | ok, 16 groups, 7 shots |
| 9 | `SHALL_V65_LIVE_UI_E2E=1` | `v65-live-ui-e2e.test.js` | ✅ pass | 14.2s | 1 → 1/0/0 | ok, 13 groups, 10 shots |
| 10 | `SHALL_V65_ICON_E2E=1` | `v65-icon-live-e2e.test.js` | ✅ pass | 23.9s | 1 → 1/0/0 | ok, 13 groups, 12 shots |
| 11 | `SHALL_V65_QUEUE_E2E=1` | `v65-queue-browser-e2e.test.js` | ✅ pass | 12.7s | 1 → 1/0/0 | ok, 11 groups, 13 shots |
| 12 | `SHALL_V65_GOALS_LIFECYCLE_E2E=1` | `v65-goals-lifecycle-e2e.test.js` | ✅ pass | 3.3s | 1 → 1/0/0 | ok, 9 groups, 3 shots |
| 13 | `SHALL_V65_A11Y_E2E=1` | `v65-a11y-matrix.test.js` | ✅ pass | 82.7s | 1 → 1/0/0 | ok, 28/28 pass (7 viewports × 2 themes × 2 locales), 19 shots |
| 14 | `SHALL_V64_SWITCH_E2E=1` | `v64-switch-live-e2e.test.js` | ✅ pass | 18.8s | 2 → 2/0/0 | ok, 13 groups, 5 shots |
| 15 | `SHALL_V64_RESOURCE_CLAIMS_E2E=1` | `v64-resource-claims-e2e.test.js` | ✅ pass | 5.9s | 1 → 1/0/0 | ok, 0 shots |
| 16 | `SHALL_V64_CAPTURE_E2E=1` | `v64-capture-live-e2e.test.js` | ✅ pass | 9.9s | 1 → 1/0/0 | ok, 23 groups, 11 shots |
| 17 | `SHALL_V64_APP_BUNDLE_E2E=1` | `v64-app-bundle-update-e2e.test.js` | ✅ pass | 3.6s | 1 → 1/0/0 | ok, refusal `unsupported_app_bundle`, 0 shots |
| 18 | `SHALL_V64_SIMNAME_E2E=1` | `v64-simname-isolation.test.js` | ✅ pass | 6.1s | 10 → 10/0/0 | written (no ok field), 11 groups, 6 shots |
| 19 | `SHALL_V64_CHANNEL_ISOLATION=1` | `v64-channel-isolation.test.js` | ✅ pass | 70.3s | 3 → 3/0/0 | verdict `pass`, live provenance, 0 shots |
| 20 | `SHALL_V64_COLD_GUI=1` | `v64-stable-package-cold.test.js` | ✅ pass | 36.8s | 2 → 2/0/0 | log only (0 evidence JSON) |
| 21 | `SHALL_V65_PLAYWRIGHT_CORE_PATH + SHALL_V65_PLAYWRIGHT_EXECUTABLE_PATH` (optional) | `v65-local-adapters.test.js` | ✅ pass | 4.6s | 1 → 1/0/0 | log only (0 evidence JSON) |

**Totals:** 21 runs, **21 pass, 0 fail**; 46 tests, **46 pass, 0 fail, 0 skipped**; **336.6s** summed runner wall (337.6s total incl. overhead) / 335,887.6ms summed Node-reported test duration; 132 screenshot files; 19 evidence JSON files; 0 report files changed, `git status --porcelain` empty after every run.
Screenshots (all under `/tmp/w147-optin/screenshots`, not committed): 132 = 4 auth + 6 emergency + 7 repair + 5 shares + 6 myshares + 9 migration + 9 updates + 7 connections + 10 live-ui + 12 icon + 13 queue + 3 goals + 19 a11y + 5 switch + 11 capture + 6 simname.

### Key evidence outputs (per gate, condensed; full JSON in the report)

- **auth-ui-reload** — 10 always-on A08 VM/static tests + 1 live Chromium two-account IdP E2E; all 11 pass. 10 evidence check groups true; 4 screenshots. Locked reload shows the lock overlay and account hint and does not boot protected data; wrong-account reauth → **403 `auth/reauth-account-mismatch`** (stays locked); unlock reauth with `prompt=select_account` rotates the session (`83668375` → `d7716d2a`) with sidebar preserved; sessions revoke: 2 listed, revoke 200, other session then **401 `session/revoked`**; sign-out-everywhere scope all → `revokedAll true`, `revokedCount 2`, `activeOwnerSessionsAfter 0`, account B stays signed in. Diagnostics: `pageErrors 0`; 1 expected/tolerated reload abort `GET /api/v1/plugins/adapters/status net::ERR_ABORTED` (listed in `expectedReloadAborts`); expected 423 `GET /api/v1/prompts`.
- **emergency** — 17 check groups; 6 shots. 7 emergency controls with scope matrices and irreversible-effects text. Stop Current Task requested; second confirm while pending → **409**; acknowledge → confirmed; 4 audit events (`requested`, `dispatch_frozen`, `awaiting_confirmation`, `confirmed`); Pause Workspace confirmed; effects report 2 stops / 2 irreversible / 0 checkpoints preserved; mobile 390 `scrollWidth 390 == innerWidth 390`; `zeroPageErrors true`, requestFailures 0 (only the deliberate 409 console entry).
- **repair** — 12 check groups; 7 shots. Preview `needsConfirmation 5` + `manual 1`; redacted, no absolute path or credential marker leaked. Stale fingerprint → **409 `repair/plan-stale`**, fresh fingerprint, refreshed preview shown as error, fixture untouched; apply → **200 `applied` `verified`**, 5 actions, 4 backup copies, no mutations remain; owner SQLite DB + WAL **byte-identical** (65 migrations); stale PID/lock removed, **5,244,928 B** log archive with matching digest, expired cache/temp pruned, fresh files and owner notes/credentials/backup unchanged; audit 2 rows (refused then applied); `pageErrors 0`, `requestFailures 0`.
- **shares** — 17 check groups; 5 shots. Owner create 201 (exact account, read, future expiry), duplicate **409 `shares/already-exists`**, audit `share_created`, B sees only the shared workspace/project (200 read; write/unshared 404/403), owner revoke 200, B next context 404 `authz/not-found`, lists empty, reload recovery, no secret in DOM/localStorage. Batch `toleratedNavigationAborts` owner `[]` / recipient `[]`; 4/5 repeats recorded owner `GET /api/v1/plugins/adapters/status net::ERR_ABORTED` (see repeats). Owner console has only the expected 409 on `POST /api/v1/shares`.
- **myshares** — 14 check groups; 6 shots. B empty state → A creates read workspace share 201 → B active row; B owner revoke/list/audit **403 `shares/forbidden`**; A revokes with reason 200; B sees revoked row with `includeInactive=true`, default list empty, next context 404, lists empty; 4 observed `/shares/mine` responses. Owner's one tolerated background abort `GET /api/v1/plugins/adapters/status net::ERR_ABORTED`; recipient gets expected 403s; pageErrors 0; no secret leaks.
- **migration** — 11 check groups; 9 shots. Signed-out dry-run writes nothing; `owner_link` loopback OAuth callback sets only the HttpOnly/SameSite=Strict ticket cookie; READY preview; owner-proof 201 one-time + claim linked; normal sign-in shows linked identity; rollback revokes; blocked preview (disabled account) + recovery/relink pass; leak scans clean; `consoleErrorCount 0`, `pageErrorCount 0`, no requestFailures.
- **updates** — 3 tests (2 unit + 1 live), all pass; 10 check groups; 9 shots. Check → preview `1.1.0` (candidate `1.1.0-d080c5552ada`) → two-step consent apply 200 (`dataPreserved true`, 1.1.0) → rollback 1.0.0 → apply after idle 1.1.0 again; seeded running prompt → server-derived `activeTasks: 1` blocks UI with 0 apply POSTs and direct client-claimed `activeTasks:0` refused `active_tasks_running`; browser console/page errors 0, requestFailures 0; owner data sha256 unchanged; final installed 1.1.0.
- **connections** — 16 check groups; 7 shots. 9 provider cards (1 configured loopback + 8 placeholders); Begin connect → real top-level redirect to loopback provider, PKCE S256, single-use code, token exchange + userinfo; `Account connected`; connected account with Default badge. Replay **409 `attempt_replayed`**, denied **403 `authorization_denied`**, wrong state **400 `state_mismatch`**, binding-cookie-only callback (no session cookie) 200; 18 secret values checked absent; pageErrors 0, requestFailures 0 (only expected callback error console entries).
- **live-ui** — 13 check groups; 10 shots. Grouped sidebar (`context / modes Chat·Code·Game Studio / quickActions / work / projects / recents / tools`), one route-derived `aria-current` (`ariaCurrentChat: 1`), no legacy strips; Settings → Updates 1.0.0 → 1.1.0 preview ready with exactly 1 status request and no consent token rendered; logo motion (reduce+System none; reduce+On `shall-lm-breathe`; off none); light↔dark and en↔ar RTL; Plugins Discover 40 cards / 8 groups; Tools picker 0 of 0 → 2 of 2 (`git.status`, `git.diff`); Goal attached once then cleared; queue tray `0 running · 2 queued`; missing update root → 503 `update_root_not_configured` with exactly 1 expected console entry; mobile 390 no overflow; desktop console errors 0.
- **icon** — 13 check groups; 12 shots. All 40 `/plugin-icons/*.svg` 200 `image/svg+xml`, total **44,722 B**, all sha256 match catalog; 40/40 masks and load probes light & dark (color switches light→dark); search `git` → 4, group local-tools → 5, recents → 2; Git detail with CC-BY attribution; Huawei parent-brand-only; forced 404 → 4 failed cards letter fallback, aborted network fallback, aria preserved; mobile 390 all 40 load, no overflow, 0 page/console/server/request failures, 0 external image requests.
- **queue** — 11 check groups; 13 shots. Seed 1 running · 3 queued; out-of-band PATCH bumps revision 1 → 2 → UI save **409 `queue/revision-conflict`** keeps text and adopts revision, second save wins at revision 3; delete → tombstone + Undo strip restores position 3; Send now on busy lane → **409 `queue/lane-busy`** options next/parallel/replace, parallel fork claims its own run while C stays queued; Goal attach → draft holds B waiting → activate releases → pause holds → resume completes; verified goal progress 50% (`roundsUsed 1`); pageErrors 0, requestFailures 0, only expected 409s.
- **goals-lifecycle** — 9 check groups; 3 shots. Goals view → Open → Activate → Start verification → evidence+verify via real HTTP routes → checkpoint via dialog → Complete (empty rationale refused; succeeds with rationale; state `completed`, 100%) → History → Archive (confirm) → Restore (confirm) → state `paused`, `isDone false`; 6 goal route mutations all 200; pageErrors/consoleErrors/requestFailures 0.
- **a11y** — **28/28** combinations (7 viewports × light/dark × en/ar); 524 Tab stops checked and all visible/focus-visible; **1140 contrast text nodes, 0 failures**; 56 modal dialogs trap/restore/Escape; 28 Tools picker; 28 share tablist; 19 screenshots; all flags (no horizontal overflow, exactly one aria-current at boot, H1 headings without skips, modal dialogs, share semantics, reduced motion) true. Headless Chromium only (not VoiceOver/WKWebView).
- **switch** — 1 always-on A07 static contract + 1 live Chromium E2E pass; 13 check groups; 5 shots. A signs in via landing → loopback IdP; running prompt held by real scheduler gate; queued prompt + attached goal + draft; sign-out clears DOM/memory; a held chat poll released after sign-out is rejected by the auth epoch guard; B signs in and sees only B data; server denies all A resources (404 `authz/not-found`); A job keeps running, second A context sees it; B → Switch account → A; A result visible, B markers gone; main-frame paths only `/v3`; `navigationAborts []`.
- **resource-claims** — evidence ok true. Flag off: `SHALL_RESOURCE_PROFILE_AWARE` unset → `maxActive 4`, 4 claims, endpoint enabled false, `resource-profile-state.json` absent throughout. Flag on (real macOS facts at 05:53:42Z: load avg **16.14**, memory pressure **warning**, swap **93.67%**, battery **100% on AC**, thermal fair) → report complete; **effectiveConcurrency 1** (configured 4, profileCap 1, cpuShareCap 1), observed maxActive 1; endpoint matches. Live profile switch to `battery_saver`: capBefore **1**, capAfter **1**, `capWasLowered false` (already at floor under these facts); no aborts while active; after release 2 new claims, maxActive 1. `processKillCallsObserved 0`, no child processes left; no model-unload/indexing-deferral consumer exists at this base (not observed).
- **capture (new)** — 23 check groups; 11 shots; `defectsFound []`. Default opt-in finder/screenshots false; Settings search `capture` → `1 of 16 sections`; opening capture panel issues only `GET /api/v1/capture/opt-in 200` and no preview POST; explicit UI opt-in sends PUT bodies `{finder:true}` then `{screenshots:true}`. Finder UI preview of an in-repo symlink shows canonical target (alias hidden) + digest; nonexistent selection → **400 `capture/resource-unavailable`** with stale preview cleared; consent is confirm+digest gated; dispatch reread then complete 200; post-complete reread 409; foreign origin → **400 `capture/origin-not-allowed`**; screenshot preview permission `not-determined` → consent disabled before grant; permission denied/cancel/deny; revoke 200; audit sink 26 rows; service total 10 previews; 30 capture exchanges metadata-only/no-store, 0 clipboard/getDisplayMedia calls; two-account isolation (recipient opt-in disabled; cannot read owner preview → 404); owner+recipient pageErrors 0.
- **app-bundle-update (new)** — 1 characterization test pass; evidence ok true. Installed app **3.1.0** copied (APFS clone; 1474 files / 30 symlinks): using the `.app` as update root → status `not_initialized`; with the bundle staged and a valid candidate → preview refused **`unsupported_app_bundle`** before consent/symlink gate, `consentTokenIssued false`, apply without consent → `consent_required`, app tree byte-identical, codesign still valid. Minimal ad-hoc-signed bundle preview also refused with signature preserved (codesign verify exit 0). Evidence verdict: **SAFETY GUARD — app-bundle updates are refused before consent/mutation; ad-hoc signature preserved; D08 is still NOT a real app-bundle updater** (`signedAppBundleUpdater false`).
- **simname (new)** — 10/10 tests pass with the opt-in (9 always-on + 1 live Chromium E2E); 11 evidence check groups; 6 shots. Two Chromium contexts (A and B) keep sidebar/search/backlog/draft data separate; same-name / plus-alias / Cyrillic-lookalike A/B/C remain distinct principals; notifications project-scoped (foreign 404); read share opens only the shared subtree; owner-only background reads skipped. Evidence JSON has no top-level `ok` field (written after all assertions).
- **channel-isolation** — 2 always-on contract tests + 1 live packaged-app E2E pass; verdict **`pass`**; live provenance `source.branch swarm/v65-optin-r65`, `source.commit fdfd528220f8f2ba6a048727f6ac445e519b4ce9`, `trackedDirty false`. Stable + Development staged apps launched side by side via LaunchServices in one shared temp HOME on distinct temp ports (**49383, 49384**; owner port 3995 untouched, owner listener PID 6008 at start; launch-to-both-healthy 1738ms), separate profiles/runtime-config/dataDir/SQLite DB/PID/logs/processes; synthetic data cannot cross over HTTP or direct DB; both quit cleanly and restart independently.
- **cold-gui** — 1 always-on launcher test + 1 live packaged GUI test pass: Stable app + DMG cold-launches via LaunchServices, serves `/v3`, Apple-event quit stops the bundled runtime; manifest codesign/plist/dmg verifications true. No evidence JSON (temp only).
- **playwright probe** — real Chromium via the plugin adapter: healthCheck ok, run → 200, title `Shall Playwright Probe`, excerpt `probe ok`, console error captured, screenshot written, headless true; unknown origin denied `policy_denied`.

## 4. Baseline default full suite (`npm test`, no opt-in env)

| Metric | Value |
| --- | --- |
| Exit code | **0** |
| Duration | 120.2s wall (05:56:20Z → 05:58:20Z UTC); summed workspace `duration_ms` 119,012.5 |
| Workspaces run | 26 |
| Tests | **1849** |
| Pass | **1827** |
| Fail | **0** |
| Skipped | **22** |
| Cancelled / todo | 0 / 0 |

At `a81a7df` r60 had 1801 tests / 1782 pass / 0 fail / 19 skipped. Now: **1849 / 1827 / 0 / 22** (+48 tests, +45 pass, +3 skipped); the 3 extra skips are the 3 new opt-in gates (capture, app-bundle-update, simname live), and simname adds 9 always-on passes.

Skipped 22 = **20 opt-in env-gated E2E tests** (all run and passed in the sweep) + `vendor/cezar` submodule uninitialized + optional playwright adapter probe (env not set in baseline). Per-workspace counts are in the report JSON `defaultFullSuite.perWorkspace` (largest: `@shall/local-runtime` 900 tests / 880 pass / 20 skipped; `@shall/shall-product` 434; `@shall/shall-execute` 89 / 88 pass / 1 skip; `@shall/shall-plugins` 70 / 69 pass / 1 skip).

## 5. Repeats — previous flaky shares gate

`SHALL_V64_SHARES_E2E=1` was repeated **5 more times** sequentially after the sweep + baseline (same env overrides, fresh screenshot dir + evidence path, `git checkout -- reports` after each): **5/5 pass**, 1 test / 1 pass / 0 fail / 0 skipped each, 17 check groups each. Wall: 5.4s, 3.0s, 2.8s, 2.9s, 2.9s. Combined with the batch run: **6/6 pass at `fdfd528`**.

Tolerated background navigation aborts: owner `GET /api/v1/plugins/adapters/status net::ERR_ABORTED` in **4/5 repeats**; recipient none; the batch run recorded none. The c5343c7 tolerance path was therefore exercised and every functional share assertion passed — the w126 `OPTIN-REG-1` flake is not reproducible here as a failure.

The w126 queue undo millisecond race (`OPTIN-REG-2`, fixed in c5343c7) is covered by the default full suite run, which is green. No isolated 20-run clock loop was repeated in this sweep.

## 6. Defects and non-defect observations

**None observed at `fdfd528`.** No failing assertion, error, skip or flake in the 21-run sweep; baseline `npm test` exited 0 with 0 failures. There is no failure/root-cause entry to report.

Both w126 defects remain fixed: `OPTIN-REG-2` (queue undo window clock read) is covered by the green baseline. `OPTIN-REG-1` (shares navigation-abort accounting) is exercised above (6/6 pass; tolerated aborts recorded). No test was weakened and no code/test edit was made.

Non-defect observations:

- **Resource-claims under real host load**: this run's facts (load avg 16.14, memory pressure warning, swap 93.67%, battery 100% on AC) produced `effectiveConcurrency 1` for `performance` (r60 was 2), and switching to `battery_saver` kept the cap at 1 (`capWasLowered false`). The test's derivation assertions pass; recorded host facts are point-in-time and not pinned.
- **auth-ui-reload**: one expected/tolerated reload abort (`GET /api/v1/plugins/adapters/status net::ERR_ABORTED`) is listed in `diagnostics.expectedReloadAborts`; pageErrors 0.
- **simname**: evidence JSON has no top-level `ok` boolean; the 10/10 test run passed and the evidence was written after all assertions.

## 7. Limits

- Single sequential run per gate at `fdfd528` (except shares: 1 + 5 repeats). No other gates were repeated; all 21 runs passed.
- Most evidence JSONs' `branch`/`baseCommit` fields are static constants from the authoring worker, not live provenance (see §2); only channel isolation records live provenance. All files were produced at worktree HEAD `fdfd528`.
- Cold GUI and channel isolation launch real AppKit apps via LaunchServices (foreground). Both passed and quit cleanly; no test processes were left behind. Installed owner apps on 3995/3996 were not touched.
- a11y matrix is automated headless Chromium only (no VoiceOver/screen-reader, physical device, WKWebView, or WCAG-conformance claim).
- Real Google accounts / external SaaS / owner data were not used; loopback test IdP/OAuth and temp SQLite only.
- Resource-claims E2E reads point-in-time real host facts and asserts cap derivation, not fixed magnitudes. No model unload or indexing-deferral consumer exists at this base.
- Logs/evidence/screenshots live under `/tmp/w147-optin` (not committed). This report JSON and handoff are the only committed artifacts. `node_modules/` is present in this worktree (gitignored, from `npm ci`).
- Default suite and sweep wall times (120.2s / 337.6s) are single observations while other workers were active on the machine (r60: 80s / 282.8s); counts and results were all green.
- Timeline IDs from the assignment: `tree-4f4d64d567ae884a`, task `v65-optin-r65` (no timeline tool at this delegation depth).

## 8. Session state / next action

- Worktree `.worktrees/worker-147-optin-r65`, branch `swarm/v65-optin-r65`: base `fdfd528` → commit adding only this report JSON + handoff.
- Sweep complete and green; nothing further is pending in this workstream. The integrator may review/merge the branch.
- No product-authorization regression was found at `fdfd528`.
