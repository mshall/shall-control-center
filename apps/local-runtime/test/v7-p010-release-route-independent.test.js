// IMM-02 legacy compatibility: this suite pins the pre-gate release provenance
// response shape (source-checkout Unknown / legacy helper contract). The
// production default is the governed evidence-gate precondition; it explicitly
// opts out here with the documented compat mode env (IMM-02 hook tests cover
// the governed missing/stale/mismatched -> Blocked path).
process.env.SHALL_V7_RELEASE_EVIDENCE_GATE_MODE = 'compat';

// V7.1 P0-10 / SW-435 / R05 — INDEPENDENT validation of the owner-only
// read-only release provenance route (/api/v1/v7/release/provenance).
//
// Independent of w428's implementer test: this file boots its own temp runtime
// with a temp SQLite file through every migration, a temp dataDir and the gated
// loopback test IdP (verified owner + a real signed-in non-owner in a second
// account). No source file is modified by this validation. The suite traps
// fetch, async/sync child processes and snapshots files/DB rows to prove the
// route reads only.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import childProcess from 'node:child_process';
import { Hono } from 'hono';

import { createApp } from '../src/app.js';
import {
  RELEASE_PROVENANCE_ROUTE_METHODS,
  RELEASE_PROVENANCE_ROUTE_PATH,
  RELEASE_PROVENANCE_ROUTE_SCHEMA,
  RELEASE_PROVENANCE_ROUTE_VERSION,
  registerReleaseProvenanceRoute,
} from '../src/releaseRoute.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '../../..');
const MIGRATIONS_DIR = join(REPO, 'packages/shall-store/migrations');
const PATH = RELEASE_PROVENANCE_ROUTE_PATH;
const SENTINEL = 'W435_SENTINEL_MUST_NOT_BE_ECHOED';

const CLIENT_ID = '1234567890-w435test.apps.googleusercontent.com';
// Synthetic, non-live local test IdP secret (assembled from parts).
const CLIENT_SECRET = ['w435', 'test-only', 'client-secret'].join('-');
const REDIRECT_URI = 'http://127.0.0.1:43168/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-owner-4351', email: 'w435-owner@example.invalid', email_verified: true,
  name: 'W435 Owner', picture: 'https://example.invalid/w435-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-second-4352', email: 'w435-second@example.invalid', email_verified: true,
  name: 'W435 Second', picture: 'https://example.invalid/w435-second.png',
});
const AUTH_ENV = Object.freeze({
  SHALL_GOOGLE_CLIENT_ID: CLIENT_ID,
  SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
  SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI,
  SHALL_AUTH_TEST_IDP: '1',
  SHALL_AUTH_TEST_DATA: '1',
});
const STATUSES = ['Verified', 'Limited', 'Unknown', 'Mismatched', 'Blocked'];
const CHECK_IDS = ['observations', 'identity', 'testReceipt', 'channelIsolation', 'database', 'source', 'signing', 'update'];
const TOP_LEVEL_KEYS = [
  'capturedAt', 'contradictions', 'evaluatedAt', 'limitations', 'missing', 'observedBuild', 'readOnly',
  'report', 'runtimeKind', 'schema', 'status', 'verified', 'version',
].sort();
const REPORT_KEYS = [
  'checks', 'evaluatedAt', 'exactCandidateMatch', 'remedies', 'schema', 'status',
  'testReceiptVerified', 'verified', 'version',
].sort();
const CHECK_KEYS = ['findings', 'id', 'label', 'ok', 'reason', 'reasonCode', 'remedy', 'status'].sort();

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
      if (headers['content-type'] === undefined) headers['content-type'] = 'application/json';
      init.body = typeof body === 'string' ? body : JSON.stringify(body);
    }
    const response = await app.request(`http://localhost${path}`, init);
    const text = await response.text();
    let parsed = null;
    try { parsed = text ? JSON.parse(text) : null; } catch { parsed = null; }
    return { status: response.status, body: parsed, text, headers: response.headers };
  };
  return {
    call,
    get: (path, extraHeaders = {}) => call('GET', path, undefined, extraHeaders),
    head: (path, extraHeaders = {}) => call('HEAD', path, undefined, extraHeaders),
    post: (path, body = {}, extraHeaders = {}) => call('POST', path, body, extraHeaders),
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
      verifiedAt: new Date().toISOString(), method: 'w435-synthetic-test-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId, issuer: ISSUER, subject, idempotencyKey: `w435-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w435-synthetic-test-identity' },
  });
}

/**
 * Fresh temp runtime per test: temp SQLite FILE through all migrations, temp
 * dataDir, autoStartScheduler:false, the gated loopback IdP, a verified owner
 * session and (optionally) a real signed-in non-owner account.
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

    dir = mkdtempSync(join(tmpdir(), 'shall-w435-p010-'));
    runtime = createApp({
      dbPath: join(dir, 'runtime.sqlite'), dataDir: dir, autoStartScheduler: false, v7ReleaseEvidenceGateMode: 'compat',
      authTestIdp: provider, v7HostResourceFacts: () => ({}),
    });
    const { app, db, bootstrap } = runtime;
    const expectedMigrations = readdirSync(MIGRATIONS_DIR).filter((name) => name.endsWith('.sql')).length;
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c, expectedMigrations,
      'the temp SQLite file must be through all migrations');

    await linkIdentity(runtime, { subject: OWNER_USER.sub });
    const owner = await signIn(app);
    let second = null;
    if (nonowner) {
      const ownerRow = db.prepare('SELECT tenant_id FROM users WHERE id = ?').get(bootstrap.owner.id);
      db.prepare("INSERT INTO organizations (id, tenant_id, name) VALUES ('o_w435_second', ?, 'W435 Second Org')")
        .run(ownerRow.tenant_id);
      db.prepare("INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES ('u_w435_second', ?, ?, 'W435 Second', 'org_owner', 'active')")
        .run(ownerRow.tenant_id, SECOND_USER.email);
      db.prepare("INSERT INTO org_members (org_id, user_id, org_role) VALUES ('o_w435_second', 'u_w435_second', 'org_owner')").run();
      db.prepare("INSERT INTO workspaces (id, org_id, name) VALUES ('w_w435_second', 'o_w435_second', 'W435 Second Workspace')").run();
      await linkIdentity(runtime, { subject: SECOND_USER.sub, ownerUserId: 'u_w435_second' });
      second = await signIn(app, { params: { test_user: '1' } });
    }

    return await run({
      runtime, app, db, bootstrap, dir, provider,
      owner, ownerApi: clientFor(app, owner.cookie),
      second, secondApi: second ? clientFor(app, second.cookie) : null,
      anonymousApi: clientFor(app, null),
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

/** Auth-unconfigured legacy runtime (the single bootstrap-owner local mode). */
async function withLegacyRuntime(run) {
  const savedEnv = new Map(
    Object.keys(process.env).filter((key) => key.startsWith('SHALL_')).map((key) => [key, process.env[key]]),
  );
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
  const dir = mkdtempSync(join(tmpdir(), 'shall-w435-legacy-'));
  let runtime;
  try {
    runtime = createApp({
      dbPath: join(dir, 'runtime.sqlite'), dataDir: dir, autoStartScheduler: false, v7ReleaseEvidenceGateMode: 'compat',
      v7HostResourceFacts: () => ({}),
    });
    return await run({ runtime, app: runtime.app, db: runtime.db, dir });
  } finally {
    if (runtime) {
      try { await runtime.scheduler.stop({ timeoutMs: 100 }); } catch { /* not started or already stopped */ }
      try { runtime.db.close(); } catch { /* already closed */ }
    }
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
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

// SQLite's shared-memory index (-shm) carries transient read marks that ANY
// read updates. The main DB, the WAL and every other file still must not change.
function fileSnapshot(root) {
  const all = inventoryTree(root);
  for (const key of Object.keys(all)) if (key.endsWith('.sqlite-shm')) delete all[key];
  return JSON.stringify(all);
}

function rowDigest(rows) {
  const lines = rows.map((row) => JSON.stringify(row, (_key, value) => (
    typeof value === 'bigint' ? `${value}n` : value
  )));
  return sha256(lines.sort().join('\n'));
}

/** Per-table row digest over every non-internal SQLite table. */
function tableDigests(db, { exclude = [] } = {}) {
  const tables = db.prepare(
    "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
  ).all().map((row) => row.name);
  const out = {};
  for (const table of tables) {
    if (exclude.includes(table)) continue;
    const quoted = `"${String(table).replaceAll('"', '""')}"`;
    out[table] = rowDigest(db.prepare(`SELECT * FROM ${quoted}`).all());
  }
  return out;
}

/**
 * The central session gate heartbeats the caller's own session row on every
 * authenticated request (before the route runs). Tests that compare the whole
 * DB exclude `shall_account_sessions` and assert this separately.
 */
const SESSION_TABLE = 'shall_account_sessions';
const nonSessionDigests = (db) => tableDigests(db, { exclude: [SESSION_TABLE] });
function sessionRows(db) {
  return db.prepare(`SELECT * FROM ${SESSION_TABLE} ORDER BY id`).all()
    .map((row) => JSON.parse(JSON.stringify(row, (_key, value) => (typeof value === 'bigint' ? `${value}n` : value))));
}
function changedSessionColumns(before, after) {
  assert.deepEqual(after.map((row) => row.id), before.map((row) => row.id), 'no session rows are added/removed');
  const changed = new Set();
  for (let index = 0; index < before.length; index += 1) {
    const left = before[index];
    const right = after[index];
    for (const key of Object.keys(left)) {
      if (JSON.stringify(left[key]) !== JSON.stringify(right[key])) changed.add(key);
    }
  }
  return [...changed].sort();
}

/** Count (and block) global fetch during route calls. */
function trapFetch() {
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    throw new Error('W435: no network is allowed during the provenance route');
  };
  return {
    get calls() { return calls; },
    restore() { globalThis.fetch = original; },
  };
}

/** Count (and block) async spawn + sync spawn during route calls. */
function trapChildProcess() {
  const proto = childProcess.ChildProcess.prototype;
  const originalSpawn = proto.spawn;
  let spawnCalls = 0;
  proto.spawn = function patchedSpawn(...args) {
    spawnCalls += 1;
    return originalSpawn.apply(this, args);
  };

  let syncCalls = 0;
  let syncBinding = null;
  let originalSyncSpawn = null;
  try {
    syncBinding = process.binding('spawn_sync');
    originalSyncSpawn = syncBinding.spawn;
    syncBinding.spawn = function patchedSyncSpawn(...args) {
      syncCalls += 1;
      return originalSyncSpawn.apply(this, args);
    };
  } catch { syncBinding = null; }

  return {
    get spawnCalls() { return spawnCalls; },
    get syncSpawnCalls() { return syncCalls; },
    get syncTrapped() { return syncBinding !== null; },
    reset() { spawnCalls = 0; syncCalls = 0; },
    restore() {
      proto.spawn = originalSpawn;
      if (syncBinding && originalSyncSpawn) syncBinding.spawn = originalSyncSpawn;
    },
  };
}

function checksById(body) {
  return Object.fromEntries(body.report.checks.map((check) => [check.id, check]));
}

/** The response content apart from the per-request server clock fields. */
function semanticView(body) {
  const clone = JSON.parse(JSON.stringify(body));
  delete clone.capturedAt;
  delete clone.evaluatedAt;
  if (clone.report) delete clone.report.evaluatedAt;
  return clone;
}

function assertHonestSourceCheckout(body, { effectiveFlagsMissing = true } = {}) {
  assert.equal(body.schema, RELEASE_PROVENANCE_ROUTE_SCHEMA);
  assert.equal(body.version, RELEASE_PROVENANCE_ROUTE_VERSION);
  assert.equal(body.readOnly, true);
  assert.equal(body.runtimeKind, 'source-checkout');
  assert.equal(body.status, 'Unknown');
  assert.equal(body.verified, false);
  assert.deepEqual(body.contradictions, []);
  assert.match(body.capturedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  assert.match(body.evaluatedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);

  assert.deepEqual(Object.keys(body).sort(), TOP_LEVEL_KEYS);
  assert.deepEqual(Object.keys(body.missing).sort(), ['fields', 'records']);
  assert.deepEqual([...body.missing.records].sort(), ['available', 'installed', 'testReceipt', 'tested']);
  assert.equal(body.missing.records.includes('running'), false, 'the real running record is present');
  assert.deepEqual(Object.keys(body.missing.fields).sort(), ['running']);
  assert.deepEqual(
    [...body.missing.fields.running].sort(),
    (effectiveFlagsMissing
      ? ['artifactSha256', 'build', 'channel', 'commit', 'effectiveFlags', 'packageManifestSha256', 'signing']
      : ['artifactSha256', 'build', 'channel', 'commit', 'packageManifestSha256', 'signing']),
  );

  assert.equal(body.report.schema, 'shall.releaseProvenance.report.v1');
  assert.equal(body.report.version, 1);
  assert.equal(body.report.status, 'Unknown');
  assert.equal(body.report.verified, false);
  assert.equal(body.report.exactCandidateMatch, false);
  assert.equal(body.report.testReceiptVerified, false);
  assert.deepEqual(Object.keys(body.report).sort(), REPORT_KEYS);
  assert.equal(body.report.checks.length, 8);
  assert.deepEqual(body.report.checks.map((check) => check.id).sort(), [...CHECK_IDS].sort());
  for (const check of body.report.checks) {
    assert.ok(STATUSES.includes(check.status), `strict status vocabulary: ${check.status}`);
    assert.equal(check.ok, check.status === 'Verified');
    assert.equal(typeof check.reason, 'string');
    assert.ok(check.reason.length > 0);
    assert.ok(check.reasonCode === null || typeof check.reasonCode === 'string');
    assert.ok(check.remedy === null || (
      typeof check.remedy.code === 'string' && typeof check.remedy.message === 'string'
    ));
    assert.deepEqual(Object.keys(check).sort(), CHECK_KEYS, `${check.id}: only the curated check keys`);
    assert.ok(Array.isArray(check.findings));
    for (const finding of check.findings) {
      assert.ok(Object.keys(finding).every((key) => ['code', 'status', 'message', 'role', 'fields'].includes(key)));
      assert.equal(typeof finding.code, 'string');
      assert.equal(typeof finding.status, 'string');
      assert.equal(typeof finding.message, 'string');
    }
  }
  const byId = checksById(body);
  assert.equal(byId.observations.status, 'Unknown');
  assert.equal(byId.observations.reasonCode, 'observation_missing');
  assert.equal(byId.identity.status, 'Unknown');
  assert.equal(byId.identity.reasonCode, 'candidate_incomplete');
  assert.equal(byId.testReceipt.status, 'Unknown');
  assert.equal(byId.testReceipt.reasonCode, 'test_receipt_missing');
  assert.equal(byId.channelIsolation.status, 'Unknown');
  assert.equal(byId.channelIsolation.reasonCode, 'placement_incomplete');
  assert.equal(byId.database.status, 'Verified');
  assert.equal(byId.database.reasonCode, null);
  assert.equal(byId.source.status, 'Unknown');
  assert.equal(byId.source.reasonCode, 'source_state_unknown');
  assert.equal(byId.signing.status, 'Unknown');
  assert.equal(byId.signing.reasonCode, 'signing_state_unknown');
  assert.equal(byId.update.status, 'Unknown');
  assert.equal(byId.update.reasonCode, 'available_missing');

  assert.ok(Array.isArray(body.report.remedies) && body.report.remedies.length > 0);
  for (const remedy of body.report.remedies) {
    assert.ok(CHECK_IDS.includes(remedy.checkId), `remedy check ${remedy.checkId}`);
    assert.equal(typeof remedy.code, 'string');
    assert.equal(typeof remedy.message, 'string');
    assert.deepEqual(Object.keys(remedy).sort(), ['checkId', 'code', 'message']);
  }
  assert.ok(Array.isArray(body.limitations) && body.limitations.length > 0);
  assert.ok(body.limitations.every((line) => typeof line === 'string' && line.length > 0));
  assert.equal('input' in body, false);
  assert.equal('observations' in body, false);
  assert.equal('runtime' in body, false);
}

/** No truthy JSON key of the raw evaluator/collector input, evidence or paths. */
function assertNoRawProjection(text) {
  for (const key of [
    'runtime', 'observations', 'input', 'dataDir', 'dataProfile', 'packageInfo', 'health',
    'diagnostics', 'evidence', 'policy', 'candidates', 'candidate', 'attestations', 'root',
  ]) {
    assert.equal(new RegExp(`"${key}"\\s*:`).test(text), false, `raw "${key}" block must be absent`);
  }
  for (const value of [REPO, tmpdir(), '/Users/', CLIENT_SECRET, CLIENT_ID, OWNER_USER.email, SECOND_USER.email]) {
    assert.equal(text.includes(value), false, `response must not contain ${value}`);
  }
}

function handlerApp(deps) {
  const app = new Hono();
  registerReleaseProvenanceRoute(app, deps);
  return app;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test('W435 owner GET: honest source-checkout Unknown/verified:false, complete missing facts, curated shape, no paths/secrets/raw blocks', async () => {
  await withRuntime(async ({ ownerApi, owner, db }) => {
    const applied = db.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c;
    assert.equal(applied, readdirSync(MIGRATIONS_DIR).filter((name) => name.endsWith('.sql')).length);
    assert.ok(applied >= 67);

    const res = await ownerApi.get(PATH);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.match(res.headers.get('content-type') ?? '', /application\/json/i);
    assertHonestSourceCheckout(res.body);

    const text = res.text;
    assertNoRawProjection(text);
    assert.equal(text.includes(SENTINEL), false);
    assert.equal(text.includes(owner.cookie.split('=')[1]), false, 'the session token is never echoed');
    assert.equal(text.includes('"checks":'), true);
    // Raw observations / evaluator input / evidence are not part of any check.
    assert.equal(/"evidence"\s*:/.test(text), false);
    assert.equal(/"input"\s*:/.test(text), false);
    assert.equal(/"observations"\s*:/.test(text), false);
  });
});

test('W435 auth gate: signed-out 401 and real signed-in non-owner 403 for GET/HEAD/POST/PUT/PATCH/DELETE/OPTIONS; owner 200 and HEAD 200 empty', async () => {
  await withRuntime(async ({ ownerApi, secondApi, anonymousApi, db, bootstrap }) => {
    assert.ok(secondApi, 'a real signed-in non-owner session exists');
    const secondUserId = db.prepare("SELECT id FROM users WHERE email = ?").get(SECOND_USER.email)?.id;
    assert.equal(secondUserId, 'u_w435_second');
    assert.notEqual(secondUserId, bootstrap.owner.id, 'the second account is not the instance owner');
    const bodyFor = { status: 'Verified', verified: true, runtimeRoot: `/tmp/${SENTINEL}` };
    const beforeNonSession = nonSessionDigests(db);

    for (const method of ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
      const sentBody = method === 'GET' || method === 'HEAD' ? undefined : bodyFor;
      const anonymous = await anonymousApi.call(method, PATH, sentBody);
      assert.equal(anonymous.status, 401, `anonymous ${method} must be 401`);
      if (method !== 'HEAD') {
        assert.equal(anonymous.body?.code, 'auth/not-signed-in');
        assert.equal(anonymous.body?.status, undefined);
        assert.equal(anonymous.body?.verified, undefined);
        assert.equal(anonymous.body?.checks, undefined);
        assert.equal(anonymous.text.includes(SENTINEL), false);
      } else assert.equal(anonymous.text, '');

      const denied = await secondApi.call(method, PATH, sentBody);
      assert.equal(denied.status, 403, `non-owner ${method} must be 403`);
      if (method !== 'HEAD') {
        assert.equal(denied.body?.code, 'authz/route-not-wired');
        assert.equal(denied.body?.status, undefined, 'a non-owner never gets a verdict');
        assert.equal('checks' in denied.body, false);
        assert.equal(denied.text.includes('"checks"'), false);
        assert.equal(denied.text.includes(SENTINEL), false);
      } else assert.equal(denied.text, '');
    }

    const owner = await ownerApi.get(PATH);
    assert.equal(owner.status, 200);
    assertHonestSourceCheckout(owner.body);

    const head = await ownerApi.head(PATH);
    assert.equal(head.status, 200);
    assert.equal(head.text, '', 'HEAD has no response body');
    assert.equal(head.headers.get('cache-control'), 'no-store');

    // The refusal paths leaked no path/verdict: owner still reaches 200 and the
    // non-owner never got the same 200 route body.
    const after = await ownerApi.get(PATH);
    assert.equal(after.status, 200);
    assert.equal(after.headers.get('cache-control'), 'no-store');
    assert.deepEqual(nonSessionDigests(db), beforeNonSession,
      '401/403 for every method and the owner reads changed no non-auth table row');
  }, { nonowner: true });
});

test('W435 owner POST/PUT/PATCH/DELETE/OPTIONS are 405 with Allow GET, HEAD, no verdict, no body echo and no non-session row change', async () => {
  await withRuntime(async ({ ownerApi, db }) => {
    const baseline = await ownerApi.get(PATH);
    assert.equal(baseline.status, 200);
    assertHonestSourceCheckout(baseline.body);
    const baselineView = semanticView(baseline.body);
    const before = nonSessionDigests(db);

    const body = {
      runtimeRoot: `/tmp/${SENTINEL}`,
      packageInfoPath: `/tmp/${SENTINEL}/package-info.json`,
      artifactSha256: 'a'.repeat(64),
      channel: 'stable',
      status: 'Verified',
      verified: true,
      observations: { installed: { version: '9.9.9' } },
      attestations: { tested: { version: '9.9.9' }, testReceipt: { outcome: 'passed' } },
    };
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
      const sentBody = method === 'OPTIONS' ? undefined : body;
      const res = await ownerApi.call(method, PATH, sentBody);
      assert.equal(res.status, 405, `${method} must be 405`);
      assert.equal(res.body?.code, 'release_provenance_route/method_not_allowed');
      assert.equal(res.body?.error, 'method not allowed');
      assert.equal(res.body?.readOnly, true);
      assert.equal(res.body?.status, undefined, `${method} cannot ask for a verdict`);
      assert.equal(res.body?.verified, undefined);
      assert.equal('checks' in res.body, false);
      assert.equal(res.text.includes(SENTINEL), false, `${method} body is never echoed`);
      assert.equal(res.headers.get('cache-control'), 'no-store');
      const allow = (res.headers.get('allow') ?? '').split(',').map((item) => item.trim()).filter(Boolean);
      assert.deepEqual(allow, [...RELEASE_PROVENANCE_ROUTE_METHODS]);
      assert.deepEqual([...RELEASE_PROVENANCE_ROUTE_METHODS], ['GET', 'HEAD']);
    }

    // Method-override headers do not turn a refused write into a read.
    const override = await ownerApi.call('POST', PATH, body, { 'x-http-method-override': 'GET' });
    assert.equal(override.status, 405);
    assert.equal(override.text.includes(SENTINEL), false);

    const after = await ownerApi.get(PATH);
    assert.equal(after.status, 200);
    assert.deepEqual(semanticView(after.body), baselineView, 'GET after the refused methods is unchanged');
    assert.deepEqual(nonSessionDigests(db), before, 'no non-auth table row changed (settings/history/state intact)');
  });
});

test('W435 query/header injection and concurrent requests cannot steer the response; identity headers are refused; repeated GET is semantically deterministic', async () => {
  await withRuntime(async ({ ownerApi, db }) => {
    const baseline = await ownerApi.get(PATH);
    assert.equal(baseline.status, 200);
    assertHonestSourceCheckout(baseline.body);
    const baselineView = semanticView(baseline.body);
    const before = nonSessionDigests(db);

    const query = new URLSearchParams({
      runtimeRoot: `/tmp/${SENTINEL}`,
      packageInfoPath: `/tmp/${SENTINEL}/package-info.json`,
      packageManifestPath: `/tmp/${SENTINEL}/package-manifest.json`,
      packageManifest: `/tmp/${SENTINEL}/manifest.json`,
      artifactSha256: 'f'.repeat(64),
      now: '2030-01-01T00:00:00.000Z',
      channel: 'stable',
      ownerId: 'u_w435_second',
      status: 'Verified',
      verified: 'true',
      attestations: JSON.stringify({ tested: { version: '9.9.9' } }),
      observations: JSON.stringify({ installed: { version: '9.9.9' } }),
    });
    const injected = await ownerApi.get(`${PATH}?${query.toString()}`, {
      'x-shall-runtime-root': `/tmp/${SENTINEL}`,
      'x-runtime-root': `/tmp/${SENTINEL}`,
      'x-shall-now': '2030-01-01T00:00:00.000Z',
      'x-shall-channel': 'stable',
      'x-shall-status': 'Verified',
      'x-shall-verified': 'true',
      'x-request-id': `req-${SENTINEL}`,
      'x-forwarded-for': '127.0.0.1',
    });
    assert.equal(injected.status, 200);
    assertHonestSourceCheckout(injected.body);
    assert.deepEqual(semanticView(injected.body), baselineView,
      'query and non-identity headers change neither verdict nor facts');
    assert.equal(injected.text.includes(SENTINEL), false, 'no request value is echoed');
    assert.equal(injected.body.evaluatedAt.startsWith('2030'), false, 'request-supplied now is ignored');

    // A caller-supplied identity/owner header is refused by the trust fence
    // before the auth gate (400), never accepted as identity.
    const identity = await ownerApi.get(PATH, { 'x-shall-owner-id': 'u_w435_second' });
    assert.equal(identity.status, 400, 'self-asserted identity header is refused');
    assert.equal(identity.body?.code, 'principal/self-asserted-identity');
    assert.equal(identity.body?.status, undefined);
    assert.equal(identity.body?.verified, undefined);
    assert.equal(identity.text.includes(SENTINEL), false);

    // Concurrent injected requests must not cross-contaminate each other.
    const concurrent = await Promise.all(Array.from({ length: 4 }, (_value, index) => ownerApi.get(
      `${PATH}?runtimeRoot=${encodeURIComponent(`/tmp/W435_CONCURRENT_${index}`)}&status=Verified&verified=true&now=2030-01-01T00%3A00%3A00.000Z`,
      { 'x-request-id': `W435_CONCURRENT_${index}`, 'x-shall-channel': 'stable' },
    )));
    for (const [index, res] of concurrent.entries()) {
      assert.equal(res.status, 200);
      assert.deepEqual(semanticView(res.body), baselineView, `concurrent request ${index} sees the same verdict`);
      assert.equal(res.text.includes('W435_CONCURRENT_'), false, `concurrent request ${index} leaks no request value`);
    }

    // Sequential repeats: everything except the server clock fields is the same.
    const repeated = [];
    for (let index = 0; index < 3; index += 1) repeated.push(await ownerApi.get(PATH));
    for (const res of repeated) {
      assert.equal(res.status, 200);
      assertHonestSourceCheckout(res.body);
      assert.deepEqual(semanticView(res.body), baselineView, 'repeated GET is deterministic');
    }
    assert.equal(repeated[2].text.includes('"evidence":'), false);
    assert.equal(repeated[2].text.includes(SENTINEL), false);

    // Every authenticated request (not just this route) heartbeats the caller's
    // own session row inside the central auth gate. Verify that is the ONLY DB
    // change and that a read-only control route produces the same heartbeat.
    const sessionsBefore = sessionRows(db);
    const p1 = await ownerApi.get(PATH);
    assert.equal(p1.status, 200);
    const sessionsAfter = sessionRows(db);
    assert.deepEqual(changedSessionColumns(sessionsBefore, sessionsAfter).filter(
      (column) => !['last_seen_at', 'idle_expires_at'].includes(column),
    ), [], 'the only session columns touched are the auth heartbeat');
    assert.ok(changedSessionColumns(sessionsBefore, sessionsAfter).length > 0, 'the heartbeat was observed');

    const controlBefore = sessionRows(db);
    const control = await ownerApi.get('/api/v1/v7/readiness/history');
    assert.equal(control.status, 200, 'the read-only control route is reachable by the owner');
    const controlAfter = sessionRows(db);
    assert.ok(changedSessionColumns(controlBefore, controlAfter).length > 0,
      'the same heartbeat happens for a non-provenance authenticated read (it is the auth gate, not the route)');
    assert.deepEqual(nonSessionDigests(db), before,
      'no non-auth rows changed across baseline, injections, concurrency, repeats and a control read');
  });
});

test('W435 legacy runtime: GET/repeats/injected query/HEAD/405 leave every file byte+mode identical (only -shm excluded), zero fetch and zero child process', async () => {
  await withLegacyRuntime(async ({ runtime, app, db, dir }) => {
    const client = clientFor(app, null);
    const baseline = await client.get(PATH);
    assert.equal(baseline.status, 200);
    assertHonestSourceCheckout(baseline.body);
    const baselineView = semanticView(baseline.body);

    const before = fileSnapshot(dir);
    const tablesBefore = tableDigests(db);
    const fetchTrap = trapFetch();
    const childTrap = trapChildProcess();
    try {
      // Instrumentation self-check (harness only, before snapshots of the route
      // calls): both traps really see a child process.
      const spawned = childProcess.spawn('/bin/echo', ['w435-trap-check'], { stdio: 'ignore' });
      await once(spawned, 'close');
      const out = childProcess.execFileSync('/bin/echo', ['w435-trap-check'], { encoding: 'utf8' });
      assert.equal(out.trim(), 'w435-trap-check');
      assert.ok(childTrap.spawnCalls >= 1, 'async spawn trap works');
      if (childTrap.syncTrapped) assert.ok(childTrap.syncSpawnCalls >= 1, 'sync spawn trap works');
      childTrap.reset();

      assert.equal(baselineView.status, 'Unknown');
      const again = await client.get(PATH);
      assert.equal(again.status, 200);
      assert.deepEqual(semanticView(again.body), baselineView);

      const injected = await client.get(`${PATH}?runtimeRoot=${encodeURIComponent(`/tmp/${SENTINEL}`)}&now=2030-01-01T00%3A00%3A00.000Z&status=Verified&verified=true&artifactSha256=${'f'.repeat(64)}`);
      assert.equal(injected.status, 200);
      assert.deepEqual(semanticView(injected.body), baselineView);
      assert.equal(injected.text.includes(SENTINEL), false);

      const head = await client.head(PATH);
      assert.equal(head.status, 200);
      assert.equal(head.text, '');
      assert.equal(head.headers.get('cache-control'), 'no-store');

      for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
        const res = await client.call(method, PATH, method === 'OPTIONS' ? undefined : { status: 'Verified', verified: true });
        assert.equal(res.status, 405, `${method} is a 405 no-op without auth too`);
        assert.equal(res.body?.code, 'release_provenance_route/method_not_allowed');
        assert.equal(res.body?.status, undefined);
        assert.equal(res.text.includes(SENTINEL), false);
        assert.equal(res.headers.get('allow'), 'GET, HEAD');
      }

      const final = await client.get(PATH);
      assert.equal(final.status, 200);
      assert.deepEqual(semanticView(final.body), baselineView);

      assert.equal(fetchTrap.calls, 0, 'no outbound fetch during ANY route call');
      assert.equal(childTrap.spawnCalls, 0, 'no async child process spawned during ANY route call');
      assert.equal(childTrap.syncSpawnCalls, 0, 'no sync child process spawned during ANY route call');
    } finally {
      fetchTrap.restore();
      childTrap.restore();
    }

    assert.equal(fileSnapshot(dir), before,
      'the main SQLite file, the WAL and every non-SQLite file are unchanged (only -shm read marks excluded)');
    assert.deepEqual(tableDigests(db), tablesBefore, 'every SQLite table row is unchanged (no session table in legacy mode)');
  });
});

test('W435 readiness history: provenance GET never records/alters it (even before any readiness GET); a later readiness GET records its own check and provenance GETs leave it untouched', async () => {
  await withRuntime(async ({ ownerApi, db }) => {
    const historyKey = 'v7.readiness.history.v1';
    const historyRow = () => db.prepare('SELECT value_json, updated_at FROM workforce_settings WHERE key = ?').get(historyKey) ?? null;

    assert.equal(historyRow(), null, 'fresh runtime has no readiness history row yet');

    for (let index = 0; index < 3; index += 1) {
      const res = await ownerApi.get(PATH);
      assert.equal(res.status, 200);
      const runningMissing = res.body.missing.fields.running ?? [];
      assert.ok(runningMissing.includes('effectiveFlags'), 'no readiness snapshot exists yet');
      assert.equal(res.body.status, 'Unknown');
      assert.equal(res.body.verified, false);
    }
    assert.equal(historyRow(), null, 'provenance GET did not create a readiness history row');

    const readiness = await ownerApi.get('/api/v1/v7/readiness');
    assert.equal(readiness.status, 200);
    assert.ok(Array.isArray(readiness.body.readiness?.provenance));
    const afterReadiness = historyRow();
    assert.ok(afterReadiness && typeof afterReadiness.value_json === 'string', 'the readiness GET recorded its own check');
    assert.equal(JSON.parse(afterReadiness.value_json).checkNumber, 1);

    const withSnapshot = await ownerApi.get(PATH);
    assert.equal(withSnapshot.status, 200);
    assertHonestSourceCheckout(withSnapshot.body, { effectiveFlagsMissing: false });
    assert.equal((withSnapshot.body.missing.fields.running ?? []).includes('effectiveFlags'), false,
      'effectiveFlags come from the already-evaluated in-memory readiness snapshot');
    assert.deepEqual(historyRow(), afterReadiness, 'provenance GET after readiness did not rewrite the history row');

    for (let index = 0; index < 3; index += 1) {
      const res = await ownerApi.get(PATH);
      assert.equal(res.status, 200);
      assert.equal(res.body.status, 'Unknown');
      assert.equal(res.body.verified, false);
    }
    assert.deepEqual(historyRow(), afterReadiness, 'repeated provenance GETs left value_json + updated_at byte-identical');

    const readinessAgain = await ownerApi.get('/api/v1/v7/readiness');
    assert.equal(readinessAgain.status, 200);
    const afterSecond = historyRow();
    assert.notDeepEqual(afterSecond, afterReadiness, 'a readiness GET still records its own new check (existing behaviour, untouched by this route)');
    assert.equal(JSON.parse(afterSecond.value_json).checkNumber, 2);
    const afterSecondProv = await ownerApi.get(PATH);
    assert.equal(afterSecondProv.status, 200);
    assert.deepEqual(historyRow(), afterSecond, 'provenance GET after the second readiness check did not touch it');
  });
});

test('W435 fail-closed 503: empty/non-string/throwing source root, invalid clock or throwing collector returns the exact content-free 503', async () => {
  const now = () => new Date().toISOString();
  const invalidCases = [
    ['empty source root', { now, runtimeRoot: '' }],
    ['blank source root', { now, runtimeRoot: '   ' }],
    ['missing source root', { now }],
    ['null source root', { now, runtimeRoot: null }],
    ['numeric source root', { now, runtimeRoot: 42 }],
    ['throwing source root getter', Object.defineProperty({}, 'runtimeRoot', {
      enumerable: true, get() { throw new Error(`/Users/private/${SENTINEL} boom`); },
    })],
    ['invalid clock string', { now: () => 'not-a-clock', runtimeRoot: '/tmp' }],
    ['invalid clock Date', { now: () => new Date(Number.NaN), runtimeRoot: '/tmp' }],
    ['missing clock', { runtimeRoot: '/tmp' }],
    ['throwing collector getter', Object.defineProperty({ now, runtimeRoot: '/tmp' }, 'runtimeVersion', {
      enumerable: true, get() { throw new Error(`/Users/private/${SENTINEL} boom`); },
    })],
  ];
  for (const [label, deps] of invalidCases) {
    const app = handlerApp(deps);
    const res = await app.request(`http://localhost${PATH}`);
    assert.equal(res.status, 503, `${label} must fail closed with 503`);
    const text = await res.text();
    let body;
    try { body = JSON.parse(text); } catch { body = null; }
    assert.deepEqual(body, {
      error: 'release provenance is unavailable',
      code: 'release_provenance_route/unavailable',
      readOnly: true,
    }, `${label}: exact content-free body`);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.headers.get('allow'), null);
    assert.equal(text.includes(SENTINEL), false, `${label}: no error message leak`);
    assert.equal(text.includes('/Users/'), false, `${label}: no path leak`);
    assert.equal(/"(status|verified|checks|report|missing|contradictions)"\s*:/.test(text), false,
      `${label}: no verdict is returned on failure`);
  }

  // A request-supplied runtimeRoot cannot rescue an invalid server root.
  const queryApp = handlerApp({ now, runtimeRoot: '' });
  const queryRes = await queryApp.request(`http://localhost${PATH}?runtimeRoot=${encodeURIComponent(`/tmp/${SENTINEL}`)}`);
  assert.equal(queryRes.status, 503);
  assert.equal((await queryRes.text()).includes(SENTINEL), false);
});

// ===========================================================================
// SW-435-F1 (Medium) — FIXED in SW-443 / P0-10 (fail-closed route hardening).
//
// A source root that is a non-empty string but does NOT exist, or is an empty
// directory, is no longer accepted: the HTTP handler answers the exact
// content-free 503 (never a 200 Unknown with vacuous per-check Verified rows)
// and no verdict is returned. A valid source-checkout root still answers 200
// Unknown / verified:false.
// ===========================================================================
test('SW-435-F1 fixed: a nonexistent or empty source root returns the exact content-free 503 instead of 200 with vacuous Verified sub-checks', async () => {
  const now = () => new Date().toISOString();
  const nonexistent = join(tmpdir(), `shall-w435-missing-root-${randomUUID()}`);
  assert.throws(() => lstatSync(nonexistent), 'the nonexistent root really does not exist');
  const emptyDir = mkdtempSync(join(tmpdir(), 'shall-w435-empty-root-'));
  const expected503 = {
    error: 'release provenance is unavailable',
    code: 'release_provenance_route/unavailable',
    readOnly: true,
  };
  try {
    for (const [label, root] of [['nonexistent', nonexistent], ['empty directory', emptyDir]]) {
      const app = handlerApp({ now, runtimeRoot: root });
      const res = await app.request(`http://localhost${PATH}`);
      const text = await res.text();
      assert.equal(res.status, 503, `${label}: fail-closed 503`);
      assert.deepEqual(JSON.parse(text), expected503, `${label}: exact content-free body`);
      assert.equal(res.headers.get('cache-control'), 'no-store');
      assert.equal(res.headers.get('allow'), null);
      assert.equal(text.includes(SENTINEL), false, `${label}: no sentinel leak`);
      assert.equal(text.includes('/Users/'), false, `${label}: no path leak`);
      assert.equal(/"(status|verified|checks|report|missing|contradictions)"\s*:/.test(text), false,
        `${label}: no verdict is returned on failure`);
    }

    // With the observations the real app.js wiring always passes (health,
    // diagnostics, database readiness, versions) the same invalid root is 503
    // as well — the observation set cannot turn an unobservable root into 200.
    for (const [label, root] of [['nonexistent', nonexistent], ['empty directory', emptyDir]]) {
      const appLike = handlerApp({
        now,
        runtimeRoot: root,
        health: () => ({ status: 'ok', app: 'Vanthor', version: '0.1.0' }),
        databaseReadiness: () => ({ ready: true, migrations: Array.from({ length: 70 }, (_v, index) => index + 1) }),
        readinessLatest: () => null,
        runtimeVersion: '0.1.0', packageVersion: '0.1.0',
      });
      const appLikeRes = await appLike.request(`http://localhost${PATH}`);
      const appLikeText = await appLikeRes.text();
      assert.equal(appLikeRes.status, 503, `${label} + app-like observations: 503`);
      assert.deepEqual(JSON.parse(appLikeText), expected503);
      assert.equal(appLikeText.includes(SENTINEL), false);
      assert.equal(appLikeText.includes('/Users/'), false);
    }

    // The fix is not "always 503": a valid source-checkout root still answers
    // 200 Unknown / verified:false (the real-runtime proof is the owner GET test
    // above; this is the same handler path with the repo root).
    const valid = await handlerApp({ now, runtimeRoot: REPO }).request(`http://localhost${PATH}`);
    const validBody = await valid.json();
    assert.equal(valid.status, 200, 'a valid source-checkout root still answers 200');
    assert.equal(validBody.runtimeKind, 'source-checkout');
    assert.equal(validBody.status, 'Unknown');
    assert.equal(validBody.verified, false);
  } finally {
    rmSync(emptyDir, { recursive: true, force: true });
  }
});

// ===========================================================================
// SW-435-F2 (Low) — FIXED in SW-443 / P0-10 (fail-closed route hardening).
//
// Observation-source failures thrown by health/databaseReadiness/readinessLatest
// now propagate to the 503 catch instead of silently becoming a missing
// observation (200 Unknown). The thrown message/path is never echoed.
// ===========================================================================
test('SW-435-F2 fixed: a throwing observation source returns the exact content-free 503 (not a swallowed Unknown)', async () => {
  const now = () => new Date().toISOString();
  const expected503 = {
    error: 'release provenance is unavailable',
    code: 'release_provenance_route/unavailable',
    readOnly: true,
  };
  for (const [label, deps] of [
    ['databaseReadiness', {
      now, runtimeRoot: REPO,
      health: () => ({ status: 'ok', app: 'Vanthor', version: '0.1.0' }),
      databaseReadiness: () => { throw new Error(`/Users/private/${SENTINEL} boom`); },
      readinessLatest: () => null,
      runtimeVersion: '0.1.0', packageVersion: '0.1.0',
    }],
    ['health', {
      now, runtimeRoot: REPO,
      health: () => { throw new Error(`/Users/private/${SENTINEL} boom`); },
      databaseReadiness: () => ({ ready: true, migrations: Array.from({ length: 70 }, (_v, index) => index + 1) }),
      readinessLatest: () => null,
      runtimeVersion: '0.1.0', packageVersion: '0.1.0',
    }],
    ['readinessLatest', {
      now, runtimeRoot: REPO,
      health: () => ({ status: 'ok', app: 'Vanthor', version: '0.1.0' }),
      databaseReadiness: () => ({ ready: true, migrations: Array.from({ length: 70 }, (_v, index) => index + 1) }),
      readinessLatest: () => { throw new Error(`/Users/private/${SENTINEL} boom`); },
      runtimeVersion: '0.1.0', packageVersion: '0.1.0',
    }],
  ]) {
    const app = handlerApp(deps);
    const res = await app.request(`http://localhost${PATH}`);
    const text = await res.text();
    assert.equal(res.status, 503, `${label}: observation-source throw reaches the 503 catch`);
    assert.deepEqual(JSON.parse(text), expected503, `${label}: exact content-free body`);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.headers.get('allow'), null);
    assert.equal(text.includes(SENTINEL), false, `${label}: the thrown error message/path is not echoed`);
    assert.equal(text.includes('/Users/'), false);
    assert.equal(/"(status|verified|checks|report|missing|contradictions)"\s*:/.test(text), false,
      `${label}: no verdict is returned on failure`);
  }
});

test('W435 static wiring: the route helper has no write/network/child-process/request-input API, is registered once, and app.js keeps the owner-only GET/HEAD gate', () => {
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
  assert.equal(PATH, '/api/v1/v7/release/provenance');
  assert.equal(/app\.(post|put|patch|delete)\(RELEASE_PROVENANCE_ROUTE_PATH/.test(helper), false);

  const appSource = readFileSync(join(HERE, '../src/app.js'), 'utf8');
  const gateSource = readFileSync(join(HERE, '../src/requestAuthGate.js'), 'utf8');
  assert.equal((appSource.match(/registerReleaseRoute\(app/g) ?? []).length, 1, 'app registers the route once');
  assert.ok(appSource.includes("from './releaseRoute.js'"));
  // APPJS-EXTRACTION-5: the auth gate body now lives in requestAuthGate.js.
  assert.equal((gateSource.split(`'${PATH}'`).length - 1), 1, 'the auth gate names the route path once');
  assert.ok(gateSource.includes("if (path === '/api/v1/v7/release/provenance') {"));
  assert.ok(gateSource.includes("if (authIsInstanceOwner(ctx)) return null;"));
  assert.ok(gateSource.includes("authGateDeny(c, 403, 'authz/route-not-wired', 'release provenance is restricted to the instance owner')"));
  assert.ok(appSource.includes('runtimeRoot: SOURCE_ROOT'));
  assert.ok(appSource.includes('readinessLatest: () => v7Readiness.latest()'));
  assert.ok(appSource.includes('databaseReadiness: readDatabaseReadiness'));
});
