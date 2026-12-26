// W860 — regression tests for the W857 adversarial-audit findings F1 (budget
// forecast synchronous amplification) and F2 (unsafe-integer token ledger
// poisoning). Synthetic values only: no network, provider, spend, credentials
// or production data. New file; the W857 audit suite/repro are left untouched.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import {
  BUDGET_FORECAST_MAX_USAGE_EVALUATIONS,
  buildBudgetForecastView,
  parseBudgetForecastQuery,
  resolveBudgetWindow,
} from '../src/budgetForecastApi.js';
import { forecastBudget } from '../../../packages/shall-product/src/budgetForecast.js';
import { OutcomeEconomicsService } from '../../../packages/shall-product/src/outcomeEconomics.js';

const NOW_MS = Date.parse('2026-12-26T12:00:00.000Z');
const HOUR_MS = 3_600_000;

function addProject(runtime, id) {
  runtime.db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
    .run(id, runtime.bootstrap.workspaceId, `W860 ${id}`, 'greenfield', 'active');
  return id;
}

function legacyAuthority(budgets, usage) {
  return {
    kind: 'legacy-budget-ledger', stateSchema: 'shall.budgetLedger.v1', currency: 'USD', timezone: 'UTC',
    totalBudgetRows: budgets.length, budgets, usage, unknownResolutions: {},
  };
}

function budgetQuery(search) {
  const parsed = parseBudgetForecastQuery(new URLSearchParams(search));
  assert.equal(parsed.ok, true);
  return parsed.query;
}

// Independent reference for the pre-fix code path: build the same record list
// from the raw authority and call the pure forecastBudget directly. Used only
// on a small sample of large-input forecasts to prove the cached/re-based
// report is byte-for-byte the pure module's report, not an approximation.
function directLegacyForecast({ authority, projectId, budget, item, query, alerts }) {
  const scopeKey = {
    project: 'projectId', workspace: 'workspaceId', account: 'accountId', team: 'teamId',
    provider: 'providerId', task: 'taskId', overnight_session: 'overnightSessionId',
  }[budget.scope];
  const records = [];
  for (const row of authority.usage) {
    if (!row.scope || row.scope.projectId !== projectId) continue;
    if (row.scope[scopeKey] !== budget.scopeId) continue;
    if (row.kind === 'included') continue;
    const base = {
      id: row.id, timestamp: new Date(row.at).toISOString(), category: row.category ?? undefined,
      ...(row.scope.taskId ? { taskId: row.scope.taskId } : {}),
    };
    if (row.kind === 'measured') {
      if (item.unit === 'costCents') {
        records.push({ ...base, provenance: 'measured', costCents: row.amountMinor, currency: budget.currency.toUpperCase() });
      } else {
        records.push({ ...base, provenance: 'measured', tokens: row.tokens });
      }
    } else if (row.kind === 'estimated') {
      records.push({ ...base, provenance: 'estimated' });
    } else {
      records.push({ ...base, provenance: 'unavailable' });
    }
  }
  const policy = {
    method: query.method,
    ...(query.method === 'recent_window' ? { rateWindowMs: query.rateWindowMs } : {}),
    minimumSamples: query.minimumSamples,
    confidenceSampleTarget: query.confidenceSampleTarget,
    alerts,
  };
  return forecastBudget({
    now: new Date(NOW_MS).toISOString(),
    budget: {
      id: item.budgetId, label: item.budgetLabel ?? undefined, scope: { type: 'project', id: projectId },
      limit: item.limit, unit: item.unit,
      ...(item.unit === 'costCents' ? { currency: item.currency } : {}),
      periodStart: item.period.start, periodEnd: item.period.end,
    },
    records,
    policy,
  });
}

async function postUsage(runtime, body) {
  const res = await runtime.app.request('http://localhost/api/v1/outcome-economics/usage', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  const text = await res.text();
  let parsed = null;
  try { parsed = JSON.parse(text); } catch { parsed = null; }
  return { status: res.status, body: parsed, text };
}

async function getTokenAccounting(runtime, projectId) {
  const res = await runtime.app.request(
    `http://localhost/api/v1/outcome-economics/token-accounting?projectId=${projectId}`,
  );
  const text = await res.text();
  let parsed = null;
  try { parsed = JSON.parse(text); } catch { parsed = null; }
  return { status: res.status, body: parsed, text };
}

// ---------------------------------------------------------------------------
// F1 — budget forecast usage projection / shared pure-basis cache
// ---------------------------------------------------------------------------

test('W860-F1 budget forecast: 20,000 rows x 100 distinct-limit budgets is bounded, exact and untruncated', () => {
  const n = 20_000;
  const budgets = [];
  for (let i = 0; i < 100; i += 1) {
    budgets.push({
      id: `w860_b${String(i).padStart(3, '0')}`, scope: 'workspace', scopeId: 'w1',
      currency: 'USD', resetTimezone: 'UTC', label: `W860 budget ${i}`,
      dailyMinor: 1_000_000 + i * 1000, monthlyMinor: 5_000_000 + i * 10_000,
    });
  }
  const usage = [];
  for (let i = 0; i < n; i += 1) {
    usage.push({
      id: `w860_u${i}`, at: NOW_MS - HOUR_MS, kind: 'measured', amountMinor: 1, tokens: 1,
      category: 'prompt', scope: { projectId: 'p_w860_perf', workspaceId: 'w1' },
    });
  }
  const authority = legacyAuthority(budgets, usage);
  const query = budgetQuery('projectId=p_w860_perf');
  const started = performance.now();
  const view = buildBudgetForecastView({
    project: { id: 'p_w860_perf', workspaceId: 'w1' }, authority, ownerUserId: 'owner_w860', nowMs: NOW_MS, query,
  });
  const elapsedMs = Math.round(performance.now() - started);

  assert.equal(view.forecasts.length, 200);
  assert.equal(view.source.truncated, false);
  assert.deepEqual(view.source.truncatedReasons, []);
  // The 100 budgets share one scope+period+unit basis: only the two pure
  // window evaluations (daily/monthly) of 20k rows are paid, not 200.
  assert.equal(view.source.forecastUsageEvaluations, 2 * n);
  assert.ok(view.source.forecastUsageEvaluations <= BUDGET_FORECAST_MAX_USAGE_EVALUATIONS);
  assert.equal(view.source.forecastedBudgets, 100);
  assert.ok(elapsedMs < 2000, `20k rows x 100 budgets took ${elapsedMs}ms (expected < 2000ms)`);
  for (const item of view.forecasts) {
    assert.equal(item.forecast.totalSpent, n);
    assert.equal(item.forecast.includedRecords, n);
    assert.equal(item.forecast.counts.inputRecords, n);
    assert.equal(item.status, 'ok');
    assert.equal(item.forecast.budget.id, item.budgetId);
    assert.equal(item.forecast.budget.label, item.budgetLabel);
    assert.equal(item.forecast.budget.limit, item.limit);
  }
  // Re-based reports for sampled distinct limits must equal the pure module's
  // direct report, including alerts/exhaustion/projection fields.
  const sampleIndexes = [0, 1, 101, 199];
  for (const index of sampleIndexes) {
    const item = view.forecasts[index];
    const budget = budgets.find((entry) => entry.id === item.budgetId);
    const direct = directLegacyForecast({
      authority, projectId: 'p_w860_perf', budget, item, query, alerts: view.alerts.policy.thresholds,
    });
    assert.deepEqual(item.forecast, direct, `forecast ${index} must equal the pure report for its own limit/id/label`);
  }
  // Distinct limits were actually applied (no shared-limit shortcut involved).
  const byId = new Map(view.forecasts.map((item) => [`${item.budgetId}:${item.metric}`, item]));
  assert.equal(byId.get('w860_b000:dailyMinor').limit, 1_000_000);
  assert.equal(byId.get('w860_b099:dailyMinor').limit, 1_099_000);
  assert.equal(byId.get('w860_b050:monthlyMinor').limit, 5_500_000);
});

test('W860-F1 shared-basis rebase: distinct limits keep exact alerts, exhaustion and zero-burn fields', () => {
  const usage = [
    { id: 'w860_e1', at: NOW_MS - HOUR_MS, kind: 'measured', amountMinor: 50, tokens: 5, category: 'prompt', scope: { projectId: 'p_w860_edges', workspaceId: 'w1' } },
    { id: 'w860_e2', at: NOW_MS - 2 * HOUR_MS, kind: 'measured', amountMinor: 50, tokens: 5, category: 'review', scope: { projectId: 'p_w860_edges', workspaceId: 'w1' } },
  ];
  const limits = [0, 1, 50, 100, 101, 1000];
  const budgets = limits.map((limit, i) => ({
    id: `w860_edge_${i}`, scope: 'workspace', scopeId: 'w1', currency: 'USD', resetTimezone: 'UTC',
    dailyMinor: limit, label: `W860 edge ${i}`,
  }));
  const authority = legacyAuthority(budgets, usage);
  const query = budgetQuery('projectId=p_w860_edges&window=daily');
  const view = buildBudgetForecastView({
    project: { id: 'p_w860_edges', workspaceId: 'w1' }, authority, ownerUserId: 'owner_w860', nowMs: NOW_MS, query,
  });
  assert.equal(view.forecasts.length, limits.length);
  assert.equal(view.source.forecastUsageEvaluations, usage.length, 'all six budgets share one pure evaluation');
  for (const item of view.forecasts) {
    const budget = budgets.find((entry) => entry.id === item.budgetId);
    const direct = directLegacyForecast({
      authority, projectId: 'p_w860_edges', budget, item, query, alerts: view.alerts.policy.thresholds,
    });
    assert.deepEqual(item.forecast, direct, `limit ${item.limit} must equal the pure report`);
  }
  const byLimit = new Map(view.forecasts.map((item) => [item.limit, item.forecast]));
  assert.equal(byLimit.get(0).budgetExhausted, true);
  assert.equal(byLimit.get(0).usedRatioBps, null);
  assert.equal(byLimit.get(0).timeToExhaustionMs, 0);
  assert.equal(byLimit.get(100).budgetExhausted, true);
  assert.equal(byLimit.get(101).budgetExhausted, false);
  assert.ok(byLimit.get(101).timeToExhaustionMs > 0);
  assert.ok(byLimit.get(101).alerts.triggeredIds.includes('projected-over-budget'));
  assert.equal(byLimit.get(1000).alerts.triggeredIds.includes('spent-over-budget'), false);

  // Zero burn: measured records exist and rate samples exist, but the rate is
  // zero -> status ok with zero_burn_rate, never a fabricated exhaustion time.
  const zeroUsage = usage.map((row) => ({ ...row, amountMinor: 0 }));
  const zeroAuthority = legacyAuthority(budgets, zeroUsage);
  const zeroView = buildBudgetForecastView({
    project: { id: 'p_w860_edges', workspaceId: 'w1' }, authority: zeroAuthority,
    ownerUserId: 'owner_w860', nowMs: NOW_MS, query,
  });
  for (const item of zeroView.forecasts) {
    const budget = budgets.find((entry) => entry.id === item.budgetId);
    const direct = directLegacyForecast({
      authority: zeroAuthority, projectId: 'p_w860_edges', budget, item, query, alerts: zeroView.alerts.policy.thresholds,
    });
    assert.deepEqual(item.forecast, direct);
    assert.equal(item.forecast.status, 'ok');
  }
  const zeroNonZeroLimit = zeroView.forecasts.find((item) => item.limit === 50).forecast;
  assert.equal(zeroNonZeroLimit.timeToExhaustionReason, 'zero_burn_rate');
  assert.equal(zeroNonZeroLimit.timeToExhaustionMs, null);
});

test('W860-F1 budget forecast: usage-evaluation bound truncates honestly and returned forecasts stay complete', () => {
  const n = 5_000;
  // Distinct reset timezones produce distinct periods, forcing distinct pure
  // evaluations so the bounded-work path is actually reached.
  const zones = [];
  const seenStarts = new Set();
  for (const zone of Intl.supportedValuesOf('timeZone')) {
    try {
      const window = resolveBudgetWindow({ nowMs: NOW_MS, resetTimezone: zone, window: 'daily' });
      if (seenStarts.has(window.start)) continue;
      seenStarts.add(window.start);
      zones.push(zone);
    } catch { /* skip unusable zone */ }
    if (zones.length >= 30) break;
  }
  assert.equal(zones.length, 30, 'expected 30 distinct daily periods from the runtime timezone database');
  const budgets = zones.map((zone, i) => ({
    id: `w860_z${String(i).padStart(2, '0')}`, scope: 'workspace', scopeId: 'w1',
    currency: 'USD', resetTimezone: zone, dailyMinor: 1_000_000, dailyTokens: 1_000_000,
  }));
  const usage = [];
  for (let i = 0; i < n; i += 1) {
    usage.push({
      id: `w860_cap_u${i}`, at: NOW_MS - HOUR_MS, kind: 'measured', amountMinor: 1, tokens: 1,
      category: 'prompt', scope: { projectId: 'p_w860_cap', workspaceId: 'w1' },
    });
  }
  const authority = legacyAuthority(budgets, usage);
  const query = budgetQuery('projectId=p_w860_cap&window=daily');
  const started = performance.now();
  const view = buildBudgetForecastView({
    project: { id: 'p_w860_cap', workspaceId: 'w1' }, authority, ownerUserId: 'owner_w860', nowMs: NOW_MS, query,
  });
  const elapsedMs = Math.round(performance.now() - started);

  assert.equal(view.source.truncated, true);
  assert.deepEqual(view.source.truncatedReasons, ['usage_evaluation_limit']);
  assert.equal(view.source.forecastUsageEvaluations, BUDGET_FORECAST_MAX_USAGE_EVALUATIONS);
  assert.ok(view.forecasts.length > 0 && view.forecasts.length < budgets.length * 2);
  assert.equal(view.forecasts.length, 40);
  assert.ok(view.availability.reasons.includes('usage_evaluation_limit_reached'));
  assert.ok(view.notes.some((line) => line.includes('usage-evaluation bound')));
  assert.ok(elapsedMs < 5000, `bounded-work path took ${elapsedMs}ms (expected < 5000ms)`);

  // Every returned forecast evaluated all 5k applicable records and covers its
  // own complete window: omitted forecasts are explicit, returned totals are
  // never a partial slice of the window.
  for (const item of view.forecasts) {
    assert.equal(item.forecast.counts.inputRecords, n);
    assert.equal(item.forecast.counts.uniqueRecords, n);
    const inWindow = NOW_MS - HOUR_MS >= Date.parse(item.period.start)
      && NOW_MS - HOUR_MS < Date.parse(item.period.end)
      && NOW_MS - HOUR_MS <= NOW_MS;
    assert.equal(item.forecast.includedRecords, inWindow ? n : 0);
    assert.equal(item.forecast.totalSpent, inWindow ? n : 0);
  }
});

// ---------------------------------------------------------------------------
// F2 — unsafe token writes, atomic insert+read-back, legacy invalid rows
// ---------------------------------------------------------------------------

test('W860-F2 token usage POST: unsafe integers rejected before any write; MAX_SAFE works; legacy invalid row still GET 200 with counts', async () => {
  const runtime = createApp({ dbPath: ':memory:', autoStartScheduler: false, v7Now: () => NOW_MS });
  try {
    const projectId = addProject(runtime, 'p_w860_token');
    const rowCount = () => runtime.db.prepare('SELECT count(*) AS n FROM resource_usage').get().n;
    const totalChanges = () => runtime.db.prepare('SELECT total_changes() AS n').get().n;
    const rowsBefore = rowCount();
    const changesBefore = totalChanges();

    const rejected = [
      { tokensInput: 2 ** 53 },
      { tokensInput: Number.MAX_SAFE_INTEGER + 1 },
      { tokensInput: 1.5 },
      { tokensInput: 1e21 },
      { tokensInput: '9007199254740992' },
      { tokensInput: -1 },
      { tokensOutput: 2 ** 53 },
      { durationMs: 2 ** 53 },
      { retryCount: 2 ** 53 },
    ];
    for (const extra of rejected) {
      const body = {
        projectId, costClass: 'actual_billed', amountUsd: 0,
        tokensInput: 0, tokensOutput: 0, evidence: 'W860 rejected unsafe write', ...extra,
      };
      const res = await postUsage(runtime, body);
      assert.equal(res.status, 400, JSON.stringify(extra));
      assert.equal(res.text.includes('9007199254740992'), false, 'fixed body never echoes the unsafe value');
      assert.equal(rowCount(), rowsBefore, `no orphan row after rejected ${JSON.stringify(extra)}`);
      assert.equal(totalChanges(), changesBefore, `no DB write after rejected ${JSON.stringify(extra)}`);
    }

    // Exactly MAX_SAFE is accepted, persisted and aggregated exactly.
    const accepted = await postUsage(runtime, {
      projectId, costClass: 'actual_billed', amountUsd: 0,
      tokensInput: Number.MAX_SAFE_INTEGER, tokensOutput: 0,
      evidence: 'W860 max safe usage', recordedAt: '2026-12-20T00:00:00.000Z',
    });
    assert.equal(accepted.status, 201, accepted.text);
    assert.equal(accepted.body.tokensInput, Number.MAX_SAFE_INTEGER);
    assert.equal(accepted.body.tokensOutput, 0);

    let token = await getTokenAccounting(runtime, projectId);
    assert.equal(token.status, 200, token.text);
    assert.equal(token.body.view.source.invalidRows, 0);
    assert.equal(token.body.view.totals.combined.inputTokens, Number.MAX_SAFE_INTEGER);
    assert.equal(token.body.view.recordsWithCounts, 1);

    // Simulate a row poisoned BEFORE the validator fix: direct SQL insert of
    // 2^53, bypassing recordUsage. The project view must still answer 200 and
    // count the unrepresentable row instead of thousand-millisecond/500ing.
    runtime.db.prepare(`INSERT INTO resource_usage
      (id, project_id, prompt_id, agent, provider, model, role, task_type, cost_class, amount_usd,
       allocation_method, tokens_input, tokens_output, duration_ms, retry_count, evidence, recorded_at, created_by, created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      'ru_w860_legacy_unsafe', projectId, null, null, null, null, null, null, 'actual_billed', 0,
      null, 2 ** 53, 0, null, 0, 'W860 legacy synthetic poisoned row', '2026-12-21T00:00:00.000Z',
      'owner', '2026-12-21T00:00:00.000Z',
    );

    token = await getTokenAccounting(runtime, projectId);
    assert.equal(token.status, 200, token.text);
    const view = token.body.view;
    assert.equal(view.source.totalRows, 2);
    assert.equal(view.source.usableRows, 1);
    assert.equal(view.source.invalidRows, 1);
    assert.equal(view.source.totalRowsInWindow, 1);
    assert.equal(view.source.includedRows, 1);
    assert.equal(view.source.rowsOutsideWindow, 0);
    assert.equal(view.source.truncated, false);
    assert.equal(view.totals.records, 1);
    assert.equal(view.totals.combined.inputTokens, Number.MAX_SAFE_INTEGER);
    assert.ok(view.notes.some((line) => line.includes('1 resource_usage row(s) for this project could not be normalized')));
    assert.equal(token.text.includes('9007199254740992'), false, 'raw legacy value is never echoed');

    const again = await getTokenAccounting(runtime, projectId);
    assert.equal(again.status, 200, again.text);
    assert.equal(again.body.view.source.invalidRows, 1);
  } finally { runtime.db.close(); }
});

test('W860-F2 recordUsage: every integer field rejects unsafe value before insert; read-back failure rolls back atomically', () => {
  const runtime = createApp({ dbPath: ':memory:', autoStartScheduler: false, v7Now: () => NOW_MS });
  try {
    const projectId = addProject(runtime, 'p_w860_rollback');
    const service = new OutcomeEconomicsService(runtime.db);
    const rowCount = () => runtime.db.prepare('SELECT count(*) AS n FROM resource_usage').get().n;
    const totalChanges = () => runtime.db.prepare('SELECT total_changes() AS n').get().n;
    const rowsBefore = rowCount();
    const changesBefore = totalChanges();
    const badValues = [2 ** 53, 2 ** 53 + 2, 1.5, Number.NaN, -1, '9007199254740992'];
    for (const field of ['tokensInput', 'tokensOutput', 'durationMs', 'retryCount']) {
      for (const bad of badValues) {
        assert.throws(() => service.recordUsage({
          projectId, costClass: 'actual_billed', amountUsd: 0, evidence: 'W860 invalid field test', [field]: bad,
        }), /non-negative integer/);
        assert.equal(rowCount(), rowsBefore, `${field}=${String(bad)} must not insert`);
        assert.equal(totalChanges(), changesBefore, `${field}=${String(bad)} must not write`);
      }
    }

    // The same validator guards the source-tracked capture batch path.
    assert.throws(() => service.captureUsageBatch({
      projectId, sourceKind: 'provider_usage_export', sourceReference: 'w860-ref',
      evidence: 'W860 capture row evidence', currency: 'USD',
      rows: [{ lineRef: 'L1', costClass: 'actual_billed', amount: 1, tokensInput: 2 ** 53 }],
    }), /non-negative integer/);
    assert.equal(rowCount(), rowsBefore, 'unsafe capture row must not be inserted');
    assert.equal(totalChanges(), changesBefore, 'unsafe capture row must not write');

    // Force a failure between INSERT and read-back: the savepoint must roll
    // the row back and release cleanly so the next valid call succeeds.
    const realPrepare = runtime.db.prepare;
    let failReadBack = true;
    runtime.db.prepare = function patchedPrepare(sql) {
      if (failReadBack && sql === 'SELECT * FROM resource_usage WHERE id = ?') {
        return { get() { throw new Error('W860 synthetic read-back failure'); } };
      }
      return realPrepare.call(this, sql);
    };
    try {
      assert.throws(() => service.recordUsage({
        projectId, costClass: 'actual_billed', amountUsd: 0, tokensInput: 1, evidence: 'W860 rollback row',
      }), /W860 synthetic read-back failure/);
      assert.equal(rowCount(), 0, 'read-back failure must roll back the inserted row');
      if ('isTransaction' in runtime.db) assert.equal(runtime.db.isTransaction, false, 'savepoint must be released');
    } finally {
      failReadBack = false;
      runtime.db.prepare = realPrepare;
    }
    const after = service.recordUsage({
      projectId, costClass: 'actual_billed', amountUsd: 0, tokensInput: 1, evidence: 'W860 after rollback',
    });
    assert.equal(after.tokensInput, 1);
    assert.equal(rowCount(), 1);
  } finally { runtime.db.close(); }
});
