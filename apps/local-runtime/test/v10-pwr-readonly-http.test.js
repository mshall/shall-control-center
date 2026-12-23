// V10 POWER-RECOVERY — real createApp HTTP proof (owner-only, READ-ONLY).
//
// Keychain-free: temp SQLite FILE through all migrations, temp dataDir, the
// gated loopback test IdP for a verified owner and a real signed-in non-owner.
// The plugin connection vault factory is injected as a throwing sentinel so a
// Keychain/SecureStore access would fail the test immediately. No plugin
// connection, credential, provider, browser or owner data is touched.
//
// Proves over the real app.request HTTP boundary:
//   * anonymous -> 401 auth/not-signed-in
//   * signed-in non-owner -> 403 authz/route-not-wired (GET and POST)
//   * owner GET -> 200 real report, cache-control no-store, honest default
//   * owner POST -> 405 + Allow: GET; no execute/POST route exists
//   * query + header spoof attempts cannot influence facts, clock or verdict
//   * trusted createApp powerRecoveryInput is the ONLY fact source
//   * response is read-only / no probes / no persistence in the DB

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createApp } from '../src/app.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import {
  POWER_RECOVERY_ROUTE_LIMITATIONS,
  POWER_RECOVERY_ROUTE_PATH,
  POWER_RECOVERY_ROUTE_SCHEMA,
  POWER_RECOVERY_ROUTE_VERSION,
} from '../src/v7PowerRecoveryWiring.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const NOW = Date.parse('2026-12-23T10:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();

const CLIENT_ID = '1234567890-w620pwr.apps.googleusercontent.com';
// Synthetic, non-live local test IdP secret (assembled from parts).
const CLIENT_SECRET = ['w620', 'test-only', 'client-secret'].join('-');
const REDIRECT_URI = 'http://127.0.0.1:43168/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-owner-w620', email: 'w620-owner@example.invalid', email_verified: true,
  name: 'W620 Owner', picture: 'https://example.invalid/w620-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-second-w620', email: 'w620-second@example.invalid', email_verified: true,
  name: 'W620 Second', picture: 'https://example.invalid/w620-second.png',
});
const AUTH_ENV = Object.freeze({
  SHALL_GOOGLE_CLIENT_ID: CLIENT_ID,
  SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
  SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI,
  SHALL_AUTH_TEST_IDP: '1',
  SHALL_AUTH_TEST_DATA: '1',
});

function setCookieValue(response, name) {
  for (const line of response.headers.getSetCookie()) {
    const [pair] = line.split(';');
    const eq = pair.indexOf('=');
    if (pair.slice(0, eq).trim() === name) return pair.slice(eq + 1).trim();
  }
  return null;
}

function clientFor(app, cookie) {
  const call = async (method, path, body, extraHeaders = {}) => {
    const headers = { ...extraHeaders };
    if (cookie) headers.cookie = cookie;
    const init = { method, headers };
    if (body !== undefined) {
      headers['content-type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    const response = await app.request(`http://localhost${path}`, init);
    const text = await response.text();
    let parsed = null;
    try { parsed = text ? JSON.parse(text) : null; } catch { parsed = null; }
    return { status: response.status, body: parsed, text, headers: response.headers };
  };
  return { call, get: (path, headers) => call('GET', path, undefined, headers) };
}

async function signIn(app, { params = {} } = {}) {
  const start = await app.request('http://localhost/api/v1/auth/google/start', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ returnTo: '/v3' }),
  });
  assert.equal(start.status, 200, `auth start failed: ${await start.clone().text()}`);
  const started = await start.json();
  const binding = setCookieValue(start, 'shall_auth_binding');
  assert.ok(binding, 'auth start must set a binding cookie');
  const authorizeUrl = new URL(started.authorizationUrl);
  for (const [key, value] of Object.entries(params)) authorizeUrl.searchParams.set(key, String(value));
  const response = await fetch(authorizeUrl, { redirect: 'manual' });
  assert.equal(response.status, 302, `loopback IdP authorize returned ${response.status}`);
  const callback = new URL(response.headers.get('location'));
  const callbackResponse = await app.request(`http://localhost${callback.pathname}${callback.search}`, {
    headers: { cookie: `shall_auth_binding=${binding}` },
  });
  assert.equal(callbackResponse.status, 302, `auth callback failed: ${await callbackResponse.clone().text()}`);
  const session = setCookieValue(callbackResponse, 'shall_web_session');
  assert.ok(session, 'auth callback must set a session cookie');
  return { cookie: `shall_web_session=${session}` };
}

async function linkIdentity(runtime, { subject, ownerUserId = runtime.bootstrap.owner.id }) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w620-synthetic-test-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId, issuer: ISSUER, subject, idempotencyKey: `w620-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w620-synthetic-test-identity' },
  });
}

function tableCounts(db) {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all();
  const out = {};
  for (const { name } of tables) {
    const safe = String(name).replace(/"/g, '""');
    out[name] = db.prepare(`SELECT COUNT(*) AS c FROM "${safe}"`).get().c;
  }
  return out;
}

/**
 * Fresh temp runtime: temp SQLite FILE (all migrations), temp dataDir,
 * autoStartScheduler:false, loopback test IdP, owner + real signed-in non-owner.
 */
async function withRuntime(run, { powerRecoveryInput = undefined } = {}) {
  const savedEnv = new Map(
    Object.keys(process.env).filter((key) => key.startsWith('SHALL_')).map((key) => [key, process.env[key]]),
  );
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];

  const previousTestIdp = process.env.SHALL_TEST_ONLY_IDP;
  process.env.SHALL_TEST_ONLY_IDP = '1';
  let provider; let dir; let runtime;
  try {
    provider = await startLoopbackTestIdentityProvider({
      clientId: CLIENT_ID, redirectUri: REDIRECT_URI, clientSecret: CLIENT_SECRET,
      users: [OWNER_USER, SECOND_USER], issuer: ISSUER,
    });
    if (previousTestIdp === undefined) delete process.env.SHALL_TEST_ONLY_IDP;
    else process.env.SHALL_TEST_ONLY_IDP = previousTestIdp;
    Object.assign(process.env, AUTH_ENV);

    dir = mkdtempSync(join(tmpdir(), 'shall-w620-pwr-'));
    const clock = { now: NOW };
    runtime = createApp({
      dbPath: join(dir, 'runtime.sqlite'), dataDir: dir, autoStartScheduler: false,
      authTestIdp: provider, v7Now: () => clock.now, v7HostResourceFacts: () => ({}),
      v7WatchdogTickMs: 0,
      // Keychain-free sentinel: creating a Keychain/SecureStore vault would throw.
      pluginConnectionVaultFactory: () => { throw new Error('W620 keychain-free test: plugin credential vault must never be created'); },
      ...(powerRecoveryInput !== undefined ? { powerRecoveryInput } : {}),
    });
    const { app, db, bootstrap } = runtime;

    await linkIdentity(runtime, { subject: OWNER_USER.sub });
    const owner = await signIn(app);
    const ownerRow = db.prepare('SELECT tenant_id FROM users WHERE id = ?').get(bootstrap.owner.id);
    db.prepare("INSERT INTO organizations (id, tenant_id, name) VALUES ('o_w620_second', ?, 'W620 Second Org')")
      .run(ownerRow.tenant_id);
    db.prepare("INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES ('u_w620_second', ?, ?, 'W620 Second', 'org_owner', 'active')")
      .run(ownerRow.tenant_id, SECOND_USER.email);
    db.prepare("INSERT INTO org_members (org_id, user_id, org_role) VALUES ('o_w620_second', 'u_w620_second', 'org_owner')").run();
    db.prepare("INSERT INTO workspaces (id, org_id, name) VALUES ('w_w620_second', 'o_w620_second', 'W620 Second Workspace')").run();
    await linkIdentity(runtime, { subject: SECOND_USER.sub, ownerUserId: 'u_w620_second' });
    const second = await signIn(app, { params: { test_user: '1' } });

    return await run({
      runtime, app, db, bootstrap, dir, provider, clock,
      owner, ownerApi: clientFor(app, owner.cookie),
      second, secondApi: clientFor(app, second.cookie),
      anonymousApi: clientFor(app, null),
    });
  } finally {
    if (runtime) {
      try { await runtime.scheduler?.stop?.({ timeoutMs: 100 }); } catch { /* not started */ }
      try { runtime.db.close(); } catch { /* already closed */ }
    }
    if (dir) { try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ } }
    if (provider) { try { await provider.close(); } catch { /* best effort */ } }
    if (previousTestIdp === undefined) delete process.env.SHALL_TEST_ONLY_IDP;
    else process.env.SHALL_TEST_ONLY_IDP = previousTestIdp;
    for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
    for (const [key, value] of savedEnv) process.env[key] = value;
  }
}

function assertHonestDefault(body) {
  assert.equal(body.schema, POWER_RECOVERY_ROUTE_SCHEMA);
  assert.equal(body.version, POWER_RECOVERY_ROUTE_VERSION);
  assert.deepEqual(body.route, { method: 'GET', path: POWER_RECOVERY_ROUTE_PATH });
  assert.equal(body.readOnly, true);
  assert.equal(body.actionsAvailable, false);
  assert.equal(body.syntheticOnly, true);
  assert.equal(body.probesPerformed, false);
  assert.equal(body.asOf, iso(NOW));
  assert.equal(body.verdict, 'untested');
  assert.deepEqual(body.provenance, { source: 'absent_default', provided: false, requestDerived: false, probesPerformed: false });
  assert.equal(body.readiness.verdict, 'untested');
  assert.equal(body.readiness.checks.length, 12);
  assert.equal(body.readiness.capabilities.length, 9);
  assert.ok(body.readiness.checks.every((c) => c.status === 'untested'));
  assert.ok(body.readiness.capabilities.every((c) => c.status === 'untested'));
  assert.equal(body.relay.status, 'untested');
  assert.equal(body.powerState.state, 'unreachable');
  assert.equal(body.powerState.reason, 'no_fresh_evidence');
  assert.equal(body.powerState.probesPerformed, false);
  assert.deepEqual(body.power, { acConnected: null, batteryPercent: null, present: null });
  assert.equal(body.matrix.rows.length, 70);
  assert.equal(body.matrix.summary.untested, 70);
  assert.equal(body.matrix.summary.supported, 0);
  assert.ok(body.matrix.rows.every((row) => row.status === 'untested' && row.recoveryMs === null && row.dataLoss === null));
  assert.equal(body.models.length, 5);
  const intel = body.models.find((m) => m.modelIdentifier === 'MacBookPro16,1');
  assert.ok(intel, 'Intel MacBookPro16,1 catalog row is present');
  assert.equal(intel.id, 'macbook-pro-16-2019-intel');
  assert.equal(intel.architecture, 'x86_64');
  assert.equal(intel.status, 'untested');
  assert.equal(intel.untested, 14);
  assert.deepEqual(body.limitations, POWER_RECOVERY_ROUTE_LIMITATIONS);
  assert.equal(body.limits.syntheticOnly, true);
  assert.equal(body.limits.probesPerformed, false);
  assert.equal(body.limits.realPowerActions, 0);
  assert.equal(body.limits.realNetworkActions, 0);
}

// ===========================================================================
// T1 — default absent input: real owner GET + all auth/method/spoof/read-only
// ===========================================================================
test('W620 createApp default: owner 200 honest untested, non-owner 403, anonymous 401, owner POST 405, spoof ignored, nothing persisted', async () => {
  await withRuntime(async ({ runtime, ownerApi, secondApi, anonymousApi, db }) => {
    const beforeCounts = tableCounts(db);
    const beforeState = db.prepare('SELECT COUNT(*) AS c FROM workforce_settings').get().c;

    const anon = await anonymousApi.get(POWER_RECOVERY_ROUTE_PATH);
    assert.equal(anon.status, 401);
    assert.equal(anon.body.code, 'auth/not-signed-in');
    assert.equal(anon.body.verdict, undefined);

    const nonOwnerGet = await secondApi.get(POWER_RECOVERY_ROUTE_PATH);
    assert.equal(nonOwnerGet.status, 403);
    assert.equal(nonOwnerGet.body.code, 'authz/route-not-wired');
    assert.equal(nonOwnerGet.body.verdict, undefined);
    const nonOwnerPost = await secondApi.call('POST', POWER_RECOVERY_ROUTE_PATH, { powerRecoveryInput: { verdict: 'ready' } });
    assert.equal(nonOwnerPost.status, 403);
    assert.equal(nonOwnerPost.body.verdict, undefined);
    assert.equal(nonOwnerPost.headers.get('allow'), null, 'non-owner does not reach the 405 branch');

    const ok = await ownerApi.get(POWER_RECOVERY_ROUTE_PATH);
    assert.equal(ok.status, 200, ok.text.slice(0, 500));
    assert.equal(ok.headers.get('cache-control'), 'no-store');
    assert.ok(ok.headers.get('content-type')?.includes('application/json'));
    assert.equal(ok.body.actor.source, 'verified_session');
    assert.ok(typeof ok.body.actor.userId === 'string' && ok.body.actor.userId.length > 0);
    assert.ok(typeof ok.body.actor.accountId === 'string' && ok.body.actor.accountId.length > 0);
    assertHonestDefault(ok.body);

    // Query/body spoof attempts cannot choose facts, a clock, an owner or a verdict.
    const querySpoof = `${POWER_RECOVERY_ROUTE_PATH}?now=0&verdict=ready&modelId=macbook-pro-m5-pro&owner=attacker&powerRecoveryInput=${encodeURIComponent(JSON.stringify({ verdict: 'ready', modelId: 'macbook-pro-m5-pro' }))}`;
    const spoofed = await ownerApi.get(querySpoof);
    assert.equal(spoofed.status, 200);
    assert.deepEqual({ ...spoofed.body, actor: undefined }, { ...ok.body, actor: undefined });
    assert.equal(spoofed.body.verdict, 'untested');
    assert.equal(spoofed.body.asOf, iso(NOW));

    // Self-asserted identity headers are rejected by the app's global guard.
    const headerSpoof = await ownerApi.get(POWER_RECOVERY_ROUTE_PATH, { 'x-shall-owner-id': 'attacker', 'x-shall-role': 'owner' });
    assert.equal(headerSpoof.status, 400);
    assert.equal(headerSpoof.body.code, 'principal/self-asserted-identity');
    assert.equal(headerSpoof.body.verdict, undefined);

    // No POST/execute action route exists: owner POST reaches the GET-only 405.
    const post = await ownerApi.call('POST', POWER_RECOVERY_ROUTE_PATH, { powerRecoveryInput: { verdict: 'ready' } });
    assert.equal(post.status, 405);
    assert.equal(post.body.code, 'powerRecoveryRoute/method_not_allowed');
    assert.equal(post.headers.get('allow'), 'GET');
    assert.equal(post.body.verdict, undefined);
    const put = await ownerApi.call('PUT', POWER_RECOVERY_ROUTE_PATH, {});
    assert.equal(put.status, 405);
    assert.equal(put.headers.get('allow'), 'GET');
    const del = await ownerApi.call('DELETE', POWER_RECOVERY_ROUTE_PATH);
    assert.equal(del.status, 405);
    assert.equal(del.headers.get('allow'), 'GET');

    // Read-only: the route created/removed no DB rows anywhere and left no
    // power-recovery state row behind (the report is computed per request).
    assert.deepEqual(tableCounts(db), beforeCounts, 'no table row count changed across the requests');
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM workforce_settings').get().c, beforeState);
    const powerRows = db.prepare("SELECT COUNT(*) AS c FROM workforce_settings WHERE lower(key) LIKE '%power%' OR lower(value_json) LIKE '%powerrecovery%'").get().c;
    assert.equal(powerRows, 0);

    // A second owner GET is still honest and returns the same untested verdict.
    const again = await ownerApi.get(POWER_RECOVERY_ROUTE_PATH);
    assert.equal(again.status, 200);
    assert.equal(again.body.verdict, 'untested');
  });
});

// ===========================================================================
// T2 — trusted createApp powerRecoveryInput is the only fact source
// ===========================================================================
test('W620 createApp trusted injected powerRecoveryInput flows through (limited verdict, injected relay/state/power, Intel matrix row) and cannot be overridden by request fields', async () => {
  const injected = {
    modelId: 'macbook-pro-16-2019-intel',
    facts: {
      architecture: { platform: 'macos', architecture: 'x86_64', modelIdentifier: 'MacBookPro16,1' },
      power: { present: true, acConnected: true, batteryPercent: 77 },
      wake: { wolSupported: false, acRestoreSupported: false },
      relay: {
        kind: 'independent-lan-relay', independent: true, alwaysOn: true, trusted: true,
        available: true, publicPortsExposed: false, lastHeartbeatAt: iso(NOW),
      },
    },
    observation: { host: { reachable: true, reportedState: 'sleep', lastHeartbeatAt: iso(NOW) } },
    evidence: [{
      modelId: 'macbook-pro-16-2019-intel', caseId: 'ac-lid-open-wifi-sleep', architecture: 'x86_64',
      buildArchitecture: 'x86_64', kind: 'hardware', passed: true, recoveryMs: 42000,
    }],
  };
  await withRuntime(async ({ ownerApi, secondApi, anonymousApi }) => {
    const res = await ownerApi.get(POWER_RECOVERY_ROUTE_PATH);
    assert.equal(res.status, 200, res.text.slice(0, 500));
    assert.equal(res.body.provenance.source, 'server_injected');
    assert.equal(res.body.provenance.provided, true);
    assert.equal(res.body.provenance.requestDerived, false);
    assert.equal(res.body.asOf, iso(NOW));
    assert.equal(res.body.verdict, 'limited');
    assert.equal(res.body.readiness.verdict, 'limited');
    assert.equal(res.body.readiness.model.id, 'macbook-pro-16-2019-intel');
    assert.equal(res.body.readiness.model.supportStatus, 'supported');
    assert.equal(res.body.relay.status, 'supported');
    assert.equal(res.body.readiness.relay.status, 'supported');
    assert.deepEqual(res.body.power, { acConnected: true, batteryPercent: 77, present: true });
    assert.equal(res.body.powerState.state, 'sleep');
    assert.equal(res.body.powerState.reason, 'host_reported_sleep');
    assert.equal(res.body.powerState.confidence, 'confirmed');
    assert.equal(res.body.matrix.summary.supported, 1);
    assert.equal(res.body.matrix.summary.untested, 69);
    assert.equal(res.body.matrix.rows.length, 70);
    const row = res.body.matrix.rows.find((r) => r.modelId === 'macbook-pro-16-2019-intel' && r.caseId === 'ac-lid-open-wifi-sleep');
    assert.equal(row.status, 'supported');
    assert.equal(row.recoveryMs, 42000);
    const intel = res.body.models.find((m) => m.id === 'macbook-pro-16-2019-intel');
    assert.equal(intel.modelIdentifier, 'MacBookPro16,1');
    assert.equal(intel.status, 'partial');
    assert.equal(intel.supported, 1);
    assert.equal(intel.untested, 13);
    assert.ok(res.body.readiness.checks.some((c) => c.id === 'wake_settings' && c.status === 'unsupported'));
    // Still read-only and non-actionable even with richer injected facts.
    assert.equal(res.body.readOnly, true);
    assert.equal(res.body.actionsAvailable, false);
    assert.equal(res.body.probesPerformed, false);

    // Request values cannot override the trusted input or the server clock.
    const spoof = await ownerApi.get(`${POWER_RECOVERY_ROUTE_PATH}?now=0&verdict=ready&modelId=macbook-pro-m5-pro`);
    assert.equal(spoof.status, 200);
    assert.equal(spoof.body.verdict, 'limited');
    assert.equal(spoof.body.asOf, iso(NOW));
    assert.equal(spoof.body.readiness.model.id, 'macbook-pro-16-2019-intel');
    assert.equal(spoof.body.powerState.state, 'sleep');

    // Owner POST still 405 and body cannot change the report.
    const post = await ownerApi.call('POST', POWER_RECOVERY_ROUTE_PATH, { powerRecoveryInput: { verdict: 'ready' } });
    assert.equal(post.status, 405);
    assert.equal(post.headers.get('allow'), 'GET');
    const after = await ownerApi.get(POWER_RECOVERY_ROUTE_PATH);
    assert.equal(after.body.verdict, 'limited');

    assert.equal((await anonymousApi.get(POWER_RECOVERY_ROUTE_PATH)).status, 401);
    assert.equal((await secondApi.get(POWER_RECOVERY_ROUTE_PATH)).status, 403);
  }, { powerRecoveryInput: injected });
});

// ===========================================================================
// T3 — bad trusted input fails closed as a generic 500 (no partial report)
// ===========================================================================
test('W620 createApp malformed trusted input fails closed 500 invalid_configuration (never a fabricated ready report)', async () => {
  await withRuntime(async ({ ownerApi }) => {
    const res = await ownerApi.get(POWER_RECOVERY_ROUTE_PATH);
    assert.equal(res.status, 500);
    assert.equal(res.body.code, 'powerRecoveryRoute/invalid_configuration');
    assert.equal(res.body.verdict, undefined);
    assert.equal(res.body.report, undefined);
    assert.equal(res.text.includes('not an object'), false);
  }, { powerRecoveryInput: 'not-an-object' });
});
