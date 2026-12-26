// V7 runtime wiring vertical slice — C1 budget ledger, B4 run watchdog, C2
// hardware intelligence wired into createApp over the existing SQLite store.
//
// Every runtime below uses a temp SQLite FILE through all 70 migrations (no
// in-memory shortcut), deterministic injected clocks/seams and, for the auth
// cases, the loopback test IdP. No provider, external network, paid API or
// real host probe is called: the C2 host-facts/hardware seams are injected.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import {
  V7_RUNTIME_STATE_KEY, isPromptProgressStep, countPromptProgressTokens,
  collectHardwareJobs, buildHardwareSnapshot,
} from '../src/v7Runtime.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';

const T = (value) => Date.parse(value);
const BASE = T('2026-06-01T00:00:00Z');
const iso = (ms) => new Date(ms).toISOString();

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

function makeRuntime({
  dir = null, dbPath = null, now = BASE, hostFacts = () => ({}), ...extra
} = {}) {
  const effectiveDir = dir ?? mkdtempSync(join(tmpdir(), 'shall-v7-wiring-'));
  const clock = { now };
  const runtime = createApp({ localAIAdmissionMode: 'off', /* W876: this suite drives a stubbed worker / non-local gates; local-AI admission out of scope */
    dbPath: dbPath ?? join(effectiveDir, 'v7.db'),
    dataDir: effectiveDir,
    autoStartScheduler: false,
    v7Now: () => clock.now,
    v7HostResourceFacts: hostFacts,
    ...extra,
  });
  return { runtime, dir: effectiveDir, dbPath: dbPath ?? join(effectiveDir, 'v7.db'), clock };
}

function closeRuntime(ctx) {
  try { ctx.runtime?.db?.close(); } catch { /* already closed */ }
  try { rmSync(ctx.dir, { recursive: true, force: true }); } catch { /* ignore */ }
}

// ---------------------------------------------------------------------------
// Loopback IdP helpers (copied shape from v64-auth-route-gate.test.js; the IdP
// is imported only here and requires SHALL_TEST_ONLY_IDP=1 at call time).
// ---------------------------------------------------------------------------

const CLIENT_ID = '1234567890-w215test.apps.googleusercontent.com';
const CLIENT_SECRET = 'w215-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43167/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-owner-2151', email: 'w215-owner@example.invalid', email_verified: true,
  name: 'W215 Owner', picture: 'https://example.invalid/w215-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-second-2152', email: 'w215-second@example.invalid', email_verified: true,
  name: 'W215 Second', picture: 'https://example.invalid/w215-second.png',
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
      verifiedAt: new Date().toISOString(), method: 'w215-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId, issuer: ISSUER, subject,
    idempotencyKey: key ?? `w215-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w215-test-verified-identity' },
  });
}

function createSecondAccount(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const orgId = 'o_w215_second';
  const userId = 'u_w215_second_owner';
  const workspaceId = 'w_w215_second';
  const projectId = 'p_w215_second';
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
    .run(orgId, owner.tenant_id, 'W215 Second Org');
  runtime.db.prepare(`INSERT INTO users (id, tenant_id, email, display_name, role, status)
    VALUES (?,?,?,?,?,?)`)
    .run(userId, owner.tenant_id, 'w215-second@example.invalid', 'W215 Second Owner', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
    .run(orgId, userId, 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
    .run(workspaceId, orgId, 'W215 Second Workspace');
  runtime.db.prepare(`INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)`)
    .run(projectId, workspaceId, 'W215 Second Project', 'greenfield', 'active');
  return { orgId, userId, workspaceId, projectId };
}

async function createProject(runtime, name = 'V7 Wiring Project') {
  const res = await request(runtime.app, 'POST', '/api/v1/projects', {
    name, workspaceId: runtime.bootstrap.workspaceId,
  });
  assert.equal(res.status, 201, `project create failed: ${JSON.stringify(res.body)}`);
  return res.body.project.id;
}

// ---------------------------------------------------------------------------
// 1. C1 — durable budget ledger: limits, preflight, atomic reserve, reconcile,
//    real scope validation, spoof-ignored bodies, restart rehydration.
// ---------------------------------------------------------------------------

test('V7 C1 budget wiring: temp SQLite/70 migrations, limits, preflight, no double-spend, reconcile and restart persistence', async () => {
  const ctx = makeRuntime();
  let reopened = null;
  try {
    const { runtime } = ctx;
    const { app, db, bootstrap } = runtime;
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c, 70);
    const initialRow = db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(V7_RUNTIME_STATE_KEY);
    assert.ok(initialRow, 'v7 runtime state row exists in the existing workforce_settings KV seam at boot');
    assert.equal(JSON.parse(initialRow.value_json).schema, 'shall.v7Runtime.state.v1');

    // Empty ledger GET.
    let r = await request(app, 'GET', '/api/v1/v7/budget');
    assert.equal(r.status, 200);
    assert.equal(r.body.budget.limits.length, 0);
    assert.equal(r.body.budget.currency, 'USD');
    assert.equal(r.body.budget.timezone, 'UTC');

    // Limit create with spoofed identity fields: identity claims are ignored.
    r = await request(app, 'POST', '/api/v1/v7/budget/limits', {
      scope: 'workspace', scopeId: bootstrap.workspaceId,
      dailyMinor: 100, monthlyMinor: 500, resetTimezone: 'UTC', softWarnRatio: 0.8,
      ownerId: 'someone-else', actorId: 'someone-else', tenantId: 't_spoof',
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const limit = r.body.limit;
    assert.equal(limit.scope, 'workspace');
    assert.equal(limit.scopeId, bootstrap.workspaceId);
    assert.equal(limit.ownerId, undefined);
    assert.equal(limit.dailyMinor, 100);

    // Real scope validation: unknown workspace / unknown scope key / empty scope.
    r = await request(app, 'POST', '/api/v1/v7/budget/limits', { scope: 'workspace', scopeId: 'w_does_not_exist', dailyMinor: 100 });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'v7/invalid-scope');
    r = await request(app, 'POST', '/api/v1/v7/budget/limits', { scope: 'project', scopeId: 'p_does_not_exist', dailyMinor: 100 });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'v7/invalid-scope');

    const budgetRequest = {
      scope: { workspaceId: bootstrap.workspaceId },
      category: 'cloud_job', pricing: 'fixed', estimatedMaxMinor: 60,
      estimatedMaxTokens: 10, estimatedMaxTimeMs: 50,
    };
    r = await request(app, 'POST', '/api/v1/v7/budget/preflight', { ...budgetRequest, scope: {} });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'v7/invalid-scope');
    r = await request(app, 'POST', '/api/v1/v7/budget/preflight', { ...budgetRequest, scope: { workspaceId: bootstrap.workspaceId, mysteryId: 'x' } });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'v7/invalid-scope');
    r = await request(app, 'POST', '/api/v1/v7/budget/preflight', { ...budgetRequest, scope: { workspaceId: 'w_does_not_exist' } });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'v7/invalid-scope');

    // Preflight is a pure check (no hold) and a body spoof is ignored.
    r = await request(app, 'POST', '/api/v1/v7/budget/preflight', {
      ...budgetRequest, ownerId: 'spoofed-owner', userId: 'spoofed-user',
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.decision.allowed, true);
    r = await request(app, 'GET', '/api/v1/v7/budget/reservations/outstanding');
    assert.equal(r.status, 200);
    assert.equal(r.body.outstanding.length, 0, 'preflight must not create an outstanding hold');

    // First reservation succeeds, the next identical one hits the cap.
    r = await request(app, 'POST', '/api/v1/v7/budget/reservations', { ...budgetRequest, userId: 'spoofed' });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.allowed, true);
    assert.match(r.body.reservationId, /^bgl-r-/);
    const first = r.body;
    r = await request(app, 'POST', '/api/v1/v7/budget/reservations', budgetRequest);
    assert.equal(r.status, 409);
    assert.equal(r.body.allowed, false);
    assert.equal(r.body.code, 'budget_exceeded');
    assert.equal(r.body.reservationId, undefined, 'denied reservation must not mint a hold');

    // Release and race two reserves: exactly one may win (atomic single-writer).
    r = await request(app, 'POST', `/api/v1/v7/budget/reservations/${first.reservationId}/release`, { reason: 'not dispatched' });
    assert.equal(r.status, 200);
    assert.equal(r.body.release.released, true);
    const [raceA, raceB] = await Promise.all([
      request(app, 'POST', '/api/v1/v7/budget/reservations', budgetRequest),
      request(app, 'POST', '/api/v1/v7/budget/reservations', budgetRequest),
    ]);
    const statuses = [raceA.status, raceB.status].sort((a, b) => a - b);
    assert.deepEqual(statuses, [201, 409], 'exactly one of two concurrent reserves may take the remaining headroom');
    const winner = raceA.status === 201 ? raceA.body : raceB.body;
    const loser = raceA.status === 409 ? raceA.body : raceB.body;
    assert.equal(loser.code, 'budget_exceeded');

    r = await request(app, 'GET', '/api/v1/v7/budget/reservations/outstanding');
    assert.equal(r.body.outstanding.length, 1);
    assert.equal(r.body.outstanding[0].id, winner.reservationId);
    assert.equal(r.body.outstanding[0].reserved.amountMinor, 60);

    // Reconcile the hold with measured actuals (spoof field stripped).
    r = await request(app, 'POST', `/api/v1/v7/budget/reservations/${winner.reservationId}/reconcile`, {
      actual: { amountMinor: 25, tokens: 10, timeMs: 20 }, kind: 'measured', ownerId: 'spoofed',
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.reconciliation.reconciled, true);
    assert.equal(r.body.reconciliation.released.amountMinor, 35);

    r = await request(app, 'GET', '/api/v1/v7/budget');
    const snapshot = r.body.budget.snapshot;
    assert.equal(snapshot.outstanding.count, 0);
    assert.equal(snapshot.totals.measuredMinor, 25);
    assert.equal(snapshot.complete, true);
    assert.equal(r.body.budget.limits.length, 1);

    // Headroom is now 75 (100 - 25): hold 70 for the restart-persistence proof.
    r = await request(app, 'POST', '/api/v1/v7/budget/reservations', {
      ...budgetRequest, estimatedMaxMinor: 70, estimatedMaxTokens: 10, estimatedMaxTimeMs: 30,
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const survivingReservation = r.body.reservationId;

    // Overrun must be explicit and rejected by default (409).
    r = await request(app, 'POST', `/api/v1/v7/budget/reservations/${survivingReservation}/reconcile`, {
      actual: { amountMinor: 90, tokens: 10, timeMs: 30 }, kind: 'measured',
    });
    assert.equal(r.status, 409);
    assert.equal(r.body.reconciliation.reconciled, false);
    assert.equal(r.body.reconciliation.code, 'actual_exceeds_reservation');

    // Close the first runtime completely and re-open the same SQLite file.
    const savedClock = ctx.clock.now;
    runtime.db.close();
    reopened = makeRuntime({ dir: ctx.dir, dbPath: ctx.dbPath, now: savedClock });
    const { runtime: rt2 } = reopened;
    assert.equal(rt2.db.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c, 70);

    r = await request(rt2.app, 'GET', '/api/v1/v7/budget');
    assert.equal(r.status, 200);
    assert.equal(r.body.budget.limits.length, 1);
    assert.equal(r.body.budget.snapshot.totals.measuredMinor, 25);
    assert.equal(r.body.budget.snapshot.outstanding.count, 1);
    assert.equal(r.body.budget.outstanding[0].id, survivingReservation);
    assert.equal(r.body.budget.snapshot.outstanding.amountMinor, 70);

    // The restored ledger still rejects a double-settlement.
    r = await request(rt2.app, 'POST', `/api/v1/v7/budget/reservations/${survivingReservation}/reconcile`, {
      actual: { amountMinor: 70, tokens: 10, timeMs: 30 }, kind: 'measured',
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.reconciliation.reconciled, true);
    r = await request(rt2.app, 'POST', `/api/v1/v7/budget/reservations/${survivingReservation}/reconcile`, {
      actual: { amountMinor: 0, tokens: 0, timeMs: 0 }, kind: 'measured',
    });
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'budget/reservation-not-outstanding');
  } finally {
    try { reopened?.runtime?.db?.close(); } catch { /* closed above */ }
    closeRuntime(ctx);
  }
});

test('V7 C1 budget wiring: paid API permission gates, unattended default zero, usage categories and scope cross-checks', async () => {
  const ctx = makeRuntime();
  try {
    const { app, db, bootstrap } = ctx.runtime;
    const projectId = await createProject(ctx.runtime);
    let r = await request(app, 'POST', '/api/v1/v7/budget/limits', {
      scope: 'project', scopeId: projectId, dailyMinor: 10000, dailyTokens: 1000, dailyTimeMs: 100000,
    });
    assert.equal(r.status, 201);

    const paidRequest = {
      scope: { workspaceId: bootstrap.workspaceId, projectId },
      category: 'prompt', pricing: 'fixed', estimatedMaxMinor: 5, usesPaidApi: true,
    };
    r = await request(app, 'POST', '/api/v1/v7/budget/preflight', paidRequest);
    assert.equal(r.status, 200);
    assert.equal(r.body.decision.allowed, false);
    assert.equal(r.body.decision.code, 'paid_api_permission_required');

    // Grant: server-bound grantedBy, body grantedBy spoof ignored.
    r = await request(app, 'POST', '/api/v1/v7/budget/billing-permissions', {
      scope: { workspaceId: bootstrap.workspaceId, projectId },
      expiresAt: ctx.clock.now + 3600_000, grantedBy: 'u_attacker', note: 'w215 fixture',
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.billingPermission.grantedBy, bootstrap.owner.id);
    const permissionId = r.body.billingPermission.id;
    assert.match(permissionId, /^bgl-p-/);

    r = await request(app, 'POST', '/api/v1/v7/budget/preflight', paidRequest);
    assert.equal(r.body.decision.allowed, true, JSON.stringify(r.body));

    // Revoke takes effect on the next request.
    r = await request(app, 'POST', `/api/v1/v7/budget/billing-permissions/${permissionId}/revoke`);
    assert.equal(r.status, 200);
    r = await request(app, 'POST', '/api/v1/v7/budget/preflight', paidRequest);
    assert.equal(r.body.decision.code, 'paid_api_permission_required');

    // Default unattended profile: zero additional paid spend until configured.
    const unattended = {
      scope: { workspaceId: bootstrap.workspaceId, projectId },
      category: 'cloud_job', pricing: 'fixed', estimatedMaxMinor: 5, unattended: true, profileId: 'overnight-test',
    };
    r = await request(app, 'POST', '/api/v1/v7/budget/preflight', unattended);
    assert.equal(r.body.decision.allowed, false);
    assert.equal(r.body.decision.code, 'unattended_additional_paid_disabled');
    r = await request(app, 'POST', '/api/v1/v7/budget/unattended-profiles', { id: 'overnight-test', additionalPaidLimitMinor: 0 });
    assert.equal(r.status, 201);
    r = await request(app, 'POST', '/api/v1/v7/budget/unattended-profiles', { id: 'overnight-test', additionalPaidLimitMinor: 50 });
    assert.equal(r.status, 201);
    r = await request(app, 'POST', '/api/v1/v7/budget/preflight', unattended);
    assert.equal(r.body.decision.allowed, true, JSON.stringify(r.body));

    // Variable pricing needs an explicit ceiling.
    r = await request(app, 'POST', '/api/v1/v7/budget/preflight', {
      scope: { workspaceId: bootstrap.workspaceId, projectId }, category: 'media_generation', pricing: 'variable',
    });
    assert.equal(r.body.decision.allowed, false);
    assert.equal(r.body.decision.code, 'specific_ceiling_required');

    // Scope cross-check: a project that is not in the named workspace is refused.
    db.prepare(`INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)`).run('w_w215_other', bootstrap.orgId, 'Other WS');
    db.prepare(`INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)`)
      .run('p_w215_other', 'w_w215_other', 'Other Project', 'greenfield', 'active');
    r = await request(app, 'POST', '/api/v1/v7/budget/preflight', {
      scope: { workspaceId: bootstrap.workspaceId, projectId: 'p_w215_other' },
      pricing: 'fixed', estimatedMaxMinor: 1,
    });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'v7/invalid-scope');

    // Quarantine of an expired hold turns it into unknown usage (never zero);
    // resolveUnknown appends a measured resolution.
    r = await request(app, 'POST', '/api/v1/v7/budget/reservations', {
      scope: { workspaceId: bootstrap.workspaceId, projectId }, category: 'tool_fee',
      pricing: 'fixed', estimatedMaxMinor: 10, ttlMs: 1000,
    });
    assert.equal(r.status, 201);
    const expiringId = r.body.reservationId;
    ctx.clock.now += 5000;
    r = await request(app, 'POST', '/api/v1/v7/budget/quarantine');
    assert.equal(r.status, 200);
    assert.ok(r.body.quarantine.quarantinedCount >= 1);
    r = await request(app, 'GET', '/api/v1/v7/budget');
    assert.equal(r.body.budget.snapshot.complete, false);
    assert.equal(r.body.budget.snapshot.totals.unknownAmountMinor, null);
    assert.ok(r.body.budget.snapshot.totals.unknownCount >= 1);
    const unknownEntry = ctx.runtime.v7Runtime.ledger.usageEntries().find((e) => e.kind === 'unknown');
    assert.ok(unknownEntry.id);
    r = await request(app, 'POST', `/api/v1/v7/budget/unknown/${unknownEntry.id}/resolve`, { kind: 'measured', amountMinor: 7 });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    r = await request(app, 'GET', '/api/v1/v7/budget');
    assert.equal(r.body.budget.snapshot.complete, true);
    assert.equal(r.body.budget.snapshot.totals.unknownAmountMinor, null, 'unknown amount stays null even after resolution');
  } finally { closeRuntime(ctx); }
});

// ---------------------------------------------------------------------------
// 2. Auth: 401 signed-out, 403 non-owner, owner allowed, spoof ignored.
// ---------------------------------------------------------------------------

test('V7 runtime routes: loopback-IdP configured auth gives 401 signed-out, 403 non-owner, owner 200/201, body spoof ignored', async () => {
  const provider = await startIdp();
  try {
    await withAuthEnv({
      ...googleEnv(provider), SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1',
    }, async () => {
      const dir = mkdtempSync(join(tmpdir(), 'shall-v7-auth-'));
      const clock = { now: BASE };
      const runtime = createApp({ localAIAdmissionMode: 'off', /* W876: this suite drives a stubbed worker / non-local gates; local-AI admission out of scope */
        dbPath: join(dir, 'v7-auth.db'), dataDir: dir, autoStartScheduler: false,
        authTestIdp: provider, v7Now: () => clock.now, v7HostResourceFacts: () => ({}),
      });
      try {
        await linkIdentity(runtime, { subject: OWNER_USER.sub });
        const second = createSecondAccount(runtime);
        await linkIdentity(runtime, { subject: SECOND_USER.sub, ownerUserId: second.userId });
        const owner = await signIn(runtime.app);
        const other = await signIn(runtime.app, { params: { test_user: '1' } });

        const protectedGets = ['/api/v1/v7/budget', '/api/v1/v7/watchdog', '/api/v1/v7/hardware', '/api/v1/v7/status'];
        // Signed-out: 401 on every owner route (GET + POST).
        for (const path of protectedGets) {
          const res = await runtime.app.request(`http://localhost${path}`);
          assert.equal(res.status, 401, path);
          assert.equal((await res.json()).code, 'auth/not-signed-in', path);
        }
        for (const [path, body] of [
          ['/api/v1/v7/budget/limits', { scope: 'workspace', scopeId: runtime.bootstrap.workspaceId, dailyMinor: 1 }],
          ['/api/v1/v7/budget/preflight', { scope: { workspaceId: runtime.bootstrap.workspaceId }, pricing: 'fixed', estimatedMaxMinor: 1 }],
          ['/api/v1/v7/watchdog/observations', { seq: 1, at: BASE, runId: 'x', provider: 'p' }],
          ['/api/v1/v7/hardware/profile', { profile: 'eco' }],
        ]) {
          const res = await requestWithCookie(runtime.app, 'POST', path, { body });
          assert.equal(res.status, 401, `signed-out POST ${path}`);
          assert.equal((await res.json()).code, 'auth/not-signed-in');
        }

        // Owner session is admitted.
        for (const path of protectedGets) {
          const res = await requestWithCookie(runtime.app, 'GET', path, { cookie: owner.cookie });
          assert.equal(res.status, 200, `owner GET ${path}: ${await res.clone().text()}`);
        }
        const limitBody = {
          scope: 'workspace', scopeId: runtime.bootstrap.workspaceId, dailyMinor: 100,
          ownerId: 'u_attacker', actorId: 'u_attacker', userId: 'u_attacker', tenantId: 't_attacker',
        };
        let res = await requestWithCookie(runtime.app, 'POST', '/api/v1/v7/budget/limits', { cookie: owner.cookie, body: limitBody });
        assert.equal(res.status, 201, JSON.stringify(await res.clone().json()));
        assert.equal((await res.json()).limit.scopeId, runtime.bootstrap.workspaceId);
        res = await requestWithCookie(runtime.app, 'POST', '/api/v1/v7/budget/preflight', {
          cookie: owner.cookie,
          body: { scope: { workspaceId: runtime.bootstrap.workspaceId }, pricing: 'fixed', estimatedMaxMinor: 10, ownerId: 'spoof' },
        });
        assert.equal(res.status, 200);
        assert.equal((await res.json()).decision.allowed, true);

        // A second account (valid session, not the instance owner) fails closed
        // on every V7 route, including with spoofed identity fields in the body.
        for (const path of protectedGets) {
          const res = await requestWithCookie(runtime.app, 'GET', path, { cookie: other.cookie });
          assert.equal(res.status, 403, `non-owner GET ${path}`);
          assert.equal((await res.json()).code, 'authz/route-not-wired');
        }
        for (const [path, body] of [
          ['/api/v1/v7/budget/limits', { ...limitBody, OwnerId: runtime.bootstrap.owner.id }],
          ['/api/v1/v7/budget/preflight', { scope: { workspaceId: runtime.bootstrap.workspaceId }, pricing: 'fixed', estimatedMaxMinor: 1, ownerId: runtime.bootstrap.owner.id }],
          ['/api/v1/v7/watchdog/observations', { seq: 1, at: BASE, runId: 'x', provider: 'p', ownerId: runtime.bootstrap.owner.id }],
          ['/api/v1/v7/hardware/profile', { profile: 'eco', ownerId: runtime.bootstrap.owner.id }],
        ]) {
          const res = await requestWithCookie(runtime.app, 'POST', path, { cookie: other.cookie, body });
          assert.equal(res.status, 403, `non-owner POST ${path}`);
          assert.equal((await res.json()).code, 'authz/route-not-wired');
        }
        // The forged non-owner mutation did not change the ledger.
        const budgetAfter = await (await requestWithCookie(runtime.app, 'GET', '/api/v1/v7/budget', { cookie: owner.cookie })).json();
        assert.equal(budgetAfter.budget.limits.length, 1);
        assert.equal(budgetAfter.budget.limits[0].dailyMinor, 100);
      } finally {
        try { runtime.db.close(); } catch { /* closed */ }
        rmSync(dir, { recursive: true, force: true });
      }
    });
  } finally {
    await provider.close();
  }
});

// ---------------------------------------------------------------------------
// 3. B4 — watchdog observations: idempotent seq, persisted events/state, no
//    automatic kill/reassign, survives restart.
// ---------------------------------------------------------------------------

test('V7 B4 watchdog wiring: observation API, seq idempotency/conflict, persisted events and restart rehydration', async () => {
  const policy = {
    heartbeatTimeoutMs: 100, noProgressTimeoutMs: 1000,
    baseBackoffMs: 10, backoffFactor: 2, maxBackoffMs: 100,
    maxRetriesPerRun: 2, globalRetryBudget: 4,
  };
  const ctx = makeRuntime({ v7WatchdogPolicy: policy });
  let reopened = null;
  try {
    const { runtime } = ctx;
    const { app } = runtime;
    let r = await request(app, 'GET', '/api/v1/v7/watchdog');
    assert.equal(r.status, 200);
    assert.equal(r.body.watchdog.runCount, 0);
    assert.equal(r.body.watchdog.eventCount, 0);

    const obs1 = {
      seq: 1, at: ctx.clock.now, runId: 'run-w215-1', provider: 'provider-a',
      heartbeatAt: ctx.clock.now, progressTokens: 5, sideEffectState: 'none',
    };
    r = await request(app, 'POST', '/api/v1/v7/watchdog/observations', obs1);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.decision.condition, 'healthy');
    assert.equal(r.body.decision.action, 'continue');

    // Exact replay: same decision, no new events, no seq bump.
    r = await request(app, 'POST', '/api/v1/v7/watchdog/observations', obs1);
    assert.equal(r.status, 200);
    assert.equal(r.body.decision.action, 'continue');
    assert.equal(r.body.events.length, 0);
    // Re-using seq 1 with different content is a conflict.
    r = await request(app, 'POST', '/api/v1/v7/watchdog/observations', { ...obs1, progressTokens: 6 });
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'watchdog/seq-conflict');

    // Advance past noProgressTimeoutMs with a FRESH heartbeat and no new
    // progress → stalled (heartbeat alone must not mask the stall).
    ctx.clock.now += 1100;
    const obs2 = {
      seq: 2, at: ctx.clock.now, runId: 'run-w215-1', provider: 'provider-a',
      heartbeatAt: ctx.clock.now, progressTokens: 5, sideEffectState: 'none',
    };
    r = await request(app, 'POST', '/api/v1/v7/watchdog/observations', obs2);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.decision.condition, 'stalled');
    // Retry is scheduled exactly as the pure policy says (1 budget unit).
    assert.equal(r.body.decision.action, 'retry');
    assert.ok(r.body.events.length > 0, 'transition events are emitted');
    assert.ok(r.body.events.some((e) => e.type === 'watchdog.retry_scheduled'));

    r = await request(app, 'GET', '/api/v1/v7/watchdog');
    assert.equal(r.body.watchdog.runCount, 1);
    assert.ok(r.body.watchdog.eventCount > 0);
    assert.equal(r.body.watchdog.runs[0].lastCondition, 'stalled');
    assert.equal(r.body.watchdog.runs[0].lastSeq, 2);
    assert.equal(r.body.watchdog.retryBudget.used, 1);
    const storedEvents = r.body.watchdog.events.length;

    // Pending backoff → wait without consuming budget.
    ctx.clock.now += 2;
    const obs3 = { ...obs2, seq: 3, at: ctx.clock.now, heartbeatAt: ctx.clock.now };
    r = await request(app, 'POST', '/api/v1/v7/watchdog/observations', obs3);
    assert.equal(r.status, 200);
    assert.equal(r.body.decision.action, 'wait');
    r = await request(app, 'GET', '/api/v1/v7/watchdog');
    assert.equal(r.body.watchdog.retryBudget.used, 1);
    assert.equal(r.body.watchdog.runs[0].lastSeq, 3);
    const eventsBeforeRestart = r.body.watchdog.eventCount;
    assert.ok(eventsBeforeRestart >= storedEvents);

    r = await request(app, 'GET', '/api/v1/v7/status');
    assert.equal(r.status, 200);
    assert.equal(r.body.ok, true);
    assert.equal(r.body.watchdog.runCount, 1);
    assert.equal(r.body.watchdog.retryBudget.used, 1);

    // Restart over the same SQLite file: state, seq and events are rehydrated.
    runtime.db.close();
    reopened = makeRuntime({ dir: ctx.dir, dbPath: ctx.dbPath, now: ctx.clock.now, v7WatchdogPolicy: policy });
    r = await request(reopened.runtime.app, 'GET', '/api/v1/v7/watchdog');
    assert.equal(r.status, 200);
    assert.equal(r.body.watchdog.runCount, 1);
    assert.equal(r.body.watchdog.runs[0].lastSeq, 3);
    assert.equal(r.body.watchdog.runs[0].lastCondition, 'stalled');
    assert.equal(r.body.watchdog.retryBudget.used, 1);
    assert.equal(r.body.watchdog.eventCount, eventsBeforeRestart);

    // Replay of seq 3 after restart is still idempotent; stale seq is ignored.
    r = await request(reopened.runtime.app, 'POST', '/api/v1/v7/watchdog/observations', obs3);
    assert.equal(r.status, 200);
    assert.equal(r.body.events.length, 0);
    r = await request(reopened.runtime.app, 'POST', '/api/v1/v7/watchdog/observations', obs1);
    assert.equal(r.status, 200);
    assert.equal(r.body.decision.action, 'ignore');
    assert.equal(r.body.decision.reason, 'stale_observation');
    assert.equal(r.body.events.length, 0);
  } finally {
    try { reopened?.runtime?.db?.close(); } catch { /* closed above */ }
    closeRuntime(ctx);
  }
});

// ---------------------------------------------------------------------------
// 4. B4 — real prompt_runs observation: real progress only, truthful side
//    effect state, automatic observation reports reassignAllowed:false.
// ---------------------------------------------------------------------------

test('V7 B4 prompt observation: only real progress advances tokens, heartbeat is durable, side-effect state is truthful and no reassignment is auto-allowed', async () => {
  const ctx = makeRuntime({
    v7WatchdogPolicy: { noProgressTimeoutMs: 1000, heartbeatTimeoutMs: 100, baseBackoffMs: 10, maxBackoffMs: 50 },
  });
  try {
    const { runtime } = ctx;
    const { app, db, bootstrap } = runtime;
    const projectId = await createProject(runtime);
    const now = ctx.clock.now;
    const steps = [
      { ts: iso(now), label: 'Prompt received', detail: 'fixture' },
      { ts: iso(now), label: 'Dispatch', detail: 'controlled local coding agent' },
      { ts: iso(now), label: 'Agent turn', detail: '1' },
      { ts: iso(now), label: 'Tool edit_file', detail: 'ok' },
      { ts: iso(now), label: 'Tool edit_file', detail: 'error: denied' },
      { ts: iso(now), label: 'Verification result', detail: 'exit 0' },
    ];
    db.prepare(`INSERT INTO prompt_runs (id, project_id, prompt_text, status, mode, lease_owner,
        heartbeat_at, started_at, updated_at, steps_json, attempts, context_json)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      'pr_v7_exec', projectId, 'synthetic prompt', 'running', 'execute', 'worker_w215',
      iso(now), iso(now), iso(now), JSON.stringify(steps), 1, '{}',
    );

    // Unit-level classification: only real completed progress counts.
    assert.equal(isPromptProgressStep(steps[3]), true);
    assert.equal(isPromptProgressStep(steps[4]), false, 'a failed tool call is not progress');
    assert.equal(isPromptProgressStep(steps[2]), false, 'a model turn is not progress');
    assert.equal(isPromptProgressStep(steps[0]), false, 'a log/setup line is not progress');
    assert.equal(countPromptProgressTokens(steps), 2);

    let r = await request(app, 'POST', '/api/v1/v7/watchdog/prompt-runs/pr_v7_exec/observe', {});
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.observation.progressTokens, 2);
    assert.equal(r.body.observation.provider, 'local-runtime');
    assert.equal(r.body.observation.heartbeatAt, now);
    assert.equal(r.body.observation.seq, 1);
    assert.equal(r.body.observation.sideEffectState, 'in_flight', 'execute mode has unresolved side effects while running');
    assert.equal(r.body.observation.reassignAllowed, false, 'no real fencing exists, so reassignment is never auto-allowed');
    assert.equal(r.body.decision.condition, 'healthy');

    r = await request(app, 'GET', '/api/v1/v7/watchdog');
    const run = r.body.watchdog.runs.find((entry) => entry.runId === 'pr_v7_exec');
    assert.ok(run);
    assert.equal(run.sideEffectState, 'in_flight');
    assert.equal(run.reassignAllowed, false);
    assert.equal(run.lastProgressTokens, 2);

    // Non-progress steps do not advance the counter even after time passes.
    ctx.clock.now += 200;
    db.prepare('UPDATE prompt_runs SET heartbeat_at = ?, updated_at = ?, steps_json = ? WHERE id = ?').run(
      iso(ctx.clock.now), iso(ctx.clock.now),
      JSON.stringify([...steps, { ts: iso(ctx.clock.now), label: 'Prompt received', detail: 'noise' }]),
      'pr_v7_exec',
    );
    r = await request(app, 'POST', '/api/v1/v7/watchdog/prompt-runs/pr_v7_exec/observe', {});
    assert.equal(r.status, 200);
    assert.equal(r.body.observation.progressTokens, 2);
    assert.equal(r.body.decision.condition, 'healthy');

    // After the no-progress timeout, with a fresh heartbeat and still
    // in-flight side effects: stall is detected but NO retry/reassign is
    // allowed — the watchdog must escalate instead.
    ctx.clock.now = now + 5000;
    db.prepare('UPDATE prompt_runs SET heartbeat_at = ?, updated_at = ? WHERE id = ?')
      .run(iso(ctx.clock.now), iso(ctx.clock.now), 'pr_v7_exec');
    r = await request(app, 'POST', '/api/v1/v7/watchdog/prompt-runs/pr_v7_exec/observe', {});
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.decision.condition, 'stalled');
    assert.equal(r.body.decision.action, 'escalate');
    assert.match(String(r.body.decision.reason), /^side_effect_/);
    assert.equal(r.body.decision.reassign?.allowed, false, 'no reassignment allowed while side effects are unreconciled');
    assert.ok(Array.isArray(r.body.decision.diagnostics.blockedReasons));

    // Outcome: a completed execute run reports a new real-progress milestone
    // (the verified implementation step is appended before the worker returns),
    // so the stalled classification clears; success + reconciled is recorded.
    const finalSteps = JSON.parse(db.prepare('SELECT steps_json FROM prompt_runs WHERE id = ?').get('pr_v7_exec').steps_json);
    finalSteps.push({ ts: iso(ctx.clock.now), label: 'Verified implementation', detail: '1 file(s) changed · tests exit 0' });
    db.prepare('UPDATE prompt_runs SET steps_json = ? WHERE id = ?').run(JSON.stringify(finalSteps), 'pr_v7_exec');
    r = { body: runtime.v7Runtime.observePromptOutcome('pr_v7_exec', { status: 'completed' }) };
    assert.equal(r.body.observation.progressTokens, 3);
    assert.equal(r.body.observation.success, true);
    assert.equal(r.body.observation.sideEffectState, 'reconciled');
    // The run is older than the no-progress horizon but just made real
    // progress, so the correct classification is long_build (never stalled).
    assert.equal(r.body.decision.condition, 'long_build');
    assert.equal(r.body.decision.action, 'continue');

    // A read-only ask run is side-effect free from the start.
    db.prepare(`INSERT INTO prompt_runs (id, project_id, prompt_text, status, mode, lease_owner,
        heartbeat_at, started_at, updated_at, steps_json, attempts, context_json)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      'pr_v7_ask', projectId, 'synthetic question', 'running', 'ask', 'worker_w215',
      iso(ctx.clock.now), iso(ctx.clock.now), iso(ctx.clock.now),
      JSON.stringify([{ ts: iso(ctx.clock.now), label: 'Answered', detail: 'done' }]), 1, '{}',
    );
    r = await request(app, 'POST', '/api/v1/v7/watchdog/prompt-runs/pr_v7_ask/observe', {});
    assert.equal(r.status, 200);
    assert.equal(r.body.observation.sideEffectState, 'none');
    assert.equal(r.body.observation.progressTokens, 1);

    // An unknown prompt id is a 404, not an invented observation.
    r = await request(app, 'POST', '/api/v1/v7/watchdog/prompt-runs/pr_missing/observe', {});
    assert.equal(r.status, 404);
    assert.equal(r.body.code, 'v7/not-found');

    // 'observe-active' samples every durable running prompt row.
    r = await request(app, 'POST', '/api/v1/v7/watchdog/observe-active', {});
    assert.equal(r.status, 200);
    assert.ok(Array.isArray(r.body.results));
    assert.ok(r.body.results.some((entry) => entry.runId === 'pr_v7_ask' && entry.ok === true));
  } finally { closeRuntime(ctx); }
});

// ---------------------------------------------------------------------------
// 5. B4 — the real scheduler worker wrapper + pushStep hook emit observations.
// ---------------------------------------------------------------------------

test('V7 B4 scheduler hook: a real scheduler claim emits a start observation and a terminal outcome observation; nothing is killed or reassigned', async () => {
  let releaseWorker = null;
  const gate = new Promise((resolve) => { releaseWorker = resolve; });
  let startedWorker = null;
  const workerStarted = new Promise((resolve) => { startedWorker = resolve; });
  const dir = mkdtempSync(join(tmpdir(), 'shall-v7-hook-'));
  const runtime = createApp({ localAIAdmissionMode: 'off', /* W876: this suite drives a stubbed worker / non-local gates; local-AI admission out of scope */
    dbPath: join(dir, 'v7-hook.db'), dataDir: dir,
    autoStartScheduler: true,
    v7HostResourceFacts: () => ({}),
    v7WatchdogTickMs: 0, // no background timer; deterministic manual sampling
    scheduler: {
      pollMs: 20, heartbeatMs: 50, leaseMs: 500, monitorMs: 20,
      worker: async () => {
        startedWorker();
        await gate;
        return { status: 'completed' };
      },
    },
  });
  try {
    const projectId = await createProject(runtime);
    const created = await request(runtime.app, 'POST', '/api/v1/prompts', { projectId, promptText: 'synthetic hooked prompt' });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const promptId = created.body.id ?? created.body.prompt?.id;
    assert.ok(promptId, 'prompt id');
    await Promise.race([
      workerStarted,
      new Promise((_, reject) => setTimeout(() => reject(new Error('scheduler did not claim the prompt')), 4000)),
    ]);

    // Wrap-up observation from the claim exists before the worker finished.
    const status = runtime.v7Runtime.watchdogStatus();
    const run = status.runs.find((entry) => entry.runId === promptId);
    assert.ok(run, 'claim observation recorded for the claimed prompt');
    assert.equal(run.lastSeq, 1);
    assert.equal(run.reassignAllowed, false);
    assert.equal(run.sideEffectState, 'none', 'default ask mode is read-only');

    // The scheduler's real heartbeat is visible in the DB and is sampled.
    await new Promise((resolve) => setTimeout(resolve, 120));
    const hbRow = runtime.db.prepare('SELECT heartbeat_at FROM prompt_runs WHERE id = ?').get(promptId);
    assert.ok(hbRow.heartbeat_at, 'scheduler heartbeat_at is persisted');
    const observed = runtime.v7Runtime.observePromptRun(promptId);
    assert.equal(observed.observation.seq, 2);
    assert.equal(observed.observation.heartbeatAt, Date.parse(hbRow.heartbeat_at));
    assert.equal(observed.observation.progressTokens, 0);

    // Non-progress step hook: no observation created.
    const before = runtime.v7Runtime.watchdogStatus().runs.find((entry) => entry.runId === promptId).lastSeq;
    assert.equal(runtime.v7Runtime.notePromptStep(promptId, 'Agent turn', '1'), null);
    assert.equal(runtime.v7Runtime.watchdogStatus().runs.find((entry) => entry.runId === promptId).lastSeq, before);

    releaseWorker();
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      const row = runtime.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(promptId);
      if (row.status === 'completed') break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.equal(runtime.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(promptId).status, 'completed');

    const finalStatus = runtime.v7Runtime.watchdogStatus();
    const finalRun = finalStatus.runs.find((entry) => entry.runId === promptId);
    assert.ok(finalRun.lastSeq >= 3, 'terminal outcome observation was appended');
    assert.equal(finalRun.lastDecision.condition, 'healthy');
    assert.equal(finalRun.lastDecision.action, 'continue');
    assert.equal(finalRun.lastCondition, 'healthy');
    assert.equal(finalRun.retriesUsed, 0);
    assert.equal(finalRun.reassignmentsUsed, 0);
    // A decision is pure data; the prompt row still exists exactly once and no
    // kill/cancel was signalled by the wiring.
    assert.equal(runtime.db.prepare('SELECT COUNT(*) AS c FROM prompt_runs WHERE id = ?').get(promptId).c, 1);
    assert.equal(runtime.db.prepare('SELECT cancel_requested FROM prompt_runs WHERE id = ?').get(promptId).cancel_requested, 0);
  } finally {
    try { await runtime.scheduler.stop({ timeoutMs: 1000 }); } catch { /* best effort */ }
    try { runtime.db.close(); } catch { /* closed */ }
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 6. C2 — hardware intelligence from injected real-fact shape + scheduler jobs
//    + model list; missing metrics fail safe; profile/state persist.
// ---------------------------------------------------------------------------

test('V7 C2 hardware wiring: missing host facts fail safe, complete facts drive caps/admission, profile+state persist and explain throttles', async () => {
  const facts = { current: {} };
  const loadedModels = { current: null };
  const ctx = makeRuntime({
    hostFacts: () => facts.current,
    v7HardwareLoadedModels: () => loadedModels.current,
  });
  let reopened = null;
  try {
    const { runtime } = ctx;
    const { app, db, bootstrap } = runtime;

    // 1) Missing required facts: honest unavailable + fail-safe concurrency 0.
    let r = await request(app, 'GET', '/api/v1/v7/hardware');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    let hw = r.body.hardware;
    assert.equal(hw.failSafe.active, true);
    assert.equal(hw.limits.maxConcurrency, 0);
    assert.equal(hw.factsComplete, false);
    assert.ok(hw.missingRequiredMetrics.includes('cpu'));
    assert.equal(hw.availability.cpu, 'unavailable');
    assert.equal(hw.availability.gpu, 'unavailable');
    assert.ok(hw.explanations.some((entry) => entry.code === 'facts-incomplete'));
    assert.equal(hw.policy.advisoryOnly, true);
    assert.equal(hw.policy.neverKillsProcesses, true);
    assert.equal(hw.policy.cloudFallback, 'disabled');

    // 2) Complete real-fact-shaped snapshot + real scheduler jobs + model list.
    const projectId = await createProject(runtime);
    db.prepare(`INSERT INTO prompt_runs (id, project_id, prompt_text, status, mode, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?)`).run('pr_v7_hw_queued', projectId, 'queued fixture', 'queued', 'ask', iso(ctx.clock.now), iso(ctx.clock.now));
    const schedulerJobs = collectHardwareJobs(db);
    assert.ok(schedulerJobs.some((job) => job.id === 'pr_v7_hw_queued' && job.state === 'queued'), 'scheduler jobs come from durable prompt_runs');

    facts.current = {
      cpuCount: 8, loadAverage1m: 1.2,
      totalMemoryBytes: 32 * 1024 ** 3, availableMemoryBytes: 20 * 1024 ** 3,
      memoryPressure: { level: 'normal' }, swapUsedBytes: 0, swapTotalBytes: 2 * 1024 ** 3,
      thermal: 'nominal', diskFreeBytes: 200 * 1024 ** 3, diskTotalBytes: 500 * 1024 ** 3,
      power: { onAc: true }, battery: { present: false },
      host: { cpuModel: 'Synthetic CPU', os: 'synthetic-os', architecture: 'arm64' },
    };
    loadedModels.current = [{ id: 'synthetic-model', owner: 'shall', managed: true, idle: true, busy: false, pinned: false, state: 'loaded', bytes: 1024 ** 3 }];
    r = await request(app, 'GET', '/api/v1/v7/hardware');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    hw = r.body.hardware;
    assert.equal(hw.factsComplete, true);
    assert.equal(hw.failSafe.active, false);
    assert.equal(hw.availability.cpu, 'available');
    assert.equal(hw.availability.modelResidency, 'available');
    assert.equal(hw.host.cpu.cores, 8);
    assert.equal(hw.host.memory.totalBytes, 32 * 1024 ** 3);
    assert.equal(hw.host.identity.cpuModel, 'Synthetic CPU');
    assert.equal(hw.models.loadedCount, 1);
    assert.equal(hw.context.jobs, 1);
    assert.equal(hw.context.loadedModelsProvided, true);
    const admission = hw.builds.admission.find((entry) => entry.id === 'pr_v7_hw_queued');
    assert.ok(admission, 'queued scheduler job appears in the hardware admission queue');
    assert.ok(['start', 'defer'].includes(admission.decision));
    assert.ok(Array.isArray(hw.explanations));

    // Relaxation is hysteresis-bound: the improved target must be sustained
    // for recoverySustainMs before the previous fail-safe cap lifts.
    assert.equal(hw.limits.maxConcurrency, 0, 'recovery is pending, not instant');
    assert.equal(hw.transition.type, 'pending-recovery');
    ctx.clock.now += 121_000;
    r = await request(app, 'GET', '/api/v1/v7/hardware');
    assert.equal(r.status, 200);
    hw = r.body.hardware;
    assert.ok(hw.limits.maxConcurrency > 0, 'sustained recovery raises the advisory concurrency cap');
    assert.equal(hw.transition.type, 'recovery');

    // 3) Profile change is validated, applied and persisted with state.
    r = await request(app, 'POST', '/api/v1/v7/hardware/profile', { profile: 'not-a-profile' });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'v7/invalid-profile');
    r = await request(app, 'POST', '/api/v1/v7/hardware/profile', { profile: 'eco', ownerId: 'spoof' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.hardware.profile.requested, 'eco');
    assert.ok(r.body.hardware.limits.maxConcurrency <= 1);
    const stored = JSON.parse(db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(V7_RUNTIME_STATE_KEY).value_json);
    assert.equal(stored.hardware.profile, 'eco');
    assert.ok(stored.hardware.state, 'hardware state is persisted for hysteresis/cooldown continuity');
    assert.equal(stored.hardware.state.requestedProfile, 'eco');

    // 4) Restart: persisted profile + state are reloaded and continue to apply.
    runtime.db.close();
    reopened = makeRuntime({
      dir: ctx.dir, dbPath: ctx.dbPath, now: ctx.clock.now,
      hostFacts: () => facts.current,
      v7HardwareLoadedModels: () => loadedModels.current,
    });
    r = await request(reopened.runtime.app, 'GET', '/api/v1/v7/hardware');
    assert.equal(r.status, 200);
    assert.equal(r.body.hardware.profile.requested, 'eco');
    assert.equal(r.body.hardware.state.requestedProfile, 'eco');

    // 5) Degrading facts again fails safe immediately (tightening is immediate).
    facts.current = {};
    r = await request(reopened.runtime.app, 'GET', '/api/v1/v7/hardware');
    assert.equal(r.status, 200);
    assert.equal(r.body.hardware.failSafe.active, true);
    assert.equal(r.body.hardware.limits.maxConcurrency, 0);
    assert.equal(r.body.hardware.factsComplete, false);
    for (const entry of r.body.hardware.builds.admission) {
      assert.equal(entry.decision, 'defer');
    }
  } finally {
    try { reopened?.runtime?.db?.close(); } catch { /* closed above */ }
    closeRuntime(ctx);
  }
});

test('V7 C2 hardware adapter helpers: missing metrics stay missing; loadedModels absence blocks only model operations; snapshot builder maps flat facts', () => {
  const snapMissing = buildHardwareSnapshot({}, {});
  assert.deepEqual(snapMissing, {});
  const snap = buildHardwareSnapshot({
    cpuCount: 4, loadAverage1m: 0.5, totalMemoryBytes: 8 * 1024 ** 3, freeMemoryBytes: 2 * 1024 ** 3,
    availableMemoryBytes: 6 * 1024 ** 3, memoryPressure: { level: 'normal' }, swapUsedBytes: 1,
    swapTotalBytes: 2 * 1024 ** 3, thermal: 'nominal', diskFreeBytes: 100 * 1024 ** 3,
    diskTotalBytes: 200 * 1024 ** 3, power: { onAc: true }, battery: { present: false },
  }, { jobs: [], loadedModels: [] });
  assert.equal(snap.freeMemoryBytes, 6 * 1024 ** 3, 'available/reclaimable memory is preferred when present');
  assert.equal(snap.activeBuilds.length, 0);
  assert.equal(snap.loadedModels.length, 0);
});
