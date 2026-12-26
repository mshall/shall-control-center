// W842 WIRE-BUDGET-FORECAST-API — synthetic temp/SQLite + loopback-IdP tests
// for GET /api/v1/v7/budget/forecast.
//
// No provider/network call, no real DB, no spend, no credentials. The only
// network is the in-repo loopback test IdP used by the auth test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import {
  BUDGET_FORECAST_API_SCHEMA,
  BUDGET_FORECAST_ROUTE_PATH,
  BUDGET_FORECAST_ERROR_CODES,
  parseBudgetForecastQuery,
  resolveBudgetWindow,
  buildBudgetForecastView,
} from '../src/budgetForecastApi.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';

const NOW_MS = Date.parse('2026-12-26T12:00:00.000Z');
const T = (text) => Date.parse(text);

async function request(runtime, path, { method = 'GET', body, cookie, headers = {} } = {}) {
  const init = { method, headers: { ...headers } };
  if (cookie) init.headers.cookie = cookie;
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const res = await runtime.app.request(`http://localhost${path}`, init);
  const text = await res.text();
  let parsed = null;
  try { parsed = JSON.parse(text); } catch { parsed = text; }
  return { status: res.status, body: parsed, text, headers: res.headers };
}

function addProject(runtime, id, workspaceId = runtime.bootstrap.workspaceId) {
  runtime.db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
    .run(id, workspaceId, `W842 ${id}`, 'greenfield', 'active');
  return id;
}

function setProjectBudget(runtime, projectId, fields) {
  return runtime.v7Runtime.budget.setLimit({ scope: 'project', scopeId: projectId, currency: 'USD', resetTimezone: 'UTC', ...fields });
}

function addLimit(runtime, fields) {
  return runtime.v7Runtime.budget.setLimit(fields);
}

function recordUsageAt(runtime, clock, input) {
  const at = input.at ?? clock.now;
  clock.now = Math.max(clock.now, at);
  const result = runtime.v7Runtime.ledger.recordUsage({ ...input, at });
  assert.equal(result.recorded, true, 'synthetic legacy ledger usage must be recorded');
  return result.entry;
}

function forecastFor(view, budgetId, metric) {
  return view.forecasts.find((item) => item.budgetId === budgetId && item.metric === metric);
}

// Seed a legacy project budget + the boundary fixture used by several tests.
function seedLegacyFixture(runtime, clock, projectId) {
  const limit = setProjectBudget(runtime, projectId, {
    dailyMinor: 150, monthlyMinor: 10000,
    dailyTokens: 500, monthlyTokens: 5000,
    dailyTimeMs: 3_600_000, monthlyTimeMs: 86_400_000,
    label: 'W842 Dec project cap',
  });
  const entry = (input) => recordUsageAt(runtime, clock, input);
  entry({ kind: 'measured', scope: { projectId, taskId: 'task-alpha' }, category: 'prompt', amountMinor: 2000, tokens: 1000, at: T('2026-12-01T00:00:00.000Z'), note: 'W842_USAGE_NOTE_SECRET_MUST_NOT_BE_ECHOED' });
  entry({ kind: 'measured', scope: { projectId }, category: 'review', amountMinor: 1000, tokens: 500, at: T('2026-12-10T12:00:00.000Z') });
  entry({ kind: 'measured', scope: { projectId }, category: 'prompt', amountMinor: 500, tokens: 100, at: T('2026-12-25T23:59:59.000Z') });
  entry({ kind: 'measured', scope: { projectId }, category: 'output', amountMinor: 100, tokens: 10, at: T('2026-12-26T00:00:00.000Z') });
  entry({ kind: 'estimated', scope: { projectId }, category: 'prompt', amountMinor: 400, tokens: 50, at: T('2026-12-20T00:00:00.000Z') });
  entry({ kind: 'unknown', scope: { projectId }, category: 'prompt', tokens: 0, at: T('2026-12-21T00:00:00.000Z') });
  entry({ kind: 'included', scope: { projectId }, category: 'prompt', amountMinor: 0, tokens: 0, at: T('2026-12-22T00:00:00.000Z') });
  entry({ kind: 'measured', scope: { projectId }, category: 'prompt', amountMinor: 6666, tokens: 777, at: T('2027-01-01T00:00:00.000Z') });
  entry({ kind: 'measured', scope: { projectId }, category: 'prompt', amountMinor: 777, tokens: 77, at: T('2026-12-27T00:00:00.000Z') });
  entry({ kind: 'measured', scope: { projectId }, category: 'prompt', amountMinor: 888, tokens: 88, at: T('2026-11-30T23:59:59.999Z') });
  const unknown = entry({ kind: 'unknown', scope: { projectId }, category: 'tool_fee', tokens: 0, at: T('2026-12-18T00:00:00.000Z') });
  clock.now = Math.max(clock.now, T('2026-12-19T00:00:00.000Z'));
  const resolved = runtime.v7Runtime.ledger.resolveUnknown(unknown.id, {
    kind: 'measured', amountMinor: 300, at: T('2026-12-19T00:00:00.000Z'), note: 'W842 synthetic resolution',
  });
  assert.equal(resolved.resolved, true);
  clock.now = NOW_MS;
  runtime.v7Runtime.persist();
  return limit;
}

// ---------------------------------------------------------------------------
// 1. Pure query contract
// ---------------------------------------------------------------------------

test('W842 query parser: projectId required, strict allowlist, bounded integers, fixed 400 bodies without raw echo', () => {
  const defaults = parseBudgetForecastQuery(new URLSearchParams('projectId=p_w842'));
  assert.equal(defaults.ok, true);
  assert.deepEqual(defaults.query, {
    projectId: 'p_w842', window: 'all', method: 'elapsed_average', rateWindowMs: null,
    minimumSamples: 1, confidenceSampleTarget: 5, budgetId: null,
  });

  const tuned = parseBudgetForecastQuery(new URLSearchParams(
    'projectId=p_w842&window=daily&method=recent_window&rateWindowMs=3600000&minimumSamples=2&confidenceSampleTarget=7&budgetId=b1',
  ));
  assert.equal(tuned.ok, true);
  assert.deepEqual(tuned.query, {
    projectId: 'p_w842', window: 'daily', method: 'recent_window', rateWindowMs: 3600000,
    minimumSamples: 2, confidenceSampleTarget: 7, budgetId: 'b1',
  });
  assert.equal(parseBudgetForecastQuery(new URLSearchParams('projectId=p_w842&window=monthly')).query.window, 'monthly');
  assert.equal(parseBudgetForecastQuery(new URLSearchParams('projectId=p_w842&window=all')).query.window, 'all');

  const missing = parseBudgetForecastQuery(new URLSearchParams(''));
  assert.equal(missing.status, 400);
  assert.equal(missing.code, BUDGET_FORECAST_ERROR_CODES.projectRequired);
  assert.deepEqual(missing.body, { ok: false, error: 'projectId is required', code: BUDGET_FORECAST_ERROR_CODES.projectRequired });
  assert.equal(parseBudgetForecastQuery(new URLSearchParams('window=daily')).code, BUDGET_FORECAST_ERROR_CODES.projectRequired);

  const bad = [
    'projectId=%20%20', `projectId=${'x'.repeat(201)}`, 'projectId=p_w842&foo=1', 'projectId=p_w842&window=weekly',
    'projectId=p_w842&method=magic', 'projectId=p_w842&rateWindowMs=3600000',
    'projectId=p_w842&method=recent_window', 'projectId=p_w842&method=recent_window&rateWindowMs=0',
    'projectId=p_w842&method=recent_window&rateWindowMs=-1',
    'projectId=p_w842&method=recent_window&rateWindowMs=1.5',
    'projectId=p_w842&method=recent_window&rateWindowMs=abc',
    'projectId=p_w842&method=recent_window&rateWindowMs=99999999999999999999',
    'projectId=p_w842&minimumSamples=0', 'projectId=p_w842&minimumSamples=101',
    'projectId=p_w842&confidenceSampleTarget=0', 'projectId=p_w842&confidenceSampleTarget=101',
    'projectId=p_w842&budgetId=%20', `projectId=p_w842&budgetId=${'b'.repeat(121)}`,
    'projectId=p_w842&projectId=p_w842', 'projectId=p_w842&window=daily&window=daily',
    'projectId=p_w842&budgetId=a&budgetId=a',
  ];
  for (const query of bad) {
    const parsed = parseBudgetForecastQuery(new URLSearchParams(query));
    assert.equal(parsed.ok, false, `rejected ${query}`);
    assert.equal(parsed.status, 400, query);
    assert.equal(parsed.code, BUDGET_FORECAST_ERROR_CODES.invalidQuery, query);
    assert.deepEqual(parsed.body, {
      ok: false, error: 'invalid budget forecast query', code: BUDGET_FORECAST_ERROR_CODES.invalidQuery,
    });
  }
  for (const secretQuery of [
    'projectId=SECRET_VALUE&bogus=SECRET_VALUE', 'projectId=SECRET_VALUE&window=SECRET_VALUE',
    'projectId=SECRET_VALUE&method=recent_window&rateWindowMs=SECRET_VALUE',
    'projectId=SECRET_VALUE&budgetId=SECRET_VALUE&budgetId=SECRET_VALUE',
  ]) {
    const parsed = parseBudgetForecastQuery(new URLSearchParams(secretQuery));
    assert.equal(parsed.ok, false);
    assert.equal(JSON.stringify(parsed).includes('SECRET_VALUE'), false, 'fixed error body never echoes raw input');
  }
});

// ---------------------------------------------------------------------------
// 2. Window boundary contract (UTC + resetTimezone + DST)
// ---------------------------------------------------------------------------

test('W842 window resolver: local day/month boundaries as exact UTC instants, including non-UTC resetTimezone and DST', () => {
  const utcDay = resolveBudgetWindow({ nowMs: NOW_MS, resetTimezone: 'UTC', window: 'daily' });
  assert.deepEqual(utcDay, {
    window: 'daily', timezone: 'UTC',
    start: '2026-12-26T00:00:00.000Z', end: '2026-12-27T00:00:00.000Z', periodMs: 86_400_000,
  });
  const utcMonth = resolveBudgetWindow({ nowMs: NOW_MS, resetTimezone: 'UTC', window: 'monthly' });
  assert.deepEqual(utcMonth, {
    window: 'monthly', timezone: 'UTC',
    start: '2026-12-01T00:00:00.000Z', end: '2027-01-01T00:00:00.000Z', periodMs: 31 * 86_400_000,
  });

  // Dubai is UTC+4 with no DST: the local December window starts/ends 4h earlier in UTC.
  const dubaiMonth = resolveBudgetWindow({ nowMs: NOW_MS, resetTimezone: 'Asia/Dubai', window: 'monthly' });
  assert.equal(dubaiMonth.start, '2026-11-30T20:00:00.000Z');
  assert.equal(dubaiMonth.end, '2026-12-31T20:00:00.000Z');
  const dubaiDay = resolveBudgetWindow({ nowMs: NOW_MS, resetTimezone: 'Asia/Dubai', window: 'daily' });
  assert.equal(dubaiDay.start, '2026-12-25T20:00:00.000Z');
  assert.equal(dubaiDay.end, '2026-12-26T20:00:00.000Z');

  // America/New_York springs forward on 2026-03-08: the local day is 23h, March is 1h shorter.
  const nyDay = resolveBudgetWindow({ nowMs: T('2026-03-08T12:00:00.000Z'), resetTimezone: 'America/New_York', window: 'daily' });
  assert.equal(nyDay.start, '2026-03-08T05:00:00.000Z');
  assert.equal(nyDay.end, '2026-03-09T04:00:00.000Z');
  assert.equal(nyDay.periodMs, 23 * 3_600_000);
  const nyMonth = resolveBudgetWindow({ nowMs: T('2026-03-08T12:00:00.000Z'), resetTimezone: 'America/New_York', window: 'monthly' });
  assert.equal(nyMonth.start, '2026-03-01T05:00:00.000Z');
  assert.equal(nyMonth.end, '2026-04-01T04:00:00.000Z');
  assert.equal(nyMonth.periodMs, 31 * 86_400_000 - 3_600_000);

  // Spring-forward/fall-back month starts still bracket now.
  for (const zone of ['UTC', 'Asia/Dubai', 'America/New_York', 'Europe/London', 'Asia/Kolkata']) {
    for (const window of ['daily', 'monthly']) {
      const resolved = resolveBudgetWindow({ nowMs: NOW_MS, resetTimezone: zone, window });
      assert.ok(Date.parse(resolved.start) <= NOW_MS && NOW_MS < Date.parse(resolved.end), `${zone} ${window} brackets now`);
    }
  }
  assert.throws(() => resolveBudgetWindow({ nowMs: NOW_MS, resetTimezone: 'Not/AZone', window: 'daily' }));
  assert.throws(() => resolveBudgetWindow({ nowMs: NOW_MS, resetTimezone: 'UTC', window: 'weekly' }));
});

// ---------------------------------------------------------------------------
// 3. Legacy ledger HTTP view (default authority) — totals, projection, alerts
// ---------------------------------------------------------------------------

test('W842 legacy HTTP: real budget ledger limits + measured usage -> per-metric pure forecast, alerts, categories, boundary exclusions', async () => {
  const clock = { now: NOW_MS };
  const runtime = createApp({ dbPath: ':memory:', autoStartScheduler: false, v7Now: () => clock.now });
  try {
    const projectId = 'p_w842_legacy';
    addProject(runtime, projectId);
    const limit = seedLegacyFixture(runtime, clock, projectId);

    const res = await request(runtime, `${BUDGET_FORECAST_ROUTE_PATH}?projectId=${projectId}`);
    assert.equal(res.status, 200, res.text);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.body.ok, true);
    assert.equal(res.body.schema, BUDGET_FORECAST_API_SCHEMA);
    const view = res.body.view;
    assert.equal(view.schema, BUDGET_FORECAST_API_SCHEMA);
    assert.equal(view.generatedAt, '2026-12-26T12:00:00.000Z');
    assert.equal(view.now, '2026-12-26T12:00:00.000Z');
    assert.equal(view.authority.kind, 'legacy-budget-ledger');
    assert.equal(view.authority.unifiedSpendingEnabled, false);
    assert.equal(view.authority.currency, 'USD');
    assert.equal(view.authority.timezone, 'UTC');
    assert.deepEqual(view.scope, { projectId, workspaceId: runtime.bootstrap.workspaceId });

    assert.equal(view.availability.status, 'ok');
    assert.deepEqual(view.availability.forecastCounts, {
      total: 4, ok: 4, insufficient_data: 0, period_ended: 0, empty_period: 0,
    });
    assert.equal(view.availability.hasBudget, true);
    assert.equal(view.availability.applicableBudgetCount, 1);
    assert.deepEqual(view.availability.reasons, []);

    assert.equal(view.source.authorityKind, 'legacy-budget-ledger');
    assert.equal(view.source.budgetStore, 'workforce_settings:v7.runtime.state.v1');
    assert.equal(view.source.usageStore, 'workforce_settings:v7.runtime.state.v1');
    assert.equal(view.source.totalBudgets, 1);
    assert.equal(view.source.applicableBudgets, 1);
    assert.equal(view.source.forecastedBudgets, 1);
    assert.equal(view.source.totalUsageRows, 12);
    assert.equal(view.source.projectUsageRows, 11);
    assert.equal(view.source.otherProjectUsageRowsExcluded, 0);
    assert.equal(view.source.unattributableUsageRowsExcluded, 0);
    assert.equal(view.source.malformedUsageRows, 0);
    assert.equal(view.source.malformedBudgetRows, 0);
    assert.deepEqual(view.source.usageKinds, { measured: 8, estimated: 1, included: 1, unknown: 2, unpriced: 0 });
    assert.equal(view.source.resolvedUnknownUsageRows, 1);
    assert.equal(view.source.truncated, false);

    assert.equal(view.budgets.length, 1);
    const budget = view.budgets[0];
    assert.equal(budget.id, limit.id);
    assert.equal(budget.label, 'W842 Dec project cap');
    assert.deepEqual(budget.scope, { type: 'project', id: projectId });
    assert.equal(budget.resetTimezone, 'UTC');
    assert.equal(budget.currency, 'USD');
    assert.equal(budget.sharedCap, false);
    assert.equal(budget.coversProjectAs, 'whole_project');
    assert.deepEqual(budget.effectiveLimits, {
      dailyMinor: 150, monthlyMinor: 10000, dailyTokens: 500, monthlyTokens: 5000,
      dailyTimeMs: 3_600_000, monthlyTimeMs: 86_400_000,
    });
    assert.deepEqual(budget.metrics.configured, [
      'dailyMinor', 'monthlyMinor', 'dailyTokens', 'monthlyTokens', 'dailyTimeMs', 'monthlyTimeMs',
    ]);
    assert.deepEqual(budget.metrics.forecasted, ['dailyMinor', 'monthlyMinor', 'dailyTokens', 'monthlyTokens']);
    assert.deepEqual(budget.metrics.unsupported.map((entry) => entry.metric), ['dailyTimeMs', 'monthlyTimeMs']);
    assert.equal(view.unsupported.length, 2);
    for (const unsupported of view.unsupported) {
      assert.equal(unsupported.reason, 'unit_not_supported');
      assert.equal(unsupported.unit, null);
    }

    assert.deepEqual(view.units, ['costCents', 'tokens']);
    assert.equal(view.forecasts.length, 4);
    assert.deepEqual(view.forecasts.map((item) => item.metric), ['dailyMinor', 'monthlyMinor', 'dailyTokens', 'monthlyTokens']);

    // ---- monthly cost: 3900 spent (measured only), linear projection 4741 ----
    const monthly = forecastFor(view, limit.id, 'monthlyMinor');
    assert.equal(monthly.window, 'monthly');
    assert.equal(monthly.unit, 'costCents');
    assert.equal(monthly.currency, 'USD');
    assert.equal(monthly.limit, 10000);
    assert.deepEqual(monthly.period, {
      window: 'monthly', timezone: 'UTC',
      start: '2026-12-01T00:00:00.000Z', end: '2027-01-01T00:00:00.000Z', periodMs: 31 * 86_400_000,
    });
    const mf = monthly.forecast;
    assert.equal(mf.schema, 'shall.budgetForecast.v1');
    assert.equal(mf.advisoryOnly, true);
    assert.equal(mf.sideEffects, false);
    assert.equal(mf.enforcement, 'none');
    assert.equal(mf.status, 'ok');
    assert.equal(mf.unit, 'costCents');
    assert.equal(mf.currency, 'USD');
    assert.equal(mf.budget.limit, 10000);
    assert.equal(mf.totalSpent, 3900);
    assert.equal(mf.includedRecords, 5);
    assert.equal(mf.remainingBudget, 6100);
    assert.equal(mf.usedRatioBps, 3900);
    assert.equal(mf.projectedPeriodEndSpend, 4741);
    assert.equal(mf.projectedRemainingBudget, 5259);
    assert.equal(mf.projectedRatioBps, 4741);
    assert.equal(mf.projectedOverBudget, false);
    assert.equal(mf.exhaustsBeforePeriodEnd, false);
    assert.equal(mf.budgetExhausted, false);
    assert.equal(mf.timeToExhaustionReason, null);
    assert.equal(mf.burnRate.method, 'elapsed_average');
    assert.equal(mf.burnRate.spend, 3900);
    assert.equal(mf.burnRate.sampleCount, 5);
    assert.equal(mf.burnRate.windowStart, '2026-12-01T00:00:00.000Z');
    assert.equal(mf.burnRate.windowEnd, '2026-12-26T12:00:00.000Z');
    assert.equal(mf.confidence.sampleCount, 5);
    assert.equal(mf.confidence.level, 'high');

    // Window boundaries: start-inclusive, end-exclusive, after-now excluded.
    assert.deepEqual(mf.excluded, {
      duplicatesRemoved: 0, conflictingDuplicateIds: 0, undated: 0,
      beforePeriod: 1, atOrAfterPeriodEnd: 1, afterNow: 1,
      estimated: 1, unavailable: 1, unspecified: 0,
    });
    assert.deepEqual(mf.counts, {
      inputRecords: 10,
      uniqueRecords: 10,
      includedRecords: 7,
      includedMeasuredRecords: 5,
      rateSampleRecords: 5,
      byProvenanceInWindow: { measured: 5, estimated: 1, unavailable: 1, unspecified: 0 },
    });
    assert.ok(mf.warnings.includes('out_of_window_records_excluded'));
    assert.ok(mf.warnings.includes('non_measured_records_excluded'));

    // Categories exclude estimated/unknown/included and the resolved unknown original.
    assert.deepEqual(mf.categories.map((entry) => [entry.key, entry.amount, entry.records]), [
      ['prompt', 2500, 2], ['review', 1000, 1], ['tool_fee', 300, 1], ['output', 100, 1],
    ]);
    assert.equal(mf.breakdowns.model[0].key, 'unattributed');
    assert.equal(mf.breakdowns.provider[0].key, 'unattributed');
    assert.deepEqual(mf.breakdowns.taskId.map((entry) => [entry.key, entry.amount]), [
      ['task-alpha', 2000], ['unattributed', 1900],
    ]);
    assert.equal(mf.costBehavior.explicit, false);
    assert.equal(mf.costBehavior.inferred, false);
    assert.equal(mf.alerts.triggeredCount, 0);
    assert.equal(mf.alerts.count, 5);
    assert.equal(mf.alerts.evaluated.length, 5);

    // ---- monthly tokens: 1610 spent, projected 1957 ----
    const monthlyTokens = forecastFor(view, limit.id, 'monthlyTokens');
    assert.equal(monthlyTokens.unit, 'tokens');
    assert.equal(monthlyTokens.currency, null);
    assert.equal(monthlyTokens.limit, 5000);
    assert.equal(monthlyTokens.forecast.totalSpent, 1610);
    assert.equal(monthlyTokens.forecast.projectedPeriodEndSpend, 1957);
    assert.equal(monthlyTokens.forecast.alerts.triggeredCount, 0);

    // ---- daily cost: spent 100, projected 200 -> over budget + exhaustion alerts ----
    const daily = forecastFor(view, limit.id, 'dailyMinor');
    assert.equal(daily.limit, 150);
    assert.equal(daily.period.start, '2026-12-26T00:00:00.000Z');
    assert.equal(daily.period.end, '2026-12-27T00:00:00.000Z');
    assert.equal(daily.forecast.totalSpent, 100);
    assert.equal(daily.forecast.projectedPeriodEndSpend, 200);
    assert.equal(daily.forecast.projectedOverBudget, true);
    assert.equal(daily.forecast.projectedOverBudgetAmount, 50);
    assert.equal(daily.forecast.usedRatioBps, 6667);
    assert.equal(daily.forecast.projectedRatioBps, 13333);
    assert.equal(daily.forecast.timeToExhaustionMs, 21_600_000);
    assert.equal(daily.forecast.timeToExhaustionAt, '2026-12-26T18:00:00.000Z');
    assert.equal(daily.forecast.exhaustsBeforePeriodEnd, true);
    assert.deepEqual(daily.forecast.alerts.triggeredIds, [
      'projected-ratio-100', 'projected-over-budget', 'exhaustion-before-period-end',
    ]);
    assert.deepEqual(daily.forecast.categories.map((entry) => [entry.key, entry.amount, entry.records]), [['output', 100, 1]]);
    assert.equal(daily.forecast.horizons.length, 4);
    assert.equal(daily.forecast.horizons[3].fractionBps, 10000);
    assert.equal(daily.forecast.horizons[3].projectedSpend, 200);
    assert.equal(daily.forecast.horizons[3].at, '2026-12-27T00:00:00.000Z');
    // Only D (100) is in the UTC day window; later boundaries are excluded (afterNow=0 because afterPeriodEnd).
    assert.equal(daily.forecast.excluded.beforePeriod, 7);
    assert.equal(daily.forecast.excluded.atOrAfterPeriodEnd, 2);
    assert.equal(daily.forecast.excluded.afterNow, 0);
    assert.equal(daily.forecast.excluded.estimated, 0);
    assert.equal(daily.forecast.excluded.unavailable, 0);

    // ---- daily tokens: 10 -> 20 ----
    const dailyTokens = forecastFor(view, limit.id, 'dailyTokens');
    assert.equal(dailyTokens.limit, 500);
    assert.equal(dailyTokens.forecast.totalSpent, 10);
    assert.equal(dailyTokens.forecast.projectedPeriodEndSpend, 20);

    // Top-level advisory alert digest: exactly the 3 daily-cost triggers.
    assert.equal(view.alerts.advisoryOnly, true);
    assert.equal(view.alerts.triggeredCount, 3);
    assert.deepEqual(view.alerts.triggered.map((alert) => alert.id), [
      'projected-ratio-100', 'projected-over-budget', 'exhaustion-before-period-end',
    ]);
    assert.equal(view.alerts.triggered.every((alert) => alert.forecastMetric === 'dailyMinor' && alert.budgetId === limit.id), true);
    assert.equal(view.alerts.policy.thresholds.length, 5);
    assert.ok(view.limitations.some((line) => /not merge the outcome-economics resource_usage ledger/.test(line)));
    assert.ok(view.limitations.some((line) => /Linear projection of recorded measured spend only/.test(line)));

    // No raw note / secret from a usage row is echoed.
    assert.equal(res.text.includes('W842_USAGE_NOTE_SECRET_MUST_NOT_BE_ECHOED'), false);
    assert.equal(res.text.includes('W842 synthetic resolution'), false);
  } finally { runtime.db.close(); }
});

// ---------------------------------------------------------------------------
// 4. Query tunables: recent_window, window filter, budgetId filter
// ---------------------------------------------------------------------------

test('W842 HTTP query: recent_window uses the bounded rate window; window and budgetId filters narrow the forecasts', async () => {
  const clock = { now: NOW_MS };
  const runtime = createApp({ dbPath: ':memory:', autoStartScheduler: false, v7Now: () => clock.now });
  try {
    const projectId = 'p_w842_tunables';
    addProject(runtime, projectId);
    const limit = seedLegacyFixture(runtime, clock, projectId);

    const recent = await request(runtime, `${BUDGET_FORECAST_ROUTE_PATH}?projectId=${projectId}&method=recent_window&rateWindowMs=86400000`);
    assert.equal(recent.status, 200, recent.text);
    const monthly = forecastFor(recent.body.view, limit.id, 'monthlyMinor');
    assert.equal(monthly.forecast.status, 'ok');
    assert.equal(monthly.forecast.burnRate.method, 'recent_window');
    assert.equal(monthly.forecast.burnRate.windowStart, '2026-12-25T12:00:00.000Z');
    assert.equal(monthly.forecast.burnRate.windowEnd, '2026-12-26T12:00:00.000Z');
    assert.equal(monthly.forecast.burnRate.spend, 600);
    assert.equal(monthly.forecast.burnRate.sampleCount, 2);
    assert.equal(monthly.forecast.totalSpent, 3900);
    assert.equal(monthly.forecast.projectedPeriodEndSpend, 7200);
    assert.equal(recent.body.view.query.method, 'recent_window');
    assert.equal(recent.body.view.query.rateWindowMs, 86400000);

    const dailyOnly = await request(runtime, `${BUDGET_FORECAST_ROUTE_PATH}?projectId=${projectId}&window=daily`);
    assert.equal(dailyOnly.status, 200, dailyOnly.text);
    assert.deepEqual(dailyOnly.body.view.forecasts.map((item) => item.metric), ['dailyMinor', 'dailyTokens']);
    assert.equal(dailyOnly.body.view.unsupported.length, 1);
    assert.equal(dailyOnly.body.view.unsupported[0].metric, 'dailyTimeMs');
    assert.equal(dailyOnly.body.view.budgets[0].metrics.forecasted.length, 2);

    const monthlyOnly = await request(runtime, `${BUDGET_FORECAST_ROUTE_PATH}?projectId=${projectId}&window=monthly`);
    assert.deepEqual(monthlyOnly.body.view.forecasts.map((item) => item.metric), ['monthlyMinor', 'monthlyTokens']);

    const byBudget = await request(runtime, `${BUDGET_FORECAST_ROUTE_PATH}?projectId=${projectId}&budgetId=${limit.id}`);
    assert.equal(byBudget.status, 200);
    assert.equal(byBudget.body.view.forecasts.length, 4);
    const unknownBudget = await request(runtime, `${BUDGET_FORECAST_ROUTE_PATH}?projectId=${projectId}&budgetId=b_does_not_exist`);
    assert.equal(unknownBudget.status, 200);
    assert.equal(unknownBudget.body.view.forecasts.length, 0);
    assert.equal(unknownBudget.body.view.budgets.length, 0);
    assert.equal(unknownBudget.body.view.availability.status, 'unavailable');
    assert.ok(unknownBudget.body.view.availability.reasons.includes('budget_id_not_found'));
    assert.ok(unknownBudget.body.view.notes.some((line) => line.includes('budgetId')));

    const minSamples = await request(runtime, `${BUDGET_FORECAST_ROUTE_PATH}?projectId=${projectId}&minimumSamples=50`);
    assert.equal(minSamples.status, 200);
    for (const item of minSamples.body.view.forecasts) {
      assert.equal(item.status, 'insufficient_data');
      assert.deepEqual(item.reasons, ['insufficient_samples']);
      assert.equal(item.forecast.projectedPeriodEndSpend, null);
    }
    assert.equal(minSamples.body.view.availability.status, 'insufficient_data');
    assert.ok(minSamples.body.view.availability.reasons.includes('insufficient_samples'));
  } finally { runtime.db.close(); }
});

// ---------------------------------------------------------------------------
// 5. Honest empty / non-measured responses
// ---------------------------------------------------------------------------

test('W842 HTTP: empty project -> 200 no_budget, zero forecasts and no fabricated numbers', async () => {
  const clock = { now: NOW_MS };
  const runtime = createApp({ dbPath: ':memory:', autoStartScheduler: false, v7Now: () => clock.now });
  try {
    addProject(runtime, 'p_w842_empty');
    const res = await request(runtime, `${BUDGET_FORECAST_ROUTE_PATH}?projectId=p_w842_empty`);
    assert.equal(res.status, 200, res.text);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    const view = res.body.view;
    assert.equal(view.availability.status, 'no_budget');
    assert.deepEqual(view.availability.reasons, ['no_budget_for_project']);
    assert.equal(view.availability.hasBudget, false);
    assert.equal(view.availability.forecastCounts.total, 0);
    assert.deepEqual(view.budgets, []);
    assert.deepEqual(view.forecasts, []);
    assert.deepEqual(view.unsupported, []);
    assert.deepEqual(view.units, []);
    assert.equal(view.source.totalBudgets, 0);
    assert.equal(view.source.totalUsageRows, 0);
    assert.equal(view.source.applicableBudgets, 0);
    assert.equal(view.source.truncated, false);
    assert.ok(view.notes.some((line) => /No stored budget/.test(line)));
    assert.equal(res.text.includes('projectedPeriodEndSpend'), false, 'no fabricated projection in a no-budget view');
    assert.equal(res.text.includes('totalSpent'), false, 'no fabricated spend in a no-budget view');
  } finally { runtime.db.close(); }
});

test('W842 HTTP: budget exists but only estimated/unavailable/included usage -> insufficient_data, null projection, no fake number', async () => {
  const clock = { now: NOW_MS };
  const runtime = createApp({ dbPath: ':memory:', autoStartScheduler: false, v7Now: () => clock.now });
  try {
    const projectId = 'p_w842_unmeasured';
    addProject(runtime, projectId);
    const limit = setProjectBudget(runtime, projectId, { monthlyMinor: 5000, label: 'unmeasured project' });
    recordUsageAt(runtime, clock, { kind: 'estimated', scope: { projectId }, category: 'prompt', amountMinor: 400, tokens: 10, at: T('2026-12-20T00:00:00.000Z') });
    recordUsageAt(runtime, clock, { kind: 'unknown', scope: { projectId }, category: 'prompt', tokens: 0, at: T('2026-12-21T00:00:00.000Z') });
    recordUsageAt(runtime, clock, { kind: 'included', scope: { projectId }, category: 'prompt', amountMinor: 0, tokens: 0, at: T('2026-12-22T00:00:00.000Z') });
    clock.now = NOW_MS;

    const res = await request(runtime, `${BUDGET_FORECAST_ROUTE_PATH}?projectId=${projectId}`);
    assert.equal(res.status, 200, res.text);
    const view = res.body.view;
    assert.equal(view.availability.status, 'insufficient_data');
    assert.deepEqual(view.availability.reasons, ['no_measured_records']);
    assert.equal(view.availability.forecastCounts.insufficient_data, 1);
    assert.equal(view.forecasts.length, 1);
    const item = view.forecasts[0];
    assert.equal(item.budgetId, limit.id);
    assert.equal(item.metric, 'monthlyMinor');
    assert.equal(item.status, 'insufficient_data');
    assert.deepEqual(item.reasons, ['no_measured_records']);
    const f = item.forecast;
    assert.equal(f.totalSpent, 0);
    assert.equal(f.includedRecords, 0);
    assert.equal(f.projectedPeriodEndSpend, null);
    assert.equal(f.projectedRemainingBudget, null);
    assert.equal(f.timeToExhaustionMs, null);
    assert.equal(f.timeToExhaustionAt, null);
    assert.equal(f.exhaustsBeforePeriodEnd, null);
    assert.equal(f.confidence, null);
    assert.deepEqual(f.horizons, []);
    assert.equal(f.alerts.triggeredCount, 0);
    assert.equal(f.alerts.evaluated.every((alert) => alert.triggered === false), true);
    assert.equal(f.excluded.estimated, 1);
    assert.equal(f.excluded.unavailable, 1);
    assert.equal(f.excluded.unspecified, 0);
    assert.equal(f.counts.byProvenanceInWindow.estimated, 1);
    assert.equal(f.counts.byProvenanceInWindow.unavailable, 1);
    assert.ok(view.notes.some((line) => /included \(subscription-covered/.test(line)));
  } finally { runtime.db.close(); }
});

// ---------------------------------------------------------------------------
// 6. Strict HTTP errors, GET-only, no writes, no echo
// ---------------------------------------------------------------------------

test('W842 HTTP: malformed/unknown/duplicate query fixed 400; unknown project 404 no echo; GET-only; no-store; no writes', async () => {
  const clock = { now: NOW_MS };
  const runtime = createApp({ dbPath: ':memory:', autoStartScheduler: false, v7Now: () => clock.now });
  try {
    const projectId = 'p_w842_errors';
    addProject(runtime, projectId);
    const limit = setProjectBudget(runtime, projectId, { monthlyMinor: 10000 });
    recordUsageAt(runtime, clock, { kind: 'measured', scope: { projectId }, category: 'prompt', amountMinor: 7, tokens: 3, at: T('2026-12-20T00:00:00.000Z') });
    clock.now = NOW_MS;
    const countRows = () => ['workforce_settings', 'projects', 'resource_usage', 'audit_events']
      .map((table) => runtime.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n).join(',');
    const changesBefore = runtime.db.prepare('SELECT total_changes() AS n').get().n;
    const rowsBefore = countRows();

    const badQueries = [
      ['missing projectId', '', 400, BUDGET_FORECAST_ERROR_CODES.projectRequired],
      ['blank projectId', 'projectId=%20', 400, BUDGET_FORECAST_ERROR_CODES.invalidQuery],
      ['unknown param secret', 'projectId=p_w842_errors&foo=SECRET_ECHO_VALUE', 400, BUDGET_FORECAST_ERROR_CODES.invalidQuery],
      ['window invalid secret', 'projectId=p_w842_errors&window=SECRET_ECHO_VALUE', 400, BUDGET_FORECAST_ERROR_CODES.invalidQuery],
      ['method invalid', 'projectId=p_w842_errors&method=SECRET_ECHO_VALUE', 400, BUDGET_FORECAST_ERROR_CODES.invalidQuery],
      ['rateWindowMs without method', 'projectId=p_w842_errors&rateWindowMs=1000', 400, BUDGET_FORECAST_ERROR_CODES.invalidQuery],
      ['recent_window missing window', 'projectId=p_w842_errors&method=recent_window', 400, BUDGET_FORECAST_ERROR_CODES.invalidQuery],
      ['rateWindowMs malformed', 'projectId=p_w842_errors&method=recent_window&rateWindowMs=SECRET_ECHO_VALUE', 400, BUDGET_FORECAST_ERROR_CODES.invalidQuery],
      ['minimumSamples 0', 'projectId=p_w842_errors&minimumSamples=0', 400, BUDGET_FORECAST_ERROR_CODES.invalidQuery],
      ['minimumSamples 101', 'projectId=p_w842_errors&minimumSamples=101', 400, BUDGET_FORECAST_ERROR_CODES.invalidQuery],
      ['confidenceSampleTarget 0', 'projectId=p_w842_errors&confidenceSampleTarget=0', 400, BUDGET_FORECAST_ERROR_CODES.invalidQuery],
      ['budgetId malformed', 'projectId=p_w842_errors&budgetId=SECRET_ECHO_VALUE%00', 400, BUDGET_FORECAST_ERROR_CODES.invalidQuery],
      ['duplicate projectId', 'projectId=p_w842_errors&projectId=p_w842_errors', 400, BUDGET_FORECAST_ERROR_CODES.invalidQuery],
      ['duplicate window', 'projectId=p_w842_errors&window=daily&window=daily', 400, BUDGET_FORECAST_ERROR_CODES.invalidQuery],
    ];
    for (const [label, query, status, code] of badQueries) {
      const res = await request(runtime, `${BUDGET_FORECAST_ROUTE_PATH}?${query}`);
      assert.equal(res.status, status, `${label}: ${res.text}`);
      assert.equal(res.body.ok, false, label);
      assert.equal(res.body.code, code, label);
      assert.equal(res.headers.get('cache-control'), 'no-store', label);
      assert.equal(res.text.includes('SECRET_ECHO_VALUE'), false, label);
    }
    for (const secretProject of ['SECRET_MISSING_PROJECT', 'SECRET_ECHO_VALUE']) {
      const res = await request(runtime, `${BUDGET_FORECAST_ROUTE_PATH}?projectId=${secretProject}`);
      assert.equal(res.status, 404);
      assert.equal(res.body.code, BUDGET_FORECAST_ERROR_CODES.projectNotFound);
      assert.equal(res.body.ok, false);
      assert.equal(res.text.includes(secretProject), false, 'unknown project id is never echoed');
      assert.equal(res.headers.get('cache-control'), 'no-store');
    }
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const res = await request(runtime, `${BUDGET_FORECAST_ROUTE_PATH}?projectId=${projectId}`, {
        method, body: { projectId },
      });
      assert.equal(res.status, 404, `${method} has no route (GET-only surface)`);
    }

    const ok = await request(runtime, `${BUDGET_FORECAST_ROUTE_PATH}?projectId=${projectId}`);
    assert.equal(ok.status, 200, ok.text);
    assert.equal(ok.headers.get('cache-control'), 'no-store');
    assert.equal(ok.body.view.forecasts[0].budgetId, limit.id);
    assert.equal(ok.body.view.forecasts[0].forecast.totalSpent, 7);
    assert.equal(ok.body.view.forecasts[0].forecast.projectedPeriodEndSpend, 9);

    // No SELECT-only route wrote anything.
    assert.equal(runtime.db.prepare('SELECT total_changes() AS n').get().n, changesBefore, 'GET must not change SQLite total_changes');
    assert.equal(countRows(), rowsBefore, 'GET must not change table row counts');
  } finally { runtime.db.close(); }
});

// ---------------------------------------------------------------------------
// 7. Multiple-project scoping + shared ancestor budget project slice
// ---------------------------------------------------------------------------

test('W842 HTTP project scoping: other project budgets/usage never leak; shared workspace budget is a project slice only', async () => {
  const clock = { now: NOW_MS };
  const runtime = createApp({ dbPath: ':memory:', autoStartScheduler: false, v7Now: () => clock.now });
  try {
    const pA = 'p_w842_scope_a';
    const pB = 'p_w842_scope_b';
    addProject(runtime, pA);
    addProject(runtime, pB);
    const limitA = setProjectBudget(runtime, pA, { monthlyMinor: 10000, label: 'W842 scope-A budget' });
    const limitB = setProjectBudget(runtime, pB, { monthlyMinor: 20000, label: 'W842 scope-B budget' });
    const shared = addLimit(runtime, { scope: 'workspace', scopeId: runtime.bootstrap.workspaceId, monthlyMinor: 30000, label: 'Workspace shared cap' });
    const scopeA = { projectId: pA, workspaceId: runtime.bootstrap.workspaceId, accountId: runtime.bootstrap.owner.id };
    const scopeB = { projectId: pB, workspaceId: runtime.bootstrap.workspaceId, accountId: runtime.bootstrap.owner.id };
    recordUsageAt(runtime, clock, { kind: 'measured', scope: scopeA, category: 'prompt', amountMinor: 1000, tokens: 10, at: T('2026-12-10T00:00:00.000Z'), note: 'W842_SECRET_A_NOTE' });
    recordUsageAt(runtime, clock, { kind: 'measured', scope: scopeB, category: 'prompt', amountMinor: 5000, tokens: 20, at: T('2026-12-10T00:00:00.000Z'), note: 'W842_SECRET_B_NOTE' });
    clock.now = NOW_MS;

    const resA = await request(runtime, `${BUDGET_FORECAST_ROUTE_PATH}?projectId=${pA}`);
    assert.equal(resA.status, 200, resA.text);
    const viewA = resA.body.view;
    assert.equal(viewA.source.totalBudgets, 3);
    assert.equal(viewA.source.applicableBudgets, 2);
    assert.equal(viewA.source.totalUsageRows, 2);
    assert.equal(viewA.source.otherProjectUsageRowsExcluded, 1);
    assert.deepEqual(viewA.budgets.map((budget) => budget.id).sort(), [limitA.id, shared.id].sort());
    assert.equal(viewA.budgets.some((budget) => budget.id === limitB.id), false, 'other project budget is absent');
    assert.equal(viewA.forecasts.length, 2);
    assert.equal(forecastFor(viewA, limitA.id, 'monthlyMinor').forecast.totalSpent, 1000);
    assert.equal(forecastFor(viewA, limitA.id, 'monthlyMinor').forecast.projectedPeriodEndSpend, 1216);
    const sharedA = forecastFor(viewA, shared.id, 'monthlyMinor');
    assert.equal(sharedA.forecast.totalSpent, 1000, 'shared cap counts only project A usage (not B 5000)');
    assert.equal(sharedA.forecast.projectedPeriodEndSpend, 1216);
    assert.equal(sharedA.limit, 30000);
    assert.equal(viewA.forecasts.some((item) => item.budgetId === limitB.id), false);
    const sharedBudget = viewA.budgets.find((budget) => budget.id === shared.id);
    assert.equal(sharedBudget.sharedCap, true);
    assert.equal(sharedBudget.coversProjectAs, 'project_slice');
    assert.ok(viewA.notes.some((line) => /project slice/.test(line)));
    assert.equal(resA.text.includes(pB), false, 'other project id never appears');
    assert.equal(resA.text.includes('W842 scope-B budget'), false, 'other project budget label never appears');
    assert.equal(resA.text.includes('W842_SECRET_A_NOTE') || resA.text.includes('W842_SECRET_B_NOTE'), false);

    const resB = await request(runtime, `${BUDGET_FORECAST_ROUTE_PATH}?projectId=${pB}`);
    assert.equal(resB.status, 200, resB.text);
    const viewB = resB.body.view;
    assert.deepEqual(viewB.budgets.map((budget) => budget.id).sort(), [limitB.id, shared.id].sort());
    assert.equal(viewB.source.applicableBudgets, 2);
    assert.equal(viewB.source.otherProjectUsageRowsExcluded, 1);
    assert.equal(forecastFor(viewB, limitB.id, 'monthlyMinor').forecast.totalSpent, 5000);
    assert.equal(forecastFor(viewB, limitB.id, 'monthlyMinor').forecast.projectedPeriodEndSpend, 6078);
    assert.equal(forecastFor(viewB, shared.id, 'monthlyMinor').forecast.totalSpent, 5000, 'shared cap counts only project B usage');
    assert.equal(resB.text.includes(pA), false);
    assert.equal(resB.text.includes('W842 scope-A budget'), false);

    // The other project's budget id can never be selected through budgetId.
    const cross = await request(runtime, `${BUDGET_FORECAST_ROUTE_PATH}?projectId=${pA}&budgetId=${limitB.id}`);
    assert.equal(cross.status, 200);
    assert.equal(cross.body.view.forecasts.length, 0);
    assert.equal(cross.body.view.budgets.length, 0);
    assert.equal(cross.body.view.availability.status, 'unavailable');
    assert.ok(cross.body.view.availability.reasons.includes('budget_id_not_found'));
    assert.equal(cross.text.includes('W842 scope-B budget'), false);
    assert.equal(cross.text.includes('W842 scope-B budget'), false);

    const unknown = await request(runtime, `${BUDGET_FORECAST_ROUTE_PATH}?projectId=p_w842_scope_missing`);
    assert.equal(unknown.status, 404);
    assert.equal(unknown.body.code, BUDGET_FORECAST_ERROR_CODES.projectNotFound);
    assert.equal(unknown.text.includes('p_w842_scope_missing'), false);
  } finally { runtime.db.close(); }
});

// ---------------------------------------------------------------------------
// 8. Unified SpendingAuthority authority path
// ---------------------------------------------------------------------------

async function postJson(runtime, path, body) {
  const res = await request(runtime, path, { method: 'POST', body });
  return res;
}

async function seedUnified(runtime, clock) {
  // Budgets are created generous first (so real reservations are allowed),
  // usage is recorded through the real authority reserve/reconcile path, then
  // the stored limits are set to the final values (same path upserts).
  const pA = 'p_w842_unified_a';
  const pB = 'p_w842_unified_b';
  for (const id of [pA, pB]) {
    runtime.db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
      .run(id, runtime.bootstrap.workspaceId, `W842 ${id}`, 'greenfield', 'active');
  }
  const accountId = runtime.bootstrap.owner.id;
  const workspaceId = runtime.bootstrap.workspaceId;
  const path = { accountId, workspaceId, projectId: pA };
  const generous = { path, dailyMinor: 100000000, monthlyMinor: 100000000, dailyTokens: 100000000, monthlyTokens: 100000000, resetTimezone: 'UTC', label: 'W842 unified cap' };
  let res = await postJson(runtime, '/api/v1/v7/spending/budgets', generous);
  assert.equal(res.status, 201, res.text);

  const authority = runtime.v7Spending.authority;
  let seq = 0;
  const spend = (projectId, atIso, amountMinor, tokens, category) => {
    clock.now = T(atIso);
    seq += 1;
    const decision = authority.reserve({
      scope: { accountId, workspaceId, projectId },
      call: { operationId: `w842-op-${seq}`, attempt: 1, channel: 'scheduler' },
      category,
      pricing: 'fixed',
      estimatedMaxMinor: amountMinor,
      estimatedMaxTokens: tokens,
    });
    assert.equal(decision.allowed, true, `synthetic reserve ${seq} must be allowed: ${decision.code}`);
    const reconciled = authority.reconcile(decision.reservationId, { kind: 'measured', amountMinor, tokens });
    assert.equal(reconciled.reconciled, true, `synthetic reconcile ${seq} must succeed: ${reconciled.code}`);
  };
  spend(pA, '2026-12-01T00:00:00.000Z', 2000, 1000, 'prompt');
  spend(pA, '2026-12-10T12:00:00.000Z', 1000, 500, 'review');
  spend(pA, '2026-12-25T23:59:59.000Z', 500, 100, 'prompt');
  spend(pA, '2026-12-26T00:00:00.000Z', 100, 10, 'output');
  spend(pB, '2026-12-20T00:00:00.000Z', 7777, 4000, 'prompt');

  res = await postJson(runtime, '/api/v1/v7/spending/budgets', {
    path, dailyMinor: 150, monthlyMinor: 10000, dailyTokens: 500, monthlyTokens: 5000,
    resetTimezone: 'UTC', label: 'W842 unified cap',
  });
  assert.equal(res.status, 201, res.text);
  clock.now = NOW_MS;
  return { pA, pB, accountId, workspaceId, budgetId: res.body.budget.id };
}

test('W842 HTTP unified SpendingAuthority: reads the ONE unified state when enabled, lists effective path budgets, excludes other project usage', async () => {
  const clock = { now: NOW_MS };
  const runtime = createApp({
    dbPath: ':memory:', autoStartScheduler: false, v7UnifiedSpending: true, v7Now: () => clock.now,
    v7HostResourceFacts: () => ({}),
  });
  try {
    const { pA, pB, accountId, workspaceId, budgetId } = await seedUnified(runtime, clock);
    const res = await request(runtime, `${BUDGET_FORECAST_ROUTE_PATH}?projectId=${pA}`);
    assert.equal(res.status, 200, res.text);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    const view = res.body.view;
    assert.equal(view.authority.kind, 'unified-spending');
    assert.equal(view.authority.unifiedSpendingEnabled, true);
    assert.equal(view.source.authorityKind, 'unified-spending');
    assert.equal(view.source.budgetStore, 'workforce_settings:v7.spending.state.v1');
    assert.equal(view.source.totalBudgets, 1);
    assert.equal(view.source.applicableBudgets, 1);
    assert.equal(view.source.totalUsageRows, 5);
    assert.equal(view.source.projectUsageRows, 4);
    assert.equal(view.source.otherProjectUsageRowsExcluded, 1);
    assert.equal(view.source.usageKinds.measured, 4);
    assert.equal(view.source.malformedUsageRows, 0);
    assert.equal(view.source.truncated, false);
    assert.equal(view.budgets.length, 1);
    assert.equal(view.budgets[0].id, budgetId);
    assert.deepEqual(view.budgets[0].scopePath, { accountId, workspaceId, projectId: pA });
    assert.deepEqual(view.budgets[0].effectiveLimits, {
      dailyMinor: 150, monthlyMinor: 10000, dailyTokens: 500, monthlyTokens: 5000,
    });
    assert.equal(view.budgets[0].sharedCap, false);
    assert.equal(view.budgets[0].coversProjectAs, 'whole_project');
    assert.equal(view.availability.status, 'ok');
    assert.equal(view.availability.forecastCounts.total, 4);

    const monthly = forecastFor(view, budgetId, 'monthlyMinor');
    assert.equal(monthly.forecast.totalSpent, 3600, 'other project 7777 must not be counted');
    assert.equal(monthly.forecast.projectedPeriodEndSpend, 4376);
    assert.equal(monthly.forecast.excluded.afterNow, 0);
    const daily = forecastFor(view, budgetId, 'dailyMinor');
    assert.equal(daily.forecast.totalSpent, 100);
    assert.equal(daily.forecast.projectedPeriodEndSpend, 200);
    assert.deepEqual(daily.forecast.alerts.triggeredIds, [
      'projected-ratio-100', 'projected-over-budget', 'exhaustion-before-period-end',
    ]);
    assert.equal(forecastFor(view, budgetId, 'monthlyTokens').forecast.totalSpent, 1610);
    assert.equal(forecastFor(view, budgetId, 'monthlyTokens').forecast.projectedPeriodEndSpend, 1957);
    assert.equal(res.text.includes(pB), false);
    assert.equal(res.text.includes('7777'), false);

    // A project-A budget does not cover project B: B stays honestly unbudgeted.
    const resB = await request(runtime, `${BUDGET_FORECAST_ROUTE_PATH}?projectId=${pB}`);
    assert.equal(resB.status, 200, resB.text);
    assert.equal(resB.body.view.availability.status, 'no_budget');
    assert.equal(resB.body.view.forecasts.length, 0);
    assert.equal(resB.body.view.source.otherProjectUsageRowsExcluded, 4);
    assert.equal(resB.text.includes(pA), false);
    assert.equal(resB.text.includes('7777'), false);
  } finally { runtime.db.close(); }
});

test('W842 HTTP unified hierarchy: child effective caps are clamped by the ancestor and a shared account cap is a project slice', async () => {
  const clock = { now: NOW_MS };
  const runtime = createApp({
    dbPath: ':memory:', autoStartScheduler: false, v7UnifiedSpending: true, v7Now: () => clock.now,
    v7HostResourceFacts: () => ({}),
  });
  try {
    const projectId = 'p_w842_hierarchy';
    runtime.db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
      .run(projectId, runtime.bootstrap.workspaceId, 'W842 hierarchy', 'greenfield', 'active');
    const accountId = runtime.bootstrap.owner.id;
    const workspaceId = runtime.bootstrap.workspaceId;
    const accountBudget = await postJson(runtime, '/api/v1/v7/spending/budgets', {
      path: { accountId, workspaceId }, dailyMinor: 100000, monthlyMinor: 10000, label: 'account parent',
    });
    assert.equal(accountBudget.status, 201, accountBudget.text);
    const projectBudget = await postJson(runtime, '/api/v1/v7/spending/budgets', {
      path: { accountId, workspaceId, projectId }, dailyMinor: 50000, monthlyMinor: 20000, label: 'project child',
    });
    assert.equal(projectBudget.status, 201, projectBudget.text);
    const budgetRows = await request(runtime, '/api/v1/v7/spending/budgets');
    const projectView = budgetRows.body.budgets.find((budget) => budget.id === projectBudget.body.budget.id);
    assert.equal(projectView.effective.monthlyMinor, 10000, 'authority clamps the child to the ancestor cap');
    assert.equal(projectView.requested.monthlyMinor, 20000);

    clock.now = NOW_MS;
    const res = await request(runtime, `${BUDGET_FORECAST_ROUTE_PATH}?projectId=${projectId}`);
    assert.equal(res.status, 200, res.text);
    const view = res.body.view;
    assert.equal(view.budgets.length, 2);
    const accountRow = view.budgets.find((budget) => budget.id === accountBudget.body.budget.id);
    const projectRow = view.budgets.find((budget) => budget.id === projectBudget.body.budget.id);
    assert.equal(accountRow.sharedCap, true);
    assert.equal(accountRow.coversProjectAs, 'project_slice');
    assert.equal(projectRow.sharedCap, false);
    assert.equal(projectRow.coversProjectAs, 'whole_project');
    assert.equal(accountRow.effectiveLimits.monthlyMinor, 10000);
    assert.equal(projectRow.effectiveLimits.monthlyMinor, 10000);
    assert.equal(projectRow.effectiveLimits.dailyMinor, 50000);
    assert.equal(view.forecasts.length, 4, 'two stored budgets x two effective metrics each');
    const monthlyForecasts = view.forecasts.filter((item) => item.metric === 'monthlyMinor');
    assert.equal(monthlyForecasts.length, 2);
    assert.equal(monthlyForecasts.every((item) => item.limit === 10000), true);
    assert.equal(monthlyForecasts.every((item) => item.status === 'insufficient_data'), true, 'no usage yet');
    assert.equal(monthlyForecasts.every((item) => item.forecast.projectedPeriodEndSpend === null), true);
    assert.ok(view.notes.some((line) => line.includes('project slice')));

    // With no usage, daily + monthly stay honest insufficient_data (never a fake 0 projection).
    assert.equal(view.availability.status, 'insufficient_data');
    assert.equal(view.availability.forecastCounts.insufficient_data, 4);
  } finally { runtime.db.close(); }
});

// ---------------------------------------------------------------------------
// 9. Builder: malformed rows, unsupported units/currencies/timezones
// ---------------------------------------------------------------------------

test('W842 builder: malformed budgets/usage counted not thrown; JPY cost unsupported, tokens still forecast; invalid timezone unsupported', () => {
  const parsed = parseBudgetForecastQuery(new URLSearchParams('projectId=p1'));
  assert.equal(parsed.ok, true);
  const usage = [
    { id: 'u1', kind: 'measured', scope: { projectId: 'p1' }, category: 'prompt', amountMinor: 100, tokens: 10, timeMs: 5, currency: 'JPY', at: T('2026-12-10T00:00:00.000Z'), note: 'W842_BUILDER_SECRET' },
    { id: 'u2', kind: 'measured', scope: { projectId: 'p1' }, amountMinor: 100, tokens: 10, at: 'not-a-timestamp' },
    { id: 'u3', kind: 'measured', scope: { projectId: 'p1' }, amountMinor: -5, tokens: 1, at: T('2026-12-11T00:00:00.000Z') },
    { id: 'u4', kind: 'bogus', scope: { projectId: 'p1' }, amountMinor: 5, tokens: 1, at: T('2026-12-11T00:00:00.000Z') },
    { id: 'u5', kind: 'measured', scope: { projectId: 'p1' }, amountMinor: 5, tokens: -1, at: T('2026-12-11T00:00:00.000Z') },
    { id: 'm0', kind: 'measured', scope: { projectId: 'p1' }, amountMinor: 5, tokens: 1, at: T('2026-12-11T00:00:00.000Z') }, // valid: no category
    { id: 'x1', kind: 'measured', scope: { workspaceId: 'w1' }, amountMinor: 5, tokens: 1, at: T('2026-12-11T00:00:00.000Z') }, // no project -> unattributable
    null,
  ];
  const budgets = [
    { id: 'ok-jpy', scope: 'project', scopeId: 'p1', currency: 'JPY', resetTimezone: 'UTC', dailyMinor: 500, monthlyTokens: 1000 },
    { id: 'usd-mismatch', scope: 'project', scopeId: 'p1', currency: 'USD', resetTimezone: 'UTC', monthlyMinor: 2000 },
    { id: 'bad-scope', scope: 'mars', scopeId: 'p1', monthlyMinor: 1 },
    { id: 'bad-limit', scope: 'project', scopeId: 'p1', currency: 'JPY', monthlyMinor: -5 },
    { id: 'bad-zone', scope: 'project', scopeId: 'p1', currency: 'JPY', resetTimezone: 'Not/AZone', monthlyTokens: 100 },
  ];
  let view;
  assert.doesNotThrow(() => {
    view = buildBudgetForecastView({
      project: { id: 'p1', workspaceId: 'w1' },
      authority: {
        kind: 'legacy-budget-ledger', stateSchema: 'shall.budgetLedger.state.v1', currency: 'JPY', timezone: 'UTC',
        budgets, totalBudgetRows: budgets.length, usage, unknownResolutions: {},
      },
      ownerUserId: 'owner-1', nowMs: NOW_MS, query: parsed.query,
    });
  });
  assert.equal(view.source.malformedUsageRows, 5);
  assert.equal(view.source.malformedBudgetRows, 2);
  assert.equal(view.source.unattributableUsageRowsExcluded, 1);
  assert.equal(view.source.otherProjectUsageRowsExcluded, 0);
  assert.equal(view.source.applicableBudgets, 3);
  assert.equal(view.source.totalUsageRows, usage.length);

  // A malformed usage row / note value is never echoed; only the valid m0 is measured.
  assert.equal(JSON.stringify(view).includes('W842_BUILDER_SECRET'), false);

  const reasons = view.unsupported.map((entry) => `${entry.budgetId}:${entry.metric}:${entry.reason}`);
  assert.ok(reasons.includes('ok-jpy:dailyMinor:currency_minor_units_not_supported'));
  assert.ok(reasons.includes('usd-mismatch:monthlyMinor:budget_currency_mismatch'));
  assert.ok(reasons.includes('bad-zone:monthlyTokens:invalid_reset_timezone'));
  assert.equal(view.budgets.some((budget) => budget.id === 'bad-scope' || budget.id === 'bad-limit'), false);
  assert.equal(view.budgets.some((budget) => budget.id === 'usd-mismatch'), true, 'otherwise valid mismatched budget is still listed with its reason');

  // Tokens still forecast for the valid JPY budget; only measured rows contribute.
  const tokens = forecastFor(view, 'ok-jpy', 'monthlyTokens');
  assert.ok(tokens, 'monthlyTokens forecast exists');
  assert.equal(tokens.unit, 'tokens');
  assert.equal(tokens.limit, 1000);
  assert.equal(tokens.status, 'ok');
  assert.equal(tokens.forecast.totalSpent, 11, 'u1 tokens 10 + m0 tokens 1; malformed rows excluded');
  assert.equal(tokens.forecast.includedRecords, 2);
  assert.equal(view.availability.status, 'ok');
  assert.ok(view.notes.some((line) => /5 malformed usage row/.test(line)));
  assert.equal(view.source.usageKinds.measured, 2);
});

test('W842 builder: resetTimezone Asia/Dubai selects the exact UTC local month period and includes periodStart / excludes periodEnd', () => {
  const parsed = parseBudgetForecastQuery(new URLSearchParams('projectId=p1'));
  const budgets = [{ id: 'dubai-budget', scope: 'project', scopeId: 'p1', currency: 'USD', resetTimezone: 'Asia/Dubai', monthlyTokens: 1000 }];
  const usage = [
    { id: 'start', kind: 'measured', scope: { projectId: 'p1' }, tokens: 10, amountMinor: 0, at: T('2026-11-30T20:00:00.000Z') },
    { id: 'end', kind: 'measured', scope: { projectId: 'p1' }, tokens: 999, amountMinor: 0, at: T('2026-12-31T20:00:00.000Z') },
  ];
  const view = buildBudgetForecastView({
    project: { id: 'p1', workspaceId: 'w1' },
    authority: { kind: 'legacy-budget-ledger', stateSchema: 'shall.budgetLedger.state.v1', currency: 'USD', timezone: 'UTC', budgets, usage, totalBudgetRows: 1, unknownResolutions: {} },
    ownerUserId: 'owner-1', nowMs: NOW_MS, query: parsed.query,
  });
  const item = view.forecasts[0];
  assert.equal(item.period.start, '2026-11-30T20:00:00.000Z');
  assert.equal(item.period.end, '2026-12-31T20:00:00.000Z');
  assert.equal(item.period.timezone, 'Asia/Dubai');
  assert.equal(item.forecast.totalSpent, 10, 'periodStart included; periodEnd excluded');
  assert.equal(item.forecast.excluded.atOrAfterPeriodEnd, 1);
  assert.equal(item.forecast.excluded.beforePeriod, 0);
});

// ---------------------------------------------------------------------------
// 10. Auth-configured HTTP: 401 signed-out, 403 non-owner, owner 200, foreign denied
// ---------------------------------------------------------------------------

const CLIENT_ID = '1234567890-w842test.apps.googleusercontent.com';
const CLIENT_SECRET = 'w842-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43182/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-w842-owner', email: 'w842-owner@example.invalid', email_verified: true,
  name: 'W842 Owner', picture: 'https://example.invalid/w842-owner.png',
});
const OTHER_USER = Object.freeze({
  sub: 'google-sub-w842-other', email: 'w842-other@example.invalid', email_verified: true,
  name: 'W842 Other', picture: 'https://example.invalid/w842-other.png',
});
const AUTH_ENV_RESET = Object.freeze({
  SHALL_GOOGLE_CLIENT_ID: undefined, SHALL_GOOGLE_CLIENT_SECRET: undefined, SHALL_GOOGLE_REDIRECT_URI: undefined,
  SHALL_AUTH_TEST_IDP: undefined, SHALL_AUTH_TEST_DATA: undefined, SHALL_AUTH_COOKIE_SECURE: undefined,
  NODE_ENV: undefined, SHALL_RELEASE: undefined, SHALL_CHANNEL: undefined, SHALL_API_TOKEN: undefined,
  SHALL_TEST_ONLY_IDP: undefined,
});

async function withAuthEnv(overrides, run) {
  const merged = { ...AUTH_ENV_RESET, ...overrides };
  const saved = {};
  for (const key of Object.keys(merged)) saved[key] = process.env[key];
  try {
    for (const [key, value] of Object.entries(merged)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    return await run();
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

async function startW842Idp() {
  const previous = process.env.SHALL_TEST_ONLY_IDP;
  process.env.SHALL_TEST_ONLY_IDP = '1';
  try {
    return await startLoopbackTestIdentityProvider({
      clientId: CLIENT_ID, redirectUri: REDIRECT_URI, clientSecret: CLIENT_SECRET,
      users: [OWNER_USER, OTHER_USER], issuer: ISSUER,
    });
  } finally {
    if (previous === undefined) delete process.env.SHALL_TEST_ONLY_IDP;
    else process.env.SHALL_TEST_ONLY_IDP = previous;
  }
}

function setCookieInfo(response, name) {
  for (const line of response.headers.getSetCookie()) {
    const [pair] = line.split(';');
    const eq = pair.indexOf('=');
    if (pair.slice(0, eq).trim() !== name) continue;
    return { value: pair.slice(eq + 1).trim() };
  }
  return null;
}

async function signInW842(app, { params = {} } = {}) {
  const startRes = await app.request('http://localhost/api/v1/auth/google/start', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ returnTo: '/v3' }),
  });
  assert.equal(startRes.status, 200, `auth start failed: ${await startRes.clone().text()}`);
  const started = await startRes.json();
  const binding = setCookieInfo(startRes, 'shall_auth_binding');
  assert.ok(binding, 'start sets the binding cookie');
  const url = new URL(started.authorizationUrl);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));
  const response = await fetch(url, { redirect: 'manual' });
  assert.equal(response.status, 302);
  const callbackUrl = new URL(response.headers.get('location'));
  const callbackRes = await app.request(`http://localhost${callbackUrl.pathname}${callbackUrl.search}`, {
    headers: { cookie: `shall_auth_binding=${binding.value}` },
  });
  assert.equal(callbackRes.status, 302, `callback failed: ${await callbackRes.clone().text()}`);
  const session = setCookieInfo(callbackRes, 'shall_web_session');
  assert.ok(session, 'callback sets the session cookie');
  return { cookie: `shall_web_session=${session.value}` };
}

async function linkW842Identity(runtime, { subject, ownerUserId = runtime.bootstrap.owner.id, key }) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w842-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({ ownerUserId, issuer: ISSUER, subject, idempotencyKey: key ?? `w842-link-${subject}` });
  return service.completeLink({ claimId: claim.id, proofToken: proof.token, confirmation: { type: 'w842-test-verified-identity' } });
}

function createW842SecondAccount(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const orgId = 'o_w842_second';
  const userId = 'u_w842_second_owner';
  const workspaceId = 'w_w842_second';
  const projectId = 'p_w842_second';
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
    .run(orgId, owner.tenant_id, 'W842 Second Org');
  runtime.db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
    .run(userId, owner.tenant_id, 'w842-other@example.invalid', 'W842 Other Owner', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
    .run(orgId, userId, 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
    .run(workspaceId, orgId, 'W842 Second Workspace');
  runtime.db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
    .run(projectId, workspaceId, 'W842 Second Project', 'greenfield', 'active');
  return { orgId, userId, workspaceId, projectId };
}

test('W842 HTTP auth: signed-out 401, non-owner 403, instance owner 200, foreign project denied, no view leak, no-store', async () => {
  const provider = await startW842Idp();
  try {
    await withAuthEnv({
      SHALL_GOOGLE_CLIENT_ID: CLIENT_ID, SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
      SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI, SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1',
    }, async () => {
      const runtime = createApp({
        dbPath: ':memory:', autoStartScheduler: false, authTestIdp: provider, v7Now: () => NOW_MS,
        pluginHealthTimeoutMs: 50, pluginHealthCacheTtlMs: 0,
      });
      try {
        await linkW842Identity(runtime, { subject: OWNER_USER.sub });
        const second = createW842SecondAccount(runtime);
        await linkW842Identity(runtime, { subject: OTHER_USER.sub, ownerUserId: second.userId, key: 'w842-link-other' });
        const owner = await signInW842(runtime.app);
        const other = await signInW842(runtime.app, { params: { test_user: '1' } });

        const projectId = 'p_w842_auth_owner';
        addProject(runtime, projectId);
        const limit = runtime.v7Runtime.budget.setLimit({ scope: 'project', scopeId: projectId, currency: 'USD', resetTimezone: 'UTC', monthlyMinor: 10000, label: 'W842 auth project cap' });
        runtime.v7Runtime.ledger.recordUsage({ kind: 'measured', scope: { projectId }, category: 'prompt', amountMinor: 40, tokens: 2, at: T('2026-12-20T00:00:00.000Z') });
        // Foreign project data must never appear in the owner's failed request.
        runtime.v7Runtime.budget.setLimit({ scope: 'project', scopeId: second.projectId, currency: 'USD', resetTimezone: 'UTC', monthlyMinor: 99999, label: 'W842 foreign secret cap' });
        runtime.v7Runtime.ledger.recordUsage({ kind: 'measured', scope: { projectId: second.projectId }, category: 'review', amountMinor: 54321, tokens: 4321, at: T('2026-12-20T00:00:00.000Z') });

        const path = `${BUDGET_FORECAST_ROUTE_PATH}?projectId=${projectId}`;
        const signedOut = await request(runtime, path);
        assert.equal(signedOut.status, 401);
        assert.equal(signedOut.body.code, 'auth/not-signed-in');
        assert.equal(signedOut.headers.get('cache-control'), 'no-store');
        assert.equal(typeof signedOut.body.view, 'undefined');
        assert.equal(signedOut.text.includes('monthlyMinor'), false);
        const signedOutBad = await request(runtime, `${BUDGET_FORECAST_ROUTE_PATH}?projectId=${projectId}&foo=bar`);
        assert.equal(signedOutBad.status, 401, 'the auth gate runs before query validation');
        assert.equal(typeof signedOutBad.body.view, 'undefined');

        const nonOwner = await request(runtime, path, { cookie: other.cookie });
        assert.equal(nonOwner.status, 403, nonOwner.text);
        assert.equal(nonOwner.body.code, 'authz/route-not-wired');
        assert.equal(nonOwner.headers.get('cache-control'), 'no-store');
        assert.equal(typeof nonOwner.body.view, 'undefined');
        assert.equal(nonOwner.text.includes('monthlyMinor'), false);
        assert.equal(nonOwner.text.includes('totalSpent'), false);

        const ownerRes = await request(runtime, path, { cookie: owner.cookie });
        assert.equal(ownerRes.status, 200, ownerRes.text);
        assert.equal(ownerRes.body.ok, true);
        assert.equal(ownerRes.headers.get('cache-control'), 'no-store');
        assert.equal(ownerRes.body.view.source.applicableBudgets, 1);
        assert.equal(ownerRes.body.view.forecasts.length, 1);
        assert.equal(ownerRes.body.view.forecasts[0].budgetId, limit.id);
        assert.equal(ownerRes.body.view.forecasts[0].forecast.totalSpent, 40);
        assert.equal(ownerRes.text.includes('54321'), false, 'foreign spend must not leak into owner view');
        assert.equal(ownerRes.text.includes('W842 foreign secret cap'), false);

        // Adjacent-analytics cost predicate keeps other-org data out even for the instance owner.
        const foreign = await request(runtime, `${BUDGET_FORECAST_ROUTE_PATH}?projectId=${second.projectId}`, { cookie: owner.cookie });
        assert.ok([403, 404].includes(foreign.status), `foreign project must stay denied: ${foreign.status} ${foreign.text}`);
        assert.match(String(foreign.body.code ?? ''), /^authz\//);
        assert.equal(typeof foreign.body.view, 'undefined', 'foreign forecast must not leak');
        assert.equal(foreign.text.includes('totalSpent') || foreign.text.includes('monthlyMinor'), false);
        assert.equal(foreign.text.includes('54321'), false);
        assert.equal(foreign.text.includes('W842 foreign secret cap'), false);

        // Owner + unknown project id is the fixed forecast 404, not an authz oracle.
        const unknown = await request(runtime, `${BUDGET_FORECAST_ROUTE_PATH}?projectId=p_w842_does_not_exist`, { cookie: owner.cookie });
        assert.equal(unknown.status, 404);
        assert.equal(unknown.body.code, BUDGET_FORECAST_ERROR_CODES.projectNotFound);
        assert.equal(unknown.text.includes('p_w842_does_not_exist'), false);

        // Owner still gets strict query 400s and GET-only 404s through the gate.
        const badQuery = await request(runtime, `${BUDGET_FORECAST_ROUTE_PATH}?projectId=${projectId}&foo=bar`, { cookie: owner.cookie });
        assert.equal(badQuery.status, 400);
        assert.equal(badQuery.body.code, BUDGET_FORECAST_ERROR_CODES.invalidQuery);
        const post = await request(runtime, path, { method: 'POST', cookie: owner.cookie, body: {} });
        assert.equal(post.status, 404, 'GET-only even for the instance owner');
      } finally {
        try { runtime.db.close(); } catch { /* already closed */ }
      }
    });
  } finally { await provider.close(); }
});
