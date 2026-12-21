# V5 Missions — owner-authorized, $0-bounded execution ledger (gap increment)

> **Status:** BUILT + SCOPED-TESTED (service layer only, not API/UI wired) · **Scope:** `packages/shall-product/src/missions.js`, `packages/shall-product/test/missions.test.js`, this doc · **As of:** 2026-12-21 (Asia/Dubai) · **Impact:** Medium
>
> Closes the "no execution/decomposition/assignment or enforced budget" gap with an explicit, append-only execution ledger attached to the existing mission: owner authorization → owner-supplied step queue (explicit decomposition with dependencies) → workforce-bound assignment → start → evidence submission → independent evidence verification, with enforced **$0** spend, step/active-step/correction limits, stop and escalation recording. **No agent, tool, provider or destructive work is executed.** No migration.

## 1. Gap closed vs. remaining

| | In this increment | Remaining / explicitly out of scope |
| --- | --- | --- |
| Execution authority | `authorizeExecution(id, { actor, note, limits })` records one owner grant with a `maxSpendUsd: 0` snapshot. Every queue/assign/start/submit/verify/escalate call must carry that grant's `authorizationId`. Only the mission owner may authorize, queue, assign, stop or resolve escalations. | No HTTP route or UI yet (see §8). The service identifies the owner from `objectives.owner` (fallback actor `owner`); the runtime must bind the authenticated owner identity, not trust a request body. |
| Decomposition | `queueSteps` accepts an **explicit** owner-supplied step list with stable keys, titles and `dependsOn` edges. Unknown/self/cyclic dependencies, duplicate keys, bad keys and over-limit batches are rejected. | No automatic/LLM decomposition and no step editing/cancel/reorder after queueing; a different plan needs a new queue call within the step cap or a new mission. |
| Assignment | `assignStep` is owner-only, only to a worker declared in `mission.workforce`, only before work starts, and idempotent when the same worker is assigned again (no new history event). Reassignment is refused. | No reassignment/unassign; workforce membership is re-checked at start and submit so removing a worker blocks further work. |
| Work + evidence | `startStep` (assigned worker only, dependencies verified, active-step limit, no open escalation) → `submitStep` (non-empty evidence required) → `verifyStep` (independent verifier: mission owner or a declared workforce member other than the assignee; accept requires independent evidence; reject requires note or evidence). | No execution of the work itself, no file/command runner, no attachment pipeline; evidence is bounded text (≤ 8000 chars). |
| Budget enforcement | Effective grant refuses any `maxSpendUsd` other than 0, sets $0 even when mission metadata mentions a larger budget, rejects positive `estimatedCostUsd`/`actualCostUsd`, and enforces `maxSteps` (default 25, 1–100), `maxActiveSteps` (default 2, 1–10) and `maxCorrectionCycles` (default 2, 0–10). Later mission metadata may tighten but never widen the grant. | No spend path exists at all in this slice (no provider calls, no payments). `deadline`, `maxDurationMinutes` and other unknown mission-limit metadata are **not** enforced. |
| Correction / failure | A rejected submission increments the step's `corrections`, returns it to `assigned` while under the limit, and — on reaching `maxCorrectionCycles` — blocks it with `blockedReason: 'correction_cycle_limit'` and records a system escalation. | Resolving that escalation only closes the record; the step stays blocked (no silent retry). No retry/reset workflow yet. |
| Stop / escalation | `stopExecution` (owner-only, condition + reason) records a terminal stop for the execution stream; all non-terminal steps project as `blocked` / `execution_stopped` with `haltedFrom`; `readyStepKeys` empties; every later execution mutation (including verification and escalation resolution) is rejected. `escalateExecution` records a mission-level or step-level escalation; a step-level one blocks that step; `resolveEscalation` (owner-only) closes it and restores the step's previous status. | Stop is terminal for this ledger — there is no resume; the owner can still use the existing lifecycle transitions separately. A mission-level escalation is a recorded flag, not a global stop. No automatic stop from deadline or external signals. |
| Persistence | Execution events are appended to the existing `mission_events` table using existing event types (`plan_changed`, `state_changed`, `note`) plus `detail.kind`; legacy history, replan, transitions and the SQLite append-only triggers are unchanged. Execution state is a deterministic projection of those events (`get(id).execution`, `list()`, `execution(id)`). | No dedicated step table/index migration. Replay cost grows with history length; suitable for local-scale missions. A migration is a follow-up if step volume or querying needs grow. |

Existing lifecycle (13 statuses), evidence/reason gates on `transition`, `update`, `replan`, immutable-history behaviour and legacy `ObjectiveService` alignment are preserved and covered by the original tests.

## 2. Service API (`@shall/shall-product`, exported from `src/index.js` via existing `export * from './missions.js'`)

```js
import { MissionService, MISSION_EXECUTION_DEFAULTS } from '@shall/shall-product';
const svc = new MissionService(db);

// 1. Owner explicitly authorizes a bounded execution slice (planning/ready/active/monitoring).
const m = svc.authorizeExecution(id, {
  actor: 'owner',                 // must equal mission.owner (fallback 'owner')
  note: 'Owner approves this $0 slice',
  limits: { maxSteps: 10, maxActiveSteps: 1, maxCorrectionCycles: 1 }, // optional tightening only
  idempotencyKey: 'auth-v1',      // optional
});
const authorizationId = m.execution.authorization.id;

// 2. Owner supplies the decomposition (explicit steps + dependencies; no auto-generation).
svc.queueSteps(id, {
  actor: 'owner', authorizationId,
  steps: [
    { key: 'draft-plan', title: 'Draft the bounded change plan', description: 'Owner-supplied', estimatedCostUsd: 0 },
    { key: 'verify-plan', title: 'Independently verify the plan', dependsOn: ['draft-plan'] },
  ],
  idempotencyKey: 'plan-v1',
});

// 3. Owner assigns declared workforce members (repeat calls are idempotent no-ops).
svc.assignStep(id, 'draft-plan', { assignee: 'independent-reviewer', actor: 'owner', authorizationId });

// 4. Assigned worker starts; dependencies must already be verified; mission must be active/monitoring.
svc.startStep(id, 'draft-plan', { actor: 'independent-reviewer', authorizationId });

// 5. Assigned worker submits evidence (non-empty text).
svc.submitStep(id, 'draft-plan', { actor: 'independent-reviewer', authorizationId, evidence: 'Test log …', summary: 'Ready' });

// 6. Independent verifier accepts with evidence, or rejects with a note/evidence.
svc.verifyStep(id, 'draft-plan', { actor: 'owner', authorizationId, decision: 'accept', evidence: 'Independent rerun passed' });
// svc.verifyStep(id, 'draft-plan', { actor: 'owner', authorizationId, decision: 'reject', note: 'Missing test log' });

// Stop / escalation recording.
svc.stopExecution(id, { actor: 'owner', condition: 'owner_request', reason: 'Owner halted the slice' });
svc.escalateExecution(id, { actor: 'independent-reviewer', authorizationId, stepKey: 'draft-plan', condition: 'scope_ambiguity', reason: 'Owner decision needed' });
svc.resolveEscalation(id, { actor: 'owner', escalationId, resolution: 'Owner confirmed scope unchanged' });

// Read-only projection (also included in get(id) and list()).
const execution = svc.execution(id);
```

`MISSION_EXECUTION_DEFAULTS = { maxSpendUsd: 0, maxSteps: 25, maxActiveSteps: 2, maxCorrectionCycles: 2 }`.

`get(id)` / `list()` views add an `execution` object (existing fields and `history` unchanged):

```
{
  authorized, authorization: { id, authorizedBy, authorizedAt, note, limits } | null, limits,
  state: 'not_authorized' | 'awaiting_activation' | 'active' | 'reviewing' | 'inactive' | 'stopped',
  canPlan, canExecute, canVerify,
  stop: { id, condition, reason, stoppedBy, stoppedAt } | null,
  steps: [{ key, id, title, description, dependsOn, order, status, assignee, assignedBy, assignedAt,
            attempts, corrections, startedAt, submittedAt, verifiedAt, submission, verification,
            lastRejection, blockedReason, blockedAt, escalationId, haltedFrom?, createdAt, updatedAt }],
  counts: { total, queued, assigned, in_progress, submitted, verified, blocked },
  activeStepKeys, readyStepKeys,
  escalations: [{ id, stepKey, condition, reason, source, previousStatus, raisedBy, raisedAt,
                  status: 'open' | 'resolved', resolution, resolvedBy, resolvedAt }],
  openEscalations, spend: { maxSpendUsd: 0, actualSpendUsd: 0 },
}
```

Step states: `queued → assigned → in_progress → submitted → verified`; a rejected submission returns to `assigned` until the correction limit blocks it; `blocked` also results from a manual step escalation (`blockedReason: 'escalated'`) or from stop (`execution_stopped`, with `haltedFrom`). `attempts` increments on each start; `corrections` increments on each rejected submission. `submission` holds `{ evidence, summary, submittedBy, submittedAt }`; `verification` holds `{ accepted: true, verifiedBy, verifiedAt, evidence, note }`; `lastRejection` holds the latest rejection.

Owner / participant rules:
- **Owner:** `objectives.owner` trimmed, or the literal `owner` when empty. Only the owner may authorize, queue, assign, stop, or resolve escalations. An owner-bound mission rejects the default `owner` actor.
- **Worker:** must be present in `mission.workforce`. Only the assignee may start/submit; verifiers must be the owner or a declared workforce member **and not the assignee**; escalation may be raised by the owner or a declared workforce member (with the valid `authorizationId`).
- `autonomyLevel` and `authorizationPolicy` prose are metadata only and grant nothing.

## 3. Gate order (mutations)

1. Mission exists; input shape/length/spend checks run first (no writes on failure).
2. Optional `idempotencyKey`: if already used with an identical request fingerprint → return the current mission view (no-op); a different fingerprinted request with the same key → throw (`… was already used for a different request`).
3. Owner / participant identity rule for the operation.
4. For execution operations: a recorded authorization exists and `authorizationId` matches it (`not owner-authorized` / `authorizationId does not match …`).
5. Execution not stopped (`mission execution is stopped (<condition>) …`).
6. Lifecycle window: authorize/queue/assign → `planning | ready | active | monitoring`; start/submit → `active | monitoring`; verify → `active | monitoring | reviewing`. Stop/escalate/resolve reject `completed`/`cancelled`.
7. Operation-specific gates (below).

| Operation | Additional gates (after step 6) |
| --- | --- |
| `authorizeExecution` | Only owner; `maxSpendUsd` must be 0; numeric limits within bounds and not above mission `resourceLimits`; one grant per mission (re-authorizing cannot silently replace limits); no stop recorded. |
| `queueSteps` | Only owner; non-empty `steps` array; unique keys matching `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`; title required ≤ 240, description ≤ 1000, `dependsOn` ≤ 20; `estimatedCostUsd` must be 0; total steps ≤ `maxSteps`; all dependencies known (existing or same batch); no self-dependency; combined graph acyclic. |
| `assignStep` | Only owner; step exists; same assignee → idempotent return (no event); a different assignee → refused (`already assigned to …`); step must be `queued`; assignee declared in `mission.workforce`. |
| `startStep` | Actor is the assignee (and still in workforce); no open step escalation; step is `assigned` (repeating while `in_progress` is an idempotent no-op); every dependency `verified`; `activeStepKeys.length < maxActiveSteps`. |
| `submitStep` | Actor is the assignee (still in workforce); step is `in_progress` (already submitted → `awaiting verification`); non-empty `evidence` ≤ 8000; optional `summary` ≤ 2000; `actualCostUsd` must be 0. |
| `verifyStep` | Actor is owner or declared workforce, **not the assignee**; step is `submitted`; `accept` requires independent `evidence` (≤ 8000); `reject` requires `note` or `evidence`; `maxCorrectionCycles` counting: the Nth rejection where `N >= maxCorrectionCycles` writes `step_blocked` + a system escalation (`source: 'correction_cycle_limit'`, `raisedBy: 'system'`). |
| `stopExecution` | Only owner; non-terminal mission; `condition` (≤ 200) and `reason` (≤ 2000) required; already stopped → idempotent return (no event). |
| `escalateExecution` | Valid `authorizationId`; actor owner or declared workforce; reason required; optional `stepKey` must exist and not be `verified`/`blocked`; a step escalation records `previousStatus` and blocks that step; no `stepKey` is a mission-level flag only. |
| `resolveEscalation` | Only owner; not stopped; escalation exists and is open; non-empty `resolution`; an open manual step escalation restores the previous non-terminal status, while a `correction_cycle_limit` block stays blocked. |

Validation failures throw `Error` with a descriptive message and write nothing; the new methods open their own `BEGIN IMMEDIATE` transaction (or join an existing one) so each mutation commits atomically. No new HTTP status codes are defined here — the existing `productError` mapping applies once routes are wired.

## 4. Budget and resource limits

| Limit | Default | Bounds | Enforcement |
| --- | --- | --- | --- |
| `maxSpendUsd` | `0` | only `0` accepted | Grant always records 0 even if `mission.resourceLimits` mentions more; `authorizeExecution` rejects non-zero `limits.maxSpendUsd`; queueing rejects `estimatedCostUsd ≠ 0`; submitting rejects `actualCostUsd ≠ 0`; no spend/provider/payment path exists. `execution.spend` is `{ maxSpendUsd: 0, actualSpendUsd: 0 }`. |
| `maxSteps` | `25` | `1–100` | Default; mission `resourceLimits.maxSteps` overrides the default after validation; `limits.maxSteps` may only tighten; total queued steps (existing + batch) must stay ≤ effective value. |
| `maxActiveSteps` | `2` | `1–10` | Default/mission/grant resolution as above; checked at `startStep`; a step counts as active while `in_progress` or `submitted`. |
| `maxCorrectionCycles` | `2` | `0–10` | Default/mission/grant resolution as above; count of rejected submissions per step; reaching the limit blocks the step and records an escalation (`0` blocks on the first rejection). |

A grant snapshots the effective limits at authorization. Later `update`/`replan` of `mission.resourceLimits` can only tighten (`min(grant, current valid mission value)`) and can never widen the grant; invalid later metadata is ignored for tightening. Changing these values does **not** rewrite the recorded grant or history. `deadline`, `maxDurationMinutes` and other unlisted keys are not enforced. The free-text `stopConditions`, `escalationPolicy` and `verificationPolicy` fields remain descriptive metadata and are **not parsed** into automatic rules: the enforced programmatic gates are the $0 spend refusal, the numeric limits above, the independent-evidence rule, and explicit `stopExecution` / `escalateExecution` records made by an authorized actor.

## 5. Persistence, audit and immutable history (no migration)

Execution rows are ordinary `mission_events` inserts (append-only triggers still reject UPDATE/DELETE). No schema/table/column is added; the existing `0019_missions` `type` CHECK is respected by using the existing types and a `detail.kind` discriminator:

| `detail.kind` | Event `type` | Actor | Meaning / key detail |
| --- | --- | --- | --- |
| `execution_authorized` | `plan_changed` | owner | `authorizationId`, `authorization` (snapshot incl. limits/note/time) |
| `steps_queued` | `plan_changed` | owner | `authorizationId`, ordered `steps[]` (keys/titles/deps/cost 0) |
| `step_assigned` | `plan_changed` | owner | `stepKey`, `assignee` |
| `step_started` | `state_changed` | assignee | `stepKey`, `attempt` |
| `step_submitted` | `state_changed` | assignee | `stepKey`, `evidence`, `summary`, `actualCostUsd: 0`, `attempt` |
| `step_verified` | `state_changed` | verifier | `stepKey`, `decision: 'accept'`, `evidence`, `note`, `attempt` |
| `step_rejected` | `state_changed` | verifier | `stepKey`, `decision: 'reject'`, `evidence`, `note`, `cycle`, `attempt` |
| `step_blocked` | `state_changed` | verifier | `stepKey`, `blockedReason: 'correction_cycle_limit'`, counts |
| `escalation_recorded` | `note` | raiser (or `system` for the correction-limit auto escalation) | `escalationId` (`esc_…`), `stepKey?`, `condition`, `reason`, `source`, `blockStep`, `previousStatus?` |
| `escalation_resolved` | `note` | owner | `escalationId`, `resolution` |
| `execution_stopped` | `note` | owner | `stopId` (`ms_…`), `condition`, `reason` |

`get(id).history` remains the full chronological event list (old events first) and now includes these entries; `history(id)` is unchanged. The projection ignores unrelated legacy events. Idempotent requests write no event at all. Every method with an optional `idempotencyKey` stores `detail.idempotencyKey` + `detail.requestFingerprint` on the first event of the operation; fingerprints are SHA-256 over a canonical request description (`op`, actor, semantic inputs) and exclude state-derived values so replay stays stable after progress.

## 6. Idempotency, concurrency and stop semantics

- **Idempotency keys:** optional, 1–120 chars; per mission. Same key + same canonical request → return current mission view, no writes, even if the mission has progressed. Same key + different request → throws. A key used by an op cannot be reused for another op (op is part of the fingerprint). All mutating execution methods accept `idempotencyKey`; `authorizeExecution` and `queueSteps` tests exercise replay plus conflict, and `verifyStep` replay is covered.
- **State idempotency without keys:** assigning the same worker again, starting an already-`in_progress` step by its assignee, and stopping an already-stopped execution return the current view with no new event. Stops cannot be un-stopped (no resume method); lifecycle transitions may still be applied separately and only gate execution (`execution.state` becomes `inactive`/`reviewing` etc.).
- **Concurrency:** each mutation runs inside `BEGIN IMMEDIATE … COMMIT` (reusing an outer transaction if `db.isTransaction === true`), so the check-then-append for limits, state and idempotency keys is serialized at the SQLite writer. Errors roll back the whole operation, including multi-event rejection/block/escalation writes.
- **Stop semantics:** stop sets `execution.stop`, rejects every later execution mutation (queue/assign/start/submit/verify/escalate/resolve/authorize), and projects all non-`verified` steps as `blocked` with `blockedReason: 'execution_stopped'` and `haltedFrom` (already-`blocked` steps keep their original reason). Verified steps stay verified. The open escalations remain visible. Stop does not itself change the mission lifecycle status; use existing `transition` if a status change is also desired.
- **Lifecycle interplay:** moving a mission to `suspended`/`blocked`/`waiting`/`inactive` pauses execution (state becomes `inactive`), without deleting steps or evidence; returning to `active` lets operations resume under the same grant. `reviewing` allows only verification (not start/submit/assign/queue). Replan keeps the grant and queued steps untouched — it does not rewrite or invalidate them; the owner remains responsible for sequencing scope changes and stop/requeue.

## 7. Evidence labels

- **BUILT + SCOPED-TESTED (service layer)**: `packages/shall-product/test/missions.test.js` (13 tests: 4 original + 9 new).
- **Not wired**: no HTTP routes, no UI, no background scheduler, no agent execution.

## 8. API / UI wiring still needed (out of this worker's scope: `apps/local-runtime/src/app.js`, `apps/local-runtime/src/v3-client.js`, shared traceability docs)

1. **Routes** in `apps/local-runtime/src/app.js` under the existing project-scoped `/api/v1/missions` block (each must verify `projectId` when supplied, use `productError`, and return `400` for service validation errors; `404` for unknown mission/step or project mismatch):
   - `GET /api/v1/missions/:id/execution` → `missions.execution(id)` (already embedded in `GET /api/v1/missions/:id` and list items).
   - `POST /api/v1/missions/:id/execution/authorize` → `missions.authorizeExecution(id, { actor: ownerActor, note, limits, idempotencyKey })`.
   - `POST /api/v1/missions/:id/execution/steps` → `queueSteps(id, { steps, actor: ownerActor, authorizationId, idempotencyKey })`.
   - `POST /api/v1/missions/:id/execution/steps/:stepKey/assign` → `assignStep(id, stepKey, { assignee, actor: ownerActor, authorizationId, idempotencyKey })`.
   - `POST /api/v1/missions/:id/execution/steps/:stepKey/start` → `startStep(id, stepKey, { actor: workerActor, authorizationId, idempotencyKey })`.
   - `POST /api/v1/missions/:id/execution/steps/:stepKey/submit` → `submitStep(id, stepKey, { evidence, summary, actualCostUsd: 0, actor: workerActor, authorizationId, idempotencyKey })` (reject/ignore client-supplied positive cost).
   - `POST /api/v1/missions/:id/execution/steps/:stepKey/verify` → `verifyStep(id, stepKey, { decision, evidence, note, actor: verifierActor, authorizationId, idempotencyKey })`.
   - `POST /api/v1/missions/:id/execution/stop` → `stopExecution(id, { condition, reason, actor: ownerActor, idempotencyKey })`.
   - `POST /api/v1/missions/:id/execution/escalations` → `escalateExecution(id, { reason, condition, stepKey, actor, authorizationId, idempotencyKey })`.
   - `POST /api/v1/missions/:id/execution/escalations/:escalationId/resolve` → `resolveEscalation(id, { escalationId, resolution, actor: ownerActor, idempotencyKey })`.
   - **Actor binding is security-relevant:** do NOT trust `body.actor` for these routes. Use the authenticated owner identity from the runtime bootstrap for owner-only operations and the authenticated user for workers; the mission's `objectives.owner` must be set consistently (or intentionally left empty so the service falls back to `owner`). Existing `PATCH` accepts a body actor — do not copy that pattern. Runtime enforcement of who may call `start`/`submit`/`verify` needs the existing auth/owner context; the service only compares actor labels.
2. **UI (`v3-client.js` Missions view)**: add an execution panel per mission showing `execution.state`, grant limits, `openEscalations`, `counts`, `readyStepKeys`, and the step table (status, assignee, attempts, corrections, submission/verification evidence links). Owner actions: an explicit "Authorize $0 execution" form (note + optional tightened limits) that surfaces the returned `authorizationId`; a step-queue form (key/title/dependencies, no auto-generator) with submit; assign select limited to `mission.workforce`; stop form (condition + reason); escalate/resolve forms. Worker actions: start/submit with mandatory evidence; verifier actions: accept with independent evidence / reject with note. Only enable buttons allowed by `canPlan`/`canExecute`/`canVerify` and per-step status; never auto-start or auto-verify. Display the $0 boundary and "records state only — no agent or paid action is run" text. Keep the existing lifecycle/replan/history UI intact and append execution events to the existing history rendering.
3. **Shared docs (not edited by this worker):** update `docs/implementation/V5_ADDENDUM_TRACEABILITY.md` Missions row and any CURRENT_CHECKPOINT/API inventory to point at this workstream; the V5 statement "autonomy level, resource limits and policy fields are recorded metadata only" is now narrower: `autonomyLevel`/policy prose remain metadata, while the new ledger enforces the listed resource limits and $0. Add an API test under `apps/local-runtime/test/` once routes exist (none exists for execution yet).
4. **Follow-ups if the capability graduates:** dedicated `mission_steps`/event index migration and richer queries; explicit reassign/cancel/reset-correction handling with owner approval; enforcing `deadline`/wall-clock budgets; linking step verification to the mission `reviewing → verified → completed` transition (currently manual); binding worker identities to real runtime prompts/runs/permissions (this slice intentionally does not); an explicit resume-after-stop flow.

## 9. Verification (run from the worktree root)

```bash
node --test packages/shall-product/test/missions.test.js
node --test packages/shall-product/test/*.test.js
node --test apps/local-runtime/test/v5-missions-api.test.js
```

- `packages/shall-product/test/missions.test.js`: **13/13 pass** — 4 pre-existing tests unchanged + 9 new tests covering: owner/authorization gating and $0 grant limits; owner-supplied decomposition validation (duplicates, unknown/self/cyclic deps, keys, costs, step limit, idempotent replay/conflict, metadata tightening); owner-gated workforce assignment idempotency and independent evidence gates (accept/reject, self-verify/outsider/empty evidence, replay); `maxActiveSteps` + dependency verification (only `verified` unlocks, not `submitted`) and `readyStepKeys`; rejected evidence correction cycles → `blocked` + system escalation, and resolving that escalation not reopening the step; terminal owner stop halting all non-terminal steps, blocking later mutations, single recorded stop; step/mission escalations, owner-only resolution restoration, stop blocking resolution; removing a worker from `mission.workforce` blocks further start/submit; lifecycle suspension pausing verification, resume, replan preserved, terminal transitions with evidence, event-type CHECK compatibility, replay after progress.
- `packages/shall-product/test/*.test.js`: **124/124 pass** (whole package suite; original missions lifecycle/replan/history tests still pass).
- `apps/local-runtime/test/v5-missions-api.test.js`: **1/1 pass** (existing HTTP lifecycle/replan/history API unchanged; no new routes were added in this worker scope).

**Limits of this evidence:** service-layer unit/integration tests only, with the in-memory synthetic store; no browser/UI evidence, no HTTP route exists for the new capability yet, no migration test beyond the existing migrations, no real worker/agent execution, no paid provider call and no concurrency stress test (SQLite writer serialization is the guarantee).
