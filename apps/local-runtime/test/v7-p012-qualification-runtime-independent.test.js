// V7.1 P0-12 / SW-376 / R06 — INDEPENDENT validation of the durable owner-controlled
// qualification runtime (apps/local-runtime/src/qualificationRuntime.js + the
// /api/v1/v7/qualification/* routes in app.js).
//
// Independent of the implementer's test file: this file boots its own temp
// runtime with a temp SQLite DB, temp dataDir and a loopback IdP (owner and a
// signed-in non-owner). Time is the createApp `v7Now` seam (fake clock) except
// for one real short Date.now observation; no real qualification window is run
// or claimed here. No source file is modified by this file.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import {
  V7_QUALIFICATION_STATE_KEY,
  sealQualificationRuntimeState,
} from '../src/qualificationRuntime.js';
import {
  QUALIFICATION_CASES,
  QUALIFICATION_WINDOW_IDS,
  QUALIFICATION_WINDOWS,
} from '../../../packages/shall-product/src/qualificationRunner.js';
import {
  PERFORMANCE_ENDURANCE_WINDOWS,
  evaluatePerformanceEnduranceWindow,
  resolvePerformanceEnduranceWindow,
} from '../../../packages/shall-product/src/performanceEvidence.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

// Ambient SHALL_* switches can change createApp defaults; clear them for this
// file only (restored in after()). Same style as the implementer's test.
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
  label: 'SW-376 independent synthetic/disposable qualification fixture only',
  workspaceId: 'w_w376_synthetic',
  projects: ['p_w376_synthetic_a', 'p_w376_synthetic_b'],
});

function bootRuntime({ clockStart, realClock = false, ...extra } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w376-qual-'));
  // Align the fake clock with the real clock so the loopback auth session (whose
  // expiry is checked against the real Date.now inside auth) is still live.
  const clock = { now: clockStart ?? Date.now() };
  const baseOptions = {
    dbPath: join(dir, 'v7-qualification.db'), dataDir: dir, autoStartScheduler: false,
    v7WatchdogTickMs: 0,
    v7HostResourceFacts: () => ({ ...HW_FACTS }),
    v7HardwareJobs: [], v7HardwareLoadedModels: [], v7HardwareProfile: 'balanced',
    ...extra,
  };
  // realClock uses the production Date.now default (no v7Now seam) for one
  // short, real elapsed observation; every other test injects the clock.
  const runtime = createApp(realClock ? { ...baseOptions } : { ...baseOptions, v7Now: () => clock.now });
  return { runtime, dir, clock, baseOptions, realClock };
}
function stopRuntime(ctx) {
  try { if (ctx?.runtime?.scheduleTickTimer) clearInterval(ctx.runtime.scheduleTickTimer); } catch { /* ignore */ }
  try { ctx?.runtime?.scheduler?.stop?.(); } catch { /* ignore */ }
  try { ctx?.runtime?.db?.close(); } catch { /* already closed */ }
}
function closeRuntime(ctx) {
  stopRuntime(ctx);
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
function ok(response, label = 'request') {
  assert.ok(response.status >= 200 && response.status < 300, `${label}: ${response.status} ${JSON.stringify(response.body)}`);
  return response.body;
}

// ---------------------------------------------------------------------------
// Loopback IdP owner/non-owner (pattern shared by the v7 runtime tests)
// ---------------------------------------------------------------------------
const CLIENT_ID = '1234567890-w376test.apps.googleusercontent.com';
const CLIENT_SECRET = 'w376-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43176/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER = Object.freeze({
  sub: 'google-sub-w376-owner', email: 'w376-owner@example.invalid', email_verified: true,
  name: 'W376 Owner', picture: 'https://example.invalid/w376-owner.png',
});
const SECOND = Object.freeze({
  sub: 'google-sub-w376-second', email: 'w376-second@example.invalid', email_verified: true,
  name: 'W376 Second', picture: 'https://example.invalid/w376-second.png',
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
/**
 * Fake-clock fixture only: sessions are minted with the real clock (authNow),
 * while qualification readiness/policy time is the injected v7Now clock. Once
 * the fake clock passes real-now + the 30m idle TTL the readiness identity
 * check would see an idle-expired session even though the auth gate still
 * accepts the cookie. A real owner ticking a live window has a live session;
 * extend the fixture session TTLs so identity stays valid for the whole window.
 */
function extendOwnerSessionForFakeClock(ctx) {
  const far = iso(ctx.clock.now + 365 * DAY);
  ctx.runtime.db.prepare('UPDATE shall_account_sessions SET idle_ttl_ms = ?, idle_expires_at = ?, absolute_expires_at = ?')
    .run(365 * DAY, far, far);
}
/** Renew the synthetic backup fixture so unattended readiness stays valid across a long fake-clock window. */
function refreshReadyBackupEvidence(ctx) {
  const stamp = iso(ctx.clock.now);
  ctx.runtime.db.prepare('UPDATE backups SET ts = ? WHERE id = ?').run(stamp, 'bk_w376_synthetic');
  ctx.runtime.db.prepare('UPDATE recovery_tests SET finished_at = ? WHERE id = ?').run(stamp, 'rt_w376_synthetic');
}
async function linkIdentity(runtime, { subject, ownerUserId = runtime.bootstrap.owner.id, key }) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w376-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({ ownerUserId, issuer: ISSUER, subject, idempotencyKey: key ?? `w376-link-${subject}` });
  return service.completeLink({ claimId: claim.id, proofToken: proof.token, confirmation: { type: 'w376-test-verified-identity' } });
}
function createSecondAccount(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const orgId = 'o_w376_second';
  const userId = 'u_w376_second_owner';
  const workspaceId = 'w_w376_second';
  const projectId = 'p_w376_second';
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)').run(orgId, owner.tenant_id, 'W376 Second Org');
  runtime.db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
    .run(userId, owner.tenant_id, 'w376-second@example.invalid', 'W376 Second Owner', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)').run(orgId, userId, 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)').run(workspaceId, orgId, 'W376 Second Workspace');
  runtime.db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
    .run(projectId, workspaceId, 'W376 Second Project', 'greenfield', 'active');
  return { orgId, userId, workspaceId, projectId };
}

/**
 * Seed a fresh completed backup + non-synthetic verified restore so readiness
 * can be true. `backupTs` lets a test age the backup evidence deliberately.
 */
function seedReadyBackupEvidence(ctx, backupTs = ctx.clock.now) {
  const stamp = iso(ctx.clock.now);
  ctx.runtime.db.prepare('INSERT INTO backups (id, ts, destination, manifest_json, integrity_hash, status) VALUES (?,?,?,?,?,?)')
    .run('bk_w376_synthetic', iso(backupTs), 'fixture://w376-synthetic-backup', '{"synthetic":true}', 'sha256:w376-fixture', 'completed');
  ctx.runtime.db.prepare('INSERT INTO recovery_tests (id, backup_id, started_at, finished_at, result_json) VALUES (?,?,?,?,?)')
    .run('rt_w376_synthetic', 'bk_w376_synthetic', iso(ctx.clock.now - 5000), stamp,
      JSON.stringify({ ok: true, method: 'w376-synthetic-fixture-restore' }));
}

async function withReadyOwner(fn, extra = {}, opts = {}) {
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
        ...(opts.realClock ? { realClock: true } : {}),
      });
      try {
        await linkIdentity(ctx.runtime, { subject: OWNER.sub });
        const owner = await signIn(ctx.runtime.app);
        seedReadyBackupEvidence(ctx, opts.backupTs ?? (opts.realClock ? Date.now() : ctx.clock.now));
        if (!opts.realClock) extendOwnerSessionForFakeClock(ctx);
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
    runId: input.runId ?? 'qr_w376_plan',
    windowId: input.windowId ?? '30m',
    buildId: input.buildId ?? 'build-w376-a',
    flags: input.flags ?? flags,
    scope: input.scope ?? SYNTHETIC_SCOPE,
  }, cookie);
  return { response, flags };
}

// ===========================================================================
// 1. Auth matrix: signed-out 401, signed-in non-owner 403, owner reaches handlers
// ===========================================================================
test('V7.1 qualification independent: every qualification route is owner-only — signed-out 401, non-owner 403, owner reaches handler', async () => {
  await withReadyOwner(async ({ ctx, owner }) => {
    const app = ctx.runtime.app;

    const getPaths = [
      '/api/v1/v7/qualification/status',
      '/api/v1/v7/qualification/windows',
      '/api/v1/v7/qualification/plans',
      '/api/v1/v7/qualification/plans/qr_w376_missing',
      '/api/v1/v7/qualification/summary',
    ];
    const postPaths = [
      '/api/v1/v7/qualification/plans', '/api/v1/v7/qualification/start', '/api/v1/v7/qualification/tick',
      '/api/v1/v7/qualification/pause', '/api/v1/v7/qualification/resume', '/api/v1/v7/qualification/observe',
      '/api/v1/v7/qualification/outcomes', '/api/v1/v7/qualification/incidents',
      '/api/v1/v7/qualification/incidents/resolve', '/api/v1/v7/qualification/defects',
      '/api/v1/v7/qualification/defects/resolve', '/api/v1/v7/qualification/daily-log',
    ];

    for (const path of getPaths) {
      const res = await req(app, 'GET', path);
      assert.equal(res.status, 401, `signed-out GET ${path}`);
      assert.equal(res.body.code, 'auth/not-signed-in');
    }
    for (const path of postPaths) {
      const res = await req(app, 'POST', path, {});
      assert.equal(res.status, 401, `signed-out POST ${path}`);
      assert.equal(res.body.code, 'auth/not-signed-in');
    }

    // A second signed-in account that is NOT the instance owner.
    const second = createSecondAccount(ctx.runtime);
    await linkIdentity(ctx.runtime, { subject: SECOND.sub, ownerUserId: second.userId });
    const other = await signIn(app, { params: { test_user: '1' } });

    for (const path of getPaths) {
      const res = await req(app, 'GET', path, undefined, other.cookie);
      assert.equal(res.status, 403, `non-owner GET ${path}`);
      assert.equal(res.body.code, 'authz/route-not-wired');
    }
    for (const path of postPaths) {
      const res = await req(app, 'POST', path, {
        runId: 'qr_w376_nonowner', windowId: '30m', buildId: 'build-x', flags: {}, scope: SYNTHETIC_SCOPE,
        explicit: true, ownerId: ctx.runtime.bootstrap.owner.id, actor: ctx.runtime.bootstrap.owner.id,
      }, other.cookie);
      assert.equal(res.status, 403, `non-owner POST ${path}`);
      assert.equal(res.body.code, 'authz/route-not-wired');
    }

    // The non-owner attempts created nothing and cannot even read the status.
    const plans = ok(await req(app, 'GET', '/api/v1/v7/qualification/plans', undefined, owner.cookie), 'owner plans');
    assert.deepEqual(plans.plans, []);
    assert.equal(plans.qualificationDays, 0);
    assert.equal(ctx.runtime.db.prepare('SELECT COUNT(*) c FROM workforce_settings WHERE key = ?').get(V7_QUALIFICATION_STATE_KEY).c, 0);

    // Owner: reads succeed; a handler-level validation error (not an auth error)
    // proves the request reached the route.
    const status = ok(await req(app, 'GET', '/api/v1/v7/qualification/status', undefined, owner.cookie), 'owner status');
    assert.equal(status.status.healthy, true);
    assert.equal(status.status.qualificationDays, 0);
    assert.equal((await req(app, 'GET', '/api/v1/v7/qualification/windows', undefined, owner.cookie)).status, 200);
    const invalid = await req(app, 'POST', '/api/v1/v7/qualification/plans', { windowId: '30m' }, owner.cookie);
    assert.equal(invalid.status, 400);
    assert.equal(invalid.body.code, 'qualification_runtime/scope_not_synthetic');
    // The owner response never echoes a session cookie / secret.
    assert.equal(JSON.stringify(status).includes('shall_web_session'), false);
    assert.equal(JSON.stringify(status).includes(CLIENT_SECRET), false);
  });
});

// ===========================================================================
// 2. Honest default state + immutable fixed windows
// ===========================================================================
test('V7.1 qualification independent: fresh runtime reports 0 days / not_started and the six fixed windows with fixed durations + checkpoints', async () => {
  const ctx = bootRuntime({ clockStart: Date.parse('2026-12-23T10:00:00.000Z') });
  try {
    const status = ok(await req(ctx.runtime.app, 'GET', '/api/v1/v7/qualification/status'), 'status');
    assert.equal(status.status.currentStatus, 'not_started');
    assert.equal(status.status.statePresent, false);
    assert.equal(status.status.qualificationDays, 0);
    assert.equal(status.status.qualificationAccounting.completedRuns, 0);
    assert.equal(status.status.qualificationAccounting.completedWindowMs, 0);
    assert.equal(status.status.tickEnabled, false);
    assert.equal(status.status.counts.total, 0);
    assert.equal(ctx.runtime.db.prepare('SELECT COUNT(*) c FROM workforce_settings WHERE key = ?').get(V7_QUALIFICATION_STATE_KEY).c, 0,
      'a read must not create a qualification row');

    const windows = (await req(ctx.runtime.app, 'GET', '/api/v1/v7/qualification/windows')).body;
    assert.deepEqual(windows.windowIds, [...QUALIFICATION_WINDOW_IDS]);
    const expected = {
      '30m': [30 * MIN, 3, false], '2h': [2 * HOUR, 3, false], '8h': [8 * HOUR, 3, true],
      '24h': [24 * HOUR, 4, true], '7d': [7 * DAY, 7, true], '14d': [14 * DAY, 14, true],
    };
    for (const w of windows.windows) {
      const [durationMs, checkpointCount, requiresUnattended] = expected[w.id];
      assert.equal(w.durationMs, durationMs, w.id);
      assert.equal(w.checkpoints.length, checkpointCount, `${w.id} checkpoints`);
      assert.equal(w.requiresUnattended, requiresUnattended, `${w.id} requiresUnattended`);
      assert.equal(w.checkpoints[w.checkpoints.length - 1].atMs, durationMs, `${w.id} last checkpoint at window end`);
      assert.equal(w.checkpoints[w.checkpoints.length - 1].id, `${w.id}-cp-${String(checkpointCount).padStart(2, '0')}`);
    }
    assert.deepEqual(windows.cases.map((item) => item.id), [...QUALIFICATION_CASES.map((item) => item.id)]);
    assert.equal(windows.cases.length, 10);
    assert.equal(windows.policyDefaults.maxObservationGapMs, 5 * MIN);
    assert.equal(windows.policyDefaults.checkpointGraceMs, 15 * MIN);
    // No request field can supply a looser policy.
    const windowsAgain = await req(ctx.runtime.app, 'GET', '/api/v1/v7/qualification/windows?maxObservationGapMs=999999999');
    assert.equal(windowsAgain.body.policyDefaults.maxObservationGapMs, 5 * MIN);
    const plans = (await req(ctx.runtime.app, 'GET', '/api/v1/v7/qualification/plans')).body;
    assert.deepEqual(plans.plans, []);
    assert.equal(plans.qualificationDays, 0);
  } finally { closeRuntime(ctx); }
});

// ===========================================================================
// 3. Plan/create validation and the unattended readiness gate
// ===========================================================================
test('V7.1 qualification independent: create validation fails closed; an unattended window cannot start when unattendedAllowed is false (a supervised window can)', async () => {
  await withReadyOwner(async ({ ctx, owner }) => {
    const app = ctx.runtime.app;
    const readiness = await getReadiness(app, owner.cookie);
    const flags = flagsFromReadiness(readiness);

    // Synthetic scope acknowledgement is mandatory; a real-data marker is refused.
    let r = await req(app, 'POST', '/api/v1/v7/qualification/plans', {
      runId: 'qr_w376_bad_scope', windowId: '30m', buildId: 'build-w376', flags,
      scope: { synthetic: true, disposable: true, label: 'x', realCustomerData: true },
    }, owner.cookie);
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'qualification_runtime/scope_not_synthetic');
    assert.ok(r.body.details.errors.some((item) => item.code === 'real_customer_data_forbidden'));

    // flags must equal the server-captured readiness effective flags.
    r = await req(app, 'POST', '/api/v1/v7/qualification/plans', {
      runId: 'qr_w376_bad_flags', windowId: '30m', buildId: 'build-w376',
      flags: { ...flags, SHALL_V7_HARDWARE_ENFORCEMENT: !flags.SHALL_V7_HARDWARE_ENFORCEMENT },
      scope: SYNTHETIC_SCOPE,
    }, owner.cookie);
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'qualification_runtime/flags_mismatch');

    // Missing build/window.
    r = await req(app, 'POST', '/api/v1/v7/qualification/plans', { windowId: '30m', flags, scope: SYNTHETIC_SCOPE }, owner.cookie);
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'qualification_runtime/build_required');
    r = await req(app, 'POST', '/api/v1/v7/qualification/plans', { windowId: 'nope', buildId: 'b', flags, scope: SYNTHETIC_SCOPE }, owner.cookie);
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'invalid-window');

    // Create + start without explicit:true is a 409; state stays not_started with 0 elapsed.
    const created = await createReadyPlan(app, owner.cookie, readiness, { runId: 'qr_w376_30m', windowId: '30m' });
    assert.equal(created.response.status, 201, JSON.stringify(created.response.body));
    r = await req(app, 'POST', '/api/v1/v7/qualification/start', { runId: 'qr_w376_30m' }, owner.cookie);
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'start-blocked');
    assert.ok(r.body.blockers.some((item) => item.code === 'explicit_start_required'));
    r = await req(app, 'POST', '/api/v1/v7/qualification/start', { runId: 'qr_w376_30m', explicit: 'true' }, owner.cookie);
    assert.equal(r.status, 409, 'explicit must be boolean true');
    let summary = ok(await req(app, 'GET', '/api/v1/v7/qualification/summary?runId=qr_w376_30m', undefined, owner.cookie), 'summary');
    assert.equal(summary.summary.status, 'not_started');
    assert.equal(summary.summary.elapsed.wallMs, 0);
    assert.equal(summary.summary.elapsed.activeMs, 0);
    assert.equal(summary.startReadiness.ready, true);

  });

  await withReadyOwner(async ({ ctx, owner }) => {
    const app = ctx.runtime.app;
    // hardware enforcement OFF -> Disabled (not Blocked): supervisedReady stays
    // true, unattendedAllowed becomes false. The readiness surface must reflect it.
    const readiness = await getReadiness(app, owner.cookie);
    assert.equal(readiness.supervisedReady, true);
    assert.equal(readiness.unattendedAllowed, false);
    const flags = flagsFromReadiness(readiness);
    assert.equal(flags.SHALL_V7_HARDWARE_ENFORCEMENT, false);

    let r = await req(app, 'POST', '/api/v1/v7/qualification/plans', {
      runId: 'qr_w376_8h_blocked', windowId: '8h', buildId: 'build-w376', flags, scope: SYNTHETIC_SCOPE,
    }, owner.cookie);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.startReadiness.ready, false);
    assert.ok(r.body.startReadiness.blockers.some((item) => item.code === 'unattended_not_allowed'));
    r = await req(app, 'POST', '/api/v1/v7/qualification/start', { runId: 'qr_w376_8h_blocked', explicit: true }, owner.cookie);
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'start-blocked');
    assert.ok(r.body.blockers.some((item) => item.code === 'unattended_not_allowed'));
    const after = ok(await req(app, 'GET', '/api/v1/v7/qualification/plans/qr_w376_8h_blocked', undefined, owner.cookie), 'plan');
    assert.equal(after.plan.status, 'not_started');
    assert.equal(after.plan.wallMs, 0);

    // A supervised 30m window CAN start under the same readiness (no unattended requirement).
    const created = await createReadyPlan(app, owner.cookie, readiness, { runId: 'qr_w376_30m_supervised', windowId: '30m' });
    assert.equal(created.response.status, 201, JSON.stringify(created.response.body));
    r = await req(app, 'POST', '/api/v1/v7/qualification/start', { runId: 'qr_w376_30m_supervised', explicit: true }, owner.cookie);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.plan.status, 'running');
  }, { v7HardwareEnforcement: false });
});

// ===========================================================================
// 4. HTTP body cannot inject dates, status, owner or readiness
// ===========================================================================
test('V7.1 qualification independent: request bodies cannot inject timestamps, status, owner, duration or a ready snapshot', async () => {
  await withReadyOwner(async ({ ctx, owner }) => {
    const app = ctx.runtime.app;
    const t0 = ctx.clock.now;
    const readiness = await getReadiness(app, owner.cookie);
    const flags = flagsFromReadiness(readiness);
    const ownerId = ctx.runtime.bootstrap.owner.id;

    const created = await req(app, 'POST', '/api/v1/v7/qualification/plans', {
      runId: 'qr_w376_inject', windowId: '30m', buildId: 'build-w376-inject', flags, scope: SYNTHETIC_SCOPE,
      // hostile extra fields: none of these may be accepted as authority
      status: 'completed', startedAt: iso(t0 - 10 * DAY), startedAtMs: t0 - 10 * DAY,
      completedAt: iso(t0), durationMs: 1, qualificationDays: 14, ownerId: 'evil-owner', owner: 'evil-owner',
      readiness: { supervisedReady: true, unattendedAllowed: true, evaluatedAt: iso(t0), evaluatedAtMs: t0 },
      policy: { maxObservationGapMs: 10 * DAY }, revision: 999,
    }, owner.cookie);
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(created.body.plan.status, 'not_started');
    assert.equal(created.body.plan.owner, ownerId, 'owner comes from the authenticated request, not the body');
    assert.equal(created.body.plan.durationMs, 30 * MIN);
    assert.equal(created.body.snapshot.status, 'not_started');
    assert.equal(created.body.snapshot.policy.maxObservationGapMs, 5 * MIN);
    assert.equal(created.body.snapshot.readiness.unattendedAllowed, readiness.unattendedAllowed,
      'readiness comes from the server capture (SW-401: unattended is false without egress + a budget limit)');
    assert.equal(created.body.plan.qualificationDays, 0);

    // Start with a far-future `at` / startedAt in the body: ignored.
    let r = await req(app, 'POST', '/api/v1/v7/qualification/start', {
      runId: 'qr_w376_inject', explicit: true, at: iso(t0 + 100 * DAY), startedAt: iso(t0 + 100 * DAY),
      startedAtMs: t0 + 100 * DAY, status: 'completed', qualificationDays: 14,
    }, owner.cookie);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.snapshot.startedAtMs, t0);
    assert.equal(r.body.snapshot.status, 'running');
    assert.equal(r.body.snapshot.wallMs, 0);

    // A tick at +4m with `at` 10 days ahead only records 4 real (fake-clock) minutes.
    ctx.clock.now = t0 + 4 * MIN;
    r = await req(app, 'POST', '/api/v1/v7/qualification/tick', {
      runId: 'qr_w376_inject', at: iso(t0 + 10 * DAY), lastObservationAt: iso(t0 + 10 * DAY),
      lastObservationAtMs: t0 + 10 * DAY, wallMs: 30 * MIN, activeMs: 30 * MIN, status: 'completed',
    }, owner.cookie);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.snapshot.lastObservationAtMs, t0 + 4 * MIN);
    assert.equal(r.body.summary.elapsed.wallMs, 4 * MIN);
    assert.equal(r.body.summary.elapsed.activeMs, 4 * MIN);
    assert.equal(r.body.summary.complete, false);

    // Observe / outcome with forged timestamps: clock comes from the server.
    const cpId = r.body.snapshot.checkpoints[0].id;
    r = await req(app, 'POST', '/api/v1/v7/qualification/observe', {
      runId: 'qr_w376_inject', checkpointId: cpId, at: iso(t0 + 30 * MIN), observedAtMs: t0 + 30 * MIN,
    }, owner.cookie);
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'checkpoint-not-due');
    r = await req(app, 'POST', '/api/v1/v7/qualification/outcomes', {
      runId: 'qr_w376_inject', caseId: 'feature', outcome: 'verified', at: iso(t0 + 30 * MIN),
      updatedAt: iso(t0 + 30 * MIN), completedAt: iso(t0 + 30 * MIN),
    }, owner.cookie);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.summary.complete, false);
    assert.equal(r.body.snapshot.outcomes.find((o) => o.caseId === 'feature').updatedAtMs, t0 + 4 * MIN);

    // The persisted snapshot is sealed and the qualificationDays view is still 0.
    const status = ok(await req(app, 'GET', '/api/v1/v7/qualification/status', undefined, owner.cookie), 'status');
    assert.equal(status.status.qualificationDays, 0);
    const row = ctx.runtime.db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(V7_QUALIFICATION_STATE_KEY);
    assert.ok(row && row.value_json.includes('shall.v7QualificationRuntime.state.v1'));
  });
});

// ===========================================================================
// 5. Small samples / repeated calls cannot accelerate; 30m completes only at
//    real (fake-clock) 30m wall AND active with every checkpoint observed.
// ===========================================================================
test('V7.1 qualification independent: 50 same-time ticks, all outcomes and repeated early observations cannot complete 30m; wall+active+checkpoints are all required', async () => {
  await withReadyOwner(async ({ ctx, owner }) => {
    const app = ctx.runtime.app;
    const t0 = ctx.clock.now;
    const readiness = await getReadiness(app, owner.cookie);
    const created = await createReadyPlan(app, owner.cookie, readiness, { runId: 'qr_w376_small', windowId: '30m', buildId: 'build-w376-small' });
    assert.equal(created.response.status, 201, JSON.stringify(created.response.body));
    let r = await req(app, 'POST', '/api/v1/v7/qualification/start', { runId: 'qr_w376_small', explicit: true }, owner.cookie);
    assert.equal(r.status, 200);

    // 50 ticks at the SAME clock instant: no elapsed time, no checkpoint due.
    let last;
    for (let i = 0; i < 50; i += 1) {
      r = await req(app, 'POST', '/api/v1/v7/qualification/tick', { runId: 'qr_w376_small', note: `same-time tick ${i}` }, owner.cookie);
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(r.body.summary.elapsed.wallMs, 0);
      assert.equal(r.body.summary.elapsed.activeMs, 0);
      assert.equal(r.body.summary.complete, false);
      last = r.body;
    }
    assert.equal(last.snapshot.status, 'running');
    assert.ok(last.snapshot.revision >= 51);

    // All ten outcomes verified at t0 (day 0) never complete the window.
    for (const caseId of QUALIFICATION_CASES.map((item) => item.id)) {
      r = await req(app, 'POST', '/api/v1/v7/qualification/outcomes', {
        runId: 'qr_w376_small', caseId, outcome: 'verified', note: `w376 fixture ${caseId}`,
      }, owner.cookie);
      assert.equal(r.status, 200, JSON.stringify(r.body));
    }
    let summary = ok(await req(app, 'GET', '/api/v1/v7/qualification/summary?runId=qr_w376_small', undefined, owner.cookie), 'summary');
    assert.equal(summary.summary.outcomes.fullyVerified, true);
    assert.equal(summary.summary.complete, false);
    assert.equal(summary.summary.status, 'running');
    assert.equal(summary.summary.elapsed.wallMs, 0);

    const afterOutcomes = (await req(app, 'GET', '/api/v1/v7/qualification/plans/qr_w376_small', undefined, owner.cookie)).body;
    assert.equal(afterOutcomes.snapshot.revision, last.snapshot.revision + 10, 'each recorded outcome bumps the sealed revision once');

    // Repeated observe attempts before due are all rejected and change nothing.
    for (let i = 0; i < 20; i += 1) {
      r = await req(app, 'POST', '/api/v1/v7/qualification/observe', { runId: 'qr_w376_small', checkpointId: '30m-cp-01' }, owner.cookie);
      assert.equal(r.status, 409);
      assert.equal(r.body.code, 'checkpoint-not-due');
    }
    assert.equal((await req(app, 'GET', '/api/v1/v7/qualification/plans/qr_w376_small', undefined, owner.cookie)).body.snapshot.revision, afterOutcomes.snapshot.revision);

    // Advance in <=5m steps (so no observation gap is created) to 25m; observe
    // the two due checkpoints late, but never get completion early.
    for (const m of [4, 5, 10, 15, 20, 25]) {
      ctx.clock.now = t0 + m * MIN;
      r = await req(app, 'POST', '/api/v1/v7/qualification/tick', { runId: 'qr_w376_small' }, owner.cookie);
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.notEqual(r.body.plan.status, 'completed');
    }
    assert.equal(r.body.summary.elapsed.wallMs, 25 * MIN);
    assert.equal(r.body.summary.elapsed.activeMs, 25 * MIN);
    for (const cp of ['30m-cp-01', '30m-cp-02']) {
      r = await req(app, 'POST', '/api/v1/v7/qualification/observe', { runId: 'qr_w376_small', checkpointId: cp, note: 'late synthetic observation' }, owner.cookie);
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(r.body.summary.complete, false);
    }
    const cp3 = await req(app, 'POST', '/api/v1/v7/qualification/observe', { runId: 'qr_w376_small', checkpointId: '30m-cp-03' }, owner.cookie);
    assert.equal(cp3.status, 409);
    assert.equal(cp3.body.code, 'checkpoint-not-due');

    // 29m59s: all ten outcomes verified + two of three checkpoints -> still not complete.
    ctx.clock.now = t0 + 30 * MIN - 1000;
    r = await req(app, 'POST', '/api/v1/v7/qualification/tick', { runId: 'qr_w376_small' }, owner.cookie);
    assert.equal(r.status, 200);
    assert.equal(r.body.summary.elapsed.wallMs, 30 * MIN - 1000);
    assert.equal(r.body.summary.elapsed.activeMs, 30 * MIN - 1000);
    assert.equal(r.body.summary.complete, false);
    assert.equal(r.body.plan.status, 'running');
    assert.ok(r.body.summary.completionBlockers.some((b) => b.code === 'wall_time_remaining'));

    // Exactly 30m: cp3 is due but not yet observed -> checkpoint_due, not complete.
    ctx.clock.now = t0 + 30 * MIN;
    r = await req(app, 'POST', '/api/v1/v7/qualification/tick', { runId: 'qr_w376_small' }, owner.cookie);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.plan.status, 'checkpoint_due');
    assert.equal(r.body.summary.complete, false);
    assert.ok(r.body.summary.completionBlockers.some((b) => b.code === 'checkpoints_outstanding'));

    // The last required checkpoint is observed at exactly its due time -> completed.
    r = await req(app, 'POST', '/api/v1/v7/qualification/observe', { runId: 'qr_w376_small', checkpointId: '30m-cp-03' }, owner.cookie);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.plan.status, 'completed');
    assert.equal(r.body.summary.complete, true);
    assert.equal(r.body.summary.elapsed.wallMs, 30 * MIN);
    assert.equal(r.body.summary.elapsed.activeMs, 30 * MIN);
    assert.equal(r.body.summary.elapsed.pausedMs, 0);
    assert.equal(r.body.summary.elapsed.sleepGapMs, 0);
    assert.equal(r.body.summary.elapsed.accountingHolds, true);
    assert.equal(r.body.plan.qualificationDays, 30 * MIN / DAY);

    const status = ok(await req(app, 'GET', '/api/v1/v7/qualification/status', undefined, owner.cookie), 'status');
    assert.equal(status.status.qualificationDays, 30 * MIN / DAY);
    assert.equal(status.status.qualificationAccounting.completedRuns, 1);
    assert.equal(status.status.qualificationAccounting.completedWindowMs, 30 * MIN);
    assert.ok(status.status.qualificationDays < 1, '30m is never rounded up to a qualification day');

    // Terminal: no further tick; outcomes may still be recorded after completion.
    r = await req(app, 'POST', '/api/v1/v7/qualification/tick', { runId: 'qr_w376_small' }, owner.cookie);
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'run-terminal');
  });
});

// ===========================================================================
// 6. Pause excludes time, resume continues only on active time, late
//    checkpoints cannot complete the window before active 30m is reached
// ===========================================================================
test('V7.1 qualification independent: pause/resume keeps active time honest; observe while paused is 409; late checkpoints do not complete early', async () => {
  await withReadyOwner(async ({ ctx, owner }) => {
    const app = ctx.runtime.app;
    const t0 = ctx.clock.now;
    const readiness = await getReadiness(app, owner.cookie);
    const created = await createReadyPlan(app, owner.cookie, readiness, { runId: 'qr_w376_pause', windowId: '30m', buildId: 'build-w376-pause' });
    assert.equal(created.response.status, 201, JSON.stringify(created.response.body));
    let r = await req(app, 'POST', '/api/v1/v7/qualification/start', { runId: 'qr_w376_pause', explicit: true }, owner.cookie);
    assert.equal(r.status, 200, JSON.stringify(r.body));

    // +5m: a first in-policy heartbeat (direct 10m silence would be a gap).
    ctx.clock.now = t0 + 5 * MIN;
    r = await req(app, 'POST', '/api/v1/v7/qualification/tick', { runId: 'qr_w376_pause' }, owner.cookie);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.plan.status, 'running');
    assert.equal(r.body.summary.elapsed.activeMs, 5 * MIN);

    // +10m: checkpoint 1 due exactly on time.
    ctx.clock.now = t0 + 10 * MIN;
    r = await req(app, 'POST', '/api/v1/v7/qualification/tick', { runId: 'qr_w376_pause' }, owner.cookie);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.plan.status, 'checkpoint_due');
    r = await req(app, 'POST', '/api/v1/v7/qualification/observe', { runId: 'qr_w376_pause', checkpointId: '30m-cp-01' }, owner.cookie);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.snapshot.checkpoints[0].late, false);
    assert.equal(r.body.summary.elapsed.activeMs, 10 * MIN);

    // Pause at +12m: wall 12m, active 12m.
    ctx.clock.now = t0 + 12 * MIN;
    r = await req(app, 'POST', '/api/v1/v7/qualification/pause', { runId: 'qr_w376_pause', reason: 'owner synthetic pause' }, owner.cookie);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.plan.status, 'paused');
    assert.equal(r.body.summary.elapsed.activeMs, 12 * MIN);
    assert.equal(r.body.summary.interventions.manualPauses, 1);

    // 13m later, still paused: the 13m is paused (not a gap, not active).
    ctx.clock.now = t0 + 25 * MIN;
    r = await req(app, 'POST', '/api/v1/v7/qualification/tick', { runId: 'qr_w376_pause' }, owner.cookie);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.plan.status, 'paused');
    assert.equal(r.body.summary.elapsed.wallMs, 25 * MIN);
    assert.equal(r.body.summary.elapsed.activeMs, 12 * MIN);
    assert.equal(r.body.summary.elapsed.pausedMs, 13 * MIN);
    assert.equal(r.body.summary.elapsed.sleepGapMs, 0, 'a paused run never becomes an observation gap');
    const pausedRevision = r.body.snapshot.revision;

    // Observing a checkpoint while paused is refused and changes nothing.
    r = await req(app, 'POST', '/api/v1/v7/qualification/observe', { runId: 'qr_w376_pause', checkpointId: '30m-cp-02' }, owner.cookie);
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'run-paused');
    assert.equal((await req(app, 'GET', '/api/v1/v7/qualification/plans/qr_w376_pause', undefined, owner.cookie)).body.snapshot.revision, pausedRevision);

    // Resume at +27m: paused bucket becomes 15m; checkpoint 2 is now due.
    ctx.clock.now = t0 + 27 * MIN;
    r = await req(app, 'POST', '/api/v1/v7/qualification/resume', { runId: 'qr_w376_pause', note: 'owner synthetic resume' }, owner.cookie);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.plan.status, 'checkpoint_due');
    assert.equal(r.body.summary.elapsed.wallMs, 27 * MIN);
    assert.equal(r.body.summary.elapsed.activeMs, 12 * MIN);
    assert.equal(r.body.summary.elapsed.pausedMs, 15 * MIN);
    assert.equal(r.body.summary.interventions.manualResumes, 1);

    ctx.clock.now = t0 + 30 * MIN;
    r = await req(app, 'POST', '/api/v1/v7/qualification/tick', { runId: 'qr_w376_pause' }, owner.cookie);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.summary.elapsed.activeMs, 15 * MIN);
    r = await req(app, 'POST', '/api/v1/v7/qualification/observe', { runId: 'qr_w376_pause', checkpointId: '30m-cp-02' }, owner.cookie);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.snapshot.checkpoints[1].late, true);
    assert.equal(r.body.snapshot.checkpoints[1].lateByMs, 10 * MIN);

    ctx.clock.now = t0 + 35 * MIN;
    r = await req(app, 'POST', '/api/v1/v7/qualification/tick', { runId: 'qr_w376_pause' }, owner.cookie);
    assert.equal(r.status, 200);
    assert.equal(r.body.summary.elapsed.activeMs, 20 * MIN);
    ctx.clock.now = t0 + 40 * MIN;
    r = await req(app, 'POST', '/api/v1/v7/qualification/tick', { runId: 'qr_w376_pause' }, owner.cookie);
    assert.equal(r.status, 200);
    assert.equal(r.body.summary.elapsed.activeMs, 25 * MIN);
    assert.equal(r.body.summary.complete, false);
    // Observe the last checkpoint late while active is still 5m short.
    r = await req(app, 'POST', '/api/v1/v7/qualification/observe', { runId: 'qr_w376_pause', checkpointId: '30m-cp-03' }, owner.cookie);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.snapshot.checkpoints[2].lateByMs, 10 * MIN);
    assert.equal(r.body.summary.complete, false, 'all checkpoints observed while active < 30m does not complete');
    assert.ok(r.body.summary.completionBlockers.some((b) => b.code === 'active_time_remaining'));

    // +45m: active reaches 30m (wall 45m, paused 15m) with every checkpoint observed -> completed.
    ctx.clock.now = t0 + 45 * MIN;
    r = await req(app, 'POST', '/api/v1/v7/qualification/tick', { runId: 'qr_w376_pause' }, owner.cookie);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.plan.status, 'completed');
    assert.equal(r.body.summary.complete, true);
    assert.equal(r.body.summary.elapsed.wallMs, 45 * MIN);
    assert.equal(r.body.summary.elapsed.activeMs, 30 * MIN);
    assert.equal(r.body.summary.elapsed.pausedMs, 15 * MIN);
    assert.equal(r.body.summary.elapsed.sleepGapMs, 0);
    assert.equal(r.body.summary.elapsed.interruptedMs, 0);
    assert.equal(r.body.summary.elapsed.accountingHolds, true);
    assert.equal(r.body.summary.completionBlockers.length, 0);
    assert.equal(r.body.plan.qualificationDays, 30 * MIN / DAY);

    const status = ok(await req(app, 'GET', '/api/v1/v7/qualification/status', undefined, owner.cookie), 'status');
    assert.equal(status.status.qualificationDays, 30 * MIN / DAY);
    assert.equal(status.status.qualificationAccounting.completedRuns, 1);
  });
});

// ===========================================================================
// 7. Observation gap: silence > 5m is a sleep gap and interrupts; resume and
//    late observations are explicit; active never includes the gap.
// ===========================================================================
test('V7.1 qualification independent: silence over maxObservationGapMs interrupts + records the whole gap as sleep; exactly 5m stays active; manual resume is required', async () => {
  await withReadyOwner(async ({ ctx, owner }) => {
    const app = ctx.runtime.app;
    const t0 = ctx.clock.now;
    const readiness = await getReadiness(app, owner.cookie);
    const created = await createReadyPlan(app, owner.cookie, readiness, { runId: 'qr_w376_gap', windowId: '30m', buildId: 'build-w376-gap' });
    assert.equal(created.response.status, 201, JSON.stringify(created.response.body));
    let r = await req(app, 'POST', '/api/v1/v7/qualification/start', { runId: 'qr_w376_gap', explicit: true }, owner.cookie);
    assert.equal(r.status, 200, JSON.stringify(r.body));

    // Exactly 5m == maxObservationGapMs: NOT larger -> active time, no gap.
    ctx.clock.now = t0 + 5 * MIN;
    r = await req(app, 'POST', '/api/v1/v7/qualification/tick', { runId: 'qr_w376_gap' }, owner.cookie);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.plan.status, 'running');
    assert.equal(r.body.summary.elapsed.activeMs, 5 * MIN);
    assert.equal(r.body.summary.sleepGaps.count, 0);

    // 7m of silence: the whole 7m is sleepGapMs, status interrupted, not active.
    ctx.clock.now = t0 + 12 * MIN;
    r = await req(app, 'POST', '/api/v1/v7/qualification/tick', { runId: 'qr_w376_gap' }, owner.cookie);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.plan.status, 'interrupted');
    assert.equal(r.body.snapshot.statusReason, 'observation_gap');
    assert.equal(r.body.summary.elapsed.wallMs, 12 * MIN);
    assert.equal(r.body.summary.elapsed.activeMs, 5 * MIN);
    assert.equal(r.body.summary.elapsed.sleepGapMs, 7 * MIN);
    assert.equal(r.body.summary.elapsed.accountingHolds, true);
    assert.equal(r.body.summary.sleepGaps.count, 1);
    assert.equal(r.body.summary.sleepGaps.items[0].source, 'observation_gap');
    assert.equal(r.body.summary.sleepGaps.items[0].startedAtMs, t0 + 5 * MIN);
    assert.equal(r.body.summary.sleepGaps.items[0].endedAtMs, t0 + 12 * MIN);
    assert.equal(r.body.summary.sleepGaps.items[0].durationMs, 7 * MIN);
    assert.ok(r.body.summary.completionBlockers.some((b) => b.code === 'interrupted'));

    // Pause is refused while interrupted.
    r = await req(app, 'POST', '/api/v1/v7/qualification/pause', { runId: 'qr_w376_gap' }, owner.cookie);
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'invalid-state');

    // Resume at +15m: the 3m waiting time is interruptedMs (never active).
    ctx.clock.now = t0 + 15 * MIN;
    r = await req(app, 'POST', '/api/v1/v7/qualification/resume', { runId: 'qr_w376_gap', note: 'resume after synthetic gap' }, owner.cookie);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.plan.status, 'checkpoint_due');
    assert.equal(r.body.summary.elapsed.wallMs, 15 * MIN);
    assert.equal(r.body.summary.elapsed.activeMs, 5 * MIN);
    assert.equal(r.body.summary.elapsed.sleepGapMs, 7 * MIN);
    assert.equal(r.body.summary.elapsed.interruptedMs, 3 * MIN);
    assert.equal(r.body.summary.elapsed.accountingHolds, true);

    // Late checkpoint 1 (due +10m) observed at +15m: lateBy 5m.
    r = await req(app, 'POST', '/api/v1/v7/qualification/observe', { runId: 'qr_w376_gap', checkpointId: '30m-cp-01' }, owner.cookie);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.snapshot.checkpoints[0].late, true);
    assert.equal(r.body.snapshot.checkpoints[0].lateByMs, 5 * MIN);
    assert.equal(r.body.summary.complete, false);

    ctx.clock.now = t0 + 20 * MIN;
    r = await req(app, 'POST', '/api/v1/v7/qualification/tick', { runId: 'qr_w376_gap' }, owner.cookie);
    assert.equal(r.status, 200);
    assert.equal(r.body.summary.elapsed.activeMs, 10 * MIN);
    r = await req(app, 'POST', '/api/v1/v7/qualification/observe', { runId: 'qr_w376_gap', checkpointId: '30m-cp-02' }, owner.cookie);
    assert.equal(r.status, 200);
    assert.equal(r.body.snapshot.checkpoints[1].late, false);

    ctx.clock.now = t0 + 25 * MIN;
    r = await req(app, 'POST', '/api/v1/v7/qualification/tick', { runId: 'qr_w376_gap' }, owner.cookie);
    assert.equal(r.status, 200);
    assert.equal(r.body.summary.elapsed.activeMs, 15 * MIN);
    ctx.clock.now = t0 + 30 * MIN;
    r = await req(app, 'POST', '/api/v1/v7/qualification/tick', { runId: 'qr_w376_gap' }, owner.cookie);
    assert.equal(r.status, 200);
    assert.equal(r.body.summary.elapsed.activeMs, 20 * MIN);
    r = await req(app, 'POST', '/api/v1/v7/qualification/observe', { runId: 'qr_w376_gap', checkpointId: '30m-cp-03' }, owner.cookie);
    assert.equal(r.status, 200);
    assert.equal(r.body.snapshot.checkpoints[2].late, false);

    ctx.clock.now = t0 + 35 * MIN;
    r = await req(app, 'POST', '/api/v1/v7/qualification/tick', { runId: 'qr_w376_gap' }, owner.cookie);
    assert.equal(r.status, 200);
    assert.equal(r.body.summary.elapsed.activeMs, 25 * MIN);
    assert.equal(r.body.summary.complete, false);
    ctx.clock.now = t0 + 40 * MIN;
    r = await req(app, 'POST', '/api/v1/v7/qualification/tick', { runId: 'qr_w376_gap' }, owner.cookie);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.plan.status, 'completed');
    assert.equal(r.body.summary.complete, true);
    assert.equal(r.body.summary.elapsed.wallMs, 40 * MIN);
    assert.equal(r.body.summary.elapsed.activeMs, 30 * MIN);
    assert.equal(r.body.summary.elapsed.sleepGapMs, 7 * MIN);
    assert.equal(r.body.summary.elapsed.interruptedMs, 3 * MIN);
    assert.equal(r.body.summary.elapsed.pausedMs, 0);
    assert.equal(r.body.summary.elapsed.accountingHolds, true);
    assert.equal(r.body.plan.qualificationDays, 30 * MIN / DAY);
  });
});

// ===========================================================================
// 8. Clock rollback is rejected and leaves the sealed state untouched
// ===========================================================================
test('V7.1 qualification independent: a backwards clock is rejected (409 clock-rollback) and changes no state; forward time continues from the last observation', async () => {
  await withReadyOwner(async ({ ctx, owner }) => {
    const app = ctx.runtime.app;
    const t0 = ctx.clock.now;
    const readiness = await getReadiness(app, owner.cookie);
    const created = await createReadyPlan(app, owner.cookie, readiness, { runId: 'qr_w376_clock', windowId: '30m', buildId: 'build-w376-clock' });
    assert.equal(created.response.status, 201);
    let r = await req(app, 'POST', '/api/v1/v7/qualification/start', { runId: 'qr_w376_clock', explicit: true }, owner.cookie);
    assert.equal(r.status, 200);
    ctx.clock.now = t0 + 4 * MIN;
    r = await req(app, 'POST', '/api/v1/v7/qualification/tick', { runId: 'qr_w376_clock' }, owner.cookie);
    assert.equal(r.status, 200);
    const before = (await req(app, 'GET', '/api/v1/v7/qualification/plans/qr_w376_clock', undefined, owner.cookie)).body;

    ctx.clock.now = t0 + 3 * MIN; // rollback below lastObservationAt
    r = await req(app, 'POST', '/api/v1/v7/qualification/tick', { runId: 'qr_w376_clock' }, owner.cookie);
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'clock-rollback');
    r = await req(app, 'POST', '/api/v1/v7/qualification/observe', { runId: 'qr_w376_clock', checkpointId: '30m-cp-01' }, owner.cookie);
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'clock-rollback');
    const after = (await req(app, 'GET', '/api/v1/v7/qualification/plans/qr_w376_clock', undefined, owner.cookie)).body;
    assert.equal(after.snapshot.revision, before.snapshot.revision);
    assert.equal(after.snapshot.wallMs, before.snapshot.wallMs);
    assert.equal(after.snapshot.lastObservationAtMs, before.snapshot.lastObservationAtMs);
    assert.equal(after.plan.status, 'running');

    // Continuing forward: 4m since last observation is under the 5m gap -> active.
    ctx.clock.now = t0 + 8 * MIN;
    r = await req(app, 'POST', '/api/v1/v7/qualification/tick', { runId: 'qr_w376_clock' }, owner.cookie);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.summary.elapsed.wallMs, 8 * MIN);
    assert.equal(r.body.summary.elapsed.activeMs, 8 * MIN);
    assert.equal(r.body.summary.elapsed.accountingHolds, true);
  });
});

// ===========================================================================
// 9. Persisted summary survives a runtime restart byte-for-byte; reopen does
//    not auto-tick; a longer reopen silence becomes an observation gap.
// ===========================================================================
test('V7.1 qualification independent: persisted summary/qualificationDays survives reopen unchanged (no auto-tick); a 7m reopen silence is an observation gap', async () => {
  await withReadyOwner(async ({ ctx, owner, provider }) => {
    let app = ctx.runtime.app;
    const t0 = ctx.clock.now;
    const readiness = await getReadiness(app, owner.cookie);
    const created = await createReadyPlan(app, owner.cookie, readiness, { runId: 'qr_w376_reopen', windowId: '30m', buildId: 'build-w376-reopen' });
    assert.equal(created.response.status, 201);
    let r = await req(app, 'POST', '/api/v1/v7/qualification/start', { runId: 'qr_w376_reopen', explicit: true }, owner.cookie);
    assert.equal(r.status, 200);
    ctx.clock.now = t0 + 4 * MIN;
    r = await req(app, 'POST', '/api/v1/v7/qualification/tick', { runId: 'qr_w376_reopen' }, owner.cookie);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const beforeStatus = ok(await req(app, 'GET', '/api/v1/v7/qualification/status', undefined, owner.cookie), 'before status');
    const beforeSummary = ok(await req(app, 'GET', '/api/v1/v7/qualification/summary?runId=qr_w376_reopen', undefined, owner.cookie), 'before summary');
    const beforeRow = ctx.runtime.db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(V7_QUALIFICATION_STATE_KEY).value_json;

    // Close the SQLite handle, advance 2m (below gap), reopen the SAME db/dataDir.
    ctx.clock.now = t0 + 6 * MIN;
    stopRuntime(ctx);
    assert.ok(provider, 'loopback IdP still open');
    ctx.runtime = createApp({ ...ctx.baseOptions, v7Now: () => ctx.clock.now });
    app = ctx.runtime.app;
    try { if (app && ctx.runtime.scheduleTickTimer) clearInterval(ctx.runtime.scheduleTickTimer); } catch { /* ignore */ }

    const afterRow = ctx.runtime.db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(V7_QUALIFICATION_STATE_KEY).value_json;
    assert.equal(afterRow, beforeRow, 'reopen does not rewrite or auto-tick the sealed state');
    const afterStatus = ok(await req(app, 'GET', '/api/v1/v7/qualification/status', undefined, owner.cookie), 'after status');
    assert.equal(afterStatus.status.statePresent, true);
    assert.equal(afterStatus.status.currentStatus, 'running');
    assert.equal(afterStatus.status.activeRunId, 'qr_w376_reopen');
    assert.equal(afterStatus.status.active.revision, beforeStatus.status.active.revision);
    assert.equal(afterStatus.status.active.wallMs, 4 * MIN);
    assert.equal(afterStatus.status.qualificationDays, 0);
    const afterSummary = ok(await req(app, 'GET', '/api/v1/v7/qualification/summary?runId=qr_w376_reopen', undefined, owner.cookie), 'after summary');
    assert.deepEqual(afterSummary.summary, beforeSummary.summary, 'persisted morning summary is identical after reopen');

    // The next explicit tick observes the 2m reopen silence (under gap -> active).
    r = await req(app, 'POST', '/api/v1/v7/qualification/tick', { runId: 'qr_w376_reopen' }, owner.cookie);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.summary.elapsed.wallMs, 6 * MIN);
    assert.equal(r.body.summary.elapsed.activeMs, 6 * MIN);

    // Close again; reopen after a 7m silence -> observation gap, interrupted.
    ctx.clock.now = t0 + 13 * MIN;
    stopRuntime(ctx);
    ctx.runtime = createApp({ ...ctx.baseOptions, v7Now: () => ctx.clock.now });
    app = ctx.runtime.app;
    r = await req(app, 'POST', '/api/v1/v7/qualification/tick', { runId: 'qr_w376_reopen' }, owner.cookie);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.plan.status, 'interrupted');
    assert.equal(r.body.summary.elapsed.wallMs, 13 * MIN);
    assert.equal(r.body.summary.elapsed.activeMs, 6 * MIN);
    assert.equal(r.body.summary.elapsed.sleepGapMs, 7 * MIN);
    assert.equal(r.body.summary.elapsed.accountingHolds, true);
    assert.equal(r.body.summary.complete, false);
    assert.equal(r.body.plan.qualificationDays, 0);
  });
});

// ===========================================================================
// 10. Tampering cannot fabricate a completed snapshot / qualification days;
//     both outer and inner seals fail closed, the row is never reset.
// ===========================================================================
test('V7.1 qualification independent: tampering a sealed snapshot to completed fails closed (503) and cannot fabricate qualification days; restoring bytes recovers', async () => {
  await withReadyOwner(async ({ ctx, owner }) => {
    const app = ctx.runtime.app;
    const t0 = ctx.clock.now;
    const readiness = await getReadiness(app, owner.cookie);
    const created = await createReadyPlan(app, owner.cookie, readiness, { runId: 'qr_w376_tamper', windowId: '30m', buildId: 'build-w376-tamper' });
    assert.equal(created.response.status, 201);
    let r = await req(app, 'POST', '/api/v1/v7/qualification/start', { runId: 'qr_w376_tamper', explicit: true }, owner.cookie);
    assert.equal(r.status, 200);
    ctx.clock.now = t0 + 4 * MIN;
    r = await req(app, 'POST', '/api/v1/v7/qualification/tick', { runId: 'qr_w376_tamper' }, owner.cookie);
    assert.equal(r.status, 200);

    const db = ctx.runtime.db;
    const original = db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(V7_QUALIFICATION_STATE_KEY).value_json;
    assert.equal(JSON.parse(original).plans[0].snapshot.activeMs, 4 * MIN);

    // Fabricate completion inside the snapshot and re-seal ONLY the outer envelope.
    const forged = JSON.parse(original);
    const snap = forged.plans[0].snapshot;
    snap.status = 'completed';
    snap.statusReason = null;
    snap.activeMs = 30 * MIN;
    snap.wallMs = 30 * MIN;
    snap.completedAtMs = t0 + 30 * MIN;
    snap.completedAt = iso(t0 + 30 * MIN);
    snap.endedAtMs = t0 + 30 * MIN;
    snap.endedAt = iso(t0 + 30 * MIN);
    const forgedOuter = sealQualificationRuntimeState(forged);
    db.prepare('UPDATE workforce_settings SET value_json = ? WHERE key = ?').run(JSON.stringify(forgedOuter), V7_QUALIFICATION_STATE_KEY);
    const forgedRow = db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(V7_QUALIFICATION_STATE_KEY).value_json;

    for (const [method, path] of [
      ['GET', '/api/v1/v7/qualification/status'],
      ['GET', '/api/v1/v7/qualification/plans'],
      ['GET', '/api/v1/v7/qualification/summary?runId=qr_w376_tamper'],
      ['POST', '/api/v1/v7/qualification/tick'],
    ]) {
      r = await req(app, method, path, method === 'POST' ? { runId: 'qr_w376_tamper' } : undefined, owner.cookie);
      assert.equal(r.status, 503, `${method} ${path}`);
      assert.equal(r.body.code, 'qualification_runtime/state_corrupt');
      assert.equal(r.body.details.reason, 'snapshot_integrity');
    }
    assert.equal(db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(V7_QUALIFICATION_STATE_KEY).value_json, forgedRow,
      'failed reads/mutations never rewrite the corrupt row');

    // Outer-envelope-only tamper (no re-seal): state_integrity.
    const outerTampered = JSON.parse(original);
    outerTampered.plans[0].snapshot.activeMs = 30 * MIN;
    db.prepare('UPDATE workforce_settings SET value_json = ? WHERE key = ?').run(JSON.stringify(outerTampered), V7_QUALIFICATION_STATE_KEY);
    r = await req(app, 'GET', '/api/v1/v7/qualification/status', undefined, owner.cookie);
    assert.equal(r.status, 503);
    assert.equal(r.body.details.reason, 'state_integrity');

    // Restoring the exact bytes restores the exact prior running state: 4m active, 0 days.
    db.prepare('UPDATE workforce_settings SET value_json = ? WHERE key = ?').run(original, V7_QUALIFICATION_STATE_KEY);
    const status = ok(await req(app, 'GET', '/api/v1/v7/qualification/status', undefined, owner.cookie), 'recovered status');
    assert.equal(status.status.currentStatus, 'running');
    assert.equal(status.status.active.activeMs, 4 * MIN);
    assert.equal(status.status.qualificationDays, 0);
    assert.equal(status.status.qualificationAccounting.completedRuns, 0);
  });
});

// ===========================================================================
// 11. Material changes invalidate; an invalidated run adds no qualification days
// ===========================================================================
test('V7.1 qualification independent: a material buildId change and a live effective protection-flag change both invalidate; they add 0 qualification days', async () => {
  await withReadyOwner(async ({ ctx, owner }) => {
    const app = ctx.runtime.app;
    const t0 = ctx.clock.now;
    let readiness = await getReadiness(app, owner.cookie);
    let created = await createReadyPlan(app, owner.cookie, readiness, { runId: 'qr_w376_build', windowId: '30m', buildId: 'build-w376-A' });
    assert.equal(created.response.status, 201);
    let r = await req(app, 'POST', '/api/v1/v7/qualification/start', { runId: 'qr_w376_build', explicit: true }, owner.cookie);
    assert.equal(r.status, 200);
    ctx.clock.now = t0 + 4 * MIN;
    r = await req(app, 'POST', '/api/v1/v7/qualification/tick', { runId: 'qr_w376_build' }, owner.cookie);
    assert.equal(r.status, 200);

    // Declared build differs -> pure tick invalidates (material by default).
    r = await req(app, 'POST', '/api/v1/v7/qualification/tick', { runId: 'qr_w376_build', buildId: 'build-w376-B' }, owner.cookie);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.plan.status, 'invalidated');
    assert.equal(r.body.snapshot.invalidation.reason, 'material_build_change');
    assert.ok(r.body.snapshot.invalidation.reasons.includes('build_id_changed'));
    assert.equal(r.body.summary.complete, false);
    assert.equal(r.body.plan.qualificationDays, 0);
    r = await req(app, 'POST', '/api/v1/v7/qualification/tick', { runId: 'qr_w376_build' }, owner.cookie);
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'run-terminal');

    // Fresh plan at the same clock; persist an egress policy through the real
    // owner route, which flips the live effective egress flag false -> true.
    readiness = await getReadiness(app, owner.cookie);
    created = await createReadyPlan(app, owner.cookie, readiness, { runId: 'qr_w376_flags', windowId: '30m', buildId: 'build-w376-flags' });
    assert.equal(created.response.status, 201, JSON.stringify(created.response.body));
    r = await req(app, 'POST', '/api/v1/v7/qualification/start', { runId: 'qr_w376_flags', explicit: true }, owner.cookie);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const before = ok(await req(app, 'GET', '/api/v1/v7/qualification/status', undefined, owner.cookie), 'before');
    assert.equal(before.status.effectiveFlags.SHALL_V7_EGRESS_ENFORCEMENT, false);

    const policyRes = await req(app, 'GET', '/api/v1/v7/egress/policy', undefined, owner.cookie);
    assert.equal(policyRes.status, 200, JSON.stringify(policyRes.body));
    const policy = policyRes.body.policy ?? policyRes.body;
    r = await req(app, 'POST', '/api/v1/v7/egress/policy', { policy }, owner.cookie);
    assert.equal(r.status, 200, JSON.stringify(r.body));

    const after = ok(await req(app, 'GET', '/api/v1/v7/qualification/status', undefined, owner.cookie), 'after');
    assert.equal(after.status.effectiveFlags.SHALL_V7_EGRESS_ENFORCEMENT, true);
    r = await req(app, 'POST', '/api/v1/v7/qualification/tick', { runId: 'qr_w376_flags', note: 'live effective flag changed' }, owner.cookie);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.plan.status, 'invalidated');
    assert.ok(r.body.snapshot.invalidation.reasons.includes('protection_flags_changed'));
    assert.equal(r.body.summary.complete, false);
    assert.equal(r.body.plan.qualificationDays, 0);
    const status = ok(await req(app, 'GET', '/api/v1/v7/qualification/status', undefined, owner.cookie), 'status');
    assert.equal(status.status.qualificationDays, 0);
    assert.equal(status.status.qualificationAccounting.completedRuns, 0);
  });
});

// ===========================================================================
// 12. One REAL (Date.now) short observation — no long wait, no full window.
// ===========================================================================
test('V7.1 qualification independent: a real Date.now short observation records real elapsed ms, stays far below 30m, and pause excludes the paused interval', async () => {
  await withReadyOwner(async ({ ctx, owner }) => {
    const app = ctx.runtime.app;
    const readiness = await getReadiness(app, owner.cookie);
    assert.equal(readiness.supervisedReady, true);
    const created = await createReadyPlan(app, owner.cookie, readiness, { runId: 'qr_w376_real', windowId: '30m', buildId: 'build-w376-real' });
    assert.equal(created.response.status, 201, JSON.stringify(created.response.body));
    let r = await req(app, 'POST', '/api/v1/v7/qualification/start', { runId: 'qr_w376_real', explicit: true }, owner.cookie);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const startedAtMs = r.body.snapshot.startedAtMs;
    assert.ok(Math.abs(Date.now() - startedAtMs) < 5000, 'real production clock was used (no v7Now seam)');

    await new Promise((resolve) => setTimeout(resolve, 60));
    r = await req(app, 'POST', '/api/v1/v7/qualification/tick', { runId: 'qr_w376_real' }, owner.cookie);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const wall = r.body.summary.elapsed.wallMs;
    assert.ok(wall >= 40, `expected real elapsed >= 40ms, got ${wall}`);
    assert.ok(wall < 5 * MIN, 'short observation stays well below the 30m window and below the 5m gap');
    assert.equal(r.body.summary.elapsed.activeMs, wall, 'no observation gap for a sub-5m tick');
    assert.equal(r.body.summary.complete, false);
    assert.equal(r.body.plan.status, 'running');
    assert.equal(r.body.snapshot.lastObservationAtMs - startedAtMs, wall);
    assert.equal(r.body.summary.elapsed.accountingHolds, true);
    assert.equal(r.body.plan.qualificationDays, 0, 'a short real observation records no qualification day');

    // Pause for a real ~40ms; that interval must be paused, not active.
    const pauseStarted = Date.now();
    r = await req(app, 'POST', '/api/v1/v7/qualification/pause', { runId: 'qr_w376_real' }, owner.cookie);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.plan.status, 'paused');
    await new Promise((resolve) => setTimeout(resolve, 40));
    r = await req(app, 'POST', '/api/v1/v7/qualification/resume', { runId: 'qr_w376_real' }, owner.cookie);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const elapsedTotal = Date.now() - pauseStarted;
    assert.ok(elapsedTotal >= 30, 'real pause wall time happened');
    assert.ok(r.body.summary.elapsed.pausedMs >= 20, `pausedMs=${r.body.summary.elapsed.pausedMs} should cover the real pause`);
    assert.equal(r.body.summary.elapsed.accountingHolds, true);
    assert.ok(r.body.summary.elapsed.activeMs < 30 * MIN, 'a real short observation never completes 30m');
    assert.equal(r.body.summary.complete, false);
    assert.equal(r.body.plan.qualificationDays, 0);
    assert.equal((await req(app, 'GET', '/api/v1/v7/qualification/status', undefined, owner.cookie)).body.status.qualificationDays, 0);

    // End the short observation explicitly by pausing (no plan completion is claimed).
    r = await req(app, 'POST', '/api/v1/v7/qualification/pause', { runId: 'qr_w376_real' }, owner.cookie);
    assert.equal(r.status, 200);
    assert.equal(r.body.plan.status, 'paused');
  }, {}, { realClock: true });
});

// ===========================================================================
// 13. SW-376-F1 fixed — continuing readiness IS re-evaluated on every tick.
//     Backup is seeded at t0-7d+30m: readiness is ready at start and at t0+30m
//     (exact 7d boundary) and its backup check turns Degraded/backup_stale at
//     t0+35m. The tick at +35m must interrupt, stop active accrual (active
//     stays 30m), persist the reason and NEVER complete; resume is refused
//     until readiness is restored fresh, then explicit resume works.
// ===========================================================================
test('SW-376-F1 fixed: an 8h unattended run re-evaluates readiness every tick; backup expiry at 30m/35m interrupts, active stops, never completes; resume only after fresh readiness is restored', async () => {
  const t0 = Date.now();
  // Backup is already 7d-30m old at start: readiness is still ready then, and
  // its backup check turns Degraded (backup_stale) at t0+30m.
  const backupTs = t0 - 7 * DAY + 30 * MIN;
  await withReadyOwner(async ({ ctx, owner }) => {
    const app = ctx.runtime.app;
    // SW-401: unattended readiness now requires egress enforcement + a real
    // budget limit (F2/F3 fixed). Configure both before the unattended window.
    const budgetLimit = await req(app, 'POST', '/api/v1/v7/budget/limits',
      { scope: 'workspace', scopeId: ctx.runtime.bootstrap.workspaceId, dailyMinor: 100 }, owner.cookie);
    assert.equal(budgetLimit.status, 201, JSON.stringify(budgetLimit.body));
    const startReadiness = await getReadiness(app, owner.cookie);
    assert.equal(startReadiness.supervisedReady, true);
    assert.equal(startReadiness.unattendedAllowed, true, 'readiness is ready at start');
    const startBackup = startReadiness.checks.find((c) => c.id === 'backup');
    assert.equal(startBackup.status, 'Enabled');
    assert.equal(startBackup.reasonCode, null);

    const created = await createReadyPlan(app, owner.cookie, startReadiness, { runId: 'qr_w376_ready8h', windowId: '8h', buildId: 'build-w376-8h' });
    assert.equal(created.response.status, 201, JSON.stringify(created.response.body));
    let r = await req(app, 'POST', '/api/v1/v7/qualification/start', { runId: 'qr_w376_ready8h', explicit: true }, owner.cookie);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.plan.status, 'running');
    assert.equal(r.body.summary.startReadiness.unattendedAllowed, true, 'start snapshot says ready');

    let liveAt30 = null;
    let liveAt35 = null;
    let liveAt480 = null;
    let latestTickBody = null;

    for (let m = 5; m <= 480; m += 5) {
      ctx.clock.now = t0 + m * MIN;
      r = await req(app, 'POST', '/api/v1/v7/qualification/tick', { runId: 'qr_w376_ready8h' }, owner.cookie);
      assert.equal(r.status, 200, `${m}m tick: ${JSON.stringify(r.body)}`);
      assert.notEqual(r.body.plan.status, 'completed', `${m}m must not be complete`);
      latestTickBody = r.body;

      if (m === 30 || m === 35 || m === 480) {
        const fresh = await getReadiness(app, owner.cookie);
        if (m === 30) liveAt30 = fresh;
        if (m === 35) liveAt35 = fresh;
        if (m === 480) liveAt480 = fresh;
      }
      if (m <= 30) {
        // Still valid through the exact 7d boundary: the run keeps running and
        // active time reaches 30m with no gap.
        assert.equal(r.body.plan.status, 'running', `${m}m must still be running`);
        assert.equal(r.body.summary.elapsed.activeMs, m * MIN);
      }
      if (m === 30) {
        assert.equal(liveAt30.unattendedAllowed, true);
        assert.equal(liveAt30.checks.find((c) => c.id === 'backup').status, 'Enabled');
        assert.equal(r.body.summary.elapsed.sleepGapMs, 0);
      }
      if (m === 35) {
        // Live readiness is no longer ready for unattended operation ...
        assert.equal(liveAt35.unattendedAllowed, false);
        assert.equal(liveAt35.checks.find((c) => c.id === 'backup').status, 'Degraded');
        assert.equal(liveAt35.checks.find((c) => c.id === 'backup').reasonCode, 'backup_stale');
        // ... so THIS tick interrupts instead of adding 5m of active time.
        assert.equal(r.body.plan.status, 'interrupted');
        assert.equal(r.body.plan.statusReason, 'readiness_invalid:backup_stale');
        assert.equal(r.body.plan.interruptionReason, 'readiness_invalid:backup_stale');
        assert.equal(r.body.summary.elapsed.wallMs, 35 * MIN);
        assert.equal(r.body.summary.elapsed.activeMs, 30 * MIN, 'the invalidating interval is not active time');
        assert.equal(r.body.summary.elapsed.interruptedMs, 5 * MIN);
        assert.equal(r.body.summary.elapsed.accountingHolds, true);
        assert.equal(r.body.summary.complete, false);
        assert.equal(r.body.summary.readinessInvalidations.count, 1);
        const invalidation = r.body.summary.readinessInvalidations.items[0];
        assert.equal(invalidation.reasonCode, 'backup_stale');
        assert.equal(invalidation.blockerId, 'backup');
        assert.equal(invalidation.blockerStatus, 'Degraded');
        assert.equal(invalidation.code, 'readiness_invalid:backup_stale');
        const lastTickEvent = [...r.body.snapshot.events].reverse().find((e) => e.type === 'tick');
        assert.equal(lastTickEvent.detail.readiness.ok, false);
        assert.equal(lastTickEvent.detail.readiness.reasonCode, 'backup_stale');
      }
      if (m === 60 || m === 240) {
        // Observing while readiness is invalid does not record the checkpoint
        // and cannot complete: the interrupted snapshot is returned.
        const id = m === 60 ? '8h-cp-01' : '8h-cp-02';
        const obs = await req(app, 'POST', '/api/v1/v7/qualification/observe', { runId: 'qr_w376_ready8h', checkpointId: id }, owner.cookie);
        assert.equal(obs.status, 200, JSON.stringify(obs.body));
        assert.equal(obs.body.plan.status, 'interrupted');
        assert.equal(obs.body.summary.complete, false);
        assert.equal(obs.body.snapshot.checkpoints.find((cp) => cp.id === id).status !== 'observed', true,
          'checkpoint evidence is not accepted while continuing readiness is invalid');
      }
      if (m > 35) {
        assert.equal(r.body.plan.status, 'interrupted', `${m}m stays interrupted until an explicit resume`);
        assert.equal(r.body.summary.elapsed.activeMs, 30 * MIN, `${m}m never adds active time`);
        assert.equal(r.body.summary.complete, false);
      }
    }

    assert.equal(liveAt480.unattendedAllowed, false, 'readiness is still false at the end of the window');
    assert.equal(latestTickBody.plan.status, 'interrupted');
    assert.equal(latestTickBody.summary.elapsed.wallMs, 8 * HOUR);
    assert.equal(latestTickBody.summary.elapsed.activeMs, 30 * MIN);
    assert.equal(latestTickBody.summary.elapsed.interruptedMs, 7 * HOUR + 30 * MIN);
    assert.equal(latestTickBody.summary.elapsed.accountingHolds, true);

    // The final checkpoint observation at +8h is refused by the gate too: no completion.
    r = await req(app, 'POST', '/api/v1/v7/qualification/observe', {
      runId: 'qr_w376_ready8h', checkpointId: '8h-cp-03', note: 'observed while readiness unattendedAllowed=false',
    }, owner.cookie);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.plan.status, 'interrupted');
    assert.equal(r.body.summary.complete, false);
    assert.equal(r.body.snapshot.checkpoints.find((cp) => cp.id === '8h-cp-03').status !== 'observed', true);
    assert.equal(r.body.snapshot.revision, latestTickBody.snapshot.revision + 1);

    // Resume is refused while readiness is still invalid: explicit 409 with the blocker.
    r = await req(app, 'POST', '/api/v1/v7/qualification/resume', { runId: 'qr_w376_ready8h' }, owner.cookie);
    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.equal(r.body.code, 'resume-blocked');
    assert.ok(Array.isArray(r.body.details.blockers));
    assert.equal(r.body.details.blockers[0].code, 'backup_stale');
    assert.equal(r.body.details.blockers[0].blockerId, 'backup');
    const stillInterrupted = ok(await req(app, 'GET', '/api/v1/v7/qualification/summary?runId=qr_w376_ready8h', undefined, owner.cookie), 'summary');
    assert.equal(stillInterrupted.summary.status, 'interrupted');
    assert.equal(stillInterrupted.summary.complete, false);

    // Restore FRESH readiness evidence (a new completed backup at the current
    // clock) and re-evaluate readiness; only then can the owner resume.
    ctx.runtime.db.prepare('INSERT INTO backups (id, ts, destination, manifest_json, integrity_hash, status) VALUES (?,?,?,?,?,?)')
      .run('bk_w376_ready8h_fresh', iso(ctx.clock.now), 'fixture://w376-synthetic-backup', '{"synthetic":true}', 'sha256:w376-fixture', 'completed');
    const restoredReadiness = await getReadiness(app, owner.cookie);
    assert.equal(restoredReadiness.unattendedAllowed, true, 'fresh backup evidence restores unattended readiness');
    assert.equal(restoredReadiness.checks.find((c) => c.id === 'backup').status, 'Enabled');

    r = await req(app, 'POST', '/api/v1/v7/qualification/resume', { runId: 'qr_w376_ready8h' }, owner.cookie);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.plan.status, 'checkpoint_due');
    assert.equal(r.body.summary.complete, false);
    assert.equal(r.body.summary.elapsed.activeMs, 30 * MIN, 'resume does not fabricate the interrupted time');
    assert.equal(r.body.summary.elapsed.interruptedMs, 7 * HOUR + 30 * MIN);

    // Continuing from the resumed point accrues active time again (real tick
    // increments only) and still cannot complete on 35m of active time.
    ctx.clock.now = t0 + 8 * HOUR + 5 * MIN;
    r = await req(app, 'POST', '/api/v1/v7/qualification/tick', { runId: 'qr_w376_ready8h' }, owner.cookie);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.summary.elapsed.activeMs, 35 * MIN);
    assert.equal(r.body.summary.complete, false);
    assert.equal(r.body.plan.status, 'checkpoint_due');

    const finalStatus = ok(await req(app, 'GET', '/api/v1/v7/qualification/status', undefined, owner.cookie), 'final status');
    assert.equal(finalStatus.status.currentStatus, 'checkpoint_due');
    assert.equal(finalStatus.status.qualificationDays, 0, 'an interrupted/unfinished window contributes zero qualification days');
    assert.equal(finalStatus.status.qualificationAccounting.completedRuns, 0);
  }, { clockStart: t0, v7EgressEnforcement: true }, { backupTs });
});

// ===========================================================================
// 14. w327 performanceEvidence endurance cross-check (pure evaluator only).
// ===========================================================================
function perfEnvironment() {
  return {
    hardware: {
      hardwareId: 'w376-fixture-hw', cpuModel: 'w376 synthetic CPU', logicalCpuCount: 4,
      memoryBytes: 8 * 1024 ** 3, os: 'w376-test', arch: 'arm64',
    },
    build: { buildId: 'shall-control-center-w376-test', commit: 'a'.repeat(40), flags: {} },
    fixtureId: 'w376-fixture-1',
    conditions: { kind: 'synthetic-fixture', schedulerStarted: false },
  };
}
function enduranceRecord(windowId, overrides = {}) {
  const durationMs = resolvePerformanceEnduranceWindow(windowId).durationMs;
  const endedAtMs = Date.parse('2026-12-23T12:00:00.000Z');
  return {
    evidenceId: `w376-endurance-${windowId}`,
    windowId,
    context: 'packaged',
    startedAt: iso(endedAtMs - durationMs),
    endedAt: iso(endedAtMs),
    recordedAt: iso(endedAtMs),
    activeMs: durationMs,
    pausedMs: 0,
    sleepGapMs: 0,
    interruptedMs: 0,
    gaps: [],
    environment: perfEnvironment(),
    ...overrides,
  };
}

test('w327 cross-check: all six window durations match P0-12; sample/claimed elapsed cannot shorten a window; a self-consistent fabricated record still passes (attestation-only limit)', () => {
  // 1. The two catalogs agree on ids + durations.
  assert.equal(PERFORMANCE_ENDURANCE_WINDOWS.length, 6);
  for (const win of QUALIFICATION_WINDOWS) {
    const perf = PERFORMANCE_ENDURANCE_WINDOWS.find((w) => w.windowId === win.id);
    assert.ok(perf, `performanceEvidence has ${win.id}`);
    assert.equal(perf.durationMs, win.durationMs, `${win.id} duration`);
    assert.equal(perf.durationMs, resolvePerformanceEnduranceWindow(win.id).durationMs);
  }

  const NOW = '2026-12-23T12:00:00.000Z';
  const NOW_MS = Date.parse(NOW);

  // 2. A 5-minute record that CLAIMS a 30m window via extra fields and 1000
  //    samples is still short on both wall and active time: extra fields are ignored.
  const forged = enduranceRecord('30m', {
    startedAt: iso(NOW_MS - 5 * MIN), endedAt: NOW, activeMs: 5 * MIN,
    wallMs: 30 * MIN, durationMs: 30 * MIN, elapsedMs: 30 * MIN,
    sampleCount: 1000, samples: Array.from({ length: 1000 }, () => 1),
    checkpoints: 100, checkpointCount: 100, completed: true, status: 'completed',
  });
  const gate = evaluatePerformanceEnduranceWindow('30m', forged, { now: NOW });
  assert.equal(gate.status, 'incomplete');
  assert.equal(gate.met, false);
  assert.equal(gate.elapsed.wallMs, 5 * MIN, 'wall comes only from startedAt/endedAt');
  assert.equal(gate.elapsed.activeMs, 5 * MIN, 'active comes only from the recorded bucket');
  assert.ok(gate.blockers.some((b) => b.code === 'endurance_wall_time_short'));
  assert.ok(gate.blockers.some((b) => b.code === 'endurance_active_time_short'));

  // 3. A 14d wall with a 2h sleep gap (active = 14d-2h) is incomplete; the
  //    sleep cannot be counted as active time.
  const gapStartMs = NOW_MS - 14 * DAY + HOUR;
  const sleep = enduranceRecord('14d', {
    startedAt: iso(NOW_MS - 14 * DAY), endedAt: NOW,
    activeMs: 14 * DAY - 2 * HOUR, sleepGapMs: 2 * HOUR,
    gaps: [{ kind: 'sleep', startedAt: iso(gapStartMs), endedAt: iso(gapStartMs + 2 * HOUR) }],
  });
  const sleepGate = evaluatePerformanceEnduranceWindow('14d', sleep, { now: NOW });
  assert.equal(sleepGate.status, 'incomplete');
  assert.ok(sleepGate.blockers.some((b) => b.code === 'endurance_active_time_short'));
  assert.equal(sleepGate.elapsed.accountingHolds, true);

  // 4. Attestation-only limit (documented by w327): the pure evaluator has no
  //    trusted clock, no signature and no link to a P0-12 qualification snapshot.
  //    A caller who fabricates internally consistent startedAt/endedAt/activeMs
  //    (a "record" created seconds ago but dated 30m apart) PASSES.
  const fabricated = enduranceRecord('30m'); // startedAt=endedAt-30m, activeMs=30m, created in memory
  const fabricatedGate = evaluatePerformanceEnduranceWindow('30m', fabricated, { now: NOW });
  assert.equal(fabricatedGate.status, 'pass');
  assert.equal(fabricatedGate.elapsed.wallMs, 30 * MIN);
  assert.equal(fabricatedGate.elapsed.activeMs, 30 * MIN);
  // The module is also not wired into the qualification runtime: its own
  // `PERFORMANCE_CAPABILITIES` flags are all false (no measurement/start).
  // (Read via the module's exported constant in the doc; not asserted here.)
});

// ===========================================================================
// 16. FINDING SW-376-F3 (Low) — pause after >5m silence: the pause request is
//     refused with code `interrupted` and advises "resume ... before pausing",
//     but the gap was never persisted, so status is still `running` and
//     resume returns 409 invalid-state. Only a tick persists the interruption.
// ===========================================================================
test('SW-376-F3 fixed: pause after a >5m silence persists the sleep gap + interruption before returning; resume works next (no dead-end 409)', async () => {
  await withReadyOwner(async ({ ctx, owner }) => {
    const app = ctx.runtime.app;
    const t0 = ctx.clock.now;
    const readiness = await getReadiness(app, owner.cookie);
    const created = await createReadyPlan(app, owner.cookie, readiness, { runId: 'qr_w376_pausegap', windowId: '30m', buildId: 'build-w376-pausegap' });
    assert.equal(created.response.status, 201);
    let r = await req(app, 'POST', '/api/v1/v7/qualification/start', { runId: 'qr_w376_pausegap', explicit: true }, owner.cookie);
    assert.equal(r.status, 200);
    ctx.clock.now = t0 + 4 * MIN;
    r = await req(app, 'POST', '/api/v1/v7/qualification/tick', { runId: 'qr_w376_pausegap' }, owner.cookie);
    assert.equal(r.status, 200);
    const before = (await req(app, 'GET', '/api/v1/v7/qualification/plans/qr_w376_pausegap', undefined, owner.cookie)).body;

    // 8m since the last observation (>5m gap) — pause request. The detected gap
    // is committed and the consistent interrupted snapshot is returned.
    ctx.clock.now = t0 + 12 * MIN;
    r = await req(app, 'POST', '/api/v1/v7/qualification/pause', { runId: 'qr_w376_pausegap' }, owner.cookie);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.plan.status, 'interrupted');
    assert.equal(r.body.plan.statusReason, 'observation_gap');
    assert.equal(r.body.summary.elapsed.activeMs, 4 * MIN);
    assert.equal(r.body.summary.elapsed.sleepGapMs, 8 * MIN);
    assert.equal(r.body.summary.sleepGaps.count, 1);
    assert.equal(r.body.summary.elapsed.accountingHolds, true);
    const after = (await req(app, 'GET', '/api/v1/v7/qualification/plans/qr_w376_pausegap', undefined, owner.cookie)).body;
    assert.equal(after.plan.status, 'interrupted');
    assert.equal(after.snapshot.sleepGaps.length, 1, 'the detected gap was persisted, not discarded by a refusal');
    assert.equal(after.snapshot.sleepGaps[0].source, 'observation_gap');
    assert.equal(after.snapshot.sleepGaps[0].durationMs, 8 * MIN);
    assert.ok(after.snapshot.revision > before.snapshot.revision);

    // Resume works next (fresh readiness is re-evaluated server-side).
    r = await req(app, 'POST', '/api/v1/v7/qualification/resume', { runId: 'qr_w376_pausegap' }, owner.cookie);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.plan.status, 'checkpoint_due');
    assert.equal(r.body.summary.elapsed.activeMs, 4 * MIN);
    assert.equal(r.body.summary.elapsed.interruptedMs, 0);
    assert.equal(r.body.summary.elapsed.sleepGapMs, 8 * MIN);
  });
});

// ===========================================================================
// 15. SW-376-F2 fixed — qualificationDays is the UNION of completed qualified
//     (active) intervals, not the sum of window durations. Two plans of the
//     same window started at the same instant both complete and the SAME 30m
//     wall-clock interval is counted once (30m, not 60m).
// ===========================================================================
test('SW-376-F2 fixed: two 30m plans started at the same instant both complete and qualificationDays counts the 30m union once, not 60m', async () => {
  await withReadyOwner(async ({ ctx, owner }) => {
    const app = ctx.runtime.app;
    const t0 = ctx.clock.now;
    const readiness = await getReadiness(app, owner.cookie);
    for (const runId of ['qr_w376_overlap_a', 'qr_w376_overlap_b']) {
      const created = await createReadyPlan(app, owner.cookie, readiness, { runId, windowId: '30m', buildId: 'build-w376-overlap' });
      assert.equal(created.response.status, 201, JSON.stringify(created.response.body));
      const r = await req(app, 'POST', '/api/v1/v7/qualification/start', { runId, explicit: true }, owner.cookie);
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(r.body.plan.status, 'running');
    }

    for (let m = 5; m <= 30; m += 5) {
      ctx.clock.now = t0 + m * MIN;
      for (const runId of ['qr_w376_overlap_a', 'qr_w376_overlap_b']) {
        let r = await req(app, 'POST', '/api/v1/v7/qualification/tick', { runId }, owner.cookie);
        assert.equal(r.status, 200, `${runId} ${m}m: ${JSON.stringify(r.body)}`);
        assert.equal(r.body.summary.elapsed.wallMs, m * MIN);
        assert.equal(r.body.summary.elapsed.activeMs, m * MIN);
        if (m === 10 || m === 20 || m === 30) {
          const cp = `30m-cp-0${m / 10}`;
          r = await req(app, 'POST', '/api/v1/v7/qualification/observe', { runId, checkpointId: cp }, owner.cookie);
          assert.equal(r.status, 200, JSON.stringify(r.body));
        }
        if (m === 30) assert.equal(r.body.plan.status, 'completed');
      }
    }

    const status = ok(await req(app, 'GET', '/api/v1/v7/qualification/status', undefined, owner.cookie), 'status');
    assert.equal(status.status.currentStatus, 'completed');
    assert.equal(status.status.qualificationAccounting.completedRuns, 2);
    assert.equal(status.status.qualificationAccounting.method, 'qualified_interval_union');
    assert.equal(status.status.qualificationAccounting.completedDurationMs, 60 * MIN,
      'the two completed windows still sum to 60m of required duration');
    assert.equal(status.status.qualificationAccounting.completedWindowMs, 30 * MIN,
      'the union of the two identical 30m qualified intervals is 30m, counted once');
    assert.equal(status.status.qualificationAccounting.overlapDedupedMs, 30 * MIN);
    assert.equal(status.status.qualificationDays, 30 * MIN / DAY);
    // Only 30 real minutes elapsed since the first start, and only 30m is counted.
    assert.equal(ctx.clock.now - t0, 30 * MIN);
    assert.equal(status.status.qualificationDays, (ctx.clock.now - t0) / DAY);
  });
});

// ===========================================================================
// 17. 14-day window via the createApp-only policy cadence seam: all ten cases
//     verified on day 0 + 13 of 14 checkpoints still does NOT complete; the
//     14th real day + the last checkpoint is required. No real days are claimed.
// ===========================================================================
test('V7.1 qualification independent: 14d window cannot complete early from all outcomes at day 0 or 13/14 checkpoints; day 14 + last checkpoint completes and qualificationDays=14', async () => {
  await withReadyOwner(async ({ ctx, owner }) => {
    const app = ctx.runtime.app;
    const t0 = ctx.clock.now;
    // SW-401: unattended readiness requires egress enforcement + a real budget
    // limit (F2/F3 fixed); the 14d window is unattended.
    const budgetLimit = await req(app, 'POST', '/api/v1/v7/budget/limits',
      { scope: 'workspace', scopeId: ctx.runtime.bootstrap.workspaceId, dailyMinor: 100 }, owner.cookie);
    assert.equal(budgetLimit.status, 201, JSON.stringify(budgetLimit.body));
    const readiness = await getReadiness(app, owner.cookie);
    const created = await createReadyPlan(app, owner.cookie, readiness, { runId: 'qr_w376_14d', windowId: '14d', buildId: 'build-w376-14d' });
    assert.equal(created.response.status, 201, JSON.stringify(created.response.body));
    assert.equal(created.response.body.snapshot.policy.maxObservationGapMs, 2 * DAY, 'createApp-only cadence seam');
    assert.equal(created.response.body.snapshot.window.durationMs, 14 * DAY, 'policy cannot shorten the window');
    assert.equal(created.response.body.snapshot.window.checkpoints.length, 14);
    assert.equal(created.response.body.plan.qualificationDays, 0);

    let r = await req(app, 'POST', '/api/v1/v7/qualification/start', { runId: 'qr_w376_14d', explicit: true }, owner.cookie);
    assert.equal(r.status, 200, JSON.stringify(r.body));

    // All ten outcomes verified at day 0 — outcomes never complete a window.
    for (const caseId of QUALIFICATION_CASES.map((item) => item.id)) {
      r = await req(app, 'POST', '/api/v1/v7/qualification/outcomes', { runId: 'qr_w376_14d', caseId, outcome: 'verified' }, owner.cookie);
      assert.equal(r.status, 200, JSON.stringify(r.body));
    }
    let status = ok(await req(app, 'GET', '/api/v1/v7/qualification/status', undefined, owner.cookie), 'status day 0');
    assert.equal(status.status.qualificationDays, 0);
    assert.equal(status.status.currentStatus, 'running');

    // Days 1..13: tick + observe one required day checkpoint each; never complete.
    for (let day = 1; day <= 13; day += 1) {
      ctx.clock.now = t0 + day * DAY;
      // F1 live readiness: the synthetic backup/restore fixture is renewed each
      // day, as a real 14-day qualification must keep its backup evidence fresh.
      refreshReadyBackupEvidence(ctx);
      r = await req(app, 'POST', '/api/v1/v7/qualification/tick', { runId: 'qr_w376_14d', note: `fixture day ${day}` }, owner.cookie);
      assert.equal(r.status, 200, `day ${day}: ${JSON.stringify(r.body)}`);
      assert.notEqual(r.body.plan.status, 'completed', `must not complete on day ${day}`);
      const checkpointId = `14d-cp-${String(day).padStart(2, '0')}`;
      r = await req(app, 'POST', '/api/v1/v7/qualification/observe', { runId: 'qr_w376_14d', checkpointId }, owner.cookie);
      assert.equal(r.status, 200, `day ${day} observe: ${JSON.stringify(r.body)}`);
      assert.equal(r.body.summary.complete, false);
    }
    let view = ok(await req(app, 'GET', '/api/v1/v7/qualification/plans/qr_w376_14d', undefined, owner.cookie), 'day 13 view');
    assert.equal(view.plan.status, 'running');
    assert.equal(view.summary.complete, false);
    assert.equal(view.summary.outcomes.fullyVerified, true);
    assert.equal(view.summary.checkpoints.observed, 13);
    assert.equal(view.summary.checkpoints.pending, 1);
    assert.equal(view.summary.elapsed.wallMs, 13 * DAY);
    assert.equal(view.summary.elapsed.activeMs, 13 * DAY);
    assert.ok(view.summary.completionBlockers.some((b) => b.code === 'wall_time_remaining'));
    assert.ok(view.summary.completionBlockers.some((b) => b.code === 'checkpoints_outstanding'));
    status = ok(await req(app, 'GET', '/api/v1/v7/qualification/status', undefined, owner.cookie), 'status day 13');
    assert.equal(status.status.qualificationDays, 0, 'an in-flight 14d run contributes zero days');

    // Day 14: the tick reaches the full 14d wall+active, but the last checkpoint
    // is due and not yet observed -> checkpoint_due, still not complete.
    ctx.clock.now = t0 + 14 * DAY;
    refreshReadyBackupEvidence(ctx);
    r = await req(app, 'POST', '/api/v1/v7/qualification/tick', { runId: 'qr_w376_14d', note: 'fixture day 14' }, owner.cookie);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.plan.status, 'checkpoint_due');
    assert.equal(r.body.summary.complete, false);
    assert.equal(r.body.summary.elapsed.wallMs, 14 * DAY);
    assert.equal(r.body.summary.elapsed.activeMs, 14 * DAY);
    assert.equal(r.body.summary.completionBlockers.some((b) => b.code === 'checkpoints_outstanding'), true);

    r = await req(app, 'POST', '/api/v1/v7/qualification/observe', { runId: 'qr_w376_14d', checkpointId: '14d-cp-14' }, owner.cookie);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.plan.status, 'completed');
    assert.equal(r.body.summary.complete, true);
    assert.equal(r.body.summary.elapsed.accountingHolds, true);

    status = ok(await req(app, 'GET', '/api/v1/v7/qualification/status', undefined, owner.cookie), 'status day 14');
    assert.equal(status.status.qualificationDays, 14);
    assert.equal(status.status.qualificationAccounting.completedRuns, 1);
    assert.equal(status.status.qualificationAccounting.completedWindowMs, 14 * DAY);
  }, { v7QualificationPolicy: { maxObservationGapMs: 2 * DAY }, v7EgressEnforcement: true });
});
