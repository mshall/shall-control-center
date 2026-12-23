// V7.1 P1-06 / SW-432 — owner-only GET /api/v1/plugins/health route handler tests.
//
// Synthetic fixtures only: temp SQLite (real node:sqlite, read-only SELECT via
// the adapter), a real plugin-connections.json written by the existing store
// writer, synthetic connection records and synthetic live receipts. Auth is a
// fake auth context/fake owner check (no real IdP, no network, no child
// process, no vendor credential). The real 40-entry catalog, real
// pluginHealthAdapter and real Hono app are used.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';

import { CATALOG_ENTRIES } from '../../../packages/shall-plugins/src/catalog.js';
import { LOCAL_IDS } from '../../../packages/shall-plugins/src/adapters.js';
import { PROVIDER_FLOW_CONFIGS } from '../../../packages/shall-plugins/src/connection-lifecycle.js';
import {
  CONNECTION_STORE_FILENAME,
  CONNECTION_STORE_FORMAT,
  CONNECTION_STORE_VERSION,
  writeConnectionStoreFile,
} from '../../../packages/shall-plugins/src/connection-store.js';
import {
  PLUGIN_HEALTH_ADAPTER_LIMITATIONS,
  PLUGIN_HEALTH_ADAPTER_SCHEMA,
  buildPluginHealthBundle,
  loadPluginHealthSources,
  pluginImplementationRecords,
} from '../src/pluginHealthAdapter.js';
import {
  PLUGIN_HEALTH_ROUTE_ERROR_SCHEMA,
  PLUGIN_HEALTH_ROUTE_LIMITATIONS,
  PLUGIN_HEALTH_ROUTE_METHOD,
  PLUGIN_HEALTH_ROUTE_PATH,
  PLUGIN_HEALTH_ROUTE_SCHEMA,
  PLUGIN_HEALTH_ROUTE_VERSION,
  buildPluginHealthWireResponse,
  createPluginHealthRouteHandler,
  registerPluginHealthRoute,
  scrubWireText,
  stripLocalPaths,
} from '../src/pluginHealthRoute.js';

const NOW_MS = Date.parse('2026-12-23T00:00:00.000Z');
const NOW_ISO = new Date(NOW_MS).toISOString();
const FUTURE = new Date(NOW_MS + 24 * 60 * 60 * 1000).toISOString();
const PAST = new Date(NOW_MS - 60 * 60 * 1000).toISOString();

const OWNER_ID = 'user_w432_owner';
const OWNER_ACCOUNT_ID = 'acct_w432_owner';
const OWNER_WORKSPACE_ID = 'ws_w432_owner';
const OTHER_USER_ID = 'user_w432_other';
const OTHER_ACCOUNT_ID = 'acct_w432_other';
const OTHER_WORKSPACE_ID = 'ws_w432_other';

const OWNER_AUTH = Object.freeze({
  principal: Object.freeze({ userId: OWNER_ID, accountId: OWNER_ACCOUNT_ID }),
  session: Object.freeze({ id: 'sess_w432_owner' }),
});
const OTHER_AUTH = Object.freeze({
  principal: Object.freeze({ userId: OTHER_USER_ID, accountId: OTHER_ACCOUNT_ID }),
  session: Object.freeze({ id: 'sess_w432_other' }),
});

const PROVIDER_IDS = Object.keys(PROVIDER_FLOW_CONFIGS);
const CATALOG_IDS = CATALOG_ENTRIES.map((entry) => entry.id);

// ---------------------------------------------------------------------------
// Synthetic fixtures
// ---------------------------------------------------------------------------

function mkConnection(providerId, overrides = {}) {
  return {
    id: `conn_${providerId}_w432`,
    providerId,
    isDefault: true,
    status: 'Connected',
    credentialState: 'valid',
    credentialPresent: true,
    identityVerified: true,
    identityVerifiedAt: new Date(NOW_MS - 60 * 60 * 1000).toISOString(),
    requestedScopes: ['read'],
    grantedScopes: ['read'],
    missingScopes: [],
    credentialExpiresAt: FUTURE,
    // SW-427 F1: a persisted record is only accepted by the adapter when its
    // record.scope matches the outer store scope entry. Without this the
    // adapter (correctly) drops the record as connection_scope_mismatch and the
    // provider falls back to the configured-but-no-account "available" state.
    scope: { userKey: OWNER_ID, workspaceId: OWNER_WORKSPACE_ID },
    account: {
      displayName: `Synthetic ${providerId} account`,
      username: `synthetic_${providerId}`,
      subject: `synthetic-${providerId}-subject`,
    },
    ...overrides,
  };
}

function makeHealthRecords() {
  const records = {};
  for (const id of LOCAL_IDS) {
    records[id] = {
      enabled: id === 'git',
      installed: id === 'git' || id === 'docker',
      health: { ok: true },
      checkedAt: NOW_ISO,
    };
  }
  return records;
}

function makeProviders(overrides = {}) {
  return PROVIDER_IDS.map((providerId) => ({
    providerId,
    configured: providerId !== 'onedrive',
    ...(overrides[providerId] ?? {}),
  }));
}

function storeDocument(byProvider, { userKey = OWNER_ID, workspaceId = OWNER_WORKSPACE_ID } = {}) {
  return {
    format: CONNECTION_STORE_FORMAT,
    version: CONNECTION_STORE_VERSION,
    updatedAt: NOW_ISO,
    scopes: Object.entries(byProvider).map(([providerId, connections]) => ({
      userKey,
      workspaceId,
      providerId,
      state: { version: 1, connections, defaults: [], audit: [], attempts: [] },
    })),
    attempts: [],
  };
}

function syntheticReceipt(integrationId, overrides = {}) {
  const entry = CATALOG_ENTRIES.find((item) => item.id === integrationId);
  assert.ok(entry, `catalog entry ${integrationId} must exist`);
  const actionId = entry.primaryAction
    ?? (Array.isArray(entry.actions) ? entry.actions[0]?.id : null);
  assert.ok(actionId, `catalog entry ${integrationId} must declare an action`);
  return {
    id: `w432-synthetic-receipt:${integrationId}:${actionId}`,
    integrationId,
    actionId,
    kind: 'live',
    live: true,
    outcome: 'passed',
    verifiedAt: new Date(NOW_MS - 60 * 1000).toISOString(),
    evidence: 'Synthetic test receipt; not a vendor measurement.',
    source: 'w432-test-receipt',
    ...overrides,
  };
}

function tempFixture(t, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w432-plugin-health-route-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.equal(dir.startsWith(tmpdir()), true, 'fixture must live under the OS temp dir');

  const dbPath = join(dir, 'runtime.sqlite');
  const db = new DatabaseSync(dbPath);
  try {
    db.exec('CREATE TABLE plugins (id TEXT PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 0)');
    db.prepare('INSERT INTO plugins (id, enabled) VALUES (?, ?)').run('git', 1);
    db.prepare('INSERT INTO plugins (id, enabled) VALUES (?, ?)').run('docker', 0);
  } finally {
    db.close();
  }

  const storePath = join(dir, CONNECTION_STORE_FILENAME);
  const byProvider = options.byProvider ?? {
    github: [mkConnection('github')],
    'google-drive': [mkConnection('google-drive', { credentialExpiresAt: null })],
    slack: [mkConnection('slack', { revoked: true })],
  };
  writeConnectionStoreFile(storePath, storeDocument(byProvider));

  const state = {
    healthRecords: options.healthRecords ?? makeHealthRecords(),
    providers: options.providers ?? makeProviders(),
    receipts: options.receipts ?? [syntheticReceipt('git')],
  };

  const load = (scope, overrides = {}) => loadPluginHealthSources({
    dbPath,
    dataDir: dir,
    scope,
    health: { records: state.healthRecords },
    providers: state.providers,
    receipts: state.receipts,
    ...overrides,
  });

  return { dir, dbPath, storePath, state, load };
}

// ---------------------------------------------------------------------------
// Fake auth + test app / deps
// ---------------------------------------------------------------------------

function makeGetAuthContext() {
  return (c) => {
    const mode = c.req.header('x-w432-auth') ?? 'owner';
    if (mode === 'owner') return OWNER_AUTH;
    if (mode === 'non-owner') return OTHER_AUTH;
    if (mode === 'malformed') return { principal: { accountId: OWNER_ACCOUNT_ID } };
    if (mode === 'throwing-context') return { principal: { userId: OWNER_ID, accountId: OWNER_ACCOUNT_ID } };
    return null; // signed-out
  };
}

function makeDeps(fixture, overrides = {}) {
  const calls = { owner: 0, resolve: 0, collect: 0, now: 0, build: 0 };
  const scopes = [];
  const clock = { value: NOW_MS };
  const deps = {
    getAuthContext: makeGetAuthContext(),
    isInstanceOwner: (ctx) => {
      calls.owner += 1;
      return ctx?.principal?.accountId === OWNER_ACCOUNT_ID;
    },
    resolveScope: (c, ctx) => {
      calls.resolve += 1;
      const raw = c.req.query('workspaceId');
      if (raw !== undefined && raw !== OWNER_WORKSPACE_ID) {
        return {
          ok: false,
          status: 404,
          code: 'workspace_not_found',
          message: 'workspace not found in the owner tenant',
        };
      }
      return {
        ok: true,
        scope: { userKey: ctx.principal.userId, workspaceId: raw || OWNER_WORKSPACE_ID },
      };
    },
    collectSources: (scope) => {
      calls.collect += 1;
      scopes.push(scope);
      return fixture.load(scope);
    },
    now: () => {
      calls.now += 1;
      return clock.value;
    },
    buildBundle: (sources, options) => {
      calls.build += 1;
      return buildPluginHealthBundle(sources, options);
    },
    ...overrides,
  };
  return { deps, calls, scopes, clock };
}

function makeHealthApp(deps, { paramFirst = false } = {}) {
  const app = new Hono();
  const param = (c) => c.json({ error: 'plugin not found' }, 404);
  if (paramFirst) app.get('/api/v1/plugins/:id', param);
  registerPluginHealthRoute(app, deps);
  if (!paramFirst) app.get('/api/v1/plugins/:id', param);
  return app;
}

function requestHealth(app, { auth = 'owner', query = '', method = 'GET', headers = {} } = {}) {
  const init = {
    method,
    headers: { 'x-w432-auth': auth, ...headers },
  };
  return app.request(`http://localhost${PLUGIN_HEALTH_ROUTE_PATH}${query}`, init);
}

function rowOf(body, id) {
  const row = body.report.rows.find((item) => item.id === id);
  assert.ok(row, `row ${id} must exist`);
  return row;
}

function expectNoStore(res) {
  assert.equal(res.headers.get('cache-control'), 'no-store');
}

function expectWireError(res, status, code) {
  expectNoStore(res);
  assert.equal(res.status, status);
  return res.json().then((body) => {
    assert.equal(body.ok, false);
    assert.equal(body.schema, PLUGIN_HEALTH_ROUTE_ERROR_SCHEMA);
    assert.equal(body.version, PLUGIN_HEALTH_ROUTE_VERSION);
    assert.equal(body.readOnly, true);
    assert.equal(body.code, code);
    assert.equal(typeof body.error, 'string');
    assert.equal('stack' in body, false);
    return body;
  });
}

// ---------------------------------------------------------------------------
// 1. Exports, construction guards and registration seam
// ---------------------------------------------------------------------------

test('SW-432 exports/constants and constructor guards: owner/scope/source/clock injections are required', () => {
  assert.equal(PLUGIN_HEALTH_ROUTE_PATH, '/api/v1/plugins/health');
  assert.equal(PLUGIN_HEALTH_ROUTE_METHOD, 'GET');
  assert.equal(PLUGIN_HEALTH_ROUTE_SCHEMA, 'shall.pluginHealthRoute.v1');
  assert.equal(PLUGIN_HEALTH_ROUTE_VERSION, 1);
  assert.equal(PLUGIN_HEALTH_ROUTE_ERROR_SCHEMA, 'shall.pluginHealthRoute.error.v1');
  assert.equal(Object.isFrozen(PLUGIN_HEALTH_ROUTE_LIMITATIONS), true);
  assert.ok(PLUGIN_HEALTH_ROUTE_LIMITATIONS.length >= 4);
  assert.ok(PLUGIN_HEALTH_ROUTE_LIMITATIONS.some((line) => /userKey/.test(line)));
  assert.ok(PLUGIN_HEALTH_ROUTE_LIMITATIONS.some((line) => /path/i.test(line)));

  const base = {
    isInstanceOwner: () => true,
    resolveScope: () => ({ ok: true, scope: { userKey: OWNER_ID, workspaceId: OWNER_WORKSPACE_ID } }),
    collectSources: () => ({}),
    now: NOW_MS,
  };
  assert.throws(() => createPluginHealthRouteHandler(null), /options object/);
  assert.throws(() => createPluginHealthRouteHandler({ ...base, isInstanceOwner: undefined }), /isInstanceOwner/);
  assert.throws(() => createPluginHealthRouteHandler({ ...base, resolveScope: undefined }), /resolveScope/);
  assert.throws(() => createPluginHealthRouteHandler({ ...base, collectSources: undefined }), /collectSources/);
  assert.throws(() => createPluginHealthRouteHandler({ ...base, now: undefined }), /now/);
  assert.throws(() => createPluginHealthRouteHandler({ ...base, now: null }), /now/);
  assert.throws(() => createPluginHealthRouteHandler({ ...base, buildBundle: 'nope' }), /buildBundle/);
  assert.throws(() => createPluginHealthRouteHandler({ ...base, getAuthContext: null }), /getAuthContext/);

  const handler = createPluginHealthRouteHandler(base);
  assert.equal(typeof handler, 'function');

  const registered = [];
  const fakeApp = {
    get(path, fn) { registered.push(['GET', path, fn]); },
    all(path, fn) { registered.push(['ALL', path, fn]); },
  };
  const returned = registerPluginHealthRoute(fakeApp, base);
  assert.equal(typeof returned, 'function');
  assert.ok(registered.some(([method, path, fn]) => method === 'GET' && path === PLUGIN_HEALTH_ROUTE_PATH && fn === returned));
  assert.ok(registered.some(([method, path, fn]) => method === 'ALL' && path === PLUGIN_HEALTH_ROUTE_PATH && fn === returned));

  // A minimal app with only app.get still works (no hard dependency on app.all).
  const onlyGet = [];
  const minimal = { get(path, fn) { onlyGet.push([path, fn]); } };
  const minimalHandler = registerPluginHealthRoute(minimal, base);
  assert.equal(onlyGet.length, 1);
  assert.equal(onlyGet[0][0], PLUGIN_HEALTH_ROUTE_PATH);
  assert.equal(onlyGet[0][1], minimalHandler);
  assert.throws(() => registerPluginHealthRoute(null, base), /Hono app/);
  assert.throws(() => registerPluginHealthRoute({}, base), /Hono app/);
});

// ---------------------------------------------------------------------------
// 2. Owner GET: real temp SQLite + real store file + synthetic receipts
// ---------------------------------------------------------------------------

test('SW-432 owner GET returns 40 honest rows from real temp SQLite, persisted store and a synthetic receipt', async (t) => {
  const fixture = tempFixture(t);
  const { deps, calls, scopes } = makeDeps(fixture);
  const app = makeHealthApp(deps);

  const res = await requestHealth(app);
  expectNoStore(res);
  assert.equal(res.status, 200);
  const body = await res.json();

  assert.equal(body.ok, true);
  assert.equal(body.schema, PLUGIN_HEALTH_ROUTE_SCHEMA);
  assert.equal(body.version, PLUGIN_HEALTH_ROUTE_VERSION);
  assert.equal(body.readOnly, true);
  assert.equal(body.asOf, NOW_ISO);
  assert.deepEqual(body.scope, { workspaceId: OWNER_WORKSPACE_ID });
  assert.equal('userKey' in body.scope, false, 'the principal userKey is not echoed');
  assert.deepEqual(body.adapter, { schema: PLUGIN_HEALTH_ADAPTER_SCHEMA, version: 1 });

  // 40 rows from the real catalog, in catalog order.
  assert.equal(body.report.rows.length, 40);
  assert.equal(body.report.catalogCount, 40);
  assert.deepEqual(body.report.rows.map((row) => row.id), CATALOG_IDS);
  assert.equal(body.report.schemaVersion, 1);
  assert.equal(body.report.kind, 'shall.plugin-health');
  assert.equal(body.report.asOf, NOW_ISO);

  // Implementation: explicit catalog classification is carried through.
  assert.deepEqual(body.report.summary.implementationCounts, {
    'local-adapter': 7, 'oauth-flow': 8, 'credential-gated': 25,
    declared: 0, 'not-implemented': 0, unknown: 0,
  });
  const kinds = pluginImplementationRecords(CATALOG_ENTRIES);
  for (const row of body.report.rows) {
    assert.equal(row.implementation.kind, kinds[row.id].kind, `implementation kind for ${row.id}`);
  }
  assert.equal(rowOf(body, 'git').implementation.kind, 'local-adapter');
  assert.equal(rowOf(body, 'github').implementation.kind, 'oauth-flow');
  assert.equal(rowOf(body, 'aws').implementation.kind, 'credential-gated');

  // States come from the canonical adapter: Verified needs identity + valid
  // expiry; missing expiry is Unknown; revoked is Expired (credential_revoked).
  assert.equal(rowOf(body, 'github').state, 'verified');
  assert.equal(rowOf(body, 'github').reason, 'identity_verified');
  assert.equal(rowOf(body, 'google-drive').state, 'unknown');
  assert.equal(rowOf(body, 'slack').state, 'expired');
  assert.equal(rowOf(body, 'slack').reason, 'credential_revoked');
  assert.equal(rowOf(body, 'git').state, 'enabled');
  assert.equal(rowOf(body, 'docker').state, 'available');
  assert.equal(rowOf(body, 'docker').stateLabel, 'Available');
  assert.equal(rowOf(body, 'onedrive').state, 'configuration-required');
  assert.equal(rowOf(body, 'aws').state, 'configuration-required');

  const stateTotal = Object.values(body.report.summary.stateCounts).reduce((sum, n) => sum + n, 0);
  assert.equal(stateTotal, 40);
  assert.deepEqual(body.report.summary.stateCounts, {
    available: 10,
    enabled: 1,
    connected: 0,
    verified: 1,
    limited: 0,
    expired: 1,
    'configuration-required': 26,
    unavailable: 0,
    unknown: 1,
  });

  // Live verification receives ONLY the explicit synthetic receipt (git). A
  // connection with verified identity (github) is never a live receipt.
  assert.equal(body.report.summary.liveVerifiedCount, 1);
  assert.equal(body.report.summary.liveVerifiedTotal, 40);
  assert.equal(body.report.summary.liveVerifiedLabel, '1/40 live verified');
  assert.deepEqual(body.report.summary.liveVerifiedIds, ['git']);
  assert.equal(body.report.summary.acceptedLiveReceipts, 1);
  assert.deepEqual(body.report.summary.rejectedLiveReceipts, []);
  assert.equal(rowOf(body, 'git').liveVerification.verified, true);
  assert.equal(rowOf(body, 'git').liveVerification.receiptCount, 1);
  assert.equal(rowOf(body, 'github').liveVerification.verified, false);
  assert.equal(rowOf(body, 'github').liveVerification.status, 'not-verified');
  assert.equal(rowOf(body, 'aws').liveVerification.verified, false);

  // Installed/enabled state is read from the real temp SQLite plugins table.
  assert.deepEqual(rowOf(body, 'git').installed, { installed: true, enabled: true });
  assert.deepEqual(rowOf(body, 'docker').installed, { installed: true, enabled: false });
  assert.deepEqual(rowOf(body, 'blender').installed, { installed: false, enabled: false });

  // Canonical connection state, provenance and both limitation sets are kept
  // as wire-scrubbed copies; source counts prove the real loaders ran.
  assert.equal(body.canonical.schema, 'shall.pluginHealthAdapter.canonical.v1');
  assert.equal(body.canonical.providers.find((item) => item.providerId === 'github').state, 'verified');
  assert.equal(body.canonical.providers.find((item) => item.providerId === 'google-drive').state, 'unknown');
  assert.equal(body.canonical.providers.find((item) => item.providerId === 'google-drive').reason, 'credential_expiry_missing');
  assert.equal(body.canonical.providers.find((item) => item.providerId === 'slack').state, 'revoked');
  assert.equal(body.provenance.readOnly, true);
  assert.equal(body.provenance.asOf, NOW_ISO);
  assert.equal(body.provenance.catalogCount, 40);
  assert.equal(body.provenance.sources.connections.status, 'ok');
  // The scoped records were really selected (not silently dropped as
  // connection_scope_mismatch and re-derived from provider configuration).
  assert.equal(body.provenance.sources.connections.rawRecords, 3);
  assert.equal(body.provenance.sources.connections.connections, 3);
  assert.equal(body.provenance.observed.selectedConnections, 3);
  assert.equal(body.provenance.sources.installed.status, 'ok');
  assert.equal(body.provenance.sources.installed.plugins, 2);
  assert.equal(body.provenance.sources.liveEvidence.receipts, 1);
  assert.equal(body.provenance.sources.operations.status, 'missing');
  assert.equal(Array.isArray(body.limitations), true);
  assert.equal(body.limitations.length, PLUGIN_HEALTH_ADAPTER_LIMITATIONS.length + PLUGIN_HEALTH_ROUTE_LIMITATIONS.length);
  assert.ok(body.limitations.some((line) => /No wall clock/.test(line)));
  assert.ok(body.limitations.some((line) => /does not run local probes/.test(line)));

  // Exactly one clock read, one source collection, one adapter call; only the
  // validated server scope reached the source collector.
  assert.equal(calls.owner, 1);
  assert.equal(calls.resolve, 1);
  assert.equal(calls.collect, 1);
  assert.equal(calls.now, 1);
  assert.equal(calls.build, 1);
  assert.deepEqual(scopes, [{ userKey: OWNER_ID, workspaceId: OWNER_WORKSPACE_ID }]);

  // JSON round-trip: plain JSON only, no undefined/function/Date remnants.
  assert.deepEqual(JSON.parse(JSON.stringify(body)), body);
});

// ---------------------------------------------------------------------------
// 2b. Canonical expiry honesty (SW-412 / SW-427 semantics through the route)
// ---------------------------------------------------------------------------

test('SW-441 expiry honesty: missing, invalid and unanchored expiry stay Unknown on the wire — never Verified', async (t) => {
  const fixture = tempFixture(t, {
    byProvider: {
      // Positive control: explicit identity proof + a future, absolute expiry.
      github: [mkConnection('github')],
      // Active Connected record with identityVerified true but NO expiry field.
      'google-drive': [mkConnection('google-drive', { credentialExpiresAt: undefined })],
      // Active Connected record whose expiry cannot be parsed.
      slack: [mkConnection('slack', { credentialExpiresAt: 'not-a-date' })],
      // expiresIn is a DURATION: without an issue/verified anchor it is
      // unanchored and must not be treated as a permanent credential.
      linear: [mkConnection('linear', {
        credentialExpiresAt: undefined,
        expiresIn: 3600,
        identityVerifiedAt: undefined,
      })],
    },
  });
  const { deps } = makeDeps(fixture);
  const app = makeHealthApp(deps);

  const res = await requestHealth(app);
  expectNoStore(res);
  assert.equal(res.status, 200);
  const body = await res.json();

  assert.equal(body.report.rows.length, 40);
  assert.equal(body.asOf, NOW_ISO);

  // Only the record with an explicit future expiry and identity proof is Verified.
  assert.equal(rowOf(body, 'github').state, 'verified');
  assert.equal(rowOf(body, 'github').reason, 'identity_verified');

  const cases = [
    ['google-drive', 'credential_expiry_missing', 'missing'],
    ['slack', 'credential_expiry_invalid', 'invalid'],
    ['linear', 'credential_expiry_unanchored', 'unanchored'],
  ];
  for (const [providerId, reason, expiryStatus] of cases) {
    const row = rowOf(body, providerId);
    assert.equal(row.state, 'unknown', `${providerId} must not be Verified`);
    assert.equal(row.stateLabel, 'Unknown');
    assert.equal(row.reason, reason);

    // The row is backed by the real selected connection record, and the
    // scrubbed canonical entry carries the same precise Unknown verdict.
    const canonical = body.canonical.providers.find((item) => item.providerId === providerId);
    assert.ok(canonical, `${providerId} canonical entry must exist`);
    assert.equal(canonical.basis, 'connection');
    assert.equal(canonical.connectionId, `conn_${providerId}_w432`);
    assert.equal(canonical.state, 'unknown');
    assert.equal(canonical.reason, reason);
    assert.equal(canonical.expiryStatus, expiryStatus);
    assert.equal(canonical.provisional, true);
    assert.equal(canonical.expiresAt, null);
    assert.equal(canonical.evaluatedAt, NOW_ISO);

    // No independent live-verification claim is invented from identity/expiry.
    assert.equal(row.liveVerification.verified, false);
  }

  // The summary can only count the positive control as Verified.
  assert.equal(body.report.summary.stateCounts.verified, 1);
  assert.equal(body.report.summary.stateCounts.unknown, 3);
  assert.deepEqual(
    body.report.rows.filter((row) => row.state === 'verified').map((row) => row.id),
    ['github'],
  );
  assert.equal(body.provenance.sources.connections.connections, 4);
  assert.equal(body.provenance.observed.selectedConnections, 4);
});

// ---------------------------------------------------------------------------
// 3. Auth: signed-out / missing / malformed / non-owner are rejected first
// ---------------------------------------------------------------------------

test('SW-432 auth gate: signed-out, missing, malformed and non-owner requests fail closed before any source/clock work', async (t) => {
  const fixture = tempFixture(t);

  {
    const { deps, calls } = makeDeps(fixture);
    const app = makeHealthApp(deps);
    for (const auth of ['signed-out', 'missing', 'malformed']) {
      const res = await requestHealth(app, { auth });
      const body = await expectWireError(res, 401, 'auth/not-signed-in');
      assert.match(body.error, /not signed in/);
    }
    assert.equal(calls.owner, 0, 'a missing principal never reaches the owner check');
    assert.equal(calls.resolve, 0);
    assert.equal(calls.collect, 0);
    assert.equal(calls.now, 0);
    assert.equal(calls.build, 0);
  }

  {
    const { deps, calls } = makeDeps(fixture);
    const app = makeHealthApp(deps);
    const res = await requestHealth(app, { auth: 'non-owner' });
    const body = await expectWireError(res, 403, 'authz/route-not-wired');
    assert.match(body.error, /instance owner/);
    assert.equal(calls.owner, 1);
    assert.equal(calls.resolve, 0);
    assert.equal(calls.collect, 0);
    assert.equal(calls.now, 0);
    assert.equal(calls.build, 0);
  }

  {
    // The owner check must return literal true; a throw or a truthy non-boolean
    // is denied, and no source/clock is touched.
    for (const isInstanceOwner of [
      () => { throw new Error('owner check exploded with secret'); },
      () => 'yes',
      () => 1,
      () => false,
    ]) {
      const { deps, calls } = makeDeps(fixture, { isInstanceOwner });
      const app = makeHealthApp(deps);
      const res = await requestHealth(app);
      const body = await expectWireError(res, 403, 'authz/route-not-wired');
      assert.equal(JSON.stringify(body).includes('owner check exploded'), false);
      assert.equal(calls.resolve, 0);
      assert.equal(calls.collect, 0);
      assert.equal(calls.now, 0);
    }
  }

  {
    // Missing auth context with the default c.get('authContext') getter (no
    // middleware set it) is also signed-out.
    const { deps, calls } = makeDeps(fixture, { getAuthContext: undefined });
    const app = makeHealthApp(deps);
    const res = await requestHealth(app, { auth: 'owner' });
    await expectWireError(res, 401, 'auth/not-signed-in');
    assert.equal(calls.collect, 0);
    assert.equal(calls.now, 0);
  }
});

// ---------------------------------------------------------------------------
// 4. Server-derived scope: request userKey/ownerId is never trusted
// ---------------------------------------------------------------------------

test('SW-432 scope: query userKey/ownerId cannot override the authenticated owner scope', async (t) => {
  const fixture = tempFixture(t);
  const { deps, calls, scopes } = makeDeps(fixture);
  const app = makeHealthApp(deps);

  const res = await requestHealth(app, {
    query: `?userKey=${encodeURIComponent(OTHER_USER_ID)}&ownerId=${encodeURIComponent(OTHER_USER_ID)}&accountId=${encodeURIComponent(OTHER_ACCOUNT_ID)}`,
  });
  expectNoStore(res);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.deepEqual(body.scope, { workspaceId: OWNER_WORKSPACE_ID });
  assert.deepEqual(scopes, [{ userKey: OWNER_ID, workspaceId: OWNER_WORKSPACE_ID }]);
  assert.equal(JSON.stringify(body).includes(OTHER_USER_ID), false, 'foreign userKey is not echoed');
  assert.equal(JSON.stringify(body).includes(OTHER_ACCOUNT_ID), false, 'foreign accountId is not echoed');

  // A validated explicit workspaceId (owner's own) is accepted; a foreign one
  // is rejected by the injected resolver before any collection/clock read.
  const ok = await requestHealth(app, { query: `?workspaceId=${OWNER_WORKSPACE_ID}` });
  assert.equal(ok.status, 200);
  assert.deepEqual((await ok.json()).scope, { workspaceId: OWNER_WORKSPACE_ID });
  assert.deepEqual(scopes[1], { userKey: OWNER_ID, workspaceId: OWNER_WORKSPACE_ID });

  const collectBefore = calls.collect;
  const nowBefore = calls.now;
  const foreign = await requestHealth(app, { query: `?workspaceId=${OTHER_WORKSPACE_ID}` });
  const foreignBody = await expectWireError(foreign, 404, 'workspace_not_found');
  assert.equal(foreignBody.error, 'workspace not found in the owner tenant');
  assert.equal(calls.collect, collectBefore);
  assert.equal(calls.now, nowBefore);
});

test('SW-432 scope gate: mismatched/missing resolved scope is 403 and resolver failures are fail-closed', async (t) => {
  const fixture = tempFixture(t);

  for (const badScope of [
    { userKey: OTHER_USER_ID, workspaceId: OWNER_WORKSPACE_ID },
    { userKey: OWNER_ID, workspaceId: '' },
    { userKey: OWNER_ID },
    null,
  ]) {
    const { deps, calls } = makeDeps(fixture, {
      resolveScope: async (c, ctx) => ({ ok: true, scope: badScope }),
    });
    const app = makeHealthApp(deps);
    const res = await requestHealth(app);
    await expectWireError(res, 403, 'authz/forbidden');
    assert.equal(calls.collect, 0);
    assert.equal(calls.now, 0);
    assert.equal(calls.build, 0);
  }

  {
    // A bounded resolver denial (e.g. invalid workspaceId type) is mirrored.
    const { deps, calls } = makeDeps(fixture, {
      resolveScope: () => ({ ok: false, status: 400, code: 'invalid_request', message: 'workspaceId must be a string when provided' }),
    });
    const res = await requestHealth(makeHealthApp(deps));
    const body = await expectWireError(res, 400, 'invalid_request');
    assert.equal(body.error, 'workspaceId must be a string when provided');
    assert.equal(calls.collect, 0);
    assert.equal(calls.now, 0);
  }

  {
    // A resolver throw (with token/path-shaped text) becomes the generic 500.
    const secret = 'Bearer synthetic-route-secret-value';
    const { deps, calls } = makeDeps(fixture, {
      resolveScope: () => { throw new Error(`scope lookup failed at ${fixture.dir}: ${secret}`); },
    });
    const res = await requestHealth(makeHealthApp(deps));
    const body = await expectWireError(res, 500, 'plugin_health_failed');
    const text = JSON.stringify(body);
    assert.equal(text.includes(secret), false);
    assert.equal(text.includes(fixture.dir), false);
    assert.equal(text.includes('scope lookup failed'), false);
    assert.equal(calls.collect, 0);
    assert.equal(calls.now, 0);
  }

  {
    // A resolver denial with an unsafe status/code falls back to a safe bound.
    const { deps } = makeDeps(fixture, {
      resolveScope: () => ({ ok: false, status: 200, code: 'not a code / with spaces', message: '' }),
    });
    const res = await requestHealth(makeHealthApp(deps));
    await expectWireError(res, 403, 'authz/forbidden');
  }
});

// ---------------------------------------------------------------------------
// 5. GET only
// ---------------------------------------------------------------------------

test('SW-432 GET only: non-GET requests get 405 (Allow: GET, no-store) and never touch auth/source/clock', async (t) => {
  const fixture = tempFixture(t);
  const { deps, calls } = makeDeps(fixture);
  const app = makeHealthApp(deps);

  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
    const res = await requestHealth(app, { method, auth: 'owner' });
    expectNoStore(res);
    assert.equal(res.status, 405, `${method} must be rejected`);
    assert.equal(res.headers.get('allow'), 'GET');
    const body = await res.json();
    assert.equal(body.ok, false);
    assert.equal(body.schema, PLUGIN_HEALTH_ROUTE_ERROR_SCHEMA);
    assert.equal(body.code, 'method_not_allowed');
    assert.equal(body.error, 'plugin health supports GET only');
  }
  {
    const head = await requestHealth(app, { method: 'HEAD', auth: 'owner' });
    expectNoStore(head);
    assert.equal(head.status, 405, 'HEAD is not a GET and is rejected');
    assert.equal(head.headers.get('allow'), 'GET');
  }
  assert.equal(calls.owner, 0);
  assert.equal(calls.resolve, 0);
  assert.equal(calls.collect, 0);
  assert.equal(calls.now, 0);
  assert.equal(calls.build, 0);

  // GET is still the only method that evaluates, and it ran exactly one
  // collection/adapter call after the rejected methods.
  const res = await requestHealth(app);
  assert.equal(res.status, 200);
  assert.equal(calls.collect, 1);
  assert.equal(calls.build, 1);
  assert.equal(calls.now, 1);

  // Direct handler invocation without req.method also fails closed as 405.
  const handler = createPluginHealthRouteHandler(deps);
  const direct = {
    req: { method: 'POST', query: () => undefined },
    headers: {},
    header(name, value) { this.headers[name.toLowerCase()] = value; },
    json(body, status = 200) { return { status, body, headers: this.headers }; },
  };
  const raw = await handler(direct);
  assert.equal(raw.status, 405);
  assert.equal(raw.headers['cache-control'], 'no-store');
  assert.equal(raw.headers.allow, 'GET');
  assert.equal(raw.body.code, 'method_not_allowed');
});

// ---------------------------------------------------------------------------
// 6. Injected clock: exactly once per request, boundary honest
// ---------------------------------------------------------------------------

test('SW-432 injected now: one clock read per successful request and expiry boundary uses that instant', async (t) => {
  const fixture = tempFixture(t);
  const { deps, calls, clock } = makeDeps(fixture);
  const app = makeHealthApp(deps);

  clock.value = NOW_MS;
  const first = await requestHealth(app);
  assert.equal(first.status, 200);
  const firstBody = await first.json();
  assert.equal(firstBody.asOf, NOW_ISO);
  assert.equal(rowOf(firstBody, 'github').state, 'verified');
  assert.equal(calls.now, 1);
  assert.equal(calls.collect, 1);

  // Past the credential expiry boundary (+24h) the same record must expire —
  // no ambient time is involved, only the injected clock value.
  clock.value = NOW_MS + 25 * 60 * 60 * 1000;
  const second = await requestHealth(app);
  assert.equal(second.status, 200);
  const secondBody = await second.json();
  assert.equal(secondBody.asOf, new Date(clock.value).toISOString());
  assert.equal(rowOf(secondBody, 'github').state, 'expired');
  assert.equal(rowOf(secondBody, 'github').reason, 'credential_expired');
  assert.equal(calls.now, 2);
  assert.equal(calls.collect, 2);
  assert.equal(firstBody.report.summary.stateCounts.verified, 1);
  assert.equal(secondBody.report.summary.stateCounts.verified, 0);
  assert.equal(secondBody.report.summary.stateCounts.expired, 2);

  // A static now value is accepted too (no function call needed).
  {
    const { deps: staticDeps } = makeDeps(fixture);
    delete staticDeps.now;
    staticDeps.now = NOW_MS;
    const res = await requestHealth(makeHealthApp(staticDeps));
    assert.equal(res.status, 200);
    assert.equal((await res.json()).asOf, NOW_ISO);
  }

  // Invalid/unaligned clock values fail closed through the adapter error.
  for (const badNow of ['not-a-date', null]) {
    const { deps: badDeps, calls: badCalls } = makeDeps(fixture, { now: () => badNow });
    const res = await requestHealth(makeHealthApp(badDeps));
    await expectWireError(res, 500, 'plugin_health_failed');
    assert.equal(badCalls.collect, 1);
    assert.equal(badCalls.build, 1, 'the invalid clock is rejected by the adapter call');
  }
});

// ---------------------------------------------------------------------------
// 7. Adapter / collector / bundle failures fail closed with a generic 500
// ---------------------------------------------------------------------------

test('SW-432 fail closed on adapter errors: generic 500, no-store, no error text/token/path leak', async (t) => {
  const fixture = tempFixture(t);
  const syntheticToken = ['ghp_', 'W432SyntheticErrorSecretToken123456'].join('');
  const boom = `adapter exploded at ${fixture.dbPath} token=${syntheticToken}`;

  {
    const { deps, calls } = makeDeps(fixture, {
      buildBundle: () => { throw new Error(boom); },
    });
    const res = await requestHealth(makeHealthApp(deps));
    const body = await expectWireError(res, 500, 'plugin_health_failed');
    assert.equal(body.error, 'plugin health could not be evaluated');
    const text = JSON.stringify(body);
    assert.equal(text.includes(syntheticToken), false);
    assert.equal(text.includes(fixture.dbPath), false);
    assert.equal(text.includes('adapter exploded'), false);
    assert.equal(calls.now, 1);
  }

  {
    const { deps, calls } = makeDeps(fixture, {
      collectSources: () => { throw new Error(boom); },
    });
    const res = await requestHealth(makeHealthApp(deps));
    const body = await expectWireError(res, 500, 'plugin_health_failed');
    assert.equal(JSON.stringify(body).includes('adapter exploded'), false);
    assert.equal(JSON.stringify(body).includes(syntheticToken), false);
    assert.equal(calls.now, 1);
    assert.equal(calls.build, 0);
  }

  for (const badBundle of [null, {}, { report: { asOf: NOW_ISO } }, { report: { asOf: NOW_ISO, rows: 'not-an-array' } }]) {
    const { deps } = makeDeps(fixture, { buildBundle: () => badBundle });
    const res = await requestHealth(makeHealthApp(deps));
    await expectWireError(res, 500, 'plugin_health_failed');
  }

  for (const badSources of [null, [], 'sources', 42]) {
    const { deps, calls } = makeDeps(fixture, { collectSources: () => badSources });
    const res = await requestHealth(makeHealthApp(deps));
    await expectWireError(res, 500, 'plugin_health_failed');
    assert.equal(calls.build, 0, 'a malformed source payload must not reach the adapter');
  }

  // The wire projection helper itself rejects a report with no rows/asOf.
  assert.throws(() => buildPluginHealthWireResponse({ report: {} }, { workspaceId: OWNER_WORKSPACE_ID }), /report rows/);
  assert.throws(
    () => buildPluginHealthWireResponse({ report: { rows: [] } }, { workspaceId: OWNER_WORKSPACE_ID }),
    /asOf/,
  );
});

// ---------------------------------------------------------------------------
// 8. Path / secret stripping
// ---------------------------------------------------------------------------

test('SW-432 stripLocalPaths/scrubWireText remove filesystem paths and credential-shaped text', () => {
  const token = ['ghp_', 'W432SyntheticTextSecretToken12345'].join('');
  const samples = [
    '/Users/alice/private/runtime.sqlite',
    '/private/var/folders/w4/abc/T/runtime.sqlite',
    '/home/bob/.ssh/id_rsa',
    '~/Documents/secret-notes.txt',
    'C:\\Users\\alice\\AppData\\Local\\secrets.json',
    'file:///tmp/shall-w432/db.sqlite',
    'apps/local-runtime/src/pluginHealthRoute.js',
  ];
  for (const sample of samples) {
    const stripped = stripLocalPaths(`open ${sample} now`);
    assert.equal(stripped.includes(sample), false, `path must be stripped: ${sample}`);
    assert.match(stripped, /\[path redacted\]/, `a fixed marker is used for: ${sample}`);
  }
  const scrubbed = scrubWireText(`Bearer ${token}; store at /Users/alice/private/db.sqlite and token=${token}`);
  assert.equal(scrubbed.includes(token), false);
  assert.equal(scrubbed.includes('/Users/alice'), false);
  assert.match(scrubbed, /\[redacted\]/);
  assert.match(scrubbed, /\[path redacted\]/);

  // Real catalog prose / URLs survive path stripping (only paths are replaced).
  assert.equal(stripLocalPaths('Install Ollama from https://ollama.com/download.'), 'Install Ollama from https://ollama.com/download.');
  assert.equal(stripLocalPaths('Use the upstream URL with no filesystem component.').includes('[path redacted]'), false);
});

test('SW-432 wire response strips paths and secrets from health/receipt/connection error text, keeping 40 rows', async (t) => {
  const fixture = tempFixture(t);
  const syntheticToken = ['ghp_', 'W432SyntheticResponseSecretToken12345'].join('');
  const poisonedHealth = structuredClone(fixture.state.healthRecords);
  poisonedHealth.git.health = {
    ok: false,
    error: {
      code: 'adapter_error',
      message: `cannot read ${fixture.dbPath} with token=${syntheticToken} at file://${fixture.dbPath}`,
      remedy: `Open C:\\Users\\w432\\AppData\\secret.json or ~/private/secret.txt; then retry`,
    },
  };
  const poisonedReceipt = {
    ...syntheticReceipt('git'),
    id: `receipt:${fixture.dbPath}`,
    evidence: `Synthetic run at ${fixture.dbPath} with token=${syntheticToken}`,
  };
  const { deps } = makeDeps(fixture, {
    collectSources: (scope) => {
      const base = fixture.load(scope);
      return {
        ...base,
        health: { records: poisonedHealth },
        connections: { ok: false, error: `connection source failed at ${fixture.dbPath} with Bearer ${syntheticToken}` },
        receipts: [poisonedReceipt],
      };
    },
  });
  const app = makeHealthApp(deps);
  const res = await requestHealth(app);
  expectNoStore(res);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.report.rows.length, 40);

  const text = JSON.stringify(body);
  assert.equal(text.includes(syntheticToken), false, 'token must not appear anywhere in the reply');
  assert.equal(text.includes('ghp_'), false);
  assert.equal(text.includes(fixture.dir), false, 'absolute temp dir must not appear');
  assert.equal(text.includes(fixture.dbPath), false);
  assert.equal(text.includes('file://'), false);
  assert.equal(text.includes('C:\\\\Users'), false, 'Windows path must not appear');
  assert.equal(text.includes('~/private'), false, 'home-relative path must not appear');
  assert.equal(text.includes('"dataDir"'), false);
  assert.equal(text.includes('"dbPath"'), false);
  assert.equal(text.includes('"connectionStorePath"'), false);
  assert.match(text, /\[path redacted\]/);
  assert.match(text, /\[redacted\]/);

  // The health row still reports the failure honestly (not Verified/Available)
  // and the malformed connections source only drives dependent rows Unknown.
  assert.equal(rowOf(body, 'git').health.ok, false);
  assert.notEqual(rowOf(body, 'git').state, 'verified');
  assert.equal(rowOf(body, 'github').state, 'unknown');
  assert.equal(body.report.sources.find((item) => item.source === 'connections').status, 'error');
  assert.equal(body.provenance.sources.connections.status, 'error');
  assert.equal(body.report.rows.filter((row) => row.state === 'unknown').length >= 8, true);
});

// ---------------------------------------------------------------------------
// 9. Live honesty: no receipts -> 0/40 Unknown; fixture/mock receipts never count
// ---------------------------------------------------------------------------

test('SW-432 live verification is honest: missing receipts stay 0/40 Unknown; fixture receipts are rejected', async (t) => {
  const fixture = tempFixture(t, { receipts: [] });
  const { deps } = makeDeps(fixture);
  const app = makeHealthApp(deps);

  // No receipts -> 0/40, every row Unknown live verification.
  let res = await requestHealth(app);
  expectNoStore(res);
  assert.equal(res.status, 200);
  let body = await res.json();
  assert.equal(body.report.rows.length, 40);
  assert.equal(body.report.summary.liveVerifiedCount, 0);
  assert.equal(body.report.summary.liveVerifiedLabel, '0/40 live verified');
  assert.deepEqual(body.report.summary.liveVerifiedIds, []);
  assert.equal(body.report.summary.acceptedLiveReceipts, 0);
  for (const row of body.report.rows) {
    assert.equal(row.liveVerification.verified, false, `no live claim for ${row.id}`);
    assert.equal(row.liveVerification.status, 'not-verified', `not-live status for ${row.id}`);
  }
  // A real Verified OAuth account state is independent from live verification.
  assert.equal(rowOf(body, 'github').state, 'verified');
  assert.equal(rowOf(body, 'github').liveVerification.verified, false);
  assert.equal(body.provenance.sources.liveEvidence.status, 'ok');
  assert.equal(body.provenance.sources.liveEvidence.receipts, 0);

  // With no receipts source at all the evaluator reports live evidence as
  // missing: every row's live status is Unknown and the count is still 0/40.
  {
    const { deps: missingDeps } = makeDeps(fixture, {
      collectSources: (scope) => {
        const sources = fixture.load(scope);
        delete sources.receipts;
        return sources;
      },
    });
    const missingRes = await requestHealth(makeHealthApp(missingDeps));
    expectNoStore(missingRes);
    assert.equal(missingRes.status, 200);
    const missing = await missingRes.json();
    assert.equal(missing.report.rows.length, 40);
    assert.equal(missing.report.summary.liveVerifiedCount, 0);
    assert.equal(missing.report.summary.liveVerifiedLabel, '0/40 live verified');
    assert.equal(missing.provenance.sources.liveEvidence.status, 'missing');
    for (const row of missing.report.rows) {
      assert.equal(row.liveVerification.verified, false);
      assert.equal(row.liveVerification.status, 'unknown', `missing live source is unknown for ${row.id}`);
    }
  }

  // A fixture-marked receipt never counts, and the rejection reason is carried.
  fixture.state.receipts = [
    syntheticReceipt('git', { id: 'w432-fixture-receipt', fixture: true }),
    syntheticReceipt('git', { id: 'w432-simulated-receipt', simulated: true }),
    syntheticReceipt('git', { id: 'w432-mock-receipt', mock: true }),
  ];
  res = await requestHealth(app);
  assert.equal(res.status, 200);
  body = await res.json();
  assert.equal(body.report.summary.liveVerifiedCount, 0);
  assert.equal(body.report.summary.acceptedLiveReceipts, 0);
  assert.equal(body.report.summary.rejectedLiveReceipts.length, 3);
  for (const rejected of body.report.summary.rejectedLiveReceipts) {
    assert.equal(rejected.reason, 'fixture_never_counts');
  }
  for (const row of body.report.rows) assert.equal(row.liveVerification.verified, false);

  // One valid synthetic receipt is accepted for exactly its declared action.
  fixture.state.receipts = [syntheticReceipt('git')];
  res = await requestHealth(app);
  body = await res.json();
  assert.equal(body.report.summary.liveVerifiedCount, 1);
  assert.deepEqual(body.report.summary.liveVerifiedIds, ['git']);
  assert.equal(rowOf(body, 'git').liveVerification.verified, true);
  assert.equal(rowOf(body, 'github').liveVerification.verified, false);
  assert.equal(body.report.summary.liveVerifiedTotal, 40);

  // A receipt for an undeclared action is rejected, not coerced.
  fixture.state.receipts = [syntheticReceipt('git', { actionId: 'not-a-declared-action' })];
  res = await requestHealth(app);
  body = await res.json();
  assert.equal(body.report.summary.liveVerifiedCount, 0);
  assert.equal(body.report.summary.rejectedLiveReceipts[0].reason, 'action_not_declared');
});

// ---------------------------------------------------------------------------
// 10. Read-only proof: temp DB/store bytes and directory are unchanged
// ---------------------------------------------------------------------------

test('SW-432 read-only proof: temp SQLite, connection store bytes and directory listing are unchanged by requests', async (t) => {
  const fixture = tempFixture(t);
  const listing = () => readdirSync(fixture.dir).sort();
  const hashFile = (name) => createHash('sha256').update(readFileSync(join(fixture.dir, name))).digest('hex');
  const snapshot = () => {
    const files = listing();
    return Object.fromEntries(files.map((name) => [name, hashFile(name)]));
  };
  const before = snapshot();
  const { deps, calls } = makeDeps(fixture);
  const app = makeHealthApp(deps);

  for (let i = 0; i < 2; i += 1) {
    const res = await requestHealth(app);
    assert.equal(res.status, 200);
    assert.equal((await res.json()).report.rows.length, 40);
  }
  // Denied/error paths must not write either.
  assert.equal((await requestHealth(app, { auth: 'non-owner' })).status, 403);
  assert.equal((await requestHealth(app, { method: 'POST' })).status, 405);
  const after = snapshot();
  assert.deepEqual(listing(), Object.keys(before).sort());
  assert.deepEqual(after, before, 'no file bytes may change (no WAL/SHM/journal sidecars either)');
  assert.equal(calls.collect, 2);
  assert.equal(calls.build, 2);
});

// ---------------------------------------------------------------------------
// 11. Registration order: before /api/v1/plugins/:id
// ---------------------------------------------------------------------------

test('SW-432 registration order: registered before /plugins/:id it wins; registered after, :id shadows it', async (t) => {
  const fixture = tempFixture(t);

  {
    const { deps } = makeDeps(fixture);
    const app = makeHealthApp(deps);
    const health = await requestHealth(app);
    assert.equal(health.status, 200);
    assert.equal((await health.json()).ok, true);
    const byId = await app.request('http://localhost/api/v1/plugins/git');
    assert.equal(byId.status, 404);
    assert.deepEqual(await byId.json(), { error: 'plugin not found' });
  }

  {
    // Negative control: with the :id catch-all registered first, /health is
    // captured as :id=health — the exact integration pitfall the docs call out.
    const { deps, calls } = makeDeps(fixture);
    const app = makeHealthApp(deps, { paramFirst: true });
    const health = await requestHealth(app);
    assert.equal(health.status, 404);
    assert.deepEqual(await health.json(), { error: 'plugin not found' });
    assert.equal(calls.collect, 0);
    assert.equal(calls.now, 0);
  }
});

// ---------------------------------------------------------------------------
// 12. Wired (SW-521) + no network/spawn + source hygiene
// ---------------------------------------------------------------------------

test('SW-432/SW-521 wired: app.js delegates the owner GET /api/v1/plugins/health to v7PluginHealthWiring before :id; route source has no network, spawn, DB or ambient clock', () => {
  const appPath = fileURLToPath(new URL('../src/app.js', import.meta.url));
  const clientPath = fileURLToPath(new URL('../src/v3-client.js', import.meta.url));
  const routePath = fileURLToPath(new URL('../src/pluginHealthRoute.js', import.meta.url));
  const appSource = readFileSync(appPath, 'utf8');
  const clientSource = readFileSync(clientPath, 'utf8');
  const routeSource = readFileSync(routePath, 'utf8');

  // SW-521 wired the route through the additive v7PluginHealthWiring helper.
  assert.equal(appSource.includes("from './v7PluginHealthWiring.js'"), true, 'app.js imports the wiring helper');
  assert.equal(appSource.includes('registerV7PluginHealthRoute(app, {'), true, 'app.js registers the wired plugin health route');
  assert.ok(appSource.indexOf('registerV7PluginHealthRoute(app, {')
    < appSource.indexOf("app.get('/api/v1/plugins/:id'"), 'the health route registration precedes the :id catch-all');
  assert.equal(appSource.includes("from './pluginHealthRoute.js'"), false, 'app.js wires through the helper, never the route module directly');
  assert.equal(clientSource.includes('/api/v1/plugins/health'), false, 'v3-client does not call the route yet');
  assert.equal(appSource.includes("app.get('/api/v1/plugins/:id'"), true, 'the existing :id route is still present');

  // No network, no child process, no DB/file writes, no ambient clock/randomness
  // in the route helper. Only the read-only adapter and shared redactor are imported.
  assert.equal(/\bchild_process\b|\bspawnSync\b|\bexecFile\b|\bexecSync\b|\bfetch\s*\(|\bnode:https?\b|\bnode:net\b/.test(routeSource), false);
  assert.equal(/\bwriteFile|\bappendFile|\bcreateWriteStream|\bDatabaseSync\b|\b\.prepare\s*\(|\bprocess\.env\b|\bMath\.random\b|\bDate\.now\b|\bsetTimeout\b|\bsetInterval\b/.test(routeSource), false);
  assert.equal(/\bnew\s+Date\s*\(\s*\)/.test(routeSource), false, 'no implicit current-time Date');
  assert.match(routeSource, /from '\.\/pluginHealthAdapter\.js'/);
  assert.match(routeSource, /buildPluginHealthBundle/);
  assert.match(routeSource, /redactSecrets/);
  assert.match(routeSource, /cache-control: no-store/i);
  assert.match(routeSource, /readOnly/);
  assert.match(routeSource, /app\.get\(PLUGIN_HEALTH_ROUTE_PATH, handler\)/);
});
