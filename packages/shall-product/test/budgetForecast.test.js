// DEVICE-B-BUDGET-FORECAST — deterministic tests for the pure advisory
// budget forecast module. No network, no clock, no randomness, no database.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  forecastBudget,
  BudgetForecastError,
  BUDGET_FORECAST_SCHEMA,
  BUDGET_FORECAST_UNITS,
  BUDGET_FORECAST_METHODS,
  BUDGET_FORECAST_STATUSES,
  BUDGET_FORECAST_LIMITATIONS,
  BUDGET_FORECAST_DEFAULT_POLICY,
  BUDGET_FORECAST_DEFAULT_HORIZON_BPS,
} from '../src/budgetForecast.js';

const START = '2026-01-01T00:00:00Z';
const END = '2026-01-11T00:00:00Z';
const NOW = '2026-01-06T00:00:00Z';
const DAY_MS = 86400000;

function makeBudget(overrides = {}) {
  return {
    id: 'b1',
    scope: 'workspace',
    workspaceId: 'ws-1',
    limit: 1000,
    unit: 'tokens',
    periodStart: START,
    periodEnd: END,
    ...overrides,
  };
}

function daily(amount, extra = {}) {
  return [1, 2, 3, 4, 5].map((day) => ({
    id: `r${day}`,
    timestamp: `2026-01-0${day}T12:00:00Z`,
    provenance: 'measured',
    tokens: amount,
    ...extra,
  }));
}

function forecast(overrides = {}) {
  return forecastBudget({ now: NOW, budget: makeBudget(), records: daily(80), ...overrides });
}

function expectCode(code) {
  return (error) => error instanceof BudgetForecastError && error.code === code;
}

// ---------------------------------------------------------------------------
// Constants and default policy
// ---------------------------------------------------------------------------

test('schema and enum constants are frozen and stable', () => {
  assert.equal(BUDGET_FORECAST_SCHEMA, 'shall.budgetForecast.v1');
  assert.deepEqual([...BUDGET_FORECAST_UNITS], ['tokens', 'costMicros', 'costCents']);
  assert.deepEqual([...BUDGET_FORECAST_METHODS], ['elapsed_average', 'recent_window']);
  assert.deepEqual([...BUDGET_FORECAST_STATUSES], ['ok', 'insufficient_data', 'period_ended', 'empty_period']);
  assert.deepEqual([...BUDGET_FORECAST_DEFAULT_HORIZON_BPS], [2500, 5000, 7500, 10000]);
  for (const value of [BUDGET_FORECAST_UNITS, BUDGET_FORECAST_METHODS, BUDGET_FORECAST_STATUSES,
    BUDGET_FORECAST_LIMITATIONS, BUDGET_FORECAST_DEFAULT_POLICY, BUDGET_FORECAST_DEFAULT_HORIZON_BPS]) {
    assert.ok(Object.isFrozen(value));
  }
  assert.equal(BUDGET_FORECAST_DEFAULT_POLICY.method, 'elapsed_average');
  assert.ok(BUDGET_FORECAST_LIMITATIONS.length >= 5);
});

// ---------------------------------------------------------------------------
// Core elapsed-average forecasting
// ---------------------------------------------------------------------------

test('elapsed-average forecast under budget is exact', () => {
  const result = forecast();
  assert.equal(result.status, 'ok');
  assert.deepEqual(result.reasons, []);
  assert.equal(result.totalSpent, 400);
  assert.equal(result.remainingBudget, 600);
  assert.equal(result.usedRatioBps, 4000);
  assert.equal(result.projectedPeriodEndSpend, 800);
  assert.equal(result.projectedRemainingBudget, 200);
  assert.equal(result.projectedRatioBps, 8000);
  assert.equal(result.projectedOverBudget, false);
  assert.equal(result.projectedOverBudgetAmount, 0);
  assert.equal(result.projectedUnderBudgetAmount, 200);
  assert.equal(result.projectedOverUnder, -200);
  assert.equal(result.budgetExhausted, false);
  assert.equal(result.method, 'elapsed_average');
  assert.equal(result.rounding, 'half_up');
  assert.equal(result.period.elapsedMs, 5 * DAY_MS);
  assert.equal(result.period.remainingMs, 5 * DAY_MS);
  assert.equal(result.period.elapsedRatioBps, 5000);
  assert.equal(result.now, '2026-01-06T00:00:00.000Z');
});

test('burn rate exposes method, window, per-hour/per-day and sample count', () => {
  const result = forecast();
  assert.equal(result.burnRate.method, 'elapsed_average');
  assert.equal(result.burnRate.windowStart, '2026-01-01T00:00:00.000Z');
  assert.equal(result.burnRate.windowEnd, '2026-01-06T00:00:00.000Z');
  assert.equal(result.burnRate.windowMs, 5 * DAY_MS);
  assert.equal(result.burnRate.spend, 400);
  assert.equal(result.burnRate.sampleCount, 5);
  assert.equal(result.burnRate.amountPerDay, 80);
  assert.equal(result.burnRate.amountPerHour, 3);
  assert.equal(result.methodology.burnRateMethod, 'elapsed_average');
  assert.equal(result.methodology.projection, 'linear_to_period_end');
  assert.equal(result.methodology.rateWindowMs, 5 * DAY_MS);
  assert.equal(result.methodology.currencyConversion, 'none');
  assert.equal(result.methodology.priceLookup, 'none');
});

test('projected over budget reports overrun amounts', () => {
  const result = forecast({ records: daily(180) });
  assert.equal(result.status, 'ok');
  assert.equal(result.totalSpent, 900);
  assert.equal(result.remainingBudget, 100);
  assert.equal(result.projectedPeriodEndSpend, 1800);
  assert.equal(result.projectedRemainingBudget, -800);
  assert.equal(result.projectedOverBudget, true);
  assert.equal(result.projectedOverBudgetAmount, 800);
  assert.equal(result.projectedUnderBudgetAmount, 0);
  assert.equal(result.projectedOverUnder, 800);
  assert.equal(result.usedRatioBps, 9000);
  assert.equal(result.projectedRatioBps, 18000);
  assert.equal(result.timeToExhaustionMs, 48000000);
  assert.equal(result.timeToExhaustionAt, '2026-01-06T13:20:00.000Z');
  assert.equal(result.timeToExhaustionReason, null);
  assert.equal(result.exhaustsBeforePeriodEnd, true);
});

test('projected exactly at the limit is not over budget', () => {
  const result = forecast({ records: daily(100) });
  assert.equal(result.status, 'ok');
  assert.equal(result.totalSpent, 500);
  assert.equal(result.projectedPeriodEndSpend, 1000);
  assert.equal(result.projectedOverBudget, false);
  assert.equal(result.projectedOverBudgetAmount, 0);
  assert.equal(result.projectedUnderBudgetAmount, 0);
  assert.equal(result.projectedOverUnder, 0);
  assert.equal(result.projectedRemainingBudget, 0);
  assert.equal(result.timeToExhaustionMs, 5 * DAY_MS);
  assert.equal(result.timeToExhaustionAt, '2026-01-11T00:00:00.000Z');
  assert.equal(result.exhaustsBeforePeriodEnd, true);
  assert.equal(result.budgetExhausted, false);
});

test('a budget already reached reports zero time-to-exhaustion at now', () => {
  const result = forecast({ records: daily(200) });
  assert.equal(result.totalSpent, 1000);
  assert.equal(result.budgetExhausted, true);
  assert.equal(result.projectedPeriodEndSpend, 2000);
  assert.equal(result.projectedOverBudget, true);
  assert.equal(result.projectedOverBudgetAmount, 1000);
  assert.equal(result.timeToExhaustionMs, 0);
  assert.equal(result.timeToExhaustionAt, '2026-01-06T00:00:00.000Z');
  assert.equal(result.timeToExhaustionReason, null);
  assert.equal(result.exhaustsBeforePeriodEnd, true);
});

test('zero budget with positive measured spend stays over budget without a percentage', () => {
  const result = forecast({ budget: makeBudget({ limit: 0 }), records: daily(10) });
  assert.equal(result.status, 'ok');
  assert.equal(result.totalSpent, 50);
  assert.equal(result.projectedPeriodEndSpend, 100);
  assert.equal(result.remainingBudget, -50);
  assert.equal(result.projectedRemainingBudget, -100);
  assert.equal(result.projectedOverBudget, true);
  assert.equal(result.projectedOverBudgetAmount, 100);
  assert.equal(result.projectedUnderBudgetAmount, 0);
  assert.equal(result.usedRatioBps, null);
  assert.equal(result.projectedRatioBps, null);
  assert.equal(result.timeToExhaustionMs, 0);
  assert.equal(result.budgetExhausted, true);
});

test('zero budget with zero measured spend stays non-over and null ratios', () => {
  const result = forecast({ budget: makeBudget({ limit: 0 }), records: daily(0) });
  assert.equal(result.status, 'ok');
  assert.equal(result.totalSpent, 0);
  assert.equal(result.projectedPeriodEndSpend, 0);
  assert.equal(result.projectedOverBudget, false);
  assert.equal(result.projectedOverBudgetAmount, 0);
  assert.equal(result.projectedUnderBudgetAmount, 0);
  assert.equal(result.remainingBudget, 0);
  assert.equal(result.usedRatioBps, null);
  assert.equal(result.projectedRatioBps, null);
  assert.equal(result.burnRate.spend, 0);
  assert.equal(result.timeToExhaustionMs, 0);
});

test('zero spend measured records produce zero burn and no exhaustion date', () => {
  const result = forecast({ records: daily(0) });
  assert.equal(result.status, 'ok');
  assert.equal(result.totalSpent, 0);
  assert.equal(result.projectedPeriodEndSpend, 0);
  assert.equal(result.projectedRemainingBudget, 1000);
  assert.equal(result.projectedOverBudget, false);
  assert.equal(result.burnRate.spend, 0);
  assert.equal(result.burnRate.amountPerDay, 0);
  assert.equal(result.timeToExhaustionMs, null);
  assert.equal(result.timeToExhaustionAt, null);
  assert.equal(result.timeToExhaustionReason, 'zero_burn_rate');
  assert.equal(result.exhaustsBeforePeriodEnd, null);
});

// ---------------------------------------------------------------------------
// Method selection: recent windows
// ---------------------------------------------------------------------------

test('recent_window ignores older spend for the rate but still adds all spend', () => {
  const records = [
    { id: 'a', timestamp: '2026-01-01T00:00:00Z', provenance: 'measured', tokens: 100 },
    { id: 'b', timestamp: '2026-01-02T00:00:00Z', provenance: 'measured', tokens: 100 },
    { id: 'c', timestamp: '2026-01-03T00:00:00Z', provenance: 'measured', tokens: 100 },
    { id: 'd', timestamp: '2026-01-04T00:00:00Z', provenance: 'measured', tokens: 100 },
    { id: 'e', timestamp: '2026-01-05T00:00:00Z', provenance: 'measured', tokens: 200 },
  ];
  const elapsed = forecastBudget({
    now: NOW,
    budget: makeBudget({ limit: 2000 }),
    records,
  });
  assert.equal(elapsed.projectedPeriodEndSpend, 1200);
  const recent = forecastBudget({
    now: NOW,
    budget: makeBudget({ limit: 2000 }),
    records,
    policy: { method: 'recent_window', rateWindowMs: 2 * DAY_MS },
  });
  assert.equal(recent.status, 'ok');
  assert.equal(recent.method, 'recent_window');
  assert.equal(recent.totalSpent, 600);
  assert.equal(recent.burnRate.method, 'recent_window');
  assert.equal(recent.burnRate.windowStart, '2026-01-04T00:00:00.000Z');
  assert.equal(recent.burnRate.windowEnd, '2026-01-06T00:00:00.000Z');
  assert.equal(recent.burnRate.windowMs, 2 * DAY_MS);
  assert.equal(recent.burnRate.spend, 300);
  assert.equal(recent.burnRate.sampleCount, 2);
  assert.equal(recent.burnRate.amountPerDay, 150);
  assert.equal(recent.projectedPeriodEndSpend, 1350);
});

test('recent_window wider than elapsed time clamps to the period start', () => {
  const result = forecast({
    records: daily(100),
    policy: { method: 'recent_window', rateWindowMs: 90 * DAY_MS },
  });
  assert.equal(result.status, 'ok');
  assert.equal(result.burnRate.windowStart, '2026-01-01T00:00:00.000Z');
  assert.equal(result.burnRate.windowMs, 5 * DAY_MS);
  assert.equal(result.burnRate.spend, 500);
  assert.equal(result.projectedPeriodEndSpend, 1000);
});

test('recent_window with no records in the window is insufficient, not zero burn', () => {
  const result = forecast({
    records: [{ id: 'old', timestamp: '2026-01-01T00:00:00Z', provenance: 'measured', tokens: 100 }],
    policy: { method: 'recent_window', rateWindowMs: 2 * DAY_MS },
  });
  assert.equal(result.status, 'insufficient_data');
  assert.deepEqual(result.reasons, ['no_records_in_rate_window']);
  assert.equal(result.projectedPeriodEndSpend, null);
  assert.equal(result.projectedRemainingBudget, null);
  assert.equal(result.confidence, null);
  assert.deepEqual(result.horizons, []);
  assert.equal(result.burnRate, null);
  assert.equal(result.timeToExhaustionReason, 'no_forecast');
  assert.equal(result.totalSpent, 100);
});

test('recent_window requires a positive rateWindowMs', () => {
  for (const rateWindowMs of [undefined, 0, -1, 1.5, '86400000']) {
    const policy = rateWindowMs === undefined
      ? { method: 'recent_window' }
      : { method: 'recent_window', rateWindowMs };
    assert.throws(() => forecast({ policy }), expectCode('invalid_rate_window'));
  }
  assert.throws(() => forecast({ policy: { rateWindowMs: 0 } }), expectCode('invalid_rate_window'));
});

// ---------------------------------------------------------------------------
// Insufficient data, period boundaries and statuses
// ---------------------------------------------------------------------------

test('missing measured records are insufficient with null projections', () => {
  const result = forecast({ records: [] });
  assert.equal(result.status, 'insufficient_data');
  assert.deepEqual(result.reasons, ['no_measured_records']);
  assert.equal(result.totalSpent, 0);
  assert.equal(result.projectedPeriodEndSpend, null);
  assert.equal(result.projectedRemainingBudget, null);
  assert.equal(result.projectedOverBudget, null);
  assert.equal(result.projectedOverBudgetAmount, null);
  assert.equal(result.timeToExhaustionMs, null);
  assert.equal(result.timeToExhaustionAt, null);
  assert.equal(result.timeToExhaustionReason, 'no_forecast');
  assert.equal(result.confidence, null);
  assert.deepEqual(result.horizons, []);
  assert.equal(result.burnRate, null);
  assert.equal(result.period.elapsedMs, 5 * DAY_MS);
});

test('before period start is insufficient with period_not_started', () => {
  const result = forecast({ now: '2025-12-31T23:59:59Z', records: daily(80) });
  assert.equal(result.status, 'insufficient_data');
  assert.deepEqual(result.reasons, ['period_not_started']);
  assert.equal(result.period.elapsedMs, 0);
  assert.equal(result.period.remainingMs, 10 * DAY_MS);
  assert.equal(result.period.started, false);
  assert.equal(result.projectedPeriodEndSpend, null);
  assert.equal(result.totalSpent, 0);
  assert.equal(result.excluded.afterNow, 5);
});

test('now at period start with records at start is zero_elapsed_time insufficient', () => {
  const result = forecast({
    now: START,
    records: [{ id: 'r1', timestamp: START, provenance: 'measured', tokens: 5 }],
  });
  assert.equal(result.status, 'insufficient_data');
  assert.deepEqual(result.reasons, ['zero_elapsed_time']);
  assert.equal(result.totalSpent, 5);
  assert.equal(result.projectedPeriodEndSpend, null);
  assert.equal(result.burnRate, null);
  assert.equal(result.counts.includedMeasuredRecords, 1);
});

test('now exactly at period end is period_ended with final actual totals', () => {
  const result = forecast({ now: END });
  assert.equal(result.status, 'period_ended');
  assert.deepEqual(result.reasons, []);
  assert.equal(result.totalSpent, 400);
  assert.equal(result.projectedPeriodEndSpend, 400);
  assert.equal(result.projectedRemainingBudget, 600);
  assert.equal(result.projectedOverUnder, -600);
  assert.equal(result.projectedRatioBps, 4000);
  assert.equal(result.timeToExhaustionMs, null);
  assert.equal(result.timeToExhaustionReason, 'period_ended');
  assert.equal(result.exhaustsBeforePeriodEnd, null);
  assert.equal(result.confidence, null);
  assert.deepEqual(result.horizons, []);
  assert.equal(result.period.elapsedMs, 10 * DAY_MS);
  assert.equal(result.period.remainingMs, 0);
  assert.equal(result.period.expired, true);
  assert.equal(result.burnRate.windowEnd, '2026-01-11T00:00:00.000Z');
});

test('now after period end excludes post-period records and uses final actuals', () => {
  const records = [
    ...daily(80),
    { id: 'late', timestamp: '2026-01-12T00:00:00Z', provenance: 'measured', tokens: 999 },
  ];
  const result = forecast({ now: '2026-01-20T00:00:00Z', records });
  assert.equal(result.status, 'period_ended');
  assert.equal(result.totalSpent, 400);
  assert.equal(result.projectedPeriodEndSpend, 400);
  assert.equal(result.excluded.atOrAfterPeriodEnd, 1);
  assert.equal(result.period.elapsedMs, 10 * DAY_MS);
  assert.equal(result.period.remainingMs, 0);
});

test('a zero-length period yields empty_period without projections', () => {
  const result = forecast({
    budget: makeBudget({ periodStart: START, periodEnd: START }),
    records: [],
  });
  assert.equal(result.status, 'empty_period');
  assert.deepEqual(result.reasons, ['empty_period']);
  assert.equal(result.period.periodMs, 0);
  assert.equal(result.period.elapsedMs, 0);
  assert.equal(result.period.remainingMs, 0);
  assert.equal(result.projectedPeriodEndSpend, null);
  assert.equal(result.confidence, null);
  assert.deepEqual(result.horizons, []);
});

test('periodEnd before periodStart is rejected', () => {
  assert.throws(
    () => forecast({ budget: makeBudget({ periodEnd: '2025-12-31T00:00:00Z' }) }),
    expectCode('invalid_period'),
  );
});

test('half-open boundaries include start and exclude end', () => {
  const records = [
    { id: 'start', timestamp: START, provenance: 'measured', tokens: 10 },
    { id: 'end', timestamp: END, provenance: 'measured', tokens: 999 },
  ];
  const result = forecast({ records });
  assert.equal(result.totalSpent, 10);
  assert.equal(result.counts.includedMeasuredRecords, 1);
  assert.equal(result.excluded.atOrAfterPeriodEnd, 1);
  assert.equal(result.excluded.beforePeriod, 0);
});

test('records after now are excluded and counted', () => {
  const records = [
    { id: 'now', timestamp: NOW, provenance: 'measured', tokens: 10 },
    { id: 'future', timestamp: '2026-01-06T00:00:00.001Z', provenance: 'measured', tokens: 999 },
  ];
  const result = forecast({ records });
  assert.equal(result.totalSpent, 10);
  assert.equal(result.counts.includedMeasuredRecords, 1);
  assert.equal(result.excluded.afterNow, 1);
});

test('out-of-window and undated records are excluded with exact counts', () => {
  const records = [
    { id: 'before', timestamp: '2025-12-31T23:59:59.999Z', provenance: 'measured', tokens: 1 },
    { id: 'atEnd', timestamp: END, provenance: 'measured', tokens: 2 },
    { id: 'after', timestamp: '2026-01-07T00:00:00Z', provenance: 'measured', tokens: 3 },
    { id: 'undated', provenance: 'measured', tokens: 4 },
    { id: 'inside', timestamp: '2026-01-02T00:00:00Z', provenance: 'measured', tokens: 5 },
  ];
  const result = forecast({ records });
  assert.equal(result.totalSpent, 5);
  assert.equal(result.excluded.beforePeriod, 1);
  assert.equal(result.excluded.atOrAfterPeriodEnd, 1);
  assert.equal(result.excluded.afterNow, 1);
  assert.equal(result.excluded.undated, 1);
  assert.equal(result.counts.includedMeasuredRecords, 1);
  assert.equal(result.projectedPeriodEndSpend, 10);
  assert.ok(result.warnings.includes('out_of_window_records_excluded'));
  assert.ok(result.warnings.includes('undated_records_excluded'));
});

// ---------------------------------------------------------------------------
// Dedupe
// ---------------------------------------------------------------------------

test('duplicate ids with identical payloads are collapsed', () => {
  const records = [...daily(80), { ...daily(80)[0] }];
  const result = forecast({ records });
  assert.equal(result.counts.inputRecords, 6);
  assert.equal(result.counts.uniqueRecords, 5);
  assert.equal(result.excluded.duplicatesRemoved, 1);
  assert.equal(result.excluded.conflictingDuplicateIds, 0);
  assert.equal(result.totalSpent, 400);
  assert.equal(result.projectedPeriodEndSpend, 800);
});

test('conflicting duplicate ids pick the same record regardless of input order', () => {
  const records = [
    { id: 'x', timestamp: '2026-01-02T00:00:00Z', provenance: 'measured', tokens: 999 },
    { id: 'x', timestamp: '2026-01-02T00:00:00Z', provenance: 'measured', tokens: 10 },
    { id: 'r3', timestamp: '2026-01-03T00:00:00Z', provenance: 'measured', tokens: 0 },
    { id: 'r4', timestamp: '2026-01-04T00:00:00Z', provenance: 'measured', tokens: 0 },
    { id: 'r5', timestamp: '2026-01-05T00:00:00Z', provenance: 'measured', tokens: 0 },
  ];
  const forward = forecast({ records });
  const reverse = forecast({ records: [...records].reverse() });
  assert.deepEqual(forward, reverse);
  assert.equal(forward.excluded.conflictingDuplicateIds, 1);
  assert.equal(forward.excluded.duplicatesRemoved, 1);
  assert.equal(forward.totalSpent, 10);
  assert.ok(forward.warnings.includes('duplicate_id_conflict'));
});

test('records without an id are never deduplicated', () => {
  const records = [
    { timestamp: '2026-01-02T00:00:00Z', provenance: 'measured', tokens: 10 },
    { timestamp: '2026-01-02T00:00:00Z', provenance: 'measured', tokens: 10 },
  ];
  const result = forecast({ records });
  assert.equal(result.counts.inputRecords, 2);
  assert.equal(result.counts.uniqueRecords, 2);
  assert.equal(result.excluded.duplicatesRemoved, 0);
  assert.equal(result.totalSpent, 20);
});

// ---------------------------------------------------------------------------
// Measurement provenance
// ---------------------------------------------------------------------------

test('only explicitly measured records count towards spend', () => {
  const records = [
    { id: 'm', timestamp: '2026-01-02T00:00:00Z', provenance: 'measured', tokens: 100 },
    { id: 'e', timestamp: '2026-01-02T00:00:00Z', provenance: 'estimated', tokens: 1000 },
    { id: 'u', timestamp: '2026-01-02T00:00:00Z', provenance: 'unavailable', tokens: 1000 },
    { id: 's', timestamp: '2026-01-02T00:00:00Z', tokens: 1000 },
  ];
  const result = forecast({ records });
  assert.equal(result.status, 'ok');
  assert.equal(result.totalSpent, 100);
  assert.equal(result.projectedPeriodEndSpend, 200);
  assert.equal(result.counts.includedRecords, 4);
  assert.equal(result.counts.includedMeasuredRecords, 1);
  assert.deepEqual(result.counts.byProvenanceInWindow, { measured: 1, estimated: 1, unavailable: 1, unspecified: 1 });
  assert.equal(result.excluded.estimated, 1);
  assert.equal(result.excluded.unavailable, 1);
  assert.equal(result.excluded.unspecified, 1);
  assert.ok(result.warnings.includes('non_measured_records_excluded'));
});

test('measured:true and providerReported:true act as explicit measured flags', () => {
  const records = [
    { id: 'a', timestamp: '2026-01-02T00:00:00Z', measured: true, tokens: 10 },
    { id: 'b', timestamp: '2026-01-03T00:00:00Z', providerReported: true, tokens: 20 },
  ];
  const result = forecast({ records });
  assert.equal(result.totalSpent, 30);
  assert.equal(result.counts.includedMeasuredRecords, 2);
});

test('estimated-only records are insufficient rather than a zero forecast', () => {
  const result = forecast({
    records: [{ id: 'e', timestamp: '2026-01-02T00:00:00Z', provenance: 'estimated', tokens: 100 }],
  });
  assert.equal(result.status, 'insufficient_data');
  assert.deepEqual(result.reasons, ['no_measured_records']);
  assert.equal(result.projectedPeriodEndSpend, null);
  assert.equal(result.excluded.estimated, 1);
});

test('unknown provenance values are rejected', () => {
  const bad = { id: 'x', timestamp: '2026-01-02T00:00:00Z', provenance: 'guessed', tokens: 10 };
  assert.throws(() => forecast({ records: [bad] }), expectCode('invalid_provenance'));
});

test('contradictory measured flags are rejected', () => {
  const bad = { id: 'x', timestamp: '2026-01-02T00:00:00Z', provenance: 'estimated', measured: true, tokens: 10 };
  assert.throws(() => forecast({ records: [bad] }), expectCode('invalid_provenance'));
  const bad2 = { id: 'y', timestamp: '2026-01-02T00:00:00Z', provenance: 'measured', measured: false, tokens: 10 };
  assert.throws(() => forecast({ records: [bad2] }), expectCode('invalid_provenance'));
});

test('measured records must carry a valid amount', () => {
  const base = { id: 'x', timestamp: '2026-01-02T00:00:00Z', provenance: 'measured' };
  for (const tokens of [undefined, null, -1, 1.5, '10', Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => forecast({ records: [{ ...base, tokens }] }), expectCode('invalid_amount'));
  }
});

// ---------------------------------------------------------------------------
// Units, currencies and cost dimensions
// ---------------------------------------------------------------------------

test('unknown budget units are rejected', () => {
  assert.throws(() => forecast({ budget: makeBudget({ unit: 'usd' }) }), expectCode('invalid_unit'));
  assert.throws(() => forecast({ budget: makeBudget({ unit: undefined }) }), expectCode('invalid_unit'));
});

test('records carrying a different unit are rejected', () => {
  const other = { id: 'x', timestamp: '2026-01-02T00:00:00Z', provenance: 'measured', costMicros: 100, currency: 'USD' };
  assert.throws(() => forecast({ records: [other] }), expectCode('unit_mismatch'));
  const both = { ...other, tokens: 5 };
  assert.throws(() => forecast({ records: [both] }), expectCode('unit_mismatch'));
});

test('costMicros budgets require currency and matching record currency', () => {
  const records = [1, 2, 3, 4, 5].map((day) => ({
    id: `c${day}`,
    timestamp: `2026-01-0${day}T12:00:00Z`,
    provenance: 'measured',
    costMicros: 100000,
    currency: 'usd',
  }));
  const result = forecast({
    budget: makeBudget({ unit: 'costMicros', limit: 2000000, currency: 'USD' }),
    records,
  });
  assert.equal(result.status, 'ok');
  assert.equal(result.unit, 'costMicros');
  assert.equal(result.currency, 'USD');
  assert.equal(result.totalSpent, 500000);
  assert.equal(result.projectedPeriodEndSpend, 1000000);
  assert.equal(result.burnRate.amountPerDay, 100000);
  assert.equal(result.remainingBudget, 1500000);
});

test('currency mismatch and missing record currency fail closed', () => {
  const records = [{
    id: 'c1', timestamp: '2026-01-02T00:00:00Z', provenance: 'measured', costCents: 100, currency: 'EUR',
  }];
  const budget = makeBudget({ unit: 'costCents', limit: 1000, currency: 'USD' });
  assert.throws(() => forecast({ budget, records }), expectCode('currency_mismatch'));
  const missing = [{ id: 'c2', timestamp: '2026-01-02T00:00:00Z', provenance: 'measured', costCents: 100 }];
  assert.throws(() => forecast({ budget, records: missing }), expectCode('currency_mismatch'));
  assert.throws(
    () => forecast({ budget: makeBudget({ unit: 'costCents', limit: 1000 }), records: [] }),
    expectCode('invalid_currency'),
  );
});

test('costCents budgets forecast independently without currency conversion', () => {
  const records = [1, 2, 3, 4, 5].map((day) => ({
    id: `c${day}`,
    timestamp: `2026-01-0${day}T12:00:00Z`,
    provenance: 'measured',
    costCents: 200,
    currency: 'EUR',
  }));
  const result = forecast({
    budget: makeBudget({ unit: 'costCents', limit: 1000, currency: 'EUR' }),
    records,
  });
  assert.equal(result.status, 'ok');
  assert.equal(result.unit, 'costCents');
  assert.equal(result.currency, 'EUR');
  assert.equal(result.totalSpent, 1000);
  assert.equal(result.projectedPeriodEndSpend, 2000);
  assert.equal(result.projectedOverBudget, true);
  assert.equal(result.projectedOverBudgetAmount, 1000);
});

// ---------------------------------------------------------------------------
// Breakdowns and explicit cost behavior
// ---------------------------------------------------------------------------

test('category breakdown sums to the measured total and is sorted deterministically', () => {
  const records = [
    { id: 'a', timestamp: '2026-01-02T00:00:00Z', provenance: 'measured', tokens: 100, category: 'inference' },
    { id: 'b', timestamp: '2026-01-03T00:00:00Z', provenance: 'measured', tokens: 100, category: 'inference' },
    { id: 'c', timestamp: '2026-01-04T00:00:00Z', provenance: 'measured', tokens: 100, category: 'inference' },
    { id: 'd', timestamp: '2026-01-05T00:00:00Z', provenance: 'measured', tokens: 50, category: 'storage' },
    { id: 'e', timestamp: '2026-01-05T00:00:00Z', provenance: 'measured', tokens: 50 },
  ];
  const result = forecast({ records });
  assert.equal(result.totalSpent, 400);
  assert.deepEqual(result.categories.map((entry) => entry.key), ['inference', 'storage', 'uncategorized']);
  assert.deepEqual(result.categories.map((entry) => entry.amount), [300, 50, 50]);
  assert.deepEqual(result.categories.map((entry) => entry.records), [3, 1, 1]);
  assert.deepEqual(result.categories.map((entry) => entry.shareBps), [7500, 1250, 1250]);
  assert.equal(result.categories.reduce((sum, entry) => sum + entry.amount, 0), result.totalSpent);
});

test('model, provider and task breakdowns include unattributed buckets', () => {
  const records = [
    { id: 'a', timestamp: '2026-01-02T00:00:00Z', provenance: 'measured', tokens: 100, model: 'm1', provider: 'openai', taskId: 't1' },
    { id: 'b', timestamp: '2026-01-03T00:00:00Z', provenance: 'measured', tokens: 100, model: 'm1', provider: 'openai', taskId: 't2' },
    { id: 'c', timestamp: '2026-01-04T00:00:00Z', provenance: 'measured', tokens: 100, model: 'm2', provider: 'anthropic' },
    { id: 'd', timestamp: '2026-01-05T00:00:00Z', provenance: 'measured', tokens: 100 },
  ];
  const result = forecast({ records });
  assert.equal(result.breakdowns.model.reduce((sum, entry) => sum + entry.amount, 0), 400);
  assert.deepEqual(result.breakdowns.model.map((entry) => entry.key), ['m1', 'm2', 'unattributed']);
  assert.deepEqual(result.breakdowns.model.map((entry) => entry.amount), [200, 100, 100]);
  assert.deepEqual(result.breakdowns.provider.map((entry) => entry.key), ['openai', 'anthropic', 'unattributed']);
  assert.deepEqual(result.breakdowns.taskId.map((entry) => entry.key), ['unattributed', 't1', 't2']);
  assert.deepEqual(result.breakdowns.taskId.map((entry) => entry.amount), [200, 100, 100]);
  assert.equal(result.breakdowns.category[0].key, 'uncategorized');
});

test('cost behavior is never inferred when records omit it', () => {
  const result = forecast();
  assert.equal(result.costBehavior.explicit, false);
  assert.equal(result.costBehavior.inferred, false);
  assert.equal(result.costBehavior.complete, false);
  assert.equal(result.costBehavior.breakdown, null);
  assert.equal(result.costBehavior.explicitRecords, 0);
  assert.equal(result.costBehavior.unspecifiedRecords, 5);
});

test('explicit cost behavior values are grouped without creating inference', () => {
  const records = [
    { id: 'a', timestamp: '2026-01-02T00:00:00Z', provenance: 'measured', tokens: 100, costBehavior: 'fixed' },
    { id: 'b', timestamp: '2026-01-03T00:00:00Z', provenance: 'measured', tokens: 100, costBehavior: 'fixed' },
    { id: 'c', timestamp: '2026-01-04T00:00:00Z', provenance: 'measured', tokens: 50, costBehavior: 'recurring' },
    { id: 'd', timestamp: '2026-01-05T00:00:00Z', provenance: 'measured', tokens: 50, costBehavior: 'recurring' },
    { id: 'e', timestamp: '2026-01-05T00:00:00Z', provenance: 'measured', tokens: 100, costBehavior: 'variable' },
  ];
  const result = forecast({ records });
  assert.equal(result.costBehavior.explicit, true);
  assert.equal(result.costBehavior.inferred, false);
  assert.equal(result.costBehavior.complete, true);
  assert.equal(result.costBehavior.explicitRecords, 5);
  assert.equal(result.costBehavior.unspecifiedRecords, 0);
  assert.deepEqual(result.costBehavior.breakdown.map((entry) => entry.key), ['fixed', 'recurring', 'variable']);
  assert.deepEqual(result.costBehavior.breakdown.map((entry) => entry.amount), [200, 100, 100]);
});

test('partially labeled cost behavior marks unlabeled spend as unspecified and incomplete', () => {
  const records = [
    { id: 'a', timestamp: '2026-01-02T00:00:00Z', provenance: 'measured', tokens: 100, costBehavior: 'fixed' },
    { id: 'b', timestamp: '2026-01-03T00:00:00Z', provenance: 'measured', tokens: 100 },
  ];
  const result = forecast({ records });
  assert.equal(result.costBehavior.explicit, true);
  assert.equal(result.costBehavior.complete, false);
  assert.equal(result.costBehavior.unspecifiedRecords, 1);
  assert.deepEqual(result.costBehavior.breakdown.map((entry) => entry.key), ['fixed', 'unspecified']);
  assert.ok(result.costBehavior.breakdown.every((entry) => entry.key !== 'variable'));
});

test('invalid costBehavior is rejected', () => {
  const bad = [{
    id: 'a', timestamp: '2026-01-02T00:00:00Z', provenance: 'measured', tokens: 100, costBehavior: 'subscription',
  }];
  assert.throws(() => forecast({ records: bad }), expectCode('invalid_cost_behavior'));
});

// ---------------------------------------------------------------------------
// Confidence heuristic
// ---------------------------------------------------------------------------

test('confidence is high for a dense daily series', () => {
  const result = forecast();
  assert.equal(result.confidence.level, 'high');
  assert.equal(result.confidence.score, 92);
  assert.equal(result.confidence.sampleCount, 5);
  assert.equal(result.confidence.sampleTarget, 5);
  assert.equal(result.confidence.sampleScoreBps, 10000);
  assert.equal(result.confidence.coverageScoreBps, 8000);
  assert.equal(result.confidence.recencyScoreBps, 9000);
  assert.equal(result.confidence.observedSpanMs, 4 * DAY_MS);
  assert.equal(result.confidence.lastRecordAgeMs, 12 * 3600000);
  assert.deepEqual(result.confidence.drivers, []);
  assert.equal(result.confidence.heuristic, true);
});

test('confidence drops for a single sparse stale record', () => {
  const result = forecast({
    records: [{ id: 'only', timestamp: '2026-01-05T00:00:00Z', provenance: 'measured', tokens: 500 }],
  });
  assert.equal(result.status, 'ok');
  assert.equal(result.totalSpent, 500);
  assert.equal(result.projectedPeriodEndSpend, 1000);
  assert.equal(result.confidence.score, 26);
  assert.equal(result.confidence.level, 'low');
  assert.equal(result.confidence.sampleScoreBps, 2000);
  assert.equal(result.confidence.coverageScoreBps, 0);
  assert.equal(result.confidence.recencyScoreBps, 8000);
  assert.deepEqual(result.confidence.drivers, ['sample_count_below_target', 'sparse_record_coverage']);
});

test('confidenceSampleTarget changes sample credit but not the burn rate', () => {
  const records = [{ id: 'only', timestamp: '2026-01-05T00:00:00Z', provenance: 'measured', tokens: 500 }];
  const result = forecast({ records, policy: { confidenceSampleTarget: 1 } });
  assert.equal(result.projectedPeriodEndSpend, 1000);
  assert.equal(result.confidence.sampleScoreBps, 10000);
  assert.equal(result.confidence.score, 66);
  assert.equal(result.confidence.level, 'medium');
  assert.equal(result.confidence.sampleTarget, 1);
});

test('minimumSamples below threshold yields insufficient_data with null projections', () => {
  const records = [
    { id: 'a', timestamp: '2026-01-02T00:00:00Z', provenance: 'measured', tokens: 100 },
    { id: 'b', timestamp: '2026-01-03T00:00:00Z', provenance: 'measured', tokens: 100 },
  ];
  const result = forecast({ records, policy: { minimumSamples: 3 } });
  assert.equal(result.status, 'insufficient_data');
  assert.deepEqual(result.reasons, ['insufficient_samples']);
  assert.equal(result.totalSpent, 200);
  assert.equal(result.remainingBudget, 800);
  assert.equal(result.projectedPeriodEndSpend, null);
  assert.equal(result.projectedRemainingBudget, null);
  assert.equal(result.confidence, null);
  assert.deepEqual(result.horizons, []);
  assert.equal(result.burnRate, null);
  assert.equal(result.counts.rateSampleRecords, 2);
});

test('minimumSamples 1 (the default) accepts a single measured record', () => {
  const records = [{ id: 'a', timestamp: '2026-01-02T00:00:00Z', provenance: 'measured', tokens: 5 }];
  const result = forecast({ records });
  assert.equal(result.status, 'ok');
  assert.equal(result.projectedPeriodEndSpend, 10);
  assert.equal(result.confidence.sampleCount, 1);
});

// ---------------------------------------------------------------------------
// Alerts (caller policy, advisory only)
// ---------------------------------------------------------------------------

test('alerts evaluate caller-specified ratio thresholds inclusively', () => {
  const alerts = [
    { id: 'p8000', type: 'ratio', metric: 'projected', thresholdBps: 8000, severity: 'warning' },
    { id: 'p8001', type: 'ratio', metric: 'projected', thresholdBps: 8001 },
    { id: 'alias', type: 'projected_ratio', thresholdBps: 8000 },
    { id: 's4000', type: 'spent_ratio', thresholdBps: 4000 },
    { id: 's4001', type: 'spent_ratio', thresholdBps: 4001 },
  ];
  const result = forecast({ policy: { alerts } });
  assert.equal(result.alerts.count, 5);
  assert.equal(result.alerts.triggeredCount, 3);
  assert.deepEqual([...result.alerts.triggeredIds].sort(), ['alias', 'p8000', 's4000']);
  assert.equal(result.alerts.advisoryOnly, true);
  const byId = Object.fromEntries(result.alerts.evaluated.map((entry) => [entry.id, entry]));
  assert.equal(byId.p8000.triggered, true);
  assert.equal(byId.p8000.ratioBps, 8000);
  assert.equal(byId.p8000.severity, 'warning');
  assert.equal(byId.p8001.triggered, false);
  assert.equal(byId.alias.triggered, true);
  assert.equal(byId.alias.metric, 'projected');
  assert.equal(byId.s4000.triggered, true);
  assert.equal(byId.s4000.ratioBps, 4000);
  assert.equal(byId.s4001.triggered, false);
});

test('over-budget and exhaustion alerts follow strict boundaries', () => {
  const alerts = [
    { id: 'over', type: 'projected_over_budget' },
    { id: 'spent', type: 'spent_over_budget' },
    { id: 'exhaust', type: 'exhaustion_before_period_end' },
  ];
  const atLimit = forecast({ records: daily(100), policy: { alerts } });
  const atLimitById = Object.fromEntries(atLimit.alerts.evaluated.map((entry) => [entry.id, entry]));
  assert.equal(atLimitById.over.triggered, false);
  assert.equal(atLimitById.spent.triggered, false);
  assert.equal(atLimitById.exhaust.triggered, true);
  assert.equal(atLimitById.exhaust.timeToExhaustionMs, 5 * DAY_MS);
  assert.equal(atLimitById.exhaust.remainingMs, 5 * DAY_MS);

  const over = forecast({ records: daily(180), policy: { alerts } });
  const overById = Object.fromEntries(over.alerts.evaluated.map((entry) => [entry.id, entry]));
  assert.equal(overById.over.triggered, true);
  assert.equal(overById.over.value, 1800);
  assert.equal(overById.over.limit, 1000);
  assert.equal(overById.spent.triggered, false);
  assert.equal(overById.exhaust.triggered, true);
});

test('spent_over_budget triggers once actual spend exceeds the limit', () => {
  const alerts = [{ id: 'spent', type: 'spent_over_budget' }];
  const result = forecast({ records: daily(200), policy: { alerts } });
  assert.equal(result.totalSpent, 1000);
  assert.equal(result.alerts.evaluated[0].triggered, false);
  const overRecords = [...daily(200), {
    id: 'extra', timestamp: '2026-01-05T00:00:00Z', provenance: 'measured', tokens: 1,
  }];
  const over = forecast({ records: overRecords, policy: { alerts } });
  assert.equal(over.totalSpent, 1001);
  assert.equal(over.alerts.evaluated[0].triggered, true);
});

test('alerts with zero limit only trigger on a positive amount', () => {
  const alerts = [
    { id: 'ratio', type: 'projected_ratio', thresholdBps: 0 },
    { id: 'spent', type: 'spent_ratio', thresholdBps: 0 },
  ];
  const zero = forecast({ budget: makeBudget({ limit: 0 }), records: daily(0), policy: { alerts } });
  assert.equal(zero.alerts.triggeredCount, 0);
  assert.equal(zero.alerts.evaluated[0].ratioBps, null);
  const positive = forecast({ budget: makeBudget({ limit: 0 }), records: daily(10), policy: { alerts } });
  assert.equal(positive.alerts.triggeredCount, 2);
});

test('alerts are not evaluated when the projection is null', () => {
  const alerts = [
    { id: 'over', type: 'projected_over_budget' },
    { id: 'ratio', type: 'projected_ratio', thresholdBps: 0 },
  ];
  const result = forecast({ records: [], policy: { alerts } });
  assert.equal(result.alerts.evaluated[0].evaluated, false);
  assert.equal(result.alerts.evaluated[0].triggered, false);
  assert.equal(result.alerts.evaluated[1].evaluated, false);
  assert.equal(result.alerts.triggeredCount, 0);
});

test('malformed alert policies fail closed', () => {
  assert.throws(() => forecast({ policy: { alerts: {} } }), expectCode('invalid_alerts'));
  assert.throws(() => forecast({ policy: { alerts: [{ type: 'unknown' }] } }), expectCode('invalid_alert'));
  assert.throws(
    () => forecast({ policy: { alerts: [{ type: 'ratio', thresholdBps: 8000 }] } }),
    expectCode('invalid_alert'),
  );
  assert.throws(
    () => forecast({ policy: { alerts: [{ type: 'ratio', metric: 'spent' }] } }),
    expectCode('invalid_alert'),
  );
  for (const thresholdBps of [-1, 1.5, '8000', 1000001]) {
    assert.throws(
      () => forecast({ policy: { alerts: [{ type: 'ratio', metric: 'spent', thresholdBps }] } }),
      expectCode('invalid_alert'),
    );
  }
  assert.throws(
    () => forecast({ policy: { alerts: [{ id: 'x', type: 'projected_over_budget', thresholdBps: 1 }] } }),
    expectCode('invalid_alert'),
  );
  assert.throws(
    () => forecast({ policy: { alerts: [{ id: 'x', type: 'spent_over_budget', surprise: 1 }] } }),
    expectCode('invalid_alert'),
  );
  assert.throws(
    () => forecast({ policy: { alerts: [
      { id: 'dup', type: 'projected_over_budget' },
      { id: 'dup', type: 'spent_over_budget' },
    ] } }),
    expectCode('invalid_alert'),
  );
  assert.throws(
    () => forecast({ policy: { alerts: [{ type: 'projected_over_budget', severity: 'fatal' }] } }),
    expectCode('invalid_alert'),
  );
});

// ---------------------------------------------------------------------------
// Advisory-only, freezing and determinism
// ---------------------------------------------------------------------------

test('advisory result declares no enforcement and no automatic action', () => {
  const result = forecast({ policy: { alerts: [{ type: 'projected_over_budget' }] } });
  assert.equal(result.advisoryOnly, true);
  assert.equal(result.sideEffects, false);
  assert.equal(result.enforcement, 'none');
  assert.deepEqual(result.automaticActions, []);
  assert.equal(result.alerts.advisoryOnly, true);
  assert.equal(result.methodology.priceLookup, 'none');
  assert.equal(result.methodology.currencyConversion, 'none');
});

test('result and all nested structures are deeply frozen', () => {
  const result = forecast({ policy: { alerts: [{ type: 'projected_over_budget' }] } });
  const paths = [
    result, result.budget, result.budget.scope, result.period, result.burnRate, result.confidence,
    result.horizons, result.horizons[0], result.categories, result.categories[0], result.breakdowns,
    result.breakdowns.model, result.costBehavior, result.alerts, result.alerts.evaluated,
    result.alerts.evaluated[0], result.counts, result.excluded, result.methodology, result.limitations,
  ];
  for (const value of paths) assert.ok(Object.isFrozen(value), 'expected a frozen nested value');
  assert.ok(Object.isFrozen(result.alerts.triggeredIds));
  assert.ok(Object.isFrozen(result.warnings));
  assert.ok(Object.isFrozen(result.reasons));
});

test('inputs are not mutated', () => {
  const input = {
    now: NOW,
    budget: makeBudget(),
    records: daily(80),
    policy: { alerts: [{ id: 'over', type: 'projected_over_budget' }] },
  };
  const before = structuredClone(input);
  forecastBudget(input);
  assert.deepEqual(input, before);
});

test('reordering records produces an identical report', () => {
  const records = daily(80);
  const forward = forecast({ records });
  const reversed = forecast({ records: [...records].reverse() });
  assert.deepEqual(reversed, forward);
  const shuffledRecords = [records[2], records[0], records[4], records[1], records[3]];
  assert.deepEqual(forecast({ records: shuffledRecords }), forward);
});

test('default horizons land on quarter steps and on the projected period end', () => {
  const result = forecast();
  assert.deepEqual(result.horizons.map((entry) => entry.fractionBps), [2500, 5000, 7500, 10000]);
  assert.deepEqual(result.horizons.map((entry) => entry.projectedSpend), [500, 600, 700, 800]);
  assert.deepEqual(result.horizons.map((entry) => entry.at), [
    '2026-01-07T06:00:00.000Z',
    '2026-01-08T12:00:00.000Z',
    '2026-01-09T18:00:00.000Z',
    '2026-01-11T00:00:00.000Z',
  ]);
  assert.equal(result.horizons[3].projectedSpend, result.projectedPeriodEndSpend);
  assert.equal(result.horizons[3].at, result.period.end);
  assert.equal(result.horizons[0].offsetMs, 108000000);
});

test('custom horizons accept zero and endpoints and reject malformed lists', () => {
  const result = forecast({ policy: { horizonBps: [0, 5000, 10000] } });
  assert.deepEqual(result.horizons.map((entry) => entry.fractionBps), [0, 5000, 10000]);
  assert.equal(result.horizons[0].offsetMs, 0);
  assert.equal(result.horizons[0].projectedSpend, 400);
  assert.equal(result.horizons[1].projectedSpend, 600);
  assert.equal(result.horizons[2].projectedSpend, 800);
  const empty = forecast({ policy: { horizonBps: [] } });
  assert.deepEqual(empty.horizons, []);
  for (const horizonBps of [[-1], [10001], [5000, 5000], [5000, 2500], 5, ['5000']]) {
    assert.throws(() => forecast({ policy: { horizonBps } }), expectCode('invalid_horizons'));
  }
});

// ---------------------------------------------------------------------------
// Integer-safe rounding and overflow
// ---------------------------------------------------------------------------

test('half-up rounding is used at exactly .5', () => {
  const result = forecast({
    now: '2026-01-03T00:00:00Z',
    budget: makeBudget({ limit: 2, periodStart: '2026-01-01T00:00:00Z', periodEnd: '2026-01-04T00:00:00Z' }),
    records: [{ id: 'a', timestamp: '2026-01-02T00:00:00Z', provenance: 'measured', tokens: 1 }],
  });
  assert.equal(result.status, 'ok');
  assert.equal(result.period.elapsedMs, 2 * DAY_MS);
  assert.equal(result.period.remainingMs, DAY_MS);
  assert.equal(result.totalSpent, 1);
  assert.equal(result.projectedPeriodEndSpend, 2);
  assert.equal(result.projectedOverBudget, false);
});

test('rounding below .5 rounds down without float drift', () => {
  const result = forecast({
    now: '2026-01-04T00:00:00Z',
    budget: makeBudget({ limit: 10, periodStart: '2026-01-01T00:00:00Z', periodEnd: '2026-01-05T00:00:00Z' }),
    records: [{ id: 'a', timestamp: '2026-01-02T00:00:00Z', provenance: 'measured', tokens: 1 }],
  });
  assert.equal(result.status, 'ok');
  assert.equal(result.totalSpent, 1);
  assert.equal(result.projectedPeriodEndSpend, 1);
  assert.equal(result.burnRate.amountPerDay, 0);
});

test('integer overflow fails closed instead of losing precision', () => {
  const result = () => forecast({
    records: [{
      id: 'huge',
      timestamp: '2026-01-02T00:00:00Z',
      provenance: 'measured',
      tokens: Number.MAX_SAFE_INTEGER,
    }],
    budget: makeBudget({ limit: Number.MAX_SAFE_INTEGER }),
  });
  assert.throws(result, expectCode('amount_overflow'));
});

// ---------------------------------------------------------------------------
// Time zones, leap days and strict UTC parsing
// ---------------------------------------------------------------------------

test('strict UTC parsing normalizes numeric offsets', () => {
  const result = forecast({
    now: '2026-01-06T04:00:00+04:00',
    budget: makeBudget({
      periodStart: '2026-01-01T04:00:00+04:00',
      periodEnd: '2026-01-11T04:00:00+04:00',
    }),
    records: daily(80),
  });
  assert.equal(result.now, '2026-01-06T00:00:00.000Z');
  assert.equal(result.period.start, '2026-01-01T00:00:00.000Z');
  assert.equal(result.period.end, '2026-01-11T00:00:00.000Z');
  assert.equal(result.budget.periodStart, '2026-01-01T00:00:00.000Z');
  assert.equal(result.period.elapsedMs, 5 * DAY_MS);
  assert.equal(result.projectedPeriodEndSpend, 800);
});

test('leap day and UTC year boundary instants are handled arithmetically', () => {
  const leap = forecast({
    now: '2028-02-29T12:00:00Z',
    budget: makeBudget({ periodStart: '2028-02-29T00:00:00Z', periodEnd: '2028-03-01T00:00:00Z' }),
    records: [{ id: 'a', timestamp: '2028-02-29T06:00:00Z', provenance: 'measured', tokens: 10 }],
  });
  assert.equal(leap.status, 'ok');
  assert.equal(leap.period.periodMs, DAY_MS);
  assert.equal(leap.projectedPeriodEndSpend, 20);
  assert.equal(leap.period.start, '2028-02-29T00:00:00.000Z');
  assert.equal(leap.period.end, '2028-03-01T00:00:00.000Z');

  const yearBoundary = forecast({
    now: '2027-01-01T00:00:00Z',
    budget: makeBudget({ periodStart: '2026-12-31T23:00:00Z', periodEnd: '2027-01-01T01:00:00Z' }),
    records: [{ id: 'a', timestamp: '2026-12-31T23:30:00Z', provenance: 'measured', tokens: 10 }],
  });
  assert.equal(yearBoundary.status, 'ok');
  assert.equal(yearBoundary.period.elapsedMs, 3600000);
  assert.equal(yearBoundary.period.remainingMs, 3600000);
  assert.equal(yearBoundary.projectedPeriodEndSpend, 20);
  assert.equal(yearBoundary.period.start, '2026-12-31T23:00:00.000Z');
  assert.equal(yearBoundary.period.end, '2027-01-01T01:00:00.000Z');
});

test('malformed timestamps without timezone or with impossible dates are rejected', () => {
  for (const now of ['2026-01-06', '2026-01-06T00:00:00', 'not-a-date', '2026-13-01T00:00:00Z',
    '2026-02-30T00:00:00Z', '2026-01-06T24:00:00Z']) {
    assert.throws(() => forecast({ now }), expectCode('invalid_now'));
  }
  assert.throws(
    () => forecast({ budget: makeBudget({ periodStart: '2027-02-29T00:00:00Z' }) }),
    expectCode('invalid_period'),
  );
  assert.throws(
    () => forecast({ budget: makeBudget({ periodEnd: '2026-04-31T00:00:00Z' }) }),
    expectCode('invalid_period'),
  );
});

// ---------------------------------------------------------------------------
// Misc input compatibility
// ---------------------------------------------------------------------------

test('records may supply date aliases at and recordedAt', () => {
  const records = [
    { id: 'a', at: '2026-01-02T00:00:00Z', provenance: 'measured', tokens: 100 },
    { id: 'b', recordedAt: '2026-01-03T00:00:00Z', provenance: 'measured', tokens: 100 },
  ];
  const result = forecast({ records });
  assert.equal(result.totalSpent, 200);
  assert.equal(result.projectedPeriodEndSpend, 400);
  assert.equal(result.counts.includedMeasuredRecords, 2);
});

test('project scope and nested period input are normalized', () => {
  const result = forecast({
    budget: {
      id: 'b1',
      scope: 'project',
      projectId: 'proj-1',
      limit: 1000,
      unit: 'tokens',
      period: { start: START, end: END },
    },
    records: daily(80),
  });
  assert.equal(result.budget.scope.type, 'project');
  assert.equal(result.budget.scope.id, 'proj-1');
  assert.equal(result.budget.scope.projectId, 'proj-1');
  assert.equal(result.period.start, '2026-01-01T00:00:00.000Z');
  assert.equal(result.period.end, '2026-01-11T00:00:00.000Z');
  assert.equal(result.projectedPeriodEndSpend, 800);
});

test('missing or malformed top-level input fails closed', () => {
  assert.throws(() => forecastBudget(), expectCode('invalid_input'));
  assert.throws(() => forecastBudget({}), expectCode('invalid_now'));
  assert.throws(() => forecastBudget({ now: NOW }), expectCode('invalid_budget'));
  assert.throws(() => forecastBudget({ now: NOW, budget: makeBudget(), records: 'x' }), expectCode('invalid_records'));
  assert.throws(() => forecastBudget({ now: NOW, budget: makeBudget() }), expectCode('invalid_records'));
});

test('invalid budget limits and scopes are rejected', () => {
  for (const limit of [-1, 1.5, '100', undefined, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => forecast({ budget: makeBudget({ limit }) }), expectCode('invalid_limit'));
  }
  const budgetNoScope = { id: 'b1', limit: 1000, unit: 'tokens', periodStart: START, periodEnd: END };
  assert.throws(() => forecast({ budget: budgetNoScope }), expectCode('invalid_scope'));
  assert.throws(() => forecast({ budget: makeBudget({ scope: 'galaxy' }) }), expectCode('invalid_scope'));
  const projectNoId = { scope: 'project', limit: 1000, unit: 'tokens', periodStart: START, periodEnd: END };
  assert.throws(() => forecast({ budget: projectNoId }), expectCode('invalid_scope'));
});

test('unknown policy fields, method and sample settings fail closed', () => {
  assert.throws(() => forecast({ policy: { method: 'trend' } }), expectCode('invalid_method'));
  assert.throws(() => forecast({ policy: { minimumSamples: 0 } }), expectCode('invalid_policy'));
  assert.throws(() => forecast({ policy: { confidenceSampleTarget: 0 } }), expectCode('invalid_policy'));
  assert.throws(() => forecast({ policy: { tresholds: [] } }), expectCode('invalid_policy'));
  assert.throws(() => forecast({ policy: 'fast' }), expectCode('invalid_policy'));
});

// ---------------------------------------------------------------------------
// Static purity
// ---------------------------------------------------------------------------

test('source is import-free, clock-free, random-free, timer-free and IO-free', () => {
  const source = readFileSync(new URL('../src/budgetForecast.js', import.meta.url), 'utf8');
  const forbidden = [
    /^\s*import\b/m, /^\s*export\s+.*\s+from\b/m, /\brequire\s*\(/, /import\s*\(/,
    /node:fs/, /from ['"]fs['"]/, /\bprocess\./, /\bfetch\s*\(/, /XMLHttpRequest/, /WebSocket/,
    /Date\.now/, /\bnew\s+Date\b/, /Math\.random/, /setTimeout/, /setInterval/, /setImmediate/,
    /queueMicrotask/, /performance\.now/, /\bcrypto\b/, /localStorage/,
  ];
  for (const pattern of forbidden) {
    assert.equal(pattern.test(source), false, `forbidden source token matched: ${pattern}`);
  }
  assert.match(source, /export function forecastBudget\(/);
  assert.match(source, /advisoryOnly: true/);
  assert.match(source, /sideEffects: false/);
});
