// V7.1 P1-06 / SW-464 — regressions for the w453 F1 trusted-echo finding on
// the owner-only GET /api/v1/plugins/health wire projection.
//
// Before the fix, buildPluginHealthWireResponse copied scope.workspaceId and
// the top-level asOf straight from injected server dependencies, bypassing the
// scrubWireValue/scrubWireText path used for report/canonical/provenance.
// These tests pin the fixed behaviour (both now pass scrubWireText), the valid
// behaviour it must not change, and the preserved 200/40-row/auth/405/no-store
// contract.
//
// Synthetic only: in-memory sources, fake auth/owner/resolver/clock, real Hono
// app + real registered handler + real default adapter. No network, spawn,
// SQLite, files, vendor credential or real user data.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';

import { buildPluginHealthBundle } from '../src/pluginHealthAdapter.js';
import {
  PLUGIN_HEALTH_ROUTE_ERROR_SCHEMA,
  PLUGIN_HEALTH_ROUTE_METHOD,
  PLUGIN_HEALTH_ROUTE_PATH,
  PLUGIN_HEALTH_ROUTE_SCHEMA,
  PLUGIN_HEALTH_ROUTE_VERSION,
  buildPluginHealthWireResponse,
  registerPluginHealthRoute,
  scrubWireText,
} from '../src/pluginHealthRoute.js';

const NOW_MS = Date.parse('2026-12-23T00:00:00.000Z');
const NOW_ISO = new Date(NOW_MS).toISOString();
const OWNER_ID = 'user_w464_owner';
const OWNER_WORKSPACE_ID = 'ws_w464_owner';
const OWNER_AUTH = Object.freeze({ principal: Object.freeze({ userId: OWNER_ID }) });
const OTHER_AUTH = Object.freeze({ principal: Object.freeze({ userId: 'user_w464_other' }) });

// Built at runtime so this file contains no credential-shaped literal.
const SYNTHETIC_TOKEN = ['ghp_', 'W464PluginRouteEchoSyntheticToken0123456789'].join('');
const SYNTHETIC_PATH = '/Users/w464-synthetic/private/connection-store.json';
const HOSTILE_WORKSPACE_ID = `ws_${SYNTHETIC_TOKEN} ${SYNTHETIC_PATH}`;
const FORGED_AS_OF = `/Users/w464-synthetic/private/as-of ${SYNTHETIC_TOKEN}`;

function makeHarness(options = {}) {
  const calls = { owner: 0, resolve: 0, collect: 0, now: 0, build: 0 };
  const collected = [];
  const resolveImpl = options.resolveScope
    ?? (() => ({ ok: true, scope: { userKey: OWNER_ID, workspaceId: OWNER_WORKSPACE_ID } }));
  const deps = {
    getAuthContext: (c) => {
      const mode = c.req.header('x-w464-auth');
      if (mode === 'owner') return OWNER_AUTH;
      if (mode === 'other') return OTHER_AUTH;
      return null;
    },
    isInstanceOwner: (ctx) => {
      calls.owner += 1;
      return ctx === OWNER_AUTH;
    },
    resolveScope: (c, ctx) => {
      calls.resolve += 1;
      return resolveImpl(c, ctx);
    },
    collectSources: (scope) => {
      calls.collect += 1;
      collected.push(scope);
      return {};
    },
    now: () => {
      calls.now += 1;
      return NOW_MS;
    },
  };
  if (options.buildBundle !== undefined) {
    deps.buildBundle = (sources, opts) => {
      calls.build += 1;
      return options.buildBundle(sources, opts);
    };
  }
  const app = new Hono();
  registerPluginHealthRoute(app, deps);
  // Same catch-all as app.js: the health route wins when registered first.
  app.get('/api/v1/plugins/:id', (c) => c.json({ error: 'plugin not found' }, 404));
  return {
    app,
    deps,
    calls,
    collected,
    request({ method = 'GET', auth = 'owner' } = {}) {
      const headers = auth === null ? {} : { 'x-w464-auth': auth };
      return app.request(`http://localhost${PLUGIN_HEALTH_ROUTE_PATH}`, { method, headers });
    },
  };
}

function expectNoStore(res) {
  assert.equal(res.headers.get('cache-control'), 'no-store');
}

function assertNoRawSecrets(text, label) {
  assert.equal(text.includes(SYNTHETIC_TOKEN), false, `${label}: raw synthetic token leaked`);
  assert.equal(text.includes('ghp_'), false, `${label}: ghp_ prefix leaked`);
  assert.equal(text.includes(SYNTHETIC_PATH), false, `${label}: raw synthetic path leaked`);
  assert.equal(text.includes('/Users/w464-synthetic'), false, `${label}: path root leaked`);
  assert.equal(text.includes('file://'), false, `${label}: file URL leaked`);
}

test('SW-464 F1a fixed: hostile resolver workspaceId is scrubbed on the wire without changing the 40-row report', async () => {
  const clean = makeHarness();
  const cleanRes = await clean.request();
  assert.equal(cleanRes.status, 200);
  const cleanBody = await cleanRes.json();

  const hostile = makeHarness({
    resolveScope: () => ({ ok: true, scope: { userKey: OWNER_ID, workspaceId: HOSTILE_WORKSPACE_ID } }),
  });
  const res = await hostile.request();
  assert.equal(res.status, 200);
  expectNoStore(res);
  const body = await res.json();
  const text = JSON.stringify(body);
  assertNoRawSecrets(text, 'hostile workspaceId reply');

  assert.notEqual(body.scope.workspaceId, HOSTILE_WORKSPACE_ID);
  assert.equal(body.scope.workspaceId, scrubWireText(HOSTILE_WORKSPACE_ID));
  assert.match(body.scope.workspaceId, /\[redacted\]/);
  assert.match(body.scope.workspaceId, /\[path redacted\]/);
  assert.deepEqual(Object.keys(body.scope), ['workspaceId']);
  assert.equal(text.includes(OWNER_ID), false, 'owner userKey is never echoed');

  assert.equal(body.ok, true);
  assert.equal(body.schema, PLUGIN_HEALTH_ROUTE_SCHEMA);
  assert.equal(body.version, PLUGIN_HEALTH_ROUTE_VERSION);
  assert.equal(body.readOnly, true);
  assert.equal(body.asOf, NOW_ISO);
  assert.equal(body.report.rows.length, 40);
  assert.equal(body.report.summary.total, 40);
  assert.equal(body.report.summary.implementationCounts['local-adapter'], 7);
  assert.equal(body.report.summary.implementationCounts['oauth-flow'], 8);
  assert.equal(body.report.summary.implementationCounts['credential-gated'], 25);

  // The validated (pre-scrub) workspace id still drives source collection;
  // scrubbing happens at the wire boundary only.
  assert.deepEqual(hostile.collected, [{ userKey: OWNER_ID, workspaceId: HOSTILE_WORKSPACE_ID }]);
  // The poisoned echo does not alter the evaluated report.
  assert.deepEqual(body.report, cleanBody.report);
  assert.deepEqual(body.canonical, cleanBody.canonical);
  assert.deepEqual(body.provenance, cleanBody.provenance);
  assert.equal(hostile.calls.resolve, 1);
  assert.equal(hostile.calls.now, 1);
});

test('SW-464 preserved contract: valid workspace id and ISO instant are untouched; 200 has 40 rows and no-store', async () => {
  const harness = makeHarness();
  const res = await harness.request();
  assert.equal(res.status, 200);
  expectNoStore(res);
  const body = await res.json();

  assert.equal(body.asOf, NOW_ISO);
  assert.equal(body.report.asOf, NOW_ISO);
  assert.equal(body.canonical.asOf, NOW_ISO);
  assert.equal(body.provenance.asOf, NOW_ISO);
  assert.equal(body.scope.workspaceId, OWNER_WORKSPACE_ID);
  assert.deepEqual(body.scope, { workspaceId: OWNER_WORKSPACE_ID });
  assert.equal(body.adapter.schema, 'shall.pluginHealthAdapter.v1');
  assert.equal(body.adapter.version, 1);
  assert.equal(body.report.rows.length, 40);
  assert.equal(body.report.catalogCount, 40);
  assert.equal(body.report.summary.total, 40);
  assert.deepEqual(harness.calls, { owner: 1, resolve: 1, collect: 1, now: 1, build: 0 });
  assert.deepEqual(harness.collected, [{ userKey: OWNER_ID, workspaceId: OWNER_WORKSPACE_ID }]);
});

test('SW-464 F1b fixed: injected-bundle report.asOf is scrubbed at top level and in report; valid ISO stays exact', async () => {
  const realBundle = buildPluginHealthBundle({}, { now: NOW_MS });
  assert.equal(realBundle.report.asOf, NOW_ISO);
  const harness = makeHarness({
    buildBundle: () => ({
      ...realBundle,
      report: { ...realBundle.report, asOf: FORGED_AS_OF },
    }),
  });
  const res = await harness.request();
  assert.equal(res.status, 200);
  expectNoStore(res);
  const body = await res.json();
  const text = JSON.stringify(body);
  assertNoRawSecrets(text, 'hostile asOf reply');
  assert.notEqual(body.asOf, FORGED_AS_OF);
  assert.equal(body.asOf, scrubWireText(FORGED_AS_OF));
  assert.equal(body.report.asOf, body.asOf);
  assert.match(body.asOf, /\[path redacted\]/);
  assert.match(body.asOf, /\[redacted\]/);
  assert.equal(body.report.rows.length, 40);
  assert.equal(harness.calls.now, 1);

  // The default real-adapter path is unaffected: exact ISO from the clock.
  const valid = makeHarness();
  const validRes = await valid.request();
  assert.equal(validRes.status, 200);
  const validBody = await validRes.json();
  assert.equal(validBody.asOf, NOW_ISO);
  assert.equal(validBody.report.asOf, NOW_ISO);
});

test('SW-464 all trusted echoes: buildPluginHealthWireResponse scrubs scope, asOf, adapter schema, limitations, provenance and canonical', () => {
  const base = buildPluginHealthBundle({}, { now: NOW_MS });
  const bundle = structuredClone(base);
  bundle.schema = `shall.pluginHealthAdapter.v1 ${SYNTHETIC_TOKEN} ${SYNTHETIC_PATH}`;
  bundle.report.asOf = FORGED_AS_OF;
  bundle.report.rows[0].remedy = `open ${SYNTHETIC_PATH} with ${SYNTHETIC_TOKEN}`;
  bundle.provenance.notes = [`note ${SYNTHETIC_TOKEN} ${SYNTHETIC_PATH}`];
  bundle.canonical.asOf = `file://${SYNTHETIC_PATH} ${SYNTHETIC_TOKEN}`;
  bundle.limitations = [`limit ${SYNTHETIC_TOKEN} ${SYNTHETIC_PATH}`];

  const body = buildPluginHealthWireResponse(bundle, {
    workspaceId: HOSTILE_WORKSPACE_ID,
    userKey: OWNER_ID,
    token: SYNTHETIC_TOKEN,
  });
  const text = JSON.stringify(body);
  assertNoRawSecrets(text, 'direct wire response');

  assert.equal(body.asOf, scrubWireText(FORGED_AS_OF));
  assert.equal(body.report.asOf, body.asOf);
  assert.equal(body.scope.workspaceId, scrubWireText(HOSTILE_WORKSPACE_ID));
  assert.deepEqual(body.scope, { workspaceId: scrubWireText(HOSTILE_WORKSPACE_ID) });
  assert.equal(body.adapter.schema, scrubWireText(bundle.schema));
  assert.equal(body.limitations[0], scrubWireText(bundle.limitations[0]));
  assert.match(body.report.rows[0].remedy, /\[path redacted\]/);
  assert.match(body.report.rows[0].remedy, /\[redacted\]/);
  assert.match(body.provenance.notes[0], /\[redacted\]/);
  assert.match(body.provenance.notes[0], /\[path redacted\]/);
  assert.match(body.canonical.asOf, /\[path redacted\]/);
  assert.match(body.canonical.asOf, /\[redacted\]/);
  assert.equal(text.includes(OWNER_ID), false, 'scope extras are never copied');
  assert.equal(body.report.rows.length, 40);

  // Valid bundle/scope inputs are unchanged by the added scrub.
  const clean = buildPluginHealthWireResponse(base, { workspaceId: OWNER_WORKSPACE_ID });
  assert.equal(clean.asOf, NOW_ISO);
  assert.equal(clean.report.asOf, NOW_ISO);
  assert.equal(clean.scope.workspaceId, OWNER_WORKSPACE_ID);
  assert.deepEqual(clean.scope, { workspaceId: OWNER_WORKSPACE_ID });
  assert.equal(clean.adapter.schema, base.schema);
  assert.equal(clean.report.rows.length, 40);
});

test('SW-464 preserved contract: auth 401/403 and non-GET 405 Allow GET stay no-store and do no work; GET returns 40 rows', async () => {
  const harness = makeHarness();

  const missing = await harness.request({ auth: null });
  assert.equal(missing.status, 401);
  expectNoStore(missing);
  const missingBody = await missing.json();
  assert.equal(missingBody.ok, false);
  assert.equal(missingBody.schema, PLUGIN_HEALTH_ROUTE_ERROR_SCHEMA);
  assert.equal(missingBody.version, PLUGIN_HEALTH_ROUTE_VERSION);
  assert.equal(missingBody.code, 'auth/not-signed-in');
  assert.deepEqual(harness.calls, { owner: 0, resolve: 0, collect: 0, now: 0, build: 0 });

  const other = await harness.request({ auth: 'other' });
  assert.equal(other.status, 403);
  expectNoStore(other);
  const otherBody = await other.json();
  assert.equal(otherBody.code, 'authz/route-not-wired');
  assert.deepEqual(harness.calls, { owner: 1, resolve: 0, collect: 0, now: 0, build: 0 });

  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD']) {
    const res = await harness.request({ method });
    assert.equal(res.status, 405, `${method} must be 405`);
    expectNoStore(res);
    assert.equal(res.headers.get('allow'), PLUGIN_HEALTH_ROUTE_METHOD);
    if (method !== 'HEAD') {
      const body = await res.json();
      assert.equal(body.code, 'method_not_allowed');
      assert.equal(body.schema, PLUGIN_HEALTH_ROUTE_ERROR_SCHEMA);
    }
    assert.deepEqual(
      harness.calls,
      { owner: 1, resolve: 0, collect: 0, now: 0, build: 0 },
      `${method} must not read auth/scope/source/clock`,
    );
  }

  const ok = await harness.request();
  assert.equal(ok.status, 200);
  expectNoStore(ok);
  const body = await ok.json();
  assert.equal(body.scope.workspaceId, OWNER_WORKSPACE_ID);
  assert.equal(body.asOf, NOW_ISO);
  assert.equal(body.report.rows.length, 40);
  assert.deepEqual(harness.calls, { owner: 2, resolve: 1, collect: 1, now: 1, build: 0 });
});
