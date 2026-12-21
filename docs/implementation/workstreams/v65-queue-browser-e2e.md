# V6.5 inline queue + Goal UI — real headless Chromium E2E against an isolated runtime

**Status:** BUILT · LIVE_BROWSER_VERIFIED (headless Chromium 161.0.8219.4, Playwright 1.66.1) · **not merged, not pushed**
**Worker:** w81-queue-browser-e2e · **Branch:** `swarm/v65-queue-browser-e2e` · **Base:** `2f060b884a18a73efe65a46d0404fa4473b6d768` · **Worktree:** `.worktrees/worker-81-queue-browser-e2e`
**Timeline:** tree `tree-4f4d64d567ae884a` · task `v65-queue-browser-e2e` · **As of:** 2026-12-22 00:44 (Asia/Dubai)

> **Headline:** the inline queue tray and Goal affordances were driven in **real headless Chromium against a real isolated runtime** (temp data dir, `:memory:` SQLite through all migrations, real Hono HTTP routes, real `DurablePromptScheduler`, dynamic port). Seed A running + B/C/D queued → inline edit B hits a **real 409 `queue/revision-conflict`** and wins on retry → Delete D → Undo restores queue position 3 → Send now C on the busy lane → **Parallel fork** claimed as a real independent run → Goal created/attached from the conversation picker holds queued B (draft), activate releases it, **pause freezes dispatch with a free lane**, resume claims B and consumes one Goal round → verified Goal progress renders **50% verified** with the proof trail. **No app.js / v3-client / CSS change was required**: the real worker seam already exists (`createApp({ scheduler: { worker } })`).

## 1. Scope files (only these changed)

| File | Change |
| --- | --- |
| `apps/local-runtime/test/v65-queue-browser-e2e.test.js` | **NEW** — opt-in real-browser E2E (skips unless `SHALL_V65_QUEUE_E2E=1`), deterministic gated worker through the existing scheduler worker seam, no fetch mocks / route interception, no package or product-code change |
| `reports/evidence/v65-queue-browser-e2e-2026-12-22.json` | Machine-readable evidence written by the run (IDs, statuses, counts, revisions, response bodies, console accounting, limits) |
| `reports/screenshots/v65-queue-browser-e2e-*.png` | 13 screenshots (see §5) |
| `docs/implementation/workstreams/v65-queue-browser-e2e.md` | This handoff |

No edits to `app.js`, `v3-client.js`, `v3-style.css`, other docs, other tests, package manifests or lockfiles. No merge, push or `main` edit. `node_modules` was copied from the repository root **locally only** (git-ignored, untracked) to run the suite — nothing about it is committed. No owner app/runtime/data/port was touched.

## 2. How to reproduce

```bash
# from the repo root of this worktree (the test is opt-in; default is a skip)
SHALL_V65_QUEUE_E2E=1 \
node --test --test-reporter=spec apps/local-runtime/test/v65-queue-browser-e2e.test.js
# ✔ V6.5 inline queue browser E2E … (12.1 s) · tests 1 · pass 1 · fail 0

# default mode: skipped with the reason (no browser is launched)
node --test apps/local-runtime/test/v65-queue-browser-e2e.test.js
# skipped 1 — opt-in queue browser E2E: set SHALL_V65_QUEUE_E2E=1 …
```

- `playwright-core@1.66.1` is already a root dependency (`<repo>/node_modules/playwright-core`); `createRequire` resolves it normally (an explicit `SHALL_PLAYWRIGHT_CORE_PATH` is still honoured).
- Optional overrides: `SHALL_V65_QUEUE_E2E_SCREENSHOT_DIR`, `SHALL_V65_QUEUE_E2E_EVIDENCE`. **When unset, an opt-in run writes the committed defaults** `reports/evidence/v65-queue-browser-e2e-2026-12-22.json` and `reports/screenshots/` — so the command above reproduces the committed evidence.
- Isolation: the test clears every `SHALL_*` env key for its duration (restored in `finally`), sets a synthetic owner name/email, creates a fresh `mkdtemp` data dir, uses `dbPath: ':memory:'`, `serve({ port: 0, hostname: '127.0.0.1' })`, and stops the scheduler / closes the browser+server+DB and deletes the temp dir in `finally` even on failure. A partial evidence file (with `ok:false` + `error`) is still written on failure.

## 3. Real worker seam — no app.js change needed

`createApp({ scheduler: { worker } })` **already** exists (app.js ~3385: `const { worker: injectedPromptWorker, ...schedulerRestOptions } = schedulerOptions ?? {}`) and is wrapped by the Goal-aware worker (`goalAwarePromptWorker`): real prompt-eligibility checks, real `goals.claimDispatch` (Goal rounds), then the inner worker. The E2E passes a deterministic async worker that records the claimed prompt id and waits on a manual gate; there is **no model, provider, tool or network call** and no model output is claimed. Everything around it is real:

| Real in this test | Deterministic / synthetic |
| --- | --- |
| Hono app + all HTTP routes; SQLite through migrations; conversation/goal/prompt/revision/tombstone tables; `DurablePromptScheduler` claims, lease owner, per-project concurrency 1 / global 2, Goal hold + Goal dispatch claim; `v3-client.js` DOM in Chromium | The inner worker body (gate → resolves `{status:'completed', output}`) via the existing `scheduler.worker` option; runtime timing (`pollMs: 20`, `leaseMs`/`heartbeatMs`); `queueUndoWindowMs: 120000` (default is 60000, only for run stability) |

## 4. What the run verified (fresh temp DB, every run)

| Scenario | Browser ↔ API ↔ scheduler outcome asserted |
| --- | --- |
| **Seed 3 queued + 1 running** | `POST /api/v1/prompts` A/B/C/D (A first, claimed by the real scheduler). UI `.queue-tray-counts` = “1 running · 3 queued”; UI row order `[A(running), B(#2), C(#3), D(#4)]`; API `{running:1, queued:3, waiting:0}`; worker started **only** A (per-project concurrency 1). |
| **Inline edit B + `expectedRevision` conflict** | Open `[data-queue-edit]` → editor shows B text/title + “revision 1”. An out-of-band API `PATCH …/queue` (real concurrent writer) bumps B to revision 2. UI Save (still `expectedRevision:1`) gets the real **409 `queue/revision-conflict`**; notice: “This prompt changed since you opened it — it is now revision 2. Your text is kept; review it, then Save again to update the latest revision. **Nothing was overwritten.**”; editor adopts revision 2 and the typed Markdown/title survive; API B is **still** revision 2 with the concurrent text. Second Save → 200 → notice “Saved in place at revision 3. Earlier text is kept in revision history.”; API B version 3 = typed Markdown; `prompt_revisions` holds exactly `[v1 original, v2 concurrent]`. |
| **Delete D → confirm → Undo** | Click Delete → modal “Delete this queued prompt?” names D and explains Undo; confirm → UI row gone, Undo strip “Removed “D — …” from the queue. Undo”; counts “1 running · 2 queued”; default API list hides D, `includeDeleted=1` shows `tombstoned:true`, `status:'cancelled'`, `tombstone.priorStatus:'queued'` with a future `expiresAt`. Click Undo → row returns; notice “Restored to queued at position 3.”; API `status:'queued', queuePosition:3`, tombstone cleared/version bumped; UI order back to `[A,B,C,D]` / `#1…#4`. |
| **Send now C on the busy lane → Parallel fork** | Click Send now → first request is `onBusy:'block'` → real **409 `queue/lane-busy`** with `project_lane_busy`, `options:['next','parallel','replace']` and `lane:{effectiveConcurrency:2, perProjectConcurrency:1, globalActive:1, projectRunningIds:[A]}`. Modal “The lane is busy” renders the runtime reason + all three options; choose **Parallel fork** → 200 `parallel_fork`: `fork.id` running, `forkOf:C`, `parentPromptId:null`, `independentContext:true`, original C **still queued at position 2**. API shows running 2 (A + fork) / queued 3; worker started `[A, fork]` (never C); fork and C share the conversation but have different `executionId` and `contextHash`; fork has `dependencies_json:[]`; UI notice names the fork id and counts “2 running · 3 queued”. |
| **Goal create + attach from the conversation picker** | Navigate to B's conversation → `[data-goal-pick="conversation"]` → picker → `＋ New goal` → fill title/objective/2 criteria/priority high/25 rounds → Create → `POST /api/v1/goals` (Draft, revision 1) → attached to B's conversation via the UI; detail modal opens on the Draft goal. API Goal: state `draft`, attachment `conversationId`. API B: `status:'waiting'`, `goalId` set, `blockedReasons:[{code:'goal_not_active', goalId}]`. Click **Activate goal** → notice “Goal activated — 1 prompt(s) released.”; B becomes `queued`; goal `active`; UI back to “2 running · 3 queued”. |
| **Pause freezes dispatch / Resume continues** | Click Pause (conversation goal strip) → notice “Goal paused — new dispatch frozen; 1 queued prompt(s) moved to waiting.”; UI “2 running · 3 queued · 1 waiting”; API B `waiting` with `blockedReasons` `goal_paused` + `dispatch_frozen`; goal `paused`. Release A+fork; scheduler runs C then D (not goal-attached) → after they finish: API `{running:0, queued:0, waiting:1}`, UI “0 running · 1 queued · 1 waiting”. **With the lane idle, 600 ms of 20 ms scheduler polls pass and B never reaches the worker** (`workerStarted=[A,fork,C,D]`); visible Goal strip is Paused/Resume; `roundGuard.roundsUsed:0`. Click **Resume** → notice “Goal resumed — 1 held prompt(s) released.”; B `queued` → claimed (`status:'running'`, `lease_owner === scheduler.ownerId`), worker starts B; UI “1 running · 0 queued”; release → B `completed`; goal `roundGuard.roundsUsed:1`, `remaining:24`. |
| **Verified progress display** | Via real routes: `POST /goals/:id/evidence` (criterion 1, `test`) + `POST /goals/:id/verify` (verified) → `GET /progress` → `progress.percent:50`, `roundsUsed:1`, `isDone:false`. In the UI: `#v3-goal-button` picker (it refetches goals) shows “50% verified”; Details → Goal detail shows “50% verified”, Verified criterion + “Rounds 1 / 25”, `role="progressbar" aria-valuenow="50" aria-label="Goal verified progress"`; “View progress & proof” modal shows “Progress & proof”, 50%, “Evidence 1 · Verifications 1”, the evidence title/summary and the verification verdict/note, “Rounds 1 / 25 · state active · Not done”. |
| **Console / HTTP accounting** | `pageErrors:[]`, `requestFailures:[]`; the only ≥400 responses are the **two intentional real 409s** (`409 PATCH …/B/queue`, `409 POST …/C/send-now`) which produce exactly the 2 standard “Failed to load resource: … 409 (Conflict)” console entries. No other console errors, no JS exceptions. |

Latest evidence run (2026-12-22 00:44 GST): A `pr_9cde110d`, B `pr_8044911d`, C `pr_66ca295e`, D `pr_268d8ca4`, fork `pr_2ecde41e`, Goal `goal_a1b7a50789d8dadcfa` — exact values are in `reports/evidence/v65-queue-browser-e2e-2026-12-22.json` (`checks.seed`, `editConflict`, `editSaved`, `deleteUndo`, `sendNowParallel`, `goalAttach`, `goalPaused`, `pauseFreeze`, `resumeContinue`, `progressDisplay`, `console`).

## 5. Evidence artifacts

- `reports/evidence/v65-queue-browser-e2e-2026-12-22.json` — the run record above (`ok:true`, browser version, runtime config, fixture IDs, per-check API/UI payloads, console accounting, limits, screenshot list).
- 13 screenshots in `reports/screenshots/`:
  - `v65-queue-browser-e2e-running-queued.png` — 1 running · 3 queued, rows #1–#4
  - `v65-queue-browser-e2e-edit-conflict.png` — inline editor after the real 409, revision 2 + “Nothing was overwritten”
  - `v65-queue-browser-e2e-edit-saved.png` — “Saved in place at revision 3…”, edited title/preview
  - `v65-queue-browser-e2e-delete-undo.png` — tombstone + persistent Undo strip
  - `v65-queue-browser-e2e-undo-restored.png` — restored at position 3, order `[A,B,C,D]`
  - `v65-queue-browser-e2e-busy-lane-modal.png` — real busy-lane modal with reasons + Run next / Parallel fork / Stop current & send now
  - `v65-queue-browser-e2e-parallel-fork.png` — 2 running · 3 queued + fork notice
  - `v65-queue-browser-e2e-goal-created-attached.png` — Draft Goal detail after create/attach
  - `v65-queue-browser-e2e-goal-paused.png` — paused Goal + waiting prompt notice/counts
  - `v65-queue-browser-e2e-goal-paused-free-lane.png` — 0 running · 1 queued · 1 waiting (paused, lane free)
  - `v65-queue-browser-e2e-goal-resumed.png` — 1 running · 0 queued after Resume
  - `v65-queue-browser-e2e-goal-progress-detail.png` — Goal detail: 50% verified, Verified criterion, rounds 1/25, progressbar
  - `v65-queue-browser-e2e-goal-progress-proof.png` — Progress & proof: 50%, evidence 1 / verifications 1, proof trail, rounds

## 6. Verification commands (this worktree, 2026-12-22 00:44 GST)

| Command | Result |
| --- | --- |
| `node --check apps/local-runtime/test/v65-queue-browser-e2e.test.js` | pass |
| `SHALL_V65_QUEUE_E2E=1 node --test --test-reporter=spec apps/local-runtime/test/v65-queue-browser-e2e.test.js` | **1 test, 1 pass, 0 fail** · ~12.1 s · Chromium 161.0.8219.4 (run 5× across the session: all pass) |
| `node --test apps/local-runtime/test/v65-queue-browser-e2e.test.js` (default) | **skipped 1** with the opt-in reason (no browser) |
| `node --test apps/local-runtime/test/*.test.js` | **tests 556 · pass 552 · fail 0 · skipped 4** (~44 s); skips = the 3 pre-existing opt-in GUI tests (2× V6.4 macOS staged-app/cold-launch + V6.5 live UI E2E) + this new opt-in E2E |
| `node --test apps/local-runtime/test/v65-goals-queue-api.test.js` | 9/9 pass (seam sanity, unchanged) |

## 7. Defects found

**None in product code.** The only changes after the first authoring pass were test-side: (a) the busy-lane modal lists the running prompt **ids** from `lane.projectRunningIds` rather than its title, so the assertion reads the id (the title shown in the modal is the selected prompt C); (b) the progress-detail ARIA values are captured before the proof modal replaces the detail modal. No `app.js` / `v3-client.js` / CSS / contract defect was required to be reported to the Lead.

## 8. Limits / not claimed

- **Deterministic worker body:** the inner worker is a gated stand-in (installed through the existing `scheduler.worker` seam). Claim/finalize, Goal eligibility, Goal dispatch rounds, HTTP routes, SQLite schema/migrations, leases and the client DOM are real; no model inference, provider, tool or network call is exercised and no model output is claimed.
- Headless Chromium at **1440×900 desktop only** — no mobile viewport, screen reader, VoiceOver or native WKWebView pass for this slice.
- The edit revision conflict is produced by an out-of-band **real API PATCH** while the inline editor is open (a genuine concurrent writer) — no fake fetch / `page.route` interception exists in this test.
- Goal **verified progress 50%** is produced through the real `/evidence` + `/verify` HTTP routes because the client exposes no add-evidence/verify controls; what the browser assertions cover is the picker/detail/progress rendering of that server state.
- `queueUndoWindowMs` is passed as **120000** for stability (default 60000); expired-Undo → 410 is covered by `v65-goals-queue-api.test.js`, not this browser run.
- The scheduler runs with in-process test timing (`pollMs:20`, concurrency 2, per-project 1). The freeze proof waits a bounded **600 ms** idle window (~30 poll ticks) plus state checks (API `waiting`, worker-started list, goal paused, rounds 0) — it is not a wall-clock SLA.
- No app.js / v3-client / v3-style / package-manifest change; no production service, owner port or owner data was touched.
