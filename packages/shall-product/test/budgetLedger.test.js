import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  BudgetLedger,
  BudgetLedgerError,
  createBudgetLedger,
  BUDGET_DENIAL_CODES,
  BUDGET_LEDGER_SCHEMA,
  BUDGET_LEDGER_SNAPSHOT_SCHEMA,
  BUDGET_PAID_API_FALLBACK,
  BUDGET_SCOPE_TYPES,
  BUDGET_USAGE_CATEGORIES,
  BUDGET_USAGE_KINDS,
  currencyMinorDigits,
  localBudgetWindowKeys,
  majorToMinor,
  minorToMajor,
} from '../src/budgetLedger.js';

const T0 = Date.parse('2026-12-22T09:00:00.000Z');
const ACCOUNT = Object.freeze({ accountId: 'acct-1' });

function ledgerAt(now = T0, options = {}) {
  const clock = { value: now };
  const ledger = new BudgetLedger({ clock: () => clock.value, ...options });
  return { ledger, clock };
}

function fixed(amountMinor, extra = {}) {
  return { pricing: 'fixed', estimatedMaxMinor: amountMinor, ...extra };
}

function errorCode(code) {
  return (error) => {
    assert.ok(error instanceof BudgetLedgerError, `expected BudgetLedgerError, got ${error?.name}: ${error?.message}`);
    assert.equal(error.code, code);
    return true;
  };
}

function dailyLimit(ledger, overrides = {}) {
  return ledger.setLimit({ scope: 'account', scopeId: 'acct-1', dailyMinor: 1000, ...overrides });
}

test('scope hierarchy: account, workspace, project, team, provider, task and overnight_session all bind and the deepest exhausted scope blocks', () => {
  const { ledger } = ledgerAt(T0);
  const limits = [
    ['account', 'acct-1', 1000],
    ['workspace', 'ws-1', 500],
    ['project', 'proj-1', 300],
    ['team', 'team-1', 200],
    ['provider', 'prov-1', 100],
    ['task', 'task-1', 60],
    ['overnight_session', 'night-1', 50],
  ];
  const limitIds = {};
  for (const [scope, scopeId, dailyMinor] of limits) {
    limitIds[scope] = ledger.setLimit({ scope, scopeId, dailyMinor }).id;
  }
  assert.equal(ledger.revision, 7);
  const before = ledger.revision;

  const SCOPE = {
    accountId: 'acct-1',
    workspaceId: 'ws-1',
    projectId: 'proj-1',
    teamId: 'team-1',
    providerId: 'prov-1',
    taskId: 'task-1',
    overnightSessionId: 'night-1',
  };

  const first = ledger.reserve({ scope: SCOPE, category: 'prompt', ...fixed(25) });
  assert.equal(first.allowed, true);
  assert.equal(first.code, 'reserved');
  assert.equal(first.reservation.reserved.amountMinor, 25);
  assert.equal(first.checks.length, 7);
  assert.deepEqual([...new Set(first.checks.map((check) => check.scope))].sort(), [...BUDGET_SCOPE_TYPES].sort());
  assert.equal(ledger.revision, before + 1);

  const blockedOvernight = ledger.check({ scope: SCOPE, ...fixed(30) });
  assert.equal(blockedOvernight.allowed, false);
  assert.equal(blockedOvernight.code, BUDGET_DENIAL_CODES.budgetExceeded);
  assert.equal(blockedOvernight.blockedBy.scope, 'overnight_session');
  assert.equal(blockedOvernight.blockedBy.limitId, limitIds.overnight_session);
  assert.equal(blockedOvernight.blockedBy.projected, 55);
  assert.equal(blockedOvernight.blockedBy.effectiveLimit, 50);
  assert.equal(blockedOvernight.failedChecks.length, 1);

  // Missing identifiers mean that scope's limit does not apply.
  const { overnightSessionId, ...withoutOvernight } = SCOPE;
  const blockedTask = ledger.check({ scope: withoutOvernight, ...fixed(40) });
  assert.equal(blockedTask.allowed, false);
  assert.equal(blockedTask.blockedBy.scope, 'task');
  assert.equal(blockedTask.blockedBy.projected, 65);
  assert.equal(blockedTask.checks.some((check) => check.scope === 'overnight_session'), false);
  assert.equal(blockedTask.checks.length, 6);

  const { taskId, ...withoutTask } = withoutOvernight;
  const blockedProvider = ledger.check({ scope: withoutTask, ...fixed(80) });
  assert.equal(blockedProvider.blockedBy.scope, 'provider');
  assert.equal(blockedProvider.blockedBy.projected, 105);

  const { providerId, ...withoutProvider } = withoutTask;
  const blockedTeam = ledger.check({ scope: withoutProvider, ...fixed(180) });
  assert.equal(blockedTeam.blockedBy.scope, 'team');
  assert.equal(blockedTeam.blockedBy.projected, 205);

  const { teamId, ...withoutTeam } = withoutProvider;
  const blockedProject = ledger.check({ scope: withoutTeam, ...fixed(280) });
  assert.equal(blockedProject.blockedBy.scope, 'project');
  assert.equal(blockedProject.blockedBy.projected, 305);

  const { projectId, ...withoutProject } = withoutTeam;
  const blockedWorkspace = ledger.check({ scope: withoutProject, ...fixed(480) });
  assert.equal(blockedWorkspace.blockedBy.scope, 'workspace');
  assert.equal(blockedWorkspace.blockedBy.projected, 505);

  const { workspaceId, ...withoutWorkspace } = withoutProject;
  const blockedAccount = ledger.check({ scope: withoutWorkspace, ...fixed(980) });
  assert.equal(blockedAccount.blockedBy.scope, 'account');
  assert.equal(blockedAccount.blockedBy.projected, 1005);

  // Exact fit is allowed: 25 used + 25 requested = overnight cap 50.
  const exact = ledger.check({ scope: SCOPE, ...fixed(25) });
  assert.equal(exact.allowed, true);

  // check() is a pure preflight and never commits or increments the revision.
  assert.equal(ledger.revision, before + 1);
  assert.equal(ledger.snapshot().outstanding.count, 1);

  // Unknown scope keys are rejected instead of silently ignored.
  assert.throws(() => ledger.check({ scope: { ...SCOPE, universeId: 'u' }, ...fixed(1) }), errorCode('budget/invalid-request'));
});

test('daily and monthly hard limits reset at local midnight/month start in the configured reset timezone', () => {
  // 2026-03-10T19:50Z = 2026-03-10 23:50 Asia/Dubai.
  // The ledger-wide timezone is UTC; the limit's resetTimezone is what controls its windows.
  const { ledger, clock } = ledgerAt(Date.parse('2026-03-10T19:50:00Z'));
  ledger.setLimit({ scope: 'account', scopeId: 'acct-1', dailyMinor: 500, monthlyMinor: 800, resetTimezone: 'Asia/Dubai' });

  const first = ledger.reserve({ scope: ACCOUNT, ...fixed(500) });
  assert.equal(first.allowed, true);
  assert.equal(ledger.reconcile(first.reservationId, { amountMinor: 500 }).reconciled, true);
  assert.equal(ledger.reserve({ scope: ACCOUNT, ...fixed(1) }).blockedBy.metric, 'dailyMinor');

  clock.value = Date.parse('2026-03-10T20:10:00Z'); // 2026-03-11 00:10 Asia/Dubai
  assert.equal(localBudgetWindowKeys(clock.value, 'Asia/Dubai').day, '2026-03-11');
  assert.equal(localBudgetWindowKeys(clock.value, 'UTC').day, '2026-03-10');
  let snapshot = ledger.snapshot();
  let account = snapshot.scopes.find((entry) => entry.scope === 'account');
  let limit = account.limits[0];
  assert.equal(limit.day, '2026-03-11');
  assert.equal(limit.resetTimezone, 'Asia/Dubai');
  assert.equal(snapshot.timezone, 'UTC');
  assert.equal(limit.daily.amountMinor.used, 0);
  assert.equal(limit.monthly.amountMinor.used, 500);
  assert.equal(account.state, 'ok');

  const secondDay = ledger.reserve({ scope: ACCOUNT, ...fixed(300) });
  assert.equal(secondDay.allowed, true);
  assert.equal(ledger.reconcile(secondDay.reservationId, { amountMinor: 300 }).reconciled, true);
  const blockedMonthly = ledger.reserve({ scope: ACCOUNT, ...fixed(1) });
  assert.equal(blockedMonthly.allowed, false);
  assert.equal(blockedMonthly.blockedBy.metric, 'monthlyMinor');
  assert.equal(blockedMonthly.blockedBy.projected, 801);

  clock.value = Date.parse('2026-03-31T20:05:00Z'); // 2026-04-01 00:05 Asia/Dubai
  assert.equal(localBudgetWindowKeys(clock.value, 'Asia/Dubai').month, '2026-04');
  snapshot = ledger.snapshot();
  limit = snapshot.scopes.find((entry) => entry.scope === 'account').limits[0];
  assert.equal(limit.month, '2026-04');
  assert.equal(limit.monthly.amountMinor.used, 0);
  assert.equal(limit.daily.amountMinor.used, 0);
  const newMonth = ledger.reserve({ scope: ACCOUNT, ...fixed(500) });
  assert.equal(newMonth.allowed, true);

  // An outstanding hold carries into the new window until it is settled/released.
  const carryEnv = ledgerAt(T0);
  const carry = carryEnv.ledger;
  carry.setLimit({ scope: 'account', scopeId: 'acct-1', dailyMinor: 100 });
  assert.equal(carry.reserve({ scope: ACCOUNT, ...fixed(50) }).allowed, true);
  carryEnv.clock.value = Date.parse('2026-03-11T00:10:00Z');
  const carried = carry.check({ scope: ACCOUNT, ...fixed(60) });
  assert.equal(carried.allowed, false);
  assert.equal(carried.blockedBy.metric, 'dailyMinor');
  assert.equal(carried.blockedBy.outstanding, 50);
});

test('DST boundary: a local day is defined by the timezone, not a fixed 24h slice', () => {
  const { ledger, clock } = ledgerAt(Date.parse('2026-03-08T04:59:00Z'), { timezone: 'America/New_York' });
  ledger.setLimit({ scope: 'account', scopeId: 'acct-1', dailyMinor: 100, resetTimezone: 'America/New_York' });
  assert.equal(localBudgetWindowKeys(clock.value, 'America/New_York').day, '2026-03-07');

  const first = ledger.reserve({ scope: ACCOUNT, ...fixed(100) });
  assert.equal(first.allowed, true);
  assert.equal(ledger.reconcile(first.reservationId, { amountMinor: 100 }).reconciled, true);
  assert.equal(ledger.reserve({ scope: ACCOUNT, ...fixed(1) }).allowed, false);

  clock.value = Date.parse('2026-03-08T05:01:00Z'); // 00:01 EST, still 2026-03-08 local
  assert.equal(localBudgetWindowKeys(clock.value, 'America/New_York').day, '2026-03-08');
  const afterMidnight = ledger.reserve({ scope: ACCOUNT, ...fixed(100) });
  assert.equal(afterMidnight.allowed, true);
  assert.equal(ledger.reconcile(afterMidnight.reservationId, { amountMinor: 100 }).reconciled, true);
  assert.equal(ledger.reserve({ scope: ACCOUNT, ...fixed(1) }).allowed, false);

  clock.value = Date.parse('2026-03-09T03:59:00Z'); // 23:59 EDT, still 2026-03-08 local (a 23-hour day)
  assert.equal(localBudgetWindowKeys(clock.value, 'America/New_York').day, '2026-03-08');
  assert.equal(ledger.reserve({ scope: ACCOUNT, ...fixed(1) }).allowed, false);
  assert.equal(ledger.snapshot().scopes[0].limits[0].day, '2026-03-08');

  clock.value = Date.parse('2026-03-09T04:01:00Z'); // 00:01 EDT, 2026-03-09 local
  assert.equal(localBudgetWindowKeys(clock.value, 'America/New_York').day, '2026-03-09');
  assert.equal(ledger.snapshot().scopes[0].limits[0].day, '2026-03-09');
  assert.equal(ledger.reserve({ scope: ACCOUNT, ...fixed(100) }).allowed, true);
});

test('soft warnings fire at the configured ratio but never block; snapshot marks warning then exhausted', () => {
  const { ledger } = ledgerAt(T0);
  dailyLimit(ledger, { dailyMinor: 1000, softWarnRatio: 0.8 });

  const quiet = ledger.reserve({ scope: ACCOUNT, ...fixed(700) });
  assert.equal(quiet.allowed, true);
  assert.equal(quiet.warnings.length, 0);

  const warned = ledger.reserve({ scope: ACCOUNT, ...fixed(100) });
  assert.equal(warned.allowed, true);
  assert.equal(warned.warnings.length, 1);
  const warning = warned.warnings[0];
  assert.equal(warning.code, 'soft_limit_warning');
  assert.equal(warning.metric, 'dailyMinor');
  assert.equal(warning.scope, 'account');
  assert.equal(warning.projected, 800);
  assert.equal(warning.effectiveLimit, 1000);
  assert.equal(warning.limit, 1000);
  assert.equal(warning.ratio, 0.8);
  assert.equal(warning.threshold, 0.8);
  assert.equal(warned.checks.find((check) => check.metric === 'dailyMinor').warning, true);

  let snapshot = ledger.snapshot();
  let account = snapshot.scopes.find((scope) => scope.scope === 'account');
  let limit = account.limits[0];
  assert.equal(limit.daily.amountMinor.committed, 800);
  assert.equal(limit.daily.amountMinor.remaining, 200);
  assert.equal(limit.daily.amountMinor.warning, true);
  assert.equal(limit.state, 'warning');
  assert.equal(account.state, 'warning');

  const reconciled = ledger.reconcile(quiet.reservationId, { amountMinor: 700 });
  assert.equal(reconciled.reconciled, true);
  snapshot = ledger.snapshot();
  limit = snapshot.scopes.find((scope) => scope.scope === 'account').limits[0];
  assert.equal(limit.daily.amountMinor.used, 700);
  assert.equal(limit.daily.amountMinor.outstanding, 100);
  assert.equal(limit.daily.amountMinor.committed, 800);
  assert.equal(limit.daily.amountMinor.warning, true);
  assert.equal(limit.state, 'warning');

  const filling = ledger.reserve({ scope: ACCOUNT, ...fixed(200) });
  assert.equal(filling.allowed, true);
  assert.equal(filling.warnings.length, 1);
  assert.equal(filling.warnings[0].projected, 1000);
  assert.equal(filling.warnings[0].ratio, 1);
  snapshot = ledger.snapshot();
  limit = snapshot.scopes.find((scope) => scope.scope === 'account').limits[0];
  assert.equal(limit.daily.amountMinor.remaining, 0);
  assert.equal(limit.daily.amountMinor.exhausted, true);
  assert.equal(limit.state, 'exhausted');
  assert.equal(snapshot.scopes.find((scope) => scope.scope === 'account').state, 'exhausted');

  const overCap = ledger.reserve({ scope: ACCOUNT, ...fixed(1) });
  assert.equal(overCap.allowed, false);
  assert.equal(overCap.blockedBy.metric, 'dailyMinor');
  assert.equal(overCap.blockedBy.projected, 1001);

  // At exact cap no additional paid amount fits, but a zero-cost request adds nothing.
  const zeroCost = ledger.reserve({ scope: ACCOUNT, ...fixed(0), category: 'other' });
  assert.equal(zeroCost.allowed, true);
  assert.equal(zeroCost.reservation.reserved.amountMinor, 0);
  assert.equal(ledger.releaseReservation(zeroCost.reservationId).released, true);
});

test('reserved headroom reduces the effective cap for money, tokens and time', () => {
  const { ledger } = ledgerAt(T0);
  ledger.setLimit({
    scope: 'account', scopeId: 'acct-1',
    dailyMinor: 1000, monthlyMinor: 2000, reservedHeadroomMinor: 200,
    dailyTokens: 5000, reservedHeadroomTokens: 500,
    dailyTimeMs: 60000, reservedHeadroomTimeMs: 10000,
    softWarnRatio: 1,
  });

  const ok = ledger.reserve({ scope: ACCOUNT, ...fixed(800), estimatedMaxTokens: 0, estimatedMaxTimeMs: 0 });
  assert.equal(ok.allowed, true);
  const daily = ok.checks.find((check) => check.metric === 'dailyMinor');
  assert.equal(daily.effectiveLimit, 800);
  assert.equal(daily.headroom, 200);
  assert.equal(daily.projected, 800);
  const overMoney = ledger.reserve({ scope: ACCOUNT, ...fixed(1) });
  assert.equal(overMoney.allowed, false);
  assert.equal(overMoney.blockedBy.metric, 'dailyMinor');
  assert.equal(overMoney.blockedBy.effectiveLimit, 800);
  assert.equal(overMoney.blockedBy.projected, 801);

  const tokens = ledger.reserve({ scope: ACCOUNT, ...fixed(0), estimatedMaxTokens: 4500 });
  assert.equal(tokens.allowed, true);
  assert.equal(tokens.checks.find((check) => check.metric === 'dailyTokens').effectiveLimit, 4500);
  const overTokens = ledger.reserve({ scope: ACCOUNT, ...fixed(0), estimatedMaxTokens: 1 });
  assert.equal(overTokens.allowed, false);
  assert.equal(overTokens.blockedBy.metric, 'dailyTokens');

  const time = ledger.reserve({ scope: ACCOUNT, ...fixed(0), estimatedMaxTimeMs: 50000 });
  assert.equal(time.allowed, true);
  const overTime = ledger.reserve({ scope: ACCOUNT, ...fixed(0), estimatedMaxTimeMs: 1 });
  assert.equal(overTime.allowed, false);
  assert.equal(overTime.blockedBy.metric, 'dailyTimeMs');

  // Snapshot reflects the same effective caps.
  const limit = ledger.snapshot().scopes.find((scope) => scope.scope === 'account').limits[0];
  assert.equal(limit.daily.amountMinor.effectiveLimit, 800);
  assert.equal(limit.daily.amountMinor.limit, 1000);
  assert.equal(limit.daily.amountMinor.headroom, 200);

  assert.throws(() => ledger.setLimit({ scope: 'account', scopeId: 'acct-1', dailyMinor: 100, reservedHeadroomMinor: 101 }), errorCode('budget/invalid-limit'));
  assert.throws(() => ledger.setLimit({ scope: 'account', scopeId: 'acct-1', reservedHeadroomMinor: 5 }), errorCode('budget/invalid-limit'));
  assert.throws(() => ledger.setLimit({ scope: 'account', scopeId: 'acct-1', dailyTokens: 100, reservedHeadroomTimeMs: 1 }), errorCode('budget/invalid-limit'));
});

test('token and time limits cover daily/monthly windows, reconcile releases unused tokens/time, and token overrun is explicit', () => {
  const { ledger } = ledgerAt(T0);
  ledger.setLimit({
    scope: 'account', scopeId: 'acct-1',
    dailyTokens: 1000, monthlyTokens: 1500,
    dailyTimeMs: 60000, monthlyTimeMs: 120000,
  });
  const tokensRequest = (tokens, timeMs = 0) => ({
    scope: ACCOUNT, pricing: 'fixed', estimatedMaxMinor: 0, estimatedMaxTokens: tokens, estimatedMaxTimeMs: timeMs,
  });

  const a = ledger.reserve(tokensRequest(600, 30000));
  assert.equal(a.allowed, true);
  const b = ledger.reserve(tokensRequest(500));
  assert.equal(b.allowed, false);
  assert.equal(b.blockedBy.metric, 'dailyTokens');
  assert.equal(b.blockedBy.projected, 1100);

  const c = ledger.reserve(tokensRequest(400, 25000));
  assert.equal(c.allowed, true);
  const d = ledger.reserve(tokensRequest(1));
  assert.equal(d.allowed, false);
  assert.equal(d.blockedBy.metric, 'dailyTokens');
  assert.equal(d.blockedBy.projected, 1001);

  const e = ledger.reserve(tokensRequest(0, 10000));
  assert.equal(e.allowed, false);
  assert.equal(e.blockedBy.metric, 'dailyTimeMs');
  assert.equal(e.blockedBy.projected, 65000);

  const reconciled = ledger.reconcile(a.reservationId, { amountMinor: 0, tokens: 500, timeMs: 20000 });
  assert.equal(reconciled.reconciled, true);
  assert.equal(reconciled.released.tokens, 100);
  assert.equal(reconciled.released.timeMs, 10000);
  assert.equal(reconciled.actual.tokens, 500);

  const justTooMany = ledger.reserve(tokensRequest(101));
  assert.equal(justTooMany.allowed, false);
  assert.equal(justTooMany.blockedBy.metric, 'dailyTokens');
  assert.equal(justTooMany.blockedBy.projected, 1001);
  const g = ledger.reserve(tokensRequest(100));
  assert.equal(g.allowed, true);

  // Actual tokens above the reserved maximum: reject without acknowledgement, record truth with it.
  const rejected = ledger.reconcile(c.reservationId, { amountMinor: 0, tokens: 450, timeMs: 25000 });
  assert.equal(rejected.reconciled, false);
  assert.equal(rejected.code, 'actual_exceeds_reservation');
  assert.equal(rejected.overrun.tokens, 50);
  assert.equal(rejected.overrun.amountMinor, 0);

  const accepted = ledger.reconcile(c.reservationId, { amountMinor: 0, tokens: 450, timeMs: 25000 }, { allowOverrun: true });
  assert.equal(accepted.reconciled, true);
  assert.equal(accepted.overrun.tokens, 50);
  assert.equal(accepted.overrunApproved, true);
  assert.equal(accepted.capBreached, true);
  assert.equal(accepted.stopDispatch, true);
  assert.equal(accepted.limitCapBreached, true);

  const snapshot = ledger.snapshot();
  const limit = snapshot.scopes.find((scope) => scope.scope === 'account').limits[0];
  assert.equal(limit.daily.tokens.used, 950); // 500 measured + 450 measured actual
  assert.equal(limit.daily.tokens.outstanding, 100); // g
  assert.equal(limit.daily.tokens.committed, 1050);
  assert.equal(limit.daily.tokens.overrun, true);
  assert.equal(limit.state, 'overrun');
  assert.equal(snapshot.totals.tokens, 950);

  // A warning exists for tokens as well (own ledger, threshold 0.5).
  const warnLedger = ledgerAt(T0).ledger;
  warnLedger.setLimit({ scope: 'account', scopeId: 'acct-1', dailyTokens: 1000, softWarnRatio: 0.5 });
  const tokenWarn = warnLedger.reserve({ scope: ACCOUNT, pricing: 'fixed', estimatedMaxMinor: 0, estimatedMaxTokens: 600 });
  assert.equal(tokenWarn.allowed, true);
  assert.equal(tokenWarn.warnings.length, 1);
  assert.equal(tokenWarn.warnings[0].metric, 'dailyTokens');
  assert.equal(tokenWarn.warnings[0].ratio, 0.6);
  assert.equal(tokenWarn.warnings[0].threshold, 0.5);

  // Monthly token windows reset on the local month boundary as well.
  const monthly = ledgerAt(Date.parse('2026-03-31T19:50:00Z'));
  monthly.ledger.setLimit({ scope: 'account', scopeId: 'acct-1', dailyTokens: 5000, monthlyTokens: 1200, resetTimezone: 'Asia/Dubai' });
  const monthHold = monthly.ledger.reserve(tokensRequest(1000));
  assert.equal(monthHold.allowed, true);
  assert.equal(monthly.ledger.reconcile(monthHold.reservationId, { amountMinor: 0, tokens: 1000 }).reconciled, true);
  const beforeMonthReset = monthly.ledger.check(tokensRequest(300));
  assert.equal(beforeMonthReset.allowed, false);
  assert.equal(beforeMonthReset.blockedBy.metric, 'monthlyTokens');
  assert.equal(beforeMonthReset.blockedBy.projected, 1300);
  monthly.clock.value = Date.parse('2026-03-31T20:10:00Z'); // 2026-04-01 00:10 Asia/Dubai
  assert.equal(monthly.ledger.check(tokensRequest(300)).allowed, true);
});

test('atomic reserve: sequential calls, racing async callers and serialized callbacks never oversubscribe; check() is not a hold', async () => {
  {
    const { ledger } = ledgerAt(T0);
    dailyLimit(ledger, { dailyMinor: 100 });
    const request = { scope: ACCOUNT, ...fixed(100) };
    assert.equal(ledger.check(request).allowed, true);
    assert.equal(ledger.check(request).allowed, true);
    assert.equal(ledger.revision, 1);
    assert.equal(ledger.reserve(request).allowed, true);
    assert.equal(ledger.reserve(request).allowed, false);
    assert.equal(ledger.revision, 2);
    assert.equal(ledger.snapshot().outstanding.amountMinor, 100);
  }

  {
    // Same-state sequential calls: state returned by each reserve is the state the next call sees.
    const { ledger } = ledgerAt(T0);
    dailyLimit(ledger, { dailyMinor: 100 });
    const first = ledger.reserve({ scope: ACCOUNT, ...fixed(40) });
    const second = ledger.reserve({ scope: ACCOUNT, ...fixed(40) });
    const third = ledger.reserve({ scope: ACCOUNT, ...fixed(40) });
    const fourth = ledger.reserve({ scope: ACCOUNT, ...fixed(20) });
    const fifth = ledger.reserve({ scope: ACCOUNT, ...fixed(1) });
    assert.deepEqual([first, second, third, fourth, fifth].map((result) => result.allowed), [true, true, false, true, false]);
    assert.equal(ledger.snapshot().outstanding.amountMinor, 100);
    assert.ok(ledger.snapshot().outstanding.amountMinor <= 100);
    assert.equal(third.blockedBy.projected, 120);
  }

  {
    // Racing async callers: all await one microtask before calling the synchronous reserve.
    const { ledger } = ledgerAt(T0);
    dailyLimit(ledger, { dailyMinor: 100 });
    const results = await Promise.all(Array.from({ length: 8 }, async () => {
      await Promise.resolve();
      return ledger.reserve({ scope: ACCOUNT, ...fixed(30) });
    }));
    const allowed = results.filter((result) => result.allowed);
    assert.equal(allowed.length, 3);
    assert.equal(new Set(allowed.map((result) => result.reservationId)).size, 3);
    assert.equal(ledger.snapshot().outstanding.amountMinor, 90);
    assert.ok(ledger.snapshot().outstanding.amountMinor <= 100);
  }

  {
    // Serialized async callbacks (one promise chain, await inside the section).
    const { ledger } = ledgerAt(T0);
    dailyLimit(ledger, { dailyMinor: 100 });
    const results = await Promise.all(Array.from({ length: 6 }, () => ledger.runExclusive(async (exclusiveLedger) => {
      const result = exclusiveLedger.reserve({ scope: ACCOUNT, ...fixed(40) });
      await Promise.resolve();
      return result;
    })));
    assert.equal(results.filter((result) => result.allowed).length, 2);
    assert.equal(ledger.snapshot().outstanding.amountMinor, 80);
    assert.equal(ledger.revision, 3); // setLimit + 2 reservations
    // A throwing callback does not break the serialization chain for later callers.
    await assert.rejects(ledger.runExclusive(async () => { throw new Error('worker failed'); }), /worker failed/);
    const afterFailure = await ledger.runExclusive(async (exclusiveLedger) => exclusiveLedger.reserve({ scope: ACCOUNT, ...fixed(20) }));
    assert.equal(afterFailure.allowed, true);
    assert.equal(ledger.snapshot().outstanding.amountMinor, 100);
  }
});

test('reconcile: release unused hold, reject actual > reserve, and record explicit overrun against the cap', () => {
  const { ledger } = ledgerAt(T0);
  dailyLimit(ledger, { dailyMinor: 100 });

  const first = ledger.reserve({ scope: ACCOUNT, ...fixed(60) });
  assert.equal(first.allowed, true);
  const revisionBefore = ledger.revision;

  const rejected = ledger.reconcile(first.reservationId, { amountMinor: 70 });
  assert.equal(rejected.reconciled, false);
  assert.equal(rejected.code, 'actual_exceeds_reservation');
  assert.equal(rejected.overrun.amountMinor, 10);
  assert.equal(rejected.overrun.tokens, 0);
  assert.equal(ledger.revision, revisionBefore);
  assert.equal(ledger.snapshot().outstanding.amountMinor, 60);
  assert.equal(ledger.snapshot().totals.entryCount, 0);

  const settled = ledger.reconcile(first.reservationId, { amountMinor: 50 });
  assert.equal(settled.reconciled, true);
  assert.equal(settled.released.amountMinor, 10);
  assert.equal(settled.overrunApproved, false);
  assert.equal(settled.capBreached, false);
  assert.equal(settled.stopDispatch, false);
  assert.equal(settled.usageId, ledger.usageEntries()[0].id);
  let snapshot = ledger.snapshot();
  assert.equal(snapshot.totals.measuredMinor, 50);
  assert.equal(snapshot.outstanding.count, 0);
  const usageEntry = ledger.usageEntries()[0];
  assert.equal(usageEntry.reservationId, first.reservationId);
  assert.equal(usageEntry.kind, 'measured');
  assert.equal(usageEntry.amountMinor, 50);
  assert.equal(usageEntry.resolvesUsageId, undefined);

  // A reservation can only be settled or released once.
  assert.throws(() => ledger.reconcile(first.reservationId, { amountMinor: 50 }), errorCode('budget/reservation-not-outstanding'));
  assert.throws(() => ledger.releaseReservation(first.reservationId), errorCode('budget/reservation-not-outstanding'));

  const second = ledger.reserve({ scope: ACCOUNT, ...fixed(50) });
  assert.equal(second.allowed, true); // 50 used + 50 held = 100 exactly
  const overrun = ledger.reconcile(second.reservationId, { amountMinor: 70 }, { allowOverrun: true });
  assert.equal(overrun.reconciled, true);
  assert.equal(overrun.released.amountMinor, 0);
  assert.equal(overrun.overrun.amountMinor, 20);
  assert.equal(overrun.overrunApproved, true);
  assert.equal(overrun.capBreached, true);
  assert.equal(overrun.limitCapBreached, true);
  assert.equal(overrun.stopDispatch, true);
  assert.equal(overrun.actual.amountMinor, 70);

  snapshot = ledger.snapshot();
  const account = snapshot.scopes.find((scope) => scope.scope === 'account');
  const limit = account.limits[0];
  assert.equal(snapshot.totals.measuredMinor, 120);
  assert.equal(snapshot.outstanding.count, 0);
  assert.equal(limit.daily.amountMinor.used, 120);
  assert.equal(limit.daily.amountMinor.overrun, true);
  assert.equal(limit.daily.amountMinor.remaining, -20);
  assert.equal(limit.daily.amountMinor.ratio, 1.2);
  assert.equal(limit.state, 'overrun');
  assert.equal(account.state, 'overrun');

  const afterOverrun = ledger.reserve({ scope: ACCOUNT, ...fixed(0) });
  assert.equal(afterOverrun.allowed, false);
  assert.equal(afterOverrun.code, 'budget_exceeded');
  assert.equal(afterOverrun.blockedBy.projected, 120);

  assert.throws(() => ledger.reconcile(second.reservationId, { amountMinor: 1 }), errorCode('budget/reservation-not-outstanding'));
  assert.throws(() => ledger.reconcile('bgl-r-missing', { amountMinor: 1 }), errorCode('budget/unknown-reservation'));
  // Reconciliation timestamps cannot precede the reservation or run in the future.
  const fresh = ledgerAt(T0).ledger;
  dailyLimit(fresh, { dailyMinor: 100 });
  const third = fresh.reserve({ scope: ACCOUNT, ...fixed(10) });
  assert.throws(() => fresh.reconcile(third.reservationId, { amountMinor: 10 }, { at: T0 - 1 }), errorCode('budget/invalid-reconciliation'));
  assert.throws(() => fresh.reconcile(third.reservationId, { amountMinor: 10 }, { at: T0 + 1 }), errorCode('budget/invalid-reconciliation'));
  assert.throws(() => fresh.reconcile(third.reservationId, { amountMinor: 10, kind: 'included' }), errorCode('budget/invalid-reconciliation'));
  assert.throws(() => fresh.reconcile(third.reservationId, {}), errorCode('budget/invalid-reconciliation'));
});

test('reconcile can record estimated or included settlements', () => {
  const { ledger } = ledgerAt(T0);
  dailyLimit(ledger, { dailyMinor: 100 });
  const first = ledger.reserve({ scope: ACCOUNT, ...fixed(60) });
  const estimated = ledger.reconcile(first.reservationId, { amountMinor: 58 }, { kind: 'estimated' });
  assert.equal(estimated.reconciled, true);
  assert.equal(estimated.kind, 'estimated');
  assert.equal(ledger.usageEntries()[0].kind, 'estimated');
  assert.equal(ledger.snapshot().totals.estimatedMinor, 58);

  const includedHold = ledger.reserve({ scope: ACCOUNT, ...fixed(0), estimatedMaxTokens: 10 });
  assert.equal(includedHold.allowed, true);
  const included = ledger.reconcile(includedHold.reservationId, { amountMinor: 0, tokens: 8 }, { kind: 'included' });
  assert.equal(included.reconciled, true);
  assert.equal(included.released.tokens, 2);
  const entries = ledger.usageEntries();
  assert.equal(entries[1].kind, 'included');
  assert.equal(entries[1].amountMinor, 0);
  assert.equal(entries[1].tokens, 8);
  assert.equal(ledger.snapshot().totals.includedMinor, 0);
  assert.equal(ledger.snapshot().totals.tokens, 8);
});

test('releaseReservation returns the whole hold and never creates usage', () => {
  const { ledger } = ledgerAt(T0);
  dailyLimit(ledger, { dailyMinor: 100 });
  const held = ledger.reserve({ scope: ACCOUNT, ...fixed(80), estimatedMaxTokens: 5, estimatedMaxTimeMs: 7 });
  assert.equal(held.allowed, true);
  assert.equal(ledger.revision, 2);
  const released = ledger.releaseReservation(held.reservationId, { reason: 'dispatch never started' });
  assert.equal(released.released, true);
  assert.equal(released.code, 'released');
  assert.equal(released.releasedAmount.amountMinor, 80);
  assert.equal(released.releasedAmount.tokens, 5);
  assert.equal(released.releasedAmount.timeMs, 7);
  assert.equal(ledger.revision, 3);
  assert.equal(ledger.snapshot().totals.entryCount, 0);
  assert.equal(ledger.snapshot().outstanding.count, 0);
  assert.equal(ledger.listOutstandingReservations().length, 0);
  assert.equal(ledger.listReservations({ status: 'released' }).length, 1);
  assert.throws(() => ledger.releaseReservation(held.reservationId), errorCode('budget/reservation-not-outstanding'));
});

test('unknown usage is never zero, blocks paid reservations in overlapping scopes, and resolves by an appended entry', () => {
  const { ledger } = ledgerAt(T0);
  dailyLimit(ledger, { dailyMinor: 1000 });

  const unknown = ledger.recordUsage({ scope: ACCOUNT, kind: 'unknown', category: 'cloud_job', tokens: 7, timeMs: 100 });
  assert.equal(unknown.recorded, true);
  assert.equal(unknown.entry.amountMinor, null);
  assert.equal(Object.isFrozen(unknown.entry), true);

  let snapshot = ledger.snapshot();
  assert.equal(snapshot.complete, false);
  assert.equal(snapshot.totals.complete, false);
  assert.equal(snapshot.totals.unknownCount, 1);
  assert.equal(snapshot.totals.byKind.unknown.amountMinor, null);
  assert.equal(snapshot.totals.byKind.unknown.count, 1);
  assert.equal(snapshot.totals.unknownAmountMinor, null);
  assert.equal(snapshot.totals.amountMinor, 0);
  assert.equal(snapshot.totals.tokens, 7);
  const account = snapshot.scopes.find((scope) => scope.scope === 'account');
  assert.equal(account.state, 'unknown');
  assert.equal(account.unknownBlocked, true);
  assert.deepEqual(account.unknownUsageIds, [unknown.entry.id]);

  const blocked = ledger.reserve({ scope: { accountId: 'acct-1', workspaceId: 'ws-1' }, ...fixed(10) });
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.code, BUDGET_DENIAL_CODES.unresolvedUnknownCost);
  assert.deepEqual(blocked.unknownUsageIds, [unknown.entry.id]);

  // A different account does not overlap and is not blocked by this unknown entry.
  const other = ledger.reserve({ scope: { accountId: 'acct-2' }, ...fixed(10) });
  assert.equal(other.allowed, true);
  assert.equal(ledger.releaseReservation(other.reservationId).released, true);

  // Zero-cost dispatch remains possible (it adds no paid spend).
  const free = ledger.reserve({ scope: ACCOUNT, ...fixed(0) });
  assert.equal(free.allowed, true);
  assert.equal(ledger.releaseReservation(free.reservationId).released, true);

  assert.throws(() => ledger.recordUsage({ scope: ACCOUNT, kind: 'unknown', amountMinor: 0 }), errorCode('budget/unknown-cost-not-zero'));
  assert.throws(() => ledger.recordUsage({ scope: ACCOUNT, kind: 'unknown', amountMinor: 5 }), errorCode('budget/unknown-cost-not-zero'));
  assert.equal(ledger.usageEntries().length, 1);

  assert.throws(() => ledger.resolveUnknown(unknown.entry.id, { amountMinor: 1.5 }), errorCode('budget/invalid-reconciliation'));
  const resolved = ledger.resolveUnknown(unknown.entry.id, { amountMinor: 42, kind: 'measured' });
  assert.equal(resolved.resolved, true);
  assert.equal(resolved.usageId, unknown.entry.id);
  assert.equal(resolved.entry.amountMinor, 42);
  assert.equal(resolved.entry.resolvesUsageId, unknown.entry.id);
  assert.equal(resolved.entry.tokens, 0);
  assert.equal(resolved.entry.category, 'cloud_job');

  snapshot = ledger.snapshot();
  assert.equal(snapshot.complete, true);
  assert.equal(snapshot.totals.unknownCount, 0);
  assert.equal(snapshot.totals.unknownResolvedCount, 1);
  assert.equal(snapshot.totals.amountMinor, 42);
  assert.equal(snapshot.totals.tokens, 7);
  assert.equal(snapshot.totals.byKind.unknown.count, 1);
  assert.equal(snapshot.totals.byKind.unknown.amountMinor, null);

  const after = ledger.reserve({ scope: ACCOUNT, ...fixed(20) });
  assert.equal(after.allowed, true);
  assert.throws(() => ledger.resolveUnknown(unknown.entry.id, { amountMinor: 1 }), errorCode('budget/unknown-already-resolved'));
  assert.throws(() => ledger.resolveUnknown(after.reservationId, { amountMinor: 1 }), errorCode('budget/unknown-usage'));
});

test('default unattended profiles allow zero additional paid spend until configured; implicit profiles fail closed', () => {
  const { ledger } = ledgerAt(T0);
  dailyLimit(ledger, { dailyMinor: 1000 });
  const unattended = (amountMinor, extra = {}) => ({ scope: ACCOUNT, ...fixed(amountMinor), unattended: true, ...extra });

  const snapshotBefore = ledger.snapshot();
  const defaultProfile = snapshotBefore.profiles.find((profile) => profile.id === 'default');
  assert.ok(defaultProfile);
  assert.equal(defaultProfile.additionalPaidLimitMinor, 0);

  const deniedDefault = ledger.reserve(unattended(10));
  assert.equal(deniedDefault.allowed, false);
  assert.equal(deniedDefault.code, BUDGET_DENIAL_CODES.unattendedAdditionalPaidDisabled);
  assert.equal(deniedDefault.additionalPaidLimitMinor, 0);
  assert.equal(deniedDefault.profileId, 'default');
  assert.equal(deniedDefault.profileConfigured, true);

  // A new named profile starts at zero too; an unknown profile id is treated as zero (fail closed).
  assert.equal(ledger.setUnattendedProfile('night-1').additionalPaidLimitMinor, 0);
  assert.equal(ledger.reserve(unattended(1, { profileId: 'night-1' })).allowed, false);
  const unknownProfile = ledger.reserve(unattended(1, { profileId: 'never-configured' }));
  assert.equal(unknownProfile.allowed, false);
  assert.equal(unknownProfile.profileConfigured, false);
  assert.equal(unknownProfile.additionalPaidLimitMinor, 0);

  // Attended dispatch is unaffected by the unattended default.
  assert.equal(ledger.reserve({ scope: ACCOUNT, ...fixed(10) }).allowed, true);

  const configured = ledger.setUnattendedProfile('default', { additionalPaidLimitMinor: 100 });
  assert.equal(configured.additionalPaidLimitMinor, 100);
  const first = ledger.reserve(unattended(60));
  assert.equal(first.allowed, true);
  assert.equal(first.reservation.profileId, 'default');
  const blocked = ledger.reserve(unattended(50));
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.code, BUDGET_DENIAL_CODES.unattendedPaidBudgetExceeded);
  assert.equal(blocked.profileCommittedMinor, 60);
  assert.equal(blocked.additionalPaidLimitMinor, 100);
  assert.equal(blocked.requestedMinor, 50);
  const second = ledger.reserve(unattended(40));
  assert.equal(second.allowed, true); // profile commitment reaches 100 exactly

  // Reconciling unused budget re-opens headroom without a new configure call.
  const reconciled = ledger.reconcile(first.reservationId, { amountMinor: 30 });
  assert.equal(reconciled.reconciled, true);
  const afterRelease = ledger.reserve(unattended(30));
  assert.equal(afterRelease.allowed, true); // 30 used + 40 still held + 30 new = 100
  const profileSnapshot = ledger.snapshot().profiles.find((profile) => profile.id === 'default');
  assert.equal(profileSnapshot.additionalPaidLimitMinor, 100);
  assert.equal(profileSnapshot.committedMinor, 100);
  assert.equal(profileSnapshot.remainingMinor, 0);
});

test('variable and unknown pricing require a specific ceiling; unattended profiles still must be funded; fixed stays bounded', () => {
  {
    const { ledger } = ledgerAt(T0);
    dailyLimit(ledger, { dailyMinor: 1000 });
    const noCeiling = ledger.reserve({ scope: ACCOUNT, pricing: 'variable' });
    assert.equal(noCeiling.allowed, false);
    assert.equal(noCeiling.code, BUDGET_DENIAL_CODES.specificCeilingRequired);
    assert.equal(noCeiling.requiresCeiling, true);
    assert.equal(noCeiling.unattended, false);

    const noCeilingUnattended = ledger.reserve({ scope: ACCOUNT, pricing: 'variable', unattended: true });
    assert.equal(noCeilingUnattended.allowed, false);
    assert.equal(noCeilingUnattended.code, BUDGET_DENIAL_CODES.specificCeilingRequired);
    assert.equal(noCeilingUnattended.unattended, true);

    const noCeilingUnknown = ledger.reserve({ scope: ACCOUNT, pricing: 'unknown' });
    assert.equal(noCeilingUnknown.allowed, false);
    assert.equal(noCeilingUnknown.code, BUDGET_DENIAL_CODES.specificCeilingRequired);

    // A ceiling on an unfunded new unattended profile is still blocked by the zero profile budget.
    ledger.setUnattendedProfile('unfunded');
    const unfunded = ledger.reserve({ scope: ACCOUNT, pricing: 'variable', ceilingMinor: 50, unattended: true, profileId: 'unfunded' });
    assert.equal(unfunded.allowed, false);
    assert.equal(unfunded.code, BUDGET_DENIAL_CODES.unattendedAdditionalPaidDisabled);

    const variable = ledger.reserve({ scope: ACCOUNT, pricing: 'variable', estimatedMaxMinor: 100, ceilingMinor: 300 });
    assert.equal(variable.allowed, true);
    assert.equal(variable.reservation.pricing, 'variable');
    assert.equal(variable.reservation.reserved.amountMinor, 300); // the ceiling is reserved, not the estimate
    assert.equal(variable.reservation.estimatedMaxMinor, 100);

    const unknownWithCeiling = ledger.reserve({ scope: ACCOUNT, pricing: 'unknown', ceilingMinor: 250 });
    assert.equal(unknownWithCeiling.allowed, true);
    assert.equal(unknownWithCeiling.reservation.pricing, 'unknown');
    assert.equal(unknownWithCeiling.reservation.reserved.amountMinor, 250);

    const settled = ledger.reconcile(unknownWithCeiling.reservationId, { amountMinor: 80 });
    assert.equal(settled.reconciled, true);
    assert.equal(settled.released.amountMinor, 170);
    assert.equal(ledger.snapshot().totals.measuredMinor, 80);

    assert.throws(() => ledger.reserve({ scope: ACCOUNT, pricing: 'unknown', estimatedMaxMinor: 10, ceilingMinor: 20 }), errorCode('budget/invalid-request'));
    assert.throws(() => ledger.reserve({ scope: ACCOUNT, pricing: 'variable', estimatedMaxMinor: 400, ceilingMinor: 300 }), errorCode('budget/invalid-request'));
  }

  {
    // With a funded unattended profile, a variable charge is allowed only with its explicit ceiling.
    const { ledger } = ledgerAt(T0);
    dailyLimit(ledger, { dailyMinor: 1000 });
    ledger.setUnattendedProfile('default', { additionalPaidLimitMinor: 1000 });
    const checked = ledger.check({ scope: ACCOUNT, pricing: 'variable', unattended: true });
    assert.equal(checked.allowed, false);
    assert.equal(checked.code, BUDGET_DENIAL_CODES.specificCeilingRequired);
    const bounded = ledger.reserve({ scope: ACCOUNT, pricing: 'variable', ceilingMinor: 400, unattended: true });
    assert.equal(bounded.allowed, true);
    assert.equal(bounded.reservation.reserved.amountMinor, 400);
    const overProfile = ledger.reserve({ scope: ACCOUNT, pricing: 'variable', ceilingMinor: 700, unattended: true });
    assert.equal(overProfile.allowed, false);
    assert.equal(overProfile.code, BUDGET_DENIAL_CODES.unattendedPaidBudgetExceeded);
  }
});

test('paid API requests need explicit, scoped, unexpired, unrevoked billing permission; there is no fallback', () => {
  {
    const { ledger, clock } = ledgerAt(T0);
    dailyLimit(ledger, { dailyMinor: 1000 });
    const scope = { accountId: 'acct-1', providerId: 'prov-paid' };
    const request = { scope, ...fixed(10), usesPaidApi: true };
    const missing = ledger.reserve(request);
    assert.equal(missing.allowed, false);
    assert.equal(missing.code, BUDGET_DENIAL_CODES.paidApiPermissionRequired);
    assert.equal(ledger.revision, 1);

    ledger.grantBillingPermission({
      scope: { accountId: 'acct-1', providerId: 'prov-other' },
      expiresAt: clock.value + 1000, grantedBy: 'owner',
    });
    assert.equal(ledger.check(request).allowed, false);

    const permission = ledger.grantBillingPermission({
      scope: { accountId: 'acct-1' }, expiresAt: clock.value + 1000, grantedBy: 'owner', note: 'synthetic fixture',
    });
    const allowed = ledger.reserve(request);
    assert.equal(allowed.allowed, true);
    assert.equal(allowed.permissionId, permission.id);
    assert.equal(allowed.reservation.permissionId, permission.id);

    // A paid-API call needs permission even when it reserves zero money.
    const freeScope = { accountId: 'acct-2', providerId: 'prov-free' };
    const zeroPaid = ledger.reserve({ scope: freeScope, ...fixed(0), usesPaidApi: true });
    assert.equal(zeroPaid.allowed, false);
    assert.equal(zeroPaid.code, BUDGET_DENIAL_CODES.paidApiPermissionRequired);

    clock.value += 2000;
    const expired = ledger.reserve(request);
    assert.equal(expired.allowed, false);
    assert.equal(expired.code, BUDGET_DENIAL_CODES.paidApiPermissionRequired);
  }

  {
    const { ledger, clock } = ledgerAt(T0);
    dailyLimit(ledger, { dailyMinor: 1000 });
    const scope = { accountId: 'acct-1', providerId: 'prov-paid' };
    const request = { scope, ...fixed(10), usesPaidApi: true };
    const permission = ledger.grantBillingPermission({ scope, expiresAt: clock.value + 5000, grantedBy: 'owner' });
    assert.equal(ledger.reserve(request).allowed, true);
    const revoked = ledger.revokeBillingPermission(permission.id);
    assert.equal(revoked.revokedAt, clock.value);
    const afterRevoke = ledger.reserve({ ...request, billingPermissionId: permission.id });
    assert.equal(afterRevoke.allowed, false);
    assert.equal(afterRevoke.code, BUDGET_DENIAL_CODES.paidApiPermissionRequired);
    assert.equal(ledger.listBillingPermissions().length, 1);

    assert.throws(() => ledger.grantBillingPermission({ scope, expiresAt: clock.value, grantedBy: 'owner' }), errorCode('budget/invalid-permission'));
    assert.throws(() => ledger.grantBillingPermission({ scope, expiresAt: clock.value + 10 }), errorCode('budget/invalid-permission'));
    assert.throws(() => ledger.grantBillingPermission({ scope, expiresAt: clock.value + 10, grantedBy: 'owner', bogus: 1 }), errorCode('budget/invalid-permission'));
    assert.throws(() => ledger.revokeBillingPermission('p-missing'), errorCode('budget/unknown-permission'));
  }
  assert.equal(BUDGET_PAID_API_FALLBACK, 'disabled');
});

test('per-call maxChargeMinor caps a single reservation before touching the daily aggregate', () => {
  const { ledger } = ledgerAt(T0);
  dailyLimit(ledger, { dailyMinor: 1000, maxChargeMinor: 300 });
  const ok = ledger.reserve({ scope: ACCOUNT, ...fixed(300) });
  assert.equal(ok.allowed, true);
  const revision = ledger.revision;
  const blocked = ledger.reserve({ scope: ACCOUNT, ...fixed(301) });
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.code, BUDGET_DENIAL_CODES.perCallCapExceeded);
  assert.equal(blocked.blockedBy.limitId, ok.checks[0].limitId);
  assert.equal(blocked.blockedBy.maxChargeMinor, 300);
  assert.equal(blocked.blockedBy.requestedMinor, 301);
  assert.equal(ledger.revision, revision);
  const fine = ledger.reserve({ scope: ACCOUNT, ...fixed(100) });
  assert.equal(fine.allowed, true);
});

test('usage entries are immutable and every category/kind aggregates into scope usage snapshots', () => {
  const { ledger } = ledgerAt(T0);
  dailyLimit(ledger, { dailyMinor: 10000 });

  const rows = [
    { kind: 'measured', category: 'prompt', amountMinor: 100, tokens: 10 },
    { kind: 'estimated', category: 'output', amountMinor: 50, tokens: 5 },
    { kind: 'included', category: 'retry', tokens: 3 },
    { kind: 'measured', category: 'review', amountMinor: 20 },
    { kind: 'measured', category: 'media_generation', amountMinor: 30 },
    { kind: 'measured', category: 'tool_fee', amountMinor: 40 },
    { kind: 'measured', category: 'cloud_job', amountMinor: 50, timeMs: 250 },
  ];
  for (const row of rows) {
    const result = ledger.recordUsage({ scope: ACCOUNT, ...row });
    assert.equal(result.recorded, true);
    assert.equal(Object.isFrozen(result.entry), true);
  }

  let snapshot = ledger.snapshot();
  assert.equal(snapshot.schema, BUDGET_LEDGER_SNAPSHOT_SCHEMA);
  assert.equal(snapshot.totals.entryCount, 7);
  assert.equal(snapshot.totals.amountMinor, 290);
  assert.equal(snapshot.totals.measuredMinor, 240);
  assert.equal(snapshot.totals.estimatedMinor, 50);
  assert.equal(snapshot.totals.includedMinor, 0);
  assert.equal(snapshot.totals.tokens, 18);
  assert.equal(snapshot.totals.timeMs, 250);
  assert.equal(snapshot.totals.complete, true);
  const usedCategories = BUDGET_USAGE_CATEGORIES.filter((category) => snapshot.totals.byCategory[category].count > 0);
  assert.deepEqual(usedCategories, ['prompt', 'output', 'retry', 'review', 'media_generation', 'tool_fee', 'cloud_job']);
  assert.equal(snapshot.totals.byCategory.cloud_job.timeMs, 250);
  assert.equal(snapshot.totals.byCategory.retry.count, 1);
  assert.equal(snapshot.totals.byCategory.retry.amountMinor, 0);
  assert.equal(snapshot.totals.byKind.measured.count, 5);
  assert.equal(snapshot.totals.byKind.estimated.count, 1);
  assert.equal(snapshot.totals.byKind.included.count, 1);
  assert.equal(snapshot.totals.byKind.unknown.amountMinor, null);

  const accountSnapshot = snapshot.scopes.find((scope) => scope.scope === 'account' && scope.scopeId === 'acct-1');
  assert.ok(accountSnapshot);
  assert.deepEqual(accountSnapshot.usage, snapshot.totals);
  assert.equal(accountSnapshot.limits[0].daily.amountMinor.used, 290);

  const recorded = ledger.recordScopeSnapshot({ label: 'after all categories' });
  assert.equal(recorded.id, 'bgl-s-000001');
  assert.equal(recorded.snapshot.totals.amountMinor, 290);
  assert.equal(recorded.snapshot.revision, ledger.revision);
  assert.equal(recorded.snapshot.schema, BUDGET_LEDGER_SNAPSHOT_SCHEMA);

  ledger.recordUsage({ scope: ACCOUNT, kind: 'measured', category: 'other', amountMinor: 5 });
  assert.equal(ledger.snapshot().totals.amountMinor, 295);
  assert.equal(ledger.listScopeSnapshots().length, 1);
  assert.equal(ledger.listScopeSnapshots()[0].snapshot.totals.amountMinor, 290);
  const second = ledger.recordScopeSnapshot();
  assert.equal(second.id, 'bgl-s-000002');
  assert.equal(second.label, null);
  assert.equal(ledger.listScopeSnapshots().length, 2);
  assert.equal(ledger.listScopeSnapshots()[1].snapshot.totals.amountMinor, 295);

  const entries = ledger.usageEntries();
  assert.equal(Object.isFrozen(entries), true);
  assert.equal(Object.isFrozen(entries[0]), true);
  assert.throws(() => { entries[0].amountMinor = 1; }, TypeError);
  assert.equal(ledger.usageEntries()[0].amountMinor, 100);
  const exported = ledger.exportState();
  exported.usage[0].amountMinor = 9999;
  assert.equal(ledger.usageEntries()[0].amountMinor, 100);

  assert.throws(() => ledger.recordUsage({ scope: ACCOUNT, kind: 'included', amountMinor: 5 }), errorCode('budget/invalid-usage'));
  assert.throws(() => ledger.recordUsage({ scope: ACCOUNT, kind: 'measured' }), errorCode('budget/invalid-usage'));
  assert.throws(() => ledger.recordUsage({ scope: ACCOUNT, kind: 'bogus', amountMinor: 1 }), errorCode('budget/invalid-usage'));
  assert.throws(() => ledger.recordUsage({ scope: ACCOUNT, kind: 'measured', amountMinor: 1, at: T0 + 1 }), errorCode('budget/invalid-usage'));
  assert.throws(() => ledger.recordUsage({ scope: ACCOUNT, kind: 'measured', amountMinor: 1, unknownField: 1 }), errorCode('budget/invalid-usage'));
});

test('serialize/restore: deterministic round trip, outstanding holds survive interruption, quarantined holds become unknown and resolve', () => {
  {
    const { ledger, clock } = ledgerAt(T0);
    dailyLimit(ledger, { dailyMinor: 100 });
    const held = ledger.reserve({ scope: ACCOUNT, ...fixed(60), ttlMs: 5000 });
    assert.equal(held.allowed, true);
    const json = ledger.serialize();
    const restored = BudgetLedger.restore(json, { clock: () => clock.value });
    assert.equal(restored.serialize(), json);
    assert.equal(restored.revision, ledger.revision);
    assert.deepEqual(restored.snapshot({ at: T0 }), ledger.snapshot({ at: T0 }));
    assert.equal(restored.reserve({ scope: ACCOUNT, ...fixed(50) }).allowed, false);
    assert.equal(restored.reserve({ scope: ACCOUNT, ...fixed(40) }).allowed, true);
    const settled = restored.reconcile(held.reservationId, { amountMinor: 25 });
    assert.equal(settled.reconciled, true);
    assert.equal(settled.released.amountMinor, 35);
    assert.equal(restored.snapshot().totals.measuredMinor, 25);
    // The original ledger is independent of the restored copy.
    assert.equal(ledger.snapshot().totals.entryCount, 0);
  }

  {
    const { ledger, clock } = ledgerAt(T0);
    dailyLimit(ledger, { dailyMinor: 100 });
    const held = ledger.reserve({ scope: ACCOUNT, ...fixed(30), ttlMs: 1000 });
    assert.equal(held.allowed, true);
    const persisted = ledger.serialize();
    clock.value = T0 + 2000;
    const recovered = BudgetLedger.restore(persisted, { clock: () => clock.value });
    const outstanding = recovered.listOutstandingReservations();
    assert.equal(outstanding.length, 1);
    assert.equal(outstanding[0].id, held.reservationId);
    assert.equal(outstanding[0].expired, true);
    assert.equal(outstanding[0].ageMs, 2000);
    assert.equal(recovered.reserve({ scope: ACCOUNT, ...fixed(80) }).allowed, false);

    const noop = recovered.quarantineExpiredReservations({ at: T0 + 500 });
    assert.equal(noop.quarantinedCount, 0);

    const quarantined = recovered.quarantineExpiredReservations();
    assert.equal(quarantined.quarantinedCount, 1);
    const unknownId = quarantined.quarantined[0].usageId;
    assert.equal(recovered.listOutstandingReservations().length, 0);

    const unknownEntry = recovered.usageEntries().find((entry) => entry.id === unknownId);
    assert.equal(unknownEntry.kind, 'unknown');
    assert.equal(unknownEntry.amountMinor, null);
    assert.equal(unknownEntry.reservationId, held.reservationId);
    const snapshot = recovered.snapshot();
    assert.equal(snapshot.complete, false);
    assert.equal(snapshot.totals.unknownCount, 1);
    assert.equal(snapshot.totals.byKind.unknown.amountMinor, null);

    const blocked = recovered.reserve({ scope: ACCOUNT, ...fixed(10) });
    assert.equal(blocked.allowed, false);
    assert.equal(blocked.code, BUDGET_DENIAL_CODES.unresolvedUnknownCost);
    assert.deepEqual(blocked.unknownUsageIds, [unknownId]);

    assert.equal(recovered.quarantineExpiredReservations().quarantinedCount, 0);
    const resolved = recovered.resolveUnknown(unknownId, { amountMinor: 30 });
    assert.equal(resolved.resolved, true);
    assert.equal(recovered.snapshot().complete, true);
    assert.equal(recovered.snapshot().totals.measuredMinor, 30);
    assert.equal(recovered.reserve({ scope: ACCOUNT, ...fixed(70) }).allowed, true);
    assert.equal(recovered.reserve({ scope: ACCOUNT, ...fixed(1) }).allowed, false);
    const restoredAgain = BudgetLedger.restore(recovered.serialize(), { clock: () => clock.value });
    assert.equal(restoredAgain.snapshot().complete, true);
    assert.equal(restoredAgain.snapshot().totals.measuredMinor, 30);
  }
});

test('the same operation history serializes identically on two ledgers (deterministic ids, no wall clock or randomness)', () => {
  const run = () => {
    const { ledger } = ledgerAt(T0);
    dailyLimit(ledger, { dailyMinor: 500 });
    ledger.reserve({ scope: ACCOUNT, ...fixed(100) });
    ledger.recordUsage({ scope: ACCOUNT, kind: 'measured', category: 'tool_fee', amountMinor: 25, tokens: 2 });
    ledger.recordScopeSnapshot({ label: 'deterministic' });
    return ledger;
  };
  const a = run();
  const b = run();
  assert.equal(a.serialize(), b.serialize());
  assert.deepEqual(a.usageEntries().map((entry) => entry.id), ['bgl-u-000001']);
  assert.deepEqual(a.listReservations().map((reservation) => reservation.id), ['bgl-r-000001']);
  assert.deepEqual(a.listScopeSnapshots().map((record) => record.id), ['bgl-s-000001']);
  assert.equal(JSON.parse(a.serialize()).schema, BUDGET_LEDGER_SCHEMA);
});

test('restore rejects malformed and tampered state (unknown with a numeric amount is not accepted)', () => {
  assert.throws(() => BudgetLedger.restore('{'), errorCode('budget/invalid-state'));
  const { ledger } = ledgerAt(T0);
  dailyLimit(ledger, { dailyMinor: 100 });
  ledger.reserve({ scope: ACCOUNT, ...fixed(10) });
  ledger.recordUsage({ scope: ACCOUNT, kind: 'unknown' });

  const wrongSchema = ledger.exportState();
  wrongSchema.schema = 'wrong';
  assert.throws(() => BudgetLedger.restore(wrongSchema), errorCode('budget/invalid-state'));

  const zeroUnknown = ledger.exportState();
  zeroUnknown.usage[0].amountMinor = 0;
  assert.throws(() => BudgetLedger.restore(zeroUnknown), errorCode('budget/invalid-state'));

  const badCounter = ledger.exportState();
  badCounter.counters.usage = 0;
  assert.throws(() => BudgetLedger.restore(badCounter), errorCode('budget/invalid-state'));

  const badStatus = ledger.exportState();
  badStatus.reservations[0].status = 'lost';
  assert.throws(() => BudgetLedger.restore(badStatus), errorCode('budget/invalid-state'));

  assert.throws(() => BudgetLedger.restore(ledger.exportState(), { timezone: 'UTC', clock: () => T0 }), errorCode('budget/invalid-argument'));

  // Restoring an object must not alias the caller's object.
  const state = ledger.exportState();
  const restored = BudgetLedger.restore(state, { clock: () => T0 });
  state.revision = 999;
  state.usage[0].amountMinor = 123;
  assert.equal(restored.revision, ledger.revision);
  assert.equal(restored.usageEntries()[0].amountMinor, null);
});

test('currency: exact decimal rounding, integer minor units only, single ledger currency with no implicit FX', () => {
  assert.equal(currencyMinorDigits('USD'), 2);
  assert.equal(currencyMinorDigits('JPY'), 0);
  assert.equal(currencyMinorDigits('KWD'), 3);
  assert.equal(majorToMinor('19.99', 'USD'), 1999);
  assert.equal(majorToMinor('0.1', 'USD') + majorToMinor('0.2', 'USD'), 30);
  assert.equal(majorToMinor(1.005, 'USD'), 101); // exact decimal half-up, not 1.005 * 100 floating point
  assert.equal(majorToMinor('1.005', 'USD', { rounding: 'floor' }), 100);
  assert.equal(majorToMinor('1.005', 'USD', { rounding: 'ceil' }), 101);
  assert.throws(() => majorToMinor('1.005', 'USD', { rounding: 'reject' }), errorCode('budget/invalid-amount'));
  assert.equal(majorToMinor('1.5', 'JPY'), 2);
  assert.equal(majorToMinor('150', 'JPY'), 150);
  assert.throws(() => majorToMinor('1.5', 'JPY', { rounding: 'reject' }), errorCode('budget/invalid-amount'));
  assert.equal(majorToMinor('1.234', 'KWD'), 1234);
  assert.equal(majorToMinor('1.2340', 'KWD'), 1234);
  assert.equal(minorToMajor(101, 'USD'), '1.01');
  assert.equal(minorToMajor(150, 'JPY'), '150');
  assert.equal(minorToMajor(1234, 'KWD'), '1.234');
  assert.throws(() => majorToMinor('-1', 'USD'), errorCode('budget/invalid-amount'));
  assert.throws(() => majorToMinor('1,00', 'USD'), errorCode('budget/invalid-amount'));
  assert.throws(() => majorToMinor('1e3', 'USD'), errorCode('budget/invalid-amount'));

  const { ledger } = ledgerAt(T0);
  dailyLimit(ledger, { dailyMinor: 1000 });
  assert.throws(() => ledger.setLimit({ scope: 'account', scopeId: 'acct-2', currency: 'EUR', dailyMinor: 1 }), errorCode('budget/currency-mismatch'));

  const mismatched = ledger.check({ scope: ACCOUNT, pricing: 'fixed', estimatedMaxMinor: 10, currency: 'JPY' });
  assert.equal(mismatched.allowed, false);
  assert.equal(mismatched.code, BUDGET_DENIAL_CODES.currencyMismatch);
  assert.equal(ledger.check({ scope: ACCOUNT, ...fixed(10), currency: 'usd' }).allowed, true);

  assert.throws(() => ledger.setLimit({ scope: 'account', scopeId: 'acct-1', dailyMinor: 10.5 }), errorCode('budget/invalid-limit'));
  assert.throws(() => ledger.reserve({ scope: ACCOUNT, ...fixed(10.5) }), errorCode('budget/invalid-request'));
  assert.throws(() => ledger.recordUsage({ scope: ACCOUNT, kind: 'measured', amountMinor: 10.5 }), errorCode('budget/invalid-usage'));
  assert.throws(() => ledger.recordUsage({ scope: ACCOUNT, kind: 'measured', amountMinor: 10, currency: 'JPY' }), errorCode('budget/currency-mismatch'));

  assert.equal(ledger.reserve({ scope: ACCOUNT, ...fixed(1000) }).allowed, true);
  assert.equal(ledger.reserve({ scope: ACCOUNT, ...fixed(1) }).allowed, false);

  // A three-decimal currency uses its own minor-unit scale (1005 = 1.005 KWD).
  const kwd = new BudgetLedger({ clock: () => T0, currency: 'KWD' });
  kwd.setLimit({ scope: 'account', scopeId: 'acct-1', dailyMinor: 1005 });
  assert.equal(kwd.reserve({ scope: ACCOUNT, ...fixed(1005) }).allowed, true);
  assert.equal(kwd.reserve({ scope: ACCOUNT, ...fixed(1) }).allowed, false);
  assert.equal(kwd.snapshot().currency, 'KWD');
  assert.equal(kwd.snapshot().scopes[0].limits[0].daily.amountMinor.effectiveLimit, 1005);
});

test('configuration and request validation fail closed with structured BudgetLedgerError codes', () => {
  assert.throws(() => new BudgetLedger({ timezone: 'Not/AZone' }), errorCode('budget/invalid-argument'));
  assert.throws(() => new BudgetLedger({ currency: 'US' }), errorCode('budget/invalid-argument'));
  assert.throws(() => new BudgetLedger({ reservationTtlMs: 0 }), errorCode('budget/invalid-argument'));
  assert.throws(() => new BudgetLedger({ softWarnRatio: 0 }), errorCode('budget/invalid-argument'));
  assert.throws(() => new BudgetLedger({ clock: 'now' }), errorCode('budget/invalid-argument'));
  assert.throws(() => new BudgetLedger({ bogus: true }), errorCode('budget/invalid-argument'));

  const factory = createBudgetLedger({ clock: () => T0 });
  assert.ok(factory instanceof BudgetLedger);
  assert.equal(factory.revision, 0);
  assert.equal(factory.currency, 'USD');
  assert.equal(factory.timezone, 'UTC');
  const softLedger = createBudgetLedger({ clock: () => T0, softWarnRatio: 0.5 });
  assert.equal(softLedger.setLimit({ scope: 'account', scopeId: 'acct-1', dailyMinor: 100 }).softWarnRatio, 0.5);
  // An explicitly chosen id can never collide with a later auto-generated id.
  const collision = createBudgetLedger({ clock: () => T0 });
  collision.setLimit({ id: 'bgl-l-000001', scope: 'account', scopeId: 'acct-1', dailyMinor: 1 });
  const nextAutoId = collision.setLimit({ scope: 'account', scopeId: 'acct-1', dailyMinor: 2 }).id;
  assert.notEqual(nextAutoId, 'bgl-l-000001');
  assert.equal(collision.listLimits().length, 2);

  const { ledger } = ledgerAt(T0);
  const limit = ledger.setLimit({ scope: 'account', scopeId: 'acct-1', dailyMinor: 100 });
  assert.match(limit.id, /^bgl-l-/);
  assert.equal(limit.softWarnRatio, 0.8);
  assert.equal(limit.reservedHeadroomMinor, 0);
  assert.equal(limit.reservedHeadroomTokens, 0);
  assert.equal(limit.reservedHeadroomTimeMs, 0);

  assert.throws(() => ledger.setLimit({ scope: 'account', scopeId: 'acct-1' }), errorCode('budget/invalid-limit'));
  assert.throws(() => ledger.setLimit({ scope: 'account', scopeId: 'acct-1', dailyMinor: 100, reservation: 1 }), errorCode('budget/invalid-limit'));
  assert.throws(() => ledger.setLimit({ scope: 'planet', scopeId: 'acct-1', dailyMinor: 100 }), errorCode('budget/invalid-limit'));
  assert.throws(() => ledger.setLimit({ scope: 'account', scopeId: 'acct-1', dailyMinor: 100, softWarnRatio: 1.5 }), errorCode('budget/invalid-limit'));

  assert.throws(() => ledger.reserve({ scope: ACCOUNT, pricing: 'fixed' }), errorCode('budget/invalid-request'));
  assert.throws(() => ledger.reserve({ scope: {}, pricing: 'fixed', estimatedMaxMinor: 1 }), errorCode('budget/invalid-request'));
  assert.throws(() => ledger.reserve({ scope: ACCOUNT, pricing: 'fixed', estimatedMaxMinor: 1, allowPaidFallback: true }), errorCode('budget/invalid-request'));
  assert.throws(() => ledger.reserve({ scope: ACCOUNT, pricing: 'free', estimatedMaxMinor: 1 }), errorCode('budget/invalid-request'));
  assert.throws(() => ledger.reserve({ scope: ACCOUNT, pricing: 'fixed', estimatedMaxMinor: 1, ceilingMinor: 1 }), errorCode('budget/invalid-request'));
  assert.throws(() => ledger.reserve({ scope: ACCOUNT, pricing: 'fixed', estimatedMaxMinor: 1, unattended: 'yes' }), errorCode('budget/invalid-request'));
  assert.throws(() => ledger.reserve({ scope: ACCOUNT, pricing: 'fixed', estimatedMaxMinor: 1, ttlMs: 0 }), errorCode('budget/invalid-request'));

  // An existing limit id is bound to its scope.
  assert.throws(() => ledger.setLimit({ id: limit.id, scope: 'workspace', scopeId: 'ws-1', dailyMinor: 5 }), errorCode('budget/limit-scope-mismatch'));
  assert.equal(ledger.removeLimit(limit.id), true);
  assert.equal(ledger.removeLimit(limit.id), false);
  assert.equal(ledger.reserve({ scope: ACCOUNT, ...fixed(1000) }).allowed, true);

  const badClock = new BudgetLedger({ clock: () => 10.5 });
  assert.throws(() => badClock.check({ scope: ACCOUNT, ...fixed(1) }), errorCode('budget/invalid-argument'));

  // Scope identifiers cannot be empty strings, and categories/kinds are closed enums.
  assert.throws(() => ledger.check({ scope: { accountId: '  ' }, ...fixed(1) }), errorCode('budget/invalid-request'));
  assert.throws(() => ledger.check({ scope: ACCOUNT, ...fixed(1), category: 'misc' }), errorCode('budget/invalid-request'));
  assert.ok(BUDGET_USAGE_KINDS.includes('unknown'));
});

test('module source stays pure: no fs/network/process/random/timer APIs; the only wall-clock read is the default clock fallback', () => {
  const source = readFileSync(new URL('../src/budgetLedger.js', import.meta.url), 'utf8');
  for (const forbidden of [
    'node:fs', 'node:net', 'node:http', 'node:https', 'node:child_process',
    'fetch(', 'Math.random', 'setTimeout', 'setInterval', 'process.env', 'process.exit',
    'execSync', 'spawn(', 'XMLHttpRequest',
  ]) {
    assert.equal(source.includes(forbidden), false, `unexpected forbidden token "${forbidden}" in budgetLedger.js`);
  }
  assert.equal((source.match(/Date\.now/g) ?? []).length, 1);
  assert.ok(source.includes('options.clock ?? (() => Date.now())'), 'the only wall-clock read must be the overridable default clock');
});
