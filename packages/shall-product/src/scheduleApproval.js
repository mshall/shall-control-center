// V7 B1 — owner approval binding for an explicit schedule manual run-now.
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
  if (!detail || detail.scheduleId !== schedule.id || detail.occurrenceId !== run.occurrence_id || detail.runId !== run.id) {
    return no('marker-detail-mismatch');
  }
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
  const payloadHash = scheduleRunApprovalPayloadHash(schedule);
  if (approval.payload_hash !== payloadHash) return no('plan-mismatch');
  if (detail.approvalPayloadHash !== payloadHash) return no('marker-hash-mismatch');
  if (detail.revision !== schedule.revision) return no('revision-mismatch');
  return { valid: true, approvalId, approvalPayloadHash: payloadHash };
}
