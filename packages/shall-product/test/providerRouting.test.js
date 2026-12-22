import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  INVENTORY_STATUSES, PREFERENCES, PREFERENCE_WEIGHTS, BILLING_ROUTES,
  OPTION_CODES, REJECTION_CODES, FAILURE_KINDS,
  DEFAULT_COOLDOWN_MS, DEFAULT_MAX_RETRIES,
  ProviderRoutingError,
  normalizeInventoryEntry, inventoryStatuses, describeInventoryEntry,
  buildProviderInventory, createRoutingState, recordRoutingOutcome,
  decideProviderRoute, validateReconciledCheckpoint, planProviderHandoff,
  PROVIDER_ROUTING_SCHEMA, PROVIDER_ROUTING_HANDOFF_SCHEMA,
} from '../src/providerRouting.js';

const T0 = '2026-12-22T09:00:00.000Z';
const T0_MS = Date.parse(T0);
const at = (offsetMs) => new Date(T0_MS + offsetMs).toISOString();

const HEALTHY = Object.freeze({
  installed: true, running: true, authenticated: true, compatible: true, healthy: true,
});
const DEFAULT_METRICS = Object.freeze({
  quality: 80, successRate: 0.9, availability: 0.98, latencyMs: 1200, marginalCostPer1KMinor: 5,
});

function candidate(overrides = {}) {
  return {
    id: 'deepseek-v4',
    provider: 'DeepSeek',
    model: 'deepseek-v4',
    version: '4.0.0',
    digest: 'sha256:abc123',
    locality: 'remote',
    capabilities: ['coding', 'tools'],
    tools: ['edit', 'shell'],
    contextLimit: 128000,
    memoryFootprintMb: 2048,
    billingRoute: 'api',
    entitlement: { status: 'entitled', basis: 'api_contract', checkedAt: T0 },
    lastCheckAt: T0,
    status: { ...HEALTHY },
    metrics: { ...DEFAULT_METRICS },
    ...overrides,
  };
}

function request(overrides = {}) {
  return {
    sensitivity: 'internal',
    requiredCapabilities: ['coding'],
    requiredTools: ['edit'],
    contextTokens: 8000,
    memoryBudgetMb: 8192,
    estimatedTokens: 1000,
    minQuality: 50,
    ...overrides,
  };
}

function preferenceInventory() {
  return [
    candidate({
      id: 'premium', provider: 'Premium', model: 'premium-1',
      metrics: { quality: 95, successRate: 0.95, availability: 0.99, latencyMs: 4000, marginalCostPer1KMinor: 50 },
    }),
    candidate({
      id: 'value', provider: 'Value', model: 'value-1',
      metrics: { quality: 78, successRate: 0.9, availability: 0.98, latencyMs: 1200, marginalCostPer1KMinor: 5 },
    }),
    candidate({
      id: 'cheap', provider: 'Cheap', model: 'cheap-1', locality: 'local',
      billingRoute: 'local', entitlement: { status: 'entitled' },
      metrics: { quality: 55, successRate: 0.8, availability: 0.99, latencyMs: 400, marginalCostPer1KMinor: 0 },
    }),
  ];
}

function failureState(entry, kind, extra = {}) {
  return recordRoutingOutcome(createRoutingState(), {
    candidateId: entry.id, provider: entry.provider, outcome: 'failure', kind, at: T0, ...extra,
  });
}

// ---------------------------------------------------------------------------
// Inventory
// ---------------------------------------------------------------------------

test('inventory keeps all nine status dimensions distinct and exposes display metadata', () => {
  assert.deepEqual([...INVENTORY_STATUSES], [
    'installed', 'running', 'authenticated', 'compatible', 'healthy',
    'offline', 'rate_limited', 'exhausted', 'unknown',
  ]);
  for (const key of INVENTORY_STATUSES) {
    const status = Object.fromEntries(INVENTORY_STATUSES.map((k) => [k, k === key]));
    const entry = candidate({ id: `c-${key}`, provider: 'P', model: key, status });
    assert.deepEqual(inventoryStatuses(entry), [key], `only ${key} should be reported active`);
    assert.equal(normalizeInventoryEntry(entry).status[key], true);
  }
  assert.deepEqual(inventoryStatuses(candidate()), [
    'installed', 'running', 'authenticated', 'compatible', 'healthy',
  ]);

  // Absent status flags are never healthy-by-default: they are unknown.
  const noStatus = candidate();
  delete noStatus.status;
  assert.deepEqual(inventoryStatuses(noStatus), ['unknown']);
  assert.equal(normalizeInventoryEntry(noStatus).status.unknown, true);

  const d = describeInventoryEntry(candidate());
  assert.equal(d.model, 'deepseek-v4');
  assert.equal(d.provider, 'DeepSeek');
  assert.equal(d.version, '4.0.0');
  assert.equal(d.digest, 'sha256:abc123');
  assert.deepEqual([...d.capabilities], ['coding', 'tools']);
  assert.equal(d.contextLimit, 128000);
  assert.equal(d.memoryFootprintMb, 2048);
  assert.equal(d.billingRoute, 'api');
  assert.equal(d.lastCheckAt, T0);
  assert.deepEqual([...d.statuses], ['installed', 'running', 'authenticated', 'compatible', 'healthy']);
  assert.ok(Object.isFrozen(d));

  const view = buildProviderInventory([candidate()]);
  assert.equal(view.entries.length, 1);
  assert.equal(view.entries[0].model, 'deepseek-v4');
  assert.deepEqual([...view.statuses], [...INVENTORY_STATUSES]);
  assert.throws(() => buildProviderInventory([candidate(), candidate()]), /duplicate inventory id/);
  assert.throws(() => normalizeInventoryEntry(candidate({ locality: undefined })), /locality/);
});

test('every unavailable inventory dimension produces its own explicit blocker and an owner option', () => {
  const cases = [
    ['not_installed', 'installed', false],
    ['not_running', 'running', false],
    ['not_authenticated', 'authenticated', false],
    ['incompatible', 'compatible', false],
    ['unhealthy', 'healthy', false],
    ['offline', 'offline', true],
    ['rate_limited', 'rate_limited', true],
    ['exhausted', 'exhausted', true],
    ['unknown', 'unknown', true],
  ];
  for (const [code, flag, value] of cases) {
    const entry = candidate({ status: { ...HEALTHY, [flag]: value } });
    const r = decideProviderRoute({ inventory: [entry], request: request(), now: T0 });
    assert.equal(r.outcome, 'blocked', code);
    assert.equal(r.selected, null, code);
    assert.equal(r.blockers[0].code, code, `${flag}=${value} should report ${code}`);
    assert.equal(r.rejected.length, 1);
    assert.equal(r.rejected[0].code, code);
    assert.ok(r.options.length > 0, `no owner option offered for ${code}`);
    for (const o of r.options) assert.ok(OPTION_CODES.includes(o.code));
    assert.match(r.reason, new RegExp(code === 'not_installed' ? 'not installed' : code.replace('_', ' '), 'i'));
  }
});

// ---------------------------------------------------------------------------
// Auto: ranking, preference, rejected alternatives
// ---------------------------------------------------------------------------

test('Auto selects the measured best candidate, explains why and lists rejected alternatives', () => {
  const r = decideProviderRoute({
    inventory: preferenceInventory(), request: request({ preference: 'quality' }), now: T0,
  });
  assert.equal(r.schema, PROVIDER_ROUTING_SCHEMA);
  assert.equal(r.outcome, 'selected');
  assert.equal(r.mode, 'auto');
  assert.equal(r.preference, 'quality');
  assert.equal(r.selected.candidateId, 'premium');
  assert.equal(r.selected.score, 0.861);
  assert.equal(r.selected.estimatedCostMinor, 50);
  assert.equal(r.selected.quality, 95);
  assert.equal(r.selected.successRate, 0.95);
  assert.equal(r.selected.latencyMs, 4000);
  assert.deepEqual({ ...r.selected.components }, {
    quality: 0.95, success: 0.95, availability: 0.99, latency: 0, cost: 0,
  });
  assert.deepEqual({ ...r.selected.weights }, { ...PREFERENCE_WEIGHTS.quality });
  assert.equal(r.decidedAt, T0);
  assert.match(r.reason, /^Quality auto pick "Premium\/premium-1": score 0\.861/);
  assert.ok(r.reason.length <= 260);
  assert.deepEqual(r.rejected.map((x) => [x.candidateId, x.code]), [
    ['value', 'lower_ranked'], ['cheap', 'lower_ranked'],
  ]);
  assert.match(r.rejected[0].reason, /ranked below the selected candidate/);
  assert.equal(r.rejected[0].rank, 2);
  assert.equal(r.blockers.length, 0);
  assert.equal(r.options.length, 0);
  assert.deepEqual([...r.eligibleCandidateIds], ['premium', 'value', 'cheap']);
});

test('Quality, Balanced and Economy rank the same measured candidates to different winners', () => {
  const expected = { quality: 'premium', balanced: 'value', economy: 'cheap' };
  const winners = new Set();
  for (const pref of PREFERENCES) {
    const r = decideProviderRoute({
      inventory: preferenceInventory(), request: request({ preference: pref }), now: T0,
    });
    assert.equal(r.outcome, 'selected', pref);
    assert.equal(r.selected.candidateId, expected[pref], `${pref} winner`);
    assert.equal(r.selected.preference, pref);
    assert.deepEqual({ ...r.selected.weights }, { ...PREFERENCE_WEIGHTS[pref] });
    const weightSum = Object.values(PREFERENCE_WEIGHTS[pref]).reduce((a, b) => a + b, 0);
    assert.ok(Math.abs(weightSum - 1) < 1e-12);
    winners.add(r.selected.candidateId);
    assert.ok(r.rejected.every((x) => x.code === 'lower_ranked'));
  }
  assert.equal(winners.size, 3);
  assert.equal(decideProviderRoute({
    inventory: preferenceInventory(), request: request({ preference: 'quality' }), now: T0,
  }).selected.score, 0.861);
  assert.equal(decideProviderRoute({
    inventory: preferenceInventory(), request: request({ preference: 'balanced' }), now: T0,
  }).selected.score, 0.85);
  assert.equal(decideProviderRoute({
    inventory: preferenceInventory(), request: request({ preference: 'economy' }), now: T0,
  }).selected.score, 0.904);
});

test('equal scores break ties deterministically by cost, latency, quality, success then id', () => {
  const a = candidate({ id: 'alpha', provider: 'A', model: 'a' });
  const b = candidate({
    id: 'beta', provider: 'B', model: 'b',
    metrics: { ...DEFAULT_METRICS, marginalCostPer1KMinor: 1, latencyMs: 400 },
  });
  const r = decideProviderRoute({ inventory: [a, b], request: request(), now: T0 });
  assert.equal(r.outcome, 'selected');
  // Lower marginal cost raises the cost component, so beta legitimately outscores alpha.
  assert.equal(r.selected.candidateId, 'beta');

  const x = candidate({ id: 'x', provider: 'X', model: 'x' });
  const y = candidate({ id: 'y', provider: 'Y', model: 'y' });
  const tie = decideProviderRoute({ inventory: [y, x], request: request(), now: T0 });
  assert.equal(tie.outcome, 'selected');
  assert.equal(tie.selected.candidateId, 'x');
  assert.equal(tie.rejected[0].candidateId, 'y');
});

// ---------------------------------------------------------------------------
// Filters: policy, sensitivity, tools, entitlement, context, memory, quality, budget
// ---------------------------------------------------------------------------

test('Auto filters by owner policy, capabilities, tools, context, memory, minimum quality and task budget', () => {
  const cases = [
    ['policy_disabled', {}, { enabledCandidateIds: ['someone-else'] }, candidate()],
    ['policy_provider_not_allowed', {}, { allowedProviders: ['Other'] }, candidate()],
    ['policy_provider_blocked', {}, { blockedProviders: ['DeepSeek'] }, candidate()],
    ['billing_not_allowed', {}, { allowedBillingRoutes: ['local'] }, candidate()],
    ['missing_capability', {}, {}, candidate({ capabilities: ['writing'] })],
    ['missing_tool', {}, {}, candidate({ tools: ['read'] })],
    ['context_exceeded', {}, {}, candidate({ contextLimit: 4000 })],
    ['memory_exceeded', {}, {}, candidate({ memoryFootprintMb: 16384 })],
    ['below_min_quality', {}, {}, candidate({
      metrics: { ...DEFAULT_METRICS, quality: 40 },
    })],
    ['budget_exceeded', { budgetLimitMinor: 4 }, {}, candidate()],
  ];
  for (const [code, reqOverrides, policy, entry] of cases) {
    const r = decideProviderRoute({
      inventory: [entry], request: request(reqOverrides), policy, now: T0,
    });
    assert.equal(r.outcome, 'blocked', code);
    assert.equal(r.selected, null, code);
    assert.equal(r.blockers[0].code, code, code);
    assert.equal(r.rejected[0].code, code, code);
    assert.ok(r.rejected[0].codes.includes(code), code);
    assert.ok(r.options.length > 0, `no option for ${code}`);
    assert.ok(r.options.every((o) => OPTION_CODES.includes(o.code)), code);
    assert.ok(typeof r.reason === 'string' && r.reason.length > 0 && r.reason.length <= 260);
  }
  // Policy-blocked reasons are explained, not an opaque refusal.
  const disabled = decideProviderRoute({
    inventory: [candidate()], request: request(), policy: { blockedProviders: ['DeepSeek'] }, now: T0,
  });
  assert.match(disabled.reason, /DeepSeek|blocked/);
  assert.ok(disabled.options.some((o) => o.code === 'enable_provider' && o.requiresOwner === true));
});

test('entitlement is explicit: a chat subscription never grants API entitlement', () => {
  const unknown = decideProviderRoute({
    inventory: [candidate({ entitlement: { status: 'unknown' } })], request: request(), now: T0,
  });
  assert.equal(unknown.blockers[0].code, 'entitlement_unverified');

  const notEntitled = decideProviderRoute({
    inventory: [candidate({ entitlement: { status: 'not_entitled' } })], request: request(), now: T0,
  });
  assert.equal(notEntitled.blockers[0].code, 'not_entitled');

  const inferred = decideProviderRoute({
    inventory: [candidate({
      billingRoute: 'api',
      entitlement: { status: 'entitled', basis: 'chat_subscription' },
    })],
    request: request(), now: T0,
  });
  assert.equal(inferred.outcome, 'blocked');
  assert.equal(inferred.blockers[0].code, 'entitlement_unverified');
  assert.match(inferred.blockers[0].message, /chat subscription does not grant API entitlement/);

  // The same subscription basis is valid for a subscription-billed CLI route.
  const cli = decideProviderRoute({
    inventory: [candidate({
      billingRoute: 'subscription',
      entitlement: { status: 'entitled', basis: 'chat_subscription' },
    })],
    request: request(), now: T0,
  });
  assert.equal(cli.outcome, 'selected');

  // An API route with no entitlement observation is unknown, never assumed.
  const noEntitlement = candidate({ billingRoute: 'api' });
  delete noEntitlement.entitlement;
  assert.equal(normalizeInventoryEntry(noEntitlement).entitlement.status, 'unknown');
  assert.equal(decideProviderRoute({ inventory: [noEntitlement], request: request(), now: T0 }).blockers[0].code,
    'entitlement_unverified');
  // A local route needs no account entitlement.
  const local = candidate({ billingRoute: 'local', locality: 'local' });
  delete local.entitlement;
  assert.equal(normalizeInventoryEntry(local).entitlement.status, 'entitled');
  assert.ok(BILLING_ROUTES.includes('local'));
});

test('unknown measurements, context and memory fail closed with explicit codes', () => {
  const missingLatency = decideProviderRoute({
    inventory: [candidate({
      metrics: { quality: 80, successRate: 0.9, availability: 0.98, latencyMs: null, marginalCostPer1KMinor: 5 },
    })],
    request: request(), now: T0,
  });
  assert.equal(missingLatency.outcome, 'blocked');
  assert.equal(missingLatency.blockers[0].code, 'metrics_unmeasured');
  assert.deepEqual([...missingLatency.blockers[0].missing], ['latencyMs']);
  assert.ok(missingLatency.options.some((o) => o.code === 'measure_provider'));

  const noCost = decideProviderRoute({
    inventory: [candidate({
      metrics: { quality: 80, successRate: 0.9, availability: 0.98, latencyMs: 1200, marginalCostPer1KMinor: null },
    })],
    request: request(), now: T0,
  });
  assert.equal(noCost.blockers[0].code, 'metrics_unmeasured');
  assert.ok(noCost.blockers[0].missing.includes('marginalCostPer1KMinor'));

  const contextUnknown = decideProviderRoute({
    inventory: [candidate({ contextLimit: null })], request: request(), now: T0,
  });
  assert.equal(contextUnknown.blockers[0].code, 'context_unknown');

  const memoryUnknown = decideProviderRoute({
    inventory: [candidate({ memoryFootprintMb: null })], request: request(), now: T0,
  });
  assert.equal(memoryUnknown.blockers[0].code, 'memory_unknown');
});

test('exact boundary values are allowed (context, memory, quality, cost)', () => {
  const entry = candidate({
    contextLimit: 8000, memoryFootprintMb: 8192,
    metrics: { ...DEFAULT_METRICS, quality: 50 },
  });
  const r = decideProviderRoute({
    inventory: [entry], request: request({ contextTokens: 8000, memoryBudgetMb: 8192, minQuality: 50, budgetLimitMinor: 5 }), now: T0,
  });
  assert.equal(r.outcome, 'selected');
  assert.equal(r.selected.candidateId, 'deepseek-v4');
});

// ---------------------------------------------------------------------------
// Local-only and sensitivity
// ---------------------------------------------------------------------------

test('local-only sensitivity keeps work local even when remote candidates are better or cheaper', () => {
  const localOnly = decideProviderRoute({
    inventory: preferenceInventory(),
    request: request({ sensitivity: 'confidential', preference: 'quality' }), now: T0,
  });
  assert.equal(localOnly.outcome, 'selected');
  assert.equal(localOnly.localOnly, true);
  assert.equal(localOnly.selected.candidateId, 'cheap');
  assert.ok(localOnly.selected.locality === 'local');
  assert.deepEqual(localOnly.rejected.map((x) => [x.candidateId, x.code]), [
    ['premium', 'local_only'], ['value', 'local_only'],
  ]);

  const remoteOnly = decideProviderRoute({
    inventory: [preferenceInventory()[0], preferenceInventory()[1]],
    request: request({ sensitivity: 'confidential' }), now: T0,
  });
  assert.equal(remoteOnly.outcome, 'blocked');
  assert.equal(remoteOnly.selected, null);
  assert.ok(remoteOnly.blockers.every((b) => b.code === 'local_only'));
  assert.ok(remoteOnly.rejected.every((x) => x.code === 'local_only'));
  assert.ok(remoteOnly.options.some((o) => o.code === 'enable_local_model'));
  assert.ok(!remoteOnly.options.some((o) => /remote|cloud|api/i.test(o.code)));
  assert.match(remoteOnly.reason, /local-only/);

  for (const sensitivity of ['confidential', 'highly_confidential', 'restricted']) {
    const r = decideProviderRoute({
      inventory: [candidate()], request: request({ sensitivity }), now: T0,
    });
    assert.equal(r.outcome, 'blocked', sensitivity);
    assert.equal(r.blockers[0].code, 'local_only', sensitivity);
  }
  // public and internal are not local-only by themselves.
  for (const sensitivity of ['public', 'internal']) {
    const r = decideProviderRoute({
      inventory: [candidate()], request: request({ sensitivity }), now: T0,
    });
    assert.equal(r.outcome, 'selected', sensitivity);
  }
  // request- or policy-level localOnly is equally binding.
  for (const [req, policy] of [[{ localOnly: true }, {}], [{}, { localOnly: true }]]) {
    const r = decideProviderRoute({
      inventory: [candidate()], request: request(req), policy, now: T0,
    });
    assert.equal(r.outcome, 'blocked');
    assert.equal(r.blockers[0].code, 'local_only');
  }
});

test('local-only work waits for a local candidate in cooldown instead of switching to remote', () => {
  const inv = preferenceInventory();
  const local = inv.find((e) => e.id === 'cheap');
  const state = failureState(local, 'temporary_failure');
  const r = decideProviderRoute({
    inventory: inv, request: request({ sensitivity: 'confidential' }), runtime: state, now: T0,
  });
  assert.equal(r.outcome, 'wait');
  assert.equal(r.selected, null);
  assert.equal(r.waitUntil, at(DEFAULT_COOLDOWN_MS));
  assert.ok(r.blockers.some((b) => b.code === 'local_only'));
  assert.ok(r.blockers.some((b) => b.code === 'temporary_failure' && b.retryAt === at(DEFAULT_COOLDOWN_MS)));
  assert.ok(r.options.some((o) => o.code === 'wait' && o.retryAt === at(DEFAULT_COOLDOWN_MS)));
  assert.ok(r.options.some((o) => o.code === 'enable_local_model'));
  assert.ok(!r.rejected.some((x) => x.code === 'lower_ranked'));

  const after = decideProviderRoute({
    inventory: inv, request: request({ sensitivity: 'confidential' }), runtime: state, now: at(DEFAULT_COOLDOWN_MS),
  });
  assert.equal(after.outcome, 'selected');
  assert.equal(after.selected.candidateId, 'cheap');
});

// ---------------------------------------------------------------------------
// Strict selection
// ---------------------------------------------------------------------------

test('strict selection uses only the explicit model and never switches to an eligible alternative', () => {
  const inv = preferenceInventory();
  const strict = decideProviderRoute({
    inventory: inv, request: request({ mode: 'strict', modelId: 'value-1', preference: 'quality' }), now: T0,
  });
  assert.equal(strict.outcome, 'selected');
  assert.equal(strict.selected.candidateId, 'value'); // even though Auto/quality would pick premium
  assert.equal(strict.mode, 'strict');
  assert.equal(strict.strict.requestedModelId, 'value-1');
  assert.equal(strict.strict.matchedCandidateId, 'value');
  assert.equal(strict.strict.fixed, true);
  assert.deepEqual(strict.rejected.map((x) => x.code), ['strict_model_fixed', 'strict_model_fixed']);
  assert.match(strict.reason, /Strict explicit selection/);

  const blocked = decideProviderRoute({
    inventory: inv, request: request({ mode: 'strict', modelId: 'value-1' }), now: T0,
    runtime: failureState(inv[1], 'quota_exhausted'),
  });
  assert.equal(blocked.outcome, 'blocked');
  assert.equal(blocked.selected, null);
  assert.equal(blocked.blockers[0].code, 'quota_exhausted');
  assert.equal(blocked.rejected.find((x) => x.candidateId === 'value').code, 'quota_exhausted');
  assert.ok(blocked.rejected.some((x) => x.candidateId === 'premium' && x.code === 'strict_model_fixed'));
  assert.ok(blocked.options.some((o) => o.code === 'switch_to_auto' && o.requiresOwner === true));
  assert.ok(!blocked.options.some((o) => o.code === 'wait'));
});

test('strict by id also matches; a missing or ambiguous explicit model is blocked, not substituted', () => {
  const inv = preferenceInventory();
  const byId = decideProviderRoute({
    inventory: inv, request: request({ mode: 'strict', modelId: 'premium' }), now: T0,
  });
  assert.equal(byId.outcome, 'selected');
  assert.equal(byId.selected.candidateId, 'premium');

  const missing = decideProviderRoute({
    inventory: inv, request: request({ mode: 'strict', modelId: 'not-installed-model' }), now: T0,
  });
  assert.equal(missing.outcome, 'blocked');
  assert.equal(missing.selected, null);
  assert.equal(missing.blockers[0].code, 'strict_model_not_found');
  assert.ok(missing.options.some((o) => o.code === 'choose_explicit_model'));
  assert.ok(missing.options.some((o) => o.code === 'switch_to_auto' && o.requiresOwner === true));

  const duplicateA = candidate({ id: 'dup-a', provider: 'A', model: 'same-model' });
  const duplicateB = candidate({ id: 'dup-b', provider: 'B', model: 'same-model' });
  const ambiguous = decideProviderRoute({
    inventory: [duplicateA, duplicateB],
    request: request({ mode: 'strict', modelId: 'same-model' }), now: T0,
  });
  assert.equal(ambiguous.outcome, 'blocked');
  assert.equal(ambiguous.selected, null);
  assert.equal(ambiguous.blockers[0].code, 'strict_model_ambiguous');
  assert.deepEqual([...ambiguous.blockers[0].candidateIds], ['dup-a', 'dup-b']);

  const narrowed = decideProviderRoute({
    inventory: [duplicateA, duplicateB],
    request: request({ mode: 'strict', modelId: 'same-model', provider: 'B' }), now: T0,
  });
  assert.equal(narrowed.outcome, 'selected');
  assert.equal(narrowed.selected.candidateId, 'dup-b');

  assert.throws(
    () => decideProviderRoute({ inventory: inv, request: request({ mode: 'strict' }), now: T0 }),
    (e) => e instanceof ProviderRoutingError && e.code === 'provider_routing/missing_explicit_model',
  );
});

// ---------------------------------------------------------------------------
// Failure classes, cooldown, retry limits
// ---------------------------------------------------------------------------

test('quota exhaustion is distinct, waits for the provider reset, and never evades subscription limits', () => {
  const quota = candidate({ id: 'quota-1', provider: 'QuotaProvider', model: 'quota-model' });
  const alt = candidate({ id: 'alt-1', provider: 'AltProvider', model: 'alt-model' });
  const resetAt = at(3_600_000);
  const state = failureState(quota, 'quota_exhausted', { retryAt: resetAt });

  const auto = decideProviderRoute({ inventory: [quota, alt], request: request(), runtime: state, now: T0 });
  assert.equal(auto.outcome, 'selected');
  assert.equal(auto.selected.candidateId, 'alt-1');
  const rejected = auto.rejected.find((x) => x.candidateId === 'quota-1');
  assert.equal(rejected.code, 'quota_exhausted');
  assert.equal(rejected.retryAt, resetAt);
  assert.ok(rejected.codes.includes('quota_exhausted'));

  const strict = decideProviderRoute({
    inventory: [quota, alt], request: request({ mode: 'strict', modelId: 'quota-model' }), runtime: state, now: T0,
  });
  assert.equal(strict.outcome, 'wait');
  assert.equal(strict.selected, null);
  assert.equal(strict.waitUntil, resetAt);
  assert.equal(strict.rejected.find((x) => x.candidateId === 'quota-1').code, 'quota_exhausted');
  assert.ok(strict.options.some((o) => o.code === 'wait' && o.retryAt === resetAt));
  assert.ok(strict.options.some((o) => o.code === 'switch_to_auto' && o.requiresOwner === true));
  assert.ok(!strict.options.some((o) => /rotat|bypass|evade|another.?account|extra.?account/i.test(o.code)));

  // Before the reset the quota is still blocking; at the reset it can be retried.
  const beforeReset = decideProviderRoute({
    inventory: [quota], request: request({ mode: 'strict', modelId: 'quota-model' }), runtime: state, now: at(3_600_000 - 1),
  });
  assert.equal(beforeReset.outcome, 'wait');
  const atReset = decideProviderRoute({
    inventory: [quota], request: request({ mode: 'strict', modelId: 'quota-model' }), runtime: state, now: resetAt,
  });
  assert.equal(atReset.outcome, 'selected');
  assert.equal(atReset.selected.candidateId, 'quota-1');

  // Unknown reset time: no retry is offered and no wait is promised.
  const unknownReset = failureState(quota, 'quota_exhausted');
  const blocked = decideProviderRoute({
    inventory: [quota, alt], request: request({ mode: 'strict', modelId: 'quota-model' }),
    runtime: unknownReset, now: at(30 * 24 * 3_600_000),
  });
  assert.equal(blocked.outcome, 'blocked');
  assert.equal(blocked.blockers[0].code, 'quota_exhausted');
  assert.equal(blocked.blockers[0].waitable, false);
  assert.ok(!blocked.options.some((o) => o.code === 'wait'));
  assert.ok(blocked.options.some((o) => o.code === 'review_quota' && o.requiresOwner === true));
  assert.ok(!blocked.options.some((o) => /rotat|bypass|evade|another.?account|extra.?account/i.test(o.code)));
});

test('expired subscription and invalid credentials are distinct, non-retryable classes with owner options', () => {
  const entry = candidate();
  const expiredState = failureState(entry, 'subscription_expired');
  const expired = decideProviderRoute({
    inventory: [entry], request: request(), runtime: expiredState, now: at(365 * 24 * 3_600_000),
  });
  assert.equal(expired.outcome, 'blocked');
  assert.equal(expired.selected, null);
  assert.equal(expired.blockers[0].code, 'subscription_expired');
  assert.ok(expired.options.some((o) => o.code === 'renew_subscription' && o.requiresOwner === true));

  const invalidState = failureState(entry, 'invalid_credentials');
  const invalid = decideProviderRoute({
    inventory: [entry], request: request(), runtime: invalidState, now: at(365 * 24 * 3_600_000),
  });
  assert.equal(invalid.outcome, 'blocked');
  assert.equal(invalid.blockers[0].code, 'invalid_credentials');
  assert.ok(invalid.options.some((o) => o.code === 'reauthenticate'));
  assert.notEqual(invalid.blockers[0].code, expired.blockers[0].code);
});

test('the four required failure classes are reported with four distinct blocker codes', () => {
  const entry = candidate();
  const expected = {
    quota_exhausted: 'quota_exhausted',
    subscription_expired: 'subscription_expired',
    temporary_failure: 'temporary_failure',
    invalid_credentials: 'invalid_credentials',
  };
  assert.ok(Object.keys(expected).every((k) => FAILURE_KINDS.includes(k)));
  const codes = new Set();
  for (const [kind, code] of Object.entries(expected)) {
    const state = failureState(entry, kind);
    const r = decideProviderRoute({ inventory: [entry], request: request(), runtime: state, now: T0 });
    assert.equal(r.outcome, kind === 'temporary_failure' ? 'wait' : 'blocked', kind);
    assert.equal(r.blockers[0].code, code, kind);
    codes.add(r.blockers[0].code);
  }
  assert.equal(codes.size, 4);
});

test('temporary failure obeys the provider cooldown, retry limit, custom retry-after and recovery on success', () => {
  const entry = candidate();
  const state = failureState(entry, 'temporary_failure');
  const now = decideProviderRoute({ inventory: [entry], request: request(), runtime: state, now: T0 });
  assert.equal(now.outcome, 'wait');
  assert.equal(now.waitUntil, at(DEFAULT_COOLDOWN_MS));
  assert.equal(now.blockers[0].code, 'temporary_failure');
  assert.equal(now.blockers[0].retryAt, at(DEFAULT_COOLDOWN_MS));
  assert.equal(now.blockers[0].waitable, true);
  assert.ok(now.options.some((o) => o.code === 'wait' && o.retryAt === at(DEFAULT_COOLDOWN_MS)));

  const oneMsBefore = decideProviderRoute({
    inventory: [entry], request: request(), runtime: state, now: at(DEFAULT_COOLDOWN_MS - 1),
  });
  assert.equal(oneMsBefore.outcome, 'wait');
  const atCooldown = decideProviderRoute({
    inventory: [entry], request: request(), runtime: state, now: at(DEFAULT_COOLDOWN_MS),
  });
  assert.equal(atCooldown.outcome, 'selected');
  assert.equal(atCooldown.selected.candidateId, entry.id);

  // Explicit Retry-After beyond the cooldown dominates.
  const longWait = failureState(entry, 'temporary_failure', { retryAfterMs: 600_000 });
  const custom = decideProviderRoute({
    inventory: [entry], request: request(), runtime: longWait, policy: { cooldownMs: 1000 }, now: at(300_000),
  });
  assert.equal(custom.outcome, 'wait');
  assert.equal(custom.waitUntil, at(600_000));

  // Retry limit: three failed attempts block further retries even long after the cooldown.
  let limited = createRoutingState();
  for (let i = 0; i < DEFAULT_MAX_RETRIES; i += 1) {
    limited = recordRoutingOutcome(limited, {
      candidateId: entry.id, provider: entry.provider, outcome: 'failure',
      kind: 'temporary_failure', at: at(i * 1000),
    });
  }
  assert.equal(limited.attempts[entry.id], DEFAULT_MAX_RETRIES);
  const blocked = decideProviderRoute({
    inventory: [entry], request: request(), runtime: limited, now: at(3_600_000),
  });
  assert.equal(blocked.outcome, 'blocked');
  assert.equal(blocked.blockers[0].code, 'retry_limit');
  assert.ok(blocked.options.some((o) => o.code === 'reset_retry_budget' && o.requiresOwner === true));
  assert.ok(!blocked.options.some((o) => o.code === 'wait'));

  // A successful attempt clears the failure and the attempt counter.
  const recovered = recordRoutingOutcome(limited, {
    candidateId: entry.id, provider: entry.provider, outcome: 'success', at: at(3_600_000),
  });
  assert.equal(recovered.attempts[entry.id], 0);
  assert.equal(recovered.failures[entry.id], undefined);
  const afterSuccess = decideProviderRoute({
    inventory: [entry], request: request(), runtime: recovered, now: at(3_600_000),
  });
  assert.equal(afterSuccess.outcome, 'selected');
  // recordRoutingOutcome is pure: the previous state is untouched.
  assert.equal(limited.attempts[entry.id], DEFAULT_MAX_RETRIES);
  assert.equal(limited.failures[entry.id].kind, 'temporary_failure');
});

test('rate-limited and offline states are separate waitable classes when a retry time is observed', () => {
  const entry = candidate({ status: { ...HEALTHY, rate_limited: true } });
  const rateLimited = decideProviderRoute({ inventory: [entry], request: request(), now: T0 });
  assert.equal(rateLimited.outcome, 'blocked');
  assert.equal(rateLimited.blockers[0].code, 'rate_limited');
  assert.ok(rateLimited.options.some((o) => o.code === 'wait_for_provider_reset'));

  const offline = decideProviderRoute({
    inventory: [candidate({ status: { ...HEALTHY, offline: true } })], request: request(), now: T0,
  });
  assert.equal(offline.blockers[0].code, 'offline');
  assert.ok(offline.options.some((o) => o.code === 'test_connection'));

  const rateState = failureState(candidate(), 'rate_limited', { retryAt: at(600_000) });
  const wait = decideProviderRoute({
    inventory: [candidate()], request: request(), runtime: rateState, now: T0,
  });
  assert.equal(wait.outcome, 'wait');
  assert.equal(wait.waitUntil, at(600_000));
  assert.equal(wait.blockers[0].code, 'rate_limited');
});

// ---------------------------------------------------------------------------
// Spend caps and budget
// ---------------------------------------------------------------------------

test('global spend cap, provider cap and task budget block precisely; zero-cost work respects overrun', () => {
  const entry = candidate();
  let state = recordRoutingOutcome(createRoutingState(), {
    candidateId: entry.id, provider: entry.provider, outcome: 'success', at: T0, costMinor: 100,
  });
  assert.equal(state.spend.totalMinor, 100);
  assert.equal(state.spend.byProvider[entry.provider], 100);
  assert.equal(state.spend.byCandidate[entry.id], 100);

  // estimated cost = ceil(5 * 2000 / 1000) = 10 → 110 > 105.
  const capped = decideProviderRoute({
    inventory: [entry], request: request({ estimatedTokens: 2000 }), policy: { spendCapMinor: 105 },
    runtime: state, now: T0,
  });
  assert.equal(capped.outcome, 'blocked');
  assert.equal(capped.blockers[0].code, 'spend_cap');
  assert.equal(capped.blockers[0].scope, 'global');
  assert.equal(capped.blockers[0].remainingMinor, 5);
  assert.ok(capped.options.some((o) => o.code === 'raise_spend_cap' && o.requiresOwner === true));

  // Exactly at the cap is allowed; no positive cost fits afterwards.
  const exact = decideProviderRoute({
    inventory: [entry], request: request({ estimatedTokens: 1000 }), policy: { spendCapMinor: 105 },
    runtime: state, now: T0,
  });
  assert.equal(exact.outcome, 'selected');
  const overCap = decideProviderRoute({
    inventory: [entry], request: request({ estimatedTokens: 1001 }), policy: { spendCapMinor: 105 },
    runtime: state, now: T0,
  });
  assert.equal(overCap.blockers[0].code, 'spend_cap');

  const local = candidate({
    id: 'local-one', provider: 'Local', model: 'local-1', locality: 'local', billingRoute: 'local',
    entitlement: { status: 'entitled' },
    metrics: { quality: 80, successRate: 0.9, availability: 0.98, latencyMs: 100, marginalCostPer1KMinor: 0 },
  });
  const atCap = recordRoutingOutcome(createRoutingState(), {
    candidateId: entry.id, provider: entry.provider, outcome: 'success', at: T0, costMinor: 105,
  });
  const zeroAllowed = decideProviderRoute({
    inventory: [local], request: request({ estimatedTokens: 5000 }), policy: { spendCapMinor: 105 },
    runtime: atCap, now: T0,
  });
  assert.equal(zeroAllowed.outcome, 'selected');
  const overrun = recordRoutingOutcome(atCap, {
    candidateId: entry.id, provider: entry.provider, outcome: 'success', at: T0, costMinor: 1,
  });
  const zeroBlocked = decideProviderRoute({
    inventory: [local], request: request({ estimatedTokens: 5000 }), policy: { spendCapMinor: 105 },
    runtime: overrun, now: T0,
  });
  assert.equal(zeroBlocked.outcome, 'blocked');
  assert.equal(zeroBlocked.blockers[0].code, 'spend_cap');

  // Per-provider cap.
  const providerState = recordRoutingOutcome(createRoutingState(), {
    candidateId: entry.id, provider: entry.provider, outcome: 'success', at: T0, costMinor: 20,
  });
  const providerCapped = decideProviderRoute({
    inventory: [entry], request: request({ estimatedTokens: 1000 }),
    policy: { providerSpendCapsMinor: { DeepSeek: 24 } }, runtime: providerState, now: T0,
  });
  assert.equal(providerCapped.outcome, 'blocked');
  assert.equal(providerCapped.blockers[0].code, 'spend_cap');
  assert.equal(providerCapped.blockers[0].scope, 'provider');
  assert.equal(providerCapped.blockers[0].remainingMinor, 4);
  const providerFits = decideProviderRoute({
    inventory: [entry], request: request({ estimatedTokens: 800 }),
    policy: { providerSpendCapsMinor: { DeepSeek: 24 } }, runtime: providerState, now: T0,
  });
  assert.equal(providerFits.outcome, 'selected');

  // Task budget is separate from the long-lived spend cap.
  const overBudget = decideProviderRoute({
    inventory: [entry], request: request({ estimatedTokens: 1000, budgetLimitMinor: 4 }), now: T0,
  });
  assert.equal(overBudget.blockers[0].code, 'budget_exceeded');
  assert.equal(overBudget.blockers[0].estimatedCostMinor, 5);
  const fitsBudget = decideProviderRoute({
    inventory: [entry], request: request({ estimatedTokens: 1000, budgetLimitMinor: 5 }), now: T0,
  });
  assert.equal(fitsBudget.outcome, 'selected');

  // Cost estimation rounds up to whole minor units.
  const fractional = candidate({ metrics: { ...DEFAULT_METRICS, marginalCostPer1KMinor: 1.5 } });
  const rounded = decideProviderRoute({
    inventory: [fractional], request: request({ estimatedTokens: 1001 }), now: T0,
  });
  assert.equal(rounded.selected.estimatedCostMinor, 2);
});

// ---------------------------------------------------------------------------
// No candidate / explanations / options
// ---------------------------------------------------------------------------

test('no candidate: exact blockers are explained and only owner options are offered', () => {
  const empty = decideProviderRoute({ inventory: [], request: request(), now: T0 });
  assert.equal(empty.outcome, 'blocked');
  assert.equal(empty.selected, null);
  assert.equal(empty.blockers[0].code, 'no_candidates');
  assert.match(empty.reason, /inventory is empty/);
  assert.ok(empty.options.some((o) => o.code === 'add_provider'));
  assert.deepEqual(empty.rejected, []);
  assert.equal(empty.waitUntil, null);

  const mixed = decideProviderRoute({
    inventory: [
      candidate({ contextLimit: 4000 }),
      candidate({ id: 'no-caps', provider: 'Other', model: 'no-caps', capabilities: [] }),
    ],
    request: request(), now: T0,
  });
  assert.equal(mixed.outcome, 'blocked');
  assert.equal(mixed.selected, null);
  const codes = mixed.blockers.map((b) => b.code);
  assert.ok(codes.includes('context_exceeded'));
  assert.ok(codes.includes('missing_capability'));
  assert.equal(mixed.rejected.length, 2);
  assert.ok(mixed.options.some((o) => o.code === 'reduce_context'));
  assert.ok(mixed.options.some((o) => o.code === 'choose_capable_provider'));
  assert.ok(mixed.reason.length <= 260);
  assert.match(mixed.reason, /No eligible candidate/);
  for (const option of mixed.options) {
    assert.ok(OPTION_CODES.includes(option.code));
    assert.equal(typeof option.requiresOwner, 'boolean');
  }
  for (const rejected of mixed.rejected) {
    assert.ok(REJECTION_CODES.includes(rejected.code));
    assert.ok(Array.isArray(rejected.codes) && rejected.codes.includes(rejected.code));
    assert.equal(typeof rejected.reason, 'string');
  }
});

// ---------------------------------------------------------------------------
// Handoff only from a reconciled checkpoint
// ---------------------------------------------------------------------------

function checkpoint(overrides = {}) {
  return {
    id: 'cp-1',
    runId: 'run-1',
    revision: 3,
    baseCommit: 'b392528',
    goal: 'Ship B2 routing',
    changedFiles: ['src/providerRouting.js'],
    acceptedDecisions: ['pure module'],
    evidence: ['tests pass'],
    outstandingQuestions: [],
    resourceOwnership: { taskId: 'b2-provider-routing' },
    nextStep: 'continue implementation',
    reconciled: true,
    reconciledAt: at(-60_000),
    ...overrides,
  };
}

test('checkpoint reconciliation is validated and the handoff summary strips credentials', () => {
  const cp = checkpoint({
    apiKey: 'sk-live-should-not-leak',
    nested: { token: 'top-secret-token', ok: true },
    note: 'Authorization: Bearer abcdefghijk',
  });
  const good = validateReconciledCheckpoint(cp, { now: T0 });
  assert.equal(good.reconciled, true);
  assert.deepEqual(good.blockers, []);
  assert.equal(good.checkpoint.id, 'cp-1');
  assert.ok(good.checkpoint.omittedFields.includes('apiKey'));
  assert.ok(good.checkpoint.omittedFields.includes('nested.token'));
  assert.ok(good.checkpoint.omittedFields.includes('note'));
  assert.equal(good.checkpoint.note, '[REDACTED]');
  assert.equal(JSON.stringify(good.checkpoint).includes('sk-live'), false);
  assert.equal(JSON.stringify(good.checkpoint).includes('top-secret-token'), false);

  const notReconciled = validateReconciledCheckpoint(checkpoint({ reconciled: false }), { now: T0 });
  assert.equal(notReconciled.reconciled, false);
  assert.equal(notReconciled.blockers[0].code, 'checkpoint_not_reconciled');
  assert.equal(notReconciled.checkpoint, null);

  const missingTime = validateReconciledCheckpoint(checkpoint({ reconciledAt: undefined }), { now: T0 });
  assert.equal(missingTime.reconciled, false);
  assert.ok(missingTime.blockers.some((b) => b.code === 'checkpoint_reconciliation_time_missing'));

  const unresolved = validateReconciledCheckpoint(checkpoint({
    unresolvedAttempts: [{ id: 'attempt-1' }],
    outstandingCharges: [{ id: 'charge-1' }],
    uncertainExternalActions: [{ id: 'action-1' }],
  }), { now: T0 });
  assert.equal(unresolved.reconciled, false);
  assert.equal(unresolved.blockers.filter((b) => b.code === 'checkpoint_not_reconciled').length, 3);

  const future = validateReconciledCheckpoint(checkpoint({ reconciledAt: at(60_000) }), { now: T0 });
  assert.equal(future.reconciled, false);
  assert.ok(future.blockers.some((b) => b.code === 'checkpoint_invalid' && b.field === 'reconciledAt'));

  const missing = validateReconciledCheckpoint(null, { now: T0 });
  assert.equal(missing.reconciled, false);
  assert.equal(missing.blockers[0].code, 'checkpoint_missing');

  const incomplete = validateReconciledCheckpoint(checkpoint({ id: '', revision: undefined, baseCommit: '' }), { now: T0 });
  assert.equal(incomplete.reconciled, false);
  assert.equal(incomplete.blockers.filter((b) => b.code === 'checkpoint_invalid').length, 3);
});

test('planProviderHandoff requires a reconciled checkpoint and routes only to an eligible destination', () => {
  const inv = preferenceInventory();
  const plan = planProviderHandoff({
    checkpoint: checkpoint(), fromCandidateId: 'premium', inventory: inv, request: request(), now: T0,
  });
  assert.equal(plan.schema, PROVIDER_ROUTING_HANDOFF_SCHEMA);
  assert.equal(plan.allowed, true);
  assert.equal(plan.outcome, 'selected');
  assert.equal(plan.code, 'handoff_authorized');
  assert.equal(plan.from.candidateId, 'premium');
  assert.equal(plan.to.candidateId, 'cheap'); // source excluded even though it wins Auto/quality
  assert.equal(plan.checkpoint.id, 'cp-1');
  assert.equal(plan.route.selected.candidateId, 'cheap');
  assert.ok(!plan.route.eligibleCandidateIds.includes('premium'));
  assert.match(plan.reason, /Reconciled checkpoint/);
  assert.ok(Object.isFrozen(plan));

  const refused = planProviderHandoff({
    checkpoint: checkpoint({ reconciled: false }), fromCandidateId: 'premium', inventory: inv,
    request: request(), now: T0,
  });
  assert.equal(refused.allowed, false);
  assert.equal(refused.outcome, 'blocked');
  assert.equal(refused.code, 'handoff_checkpoint_unreconciled');
  assert.equal(refused.route, null);
  assert.equal(refused.to, null);
  assert.ok(refused.blockers.every((b) => b.code === 'handoff_checkpoint_unreconciled'));
  assert.ok(refused.options.some((o) => o.code === 'reconcile_checkpoint'));

  const unreconciledDetails = planProviderHandoff({
    checkpoint: checkpoint({ unresolvedAttempts: ['a'] }), fromCandidateId: 'premium', inventory: inv,
    request: request(), now: T0,
  });
  assert.equal(unreconciledDetails.allowed, false);
  assert.ok(unreconciledDetails.blockers.some((b) => b.detail === 'checkpoint_not_reconciled'));

  const noDestination = planProviderHandoff({
    checkpoint: checkpoint(), fromCandidateId: 'premium', inventory: [inv[0]], request: request(), now: T0,
  });
  assert.equal(noDestination.allowed, false);
  assert.equal(noDestination.outcome, 'blocked');
  assert.equal(noDestination.code, 'handoff_no_eligible_destination');
  assert.equal(noDestination.route.blockers[0].code, 'no_candidates');

  const localOnly = planProviderHandoff({
    checkpoint: checkpoint(), fromCandidateId: 'premium',
    inventory: [inv[0], inv[1]], request: request({ sensitivity: 'confidential' }), now: T0,
  });
  assert.equal(localOnly.allowed, false);
  assert.equal(localOnly.outcome, 'blocked');
  assert.ok(localOnly.route.blockers.every((b) => b.code === 'local_only'));
  assert.ok(localOnly.options.some((o) => o.code === 'enable_local_model'));
});

test('a mid-task Auto switch blocks unless the checkpoint is reconciled; leaving the same candidate needs no handoff', () => {
  const inv = preferenceInventory(); // Auto/balanced would select "value" (a switch from "premium")
  const blocked = decideProviderRoute({
    inventory: inv, request: request({
      continueFrom: { candidateId: 'premium', checkpoint: checkpoint({ reconciled: false }) },
    }), now: T0,
  });
  assert.equal(blocked.outcome, 'blocked');
  assert.equal(blocked.selected, null);
  assert.equal(blocked.handoff.required, true);
  assert.equal(blocked.handoff.allowed, false);
  assert.equal(blocked.blockers[0].code, 'handoff_checkpoint_unreconciled');
  assert.ok(blocked.options.some((o) => o.code === 'reconcile_checkpoint'));
  assert.ok(blocked.rejected.every((x) => x.code === 'handoff_checkpoint_unreconciled' || x.code !== 'lower_ranked'));

  const allowed = decideProviderRoute({
    inventory: inv, request: request({
      continueFrom: { candidateId: 'premium', checkpoint: checkpoint() },
    }), now: T0,
  });
  assert.equal(allowed.outcome, 'selected');
  assert.equal(allowed.selected.candidateId, 'value');
  assert.equal(allowed.handoff.required, true);
  assert.equal(allowed.handoff.allowed, true);
  assert.equal(allowed.handoff.checkpoint.id, 'cp-1');
  assert.equal(allowed.handoff.fromCandidateId, 'premium');
  assert.equal(allowed.handoff.toCandidateId, 'value');

  // When the selected candidate is still the current one there is no handoff.
  const same = decideProviderRoute({
    inventory: inv, request: request({
      preference: 'quality', continueFrom: { candidateId: 'premium', checkpoint: checkpoint({ reconciled: false }) },
    }), now: T0,
  });
  assert.equal(same.outcome, 'selected');
  assert.equal(same.selected.candidateId, 'premium');
  assert.equal(same.handoff, null);
});

// ---------------------------------------------------------------------------
// Determinism / purity / validation
// ---------------------------------------------------------------------------

test('decisions are deterministic, deep-frozen, non-mutating and use only the supplied clock', () => {
  const input = {
    inventory: preferenceInventory(),
    request: request({ preference: 'balanced' }),
    policy: { spendCapMinor: 1000 },
    runtime: null,
    now: T0,
  };
  const before = JSON.stringify(input);
  const a = decideProviderRoute(input);
  const b = decideProviderRoute(input);
  assert.deepEqual(a, b);
  assert.equal(JSON.stringify(a), JSON.stringify(b));
  assert.equal(JSON.stringify(input), before);
  assert.ok(Object.isFrozen(a));
  assert.ok(Object.isFrozen(a.selected));
  assert.throws(() => { a.selected = null; }, TypeError);

  const fromEpoch = decideProviderRoute({ ...input, now: T0_MS });
  assert.equal(fromEpoch.decidedAt, T0);
  assert.equal(fromEpoch.selected.candidateId, a.selected.candidateId);
  const farFuture = decideProviderRoute({ ...input, now: '2035-01-01T00:00:00.000Z' });
  assert.equal(farFuture.selected.candidateId, a.selected.candidateId);
  assert.notEqual(farFuture.decidedAt, a.decidedAt);

  const withRuntime = failureState(candidate(), 'temporary_failure');
  const frozenRuntime = JSON.stringify(withRuntime);
  decideProviderRoute({ inventory: [candidate()], request: request(), runtime: withRuntime, now: T0 });
  assert.equal(JSON.stringify(withRuntime), frozenRuntime);
  assert.ok(Object.isFrozen(withRuntime));
  assert.ok(Object.isFrozen(createRoutingState()));
});

test('invalid inputs fail loudly (missing clock, bad mode/preference, duplicate ids, unknown failure kind)', () => {
  const inv = preferenceInventory();
  const throwsCode = (fn, code) => assert.throws(fn, (e) => {
    assert.ok(e instanceof ProviderRoutingError, `expected ProviderRoutingError, got ${e?.name}: ${e?.message}`);
    assert.equal(e.code, code);
    return true;
  });
  throwsCode(() => decideProviderRoute({ inventory: inv, request: request() }), 'provider_routing/missing_clock');
  throwsCode(() => decideProviderRoute({ inventory: inv, request: request(), now: 'not-a-time' }), 'provider_routing/invalid_clock');
  throwsCode(() => decideProviderRoute({ inventory: 'nope', request: request(), now: T0 }), 'provider_routing/invalid_inventory');
  throwsCode(() => decideProviderRoute({ inventory: [candidate(), candidate()], request: request(), now: T0 }), 'provider_routing/invalid_inventory');
  throwsCode(() => decideProviderRoute({ inventory: inv, request: request({ preference: 'fastest' }), now: T0 }), 'provider_routing/invalid_request');
  throwsCode(() => decideProviderRoute({ inventory: inv, request: request({ mode: 'fallback' }), now: T0 }), 'provider_routing/invalid_request');
  throwsCode(() => decideProviderRoute({
    inventory: inv, request: request(), policy: { preference: 'wrong' }, now: T0,
  }), 'provider_routing/invalid_policy');
  throwsCode(() => decideProviderRoute({
    inventory: inv, request: request(),
    runtime: { failures: { 'value': { kind: 'made_up' } } }, now: T0,
  }), 'provider_routing/invalid_runtime');
  throwsCode(() => recordRoutingOutcome(createRoutingState(), {
    candidateId: 'x', provider: 'X', outcome: 'failure', kind: 'temporary_failure',
  }), 'provider_routing/invalid_outcome');
  assert.equal(PREFERENCES.length, 3);
});
