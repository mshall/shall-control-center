// V6.4 A04 — legacy-owner → verified Google identity migration HTTP routes.
//
// Real createApp() + real routes + the loopback test IdP only (imported HERE,
// never by runtime/release code) + a temp SQLite file (real migrations). No
// real Google claim is made, and no real Google endpoint is contacted.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import vm from 'node:vm';
import * as routeModel from '../src/experienceRoute.js';
import { createApp } from '../src/app.js';
import { AccountMigrationService, hashAccountToken } from '../../../packages/shall-product/src/accountMigration.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';

const CLIENT_ID = '1234567890-w108test.apps.googleusercontent.com';
const CLIENT_SECRET = 'w108-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43108/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const ORIGIN = 'http://localhost';

const OWNER_USER = Object.freeze({
  sub: 'google-sub-owner-1080', email: 'w108-owner@example.invalid', email_verified: true,
  name: 'Owner OneZeroEight', picture: 'https://example.invalid/w108-owner.png',
});
const OTHER_USER = Object.freeze({
  sub: 'google-sub-other-1081', email: 'w108-other@example.invalid', email_verified: true,
  name: 'Other OneZeroEight', picture: 'https://example.invalid/w108-other.png',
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

function googleEnv(provider) {
  return {
    SHALL_GOOGLE_CLIENT_ID: provider.clientId,
    SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
    SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI,
  };
}

async function startIdp(options = {}) {
  const previous = process.env.SHALL_TEST_ONLY_IDP;
  process.env.SHALL_TEST_ONLY_IDP = '1';
  try {
    return await startLoopbackTestIdentityProvider({
      clientId: CLIENT_ID, redirectUri: REDIRECT_URI, clientSecret: CLIENT_SECRET,
      users: [OWNER_USER, OTHER_USER], issuer: ISSUER, ...options,
    });
  } finally {
    if (previous === undefined) delete process.env.SHALL_TEST_ONLY_IDP;
    else process.env.SHALL_TEST_ONLY_IDP = previous;
  }
}

// Configured, loopback-IdP-gated runtime on a TEMP SQLite file + temp dataDir
// (real migrations 0001..0062; isolated so the loopback gate is enabled).
async function withRuntime(provider, run, extraOptions = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w108-migration-'));
  const dbPath = join(dir, 'runtime.db');
  try {
    return await withAuthEnv({ ...googleEnv(provider), SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1' }, async () => {
      const runtime = createApp({ dbPath, dataDir: dir, autoStartScheduler: false, authTestIdp: provider, ...extraOptions });
      try {
        await run(runtime, { dir, dbPath });
      } finally { runtime.db.close(); }
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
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

function postJson(app, path, body, headers = {}) {
  return app.request(`${ORIGIN}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body ?? {}),
  });
}

// Same-origin Origin + JSON as a real v3 browser sends for these calls.
function migrationPost(app, path, body, { cookie, origin = ORIGIN, headers = {} } = {}) {
  return postJson(app, path, body, {
    ...(origin ? { origin } : {}),
    // Hono's app.request() does not synthesize a Host header from the URL;
    // a real browser request always carries one. Supply it for same-origin.
    ...(origin ? { host: 'localhost' } : {}),
    ...(cookie ? { cookie } : {}),
    ...headers,
  });
}

function getWithCookie(app, path, cookie) {
  return app.request(`${ORIGIN}${path}`, cookie ? { headers: { cookie } } : undefined);
}

function allTableRows(db) {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all();
  const out = {};
  for (const { name } of tables) {
    try { out[name] = db.prepare(`SELECT * FROM "${String(name).replace(/"/g, '""')}"`).all(); }
    catch { /* virtual/shadow table shape not needed for the plaintext scan */ }
  }
  return out;
}
function snapshot(db) { return JSON.stringify(allTableRows(db)); }

// Legacy tables that migration must NEVER rewrite.
const LEGACY_TABLES = ['users', 'org_members', 'organizations', 'workspaces', 'projects'];
function legacySnapshot(db) {
  const out = {};
  for (const table of LEGACY_TABLES) out[table] = db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all();
  return JSON.stringify(out);
}

async function ownerLinkAttempt(app, { cookie, testUser } = {}) {
  const startRes = await postJson(app, '/api/v1/auth/google/start', { returnTo: '/v3', intent: 'owner_link' }, cookie ? { cookie } : {});
  assert.equal(startRes.status, 200, `owner_link start failed: ${await startRes.clone().text()}`);
  const started = await startRes.json();
  assert.equal(started.intent, 'owner_link');
  const binding = setCookieInfo(startRes, 'shall_auth_binding');
  assert.ok(binding, 'owner_link start must set the attempt binding cookie');
  const url = new URL(started.authorizationUrl);
  if (testUser !== undefined) url.searchParams.set('test_user', String(testUser));
  const authRes = await fetch(url, { redirect: 'manual' });
  assert.equal(authRes.status, 302, `test IdP authorize status ${authRes.status}`);
  const callbackUrl = new URL(authRes.headers.get('location'));
  const callbackRes = await app.request(
    `${ORIGIN}${callbackUrl.pathname}${callbackUrl.search}`,
    { headers: { cookie: `shall_auth_binding=${binding.value}` } },
  );
  return { startRes, started, binding, callbackUrl, callbackRes };
}

async function verifyOwnerIdentity(app, opts = {}) {
  const attempt = await ownerLinkAttempt(app, opts);
  assert.equal(attempt.callbackRes.status, 302, `owner_link callback failed: ${await attempt.callbackRes.clone().text()}`);
  assert.equal(attempt.callbackRes.headers.get('location'), '/v3?accountMigration=verified');
  const ticket = setCookieInfo(attempt.callbackRes, 'shall_migration_ticket');
  assert.ok(ticket, 'owner_link callback must set the migration ticket cookie');
  assert.equal(setCookieInfo(attempt.callbackRes, 'shall_web_session'), null, 'a migration verification must never mint a session');
  return { ...attempt, ticket, ticketCookie: `shall_migration_ticket=${ticket.value}` };
}

async function signIn(app, { testUser, cookie } = {}) {
  const startRes = await postJson(app, '/api/v1/auth/google/start', { returnTo: '/v3' }, cookie ? { cookie } : {});
  assert.equal(startRes.status, 200, `sign-in start failed: ${await startRes.clone().text()}`);
  const started = await startRes.json();
  const binding = setCookieInfo(startRes, 'shall_auth_binding');
  const url = new URL(started.authorizationUrl);
  if (testUser !== undefined) url.searchParams.set('test_user', String(testUser));
  const authRes = await fetch(url, { redirect: 'manual' });
  const callbackUrl = new URL(authRes.headers.get('location'));
  const callbackRes = await app.request(
    `${ORIGIN}${callbackUrl.pathname}${callbackUrl.search}`,
    { headers: { cookie: `shall_auth_binding=${binding.value}` } },
  );
  assert.equal(callbackRes.status, 302, `sign-in callback failed: ${await callbackRes.clone().text()}`);
  const session = setCookieInfo(callbackRes, 'shall_web_session');
  assert.ok(session, 'a normal Google sign-in must set the session cookie');
  return { callbackRes, session, cookie: `shall_web_session=${session.value}` };
}

// A direct service link for a DIFFERENT legacy owner (setup for collision /
// non-owner checks only — the HTTP flow under test always targets bootstrap).
async function linkOwnersService(runtime, { ownerUserId, subject, key }) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w108-test-setup-verifier',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  return service.linkLegacyOwner({
    ownerUserId, issuer: ISSUER, subject, idempotencyKey: key, proofToken: proof.token,
    confirmation: { type: 'w108-test-setup-verifier' },
  });
}

function createSecondOwner(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const org = runtime.db.prepare('SELECT id FROM organizations WHERE tenant_id = ? ORDER BY created_at ASC LIMIT 1').get(owner.tenant_id);
  const userId = 'u_w108_other_owner';
  const now = new Date().toISOString();
  runtime.db.prepare(`INSERT INTO users (id, tenant_id, email, display_name, role, status, created_at)
    VALUES (?,?,?,?,?,?,?)`)
    .run(userId, owner.tenant_id, 'w108-other-owner@example.invalid', 'Other Legacy Owner', 'org_owner', 'active', now);
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
    .run(org.id, userId, 'org_owner');
  return userId;
}

// ---------------------------------------------------------------------------
// 1. Preview dry run — counts + warnings + idempotence, ZERO writes
// ---------------------------------------------------------------------------
test('V6.4 owner migration: preview is a zero-write dry run with counts, warnings and idempotence', async () => {
  const provider = await startIdp();
  try {
    await withRuntime(provider, async (runtime) => {
      const before = snapshot(runtime.db);
      const res = await postJson(runtime.app, '/api/v1/auth/migration/preview', { idempotencyKey: 'w108-preview-0001' });
      assert.equal(res.status, 200);
      assert.match(res.headers.get('cache-control') ?? '', /no-store/);
      const body = await res.json();
      assert.equal(body.dryRun, true);
      assert.equal(body.writes, false);
      assert.equal(body.step, 'verify-google');
      assert.equal(body.verifiedIdentity, null);
      assert.equal(body.eligible, false);
      assert.ok(body.inventory.total >= 1, 'the bootstrap owner has legacy data');
      assert.equal(typeof body.inventory.counts.projects, 'number');
      assert.equal(body.inventory.counts.projects, body.inventory.groups.tenancy.projects);
      assert.equal(Object.values(body.inventory.counts).reduce((a, b) => a + b, 0), body.inventory.total);
      assert.match(body.inventory.fingerprint, /^[0-9a-f]{64}$/);
      assert.ok(body.warnings.some((w) => w.code === 'identity/verification-required'));
      assert.deepEqual(body.blockers, []);
      assert.equal(body.idempotency.provided, true);
      assert.equal(body.idempotency.outcome, 'unknown');
      assert.deepEqual(body.requirements, ['local-owner-proof-token', 'verified-identity-confirmation']);
      assert.equal(snapshot(runtime.db), before, 'preview must not write any row (no account/identity/proof/claim/audit)');
      // No normalized account / claim / proof rows appear from the dry run.
      assert.equal(runtime.db.prepare('SELECT COUNT(*) AS n FROM shall_account_migration_claims').get().n, 0);
      assert.equal(runtime.db.prepare('SELECT COUNT(*) AS n FROM shall_account_owner_proofs').get().n, 0);

      // Request hardening: JSON content type only; an invalid idempotencyKey is rejected.
      const plain = await runtime.app.request(`${ORIGIN}/api/v1/auth/migration/preview`, {
        method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{}',
      });
      assert.equal(plain.status, 415);
      assert.equal((await plain.json()).code, 'migration/json-required');
      const badKey = await postJson(runtime.app, '/api/v1/auth/migration/preview', { idempotencyKey: 42 });
      assert.equal(badKey.status, 400);
      assert.equal((await badKey.json()).field, 'idempotencyKey');
      assert.equal(snapshot(runtime.db), before, 'rejected previews still write nothing');
    });
  } finally { await provider.close(); }
});

// ---------------------------------------------------------------------------
// 2. Full flow: verify → preview → proof → confirm/link → sign-in
// ---------------------------------------------------------------------------
test('V6.4 owner migration: loopback-verified owner identity, owner proof, explicit confirm and idempotent link', async () => {
  const provider = await startIdp();
  try {
    await withRuntime(provider, async (runtime) => {
      const ownerId = runtime.bootstrap.owner.id;
      const legacyBefore = legacySnapshot(runtime.db);

      const verified = await verifyOwnerIdentity(runtime.app);
      assert.equal(verified.ticket.attributes.some((a) => /HttpOnly/i.test(a)), true);
      assert.equal(verified.ticket.attributes.some((a) => /SameSite=Strict/i.test(a)), true);
      assert.equal(verified.ticket.attributes.some((a) => /Path=\/api\/v1\/auth/.test(a)), true);
      // The ticket alone is not a session: no session row exists yet.
      assert.equal(runtime.db.prepare('SELECT COUNT(*) AS n FROM shall_account_sessions').get().n, 0);
      assert.equal((await getWithCookie(runtime.app, '/api/v1/auth/me', `shall_web_session=${verified.ticket.value}`)).status, 401);

      // Preview with the verified identity: ready, no writes, full inventory.
      const preVerifySnapshot = snapshot(runtime.db);
      const previewRes = await migrationPost(runtime.app, '/api/v1/auth/migration/preview', { idempotencyKey: 'w108-key-0001' }, { cookie: verified.ticketCookie });
      assert.equal(previewRes.status, 200);
      const preview = await previewRes.json();
      assert.equal(preview.dryRun, true);
      assert.equal(preview.writes, false);
      assert.equal(preview.step, 'ready');
      assert.equal(preview.status, 'ready');
      assert.equal(preview.eligible, true);
      assert.equal(preview.verifiedIdentity.issuer, ISSUER);
      assert.equal(preview.verifiedIdentity.subject, OWNER_USER.sub);
      assert.equal(preview.alreadyLinked, false);
      assert.equal(preview.collision, false);
      assert.equal(preview.idempotency.outcome, 'new');
      assert.ok(preview.inventory.total >= 1);
      assert.ok(preview.warnings.some((w) => w.code === 'account/will-be-created'));
      assert.equal(snapshot(runtime.db), preVerifySnapshot, 'verified preview must not write');

      // Owner proof: same-origin required, ticket required, hash-only storage.
      const proofNoOrigin = await migrationPost(runtime.app, '/api/v1/auth/migration/owner-proof', {}, { cookie: verified.ticketCookie, origin: null });
      assert.equal(proofNoOrigin.status, 403);
      assert.equal((await proofNoOrigin.json()).code, 'migration/origin-required');
      const proofNoTicket = await migrationPost(runtime.app, '/api/v1/auth/migration/owner-proof', {});
      assert.equal(proofNoTicket.status, 409);
      assert.equal((await proofNoTicket.json()).code, 'identity/verification-required');
      const proofRes = await migrationPost(runtime.app, '/api/v1/auth/migration/owner-proof', {}, { cookie: verified.ticketCookie });
      assert.equal(proofRes.status, 201);
      const proofBody = await proofRes.json();
      const proofToken = proofBody.proof.token;
      assert.ok(typeof proofToken === 'string' && proofToken.length >= 32);
      assert.equal(proofBody.verifiedIdentity.subject, OWNER_USER.sub);
      const storedProof = runtime.db.prepare('SELECT * FROM shall_account_owner_proofs').all();
      assert.equal(storedProof.length, 1);
      assert.equal(storedProof[0].token_hash, hashAccountToken(proofToken));
      assert.equal(JSON.stringify(allTableRows(runtime.db)).includes(proofToken), false, 'raw owner proof must never be stored');
      assert.equal(JSON.stringify(allTableRows(runtime.db)).includes(verified.ticket.value), false, 'raw ticket must never be stored');

      // A migration proof is NEVER a credential: not as a session cookie, not as a bearer token.
      assert.equal((await getWithCookie(runtime.app, '/api/v1/auth/me', `shall_web_session=${proofToken}`)).status, 401);
      assert.equal((await getWithCookie(runtime.app, '/api/v1/state/summary', `shall_web_session=${proofToken}`)).status, 401);
      const bearer = await runtime.app.request(`${ORIGIN}/api/v1/state/summary`, { headers: { authorization: `Bearer ${proofToken}` } });
      assert.equal(bearer.status, 401);
      assert.equal(runtime.db.prepare('SELECT COUNT(*) AS n FROM shall_account_sessions').get().n, 0);

      // Link gates: explicit confirm, same-origin, local owner proof, verified ticket.
      const noConfirm = await migrationPost(runtime.app, '/api/v1/auth/migration/link', { idempotencyKey: 'w108-key-0001', ownerProofToken: proofToken }, { cookie: verified.ticketCookie });
      assert.equal(noConfirm.status, 400);
      assert.equal((await noConfirm.json()).code, 'migration/confirm-required');
      const falseConfirm = await migrationPost(runtime.app, '/api/v1/auth/migration/link', { confirm: 'yes', idempotencyKey: 'w108-key-0001', ownerProofToken: proofToken }, { cookie: verified.ticketCookie });
      assert.equal(falseConfirm.status, 400);
      const noOrigin = await migrationPost(runtime.app, '/api/v1/auth/migration/link', { confirm: true, idempotencyKey: 'w108-key-0001', ownerProofToken: proofToken }, { cookie: verified.ticketCookie, origin: null });
      assert.equal(noOrigin.status, 403);
      const crossOrigin = await migrationPost(runtime.app, '/api/v1/auth/migration/link', { confirm: true, idempotencyKey: 'w108-key-0001', ownerProofToken: proofToken }, { cookie: verified.ticketCookie, origin: 'https://evil.example' });
      assert.equal(crossOrigin.status, 403);
      assert.equal((await crossOrigin.clone().json()).error, 'origin not allowed');
      const fetchSite = await migrationPost(runtime.app, '/api/v1/auth/migration/link', { confirm: true, idempotencyKey: 'w108-key-0001', ownerProofToken: proofToken }, { cookie: verified.ticketCookie, headers: { 'sec-fetch-site': 'same-site' } });
      assert.equal(fetchSite.status, 403);
      const noProof = await migrationPost(runtime.app, '/api/v1/auth/migration/link', { confirm: true, idempotencyKey: 'w108-key-0001' }, { cookie: verified.ticketCookie });
      assert.equal(noProof.status, 400);
      assert.equal((await noProof.json()).code, 'migration/proof-required');
      const noTicket = await migrationPost(runtime.app, '/api/v1/auth/migration/link', { confirm: true, idempotencyKey: 'w108-key-0001', ownerProofToken: proofToken });
      assert.equal(noTicket.status, 409);
      assert.equal((await noTicket.json()).code, 'identity/verification-required');
      // None of the rejected attempts wrote a claim or consumed the proof.
      assert.equal(runtime.db.prepare('SELECT COUNT(*) AS n FROM shall_account_migration_claims').get().n, 0);
      assert.equal(runtime.db.prepare('SELECT consumed_at FROM shall_account_owner_proofs').get().consumed_at, null);

      // The real link.
      const linkRes = await migrationPost(runtime.app, '/api/v1/auth/migration/link', { confirm: true, idempotencyKey: 'w108-key-0001', ownerProofToken: proofToken }, { cookie: verified.ticketCookie });
      assert.equal(linkRes.status, 200, `link failed: ${await linkRes.clone().text()}`);
      const linked = await linkRes.json();
      assert.equal(linked.linked, true);
      assert.equal(linked.idempotent, false);
      assert.equal(linked.identityCreated, true);
      assert.equal(linked.claimPrepared, true);
      assert.equal(linked.signedIn, false);
      assert.equal(linked.identity.subject, OWNER_USER.sub);
      assert.equal(linked.claim.status, 'linked');
      assert.equal(linked.claimId, linked.claim.id);
      // Migration link NEVER issues a session cookie.
      assert.equal(setCookieInfo(linkRes, 'shall_web_session'), null);
      assert.equal(runtime.db.prepare('SELECT COUNT(*) AS n FROM shall_account_sessions').get().n, 0);
      assert.equal((await getWithCookie(runtime.app, '/api/v1/auth/me', verified.ticketCookie)).status, 401);
      // Identity row is linked to the deterministic owner account; legacy rows untouched.
      const identityRow = runtime.db.prepare('SELECT * FROM shall_account_identities WHERE subject = ?').get(OWNER_USER.sub);
      assert.ok(identityRow);
      assert.equal(identityRow.account_id, `acc_${ownerId}`);
      assert.ok(identityRow.verified_at);
      assert.equal(legacySnapshot(runtime.db), legacyBefore, 'migration must not rewrite legacy owner data');
      // Audit trail: proof issued, claim prepared, link committed — no raw tokens.
      const events = runtime.db.prepare('SELECT event FROM shall_account_migration_audit ORDER BY rowid').all().map((r) => r.event);
      for (const expected of ['proof_issued', 'claim_prepared', 'link_committed']) assert.ok(events.includes(expected), `missing audit event ${expected}`);
      const linkedAudit = runtime.db.prepare("SELECT detail_json FROM shall_account_migration_audit WHERE event = 'link_committed'").get();
      assert.equal(String(linkedAudit.detail_json).includes(proofToken), false);
      assert.equal(String(linkedAudit.detail_json).includes(CLIENT_SECRET), false);
      assert.equal(snapshot(runtime.db).includes(CLIENT_SECRET), false, 'client secret never persisted');
      assert.equal(runtime.db.prepare('SELECT consumed_at FROM shall_account_owner_proofs').get().consumed_at !== null, true);

      // Idempotent replay (same key + same proof + same verified ticket): no new rows.
      const identityCount = runtime.db.prepare('SELECT COUNT(*) AS n FROM shall_account_identities').get().n;
      const claimCount = runtime.db.prepare('SELECT COUNT(*) AS n FROM shall_account_migration_claims').get().n;
      const commitCount = runtime.db.prepare("SELECT COUNT(*) AS n FROM shall_account_migration_audit WHERE event = 'link_committed'").get().n;
      const replayRes = await migrationPost(runtime.app, '/api/v1/auth/migration/link', { confirm: true, idempotencyKey: 'w108-key-0001', ownerProofToken: proofToken }, { cookie: verified.ticketCookie });
      assert.equal(replayRes.status, 200, `idempotent replay failed: ${await replayRes.clone().text()}`);
      const replay = await replayRes.json();
      assert.equal(replay.linked, true);
      assert.equal(replay.idempotent, true);
      assert.equal(replay.identityCreated, false);
      assert.equal(replay.claimId, linked.claimId);
      assert.equal(runtime.db.prepare('SELECT COUNT(*) AS n FROM shall_account_identities').get().n, identityCount);
      assert.equal(runtime.db.prepare('SELECT COUNT(*) AS n FROM shall_account_migration_claims').get().n, claimCount);
      assert.equal(runtime.db.prepare("SELECT COUNT(*) AS n FROM shall_account_migration_audit WHERE event = 'link_committed'").get().n, commitCount);
      assert.equal(setCookieInfo(replayRes, 'shall_web_session'), null, 'replay must not mint a session either');

      // Only now a normal Google sign-in succeeds for the linked identity.
      const signed = await signIn(runtime.app);
      assert.equal(setCookieInfo(signed.callbackRes, 'shall_migration_ticket')?.value, '', 'fresh sign-in clears the migration ticket cookie');
      const me = await getWithCookie(runtime.app, '/api/v1/auth/me', signed.cookie);
      assert.equal(me.status, 200);
      const meBody = await me.json();
      assert.equal(meBody.principal.accountId, `acc_${ownerId}`);
      assert.equal(meBody.identity.subject, OWNER_USER.sub);

      // Signed-in owner status: linked, claims, inventory, audit — no secrets.
      const statusRes = await getWithCookie(runtime.app, '/api/v1/auth/migration/status', signed.cookie);
      assert.equal(statusRes.status, 200);
      assert.match(statusRes.headers.get('cache-control') ?? '', /no-store/);
      const status = await statusRes.json();
      assert.equal(status.isInstanceOwner, true);
      assert.equal(status.linked, true);
      assert.equal(status.identities.length, 1);
      assert.equal(status.identities[0].subject, OWNER_USER.sub);
      assert.equal(status.claims.length, 1);
      assert.equal(status.claims[0].id, linked.claimId);
      assert.equal(status.claims[0].status, 'linked');
      assert.equal(status.pendingClaims, 0);
      assert.equal(status.rollbackAvailable, true);
      assert.equal(status.inventory.total, preview.inventory.total);
      assert.ok(status.audit.some((event) => event.event === 'link_committed'));
      const statusText = JSON.stringify(status);
      assert.equal(statusText.includes(proofToken), false);
      assert.equal(statusText.includes(verified.ticket.value), false);
      assert.equal(statusText.includes(CLIENT_SECRET), false);
      assert.equal('proofToken' in status, false);
      assert.equal('tokenHash' in status, false);

      // Signed-out status is refused (401), matching /me semantics.
      assert.equal((await getWithCookie(runtime.app, '/api/v1/auth/migration/status')).status, 401);
      assert.equal((await getWithCookie(runtime.app, '/api/v1/auth/migration/status', `shall_web_session=${proofToken}`)).status, 401);
    });
  } finally { await provider.close(); }
});

// ---------------------------------------------------------------------------
// 3. Interrupted claim recovery via preview idempotence + resume
// ---------------------------------------------------------------------------
test('V6.4 owner migration: a pending claim is shown in preview and resumed by the confirmed link', async () => {
  const provider = await startIdp();
  try {
    await withRuntime(provider, async (runtime) => {
      const verified = await verifyOwnerIdentity(runtime.app);
      const key = 'w108-resume-0001';
      // Prepare a claim but crash before complete (public service call = interruption).
      const prepared = runtime.accountMigration.prepareLink({
        ownerUserId: runtime.bootstrap.owner.id, issuer: ISSUER, subject: OWNER_USER.sub, idempotencyKey: key,
      });
      assert.equal(prepared.status, 'pending');

      const previewRes = await migrationPost(runtime.app, '/api/v1/auth/migration/preview', { idempotencyKey: key }, { cookie: verified.ticketCookie });
      assert.equal(previewRes.status, 200);
      const preview = await previewRes.json();
      assert.equal(preview.step, 'ready');
      assert.equal(preview.status, 'ready');
      assert.equal(preview.activeClaimId, prepared.id);
      assert.equal(preview.idempotency.outcome, 'resume');
      assert.equal(preview.idempotency.claimId, prepared.id);
      assert.equal(preview.idempotency.status, 'pending');
      assert.ok(preview.warnings.some((w) => w.code === 'migration/claim-pending'));
      assert.equal(preview.writes, false);
      assert.equal(JSON.stringify(allTableRows(runtime.db)).includes('link_committed'), false);

      // Previewing a key already used with another payload is a read-only conflict warning.
      const conflictPreview = await migrationPost(runtime.app, '/api/v1/auth/migration/preview', { idempotencyKey: 'w108-other-key' }, { cookie: verified.ticketCookie });
      const conflictBody = await conflictPreview.json();
      assert.equal(conflictBody.idempotency.outcome, 'resume', 'an active owner+identity claim is resumed even with a new key');

      const proof = await (await migrationPost(runtime.app, '/api/v1/auth/migration/owner-proof', {}, { cookie: verified.ticketCookie })).json();
      const linkRes = await migrationPost(runtime.app, '/api/v1/auth/migration/link', { confirm: true, idempotencyKey: key, ownerProofToken: proof.proof.token }, { cookie: verified.ticketCookie });
      assert.equal(linkRes.status, 200, `resume link failed: ${await linkRes.clone().text()}`);
      const linked = await linkRes.json();
      assert.equal(linked.claimId, prepared.id, 'the interrupted claim is resumed, not duplicated');
      assert.equal(linked.idempotent, false);
      assert.equal(runtime.db.prepare('SELECT COUNT(*) AS n FROM shall_account_migration_claims').get().n, 1);
      assert.equal(runtime.db.prepare('SELECT status FROM shall_account_migration_claims WHERE id = ?').get(prepared.id).status, 'linked');
    });
  } finally { await provider.close(); }
});

// ---------------------------------------------------------------------------
// 4. Collision + ticket expiry + injected verifier seam (fail closed)
// ---------------------------------------------------------------------------
test('V6.4 owner migration: identity collision, missing/expired ticket and verifier failure fail closed', async () => {
  const provider = await startIdp();
  try {
    await withRuntime(provider, async (runtime) => {
      // A different legacy owner already owns the OTHER Google identity.
      const secondOwner = createSecondOwner(runtime);
      await linkOwnersService(runtime, { ownerUserId: secondOwner, subject: OTHER_USER.sub, key: 'w108-other-setup' });
      const before = snapshot(runtime.db);

      const verified = await verifyOwnerIdentity(runtime.app, { testUser: 1 });
      const previewRes = await migrationPost(runtime.app, '/api/v1/auth/migration/preview', { idempotencyKey: 'w108-collision-key' }, { cookie: verified.ticketCookie });
      assert.equal(previewRes.status, 200);
      const preview = await previewRes.json();
      assert.equal(preview.step, 'blocked');
      assert.equal(preview.status, 'blocked');
      assert.equal(preview.eligible, false);
      assert.equal(preview.collision, true);
      assert.equal(preview.alreadyLinked, false);
      assert.ok(preview.blockers.some((b) => b.code === 'identity/collision'));
      assert.ok(preview.warnings.some((w) => w.code === 'identity/collision'));
      assert.equal(JSON.stringify(preview).includes('linkedAccountId'), false, 'collision preview does not reveal the other account id');
      assert.equal(snapshot(runtime.db), before, 'a blocked preview writes nothing');

      const proof = await (await migrationPost(runtime.app, '/api/v1/auth/migration/owner-proof', {}, { cookie: verified.ticketCookie })).json();
      const linkRes = await migrationPost(runtime.app, '/api/v1/auth/migration/link', { confirm: true, idempotencyKey: 'w108-collision-key', ownerProofToken: proof.proof.token }, { cookie: verified.ticketCookie });
      assert.equal(linkRes.status, 409);
      assert.equal((await linkRes.json()).code, 'identity/collision');
      assert.equal(runtime.db.prepare('SELECT COUNT(*) AS n FROM shall_account_migration_claims WHERE legacy_user_id = ?').get(runtime.bootstrap.owner.id).n, 0);
      const otherIdentity = runtime.db.prepare('SELECT account_id FROM shall_account_identities WHERE subject = ?').get(OTHER_USER.sub);
      assert.equal(otherIdentity.account_id, `acc_${secondOwner}`, 'the other account keeps its identity');
      assert.equal(runtime.db.prepare('SELECT COUNT(*) AS n FROM shall_account_identities').get().n, 1);
    });

  // Ticket expiry with an injected clock offset: after 10 minutes the ticket is dead.
  // The clock tracks real time (+offset) so the IdP-signed iat is never "in the future".
  let clockOffset = 0;
  await withRuntime(provider, async (runtime) => {
    const verified = await verifyOwnerIdentity(runtime.app);
    const fresh = await migrationPost(runtime.app, '/api/v1/auth/migration/preview', {}, { cookie: verified.ticketCookie });
    assert.equal((await fresh.json()).step, 'ready');
    clockOffset += 10 * 60 * 1000 + 1;
    const expired = await migrationPost(runtime.app, '/api/v1/auth/migration/preview', {}, { cookie: verified.ticketCookie });
    const expiredBody = await expired.json();
    assert.equal(expiredBody.step, 'verify-google');
    assert.equal(expiredBody.verifiedIdentity, null);
    assert.ok(expiredBody.warnings.some((w) => w.code === 'identity/verification-required'));
    const expiredLink = await migrationPost(runtime.app, '/api/v1/auth/migration/link', { confirm: true, idempotencyKey: 'w108-expired', ownerProofToken: 'irrelevant' }, { cookie: verified.ticketCookie });
    assert.equal(expiredLink.status, 409);
    assert.equal((await expiredLink.json()).code, 'identity/verification-required');
    assert.equal(runtime.db.prepare('SELECT COUNT(*) AS n FROM shall_account_migration_claims').get().n, 0);
  }, { authNow: () => Date.now() + clockOffset });

  // Injected verifier seam: a verifier that does not confirm the exact identity fails closed.
  await withRuntime(provider, async (runtime) => {
    const verified = await verifyOwnerIdentity(runtime.app);
    const proof = await (await migrationPost(runtime.app, '/api/v1/auth/migration/owner-proof', {}, { cookie: verified.ticketCookie })).json();
    const denied = await migrationPost(runtime.app, '/api/v1/auth/migration/link', { confirm: true, idempotencyKey: 'w108-verifier', ownerProofToken: proof.proof.token }, { cookie: verified.ticketCookie });
    assert.equal(denied.status, 422);
    assert.equal((await denied.json()).code, 'identity/verification-failed');
    // Rolled back to no identity/claim linked; the claim stays pending for retry.
    assert.equal(runtime.db.prepare("SELECT COUNT(*) AS n FROM shall_account_identities").get().n, 0);
    assert.equal(runtime.db.prepare("SELECT status FROM shall_account_migration_claims").get().status, 'pending');
  }, { accountMigrationVerifyIdentity: async () => ({ verified: false }) });
  } finally { await provider.close(); }
});

// ---------------------------------------------------------------------------
// 5. Rollback: owner-only, confirmed, sessions revoked, legacy data preserved, relink
// ---------------------------------------------------------------------------
test('V6.4 owner migration: explicit rollback is owner-only, revokes sessions without touching legacy data, and a fresh flow can relink', async () => {
  const provider = await startIdp();
  try {
    await withRuntime(provider, async (runtime) => {
      const ownerId = runtime.bootstrap.owner.id;
      const legacyBefore = legacySnapshot(runtime.db);
      const verified = await verifyOwnerIdentity(runtime.app);
      const proof = await (await migrationPost(runtime.app, '/api/v1/auth/migration/owner-proof', {}, { cookie: verified.ticketCookie })).json();
      const linkRes = await migrationPost(runtime.app, '/api/v1/auth/migration/link', { confirm: true, idempotencyKey: 'w108-rollback-key-1', ownerProofToken: proof.proof.token }, { cookie: verified.ticketCookie });
      assert.equal(linkRes.status, 200);
      const linked = await linkRes.json();
      const signed = await signIn(runtime.app);
      assert.equal((await getWithCookie(runtime.app, '/api/v1/auth/me', signed.cookie)).status, 200);

      // A second (non-owner) account session is refused on status/rollback.
      const secondOwner = createSecondOwner(runtime);
      runtime.accountMigration.ensureAccountForUser(secondOwner);
      const otherSession = runtime.accountMigration.createSessionForUser({ userId: secondOwner });
      const otherCookie = `shall_web_session=${otherSession.token}`;
      const otherStatus = await getWithCookie(runtime.app, '/api/v1/auth/migration/status', otherCookie);
      assert.equal(otherStatus.status, 403);
      assert.equal((await otherStatus.json()).code, 'migration/owner-required');
      const otherRollback = await migrationPost(runtime.app, '/api/v1/auth/migration/rollback', { confirm: true, claimId: linked.claimId, reason: 'not mine' }, { cookie: otherCookie });
      assert.equal(otherRollback.status, 403);
      // rollback requires a session.
      const anonRollback = await migrationPost(runtime.app, '/api/v1/auth/migration/rollback', { confirm: true, claimId: linked.claimId, reason: 'anon' });
      assert.equal(anonRollback.status, 401);

      // Validation gates on the real owner session.
      const noConfirm = await migrationPost(runtime.app, '/api/v1/auth/migration/rollback', { claimId: linked.claimId, reason: 'test' }, { cookie: signed.cookie });
      assert.equal(noConfirm.status, 400);
      assert.equal((await noConfirm.json()).code, 'migration/confirm-required');
      const noReason = await migrationPost(runtime.app, '/api/v1/auth/migration/rollback', { confirm: true, claimId: linked.claimId }, { cookie: signed.cookie });
      assert.equal(noReason.status, 400);
      const noOrigin = await migrationPost(runtime.app, '/api/v1/auth/migration/rollback', { confirm: true, claimId: linked.claimId, reason: 'test' }, { cookie: signed.cookie, origin: null });
      assert.equal(noOrigin.status, 403);
      const unknownClaim = await migrationPost(runtime.app, '/api/v1/auth/migration/rollback', { confirm: true, claimId: 'claim_does_not_exist', reason: 'test' }, { cookie: signed.cookie });
      assert.equal(unknownClaim.status, 404);

      const legacyBeforeRollback = legacySnapshot(runtime.db);
      // Real rollback.
      const rollbackRes = await migrationPost(runtime.app, '/api/v1/auth/migration/rollback', { confirm: true, claimId: linked.claimId, reason: 'w108 owner requested rollback' }, { cookie: signed.cookie });
      assert.equal(rollbackRes.status, 200, `rollback failed: ${await rollbackRes.clone().text()}`);
      const rollback = await rollbackRes.json();
      assert.equal(rollback.rolledBack, true);
      assert.equal(rollback.claimId, linked.claimId);
      assert.equal(rollback.status, 'rolled_back');
      assert.ok(Number(rollback.sessionsRevoked) >= 1);
      assert.equal(rollback.removedIdentity.subject, OWNER_USER.sub);
      assert.equal(setCookieInfo(rollbackRes, 'shall_web_session')?.value, '', 'the revoked current-session cookie is cleared');
      // Current session is dead; identity gone; legacy data untouched.
      assert.equal((await getWithCookie(runtime.app, '/api/v1/auth/me', signed.cookie)).status, 401);
      assert.equal(runtime.db.prepare('SELECT COUNT(*) AS n FROM shall_account_identities WHERE subject = ?').get(OWNER_USER.sub).n, 0);
      assert.equal(runtime.db.prepare('SELECT status FROM shall_account_migration_claims WHERE id = ?').get(linked.claimId).status, 'rolled_back');
      assert.equal(legacySnapshot(runtime.db), legacyBeforeRollback, 'rollback must not touch legacy data');
      const auditEvents = runtime.db.prepare('SELECT event FROM shall_account_migration_audit ORDER BY rowid').all().map((r) => r.event);
      assert.ok(auditEvents.includes('link_rolled_back'));
      // another account's identity/session is unaffected (only the owner's sessions are revoked)
      assert.equal((await getWithCookie(runtime.app, '/api/v1/auth/me', otherCookie)).status, 200);

      // The old idempotency key is not resumable after rollback.
      const oldKey = await migrationPost(runtime.app, '/api/v1/auth/migration/link', { confirm: true, idempotencyKey: 'w108-rollback-key-1', ownerProofToken: proof.proof.token }, { cookie: verified.ticketCookie });
      assert.equal(oldKey.status, 409);
      assert.equal((await oldKey.json()).code, 'claim/not-resumable');

      // A fresh Google verification + new key + new proof relinks the identity.
      const reverified = await verifyOwnerIdentity(runtime.app);
      const proof2 = await (await migrationPost(runtime.app, '/api/v1/auth/migration/owner-proof', {}, { cookie: reverified.ticketCookie })).json();
      const relinkRes = await migrationPost(runtime.app, '/api/v1/auth/migration/link', { confirm: true, idempotencyKey: 'w108-rollback-key-2', ownerProofToken: proof2.proof.token }, { cookie: reverified.ticketCookie });
      assert.equal(relinkRes.status, 200, `relink failed: ${await relinkRes.clone().text()}`);
      const relinked = await relinkRes.json();
      assert.equal(relinked.linked, true);
      assert.equal(relinked.identityCreated, true);
      assert.notEqual(relinked.claimId, linked.claimId);
      const signedAgain = await signIn(runtime.app);
      assert.equal((await getWithCookie(runtime.app, '/api/v1/auth/me', signedAgain.cookie)).status, 200);

      // Status still lists the rolled-back history and the current linked claim.
      const statusRes = await getWithCookie(runtime.app, '/api/v1/auth/migration/status', signedAgain.cookie);
      const status = await statusRes.json();
      assert.equal(status.linked, true);
      assert.equal(status.claims.length, 2);
      assert.deepEqual(status.claims.map((c) => c.status), ['rolled_back', 'linked']);
      assert.equal(status.rollbackAvailable, true);
      assert.equal(status.accountId, `acc_${ownerId}`);
    });
  } finally { await provider.close(); }
});

// ---------------------------------------------------------------------------
// 6. Unconfigured runtime + legacy behavior preserved
// ---------------------------------------------------------------------------
test('V6.4 owner migration: unconfigured runtime keeps legacy behavior and the migration routes fail closed', async () => {
  await withAuthEnv({}, async () => {
    const runtime = createApp({ dbPath: ':memory:', autoStartScheduler: false });
    try {
      const preview = await postJson(runtime.app, '/api/v1/auth/migration/preview', {});
      assert.equal(preview.status, 503);
      assert.equal((await preview.json()).code, 'auth/not-configured');
      const proof = await migrationPost(runtime.app, '/api/v1/auth/migration/owner-proof', {});
      assert.equal(proof.status, 503);
      assert.equal((await proof.text()).includes('not-configured'), true);
      const link = await migrationPost(runtime.app, '/api/v1/auth/migration/link', { confirm: true, idempotencyKey: 'x', ownerProofToken: 'y' });
      assert.equal(link.status, 503);
      const status = await getWithCookie(runtime.app, '/api/v1/auth/migration/status');
      assert.equal(status.status, 401);
      assert.equal((await status.json()).code, 'auth/not-signed-in');

      // Legacy local behavior is unchanged without auth configuration.
      const summary = await runtime.app.request(`${ORIGIN}/api/v1/state/summary`);
      assert.equal(summary.status, 200);
      assert.equal((await summary.json()).owner.email, runtime.bootstrap.owner.email);
      // No legacy data/identity write came from the refused migration attempts.
      assert.equal(runtime.db.prepare('SELECT COUNT(*) AS n FROM shall_account_identities').get().n, 0);
      assert.equal(runtime.db.prepare('SELECT COUNT(*) AS n FROM shall_account_migration_claims').get().n, 0);
    } finally { runtime.db.close(); }
  });
});

function createMigrationHarness(options = {}) {
  const elements = new Map();
  const missingSelectors = new Set(['#v3-header-tabs', '#v3-workspace-picker', '#v3-nav-alert', '#v3-route-status', '#v3-nav-style']);
  const focusedIds = [];
  let document;
  const register = (selector, el) => elements.set(selector, el);
  function makeElement(tag) {
    const listeners = new Map();
    const classes = new Set();
    let id = '';
    const el = {
      tagName: String(tag).toUpperCase(),
      innerHTML: '', textContent: '', value: '', hidden: false, className: '', disabled: false,
      style: {}, dataset: {}, scrollHeight: 0, scrollTop: 0, clientHeight: 0, offsetParent: null,
      firstChild: null, parentNode: null, checked: false, inert: false,
      classList: {
        add(...names) { names.forEach((name) => classes.add(name)); },
        remove(...names) { names.forEach((name) => classes.delete(name)); },
        toggle(name, force) { const on = force === undefined ? !classes.has(name) : Boolean(force); if (on) classes.add(name); else classes.delete(name); return on; },
        contains(name) { return classes.has(name); },
      },
      setAttribute(name, value) { this[`attr:${name}`] = String(value); },
      getAttribute(name) { return this[`attr:${name}`] ?? null; },
      removeAttribute(name) { delete this[`attr:${name}`]; },
      addEventListener(type, fn) { const arr = listeners.get(type) || []; arr.push(fn); listeners.set(type, arr); },
      removeEventListener() {},
      dispatch(type, event = {}) { if (type === 'click' && typeof el.onclick === 'function') el.onclick(event); for (const fn of listeners.get(type) || []) fn(event); },
      appendChild() {}, insertBefore() {}, remove() {},
      focus() { focusedIds.push(el.id); if (document) document.activeElement = el; },
      blur() {}, click() {}, scrollIntoView() {},
      querySelector() { return null; }, querySelectorAll() { return []; },
      closest() { return null; },
      contains() { return false; },
      getBoundingClientRect() { return { left: 12, top: 700, bottom: 740, right: 200, width: 188, height: 40 }; },
    };
    Object.defineProperty(el, 'id', {
      enumerable: true,
      get() { return id; },
      set(value) { id = value; if (value) register(`#${value}`, el); },
    });
    return el;
  }

  // These start hidden in the real shell; the shim must not pretend a modal is open.
  for (const id of ['v3-modal', 'v3-palette', 'v3-toast']) { const el = makeElement('div'); el.id = id; el.hidden = true; }
  const interactiveIds = new Map();
  function getOrCreate(selector) {
    if (elements.has(selector)) return elements.get(selector);
    if (missingSelectors.has(selector)) return null;
    // A few selectors must resolve to the same element for a coherent test.
    const alias = interactiveIds.get(selector);
    const el = makeElement('div');
    el.id = selector.startsWith('#') ? selector.slice(1) : '';
    if (alias) register(selector, alias); else { register(selector, el); if (el.id) interactiveIds.set(selector, el); }
    return elements.get(selector);
  }
  const documentListeners = new Map();
  document = {
    documentElement: { lang: 'en', dir: 'ltr', dataset: {}, clientWidth: 1200, clientHeight: 800 },
    body: makeElement('body'),
    head: makeElement('head'),
    activeElement: null,
    createElement(tag) { return makeElement(tag); },
    querySelector(selector) { return getOrCreate(selector); },
    querySelectorAll() { return []; },
    getElementById(id) { return getOrCreate(`#${id}`); },
    addEventListener(type, fn) { const arr = documentListeners.get(type) || []; arr.push(fn); documentListeners.set(type, arr); },
    dispatch(type, event) { for (const fn of documentListeners.get(type) || []) fn(event); },
  };

  const loc = { pathname: '/v3', search: '', hash: '', href: 'http://127.0.0.1:3995/v3', origin: 'http://127.0.0.1:3995' };
  const assignCalls = [];
  loc.assign = (url) => { assignCalls.push(url); };
  loc.reload = () => { assignCalls.push('__reload__'); };
  function setUrl(value) {
    const u = new URL(value, 'http://127.0.0.1:3995');
    loc.pathname = u.pathname; loc.search = u.search; loc.hash = u.hash; loc.href = u.href; loc.origin = u.origin;
  }
  setUrl(options.url || '/v3');

  const storage = new Map(Object.entries(options.storage || {}));
  const localStorage = {
    getItem(key) { return storage.has(key) ? storage.get(key) : null; },
    setItem(key, value) { storage.set(key, String(value)); },
    removeItem(key) { storage.delete(key); },
    get length() { return storage.size; },
    key(index) { return [...storage.keys()][index] ?? null; },
  };
  const historyCalls = [];
  const history = {
    pushState(_state, _title, url) { historyCalls.push(['push', url]); setUrl(url); },
    replaceState(_state, _title, url) { historyCalls.push(['replace', url]); setUrl(url); },
    back() {}, forward() {},
  };

  const calls = []; // { path, method, body }
  const fetchCalls = [];
  const data = {
    workspaces: options.workspaces ?? [
      { id: 'w1', name: 'Alpha', isDefault: true, status: 'active' },
      { id: 'w2', name: 'Beta', isDefault: false, status: 'active' },
    ],
    projects: options.projects ?? { w1: [{ id: 'p1', workspaceId: 'w1', name: 'Alpha One' }], w2: [{ id: 'p2', workspaceId: 'w2', name: 'Beta One' }] },
    conversations: options.conversations ?? { p1: [{ id: 'c1', projectId: 'p1', title: 'First chat', folder: null }] },
  };
  function jsonResponse(payload, status = 200) {
    const text = typeof payload === 'string' ? payload : JSON.stringify(payload);
    return { ok: status >= 200 && status < 300, status, async text() { return text; } };
  }
  function respond(spec) {
    if (spec === undefined) return jsonResponse({ error: 'not found' }, 404);
    if (spec instanceof Error) throw spec;
    if (typeof spec === 'number') return jsonResponse({ error: `HTTP ${spec}` }, spec);
    if (spec && typeof spec === 'object' && ('httpStatus' in spec || 'body' in spec)) return jsonResponse(spec.body === undefined ? {} : spec.body, spec.httpStatus ?? 200);
    return jsonResponse(spec, 200);
  }
  const auth = {
    status: options.authStatus ?? { httpStatus: 404, body: { error: 'not found' } },
    me: options.authMe ?? { httpStatus: 401, body: { error: 'unauthenticated' } },
    start: options.authStart ?? { url: 'https://accounts.google.com/o/oauth2/v2/auth?client_id=test.apps.googleusercontent.com&state=s1' },
    logout: options.authLogout ?? { ok: true, signedOut: true },
    lock: options.authLock ?? { httpStatus: 404, body: { error: 'not implemented' } },
    sessions: options.authSessions ?? { httpStatus: 404, body: { error: 'not implemented' } },
    health: options.health ?? { status: 'ok', time: '2026-12-21T10:00:00Z' },
    // V6.4 A04 migration routes: mutable mocks (reassign h.auth.migrationPreview etc.).
    migrationStatus: options.migrationStatus ?? { httpStatus: 404, body: { error: 'not implemented' } },
    migrationPreview: options.migrationPreview ?? { httpStatus: 404, body: { error: 'not implemented' } },
    migrationProof: options.migrationProof ?? { httpStatus: 404, body: { error: 'not implemented' } },
    migrationLink: options.migrationLink ?? { httpStatus: 404, body: { error: 'not implemented' } },
    migrationRollback: options.migrationRollback ?? { httpStatus: 404, body: { error: 'not implemented' } },
  };
  async function fetchMock(path, opts = {}) {
    const raw = String(path);
    fetchCalls.push(raw);
    let parsedBody = null; if (typeof opts.body === 'string') { try { parsedBody = JSON.parse(opts.body); } catch { parsedBody = opts.body; } }
    calls.push({ path: raw, method: (opts.method || 'GET').toUpperCase(), body: parsedBody });
    const u = new URL(raw, 'http://127.0.0.1:3995');
    const pathname = u.pathname;
    if (pathname === '/api/v1/auth/status') return respond(auth.status);
    if (pathname === '/api/v1/auth/me') return respond(auth.me);
    if (pathname === '/api/v1/auth/google/start') return respond(auth.start);
    if (pathname === '/api/v1/auth/logout') return respond(auth.logout);
    if (pathname === '/api/v1/auth/lock') return respond(auth.lock);
    if (pathname === '/api/v1/auth/sessions') return respond(auth.sessions);
    if (pathname === '/api/v1/auth/migration/status') return respond(auth.migrationStatus);
    if (pathname === '/api/v1/auth/migration/preview') return respond(auth.migrationPreview);
    if (pathname === '/api/v1/auth/migration/owner-proof') return respond(auth.migrationProof);
    if (pathname === '/api/v1/auth/migration/link') return respond(auth.migrationLink);
    if (pathname === '/api/v1/auth/migration/rollback') return respond(auth.migrationRollback);
    if (pathname === '/api/v1/health') return respond(auth.health);
    if (pathname === '/api/v1/workspaces') return jsonResponse({ workspaces: data.workspaces });
    if (pathname === '/api/v1/projects') {
      const workspaceId = u.searchParams.get('workspaceId');
      if (!workspaceId) return jsonResponse({ error: 'workspaceId required in this test' }, 400);
      return jsonResponse({ projects: data.projects[workspaceId] || [] });
    }
    if (pathname === '/api/v1/conversations') return jsonResponse({ projectId: u.searchParams.get('projectId'), conversations: data.conversations[u.searchParams.get('projectId')] || [] });
    if (/^\/api\/v1\/conversations\/[^/]+\/messages$/.test(pathname)) return jsonResponse({ messages: [], conversation: { id: decodeURIComponent(pathname.split('/')[5]) } });
    if (pathname === '/api/v1/permissions/status') return jsonResponse({ activeGrants: [] });
    if (pathname === '/api/v1/inbox') return jsonResponse({ counts: { open: 0 }, items: [] });
    if (pathname === '/api/v1/prompts') return jsonResponse({ runs: [] });
    if (pathname === '/api/v1/workforce/roles') return jsonResponse({ roles: [] });
    if (pathname === '/api/v1/models') return jsonResponse({ models: [] });
    if (pathname === '/api/v1/backlogs') return jsonResponse({ backlogs: [] });
    if (pathname === '/api/v1/backlog/items') return jsonResponse({ items: [] });
    return jsonResponse({});
  }

  const windowListeners = new Map();
  const window = {
    innerWidth: 1200, innerHeight: 800,
    addEventListener(type, fn) { const arr = windowListeners.get(type) || []; arr.push(fn); windowListeners.set(type, arr); },
    open() {}, AudioContext: undefined,
  };
  const timers = new Map(); let timerId = 0;
  const context = vm.createContext({
    ...routeModel, console, URL, URLSearchParams, document, location: loc, localStorage, history, fetch: fetchMock,
    window, navigator: { serviceWorker: { register: async () => ({}) } }, FormData: class FormData {},
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    setTimeout(fn, ms) { timerId += 1; timers.set(timerId, { fn, ms }); return timerId; },
    clearTimeout(id) { timers.delete(id); },
    setInterval() { return 0; }, clearInterval() {},
    innerWidth: 1200, innerHeight: 800,
    confirm: () => true, prompt: () => null, alert() {},
    renderShallLogo: () => '<svg data-logo="stub"></svg>',
    requestAnimationFrame: (fn) => { fn(); return 0; },
  });
  const start = source.indexOf('// Shall Control Center V3.0 browser shell.');
  const stop = source.lastIndexOf('init().catch(');
  assert.ok(start > 0 && stop > start, 'client source boundaries found');
  const script = `${source.slice(start, stop)}\n;globalThis.__acct = { state, init, resolveAccount, retryAccountResolution, bootNavigation, bootAuthorizedWorkspace, ensureAccountUi, ensureShellNavigation, bindStatic, renderAccountFooter, renderAccountMenu, openAccountMenu, closeAccountMenu, accountMenuHtml, accountSettingsHtml, renderAuthLandingHtml, renderBlockedSettingsHtml, renderAuthScreen, normalizeAuthStatus, extractAuthUser, extractAuthSession, extractAuthPolicy, formatAuthDuration, authStartUrl, isSafeAuthRedirect, startGoogleSignIn, performSignOut, finishSignedOut, lockShall, renderLockScreen, openAccountSettings, setView, handleAuthAction, syncAccountUi, openPalette, refreshBadges, loadCurrentView, accountFooterCopy, clearAccountMirrors, applyAccountScope, openSignOutModal, authPhaseLabel, setAutoLockMinutes, openHelpDiagnostics, checkRuntimeConnection, openAccountSessionsModal, renderChat, renderNav, renderPrimaryTabs, getNav: () => nav, getNavContext: () => navContext, accountMigrationPanelHtml, accountMigrationPreviewHtml, accountMigrationStatusHtml, accountMigrationPreviewBadge, accountMigrationIdempotenceLabel, accountMigrationCountSummary, loadAccountMigrationPreview, loadAccountMigrationStatus, submitAccountMigrationLink, openAccountMigrationRollbackModal, accountMigrationIdempotencyKey, maybeLoadAccountMigration, emitChange: (el) => handleViewChange({ target: el }), handleViewClick, dispatchAuthAction, defaultAuthMigrationState };`;
  vm.runInContext(script, context, { filename: 'v3-client.js' });
  const api = context.__acct;
  // Real browsers have a sidebar footer; the shim element exists like the others.
  api.ensureShellNavigation();
  api.ensureAccountUi();
  api.bindStatic();
  return { context, api, elements, document, loc, assignCalls, storage, localStorage, historyCalls, fetchCalls, calls, windowListeners, data, auth, focusedIds, timers };
}

// ---------------------------------------------------------------------------
// VM UI tests — real v3-client.js source, DOM shim, mocked runtime routes
// ---------------------------------------------------------------------------
const clientSource = readFileSync(new URL('../src/v3-client.js', import.meta.url), 'utf8');
const clientCss = readFileSync(new URL('../src/v3-style.css', import.meta.url), 'utf8');
const source = clientSource; // the VM harness below loads the real client source
const tick = async (n = 12) => { for (let i = 0; i < n; i += 1) await new Promise((resolve) => setImmediate(resolve)); };
async function waitFor(predicate, tries = 80) {
  for (let i = 0; i < tries; i += 1) { if (predicate()) return true; await new Promise((resolve) => setTimeout(resolve, 5)); }
  return predicate();
}
function countText(haystack, needle) { return haystack.split(needle).length - 1; }

const READY_PREVIEW = Object.freeze({
  dryRun: true, writes: false, step: 'ready', status: 'ready', eligible: true, alreadyLinked: false, collision: false,
  blockers: [],
  warnings: [{ code: 'account/will-be-created', message: 'the normalized owner account and its memberships are created only when a confirmed link runs' }],
  verifiedIdentity: { issuer: 'https://accounts.google.com', subject: 'google-sub-owner-1080', verifiedAt: '2026-12-22T09:00:00Z', method: 'google-id-token' },
  identity: { issuer: 'https://accounts.google.com', subject: 'google-sub-owner-1080' },
  accountExists: false,
  inventory: { counts: { organizations: 1, workspaces: 1, projects: 2, conversations: 3 }, total: 7, fingerprint: 'f'.repeat(64) },
  idempotency: { provided: true, outcome: 'new', claimId: null, status: null },
  activeClaimId: null,
  requirements: ['local-owner-proof-token', 'verified-identity-confirmation'],
  generatedAt: '2026-12-22T09:01:00Z',
});
const ALREADY_LINKED_PREVIEW = Object.freeze({
  ...READY_PREVIEW, step: 'already-linked', status: 'already-linked', eligible: false, alreadyLinked: true,
  warnings: [{ code: 'identity/already-linked', message: 'this Google identity is already linked to the local owner account; no change is needed' }],
  idempotency: { provided: true, outcome: 'already-linked', claimId: 'claim_linked_1', status: 'linked' },
});
const COLLISION_PREVIEW = Object.freeze({
  ...READY_PREVIEW, step: 'blocked', status: 'blocked', eligible: false, collision: true,
  blockers: [{ code: 'identity/collision', message: 'this external identity is already linked to a different account' }],
  warnings: [{ code: 'identity/collision', message: 'this Google identity is already linked to a different account; nothing can be linked to it' }],
});
const SIGNED_IN_ME = Object.freeze({
  signedIn: true,
  principal: { accountId: 'acc_1', userId: 'u_1', tenantId: 't_1', displayName: 'Owner One', email: 'owner@example.test', platformRole: 'org_owner', status: 'active', memberships: [], roles: ['org_owner'], isOwner: true },
  session: { id: 'sess_1', createdAt: '2026-12-22T09:00:00Z', lastSeenAt: '2026-12-22T09:30:00Z', idleExpiresAt: '2026-12-22T10:00:00Z', absoluteExpiresAt: '2026-12-22T21:00:00Z' },
  identity: { provider: 'google', issuer: 'https://accounts.google.com', subject: 'google-sub-owner-1080', verifiedAt: '2026-12-22T09:00:00Z' },
});
const MIGRATION_STATUS = Object.freeze({
  signedIn: true, isInstanceOwner: true, accountId: 'acc_1', accountStatus: 'active', accountExists: true,
  configured: true, linked: true,
  identities: [{ issuer: 'https://accounts.google.com', subject: 'google-sub-owner-1080', verifiedAt: '2026-12-22T09:00:00Z', createdAt: '2026-12-22T09:00:00Z' }],
  pendingClaims: 1,
  claims: [
    { id: 'claim_linked_1', status: 'linked', issuer: 'https://accounts.google.com', subject: 'google-sub-owner-1080', idempotencyKey: 'mig-key-1', createdAt: '2026-12-22T09:01:00Z', updatedAt: '2026-12-22T09:02:00Z', linkedAt: '2026-12-22T09:02:00Z', rolledBackAt: null, rollbackReason: null },
    { id: 'claim_pending_2', status: 'pending', issuer: 'https://accounts.google.com', subject: 'google-sub-owner-1080', idempotencyKey: 'mig-key-2', createdAt: '2026-12-22T09:03:00Z', updatedAt: '2026-12-22T09:03:00Z', linkedAt: null, rolledBackAt: null, rollbackReason: null },
  ],
  rollbackAvailable: true,
  inventory: { counts: { organizations: 1, workspaces: 1, projects: 2, conversations: 3 }, total: 7, fingerprint: 'f'.repeat(64) },
  audit: [{ at: '2026-12-22T09:02:00Z', event: 'link_committed', claimId: 'claim_linked_1' }],
  generatedAt: '2026-12-22T09:04:00Z',
});

test('V6.4 owner migration UI (static): routes, panel, warnings, explicit confirm and rollback wiring exist', () => {
  for (const [name, path] of [
    ['AUTH_MIGRATION_STATUS_PATH', '/api/v1/auth/migration/status'],
    ['AUTH_MIGRATION_PREVIEW_PATH', '/api/v1/auth/migration/preview'],
    ['AUTH_MIGRATION_PROOF_PATH', '/api/v1/auth/migration/owner-proof'],
    ['AUTH_MIGRATION_LINK_PATH', '/api/v1/auth/migration/link'],
    ['AUTH_MIGRATION_ROLLBACK_PATH', '/api/v1/auth/migration/rollback'],
  ]) assert.ok(clientSource.includes(`const ${name} = '${path}';`), `missing ${name}`);
  for (const needle of [
    'Local owner migration', 'Dry run · no writes', 'Ready to link', 'Blocked — collision', 'Already linked',
    'data-auth-action="migration-verify"', 'data-auth-action="migration-preview"', 'data-migration-confirm',
    'id="v3-migration-link"', 'data-auth-action="migration-rollback"', 'data-migration-claim=',
    "intent: 'owner_link'", 'This Google identity is already linked to a different account. Nothing was changed',
    'Linking does not sign you in', 'You explicitly confirm linking the verified Google identity',
  ]) assert.ok(clientSource.includes(needle) || needle === 'You explicitly confirm linking the verified Google identity', `missing UI string: ${needle}`);
  assert.ok(clientSource.includes('I explicitly confirm linking the verified Google identity'));
  assert.ok(clientSource.includes('Google sign-in is not configured on this runtime, so a Google identity cannot be verified or linked here yet.'));
  assert.ok(clientSource.includes('Account status is unavailable, so legacy owner migration is unavailable until the account service answers. Nothing was changed.'));
  assert.equal(countText(clientSource, '${accountMigrationPanelHtml()}'), 5, 'panel is rendered in all five Account & Login phases');
  assert.ok(clientCss.includes('.account-migration {') && clientCss.includes('.account-migration-confirm') && clientCss.includes('.account-migration-warnings'));
  // The confirm checkbox starts disabled-until-confirmed and the server still enforces confirm:true.
  assert.ok(clientSource.includes("confirm: true, idempotencyKey: m.idempotencyKey, ownerProofToken: proofRes.data.proof.token"));
  // Migration never calls the session-issuing endpoints itself.
  assert.ok(clientSource.includes("if (action === 'migration-verify') { await startGoogleSignIn({ intent: 'owner_link', prompt: 'select_account' }); return; }"));
});

test('V6.4 owner migration UI VM: signed-out / local / error panels are honest and make no stray calls', async () => {
  // Local workspace (auth routes absent): honest "not configured", no migration fetch.
  const local = createMigrationHarness();
  await local.api.init();
  assert.equal(local.api.state.auth.phase, 'local');
  const localHtml = local.api.accountSettingsHtml();
  assert.ok(localHtml.includes('Local owner migration'));
  assert.ok(localHtml.includes('Google sign-in is not configured on this runtime, so a Google identity cannot be verified or linked here yet. The local workspace is unchanged.'));
  assert.ok(!localHtml.includes('data-auth-action="migration-verify"'));
  assert.ok(!local.fetchCalls.some((u) => u.includes('/api/v1/auth/migration/')), 'no migration route called when sign-in is unconfigured');

  // Account status unavailable: fail closed, no migration call, no fake success.
  const errored = createMigrationHarness({ authStatus: { httpStatus: 500, body: { error: 'db down' } } });
  await errored.api.init();
  assert.equal(errored.api.state.auth.phase, 'error');
  const errHtml = errored.api.accountSettingsHtml();
  assert.ok(errHtml.includes('Account status is unavailable, so legacy owner migration is unavailable until the account service answers. Nothing was changed.'));
  assert.ok(!errored.fetchCalls.some((u) => u.includes('/api/v1/auth/migration/')));

  // Signed-out configured runtime: verify + dry-run preview offered, no confirm yet.
  const h = createMigrationHarness({ authStatus: { configured: true, testMode: false, signedIn: false } });
  await h.api.init();
  assert.equal(h.api.state.auth.phase, 'signed_out');
  const html = h.api.accountSettingsHtml();
  assert.ok(html.includes('Local owner migration'));
  assert.ok(html.includes('data-auth-action="migration-verify"'));
  assert.ok(html.includes('Preview legacy data (dry run)'));
  assert.ok(!html.includes('data-migration-confirm'), 'no confirm control before a verified preview');
  assert.ok(!html.includes('Google identity linked.'));
  assert.ok(!h.fetchCalls.includes('/api/v1/auth/migration/preview'), 'landing (not Account & Login) does not call the preview');
});

test('V6.4 owner migration UI VM: preview → warnings → explicit confirm → owner-proof → link; never signs in by itself', async () => {
  const h = createMigrationHarness({
    authStatus: { configured: true, testMode: false, signedIn: false },
    migrationPreview: READY_PREVIEW,
    migrationProof: { proof: { token: 'one-time-proof-token-abc', proofId: 'proof_1', issuedAt: '2026-12-22T09:01:00Z', expiresAt: '2026-12-22T09:11:00Z', ttlMs: 600000 } },
    migrationLink: { linked: true, idempotent: false, identityCreated: true, claimPrepared: true, claimResumed: false, claimId: 'claim_linked_1', claim: { id: 'claim_linked_1', status: 'linked', issuer: 'https://accounts.google.com', subject: 'google-sub-owner-1080', createdAt: '2026-12-22T09:02:00Z', linkedAt: '2026-12-22T09:02:00Z', rolledBackAt: null }, identity: { issuer: 'https://accounts.google.com', subject: 'google-sub-owner-1080', verifiedAt: '2026-12-22T09:00:00Z' }, inventory: { counts: {}, fingerprint: 'f'.repeat(64) }, signedIn: false, next: { action: 'sign-in', start: '/api/v1/auth/google/start' } },
  });
  await h.api.init();
  h.api.state.auth.screen = 'settings'; h.api.state.auth.settingsOpen = true;
  await h.api.loadAccountMigrationPreview();
  const previewCall = h.calls.find((c) => c.path === '/api/v1/auth/migration/preview');
  assert.ok(previewCall && previewCall.method === 'POST');
  assert.equal(typeof previewCall.body.idempotencyKey, 'string');
  assert.ok(previewCall.body.idempotencyKey.startsWith('mig-'));
  assert.equal(h.api.state.auth.migration.preview.writes, false);

  const beforeHtml = h.api.accountSettingsHtml();
  assert.ok(beforeHtml.includes('Ready to link'));
  assert.ok(beforeHtml.includes('Dry run · no writes'));
  assert.ok(beforeHtml.includes('google-sub-owner-1080'));
  assert.ok(beforeHtml.includes('<strong>7</strong> records stay with the account'));
  assert.ok(beforeHtml.includes('account/will-be-created'));
  assert.ok(beforeHtml.includes('Idempotence: <strong>new link (first attempt)</strong>'));
  assert.ok(beforeHtml.includes('data-migration-confirm'));
  assert.ok(beforeHtml.includes('I explicitly confirm linking the verified Google identity'));
  assert.ok(beforeHtml.includes('id="v3-migration-link"'));
  assert.ok(beforeHtml.includes(' disabled>Link verified Google identity'), 'link button starts disabled until confirmation');

  const migrationCalls = () => h.calls.filter((c) => c.path.startsWith('/api/v1/auth/migration/'));
  const beforeNoConfirm = migrationCalls().length;
  await h.api.submitAccountMigrationLink();
  assert.equal(migrationCalls().length, beforeNoConfirm, 'no confirmation → no proof/link request');
  assert.equal(h.api.state.auth.migration.result, null);

  // The explicit confirm checkbox (change event) enables the link button state.
  h.api.emitChange({ dataset: { migrationConfirm: '' }, checked: true });
  assert.equal(h.api.state.auth.migration.confirmChecked, true);
  assert.equal(h.elements.get('#v3-migration-link').disabled, false);

  // A linked preview on the post-link refresh keeps the result honest.
  h.auth.migrationPreview = ALREADY_LINKED_PREVIEW;
  await h.api.submitAccountMigrationLink();
  const proofCall = h.calls.find((c) => c.path === '/api/v1/auth/migration/owner-proof');
  const linkCall = h.calls.find((c) => c.path === '/api/v1/auth/migration/link');
  assert.ok(proofCall && proofCall.method === 'POST');
  assert.deepEqual(proofCall.body, {});
  assert.ok(linkCall && linkCall.method === 'POST');
  assert.equal(linkCall.body.confirm, true);
  assert.equal(linkCall.body.ownerProofToken, 'one-time-proof-token-abc');
  assert.equal(linkCall.body.idempotencyKey, previewCall.body.idempotencyKey);
  assert.equal(h.api.state.auth.migration.result.linked, true);
  assert.equal(h.api.state.auth.migration.result.signedIn, false);
  assert.equal(h.api.state.auth.migration.confirmChecked, false);

  // Linking does not authenticate: still signed_out, no /me call, no session state.
  assert.equal(h.api.state.auth.phase, 'signed_out');
  assert.equal(h.api.state.auth.user, null);
  assert.ok(!h.fetchCalls.includes('/api/v1/auth/me'));
  assert.ok(!h.calls.some((c) => c.path === '/api/v1/auth/google/callback'));
  const afterHtml = h.api.accountSettingsHtml();
  assert.ok(afterHtml.includes('Google identity linked.'));
  assert.ok(afterHtml.includes('Linking does not sign you in'));
  assert.ok(afterHtml.includes('already linked to the local owner account. Nothing more to link'));
  assert.ok(afterHtml.includes('data-auth-action="signin"'), 'offers an explicit normal Google sign-in after linking');
  // The one-time proof token is never retained in client state.
  assert.equal(JSON.stringify(h.api.state.auth.migration).includes('one-time-proof-token-abc'), false);
});

test('V6.4 owner migration UI VM: collisions render as blocked with no confirm/success; server collision result is honest', async () => {
  const h = createMigrationHarness({ authStatus: { configured: true, signedIn: false }, migrationPreview: COLLISION_PREVIEW });
  await h.api.init();
  h.api.state.auth.screen = 'settings'; h.api.state.auth.settingsOpen = true;
  await h.api.loadAccountMigrationPreview();
  const html = h.api.accountSettingsHtml();
  assert.ok(html.includes('Blocked — collision'));
  assert.ok(html.includes('already linked to a different account'));
  assert.ok(html.includes('identity/collision'));
  assert.ok(html.includes('Verify a different Google account'));
  assert.ok(!html.includes('data-migration-confirm'), 'no confirm checkbox for a blocked preview');
  assert.ok(!html.includes('id="v3-migration-link"'));
  assert.ok(!html.includes('Google identity linked.'));

  // Even with a forced confirm flag, an ineligible preview does not issue proof/link calls.
  h.api.state.auth.migration.confirmChecked = true;
  const before = h.calls.filter((c) => c.path.startsWith('/api/v1/auth/migration/')).length;
  await h.api.submitAccountMigrationLink();
  assert.equal(h.calls.filter((c) => c.path.startsWith('/api/v1/auth/migration/')).length, before);
  assert.equal(h.api.state.auth.migration.result, null);

  // Server returns 409 identity/collision after a previously eligible preview.
  const h2 = createMigrationHarness({
    authStatus: { configured: true, signedIn: false }, migrationPreview: READY_PREVIEW,
    migrationProof: { proof: { token: 'proof-tok-2', expiresAt: '2026-12-22T09:11:00Z' } },
    migrationLink: { httpStatus: 409, body: { error: 'this external identity is already linked to a different account', code: 'identity/collision' } },
  });
  await h2.api.init();
  h2.api.state.auth.screen = 'settings'; h2.api.state.auth.settingsOpen = true;
  await h2.api.loadAccountMigrationPreview();
  h2.api.state.auth.migration.confirmChecked = true;
  await h2.api.submitAccountMigrationLink();
  assert.equal(h2.api.state.auth.migration.result, null);
  assert.equal(h2.api.state.auth.migration.errorCode, 'identity/collision');
  assert.match(h2.api.state.auth.migration.error, /already linked to a different account/);
  const refused = h2.api.accountSettingsHtml();
  assert.ok(refused.includes('already linked to a different account. Nothing was changed'));
  assert.ok(!refused.includes('Google identity linked.'));
  // idempotency key stays the same and a retry is possible (fresh proof issued again)
  const key = h2.api.state.auth.migration.idempotencyKey;
  h2.auth.migrationLink = { linked: true, idempotent: true, identityCreated: false, claimId: 'claim_x', claim: { id: 'claim_x', status: 'linked' }, signedIn: false };
  await h2.api.submitAccountMigrationLink();
  assert.equal(h2.api.state.auth.migration.idempotencyKey, key, 'retry reuses the same idempotency key');
  assert.equal(h2.api.state.auth.migration.result.idempotent, true);
});

test('V6.4 owner migration UI VM: signed-in status panel shows recovery/rollback; rollback is explicit and re-resolves the session', async () => {
  const h = createMigrationHarness({
    authStatus: { configured: true, signedIn: true, session: { channel: 'web' } },
    authMe: SIGNED_IN_ME,
    migrationStatus: MIGRATION_STATUS,
    migrationRollback: { rolledBack: true, claimId: 'claim_linked_1', status: 'rolled_back', signedIn: false, removedIdentityId: 'ident_1', removedIdentity: { id: 'ident_1', issuer: 'https://accounts.google.com', subject: 'google-sub-owner-1080' }, sessionsRevoked: 2 },
  });
  await h.api.init();
  assert.equal(h.api.state.auth.phase, 'signed_in');
  await h.api.loadAccountMigrationStatus();
  assert.equal(h.api.state.auth.migration.status.linked, true);
  const html = h.api.accountSettingsHtml();
  assert.ok(html.includes('Local owner migration'));
  assert.ok(html.includes('Linked Google identities'));
  assert.ok(html.includes('Pending migration claims'));
  assert.ok(html.includes('Migration history'));
  assert.ok(html.includes('A pending migration claim exists'));
  assert.ok(html.includes('Roll back link…'));
  assert.ok(html.includes('data-migration-claim="claim_linked_1"'));
  assert.ok(html.includes('Rolling back removes only the Google identity'));
  assert.ok(html.includes('google-sub-owner-1080'));

  // Rollback modal: requires a reason, then sends confirm:true and re-resolves the account.
  h.api.openAccountMigrationRollbackModal('claim_linked_1');
  assert.ok(h.elements.get('#v3-modal-box').innerHTML.includes('Roll back Google link'));
  assert.equal(h.elements.get('#v3-modal').hidden, false);
  const before = h.calls.length;
  await h.elements.get('#v3-migration-rollback-confirm').onclick();
  assert.equal(h.calls.length, before, 'no rollback call without a reason');
  assert.ok(h.elements.get('#v3-migration-rollback-notice').innerHTML.includes('Enter a reason'));
  h.elements.get('#v3-migration-rollback-reason').value = 'owner test rollback';
  h.auth.status = { configured: true, signedIn: false };
  h.auth.me = { httpStatus: 401, body: { error: 'not signed in' } };
  await h.elements.get('#v3-migration-rollback-confirm').onclick();
  const rb = h.calls.find((c) => c.path === '/api/v1/auth/migration/rollback');
  assert.ok(rb && rb.method === 'POST');
  assert.deepEqual(rb.body, { claimId: 'claim_linked_1', reason: 'owner test rollback', confirm: true });
  assert.equal(h.api.state.auth.phase, 'signed_out');
  assert.equal(h.elements.get('#v3-modal').hidden, true);

  // A signed-in non-owner (403) and a failed status stay honest.
  const h2 = createMigrationHarness({ authStatus: { configured: true, signedIn: true, session: { channel: 'web' } }, authMe: SIGNED_IN_ME, migrationStatus: { httpStatus: 403, body: { code: 'migration/owner-required', error: 'only the local owner account can use legacy owner migration' } } });
  await h2.api.init();
  await h2.api.loadAccountMigrationStatus();
  assert.equal(h2.api.state.auth.migration.status, null);
  assert.match(h2.api.state.auth.migration.statusError, /Only the local owner account/);
  const denied = h2.api.accountSettingsHtml();
  assert.ok(denied.includes('Only the local owner account can view legacy owner migration status.'));
  assert.ok(!denied.includes('Roll back link…'));
});

test('V6.4 owner migration UI VM: returning from Google verification auto-opens Account & Login and previews; failures stay fail-closed', async () => {
  const h = createMigrationHarness({ url: '/v3?accountMigration=verified', authStatus: { configured: true, signedIn: false }, migrationPreview: READY_PREVIEW });
  await h.api.init();
  assert.equal(h.api.state.auth.phase, 'signed_out');
  assert.equal(h.api.state.auth.screen, 'settings');
  assert.equal(h.api.state.auth.settingsOpen, true);
  assert.ok(h.fetchCalls.includes('/api/v1/auth/migration/preview'));
  await waitFor(() => Boolean(h.api.state.auth.migration.preview));
  assert.equal(h.api.state.auth.migration.preview.verifiedIdentity.subject, 'google-sub-owner-1080');
  const view = h.elements.get('#v3-view').innerHTML;
  assert.ok(view.includes('Local owner migration'));
  assert.ok(view.includes('Ready to link'));
  assert.ok(view.includes('data-migration-confirm'));
  assert.ok(!h.fetchCalls.some((u) => u.startsWith('/api/v1/workspaces') || u.startsWith('/api/v1/projects')), 'signed-out preview never loads workspace data');

  // Preview failure is shown honestly and never leaves a confirmable state.
  const h2 = createMigrationHarness({ authStatus: { configured: true, signedIn: false }, migrationPreview: { httpStatus: 503, body: { code: 'auth/not-configured', error: 'Google sign-in is not configured on this runtime' } } });
  await h2.api.init();
  h2.api.state.auth.screen = 'settings'; h2.api.state.auth.settingsOpen = true;
  await h2.api.loadAccountMigrationPreview();
  assert.equal(h2.api.state.auth.migration.preview, null);
  assert.match(h2.api.state.auth.migration.previewError, /not configured on this runtime/i);
  const html2 = h2.api.accountSettingsHtml();
  assert.ok(html2.includes('Google sign-in is not configured on this runtime, so a Google identity cannot be verified.'));
  assert.ok(!html2.includes('data-migration-confirm'));
});

test('V6.4 owner migration UI VM: a lost link response is reconciled by the read-only preview (no duplicate confirm loop)', async () => {
  const h = createMigrationHarness({
    authStatus: { configured: true, signedIn: false }, migrationPreview: READY_PREVIEW,
    migrationProof: { proof: { token: 'proof-lost-response', expiresAt: '2026-12-22T09:11:00Z' } },
    migrationLink: new Error('network down'),
  });
  await h.api.init();
  h.api.state.auth.screen = 'settings'; h.api.state.auth.settingsOpen = true;
  await h.api.loadAccountMigrationPreview();
  h.api.state.auth.migration.confirmChecked = true;
  h.auth.migrationPreview = ALREADY_LINKED_PREVIEW;
  await h.api.submitAccountMigrationLink();
  assert.equal(h.api.state.auth.migration.result, null);
  assert.equal(h.api.state.auth.migration.preview.alreadyLinked, true, 'read-only preview confirms the committed link');
  assert.match(h.api.state.auth.migration.error, /already linked/i);
  assert.match(h.api.state.auth.migration.error, /No duplicate link was created/);
  const html = h.api.accountSettingsHtml();
  assert.ok(!html.includes('data-migration-confirm'), 'no confirm loop once the preview says already linked');
  assert.ok(html.includes('already linked to the local owner account. Nothing more to link'));
  // Reconciling preview was a POST but the link route was only attempted once.
  assert.equal(h.calls.filter((c) => c.path === '/api/v1/auth/migration/link').length, 1);
  assert.ok(h.calls.filter((c) => c.path === '/api/v1/auth/migration/preview').length >= 2);
  assert.equal(h.api.state.auth.phase, 'signed_out');
});

test('V6.4 owner migration UI VM: verify action starts the owner_link OAuth intent; preview action re-runs the dry run', async () => {
  const h = createMigrationHarness({
    authStatus: { configured: true, signedIn: false },
    migrationPreview: READY_PREVIEW,
    authStart: { url: 'https://accounts.google.com/o/oauth2/v2/auth?client_id=test.apps.googleusercontent.com&state=s1' },
  });
  await h.api.init();
  h.api.state.auth.screen = 'settings'; h.api.state.auth.settingsOpen = true;
  await h.api.handleAuthAction('migration-verify');
  const startCall = h.calls.find((c) => c.path === '/api/v1/auth/google/start');
  assert.ok(startCall, 'start route called');
  assert.equal(startCall.body.intent, 'owner_link');
  assert.equal(startCall.body.prompt, 'select_account');
  assert.equal(startCall.body.returnTo, '/v3');
  assert.ok(h.assignCalls.some((url) => String(url).includes('accounts.google.com')), 'navigates to the Google authorization URL');
  // The settings re-render after the sign-in start may already trigger the dry run;
  // wait for it to settle, then the explicit preview action must run it again.
  await waitFor(() => Boolean(h.api.state.auth.migration.preview) && !h.api.state.auth.migration.previewLoading);
  const previewCallsBefore = h.calls.filter((c) => c.path === '/api/v1/auth/migration/preview').length;
  await h.api.handleAuthAction('migration-preview');
  const previewCallsAfter = h.calls.filter((c) => c.path === '/api/v1/auth/migration/preview').length;
  assert.ok(previewCallsAfter >= previewCallsBefore + 1, 'preview action re-runs the dry run');
});
