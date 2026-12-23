// V7.1 P1-06 / SW-453 / R05 — INDEPENDENT validation of the owner-only
// GET /api/v1/plugins/health route handler.
//
// Validation only: NO source file is edited by this slice. This suite proves
// the handler contract through a real Hono app, the REAL default
// buildPluginHealthBundle (buildBundle is NOT injected in the main path) and
// safe, in-memory fake sources only. No temp SQLite/store, no network, no
// spawn, no vendor credential, no real user data.
//
// Auth is a fake header-selected auth context with a fake server-side owner
// check. Scope/resolver/clock/source collection are injected fakes that record
// every call so ordering and counts can be asserted. Connection/canonical
// rules are cross-checked against derivePluginConnectionState, and every 200
// body is compared against a direct buildPluginHealthBundle +
// buildPluginHealthWireResponse call to prove the default adapter ran.
//
// Two validation observations were recorded against base ebee5aab: F1
// (resolver-supplied workspaceId and injected-bundle report.asOf bypassed wire
// scrubbing) and F2 (the route doc reported 14 tests while the route test file
// contains 15). Both are fixed; the F1 probe below now asserts the scrubbed
// behaviour (SW-464).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Hono } from 'hono';

import { CATALOG_ENTRIES } from '../../../packages/shall-plugins/src/catalog.js';
import { LOCAL_IDS } from '../../../packages/shall-plugins/src/adapters.js';
import { PROVIDER_FLOW_CONFIGS } from '../../../packages/shall-plugins/src/connection-lifecycle.js';
import { derivePluginConnectionState } from '../../../packages/shall-product/src/pluginConnectionState.js';
import {
  PLUGIN_HEALTH_ADAPTER_LIMITATIONS,
  PLUGIN_HEALTH_ADAPTER_SCHEMA,
  buildPluginHealthBundle,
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
} from '../src/pluginHealthRoute.js';

// ---------------------------------------------------------------------------
// Constants and synthetic fixtures
// ---------------------------------------------------------------------------

const NOW_MS = Date.parse('2026-12-23T00:00:00.000Z');
const NOW_ISO = new Date(NOW_MS).toISOString();
const EXPIRY_MS = NOW_MS + 24 * 60 * 60 * 1000;
const FUTURE_ISO = new Date(EXPIRY_MS).toISOString();
const PAST_ISO = new Date(NOW_MS - 60 * 60 * 1000).toISOString();

const OWNER_ID = 'user_w453_owner';
const OWNER_ACCOUNT_ID = 'acct_w453_owner';
const OWNER_WORKSPACE_ID = 'ws_w453_owner';
const OTHER_ID = 'user_w453_other';
const OTHER_ACCOUNT_ID = 'acct_w453_other';
const OTHER_WORKSPACE_ID = 'ws_w453_other';

const OWNER_AUTH = Object.freeze({
  principal: Object.freeze({ userId: OWNER_ID, accountId: OWNER_ACCOUNT_ID }),
  session: Object.freeze({ id: 'sess_w453_owner' }),
});
const OTHER_AUTH = Object.freeze({
  principal: Object.freeze({ userId: OTHER_ID, accountId: OTHER_ACCOUNT_ID }),
  session: Object.freeze({ id: 'sess_w453_other' }),
});

// Built at runtime so no credential-shaped literal exists in the source.
const SYNTHETIC_TOKEN = ['ghp_', 'W453RouteValidationSyntheticSecretToken0123456789'].join('');
const SYNTHETIC_PATH = '/Users/w453-synthetic/private/connection-store.json';

const CATALOG_IDS = CATALOG_ENTRIES.map((entry) => entry.id);
const IMPLEMENTATION_KINDS = pluginImplementationRecords(CATALOG_ENTRIES);

const GENERIC_500_BODY = Object.freeze({
  ok: false,
  schema: PLUGIN_HEALTH_ROUTE_ERROR_SCHEMA,
  version: PLUGIN_HEALTH_ROUTE_VERSION,
  readOnly: true,
  code: 'plugin_health_failed',
  error: 'plugin health could not be evaluated',
});

// Provider -> canonical (state, reason) and provider -> row (state, reason).
const CANONICAL_EXPECTED = {
  github: ['verified', 'identity_verified'],
  gitlab: ['expired', 'credential_expired'],
  slack: ['revoked', 'credential_revoked'],
  dropbox: ['reauth_required', 'reconnect_required'],
  linear: ['unknown', 'credential_expiry_missing'],
  gmail: ['unknown', 'credential_expiry_invalid'],
  'google-drive': ['available', 'identity_not_verified'],
  onedrive: ['config_required', 'provider_not_configured'],
};
const ROW_EXPECTED = {
  github: ['verified', 'identity_verified'],
  gitlab: ['expired', 'credential_expired'],
  slack: ['expired', 'credential_revoked'],
  dropbox: ['expired', 'reconnect_required'],
  linear: ['unknown', 'credential_expiry_missing'],
  gmail: ['unknown', 'credential_expiry_invalid'],
  'google-drive': ['connected', 'identity_not_verified'],
  onedrive: ['configuration-required', 'provider_not_configured'],
};

function mkConnection(providerId, overrides = {}) {
  return {
    id: `conn_${providerId}_w453`,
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
    credentialExpiresAt: FUTURE_ISO,
    account: {
      displayName: `Synthetic ${providerId} account`,
      username: `synthetic_${providerId}`,
      subject: `synthetic-${providerId}-subject`,
    },
    ...overrides,
  };
}

/** Seven connection records covering exactly the canonical honesty matrix. */
function baseConnections() {
  return [
    // Positive control: Connected, identity proof AND explicit future expiry.
    mkConnection('github'),
    // TTL expired at the injected now (identity proof present).
    mkConnection('gitlab', { credentialExpiresAt: PAST_ISO }),
    // Revoked marker wins even with identity proof + future expiry.
    mkConnection('slack', { revoked: true }),
    // Explicit reconnect requirement wins over a valid-looking credential.
    mkConnection('dropbox', { needsReconnect: true }),
    // Active, identity-verified, but NO expiry -> Unknown, never Verified.
    mkConnection('linear', { credentialExpiresAt: undefined }),
    // Active with an unparseable expiry -> Unknown, never Verified.
    mkConnection('gmail', { credentialExpiresAt: 'not-a-date' }),
    // Valid future expiry but identity is NOT verified -> Available/Connected.
    mkConnection('google-drive', { identityVerified: false, identityVerifiedAt: undefined }),
  ];
}

/**
 * Safe, in-memory fake sources in the adapter's input shape. `receipts` is
 * omitted unless passed, so the "no receipts source" branch stays reachable.
 */
function baseSources({ receipts } = {}) {
  const sources = {
    connections: {
      connections: baseConnections(),
      // onedrive has no connection: explicit provider configuration false.
      providers: [{ providerId: 'onedrive', configured: false }],
    },
    health: {
      records: {
        git: { installed: true, enabled: true, checkedAt: NOW_ISO, health: { ok: true } },
        docker: { installed: true, enabled: false, checkedAt: NOW_ISO, health: { ok: true } },
      },
    },
    installed: { plugins: [{ id: 'git', enabled: true }, { id: 'docker', enabled: false }] },
  };
  if (receipts !== undefined) sources.receipts = receipts;
  return sources;
}

function makeReceipt(overrides = {}) {
  const integrationId = overrides.integrationId ?? 'git';
  const entry = CATALOG_ENTRIES.find((item) => item.id === integrationId);
  assert.ok(entry, `catalog entry ${integrationId} must exist`);
  const actionId = entry.primaryAction
    ?? (Array.isArray(entry.actions) ? entry.actions[0]?.id : null);
  assert.ok(actionId, `catalog entry ${integrationId} must declare an action`);
  return {
    id: `w453-live-receipt:${integrationId}:${actionId}`,
    integrationId,
    actionId,
    kind: 'live',
    live: true,
    outcome: 'passed',
    verifiedAt: new Date(NOW_MS - 60 * 1000).toISOString(),
    evidence: 'Synthetic validation receipt; not a vendor measurement.',
    source: 'w453-validation-receipt',
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Harness: real Hono app + real registered handler + injected fakes
// ---------------------------------------------------------------------------

function makeHarness(options = {}) {
  const calls = { owner: 0, resolve: 0, collect: 0, now: 0 };
  const collected = [];
  const resolverCalls = [];
  const clock = { value: options.clockMs ?? NOW_MS };
  const state = { sources: options.sources ?? baseSources() };

  const getAuthContext = options.getAuthContext ?? ((c) => {
    const mode = c.req.header('x-w453-auth') ?? 'none';
    if (mode === 'owner') return OWNER_AUTH;
    if (mode === 'non-owner') return OTHER_AUTH;
    if (mode === 'malformed') return { principal: { accountId: OWNER_ACCOUNT_ID } };
    if (mode === 'empty') return { principal: { userId: '   ', accountId: OWNER_ACCOUNT_ID } };
    if (mode === 'non-string') return { principal: { userId: 42, accountId: OWNER_ACCOUNT_ID } };
    if (mode === 'throwing') throw new Error('auth context exploded');
    return null;
  });

  const ownerImpl = options.isInstanceOwner
    ?? ((ctx) => ctx?.principal?.accountId === OWNER_ACCOUNT_ID);
  const isInstanceOwner = (ctx) => {
    calls.owner += 1;
    return ownerImpl(ctx);
  };

  const resolveImpl = options.resolveScope ?? ((c, ctx) => {
    const queryWorkspaceId = c.req.query('workspaceId');
    if (queryWorkspaceId !== undefined && queryWorkspaceId !== OWNER_WORKSPACE_ID) {
      return {
        ok: false,
        status: 404,
        code: 'workspace_not_found',
        message: 'workspace not found in the owner tenant',
      };
    }
    return {
      ok: true,
      scope: { userKey: ctx.principal.userId, workspaceId: queryWorkspaceId || OWNER_WORKSPACE_ID },
    };
  });
  const resolveScope = (c, ctx) => {
    calls.resolve += 1;
    resolverCalls.push({ c, ctx });
    return resolveImpl(c, ctx);
  };

  const collectImpl = options.collectSources ?? ((scope) => state.sources);
  const collectSources = (scope) => {
    calls.collect += 1;
    collected.push(scope);
    return collectImpl(scope);
  };

  const deps = {
    isInstanceOwner,
    resolveScope,
    collectSources,
    now: options.now !== undefined
      ? options.now
      : () => {
        calls.now += 1;
        return clock.value;
      },
  };
  if (options.defaultAuthContext === true) {
    // Deliberately omit getAuthContext so the handler's c.get('authContext') default runs.
  } else {
    deps.getAuthContext = getAuthContext;
  }
  if (options.buildBundle !== undefined) deps.buildBundle = options.buildBundle;

  const paramRoute = (c) => c.json({ error: 'plugin not found' }, 404);
  const app = new Hono();
  if (options.paramFirst === true) app.get('/api/v1/plugins/:id', paramRoute);
  registerPluginHealthRoute(app, deps);
  if (options.paramFirst !== true) app.get('/api/v1/plugins/:id', paramRoute);

  return {
    app,
    deps,
    calls,
    clock,
    state,
    collected,
    resolverCalls,
    request({ method = 'GET', auth = 'owner', query = '', headers = {}, path = PLUGIN_HEALTH_ROUTE_PATH } = {}) {
      const allHeaders = { ...headers };
      if (auth !== null) allHeaders['x-w453-auth'] = auth;
      return app.request(`http://localhost${path}${query}`, { method, headers: allHeaders });
    },
  };
}

function expectNoStore(res) {
  assert.equal(res.headers.get('cache-control'), 'no-store');
}

function expectWireError(res, status, code) {
  assert.equal(res.status, status);
  expectNoStore(res);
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

async function expectGeneric500(res) {
  assert.equal(res.status, 500);
  expectNoStore(res);
  const body = await res.json();
  assert.deepEqual(body, GENERIC_500_BODY);
  return body;
}

function rowOf(body, id) {
  const row = body.report.rows.find((item) => item.id === id);
  assert.ok(row, `row ${id} must exist`);
  return row;
}

function canonicalOf(body, providerId) {
  const entry = body.canonical.providers.find((item) => item.providerId === providerId);
  assert.ok(entry, `canonical ${providerId} must exist`);
  return entry;
}

// ---------------------------------------------------------------------------
// 1. Owner GET through a real Hono app: default real adapter, 40 rows, 7/8/25
// ---------------------------------------------------------------------------

test('owner GET: real default buildPluginHealthBundle, 40 rows, implementation 7/8/25, no-store, one call each', async () => {
  const harness = makeHarness();
  assert.equal('buildBundle' in harness.deps, false, 'main path must use the real default adapter');

  const snapshot = structuredClone(harness.state.sources);
  const res = await harness.request();
  expectNoStore(res);
  assert.equal(res.status, 200);
  const body = await res.json();

  assert.equal(body.ok, true);
  assert.equal(body.schema, PLUGIN_HEALTH_ROUTE_SCHEMA);
  assert.equal(body.version, PLUGIN_HEALTH_ROUTE_VERSION);
  assert.equal(body.readOnly, true);
  assert.equal(body.asOf, NOW_ISO);
  assert.deepEqual(body.scope, { workspaceId: OWNER_WORKSPACE_ID });
  assert.deepEqual(Object.keys(body.scope), ['workspaceId']);
  assert.equal('userKey' in body.scope, false);
  assert.equal(JSON.stringify(body).includes(OWNER_ID), false, 'principal userKey is not echoed');
  assert.deepEqual(body.adapter, { schema: PLUGIN_HEALTH_ADAPTER_SCHEMA, version: 1 });
  assert.equal('input' in body, false, 'raw adapter input/sources are never on the wire');

  // 40 rows in real catalog order, derived from the real 40-entry catalog.
  assert.equal(body.report.rows.length, 40);
  assert.equal(body.report.catalogCount, 40);
  assert.equal(body.report.summary.total, 40);
  assert.equal(body.report.summary.invalidCatalogEntries, 0);
  assert.deepEqual(body.report.rows.map((row) => row.id), CATALOG_IDS);
  assert.equal(body.report.schemaVersion, 1);
  assert.equal(body.report.kind, 'shall.plugin-health');
  assert.equal(body.report.asOf, NOW_ISO);

  // Implementation: 7 local-adapter / 8 oauth-flow / 25 credential-gated.
  assert.deepEqual(body.report.summary.implementationCounts, {
    'local-adapter': 7,
    'oauth-flow': 8,
    'credential-gated': 25,
    declared: 0,
    'not-implemented': 0,
    unknown: 0,
  });
  const kindCounts = {};
  for (const row of body.report.rows) {
    assert.equal(row.implementation.kind, IMPLEMENTATION_KINDS[row.id].kind, `kind for ${row.id}`);
    kindCounts[row.implementation.kind] = (kindCounts[row.implementation.kind] ?? 0) + 1;
  }
  assert.deepEqual(kindCounts, { 'local-adapter': 7, 'oauth-flow': 8, 'credential-gated': 25 });
  assert.deepEqual(
    body.report.rows.filter((row) => row.implementation.kind === 'local-adapter').map((row) => row.id).sort(),
    [...LOCAL_IDS].sort(),
  );
  assert.deepEqual(
    body.report.rows.filter((row) => row.implementation.kind === 'oauth-flow').map((row) => row.id).sort(),
    Object.keys(PROVIDER_FLOW_CONFIGS).sort(),
  );

  // Default path proof: the reply equals a direct real-adapter + wire-projection call.
  const expectedDirect = buildPluginHealthWireResponse(
    buildPluginHealthBundle(baseSources(), { now: NOW_MS }),
    { workspaceId: OWNER_WORKSPACE_ID },
  );
  assert.deepEqual(body, expectedDirect);

  // Both limitation sets are carried; no raw sources/config are.
  assert.equal(
    body.limitations.length,
    PLUGIN_HEALTH_ADAPTER_LIMITATIONS.length + PLUGIN_HEALTH_ROUTE_LIMITATIONS.length,
  );
  for (const line of PLUGIN_HEALTH_ROUTE_LIMITATIONS) assert.ok(body.limitations.includes(line));
  assert.deepEqual(JSON.parse(JSON.stringify(body)), body);

  // Exactly one owner check / resolver / collection / clock read / adapter run.
  assert.deepEqual(harness.calls, { owner: 1, resolve: 1, collect: 1, now: 1 });
  assert.deepEqual(harness.collected, [{ userKey: OWNER_ID, workspaceId: OWNER_WORKSPACE_ID }]);
  assert.deepEqual(Object.keys(harness.collected[0]), ['userKey', 'workspaceId']);
  assert.equal(harness.resolverCalls.length, 1);
  assert.deepEqual(harness.resolverCalls[0].ctx, OWNER_AUTH);

  // Read-only with respect to the injected sources: nothing was mutated.
  assert.deepEqual(harness.state.sources, snapshot);

  // Live verification stays 0/40 without receipts, independent of connection Verified.
  assert.equal(body.report.summary.liveVerifiedCount, 0);
  assert.equal(body.report.summary.liveVerifiedLabel, '0/40 live verified');
  assert.equal(body.report.summary.acceptedLiveReceipts, 0);
  assert.deepEqual(body.report.summary.rejectedLiveReceipts, []);
  for (const row of body.report.rows) {
    assert.equal(row.liveVerification.verified, false, `no live claim for ${row.id}`);
    assert.equal(row.liveVerification.status, 'unknown');
  }
});

// ---------------------------------------------------------------------------
// 2. Canonical honesty: only valid future expiry + identity proof is Verified
// ---------------------------------------------------------------------------

test('canonical honesty: expired/revoked/reauth/missing/invalid never Verified; only future identity proof is', async () => {
  const harness = makeHarness();
  const res = await harness.request();
  expectNoStore(res);
  assert.equal(res.status, 200);
  const body = await res.json();

  const connectionsByProvider = Object.fromEntries(
    baseConnections().map((record) => [record.providerId, record]),
  );

  for (const [providerId, [state, reason]] of Object.entries(CANONICAL_EXPECTED)) {
    const canonical = canonicalOf(body, providerId);
    assert.equal(canonical.state, state, `canonical state for ${providerId}`);
    assert.equal(canonical.reason, reason, `canonical reason for ${providerId}`);
    assert.equal(canonical.evaluatedAt, NOW_ISO);

    // Independent cross-check: the adapter canonical entry equals the canonical
    // derivation on the same record / explicit now (no other clock input).
    const derived = derivePluginConnectionState(
      connectionsByProvider[providerId] ?? null,
      providerId === 'onedrive'
        ? { now: NOW_MS, providerConfigured: false }
        : { now: NOW_MS },
    );
    assert.equal(canonical.state, derived.state);
    assert.equal(canonical.reason, derived.reason);
    assert.equal(canonical.expiryStatus, derived.expiryStatus);
    assert.equal(canonical.expiresAt, derived.expiresAt);

    const row = rowOf(body, providerId);
    const [rowState, rowReason] = ROW_EXPECTED[providerId];
    assert.equal(row.state, rowState, `row state for ${providerId}`);
    assert.equal(row.reason, rowReason, `row reason for ${providerId}`);
    assert.equal(row.liveVerification.verified, false);
    if (providerId !== 'github') {
      assert.notEqual(canonical.state, 'verified', `${providerId} canonical must not be verified`);
      assert.notEqual(row.state, 'verified', `${providerId} row must not be verified`);
    }
  }

  // The positive control: explicit identity proof + explicit future expiry.
  const github = rowOf(body, 'github');
  const githubCanonical = canonicalOf(body, 'github');
  assert.equal(github.state, 'verified');
  assert.equal(github.reason, 'identity_verified');
  assert.equal(githubCanonical.state, 'verified');
  assert.equal(githubCanonical.expiryStatus, 'valid');
  assert.equal(Date.parse(githubCanonical.expiresAt), EXPIRY_MS);
  assert.ok(Date.parse(githubCanonical.expiresAt) > NOW_MS);
  assert.equal(githubCanonical.provisional, false);

  // Only the positive control is Verified anywhere in the 200 body.
  assert.deepEqual(
    body.report.rows.filter((row) => row.state === 'verified').map((row) => row.id),
    ['github'],
  );
  assert.deepEqual(
    body.canonical.providers.filter((entry) => entry.state === 'verified').map((entry) => entry.providerId),
    ['github'],
  );
  assert.equal(body.report.summary.stateCounts.verified, 1);
  const stateTotal = Object.values(body.report.summary.stateCounts).reduce((sum, n) => sum + n, 0);
  assert.equal(stateTotal, 40);
  assert.deepEqual(body.report.summary.stateCounts, {
    available: 1,
    enabled: 1,
    connected: 1,
    verified: 1,
    limited: 0,
    expired: 3,
    'configuration-required': 26,
    unavailable: 0,
    unknown: 7,
  });

  // Negative-identity control has a valid future expiry but is still not Verified.
  const unverifiedIdentity = canonicalOf(body, 'google-drive');
  assert.equal(unverifiedIdentity.state, 'available');
  assert.equal(unverifiedIdentity.expiryStatus, 'valid');
  assert.ok(Date.parse(unverifiedIdentity.expiresAt) > NOW_MS);
  assert.equal(rowOf(body, 'google-drive').state, 'connected');

  // Missing/invalid expiry controls carry provisional Unknown, never Verified.
  for (const providerId of ['linear', 'gmail']) {
    const canonical = canonicalOf(body, providerId);
    assert.equal(canonical.provisional, true);
    assert.equal(canonical.expiresAt, null);
  }

  // Revocation wins over identity + future expiry (slack), and reauth wins too.
  assert.equal(canonicalOf(body, 'slack').expiryStatus, 'valid');
  assert.equal(rowOf(body, 'slack').state, 'expired');
  assert.equal(rowOf(body, 'slack').reason, 'credential_revoked');
  assert.equal(rowOf(body, 'dropbox').state, 'expired');
  assert.equal(rowOf(body, 'dropbox').reason, 'reconnect_required');
  assert.equal(rowOf(body, 'gitlab').state, 'expired');
  assert.equal(rowOf(body, 'gitlab').reason, 'credential_expired');
});

// ---------------------------------------------------------------------------
// 3. Auth gate: owner / non-owner / missing / malformed (401/403, no work)
// ---------------------------------------------------------------------------

test('auth gate: missing/malformed -> 401, non-owner -> 403, only literal owner true passes, no work on denial', async () => {
  // Missing/malformed/empty auth: 401 before the owner check.
  for (const mode of ['missing', 'malformed', 'empty', 'non-string', 'none']) {
    const harness = makeHarness();
    const res = await harness.request({ auth: mode === 'missing' ? null : mode });
    const body = await expectWireError(res, 401, 'auth/not-signed-in');
    assert.match(body.error, /not signed in/);
    assert.deepEqual(harness.calls, { owner: 0, resolve: 0, collect: 0, now: 0 });
  }

  // Signed-in non-owner: 403 after the owner check, before any scope/source/clock work.
  {
    const harness = makeHarness();
    const res = await harness.request({ auth: 'non-owner' });
    const body = await expectWireError(res, 403, 'authz/route-not-wired');
    assert.match(body.error, /instance owner/);
    assert.deepEqual(harness.calls, { owner: 1, resolve: 0, collect: 0, now: 0 });
  }

  // The owner check must return literal true: truthy non-booleans and throws are 403.
  for (const isInstanceOwner of [
    () => 'yes',
    () => 1,
    () => false,
    () => { throw new Error(`owner check exploded at ${SYNTHETIC_PATH} token=${SYNTHETIC_TOKEN}`); },
  ]) {
    const harness = makeHarness({ isInstanceOwner });
    const res = await harness.request();
    const body = await expectWireError(res, 403, 'authz/route-not-wired');
    const text = JSON.stringify(body);
    assert.equal(text.includes(SYNTHETIC_TOKEN), false);
    assert.equal(text.includes(SYNTHETIC_PATH), false);
    assert.equal(text.includes('owner check exploded'), false);
    assert.deepEqual(harness.calls, { owner: 1, resolve: 0, collect: 0, now: 0 });
  }

  // A throwing auth-context getter is treated as signed-out (401) and leaks nothing.
  {
    const harness = makeHarness({
      getAuthContext: () => { throw new Error(`auth context exploded at ${SYNTHETIC_PATH} token=${SYNTHETIC_TOKEN}`); },
    });
    const res = await harness.request();
    const body = await expectWireError(res, 401, 'auth/not-signed-in');
    const text = JSON.stringify(body);
    assert.equal(text.includes(SYNTHETIC_TOKEN), false);
    assert.equal(text.includes(SYNTHETIC_PATH), false);
    assert.equal(text.includes('auth context exploded'), false);
    assert.deepEqual(harness.calls, { owner: 0, resolve: 0, collect: 0, now: 0 });
  }

  // Default getter c.get('authContext'): no middleware context -> 401, never owner.
  {
    const harness = makeHarness({ defaultAuthContext: true });
    const res = await harness.request();
    await expectWireError(res, 401, 'auth/not-signed-in');
    assert.deepEqual(harness.calls, { owner: 0, resolve: 0, collect: 0, now: 0 });
  }

  // Negative control: the owner check sees the server-resolved auth context object.
  {
    let seen = null;
    const harness = makeHarness({
      isInstanceOwner: (ctx) => { seen = ctx; return ctx?.principal?.accountId === OWNER_ACCOUNT_ID; },
    });
    const res = await harness.request();
    assert.equal(res.status, 200);
    assert.deepEqual(seen, OWNER_AUTH);
  }
});

// ---------------------------------------------------------------------------
// 4. Injected scope/resolver: request spoof ignored, mismatch 403
// ---------------------------------------------------------------------------

test('scope: spoofed userKey/ownerId/accountId are ignored; only principal-derived scope is used; mismatch 403', async () => {
  // Spoof attempts in the request cannot change the collected scope or reply.
  {
    const harness = makeHarness();
    const res = await harness.request({
      query: `?userKey=${OTHER_ID}&ownerId=${OTHER_ID}&accountId=${OTHER_ACCOUNT_ID}`
        + `&workspaceId=${OWNER_WORKSPACE_ID}`,
    });
    expectNoStore(res);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.deepEqual(body.scope, { workspaceId: OWNER_WORKSPACE_ID });
    assert.deepEqual(harness.collected, [{ userKey: OWNER_ID, workspaceId: OWNER_WORKSPACE_ID }]);
    const text = JSON.stringify(body);
    assert.equal(text.includes(OTHER_ID), false, 'foreign userKey must not be echoed');
    assert.equal(text.includes(OTHER_ACCOUNT_ID), false, 'foreign accountId must not be echoed');
    assert.equal(text.includes(OTHER_WORKSPACE_ID), false, 'foreign workspaceId must not be echoed');
    assert.equal('userKey' in body.scope, false);
    // The resolver received the authenticated owner auth context.
    assert.deepEqual(harness.resolverCalls[0].ctx, OWNER_AUTH);
    assert.deepEqual(harness.calls, { owner: 1, resolve: 1, collect: 1, now: 1 });
  }

  // A resolver returning extra untrusted scope fields: only userKey/workspaceId are forwarded.
  {
    const harness = makeHarness({
      resolveScope: () => ({
        ok: true,
        scope: {
          userKey: OWNER_ID,
          workspaceId: OWNER_WORKSPACE_ID,
          token: 'should-not-be-forwarded',
          ownerId: OTHER_ID,
          accountId: OTHER_ACCOUNT_ID,
        },
      }),
    });
    const res = await harness.request();
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.deepEqual(harness.collected, [{ userKey: OWNER_ID, workspaceId: OWNER_WORKSPACE_ID }]);
    assert.deepEqual(Object.keys(harness.collected[0]), ['userKey', 'workspaceId']);
    const text = JSON.stringify(body);
    assert.equal(text.includes('should-not-be-forwarded'), false);
    assert.equal(text.includes(OTHER_ID), false);
    assert.equal(text.includes(OTHER_ACCOUNT_ID), false);
  }

  // A foreign workspaceId is denied by the server resolver (404, no-store) before any work.
  {
    const harness = makeHarness();
    const res = await harness.request({ query: `?workspaceId=${OTHER_WORKSPACE_ID}` });
    const body = await expectWireError(res, 404, 'workspace_not_found');
    assert.equal(body.error, 'workspace not found in the owner tenant');
    assert.equal(harness.calls.resolve, 1);
    assert.deepEqual({ collect: harness.calls.collect, now: harness.calls.now }, { collect: 0, now: 0 });
  }

  // Scope mismatch / malformed scope -> 403 authz/forbidden, no collect/clock.
  const mismatchScopes = [
    { userKey: OTHER_ID, workspaceId: OWNER_WORKSPACE_ID },
    { userKey: OWNER_ID, workspaceId: '' },
    { userKey: OWNER_ID },
    null,
    undefined,
    'owner',
  ];
  for (const scope of mismatchScopes) {
    const harness = makeHarness({ resolveScope: () => ({ ok: true, scope }) });
    const res = await harness.request();
    await expectWireError(res, 403, 'authz/forbidden');
    assert.equal(harness.calls.resolve, 1);
    assert.deepEqual({ collect: harness.calls.collect, now: harness.calls.now }, { collect: 0, now: 0 });
  }
  for (const resolved of [null, undefined, {}, { ok: true }, { ok: 'true', scope: {} }]) {
    const harness = makeHarness({ resolveScope: () => resolved });
    const res = await harness.request();
    await expectWireError(res, 403, 'authz/forbidden');
    assert.deepEqual({ collect: harness.calls.collect, now: harness.calls.now }, { collect: 0, now: 0 });
  }

  // Resolver denials mirror a bounded 4xx status/code; unsafe values fall back to 403.
  {
    const harness = makeHarness({
      resolveScope: () => ({ ok: false, status: 400, code: 'invalid_request', message: 'workspaceId must be a string when provided' }),
    });
    const res = await harness.request();
    const body = await expectWireError(res, 400, 'invalid_request');
    assert.equal(body.error, 'workspaceId must be a string when provided');
    assert.deepEqual({ collect: harness.calls.collect, now: harness.calls.now }, { collect: 0, now: 0 });
  }
  {
    const harness = makeHarness({
      resolveScope: () => ({ ok: false, status: 200, code: 'not a code / with spaces', message: '' }),
    });
    const res = await harness.request();
    await expectWireError(res, 403, 'authz/forbidden');
  }

  // Resolver denial code/message are scrubbed: token/path never reach the reply.
  {
    const harness = makeHarness({
      resolveScope: () => ({
        ok: false,
        status: 403,
        code: `denied_${SYNTHETIC_TOKEN}`,
        message: `scope lookup failed at ${SYNTHETIC_PATH} token=${SYNTHETIC_TOKEN}`,
      }),
    });
    const res = await harness.request();
    assert.equal(res.status, 403);
    expectNoStore(res);
    const body = await res.json();
    assert.equal(body.ok, false);
    assert.equal(body.schema, PLUGIN_HEALTH_ROUTE_ERROR_SCHEMA);
    assert.equal(body.version, PLUGIN_HEALTH_ROUTE_VERSION);
    assert.equal(body.readOnly, true);
    assert.equal(typeof body.code, 'string');
    assert.equal(typeof body.error, 'string');
    const text = JSON.stringify(body);
    assert.equal(text.includes(SYNTHETIC_TOKEN), false);
    assert.equal(text.includes(SYNTHETIC_PATH), false);
    assert.match(text, /\[redacted\]/);
    assert.match(text, /\[path redacted\]/);
  }

  // Async resolver + async collector are awaited; trimmed validated scope is forwarded.
  {
    const harness = makeHarness({
      resolveScope: async () => ({
        ok: true,
        scope: { userKey: ` ${OWNER_ID} `, workspaceId: ` ${OWNER_WORKSPACE_ID} ` },
      }),
      collectSources: async () => baseSources(),
    });
    const res = await harness.request();
    assert.equal(res.status, 200);
    expectNoStore(res);
    const body = await res.json();
    assert.equal(body.report.rows.length, 40);
    assert.deepEqual(body.scope, { workspaceId: OWNER_WORKSPACE_ID });
    assert.deepEqual(harness.collected, [{ userKey: OWNER_ID, workspaceId: OWNER_WORKSPACE_ID }]);
    assert.equal(harness.calls.now, 1);
  }
});

// ---------------------------------------------------------------------------
// 5. GET only: 405 + Allow: GET + no-store, no auth/source/clock work
// ---------------------------------------------------------------------------

test('405 Allow GET: every non-GET method is rejected with no-store and zero auth/scope/source/clock work', async () => {
  const harness = makeHarness();
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD']) {
    const res = await harness.request({ method });
    expectNoStore(res);
    assert.equal(res.status, 405, `${method} must be rejected`);
    assert.equal(res.headers.get('allow'), 'GET', `${method} must advertise Allow: GET`);
    if (method !== 'HEAD') {
      const body = await res.json();
      assert.equal(body.ok, false);
      assert.equal(body.schema, PLUGIN_HEALTH_ROUTE_ERROR_SCHEMA);
      assert.equal(body.version, 1);
      assert.equal(body.readOnly, true);
      assert.equal(body.code, 'method_not_allowed');
      assert.equal(body.error, 'plugin health supports GET only');
    }
  }
  assert.deepEqual(harness.calls, { owner: 0, resolve: 0, collect: 0, now: 0 });

  // GET remains the only method that evaluates.
  const ok = await harness.request();
  expectNoStore(ok);
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).report.rows.length, 40);
  assert.deepEqual(harness.calls, { owner: 1, resolve: 1, collect: 1, now: 1 });

  // Direct handler invocation without c.req.method also fails closed as 405.
  const handler = createPluginHealthRouteHandler(harness.deps);
  const directHeaders = {};
  const direct = {
    req: { method: 'POST', query: () => undefined },
    header(name, value) { directHeaders[name.toLowerCase()] = value; },
    json(body, status = 200) { return { status, body, headers: directHeaders }; },
  };
  const raw = await handler(direct);
  assert.equal(raw.status, 405);
  assert.equal(raw.headers['cache-control'], 'no-store');
  assert.equal(raw.headers.allow, 'GET');
  assert.equal(raw.body.code, 'method_not_allowed');
  assert.equal(raw.body.ok, false);
  assert.equal(raw.body.readOnly, true);
  assert.equal(PLUGIN_HEALTH_ROUTE_METHOD, 'GET');
});

// ---------------------------------------------------------------------------
// 6. Injected clock: exactly one read per evaluated request; boundary honesty
// ---------------------------------------------------------------------------

test('now once: one clock read per evaluated request, asOf from that instant, inclusive future boundary, denials read none', async () => {
  const harness = makeHarness();
  const first = await harness.request();
  expectNoStore(first);
  assert.equal(first.status, 200);
  const firstBody = await first.json();
  assert.equal(firstBody.asOf, NOW_ISO);
  assert.equal(firstBody.report.asOf, NOW_ISO);
  assert.equal(firstBody.canonical.asOf, NOW_ISO);
  assert.equal(firstBody.provenance.asOf, NOW_ISO);
  assert.equal(rowOf(firstBody, 'github').state, 'verified');
  assert.deepEqual(harness.calls, { owner: 1, resolve: 1, collect: 1, now: 1 });

  // Same instant, same output; the clock is read once more for the second request.
  const second = await harness.request();
  assert.equal(second.status, 200);
  assert.deepEqual(await second.json(), firstBody);
  assert.equal(harness.calls.now, 2);

  // Inclusive expiry boundary: at exactly the expiry instant the credential is expired.
  harness.clock.value = EXPIRY_MS;
  const atBoundary = await harness.request();
  assert.equal(atBoundary.status, 200);
  const atBoundaryBody = await atBoundary.json();
  assert.equal(atBoundaryBody.asOf, new Date(EXPIRY_MS).toISOString());
  assert.equal(rowOf(atBoundaryBody, 'github').state, 'expired');
  assert.equal(rowOf(atBoundaryBody, 'github').reason, 'credential_expired');
  assert.deepEqual(atBoundaryBody.report.rows.filter((row) => row.state === 'verified').map((row) => row.id), []);
  assert.equal(atBoundaryBody.report.summary.stateCounts.verified, 0);
  assert.equal(harness.calls.now, 3);

  // One millisecond before expiry it is still Verified (future + identity).
  harness.clock.value = EXPIRY_MS - 1;
  const beforeBoundary = await harness.request();
  const beforeBoundaryBody = await beforeBoundary.json();
  assert.equal(beforeBoundaryBody.asOf, new Date(EXPIRY_MS - 1).toISOString());
  assert.equal(rowOf(beforeBoundaryBody, 'github').state, 'verified');
  assert.equal(harness.calls.now, 4);

  // Denied/error paths never read the clock.
  assert.equal((await harness.request({ auth: 'non-owner' })).status, 403);
  assert.equal((await harness.request({ method: 'POST' })).status, 405);
  assert.equal((await harness.request({ auth: 'missing' })).status, 401);
  assert.equal((await harness.request({ query: `?workspaceId=${OTHER_WORKSPACE_ID}` })).status, 404);
  assert.equal(harness.calls.now, 4, 'no denied request may read the clock');

  // Static now values are accepted (ISO string and Date) without a clock function call.
  for (const staticNow of [NOW_ISO, new Date(NOW_MS), NOW_MS]) {
    const h = makeHarness({ now: staticNow });
    const res = await h.request();
    assert.equal(res.status, 200);
    assert.equal((await res.json()).asOf, NOW_ISO);
    assert.equal(h.calls.now, 0);
  }

  // An async clock function is awaited and called exactly once.
  {
    let asyncCalls = 0;
    const h = makeHarness({
      now: async () => {
        asyncCalls += 1;
        return NOW_MS;
      },
    });
    const res = await h.request();
    assert.equal(res.status, 200);
    assert.equal((await res.json()).asOf, NOW_ISO);
    assert.equal(asyncCalls, 1);
  }

  // An invalid clock value is rejected by the real adapter with the generic 500
  // (never raw adapter text) and is still read only once.
  {
    let badCalls = 0;
    const h = makeHarness({
      now: () => {
        badCalls += 1;
        return 'not-a-date';
      },
    });
    assert.equal(badCalls, 0, 'the clock is not called at construction time');
    const res = await h.request();
    const body = await expectGeneric500(res);
    assert.equal(badCalls, 1);
    const text = JSON.stringify(body);
    assert.equal(text.includes('invalid_now'), false);
    assert.equal(text.includes('valid date/time'), false);
    assert.equal(h.calls.collect, 1);
  }
});

// ---------------------------------------------------------------------------
// 7. Live verification: explicit receipts only, 0 -> 1 separate from Verified
// ---------------------------------------------------------------------------

test('live verification: explicit receipt only moves 0 -> 1; fixture receipts rejected; Verified connection is not live', async () => {
  const harness = makeHarness();
  assert.equal('receipts' in harness.state.sources, false);

  // No receipts source: honest Unknown 0/40.
  let res = await harness.request();
  expectNoStore(res);
  assert.equal(res.status, 200);
  let body = await res.json();
  assert.equal(body.report.rows.length, 40);
  assert.equal(body.report.summary.liveVerifiedCount, 0);
  assert.equal(body.report.summary.liveVerifiedLabel, '0/40 live verified');
  assert.deepEqual(body.report.summary.liveVerifiedIds, []);
  assert.equal(body.report.summary.acceptedLiveReceipts, 0);
  assert.equal(body.provenance.sources.liveEvidence.status, 'missing');
  for (const row of body.report.rows) {
    assert.equal(row.liveVerification.verified, false);
    assert.equal(row.liveVerification.status, 'unknown');
  }
  const stateCountsBefore = structuredClone(body.report.summary.stateCounts);

  // Explicit empty list: 0/40, source present, every row not-verified.
  harness.state.sources = baseSources({ receipts: [] });
  res = await harness.request();
  body = await res.json();
  assert.equal(body.report.summary.liveVerifiedCount, 0);
  assert.equal(body.provenance.sources.liveEvidence.status, 'ok');
  for (const row of body.report.rows) {
    assert.equal(row.liveVerification.verified, false);
    assert.equal(row.liveVerification.status, 'not-verified');
  }

  // Fixture/simulated/mock receipts never count; each rejection reason is reported.
  harness.state.sources = baseSources({
    receipts: [
      makeReceipt({ id: 'w453-fixture-receipt', fixture: true }),
      makeReceipt({ id: 'w453-simulated-receipt', simulated: true }),
      makeReceipt({ id: 'w453-mock-receipt', mock: true }),
    ],
  });
  res = await harness.request();
  body = await res.json();
  assert.equal(body.report.summary.liveVerifiedCount, 0);
  assert.equal(body.report.summary.acceptedLiveReceipts, 0);
  assert.equal(body.report.summary.rejectedLiveReceipts.length, 3);
  for (const rejected of body.report.summary.rejectedLiveReceipts) {
    assert.equal(rejected.reason, 'fixture_never_counts');
  }
  for (const row of body.report.rows) assert.equal(row.liveVerification.verified, false);

  // One explicit valid receipt: exactly 0 -> 1, only its declared integration.
  const validReceipt = makeReceipt();
  harness.state.sources = baseSources({ receipts: [validReceipt] });
  res = await harness.request();
  body = await res.json();
  assert.equal(body.report.rows.length, 40);
  assert.equal(body.report.summary.liveVerifiedCount, 1);
  assert.equal(body.report.summary.liveVerifiedTotal, 40);
  assert.equal(body.report.summary.liveVerifiedLabel, '1/40 live verified');
  assert.deepEqual(body.report.summary.liveVerifiedIds, ['git']);
  assert.equal(body.report.summary.acceptedLiveReceipts, 1);
  assert.deepEqual(body.report.summary.rejectedLiveReceipts, []);
  assert.equal(rowOf(body, 'git').liveVerification.verified, true);
  assert.equal(rowOf(body, 'git').liveVerification.receiptId, validReceipt.id);
  assert.equal(rowOf(body, 'git').liveVerification.actionId, validReceipt.actionId);
  assert.equal(rowOf(body, 'git').liveVerification.receiptCount, 1);
  // The connection-Verified github row is not live-verified by that receipt.
  assert.equal(rowOf(body, 'github').state, 'verified');
  assert.equal(rowOf(body, 'github').liveVerification.verified, false);
  // Live verification is separate from row state counts: they are unchanged.
  assert.deepEqual(body.report.summary.stateCounts, stateCountsBefore);
  assert.equal(body.report.summary.stateCounts.verified, 1);

  // Removing the receipt returns to 0/40 (the receipt was the only cause).
  harness.state.sources = baseSources({ receipts: [] });
  res = await harness.request();
  body = await res.json();
  assert.equal(body.report.summary.liveVerifiedCount, 0);

  // A receipt for an undeclared action is rejected, not coerced to accepted.
  harness.state.sources = baseSources({
    receipts: [makeReceipt({ actionId: 'not-a-declared-action' })],
  });
  res = await harness.request();
  body = await res.json();
  assert.equal(body.report.summary.liveVerifiedCount, 0);
  assert.equal(body.report.summary.acceptedLiveReceipts, 0);
  assert.equal(body.report.summary.rejectedLiveReceipts[0].reason, 'action_not_declared');
});

// ---------------------------------------------------------------------------
// 8. Raw token/path are absent from the response (poisoned allowed fields)
// ---------------------------------------------------------------------------

function poisonedSources() {
  const sources = baseSources();
  const github = sources.connections.connections.find((record) => record.providerId === 'github');
  github.id = `conn_github_${SYNTHETIC_TOKEN}`;
  github.account = {
    displayName: `Synthetic ${SYNTHETIC_TOKEN} at ${SYNTHETIC_PATH}`,
    username: `user_${SYNTHETIC_TOKEN}`,
    subject: `sub_${SYNTHETIC_TOKEN}`,
  };
  github.requestedScopes = ['read', `scope:${SYNTHETIC_TOKEN}`];
  github.grantedScopes = ['read', `scope:${SYNTHETIC_TOKEN}`];
  github.missingScopes = [];
  // Raw credential-shaped fields the adapter must never copy to the wire.
  github.accessToken = SYNTHETIC_TOKEN;
  github.refreshToken = SYNTHETIC_TOKEN;
  github.clientSecret = SYNTHETIC_TOKEN;
  github.config = { token: SYNTHETIC_TOKEN };
  sources.health.records.git.health = {
    ok: false,
    error: {
      code: 'adapter_error',
      message: `cannot read ${SYNTHETIC_PATH} with token=${SYNTHETIC_TOKEN}`,
      remedy: `open ${SYNTHETIC_PATH} and retry with token=${SYNTHETIC_TOKEN}`,
    },
  };
  sources.receipts = [
    makeReceipt({
      id: `receipt-${SYNTHETIC_TOKEN}`,
      evidence: `Synthetic run at ${SYNTHETIC_PATH} with token=${SYNTHETIC_TOKEN}`,
      source: `source ${SYNTHETIC_TOKEN}`,
    }),
  ];
  return sources;
}

test('wire hygiene: raw token/path in allowed adapter fields never appear in the reply; 40 rows kept; markers present', async () => {
  const harness = makeHarness({ sources: poisonedSources() });
  const res = await harness.request();
  expectNoStore(res);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.report.rows.length, 40);

  const text = JSON.stringify(body);
  assert.equal(text.includes(SYNTHETIC_TOKEN), false, 'raw token must not appear anywhere in the reply');
  assert.equal(text.includes('ghp_'), false, 'no token prefix in the reply');
  assert.equal(text.includes(SYNTHETIC_PATH), false, 'absolute synthetic path must not appear');
  assert.equal(text.includes('/Users/w453-synthetic'), false);
  assert.equal(text.includes('file://'), false);
  assert.equal(text.includes('"accessToken"'), false, 'raw credential fields are not copied');
  assert.equal(text.includes('"refreshToken"'), false);
  assert.equal(text.includes('"clientSecret"'), false);
  assert.match(text, /\[redacted\]/, 'shared redactor marker is present');
  assert.match(text, /\[path redacted\]/, 'path marker is present');

  // The poisoned row still reports its health failure honestly and is not Verified.
  const gitRow = rowOf(body, 'git');
  assert.equal(gitRow.health.ok, false);
  assert.notEqual(gitRow.state, 'verified');

  // The valid-but-poisoned receipt is still accepted; its id/evidence are scrubbed.
  assert.equal(body.report.summary.liveVerifiedCount, 1);
  assert.deepEqual(body.report.summary.liveVerifiedIds, ['git']);
  assert.equal(rowOf(body, 'git').liveVerification.verified, true);

  // The github row stays Verified (identity+future expiry) but its account label
  // and connection id are sanitized copies, never raw token/path text.
  const githubRow = rowOf(body, 'github');
  assert.equal(githubRow.state, 'verified');
  assert.equal(githubRow.liveVerification.verified, false);
  assert.ok(githubRow.account.label.includes('[redacted]'));

  // Negative control: a connections source error carrying token/path is scrubbed
  // and leaves all 8 OAuth-flow rows Unknown, never Verified.
  {
    const errored = baseSources();
    errored.connections = {
      ok: false,
      error: `connections failed at ${SYNTHETIC_PATH} with Bearer ${SYNTHETIC_TOKEN}`,
    };
    const errorHarness = makeHarness({ sources: errored });
    const errorRes = await errorHarness.request();
    expectNoStore(errorRes);
    assert.equal(errorRes.status, 200);
    const errorBody = await errorRes.json();
    assert.equal(errorBody.report.rows.length, 40);
    const errorText = JSON.stringify(errorBody);
    assert.equal(errorText.includes(SYNTHETIC_TOKEN), false);
    assert.equal(errorText.includes(SYNTHETIC_PATH), false);
    assert.equal(errorBody.provenance.sources.connections.status, 'error');
    for (const id of Object.keys(PROVIDER_FLOW_CONFIGS)) {
      assert.equal(rowOf(errorBody, id).state, 'unknown', `${id} must be Unknown on connections error`);
    }
    assert.equal(
      errorBody.report.rows.filter((row) => row.state === 'verified').length,
      0,
      'no row may be Verified when the connections source errored',
    );
  }
});

// ---------------------------------------------------------------------------
// 9. Fail closed: any unexpected failure becomes one generic 500
// ---------------------------------------------------------------------------

test('500 fail-closed: resolver/collector/adapter/bundle failures return one generic body, no raw error/token/path', async () => {
  const boom = `exploded at ${SYNTHETIC_PATH} with token=${SYNTHETIC_TOKEN}`;

  // Resolver throws: generic 500, no collect/clock.
  {
    const harness = makeHarness({ resolveScope: () => { throw new Error(`resolver ${boom}`); } });
    const body = await expectGeneric500(await harness.request());
    const text = JSON.stringify(body);
    assert.equal(text.includes(SYNTHETIC_TOKEN), false);
    assert.equal(text.includes(SYNTHETIC_PATH), false);
    assert.equal(text.includes('resolver exploded'), false);
    assert.deepEqual(harness.calls, { owner: 1, resolve: 1, collect: 0, now: 0 });
  }

  // Collector throws (clock already read once): generic 500, no raw text.
  {
    const harness = makeHarness({ collectSources: () => { throw new Error(`collector ${boom}`); } });
    const body = await expectGeneric500(await harness.request());
    const text = JSON.stringify(body);
    assert.equal(text.includes(SYNTHETIC_TOKEN), false);
    assert.equal(text.includes(SYNTHETIC_PATH), false);
    assert.equal(text.includes('collector exploded'), false);
    assert.deepEqual(harness.calls, { owner: 1, resolve: 1, collect: 1, now: 1 });
  }

  // A throwing clock function: generic 500, no source collection.
  {
    const harness = makeHarness({ now: () => { throw new Error(`clock ${boom}`); } });
    const body = await expectGeneric500(await harness.request());
    const text = JSON.stringify(body);
    assert.equal(text.includes(SYNTHETIC_TOKEN), false);
    assert.equal(text.includes(SYNTHETIC_PATH), false);
    assert.equal(text.includes('clock exploded'), false);
    assert.deepEqual({ owner: harness.calls.owner, resolve: harness.calls.resolve, collect: harness.calls.collect }, { owner: 1, resolve: 1, collect: 0 });
  }

  // Async resolver/collector rejections also fail closed with the generic 500.
  {
    const harness = makeHarness({ resolveScope: async () => { throw new Error(`async resolver ${boom}`); } });
    const body = await expectGeneric500(await harness.request());
    assert.equal(JSON.stringify(body).includes(SYNTHETIC_TOKEN), false);
    assert.equal(JSON.stringify(body).includes('async resolver'), false);
    assert.deepEqual({ collect: harness.calls.collect, now: harness.calls.now }, { collect: 0, now: 0 });
  }
  {
    const harness = makeHarness({ collectSources: async () => { throw new Error(`async collector ${boom}`); } });
    const body = await expectGeneric500(await harness.request());
    assert.equal(JSON.stringify(body).includes(SYNTHETIC_TOKEN), false);
    assert.equal(JSON.stringify(body).includes('async collector'), false);
    assert.deepEqual({ collect: harness.calls.collect, now: harness.calls.now }, { collect: 1, now: 1 });
  }

  // The REAL default adapter fails closed when sources.catalog is invalid.
  {
    const harness = makeHarness();
    harness.state.sources = { catalog: 42 };
    const body = await expectGeneric500(await harness.request());
    const text = JSON.stringify(body);
    assert.equal(text.includes('invalid_catalog'), false);
    assert.equal(text.includes('sources.catalog'), false);
    assert.deepEqual(harness.calls, { owner: 1, resolve: 1, collect: 1, now: 1 });
  }

  // A throwing property getter inside the sources object also fails closed.
  {
    const harness = makeHarness();
    const sources = baseSources();
    Object.defineProperty(sources, 'connections', {
      enumerable: true,
      get() { throw new Error(`sources getter ${boom}`); },
    });
    harness.state.sources = sources;
    const body = await expectGeneric500(await harness.request());
    assert.equal(JSON.stringify(body).includes(SYNTHETIC_TOKEN), false);
    assert.equal(JSON.stringify(body).includes('sources getter'), false);
    assert.deepEqual(harness.calls, { owner: 1, resolve: 1, collect: 1, now: 1 });
  }

  // Non-object sources never reach the adapter: generic 500.
  for (const badSources of [null, [], 'sources', 42]) {
    const harness = makeHarness({ collectSources: () => badSources });
    await expectGeneric500(await harness.request());
    assert.deepEqual(harness.calls, { owner: 1, resolve: 1, collect: 1, now: 1 });
  }

  // Injected buildBundle failures and malformed bundles: generic 500, no leak.
  {
    const harness = makeHarness({ buildBundle: () => { throw new Error(`bundle ${boom}`); } });
    const body = await expectGeneric500(await harness.request());
    const text = JSON.stringify(body);
    assert.equal(text.includes(SYNTHETIC_TOKEN), false);
    assert.equal(text.includes(SYNTHETIC_PATH), false);
    assert.equal(text.includes('bundle exploded'), false);
    assert.deepEqual(harness.calls, { owner: 1, resolve: 1, collect: 1, now: 1 });
  }
  for (const badBundle of [null, {}, { report: {} }, { report: { asOf: NOW_ISO } }, { report: { asOf: NOW_ISO, rows: 'nope' } }]) {
    const harness = makeHarness({ buildBundle: () => badBundle });
    await expectGeneric500(await harness.request());
  }

  // Control: when buildBundle IS injected, the handler passes exactly the
  // collected sources and the single clock value, and the reply is identical.
  {
    let seen = null;
    const harness = makeHarness({
      buildBundle: (sources, options) => {
        seen = { sources, options };
        return buildPluginHealthBundle(sources, options);
      },
    });
    const res = await harness.request();
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(seen.sources, harness.state.sources, 'sources are handed through untouched');
    assert.deepEqual(seen.options, { now: NOW_MS });
    assert.deepEqual(
      body,
      buildPluginHealthWireResponse(buildPluginHealthBundle(baseSources(), { now: NOW_MS }), {
        workspaceId: OWNER_WORKSPACE_ID,
      }),
    );
    assert.equal(harness.calls.now, 1);
  }
});

// ---------------------------------------------------------------------------
// 10. Construction guards, registration, and registration-order negative control
// ---------------------------------------------------------------------------

test('construction guards and registration: missing deps throw; only the GET seam is registered; :id-first is a negative control', async () => {
  const baseDeps = {
    isInstanceOwner: () => true,
    resolveScope: () => ({ ok: true, scope: { userKey: OWNER_ID, workspaceId: OWNER_WORKSPACE_ID } }),
    collectSources: () => ({}),
    now: NOW_MS,
  };
  assert.throws(() => createPluginHealthRouteHandler(null), /options object/);
  assert.throws(() => createPluginHealthRouteHandler({ ...baseDeps, isInstanceOwner: undefined }), /isInstanceOwner/);
  assert.throws(() => createPluginHealthRouteHandler({ ...baseDeps, resolveScope: undefined }), /resolveScope/);
  assert.throws(() => createPluginHealthRouteHandler({ ...baseDeps, collectSources: undefined }), /collectSources/);
  assert.throws(() => createPluginHealthRouteHandler({ ...baseDeps, now: undefined }), /now/);
  assert.throws(() => createPluginHealthRouteHandler({ ...baseDeps, now: null }), /now/);
  assert.throws(() => createPluginHealthRouteHandler({ ...baseDeps, now: {} }), /now/);
  assert.throws(() => createPluginHealthRouteHandler({ ...baseDeps, buildBundle: 'nope' }), /buildBundle/);
  assert.throws(() => createPluginHealthRouteHandler({ ...baseDeps, getAuthContext: null }), /getAuthContext/);
  assert.throws(() => registerPluginHealthRoute(null, baseDeps), /Hono app/);
  assert.throws(() => registerPluginHealthRoute({}, baseDeps), /Hono app/);

  // Registration calls app.get (and app.all when available) with the same handler.
  const registered = [];
  const fakeApp = {
    get(path, fn) { registered.push(['GET', path, fn]); },
    all(path, fn) { registered.push(['ALL', path, fn]); },
  };
  const handler = registerPluginHealthRoute(fakeApp, baseDeps);
  assert.equal(typeof handler, 'function');
  assert.ok(registered.some(([m, p, fn]) => m === 'GET' && p === PLUGIN_HEALTH_ROUTE_PATH && fn === handler));
  assert.ok(registered.some(([m, p, fn]) => m === 'ALL' && p === PLUGIN_HEALTH_ROUTE_PATH && fn === handler));

  // Minimal app with only app.get still registers the GET seam.
  const onlyGet = [];
  const minimal = { get(path, fn) { onlyGet.push([path, fn]); } };
  const minimalHandler = registerPluginHealthRoute(minimal, baseDeps);
  assert.deepEqual(onlyGet, [[PLUGIN_HEALTH_ROUTE_PATH, minimalHandler]]);

  // Registration-order negative control: with :id first, /health is shadowed (404)
  // and the handler never runs.
  {
    const harness = makeHarness({ paramFirst: true });
    const res = await harness.request();
    assert.equal(res.status, 404);
    assert.deepEqual(await res.json(), { error: 'plugin not found' });
    assert.deepEqual(harness.calls, { owner: 0, resolve: 0, collect: 0, now: 0 });
  }
  // Positive control: registered before :id (default harness), /health wins.
  {
    const harness = makeHarness();
    const res = await harness.request();
    assert.equal(res.status, 200);
    assert.equal((await res.json()).report.rows.length, 40);
  }
});

// ---------------------------------------------------------------------------
// 11. No fetch / no network / no ambient clock / no writes in the route source
// ---------------------------------------------------------------------------

test('no fetch: zero network calls under a counting fetch stub; route source has no fetch/http/net/spawn/DB/write/ambient clock', async () => {
  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = () => {
    fetchCalls += 1;
    throw new Error('fetch must not be called by the plugin health handler');
  };
  try {
    const harness = makeHarness();
    assert.equal((await harness.request()).status, 200);
    assert.equal((await harness.request({ auth: 'non-owner' })).status, 403);
    assert.equal((await harness.request({ auth: 'missing' })).status, 401);
    assert.equal((await harness.request({ method: 'POST' })).status, 405);
    const failing = makeHarness({ collectSources: () => { throw new Error('collector exploded'); } });
    assert.equal((await failing.request()).status, 500);
    const poisoned = makeHarness({ sources: poisonedSources() });
    assert.equal((await poisoned.request()).status, 200);
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(fetchCalls, 0, 'the handler + default adapter must not call fetch');

  const routePath = fileURLToPath(new URL('../src/pluginHealthRoute.js', import.meta.url));
  const routeSource = readFileSync(routePath, 'utf8');
  assert.equal(
    /\bchild_process\b|\bspawnSync\b|\bexecFile\b|\bexecSync\b|\bfetch\s*\(|\bnode:https?\b|\bnode:net\b/.test(routeSource),
    false,
    'route source must not reference network or child-process APIs',
  );
  assert.equal(
    /\bwriteFile|\bappendFile|\bcreateWriteStream|\bDatabaseSync\b|\b\.prepare\s*\(|\bprocess\.env\b|\bMath\.random\b|\bDate\.now\b|\bsetTimeout\b|\bsetInterval\b/.test(routeSource),
    false,
    'route source must not write files, open SQLite or read ambient time/randomness',
  );
  assert.equal(/\bnew\s+Date\s*\(\s*\)/.test(routeSource), false, 'no implicit current-time Date');
  assert.match(routeSource, /from '\.\/pluginHealthAdapter\.js'/);
  assert.match(routeSource, /buildPluginHealthBundle/);
  assert.match(routeSource, /redactSecrets/);
  assert.match(routeSource, /cache-control: no-store/i);
  assert.match(routeSource, /allow:\s*PLUGIN_HEALTH_ROUTE_METHOD/);
});

// ---------------------------------------------------------------------------
// 12. Validation observation F1 (LOW, fixed by SW-464 — probes assert scrubbed)
// ---------------------------------------------------------------------------

test('F1 (LOW, fixed): resolver-supplied workspaceId and injected-bundle report.asOf are wire-scrubbed', async () => {
  // F1a: scope.workspaceId now passes scrubWireText before reaching the wire.
  {
    const hostileWorkspaceId = `ws_${SYNTHETIC_TOKEN} ${SYNTHETIC_PATH}`;
    const harness = makeHarness({
      resolveScope: () => ({ ok: true, scope: { userKey: OWNER_ID, workspaceId: hostileWorkspaceId } }),
    });
    const res = await harness.request();
    assert.equal(res.status, 200);
    expectNoStore(res);
    const body = await res.json();
    const text = JSON.stringify(body);
    assert.equal(text.includes(SYNTHETIC_TOKEN), false);
    assert.equal(text.includes(SYNTHETIC_PATH), false);
    assert.equal(text.includes('ghp_'), false);
    assert.equal(text.includes('/Users/w453-synthetic'), false);
    // Fixed behaviour: the value is scrubbed, not echoed verbatim.
    assert.notEqual(body.scope.workspaceId, hostileWorkspaceId);
    assert.equal(body.scope.workspaceId, scrubWireText(hostileWorkspaceId));
    assert.match(body.scope.workspaceId, /\[redacted\]/);
    assert.match(body.scope.workspaceId, /\[path redacted\]/);
    assert.equal(body.report.rows.length, 40);
  }

  // F1b: the top-level asOf now passes scrubWireText too; the nested
  // report.asOf is deep-scrubbed and the two agree.
  {
    const realBundle = buildPluginHealthBundle(baseSources(), { now: NOW_MS });
    const forgedAsOf = `/Users/w453-synthetic/as-of ${SYNTHETIC_TOKEN}`;
    const harness = makeHarness({
      buildBundle: () => ({
        ...realBundle,
        report: { ...realBundle.report, asOf: forgedAsOf },
      }),
    });
    const res = await harness.request();
    assert.equal(res.status, 200);
    expectNoStore(res);
    const body = await res.json();
    const text = JSON.stringify(body);
    assert.equal(text.includes(SYNTHETIC_TOKEN), false);
    assert.equal(text.includes('/Users/w453-synthetic'), false);
    // Fixed behaviour: the top-level value is scrubbed, not echoed verbatim.
    assert.notEqual(body.asOf, forgedAsOf);
    assert.equal(body.asOf, scrubWireText(forgedAsOf));
    assert.equal(body.report.asOf, body.asOf);
    assert.match(body.asOf, /\[path redacted\]/);
    assert.match(body.asOf, /\[redacted\]/);
    assert.equal(body.report.rows.length, 40);
  }
});
