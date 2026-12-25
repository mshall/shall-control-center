// C1-SLICE — read-only consolidated governance diagnostics over the existing
// C1 budget ledger, unified SpendingAuthority, stop-control ledger,
// emergency_stops table, approvals table and persisted Night Shift session.
//
// Synthetic only: temp SQLite files under tmpdir, a loopback test IdP, and
// synthetic ids/reasons/titles. No provider, credential, Keychain, live data,
// network, deploy or mutation is involved.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { createApp } from '../src/app.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import { NightShiftController } from '../../../packages/shall-product/src/nightShift.js';
import {
  GOVERNANCE_DIAGNOSTICS_SCHEMA,
  GOVERNANCE_DIAGNOSTICS_VERSION,
  GOVERNANCE_DIAGNOSTICS_PATH,
  GOVERNANCE_DIAGNOSTICS_DEFAULT_LIMIT,
  GOVERNANCE_DIAGNOSTICS_MAX_LIMIT,
  GOVERNANCE_NIGHT_SHIFT_STATE_KEY,
  buildGovernanceDiagnostics,
  parseGovernanceDiagnosticsLimit,
  readEmergencySnapshot,
  readApprovalsSnapshot,
  readNightShiftSnapshot,
} from '../src/governanceDiagnostics.js';

const T = Date.parse('2026-12-25T18:00:00.000Z'); // 22:00 Asia/Dubai — start of the Night Shift window
const iso = (ms) => new Date(ms).toISOString();
const HOUR = 60 * 60 * 1000;

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function tableNames(db) {
  return db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all().map((row) => row.name);
}

// ---------------------------------------------------------------------------
// Pure fixtures: raw snapshots handed to the deterministic builder.
// ---------------------------------------------------------------------------

const ZERO_TOTALS = Object.freeze({
  entryCount: 0, amountMinor: 0, measuredMinor: 0, estimatedMinor: 0, includedMinor: 0,
  tokens: 0, timeMs: 0, unknownCount: 0, unknownResolvedCount: 0, unknownAmountMinor: null,
  complete: true,
  byKind: {
    measured: { count: 0, amountMinor: 0 }, estimated: { count: 0, amountMinor: 0 },
    included: { count: 0, amountMinor: 0 }, unknown: { count: 0, amountMinor: null },
  },
});
const ZERO_OUTSTANDING = Object.freeze({ count: 0, amountMinor: 0, tokens: 0, timeMs: 0 });

function rawLegacy(overrides = {}) {
  return {
    available: true, enforcementEnabled: false,
    status: { ok: true, budget: { revision: 0, currency: 'USD', timezone: 'UTC', limitCount: 0, outstandingCount: 0, outstandingMinor: 0, complete: true } },
    snapshot: { revision: 0, currency: 'USD', timezone: 'UTC', complete: true, totals: { ...ZERO_TOTALS }, outstanding: { ...ZERO_OUTSTANDING }, scopes: [] },
    ...overrides,
  };
}

function rawUnified(overrides = {}) {
  return {
    available: true,
    status: {
      enabled: false, revision: 0, currency: 'USD', timezone: 'UTC', complete: true,
      totals: {
        entryCount: 0, amountMinor: 0, measuredMinor: 0, estimatedMinor: 0, includedMinor: 0,
        tokens: 0, timeMs: 0, unknownCount: 0, unpricedCount: 0, unresolvedCount: 0, complete: true,
      },
      outstanding: { ...ZERO_OUTSTANDING }, budgets: [], outstandingCalls: [], unresolvedCosts: [], subscriptions: [],
      promptReservationCount: 0, outstandingPromptReservationCount: 0,
      executionReservationCount: 0, outstandingExecutionReservationCount: 0,
    },
    ...overrides,
  };
}

function rawStop(overrides = {}) {
  return {
    available: true,
    status: {
      view: {
        at: iso(T), atMs: T, revision: 0, display: 'active', label: 'Active', stopped: false,
        activeBarrierIds: [], barrierKinds: [],
        tasks: { total: 0, active: 0, terminal: 0, completed: 0, failed: 0, cancelled: 0 },
        effects: { total: 0, unresolved: 0, pending: 0, unknown: 0, completed: 0, none: 0, reconciled: 0 },
        acknowledgments: { pending: 0, acknowledged: 0, unsupported: 0, stillRunning: 0, unknown: 0, total: 0 },
        unresolvedTaskIds: [], unresolvedEffectIds: [], unresolvedAckTaskIds: [], unresolvedWorkerIds: [],
        canResume: false,
      },
    },
    ...overrides,
  };
}

function rawEmergency(overrides = {}) {
  return {
    available: true, tablesPresent: true, totalCount: 0, activeCount: 0,
    byStatus: { requested: 0, confirmed: 0, resumed: 0 }, activeByControl: {}, active: [], truncated: false,
    ...overrides,
  };
}

function rawApprovals(overrides = {}) {
  return {
    available: true, tablesPresent: true, totalCount: 0,
    byStatus: { pending: 0, approved: 0, rejected: 0, expired: 0, invalidated: 0 },
    pendingRowCount: 0, pendingEffectiveCount: 0, expiredPendingCount: 0, awaiting: [], truncated: false,
    ...overrides,
  };
}

function rawNightShift(overrides = {}) {
  return { available: true, stateKey: GOVERNANCE_NIGHT_SHIFT_STATE_KEY, status: { started: false, status: 'idle' }, ...overrides };
}

function emptyGovernance() {
  return {
    legacyBudget: rawLegacy(), unifiedSpending: rawUnified(), stopControl: rawStop(),
    emergency: rawEmergency(), approvals: rawApprovals(), nightShift: rawNightShift(),
  };
}

// ---------------------------------------------------------------------------
// Bounds parser
// ---------------------------------------------------------------------------

test('C1 governance diagnostics limit parser: only absent or canonical 1..50 is valid', () => {
  assert.equal(parseGovernanceDiagnosticsLimit(undefined), GOVERNANCE_DIAGNOSTICS_DEFAULT_LIMIT);
  assert.equal(parseGovernanceDiagnosticsLimit('1'), 1);
  assert.equal(parseGovernanceDiagnosticsLimit('50'), GOVERNANCE_DIAGNOSTICS_MAX_LIMIT);
  for (const bad of ['', '0', '51', '100', '1.5', 'abc', '-1', ' 5', '5 ', '1e2', '01', '1,2', 'null']) {
    assert.equal(parseGovernanceDiagnosticsLimit(bad), null, `limit ${JSON.stringify(bad)} must be rejected`);
  }
  assert.throws(() => buildGovernanceDiagnostics({ now: T, limit: 0, ...emptyGovernance() }), RangeError);
  assert.throws(() => buildGovernanceDiagnostics({ now: T, limit: 51, ...emptyGovernance() }), RangeError);
  assert.throws(() => buildGovernanceDiagnostics({ now: NaN, limit: 10, ...emptyGovernance() }), RangeError);
});

// ---------------------------------------------------------------------------
// Pure deterministic projection
// ---------------------------------------------------------------------------

test('C1 governance diagnostics pure: empty snapshot is honest nominal, read-only and offers no automatic action', () => {
  const out = buildGovernanceDiagnostics({ now: T, limit: 10, ...emptyGovernance() });
  assert.equal(out.schema, GOVERNANCE_DIAGNOSTICS_SCHEMA);
  assert.equal(out.version, GOVERNANCE_DIAGNOSTICS_VERSION);
  assert.deepEqual(out.route, { method: 'GET', path: GOVERNANCE_DIAGNOSTICS_PATH });
  assert.equal(out.readOnly, true);
  assert.equal(out.advisoryOnly, true);
  assert.equal(out.actionsAvailable, false);
  assert.deepEqual(out.automaticActions, []);
  assert.equal(out.asOf, iso(T));
  assert.equal(out.nowMs, T);
  assert.deepEqual(out.limits, { limit: 10, maxLimit: 50, truncated: false, truncatedSections: [] });
  assert.equal(out.summary.status, 'nominal');
  assert.equal(out.summary.findingCount, 0);
  assert.deepEqual(out.summary.bySeverity, { critical: 0, warning: 0, info: 0 });
  assert.deepEqual(out.summary.unavailableSections, []);
  assert.equal(out.summary.effectiveBudgetAuthority, 'legacy');
  assert.equal(out.summary.stopControlDisplay, 'active');
  assert.equal(out.summary.stopped, false);
  assert.equal(out.summary.activeEmergencyStopCount, 0);
  assert.equal(out.summary.pendingEffectiveApprovalCount, 0);
  assert.equal(out.summary.nightShiftStatus, 'idle');
  assert.equal(out.summary.nightShiftStarted, false);
  assert.equal(out.budget.effectiveAuthority, 'legacy');
  assert.equal(out.budget.legacy.available, true);
  assert.equal(out.budget.legacy.limitCount, 0);
  assert.equal(out.budget.legacy.outstanding.count, 0);
  assert.equal(out.budget.unified.available, true);
  assert.equal(out.budget.unified.enabled, false);
  assert.equal(out.stopControl.available, true);
  assert.equal(out.stopControl.display, 'active');
  assert.equal(out.stopControl.stopped, false);
  assert.equal(out.emergency.available, true);
  assert.equal(out.emergency.activeCount, 0);
  assert.equal(out.approvals.available, true);
  assert.equal(out.approvals.pendingEffectiveCount, 0);
  assert.equal(out.nightShift.available, true);
  assert.equal(out.nightShift.started, false);
  assert.equal(out.nightShift.status, 'idle');
  assert.deepEqual(out.findings, []);
  assert.deepEqual(out.recommendedOwnerActions, []);
  assert.ok(out.limitations.length >= 6);
  assert.deepEqual(out, buildGovernanceDiagnostics({ now: T, limit: 10, ...clone(emptyGovernance()) }),
    'same inputs and clock produce identical output');
});

test('C1 governance diagnostics pure: findings are ordered, advisory, bounded and never copy raw extras', () => {
  const rich = {
    effectiveAuthority: 'unified',
    legacyBudget: rawLegacy({
      snapshot: {
        revision: 3, currency: 'USD', timezone: 'UTC', complete: false,
        totals: {
          ...ZERO_TOTALS, entryCount: 2, amountMinor: 3, measuredMinor: 3, unknownCount: 1, complete: false,
          byKind: {
            measured: { count: 1, amountMinor: 3 }, estimated: { count: 0, amountMinor: 0 },
            included: { count: 0, amountMinor: 0 }, unknown: { count: 1, amountMinor: null },
          },
        },
        outstanding: { count: 1, amountMinor: 7, tokens: 4, timeMs: 5 },
        scopes: [{ limits: [{ state: 'ok' }, { state: 'exhausted' }, { state: 'overrun' }] }],
      },
      status: { ok: true, budget: { revision: 3, currency: 'USD', timezone: 'UTC', limitCount: 3, outstandingCount: 1, outstandingMinor: 7, complete: false } },
      enforcementEnabled: false,
    }),
    unifiedSpending: rawUnified({
      status: {
        enabled: true, revision: 2, currency: 'USD', timezone: 'UTC', complete: false,
        totals: {
          entryCount: 1, amountMinor: 1, measuredMinor: 1, estimatedMinor: 0, includedMinor: 0, tokens: 3, timeMs: 4,
          unknownCount: 0, unpricedCount: 1, unresolvedCount: 1, complete: false,
        },
        outstanding: { count: 0, amountMinor: 0, tokens: 0, timeMs: 0 }, budgets: [{ id: 'b1' }],
        outstandingCalls: [], unresolvedCosts: [{ usageId: 'u1' }], subscriptions: [],
        promptReservationCount: 2, outstandingPromptReservationCount: 0,
        executionReservationCount: 0, outstandingExecutionReservationCount: 0,
      },
    }),
    stopControl: rawStop({
      status: { view: {
        at: iso(T), atMs: T, revision: 3, display: 'paused', label: 'Paused', stopped: false,
        activeBarrierIds: ['b1'], barrierKinds: ['pause'],
        tasks: { total: 2, active: 1, terminal: 1, completed: 1, failed: 0, cancelled: 0 },
        effects: { total: 1, unresolved: 0, pending: 0, unknown: 0, completed: 1, none: 0, reconciled: 0 },
        acknowledgments: { pending: 0, acknowledged: 1, unsupported: 0, stillRunning: 0, unknown: 0, total: 1 },
        unresolvedTaskIds: ['task-secret-a'], unresolvedEffectIds: [], unresolvedAckTaskIds: [], unresolvedWorkerIds: ['worker-secret'],
        canResume: false,
      } },
    }),
    emergency: rawEmergency({
      totalCount: 2, activeCount: 2, byStatus: { requested: 1, confirmed: 1, resumed: 0 },
      activeByControl: { pause_workspace: 1, stop_current_task: 1 },
      active: [
        { id: 'es_1', control: 'pause_workspace', status: 'confirmed', scopeType: 'workspace', scopeId: 'ws_1', freezeMode: 'all', requestedAt: iso(T - 1000) },
        { id: 'es_2', control: 'stop_current_task', status: 'requested', scopeType: 'task', scopeId: 'task_1', freezeMode: 'all', requestedAt: iso(T - 500) },
      ],
    }),
    approvals: rawApprovals({
      totalCount: 4, byStatus: { pending: 3, approved: 1, rejected: 0, expired: 0, invalidated: 0 },
      pendingRowCount: 3, pendingEffectiveCount: 2, expiredPendingCount: 1,
      awaiting: [
        { id: 'ap_1', kind: 'tool', scope: 'project', scopeId: 'p1', expiresAt: iso(T + 1000) },
        { id: 'ap_2', kind: 'step', scope: 'goal', scopeId: 'g1', expiresAt: iso(T + 2000) },
      ],
    }),
    nightShift: rawNightShift({
      status: {
        started: true, status: 'active', sessionId: 'ns_1', at: iso(T), revision: 5,
        window: { phase: 'open', timezone: 'Asia/Dubai', startAt: iso(T), endAt: iso(T + 8 * HOUR), expiryAt: iso(T + 8 * HOUR) },
        dispatchOpen: false, dispatchBlockedReason: 'waiting_approval',
        counts: { pending: 1, waitingApproval: 2, blocked: 0, inFlight: 0, succeeded: 0, failed: 0, skipped: 0, cancelled: 0 },
        budget: { currency: 'USD', maxSpendMinor: 1000, spentMinor: 0, reservedMinor: 0, committedMinor: 0, remainingMinor: 1000, overBudget: false, unknownCosts: [] },
        failureStats: { consecutiveFailures: 0, totalFailures: 0 }, notificationCounts: { delivered: 0, digestQueue: 0 },
        pendingApprovals: [
          { taskId: 'ns_a', title: 'TOP_SECRET_TITLE', category: 'local_edit', status: 'pending', requestedAt: iso(T), estimatedMaxMinor: 10, digest: 'TOP_SECRET_DIGEST' },
          { taskId: 'ns_b', title: 'TOP_SECRET_TITLE_2', category: 'local_edit', status: 'pending', requestedAt: iso(T), estimatedMaxMinor: 20 },
        ],
        stop: null, pendingReconciliation: { reason: 'restart', taskIds: ['ns_a'] },
      },
    }),
  };
  rich.emergency.active[0].reason = 'TOP_SECRET_EMERGENCY_REASON';
  rich.approvals.awaiting[0].payloadHash = 'TOP_SECRET_APPROVAL_HASH';
  rich.approvals.awaiting[0].requestedBy = 'TOP_SECRET_REQUESTED_BY';
  rich.legacyBudget.extra = 'TOP_SECRET_LEGACY_EXTRA';

  const out = buildGovernanceDiagnostics({ now: T, limit: 1, ...rich });
  assert.equal(out.summary.status, 'attention');
  assert.equal(out.summary.effectiveBudgetAuthority, 'unified');
  assert.equal(out.budget.effectiveAuthority, 'unified');
  assert.deepEqual(out.limits.truncatedSections, ['emergency', 'approvals', 'nightShift']);
  assert.equal(out.limits.truncated, true);
  assert.equal(out.limits.limit, 1);
  assert.equal(out.summary.activeEmergencyStopCount, 2);
  assert.equal(out.summary.pendingEffectiveApprovalCount, 2);
  assert.equal(out.summary.nightShiftStarted, true);
  assert.equal(out.summary.stopControlDisplay, 'paused');

  assert.equal(out.budget.legacy.limitCount, 3);
  assert.equal(out.budget.legacy.outstanding.count, 1);
  assert.equal(out.budget.legacy.usage.amountMinor, 3);
  assert.equal(out.budget.legacy.usage.unknownCount, 1);
  assert.deepEqual(out.budget.legacy.limitStates, { ok: 1, warning: 0, exhausted: 1, overrun: 1, other: 0 });
  assert.equal(out.budget.unified.enabled, true);
  assert.equal(out.budget.unified.budgetCount, 1);
  assert.equal(out.budget.unified.totals.unresolvedCount, 1);
  assert.equal(out.budget.unified.unresolvedCostCount, 1);

  assert.equal(out.stopControl.display, 'paused');
  assert.equal(out.stopControl.activeBarrierCount, 1);
  assert.deepEqual(out.stopControl.barrierKinds, ['pause']);
  assert.deepEqual(out.stopControl.unresolved, { taskCount: 1, effectCount: 0, ackTaskCount: 0, workerCount: 1 });
  assert.equal(out.stopControl.canResume, false);

  assert.equal(out.emergency.activeCount, 2);
  assert.equal(out.emergency.active.length, 1, 'emergency list is capped by limit');
  assert.equal(out.emergency.truncated, true);
  assert.deepEqual(out.emergency.active[0].scope, { type: 'workspace', id: 'ws_1' });
  assert.deepEqual(out.emergency.activeByControl, { pause_workspace: 1, stop_current_task: 1 });

  assert.equal(out.approvals.pendingRowCount, 3);
  assert.equal(out.approvals.pendingEffectiveCount, 2);
  assert.equal(out.approvals.expiredPendingCount, 1);
  assert.equal(out.approvals.awaiting.length, 1, 'awaiting list is capped by limit');
  assert.equal(out.approvals.truncated, true);
  assert.equal(out.approvals.awaiting[0].id, 'ap_1');

  assert.equal(out.nightShift.started, true);
  assert.equal(out.nightShift.status, 'active');
  assert.equal(out.nightShift.counts.waitingApproval, 2);
  assert.equal(out.nightShift.pendingApprovals.count, 2);
  assert.equal(out.nightShift.pendingApprovals.items.length, 1, 'Night Shift pending list is capped by limit');
  assert.equal(out.nightShift.pendingApprovals.truncated, true);
  assert.equal(out.nightShift.pendingApprovals.items[0].taskId, 'ns_a');
  assert.deepEqual(out.nightShift.pendingReconciliation, { reason: 'restart', taskCount: 1 });
  assert.equal(out.nightShift.stop, null);

  const codes = out.findings.map((finding) => finding.code);
  for (const code of [
    'budget_limit_exhausted', 'budget_unknown_usage', 'stop_control_barrier_active', 'emergency_stop_active',
    'approvals_expired_pending', 'approvals_pending', 'night_shift_reconciliation_required', 'night_shift_pending_approvals',
  ]) assert.ok(codes.includes(code), `missing finding ${code}`);
  assert.ok(out.findings.every((finding) => finding.automaticAction === 'none'));
  assert.ok(out.recommendedOwnerActions.every((action) => action.automatic === false && typeof action.text === 'string'));
  assert.ok(out.findings.some((finding) => finding.severity === 'warning'));
  assert.ok(out.findings.some((finding) => finding.severity === 'info'));
  assert.equal(out.summary.findingCount, out.findings.length);
  assert.equal(out.summary.bySeverity.warning + out.summary.bySeverity.info, out.findings.length);

  const text = JSON.stringify(out);
  for (const secret of ['TOP_SECRET_TITLE', 'TOP_SECRET_TITLE_2', 'TOP_SECRET_DIGEST', 'TOP_SECRET_EMERGENCY_REASON',
    'TOP_SECRET_APPROVAL_HASH', 'TOP_SECRET_REQUESTED_BY', 'TOP_SECRET_LEGACY_EXTRA', 'task-secret-a', 'worker-secret']) {
    assert.equal(text.includes(secret), false, `raw extra ${secret} must not be copied into diagnostics`);
  }
  assert.deepEqual(out, buildGovernanceDiagnostics({ now: T, limit: 1, ...clone(rich) }), 'deterministic for same inputs');
});

test('C1 governance diagnostics pure: an unavailable section is reported degraded with a fixed code, never an error echo', () => {
  const out = buildGovernanceDiagnostics({
    now: T, limit: 10, effectiveAuthority: 'legacy',
    legacyBudget: rawLegacy(), unifiedSpending: { available: false, code: 'v7/spending-state-unreadable', message: 'TOP_SECRET_ERROR_MESSAGE' },
    stopControl: { available: false, code: 'stop_control/state_corrupt' },
    emergency: rawEmergency({ available: false, code: 'governance/unavailable' }),
    approvals: rawApprovals(), nightShift: rawNightShift(),
  });
  assert.equal(out.summary.status, 'degraded');
  assert.deepEqual(out.summary.unavailableSections, ['budget.unified', 'stopControl', 'emergency']);
  assert.equal(out.summary.stopControlDisplay, null);
  assert.equal(out.summary.stopped, null);
  assert.equal(out.summary.activeEmergencyStopCount, null);
  assert.equal(out.budget.unified.available, false);
  assert.equal(out.budget.unified.code, 'v7/spending-state-unreadable');
  assert.equal(out.stopControl.code, 'stop_control/state_corrupt');
  const codes = out.findings.filter((finding) => finding.code === 'section_unavailable').map((finding) => finding.section);
  assert.deepEqual(codes, ['budget.unified', 'emergency', 'stopControl'], 'findings sort by severity, code, then section');

  const unavailable = out.summary.unavailableSections;
  assert.deepEqual(unavailable, ['budget.unified', 'stopControl', 'emergency']);
  assert.equal(JSON.stringify(out).includes('TOP_SECRET_ERROR_MESSAGE'), false, 'raw error text is never echoed');
});

// ---------------------------------------------------------------------------
// Readers on a minimal synthetic in-memory database
// ---------------------------------------------------------------------------

function dumpSqlite(db) {
  const names = tableNames(db);
  const out = {};
  for (const name of names) out[name] = db.prepare(`SELECT * FROM "${name.replace(/"/g, '""')}" ORDER BY rowid`).all();
  return JSON.stringify(out);
}

function readerDb() {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE emergency_stops (id TEXT PRIMARY KEY, control TEXT NOT NULL, scope_type TEXT NOT NULL,
      scope_id TEXT NOT NULL, freeze_mode TEXT NOT NULL, status TEXT NOT NULL, requested_at TEXT NOT NULL, reason TEXT);
    CREATE TABLE approvals (id TEXT PRIMARY KEY, kind TEXT NOT NULL, scope TEXT NOT NULL, scope_id TEXT NOT NULL,
      payload_hash TEXT NOT NULL, status TEXT NOT NULL, requested_by TEXT, expires_at TEXT);
    CREATE TABLE workforce_settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at TEXT NOT NULL);
  `);
  return db;
}

test('C1 governance readers: bounded aggregates over synthetic rows are read-only and never sweep or copy raw fields', () => {
  const db = readerDb();
  try {
    db.prepare("INSERT INTO emergency_stops (id, control, scope_type, scope_id, freeze_mode, status, requested_at, reason) VALUES (?,?,?,?,?,?,?,?)")
      .run('es_c', 'pause_workspace', 'workspace', 'ws_1', 'all', 'confirmed', iso(T - 2000), 'TOP_SECRET_EMERGENCY_REASON');
    db.prepare("INSERT INTO emergency_stops (id, control, scope_type, scope_id, freeze_mode, status, requested_at, reason) VALUES (?,?,?,?,?,?,?,?)")
      .run('es_r', 'stop_current_task', 'task', 'task_1', 'all', 'requested', iso(T - 1000), 'TOP_SECRET_EMERGENCY_REASON_2');
    db.prepare("INSERT INTO emergency_stops (id, control, scope_type, scope_id, freeze_mode, status, requested_at, reason) VALUES (?,?,?,?,?,?,?,?)")
      .run('es_old', 'pause_workspace', 'workspace', 'ws_1', 'all', 'resumed', iso(T - 3000), 'TOP_SECRET_EMERGENCY_REASON_3');

    const approvals = [
      ['ap_eff', 'tool', 'project', 'p1', 'hash_eff', 'pending', 'owner', iso(T + HOUR)],
      ['ap_exp', 'tool', 'project', 'p1', 'hash_exp', 'pending', 'owner', iso(T - HOUR)],
      ['ap_ok', 'tool', 'project', 'p2', 'hash_ok', 'approved', 'owner', iso(T + HOUR)],
      ['ap_null', 'step', 'goal', 'g1', 'hash_null', 'pending', 'owner', null],
    ];
    for (const row of approvals) {
      db.prepare('INSERT INTO approvals (id, kind, scope, scope_id, payload_hash, status, requested_by, expires_at) VALUES (?,?,?,?,?,?,?,?)').run(...row);
    }

    const before = dumpSqlite(db);
    const emergency = readEmergencySnapshot(db, { limit: 1 });
    assert.equal(emergency.tablesPresent, true);
    assert.equal(emergency.totalCount, 3);
    assert.equal(emergency.activeCount, 2);
    assert.deepEqual(emergency.byStatus, { requested: 1, confirmed: 1, resumed: 1 });
    assert.deepEqual(emergency.activeByControl, { pause_workspace: 1, stop_current_task: 1 });
    assert.equal(emergency.active.length, 1, 'LIMIT bounds the active stop list');
    assert.equal(emergency.active[0].id, 'es_r', 'newest requested_at first');
    const emergencyText = JSON.stringify(emergency);
    assert.equal(emergencyText.includes('TOP_SECRET_EMERGENCY_REASON'), false, 'reasons are never read into the snapshot');
    assert.equal(Object.hasOwn(emergency.active[0], 'reason'), false);

    const expiredApproval = db.prepare("SELECT status FROM approvals WHERE id = 'ap_exp'").get().status;
    const appr = readApprovalsSnapshot(db, { nowMs: T, limit: 1 });
    assert.equal(appr.tablesPresent, true);
    assert.equal(appr.totalCount, 4);
    assert.deepEqual(appr.byStatus, { pending: 3, approved: 1, rejected: 0, expired: 0, invalidated: 0 });
    assert.equal(appr.pendingRowCount, 3);
    assert.equal(appr.expiredPendingCount, 1);
    assert.equal(appr.pendingEffectiveCount, 2);
    assert.equal(appr.awaiting.length, 1);
    assert.equal(appr.awaiting[0].id, 'ap_eff', 'the unexpired pending row is listed first');
    assert.equal(JSON.stringify(appr).includes('hash_eff'), false, 'payload hashes are never copied');
    assert.equal(JSON.stringify(appr).includes('requestedBy'), false);
    assert.equal(db.prepare("SELECT status FROM approvals WHERE id = 'ap_exp'").get().status, 'pending',
      'the reader must not perform the lazy pending -> expired sweep');
    assert.equal(db.prepare("SELECT status FROM approvals WHERE id = 'ap_exp'").get().status, expiredApproval);

    // Null-expiry pending rows are still effective; both pending rows are listed when unbounded by limit.
    const all = readApprovalsSnapshot(db, { nowMs: T, limit: 50 });
    assert.deepEqual(all.awaiting.map((row) => row.id), ['ap_eff', 'ap_null']);
    assert.equal(all.truncated, false);

    assert.equal(dumpSqlite(db), before, 'readers changed no row and created no table');
  } finally {
    db.close();
  }
});

test('C1 governance readers: absent lazy tables stay absent and return honest empty projections', () => {
  const db = new DatabaseSync(':memory:');
  try {
    assert.deepEqual(tableNames(db), []);
    const emergency = readEmergencySnapshot(db, { limit: 5 });
    assert.equal(emergency.tablesPresent, false);
    assert.equal(emergency.available, true);
    assert.equal(emergency.activeCount, 0);
    assert.deepEqual(emergency.active, []);
    const appr = readApprovalsSnapshot(db, { nowMs: T, limit: 5 });
    assert.equal(appr.tablesPresent, false);
    assert.equal(appr.pendingEffectiveCount, 0);
    const night = readNightShiftSnapshot(db, { nowMs: T, limit: 5 });
    assert.equal(night.available, true);
    assert.equal(night.status.started, false);
    assert.equal(night.status.status, 'idle');
    assert.deepEqual(tableNames(db), [], 'no reader created a table');
  } finally {
    db.close();
  }
});

test('C1 governance reader: Night Shift state is restored without a persist callback and tampering reports a fixed unavailable code', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('CREATE TABLE workforce_settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at TEXT NOT NULL)');
    const cfg = {
      ownerId: 'owner', workspaceId: 'ws_1', selectedProjects: ['p1'],
      allowedTools: ['read_file', 'write_docs'], window: { timezone: 'Asia/Dubai', startLocal: '22:00', endLocal: '06:00' },
      maxSpendMinor: 1000, currency: 'USD', maxRetries: 2, maxParallelism: 2,
      notificationExceptions: ['approval_needed', 'stop_confirmed', 'blocked'], stopRules: { maxConsecutiveFailures: 3 },
    };
    const tasks = [
      { id: 'ns_a', title: 'Synthetic Night Shift secret title', projectId: 'p1', category: 'local_edit', tools: ['read_file'], estimatedMaxMinor: 10, requiresApproval: true },
      { id: 'ns_b', title: 'Synthetic Night Shift free task', projectId: 'p1', category: 'local_edit', tools: ['read_file'], estimatedMaxMinor: 5 },
    ];
    const host = { checkedAt: iso(T), checks: ['awake', 'power', 'disk', 'runtime'].map((name) => ({ name, ok: true })) };
    const controller = new NightShiftController({ clock: () => T });
    const preview = controller.preview({ config: cfg, tasks, hostReadiness: host });
    assert.equal(preview.ready, true);
    controller.start({ config: cfg, tasks, hostReadiness: host, previewDigest: preview.previewDigest, explicitStart: true, actor: 'owner' });
    db.prepare('INSERT INTO workforce_settings (key, value_json, updated_at) VALUES (?,?,?)')
      .run(GOVERNANCE_NIGHT_SHIFT_STATE_KEY, controller.serialize(), iso(T));

    const before = dumpSqlite(db);
    const night = readNightShiftSnapshot(db, { nowMs: T, limit: 1 });
    assert.equal(night.available, true);
    assert.equal(night.status.started, true);
    assert.equal(night.status.status, 'active');
    assert.equal(night.status.counts.waitingApproval, 1);
    assert.equal(night.status.pendingApprovals.length, 1);
    assert.equal(night.status.pendingApprovals[0].taskId, 'ns_a');
    assert.equal(dumpSqlite(db), before, 'pure restore without persist must leave the state row byte-identical');

    db.prepare('UPDATE workforce_settings SET value_json = ? WHERE key = ?').run('{"not":"a-night-shift-document"}', GOVERNANCE_NIGHT_SHIFT_STATE_KEY);
    const tampered = readNightShiftSnapshot(db, { nowMs: T, limit: 1 });
    assert.equal(tampered.available, false);
    assert.equal(tampered.code, 'nightshift/invalid-state');
    assert.equal(typeof tampered.message, 'undefined');
  } finally {
    db.close();
  }
});

// ---------------------------------------------------------------------------
// Real createApp HTTP proof: central owner auth, GET-only, strict bounds,
// deterministic read-only projection and no governance-state mutation.
// ---------------------------------------------------------------------------

const CLIENT_ID = '1234567890-w733c1.apps.googleusercontent.com';
// Synthetic, non-live local test IdP secret (assembled from parts).
const CLIENT_SECRET = ['w733', 'c1', 'test-only-secret'].join('-');
const REDIRECT_URI = 'http://127.0.0.1:43169/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-owner-w733c1', email: 'w733c1-owner@example.invalid', email_verified: true,
  name: 'W733C1 Owner', picture: 'https://example.invalid/w733c1-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-second-w733c1', email: 'w733c1-second@example.invalid', email_verified: true,
  name: 'W733C1 Second', picture: 'https://example.invalid/w733c1-second.png',
});
const AUTH_ENV = Object.freeze({
  SHALL_GOOGLE_CLIENT_ID: CLIENT_ID,
  SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
  SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI,
  SHALL_AUTH_TEST_IDP: '1',
  SHALL_AUTH_TEST_DATA: '1',
});

function setCookieValue(response, name) {
  for (const line of response.headers.getSetCookie()) {
    const [pair] = line.split(';');
    const eq = pair.indexOf('=');
    if (pair.slice(0, eq).trim() === name) return pair.slice(eq + 1).trim();
  }
  return null;
}

async function httpCall(app, method, path, { cookie, body, headers = {} } = {}) {
  const init = { method, headers: { ...headers } };
  if (cookie) init.headers.cookie = cookie;
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const response = await app.request(`http://localhost${path}`, init);
  const text = await response.text();
  let parsed = null;
  try { parsed = text ? JSON.parse(text) : null; } catch { parsed = null; }
  return { status: response.status, body: parsed, text, headers: response.headers };
}

async function signIn(app, { params = {} } = {}) {
  const start = await httpCall(app, 'POST', '/api/v1/auth/google/start', { body: { returnTo: '/v3' } });
  assert.equal(start.status, 200, `auth start failed: ${start.text.slice(0, 300)}`);
  const binding = setCookieValue(start, 'shall_auth_binding');
  assert.ok(binding, 'auth start must set a binding cookie');
  const authorizeUrl = new URL(start.body.authorizationUrl);
  for (const [key, value] of Object.entries(params)) authorizeUrl.searchParams.set(key, String(value));
  const response = await fetch(authorizeUrl, { redirect: 'manual' });
  assert.equal(response.status, 302, `loopback IdP authorize returned ${response.status}`);
  const callback = new URL(response.headers.get('location'));
  const callbackResponse = await app.request(`http://localhost${callback.pathname}${callback.search}`, {
    headers: { cookie: `shall_auth_binding=${binding}` },
  });
  assert.equal(callbackResponse.status, 302, `auth callback failed: ${await callbackResponse.clone().text()}`);
  const session = setCookieValue(callbackResponse, 'shall_web_session');
  assert.ok(session, 'auth callback must set a session cookie');
  return { cookie: `shall_web_session=${session}` };
}

async function linkIdentity(runtime, { subject, ownerUserId = runtime.bootstrap.owner.id }) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w733c1-synthetic-test-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId, issuer: ISSUER, subject, idempotencyKey: `w733c1-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w733c1-synthetic-test-identity' },
  });
}

// Governance-state footprint: all table row counts plus the full rows of the
// governance tables/state rows. `shall_account_sessions` is deliberately only
// counted (the auth layer slides last_seen_at / idle_expires_at on every
// authenticated request — that is pre-existing auth behaviour, not this route).
function governanceFootprint(db) {
  const names = tableNames(db);
  const counts = {};
  for (const name of names) {
    const safe = String(name).replace(/"/g, '""');
    counts[name] = db.prepare(`SELECT COUNT(*) AS c FROM "${safe}"`).get().c;
  }
  const safeAll = (name) => {
    if (!names.includes(name)) return [];
    const safe = String(name).replace(/"/g, '""');
    return db.prepare(`SELECT * FROM "${safe}" ORDER BY rowid`).all();
  };
  return JSON.stringify({
    names, counts,
    workforceSettings: db.prepare('SELECT key, value_json, updated_at FROM workforce_settings ORDER BY key').all(),
    approvals: safeAll('approvals'),
    emergencyStops: safeAll('emergency_stops'),
    emergencyFreezeScopes: safeAll('emergency_freeze_scopes'),
    emergencyStopTargets: safeAll('emergency_stop_targets'),
    emergencyStopEvents: safeAll('emergency_stop_events'),
    stopControlGates: safeAll('stop_control_gates'),
    auditCount: names.includes('audit_events') ? db.prepare('SELECT COUNT(*) AS c FROM audit_events').get().c : null,
  });
}

function nightShiftSeed({ ownerId, workspaceId, projectId }) {
  const cfg = {
    ownerId, workspaceId, selectedProjects: [projectId],
    allowedTools: ['read_file', 'write_docs'],
    window: { timezone: 'Asia/Dubai', startLocal: '22:00', endLocal: '06:00' },
    maxSpendMinor: 1000, currency: 'USD', maxRetries: 2, maxParallelism: 2,
    notificationExceptions: ['approval_needed', 'stop_confirmed', 'blocked'],
    stopRules: { maxConsecutiveFailures: 3 },
  };
  const tasks = [
    { id: 'ns_a', title: 'TOP_SECRET_NIGHT_SHIFT_TITLE_A', projectId, category: 'local_edit', tools: ['read_file'], estimatedMaxMinor: 10, requiresApproval: true },
    { id: 'ns_b', title: 'TOP_SECRET_NIGHT_SHIFT_TITLE_B', projectId, category: 'local_edit', tools: ['read_file'], estimatedMaxMinor: 20, requiresApproval: true },
    { id: 'ns_c', title: 'TOP_SECRET_NIGHT_SHIFT_TITLE_C', projectId, category: 'local_edit', tools: ['read_file'], estimatedMaxMinor: 30 },
  ];
  const host = { checkedAt: iso(T), checks: ['awake', 'power', 'disk', 'runtime'].map((name) => ({ name, ok: true })) };
  const controller = new NightShiftController({ clock: () => T });
  const preview = controller.preview({ config: cfg, tasks, hostReadiness: host });
  assert.equal(preview.ready, true, `night shift preview not ready: ${JSON.stringify(preview.blockers)}`);
  controller.start({ config: cfg, tasks, hostReadiness: host, previewDigest: preview.previewDigest, explicitStart: true, actor: 'owner' });
  return controller.serialize();
}

async function withAuthRuntime(run) {
  const savedEnv = new Map(
    Object.keys(process.env).filter((key) => key.startsWith('SHALL_')).map((key) => [key, process.env[key]]),
  );
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];

  const previousTestIdp = process.env.SHALL_TEST_ONLY_IDP;
  process.env.SHALL_TEST_ONLY_IDP = '1';
  let provider; let dir; let runtime;
  try {
    provider = await startLoopbackTestIdentityProvider({
      clientId: CLIENT_ID, redirectUri: REDIRECT_URI, clientSecret: CLIENT_SECRET,
      users: [OWNER_USER, SECOND_USER], issuer: ISSUER,
    });
    if (previousTestIdp === undefined) delete process.env.SHALL_TEST_ONLY_IDP;
    else process.env.SHALL_TEST_ONLY_IDP = previousTestIdp;
    Object.assign(process.env, AUTH_ENV);

    dir = mkdtempSync(join(tmpdir(), 'shall-c1-governance-http-'));
    const clock = { now: T };
    runtime = createApp({
      dbPath: join(dir, 'runtime.sqlite'), dataDir: dir, autoStartScheduler: false,
      authTestIdp: provider, v7Now: () => clock.now, v7HostResourceFacts: () => ({}),
      v7WatchdogTickMs: 0,
      pluginConnectionVaultFactory: () => { throw new Error('W733C1 keychain-free test: plugin credential vault must never be created'); },
    });
    const { app, db, bootstrap } = runtime;

    await linkIdentity(runtime, { subject: OWNER_USER.sub });
    const owner = await signIn(app);
    const ownerRow = db.prepare('SELECT tenant_id FROM users WHERE id = ?').get(bootstrap.owner.id);
    db.prepare("INSERT INTO organizations (id, tenant_id, name) VALUES ('o_w733c1_second', ?, 'W733C1 Second Org')")
      .run(ownerRow.tenant_id);
    db.prepare("INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES ('u_w733c1_second', ?, ?, 'W733C1 Second', 'org_owner', 'active')")
      .run(ownerRow.tenant_id, SECOND_USER.email);
    db.prepare("INSERT INTO org_members (org_id, user_id, org_role) VALUES ('o_w733c1_second', 'u_w733c1_second', 'org_owner')").run();
    db.prepare("INSERT INTO workspaces (id, org_id, name) VALUES ('w_w733c1_second', 'o_w733c1_second', 'W733C1 Second Workspace')").run();
    await linkIdentity(runtime, { subject: SECOND_USER.sub, ownerUserId: 'u_w733c1_second' });
    const second = await signIn(app, { params: { test_user: '1' } });

    return await run({ runtime, app, db, bootstrap, dir, clock, owner, second });
  } finally {
    if (runtime) {
      try { await runtime.scheduler?.stop?.({ timeoutMs: 100 }); } catch { /* not started */ }
      try { runtime.db.close(); } catch { /* already closed */ }
    }
    if (dir) { try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ } }
    if (provider) { try { await provider.close(); } catch { /* best effort */ } }
    if (previousTestIdp === undefined) delete process.env.SHALL_TEST_ONLY_IDP;
    else process.env.SHALL_TEST_ONLY_IDP = previousTestIdp;
    for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
    for (const [key, value] of savedEnv) process.env[key] = value;
  }
}

test('C1 governance diagnostics HTTP: central owner auth 401/403/200, GET-only 404, strict limit, deterministic read-only projection and no state mutation', async () => {
  await withAuthRuntime(async ({ runtime, app, db, bootstrap, clock, owner, second }) => {
    const path = GOVERNANCE_DIAGNOSTICS_PATH;

    // --- central auth gate + GET-only before any governance state is seeded ---
    let res = await httpCall(app, 'GET', path);
    assert.equal(res.status, 401);
    assert.equal(res.body.code, 'auth/not-signed-in');
    assert.equal(res.body.summary, undefined);

    res = await httpCall(app, 'GET', path, { cookie: second.cookie });
    assert.equal(res.status, 403);
    assert.equal(res.body.code, 'authz/route-not-wired');
    assert.equal(res.body.summary, undefined);

    res = await httpCall(app, 'POST', path, { cookie: second.cookie, body: {} });
    assert.equal(res.status, 403, 'non-owner is denied before the method branch');

    res = await httpCall(app, 'GET', path, { cookie: owner.cookie });
    assert.equal(res.status, 200, res.text.slice(0, 500));
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.body.schema, GOVERNANCE_DIAGNOSTICS_SCHEMA);
    assert.equal(res.body.version, GOVERNANCE_DIAGNOSTICS_VERSION);
    assert.equal(res.body.readOnly, true);
    assert.equal(res.body.advisoryOnly, true);
    assert.equal(res.body.actionsAvailable, false);
    assert.deepEqual(res.body.automaticActions, []);
    assert.equal(res.body.asOf, iso(T));
    assert.equal(res.body.summary.status, 'nominal');
    assert.equal(res.body.summary.findingCount, 0);
    assert.deepEqual(res.body.findings, []);
    assert.equal(res.body.budget.legacy.available, true);
    assert.equal(res.body.budget.legacy.limitCount, 0);
    assert.equal(res.body.budget.unified.available, true);
    assert.equal(res.body.budget.unified.enabled, false);
    assert.equal(res.body.stopControl.available, true);
    assert.equal(res.body.stopControl.display, 'active');
    assert.equal(res.body.emergency.available, true);
    assert.equal(res.body.emergency.activeCount, 0);
    assert.equal(res.body.approvals.available, true);
    assert.equal(res.body.approvals.totalCount, 0);
    assert.equal(res.body.nightShift.available, true);
    assert.equal(res.body.nightShift.started, false);
    assert.equal(res.body.nightShift.status, 'idle');

    res = await httpCall(app, 'POST', path, { cookie: owner.cookie, body: { limit: 1, action: 'approve' } });
    assert.equal(res.status, 404, 'owner non-GET has no route (GET-only surface)');
    res = await httpCall(app, 'DELETE', path, { cookie: owner.cookie });
    assert.equal(res.status, 404);

    for (const raw of ['0', '51', '101', 'abc', '1.5', '', '-1', '01']) {
      res = await httpCall(app, 'GET', `${path}?limit=${encodeURIComponent(raw)}`, { cookie: owner.cookie });
      assert.equal(res.status, 400, `limit ${JSON.stringify(raw)}`);
      assert.equal(res.body.code, 'governance/invalid-limit');
      assert.equal(res.body.summary, undefined);
    }

    res = await httpCall(app, 'GET', `${path}?limit=1&now=0&ownerId=attacker&effectiveAuthority=unified&automaticActions=approve`, { cookie: owner.cookie });
    assert.equal(res.status, 200);
    assert.equal(res.body.limits.limit, 1);
    assert.equal(res.body.nowMs, T, 'the server clock cannot be supplied by the request');
    assert.equal(res.body.asOf, iso(T));
    assert.equal(res.body.budget.effectiveAuthority, 'legacy', 'the authority flag cannot be supplied by the request');
    assert.deepEqual(res.body.automaticActions, []);

    res = await httpCall(app, 'GET', path, { cookie: owner.cookie, headers: { 'x-shall-owner-id': 'attacker', 'x-shall-role': 'owner' } });
    assert.equal(res.status, 400);
    assert.equal(res.body.code, 'principal/self-asserted-identity');

    // --- seed real synthetic C1 state through the existing modules/routes ---
    res = await httpCall(app, 'POST', '/api/v1/projects', { cookie: owner.cookie, body: { name: 'C1 Governance Diagnostics Project', workspaceId: bootstrap.workspaceId } });
    assert.equal(res.status, 201, res.text.slice(0, 500));
    const projectId = res.body.project.id;

    // legacy budget ledger: one limit, one reconciled usage and one outstanding hold
    res = await httpCall(app, 'POST', '/api/v1/v7/budget/limits', { cookie: owner.cookie, body: { scope: 'account', scopeId: bootstrap.owner.id, dailyMinor: 5000, monthlyMinor: 5000 } });
    assert.equal(res.status, 201, res.text.slice(0, 500));
    const reserveOne = runtime.v7Runtime.budget.reserve({
      scope: { accountId: bootstrap.owner.id }, category: 'prompt', pricing: 'fixed', estimatedMaxMinor: 5,
    });
    assert.equal(reserveOne.allowed, true, JSON.stringify(reserveOne));
    const reconciled = runtime.v7Runtime.budget.reconcile(reserveOne.reservationId, { amountMinor: 3 });
    assert.equal(reconciled.reconciled, true, JSON.stringify(reconciled));
    const reserveTwo = runtime.v7Runtime.budget.reserve({
      scope: { accountId: bootstrap.owner.id }, category: 'prompt', pricing: 'fixed', estimatedMaxMinor: 7,
    });
    assert.equal(reserveTwo.allowed, true, JSON.stringify(reserveTwo));

    // approvals inbox: 2 effective pending + 1 expired-but-unswept pending + 1 approved
    const approvalSecret = 'TOP_SECRET_APPROVAL_PAYLOAD';
    const apOne = runtime.approvals.request({ kind: 'tool', scope: 'project', scopeId: projectId, payload: { note: approvalSecret }, requestedBy: 'owner', ttlMs: HOUR });
    const apTwo = runtime.approvals.request({ kind: 'tool', scope: 'project', scopeId: projectId, payload: { note: `${approvalSecret}_2` }, requestedBy: 'owner', ttlMs: HOUR });
    const apExpired = runtime.approvals.request({ kind: 'tool', scope: 'project', scopeId: projectId, payload: { note: `${approvalSecret}_expired` }, requestedBy: 'owner', ttlMs: HOUR });
    const apApproved = runtime.approvals.request({ kind: 'tool', scope: 'project', scopeId: projectId, payload: { note: `${approvalSecret}_approved` }, requestedBy: 'owner', ttlMs: HOUR });
    db.prepare('UPDATE approvals SET expires_at = ? WHERE id = ?').run(iso(T + HOUR), apOne.id);
    db.prepare('UPDATE approvals SET expires_at = ? WHERE id = ?').run(iso(T + 2 * HOUR), apTwo.id);
    db.prepare('UPDATE approvals SET expires_at = ? WHERE id = ?').run(iso(T - 1000), apExpired.id);
    db.prepare('UPDATE approvals SET expires_at = ? WHERE id = ?').run(iso(T + HOUR), apApproved.id);
    runtime.approvals.decide(apApproved.id, { decision: 'approved', decidedBy: 'owner' });

    // emergency stop: active workspace pause with a secret reason that must not be echoed
    const emergencyReason = 'TOP_SECRET_EMERGENCY_REASON';
    res = await httpCall(app, 'POST', '/api/v1/emergency/stops', { cookie: owner.cookie, body: { control: 'pause_workspace', scope: 'workspace', scopeId: bootstrap.workspaceId, reason: emergencyReason } });
    assert.equal(res.status, 201, res.text.slice(0, 500));

    // stop-control ledger: an explicit pause barrier with another secret reason
    const stopReason = 'TOP_SECRET_STOP_CONTROL_REASON';
    res = await httpCall(app, 'POST', '/api/v1/v7/stop-control/request', { cookie: owner.cookie, body: { kind: 'pause', scope: { type: 'global' }, reason: stopReason } });
    assert.equal(res.status, 201, res.text.slice(0, 500));

    // Night Shift: a real persisted controller document with two approval-gated tasks
    db.prepare('INSERT INTO workforce_settings (key, value_json, updated_at) VALUES (?,?,?)')
      .run(GOVERNANCE_NIGHT_SHIFT_STATE_KEY, nightShiftSeed({ ownerId: bootstrap.owner.id, workspaceId: bootstrap.workspaceId, projectId }), iso(T));

    const seededFootprint = governanceFootprint(db);

    const first = await httpCall(app, 'GET', path, { cookie: owner.cookie });
    assert.equal(first.status, 200, first.text.slice(0, 500));
    assert.equal(first.body.schema, GOVERNANCE_DIAGNOSTICS_SCHEMA);
    assert.equal(first.body.summary.status, 'attention');

    // budget summary
    assert.equal(first.body.budget.legacy.limitCount, 1);
    assert.equal(first.body.budget.legacy.outstanding.count, 1);
    assert.equal(first.body.budget.legacy.outstanding.amountMinor, 7);
    assert.equal(first.body.budget.legacy.usage.entryCount, 1);
    assert.equal(first.body.budget.legacy.usage.amountMinor, 3);
    assert.equal(first.body.budget.legacy.usage.unknownCount, 0);
    assert.equal(first.body.budget.legacy.limitStates.ok, 1);

    // approvals counts and bounded inbox projection
    assert.equal(first.body.approvals.totalCount, 4);
    assert.equal(first.body.approvals.byStatus.pending, 3);
    assert.equal(first.body.approvals.byStatus.approved, 1);
    assert.equal(first.body.approvals.pendingRowCount, 3);
    assert.equal(first.body.approvals.expiredPendingCount, 1);
    assert.equal(first.body.approvals.pendingEffectiveCount, 2);
    assert.equal(first.body.approvals.awaiting.length, 2);
    assert.deepEqual(first.body.approvals.awaiting.map((row) => row.id), [apOne.id, apTwo.id]);
    assert.equal(first.body.approvals.truncated, false);
    assert.equal(db.prepare('SELECT status FROM approvals WHERE id = ?').get(apExpired.id).status, 'pending',
      'the diagnostics GET did not sweep the expired pending approval');

    // emergency + stop-control state
    assert.equal(first.body.emergency.activeCount, 1);
    assert.equal(first.body.emergency.byStatus.requested + first.body.emergency.byStatus.confirmed, 1);
    assert.equal(first.body.emergency.active.length, 1);
    assert.equal(first.body.emergency.active[0].control, 'pause_workspace');
    assert.deepEqual(first.body.emergency.active[0].scope, { type: 'workspace', id: bootstrap.workspaceId });
    assert.equal(first.body.stopControl.display, 'paused');
    assert.equal(first.body.stopControl.stopped, false);
    assert.equal(first.body.stopControl.activeBarrierCount, 1);
    assert.deepEqual(first.body.stopControl.barrierKinds, ['pause']);
    assert.equal(first.body.summary.stopControlDisplay, 'paused');
    assert.equal(first.body.summary.activeEmergencyStopCount, 1);

    // Night Shift state from the persisted document
    assert.equal(first.body.nightShift.started, true);
    assert.equal(first.body.nightShift.status, 'active');
    assert.equal(first.body.nightShift.window.phase, 'open');
    assert.equal(first.body.nightShift.counts.waitingApproval, 2);
    assert.equal(first.body.nightShift.counts.pending, 1);
    assert.equal(first.body.nightShift.pendingApprovals.count, 2);
    assert.equal(first.body.nightShift.pendingApprovals.items.length, 2);
    assert.deepEqual(first.body.nightShift.pendingApprovals.items.map((item) => item.taskId), ['ns_a', 'ns_b']);
    assert.equal(first.body.nightShift.budget.maxSpendMinor, 1000);
    assert.equal(first.body.nightShift.budget.spentMinor, 0);

    const codes = first.body.findings.map((finding) => finding.code);
    for (const code of ['emergency_stop_active', 'stop_control_barrier_active', 'approvals_expired_pending', 'approvals_pending', 'night_shift_pending_approvals']) {
      assert.ok(codes.includes(code), `missing finding ${code}; got ${codes.join(',')}`);
    }
    assert.equal(codes.includes('budget_unknown_usage'), false);
    assert.ok(first.body.findings.every((finding) => finding.automaticAction === 'none'));
    assert.ok(first.body.recommendedOwnerActions.length > 0);
    assert.ok(first.body.recommendedOwnerActions.every((action) => action.automatic === false));

    // no sensitive / secret / config raw data echoed
    for (const secret of [approvalSecret, emergencyReason, stopReason, 'TOP_SECRET_NIGHT_SHIFT_TITLE_A', 'TOP_SECRET_NIGHT_SHIFT_TITLE_B', 'TOP_SECRET_NIGHT_SHIFT_TITLE_C']) {
      assert.equal(first.text.includes(secret), false, `response must not echo ${secret}`);
    }
    assert.equal(first.text.includes('payload_hash'), false, 'approval payload hashes are never returned');
    assert.equal(first.text.includes('"requestedBy"'), false);
    assert.equal(first.text.includes('"reason"'), false, 'raw stop reasons are never returned');

    // strict ?limit=1 bounds every list while counts stay exact
    const bounded = await httpCall(app, 'GET', `${path}?limit=1`, { cookie: owner.cookie });
    assert.equal(bounded.status, 200);
    assert.equal(bounded.body.limits.limit, 1);
    assert.equal(bounded.body.limits.truncated, true);
    assert.deepEqual(bounded.body.limits.truncatedSections, ['approvals', 'nightShift']);
    assert.equal(bounded.body.approvals.awaiting.length, 1);
    assert.equal(bounded.body.approvals.pendingEffectiveCount, 2);
    assert.equal(bounded.body.nightShift.pendingApprovals.items.length, 1);
    assert.equal(bounded.body.nightShift.pendingApprovals.count, 2);
    assert.equal(bounded.body.approvals.truncated, true);
    assert.equal(bounded.body.nightShift.truncated, true);

    // auth and method semantics unchanged after seeding
    assert.equal((await httpCall(app, 'GET', path)).status, 401);
    assert.equal((await httpCall(app, 'GET', path, { cookie: second.cookie })).status, 403);
    assert.equal((await httpCall(app, 'POST', path, { cookie: owner.cookie, body: {} })).status, 404);
    assert.equal((await httpCall(app, 'GET', `${path}?limit=0`, { cookie: owner.cookie })).status, 400);

    // deterministic for the same clock and state, and no read-side governance writes
    const secondRead = await httpCall(app, 'GET', path, { cookie: owner.cookie });
    assert.equal(secondRead.status, 200);
    assert.deepEqual(secondRead.body, first.body);
    assert.equal(governanceFootprint(db), seededFootprint,
      'diagnostics GETs changed no budget, approval, emergency, stop-control, audit-count or runtime state row');

    // the injected clock decides approval expiry without any write
    clock.now = T + 3 * HOUR;
    const later = await httpCall(app, 'GET', `${path}?limit=10`, { cookie: owner.cookie });
    assert.equal(later.status, 200);
    assert.equal(later.body.nowMs, T + 3 * HOUR);
    assert.equal(later.body.asOf, iso(T + 3 * HOUR));
    assert.equal(later.body.approvals.pendingRowCount, 3);
    assert.equal(later.body.approvals.pendingEffectiveCount, 0);
    assert.equal(later.body.approvals.expiredPendingCount, 3);
    assert.equal(later.body.approvals.awaiting.length, 0);
    assert.equal(governanceFootprint(db), seededFootprint, 'clock-driven reads still changed no governance state row');
  });
});
