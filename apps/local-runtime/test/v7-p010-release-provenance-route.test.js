// IMM-02 legacy compatibility: this suite pins the pre-gate release provenance
// response shape (source-checkout Unknown / legacy helper contract). The
// production default is the governed evidence-gate precondition; it explicitly
// opts out here with the documented compat mode env (IMM-02 hook tests cover
// the governed missing/stale/mismatched -> Blocked path).
process.env.SHALL_V7_RELEASE_EVIDENCE_GATE_MODE = 'compat';

// V7.1 P0-10 / G1 (SW-428) — owner-only read-only release provenance route.
//
// Black-box against the REAL local-runtime app: a temp SQLite FILE through all
// migrations, a temp dataDir, the gated loopback test IdP with a verified owner
// and a real signed-in non-owner, and the real route handler registered by
// app.js. No synthetic candidate, signature, receipt or request-supplied path
// is accepted by the route: the source checkout must stay Unknown/verified
// false, missing fields must be listed, and the GET must not touch any file,
// process or network.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  lstatSync, mkdtempSync, readFileSync, readdirSync, rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Hono } from 'hono';

import { createApp } from '../src/app.js';
import {
  RELEASE_PROVENANCE_ROUTE_METHODS,
  RELEASE_PROVENANCE_ROUTE_PATH,
  RELEASE_PROVENANCE_ROUTE_SCHEMA,
  buildReleaseProvenanceResponse,
  registerReleaseProvenanceRoute,
} from '../src/releaseRoute.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '../../..');
const TESTS = 'apps/local-runtime/test/v7-p010-release-provenance-route.test.js';
const SENTINEL = 'W428_SENTINEL_MUST_NOT_BE_ECHOED';

const CLIENT_ID = '1234567890-w428test.apps.googleusercontent.com';
// Synthetic, non-live local test IdP secret (assembled from parts).
const CLIENT_SECRET = ['w428', 'test-only', 'client-secret'].join('-');
const REDIRECT_URI = 'http://127.0.0.1:43168/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-owner-4281', email: 'w428-owner@example.invalid', email_verified: true,
  name: 'W428 Owner', picture: 'https://example.invalid/w428-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-second-4282', email: 'w428-second@example.invalid', email_verified: true,
  name: 'W428 Second', picture: 'https://example.invalid/w428-second.png',
});
const AUTH_ENV = Object.freeze({
  SHALL_GOOGLE_CLIENT_ID: CLIENT_ID,
  SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
  SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI,
  SHALL_AUTH_TEST_IDP: '1',
  SHALL_AUTH_TEST_DATA: '1',
});

const sha256 = (value) => createHash('sha256').update(value).digest('hex');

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
  return {
    call,
    get: (path) => call('GET', path),
    post: (path, body = {}) => call('POST', path, body),
  };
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
      verifiedAt: new Date().toISOString(), method: 'w428-synthetic-test-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId, issuer: ISSUER, subject, idempotencyKey: `w428-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w428-synthetic-test-identity' },
  });
}

/**
 * Fresh temp runtime per test: temp SQLite FILE, temp dataDir,
 * autoStartScheduler:false, the gated loopback IdP, a verified owner session
 * and (optionally) a real signed-in non-owner account in the same tenant.
 */
async function withRuntime(run, { nonowner = false } = {}) {
  const savedEnv = new Map(
    Object.keys(process.env).filter((key) => key.startsWith('SHALL_')).map((key) => [key, process.env[key]]),
  );
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];

  const previousTestIdp = process.env.SHALL_TEST_ONLY_IDP;
  process.env.SHALL_TEST_ONLY_IDP = '1';
  let provider;
  let dir;
  let runtime;
  try {
    provider = await startLoopbackTestIdentityProvider({
      clientId: CLIENT_ID, redirectUri: REDIRECT_URI, clientSecret: CLIENT_SECRET,
      users: [OWNER_USER, SECOND_USER], issuer: ISSUER,
    });
    if (previousTestIdp === undefined) delete process.env.SHALL_TEST_ONLY_IDP;
    else process.env.SHALL_TEST_ONLY_IDP = previousTestIdp;
    Object.assign(process.env, AUTH_ENV);

    dir = mkdtempSync(join(tmpdir(), 'shall-w428-p010-'));
    runtime = createApp({
      dbPath: join(dir, 'runtime.sqlite'), dataDir: dir, autoStartScheduler: false, v7ReleaseEvidenceGateMode: 'compat',
      authTestIdp: provider, v7HostResourceFacts: () => ({}),
    });
    const { app, db, bootstrap } = runtime;
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c, 70,
      'the temp SQLite file must be through all 70 migrations');

    await linkIdentity(runtime, { subject: OWNER_USER.sub });
    const owner = await signIn(app);
    let second = null;
    if (nonowner) {
      const ownerRow = db.prepare('SELECT tenant_id FROM users WHERE id = ?').get(bootstrap.owner.id);
      db.prepare("INSERT INTO organizations (id, tenant_id, name) VALUES ('o_w428_second', ?, 'W428 Second Org')")
        .run(ownerRow.tenant_id);
      db.prepare("INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES ('u_w428_second', ?, ?, 'W428 Second', 'org_owner', 'active')")
        .run(ownerRow.tenant_id, SECOND_USER.email);
      db.prepare("INSERT INTO org_members (org_id, user_id, org_role) VALUES ('o_w428_second', 'u_w428_second', 'org_owner')").run();
      db.prepare("INSERT INTO workspaces (id, org_id, name) VALUES ('w_w428_second', 'o_w428_second', 'W428 Second Workspace')").run();
      await linkIdentity(runtime, { subject: SECOND_USER.sub, ownerUserId: 'u_w428_second' });
      second = await signIn(app, { params: { test_user: '1' } });
    }

    const ownerApi = clientFor(app, owner.cookie);
    const secondApi = second ? clientFor(app, second.cookie) : null;
    const anonymousApi = clientFor(app, null);
    return await run({
      runtime, app, db, bootstrap, dir, provider,
      owner, ownerApi, second, secondApi, anonymousApi,
    });
  } finally {
    if (runtime) {
      try { await runtime.scheduler.stop({ timeoutMs: 100 }); } catch { /* not started or already stopped */ }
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

/** Deterministic inventory (sha256 + bytes + mode); never follows symlinks. */
function inventoryTree(root) {
  const out = {};
  const walk = (abs, rel) => {
    for (const name of readdirSync(abs).sort()) {
      const child = join(abs, name);
      const key = rel ? `${rel}/${name}` : name;
      const stat = lstatSync(child);
      if (stat.isDirectory()) walk(child, key);
      else if (stat.isFile()) {
        const bytes = readFileSync(child);
        out[key] = { sha256: sha256(bytes), bytes: bytes.length, mode: stat.mode & 0o777 };
      } else out[key] = { special: 'non-regular' };
    }
  };
  walk(root, '');
  return out;
}

const snapshot = (root) => JSON.stringify(inventoryTree(root));

// SQLite's shared-memory index (-shm) carries transient read marks that ANY
// read updates. The main DB, the WAL and every other file still must not change.
function stableSnapshot(root) {
  const all = inventoryTree(root);
  for (const key of Object.keys(all)) if (key.endsWith('.sqlite-shm')) delete all[key];
  return JSON.stringify(all);
}

/** Count (and block) global fetch during route calls. */
function trapFetch() {
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    throw new Error('W428: no network is allowed during the provenance route');
  };
  return {
    get calls() { return calls; },
    restore() { globalThis.fetch = original; },
  };
}

const STATUSES = ['Verified', 'Limited', 'Unknown', 'Mismatched', 'Blocked'];

function assertHonestSourceCheckout(body) {
  assert.equal(body.schema, RELEASE_PROVENANCE_ROUTE_SCHEMA);
  assert.equal(body.version, 1);
  assert.equal(body.readOnly, true);
  assert.equal(body.runtimeKind, 'source-checkout');
  assert.equal(body.status, 'Unknown');
  assert.equal(body.verified, false);
  assert.ok(Array.isArray(body.contradictions));
  assert.ok(body.missing && typeof body.missing === 'object');
  assert.ok(Array.isArray(body.missing.records));
  // No installed candidate, no available/tested record and no passed receipt.
  for (const role of ['installed', 'available', 'tested', 'testReceipt']) {
    assert.ok(body.missing.records.includes(role), `missing record ${role}`);
  }
  assert.ok(!body.missing.records.includes('running'), 'the real running record is present');
  const runningMissing = body.missing.fields.running ?? [];
  for (const field of ['build', 'commit', 'channel', 'artifactSha256', 'packageManifestSha256', 'signing']) {
    assert.ok(runningMissing.includes(field), `running.${field} stays unknown on a source checkout`);
  }
  assert.equal(body.missing.fields.installed, undefined, 'no installed candidate is invented');
  assert.ok(body.report && typeof body.report === 'object');
  assert.ok(Array.isArray(body.report.checks) && body.report.checks.length >= 8);
  const ids = body.report.checks.map((check) => check.id);
  for (const id of ['observations', 'identity', 'testReceipt', 'channelIsolation', 'database', 'source', 'signing', 'update']) {
    assert.ok(ids.includes(id), `report check ${id}`);
  }
  for (const check of body.report.checks) {
    assert.ok(STATUSES.includes(check.status), `strict status vocabulary: ${check.status}`);
    assert.equal(check.ok, check.status === 'Verified');
    assert.equal(typeof check.reason, 'string');
  }
  const signing = body.report.checks.find((check) => check.id === 'signing');
  assert.equal(signing.status, 'Unknown');
  assert.equal(signing.reasonCode, 'signing_state_unknown');
  const receipt = body.report.checks.find((check) => check.id === 'testReceipt');
  assert.equal(receipt.status, 'Unknown');
  assert.equal(receipt.reasonCode, 'test_receipt_missing');
  assert.ok(Array.isArray(body.report.remedies) && body.report.remedies.length > 0);
  for (const remedy of body.report.remedies) {
    assert.ok(ids.includes(remedy.checkId));
    assert.equal(typeof remedy.code, 'string');
    assert.equal(typeof remedy.message, 'string');
  }
  assert.ok(Array.isArray(body.limitations) && body.limitations.length > 0);
  assert.equal(body.report.status, 'Unknown');
  assert.equal(body.report.verified, false);
  // The response carries only the curated projection.
  assert.equal('input' in body, false);
  assert.equal('observations' in body, false);
  assert.equal('runtime' in body, false);
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test('W428 owner GET returns the honest source-checkout Unknown verdict with missing fields, checks and remedies', async () => {
  await withRuntime(async ({ ownerApi }) => {
    const res = await ownerApi.get(RELEASE_PROVENANCE_ROUTE_PATH);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assertHonestSourceCheckout(res.body);
    // Real migration count was observed (70 applied) — the database check can be
    // Verified while the overall verdict stays Unknown because the candidate is
    // missing; this is not a release verification.
    const database = res.body.report.checks.find((check) => check.id === 'database');
    assert.equal(database.status, 'Verified');
    assert.equal(database.reasonCode, null);
  });
});

test('W428 response is content-free: no paths/dataDir and request query/body cannot select inputs', async () => {
  await withRuntime(async ({ ownerApi, dir }) => {
    const baseline = await ownerApi.get(RELEASE_PROVENANCE_ROUTE_PATH);
    assert.equal(baseline.status, 200);
    assertHonestSourceCheckout(baseline.body);

    const query = new URLSearchParams({
      runtimeRoot: `/tmp/${SENTINEL}`,
      packageInfoPath: `/tmp/${SENTINEL}/package-info.json`,
      packageManifestPath: `/tmp/${SENTINEL}/package-manifest.json`,
      artifactSha256: 'f'.repeat(64),
      now: '2030-01-01T00:00:00.000Z',
      channel: 'stable',
      ownerId: 'u_attacker',
      status: 'Verified',
      verified: 'true',
      attestations: JSON.stringify({ tested: { version: '9.9.9' } }),
    });
    const res = await ownerApi.get(`${RELEASE_PROVENANCE_ROUTE_PATH}?${query.toString()}`);
    assert.equal(res.status, 200);
    assertHonestSourceCheckout(res.body);
    assert.ok(!res.body.evaluatedAt.startsWith('2030'), 'request-supplied now is ignored');
    assert.ok(!res.text.includes(SENTINEL), 'request-supplied values are never echoed');

    for (const [label, text] of [['baseline', baseline.text], ['query', res.text]]) {
      assert.equal(text.includes(REPO), false, `${label}: no repo root path`);
      assert.equal(text.includes(dir), false, `${label}: no temp dataDir path`);
      assert.equal(text.includes(tmpdir()), false, `${label}: no OS temp path`);
      assert.equal(text.includes('/Users/'), false, `${label}: no absolute home path`);
      assert.equal(text.includes('dataProfile'), false, `${label}: no dataProfile`);
      assert.equal(text.includes('"root"'), false, `${label}: no runtime root object`);
      // Raw observation blocks/keyed paths are absent (the words may occur in
      // the human remedy/limitation prose; keyed JSON values may not).
      for (const key of ['runtime', 'observations', 'input', 'dataDir', 'packageInfo', 'health', 'diagnostics']) {
        assert.equal(new RegExp(`"${key}"\\s*:`).test(text), false, `${label}: no raw "${key}" block`);
      }
    }
  }, { nonowner: true });
});

test('W428 auth gate: signed-out 401, signed-in non-owner 403 authz/route-not-wired, owner 200, HEAD 200', async () => {
  await withRuntime(async ({ ownerApi, secondApi, anonymousApi }) => {
    const anonGet = await anonymousApi.get(RELEASE_PROVENANCE_ROUTE_PATH);
    assert.equal(anonGet.status, 401);
    assert.equal(anonGet.body.status, undefined);
    const anonPost = await anonymousApi.post(RELEASE_PROVENANCE_ROUTE_PATH, { status: 'Verified', verified: true });
    assert.equal(anonPost.status, 401);

    assert.ok(secondApi, 'a real signed-in non-owner session exists');
    const denied = await secondApi.get(RELEASE_PROVENANCE_ROUTE_PATH);
    assert.equal(denied.status, 403);
    assert.equal(denied.body.code, 'authz/route-not-wired');
    assert.equal(denied.body.status, undefined, 'non-owner never gets a verdict');
    assert.equal(denied.text.includes('"checks"'), false);
    const deniedPost = await secondApi.post(RELEASE_PROVENANCE_ROUTE_PATH, { status: 'Verified', verified: true });
    assert.equal(deniedPost.status, 403);
    assert.equal(deniedPost.body.code, 'authz/route-not-wired');

    const owner = await ownerApi.get(RELEASE_PROVENANCE_ROUTE_PATH);
    assert.equal(owner.status, 200);
    assertHonestSourceCheckout(owner.body);

    const head = await ownerApi.call('HEAD', RELEASE_PROVENANCE_ROUTE_PATH);
    assert.equal(head.status, 200);
    assert.equal(head.text, '', 'HEAD has no response body');
  }, { nonowner: true });
});

test('W428 only GET/HEAD read: other owner methods are 405 no-ops and never return a verdict', async () => {
  await withRuntime(async ({ ownerApi }) => {
    const body = {
      runtimeRoot: `/tmp/${SENTINEL}`,
      packageInfoPath: `/tmp/${SENTINEL}/package-info.json`,
      artifactSha256: 'a'.repeat(64),
      channel: 'stable',
      status: 'Verified',
      verified: true,
      attestations: { tested: { version: '9.9.9' }, testReceipt: { outcome: 'passed' } },
    };
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
      const res = await ownerApi.call(method, RELEASE_PROVENANCE_ROUTE_PATH, body);
      assert.equal(res.status, 405, `${method} must be rejected with 405`);
      assert.equal(res.body.code, 'release_provenance_route/method_not_allowed');
      assert.equal(res.body.readOnly, true);
      assert.equal(res.body.status, undefined, `${method} cannot ask for a verdict`);
      assert.equal(res.body.verified, undefined);
      const allow = res.headers.get('allow') ?? '';
      for (const allowed of RELEASE_PROVENANCE_ROUTE_METHODS) assert.ok(allow.includes(allowed));
      assert.equal(res.text.includes(SENTINEL), false, `${method} body is never echoed`);
    }
    const after = await ownerApi.get(RELEASE_PROVENANCE_ROUTE_PATH);
    assert.equal(after.status, 200);
    assertHonestSourceCheckout(after.body);
  });
});

test('W428 GET and refused methods are read-only in a legacy runtime: no file, WAL or network change', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w428-readonly-'));
  let runtime = null;
  try {
    runtime = createApp({
      dbPath: join(dir, 'runtime.sqlite'), dataDir: dir, autoStartScheduler: false, v7ReleaseEvidenceGateMode: 'compat',
      v7HostResourceFacts: () => ({}),
    });
    const client = clientFor(runtime.app, null);
    const before = stableSnapshot(dir);
    const trap = trapFetch();
    try {
      for (let i = 0; i < 2; i += 1) {
        const res = await client.get(RELEASE_PROVENANCE_ROUTE_PATH);
        assert.equal(res.status, 200);
        assertHonestSourceCheckout(res.body);
      }
      for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
        const res = await client.call(method, RELEASE_PROVENANCE_ROUTE_PATH, { status: 'Verified' });
        assert.equal(res.status, 405, `${method} is refused without auth`);
        assert.equal(res.body.status, undefined);
      }
      assert.equal(trap.calls, 0, 'zero fetch calls during provenance GET/405');
    } finally { trap.restore(); }
    assert.equal(stableSnapshot(dir), before,
      'the main SQLite file, the WAL and every non-SQLite file are unchanged (only -shm read marks excluded)');
  } finally {
    if (runtime) {
      try { runtime.scheduler.stop({ timeoutMs: 100 }); } catch { /* not started */ }
      try { runtime.db.close(); } catch { /* already closed */ }
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

test('W428 a real readiness snapshot contributes effectiveFlags without a provenance GET history write', async () => {
  await withRuntime(async ({ ownerApi, db }) => {
    const readinessRes = await ownerApi.get('/api/v1/v7/readiness');
    assert.equal(readinessRes.status, 200);
    assert.ok(Array.isArray(readinessRes.body.readiness.provenance));
    assert.ok(readinessRes.body.readiness.provenance.length >= 6);

    const historyKey = 'v7.readiness.history.v1';
    const historyBefore = db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(historyKey)?.value_json ?? null;
    assert.equal(typeof historyBefore, 'string', 'the readiness GET recorded a real history row');
    const res = await ownerApi.get(RELEASE_PROVENANCE_ROUTE_PATH);
    assert.equal(res.status, 200);
    assertHonestSourceCheckout(res.body);
    const runningMissing = res.body.missing.fields.running ?? [];
    assert.equal(runningMissing.includes('effectiveFlags'), false,
      'effective flags come from the existing in-memory readiness snapshot');
    const historyAfter = db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(historyKey)?.value_json ?? null;
    assert.equal(historyAfter, historyBefore, 'reading latest() did not record a readiness history row');
    const database = res.body.report.checks.find((check) => check.id === 'database');
    assert.equal(database.status, 'Verified');
  });
});

test('W428 bootstrap-only (no auth configured) owner reads the route; no optional observations are invented', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w428-legacy-'));
  let runtime = null;
  try {
    runtime = createApp({
      dbPath: join(dir, 'runtime.sqlite'), dataDir: dir, autoStartScheduler: false, v7ReleaseEvidenceGateMode: 'compat',
      v7HostResourceFacts: () => ({}),
    });
    const client = clientFor(runtime.app, null);
    const res = await client.get(RELEASE_PROVENANCE_ROUTE_PATH);
    assert.equal(res.status, 200);
    assertHonestSourceCheckout(res.body);
    const missing = res.body.missing.fields.running ?? [];
    assert.ok(missing.includes('effectiveFlags'), 'no readiness snapshot was taken, so flags stay unknown');
  } finally {
    if (runtime) {
      try { runtime.scheduler.stop({ timeoutMs: 100 }); } catch { /* not started */ }
      try { runtime.db.close(); } catch { /* already closed */ }
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

test('W428 collector error fails closed with a content-free 503 (no verdict, no message/stack/path)', async () => {
  const failing = { runtimeRoot: '/tmp/never-read' };
  Object.defineProperty(failing, 'runtimeVersion', {
    enumerable: true,
    get() { throw new Error(`/Users/private/${SENTINEL} boom`); },
  });
  const app = new Hono();
  registerReleaseProvenanceRoute(app, failing);
  const res = await app.request(`http://localhost${RELEASE_PROVENANCE_ROUTE_PATH}`);
  assert.equal(res.status, 503);
  const body = await res.json();
  assert.deepEqual(body, {
    error: 'release provenance is unavailable',
    code: 'release_provenance_route/unavailable',
    readOnly: true,
  });
  const text = JSON.stringify(body);
  assert.equal(text.includes(SENTINEL), false);
  assert.equal(text.includes('/Users/'), false);
  assert.equal('status' in body, false);
  assert.equal('verified' in body, false);

  const badClock = new Hono();
  registerReleaseProvenanceRoute(badClock, { now: () => 'not-a-clock', runtimeRoot: '/tmp/x' });
  const clockRes = await badClock.request(`http://localhost${RELEASE_PROVENANCE_ROUTE_PATH}`);
  assert.equal(clockRes.status, 503);
  assert.equal((await clockRes.json()).code, 'release_provenance_route/unavailable');
});

test('W428 helper-level: an empty runtime root stays Unknown, Verified:false and writes nothing', () => {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w428-empty-'));
  try {
    const body = buildReleaseProvenanceResponse({
      now: () => new Date().toISOString(),
      runtimeRoot: dir,
      runtimeVersion: '0.1.0', packageVersion: '0.1.0',
    });
    assert.equal(body.runtimeKind, 'source-checkout');
    assert.equal(body.status, 'Unknown');
    assert.equal(body.verified, false);
    assert.ok(body.missing.records.includes('testReceipt'));
    assert.ok((body.missing.fields.running ?? []).includes('signing'));
    assert.deepEqual(readdirSync(dir), [], 'building the response created no file');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('W428 static wiring: no writes/network/child process in the route helper; app.js stays under budget and single-registered', () => {
  const helper = readFileSync(join(HERE, '../src/releaseRoute.js'), 'utf8');
  assert.equal(
    /writeFileSync|appendFileSync|mkdirSync|renameSync|unlinkSync|rmSync|openSync|createWriteStream|child_process|execFile|execSync|spawn\s*\(|node:sqlite|node:http|node:https|node:net|fetch\s*\(/.test(helper),
    false,
    'route helper must not use write/network/child-process APIs',
  );
  assert.equal(/(c\.req\.query|\bc\.req\.json|c\.req\.param|c\.req\.header|await\s+c\.req)/.test(helper), false,
    'route reads no request input except the method');
  assert.equal((helper.match(/app\.all\(RELEASE_PROVENANCE_ROUTE_PATH/g) ?? []).length, 1,
    'the route is registered exactly once');
  assert.deepEqual([...RELEASE_PROVENANCE_ROUTE_METHODS], ['GET', 'HEAD']);
  assert.equal(RELEASE_PROVENANCE_ROUTE_PATH, '/api/v1/v7/release/provenance');
  assert.equal(/app\.(post|put|patch|delete)\(RELEASE_PROVENANCE_ROUTE_PATH/.test(helper), false);

  const appSource = readFileSync(join(HERE, '../src/app.js'), 'utf8');
  const gateSource = readFileSync(join(HERE, '../src/requestAuthGate.js'), 'utf8');
  const lines = appSource.split('\n').length - (appSource.endsWith('\n') ? 1 : 0);
  assert.ok(lines < 14783, `app.js line budget: ${lines} < 14783`);
  assert.equal((appSource.match(/registerReleaseRoute\(app/g) ?? []).length, 1, 'app registers the route once');
  assert.ok(appSource.includes("from './releaseRoute.js'"));
  // APPJS-EXTRACTION-5: the auth gate body now lives in requestAuthGate.js.
  assert.equal((gateSource.split(`'${RELEASE_PROVENANCE_ROUTE_PATH}'`).length - 1), 1,
    'the auth gate names the route path once');
  assert.ok(gateSource.includes("authGateDeny(c, 403, 'authz/route-not-wired', 'release provenance is restricted to the instance owner')"));
  assert.equal(appSource.includes('release provenance is restricted to the instance owner'), false,
    'the gate text is in requestAuthGate.js only');
  // The two older provenance slices asserted app.js is not wired by name;
  // this wiring keeps those static assertions true (helper name has no match).
  assert.equal(/releaseProvenance|evaluateReleaseProvenance/.test(appSource), false);
  assert.equal(appSource.includes('releaseProvenanceAdapter'), false);
});

test('W428 the route file is the only new runtime source and the task scope stays exact', () => {
  assert.equal(TESTS.endsWith('v7-p010-release-provenance-route.test.js'), true);
  const appSource = readFileSync(join(HERE, '../src/app.js'), 'utf8');
  assert.ok(appSource.includes('registerReleaseRoute'));
  assert.ok(appSource.includes('runtimeRoot: SOURCE_ROOT'));
  assert.ok(appSource.includes('readinessLatest: () => v7Readiness.latest()'));
  assert.ok(appSource.includes('databaseReadiness: readDatabaseReadiness'));
  assert.equal(appSource.includes('c.req.query(\'runtimeRoot\')'), false);
});
