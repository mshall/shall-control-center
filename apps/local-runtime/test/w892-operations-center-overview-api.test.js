// W892 — Operations Center Wave 1/2 owner-only global read-only overview API.
//
// Synthetic only: temp SQLite files under tmpdir, a loopback test IdP, a
// supplied storage admission policy/snapshot/inventory (the real policy-root
// scanner is never invoked here) and synthetic ids/names. No network, Kiorly,
// credentials, spend, deploy or mutation of a real runtime is involved.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createApp } from '../src/app.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import {
  OPERATIONS_OVERVIEW_PATH,
  OPERATIONS_OVERVIEW_SCHEMA,
  OPERATIONS_OVERVIEW_SECTION_KEYS,
  OPERATIONS_OVERVIEW_SOURCE_SECTIONS,
  OPERATIONS_OVERVIEW_VERSION,
  createOperationsCenterOverviewHandler,
  summarizeStorageAdmissionReport,
} from '../src/operationsCenterOverview.js';

const PATH = OPERATIONS_OVERVIEW_PATH;
const GIB = 1024 ** 3;
const HOUR = 60 * 60 * 1000;
const iso = (ms) => new Date(ms).toISOString();

const CLIENT_ID = '1234567890-w892ops.apps.googleusercontent.com';
// Synthetic, non-live local test IdP secret (assembled from parts).
const CLIENT_SECRET = ['w892', 'ops', 'test-only-secret'].join('-');
const REDIRECT_URI = 'http://127.0.0.1:43192/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-owner-w892ops', email: 'w892ops-owner@example.invalid', email_verified: true,
  name: 'W892 Ops Owner', picture: 'https://example.invalid/w892ops-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-second-w892ops', email: 'w892ops-second@example.invalid', email_verified: true,
  name: 'W892 Ops Second', picture: 'https://example.invalid/w892ops-second.png',
});
const AUTH_ENV = Object.freeze({
  SHALL_GOOGLE_CLIENT_ID: CLIENT_ID,
  SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
  SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI,
  SHALL_AUTH_TEST_IDP: '1',
  SHALL_AUTH_TEST_DATA: '1',
});

// Server-owned storage admission fixtures. One policy category, one measured
// category in the supplied inventory, so a healthy read is complete/known.
const STORAGE_SNAPSHOT = Object.freeze({ totalBytes: 100 * GIB, freeBytes: 40 * GIB });
const STORAGE_POLICY = Object.freeze({
  schema: 'shall.storagePolicy.v1',
  version: 1,
  defaultDevice: 'device-synthetic',
  notes: 'W892_PRIVATE_POLICY_NOTE never emitted',
  devices: {
    'device-synthetic': {
      label: 'W892 synthetic device',
      role: 'local',
      budgetBytes: 100 * GIB,
      minFreeBytes: 20 * GIB,
      pressure: { warnFreeBytes: 45 * GIB, criticalFreeBytes: 30 * GIB, emergencyFreeBytes: 15 * GIB },
      admissionBlockAtOrAbove: 'warn',
      note: 'W892_PRIVATE_DEVICE_NOTE never emitted',
      categories: {
        'local-ai-models': {
          label: 'W892 synthetic local models', capBytes: 10 * GIB, reservedBytes: 1 * GIB,
          evictable: true, roots: [],
        },
      },
    },
  },
});
const COMPLETE_INVENTORY = Object.freeze({
  categories: { 'local-ai-models': { bytes: 5 * GIB, measured: true } },
});

function setCookieValue(response, name) {
  for (const line of response.headers.getSetCookie()) {
    const [pair] = line.split(';');
    const eq = pair.indexOf('=');
    if (pair.slice(0, eq).trim() === name) return pair.slice(eq + 1).trim();
  }
  return null;
}

async function httpCall(app, method, path, { cookie, body, headers = {} } = {}) {
  const init = { method, headers: { ...headers } };
  if (cookie) init.headers.cookie = cookie;
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const response = await app.request(`http://localhost${path}`, init);
  const text = await response.text();
  let parsed = null;
  try { parsed = text ? JSON.parse(text) : null; } catch { parsed = null; }
  return { status: response.status, body: parsed, text, headers: response.headers };
}

async function signIn(app, { params = {} } = {}) {
  const start = await httpCall(app, 'POST', '/api/v1/auth/google/start', { body: { returnTo: '/v3' } });
  assert.equal(start.status, 200, `auth start failed: ${start.text.slice(0, 300)}`);
  const binding = setCookieValue(start, 'shall_auth_binding');
  assert.ok(binding, 'auth start must set a binding cookie');
  const authorizeUrl = new URL(start.body.authorizationUrl);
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
      verifiedAt: new Date().toISOString(), method: 'w892-synthetic-test-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId, issuer: ISSUER, subject, idempotencyKey: `w892-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w892-synthetic-test-identity' },
  });
}

function tableNames(db) {
  return db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all().map((row) => row.name);
}

// Full row-level footprint of every data table (all rows, all columns). The
// auth layer alone slides last_seen_at / idle_expires_at on shall_account_sessions
// for each authenticated request, so those rows are excluded and only the
// session row count is pinned here.
function dataFootprint(db) {
  const names = tableNames(db).filter((name) => name !== 'shall_account_sessions' && !name.startsWith('sqlite_'));
  const rows = {};
  for (const name of names) {
    const safe = `"${String(name).replace(/"/g, '""')}"`;
    try { rows[name] = db.prepare(`SELECT * FROM ${safe} ORDER BY rowid`).all(); }
    catch { rows[name] = db.prepare(`SELECT * FROM ${safe}`).all(); }
  }
  const sessionCount = db.prepare('SELECT COUNT(*) AS c FROM shall_account_sessions').get().c;
  return JSON.stringify({ rows, sessionCount });
}

async function withOverviewRuntime(run, { storage = {} } = {}) {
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

    dir = mkdtempSync(join(tmpdir(), 'shall-w892-ops-overview-'));
    const clock = { now: Date.now() };
    runtime = createApp({
      dbPath: join(dir, 'runtime.sqlite'), dataDir: dir, autoStartScheduler: false,
      authTestIdp: provider, v7Now: () => clock.now, v7HostResourceFacts: () => ({}),
      v7WatchdogTickMs: 0,
      pluginConnectionVaultFactory: () => { throw new Error('W892 keychain-free test: plugin credential vault must never be created'); },
      storageAdmissionPolicy: STORAGE_POLICY,
      storageAdmissionSnapshot: STORAGE_SNAPSHOT,
      storageAdmissionInventory: COMPLETE_INVENTORY,
      storageAdmissionScan: false,
      ...storage,
    });
    const { app, db, bootstrap } = runtime;

    await linkIdentity(runtime, { subject: OWNER_USER.sub });
    const owner = await signIn(app);
    const ownerRow = db.prepare('SELECT tenant_id FROM users WHERE id = ?').get(bootstrap.owner.id);
    db.prepare("INSERT INTO organizations (id, tenant_id, name) VALUES ('o_w892ops_second', ?, 'W892 Second Org')")
      .run(ownerRow.tenant_id);
    db.prepare("INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES ('u_w892ops_second', ?, ?, 'W892 Second', 'org_owner', 'active')")
      .run(ownerRow.tenant_id, SECOND_USER.email);
    db.prepare("INSERT INTO org_members (org_id, user_id, org_role) VALUES ('o_w892ops_second', 'u_w892ops_second', 'org_owner')").run();
    db.prepare("INSERT INTO workspaces (id, org_id, name) VALUES ('w_w892ops_second', 'o_w892ops_second', 'W892 Second Workspace')").run();
    await linkIdentity(runtime, { subject: SECOND_USER.sub, ownerUserId: 'u_w892ops_second' });
    const second = await signIn(app, { params: { test_user: '1' } });

    return await run({ runtime, app, db, bootstrap, dir, clock, owner, second });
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

function assertEnvelope(body, nowIso) {
  assert.equal(body.schema, OPERATIONS_OVERVIEW_SCHEMA);
  assert.equal(body.schema, 'shall.operationsCenter.overview.v1');
  assert.equal(body.version, OPERATIONS_OVERVIEW_VERSION);
  assert.deepEqual(body.route, { method: 'GET', path: PATH });
  assert.equal(body.readOnly, true);
  assert.equal(body.sideEffects, false);
  assert.equal(body.actionsAvailable, false);
  assert.deepEqual(body.automaticActions, []);
  assert.equal(body.asOf, nowIso);
  assert.equal(body.generatedAt, nowIso);
  assert.equal(body.scope.kind, 'instance-owner');
  assert.equal(body.scope.readOnly, true);
  assert.equal(body.scope.crossWorkspace, false);
  assert.equal(body.scope.ownerWide, true);
  assert.deepEqual(Object.keys(body.sections), [...OPERATIONS_OVERVIEW_SECTION_KEYS]);
}

function assertSectionCommon(section, key) {
  assert.equal(typeof section.available, 'boolean', `${key}.available`);
  assert.ok(['ok', 'unavailable', 'not_included'].includes(section.status), `${key}.status`);
  assert.equal(typeof section.source, 'object', `${key}.source`);
  assert.equal(typeof section.source.path === 'string' || section.source.path === null, true, `${key}.source.path`);
  assert.equal(typeof section.source.authority, 'string', `${key}.source.authority`);
  assert.equal(typeof section.source.mechanism, 'string', `${key}.source.mechanism`);
  assert.equal(section.authority, section.source.authority);
  assert.equal(section.scope.readOnly, true, `${key}.scope.readOnly`);
  assert.equal(section.scope.crossWorkspace, false, `${key}.scope.crossWorkspace`);
  assert.ok(['fresh', 'stale', 'unknown'].includes(section.freshness.state), `${key}.freshness.state`);
  assert.equal(typeof section.freshness.evaluatedAt, 'string');
  assert.equal(typeof section.freshness.basis, 'string');
  if (section.available) {
    assert.equal(section.status, 'ok');
    assert.equal(section.reason, null);
    assert.equal(typeof section.asOf, 'string');
    assert.ok(Number.isFinite(Date.parse(section.asOf)), `${key}.asOf must be ISO`);
    assert.equal(typeof section.data, 'object');
  } else {
    assert.equal(section.data, null);
    assert.equal(section.asOf, null);
    assert.equal(section.freshness.state, 'unknown');
    assert.equal(typeof section.reason.code, 'string');
    assert.equal(typeof section.reason.message, 'string');
    assert.ok(section.reason.message.length > 0 && section.reason.message.length < 240);
  }
}

test('W892 overview HTTP: auth 401/403, GET/HEAD only, strict no-query/path, real empty zeros, deterministic envelope, no-store', async () => {
  await withOverviewRuntime(async ({ app, clock, owner, second }) => {
    // --- central owner gate before any overview data -------------------------
    let res = await httpCall(app, 'GET', PATH);
    assert.equal(res.status, 401);
    assert.equal(res.body.code, 'auth/not-signed-in');
    assert.equal(res.body.sections, undefined);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.ok(!res.text.includes(OPERATIONS_OVERVIEW_SCHEMA));

    res = await httpCall(app, 'HEAD', PATH);
    assert.equal(res.status, 401);
    assert.equal(res.text, '');

    res = await httpCall(app, 'GET', PATH, { cookie: second.cookie });
    assert.equal(res.status, 403);
    assert.equal(res.body.code, 'authz/route-not-wired');
    assert.equal(res.body.sections, undefined);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.ok(!res.text.includes(OPERATIONS_OVERVIEW_SCHEMA));

    res = await httpCall(app, 'HEAD', PATH, { cookie: second.cookie });
    assert.equal(res.status, 403);
    assert.equal(res.text, '');

    res = await httpCall(app, 'POST', PATH, { cookie: second.cookie, body: {} });
    assert.equal(res.status, 403, 'non-owner is denied before any method branch');

    // --- strict no-query: every non-empty query string is rejected, no data ---
    for (const query of ['?workspaceId=w_any', '?limit=1', '?foo', '?=x', '?a=1&a=2', '?projectId=']) {
      res = await httpCall(app, 'GET', `${PATH}${query}`, { cookie: owner.cookie });
      assert.equal(res.status, 400, query);
      assert.equal(res.body.code, 'operations_overview/invalid_query');
      assert.equal(res.body.sections, undefined);
      assert.equal(res.body.data, undefined);
      assert.equal(res.headers.get('cache-control'), 'no-store');
      assert.ok(!res.text.includes(OPERATIONS_OVERVIEW_SCHEMA));
    }
    res = await httpCall(app, 'HEAD', `${PATH}?x=1`, { cookie: owner.cookie });
    assert.equal(res.status, 400);
    assert.equal(res.text, '');

    // --- GET only: owner non-GET is not registered; path variants are 404 ----
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
      res = await httpCall(app, method, PATH, { cookie: owner.cookie, body: {} });
      assert.equal(res.status, 404, `${method} must not be registered`);
      assert.ok(!res.text.includes(OPERATIONS_OVERVIEW_SCHEMA));
    }
    for (const suffix of ['/', '/extra', '%2Fextra', ';x=1', '%3Fx=1']) {
      res = await httpCall(app, 'GET', `${PATH}${suffix}`, { cookie: owner.cookie });
      assert.equal(res.status, 404, `path variant ${suffix}`);
      assert.ok(!res.text.includes(OPERATIONS_OVERVIEW_SCHEMA));
    }
    res = await httpCall(app, 'GET', '/api/v1/v7/operations/Overview', { cookie: owner.cookie });
    assert.equal(res.status, 404);

    // --- owner empty runtime: authoritative zeros, all source sections available
    const nowIso = iso(clock.now);
    res = await httpCall(app, 'GET', PATH, { cookie: owner.cookie });
    assert.equal(res.status, 200, res.text.slice(0, 500));
    assert.equal(res.headers.get('cache-control'), 'no-store');
    const body = res.body;
    assertEnvelope(body, nowIso);
    for (const key of OPERATIONS_OVERVIEW_SECTION_KEYS) assertSectionCommon(body.sections[key], key);
    assert.equal(body.overall.status, 'complete');
    assert.equal(body.overall.availableSections, 7);
    assert.ok(res.text.length < 20_000, `overview payload must stay bounded (got ${res.text.length} bytes)`);
    assert.equal(body.overall.totalSections, 7);
    assert.deepEqual(body.overall.unavailableSections, []);
    assert.deepEqual(body.overall.notIncludedSections, ['tokenCost']);

    const health = body.sections.systemHealth;
    assert.equal(health.available, true);
    assert.equal(health.freshness.state, 'fresh');
    assert.equal(health.source.path, '/api/v1/health');
    assert.equal(health.source.authority, 'runtime-health-identity');
    assert.equal(health.data.status, 'ok');
    assert.equal(health.data.app, 'Vanthor');
    assert.equal(health.data.version, '0.1.0');
    assert.equal(typeof health.data.dataProfileId, 'string');

    const compute = body.sections.computeNodes;
    assert.equal(compute.available, true);
    assert.equal(compute.freshness.state, 'unknown');
    assert.equal(compute.freshness.basis, 'no-compute-nodes-registered');
    for (const key of ['total', 'enrolled', 'online', 'degraded', 'offline', 'unknown', 'paused', 'revoked', 'stale', 'freshHeartbeats', 'missingHeartbeats', 'invalidHeartbeats']) {
      assert.equal(compute.data[key], 0, `compute.${key} must be a real zero`);
    }
    assert.equal(compute.data.lastHeartbeatAt, null);

    const storage = body.sections.storageAdmission;
    assert.equal(storage.available, true);
    assert.equal(storage.freshness.state, 'fresh');
    assert.equal(storage.source.path, '/api/v1/v7/storage/admission');
    assert.equal(storage.data.snapshot.totalBytes, 100 * GIB);
    assert.equal(storage.data.snapshot.freeBytes, 40 * GIB);
    assert.equal(storage.data.snapshot.usedBytes, 60 * GIB);
    assert.equal(storage.data.snapshot.usedRatio, 0.6);
    assert.equal(storage.data.snapshot.capturedAt, nowIso);
    assert.equal(storage.data.snapshot.source, 'fs.statfs');
    assert.equal(storage.data.pressure.level, 'warn');
    assert.ok(storage.data.pressure.reasons.includes('warn-free-bytes'));
    assert.equal(storage.data.inventory.source, 'supplied');
    assert.equal(storage.data.inventory.supplied, true);
    assert.equal(storage.data.inventory.measuredCategories, 1);
    assert.equal(storage.data.inventory.categoryCount, 1);
    assert.equal(storage.data.inventory.complete, true);
    assert.equal(storage.data.inventory.truncated, false);
    assert.equal(storage.data.inventory.scannerFailed, false);
    assert.deepEqual(storage.data.inventory.usage, { state: 'known', reason: null });

    const models = body.sections.models;
    assert.equal(models.available, true);
    assert.equal(models.freshness.state, 'fresh');
    for (const key of ['total', 'ollamaCount', 'ollamaActive', 'ollamaQualified', 'ollamaDisabled', 'ollamaOther', 'localAdmitted', 'localOther', 'otherSource']) {
      assert.equal(models.data[key], 0, `models.${key} must be a real zero`);
    }
    assert.equal(models.data.catalogStatesOnly, true);
    assert.equal(models.data.qualificationEvaluated, false);

    const mission = body.sections.missionWork;
    assert.equal(mission.available, true);
    assert.equal(mission.freshness.state, 'fresh');
    assert.equal(mission.data.rowCount, 0);
    assert.ok(Object.keys(mission.data.byState).length > 0);
    assert.ok(Object.values(mission.data.byState).every((count) => count === 0));
    assert.equal(mission.data.runningPromptRuns, 0);
    assert.equal(mission.data.runningPromptRunsAvailable, true);
    assert.equal(mission.data.rowsNeedingAction, 0);
    assert.equal(mission.data.pendingOwnerDecisions, 0);
    assert.equal(mission.data.completedGoals, 0);

    const governance = body.sections.governance;
    assert.equal(governance.available, true);
    assert.equal(governance.freshness.state, 'fresh');
    assert.equal(governance.data.status, 'nominal');
    assert.equal(governance.data.findingCount, 0);
    assert.equal(governance.data.critical, 0);
    assert.equal(governance.data.warning, 0);
    assert.equal(governance.data.info, 0);
    assert.deepEqual(governance.data.bySeverity, { critical: 0, warning: 0, info: 0 });
    assert.equal(governance.data.pendingApprovals, 0);
    assert.equal(governance.data.activeEmergencyStops, 0);
    assert.equal(governance.data.stopControlDisplay, 'active');
    assert.deepEqual(governance.data.findings, []);
    assert.equal(governance.asOf, nowIso);

    const approvals = body.sections.approvals;
    assert.equal(approvals.available, true);
    assert.equal(approvals.freshness.state, 'fresh');
    assert.equal(approvals.data.total, 0);
    assert.deepEqual(approvals.data.counts, { pending: 0, approved: 0, rejected: 0, expired: 0, invalidated: 0, other: 0 });
    for (const status of ['pending', 'approved', 'rejected', 'expired', 'invalidated', 'other']) {
      assert.equal(approvals.data[status], 0, `approvals.${status} must be a real zero`);
    }
    assert.equal(approvals.data.statusBasis, 'stored-read-only');
    assert.equal(approvals.data.expirySweepPerformed, false);

    const tokenCost = body.sections.tokenCost;
    assert.equal(tokenCost.available, false);
    assert.equal(tokenCost.status, 'not_included');
    assert.equal(tokenCost.data, null);
    assert.equal(tokenCost.reason.code, 'not_included');
    assert.equal(tokenCost.source.authority, 'not-collected');
    assert.equal(tokenCost.scope.kind, 'not-included');
    assert.equal(tokenCost.freshness.state, 'unknown');
    assert.ok(!('total' in tokenCost && typeof tokenCost.total === 'number'), 'token/cost must never be a fabricated zero');

    // No raw dataDir / secrets in the serialized response.
    assert.ok(!res.text.includes('dataDir'));
    assert.ok(!res.text.includes('workerToken'));
    assert.ok(!res.text.includes('payload_hash'));
    assert.ok(!res.text.includes('W892_PRIVATE_POLICY_NOTE'));
    assert.ok(!res.text.includes('W892_PRIVATE_DEVICE_NOTE'));

    // --- HEAD mirrors GET status/headers with an empty body -------------------
    res = await httpCall(app, 'HEAD', PATH, { cookie: owner.cookie });
    assert.equal(res.status, 200);
    assert.equal(res.text, '');
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.ok((res.headers.get('content-type') ?? '').includes('application/json'));

    // --- deterministic same-clock response ------------------------------------
    const first = await httpCall(app, 'GET', PATH, { cookie: owner.cookie });
    const repeat = await httpCall(app, 'GET', PATH, { cookie: owner.cookie });
    assert.equal(first.status, 200);
    assert.equal(repeat.status, 200);
    assert.deepEqual(first.body, repeat.body);
    assert.deepEqual(first.body, body);
  });
});

test('W892 overview populated runtime: sections match authoritative services row-for-row, expiry not swept, zero writes, no secret/content leak', async () => {
  await withOverviewRuntime(async ({ runtime, app, db, bootstrap, dir, clock, owner }) => {
    const ownerId = bootstrap.owner.id;

    // --- synthetic seed (temp runtime only) ----------------------------------
    for (const [id, source, identifier, lifecycle] of [
      ['m_w892_ollama_active', 'ollama', 'w892-synth:active', 'active'],
      ['m_w892_ollama_qualified', 'ollama', 'w892-synth:qualified', 'qualified'],
      ['m_w892_ollama_disabled', 'ollama', 'w892-synth:disabled', 'disabled'],
      ['m_w892_ollama_discovered', 'ollama', 'w892-synth:discovered', 'discovered'],
      ['m_w892_other_active', 'openai', 'w892-other:active', 'active'],
    ]) db.prepare('INSERT INTO models (id, source, identifier, lifecycle) VALUES (?,?,?,?)').run(id, source, identifier, lifecycle);

    const compute = runtime.computeNetwork;
    const nodeOnline = compute.registerNode({ ownerUserId: ownerId, name: 'W892 Synth Node Online', os: 'macOS', arch: 'arm64' });
    compute.heartbeatNode(nodeOnline.id, { networkHealth: 'online' });
    const nodeDegraded = compute.registerNode({ ownerUserId: ownerId, name: 'W892 Synth Node Degraded', os: 'macOS', arch: 'arm64' });
    compute.heartbeatNode(nodeDegraded.id, { networkHealth: 'degraded' });
    const nodeOffline = compute.registerNode({ ownerUserId: ownerId, name: 'W892 Synth Node Offline', os: 'Linux', arch: 'x64' });
    compute.heartbeatNode(nodeOffline.id, { networkHealth: 'offline' });
    const nodeStale = compute.registerNode({ ownerUserId: ownerId, name: 'W892 Synth Node Stale', os: 'Linux', arch: 'x64' });
    compute.heartbeatNode(nodeStale.id, { networkHealth: 'online' });
    // Raw network_health stays 'online' but the stale-heartbeat projection must
    // count it offline + stale (never assume the stored heartbeat is fresh).
    db.prepare('UPDATE compute_nodes SET last_heartbeat_at = ? WHERE id = ?')
      .run(iso(Date.now() - 2 * HOUR), nodeStale.id);
    const nodePaused = compute.registerNode({ ownerUserId: ownerId, name: 'W892 Synth Node Paused', os: 'macOS', arch: 'arm64' });
    compute.setNodeStatus(nodePaused.id, { status: 'paused' });

    let res = await httpCall(app, 'POST', '/api/v1/projects', {
      cookie: owner.cookie, body: { name: 'W892 synthetic project', workspaceId: bootstrap.workspaceId },
    });
    assert.equal(res.status, 201, res.text.slice(0, 300));
    const projectId = res.body.project.id;
    for (const [title, activate] of [
      ['TOP_SECRET_GOAL_TITLE_W892 active', true],
      ['TOP_SECRET_GOAL_TITLE_W892 draft', false],
    ]) {
      res = await httpCall(app, 'POST', '/api/v1/goals', {
        cookie: owner.cookie,
        body: {
          workspaceId: bootstrap.workspaceId, projectId, title,
          objective: `${title} objective (synthetic evidence only)`, priority: 'normal',
          acceptanceCriteria: [{ id: 'c1', text: 'Synthetic acceptance criterion for the W892 overview fixture' }],
        },
      });
      assert.equal(res.status, 201, `goal create failed: ${res.text.slice(0, 300)}`);
      if (activate) {
        res = await httpCall(app, 'POST', `/api/v1/goals/${encodeURIComponent(res.body.goal.id)}/activate`, {
          cookie: owner.cookie, body: {},
        });
        assert.equal(res.status, 200, `goal activate failed: ${res.text.slice(0, 300)}`);
      }
    }

    db.prepare('INSERT INTO prompt_runs (id, project_id, prompt_text, title, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?)')
      .run('pr_w892_running', projectId, 'TOP_SECRET_PROMPT_TEXT_W892', 'TOP_SECRET_PROMPT_TITLE_W892', 'running', iso(clock.now), iso(clock.now));

    const future = iso(Date.now() + HOUR);
    const past = iso(Date.now() - HOUR);
    const insertApproval = db.prepare(`INSERT INTO approvals
      (id, kind, scope, scope_id, payload_hash, status, requested_by, decided_by, decided_at, expires_at)
      VALUES (?,?,?,?,?,?,?,?,?,?)`);
    insertApproval.run('ap_w892_pending', 'tool.call', 'project', projectId, 'hash_w892_secret_pending', 'pending', ownerId, null, null, future);
    // Stored pending with an already-past expiry: the overview must count the
    // stored status and must NOT sweep it to expired.
    insertApproval.run('ap_w892_pending_overdue', 'tool.call', 'project', projectId, 'hash_w892_secret_overdue', 'pending', ownerId, null, null, past);
    insertApproval.run('ap_w892_approved', 'project_export', 'project', projectId, 'hash_w892_secret_approved', 'approved', ownerId, ownerId, iso(clock.now), future);
    insertApproval.run('ap_w892_rejected', 'documentation_review', 'project', projectId, 'hash_w892_secret_rejected', 'rejected', ownerId, ownerId, iso(clock.now), future);
    insertApproval.run('ap_w892_expired', 'tool.call', 'project', projectId, 'hash_w892_secret_expired', 'expired', ownerId, null, null, past);
    insertApproval.run('ap_w892_invalidated', 'documentation_review', 'project', projectId, 'hash_w892_secret_invalidated', 'invalidated', ownerId, null, null, future);

    // --- authoritative ground truth from the existing owner GET routes --------
    const gt = {};
    for (const [key, route] of Object.entries({
      health: '/api/v1/health', compute: '/api/v1/compute/nodes', models: '/api/v1/models',
      mission: '/api/v1/v7/mission-control', governance: '/api/v1/v7/governance/diagnostics',
      storage: '/api/v1/v7/storage/admission',
    })) {
      const response = await httpCall(app, 'GET', route, { cookie: owner.cookie });
      assert.equal(response.status, 200, `ground truth ${route}: ${response.text.slice(0, 300)}`);
      gt[key] = response.body;
    }
    const gtNodes = gt.compute.nodes;
    const enrolledNodes = gtNodes.filter((node) => node.status === 'enrolled');
    const gtCounts = {
      total: gtNodes.length,
      enrolled: enrolledNodes.length,
      online: enrolledNodes.filter((node) => node.networkHealth === 'online').length,
      degraded: enrolledNodes.filter((node) => node.networkHealth === 'degraded').length,
      offline: enrolledNodes.filter((node) => node.networkHealth === 'offline').length,
      unknown: enrolledNodes.filter((node) => node.networkHealth === 'unknown').length,
      paused: gtNodes.filter((node) => node.status === 'paused').length,
      revoked: gtNodes.filter((node) => node.status === 'revoked').length,
      stale: enrolledNodes.filter((node) => node.heartbeatStale === true).length,
      freshHeartbeats: enrolledNodes.filter((node) => node.heartbeatStatus === 'fresh').length,
    };
    assert.deepEqual(
      [gtCounts.total, gtCounts.enrolled, gtCounts.online, gtCounts.degraded, gtCounts.offline, gtCounts.paused, gtCounts.stale],
      [5, 4, 1, 1, 2, 1, 1],
      'synthetic compute ground truth: stale raw-online node is projected offline + stale',
    );
    const gtModelCounts = { total: gt.models.models.length, ollamaCount: 0, ollamaActive: 0, ollamaQualified: 0, ollamaDisabled: 0, ollamaOther: 0, localAdmitted: 0, localOther: 0, otherSource: 0 };
    for (const model of gt.models.models) {
      if (model.source === 'ollama') {
        gtModelCounts.ollamaCount += 1;
        if (model.lifecycle === 'active') gtModelCounts.ollamaActive += 1;
        else if (model.lifecycle === 'qualified') gtModelCounts.ollamaQualified += 1;
        else if (model.lifecycle === 'disabled') gtModelCounts.ollamaDisabled += 1;
        else gtModelCounts.ollamaOther += 1;
      } else gtModelCounts.otherSource += 1;
    }
    gtModelCounts.localAdmitted = gtModelCounts.ollamaActive + gtModelCounts.ollamaQualified;
    gtModelCounts.localOther = gtModelCounts.ollamaCount - gtModelCounts.localAdmitted;

    const storedApprovalCounts = db.prepare('SELECT status, COUNT(*) AS count FROM approvals GROUP BY status').all();
    const gtApprovalCounts = { pending: 0, approved: 0, rejected: 0, expired: 0, invalidated: 0, other: 0 };
    for (const row of storedApprovalCounts) gtApprovalCounts[row.status] = row.count;
    assert.deepEqual(gtApprovalCounts, { pending: 2, approved: 1, rejected: 1, expired: 1, invalidated: 1, other: 0 });

    // --- read-only footprint BEFORE any overview read -------------------------
    const auditBefore = db.prepare('SELECT COUNT(*) AS c FROM audit_events').get().c;
    const overdueBefore = db.prepare('SELECT status FROM approvals WHERE id = ?').get('ap_w892_pending_overdue');
    assert.equal(overdueBefore.status, 'pending');
    const footprintBefore = dataFootprint(db);

    // --- the overview read ----------------------------------------------------
    const nowIso = iso(clock.now);
    res = await httpCall(app, 'GET', PATH, { cookie: owner.cookie });
    assert.equal(res.status, 200, res.text.slice(0, 500));
    assert.equal(res.headers.get('cache-control'), 'no-store');
    const body = res.body;
    assertEnvelope(body, nowIso);
    for (const key of OPERATIONS_OVERVIEW_SECTION_KEYS) assertSectionCommon(body.sections[key], key);
    assert.equal(body.overall.status, 'complete');
    assert.equal(body.overall.availableSections, 7);

    // System health equals the live health identity (safe subset only).
    const health = body.sections.systemHealth;
    assert.equal(health.data.status, gt.health.status);
    assert.equal(health.data.app, gt.health.app);
    assert.equal(health.data.version, gt.health.version);
    assert.equal(health.data.dataProfileId, gt.health.dataProfile.id);

    // Compute node summary equals the derived ground truth; stale raw-online is offline.
    const computeData = body.sections.computeNodes.data;
    for (const key of Object.keys(gtCounts)) assert.equal(computeData[key], gtCounts[key], `compute.${key} vs ground truth`);
    assert.equal(computeData.lastHeartbeatAt, gtNodes.map((node) => node.lastHeartbeatAt).filter(Boolean).sort().at(-1));
    assert.equal(body.sections.computeNodes.freshness.state, 'fresh');
    assert.equal(computeData.online, 1);
    assert.equal(computeData.offline, 2);
    assert.equal(computeData.stale, 1);

    // Storage admission matches the existing route's report.
    const storage = body.sections.storageAdmission.data;
    assert.equal(storage.snapshot.freeBytes, gt.storage.snapshot.freeBytes);
    assert.equal(storage.snapshot.totalBytes, gt.storage.snapshot.totalBytes);
    assert.equal(storage.snapshot.usedBytes, gt.storage.snapshot.usedBytes);
    assert.equal(storage.snapshot.usedRatio, gt.storage.snapshot.usedRatio);
    assert.equal(storage.pressure.level, gt.storage.pressure.level);
    assert.deepEqual(storage.pressure.reasons, gt.storage.pressure.reasons.slice(0, 4));
    assert.equal(storage.inventory.source, gt.storage.inventory.source);
    assert.equal(storage.inventory.measuredCategories, gt.storage.inventory.measuredCategories);
    assert.equal(storage.inventory.categoryCount, gt.storage.inventory.categoryCount);
    assert.equal(storage.inventory.complete, true);
    assert.deepEqual(storage.inventory.usage, { state: 'known', reason: null });

    // Model catalog counts follow the same ollama active/qualified rule.
    const modelData = body.sections.models.data;
    for (const key of Object.keys(gtModelCounts)) assert.equal(modelData[key], gtModelCounts[key], `models.${key} vs ground truth`);
    assert.equal(modelData.total, 5);
    assert.equal(modelData.ollamaCount, 4);
    assert.equal(modelData.ollamaActive, 1);
    assert.equal(modelData.ollamaQualified, 1);
    assert.equal(modelData.ollamaDisabled, 1);
    assert.equal(modelData.ollamaOther, 1);
    assert.equal(modelData.localAdmitted, 2);
    assert.equal(modelData.localOther, 2);
    assert.equal(modelData.otherSource, 1);
    assert.equal(modelData.catalogStatesOnly, true);

    // Mission/work matches the existing Mission Control projection.
    const mission = body.sections.missionWork.data;
    assert.equal(mission.rowCount, gt.mission.summary.rowCount);
    assert.equal(mission.rowCount, 2);
    const sortedByState = Object.fromEntries(Object.entries(gt.mission.summary.byState).sort(([a], [b]) => a.localeCompare(b)));
    assert.deepEqual(mission.byState, sortedByState);
    assert.equal(mission.byState.active, 1);
    assert.equal(mission.byState.draft, 1);
    assert.equal(mission.runningPromptRuns, gt.mission.runtime.sources.runningPromptRuns);
    assert.equal(mission.runningPromptRuns, 1);
    assert.equal(mission.runningPromptRunsAvailable, true);
    assert.equal(mission.rowsNeedingAction, gt.mission.summary.rowsNeedingAction);
    assert.equal(mission.pendingOwnerDecisions, gt.mission.summary.pendingOwnerDecisions);
    assert.equal(mission.completedGoals, gt.mission.summary.completedGoals);
    assert.equal(mission.generatedAt, gt.mission.generatedAt);

    // Governance matches the existing diagnostics report summary/findings.
    const gov = body.sections.governance.data;
    const gtGov = gt.governance.summary;
    assert.equal(gov.status, gtGov.status);
    assert.equal(gov.findingCount, gtGov.findingCount);
    assert.equal(gov.critical, gtGov.bySeverity.critical);
    assert.equal(gov.warning, gtGov.bySeverity.warning);
    assert.equal(gov.info, gtGov.bySeverity.info);
    assert.equal(gov.pendingApprovals, gtGov.pendingEffectiveApprovalCount);
    // Effective = stored pending minus overdue pending (1 of the 2 stored pending
    // rows is already past expiry); the approvals section still reports the real
    // stored pending count of 2 and never sweeps the overdue row.
    assert.equal(gov.pendingApprovals, 1);
    assert.equal(gov.activeEmergencyStops, gtGov.activeEmergencyStopCount);
    assert.equal(gov.stopControlDisplay, gtGov.stopControlDisplay);
    assert.equal(gov.stopped, gtGov.stopped);
    assert.equal(gov.effectiveAuthority, gtGov.effectiveBudgetAuthority);
    assert.deepEqual(gov.unavailableSections, gtGov.unavailableSections);
    assert.deepEqual(gov.findings, gt.governance.findings.slice(0, 3).map((finding) => ({ severity: finding.severity, code: finding.code })));
    assert.equal(gov.asOf, gt.governance.asOf);

    // Approvals: exact stored counts including the zero-filled statuses, and the
    // overdue pending row is still pending (no ApprovalService.list sweep ran).
    const approvalData = body.sections.approvals.data;
    assert.equal(approvalData.total, 6);
    for (const status of ['pending', 'approved', 'rejected', 'expired', 'invalidated', 'other']) {
      assert.equal(approvalData[status], gtApprovalCounts[status], `approvals.${status}`);
      assert.equal(approvalData.counts[status], gtApprovalCounts[status], `approvals.counts.${status}`);
    }
    assert.equal(approvalData.expirySweepPerformed, false);
    assert.equal(db.prepare('SELECT status FROM approvals WHERE id = ?').get('ap_w892_pending_overdue').status, 'pending');

    // --- zero writes / zero audit mutation ------------------------------------
    assert.equal(dataFootprint(db), footprintBefore, 'overview GET must not change any data row or add/remove a session');
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM audit_events').get().c, auditBefore, 'overview GET must not write audit_events');
    res = await httpCall(app, 'HEAD', PATH, { cookie: owner.cookie });
    assert.equal(res.status, 200);
    assert.equal(res.text, '');
    assert.equal(dataFootprint(db), footprintBefore, 'overview HEAD must not write either');
    for (let i = 0; i < 2; i += 1) {
      res = await httpCall(app, 'GET', PATH, { cookie: owner.cookie });
      assert.equal(res.status, 200);
    }
    assert.equal(dataFootprint(db), footprintBefore, 'repeated overview reads must not write or mutate approvals/audit');
    assert.equal(db.prepare('SELECT status FROM approvals WHERE id = ?').get('ap_w892_pending_overdue').status, 'pending');
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM audit_events').get().c, auditBefore);

    // --- no secrets, prompt content, identifiers or local paths ----------------
    const serialized = JSON.stringify(body);
    for (const sentinel of [
      'TOP_SECRET_GOAL_TITLE_W892', 'TOP_SECRET_PROMPT_TEXT_W892', 'TOP_SECRET_PROMPT_TITLE_W892',
      'W892 Synth Node', 'w892-synth:active', 'w892-synth:qualified', 'w892-synth:disabled', 'w892-synth:discovered',
      'w892-other:active', 'W892_PRIVATE_POLICY_NOTE', 'W892_PRIVATE_DEVICE_NOTE',
      'ap_w892_', 'hash_w892_secret', 'prompt_text', 'payload_hash', 'workerToken',
      'W892 synthetic project', 'Synthetic acceptance criterion',
    ]) assert.ok(!serialized.includes(sentinel), `response must not include ${sentinel}`);
    assert.ok(!res.text.includes('hash_w892_secret'));
    // The raw temp dataDir must not be emitted (only the basename profile id).
    assert.ok(!serialized.includes(dir), 'the raw runtime dataDir must never be emitted');
    assert.ok(!serialized.includes('"dataDir"'));
  });
});

test('W892 overview storage: truncated/unavailable usage stays unknown (not zero), snapshot failure is section-local unavailable', async () => {
  // --- app-level: scanner disabled and no trusted inventory -> usage unknown ---
  await withOverviewRuntime(async ({ app, clock, owner }) => {
    let res = await httpCall(app, 'GET', PATH, { cookie: owner.cookie });
    assert.equal(res.status, 200, res.text.slice(0, 500));
    const section = res.body.sections.storageAdmission;
    assertSectionCommon(section, 'storageAdmission');
    assert.equal(section.available, true);
    assert.equal(section.status, 'ok');
    assert.equal(section.data.pressure.level, 'warn');
    assert.equal(section.data.snapshot.freeBytes, 40 * GIB);
    assert.equal(section.data.inventory.source, 'none');
    assert.equal(section.data.inventory.supplied, false);
    assert.equal(section.data.inventory.measuredCategories, 0);
    assert.equal(section.data.inventory.categoryCount, 1);
    assert.equal(section.data.inventory.complete, false);
    assert.deepEqual(section.data.inventory.usage, { state: 'unknown', reason: 'inventory-unmeasured' });
    assert.equal(section.data.inventory.scannerFailed, false);
    assert.equal(section.data.inventory.truncated, false);
    assert.equal(res.body.overall.status, 'complete', 'section available with an explicit unknown usage is not a failure');
    assert.ok(!JSON.stringify(res.body).includes('W892_PRIVATE_POLICY_NOTE'));
    assert.equal(iso(clock.now), res.body.asOf);
  }, { storage: { storageAdmissionInventory: null, storageAdmissionScan: false } });

  // --- pure summary: truncated scanner / failed scanner / unmeasured ---------
  const baseReport = () => ({
    schema: 'shall.storageAdmission.v1', readOnly: true, generatedAt: '2026-12-26T12:00:00.000Z',
    snapshot: { capturedAt: '2026-12-26T12:00:00.000Z', source: 'fs.statfs', totalBytes: 100 * GIB, freeBytes: 40 * GIB, usedBytes: 60 * GIB, usedRatio: 0.6 },
    pressure: { level: 'warn', reasons: ['warn-free-bytes', 'second', 'third', 'fourth', 'fifth'] },
    inventory: { source: 'scanner', supplied: true, capturedAt: '2026-12-26T12:00:00.000Z', measuredCategories: 1, categoryCount: 1, scanner: { truncated: false, failed: false } },
  });
  const complete = summarizeStorageAdmissionReport(baseReport());
  assert.equal(complete.inventory.complete, true);
  assert.deepEqual(complete.inventory.usage, { state: 'known', reason: null });
  assert.deepEqual(complete.pressure.reasons, ['warn-free-bytes', 'second', 'third', 'fourth']);

  const truncatedReport = baseReport();
  truncatedReport.inventory.scanner = { truncated: true, truncatedCategories: ['caches'], failed: false };
  const truncated = summarizeStorageAdmissionReport(truncatedReport);
  assert.equal(truncated.inventory.complete, false);
  assert.equal(truncated.inventory.truncated, true);
  assert.deepEqual(truncated.inventory.usage, { state: 'unknown', reason: 'scanner-truncated' });

  const failedReport = baseReport();
  failedReport.inventory.measuredCategories = 0;
  failedReport.inventory.scanner = { failed: true, error: 'scan-unavailable', truncated: false };
  const failed = summarizeStorageAdmissionReport(failedReport);
  assert.equal(failed.inventory.complete, false);
  assert.equal(failed.inventory.scannerFailed, true);
  assert.deepEqual(failed.inventory.usage, { state: 'unknown', reason: 'scanner-unavailable' });

  const unmeasuredReport = baseReport();
  unmeasuredReport.inventory.measuredCategories = 0;
  unmeasuredReport.inventory.scanner = null;
  const unmeasured = summarizeStorageAdmissionReport(unmeasuredReport);
  assert.equal(unmeasured.inventory.complete, false);
  assert.deepEqual(unmeasured.inventory.usage, { state: 'unknown', reason: 'inventory-unmeasured' });

  assert.throws(() => summarizeStorageAdmissionReport({ ...baseReport(), schema: 'other' }), /schema mismatch/);
  assert.throws(() => summarizeStorageAdmissionReport(null), /must be an object/);

  // --- app-level: snapshot failure -> storage section unavailable, others live
  await withOverviewRuntime(async ({ app, clock, owner }) => {
    const res = await httpCall(app, 'GET', PATH, { cookie: owner.cookie });
    assert.equal(res.status, 200, res.text.slice(0, 500));
    const body = res.body;
    assertEnvelope(body, iso(clock.now));
    const section = body.sections.storageAdmission;
    assertSectionCommon(section, 'storageAdmission');
    assert.equal(section.available, false);
    assert.equal(section.status, 'unavailable');
    assert.equal(section.data, null);
    assert.equal(section.asOf, null);
    assert.equal(section.freshness.state, 'unknown');
    assert.equal(section.reason.code, 'storage_admission/snapshot_unavailable');
    assert.ok(!res.text.includes('W892_PRIVATE_STORAGE_ERROR'));
    assert.ok(!res.text.includes('/private/w892/path'));
    assert.equal(body.overall.status, 'partial');
    assert.equal(body.overall.availableSections, 6);
    assert.deepEqual(body.overall.unavailableSections, ['storageAdmission']);
    for (const key of ['systemHealth', 'computeNodes', 'models', 'missionWork', 'governance', 'approvals']) {
      assert.equal(body.sections[key].available, true, `${key} must remain available when storage fails`);
      assert.equal(body.sections[key].reason, null);
    }
    // Storage unavailable is never rendered as a zero/free disk.
    assert.equal(res.text.includes('"freeBytes":0'), false);
  }, { storage: { storageAdmissionSnapshot: () => { throw new Error('W892_PRIVATE_STORAGE_ERROR /private/w892/path'); } } });
});

test('W892 handler: per-section failure isolation (every section independent), overall 200 honest unavailable, auth/method/query guards', async () => {
  const T0 = Date.parse('2026-12-26T12:00:00.000Z');
  const goodReaders = () => Object.fromEntries(OPERATIONS_OVERVIEW_SOURCE_SECTIONS.map((key) => [
    key, async ({ nowIso }) => ({ data: { stub: key }, asOf: nowIso, freshness: { state: 'fresh', basis: 'stub-reader', ageMs: 0 } }),
  ]));
  const ownerCtx = { kind: 'session', principal: { accountId: 'owner-w892', userId: 'owner-w892' } };
  const makeHandler = (readers, { owner = true, gate = () => true } = {}) => createOperationsCenterOverviewHandler({
    readers, now: () => T0, isOwner: () => owner, authGateEnabled: gate,
  });
  const call = (handler, overrides = {}) => handler({
    method: 'GET', url: `http://localhost${PATH}`, authContext: ownerCtx, ...overrides,
  });

  // All good -> complete; tokenCost not included.
  let out = await call(makeHandler(goodReaders()));
  assert.equal(out.status, 200);
  assert.deepEqual(out.headers, { 'cache-control': 'no-store' });
  assert.equal(out.body.overall.status, 'complete');
  assert.equal(out.body.overall.availableSections, 7);
  assert.equal(out.body.sections.tokenCost.status, 'not_included');
  assert.equal(out.body.asOf, iso(T0));

  // Each of the seven source sections can fail alone without taking the others down.
  const expectedCodes = {
    systemHealth: 'health/unavailable', computeNodes: 'compute_nodes/unavailable',
    storageAdmission: 'storage_admission/unavailable', models: 'models/unavailable',
    missionWork: 'mission_work/unavailable', governance: 'governance/unavailable',
    approvals: 'approvals/unavailable',
  };
  for (const failingKey of OPERATIONS_OVERVIEW_SOURCE_SECTIONS) {
    const readers = goodReaders();
    readers[failingKey] = async () => { throw new Error('PRIVATE_W892_ERROR_SENTINEL /secret/path token=abc'); };
    out = await call(makeHandler(readers));
    assert.equal(out.status, 200, failingKey);
    assert.equal(out.headers['cache-control'], 'no-store');
    assert.equal(out.body.overall.status, 'partial', failingKey);
    assert.equal(out.body.overall.availableSections, 6, failingKey);
    assert.deepEqual(out.body.overall.unavailableSections, [failingKey]);
    const failed = out.body.sections[failingKey];
    assertSectionCommon(failed, failingKey);
    assert.equal(failed.available, false);
    assert.equal(failed.status, 'unavailable');
    assert.equal(failed.data, null);
    assert.equal(failed.reason.code, expectedCodes[failingKey]);
    assert.ok(!JSON.stringify(out.body).includes('PRIVATE_W892_ERROR_SENTINEL'));
    assert.ok(!JSON.stringify(out.body).includes('/secret/path'));
    assert.ok(!JSON.stringify(out.body).includes('token=abc'));
    for (const key of OPERATIONS_OVERVIEW_SOURCE_SECTIONS) {
      if (key === failingKey) continue;
      assert.equal(out.body.sections[key].available, true, `${key} survives ${failingKey} failure`);
      assert.deepEqual(out.body.sections[key].data, { stub: key });
    }
    assert.equal(out.body.sections.tokenCost.status, 'not_included');
  }

  // All seven fail -> HTTP 200 overall unavailable (not a 500, not fake zeros).
  const allFailing = Object.fromEntries(OPERATIONS_OVERVIEW_SOURCE_SECTIONS.map((key) => [
    key, async () => { throw new Error('PRIVATE_W892_ALL_FAIL_SENTINEL'); },
  ]));
  out = await call(makeHandler(allFailing));
  assert.equal(out.status, 200);
  assert.equal(out.body.overall.status, 'unavailable');
  assert.equal(out.body.overall.availableSections, 0);
  assert.deepEqual(out.body.overall.unavailableSections, [...OPERATIONS_OVERVIEW_SOURCE_SECTIONS]);
  assert.ok(!JSON.stringify(out.body).includes('PRIVATE_W892_ALL_FAIL_SENTINEL'));
  for (const key of OPERATIONS_OVERVIEW_SOURCE_SECTIONS) {
    assert.equal(out.body.sections[key].available, false);
    assert.equal(out.body.sections[key].data, null);
  }

  // Missing reader -> explicit section/not-configured, not a crash.
  const missingReaders = goodReaders();
  delete missingReaders.approvals;
  out = await call(makeHandler(missingReaders));
  assert.equal(out.status, 200);
  assert.equal(out.body.sections.approvals.available, false);
  assert.equal(out.body.sections.approvals.reason.code, 'section/not-configured');

  // Auth guards on the framework-free handler.
  out = await call(makeHandler(goodReaders()), { authContext: null });
  assert.equal(out.status, 401);
  assert.deepEqual(out.body, { error: 'not signed in', code: 'auth/not-signed-in' });
  assert.equal(out.headers['cache-control'], 'no-store');
  out = await call(makeHandler(goodReaders(), { owner: false }));
  assert.equal(out.status, 403);
  assert.equal(out.body.code, 'authz/route-not-wired');
  assert.equal(out.body.sections, undefined);
  assert.equal(out.headers['cache-control'], 'no-store');
  // Legacy single-owner local mode (gate off, no session) keeps implicit owner.
  out = await call(makeHandler(goodReaders(), { gate: () => false }), { authContext: null });
  assert.equal(out.status, 200);
  assert.equal(out.body.overall.status, 'complete');

  // Method/query/path guards on the framework-free handler.
  out = await call(makeHandler(goodReaders()), { method: 'POST' });
  assert.equal(out.status, 405);
  assert.equal(out.headers.allow, 'GET, HEAD');
  assert.equal(out.body.sections, undefined);
  out = await call(makeHandler(goodReaders()), { method: 'HEAD' });
  assert.equal(out.status, 200, 'handler answers HEAD with the envelope (Hono strips the body at the route)');
  for (const bad of ['?x=1', '?', '?=']) {
    out = await call(makeHandler(goodReaders()), { url: `http://localhost${PATH}${bad}` });
    if (bad === '?') {
      assert.equal(out.status, 200, 'a bare trailing ? carries no parameter');
    } else {
      assert.equal(out.status, 400, bad);
      assert.equal(out.body.code, 'operations_overview/invalid_query');
      assert.equal(out.body.sections, undefined);
    }
  }
  out = await call(makeHandler(goodReaders()), { url: `http://localhost${PATH}/extra` });
  assert.equal(out.status, 404);
  assert.equal(out.body.code, 'operations_overview/not_found');
  out = await call(makeHandler(goodReaders(), { gate: () => { throw new Error('gate failure'); } }));
  assert.equal(out.status, 500);
  assert.equal(out.body.code, 'operations_overview/internal_error');
});

test('W892 source contract: in-process aggregation only, no self-HTTP, no timers/polling and no SQL writes in the overview module', () => {
  const source = readFileSync(new URL('../src/operationsCenterOverview.js', import.meta.url), 'utf8');
  assert.ok(!/\bfetch\s*\(/.test(source), 'no fetch call');
  assert.ok(!/\.request\s*\(/.test(source), 'no HTTP self-request');
  assert.ok(!/setInterval\s*\(/.test(source), 'no polling timer');
  assert.ok(!/setTimeout\s*\(/.test(source), 'no timer');
  assert.ok(!/\b(INSERT\s+INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM|REPLACE\s+INTO)\b/i.test(source), 'no SQL write statements');
  assert.ok(!source.includes('storageInventoryScanner'), 'does not create a second storage scanner');
  assert.ok(!source.includes('scanStorageInventory'), 'does not run a fresh storage scan itself');
  assert.ok(!source.includes('new ApprovalService') && !source.includes('approvals.list('), 'does not call the expiry-sweeping ApprovalService.list');
  assert.ok(source.includes("app.get(OPERATIONS_OVERVIEW_PATH"), 'GET-only registration');
  assert.ok(!/app\.(post|put|patch|delete|all)\(OPERATIONS_OVERVIEW_PATH/.test(source), 'no non-GET registration');
  assert.ok(source.includes('cache-control') && source.includes('no-store'), 'no-store on every outcome');
  const appSource = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
  assert.ok(appSource.includes("import { registerOperationsCenterOverviewRoute } from './operationsCenterOverview.js';"));
  assert.ok(appSource.includes('registerOperationsCenterOverviewRoute(app, { db, now: v7NowFn, isOwner: authIsInstanceOwner, authGateEnabled: () => authRouteGateEnabled'));
  assert.ok(appSource.includes('storageAdmission: storageAdmissionRouteHandler'));
  // The W892 route is not explicitly wired in the auth gate: it keeps the
  // existing instance-owner /api/v1/v7/* fallthrough rather than widening access.
  const gateSource = readFileSync(new URL('../src/requestAuthGate.js', import.meta.url), 'utf8');
  assert.ok(!gateSource.includes('/operations/overview'));
});
