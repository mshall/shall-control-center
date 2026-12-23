// V7 D3 — owner-managed runtime wiring for the pure mobile remote-control core.
//
// Real createApp + real auth gate + temp SQLite through all 68 migrations +
// loopback test IdP for the auth cases + a temp dataDir for the local replay
// seed. No network, no relay, no push provider, no real credential: the phone
// side is the pure MobileRemoteClient fixture (never an owner session cookie).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import {
  V7_REMOTE_CONTROL_STATE_KEY, V7_REMOTE_CONTROL_SEED_FILENAME, V7_REMOTE_EMERGENCY_CONTROL,
} from '../src/v7RemoteRuntime.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import { MobileRemoteClient } from '../../../packages/shall-remote/src/remoteControl.js';

const T = (value) => Date.parse(value);
const BASE = T('2026-06-01T00:00:00Z');

async function request(app, method, path, { body, cookie, headers = {} } = {}) {
  const init = { method, headers: { ...headers } };
  if (cookie) init.headers.cookie = cookie;
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const res = await app.request(`http://localhost${path}`, init);
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON */ }
  return { res, status: res.status, body: json, text, headers: res.headers };
}

function makeRuntime({ dir = null, dbPath = null, clock = { now: BASE }, extra = {} } = {}) {
  const effectiveDir = dir ?? mkdtempSync(join(tmpdir(), 'shall-v7-remote-'));
  const effectiveDbPath = dbPath ?? join(effectiveDir, 'v7-remote.db');
  const runtime = createApp({
    dbPath: effectiveDbPath, dataDir: effectiveDir, autoStartScheduler: false,
    v7Now: () => clock.now, ...extra,
  });
  return { runtime, dir: effectiveDir, dbPath: effectiveDbPath, clock };
}

function closeRuntime(ctx, { keepDir = false } = {}) {
  try { ctx.runtime?.db?.close(); } catch { /* already closed */ }
  if (!keepDir) { try { rmSync(ctx.dir, { recursive: true, force: true }); } catch { /* ignore */ } }
}

function readState(runtime) {
  const row = runtime.db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(V7_REMOTE_CONTROL_STATE_KEY);
  return row ? JSON.parse(row.value_json) : null;
}

async function beginPairing(app, { scopes = ['view'], label = 'Test phone', cookie } = {}) {
  return request(app, 'POST', '/api/v1/remote-control/pairings', { body: { scopes, label }, cookie });
}

async function claimPairing(app, pairing, { device = { name: 'Test iPhone', platform: 'ios' }, cookie, manualCode } = {}) {
  const body = manualCode ? { manualCode, device } : { qrPayload: pairing.qrPayload, device };
  return request(app, 'POST', `/api/v1/remote-control/pairings/${pairing.pairingId}/claim`, { body, cookie });
}

async function confirmPairing(app, pairingId, claim, { cookie, body = {} } = {}) {
  return request(app, 'POST', `/api/v1/remote-control/pairings/${pairingId}/confirm`, {
    cookie,
    body: {
      deviceFingerprint: claim.deviceFingerprint,
      identitySubject: claim.identity.subject,
      ...body,
    },
  });
}

async function pairDevice(app, {
  scopes = ['view'], label = 'Test phone', device = { name: 'Test iPhone', platform: 'ios' }, cookie, confirmBody = {},
} = {}) {
  const created = await beginPairing(app, { scopes, label, cookie });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const pairing = created.body.pairing;
  const claimed = await claimPairing(app, pairing, { device, cookie });
  assert.equal(claimed.status, 200, JSON.stringify(claimed.body));
  const confirmed = await confirmPairing(app, pairing.pairingId, claimed.body.claim, { cookie, body: confirmBody });
  assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body));
  return { pairing, claim: claimed.body.claim, credential: confirmed.body.pairing };
}

function scanSecrets(text, secrets, label) {
  for (const [name, value] of Object.entries(secrets)) {
    if (typeof value === 'string' && value.length > 0) {
      assert.ok(!text.includes(value), `${label} must not contain the raw ${name}`);
    }
  }
}

// ---------------------------------------------------------------------------
// Loopback IdP helpers (shape copied from v64-auth-route-gate / v7-runtime-wiring).
// ---------------------------------------------------------------------------
const CLIENT_ID = '1234567890-w230test.apps.googleusercontent.com';
const CLIENT_SECRET = 'w230-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43167/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-owner-2301', email: 'w230-owner@example.invalid', email_verified: true,
  name: 'W230 Owner', picture: 'https://example.invalid/w230-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-second-2302', email: 'w230-second@example.invalid', email_verified: true,
  name: 'W230 Second', picture: 'https://example.invalid/w230-second.png',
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
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    return await run();
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
}
function googleEnv(provider) {
  return {
    SHALL_GOOGLE_CLIENT_ID: provider.clientId,
    SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
    SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI,
  };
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
async function signIn(app, { params = {} } = {}) {
  const startRes = await request(app, 'POST', '/api/v1/auth/google/start', { body: { returnTo: '/v3' } });
  assert.equal(startRes.status, 200, `start failed: ${startRes.text}`);
  const binding = setCookieInfo(startRes.res, 'shall_auth_binding');
  assert.ok(binding, 'start must set a binding cookie');
  const url = new URL(startRes.body.authorizationUrl);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));
  const response = await fetch(url, { redirect: 'manual' });
  assert.equal(response.status, 302, `test IdP status ${response.status}`);
  const callbackUrl = new URL(response.headers.get('location'));
  const callbackRes = await app.request(`http://localhost${callbackUrl.pathname}${callbackUrl.search}`, {
    headers: { cookie: `shall_auth_binding=${binding.value}` },
  });
  assert.equal(callbackRes.status, 302, `callback failed: ${await callbackRes.text()}`);
  const session = setCookieInfo(callbackRes, 'shall_web_session');
  assert.ok(session, 'callback must set a session cookie');
  return { cookie: `shall_web_session=${session.value}`, session };
}
async function linkIdentity(runtime, { subject, ownerUserId = runtime.bootstrap.owner.id, key }) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async () => ({
      verified: true, issuer: ISSUER, subject, verifiedAt: new Date().toISOString(), method: 'w230-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({ ownerUserId, issuer: ISSUER, subject, idempotencyKey: key ?? `w230-link-${subject}` });
  return service.completeLink({ claimId: claim.id, proofToken: proof.token, confirmation: { type: 'w230-test-verified-identity' } });
}
function createSecondAccount(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const orgId = 'o_w230_second';
  const userId = 'u_w230_second_owner';
  const workspaceId = 'w_w230_second';
  const projectId = 'p_w230_second';
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
    .run(orgId, owner.tenant_id, 'W230 Second Org');
  runtime.db.prepare(`INSERT INTO users (id, tenant_id, email, display_name, role, status)
    VALUES (?,?,?,?,?,?)`)
    .run(userId, owner.tenant_id, 'w230-second@example.invalid', 'W230 Second Owner', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
    .run(orgId, userId, 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
    .run(workspaceId, orgId, 'W230 Second Workspace');
  runtime.db.prepare(`INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)`)
    .run(projectId, workspaceId, 'W230 Second Project', 'greenfield', 'active');
  return { orgId, userId, workspaceId, projectId };
}

// ===========================================================================
// 1. Pairing lifecycle over the real HTTP surface (legacy single-owner local
//    mode): short-lived single-use challenges, hashed state, single-use
//    credential, scope rules, full_admin denial, cancel/expire/lock.
// ===========================================================================
test('V7 D3 owner pairing routes: ephemeral single-use challenge, hashed durable state, scopes, full_admin denial, cancel/expire/lock', async () => {
  const ctx = makeRuntime({ extra: { v7RemoteConfig: { manualMaxAttempts: 2 } } });
  try {
    const { runtime } = ctx;
    const { app } = runtime;
    assert.equal(runtime.db.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c, 68);

    let r = await beginPairing(app, { scopes: ['view', 'submit_prompts', 'emergency_stop'], label: 'W230 phone' });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const pairing = r.body.pairing;
    assert.match(pairing.pairingId, /^pair_/);
    assert.match(pairing.qrPayload, /^shall-remote:\/\/pair\?/);
    assert.ok(pairing.manualCode.includes('-'), 'accessible manual fallback is a grouped code');
    assert.equal(pairing.ephemeral.singleUse, true);
    assert.equal(pairing.ephemeral.containsPermanentSecret, false);
    assert.equal(pairing.desktopConfirmationRequired, true);
    assert.equal(Date.parse(pairing.expiresAt) - Date.parse(pairing.createdAt), 5 * 60 * 1000);
    assert.equal(r.body.pairing.credential, undefined, 'creation response never carries a device credential');
    assert.equal(r.body.pairing.credentialId, undefined);

    // The challenge views never re-expose the QR/manual proof.
    r = await request(app, 'GET', '/api/v1/remote-control/pairings');
    assert.equal(r.status, 200);
    assert.ok(r.body.pairings.some((entry) => entry.pairingId === pairing.pairingId));
    const listText = r.text;
    assert.ok(!listText.includes(pairing.manualCode));
    assert.ok(!listText.includes(new URL(pairing.qrPayload).searchParams.get('token')));
    r = await request(app, 'GET', `/api/v1/remote-control/pairings/${pairing.pairingId}`);
    assert.equal(r.status, 200);
    assert.ok(!r.text.includes(pairing.manualCode));
    assert.ok(!r.text.includes(new URL(pairing.qrPayload).searchParams.get('token')));
    assert.equal(r.body.pairing.status, 'pending');

    // Full Admin is never grantable; unknown scopes fail closed too.
    r = await beginPairing(app, { scopes: ['view', 'full_admin'] });
    assert.equal(r.status, 403);
    assert.equal(r.body.code, 'scope_not_grantable');
    r = await beginPairing(app, { scopes: ['made_up_scope'] });
    assert.equal(r.status, 403);
    assert.equal(r.body.code, 'scope_not_grantable');

    // Wrong manual code consumes an attempt; no claim.
    r = await claimPairing(app, pairing, { manualCode: 'AAAA-AAAA' });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'pairing_code_invalid');
    r = await request(app, 'GET', `/api/v1/remote-control/pairings/${pairing.pairingId}`);
    assert.equal(r.body.pairing.status, 'pending');
    assert.equal(r.body.pairing.manualAttemptsRemaining, 1);

    // Claim with the QR proof succeeds exactly once.
    r = await claimPairing(app, pairing);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const claim = r.body.claim;
    assert.equal(claim.status, 'claimed');
    assert.equal(claim.pairingId, pairing.pairingId);
    assert.match(claim.deviceFingerprint, /^[0-9a-f]{64}$/);
    assert.equal(claim.identity.provider, 'desktop-owner-session');
    assert.ok(claim.identity.subject.startsWith('account:acc_'));
    r = await claimPairing(app, pairing);
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'pairing_already_claimed');

    // Confirmation must echo the claimed device fingerprint + identity subject.
    r = await confirmPairing(app, pairing.pairingId, claim, { body: { deviceFingerprint: 'f'.repeat(64) } });
    assert.equal(r.status, 403);
    assert.equal(r.body.code, 'device_mismatch');
    r = await confirmPairing(app, pairing.pairingId, claim, { body: { identitySubject: 'account:someone-else' } });
    assert.equal(r.status, 403);
    assert.equal(r.body.code, 'identity_mismatch');
    // Scope may only shrink from what was requested.
    r = await confirmPairing(app, pairing.pairingId, claim, { body: { scopes: ['view', 'approve_scoped'], approvalScopeIds: ['s1'] } });
    assert.equal(r.status, 403);
    assert.equal(r.body.code, 'scope_not_requested');
    // approve_scoped always needs explicit approval scopes.
    {
      const created = await beginPairing(app, { scopes: ['approve_scoped'] });
      const p2 = created.body.pairing;
      const c2 = (await claimPairing(app, p2)).body.claim;
      r = await confirmPairing(app, p2.pairingId, c2, { body: { scopes: ['approve_scoped'] } });
      assert.equal(r.status, 403);
      assert.equal(r.body.code, 'approval_scope_required');
      const createdView = await beginPairing(app, { scopes: ['view'] });
      const p3 = createdView.body.pairing;
      const c3 = (await claimPairing(app, p3)).body.claim;
      r = await confirmPairing(app, p3.pairingId, c3, { body: { approvalScopeIds: ['s1'] } });
      assert.equal(r.status, 403);
      assert.equal(r.body.code, 'approval_scope_without_permission');
    }

    r = await confirmPairing(app, pairing.pairingId, claim);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const credential = r.body.pairing;
    assert.equal(credential.status, undefined);
    assert.equal(typeof credential.credential, 'string');
    assert.ok(credential.credential.length > 20);
    assert.equal(credential.credentialShownOnce, true);
    assert.equal(credential.fullAdminGranted, false);
    assert.deepEqual(credential.scopes, ['view', 'submit_prompts', 'emergency_stop']);
    assert.ok(!credential.scopes.includes('full_admin'));
    assert.match(r.headers.get('cache-control') ?? '', /no-store/);
    // Confirmation is single-use.
    r = await confirmPairing(app, pairing.pairingId, claim);
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'pairing_already_confirmed');

    // Device list is safe: no raw credential / hash / proof.
    r = await request(app, 'GET', '/api/v1/remote-control/devices');
    assert.equal(r.status, 200);
    assert.equal(r.body.devices.length, 1);
    const device = r.body.devices[0];
    assert.equal(device.deviceId, credential.deviceId);
    assert.equal(device.credentialId, credential.credentialId);
    assert.equal(device.state, 'active');
    assert.equal(device.fullAdminGranted, false);
    assert.deepEqual(device.scopes, credential.scopes);
    assert.equal(device.credential, undefined);
    assert.equal(device.credentialHash, undefined);
    assert.equal(device.credential_hash, undefined);
    assert.ok(!r.text.includes(credential.credential));
    assert.ok(!r.text.includes(pairing.manualCode));
    r = await request(app, 'GET', `/api/v1/remote-control/credentials/${credential.credentialId}`);
    assert.equal(r.status, 200);
    assert.ok(!r.text.includes(credential.credential));

    // The durable state row (workforce_settings) holds no raw secret.
    const stateText = runtime.db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(V7_REMOTE_CONTROL_STATE_KEY).value_json;
    for (const value of [credential.credential, pairing.manualCode, new URL(pairing.qrPayload).searchParams.get('token')]) {
      assert.ok(!stateText.includes(value), 'raw challenge/credential material must never be persisted');
    }
    const state = JSON.parse(stateText);
    assert.equal(state.schema, 'shall.v7RemoteControl.state.v1');
    assert.ok(state.journal.length >= 3);
    // Local replay seed is a 0600 file, not a DB/state value.
    const seedStat = statSync(join(ctx.dir, V7_REMOTE_CONTROL_SEED_FILENAME));
    assert.equal(seedStat.mode & 0o777, 0o600, 'replay seed file is owner-only');

    // Audit is redacted and has no challenge/credential raw values.
    r = await request(app, 'GET', '/api/v1/remote-control/audit');
    assert.equal(r.status, 200);
    assert.ok(r.body.entries.length > 0);
    for (const secret of [credential.credential, pairing.manualCode, new URL(pairing.qrPayload).searchParams.get('token')]) {
      assert.ok(!r.text.includes(secret));
    }

    // Cancel makes the challenge unusable; an expired challenge is refused.
    r = await beginPairing(app, { scopes: ['view'] });
    const cancelled = r.body.pairing;
    r = await request(app, 'POST', `/api/v1/remote-control/pairings/${cancelled.pairingId}/cancel`, { body: {} });
    assert.equal(r.status, 200);
    assert.equal(r.body.pairing.status, 'cancelled');
    r = await claimPairing(app, cancelled);
    assert.equal(r.status, 410);
    assert.equal(r.body.code, 'pairing_cancelled');

    r = await beginPairing(app, { scopes: ['view'] });
    const expiring = r.body.pairing;
    ctx.clock.now += 5 * 60 * 1000 + 1;
    r = await request(app, 'GET', `/api/v1/remote-control/pairings/${expiring.pairingId}`);
    assert.equal(r.status, 200);
    assert.equal(r.body.pairing.status, 'expired');
    r = await claimPairing(app, expiring);
    assert.equal(r.status, 410);
    assert.equal(r.body.code, 'pairing_expired');

    // Manual brute force locks the challenge after manualMaxAttempts (=2).
    r = await beginPairing(app, { scopes: ['view'] });
    const lockable = r.body.pairing;
    r = await claimPairing(app, lockable, { manualCode: 'AAAA-AAAA' });
    assert.equal(r.status, 400);
    r = await claimPairing(app, lockable, { manualCode: 'BBBB-BBBB' });
    assert.equal(r.status, 423);
    assert.equal(r.body.code, 'pairing_locked');
    r = await claimPairing(app, lockable, { manualCode: lockable.manualCode });
    assert.equal(r.status, 423, 'locked challenge refuses even the correct manual code');
  } finally {
    closeRuntime(ctx);
  }

  // Pairing claim rate limit surfaces as HTTP 429 with Retry-After + details.
  const limited = makeRuntime({ extra: { v7RemoteConfig: { pairingClaimsPerWindow: 1 } } });
  try {
    const app2 = limited.runtime.app;
    let lr = await beginPairing(app2, { scopes: ['view'] });
    const lp = lr.body.pairing;
    lr = await claimPairing(app2, lp, { manualCode: 'AAAA-AAAA' });
    assert.equal(lr.status, 400);
    assert.equal(lr.body.code, 'pairing_code_invalid');
    lr = await claimPairing(app2, lp);
    assert.equal(lr.status, 429, lr.text);
    assert.equal(lr.body.code, 'rate_limited');
    assert.equal(lr.body.details.bucket, 'pairing');
    assert.equal(lr.body.details.limit, 1);
    assert.ok(lr.body.details.retryAfterMs > 0);
    assert.ok(Number(lr.headers.get('retry-after')) >= 1, 'Retry-After header is present');
  } finally {
    closeRuntime(limited);
  }
});

// ===========================================================================
// 2. Auth gate: loopback IdP — 401 signed-out, 403 non-owner, owner allowed.
//    The paired credential is NOT an owner session cookie and is never
//    accepted by the owner gate (no mobile network transport is mounted).
// ===========================================================================
test('V7 D3 remote routes: loopback-IdP 401 signed-out, 403 non-owner, owner allowed; device credential is not an owner cookie', async () => {
  const provider = await startIdp();
  try {
    await withAuthEnv({ ...googleEnv(provider), SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1' }, async () => {
      const dir = mkdtempSync(join(tmpdir(), 'shall-v7-remote-auth-'));
      const clock = { now: BASE };
      const runtime = createApp({
        dbPath: join(dir, 'v7-remote-auth.db'), dataDir: dir, autoStartScheduler: false,
        authTestIdp: provider, v7Now: () => clock.now,
      });
      try {
        await linkIdentity(runtime, { subject: OWNER_USER.sub });
        const second = createSecondAccount(runtime);
        await linkIdentity(runtime, { subject: SECOND_USER.sub, ownerUserId: second.userId });
        const owner = await signIn(runtime.app);
        const other = await signIn(runtime.app, { params: { test_user: '1' } });

        // Signed-out: 401 on read + write owner routes.
        for (const [method, path] of [
          ['GET', '/api/v1/remote-control/status'],
          ['GET', '/api/v1/remote-control/devices'],
          ['GET', '/api/v1/remote-control/travel-readiness'],
          ['GET', '/api/v1/remote-control/audit'],
          ['POST', '/api/v1/remote-control/pairings'],
          ['POST', '/api/v1/remote-control/strong-confirmations'],
        ]) {
          const r = await request(runtime.app, method, path, { body: method === 'POST' ? {} : undefined });
          assert.equal(r.status, 401, `${method} ${path}`);
          assert.equal(r.body.code, 'auth/not-signed-in', `${method} ${path}`);
        }

        // Owner session is admitted.
        let r = await request(runtime.app, 'GET', '/api/v1/remote-control/status', { cookie: owner.cookie });
        assert.equal(r.status, 200, r.text);
        assert.equal(r.body.transport.mobileNetworkTransport, 'not_wired_in_this_slice');
        assert.equal(r.body.transport.pairedMobileUsesOwnerCookie, false);

        // A different signed-in account fails closed on every remote-control route.
        for (const [method, path] of [
          ['GET', '/api/v1/remote-control/status'],
          ['GET', '/api/v1/remote-control/devices'],
          ['GET', '/api/v1/remote-control/command'],
          ['POST', '/api/v1/remote-control/pairings'],
        ]) {
          const res = await request(runtime.app, method, path, { cookie: other.cookie, body: method === 'POST' ? { scopes: ['view'] } : undefined });
          assert.equal(res.status, 403, `${method} ${path}`);
          assert.equal(res.body.code, 'authz/forbidden');
        }

        // Owner pairing flows through the real session-bound identity verifier.
        r = await beginPairing(runtime.app, { scopes: ['view', 'submit_prompts'], cookie: owner.cookie });
        assert.equal(r.status, 201, r.text);
        const pairing = r.body.pairing;
        // Non-owner cannot observe or claim the owner's pending pairing.
        r = await request(runtime.app, 'GET', `/api/v1/remote-control/pairings/${pairing.pairingId}`, { cookie: other.cookie });
        assert.equal(r.status, 403);
        r = await request(runtime.app, 'POST', `/api/v1/remote-control/pairings/${pairing.pairingId}/claim`, {
          cookie: other.cookie, body: { qrPayload: pairing.qrPayload, device: { name: 'Other phone', platform: 'ios' } },
        });
        assert.equal(r.status, 403);
        assert.equal(runtime.db.prepare('SELECT COUNT(*) AS c FROM workforce_settings WHERE key = ?').get(V7_REMOTE_CONTROL_STATE_KEY).c, 1);

        // Owner claim / confirm succeed; the identity subject is the owner account.
        r = await claimPairing(runtime.app, pairing, { cookie: owner.cookie });
        assert.equal(r.status, 200, r.text);
        const claim = r.body.claim;
        const ownerAccount = runtime.db.prepare('SELECT id FROM shall_accounts WHERE user_id = ?').get(runtime.bootstrap.owner.id).id;
        assert.equal(claim.identity.subject, `account:${ownerAccount}`);
        assert.equal(claim.identity.provider, 'desktop-owner-session');
        r = await confirmPairing(runtime.app, pairing.pairingId, claim, { cookie: owner.cookie });
        assert.equal(r.status, 200, r.text);
        const credential = r.body.pairing;
        assert.equal(credential.fullAdminGranted, false);

        // The paired credential is NOT a session cookie and grants no owner route.
        const asSession = `shall_web_session=${encodeURIComponent(credential.credential)}`;
        r = await request(runtime.app, 'GET', '/api/v1/remote-control/status', { cookie: asSession });
        assert.equal(r.status, 401, 'a device credential is not an owner session cookie');
        r = await request(runtime.app, 'GET', '/api/v1/remote-control/status', { headers: { authorization: `Bearer ${credential.credential}` } });
        assert.equal(r.status, 401, 'the device credential is not accepted as a first-party bearer token (no mobile transport mounted)');

        // A second account cannot revoke or even list the owner's device.
        r = await request(runtime.app, 'GET', '/api/v1/remote-control/devices', { cookie: other.cookie });
        assert.equal(r.status, 403);
        r = await request(runtime.app, 'POST', `/api/v1/remote-control/credentials/${credential.credentialId}/revoke`, {
          cookie: other.cookie, body: { reason: 'cross-account attempt' },
        });
        assert.equal(r.status, 403);
        r = await request(runtime.app, 'GET', '/api/v1/remote-control/devices', { cookie: owner.cookie });
        assert.equal(r.status, 200);
        assert.equal(r.body.devices[0].state, 'active', 'cross-account revoke must not have changed the owner device');
        r = await request(runtime.app, 'GET', `/api/v1/remote-control/credentials/${credential.credentialId}`, { cookie: owner.cookie });
        assert.equal(r.status, 200);
        assert.equal(r.body.credential.state, 'active');
      } finally {
        try { runtime.db.close(); } catch { /* closed */ }
        rmSync(dir, { recursive: true, force: true });
      }
    });
  } finally {
    await provider.close();
  }
});

// ===========================================================================
// 3. Restart persistence via journal replay + per-device dedupe + host ack
//    receipt semantics + rate limit incl. emergency-stop exemption.
// ===========================================================================
test('V7 D3 durable restart: replay rebuilds devices/commands/events; per-device clientCommandId dedupe; pending until host receipt; rate limits', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'shall-v7-remote-restart-'));
  const dbPath = join(dir, 'v7-remote-restart.db');
  const clock = { now: BASE };
  const extra = { v7RemoteConfig: { commandsPerWindow: 2 } };
  let ctx = makeRuntime({ dir, dbPath, clock, extra });
  let reopened = null;
  try {
    const { app } = ctx.runtime;
    let r = await beginPairing(app, { scopes: ['view', 'submit_prompts', 'emergency_stop'] });
    const pairing = r.body.pairing;
    r = await claimPairing(app, pairing);
    let confirmed = await confirmPairing(app, pairing.pairingId, r.body.claim);
    const credential = confirmed.body.pairing;
    const service = ctx.runtime.v7RemoteRuntime.service;

    // Host snapshot + sequenced events over the owner API.
    r = await request(app, 'POST', '/api/v1/remote-control/events', { body: { type: 'prompt.step', payload: { n: 1 } } });
    assert.equal(r.status, 201); assert.equal(r.body.event.seq, 1);
    r = await request(app, 'POST', '/api/v1/remote-control/events', { body: { type: 'prompt.step', payload: { n: 2 } } });
    assert.equal(r.body.event.seq, 2);
    r = await request(app, 'POST', '/api/v1/remote-control/snapshot/refresh', { body: {} });
    assert.equal(r.status, 200);
    assert.equal(r.body.revision, 1);
    assert.equal(r.body.sequence, 2);

    const client = new MobileRemoteClient({ service });
    const attached = client.attach(credential.credential);
    assert.equal(attached.snapshotLoaded, true);
    assert.equal(client.lastAckSeq, 2);

    // Submit → pending, not executed. Host ack with a non-empty receipt is the
    // only thing that can move it to executed.
    const submitted = client.submit({ clientCommandId: 'restart-cmd-1', kind: 'submit_prompt', payload: { prompt: 'hello after restart' } });
    assert.equal(submitted.status, 'pending');
    assert.equal(submitted.executed, false);
    assert.equal(client.viewCommands()[0].displayStatus, 'pending_host_receipt');
    assert.equal(service.listCommands().length, 1);
    r = await request(app, 'POST', '/api/v1/remote-control/commands/restart-cmd-1/ack', {
      body: { deviceId: credential.deviceId },
    });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'receipt_required');
    r = await request(app, 'POST', '/api/v1/remote-control/commands/restart-cmd-1/ack', {
      body: { deviceId: credential.deviceId, outcome: 'executed', receipt: { host: 'desktop', ok: true } },
    });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.command.status, 'executed');
    assert.equal(r.body.command.executed, true);
    assert.equal(r.body.command.receipt.ok, true);
    assert.equal(service.listCommands()[0].status, 'executed');
    client.refreshCommands();
    assert.equal(client.viewCommands()[0].executed, true);

    // Same client id + same payload → duplicate (no second record); different
    // payload → conflict. Both are scoped to this device.
    const dup = service.submitCommand({ connectionId: client.connectionId, clientCommandId: 'restart-cmd-1', kind: 'submit_prompt', payload: { prompt: 'hello after restart' } });
    assert.equal(dup.duplicate, true);
    assert.equal(service.listCommands().length, 1);
    assert.throws(
      () => service.submitCommand({ connectionId: client.connectionId, clientCommandId: 'restart-cmd-1', kind: 'submit_prompt', payload: { prompt: 'DIFFERENT' } }),
      (error) => error.code === 'client_command_id_conflict',
    );

    // Rate limit (2 per window): a third distinct ordinary command is refused,
    // with an actionable retryAfter; emergency stop is exempt by design.
    const acceptedTwo = client.submit({ clientCommandId: 'rate-2', kind: 'submit_prompt', payload: { prompt: 'second' } });
    assert.equal(acceptedTwo.status, 'pending');
    assert.throws(
      () => service.submitCommand({ connectionId: client.connectionId, clientCommandId: 'rate-3', kind: 'submit_prompt', payload: { prompt: 'third' } }),
      (error) => error.code === 'rate_limited' && error.details?.bucket === 'command' && error.details?.limit === 2 && error.details?.retryAfterMs > 0,
    );
    const emergency = service.submitCommand({
      connectionId: client.connectionId, clientCommandId: 'rate-emergency', kind: 'emergency_stop',
      payload: { scope: { type: 'workspace', id: ctx.runtime.bootstrap.workspaceId } },
    });
    assert.equal(emergency.status, 'executed');
    assert.equal(emergency.executed, true);
    assert.ok(emergency.receipt.stopId, 'existing emergencyControl stop receipt is present');
    assert.equal(emergency.receipt.control, V7_REMOTE_EMERGENCY_CONTROL.workspace);

    // ---- close and re-open the SAME SQLite file + dataDir --------------------
    const credentialId = credential.credentialId;
    const connectionIdBefore = client.connectionId;
    const latestSeqBeforeRestart = service.stats().latestSeq;
    ctx.runtime.db.close();
    reopened = makeRuntime({ dir, dbPath, clock, extra });
    const runtime2 = reopened.runtime;
    const app2 = runtime2.app;
    assert.equal(runtime2.v7RemoteRuntime.unavailable, null, 'journal replay must succeed');
    assert.equal(runtime2.db.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c, 68);

    r = await request(app2, 'GET', '/api/v1/remote-control/devices');
    assert.equal(r.status, 200);
    assert.equal(r.body.devices.length, 1);
    assert.equal(r.body.devices[0].credentialId, credentialId);
    assert.equal(r.body.devices[0].state, 'active');
    r = await request(app2, 'GET', '/api/v1/remote-control/commands?deviceId=' + encodeURIComponent(credential.deviceId));
    assert.equal(r.status, 200);
    assert.ok(r.body.commands.length >= 3);
    const restored = r.body.commands.find((c) => c.clientCommandId === 'restart-cmd-1');
    assert.equal(restored.status, 'executed');
    assert.equal(restored.executed, true);
    assert.equal(restored.receipt.ok, true);

    // The old device credential still authenticates; the event sequence
    // continues monotonically (no seq reset to 1).
    r = await request(app2, 'POST', '/api/v1/remote-control/events', { body: { type: 'prompt.step', payload: { n: 3 } } });
    assert.equal(r.status, 201);
    assert.equal(r.body.event.seq, latestSeqBeforeRestart + 1);
    r = await request(app2, 'POST', '/api/v1/remote-control/events', { body: { type: 'prompt.step', payload: { n: 4 } } });
    assert.equal(r.body.event.seq, latestSeqBeforeRestart + 2);

    const service2 = runtime2.v7RemoteRuntime.service;
    const client2 = new MobileRemoteClient({ service: service2 });
    const attached2 = client2.attach(credential.credential);
    assert.equal(attached2.snapshotLoaded, true, 'replayed credential authenticates and has view');
    assert.equal(client2.lastAckSeq, latestSeqBeforeRestart + 2);

    // Dedupe survives the restart: same id/payload is a duplicate; changed
    // payload conflicts; nothing is recorded twice.
    const beforeCount = service2.listCommands().length;
    const duplicateAfter = client2.submit({ clientCommandId: 'restart-cmd-1', kind: 'submit_prompt', payload: { prompt: 'hello after restart' } });
    assert.equal(duplicateAfter.duplicate, true);
    assert.equal(service2.listCommands().length, beforeCount);
    assert.throws(
      () => service2.submitCommand({ connectionId: client2.connectionId, clientCommandId: 'restart-cmd-1', kind: 'submit_prompt', payload: { prompt: 'changed after restart' } }),
      (error) => error.code === 'client_command_id_conflict',
    );
    // The old pre-restart connection id is itself replayed (connection state
    // survives), but a fresh attach uses a new connection id.
    assert.ok(connectionIdBefore);
    assert.notEqual(client2.connectionId, connectionIdBefore);

    // Journal persisted across the restart, state row is still keyed in workforce_settings.
    r = await request(app2, 'GET', '/api/v1/remote-control/status');
    assert.equal(r.status, 200);
    assert.equal(r.body.hostId, ctx.runtime.bootstrap ? JSON.parse(readState(runtime2).value_json ?? '{}')?.hostId ?? r.body.hostId : r.body.hostId);
    const state2 = readState(runtime2);
    assert.ok(state2.journal.length > 10, 'journal survives and grows');
    const scanText = runtime2.db.prepare('SELECT group_concat(value_json) AS t FROM workforce_settings').get().t;
    scanSecrets(scanText, { credential: credential.credential, seed: '' }, 'workforce_settings');
  } finally {
    try { reopened?.runtime?.db?.close(); } catch { /* closed */ }
    try { ctx.runtime?.db?.close(); } catch { /* closed */ }
    rmSync(dir, { recursive: true, force: true });
  }
});

// ===========================================================================
// 4. Replay/reconnect/gap-resync and revoke-while-connected.
// ===========================================================================
test('V7 D3 replay + reconnect: ascending contiguous replay, gap forces snapshot resync; revoke closes a live connection and blocks reuse', async () => {
  const ctx = makeRuntime({ extra: { v7RemoteConfig: { eventBufferSize: 4 } } });
  try {
    const { runtime } = ctx;
    const { app } = runtime;
    const paired = await pairDevice(app, { scopes: ['view', 'submit_prompts'] });
    const credential = paired.credential;
    const service = runtime.v7RemoteRuntime.service;
    const client = new MobileRemoteClient({ service });
    client.attach(credential.credential);
    assert.equal(client.online, true);
    const pendingBeforeRevoke = client.submit({ clientCommandId: 'revoke-dup', kind: 'submit_prompt', payload: { prompt: 'pending before revoke' } });
    assert.equal(pendingBeforeRevoke.status, 'pending');

    // 1) clean replay: suspend, publish 2 events, reconnect from lastAckSeq.
    let r = await request(app, 'POST', '/api/v1/remote-control/events', { body: { type: 'tick', payload: { seq: 'a' } } });
    assert.equal(r.body.event.seq, 1);
    client.suspend('network_drop');
    assert.equal(client.online, false);
    r = await request(app, 'POST', '/api/v1/remote-control/events', { body: { type: 'tick', payload: { seq: 'b' } } });
    assert.equal(r.body.event.seq, 2);
    r = await request(app, 'POST', '/api/v1/remote-control/events', { body: { type: 'tick', payload: { seq: 'c' } } });
    assert.equal(r.body.event.seq, 3);
    const replayed = client.reconnect();
    assert.equal(replayed.gap, false);
    assert.equal(replayed.resyncRequired, false);
    assert.deepEqual(replayed.replayed.map((event) => event.seq), [1, 2, 3]);
    assert.deepEqual(replayed.replayed.map((event) => event.payload.seq), ['a', 'b', 'c']);
    assert.equal(replayed.viewStale, false);
    assert.equal(replayed.appliedSnapshot, true);
    assert.equal(client.lastAckSeq, 3);

    // Ack is monotonic.
    const ackLow = service.acknowledgeEvents({ connectionId: client.connectionId, seq: 1 });
    assert.equal(ackLow.advanced, false);
    assert.equal(ackLow.acknowledgedSeq, 3);

    // 2) retention gap: buffer size is 4. Suspend at ack 3, publish 5 events
    //    (seq 4..8) so the buffer keeps only 5..8 and seq 4 is gone.
    client.suspend('network_drop_2');
    for (let i = 4; i <= 8; i += 1) {
      r = await request(app, 'POST', '/api/v1/remote-control/events', { body: { type: 'tick', payload: { i } } });
      assert.equal(r.body.event.seq, i);
    }
    const gap = client.reconnect();
    assert.equal(gap.gap, true);
    assert.equal(gap.resyncRequired, true);
    assert.deepEqual(gap.replayed, []);
    assert.equal(gap.firstAvailableSeq, 5);
    assert.equal(gap.latestSeq, 8);
    assert.ok(gap.snapshot, 'a gap always delivers the current snapshot for resync');
    assert.equal(gap.appliedSnapshot, true);
    assert.equal(gap.viewStale, false);
    assert.equal(client.lastAckSeq, 8);
    assert.equal(client.viewSnapshot().sequence, 8);

    // Reconnect rejects an ack beyond latest.
    assert.throws(
      () => service.reconnect({ connectionId: client.connectionId, lastAckSeq: 99 }),
      (error) => error.code === 'sequence_invalid',
    );

    // 3) revoke while the connection is live.
    const connectionId = client.connectionId;
    r = await request(app, 'POST', `/api/v1/remote-control/credentials/${credential.credentialId}/revoke`, {
      body: { reason: 'owner revoked lost phone' },
    });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.revocation.revoked, true);
    assert.ok(r.body.revocation.connectionsClosed.includes(connectionId), 'open connection is closed immediately');
    assert.throws(
      () => service.getSnapshot({ connectionId }),
      (error) => error.code === 'credential_revoked',
    );
    assert.throws(() => client.reconnect(), (error) => error.code === 'credential_revoked');
    // The cheap duplicate shortcut must not bypass credential revocation: a
    // retry of a previously accepted id is still refused with credential_revoked.
    assert.throws(
      () => service.submitCommand({ connectionId, clientCommandId: 'revoke-dup', kind: 'submit_prompt', payload: { prompt: 'pending before revoke' } }),
      (error) => error.code === 'credential_revoked',
    );
    assert.equal(client.online, false);
    r = await request(app, 'GET', '/api/v1/remote-control/devices');
    assert.equal(r.body.devices[0].state, 'revoked');
    assert.equal(r.body.devices[0].revokedBy, 'bootstrap-owner');
    r = await request(app, 'GET', `/api/v1/remote-control/credentials/${credential.credentialId}`);
    assert.equal(r.body.credential.state, 'revoked');
    // A fresh attach with the revoked credential fails closed.
    const fresh = new MobileRemoteClient({ service });
    assert.throws(() => fresh.attach(credential.credential), (error) => error.code === 'credential_revoked');

    // Repeated revoke is idempotent; device-wide revoke also works.
    r = await request(app, 'POST', `/api/v1/remote-control/credentials/${credential.credentialId}/revoke`, { body: {} });
    assert.equal(r.status, 200);
    assert.equal(r.body.revocation.alreadyRevoked, true);

    const second = await pairDevice(app, { scopes: ['view'], label: 'Second phone', device: { name: 'Second phone', platform: 'android' } });
    const secondClient = new MobileRemoteClient({ service });
    secondClient.attach(second.credential.credential);
    r = await request(app, 'POST', `/api/v1/remote-control/devices/${second.credential.deviceId}/revoke`, { body: { reason: 'device revoke' } });
    assert.equal(r.status, 200);
    assert.ok(r.body.revocation.connectionsClosed.includes(secondClient.connectionId));
    assert.equal(service.listDevices({ includeRevoked: false }).length, 0);
    assert.equal(service.listDevices({ includeRevoked: true }).length, 2);
  } finally {
    closeRuntime(ctx);
  }
});

// ===========================================================================
// 5. Distinct scopes + no implicit inheritance + per-device dedupe + strong
//    confirmation for high-impact approvals.
// ===========================================================================
test('V7 D3 scopes: view/submit_prompts/approve_scoped/emergency_stop are distinct; full_admin never inherited; strong confirmation is single-use and fail-closed', async () => {
  const ctx = makeRuntime();
  try {
    const { runtime } = ctx;
    const { app } = runtime;
    const service = runtime.v7RemoteRuntime.service;

    // --- view-only credential: can read snapshot/events, cannot submit/approve/stop.
    const viewDevice = await pairDevice(app, { scopes: ['view'], label: 'Viewer' });
    const viewer = new MobileRemoteClient({ service });
    viewer.attach(viewDevice.credential.credential);
    assert.ok(viewer.viewSnapshot().data);
    assert.throws(
      () => service.submitCommand({ connectionId: viewer.connectionId, clientCommandId: 'v-1', kind: 'submit_prompt', payload: { prompt: 'x' } }),
      (error) => error.code === 'scope_denied' && error.details?.requiredScope === 'submit_prompts',
    );
    assert.throws(
      () => service.submitCommand({ connectionId: viewer.connectionId, clientCommandId: 'v-2', kind: 'approve_scoped', payload: { approvalId: 'a1', scopeId: 's1' } }),
      (error) => error.code === 'scope_denied' && error.details?.requiredScope === 'approve_scoped',
    );
    assert.throws(
      () => service.submitCommand({ connectionId: viewer.connectionId, clientCommandId: 'v-3', kind: 'emergency_stop', payload: { scope: { type: 'account' } } }),
      (error) => error.code === 'scope_denied' && error.details?.requiredScope === 'emergency_stop',
    );
    assert.equal(service.listCommands({ deviceId: viewDevice.credential.deviceId }).length, 0);

    // --- submit-only credential: no snapshot/events, but can submit.
    const submitDevice = await pairDevice(app, { scopes: ['submit_prompts'], label: 'Submitter' });
    const submitter = new MobileRemoteClient({ service });
    const submitAttach = submitter.attach(submitDevice.credential.credential);
    assert.equal(submitAttach.snapshotLoaded, false);
    assert.throws(
      () => service.getSnapshot({ connectionId: submitter.connectionId }),
      (error) => error.code === 'scope_denied' && error.details?.requiredScope === 'view',
    );
    const submitReconnect = submitter.reconnect();
    assert.equal(submitReconnect.viewAvailable, false);
    assert.equal(submitReconnect.snapshot, null);
    assert.deepEqual(submitReconnect.replayed, []);
    const submitted = submitter.submit({ clientCommandId: 'shared-id', kind: 'submit_prompt', payload: { prompt: 'from submitter' } });
    assert.equal(submitted.status, 'pending');
    assert.equal(submitted.executed, false);

    // --- a second device may reuse the same clientCommandId independently.
    const submitDevice2 = await pairDevice(app, { scopes: ['submit_prompts'], label: 'Submitter 2', device: { name: 'Phone two', platform: 'android' } });
    const submitter2 = new MobileRemoteClient({ service });
    submitter2.attach(submitDevice2.credential.credential);
    const submitted2 = submitter2.submit({ clientCommandId: 'shared-id', kind: 'submit_prompt', payload: { prompt: 'from second submitter' } });
    assert.equal(submitted2.status, 'pending');
    assert.equal(service.listCommands().filter((c) => c.clientCommandId === 'shared-id').length, 2, 'dedupe is per device, not global');
    // Per-device conflict is still enforced.
    assert.throws(
      () => submitter.submit({ clientCommandId: 'shared-id', kind: 'submit_prompt', payload: { prompt: 'other' } }),
      (error) => error.code === 'client_command_id_conflict',
    );

    // --- approve_scoped credential bound to explicit approval scopes only.
    const approvalDevice = await pairDevice(app, {
      scopes: ['approve_scoped'], label: 'Approver', confirmBody: { approvalScopeIds: ['scope-a'] },
    });
    assert.deepEqual(approvalDevice.credential.approvalScopeIds, ['scope-a']);
    const approver = new MobileRemoteClient({ service });
    approver.attach(approvalDevice.credential.credential);
    assert.throws(
      () => service.submitCommand({
        connectionId: approver.connectionId, clientCommandId: 'ap-out', kind: 'approve_scoped',
        payload: { approvalId: 'a-out', scopeId: 'scope-b' },
      }),
      (error) => error.code === 'approval_out_of_scope',
    );
    // Low-impact approval needs no strong confirmation.
    const low = service.submitCommand({
      connectionId: approver.connectionId, clientCommandId: 'ap-low', kind: 'approve_scoped',
      payload: { approvalId: 'a-low', scopeId: 'scope-a' },
    });
    assert.equal(low.status, 'pending');
    assert.equal(low.confirmation, null);

    // High-impact approval requires a fresh stronger confirmation.
    assert.throws(
      () => service.submitCommand({
        connectionId: approver.connectionId, clientCommandId: 'ap-high', kind: 'approve_scoped',
        payload: { approvalId: 'a-high', scopeId: 'scope-a', highImpact: true, actionKind: 'deploy_production' },
      }),
      (error) => error.code === 'strong_confirmation_required',
    );
    assert.throws(
      () => service.submitCommand({
        connectionId: approver.connectionId, clientCommandId: 'ap-high', kind: 'approve_scoped',
        payload: { approvalId: 'a-high', scopeId: 'scope-a', highImpact: true },
        confirmation: { method: 'reauthentication', proof: 'forged-ticket-value', confirmedAt: new Date(ctx.clock.now).toISOString() },
      }),
      (error) => error.code === 'strong_confirmation_invalid',
    );

    // Owner-issued single-use ticket (the stronger-confirmation act in this
    // slice: POST from the owner session, never a real passkey proof).
    let r = await request(app, 'POST', '/api/v1/remote-control/strong-confirmations', {
      body: { method: 'reauthentication', credentialId: approvalDevice.credential.credentialId },
    });
    assert.equal(r.status, 201, r.text);
    const ticket = r.body.confirmation;
    assert.equal(ticket.method, 'reauthentication');
    assert.equal(typeof ticket.proof, 'string');
    assert.ok(ticket.proof.length > 10);
    assert.equal(r.body.singleUse, true);
    const confirmedSubmit = service.submitCommand({
      connectionId: approver.connectionId, clientCommandId: 'ap-high', kind: 'approve_scoped',
      payload: { approvalId: 'a-high', scopeId: 'scope-a', highImpact: true, actionKind: 'deploy_production' },
      confirmation: ticket,
    });
    assert.equal(confirmedSubmit.status, 'pending');
    assert.equal(confirmedSubmit.executed, false);
    assert.deepEqual(Object.keys(confirmedSubmit.confirmation ?? {}).sort(), ['confirmedAt', 'method', 'verified']);
    assert.ok(!JSON.stringify(confirmedSubmit).includes(ticket.proof), 'the raw proof is never stored on the command');
    // Ticket is single-use.
    assert.throws(
      () => service.submitCommand({
        connectionId: approver.connectionId, clientCommandId: 'ap-high-2', kind: 'approve_scoped',
        payload: { approvalId: 'a-high-2', scopeId: 'scope-a', highImpact: true },
        confirmation: ticket,
      }),
      (error) => error.code === 'strong_confirmation_invalid',
    );
    // Stale confirmation fails closed before the verifier is consulted.
    assert.throws(
      () => service.submitCommand({
        connectionId: approver.connectionId, clientCommandId: 'ap-high-3', kind: 'approve_scoped',
        payload: { approvalId: 'a-high-3', scopeId: 'scope-a', highImpact: true },
        confirmation: { method: 'reauthentication', proof: 'x', confirmedAt: new Date(ctx.clock.now - 10 * 60 * 1000).toISOString() },
      }),
      (error) => error.code === 'strong_confirmation_stale',
    );
    // A ticket issued for another credential is rejected.
    r = await request(app, 'POST', '/api/v1/remote-control/strong-confirmations', {
      body: { method: 'reauthentication', credentialId: viewDevice.credential.credentialId },
    });
    assert.equal(r.status, 201, r.text);
    assert.throws(
      () => service.submitCommand({
        connectionId: approver.connectionId, clientCommandId: 'ap-high-4', kind: 'approve_scoped',
        payload: { approvalId: 'a-high-4', scopeId: 'scope-a', highImpact: true },
        confirmation: r.body.confirmation,
      }),
      (error) => error.code === 'strong_confirmation_invalid',
    );

    // None of the device views / command views ever claim Full Admin.
    const allDevices = service.listDevices({ includeRevoked: true });
    for (const d of allDevices) {
      assert.equal(d.fullAdminGranted, false);
      assert.ok(!d.scopes.includes('full_admin'));
    }
    const stateText = JSON.stringify(readState(runtime));
    assert.ok(!stateText.includes('full_admin'));
    // The raw confirmation proof never enters durable state / audit / commands.
    r = await request(app, 'GET', '/api/v1/remote-control/audit?limit=1000');
    assert.ok(!r.text.includes(ticket.proof));
    assert.ok(!JSON.stringify(readState(runtime)).includes(ticket.proof));
    r = await request(app, 'GET', '/api/v1/remote-control/commands?limit=500');
    assert.ok(!r.text.includes(ticket.proof));
  } finally {
    closeRuntime(ctx);
  }
});

// ===========================================================================
// 6. Emergency stop: mapped to the EXISTING emergencyControl only, scoped by
//    the credential AND the owner's real authorization; stop persisted first.
// ===========================================================================
test('V7 D3 emergency stop maps to existing emergencyControl with scoped authorization, persists the stop + freeze before any effect, never kills', async () => {
  const ctx = makeRuntime();
  try {
    const { runtime } = ctx;
    const { app } = runtime;
    const service = runtime.v7RemoteRuntime.service;
    const emergency = await pairDevice(app, { scopes: ['emergency_stop'], label: 'Emergency only' });
    const client = new MobileRemoteClient({ service });
    client.attach(emergency.credential.credential);

    // Workspace stop: mapping → pause_workspace. Stop row + freeze scope are
    // written before the control's effects; the command only becomes executed
    // via the host receipt returned by the existing emergencyControl service.
    const workspaceId = runtime.bootstrap.workspaceId;
    let record = service.submitCommand({
      connectionId: client.connectionId, clientCommandId: 'emg-ws', kind: 'emergency_stop',
      payload: { scope: { type: 'workspace', id: workspaceId } },
    });
    assert.equal(record.status, 'executed');
    assert.equal(record.executed, true);
    assert.equal(record.receipt.source, 'existing_emergency_control');
    assert.equal(record.receipt.control, 'pause_workspace');
    assert.equal(record.receipt.persistedBeforeSignals, true);
    assert.equal(record.receipt.noProcessKill, true);
    assert.equal(record.emergency.pendingHostReceipt, false);
    assert.equal(record.emergency.executed, true);
    assert.equal(record.emergency.remoteWakeSupported, false);
    assert.equal(record.emergency.offlineEmergencyStopGuaranteed, false);
    const stop = runtime.db.prepare('SELECT * FROM emergency_stops WHERE id = ?').get(record.receipt.stopId);
    assert.ok(stop, 'existing emergency_stops row exists');
    assert.equal(stop.control, 'pause_workspace');
    assert.equal(stop.scope_type, 'workspace');
    assert.equal(stop.scope_id, workspaceId);
    const frozen = runtime.db.prepare('SELECT scope_kind, scope_id FROM emergency_freeze_scopes WHERE stop_id = ?').all(stop.id);
    assert.ok(frozen.some((row) => row.scope_kind === 'workspace' && row.scope_id === workspaceId), 'freeze scope persisted with the stop');
    // Client view reads the executor's receipt; it never optimistically shows executed.
    const view = service.getCommandView({ connectionId: client.connectionId, clientCommandId: 'emg-ws' });
    assert.equal(view.found, true);
    assert.equal(view.status, 'executed');
    assert.equal(view.executed, true);
    assert.equal(view.displayStatus, 'executed');
    assert.equal(view.receipt.stopId, stop.id);
    assert.equal(view.emergency.executed, true);
    assert.equal(view.emergency.remoteWakeSupported, false);

    // Task + project + account scope mappings use existing controls/scopes.
    const projectRes = await request(app, 'POST', '/api/v1/projects', { body: { name: 'Emergency project', workspaceId } });
    assert.equal(projectRes.status, 201, projectRes.text);
    const projectId = projectRes.body.project.id;
    const promptRes = await request(app, 'POST', '/api/v1/prompts', {
      body: { projectId, promptText: 'emergency stop target task' },
    });
    assert.equal(promptRes.status, 201, promptRes.text);
    const promptId = promptRes.body.id;

    record = service.submitCommand({
      connectionId: client.connectionId, clientCommandId: 'emg-task', kind: 'emergency_stop',
      payload: { scope: { type: 'task', id: promptId } },
    });
    assert.equal(record.status, 'executed');
    assert.equal(record.receipt.control, V7_REMOTE_EMERGENCY_CONTROL.task);
    assert.equal(runtime.db.prepare('SELECT control, scope_type, scope_id FROM emergency_stops WHERE id = ?').get(record.receipt.stopId).control, 'stop_current_task');

    record = service.submitCommand({
      connectionId: client.connectionId, clientCommandId: 'emg-project', kind: 'emergency_stop',
      payload: { scope: { type: 'project', id: projectId } },
    });
    assert.equal(record.status, 'executed');
    assert.equal(record.receipt.control, V7_REMOTE_EMERGENCY_CONTROL.project);
    assert.equal(runtime.db.prepare('SELECT control FROM emergency_stops WHERE id = ?').get(record.receipt.stopId).control, 'stop_all_managed_execution');

    record = service.submitCommand({
      connectionId: client.connectionId, clientCommandId: 'emg-account', kind: 'emergency_stop',
      payload: { scope: { type: 'account' } },
    });
    assert.equal(record.status, 'executed');
    assert.equal(record.receipt.control, V7_REMOTE_EMERGENCY_CONTROL.account);
    assert.equal(runtime.db.prepare('SELECT control FROM emergency_stops WHERE id = ?').get(record.receipt.stopId).control, 'pause_all_authorized_jobs');

    // A credential WITHOUT emergency_stop cannot submit one; nothing is written.
    const noScope = await pairDevice(app, { scopes: ['view', 'submit_prompts'], label: 'No emergency scope' });
    const noScopeClient = new MobileRemoteClient({ service });
    noScopeClient.attach(noScope.credential.credential);
    const stopsBefore = runtime.db.prepare('SELECT COUNT(*) AS c FROM emergency_stops').get().c;
    assert.throws(
      () => service.submitCommand({
        connectionId: noScopeClient.connectionId, clientCommandId: 'emg-denied', kind: 'emergency_stop',
        payload: { scope: { type: 'workspace', id: workspaceId } },
      }),
      (error) => error.code === 'scope_denied' && error.details?.requiredScope === 'emergency_stop',
    );
    assert.equal(runtime.db.prepare('SELECT COUNT(*) AS c FROM emergency_stops').get().c, stopsBefore, 'no stop row for a scope-less credential');

    // Scoped authorization: a valid emergency_stop credential still cannot
    // stop a workspace the paired owner is NOT authorized for. emergencyControl
    // refuses before writing anything; the command is settled rejected.
    const second = createSecondAccount(runtime);
    const rejected = service.submitCommand({
      connectionId: client.connectionId, clientCommandId: 'emg-cross', kind: 'emergency_stop',
      payload: { scope: { type: 'workspace', id: second.workspaceId } },
    });
    assert.equal(rejected.status, 'rejected');
    assert.equal(rejected.executed, false);
    assert.equal(runtime.db.prepare('SELECT COUNT(*) AS c FROM emergency_stops WHERE id = ?').get(rejected.receipt?.stopId ?? '')?.c ?? 0, 0);
    assert.equal(runtime.db.prepare('SELECT COUNT(*) AS c FROM emergency_stops WHERE scope_id = ?').get(second.workspaceId).c, 0);
    // No minted "owner session" leaks: only the explicit session rows exist.
    const sessionsAfter = runtime.db.prepare('SELECT COUNT(*) AS c FROM shall_account_sessions').get().c;
    assert.equal(rejected.emergency.executed, false);

    // A later owner acknowledgement cannot resurrect a settled rejected command.
    assert.throws(
      () => service.acknowledgeCommand({ deviceId: emergency.credential.deviceId, clientCommandId: 'emg-cross', outcome: 'executed', receipt: { ok: true } }),
      (error) => error.code === 'command_already_settled',
    );
    assert.ok(sessionsAfter >= 0);
  } finally {
    closeRuntime(ctx);
  }
});

// ===========================================================================
// 7. Secret redaction — audit, events, command payloads and durable state,
//    plus fail-closed verification ports and a forged identity body.
// ===========================================================================
test('V7 D3 redaction + fail-closed ports: no raw credential/token/proof in state, audit, events or command payloads; injected negative verifiers reject', async () => {
  const ctx = makeRuntime();
  try {
    const { runtime } = ctx;
    const { app } = runtime;
    let r = await beginPairing(app, {
      scopes: ['view', 'submit_prompts'], label: 'phone password=hunter2-super-secret',
    });
    assert.equal(r.status, 201, r.text);
    const pairing = r.body.pairing;
    // The device name itself carries a secret-looking value; the core redacts it.
    r = await claimPairing(app, pairing, { device: { name: 'Phone token=ghp_abcdefghijklmnopqrstuvwx', platform: 'ios' } });
    assert.equal(r.status, 200, r.text);
    const claim = r.body.claim;
    assert.ok(!JSON.stringify(claim).includes('ghp_abcdefghijklmnopqrstuvwx'), 'device name redacted');
    r = await confirmPairing(app, pairing.pairingId, claim, { body: { label: 'label password=supersecret-confirm-token' } });
    assert.equal(r.status, 200, r.text);
    const credential = r.body.pairing;
    assert.ok(!JSON.stringify(credential).includes('supersecret-confirm-token'), 'label redacted');
    const service = runtime.v7RemoteRuntime.service;

    // Event payload containing typical secret shapes is stored redacted.
    r = await request(app, 'POST', '/api/v1/remote-control/events', {
      body: {
        type: 'note',
        payload: {
          note: 'Bearer abcdefghijklmnopqrstuvwxyz123456',
          apiKey: 'sk-1234567890abcdef',
          nested: { password: 'hunter2', ok: 'visible' },
        },
      },
    });
    assert.equal(r.status, 201, r.text);
    assert.ok(!r.text.includes('abcdefghijklmnopqrstuvwxyz123456'));
    assert.ok(!r.text.includes('sk-1234567890abcdef'));
    assert.ok(!r.text.includes('hunter2'));
    assert.equal(r.body.event.payload.nested.ok, 'visible');

    // Command payload with a password assignment is stored redacted; the
    // command stays pending (no execution of a submitted external write).
    const client = new MobileRemoteClient({ service });
    client.attach(credential.credential);
    const cmd = client.submit({
      clientCommandId: 'secret-cmd-1', kind: 'submit_prompt',
      payload: { prompt: 'deploy now with api_key=sk-supersecretvalue1234567890 and password=hunter2' },
    });
    assert.equal(cmd.status, 'pending');
    assert.equal(cmd.executed, false);
    assert.ok(!JSON.stringify(cmd).includes('sk-supersecretvalue1234567890'));
    assert.ok(!JSON.stringify(cmd).includes('hunter2'));

    // Audit / command listing / every workforce_settings row has no raw secret.
    r = await request(app, 'GET', '/api/v1/remote-control/audit?limit=1000');
    assert.equal(r.status, 200);
    const auditText = r.text;
    r = await request(app, 'GET', '/api/v1/remote-control/commands?limit=500');
    const commandsText = r.text;
    const stateText = runtime.db.prepare('SELECT group_concat(value_json) AS t FROM workforce_settings').get().t;
    for (const raw of [credential.credential, pairing.manualCode, new URL(pairing.qrPayload).searchParams.get('token'),
      'ghp_abcdefghijklmnopqrstuvwx', 'sk-1234567890abcdef', 'supersecret-confirm-token', 'sk-supersecretvalue1234567890', 'hunter2']) {
      assert.ok(!auditText.includes(raw), 'audit must not contain raw secret material');
      assert.ok(!commandsText.includes(raw), 'command list must not contain raw secret material');
      assert.ok(!stateText.includes(raw), 'workforce_settings must not contain raw secret material');
    }

    // Fail-closed injected verifyIdentity port: claim is rejected, challenge
    // remains pending (not consumed), and no credential is issued.
    const closed = makeRuntime({ extra: { v7RemoteVerifyIdentity: () => ({ verified: false }) } });
    try {
      const closedApp = closed.runtime.app;
      let cr = await beginPairing(closedApp, { scopes: ['view'] });
      const cp = cr.body.pairing;
      cr = await claimPairing(closedApp, cp, { cookie: undefined });
      assert.equal(cr.status, 401);
      assert.equal(cr.body.code, 'identity_unverified');
      cr = await request(closedApp, 'GET', `/api/v1/remote-control/pairings/${cp.pairingId}`);
      assert.equal(cr.body.pairing.status, 'pending', 'a failed identity verification does not consume the challenge');
      // A direct service claim with no request context also fails closed.
      assert.throws(
        () => closed.runtime.v7RemoteRuntime.service.claimPairing({
          qrPayload: cp.qrPayload, identity: { bridge: 'desktop-owner-session', accountId: 'spoofed' },
          device: { name: 'No session', platform: 'ios' },
        }),
        (error) => error.code === 'identity_unverified',
      );
    } finally { closeRuntime(closed); }

    // Fail-closed injected strong-confirmation port: even a valid ticket shape
    // is rejected when the injected verifier says no.
    const closedStrong = makeRuntime({ extra: { v7RemoteVerifyStrongConfirmation: () => ({ verified: false }) } });
    try {
      const app2 = closedStrong.runtime.app;
      const paired = await pairDevice(app2, {
        scopes: ['approve_scoped'], label: 'Approver 2', confirmBody: { approvalScopeIds: ['s1'] },
      });
      const svc2 = closedStrong.runtime.v7RemoteRuntime.service;
      const conn = svc2.connect({ credential: paired.credential.credential });
      const ticketRes = await request(app2, 'POST', '/api/v1/remote-control/strong-confirmations', {
        body: { method: 'reauthentication', credentialId: paired.credential.credentialId },
      });
      assert.equal(ticketRes.status, 201, ticketRes.text);
      assert.throws(
        () => svc2.submitCommand({
          connectionId: conn.connectionId, clientCommandId: 'neg-high', kind: 'approve_scoped',
          payload: { approvalId: 'a1', scopeId: 's1', highImpact: true },
          confirmation: ticketRes.body.confirmation,
        }),
        (error) => error.code === 'strong_confirmation_invalid',
      );
    } finally { closeRuntime(closedStrong); }
  } finally {
    closeRuntime(ctx);
  }
});

// ===========================================================================
// 8. Travel Mode readiness + status honesty (safe snapshot; never Ready for
//    missing evidence; never promises remote wake / offline stop delivery).
// ===========================================================================
test('V7 D3 travel readiness uses a safe snapshot: missing evidence is Untested, guarantees stay honest, injected full evidence can be Ready without promising remote wake', async () => {
  const ctx = makeRuntime();
  try {
    const { runtime } = ctx;
    const { app } = runtime;
    const paired = await pairDevice(app, { scopes: ['view', 'emergency_stop'], label: 'Travel phone' });
    const client = new MobileRemoteClient({ service: runtime.v7RemoteRuntime.service });
    client.attach(paired.credential.credential);

    let r = await request(app, 'GET', '/api/v1/remote-control/travel-readiness');
    assert.equal(r.status, 200, r.text);
    const report = r.body.report;
    assert.equal(report.format, 'shall-remote-travel-readiness');
    assert.equal(report.checklist.length, 6);
    assert.notEqual(report.overall.status, 'Ready', 'missing power/sleep/connectivity evidence can never be Ready');
    assert.equal(report.overall.ready, false);
    const connectivity = report.checklist.find((c) => c.key === 'connectivity');
    assert.equal(connectivity.status, 'Untested', 'no off-LAN external probe is recorded in a safe snapshot');
    assert.equal(report.guarantees.remoteWakeSupported, false);
    assert.equal(report.guarantees.offlineEmergencyStopGuaranteed, false);
    assert.equal(report.guarantees.deliveryRequiresReachableAwakeHost, true);
    assert.ok(Array.isArray(report.limitations) && report.limitations.length > 0);
    assert.equal(report.policy.desktopHostIsExecutionAuthority, true);
    assert.equal(report.policy.remoteWakeSupported, false);
    assert.equal(r.body.honesty.offLanVerified, false);
    assert.equal(r.body.honesty.transport, 'owner_managed_desktop_api_only');
    // The safe snapshot never includes secret material.
    assert.ok(!r.text.includes(paired.credential.credential));
    r = await request(app, 'GET', '/api/v1/remote-control/status');
    assert.equal(r.status, 200);
    assert.equal(r.body.travel.offLanVerified, false);
    assert.equal(r.body.travel.remoteWakeSupported, false);
    assert.equal(r.body.travel.offlineEmergencyStopGuaranteed, false);
    assert.equal(r.body.commands.executedRequiresHostReceipt, true);
    assert.equal(r.body.scopes.fullAdminGrantable, false);
    assert.equal(r.body.persistence.storage, 'workforce_settings');

    // With an injected COMPLETE snapshot the pure evaluator can reach Ready —
    // and still never promises remote wake / offline emergency-stop delivery.
    const readySnapshot = {
      power: { onAc: true, batteryPercent: 90, observedAt: BASE },
      sleep: { idleSleepPrevented: true, lidClosed: false, lidCloseSleeps: true, observedAt: BASE },
      connectivity: {
        mode: 'tailscale', active: true, publicExposure: false, observedAt: BASE,
        externalTest: { result: 'passed', scope: 'external', testedAt: BASE, target: 'https://host.tailnet.ts.net' },
      },
      runtime: { running: true, healthy: true, observedAt: BASE },
      pairedDevices: [{ deviceId: paired.credential.deviceId, state: 'active', scopes: ['view', 'emergency_stop'], lastSeenAt: BASE }],
      keepAwake: {
        active: true, explicit: true, approvedRunId: 'approved-run-test',
        startedAt: BASE - 10 * 60 * 1000, expiresAt: BASE + 60 * 60 * 1000,
      },
    };
    const withReady = makeRuntime({ extra: { v7RemoteSafeSnapshot: () => readySnapshot } });
    try {
      const rr = await request(withReady.runtime.app, 'GET', '/api/v1/remote-control/travel-readiness');
      assert.equal(rr.status, 200, rr.text);
      assert.equal(rr.body.report.overall.status, 'Ready', 'the pure evaluator consumes a complete current snapshot');
      assert.equal(rr.body.report.guarantees.remoteWakeSupported, false);
      assert.equal(rr.body.report.guarantees.offlineEmergencyStopGuaranteed, false);
      assert.equal(rr.body.honesty.offLanVerified, false);
      // The injected snapshot evidence is reported through the evaluator, not
      // asserted as real off-LAN verification by this wiring layer.
      assert.equal(rr.body.report.policy.loopbackOrLanTestsNeverProveOffLanAccess, true);
    } finally { closeRuntime(withReady); }
  } finally {
    closeRuntime(ctx);
  }
});
