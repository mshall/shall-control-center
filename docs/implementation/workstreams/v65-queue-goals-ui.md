# V6.5 §3/§4 — inline queue tray + first-class Goal UI (v3 client)

**Status:** BUILT · VM_TESTED (static assertions + real-source VM harness with mocked fetch) — **no live browser/Playwright smoke, no live runtime exercised**. Not merged, not pushed.
**Worker:** w52-queue-goals-ui · **Branch:** `swarm/v65-queue-goals-ui` · **Base:** `6041055` (6041055e16e089883079b5171f706dbb4c20f386) · **Worktree:** `.worktrees/worker-52-queue-goals-ui` · **As of:** 2026-12-21 (Asia/Dubai), Node v24.15.0
**Scope (only these files were touched):**

| File | Change |
|---|---|
| `apps/local-runtime/src/v3-client.js` | +~1085 lines: queue tray, inline edit, delete/Undo, send-now strategies, Goal affordances (picker/detail/edit/create/lifecycle/progress+proof), wiring hooks. No backend/shared contract changes. |
| `apps/local-runtime/src/v3-style.css` | +104 lines: V6.5 tray / goal strip / picker / proof styles + a 620px mobile block |
| `apps/local-runtime/test/v65-queue-goals-ui.test.js` | NEW — 15 tests (4 static + 11 VM real-source with mocked fetch) |
| `docs/implementation/workstreams/v65-queue-goals-ui.md` | This handoff |

No migration, `app.js`, `v3-shell.js`, Swift, packaging, other docs or existing tests were edited. `node_modules` was copied from the repository root **locally only** (git-ignored, untracked) to run the suite. Nothing was merged or pushed; `main` untouched.

---

## 1. Executive summary

- A compact **live queue tray is injected immediately above the composer** inside the existing `#v3-composer-wrap` (before `.composer`), so it is shared by **Chat / Code / Game Studio** without editing `v3-shell.js`. With no active work (and no undo/notice) the whole block is hidden (`box.hidden = true`, empty innerHTML).
- The tray header always shows the **`N running · N queued`** counts (`role="status" aria-live="polite"`; a `· N waiting` suffix appears only when waiting rows exist). It toggles a scrollable row list (default open) via `aria-expanded`/`aria-controls`.
- Rows are **ordered**: running first, then `queuePosition` (then `created_at`). Each row shows `#order`, a text+shape status badge (`Queued` / `Waiting` / `Running`) and its title/preview. **Expandable detail** (row disclosure button with `aria-expanded` + `aria-controls`) reveals the full prompt, **attachments, Goal, model, mode, revision and the API's precise blocking reasons** (`blockedReasons`).
- **Direct Edit / Send now / Delete** controls are always visible on every row (desktop and mobile, wrapping + ≥38px touch targets on mobile). Running rows disable them and never offer in-place mutation; the UI states "Running — never edited in place."
- **Inline Markdown edit** (textarea + formatting toolbar — bold, italic, heading, bulleted/numbered list, inline code, fenced code block, blockquote). Save sends `PATCH /api/v1/prompts/:id/queue` with `expectedRevision`, `promptText`, `title` and an idempotent `commandId`; Save/Cancel; ⌘/Ctrl+Enter saves, Esc cancels. Re-renders during typing are suppressed so text/focus survive; polling defers tray renders while an edit is open.
  - **409 `queue/revision-conflict`**: the local text is kept, the edit adopts `currentRevision` from the response, and the notice says the prompt changed and nothing was overwritten — the owner reviews and Saves again. No silent retry/overwrite.
  - **409 `queue/claimed` / `queue/invalid-state` / `queue/cancelled` / `queue/deleted`**: an inline fallback panel preserves the edited text and offers **"Send edited text as follow-up"** (new prompt in the same conversation, normal queue) or **"Create queued duplicate"** (`queueOnly:true`). The fallback payload deliberately has **no `goalId`** (no silent Goal carryover).
- **Delete** opens a confirm modal, calls `DELETE /api/v1/prompts/:id/queue` with `expectedRevision` + `commandId`, and keeps a persistent **Undo** strip (`POST /api/v1/prompts/:id/queue/restore` with `undoToken`). An expired Undo (410 `queue/undo-expired`) is reported honestly and cleared; revision/claimed conflicts on delete are surfaced.
- **Send now** first tries `onBusy:'block'` (idle lane claim). `409 queue/blocked` opens a modal listing every runtime reason (`code`, `message`, `goalTitle`). `409 queue/lane-busy` opens the busy-lane modal with the runtime options: **Run next** (`onBusy:'next'`), **Parallel fork** (`onBusy:'parallel'`), **Stop current & send now** (`onBusy:'replace'`, behind a second explicit confirmation naming the run that will be stopped). `cancel-not-acknowledged`, `scheduler-not-running`, `manual-approval-single-use`, `claim-not-acquired` are shown as refusals with the API reasons — never as success.
- **First-class Goal affordance beside the composer**: an injected `◎ Goal` button in `.composer-left` (title updates to the explicitly selected goal). It opens a picker modal (mode `next`) listing project Goals with state badge, verified-progress/assessing text, "Use for next prompt", "Details", "New goal", "No goal". Choosing is **explicit and memory-only** (`state.goalSelectionId`), never stored in localStorage, cleared after a successful prompt create and on every route/context change (`applyRouteChange`). The prompt create payload sends `goalId: selectedGoal()?.id || null`. The next prompt without a selection sends `goalId:null` — no carryover.
- **Compact goal strip** above the tray shows: the next-prompt selection (`Next prompt goal`, state badge, progress text, Pause/Activate/Resume, Change, Clear, "This prompt only — not carried over.") and conversation-attached Goals (`Conversation goal` + title, progress, Pause/Resume, Progress & proof, Edit, Detach, Delete).
- **Conversation header** (top of the chat shell when a conversation is open) is a labelled "Conversation goal" group: attached Goals with the same affordances plus `◎ Set a goal for this conversation…` (picker mode `conversation` → `POST /api/v1/goals/:id/attach {conversationId}`).
- **Prompt rows** show their Goals as semantic chips (`goalBadgeHtml` + title button → Goal detail + progress). The row **More/detail** modal lists the prompt's Goals with **Open goal / Detach** and offers **Set a Goal for this prompt…** (picker mode `prompt` → `attach {promptRunId}`).
- **Goal detail modal** (fetch `GET /api/v1/goals/:id` + `/progress`): semantic state badge, verified-progress progressbar (`role="progressbar"`, `aria-valuenow`; when criteria are empty it renders "Assessing scope" and `aria-valuetext="Assessing scope"` — never a fake %), objective, weighted acceptance criteria with verified/rejected/unverified text status, checkpoints (met/not met), dispatch blockers from the API, round guard, attachments. Actions: **Activate** (draft), **Pause**, **Resume**, **Edit** (`POST …/revise` with `expectedRevision` = revision number; conflicts surfaced), **View progress & proof** (`GET …/progress`; criteria, progressbar, checkpoints, dispatch/rounds and the proof trail: evidence titles/kind/criterion/summary, verification verdict/note, counts), **Attach/Detach to this conversation**, **Use for next prompt**, **Delete goal** (confirm; `DELETE /api/v1/goals/:id` soft delete; copy states history is preserved and attachments closed).
- **New Goal modal** (from the picker): title, objective, one-criterion-per-line acceptance criteria, priority, maxRounds, optional deadline → `POST /api/v1/goals {projectId, …}` (created in Draft); then set/attach (depending on the picker mode) and open the detail modal so it can be activated.
- **Accessibility**: status text + shape (not colour alone) via existing `.status` classes and `data-goal-state` / `data-queue-status`; `role="status"` live counts/notices; labelled `role="group"` strips; buttons with text / aria-label; `role="progressbar"`; modal uses the existing `role="dialog"` + focus handling; mobile block at 620px wraps controls, enlarges tap targets (38px) and lets long text wrap anywhere.
- **Preserved**: w47 auth/lock gating (queue/goal loaders return early while `!authContentAllowed()`; the queue UI clears and hides; `resetWorkspaceMemory` clears queue/goal state + DOM), the fail-closed `#v3-app.auth-blocked #v3-composer-wrap { display:none }`, w35 navigation/draft flows (`restoreDraft`, `writeDraftNow`, route source of truth, `draftKey`), message output rendering (`output_html || esc(output_text)`), polling and near-bottom **scroll** behaviour (`renderChat` unchanged), and the static shell.

## 2. Routes used (existing only — no contract changes)

| UI action | Request |
|---|---|
| live queue list / counts | `GET /api/v1/prompts?projectId=…&limit=200` (project-scoped; `queued`/`waiting`/`running` counts + `queuePosition`, `blockedReasons`, `goals[]`, `attachments[]`, `version`, `requested_model_id`) |
| inline edit save | `PATCH /api/v1/prompts/:id/queue` `{projectId, expectedRevision, promptText, title, commandId}` |
| delete | `DELETE /api/v1/prompts/:id/queue` `{projectId, expectedRevision, commandId}` |
| Undo | `POST /api/v1/prompts/:id/queue/restore` `{projectId, undoToken, commandId}` |
| send now | `POST /api/v1/prompts/:id/send-now` `{projectId, onBusy: block\|next\|parallel\|replace, expectedRevision, commandId}` |
| fallback follow-up / duplicate | `POST /api/v1/prompts` (same conversation, **no goalId**; `queueOnly:true` for duplicate) |
| prompt create with Goal | `POST /api/v1/prompts {…, goalId}` |
| project Goals | `GET /api/v1/goals?projectId=…&includeArchived=1` |
| Goal detail / progress+proof | `GET /api/v1/goals/:id`, `GET /api/v1/goals/:id/progress` |
| Goal create | `POST /api/v1/goals` `{projectId, title, objective, acceptanceCriteria[], priority, maxRounds?, deadlineAt?}` |
| Goal edit | `POST /api/v1/goals/:id/revise` `{expectedRevision, changes, summary}` |
| Goal lifecycle | `POST …/activate`, `POST …/pause` `{reason}`, `POST …/resume`, `DELETE /api/v1/goals/:id` `{reason}` |
| Goal attach / detach | `POST /api/v1/goals/:id/attach` `{conversationId}` or `{promptRunId}`; `POST /api/v1/goals/:id/detach` same target + `reason` |

`commandId` is a random UUID (fallback `qcmd_<ts>_<n>`) per confirmed action; ids are always `encodeURIComponent`-encoded; every request sends the **explicit** `projectId` from the current route.

## 3. Test coverage map (`apps/local-runtime/test/v65-queue-goals-ui.test.js`, 15 tests)

Static (4):
1. tray mounts above the composer, count format, hidden-with-no-work, expandable rows (aria-expanded/controls), direct Edit/Send now/Delete, running rows read-only, detail facts (attachments/goal/model/mode/revision/blockers), running-first ordering, experience-wide refresh + live poll interval.
2. inline Markdown edit (`expectedRevision`, promptText/title, commandId), toolbar commands, Save/Cancel, revision-conflict handling ("Nothing was overwritten"), claimed fallback follow-up/duplicate without goalId, delete confirm + commandId + Undo + expired Undo, busy-lane strategies + replace confirmation, blocked reasons from the API (never invented).
3. Goal routes wired, explicit `goalId` on prompt create, selection cleared after send + route change, no localStorage goal key, pickers for next/conversation/prompt, strip labels, full detail action set, criteria/proof renderers, new goal modal, revision expectedRevision + conflict, conversation header + prompt chips + prompt detail, semantic badges + accessible progressbar, w35 draft/scroll/output preservation, w47 gating intact.
4. V6.5 CSS selectors; 620px mobile block with 38px touch targets and wrapping (`overflow-wrap:anywhere`), hidden attribute wins.

VM of the real client source with mocked fetch (11):
5. live counts/order/preview/detail/reasons render; running row controls disabled; expand/collapse (row + tray); empty queue hides and clears the whole UI.
6. inline Markdown edit: heading insert, re-render preserves typed text, `PATCH` body (`expectedRevision:3`, full Markdown, title, commandId), version bump, success notice; Cancel via delegated click restores row view.
7. revision conflict: adopts `currentRevision`, keeps local text, warns "Nothing was overwritten"; retry sends the refreshed revision; claimed 409 shows fallback; follow-up POST has edited text/title/conversation and **no goalId**; duplicate POST has `queueOnly:true`.
8. delete sends expectedRevision + commandId, shows persistent Undo; Undo posts undoToken and restores; 410 expired Undo clears and reports honestly.
9. Send now: blocked modal shows precise codes/messages/goal title; lane-busy modal shows Run next / Parallel fork / Stop current & send now + lane ids; replace confirmation modal names the running prompt; `onBusy` next/parallel/replace actually sent with the right body; cancel-not-acknowledged is a refusal, not success.
10. conversation Goal strip + conversation header + prompt-row Goal chip; pause (heldPromptCount reported), resume (released count), detach conversation → strip removes, attach conversation/prompt → strip returns, activate draft, delete goal → list removes + history copy.
11. picker (next/conversation/prompt modes) + explicit choose/clear (not persisted); create Goal from modal fields (criteria lines, priority, maxRounds, projectId) then detail modal; edit Goal → revise `expectedRevision:2` + changes + criterion id preservation + revision number; progress+proof modal renders evidence/verification + `role=progressbar aria-valuenow="50"`; progress route called.
12. Goal detail modal: paused badge/Resume, dispatch blocker, criteria, round guard, detach, full action set.
13. explicit Goal attaches to next prompt (`goalId:'g1'`), selection cleared, strip gone; draft/textarea + scroll preserved across tray refresh; second prompt sends `goalId:null`; route change clears selection; locked state clears + hides queue and fetches nothing; `resetWorkspaceMemory` clears queue/goal state and DOM.
14. prompt row chip from the decorated prompt list; prompt detail modal lists Goal + detach + set/change; delegated `data-goal-open` loads the Goal detail modal.
15. Goal pause refusal: runtime blockers shown in notice + modal (`ongoing_limit_reached`), no work + no selection + no attachment → queue UI hidden/empty; dismissal returns to hidden.

## 4. Verification evidence (this worktree/branch, 2026-12-21)

| Command | Result |
|---|---|
| `node --check apps/local-runtime/src/v3-client.js` | pass |
| `node --check apps/local-runtime/test/v65-queue-goals-ui.test.js` | pass |
| `node --test apps/local-runtime/test/v65-queue-goals-ui.test.js` | **15 tests, 15 pass, 0 fail** |
| `node --test …/v65-queue-goals-ui.test.js …/v65-goals-queue-api.test.js …/v62-prompt-queue.test.js …/v64-account-ui.test.js …/v62-nav-ui.test.js` | **62 tests, 62 pass, 0 fail** |
| `node --test --test-concurrency=1 apps/local-runtime/test/*.test.js` | **406 tests, 406 pass, 0 fail** (exit 0; baseline before this slice was 391) |
| `npm test` (all workspaces) | **exit 0 · 26 workspace test processes summed: 1161 tests, 1159 pass, 2 skipped, 0 fail** |
| `make test` (single combined `node --test`) | **exit 0 · 1148 tests, 1146 pass, 2 skipped, 0 fail** |

The 2 skipped tests are the pre-existing vendor fixture skip. No test was skipped or weakened. No servers/ports were started; all VM tests use mocked `fetch` only.

## 5. Limits / not claimed

- **No live browser/Playwright/device smoke** — all behaviour evidence is static + VM of the real client source with mocked fetch. The injected layout (above the composer, inside `#v3-composer-wrap`), CSS wrapping and mobile breakpoint were not visually inspected in Chrome or on a phone. A live smoke after merge is recommended.
- **The queue tray is project-scoped** (`GET /api/v1/prompts?projectId=…` has no conversation filter): rows are the current project's active queue, shown *inside the current conversation* above its composer. Counts come from the API's project-level `queued`/`waiting`/`running` counters; the header prints `queued + waiting` as "queued" and adds `· N waiting` only when waiting > 0.
- **Only project Goals are listed** (`GET /api/v1/goals?projectId=…`). Workspace-scoped Goals without this project are not shown in the picker.
- **Goal actions not exposed by the HTTP API are not offered**: no Goal complete/transition/cancel/archive/restore, no add-evidence/verify buttons, no approval controls — the detail/progress views are read-only for the proof trail (criterion + evidence + verdict rendering). `restore` of a deleted Goal is API-only (no UI button).
- **No auto-refresh of Goals on a timer**: Goals reload on route/context change and after every Goal/queue action; the prompt queue itself polls (1.8 s while active, 7 s idle) in the three experiences. Goal state changed elsewhere appears after the next action or navigation.
- **Undo strip** is in-memory and disappears on navigation/reload; the server-side Undo window is enforced by the API (410 `queue/undo-expired` is handled). The UI does not count down or auto-hide at `expiresAt` between polls — the next `loadQueueTray` clears an expired strip.
- **Tray open/closed state** (`state.queueOpen`) and expanded rows are in-memory only (not persisted); `state.queueOpen` defaults to open.
- **Inline edit is a textarea with Markdown helpers** (no contenteditable, no WYSIWYG preview, no separate revision-history browser). Title + prompt text are editable; attachments are shown, not edited.
- **Fallback follow-up/duplicate** creates a new prompt in the same conversation (`queueOnly` for duplicate); there is no dependency link to the claimed prompt and no goalId. Follow-up uses the list row's mode/priority/permission/model values (or client defaults when absent).
- **Model display** uses `requested_model_id`, else `capacity_json.modelIdentifier/identifier/modelId`, else `AUTO` — the resolved model chosen by the scheduler at claim time is not shown (not available in the list row).
- **Single-user owner UI**: no per-actor filtering is done client-side; the runtime's owner-bound routes remain the authority. No new authorization logic beyond hiding/clearing while locked/signed-out.
- **No changes to `v3-shell.js`** — the queue container and `◎ Goal` button are injected at runtime by `ensureQueueUi()` / `ensureComposerGoalButton()` during `init()` (before `bindStatic()`); without JS the static shell simply has no tray/goal UI.
- **Root `npm test` previously observed flake** in `apps/remote-relay/test/qr-pairing.test.js` (documented by w51) did not recur in this run; no such file was touched.

## 6. Notes for the Lead / integrator

- This slice is additive client code on top of the merged backend (`6041055`): it consumes the documented Goals + inline-queue routes and adds no shared interface/migration.
- If a later UI slice adds Goal completion/evidence/verify controls, it can plug into `openGoalDetailModal` / `renderGoalDetailModal` / `openGoalProgressModal` — no contract change is needed from this slice.
- The tray/goal UI is rebuilt via `innerHTML` from `state` (no framework). `state.queueEdit` holds the in-progress edit (`id/title/text/revision/mode/priority/permissionMode/modelId/conversationId/busy/notice/fallback`); polling skips re-rendering the tray while it is set so typing/focus is preserved.
