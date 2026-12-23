# V7.1 P0-04 direct execute unified spending fix (SW-377 / P0-04)

**Status:** FIXTURE_TESTED — W370-F1 High, W370-F2 Low and W374-D1 High fixed; 13/13 new SW-377/W374 tests and 17/17 W370 independent tests pass.
**Branch:** `swarm/v7-p004-direct-execute-spending` · **Base:** `95a745aeccb9eb76e0e9057dd32e50e61e18e196`
**Worktree:** `.worktrees/worker-377-direct-spending`
**Task:** SW-377 / P0-04 · **Tree:** `tree-5b69afa374319480`
**As of:** 2026-12-23 (Asia/Dubai), Node v24.15.0, macOS arm64
**Commit:** the commit that adds this file; SHA reported in the worker completion message.

## 1. Findings fixed

| Finding | Severity | Fix |
|---|---|---|
| **W370-F1** direct `POST /api/v1/execute/:workItemId` bypassed the unified `SpendingAuthority` | High | Direct execution now reserves through the one `SpendingAuthority` before the provider runner (facade OFF and facade ON), settles measured/estimated on success, releases on failure, denies at the cap with zero runner calls and zero execution/context/checkpoint rows, and refuses settled/in-flight replays. |
| **W370-F2** unified spending denials emitted no `v7.admission_blocked` audit row | Low | `spendingRuntime` now writes content-free `v7.admission_blocked` rows (kind `spending`, code, runId/executionId, projectId, workItemId, reservationId, amountMinor, metric) for unified denials, plus `v7.spending.reserved` / `v7.spending.settled` / `v7.spending.released` rows for the reservation lifecycle. Only ids/codes/amounts are stored — never prompt or work-item text. |
| **W374-D1** active stop/pause barrier did not block direct `POST /api/v1/execute/:workItemId` | High | Direct execute now consults the same stop-control ledger before any facade/spending/dispatch effect (work-item project/workspace/owner-account/context-agent scope), registers a ledger task `execution:<executionId>`, passes its cooperative `AbortSignal` to the runner, reports the real outcome and honours resume. Pause/drain block admission; cancel/emergency abort in flight; no OS process is killed. |

The W370-F1 defect probe and W370-F2 defect probe statements were updated in
`apps/local-runtime/test/v7-p004-unified-spending-independent.test.js` to the
fixed expectations; all other W370 tests/assertions are unchanged (17/17 pass).

## 2. Files changed

| File | Change |
|---|---|
| `apps/local-runtime/src/spendingRuntime.js` | **Additive direct-execution gate**: `reserveDirectExecute`, `finalizeDirectExecute`, `releaseDirectExecute`, persisted `executionReservations` mapping in the sha256 state envelope, direct entries exposed in `status()` / `listReservations()`, quarantine sync for execution holds, and content-free unified audit rows for prompt + direct denial/reserve/settle/release. |
| `apps/local-runtime/src/executionBoundaryFacade.js` | `authorizeDirectExecute` now reserves through the same `spending.reserveDirectExecute` after the policy allow and before any execution effect; a denial returns the combined boundary decision (`allowed:false`, code, reason, `spending`). |
| `packages/shall-execute/src/index.js` | `ExecutionService` accepts an optional spending holder. Gate 4b reserves after context validation and before Gate 5 (repository directory), Gate 6 (environment) and `persistExecutionContext`; settles after the runner outcome; releases on blocked directory/environment/persist failures; in-flight same-context replay guard; optional `spending` field in the result. Receipts/settlements only change when the holder is wired (flag ON). |
| `apps/local-runtime/src/stopControlRuntime.js` | Additive direct-execute stop-control gate: `beginDirectExecution` (scope admission via `admitClaim` + task registration + AbortController), `finishDirectExecution` (real completed/cancelled/failed outcome), `directExecutionScope`, and AbortSignal support in the cooperative signal transport. Existing prompt transport unchanged. |
| `apps/local-runtime/src/app.js` | Minimal wiring only: `v7ExecutionSpending = { current: null }` passed into the existing `new ExecutionService(..., { spending })`, assigned after `createSpendingRuntime` + `v7LegacyBudgetGuard` exist; direct route marks `directExecute: true`, asks stop-control admission/registration before the facade/spending gate, passes the cooperative signal, reports the outcome, and maps a cancelled execution to 409. Comment compaction in the same touched region keeps app.js at **16,274 lines** (< 16,277 P0-02 line budget; was 16,276). No model/Help routes touched. |
| `apps/local-runtime/test/v7-direct-execute-spending.test.js` | **NEW** — 13 tests covering the direct-execute unified spending contract (10) and the W374-D1 stop-control contract (3). |
| `apps/local-runtime/test/v7-p004-unified-spending-independent.test.js` | Minimal defect-probe update only (W370-F1/F2 expected behavior). |
| `docs/implementation/workstreams/v7-direct-execute-spending.md` | **NEW** — this handoff. |

## 3. Direct-execution contract

- **Identity:** `operationId = execution:<ctx.executionId>`, `attempt: 1`,
  `idempotencyKey = "execution:<ctx.executionId>#attempt:1"`, `channel: "manual"`,
  `category` from the trusted estimator (default `prompt`). One immutable
  execution context is created per POST, so a new POST is a new intentional
  execution; replaying the same `executionId` (same context) is the idempotent
  identity.
- **Scope:** the same account -> workspace -> project hierarchy as prompts,
  derived from the work item's project; an estimator-supplied `scope` is NOT
  allowed to move a direct execution to another project (ignored).
- **Estimate:** calls the existing server-side `v7PromptCostEstimator` seam
  with the work item row; no estimator (or malformed/async estimate) fails
  closed: `budget_exceeded` when a cap is hit, `unpriced_charge_blocked`
  otherwise. `usesPaidApi`, `subscriptionId`, `fallback`, billing permission,
  unattended profile and currency flow through the same authority request as
  prompts. The default TTL is the same 7-day prompt TTL (or the estimator's
  `ttlMs`).
- **Reserve timing:** facade ON -> inside `authorizeDirectExecute` after policy
  is allowed; facade OFF (unified-only) -> inside `ExecutionService` Gate 4b
  after context validation but before repository resolution, environment build,
  `persistExecutionContext`, checkpoint creation or provider dispatch. In both
  configurations the reservation is one authority call: the executor's second
  `reserveDirectExecute` for the same identity reuses the outstanding hold
  (`reused:true`), it does not reserve twice.
- **Settlement:** success (`result.status === 'completed'`) reconciles through
  the existing `v7PromptCostActual` seam (`direct:true` extra context) —
  `measured` (or `estimated`/`included`/`unpriced`) amount; without an actual
  seam the reserved estimate is applied as `estimated` (conservative, never
  zero); `{kind:'unknown'}` actual marks interrupted unknown (amount null).
  Failure / blocked / cancelled releases the whole hold and invents no usage.
  Budget usage, receipts, reservations, status counters and audit rows all read
  from the authority's actual state.
- **Replay / concurrency:** an outstanding hold for the same executionId is
  reused (idempotent re-claim); after settled/released/quarantined, replay is
  refused with `spending_already_settled` (zero runner calls, zero new charge);
  a concurrent in-process dispatch of the same context is refused with
  `spending_already_in_flight`. A new POST (new execution context) is a new
  attempt.
- **Expiry/quarantine:** the direct reservation has the same 7-day TTL and
  expiry semantics as prompts (an expired-but-not-quarantined hold is still
  reusable); owner `POST /api/v1/v7/spending/quarantine` turns it into immutable
  unknown (amount null), blocks new direct executions with
  `unresolved_unknown_cost`, and the owner resolve route clears it. A
  quarantined executionId cannot be re-dispatched.
- **Stop-control (W374-D1):** the direct route calls
  `v7StopControl.beginDirectExecution` after `createExecutionContext` and
  BEFORE the facade policy/spending gate (work-item projectId, derived
  workspaceId, owner accountId, context `agentId`; plus the ledger taskId in
  the claim scope). It reuses the pure ledger, the legacy EmergencyControlService
  blockers and the resume/preview semantics. An admitted attempt is registered
  as `execution:<ctx.executionId>` and receives an AbortController; a
  cancel/emergency barrier transports that signal to the runner (cooperative,
  no OS kill/pid) and the real completed/cancelled/failed outcome is reported
  to the ledger. A denial returns the prompt-style `{status:409, body:{code:
  'stop/claim-revoked', barrierIds, barrierKind, ...}}`. A cancelled execution
  returns HTTP 409 with `status:'cancelled'` (not 500).
- **Flag OFF:** with `SHALL_V7_UNIFIED_SPENDING` unset/0 and facade OFF the
  holder stays `null`, `ExecutionService` takes no new path, no unified state
  row/reservation/audit is written, and the legacy direct-execute flow is
  unchanged.
- **Legacy budget guard:** when unified is ON, the same
  `legacyBudgetGuard` fail-closed check (`legacy_budget_limit_unmigrated`) is
  applied in both the facade and ExecutionService paths; its denial is audited.

## 4. Tests

New file `apps/local-runtime/test/v7-direct-execute-spending.test.js` — **13/13 pass**:

1. Unified ON, facade OFF, 1-minor cap: `POST /execute/:workItemId` -> 403
   `budget_exceeded`, runner 0, contexts/checkpoints/`execution.dispatched` 0,
   authority call/receipt count 0, budget used 0 / remaining 1, no reservation,
   content-free `v7.admission_blocked` (kind spending) with code, workItemId,
   projectId, amountMinor 60.
2. Unified ON measured actual 25 vs 60 estimate: 200 completed, one runner
   call, budget used 25 / remaining 175, reservation settled (reserved 60),
   receipt `measured` 25 released 35, `executionId`/`workItemId` mapping,
   reserved+settled audit rows; replaying the same executionId is blocked
   `spending_already_settled` with no extra runner call or charge, also after a
   restart that reloads the persisted state envelope.
3. Failed runner: 500 failed, one reservation call, no receipt, budget used 0,
   outstanding 0, reservation/record released, `v7.spending.released` audit;
   replay refused.
4. Concurrent same-context dispatch: second call blocked
   `spending_already_in_flight` while the first is in flight; one runner call,
   one `estimated` settlement at the reserved 60 when no actual seam; late
   replay refused.
5. Facade ON + 1-minor cap: boundary deny before `executor.dispatch`, 403
   `budget_exceeded`, `promptCreated:false`, zero execution effects, 0 authority
   calls, content-free denial audit.
6. Facade ON success: the first attempt is egress-denied (approval required)
   and its spending hold is released; after owner approval of the exact ledger
   digest the same work item reserves once through the facade, the executor
   reuses it, settles measured 25 once; settled facade replay refused with
   `spending_already_settled`.
7. Unified ON without a bounded estimate: 403 `unpriced_charge_blocked`, zero
   runner/context/checkpoint effects, zero authority calls, audited.
8. Expiry/quarantine: direct hold expires at 7d, quarantine -> unknown null
   (never zero), replay of quarantined identity refused, new direct execute
   blocked `unresolved_unknown_cost`; owner resolve measured 12 then a fresh
   direct execute succeeds (usage 12 + 60 estimate = 72, receipts 3 including
   quarantine/unknown_resolution).
9. Legacy guard: a pre-existing legacy budget limit fails closed for direct
   execute when unified turns ON (`legacy_budget_limit_unmigrated`, audited,
   zero contexts/checkpoints); after DELETE of the legacy limit one guarded
   dispatch completes and records the estimated 60 usage.
10. Flag OFF: legacy path dispatches once (200 completed), no unified state
    row, no `v7.spending.*` audit, no spending `v7.admission_blocked`.
11. W374-D1 project-scoped pause: `POST /stop-control/request` 201; direct
    execute gets 409 `stop/claim-revoked` with `barrierKind:'pause'` and the
    barrier id before any context/checkpoint/audit effect (runner 0); another
    project still executes; preview + fresh digest-bound reauthorization
    resumes and the paused work item then runs.
12. W374-D1 scope types: drain/workspace, pause/account and pause/agent all deny
    direct execution 409 `stop/claim-revoked` with the right barrier kind/id;
    after each resume the final direct execute runs once. Claim scope carries
    projectId, workspaceId and the owner accountId; agentId comes from the
    execution context.
13. W374-D1 emergency in-flight: while the direct runner is pending the stop
    view lists the registered `execution:<executionId>` task; emergency 201
    emits a cooperative cancel signal for it, acknowledged by the AbortController
    transport; the runner's signal is aborted, the response is 409
    `status:'cancelled'`, the view shows stopped / tasks.cancelled 1, new direct
    execute is 409 `stop/claim-revoked`, and after resume a later run completes.

Regression/related suites (all pass):

| Command | Result |
|---|---|
| `node --test apps/local-runtime/test/v7-p004-unified-spending-independent.test.js` | **17 tests · 17 pass** (two defect probes updated to fixed expectations) |
| `node --test apps/local-runtime/test/v7-p004-spending-runtime.test.js apps/local-runtime/test/v7-p004-single-authority.test.js apps/local-runtime/test/v7-execution-boundary-facade.test.js packages/shall-execute/test/execute.test.js` | **42 tests · 42 pass** |
| `node --test apps/local-runtime/test/app.test.js apps/local-runtime/test/project-scope.test.js apps/local-runtime/test/v64-exec-env.test.js apps/local-runtime/test/v64-exec-isolation.test.js apps/local-runtime/test/v64-execute-share.test.js apps/local-runtime/test/v7-boundary-d1-fix.test.js apps/local-runtime/test/v7-p002-mission-extraction.test.js apps/local-runtime/test/v7-p002-queue-goals-extraction.test.js` | **51 tests · 51 pass** (includes app.js <16,277 line budget) |
| `node --test apps/local-runtime/test/v7-p009-stop-runtime.test.js apps/local-runtime/test/v7-p009-stop-fixes.test.js apps/local-runtime/test/v7-p009-stop-independent-validation.test.js apps/local-runtime/test/v7-p004-unified-spending-independent.test.js apps/local-runtime/test/v7-p002-mission-extraction.test.js apps/local-runtime/test/v7-p002-queue-goals-extraction.test.js` | **62 tests · 62 pass** (after W374-D1 stop-control integration) |
| `node --test apps/local-runtime/test/v7-boundary-independent-validation.test.js` | **22 tests · 22 pass** (includes the three previously-failing prompt/egress paths; the direct-execute gate is now marked `directExecute:true` so prompt provider dispatches keep their own prompt-attempt spending identity) |
| `npm test` | **26 workspace test blocks · tests 3763 · pass 3704 · fail 0 · skipped 59 · exit 0** (full run on the final tree) |
| `npm run secret-scan` | **passed: 1650+ tracked text files, 0 findings** (current tree, re-run after staging the new files) |

## 5. Limits / honestly not done

- Fixture-level runtime tests only (temp SQLite through all migrations, fixed
  clock, injected deterministic estimator/actual/runner, real HTTP routes).
  No real provider/model/paid API was called. Not a release qualification.
- Single-process single SQLite connection; no cross-process lock/concurrency
  stress (same as the existing spending runtime). The in-flight same-context
  guard is in-memory.
- A crash after the reservation is taken but before settlement leaves the hold
  until the same executionId is reclaimed (it is reused) or TTL/quarantine; this
  is the same conservative semantics as prompt holds. Replaying the same
  executionId after a crash mid-run can therefore re-attempt the provider once,
  exactly as prompt lease recovery can; a new POST is always a new execution
  identity and a new charge.
- Direct-execute actual cost comes from the existing `v7PromptCostActual`
  server-side seam (called with `direct:true`); no provider token accounting or
  pricing source was added. Without that seam, the reserved estimate is used
  (`estimated`) conservatively.
- No UI/readiness/export changes; `promptReservationCount` stays prompt-only,
  direct executions are exposed via the new additive
  `executionReservationCount` / `executionReservations` status and
  `executionId`/`workItemId` fields on reservation rows.
- `app.js` edits are limited to the lead-approved direct-execute surfaces:
  ExecutionService spending-holder construction/assignment, the direct route's
  `directExecute:true` marker, and the W374-D1 stop-control admission/task/
  signal/outcome wiring inside the same route. Comment/return-statement
  compaction in that touched region keeps app.js at 16,274 lines (<16,277).
  No model routes/Stop Control routes/Help changed.
- W374-D1 cooperative cancel aborts the in-process AbortController passed to
  the runner and reports the real outcome; like the existing prompt path it
  does not record provider-write effects automatically (effects remain declared
  via the existing stop-control effect route), and there is no OS kill/pid.

## 6. Evidence labels

- **FIXTURE_TESTED:** 13/13 new SW-377/W374 tests, 17/17 W370 independent
  tests, 42/42 related spending/facade/execute suites, 51/51
  direct/execution/extraction suites, 62/62 stop-control plus W370/extraction
  suites, 22/22 boundary-independent validation tests.
- **FIXED:** W370-F1 (High) direct execute unified spending bypass; W370-F2
  (Low) missing unified admission audit; W374-D1 (High) active stop/pause
  barrier bypass on direct execute.
- **NOT RELEASE QUALIFIED:** fixture-level evidence only; see limits above.
