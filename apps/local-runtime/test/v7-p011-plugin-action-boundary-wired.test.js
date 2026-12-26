// V7.1 P0-11 / SW-473 — POST /api/v1/plugins/:id/action wired through
// executePluginActionBoundary (w418) behind the EXISTING v7BoundaryFacadeOn
// flag. F-01 runtime closure: the route classifies the exact invocation,
// policy-gates it, performs at most ONE final egress decision for a remote
// action, and invokes the existing post-gate body at most once.
//
// Real createApp runtime, temp SQLite file through all migrations, temp
// dataDir, owner loopback listener (@hono/node-server, 127.0.0.1:<ephemeral>),
// real fetch/JSON. Plugin adapters are synthetic in-process stubs (no real
// plugin, provider, browser, network target or owner data). The remote
// gate→egress→invoke once-order and egress-denial paths are exercised through
// the exact wiring function with injected fakes: the existing route's
// 'confidential' content classification cannot pass the pure execution
// policy's confidential-remote prohibition, so a real remote action is
// fail-closed at the policy gate before egress (asserted here too).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { createApp } from '../src/app.js';
import { runV7PluginActionWiring } from '../src/v7PluginActionWiring.js';
import { PLUGIN_ACTION_BOUNDARY_CODES } from '../src/pluginActionBoundary.js';
import { V7_EXECUTION_POLICY_STATE_KEY } from '../src/executionPolicyRuntime.js';
import { V7_SPENDING_STATE_KEY } from '../src/spendingRuntime.js';
import { V7_EGRESS_STATE_KEY } from '../src/egressRuntime.js';
import { classifyPluginAction } from '../../../packages/shall-product/src/pluginEgressClassification.js';
import { toPluginManifest } from '../../../packages/shall-plugins/src/catalog.js';
import { createCatalogAdapters } from '../../../packages/shall-plugins/src/adapters.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const APP_PATH = join(HERE, '../src/app.js');
const HELPER_PATH = join(HERE, '../src/v7PluginActionWiring.js');
const BASE = Date.parse('2026-12-23T00:00:00Z');
const iso = (ms) => new Date(ms).toISOString();
const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const REMOTE_PARAMS = Object.freeze({ url: 'https://remote.w473.invalid/path' });

const ENV_KEYS = [
  'SHALL_API_TOKEN',
  'SHALL_V7_BOUNDARY_FACADE',
  'SHALL_V7_EXECUTION_POLICY',
  'SHALL_V7_UNIFIED_SPENDING',
  'SHALL_V7_EGRESS_ENFORCEMENT',
  'SHALL_V7_HARDWARE_ENFORCEMENT',
  'SHALL_V7_BUDGET_ENFORCEMENT',
  'SHALL_V7_WATCHDOG_ADMISSION_BLOCK',
  'SHALL_NIGHT_SHIFT_EXECUTOR',
  'SHALL_V7_HARDWARE_UNLOAD',
  'SHALL_PLUGIN_APPROVED_ROOTS',
  'SHALL_PLUGIN_APPROVED_CONTEXTS',
  'SHALL_PLUGIN_APPROVED_ORIGINS',
];

// boundarySinks' internal canonical JSON (used only to reproduce the audited
// details hash from the classifier descriptor — no production code is copied).
function canonicalJson(value) {
  if (value === undefined) return 'null';
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((entry) => canonicalJson(entry)).join(',')}]`;
  const keys = Object.keys(value).filter((key) => value[key] !== undefined).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
}

// The gate `details` payload w418's buildGateInput derives from the classifier,
// plus the `kind` boundarySinks.gate merges into every details object.
function expectedGateDetails(classification) {
  return {
    version: 2,
    route: 'POST /api/v1/plugins/:id/action',
    pluginId: classification.pluginId,
    actionId: classification.actionId,
    pluginEgress: {
      schema: classification.schema,
      classification: classification.classification,
      effect: classification.effect,
      code: classification.code,
      origin: classification.origin,
      destinationDigest: classification.destinationDigest,
      operationDigest: classification.operationDigest,
      requiresPolicySideEffect: classification.requiresPolicySideEffect,
    },
    kind: 'plugin_action',
  };
}

function boundaryOperationId(operationKey) {
  const kind = 'plugin_action';
  const rowId = `sink_${kind.slice(0, 20)}_${sha256(`${kind}\n${operationKey ?? ''}`).slice(0, 24)}`;
  return `prompt-run:${rowId}`;
}

function classify(pluginId, actionId, params, metadata) {
  return classifyPluginAction({
    pluginId, actionId, params,
    ...(metadata === undefined ? {} : { metadata }),
  });
}

async function withRuntime(options, run) {
  const saved = {};
  for (const key of ENV_KEYS) {
    saved[key] = process.env[key];
    delete process.env[key];
  }
  const dir = mkdtempSync(join(tmpdir(), 'shall-w473-plugin-action-'));
  const calls = [];
  const state = { metadata: null, metadataCalls: [] };
  const adapters = createCatalogAdapters().map((adapter) => (
    adapter.id === 'git' || adapter.id === 'playwright' || adapter.id === 'docker'
      ? {
        ...adapter,
        execute: async (actionId, params) => {
          calls.push({ pluginId: adapter.id, actionId, params });
          return { ok: true, data: { synthetic: true, pluginId: adapter.id, actionId }, meta: {} };
        },
      }
      : adapter
  ));
  let runtime = null;
  let server = null;
  try {
    runtime = createApp({
      dbPath: join(dir, 'w473.db'), dataDir: dir, autoStartScheduler: false,
      v7Now: () => BASE,
      pluginAdapters: adapters,
      pluginActionHostMetadata: (pluginId, actionId) => {
        state.metadataCalls.push([pluginId, actionId]);
        return state.metadata;
      },
      v7BoundaryFacade: options.facade === true,
      ...(options.facade === true ? {
        v7PromptCostEstimator: () => ({
          pricing: 'fixed', estimatedMaxMinor: 60, estimatedMaxTokens: 0, estimatedMaxTimeMs: 0,
          category: 'prompt', source: 'w473-test',
        }),
        v7EgressRegion: 'test-region',
      } : {}),
    });
    const { app, db, bootstrap } = runtime;
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c, 70);
    server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' });
    await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address === 'object' && address.port > 0);
    const base = `http://127.0.0.1:${address.port}`;
    const api = async (method, path, body) => {
      const init = { method, headers: {} };
      if (body !== undefined) {
        init.headers['content-type'] = 'application/json';
        init.body = JSON.stringify(body);
      }
      const res = await fetch(`${base}${path}`, init);
      const text = await res.text();
      let parsed = null;
      try { parsed = text ? JSON.parse(text) : null; } catch { parsed = null; }
      return { status: res.status, body: parsed, text };
    };
    const h = {
      runtime, app, db, bootstrap, calls, state, dir, base,
      post: (path, body) => api('POST', path, body),
      get: (path) => api('GET', path),
      createProject: async () => {
        const res = await h.post('/api/v1/projects', { workspaceId: bootstrap.workspaceId, name: 'W473 plugin action project' });
        assert.equal(res.status, 201, JSON.stringify(res.body));
        return res.body.project.id;
      },
      installAndEnable: async (pluginId) => {
        const installed = await h.post('/api/v1/plugins/install', { manifest: toPluginManifest(pluginId) });
        assert.equal(installed.status, 201, JSON.stringify(installed.body).slice(0, 500));
        const enabled = await h.post(`/api/v1/plugins/${pluginId}/enable`, { acknowledgePermissions: true });
        assert.equal(enabled.status, 200, JSON.stringify(enabled.body).slice(0, 500));
      },
      auditRows: () => db.prepare("SELECT * FROM audit_events WHERE action = 'v7.boundary.sink' ORDER BY ts, rowid").all()
        .map((row) => ({ ...row, payload: JSON.parse(row.payload_json) })),
      pluginActionAudits: () => h.auditRows().filter((row) => row.payload.kind === 'plugin_action'),
      stateRowCount: (key) => db.prepare('SELECT COUNT(*) AS c FROM workforce_settings WHERE key = ?').get(key).c,
      egressLedger: () => {
        const row = db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(V7_EGRESS_STATE_KEY);
        if (!row) return [];
        const parsed = JSON.parse(row.value_json);
        return Array.isArray(parsed?.egress?.ledger) ? parsed.egress.ledger : [];
      },
      addRule: async (effect, extra = {}) => {
        const res = await h.post('/api/v1/v7/policy/rules', {
          effect, workspaceId: bootstrap.workspaceId, action: 'execute', ...extra,
        });
        assert.equal(res.status, 201, JSON.stringify(res.body));
        return res.body.rule;
      },
    };
    return await run(h);
  } finally {
    try { if (server) await new Promise((resolveClose) => server.close(resolveClose)); } catch { /* best effort */ }
    try { if (runtime) await runtime.scheduler.stop({ timeoutMs: 100 }); } catch { /* best effort */ }
    try { if (runtime) runtime.db.close(); } catch { /* best effort */ }
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
    for (const key of ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  }
}

// ===========================================================================
// 1. Flag OFF (default) — legacy path unchanged.
// ===========================================================================
test('W473 flag OFF: plugin action keeps the legacy path (no classification/gate/audit), including an action classified unknown when ON', async () => {
  await withRuntime({ facade: false }, async (h) => {
    assert.equal(h.runtime.v7Boundary, null, 'facade is inactive by default');
    await h.createProject();
    await h.installAndEnable('git');
    await h.installAndEnable('playwright');

    const git = await h.post('/api/v1/plugins/git/action', { actionId: 'status', params: {} });
    assert.equal(git.status, 200, JSON.stringify(git.body));
    assert.equal(git.body.ok, true);
    assert.equal(h.calls.length, 1);
    assert.equal(h.calls[0].actionId, 'status');
    assert.equal(JSON.stringify(git.body).includes('executionBoundary'), false, 'legacy response shape unchanged');

    // With the flag ON this opaque URL is unknown/quarantined. OFF must keep
    // the legacy path exactly as before: no classification, no gate, invoke once.
    const opaque = await h.post('/api/v1/plugins/playwright/action', {
      actionId: 'run', params: { url: 'data:text/html,w473-off-legacy' },
    });
    assert.equal(opaque.status, 200, JSON.stringify(opaque.body));
    assert.equal(opaque.body.ok, true);
    assert.equal(h.calls.length, 2);
    assert.equal(h.calls[1].pluginId, 'playwright');

    assert.equal(h.auditRows().length, 0, 'no v7.boundary.sink audit rows when OFF');
    for (const key of [V7_EXECUTION_POLICY_STATE_KEY, V7_SPENDING_STATE_KEY, V7_EGRESS_STATE_KEY]) {
      assert.equal(h.stateRowCount(key), 0, `${key} state row must not exist when OFF`);
    }
  });
});

// ===========================================================================
// 2. Flag ON — allowed local read, operation ids/audit.
// ===========================================================================
test('W473 flag ON local read: gate allows once, no egress, invoke once, audit binds the classifier operation id and never raw params', async () => {
  await withRuntime({ facade: true }, async (h) => {
    assert.ok(h.runtime.v7Boundary, 'facade is active');
    await h.createProject();
    await h.installAndEnable('git');
    const params = { repoPath: '/tmp/w473-synthetic-owner-secret', limit: 7 };
    const expected = classify('git', 'status', params);
    assert.equal(expected.classification, 'local');
    assert.equal(expected.effect, 'read_only');

    const res = await h.post('/api/v1/plugins/git/action', { actionId: 'status', params });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.ok, true);
    assert.equal(h.calls.length, 1, 'adapter invoked exactly once');
    assert.equal(h.calls[0].pluginId, 'git');
    assert.equal(h.calls[0].actionId, 'status');
    assert.equal(h.calls[0].params.repoPath, params.repoPath);
    assert.deepEqual(h.state.metadataCalls, [['git', 'status']], 'host metadata supplier was called, no request metadata was used');

    const audits = h.pluginActionAudits();
    assert.equal(audits.length, 1, 'exactly one boundary audit row');
    const payload = audits[0].payload;
    assert.equal(payload.schema, 'shall.executionBoundary.sink.v1');
    assert.equal(payload.allowed, true);
    assert.equal(payload.decision, 'allow');
    assert.equal(payload.classification, 'confidential');
    assert.equal(payload.destination.id, 'local:plugin');
    assert.equal(payload.destination.locality, 'local');
    assert.equal(payload.egress, null, 'local action has no remote egress');
    assert.equal(payload.operationKeySha256, sha256(expected.operationId),
      'gate operationKey is the classifier operation id (redacted-args bound)');
    assert.equal(payload.operationId, boundaryOperationId(expected.operationId));
    assert.match(payload.operationId, /^prompt-run:sink_plugin_action_[0-9a-f]{24}$/);
    assert.equal(payload.detailsSha256, sha256(canonicalJson(expectedGateDetails(expected))),
      'the gate received the classifier descriptor with the existing confidential content view');
    assert.equal(JSON.stringify(payload).includes('w473-synthetic-owner-secret'), false, 'audit row is content-free');
    assert.equal(res.text.includes('w473-synthetic-owner-secret'), false, 'response does not echo the operation params');
    assert.equal(h.egressLedger().length, 0, 'local action writes no remote egress ledger entry');
  });
});

// ===========================================================================
// 3. Flag ON — allowed local mutation through HOST-OWNED catalog metadata.
// ===========================================================================
test('W473 flag ON local mutation: validated host metadata escalates the policy side-effect view; gate sees it and invoke runs once', async () => {
  await withRuntime({ facade: true }, async (h) => {
    await h.createProject();
    await h.installAndEnable('git');

    // No host metadata → read_only (control).
    const readParams = {};
    const readExpected = classify('git', 'status', readParams);
    const read = await h.post('/api/v1/plugins/git/action', { actionId: 'status', params: readParams });
    assert.equal(read.status, 200, JSON.stringify(read.body));
    const readAudit = h.pluginActionAudits().at(-1).payload;
    assert.equal(readAudit.detailsSha256, sha256(canonicalJson(expectedGateDetails(readExpected))));

    // Host-owned metadata raises the same action to local_mutation.
    h.state.metadata = Object.freeze({ pluginId: 'git', actionId: 'status', effect: 'local_mutation', network: 'none' });
    const mutationExpected = classify('git', 'status', readParams, h.state.metadata);
    assert.equal(mutationExpected.classification, 'local');
    assert.equal(mutationExpected.effect, 'local_mutation');
    assert.equal(mutationExpected.requiresPolicySideEffect, true);
    const mutation = await h.post('/api/v1/plugins/git/action', { actionId: 'status', params: readParams });
    h.state.metadata = null;
    assert.equal(mutation.status, 200, JSON.stringify(mutation.body));
    assert.equal(mutation.body.ok, true);
    assert.equal(h.calls.length, 2, 'only the two allowed requests invoked the adapter');

    const mutationAudit = h.pluginActionAudits().at(-1).payload;
    assert.equal(mutationAudit.allowed, true);
    assert.equal(mutationAudit.destination.id, 'local:plugin');
    assert.equal(mutationAudit.operationKeySha256, sha256(mutationExpected.operationId),
      'local_mutation changes the classified operation identity');
    assert.notEqual(mutationExpected.operationId, readExpected.operationId);
    assert.equal(mutationAudit.detailsSha256, sha256(canonicalJson(expectedGateDetails(mutationExpected))),
      'gate details carry effect=local_mutation and requiresPolicySideEffect=true');
    assert.equal(mutationAudit.egress, null, 'a local mutation never calls egress');
    assert.equal(h.egressLedger().length, 0);
    assert.equal(readAudit.operationKeySha256, sha256(readExpected.operationId));
  });
});

// ===========================================================================
// 4. Flag ON — unknown classification denied before gate/invoke.
// ===========================================================================
test('W473 flag ON unknown classification: denied before v7SinkGate and invoke, no boundary audit or egress ledger entry', async () => {
  await withRuntime({ facade: true }, async (h) => {
    await h.createProject();
    await h.installAndEnable('docker');
    await h.installAndEnable('playwright');

    const expectedDocker = classify('docker', 'engine.info', {});
    assert.equal(expectedDocker.classification, 'unknown');
    const docker = await h.post('/api/v1/plugins/docker/action', { actionId: 'engine.info', params: {} });
    assert.equal(docker.status, 403, JSON.stringify(docker.body));
    assert.equal(docker.body.code, PLUGIN_ACTION_BOUNDARY_CODES.EGRESS_UNKNOWN);
    assert.equal(docker.body.code, 'plugin_action_boundary/egress_unknown');
    const d = docker.body.executionBoundary;
    assert.equal(d.schema, 'shall.pluginActionBoundary.v1');
    assert.equal(d.kind, 'plugin_action');
    assert.equal(d.allowed, false);
    assert.equal(d.decision, 'deny');
    assert.equal(d.operationId, expectedDocker.operationId);
    assert.equal(d.operationDigest, expectedDocker.operationDigest);
    assert.equal(d.destination, null);
    assert.equal(h.calls.length, 0, 'unknown action never invoked the adapter');
    assert.equal(h.pluginActionAudits().length, 0, 'denied BEFORE v7SinkGate: no boundary audit row');
    assert.equal(h.egressLedger().length, 0, 'unknown action wrote no egress ledger entry');
    assert.equal(JSON.stringify(docker.body).includes('boundary/egress_unknown') || docker.text.includes('egress_unknown'), true);
    assert.equal(JSON.stringify(docker.body).includes('quarantine_unknown_destination'), false, 'classifier quarantine code is not leaked into the HTTP body');

    const unknownParams = { url: 'data:text/html,w473-unknown-secret-token' };
    const expectedPlaywright = classify('playwright', 'run', unknownParams);
    assert.equal(expectedPlaywright.classification, 'unknown');
    const playwright = await h.post('/api/v1/plugins/playwright/action', { actionId: 'run', params: unknownParams });
    assert.equal(playwright.status, 403, JSON.stringify(playwright.body));
    assert.equal(playwright.body.code, 'plugin_action_boundary/egress_unknown');
    assert.equal(playwright.body.executionBoundary.operationId, expectedPlaywright.operationId);
    assert.equal(h.calls.length, 0);
    assert.equal(h.pluginActionAudits().length, 0);
    assert.equal(playwright.text.includes('w473-unknown-secret-token'), false, 'raw params are not echoed in the denial');
  });
});

// ===========================================================================
// 5. Flag ON — approval gate denial preserved; exact approval unlocks once.
// ===========================================================================
test('W473 flag ON approval gate: requires_approval 403 is preserved, an exact approval unlocks one invoke, replay is approval_consumed', async () => {
  await withRuntime({ facade: true }, async (h) => {
    await h.createProject();
    await h.installAndEnable('git');
    await h.addRule('requires_approval', { policyId: 'w473-approval-execute' });

    const denied = await h.post('/api/v1/plugins/git/action', { actionId: 'status', params: {} });
    assert.equal(denied.status, 403, JSON.stringify(denied.body));
    assert.equal(denied.body.code, 'policy_requires_approval');
    const boundary = denied.body.executionBoundary;
    assert.equal(boundary.kind, 'plugin_action');
    assert.equal(boundary.allowed, false);
    assert.equal(boundary.decision, 'requires_approval');
    assert.equal(boundary.classification, 'confidential');
    assert.equal(boundary.destination.id, 'local:plugin');
    assert.equal(h.calls.length, 0, 'requires_approval invokes nothing');
    const deniedAudit = h.pluginActionAudits().at(-1).payload;
    assert.equal(deniedAudit.allowed, false);
    assert.equal(deniedAudit.decision, 'requires_approval');
    assert.equal(deniedAudit.code, 'policy_requires_approval');
    assert.equal(deniedAudit.operationId, boundary.operationId);

    const op = boundary.operation;
    assert.ok(op && op.operationId && op.details, 'denial exposes the exact operation facts for an approval');
    assert.equal(op.action, 'execute');
    assert.equal(op.revision, 1);
    const issued = await h.post('/api/v1/v7/policy/approvals', { operation: op, expiresAt: iso(BASE + 3600_000) });
    assert.equal(issued.status, 201, JSON.stringify(issued.body));
    assert.equal(issued.body.approval.operationDigest, boundary.operationDigest);

    const approved = await h.post('/api/v1/plugins/git/action', { actionId: 'status', params: {} });
    assert.equal(approved.status, 200, JSON.stringify(approved.body));
    assert.equal(approved.body.ok, true);
    assert.equal(h.calls.length, 1, 'the exact approval unlocks exactly one adapter invocation');

    const replay = await h.post('/api/v1/plugins/git/action', { actionId: 'status', params: {} });
    assert.equal(replay.status, 403, JSON.stringify(replay.body));
    assert.equal(replay.body.code, 'approval_consumed');
    assert.equal(replay.body.executionBoundary.decision, 'deny');
    assert.equal(h.calls.length, 1, 'a consumed approval never invokes again');
  });
});

// ===========================================================================
// 6. Flag ON — remote classification through the real runtime: policy stops it.
// ===========================================================================
test('W473 flag ON remote classification: the existing confidential content view denies at the gate before egress/invoke, with one remote-destination audit row', async () => {
  await withRuntime({ facade: true }, async (h) => {
    await h.createProject();
    await h.installAndEnable('playwright');
    const params = { url: 'https://remote.w473.invalid/path?token=w473-remote-secret' };
    const expected = classify('playwright', 'run', params);
    assert.equal(expected.classification, 'remote');
    assert.equal(expected.effect, 'network');
    assert.equal(expected.destination.locality, 'remote');

    const res = await h.post('/api/v1/plugins/playwright/action', { actionId: 'run', params });
    assert.equal(res.status, 403, JSON.stringify(res.body));
    assert.equal(res.body.code, 'classification_remote_prohibited');
    const boundary = res.body.executionBoundary;
    assert.equal(boundary.kind, 'plugin_action');
    assert.equal(boundary.allowed, false);
    assert.equal(boundary.decision, 'deny');
    assert.equal(boundary.classification, 'confidential');
    assert.equal(boundary.destination.id, expected.destination.id);
    assert.equal(boundary.destination.locality, 'remote');
    assert.equal(h.calls.length, 0, 'the remote action never reached registry.invoke');
    assert.equal(h.egressLedger().length, 0, 'policy denied before any egress ledger write');

    const audits = h.pluginActionAudits();
    assert.equal(audits.length, 1, 'one gate/audit decision for the remote action');
    const payload = audits[0].payload;
    assert.equal(payload.allowed, false);
    assert.equal(payload.code, 'classification_remote_prohibited');
    assert.equal(payload.destination.id, expected.destination.id);
    assert.equal(payload.egress, null);
    assert.equal(payload.operationKeySha256, sha256(expected.operationId),
      'the remote destination and redacted-args operation id reached the gate');
    assert.equal(payload.operationId, boundary.operationId);
    assert.equal(payload.detailsSha256, sha256(canonicalJson(expectedGateDetails(expected))));
    assert.equal(res.text.includes('w473-remote-secret'), false, 'the denial does not echo URL query credentials');

    // Identical retry: same classified operation identity, still denied before invoke.
    const again = await h.post('/api/v1/plugins/playwright/action', { actionId: 'run', params });
    assert.equal(again.status, 403, JSON.stringify(again.body));
    assert.equal(again.body.executionBoundary.operationId, boundary.operationId);
    assert.equal(h.calls.length, 0);
    assert.equal(h.pluginActionAudits().at(-1).payload.operationKeySha256, sha256(expected.operationId));
  });
});

// ===========================================================================
// 7. Wiring function (the exact callback composition app.js calls): remote
//    gate ONCE → attemptRemote ONCE → invoke ONCE. Fake dependencies only.
// ===========================================================================
function allowedGate(gateInput, operationId = 'prompt-run:sink_plugin_action_w473fake') {
  return {
    schema: 'shall.executionBoundary.sink.v1',
    kind: 'plugin_action',
    allowed: true,
    decision: 'allow',
    code: 'allow',
    boundary: 'api',
    operationId,
    operationRevision: 1,
    operationDigest: `sha256:${'1'.repeat(64)}`,
    action: 'execute',
    category: 'execute',
    classification: 'confidential',
    destination: gateInput.destination,
    cost: { basis: 'included', amountMinor: 0, ceilingMinor: null },
    claims: null,
    reasons: [],
    obligations: [],
    operation: null,
    egress: null,
    httpStatus: 200,
  };
}

test('W473 wiring helper remote allow: authorize → attemptRemote → invoke exactly once with the real callback shapes', async () => {
  const order = [];
  const gateInputs = [];
  const egressCalls = [];
  let blockedCalls = 0;
  const finalResponse = { syntheticResponse: 'existing-route-response' };
  const expected = classify('playwright', 'run', REMOTE_PARAMS);
  assert.equal(expected.classification, 'remote');

  const result = await runV7PluginActionWiring({
    enabled: true, c: { marker: 'ctx' }, pluginId: 'playwright', actionId: 'run', params: REMOTE_PARAMS,
    hostMetadata: null,
    v7SinkGate: async (c, gateInput) => {
      assert.equal(c.marker, 'ctx');
      order.push('gate');
      gateInputs.push(gateInput);
      return allowedGate(gateInput);
    },
    v7Boundary: {
      attemptRemote: async (args, sink) => {
        order.push('egress');
        egressCalls.push({ args, sink });
        assert.equal(typeof sink, 'function');
        return {
          allowed: true, enforced: true, code: 'allow',
          decision: {
            decision: 'allow', code: 'allow', operationDigest: expected.operationDigest,
            classification: 'confidential', destination: args.destination,
          },
          entry: { seq: 7 },
        };
      },
    },
    v7SinkBlocked: () => { blockedCalls += 1; return { blocked: true }; },
    invoke: async () => { order.push('invoke'); return finalResponse; },
  });

  assert.equal(result, finalResponse, 'the allowed invocation returns the existing route Response');
  assert.deepEqual(order, ['gate', 'egress', 'invoke'], 'gate → one final egress → invoke, in that order');
  assert.equal(gateInputs.length, 1, 'authorize called exactly once');
  assert.equal(egressCalls.length, 1, 'attemptRemote called exactly once');
  assert.equal(blockedCalls, 0, 'no denial response on allow');

  const g = gateInputs[0];
  assert.equal(g.kind, 'plugin_action');
  assert.equal(g.remote, false, 'the helper owns the single final egress; the gate must not run its own');
  assert.equal(g.operationKey, expected.operationId);
  assert.deepEqual(g.destination, expected.destination);
  assert.equal(g.channel, 'tool_call');
  assert.equal(g.sourceKind, 'telemetry');
  assert.equal(g.sourceType, 'system');
  assert.equal(g.effect, 'network');
  assert.equal(g.requiresPolicySideEffect, true);
  assert.equal(g.classification, 'confidential');
  assert.equal(g.details.version, 2);
  assert.equal(g.details.pluginEgress.operationDigest, expected.operationDigest);
  assert.equal(g.details.pluginEgress.classification, 'remote');

  const { args, sink } = egressCalls[0];
  assert.equal(args.operationId, 'prompt-run:sink_plugin_action_w473fake');
  assert.equal(args.content, expected.egress.content, 'exact redacted canonical operation content');
  assert.deepEqual(args.destination, expected.destination);
  assert.equal(args.channel, 'tool_call');
  assert.equal(args.sourceId, null);
  assert.equal(args.sourceKind, 'telemetry');
  assert.equal(args.sourceType, 'system');
  assert.equal(await sink(), null, 'the helper passes a no-op sink; it invokes the effect itself');
});

// ===========================================================================
// 8. Wiring function: egress denial/failure → zero invoke, one egress call,
//    the helper denial goes through v7SinkBlocked. Gate approval denial is
//    preserved with its decision.
// ===========================================================================
test('W473 wiring helper denials: egress deny/throw and a requires_approval gate denial never invoke, never re-egress, and use v7SinkBlocked(denial)', async () => {
  for (const scenario of ['egress_denied', 'egress_throws']) {
    let egressCalls = 0;
    let invokeCalls = 0;
    let blockedArg = null;
    const sentinel = { syntheticDenied: scenario };
    const result = await runV7PluginActionWiring({
      enabled: true, c: {}, pluginId: 'playwright', actionId: 'run', params: REMOTE_PARAMS,
      v7SinkGate: async (c, gateInput) => allowedGate(gateInput),
      v7Boundary: {
        attemptRemote: async (args) => {
          egressCalls += 1;
          if (scenario === 'egress_throws') {
            throw Object.assign(new Error('synthetic egress failure'), { code: 'egress_w473_failed' });
          }
          return {
            allowed: false, enforced: true, code: 'deny_approval_required',
            decision: {
              decision: 'deny', code: 'deny_approval_required', operationDigest: 'sha256:' + '3'.repeat(64),
              classification: 'confidential', destination: args.destination,
            },
            entry: null,
          };
        },
      },
      v7SinkBlocked: (c, denial) => { blockedArg = denial; return sentinel; },
      invoke: async () => { invokeCalls += 1; return { shouldNotRun: true }; },
    });
    assert.equal(result, sentinel, 'the helper denial is returned through v7SinkBlocked');
    assert.equal(egressCalls, 1, `${scenario}: exactly one final egress attempt, never a second`);
    assert.equal(invokeCalls, 0, `${scenario}: egress denial/failure never invokes the effect`);
    assert.ok(blockedArg, 'v7SinkBlocked received the outcome.denial object');
    assert.equal(blockedArg.allowed, false);
    assert.equal(blockedArg.kind, 'plugin_action');
    if (scenario === 'egress_denied') {
      assert.equal(blockedArg.code, 'deny_approval_required');
      assert.ok(blockedArg.egress, 'denial carries the whitelisted egress summary');
      assert.equal(blockedArg.egress.allowed, false);
    } else {
      assert.equal(blockedArg.code, PLUGIN_ACTION_BOUNDARY_CODES.EGRESS_FAILED);
      assert.equal(blockedArg.code, 'plugin_action_boundary/egress_failed');
      assert.equal(blockedArg.egress, null);
    }
  }

  // Gate denial with requires_approval: decision/code preserved, zero egress and invoke.
  let blockedArg = null;
  let egressCalls = 0;
  let invokeCalls = 0;
  const sentinel = { syntheticDenied: 'gate_requires_approval' };
  const result = await runV7PluginActionWiring({
    enabled: true, c: {}, pluginId: 'git', actionId: 'status', params: {},
    v7SinkGate: async () => ({
      allowed: false, decision: 'requires_approval', code: 'policy_requires_approval',
      schema: 'shall.executionBoundary.sink.v1', kind: 'plugin_action', operationId: 'prompt-run:sink_plugin_action_w473gate',
      operationRevision: 1, operationDigest: `sha256:${'5'.repeat(64)}`, action: 'execute', category: 'execute',
      classification: 'confidential', destination: { id: 'local:plugin', locality: 'local' },
      cost: { basis: 'included', amountMinor: 0, ceilingMinor: null }, claims: null,
      reasons: [{ code: 'policy_requires_approval', message: 'approval required' }],
      obligations: [], operation: null, egress: null, httpStatus: 403,
    }),
    v7Boundary: { attemptRemote: async () => { egressCalls += 1; return { allowed: true }; } },
    v7SinkBlocked: (c, denial) => { blockedArg = denial; return sentinel; },
    invoke: async () => { invokeCalls += 1; return { shouldNotRun: true }; },
  });
  assert.equal(result, sentinel);
  assert.ok(blockedArg);
  assert.equal(blockedArg.decision, 'requires_approval', 'approval gate decision is preserved');
  assert.equal(blockedArg.code, 'policy_requires_approval');
  assert.equal(blockedArg.allowed, false);
  assert.equal(egressCalls, 0, 'local gate denial reaches no egress');
  assert.equal(invokeCalls, 0, 'gate denial invokes nothing');
});

// ===========================================================================
// 9. Wiring function: OFF skips classification/gate; ON local read + local
//    mutation gate effects (host metadata) are passed to authorize; no egress.
// ===========================================================================
test('W473 wiring helper local/OFF: flag OFF is a pure pass-through; ON local read and local mutation gate the classified effect with zero egress', async () => {
  // OFF: no classification, no gate, no egress, metadata supplier not consulted.
  let gateCalls = 0;
  let egressCalls = 0;
  let invokeCalls = 0;
  let metadataCalls = 0;
  const offResponse = { legacy: true };
  const off = await runV7PluginActionWiring({
    enabled: false, c: {}, pluginId: 'docker', actionId: 'engine.info', params: {},
    hostMetadata: () => { metadataCalls += 1; return { effect: 'local_mutation' }; },
    v7SinkGate: async () => { gateCalls += 1; return allowedGate({ destination: null }); },
    v7Boundary: { attemptRemote: async () => { egressCalls += 1; return { allowed: true }; } },
    v7SinkBlocked: () => assert.fail('OFF must never produce a boundary denial'),
    invoke: async () => { invokeCalls += 1; return offResponse; },
  });
  assert.equal(off, offResponse);
  assert.equal(gateCalls, 0, 'OFF does not call v7SinkGate');
  assert.equal(egressCalls, 0, 'OFF does not call egress');
  assert.equal(invokeCalls, 1);
  assert.equal(metadataCalls, 0, 'OFF does not consult host metadata');

  for (const mutation of [false, true]) {
    const gateInputs = [];
    let egress = 0;
    let invokes = 0;
    const metadata = mutation
      ? { pluginId: 'git', actionId: 'status', effect: 'local_mutation', network: 'none' }
      : undefined;
    const expected = mutation
      ? classify('git', 'status', {}, metadata)
      : classify('git', 'status', {});
    const result = await runV7PluginActionWiring({
      enabled: true, c: {}, pluginId: 'git', actionId: 'status', params: {},
      hostMetadata: () => metadata,
      v7SinkGate: async (c, gateInput) => { gateInputs.push(gateInput); return allowedGate(gateInput, 'prompt-run:sink_plugin_action_w473local'); },
      v7Boundary: { attemptRemote: async () => { egress += 1; return { allowed: true }; } },
      v7SinkBlocked: () => assert.fail('allowed local action must not be blocked'),
      invoke: async () => { invokes += 1; return { ok: true, mutation }; },
    });
    assert.deepEqual(result, { ok: true, mutation });
    assert.equal(gateInputs.length, 1);
    assert.equal(egress, 0, 'a local action never reaches attemptRemote');
    assert.equal(invokes, 1);
    const g = gateInputs[0];
    assert.equal(g.kind, 'plugin_action');
    assert.equal(g.remote, false);
    assert.equal(g.operationKey, expected.operationId);
    assert.equal(g.destination.id, 'local:plugin');
    assert.equal(g.destination.locality, 'local');
    assert.equal(g.effect, mutation ? 'local_mutation' : 'read_only');
    assert.equal(g.requiresPolicySideEffect, mutation);
    assert.equal(g.details.pluginEgress.effect, mutation ? 'local_mutation' : 'read_only');
    assert.equal(g.details.pluginEgress.requiresPolicySideEffect, mutation);
    assert.equal(g.channel, undefined, 'local gate input has no remote channel fields');
  }
});

// ===========================================================================
// 10. Static wiring guard.
// ===========================================================================
test('W473 static wiring: app.js calls the flag-aware wiring helper once at the plugin action route, stays at 16332 lines, and the helper owns the single boundary composition', () => {
  const appSource = readFileSync(APP_PATH, 'utf8');
  const helperSource = readFileSync(HELPER_PATH, 'utf8');
  const appLineCount = appSource.endsWith('\n')
    ? appSource.split('\n').length - 1 : appSource.split('\n').length;
  assert.equal(appLineCount, 16332, 'app.js stays at its base line count');
  assert.ok(appLineCount < 16333, 'app.js line budget (< 16333) holds');

  assert.equal(appSource.split("app.post('/api/v1/plugins/:id/action'").length - 1, 1);
  assert.ok(appSource.includes("import { runV7PluginActionWiring } from './v7PluginActionWiring.js';"));
  assert.ok(appSource.includes('const invokeExistingAction = async () => {'),
    'the existing post-gate body is a closure passed as invoke');
  assert.ok(appSource.includes(
    'return runV7PluginActionWiring({ enabled: v7BoundaryFacadeExplicit, c, pluginId: id, actionId, params: params ?? {}, hostMetadata: pluginActionHostMetadata, v7SinkGate, v7Boundary, v7SinkBlocked, invoke: invokeExistingAction });',
  ), 'the route passes the existing flag, gate, facade, denial helper and invoke closure');
  assert.ok(appSource.includes('pluginAdapters: pluginAdapterOverride = null, pluginActionHostMetadata = null,'),
    'host-owned metadata supplier is an explicit createApp option');
  assert.equal(appSource.includes('operationKey: `plugin-action:${id}:${actionId}`'), false,
    'the legacy route-local gate block is replaced, not kept');
  assert.equal(appSource.split('runV7PluginActionWiring({ enabled:').length - 1, 1,
    'exactly one wiring call site in app.js');
  assert.equal(appSource.includes('executePluginActionBoundary'), false,
    'app.js reaches the boundary only through the flag-aware wiring helper');

  const offIndex = helperSource.indexOf('if (enabled !== true) return invoke();');
  const executeIndex = helperSource.indexOf('await executePluginActionBoundary({');
  assert.ok(offIndex > 0, 'the flag-OFF pass-through exists in the helper');
  assert.ok(executeIndex > offIndex, 'flag OFF returns before classification/gate/egress');
  assert.ok(helperSource.includes('authorize: (gateInput) => v7SinkGate(c, gateInput)'));
  assert.ok(helperSource.includes('attemptRemote: (args, sink) => v7Boundary.attemptRemote(args, sink)'));
  assert.equal(helperSource.includes('remote: true'), false, 'the wiring never sets remote:true at the gate');
  assert.ok(helperSource.includes('if (outcome.allowed !== true) return v7SinkBlocked(c, outcome.denial);'),
    'every denial goes through the shared v7SinkBlocked response');
  assert.ok(helperSource.includes('return outcome.result;'));
  assert.ok(helperSource.includes("const metadata = typeof hostMetadata === 'function' ? hostMetadata(pluginId, actionId) : undefined;"),
    'classification metadata can only come from the host-owned supplier, never from request params');
  assert.equal(helperSource.includes('params.metadata'), false);
  assert.equal(helperSource.includes('gateInput.metadata'), false);
});
