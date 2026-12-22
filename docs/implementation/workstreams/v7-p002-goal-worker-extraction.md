# V7.1 P0-02 — Goal-aware prompt worker gate extraction (worker-299)

**Status:** **extraction complete for the goal-aware prompt worker admission/outcome gate** — `goalAwarePromptWorker` moved verbatim (216 lines) out of `app.js` into `goalPromptWorker.js` as `createGoalPromptWorker(env)` with explicit queue/Goal/policy/budget/lifecycle/runtime dependencies; `app.js` keeps only a thin scheduler seam and composition wiring. No behavior change; characterization + extraction suites unchanged and green; full local-runtime and workspace suites + secret scan run (see §4). **P0-09 remains partial** — this slice preserves stop/pause signal and error semantics but adds no new global stop barrier (see §6).
**Branch:** `swarm/v8-p002-goal-worker-extract`
**Base:** `64fea9e` (P0-02 second extraction: queue repository / presenter / operations)
**Task:** SW-299 / P0-02 · timeline refs `v81-p002-extract` / `v71-p0-02` under tree `tree-5b69afa374319480`
**Governing sources:** V7.1 Phase-0 P0-02 (incremental modularization without rewrite; parity + rollback) and P0-09 (precise pause/drain/cancel/emergency-stop separation); `docs/implementation/workstreams/v7-p002-queue-goals-extraction.md` §7.4 (worker gate left in app.js); `docs/implementation/workstreams/v7-p002-queue-repository.md` §6.4 (`app.js` 16,455 lines, worker out of scope); `v7-p002-queue-goals-characterization.md`; existing static seams in `test/v64-restart-recovery.test.js` (`sendNowNext`, `goalHold`) and `test/v64-switch-live-e2e.test.js` (`const goalAwarePromptWorker = async (run, ctx, innerWorker) => {`, `worker: (run, ctx) => goalAwarePromptWorker(run, ctx, promptWorker),`).
**Scope:** `apps/local-runtime/src/app.js` (minimal wiring), new `apps/local-runtime/src/goalPromptWorker.js`, new `apps/local-runtime/test/v7-p002-goal-worker-extraction.test.js`, this document. No route, client, schema/migration, package or other module change. Existing tests were not edited.

## 1. What moved

| File | Lines (`wc -l`) | Before | Role |
|---|---:|---:|---|
| `apps/local-runtime/src/app.js` (modified) | **16,277** | 16,455 | Composition root only for this gate: imports `createGoalPromptWorker`, keeps the thin scheduler seam required by the existing static test, and builds the module worker once after the queue use cases exist. |
| `apps/local-runtime/src/goalPromptWorker.js` (new) | **273** | — | The complete goal-aware prompt worker admission/outcome gate: fresh-row restore, queue-blocker hold, lifecycle admission, watchdog admission, policy/boundary claim + pre-dispatch gates, spending/budget reservation and settlement, Goal dispatch-round claim, `innerWorker` invocation, outcome/failure bookkeeping, audit steps and exact error/result strings. No SQL, HTTP, clock, imports or app.js reference. |
| `apps/local-runtime/test/v7-p002-goal-worker-extraction.test.js` (new) | **720** | — | 2 static boundary/no-duplicate tests + 10 behavior tests (12 tests) pinning admission order, holds/releases, Goal round kinds, exact errors/audit text, stop/pause signal flags and bookkeeping-failure tolerance (see §3). |
| `docs/implementation/workstreams/v7-p002-goal-worker-extraction.md` (this file) | — | — | Record. |

**`app.js` delta: −178 net lines** (`16,455 → 16,277`; `git diff --numstat`: **36 insertions / 214 deletions**). Still under the P0-1 `< 16,500` exit threshold (223-line margin, was 45). The moved gate body is **216 lines** before replacement by the seam + wiring.

### 1.1 Module contract

`createGoalPromptWorker(env) → async (run, ctx, innerWorker) => outcome` (named function expression `goalAwarePromptWorker`). All dependencies are explicit arguments from `app.js`:

| env key | Value in `app.js` | Why |
|---|---|---|
| `readPromptRun(id)` | `promptQueueRepository.promptById` | Same `SELECT * FROM prompt_runs WHERE id = ?` the inline worker ran (repository SQL unchanged, no new SQL). `?? run` fallback stays in the module. |
| `queue.{restoreGroomedPrompt, promptDispatchBlockers, holdMetadataForBlockers, goalAttachmentRowsForPrompt, runActorId}` | Destructured `promptQueue` use-case helpers | Existing queue semantics/hold markers; not reimplemented in the worker. |
| `goals`, `GoalError` | GoalService / its error class | The **only** Goal dispatch-round authority (`goals.claimDispatch`); the module never re-implements round counting. |
| `pushStep` | existing step/audit writer | Same labels/text (including 1000-char slices). |
| `live.{runtime, spending, unifiedSpendingOn, boundary, boundaryFacadeOn, policy, lifecycle}` | `() => v7Runtime`, `() => v7Spending`, `() => v7UnifiedSpendingOn`, `() => v7Boundary`, `() => v7BoundaryFacadeOn`, `() => v7Policy`, `() => v7Lifecycle` | These app closures are `let`/`const` bindings assigned after the scheduler is built and before `scheduler.start()`. Getters preserve the old closure-read semantics; the module resolves them once per worker invocation. |
| `budget.{legacyBudgetGuard, holdPromptForSpending, holdPromptForBudget, clearPromptSpendingHold, spendingMutated}` | Arrow wrappers over `v7LegacyBudgetGuard`, `v7HoldPromptForSpending`, `v7HoldPromptForBudget`, `v7ClearPromptSpendingHold`, `v7SpendingMutated` | These helpers are defined **later** in `createApp`; lazy wrappers avoid TDZ capture. |
| `innerWorker` (per call) | `promptWorker` passed by the scheduler seam | Worker is a call-time dependency, unchanged (`promptWorker` = `schedulerOptions.worker` when injected, else `runPromptRun`). |

### 1.2 `app.js` composition (minimal)

```js
import { createGoalPromptWorker } from './goalPromptWorker.js';
// ...
let goalPromptWorker = null;
const goalAwarePromptWorker = async (run, ctx, innerWorker) => {
  return goalPromptWorker(run, ctx, innerWorker);
};
const scheduler = new DurablePromptScheduler({
  db, worker: (run, ctx) => goalAwarePromptWorker(run, ctx, promptWorker),
  // ...unchanged options
});
// ...promptQueueRepository + promptQueue (unchanged)...
goalPromptWorker = createGoalPromptWorker({
  readPromptRun: promptQueueRepository.promptById,
  queue: { restoreGroomedPrompt, promptDispatchBlockers, holdMetadataForBlockers,
           goalAttachmentRowsForPrompt, runActorId },
  goals, GoalError, pushStep,
  live: { runtime: () => v7Runtime, spending: () => v7Spending, unifiedSpendingOn: () => v7UnifiedSpendingOn,
          boundary: () => v7Boundary, boundaryFacadeOn: () => v7BoundaryFacadeOn,
          policy: () => v7Policy, lifecycle: () => v7Lifecycle },
  budget: { legacyBudgetGuard: () => v7LegacyBudgetGuard(),
            holdPromptForSpending: (run, decision) => v7HoldPromptForSpending(run, decision),
            holdPromptForBudget: (run, decision) => v7HoldPromptForBudget(run, decision),
            clearPromptSpendingHold: (run) => v7ClearPromptSpendingHold(run),
            spendingMutated: () => v7SpendingMutated() },
});
```

* The scheduler line and the `const goalAwarePromptWorker = async (run, ctx, innerWorker) => {` seam remain **literally present** in `app.js`, so `v64-switch-live-e2e.test.js` (static, unchanged) and the opt-in injected-worker seam keep working. The seam is a real delegating wrapper (not a dead pointer).
* `goalPromptWorker` is assigned after `promptQueue` is composed but before `createApp` returns / `scheduler.start()` (at `app.js` end), exactly like the pre-existing `v7Lifecycle`/`v7Runtime` late bindings. No worker can run before that (the scheduler starts only at the end of `createApp`).
* `goalActorFor` and all HTTP routes/auth stay in `app.js`; `promptQueuePresenter` / operations / routes untouched.
* One repository read is reused instead of repeating SQL in `app.js`: `promptQueueRepository.promptById` is the pre-existing `SELECT * FROM prompt_runs WHERE id = ?` (verbatim behavior).

## 2. Behavior parity — exact order kept

The moved body diff against base shows only injected-name substitutions (`db.prepare(...).get(id)` → `readPromptRun(id)`, `v7HoldPromptForSpending` → `holdPromptForSpending`, etc.); comments/messages/strings are unchanged. Order is:

1. `readPromptRun(run.id) ?? run`; `restoreGroomedPrompt(fresh, { restoreSchedule: false, clearNext: true }).row`.
2. Advisory `v7Runtime?.observePromptRun?.(run.id)` (errors swallowed).
3. `promptDispatchBlockers(restored, { inFlight: true })`: on blockers → `holdMetadataForBlockers(restored, blockers)`, `pushStep(run.id, 'Goal gate', 'dispatch held: …')`, return `{ status: 'waiting', error: 'dispatch blocked: …' }`.
4. `v7Lifecycle.admitPromptClaim(restored, ctx)` (throws → `lifecycle/admission-error`); deny → blocked with original code/reason + `Lifecycle admission` step.
5. `v7Runtime?.watchdogAdmissionDecision?.(restored.id)`: blocked → `{ status: 'blocked', code: 'v7/watchdog-escalation', … }` + `Watchdog admission` step (throws swallowed).
6. **Claim gate:** boundary facade `v7Boundary.claimPrompt(restored)` (if `v7BoundaryFacadeOn && v7Boundary`) else enforced `v7Policy.evaluatePromptDispatch(restored, { phase: 'claim' })`. `disposition === 'waiting'` → `holdPromptForSpending(restored, claim.spending ?? claim)` + `spending hold: …` waiting (no audit step); deny → blocked `execution policy blocked dispatch (code): message` + `blocked at claim: …` step; allowed spending → `clearPromptSpendingHold(restored)`.
7. **Budget reservation:** boundary path does **not** reserve again. Otherwise unified spending (`legacyBudgetGuard()` first; then `v7Spending.reservePromptDispatch(restored)`; deny → `holdPromptForSpending` + `spending hold: …`; allowed → `clearPromptSpendingHold`) or legacy `v7Runtime?.reservePromptBudget?.(restored)` (deny → `holdPromptForBudget` + `budget hold: …`; throw → `budget_gate_error`).
8. **Goal dispatch rounds:** for each `goalAttachmentRowsForPrompt(restored)` → `kind = Number(restored.attempts ?? 0) > 1 ? 'retry' : (restored.scheduled_for ? 'scheduled' : 'dispatch')`; `goals.claimDispatch({ goalId, actorId: runActorId(restored), kind, promptRunId: restored.id })`; `pushStep(run.id, 'Goal dispatch claimed', 'goal … · round …/…')`. `GoalError` (or `name === 'GoalError'`) → `v7Runtime?.releasePromptBudget?.(id, { reason: 'goal dispatch gate blocked after the budget reservation' })`; if unified → `v7Spending.releasePromptDispatch(id, { reason: 'goal dispatch gate blocked after the spending reservation' })` + `spendingMutated()`; `holdMetadataForBlockers(restored, reasons.map(r => ({ ...r, goalId })))`; `pushStep(run.id, 'Goal gate', 'dispatch blocked: …')`; return `{ status: 'waiting', error: 'goal dispatch blocked: …' }`. Non-Goal errors propagate untouched.
9. **Pre-dispatch gate:** boundary `v7Boundary.authorizePromptDispatch(restored)` (no second reservation) or enforced `v7Policy.evaluatePromptDispatch(restored, { phase: 'dispatch' })`. Deny → boundary: `releasePromptClaim(id, { reason: 'facade denied dispatch' })` + `spendingMutated()`; legacy: `releasePromptBudget(id, { reason: 'execution policy blocked before dispatch' })` + if unified `releasePromptDispatch(id, { reason: 'execution policy blocked before dispatch' })` + `spendingMutated()`; push `blocked before dispatch: …`; return blocked.
10. `innerWorker({ ...restored }, ctx)` with the **same `ctx` object** (aborted/shutdown signal intact; restored row is a shallow copy).
11. **Thrown worker:** `finalizePromptBudget(id, { status:'failed', error: error?.message ?? String(error), code: error?.code }, { aborted: Boolean(ctx?.signal?.aborted), shutdown: ctx?.signal?.reason === 'shutdown' })`; if unified → `finalizePromptDispatch(id, same failure, same flags)` + `spendingMutated()`; `v7Lifecycle?.recordPromptOutcome?.(restored, ctx, failed)`; rethrow original error (bookkeeping errors swallowed).
12. **Normal outcome:** `finalizePromptBudget(id, outcome, { aborted, shutdown })`; if unified → `finalizePromptDispatch(id, outcome, same flags)` + `spendingMutated()`; `observePromptOutcome(id, outcome)`; `v7Lifecycle.recordPromptOutcome(restored, ctx, outcome)` (errors → `Lifecycle outcome` step `bookkeeping error: …`); return `outcome`.

Exact result objects, error codes/messages, hold markers, release reason strings, pushStep labels and 1000-char slices are copied unchanged. No schema/migration/table/flag/client touched.

## 3. Tests added (`test/v7-p002-goal-worker-extraction.test.js`, 12 tests)

Static (2):
1. Module boundary: exports `createGoalPromptWorker` + named worker, no imports at all (no app.js/local module cycle), no dynamic import/require, no SQL, no HTTP/Hono/fetch/route registration, < 1,200 lines; only this module owns the gate body markers; queue/Goal helpers are injected ports, never reimplemented.
2. App composition/no duplicate: imports the module and calls `createGoalPromptWorker` exactly once with the explicit queue/Goal/live/budget deps; the thin seam marker + scheduler wiring line stay literally present; all moved gate markers and locals (`v7PolicyClaim`, `v7BudgetGate`, `v7LifecycleAdmission`, `v7WatchdogGate`, `Goal dispatch claimed`, `goal dispatch blocked:`, …) are absent from app.js; `app.js < 16,500` and ≤ slice base − 150; worker module smaller than app.js.
3. Behavior tests (10 tests, all with hand-written doubles, no DB): queue-blocker hold + no side effect; fresh-row `?? run` fallback; lifecycle admission deny/throw + watchdog block/throw swallow; **full allowed facade order** (queue → lifecycle → watchdog → claim → clear hold → Goal rounds → authorize → innerWorker → finalize budget/spending → observe → lifecycle), restored-row shallow copy + exact ctx; Goal round kind `dispatch`/`scheduled`/`retry` from attempts/scheduled_for, GoalError release reasons + `goalId` enrichment + non-Goal rethrow; facade spending-waiting hold / deny / claim throw / pre-dispatch deny release-once; legacy enforced policy claim+dispatch phases, unified reserve-once and pre-dispatch deny releasing runtime + spending; unified spending deny, legacy budget deny/throw, legacy-ledger guard fail-closed; thrown worker failed settlement with `aborted`/`shutdown` flags + lifecycle failure + rethrow (bookkeeping errors never mask); observer/finalize/lifecycle bookkeeping faults never change a completed outcome (lifecycle error becomes `Lifecycle outcome` step).

## 4. Verification (run 2026-12-23, branch worktree)

From `apps/local-runtime`:
```bash
node --test test/v7-p002-queue-goals-characterization.test.js
# 5 tests / 5 pass / 0 fail — UNCHANGED file (423 assertions)
node --test test/v7-p002-queue-goals-extraction.test.js
# 6 tests / 6 pass / 0 fail — UNCHANGED file
node --test test/v7-p002-goal-worker-extraction.test.js
# 12 tests / 12 pass / 0 fail (new)
node --test test/v64-switch-live-e2e.test.js test/v64-restart-recovery.test.js
# static seams green (live E2E skipped opt-in)
node --test test/v62-prompt-queue.test.js test/v65-goals-lifecycle.test.js \
  test/v65-goals-queue-api.test.js test/v65-goals-lifecycle-e2e.test.js \
  test/v65-queue-recovery.test.js test/v65-queue-goals-ui.test.js \
  test/v65-concurrency-stress.test.js test/v65-concurrency-fixes.test.js \
  test/v64-restart-recovery.test.js test/v7-p001-lifecycle.test.js \
  test/v7-runtime-enforcement.test.js test/v7-runtime-wiring.test.js
# 82 tests / 80 pass / 2 skipped (opt-in browser E2E) / 0 fail
```
From worktree root:
```bash
npm test --workspace @shall/local-runtime
# see §4.1
npm test
# see §4.1
npm run secret-scan
# see §4.1
```

### 4.1 Full suite and secret scan

* **local-runtime full:** `1,365 tests — 1,320 pass, 45 skipped, 0 fail, exit 0` (`npm test --workspace @shall/local-runtime`). Baseline was 1,353 tests; +12 is this slice's new test file.
* **Full workspace `npm test`:** **26 workspaces, 2,802 tests — 2,755 pass, 47 skipped, 0 fail, exit 0.** (Baseline 2,790 / 2,743 pass / 47 skipped.)
* **Secret scan (`npm run secret-scan`):** passed — **1,430 tracked text files, 0 findings** (current tree only).
* One generated evidence side effect (`reports/evidence/v64-app-bundle-updater-2026-12-22.json`, same pre-existing test side effect) was restored from HEAD after the run and is **not** part of this commit.
* Final code edits after the doc polish were comment/whitespace only; new worker test re-run after that: 12/12 pass. Full workspace suite was re-run on the final tree before commit (see handoff).

## 5. Evidence table

| Fact | Value |
|---|---|
| Branch / base | `swarm/v8-p002-goal-worker-extract` @ `64fea9e` |
| Task | SW-299 / P0-02 (P0-09 semantics preserved) |
| app.js before → after | 16,455 → **16,277** lines; **−178 net** (36+/214−) |
| Extracted gate body | `goalAwarePromptWorker` (216 lines) → `goalPromptWorker.js` (273 lines incl. contract header) |
| New module | `goalPromptWorker.js` — 0 imports, 0 SQL, 0 HTTP, 0 route registrations |
| Route manifest | unchanged: 21 prompt + 22 Goal, 0 in app.js |
| Characterization | 5 tests / 5 pass / 0 fail, **file unchanged**, 423 assertions |
| Queue/Goal extraction test | 6 tests / 6 pass / 0 fail, **file unchanged** |
| New worker extraction/behavior test | **12 tests / 12 pass / 0 fail** |
| Related queue/Goal/lifecycle/runtime suites | 82 tests / 80 pass / 2 skipped / 0 fail |
| local-runtime full | 1,365 tests / 1,320 pass / 45 skipped / 0 fail, exit 0 |
| Full workspace suite | 26 workspaces / 2,802 tests / 2,755 pass / 47 skipped / 0 fail, exit 0 |
| Secret scan | passed — 1,430 tracked text files, 0 findings (current tree only) |
| Schema | unchanged: 67 migrations, head `0067_v66_schedules` |
| Existing static seams | `v64-switch-live-e2e` `const goalAwarePromptWorker…` + scheduler worker line literally in app.js; `v64-restart-recovery` `sendNowNext`/`goalHold` pointers unchanged |

## 6. Honest limits / remaining P0-02 work

1. **This is an extraction, not a behavior fix.** P0-09 remains partial: the worker still only honors existing stop/pause semantics (queue `dispatch_frozen` blockers from emergency stop; `ctx.signal.aborted` / `signal.reason === 'shutdown'` flags passed to budget finalizers; lifecycle stop barrier advice). No new durable stop barrier, claim revocation, cancellation acknowledgment or resume preview was added, and none was claimed.
2. **app.js still has 16,277 lines.** It remains the composition root and still contains scheduler, auth gate, `runPromptRun`, other domains/route families and large closures. It is under the 16,500 P0-1 threshold with 223 lines margin; this slice removed 178 net lines.
3. **A thin seam stays in app.js by design.** `goalAwarePromptWorker` is still declared there (delegating to the module) because the pre-existing `v64-switch-live-e2e.test.js` static marker requires that literal declaration and the scheduler worker line; no existing test was edited. The seam has no gate logic.
4. **Live values are resolved per invocation.** `v7Runtime`/`v7Spending`/`v7UnifiedSpendingOn`/`v7Boundary`/`v7BoundaryFacadeOn`/`v7Policy`/`v7Lifecycle` are `let`/`const` bindings assigned once after scheduler construction and before `scheduler.start()`; the injected `live.*` getters read them at worker call time (matching the old closure reads). `budget.*` helpers are defined later in `createApp` and are wrapped in lazy arrow functions (no TDZ capture at factory time). No code path can invoke the worker before assignment because the scheduler starts at the end of `createApp`.
5. **Fresh-row SQL now goes through the existing repository method** (`promptQueueRepository.promptById`, exact same statement/parameters); the repository file is unchanged and no new SQL was added. Domain services still own their own SQL/transactions as recorded in the previous slices; this slice does not move GoalService/SpendingAuthority/Policy code.
6. **No new HTTP routes, client changes, schema/migrations, packages, flags or Studio work.** No owner decision or discrepancy fix (auth-mode Goal restore 403) was touched.
7. **Full-suite numbers / secret-scan result:** see §4.1 and the worker handoff; any pre-existing evidence side-effect files (e.g. `reports/evidence/v64-app-bundle-updater-2026-12-22.json`) are restored from HEAD and not part of this commit if the suite rewrites them.

## 7. Verification notes for integrator

```bash
cd apps/local-runtime/src
grep -nE '\bdb\.(prepare|exec)\s*\(|\.prepare\s*\(' goalPromptWorker.js                         # expect none
grep -nE "from\s+['\"]|new Hono|c\.json|c\.req|c\.get\(|\.req\.|\bfetch\s*\(|app\.(get|post|patch|delete)\(" goalPromptWorker.js  # expect none
grep -n "const goalAwarePromptWorker = async (run, ctx, innerWorker) => {" app.js             # seam marker (1)
grep -n "worker: (run, ctx) => goalAwarePromptWorker(run, ctx, promptWorker)," app.js           # scheduler seam (1)
grep -c "goalPromptWorker = createGoalPromptWorker({" app.js                                # wiring (1)
```
* Base line count: `git show 64fea9e:apps/local-runtime/src/app.js | wc -l` → 16455; current `wc -l` → 16277.
* Rollback: `git revert <sha>` of this single commit (no schema/data/flag involved; old inline body exists only at base).
* Re-run: the three files in §4 (characterization, queue/Goal extraction, new worker extraction) + related suites + full `npm test` + secret scan. Restore any generated evidence file touched by the full suite before committing.
