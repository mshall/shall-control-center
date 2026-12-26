// SW-373 / P0-07 / R05 — independent validation of V7 Execution Readiness.
//
// NO source edits: this file asserts only through the real createApp routes,
// a temp SQLite FILE through all migrations, a temp dataDir, a loopback test
// IdP (127.0.0.1 only), the real DurablePromptScheduler, and one tiny
// CPU-bound child (<= 80 ms per run) for the hardware-enforcement probe.
//
// What is REAL here:
//   * default createApp with NO injected host facts: the hardware report must
//     be OS-derived (cpu count/model, total memory, statfs capacity), with
//     availability classified against HARDWARE_METRICS / REQUIRED / OPTIONAL;
//   * owner/non-owner loopback IdP sessions through real GET + POST routes;
//   * the real V7 Controls HTTP environment (/v7/status, /budget, /hardware,
//     /watchdog, /enforcement) and the real Scheduler claim loop;
//   * a tiny real CPU-bound child process (synthetic workload) observed by the
//     real hardware cap gate;
//   * a controlled fs.statfsSync change demonstrating that non-injected host
//     facts are a TTL-live cache (finding F1, fixed by SW-401: refreshed after
//     the 5 s TTL, true observedAt/age, fail-closed on probe failure).
//
// What is FIXTURE / SYNTHETIC (explicitly labelled in the evidence JSON):
//   * the healthy host-facts scenario used to exercise all-Enabled controls;
//   * backup + recovery_tests rows seeded into the temp DB;
//   * the tiny child's busy loop and all prompt text.
//
// FINDINGS (reported in docs/implementation/workstreams/v7-p007-readiness-independent.md;
// SW-401 updates the F1/F2/F3 defect probes to assert the FIXED behaviour):
//   F1 HIGH    FIXED: live 5 s TTL host facts cache; observedAt is the real sample time.
//   F2 MEDIUM  FIXED: a budget gate with zero configured limits is a Disabled blocker.
//   F3 MEDIUM  FIXED: egress enforcement is required for unattended readiness.
//   F4 LOW     FIXED (SW-409): bounded content-free readiness history is
//              persisted in workforce_settings['v7.readiness.history.v1'];
//              checkNumber continues monotonically across a restart. The full
//              previous snapshot is intentionally not persisted (no cross-
//              restart diff synthesis).
//   F5 INFO    GET readiness persists hardware evaluation state (side effect).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { syncBuiltinESMExports, createRequire } from 'node:module';
import os from 'node:os';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer as createNetServer } from 'node:net';
import { createApp } from '../src/app.js';
import { probeHostResourceFacts } from '../src/hostResourceFacts.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import {
  HARDWARE_METRICS, HARDWARE_REQUIRED_METRICS, HARDWARE_OPTIONAL_METRICS,
  HARDWARE_PROFILES, classifyHardwareJob,
} from '../../../packages/shall-product/src/hardwareIntelligence.js';
import { READINESS_FLAG_IDS, READINESS_CHECK_IDS } from '../../../packages/shall-product/src/executionReadiness.js';

// ---- deterministic env ------------------------------------------------------
// Save + remove every ambient SHALL_* switch so the real default-off path is
// what this file validates. Restored once after the whole file.
// Read our opt-in switches BEFORE clearing the ambient SHALL_* env.
const EVIDENCE_OUT = process.env.SHALL_V7_P007_READINESS_INDEPENDENT_EVIDENCE || '';
const RUN_UI = process.env.SHALL_V7_P007_READINESS_INDEPENDENT_UI === '1';
const savedShallEnv = new Map(Object.keys(process.env).filter((k) => k.startsWith('SHALL_')).map((k) => [k, process.env[k]]));
for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];

// ---- evidence out (only written when the env path is set) -------------------
const EVIDENCE = {
  schema: 'shall.v7.p007ReadinessIndependentValidation.v1',
  kind: 'v7-p007-readiness-independent-validation',
  task: 'SW-373/P0-07/R05',
  branch: 'swarm/v7-p007-readiness-hardware-validation',
  baseCommit: '75e041b24ceb9a966d3b00b3a11ae7a3530adbfd',
  worktree: '.worktrees/worker-373-readiness-validation',
  generatedAt: null,
  node: process.version,
  platform: `${process.platform} ${process.arch}`,
  release: os.release(),
  observed: {},
  ui: null,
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
const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
const isRecord = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const iso = (ms) => new Date(ms).toISOString();

async function waitFor(check, { timeoutMs = 10_000, intervalMs = 15, label = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    try { last = await check(); if (last) return last; } catch (error) { last = error; }
    await sleep(intervalMs);
  }
  throw new Error(`timed out waiting for ${label} (last=${last instanceof Error ? last.message : JSON.stringify(last)})`);
}

function makeRuntime(options = {}, { dir = null } = {}) {
  const base = dir ?? mkdtempSync(join(tmpdir(), 'shall-w373-readiness-'));
  const dataDir = join(base, 'data');
  mkdirSync(dataDir, { recursive: true });
  const dbPath = join(base, 'readiness.sqlite');
  const runtime = createApp({ localAIAdmissionMode: 'off', /* W876: this suite drives a stubbed worker / non-local gates; local-AI admission out of scope */
    dbPath,
    dataDir,
    autoStartScheduler: false,
    v7WatchdogTickMs: 0,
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

// Independent consistency assertions over a real readiness snapshot. These do
// not trust any single field: every derived overall value is recomputed from
// checks[].requiredForUnattended + checks[].status.
function assertReadinessConsistent(readiness) {
  assert.equal(readiness.schema, 'shall.executionReadiness.snapshot.v1');
  assert.equal(readiness.viewSchema, 'shall.v7ExecutionReadiness.view.v1');
  assert.equal(readiness.adapterSchema, 'shall.v7ExecutionReadiness.runtime.v1');
  assert.deepEqual(readiness.checks.map((c) => c.id), [...READINESS_CHECK_IDS]);
  const statuses = new Set(['Enabled', 'Disabled', 'Unknown', 'Degraded', 'Blocked']);
  for (const check of readiness.checks) {
    assert.ok(statuses.has(check.status), `${check.id} status ${check.status}`);
    assert.equal(typeof check.requiredForUnattended, 'boolean', `${check.id} requiredForUnattended`);
    assert.equal(check.effective, check.status === 'Enabled', `${check.id} effective`);
    assert.equal(check.remedy === null, check.status === 'Enabled', `${check.id} has a single remedy iff not Enabled`);
    if (check.kind === 'flag') {
      if (check.status === 'Enabled' || check.status === 'Disabled') {
        assert.equal(typeof check.effectiveValue, 'boolean', `${check.id} boolean effectiveValue`);
        assert.equal(check.effectiveValue, check.status === 'Enabled', `${check.id} derived effective`);
      } else {
        assert.equal(check.effectiveValue, null, `${check.id} unknown flag has null effectiveValue`);
      }
    }
  }
  const required = readiness.checks.filter((c) => c.requiredForUnattended);
  const optional = readiness.checks.filter((c) => !c.requiredForUnattended);
  const notEnabled = required.filter((c) => c.status !== 'Enabled');
  assert.equal(readiness.unattendedAllowed, notEnabled.length === 0);
  assert.equal(readiness.supervisedReady, required.every((c) => c.status !== 'Blocked'));
  assert.equal(readiness.overall.unattended.allowed, readiness.unattendedAllowed);
  assert.equal(readiness.overall.unattended.reasonCode, readiness.unattendedReasonCode);
  assert.equal(readiness.overall.status, readiness.overall.unattended.status);
  assert.deepEqual(
    readiness.overall.unattended.blockers.map((b) => b.id),
    notEnabled.map((c) => c.id),
    'blockers list every not-Enabled required check (no more, no less)',
  );
  const idsFor = (status) => notEnabled.filter((c) => c.status === status).map((c) => c.id);
  for (const status of ['Unknown', 'Blocked', 'Disabled', 'Degraded']) {
    assert.deepEqual([...readiness.overall.unattended[status.toLowerCase()]].sort(), idsFor(status).sort(), `overall.unattended.${status}`);
  }
  assert.deepEqual(readiness.overall.optional.map((c) => c.id), optional.map((c) => c.id));
  assert.deepEqual(Object.keys(readiness.statusByFlag), [...READINESS_FLAG_IDS]);
  for (const id of READINESS_FLAG_IDS) assert.equal(readiness.statusByFlag[id], checkById(readiness, id).status);
  assert.deepEqual(Object.keys(readiness.policy), ['requiredForUnattended', 'maxObservationAgeMs', 'maxConfigAgeMs', 'futureSkewMs', 'maxBackupAgeMs', 'maxVerifiedRestoreAgeMs', 'memoryFreeCautionPercent', 'memoryFreeCriticalPercent', 'diskMinFreePercent', 'diskWarnFreePercent']);
  // effective config: all six flags observed, all with a timestamp
  const values = readiness.inputs?.effectiveConfig?.values;
  assert.ok(isRecord(values), 'effectiveConfig.values is present');
  for (const id of READINESS_FLAG_IDS) {
    assert.equal(Object.prototype.hasOwnProperty.call(values, id), true, `effectiveConfig.values.${id}`);
    assert.equal(typeof values[id].value, 'boolean');
    assert.equal(typeof values[id].source, 'string');
    assert.match(values[id].observedAt, /Z$/);
  }
  assert.equal(readiness.provenance.length, READINESS_FLAG_IDS.length);
  assert.deepEqual(readiness.provenance.map((p) => p.id).sort(), [...READINESS_FLAG_IDS].sort());
  for (const p of readiness.provenance) {
    assert.equal(typeof p.effectiveValue, 'boolean');
    assert.equal(typeof p.source, 'string');
    assert.match(p.observedAt, /Z$/);
    assert.match(p.capturedAt, /Z$/);
  }
  assert.ok(Number.isFinite(readiness.evidenceValidUntilMs));
  assert.ok(readiness.evidenceValidUntilMs > readiness.evaluatedAtMs);
  assert.equal(typeof readiness.needsRecheck, 'boolean');
  assert.equal(typeof readiness.checkNumber, 'number');
}

// ---- loopback IdP helpers (real provider, real session cookies) -------------
const IDP = Object.freeze({
  clientId: '1234567890-w373independent.apps.googleusercontent.com',
  clientSecret: 'w373-independent-test-only-client-secret',
  issuer: 'https://accounts.google.com',
});
const OWNER_USER = Object.freeze({
  sub: 'google-sub-w373-owner', email: 'w373-owner@example.invalid', email_verified: true,
  name: 'SW-373 Independent Owner', picture: 'https://example.invalid/w373-owner.png',
});
const OTHER_USER = Object.freeze({
  sub: 'google-sub-w373-other', email: 'w373-other@example.invalid', email_verified: true,
  name: 'SW-373 Independent Other', picture: 'https://example.invalid/w373-other.png',
});
const IDP_CALLBACK = 'http://127.0.0.1:43173/api/v1/auth/google/callback';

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
      SHALL_OWNER_EMAIL: 'w373-owner@shall.test',
      SHALL_OWNER_NAME: 'SW-373 Independent Owner',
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
      verifiedAt: new Date().toISOString(), method: 'w373-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({ ownerUserId, issuer: IDP.issuer, subject, idempotencyKey: `w373-link-${subject}` });
  return service.completeLink({ claimId: claim.id, proofToken: proof.token, confirmation: { type: 'w373-test-verified-identity' } });
}

function createSecondAccount(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const orgId = 'o_w373_second';
  const userId = 'u_w373_second_owner';
  const workspaceId = 'w_w373_second';
  const projectId = 'p_w373_second';
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)').run(orgId, owner.tenant_id, 'W373 Second Org');
  runtime.db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
    .run(userId, owner.tenant_id, 'w373-other@example.invalid', 'W373 Second Owner', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)').run(orgId, userId, 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)').run(workspaceId, orgId, 'W373 Second Workspace');
  runtime.db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
    .run(projectId, workspaceId, 'W373 Second Project', 'greenfield', 'active');
  return userId;
}

// Healthy deterministic facts ONLY for the all-Enabled controls experiment.
// Clearly a fixture: every value is synthetic and labelled in the evidence.
const HEALTHY_HOST_FACTS = Object.freeze({
  cpuCount: 8, loadAverage1m: 1.2,
  totalMemoryBytes: 32 * 1024 ** 3, availableMemoryBytes: 20 * 1024 ** 3,
  memoryPressure: { level: 'normal' }, swapUsedBytes: 0, swapTotalBytes: 2 * 1024 ** 3,
  thermal: 'nominal', diskFreeBytes: 200 * 1024 ** 3, diskTotalBytes: 500 * 1024 ** 3,
  power: { onAc: true, lowPowerMode: false }, battery: { present: false },
});
const healthyFacts = () => JSON.parse(JSON.stringify(HEALTHY_HOST_FACTS));

function seedBackup(runtime, { ok = true, synthetic = false } = {}) {
  const now = Date.now();
  const ts = iso(now);
  runtime.db.prepare('INSERT INTO backups (id, ts, destination, manifest_json, integrity_hash, status) VALUES (?,?,?,?,?,?)')
    .run('bk_w373_independent', ts, 'fixture://w373-independent-backup', '{"fixture":true}', 'sha256:w373-independent', 'completed');
  runtime.db.prepare('INSERT INTO recovery_tests (id, backup_id, started_at, finished_at, result_json) VALUES (?,?,?,?,?)')
    .run('rt_w373_independent', 'bk_w373_independent', iso(now - 2500), ts,
      JSON.stringify({ ok, synthetic, method: 'w373-independent-fixture-restore' }));
}

// Tiny real CPU-bound child; no shell, fixed argv, hard timeout. 60 ms of one
// core is deliberately tiny so the validation does not drain the battery.
const CPU_CHILD_MS = 60;
const CPU_CHILD_SCRIPT = [
  'const budgetMs = Number(process.argv[1]);',
  'const end = process.hrtime.bigint() + BigInt(budgetMs) * 1000000n;',
  'let ticks = 0;',
  'while (process.hrtime.bigint() < end) { ticks += 1; if ((ticks & 65535) === 0) ticks += 0; }',
  'const cpu = process.cpuUsage();',
  'process.stdout.write(JSON.stringify({ ticks, userUs: cpu.user, systemUs: cpu.system }));',
].join(' ');

function runCpuChild(ms = CPU_CHILD_MS) {
  return new Promise((resolveChild, rejectChild) => {
    const startedAt = Date.now();
    const child = spawn(process.execPath, ['-e', CPU_CHILD_SCRIPT, String(ms)], {
      stdio: ['ignore', 'pipe', 'pipe'], shell: false,
    });
    let stdout = ''; let stderr = '';
    const killer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* ignore */ } }, 3000);
    killer.unref?.();
    child.stdout.on('data', (d) => { stdout += String(d); });
    child.stderr.on('data', (d) => { stderr += String(d); });
    child.on('error', (error) => { clearTimeout(killer); rejectChild(error); });
    child.on('close', (code, signal) => {
      clearTimeout(killer);
      if (code !== 0) { rejectChild(new Error(`cpu child exit=${code} signal=${signal} stderr=${stderr.slice(0, 300)}`)); return; }
      let parsed = null;
      try { parsed = JSON.parse(stdout); } catch { /* handled below */ }
      if (!parsed) { rejectChild(new Error(`cpu child returned non-JSON: ${stdout.slice(0, 200)}`)); return; }
      resolveChild({ pid: child.pid, code, signal, startedAt, durationMs: Date.now() - startedAt, ...parsed });
    });
  });
}

async function reserveLoopbackPort() {
  const probe = createNetServer();
  await new Promise((resolveListen, rejectListen) => { probe.once('error', rejectListen); probe.listen(0, '127.0.0.1', resolveListen); });
  const { port } = probe.address();
  await new Promise((resolveClose) => probe.close(resolveClose));
  return port;
}

// ===========================================================================
// 1. REAL-HOST baseline — no injected facts: OS-derived report, classification,
//    fail-closed defaults, recheck shape, no fabricated readiness.
// ===========================================================================
test('SW-373 independent: default createApp on real OS host facts — no fabricated facts, classified availability, fail-closed readiness', { timeout: 120_000, skip: process.platform !== 'darwin' && 'macOS-only real host-facts probe; Linux CI uses synthetic fixtures' }, async () => {
  const ctx = makeRuntime();
  try {
    const bootStateRow = ctx.runtime.db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get('v7.runtime.state.v1');
    const bootStateJson = bootStateRow?.value_json ?? null;
    const bootState = bootStateJson ? JSON.parse(bootStateJson) : null;
    const beforeMs = Date.now();
    const hwRes = await request(ctx.runtime.app, 'GET', '/api/v1/v7/hardware');
    assert.equal(hwRes.status, 200, hwRes.text);
    const report = hwRes.body.hardware;
    assert.equal(report.format, 'shall-hardware-intelligence-report');
    assert.equal(typeof report.factsComplete, 'boolean');
    assert.ok(Date.parse(report.evaluatedAt) >= beforeMs - 5, 'evaluatedAt is from this read, not a hardcoded value');
    assert.ok(Date.parse(report.evaluatedAt) <= Date.now() + 1000);

    // --- independent OS facts: the report must not be a fabricated fixture ---
    const cpus = os.cpus();
    const stat = fs.statfsSync(process.cwd());
    assert.equal(report.host.cpu.cores, cpus.length, 'cores equals os.cpus().length (hw.ncpu)');
    assert.equal(report.host.memory.totalBytes, os.totalmem(), 'total memory equals os.totalmem()');
    if (cpus[0]?.model) assert.equal(report.host.identity.cpuModel, cpus[0].model, 'cpu model is the real os.cpus()[0].model');
    assert.equal(report.host.disk.totalBytes, stat.blocks * stat.bsize, 'disk total equals statfs blocks*bsize');
    assert.ok(report.host.disk.freeBytes > 0 && report.host.disk.freeBytes <= report.host.disk.totalBytes);
    assert.ok(Math.abs(report.host.disk.freeBytes - stat.bavail * stat.bsize) < Math.max(4 * 1024 ** 3, report.host.disk.totalBytes * 0.02),
      'disk free is close to an immediately-taken statfs reading');
    assert.equal(report.profile.effective, 'balanced');
    assert.equal(report.policy.advisoryOnly, true, 'the hardware evaluator itself is advisory; enforcement is a separate opt-in');
    assert.ok(Number.isInteger(report.limits.maxConcurrency));
    assert.ok(report.limits.maxConcurrency >= 0 && report.limits.maxConcurrency <= HARDWARE_PROFILES.balanced.maxConcurrency);

    // --- capability classification is derived, not arbitrary ---
    assert.deepEqual(Object.keys(report.availability).sort(), [...HARDWARE_METRICS].sort());
    for (const metric of HARDWARE_METRICS) {
      assert.ok(['available', 'unavailable', 'unknown'].includes(report.availability[metric]), `${metric} availability classification`);
    }
    const unavailable = HARDWARE_METRICS.filter((m) => report.availability[m] === 'unavailable');
    const unknown = HARDWARE_METRICS.filter((m) => report.availability[m] === 'unknown');
    const missingRequired = HARDWARE_REQUIRED_METRICS.filter((m) => report.availability[m] !== 'available');
    assert.deepEqual(report.unavailableMetrics, unavailable);
    assert.deepEqual(report.unknownMetrics, unknown);
    assert.deepEqual(report.missingRequiredMetrics, missingRequired);
    assert.equal(report.factsComplete, missingRequired.length === 0);
    assert.equal(report.failSafe.active, !report.factsComplete);
    assert.deepEqual(report.failSafe.reasonCodes, report.failSafe.active ? ['facts-incomplete'] : []);
    // Optional metrics may be unavailable without failing completeness; required metrics may not.
    for (const optionalMetric of HARDWARE_OPTIONAL_METRICS) {
      if (report.availability[optionalMetric] !== 'available') assert.equal(report.missingRequiredMetrics.includes(optionalMetric), false);
    }

    // Pure job classification (capability classification of the actual workload kind).
    const testJob = classifyHardwareJob({ id: 'w373-cpu-probe', kind: 'test', state: 'running' }, { profile: 'balanced' });
    assert.equal(testJob.heavy, false); assert.equal(testJob.large, false); assert.equal(testJob.diskHeavy, false);
    assert.equal(testJob.estimateSource, 'kind-default');
    const buildJob = classifyHardwareJob({ id: 'w373-build-probe', kind: 'build', state: 'queued' }, { profile: 'balanced' });
    assert.equal(buildJob.heavy, true); assert.equal(buildJob.diskHeavy, true); assert.equal(buildJob.large, false);

    // --- readiness built from that real report ---
    const rdRes = await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness');
    assert.equal(rdRes.status, 200, rdRes.text);
    const rd = rdRes.body.readiness;
    assertReadinessConsistent(rd);
    assert.equal(rd.checkNumber, 1);
    assert.equal(rd.recheck, null);
    assert.equal(rd.unattendedAllowed, false, 'default controls OFF must never be unattended-ready');
    assert.equal(rd.unattendedReasonCode, 'required_controls_blocked', 'auth-unconfigured identity is Blocked (higher priority than disabled flags)');
    assert.equal(checkById(rd, 'identity').status, 'Blocked');
    assert.equal(checkById(rd, 'identity').reasonCode, 'identity_not_configured');
    for (const id of ['SHALL_V7_HARDWARE_ENFORCEMENT', 'SHALL_V7_BUDGET_ENFORCEMENT', 'SHALL_V7_WATCHDOG_ADMISSION_BLOCK']) {
      const c = checkById(rd, id);
      assert.equal(c.status, 'Disabled', id);
      assert.equal(c.effectiveValue, false, id);
      assert.equal(c.effectiveSource, 'runtime', `${id} default is a runtime-observed false, not code-default`);
      assert.ok(c.remedy && typeof c.remedy.action === 'string' && c.remedy.action.length > 0, `${id} carries one remedy`);
      assert.equal(c.requiredForUnattended, true);
    }
    for (const id of ['SHALL_NIGHT_SHIFT_EXECUTOR', 'SHALL_V7_HARDWARE_UNLOAD']) {
      const c = checkById(rd, id);
      assert.equal(c.status, 'Disabled', id);
      assert.equal(c.requiredForUnattended, false, `${id} is optional by default policy`);
    }
    // F3 fixed (SW-401): this runtime can egress, so egress enforcement is
    // required for unattended readiness (no longer optional); it is still
    // Disabled here because the flag is off.
    {
      const c = checkById(rd, 'SHALL_V7_EGRESS_ENFORCEMENT');
      assert.equal(c.status, 'Disabled');
      assert.equal(c.requiredForUnattended, true, 'egress enforcement is required for unattended readiness');
      assert.equal(rd.policy.requiredForUnattended.includes('SHALL_V7_EGRESS_ENFORCEMENT'), true);
    }
    // hostPressure evidence mirrors the same hardware report exactly — no separate invented numbers.
    const host = checkById(rd, 'hostPressure');
    assert.equal(host.evidence.thermal, report.host.thermal);
    assert.equal(host.evidence.memoryFreePercent, report.host.memory.freePercent);
    assert.equal(host.evidence.memoryPressure, report.host.memory.pressure);
    assert.equal(host.evidence.diskFreeBytes, report.host.disk.freeBytes);
    assert.equal(host.evidence.diskTotalBytes, report.host.disk.totalBytes);
    assert.equal(host.evidence.diskReserveBytes, report.host.disk.reserveBytes);
    assert.equal(host.evidence.maxConcurrency, report.limits.maxConcurrency);
    assert.equal(host.evidence.failSafeActive, report.failSafe.active);
    assert.equal(rd.inputs.observations.host.factsComplete, report.factsComplete);
    assert.equal(rd.inputs.observations.host.failSafeActive, report.failSafe.active);
    assert.deepEqual(host.evidence.missingMetrics, report.missingRequiredMetrics);
    assert.deepEqual(rd.inputs.observations.host.missingMetrics, report.missingRequiredMetrics);
    // F1 fixed (SW-401): observedAt is the real host-facts sample time, not the
    // readiness read clock; ageMs is the true age derived from those timestamps.
    assert.equal(report.hostFacts.fresh, true, 'the hardware report exposes a fresh host-facts snapshot');
    assert.equal(typeof report.hostObservedAt, 'string');
    assert.equal(report.hostObservedAt, report.hostFacts.observedAt);
    assert.equal((rd.sources ?? []).find((s) => s.id === 'host').observedAt, host.evidence.observedAt,
      'the host readiness source carries the real sample time of the host facts');
    assert.equal(host.evidence.ageMs, Math.max(0, Date.parse(rd.evaluatedAt) - Date.parse(host.evidence.observedAt)), 'ageMs is the true sample age');
    if (!report.factsComplete || report.failSafe.active) assert.notEqual(host.status, 'Enabled', 'incomplete/fail-safe facts are never Enabled');

    // No backup or verified restore was seeded: must be Degraded with a remedy, never Enabled/null-faked.
    const backup = checkById(rd, 'backup');
    assert.equal(backup.evidence.lastBackupAt, null);
    assert.equal(backup.evidence.lastVerifiedRestoreAt, null);
    assert.equal(backup.evidence.verifiedRestoreOk, null);
    assert.notEqual(backup.status, 'Enabled');
    assert.ok(backup.remedy);

    // recheck evaluation on the same in-memory instance: one previous slot.
    const rcRes = await request(ctx.runtime.app, 'POST', '/api/v1/v7/readiness/recheck');
    assert.equal(rcRes.status, 200, rcRes.text);
    const rc = rcRes.body.readiness;
    assertReadinessConsistent(rc);
    assert.equal(rc.checkNumber, 2);
    assert.ok(isRecord(rc.recheck), 'POST recheck returns the pure recheck diff');
    assert.equal(rc.recheck.previousEvaluatedAt, rd.evaluatedAt);
    assert.equal(Date.parse(rc.recheck.checkedAt), rc.evaluatedAtMs);
    assert.equal(rc.recheck.changed.length + rc.recheck.unchanged, READINESS_CHECK_IDS.length);
    for (const change of rc.recheck.changed) {
      assert.ok(READINESS_CHECK_IDS.includes(change.id));
      assert.ok(isRecord(change.from) && isRecord(change.to), 'changed entries carry from/to status');
    }
    assert.equal(rc.recheck.previousUnattendedAllowed, rd.unattendedAllowed);
    assert.equal(rc.recheck.becameUnattendedAllowed, rc.unattendedAllowed && !rd.unattendedAllowed);
    assert.equal(rc.recheck.lostUnattendedAllowed, !rc.unattendedAllowed && rd.unattendedAllowed);
    // A plain GET after a recheck is a fresh evaluation again with no diff.
    const rd2Res = await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness');
    assert.equal(rd2Res.status, 200);
    const rd2 = rd2Res.body.readiness;
    assert.equal(rd2.checkNumber, 3);
    assert.equal(rd2.recheck, null);

    // Read-only readiness evaluation persists hardware hysteresis state as a
    // side effect of evaluateHardware() (observation, not a source edit).
    const stateRow = ctx.runtime.db.prepare('SELECT key, value_json FROM workforce_settings WHERE key = ?').get('v7.runtime.state.v1');
    assert.ok(stateRow, 'v7.runtime.state.v1 exists');
    const stateAfterReads = JSON.parse(stateRow.value_json);
    assert.notEqual(stateRow.value_json, bootStateJson, 'read-only hardware/readiness reads updated the persisted hardware evaluation state');
    assert.equal(typeof stateAfterReads.hardware?.evaluatedAt, 'string', 'readiness evaluation persisted hardware.evaluatedAt');

    EVIDENCE.observed.realHostBaseline = {
      source: 'live OS (no v7HostResourceFacts override)',
      hardware: {
        evaluatedAt: report.evaluatedAt, profile: report.profile.effective, factsComplete: report.factsComplete,
        failSafe: report.failSafe.active, limits: report.limits, pressureLevel: report.pressureLevel,
        explanationCodes: (report.explanations ?? []).map((e) => e.code),
        host: {
          cpu: report.host.cpu, memory: report.host.memory, thermal: report.host.thermal, disk: report.host.disk,
          power: report.host.power, battery: report.host.battery, identity: report.host.identity,
        },
        availability: report.availability, unavailableMetrics: report.unavailableMetrics,
        unknownMetrics: report.unknownMetrics, missingRequiredMetrics: report.missingRequiredMetrics,
        policy: { advisoryOnly: report.policy.advisoryOnly },
      },
      independentOs: {
        cpuCount: cpus.length, cpuModel: cpus[0]?.model ?? null,
        totalmem: os.totalmem(), loadavg: os.loadavg(),
        diskTotalBytes: stat.blocks * stat.bsize, diskFreeBytes: stat.bavail * stat.bsize,
      },
      readiness: {
        evaluatedAt: rd.evaluatedAt, unattendedAllowed: rd.unattendedAllowed,
        unattendedReasonCode: rd.unattendedReasonCode, supervisedReady: rd.supervisedReady,
        statusByFlag: rd.statusByFlag,
        checks: Object.fromEntries(rd.checks.map((c) => [c.id, { status: c.status, reasonCode: c.reasonCode, requiredForUnattended: c.requiredForUnattended }])),
        hostPressureEvidence: host.evidence,
        recheck: { checkNumber: rc.checkNumber, changed: rc.recheck.changed.map((c) => c.id), unchanged: rc.recheck.unchanged },
        persistedRuntimeStateKey: Boolean(stateRow),
        stateAtBoot: { present: Boolean(bootStateRow), hardwareEvaluatedAt: bootState?.hardware?.evaluatedAt ?? null },
        stateAfterReads: { changed: stateRow.value_json !== bootStateJson, hardwareEvaluatedAt: stateAfterReads.hardware?.evaluatedAt ?? null },
      },
    };
  } finally { await closeRuntime(ctx); }
});

// ===========================================================================
// 6. FINDING F1 (fixed SW-401) — non-injected host facts are a TTL (5 s) live
//    cache read on every evaluateHardware() call. Only node:fs.statfsSync is
//    controlled (one OS boundary) to change the available/total disk bytes
//    between reads; everything else stays real. An injected v7Now clock makes
//    the TTL boundary and the true sample age deterministic.
// ===========================================================================
test('SW-373 independent finding F1 (fixed SW-401): live host facts refresh after the 5 s TTL; observedAt is the real sample time, not the read clock; probe failure fails closed', { timeout: 120_000, skip: process.platform !== 'darwin' && 'macOS-only real host-facts probe; Linux CI uses synthetic fixtures' }, async () => {
  const originalStatfs = fs.statfsSync;
  const bootBlocks = 800_000_000; const bootAvail = 400_000_000;
  const changedBlocks = 900_000_000; const changedAvail = 100_000_000;
  const lateBlocks = 950_000_000; const lateAvail = 90_000_000;
  let blocks = bootBlocks; let avail = bootAvail;
  const clock = { now: Date.now() };
  fs.statfsSync = () => ({ bsize: 4096, blocks, bavail: avail, bfree: avail, files: 0, ffree: 0, type: 1 });
  syncBuiltinESMExports();
  let ctx = null;
  try {
    ctx = makeRuntime({ v7Now: () => clock.now }); // NO v7HostResourceFacts -> the app's real-host path
    const first = await request(ctx.runtime.app, 'GET', '/api/v1/v7/hardware');
    assert.equal(first.status, 200);
    const bootFree = first.body.hardware.host.disk.freeBytes;
    const bootTotal = first.body.hardware.host.disk.totalBytes;
    assert.equal(bootFree, bootAvail * 4096);
    assert.equal(bootTotal, bootBlocks * 4096);
    assert.equal(first.body.hardware.hostObservedAt, iso(clock.now), 'hostObservedAt is the real boot sample time');
    assert.equal(first.body.hardware.hostFacts.fresh, true);

    // Change the underlying OS answer after the app has booted.
    blocks = changedBlocks; avail = changedAvail;
    const freshProbe = probeHostResourceFacts({ diskPath: process.cwd() });
    assert.equal(freshProbe.diskFreeBytes, changedAvail * 4096, 'a fresh probe sees the new OS value');
    assert.equal(freshProbe.diskTotalBytes, changedBlocks * 4096);

    // At the 5 s TTL boundary the NEXT hardware read re-samples (no restart).
    clock.now += 5000;
    const second = await request(ctx.runtime.app, 'GET', '/api/v1/v7/hardware');
    assert.equal(second.status, 200);
    assert.equal(second.body.hardware.host.disk.freeBytes, changedAvail * 4096, 'after the TTL the hardware report re-samples the changed OS disk facts');
    assert.equal(second.body.hardware.host.disk.totalBytes, changedBlocks * 4096);
    assert.equal(second.body.hardware.hostObservedAt, iso(clock.now), 'hostObservedAt is the new real sample timestamp');
    assert.equal(second.body.hardware.hostFacts.fresh, true, 'the refreshed snapshot is fresh');
    assert.equal(second.body.hardware.hostFacts.ageMs, 0);

    // Before the next TTL expiry the cached snapshot is still used, and the
    // observation carries its ORIGINAL sample time and true (non-zero) age —
    // never the readiness read clock.
    clock.now += 1200;
    const rdRes = await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness');
    assert.equal(rdRes.status, 200);
    const rd = rdRes.body.readiness;
    const host = checkById(rd, 'hostPressure');
    assert.equal(host.evidence.diskFreeBytes, changedAvail * 4096, 'readiness uses the refreshed host facts');
    assert.equal(host.evidence.diskTotalBytes, changedBlocks * 4096);
    assert.equal(host.evidence.observedAt, second.body.hardware.hostObservedAt, 'readiness observedAt is the actual sample time');
    assert.notEqual(host.evidence.observedAt, rd.evaluatedAt, 'readiness no longer overwrites observedAt with its read clock');
    assert.equal(host.evidence.ageMs, 1200, 'ageMs is the true age of the cached sample');
    assert.equal(host.evidence.stale, false);
    assert.equal(host.evidence.future, false);
    const sourcesHost = (rd.sources ?? []).find((s) => s.id === 'host');
    assert.ok(sourcesHost, 'host source recorded');
    assert.equal(sourcesHost.observedAt, host.evidence.observedAt);
    assert.match(sourcesHost.basis, /live host-facts cache/);

    // Another OS change is picked up after the next TTL expiry.
    blocks = lateBlocks; avail = lateAvail;
    clock.now += 4000; // 5200 ms since the cached sample
    const thirdRd = (await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness')).body.readiness;
    const thirdHost = checkById(thirdRd, 'hostPressure');
    assert.equal(thirdHost.evidence.diskFreeBytes, lateAvail * 4096, 'the next expired read re-samples the changed OS disk facts');
    assert.equal(thirdHost.evidence.diskTotalBytes, lateBlocks * 4096);
    assert.equal(thirdHost.evidence.observedAt, iso(clock.now));
    assert.equal(thirdHost.evidence.ageMs, 0);

    // A probe failure (statfs throws) leaves disk telemetry missing: the
    // hardware report is fail-safe and hostPressure is NOT Enabled (fail closed).
    fs.statfsSync = () => { throw Object.assign(new Error('simulated EIO statfs failure'), { code: 'EIO' }); };
    syncBuiltinESMExports();
    clock.now += 5000;
    const failHw = await request(ctx.runtime.app, 'GET', '/api/v1/v7/hardware');
    assert.equal(failHw.status, 200);
    assert.equal(failHw.body.hardware.factsComplete, false, 'missing disk telemetry makes the facts incomplete');
    assert.equal(failHw.body.hardware.failSafe.active, true, 'the report is fail-safe, never fresh-and-healthy');
    const failRd = (await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness')).body.readiness;
    const failHost = checkById(failRd, 'hostPressure');
    assert.notEqual(failHost.status, 'Enabled', 'probe failure must fail closed');
    assert.equal(failHost.status, 'Unknown');
    assert.equal(failHost.reasonCode, 'host_telemetry_incomplete');
    assert.ok(failHost.remedy && failHost.remedy.action, 'the failed host check carries a remedy');

    // Recovery: a later successful sample reflects the current OS facts again.
    fs.statfsSync = () => ({ bsize: 4096, blocks, bavail: avail, bfree: avail, files: 0, ffree: 0, type: 1 });
    syncBuiltinESMExports();
    blocks = changedBlocks; avail = changedAvail;
    clock.now += 5000;
    const recovered = (await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness')).body.readiness;
    const recoveredHost = checkById(recovered, 'hostPressure');
    assert.equal(recoveredHost.evidence.diskFreeBytes, changedAvail * 4096, 'a later successful probe recovers with fresh facts');
    assert.equal(recoveredHost.evidence.observedAt, iso(clock.now));
    assert.equal(recoveredHost.evidence.ageMs, 0);

    EVIDENCE.observed.findingF1FixedLiveHostFacts = {
      boundaryControlled: 'node:fs.statfsSync only (all other host facts remain live OS values); v7Now injected for deterministic TTL',
      boundary: 'createLiveHostFactsCache TTL 5000 ms wired per evaluateHardware() read (was: boot-time IIFE snapshot)',
      bootDiskFreeBytes: bootFree, bootDiskTotalBytes: bootTotal,
      changedOsDiskFreeBytes: changedAvail * 4096, changedOsDiskTotalBytes: changedBlocks * 4096,
      freshProbeAfterChange: { diskFreeBytes: freshProbe.diskFreeBytes, diskTotalBytes: freshProbe.diskTotalBytes },
      hardwareAfterChangeAndTtl: {
        diskFreeBytes: second.body.hardware.host.disk.freeBytes,
        diskTotalBytes: second.body.hardware.host.disk.totalBytes,
        evaluatedAt: second.body.hardware.evaluatedAt,
        hostObservedAt: second.body.hardware.hostObservedAt,
        hostFacts: second.body.hardware.hostFacts,
      },
      readinessBeforeTtlExpiry: {
        status: host.status, observedAt: host.evidence.observedAt, evaluatedAt: rd.evaluatedAt,
        ageMs: host.evidence.ageMs, stale: host.evidence.stale, future: host.evidence.future,
        diskFreeBytes: host.evidence.diskFreeBytes, diskTotalBytes: host.evidence.diskTotalBytes,
        sourceBasis: sourcesHost.basis,
      },
      readinessAfterSecondTtl: {
        diskFreeBytes: thirdHost.evidence.diskFreeBytes, diskTotalBytes: thirdHost.evidence.diskTotalBytes,
        observedAt: thirdHost.evidence.observedAt, ageMs: thirdHost.evidence.ageMs,
      },
      probeFailure: {
        boundary: 'node:fs.statfsSync throws EIO',
        factsComplete: failHw.body.hardware.factsComplete, failSafeActive: failHw.body.hardware.failSafe.active,
        hostStatus: failHost.status, hostReasonCode: failHost.reasonCode, remedy: failHost.remedy,
      },
      recovered: {
        diskFreeBytes: recoveredHost.evidence.diskFreeBytes,
        observedAt: recoveredHost.evidence.observedAt, ageMs: recoveredHost.evidence.ageMs,
      },
      ttlMs: 5000,
    };
  } finally {
    try { await closeRuntime(ctx, { remove: true }); } catch { /* ignore */ }
    fs.statfsSync = originalStatfs;
    syncBuiltinESMExports();
  }
});

// ===========================================================================
// 5. Effective flags are captured at createApp boot; env changes after boot
//    do not change the running instance's readiness provenance. A restart
//    re-captures and reports env provenance truthfully.
// ===========================================================================
test('SW-373 independent: effective readiness flags are captured at boot; post-boot env changes do not mutate a running instance', { timeout: 120_000 }, async () => {
  await withEnv({ SHALL_V7_HARDWARE_ENFORCEMENT: undefined }, async () => {
    const first = makeRuntime();
    let firstSnapshot = null;
    try {
      const a = await request(first.runtime.app, 'GET', '/api/v1/v7/readiness');
      assert.equal(a.status, 200);
      firstSnapshot = a.body.readiness;
      assert.equal(checkById(firstSnapshot, 'SHALL_V7_HARDWARE_ENFORCEMENT').status, 'Disabled');
      assert.equal(firstSnapshot.provenance.find((p) => p.id === 'SHALL_V7_HARDWARE_ENFORCEMENT').source, 'runtime');
      const capturedAtA = firstSnapshot.provenance.find((p) => p.id === 'SHALL_V7_HARDWARE_ENFORCEMENT').capturedAt;

      process.env.SHALL_V7_HARDWARE_ENFORCEMENT = '1';
      const b = await request(first.runtime.app, 'GET', '/api/v1/v7/readiness');
      assert.equal(b.status, 200);
      const bReady = b.body.readiness;
      assert.equal(checkById(bReady, 'SHALL_V7_HARDWARE_ENFORCEMENT').status, 'Disabled', 'running instance keeps its boot-time effective value');
      assert.equal(checkById(bReady, 'SHALL_V7_HARDWARE_ENFORCEMENT').effectiveSource, 'runtime');
      assert.equal(bReady.provenance.find((p) => p.id === 'SHALL_V7_HARDWARE_ENFORCEMENT').capturedAt, capturedAtA, 'capturedAt stays the original boot time');
      assert.equal(bReady.checkNumber, 2);
    } finally { await closeRuntime(first); }

    // Same env, new createApp: boot-time capture now sees SCHED...=1 from env.
    const second = makeRuntime();
    try {
      const c = await request(second.runtime.app, 'GET', '/api/v1/v7/readiness');
      assert.equal(c.status, 200);
      const cReady = c.body.readiness;
      const hardware = checkById(cReady, 'SHALL_V7_HARDWARE_ENFORCEMENT');
      assert.equal(hardware.status, 'Enabled');
      assert.equal(hardware.effectiveSource, 'env');
      const prov = cReady.provenance.find((p) => p.id === 'SHALL_V7_HARDWARE_ENFORCEMENT');
      assert.equal(prov.source, 'env');
      assert.equal(prov.envVar, 'SHALL_V7_HARDWARE_ENFORCEMENT');
      assert.equal(prov.detail, 'environment SHALL_V7_HARDWARE_ENFORCEMENT="1"');
      assert.notEqual(prov.capturedAt, firstSnapshot.provenance.find((p) => p.id === 'SHALL_V7_HARDWARE_ENFORCEMENT').capturedAt);
      assert.equal(cReady.unattendedAllowed, false, 'one env-enabled flag does not make readiness unattended (other controls off)');
      EVIDENCE.observed.bootCapturedFlags = {
        beforeEnvChange: { status: 'Disabled', source: 'runtime', capturedAt: firstSnapshot.provenance.find((p) => p.id === 'SHALL_V7_HARDWARE_ENFORCEMENT').capturedAt },
        afterPostBootEnvChange: { stillDisabled: true, source: 'runtime', sameCapturedAt: true },
        afterRestartWithEnv: { status: hardware.status, source: hardware.effectiveSource, envVar: prov.envVar, detail: prov.detail, capturedAt: prov.capturedAt },
      };
    } finally { await closeRuntime(second); }
  });
});

// ===========================================================================
// 2. Loopback IdP: real owner GET/POST + V7 Controls HTTP environment,
//    non-owner 403 (GET + POST + spoof), persisted recheck history, restart
//    honesty (monotonic checkNumber; only the bounded history row persisted).
// ===========================================================================
test('SW-373 independent: loopback IdP owner/non-owner, V7 Controls environment, recheck history and restart honesty', { timeout: 180_000 }, async () => {
  await withLoopbackIdp(IDP_CALLBACK, async (provider) => {
    const ctx1 = makeRuntime({ authTestIdp: provider });
    let ctx2 = null;
    try {
      await linkIdentity(ctx1.runtime, { subject: OWNER_USER.sub });
      const otherUserId = createSecondAccount(ctx1.runtime);
      await linkIdentity(ctx1.runtime, { subject: OTHER_USER.sub, ownerUserId: otherUserId });
      const ownerCookie = await signIn(ctx1.runtime.app);
      const otherCookie = await signIn(ctx1.runtime.app, { params: { test_user: '1' } });

      // signed-out: 401 on GET + POST, no data
      for (const method of ['GET', 'POST']) {
        const path = method === 'GET' ? '/api/v1/v7/readiness' : '/api/v1/v7/readiness/recheck';
        const res = await request(ctx1.runtime.app, method, path);
        assert.equal(res.status, 401, `${method} signed-out 401`);
        assert.equal(res.body?.code, 'auth/not-signed-in');
      }

      // owner GET: identity Enabled via the gate-verified loopback session.
      const firstRes = await request(ctx1.runtime.app, 'GET', '/api/v1/v7/readiness', undefined, { cookie: ownerCookie });
      assert.equal(firstRes.status, 200, firstRes.text);
      const first = firstRes.body.readiness;
      assertReadinessConsistent(first);
      assert.equal(first.checkNumber, 1);
      assert.equal(first.recheck, null);
      const identity = checkById(first, 'identity');
      assert.equal(identity.status, 'Enabled');
      assert.equal(identity.evidence.configured, true);
      assert.equal(identity.evidence.authenticated, true);
      assert.equal(identity.evidence.ownerBound, true);
      assert.equal(identity.evidence.sessionValid, true);
      assert.ok(Number.isFinite(Date.parse(identity.evidence.expiresAt)));
      assert.ok(Date.parse(identity.evidence.expiresAt) > Date.now());
      assert.equal(first.unattendedAllowed, false, 'owner authentication alone is not unattended readiness');
      assert.equal(JSON.stringify(firstRes.body).includes('shall_web_session'), false, 'session cookie never appears in the readiness payload');
      assert.equal(/authorization\s*[:=]/i.test(JSON.stringify(firstRes.body)), false);

      // V7 Controls actual HTTP environment: the same owner session can read
      // the four pinned Controls routes plus enforcement/readiness.
      const envStatuses = {};
      for (const path of ['/api/v1/v7/status', '/api/v1/v7/budget', '/api/v1/v7/hardware', '/api/v1/v7/watchdog', '/api/v1/v7/enforcement']) {
        const res = await request(ctx1.runtime.app, 'GET', path, undefined, { cookie: ownerCookie });
        assert.equal(res.status, 200, `${path}: ${res.text.slice(0, 200)}`);
        envStatuses[path] = res.status;
      }
      const enforcement = (await request(ctx1.runtime.app, 'GET', '/api/v1/v7/enforcement', undefined, { cookie: ownerCookie })).body.enforcement;
      assert.deepEqual(enforcement.enabled, { hardware: false, budget: false, watchdogAdmissionBlock: false });
      const hardwareReport = (await request(ctx1.runtime.app, 'GET', '/api/v1/v7/hardware', undefined, { cookie: ownerCookie })).body.hardware;
      assert.equal(typeof hardwareReport.factsComplete, 'boolean');

      // owner POST recheck → pure diff against the previous (GET) snapshot.
      const rcRes = await request(ctx1.runtime.app, 'POST', '/api/v1/v7/readiness/recheck', undefined, { cookie: ownerCookie });
      assert.equal(rcRes.status, 200, rcRes.text);
      const rc = rcRes.body.readiness;
      assertReadinessConsistent(rc);
      assert.equal(rc.checkNumber, 2);
      assert.ok(isRecord(rc.recheck));
      assert.equal(rc.recheck.previousEvaluatedAt, first.evaluatedAt);
      assert.equal(rc.recheck.changed.length + rc.recheck.unchanged, READINESS_CHECK_IDS.length);
      assert.ok(Array.isArray(rc.recheck.invalidated));

      // GET after recheck: fresh evaluation, no diff field.
      const gel = await request(ctx1.runtime.app, 'GET', '/api/v1/v7/readiness', undefined, { cookie: ownerCookie });
      assert.equal(gel.status, 200);
      assert.equal(gel.body.readiness.checkNumber, 3);
      assert.equal(gel.body.readiness.recheck, null);

      // non-owner (valid session) GET + POST are 403; spoof fields do nothing.
      let res = await request(ctx1.runtime.app, 'GET', '/api/v1/v7/readiness', undefined, { cookie: otherCookie });
      assert.equal(res.status, 403);
      assert.equal(res.body?.code, 'authz/route-not-wired');
      res = await request(ctx1.runtime.app, 'POST', '/api/v1/v7/readiness/recheck',
        { ownerId: ctx1.runtime.bootstrap.owner.id, isOwner: true }, { cookie: otherCookie });
      assert.equal(res.status, 403);
      assert.equal(res.body?.code, 'authz/route-not-wired');
      res = await request(ctx1.runtime.app, 'POST', '/api/v1/v7/hardware/profile', { profile: 'eco' }, { cookie: otherCookie });
      assert.equal(res.status, 403, 'non-owner cannot change the persisted hardware profile');

      // None of the 403 attempts evaluated or advanced the owner's history:
      // the next owner GET is checkNumber 4 (not 5+).
      const fourth = await request(ctx1.runtime.app, 'GET', '/api/v1/v7/readiness', undefined, { cookie: ownerCookie });
      assert.equal(fourth.status, 200);
      assert.equal(fourth.body.readiness.checkNumber, 4, '403 requests never reach the readiness runtime');
      assert.equal(fourth.body.readiness.evaluatedAtMs >= gel.body.readiness.evaluatedAtMs, true);
      // Rejected non-owner profile change did not persist.
      const hwOwner = await request(ctx1.runtime.app, 'GET', '/api/v1/v7/hardware', undefined, { cookie: ownerCookie });
      assert.equal(hwOwner.body.hardware.profile.requested, 'balanced');

      const beforeRestart = {
        checkNumber: fourth.body.readiness.checkNumber,
        evaluatedAt: fourth.body.readiness.evaluatedAt,
        capturedAt: fourth.body.readiness.provenance[0].capturedAt,
        enabledFlags: fourth.body.readiness.statusByFlag,
      };

      // ---- restart same DB/dataDir: history is in-memory only ----
      await closeRuntime(ctx1, { remove: false });
      ctx2 = makeRuntime({ authTestIdp: provider }, { dir: ctx1.dir });
      let restartCookie = ownerCookie;
      let restartedRes = await request(ctx2.runtime.app, 'GET', '/api/v1/v7/readiness', undefined, { cookie: restartCookie });
      let sessionSurvivedRestart = restartedRes.status === 200;
      if (!sessionSurvivedRestart) {
        restartCookie = await signIn(ctx2.runtime.app);
        restartedRes = await request(ctx2.runtime.app, 'GET', '/api/v1/v7/readiness', undefined, { cookie: restartCookie });
      }
      assert.equal(restartedRes.status, 200, restartedRes.text);
      const restarted = restartedRes.body.readiness;
      assertReadinessConsistent(restarted);
      assert.equal(restarted.checkNumber, beforeRestart.checkNumber + 1, 'SW-409/F4: checkNumber continues monotonically across restart');
      assert.equal(restarted.recheck, null, 'first snapshot after restart has no previous diff');
      assert.notEqual(restarted.provenance[0].capturedAt, beforeRestart.capturedAt, 'new boot captured a new effective config timestamp');
      assert.deepEqual(restarted.statusByFlag, beforeRestart.enabledFlags, 'boot flags are re-observed identically after restart');
      assert.equal(checkById(restarted, 'identity').status, 'Enabled', 'real loopback owner session/persisted identity still Enabled');
      // Recheck after restart compares only with the post-restart snapshot.
      const postRestart = await request(ctx2.runtime.app, 'POST', '/api/v1/v7/readiness/recheck', undefined, { cookie: restartCookie });
      assert.equal(postRestart.status, 200);
      const post = postRestart.body.readiness;
      assert.equal(post.checkNumber, restarted.checkNumber + 1);
      assert.ok(isRecord(post.recheck));
      assert.equal(post.recheck.previousEvaluatedAt, restarted.evaluatedAt, 'diff baseline is the fresh post-restart snapshot, not the pre-restart one');
      assert.equal(post.recheck.changed.length + post.recheck.unchanged, READINESS_CHECK_IDS.length);

      // SW-409/F4: no readiness table or full snapshot is persisted; ONLY the
      // bounded content-free history row with its monotonic checkNumber exists.
      const readinessTables = ctx2.runtime.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND (lower(name) LIKE '%readiness%' OR lower(name) LIKE '%execution_readiness%')").all();
      const readinessSettings = ctx2.runtime.db.prepare("SELECT key FROM workforce_settings WHERE lower(key) LIKE '%readiness%' OR value_json LIKE '%shall.executionReadiness%' OR value_json LIKE '%unattendedAllowed%'").all();
      assert.deepEqual(readinessTables, [], 'no readiness table exists');
      assert.deepEqual(readinessSettings.map((row) => row.key), ['v7.readiness.history.v1'], 'only the readiness history KV row is persisted');
      const persistedHistory = JSON.parse(ctx2.runtime.db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get('v7.readiness.history.v1').value_json);
      assert.equal(persistedHistory.checkNumber, post.checkNumber, 'persisted sequence equals the post-restart checkNumber');
      assert.equal(persistedHistory.entries.length <= 50, true, 'persisted history is bounded');
      const persistedHistoryText = JSON.stringify(persistedHistory);
      assert.equal(persistedHistoryText.includes('shall.executionReadiness'), false, 'no full readiness snapshot is persisted');
      assert.equal(persistedHistoryText.includes('"provenance"'), false, 'no provenance detail is persisted');
      assert.equal(persistedHistoryText.includes('"inputs"'), false, 'no readiness inputs/evidence are persisted');

      EVIDENCE.observed.loopbackOwnerAndRestart = {
        signedOut: { get: 401, post: 401, code: 'auth/not-signed-in' },
        owner: { get: 200, postRecheck: 200, identity: { status: identity.status, configured: identity.evidence.configured, authenticated: identity.evidence.authenticated, ownerBound: identity.evidence.ownerBound, sessionValid: identity.evidence.sessionValid, expiresAt: identity.evidence.expiresAt } },
        nonOwner: { get: 403, postRecheck: 403, postSpoof: 403, postHardwareProfile: 403, code: 'authz/route-not-wired' },
        v7ControlsEnvStatuses: envStatuses,
        v7ControlsEnforcementEnabled: enforcement.enabled,
        v7ControlsHardwareFactsComplete: hardwareReport.factsComplete,
        inMemoryHistory: { firstGet: 1, recheck: 2, getAfterRecheck: 3, getAfterNonOwner403: 4 },
        restart: {
          beforeRestartCheckNumber: beforeRestart.checkNumber,
          firstAfterRestartCheckNumber: restarted.checkNumber,
          firstAfterRestartRecheck: restarted.recheck,
          previousCapturedAt: beforeRestart.capturedAt,
          capturedAtAfterRestart: restarted.provenance[0].capturedAt,
          sessionSurvivedRestart,
          postRestartRecheckCheckNumber: post.checkNumber,
          postRestartRecheckPreviousEvaluatedAt: post.recheck.previousEvaluatedAt,
          readinessTables,
          readinessSettings,
          persistedStateKeys: ctx2.runtime.db.prepare('SELECT key FROM workforce_settings').all().map((r) => r.key).filter((k) => /readiness|v7\.runtime/i.test(k)),
        },
      };
    } finally {
      await closeRuntime(ctx1, { remove: false });
      await closeRuntime(ctx2, { remove: true });
      if (ctx1?.dir) { try { rmSync(ctx1.dir, { recursive: true, force: true }); } catch { /* ignore */ } }
    }
  });
});

// ===========================================================================
// 3. Controls ON/OFF under a clearly-labelled healthy fixture, owner profile
//    config, budget config and optional-egress policy gap.
// ===========================================================================
test('SW-373 independent: with healthy fixture evidence, controls OFF still blocks unattended; flags ON + owner limit reach all-Enabled; egress is required for unattended', { timeout: 180_000 }, async () => {
  await withLoopbackIdp(IDP_CALLBACK, async (provider) => {
    const bootHealthy = (options = {}, dir) => makeRuntime({
      authTestIdp: provider,
      v7HostResourceFacts: healthyFacts,
      v7HardwareJobs: [],
      v7HardwareLoadedModels: [],
      ...options,
    }, { dir });

    // -- Scenario A: all non-flag evidence green, required control flags OFF --
    let ctx = bootHealthy();
    let ownerCookie;
    try {
      seedBackup(ctx.runtime);
      await linkIdentity(ctx.runtime, { subject: OWNER_USER.sub });
      ownerCookie = await signIn(ctx.runtime.app);
      const res = await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness', undefined, { cookie: ownerCookie });
      assert.equal(res.status, 200, res.text);
      const rd = res.body.readiness;
      assertReadinessConsistent(rd);
      for (const id of ['hostPressure', 'identity', 'backup', 'leases', 'permissions', 'stopPath']) {
        assert.equal(checkById(rd, id).status, 'Enabled', `${id} is Enabled from real/fixture evidence (not fabricated readiness)`);
      }
      assert.equal(checkById(rd, 'hostPressure').evidence.maxConcurrency, 2, 'healthy balanced fixture cap');
      assert.equal(checkById(rd, 'backup').evidence.lastVerifiedRestoreAt !== null, true);
      for (const id of READINESS_FLAG_IDS) assert.equal(checkById(rd, id).status, 'Disabled');
      assert.equal(rd.unattendedAllowed, false, 'controls OFF -> Unattended still Not allowed even with every other check green');
      assert.equal(rd.unattendedReasonCode, 'required_controls_disabled');
      assert.equal(rd.supervisedReady, true, 'no required check is Blocked -> supervised allowed');
      assert.deepEqual(rd.overall.unattended.disabled, ['SHALL_V7_HARDWARE_ENFORCEMENT', 'SHALL_V7_BUDGET_ENFORCEMENT', 'SHALL_V7_WATCHDOG_ADMISSION_BLOCK', 'SHALL_V7_EGRESS_ENFORCEMENT']);
      assert.deepEqual(rd.overall.unattended.blockers.map((b) => b.id), rd.overall.unattended.disabled);
      for (const blocker of rd.overall.unattended.blockers) assert.equal(typeof blocker.remedy, 'string');
      EVIDENCE.observed.controlsOffHealthyEvidence = {
        fixture: 'healthy synthetic host facts + seeded backup/recovery_tests + loopback IdP owner',
        unattendedAllowed: rd.unattendedAllowed, unattendedReasonCode: rd.unattendedReasonCode,
        supervisedReady: rd.supervisedReady,
        disabledRequired: rd.overall.unattended.disabled, optional: rd.overall.optional,
        checkStatuses: Object.fromEntries(rd.checks.map((c) => [c.id, c.status])),
      };
    } finally { await closeRuntime(ctx); }

    // -- Scenario B: all six createApp flags ON + armed unload + healthy fixture --
    ctx = bootHealthy({
      v7HardwareEnforcement: true, v7BudgetEnforcement: true, v7WatchdogAdmissionBlock: true,
      autoRunNightShift: true, v7HardwareUnload: true, v7EgressEnforcement: true,
      ollamaRuntime: { unloadModel: async () => ({ ok: true }) },
    });
    try {
      seedBackup(ctx.runtime);
      await linkIdentity(ctx.runtime, { subject: OWNER_USER.sub });
      ownerCookie = await signIn(ctx.runtime.app);
      const rdRes = await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness', undefined, { cookie: ownerCookie });
      assert.equal(rdRes.status, 200, rdRes.text);
      const rd = rdRes.body.readiness;
      assertReadinessConsistent(rd);
      // F2 fixed (SW-401): the enforcement gate is ON but ZERO budget limits are
      // configured, so the budget readiness check is NOT Enabled — it is a
      // Disabled blocker with explicit configured-limit evidence.
      for (const check of rd.checks) {
        if (check.id === 'SHALL_V7_BUDGET_ENFORCEMENT') continue;
        assert.equal(check.status, 'Enabled', `${check.id} Enabled in healthy fixture scenario`);
      }
      const budgetBefore = checkById(rd, 'SHALL_V7_BUDGET_ENFORCEMENT');
      assert.equal(budgetBefore.status, 'Disabled');
      assert.equal(budgetBefore.reasonCode, 'budget_limit_missing');
      assert.equal(budgetBefore.evidence.limitCount, 0);
      assert.equal(budgetBefore.evidence.gateEnabled, true);
      assert.ok(budgetBefore.remedy && /budget limit/i.test(budgetBefore.remedy.action));
      assert.equal(rd.unattendedAllowed, false, 'a budget gate with zero configured limits must not be unattended-ready');
      assert.equal(rd.unattendedReasonCode, 'required_controls_disabled');
      assert.equal(rd.supervisedReady, true);
      assert.equal(rd.overall.status, 'Degraded');
      assert.ok(rd.overall.unattended.blockers.some((b) => b.id === 'SHALL_V7_BUDGET_ENFORCEMENT'));

      const enfBefore = (await request(ctx.runtime.app, 'GET', '/api/v1/v7/enforcement', undefined, { cookie: ownerCookie })).body.enforcement;
      const limitsBefore = (await request(ctx.runtime.app, 'GET', '/api/v1/v7/budget/limits', undefined, { cookie: ownerCookie })).body;
      assert.equal(enfBefore.enabled.budget, true);
      assert.equal(enfBefore.budget.enforcementEnabled, true);
      assert.equal(enfBefore.budget.limitCount, 0);
      assert.equal(limitsBefore.limits.length, 0);
      assert.equal(JSON.stringify(budgetBefore).includes('limitCount'), true, 'budget readiness check carries configured-limit evidence');

      // Owner config: real persisted budget limit via the real owner route.
      const limitRes = await request(ctx.runtime.app, 'POST', '/api/v1/v7/budget/limits',
        { scope: 'workspace', scopeId: ctx.runtime.bootstrap.workspaceId, dailyMinor: 100 }, { cookie: ownerCookie });
      assert.equal(limitRes.status, 201, limitRes.text);
      const limitsAfter = (await request(ctx.runtime.app, 'GET', '/api/v1/v7/budget/limits', undefined, { cookie: ownerCookie })).body;
      const enfAfter = (await request(ctx.runtime.app, 'GET', '/api/v1/v7/enforcement', undefined, { cookie: ownerCookie })).body.enforcement;
      assert.equal(limitsAfter.limits.length, 1);
      assert.equal(limitsAfter.limits[0].dailyMinor, 100);
      assert.equal(enfAfter.budget.limitCount, 1);
      const rdAfterLimit = (await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness', undefined, { cookie: ownerCookie })).body.readiness;
      const budgetAfter = checkById(rdAfterLimit, 'SHALL_V7_BUDGET_ENFORCEMENT');
      assert.equal(rdAfterLimit.unattendedAllowed, true);
      assert.equal(budgetAfter.status, 'Enabled');
      assert.equal(budgetAfter.evidence.limitCount, 1);
      assert.equal(budgetAfter.evidence.limitSource, 'legacy');
      assert.notEqual(budgetAfter.evidence.summary, budgetBefore.evidence.summary,
        'budget readiness evidence updates when a real limit is configured');
      for (const check of rdAfterLimit.checks) assert.equal(check.status, 'Enabled', `${check.id} Enabled after a real budget limit`);
      assert.equal(rdAfterLimit.overall.status, 'Ready');

      // Owner config: hardware profile switch changes the effective cap and
      // readiness hostPressure evidence follows the real hardware report.
      const caps = {};
      const hw0 = (await request(ctx.runtime.app, 'GET', '/api/v1/v7/hardware', undefined, { cookie: ownerCookie })).body.hardware;
      assert.equal(hw0.profile.effective, 'balanced');
      caps.balanced = hw0.limits.maxConcurrency;
      assert.equal(caps.balanced, HARDWARE_PROFILES.balanced.maxConcurrency);
      for (const profile of ['eco', 'performance', 'balanced']) {
        const pRes = await request(ctx.runtime.app, 'POST', '/api/v1/v7/hardware/profile', { profile }, { cookie: ownerCookie });
        assert.equal(pRes.status, 200, pRes.text);
        assert.equal(pRes.body.hardware.profile.requested, profile);
        assert.equal(pRes.body.hardware.profile.effective, profile);
        caps[profile] = pRes.body.hardware.limits.maxConcurrency;
        caps[`${profile}ProfileMax`] = pRes.body.hardware.limits.profileMaxConcurrency;
        caps[`${profile}MemoryConcurrencyCap`] = pRes.body.hardware.concurrency.memoryConcurrencyCap;
        assert.ok(caps[profile] >= 1 && caps[profile] <= HARDWARE_PROFILES[profile].maxConcurrency, `${profile} healthy-fact cap within profile`);
        assert.equal(caps[profile], Math.min(HARDWARE_PROFILES[profile].maxConcurrency, pRes.body.hardware.concurrency.memoryConcurrencyCap),
          `${profile} effective cap is the min(profile, memory headroom)`);
        const rdP = (await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness', undefined, { cookie: ownerCookie })).body.readiness;
        const hostP = checkById(rdP, 'hostPressure');
        assert.equal(hostP.evidence.maxConcurrency, caps[profile], `readiness follows the ${profile} effective cap`);
        // Effective performance concurrency (3) pushes the aggregate host
        // pressure to caution on this healthy fixture -> hostPressure is
        // honestly Degraded even though every flag is Enabled.
        if (pRes.body.hardware.pressureLevel === 'nominal') assert.equal(hostP.status, 'Enabled');
        else assert.notEqual(hostP.status, 'Enabled', `${profile} pressure ${pRes.body.hardware.pressureLevel} must not be Enabled`);
        caps[`${profile}PressureLevel`] = pRes.body.hardware.pressureLevel;
        caps[`${profile}HostCheckStatus`] = hostP.status;
      }
      // Owner-authored config persisted in the temp DB (not main workspace).
      const persisted = ctx.runtime.db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get('v7.runtime.state.v1');
      assert.ok(persisted && persisted.value_json.includes('"profile":"balanced"'));

      EVIDENCE.observed.allEnabledHealthyFixture = {
        fixture: 'healthy synthetic host facts + seeded backup + loopback owner + createApp flags (all six) + armed unload stub',
        checksBeforeBudgetLimit: Object.fromEntries(rd.checks.map((c) => [c.id, c.status])),
        checksAfterBudgetLimit: Object.fromEntries(rdAfterLimit.checks.map((c) => [c.id, c.status])),
        unattendedAllowedBeforeBudgetLimit: rd.unattendedAllowed,
        unattendedAllowedAfterBudgetLimit: rdAfterLimit.unattendedAllowed,
        supervisedReady: rd.supervisedReady,
        budget: {
          finding: 'F2 fixed (SW-401): gate ON + zero configured limits is a Disabled blocker; a real owner limit turns the check Enabled and unattendedAllowed true',
          limitCountBefore: enfBefore.budget.limitCount, limitsBefore: limitsBefore.limits.length,
          limitCreated: { status: limitRes.status, dailyMinor: limitsAfter.limits[0]?.dailyMinor },
          limitCountAfter: enfAfter.budget.limitCount,
          budgetCheckBefore: { status: budgetBefore.status, reasonCode: budgetBefore.reasonCode, evidence: budgetBefore.evidence },
          budgetCheckAfter: { status: budgetAfter.status, reasonCode: budgetAfter.reasonCode, evidence: budgetAfter.evidence },
        },
        hardwareProfileCaps: caps,
      };
    } finally { await closeRuntime(ctx); }

    // -- Scenario C: required controls ON but EGRESS DISABLED must block
    //    unattended readiness (F3 fixed SW-401: egress is required for unattended).
    ctx = bootHealthy({
      v7HardwareEnforcement: true, v7BudgetEnforcement: true, v7WatchdogAdmissionBlock: true,
    });
    try {
      seedBackup(ctx.runtime);
      await linkIdentity(ctx.runtime, { subject: OWNER_USER.sub });
      ownerCookie = await signIn(ctx.runtime.app);
      const rdRes = await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness', undefined, { cookie: ownerCookie });
      assert.equal(rdRes.status, 200, rdRes.text);
      const rd = rdRes.body.readiness;
      assertReadinessConsistent(rd);
      const egressCheck = checkById(rd, 'SHALL_V7_EGRESS_ENFORCEMENT');
      assert.equal(egressCheck.status, 'Disabled');
      assert.equal(egressCheck.requiredForUnattended, true, 'F3 fixed: egress enforcement is required for unattended readiness');
      assert.equal(checkById(rd, 'SHALL_NIGHT_SHIFT_EXECUTOR').status, 'Disabled');
      assert.equal(checkById(rd, 'SHALL_V7_HARDWARE_UNLOAD').status, 'Disabled');
      assert.equal(rd.unattendedAllowed, false, 'egress enforcement Disabled blocks unattended readiness');
      assert.equal(rd.unattendedReasonCode, 'required_controls_disabled');
      assert.equal(rd.policy.requiredForUnattended.includes('SHALL_V7_EGRESS_ENFORCEMENT'), true);
      assert.ok(rd.overall.unattended.blockers.some((b) => b.id === 'SHALL_V7_EGRESS_ENFORCEMENT'),
        'egress is listed as a required unattended blocker');
      assert.equal(egressCheck.requiredForUnattended, true, 'the check itself is marked required');
      EVIDENCE.observed.egressRequiredFailClosed = {
        finding: 'F3 fixed (SW-401): the app policy requires egress enforcement for unattended readiness; egress Disabled blocks unattended',
        egress: { status: egressCheck.status, requiredForUnattended: egressCheck.requiredForUnattended },
        optional: rd.overall.optional,
        unattendedAllowed: rd.unattendedAllowed,
        unattendedReasonCode: rd.unattendedReasonCode,
        requiredForUnattended: rd.policy.requiredForUnattended,
        blockers: rd.overall.unattended.blockers.map((b) => b.id),
      };
    } finally { await closeRuntime(ctx); }
  });
});

// ===========================================================================
// 4. REAL-HOST hardware enforcement + actual safe CPU-bound child workload.
//    The child spins one core for 60 ms only; the scheduler cap uses the real
//    host hardware report. No model/provider/network call is made.
// ===========================================================================
test('SW-373 independent: real host hardware cap enforced at scheduler claims with a tiny real CPU-bound child workload', { timeout: 120_000 }, async () => {
  const configuredConcurrency = 2;
  let active = 0; let maxActive = 0; let started = 0; let completed = 0;
  const childRecords = [];
  const ctx = makeRuntime({
    autoStartScheduler: true,
    v7HardwareEnforcement: true,
    scheduler: {
      concurrency: configuredConcurrency, perProjectConcurrency: configuredConcurrency,
      pollMs: 10, heartbeatMs: 50, leaseMs: 5000, monitorMs: 20,
      worker: async (run) => {
        active += 1; started += 1; maxActive = Math.max(maxActive, active);
        try {
          const child = await runCpuChild();
          childRecords.push({ runId: run.id, ...child });
          return { status: 'completed' };
        } finally { active -= 1; completed += 1; }
      },
    },
  });
  try {
    // Read the real hardware report and admission gate before submitting work.
    const hw = (await request(ctx.runtime.app, 'GET', '/api/v1/v7/hardware')).body.hardware;
    const admission = ctx.runtime.v7Runtime.hardwareAdmissionDecision();
    assert.equal(admission.failSafe, hw.failSafe.active);
    assert.equal(admission.hardwareMaxConcurrency, hw.limits.maxConcurrency);
    assert.equal(admission.configuredConcurrency, configuredConcurrency);
    assert.equal(admission.cap, Math.min(configuredConcurrency, hw.limits.maxConcurrency));
    assert.equal(admission.allowed, admission.cap > 0);
    assert.equal(admission.profile, hw.profile.requested);

    const projectRes = await request(ctx.runtime.app, 'POST', '/api/v1/projects', { name: 'W373 CPU probe project', workspaceId: ctx.runtime.bootstrap.workspaceId });
    assert.equal(projectRes.status, 201, projectRes.text);
    const projectId = projectRes.body.project.id;
    const promptIds = [];
    for (let i = 0; i < 3; i += 1) {
      const pRes = await request(ctx.runtime.app, 'POST', '/api/v1/prompts', {
        projectId, promptText: `SW-373 tiny CPU-bound synthetic probe ${i}`, title: `SW-373 CPU probe ${i}`,
      });
      assert.equal(pRes.status, 201, pRes.text);
      promptIds.push(pRes.body.id ?? pRes.body.prompt?.id);
    }

    if (admission.allowed) {
      await waitFor(() => started >= Math.min(admission.cap, 3), { timeoutMs: 15_000, label: 'first hardware-gated claims' });
      await waitFor(() => completed >= 3, { timeoutMs: 20_000, label: 'all three CPU child runs complete' });
      assert.equal(childRecords.length, 3);
      for (const rec of childRecords) {
        assert.ok(rec.pid > 0, 'real child process pid');
        assert.equal(rec.code, 0);
        assert.ok(rec.ticks > 0, 'the CPU-bound child actually executed a loop');
        assert.ok(rec.userUs + rec.systemUs > 0, 'cpuUsage reports real CPU time');
        assert.ok(rec.durationMs >= CPU_CHILD_MS - 10);
        assert.ok(rec.durationMs < 3000, 'child is bounded, not heavy');
      }
      assert.ok(maxActive <= admission.cap, `max active ${maxActive} never exceeds hardware cap ${admission.cap}`);
      assert.equal(ctx.runtime.scheduler.concurrency, configuredConcurrency, 'configured scheduler concurrency restored after gated ticks');
      const after = (await request(ctx.runtime.app, 'GET', '/api/v1/v7/enforcement')).body.enforcement;
      assert.equal(after.enabled.hardware, true);
      assert.ok(after.hardware.gate, 'hardware gate diagnostics recorded');
      assert.equal(after.hardware.gate.hardwareMaxConcurrency, hw.limits.maxConcurrency);
      assert.equal(after.hardware.gate.cap, admission.cap);
      assert.equal(after.hardware.gate.allowed, admission.allowed);
      const rows = ctx.runtime.db.prepare("SELECT status, COUNT(*) AS c FROM prompt_runs WHERE id IN (?,?,?) GROUP BY status").all(...promptIds);
      assert.equal(rows.find((r) => r.status === 'completed')?.c, 3);
      EVIDENCE.observed.realHostCpuWorkload = {
        fixture: 'only the tiny CPU-bound child loop is synthetic; host facts are live OS; scheduler is the real DurablePromptScheduler',
        configuredConcurrency, hardwareCap: admission.cap, hardwareMaxConcurrency: admission.hardwareMaxConcurrency,
        profile: admission.profile, failSafe: admission.failSafe, allowed: admission.allowed,
        maxActiveObserved: maxActive, started, completed, schedulerConcurrencyRestored: ctx.runtime.scheduler.concurrency === configuredConcurrency,
        children: childRecords.map((c) => ({ runId: c.runId, pid: c.pid, code: c.code, ticks: c.ticks, userUs: c.userUs, systemUs: c.systemUs, durationMs: c.durationMs })),
        enforcementGate: { cap: after.hardware.gate.cap, configuredConcurrency: after.hardware.gate.configuredConcurrency, hardwareMaxConcurrency: after.hardware.gate.hardwareMaxConcurrency, allowed: after.hardware.gate.allowed },
        completedRows: rows,
      };
    } else {
      // Fail-safe path: incomplete real facts must admit NOTHING and hold the prompts.
      await sleep(400);
      assert.equal(started, 0, 'fail-safe/incomplete host facts never admit a claim');
      assert.equal(childRecords.length, 0);
      const held = ctx.runtime.db.prepare('SELECT COUNT(*) AS c FROM prompt_runs WHERE status = ?').get('queued');
      assert.equal(held.c, 3);
      EVIDENCE.observed.realHostCpuWorkload = {
        fixture: 'live OS facts; fail-safe path', configuredConcurrency, hardwareCap: admission.cap,
        hardwareMaxConcurrency: admission.hardwareMaxConcurrency, profile: admission.profile,
        failSafe: admission.failSafe, allowed: admission.allowed, started: 0, completed: 0,
        note: 'No safe claims were admitted because the live host report was fail-safe/incomplete; no child was run.',
      };
    }
  } finally {
    await closeRuntime(ctx);
  }
});

// ===========================================================================
// 4b. ADVISORY vs ENFORCED: without the opt-in hardware flag the C2 report is
//     advisory (the same real host cap does not limit scheduler concurrency);
//     with the flag the claim loop uses that cap (test 4 above).
// ===========================================================================
test('SW-373 independent: the real hardware cap is advisory without the opt-in flag (default scheduler concurrency is not capped)', { timeout: 120_000 }, async () => {
  let active = 0; let maxActive = 0; let started = 0; let completed = 0;
  let release = () => {};
  const gate = new Promise((resolveGate) => { release = resolveGate; });
  const ctx = makeRuntime({
    autoStartScheduler: true,
    scheduler: {
      concurrency: 2, perProjectConcurrency: 2, pollMs: 10, heartbeatMs: 50, leaseMs: 5000, monitorMs: 20,
      worker: async () => {
        started += 1; active += 1; maxActive = Math.max(maxActive, active);
        if (started >= 2) release();
        try { await Promise.race([gate, sleep(1500)]); } finally { active -= 1; completed += 1; }
        return { status: 'completed' };
      },
    },
  });
  try {
    const hw = (await request(ctx.runtime.app, 'GET', '/api/v1/v7/hardware')).body.hardware;
    const enf = (await request(ctx.runtime.app, 'GET', '/api/v1/v7/enforcement')).body.enforcement;
    assert.equal(enf.enabled.hardware, false, 'default hardware enforcement flag is OFF');
    const admission = ctx.runtime.v7Runtime.hardwareAdmissionDecision();
    assert.equal(admission.hardwareMaxConcurrency, hw.limits.maxConcurrency);
    assert.equal(admission.cap, Math.min(2, hw.limits.maxConcurrency));

    const projectRes = await request(ctx.runtime.app, 'POST', '/api/v1/projects', { name: 'W373 advisory project', workspaceId: ctx.runtime.bootstrap.workspaceId });
    assert.equal(projectRes.status, 201, projectRes.text);
    const projectId = projectRes.body.project.id;
    for (let i = 0; i < 2; i += 1) {
      const pRes = await request(ctx.runtime.app, 'POST', '/api/v1/prompts', { projectId, promptText: `SW-373 advisory probe ${i}`, title: `SW-373 advisory ${i}` });
      assert.equal(pRes.status, 201, pRes.text);
    }
    await waitFor(() => started >= 2, { timeoutMs: 12_000, label: 'two concurrent scheduler claims with the hardware flag OFF' });
    assert.equal(maxActive, 2, 'without the flag the scheduler uses its configured concurrency of 2');
    assert.equal(ctx.runtime.scheduler.concurrency, 2);
    await waitFor(() => completed >= 2, { timeoutMs: 12_000, label: 'both advisory prompts complete' });
    const exceeded = admission.allowed === true && maxActive > admission.cap;
    if (admission.allowed && admission.cap < 2) {
      assert.equal(exceeded, true, 'the hardware report cap did not limit claims when the opt-in flag was OFF');
      assert.ok(maxActive > hw.limits.maxConcurrency, 'configured concurrency exceeded the advisory hardware cap');
    }
    EVIDENCE.observed.advisoryWithoutFlag = {
      reportHardwareCap: admission.hardwareMaxConcurrency, admissionCap: admission.cap, allowed: admission.allowed,
      flagEnforcementEnabled: enf.enabled.hardware, configuredConcurrency: 2, maxActiveObserved: maxActive,
      observedExceededReportCap: exceeded, started, completed,
      note: admission.cap < 2 ? 'real-host cap was below configured concurrency; default did not apply it' : 'real-host cap was not below configured concurrency on this run; no contradiction observed',
    };
  } finally {
    try { release(); } catch { /* ignore */ }
    await closeRuntime(ctx);
  }
});

// ===========================================================================
// 7. Opt-in live Chromium: real V7 Controls UI against the real runtime with
//    real OS host facts + loopback IdP owner. Default run skips.
// ===========================================================================
test('SW-373 independent live UI: real V7 Controls renders real-host readiness, matches the API, and rechecks in Chromium', { timeout: 180_000 }, async (t) => {
  if (!RUN_UI) { t.skip('opt-in: set SHALL_V7_P007_READINESS_INDEPENDENT_UI=1'); return; }
  const pw = (() => {
    const req = createRequire(import.meta.url);
    for (const candidate of ['playwright-core', '/tmp/w47-pw/node_modules/playwright-core']) {
      try { const mod = req(candidate); if (mod?.chromium) return mod; } catch { /* next */ }
    }
    return null;
  })();
  if (!pw) { t.skip('playwright-core not resolvable'); return; }

  const port = await reserveLoopbackPort();
  const base = `http://127.0.0.1:${port}`;
  const redirectUri = `${base}/api/v1/auth/google/callback`;
  await withLoopbackIdp(redirectUri, async (provider) => {
    const { serve } = await import('@hono/node-server');
    let ctx = null; let server = null; let browser = null; let context = null;
    try {
      ctx = makeRuntime({ authTestIdp: provider }); // real OS host facts; no fixtures
      await linkIdentity(ctx.runtime, { subject: OWNER_USER.sub });
      server = serve({ fetch: ctx.runtime.app.fetch, port, hostname: '127.0.0.1' });
      await once(server, 'listening');

      // Owner API envelope captured in this same live server for comparison.
      const nodeOwner = await signIn(ctx.runtime.app);
      const apiReadiness = (await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness', undefined, { cookie: nodeOwner })).body.readiness;
      assertReadinessConsistent(apiReadiness);

      browser = await pw.chromium.launch({ headless: true });
      context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const page = await context.newPage();
      const consoleErrors = []; const pageErrors = []; const serverErrors = []; const failedRequests = [];
      page.on('console', (msg) => { if (msg.type() === 'error') consoleErrors.push(msg.text()); });
      page.on('pageerror', (err) => pageErrors.push(err.message));
      page.on('response', (res) => { if (res.status() >= 400) serverErrors.push(`${res.status()} ${res.url()}`); });
      page.on('requestfailed', (req) => failedRequests.push(`${req.url()} ${req.failure()?.errorText || ''}`));

      await page.goto(`${base}/v3`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('[data-auth-action="signin"]', { state: 'visible', timeout: 30000 });
      await page.locator('[data-auth-action="signin"]').click();
      await page.waitForFunction(() => {
        const u = new URL(location.href);
        return u.pathname === '/v3' && Boolean(u.searchParams.get('workspaceId'));
      }, null, { timeout: 30000 });
      await page.waitForSelector('#v3-account-button', { state: 'visible', timeout: 30000 });
      await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});

      await page.locator('#v3-account-gear').click();
      await page.waitForFunction(() => new URLSearchParams(location.search).get('view') === 'settings', null, { timeout: 20000 });
      await page.waitForSelector('#v3-settings-search', { state: 'visible', timeout: 30000 });
      await page.waitForSelector('[data-settings-card="v7-controls"]', { state: 'attached', timeout: 30000 });
      await page.waitForSelector('#v3-settings-v7-body [data-v7-readiness-refresh]', { state: 'attached', timeout: 30000 });
      await page.locator('#v3-settings-search').fill('v7 controls');
      await page.waitForFunction(() => {
        const card = document.querySelector('[data-settings-card="v7-controls"]');
        return card && !card.hasAttribute('hidden');
      }, null, { timeout: 10000 });
      await page.locator('#v3-settings-search-clear').click();
      await page.waitForFunction(() => document.querySelector('[data-settings-card="v7-controls"]')?.hasAttribute('hidden') === false, null, { timeout: 10000 });
      await page.locator('[data-v7-settings-nav="v7-controls"]').click();
      await page.waitForFunction(() => document.activeElement?.id === 'v3-settings-v7-controls', null, { timeout: 10000 });
      await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});

      // On-demand: before the owner clicks, readiness has not been loaded.
      const before = await page.evaluate(() => ({
        checks: document.querySelectorAll('[data-v7-readiness-check]').length,
        button: Boolean(document.querySelector('[data-v7-readiness-refresh]')),
      }));
      assert.equal(before.checks, 0, 'readiness is on-demand, not one of the pinned four auto-load routes');
      assert.equal(before.button, true);

      const [readResponse] = await Promise.all([
        page.waitForResponse((res) => res.url() === `${base}/api/v1/v7/readiness` && res.request().method() === 'GET', { timeout: 30000 }),
        page.locator('[data-v7-readiness-refresh]').click(),
      ]);
      assert.equal(readResponse.status(), 200);
      const browserApiReadiness = (await readResponse.json()).readiness;
      await page.waitForSelector('[data-v7-readiness-view="1"]', { state: 'visible', timeout: 20000 });
      await page.waitForFunction(() => document.querySelectorAll('[data-v7-readiness-check]').length === 12, null, { timeout: 20000 });
      const ui = await page.evaluate(() => {
        const checks = [...document.querySelectorAll('[data-v7-readiness-check]')].map((el) => ({ id: el.getAttribute('data-v7-readiness-check'), status: el.getAttribute('data-v7-readiness-status') }));
        return {
          checks: Object.fromEntries(checks.map((c) => [c.id, c.status])),
          checkCount: checks.length,
          allowed: document.querySelector('[data-v7-readiness-mode="unattended"]')?.getAttribute('data-v7-readiness-allowed'),
          supervised: document.querySelector('[data-v7-readiness-mode="supervised"]')?.getAttribute('data-v7-readiness-supervised'),
          sectionText: document.querySelector('[data-v7-readiness-view="1"]')?.innerText || '',
          overflowDesktop: document.documentElement.scrollWidth > window.innerWidth + 1,
        };
      });
      assert.equal(ui.checkCount, 12);
      assert.equal(ui.allowed, String(browserApiReadiness.unattendedAllowed), 'UI Unattended matches the real API snapshot');
      assert.equal(ui.supervised, String(browserApiReadiness.supervisedReady));
      assert.deepEqual(ui.checks, Object.fromEntries(browserApiReadiness.checks.map((c) => [c.id, c.status])), 'UI 12 statuses exactly match the API snapshot');
      assert.equal(ui.overflowDesktop, false, 'desktop V7 Controls has no horizontal overflow');

      // Mobile viewport: same state still readable without horizontal overflow.
      await page.setViewportSize({ width: 390, height: 844 });
      await sleep(150);
      const mobileOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
      assert.equal(mobileOverflow, false, 'mobile V7 Controls has no horizontal overflow');
      await page.setViewportSize({ width: 1440, height: 900 });
      await sleep(150);

      // Recheck button → real POST and pure diff rendered.
      const [recheckResponse] = await Promise.all([
        page.waitForResponse((res) => res.url() === `${base}/api/v1/v7/readiness/recheck` && res.request().method() === 'POST', { timeout: 30000 }),
        page.locator('[data-v7-readiness-recheck]').click(),
      ]);
      assert.equal(recheckResponse.status(), 200);
      const recheckBody = (await recheckResponse.json()).readiness;
      assert.ok(recheckBody.recheck && Array.isArray(recheckBody.recheck.changed));
      await page.waitForSelector('[data-v7-readiness-recheck="1"]', { state: 'visible', timeout: 20000 });

      const unexpectedServer = serverErrors.filter((line) => !/^503 .*\/api\/v1\/updates\/status$/.test(line));
      assert.deepEqual(unexpectedServer, [], 'no unexpected failed HTTP responses');
      assert.deepEqual(pageErrors, [], 'no page errors');
      assert.deepEqual(failedRequests, [], 'no failed requests');
      const baselineConsole = 'Failed to load resource: the server responded with a status of 503 (Service Unavailable)';
      assert.deepEqual(consoleErrors.filter((text) => text !== baselineConsole), [], 'no unexpected console errors');

      EVIDENCE.ui = {
        executed: true, browser: browser.version(), headless: true,
        hostFacts: 'live OS probe (no v7HostResourceFacts override)',
        auth: 'real loopback IdP owner session through the browser sign-in flow',
        checkCount: ui.checkCount, allowed: ui.allowed, supervised: ui.supervised,
        uiChecks: ui.checks, apiChecks: Object.fromEntries(browserApiReadiness.checks.map((c) => [c.id, c.status])),
        apiUnattendedAllowed: browserApiReadiness.unattendedAllowed,
        apiUnattendedReasonCode: browserApiReadiness.unattendedReasonCode,
        recheck: { status: recheckResponse.status(), changed: recheckBody.recheck.changed.length, unchanged: recheckBody.recheck.unchanged },
        overflow: { desktop: ui.overflowDesktop, mobile: mobileOverflow },
        viewports: ['1440x900', '390x844'],
        baselineConsoleTolerated: baselineConsole,
      };
    } finally {
      try { if (context) await context.close(); } catch { /* ignore */ }
      try { if (browser) await browser.close(); } catch { /* ignore */ }
      try { if (server) await new Promise((res) => { server.close(res); server.closeAllConnections?.(); }); } catch { /* ignore */ }
      try { await closeRuntime(ctx, { remove: true }); } catch { /* ignore */ }
    }
  });
});
