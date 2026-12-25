// V7 D1 (Mission Control / morning report) + C1 (Night Shift runtime wiring).
//
// Additive wiring over the already-merged pure modules:
//   packages/shall-product/src/missionControl.js
//   packages/shall-product/src/nightShift.js
//
// The service is owner-scoped: callers pass the DB-derived instance owner
// user id. It never trusts a caller-supplied owner/actor/tenant. Every query
// for the Mission Control snapshot is filtered to that owner's tenant; the
// pure builder still receives a fail-closed viewer allow-list + authorize
// callback as defence in depth.
//
// Night Shift state lives in one versioned `workforce_settings` row (no
// migration): key 'v7.nightshift.state.v1'. The stored JSON is exactly the
// controller's exportState() envelope (including its sha256 integrity body),
// so a tampered row is rejected with nightshift/invalid-state instead of
// being silently reset. The controller is restored from that row for every
// operation and the latest serialized state is written back after each
// successful mutation. Its synchronous persist hook writes the stopped state
// BEFORE checkpoint signals are appended/returned.
//
// Deliberate limits of this slice (see docs/implementation/workstreams/
// v7-orchestration-wiring.md):
//   - no real executor, provider call, tool call, process kill or scheduler
//     claim is wired: there is NO Night Shift dispatch route;
//   - `tick` only materializes clock-driven expiry / dependency skips, never
//     dispatches work;
//   - no UI, no timer/scheduler, no native notification delivery;
//   - the approvals inbox rows in the legacy `approvals` table store only a
//     payload hash, so operation=kind and expiry/requestedBy are exposed as
//     stored; diff/cost are never invented when absent.

import { hostname as osHostname } from 'node:os';
import {
  buildMissionControl,
  buildMorningReport,
  redactMissionControlData,
  MissionControlError,
} from '../../../packages/shall-product/src/missionControl.js';
import {
  buildMissionControlNotificationPlanProjection,
} from '../../../packages/shall-product/src/missionControlNotificationPlan.js';
import {
  NightShiftController,
  NightShiftError,
} from '../../../packages/shall-product/src/nightShift.js';
import { criterionHash } from '../../../packages/shall-product/src/goals.js';

export const V7_NIGHT_SHIFT_STATE_KEY = 'v7.nightshift.state.v1';
export const V7_ORCHESTRATION_SCHEMA = 'shall.v7Orchestration.v1';
export const V7_ORCHESTRATION_RUNTIME_SCHEMA = 'shall.v7Orchestration.runtime.v1';
export const V7_NIGHT_SHIFT_ACTOR = 'owner';

export class V7OrchestrationError extends Error {
  constructor(code, message, status = 400, details = {}) {
    super(message);
    this.name = 'V7OrchestrationError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export function v7OrchestrationErrorStatus(error) {
  const code = typeof error?.code === 'string' ? error.code : '';
  if (error instanceof V7OrchestrationError || error?.name === 'V7OrchestrationError') {
    return Number.isInteger(error?.status) ? error.status : 500;
  }
  if (error instanceof MissionControlError || error?.name === 'MissionControlError') {
    if (code === 'missionControl/invalid-snapshot') return 500;
    if (code === 'missionControl/missing-authority') return 500;
    return 400;
  }
  if (error instanceof NightShiftError || error?.name === 'NightShiftError') {
    if (code === 'nightshift/invalid-state' || code === 'nightshift/persist-failed') return 503;
    if (code === 'nightshift/actor-not-authorized') return 403;
    if (code === 'nightshift/already-started' || code === 'nightshift/not-started'
      || code === 'nightshift/not-stopped' || code === 'nightshift/preview-mismatch'
      || code === 'nightshift/not-ready' || code === 'nightshift/reconciliation-not-required'
      || code === 'nightshift/invalid-task-state' || code === 'nightshift/approval-digest-mismatch'
      || code === 'nightshift/approval-not-required') return 409;
    return 400;
  }
  return 500;
}

const isPlain = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function parseJsonObject(text) {
  try {
    const value = JSON.parse(text);
    return isPlain(value) ? value : null;
  } catch { return null; }
}

function parseJsonArray(text) {
  try {
    const value = JSON.parse(text);
    return Array.isArray(value) ? value : [];
  } catch { return []; }
}

function toMs(value) {
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number') return value;
  if (typeof value === 'string') return Date.parse(value);
  return NaN;
}

function oneLine(value, max = 400) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (text.length <= max) return text;
  return `${text.slice(0, Math.max(0, max - 1))}…`;
}

function humanize(value) {
  const text = String(value ?? '').replace(/[_.-]+/g, ' ').trim();
  if (!text) return '';
  return text.replace(/\b\w/g, (character) => character.toUpperCase());
}

function mapGoalEventKind(type, detail) {
  const raw = String(type ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (raw === 'revised') {
    const changed = Array.isArray(detail?.changedFields) ? detail.changedFields : [];
    if (changed.includes('acceptanceCriteria') || changed.includes('scope')) return 'criterion_changed';
    return 'updated';
  }
  if (raw === 'state_changed' || raw === 'activated' || raw === 'resumed' || raw === 'paused'
    || raw === 'restored' || raw === 'archived' || raw === 'cancelled') return 'updated';
  return raw;
}

function summarizeGoalEvent(type, detail) {
  const parts = [];
  const push = (value) => {
    if (typeof value === 'string' && value.trim()) parts.push(oneLine(value, 300));
  };
  push(detail?.reason);
  push(detail?.changeSummary);
  push(detail?.note);
  if (Array.isArray(detail?.changedFields) && detail.changedFields.length > 0) {
    push(`changed: ${detail.changedFields.map((field) => String(field)).join(', ')}`);
  }
  if (typeof detail?.fromState === 'string' && typeof detail?.toState === 'string') {
    push(`${detail.fromState} -> ${detail.toState}`);
  }
  if (typeof detail?.criterionId === 'string') push(`criterion ${detail.criterionId}`);
  if (typeof detail?.evidenceId === 'string') push(`evidence ${detail.evidenceId}`);
  if (typeof detail?.scope === 'string' && typeof detail?.decision === 'string') {
    push(`${detail.scope} ${detail.decision}`);
  }
  if (parts.length === 0) push(humanize(type));
  return oneLine(parts.join(' · '), 1000);
}

function parseBooleanQuery(value) {
  if (value === true || value === false) return value;
  if (value === 'true' || value === '1') return true;
  if (value === 'false' || value === '0') return false;
  return value;
}

const MISSION_CONTROL_FILTER_KEYS = Object.freeze([
  'workspaceId', 'workspaceIds', 'workspace', 'workspaces',
  'projectId', 'projectIds', 'project', 'projects',
  'agent', 'agentId', 'agentIds', 'agents',
  'state', 'states', 'priority', 'priorities',
  'from', 'since', 'to', 'until',
  'needsAction', 'needs_action', 'needsMyAction',
]);

/**
 * Build the pure missionControl filter object from an HTTP query object.
 * Only documented filter keys are forwarded; unknown query keys are ignored.
 */
export function missionControlFiltersFromQuery(query) {
  const source = isPlain(query) ? query : {};
  const filters = {};
  for (const key of MISSION_CONTROL_FILTER_KEYS) {
    if (source[key] === undefined) continue;
    if (key === 'needsAction' || key === 'needs_action' || key === 'needsMyAction') {
      filters[key] = parseBooleanQuery(source[key]);
      continue;
    }
    const value = source[key];
    if (Array.isArray(value)) filters[key] = value.map((item) => String(item));
    else if (typeof value === 'string' && value.includes(',')) {
      const parts = value.split(',').map((part) => part.trim()).filter(Boolean);
      filters[key] = parts.length === 0 ? value : parts;
    } else filters[key] = value;
  }
  return filters;
}

export function createV7Orchestration({
  db,
  ownerUserId,
  now = () => Date.now(),
  runtime = null,
  hostReadiness = null,
  timezone = 'UTC',
} = {}) {
  if (!db || typeof db.prepare !== 'function') {
    throw new V7OrchestrationError('v7/invalid-db', 'createV7Orchestration requires the canonical SQLite store', 500);
  }
  if (typeof ownerUserId !== 'string' || !ownerUserId) {
    throw new V7OrchestrationError('v7/orchestration-owner-required', 'an owner user id is required', 500);
  }
  const ownerRow = db.prepare('SELECT id, tenant_id FROM users WHERE id = ?').get(ownerUserId);
  if (!ownerRow) {
    throw new V7OrchestrationError('v7/orchestration-owner-missing', 'the owner user does not exist', 500);
  }
  const ownerTenantId = ownerRow.tenant_id;
  let ownerAccountId = null;
  try { ownerAccountId = db.prepare('SELECT id FROM shall_accounts WHERE user_id = ?').get(ownerUserId)?.id ?? null; }
  catch { ownerAccountId = null; }
  const defaultTimezone = typeof timezone === 'string' && timezone.trim() ? timezone.trim() : 'UTC';

  const clock = () => {
    let ms;
    try { ms = toMs(now()); } catch { ms = NaN; }
    if (!Number.isFinite(ms)) {
      throw new V7OrchestrationError('v7/invalid-clock', 'now must return a Date, ISO string or epoch milliseconds', 500);
    }
    return ms;
  };
  const isoNow = () => new Date(clock()).toISOString();

  // -------------------------------------------------------------------------
  // Owner helpers
  // -------------------------------------------------------------------------

  const goalForPromptRun = (runId) => {
    if (typeof runId !== 'string' || !runId) return null;
    let row = null;
    try {
      row = db.prepare(`SELECT ga.goal_id FROM goal_attachments ga
        JOIN goals g ON g.id = ga.goal_id AND g.tenant_id = ?
        WHERE ga.prompt_run_id = ?
        ORDER BY CASE WHEN ga.detached_at IS NULL THEN 0 ELSE 1 END, ga.rowid ASC LIMIT 1`)
        .get(ownerTenantId, runId);
    } catch { row = null; }
    if (row?.goal_id) return row.goal_id;
    try {
      row = db.prepare(`SELECT ga.goal_id FROM goal_attachments ga
        JOIN goals g ON g.id = ga.goal_id AND g.tenant_id = ?
        WHERE ga.conversation_id IS NOT NULL AND ga.conversation_id = (
          SELECT conversation_id FROM prompt_runs WHERE id = ?
        )
        ORDER BY CASE WHEN ga.detached_at IS NULL THEN 0 ELSE 1 END, ga.rowid ASC LIMIT 1`)
        .get(ownerTenantId, runId);
    } catch { row = null; }
    return row?.goal_id ?? null;
  };

  const goalForBudgetUsage = (entry, reservationsById) => {
    let goalId = null;
    if (typeof entry?.reservationId === 'string') {
      const reservation = reservationsById.get(entry.reservationId);
      const note = typeof reservation?.note === 'string' ? reservation.note : '';
      if (note.startsWith('v7:prompt:')) {
        const runId = note.slice('v7:prompt:'.length).trim();
        if (runId) goalId = goalForPromptRun(runId);
      }
    }
    if (!goalId && isPlain(entry?.scope) && typeof entry.scope.taskId === 'string') {
      const taskId = entry.scope.taskId;
      const exists = db.prepare('SELECT id FROM goals WHERE id = ? AND tenant_id = ?').get(taskId, ownerTenantId);
      if (exists) return exists.id;
      try {
        const row = db.prepare(`SELECT ga.goal_id FROM prompt_runs pr
          JOIN goal_attachments ga ON (ga.prompt_run_id = pr.id
            OR (pr.conversation_id IS NOT NULL AND ga.conversation_id = pr.conversation_id))
          JOIN goals g ON g.id = ga.goal_id AND g.tenant_id = ?
          WHERE pr.work_item_id = ?
          ORDER BY CASE WHEN ga.detached_at IS NULL THEN 0 ELSE 1 END, ga.rowid ASC LIMIT 1`)
          .get(ownerTenantId, taskId);
        if (row?.goal_id) goalId = row.goal_id;
      } catch { /* no linked goal */ }
    }
    return goalId;
  };

  // -------------------------------------------------------------------------
  // Mission Control snapshot collection (owner tenant only)
  // -------------------------------------------------------------------------

  function collect() {
    const nowValue = clock();
    const workspaces = db.prepare(`SELECT w.id, w.name FROM workspaces w
      JOIN organizations o ON o.id = w.org_id WHERE o.tenant_id = ? ORDER BY w.id`).all(ownerTenantId);
    const projects = db.prepare(`SELECT p.id, p.workspace_id, p.name FROM projects p
      JOIN workspaces w ON w.id = p.workspace_id
      JOIN organizations o ON o.id = w.org_id WHERE o.tenant_id = ? ORDER BY p.id`).all(ownerTenantId);
    const workspaceIdSet = new Set(workspaces.map((row) => row.id));
    const projectIdSet = new Set(projects.map((row) => row.id));
    const workspaceIds = workspaces.map((row) => row.id);

    const goalRows = db.prepare('SELECT * FROM goals WHERE tenant_id = ? ORDER BY updated_at DESC, id ASC')
      .all(ownerTenantId);
    const goalIdSet = new Set(goalRows.map((row) => row.id));

    const evidenceRows = db.prepare(`SELECT e.* FROM goal_evidence e
      JOIN goals g ON g.id = e.goal_id WHERE g.tenant_id = ? ORDER BY e.created_at ASC, e.rowid ASC`).all(ownerTenantId);
    const eventRows = db.prepare(`SELECT e.* FROM goal_events e
      JOIN goals g ON g.id = e.goal_id WHERE g.tenant_id = ? ORDER BY e.created_at ASC, e.rowid ASC`).all(ownerTenantId);
    const usageRows = db.prepare(`SELECT u.* FROM goal_usage u
      JOIN goals g ON g.id = u.goal_id WHERE g.tenant_id = ? ORDER BY u.created_at ASC, u.rowid ASC`).all(ownerTenantId);
    const verificationRows = db.prepare(`SELECT v.* FROM goal_verifications v
      JOIN goals g ON g.id = v.goal_id WHERE g.tenant_id = ? ORDER BY v.rowid ASC`).all(ownerTenantId);

    const groupBy = (rows, key) => {
      const map = new Map();
      for (const row of rows) {
        const id = row[key];
        if (!map.has(id)) map.set(id, []);
        map.get(id).push(row);
      }
      return map;
    };
    const evidenceByGoal = groupBy(evidenceRows, 'goal_id');
    const eventsByGoal = groupBy(eventRows, 'goal_id');
    const usageByGoal = groupBy(usageRows, 'goal_id');
    const verificationsByGoal = groupBy(verificationRows, 'goal_id');
    const verifiedEvidenceIds = new Set(verificationRows
      .filter((row) => row.verdict === 'verified' && typeof row.evidence_id === 'string')
      .map((row) => row.evidence_id));

    // Active goal attachments for running prompt runs.
    const activeAttachmentRows = db.prepare(`SELECT ga.goal_id, ga.prompt_run_id, ga.conversation_id
      FROM goal_attachments ga JOIN goals g ON g.id = ga.goal_id
      WHERE g.tenant_id = ? AND ga.detached_at IS NULL ORDER BY ga.rowid ASC`).all(ownerTenantId);
    const goalByPromptRunActive = new Map();
    const goalByConversationActive = new Map();
    for (const row of activeAttachmentRows) {
      if (row.prompt_run_id && !goalByPromptRunActive.has(row.prompt_run_id)) {
        goalByPromptRunActive.set(row.prompt_run_id, row.goal_id);
      }
      if (row.conversation_id && !goalByConversationActive.has(row.conversation_id)) {
        goalByConversationActive.set(row.conversation_id, row.goal_id);
      }
    }

    // Watchdog view / escalated run set (advisory observation only).
    let watchdogView = { available: false, code: 'v7/watchdog-unavailable' };
    let watchdogRunsById = new Map();
    let escalatedRunIds = new Set();
    try {
      if (runtime && typeof runtime.watchdogStatus === 'function') {
        const watchdog = runtime.watchdogStatus({ eventLimit: 25 });
        const runs = Array.isArray(watchdog?.runs) ? watchdog.runs : [];
        for (const run of runs) {
          if (!run || typeof run.runId !== 'string') continue;
          watchdogRunsById.set(run.runId, run);
          if (run.lastAction === 'escalate') escalatedRunIds.add(run.runId);
        }
        watchdogView = {
          available: true,
          runCount: Number.isInteger(watchdog?.runCount) ? watchdog.runCount : runs.length,
          eventCount: Number.isInteger(watchdog?.eventCount) ? watchdog.eventCount : 0,
          lastError: watchdog?.lastError ?? null,
          escalatedRunIds: [...escalatedRunIds].slice(0, 100),
          runs: runs.slice(0, 100).map((run) => ({
            runId: run.runId,
            provider: run.provider ?? null,
            lastSeq: run.lastSeq ?? null,
            lastAt: run.lastAt ?? null,
            lastHeartbeatAt: run.lastHeartbeatAt ?? null,
            lastProgressAt: run.lastProgressAt ?? null,
            lastCondition: run.lastCondition ?? null,
            lastAction: run.lastAction ?? null,
            sideEffectState: run.sideEffectState ?? null,
            retriesUsed: run.retriesUsed ?? null,
            reassignmentsUsed: run.reassignmentsUsed ?? null,
          })),
        };
      }
    } catch (error) {
      watchdogView = { available: false, code: typeof error?.code === 'string' ? error.code : 'v7/watchdog-unavailable' };
    }
    const escalatedByGoal = new Map();
    for (const runId of escalatedRunIds) {
      const goalId = goalForPromptRun(runId);
      if (!goalId || !goalIdSet.has(goalId)) continue;
      if (!escalatedByGoal.has(goalId)) escalatedByGoal.set(goalId, []);
      escalatedByGoal.get(goalId).push(runId);
    }

    // Active emergency stops scoped to the owner tenant.
    let emergencyView = { available: false, code: 'v7/emergency-unavailable' };
    let freezeWorkspaces = new Map();
    let freezeProjects = new Map();
    let freezeTasks = new Map();
    try {
      const stopRows = db.prepare(`SELECT id, control, scope_type, scope_id, status, freeze_mode, resumable,
        requested_at, confirmed_at, reason FROM emergency_stops
        WHERE tenant_id = ? AND status IN ('requested','confirmed')
        ORDER BY requested_at DESC, rowid DESC LIMIT 200`).all(ownerTenantId);
      emergencyView = {
        available: true,
        activeCount: stopRows.length,
        stops: stopRows.map((row) => ({
          id: row.id,
          control: row.control,
          scopeType: row.scope_type,
          scopeId: row.scope_id,
          status: row.status,
          freezeMode: row.freeze_mode,
          resumable: Boolean(row.resumable),
          requestedAt: row.requested_at,
          confirmedAt: row.confirmed_at ?? null,
          reason: row.reason ?? null,
        })),
      };
      const freezeRows = db.prepare(`SELECT f.scope_kind, f.scope_id, s.control
        FROM emergency_freeze_scopes f JOIN emergency_stops s ON s.id = f.stop_id
        WHERE s.tenant_id = ? AND s.status IN ('requested','confirmed')`).all(ownerTenantId);
      for (const row of freezeRows) {
        const target = row.scope_kind === 'workspace' ? freezeWorkspaces
          : row.scope_kind === 'project' ? freezeProjects
            : row.scope_kind === 'task' ? freezeTasks : null;
        if (target && !target.has(row.scope_id)) target.set(row.scope_id, row.control);
      }
    } catch (error) {
      emergencyView = { available: false, code: typeof error?.code === 'string' ? error.code : 'v7/emergency-unavailable' };
      freezeWorkspaces = new Map();
      freezeProjects = new Map();
      freezeTasks = new Map();
    }

    // ---- goals + criteria + evidence + events -----------------------------
    const goalSnaps = [];
    const evidenceSnaps = [];
    const eventSnaps = [];
    const criterionIndex = new Map();
    const extraCosts = [];

    for (const goal of goalRows) {
      if (goal.state === 'deleted') continue;
      const revision = db.prepare('SELECT content_json FROM goal_revisions WHERE goal_id = ? AND version = ?')
        .get(goal.id, goal.current_revision) ?? null;
      const content = revision ? parseJsonObject(revision.content_json) : null;
      if (!content) {
        throw new MissionControlError('missionControl/invalid-snapshot',
          `goal ${goal.id} has no readable current revision content`);
      }
      const criterionDefs = Array.isArray(content.acceptanceCriteria) ? content.acceptanceCriteria : [];
      const goalEvidence = evidenceByGoal.get(goal.id) ?? [];
      const idsByCriterion = new Map();
      for (const item of goalEvidence) {
        if (!item.criterion_id) continue;
        if (!idsByCriterion.has(item.criterion_id)) idsByCriterion.set(item.criterion_id, []);
        idsByCriterion.get(item.criterion_id).push(item.id);
      }
      const latestVerdicts = new Map();
      for (const verdict of verificationsByGoal.get(goal.id) ?? []) {
        latestVerdicts.set(`${verdict.criterion_id}\u0000${verdict.criterion_hash}`, verdict);
      }
      const criteria = criterionDefs.map((criterion) => {
        let hash = null;
        try { hash = criterionHash(criterion); } catch { hash = null; }
        const verdict = hash ? latestVerdicts.get(`${criterion.id}\u0000${hash}`) ?? null : null;
        // GoalsService vocabulary: verified | rejected | unverified. A rejected
        // verdict is a failed verification, which is what the morning report's
        // `failed` section is defined to answer.
        const status = verdict ? (verdict.verdict === 'verified' ? 'verified' : 'failed') : 'unverified';
        return {
          id: criterion.id,
          text: criterion.text,
          weight: criterion.weight,
          status,
          verifiedAt: verdict?.verdict === 'verified' ? verdict.created_at : null,
          updatedAt: verdict?.created_at ?? null,
          evidenceId: verdict?.evidence_id ?? null,
          evidenceIds: idsByCriterion.get(criterion.id) ?? [],
          reason: verdict?.note ?? null,
        };
      });
      for (const criterion of criteria) {
        criterionIndex.set(criterion.id, { goalId: goal.id, title: criterion.text });
      }

      for (const item of goalEvidence) {
        let criterionId = item.criterion_id ?? null;
        if (criterionId !== null && !criterionIndex.has(criterionId)) criterionId = null;
        evidenceSnaps.push({
          id: item.id,
          goalId: goal.id,
          criterionId,
          kind: item.kind,
          title: item.title,
          summary: item.summary ?? undefined,
          href: item.locator ?? undefined,
          at: item.created_at,
          verified: verifiedEvidenceIds.has(item.id),
        });
      }

      for (const item of eventsByGoal.get(goal.id) ?? []) {
        const detail = parseJsonObject(item.detail_json) ?? {};
        const candidate = typeof detail.criterionId === 'string' ? detail.criterionId : null;
        const stepId = candidate !== null && criterionIndex.has(candidate) ? candidate : null;
        eventSnaps.push({
          id: item.id,
          goalId: goal.id,
          kind: mapGoalEventKind(item.type, detail),
          at: item.created_at,
          stepId,
          title: humanize(item.type),
          summary: summarizeGoalEvent(item.type, detail),
        });
      }

      const escalatedRunIdsForGoal = escalatedByGoal.get(goal.id) ?? [];
      let watchdogCondition = null;
      for (const runId of escalatedRunIdsForGoal) {
        const run = watchdogRunsById.get(runId);
        watchdogCondition = watchdogCondition ?? run?.lastCondition ?? null;
        const atMs = toMs(run?.lastAt);
        if (Number.isFinite(atMs)) {
          eventSnaps.push({
            id: `watchdog:${runId}`,
            goalId: goal.id,
            kind: 'watchdog_escalated',
            at: atMs,
            title: 'Watchdog escalation',
            summary: oneLine(`Advisory watchdog escalation (${run?.lastCondition ?? 'unknown condition'}); no automatic kill or reassignment was performed.`),
          });
        }
      }

      const emergencyControl = freezeWorkspaces.get(goal.workspace_id)
        ?? (goal.project_id ? freezeProjects.get(goal.project_id) : null)
        ?? freezeTasks.get(goal.id)
        ?? null;
      const blockers = [];
      if (emergencyControl) blockers.push(`emergency_stop:${emergencyControl}`);
      if (escalatedRunIdsForGoal.length > 0) blockers.push(`watchdog_escalated:${watchdogCondition ?? 'see_events'}`);
      if (goal.dispatch_frozen && !['completed', 'cancelled', 'archived', 'deleted'].includes(goal.state)) {
        blockers.push('dispatch_frozen');
      }

      goalSnaps.push({
        id: goal.id,
        workspaceId: goal.workspace_id,
        projectId: goal.project_id ?? null,
        title: goal.title,
        state: goal.state,
        priority: goal.priority,
        ownerId: goal.owner_user_id,
        createdAt: goal.created_at,
        updatedAt: goal.updated_at,
        deadlineAt: goal.deadline_at ?? content.deadlineAt ?? null,
        completedAt: goal.completed_at ?? null,
        stateReason: goal.state_reason ?? null,
        ...(escalatedRunIdsForGoal.length > 0 ? { needsAction: true } : {}),
        ...(blockers.length > 0 ? { blocker: blockers.join('; ') } : {}),
        criteria,
        evidenceIds: goalEvidence.filter((item) => !item.criterion_id).map((item) => item.id),
      });

      // Fallback only when the append-only usage ledger has no row for a goal
      // that nevertheless carries a budget_spent_usd projection — avoids
      // double counting the same projection when usage rows exist.
      const goalUsageRows = usageByGoal.get(goal.id) ?? [];
      if (goalUsageRows.length === 0 && Number(goal.budget_spent_usd) > 0) {
        extraCosts.push({
          id: `goal-budget:${goal.id}`,
          goalId: goal.id,
          kind: 'measured',
          amountMinor: Math.round(Number(goal.budget_spent_usd) * 100),
          currency: 'USD',
          at: goal.updated_at ?? goal.created_at,
          category: 'goal_budget_projection',
          source: 'goals.budget_spent_usd',
        });
      }
    }
    const visibleGoalIds = new Set(goalSnaps.map((goal) => goal.id));

    // ---- running prompt runs (goal-attached only) --------------------------
    const runningRunRows = db.prepare(`SELECT pr.id, pr.project_id, pr.work_item_id, pr.status, pr.title,
        pr.steps_json, pr.provider, pr.model, pr.role, pr.requested_role, pr.created_at, pr.started_at,
        pr.updated_at, pr.heartbeat_at, pr.lease_owner, pr.attempts, pr.conversation_id, pr.error
      FROM prompt_runs pr JOIN projects p ON p.id = pr.project_id
      JOIN workspaces w ON w.id = p.workspace_id
      JOIN organizations o ON o.id = w.org_id
      WHERE o.tenant_id = ? AND pr.status = 'running'
      ORDER BY pr.created_at ASC, pr.rowid ASC`).all(ownerTenantId);
    const runSnaps = [];
    const inFlightSnaps = [];
    for (const run of runningRunRows) {
      const goalId = goalByPromptRunActive.get(run.id)
        ?? (run.conversation_id ? goalByConversationActive.get(run.conversation_id) : null)
        ?? null;
      if (!goalId || !visibleGoalIds.has(goalId)) continue;
      const steps = parseJsonArray(run.steps_json);
      let lastStep = null;
      for (let index = steps.length - 1; index >= 0; index -= 1) {
        if (isPlain(steps[index])) { lastStep = steps[index]; break; }
      }
      const lastLabel = oneLine(lastStep?.label ?? lastStep?.title ?? '', 180);
      const lastDetail = oneLine(lastStep?.detail ?? '', 160);
      const title = oneLine(run.title ?? '', 240);
      const stepText = lastLabel ? oneLine(`${lastLabel}${lastDetail ? `: ${lastDetail}` : ''}`, 240) : '';
      const currentTask = oneLine([title, stepText].filter(Boolean).join(' · '), 300) || null;
      const agentId = run.role || run.requested_role || run.lease_owner || 'prompt-run';
      const agentName = [run.role || run.requested_role, run.provider, run.model]
        .filter((value) => typeof value === 'string' && value.trim()).join(' · ') || String(agentId);
      const startedAt = run.started_at ?? run.created_at;
      const lastActivityAt = run.heartbeat_at ?? run.updated_at ?? run.started_at ?? run.created_at;
      runSnaps.push({
        id: run.id,
        goalId,
        agentId: String(agentId),
        agentName: oneLine(agentName, 200),
        status: 'running',
        currentTask,
        startedAt,
        lastActivityAt,
      });
      inFlightSnaps.push({
        id: `prompt-run:${run.id}`,
        goalId,
        title: title || currentTask || 'Prompt run',
        status: 'in_flight',
        operationId: run.id,
        submittedAt: startedAt,
        lastCheckedAt: run.heartbeat_at ?? run.updated_at ?? null,
      });
    }

    // ---- costs: goal usage ledger + linked v7 budget-ledger usage ----------
    const costSnaps = [];
    for (const usage of usageRows) {
      const amount = Number(usage.amount_usd);
      if (!Number.isFinite(amount) || amount < 0) continue;
      costSnaps.push({
        id: `goal-usage:${usage.id}`,
        goalId: usage.goal_id,
        kind: 'measured',
        amountMinor: Math.round(amount * 100),
        currency: 'USD',
        at: usage.created_at,
        category: 'goal_usage',
        source: 'goal_usage',
      });
    }
    costSnaps.push(...extraCosts);

    let budgetUsageEntries = [];
    let budgetReservations = new Map();
    try {
      if (runtime?.ledger && typeof runtime.ledger.usageEntries === 'function') {
        budgetUsageEntries = runtime.ledger.usageEntries();
      }
    } catch { budgetUsageEntries = []; }
    try {
      if (runtime?.ledger && typeof runtime.ledger.listReservations === 'function') {
        for (const reservation of runtime.ledger.listReservations()) {
          if (reservation && typeof reservation.id === 'string') budgetReservations.set(reservation.id, reservation);
        }
      }
    } catch { budgetReservations = new Map(); }
    const resolvedUsageIds = new Set(
      (Array.isArray(budgetUsageEntries) ? budgetUsageEntries : [])
        .filter((entry) => typeof entry?.resolvesUsageId === 'string')
        .map((entry) => entry.resolvesUsageId),
    );
    let linkedBudgetEntries = 0;
    for (const entry of Array.isArray(budgetUsageEntries) ? budgetUsageEntries : []) {
      if (!entry || typeof entry.id !== 'string') continue;
      if (resolvedUsageIds.has(entry.id)) continue; // superseded unknown, never double count
      if (typeof entry.currency !== 'string' || !entry.currency) continue;
      if (entry.kind !== 'unknown' && !Number.isInteger(entry.amountMinor)) continue;
      const atMs = toMs(entry.at);
      if (!Number.isFinite(atMs)) continue;
      const goalId = goalForBudgetUsage(entry, budgetReservations);
      if (!goalId || !visibleGoalIds.has(goalId)) continue;
      linkedBudgetEntries += 1;
      costSnaps.push({
        id: `budget-usage:${entry.id}`,
        goalId,
        kind: entry.kind,
        amountMinor: entry.kind === 'unknown' ? null : entry.amountMinor,
        currency: entry.currency,
        at: entry.at,
        category: entry.category ?? undefined,
        source: 'v7BudgetLedger',
      });
    }

    // ---- approvals inbox (legacy approvals table, owner-visible only) ------
    const approvalRows = db.prepare(`SELECT id, kind, scope, scope_id, payload_hash, status,
      requested_by, decided_by, decided_at, expires_at FROM approvals ORDER BY rowid ASC`).all();
    let workItemIds = new Set();
    try {
      workItemIds = new Set(db.prepare(`SELECT i.id FROM work_items i
        JOIN projects p ON p.id = i.project_id
        JOIN workspaces w ON w.id = p.workspace_id
        JOIN organizations o ON o.id = w.org_id WHERE o.tenant_id = ?`).all(ownerTenantId).map((row) => row.id));
    } catch { workItemIds = new Set(); }

    const approvalBelongsToOwner = (approval) => {
      if (approval.requested_by === ownerUserId || approval.decided_by === ownerUserId) return true;
      const scopeId = approval.scope_id;
      switch (approval.scope) {
        case 'workspace': return workspaceIdSet.has(scopeId);
        case 'project': return projectIdSet.has(scopeId);
        case 'goal': return goalIdSet.has(scopeId);
        case 'criterion':
        case 'step': return criterionIndex.has(scopeId);
        case 'task': return workItemIds.has(scopeId) || goalIdSet.has(scopeId);
        default: return false;
      }
    };
    const builderApprovals = [];
    const approvalItems = [];
    let pendingApprovalCount = 0;
    let linkedApprovalCount = 0;
    let unlinkedApprovalCount = 0;
    let expiredApprovalCount = 0;
    for (const approval of approvalRows) {
      if (!approvalBelongsToOwner(approval)) continue;
      const pending = approval.status === 'pending' || approval.status === 'requested' || approval.status === 'open';
      if (!pending) continue;
      pendingApprovalCount += 1;
      const expiresAtMs = typeof approval.expires_at === 'string' ? Date.parse(approval.expires_at) : NaN;
      const expired = Number.isFinite(expiresAtMs) && expiresAtMs <= nowValue;
      if (expired) expiredApprovalCount += 1;
      const isStepScope = approval.scope === 'step' || approval.scope === 'criterion';
      const stepRef = isStepScope ? criterionIndex.get(approval.scope_id) ?? null : null;
      const stepId = stepRef ? approval.scope_id : null;
      const goalId = stepRef ? stepRef.goalId : null;
      if (stepId && goalId) linkedApprovalCount += 1;
      else unlinkedApprovalCount += 1;
      const item = {
        id: approval.id,
        kind: approval.kind,
        scope: approval.scope,
        scopeId: approval.scope_id,
        status: approval.status,
        requestedBy: approval.requested_by ?? null,
        expiresAt: approval.expires_at ?? null,
        expired,
        goalId,
        stepId,
        linked: Boolean(stepId && goalId),
        operation: approval.kind,
        // Only the payload hash is stored by ApprovalService.request(); the
        // original payload (and any diff/cost inside it) is not persisted.
        payloadHash: approval.payload_hash ?? null,
      };
      approvalItems.push(item);
      if (stepId && goalId) {
        builderApprovals.push({
          id: approval.id,
          goalId,
          stepId,
          status: 'pending',
          title: humanize(approval.kind) || 'Owner decision required',
          operation: approval.kind,
          detail: oneLine(`Approval request (${approval.kind}) for exact step ${stepId}; payload sha256 ${String(approval.payload_hash ?? '').slice(0, 16)}`, 1000),
          requestedBy: approval.requested_by ?? null,
          expiresAt: approval.expires_at ?? null,
        });
      }
    }

    const snapshot = {
      workspaces: workspaces.map((row) => ({ id: row.id, name: row.name })),
      projects: projects.map((row) => ({ id: row.id, workspaceId: row.workspace_id, name: row.name })),
      goals: goalSnaps,
      runs: runSnaps,
      evidence: evidenceSnaps,
      events: eventSnaps,
      approvals: builderApprovals,
      costs: costSnaps,
      inFlightActions: inFlightSnaps,
    };

    // ---- runtime context (redacted before it leaves the service) ----------
    let budgetView = { available: false, code: 'v7/budget-unavailable' };
    try {
      if (runtime && runtime.budget && typeof runtime.budget.state === 'function') {
        const state = runtime.budget.state(nowValue);
        const snapshotBudget = state?.snapshot ?? {};
        budgetView = {
          available: true,
          currency: state?.currency ?? null,
          timezone: state?.timezone ?? null,
          revision: state?.revision ?? null,
          complete: snapshotBudget.complete === true,
          totals: snapshotBudget.totals ?? null,
          outstanding: snapshotBudget.outstanding ?? null,
          limitCount: Array.isArray(state?.limits) ? state.limits.length : 0,
          scopeCount: Array.isArray(snapshotBudget.scopes) ? snapshotBudget.scopes.length : 0,
        };
      }
    } catch (error) {
      budgetView = { available: false, code: typeof error?.code === 'string' ? error.code : 'v7/budget-unavailable' };
    }

    const runtimeBlock = {
      schema: V7_ORCHESTRATION_RUNTIME_SCHEMA,
      generatedAt: isoNow(),
      owner: { userId: ownerUserId, accountId: ownerAccountId },
      budget: budgetView,
      watchdog: watchdogView,
      emergency: emergencyView,
      nightShift: nightShiftSummary(),
      approvals: {
        pendingCount: pendingApprovalCount,
        expiredCount: expiredApprovalCount,
        linkedCount: linkedApprovalCount,
        unlinkedCount: unlinkedApprovalCount,
        items: approvalItems,
      },
      sources: {
        workspaceCount: workspaces.length,
        projectCount: projects.length,
        goalCount: goalRows.length,
        runningPromptRuns: runningRunRows.length,
        evidenceCount: evidenceRows.length,
        eventCount: eventRows.length,
        goalUsageCount: usageRows.length,
        budgetUsageEntries: Array.isArray(budgetUsageEntries) ? budgetUsageEntries.length : 0,
        linkedBudgetUsageEntries: linkedBudgetEntries,
        approvalRows: approvalRows.length,
        visibleApprovalCount: pendingApprovalCount,
      },
    };

    return {
      now: nowValue,
      snapshot,
      runtimeBlock,
      viewer: { id: ownerUserId, workspaceIds },
      authorize: (request) => {
        const workspaceId = request?.workspaceId ?? null;
        if (workspaceId === null || !workspaceIdSet.has(workspaceId)) return false;
        const projectId = request?.projectId ?? null;
        if (projectId !== null && !projectIdSet.has(projectId)) return false;
        return true;
      },
    };
  }

  // -------------------------------------------------------------------------
  // Mission Control + morning report
  // -------------------------------------------------------------------------

  function missionControl(query = {}) {
    const source = isPlain(query) ? query : {};
    const context = collect();
    const filters = missionControlFiltersFromQuery(source);
    const tz = typeof source.timezone === 'string' && source.timezone.trim()
      ? source.timezone.trim() : defaultTimezone;
    const view = buildMissionControl(context.snapshot, {
      now: context.now,
      timezone: tz,
      viewer: context.viewer,
      authorize: context.authorize,
      filters,
    });
    const redactedRuntime = redactMissionControlData(context.runtimeBlock);
    return { ...view, runtime: redactedRuntime.value };
  }

  function morningReport(query = {}) {
    const source = isPlain(query) ? query : {};
    const context = collect();
    const tz = typeof source.timezone === 'string' && source.timezone.trim()
      ? source.timezone.trim() : defaultTimezone;
    const options = {
      now: context.now,
      timezone: tz,
      viewer: context.viewer,
      authorize: context.authorize,
    };
    const since = source.since ?? source.from;
    const until = source.until ?? source.to;
    if (since !== undefined) options.since = since;
    if (until !== undefined) options.until = until;
    if (source.windowMs !== undefined) {
      const windowMs = Number(source.windowMs);
      if (!Number.isFinite(windowMs)) {
        throw new MissionControlError('missionControl/invalid-input', 'windowMs must be a finite number');
      }
      options.windowMs = windowMs;
    }
    return buildMorningReport(context.snapshot, options);
  }

  function notificationPlan(query = {}) {
    const source = isPlain(query) ? query : {};
    const context = collect();
    const options = {
      now: context.now,
      viewer: context.viewer,
      authorize: context.authorize,
      timezone: typeof source.timezone === 'string' && source.timezone.trim()
        ? source.timezone.trim() : defaultTimezone,
    };
    if (source.since !== undefined) options.since = source.since;
    if (source.until !== undefined) options.until = source.until;
    if (source.windowMs !== undefined) options.windowMs = source.windowMs;
    if (source.limit !== undefined) options.limit = source.limit;
    if (source.quietHours !== undefined) options.quietHours = source.quietHours;
    if (source.dedupeWindowMs !== undefined) options.dedupeWindowMs = source.dedupeWindowMs;
    return buildMissionControlNotificationPlanProjection(context.snapshot, options);
  }

  // -------------------------------------------------------------------------
  // Night Shift durable controller over workforce_settings
  // -------------------------------------------------------------------------

  function readNightShiftStateDocument() {
    let row;
    try {
      row = db.prepare('SELECT value_json, updated_at FROM workforce_settings WHERE key = ?')
        .get(V7_NIGHT_SHIFT_STATE_KEY) ?? null;
    } catch (error) {
      throw new V7OrchestrationError('nightshift/store-unreadable',
        `Night Shift state store is unreadable: ${error?.message ?? String(error)}`, 503);
    }
    if (!row) return null;
    if (typeof row.value_json !== 'string' || row.value_json.trim().length === 0) {
      throw new NightShiftError('nightshift/invalid-state', 'persisted Night Shift state is empty');
    }
    let parsed;
    try { parsed = JSON.parse(row.value_json); }
    catch { throw new NightShiftError('nightshift/invalid-state', 'persisted Night Shift state is not valid JSON'); }
    return parsed;
  }

  function persistNightShiftSerialized(serialized) {
    const text = typeof serialized === 'string' ? serialized : JSON.stringify(serialized);
    db.prepare(`INSERT INTO workforce_settings (key, value_json, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`)
      .run(V7_NIGHT_SHIFT_STATE_KEY, text, isoNow());
  }

  function newNightShiftController() {
    return new NightShiftController({
      clock: () => clock(),
      authorizedActors: [V7_NIGHT_SHIFT_ACTOR],
      // Synchronous durability barrier used by the pure controller BEFORE it
      // appends/returns stop, stop-rule or expiry checkpoint signals.
      persist: (serialized) => { persistNightShiftSerialized(serialized); },
    });
  }

  function loadNightShiftController() {
    const document = readNightShiftStateDocument();
    if (!document) return { controller: newNightShiftController(), existed: false };
    const controller = NightShiftController.restore(document, {
      clock: () => clock(),
      authorizedActors: [V7_NIGHT_SHIFT_ACTOR],
      persist: (serialized) => { persistNightShiftSerialized(serialized); },
    });
    return { controller, existed: true };
  }

  function nightShiftStatusView(controller) {
    const status = controller.status();
    if (!status.started) {
      return { ...status, stateKey: V7_NIGHT_SHIFT_STATE_KEY, signals: [], auditTail: [] };
    }
    return {
      ...status,
      stateKey: V7_NIGHT_SHIFT_STATE_KEY,
      signals: controller.signals(),
      auditTail: controller.auditLog().slice(-50),
    };
  }

  function nightShiftSummary() {
    try {
      const document = readNightShiftStateDocument();
      if (!document) return { available: true, started: false, status: 'idle', at: isoNow() };
      const controller = NightShiftController.restore(document, {
        clock: () => clock(),
        authorizedActors: [V7_NIGHT_SHIFT_ACTOR],
      });
      const status = controller.status();
      return {
        available: true,
        started: status.started === true,
        status: status.status,
        at: status.at,
        shiftId: status.sessionId ?? null,
        counts: status.counts ?? null,
        window: status.window ?? null,
        stop: status.stop ?? null,
        pendingReconciliation: status.pendingReconciliation ?? null,
        pendingApprovals: Array.isArray(status.pendingApprovals) ? status.pendingApprovals.length : 0,
        dispatchOpen: status.dispatchOpen === true,
        dispatchBlockedReason: status.dispatchBlockedReason ?? null,
      };
    } catch (error) {
      return { available: false, code: typeof error?.code === 'string' ? error.code : 'nightshift/error' };
    }
  }

  function authorizeNightShiftConfig(config) {
    if (!isPlain(config)) return; // the pure controller owns the shape error
    if (typeof config.ownerId === 'string' && config.ownerId !== ownerUserId
      && config.ownerId !== V7_NIGHT_SHIFT_ACTOR) {
      throw new V7OrchestrationError('nightshift/owner-mismatch',
        'config.ownerId must match the authenticated instance owner', 403);
    }
    const workspaceId = typeof config.workspaceId === 'string' ? config.workspaceId : null;
    if (workspaceId) {
      const workspace = db.prepare(`SELECT w.id FROM workspaces w
        JOIN organizations o ON o.id = w.org_id WHERE w.id = ? AND o.tenant_id = ?`)
        .get(workspaceId, ownerTenantId);
      if (!workspace) {
        throw new V7OrchestrationError('nightshift/workspace-denied',
          'config.workspaceId is not in the owner tenant', 403);
      }
    }
    if (Array.isArray(config.selectedProjects)) {
      for (const projectId of config.selectedProjects) {
        if (typeof projectId !== 'string' || !projectId) continue; // controller validates shape
        const project = db.prepare(`SELECT p.id, p.workspace_id FROM projects p
          JOIN workspaces w ON w.id = p.workspace_id
          JOIN organizations o ON o.id = w.org_id WHERE p.id = ? AND o.tenant_id = ?`)
          .get(projectId, ownerTenantId);
        if (!project) {
          throw new V7OrchestrationError('nightshift/project-denied',
            'config.selectedProjects contains a project outside the owner tenant', 403);
        }
        if (workspaceId && project.workspace_id !== workspaceId) {
          throw new V7OrchestrationError('nightshift/project-denied',
            'config.selectedProjects contains a project outside config.workspaceId', 403);
        }
      }
    }
  }

  function serverHostReadiness() {
    if (typeof hostReadiness === 'function') {
      const value = hostReadiness({ now: clock(), db, ownerUserId, runtime });
      if (value && typeof value.then === 'function') {
        throw new V7OrchestrationError('nightshift/host-readiness-unsupported',
          'the host readiness seam must be synchronous', 500);
      }
      return value;
    }
    if (isPlain(hostReadiness)) return hostReadiness;

    const at = clock();
    let report = null;
    try {
      if (runtime && typeof runtime.evaluateHardware === 'function') report = runtime.evaluateHardware();
    } catch { report = null; }
    const checks = [];
    if (!report) {
      for (const name of ['awake', 'power', 'disk', 'runtime']) {
        checks.push({ name, ok: false, detail: 'host facts are unavailable (fail-closed)' });
      }
    } else {
      const powerOnAc = report?.host?.power?.onAc === true;
      const diskFree = report?.host?.disk?.freeBytes;
      const diskHeadroom = report?.host?.disk?.headroomBytes;
      checks.push({ name: 'awake', ok: true, detail: 'the owner runtime is serving this request' });
      checks.push({
        name: 'power', ok: powerOnAc,
        detail: powerOnAc ? 'AC power is confirmed' : 'AC power is not confirmed',
      });
      checks.push({
        name: 'disk',
        ok: Number.isFinite(diskFree) && diskFree > 0 && Number.isFinite(diskHeadroom) && diskHeadroom > 0,
        detail: Number.isFinite(diskFree) ? `disk free ${diskFree}; headroom ${diskHeadroom}` : 'disk facts unavailable',
      });
      checks.push({
        name: 'runtime',
        ok: report?.failSafe?.active === false,
        detail: report?.failSafe?.active === false
          ? 'required host facts are available'
          : 'hardware evaluation is fail-safe active',
      });
    }
    return { checkedAt: new Date(at).toISOString(), hostId: osHostname(), checks };
  }

  function nightShiftInput(body) {
    const source = isPlain(body) ? body : {};
    authorizeNightShiftConfig(source.config);
    // Accept the documented 'owner' sentinel as an alias for the DB-derived
    // owner id, and bind the config to the real id before planning.
    const config = isPlain(source.config) ? { ...source.config } : source.config;
    if (isPlain(config) && config.ownerId === V7_NIGHT_SHIFT_ACTOR) config.ownerId = ownerUserId;
    const seamConfigured = typeof hostReadiness === 'function' || isPlain(hostReadiness);
    // A server-supplied readiness seam always wins. Without one, the owner
    // request may carry its own host-readiness observation (the pure
    // controller contract); the controller still validates age/checks/blocks.
    // The default is a fail-closed evaluation of the runtime hardware facts.
    const readiness = seamConfigured
      ? serverHostReadiness()
      : (source.hostReadiness !== undefined ? source.hostReadiness : serverHostReadiness());
    return {
      config,
      tasks: source.tasks,
      hostReadiness: readiness,
    };
  }

  function nightShiftStatus() {
    const { controller, existed } = loadNightShiftController();
    const view = nightShiftStatusView(controller);
    if (existed) {
      // Restoring an active session with in-flight work adds the durable
      // pendingReconciliation gate; persist it so a later request sees it.
      persistNightShiftSerialized(controller.serialize());
    }
    return view;
  }

  function nightShiftPreview(body) {
    const { controller } = loadNightShiftController();
    return controller.preview(nightShiftInput(body));
  }

  function nightShiftStart(body) {
    const source = isPlain(body) ? body : {};
    const input = nightShiftInput(source);
    const loaded = loadNightShiftController();
    let controller = loaded.controller;
    if (loaded.existed) {
      const current = controller.status();
      // A terminal (expired/completed) session may be superseded by a new
      // explicit confirmed night. Active/stopped sessions stay gated.
      if (current.status === 'expired' || current.status === 'completed') {
        controller = newNightShiftController();
      }
    }
    controller.start({
      ...input,
      previewDigest: source.previewDigest,
      explicitStart: source.explicitStart,
      // The actor is always the server-derived owner sentinel; a body actor is
      // never consulted.
      actor: V7_NIGHT_SHIFT_ACTOR,
    });
    persistNightShiftSerialized(controller.serialize());
    return nightShiftStatusView(controller);
  }

  function withNightShiftController(operation) {
    const { controller, existed } = loadNightShiftController();
    const result = operation(controller, existed);
    if (result !== undefined) persistNightShiftSerialized(controller.serialize());
    return result;
  }

  function nightShiftTick() {
    return withNightShiftController((controller) => controller.tick());
  }

  function nightShiftStop(body = {}) {
    const source = isPlain(body) ? body : {};
    const input = { actor: V7_NIGHT_SHIFT_ACTOR };
    if (typeof source.reason === 'string' && source.reason.trim()) input.reason = source.reason;
    return withNightShiftController((controller) => controller.stop(input));
  }

  function nightShiftResume(body = {}) {
    const source = isPlain(body) ? body : {};
    return withNightShiftController((controller) => controller.resume({
      actor: V7_NIGHT_SHIFT_ACTOR,
      explicitReauthorize: source.explicitReauthorize,
      reconciliation: source.reconciliation,
    }));
  }

  function nightShiftReconcile(body = {}) {
    const source = isPlain(body) ? body : {};
    return withNightShiftController((controller) => controller.reconcile({
      actor: V7_NIGHT_SHIFT_ACTOR,
      outcomes: source.outcomes,
    }));
  }

  function nightShiftDecide(body = {}) {
    const source = isPlain(body) ? body : {};
    const input = {
      actor: V7_NIGHT_SHIFT_ACTOR,
      decision: source.decision,
      digest: source.digest,
    };
    if (source.expiresAt !== undefined) input.expiresAt = source.expiresAt;
    if (source.reason !== undefined) input.reason = source.reason;
    return withNightShiftController((controller) => controller.decideApproval(source.taskId, input));
  }

  return {
    schema: V7_ORCHESTRATION_SCHEMA,
    ownerUserId,
    ownerTenantId,
    stateKey: V7_NIGHT_SHIFT_STATE_KEY,
    missionControl,
    morningReport,
    notificationPlan,
    nightShift: {
      status: nightShiftStatus,
      preview: nightShiftPreview,
      start: nightShiftStart,
      tick: nightShiftTick,
      stop: nightShiftStop,
      resume: nightShiftResume,
      reconcile: nightShiftReconcile,
      decide: nightShiftDecide,
    },
  };
}
