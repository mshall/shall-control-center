# Prompt Autopilot — owner-authorized bounded corrective plan queueing (V5 gap increment)

> **Status:** BUILT + SCOPED-TESTED (service layer only, not API/UI wired) · **Scope:** `packages/shall-product/src/autopilot.js` (+ test, this doc) · **As of:** 2026-12-21 (Asia/Dubai) · **Impact:** Medium
>
> Closes the "plan only, never executed" Prompt Autopilot gap with the smallest safe service increment: **an explicit, owner-authorized, bounded, idempotent, audited way to queue read-only `$0` corrective `prompt_runs` for the gap ids the owner names.** No migration, no new shared `app.js` wiring, no merge/rebuild of existing scheduler code. **No spending, no work item, no code change, no automatic remediation and no automatic verification.**

## 1. Gap closed vs. remaining

| | In this increment | Remaining / explicitly out of scope |
| --- | --- | --- |
| Plan → execution step | `AutopilotService.executePlan(runId, …)` converts an explicit owner authorization into queued corrective prompt records for the named open gaps. `plan()` is unchanged and still returns `executionStatus: 'plan_only_not_executed'` for the plan document itself. | No autonomous correction loop, no re-analysis after a correction, no verification automation. |
| Authorization | Mandatory `authorizedBy` **user id** (must be an active owner of the project's organization) + mandatory non-empty `authorizedGapIds` list; each id must belong to the run. `maxSpendUsd` must be `0`; `maxSteps` 0–10; optional explicit `projectId` must match. | HTTP route must supply `authorizedBy` from the authenticated owner, not from a request body field (see §8). No approval-token flow yet. |
| Queued record | One deterministic `prompt_runs` row per gap: id `pr_ap_<gapId>`, `status = 'queued'`, `mode = 'plan'`, priority mapped from gap severity, backlog inherited from the source prompt (else `bl_general`), `metadata_json.autopilot` provenance, prompt text with gap source, description, evidence and scope constraints. | No new table/queue, no worker changes. Because no conversational capacity is pinned (same as `capacity_json = NULL`), the existing runtime answers such a prompt only if a local model is supplied; otherwise it settles as `waiting` with no metered fallback (see §5). |
| Idempotency | Deterministic prompt id **and** deterministic step audit id `apx_step_<gapId>`, checked before queueing and written in the same `BEGIN IMMEDIATE … COMMIT` transaction as the prompt insert and the gap link. A rerun skips with `already_queued`. | Strictly one autopilot prompt per gap for the gap's lifetime; cancelled/failed prompts are not automatically re-armed. |
| Budget | `maxCorrectionCycles` caps **total** autopilot-queued prompts per run (counted from `prompt_runs.metadata_json.autopilot.runId`, across statuses); `maxDurationMinutes` is checked against `autopilot_runs.created_at`; optional per-invocation `maxSteps` (0–10, default = remaining cycles); `maxSpendUsd` is always 0. | `requiredImprovementPercent` / `repeatedFailureThreshold` are echoed in the execution record but **not** enforced by queueing; no owner-settings table. |
| Stop conditions | `executePlan` skips every gap with `run_stopped` when the run is stopped (and `run_verified` when verified); resolved gaps are skipped `gap_not_open`. `stopRun` now, in one transaction, also cancels queued/waiting autopilot corrective prompts and flags running ones `cancel_requested = 1` for the scheduler monitor. | An already-queued prompt does not expire when `maxDurationMinutes` elapses (the deadline only blocks new queueing). A running prompt is aborted by the existing scheduler/runtime, not by this service. |
| Evidence | Prompt text embeds the gap description, source, requirement key, prior evidence (or `none recorded`) and constraints; queued-step audit snapshots the gap evidence; decisions echo `gapType`, `severity`, `sourceType`, `sourceId`, `requirementKey`. `updateGap(..., { status: 'verified' })` still requires evidence; the linked prompt lets `updateGap(..., { status: 'corrected' })` work without re-passing a prompt id. | No automatic evidence collection; verification remains an explicit human/service step. |
| Audit | `audit_events`: `autopilot.execution` (run record), `autopilot.step_queued` (deterministic id), `autopilot.step_failed`, `autopilot.step_cancelled`; queries via `listExecutions()` / `listSteps()`. | No dedicated index/table migration; audit list is filtered in memory over the action (local-scale). |

Existing `analyze`, `getRun`, `list`, `plan`, `updateGap`, `summary` and the two existing tests are unchanged apart from `stopRun`'s extra cancellation of autopilot-created prompts (none exist for pre-existing runs).

## 2. Service API (no new export file needed — `src/index.js` already does `export * from './autopilot.js'`)

```js
import { AutopilotService } from '@shall/shall-product';
const svc = new AutopilotService(db);                 // same constructor signature; optional 2nd arg { now: () => Date } for deterministic clocks
const svcWithClock = new AutopilotService(db, { now: () => new Date('2026-12-21T10:00:00Z') });

const run = svc.analyze({ promptId: 'p1', config: { maxCorrectionCycles: 2, maxDurationMinutes: 60 } });
const preview = svc.executePlan(run.id, {
  authorizedBy: 'u1',                                 // REQUIRED active owner user id (project tenant)
  authorizedGapIds: [gapId1, gapId2],                 // REQUIRED non-empty subset of this run's gaps
  projectId: null,                                    // optional explicit project guard
  maxSteps: 1,                                        // optional 0..10; default = remaining maxCorrectionCycles
  dryRun: true,                                       // preview only, no writes
  maxSpendUsd: 0,                                     // optional; anything else throws
});
const applied = svc.executePlan(run.id, { authorizedBy: 'u1', authorizedGapIds: [gapId1] });
svc.listExecutions({ runId: run.id, limit: 20 });     // newest first, payload + { id, ts, userId }
svc.listSteps({ runId: run.id, gapId, outcome: 'queued', limit: 100 }); // queued | failed | cancelled | cancel_requested
```

`executePlan` returns (and, for non-dry-runs, persists as an `autopilot.execution` audit row) a record:

```
{ executionId: 'apx_<uuid12>', autopilotRunId, projectId, actor, authorizedBy, dryRun, authorizedGapIds,
  status: 'completed' | 'partial' | 'failed', error, maxSpendUsd: 0,
  budget: { maxCorrectionCycles, alreadyQueued, remainingCorrectionCycles, maxSteps, maxDurationMinutes,
            durationDeadline, requiredImprovementPercent, repeatedFailureThreshold },
  counts: { examined, queued, previewed, skipped, failed, alreadyQueued },
  decisions: [{ gapId, gapType, severity, sourceType, sourceId, requirementKey,
                outcome: 'queued' | 'preview' | 'skipped' | 'failed', reasonCode, reason,
                promptId, error }],
  guarantees: ['read-only plan prompt (mode=plan) only', 'no additional spending (maxSpendUsd=0)',
               'no work item, code change, automatic remediation or automatic verification'],
  startedAt, finishedAt }
```

### Authorization validation (throws before any write; no audit row)

`authorizedBy` must be text (≤160), an existing `users` row with `status = 'active'`, in the same tenant as the project's organization, and either `users.role = 'org_owner'` or `org_members.org_role = 'org_owner'` for the project's org (`projects → workspaces → organizations`). `authorizedGapIds` must be a non-empty array of strings that each resolve to a gap of **this run**; duplicates are collapsed. `maxSpendUsd` other than `0`, non-boolean `dryRun`, non-integer/out-of-range `maxSteps`, unknown run, or a `projectId` mismatch all throw. These refusals write nothing (no prompt, no gap link, no audit).

## 3. Gate order (per authorized gap, in `authorizedGapIds` order)

1. run `status === 'stopped'` → `run_stopped`
2. run `status === 'verified'` → `run_verified`
3. gap `status !== 'open'` → `gap_not_open` (covers `corrected`, `verified`, `dismissed`, `drafted`)
4. `gap.corrective_prompt_id` already set → `already_queued`
5. deterministic prompt `pr_ap_<gapId>` exists **or** step audit `apx_step_<gapId>` exists → `already_queued`
6. `queuedCount + projectedInThisRun >= maxCorrectionCycles` → `cycle_budget_exhausted`
7. `now > created_at + maxDurationMinutes` (or unparseable `created_at`) → `duration_limit_reached`
8. `attempts >= min(maxSteps, remaining)` → `run_limit_reached`
9. `dryRun` → `preview` / `dry_run`; otherwise queue inside one transaction → `queued` / `queued_for_plan`

Dry runs evaluate the same gates and count previews against `maxSteps` and the projected cycle budget, but write nothing (no prompt, no gap link, no audit, no `listExecutions` entry). Missing/malformed run config never widens the budget: the executor falls back to `DEFAULT_AUTOPILOT_CONFIG` (`maxCorrectionCycles: 2`, `maxDurationMinutes: 60`). `maxCorrectionCycles: 0` queues nothing. Skip decisions are persisted only inside the run record's `decisions` (no per-skip audit rows).

## 4. What the queued prompt record is (and is not)

| Field | Value |
| --- | --- |
| `id` | `pr_ap_<gapId>` (deterministic; same gap → same prompt id forever) |
| `project_id` | run's project (the gap's own `prompt_id` is referenced in the text/metadata only) |
| `status` / `mode` | `queued` / `plan` (read-only conversational mode, never `execute`/`autonomous`) |
| `priority` | severity mapped 1:1 (`critical|high|medium|low`); default `medium` |
| `title` | `Autopilot correction: <gap description>` capped at 240 chars |
| `prompt_text` | ≥ header `Prompt Autopilot corrective plan — read-only, $0, no automatic remediation.`, run/gap ids, source, gap description, recorded evidence or `none recorded`, project, and constraints (preserve scope; `maxSpendUsd = 0`; no paid providers / no code changes; bounded correction; stop conditions; independent evidence before verified). Capped at 20000 chars. |
| `metadata_json` | `{ autopilot: { kind: 'corrective_plan_step', runId, gapId, gapType, severity, sourceType, sourceId, requirementKey, promptId (source), executionId, authorizedBy, planOnly: true, maxSpendUsd: 0, idempotencyKey: 'apx_step_<gapId>' } }` |
| `backlog_id` | source prompt's backlog, else `bl_general` if present |
| `position` | `MAX(position)+1` within the project |
| `work_item_id`, `conversation_id`, `capacity_json`, `parent_prompt_id` | `NULL` — no work item, no chat-thread entry, no pinned capacity, no parent/dependency edge |
| `acceptance_criteria` | none created |
| Also set | `autopilot_gaps.corrective_prompt_id = pr_ap_<gapId>` and `updated_at` (gap status stays `open`; run status is not changed by queueing) |

## 5. Queued execution contract (existing runtime behaviour, unchanged)

The ordinary scheduler claims `prompt_runs` where `status='queued'`. In the existing runtime worker (`apps/local-runtime/src/app.js → runPromptRun`), a row whose mode is not `execute`/`autonomous` takes the **conversational, read-only branch**: it calls a local conversational model (Ollama chat) if `capacity_json.modelIdentifier` is present, returns the answer, and **never creates a `work_items` row, never edits files, and never falls back to a metered API**. Because this service pins no capacity, such a row settles as `waiting` ("No local conversational model is available; this mode does not escalate to a metered API") unless a conversational capacity is later attached; it never spends money and never auto-remediates. The prompt is an ordinary `prompt_runs` record with `$0` metadata, not a new execution engine.

This increment was verified at the service/DB layer only: it does not start a scheduler, does not invoke a model, and does not add an HTTP route.

## 6. Budget / stop accounting details

- `maxCorrectionCycles` counts **every** `prompt_runs` row for the run created by this executor (via `json_extract(metadata_json,'$.autopilot.runId')`), across `queued|waiting|running|completed|failed|blocked|cancelled`. A cancelled or failed (after queueing) prompt therefore still consumes a cycle; a rolled-back failure does not.
- `maxDurationMinutes` deadline is computed from `autopilot_runs.created_at` + the run's validated config (or default 60 when absent). It blocks **new** queueing only.
- `maxSteps` caps queue/preview decisions in **one** invocation; failed/duplicate attempts do not consume it. Effective limit = `min(maxSteps ?? remaining, remaining)`.
- `dryRun: true` counts previews toward both projected cycle budget and `maxSteps` but never persists anything.
- `stopRun(id, { reason })` (existing signature) now runs, atomically with the status update: queued/waiting autopilot prompts → `status='cancelled'`, `cancel_requested=1`, `cancel_reason`, `completed_at`, lease fields cleared; running ones → `cancel_requested=1`, `cancel_reason` (existing scheduler monitor aborts them). Each prompt gets one idempotent `autopilot.step_cancelled` audit (`apx_cancel_<promptId>`, `INSERT OR IGNORE`, outcome `cancelled` or `cancel_requested`). Subsequent `executePlan` calls return `run_stopped` skips for every authorized gap. Calls on runs without autopilot prompts behave exactly as before.
- No other files/schedulers were modified; prompt cancellation reuses the same columns the runtime/scheduler already honour.

## 7. Audit model (existing `audit_events` table, no migration)

| Row | action / id | Payload |
| --- | --- | --- |
| run record | `autopilot.execution` / `apx_<uuid12>` | the full execution record from §2 (`ts = finishedAt`, `user_id = authorizedBy`, `project_id`) — status `completed` (no failures), `partial` (failures plus at least one queued/previewed), `failed` (all attempted queueing failed) |
| queued step | `autopilot.step_queued` / **`apx_step_<gapId>`** (idempotency key) | `outcome:'queued'`, executionId, autopilotRunId, gapId/gapType/severity, sourceType/sourceId/requirementKey, promptId, promptStatus:'queued', promptMode:'plan', maxSpendUsd:0, `evidence` (gap evidence snapshot), reasonCode:'queued_for_plan', reason, authorizedBy, queuedAt |
| failed step | `autopilot.step_failed` / `apx_fail_<uuid12>` | outcome:'failed', same gap context, promptId:null, evidence snapshot, reasonCode:'queue_failed', error (≤500 chars), failedAt; written after the failed transaction rolls back, so the gap stays retryable |
| stop | `autopilot.step_cancelled` / `apx_cancel_<promptId>` | outcome:'cancelled' or 'cancel_requested', autopilotRunId, promptId, promptStatusBefore, reason, stoppedReason, cancelledAt — inserted `OR IGNORE` so repeated stops do not duplicate |

`listExecutions({ runId, limit })` and `listSteps({ runId, gapId, outcome, limit })` read these rows newest-first (`ts DESC, rowid DESC`), keep parsed payloads, and add `id`, `ts`, `userId`. Defaults: 20 executions / 100 steps; max 100 / 500. `listExecutions` filters by `payload.autopilotRunId`; `listSteps` by `payload.autopilotRunId`, `payload.gapId`, `payload.outcome`.

## 8. API / UI wiring still needed (out of this worker's scope: `app.js`, `v3-client.js`, shared docs)

1. `apps/local-runtime/src/app.js`: the existing `autopilot` instance already exposes the new methods (no constructor change required).
2. Suggested routes:
   - `POST /api/v1/autopilot/runs/:id/execute` — body `{ authorizedGapIds, maxSteps?, dryRun?, projectId? }`; **set `authorizedBy: bootstrap.owner.id` server-side** (never trust a body-supplied actor id). Return `201`/`200` with the execution record; validation errors via the existing `productError` (400), unknown run 404.
   - `GET /api/v1/autopilot/runs/:id/executions?limit=` → `{ executions: autopilot.listExecutions({ runId, limit }) }`.
   - `GET /api/v1/autopilot/runs/:id/steps?gapId=&outcome=&limit=` → `{ steps: autopilot.listSteps({ runId, gapId, outcome, limit }) }`.
3. UI (`v3-client.js` Prompt Autopilot view): per run, render open gaps with checkboxes; an "Queue corrective plans…" modal that requires selecting ≥1 gap, shows severity + evidence, a `Dry run preview` button (decisions/reason codes), numeric `maxSteps` (0–10) and the run's cycle/duration budget, then calls the execute route and refreshes; display `listExecutions`/`listSteps` (queued prompts, failures, cancellations) and link each gap's `correctivePromptId` to the existing prompt view. Never show "execute/auto-fix/remediate" language; the queued records are read-only plan prompts. Show honest waiting state if the prompt settles as `waiting` without a local conversational model.
4. Optional follow-up: a dedicated scheduled correction loop / verification-after-correction policy, per-run settings storage, and an `audit_events(action, ts)` index or dedicated execution table if volume grows.

## 9. Limits

- No new migration, no new queue/table, no `prompt_runs` schema change; provenance lives in existing JSON metadata + audit events (queries use `json_extract`, local-scale in-memory filtering).
- Queueing does **not** mark gaps corrected/verified and does not change run status (canonical evidence still flows through `updateGap`; a linked corrective prompt is required for `corrected`, evidence for `verified`).
- One autopilot corrective prompt per gap for its lifetime: idempotency is by gap id, including after cancellation; delete/manual re-queue is an owner action outside this service. Cancelled/failed-after-queue prompts still consume a cycle.
- No automatic re-analysis/re-planning, no improvement measurement (`requiredImprovementPercent`), no repeated-failure escalation (`repeatedFailureThreshold`), no spend (funds cannot be authorized at all: `maxSpendUsd` must be `0`), no provider invocation, no auto-remediation.
- `maxDurationMinutes` does not retire prompts already queued; `stopRun` cancels queued/waiting prompts and flags running ones, relying on the existing scheduler monitor to abort a running one.
- Owner authorization is user/role data only (`users.role = 'org_owner'` or `org_members.org_role = 'org_owner'`, active, same tenant); no per-call approval record beyond the execution audit row.
- Evidence: service-layer unit/integration tests only; no browser/UI evidence, no HTTP route exists for this capability yet, no real scheduler run of a queued prompt in this increment.

## 10. Verification

Run from the worktree root (branch `swarm/autopilot`):

```bash
node --test packages/shall-product/test/autopilot.test.js
node --test packages/shall-product/test/*.test.js
node --test apps/local-runtime/test/v5-autopilot-api.test.js apps/local-runtime/test/app.test.js
```

- `packages/shall-product/test/autopilot.test.js`: **7/7 pass** — 2 existing tests unchanged + 5 new tests: authorization gates reject missing/unknown/non-owner/foreign-tenant/suspended actor, empty/foreign gap list, wrong explicit project, non-zero `maxSpendUsd`, bad `maxSteps`/`dryRun` before any write; owner-authorized queueing creates bounded `queued`/`plan` prompts with evidence text + metadata, gap links, audit rows, idempotent rerun (`already_queued`), and linked-prompt `corrected` → evidence-gated `verified`; `dryRun` previews with zero writes and `maxSteps` (0/1/default) bounds one invocation while preserving cycle budget; zero-cycle, duration, verified/dismissed-gap and stopped-run gates, stop-run cancels queued prompts / flags running ones and writes cancellation audit; a forced prompt-insert failure rolls back, audits `autopilot.step_failed` / `partial` run, retries successfully and stays idempotent thereafter.
- `packages/shall-product/test/*.test.js`: **120/120 pass**.
- `apps/local-runtime/test/v5-autopilot-api.test.js` + `apps/local-runtime/test/app.test.js`: **20/20 pass** (existing Autopilot HTTP behaviour and app/readiness tests preserved).

**Limits of this evidence:** service-layer tests only; no browser/UI or HTTP route evidence for `executePlan`; no live scheduler/model invocation; no claims about real provider spend or external delivery.
