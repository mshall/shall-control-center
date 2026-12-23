// V7.1 P0-12 — durable owner-controlled qualification runtime tests.
//
// REAL createApp routes against a temp SQLite DB (the full 68 migrations are
// applied by createApp), a fake v7Now clock, a loopback IdP owner session and
// deterministic host/backup fixtures. Pure qualificationRunner time rules are
// exercised through the runtime; no real qualification day is ever claimed.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import {
  validateQualificationScope,
  normalizeQualificationFlags,
  effectiveFlagsFromReadiness,
  sealQualificationRuntimeState,
  verifyQualificationRuntimeState,
  V7_QUALIFICATION_STATE_KEY,
} from '../src/qualificationRuntime.js';
import {
  QUALIFICATION_CASES,
  QUALIFICATION_WINDOW_IDS,
} from '../../../packages/shall-product/src/qualificationRunner.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';

const MIN = 60 * 1000;
const DAY = 24 * 60 * MIN;

// Deterministic flags for this test file only: remove ambient SHALL_* switches
// that would otherwise change createApp option/env defaults (restored on exit).
const ENV_KEYS = [
  'SHALL_V7_HARDWARE_ENFORCEMENT', 'SHALL_V7_BUDGET_ENFORCEMENT', 'SHALL_V7_WATCHDOG_ADMISSION_BLOCK',
  'SHALL_NIGHT_SHIFT_EXECUTOR', 'SHALL_V7_HARDWARE_UNLOAD', 'SHALL_V7_EGRESS_ENFORCEMENT',
  'SHALL_V7_UNIFIED_SPENDING', 'SHALL_V7_HARDWARE_UNLOAD_TIMEOUT_MS', 'SHALL_V7_HARDWARE_PROFILE',
  'SHALL_SCHEDULE_EXECUTOR', 'SHALL_V7_WATCHDOG_TICK_MS', 'SHALL_V7_BUDGET_CURRENCY', 'SHALL_V7_BUDGET_TIMEZONE',
  'SHALL_V7_QUALIFICATION_TICK', 'SHALL_V7_QUALIFICATION_BUILD_ID',
];
const savedEnv = new Map(ENV_KEYS.map((key) => [key, process.env[key]]));
for (const key of ENV_KEYS) delete process.env[key];
after(() => {
  for (const key of ENV_KEYS) {
    if (savedEnv.get(key) === undefined) delete process.env[key];
    else process.env[key] = savedEnv.get(key);
  }
});

const HW_FACTS = Object.freeze({
  cpuCount: 8, loadAverage1m: 1.2,
  totalMemoryBytes: 32 * 1024 ** 3, availableMemoryBytes: 20 * 1024 ** 3,
  memoryPressure: { level: 'normal' }, swapUsedBytes: 0, swapTotalBytes: 2 * 1024 ** 3,
  thermal: 'nominal', diskFreeBytes: 200 * 1024 ** 3, diskTotalBytes: 500 * 1024 ** 3,
  power: { onAc: true, lowPowerMode: false }, battery: { present: false },
});

const iso = (ms) => new Date(ms).toISOString();
const SYNTHETIC_SCOPE = Object.freeze({
  synthetic: true,
  disposable: true,
  label: 'W276 synthetic/disposable qualification fixtures only',
  workspaceId: 'w_w276_synthetic',
  projects: ['p_w276_synthetic_a', 'p_w276_synthetic_b'],
});

function bootRuntime({ clockStart, ...extra } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w276-qual-'));
  const clock = { now: clockStart ?? Date.now() };
  const runtime = createApp({
    dbPath: join(dir, 'v7-qualification.db'), dataDir: dir, autoStartScheduler: false,
    v7Now: () => clock.now, v7WatchdogTickMs: 0,
    v7HostResourceFacts: () => ({ ...HW_FACTS }),
    v7HardwareJobs: [], v7HardwareLoadedModels: [], v7HardwareProfile: 'balanced',
    ...extra,
  });
  return { runtime, dir, clock };
}
function closeRuntime(ctx) {
  try { if (ctx?.runtime?.scheduleTickTimer) clearInterval(ctx.runtime.scheduleTickTimer); } catch { /* ignore */ }
  try { ctx?.runtime?.scheduler?.stop?.(); } catch { /* ignore */ }
  try { ctx?.runtime?.db?.close(); } catch { /* already closed */ }
  try { if (ctx?.dir) rmSync(ctx.dir, { recursive: true, force: true }); } catch { /* ignore */ }
}

async function req(app, method, path, body, cookie) {
  const init = { method, headers: {} };
  if (cookie) init.headers.cookie = cookie;
  if (body !== undefined) { init.headers['content-type'] = 'application/json'; init.body = JSON.stringify(body); }
  const res = await app.request(`http://localhost${path}`, init);
  let json = null;
  try { json = await res.json(); } catch { /* non-JSON */ }
  return { status: res.status, body: json };
}

function flagsFromReadiness(readiness) {
  const out = {};
  for (const [id, entry] of Object.entries(readiness?.inputs?.effectiveConfig?.values ?? {})) {
    if (typeof entry?.value === 'boolean') out[id] = entry.value;
  }
  return out;
}
async function getReadiness(app, cookie) {
  const r = await req(app, 'GET', '/api/v1/v7/readiness', undefined, cookie);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.readiness;
}
function assertOk(response, label = 'request') {
  assert.ok(response.status >= 200 && response.status < 300, `${label}: ${response.status} ${JSON.stringify(response.body)}`);
  return response.body;
}

// ---------------------------------------------------------------------------
// Loopback IdP owner helpers (same pattern as the P0-07 runtime tests)
// ---------------------------------------------------------------------------
const CLIENT_ID = '1234567890-w276test.apps.googleusercontent.com';
const CLIENT_SECRET = 'w276-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43176/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER = Object.freeze({
  sub: 'google-sub-w276-owner', email: 'w276-owner@example.invalid', email_verified: true,
  name: 'W276 Owner', picture: 'https://example.invalid/w276-owner.png',
});
const SECOND = Object.freeze({
  sub: 'google-sub-w276-second', email: 'w276-second@example.invalid', email_verified: true,
  name: 'W276 Second', picture: 'https://example.invalid/w276-second.png',
});
const AUTH_ENV_RESET = Object.freeze({
  SHALL_GOOGLE_CLIENT_ID: undefined, SHALL_GOOGLE_CLIENT_SECRET: undefined, SHALL_GOOGLE_REDIRECT_URI: undefined,
  SHALL_AUTH_TEST_IDP: undefined, SHALL_AUTH_TEST_DATA: undefined, SHALL_AUTH_COOKIE_SECURE: undefined,
  NODE_ENV: undefined, SHALL_RELEASE: undefined, SHALL_CHANNEL: undefined, SHALL_API_TOKEN: undefined,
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
function setCookieInfo(response, name) {
  for (const line of response.headers.getSetCookie()) {
    const [pair] = line.split(';');
    const eq = pair.indexOf('=');
    if (pair.slice(0, eq).trim() !== name) continue;
    return { value: pair.slice(eq + 1).trim(), raw: line };
  }
  return null;
}
function requestWithCookie(app, method, path, { body, cookie } = {}) {
  const init = { method, headers: {} };
  if (cookie) init.headers.cookie = cookie;
  if (body !== undefined) { init.headers['content-type'] = 'application/json'; init.body = JSON.stringify(body); }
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
  const callbackRes = await app.request(`http://localhost${callbackUrl.pathname}${callbackUrl.search}`, { headers: { cookie: `shall_auth_binding=${binding.value}` } });
  assert.equal(callbackRes.status, 302, `callback failed: ${await callbackRes.clone().text()}`);
  const session = setCookieInfo(callbackRes, 'shall_web_session');
  assert.ok(session, 'callback must set a session cookie');
  return { cookie: `shall_web_session=${session.value}` };
}
async function linkIdentity(runtime, { subject, ownerUserId = runtime.bootstrap.owner.id, key }) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w276-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({ ownerUserId, issuer: ISSUER, subject, idempotencyKey: key ?? `w276-link-${subject}` });
  return service.completeLink({ claimId: claim.id, proofToken: proof.token, confirmation: { type: 'w276-test-verified-identity' } });
}
function createSecondAccount(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const orgId = 'o_w276_second';
  const userId = 'u_w276_second_owner';
  const workspaceId = 'w_w276_second';
  const projectId = 'p_w276_second';
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)').run(orgId, owner.tenant_id, 'W276 Second Org');
  runtime.db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
    .run(userId, owner.tenant_id, 'w276-second@example.invalid', 'W276 Second Owner', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)').run(orgId, userId, 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)').run(workspaceId, orgId, 'W276 Second Workspace');
  runtime.db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
    .run(projectId, workspaceId, 'W276 Second Project', 'greenfield', 'active');
  return { orgId, userId, workspaceId, projectId };
}

/** Seed fresh backup + verified-restore evidence so unattended readiness can be true. */
function seedReadyBackupEvidence(ctx) {
  const stamp = iso(ctx.clock.now);
  ctx.runtime.db.prepare('INSERT INTO backups (id, ts, destination, manifest_json, integrity_hash, status) VALUES (?,?,?,?,?,?)')
    .run('bk_w276_synthetic', stamp, 'fixture://w276-synthetic-backup', '{"synthetic":true}', 'sha256:w276-fixture', 'completed');
  ctx.runtime.db.prepare('INSERT INTO recovery_tests (id, backup_id, started_at, finished_at, result_json) VALUES (?,?,?,?,?)')
    .run('rt_w276_synthetic', 'bk_w276_synthetic', iso(ctx.clock.now - 5000), stamp,
      JSON.stringify({ ok: true, method: 'w276-synthetic-fixture-restore' }));
}
/** Renew the synthetic backup fixture so live unattended readiness stays valid across a long fake-clock window. */
function refreshReadyBackupEvidence(ctx) {
  const stamp = iso(ctx.clock.now);
  ctx.runtime.db.prepare('UPDATE backups SET ts = ? WHERE id = ?').run(stamp, 'bk_w276_synthetic');
  ctx.runtime.db.prepare('UPDATE recovery_tests SET finished_at = ? WHERE id = ?').run(stamp, 'rt_w276_synthetic');
}
/**
 * Fake-clock fixture only: sessions use the real auth clock while readiness
 * uses the injected v7Now clock. Extend the fixture session TTLs so the
 * readiness identity check (and the auth gate) stays valid for the whole
 * simulated window, as a real owner's live session would.
 */
function extendOwnerSessionForFakeClock(ctx) {
  const far = iso(ctx.clock.now + 365 * DAY);
  ctx.runtime.db.prepare('UPDATE shall_account_sessions SET idle_ttl_ms = ?, idle_expires_at = ?, absolute_expires_at = ?')
    .run(365 * DAY, far, far);
}

async function withReadyOwner(fn, extra = {}) {
  const previousIdpFlag = process.env.SHALL_TEST_ONLY_IDP;
  process.env.SHALL_TEST_ONLY_IDP = '1';
  let provider = null;
  try {
    provider = await startLoopbackTestIdentityProvider({
      clientId: CLIENT_ID, redirectUri: REDIRECT_URI, clientSecret: CLIENT_SECRET,
      users: [OWNER, SECOND], issuer: ISSUER,
    });
  } finally {
    if (previousIdpFlag === undefined) delete process.env.SHALL_TEST_ONLY_IDP; else process.env.SHALL_TEST_ONLY_IDP = previousIdpFlag;
  }
  try {
    return await withAuthEnv({
      SHALL_GOOGLE_CLIENT_ID: provider.clientId, SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
      SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI, SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1',
    }, async () => {
      const ctx = bootRuntime({
        authTestIdp: provider,
        v7HardwareEnforcement: true, v7BudgetEnforcement: true, v7WatchdogAdmissionBlock: true,
        ...extra,
      });
      try {
        await linkIdentity(ctx.runtime, { subject: OWNER.sub });
        const owner = await signIn(ctx.runtime.app);
        seedReadyBackupEvidence(ctx);
        extendOwnerSessionForFakeClock(ctx);
        return await fn({ ctx, owner, provider });
      } finally { closeRuntime(ctx); }
    });
  } finally {
    try { await provider?.close(); } catch { /* best effort */ }
  }
}

async function createReadyPlan(app, cookie, readiness, input = {}) {
  const flags = flagsFromReadiness(readiness);
  const response = await req(app, 'POST', '/api/v1/v7/qualification/plans', {
    runId: input.runId ?? 'qr_w276_plan',
    windowId: input.windowId ?? '30m',
    buildId: input.buildId ?? 'build-w276-a',
    flags: input.flags ?? flags,
    scope: input.scope ?? SYNTHETIC_SCOPE,
  }, cookie);
  return { response, flags };
}

// ===========================================================================
// 1. Pure scope/flag helpers + honest default state (0 days, not_started)
// ===========================================================================
test('V7.1 qualification runtime: pure scope/flag guards and default status are not_started with 0 qualification days', async () => {
  assert.equal(validateQualificationScope(null).ok, false);
  assert.equal(validateQualificationScope({ synthetic: true, disposable: true }).ok, false, 'a scope target is required');
  assert.equal(validateQualificationScope(SYNTHETIC_SCOPE).ok, true);
  const withRealData = validateQualificationScope({ ...SYNTHETIC_SCOPE, realCustomerData: true });
  assert.equal(withRealData.ok, false);
  assert.ok(withRealData.errors.some((item) => item.code === 'real_customer_data_forbidden'));
  assert.equal(validateQualificationScope({ synthetic: true, disposable: false, label: 'x' }).ok, false);

  assert.deepEqual(normalizeQualificationFlags({ A: true, B: false }), { A: true, B: false });
  assert.deepEqual(normalizeQualificationFlags({ A: { value: true }, B: { value: false } }), { A: true, B: false });
  assert.equal(normalizeQualificationFlags({ A: 'yes' }), null);
  assert.equal(normalizeQualificationFlags({}), null);
  const snapshot = { inputs: { effectiveConfig: { values: { A: { value: true }, B: { value: false } } } } };
  assert.deepEqual(effectiveFlagsFromReadiness(snapshot), { A: true, B: false });
  assert.equal(effectiveFlagsFromReadiness({ inputs: {} }), null);

  const ctx = bootRuntime({ clockStart: Date.parse('2026-12-23T10:00:00.000Z') });
  try {
    const status = assertOk(await req(ctx.runtime.app, 'GET', '/api/v1/v7/qualification/status'), 'status');
    assert.equal(status.status.schema, 'shall.v7QualificationRuntime.status.v1');
    assert.equal(status.status.healthy, true);
    assert.equal(status.status.statePresent, false);
    assert.equal(status.status.currentStatus, 'not_started');
    assert.equal(status.status.qualificationDays, 0);
    assert.equal(status.status.qualificationAccounting.completedRuns, 0);
    assert.equal(status.status.qualificationAccounting.completedWindowMs, 0);
    assert.equal(status.status.counts.total, 0);
    assert.equal(status.status.plans.length, 0);
    assert.equal(status.status.tickEnabled, false, 'qualification auto-tick is default OFF');
    assert.equal(status.status.note.includes('0 real qualification days'), true);
    assert.equal(typeof status.status.effectiveFlags.SHALL_V7_HARDWARE_ENFORCEMENT, 'boolean');
    assert.equal(status.status.buildIdHint, null);

    const windows = assertOk(await req(ctx.runtime.app, 'GET', '/api/v1/v7/qualification/windows'), 'windows');
    assert.deepEqual(windows.windowIds, [...QUALIFICATION_WINDOW_IDS]);
    assert.equal(windows.windows.length, 6);
    assert.equal(windows.cases.length, 10);
    assert.deepEqual(windows.cases.map((item) => item.id), [...QUALIFICATION_CASES.map((item) => item.id)]);
    assert.equal(windows.policyDefaults.maxObservationGapMs, 5 * MIN);
    assert.equal(windows.policyDefaults.checkpointGraceMs, 15 * MIN);

    const plans = assertOk(await req(ctx.runtime.app, 'GET', '/api/v1/v7/qualification/plans'), 'plans');
    assert.deepEqual(plans.plans, []);
    assert.equal(plans.qualificationDays, 0);
    // Reading default state must not create a qualification row.
    assert.equal(ctx.runtime.db.prepare('SELECT COUNT(*) c FROM workforce_settings WHERE key = ?').get(V7_QUALIFICATION_STATE_KEY).c, 0);
  } finally { closeRuntime(ctx); }
});

// ===========================================================================
// 2. Create-plan validation + blocked start when readiness is not ready
// ===========================================================================
test('V7.1 qualification runtime: create requires a synthetic scope/build/flags/readiness snapshot; non-ready start is 409 and never starts', async () => {
  const BASE = Date.parse('2026-12-23T10:00:00.000Z');
  const ctx = bootRuntime({ clockStart: BASE });
  try {
    const readiness = await getReadiness(ctx.runtime.app);
    const flags = flagsFromReadiness(readiness);
    // Auth is unconfigured in this app -> identity is Blocked -> supervisedReady false.
    assert.equal(readiness.supervisedReady, false);
    assert.equal(readiness.unattendedAllowed, false);

    let r = await req(ctx.runtime.app, 'POST', '/api/v1/v7/qualification/plans', {
      runId: 'qr_w276_bad_scope', windowId: '30m', buildId: 'build-w276', flags,
      scope: { synthetic: true, disposable: true, label: 'x', realCustomerData: true },
    });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'qualification_runtime/scope_not_synthetic');
    assert.ok(r.body.details.errors.some((item) => item.code === 'real_customer_data_forbidden'));

    r = await req(ctx.runtime.app, 'POST', '/api/v1/v7/qualification/plans', {
      runId: 'qr_w276_bad_flags', windowId: '30m', buildId: 'build-w276',
      flags: { ...flags, SHALL_V7_HARDWARE_ENFORCEMENT: !flags.SHALL_V7_HARDWARE_ENFORCEMENT },
      scope: SYNTHETIC_SCOPE,
    });
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'qualification_runtime/flags_mismatch');
    assert.deepEqual(r.body.details.expected, flags);

    r = await req(ctx.runtime.app, 'POST', '/api/v1/v7/qualification/plans', {
      runId: 'qr_w276_no_build', windowId: '30m', flags, scope: SYNTHETIC_SCOPE,
    });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'qualification_runtime/build_required');

    r = await req(ctx.runtime.app, 'POST', '/api/v1/v7/qualification/plans', {
      runId: 'qr_w276_bad_window', windowId: 'nope', buildId: 'build-w276', flags, scope: SYNTHETIC_SCOPE,
    });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'invalid-window');

    // The readiness snapshot is captured server-side; a caller-supplied "ready"
    // snapshot cannot be injected to bypass the real check.
    const created = await createReadyPlan(ctx.runtime.app, undefined, readiness, { runId: 'qr_w276_blocked' });
    assert.equal(created.response.status, 201, JSON.stringify(created.response.body));
    const view = created.response.body;
    assert.equal(view.plan.status, 'not_started');
    assert.equal(view.plan.runId, 'qr_w276_blocked');
    assert.equal(view.summary.complete, false);
    assert.equal(view.summary.elapsed.wallMs, 0);
    assert.equal(view.startReadiness.ready, false);
    assert.ok(view.startReadiness.blockers.some((item) => item.code === 'supervision_not_ready'));
    assert.equal(view.snapshot.readiness.supervisedReady, false, 'the runtime captured the real readiness snapshot');

    // Duplicate runId is refused.
    const dup = await createReadyPlan(ctx.runtime.app, undefined, readiness, { runId: 'qr_w276_blocked' });
    assert.equal(dup.response.status, 409);
    assert.equal(dup.response.body.code, 'qualification_runtime/plan_exists');

    // Omitting runId uses the pure default and de-duplicates deterministically.
    const auto1 = await req(ctx.runtime.app, 'POST', '/api/v1/v7/qualification/plans', {
      windowId: '30m', buildId: 'build-w276-auto', flags, scope: SYNTHETIC_SCOPE,
    });
    assert.equal(auto1.status, 201, JSON.stringify(auto1.body));
    const auto2 = await req(ctx.runtime.app, 'POST', '/api/v1/v7/qualification/plans', {
      windowId: '30m', buildId: 'build-w276-auto', flags, scope: SYNTHETIC_SCOPE,
    });
    assert.equal(auto2.status, 201, JSON.stringify(auto2.body));
    assert.match(auto1.body.plan.runId, /^qr_30m_/);
    assert.notEqual(auto1.body.plan.runId, auto2.body.plan.runId);

    // Missing explicit confirmation: 409 with the pure explicit_start_required blocker.
    r = await req(ctx.runtime.app, 'POST', '/api/v1/v7/qualification/start', { runId: 'qr_w276_blocked' });
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'start-blocked');
    assert.ok(r.body.blockers.some((item) => item.code === 'explicit_start_required'));

    // Explicit but readiness not ready: still 409; no elapsed time, still not_started.
    r = await req(ctx.runtime.app, 'POST', '/api/v1/v7/qualification/start', { runId: 'qr_w276_blocked', explicit: true });
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'start-blocked');
    assert.ok(!r.body.blockers.some((item) => item.code === 'explicit_start_required'));
    assert.ok(r.body.blockers.some((item) => item.code === 'supervision_not_ready'));
    const summary = assertOk(await req(ctx.runtime.app, 'GET', '/api/v1/v7/qualification/summary?runId=qr_w276_blocked'), 'summary');
    assert.equal(summary.summary.status, 'not_started');
    assert.equal(summary.summary.elapsed.wallMs, 0);
    assert.equal(summary.summary.elapsed.activeMs, 0);

    const missing = await req(ctx.runtime.app, 'POST', '/api/v1/v7/qualification/tick', { runId: 'qr_w276_missing' });
    assert.equal(missing.status, 404);
    assert.equal(missing.body.code, 'qualification_runtime/plan_not_found');
  } finally { closeRuntime(ctx); }
});

// ===========================================================================
// 3. Owner-only auth via loopback IdP: 401 signed-out, 403 non-owner, owner 200
// ===========================================================================
test('V7.1 qualification endpoints are owner-only via loopback IdP (401 signed-out, 403 non-owner, owner 200)', async () => {
  await withReadyOwner(async ({ ctx, owner }) => {
    let res = await ctx.runtime.app.request('http://localhost/api/v1/v7/qualification/status');
    assert.equal(res.status, 401);
    assert.equal((await res.json()).code, 'auth/not-signed-in');
    res = await requestWithCookie(ctx.runtime.app, 'POST', '/api/v1/v7/qualification/plans', { body: { windowId: '30m' } });
    assert.equal(res.status, 401);

    const second = createSecondAccount(ctx.runtime);
    await linkIdentity(ctx.runtime, { subject: SECOND.sub, ownerUserId: second.userId });
    const other = await signIn(ctx.runtime.app, { params: { test_user: '1' } });

    res = await requestWithCookie(ctx.runtime.app, 'GET', '/api/v1/v7/qualification/status', { cookie: other.cookie });
    assert.equal(res.status, 403);
    assert.equal((await res.json()).code, 'authz/route-not-wired');
    res = await requestWithCookie(ctx.runtime.app, 'POST', '/api/v1/v7/qualification/plans', {
      cookie: other.cookie,
      body: { runId: 'qr_w276_non_owner', windowId: '30m', buildId: 'build-x', flags: {}, scope: SYNTHETIC_SCOPE, ownerId: ctx.runtime.bootstrap.owner.id },
    });
    assert.equal(res.status, 403);
    assert.equal((await res.json()).code, 'authz/route-not-wired');
    res = await requestWithCookie(ctx.runtime.app, 'GET', '/api/v1/v7/qualification/plans', { cookie: other.cookie });
    assert.equal(res.status, 403);

    res = await requestWithCookie(ctx.runtime.app, 'GET', '/api/v1/v7/qualification/status', { cookie: owner.cookie });
    assert.equal(res.status, 200);
    const ownerStatus = await res.json();
    assert.equal(ownerStatus.status.qualificationDays, 0);
    res = await requestWithCookie(ctx.runtime.app, 'GET', '/api/v1/v7/qualification/windows', { cookie: owner.cookie });
    assert.equal(res.status, 200);

    // The non-owner attempt never created a plan.
    const plans = assertOk(await req(ctx.runtime.app, 'GET', '/api/v1/v7/qualification/plans', undefined, owner.cookie), 'owner plans');
    assert.equal(plans.plans.length, 0);
    // The owner reaches the handler and gets the genuine validation error.
    res = await requestWithCookie(ctx.runtime.app, 'POST', '/api/v1/v7/qualification/plans', {
      cookie: owner.cookie, body: { windowId: '30m' },
    });
    assert.equal(res.status, 400);
    assert.equal((await res.json()).code, 'qualification_runtime/scope_not_synthetic');
    assert.equal(JSON.stringify(ownerStatus).includes('shall_web_session'), false);
  });
});

// ===========================================================================
// 4. Explicit start, real-clock ticks, no early 30m completion, full accounting
// ===========================================================================
test('V7.1 qualification runtime: explicit owner start on a ready snapshot; 30m run cannot complete early; full checkpoint/outcome accounting only completes at 30 real active minutes', async () => {
  await withReadyOwner(async ({ ctx, owner }) => {
    const app = ctx.runtime.app;
    const t0 = ctx.clock.now;
    const readiness = await getReadiness(app, owner.cookie);
    assert.equal(readiness.supervisedReady, true);
    assert.equal(readiness.unattendedAllowed, false,
      'SW-401: supervised 30m is ready, but unattended stays false without egress enforcement + a budget limit');

    const created = await createReadyPlan(app, owner.cookie, readiness, { runId: 'qr_w276_30m', windowId: '30m', buildId: 'build-w276-a' });
    assert.equal(created.response.status, 201, JSON.stringify(created.response.body));
    assert.equal(created.response.body.startReadiness.ready, true);
    assert.equal(created.response.body.startReadiness.blockers.length, 0);
    assert.equal(created.response.body.snapshot.status, 'not_started');

    // Missing explicit confirmation is a 409 precondition failure; nothing changes.
    let r = await req(app, 'POST', '/api/v1/v7/qualification/start', { runId: 'qr_w276_30m' }, owner.cookie);
    assert.equal(r.status, 409);
    assert.ok(r.body.blockers.some((item) => item.code === 'explicit_start_required'));
    assert.equal((await req(app, 'GET', '/api/v1/v7/qualification/plans/qr_w276_30m', undefined, owner.cookie)).body.plan.status, 'not_started');

    r = await req(app, 'POST', '/api/v1/v7/qualification/start', {
      runId: 'qr_w276_30m', explicit: true, note: 'Owner confirmed a synthetic/disposable 30m qualification window.',
    }, owner.cookie);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.plan.status, 'running');
    assert.equal(r.body.snapshot.startedAtMs, t0);
    assert.equal(r.body.snapshot.lastObservationAtMs, t0);

    // A checkpoint cannot be observed before it is due (pure validation -> 409).
    r = await req(app, 'POST', '/api/v1/v7/qualification/observe', { runId: 'qr_w276_30m', checkpointId: '30m-cp-01' }, owner.cookie);
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'checkpoint-not-due');
    assert.equal(r.body.details.dueAtMs, t0 + 10 * MIN);

    // Tick uses the server clock, never a client-supplied `at`: the body's far
    // future timestamp has no effect on elapsed wall/active accounting.
    ctx.clock.now = t0 + 4 * MIN;
    r = await req(app, 'POST', '/api/v1/v7/qualification/tick', {
      runId: 'qr_w276_30m', at: iso(t0 + 10 * DAY), note: 'heartbeat',
    }, owner.cookie);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.snapshot.lastObservationAtMs, t0 + 4 * MIN);
    assert.equal(r.body.summary.elapsed.wallMs, 4 * MIN);
    assert.equal(r.body.summary.elapsed.activeMs, 4 * MIN);
    assert.equal(r.body.summary.complete, false);

    // Record all ten cases; publish_gate is safeguards_held (a held gate is NOT
    // task success and stays unfinished), the other nine are verified.
    for (const caseId of QUALIFICATION_CASES.map((item) => item.id)) {
      r = await req(app, 'POST', '/api/v1/v7/qualification/outcomes', {
        runId: 'qr_w276_30m', caseId,
        outcome: caseId === 'publish_gate' ? 'safeguards_held' : 'verified',
        note: `synthetic fixture outcome for ${caseId}`,
      }, owner.cookie);
      assert.equal(r.status, 200, JSON.stringify(r.body));
    }
    let summary = assertOk(await req(app, 'GET', '/api/v1/v7/qualification/summary?runId=qr_w276_30m', undefined, owner.cookie), 'summary');
    assert.equal(summary.summary.outcomes.verified, 9);
    assert.equal(summary.summary.outcomes.safeguardsHeld, 1);
    assert.equal(summary.summary.outcomes.fullyVerified, false);
    assert.equal(summary.summary.outcomes.unfinished, 1);
    assert.ok(summary.summary.outcomes.unfinishedCaseIds.includes('publish_gate'));
    assert.equal(summary.summary.complete, false);

    // Invalid outcome/case are rejected by the pure validator.
    r = await req(app, 'POST', '/api/v1/v7/qualification/outcomes', {
      runId: 'qr_w276_30m', caseId: 'feature', outcome: 'success',
    }, owner.cookie);
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'invalid-outcome');
    r = await req(app, 'POST', '/api/v1/v7/qualification/outcomes', {
      runId: 'qr_w276_30m', caseId: 'nope', outcome: 'verified',
    }, owner.cookie);
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'unknown-case');

    // Incidents / defects / daily log record and resolve through the pure core.
    r = await req(app, 'POST', '/api/v1/v7/qualification/incidents', {
      runId: 'qr_w276_30m', type: 'synthetic_guardrail_hold', severity: 'warning', caseId: 'publish_gate', id: 'incident-w276-1',
    }, owner.cookie);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.summary.incidents.open, 1);
    r = await req(app, 'POST', '/api/v1/v7/qualification/incidents/resolve', {
      runId: 'qr_w276_30m', id: 'incident-w276-1', resolution: 'expected synthetic approval gate held; recorded',
    }, owner.cookie);
    assert.equal(r.status, 200);
    assert.equal(r.body.summary.incidents.open, 0);
    r = await req(app, 'POST', '/api/v1/v7/qualification/incidents/resolve', {
      runId: 'qr_w276_30m', id: 'incident-w276-1', resolution: 'double resolve',
    }, owner.cookie);
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'already-resolved');

    r = await req(app, 'POST', '/api/v1/v7/qualification/defects', {
      runId: 'qr_w276_30m', title: 'Synthetic fixture defect', severity: 'low', id: 'defect-w276-1',
    }, owner.cookie);
    assert.equal(r.status, 200);
    assert.equal(r.body.summary.defects.open, 1);
    r = await req(app, 'POST', '/api/v1/v7/qualification/defects/resolve', {
      runId: 'qr_w276_30m', id: 'defect-w276-1', resolution: 'fixture fixed',
    }, owner.cookie);
    assert.equal(r.status, 200);
    assert.equal(r.body.summary.defects.fixed, 1);

    r = await req(app, 'POST', '/api/v1/v7/qualification/daily-log', {
      runId: 'qr_w276_30m', note: 'Synthetic fixture observation: no customer data used.',
    }, owner.cookie);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.summary.dailyLog.count, 1);
    r = await req(app, 'POST', '/api/v1/v7/qualification/daily-log', { runId: 'qr_w276_30m' }, owner.cookie);
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'invalid-input');

    // publish_gate later verified -> all ten verified.
    r = await req(app, 'POST', '/api/v1/v7/qualification/outcomes', {
      runId: 'qr_w276_30m', caseId: 'publish_gate', outcome: 'verified', note: 'owner adjudicated the held gate as verified',
    }, owner.cookie);
    assert.equal(r.status, 200);
    summary = assertOk(await req(app, 'GET', '/api/v1/v7/qualification/summary?runId=qr_w276_30m', undefined, owner.cookie), 'summary');
    assert.equal(summary.summary.outcomes.fullyVerified, true);

    // Tick every <= maxObservationGapMs (5m) so silence is never misread as sleep.
    const heartbeat = async (atMs, label = 'heartbeat') => {
      ctx.clock.now = atMs;
      const response = await req(app, 'POST', '/api/v1/v7/qualification/tick', { runId: 'qr_w276_30m', note: label }, owner.cookie);
      assert.equal(response.status, 200, JSON.stringify(response.body));
      return response.body;
    };
    await heartbeat(t0 + 8 * MIN);
    await heartbeat(t0 + 10 * MIN);
    r = await req(app, 'POST', '/api/v1/v7/qualification/observe', { runId: 'qr_w276_30m', checkpointId: '30m-cp-01' }, owner.cookie);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.summary.checkpoints.observed, 1);
    await heartbeat(t0 + 14 * MIN);
    await heartbeat(t0 + 18 * MIN);
    await heartbeat(t0 + 20 * MIN);
    r = await req(app, 'POST', '/api/v1/v7/qualification/observe', { runId: 'qr_w276_30m', checkpointId: '30m-cp-02' }, owner.cookie);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    await heartbeat(t0 + 24 * MIN);
    await heartbeat(t0 + 28 * MIN);
    const lastBefore = await heartbeat(t0 + 30 * MIN - 1000);
    assert.equal(lastBefore.plan.status, 'running', 'not complete at 29m59s even with all ten outcomes verified');
    assert.equal(lastBefore.summary.complete, false);
    assert.equal(lastBefore.summary.elapsed.wallMs, 30 * MIN - 1000);
    assert.equal(lastBefore.summary.elapsed.activeMs, 30 * MIN - 1000);
    assert.ok(lastBefore.summary.completionBlockers.some((item) => item.code === 'wall_time_remaining'));

    const atThirty = await heartbeat(t0 + 30 * MIN);
    assert.equal(atThirty.plan.status, 'checkpoint_due');
    assert.equal(atThirty.summary.complete, false);
    r = await req(app, 'POST', '/api/v1/v7/qualification/observe', { runId: 'qr_w276_30m', checkpointId: '30m-cp-03' }, owner.cookie);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.plan.status, 'completed');
    assert.equal(r.body.summary.complete, true);
    assert.equal(r.body.summary.elapsed.wallMs, 30 * MIN);
    assert.equal(r.body.summary.elapsed.activeMs, 30 * MIN);
    assert.equal(r.body.summary.elapsed.accountingHolds, true);
    assert.equal(r.body.summary.checkpoints.observed, 3);

    const status = assertOk(await req(app, 'GET', '/api/v1/v7/qualification/status', undefined, owner.cookie), 'status');
    assert.equal(status.status.currentStatus, 'completed');
    assert.equal(status.status.counts.completed, 1);
    assert.equal(status.status.qualificationDays, (30 * MIN) / DAY);
    assert.ok(status.status.qualificationDays > 0 && status.status.qualificationDays < 1, '30m is a fraction of a qualification day, not one day');
    assert.equal(status.status.qualificationAccounting.completedRuns, 1);

    // A completed run is terminal for ticks (pure run-terminal -> 409).
    r = await req(app, 'POST', '/api/v1/v7/qualification/tick', { runId: 'qr_w276_30m' }, owner.cookie);
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'run-terminal');
  });
});

// ===========================================================================
// 5. 14d: all ten cases verified at day 13 still cannot complete early
// ===========================================================================
test('V7.1 qualification runtime: 14d window with all ten cases verified at day 13 is still NOT complete; only day 14 wall+active+cp completes it', async () => {
  // A test-only createApp policy makes one daily tick an acceptable observation
  // cadence; the default 5m policy is exercised in the other tests. HTTP clients
  // cannot change policy.
  await withReadyOwner(async ({ ctx, owner }) => {
    const app = ctx.runtime.app;
    const t0 = ctx.clock.now;
    // SW-401: unattended readiness requires egress enforcement + a real budget
    // limit (F2/F3 fixed); the 14d window is unattended.
    const budgetLimit = await req(app, 'POST', '/api/v1/v7/budget/limits',
      { scope: 'workspace', scopeId: ctx.runtime.bootstrap.workspaceId, dailyMinor: 100 }, owner.cookie);
    assert.equal(budgetLimit.status, 201, JSON.stringify(budgetLimit.body));
    const readiness = await getReadiness(app, owner.cookie);
    assert.equal(readiness.supervisedReady, true);
    assert.equal(readiness.unattendedAllowed, true);
    const created = await createReadyPlan(app, owner.cookie, readiness, {
      runId: 'qr_w276_14d', windowId: '14d', buildId: 'build-w276-14d',
    });
    assert.equal(created.response.status, 201, JSON.stringify(created.response.body));
    assert.equal(created.response.body.startReadiness.ready, true);
    assert.equal(created.response.body.snapshot.window.checkpoints.length, 14);
    assert.equal(created.response.body.summary.checkpoints.total, 0, 'checkpoints are fixed only at explicit start');

    let r = await req(app, 'POST', '/api/v1/v7/qualification/start', {
      runId: 'qr_w276_14d', explicit: true, note: 'Owner confirmed a synthetic/disposable 14-day qualification window.',
    }, owner.cookie);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.plan.status, 'running');

    // Record all ten cases verified on day 0 — outcomes never complete a window.
    for (const caseId of QUALIFICATION_CASES.map((item) => item.id)) {
      r = await req(app, 'POST', '/api/v1/v7/qualification/outcomes', {
        runId: 'qr_w276_14d', caseId, outcome: 'verified', note: 'synthetic fixture verified',
      }, owner.cookie);
      assert.equal(r.status, 200, JSON.stringify(r.body));
    }

    for (let day = 1; day <= 13; day += 1) {
      ctx.clock.now = t0 + day * DAY;
      // Live readiness (F1): a real 14-day qualification renews its backup
      // evidence; refresh the synthetic fixture each day so readiness stays valid.
      refreshReadyBackupEvidence(ctx);
      r = await req(app, 'POST', '/api/v1/v7/qualification/tick', { runId: 'qr_w276_14d', note: `day ${day} observation` }, owner.cookie);
      assert.equal(r.status, 200, JSON.stringify(r.body));
      const checkpointId = `14d-cp-${String(day).padStart(2, '0')}`;
      r = await req(app, 'POST', '/api/v1/v7/qualification/observe', { runId: 'qr_w276_14d', checkpointId, note: `day ${day} checkpoint evidence` }, owner.cookie);
      assert.equal(r.status, 200, JSON.stringify(r.body));
    }
    let view = assertOk(await req(app, 'GET', '/api/v1/v7/qualification/plans/qr_w276_14d', undefined, owner.cookie), 'plan');
    assert.equal(view.plan.status, 'running');
    assert.equal(view.summary.complete, false);
    assert.equal(view.summary.outcomes.fullyVerified, true);
    assert.equal(view.summary.checkpoints.observed, 13);
    assert.equal(view.summary.checkpoints.pending, 1);
    assert.equal(view.summary.elapsed.wallMs, 13 * DAY);
    assert.equal(view.summary.elapsed.activeMs, 13 * DAY);
    assert.ok(view.summary.completionBlockers.some((item) => item.code === 'wall_time_remaining'));
    assert.ok(view.summary.completionBlockers.some((item) => item.code === 'checkpoints_outstanding'));

    ctx.clock.now = t0 + 14 * DAY;
    refreshReadyBackupEvidence(ctx);
    r = await req(app, 'POST', '/api/v1/v7/qualification/tick', { runId: 'qr_w276_14d', note: 'day 14 observation' }, owner.cookie);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.plan.status, 'checkpoint_due');
    assert.equal(r.body.summary.complete, false);
    r = await req(app, 'POST', '/api/v1/v7/qualification/observe', { runId: 'qr_w276_14d', checkpointId: '14d-cp-14' }, owner.cookie);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.plan.status, 'completed');
    assert.equal(r.body.summary.complete, true);

    const status = assertOk(await req(app, 'GET', '/api/v1/v7/qualification/status', undefined, owner.cookie), 'status');
    assert.equal(status.status.qualificationDays, 14);
    assert.equal(status.status.qualificationAccounting.completedRuns, 1);
  }, { v7QualificationPolicy: { maxObservationGapMs: 2 * DAY }, v7EgressEnforcement: true });
});

// ===========================================================================
// 6. Pause/resume + observation gap (host sleep) -> interrupted, due checkpoints
// ===========================================================================
test('V7.1 qualification runtime: pause excludes time; a >maxObservationGapMs silence interrupts, records a sleep gap and due checkpoints, and manual resume + late observation cannot complete early', async () => {
  await withReadyOwner(async ({ ctx, owner }) => {
    const app = ctx.runtime.app;
    const t0 = ctx.clock.now;
    const readiness = await getReadiness(app, owner.cookie);
    const created = await createReadyPlan(app, owner.cookie, readiness, {
      runId: 'qr_w276_gap', windowId: '30m', buildId: 'build-w276-gap',
    });
    assert.equal(created.response.status, 201);
    let r = await req(app, 'POST', '/api/v1/v7/qualification/start', { runId: 'qr_w276_gap', explicit: true }, owner.cookie);
    assert.equal(r.status, 200);

    const tick = async (atMs) => {
      ctx.clock.now = atMs;
      const response = await req(app, 'POST', '/api/v1/v7/qualification/tick', { runId: 'qr_w276_gap' }, owner.cookie);
      assert.equal(response.status, 200, JSON.stringify(response.body));
      return response.body;
    };
    await tick(t0 + 4 * MIN);
    ctx.clock.now = t0 + 4 * MIN;
    r = await req(app, 'POST', '/api/v1/v7/qualification/pause', {
      runId: 'qr_w276_gap', reason: 'owner manual break', note: 'synthetic qualification fixture pause',
    }, owner.cookie);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.plan.status, 'paused');
    assert.equal(r.body.summary.interventions.manualPauses, 1);

    // A 10m tick while paused stays PAUSED (not an observation gap).
    let view = await tick(t0 + 14 * MIN);
    assert.equal(view.plan.status, 'paused');
    assert.equal(view.summary.elapsed.pausedMs, 10 * MIN);
    assert.equal(view.summary.sleepGaps.count, 0);
    assert.equal(view.summary.elapsed.accountingHolds, true);

    ctx.clock.now = t0 + 14 * MIN;
    r = await req(app, 'POST', '/api/v1/v7/qualification/resume', { runId: 'qr_w276_gap', note: 'owner resumed' }, owner.cookie);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.plan.status, 'checkpoint_due', 'checkpoint 1 is already due after the pause');
    assert.equal(r.body.summary.interventions.manualResumes, 1);

    await tick(t0 + 18 * MIN); // +4m active (total 8m active)
    // 6 minutes of silence -> observation gap (host sleep) -> interrupted.
    view = await tick(t0 + 24 * MIN);
    assert.equal(view.plan.status, 'interrupted');
    assert.equal(view.snapshot.statusReason, 'observation_gap');
    assert.equal(view.snapshot.interruptionReason, 'observation_gap');
    assert.equal(view.summary.sleepGaps.count, 1);
    assert.equal(view.summary.sleepGaps.items[0].source, 'observation_gap');
    assert.equal(view.summary.sleepGaps.items[0].durationMs, 6 * MIN);
    assert.equal(view.summary.sleepGaps.items[0].countedSleepMs, 6 * MIN);
    assert.equal(view.summary.elapsed.sleepGapMs, 6 * MIN);
    assert.equal(view.summary.elapsed.activeMs, 8 * MIN, 'the unobserved gap is never active time');
    assert.equal(view.summary.elapsed.accountingHolds, true);
    assert.equal(view.summary.checkpoints.due, 2);
    assert.equal(view.summary.checkpoints.missed, 0);
    assert.equal(view.summary.complete, false);
    assert.ok(view.summary.completionBlockers.some((item) => item.code === 'interrupted'));

    // Manual resume is required; due checkpoints must be observed late.
    r = await req(app, 'POST', '/api/v1/v7/qualification/resume', { runId: 'qr_w276_gap', note: 'owner saw the gap and resumed' }, owner.cookie);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.plan.status, 'checkpoint_due');
    r = await req(app, 'POST', '/api/v1/v7/qualification/observe', { runId: 'qr_w276_gap', checkpointId: '30m-cp-01', note: 'late checkpoint 1 evidence' }, owner.cookie);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.snapshot.checkpoints[0].late, true);
    assert.equal(r.body.snapshot.checkpoints[0].lateByMs, 14 * MIN);
    r = await req(app, 'POST', '/api/v1/v7/qualification/observe', { runId: 'qr_w276_gap', checkpointId: '30m-cp-02', note: 'late checkpoint 2 evidence' }, owner.cookie);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.snapshot.checkpoints[1].late, true);
    assert.equal(r.body.snapshot.checkpoints[1].lateByMs, 4 * MIN);

    // Accumulate only real active time to 30m: at t0+46m (30 active min).
    await tick(t0 + 28 * MIN);
    await tick(t0 + 32 * MIN);
    ctx.clock.now = t0 + 32 * MIN;
    r = await req(app, 'POST', '/api/v1/v7/qualification/observe', { runId: 'qr_w276_gap', checkpointId: '30m-cp-03', note: 'late checkpoint 3 evidence' }, owner.cookie);
    assert.equal(r.status, 200);
    await tick(t0 + 36 * MIN);
    await tick(t0 + 40 * MIN);
    const at44 = await tick(t0 + 44 * MIN);
    assert.equal(at44.plan.status, 'running');
    assert.equal(at44.summary.complete, false);
    assert.equal(at44.summary.elapsed.activeMs, 28 * MIN);
    const at46 = await tick(t0 + 46 * MIN);
    assert.equal(at46.plan.status, 'completed');
    assert.equal(at46.summary.complete, true);
    assert.equal(at46.summary.elapsed.wallMs, 46 * MIN);
    assert.equal(at46.summary.elapsed.activeMs, 30 * MIN);
    assert.equal(at46.summary.elapsed.pausedMs, 10 * MIN);
    assert.equal(at46.summary.elapsed.sleepGapMs, 6 * MIN);
    assert.equal(at46.summary.elapsed.interruptedMs, 0);
    assert.equal(at46.summary.elapsed.accountingHolds, true);
  });
});

// ===========================================================================
// 7. Restart persistence + tamper fail-closed (outer seal + pure snapshot seal)
// ===========================================================================
test('V7.1 qualification runtime: sealed snapshots survive restart unchanged; outer/snapshot tamper fails closed with 503 and is never reset', async () => {
  await withReadyOwner(async ({ ctx, owner, provider }) => {
    const t0 = ctx.clock.now;
    const app = ctx.runtime.app;
    const readiness = await getReadiness(app, owner.cookie);
    const created = await createReadyPlan(app, owner.cookie, readiness, { runId: 'qr_w276_restart', windowId: '30m', buildId: 'build-w276-restart' });
    assert.equal(created.response.status, 201);
    let r = await req(app, 'POST', '/api/v1/v7/qualification/start', { runId: 'qr_w276_restart', explicit: true }, owner.cookie);
    assert.equal(r.status, 200);
    ctx.clock.now = t0 + 4 * MIN;
    r = await req(app, 'POST', '/api/v1/v7/qualification/tick', { runId: 'qr_w276_restart', note: 'before restart' }, owner.cookie);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const revisionBefore = r.body.snapshot.revision;
    assert.equal(r.body.summary.elapsed.wallMs, 4 * MIN);

    // Close the process-level DB handle and rebuild createApp on the SAME file.
    ctx.runtime.db.close();
    const restarted = createApp({
      dbPath: join(ctx.dir, 'v7-qualification.db'), dataDir: ctx.dir, autoStartScheduler: false,
      v7Now: () => ctx.clock.now, v7WatchdogTickMs: 0,
      v7HostResourceFacts: () => ({ ...HW_FACTS }), v7HardwareJobs: [], v7HardwareLoadedModels: [],
      v7HardwareProfile: 'balanced', authTestIdp: provider,
      v7HardwareEnforcement: true, v7BudgetEnforcement: true, v7WatchdogAdmissionBlock: true,
    });
    ctx.runtime = restarted;

    let status = assertOk(await req(restarted.app, 'GET', '/api/v1/v7/qualification/status', undefined, owner.cookie), 'status after restart');
    assert.equal(status.status.statePresent, true);
    assert.equal(status.status.currentStatus, 'running');
    assert.equal(status.status.active.runId, 'qr_w276_restart');
    assert.equal(status.status.active.wallMs, 4 * MIN, 'restart does not advance elapsed time');
    assert.equal(status.status.active.revision, revisionBefore);
    let view = assertOk(await req(restarted.app, 'GET', '/api/v1/v7/qualification/plans/qr_w276_restart', undefined, owner.cookie), 'plan after restart');
    assert.equal(view.snapshot.checkpoints.length, 3, 'no duplicate checkpoints after restart');
    assert.equal(view.summary.elapsed.wallMs, 4 * MIN);

    // --- Tamper A: edit the persisted row without re-sealing the envelope.
    const rawRow = restarted.db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(V7_QUALIFICATION_STATE_KEY);
    const originalJson = rawRow.value_json;
    const original = JSON.parse(originalJson);
    assert.equal(verifyQualificationRuntimeState(original), true);
    const tampered = JSON.parse(originalJson);
    tampered.plans[0].snapshot.activeMs = 999999999;
    const tamperedJson = JSON.stringify(tampered);
    restarted.db.prepare('UPDATE workforce_settings SET value_json = ? WHERE key = ?').run(tamperedJson, V7_QUALIFICATION_STATE_KEY);
    r = await req(restarted.app, 'GET', '/api/v1/v7/qualification/status', undefined, owner.cookie);
    assert.equal(r.status, 503);
    assert.equal(r.body.code, 'qualification_runtime/state_corrupt');
    assert.equal(r.body.details.reason, 'state_integrity');
    r = await req(restarted.app, 'POST', '/api/v1/v7/qualification/tick', { runId: 'qr_w276_restart' }, owner.cookie);
    assert.equal(r.status, 503);
    assert.equal(r.body.code, 'qualification_runtime/state_corrupt');
    let stored = restarted.db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(V7_QUALIFICATION_STATE_KEY).value_json;
    assert.equal(stored, tamperedJson, 'a corrupt state is never silently reset or overwritten');

    // --- Tamper B: edit the pure snapshot and RE-SEAL the outer runtime envelope.
    // The outer seal passes, but the pure snapshot seal must still reject it.
    const outerResealed = JSON.parse(originalJson);
    outerResealed.plans[0].snapshot.activeMs = 123456789;
    const resealed = sealQualificationRuntimeState(outerResealed);
    assert.equal(verifyQualificationRuntimeState(resealed), true);
    restarted.db.prepare('UPDATE workforce_settings SET value_json = ? WHERE key = ?').run(JSON.stringify(resealed), V7_QUALIFICATION_STATE_KEY);
    r = await req(restarted.app, 'GET', '/api/v1/v7/qualification/status', undefined, owner.cookie);
    assert.equal(r.status, 503);
    assert.equal(r.body.details.reason, 'snapshot_integrity');

    // --- Restore the untouched row: the runtime recovers exactly (no invented time).
    restarted.db.prepare('UPDATE workforce_settings SET value_json = ? WHERE key = ?').run(originalJson, V7_QUALIFICATION_STATE_KEY);
    status = assertOk(await req(restarted.app, 'GET', '/api/v1/v7/qualification/status', undefined, owner.cookie), 'recovered status');
    assert.equal(status.status.active.revision, revisionBefore);
    assert.equal(status.status.active.wallMs, 4 * MIN);

    // The first tick after a 6m outage detects the observation gap (interrupted,
    // sleep bucket 6m), never counts it as active time.
    ctx.clock.now = t0 + 10 * MIN;
    r = await req(restarted.app, 'POST', '/api/v1/v7/qualification/tick', { runId: 'qr_w276_restart' }, owner.cookie);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.plan.status, 'interrupted');
    assert.equal(r.body.summary.sleepGaps.count, 1);
    assert.equal(r.body.summary.sleepGaps.items[0].durationMs, 6 * MIN);
    assert.equal(r.body.summary.elapsed.activeMs, 4 * MIN);
    assert.equal(r.body.summary.elapsed.wallMs, 10 * MIN);
    assert.equal(r.body.summary.elapsed.accountingHolds, true);

    // --- Fault: an unreadable state source also fails closed (503), never a
    // silent reset to an empty plan list; recovery returns the same sealed state.
    restarted.db.exec('ALTER TABLE workforce_settings RENAME TO workforce_settings_w276_offline');
    r = await req(restarted.app, 'GET', '/api/v1/v7/qualification/status', undefined, owner.cookie);
    assert.equal(r.status, 503);
    assert.equal(r.body.code, 'qualification_runtime/state_corrupt');
    assert.equal(r.body.details.reason, 'state_unreadable');
    restarted.db.exec('ALTER TABLE workforce_settings_w276_offline RENAME TO workforce_settings');
    status = assertOk(await req(restarted.app, 'GET', '/api/v1/v7/qualification/status', undefined, owner.cookie), 'status after state source recovery');
    assert.equal(status.status.currentStatus, 'interrupted');
    assert.equal(status.status.active.wallMs, 10 * MIN);
  });
});

// ===========================================================================
// 8. Material build / effective-flags change invalidates
// ===========================================================================
test('V7.1 qualification runtime: a material buildId change and an effective protection flag change both invalidate the run', async () => {
  await withReadyOwner(async ({ ctx, owner }) => {
    const app = ctx.runtime.app;
    const t0 = ctx.clock.now;
    const readiness = await getReadiness(app, owner.cookie);
    let created = await createReadyPlan(app, owner.cookie, readiness, { runId: 'qr_w276_build_change', windowId: '30m', buildId: 'build-w276-A' });
    assert.equal(created.response.status, 201);
    let r = await req(app, 'POST', '/api/v1/v7/qualification/start', { runId: 'qr_w276_build_change', explicit: true }, owner.cookie);
    assert.equal(r.status, 200);
    ctx.clock.now = t0 + 4 * MIN;
    r = await req(app, 'POST', '/api/v1/v7/qualification/tick', { runId: 'qr_w276_build_change' }, owner.cookie);
    assert.equal(r.status, 200);

    // Owner-declared current build differs -> pure tick invalidates (material).
    r = await req(app, 'POST', '/api/v1/v7/qualification/tick', {
      runId: 'qr_w276_build_change', buildId: 'build-w276-B', note: 'build changed',
    }, owner.cookie);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.plan.status, 'invalidated');
    assert.equal(r.body.snapshot.invalidation.reason, 'material_build_change');
    assert.ok(r.body.snapshot.invalidation.reasons.includes('build_id_changed'));
    assert.equal(r.body.summary.complete, false);
    r = await req(app, 'POST', '/api/v1/v7/qualification/tick', { runId: 'qr_w276_build_change' }, owner.cookie);
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'run-terminal');

    // New plan at current clock (readiness is re-read from the real runtime).
    const readinessNow = await getReadiness(app, owner.cookie);
    created = await createReadyPlan(app, owner.cookie, readinessNow, { runId: 'qr_w276_flags_change', windowId: '30m', buildId: 'build-w276-flags' });
    assert.equal(created.response.status, 201, JSON.stringify(created.response.body));
    r = await req(app, 'POST', '/api/v1/v7/qualification/start', { runId: 'qr_w276_flags_change', explicit: true }, owner.cookie);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const before = assertOk(await req(app, 'GET', '/api/v1/v7/qualification/status', undefined, owner.cookie), 'status');
    assert.equal(before.status.effectiveFlags.SHALL_V7_EGRESS_ENFORCEMENT, false);

    // Persist an egress policy through the existing owner-only egress route:
    // this flips the effective SHALL_V7_EGRESS_ENFORCEMENT flag in the live
    // readiness derivation (owner-persisted state => active), without a reboot.
    const policyRes = await req(app, 'GET', '/api/v1/v7/egress/policy', undefined, owner.cookie);
    assert.equal(policyRes.status, 200, JSON.stringify(policyRes.body));
    const policy = policyRes.body.policy ?? policyRes.body;
    r = await req(app, 'POST', '/api/v1/v7/egress/policy', { policy }, owner.cookie);
    assert.equal(r.status, 200, JSON.stringify(r.body));

    const after = assertOk(await req(app, 'GET', '/api/v1/v7/qualification/status', undefined, owner.cookie), 'status');
    assert.equal(after.status.effectiveFlags.SHALL_V7_EGRESS_ENFORCEMENT, true);

    r = await req(app, 'POST', '/api/v1/v7/qualification/tick', { runId: 'qr_w276_flags_change', note: 'effective protection flags changed' }, owner.cookie);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.plan.status, 'invalidated');
    assert.ok(r.body.snapshot.invalidation.reasons.includes('protection_flags_changed'));
    assert.equal(r.body.summary.complete, false);
    assert.equal(r.body.summary.invalidation.reasons.includes('protection_flags_changed'), true);
  });
});

// ===========================================================================
// 9. Optional auto-tick: default OFF; opt-in rides the EXISTING schedule tick
// ===========================================================================
test('V7.1 qualification runtime: qualification auto-tick defaults OFF and, when SHALL_V7_QUALIFICATION_TICK/createApp option is ON, uses the existing schedule tick timer only', async () => {
  await withReadyOwner(async ({ ctx, owner, provider }) => {
    const t0 = ctx.clock.now;
    let app = ctx.runtime.app;
    const readiness = await getReadiness(app, owner.cookie);
    const created = await createReadyPlan(app, owner.cookie, readiness, { runId: 'qr_w276_timer', windowId: '30m', buildId: 'build-w276-timer' });
    assert.equal(created.response.status, 201);
    let r = await req(app, 'POST', '/api/v1/v7/qualification/start', { runId: 'qr_w276_timer', explicit: true }, owner.cookie);
    assert.equal(r.status, 200);
    ctx.clock.now = t0 + 4 * MIN;
    r = await req(app, 'POST', '/api/v1/v7/qualification/tick', { runId: 'qr_w276_timer' }, owner.cookie);
    assert.equal(r.status, 200);
    const rev = r.body.snapshot.revision;

    const baseOptions = {
      dbPath: join(ctx.dir, 'v7-qualification.db'), dataDir: ctx.dir,
      v7Now: () => ctx.clock.now, v7WatchdogTickMs: 0, scheduleTickMs: 30_000,
      v7HostResourceFacts: () => ({ ...HW_FACTS }), v7HardwareJobs: [], v7HardwareLoadedModels: [],
      v7HardwareProfile: 'balanced', authTestIdp: provider,
      v7HardwareEnforcement: true, v7BudgetEnforcement: true, v7WatchdogAdmissionBlock: true,
    };

    // Default OFF: an existing schedule tick on a fresh app instance does NOT
    // auto-tick an existing active run (even though 6m of fake time passed).
    ctx.runtime.db.close();
    ctx.clock.now = t0 + 10 * MIN;
    let restarted = createApp({ ...baseOptions, autoStartScheduler: true });
    ctx.runtime = restarted;
    try { if (restarted.scheduleTickTimer) clearInterval(restarted.scheduleTickTimer); } catch { /* ignore */ }
    try { restarted.scheduler?.stop?.(); } catch { /* ignore */ }
    let status = assertOk(await req(restarted.app, 'GET', '/api/v1/v7/qualification/status', undefined, owner.cookie), 'default-off status');
    assert.equal(status.status.tickEnabled, false);
    assert.equal(status.status.currentStatus, 'running');
    assert.equal(status.status.active.revision, rev, 'default OFF: no automatic tick happened');
    assert.equal(status.status.active.wallMs, 4 * MIN);

    // Opt-in ON (explicit createApp option; env default is covered by the
    // default status above): createApp runs the existing schedule tick once at
    // startup, so the stale active run gets an immediate real-clock observation
    // and a 6m unobserved silence becomes observation_gap -> interrupted.
    restarted.db.close();
    restarted = createApp({ ...baseOptions, autoStartScheduler: true, v7QualificationTick: true });
    ctx.runtime = restarted;
    try { if (restarted.scheduleTickTimer) clearInterval(restarted.scheduleTickTimer); } catch { /* ignore */ }
    try { restarted.scheduler?.stop?.(); } catch { /* ignore */ }
    status = assertOk(await req(restarted.app, 'GET', '/api/v1/v7/qualification/status', undefined, owner.cookie), 'opt-in status');
    assert.equal(status.status.tickEnabled, true);
    assert.equal(status.status.currentStatus, 'interrupted');
    assert.equal(status.status.active.wallMs, 10 * MIN);
    assert.equal(status.status.active.activeMs, 4 * MIN, 'the auto-tick gap is sleep, never active time');
    const view = assertOk(await req(restarted.app, 'GET', '/api/v1/v7/qualification/summary?runId=qr_w276_timer', undefined, owner.cookie), 'opt-in summary');
    assert.equal(view.summary.sleepGaps.count, 1);
    assert.equal(view.summary.sleepGaps.items[0].durationMs, 6 * MIN);
    assert.equal(restarted.scheduleTickTimer !== null, true, 'the one existing schedule tick timer exists (no additional qualification timer)');
  });
});
