// V7 B2 (provider inventory/routing) + B3 (Auto Team) runtime wiring tests.
//
// Every runtime uses a temp SQLite FILE through all 68 migrations, a temp
// dataDir and (for the auth case) the loopback test IdP. Clocks are injected;
// no real provider, network, spend or owner data is touched.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import {
  V7_ROUTING_STATE_KEY, V7_ROUTING_STATE_SCHEMA, V7_TEAM_STATE_KEY, V7_TEAM_STATE_SCHEMA,
} from '../src/v7RoutingTeamRuntime.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';

const T = (value) => Date.parse(value);
const BASE = T('2026-06-01T00:00:00Z');
const iso = (ms) => new Date(ms).toISOString();
const METRICS = Object.freeze({
  quality: 80, successRate: 0.9, availability: 0.98, latencyMs: 1200, marginalCostPer1KMinor: 5,
});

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

function makeRuntime({ dir = null, dbPath = null, clock = { now: BASE }, ...extra } = {}) {
  const effectiveDir = dir ?? mkdtempSync(join(tmpdir(), 'shall-v7rt-'));
  const effectiveDb = dbPath ?? join(effectiveDir, 'v7rt.db');
  const runtime = createApp({
    dbPath: effectiveDb,
    dataDir: effectiveDir,
    autoStartScheduler: false,
    v7Now: () => clock.now,
    v7HostResourceFacts: () => ({}),
    ...extra,
  });
  return { runtime, dir: effectiveDir, dbPath: effectiveDb, clock };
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
      // A chat subscription is NOT API entitlement: the pure module refuses it.
      id: 'remote-chat', provider: 'Chat', model: 'c-1', locality: 'remote', billingRoute: 'api',
      entitlement: { status: 'entitled', basis: 'chat_subscription' },
      capabilities: ['coding'], tools: ['edit'], contextLimit: 128000, memoryFootprintMb: 2048,
      status: baseStatus,
      metrics: { ...METRICS, quality: 90, successRate: 0.95, availability: 0.99, latencyMs: 500, marginalCostPer1KMinor: 1 },
    },
    {
      // Omitted entitlement on a remote billing route must stay unknown.
      id: 'remote-no-entitlement', provider: 'Unverified', model: 'u-1', locality: 'remote', billingRoute: 'subscription',
      capabilities: ['coding'], tools: ['edit'], contextLimit: 128000, memoryFootprintMb: 2048,
      status: baseStatus,
      metrics: { ...METRICS, quality: 99, successRate: 0.99, availability: 0.99, latencyMs: 400, marginalCostPer1KMinor: 1 },
    },
    {
      id: 'local-q', provider: 'Local', model: 'qwen', locality: 'local', billingRoute: 'local',
      capabilities: ['coding'], tools: ['edit'], contextLimit: 32000, memoryFootprintMb: 4096,
      status: baseStatus,
      metrics: { ...METRICS, quality: 70, successRate: 0.85, availability: 0.95, latencyMs: 2000, marginalCostPer1KMinor: 0 },
    },
  ];
}

// ---------------------------------------------------------------------------
// 1. B2 routing wiring
// ---------------------------------------------------------------------------

test('V7 B2 routing wiring: owner-observed inventory, strict/quota/local-only decisions, read-only decide, reconciled handoff, restart and tamper fail-closed', async () => {
  const ctx = makeRuntime();
  let runtime2 = null;
  try {
    const { runtime, dir, dbPath, clock } = ctx;
    const { app, db } = runtime;
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c, 68);
    const bootDoc = JSON.parse(stateJson(db, V7_ROUTING_STATE_KEY));
    assert.equal(bootDoc.schema, V7_ROUTING_STATE_SCHEMA);
    assert.equal(bootDoc.revision, 1);
    assert.match(bootDoc.digest, /^[a-f0-9]{64}$/);
    assert.deepEqual(bootDoc.content.inventory, []);

    let r = await request(app, 'GET', '/api/v1/v7/routing/status');
    assert.equal(r.status, 200);
    assert.equal(r.body.revision, 1);
    assert.equal(r.body.ok, true);

    // Inventory requires a revision and validates every entry (no silent drop).
    r = await request(app, 'POST', '/api/v1/v7/routing/inventory', { entries: routingEntries() });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'v7/revision-required');
    r = await request(app, 'POST', '/api/v1/v7/routing/inventory', {
      expectedRevision: 1, entries: [{ id: 'bad', provider: 'P', model: 'm', locality: 'somewhere' }],
    });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'provider_routing/invalid_inventory');

    // Owner supplies normalised observations. Omitted remote entitlement stays
    // unknown; local billing defaults to entitled (explicit pure-module rule).
    r = await request(app, 'POST', '/api/v1/v7/routing/inventory', { expectedRevision: 1, entries: routingEntries() });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    let rev = r.body.revision;
    assert.equal(rev, 2);
    const byId = Object.fromEntries(r.body.inventory.entries.map((entry) => [entry.id, entry]));
    assert.equal(byId['remote-no-entitlement'].entitlement.status, 'unknown');
    assert.equal(byId['remote-a'].entitlement.status, 'entitled');
    assert.equal(byId['local-q'].entitlement.status, 'entitled');
    assert.deepEqual(byId['remote-a'].statuses, ['installed', 'running', 'authenticated', 'compatible', 'healthy']);
    assert.ok(byId['remote-a'].entitlement.basis === 'api_contract');
    // metadata copied honestly
    assert.equal(byId['remote-a'].version, '1.0.0');
    assert.equal(byId['remote-a'].digest, 'sha256:aaa');
    assert.equal(byId['remote-a'].contextLimit, 128000);
    assert.equal(byId['remote-a'].billingRoute, 'api');

    // Stale/missing revision is a conflict, never a lost update.
    r = await request(app, 'POST', '/api/v1/v7/routing/inventory', { expectedRevision: rev - 1, entries: [] });
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'v7/revision-conflict');
    r = await request(app, 'GET', '/api/v1/v7/routing/inventory');
    assert.equal(r.body.revision, rev);
    assert.equal(r.body.inventory.entries.length, 5);

    // Mark state on one entry: partial status merge; entitlement is untouched.
    r = await request(app, 'POST', '/api/v1/v7/routing/inventory/remote-a/state', {
      expectedRevision: rev, status: { rate_limited: true }, lastCheckAt: iso(BASE + 1000),
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    rev = r.body.revision;
    assert.ok(r.body.statuses.includes('rate_limited'));
    assert.ok(r.body.statuses.includes('healthy'));
    assert.equal(r.body.entry.entitlement.status, 'entitled');
    assert.equal(r.body.entry.lastCheckAt, iso(BASE + 1000));
    // unknown status flag is rejected
    r = await request(app, 'POST', '/api/v1/v7/routing/inventory/remote-a/state', {
      expectedRevision: rev, status: { magic_entitled: true },
    });
    assert.equal(r.status, 400);
    // clear the observation back to healthy
    r = await request(app, 'POST', '/api/v1/v7/routing/inventory/remote-a/state', {
      expectedRevision: rev, status: { rate_limited: false },
    });
    rev = r.body.revision;

    // Policy is owner-tunable and strictly validated.
    r = await request(app, 'PUT', '/api/v1/v7/routing/policy', { expectedRevision: rev, policy: { preference: 'quality' } });
    assert.equal(r.status, 200);
    rev = r.body.revision;
    r = await request(app, 'PUT', '/api/v1/v7/routing/policy', { expectedRevision: rev, policy: { preference: 'fastest' } });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'provider_routing/invalid_policy');
    r = await request(app, 'PUT', '/api/v1/v7/routing/policy', { expectedRevision: rev, policy: { preference: 'quality', magicCap: 10 } });
    assert.equal(r.status, 400);

    // Decision input validation: inventory/runtime/policy cannot smuggle into
    // the request body; route decision reads only the persisted state.
    const beforeDecide = stateJson(db, V7_ROUTING_STATE_KEY);
    r = await request(app, 'POST', '/api/v1/v7/routing/decide', { inventory: [] });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'v7/invalid-body-field');
    r = await request(app, 'POST', '/api/v1/v7/routing/decide', { request: { foo: 'bar' } });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'provider_routing/invalid_request');
    r = await request(app, 'POST', '/api/v1/v7/routing/decide', {
      request: { requiredCapabilities: ['coding'], requiredTools: ['edit'], contextTokens: 1000, estimatedTokens: 1000 },
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.outcome, 'selected');
    assert.equal(r.body.mode, 'auto');
    assert.ok(r.body.selected);
    assert.notEqual(r.body.selected.candidateId, 'remote-chat', 'chat_subscription cannot satisfy an API billing route');
    assert.notEqual(r.body.selected.candidateId, 'remote-no-entitlement');
    const chatRejected = r.body.rejected.find((entry) => entry.candidateId === 'remote-chat');
    assert.equal(chatRejected.code, 'entitlement_unverified');
    assert.ok(r.body.rejected.some((entry) => entry.code === 'lower_ranked'));
    assert.ok(r.body.reason.length > 0 && r.body.reason.length <= 260);
    // Decision never mutates routing state (no provider call, no spend, no attempt).
    assert.equal(stateJson(db, V7_ROUTING_STATE_KEY), beforeDecide);
    r = await request(app, 'GET', '/api/v1/v7/routing/status');
    assert.equal(r.body.revision, rev);
    assert.deepEqual(r.body.runtime.failures, {});

    // Strict selection: the explicit candidate is selected and every other
    // eligible candidate is reported strict_model_fixed (never substituted).
    r = await request(app, 'POST', '/api/v1/v7/routing/decide', {
      request: { mode: 'strict', modelId: 'o-1', requiredCapabilities: ['coding'], requiredTools: ['edit'], contextTokens: 1000, estimatedTokens: 1000 },
    });
    assert.equal(r.status, 200);
    assert.equal(r.body.outcome, 'selected');
    assert.equal(r.body.selected.candidateId, 'remote-b');
    assert.equal(r.body.strict.fixed, true);
    assert.equal(r.body.strict.matchedCandidateId, 'remote-b');
    assert.ok(r.body.rejected.filter((entry) => entry.candidateId !== 'remote-b')
      .every((entry) => entry.code === 'strict_model_fixed'));
    // strict without an explicit model is rejected
    r = await request(app, 'POST', '/api/v1/v7/routing/decide', { request: { mode: 'strict' } });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'provider_routing/missing_explicit_model');
    // strict unknown model blocks rather than falling back
    r = await request(app, 'POST', '/api/v1/v7/routing/decide', {
      request: { mode: 'strict', modelId: 'does-not-exist', requiredCapabilities: ['coding'] },
    });
    assert.equal(r.body.outcome, 'blocked');
    assert.equal(r.body.selected, null);
    assert.equal(r.body.strict.fixed, true);
    assert.equal(r.body.blockers[0].code, 'strict_model_not_found');
    assert.ok(r.body.options.some((option) => option.code === 'choose_explicit_model'));
    assert.ok(r.body.options.some((option) => option.code === 'switch_to_auto' && option.requiresOwner === true));

    // Owner records an observed quota exhaustion for the preferred remote.
    r = await request(app, 'POST', '/api/v1/v7/routing/outcomes', {
      expectedRevision: rev,
      event: {
        candidateId: 'remote-a', provider: 'DeepSeek', outcome: 'failure', kind: 'quota_exhausted',
        retryAt: iso(clock.now + 60 * 60 * 1000), message: 'quota reset at next hour',
      },
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    rev = r.body.revision;
    assert.equal(r.body.runtime.failures['remote-a'].kind, 'quota_exhausted');
    assert.equal(r.body.runtime.attempts['remote-a'], 1);
    // Auto now selects another eligible candidate and explains the rejection.
    r = await request(app, 'POST', '/api/v1/v7/routing/decide', {
      request: { requiredCapabilities: ['coding'], requiredTools: ['edit'], contextTokens: 1000, estimatedTokens: 1000 },
    });
    assert.equal(r.body.outcome, 'selected');
    assert.notEqual(r.body.selected.candidateId, 'remote-a');
    assert.equal(r.body.rejected.find((entry) => entry.candidateId === 'remote-a').code, 'quota_exhausted');
    // Strict stays strict: quota-blocked explicit candidate is WAIT, no switch.
    r = await request(app, 'POST', '/api/v1/v7/routing/decide', {
      request: { mode: 'strict', modelId: 'ds-1', requiredCapabilities: ['coding'], requiredTools: ['edit'], contextTokens: 1000, estimatedTokens: 1000 },
    });
    assert.equal(r.body.outcome, 'wait');
    assert.equal(r.body.selected, null);
    assert.ok(r.body.blockers.some((blocker) => blocker.code === 'quota_exhausted'));
    assert.equal(typeof r.body.waitUntil, 'string');
    assert.ok(r.body.options.some((option) => option.code === 'wait'));
    assert.ok(r.body.options.some((option) => option.code === 'review_quota'));
    assert.ok(!r.body.options.some((option) => /rotate|retry_now|buy/i.test(option.code)));
    assert.ok(r.body.rejected.filter((entry) => entry.candidateId !== 'remote-a')
      .every((entry) => entry.code === 'strict_model_fixed'));

    // Local-only is binding: confidential work never selects a remote even
    // when local is slower/pricier or temporarily unavailable.
    r = await request(app, 'POST', '/api/v1/v7/routing/decide', {
      request: { sensitivity: 'confidential', requiredCapabilities: ['coding'], requiredTools: ['edit'], contextTokens: 1000, estimatedTokens: 1000 },
    });
    assert.equal(r.body.outcome, 'selected');
    assert.equal(r.body.selected.candidateId, 'local-q');
    assert.equal(r.body.selected.locality, 'local');
    assert.equal(r.body.localOnly, true);
    assert.ok(r.body.rejected.filter((entry) => ['remote-a', 'remote-b', 'remote-chat'].includes(entry.candidateId))
      .every((entry) => entry.code === 'local_only'));
    // Mark local temporarily unavailable: local-only waits, never switches.
    r = await request(app, 'POST', '/api/v1/v7/routing/inventory/local-q/state', {
      expectedRevision: rev,
      failure: { kind: 'temporary_failure', at: iso(clock.now), retryAt: iso(clock.now + 10 * 60 * 1000) },
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    rev = r.body.revision;
    r = await request(app, 'POST', '/api/v1/v7/routing/decide', {
      request: { sensitivity: 'confidential', requiredCapabilities: ['coding'], requiredTools: ['edit'], contextTokens: 1000, estimatedTokens: 1000 },
    });
    assert.equal(r.body.outcome, 'wait');
    assert.equal(r.body.selected, null);
    assert.equal(r.body.waitUntil, iso(clock.now + 10 * 60 * 1000));
    const remoteRejected = r.body.rejected.filter((entry) => entry.candidateId !== 'local-q');
    assert.ok(remoteRejected.length >= 3);
    assert.ok(remoteRejected.every((entry) => entry.code === 'local_only'), 'remote candidates remain local_only rejected');
    assert.ok(r.body.blockers.some((blocker) => blocker.candidateId === 'local-q' && blocker.code === 'temporary_failure'));
    assert.ok(r.body.options.some((option) => option.code === 'enable_local_model'));
    // request.localOnly has the same binding.
    r = await request(app, 'POST', '/api/v1/v7/routing/decide', {
      request: { localOnly: true, requiredCapabilities: ['coding'] },
    });
    assert.equal(r.body.outcome, 'wait');
    assert.equal(r.body.selected, null);

    // Runtime attempts/spend can be imported (validated) and updated via
    // outcomes. Success clears the failure and attempts for that candidate.
    r = await request(app, 'PUT', '/api/v1/v7/routing/runtime', {
      expectedRevision: rev,
      runtime: { failures: {}, attempts: { 'remote-b': 2 }, spend: { totalMinor: 12, byProvider: { Other: 12 }, byCandidate: { 'remote-b': 12 } } },
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    rev = r.body.revision;
    assert.equal(r.body.runtime.spend.totalMinor, 12);
    r = await request(app, 'POST', '/api/v1/v7/routing/outcomes', {
      expectedRevision: rev,
      event: { candidateId: 'remote-a', provider: 'DeepSeek', outcome: 'success', at: iso(clock.now + 100) },
    });
    assert.equal(r.status, 200);
    rev = r.body.revision;
    assert.equal(r.body.runtime.failures['remote-a'], undefined);
    assert.equal(r.body.runtime.attempts['remote-a'], 0);
    r = await request(app, 'PUT', '/api/v1/v7/routing/runtime', {
      expectedRevision: rev, runtime: { attempts: { x: -1 } },
    });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'routing/invalid-runtime');

    // Spend cap blocks even a zero-cost candidate once measured spend overran.
    r = await request(app, 'PUT', '/api/v1/v7/routing/policy', {
      expectedRevision: rev, policy: { preference: 'balanced', spendCapMinor: 5 },
    });
    assert.equal(r.status, 200);
    rev = r.body.revision;
    r = await request(app, 'POST', '/api/v1/v7/routing/outcomes', {
      expectedRevision: rev,
      event: { candidateId: 'remote-a', provider: 'DeepSeek', outcome: 'success', costMinor: 10, at: iso(clock.now + 200) },
    });
    rev = r.body.revision;
    r = await request(app, 'POST', '/api/v1/v7/routing/decide', { request: {} });
    assert.equal(r.body.outcome, 'blocked');
    assert.equal(r.body.selected, null);
    assert.ok(r.body.blockers.some((blocker) => blocker.code === 'spend_cap'));
    assert.ok(r.body.options.some((option) => option.code === 'raise_spend_cap' && option.requiresOwner === true));
    // Reset the policy/cap (owner) and local failure for the handoff case.
    r = await request(app, 'PUT', '/api/v1/v7/routing/policy', { expectedRevision: rev, policy: { preference: 'balanced' } });
    rev = r.body.revision;
    r = await request(app, 'POST', '/api/v1/v7/routing/inventory/local-q/state', { expectedRevision: rev, failure: null });
    rev = r.body.revision;

    // Handoff planning requires an explicitly reconciled checkpoint.
    const secret = ['sk', 'w234abcdefghijklmnopqrstuvwx'].join('-');
    const checkpoint = {
      id: 'cp-1', revision: 4, baseCommit: 'f14749f', reconciled: true, reconciledAt: iso(clock.now),
      goal: 'Continue routing work', changedFiles: ['packages/shall-product/src/providerRouting.js'],
      acceptedDecisions: [{ decision: 'keep strict mode' }],
      evidence: [{ kind: 'test', result: 'pass' }],
      outstandingQuestions: [], resourceOwnership: [{ resource: 'providerRouting.js', owner: 'w234' }],
      nextStep: 'Wire the route decision endpoint',
      apiKey: secret, credentials: { password: 'hunter2secret' },
    };
    r = await request(app, 'POST', '/api/v1/v7/routing/checkpoints/validate', { checkpoint });
    assert.equal(r.status, 200);
    assert.equal(r.body.reconciled, true);
    assert.ok(r.body.checkpoint.omittedFields.includes('apiKey'));
    assert.ok(!JSON.stringify(r.body).includes(secret));
    r = await request(app, 'POST', '/api/v1/v7/routing/checkpoints/validate', { checkpoint: { ...checkpoint, reconciled: false } });
    assert.equal(r.body.reconciled, false);
    assert.ok(r.body.blockers.some((blocker) => blocker.code === 'checkpoint_not_reconciled'));

    const beforeHandoff = stateJson(db, V7_ROUTING_STATE_KEY);
    r = await request(app, 'POST', '/api/v1/v7/routing/handoff/plan', {
      checkpoint: { ...checkpoint, reconciled: false }, fromCandidateId: 'remote-a',
      request: { requiredCapabilities: ['coding'], requiredTools: ['edit'], contextTokens: 1000, estimatedTokens: 1000 },
    });
    assert.equal(r.status, 200);
    assert.equal(r.body.allowed, false);
    assert.equal(r.body.code, 'handoff_checkpoint_unreconciled');
    assert.equal(r.body.route, null);
    assert.equal(r.body.checkpoint, null);
    assert.deepEqual(r.body.options.map((option) => option.code), ['reconcile_checkpoint']);
    r = await request(app, 'POST', '/api/v1/v7/routing/handoff/plan', {
      checkpoint, fromCandidateId: 'remote-a',
      request: { requiredCapabilities: ['coding'], requiredTools: ['edit'], contextTokens: 1000, estimatedTokens: 1000 },
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.allowed, true);
    assert.equal(r.body.code, 'handoff_authorized');
    assert.ok(r.body.to);
    assert.notEqual(r.body.to.candidateId, 'remote-a');
    assert.ok(['local', 'remote'].includes(r.body.to.locality));
    assert.equal(r.body.checkpoint.id, 'cp-1');
    assert.ok(r.body.checkpoint.omittedFields.includes('apiKey'));
    assert.ok(!JSON.stringify(r.body).includes(secret), 'checkpoint secret values are stripped');
    assert.ok(!JSON.stringify(r.body).includes('hunter2secret'));
    // Handoff planning is read-only too.
    assert.equal(stateJson(db, V7_ROUTING_STATE_KEY), beforeHandoff);

    // Restart: state survives with the same revision and decision inputs.
    runtime.db.close();
    runtime2 = createApp({
      dbPath, dataDir: dir, autoStartScheduler: false, v7Now: () => clock.now, v7HostResourceFacts: () => ({}),
    });
    let rr = await request(runtime2.app, 'GET', '/api/v1/v7/routing/status');
    assert.equal(rr.status, 200, JSON.stringify(rr.body));
    assert.equal(rr.body.revision, rev);
    assert.equal(rr.body.inventoryCount, 5);
    assert.equal(rr.body.runtime.spend.totalMinor, 22, 'imported 12 + recorded 10 persisted');
    assert.equal(rr.body.runtime.spend.byProvider.DeepSeek, 10);
    rr = await request(runtime2.app, 'GET', '/api/v1/v7/routing/inventory/remote-no-entitlement');
    assert.equal(rr.body.entry.entitlement.status, 'unknown');
    rr = await request(runtime2.app, 'POST', '/api/v1/v7/routing/decide', {});
    assert.ok(['selected', 'blocked'].includes(rr.body.outcome));
    assert.equal(rr.body.selected?.candidateId === 'remote-chat', false);

    // Tamper-evidence: editing stored content without the digest fails closed.
    const tampered = JSON.parse(stateJson(runtime2.db, V7_ROUTING_STATE_KEY));
    tampered.content.policy.preference = 'economy';
    runtime2.db.prepare('UPDATE workforce_settings SET value_json = ? WHERE key = ?')
      .run(JSON.stringify(tampered), V7_ROUTING_STATE_KEY);
    runtime2.db.close();
    runtime2 = createApp({
      dbPath, dataDir: dir, autoStartScheduler: false, v7Now: () => clock.now, v7HostResourceFacts: () => ({}),
    });
    rr = await request(runtime2.app, 'GET', '/api/v1/v7/routing/status');
    assert.equal(rr.status, 503);
    assert.equal(rr.body.code, 'v7/routing-state-unreadable');
    rr = await request(runtime2.app, 'POST', '/api/v1/v7/routing/decide', {});
    assert.equal(rr.status, 503);
  } finally {
    try { ctx.runtime.db.close(); } catch { /* closed */ }
    try { runtime2?.db.close(); } catch { /* closed */ }
    try { rmSync(ctx.dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

// ---------------------------------------------------------------------------
// 2. B3 Auto Team lifecycle (templates, plan, assign, activate, schedule,
//    ownership, handoff, restart, tamper)
// ---------------------------------------------------------------------------

function teamWorkspaceBody(rev, workspaceId) {
  return {
    expectedRevision: rev,
    workspaceId,
    manual: { name: 'Manual B3', roles: ['planner', 'implementer', 'qa', 'reviewer'] },
    automatic: { name: 'Automatic B3', roles: ['planner', 'implementer', 'qa', 'reviewer'] },
    workflows: [{ id: 'night_shift', ref: 'workflows/night-shift-v1', enabled: false }],
  };
}

function teamAgents() {
  return [
    {
      id: 'agent-ds', provider: 'DeepSeek',
      capabilities: ['planning', 'implementation', 'testing', 'review', 'integration'],
      roles: ['planner', 'implementer', 'qa', 'reviewer', 'integrator'],
      tools: ['read', 'search', 'edit', 'test'], available: true, costLimit: 10, maxDelegationDepth: 0,
    },
    {
      id: 'agent-other', provider: 'Other',
      capabilities: ['implementation', 'testing'], roles: ['implementer', 'qa'],
      tools: ['read', 'search', 'edit', 'test'], available: true, costLimit: 10,
    },
    {
      id: 'agent-reviewer', provider: 'Other', capabilities: ['review'], roles: ['reviewer'],
      tools: ['read'], available: true,
    },
  ];
}

function teamPlanBody(rev, workspaceId, planId = 'plan-b3') {
  return {
    expectedRevision: rev,
    workspaceId,
    planId,
    goal: 'Ship V7 B3 wiring',
    template: 'automatic',
    complexity: 'standard',
    envelope: {
      maxParallel: 2, maxEstimatedCost: 10, allowedTools: ['read', 'search', 'edit', 'test'],
      maxDelegationDepth: 0, maxRepairCycles: 1,
    },
    tasks: [
      {
        id: 't1', kind: 'implementation', deliverable: 'Implement module',
        allowedFiles: ['src/a.js'], allowedTools: ['read', 'edit', 'test'], estimatedCost: 2,
        deadline: '2026-12-31', test: 'npm test', stopCondition: 'tests pass',
      },
      {
        id: 't2', kind: 'test', deliverable: 'Test module',
        allowedFiles: ['test/a.test.js'], allowedTools: ['read', 'test'], estimatedCost: 1,
        deadline: '2026-12-31', test: 'npm test', stopCondition: 'tests pass', dependsOn: ['t1'],
      },
      {
        id: 't3', kind: 'implementation', deliverable: 'Second edit to same file',
        allowedFiles: ['src/a.js'], allowedTools: ['read', 'edit'], estimatedCost: 1,
        deadline: '2026-12-31', test: 'npm test', stopCondition: 'tests pass',
      },
    ],
  };
}

test('V7 B3 Auto Team wiring: templates CRUD, cycle refusal, edit/assign/activate/schedule, shared-write serialisation, ownership epoch/token invalidation, redacted handoff, restart and tamper fail-closed', async () => {
  const ctx = makeRuntime();
  let runtime2 = null;
  try {
    const { runtime, dir, dbPath, clock } = ctx;
    const { app, db, bootstrap } = runtime;
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c, 68);
    const bootDoc = JSON.parse(stateJson(db, V7_TEAM_STATE_KEY));
    assert.equal(bootDoc.schema, V7_TEAM_STATE_SCHEMA);
    assert.equal(bootDoc.revision, 1);
    const ws = bootstrap.workspaceId;

    let r = await request(app, 'GET', '/api/v1/v7/team/status');
    assert.equal(r.status, 200);
    let rev = r.body.revision;
    assert.deepEqual(r.body.counts, {
      workspaces: 0, plans: 0, activePlans: 0, ownerships: 0, handoffs: 0, reviews: 0, agents: 0,
    });

    // Workspace template config CRUD.
    r = await request(app, 'POST', '/api/v1/v7/team/workspaces', teamWorkspaceBody(rev, ws));
    assert.equal(r.status, 200, JSON.stringify(r.body));
    rev = r.body.revision;
    assert.equal(r.body.config.templates.automatic.name, 'Automatic B3');
    assert.deepEqual(r.body.config.workflows, [{ id: 'night_shift', ref: 'workflows/night-shift-v1', enabled: false }]);
    r = await request(app, 'POST', '/api/v1/v7/team/workspaces', teamWorkspaceBody(rev, ws));
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'v7/team/workspace-config-exists');
    r = await request(app, 'GET', '/api/v1/v7/team/workspaces');
    assert.equal(r.body.workspaces.length, 1);
    r = await request(app, 'GET', `/api/v1/v7/team/workspaces/${ws}`);
    assert.equal(r.status, 200);
    r = await request(app, 'PATCH', `/api/v1/v7/team/workspaces/${ws}`, {
      expectedRevision: rev, patch: { automatic: { name: 'Automatic B3 v2' } },
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    rev = r.body.revision;
    assert.equal(r.body.config.templates.automatic.name, 'Automatic B3 v2');
    r = await request(app, 'PATCH', `/api/v1/v7/team/workspaces/${ws}`, {
      expectedRevision: rev - 1, patch: { automatic: { name: 'Stale' } },
    });
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'v7/revision-conflict');
    // unknown workflow is rejected by the pure validator
    r = await request(app, 'PATCH', `/api/v1/v7/team/workspaces/${ws}`, {
      expectedRevision: rev, patch: { workflows: [{ id: 'rogue_workflow', ref: 'x' }] },
    });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'workflow/unknown');

    // Planning agent registry (owner-supplied; validated; never execution authority).
    r = await request(app, 'PUT', '/api/v1/v7/team/agents', { expectedRevision: rev, agents: teamAgents() });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    rev = r.body.revision;
    assert.equal(r.body.agents.length, 3);
    r = await request(app, 'PUT', '/api/v1/v7/team/agents', {
      expectedRevision: rev, agents: [{ id: 'x', roles: ['implementer'], permissions: ['admin'] }],
    });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'assignment/invalid-agent');

    // Dependency cycle is refused at plan creation.
    const cyc = teamPlanBody(rev, ws, 'plan-cycle');
    cyc.tasks[0].dependsOn = ['t2'];
    r = await request(app, 'POST', '/api/v1/v7/team/plans', cyc);
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'dependency/cycle');
    r = await request(app, 'GET', '/api/v1/v7/team/plans');
    assert.equal(r.body.plans.length, 0, 'refused cycle did not persist a plan');

    const promptRunsBefore = db.prepare('SELECT COUNT(*) AS c FROM prompt_runs').get().c;
    r = await request(app, 'POST', '/api/v1/v7/team/plans', teamPlanBody(rev, ws));
    assert.equal(r.status, 200, JSON.stringify(r.body));
    rev = r.body.revision;
    assert.equal(r.body.plan.id, 'plan-b3');
    assert.equal(r.body.plan.revision, 1);
    assert.equal(r.body.plan.status, 'draft');
    assert.equal(r.body.plan.tasks.length, 3);
    assert.equal(r.body.plan.createdBy, 'owner');
    assert.equal(r.body.ownership.epoch, 0);
    assert.equal(r.body.ownership.planId, 'plan-b3');
    r = await request(app, 'POST', '/api/v1/v7/team/plans', teamPlanBody(rev, ws));
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'v7/team-plan-exists');
    r = await request(app, 'GET', '/api/v1/v7/team/plans/plan-b3');
    assert.equal(r.status, 200);
    assert.equal(r.body.plan.revision, 1);
    assert.equal(r.body.reviews.length, 0);
    assert.equal(r.body.handoffs.length, 0);
    // validate endpoint reports the dependency graph without mutating.
    r = await request(app, 'GET', '/api/v1/v7/team/plans/plan-b3/validate');
    assert.equal(r.status, 200);
    assert.equal(r.body.ok, true);
    // validatePlan reports dependency levels (t3 is independent of t1), while
    // the scheduler below serialises the shared write into a later wave.
    assert.deepEqual(r.body.graph.levels, [['t1', 't3'], ['t2']]);

    // Stale plan revision => 409; agent-attributed edits cannot raise envelope.
    r = await request(app, 'POST', '/api/v1/v7/team/plans/plan-b3/edit', {
      expectedRevision: rev, planRevision: 99, patch: { goal: 'x' },
    });
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'v7/plan-revision-conflict');
    const biggerEnvelope = {
      maxParallel: 99, maxEstimatedCost: 9999, allowedTools: ['read', 'search', 'edit', 'test', 'shell'],
      maxDelegationDepth: 9, maxRepairCycles: 99,
    };
    r = await request(app, 'POST', '/api/v1/v7/team/plans/plan-b3/edit', {
      expectedRevision: rev, planRevision: 1, patch: { envelope: biggerEnvelope }, editor: 'planner-agent-1',
    });
    assert.equal(r.status, 403);
    assert.equal(r.body.code, 'plan/permission-escalation');
    // Even an owner edit cannot smuggle tools/cost/delegation past the envelope.
    const withTool = teamPlanBody(rev, ws);
    withTool.tasks[0].allowedTools.push('shell');
    r = await request(app, 'PATCH', '/api/v1/v7/team/plans/plan-b3', {
      expectedRevision: rev, planRevision: 1, patch: { tasks: withTool.tasks },
    });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'plan/tool-not-allowed');
    const withCost = teamPlanBody(rev, ws);
    withCost.tasks[0].estimatedCost = 100;
    r = await request(app, 'PATCH', '/api/v1/v7/team/plans/plan-b3', {
      expectedRevision: rev, planRevision: 1, patch: { tasks: withCost.tasks },
    });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'plan/cost-exceeds-envelope');
    const withDepth = teamPlanBody(rev, ws);
    withDepth.tasks[0].delegationDepth = 2;
    r = await request(app, 'PATCH', '/api/v1/v7/team/plans/plan-b3', {
      expectedRevision: rev, planRevision: 1, patch: { tasks: withDepth.tasks },
    });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'plan/delegation-depth-exceeded');
    // Any unknown patch field is refused (never silently ignored).
    r = await request(app, 'PATCH', '/api/v1/v7/team/plans/plan-b3', {
      expectedRevision: rev, planRevision: 1, patch: { permissions: ['admin'] },
    });
    assert.equal(r.status, 400);

    // Owner edits before activation (task-level helper bumps plan revision).
    r = await request(app, 'PATCH', '/api/v1/v7/team/plans/plan-b3', {
      expectedRevision: rev, planRevision: 1, patch: { goal: 'Ship V7 B3 wiring (edited)' },
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    rev = r.body.revision;
    assert.equal(r.body.plan.revision, 2);
    assert.equal(r.body.plan.goal, 'Ship V7 B3 wiring (edited)');
    r = await request(app, 'PATCH', '/api/v1/v7/team/plans/plan-b3/tasks/t3', {
      expectedRevision: rev, planRevision: 2, task: { deliverable: 'Second edit to same file (edited)' },
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    rev = r.body.revision;
    assert.equal(r.body.plan.revision, 3);
    assert.equal(r.body.plan.tasks.find((task) => task.id === 't3').deliverable, 'Second edit to same file (edited)');
    assert.equal(r.body.plan.history.at(-1).action, 'edited');

    // Activation is refused while tasks are unowned.
    r = await request(app, 'POST', '/api/v1/v7/team/plans/plan-b3/activate', {
      expectedRevision: rev, planRevision: 3,
    });
    assert.equal(r.status, 400);
    assert.match(r.body.code, /^plan\//);

    // Capability-based assignment; DeepSeek preferred for implementer tasks.
    r = await request(app, 'POST', '/api/v1/v7/team/plans/plan-b3/assign', {
      expectedRevision: rev, planRevision: 3,
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    rev = r.body.revision;
    assert.deepEqual(r.body.unassigned, []);
    assert.equal(r.body.plan.revision, 4);
    for (const task of r.body.plan.tasks) {
      assert.equal(task.owner, 'agent-ds');
      assert.equal(task.assignment.agentId, 'agent-ds');
      assert.equal(task.assignment.provider, 'DeepSeek');
    }
    assert.ok(r.body.plan.tasks.filter((task) => task.role === 'implementer')
      .every((task) => task.assignment.reason.includes('DeepSeek preferred')));

    r = await request(app, 'POST', '/api/v1/v7/team/plans/plan-b3/activate', {
      expectedRevision: rev, planRevision: 4,
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    rev = r.body.revision;
    assert.equal(r.body.plan.status, 'active');
    assert.equal(r.body.plan.revision, 5);
    // Active plans are frozen; edit/assign now fail (409 plan/not-draft).
    r = await request(app, 'POST', '/api/v1/v7/team/plans/plan-b3/edit', {
      expectedRevision: rev, planRevision: 5, patch: { goal: 'late edit' },
    });
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'plan/not-draft');
    r = await request(app, 'POST', '/api/v1/v7/team/plans/plan-b3/assign', {
      expectedRevision: rev, planRevision: 5,
    });
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'plan/not-draft');

    // Schedule: dependency order + shared-write serialisation + caps.
    r = await request(app, 'GET', '/api/v1/v7/team/plans/plan-b3/schedule');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.planRevision, 5);
    assert.equal(r.body.maxParallel, 2);
    assert.deepEqual(r.body.waves.map((wave) => wave.tasks), [['t1'], ['t2', 't3']]);
    assert.equal(r.body.order[0], 't1');
    const deferred = r.body.deferred.find((entry) => entry.taskId === 't3');
    assert.equal(deferred.reason, 'shared_write');
    assert.deepEqual(deferred.paths, ['src/a.js']);
    // Stale planRevision on schedule is refused.
    r = await request(app, 'POST', '/api/v1/v7/team/plans/plan-b3/schedule', { planRevision: 4 });
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'v7/plan-revision-conflict');

    // Ownership: grants are restricted to the plan's writeFiles scope.
    r = await request(app, 'GET', '/api/v1/v7/team/plans/plan-b3/ownership');
    assert.equal(r.status, 200);
    assert.equal(r.body.ownership.epoch, 0);
    r = await request(app, 'POST', '/api/v1/v7/team/plans/plan-b3/ownership/grant', {
      expectedRevision: rev, owner: 'agent-ds', resources: ['src/outside.js'],
    });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'ownership/resource-outside-plan-write-scope');
    r = await request(app, 'POST', '/api/v1/v7/team/plans/plan-b3/ownership/grant', {
      expectedRevision: rev, owner: 'agent-ds', resources: ['src/a.js'],
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    rev = r.body.revision;
    assert.equal(r.body.ownership.epoch, 1);
    const oldToken = r.body.grants[0].token;
    assert.match(oldToken, /^ot_[a-f0-9]{32}$/);
    r = await request(app, 'POST', '/api/v1/v7/team/plans/plan-b3/ownership/check', {
      owner: 'agent-ds', resource: 'src/a.js', token: oldToken, epoch: 1,
    });
    assert.equal(r.status, 200);
    assert.equal(r.body.allowed, true);
    r = await request(app, 'POST', '/api/v1/v7/team/plans/plan-b3/ownership/check', {
      owner: 'agent-other', resource: 'src/a.js', token: oldToken, epoch: 1,
    });
    assert.equal(r.body.allowed, false);

    // Handoff: one deterministic call validates content, redacts secrets and
    // invalidates the previous owner's write authority (new epoch + token).
    const secret = ['sk', 'w234handoffabcdefghijklmnop'].join('-');
    r = await request(app, 'POST', '/api/v1/v7/team/plans/plan-b3/handoffs', {
      expectedRevision: rev, taskId: 't1', from: 'agent-ds', to: 'agent-other', baseCommit: 'f14749f',
      changedFiles: ['src/outside.js'], acceptedDecisions: [], evidence: [{ kind: 'test', result: 'pass' }],
      outstandingQuestions: [], nextStep: 'Continue',
    });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'handoff/changed-file-outside-scope');
    r = await request(app, 'POST', '/api/v1/v7/team/plans/plan-b3/handoffs', {
      expectedRevision: rev, taskId: 't1', from: 'agent-ds', to: 'agent-other', baseCommit: 'f14749f',
      changedFiles: ['src/a.js'],
      acceptedDecisions: [{ decision: 'keep the API stable', authorization: `Bearer ${secret}` }],
      evidence: [{ kind: 'test', result: 'pass', log: `token ${secret}` }],
      outstandingQuestions: ['confirm the final route list'],
      nextStep: `Finish the remaining branch using apiKey=${secret} and report evidence`,
      credentials: { apiKey: secret, password: 'hunter2secret' },
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    rev = r.body.revision;
    const handoff = r.body.handoff;
    assert.equal(handoff.planId, 'plan-b3');
    assert.equal(handoff.taskId, 't1');
    assert.equal(handoff.workspaceId, ws);
    assert.equal(handoff.from, 'agent-ds');
    assert.equal(handoff.to, 'agent-other');
    assert.equal(handoff.goal, 'Ship V7 B3 wiring (edited)');
    assert.equal(handoff.goalRevision, 5);
    assert.equal(handoff.baseCommit, 'f14749f');
    assert.deepEqual(handoff.changedFiles, ['src/a.js']);
    assert.equal(handoff.ownershipEpoch, 2);
    assert.equal(handoff.invalidated[0].owner, 'agent-ds');
    assert.equal(handoff.invalidated[0].token, oldToken);
    assert.ok(handoff.redactedFields.length > 0, 'secret values are redacted');
    assert.ok(handoff.omittedFields.includes('credentials'));
    assert.ok(!JSON.stringify(r.body).includes(secret), 'secret value is never returned');
    assert.ok(!JSON.stringify(r.body).includes('hunter2secret'));
    assert.ok(!stateJson(db, V7_TEAM_STATE_KEY).includes(secret), 'secret value is never persisted');
    assert.equal(handoff.nextStep.includes('[REDACTED]'), true);
    assert.equal(r.body.ownership.epoch, 2);
    assert.equal(r.body.ownership.grants['src/a.js'].owner, 'agent-other');
    const newToken = r.body.ownership.grants['src/a.js'].token;
    assert.notEqual(newToken, oldToken);
    r = await request(app, 'POST', '/api/v1/v7/team/plans/plan-b3/ownership/check', {
      owner: 'agent-ds', resource: 'src/a.js', token: oldToken, epoch: 1,
    });
    assert.equal(r.body.allowed, false, 'the old worker token is stale after handoff');
    r = await request(app, 'POST', '/api/v1/v7/team/plans/plan-b3/ownership/check', {
      owner: 'agent-other', resource: 'src/a.js', token: newToken, epoch: 2,
    });
    assert.equal(r.body.allowed, true);
    // The previous owner no longer holds the resource: another handoff from it fails closed.
    r = await request(app, 'POST', '/api/v1/v7/team/plans/plan-b3/handoffs', {
      expectedRevision: rev, taskId: 't1', from: 'agent-ds', to: 'agent-other', baseCommit: 'f14749f',
      changedFiles: ['src/a.js'], acceptedDecisions: [], evidence: [{ kind: 'test', result: 'pass' }],
      outstandingQuestions: [], nextStep: 'Continue again',
    });
    assert.equal(r.status, 403);
    assert.equal(r.body.code, 'ownership/not-owner');
    // Stored handoff validates against the current plan (goal/revision/tokens).
    r = await request(app, 'POST', '/api/v1/v7/team/plans/plan-b3/handoffs', {
      expectedRevision: rev, taskId: 't1', from: 'agent-other', to: 'agent-ds', baseCommit: 'f14749f',
      changedFiles: ['src/a.js'], acceptedDecisions: [], evidence: [{ kind: 'test', result: 'pass' }],
      outstandingQuestions: [], nextStep: 'Hand back to implementer',
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    rev = r.body.revision;
    assert.equal(r.body.ownership.epoch, 3);
    r = await request(app, 'GET', '/api/v1/v7/team/plans/plan-b3/handoffs');
    assert.equal(r.body.handoffs.length, 2);
    r = await request(app, 'GET', `/api/v1/v7/team/handoffs/${handoff.id}/validate`);
    assert.equal(r.status, 200);
    assert.equal(r.body.ok, true);
    assert.deepEqual(r.body.errors, []);

    // Explicit ownership transfer and revocation also invalidate old tokens.
    r = await request(app, 'POST', '/api/v1/v7/team/plans/plan-b3/ownership/transfer', {
      expectedRevision: rev, from: 'agent-ds', to: 'agent-other', resources: ['src/a.js'],
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    rev = r.body.revision;
    assert.equal(r.body.ownership.epoch, 4);
    assert.equal(r.body.ownership.grants['src/a.js'].owner, 'agent-other');
    assert.equal(r.body.invalidated[0].owner, 'agent-ds');
    r = await request(app, 'POST', '/api/v1/v7/team/plans/plan-b3/ownership/transfer', {
      expectedRevision: rev, from: 'agent-ds', to: 'agent-other', resources: ['src/a.js'],
    });
    assert.equal(r.status, 403);
    assert.equal(r.body.code, 'ownership/not-owner');
    r = await request(app, 'POST', '/api/v1/v7/team/plans/plan-b3/ownership/revoke', {
      expectedRevision: rev, resources: ['src/a.js'],
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    rev = r.body.revision;
    assert.equal(r.body.ownership.epoch, 5);
    assert.deepEqual(r.body.ownership.grants, {});
    assert.equal(r.body.revoked[0].owner, 'agent-other');
    r = await request(app, 'POST', '/api/v1/v7/team/plans/plan-b3/ownership/check', {
      owner: 'agent-other', resource: 'src/a.js', token: r.body.revoked[0].token,
    });
    assert.equal(r.body.allowed, false);

    // No execution/delegation occurred: planning endpoints never create prompts/runs.
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM prompt_runs').get().c, promptRunsBefore);
    r = await request(app, 'GET', '/api/v1/v7/team/status');
    assert.equal(r.body.counts.activePlans, 1);
    assert.equal(r.body.counts.handoffs, 2);

    // Restart: same revision, plan, ownership epoch, handoff and agents.
    runtime.db.close();
    runtime2 = createApp({
      dbPath, dataDir: dir, autoStartScheduler: false, v7Now: () => clock.now, v7HostResourceFacts: () => ({}),
    });
    let rr = await request(runtime2.app, 'GET', '/api/v1/v7/team/status');
    assert.equal(rr.status, 200, JSON.stringify(rr.body));
    assert.equal(rr.body.revision, rev);
    assert.deepEqual(rr.body.counts, {
      workspaces: 1, plans: 1, activePlans: 1, ownerships: 1, handoffs: 2, reviews: 0, agents: 3,
    });
    rr = await request(runtime2.app, 'GET', '/api/v1/v7/team/plans/plan-b3');
    assert.equal(rr.body.plan.status, 'active');
    assert.equal(rr.body.plan.revision, 5);
    assert.equal(rr.body.ownership.epoch, 5);
    assert.equal(rr.body.handoffs.length, 2);
    rr = await request(runtime2.app, 'GET', '/api/v1/v7/team/agents');
    assert.equal(rr.body.agents.length, 3);
    rr = await request(runtime2.app, 'GET', `/api/v1/v7/team/workspaces/${ws}`);
    assert.equal(rr.body.config.templates.automatic.name, 'Automatic B3 v2');

    // Team state tamper fails closed with 503 for every family route.
    const tampered = JSON.parse(stateJson(runtime2.db, V7_TEAM_STATE_KEY));
    tampered.content.agents = [];
    runtime2.db.prepare('UPDATE workforce_settings SET value_json = ? WHERE key = ?')
      .run(JSON.stringify(tampered), V7_TEAM_STATE_KEY);
    runtime2.db.close();
    runtime2 = createApp({
      dbPath, dataDir: dir, autoStartScheduler: false, v7Now: () => clock.now, v7HostResourceFacts: () => ({}),
    });
    rr = await request(runtime2.app, 'GET', '/api/v1/v7/team/status');
    assert.equal(rr.status, 503);
    assert.equal(rr.body.code, 'v7/team-state-unreadable');
    rr = await request(runtime2.app, 'GET', '/api/v1/v7/team/plans/plan-b3');
    assert.equal(rr.status, 503);
  } finally {
    try { ctx.runtime.db.close(); } catch { /* closed */ }
    try { runtime2?.db.close(); } catch { /* closed */ }
    try { rmSync(ctx.dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

// ---------------------------------------------------------------------------
// 3. B3 independent review wiring
// ---------------------------------------------------------------------------

test('V7 B3 review wiring: self-review blocked, independence derived from registry, reproducible findings, bounded repair cycles and persist/restart', async () => {
  const ctx = makeRuntime();
  let runtime2 = null;
  try {
    const { runtime, dir, dbPath, clock } = ctx;
    const { app, db, bootstrap } = runtime;
    const ws = bootstrap.workspaceId;
    let r = await request(app, 'GET', '/api/v1/v7/team/status');
    let rev = r.body.revision;
    r = await request(app, 'POST', '/api/v1/v7/team/workspaces', teamWorkspaceBody(rev, ws));
    rev = r.body.revision;
    r = await request(app, 'PUT', '/api/v1/v7/team/agents', {
      expectedRevision: rev,
      agents: [
        ...teamAgents(),
        { id: 'agent-no-role', provider: 'Other', capabilities: ['implementation'], roles: ['implementer'], tools: ['read'] },
        { id: 'agent-unavailable', provider: 'Other', capabilities: ['review'], roles: ['reviewer'], available: false, tools: ['read'] },
      ],
    });
    rev = r.body.revision;
    // Minimal plan to bind reviews to a real owner workspace.
    r = await request(app, 'POST', '/api/v1/v7/team/plans', {
      expectedRevision: rev, workspaceId: ws, planId: 'plan-review', goal: 'Review wiring',
      template: 'automatic', envelope: { maxParallel: 1, maxEstimatedCost: 1, allowedTools: ['read'], maxDelegationDepth: 0 },
      tasks: [{
        id: 't1', kind: 'planning', deliverable: 'Review me', allowedFiles: [], allowedTools: ['read'], estimatedCost: 0,
        deadline: '2026-12-31', test: 'none', stopCondition: 'review done',
      }],
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    rev = r.body.revision;

    const change = {
      id: 'chg-1', revision: 1, title: 'Consequential routing change', author: 'agent-ds',
      consequential: true, acceptanceCriteria: [{ id: 'ac-1', statement: 'rejects unverified entitlement' }, 'ac-2'],
    };
    // Self-review is blocked.
    r = await request(app, 'POST', '/api/v1/v7/team/plans/plan-review/reviews', {
      expectedRevision: rev, change, reviewer: 'agent-ds',
    });
    assert.equal(r.status, 403);
    assert.equal(r.body.code, 'review/self-review-blocked');
    // Unknown reviewer is held unavailable; caller-supplied independence flags are ignored.
    r = await request(app, 'POST', '/api/v1/v7/team/plans/plan-review/reviews', {
      expectedRevision: rev, change, reviewer: { id: 'ghost', independent: true, available: true },
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    rev = r.body.revision;
    assert.equal(r.body.review.status, 'held');
    assert.equal(r.body.review.holdReason, 'reviewer_unavailable');
    assert.equal(r.body.review.reviewerMeta.independent, false);
    // A registered implementer without a reviewer role is not independent.
    r = await request(app, 'POST', '/api/v1/v7/team/plans/plan-review/reviews', {
      expectedRevision: rev, change: { ...change, id: 'chg-3' }, reviewer: 'agent-no-role',
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    rev = r.body.revision;
    assert.equal(r.body.review.status, 'held');
    assert.equal(r.body.review.holdReason, 'independence_unavailable');
    // Unavailable reviewer is held too.
    r = await request(app, 'POST', '/api/v1/v7/team/plans/plan-review/reviews', {
      expectedRevision: rev, change: { ...change, id: 'chg-4' }, reviewer: 'agent-unavailable',
    });
    assert.equal(r.status, 200);
    rev = r.body.revision;
    assert.equal(r.body.review.status, 'held');
    assert.equal(r.body.review.holdReason, 'reviewer_unavailable');

    // Proper independent reviewer (role reviewer in the registry).
    r = await request(app, 'POST', '/api/v1/v7/team/plans/plan-review/reviews', {
      expectedRevision: rev, change, reviewer: 'agent-reviewer', reviewId: 'rv-1', maxRepairCycles: 1,
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    rev = r.body.revision;
    assert.equal(r.body.review.status, 'in_review');
    assert.equal(r.body.review.reviewerMeta.independent, true);
    assert.equal(r.body.review.reviewerMeta.available, true);
    assert.equal(r.body.review.changeRevision, 1);
    assert.equal(r.body.review.independenceRequired, true);

    // Finding needs a reproducible reproduction and a known criterion.
    r = await request(app, 'POST', '/api/v1/v7/team/reviews/rv-1/findings', {
      expectedRevision: rev, criterionId: 'ac-1', summary: 'entitlement leak',
    });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'review/reproduction-required');
    r = await request(app, 'POST', '/api/v1/v7/team/reviews/rv-1/findings', {
      expectedRevision: rev, criterionId: 'nope', summary: 'x',
      reproduction: { steps: ['a'], expected: 'e', actual: 'a' },
    });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'review/unknown-criterion');
    r = await request(app, 'POST', '/api/v1/v7/team/reviews/rv-1/findings', {
      expectedRevision: rev, criterionId: 'ac-1', summary: 'entitlement leak',
      reproduction: { steps: ['POST /decide with chat_subscription candidate'], expected: 'rejected', actual: 'selected', command: 'node --test' },
      severity: 'blocker',
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    rev = r.body.revision;
    assert.equal(r.body.review.findings.length, 1);
    const findingId = r.body.review.findings[0].id;
    assert.equal(r.body.review.findings[0].status, 'open');

    // Only the assigned reviewer decides; approval is refused while open.
    r = await request(app, 'POST', '/api/v1/v7/team/reviews/rv-1/decision', {
      expectedRevision: rev, decision: 'approve', reviewer: 'agent-other',
    });
    assert.equal(r.status, 403);
    assert.equal(r.body.code, 'review/not-assigned-reviewer');
    r = await request(app, 'POST', '/api/v1/v7/team/reviews/rv-1/decision', {
      expectedRevision: rev, decision: 'approve', reviewer: 'agent-reviewer',
    });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'review/open-findings');
    // request_changes consumes a repair cycle; resubmission requires resolved findings.
    r = await request(app, 'POST', '/api/v1/v7/team/reviews/rv-1/decision', {
      expectedRevision: rev, decision: 'request_changes', reviewer: 'agent-reviewer', rationale: 'fix it',
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    rev = r.body.revision;
    assert.equal(r.body.review.status, 'changes_requested');
    assert.equal(r.body.review.repairCycles, 1);
    r = await request(app, 'POST', '/api/v1/v7/team/reviews/rv-1/resubmit', { expectedRevision: rev });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'review/open-findings');
    r = await request(app, 'POST', `/api/v1/v7/team/reviews/rv-1/findings/${findingId}/resolve`, {
      expectedRevision: rev, evidence: { kind: 'test', result: 'pass' },
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    rev = r.body.revision;
    assert.equal(r.body.review.findings[0].status, 'resolved');
    r = await request(app, 'POST', '/api/v1/v7/team/reviews/rv-1/resubmit', {
      expectedRevision: rev, changeRevision: 1,
    });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'review/change-revision-invalid');
    r = await request(app, 'POST', '/api/v1/v7/team/reviews/rv-1/resubmit', { expectedRevision: rev });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    rev = r.body.revision;
    assert.equal(r.body.review.changeRevision, 2);
    assert.equal(r.body.review.status, 'in_review');

    // Second finding + request_changes hits the configured repair-cycle hold.
    r = await request(app, 'POST', '/api/v1/v7/team/reviews/rv-1/findings', {
      expectedRevision: rev, criterionId: 'ac-2', summary: 'still broken',
      reproduction: { steps: ['rerun'], expected: 'pass', actual: 'fail' },
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    rev = r.body.revision;
    r = await request(app, 'POST', '/api/v1/v7/team/reviews/rv-1/decision', {
      expectedRevision: rev, decision: 'request_changes', reviewer: 'agent-reviewer',
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    rev = r.body.revision;
    assert.equal(r.body.review.status, 'held');
    assert.equal(r.body.review.holdReason, 'repair_cycle_limit');
    r = await request(app, 'POST', '/api/v1/v7/team/reviews/rv-1/decision', {
      expectedRevision: rev, decision: 'approve', reviewer: 'agent-reviewer',
    });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'review/held');

    // Stale revision is refused on review mutations.
    r = await request(app, 'POST', '/api/v1/v7/team/reviews/rv-1/decision', {
      expectedRevision: rev - 1, decision: 'approve', reviewer: 'agent-reviewer',
    });
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'v7/revision-conflict');

    // Reviews are queryable per plan / globally and plan detail includes them.
    r = await request(app, 'GET', '/api/v1/v7/team/plans/plan-review/reviews');
    assert.equal(r.body.reviews.length, 4);
    r = await request(app, 'GET', '/api/v1/v7/team/plans/plan-review');
    assert.equal(r.body.reviews.length, 4);
    r = await request(app, 'GET', '/api/v1/v7/team/reviews/rv-1');
    assert.equal(r.body.review.status, 'held');
    assert.equal(r.body.planId, 'plan-review');

    runtime.db.close();
    runtime2 = createApp({
      dbPath, dataDir: dir, autoStartScheduler: false, v7Now: () => clock.now, v7HostResourceFacts: () => ({}),
    });
    let rr = await request(runtime2.app, 'GET', '/api/v1/v7/team/reviews/rv-1');
    assert.equal(rr.status, 200);
    assert.equal(rr.body.review.status, 'held');
    assert.equal(rr.body.review.findings.length, 2);
    assert.equal(rr.body.review.repairCycles, 1);
    rr = await request(runtime2.app, 'GET', '/api/v1/v7/team/status');
    assert.equal(rr.body.revision, rev);
    assert.equal(rr.body.counts.reviews, 4);
  } finally {
    try { ctx.runtime.db.close(); } catch { /* closed */ }
    try { runtime2?.db.close(); } catch { /* closed */ }
    try { rmSync(ctx.dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

// ---------------------------------------------------------------------------
// 4. Hidden / unrelated scopes fail closed
// ---------------------------------------------------------------------------

test('V7 B2/B3 scope fail-closed: foreign-tenant/other workspaces and unknown ids are 404, not leaks', async () => {
  const ctx = makeRuntime();
  try {
    const { runtime, dir } = ctx;
    const { app, db, bootstrap } = runtime;
    const ws = bootstrap.workspaceId;
    const owner = db.prepare('SELECT * FROM users WHERE id = ?').get(bootstrap.owner.id);
    const foreignOrg = 'o_w234_foreign';
    const foreignWs = 'w_w234_foreign';
    db.prepare('INSERT INTO tenants (id, slug, name) VALUES (?,?,?)')
      .run('tenant_w234_foreign', 'w234-foreign', 'W234 Foreign Tenant');
    db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
      .run(foreignOrg, 'tenant_w234_foreign', 'W234 Foreign Org');
    db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
      .run(foreignWs, foreignOrg, 'W234 Foreign Workspace');
    const ownOrg = owner.org_id ?? db.prepare('SELECT org_id FROM workspaces WHERE id = ?').get(ws).org_id;
    const otherWs = 'w_w234_owner_other';
    db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
      .run(otherWs, ownOrg, 'W234 Owner Other Workspace');

    let r = await request(app, 'GET', '/api/v1/v7/team/status');
    let rev = r.body.revision;
    // Foreign-tenant workspace is indistinguishable from missing: 404.
    r = await request(app, 'POST', '/api/v1/v7/team/workspaces', teamWorkspaceBody(rev, foreignWs));
    assert.equal(r.status, 404);
    assert.equal(r.body.code, 'v7/team/workspace-not-found');
    r = await request(app, 'GET', `/api/v1/v7/team/workspaces/${foreignWs}`);
    assert.equal(r.status, 404);
    assert.equal(r.body.code, 'v7/team/workspace-not-found');
    r = await request(app, 'GET', `/api/v1/v7/team/plans?workspaceId=${foreignWs}`);
    assert.equal(r.status, 404);
    r = await request(app, 'GET', '/api/v1/v7/team/status');
    assert.equal(r.body.revision, rev, 'refused workspace calls did not bump state');
    assert.equal(r.body.counts.workspaces, 0);

    // Owner has configs in two of their own workspaces; plan scope is exact.
    r = await request(app, 'POST', '/api/v1/v7/team/workspaces', teamWorkspaceBody(rev, ws));
    rev = r.body.revision;
    r = await request(app, 'POST', '/api/v1/v7/team/workspaces', teamWorkspaceBody(rev, otherWs));
    rev = r.body.revision;
    r = await request(app, 'POST', '/api/v1/v7/team/plans', teamPlanBody(rev, ws, 'plan-scoped'));
    assert.equal(r.status, 200, JSON.stringify(r.body));
    rev = r.body.revision;
    // Same-owner but unrelated workspace cannot read the plan through a scope filter.
    r = await request(app, 'GET', `/api/v1/v7/team/plans/plan-scoped?workspaceId=${otherWs}`);
    assert.equal(r.status, 404);
    assert.equal(r.body.code, 'v7/team-plan-not-found');
    r = await request(app, 'GET', `/api/v1/v7/team/plans?workspaceId=${otherWs}`);
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.plans, []);
    r = await request(app, 'GET', '/api/v1/v7/team/plans?workspaceId=w_does_not_exist');
    assert.equal(r.status, 404);
    r = await request(app, 'GET', '/api/v1/v7/team/plans/plan-does-not-exist');
    assert.equal(r.status, 404);
    r = await request(app, 'POST', '/api/v1/v7/team/plans/plan-does-not-exist/ownership/grant', {
      expectedRevision: rev, owner: 'agent-ds', resources: ['src/a.js'],
    });
    assert.equal(r.status, 404);
    assert.equal(r.body.code, 'v7/team-plan-not-found');
    r = await request(app, 'POST', '/api/v1/v7/team/plans/plan-does-not-exist/reviews', {
      expectedRevision: rev, change: { id: 'chg-x', author: 'a', acceptanceCriteria: ['ac'] }, reviewer: null,
    });
    assert.equal(r.status, 404);
    r = await request(app, 'GET', '/api/v1/v7/team/reviews/rv-does-not-exist');
    assert.equal(r.status, 404);
    // Plan creation for a foreign workspace fails closed and does not create state.
    r = await request(app, 'POST', '/api/v1/v7/team/plans', teamPlanBody(rev, foreignWs, 'plan-foreign'));
    assert.equal(r.status, 404);
    // Deleting an in-use workspace config is refused; deleting an unused one works.
    r = await request(app, 'DELETE', `/api/v1/v7/team/workspaces/${ws}`, { expectedRevision: rev });
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'v7/team/workspace-in-use');
    r = await request(app, 'DELETE', `/api/v1/v7/team/workspaces/${otherWs}`, { expectedRevision: rev });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    rev = r.body.revision;
    r = await request(app, 'GET', '/api/v1/v7/team/workspaces');
    assert.deepEqual(r.body.workspaces.map((config) => config.workspaceId), [ws]);
    // Workspace listing never contains the foreign-tenant workspace.
    assert.ok(!r.body.workspaces.some((config) => config.workspaceId === foreignWs));
  } finally { closeRuntime(ctx); }
});

// ---------------------------------------------------------------------------
// 5. Auth: loopback IdP 401 signed-out / 403 non-owner / owner admitted
// ---------------------------------------------------------------------------

const CLIENT_ID = '1234567890-w234test.apps.googleusercontent.com';
const CLIENT_SECRET = 'w234-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43167/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-owner-2341', email: 'w234-owner@example.invalid', email_verified: true,
  name: 'W234 Owner', picture: 'https://example.invalid/w234-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-second-2342', email: 'w234-second@example.invalid', email_verified: true,
  name: 'W234 Second', picture: 'https://example.invalid/w234-second.png',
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
      verifiedAt: new Date().toISOString(), method: 'w234-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId, issuer: ISSUER, subject,
    idempotencyKey: key ?? `w234-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w234-test-verified-identity' },
  });
}

function createSecondAccount(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const orgId = 'o_w234_second';
  const userId = 'u_w234_second_owner';
  const workspaceId = 'w_w234_second';
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
    .run(orgId, owner.tenant_id, 'W234 Second Org');
  runtime.db.prepare(`INSERT INTO users (id, tenant_id, email, display_name, role, status)
    VALUES (?,?,?,?,?,?)`)
    .run(userId, owner.tenant_id, 'w234-second@example.invalid', 'W234 Second Owner', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
    .run(orgId, userId, 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
    .run(workspaceId, orgId, 'W234 Second Workspace');
  return { orgId, userId, workspaceId };
}

test('V7 B2/B3 routes: loopback-IdP configured auth gives 401 signed-out, 403 non-owner, owner allowed; forged non-owner calls persist nothing', async () => {
  const provider = await startIdp();
  try {
    await withAuthEnv({
      SHALL_GOOGLE_CLIENT_ID: provider.clientId,
      SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
      SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI,
      SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1',
    }, async () => {
      const dir = mkdtempSync(join(tmpdir(), 'shall-v7rt-auth-'));
      const clock = { now: BASE };
      const runtime = createApp({
        dbPath: join(dir, 'v7rt-auth.db'), dataDir: dir, autoStartScheduler: false,
        authTestIdp: provider, v7Now: () => clock.now, v7HostResourceFacts: () => ({}),
      });
      try {
        await linkIdentity(runtime, { subject: OWNER_USER.sub });
        const second = createSecondAccount(runtime);
        await linkIdentity(runtime, { subject: SECOND_USER.sub, ownerUserId: second.userId });
        const owner = await signIn(runtime.app);
        const other = await signIn(runtime.app, { params: { test_user: '1' } });

        const protectedGets = [
          '/api/v1/v7/routing/status', '/api/v1/v7/routing/inventory', '/api/v1/v7/routing/runtime',
          '/api/v1/v7/routing/policy', '/api/v1/v7/team/status', '/api/v1/v7/team/workspaces',
          '/api/v1/v7/team/agents', '/api/v1/v7/team/plans', '/api/v1/v7/team/reviews',
        ];
        for (const path of protectedGets) {
          const res = await runtime.app.request(`http://localhost${path}`);
          assert.equal(res.status, 401, `signed-out GET ${path}`);
          assert.equal((await res.json()).code, 'auth/not-signed-in');
        }
        for (const [path, body] of [
          ['/api/v1/v7/routing/decide', {}],
          ['/api/v1/v7/routing/policy', { expectedRevision: 1, policy: {} }],
          ['/api/v1/v7/team/workspaces', teamWorkspaceBody(1, runtime.bootstrap.workspaceId)],
          ['/api/v1/v7/team/plans', teamPlanBody(1, runtime.bootstrap.workspaceId, 'plan-auth')],
          ['/api/v1/v7/team/reviews/rv-nope/decision', { expectedRevision: 1, decision: 'approve', reviewer: 'x' }],
        ]) {
          const res = await requestWithCookie(runtime.app, 'POST', path, { body });
          assert.equal(res.status, 401, `signed-out POST ${path}`);
          assert.equal((await res.json()).code, 'auth/not-signed-in');
        }

        // Owner session admitted on every family.
        for (const path of protectedGets) {
          const res = await requestWithCookie(runtime.app, 'GET', path, { cookie: owner.cookie });
          assert.equal(res.status, 200, `owner GET ${path}: ${await res.clone().text()}`);
        }
        let res = await requestWithCookie(runtime.app, 'GET', '/api/v1/v7/team/status', { cookie: owner.cookie });
        let rev = (await res.json()).revision;
        res = await requestWithCookie(runtime.app, 'POST', '/api/v1/v7/team/workspaces', {
          cookie: owner.cookie, body: teamWorkspaceBody(rev, runtime.bootstrap.workspaceId),
        });
        assert.equal(res.status, 200, JSON.stringify(await res.clone().json()));
        rev = (await res.json()).revision;
        res = await requestWithCookie(runtime.app, 'POST', '/api/v1/v7/team/plans', {
          cookie: owner.cookie, body: teamPlanBody(rev, runtime.bootstrap.workspaceId, 'plan-auth'),
        });
        assert.equal(res.status, 200, JSON.stringify(await res.clone().json()));
        rev = (await res.json()).revision;
        res = await requestWithCookie(runtime.app, 'POST', '/api/v1/v7/routing/decide', {
          cookie: owner.cookie, body: { request: {} },
        });
        assert.equal(res.status, 200, JSON.stringify(await res.clone().json()));

        // A different signed-in account fails closed everywhere, even when
        // spoofing ownerId/actor fields; nothing is created or mutated.
        for (const path of protectedGets) {
          const res2 = await requestWithCookie(runtime.app, 'GET', path, { cookie: other.cookie });
          assert.equal(res2.status, 403, `non-owner GET ${path}`);
          assert.equal((await res2.json()).code, 'authz/route-not-wired');
        }
        const forged = [
          ['/api/v1/v7/routing/inventory', {
            expectedRevision: rev, ownerId: runtime.bootstrap.owner.id, entries: routingEntries(),
          }],
          ['/api/v1/v7/routing/decide', { request: {}, ownerId: runtime.bootstrap.owner.id }],
          ['/api/v1/v7/team/workspaces', {
            ...teamWorkspaceBody(rev, second.workspaceId), ownerId: runtime.bootstrap.owner.id,
          }],
          ['/api/v1/v7/team/plans', {
            ...teamPlanBody(rev, runtime.bootstrap.workspaceId, 'plan-forged'), ownerId: runtime.bootstrap.owner.id,
          }],
        ];
        for (const [path, body] of forged) {
          const res2 = await requestWithCookie(runtime.app, 'POST', path, { cookie: other.cookie, body });
          assert.equal(res2.status, 403, `non-owner POST ${path}`);
          assert.equal((await res2.json()).code, 'authz/route-not-wired');
        }
        for (const [method, path] of [
          ['PUT', '/api/v1/v7/routing/runtime'], ['PUT', '/api/v1/v7/routing/policy'],
          ['PUT', '/api/v1/v7/team/agents'], ['PATCH', '/api/v1/v7/team/plans/plan-auth'],
          ['POST', '/api/v1/v7/team/plans/plan-auth/assign'], ['POST', '/api/v1/v7/team/plans/plan-auth/activate'],
        ]) {
          const res2 = await requestWithCookie(runtime.app, method, path, { cookie: other.cookie, body: {} });
          assert.equal(res2.status, 403, `non-owner ${method} ${path}`);
        }
        // Nothing forged was persisted: owner state is unchanged.
        res = await requestWithCookie(runtime.app, 'GET', '/api/v1/v7/team/status', { cookie: owner.cookie });
        let status = await res.json();
        assert.equal(status.revision, rev);
        assert.equal(status.counts.workspaces, 1);
        assert.equal(status.counts.plans, 1);
        res = await requestWithCookie(runtime.app, 'GET', '/api/v1/v7/routing/inventory', { cookie: owner.cookie });
        let inv = await res.json();
        assert.equal(inv.revision, 1);
        assert.deepEqual(inv.inventory.entries, []);
        res = await requestWithCookie(runtime.app, 'GET', '/api/v1/v7/team/plans', { cookie: owner.cookie });
        let plans = await res.json();
        assert.deepEqual(plans.plans.map((plan) => plan.id), ['plan-auth']);
      } finally {
        try { runtime.db.close(); } catch { /* closed */ }
        rmSync(dir, { recursive: true, force: true });
      }
    });
  } finally {
    await provider.close();
  }
});
