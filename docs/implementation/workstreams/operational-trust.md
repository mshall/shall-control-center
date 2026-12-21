# Operational Trust — explicit owner-enabled repair plans (V5 gap increment)

> **Status:** BUILT + SCOPED_TESTED (service layer only; default-off; not API/UI wired) · **Scope:** `packages/shall-product/src/health.js`, `packages/shall-product/test/health.test.js`, this doc · **As of:** 2026-12-21 (Asia/Dubai) · **Impact:** Medium
>
> Adds an optional repair layer to `HealthService`: plan → preview/confirm → apply → audit → best-effort rollback for stale lease requeues, plus an injected safe backup runner for backup freshness. **Default construction is unchanged (diagnose only). Nothing repairs automatically, in the background, or without an explicit allowlist, a persisted plan, `confirm: true`, and an owner-enabled instance.**

## 1. Gap closed vs. remaining

| | In this increment | Remaining / explicitly out of scope |
| --- | --- | --- |
| Owner enablement | `new HealthService(db, { allowRepairs: true })`; default `false` throws on every plan/apply/rollback call. | No auth/user model in the service. HTTP/UI must enforce owner identity and role; `actor` is a caller-supplied label. |
| Stale lease repair | `requeue_stale_leases` requeues only planned `running` rows whose lease is expired and whose recorded pre-image still matches (compare-and-swap), clearing lease fields, keeping `attempts`/history. Transactional, audited. | No scheduler/worker control, no kill, no reload. Does not prove the old worker is dead (see §9). Cancel-requested rows are skipped. |
| Backup freshness | `refresh_backup` calls an injected `backupRunner` during explicit apply, then requires a fresh `completed` row in `backups`. Failure or an unrecorded backup is reported as failed, never as repaired. | `HealthService` does not create/verify archives or touch files itself; no backup is possible without a host-provided safe runner. No restore. |
| Planning | `planRepair` with mandatory, explicit `actions` allowlist; `dryRun: true` preview writes nothing. Persisted plans expire (default 15 min, configurable 10 s–24 h) and carry a SHA-256 fingerprint. | No background plan creation, no "repair all", no implicit default action. A plan's item list is fixed at planning time; new stale rows are not auto-included. |
| Confirmation | `applyRepair(planId, { confirm: true })` and `rollbackRepair(planId, { confirm: true })`; missing/non-`true` confirm throws before any write. | No approval workflow/action-item integration; no re-authentication token. |
| Audit | Append-only `audit_events` rows under `health.repair_*` (`plan`, `apply`, optional `result`, `rollback`), read via `getRepairStatus` / `listRepairAudit`. No migration. | No off-device shipping, no dedicated table/index, no tamper-evidence beyond a plan fingerprint. |
| Rollback | Single-shot, explicit rollback of executed lease requeues only while the row still matches the post-apply pre-image. Backups are never deleted or overwritten (reported as not reverted). | Not a time machine: if the scheduler claimed/edited the row, rollback skips it. No rollback of backup artifacts. No automatic rollback. |
| Process reload / automatic recovery | None (deliberately). | Supervised process reload and automatic/background recovery remain unimplemented; they need host-level control and were not added here. |

`diagnose()` keeps every existing check, fact, repair suggestion and policy string. One additive field is returned: `repairPolicy: repairCapabilities()` (also available directly as `svc.repairCapabilities()`).

## 2. Service contract (`@shall/shall-product`, existing `export * from './health.js'`)

### 2.1 Construction

```js
import { HealthService, REPAIR_ACTIONS } from '@shall/shall-product';

const svc = new HealthService(db, {
  allowRepairs: false,        // default; true is the explicit owner opt-in
  backupRunner: null,         // null or async (context) => JSON-serializable result
  now: null,                  // optional clock () => Date/ISO-8601 (tests/auditing)
  planTtlMs: 15 * 60 * 1000,  // integer 10_000..86_400_000
});
svc.repairCapabilities();
// { ownerEnabled, allowedActions: ['requeue_stale_leases','refresh_backup'],
//   backupRunnerConfigured, confirmRequired: true, automaticRepairs: false, planTtlMs }
```

`REPAIR_ACTIONS` is exported and frozen. Constructor arguments are validated (booleans, function/null, TTL bounds).

### 2.2 `planRepair({ projectId = null, actions, actor = 'owner', reason = '', dryRun = false } = {})`

- `actions` is **mandatory**, non-empty, unique and drawn only from `REPAIR_ACTIONS`; it is the per-plan owner allowlist. Unknown values (for example `delete_database`, `reload_process`, `restore_backup`) throw `unsupported repair action: …; allowed: …`.
- `projectId` (optional) must exist. It scopes stale-lease candidates to that project. Backup freshness is instance-wide; `projectId` is recorded as audit context only.
- `actor` trimmed 1–120 chars (default `owner`); `reason` trimmed ≤ 1000 chars.
- Integrity gate: `PRAGMA integrity_check` must be `ok`, otherwise the call throws `database integrity check is …; repairs are refused until the database is investigated`.
- `dryRun: true` → `status: 'preview'`, `persisted: false`, `planId: null`, no writes.
- No eligible items (or only skipped candidates) → `status: 'no_op'`, `persisted: false`, `planId: null`, no writes.
- Otherwise persists a plan in `audit_events`, returns `status: 'planned'`, `persisted: true`, `planId: 'hrp_<uuid>'`, `expiresAt`, `fingerprint`, `actions` (normalized to allowlist order), `items`, `skipped`, `summary` (`staleRunningLeases`, `backup`), `projectId`, `actor`, `reason`, `createdAt`, `diagnosedAt`, `version: 1`, `executable: true`.

Item shapes:

| Item `kind` | Fields | Meaning |
| --- | --- | --- |
| `requeue_stale_lease` | `runId, projectId, leaseOwner, leaseExpiresAt, heartbeatAt, attempts, updatedAt` | Exact planned pre-image; apply only touches a row that still matches it. |
| `refresh_backup` | `previousBackupId, previousBackupAt, backupAgeDays, reasonCode` (`backup_missing` / `backup_stale`) | Present only when the latest completed backup is missing or > 7 days old **and** `backupRunner` is configured. |

`skipped` entries expose `kind`, `outcome: 'skipped'`, `reasonCode`, `reason` plus identifiers (`runId`/`projectId` for leases). Plan-level reason codes: `cancel_requested`, `backup_fresh`, `backup_runner_not_configured`. A row with `cancel_requested = 1` is never planned for requeue. The 7-day freshness boundary is identical to `diagnose()` (> 7 days is stale; exactly 7 days is fresh).

### 2.3 `await applyRepair(planId, { confirm = false, actor = null, reason = null } = {})`

Gates before any write (throws; nothing changes): service not owner-enabled, `confirm !== true`, malformed/unknown plan id, plan fingerprint mismatch, plan actions/items not allowlisted, plan already claimed, plan expired, `refresh_backup` planned but no runner configured, database integrity not `ok`, invalid actor/reason. `actor`/`reason` default to the plan's values.

Lease items are re-evaluated inside `BEGIN IMMEDIATE` against live data (existence, project, `status='running'`, `cancel_requested=0`, expired lease, full pre-image equality) and updated with a compare-and-swap `UPDATE`. Skipped rows are never overwritten. Reason codes: `run_not_found`, `project_changed`, `status_changed`, `cancel_requested`, `lease_not_expired`, `row_changed_since_plan`, `concurrent_change`. A successful requeue sets `status='queued'`, clears `lease_owner`, `lease_expires_at`, `heartbeat_at`, sets `updated_at`, and leaves `attempts`, `started_at`, `prompt_text`, `output_text`, `error`, `completed_at` untouched. No rows are deleted.

Return shape (also stored in audit; for backup plans this is the `health.repair_result` payload):

```js
{
  planId, applyId: 'hra_<planId>',
  status: 'completed' | 'partial' | 'failed' | 'no_changes',
  complete: true,
  startedAt, finishedAt, actor, reason, projectId,
  counts: { planned, executed, skipped, failed, pending },
  outcomes: [
    // requeue_stale_lease executed
    { kind, runId, projectId, outcome: 'executed',
      before: { status, leaseOwner, leaseExpiresAt, heartbeatAt, attempts, updatedAt },
      after:  { status: 'queued', leaseOwner: null, leaseExpiresAt: null, heartbeatAt: null, attempts, updatedAt } },
    // skipped
    { kind, runId, projectId, outcome: 'skipped', reasonCode, reason },
    // refresh_backup
    { kind: 'refresh_backup', previousBackupId, previousBackupAt, backupAgeDays, reasonCode,
      outcome: 'executed' | 'failed', result?, error?, backupAfter?: { id, ts } },
  ],
  rollbackAvailable,            // true only when at least one lease requeue executed
  backupFreshAfter,             // null for lease-only apply; boolean after a backup plan
  latestBackupAfter,            // { id, ts } | null
}
```

`status: 'in_progress'` appears only in the stored `health.repair_apply` claim (observable through `getRepairStatus`) while a backup runner is executing; `applyRepair` itself resolves with the final result. Status semantics: `completed` = all planned items executed; `partial` = at least one executed and at least one skipped/failed; `failed` = none executed and at least one failed; `no_changes` = nothing executable changed (all skipped or nothing to do).

**Backup execution is two-phase.** For a plan containing `refresh_backup`, the apply claim event is committed with `status: 'in_progress'`, `complete: false` in the same transaction as the lease requeues, before awaiting the runner. After the runner resolves, the service reads the latest `completed` backup row: the item becomes `executed` only if a fresh backup is recorded, otherwise `failed` with `backup_not_fresh_after_runner`. The final `health.repair_result` event is then inserted. Runner exceptions become `failed` with `backup_runner_failed` and a bounded error string (≤ 500 chars). Runner result JSON is stored bounded (≤ 4000 chars, otherwise a truncated preview); it must not contain secrets.

`backupRunner(context)` receives a frozen object `{ planId, applyId, actor, reason, projectId, previousBackupId, previousBackupAt, backupAgeDays, reasonCode, trigger: 'owner_explicit_repair' }`. It is called once per planned backup item (at most one in plans created by this service). It must use a safe, owner-approved backup method and return a JSON-serializable summary; returning does not by itself count as success — a fresh completed `backups` row must exist.

### 2.4 `rollbackRepair(planId, { confirm = false, actor = null, reason = null } = {})` (synchronous)

Gates: owner-enabled, `confirm: true`, plan exists/integrity/allowlist, an apply exists, a completed/in-progress-free final outcome exists (`complete: true` or a result event), no earlier rollback. Rollback does **not** re-check the plan TTL and does not call the integrity gate (it only reverts the service's own recorded changes with CAS).

For each executed lease outcome it requires the row to still be `queued`, `cancel_requested=0`, all lease fields/null values equal to the recorded `after`, same `attempts` and `updated_at`. If so it restores `status='running'` and the recorded `lease_owner`, `lease_expires_at`, `heartbeat_at`, sets `updated_at` to the rollback time, and leaves everything else untouched. Skips (`reasonCode`): `run_not_found`, `row_changed_since_apply`, `concurrent_change` (newer state is never overwritten). Executed backup items are reported with `outcome: 'skipped'`, `reasonCode: 'backup_rollback_not_supported'`; backup rows/files are never deleted or overwritten. Non-executed items are not part of rollback outcomes.

Returns (also stored in `health.repair_rollback`):

```js
{ planId, rollbackId: 'hrb_<planId>', actor, reason, rolledBackAt, status, counts, outcomes }
// status: 'completed' | 'partial' | 'no_changes'
// counts: { planned, rolledBack, skipped, failed }  (planned = rollback outcomes considered)
// lease rolled_back outcome: { kind, runId, projectId, outcome: 'rolled_back', restored: { status:'running', leaseOwner, leaseExpiresAt, heartbeatAt, attempts, updatedAt } }
// backup: { kind:'refresh_backup', outcome:'skipped', reasonCode:'backup_rollback_not_supported', reason }
```

A mixed plan whose backup succeeded therefore rolls back to `partial` (lease restored, backup retained). Backup-only rollback is `no_changes`. A lease whose rollback is skipped for newer state yields `no_changes`. Rollback is single-shot per plan; after it, the plan still cannot be re-applied.

### 2.5 Read methods

- `getRepairStatus(planId)` → `{ planId, state, expired, plan, apply, result, rollback, outcome, audit }`, where `outcome = result ?? apply`. `state`: `planned`, `expired`, `in_progress`, `completed`, `partial`, `failed`, `no_changes`, `rolled_back` (rollback completed), `rolled_back_partial` (rollback partial), `rollback_no_changes`. `expired` is true only when no apply exists and the TTL has passed. Fingerprint is re-verified on every read.
- `listRepairAudit({ projectId = null, limit = 50 } = {})` → newest-first array of `{ auditId, ts, projectId, action, payload }` for `health.repair_*` events. `limit` 1–200. Works on a default (read-only) instance too.

## 3. Audit persistence (no migration)

All records live in the existing `audit_events` table; `project_id` is the plan's project scope (nullable for global plans).

| Phase | `action` | `id` | When written |
| --- | --- | --- | --- |
| Plan | `health.repair_plan` | `hrp_<uuid>` | When an executable plan is persisted (`dryRun`/no-op write nothing). Payload includes `fingerprint` (SHA-256 over key-sorted JSON of the rest of the payload). |
| Apply claim | `health.repair_apply` | `hra_<planId>` | Inside the lease-write transaction, before any runner call. Lease-only plans store the final result here with `complete: true`; backup plans store `status: 'in_progress'`, `complete: false`, planned backup outcome `pending`. |
| Result | `health.repair_result` | `hrx_<planId>` | After backup runner completion + freshness post-check (only for plans containing `refresh_backup`). `complete: true`, final status/counts/outcomes, `backupFreshAfter`, `latestBackupAfter`. |
| Rollback | `health.repair_rollback` | `hrb_<planId>` | Inside the rollback transaction (even when all items are skipped as `no_changes`). |

Primary-key ids make apply/rollback single-shot (duplicate apply/rollback is refused before writing). No `action_items`, notification or other business row is created. No schema change.

## 4. Suggested HTTP wiring (handoff — not implemented in this increment)

The runtime currently constructs `new HealthService(db)` in `apps/local-runtime/src/app.js`; that remains diagnose-only. `/api/v1/health/diagnose` now also returns `repairPolicy`.

| Method / path | Body / query | Service call | Notes |
| --- | --- | --- | --- |
| GET `/api/v1/health/diagnose?projectId=` | — | `health.diagnose(...)` | Existing. Inspect `repairPolicy.ownerEnabled` before showing repair controls. |
| POST `/api/v1/health/repairs/plan` | `{ projectId?, actions: ['requeue_stale_leases' \| 'refresh_backup'], actor?, reason?, dryRun? }` | `health.planRepair(body)` | 200 with plan. Validation/integrity refusals → 400; unknown project → 404. `dryRun: true`/no-op write nothing. |
| POST `/api/v1/health/repairs/:planId/apply` | `{ confirm: true, actor?, reason? }` | `await health.applyRepair(planId, body)` | 200 with final result (`status` may be `partial`/`failed`/`no_changes` — return the record, do not hide it). Expired/already-applied/incomplete-claim → 409/400 policy per `productError`; do not auto-retry. |
| POST `/api/v1/health/repairs/:planId/rollback` | `{ confirm: true, actor?, reason? }` | `health.rollbackRepair(planId, body)` | 200 with rollback record (`completed`/`partial`/`no_changes`). Missing apply or duplicate rollback → 409/400. |
| GET `/api/v1/health/repairs/:planId` | — | `health.getRepairStatus(planId)` | Unknown → 404. Integrity failure → 409/400 (never auto-recreate silently). |
| GET `/api/v1/health/repairs?projectId=&limit=` | — | `health.listRepairAudit({ projectId, limit })` | Suggest `{ events }`. Local audit only. |

Wiring requirements:

1. **Keep the default read-only.** Only construct an owner-repair-capable instance when an explicit owner-controlled policy says so (`allowRepairs: true`); do not derive it from unauthenticated request input, and do not enable it just because a flag exists. If owner authentication/authorization is not available on the route, leave it unwired and keep diagnose only. A same-name `actor` in the body must be bound to/overwritten by the authenticated owner identity at the API layer.
2. **Do not call plan/apply/rollback from schedulers, timers, scans, startup hooks or automatic error handlers.** Only explicit owner HTTP requests. No automatic retry on 409/timeouts; a timed-out apply may already have committed its claim — read `getRepairStatus` first.
3. **Backup runner adapter** (only if `/health/repairs` is wired): pass a function that (a) uses an owner-approved safe backup procedure (for example `shall-backup` `createBackup`/`verifyBackup`, with passphrase/out-dir supplied from existing server-side secret/config — never from the request body or audit), (b) records a `backups` row with `status = 'completed'` only after integrity verification, (c) never deletes/overwrites earlier archives, (d) returns a small JSON summary with no passphrase, and (e) rethrows failures so the service records `failed`. The service itself does not touch backup files or the filesystem.
4. **Validation/error mapping**: use the existing `productError` conventions. Service messages are plain `Error`s: `project not found`, `repair plan not found`, `planId must be a repair plan id`, `repair plan integrity check failed; create a new plan`, `repair plan has expired; create a new plan`, `repair plan has already been applied; create a new plan`, `repair plan was already claimed and is incomplete; inspect the audit record before acting`, `explicit confirm: true is required …`, `repairs are disabled; …`, `database integrity check is …; repairs are refused until the database is investigated`. Consider 409 for expired/already-applied/incomplete-claim and 400 for other validation refusals.

## 5. Suggested UI wiring (handoff — not implemented in this increment)

- Show repair controls only when `diagnose.repairPolicy.ownerEnabled === true`. Offer only actions listed in `allowedActions`; show `refresh_backup` as unavailable unless `backupRunnerConfigured === true`.
- Flow: select one or more explicit actions (checkboxes, no preselected blanket "repair all") → optional reason → **Preview plan** (`planRepair({ ..., dryRun: true })` or persisted plan) → show `items`, `skipped`, expiry, risk text → user checks an explicit confirmation ("I have verified the worker/ownership and want to apply these N changes") → `applyRepair(planId, { confirm: true, actor, reason })`.
- For stale leases display the run ids/project, old owner, attempts and the warning that requeue can duplicate execution if an expired worker is still alive. Do not display a green "fixed" state from HTTP 200 alone: render returned `status` and per-item outcomes (`completed` / `partial` / `failed` / `no_changes`).
- Show "Rollback lease changes" only when `rollbackAvailable` is true and the plan is not already rolled back. Rollback needs its own confirmation and explains: (a) it only reverts rows unchanged since apply, (b) a requeued row claimed by the scheduler is skipped, (c) restored rows are running with the old (expired) lease again, so diagnose returns to critical, (d) backup artifacts are retained regardless.
- Handle `in_progress` / incomplete claim by telling the owner to inspect audit/status; never silently re-plan/re-apply. No automatic polling-and-applying, no automatic rollback, no background scheduling.
- Render audit entries from `getRepairStatus`/`listRepairAudit` (timestamps, actor, reason, decision, before/after, errors). HTML-escape all fields and treat runner results as untrusted display data.
- Project scope: pass the current project id for lease plans; label backup freshness as instance-wide.

## 6. Verification evidence

| Command | Result |
| --- | --- |
| `cd packages/shall-product && node --test test/health.test.js` | **15 pass, 0 fail** (2 pre-existing diagnose tests unchanged + 13 new repair tests) |
| `cd packages/shall-product && npm test` | **160 pass, 0 fail** |
| From the worktree root: `node --test apps/local-runtime/test/v5-health-api.test.js` | **1 pass, 0 fail** (existing diagnose HTTP contract unaffected) |

New tests cover: default-off and capability shape; constructor/argument validation; allowlist rejection (`delete_database`), duplicates, unknown project, actor/reason bounds; preview/no-op never writes; project scope + cancel-request exemption; lease apply/audit/rollback end-to-end with untouched live/other-project/queued/completed rows; re-apply/duplicate rollback refusal; changed-row CAS skips (`lease_not_expired`, `row_changed_since_plan`); rollback refusing scheduler-claimed state; expired plan, tampered plan fingerprint and unknown plan; integrity-check refusal; backup refresh success path (runner call, freshness re-check, diagnose ok), exactly-once runner call; backup freshness 7-day boundary; runner failure and runner-success-but-not-recorded; mixed lease+backup apply and partial rollback with backups retained; mixed lease+runner failure with rollback still possible; legacy `updated_at = null` rows; audit listing/filtering/limit.

Evidence labels: **BUILT**, **SCOPED_TESTED** (unit/fixture tests only). **Not MERGED, not API/UI wired, not live-backup-tested.**

## 7. Known limits and non-goals

1. **No process reload, no scheduler/worker restart, no automatic recovery, no background repair or retry.** The service cannot stop a worker or supervise a host process; those remain out of scope.
2. **Lease requeue can duplicate execution.** It mirrors the scheduler's recover-expired semantics only after explicit owner confirmation. A lease can be expired while a paused/partitioned worker still runs; the owner must verify ownership. Requeue does not increment `attempts` (the scheduler does on claim) and does not clear `started_at`/output/error. `cancel_requested = 1` rows are skipped for the scheduler/owner cancellation path.
3. **Plan items are snapshotted.** Rows becoming stale or backups aging after planning are not included; create a new plan. Plans expire (default 15 min) and must be re-planned; expiry is checked at the start of apply. Tampered/foreign plan payloads fail the fingerprint check (this detects drift; it is not a security boundary against DB writers, who can rewrite audit rows).
4. **Rollback is best-effort and single-shot.** It fails closed item-by-item if the row changed (`row_changed_since_apply`) and restores the old expired lease so the stale condition reappears for investigation. It sets `updated_at` to rollback time. It does not revert audit rows, scheduler activity, attempts increments made by a new claim or anything else.
5. **Backup rollback is not supported by design.** Backups are append-only; neither apply nor rollback deletes or overwrites `backups` rows/archives. The service never verifies archive contents; it only checks that a completed row is fresh. The runner is trusted host code and is responsible for safe backup creation and verified recording.
6. **Crash window around the injected runner.** The apply claim is durable before the runner starts, but the runner's side effect is external. If the process crashes/fails after the runner created a backup but before `health.repair_result` is written, the plan stays `in_progress`; retry is refused with "already claimed and is incomplete" and rollback refuses it. Inspect audit and recover manually. This gives an at-most-once apply claim, not exactly-once external backup execution.
7. **Audit only.** No new migration/table; records live in local `audit_events` and are not shipped off-device. `listRepairAudit` scans by action without a dedicated index (local scale). `actor`/`reason` are not authenticated by this service.
8. **`diagnose` remains suggestion-only.** `repairs` entries still carry `execution: 'manual_or_explicit_action'`; no `diagnose` call writes audit events or changes prompt/backup state.
