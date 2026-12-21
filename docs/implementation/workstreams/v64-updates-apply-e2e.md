# V6.4 §8 — real-browser Updates & Versions apply + rollback E2E

**Status:** BUILT · LIVE_BROWSER_VERIFIED with headless Chromium 161.0.8219.4 (Playwright 1.66.1) · **not merged, not pushed**
**Worker:** `w85-updates-apply-e2e` · **Branch:** `swarm/v64-updates-apply-e2e` · **Base:** `722a7dd`
**Code commit:** `7234eec070289bafe80d5ce293264251019312d4` (E2E + `updateCenter.js` fixes + 2 regressions + evidence + 9 screenshots; this docs-only update adds the SHA)
**Worktree:** `.worktrees/worker-85-updates-apply-e2e`
**Timeline:** tree `tree-4f4d64d567ae884a` · task `v64-updates-apply-e2e`
**As of:** 2026-12-22 01:08 (Asia/Dubai)

> **Headline:** real Chromium drove Settings → Updates & Versions on a temp managed install and real in-process runtime: **Check now → Preview (one-time consent token) → Install update… → Install update now** changed **1.0.0 → 1.1.0** with the server-derived activeTasks count 0, **Roll back… → Confirm rollback** restored **1.0.0** byte-identically with owner data intact, and a seeded running prompt (`activeTasks = 1`) blocked an apply both in the UI (no `POST /api/v1/updates/apply`) and at the engine. Three 64-hex consent tokens were issued and **none appeared in DOM, storage, browser logs or captured server console**. Two low-severity UI complaints found by the first run were fixed in `updateCenter.js` after lead approval and now have always-on regression tests.

## 1. Scope files

| File | Change |
| --- | --- |
| `apps/local-runtime/test/v64-updates-apply-e2e.test.js` | **New** — opt-in real headless-Chromium E2E (`SHALL_V64_UPDATES_E2E=1`) + **2 always-on pure regression tests** for the approved `updateCenter.js` fixes. |
| `apps/local-runtime/src/updateCenter.js` | **Modified after lead approval** (only this product file): numeric `at` normalization in the reducer; current-`activeTasks` gate derivation + blocked heading for a ready preview; non-duplicated busy alert copy. No `v3-client.js` / `v3-style.css` / `app.js` edit. |
| `reports/evidence/v64-updates-apply-e2e-2026-12-22.json` | **New** — machine-readable evidence written by the passing live run (written only when the opted-in test passes). |
| `reports/screenshots/v64-updates-apply-e2e-*.png` | **New** — 9 screenshots (1440×2400 viewport captured after scrolling to the Updates card; interactive viewport was 1440×900). |
| `docs/implementation/workstreams/v64-updates-apply-e2e.md` | **New** — this handoff. |

No `app.js`, client shell/stylesheet, package manifest/lockfile, Swift, packaging, migration or other workstream doc was touched. No owner data, port, installed app, external network or `main` was touched; no merge or push.

## 2. What the real browser proved (run of 2026-12-22 01:08 GST)

| Requirement | Observed evidence (same run) |
| --- | --- |
| Real Chromium + temp runtime/DB + temp managed install + temp candidate | `createApp({dbPath:':memory:', dataDir: <temp>, autoStartScheduler:false})` on a dynamic `127.0.0.1` port; `SHALL_UPDATE_ROOT` temp dir initialized to **1.0.0** (stable, data schema 1, 2 app files); `SHALL_UPDATE_SOURCE_DIR` temp dir with a valid 1.1.0 manifest (`manifestSha256 d080c555…`, 2 artifacts, 61 B, data schema 1→1). `initializeInstall` + `check` re-verified both sha256s. |
| Navigate `/v3` → Settings → Updates & Versions | `/v3?workspaceId=…&experience=chat&view=chat&projectId=…` → `#v3-account-gear` → `#v3-updates-mount`: installed version **1.0.0**, channel Stable, data schema 1, revision 0; “Automatic installation — Disabled” with `data-update-auto-install="disabled"` and **0** toggle/checkbox/radio/switch controls. |
| Check now → Preview → explicit two-step install | `POST /api/v1/updates/check` → `available:true, version:'1.1.0', kind:'upgrade', staged:true, candidateId:'1.1.0-d080c5552ada', activeTasks:0`; UI “Update available — version 1.1.0” (still installed 1.0.0). `POST /api/v1/updates/preview` → `ok:true`, gates **candidate · compatibility · activeTasks · disk · backup all true**, `activeTasks:0`, `consent.required:true`, 64-hex token; UI `data-update-preview="ready"` “Ready to install”. **Step 1** `Install update…` opened `data-update-confirm="install"` (“Confirm update to 1.1.0”, `data-update-idle-state="idle"`, `data-update-install-blocked="none"`, install enabled); **step 2** `Install update now` → `POST /api/v1/updates/apply` `{consentToken}` → `ok:true, 1.0.0 → 1.1.0, dataPreserved:true, appliedFiles:['lib/installed-version.txt','lib/feature.js'], revision 0→1`. |
| Installed version changed in UI/status; owner data preserved | UI `[data-update-installed-version]` **1.1.0**, last result `apply/success` with `consentResult` “accepted — one-time token consumed”, rollback offered. `GET /api/v1/updates/status` → **version 1.1.0**, `backupId backup-0da0db243bb2`, `previousVersion 1.0.0`, revision 1, `pendingConsent:false`; `state/install.json` and `app/lib/installed-version.txt` = 1.1.0; `app/lib/feature.js` sha256 matches the manifest; non-target `main.js` unchanged; **`data/owner/notes.txt` sha256 `eb5bb494…` unchanged** (87 B), pending consent consumed. |
| Rollback confirm → success restores previous version and data intact | UI `Roll back…` → `data-update-confirm="rollback"` “Confirm rollback to 1.0.0” → `Confirm rollback` → `POST /api/v1/updates/rollback {confirm:true}` → `ok:true, 1.1.0 → 1.0.0, dataPreserved:true, restoredFiles:2, revision:2`. UI + status back to **1.0.0**, `backupId:null`; `install.files` **deep-equal to the initial inventory**; marker 1.0.0; `feature.js` gone; **owner data sha unchanged**. |
| activeTasks > 0 blocks apply (server-derived) | After a ready idle preview + open confirmation, created a real prompt with `POST /api/v1/prompts` (status `queued`) and set its `prompt_runs.status='running'` via the temp runtime DB; `GET /api/v1/updates/status` → **activeTasks:1**. Clicking `Install update now` made the controller re-read the server count and block locally: **0 new `POST /api/v1/updates/apply`**, `data-update-idle-state="busy"`, `data-update-install-blocked="active-task"`, `data-update-install-blocked-code="active_tasks_running"`, install disabled, version still 1.0.0. A direct `POST /api/v1/updates/apply {consentToken, activeTasks:0}` returned HTTP 200 **`{ok:false, code:'active_tasks_running'}`** (client-supplied count ignored); version stayed 1.0.0 and the consented token was consumed. After setting the prompt to `completed`, status read **activeTasks:0**, `Preview again` issued a fresh token with `activeTasks:0`, and **Install update… → Install update now** succeeded **1.0.0 → 1.1.0, revision 3**, data still intact. |
| Token never in DOM/localStorage/logs | Three distinct 64-hex tokens issued. At six checkpoints (after preview, after confirm, after apply, after preview 2, after preview 3, final): **0** hits in document HTML (`documentElement.outerHTML`), **localStorage**, **sessionStorage**, browser console (all message types), page errors and captured server `console.*` output. Across every `/api/v1/updates/*` response body only **`/api/v1/updates/preview`** carried a token; apply responses never echoed one; `state/pending-consent.json` exists only between preview and apply/server-refusal and is removed after single use. Evidence records counts only — never a token value (also asserted before writing). |
| Browser health | **0** console messages, 0 page errors, 0 request failures, 0 HTTP ≥400. Update requests: GET status 15, POST check 2, POST preview 3, POST apply **2** (no apply POST for the UI block), POST rollback 1. Server console messages captured: 0. |
| Audit trail | `state/audit.json`: 10 entries; apply success ×2, rollback success ×1, apply failed `active_tasks_running` ×1 (from the direct server-gate probe), preview ready ×3, check staged ×2, init ×1. The UI-blocked attempt wrote no engine audit entry because no apply request was sent. |

## 3. Defects found, approved fix and regressions

The first live run found two low-severity UI issues. The lead approved fixing only what is isolated to **`apps/local-runtime/src/updateCenter.js`**. Product files owned by w84 (`v3-client.js`, `v3-style.css`) were **not** edited. Both fixes are asserted by the live run and by two always-on unit regressions in the new test file.

### 3.1 `v64-updates-last-result-unknown-time` — FIXED (cosmetic timestamp)

- **Before:** the real UI showed “Preview ready — consent token issued **unknown time**”, “Update installed **unknown time**”, “Rollback complete **unknown time**” (screenshots 04/05/07 of the first run).
- **Root cause:** the controller dispatches `check/preview/apply/rollback/status …loaded` and `action/error` with `at: now()` (epoch **ms number**), while `updateCenterReducer` did `const at = firstString(e.at)` which accepts strings only → `lastResult.at = null` → `formatTimestamp(null)` → “unknown time”.
- **Fix:** the reducer now normalizes `e.at` via `toTimeMs()` to an ISO string (`new Date(ms).toISOString()`), falling back to `firstString(e.at)` for non-time strings, else `null` (so “unknown time” stays the explicit fallback for a missing/invalid timestamp).
- **After (screenshots 04, 05, 07 in this branch):** `Last result — …` shows a real UTC time, e.g. “Update installed 2026-12-21 21:08 UTC”, “Rollback complete …”. The live run asserts the timestamp shape and `unknown time` absence for check, apply and rollback.
- **Regression test:** `V6.4 regression: numeric reducer/controller \`at\` values become ISO so Last result shows real UTC time` (always runs; reducer numeric/string/missing + controller `now: () => NOW`).

### 3.2 `stale-preview-gates-after-active-task-refresh` — FIXED (copy/consistency only)

- **Before:** after the server count changed 0 → 1 while the confirmation was open, the safety behaviour was already correct (install disabled, no apply request) but the card still said “Ready to install — version 1.1.0” and listed “✓ Active tasks — No active tasks (verified 0)”; the busy sentence was rendered twice (idle-state paragraph + blocked alert).
- **Fix (all in `updateCenter.js`):**
  - `selectUpdateCenter` re-derives the displayed **`activeTasks` gate** from the current server-derived count for a **ready** preview: `ok:false` + `code:"active_tasks_running"` (or `active_tasks_unknown` when the count is unknown) and summary “N active task(s) running — wait until zero.” / “Active-task count unknown — a verified 0 is required.” Blocked previews keep the gates that explain why that preview was refused.
  - `renderPreviewBlock` changes the heading to “**Install blocked — active tasks are running** — version 1.1.0” (or “Install blocked — active-task count not verified”) when tasks are not idle, instead of “Ready to install”.
  - The blocked confirmation alert now carries distinct copy (“The install control stays disabled until every active task has finished.” / “…until the active-task count is verified.”) while the `data-update-idle-state="busy|unknown"` paragraph and all stable `data-update-*` hooks remain; the busy sentence appears once.
- **After (screenshot 08 in this branch):** heading blocked, gate `data-update-gate="activeTasks" data-update-gate-ok="false"` with “1 active task(s) running — wait until zero. active_tasks_running”, one busy sentence, install disabled. A fresh idle preview restores the passing gate and “Ready to install”.
- **Regression test:** `V6.4 regression: a refreshed activeTasks count re-labels the shown gate and the busy sentence is not duplicated` (always runs; idle → busy → idle → unknown, heading/gate/duplicate counts/button disabled).
- Existing `v64-update-center-ui.test.js` (22/22) and `v65-ui-integrations.test.js` still pass with the same hooks/copy they assert.

## 4. How to reproduce

```bash
# from the worktree root (default run: 2 regression tests pass, live E2E is skipped)
node --test --test-reporter=spec apps/local-runtime/test/v64-updates-apply-e2e.test.js
# tests 3 · pass 2 · fail 0 · skipped 1

# opt-in live run (root playwright-core 1.66.1 + cached Chromium 161.0.8219.4 was used)
SHALL_V64_UPDATES_E2E=1 \
  node --test --test-reporter=spec apps/local-runtime/test/v64-updates-apply-e2e.test.js
# tests 3 · pass 3 · fail 0 · skipped 0 (~5.9 s)
```

Optional env: `SHALL_PLAYWRIGHT_CORE_PATH` (else root `playwright-core`, then `/tmp/w47-pw/node_modules/playwright-core`), `SHALL_V64_UPDATES_E2E_SCREENSHOT_DIR` (default `reports/screenshots`), `SHALL_V64_UPDATES_E2E_EVIDENCE` (default `reports/evidence/v64-updates-apply-e2e-2026-12-22.json`).

The test clears every `SHALL_*` env key for the duration (restored in `finally`), uses a synthetic owner name/email, a fresh `mkdtemp` base for runtime data + update root + candidate, `dbPath: ':memory:'`, `autoStartScheduler:false`, and `serve({port:0, hostname:'127.0.0.1'})`. All three temp dirs are removed in `finally`; no owner server/port/data is used.

## 5. Verification run

Run from the worktree root on 2026-12-22 (Asia/Dubai):

```bash
# live E2E after the approved updateCenter.js fixes (same run that wrote the evidence)
SHALL_V64_UPDATES_E2E=1 node --test --test-reporter=spec apps/local-runtime/test/v64-updates-apply-e2e.test.js
# tests 3 · pass 3 · fail 0 · skipped 0 · duration ≈5.9 s
# ✔ numeric `at` regression · ✔ activeTasks gate/busy-sentence regression · ✔ real Chromium apply/rollback E2E

# default (non-opt-in) run
node --test --test-reporter=spec apps/local-runtime/test/v64-updates-apply-e2e.test.js
# tests 3 · pass 2 · fail 0 · skipped 1 (only the live E2E is skipped, with its reason)

# existing update UI contract suite after the fixes (run together with the new file)
node --test --test-reporter=spec apps/local-runtime/test/v64-updates-apply-e2e.test.js apps/local-runtime/test/v64-update-center-ui.test.js
# tests 25 · pass 24 · fail 0 · skipped 1 (22/22 in v64-update-center-ui.test.js)

# full local-runtime suite, default mode
node --test --test-concurrency=1 --test-reporter=spec apps/local-runtime/test/*.test.js
# tests 590 · pass 585 · fail 0 · skipped 5 · duration ≈114.7 s · exit 0
# skips are the 5 opt-in live/packaged tests (2 channel/DMG GUI + v64 updates E2E
#   + v65 live UI E2E + v65 queue browser E2E), all skipped with their env reason.

node --check apps/local-runtime/src/updateCenter.js
node --check apps/local-runtime/test/v64-updates-apply-e2e.test.js
git diff --check
```

The live run used the root `playwright-core` **1.66.1** dependency and the cached Playwright Chromium **161.0.8219.4** executable; the browser was launched `headless: true`. Evidence records `startedAt`/`finishedAt` `2026-12-21T21:08:29Z`–`21:08:34Z` (2026-12-22 01:08 GST).

## 6. Evidence and screenshots

- `reports/evidence/v64-updates-apply-e2e-2026-12-22.json` — `ok:true`; browser; fixture (candidate id/sha256/data sha); `checks.{initial,checkNow,preview,confirm,apply,rollback,activeTaskGate,applyAfterIdle,browser,final}`; `tokenHandling` (6 checkpoints + response-path list, counts only); `defects` (fixed), `observations` (fixed), `limits`, screenshot names.
- `reports/screenshots/v64-updates-apply-e2e-01-settings-installed-1.0.0.png` — Settings → Updates & Versions, installed 1.0.0, auto install disabled.
- `…-02-check-available-1.1.0.png` — Check now: Update available 1.1.0 (staged/verified, installed still 1.0.0).
- `…-03-preview-ready.png` — Preview ready: 5 gates, backup plan 154 B app+data, one-time consent hidden, Install update… button.
- `…-04-confirm-install.png` — explicit step 1 confirmation: “Confirm update to 1.1.0”, idle verified 0, “Install update now”.
- `…-05-applied-1.1.0.png` — apply success: installed **1.1.0**, revision 1, Last result **Update installed <UTC time>**, rollback available (backup id).
- `…-06-rollback-confirm.png` — explicit rollback confirmation to 1.0.0 with backup id and warning.
- `…-07-rolled-back-1.0.0.png` — rollback success: installed **1.0.0**, revision 2, “Rollback complete <UTC time>”, no backup recorded.
- `…-08-active-task-blocked.png` — after the server count became 1: top error `active_tasks_running`, **Install blocked — active tasks are running**, gate ✗ with “1 active task(s) running — wait until zero.”, one busy sentence, install disabled; version still 1.0.0.
- `…-09-applied-after-idle.png` — after clearing the prompt and re-previewing: **1.1.0** applied again (revision 3) with data preserved.

## 7. Limits / not claimed

- Headless Chromium only (1440×900 desktop viewport, DSF 1); no physical keyboard/mouse, screen reader, native WKWebView, mobile, RTL/Arabic or real display-scaling pass. This is an additional verification on top of the DOM/controller tests; it does not replace them.
- The active-task scenario seeds a real queued prompt via `POST /api/v1/prompts` and then sets its `prompt_runs.status='running'` through the in-process temp `:memory:` DB handle; the scheduler is **not** started, no real model work runs. It is later set to `completed` to unblock.
- The direct server-gate apply `{consentToken, activeTasks:0}` while active is an additional out-of-UI probe and consumes that preview token (single-use); the visible final success comes from a fresh preview taken after the task was cleared.
- Rollback across a **data-schema change** (refused by design), disk-gate refusal, tampered artifacts, crash recovery and auto-install disabling at the engine remain covered by `v64-updates.test.js` / `v65-plugin-update-api.test.js`; this E2E uses a compatible data schema 1→1 update to also exercise a successful rollback.
- No downloader/signature infrastructure exists: the candidate is a temp local directory with a valid sha256 manifest, per the V6.4 contract. No real network was used.
- Screenshots use a temporary 1440×2400 viewport scrolled to the card because the card lives in the inner `#v3-view` scroll container (Playwright element screenshots leave blank bands there); the interactive viewport is 1440×900.
- `updateCenter.js` was edited only after the lead's explicit approval in this thread; `v3-client.js` / `v3-style.css` (w84) and `app.js` were not touched.
- The live test writes `reports/screenshots/v64-updates-apply-e2e-*.png` and `reports/evidence/v64-updates-apply-e2e-2026-12-22.json` by default only when `SHALL_V64_UPDATES_E2E=1`; a default run only skips it.
