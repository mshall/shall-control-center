# V10 UX composer sync (UX-COMPOSER-SYNC, w668)

**Status:** BUILT + FIXTURE_TESTED locally on `swarm/ux-composer-sync` at base `11f90ecbcee6b10e9b398b0608d044b86f965766`, first commit `fbd10c83`, followed by the audit-w671 F1-F3 fixes. No push, PR, merge, remote, fetch, network, credentials, Keychain, live device, spend or deploy. Screenshots were **not** captured (blocker in "Screenshots" below).

**Owned slice:** `apps/local-runtime/src/v3-client.js`; `apps/local-runtime/test/v10-ux-composer-sync.test.js`; shared VM helper `apps/local-runtime/test/_v3-client-harness.js`; focused update to `apps/local-runtime/test/v65-queue-goals-ui.test.js`; this document. `v3-style.css`, `v3-shell.js`, `workspaceTree*.js`, `rich*.js`, help files, `package.json`, workflows, ledger/CP/R01 were not edited.

## Changes

### 1. One sticky-composer home for conversation Goal controls

- **Before:** an attached conversation Goal rendered its full strip twice in Chat: once in the chat thread header (`conversationGoalHeaderHtml()` inside `renderChat`) and again immediately above the composer (`composerGoalStripHtml()` → `conversationGoals()`). Every checkbox/button selector, status badge and handler was duplicated.
- **After:** the chat thread renders only the empty-state "Set a goal for this conversation…" call to action (`conversationGoalEmptyCtaHtml()`). Once any Goal is attached, the thread renders no Goal controls and the sticky composer is the single home for the conversation Goal strip and "Add another goal…" (also in Code/Game Studio whenever the same conversation is in scope).
- Chat's "no queue, no Goal → hidden composer tray" behavior is preserved by the empty-CTA split.
- `conversationGoalHeaderHtml()` and `conversationGoals()` APIs are unchanged in name/shape; `conversationGoalSetButtonHtml()` and `conversationGoalEmptyCtaHtml()` are additive helpers.

### 2. Collapsed Goal progress with real percentages only

- Added `goalProgressDetailsHtml(goal)`: a native `<details class="goal-strip-progress">` (collapsed by default) whose `<summary>` is the single visible goal-percentage text from `goalPercentText(progress)`.
- Opening the disclosure shows the existing accessible progress bar (`role="progressbar"`), the verified/total criteria count, and the named owner. `goalProgressHtml()` gained an additive `showText` option so the expanded bar does not repeat the summary percentage.
- **Honesty:** `aria-valuenow` is emitted only for a non-assessing, finite numeric `percent`. While `assessing` the bar has no numeric value and keeps `aria-valuetext="Assessing scope"`; unloaded progress keeps "Progress not loaded". A measured `0` remains a real `aria-valuenow="0"`.
- Used in: selected-next-prompt / conversation strips, Goal list cards (active + deleted), picker rows, prompt Goal chips, queue-detail Goal rows and prompt-detail Goal rows.

### 3. Archived/terminal Goal selection is a safe scope

- `GOAL_SELECTION_BLOCKED = Set(['archived','deleted','cancelled','completed'])` and `goalSelectableForPrompt(goal)`.
- The Goal picker still lists archived/terminal Goals (with status + reason) but disables their attach/use button (`disabled aria-disabled="true"`, "Unavailable") and explains: "Archived — restore and resume this goal before attaching it to new work." (plus deleted/cancelled/completed copy).
- `chooseGoalForNextPrompt()` rejects a non-selectable Goal with a toast and leaves `state.goalSelectionId` unchanged; `attachGoalToConversation()` / `attachGoalToPrompt()` refuse client-side with the same honest notice; `loadGoals()` clears a stale `goalSelectionId` if the Goal became archived/terminal; `selectedGoal()` defends against it too.
- This prevents selecting an archived/finished Goal that would hold every new prompt; the backend policies are untouched.

### 4. Named action owner + Steer eligibility

- `queueOwnerLabel(row)` resolves the runtime's `requested_role` slug against loaded `state.roles` (role name shown), falls back to the signed-in principal's name, then a plain "Owner" label. Rendered as a compact `Owner · <name>` chip in the queue row head and an `Owner` fact in the row detail. Goal owner is shown in the expanded Goal progress facts and Goal card metadata; `goalOwnerLabel` prefers the signed-in display name only when its ids match, otherwise the runtime owner id (never an invented person).
- `queueRowHtml` now computes `canSteer = queueRowSteerable(row)` (same predicate as the Steer modal) instead of `['queued','waiting'].includes(status)`. A row already cancelling (`cancel_requested > 0`), tombstoned, or running no longer displays a dead Steer button.
- Steer remains the distinct inline control next to Edit / Send now / Delete for eligible queued/waiting rows. **Policy preserved:** R05 Steer records durable guidance for the prompt's next admitted claim; it is not a mid-run injection and running prompts remain unsteerable. The modal copy, `data-queue-steer` hook, confirm flow, revision conflict handling and focus restore are unchanged.

## Preserved contracts

- No runtime routes, request/response shapes, queue/server policy or authorization changed.
- `goalProgressHtml(progress, { label, compact })` keeps its previous default output (visible text, `aria-valuenow` when measured), so existing callers still work.
- `selectedGoal()`, `conversationGoals()`, `conversationGoalHeaderHtml()`, `queueTrayHtml()`, `queueRowHtml()` names remain; only additive branches/options were added.
- No new CSS, help hook ids, `data-*` action hooks, credentials, storage keys or live side effects. No raw hex colours introduced.

## Audit w671 follow-up (F1-F3)

- **F1:** `goalMeasuredPercent(progress)` is now the single strict reader for measured values. It rejects `null`/`undefined`/blank strings/booleans/non-number objects/arrays and non-finite numbers, so `Number(percent)` can no longer turn them into a fake finite 0. Only an actual number or a non-empty numeric string is a real percent. `{ assessing: false, percent: null }` now renders "Progress unavailable" with no `aria-valuenow`; `{ assessing: true }` keeps "Assessing scope" and its existing behaviour; a real numeric `0` remains `aria-valuenow="0"`.
- **F2:** `goalPercentText()` now uses the strict reader and returns "Progress unavailable" for non-finite/NaN/Infinity/missing measured values instead of `NaN%`/`Infinity%`.
- **F3:** `goalOwnerLabel()` only uses the signed-in display name when a non-blank `ownerUserId` matches the signed-in principal id/userId/accountId. Missing or blank `ownerUserId` falls back to plain "Owner"; another owner id is shown as the runtime id, never replaced by the signed-in name.
- Regression coverage was added to the owned `v10-ux-composer-sync.test.js` (now 7 tests). The w671 audit file/pins are outside this worktree and were not edited; R01/pins may need the Lead's batch refresh.

## Tests (keychain-free, deterministic, synthetic fixtures)

All run from `apps/local-runtime` in this worktree with Node's test runner; no server/browser/Keychain/network.

| Command | Result |
| --- | --- |
| `node --test test/v10-ux-composer-sync.test.js` | **7 tests, 7 pass** (static contract + VM flows: single Goal copy across Chat/Code/Game, empty Chat CTA + hidden tray, collapsed honest progress, audit w671 malformed-percentage/owner regressions, archived Goal guard, owner naming + Steer eligibility) |
| `node --test test/v65-queue-goals-ui.test.js test/v65-goals-lifecycle.test.js` | **24 tests, 24 pass** (existing queue/Goal UI + lifecycle VM/HTTP coverage, with one updated assertion for the single-homed conversation Goal strip) |
| `node --test test/v10-h05-a11y-residual.test.js` | **2 tests, 2 pass** |
| `node --test test/v10-help-hooks-expansion.test.js test/v10-help-hooks-remaining.test.js` | **13 tests: 11 pass, 2 opt-in live tests skipped** |
| `node --check src/v3-client.js` (and both test JS files) | pass |
| `node scripts/secret-scan.mjs` | **passed: 2366 tracked text files, 0 findings** |
| `git diff --check` | clean |

The new test file includes a shared VM helper (`_v3-client-harness.js`, extracted from the existing v65 harness) that loads the real `v3-client.js` with imports stripped, a DOM shim and mocked `fetch`; no production code is replaced by the tests.

## Screenshots

**Not captured; none claimed.** Exact blocker at implementation time: the local-first L4 pipeline was still running (PIDs 59786/59787, `node scripts/local/pipeline.mjs L4 --execute --sha 11f90ecb…`), the binding steer forbids heavy/parallel browser suites while L4 runs, and there is no existing lightweight preview harness that renders this authenticated V3 UI without starting another runtime/server. Desktop/mobile light/dark screenshots therefore remain unverified for this slice; the deterministic DOM/markup tests are the evidence here.

## Limits / not in this slice

- No visual verification (screenshots/Chromium) — see above.
- Goal has no backlog state or route in the current runtime; the composer's prompt "add to backlog" mode is untouched and no Goal "backlog" policy was invented.
- The existing blue/green/red/grey/orange status tokens (`data-status`, icon + text, `st-*` classes) were not modified; the queue Status badge keeps its existing `statusIconHtml(...)` output.
- No cross-file workspace-tree/shell/rich/CSS changes (owned by other workers in the UX wave); this slice only changes the v3-client queue/goal/composer glue and its focused tests.
