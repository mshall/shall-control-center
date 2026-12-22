# V6.5 live-browser draft retention + transcript boundary — opt-in E2E

**Status:** BUILT · LIVE_BROWSER_VERIFIED (headless Chromium 161.0.8219.4, Playwright 1.66.1) · **not merged, not pushed**
**Worker:** w189-draft-live · **Branch:** `swarm/v65-draft-live` · **Base:** `bd57847` · **Worktree:** `.worktrees/worker-189-draft-live`
**Timeline:** tree `tree-4f4d64d567ae884a` · task `v65-draft-live` · **As of:** 2026-12-22 14:56 (Asia/Dubai)

> **Headline:** a real headless Chromium against a temp runtime with the **real auth gate + gated loopback IdP**, the **real `DurablePromptScheduler`** and the existing deterministic `scheduler.worker` gate seam. Seed running A + queued B/C → an unsent 183-character multi-line composer draft is typed → Chat/Code/Game Studio tabs, the Queue view, the composer Goal picker, a real inline-edit **409 `queue/revision-conflict`** + retry, a **409 `queue/lane-busy`** Send now → **Run next**, Delete + Undo, and a real **page reload** all leave the exact draft value intact (real `localStorage`, not memory-only). Selecting C's conversation from the sidebar shows **Queued → Running → Completed** in the transcript DOM; the deterministic worker completion text is rendered from `prompt_runs.output_text`. **No SSE / EventSource / model-token stream exists** — the transcript is refreshed by polling `GET /api/v1/conversations/:id/messages`. A live in-progress-typing probe exposed a real draft-loss defect: a chat poll's `restoreDraft()` replaced composer text typed within the 250 ms debounce window. **Fixed in `v3-client.js`** with a pending-draft key guard; the probe is red before and green after.

## 1. Scope files

| File | Change |
| --- | --- |
| `apps/local-runtime/test/v65-draft-live-e2e.test.js` | **NEW** — opt-in real-browser E2E (skips unless `SHALL_V65_DRAFT_LIVE_E2E=1`): loopback IdP sign-in, authenticated API seeding, real scheduler + deterministic gate worker, 15 check groups, 23 screenshots. No fetch mocks / `page.route` / fake cookies. |
| `apps/local-runtime/src/v3-client.js` | **MODIFIED — real defect fix** (allowed by scope): pending-draft key guard (`draftPendingKey`) so `restoreDraft()` cannot overwrite text the owner is still typing; two `sendPrompt` clear sites + `resetWorkspaceMemory()` clear the pending key. ~16 net lines; no style change. |
| `reports/evidence/v65-draft-live-e2e-2026-12-22.json` | **NEW** — machine-readable evidence from the final opt-in run (`ok:true`, browser/runtime config, fixture IDs, per-check API/UI payloads, defect record, console accounting, limits). |
| `reports/screenshots/v65-draft-live-*.png` | **NEW** — 23 screenshots (see §6). |
| `docs/implementation/workstreams/v65-draft-live.md` | This handoff. |

No edits to `app.js`, scheduler, other tests, other docs, registers, package manifests or lockfiles. No merge, push or `main` edit. No owner app/runtime/data/port was touched.

## 2. How to reproduce

```bash
# from the repo root of this worktree (the test is opt-in; default is a skip)
SHALL_V65_DRAFT_LIVE_E2E=1 \
node --test --test-reporter=spec apps/local-runtime/test/v65-draft-live-e2e.test.js
# ✔ V6.5 draft live E2E … (18.5 s) · tests 1 · pass 1 · fail 0

# default mode: skipped with the reason (no browser is launched)
node --test apps/local-runtime/test/v65-draft-live-e2e.test.js
# skipped 1 — opt-in draft live E2E: set SHALL_V65_DRAFT_LIVE_E2E=1 …
```

- `playwright-core@1.66.1` resolves from the repository root `node_modules`; `SHALL_PLAYWRIGHT_CORE_PATH` is still honoured (a `/tmp/w47-pw/node_modules/playwright-core` copy is the last fallback).
- Optional overrides: `SHALL_V65_DRAFT_LIVE_E2E_SCREENSHOT_DIR`, `SHALL_V65_DRAFT_LIVE_E2E_EVIDENCE`. **When unset, an opt-in run writes the committed defaults** `reports/evidence/v65-draft-live-e2e-2026-12-22.json` and `reports/screenshots/` — the command above reproduces the committed evidence.
- Isolation: the test clears every `SHALL_*` env key for its duration (restored in `finally`), sets a synthetic owner name/email, creates a fresh `mkdtemp` data dir, uses `dbPath: ':memory:'`, a reserved localhost port for the runtime, and stops the scheduler / closes browser+server+IdP+DB and deletes the temp dir in `finally`. A partial evidence file (`ok:false` + `error` + failure DOM/console) is still written on failure.

## 3. Real harness — auth, scheduler, browser

| Real in this test | Deterministic / synthetic |
| --- | --- |
| Hono app + all HTTP routes; SQLite through all migrations (`:memory:`); `DurablePromptScheduler` claims/finalizes; per-project concurrency 1 / global 2; auth gate; first-party HttpOnly `SameSite=Strict` session cookie set by the callback; loopback IdP `/authorize` → `/token` → `/jwks` redirects; `AccountMigrationService` verified owner-identity link; the real `v3-client.js` DOM in Chromium | The inner worker body: `createApp({ scheduler: { worker } })` installs the gate worker; it resolves `{status:'completed', output:'deterministic E2E worker completion for <id>'}` only when released. No model/provider/tool/network call. In-process timing (`pollMs:20`, lease/heartbeat/monitor values, `queueUndoWindowMs:120000` for stability). |

The browser uses the real session cookie for every API call (fetches run in the signed-in page). No request interception, route mocks or module shims exist. The only instrumentation is a harmless `window.EventSource` constructor proxy that records URLs (to assert the client never opens a stream) and the Page response/request listeners.

Auth is the existing w64/w76 loopback seam: `SHALL_AUTH_TEST_IDP=1` + `SHALL_AUTH_TEST_DATA=1` + `SHALL_GOOGLE_CLIENT_ID/SECRET/REDIRECT_URI` + `createApp({ authTestIdp: idp })`; `signInApp()` links `OWNER_USER.sub` to the bootstrap owner before the browser clicks **Sign in with Google**. The evidence records `authStatus.{configured,testMode,signedIn}` all true and the cookie flags.

## 4. What the run verified (fresh temp DB, every run)

Final run: A `pr_dd8d3a27`, B `pr_93e9143f`, C `pr_80a92949`; workspace `w_001612c422330b31`, project `p_b7ac3660`; evidence `ok:true`, `finishedAt 2026-12-22T10:55:00.693Z`. Exact values are in `reports/evidence/v65-draft-live-e2e-2026-12-22.json` (`checks.*`).

| # | Scenario | Browser ↔ API ↔ scheduler outcome asserted |
| --- | --- | --- |
| 1 | **Auth gate → loopback IdP sign-in** | Signed-out `/v3` shows “Sign in to open your workspace”; click Sign in → loopback IdP → `/v3?workspaceId=…`; account button shows the owner; `auth/status`: configured/testMode/signedIn true; cookie HttpOnly + SameSite=Strict, not visible to `document.cookie`; workspace is `runtime.bootstrap.workspaceId`. |
| 2 | **Seed running A + queued B/C** | Authenticated `POST /api/v1/prompts` ×3. Real scheduler claims only A (`lease_owner === scheduler.ownerId`); B/C `queued`; API `{running:1, queued:2, waiting:0}`; tray “1 running · 2 queued”; rows `[A #1 running, B #2 queued, C #3 queued]`; row previews are the exact prompt texts; `workerStarted = [A]` only (project lane concurrency 1). |
| 3 | **Type unsent draft** | 183-char, 5-line draft with quotes, backticks, `-`/nested bullets, emoji 🚀, Arabic, and a trailing space: `#v3-input` equals it exactly and **real `localStorage`** key `shall.v3.draft.<projectId>.new.chat` equals it after the 250 ms debounce. Only the chat draft key exists. |
| 4a | **Chat → Code → Game Studio → Chat** | Each experience has its own key (`…new.chat`, `…new.code`, `…new.game`); Code/Game composers start empty with their own typed drafts; returning to Chat restores the 183-char draft **exactly** and all three drafts remain in `localStorage`. |
| 4b | **Queue view → back** | Sidebar `work:queue` → `view=queue`, heading “Queue”, composer hidden (`#v3-composer-wrap[hidden]`); textarea still holds the draft, storage unchanged; “Open chat composer” → `view=chat` → exact draft restored. |
| 4c | **Goal picker (drawer) open/close** | `#v3-goal-button` → modal “Goal for the next prompt” with the fresh-project empty state; composer draft + storage unchanged while open; `[data-goal-picker-close]` → draft still exact. |
| 5 | **Inline edit B: real 409 → retry rev 3** | Out-of-band API `PATCH …/prompts/B/queue` (genuine concurrent writer) bumps B 1 → 2. UI Save (still `expectedRevision:1`) returns **409 `queue/revision-conflict`**; notice: “This prompt changed since you opened it — it is now revision 2. Your text is kept; review it, then Save again to update the latest revision. **Nothing was overwritten.**”; editor adopts revision 2, keeps typed Markdown/title; API still revision 2 with the concurrent text; **composer draft exact + stored in localStorage**. Second Save → 200, revision 3, title/text edited, notice “Saved in place at revision 3…”; after `loadChat→restoreDraft` the composer draft is still exact. |
| 6 | **Send now C: real 409 → Run next** | Click Send now on busy lane → **409 `queue/lane-busy`** (`options:['next','parallel','replace']`) → modal “The lane is busy”; draft exact after the 409. Choose **Run next** → **202 `run_next_pending`**, `accepted:true`, C stays `queued` at queuePosition 2, notice “Accepted — this prompt runs next when the lane frees.”; draft exact after the action. When A is later released, the scheduler claims **C before B** (`workerStarted [A,C,B]`). |
| 7 | **Delete B → confirm → Undo** | Modal “Delete this queued prompt?” names the edited B; confirm → tombstone (`status:'cancelled'`, `tombstoned:true`, `priorStatus:'queued'`), row disappears, Undo strip text; counts “1 running · 1 queued”; draft exact after delete. Undo → row restored at queued position 1, counts “1 running · 2 queued”, notice “Restored to queued at position 1.”; draft exact after Undo. |
| 8 | **Real page reload** | `page.reload()` (same browser context) → boot → `#v3-input` equals the 183-char draft exactly; tray “1 running · 2 queued”; all three per-experience draft keys are in `localStorage`; `indexedDB.databases()` returns `[]` → the draft is **localStorage** persistence, **not** memory-only and not IndexedDB. |
| 9 | **Select a prompt conversation → New chat** | Sidebar conversation for C → URL `conversationId=conv_…` → C's `.message.user[data-message-id]` bubble is exactly C's prompt text; composer is empty for that conversation; the new-chat localStorage draft is untouched. Sidebar quick action **New chat** → exact 183-char draft restored; all three keys intact. |
| 10 | **In-progress typing probe (defect)** | While C's queued transcript polls every 1600 ms: wait for a real `/messages` response, click the composer, type a 91-char probe at 25 ms cadence (~2.3 s > poll interval). **Before the fix**, `#v3-input` was only the suffix `"y character stays in the composer."` (poll `restoreDraft` clobbered the unsaved prefix). **After the fix**, `#v3-input` equals the full probe text, storage is still `null` right after typing, then the 250 ms debounce stores the exact value. |
| 11 | **A releases → C runs → live transcript** | C conversation first shows status text **Pending** / title **Queued**, body “Queued — the authoritative scheduler will pick this up.”, no rich response. Release A (gate) → A completes → scheduler claims C → C `running`; within ≤1.6 s the DOM shows **In Progress** / title **Running** / “Working…” with no rich response; transcript updated by a poll (`messagePollsDuringTransition:1`). Release C → **Done** / title **Completed** and `.rich-response` text equals `deterministic E2E worker completion for pr_80a92949`, exactly equal to `prompt_runs.output_text`. |
| 12 | **B next (edited prompt)** | Scheduler claims B after C; B runs the **edited** text. Release B → B conversation DOM bubble equals `## B edited in the browser…` (not the stale original), status Completed, `.rich-response` equals its deterministic output. |
| 13 | **A transcript** | A conversation DOM shows A's prompt text and Completed + deterministic output. |
| 14 | **Back to New chat after completions** | Sidebar **New chat** → exact draft restored from localStorage; all prompts Completed (`[A,C,B]` worker order); queue tray removed when idle. |
| 15 | **Stream / transcript boundary** | `sseResponses:[]` (no `text/event-stream` ever served), `eventSourceUrls:[]` (no `EventSource` constructed), UI made **no** `/events` request; `GET /api/v1/prompts/:id/events` is `application/json` (`{events:[]}`), not SSE. Transcript updates come from **polling** `GET /api/v1/conversations/:id/messages` (7 poll responses recorded). No model tokens are streamed or fabricated. Output is the deterministic worker string stored in `prompt_runs.output_text`. |
| 16 | **Console / HTTP accounting** | `pageErrors:[]`, `requestFailures:[]`; only two ≥400 responses, both intentional: `409 PATCH /api/v1/prompts/<B>/queue` and `409 POST /api/v1/prompts/<C>/send-now`; exactly 2 standard browser “Failed to load resource: … 409 (Conflict)” console entries, 0 other console errors. |

## 5. Real defect found and fixed (in `v3-client.js`)

**`live-typing-poll-restore-clobber` — high (unsaved composer draft lost while the owner is typing).**

- **Symptom (real browser, pre-fix):** the live typing probe typed a 91-char draft at 25 ms cadence while the queued C transcript polled. After typing, `#v3-input` contained only `"y character stays in the composer."` instead of the full text; the pre-fix assertion failed with that exact actual/expected diff.
- **Cause:** `loadChat()` calls `restoreDraft()` after every `GET /api/v1/conversations/:id/messages` poll. `restoreDraft()` unconditionally assigned the `localStorage` value (`ta.value = localStorage.getItem(key) || ''`). The 250 ms draft debounce had not yet written the in-progress text, so the poll replaced the composer with the previously stored (empty) value mid-typing, and later keystrokes appended to the reverted value. Any user typing for longer than one 1600 ms poll cycle while a transcript is active could lose the typed prefix.
- **Fix:** module-level `draftPendingKey` holds the key whose composer text is newer than localStorage. `saveDraft()` sets it before the 250 ms timer; `writeDraftNow()` clears it when it writes that key; `restoreDraft()` returns without overwriting while the key is pending. The two `sendPrompt()` draft-clear branches (`localStorage.removeItem(draftKey(...))`) and `resetWorkspaceMemory()` also reset the pending key so a stale pending state can never suppress a later restore. No other behavior changed.
- **Verified:** the live-typing probe is red before the fix and green after; full 91-char text stays in `#v3-input`, the debounce then persists it exactly. Related VM and full local-runtime suites pass (below); the existing queue browser E2E passes unchanged after the fix.

No other product defects were found. The earlier two failures during authoring were test-side selector mistakes only (`conversation:<promptId>` instead of `conversation:<conversationId>`, and a poll URL using the prompt id) — fixed in the test, not weakened.

## 6. Evidence artifacts

- `reports/evidence/v65-draft-live-e2e-2026-12-22.json` — final passing run: `ok:true`, browser 161.0.8219.4, runtime/auth config, fixture IDs, `checks.{seed,draftTyped,modeTabs,queueView,goalPicker,editConflict,editSaved,sendNowBusy,sendNowNext,deleteUndo,reload,transcriptQueued,liveTypingPoll,transcriptRunning,transcriptCompleted,transcriptEditedPrompt,transcriptA,afterCompletionNavigation,streamBoundary,console}`, `defectsFound[0]`, `limits`, `screenshots` (23).
- 23 screenshots in `reports/screenshots/`:
  - `v65-draft-live-seeded-1-running-2-queued.png`
  - `v65-draft-live-draft-typed.png`
  - `v65-draft-live-tab-code-own-draft.png`, `v65-draft-live-tab-game-own-draft.png`, `v65-draft-live-tabs-roundtrip-draft-restored.png`
  - `v65-draft-live-queue-view-composer-hidden.png`, `v65-draft-live-queue-view-back-draft-restored.png`
  - `v65-draft-live-goal-picker-open-draft-retained.png`
  - `v65-draft-live-edit-409-draft-retained.png`, `v65-draft-live-edit-saved-draft-retained.png`
  - `v65-draft-live-send-now-409-draft-retained.png`, `v65-draft-live-send-now-next-draft-retained.png`
  - `v65-draft-live-delete-confirm-draft-retained.png`, `v65-draft-live-delete-undo-draft-retained.png`, `v65-draft-live-undo-restored-draft-retained.png`
  - `v65-draft-live-after-reload-draft-restored.png`
  - `v65-draft-live-transcript-queued.png`, `v65-draft-live-live-typing-during-poll.png`, `v65-draft-live-transcript-running.png`
  - `v65-draft-live-transcript-completed-deterministic-output.png`, `v65-draft-live-transcript-b-completed-edited-prompt.png`, `v65-draft-live-transcript-a-completed.png`
  - `v65-draft-live-new-chat-draft-after-completions.png`

## 7. Verification commands (this worktree, 2026-12-22 ~14:56 GST)

| Command | Result |
| --- | --- |
| `node --check apps/local-runtime/test/v65-draft-live-e2e.test.js` · `node --check apps/local-runtime/src/v3-client.js` | pass |
| `SHALL_V65_DRAFT_LIVE_E2E=1 node --test --test-reporter=spec apps/local-runtime/test/v65-draft-live-e2e.test.js` | **1 test, 1 pass, 0 fail** · 18.5 s · Chromium 161.0.8219.4 · 23 screenshots · `ok:true`. Post-fix runs: 3 consecutive passes (18.9 / 18.6 / 18.5 s). Pre-fix the flow reached the live-typing probe and failed there (real defect, see §5). |
| `node --test apps/local-runtime/test/v65-draft-live-e2e.test.js` (default) | **skipped 1** with the opt-in reason (no browser launched). |
| `node --test apps/local-runtime/test/v65-queue-goals-ui.test.js` | 15/15 pass (incl. VM draft test line 907) |
| `node --test apps/local-runtime/test/v65-goals-queue-api.test.js` | 10/10 pass |
| `node --test apps/local-runtime/test/v62-nav-ui.test.js` | 15/15 pass (source-contract draft/nav assertions) |
| `node --test apps/local-runtime/test/v62-rich-editor.test.js` | 18/18 pass |
| `node --test apps/local-runtime/test/*.test.js` | **tests 1013 · pass 987 · fail 0 · skipped 26 · duration 57.3 s** (skips are the pre-existing opt-in GUI gates + this new opt-in test) |
| `SHALL_V65_QUEUE_E2E=1 node --test --test-reporter=spec apps/local-runtime/test/v65-queue-browser-e2e.test.js` (after the client fix; temp evidence/screenshot paths) | **1/1 pass** · 12.0 s · 13 screenshots |

> **Note:** the full-suite run rewrites the tracked `reports/evidence/v64-app-bundle-updater-2026-12-22.json` as a pre-existing test side effect; that unrelated change was reverted with `git checkout --` and is **not** part of this workstream's diff.

## 8. Limits / not claimed

- **Deterministic worker body:** the inner worker is a gated stand-in via the existing `scheduler.worker` seam. Auth, loopback IdP sign-in, cookies, HTTP routes, SQLite schema/migrations, scheduler claims/finalization, conversation reads and the full client DOM are real; no model inference, provider auth, tool or network call is exercised and **no model tokens are claimed**.
- **Headless Chromium at 1440×900 desktop only** — no mobile viewport, screen reader, VoiceOver or native WKWebView pass.
- **Draft persistence scope:** real `localStorage`, verified across a real **page reload in the same browser context** and across route/tab/view/conversation navigation. This is not a full app quit/restart, not IndexedDB, not cross-origin/cross-device sync. Key shape `shall.v3.draft.<projectId>.<conversationId|new>.<experience>`.
- **No streaming:** the client has no SSE/EventSource/WebSocket stream text; transcript updates are polled `GET /conversations/:id/messages`. `GET /prompts/:id/events` returns a JSON progress-event list (not SSE). The "Completed" text is the deterministic worker's `output` string stored in `prompt_runs.output_text`, rendered by the existing chat transcript.
- **The two 409s are real**: an out-of-band API `PATCH` bumping B's revision while the editor is open, and Send now on a busy lane. No mocks or intercepted responses.
- `queueUndoWindowMs` is 120000 (default 60000) for run stability; Undo expiry is covered elsewhere.
- The in-progress-typing probe is timing-driven (waits for a real messages poll response, then types ~2.3 s at 25 ms cadence, longer than the 1600 ms poll interval). Pre-fix it reliably failed with the suffix; post-fix it is stable (3/3 post-fix runs).
- Scheduler timing values are in-process test settings (`pollMs:20`, concurrency 2 / per-project 1).
- No acceptance-register / roadmap edit: the Lead integrates and updates the register.
