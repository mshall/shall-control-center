import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  SpendingAuthority,
  SpendingAuthorityError,
  createSpendingAuthority,
  formatSpendingAmount,
  formatSpendingUsageAmount,
  localBudgetWindowKeys,
  majorToMinor,
  minorToMajor,
  currencyMinorDigits,
  SPENDING_AUTHORITY_SCHEMA,
  SPENDING_SNAPSHOT_SCHEMA,
  SPENDING_DECISION_SCHEMA,
  SPENDING_RECEIPT_SCHEMA,
  SPENDING_DENIAL_CODES,
  SPENDING_USAGE_KINDS,
  SPENDING_CATEGORIES,
  SPENDING_CALL_CHANNELS,
  SPENDING_SCOPE_KEYS,
  SPENDING_SCOPE_TYPES,
  SPENDING_SUBSCRIPTION_STATUSES,
  SPENDING_PAID_FALLBACK,
} from '../src/spendingAuthority.js';

const T0 = Date.parse('2026-12-22T09:00:00.000Z');
const MIN = 60_000;
const HOUR = 60 * MIN;
const FULL_SCOPE = Object.freeze({
  accountId: 'acct-1',
  workspaceId: 'ws-1',
  projectId: 'proj-1',
  teamId: 'team-1',
  providerId: 'prov-1',
  taskId: 'task-1',
  overnightSessionId: 'night-1',
});
const ACCOUNT_SCOPE = Object.freeze({ accountId: 'acct-1' });

let operationSequence = 0;
function nextCall(extra = {}) {
  operationSequence += 1;
  return { operationId: `test-op-${operationSequence}`, attempt: 1, channel: 'scheduler', ...extra };
}

function authorityAt(now = T0, options = {}) {
  const clock = { value: now };
  const authority = new SpendingAuthority({ clock: () => clock.value, ...options });
  return { authority, clock };
}

function accountBudget(authority, overrides = {}) {
  return authority.setBudget({
    path: { accountId: 'acct-1' },
    dailyMinor: 1000,
    monthlyMinor: 100_000,
    dailyTokens: 1_000_000,
    monthlyTokens: 10_000_000,
    dailyTimeMs: 10_000_000,
    monthlyTimeMs: 100_000_000,
    ...overrides,
  });
}

function fixedRequest(amountMinor, overrides = {}) {
  const {
    call,
    scope = FULL_SCOPE,
    category = 'prompt',
    channel = 'scheduler',
    pricing = 'fixed',
    ...rest
  } = overrides;
  return {
    scope,
    call: call ?? nextCall({ channel }),
    category,
    pricing,
    estimatedMaxMinor: amountMinor,
    ...rest,
  };
}

function errorCode(code) {
  return (error) => {
    assert.ok(error instanceof SpendingAuthorityError, `expected SpendingAuthorityError, got ${error?.name}: ${error?.message}`);
    assert.equal(error.code, code);
    return true;
  };
}

function measured(authority, reservationId, amountMinor, extra = {}) {
  return authority.reconcile(reservationId, { kind: 'measured', amountMinor, ...extra });
}

function spend(authority, amountMinor, overrides = {}, actualOverrides = {}) {
  const decision = authority.reserve(fixedRequest(amountMinor, overrides));
  assert.equal(decision.allowed, true, `expected reserve ${amountMinor} to be allowed, got ${decision.code}`);
  const rec = measured(authority, decision.reservationId, amountMinor, actualOverrides);
  assert.equal(rec.reconciled, true, `expected reconcile ${amountMinor} to succeed, got ${rec.code}`);
  return { decision, rec };
}

test('hierarchy: account → workspace → project → team → provider → task → overnight_session narrows at every level and clamps widening thresholds', () => {
  const { authority } = authorityAt();
  const paths = [
    ['acct', 1000, { accountId: 'acct-1' }],
    ['ws', 900, { accountId: 'acct-1', workspaceId: 'ws-1' }],
    ['proj', 800, { accountId: 'acct-1', workspaceId: 'ws-1', projectId: 'proj-1' }],
    ['team', 700, { accountId: 'acct-1', workspaceId: 'ws-1', projectId: 'proj-1', teamId: 'team-1' }],
    ['prov', 600, { accountId: 'acct-1', workspaceId: 'ws-1', projectId: 'proj-1', teamId: 'team-1', providerId: 'prov-1' }],
    ['task', 500, { accountId: 'acct-1', workspaceId: 'ws-1', projectId: 'proj-1', teamId: 'team-1', providerId: 'prov-1', taskId: 'task-1' }],
    ['overnight', 400, {
      accountId: 'acct-1', workspaceId: 'ws-1', projectId: 'proj-1', teamId: 'team-1',
      providerId: 'prov-1', taskId: 'task-1', overnightSessionId: 'night-1',
    }],
  ];
  const nodes = paths.map(([, cap, path]) => authority.setBudget({ path, dailyMinor: cap }));
  assert.equal(nodes.length, 7);
  assert.equal(new Set(nodes.map((node) => node.id)).size, 7);
  assert.deepEqual(authority.listBudgets().map((node) => node.depth), [1, 2, 3, 4, 5, 6, 7]);
  assert.equal(authority.listBudgets()[0].parentId, null);
  for (let index = 1; index < 7; index += 1) {
    assert.equal(authority.listBudgets()[index].parentId, nodes[index - 1].id);
  }
  assert.equal(authority.listBudgets()[6].effective.dailyMinor, 400);

  const tooMuch = authority.reserve(fixedRequest(401));
  assert.equal(tooMuch.allowed, false);
  assert.equal(tooMuch.code, 'budget_exceeded');
  assert.equal(tooMuch.blockedBy.scope, 'overnight_session');
  assert.equal(tooMuch.blockedBy.effectiveLimit, 400);

  const exact = authority.reserve(fixedRequest(400));
  assert.equal(exact.allowed, true);
  assert.equal(exact.reservation.reserved.amountMinor, 400);
  measured(authority, exact.reservationId, 400);

  const afterFinalAllocation = authority.reserve(fixedRequest(1));
  assert.equal(afterFinalAllocation.allowed, false);
  assert.equal(afterFinalAllocation.code, 'budget_exceeded');

  // A child may request more than its parent but can never widen it.
  const widenedAttempt = authority.setBudget({
    path: {
      accountId: 'acct-1', workspaceId: 'ws-1', projectId: 'proj-1', teamId: 'team-1',
      providerId: 'prov-1', taskId: 'task-1', overnightSessionId: 'night-1',
    },
    dailyMinor: 9999,
  });
  assert.equal(widenedAttempt.requested.dailyMinor, 9999);
  assert.equal(widenedAttempt.effective.dailyMinor, 500);
  assert.equal(widenedAttempt.clamped, true);
  assert.deepEqual(widenedAttempt.clampedMetrics, ['dailyMinor']);

  const snap = authority.snapshot();
  assert.equal(snap.schema, SPENDING_SNAPSHOT_SCHEMA);
  assert.equal(snap.budgets.find((node) => node.depth === 7).effective.dailyMinor, 500);
  assert.equal(snap.budgets.find((node) => node.depth === 7).requested.dailyMinor, 9999);
  assert.equal(snap.budgets.find((node) => node.depth === 7).clamped, true);
  assert.equal(
    snap.scopes.find((scope) => scope.scope === 'overnight_session' && scope.scopeId === 'night-1').limits[0].daily.amountMinor.effectiveLimit,
    500,
  );
  assert.equal(snap.totals.measuredMinor, 400);
  assert.equal(snap.complete, true);
});

test('hierarchy: lowering a parent immediately narrows every descendant effective cap', () => {
  const { authority } = authorityAt();
  accountBudget(authority, { dailyMinor: 1000 });
  authority.setBudget({ path: { accountId: 'acct-1', workspaceId: 'ws-1' }, dailyMinor: 900 });
  const project = authority.setBudget({
    path: { accountId: 'acct-1', workspaceId: 'ws-1', projectId: 'proj-1' },
    dailyMinor: 800,
  });
  assert.equal(project.effective.dailyMinor, 800);
  authority.setBudget({ path: { accountId: 'acct-1', workspaceId: 'ws-1' }, dailyMinor: 300 });
  const budgets = authority.listBudgets();
  assert.equal(budgets.find((node) => node.depth === 2).effective.dailyMinor, 300);
  const narrowed = budgets.find((node) => node.id === project.id);
  assert.equal(narrowed.effective.dailyMinor, 300);
  assert.equal(narrowed.requested.dailyMinor, 800);
  assert.deepEqual(narrowed.clampedMetrics, ['dailyMinor']);

  const denied = authority.reserve(fixedRequest(301));
  assert.equal(denied.allowed, false);
  assert.equal(denied.code, 'budget_exceeded');
  const allowed = authority.reserve(fixedRequest(300));
  assert.equal(allowed.allowed, true);
});

test('hierarchy paths reject gaps, unknown levels and reuse of an id under another parent', () => {
  const { authority } = authorityAt();
  accountBudget(authority, { dailyMinor: 1000 });
  authority.setBudget({ path: { accountId: 'acct-1', workspaceId: 'ws-1' }, dailyMinor: 500 });
  assert.throws(
    () => authority.setBudget({ path: { accountId: 'acct-1', projectId: 'proj-1' }, dailyMinor: 100 }),
    errorCode('spending/invalid-budget'),
  );
  assert.throws(
    () => authority.setBudget({ path: { accountId: 'acct-1', workspaceId: 'ws-1', regionId: 'eu' }, dailyMinor: 100 }),
    errorCode('spending/invalid-budget'),
  );
  assert.throws(
    () => authority.setBudget({ path: { accountId: 'acct-2', workspaceId: 'ws-1' }, dailyMinor: 100 }),
    errorCode('spending/scope-id-conflict'),
  );
  assert.throws(
    () => authority.reserve(fixedRequest(10, { scope: { accountId: 'acct-2', workspaceId: 'ws-1' } })),
    errorCode('spending/scope-hierarchy-mismatch'),
  );
});

test('concurrent final allocation: two simultaneous requests cannot both reserve the last headroom', async () => {
  const { authority } = authorityAt();
  accountBudget(authority, { dailyMinor: 100 });
  const requestA = fixedRequest(60);
  const requestB = fixedRequest(60);
  const [a, b] = await Promise.all([
    Promise.resolve().then(() => authority.reserve(requestA)),
    Promise.resolve().then(() => authority.reserve(requestB)),
  ]);
  assert.equal([a, b].filter((decision) => decision.allowed).length, 1);
  const loser = [a, b].find((decision) => !decision.allowed);
  assert.equal(loser.code, 'budget_exceeded');
  assert.equal(loser.shouldDispatch, false);

  let snap = authority.snapshot();
  assert.equal(snap.outstanding.count, 1);
  assert.equal(snap.outstanding.amountMinor, 60);
  assert.equal(snap.budgets[0].windows.daily.amountMinor.remaining, 40);
  assert.equal(snap.complete, true);

  const remaining = authority.reserve(fixedRequest(40));
  assert.equal(remaining.allowed, true);
  const noneLeft = authority.reserve(fixedRequest(1));
  assert.equal(noneLeft.allowed, false);
  snap = authority.snapshot();
  assert.equal(snap.outstanding.amountMinor, 100);
  assert.equal(snap.budgets[0].windows.daily.amountMinor.remaining, 0);

  // Multi-step callers can also use the existing serialized-critical-section helper.
  const { authority: serializedAuthority } = authorityAt();
  accountBudget(serializedAuthority, { dailyMinor: 50 });
  const order = [];
  await serializedAuthority.runExclusive(async (ledger) => {
    order.push('a-start');
    await Promise.resolve();
    const decision = ledger.reserve(fixedRequest(40));
    assert.equal(decision.allowed, true);
    order.push('a-end');
  });
  await serializedAuthority.runExclusive(async (ledger) => {
    order.push('b-start');
    const decision = ledger.reserve(fixedRequest(40));
    assert.equal(decision.allowed, false);
    order.push('b-end');
  });
  assert.deepEqual(order, ['a-start', 'a-end', 'b-start', 'b-end']);
});

test('daily and monthly caps reset on the configured local calendar, not on a fixed UTC or 24h boundary', () => {
  const { authority, clock } = authorityAt(Date.parse('2026-03-31T19:59:00.000Z'), { timezone: 'Asia/Dubai' });
  accountBudget(authority, {
    dailyMinor: 100,
    monthlyMinor: 150,
    dailyTokens: 1_000_000,
    monthlyTokens: 10_000_000,
    dailyTimeMs: 1_000_000,
    monthlyTimeMs: 10_000_000,
  });
  // 19:59 UTC = 23:59 on 31 March in Dubai.
  spend(authority, 100);
  assert.equal(authority.reserve(fixedRequest(1)).allowed, false);
  assert.equal(authority.snapshot().budgets[0].windows.day, '2026-03-31');
  assert.equal(authority.snapshot().budgets[0].windows.month, '2026-03');

  // 20:00 UTC = 00:00 on 1 April in Dubai: both the local day and month reset.
  clock.value = Date.parse('2026-03-31T20:00:00.000Z');
  const newMonth = authority.reserve(fixedRequest(100));
  assert.equal(newMonth.allowed, true);
  measured(authority, newMonth.reservationId, 100);
  assert.equal(authority.snapshot().budgets[0].windows.day, '2026-04-01');
  assert.equal(authority.snapshot().budgets[0].windows.month, '2026-04');

  // 20:00 UTC on 1 April = 00:00 on 2 April in Dubai: the day resets but the month does not.
  clock.value = Date.parse('2026-04-01T20:00:00.000Z');
  const dailyReset = authority.reserve(fixedRequest(60));
  assert.equal(dailyReset.allowed, false);
  assert.equal(dailyReset.code, 'budget_exceeded');
  assert.ok(dailyReset.failedChecks.some((check) => check.metric === 'monthlyMinor' && check.effectiveLimit === 150));
  const remainingMonthly = authority.reserve(fixedRequest(50));
  assert.equal(remainingMonthly.allowed, true);
});

test('timezone boundary during DST: a local day is calendar-based, not a fixed 24 hours', () => {
  const { authority, clock } = authorityAt(Date.parse('2026-03-08T05:30:00.000Z'), { timezone: 'America/New_York' });
  accountBudget(authority, { dailyMinor: 100, monthlyMinor: 100_000 });
  assert.equal(localBudgetWindowKeys(clock.value, 'America/New_York').day, '2026-03-08');
  spend(authority, 100);

  // 03:30 UTC on 9 March is 23:30 on 8 March in New York (EDT, after the DST jump).
  clock.value = Date.parse('2026-03-09T03:30:00.000Z');
  assert.equal(localBudgetWindowKeys(clock.value, 'America/New_York').day, '2026-03-08');
  assert.equal(authority.reserve(fixedRequest(1)).allowed, false);

  // 04:00 UTC on 9 March is 00:00 on 9 March in New York: a new local day after only 23 hours.
  clock.value = Date.parse('2026-03-09T04:00:00.000Z');
  assert.equal(localBudgetWindowKeys(clock.value, 'America/New_York').day, '2026-03-09');
  assert.equal(Date.parse('2026-03-09T04:00:00.000Z') - Date.parse('2026-03-08T05:00:00.000Z'), 23 * HOUR);
  assert.equal(authority.reserve(fixedRequest(1)).allowed, true);
});

test('soft warnings fire at the configured ratio and never block; the hard cap still blocks afterwards', () => {
  const { authority } = authorityAt();
  accountBudget(authority, { dailyMinor: 1000, softWarnRatio: 0.8 });
  const warning = authority.reserve(fixedRequest(800));
  assert.equal(warning.allowed, true);
  assert.equal(warning.warnings.length, 1);
  assert.equal(warning.warnings[0].code, 'soft_limit_warning');
  assert.equal(warning.warnings[0].metric, 'dailyMinor');
  assert.equal(warning.warnings[0].projected, 800);
  assert.equal(warning.warnings[0].threshold, 0.8);
  assert.equal(authority.snapshot().budgets[0].windows.daily.amountMinor.warning, true);
  assert.equal(authority.snapshot().scopes[0].state, 'warning');

  const exceeded = authority.reserve(fixedRequest(201));
  assert.equal(exceeded.allowed, false);
  assert.equal(exceeded.code, 'budget_exceeded');
});

test('token/time limits and reserved headroom narrow all three dimensions; reconcile releases unused holds', () => {
  const { authority } = authorityAt();
  accountBudget(authority, {
    dailyMinor: 1000,
    monthlyMinor: 5000,
    dailyTokens: 1000,
    monthlyTokens: 5000,
    dailyTimeMs: 10_000,
    monthlyTimeMs: 50_000,
    reservedHeadroomMinor: 100,
    reservedHeadroomTokens: 100,
    reservedHeadroomTimeMs: 1000,
  });
  const [budget] = authority.listBudgets();
  assert.equal(budget.effective.dailyMinor, 900);
  assert.equal(budget.effective.dailyTokens, 900);
  assert.equal(budget.effective.dailyTimeMs, 9000);

  const overMoney = authority.reserve(fixedRequest(901));
  assert.equal(overMoney.allowed, false);
  const overTokens = authority.reserve(fixedRequest(0, { estimatedMaxTokens: 901 }));
  assert.equal(overTokens.allowed, false);
  assert.ok(overTokens.failedChecks.some((check) => check.dimension === 'tokens' && check.effectiveLimit === 900));
  const overTime = authority.reserve(fixedRequest(0, { estimatedMaxTimeMs: 9001 }));
  assert.equal(overTime.allowed, false);

  const hold = authority.reserve(fixedRequest(900, { estimatedMaxTokens: 900, estimatedMaxTimeMs: 9000 }));
  assert.equal(hold.allowed, true);
  let snap = authority.snapshot();
  assert.equal(snap.budgets[0].windows.daily.amountMinor.remaining, 0);
  assert.equal(snap.budgets[0].windows.daily.tokens.remaining, 0);
  assert.equal(snap.budgets[0].windows.daily.timeMs.remaining, 0);

  const rec = authority.reconcile(hold.reservationId, {
    kind: 'measured', amountMinor: 500, tokens: 300, timeMs: 2000,
  });
  assert.equal(rec.reconciled, true);
  assert.deepEqual(rec.released, { amountMinor: 400, tokens: 600, timeMs: 7000 });
  snap = authority.snapshot();
  assert.equal(snap.budgets[0].windows.daily.amountMinor.remaining, 400);
  assert.equal(snap.budgets[0].windows.daily.tokens.remaining, 600);
  assert.equal(snap.budgets[0].windows.daily.timeMs.remaining, 7000);

  const fitsAgain = authority.reserve(fixedRequest(400, { estimatedMaxTokens: 600, estimatedMaxTimeMs: 7000 }));
  assert.equal(fitsAgain.allowed, true);
});

test('currency must match exactly (no implicit FX) and exact money conversion/display helpers keep minor units distinct', () => {
  const { authority } = authorityAt();
  accountBudget(authority, { dailyMinor: 1000 });
  const mismatch = authority.reserve(fixedRequest(10, { currency: 'EUR' }));
  assert.equal(mismatch.allowed, false);
  assert.equal(mismatch.code, 'currency_mismatch');
  assert.equal(authority.snapshot().outstanding.count, 0);

  assert.equal(currencyMinorDigits('USD'), 2);
  assert.equal(currencyMinorDigits('JPY'), 0);
  assert.equal(currencyMinorDigits('KWD'), 3);
  assert.equal(majorToMinor('1.005', 'USD'), 101);
  assert.equal(majorToMinor('1.00', 'JPY'), 1);
  assert.equal(minorToMajor(1234, 'KWD'), '1.234');
  assert.equal(minorToMajor(1234, 'USD'), '12.34');
  assert.match(formatSpendingAmount(123456, 'USD'), /1,234\.56/);
  assert.match(formatSpendingAmount(1234, 'JPY'), /1,234/);
  assert.match(formatSpendingAmount(1234, 'KWD'), /1\.234/);
  assert.equal(formatSpendingUsageAmount('unpriced', null, 'USD'), 'Unpriced');
  assert.equal(formatSpendingUsageAmount('unknown', null, 'USD'), 'Unknown');
  assert.match(formatSpendingUsageAmount('measured', 0, 'USD'), /0\.00/);
});

test('active, expired, exceeded and unknown subscriptions: included usage is distinct, unavailable plans fail closed', () => {
  const { authority } = authorityAt();
  accountBudget(authority, { dailyMinor: 10_000 });
  authority.setSubscription({ id: 'sub-expired', scope: { accountId: 'acct-1' }, status: 'active', expiresAt: T0 - 1 });
  authority.setSubscription({ id: 'sub-exceeded', scope: { accountId: 'acct-1' }, status: 'exceeded' });
  authority.setSubscription({ id: 'sub-unknown', scope: { accountId: 'acct-1' }, status: 'unknown' });

  const expired = authority.reserve(fixedRequest(100, { subscriptionId: 'sub-expired' }));
  assert.equal(expired.allowed, false);
  assert.equal(expired.code, SPENDING_DENIAL_CODES.subscriptionExpired);
  assert.equal(expired.subscriptionStatus, 'expired');
  assert.equal(expired.requiresExplicitPaidFallback, true);
  const exceeded = authority.reserve(fixedRequest(100, { subscriptionId: 'sub-exceeded' }));
  assert.equal(exceeded.code, SPENDING_DENIAL_CODES.subscriptionExceeded);
  const unknown = authority.reserve(fixedRequest(100, { subscriptionId: 'sub-unknown' }));
  assert.equal(unknown.code, SPENDING_DENIAL_CODES.subscriptionUnknown);
  const missing = authority.reserve(fixedRequest(100, { subscriptionId: 'sub-does-not-exist' }));
  assert.equal(missing.code, SPENDING_DENIAL_CODES.subscriptionUnknown);
  assert.equal(missing.subscriptionStatus, 'unknown');
  assert.equal(authority.snapshot().outstanding.count, 0);
  assert.equal(authority.snapshot().operations.callCount, 0);

  authority.setSubscription({
    id: 'sub-active', scope: { accountId: 'acct-1' }, status: 'active', includedAllowanceMinor: 1000,
  });
  const included = authority.reserve(fixedRequest(100, {
    subscriptionId: 'sub-active', estimatedMaxTokens: 100, estimatedMaxTimeMs: 1000,
  }));
  assert.equal(included.allowed, true, included.code);
  assert.equal(included.billing, 'subscription');
  assert.equal(included.subscriptionStatus, 'active');
  assert.equal(included.subscriptionHoldMinor, 100);
  assert.equal(included.reservation.pricing, 'fixed');
  assert.equal(included.reservation.reserved.amountMinor, 0);

  const rec = authority.reconcile(included.reservationId, {
    kind: 'included', includedValueMinor: 100, tokens: 5, timeMs: 10,
  });
  assert.equal(rec.reconciled, true);
  assert.equal(rec.receipt.kind, 'included');
  assert.equal(rec.receipt.amountMinor, 0);
  assert.match(rec.receipt.amountDisplay, /0\.00/);
  assert.equal(rec.subscriptionExceeded, false);
  let snap = authority.snapshot();
  assert.equal(snap.totals.byLabel.included.count, 1);
  assert.equal(snap.totals.byLabel.included.amountMinor, 0);
  assert.equal(snap.totals.includedMinor, 0);
  assert.equal(snap.totals.amountMinor, 0);
  assert.equal(snap.subscriptions.find((sub) => sub.id === 'sub-active').usedMinor, 100);
  assert.equal(snap.subscriptions.find((sub) => sub.id === 'sub-active').remainingMinor, 900);

  // Exhausting the included allowance makes the next call fail closed unless paid fallback is explicit.
  const first = authority.reserve(fixedRequest(900, { subscriptionId: 'sub-active' }));
  assert.equal(first.allowed, true);
  const overAllowance = authority.reserve(fixedRequest(1, { subscriptionId: 'sub-active' }));
  assert.equal(overAllowance.allowed, false);
  assert.equal(overAllowance.code, SPENDING_DENIAL_CODES.subscriptionExceeded);
  snap = authority.snapshot();
  assert.equal(snap.subscriptions.find((sub) => sub.id === 'sub-active').status, 'exceeded');
});

test('paid fallback from an unavailable subscription needs explicit allowPaid + usesPaidApi + permission + bounded price', () => {
  const { authority } = authorityAt();
  accountBudget(authority, { dailyMinor: 1000 });
  authority.setSubscription({ id: 'sub-expired', scope: { accountId: 'acct-1' }, status: 'active', expiresAt: T0 - 1 });
  authority.grantBillingPermission({ scope: { accountId: 'acct-1' }, expiresAt: T0 + 100_000, grantedBy: 'owner' });

  const noFallback = authority.reserve(fixedRequest(100, { subscriptionId: 'sub-expired' }));
  assert.equal(noFallback.allowed, false);
  assert.equal(noFallback.code, SPENDING_DENIAL_CODES.subscriptionExpired);

  const noConsent = authority.reserve(fixedRequest(100, {
    subscriptionId: 'sub-expired', fallback: { allowPaid: true },
  }));
  assert.equal(noConsent.allowed, false);
  assert.equal(noConsent.code, SPENDING_DENIAL_CODES.paidApiPermissionRequired);
  assert.equal(noConsent.requiresExplicitPaidConsent, true);
  assert.equal(authority.snapshot().operations.callCount, 0);

  const noCeiling = authority.reserve(fixedRequest(100, {
    subscriptionId: 'sub-expired', fallback: { allowPaid: true }, usesPaidApi: true, pricing: 'unpriced', estimatedMaxMinor: null,
  }));
  assert.equal(noCeiling.allowed, false);
  assert.equal(noCeiling.code, SPENDING_DENIAL_CODES.unpricedChargeBlocked);

  const paid = authority.reserve(fixedRequest(100, {
    subscriptionId: 'sub-expired', fallback: { allowPaid: true }, usesPaidApi: true,
  }));
  assert.equal(paid.allowed, true, paid.code);
  assert.equal(paid.billing, 'paid');
  assert.equal(paid.fallbackUsed, true);
  assert.equal(paid.subscriptionStatus, 'expired');
  assert.equal(paid.reservation.reserved.amountMinor, 100);
  const rec = measured(authority, paid.reservationId, 80);
  assert.equal(rec.reconciled, true);
  const snap = authority.snapshot();
  assert.equal(snap.totals.measuredMinor, 80);
  assert.equal(snap.totals.amountMinor, 80);
  assert.equal(snap.budgets[0].windows.daily.amountMinor.remaining, 920);
});

test('unpriced paid usage is blocked without an explicit bounded ceiling; unknown fallback is not a supported bypass', () => {
  const { authority } = authorityAt();
  accountBudget(authority, { dailyMinor: 1000 });
  authority.grantBillingPermission({ scope: { accountId: 'acct-1' }, expiresAt: T0 + 100_000, grantedBy: 'owner' });

  const unpriced = authority.reserve(fixedRequest(0, {
    pricing: 'unpriced', usesPaidApi: true, ceilingMinor: undefined, estimatedMaxMinor: undefined,
  }));
  assert.equal(unpriced.allowed, false);
  assert.equal(unpriced.code, SPENDING_DENIAL_CODES.unpricedChargeBlocked);
  assert.equal(unpriced.requiresCeiling, true);
  assert.equal(unpriced.billing, null);

  const omittedPricing = authority.reserve({
    scope: FULL_SCOPE, call: nextCall(), category: 'prompt', usesPaidApi: true,
  });
  assert.equal(omittedPricing.allowed, false);
  assert.equal(omittedPricing.code, SPENDING_DENIAL_CODES.unpricedChargeBlocked);

  const variableUnbounded = authority.reserve(fixedRequest(0, {
    pricing: 'variable', usesPaidApi: true, estimatedMaxMinor: undefined,
  }));
  assert.equal(variableUnbounded.allowed, false);
  assert.equal(variableUnbounded.code, SPENDING_DENIAL_CODES.specificCeilingRequired);

  const bounded = authority.reserve(fixedRequest(0, {
    pricing: 'unpriced', usesPaidApi: true, estimatedMaxMinor: undefined, ceilingMinor: 500,
  }));
  assert.equal(bounded.allowed, true);
  assert.equal(bounded.pricing, 'unpriced');
  assert.equal(bounded.reservation.reserved.amountMinor, 500);
  const rec = measured(authority, bounded.reservationId, 120);
  assert.equal(rec.reconciled, true);
  assert.equal(authority.snapshot().totals.measuredMinor, 120);
  assert.equal(authority.snapshot().outstanding.amountMinor, 0);

  assert.throws(
    () => authority.reserve(fixedRequest(10, { allowPaidFallback: true })),
    errorCode('spending/invalid-request'),
  );
  assert.equal(SPENDING_PAID_FALLBACK, 'disabled');
});

test('unpriced reconciliation records amountMinor null (never zero), blocks paid dispatch and resolves append-only', () => {
  const { authority } = authorityAt();
  accountBudget(authority, { dailyMinor: 1000 });
  authority.grantBillingPermission({ scope: { accountId: 'acct-1' }, expiresAt: T0 + 100_000, grantedBy: 'owner' });
  const hold = authority.reserve(fixedRequest(0, {
    pricing: 'unpriced', usesPaidApi: true, ceilingMinor: 300, estimatedMaxTokens: 100, estimatedMaxTimeMs: 1000,
  }));
  assert.equal(hold.allowed, true);
  const rec = authority.reconcile(hold.reservationId, { kind: 'unpriced', tokens: 10, timeMs: 20 });
  assert.equal(rec.reconciled, true);
  assert.equal(rec.kind, 'unpriced');
  assert.equal(rec.actual.amountMinor, null);
  assert.equal(rec.receipt.kind, 'unpriced');
  assert.equal(rec.receipt.amountMinor, null);
  assert.equal(rec.receipt.amountDisplay, 'Unpriced');
  assert.equal(rec.receipt.complete, false);
  assert.match(rec.receipt.id, /^bsa-rc-/);
  assert.equal(rec.receipt.pricing, 'unpriced');

  let snap = authority.snapshot();
  assert.equal(snap.complete, false);
  assert.equal(snap.totals.complete, false);
  assert.equal(snap.totals.unpricedCount, 1);
  assert.equal(snap.totals.byLabel.unpriced.count, 1);
  assert.equal(snap.totals.byLabel.unpriced.amountMinor, null);
  assert.equal(snap.totals.byKind.unpriced.amountMinor, null);
  assert.equal(snap.totals.unpricedAmountMinor, null);
  assert.equal(snap.totals.unknownAmountMinor, null);
  assert.equal(snap.unresolvedCosts.length, 1);
  assert.equal(snap.unresolvedCosts[0].label, 'unpriced');
  assert.equal(snap.unresolvedCosts[0].amountMinor, null);
  assert.equal(snap.unresolvedCosts[0].operationId, hold.operationId);

  const after = authority.reserve(fixedRequest(10, { usesPaidApi: true }));
  assert.equal(after.allowed, false);
  assert.equal(after.code, SPENDING_DENIAL_CODES.unresolvedUnknownCost);
  assert.ok(after.unknownUsageIds.includes(snap.unresolvedCosts[0].usageId));

  const replay = authority.reconcile(hold.reservationId, { kind: 'unpriced', tokens: 10, timeMs: 20 });
  assert.equal(replay.reconciled, true);
  assert.equal(replay.duplicate, true);
  assert.equal(replay.code, 'already_reconciled');
  assert.equal(replay.receipt.id, rec.receipt.id);

  const usageId = snap.unresolvedCosts[0].usageId;
  const resolved = authority.resolveUnknown(usageId, {
    kind: 'measured', amountMinor: 75, receipt: { providerReceiptId: 'invoice-7' },
  });
  assert.equal(resolved.resolved, true);
  assert.equal(resolved.receipt.amountMinor, 75);
  assert.equal(resolved.receipt.complete, true);
  assert.equal(resolved.receipt.resolvedUsageId, usageId);
  assert.equal(resolved.receipt.external.providerReceiptId, 'invoice-7');

  snap = authority.snapshot();
  assert.equal(snap.complete, true);
  assert.equal(snap.totals.byLabel.unpriced.count, 0);
  assert.equal(snap.totals.byKind.unpriced.count, 0);
  assert.equal(snap.totals.byKind.unknown.count, 0);
  assert.equal(snap.totals.unpricedCount, 0);
  assert.equal(snap.totals.measuredMinor, 75);
  assert.equal(snap.totals.amountMinor, 75);
  assert.equal(snap.totals.byCategory.prompt.count, 1);
  assert.equal(snap.totals.byCategory.prompt.amountMinor, 75);
  assert.equal(snap.totals.byCategory.prompt.tokens, 10);
  assert.equal(snap.totals.byCategory.prompt.timeMs, 20);
  const entries = authority.usageEntries();
  const original = entries.find((entry) => entry.id === usageId);
  assert.equal(original.kind, 'unknown');
  assert.equal(original.label, 'unpriced');
  assert.equal(original.amountMinor, null);
  assert.equal(original.resolved, true);
  const resolution = entries.find((entry) => entry.resolvesUsageId === usageId);
  assert.equal(resolution.kind, 'measured');
  assert.equal(resolution.amountMinor, 75);

  const nowAllowed = authority.reserve(fixedRequest(10, { usesPaidApi: true }));
  assert.equal(nowAllowed.allowed, true);
});

test('a subscription allowance that would be exceeded requires the same explicit paid fallback consent and still denies unpriced spend', () => {
  const { authority } = authorityAt();
  accountBudget(authority, { dailyMinor: 1000 });
  authority.setSubscription({
    id: 'sub-finite', scope: { accountId: 'acct-1' }, status: 'active', includedAllowanceMinor: 100,
  });
  const first = authority.reserve(fixedRequest(60, { subscriptionId: 'sub-finite', estimatedMaxTokens: 100 }));
  assert.equal(first.allowed, true);
  const rec = authority.reconcile(first.reservationId, {
    kind: 'included', includedValueMinor: 60, tokens: 5,
  });
  assert.equal(rec.reconciled, true);

  const over = authority.reserve(fixedRequest(50, { subscriptionId: 'sub-finite' }));
  assert.equal(over.allowed, false);
  assert.equal(over.code, SPENDING_DENIAL_CODES.subscriptionExceeded);
  assert.equal(over.subscriptionStatus, 'exceeded');
  assert.equal(over.requiresExplicitPaidFallback, true);

  const noConsent = authority.reserve(fixedRequest(50, {
    subscriptionId: 'sub-finite', fallback: { allowPaid: true },
  }));
  assert.equal(noConsent.allowed, false);
  assert.equal(noConsent.code, SPENDING_DENIAL_CODES.paidApiPermissionRequired);
  assert.equal(noConsent.requiresExplicitPaidConsent, true);

  authority.grantBillingPermission({ scope: { accountId: 'acct-1' }, expiresAt: T0 + 100_000, grantedBy: 'owner' });
  const noCeiling = authority.reserve(fixedRequest(50, {
    subscriptionId: 'sub-finite', fallback: { allowPaid: true }, usesPaidApi: true,
    pricing: 'unpriced', estimatedMaxMinor: undefined,
  }));
  assert.equal(noCeiling.allowed, false);
  assert.equal(noCeiling.code, SPENDING_DENIAL_CODES.specificCeilingRequired);

  const paid = authority.reserve(fixedRequest(50, {
    subscriptionId: 'sub-finite', fallback: { allowPaid: true }, usesPaidApi: true,
  }));
  assert.equal(paid.allowed, true, paid.code);
  assert.equal(paid.billing, 'paid');
  assert.equal(paid.fallbackUsed, true);
  assert.equal(paid.subscriptionStatus, 'exceeded');
  const snap = authority.snapshot();
  const subscription = snap.subscriptions.find((sub) => sub.id === 'sub-finite');
  assert.equal(subscription.usedMinor, 60);
  assert.equal(subscription.outstandingMinor, 0);
  assert.equal(snap.totals.estimatedMinor, 0);
});

test('interrupted outstanding calls become unknown (never zero), block paid dispatch, and reconcile through an appended resolution', () => {
  const { authority } = authorityAt();
  accountBudget(authority, { dailyMinor: 1000 });
  authority.grantBillingPermission({ scope: { accountId: 'acct-1' }, expiresAt: T0 + 100_000, grantedBy: 'owner' });
  const hold = authority.reserve(fixedRequest(200, {
    estimatedMaxTokens: 100, estimatedMaxTimeMs: 1000, usesPaidApi: true,
  }));
  assert.equal(hold.allowed, true);
  const interrupted = authority.markInterrupted(hold.reservationId, { reason: 'worker process lost' });
  assert.equal(interrupted.marked, true);
  assert.equal(interrupted.kind, 'unknown');
  assert.equal(interrupted.amountMinor, null);
  assert.equal(interrupted.amountDisplay, 'Unknown');
  assert.equal(interrupted.complete, false);
  assert.equal(interrupted.receipt.settlement, 'interrupted');
  assert.equal(interrupted.receipt.amountMinor, null);

  const again = authority.markInterrupted(hold.reservationId, { reason: 'worker process lost' });
  assert.equal(again.duplicate, true);
  assert.equal(again.receipt.id, interrupted.receipt.id);
  assert.equal(again.amountMinor, null);

  let snap = authority.snapshot();
  assert.equal(snap.complete, false);
  assert.equal(snap.complete, snap.totals.complete);
  assert.equal(snap.outstanding.count, 0);
  assert.equal(snap.totals.unknownCount, 1);
  assert.equal(snap.totals.unknownAmountMinor, null);
  assert.equal(snap.totals.amountMinor, 0, 'known zero subtotal is not a statement that the unknown is zero');
  assert.equal(snap.totals.byLabel.unknown.count, 1);
  assert.equal(snap.totals.byLabel.unknown.amountMinor, null);
  assert.equal(snap.unresolvedCosts[0].amountMinor, null);
  assert.equal(snap.unresolvedCosts[0].label, 'unknown');
  assert.equal(snap.totals.tokens, 100);
  assert.equal(snap.totals.timeMs, 1000);
  const usageId = snap.unresolvedCosts[0].usageId;

  const blocked = authority.reserve(fixedRequest(10, { usesPaidApi: true }));
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.code, SPENDING_DENIAL_CODES.unresolvedUnknownCost);
  assert.ok(blocked.unknownUsageIds.includes(usageId));

  const resolved = authority.resolveUnknown(usageId, { kind: 'measured', amountMinor: 120, note: 'provider invoice' });
  assert.equal(resolved.resolved, true);
  assert.equal(resolved.receipt.kind, 'measured');
  assert.equal(resolved.receipt.amountMinor, 120);

  snap = authority.snapshot();
  assert.equal(snap.complete, true);
  assert.equal(snap.totals.measuredMinor, 120);
  assert.equal(snap.totals.unknownCount, 0);
  assert.equal(snap.unresolvedCosts.length, 0);
  const entries = authority.usageEntries();
  assert.equal(entries.find((entry) => entry.id === usageId).kind, 'unknown');
  assert.equal(entries.find((entry) => entry.resolvesUsageId === usageId).amountMinor, 120);

  const allowedAgain = authority.reserve(fixedRequest(10, { usesPaidApi: true }));
  assert.equal(allowedAgain.allowed, true);
});

test('expired outstanding holds can be quarantined into unknown usage and resolved without clamping truth', () => {
  const { authority, clock } = authorityAt();
  accountBudget(authority, { dailyMinor: 1000 });
  const hold = authority.reserve(fixedRequest(200, {
    estimatedMaxTokens: 50, estimatedMaxTimeMs: 500, ttlMs: 1000,
  }));
  assert.equal(hold.allowed, true);
  clock.value = T0 + 1000;
  const quarantined = authority.quarantineExpired();
  assert.equal(quarantined.quarantinedCount, 1);
  assert.equal(quarantined.quarantined[0].kind, 'unknown');
  assert.equal(quarantined.quarantined[0].amountMinor, null);
  assert.equal(quarantined.quarantined[0].operationId, hold.operationId);
  assert.match(quarantined.quarantined[0].receiptId, /^bsa-rc-/);
  let snap = authority.snapshot();
  assert.equal(snap.complete, false);
  assert.equal(snap.outstanding.count, 0);
  assert.equal(snap.totals.unknownCount, 1);
  assert.equal(authority.quarantineExpired().quarantinedCount, 0);

  const usageId = snap.unresolvedCosts[0].usageId;
  const blocked = authority.reserve(fixedRequest(10));
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.code, SPENDING_DENIAL_CODES.unresolvedUnknownCost);

  const rec = authority.resolveUnknown(usageId, { kind: 'estimated', amountMinor: 160 });
  assert.equal(rec.resolved, true);
  snap = authority.snapshot();
  assert.equal(snap.complete, true);
  assert.equal(snap.totals.estimatedMinor, 160);
  assert.equal(snap.totals.measuredMinor, 0);
  assert.equal(snap.totals.unknownCount, 0);
});

test('duplicate reserve is idempotent; changed payload conflicts; a retry with a new attempt counts separately', () => {
  const { authority } = authorityAt();
  accountBudget(authority, { dailyMinor: 1000 });
  const call = nextCall({ channel: 'scheduler' });
  const request = fixedRequest(100, { call, category: 'retry' });
  const first = authority.reserve(request);
  assert.equal(first.allowed, true);
  assert.equal(first.duplicate, false);
  assert.equal(first.shouldDispatch, true);
  const second = authority.reserve(fixedRequest(100, { call, category: 'retry' }));
  assert.equal(second.allowed, true);
  assert.equal(second.duplicate, true);
  assert.equal(second.idempotentReplay, true);
  assert.equal(second.shouldDispatch, false);
  assert.equal(second.reservationId, first.reservationId);
  let snap = authority.snapshot();
  assert.equal(snap.outstanding.count, 1);
  assert.equal(snap.outstanding.amountMinor, 100);
  assert.equal(snap.operations.callCount, 1);

  const conflict = authority.reserve(fixedRequest(200, { call, category: 'retry' }));
  assert.equal(conflict.allowed, false);
  assert.equal(conflict.code, SPENDING_DENIAL_CODES.idempotencyConflict);
  assert.equal(conflict.duplicate, false);
  snap = authority.snapshot();
  assert.equal(snap.outstanding.count, 1);
  assert.equal(snap.outstanding.amountMinor, 100);

  const retryCall = nextCall({
    channel: 'retry', operationId: 'retryable-work', idempotencyKey: 'retryable-work-key',
  });
  const retryRequest = fixedRequest(100, { call: retryCall, category: 'retry' });
  const attempt1 = authority.reserve(retryRequest);
  const attempt2 = authority.reserve(fixedRequest(100, {
    call: { ...retryCall, attempt: 2 }, category: 'retry',
  }));
  assert.equal(attempt1.allowed, true);
  assert.equal(attempt2.allowed, true);
  assert.notEqual(attempt2.reservationId, attempt1.reservationId);
  assert.equal(attempt2.duplicate, false);
  assert.equal(attempt2.shouldDispatch, true);
  measured(authority, attempt1.reservationId, 100);
  measured(authority, attempt2.reservationId, 100);
  snap = authority.snapshot();
  assert.equal(snap.totals.byCategory.retry.count, 2);
  assert.equal(snap.totals.byCategory.retry.amountMinor, 200);
  assert.equal(snap.totals.amountMinor, 200);

  const sharedId = nextCall({ channel: 'review', operationId: 'different-work', idempotencyKey: retryCall.idempotencyKey });
  const sharedKey = authority.reserve(fixedRequest(10, { call: sharedId, category: 'review' }));
  assert.equal(sharedKey.allowed, false);
  assert.equal(sharedKey.code, SPENDING_DENIAL_CODES.idempotencyConflict);
});

test('category and channel attribution counts retries, reviews, media, tool fees and plugins against the same caps', () => {
  const { authority } = authorityAt();
  accountBudget(authority, { dailyMinor: 600 });
  const calls = [
    { amount: 100, category: 'prompt', channel: 'scheduler' },
    { amount: 100, category: 'retry', channel: 'retry' },
    { amount: 100, category: 'review', channel: 'review' },
    { amount: 100, category: 'media_generation', channel: 'media' },
    { amount: 100, category: 'tool_fee', channel: 'tool' },
    { amount: 100, category: 'tool_fee', channel: 'plugin' },
  ];
  for (const item of calls) {
    const { decision } = spend(authority, item.amount, { category: item.category, channel: item.channel });
    assert.equal(decision.channel, item.channel);
    assert.equal(decision.category, item.category);
  }
  const snap = authority.snapshot();
  assert.equal(snap.totals.amountMinor, 600);
  assert.equal(snap.totals.byCategory.prompt.amountMinor, 100);
  assert.equal(snap.totals.byCategory.retry.amountMinor, 100);
  assert.equal(snap.totals.byCategory.review.amountMinor, 100);
  assert.equal(snap.totals.byCategory.media_generation.amountMinor, 100);
  assert.equal(snap.totals.byCategory.tool_fee.count, 2);
  assert.equal(snap.totals.byCategory.tool_fee.amountMinor, 200);
  const receipts = authority.listReceipts();
  assert.equal(receipts.length, 6);
  assert.deepEqual(new Set(receipts.map((receipt) => receipt.channel)), new Set(['scheduler', 'retry', 'review', 'media', 'tool', 'plugin']));
  const blocked = authority.reserve(fixedRequest(1, { category: 'review', channel: 'review' }));
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.code, 'budget_exceeded');
});

test('measured, estimated, included, unpriced and unknown labels stay distinct in usage entries and totals', () => {
  const { authority } = authorityAt();
  accountBudget(authority, { dailyMinor: 1000 });
  const one = authority.reserve(fixedRequest(100));
  const two = authority.reserve(fixedRequest(100));
  const three = authority.reserve(fixedRequest(100));
  authority.reconcile(one.reservationId, { kind: 'measured', amountMinor: 40 });
  authority.reconcile(two.reservationId, { kind: 'estimated', amountMinor: 30 });
  authority.reconcile(three.reservationId, { kind: 'included', amountMinor: 0 });

  const snap = authority.snapshot();
  assert.equal(snap.complete, true);
  assert.deepEqual(
    Object.keys(snap.totals.byLabel).sort(),
    [...SPENDING_USAGE_KINDS].sort(),
  );
  assert.equal(snap.totals.byLabel.measured.count, 1);
  assert.equal(snap.totals.byLabel.measured.amountMinor, 40);
  assert.equal(snap.totals.byLabel.estimated.count, 1);
  assert.equal(snap.totals.byLabel.estimated.amountMinor, 30);
  assert.equal(snap.totals.byLabel.included.count, 1);
  assert.equal(snap.totals.byLabel.included.amountMinor, 0);
  assert.equal(snap.totals.byLabel.unpriced.amountMinor, null);
  assert.equal(snap.totals.byLabel.unknown.amountMinor, null);
  assert.equal(snap.totals.measuredMinor, 40);
  assert.equal(snap.totals.estimatedMinor, 30);
  assert.equal(snap.totals.includedMinor, 0);
  assert.equal(snap.totals.amountMinor, 70);
  const entries = authority.usageEntries();
  const labels = new Map(entries.map((entry) => [entry.id, entry.label]));
  assert.equal(labels.get(entries.find((entry) => entry.kind === 'measured').id), 'measured');
  assert.deepEqual(
    [...new Set(labels.values())].sort(),
    ['estimated', 'included', 'measured'],
  );
});

test('unattended profiles start at zero additional paid spend, fail closed, and release unused headroom on reconcile', () => {
  const { authority } = authorityAt();
  accountBudget(authority, { dailyMinor: 1000 });
  const defaults = authority.listUnattendedProfiles();
  assert.equal(defaults.find((profile) => profile.id === 'default').additionalPaidLimitMinor, 0);

  const implicit = authority.reserve(fixedRequest(100, { unattended: true }));
  assert.equal(implicit.allowed, false);
  assert.equal(implicit.code, SPENDING_DENIAL_CODES.unattendedAdditionalPaidDisabled);
  const made = authority.setUnattendedProfile('night-new', {});
  assert.equal(made.additionalPaidLimitMinor, 0);
  const disabled = authority.reserve(fixedRequest(100, { unattended: true, profileId: 'night-new' }));
  assert.equal(disabled.allowed, false);
  assert.equal(disabled.code, SPENDING_DENIAL_CODES.unattendedAdditionalPaidDisabled);

  authority.setUnattendedProfile('night-new', { additionalPaidLimitMinor: 200 });
  const allowed = authority.reserve(fixedRequest(100, { unattended: true, profileId: 'night-new' }));
  assert.equal(allowed.allowed, true);
  const rec = measured(authority, allowed.reservationId, 60);
  assert.equal(rec.reconciled, true);
  let snap = authority.snapshot();
  const profile = snap.profiles.find((entry) => entry.id === 'night-new');
  assert.equal(profile.committedMinor, 60);
  assert.equal(profile.remainingMinor, 140);
  const tooMuch = authority.reserve(fixedRequest(141, { unattended: true, profileId: 'night-new' }));
  assert.equal(tooMuch.allowed, false);
  assert.equal(tooMuch.code, SPENDING_DENIAL_CODES.unattendedPaidBudgetExceeded);
  const fits = authority.reserve(fixedRequest(140, { unattended: true, profileId: 'night-new' }));
  assert.equal(fits.allowed, true);
  snap = authority.snapshot();
  assert.equal(snap.profiles.find((entry) => entry.id === 'night-new').committedMinor, 200);
});

test('paid-API billing permission expires and can be revoked immediately', () => {
  const { authority, clock } = authorityAt();
  accountBudget(authority, { dailyMinor: 1000 });
  const permission = authority.grantBillingPermission({
    scope: { accountId: 'acct-1' }, expiresAt: T0 + 10 * MIN, grantedBy: 'owner',
  });
  const allowed = authority.reserve(fixedRequest(100, { usesPaidApi: true }));
  assert.equal(allowed.allowed, true);
  measured(authority, allowed.reservationId, 100);

  clock.value = T0 + 10 * MIN;
  const expired = authority.reserve(fixedRequest(100, { usesPaidApi: true }));
  assert.equal(expired.allowed, false);
  assert.equal(expired.code, SPENDING_DENIAL_CODES.paidApiPermissionRequired);

  const second = authority.grantBillingPermission({
    scope: { accountId: 'acct-1' }, expiresAt: T0 + 30 * MIN, grantedBy: 'owner',
  });
  const allowedAgain = authority.reserve(fixedRequest(100, { usesPaidApi: true }));
  assert.equal(allowedAgain.allowed, true);
  measured(authority, allowedAgain.reservationId, 100);
  const revoked = authority.revokeBillingPermission(second.id);
  assert.equal(revoked.id, second.id);
  assert.notEqual(revoked.revokedAt, null);
  const blocked = authority.reserve(fixedRequest(100, { usesPaidApi: true }));
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.code, SPENDING_DENIAL_CODES.paidApiPermissionRequired);
  assert.notEqual(permission.id, second.id);
});

test('serialize/restore is deterministic, retains outstanding calls/idempotency/receipts, and rejects tampering', () => {
  const { authority, clock } = authorityAt();
  accountBudget(authority, { dailyMinor: 1000, dailyTokens: 1000, dailyTimeMs: 1000 });
  authority.setBudget({ path: { accountId: 'acct-1', workspaceId: 'ws-1' }, dailyMinor: 800 });
  authority.setSubscription({ id: 'sub', scope: { accountId: 'acct-1' }, status: 'active', includedAllowanceMinor: 500 });
  authority.grantBillingPermission({ scope: { accountId: 'acct-1' }, expiresAt: T0 + 100_000, grantedBy: 'owner' });

  const first = authority.reserve(fixedRequest(400, { call: { operationId: 'durable-1', attempt: 1, channel: 'night_shift' } }));
  authority.reconcile(first.reservationId, { kind: 'measured', amountMinor: 250 }, { receipt: { providerReceiptId: 'r-1' } });
  const outstanding = authority.reserve(fixedRequest(150, {
    call: { operationId: 'durable-2', attempt: 1, channel: 'scheduler' },
    estimatedMaxTokens: 10, estimatedMaxTimeMs: 20,
  }));
  const serialized = authority.serialize();
  assert.equal(serialized, authority.serialize());
  assert.equal(JSON.parse(serialized).schema, SPENDING_AUTHORITY_SCHEMA);

  const restored = SpendingAuthority.restore(serialized, { clock: () => clock.value });
  assert.equal(restored.serialize(), serialized);
  assert.deepEqual(restored.snapshot(), authority.snapshot());
  assert.equal(restored.listReceipts().length, 1);

  const replay = restored.reserve(fixedRequest(150, {
    call: { operationId: 'durable-2', attempt: 1, channel: 'scheduler' },
    estimatedMaxTokens: 10, estimatedMaxTimeMs: 20,
  }));
  assert.equal(replay.duplicate, true);
  assert.equal(replay.reservationId, outstanding.reservationId);
  assert.equal(replay.shouldDispatch, false);

  const rec = restored.reconcile(outstanding.reservationId, {
    kind: 'measured', amountMinor: 100, tokens: 5, timeMs: 10,
  });
  assert.equal(rec.reconciled, true);
  assert.equal(rec.receipt.amountMinor, 100);
  assert.equal(restored.listReceipts().length, 2);

  // A second authority with the same inputs/history serializes identically.
  const twin = authorityAt().authority;
  accountBudget(twin, { dailyMinor: 1000, dailyTokens: 1000, dailyTimeMs: 1000 });
  twin.setBudget({ path: { accountId: 'acct-1', workspaceId: 'ws-1' }, dailyMinor: 800 });
  twin.setSubscription({ id: 'sub', scope: { accountId: 'acct-1' }, status: 'active', includedAllowanceMinor: 500 });
  twin.grantBillingPermission({ scope: { accountId: 'acct-1' }, expiresAt: T0 + 100_000, grantedBy: 'owner' });
  const twinFirst = twin.reserve(fixedRequest(400, { call: { operationId: 'durable-1', attempt: 1, channel: 'night_shift' } }));
  twin.reconcile(twinFirst.reservationId, { kind: 'measured', amountMinor: 250 }, { receipt: { providerReceiptId: 'r-1' } });
  twin.reserve(fixedRequest(150, {
    call: { operationId: 'durable-2', attempt: 1, channel: 'scheduler' },
    estimatedMaxTokens: 10, estimatedMaxTimeMs: 20,
  }));
  assert.equal(twin.serialize(), serialized);

  const tampered = authority.exportState();
  tampered.budgets[0].dailyMinor += 1;
  assert.throws(() => SpendingAuthority.restore(tampered, { clock: () => clock.value }), errorCode('spending/invalid-state'));
  assert.throws(() => SpendingAuthority.restore('{not json', { clock: () => clock.value }), errorCode('spending/invalid-state'));
  const badSchema = authority.exportState();
  badSchema.schema = 'shall.spendingAuthority.state.v999';
  assert.throws(() => SpendingAuthority.restore(badSchema, { clock: () => clock.value }), errorCode('spending/invalid-state'));
});

test('injected idFactory controls public ids; a clock is mandatory; the module source stays pure', () => {
  const { authority } = authorityAt();
  assert.equal(authority.currency, 'USD');
  assert.equal(authority.stateSchema, SPENDING_AUTHORITY_SCHEMA);
  assert.throws(() => new SpendingAuthority(), errorCode('spending/invalid-argument'));
  assert.throws(() => createSpendingAuthority({}), errorCode('spending/invalid-argument'));

  const seen = [];
  const clock = { value: T0 };
  const custom = new SpendingAuthority({
    clock: () => clock.value,
    idFactory: (kind, sequence) => {
      seen.push([kind, sequence]);
      return `custom-${kind}-${sequence}`;
    },
  });
  const budget = custom.setBudget({ path: { accountId: 'acct-1' }, dailyMinor: 1000 });
  const subscription = custom.setSubscription({ scope: { accountId: 'acct-1' } });
  const hold = custom.reserve(fixedRequest(100));
  const rec = measured(custom, hold.reservationId, 100);
  assert.equal(budget.id, 'custom-budget-1');
  assert.equal(subscription.id, 'custom-subscription-1');
  assert.equal(rec.receipt.id, 'custom-receipt-1');
  assert.deepEqual(seen, [['budget', 1], ['subscription', 1], ['receipt', 1]]);
  assert.equal(custom.snapshot().operations.receiptCount, 1);

  const source = readFileSync(new URL('../src/spendingAuthority.js', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /from\s+['"]node:/);
  assert.doesNotMatch(source, /\bDate\.now\s*\(/);
  assert.doesNotMatch(source, /\bMath\.random\s*\(/);
  assert.doesNotMatch(source, /\b(?:fetch|setTimeout|setInterval)\s*\(/);
  assert.doesNotMatch(source, /\bprocess\./);
  assert.match(source, /import\s*\{[\s\S]*?\}\s*from\s+['"]\.\/budgetLedger\.js['"]/);
  assert.equal(SPENDING_DECISION_SCHEMA, 'shall.spendingAuthority.decision.v1');
  assert.equal(SPENDING_RECEIPT_SCHEMA, 'shall.spendingAuthority.receipt.v1');
  assert.deepEqual(SPENDING_SCOPE_KEYS, ['accountId', 'workspaceId', 'projectId', 'teamId', 'providerId', 'taskId', 'overnightSessionId']);
  assert.equal(SPENDING_SCOPE_KEYS.length, SPENDING_SCOPE_TYPES.length);
  assert.ok(SPENDING_CATEGORIES.includes('retry'));
  assert.ok(SPENDING_CATEGORIES.includes('review'));
  assert.ok(SPENDING_CATEGORIES.includes('media_generation'));
  assert.ok(SPENDING_CATEGORIES.includes('tool_fee'));
  assert.ok(SPENDING_CALL_CHANNELS.includes('plugin'));
  assert.ok(SPENDING_SUBSCRIPTION_STATUSES.includes('expired'));
});
