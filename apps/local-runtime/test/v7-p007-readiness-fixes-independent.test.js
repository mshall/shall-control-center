// SW-410 / P0-07 / R05 — independent re-validation of the SW-401 readiness fixes.
// SW-430 / P0-07 / R05 refresh on base 67d9d4a3 (SW-409 merged): only the stale
// F4 history assertions/comments were updated to the persisted monotonic
// contract; F1-F3 and the negative controls are unchanged.
//
// Scope: test-only; no source edits. Every assertion goes through real
// createApp HTTP routes with a temp SQLite FILE, a temp dataDir and a loopback
// IdP (owner + valid non-owner). F1 additionally uses the REAL host-facts path
// (no v7HostResourceFacts override): only node:fs.statfsSync is controlled to
// change the disk facts, plus an injected v7Now clock for deterministic TTL
// boundaries. All other host facts remain live OS values.
//
// What is independently re-verified (base 67d9d4a3, SW-401 + SW-409 merged):
//   F1  live 5 s host-facts cache: real observedAt, true age inside the TTL,
//       refresh at the exact TTL boundary, fail-closed on failed/incomplete
//       telemetry, and a rejected (stale/future) sample never becomes a fresh
//       observation.
//   F2  legacy budget readiness: gate ON + zero limits = Disabled
//       budget_limit_missing; a real owner-configured limit = Enabled; deleting
//       the limit returns to Disabled. Unified SpendingAuthority variant too.
//   F3  egress enforcement is required for unattended readiness; enabling it
//       via the owner-persisted egress state clears the blocker while the check
//       stays required; a non-owner cannot enable it (403).
//   F4  SW-409 durable history (was w373 LOW): bounded content-free history is
//       persisted in workforce_settings['v7.readiness.history.v1']; checkNumber
//       continues monotonically across restart (never resets to 1); the first
//       post-restart snapshot has recheck null (no pre-restart diff baseline
//       is synthesized). Only the bounded history row persists.
//       Non-owner GET/POST are 403 and never advance the owner's history.
//
// The healthy host facts used by the F2/F3/F4 scenarios are explicitly a
// labelled synthetic fixture; they do not show this machine is ready.

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os, { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { createServer as createNetServer } from 'node:net';
import { createApp } from '../src/app.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import { READINESS_FLAG_IDS, READINESS_CHECK_IDS } from '../../../packages/shall-product/src/executionReadiness.js';

// ---- deterministic env ------------------------------------------------------
// Read the opt-in evidence path BEFORE clearing ambient SHALL_* switches.
const EVIDENCE_OUT = process.env.SHALL_V7_P007_READINESS_FIXES_INDEPENDENT_EVIDENCE || '';
const savedShallEnv = new Map(Object.keys(process.env).filter((k) => k.startsWith('SHALL_')).map((k) => [k, process.env[k]]));
for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];

const EVIDENCE = {
  schema: 'shall.v7.p007ReadinessRevalidationRefresh.v1',
  kind: 'v7-p007-readiness-revalidation-refresh',
  task: 'SW-430/P0-07/R05',
  requirement: 'P0-07 Execution Readiness — F1/F2/F3 re-validation after SW-409 + F4 persisted-history refresh',
  branch: 'swarm/v7-p007-readiness-revalidation-refresh',
  baseCommit: '67d9d4a3c2bb51ded01e5d3d5e8dcf3fe24b1549',
  worktree: '.worktrees/worker-430-readiness-reverify-refresh',
  refreshOf: 'SW-410/P0-07/R05 independent validation (base 8e2b2c69)',
  generatedAt: null,
  node: process.version,
  platform: `${process.platform} ${process.arch}`,
  release: os.release(),
  fixture:
    'F1 uses the real host-facts path (only node:fs.statfsSync controlled via one OS boundary + injected v7Now clock). '
    + 'F2/F3/F4 healthy host facts, backup/recovery rows, loopback IdP owner/non-owner and all prompt text are labelled fixtures in a temp SQLite DB/dataDir.',
  observed: {},
  findings: [],
  verification: {},
};

after(() => {
  if (EVIDENCE_OUT) {
    EVIDENCE.generatedAt = new Date().toISOString();
    const target = resolve(process.cwd(), EVIDENCE_OUT);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, `${JSON.stringify(EVIDENCE, null, 2)}\n`);
  }
  for (const [key, value] of savedShallEnv) process.env[key] = value;
});

// ---- helpers ----------------------------------------------------------------
const iso = (ms) => new Date(ms).toISOString();
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function makeRuntime(options = {}, { dir = null } = {}) {
  const base = dir ?? mkdtempSync(join(tmpdir(), 'shall-w410-readiness-fixes-'));
  const dataDir = join(base, 'data');
  mkdirSync(dataDir, { recursive: true });
  const dbPath = join(base, 'readiness.sqlite');
  const runtime = createApp({
    dbPath, dataDir, autoStartScheduler: false, v7WatchdogTickMs: 0,
    ...options,
  });
  return { runtime, dir: base, dbPath, dataDir };
}

async function closeRuntime(ctx, { remove = true } = {}) {
  try { await ctx?.runtime?.scheduler?.stop?.({ timeoutMs: 500 }); } catch { /* best effort */ }
  try { ctx?.runtime?.db?.close?.(); } catch { /* best effort */ }
  try { if (remove && ctx?.dir) rmSync(ctx.dir, { recursive: true, force: true }); } catch { /* best effort */ }
}

async function request(app, method, path, body, { cookie, headers = {} } = {}) {
  const init = { method, headers: { ...headers } };
  if (cookie) init.headers.cookie = cookie;
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const res = await app.request(`http://localhost${path}`, init);
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-JSON */ }
  return { status: res.status, body: json, text, headers: res.headers };
}

function checkById(readiness, id) {
  const hit = (readiness?.checks ?? []).find((check) => check.id === id);
  assert.ok(hit, `readiness check ${id} present`);
  return hit;
}

// Independent consistency recomputation over checks[].requiredForUnattended +
// checks[].status: the derived overall values must agree with the raw checks.
function assertReadinessSelfConsistent(readiness) {
  assert.ok(Array.isArray(readiness?.checks), 'readiness.checks array');
  assert.deepEqual(readiness.checks.map((c) => c.id), [...READINESS_CHECK_IDS], 'fixed check ordering');
  const required = readiness.checks.filter((c) => c.requiredForUnattended);
  assert.ok(required.some((c) => c.id === 'SHALL_V7_EGRESS_ENFORCEMENT'),
    'egress is a required unattended check in every readiness snapshot (F3 policy)');
  const notEnabled = required.filter((c) => c.status !== 'Enabled');
  assert.equal(readiness.unattendedAllowed, notEnabled.length === 0, 'unattendedAllowed derived from required checks');
  assert.deepEqual(
    readiness.overall.unattended.blockers.map((b) => b.id),
    notEnabled.map((c) => c.id),
    'unattended blockers list every not-Enabled required check exactly',
  );
  for (const id of READINESS_FLAG_IDS) {
    assert.equal(readiness.statusByFlag[id], checkById(readiness, id).status, `statusByFlag.${id}`);
  }
}

// ---- loopback IdP helpers (real provider, real session cookies) -------------
const IDP = Object.freeze({
  clientId: '1234567890-w410independent.apps.googleusercontent.com',
  clientSecret: 'w410-independent-test-only-client-secret',
  issuer: 'https://accounts.google.com',
});
const OWNER_USER = Object.freeze({
  sub: 'google-sub-w410-owner', email: 'w410-owner@example.invalid', email_verified: true,
  name: 'SW-410 Independent Owner', picture: 'https://example.invalid/w410-owner.png',
});
const OTHER_USER = Object.freeze({
  sub: 'google-sub-w410-other', email: 'w410-other@example.invalid', email_verified: true,
  name: 'SW-410 Independent Other', picture: 'https://example.invalid/w410-other.png',
});

async function withEnv(overrides, run) {
  const saved = new Map(Object.keys(overrides).map((key) => [key, process.env[key]]));
  try {
    for (const [key, value] of Object.entries(overrides)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    return await run();
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

async function withLoopbackIdp(redirectUri, run) {
  const previousIdpFlag = process.env.SHALL_TEST_ONLY_IDP;
  process.env.SHALL_TEST_ONLY_IDP = '1';
  let provider = null;
  try {
    provider = await startLoopbackTestIdentityProvider({
      clientId: IDP.clientId, clientSecret: IDP.clientSecret,
      redirectUri, users: [OWNER_USER, OTHER_USER], issuer: IDP.issuer,
    });
  } finally {
    if (previousIdpFlag === undefined) delete process.env.SHALL_TEST_ONLY_IDP;
    else process.env.SHALL_TEST_ONLY_IDP = previousIdpFlag;
  }
  try {
    return await withEnv({
      SHALL_GOOGLE_CLIENT_ID: IDP.clientId,
      SHALL_GOOGLE_CLIENT_SECRET: IDP.clientSecret,
      SHALL_GOOGLE_REDIRECT_URI: redirectUri,
      SHALL_AUTH_TEST_IDP: '1',
      SHALL_AUTH_TEST_DATA: '1',
      SHALL_AUTH_COOKIE_SECURE: undefined,
      NODE_ENV: undefined, SHALL_RELEASE: undefined, SHALL_CHANNEL: undefined, SHALL_API_TOKEN: undefined,
      SHALL_OWNER_EMAIL: 'w410-owner@shall.test',
      SHALL_OWNER_NAME: 'SW-410 Independent Owner',
    }, () => run(provider));
  } finally {
    try { await provider?.close?.(); } catch { /* best effort */ }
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

async function signIn(app, { params = {} } = {}) {
  const startRes = await app.request('http://localhost/api/v1/auth/google/start', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ returnTo: '/v3' }),
  });
  assert.equal(startRes.status, 200, `IdP start failed: ${await startRes.clone().text()}`);
  const started = await startRes.json();
  const binding = setCookieInfo(startRes, 'shall_auth_binding');
  assert.ok(binding, 'auth start sets the binding cookie');
  const url = new URL(started.authorizationUrl);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));
  const idpResponse = await fetch(url, { redirect: 'manual' });
  assert.equal(idpResponse.status, 302, `loopback IdP authorize status ${idpResponse.status}`);
  const callbackUrl = new URL(idpResponse.headers.get('location'));
  const callbackRes = await app.request(`http://localhost${callbackUrl.pathname}${callbackUrl.search}`, {
    headers: { cookie: `shall_auth_binding=${binding.value}` },
  });
  assert.equal(callbackRes.status, 302, `auth callback failed: ${await callbackRes.clone().text()}`);
  const session = setCookieInfo(callbackRes, 'shall_web_session');
  assert.ok(session, 'callback sets a session cookie');
  return `shall_web_session=${session.value}`;
}

async function linkIdentity(runtime, { subject, ownerUserId = runtime.bootstrap.owner.id }) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w410-independent-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({ ownerUserId, issuer: IDP.issuer, subject, idempotencyKey: `w410-link-${subject}` });
  return service.completeLink({ claimId: claim.id, proofToken: proof.token, confirmation: { type: 'w410-independent-test-verified-identity' } });
}

function createSecondAccount(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const orgId = 'o_w410_second';
  const userId = 'u_w410_second_owner';
  const workspaceId = 'w_w410_second';
  const projectId = 'p_w410_second';
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)').run(orgId, owner.tenant_id, 'W410 Second Org');
  runtime.db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
    .run(userId, owner.tenant_id, 'w410-other@example.invalid', 'W410 Second Owner', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)').run(orgId, userId, 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)').run(workspaceId, orgId, 'W410 Second Workspace');
  runtime.db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
    .run(projectId, workspaceId, 'W410 Second Project', 'greenfield', 'active');
  return userId;
}

async function reserveLoopbackPort() {
  const probe = createNetServer();
  await new Promise((resolveListen, rejectListen) => { probe.once('error', rejectListen); probe.listen(0, '127.0.0.1', resolveListen); });
  const { port } = probe.address();
  await new Promise((resolveClose) => probe.close(resolveClose));
  return port;
}

// Healthy deterministic facts ONLY for the F2/F3/F4 control-flow scenarios.
const HEALTHY_HOST_FACTS = Object.freeze({
  cpuCount: 8, loadAverage1m: 1.2,
  totalMemoryBytes: 32 * 1024 ** 3, availableMemoryBytes: 20 * 1024 ** 3,
  memoryPressure: { level: 'normal' }, swapUsedBytes: 0, swapTotalBytes: 2 * 1024 ** 3,
  thermal: 'nominal', diskFreeBytes: 200 * 1024 ** 3, diskTotalBytes: 500 * 1024 ** 3,
  power: { onAc: true, lowPowerMode: false }, battery: { present: false },
});
const healthyFacts = () => JSON.parse(JSON.stringify(HEALTHY_HOST_FACTS));

function seedBackup(runtime) {
  const now = Date.now();
  const ts = iso(now);
  runtime.db.prepare('INSERT INTO backups (id, ts, destination, manifest_json, integrity_hash, status) VALUES (?,?,?,?,?,?)')
    .run('bk_w410_independent', ts, 'fixture://w410-independent-backup', '{"fixture":true}', 'sha256:w410-independent', 'completed');
  runtime.db.prepare('INSERT INTO recovery_tests (id, backup_id, started_at, finished_at, result_json) VALUES (?,?,?,?,?)')
    .run('rt_w410_independent', 'bk_w410_independent', iso(now - 2500), ts,
      JSON.stringify({ ok: true, synthetic: false, method: 'w410-independent-fixture-restore' }));
}

// All six switches ON + armed unload stub, for the all-Enabled control flow.
const ALL_CONTROLS = Object.freeze({
  v7HardwareEnforcement: true, v7BudgetEnforcement: true, v7WatchdogAdmissionBlock: true,
  autoRunNightShift: true, v7HardwareUnload: true, v7EgressEnforcement: true,
  ollamaRuntime: { unloadModel: async () => ({ ok: true }) },
});

// ===========================================================================
// 1. F1 — real host-facts path, TTL boundary + truthful observedAt/age
// ===========================================================================
test('SW-410 independent F1: real host facts cache refreshes at the exact 5 s TTL boundary and reports the real sample time + true age, never the read clock', { timeout: 120_000, skip: process.platform !== 'darwin' && 'macOS-only real host-facts probe; Linux CI uses synthetic fixtures' }, async () => {
  const originalStatfs = fs.statfsSync;
  const base = Date.parse('2026-12-23T10:00:00.000Z');
  const clock = { now: base };
  let blocks = 800_000_000; let avail = 400_000_000;
  fs.statfsSync = () => ({ bsize: 4096, blocks, bavail: avail, bfree: avail, files: 0, ffree: 0, type: 1 });
  syncBuiltinESMExports();
  const ctx = makeRuntime({
    v7Now: () => clock.now,
    v7HardwareJobs: [], v7HardwareLoadedModels: [], v7HardwareProfile: 'balanced',
  });
  try {
    const firstRes = await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness');
    assert.equal(firstRes.status, 200, firstRes.text);
    const first = firstRes.body.readiness;
    assertReadinessSelfConsistent(first);
    const firstHost = checkById(first, 'hostPressure');
    assert.equal(firstHost.evidence.diskFreeBytes, 400_000_000 * 4096, 'boot sample uses the controlled OS disk answer');
    assert.equal(firstHost.evidence.diskTotalBytes, 800_000_000 * 4096);
    assert.equal(firstHost.evidence.observedAt, iso(base), 'observedAt is the real sample time');
    assert.equal(firstHost.evidence.ageMs, 0);

    const hw0 = await request(ctx.runtime.app, 'GET', '/api/v1/v7/hardware');
    assert.equal(hw0.status, 200, hw0.text);
    assert.equal(hw0.body.hardware.hostObservedAt, iso(base));
    assert.equal(hw0.body.hardware.hostFacts.observedAt, iso(base));
    assert.equal(hw0.body.hardware.hostFacts.ageMs, 0);
    assert.equal(hw0.body.hardware.hostFacts.fresh, true);

    // Change the OS answer AFTER boot; only fs.statfsSync is controlled.
    blocks = 900_000_000; avail = 100_000_000;
    clock.now = base + 4999; // 1 ms before the 5 s TTL
    const hw4999 = await request(ctx.runtime.app, 'GET', '/api/v1/v7/hardware');
    assert.equal(hw4999.body.hardware.host.disk.freeBytes, 400_000_000 * 4096, 'just-before-TTL read is still the boot sample');
    assert.equal(hw4999.body.hardware.hostObservedAt, iso(base), 'observedAt stays the original sample time');
    assert.equal(hw4999.body.hardware.hostFacts.ageMs, 4999, 'ageMs is the true age of the cached sample');
    assert.equal(hw4999.body.hardware.hostFacts.fresh, true);
    assert.equal(hw4999.body.hardware.evaluatedAt, iso(base + 4999), 'evaluatedAt is the read clock');
    assert.notEqual(hw4999.body.hardware.hostObservedAt, hw4999.body.hardware.evaluatedAt);

    const rd4999 = await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness');
    assert.equal(rd4999.status, 200, rd4999.text);
    const host4999 = checkById(rd4999.body.readiness, 'hostPressure');
    assert.equal(host4999.evidence.diskFreeBytes, 400_000_000 * 4096, 'readiness inside TTL uses the cached boot sample');
    assert.equal(host4999.evidence.observedAt, iso(base));
    assert.equal(host4999.evidence.ageMs, 4999, 'readiness ageMs is the true cached-sample age');
    assert.equal(rd4999.body.readiness.evaluatedAt, iso(base + 4999));

    clock.now = base + 5000; // exact TTL boundary: age >= ttl -> resample
    const rd5000 = await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness');
    assert.equal(rd5000.status, 200, rd5000.text);
    const host5000 = checkById(rd5000.body.readiness, 'hostPressure');
    assert.equal(host5000.evidence.diskFreeBytes, 100_000_000 * 4096, 'exact-TTL read picks up the changed OS disk facts');
    assert.equal(host5000.evidence.diskTotalBytes, 900_000_000 * 4096);
    assert.equal(host5000.evidence.observedAt, iso(base + 5000), 'observedAt is the new real sample time');
    assert.equal(host5000.evidence.ageMs, 0);
    assert.equal(host5000.evidence.stale, false);
    assert.equal(host5000.evidence.future, false);
    assert.equal(rd5000.body.readiness.evaluatedAt, iso(base + 5000));

    const hw5000 = await request(ctx.runtime.app, 'GET', '/api/v1/v7/hardware');
    assert.equal(hw5000.body.hardware.hostObservedAt, iso(base + 5000));
    assert.equal(hw5000.body.hardware.hostFacts.observedAt, iso(base + 5000));
    assert.equal(hw5000.body.hardware.hostFacts.ageMs, 0);
    assert.equal(hw5000.body.hardware.hostFacts.fresh, true);

    // Inside the next TTL: cached sample, ORIGINAL sample time and true age.
    clock.now = base + 6200;
    const rd6200 = await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness');
    assert.equal(rd6200.status, 200, rd6200.text);
    const host6200 = checkById(rd6200.body.readiness, 'hostPressure');
    assert.equal(host6200.evidence.diskFreeBytes, 100_000_000 * 4096);
    assert.equal(host6200.evidence.diskTotalBytes, 900_000_000 * 4096);
    assert.equal(host6200.evidence.observedAt, iso(base + 5000), 'observedAt is the sample time, not the readiness read time');
    assert.equal(rd6200.body.readiness.evaluatedAt, iso(base + 6200));
    assert.notEqual(host6200.evidence.observedAt, rd6200.body.readiness.evaluatedAt);
    assert.equal(host6200.evidence.ageMs, 1200, 'ageMs is the true age of the refreshed cached sample');
    assert.equal(host6200.evidence.stale, false);
    assert.equal(host6200.evidence.future, false);
    const hostSource = (rd6200.body.readiness.sources ?? []).find((s) => s.id === 'host');
    assert.ok(hostSource, 'host source recorded');
    assert.equal(hostSource.observedAt, host6200.evidence.observedAt);
    assert.match(hostSource.basis, /live host-facts cache/);

    const hw6200 = await request(ctx.runtime.app, 'GET', '/api/v1/v7/hardware');
    assert.equal(hw6200.body.hardware.hostObservedAt, iso(base + 5000));
    assert.equal(hw6200.body.hardware.hostFacts.observedAt, iso(base + 5000));
    assert.equal(hw6200.body.hardware.hostFacts.ageMs, 1200);
    assert.equal(hw6200.body.hardware.hostFacts.fresh, true);
    assert.equal(hw6200.body.hardware.evaluatedAt, iso(base + 6200));
    assert.notEqual(hw6200.body.hardware.hostObservedAt, hw6200.body.hardware.evaluatedAt);

    // A second OS change is still ignored just before the next boundary and
    // picked up at that boundary.
    blocks = 950_000_000; avail = 90_000_000;
    clock.now = base + 9999;
    const hw9999 = await request(ctx.runtime.app, 'GET', '/api/v1/v7/hardware');
    assert.equal(hw9999.body.hardware.host.disk.freeBytes, 100_000_000 * 4096, 'still the previous sample just before TTL');
    assert.equal(hw9999.body.hardware.hostObservedAt, iso(base + 5000));
    assert.equal(hw9999.body.hardware.hostFacts.ageMs, 4999);
    clock.now = base + 10000;
    const rd10000 = await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness');
    const host10000 = checkById(rd10000.body.readiness, 'hostPressure');
    assert.equal(host10000.evidence.diskFreeBytes, 90_000_000 * 4096, 'second boundary re-samples again');
    assert.equal(host10000.evidence.diskTotalBytes, 950_000_000 * 4096);
    assert.equal(host10000.evidence.observedAt, iso(base + 10000));
    assert.equal(host10000.evidence.ageMs, 0);

    EVIDENCE.observed.f1HostFactsTtl = {
      boundary: 'node:fs.statfsSync only (controlled); all other host facts real OS; v7Now injected clock',
      ttlMs: 5000,
      boot: { clock: iso(base), observedAt: firstHost.evidence.observedAt, diskFreeBytes: firstHost.evidence.diskFreeBytes, diskTotalBytes: firstHost.evidence.diskTotalBytes },
      osChangeAfterBoot: { diskFreeBytes: 100_000_000 * 4096, diskTotalBytes: 900_000_000 * 4096 },
      justBeforeTtl: {
        clock: iso(base + 4999), readinessObservedAt: host4999.evidence.observedAt, readinessAgeMs: host4999.evidence.ageMs,
        diskFreeBytes: host4999.evidence.diskFreeBytes, hardwareAgeMs: hw4999.body.hardware.hostFacts.ageMs,
        hardwareEvaluatedAt: hw4999.body.hardware.evaluatedAt, hardwareHostObservedAt: hw4999.body.hardware.hostObservedAt,
        resampled: false,
      },
      atTtlBoundary: {
        clock: iso(base + 5000), observedAt: host5000.evidence.observedAt, evaluatedAt: rd5000.body.readiness.evaluatedAt,
        ageMs: host5000.evidence.ageMs, stale: host5000.evidence.stale, future: host5000.evidence.future,
        diskFreeBytes: host5000.evidence.diskFreeBytes, diskTotalBytes: host5000.evidence.diskTotalBytes,
        hardwareHostFacts: hw5000.body.hardware.hostFacts,
      },
      cachedReadAfterBoundary: {
        clock: iso(base + 6200), observedAt: host6200.evidence.observedAt, evaluatedAt: rd6200.body.readiness.evaluatedAt,
        ageMs: host6200.evidence.ageMs, stale: host6200.evidence.stale, future: host6200.evidence.future,
        diskFreeBytes: host6200.evidence.diskFreeBytes, diskTotalBytes: host6200.evidence.diskTotalBytes,
        hardwareHostFacts: hw6200.body.hardware.hostFacts,
        sourceBasis: hostSource.basis,
      },
      secondBoundary: {
        clock: iso(base + 10000), observedAt: host10000.evidence.observedAt, ageMs: host10000.evidence.ageMs,
        diskFreeBytes: host10000.evidence.diskFreeBytes, diskTotalBytes: host10000.evidence.diskTotalBytes,
      },
    };
  } finally {
    await closeRuntime(ctx);
    fs.statfsSync = originalStatfs;
    syncBuiltinESMExports();
  }
});

// ===========================================================================
// 2. F1 — failed telemetry fails closed (Unknown + failSafe), then recovers
// ===========================================================================
test('SW-410 independent F1: statfs failure after the TTL yields hostPressure Unknown / failSafe active (facts incomplete) and a later successful probe recovers', { timeout: 120_000, skip: process.platform !== 'darwin' && 'macOS-only real host-facts probe; Linux CI uses synthetic fixtures' }, async () => {
  const originalStatfs = fs.statfsSync;
  const base = Date.parse('2026-12-23T10:05:00.000Z');
  const clock = { now: base };
  let blocks = 800_000_000; let avail = 400_000_000;
  fs.statfsSync = () => ({ bsize: 4096, blocks, bavail: avail, bfree: avail, files: 0, ffree: 0, type: 1 });
  syncBuiltinESMExports();
  const ctx = makeRuntime({
    v7Now: () => clock.now,
    v7HardwareJobs: [], v7HardwareLoadedModels: [], v7HardwareProfile: 'balanced',
  });
  try {
    const boot = await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness');
    assert.equal(boot.status, 200, boot.text);
    assert.equal(checkById(boot.body.readiness, 'hostPressure').evidence.diskFreeBytes, 400_000_000 * 4096);

    fs.statfsSync = () => { throw Object.assign(new Error('simulated EIO statfs failure'), { code: 'EIO' }); };
    syncBuiltinESMExports();
    clock.now = base + 5000; // beyond the TTL from the boot sample

    const failedRes = await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness');
    assert.equal(failedRes.status, 200, failedRes.text);
    const failed = failedRes.body.readiness;
    assertReadinessSelfConsistent(failed);
    const failedHost = checkById(failed, 'hostPressure');
    assert.equal(failedHost.status, 'Unknown', 'failed telemetry never reports hostPressure Enabled');
    assert.equal(failedHost.reasonCode, 'host_telemetry_incomplete');
    assert.equal(failedHost.evidence.failSafeActive, true);
    assert.equal(failedHost.evidence.factsComplete, false);
    assert.equal(failedHost.evidence.available, true);
    assert.ok(failedHost.evidence.missingMetrics.includes('disk'), 'missing disk telemetry is named');
    assert.ok(failedHost.remedy && failedHost.remedy.action, 'failed host check carries a remedy');
    assert.equal(failedHost.evidence.observedAt, iso(base + 5000), 'sample attempt time of the partial snapshot');
    assert.equal(failedHost.evidence.ageMs, 0);
    assert.equal(failedHost.evidence.stale, false);
    // W401 semantics recorded honestly: a statfs-only failure still produces a
    // NEW PARTIAL sample (fresh = cache age only) whose observedAt is the
    // attempt time. It is failSafe/factsComplete=false even though fresh=true.
    assert.equal(failedHost.evidence.observedAt, failed.evaluatedAt, 'partial resample happens at this read clock (documented semantics)');

    const failedHwRes = await request(ctx.runtime.app, 'GET', '/api/v1/v7/hardware');
    assert.equal(failedHwRes.status, 200, failedHwRes.text);
    const failedHw = failedHwRes.body.hardware;
    assert.equal(failedHw.factsComplete, false, 'missing disk telemetry makes the facts incomplete');
    assert.equal(failedHw.failSafe.active, true, 'the report is fail-safe, never fresh-and-healthy');
    assert.equal(failedHw.hostObservedAt, iso(base + 5000));
    assert.equal(failedHw.hostFacts.observedAt, iso(base + 5000));
    assert.equal(failedHw.hostFacts.fresh, true, 'fresh is the cache-age flag; factsComplete=false/failSafe carries health');
    assert.equal(failedHw.hostFacts.ageMs, 0);
    assert.equal(failedHw.evaluatedAt, iso(base + 5000));

    // Recovery: restore the OS read and change the values again.
    fs.statfsSync = () => ({ bsize: 4096, blocks, bavail: avail, bfree: avail, files: 0, ffree: 0, type: 1 });
    syncBuiltinESMExports();
    blocks = 900_000_000; avail = 100_000_000;
    clock.now = base + 10000;
    const recoveredRes = await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness');
    assert.equal(recoveredRes.status, 200, recoveredRes.text);
    const recovered = recoveredRes.body.readiness;
    assertReadinessSelfConsistent(recovered);
    const recoveredHost = checkById(recovered, 'hostPressure');
    assert.equal(recoveredHost.evidence.diskFreeBytes, 100_000_000 * 4096, 'a later successful probe recovers with fresh disk facts');
    assert.equal(recoveredHost.evidence.diskTotalBytes, 900_000_000 * 4096);
    assert.equal(recoveredHost.evidence.observedAt, iso(base + 10000));
    assert.equal(recoveredHost.evidence.ageMs, 0);
    assert.notEqual(recoveredHost.reasonCode, 'host_telemetry_incomplete');
    assert.notEqual(recoveredHost.status, 'Unknown');

    EVIDENCE.observed.f1TelemetryFailure = {
      boundary: 'node:fs.statfsSync throws EIO after the TTL; v7Now injected; other host facts real OS',
      failure: {
        clock: iso(base + 5000), evaluatedAt: failed.evaluatedAt,
        hostCheck: {
          status: failedHost.status, reasonCode: failedHost.reasonCode, remedy: failedHost.remedy,
          evidence: {
            summary: failedHost.evidence.summary, observedAt: failedHost.evidence.observedAt,
            ageMs: failedHost.evidence.ageMs, stale: failedHost.evidence.stale, future: failedHost.evidence.future,
            failSafeActive: failedHost.evidence.failSafeActive, factsComplete: failedHost.evidence.factsComplete,
            missingMetrics: failedHost.evidence.missingMetrics,
          },
        },
        hardware: {
          factsComplete: failedHw.factsComplete, failSafeActive: failedHw.failSafe.active,
          hostObservedAt: failedHw.hostObservedAt, hostFacts: failedHw.hostFacts, evaluatedAt: failedHw.evaluatedAt,
        },
        note: 'statfs-only failure takes a new partial sample; hostFacts.fresh=true is cache age only, while factsComplete=false + failSafe.active=true make hostPressure Unknown (never Enabled).',
      },
      recovered: {
        clock: iso(base + 10000), status: recoveredHost.status, reasonCode: recoveredHost.reasonCode,
        observedAt: recoveredHost.evidence.observedAt, ageMs: recoveredHost.evidence.ageMs,
        diskFreeBytes: recoveredHost.evidence.diskFreeBytes, diskTotalBytes: recoveredHost.evidence.diskTotalBytes,
      },
    };
  } finally {
    await closeRuntime(ctx);
    fs.statfsSync = originalStatfs;
    syncBuiltinESMExports();
  }
});

// ===========================================================================
// 3. F1 — a rejected (stale/future) sample never becomes a host observation
//    Synthetic clock regression makes the cache reject the probe's sampledAt
//    as "in the future"; this is the cache's documented non-fresh snapshot path.
// ===========================================================================
test('SW-410 independent F1: a rejected probe sample is stale, never used as host evidence (observedAt is absent, not the evaluatedAt read clock) and later recovers', { timeout: 120_000, skip: process.platform !== 'darwin' && 'macOS-only real host-facts probe; Linux CI uses synthetic fixtures' }, async () => {
  const originalStatfs = fs.statfsSync;
  const base = Date.parse('2026-12-23T10:10:00.000Z');
  const clock = { now: base };
  let blocks = 800_000_000; let avail = 400_000_000;
  const goodStatfs = () => ({ bsize: 4096, blocks, bavail: avail, bfree: avail, files: 0, ffree: 0, type: 1 });
  fs.statfsSync = goodStatfs;
  syncBuiltinESMExports();
  const ctx = makeRuntime({
    v7Now: () => clock.now,
    v7HardwareJobs: [], v7HardwareLoadedModels: [], v7HardwareProfile: 'balanced',
  });
  try {
    const first = await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness');
    assert.equal(first.status, 200, first.text);
    const firstHost = checkById(first.body.readiness, 'hostPressure');
    assert.equal(firstHost.evidence.observedAt, iso(base));
    assert.equal(firstHost.evidence.diskFreeBytes, 400_000_000 * 4096);

    // Trigger an expired probe; the OS read moves the injected clock backwards
    // and throws. sampleResources recorded sampledAt=base+5000, the cache reads
    // the clock as base+4000 afterwards -> "observedAt in the future; rejected".
    clock.now = base + 5000;
    fs.statfsSync = () => {
      clock.now = base + 4000;
      throw Object.assign(new Error('simulated EIO statfs failure'), { code: 'EIO' });
    };
    syncBuiltinESMExports();

    const staleRes = await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness');
    assert.equal(staleRes.status, 200, staleRes.text);
    const stale = staleRes.body.readiness;
    assertReadinessSelfConsistent(stale);
    const staleHost = checkById(stale, 'hostPressure');
    assert.equal(staleHost.status, 'Unknown', 'non-fresh snapshot yields no host observation');
    assert.equal(staleHost.reasonCode, 'host_unobserved');
    assert.equal(staleHost.evidence.observedAt, null, 'no observedAt is invented from the read clock');
    assert.equal(staleHost.evidence.stale, false);
    assert.equal(staleHost.evidence.future, false);
    assert.equal(staleHost.evidence.available, null);
    assert.equal(stale.evaluatedAt, iso(base + 5000));
    assert.equal((stale.sources ?? []).some((s) => s.id === 'host'), false, 'stale snapshot produces no host source');
    assert.equal(stale.collectionErrors.some((e) => e.source === 'host'), true, 'host collection error is recorded');

    // Keep the clock at the read time so the expired hardware read re-attempts
    // the same rejected probe; the stale snapshot must carry the ORIGINAL
    // observedAt, fresh=false and stale=true (never evaluatedAt).
    clock.now = base + 5000;
    const staleHwRes = await request(ctx.runtime.app, 'GET', '/api/v1/v7/hardware');
    assert.equal(staleHwRes.status, 200, staleHwRes.text);
    const staleHw = staleHwRes.body.hardware;
    assert.equal(staleHw.hostObservedAt, iso(base), 'last real sample time is preserved on the stale snapshot');
    assert.equal(staleHw.hostFacts.observedAt, iso(base));
    assert.equal(staleHw.hostFacts.fresh, false, 'a rejected sample is never fresh');
    assert.equal(staleHw.hostFacts.stale, true);
    assert.equal(staleHw.hostFacts.status, 'stale');
    assert.equal(staleHw.evaluatedAt, iso(base + 4000));
    assert.notEqual(staleHw.hostObservedAt, staleHw.evaluatedAt, 'observedAt is not the evaluatedAt read clock');
    assert.match(String(staleHw.hostFacts.error), /future|rejected/i);

    // Restore a working OS read and move past the TTL: recovery in one read.
    fs.statfsSync = goodStatfs;
    syncBuiltinESMExports();
    blocks = 900_000_000; avail = 100_000_000;
    clock.now = base + 10000;
    const recoveredRes = await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness');
    assert.equal(recoveredRes.status, 200, recoveredRes.text);
    const recovered = recoveredRes.body.readiness;
    assertReadinessSelfConsistent(recovered);
    const recoveredHost = checkById(recovered, 'hostPressure');
    assert.equal(recoveredHost.evidence.diskFreeBytes, 100_000_000 * 4096);
    assert.equal(recoveredHost.evidence.observedAt, iso(base + 10000));
    assert.equal(recoveredHost.evidence.ageMs, 0);
    assert.equal(recoveredHost.reasonCode === 'host_unobserved', false);

    EVIDENCE.observed.f1StaleSnapshotRejection = {
      synthetic: 'injected v7Now clock moved backwards by the controlled statfs throw so the probe timestamp is rejected as future',
      staleReadiness: {
        clock: iso(base + 5000), evaluatedAt: stale.evaluatedAt,
        hostStatus: staleHost.status, hostReasonCode: staleHost.reasonCode,
        observedAt: staleHost.evidence.observedAt, available: staleHost.evidence.available,
        stale: staleHost.evidence.stale, future: staleHost.evidence.future,
        hostSourcePresent: (stale.sources ?? []).some((s) => s.id === 'host'),
        collectionErrors: stale.collectionErrors,
      },
      staleHardware: {
        evaluatedAt: staleHw.evaluatedAt, hostObservedAt: staleHw.hostObservedAt,
        hostFacts: staleHw.hostFacts,
      },
      recovered: {
        clock: iso(base + 10000), status: recoveredHost.status, observedAt: recoveredHost.evidence.observedAt,
        ageMs: recoveredHost.evidence.ageMs, diskFreeBytes: recoveredHost.evidence.diskFreeBytes,
      },
    };
  } finally {
    await closeRuntime(ctx);
    fs.statfsSync = originalStatfs;
    syncBuiltinESMExports();
  }
});

// ===========================================================================
// 4. F2 legacy — loopback owner/non-owner, zero limit Disabled, real limit
//    Enabled, delete -> Disabled again, all-Enabled unattended only after.
// ===========================================================================
test('SW-410 independent F2 legacy: budget gate ON + zero limits is Disabled budget_limit_missing; a real owner limit makes it Enabled and unattended-ready; non-owner 403; removal returns Disabled', { timeout: 180_000 }, async () => {
  const port = await reserveLoopbackPort();
  const callback = `http://127.0.0.1:${port}/api/v1/auth/google/callback`;
  await withLoopbackIdp(callback, async (provider) => {
    const ctx = makeRuntime({
      authTestIdp: provider,
      v7HostResourceFacts: healthyFacts,
      v7HardwareJobs: [], v7HardwareLoadedModels: [],
      ...ALL_CONTROLS,
    });
    try {
      seedBackup(ctx.runtime);
      await linkIdentity(ctx.runtime, { subject: OWNER_USER.sub });
      const otherUserId = createSecondAccount(ctx.runtime);
      await linkIdentity(ctx.runtime, { subject: OTHER_USER.sub, ownerUserId: otherUserId });
      const ownerCookie = await signIn(ctx.runtime.app);
      const otherCookie = await signIn(ctx.runtime.app, { params: { test_user: '1' } });

      const signedOut = await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness');
      assert.equal(signedOut.status, 401, 'signed-out readiness is 401');
      assert.equal(signedOut.body?.code, 'auth/not-signed-in');

      const beforeRes = await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness', undefined, { cookie: ownerCookie });
      assert.equal(beforeRes.status, 200, beforeRes.text);
      const before = beforeRes.body.readiness;
      assertReadinessSelfConsistent(before);
      const budgetBefore = checkById(before, 'SHALL_V7_BUDGET_ENFORCEMENT');
      assert.equal(budgetBefore.status, 'Disabled', 'gate ON + zero configured limits is NOT Enabled');
      assert.equal(budgetBefore.reasonCode, 'budget_limit_missing');
      assert.equal(budgetBefore.effectiveValue, false);
      assert.equal(budgetBefore.effectiveSource, 'createApp');
      assert.equal(budgetBefore.evidence.gateEnabled, true);
      assert.equal(budgetBefore.evidence.limitCount, 0);
      assert.equal(budgetBefore.evidence.limitSource, 'legacy');
      assert.equal(before.provenance.find((p) => p.id === 'SHALL_V7_BUDGET_ENFORCEMENT').flagValue, true,
        'the raw createApp gate flag truth is still shown in provenance.flagValue');
      assert.ok(budgetBefore.remedy && /budget limit/i.test(budgetBefore.remedy.action));
      assert.ok(before.overall.unattended.blockers.some((b) => b.id === 'SHALL_V7_BUDGET_ENFORCEMENT'),
        'zero-limit budget is an unattended blocker');
      assert.equal(before.unattendedAllowed, false, 'zero configured budget limits cannot be unattended-ready');
      // Every other check must be Enabled under the labelled healthy fixture so
      // the budget check is the sole deciding blocker.
      const otherChecksBefore = Object.fromEntries(
        before.checks.filter((c) => c.id !== 'SHALL_V7_BUDGET_ENFORCEMENT').map((c) => [c.id, c.status]),
      );
      assert.deepEqual(
        Object.values(otherChecksBefore).filter((s) => s !== 'Enabled'), [],
        `only the budget check should block before a limit: ${JSON.stringify(otherChecksBefore)}`,
      );
      assert.equal(before.overall.status, 'Degraded');

      const limitsBeforeRes = await request(ctx.runtime.app, 'GET', '/api/v1/v7/budget/limits', undefined, { cookie: ownerCookie });
      assert.equal(limitsBeforeRes.status, 200, limitsBeforeRes.text);
      assert.equal(limitsBeforeRes.body.limits.length, 0);

      // Valid non-owner cannot add an owner budget limit (403, no state change).
      const otherLimit = await request(ctx.runtime.app, 'POST', '/api/v1/v7/budget/limits',
        { scope: 'workspace', scopeId: ctx.runtime.bootstrap.workspaceId, dailyMinor: 100 },
        { cookie: otherCookie });
      assert.equal(otherLimit.status, 403, 'non-owner cannot configure a budget limit');
      assert.equal(otherLimit.body?.code, 'authz/route-not-wired');
      const stillZero = await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness', undefined, { cookie: ownerCookie });
      assert.equal(checkById(stillZero.body.readiness, 'SHALL_V7_BUDGET_ENFORCEMENT').evidence.limitCount, 0);
      assert.equal(stillZero.body.readiness.unattendedAllowed, false);

      // Real owner-configured budget limit via the real route.
      const createdRes = await request(ctx.runtime.app, 'POST', '/api/v1/v7/budget/limits',
        { scope: 'workspace', scopeId: ctx.runtime.bootstrap.workspaceId, dailyMinor: 100 },
        { cookie: ownerCookie });
      assert.equal(createdRes.status, 201, createdRes.text);
      const limitId = createdRes.body.limit?.id;
      assert.ok(limitId, 'created limit has an id');
      const limitsAfterRes = await request(ctx.runtime.app, 'GET', '/api/v1/v7/budget/limits', undefined, { cookie: ownerCookie });
      assert.equal(limitsAfterRes.status, 200, limitsAfterRes.text);
      assert.equal(limitsAfterRes.body.limits.length, 1);
      assert.equal(limitsAfterRes.body.limits[0].dailyMinor, 100);

      const afterRes = await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness', undefined, { cookie: ownerCookie });
      assert.equal(afterRes.status, 200, afterRes.text);
      const after = afterRes.body.readiness;
      assertReadinessSelfConsistent(after);
      const budgetAfter = checkById(after, 'SHALL_V7_BUDGET_ENFORCEMENT');
      assert.equal(budgetAfter.status, 'Enabled', 'a real configured limit makes the budget check Enabled');
      assert.equal(budgetAfter.reasonCode, null);
      assert.equal(budgetAfter.effectiveValue, true);
      assert.equal(budgetAfter.evidence.gateEnabled, true);
      assert.equal(budgetAfter.evidence.limitCount, 1);
      assert.equal(budgetAfter.evidence.limitSource, 'legacy');
      assert.equal(budgetAfter.evidence.gateEnabled, true);
      assert.equal(budgetAfter.remedy, null);
      assert.equal(after.overall.unattended.blockers.some((b) => b.id === 'SHALL_V7_BUDGET_ENFORCEMENT'), false,
        'the zero-limit budget blocker clears once a real limit exists');
      assert.equal(after.unattendedAllowed, true, 'with every other required check Enabled the runtime reaches unattended readiness');
      assert.equal(after.overall.status, 'Ready');
      assert.deepEqual(after.checks.filter((c) => c.status !== 'Enabled').map((c) => c.id), [], 'all 12 checks Enabled after the real limit');

      // Dynamic re-read: removing the only limit flips the budget check back to
      // Disabled budget_limit_missing with no restart.
      const removed = await request(ctx.runtime.app, 'DELETE', `/api/v1/v7/budget/limits/${encodeURIComponent(limitId)}`,
        undefined, { cookie: ownerCookie });
      assert.equal(removed.status, 200, removed.text);
      assert.equal(removed.body.removed, true);
      const limitsGone = await request(ctx.runtime.app, 'GET', '/api/v1/v7/budget/limits', undefined, { cookie: ownerCookie });
      assert.equal(limitsGone.body.limits.length, 0);
      const afterRemoveRes = await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness', undefined, { cookie: ownerCookie });
      assert.equal(afterRemoveRes.status, 200, afterRemoveRes.text);
      const afterRemove = afterRemoveRes.body.readiness;
      const budgetRemoved = checkById(afterRemove, 'SHALL_V7_BUDGET_ENFORCEMENT');
      assert.equal(budgetRemoved.status, 'Disabled', 'removing the only limit returns to Disabled without restart');
      assert.equal(budgetRemoved.reasonCode, 'budget_limit_missing');
      assert.equal(budgetRemoved.evidence.limitCount, 0);
      assert.equal(afterRemove.unattendedAllowed, false);

      EVIDENCE.observed.f2LegacyBudget = {
        fixture: 'healthy synthetic host facts + seeded backup/recovery row + loopback IdP owner/nonowner',
        gateEnabled: before.provenance.find((p) => p.id === 'SHALL_V7_BUDGET_ENFORCEMENT').flagValue,
        beforeLimit: {
          budgetCheck: {
            status: budgetBefore.status, reasonCode: budgetBefore.reasonCode,
            effectiveValue: budgetBefore.effectiveValue, effectiveSource: budgetBefore.effectiveSource,
            evidence: budgetBefore.evidence, remedy: budgetBefore.remedy,
          },
          unattendedAllowed: before.unattendedAllowed, overallStatus: before.overall.status,
          unattendedBlockers: before.overall.unattended.blockers.map((b) => b.id),
          checks: Object.fromEntries(before.checks.map((c) => [c.id, c.status])),
        },
        nonOwnerLimitAttempt: { status: otherLimit.status, code: otherLimit.body?.code },
        ownerLimitCreated: {
          status: createdRes.status, limitId, dailyMinor: createdRes.body.limit?.dailyMinor,
          followUpLimitCount: limitsAfterRes.body.limits.length,
        },
        afterLimit: {
          budgetCheck: {
            status: budgetAfter.status, reasonCode: budgetAfter.reasonCode,
            effectiveValue: budgetAfter.effectiveValue, evidence: budgetAfter.evidence, remedy: budgetAfter.remedy,
          },
          unattendedAllowed: after.unattendedAllowed, overallStatus: after.overall.status,
          checks: Object.fromEntries(after.checks.map((c) => [c.id, c.status])),
        },
        removal: {
          status: removed.status, limitsAfter: limitsGone.body.limits.length,
          budgetStatus: budgetRemoved.status, budgetReasonCode: budgetRemoved.reasonCode,
          budgetLimitCount: budgetRemoved.evidence.limitCount, unattendedAllowed: afterRemove.unattendedAllowed,
        },
      };
    } finally {
      await closeRuntime(ctx);
    }
  });
});

// ===========================================================================
// 5. F2 unified — unified SpendingAuthority budgets drive the same gate
// ===========================================================================
test('SW-410 independent F2 unified: unified spending with zero budgets is Disabled budget_limit_missing (limitSource unified); a direct owner unified budget makes it Enabled', { timeout: 180_000 }, async () => {
  const port = await reserveLoopbackPort();
  const callback = `http://127.0.0.1:${port}/api/v1/auth/google/callback`;
  await withLoopbackIdp(callback, async (provider) => {
    const ctx = makeRuntime({
      authTestIdp: provider,
      v7HostResourceFacts: healthyFacts,
      v7HardwareJobs: [], v7HardwareLoadedModels: [],
      v7HardwareEnforcement: true, v7WatchdogAdmissionBlock: true, v7EgressEnforcement: true,
      autoRunNightShift: true, v7HardwareUnload: true,
      ollamaRuntime: { unloadModel: async () => ({ ok: true }) },
      v7UnifiedSpending: true,
    });
    try {
      seedBackup(ctx.runtime);
      await linkIdentity(ctx.runtime, { subject: OWNER_USER.sub });
      const ownerCookie = await signIn(ctx.runtime.app);

      const beforeRes = await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness', undefined, { cookie: ownerCookie });
      assert.equal(beforeRes.status, 200, beforeRes.text);
      const before = beforeRes.body.readiness;
      assertReadinessSelfConsistent(before);
      const budgetBefore = checkById(before, 'SHALL_V7_BUDGET_ENFORCEMENT');
      assert.equal(budgetBefore.status, 'Disabled');
      assert.equal(budgetBefore.reasonCode, 'budget_limit_missing');
      assert.equal(budgetBefore.evidence.limitSource, 'unified');
      assert.equal(budgetBefore.evidence.gateEnabled, true);
      assert.equal(budgetBefore.evidence.limitCount, 0);
      assert.equal(budgetBefore.effectiveValue, false);
      assert.equal(before.unattendedAllowed, false);
      const otherChecksBefore = Object.fromEntries(
        before.checks.filter((c) => c.id !== 'SHALL_V7_BUDGET_ENFORCEMENT').map((c) => [c.id, c.status]),
      );
      assert.deepEqual(Object.values(otherChecksBefore).filter((s) => s !== 'Enabled'), [], 'only the budget check blocks');
      const spendingBefore = await request(ctx.runtime.app, 'GET', '/api/v1/v7/spending/budgets', undefined, { cookie: ownerCookie });
      assert.equal(spendingBefore.status, 200, spendingBefore.text);
      assert.equal(spendingBefore.body.budgets.length, 0);

      // A real unified SpendingAuthority budget (not the legacy translation path).
      const budgetBody = {
        path: { accountId: ctx.runtime.bootstrap.owner.id, workspaceId: ctx.runtime.bootstrap.workspaceId },
        dailyMinor: 100,
      };
      const createdRes = await request(ctx.runtime.app, 'POST', '/api/v1/v7/spending/budgets', budgetBody, { cookie: ownerCookie });
      assert.equal(createdRes.status, 201, createdRes.text);
      assert.ok(createdRes.body.budget?.id, 'unified budget has an id');
      const spendingAfter = await request(ctx.runtime.app, 'GET', '/api/v1/v7/spending/budgets', undefined, { cookie: ownerCookie });
      assert.equal(spendingAfter.status, 200, spendingAfter.text);
      assert.equal(spendingAfter.body.budgets.length, 1);

      const afterRes = await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness', undefined, { cookie: ownerCookie });
      assert.equal(afterRes.status, 200, afterRes.text);
      const after = afterRes.body.readiness;
      assertReadinessSelfConsistent(after);
      const budgetAfter = checkById(after, 'SHALL_V7_BUDGET_ENFORCEMENT');
      assert.equal(budgetAfter.status, 'Enabled', 'a real unified budget makes the budget check Enabled');
      assert.equal(budgetAfter.reasonCode, null);
      assert.equal(budgetAfter.evidence.limitSource, 'unified');
      assert.equal(budgetAfter.evidence.limitCount, 1);
      assert.equal(budgetAfter.evidence.gateEnabled, true);
      assert.equal(budgetAfter.effectiveValue, true);
      assert.equal(after.overall.unattended.blockers.some((b) => b.id === 'SHALL_V7_BUDGET_ENFORCEMENT'), false);
      assert.equal(after.unattendedAllowed, true);
      assert.equal(after.overall.status, 'Ready');
      assert.deepEqual(after.checks.filter((c) => c.status !== 'Enabled').map((c) => c.id), [], 'all 12 checks Enabled after unified budget');

      EVIDENCE.observed.f2UnifiedBudget = {
        fixture: 'healthy synthetic host facts + seeded backup + loopback owner; v7UnifiedSpending=true',
        beforeLimit: {
          budgetStatus: budgetBefore.status, reasonCode: budgetBefore.reasonCode,
          evidence: budgetBefore.evidence, unattendedAllowed: before.unattendedAllowed,
          unifiedBudgets: spendingBefore.body.budgets.length,
        },
        ownerUnifiedBudgetCreated: {
          status: createdRes.status, budgetId: createdRes.body.budget.id,
          responseBudget: createdRes.body.budget,
          followUpBudgetCount: spendingAfter.body.budgets.length,
        },
        afterLimit: {
          budgetStatus: budgetAfter.status, reasonCode: budgetAfter.reasonCode,
          evidence: budgetAfter.evidence, unattendedAllowed: after.unattendedAllowed, overallStatus: after.overall.status,
          checks: Object.fromEntries(after.checks.map((c) => [c.id, c.status])),
        },
      };
    } finally {
      await closeRuntime(ctx);
    }
  });
});

// ===========================================================================
// 6. F3 — egress Disabled blocks unattended; enabling via owner-persisted
//    egress state clears the blocker while the check remains required.
// ===========================================================================
test('SW-410 independent F3: egress enforcement Disabled makes unattendedAllowed false (required blocker, not optional); a non-owner cannot enable it; owner-persisted egress makes it Enabled and unattended-ready', { timeout: 180_000 }, async () => {
  const port = await reserveLoopbackPort();
  const callback = `http://127.0.0.1:${port}/api/v1/auth/google/callback`;
  await withLoopbackIdp(callback, async (provider) => {
    const ctx = makeRuntime({
      authTestIdp: provider,
      v7HostResourceFacts: healthyFacts,
      v7HardwareJobs: [], v7HardwareLoadedModels: [],
      v7HardwareEnforcement: true, v7BudgetEnforcement: true, v7WatchdogAdmissionBlock: true,
      autoRunNightShift: true, v7HardwareUnload: true,
      ollamaRuntime: { unloadModel: async () => ({ ok: true }) },
      // v7EgressEnforcement intentionally OFF: egress must still be required.
    });
    try {
      seedBackup(ctx.runtime);
      await linkIdentity(ctx.runtime, { subject: OWNER_USER.sub });
      const otherUserId = createSecondAccount(ctx.runtime);
      await linkIdentity(ctx.runtime, { subject: OTHER_USER.sub, ownerUserId: otherUserId });
      const ownerCookie = await signIn(ctx.runtime.app);
      const otherCookie = await signIn(ctx.runtime.app, { params: { test_user: '1' } });

      // A real budget limit ensures every non-egress check is Enabled, so
      // egress is the sole blocker.
      const limitRes = await request(ctx.runtime.app, 'POST', '/api/v1/v7/budget/limits',
        { scope: 'workspace', scopeId: ctx.runtime.bootstrap.workspaceId, dailyMinor: 100 },
        { cookie: ownerCookie });
      assert.equal(limitRes.status, 201, limitRes.text);

      const beforeRes = await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness', undefined, { cookie: ownerCookie });
      assert.equal(beforeRes.status, 200, beforeRes.text);
      const before = beforeRes.body.readiness;
      assertReadinessSelfConsistent(before);
      const egressBefore = checkById(before, 'SHALL_V7_EGRESS_ENFORCEMENT');
      assert.equal(egressBefore.status, 'Disabled');
      assert.equal(egressBefore.requiredForUnattended, true, 'egress enforcement is REQUIRED for unattended readiness');
      assert.equal(before.policy.requiredForUnattended.includes('SHALL_V7_EGRESS_ENFORCEMENT'), true);
      assert.equal(before.overall.optional.some((c) => c.id === 'SHALL_V7_EGRESS_ENFORCEMENT'), false,
        'egress is no longer an optional check');
      assert.ok(before.overall.unattended.blockers.some((b) => b.id === 'SHALL_V7_EGRESS_ENFORCEMENT'),
        'egress Disabled is listed as a required unattended blocker');
      assert.equal(before.unattendedAllowed, false, 'egress Disabled => unattendedAllowed false');
      assert.equal(before.unattendedReasonCode, 'required_controls_disabled');
      assert.deepEqual(
        before.checks.filter((c) => c.status !== 'Enabled').map((c) => c.id),
        ['SHALL_V7_EGRESS_ENFORCEMENT'],
        'egress is the sole non-Enabled check before it is enabled',
      );

      // Valid non-owner cannot enable egress (403, state unchanged).
      const otherEnable = await request(ctx.runtime.app, 'POST', '/api/v1/v7/egress/policy',
        { localOnly: true }, { cookie: otherCookie });
      assert.equal(otherEnable.status, 403, 'non-owner cannot persist egress state');
      assert.equal(otherEnable.body?.code, 'authz/route-not-wired');
      const stillBlocked = await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness', undefined, { cookie: ownerCookie });
      assert.equal(checkById(stillBlocked.body.readiness, 'SHALL_V7_EGRESS_ENFORCEMENT').status, 'Disabled');
      assert.equal(stillBlocked.body.readiness.unattendedAllowed, false);

      const ownerStatusBefore = await request(ctx.runtime.app, 'GET', '/api/v1/v7/egress/status', undefined, { cookie: ownerCookie });
      assert.equal(ownerStatusBefore.status, 200, ownerStatusBefore.text);
      assert.equal(ownerStatusBefore.body.enabled, false);

      // Owner-persisted egress state is a real activation path (no flag).
      const enableRes = await request(ctx.runtime.app, 'POST', '/api/v1/v7/egress/policy',
        { localOnly: true }, { cookie: ownerCookie });
      assert.equal(enableRes.status, 200, enableRes.text);
      const ownerStatusAfter = await request(ctx.runtime.app, 'GET', '/api/v1/v7/egress/status', undefined, { cookie: ownerCookie });
      assert.equal(ownerStatusAfter.status, 200, ownerStatusAfter.text);
      assert.equal(ownerStatusAfter.body.enabled, true, 'owner-persisted egress state activates enforcement');
      assert.equal(ownerStatusAfter.body.flagEnabled, false, 'no createApp egress flag was used');
      assert.equal(ownerStatusAfter.body.statePresent, true);
      assert.equal(ownerStatusAfter.body.enforcement, 'active');

      const afterRes = await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness', undefined, { cookie: ownerCookie });
      assert.equal(afterRes.status, 200, afterRes.text);
      const after = afterRes.body.readiness;
      assertReadinessSelfConsistent(after);
      const egressAfter = checkById(after, 'SHALL_V7_EGRESS_ENFORCEMENT');
      assert.equal(egressAfter.status, 'Enabled', 'owner-persisted egress makes the check Enabled');
      assert.equal(egressAfter.requiredForUnattended, true, 'egress stays required after being enabled');
      assert.equal(egressAfter.effectiveValue, true);
      assert.equal(egressAfter.reasonCode, null);
      assert.equal(after.policy.requiredForUnattended.includes('SHALL_V7_EGRESS_ENFORCEMENT'), true);
      assert.equal(after.overall.unattended.blockers.some((b) => b.id === 'SHALL_V7_EGRESS_ENFORCEMENT'), false);
      assert.equal(after.overall.optional.some((c) => c.id === 'SHALL_V7_EGRESS_ENFORCEMENT'), false);
      assert.equal(after.unattendedAllowed, true, 'with egress Enabled and every other required check Enabled, unattended is allowed');
      assert.equal(after.overall.status, 'Ready');
      assert.equal(after.inputs.effectiveConfig.values.SHALL_V7_EGRESS_ENFORCEMENT.source, 'runtime');
      assert.match(after.provenance.find((p) => p.id === 'SHALL_V7_EGRESS_ENFORCEMENT').detail,
        /owner-persisted egress state active/i);

      const stateRow = ctx.runtime.db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get('v7.egress.state.v1');
      assert.ok(stateRow?.value_json, 'owner egress state persisted in the temp DB');

      EVIDENCE.observed.f3EgressRequired = {
        fixture: 'healthy synthetic host facts + seeded backup + loopback owner/nonowner + real owner budget limit',
        beforeEnable: {
          egress: {
            status: egressBefore.status, requiredForUnattended: egressBefore.requiredForUnattended,
            effectiveValue: egressBefore.effectiveValue, effectiveSource: egressBefore.effectiveSource,
          },
          unattendedAllowed: before.unattendedAllowed, unattendedReasonCode: before.unattendedReasonCode,
          policyRequiredForUnattended: before.policy.requiredForUnattended,
          optionalIds: before.overall.optional.map((c) => c.id),
          blockers: before.overall.unattended.blockers.map((b) => b.id),
          nonEnabledChecks: before.checks.filter((c) => c.status !== 'Enabled').map((c) => c.id),
        },
        nonOwnerEnableAttempt: { status: otherEnable.status, code: otherEnable.body?.code },
        ownerPersistedEgress: {
          policyPostStatus: enableRes.status,
          status: {
            enabled: ownerStatusAfter.body.enabled, flagEnabled: ownerStatusAfter.body.flagEnabled,
            statePresent: ownerStatusAfter.body.statePresent, enforcement: ownerStatusAfter.body.enforcement,
          },
        },
        afterEnable: {
          egress: {
            status: egressAfter.status, requiredForUnattended: egressAfter.requiredForUnattended,
            effectiveValue: egressAfter.effectiveValue, reasonCode: egressAfter.reasonCode,
          },
          unattendedAllowed: after.unattendedAllowed, overallStatus: after.overall.status,
          effectiveSource: after.inputs.effectiveConfig.values.SHALL_V7_EGRESS_ENFORCEMENT.source,
          provenanceDetail: after.provenance.find((p) => p.id === 'SHALL_V7_EGRESS_ENFORCEMENT').detail,
          blockers: after.overall.unattended.blockers.map((b) => b.id),
        },
      };
    } finally {
      await closeRuntime(ctx);
    }
  });
});

// ===========================================================================
// 7. F4 — SW-409 persisted, bounded, content-free readiness history:
//    checkNumber restores across restart and never resets; the first
//    post-restart snapshot has recheck null; only the history row persists.
//    non-owner 403 GET/POST (never advances history) is unchanged.
// ===========================================================================
test('SW-410 independent F4 (SW-430 refresh): persisted bounded readiness history restores monotonic checkNumber across restart (never resets to 1), the first post-restart recheck diffs only against the post-restart snapshot, and only the content-free history row persists; valid non-owner GET/POST are 403 and never advance history', { timeout: 180_000 }, async () => {
  const port = await reserveLoopbackPort();
  const callback = `http://127.0.0.1:${port}/api/v1/auth/google/callback`;
  await withLoopbackIdp(callback, async (provider) => {
    const ctx1 = makeRuntime({
      authTestIdp: provider,
      v7HostResourceFacts: healthyFacts,
      v7HardwareJobs: [], v7HardwareLoadedModels: [],
    });
    let ctx2 = null;
    try {
      await linkIdentity(ctx1.runtime, { subject: OWNER_USER.sub });
      const otherUserId = createSecondAccount(ctx1.runtime);
      await linkIdentity(ctx1.runtime, { subject: OTHER_USER.sub, ownerUserId: otherUserId });
      const ownerCookie = await signIn(ctx1.runtime.app);
      const otherCookie = await signIn(ctx1.runtime.app, { params: { test_user: '1' } });

      for (const method of ['GET', 'POST']) {
        const path = method === 'GET' ? '/api/v1/v7/readiness' : '/api/v1/v7/readiness/recheck';
        const res = await request(ctx1.runtime.app, method, path);
        assert.equal(res.status, 401, `${method} signed-out is 401`);
        assert.equal(res.body?.code, 'auth/not-signed-in');
      }

      const firstRes = await request(ctx1.runtime.app, 'GET', '/api/v1/v7/readiness', undefined, { cookie: ownerCookie });
      assert.equal(firstRes.status, 200, firstRes.text);
      const first = firstRes.body.readiness;
      assertReadinessSelfConsistent(first);
      assert.equal(first.checkNumber, 1);
      assert.equal(first.recheck, null);
      const firstEvaluatedAt = first.evaluatedAt;

      const recheckRes = await request(ctx1.runtime.app, 'POST', '/api/v1/v7/readiness/recheck', undefined, { cookie: ownerCookie });
      assert.equal(recheckRes.status, 200, recheckRes.text);
      const recheck = recheckRes.body.readiness;
      assertReadinessSelfConsistent(recheck);
      assert.equal(recheck.checkNumber, 2);
      assert.ok(isRecord(recheck.recheck));
      assert.equal(recheck.recheck.previousEvaluatedAt, firstEvaluatedAt);
      assert.equal(recheck.recheck.changed.length + recheck.recheck.unchanged, READINESS_CHECK_IDS.length);

      const thirdRes = await request(ctx1.runtime.app, 'GET', '/api/v1/v7/readiness', undefined, { cookie: ownerCookie });
      assert.equal(thirdRes.status, 200, thirdRes.text);
      assert.equal(thirdRes.body.readiness.checkNumber, 3);
      assert.equal(thirdRes.body.readiness.recheck, null);

      // Valid non-owner session: GET + POST recheck are 403; spoof fields and
      // owner-only mutations do not change state.
      let res = await request(ctx1.runtime.app, 'GET', '/api/v1/v7/readiness', undefined, { cookie: otherCookie });
      assert.equal(res.status, 403, 'non-owner GET readiness is 403');
      assert.equal(res.body?.code, 'authz/route-not-wired');
      res = await request(ctx1.runtime.app, 'POST', '/api/v1/v7/readiness/recheck',
        { ownerId: ctx1.runtime.bootstrap.owner.id, isOwner: true }, { cookie: otherCookie });
      assert.equal(res.status, 403, 'non-owner POST recheck with spoofed owner fields is 403');
      assert.equal(res.body?.code, 'authz/route-not-wired');
      res = await request(ctx1.runtime.app, 'POST', '/api/v1/v7/hardware/profile', { profile: 'eco' }, { cookie: otherCookie });
      assert.equal(res.status, 403, 'non-owner cannot change the persisted hardware profile');
      res = await request(ctx1.runtime.app, 'POST', '/api/v1/v7/egress/policy', { localOnly: true }, { cookie: otherCookie });
      assert.equal(res.status, 403, 'non-owner cannot persist egress state');

      const fourthRes = await request(ctx1.runtime.app, 'GET', '/api/v1/v7/readiness', undefined, { cookie: ownerCookie });
      assert.equal(fourthRes.status, 200, fourthRes.text);
      const fourth = fourthRes.body.readiness;
      assert.equal(fourth.checkNumber, 4, '403 requests never reached the readiness runtime');
      assert.equal(fourth.evaluatedAtMs >= thirdRes.body.readiness.evaluatedAtMs, true);
      const hwOwner = await request(ctx1.runtime.app, 'GET', '/api/v1/v7/hardware', undefined, { cookie: ownerCookie });
      assert.equal(hwOwner.status, 200, hwOwner.text);
      assert.equal(hwOwner.body.hardware.profile.requested, 'balanced', 'rejected non-owner profile change did not persist');

      // F5 still present (unchanged by SW-401): readiness GET persists hardware
      // evaluation state in v7.runtime.state.v1.
      const stateRow = ctx1.runtime.db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get('v7.runtime.state.v1');
      const state = stateRow ? JSON.parse(stateRow.value_json) : null;
      const persistedHardwareEvaluatedAt = state?.hardware?.evaluatedAt ?? null;
      assert.ok(persistedHardwareEvaluatedAt, 'F5 unchanged: GET readiness persists v7.runtime.state.v1 hardware.evaluatedAt');

      const beforeRestart = {
        checkNumber: fourth.checkNumber,
        statusByFlag: { ...fourth.statusByFlag },
        evaluatedAt: fourth.evaluatedAt,
        evaluatedAtMs: fourth.evaluatedAtMs,
      };

      // ---- restart the SAME temp DB/dataDir: SW-409 restores persisted history ----
      await closeRuntime(ctx1, { remove: false });
      ctx2 = makeRuntime({
        authTestIdp: provider,
        v7HostResourceFacts: healthyFacts,
        v7HardwareJobs: [], v7HardwareLoadedModels: [],
      }, { dir: ctx1.dir });

      let restartCookie = ownerCookie;
      let restartedHistoryRes = await request(ctx2.runtime.app, 'GET', '/api/v1/v7/readiness/history', undefined, { cookie: restartCookie });
      let sessionSurvivedRestart = restartedHistoryRes.status === 200;
      if (!sessionSurvivedRestart) {
        restartCookie = await signIn(ctx2.runtime.app);
        restartedHistoryRes = await request(ctx2.runtime.app, 'GET', '/api/v1/v7/readiness/history', undefined, { cookie: restartCookie });
        sessionSurvivedRestart = true;
      }
      assert.equal(restartedHistoryRes.status, 200, restartedHistoryRes.text);
      const restoredHistory = restartedHistoryRes.body.history;
      assert.equal(restoredHistory.corrupt, false);
      assert.equal(restoredHistory.key, 'v7.readiness.history.v1');
      assert.equal(restoredHistory.checkNumber, beforeRestart.checkNumber,
        'SW-409/F4 regression: persisted checkNumber is restored before any new evaluation and never resets');
      assert.equal(restoredHistory.entryCount, 4);
      assert.deepEqual(restoredHistory.entries.map((entry) => entry.checkNumber), [1, 2, 3, 4]);
      assert.deepEqual(restoredHistory.entries.map((entry) => entry.kind), ['check', 'recheck', 'check', 'check']);
      assert.equal(restoredHistory.limit, 50, 'persisted history is bounded to 50 entries');
      assert.equal(restoredHistory.lastRecheck?.checkNumber, 2, 'the last recheck summary survives the restart');

      let restartedRes = await request(ctx2.runtime.app, 'GET', '/api/v1/v7/readiness', undefined, { cookie: restartCookie });
      assert.equal(restartedRes.status, 200, restartedRes.text);
      const restarted = restartedRes.body.readiness;
      assertReadinessSelfConsistent(restarted);
      assert.equal(restarted.checkNumber, beforeRestart.checkNumber + 1,
        'SW-409/F4: checkNumber continues monotonically across restart (4 → 5) and never resets to 1');
      assert.equal(restarted.recheck, null, 'the first snapshot after restart has no previous diff');
      assert.deepEqual(restarted.statusByFlag, beforeRestart.statusByFlag, 'boot flags are re-observed identically after restart');
      assert.ok(Date.parse(restarted.evaluatedAt) >= Date.parse(thirdRes.body.readiness.evaluatedAt),
        'the new snapshot is freshly evaluated after restart, not restored from the old response');

      const postRestartRes = await request(ctx2.runtime.app, 'POST', '/api/v1/v7/readiness/recheck', undefined, { cookie: restartCookie });
      assert.equal(postRestartRes.status, 200, postRestartRes.text);
      const postRestart = postRestartRes.body.readiness;
      assert.equal(postRestart.checkNumber, restarted.checkNumber + 1,
        'SW-409/F4: the post-restart recheck continues the persisted sequence (5 → 6)');
      assert.ok(isRecord(postRestart.recheck));
      assert.equal(postRestart.recheck.previousEvaluatedAt, restarted.evaluatedAt,
        'the post-restart diff compares only with the post-restart snapshot, never the pre-restart one');
      assert.equal(postRestart.recheck.changed.length + postRestart.recheck.unchanged, READINESS_CHECK_IDS.length);

      const readinessTables = ctx2.runtime.db.prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND (lower(name) LIKE '%readiness%' OR lower(name) LIKE '%execution_readiness%')",
      ).all();
      const readinessSettings = ctx2.runtime.db.prepare(
        "SELECT key FROM workforce_settings WHERE lower(key) LIKE '%readiness%' OR value_json LIKE '%shall.executionReadiness%' OR value_json LIKE '%unattendedAllowed%'",
      ).all();
      assert.deepEqual(readinessTables, [], 'no readiness table is persisted');
      assert.deepEqual(readinessSettings.map((row) => row.key), ['v7.readiness.history.v1'],
        'SW-409/F4: only the bounded content-free readiness history row is persisted (no full snapshot)');
      const persistedHistoryRow = ctx2.runtime.db.prepare(
        'SELECT value_json FROM workforce_settings WHERE key = ?',
      ).get('v7.readiness.history.v1');
      assert.ok(persistedHistoryRow?.value_json, 'the persisted readiness history row exists after restart');
      const persistedHistory = JSON.parse(persistedHistoryRow.value_json);
      assert.equal(persistedHistory.schema, 'shall.v7.readinessHistory.state.v1');
      assert.equal(persistedHistory.checkNumber, postRestart.checkNumber, 'persisted sequence equals the post-restart checkNumber');
      assert.equal(persistedHistory.checkNumber >= beforeRestart.checkNumber, true, 'the persisted sequence never went backwards across restart');
      assert.equal(persistedHistory.entries.length <= 50, true, 'persisted history is bounded to 50 entries');
      assert.deepEqual(persistedHistory.entries.map((entry) => entry.checkNumber), [1, 2, 3, 4, 5, 6]);
      const persistedHistoryText = JSON.stringify(persistedHistory);
      assert.equal(persistedHistoryText.includes('shall.executionReadiness'), false, 'no full readiness snapshot is persisted');
      for (const key of ['evidence', 'remedy', 'reason', 'provenance', 'sources', 'inputs', 'checks', 'policy', 'activeLeases', 'backups']) {
        assert.equal(persistedHistoryText.includes(`"${key}"`), false, `persisted history must not contain a ${key} field`);
      }
      const finalHistoryRes = await request(ctx2.runtime.app, 'GET', '/api/v1/v7/readiness/history', undefined, { cookie: restartCookie });
      assert.equal(finalHistoryRes.status, 200, finalHistoryRes.text);
      assert.equal(finalHistoryRes.body.history.checkNumber, postRestart.checkNumber);
      assert.equal(finalHistoryRes.body.history.entryCount, 6);
      assert.equal(finalHistoryRes.body.history.latest.checkNumber, postRestart.checkNumber);

      EVIDENCE.observed.f4HistoryAndAccess = {
        signedOut: { get: 401, post: 401, code: 'auth/not-signed-in' },
        ownerSequence: { firstGet: first.checkNumber, recheck: recheck.checkNumber, get: thirdRes.body.readiness.checkNumber, after403s: fourth.checkNumber },
        recheck: { previousEvaluatedAt: recheck.recheck.previousEvaluatedAt, changed: recheck.recheck.changed.length, unchanged: recheck.recheck.unchanged },
        nonOwner: { get403: 403, postRecheckWithSpoof403: 403, postHardwareProfile403: 403, postEgressPolicy403: 403, code: 'authz/route-not-wired' },
        nonOwnerDidNotAdvanceHistory: fourth.checkNumber === 4,
        hardwareProfileAfterRejectedNonOwner: hwOwner.body.hardware.profile.requested,
        f5HardwareStatePersisted: persistedHardwareEvaluatedAt,
        restart: {
          beforeCheckNumber: beforeRestart.checkNumber,
          restoredHistoryCheckNumber: restoredHistory.checkNumber,
          restoredHistoryEntryCount: restoredHistory.entryCount,
          restoredHistoryKinds: restoredHistory.entries.map((entry) => entry.kind),
          restoredHistoryLastRecheckNumber: restoredHistory.lastRecheck?.checkNumber,
          firstAfterRestartCheckNumber: restarted.checkNumber,
          firstAfterRestartRecheck: restarted.recheck,
          evaluatedAtAfterRestart: restarted.evaluatedAt,
          sessionSurvivedRestart,
          postRestartRecheckCheckNumber: postRestart.checkNumber,
          postRestartRecheckPreviousEvaluatedAt: postRestart.recheck.previousEvaluatedAt,
          readinessTables,
          readinessSettings: readinessSettings.map((row) => row.key),
          persistedHistorySchema: persistedHistory.schema,
          persistedHistoryCheckNumber: persistedHistory.checkNumber,
          persistedHistoryEntryCount: persistedHistory.entries.length,
          persistedHistoryBounded: persistedHistory.entries.length <= 50,
          persistedHistoryContentFree: true,
          persistedStateKeys: ctx2.runtime.db.prepare('SELECT key FROM workforce_settings').all()
            .map((r) => r.key).filter((k) => /readiness|v7\.runtime/i.test(k)),
        },
        residual: 'SW-409/F4: bounded content-free history is persisted in workforce_settings[v7.readiness.history.v1]; checkNumber restores across restart (4 → history 4 → 5 → 6) and never resets. The full previous snapshot is still not persisted, so the first post-restart recheck diffs only against the first post-restart GET snapshot (recheck:null before that GET) — no pre-restart diff synthesis.',
      };
    } finally {
      await closeRuntime(ctx1, { remove: false });
      await closeRuntime(ctx2, { remove: true });
      if (ctx1?.dir) { try { rmSync(ctx1.dir, { recursive: true, force: true }); } catch { /* ignore */ } }
    }
  });
});
