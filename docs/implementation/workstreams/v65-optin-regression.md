# V6.5 opt-in acceptance E2E regression sweep (w126)

**Status:** FOLLOW-UP FIXES APPLIED AND VERIFIED (commit `c5343c7`) · initial sweep at `69f30a9`: 14/15 opt-in gates passed, shares flaky, baseline 1 fail → **after fix: full `npm test` 1763 tests / 1746 pass / 0 fail / 17 skipped; shares E2E 10/10; delete/undo loop 30/30; queue browser E2E 1/1** · not merged, not pushed
**Worker:** w126-optin-regression · **Branch:** `swarm/v65-optin-regression` · **Base:** `69f30a9` (`docs(v64): record round 56 outbox wiring, native startup/recovery and test hardening`) · commits `2e47e2b` (initial report) → `c5343c7` (fixes)
**Worktree:** `.worktrees/worker-126-optin-regression` · **Timeline:** tree `tree-4f4d64d567ae884a` · task `v65-optin-regression`
**As of:** 2026-12-22 07:55 UTC (11:55 Asia/Dubai)
**Machine-readable report:** `reports/evidence/v65-optin-regression-2026-12-22.json` (contains the initial sweep + `followUpFixes`)

> **Headline:** all 15 env-gated acceptance tests available at `69f30a9` (13 headless-Chromium browser E2Es + channel isolation + cold packaged GUI) plus the optional playwright adapter live probe were run sequentially at `69f30a9` with real `playwright-core@1.66.1` / Chromium `161.0.8219.4` and no test weakening. **14 of 15 gates passed**; **`v64-shares-live-e2e` failed** on its final `requestFailures` assertion with `GET /api/v1/projects net::ERR_ABORTED` (2/8 runs, test brittleness). **Default `npm test` baseline: 1762 tests, 1744 pass, 1 fail, 17 skipped** — the fail is a real millisecond clock race in `queueDeleteHandler`. Both defects were first reported (no edits in the initial sweep), then **lead-approved fixes were applied in `c5343c7` and all targeted reruns are green (§9)**.

## 1. Scope files

Initial report commit `2e47e2b` (only these two added):

| File | Change |
| --- | --- |
| `reports/evidence/v65-optin-regression-2026-12-22.json` | New machine-readable report: environment, per-run command/duration/counts/highlights, baseline failure, repeat/flake data, defects, limits; followed by the `followUpFixes` block. |
| `docs/implementation/workstreams/v65-optin-regression.md` | This handoff. |

Lead-approved follow-up commit `c5343c7` additionally changed (see §9):

| File | Change |
| --- | --- |
| `apps/local-runtime/src/app.js` | `queueDeleteHandler`: `expiresAt` derived from the same `at` as `deletedAt` (one clock read). |
| `apps/local-runtime/test/v64-shares-live-e2e.test.js` | `requestFailures` accounting tolerates only optional background `GET … net::ERR_ABORTED` (never `/api/v1/shares*` or `/api/v1/auth`); owner + recipient failures asserted; tolerated aborts recorded in evidence. |
| `apps/local-runtime/test/v65-goals-queue-api.test.js` | New deterministic 1 ms `Date.now`-skew regression test for the Undo window. |

No manifest, lockfile, other doc or other code/test edits. `npm ci` created `node_modules/` (gitignored) because the worktree had none. No merge, push or `main` edit.

## 2. Environment and method

- `darwin arm64`, macOS 27.0.1 (26A434); `node v24.15.0`; `npm 11.12.1`; **`playwright-core 1.66.1`** installed via `npm ci --no-audit --no-fund` in this worktree (default `node_modules` resolution, no `SHALL_PLAYWRIGHT_CORE_PATH` override); Chromium `161.0.8219.4` (Playwright chromium revision 1260 in `~/Library/Caches/ms-playwright/chromium-1260`).
- Gate inventory: `grep` for `process.env.<NAME> === '1'` across `apps/local-runtime/test` and `packages/*/test` → exactly **15** `SHALL_V64_*` / `SHALL_V65_*` opt-in gates. Plus 1 optional two-var playwright adapter probe (`SHALL_V65_PLAYWRIGHT_CORE_PATH` + `SHALL_V65_PLAYWRIGHT_EXECUTABLE_PATH`).
- **Sequential** one test file per `node --test --test-reporter=spec <file>` invocation; every evidence/screenshot env override was pointed at `/tmp/w126-optin/...`; after each run `git checkout -- reports` and `git status --porcelain` was empty again. Nothing in `reports/` was overwritten.
- No real Google/OAuth credentials, owner data, owner ports or installed apps were used (loopback test IdP/OAuth provider, temp SQLite, dynamic ports, as authored).
- Evidence caveat: most opt-in tests embed **static branch/baseCommit constants** from the worker that authored them (e.g. emergency `baseCommit 01fabc8c`, queue `baseCommit 2f060b88`) — those JSON fields are not this run's provenance. Only `v64-channel-isolation.json` records live provenance (`branch swarm/v65-optin-regression`, `commit 69f30a9`, `trackedDirty false`). Run provenance is the worktree HEAD `69f30a9` for everything here.

### Exact command pattern

```bash
# from the worktree root, e.g. the queue E2E:
SHALL_V65_QUEUE_E2E=1 \
SHALL_V65_QUEUE_E2E_SCREENSHOT_DIR=/tmp/w126-optin/screenshots/queue \
SHALL_V65_QUEUE_E2E_EVIDENCE=/tmp/w126-optin/evidence/v65-queue-browser-e2e-2026-12-22.json \
node --test --test-reporter=spec apps/local-runtime/test/v65-queue-browser-e2e.test.js

# packaged gates:
SHALL_V64_CHANNEL_ISOLATION=1 SHALL_V64_CHANNEL_ISOLATION_EVIDENCE=/tmp/w126-optin/evidence/v64-channel-isolation.json \
  node --test --test-reporter=spec apps/local-runtime/test/v64-channel-isolation.test.js
SHALL_V64_COLD_GUI=1 node --test --test-reporter=spec apps/local-runtime/test/v64-stable-package-cold.test.js

# optional adapter probe:
SHALL_V65_PLAYWRIGHT_CORE_PATH="$PWD/node_modules/playwright-core" \
SHALL_V65_PLAYWRIGHT_EXECUTABLE_PATH="$HOME/Library/Caches/ms-playwright/chromium-1260/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing" \
node --test --test-reporter=spec --test-name-pattern="playwright live probe" packages/shall-plugins/test/v65-local-adapters.test.js

# baseline (default env, no opt-in flags):
npm test
```

Per-run full command strings (all env overrides) are in the report JSON `optInRuns[].command`.

## 3. Opt-in run results (batch, sequential, at 69f30a9)

| # | Gate | Test file | Result | Wall | Node tests (pass/fail/skip) | Evidence |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `SHALL_V64_AUTH_UI_E2E=1` | `v64-auth-ui-reload.test.js` | ✅ pass | 5s | 11 / 11 / 0 (10 VM + 1 live) | ok, 10 checks, 4 shots |
| 2 | `SHALL_V64_EMERGENCY_E2E=1` | `v64-emergency-e2e.test.js` | ✅ pass | 5s | 1 / 1 / 0 | ok, 17 checks, 6 shots |
| 3 | `SHALL_V64_REPAIR_E2E=1` | `v64-repair-live-e2e.test.js` | ✅ pass | 4s | 1 / 1 / 0 | ok, 12 checks, 7 shots |
| 4 | `SHALL_V64_SHARES_E2E=1` | `v64-shares-live-e2e.test.js` | ❌ **FAIL** | 3s | 1 / 0 / 1 | ok=false, 16 checks, 5 shots |
| 5 | `SHALL_V64_MYSHARES_E2E=1` | `v64-myshares-live-e2e.test.js` | ✅ pass | 7s | 1 / 1 / 0 | ok, 14 checks, 6 shots |
| 6 | `SHALL_V64_MIGRATION_E2E=1` | `v64-owner-migration-live-e2e.test.js` | ✅ pass | 5s | 1 / 1 / 0 | ok, 11 checks, 9 shots |
| 7 | `SHALL_V64_UPDATES_E2E=1` | `v64-updates-apply-e2e.test.js` | ✅ pass | 6s | 3 / 3 / 0 (2 unit + 1 live) | ok, 10 checks, 9 shots |
| 8 | `SHALL_V65_CONNECTIONS_E2E=1` | `v65-connections-live-e2e.test.js` | ✅ pass | 5s | 1 / 1 / 0 | ok, 16 checks, 7 shots |
| 9 | `SHALL_V65_LIVE_UI_E2E=1` | `v65-live-ui-e2e.test.js` | ✅ pass | 13s | 1 / 1 / 0 | ok, 13 checks, 10 shots |
| 10 | `SHALL_V65_ICON_E2E=1` | `v65-icon-live-e2e.test.js` | ✅ pass | 23s | 1 / 1 / 0 | ok, 13 checks, 12 shots |
| 11 | `SHALL_V65_QUEUE_E2E=1` | `v65-queue-browser-e2e.test.js` | ✅ pass | 13s | 1 / 1 / 0 | ok, 11 checks, 13 shots |
| 12 | `SHALL_V65_GOALS_LIFECYCLE_E2E=1` | `v65-goals-lifecycle-e2e.test.js` | ✅ pass | 5s | 1 / 1 / 0 | ok, 9 checks, 3 shots |
| 13 | `SHALL_V65_A11Y_E2E=1` | `v65-a11y-matrix.test.js` | ✅ pass | 82s | 1 / 1 / 0 | ok, 28/28 matrix, 19 shots |
| 14 | `SHALL_V64_CHANNEL_ISOLATION=1` | `v64-channel-isolation.test.js` | ✅ pass | 61s | 3 / 3 / 0 (2 contract + 1 live) | verdict `pass` |
| 15 | `SHALL_V64_COLD_GUI=1` | `v64-stable-package-cold.test.js` | ✅ pass | 28s | 2 / 2 / 0 (1 contract + 1 live) | log only (temp) |
| 16 | optional probe (2 env vars) | `packages/shall-plugins/test/v65-local-adapters.test.js` (`--test-name-pattern="playwright live probe"`) | ✅ pass | 1s | 1 / 1 / 0 | log only |

**Totals:** 16 runs, 15 pass, 1 fail; 31 tests in these files, 30 pass, 1 fail, 0 skipped; 266s summed wall across these 16 runs (13 browser gates 176s + channel isolation 61s + cold GUI 28s + probe 1s); the 7 extra shares reruns are not in this sum. Screenshot files written (all under `/tmp/w126-optin/screenshots`, not committed): 110 in the batch.

### Key evidence outputs (per gate, condensed; full JSON in the report)

- **auth-ui-reload** — 10 always-on A08 VM/static tests + live Chromium two-account IdP E2E in one run, all 11 pass. Locked reload → overlay + account hint, no protected data; wrong-account reauth → 403 `auth/reauth-account-mismatch`; unlock reauth rotates session; sessions revoke (2 listed, one revoked 200); sign-out-everywhere revokes 2, leaves account B signed in; 0 page errors.
- **emergency** — 7 emergency controls rendered with scope matrices and irreversible-effects text. Stop Current Task → `requested — awaiting confirmation`; second confirm while unacknowledged → **409**; acknowledge → confirmed, 4 audit events (`requested`, `dispatch_frozen`, `awaiting_confirmation`, `confirmed`); Pause Workspace confirmed; effects report 2 stops/2 irreversible; resume → paused goal reported; after Goal resume held prompts are claimed; mobile 390 no overflow; 0 page errors (only the deliberate 409 console entry).
- **repair** — preview `needsConfirmation 5` + `manual 1`; stale fingerprint → **409 `repair/plan-stale`** with fresh fingerprint (no auto-retry); confirmed apply → 200 `applied verified`; 5 actions applied (stale PID/lock removed, log rotated 5,244,928 B archive with matching digest, expired caches/temp pruned); **owner SQLite DB + WAL byte-identical**; 2 audit rows (refused then applied); pageErrors 0, requestFailures 0.
- **shares** — ❌ failed at test line 1030 (`assert.deepEqual(diagB.requestFailures, [])`, got `["GET /api/v1/projects net::ERR_ABORTED"]`). Everything before that passed: owner A create 201 (exact account, read, future expiry), duplicate 409 `shares/already-exists` with `details.shareId`, audit `share_created`, B sees only shared workspace/project (200 read, write/unshared 403/404), A revoke 200 → revoked row + audit `share_revoked` + reason, B's next request 404 `authz/not-found`, lists empty, reload shows `Route unavailable`, no secret in DOM/localStorage. Evidence JSON `ok:false`, all 16 checks captured.
- **myshares** — B empty state (`GET /api/v1/shares/mine` 200 `shares: []`) → A creates workspace read share (201) → B refresh shows active row with resource/actions/expiry/state/grantor/share id → B owner revoke/list/audit 403 `shares/forbidden` → A revokes with reason (200) → B sees revoked row with `includeInactive=true`, default list empty, next context/workspace 404, lists empty; 4 observed `/shares/mine` responses; no secret leaks. Its `requestFailures` includes `GET /api/v1/plugins/adapters/status net::ERR_ABORTED` which this test explicitly tolerates.
- **migration** — signed-out dry-run preview writes nothing and sets no ticket/session; owner_link OAuth loopback callback sets only the HttpOnly/SameSite=Strict ticket cookie; READY preview, link button disabled until confirmation checkbox, owner-proof 201 one-time + claim linked, still signed out; normal sign-in shows linked identity; rollback with reason + confirm revokes link/session; blocked preview (disabled account) + recovery/relink passes; console/page errors 0, requestFailures [].
- **updates** — real temp managed install 1.0.0; check → preview 1.1.0 (`1.1.0-d080c5552ada`); two-step consent apply → 200 (backup `backup-f6687d0dccd2`, dataPreserved, 1.1.0); rollback → 1.0.0 restored, data intact; seeded running prompt → server-derived `activeTasks: 1` blocks UI with no apply POST and direct client-claimed `activeTasks: 0` refused `active_tasks_running`; after idle the same UI flow applies 1.1.0 again; browser errors 0; owner data sha256 unchanged.
- **connections** — 9 provider cards (1 configured loopback + 8 placeholders without connect buttons); Begin connect → real top-level redirect to loopback provider, PKCE S256, single-use code, token exchange + userinfo; callback page `Account connected`; connected account row with Default badge; replay → 409 `attempt_replayed` (no new token exchange); denied → 403 `authorization_denied`; wrong state → 400 `state_mismatch`; binding-cookie-only callback (no session cookie) → 200; 18 secrets checked absent; pageErrors 0, requestFailures 0.
- **live-ui** — grouped sidebar (context / modes Chat·Code·Game Studio / quickActions / work / projects / recents / tools), exactly one route-derived `aria-current`, no legacy strips; Settings → Updates 1.0.0→1.1.0 preview ready with exactly 1 status request and no consent token rendered; logo motion (reduce+System none, reduce+On `shall-lm-breathe`); light↔dark + en↔ar RTL immediate; Plugins Discover 40 cards/8 groups; Tools picker 0 of 0 → 2 of 2 (`git.status`,`git.diff`) after enable; Goal attached once then cleared, queue tray `0 running · 2 queued`; missing update root → 503 `update_root_not_configured` + exactly the expected single 503 console entry; mobile 390 no overflow; desktop console errors 0.
- **icon** — all 40 `/plugin-icons/*.svg` served 200 `image/svg+xml`, total **44,722 B**, all sha256 match catalog; 40/40 masks + load probes light and dark (currentColor switches); search `git`→4, group local-tools→5, recents→2; Git detail + CC-BY attribution, Huawei parent-mark; forced 404 → 4 failed cards letter fallback `G`, aborted network → `H` fallback, aria preserved; mobile 390 all 40 load, no overflow; 0 page/console/server/request failures, 0 external image requests.
- **queue** — seed 1 running · 3 queued in live order; out-of-band PATCH bumps revision 1→2 → UI save 409 `queue/revision-conflict`, keeps text, adopts revision, second save wins at revision 3; delete → tombstone + Undo strip restores original position 3; Send now on busy lane → 409 `queue/lane-busy` options next/parallel/replace, parallel fork claims its own run while C stays queued; Goal attach → draft goal holds B waiting → activate releases → pause holds → resume completes; verified goal progress 50% (roundsUsed 1); pageErrors 0, requestFailures 0 (only expected 409s).
- **goals** — Goals view → Open → Activate → Start verification (confirm) → evidence+verify via real HTTP routes → checkpoint via dialog → `Complete` refuses empty rationale, succeeds with rationale once gates pass (state completed, 100%) → History revisions+events+integrity → Archive (confirm) → Restore (confirm) → state paused, isDone false; all goal route mutations 200; console/page errors 0.
- **a11y** — **28/28** combinations (7 viewports × light/dark × en/ar); 524 Tab stops named/focus-visible; **1140 contrast text nodes, 0 failures**; 56 modal dialogs trap/restore/Escape; 28 Tools picker; 28 share tablist; 19 screenshots; all flags (no overflow, H1 headings, exactly one aria-current at boot, reduced motion) true. Headless Chromium only (not VoiceOver/WKWebView).
- **channel-isolation** — 2 always-on contract tests + live packaged E2E pass; verdict `pass`; `source.branch swarm/v65-optin-regression`, `source.commit 69f30a9`, `trackedDirty false`. Stable + Development staged apps launched side by side in one shared temp HOME on distinct ports, separate profiles/runtime-config/dataDir/SQLite DB/PID/logs/processes, synthetic data cannot cross over HTTP or direct DB, both quit cleanly and restart independently.
- **cold-gui** — 1 always-on launcher test + live packaged GUI test pass: Stable staging app + DMG built in temp, DMG mounted and copied out cold, launched via LaunchServices on a free loopback port, bundled Node runtime serves health + `/v3` + assets + account UI markers, PID-targeted Apple-event quit stops host and bundled runtime; manifest codesign/plist/dmg verifications true. Test writes no evidence JSON.
- **playwright adapter probe** — real Chromium via the plugin adapter: healthCheck ok, run → 200, title `Shall Playwright Probe`, excerpt `probe ok`, console error captured, screenshot written, headless true; unknown origin denied `policy_denied`.

## 4. Baseline default full suite (`npm test`, no opt-in env)

| Metric | Value |
| --- | --- |
| Exit code | **1** |
| Duration | 100s wall; summed workspace `duration_ms` 98,263.7 |
| Workspaces run | 26 |
| Tests | **1762** |
| Pass | **1744** |
| Fail | **1** |
| Skipped | **17** |
| Cancelled / todo | 0 / 0 |

Checkpoint CP-2026-12-22-254 claims 1749 tests / 1732 pass / 0 fail / 17 skipped. At `69f30a9` this run observed **1762 tests / 1744 pass / 1 fail / 17 skipped** — 13 more tests than the checkpoint text and 1 unexpected failure.

Skipped 17 = **15 opt-in env-gated E2E tests** + `vendor/cezar` submodule uninitialized + optional playwright adapter probe (env not set). The opt-in sweep above covers all 15 + the probe.

### Baseline failure — queue undo timing race (`OPTIN-REG-2`)

```
✖ V6.5 inline queue delete + Undo: atomic tombstone, preserved conversation/goal/dependencies and order, revalidating Undo and expiry
  test/v65-goals-queue-api.test.js:399
  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:
  60001 !== 60000
  assert.equal(Date.parse(deleted.body.tombstone.expiresAt) - Date.parse(deleted.body.tombstone.deletedAt), 60_000)
```

**Root cause (code):** `apps/local-runtime/src/app.js` `queueDeleteHandler` reads the clock twice — `const at = queueNowIso()` (line 4833: `new Date().toISOString()`) is used for `deletedAt`, then `expiresAt: new Date(Date.now() + QUEUE_UNDO_WINDOW_MS).toISOString()` (around line 7296). If the millisecond ticks between those two reads, `expiresAt − deletedAt` is **60001** (or 59999 the other way) instead of exactly 60_000. The test asserts exact equality.
**Intermittent:** isolated reruns of `--test-name-pattern="inline queue delete"` passed 3/3, then a 20-run loop produced **1 failure with 60001** (1/20). The baseline full-suite run hit it; later isolated reruns passed.
**Fix applied in `c5343c7` (§9):** `expiresAt` is now derived from the same `at` value: `new Date(Date.parse(at) + QUEUE_UNDO_WINDOW_MS).toISOString()`.

## 5. Flaky opt-in failure — shares `requestFailures` (`OPTIN-REG-1`)

- **Assertion:** `apps/local-runtime/test/v64-shares-live-e2e.test.js:1030` → `assert.deepEqual(diagB.requestFailures, [])`
- **Actual:** `['GET /api/v1/projects net::ERR_ABORTED']` (expected `[]`), after `pageB.reload({ waitUntil: 'domcontentloaded' })` at line 959.
- **Rate:** failed **2 of 8 runs** (batch run + rerun 6); passed 6/8 (two initial isolated reruns + 5 in the loop). Every failure had the same single line and same assertion.
- **Root cause:** Chromium reports an in-flight optional background `GET /api/v1/projects` as `net::ERR_ABORTED` when the recipient page reloads (navigation abort, not an HTTP/share failure). The later `v64-myshares-live-e2e.test.js` (w101) was already adapted to tolerate `net::ERR_ABORTED` navigation aborts on optional background refreshes (lines ~999–1008, `abortedOptional`, while keeping any `/api/v1/shares/mine` failure fatal) — the older shares test still requires `requestFailures` to be exactly `[]`.
- **Not an authorization failure:** every assertion before line 1030 passed in the failed runs (create 201, duplicate 409, audit, revoke 200, B loses access 404, reload recovery, sidebar empty, names gone).
- **Suggested fix (applied in `c5343c7`, §9):** align the shares test's request-failure accounting with the myshares test (ignore only `net::ERR_ABORTED` from optional background refreshes; keep `/api/v1/shares*` failures fatal).
- Evidence for the failed runs: `/tmp/w126-optin/evidence/v64-shares-live-e2e-2026-12-22.json` (`ok:false`) and `...-rerun6.json`; passing reruns `...-rerun{1,2,3,4,5,7}.json`. Not committed.

## 6. Defects (initial sweep; both fixed in follow-up `c5343c7` — see §9)

| ID | Severity | File | Summary | Status |
| --- | --- | --- | --- | --- |
| OPTIN-REG-1 | low | `apps/local-runtime/test/v64-shares-live-e2e.test.js:1030` | Shares E2E fails 2/8 runs on `GET /api/v1/projects net::ERR_ABORTED` navigation abort counted as request failure; myshares test already tolerates this. | Fixed in `c5343c7`, verified §9 |
| OPTIN-REG-2 | low | `apps/local-runtime/src/app.js` `queueDeleteHandler` (~7293-7296) / `apps/local-runtime/test/v65-goals-queue-api.test.js:399` | Tombstone `expiresAt − deletedAt` can be 60001/59999 ms because of two separate clock reads; baseline full-suite failure (1/20 isolated loop). | Fixed in `c5343c7`, verified §9 |

## 7. Limits

- Overall verdict is **not all-green**: baseline `npm test` = 1 fail (OPTIN-REG-2, intermittent); shares opt-in gate did not pass the batch run (OPTIN-REG-1, flaky). 14/15 opt-in gates passed the batch run; shares passed 6/8 total runs.
- Baseline was run once before the opt-in sweep; not repeated after it.
- Most evidence JSONs' `branch`/`baseCommit` fields are static constants from the authoring worker, not live provenance (see §2); only channel isolation records live provenance. All files were produced at worktree HEAD `69f30a9`.
- Cold GUI and channel isolation launch real AppKit apps via LaunchServices (foreground focus). Both passed and quit cleanly; no test processes were left behind. The pre-existing installed Stable/Dev apps (started before this sweep) were not touched.
- a11y matrix is automated headless Chromium only (no VoiceOver/screen-reader, physical device, WKWebView, or WCAG-conformance claim).
- Real Google accounts / external SaaS / owner data were not used; loopback test IdP/OAuth and temp SQLite only.
- Logs/evidence/screenshots live under `/tmp/w126-optin` (not committed). This report JSON and handoff are the only committed artifacts. `node_modules/` is present in this worktree (gitignored, from `npm ci`).
- Timeline IDs from the assignment: `tree-4f4d64d567ae884a`, task `v65-optin-regression` (no timeline tool at this delegation depth).

## 8. Session state / next action

- Worktree `.worktrees/worker-126-optin-regression`, branch `swarm/v65-optin-regression`: base `69f30a9` → `2e47e2b` (initial report) → `c5343c7` (fixes) → this report/handoff update commit.
- All requested reruns after the fix are green (§9). Nothing further is pending in this workstream; the integrator may merge the branch.
- No product-authorization regression was found in the opt-in sweep.

## 9. Follow-up fixes (lead-approved) — commit `c5343c7`

**Status:** FIXED_AND_VERIFIED · commit `c5343c7` `fix(v65): exact queue undo window and tolerate optional nav aborts in shares E2E` · branch `swarm/v65-optin-regression` · base `69f30a9`.

### 9.1 `OPTIN-REG-2` — one clock read for the Undo window (`apps/local-runtime/src/app.js`)

`queueDeleteHandler` now computes `expiresAt: new Date(Date.parse(at) + QUEUE_UNDO_WINDOW_MS).toISOString()` from the same `at` used for `deletedAt` (was a second `Date.now()` read). The Undo window is exactly 60 000 ms for every delete.

**Deterministic regression** added to `apps/local-runtime/test/v65-goals-queue-api.test.js`: it overrides `Date.now` to be +1 ms while `new Date()` stays real, deletes a queued prompt, and asserts `expiresAt − deletedAt === 60_000` and `expiresAt === deletedAt + 60_000`. Negative control: with only `app.js` reverted to `69f30a9`, this exact test fails **60001 !== 60000**; with the fix it passes.

### 9.2 `OPTIN-REG-1` — optional background navigation aborts (`apps/local-runtime/test/v64-shares-live-e2e.test.js`)

Replaced `assert.deepEqual(diagB.requestFailures, [])` with:

```js
const abortedOptional = (line) => /^GET \S+ net::ERR_ABORTED$/.test(line)
  && !line.includes('/api/v1/shares') && !line.includes('/api/v1/auth');
```

- Only background `GET ... net::ERR_ABORTED` lines are tolerated; any `net::ERR_ABORTED` on `/api/v1/shares*` or `/api/v1/auth` stays fatal, as does any non-abort failure, any non-GET abort, any page error, any unexpected HTTP error.
- Both `ownerFailures` and `recipientFailures` (after filtering) must now be empty — the owner assertion is new.
- Tolerated lines are recorded in `evidence.checks.toleratedNavigationAborts` (17 checks per run now; all 16 prior share checks unchanged).

### 9.3 Reruns after the fix (all in this worktree at `c5343c7`)

| Check | Command | Result |
| --- | --- | --- |
| goals-queue file | `node --test --test-reporter=spec apps/local-runtime/test/v65-goals-queue-api.test.js` | **10 tests, 10 pass, 0 fail** (1.6 s) |
| delete/undo loop | 30 × `node --test --test-name-pattern="inline queue delete" apps/local-runtime/test/v65-goals-queue-api.test.js` | **30/30 iterations pass** (2 tests each: original + new regression; 60 test executions, 0 fail) |
| whole suite | `npm test` | **exit 0, 1763 tests, 1746 pass, 0 fail, 17 skipped**, 71 s wall, 26 workspaces (pre-fix: 1762 / 1744 / 1 / 17; +1 new regression, the failing test now passes) |
| shares E2E ×10 | `SHALL_V64_SHARES_E2E=1 SHALL_V64_SHARES_E2E_SCREENSHOT_DIR=/tmp/... SHALL_V64_SHARES_E2E_EVIDENCE=/tmp/... node --test ... apps/local-runtime/test/v64-shares-live-e2e.test.js` | **10/10 pass** (2–3 s each), `ok:true`, 17 checks, 5 screenshots per run |
| queue browser E2E | `SHALL_V65_QUEUE_E2E=1 ... node --test ... apps/local-runtime/test/v65-queue-browser-e2e.test.js` | **1/1 pass**, 11 checks, 13 screenshots (delete/Undo browser flow still works with the new expiry derivation) |

Shares reruns recorded tolerated aborts: recipient `GET /api/v1/projects net::ERR_ABORTED` in **7 of 10** runs and owner `GET /api/v1/plugins/adapters/status net::ERR_ABORTED` in **9 of 10** runs — i.e. the old strict assertion would have failed on the majority of aborts; with the fix all 10 pass and every functional share assertion still runs.

**Follow-up limits:** the other 12 opt-in gates were not re-run after the fix (their code paths are unchanged; they passed pre-fix). Only `npm test` was run once after the fix, plus the repeats above. Evidence/screenshots from the post-fix runs are in `/tmp/w126-optin/postfix/` (not committed; the report JSON `followUpFixes.verificationAfterFix` holds counts/paths). `Date.now` is overridden only for the single delete request and restored in `finally`.
