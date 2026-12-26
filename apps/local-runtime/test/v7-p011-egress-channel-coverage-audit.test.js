// SW-395 / V7.1 P0-11 R05 — independent egress channel coverage audit.
//
// Audit-only test file (no production source edits). It builds real temp
// runtimes (temp SQLite through all 70 migrations + temp dataDir + temp git
// fixture repo) with SHALL_V7_BOUNDARY_FACADE and SHALL_V7_EGRESS_ENFORCEMENT
// ON and injects counted stubs for every outbound primitive (execution runner,
// global fetch, webhook fetch). No real provider, network target, credential
// or owner data is used.
//
// What this file proves (independent of the earlier implementation tests):
//   * every named outbound channel is decided by the pure egress gate:
//     unknown -> quarantine, internal + localOnly -> deny, exact approval ->
//     allow, confidential -> never remote; the sink is called only on allow;
//   * provider CLI dispatch and retry (execute mode) is stopped before the
//     injected runner/spawn with zero calls and a content-free ledger entry;
//   * the proactive webhook (telemetry) adapter is stopped before the injected
//     fetch;
//   * plugin OAuth begin is remote-egress-gated before any authorization URL;
//   * model discovery (HuggingFace) is stopped before the injected global
//     fetch;
//   * help / update check / mobile transport have no outbound fetch; schedule
//     and Night Shift prompts are materialized as `mode: 'ask'` (local Ollama
//     only, no provider fallback) - i.e. they are not remote provider channels.
//
// Findings and limits (e.g. plugin action / Playwright adapter reach, auth
// token exchange) live in
// docs/implementation/workstreams/v7-p011-egress-channel-coverage-audit.md and
// reports/evidence/v7-p011-egress-channel-coverage-audit-2026-12-23.json.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import { localAIAdmissionTestOptions } from './localAIAdmissionFixture.js'; // W876: synthetic trusted evidence/telemetry for the allowed local-model path
import { V7_EGRESS_STATE_KEY } from '../src/egressRuntime.js';
import { EGRESS_OUTBOUND_CHANNELS } from '../../../packages/shall-product/src/egressPolicy.js';
import { defineProviderFlow } from '../../../packages/shall-plugins/src/connection-lifecycle.js';

const BASE = Date.parse('2026-06-01T00:00:00Z');
const iso = (ms) => new Date(ms).toISOString();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Synthetic privacy marker assembled from parts so a repository secret scanner
// never mistakes it for a credential shape.
const MARKER = ['SYNTHETIC', 'V7', 'EGRESS', 'CHANNEL', 'AUDIT', 'MARKER', '4f2b9c'].join('_');

const LEDGER_KEYS = Object.freeze([
  'approvalId', 'approvedBy', 'at', 'basis', 'channel', 'classification', 'code', 'decision',
  'destination', 'operationDigest', 'operationId', 'quarantined', 'reason', 'schema', 'seq',
].sort());

function fixtureRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w395-repo-'));
  writeFileSync(join(dir, 'notes.txt'), 'synthetic egress audit fixture repository\n');
  const git = (args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();
  git(['init', '-q', '-b', 'main']);
  git(['config', 'user.email', 'audit@shall.local']);
  git(['config', 'user.name', 'W395 Audit']);
  git(['add', '.']);
  git(['commit', '-qm', 'audit fixture baseline']);
  return dir;
}

/**
 * Real createApp over a temp SQLite file + temp dataDir + temp repo.
 * SHALL_V7_BOUNDARY_FACADE / SHALL_V7_EGRESS_ENFORCEMENT are ON unless the
 * caller explicitly disables one (the defaults are both ON for this audit).
 */
async function withAuditRuntime(run, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w395-audit-'));
  const repo = fixtureRepo();
  const clock = { now: BASE };
  const executionCalls = [];
  const localCalls = [];
  const runtime = createApp({ ...localAIAdmissionTestOptions(['w395-local']),
    dbPath: join(dir, 'w395-audit.db'),
    dataDir: dir,
    autoStartScheduler: false,
    v7Now: () => clock.now,
    scheduleNow: () => clock.now,
    v7HostResourceFacts: () => ({}),
    v7BoundaryFacade: options.facade !== false,
    v7EgressEnforcement: options.egress !== false,
    v7EgressRegion: 'audit-region',
    v7PromptCostEstimator: () => ({
      pricing: 'fixed', estimatedMaxMinor: 60, estimatedMaxTokens: 0,
      estimatedMaxTimeMs: 0, category: 'prompt', source: 'w395-egress-audit',
    }),
    scheduler: { pollMs: 5, heartbeatMs: 500, leaseMs: 30000, monitorMs: 20 },
    executionRunner: async (args) => {
      executionCalls.push(args);
      return { output: 'controlled egress audit sink reached', exitCode: 0, durationMs: 1 };
    },
    codingModelCall: async (args) => {
      localCalls.push(args);
      return args.chat ? 'W395 LOCAL MODEL SYNTHETIC ANSWER' : '{}';
    },
    ...(options.createApp ?? {}),
  });
  try {
    const { app, db, bootstrap } = runtime;
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c, 70, 'all 70 migrations applied');
    const api = async (method, path, body) => {
      const init = { method, headers: {} };
      if (body !== undefined) {
        init.headers['content-type'] = 'application/json';
        init.body = JSON.stringify(body);
      }
      const res = await app.request(`http://localhost${path}`, init);
      let data = null;
      try { data = await res.clone().json(); } catch { /* non-JSON */ }
      return { status: res.status, body: data };
    };
    const get = (path) => api('GET', path);
    const post = (path, body) => api('POST', path, body ?? {});
    const createProject = async (name = 'W395 egress audit project') => {
      const res = await post('/api/v1/projects', {
        workspaceId: bootstrap.workspaceId, name, repoPath: repo,
      });
      assert.equal(res.status, 201, JSON.stringify(res.body));
      return res.body.project.id;
    };
    const ledger = () => runtime.v7Egress.listLedger({ limit: 500 }).entries;
    const stateRaw = () => db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(V7_EGRESS_STATE_KEY)?.value_json ?? '';
    const drain = async (promptId) => {
      runtime.scheduler.start();
      let row;
      for (let i = 0; i < 500; i += 1) {
        row = db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(promptId);
        if (row && !['queued', 'running'].includes(row.status)) break;
        await sleep(20);
      }
      await runtime.scheduler.stop({ timeoutMs: 2000 });
      assert.ok(row, 'prompt row exists');
      return row;
    };
    try {
      return await run({
        runtime, app, db, bootstrap, clock, dir, repo,
        executionCalls, localCalls, api, get, post, createProject, ledger, stateRaw, drain,
      });
    } finally {
      try { await runtime.scheduler.stop({ timeoutMs: 100 }); } catch { /* already stopped */ }
      try { runtime.db.close(); } catch { /* already closed */ }
    }
  } finally {
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    try { rmSync(repo, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

// ---------------------------------------------------------------------------
// 1. All eight named outbound channels through the runtime egress gate:
//    unknown quarantine, local-only deny, approval required, exact approval
//    allow, confidential never remote (all with zero sink calls on deny).
// ---------------------------------------------------------------------------
test('SW-395 egress audit: all eight outbound channels quarantine unknown, deny local-only, require an exact approval, allow once approved, and never send confidential content; ledger is content-free', async () => {
  await withAuditRuntime(async (h) => {
    const { runtime, bootstrap } = h;
    const actor = { userId: bootstrap.owner.id };
    const gate = runtime.v7Egress;
    assert.equal(gate.status().enabled, true, 'egress enforcement is active');
    assert.equal(gate.status().flagEnabled, true);
    assert.equal(gate.status().policy.localOnly, true, 'default policy is local-only');
    assert.deepEqual(gate.status().channels, [...EGRESS_OUTBOUND_CHANNELS]);

    const destination = { locality: 'remote', providerId: 'audit_remote', region: 'audit-region' };
    let sinkCalls = 0;
    const sink = async () => { sinkCalls += 1; return 'controlled-sink'; };
    const isoPlusHour = iso(BASE + 3600_000);

    // (a) Unknown classification: every channel is quarantined, zero sink calls,
    //     every decision is recorded with the exact channel.
    for (const channel of EGRESS_OUTBOUND_CHANNELS) {
      const out = await gate.attemptRemote({
        operationId: `audit:channel:${channel}`, content: `marker ${MARKER} for ${channel}`,
        destination, channel,
      }, sink);
      assert.equal(out.allowed, false, `${channel}: unknown must not be allowed`);
      assert.equal(out.decision.code, 'quarantine_unknown_classification', `${channel}: quarantine code`);
      assert.equal(out.decision.decision, 'quarantine');
      assert.equal(sinkCalls, 0, `${channel}: the sink is never called while quarantined`);
      const last = h.ledger().at(-1);
      assert.equal(last.operationId, `audit:channel:${channel}`);
      assert.equal(last.channel, channel);
      assert.equal(last.decision, 'quarantine');
      assert.equal(last.code, 'quarantine_unknown_classification');
      assert.equal(last.classification, 'unknown');
    }
    assert.equal(h.ledger().length, EGRESS_OUTBOUND_CHANNELS.length);

    // (b) Owner declaration resolves the generic source to internal. The
    //     default local-only policy then denies every channel (zero sink).
    for (const channel of EGRESS_OUTBOUND_CHANNELS) {
      gate.declareClassification({ classification: 'internal', operationId: `audit:channel:${channel}` }, actor);
    }
    for (const channel of EGRESS_OUTBOUND_CHANNELS) {
      const out = await gate.attemptRemote({
        operationId: `audit:channel:${channel}`, content: `marker ${MARKER} for ${channel}`,
        destination, channel,
      }, sink);
      assert.equal(out.allowed, false, `${channel}: localOnly denies`);
      assert.equal(out.decision.code, 'deny_local_only_policy', `${channel}: localOnly code`);
      assert.equal(out.decision.decision, 'deny');
      assert.equal(out.decision.classification, 'internal');
      assert.equal(sinkCalls, 0, `${channel}: no sink call under localOnly`);
    }

    // (c) Exact destination allowlist. Before any approval every channel must
    //     still be denied (never a silent allow).
    const policyRes = gate.setPolicy({
      localOnly: false,
      allowedDestinations: [{
        providerId: 'audit_remote', region: 'audit-region',
        maxClassification: 'internal', channels: [...EGRESS_OUTBOUND_CHANNELS],
      }],
    }, actor);
    assert.equal(policyRes.policy.localOnly, false);
    assert.equal(policyRes.policy.allowedDestinations.length, 1);

    let approvedChannels = 0;
    for (const channel of EGRESS_OUTBOUND_CHANNELS) {
      const out = await gate.attemptRemote({
        operationId: `audit:channel:${channel}`, content: `marker ${MARKER} for ${channel}`,
        destination, channel,
      }, sink);
      assert.equal(out.allowed, false, `${channel}: approval is required`);
      // With no approval at all the pure code is "required"; once another
      // channel's approval exists the exact digest no longer matches ->
      // "digest mismatch" (pure core's documented filtering order).
      assert.equal(
        out.decision.code,
        approvedChannels === 0 ? 'deny_approval_required' : 'deny_approval_digest_mismatch',
        `${channel}: approval-required/digest-mismatch code`,
      );
      assert.equal(sinkCalls, 0, `${channel}: no sink call without approval`);
      const last = h.ledger().at(-1);
      assert.equal(last.channel, channel);
      assert.equal(last.destination.providerId, 'audit_remote');
      // Approve the exact digest/destination/classification for this channel.
      const approval = gate.approve({
        basis: 'owner_explicit_authorization',
        operationDigest: out.decision.operationDigest,
        classification: 'internal',
        destination: out.decision.destination,
        channels: [channel],
        expiresAt: isoPlusHour,
      }, actor);
      assert.equal(approval.classification, 'internal');
      assert.equal(approval.approvedBy, bootstrap.owner.id, 'approvedBy is the server-derived owner');
      assert.deepEqual(approval.channels, [channel]);
      approvedChannels += 1;
    }

    // (d) Now each channel is allowed exactly when its exact approval matches;
    //     the injected sink is called once per channel. Then raising the same
    //     operation to confidential makes it permanently remote-prohibited.
    for (const channel of EGRESS_OUTBOUND_CHANNELS) {
      const before = sinkCalls;
      const out = await gate.attemptRemote({
        operationId: `audit:channel:${channel}`, content: `marker ${MARKER} for ${channel}`,
        destination, channel,
      }, sink);
      assert.equal(out.allowed, true, `${channel}: exact approval allows`);
      assert.equal(out.decision.code, 'allow_remote_with_basis');
      assert.equal(out.decision.channel, channel);
      assert.equal(sinkCalls, before + 1, `${channel}: the sink is called only on allow`);
      const last = h.ledger().at(-1);
      assert.equal(last.channel, channel);
      assert.equal(last.decision, 'allow');
      assert.equal(last.operationId, `audit:channel:${channel}`);
      assert.ok(last.approvalId, `${channel}: ledger records the approval id`);

      gate.declareClassification({ classification: 'confidential', operationId: `audit:channel:${channel}` }, actor);
      const raised = await gate.attemptRemote({
        operationId: `audit:channel:${channel}`, content: `marker ${MARKER} for ${channel}`,
        destination, channel,
      }, sink);
      assert.equal(raised.allowed, false, `${channel}: confidential can never leave local scope`);
      assert.equal(raised.decision.code, 'deny_classification_remote_prohibited');
      assert.equal(raised.decision.classification, 'confidential');
      assert.equal(sinkCalls, before + 1, `${channel}: raised classification blocks even with a matching approval`);
    }

    const entries = h.ledger();
    assert.equal(entries.length, EGRESS_OUTBOUND_CHANNELS.length * 5, 'one ledger entry per attempt (5 per channel: quarantine, localOnly, approval-required, allow, confidential)');
    for (const entry of entries) {
      assert.deepEqual(Object.keys(entry).sort(), [...LEDGER_KEYS], 'whitelisted content-free ledger keys only');
      assert.ok(EGRESS_OUTBOUND_CHANNELS.includes(entry.channel));
    }
    for (const channel of EGRESS_OUTBOUND_CHANNELS) {
      assert.equal(entries.filter((entry) => entry.channel === channel).length, 5, `${channel}: 5 ledger decisions`);
    }
    assert.equal(sinkCalls, EGRESS_OUTBOUND_CHANNELS.length, 'exactly one sink call per allowed channel');
    const ledgerJson = JSON.stringify(entries);
    assert.ok(!ledgerJson.includes(MARKER), 'raw marker never appears in the ledger');
    assert.ok(!h.stateRaw().includes(MARKER), 'raw marker never appears in persisted egress state');
    assert.equal(h.db.prepare('SELECT COUNT(*) AS c FROM audit_events WHERE payload_json LIKE ?').get(`%${MARKER}%`).c, 0);
  });
});

// ---------------------------------------------------------------------------
// 2. Provider CLI dispatch (execute mode) under BOTH flags ON: the real
//    runtime prompt worker reaches the egress gate and is blocked before the
//    injected runner/spawn; after a policy + exact approval the retry channel
//    is allowed and the runner runs exactly once.
// ---------------------------------------------------------------------------
test('SW-395 egress audit: provider CLI dispatch under both flags ON is blocked before the runner with zero outbound, then an exact dispatch+retry approval allows one controlled run', async () => {
  await withAuditRuntime(async (h) => {
    const { runtime, bootstrap, db } = h;
    const actor = { userId: bootstrap.owner.id };
    const projectId = await h.createProject();
    db.prepare("UPDATE providers SET auth_status='authenticated', eligibility_json='{\"unattendedEligible\":true}' WHERE kind='codex'").run();
    const budget = await h.post('/api/v1/v7/spending/budgets', {
      path: { accountId: bootstrap.owner.id, workspaceId: bootstrap.workspaceId },
      dailyMinor: 5000, monthlyMinor: 5000,
    });
    assert.equal(budget.status, 201, JSON.stringify(budget.body));

    const created = await h.post('/api/v1/prompts', {
      projectId, mode: 'execute', promptText: `Provider prompt ${MARKER} for the remote sink.`,
      metadata: { egress: { classification: 'internal' } },
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const promptId = created.body.id;

    let row = await h.drain(promptId);
    assert.equal(row.status, 'blocked', 'default localOnly policy blocks the provider CLI attempt');
    assert.equal(h.executionCalls.length, 0, 'the injected provider runner/spawn is never called');
    assert.equal(h.localCalls.length, 0, 'the execute prompt must not fall back to the local chat model');
    assert.match(String(row.error), /deny_local_only_policy/);
    let promptLedger = h.ledger().filter((entry) => entry.operationId === `prompt-run:${promptId}`);
    assert.equal(promptLedger.length, 1);
    assert.equal(promptLedger[0].channel, 'dispatch');
    assert.equal(promptLedger[0].decision, 'deny');
    assert.equal(promptLedger[0].code, 'deny_local_only_policy');
    assert.equal(promptLedger[0].classification, 'internal');
    assert.equal(promptLedger[0].destination.providerId, 'provider_cli:codex');
    assert.equal(promptLedger[0].destination.region, 'audit-region');

    // Open the exact destination allowlist. The retry now needs an approval.
    runtime.v7Egress.setPolicy({
      localOnly: false,
      allowedDestinations: [{
        providerId: 'provider_cli:codex', region: 'audit-region',
        maxClassification: 'internal', channels: ['dispatch', 'retry'],
      }],
    }, actor);
    let retry = await h.post(`/api/v1/prompts/${promptId}/retry`, { projectId });
    assert.equal(retry.status, 200, JSON.stringify(retry.body));
    row = await h.drain(promptId);
    assert.equal(row.status, 'blocked');
    assert.equal(h.executionCalls.length, 0);
    promptLedger = h.ledger().filter((entry) => entry.operationId === `prompt-run:${promptId}`);
    let last = promptLedger.at(-1);
    assert.equal(last.channel, 'retry', 'the retry boundary re-evaluates on the retry channel');
    assert.equal(last.code, 'deny_approval_required');
    assert.equal(last.decision, 'deny');

    runtime.v7Egress.approve({
      basis: 'owner_explicit_authorization', operationDigest: last.operationDigest,
      classification: 'internal', destination: last.destination,
      channels: ['dispatch', 'retry'], expiresAt: iso(BASE + 3600_000),
    }, actor);
    retry = await h.post(`/api/v1/prompts/${promptId}/retry`, { projectId });
    assert.equal(retry.status, 200, JSON.stringify(retry.body));
    row = await h.drain(promptId);
    assert.equal(h.executionCalls.length, 1, 'exact approval allows exactly one controlled provider run');
    assert.equal(h.localCalls.length, 0);
    promptLedger = h.ledger().filter((entry) => entry.operationId === `prompt-run:${promptId}`);
    last = promptLedger.at(-1);
    assert.equal(last.decision, 'allow');
    assert.equal(last.code, 'allow_remote_with_basis');
    assert.equal(last.channel, 'retry');
    assert.ok(last.approvalId);
    assert.ok(!JSON.stringify(h.ledger()).includes(MARKER), 'no marker in ledger after allow');
    assert.ok(!h.stateRaw().includes(MARKER), 'no marker in persisted state after allow');
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM audit_events WHERE payload_json LIKE ?').get(`%${MARKER}%`).c, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM prompt_runs WHERE steps_json LIKE ?').get(`%${MARKER}%`).c, 0,
      'no raw marker in prompt log steps');
  });
});

// ---------------------------------------------------------------------------
// 3. Proactive external webhook (telemetry channel): the exact guarded fetch
//    is blocked before the injected fetch sink; only an exact approval allows.
// ---------------------------------------------------------------------------
test('SW-395 egress audit: the proactive webhook telemetry adapter is blocked before the injected fetch and allowed only by exact destination+digest+channel approval', async () => {
  await withAuditRuntime(async (h) => {
    const { runtime, bootstrap } = h;
    const actor = { userId: bootstrap.owner.id };
    const url = 'https://hooks.w395.invalid/collect';
    let fetchCalls = 0;
    const baseFetch = async (calledUrl, init = {}) => {
      fetchCalls += 1;
      return { status: 204, ok: true, calledUrl, body: init.body };
    };
    const guardedFetch = runtime.v7Boundary.wrapWebhookFetch(baseFetch);
    const body = JSON.stringify({ finding: { id: 'w395-audit-finding' }, message: `webhook ${MARKER}` });
    const findingId = 'w395-audit-finding';
    const operationId = `webhook:${findingId}`;

    // Unknown generic source -> quarantine, zero fetch.
    let res = await guardedFetch(url, { method: 'POST', body });
    assert.equal(res.status, 403);
    assert.equal(res.ok, false);
    assert.equal(fetchCalls, 0, 'quarantined webhook never reaches the fetch sink');
    let last = h.ledger().at(-1);
    assert.equal(last.operationId, operationId);
    assert.equal(last.channel, 'telemetry');
    assert.equal(last.decision, 'quarantine');
    assert.equal(last.code, 'quarantine_unknown_classification');
    assert.equal(last.destination.providerId, 'webhook');

    // Declare internal -> default localOnly denies, zero fetch.
    runtime.v7Egress.declareClassification({ classification: 'internal', operationId }, actor);
    res = await guardedFetch(url, { method: 'POST', body });
    assert.equal(res.status, 403);
    assert.equal(res.ok, false);
    assert.equal(fetchCalls, 0, 'localOnly webhook never reaches the fetch sink');
    last = h.ledger().at(-1);
    assert.equal(last.channel, 'telemetry');
    assert.equal(last.decision, 'deny');
    assert.equal(last.code, 'deny_local_only_policy');

    // Allow the exact origin (destination derived from the URL) on telemetry;
    // without an approval the same call is still denied.
    runtime.v7Egress.setPolicy({
      localOnly: false,
      allowedDestinations: [{
        providerId: last.destination.providerId, region: last.destination.region,
        maxClassification: 'internal', channels: ['telemetry'],
      }],
    }, actor);
    res = await guardedFetch(url, { method: 'POST', body });
    assert.equal(res.status, 403);
    assert.equal(res.ok, false);
    assert.equal(fetchCalls, 0);
    last = h.ledger().at(-1);
    assert.equal(last.code, 'deny_approval_required');

    // Exact approval (digest binds the real body including its time/finding).
    runtime.v7Egress.approve({
      basis: 'owner_explicit_authorization', operationDigest: last.operationDigest,
      classification: 'internal', destination: last.destination,
      channels: ['telemetry'], expiresAt: iso(BASE + 3600_000),
    }, actor);
    res = await guardedFetch(url, { method: 'POST', body });
    assert.equal(res.status, 204);
    assert.equal(fetchCalls, 1, 'the exact approval allows exactly one controlled fetch');
    last = h.ledger().at(-1);
    assert.equal(last.channel, 'telemetry');
    assert.equal(last.decision, 'allow');
    assert.equal(last.code, 'allow_remote_with_basis');
    assert.ok(!JSON.stringify(h.ledger()).includes(MARKER));
    assert.ok(!h.stateRaw().includes(MARKER));
  });
});

// ---------------------------------------------------------------------------
// 4. Plugin OAuth begin (remote destination): the real route is remote-egress
//    gated; quarantine -> localOnly -> approval required -> exact approval
//    returns an authorization URL without any network fetch.
// ---------------------------------------------------------------------------
test('SW-395 egress audit: plugin OAuth begin is remote-egress gated (quarantine, localOnly, exact approval) and no network call happens', async () => {
  const flow = defineProviderFlow({
    providerId: 'w395oauth',
    displayName: 'W395 synthetic OAuth provider',
    authorizationEndpoint: 'https://oauth.w395.invalid/authorize',
    tokenEndpoint: 'https://oauth.w395.invalid/token',
    clientId: 'w395-public-client-id',
    redirectUri: 'http://localhost/api/v1/plugins/connections/w395oauth/callback',
    scopes: { requested: ['read:account'] },
    capabilities: [{ id: 'account.read', title: 'Read the synthetic account', requiresScopes: ['read:account'] }],
  });
  const realFetch = globalThis.fetch;
  let globalFetchCalls = 0;
  globalThis.fetch = async () => { globalFetchCalls += 1; throw new Error('no real network in the SW-395 audit'); };
  try {
    await withAuditRuntime(async (h) => {
      const { runtime, bootstrap } = h;
      const actor = { userId: bootstrap.owner.id };
      await h.createProject();
      const body = { returnTarget: { windowId: 'w395-window', route: '/plugins?tab=connected' } };

      const first = await h.post('/api/v1/plugins/connections/w395oauth/begin', body);
      assert.equal(first.status, 403, JSON.stringify(first.body));
      assert.equal(first.body.code, 'quarantine_unknown_classification');
      assert.equal(first.body.executionBoundary.kind, 'plugin_connection_begin');
      assert.equal(first.body.executionBoundary.destination.locality, 'remote');
      assert.equal(first.body.authorizationUrl, undefined, 'no authorization URL is returned while quarantined');
      const operationId = first.body.executionBoundary.operationId;

      runtime.v7Egress.declareClassification({ classification: 'internal', operationId }, actor);
      const second = await h.post('/api/v1/plugins/connections/w395oauth/begin', body);
      assert.equal(second.status, 403, JSON.stringify(second.body));
      assert.equal(second.body.code, 'deny_local_only_policy');
      assert.equal(second.body.authorizationUrl, undefined);

      const destination = second.body.executionBoundary.destination;
      runtime.v7Egress.setPolicy({
        localOnly: false,
        allowedDestinations: [{
          providerId: destination.providerId, region: destination.region,
          maxClassification: 'internal', channels: ['dispatch'],
        }],
      }, actor);
      const third = await h.post('/api/v1/plugins/connections/w395oauth/begin', body);
      assert.equal(third.status, 403, JSON.stringify(third.body));
      assert.equal(third.body.code, 'deny_approval_required');
      assert.equal(third.body.authorizationUrl, undefined);

      runtime.v7Egress.approve({
        basis: 'owner_explicit_authorization',
        operationDigest: third.body.executionBoundary.egress.operationDigest,
        classification: 'internal', destination,
        channels: ['dispatch'], expiresAt: iso(BASE + 3600_000),
      }, actor);
      const begun = await h.post('/api/v1/plugins/connections/w395oauth/begin', body);
      assert.equal(begun.status, 200, JSON.stringify(begun.body));
      assert.equal(begun.body.ok, true);
      assert.equal(new URL(begun.body.authorizationUrl).origin, 'https://oauth.w395.invalid');
      const last = h.ledger().at(-1);
      assert.equal(last.operationId, operationId);
      assert.equal(last.channel, 'dispatch');
      assert.equal(last.decision, 'allow');
      assert.equal(last.code, 'allow_remote_with_basis');
      assert.equal(globalFetchCalls, 0, 'the OAuth begin only builds a URL; no fetch was made');
    }, { createApp: { pluginConnectionFlows: [flow] } });
  } finally {
    globalThis.fetch = realFetch;
  }
});

// ---------------------------------------------------------------------------
// 5. Model discovery (HuggingFace search) is remote-egress gated before the
//    global fetch: quarantine then localOnly deny, with zero fetch.
// ---------------------------------------------------------------------------
test('SW-395 egress audit: model discovery is stopped by the remote egress gate before the injected HuggingFace fetch (quarantine then localOnly)', async () => {
  const realFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = async () => { fetchCalls += 1; throw new Error('no real network in the SW-395 audit'); };
  try {
    await withAuditRuntime(async (h) => {
      const { runtime, bootstrap } = h;
      const actor = { userId: bootstrap.owner.id };
      await h.createProject();
      const first = await h.post('/api/v1/models/discover', { query: 'w395 audit tiny gguf', limit: 5 });
      assert.equal(first.status, 403, JSON.stringify(first.body));
      assert.equal(first.body.code, 'quarantine_unknown_classification');
      assert.equal(first.body.executionBoundary.kind, 'model_discover');
      assert.equal(first.body.executionBoundary.destination.providerId, 'model_registry:huggingface');
      assert.equal(fetchCalls, 0, 'no HuggingFace fetch while quarantined');

      runtime.v7Egress.declareClassification({
        classification: 'internal', operationId: first.body.executionBoundary.operationId,
      }, actor);
      const second = await h.post('/api/v1/models/discover', { query: 'w395 audit tiny gguf', limit: 5 });
      assert.equal(second.status, 403, JSON.stringify(second.body));
      assert.equal(second.body.code, 'deny_local_only_policy');
      assert.equal(fetchCalls, 0, 'no HuggingFace fetch under localOnly');
      const last = h.ledger().at(-1);
      assert.equal(last.channel, 'tool_call');
      assert.equal(last.decision, 'deny');
      assert.equal(last.code, 'deny_local_only_policy');
      assert.equal(last.destination.providerId, 'model_registry:huggingface');
    });
  } finally {
    globalThis.fetch = realFetch;
  }
});

// ---------------------------------------------------------------------------
// 6. Source-level inventory proof for the channels that are NOT outbound in
//    this runtime: help, update check, mobile transport; and for the schedule
//    / Night Shift materializers (mode: 'ask' -> local Ollama only, no paid
//    provider fallback). This is a static audit assertion, not a claim about
//    absent future code.
// ---------------------------------------------------------------------------
test('SW-395 egress audit: help, update check and mobile transport contain no outbound primitive; schedule/Night Shift prompts are ask-mode local-only (no provider fallback)', async () => {
  const runtimeSrc = (name) => readFileSync(new URL(`../src/${name}`, import.meta.url), 'utf8');
  const outboundRe = /\bfetch\s*\(|XMLHttpRequest|new\s+WebSocket|WebSocket\s*\(|node:https?\b|require\(\s*['"]https?['"]\s*\)/;
  for (const name of ['helpRuntime.js', 'updateCenter.js', 'remoteMobile.js', 'v7RemoteRuntime.js']) {
    const src = runtimeSrc(name);
    assert.equal(outboundRe.test(src), false, `${name} must contain no outbound fetch/socket primitive`);
  }
  // Help is explicitly local-only in its own runtime capability contract.
  const help = runtimeSrc('helpRuntime.js');
  assert.ok(help.includes('network: false'), 'help runtime advertises network:false');

  const app = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
  const scheduleSlice = app.slice(
    app.indexOf('const materializeScheduledPrompt'),
    app.indexOf('const scheduleExecutor = new ScheduleExecutor'),
  );
  assert.ok(scheduleSlice.length > 0);
  assert.match(scheduleSlice, /mode: 'ask'/, 'schedule prompts are materialized as ask-mode (local Ollama only)');
  assert.doesNotMatch(scheduleSlice, /mode: 'execute'/, 'schedule prompts never materialize as execute/provider mode');
  const nightSlice = app.slice(
    app.indexOf('const materializeNightShiftPrompt'),
    app.indexOf('const v7NightShiftSpendingActual'),
  );
  assert.ok(nightSlice.length > 0);
  assert.match(nightSlice, /mode: 'ask'/, 'Night Shift prompts are materialized as ask-mode (local Ollama only)');
  assert.doesNotMatch(nightSlice, /mode: 'execute'/);
  assert.match(app, /No eligible local conversational model succeeded; no paid fallback was attempted/,
    'ask-mode conversational dispatch explicitly has no paid provider fallback');
});

// ---------------------------------------------------------------------------
// 7. Schedule and Night Shift materializers under EGRESS ON (facade OFF, so the
//    ask-mode prompt can reach its real local-model path): both prompts are
//    mode:'ask', call only the injected local chat model, never the provider
//    runner, and write no egress ledger entry. This proves they are not remote
//    provider channels in current code (F-03), and that the schedule/Night Shift
//    paths do not silently use the provider CLI wrapper.
// ---------------------------------------------------------------------------
test('SW-395 egress audit: schedule and Night Shift materialized prompts are local ask-mode under EGRESS ON (local model called, zero provider runner, zero egress ledger)', async () => {
  await withAuditRuntime(async (h) => {
    const { runtime, bootstrap, db } = h;
    const projectId = await h.createProject();
    db.prepare("INSERT INTO models (id, source, identifier, publisher, lifecycle) VALUES ('m_w395_local','ollama','w395-local','W395','active')").run();

    // --- schedule executor creates a real mode:'ask' prompt and it runs local.
    const schedule = runtime.schedules.create({
      actorId: bootstrap.owner.id, projectId,
      title: 'W395 scheduled ask prompt',
      instructions: 'Summarize the open work for the audit.',
      timezone: 'UTC', startsAt: iso(BASE + 3600_000),
      recurrence: { freq: 'daily', hour: 1, minute: 0 },
    });
    h.clock.now = BASE + 3600_000;
    const tick = runtime.schedules.tick();
    assert.equal(tick.runsQueued, 1, 'the due schedule run was queued');
    runtime.scheduler.start();
    const execTick = runtime.scheduleExecutor.tick();
    assert.equal(execTick.promptCreated, 1, 'the schedule executor materialized one prompt');
    let schedulePrompt = null;
    for (let i = 0; i < 400; i += 1) {
      schedulePrompt = db.prepare('SELECT * FROM prompt_runs WHERE project_id = ? ORDER BY rowid DESC LIMIT 1').get(projectId);
      if (schedulePrompt && !['queued', 'running'].includes(schedulePrompt.status)) break;
      await sleep(20);
    }
    await runtime.scheduler.stop({ timeoutMs: 2000 });
    assert.ok(schedulePrompt, 'schedule prompt exists');
    assert.equal(schedulePrompt.mode, 'ask', 'a scheduled prompt is ask mode (never execute/provider)');
    assert.equal(schedulePrompt.status, 'completed', String(schedulePrompt.error ?? ''));
    assert.equal(h.localCalls.length, 1, 'the schedule prompt used the local chat model once');
    assert.equal(h.executionCalls.length, 0, 'the schedule prompt never used the provider CLI runner');
    assert.equal(h.ledger().filter((entry) => entry.operationId === `prompt-run:${schedulePrompt.id}`).length, 0,
      'local ask dispatch writes no outbound egress ledger entry');

    // --- Night Shift materializer creates a real mode:'ask' prompt, local only.
    const materialized = runtime.nightShiftExecutor.materializePrompt({
      session: { id: 'ns_w395', workspaceId: bootstrap.workspaceId, ownerId: bootstrap.owner.id, currency: 'USD' },
      task: {
        id: 't_w395', projectId, title: 'Read-only review', category: 'read_only',
        digest: `sha256:${'a'.repeat(64)}`, tools: ['read_file'], writeScopes: [],
      },
      attempt: 1, dispatchId: 'd_w395', commandId: 'ns:w395:t_w395:1', nowIso: iso(h.clock.now),
    });
    const nightRow = await h.drain(materialized.id);
    assert.equal(nightRow.mode, 'ask', 'a Night Shift prompt is ask mode (never execute/provider)');
    assert.equal(nightRow.status, 'completed', String(nightRow.error ?? ''));
    assert.equal(h.localCalls.length, 2, 'the Night Shift prompt used the local chat model once');
    assert.equal(h.executionCalls.length, 0, 'the Night Shift prompt never used the provider CLI runner');
    assert.equal(h.ledger().filter((entry) => entry.operationId === `prompt-run:${materialized.id}`).length, 0,
      'Night Shift local ask dispatch writes no outbound egress ledger entry');
    assert.equal(h.ledger().length, 0, 'this audit run wrote zero outbound ledger entries overall');
  }, { facade: false, egress: true });
});
