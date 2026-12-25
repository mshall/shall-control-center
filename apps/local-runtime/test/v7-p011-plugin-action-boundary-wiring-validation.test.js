// V7.1 P0-11 / SW-481 / R05 — independent validation of w473's
// POST /api/v1/plugins/:id/action boundary wiring (w473) over the w418
// boundary helper and the w402 plugin egress classifier.
//
// VALIDATION ONLY: no source file is edited by this suite. It exercises the
// REAL createApp + owner loopback listener (@hono/node-server on
// 127.0.0.1:<ephemeral>) + real fetch/JSON, with synthetic in-process plugin
// adapter stubs for git / docker / playwright. No real plugin, binary,
// browser, provider, external network target or owner data is used.
//
// The remote allow path is intentionally unreachable through the real runtime
// (the route keeps its existing 'confidential' policy content view, so the
// pure policy denies before egress). The exact w473 wiring function is
// therefore also exercised with injected fake gate/egress dependencies to
// prove the remote order gate ONCE -> egress ONCE -> invoke ONCE and the
// egress deny / throw paths.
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
const WIRED_TEST_PATH = join(HERE, 'v7-p011-plugin-action-boundary-wired.test.js');
const WIRED_DOC_PATH = join(HERE, '../../../docs/implementation/workstreams/v7-p011-plugin-action-boundary-wiring.md');
const BASE = Date.parse('2026-12-23T00:00:00Z');
const iso = (ms) => new Date(ms).toISOString();
const sha256 = (value) => createHash('sha256').update(value).digest('hex');

// Built at runtime so no credential-shaped literal ever enters the file.
const LEAK_NEEDLE = ['w481', 'SYNTHETIC', 'leak', 'needle', 'a1b2'].join('_');
const SYNTHETIC_ROOT = ['/tmp', 'w481-synthetic', 'private', 'repo'].join('/');
const REMOTE_ORIGIN = 'https://remote.w481.invalid';
const REMOTE_PARAMS = Object.freeze({ url: `${REMOTE_ORIGIN}/path?token=${LEAK_NEEDLE}` });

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

// boundarySinks' canonical JSON, reproduced locally so the validation can
// recompute detailsSha256 from the classifier descriptor without importing
// production internals (no production helper is copied into source).
function canonicalJson(value) {
  if (value === undefined) return 'null';
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((entry) => canonicalJson(entry)).join(',')}]`;
  const keys = Object.keys(value).filter((key) => value[key] !== undefined).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
}

// The w418 buildGateInput details shape (documented in the w473 handoff) plus
// the `kind` boundarySinks.gate merges into every details object.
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

function auditRowsFrom(db) {
  return db.prepare("SELECT * FROM audit_events WHERE action = 'v7.boundary.sink' ORDER BY ts, rowid").all()
    .map((row) => ({ ...row, payload: JSON.parse(row.payload_json) }));
}

function pluginActionAuditsFrom(db) {
  return auditRowsFrom(db).filter((row) => row.payload.kind === 'plugin_action');
}

function egressLedgerFrom(db) {
  const row = db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(V7_EGRESS_STATE_KEY);
  if (!row) return [];
  const parsed = JSON.parse(row.value_json);
  return Array.isArray(parsed?.egress?.ledger) ? parsed.egress.ledger : [];
}

function assertNoLeak(label, value, needles = [LEAK_NEEDLE]) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  for (const needle of needles) {
    assert.equal(text.includes(needle), false, `${label} must not contain the synthetic marker`);
  }
}

// w473 doc §2.1: only the shared v7SinkBlocked response shape is serialized;
// the full w418 helper outcome (redacted params / pluginEgress / gate / ...)
// must never be copied to the HTTP body.
function assertDenialBodyShape(label, body) {
  assert.deepEqual(Object.keys(body).sort(), ['code', 'error', 'executionBoundary'],
    `${label}: v7SinkBlockedResponse top-level shape`);
  for (const key of ['pluginEgress', 'redactedParams', 'gate', 'denial', 'invoked', 'result']) {
    assert.equal(Object.prototype.hasOwnProperty.call(body, key), false,
      `${label}: full helper outcome field ${key} is not serialized at the top level`);
    assert.equal(Object.prototype.hasOwnProperty.call(body.executionBoundary, key), false,
      `${label}: executionBoundary does not expose ${key}`);
  }
}

async function withRuntime(options, run) {
  const savedEnv = {};
  for (const key of ENV_KEYS) {
    savedEnv[key] = process.env[key];
    delete process.env[key];
  }
  const dir = mkdtempSync(join(tmpdir(), 'shall-w481-plugin-action-'));
  const calls = [];
  const atInvoke = [];
  const host = { metadata: undefined, lookups: [] };
  let runtimeRef = null;
  const adapters = createCatalogAdapters().map((adapter) => (
    adapter.id === 'git' || adapter.id === 'docker' || adapter.id === 'playwright'
      ? {
        ...adapter,
        execute: async (actionId, params) => {
          // Snapshot is taken INSIDE the effect, after the helper's gates have
          // returned and before the synthetic adapter returns its result.
          atInvoke.push({
            pluginId: adapter.id,
            actionId,
            pluginActionAudits: runtimeRef ? pluginActionAuditsFrom(runtimeRef.db).length : -1,
            pluginActionAllowed: runtimeRef
              ? pluginActionAuditsFrom(runtimeRef.db).map((row) => row.payload.allowed) : [],
            egressLedger: runtimeRef ? egressLedgerFrom(runtimeRef.db).length : -1,
          });
          calls.push({ pluginId: adapter.id, actionId, params });
          return {
            ok: true,
            data: { synthetic: true, pluginId: adapter.id, actionId, validation: 'w481-independent' },
            meta: {},
          };
        },
      }
      : adapter
  ));
  let runtime = null;
  let server = null;
  try {
    runtime = createApp({
      dbPath: join(dir, 'w481.db'), dataDir: dir, autoStartScheduler: false,
      v7Now: () => BASE,
      pluginAdapters: adapters,
      pluginActionHostMetadata: (pluginId, actionId) => {
        host.lookups.push([pluginId, actionId]);
        return host.metadata;
      },
      v7BoundaryFacade: options.facade === true,
      ...(options.facade === true ? {
        v7PromptCostEstimator: () => ({
          pricing: 'fixed', estimatedMaxMinor: 60, estimatedMaxTokens: 0, estimatedMaxTimeMs: 0,
          category: 'prompt', source: 'w481-validation',
        }),
        v7EgressRegion: 'test-region',
      } : {}),
    });
    runtimeRef = runtime;
    const { app, db, bootstrap } = runtime;
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c, 70,
      'all 70 migrations ran on the temp SQLite file');
    server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' });
    await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address === 'object' && address.port > 0, 'ephemeral loopback port');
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
      runtime, app, db, bootstrap, calls, host, atInvoke, dir, base,
      post: (path, body) => api('POST', path, body),
      get: (path) => api('GET', path),
      createProject: async () => {
        const res = await h.post('/api/v1/projects', {
          workspaceId: bootstrap.workspaceId,
          name: 'W481 plugin action validation project',
        });
        assert.equal(res.status, 201, res.text.slice(0, 500));
        return res.body.project.id;
      },
      installAndEnable: async (pluginId) => {
        const installed = await h.post('/api/v1/plugins/install', { manifest: toPluginManifest(pluginId) });
        assert.equal(installed.status, 201, `${pluginId} install: ${installed.text.slice(0, 400)}`);
        const enabled = await h.post(`/api/v1/plugins/${pluginId}/enable`, { acknowledgePermissions: true });
        assert.equal(enabled.status, 200, `${pluginId} enable: ${enabled.text.slice(0, 400)}`);
      },
      auditRows: () => auditRowsFrom(db),
      pluginActionAudits: () => pluginActionAuditsFrom(db),
      egressLedger: () => egressLedgerFrom(db),
      stateRowCount: (key) => db.prepare('SELECT COUNT(*) AS c FROM workforce_settings WHERE key = ?').get(key).c,
      dbText: () => [
        ...db.prepare('SELECT payload_json FROM audit_events').all().map((row) => row.payload_json),
        ...db.prepare('SELECT value_json FROM workforce_settings').all().map((row) => row.value_json ?? ''),
      ].join('\n'),
      addRule: async (effect, extra = {}) => {
        const res = await h.post('/api/v1/v7/policy/rules', {
          effect, workspaceId: bootstrap.workspaceId, action: 'execute', ...extra,
        });
        assert.equal(res.status, 201, res.text.slice(0, 400));
        return res.body.rule;
      },
    };
    return await run(h);
  } finally {
    try { if (server) await new Promise((resolveClose) => server.close(resolveClose)); } catch { /* best effort */ }
    try { if (runtime?.scheduler?.stop) await runtime.scheduler.stop({ timeoutMs: 100 }); } catch { /* best effort */ }
    try { if (runtime?.db) runtime.db.close(); } catch { /* best effort */ }
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
    for (const key of ENV_KEYS) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
  }
}

// ===========================================================================
// 1. Static wiring guard + app.js line gate.
// ===========================================================================
test('W481 static: one plugin-action route calls the flag-aware wiring helper, app.js stays 16407 lines, no legacy gate or direct boundary call remains', () => {
  const appSource = readFileSync(APP_PATH, 'utf8');
  const helperSource = readFileSync(HELPER_PATH, 'utf8');
  const wiredTestSource = readFileSync(WIRED_TEST_PATH, 'utf8');
  const wiredDocSource = readFileSync(WIRED_DOC_PATH, 'utf8');
  const lineCount = appSource.endsWith('\n')
    ? appSource.split('\n').length - 1 : appSource.split('\n').length;
  assert.equal(lineCount, 16407, 'app.js remains at its documented 16,290-line base');
  assert.ok(lineCount < 16408, 'app.js line budget gate (<16,291) holds');

  assert.equal(appSource.split("app.post('/api/v1/plugins/:id/action'").length - 1, 1,
    'exactly one plugin action route registration');
  assert.ok(appSource.includes("import { runV7PluginActionWiring } from './v7PluginActionWiring.js';"));
  assert.equal(appSource.split('runV7PluginActionWiring({ enabled:').length - 1, 1,
    'exactly one wiring call site in app.js');
  assert.equal(appSource.includes('executePluginActionBoundary'), false,
    'app.js reaches the boundary helper only through runV7PluginActionWiring');
  assert.equal(appSource.includes('pluginActionBoundary'), false,
    'no direct pluginActionBoundary import or call in app.js');

  const routeStart = appSource.indexOf("app.post('/api/v1/plugins/:id/action'");
  const routeCall = 'return runV7PluginActionWiring({ enabled: v7BoundaryFacadeExplicit, c, pluginId: id, actionId, params: params ?? {}, hostMetadata: pluginActionHostMetadata, v7SinkGate, v7Boundary, v7SinkBlocked, invoke: invokeExistingAction });';
  const routeCallIndex = appSource.indexOf(routeCall, routeStart);
  assert.ok(routeCallIndex > routeStart, 'route ends with the documented helper call');
  const routeClose = appSource.indexOf('\n  });', routeCallIndex);
  assert.ok(routeClose > routeCallIndex, 'route closure found');
  const routeSource = appSource.slice(routeStart, routeClose);
  assert.ok(routeSource.includes('const invokeExistingAction = async () => {'),
    'the existing post-gate body is the invoke closure');
  assert.ok(routeSource.includes('const { actionId, params } = parsed.body;'),
    'the route reads only actionId and params from the request body');
  assert.equal(routeSource.includes('body.metadata'), false, 'request body metadata is never read');
  assert.equal(routeSource.includes('parsed.body.metadata'), false, 'request body metadata is never read');
  assert.equal(appSource.includes('operationKey: `plugin-action:${id}:${actionId}`'), false,
    'the old route-local gate block is gone, not kept as a second gate');
  assert.ok(appSource.includes('pluginAdapters: pluginAdapterOverride = null, pluginActionHostMetadata = null,'),
    'host-owned metadata supplier is an explicit createApp option (default null)');

  const offIndex = helperSource.indexOf('if (enabled !== true) return invoke();');
  const executeIndex = helperSource.indexOf('await executePluginActionBoundary({');
  assert.ok(offIndex > 0, 'flag OFF pass-through exists');
  assert.ok(executeIndex > offIndex, 'flag OFF returns before classification/gate/egress');
  assert.ok(helperSource.includes('authorize: (gateInput) => v7SinkGate(c, gateInput)'),
    'authorize is the existing v7SinkGate policy gate');
  assert.ok(helperSource.includes('attemptRemote: (args, sink) => v7Boundary.attemptRemote(args, sink)'),
    'attemptRemote is the existing facade attemptRemote, passed through unchanged');
  assert.ok(helperSource.includes('hostMetadata(pluginId, actionId)'),
    'classification metadata comes only from the host-owned supplier');
  assert.ok(helperSource.includes('...(metadata === undefined ? {} : { metadata }),'));
  assert.equal(helperSource.includes('params.metadata'), false, 'params cannot smuggle classification metadata');
  assert.equal(helperSource.includes('remote: true'), false, 'the wiring never sets remote:true at the gate');
  assert.ok(helperSource.includes('if (outcome.allowed !== true) return v7SinkBlocked(c, outcome.denial);'),
    'every denial goes through the shared v7SinkBlocked response');
  assert.ok(helperSource.includes('return outcome.result;'), 'an allowed outcome returns the existing Response');

  // w473 doc consistency: it claims 10 cases; the committed suite has 10.
  assert.equal(wiredTestSource.split('\n').filter((line) => line.startsWith('test(')).length, 10,
    'w473 suite has the documented 10 test() cases');
  assert.ok(wiredDocSource.includes('## 5. Tests (`apps/local-runtime/test/v7-p011-plugin-action-boundary-wired.test.js`, 10 tests)'),
    'w473 doc labels its 10-test section');
  assert.ok(wiredDocSource.includes('10 tests: real loopback runtime'),
    'w473 doc describes 10 tests');
  assert.ok(wiredDocSource.includes('**line count 16,276 → 16,276**'),
    'w473 doc records the unchanged app.js line count');
});

// ===========================================================================
// 2. Flag OFF — the legacy route is unchanged for an allowed local read.
// ===========================================================================
test('W481 flag OFF: allowed git.status invokes the adapter once with the legacy response, no classification/gate/audit/state writes, metadata supplier not consulted', async () => {
  await withRuntime({ facade: false }, async (h) => {
    assert.equal(h.runtime.v7Boundary, null, 'facade is inactive with the flag OFF');
    await h.createProject();
    await h.installAndEnable('git');

    // The synthetic marker rides inside the adapter's allowed repoPath field
    // so the action schema accepts it; it must never reach a response or audit.
    const params = { repoPath: `${SYNTHETIC_ROOT}/${LEAK_NEEDLE}`, limit: 7 };
    const res = await h.post('/api/v1/plugins/git/action', { actionId: 'status', params });
    assert.equal(res.status, 200, res.text.slice(0, 500));
    assert.equal(res.body.ok, true, res.text.slice(0, 500));
    assert.equal(h.calls.length, 1, 'adapter invoked exactly once on the legacy path');
    assert.equal(h.calls[0].pluginId, 'git');
    assert.equal(h.calls[0].actionId, 'status');
    assert.deepEqual(h.calls[0].params, params, 'the adapter receives the exact request params');
    assert.equal(JSON.stringify(res.body).includes('executionBoundary'), false,
      'the legacy response shape is unchanged (no executionBoundary)');
    assert.equal(h.host.lookups.length, 0,
      'flag OFF returns before host metadata lookup (no classification work)');
    assert.equal(h.pluginActionAudits().length, 0, 'no v7.boundary.sink plugin_action audit row');
    assert.equal(h.auditRows().filter((row) => row.payload.kind === 'plugin_action').length, 0);
    assert.equal(h.egressLedger().length, 0, 'no egress ledger entry');
    for (const key of [V7_EXECUTION_POLICY_STATE_KEY, V7_SPENDING_STATE_KEY, V7_EGRESS_STATE_KEY]) {
      assert.equal(h.stateRowCount(key), 0, `${key} state row must not exist when OFF`);
    }
    assertNoLeak('OFF response', res.text);
    assertNoLeak('OFF DB text', h.dbText());
  });
});

// ===========================================================================
// 3. Flag ON — unknown docker action denied BEFORE gate/invoke/audit.
// ===========================================================================
test('W481 flag ON unknown docker action: egress_unknown 403, zero adapter calls, zero plugin_action audit rows, zero egress ledger entries, raw params not echoed', async () => {
  await withRuntime({ facade: true }, async (h) => {
    assert.ok(h.runtime.v7Boundary, 'facade is active');
    await h.createProject();
    await h.installAndEnable('docker');

    const params = { endpoint: '/var/run/docker.sock', token: LEAK_NEEDLE };
    const expected = classify('docker', 'engine.info', params);
    assert.equal(expected.classification, 'unknown');
    assert.equal(expected.code, 'quarantine_unknown_destination');
    assert.equal(h.pluginActionAudits().length, 0, 'precondition: no plugin_action audit yet');

    const res = await h.post('/api/v1/plugins/docker/action', { actionId: 'engine.info', params });
    assert.equal(res.status, 403, res.text.slice(0, 500));
    assert.equal(res.body.code, PLUGIN_ACTION_BOUNDARY_CODES.EGRESS_UNKNOWN);
    assert.equal(res.body.code, 'plugin_action_boundary/egress_unknown');
    const boundary = res.body.executionBoundary;
    assert.ok(boundary, 'the synthetic denial carries executionBoundary');
    assert.equal(boundary.schema, 'shall.pluginActionBoundary.v1');
    assert.equal(boundary.kind, 'plugin_action');
    assert.equal(boundary.allowed, false);
    assert.equal(boundary.decision, 'deny');
    assert.equal(boundary.operationId, expected.operationId);
    assert.equal(boundary.operationDigest, expected.operationDigest);
    assert.equal(boundary.destination, null);
    assertDenialBodyShape('unknown docker', res.body);

    assert.equal(h.calls.length, 0, 'unknown docker action never reached the adapter');
    assert.equal(h.pluginActionAudits().length, 0,
      'denied BEFORE v7SinkGate: zero plugin_action boundary audit rows');
    assert.equal(h.egressLedger().length, 0, 'no egress ledger entry');
    assert.deepEqual(h.host.lookups, [['docker', 'engine.info']],
      'the host metadata supplier was consulted once for classification');
    assertNoLeak('unknown denial response', res.text);
    assertNoLeak('unknown denial JSON', res.body);
    assertNoLeak('unknown denial DB text', h.dbText());
    assert.equal(res.text.includes('quarantine_unknown_destination'), false,
      'the classifier quarantine code is not echoed into the HTTP body');
  });
});

// ===========================================================================
// 4. Flag ON — allowed local read: gate once -> invoke once, audit binds the
//    classifier operation identity, no egress, no raw params/token leak.
// ===========================================================================
test('W481 flag ON local read: one gate audit before the single adapter call, no egress, operationKeySha256/detailsSha256 bind the classifier descriptor, token never leaks', async () => {
  await withRuntime({ facade: true }, async (h) => {
    await h.createProject();
    await h.installAndEnable('git');

    // The synthetic marker rides inside the adapter's allowed repoPath field
    // so the action schema accepts it; it must never reach a response or audit.
    const params = { repoPath: `${SYNTHETIC_ROOT}/${LEAK_NEEDLE}`, limit: 7 };
    const expected = classify('git', 'status', params);
    assert.equal(expected.classification, 'local');
    assert.equal(expected.effect, 'read_only');
    assert.equal(expected.requiresPolicySideEffect, false);

    const res = await h.post('/api/v1/plugins/git/action', { actionId: 'status', params });
    assert.equal(res.status, 200, res.text.slice(0, 500));
    assert.equal(res.body.ok, true, res.text.slice(0, 500));
    assert.ok(res.body.result && res.body.result.ok === true, 'existing {ok,result} response shape');
    assert.equal(JSON.stringify(res.body).includes('executionBoundary'), false,
      'an allowed local read keeps the legacy response shape');

    assert.equal(h.calls.length, 1, 'adapter invoked exactly once');
    assert.equal(h.calls[0].pluginId, 'git');
    assert.equal(h.calls[0].actionId, 'status');
    assert.deepEqual(h.calls[0].params, params, 'the adapter receives the exact request params');
    assert.deepEqual(h.host.lookups, [['git', 'status']],
      'host metadata supplier consulted exactly once with the route ids');

    assert.equal(h.atInvoke.length, 1, 'one at-invoke snapshot');
    assert.equal(h.atInvoke[0].pluginActionAudits, 1,
      'the gate audit row existed BEFORE the adapter was invoked');
    assert.deepEqual(h.atInvoke[0].pluginActionAllowed, [true],
      'the audit row present at invoke time is the allowed gate decision');
    assert.equal(h.atInvoke[0].egressLedger, 0, 'no egress ledger entry existed at invoke time');

    const audits = h.pluginActionAudits();
    assert.equal(audits.length, 1, 'exactly one plugin_action gate audit row (gate called once)');
    const payload = audits[0].payload;
    assert.equal(payload.schema, 'shall.executionBoundary.sink.v1');
    assert.equal(payload.allowed, true);
    assert.equal(payload.decision, 'allow');
    assert.equal(payload.classification, 'confidential',
      'the existing confidential policy content view is preserved');
    assert.equal(payload.destination.id, 'local:plugin');
    assert.equal(payload.destination.locality, 'local');
    assert.equal(payload.egress, null, 'a local action never attempts remote egress');
    assert.equal(payload.operationKeySha256, sha256(expected.operationId),
      'gate operationKey is the classifier operation id (redacted-args bound)');
    assert.equal(payload.operationId, boundaryOperationId(expected.operationId));
    assert.match(payload.operationId, /^prompt-run:sink_plugin_action_[0-9a-f]{24}$/);
    assert.equal(payload.detailsSha256,
      sha256(canonicalJson(expectedGateDetails(expected))),
      'gate details bind the classifier descriptor and effect=read_only');
    assert.equal(h.egressLedger().length, 0, 'local action writes no remote egress ledger entry');

    assertNoLeak('local read response', res.text);
    assertNoLeak('local read plugin_action audit', h.pluginActionAudits());
    assertNoLeak('local read DB text', h.dbText());
    assert.equal(res.text.includes('repoPath'), false, 'raw param keys are not echoed in the response');
  });
});

// ===========================================================================
// 5. Flag ON — host metadata local_mutation is allowed, changes the classified
//    operation identity and the gate details; request-body metadata is ignored,
//    invalid host metadata is quarantined before the gate.
// ===========================================================================
test('W481 flag ON local_mutation: validated host metadata yields one allowed gate + one invoke with local_mutation details; body metadata cannot raise/lower and invalid metadata is quarantined', async () => {
  await withRuntime({ facade: true }, async (h) => {
    await h.createProject();
    await h.installAndEnable('git');

    // Control: no host metadata -> local / read_only.
    h.host.metadata = undefined;
    const control = await h.post('/api/v1/plugins/git/action', { actionId: 'status', params: {} });
    assert.equal(control.status, 200, control.text.slice(0, 400));
    const controlExpected = classify('git', 'status', {});
    assert.equal(controlExpected.effect, 'read_only');
    const controlAudit = h.pluginActionAudits().at(-1).payload;
    assert.equal(controlAudit.operationKeySha256, sha256(controlExpected.operationId));
    assert.equal(h.calls.length, 1);
    assert.equal(h.pluginActionAudits().length, 1);

    // Host-owned metadata raises the same action to local_mutation.
    const metadata = Object.freeze({
      pluginId: 'git', actionId: 'status', effect: 'local_mutation', network: 'none',
    });
    h.host.metadata = metadata;
    const mutationExpected = classify('git', 'status', {}, metadata);
    assert.equal(mutationExpected.classification, 'local');
    assert.equal(mutationExpected.effect, 'local_mutation');
    assert.equal(mutationExpected.requiresPolicySideEffect, true);
    assert.notEqual(mutationExpected.operationId, controlExpected.operationId);

    const mutation = await h.post('/api/v1/plugins/git/action', { actionId: 'status', params: {} });
    assert.equal(mutation.status, 200, mutation.text.slice(0, 400));
    assert.equal(mutation.body.ok, true);
    assert.equal(h.calls.length, 2, 'only the two allowed requests invoked the adapter');
    assert.equal(h.atInvoke[1].pluginActionAudits, 2, 'one gate audit existed before the second invoke');
    assert.equal(h.atInvoke[1].pluginActionAllowed[1], true, 'the gate decision at invoke time was allow');
    assert.equal(h.atInvoke[1].egressLedger, 0, 'local_mutation never writes egress ledger entries');

    const mutationAudit = h.pluginActionAudits().at(-1).payload;
    assert.equal(mutationAudit.allowed, true);
    assert.equal(mutationAudit.destination.id, 'local:plugin');
    assert.equal(mutationAudit.operationKeySha256, sha256(mutationExpected.operationId),
      'local_mutation changes the classified operation identity');
    assert.equal(mutationAudit.detailsSha256,
      sha256(canonicalJson(expectedGateDetails(mutationExpected))),
      'gate details carry effect=local_mutation and requiresPolicySideEffect=true');
    assert.equal(mutationAudit.detailsSha256 !== controlAudit.detailsSha256, true);
    assert.equal(mutationAudit.egress, null);
    assert.equal(h.egressLedger().length, 0);

    // Request-body metadata must be ignored: classification stays read_only.
    h.host.metadata = undefined;
    const bodyMetadata = await h.post('/api/v1/plugins/git/action', {
      actionId: 'status', params: {},
      metadata: { pluginId: 'git', actionId: 'status', effect: 'local_mutation', network: 'none' },
    });
    assert.equal(bodyMetadata.status, 200, bodyMetadata.text.slice(0, 400));
    const bodyAudit = h.pluginActionAudits().at(-1).payload;
    assert.equal(bodyAudit.detailsSha256, controlAudit.detailsSha256,
      'request-body metadata did not alter the gate classification');
    assert.equal(bodyAudit.operationKeySha256, sha256(controlExpected.operationId));
    assert.equal(h.calls.length, 3);

    // Invalid host metadata is quarantined BEFORE the gate and invoke.
    h.host.metadata = { pluginId: 'git', actionId: 'status', effect: 'local_mutation', network: 'none', unexpected: true };
    const invalid = await h.post('/api/v1/plugins/git/action', { actionId: 'status', params: {} });
    h.host.metadata = undefined;
    assert.equal(invalid.status, 403, invalid.text.slice(0, 400));
    assert.equal(invalid.body.code, 'plugin_action_boundary/egress_unknown');
    assert.equal(h.calls.length, 3, 'invalid metadata never invoked the adapter');
    assert.equal(h.pluginActionAudits().length, 3,
      'invalid metadata was denied before the gate: no new plugin_action audit row');
    assert.equal(h.egressLedger().length, 0);
  });
});

// ===========================================================================
// 6. Flag ON — approval: requires_approval gate once -> exact approval ->
//    invoke once -> replay approval_consumed, still one invoke.
// ===========================================================================
test('W481 flag ON approval: one requires_approval gate audit, 0 invoke; exact approval then one allow gate + one invoke; replay approval_consumed keeps invoke count at 1', async () => {
  await withRuntime({ facade: true }, async (h) => {
    await h.createProject();
    await h.installAndEnable('git');
    await h.addRule('requires_approval', { policyId: 'w481-approval-execute' });

    // The synthetic marker rides inside the adapter's allowed repoPath field.
    const params = { repoPath: `${SYNTHETIC_ROOT}/${LEAK_NEEDLE}` };
    const denied = await h.post('/api/v1/plugins/git/action', { actionId: 'status', params });
    assert.equal(denied.status, 403, denied.text.slice(0, 500));
    assert.equal(denied.body.code, 'policy_requires_approval');
    const boundary = denied.body.executionBoundary;
    assert.equal(boundary.kind, 'plugin_action');
    assert.equal(boundary.allowed, false);
    assert.equal(boundary.decision, 'requires_approval');
    assert.equal(boundary.classification, 'confidential');
    assert.equal(boundary.destination.id, 'local:plugin');
    assert.equal(h.calls.length, 0, 'requires_approval invokes nothing');
    assert.equal(h.pluginActionAudits().length, 1, 'exactly one requires_approval gate audit');
    const deniedAudit = h.pluginActionAudits()[0].payload;
    assert.equal(deniedAudit.allowed, false);
    assert.equal(deniedAudit.decision, 'requires_approval');
    assert.equal(deniedAudit.code, 'policy_requires_approval');
    assert.equal(deniedAudit.operationId, boundary.operationId);
    assert.equal(h.egressLedger().length, 0);
    assertDenialBodyShape('approval denied', denied.body);

    const op = boundary.operation;
    assert.ok(op && op.operationId && op.details, 'denial exposes exact operation facts');
    const issued = await h.post('/api/v1/v7/policy/approvals', {
      operation: op, expiresAt: iso(BASE + 3600_000),
    });
    assert.equal(issued.status, 201, issued.text.slice(0, 400));
    assert.equal(issued.body.approval.operationDigest, boundary.operationDigest);
    assertNoLeak('approval issuance response', issued.text);

    const approved = await h.post('/api/v1/plugins/git/action', { actionId: 'status', params });
    assert.equal(approved.status, 200, approved.text.slice(0, 400));
    assert.equal(approved.body.ok, true, approved.text.slice(0, 500));
    assert.equal(h.calls.length, 1, 'the exact approval unlocked exactly one adapter invocation');
    assert.equal(h.pluginActionAudits().length, 2, 'one allow gate audit followed the one approval denial');
    const approvedAudit = h.pluginActionAudits()[1].payload;
    assert.equal(approvedAudit.allowed, true);
    assert.equal(approvedAudit.decision, 'allow');
    assert.equal(h.atInvoke.length, 1);
    assert.equal(h.atInvoke[0].pluginActionAudits, 2, 'both gate audits existed before the single invoke');
    assert.equal(h.atInvoke[0].egressLedger, 0);

    const replay = await h.post('/api/v1/plugins/git/action', { actionId: 'status', params });
    assert.equal(replay.status, 403, replay.text.slice(0, 400));
    assert.equal(replay.body.code, 'approval_consumed');
    assert.equal(replay.body.executionBoundary.decision, 'deny');
    assert.equal(h.calls.length, 1, 'a consumed approval never invokes again');
    assert.equal(h.pluginActionAudits().length, 3, 'the replay produced one more gate audit (deny)');
    const replayAudit = h.pluginActionAudits()[2].payload;
    assert.equal(replayAudit.allowed, false);
    assert.equal(replayAudit.code, 'approval_consumed');
    assert.equal(h.egressLedger().length, 0);
    assertDenialBodyShape('approval replay', replay.body);

    assertNoLeak('approval request responses', [
      denied.text, approved.text, replay.text, issued.text,
    ].join('\n'));
    assertNoLeak('approval DB text', h.dbText());
  });
});

// ===========================================================================
// 7. Flag ON — remote classification: policy denies at the gate before any
//    egress or invoke (one audit row), token never leaks, deterministic retry,
//    and host metadata cannot lower the remote classification.
// ===========================================================================
test('W481 flag ON remote: classification_remote_prohibited at the one gate, 0 invoke, 0 egress ledger entries, no token leak, same operationId on retry, metadata cannot lower it', async () => {
  await withRuntime({ facade: true }, async (h) => {
    await h.createProject();
    await h.installAndEnable('playwright');

    // Host metadata that claims the action is local/no-network must NOT lower
    // the argument-derived remote classification.
    h.host.metadata = Object.freeze({
      pluginId: 'playwright', actionId: 'run', effect: 'read_only', network: 'none',
    });
    const expected = classify('playwright', 'run', REMOTE_PARAMS, h.host.metadata);
    assert.equal(expected.classification, 'remote');
    assert.equal(expected.effect, 'network');
    assert.equal(expected.destination.locality, 'remote');
    assert.equal(expected.origin, REMOTE_ORIGIN);

    const res = await h.post('/api/v1/plugins/playwright/action', { actionId: 'run', params: REMOTE_PARAMS });
    assert.equal(res.status, 403, res.text.slice(0, 500));
    assert.equal(res.body.code, 'classification_remote_prohibited');
    const boundary = res.body.executionBoundary;
    assert.equal(boundary.kind, 'plugin_action');
    assert.equal(boundary.allowed, false);
    assert.equal(boundary.decision, 'deny');
    assert.equal(boundary.classification, 'confidential');
    assert.equal(boundary.destination.id, expected.destination.id);
    assert.equal(boundary.destination.locality, 'remote');
    assertDenialBodyShape('remote', res.body);
    assert.equal(h.calls.length, 0, 'the remote action never reached registry.invoke');
    assert.equal(h.egressLedger().length, 0, 'policy denied before any egress ledger write');

    const audits = h.pluginActionAudits();
    assert.equal(audits.length, 1, 'one remote gate decision / audit row for the first attempt');
    const payload = audits[0].payload;
    assert.equal(payload.allowed, false);
    assert.equal(payload.code, 'classification_remote_prohibited');
    assert.equal(payload.destination.id, expected.destination.id);
    assert.equal(payload.egress, null, 'no final egress ran after the policy denial');
    assert.equal(payload.operationKeySha256, sha256(expected.operationId),
      'the remote destination and redacted-args operation id reached the gate');
    assert.equal(payload.operationId, boundary.operationId);
    assert.equal(payload.detailsSha256,
      sha256(canonicalJson(expectedGateDetails(expected))),
      'gate details bind the remote classifier descriptor');
    assert.equal(payload.destination.locality, 'remote');

    assertNoLeak('remote denial response', res.text);
    assertNoLeak('remote denial JSON', res.body);
    assertNoLeak('remote plugin_action audit', audits);
    assertNoLeak('remote DB text', h.dbText());
    assert.equal(res.text.includes(REMOTE_ORIGIN), false, 'the denial does not echo even the origin URL');

    const again = await h.post('/api/v1/plugins/playwright/action', { actionId: 'run', params: REMOTE_PARAMS });
    assert.equal(again.status, 403, again.text.slice(0, 400));
    assert.equal(again.body.code, 'classification_remote_prohibited');
    assert.equal(again.body.executionBoundary.operationId, boundary.operationId,
      'identical retry keeps the same boundary operation id');
    assert.equal(h.calls.length, 0);
    assert.equal(h.pluginActionAudits().length, 2, 'the retry produced one more gate audit');
    assert.equal(h.egressLedger().length, 0);
    assertNoLeak('remote retry response', again.text);
    h.host.metadata = undefined;
  });
});

// ===========================================================================
// 8. Exact runV7PluginActionWiring with injected fakes — remote allow order:
//    gate ONCE -> attemptRemote ONCE -> invoke ONCE.
// ===========================================================================
function allowedGate(gateInput, operationId = 'prompt-run:sink_plugin_action_w481fake') {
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

test('W481 wiring helper remote allow (injected fakes): exact order gate once -> attemptRemote once -> invoke once, with the documented callback shapes and no raw token in any argument', async () => {
  const order = [];
  const gateInputs = [];
  const egressCalls = [];
  const blockedCalls = [];
  let metadataLookups = 0;
  const finalResponse = { syntheticExistingRouteResponse: 'w481' };
  const expected = classify('playwright', 'run', REMOTE_PARAMS);
  assert.equal(expected.classification, 'remote');
  const cMarker = { marker: 'w481-context' };

  const result = await runV7PluginActionWiring({
    enabled: true, c: cMarker, pluginId: 'playwright', actionId: 'run', params: REMOTE_PARAMS,
    hostMetadata: (pluginId, actionId) => {
      metadataLookups += 1;
      assert.deepEqual([pluginId, actionId], ['playwright', 'run']);
      return undefined;
    },
    v7SinkGate: async (c, gateInput) => {
      assert.equal(c, cMarker);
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
          entry: { seq: 11 },
        };
      },
    },
    v7SinkBlocked: (c, denial) => { blockedCalls.push({ c, denial }); return { blocked: true }; },
    invoke: async () => { order.push('invoke'); return finalResponse; },
  });

  assert.equal(result, finalResponse, 'allowed invocation returns the existing route Response');
  assert.deepEqual(order, ['gate', 'egress', 'invoke'], 'gate -> one egress -> invoke, in that exact order');
  assert.equal(gateInputs.length, 1, 'authorize called exactly once');
  assert.equal(egressCalls.length, 1, 'attemptRemote called exactly once');
  assert.equal(blockedCalls.length, 0, 'no v7SinkBlocked call on allow');
  assert.equal(metadataLookups, 1, 'host metadata supplier consulted once');

  const g = gateInputs[0];
  assert.equal(g.kind, 'plugin_action');
  assert.equal(g.remote, false, 'the helper owns the single final egress; gate remote is false');
  assert.equal(g.operationKey, expected.operationId);
  assert.notEqual(g.operationKey, 'plugin-action:playwright:run');
  assert.deepEqual(g.destination, expected.destination);
  assert.equal(g.channel, 'tool_call');
  assert.equal(g.sourceKind, 'telemetry');
  assert.equal(g.sourceType, 'system');
  assert.equal(g.effect, 'network');
  assert.equal(g.requiresPolicySideEffect, true);
  assert.equal(g.classification, 'confidential');
  assert.equal(g.details.version, 2);
  assert.equal(g.details.route, 'POST /api/v1/plugins/:id/action');
  assert.equal(g.details.pluginId, 'playwright');
  assert.equal(g.details.actionId, 'run');
  assert.equal(g.details.pluginEgress.effect, 'network');
  assert.equal(g.details.pluginEgress.classification, 'remote');
  assert.equal(g.details.pluginEgress.requiresPolicySideEffect, true);
  assert.equal(g.details.pluginEgress.operationDigest, expected.operationDigest);
  assert.equal(g.details.pluginEgress.destinationDigest, expected.destinationDigest);
  assert.equal(g.details.pluginEgress.origin, REMOTE_ORIGIN);
  assert.equal(g.details.pluginEgress.code, expected.code);
  assertNoLeak('gate input', g);

  const { args, sink } = egressCalls[0];
  assert.equal(args.operationId, 'prompt-run:sink_plugin_action_w481fake',
    'final egress binds the gate boundary operationId');
  assert.equal(args.content, expected.egress.content, 'exact redacted canonical operation content');
  assert.deepEqual(args.destination, expected.destination);
  assert.equal(args.channel, 'tool_call');
  assert.equal(args.sourceId, null);
  assert.equal(args.sourceKind, 'telemetry');
  assert.equal(args.sourceType, 'system');
  assert.equal(await sink(), null, 'the helper passes a no-op sink; it invokes the effect itself');
  assertNoLeak('egress args', args);
});

// ===========================================================================
// 9. Wiring helper denials + gate requires_approval + OFF pass-through.
// ===========================================================================
test('W481 wiring helper deny/throw: one gate -> one attemptRemote -> zero invoke and v7SinkBlocked(denial); gate requires_approval preserves decision; OFF is a pure pass-through', async () => {
  for (const scenario of ['egress_denied', 'egress_throws']) {
    const order = [];
    let gateCalls = 0;
    let egressCalls = 0;
    let invokeCalls = 0;
    let blockedCalls = 0;
    let blockedArg = null;
    let blockedCtx = null;
    const sentinel = { syntheticDenied: scenario };
    const cMarker = { marker: 'w481-context' };
    const result = await runV7PluginActionWiring({
      enabled: true, c: cMarker, pluginId: 'playwright', actionId: 'run', params: REMOTE_PARAMS,
      v7SinkGate: async (c, gateInput) => {
        gateCalls += 1;
        order.push('gate');
        return allowedGate(gateInput);
      },
      v7Boundary: {
        attemptRemote: async (args, sink) => {
          egressCalls += 1;
          order.push('egress');
          assert.equal(typeof sink, 'function');
          if (scenario === 'egress_throws') {
            throw Object.assign(new Error('w481 synthetic egress failure'), { code: 'w481_egress_failed' });
          }
          return {
            allowed: false, enforced: true, code: 'deny_approval_required',
            decision: {
              decision: 'deny', code: 'deny_approval_required',
              operationDigest: `sha256:${'3'.repeat(64)}`,
              classification: 'confidential', destination: args.destination,
            },
            entry: null,
          };
        },
      },
      v7SinkBlocked: (c, denial) => {
        blockedCalls += 1;
        blockedCtx = c;
        blockedArg = denial;
        return sentinel;
      },
      invoke: async () => { invokeCalls += 1; return { shouldNotRun: true }; },
    });
    assert.equal(result, sentinel, `${scenario}: helper denial returned through v7SinkBlocked`);
    assert.equal(blockedCtx, cMarker, `${scenario}: the route context is passed to v7SinkBlocked`);
    assert.equal(gateCalls, 1, `${scenario}: gate called exactly once`);
    assert.equal(egressCalls, 1, `${scenario}: exactly one final egress attempt, never a second`);
    assert.equal(invokeCalls, 0, `${scenario}: egress denial/failure never invokes the effect`);
    assert.equal(blockedCalls, 1, `${scenario}: v7SinkBlocked called once`);
    assert.deepEqual(order, ['gate', 'egress'], `${scenario}: order gate -> one egress only`);
    assert.ok(blockedArg, `${scenario}: v7SinkBlocked received the denial object`);
    assert.equal(blockedArg.allowed, false);
    assert.equal(blockedArg.kind, 'plugin_action');
    if (scenario === 'egress_denied') {
      assert.equal(blockedArg.code, 'deny_approval_required');
      assert.ok(blockedArg.egress, 'denial carries the whitelisted egress summary');
      assert.equal(blockedArg.egress.allowed, false);
      assert.equal(blockedArg.egress.channel, 'tool_call');
    } else {
      assert.equal(blockedArg.code, PLUGIN_ACTION_BOUNDARY_CODES.EGRESS_FAILED);
      assert.equal(blockedArg.code, 'plugin_action_boundary/egress_failed');
      assert.equal(blockedArg.egress, null);
      assert.equal(JSON.stringify(blockedArg).includes('w481 synthetic egress failure'), false,
        'the thrown error message is not serialized into the denial');
    }
    assertNoLeak(`${scenario} denial`, blockedArg);
  }

  // Gate requires_approval: decision/code preserved, zero egress and invoke.
  let gateCalls = 0;
  let egressCalls = 0;
  let invokeCalls = 0;
  let blockedArg = null;
  const sentinel = { syntheticDenied: 'gate_requires_approval' };
  const result = await runV7PluginActionWiring({
    enabled: true, c: {}, pluginId: 'git', actionId: 'status', params: {},
    v7SinkGate: async () => {
      gateCalls += 1;
      return {
        allowed: false, decision: 'requires_approval', code: 'policy_requires_approval',
        schema: 'shall.executionBoundary.sink.v1', kind: 'plugin_action',
        operationId: 'prompt-run:sink_plugin_action_w481gate',
        operationRevision: 1, operationDigest: `sha256:${'5'.repeat(64)}`,
        action: 'execute', category: 'execute', classification: 'confidential',
        destination: { id: 'local:plugin', locality: 'local' },
        cost: { basis: 'included', amountMinor: 0, ceilingMinor: null }, claims: null,
        reasons: [{ code: 'policy_requires_approval', message: 'approval required' }],
        obligations: [], operation: null, egress: null, httpStatus: 403,
      };
    },
    v7Boundary: { attemptRemote: async () => { egressCalls += 1; return { allowed: true }; } },
    v7SinkBlocked: (c, denial) => { blockedArg = denial; return sentinel; },
    invoke: async () => { invokeCalls += 1; return { shouldNotRun: true }; },
  });
  assert.equal(result, sentinel);
  assert.equal(gateCalls, 1);
  assert.ok(blockedArg);
  assert.equal(blockedArg.decision, 'requires_approval', 'approval gate decision is preserved');
  assert.equal(blockedArg.code, 'policy_requires_approval');
  assert.equal(blockedArg.allowed, false);
  assert.equal(egressCalls, 0, 'the gate denial never egresses');
  assert.equal(invokeCalls, 0, 'the gate denial invokes nothing');

  // OFF: pure pass-through, before metadata lookup / classification / gate / egress.
  let offGate = 0;
  let offEgress = 0;
  let offInvoke = 0;
  let offMetadata = 0;
  let offBlocked = 0;
  const offResponse = { legacy: true };
  const off = await runV7PluginActionWiring({
    enabled: false, c: {}, pluginId: 'docker', actionId: 'engine.info', params: {},
    hostMetadata: () => { offMetadata += 1; return { effect: 'local_mutation' }; },
    v7SinkGate: async () => { offGate += 1; return allowedGate({ destination: { id: 'local:plugin', locality: 'local' } }); },
    v7Boundary: { attemptRemote: async () => { offEgress += 1; return { allowed: true }; } },
    v7SinkBlocked: () => { offBlocked += 1; return { blocked: true }; },
    invoke: async () => { offInvoke += 1; return offResponse; },
  });
  assert.equal(off, offResponse);
  assert.equal(offGate, 0, 'OFF does not call v7SinkGate');
  assert.equal(offEgress, 0, 'OFF does not call egress');
  assert.equal(offInvoke, 1, 'OFF invokes the existing body once');
  assert.equal(offMetadata, 0, 'OFF does not consult host metadata');
  assert.equal(offBlocked, 0, 'OFF never produces a boundary denial');
});
