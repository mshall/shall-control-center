// C1-SLICE (tree tree-5b69afa374319480, leaf c1-budgets-approvals) — read-only
// consolidated governance diagnostics over the existing C1 modules:
// the v7 budget ledger, the unified SpendingAuthority, the stop-control ledger,
// the emergency_stops table, the approvals table and the persisted Night Shift
// session document.
//
// Safety contract
// - GET only through the central owner auth gate (signed-out 401, signed-in
//   non-owner 403, instance owner 200). No second auth path is added.
// - No state is written: no reservation, approval sweep, expiry materialisation,
//   session mint, audit insert, migration or lazy table creation. Night Shift is
//   restored through the pure controller WITHOUT a persist callback (the
//   existing GET /api/v1/v7/night-shift/status route re-persists the restored
//   state; this reader does not).
// - Advisory only: findings carry owner-review recommendations and
//   `automaticAction: 'none'`. This module never approves, resumes, stops,
//   retries, dispatches, signals or calls a model/provider/network.
// - Strict bounds: one optional ?limit= (1..50) caps every list; every string
//   is clipped; raw reasons, prompt text, payload hashes, actors, provider
//   errors and state documents are never copied into the response.
// - Deterministic: the injected clock is the only time source. Same inputs and
//   clock produce identical JSON.
import { NightShiftController } from '../../../packages/shall-product/src/nightShift.js';

export const GOVERNANCE_DIAGNOSTICS_SCHEMA = 'shall.governance.diagnostics.v1';
export const GOVERNANCE_DIAGNOSTICS_VERSION = 1;
export const GOVERNANCE_DIAGNOSTICS_PATH = '/api/v1/v7/governance/diagnostics';
export const GOVERNANCE_DIAGNOSTICS_DEFAULT_LIMIT = 10;
export const GOVERNANCE_DIAGNOSTICS_MAX_LIMIT = 50;

export const GOVERNANCE_LEGACY_BUDGET_STATE_KEY = 'v7.runtime.state.v1';
export const GOVERNANCE_UNIFIED_SPENDING_STATE_KEY = 'v7.spending.state.v1';
export const GOVERNANCE_STOP_CONTROL_STATE_KEY = 'v7.stopControl.state.v1';
export const GOVERNANCE_NIGHT_SHIFT_STATE_KEY = 'v7.nightshift.state.v1';
export const GOVERNANCE_NIGHT_SHIFT_ACTOR = 'owner';

const SEVERITY_RANK = Object.freeze({ info: 0, warning: 1, critical: 2 });

const RECOMMENDATIONS = Object.freeze({
  inspect_section: 'Inspect the unavailable governance section through its existing owner status route; fail closed until its state is readable. No automatic action was taken.',
  review_budget_limits: 'Review the exhausted or overrun budget limit and adjust it explicitly through the existing owner budget route if appropriate. No automatic action was taken.',
  reconcile_unknown_usage: 'Reconcile the recorded unknown or unpriced usage explicitly; existing budget policy holds paid dispatch until the owner resolves it. No automatic action was taken.',
  review_stop_control: 'Review the stop-control barrier and resume it explicitly through the existing owner stop-control route if appropriate. No automatic action was taken.',
  review_emergency_stops: 'Review the requested or confirmed emergency stop and resume it explicitly through the existing owner emergency route if appropriate. No automatic action was taken.',
  review_expired_approvals: 'Expired approvals are still stored as pending until the existing lazy expiry sweep runs; review them through the existing owner approvals inbox. No automatic action was taken.',
  review_approvals: 'Review the pending approvals inbox and decide each approval explicitly through the existing owner route. No automatic action was taken.',
  review_night_shift_reconciliation: 'Night Shift is waiting for an explicit owner reconciliation through the existing owner Night Shift route before dispatch may resume. No automatic action was taken.',
  review_night_shift_approvals: 'Review the Night Shift pending approvals through the existing owner approval routes. No automatic action was taken.',
});

const FINDING_TEXT = Object.freeze({
  section_unavailable: 'A governance section could not be read; its state is unknown (fail closed).',
  budget_limit_exhausted: 'At least one legacy budget limit is exhausted or overrun.',
  budget_unknown_usage: 'Unknown or unpriced usage is recorded; existing budget policy holds paid dispatch until it is reconciled.',
  stop_control_barrier_active: 'A stop-control barrier is not in the active state; admission is governed by the existing stop-control ledger.',
  emergency_stop_active: 'One or more emergency stops are requested or confirmed.',
  approvals_expired_pending: 'Expired approvals are still stored with status pending because expiry is swept lazily by the existing approval service.',
  approvals_pending: 'Approvals are waiting for an explicit owner decision.',
  night_shift_reconciliation_required: 'Night Shift has in-flight work that requires explicit owner reconciliation before dispatch resumes.',
  night_shift_pending_approvals: 'Night Shift tasks are waiting for an explicit owner approval decision.',
});

const LIMITATIONS = Object.freeze([
  'Read-only projection: no budget reservation, approval decision or expiry sweep, stop resume, Night Shift tick or session mint is performed, and no table is created.',
  'Advisory only: every finding carries automaticAction "none"; this endpoint never approves, stops, resumes, retries, dispatches or signals anything.',
  'Legacy budget figures come from the persisted v7.runtime.state.v1 ledger summary and unified figures from the persisted v7.spending.state.v1 SpendingAuthority snapshot; they are reported side by side and effectiveAuthority names the authority the existing status route uses.',
  'Stop-control state is the derived, never-mutating view of the existing stop-control ledger; reading it does not create a barrier or stop work.',
  'Emergency counts aggregate the persisted emergency_stops rows as of the injected clock; stop reasons, actors, summaries and targets are omitted.',
  'Approval counts are instance-wide diagnostics over the approvals table; expired pending rows are reported separately because expiry is swept lazily and is not written by this read. They may differ from the per-principal inbox projection of GET /api/v1/approvals.',
  'Night Shift is restored through the pure controller without a persist callback, so a derived restart reconciliation marker may be reported but is never written by this endpoint. Task titles and approval digests are omitted.',
  'The optional limit caps only the returned emergency-stop, awaiting-approval and Night Shift pending-approval lists; every count remains exact and truncated flags say when a list was cut.',
]);

// ---------------------------------------------------------------------------
// Small defensive helpers
// ---------------------------------------------------------------------------

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function clipText(value, max) {
  return typeof value === 'string' && value.length > 0 ? value.slice(0, max) : null;
}

function safeCode(value, fallback) {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.\-/]{0,79}$/.test(value) ? value : fallback;
}

function finiteOrNull(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function nonNegativeInt(value, fallback = 0) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : fallback;
}

function compareText(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function countNumber(source, key) {
  return isRecord(source) ? nonNegativeInt(source[key], 0) : 0;
}

function countFields(source, keys) {
  const out = {};
  for (const key of keys) out[key] = countNumber(source, key);
  return out;
}

/**
 * Parse the single bounded `?limit=` query parameter. Returns null for every
 * malformed or out-of-range value (the route answers 400); an absent value
 * uses the default.
 */
export function parseGovernanceDiagnosticsLimit(raw) {
  if (raw === undefined) return GOVERNANCE_DIAGNOSTICS_DEFAULT_LIMIT;
  if (typeof raw !== 'string' || !/^[1-9]\d{0,2}$/.test(raw)) return null;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > GOVERNANCE_DIAGNOSTICS_MAX_LIMIT) return null;
  return value;
}

function assertLimit(limit) {
  if (!Number.isInteger(limit) || limit < 1 || limit > GOVERNANCE_DIAGNOSTICS_MAX_LIMIT) {
    throw new RangeError(`limit must be an integer from 1 to ${GOVERNANCE_DIAGNOSTICS_MAX_LIMIT}`);
  }
}

function tableExists(db, name) {
  return db.prepare("SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = ?").get(name)?.present === 1;
}

// ---------------------------------------------------------------------------
// Pure normalisers: every field is picked explicitly, clipped and bounded.
// ---------------------------------------------------------------------------

function normalizeLegacyBudget(raw) {
  if (!isRecord(raw) || raw.available !== true) {
    return { available: false, code: safeCode(raw?.code, 'v7/state-unreadable') };
  }
  const status = isRecord(raw.status) ? raw.status : {};
  const budget = isRecord(status.budget) ? status.budget : {};
  const snap = isRecord(raw.snapshot) ? raw.snapshot : null;
  const totals = snap && isRecord(snap.totals) ? snap.totals : null;
  const outstanding = snap && isRecord(snap.outstanding) ? snap.outstanding : null;
  const limitStates = { ok: 0, warning: 0, exhausted: 0, overrun: 0, other: 0 };
  if (snap && Array.isArray(snap.scopes)) {
    for (const scope of snap.scopes) {
      if (!isRecord(scope) || !Array.isArray(scope.limits)) continue;
      for (const limit of scope.limits) {
        const state = isRecord(limit) ? limit.state : null;
        if (typeof state === 'string' && Object.prototype.hasOwnProperty.call(limitStates, state)) limitStates[state] += 1;
        else limitStates.other += 1;
      }
    }
  }
  const byKind = {};
  if (totals && isRecord(totals.byKind)) {
    for (const kind of ['measured', 'estimated', 'included', 'unknown']) {
      const entry = isRecord(totals.byKind[kind]) ? totals.byKind[kind] : {};
      byKind[kind] = {
        count: nonNegativeInt(entry.count, 0),
        amountMinor: finiteOrNull(entry.amountMinor),
      };
    }
  }
  return {
    available: true,
    stateKey: GOVERNANCE_LEGACY_BUDGET_STATE_KEY,
    enforcementEnabled: raw.enforcementEnabled === true,
    revision: finiteOrNull(budget.revision ?? snap?.revision),
    currency: clipText(budget.currency ?? snap?.currency, 16),
    timezone: clipText(budget.timezone ?? snap?.timezone, 64),
    limitCount: finiteOrNull(budget.limitCount),
    complete: (budget.complete ?? snap?.complete) === true,
    outstanding: outstanding ? {
      count: nonNegativeInt(outstanding.count, 0),
      amountMinor: finiteOrNull(outstanding.amountMinor),
      tokens: nonNegativeInt(outstanding.tokens, 0),
      timeMs: nonNegativeInt(outstanding.timeMs, 0),
    } : null,
    usage: totals ? {
      entryCount: nonNegativeInt(totals.entryCount, 0),
      amountMinor: finiteOrNull(totals.amountMinor),
      measuredMinor: finiteOrNull(totals.measuredMinor),
      estimatedMinor: finiteOrNull(totals.estimatedMinor),
      includedMinor: finiteOrNull(totals.includedMinor),
      tokens: nonNegativeInt(totals.tokens, 0),
      timeMs: nonNegativeInt(totals.timeMs, 0),
      unknownCount: nonNegativeInt(totals.unknownCount, 0),
      unknownResolvedCount: nonNegativeInt(totals.unknownResolvedCount, 0),
      unknownAmountMinor: finiteOrNull(totals.unknownAmountMinor),
      complete: totals.complete === true,
      byKind,
    } : null,
    limitStates,
  };
}

function normalizeUnifiedSpending(raw) {
  if (!isRecord(raw) || raw.available !== true) {
    return { available: false, code: safeCode(raw?.code, 'v7/spending-state-unreadable') };
  }
  const status = isRecord(raw.status) ? raw.status : {};
  const totals = isRecord(status.totals) ? status.totals : {};
  const outstanding = isRecord(status.outstanding) ? status.outstanding : {};
  return {
    available: true,
    enabled: status.enabled === true,
    flag: 'SHALL_V7_UNIFIED_SPENDING',
    stateKey: GOVERNANCE_UNIFIED_SPENDING_STATE_KEY,
    revision: finiteOrNull(status.revision),
    currency: clipText(status.currency, 16),
    timezone: clipText(status.timezone, 64),
    complete: status.complete === true,
    budgetCount: Array.isArray(status.budgets) ? status.budgets.length : null,
    outstanding: {
      count: nonNegativeInt(outstanding.count, 0),
      amountMinor: finiteOrNull(outstanding.amountMinor),
      tokens: nonNegativeInt(outstanding.tokens, 0),
      timeMs: nonNegativeInt(outstanding.timeMs, 0),
    },
    totals: {
      entryCount: nonNegativeInt(totals.entryCount, 0),
      amountMinor: finiteOrNull(totals.amountMinor),
      measuredMinor: finiteOrNull(totals.measuredMinor),
      estimatedMinor: finiteOrNull(totals.estimatedMinor),
      includedMinor: finiteOrNull(totals.includedMinor),
      tokens: nonNegativeInt(totals.tokens, 0),
      timeMs: nonNegativeInt(totals.timeMs, 0),
      unknownCount: nonNegativeInt(totals.unknownCount, 0),
      unpricedCount: nonNegativeInt(totals.unpricedCount, 0),
      unresolvedCount: nonNegativeInt(totals.unresolvedCount, 0),
      complete: totals.complete === true,
    },
    outstandingCallCount: Array.isArray(status.outstandingCalls) ? status.outstandingCalls.length : null,
    unresolvedCostCount: Array.isArray(status.unresolvedCosts) ? status.unresolvedCosts.length : null,
    subscriptionCount: Array.isArray(status.subscriptions) ? status.subscriptions.length : null,
    promptReservationCount: finiteOrNull(status.promptReservationCount),
    outstandingPromptReservationCount: finiteOrNull(status.outstandingPromptReservationCount),
    executionReservationCount: finiteOrNull(status.executionReservationCount),
    outstandingExecutionReservationCount: finiteOrNull(status.outstandingExecutionReservationCount),
  };
}

function normalizeStopControl(raw) {
  if (!isRecord(raw) || raw.available !== true) {
    return { available: false, code: safeCode(raw?.code, 'stop_control/unavailable') };
  }
  const view = isRecord(raw.status) && isRecord(raw.status.view) ? raw.status.view : {};
  const barrierKinds = Array.isArray(view.barrierKinds)
    ? [...new Set(view.barrierKinds.filter((kind) => typeof kind === 'string').map((kind) => kind.slice(0, 32)))].sort()
    : [];
  return {
    available: true,
    stateKey: GOVERNANCE_STOP_CONTROL_STATE_KEY,
    at: clipText(view.at, 40),
    atMs: finiteOrNull(view.atMs),
    revision: finiteOrNull(view.revision),
    display: clipText(view.display, 32),
    label: clipText(view.label, 32),
    stopped: view.stopped === true,
    activeBarrierCount: Array.isArray(view.activeBarrierIds) ? view.activeBarrierIds.length : 0,
    barrierKinds,
    tasks: countFields(view.tasks, ['total', 'active', 'terminal', 'completed', 'failed', 'cancelled']),
    effects: countFields(view.effects, ['total', 'unresolved', 'pending', 'unknown', 'completed', 'none', 'reconciled']),
    acknowledgments: countFields(view.acknowledgments, ['pending', 'acknowledged', 'unsupported', 'stillRunning', 'unknown', 'total']),
    unresolved: {
      taskCount: Array.isArray(view.unresolvedTaskIds) ? view.unresolvedTaskIds.length : 0,
      effectCount: Array.isArray(view.unresolvedEffectIds) ? view.unresolvedEffectIds.length : 0,
      ackTaskCount: Array.isArray(view.unresolvedAckTaskIds) ? view.unresolvedAckTaskIds.length : 0,
      workerCount: Array.isArray(view.unresolvedWorkerIds) ? view.unresolvedWorkerIds.length : 0,
    },
    canResume: view.canResume === true,
  };
}

function normalizeEmergency(raw, limit) {
  if (!isRecord(raw) || raw.available !== true) {
    return { available: false, code: safeCode(raw?.code, 'governance/unavailable') };
  }
  const byStatusIn = isRecord(raw.byStatus) ? raw.byStatus : {};
  const byStatus = {
    requested: nonNegativeInt(byStatusIn.requested, 0),
    confirmed: nonNegativeInt(byStatusIn.confirmed, 0),
    resumed: nonNegativeInt(byStatusIn.resumed, 0),
  };
  const activeByControl = {};
  if (isRecord(raw.activeByControl)) {
    for (const control of Object.keys(raw.activeByControl).sort().slice(0, 16)) {
      activeByControl[clipText(control, 48) ?? 'unknown'] = nonNegativeInt(raw.activeByControl[control], 0);
    }
  }
  const rawActive = Array.isArray(raw.active) ? raw.active : [];
  const active = rawActive.slice(0, limit).map((stop) => (isRecord(stop) ? {
    id: clipText(stop.id, 100),
    control: clipText(stop.control, 48),
    status: clipText(stop.status, 24),
    scope: {
      type: clipText(stop.scopeType, 24),
      id: clipText(stop.scopeId, 120),
    },
    freezeMode: clipText(stop.freezeMode, 24),
    requestedAt: clipText(stop.requestedAt, 40),
  } : null)).filter(Boolean);
  const activeCount = nonNegativeInt(raw.activeCount, byStatus.requested + byStatus.confirmed);
  return {
    available: true,
    tablesPresent: raw.tablesPresent === true,
    totalCount: nonNegativeInt(raw.totalCount, 0),
    activeCount,
    byStatus,
    activeByControl,
    active,
    truncated: raw.truncated === true || activeCount > active.length,
  };
}

function normalizeApprovals(raw, limit) {
  if (!isRecord(raw) || raw.available !== true) {
    return { available: false, code: safeCode(raw?.code, 'governance/unavailable') };
  }
  const byStatusIn = isRecord(raw.byStatus) ? raw.byStatus : {};
  const byStatus = {};
  for (const status of ['pending', 'approved', 'rejected', 'expired', 'invalidated']) {
    byStatus[status] = nonNegativeInt(byStatusIn[status], 0);
  }
  const pendingRowCount = nonNegativeInt(raw.pendingRowCount, byStatus.pending);
  const expiredPendingCount = nonNegativeInt(raw.expiredPendingCount, 0);
  const pendingEffectiveCount = nonNegativeInt(raw.pendingEffectiveCount, Math.max(0, pendingRowCount - expiredPendingCount));
  const rawAwaiting = Array.isArray(raw.awaiting) ? raw.awaiting : [];
  const awaiting = rawAwaiting.slice(0, limit).map((row) => (isRecord(row) ? {
    id: clipText(row.id, 100),
    kind: clipText(row.kind, 64),
    scope: clipText(row.scope, 48),
    scopeId: clipText(row.scopeId, 120),
    expiresAt: clipText(row.expiresAt, 40),
  } : null)).filter(Boolean);
  return {
    available: true,
    tablesPresent: raw.tablesPresent === true,
    totalCount: nonNegativeInt(raw.totalCount, 0),
    byStatus,
    pendingRowCount,
    pendingEffectiveCount,
    expiredPendingCount,
    awaiting,
    truncated: raw.truncated === true || pendingEffectiveCount > awaiting.length,
  };
}

function normalizeNightShift(raw, limit) {
  if (!isRecord(raw) || raw.available !== true) {
    return { available: false, code: safeCode(raw?.code, 'nightshift/unavailable') };
  }
  const status = isRecord(raw.status) ? raw.status : {};
  if (status.started !== true) {
    return {
      available: true,
      stateKey: GOVERNANCE_NIGHT_SHIFT_STATE_KEY,
      started: false,
      status: clipText(status.status, 24) ?? 'idle',
    };
  }
  const window = isRecord(status.window) ? status.window : {};
  const budget = isRecord(status.budget) ? status.budget : {};
  const stop = isRecord(status.stop) ? status.stop : null;
  const reconciliation = isRecord(status.pendingReconciliation) ? status.pendingReconciliation : null;
  const rawPending = Array.isArray(status.pendingApprovals) ? status.pendingApprovals : [];
  const pending = rawPending.slice(0, limit).map((task) => (isRecord(task) ? {
    taskId: clipText(task.taskId, 100),
    category: clipText(task.category, 48),
    status: clipText(task.status, 24),
    requestedAt: clipText(task.requestedAt, 40),
    estimatedMaxMinor: finiteOrNull(task.estimatedMaxMinor),
  } : null)).filter(Boolean);
  return {
    available: true,
    stateKey: GOVERNANCE_NIGHT_SHIFT_STATE_KEY,
    started: true,
    status: clipText(status.status, 32) ?? 'unknown',
    sessionId: clipText(status.sessionId, 100),
    at: clipText(status.at, 40),
    window: {
      phase: clipText(window.phase, 24),
      timezone: clipText(window.timezone, 64),
      startAt: clipText(window.startAt, 40),
      endAt: clipText(window.endAt, 40),
      expiryAt: clipText(window.expiryAt, 40),
    },
    dispatchOpen: status.dispatchOpen === true,
    dispatchBlockedReason: clipText(status.dispatchBlockedReason, 48),
    revision: finiteOrNull(status.revision),
    counts: countFields(status.counts, ['pending', 'waitingApproval', 'blocked', 'inFlight', 'succeeded', 'failed', 'skipped', 'cancelled']),
    budget: {
      currency: clipText(budget.currency, 16),
      maxSpendMinor: finiteOrNull(budget.maxSpendMinor),
      spentMinor: finiteOrNull(budget.spentMinor),
      reservedMinor: finiteOrNull(budget.reservedMinor),
      committedMinor: finiteOrNull(budget.committedMinor),
      remainingMinor: finiteOrNull(budget.remainingMinor),
      overBudget: budget.overBudget === true,
      unknownCostCount: Array.isArray(budget.unknownCosts) ? budget.unknownCosts.length : 0,
    },
    failureStats: countFields(status.failureStats, ['consecutiveFailures', 'totalFailures']),
    notificationCounts: {
      delivered: countNumber(status.notificationCounts, 'delivered'),
      digestQueued: countNumber(status.notificationCounts, 'digestQueued'),
    },
    pendingApprovals: {
      count: rawPending.length,
      items: pending,
      truncated: rawPending.length > pending.length,
    },
    stop: stop ? {
      active: stop.active === true,
      source: clipText(stop.source, 32),
      at: clipText(stop.at, 40),
      epoch: finiteOrNull(stop.epoch),
      signaledAt: clipText(stop.signaledAt, 40),
    } : null,
    pendingReconciliation: reconciliation ? {
      reason: clipText(reconciliation.reason, 48),
      taskCount: Array.isArray(reconciliation.taskIds) ? reconciliation.taskIds.length : 0,
    } : null,
    truncated: rawPending.length > pending.length,
  };
}

// ---------------------------------------------------------------------------
// Read-only database readers (SELECT only; never create or update a table)
// ---------------------------------------------------------------------------

/**
 * Bounded aggregate over the persisted emergency_stops table. Reads only
 * counts/status/control/scope identifiers — never reasons, actors, targets or
 * summary JSON. When the additive emergency tables do not exist the reader
 * returns tablesPresent:false and creates nothing.
 */
export function readEmergencySnapshot(db, { limit = GOVERNANCE_DIAGNOSTICS_DEFAULT_LIMIT } = {}) {
  assertLimit(limit);
  if (!tableExists(db, 'emergency_stops')) {
    return {
      available: true, tablesPresent: false, totalCount: 0, activeCount: 0,
      byStatus: { requested: 0, confirmed: 0, resumed: 0 }, activeByControl: {}, active: [], truncated: false,
    };
  }
  const byStatus = { requested: 0, confirmed: 0, resumed: 0 };
  let totalCount = 0;
  for (const row of db.prepare('SELECT status, COUNT(*) AS c FROM emergency_stops GROUP BY status').all()) {
    const count = nonNegativeInt(row.c, 0);
    totalCount += count;
    if (Object.prototype.hasOwnProperty.call(byStatus, row.status)) byStatus[row.status] = count;
  }
  const activeByControl = {};
  for (const row of db.prepare(
    "SELECT control, COUNT(*) AS c FROM emergency_stops WHERE status IN ('requested','confirmed') GROUP BY control ORDER BY control ASC",
  ).all()) {
    if (typeof row.control === 'string' && row.control.length <= 48) activeByControl[row.control] = nonNegativeInt(row.c, 0);
  }
  const active = db.prepare(
    `SELECT id, control, status, scope_type, scope_id, freeze_mode, requested_at
       FROM emergency_stops WHERE status IN ('requested','confirmed')
      ORDER BY requested_at DESC, rowid DESC LIMIT ?`,
  ).all(limit).map((row) => ({
    id: row.id, control: row.control, status: row.status,
    scopeType: row.scope_type, scopeId: row.scope_id,
    freezeMode: row.freeze_mode, requestedAt: row.requested_at,
  }));
  const activeCount = byStatus.requested + byStatus.confirmed;
  return { available: true, tablesPresent: true, totalCount, activeCount, byStatus, activeByControl, active };
}

/**
 * Bounded aggregate over the persisted approvals table without calling
 * ApprovalService.list()/sweepExpired() (which UPDATE pending -> expired).
 * "pendingEffectiveCount" is the number of pending rows whose expires_at is
 * still in the future as of the injected clock; "expiredPendingCount" counts
 * rows the lazy sweep has not yet marked expired.
 */
export function readApprovalsSnapshot(db, { nowMs, limit = GOVERNANCE_DIAGNOSTICS_DEFAULT_LIMIT } = {}) {
  assertLimit(limit);
  if (typeof nowMs !== 'number' || !Number.isFinite(nowMs)) throw new RangeError('nowMs must be a finite epoch millisecond value');
  if (!tableExists(db, 'approvals')) {
    return {
      available: true, tablesPresent: false, totalCount: 0,
      byStatus: { pending: 0, approved: 0, rejected: 0, expired: 0, invalidated: 0 },
      pendingRowCount: 0, pendingEffectiveCount: 0, expiredPendingCount: 0, awaiting: [], truncated: false,
    };
  }
  const nowIso = new Date(Math.floor(nowMs)).toISOString();
  const byStatus = { pending: 0, approved: 0, rejected: 0, expired: 0, invalidated: 0 };
  let totalCount = 0;
  for (const row of db.prepare('SELECT status, COUNT(*) AS c FROM approvals GROUP BY status').all()) {
    const count = nonNegativeInt(row.c, 0);
    totalCount += count;
    if (Object.prototype.hasOwnProperty.call(byStatus, row.status)) byStatus[row.status] = count;
  }
  const expiredPendingCount = nonNegativeInt(db.prepare(
    "SELECT COUNT(*) AS c FROM approvals WHERE status = 'pending' AND julianday(expires_at) IS NOT NULL AND julianday(expires_at) <= julianday(?)",
  ).get(nowIso).c, 0);
  const pendingRowCount = byStatus.pending;
  const pendingEffectiveCount = Math.max(0, pendingRowCount - expiredPendingCount);
  const awaiting = db.prepare(
    `SELECT id, kind, scope, scope_id, expires_at FROM approvals
      WHERE status = 'pending' AND (julianday(expires_at) IS NULL OR julianday(expires_at) > julianday(?))
      ORDER BY CASE WHEN expires_at IS NULL THEN 1 ELSE 0 END, expires_at ASC, id ASC LIMIT ?`,
  ).all(nowIso, limit).map((row) => ({
    id: row.id, kind: row.kind, scope: row.scope, scopeId: row.scope_id, expiresAt: row.expires_at,
  }));
  return {
    available: true, tablesPresent: true, totalCount, byStatus,
    pendingRowCount, pendingEffectiveCount, expiredPendingCount, awaiting,
    truncated: pendingEffectiveCount > awaiting.length,
  };
}

/**
 * Pure restore of the persisted v7.nightshift.state.v1 document through
 * NightShiftController.restore WITHOUT a persist callback. No write occurs.
 * Missing state is the honest idle projection; an unreadable/tampered document
 * answers available:false with a fixed code (never the raw error message).
 */
export function readNightShiftSnapshot(db, { nowMs, limit = GOVERNANCE_DIAGNOSTICS_DEFAULT_LIMIT } = {}) {
  assertLimit(limit);
  if (typeof nowMs !== 'number' || !Number.isFinite(nowMs)) throw new RangeError('nowMs must be a finite epoch millisecond value');
  if (!tableExists(db, 'workforce_settings')) {
    return { available: true, stateKey: GOVERNANCE_NIGHT_SHIFT_STATE_KEY, status: { started: false, status: 'idle' } };
  }
  const row = db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(GOVERNANCE_NIGHT_SHIFT_STATE_KEY) ?? null;
  if (!row) return { available: true, stateKey: GOVERNANCE_NIGHT_SHIFT_STATE_KEY, status: { started: false, status: 'idle' } };
  let parsed;
  try { parsed = JSON.parse(row.value_json); } catch { return { available: false, code: 'nightshift/invalid-state' }; }
  try {
    const controller = NightShiftController.restore(parsed, {
      clock: () => nowMs,
      authorizedActors: [GOVERNANCE_NIGHT_SHIFT_ACTOR],
    });
    return { available: true, stateKey: GOVERNANCE_NIGHT_SHIFT_STATE_KEY, status: controller.status() };
  } catch (error) {
    return { available: false, code: safeCode(error?.code, 'nightshift/invalid-state') };
  }
}

// ---------------------------------------------------------------------------
// Pure deterministic projection
// ---------------------------------------------------------------------------

/**
 * Pure deterministic projection over already-read governance snapshots.
 * Does not touch a database, clock, network or process.
 */
export function buildGovernanceDiagnostics({
  now,
  limit = GOVERNANCE_DIAGNOSTICS_DEFAULT_LIMIT,
  effectiveAuthority = 'legacy',
  legacyBudget = null,
  unifiedSpending = null,
  stopControl = null,
  emergency = null,
  approvals = null,
  nightShift = null,
} = {}) {
  assertLimit(limit);
  if (typeof now !== 'number' || !Number.isFinite(now) || now < 0) {
    throw new RangeError('now must be a finite non-negative epoch millisecond value');
  }
  const nowMs = Math.floor(now);

  const legacy = normalizeLegacyBudget(legacyBudget);
  const unified = normalizeUnifiedSpending(unifiedSpending);
  const stop = normalizeStopControl(stopControl);
  const emg = normalizeEmergency(emergency, limit);
  const appr = normalizeApprovals(approvals, limit);
  const night = normalizeNightShift(nightShift, limit);
  const authority = effectiveAuthority === 'unified' ? 'unified' : 'legacy';

  const findings = [];
  const addFinding = (severity, code, section, message, recommendationCode) => {
    findings.push({
      id: `${code}:${section}`,
      severity, code, section, message,
      recommendation: { code: recommendationCode, text: RECOMMENDATIONS[recommendationCode] ?? null },
      automaticAction: 'none',
    });
  };

  const unavailableSections = [];
  if (!legacy.available) unavailableSections.push('budget.legacy');
  if (!unified.available) unavailableSections.push('budget.unified');
  if (!stop.available) unavailableSections.push('stopControl');
  if (!emg.available) unavailableSections.push('emergency');
  if (!appr.available) unavailableSections.push('approvals');
  if (!night.available) unavailableSections.push('nightShift');
  for (const section of unavailableSections) {
    addFinding('warning', 'section_unavailable', section,
      `${FINDING_TEXT.section_unavailable} Section "${section}" is unavailable.`, 'inspect_section');
  }

  const legacyUnknown = legacy.available && legacy.usage ? legacy.usage.unknownCount : 0;
  const unifiedUnresolved = unified.available ? unified.totals.unresolvedCount : 0;
  if (legacyUnknown > 0 || unifiedUnresolved > 0) {
    addFinding('warning', 'budget_unknown_usage', 'budget',
      `${FINDING_TEXT.budget_unknown_usage} legacyUnknownCount=${legacyUnknown}, unifiedUnresolvedCount=${unifiedUnresolved}.`,
      'reconcile_unknown_usage');
  }
  if (legacy.available && (legacy.limitStates.exhausted > 0 || legacy.limitStates.overrun > 0)) {
    addFinding('warning', 'budget_limit_exhausted', 'budget',
      `${FINDING_TEXT.budget_limit_exhausted} exhausted=${legacy.limitStates.exhausted}, overrun=${legacy.limitStates.overrun}.`,
      'review_budget_limits');
  }
  if (stop.available && stop.display !== null && stop.display !== 'active') {
    addFinding('warning', 'stop_control_barrier_active', 'stopControl',
      `${FINDING_TEXT.stop_control_barrier_active} display=${stop.display}, activeBarrierCount=${stop.activeBarrierCount}.`,
      'review_stop_control');
  }
  if (emg.available && emg.activeCount > 0) {
    addFinding('warning', 'emergency_stop_active', 'emergency',
      `${FINDING_TEXT.emergency_stop_active} activeCount=${emg.activeCount}.`, 'review_emergency_stops');
  }
  if (appr.available && appr.expiredPendingCount > 0) {
    addFinding('warning', 'approvals_expired_pending', 'approvals',
      `${FINDING_TEXT.approvals_expired_pending} expiredPendingCount=${appr.expiredPendingCount}.`, 'review_expired_approvals');
  }
  if (appr.available && appr.pendingEffectiveCount > 0) {
    addFinding('info', 'approvals_pending', 'approvals',
      `${FINDING_TEXT.approvals_pending} pendingEffectiveCount=${appr.pendingEffectiveCount}.`, 'review_approvals');
  }
  if (night.available && night.started === true && night.pendingReconciliation) {
    addFinding('warning', 'night_shift_reconciliation_required', 'nightShift',
      `${FINDING_TEXT.night_shift_reconciliation_required} taskCount=${night.pendingReconciliation.taskCount}.`,
      'review_night_shift_reconciliation');
  }
  if (night.available && night.started === true && night.pendingApprovals.count > 0) {
    addFinding('info', 'night_shift_pending_approvals', 'nightShift',
      `${FINDING_TEXT.night_shift_pending_approvals} count=${night.pendingApprovals.count}.`, 'review_night_shift_approvals');
  }

  const severityOrder = ['critical', 'warning', 'info'];
  findings.sort((a, b) => (SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity])
    || compareText(a.code, b.code) || compareText(a.section, b.section));
  const bySeverity = { critical: 0, warning: 0, info: 0 };
  for (const finding of findings) bySeverity[finding.severity] += 1;

  const actions = new Map();
  for (const finding of findings) {
    if (!actions.has(finding.recommendation.code)) {
      actions.set(finding.recommendation.code, {
        code: finding.recommendation.code,
        text: finding.recommendation.text,
        highestSeverity: finding.severity,
        automatic: false,
      });
    }
  }
  const recommendedOwnerActions = severityOrder.flatMap((severity) => [...actions.values()]
    .filter((action) => action.highestSeverity === severity)
    .sort((a, b) => compareText(a.code, b.code)));

  const truncatedSections = [];
  if (emg.available && emg.truncated) truncatedSections.push('emergency');
  if (appr.available && appr.truncated) truncatedSections.push('approvals');
  if (night.available && night.truncated) truncatedSections.push('nightShift');

  const status = unavailableSections.length > 0
    ? 'degraded'
    : ((bySeverity.critical + bySeverity.warning) > 0 ? 'attention' : 'nominal');

  return {
    schema: GOVERNANCE_DIAGNOSTICS_SCHEMA,
    version: GOVERNANCE_DIAGNOSTICS_VERSION,
    route: { method: 'GET', path: GOVERNANCE_DIAGNOSTICS_PATH },
    readOnly: true,
    advisoryOnly: true,
    actionsAvailable: false,
    automaticActions: [],
    asOf: new Date(nowMs).toISOString(),
    nowMs,
    limits: {
      limit,
      maxLimit: GOVERNANCE_DIAGNOSTICS_MAX_LIMIT,
      truncated: truncatedSections.length > 0,
      truncatedSections,
    },
    summary: {
      status,
      findingCount: findings.length,
      bySeverity,
      unavailableSections,
      sectionAvailability: {
        legacyBudget: legacy.available,
        unifiedSpending: unified.available,
        stopControl: stop.available,
        emergency: emg.available,
        approvals: appr.available,
        nightShift: night.available,
      },
      effectiveBudgetAuthority: authority,
      stopControlDisplay: stop.available ? stop.display : null,
      stopped: stop.available ? stop.stopped : null,
      activeEmergencyStopCount: emg.available ? emg.activeCount : null,
      pendingEffectiveApprovalCount: appr.available ? appr.pendingEffectiveCount : null,
      nightShiftStatus: night.available ? night.status : null,
      nightShiftStarted: night.available ? night.started === true : null,
    },
    budget: {
      effectiveAuthority: authority,
      legacy,
      unified,
    },
    stopControl: stop,
    emergency: emg,
    approvals: appr,
    nightShift: night,
    findings,
    recommendedOwnerActions,
    limitations: LIMITATIONS,
  };
}

// ---------------------------------------------------------------------------
// Route wiring
// ---------------------------------------------------------------------------

function collectLegacyBudget(v7Runtime, nowMs) {
  let status;
  try { status = v7Runtime.status(); } catch { return { available: false, code: 'governance/unavailable' }; }
  if (!isRecord(status) || status.ok !== true) {
    return { available: false, code: safeCode(status?.code, 'v7/state-unreadable') };
  }
  let snapshot = null;
  try {
    snapshot = v7Runtime.ledger && typeof v7Runtime.ledger.snapshot === 'function'
      ? v7Runtime.ledger.snapshot({ at: nowMs }) : null;
  } catch { snapshot = null; }
  let enforcementEnabled = false;
  try { enforcementEnabled = v7Runtime.budgetEnforcement === true; } catch { /* diagnostics only */ }
  return { available: true, status, snapshot, enforcementEnabled };
}

function collectUnifiedSpending(v7Spending) {
  if (!v7Spending || typeof v7Spending.status !== 'function') return { available: false, code: 'governance/not-configured' };
  try { return { available: true, status: v7Spending.status() }; }
  catch (error) { return { available: false, code: safeCode(error?.code, 'v7/spending-state-unreadable') }; }
}

function collectStopControl(v7StopControl) {
  if (!v7StopControl || typeof v7StopControl.statusReadOnly !== 'function') return { available: false, code: 'governance/not-configured' };
  try {
    // isCorrupt() is a read-only raw check. It keeps this diagnostics GET from
    // triggering the existing fail-closed-gate write that status() performs
    // when the persisted ledger is corrupt.
    if (typeof v7StopControl.isCorrupt === 'function' && v7StopControl.isCorrupt()) {
      return { available: false, code: 'stop_control/state_corrupt' };
    }
    // statusReadOnly() re-checks corrupt/missing/diverged state without the
    // status() fail-closed gate write. A diagnostics GET is never a write.
    return { available: true, status: v7StopControl.statusReadOnly() };
  } catch (error) {
    return { available: false, code: safeCode(error?.code, 'stop_control/unavailable') };
  }
}

/**
 * Build the consolidated governance diagnostics report in-process from the
 * existing read-only collectors. Additive W892 extraction: the GET route below
 * and the Operations Center overview read model call this same function so
 * there is one diagnostic definition. It never writes: stop-control uses its
 * read-only projection and the DB snapshots are SELECT-only. Throws on a
 * missing dependency, an invalid limit or an invalid clock.
 */
export function collectV7GovernanceDiagnostics({
  db,
  v7Runtime,
  v7Spending = null,
  v7StopControl = null,
  now = () => Date.now(),
  limit = GOVERNANCE_DIAGNOSTICS_DEFAULT_LIMIT,
} = {}) {
  if (!db || typeof db.prepare !== 'function') throw new TypeError('db is required');
  if (!v7Runtime || typeof v7Runtime.status !== 'function') throw new TypeError('v7Runtime.status is required');
  if (typeof now !== 'function') throw new TypeError('now must be a function');
  assertLimit(limit);
  const nowMs = Math.floor(now());
  if (typeof nowMs !== 'number' || !Number.isFinite(nowMs) || nowMs < 0) {
    const error = new Error('governance diagnostics unavailable');
    error.code = 'governance/clock-invalid';
    throw error;
  }
  const legacyBudget = collectLegacyBudget(v7Runtime, nowMs);
  const unifiedSpending = collectUnifiedSpending(v7Spending);
  const stopControl = collectStopControl(v7StopControl);
  let emergency; let approvals; let nightShift;
  try { emergency = readEmergencySnapshot(db, { limit }); }
  catch { emergency = { available: false, code: 'governance/unavailable' }; }
  try { approvals = readApprovalsSnapshot(db, { nowMs, limit }); }
  catch { approvals = { available: false, code: 'governance/unavailable' }; }
  try { nightShift = readNightShiftSnapshot(db, { nowMs, limit }); }
  catch { nightShift = { available: false, code: 'governance/unavailable' }; }
  const effectiveAuthority = v7Spending && v7Spending.enabled === true ? 'unified' : 'legacy';
  return buildGovernanceDiagnostics({
    now: nowMs, limit, effectiveAuthority,
    legacyBudget, unifiedSpending, stopControl, emergency, approvals, nightShift,
  });
}

/**
 * Register the owner-only, GET-only consolidated governance diagnostics route.
 * The existing central auth gate already answers 401 for signed-out callers and
 * 403 for a signed-in non-owner on every /api/v1/v7/* path that falls through
 * to its instance-owner branch; this module adds no auth bypass. No other HTTP
 * method is registered, so the router answers 404 for owner POST/PUT/PATCH/DELETE.
 */
export function registerV7GovernanceDiagnosticsRoute(app, {
  db,
  v7Runtime,
  v7Spending = null,
  v7StopControl = null,
  now = () => Date.now(),
} = {}) {
  if (!app || typeof app.get !== 'function') throw new TypeError('app.get is required');
  if (!db || typeof db.prepare !== 'function') throw new TypeError('db is required');
  if (!v7Runtime || typeof v7Runtime.status !== 'function') throw new TypeError('v7Runtime.status is required');
  if (typeof now !== 'function') throw new TypeError('now must be a function');

  app.get(GOVERNANCE_DIAGNOSTICS_PATH, (c) => {
    c.header('cache-control', 'no-store');
    try {
      const limit = parseGovernanceDiagnosticsLimit(c.req.query('limit'));
      if (limit === null) {
        return c.json({
          error: `limit must be an integer from 1 to ${GOVERNANCE_DIAGNOSTICS_MAX_LIMIT}`,
          code: 'governance/invalid-limit',
        }, 400);
      }
      return c.json(collectV7GovernanceDiagnostics({ db, v7Runtime, v7Spending, v7StopControl, now, limit }));
    } catch (error) {
      const code = error && error.code === 'governance/clock-invalid' ? 'governance/clock-invalid' : 'governance/unavailable';
      return c.json({ error: 'governance diagnostics unavailable', code }, 500);
    }
  });
}
