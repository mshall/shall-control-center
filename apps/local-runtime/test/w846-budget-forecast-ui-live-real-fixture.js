// W846 — synthetic budget fixture for the real-route live Chromium evidence of
// the W844 "Budget forecast" card.
//
// Seeds three synthetic projects on a real createApp runtime's SQLite DB:
//
//   main   three stored legacy v7 budget-ledger limits for the project (the
//          default ACTIVE authority: legacy-budget-ledger), with measured /
//          estimated / unknown / included usage recorded through the real
//          BudgetLedger service. Six time-units limits are configured, so the
//          real W842 route returns 10 forecast items (9 ok + 1 real
//          insufficient_data with reasons) + 2 unsupported timeMs entries
//          (first 6 cards + one <details> remainder in the UI).
//   empty  no stored budget and no usage rows: the honest no_budget state.
//   other  another project's budget + usage; it must never appear in main's
//          view (only source.otherProjectUsageRowsExcluded counts it).
//
// Everything here is synthetic. No production data, provider API, invoice,
// credential, external network or spend. No forecast output is written or
// mutated: the view is computed by the real route from these stored rows.

export const W846_NOW_MS = Date.parse('2026-12-26T12:00:00.000Z');
export const W846_NOW_ISO = '2026-12-26T12:00:00.000Z';

export const W846_PROJECT_IDS = Object.freeze({
  main: 'p_w846_live_budget_main',
  empty: 'p_w846_live_budget_empty',
  other: 'p_w846_live_budget_other',
});

export const W846_PROJECT_NAMES = Object.freeze({
  main: 'W846 Budget Forecast Live Main',
  empty: 'W846 Budget Forecast Live Empty',
  other: 'W846 Budget Forecast Live Other',
});

export const W846_LABELS = Object.freeze({
  alpha: 'W846 real project cap',
  beta: 'W846 second node (not summed)',
  other: 'W846 other project cap (MUST NOT LEAK)',
  usageNote: 'W846_USAGE_NOTE_SECRET_MUST_NOT_BE_ECHOED',
});

const T = (text) => Date.parse(text);

/**
 * Seed the legacy-budget-ledger live fixture (the default active authority).
 *
 * @param {{db: any, bootstrap: {workspaceId: string}, v7Runtime: {budget: any, ledger: any, persist?: Function}}} runtime
 * @param {{now: number}} clock mutable clock wired to createApp's `v7Now`
 */
export function seedLegacyBudgetForecastLiveFixture(runtime, { clock }) {
  const db = runtime.db;
  const workspaceId = runtime.bootstrap.workspaceId;
  const { main, empty, other } = W846_PROJECT_IDS;
  const insertProject = db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)');
  insertProject.run(main, workspaceId, W846_PROJECT_NAMES.main, 'greenfield', 'active');
  insertProject.run(empty, workspaceId, W846_PROJECT_NAMES.empty, 'greenfield', 'active');
  insertProject.run(other, workspaceId, W846_PROJECT_NAMES.other, 'greenfield', 'active');

  clock.now = W846_NOW_MS;
  const budget = runtime.v7Runtime.budget;
  const ledger = runtime.v7Runtime.ledger;

  // Two stored budget nodes covering the project (never summed by the UI).
  const alpha = budget.setLimit({
    scope: 'project', scopeId: main, currency: 'USD', resetTimezone: 'UTC',
    dailyMinor: 150, monthlyMinor: 10000,
    dailyTokens: 500, monthlyTokens: 5000,
    dailyTimeMs: 3_600_000, monthlyTimeMs: 86_400_000,
    label: W846_LABELS.alpha,
  });
  const beta = budget.setLimit({
    scope: 'project', scopeId: main, currency: 'USD', resetTimezone: 'UTC',
    dailyMinor: 3000, monthlyMinor: 3000,
    dailyTokens: 5000, monthlyTokens: 5000,
    label: W846_LABELS.beta,
  });
  const otherLimit = budget.setLimit({
    scope: 'project', scopeId: other, currency: 'USD', resetTimezone: 'UTC',
    monthlyMinor: 99999, label: W846_LABELS.other,
  });
  // A third MAIN budget with a reset timezone whose current daily window has
  // no measured usage: a REAL insufficient_data forecast carrying
  // `reasons: ['no_measured_records']` (availability stays ok: 9 ok, 1 insuff.).
  const extra = budget.setLimit({
    scope: 'project', scopeId: main, currency: 'USD', resetTimezone: 'Pacific/Kiritimati',
    dailyMinor: 500, monthlyMinor: 5000, label: 'W846 Kiritimati window',
  });

  const record = (input) => {
    const at = input.at;
    clock.now = Math.max(clock.now, at);
    const result = ledger.recordUsage({ ...input, at });
    if (!result.recorded) throw new Error(`W846 synthetic ledger usage was not recorded: ${result.code}`);
    return result.entry;
  };

  // Same measured-usage shape as the W842 HTTP legacy fixture.
  record({ kind: 'measured', scope: { projectId: main, taskId: 'task-alpha' }, category: 'prompt', amountMinor: 2000, tokens: 1000, at: T('2026-12-01T00:00:00.000Z'), note: W846_LABELS.usageNote });
  record({ kind: 'measured', scope: { projectId: main }, category: 'review', amountMinor: 1000, tokens: 500, at: T('2026-12-10T12:00:00.000Z') });
  record({ kind: 'measured', scope: { projectId: main }, category: 'prompt', amountMinor: 500, tokens: 100, at: T('2026-12-25T23:59:59.000Z') });
  record({ kind: 'measured', scope: { projectId: main }, category: 'output', amountMinor: 100, tokens: 10, at: T('2026-12-26T00:00:00.000Z') });
  record({ kind: 'estimated', scope: { projectId: main }, category: 'prompt', amountMinor: 400, tokens: 50, at: T('2026-12-20T00:00:00.000Z') });
  record({ kind: 'unknown', scope: { projectId: main }, category: 'prompt', tokens: 0, at: T('2026-12-21T00:00:00.000Z') });
  record({ kind: 'included', scope: { projectId: main }, category: 'prompt', amountMinor: 0, tokens: 0, at: T('2026-12-22T00:00:00.000Z') });
  // Out-of-window rows (after the period end, after now, before the period start).
  record({ kind: 'measured', scope: { projectId: main }, category: 'prompt', amountMinor: 6666, tokens: 777, at: T('2027-01-01T00:00:00.000Z') });
  record({ kind: 'measured', scope: { projectId: main }, category: 'prompt', amountMinor: 777, tokens: 77, at: T('2026-12-27T00:00:00.000Z') });
  record({ kind: 'measured', scope: { projectId: main }, category: 'prompt', amountMinor: 888, tokens: 88, at: T('2026-11-30T23:59:59.999Z') });
  const unknown = record({ kind: 'unknown', scope: { projectId: main }, category: 'tool_fee', tokens: 0, at: T('2026-12-18T00:00:00.000Z') });
  clock.now = Math.max(clock.now, T('2026-12-19T00:00:00.000Z'));
  const resolved = ledger.resolveUnknown(unknown.id, {
    kind: 'measured', amountMinor: 300, at: T('2026-12-19T00:00:00.000Z'), note: 'W846 synthetic resolution',
  });
  if (!resolved.resolved) throw new Error('W846 synthetic unknown usage resolution failed');

  // Other-project budget + usage: excluded from the main project's slice.
  record({ kind: 'measured', scope: { projectId: other }, category: 'prompt', amountMinor: 54321, tokens: 4321, at: T('2026-12-20T00:00:00.000Z'), note: W846_LABELS.usageNote });

  clock.now = W846_NOW_MS;
  if (typeof runtime.v7Runtime.persist === 'function') runtime.v7Runtime.persist();

  return {
    mode: 'legacy-budget-ledger',
    workspaceId,
    now: W846_NOW_ISO,
    projects: {
      main: { id: main, name: W846_PROJECT_NAMES.main },
      empty: { id: empty, name: W846_PROJECT_NAMES.empty },
      other: { id: other, name: W846_PROJECT_NAMES.other },
    },
    budgets: { alpha: alpha.id, beta: beta.id, extra: extra.id, other: otherLimit.id },
    labels: W846_LABELS,
    seededThrough: 'runtime.v7Runtime.budget.setLimit(...) + runtime.v7Runtime.ledger.recordUsage/resolveUnknown (real legacy v7 BudgetLedger service); projects via the projects table',
  };
}

/**
 * Seed the unified SpendingAuthority live fixture (v7UnifiedSpending: true):
 * a path budget for the main project created through the runtime's own
 * v7Spending.setBudget (the same call as POST /api/v1/v7/spending/budgets),
 * then real reserve/reconcile measured usage through the authority.
 *
 * @param {{db: any, bootstrap: {workspaceId: string, owner: {id: string}}, v7Spending: any}} runtime
 * @param {{now: number}} clock
 */
export async function seedUnifiedBudgetForecastLiveFixture(runtime, { clock }) {
  const db = runtime.db;
  const workspaceId = runtime.bootstrap.workspaceId;
  const accountId = runtime.bootstrap.owner.id;
  const { main, other } = W846_PROJECT_IDS;
  const insertProject = db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)');
  insertProject.run(main, workspaceId, W846_PROJECT_NAMES.main, 'greenfield', 'active');
  insertProject.run(other, workspaceId, W846_PROJECT_NAMES.other, 'greenfield', 'active');

  clock.now = W846_NOW_MS;
  const path = { accountId, workspaceId, projectId: main };
  const otherPath = { accountId, workspaceId, projectId: other };
  // Generous first so the real reservations below are allowed.
  runtime.v7Spending.setBudget({
    path, dailyMinor: 100000000, monthlyMinor: 100000000, dailyTokens: 100000000, monthlyTokens: 100000000,
    resetTimezone: 'UTC', label: 'W846 unified cap',
  });
  runtime.v7Spending.setBudget({
    path: otherPath, dailyMinor: 100000000, monthlyMinor: 100000000,
    resetTimezone: 'UTC', label: W846_LABELS.other,
  });

  const authority = runtime.v7Spending.authority;
  let seq = 0;
  const spend = (projectId, atIso, amountMinor, tokens, category) => {
    clock.now = T(atIso);
    seq += 1;
    const decision = authority.reserve({
      scope: { accountId, workspaceId, projectId },
      call: { operationId: `w846-op-${seq}`, attempt: 1, channel: 'scheduler' },
      category, pricing: 'fixed', estimatedMaxMinor: amountMinor, estimatedMaxTokens: tokens,
    });
    if (!decision.allowed) throw new Error(`W846 synthetic reserve ${seq} not allowed: ${decision.code}`);
    const reconciled = authority.reconcile(decision.reservationId, { kind: 'measured', amountMinor, tokens });
    if (!reconciled.reconciled) throw new Error(`W846 synthetic reconcile ${seq} failed: ${reconciled.code}`);
  };
  spend(main, '2026-12-01T00:00:00.000Z', 2000, 1000, 'prompt');
  spend(main, '2026-12-10T12:00:00.000Z', 1000, 500, 'review');
  spend(main, '2026-12-25T23:59:59.000Z', 500, 100, 'prompt');
  spend(main, '2026-12-26T00:00:00.000Z', 100, 10, 'output');
  spend(other, '2026-12-20T00:00:00.000Z', 7777, 4000, 'prompt');

  runtime.v7Spending.setBudget({
    path, dailyMinor: 150, monthlyMinor: 10000, dailyTokens: 500, monthlyTokens: 5000,
    resetTimezone: 'UTC', label: 'W846 unified cap',
  });
  clock.now = W846_NOW_MS;
  if (typeof runtime.v7Spending.persist === 'function') runtime.v7Spending.persist();
  if (typeof runtime.v7Runtime?.persist === 'function') runtime.v7Runtime.persist();

  return {
    mode: 'unified-spending',
    workspaceId,
    now: W846_NOW_ISO,
    accountId,
    projects: {
      main: { id: main, name: W846_PROJECT_NAMES.main },
      other: { id: other, name: W846_PROJECT_NAMES.other },
    },
    labels: W846_LABELS,
    seededThrough: 'runtime.v7Spending.setBudget(...) (same call as POST /api/v1/v7/spending/budgets) + authority.reserve/reconcile measured usage',
  };
}
