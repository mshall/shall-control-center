// V7 B1 — owner approval binding for an explicit schedule manual run-now and
// for one already-queued grid-created run (S-01).
//
// The schedule executor's existing approval store (the generic `approvals`
// table owned by ApprovalService) has no consumed state and no schedule scope:
// the `approvals.status` CHECK does not allow a `consumed` value and the w58
// approval-scope whitelist has no `schedule` resource type. This module reuses
// the existing store EXACTLY without a migration or a new authz scope:
//
//   * the approval request is created through ApprovalService.request with
//     `kind = 'schedule.run_now'`, `scope = 'project'` and `scope_id` = the
//     schedule's own project (an already-authorized w58 approval target);
//   * the approval's payload is a canonical plan digest: schedule id, owner,
//     tenant, workspace, project, action safety, revision and sha256 hashes of
//     the exact prompt text/title the executor would materialize. The plan
//     contains no raw instructions or title.
//   * consumption is recorded in the schedule's own append-only
//     `schedule_events` ledger (and mirrored into `audit_events`) with a
//     deterministic primary key derived from the approval id. The PK makes a
//     second consumption of the same approval impossible; the row is inserted
//     in the same BEGIN IMMEDIATE transaction as the occurrence/run.
//
// No function here writes by itself. The ScheduleService does the transactional
// writes; ScheduleExecutor and the delivery projection only read.
//
// S-01 (grid per-run approval) reuses the SAME approval store, kind, scope and
// consumed-marker ledger with a run-bound payload (`mode:'grid_run'`, v2). The
// owner requests approval for one specific queued run; the existing owner-only
// approval decide route is unchanged; the executor consumes that approval into
// the deterministic `sevt_srac_<approvalId>` marker in the SAME BEGIN IMMEDIATE
// transaction that claims the run and materializes the prompt. The v2 payload
// pins the exact schedule snapshot AND the exact run/occurrence/attempt, so an
// approval for one run cannot authorize another run, schedule, revision or
// action safety class.
import { createHash } from 'node:crypto';

export const SCHEDULE_RUN_APPROVAL_KIND = 'schedule.run_now';
export const SCHEDULE_RUN_APPROVAL_SCOPE = 'project';
export const SCHEDULE_RUN_APPROVAL_VERSION = 1;
export const SCHEDULE_RUN_APPROVAL_DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;
export const SCHEDULE_RUN_APPROVAL_MIN_TTL_MS = 60 * 1000;
export const SCHEDULE_RUN_APPROVAL_MAX_TTL_MS = 24 * 60 * 60 * 1000;
export const SCHEDULE_RUN_APPROVAL_CONSUMED_EVENT = 'run_now_approval_consumed';
export const SCHEDULE_RUN_APPROVAL_REQUESTED_EVENT = 'run_now_approval_requested';
export const SCHEDULE_RUN_APPROVAL_MARKER_PREFIX = 'sevt_srac_';
export const SCHEDULE_GRID_RUN_APPROVAL_VERSION = 2;
export const SCHEDULE_GRID_RUN_APPROVAL_MODE = 'grid_run';
export const SCHEDULE_GRID_RUN_APPROVAL_REQUESTED_EVENT = 'grid_run_approval_requested';
export const SCHEDULE_GRID_RUN_APPROVAL_REVOKED_EVENT = 'run_approval_revoked';

const APPROVAL_ID_RE = /^ap_[0-9a-f]{16}$/;
const sha256 = (value) => createHash('sha256').update(value).digest('hex');

export function isScheduleRunApprovalId(value) {
  return typeof value === 'string' && APPROVAL_ID_RE.test(value);
}

/** Deterministic PRIMARY KEY for the one-and-only consumption ledger row. */
export function scheduleRunApprovalMarkerId(approvalId) {
  if (!isScheduleRunApprovalId(approvalId)) return null;
  return `${SCHEDULE_RUN_APPROVAL_MARKER_PREFIX}${approvalId}`;
}

/**
 * The exact text ScheduleExecutor would materialize from a schedule row.
 * Mirrors buildSchedulePromptText in apps/local-runtime/src/scheduleExecutor.js
 * (kept here so the digest can be computed without importing the runtime).
 */
function scheduleApprovalPromptText(schedule) {
  const instructions = typeof schedule?.instructions === 'string' ? schedule.instructions.trim() : '';
  if (instructions) return instructions;
  return typeof schedule?.title === 'string' ? schedule.title.trim() : '';
}

/**
 * Canonical, content-free approval payload for one schedule snapshot. Every
 * field is bound into the ApprovalService payload_hash: changing the schedule
 * (any update bumps revision), its owner/tenant/workspace/project, the action
 * class, or the exact prompt text invalidates the old approval.
 */
export function scheduleRunApprovalPayload(schedule) {
  const title = typeof schedule?.title === 'string' ? schedule.title.trim() : '';
  return {
    v: SCHEDULE_RUN_APPROVAL_VERSION,
    action: SCHEDULE_RUN_APPROVAL_KIND,
    scheduleId: schedule?.id ?? null,
    ownerUserId: schedule?.owner_user_id ?? null,
    tenantId: schedule?.tenant_id ?? null,
    workspaceId: schedule?.workspace_id ?? null,
    projectId: schedule?.project_id ?? null,
    actionSafety: schedule?.action_safety ?? null,
    revision: schedule?.revision ?? null,
    promptSha256: sha256(scheduleApprovalPromptText(schedule)),
    titleSha256: sha256(title),
  };
}

export function scheduleRunApprovalPayloadHash(schedule) {
  return sha256(JSON.stringify(scheduleRunApprovalPayload(schedule)));
}

/** Request plan to hand to the approval store (scope=project, kind=schedule.run_now). */
export function scheduleRunApprovalPlan(schedule) {
  return {
    kind: SCHEDULE_RUN_APPROVAL_KIND,
    scope: SCHEDULE_RUN_APPROVAL_SCOPE,
    scopeId: schedule?.project_id ?? null,
    payload: scheduleRunApprovalPayload(schedule),
    payloadHash: scheduleRunApprovalPayloadHash(schedule),
  };
}

/**
 * Canonical, content-free payload for ONE already-queued grid-created run.
 *
 * It deliberately uses the same kind (`schedule.run_now`) so the existing
 * owner-only decide rule in missionControlUseCases.decideApproval applies
 * unchanged to grid approvals: only the schedule owner who requested the row
 * may decide it. `mode` + `v:2` separate it from the v1 manual run-now payload
 * (whose hash does not contain any run identity), so a manual approval can
 * never authorize a grid run and vice versa.
 *
 * Every field is bound into the ApprovalService payload_hash: schedule id,
 * exact run id, occurrence id, attempt, owner/tenant/workspace/project, action
 * safety class, schedule revision, and sha256 hashes of the exact prompt text
 * and title the executor would materialize. Any change to a material schedule
 * parameter bumps revision; any attempt to reuse the approval for another run
 * changes runId/occurrenceId/attempt. No raw instructions or title are stored.
 */
export function scheduleGridRunApprovalPayload(schedule, run) {
  const title = typeof schedule?.title === 'string' ? schedule.title.trim() : '';
  return {
    v: SCHEDULE_GRID_RUN_APPROVAL_VERSION,
    action: SCHEDULE_RUN_APPROVAL_KIND,
    mode: SCHEDULE_GRID_RUN_APPROVAL_MODE,
    scheduleId: schedule?.id ?? null,
    runId: run?.id ?? null,
    occurrenceId: run?.occurrence_id ?? null,
    attempt: run?.attempt ?? null,
    ownerUserId: schedule?.owner_user_id ?? null,
    tenantId: schedule?.tenant_id ?? null,
    workspaceId: schedule?.workspace_id ?? null,
    projectId: schedule?.project_id ?? null,
    actionSafety: schedule?.action_safety ?? null,
    revision: schedule?.revision ?? null,
    promptSha256: sha256(scheduleApprovalPromptText(schedule)),
    titleSha256: sha256(title),
  };
}

export function scheduleGridRunApprovalPayloadHash(schedule, run) {
  return sha256(JSON.stringify(scheduleGridRunApprovalPayload(schedule, run)));
}

/** Request plan for ONE queued grid run (same kind/scope as the manual plan). */
export function scheduleGridRunApprovalPlan(schedule, run) {
  return {
    kind: SCHEDULE_RUN_APPROVAL_KIND,
    scope: SCHEDULE_RUN_APPROVAL_SCOPE,
    scopeId: schedule?.project_id ?? null,
    payload: scheduleGridRunApprovalPayload(schedule, run),
    payloadHash: scheduleGridRunApprovalPayloadHash(schedule, run),
  };
}

/**
 * Validate one approval row against the CURRENT schedule snapshot AND the
 * exact queued run. Returns null when it authorizes precisely this run,
 * otherwise a fixed `{ code, message }` refusal. Pure; nowMs is the injected
 * clock. Expiry is enforced here (claim time) and by the consumed-state reader.
 */
export function scheduleGridRunApprovalRefusal(approval, schedule, run, nowMs) {
  const invalid = () => ({
    code: 'schedules/approval-invalid',
    message: 'the approval is not a valid owner approval for this queued run',
  });
  if (!approval) return invalid();
  if (approval.kind !== SCHEDULE_RUN_APPROVAL_KIND) return invalid();
  if (approval.scope !== SCHEDULE_RUN_APPROVAL_SCOPE) return invalid();
  if (!schedule?.id || !schedule?.project_id || !run?.id) return invalid();
  if (run.schedule_id !== schedule.id) return invalid();
  if (approval.scope_id !== schedule.project_id) return invalid();
  if (approval.requested_by !== schedule.owner_user_id) return invalid();
  const expiresMs = typeof approval.expires_at === 'string' ? Date.parse(approval.expires_at) : NaN;
  if (approval.status === 'expired' || !Number.isFinite(expiresMs) || expiresMs <= nowMs) {
    return { code: 'schedules/approval-expired', message: 'the approval has expired' };
  }
  if (approval.status !== 'approved') return invalid();
  if (approval.decided_by !== schedule.owner_user_id) return invalid();
  if (approval.payload_hash !== scheduleGridRunApprovalPayloadHash(schedule, run)) {
    return {
      code: 'schedules/approval-plan-mismatch',
      message: 'the approval plan no longer matches this queued run and schedule snapshot',
    };
  }
  return null;
}

/**
 * Validate one approval row against the CURRENT schedule snapshot.
 * Returns null when it may authorize exactly this run-now, otherwise a fixed
 * `{ code, message }` refusal. Pure; nowMs is the ScheduleService's injected
 * clock. The same expiry rule is re-applied at claim and by the delivery
 * projection through scheduleRunApprovalConsumedState (w742 F1).
 */
export function scheduleRunApprovalRefusal(approval, schedule, nowMs) {
  const invalid = () => ({
    code: 'schedules/approval-invalid',
    message: 'the approval is not a valid owner approval for this schedule run-now',
  });
  if (!approval) return invalid();
  if (approval.kind !== SCHEDULE_RUN_APPROVAL_KIND) return invalid();
  if (approval.scope !== SCHEDULE_RUN_APPROVAL_SCOPE) return invalid();
  if (!schedule?.project_id || approval.scope_id !== schedule.project_id) return invalid();
  if (approval.requested_by !== schedule.owner_user_id) return invalid();
  const expiresMs = typeof approval.expires_at === 'string' ? Date.parse(approval.expires_at) : NaN;
  if (approval.status === 'expired' || !Number.isFinite(expiresMs) || expiresMs <= nowMs) {
    return { code: 'schedules/approval-expired', message: 'the approval has expired' };
  }
  if (approval.status !== 'approved') return invalid();
  if (approval.decided_by !== schedule.owner_user_id) return invalid();
  if (approval.payload_hash !== scheduleRunApprovalPayloadHash(schedule)) {
    return {
      code: 'schedules/approval-plan-mismatch',
      message: 'the approval plan no longer matches this schedule snapshot',
    };
  }
  return null;
}

/**
 * Read-only: is the queued run covered by exactly one consumed owner approval
 * whose plan still matches the CURRENT schedule snapshot AND whose expires_at
 * is strictly after `nowMs`?
 *
 * The consumption row is `schedule_events(type='run_now_approval_consumed')`
 * for this run. It is created only by ScheduleService.runNow inside the same
 * transaction as the queued run; a missing/mismatched marker means the run is
 * NOT approved. Expiry is re-checked here on every read (w742 F1): a consumed
 * approval that has expired is no longer authorization, so the delivery
 * projection stops counting it as settled and the executor cancels the queued
 * run without materializing a prompt. `nowMs` is required so no caller can opt
 * out of the expiry check by omission.
 *
 * Never writes; returns {valid:false, reason} on any inconsistency.
 */
export function scheduleRunApprovalConsumedState(db, run, schedule, nowMs) {
  const no = (reason) => ({ valid: false, reason });
  if (!Number.isFinite(nowMs)) return no('clock-missing');
  if (!run || !schedule) return no('missing-run-or-schedule');
  if (!run.id || run.schedule_id !== schedule.id) return no('run-schedule-mismatch');
  let marker;
  try {
    marker = db.prepare(`SELECT id, schedule_id, occurrence_id, run_id, actor_user_id, detail_json, created_at
      FROM schedule_events WHERE run_id = ? AND type = ? ORDER BY rowid ASC LIMIT 1`)
      .get(run.id, SCHEDULE_RUN_APPROVAL_CONSUMED_EVENT);
  } catch { return no('ledger-unreadable'); }
  if (!marker) return no('not-consumed');
  if (marker.schedule_id !== schedule.id || marker.occurrence_id !== run.occurrence_id) return no('marker-mismatch');
  let detail;
  try { detail = JSON.parse(marker.detail_json ?? '{}'); } catch { return no('marker-invalid'); }
  if (!detail || typeof detail !== 'object') return no('marker-invalid');
  if (detail.scheduleId !== schedule.id || detail.occurrenceId !== run.occurrence_id || detail.runId !== run.id) {
    return no('marker-detail-mismatch');
  }
  // Manual run-now markers (written before S-01) carry no `mode`; S-01 grid
  // per-run markers MUST say `mode:'grid_run'` and additionally pin the attempt.
  let gridMode = false;
  if (detail.mode !== undefined && detail.mode !== null) {
    if (detail.mode === SCHEDULE_GRID_RUN_APPROVAL_MODE) gridMode = true;
    else if (detail.mode !== 'manual') return no('marker-invalid');
  }
  if (gridMode && detail.attempt !== run.attempt) return no('marker-detail-mismatch');
  const approvalId = detail.approvalId;
  if (!isScheduleRunApprovalId(approvalId)) return no('marker-invalid');
  if (marker.id !== scheduleRunApprovalMarkerId(approvalId)) return no('marker-id-mismatch');
  const approval = db.prepare('SELECT * FROM approvals WHERE id = ?').get(approvalId);
  if (!approval) return no('approval-missing');
  if (approval.kind !== SCHEDULE_RUN_APPROVAL_KIND || approval.scope !== SCHEDULE_RUN_APPROVAL_SCOPE
    || approval.scope_id !== schedule.project_id) return no('approval-target-mismatch');
  if (approval.requested_by !== schedule.owner_user_id || approval.decided_by !== schedule.owner_user_id) {
    return no('approval-owner-mismatch');
  }
  const expiresMs = typeof approval.expires_at === 'string' ? Date.parse(approval.expires_at) : NaN;
  if (approval.status === 'expired' || !Number.isFinite(expiresMs) || expiresMs <= nowMs) {
    return no('approval-expired');
  }
  if (approval.status !== 'approved') return no('approval-not-approved');
  const payloadHash = gridMode
    ? scheduleGridRunApprovalPayloadHash(schedule, run)
    : scheduleRunApprovalPayloadHash(schedule);
  if (approval.payload_hash !== payloadHash) return no('plan-mismatch');
  if (detail.approvalPayloadHash !== payloadHash) return no('marker-hash-mismatch');
  if (detail.revision !== schedule.revision) return no('revision-mismatch');
  return {
    valid: true, approvalId, approvalPayloadHash: payloadHash,
    mode: gridMode ? SCHEDULE_GRID_RUN_APPROVAL_MODE : 'manual',
  };
}

// ---------------------------------------------------------------------------
// S-01 — grid-created run per-run approval: read-only lookups used by
// ScheduleService.delivery, ScheduleService.consumeQueuedRunApproval and
// ScheduleExecutor. None of these functions writes or approves anything.
// ---------------------------------------------------------------------------

/**
 * The registered, currently-live owner approval for ONE queued grid run, or
 * null. Registration means a `grid_run_approval_requested` schedule_events row
 * for this exact run (run_id + occurrence_id + attempt) created by
 * ScheduleService.requestQueuedRunApproval; a bare `approvals` row is never
 * sufficient. The approval must still be `approved` by the schedule owner for
 * the CURRENT schedule snapshot and run identity and unexpired at `nowMs`.
 * Read-only.
 */
export function scheduleGridRunApprovalLiveApproval(db, run, schedule, nowMs) {
  if (!Number.isFinite(nowMs) || !run?.id || !schedule?.id) return null;
  if (run.schedule_id !== schedule.id || Number(run.requires_approval) !== 1) return null;
  let events;
  try {
    events = db.prepare(`SELECT id, detail_json FROM schedule_events
      WHERE run_id = ? AND schedule_id = ? AND type = ? ORDER BY rowid DESC LIMIT 32`)
      .all(run.id, schedule.id, SCHEDULE_GRID_RUN_APPROVAL_REQUESTED_EVENT);
  } catch { return null; }
  if (events.length === 0) return null;
  const expectedHash = scheduleGridRunApprovalPayloadHash(schedule, run);
  for (const event of events) {
    let detail;
    try { detail = JSON.parse(event.detail_json ?? '{}'); } catch { continue; }
    if (!detail || typeof detail !== 'object') continue;
    if (detail.mode !== SCHEDULE_GRID_RUN_APPROVAL_MODE) continue;
    if (detail.runId !== run.id || detail.occurrenceId !== run.occurrence_id || detail.attempt !== run.attempt) continue;
    if (detail.revision !== schedule.revision) continue;
    if (detail.approvalPayloadHash !== expectedHash) continue;
    const approvalId = detail.approvalId;
    if (!isScheduleRunApprovalId(approvalId)) continue;
    let approval;
    try { approval = db.prepare('SELECT * FROM approvals WHERE id = ?').get(approvalId); } catch { return null; }
    if (!approval || approval.payload_hash !== expectedHash) continue;
    if (scheduleGridRunApprovalRefusal(approval, schedule, run, nowMs) !== null) continue;
    return { approval, approvalId, approvalPayloadHash: expectedHash, eventId: event.id };
  }
  return null;
}

/**
 * Outstanding (pending or live approved) approval REQUEST for this exact run
 * and current plan, used only to make requestQueuedRunApproval idempotent: a
 * repeated owner request returns the same row instead of creating duplicates.
 * Rejected/expired/invalidated requests are not outstanding and a new request
 * may create a fresh pending row. Read-only.
 */
export function scheduleGridRunApprovalOutstandingRequest(db, run, schedule, nowMs) {
  if (!Number.isFinite(nowMs) || !run?.id || !schedule?.id) return null;
  if (run.schedule_id !== schedule.id || Number(run.requires_approval) !== 1) return null;
  let events;
  try {
    events = db.prepare(`SELECT id, detail_json FROM schedule_events
      WHERE run_id = ? AND schedule_id = ? AND type = ? ORDER BY rowid DESC LIMIT 32`)
      .all(run.id, schedule.id, SCHEDULE_GRID_RUN_APPROVAL_REQUESTED_EVENT);
  } catch { return null; }
  if (events.length === 0) return null;
  const expectedHash = scheduleGridRunApprovalPayloadHash(schedule, run);
  for (const event of events) {
    let detail;
    try { detail = JSON.parse(event.detail_json ?? '{}'); } catch { continue; }
    if (!detail || typeof detail !== 'object') continue;
    if (detail.mode !== SCHEDULE_GRID_RUN_APPROVAL_MODE) continue;
    if (detail.runId !== run.id || detail.occurrenceId !== run.occurrence_id || detail.attempt !== run.attempt) continue;
    if (detail.revision !== schedule.revision) continue;
    if (detail.approvalPayloadHash !== expectedHash) continue;
    const approvalId = detail.approvalId;
    if (!isScheduleRunApprovalId(approvalId)) continue;
    let approval;
    try { approval = db.prepare('SELECT * FROM approvals WHERE id = ?').get(approvalId); } catch { return null; }
    if (!approval || approval.payload_hash !== expectedHash) continue;
    if (approval.kind !== SCHEDULE_RUN_APPROVAL_KIND || approval.scope !== SCHEDULE_RUN_APPROVAL_SCOPE) continue;
    if (approval.scope_id !== schedule.project_id || approval.requested_by !== schedule.owner_user_id) continue;
    const expiresMs = typeof approval.expires_at === 'string' ? Date.parse(approval.expires_at) : NaN;
    if (!Number.isFinite(expiresMs) || expiresMs <= nowMs) continue;
    if (approval.status === 'pending') return { approval, approvalPayloadHash: expectedHash };
    if (approval.status === 'approved' && scheduleGridRunApprovalRefusal(approval, schedule, run, nowMs) === null) {
      return { approval, approvalPayloadHash: expectedHash };
    }
  }
  return null;
}

/**
 * Read-only authorization readiness used by the delivery projection:
 *  - a valid consumed marker (manual admission or grid claim), or
 *  - a registered, live owner-approved grid-run approval waiting to be
 *    consumed by the executor claim transaction.
 * Returns the consumed reader's `{valid:false, reason}` when neither holds.
 */
export function scheduleRunApprovalReadiness(db, run, schedule, nowMs) {
  const consumed = scheduleRunApprovalConsumedState(db, run, schedule, nowMs);
  if (consumed.valid) return { ...consumed, consumed: true };
  if (consumed.reason === 'not-consumed' && Number(run?.requires_approval) === 1) {
    const live = scheduleGridRunApprovalLiveApproval(db, run, schedule, nowMs);
    if (live) {
      return {
        valid: true, consumed: false, mode: SCHEDULE_GRID_RUN_APPROVAL_MODE,
        approvalId: live.approvalId, approvalPayloadHash: live.approvalPayloadHash,
      };
    }
  }
  return { ...consumed, consumed: false };
}
