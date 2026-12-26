// V7 B2 — read-only provider-routing explanation API tests.
//
// Synthetic fixtures only: temp SQLite through the normal migrations, temp
// dataDir, fixed injected clock and (for the auth case) the loopback test IdP.
// No real provider, network, spend, credential or owner data is touched.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import {
  PROVIDER_ROUTING_EXPLANATION_SCHEMA, ROUTING_EXPLAIN_LIMITS, ROUTING_EXPLAIN_QUERY_FIELDS,
  ProviderRoutingExplainError, parseRoutingExplainQuery, explainProviderRouting,
} from '../src/providerRoutingExplain.js';
import { decideProviderRoute } from '../../../packages/shall-product/src/providerRouting.js';
import { V7_ROUTING_STATE_KEY } from '../src/v7RoutingTeamRuntime.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';

const T = (value) => Date.parse(value);
const BASE = T('2026-06-01T00:00:00Z');
const iso = (ms) => new Date(ms).toISOString();
const METRICS = Object.freeze({
  quality: 80, successRate: 0.9, availability: 0.98, latencyMs: 1200, marginalCostPer1KMinor: 5,
});
const EMPTY_RUNTIME = Object.freeze({
  schema: 'shall.providerRouting.state.v1', failures: {}, attempts: {},
  spend: { totalMinor: 0, byProvider: {}, byCandidate: {} },
});
const SYNTHETIC_NOTE = 'sentinel-private-observation-w727-not-a-credential';
const SYNTHETIC_SECRET_KEY_FIELD = 'sk-w727-synthetic-not-real';

async function request(app, method, path, body, headers = {}) {
  const init = { method, headers: { ...headers } };
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const res = await app.request(`http://localhost${path}`, init);
  let json = null;
  try { json = await res.json(); } catch { /* non-JSON */ }
  return { res, status: res.status, body: json };
}

function makeRuntime({ ...extra } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'shall-v7rex-'));
  const clock = { now: BASE };
  const runtime = createApp({
    dbPath: join(dir, 'v7rex.db'), dataDir: dir, autoStartScheduler: false,
    v7Now: () => clock.now, v7HostResourceFacts: () => ({}), ...extra,
  });
  return { runtime, dir, clock };
}

function closeRuntime(ctx) {
  try { ctx.runtime?.db?.close(); } catch { /* already closed */ }
  try { rmSync(ctx.dir, { recursive: true, force: true }); } catch { /* ignore */ }
}

function stateJson(db, key) {
  const row = db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(key);
  return row ? row.value_json : null;
}

function routingEntries() {
  const baseStatus = { installed: true, running: true, authenticated: true, compatible: true, healthy: true };
  return [
    {
      id: 'remote-a', provider: 'DeepSeek', model: 'ds-1', version: '1.0.0', digest: 'sha256:aaa',
      locality: 'remote', billingRoute: 'api',
      entitlement: { status: 'entitled', basis: 'api_contract', checkedAt: iso(BASE) },
      capabilities: ['coding'], tools: ['edit'], contextLimit: 128000, memoryFootprintMb: 2048,
      status: baseStatus,
      metrics: { ...METRICS, quality: 88, successRate: 0.93, availability: 0.99, latencyMs: 900, marginalCostPer1KMinor: 5 },
      lastCheckAt: iso(BASE),
    },
    {
      id: 'remote-b', provider: 'Other', model: 'o-1', locality: 'remote', billingRoute: 'api',
      entitlement: { status: 'entitled', basis: 'api_contract' },
      capabilities: ['coding'], tools: ['edit'], contextLimit: 128000, memoryFootprintMb: 2048,
      status: baseStatus,
      metrics: { ...METRICS, quality: 79, successRate: 0.9, availability: 0.97, latencyMs: 1500, marginalCostPer1KMinor: 8 },
    },
    {
      id: 'remote-chat', provider: 'Chat', model: 'c-1', locality: 'remote', billingRoute: 'api',
      entitlement: { status: 'entitled', basis: 'chat_subscription' },
      capabilities: ['coding'], tools: ['edit'], contextLimit: 128000, memoryFootprintMb: 2048,
      status: baseStatus,
      metrics: { ...METRICS, quality: 90, successRate: 0.95, availability: 0.99, latencyMs: 500, marginalCostPer1KMinor: 1 },
    },
    {
      id: 'remote-no-entitlement', provider: 'Unverified', model: 'u-1', locality: 'remote', billingRoute: 'subscription',
      capabilities: ['coding'], tools: ['edit'], contextLimit: 128000, memoryFootprintMb: 2048,
      status: baseStatus,
      metrics: { ...METRICS, quality: 99, successRate: 0.97, availability: 0.99, latencyMs: 400, marginalCostPer1KMinor: 1 },
    },
    {
      id: 'local-q', provider: 'Local', model: 'qwen', locality: 'local', billingRoute: 'local',
      capabilities: ['coding'], tools: ['edit'], contextLimit: 32000, memoryFootprintMb: 4096,
      status: baseStatus,
      metrics: { ...METRICS, quality: 70, successRate: 0.85, availability: 0.95, latencyMs: 2000, marginalCostPer1KMinor: 0 },
    },
  ];
}

function httpEntries() {
  const entries = routingEntries();
  entries[0].apiKey = SYNTHETIC_SECRET_KEY_FIELD; // ignored by normalizeInventoryEntry
  entries.push({
    id: 'failing', provider: 'Flaky', model: 'f-1', locality: 'remote', billingRoute: 'api',
    entitlement: { status: 'entitled', basis: 'api_contract' },
    capabilities: ['coding'], tools: ['edit'], contextLimit: 128000, memoryFootprintMb: 2048,
    status: { installed: true, running: true, authenticated: true, compatible: true, healthy: true },
    metrics: { ...METRICS, quality: 92, successRate: 0.91, availability: 0.96, latencyMs: 700, marginalCostPer1KMinor: 2 },
    // This synthetic private note is persisted but must never be echoed by /explain.
    failure: { kind: 'temporary_failure', at: iso(BASE), retryAfterMs: 60_000, message: SYNTHETIC_NOTE },
  });
  return entries;
}

function allKeys(value, out = []) {
  if (Array.isArray(value)) for (const item of value) allKeys(item, out);
  else if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) { out.push(key); allKeys(child, out); }
  }
  return out;
}

function expectExplainError(fn, code) {
  assert.throws(fn, (error) => {
    assert.ok(error instanceof ProviderRoutingExplainError, `expected ProviderRoutingExplainError, got ${error?.name}`);
    assert.equal(error.code, code);
    assert.equal(error.status, 400);
    return true;
  });
}

// ---------------------------------------------------------------------------
// 1. Query parser — allow-list, strict types and tight bounds
// ---------------------------------------------------------------------------

test('explain query parser: allow-listed fields map to a pure request; unknown/repeated/empty/malformed/over-bound input is a 400 explain error', () => {
  assert.deepEqual(parseRoutingExplainQuery(''), { request: {}, now: null });
  assert.deepEqual(parseRoutingExplainQuery(new URLSearchParams()), { request: {}, now: null });
  assert.deepEqual(
    parseRoutingExplainQuery('?mode=auto&preference=economy&sensitivity=internal&localOnly=true&now=1700000000000'),
    {
      request: { mode: 'auto', preference: 'economy', sensitivity: 'internal', localOnly: true },
      now: 1_700_000_000_000,
    },
  );
  const full = parseRoutingExplainQuery([
    'mode=strict', 'modelId=ds-1', 'provider=DeepSeek', 'preference=quality', 'sensitivity=public',
    'localOnly=0', 'requiredCapabilities=coding,review', 'requiredTools=edit,test',
    'contextTokens=32000', 'memoryBudgetMb=8192', 'minQuality=70', 'budgetLimitMinor=250',
    'estimatedTokens=1200', 'excludeCandidateIds=s1,s2', 'now=2026-06-01T00:00:00.000Z',
  ].join('&'));
  assert.deepEqual(full, {
    request: {
      mode: 'strict', modelId: 'ds-1', provider: 'DeepSeek', preference: 'quality', sensitivity: 'public',
      localOnly: false, requiredCapabilities: ['coding', 'review'], requiredTools: ['edit', 'test'],
      contextTokens: 32000, memoryBudgetMb: 8192, minQuality: 70, budgetLimitMinor: 250,
      estimatedTokens: 1200, excludeCandidateIds: ['s1', 's2'],
    },
    now: '2026-06-01T00:00:00.000Z',
  });
  // Boundary values are accepted.
  assert.equal(parseRoutingExplainQuery('minQuality=0&contextTokens=0&estimatedTokens=0').request.minQuality, 0);
  assert.equal(parseRoutingExplainQuery(`contextTokens=${ROUTING_EXPLAIN_LIMITS.maxContextTokens}`).request.contextTokens, 100_000_000);
  assert.equal(
    parseRoutingExplainQuery(`excludeCandidateIds=${Array.from({ length: 32 }, (_, i) => `c${i}`).join(',')}`)
      .request.excludeCandidateIds.length,
    32,
  );

  expectExplainError(() => parseRoutingExplainQuery(`apiKey=${SYNTHETIC_SECRET_KEY_FIELD}`), 'routing_explain/unknown_query_field');
  expectExplainError(() => parseRoutingExplainQuery('ownerId=owner'), 'routing_explain/unknown_query_field');
  expectExplainError(() => parseRoutingExplainQuery('mode=auto&mode=strict'), 'routing_explain/duplicate_query_field');
  expectExplainError(() => parseRoutingExplainQuery('requiredTools='), 'routing_explain/empty_value');
  expectExplainError(() => parseRoutingExplainQuery('requiredTools=%20'), 'routing_explain/empty_value');
  expectExplainError(() => parseRoutingExplainQuery('localOnly=yes'), 'routing_explain/invalid_boolean');
  expectExplainError(() => parseRoutingExplainQuery('mode=best'), 'routing_explain/invalid_enum');
  expectExplainError(() => parseRoutingExplainQuery('preference=cheapest'), 'routing_explain/invalid_enum');
  expectExplainError(() => parseRoutingExplainQuery('sensitivity=secret'), 'routing_explain/invalid_enum');
  expectExplainError(() => parseRoutingExplainQuery('contextTokens=1.5'), 'routing_explain/invalid_integer');
  expectExplainError(() => parseRoutingExplainQuery('contextTokens=-1'), 'routing_explain/invalid_integer');
  expectExplainError(() => parseRoutingExplainQuery('contextTokens=1e7'), 'routing_explain/invalid_integer');
  expectExplainError(() => parseRoutingExplainQuery('contextTokens=100000001'), 'routing_explain/value_out_of_bounds');
  expectExplainError(() => parseRoutingExplainQuery('memoryBudgetMb=10000001'), 'routing_explain/value_out_of_bounds');
  expectExplainError(() => parseRoutingExplainQuery('minQuality=101'), 'routing_explain/value_out_of_bounds');
  expectExplainError(() => parseRoutingExplainQuery('budgetLimitMinor=1000000001'), 'routing_explain/value_out_of_bounds');
  expectExplainError(() => parseRoutingExplainQuery('estimatedTokens=1000000001'), 'routing_explain/value_out_of_bounds');
  expectExplainError(() => parseRoutingExplainQuery('requiredTools=edit,,test'), 'routing_explain/invalid_list');
  expectExplainError(() => parseRoutingExplainQuery('requiredTools=' + 'x'.repeat(129)), 'routing_explain/value_too_long');
  expectExplainError(() => parseRoutingExplainQuery('provider=' + 'p'.repeat(121)), 'routing_explain/value_too_long');
  expectExplainError(() => parseRoutingExplainQuery('modelId=' + 'm'.repeat(201)), 'routing_explain/value_too_long');
  expectExplainError(() => parseRoutingExplainQuery('provider=a%00b'), 'routing_explain/invalid_text');
  expectExplainError(
    () => parseRoutingExplainQuery('excludeCandidateIds=' + Array.from({ length: 33 }, (_, i) => `c${i}`).join(',')),
    'routing_explain/list_too_long',
  );
  expectExplainError(() => parseRoutingExplainQuery('now=not-a-time'), 'routing_explain/invalid_now');
  expectExplainError(() => parseRoutingExplainQuery('now=2026-13-45T99:99:99Z'), 'routing_explain/invalid_now');
  expectExplainError(() => parseRoutingExplainQuery('now=' + '9'.repeat(65)), 'routing_explain/value_too_long');
  expectExplainError(() => parseRoutingExplainQuery('provider=' + 'p'.repeat(5000)), 'routing_explain/query_too_large');
  expectExplainError(
    () => parseRoutingExplainQuery(new URLSearchParams(Array.from({ length: 65 }, () => ['x', '1']))),
    'routing_explain/query_too_large',
  );
  expectExplainError(() => parseRoutingExplainQuery(42), 'routing_explain/invalid_query');
  // The rejected value is never echoed back in the error message.
  try { parseRoutingExplainQuery(`apiKey=${SYNTHETIC_SECRET_KEY_FIELD}`); } catch (error) {
    assert.ok(!error.message.includes(SYNTHETIC_SECRET_KEY_FIELD));
  }
  assert.deepEqual([...ROUTING_EXPLAIN_QUERY_FIELDS], [
    'mode', 'modelId', 'provider', 'preference', 'sensitivity', 'localOnly',
    'requiredCapabilities', 'requiredTools', 'contextTokens', 'memoryBudgetMb',
    'minQuality', 'budgetLimitMinor', 'estimatedTokens', 'excludeCandidateIds', 'now',
  ]);
});

// ---------------------------------------------------------------------------
// 2. Pure explanation — deterministic ranking + explicit exclusions
// ---------------------------------------------------------------------------

test('explain provider routing: Auto ranked[]/excluded[] match the pure decision, stay deterministic/frozen/non-mutating, and exclude request/blocked routes explicitly', () => {
  const inv = routingEntries();
  const policy = {};
  const runtime = EMPTY_RUNTIME;
  const request = {};
  const snapshot = JSON.stringify({ inv, policy, runtime, request });

  const decision = decideProviderRoute({ inventory: inv, policy, runtime, request, now: BASE });
  const explanation = explainProviderRouting({ inventory: inv, policy, runtime, request, now: BASE });
  const again = explainProviderRouting({ inventory: inv, policy, runtime, request, now: BASE });

  assert.equal(explanation.schema, PROVIDER_ROUTING_EXPLANATION_SCHEMA);
  assert.equal(explanation.schema, 'shall.providerRouting.explanation.v1');
  assert.equal(explanation.decisionSchema, decision.schema);
  assert.equal(explanation.decidedAt, iso(BASE));
  assert.equal(explanation.mode, decision.mode);
  assert.equal(explanation.preference, decision.preference);
  assert.equal(explanation.outcome, 'selected');
  assert.equal(explanation.reason, decision.reason);
  assert.deepEqual(explanation.selected, decision.selected);
  assert.deepEqual(explanation.gateEligibleCandidateIds, [...decision.eligibleCandidateIds]);
  assert.deepEqual(explanation.ranked.map((entry) => entry.candidateId), [...decision.eligibleCandidateIds]);
  assert.deepEqual(explanation.ranked.map((entry) => entry.rank), [1, 2, 3]);
  assert.equal(explanation.ranked[0].selected, true);
  assert.equal(explanation.ranked[0].selectable, true);
  assert.equal(explanation.ranked[0].score, decision.selected.score);
  assert.deepEqual(explanation.ranked.map((entry) => entry.selectable), [true, true, true]);
  assert.deepEqual(explanation.ranked.map((entry) => entry.reasonCode), ['selected', 'lower_ranked', 'lower_ranked']);
  for (const entry of explanation.ranked) {
    assert.equal(typeof entry.score, 'number');
    assert.equal(typeof entry.estimatedCostMinor, 'number');
  }
  const nonEligibleRejected = decision.rejected.filter((entry) => entry.code !== 'lower_ranked');
  assert.deepEqual(explanation.excluded.map((entry) => entry.candidateId), nonEligibleRejected.map((entry) => entry.candidateId));
  assert.deepEqual(explanation.excluded.map((entry) => entry.reasonCode), ['entitlement_unverified', 'entitlement_unverified']);
  assert.deepEqual(explanation.excluded.map((entry) => entry.reasonCodes), nonEligibleRejected.map((entry) => [...entry.codes]));
  assert.deepEqual(explanation.counts, {
    inventory: 5, evaluated: 5, eligible: 3, ranked: 3, excluded: 2, excludedByRequest: 0,
  });

  // Deterministic, frozen, and the caller-owned inputs were not mutated.
  assert.deepEqual(JSON.parse(JSON.stringify(again)), JSON.parse(JSON.stringify(explanation)));
  assert.equal(JSON.stringify(explanation), JSON.stringify(again));
  assert.equal(Object.isFrozen(explanation), true);
  assert.equal(Object.isFrozen(explanation.ranked), true);
  assert.equal(Object.isFrozen(explanation.ranked[0]), true);
  assert.equal(Object.isFrozen(explanation.excluded), true);
  assert.equal(JSON.stringify({ inv, policy, runtime, request }), snapshot);

  // Raw stored records (policy/runtime/inventory) are not part of the view.
  for (const key of ['inventory', 'policy', 'runtime', 'ownerId', 'tenantId']) {
    assert.equal(key in explanation, false, `explanation must not expose ${key}`);
  }
  const badKeys = allKeys(explanation).filter((key) => (
    /api[_-]?key|token(?!s)|secret|password|passwd|credential|authorization|cookie|private[_-]?key/i.test(key)
  ));
  assert.deepEqual(badKeys, []);

  // request.excludeCandidateIds is explicit even though the pure module filters
  // before evaluation; a non-existent id is not invented.
  const excluded = explainProviderRouting({
    inventory: inv, policy, runtime, request: { excludeCandidateIds: ['remote-a', 'no-such-id'] }, now: BASE,
  });
  assert.equal(excluded.selected.candidateId, 'remote-b');
  assert.deepEqual(excluded.ranked.map((entry) => entry.candidateId), ['remote-b', 'local-q']);
  assert.deepEqual(excluded.excluded.map((entry) => [entry.candidateId, entry.reasonCode]), [
    ['remote-chat', 'entitlement_unverified'],
    ['remote-no-entitlement', 'entitlement_unverified'],
    ['remote-a', 'excluded_by_request'],
  ]);
  assert.deepEqual(excluded.excluded.at(-1).reasonCodes, ['excluded_by_request']);
  assert.equal(excluded.counts.excludedByRequest, 1);
  assert.equal(excluded.counts.evaluated, 4);

  // All-blocked inventory: ranked is empty, every excluded candidate carries
  // the primary + full reason codes, and owner options come from the pure module.
  const blocked = explainProviderRouting({
    inventory: inv, policy: { blockedProviders: ['DeepSeek', 'Other', 'Chat', 'Unverified', 'Local'] },
    runtime, request: {}, now: BASE,
  });
  assert.equal(blocked.outcome, 'blocked');
  assert.deepEqual(blocked.ranked, []);
  assert.equal(blocked.selected, null);
  assert.equal(blocked.excluded.length, 5);
  assert.ok(blocked.excluded.every((entry) => entry.reasonCode === 'policy_provider_blocked'));
  assert.ok(blocked.excluded.every((entry) => entry.reasonCodes.includes('policy_provider_blocked')));
  assert.ok(blocked.options.some((option) => option.code === 'enable_provider'));
  assert.ok(blocked.blockers.length > 0);
});

// ---------------------------------------------------------------------------
// 3. Strict + local-only semantics in the explanation projection
// ---------------------------------------------------------------------------

test('explain strict/local-only: only the strict pick is ranked/selectable, other gate-eligible routes are explicit strict_model_fixed exclusions; local-only excludes every remote route', () => {
  const inv = routingEntries();
  const runtime = EMPTY_RUNTIME;
  const strict = explainProviderRouting({
    inventory: inv, policy: {}, runtime, request: { mode: 'strict', modelId: 'ds-1' }, now: BASE,
  });
  assert.equal(strict.outcome, 'selected');
  assert.equal(strict.selected.candidateId, 'remote-a');
  assert.deepEqual(strict.ranked.map((entry) => entry.candidateId), ['remote-a']);
  assert.equal(strict.ranked[0].selected, true);
  assert.equal(strict.ranked[0].reasonCode, 'selected');
  assert.deepEqual(strict.gateEligibleCandidateIds, ['remote-a', 'remote-b', 'local-q']);
  assert.equal(strict.excluded.length, 4);
  assert.deepEqual(strict.excluded.map((entry) => entry.reasonCode), [
    'strict_model_fixed', 'strict_model_fixed', 'strict_model_fixed', 'strict_model_fixed',
  ]);
  assert.equal(strict.excluded.some((entry) => entry.candidateId === 'remote-a'), false);
  assert.equal(strict.counts.ranked, 1);
  assert.equal(strict.counts.excluded, 4);

  // Strict explicit model missing from the inventory: blocked, no ranked route.
  const missing = explainProviderRouting({
    inventory: inv, policy: {}, runtime, request: { mode: 'strict', modelId: 'not-there' }, now: BASE,
  });
  assert.equal(missing.outcome, 'blocked');
  assert.equal(missing.selected, null);
  assert.deepEqual(missing.ranked, []);
  assert.ok(missing.blockers.some((blocker) => blocker.code === 'strict_model_not_found'));
  assert.ok(missing.options.some((option) => option.code === 'choose_explicit_model'));
  assert.ok(missing.options.some((option) => option.code === 'switch_to_auto'));

  // Local-only: waiting local beats any remote, and every remote exclusion says why.
  const local = explainProviderRouting({
    inventory: inv, policy: {}, runtime, request: { sensitivity: 'confidential' }, now: BASE,
  });
  assert.equal(local.outcome, 'selected');
  assert.equal(local.selected.candidateId, 'local-q');
  assert.equal(local.localOnly, true);
  assert.deepEqual(local.ranked.map((entry) => entry.candidateId), ['local-q']);
  assert.equal(local.excluded.length, 4);
  assert.ok(local.excluded.every((entry) => entry.reasonCodes.includes('local_only')));
  assert.deepEqual(local.excluded.map((entry) => entry.candidateId), [
    'remote-a', 'remote-b', 'remote-chat', 'remote-no-entitlement',
  ]);

  // Missing clock and invalid strict request still fail loudly through the pure module.
  assert.throws(
    () => explainProviderRouting({ inventory: inv, policy: {}, runtime, request: {}, now: undefined }),
    (error) => error?.code === 'provider_routing/missing_clock',
  );
  assert.throws(
    () => explainProviderRouting({ inventory: inv, policy: {}, runtime, request: { mode: 'strict' }, now: BASE }),
    (error) => error?.code === 'provider_routing/missing_explicit_model',
  );
});

// ---------------------------------------------------------------------------
// 4. HTTP owner route — GET-only, validated, deterministic, read-only
// ---------------------------------------------------------------------------

test('GET /api/v1/v7/routing/explain: validated query 400s, deterministic view from persisted owner state, no network/dispatch/mutation, no secret/config leakage', async () => {
  const ctx = makeRuntime();
  try {
    const { runtime, clock } = ctx;
    const { app, db } = runtime;

    let r = await request(app, 'GET', '/api/v1/v7/routing/status');
    assert.equal(r.status, 200);
    assert.equal(r.body.revision, 1);
    assert.deepEqual(r.body.policy, {}, 'the default routing policy stays empty/conservative');

    r = await request(app, 'POST', '/api/v1/v7/routing/inventory', { expectedRevision: 1, entries: httpEntries() });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.revision, 2);
    const stored = JSON.parse(stateJson(db, V7_ROUTING_STATE_KEY));
    assert.equal(JSON.stringify(stored).includes(SYNTHETIC_NOTE), true, 'fixture note is in persisted state');
    assert.equal(JSON.stringify(stored).includes(SYNTHETIC_SECRET_KEY_FIELD), false, 'unknown credential field never persisted');

    const stateBefore = stateJson(db, V7_ROUTING_STATE_KEY);
    const promptRunsBefore = db.prepare('SELECT COUNT(*) AS c FROM prompt_runs').get().c;

    // Any network attempt while handling /explain would fail this test hard.
    let fetchCalls = 0;
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => { fetchCalls += 1; throw new Error('network is forbidden in the explain test'); };
    try {
      // Default explanation: deterministic, derived from persisted observations.
      r = await request(app, 'GET', '/api/v1/v7/routing/explain');
      assert.equal(r.status, 200, JSON.stringify(r.body));
      const first = JSON.stringify(r.body);
      assert.equal(r.body.schema, PROVIDER_ROUTING_EXPLANATION_SCHEMA);
      assert.equal(r.body.outcome, 'selected');
      assert.equal(r.body.selected.candidateId, 'remote-a');
      assert.deepEqual(r.body.ranked.map((entry) => entry.candidateId), ['remote-a', 'remote-b', 'local-q']);
      assert.deepEqual(r.body.excluded.map((entry) => [entry.candidateId, entry.reasonCode]), [
        ['remote-chat', 'entitlement_unverified'],
        ['remote-no-entitlement', 'entitlement_unverified'],
        ['failing', 'temporary_failure'],
      ]);
      assert.deepEqual(r.body.gateEligibleCandidateIds, ['remote-a', 'remote-b', 'local-q']);
      assert.deepEqual(r.body.counts, {
        inventory: 6, evaluated: 6, eligible: 3, ranked: 3, excluded: 3, excludedByRequest: 0,
      });
      assert.equal(r.body.mode, 'auto');
      assert.equal(r.body.preference, 'balanced');

      // Cross-check the view against a fresh pure decision over the same persisted records.
      const inv = await request(app, 'GET', '/api/v1/v7/routing/inventory');
      const rt = await request(app, 'GET', '/api/v1/v7/routing/runtime');
      const pure = decideProviderRoute({
        inventory: inv.body.inventory.entries, policy: {}, runtime: rt.body.runtime, request: {}, now: BASE,
      });
      assert.deepEqual(r.body.ranked.map((entry) => entry.candidateId), [...pure.eligibleCandidateIds]);
      assert.deepEqual(
        r.body.excluded.map((entry) => [entry.candidateId, entry.reasonCode]),
        pure.rejected.filter((entry) => entry.code !== 'lower_ranked').map((entry) => [entry.candidateId, entry.code]),
      );

      // Same frozen clock + same state => byte-identical view.
      r = await request(app, 'GET', '/api/v1/v7/routing/explain');
      assert.equal(r.status, 200);
      assert.equal(JSON.stringify(r.body), first);

      // No secret/config leakage: raw inventory/policy/runtime and the persisted
      // private failure note are not copied into the explanation view.
      for (const key of ['inventory', 'policy', 'runtime', 'ownerId', 'tenantId']) {
        assert.equal(key in r.body, false, `response must not expose ${key}`);
      }
      assert.deepEqual(
        allKeys(r.body).filter((key) => (
          /api[_-]?key|token(?!s)|secret|password|passwd|credential|authorization|cookie|private[_-]?key/i.test(key)
        )),
        [],
      );
      assert.equal(first.includes(SYNTHETIC_NOTE), false);
      assert.equal(first.includes(SYNTHETIC_SECRET_KEY_FIELD), false);

      // Valid filtered queries are derived only from the allow-listed inputs.
      r = await request(app, 'GET', '/api/v1/v7/routing/explain?preference=quality&sensitivity=confidential&requiredTools=edit&estimatedTokens=1000&excludeCandidateIds=remote-a&now=2026-06-01T00:00:00.000Z');
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(r.body.mode, 'auto');
      assert.equal(r.body.preference, 'quality');
      assert.equal(r.body.localOnly, true);
      assert.equal(r.body.outcome, 'selected');
      assert.equal(r.body.selected.candidateId, 'local-q');
      assert.deepEqual(r.body.ranked.map((entry) => entry.candidateId), ['local-q']);
      assert.deepEqual(r.body.excluded.map((entry) => entry.candidateId), [
        'remote-b', 'remote-chat', 'remote-no-entitlement', 'failing', 'remote-a',
      ]);
      assert.equal(r.body.excluded.at(-1).reasonCode, 'excluded_by_request');
      assert.ok(r.body.excluded.slice(0, -1).every((entry) => entry.reasonCodes.includes('local_only')));
      assert.deepEqual(r.body.counts, {
        inventory: 6, evaluated: 5, eligible: 1, ranked: 1, excluded: 5, excludedByRequest: 1,
      });

      r = await request(app, 'GET', '/api/v1/v7/routing/explain?mode=strict&modelId=ds-1');
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(r.body.outcome, 'selected');
      assert.deepEqual(r.body.ranked.map((entry) => entry.candidateId), ['remote-a']);
      assert.equal(r.body.excluded.every((entry) => entry.reasonCode === 'strict_model_fixed'), true);

      r = await request(app, 'GET', '/api/v1/v7/routing/explain?mode=strict&modelId=missing-model');
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(r.body.outcome, 'blocked');
      assert.deepEqual(r.body.ranked, []);
      assert.ok(r.body.blockers.some((blocker) => blocker.code === 'strict_model_not_found'));
      assert.ok(r.body.options.some((option) => option.code === 'choose_explicit_model'));
      assert.equal(r.body.excluded.length, 6);

      // Invalid/bounds queries fail closed with 400 and never echo the input value.
      const invalidQueries = [
        [`?apiKey=${SYNTHETIC_SECRET_KEY_FIELD}`, 'routing_explain/unknown_query_field'],
        ['?ownerId=owner', 'routing_explain/unknown_query_field'],
        ['?mode=auto&mode=strict', 'routing_explain/duplicate_query_field'],
        ['?contextTokens=-1', 'routing_explain/invalid_integer'],
        ['?contextTokens=100000001', 'routing_explain/value_out_of_bounds'],
        ['?minQuality=101', 'routing_explain/value_out_of_bounds'],
        ['?localOnly=maybe', 'routing_explain/invalid_boolean'],
        ['?mode=best', 'routing_explain/invalid_enum'],
        ['?requiredTools=edit,,test', 'routing_explain/invalid_list'],
        ['?requiredTools=', 'routing_explain/empty_value'],
        [`?provider=${'p'.repeat(130)}`, 'routing_explain/value_too_long'],
        ['?now=not-a-time', 'routing_explain/invalid_now'],
        [`?excludeCandidateIds=${Array.from({ length: 33 }, (_, i) => `c${i}`).join(',')}`, 'routing_explain/list_too_long'],
        [`?provider=${'p'.repeat(4200)}`, 'routing_explain/query_too_large'],
        ['?mode=strict', 'provider_routing/missing_explicit_model'],
        ['?preference=not-a-preference', 'routing_explain/invalid_enum'],
      ];
      for (const [query, code] of invalidQueries) {
        const bad = await request(app, 'GET', `/api/v1/v7/routing/explain${query}`);
        assert.equal(bad.status, 400, `${query} status`);
        assert.equal(bad.body.code, code, `${query} code`);
        assert.equal(JSON.stringify(bad.body).includes(SYNTHETIC_SECRET_KEY_FIELD), false, `${query} echoed secret`);
      }

      // GET only: a POST never reaches an explanation handler and changes nothing.
      const post = await request(app, 'POST', '/api/v1/v7/routing/explain', {});
      assert.equal(post.res.status, 404);
      assert.equal(fetchCalls, 0, 'no network call was attempted');
    } finally {
      globalThis.fetch = originalFetch;
    }

    // No mutation and no dispatch: state bytes/revision, clock, and prompt runs unchanged.
    assert.equal(stateJson(db, V7_ROUTING_STATE_KEY), stateBefore);
    assert.equal(JSON.parse(stateJson(db, V7_ROUTING_STATE_KEY)).revision, 2);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM prompt_runs').get().c, promptRunsBefore);
    assert.equal(clock.now, BASE);
    assert.deepEqual(JSON.parse(stateJson(db, V7_ROUTING_STATE_KEY)).content.policy, {});
    assert.equal(JSON.parse(stateJson(db, V7_ROUTING_STATE_KEY)).content.inventory.length, 6);
  } finally { closeRuntime(ctx); }
});

// ---------------------------------------------------------------------------
// 5. Static security contract — no network/filesystem/clock/db in the module
// ---------------------------------------------------------------------------

test('explain module static contract: only the pure routing import, no network/fs/db/env/wall-clock/child-process tokens, one additive app.js registration', () => {
  const source = readFileSync(new URL('../src/providerRoutingExplain.js', import.meta.url), 'utf8');
  const imports = [...source.matchAll(/^import\s+([\s\S]*?)\s+from\s+'([^']+)';/gm)];
  assert.equal(imports.length, 1);
  assert.equal(imports[0][2], '../../../packages/shall-product/src/providerRouting.js');
  assert.ok(!/from\s+'(?:node:http|node:https|node:net|node:tls|node:dns|node:child_process|node:fs|hono|.*v3-client)/.test(source));
  assert.ok(!/\b(?:fetch|XMLHttpRequest|WebSocket)\s*\(/.test(source));
  assert.ok(!/\b(?:Date\.now|Math\.random|setTimeout|setInterval|process\.env|eval|require)\b/.test(source));
  assert.ok(!/\b(?:db\.prepare|\.run\(|writeFileSync|appendFileSync)\b/.test(source));
  assert.ok(source.includes('decideProviderRoute') && source.includes('normalizeInventoryEntry'));

  const appSource = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
  const routeSource = readFileSync(new URL('../src/v7RoutingTeamRoutes.js', import.meta.url), 'utf8');
  const registrations = routeSource.match(/app\.get\('\/api\/v1\/v7\/routing\/explain'/g) ?? [];
  assert.equal(registrations.length, 1, 'the explain route is registered exactly once');
  assert.ok(routeSource.includes("app.get('/api/v1/v7/routing/explain', (c) => v7RtGet(c, () => v7RoutingTeam.explainRoute(c.req.url)));"));
  // app.js keeps exactly one composition call and no duplicated route literal.
  assert.equal((appSource.match(/\bregisterV7RoutingTeamRoutes\(app, \{ v7RoutingTeam, v7JsonBody, v7BadBody \}\);/g) ?? []).length, 1);
  assert.equal(appSource.includes('/api/v1/v7/routing/explain'), false);
  // No new central auth-gate branch is needed: the existing owner-only default
  // deny keeps /api/v1/v7/* owner-only. APPJS-EXTRACTION-5 moved the gate body
  // to requestAuthGate.js (app.js keeps the composition call).
  const gate = readFileSync(new URL('../src/requestAuthGate.js', import.meta.url), 'utf8');
  assert.ok(gate.includes("authGateDeny(c, 403, 'authz/route-not-wired', 'this route is restricted to the instance owner until per-principal authorization is wired')"));
});

// ---------------------------------------------------------------------------
// 6. Auth via loopback IdP — signed-out 401 / non-owner 403 / owner 200
// ---------------------------------------------------------------------------

const CLIENT_ID = '1234567890-w727test.apps.googleusercontent.com';
const CLIENT_SECRET = 'w727-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43167/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-owner-7271', email: 'w727-owner@example.invalid', email_verified: true,
  name: 'W727 Owner', picture: 'https://example.invalid/w727-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-second-7272', email: 'w727-second@example.invalid', email_verified: true,
  name: 'W727 Second', picture: 'https://example.invalid/w727-second.png',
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

async function startIdp() {
  const previous = process.env.SHALL_TEST_ONLY_IDP;
  process.env.SHALL_TEST_ONLY_IDP = '1';
  try {
    return await startLoopbackTestIdentityProvider({
      clientId: CLIENT_ID, redirectUri: REDIRECT_URI, clientSecret: CLIENT_SECRET,
      users: [OWNER_USER, SECOND_USER], issuer: ISSUER,
    });
  } finally {
    if (previous === undefined) delete process.env.SHALL_TEST_ONLY_IDP;
    else process.env.SHALL_TEST_ONLY_IDP = previous;
  }
}

function setCookieInfo(response, name) {
  for (const line of response.headers.getSetCookie()) {
    const [pair, ...rest] = line.split(';');
    const eq = pair.indexOf('=');
    if (pair.slice(0, eq).trim() !== name) continue;
    return { value: pair.slice(eq + 1).trim(), attributes: rest.map((part) => part.trim()).filter(Boolean), raw: line };
  }
  return null;
}

function requestWithCookie(app, method, path, { body, cookie, headers = {} } = {}) {
  const init = { method, headers: { ...headers } };
  if (cookie) init.headers.cookie = cookie;
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  return app.request(`http://localhost${path}`, init);
}

async function signIn(app, { params = {} } = {}) {
  const startRes = await requestWithCookie(app, 'POST', '/api/v1/auth/google/start', { body: { returnTo: '/v3' } });
  assert.equal(startRes.status, 200, `start failed: ${await startRes.clone().text()}`);
  const started = await startRes.json();
  const binding = setCookieInfo(startRes, 'shall_auth_binding');
  assert.ok(binding, 'start must set a binding cookie');
  const url = new URL(started.authorizationUrl);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));
  const response = await fetch(url, { redirect: 'manual' });
  assert.equal(response.status, 302, `test IdP authorize status ${response.status}`);
  const callbackUrl = new URL(response.headers.get('location'));
  const callbackRes = await app.request(`http://localhost${callbackUrl.pathname}${callbackUrl.search}`, {
    headers: { cookie: `shall_auth_binding=${binding.value}` },
  });
  assert.equal(callbackRes.status, 302, `callback failed: ${await callbackRes.clone().text()}`);
  const session = setCookieInfo(callbackRes, 'shall_web_session');
  assert.ok(session, 'callback must set a session cookie');
  return { cookie: `shall_web_session=${session.value}`, session };
}

async function linkIdentity(runtime, { subject, ownerUserId = runtime.bootstrap.owner.id, key }) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w727-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId, issuer: ISSUER, subject,
    idempotencyKey: key ?? `w727-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w727-test-verified-identity' },
  });
}

function createSecondAccount(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const orgId = 'o_w727_second';
  const userId = 'u_w727_second_owner';
  const workspaceId = 'w_w727_second';
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
    .run(orgId, owner.tenant_id, 'W727 Second Org');
  runtime.db.prepare(`INSERT INTO users (id, tenant_id, email, display_name, role, status)
    VALUES (?,?,?,?,?,?)`)
    .run(userId, owner.tenant_id, 'w727-second@example.invalid', 'W727 Second Owner', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
    .run(orgId, userId, 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
    .run(workspaceId, orgId, 'W727 Second Workspace');
  return { orgId, userId, workspaceId };
}

test('explain route with loopback IdP: signed-out 401, non-owner 403, owner 200; non-owner/forged attempts change nothing and owner POST is not routed', async () => {
  const provider = await startIdp();
  try {
    await withAuthEnv({
      SHALL_GOOGLE_CLIENT_ID: provider.clientId,
      SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
      SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI,
      SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1',
    }, async () => {
      const dir = mkdtempSync(join(tmpdir(), 'shall-v7rex-auth-'));
      const clock = { now: BASE };
      const runtime = createApp({
        dbPath: join(dir, 'v7rex-auth.db'), dataDir: dir, autoStartScheduler: false,
        authTestIdp: provider, v7Now: () => clock.now, v7HostResourceFacts: () => ({}),
      });
      try {
        await linkIdentity(runtime, { subject: OWNER_USER.sub });
        const second = createSecondAccount(runtime);
        await linkIdentity(runtime, { subject: SECOND_USER.sub, ownerUserId: second.userId });
        const owner = await signIn(runtime.app);
        const other = await signIn(runtime.app, { params: { test_user: '1' } });

        // Owner seeds inventory so the explanation has real (synthetic) stored state.
        let res = await requestWithCookie(runtime.app, 'POST', '/api/v1/v7/routing/inventory', {
          cookie: owner.cookie, body: { expectedRevision: 1, entries: httpEntries() },
        });
        assert.equal(res.status, 200, await res.clone().text());
        const stateAfterSeed = stateJson(runtime.db, V7_ROUTING_STATE_KEY);
        const revisionAfterSeed = JSON.parse(stateAfterSeed).revision;
        const promptRunsAfterSeed = runtime.db.prepare('SELECT COUNT(*) AS c FROM prompt_runs').get().c;

        // Signed-out: 401 on the route with and without a valid query.
        for (const path of [
          '/api/v1/v7/routing/explain',
          '/api/v1/v7/routing/explain?preference=quality&estimatedTokens=100',
        ]) {
          const res1 = await runtime.app.request(`http://localhost${path}`);
          assert.equal(res1.status, 401, `signed-out GET ${path}`);
          assert.equal((await res1.json()).code, 'auth/not-signed-in');
        }

        // Second signed-in account: 403 everywhere, including forged owner fields.
        for (const path of [
          '/api/v1/v7/routing/explain',
          '/api/v1/v7/routing/explain?preference=quality',
          `/api/v1/v7/routing/explain?ownerId=${encodeURIComponent(runtime.bootstrap.owner.id)}`,
        ]) {
          const res2 = await requestWithCookie(runtime.app, 'GET', path, { cookie: other.cookie });
          assert.equal(res2.status, 403, `non-owner GET ${path}`);
          assert.equal((await res2.json()).code, 'authz/route-not-wired');
        }
        let res2 = await requestWithCookie(runtime.app, 'POST', '/api/v1/v7/routing/explain', {
          cookie: other.cookie, body: { request: {}, ownerId: runtime.bootstrap.owner.id },
        });
        assert.equal(res2.status, 403, 'non-owner POST /explain');
        assert.equal((await res2.json()).code, 'authz/route-not-wired');
        res2 = await requestWithCookie(runtime.app, 'POST', '/api/v1/v7/routing/explain?apiKey=forged', {
          cookie: other.cookie, body: {},
        });
        assert.equal(res2.status, 403, 'non-owner POST with forged query');

        // Owner is admitted; the response is the validated explanation view.
        res = await requestWithCookie(runtime.app, 'GET',
          '/api/v1/v7/routing/explain?preference=quality&now=2026-06-01T00:00:00.000Z', { cookie: owner.cookie });
        assert.equal(res.status, 200, await res.clone().text());
        const body = await res.json();
        assert.equal(body.schema, PROVIDER_ROUTING_EXPLANATION_SCHEMA);
        assert.equal(body.preference, 'quality');
        assert.equal(body.outcome, 'selected');
        assert.equal(body.selected.candidateId, 'remote-a');
        assert.deepEqual(body.ranked.map((entry) => entry.candidateId), ['remote-a', 'remote-b', 'local-q']);

        // Owner cannot use the GET route with a body-like authority query; only
        // the allow-listed request fields are accepted.
        res = await requestWithCookie(runtime.app, 'GET',
          `/api/v1/v7/routing/explain?ownerId=${encodeURIComponent(runtime.bootstrap.owner.id)}`, { cookie: owner.cookie });
        assert.equal(res.status, 400);
        assert.equal((await res.json()).code, 'routing_explain/unknown_query_field');

        // POST is not registered for the explain path (read-only GET only).
        res = await requestWithCookie(runtime.app, 'POST', '/api/v1/v7/routing/explain', {
          cookie: owner.cookie, body: {},
        });
        assert.equal(res.status, 404, 'owner POST /explain is not routed');

        // Nothing was created or mutated by any allowed/denied call.
        assert.equal(stateJson(runtime.db, V7_ROUTING_STATE_KEY), stateAfterSeed);
        assert.equal(JSON.parse(stateJson(runtime.db, V7_ROUTING_STATE_KEY)).revision, revisionAfterSeed);
        assert.equal(runtime.db.prepare('SELECT COUNT(*) AS c FROM prompt_runs').get().c, promptRunsAfterSeed);
        assert.equal(JSON.stringify(body).includes(SYNTHETIC_NOTE), false);
        assert.equal(JSON.stringify(body).includes(SYNTHETIC_SECRET_KEY_FIELD), false);
      } finally {
        try { runtime.db.close(); } catch { /* closed */ }
        rmSync(dir, { recursive: true, force: true });
      }
    });
  } finally {
    await provider.close();
  }
});
