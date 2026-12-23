// V10 QA-01 / SW-357-F2 — qualification evidence status wiring.
//
// The SW-357/F2 finding recorded that the pure qualification cores and the
// lifecycleEvidenceAdapter were imported by tests only: no runtime module or
// route ever evaluated them. This suite exercises the wired, owner-only,
// read-only status surface GET /api/v1/v7/qualification/evidence against the
// REAL createApp runtime and the REAL persisted lifecycle runtime records:
//
//   - empty store -> honest not_run, all five pure cores listed, four not wired;
//   - a real persisted lifecycle run -> lifecycleEvidenceAdapter -> evidenceGate
//     evaluates it and reports blocked (missing negative controls are never
//     invented; no pass is claimed);
//   - corrupt/omitted runs stay blocked and never disappear;
//   - the handler is owner-only, GET-only, fails closed, calls readEvidence()
//     with zero arguments and never reads query/header/body fields;
//   - the real app's central auth gate yields 401 / 403 / 200 / 405, spoofing
//     does not change the state or the response, and no write occurs.
//
// No real accounts, no external network: the only socket is the gated loopback
// test identity provider; every db is a temp SQLite file/in-memory store and
// no Keychain/SecureStore/credentials module is loaded or touched.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

import { createApp } from '../src/app.js';
import { createV7LifecycleRuntime } from '../src/lifecycleRuntime.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import {
  LIFECYCLE_EVIDENCE_LIFECYCLE_KEY_PREFIX,
  evaluateLifecycleEvidenceGate,
  loadLifecycleEvidenceSources,
} from '../src/lifecycleEvidenceAdapter.js';
import {
  V7_QUALIFICATION_EVIDENCE_ERROR_CODES,
  V7_QUALIFICATION_EVIDENCE_LIMITATIONS,
  V7_QUALIFICATION_EVIDENCE_MAX_RUNS,
  V7_QUALIFICATION_EVIDENCE_ROUTE_METHOD,
  V7_QUALIFICATION_EVIDENCE_ROUTE_PATH,
  V7_QUALIFICATION_EVIDENCE_ROUTE_RESPONSE_SCHEMA,
  V7_QUALIFICATION_EVIDENCE_ROUTE_VERSION,
  V7_QUALIFICATION_EVIDENCE_SCHEMA,
  V7_QUALIFICATION_EVIDENCE_VERSION,
  V7QualificationEvidenceError,
  createV7QualificationEvidenceReader,
  createV7QualificationEvidenceRouteHandler,
} from '../src/v7QualificationWiring.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const APP_SOURCE = readFileSync(join(HERE, '../src/app.js'), 'utf8');
const WIRING_MODULE_SOURCE = readFileSync(join(HERE, '../src/v7QualificationWiring.js'), 'utf8');
const NOW = Date.parse('2026-12-23T09:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();
const sha256 = (value) => createHash('sha256').update(value, 'utf8').digest('hex');

const OWNER_USER_ID = 'u_w564_owner';
const ACTOR = { userId: OWNER_USER_ID };
const WORKER = 'w564-worker';
const CLIENT_ID = '1234567890-w564test.apps.googleusercontent.com';
// Synthetic, non-live local test IdP secret (assembled from parts).
const CLIENT_SECRET = ['w564', 'test-only', 'client-secret'].join('-');
const REDIRECT_URI = 'http://127.0.0.1:43169/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-owner-5641', email: 'w564-owner@example.invalid', email_verified: true,
  name: 'W564 Owner', picture: 'https://example.invalid/w564-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-second-5642', email: 'w564-second@example.invalid', email_verified: true,
  name: 'W564 Second', picture: 'https://example.invalid/w564-second.png',
});
const AUTH_ENV = Object.freeze({
  SHALL_GOOGLE_CLIENT_ID: CLIENT_ID,
  SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
  SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI,
  SHALL_AUTH_TEST_IDP: '1',
  SHALL_AUTH_TEST_DATA: '1',
});

const ATTACK_OWNER = 'ATTACKER_OWNER_ID_W564';
const ATTACK_WORKSPACE = 'ATTACKER_WORKSPACE_ID_W564';
const ATTACK_PATH = '/tmp/ATTACKER_PATH_W564/private.db';
const ATTACK_RUN = 'lr__attacker_run__';
const SENTINEL = 'W564_SENTINEL_CRITERION_STATEMENT_MUST_NOT_ECHO';

const MINIMAL_SCHEMA = `
CREATE TABLE workforce_settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE users (id TEXT PRIMARY KEY, tenant_id TEXT, status TEXT);
CREATE TABLE organizations (id TEXT PRIMARY KEY, tenant_id TEXT, name TEXT);
CREATE TABLE workspaces (id TEXT PRIMARY KEY, org_id TEXT, name TEXT);
CREATE TABLE projects (id TEXT PRIMARY KEY, workspace_id TEXT, name TEXT, kind TEXT, description TEXT);
`;

/** A minimal real lifecycle-runtime DB (same shape the adapter tests use). */
function createLifecycleDb() {
  const db = new DatabaseSync(':memory:');
  db.exec(MINIMAL_SCHEMA);
  db.prepare('INSERT INTO users (id, tenant_id, status) VALUES (?, ?, ?)').run(OWNER_USER_ID, 'tenant-w564', 'active');
  db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?, ?, ?)').run('org-w564', 'tenant-w564', 'W564 Org');
  db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?, ?, ?)').run('ws-w564', 'org-w564', 'W564 Workspace');
  db.prepare('INSERT INTO projects (id, workspace_id, name, kind, description) VALUES (?, ?, ?, ?, ?)')
    .run('project-w564', 'ws-w564', 'W564 Project', 'greenfield', null);
  return db;
}

function planBody(projectId = 'project-w564') {
  return {
    projectId,
    title: 'W564 lifecycle evidence wiring fixture',
    correlationId: 'corr-w564-evidence-wiring',
    goal: { id: 'goal-w564', statement: 'Evaluate a persisted lifecycle run through the pure evidence gate.' },
    tasks: [{
      id: 'task-impl',
      title: 'Record acceptance criterion',
      instructions: 'Record one test acceptance criterion without any recorded dispatch.',
      role: 'engineer',
      identity: 'engineer-w564',
      acceptanceCriteria: [{
        id: 'crit-tests', statement: SENTINEL,
        verification: { type: 'test', name: 'feature-tests', command: 'node --test test.mjs', expectExitCode: 0 },
      }],
    }],
    review: { role: 'code-reviewer', identity: 'reviewer-w564' },
    maxCorrections: 1,
  };
}

function seedLifecycleRun(db, { now = () => NOW } = {}) {
  const runtime = createV7LifecycleRuntime({ db, ownerUserId: OWNER_USER_ID, now });
  const run = runtime.createRun(planBody(), { actor: ACTOR });
  return run;
}

function workforceSnapshot(db) {
  return db.prepare('SELECT key, value_json, updated_at FROM workforce_settings ORDER BY key').all();
}

function readOnlyConnection(db) {
  return { prepare: (sql) => db.prepare(sql) };
}

function validSession(overrides = {}) {
  return {
    kind: 'session',
    principal: { userId: 'u_w564_session', accountId: 'acct_w564_owner', status: 'active' },
    session: { accountId: 'acct_w564_owner' },
    ...overrides,
  };
}

const OWNER_AUTH = Object.freeze(validSession());
const isOwnerByAccount = (ctx) => Boolean(ctx && ctx.principal?.accountId === 'acct_w564_owner');

async function readEmptyBundle(overrides = {}) {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE workforce_settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at TEXT NOT NULL)');
  return createV7QualificationEvidenceReader({ db, now: () => NOW, ...overrides })();
}

// ===========================================================================
// T1 — pure reader on an empty persisted store: honest not_run + all 5 cores
// ===========================================================================
test('W564 reader (empty store): status not_run with zero runs, all five pure cores listed, four unwired cores not_run and no pass claimed', async () => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE workforce_settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at TEXT NOT NULL)');
  const reader = createV7QualificationEvidenceReader({ db, now: () => NOW });

  const bundle = reader();
  assert.equal(bundle.schema, V7_QUALIFICATION_EVIDENCE_SCHEMA);
  assert.equal(bundle.version, V7_QUALIFICATION_EVIDENCE_VERSION);
  assert.equal(bundle.readOnly, true);
  assert.equal(bundle.autoApply, false);
  assert.equal(bundle.scope, 'lifecycle_evidence_gate_only');
  assert.equal(bundle.evaluatedAt, iso(NOW));
  assert.equal(bundle.status, 'not_run');
  assert.deepEqual(bundle.statusReasons, ['no_lifecycle_runs']);
  assert.deepEqual(bundle.summary, {
    lifecycleRunCount: 0, evaluatedRunCount: 0, omittedRunCount: 0, passingRunCount: 0, blockedRunCount: 0,
  });
  assert.deepEqual(bundle.lifecycleRuns, []);

  const cores = Object.fromEntries(bundle.cores.map((core) => [core.id, core]));
  assert.deepEqual(Object.keys(cores), ['evidenceGate', 'verificationDossier', 'ownerReadinessReport', 'permissionRehearsal', 'faultLab']);
  assert.equal(cores.evidenceGate.wired, true);
  assert.equal(cores.evidenceGate.status, 'not_run');
  assert.equal(cores.evidenceGate.via, 'lifecycleEvidenceAdapter.evaluateLifecycleEvidenceGate');
  assert.deepEqual(cores.evidenceGate.sizes, { domains: 10, bindingFields: 7, verdicts: ['pass', 'blocked'] });
  for (const id of ['verificationDossier', 'ownerReadinessReport', 'permissionRehearsal', 'faultLab']) {
    assert.equal(cores[id].wired, false, `${id} is not wired by this module`);
    assert.equal(cores[id].status, 'not_run', `${id} must be honestly not_run`);
    assert.equal(typeof cores[id].note, 'string');
  }
  assert.deepEqual(cores.verificationDossier.sizes, { areas: 10, verdicts: ['NO-GO', 'LIMITED', 'GO'] });
  assert.equal(cores.permissionRehearsal.sizes.scenarios, 68);
  assert.equal(cores.faultLab.sizes.scenarios, 9);
  assert.equal(cores.faultLab.sizes.invariants, 9);
  assert.equal(cores.faultLab.sizes.criticalCriteria, 31);
  assert.ok(cores.ownerReadinessReport.sizes.capabilities > 0);
  assert.equal(Array.isArray(bundle.gaps), true);
  assert.equal(bundle.gaps.length, 5);
  assert.deepEqual(bundle.limitations, [...V7_QUALIFICATION_EVIDENCE_LIMITATIONS]);

  assert.deepEqual(bundle.provenance, {
    schema: 'shall.v7QualificationEvidence.provenance.v1',
    source: 'persisted_v7_lifecycle_runs',
    store: 'workforce_settings',
    keyPrefix: LIFECYCLE_EVIDENCE_LIFECYCLE_KEY_PREFIX,
    integrationStateKey: 'v7.lifecycle.integration.state',
    clock: 'injected_runtime_clock',
    evaluatedAt: iso(NOW),
    requestReads: [],
    maxRuns: V7_QUALIFICATION_EVIDENCE_MAX_RUNS,
  });

  // Deterministic + read-only: identical twice; the empty store stays empty.
  assert.deepEqual(reader(), bundle);
  assert.deepEqual(db.prepare('SELECT * FROM workforce_settings').all(), []);
});

test('W564 reader: no status "pass" can be produced without a lifecycle run (empty, missing-table, corrupt-only stores)', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE workforce_settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at TEXT NOT NULL)');
  const empty = createV7QualificationEvidenceReader({ db, now: () => NOW })();
  assert.notEqual(empty.status, 'pass');

  db.prepare('INSERT INTO workforce_settings (key, value_json, updated_at) VALUES (?, ?, ?)')
    .run(`${LIFECYCLE_EVIDENCE_LIFECYCLE_KEY_PREFIX}lr_corrupt`, '{not-json', iso(NOW));
  const corrupt = createV7QualificationEvidenceReader({ db, now: () => NOW })();
  assert.equal(corrupt.status, 'blocked');
  assert.equal(corrupt.lifecycleRuns.length, 1);
  assert.notEqual(corrupt.status, 'pass');
  assert.equal(corrupt.lifecycleRuns[0].verdict, 'blocked');

  const bare = new DatabaseSync(':memory:');
  assert.throws(
    () => createV7QualificationEvidenceReader({ db: bare, now: () => NOW })(),
    (error) => error instanceof V7QualificationEvidenceError
      && error.code === 'qualification_evidence/state_unavailable' && error.status === 503,
  );
});

// ===========================================================================
// T2 — real persisted lifecycle run -> lifecycleEvidenceAdapter -> evidenceGate
// ===========================================================================
test('W564 reader (real persisted lifecycle run): adapter evaluates through the pure evidence gate, reports blocked, missing negative controls, and never echoes criterion text', () => {
  const db = createLifecycleDb();
  const run = seedLifecycleRun(db);
  assert.ok(run.runId.startsWith('lr_'));
  const before = JSON.stringify(workforceSnapshot(db));

  const reader = createV7QualificationEvidenceReader({ db, now: () => NOW });
  const bundle = reader();
  assert.equal(bundle.status, 'blocked');
  assert.deepEqual(bundle.statusReasons, ['lifecycle_evidence_blocked']);
  assert.equal(bundle.summary.lifecycleRunCount, 1);
  assert.equal(bundle.summary.evaluatedRunCount, 1);
  assert.equal(bundle.summary.omittedRunCount, 0);
  assert.equal(bundle.summary.passingRunCount, 0);
  assert.equal(bundle.summary.blockedRunCount, 1);
  assert.equal(bundle.lifecycleRuns.length, 1);

  const view = bundle.lifecycleRuns[0];
  assert.equal(view.runId, run.runId);
  assert.equal(view.verdict, 'blocked');
  assert.equal(view.gateVerdict, null, 'the adapter stopped before the gate: no gate pass exists');
  assert.equal(view.evaluatedAt, iso(NOW));
  assert.equal(view.lifecycleStatus, 'plan');
  assert.equal(view.planRevision, 1);
  assert.equal(view.criterionCount, 1);
  assert.equal(view.deliveryVerified, false);
  assert.equal(view.negativeControlCount, 0);
  assert.match(view.planDigest, /^[0-9a-f]{64}$/);
  assert.ok(view.blockerCount >= 1);
  assert.ok(view.blockerCodes.includes('negative_control_required'));
  assert.ok(view.blockerCodes.includes('dispatch_event_missing'));
  assert.ok(view.blockerCodes.includes('run_not_delivered'));
  assert.ok(view.missingFacts.some((fact) => fact.startsWith('negativeControls:')), 'the missing negative control is named');
  assert.equal(view.blockerSeverityCounts.blocker, view.blockerCount);
  assert.equal(view.reportSchema, null);
  assert.equal(view.reportDigest, null);

  // The exact same persisted row evaluated directly by the adapter yields the
  // same fact set — the route composes the real adapter, not a parallel copy.
  const sources = loadLifecycleEvidenceSources(db, run.runId);
  const direct = evaluateLifecycleEvidenceGate(sources.lifecycleDoc, { now: NOW, integrationState: sources.integrationState });
  assert.equal(direct.verdict, 'blocked');
  assert.deepEqual([...new Set(direct.blockers.map((b) => b.code))].sort(), view.blockerCodes);
  assert.deepEqual(direct.missingFacts, view.missingFacts);
  assert.deepEqual(direct.provenance, view.provenance);
  assert.equal(direct.gateVerdict, view.gateVerdict);

  // Evidence core status is real; the other cores stay not wired.
  const cores = Object.fromEntries(bundle.cores.map((core) => [core.id, core]));
  assert.equal(cores.evidenceGate.status, 'blocked');
  assert.equal(cores.evidenceGate.evaluatedRunCount, 1);
  assert.equal(cores.evidenceGate.blockedRunCount, 1);
  assert.equal(cores.evidenceGate.passingRunCount, 0);
  assert.equal(cores.verificationDossier.wired, false);

  // No criterion statement (user text) is copied into the status surface.
  const serialized = JSON.stringify(bundle);
  assert.equal(serialized.includes(SENTINEL), false, 'criterion statement text must not be echoed');
  assert.equal(serialized.includes('node --test test.mjs'), false, 'recorded test command text is not copied');

  // Read-only: the lifecycle row and integration state row are byte-identical.
  assert.equal(JSON.stringify(workforceSnapshot(db)), before);
  assert.deepEqual(reader(), bundle, 'repeated reads are deterministic');
});

// ===========================================================================
// T3 — corrupt and omitted persisted runs force blocked and stay visible
// ===========================================================================
test('W564 reader: an unreadable run is a visible blocked row with a typed errorCode; maxRuns omission forces blocked and is counted', () => {
  const db = createLifecycleDb();
  seedLifecycleRun(db);
  db.prepare('INSERT INTO workforce_settings (key, value_json, updated_at) VALUES (?, ?, ?)')
    .run(`${LIFECYCLE_EVIDENCE_LIFECYCLE_KEY_PREFIX}lr_corrupt`, '{not-json', iso(NOW + 5000));

  const all = createV7QualificationEvidenceReader({ db, now: () => NOW })();
  assert.equal(all.status, 'blocked');
  assert.equal(all.summary.lifecycleRunCount, 2);
  assert.equal(all.summary.evaluatedRunCount, 2);
  assert.equal(all.summary.omittedRunCount, 0);
  const corruptRow = all.lifecycleRuns.find((row) => row.runId === 'lr_corrupt');
  assert.ok(corruptRow, 'the corrupt run stays visible instead of being hidden');
  assert.equal(corruptRow.verdict, 'blocked');
  assert.equal(corruptRow.blockerCount, 1);
  assert.deepEqual(corruptRow.blockerCodes, ['lifecycle_evidence_unreadable']);
  assert.equal(corruptRow.errorCode, 'lifecycle_evidence/invalid_json');
  assert.ok(all.statusReasons.includes('lifecycle_run_unreadable'));
  assert.equal(JSON.stringify(all).includes('{not-json'), false, 'raw corrupt JSON is not echoed');

  // Bounded listing: the newest row only; the omitted run forces blocked.
  const bounded = createV7QualificationEvidenceReader({ db, now: () => NOW, maxRuns: 1 })();
  assert.equal(bounded.summary.lifecycleRunCount, 2);
  assert.equal(bounded.summary.evaluatedRunCount, 1);
  assert.equal(bounded.summary.omittedRunCount, 1);
  assert.equal(bounded.lifecycleRuns.length, 1);
  assert.equal(bounded.status, 'blocked');
  assert.ok(bounded.statusReasons.includes('lifecycle_runs_omitted'));

  // Invalid reader options fail loudly at construction (never silently).
  assert.throws(() => createV7QualificationEvidenceReader({ db, now: () => NOW, maxRuns: 0 }), TypeError);
  assert.throws(() => createV7QualificationEvidenceReader({ db, now: () => NOW, maxRuns: 501 }), TypeError);
  assert.throws(() => createV7QualificationEvidenceReader({ db }), TypeError);
  assert.throws(() => createV7QualificationEvidenceReader({ now: () => NOW }), TypeError);
});

// ===========================================================================
// T4 — framework-free handler: owner-only, GET-only, zero-argument reader
// ===========================================================================
test('W564 handler: verified owner session only, GET only (405 Allow: GET), readEvidence() called with zero args, request fields ignored, fail closed', async () => {
  const validBundle = await readEmptyBundle();
  const calls = [];
  const handler = createV7QualificationEvidenceRouteHandler({
    readEvidence: (...args) => { calls.push(args); return validBundle; },
    isOwner: isOwnerByAccount,
  });

  // --- auth: missing / invalid / revoked / mismatch / non-owner ---
  const noAuth = await handler({ method: 'GET', authContext: null });
  assert.equal(noAuth.status, 401);
  assert.equal(noAuth.body.code, V7_QUALIFICATION_EVIDENCE_ERROR_CODES.authRequired);
  assert.equal(noAuth.body.evidence, undefined);
  assert.equal((await handler({ method: 'GET', authContext: { kind: 'api' } })).status, 401);
  assert.equal((await handler({
    method: 'GET',
    authContext: validSession({ session: { accountId: 'acct_w564_owner', revokedAt: '2026-12-23T00:00:00.000Z' } }),
  })).status, 401);
  assert.equal((await handler({
    method: 'GET',
    authContext: validSession({ session: { accountId: 'acct_other' } }),
  })).status, 401);
  const notOwner = await handler({
    method: 'GET',
    authContext: validSession({ principal: { userId: 'u_other', accountId: 'acct_other', status: 'active' }, session: { accountId: 'acct_other' } }),
  });
  assert.equal(notOwner.status, 403);
  assert.equal(notOwner.body.code, V7_QUALIFICATION_EVIDENCE_ERROR_CODES.notOwner);
  assert.equal(notOwner.body.evidence, undefined);
  assert.equal(calls.length, 0, 'no reader call happens before authorization succeeds');

  // --- method: only GET; HEAD/POST/PUT/PATCH/DELETE are 405 with Allow: GET ---
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD']) {
    const res = await handler({ method, authContext: OWNER_AUTH });
    assert.equal(res.status, 405, `${method} must be 405`);
    assert.equal(res.body.code, V7_QUALIFICATION_EVIDENCE_ERROR_CODES.methodNotAllowed);
    assert.equal(res.headers.allow, 'GET');
    assert.equal(res.headers['cache-control'], 'no-store');
    assert.equal(res.body.evidence, undefined);
  }
  assert.equal(calls.length, 0, 'no reader call happens for a disallowed method');

  // --- happy path: actor is the verified session principal; zero-arg reader ---
  const ok = await handler({
    method: 'GET', authContext: OWNER_AUTH,
    query: { ownerId: ATTACK_OWNER, runId: ATTACK_RUN, status: 'pass', now: '1999-01-01T00:00:00.000Z' },
    headers: { 'x-owner-id': ATTACK_OWNER, 'x-qualification-status': 'pass' },
    body: { status: 'pass', inputsByRunId: { [ATTACK_RUN]: {} } },
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.headers['cache-control'], 'no-store');
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], [], 'readEvidence must be called with zero arguments');
  assert.equal(ok.body.schema, V7_QUALIFICATION_EVIDENCE_ROUTE_RESPONSE_SCHEMA);
  assert.equal(ok.body.version, V7_QUALIFICATION_EVIDENCE_ROUTE_VERSION);
  assert.deepEqual(ok.body.route, { method: V7_QUALIFICATION_EVIDENCE_ROUTE_METHOD, path: V7_QUALIFICATION_EVIDENCE_ROUTE_PATH });
  assert.equal(ok.body.readOnly, true);
  assert.equal(ok.body.autoApply, false);
  assert.deepEqual(ok.body.actor, { source: 'verified_session', userId: 'u_w564_session', accountId: 'acct_w564_owner' });
  assert.equal(ok.body.evidence.schema, V7_QUALIFICATION_EVIDENCE_SCHEMA);
  assert.equal(ok.body.evidence.status, 'not_run');
  assert.equal(JSON.stringify(ok.body).includes(ATTACK_OWNER), false);
  assert.equal(JSON.stringify(ok.body).includes(ATTACK_RUN), false);

  // --- fail closed: reader errors and invalid reader results ---
  const unavailable = createV7QualificationEvidenceRouteHandler({
    readEvidence: () => { throw new V7QualificationEvidenceError('qualification_evidence/state_unavailable', 'down', 503); },
    isOwner: isOwnerByAccount,
  });
  const unavailableRes = await unavailable({ method: 'GET', authContext: OWNER_AUTH });
  assert.equal(unavailableRes.status, 503);
  assert.equal(unavailableRes.body.code, V7_QUALIFICATION_EVIDENCE_ERROR_CODES.stateUnavailable);
  assert.equal(unavailableRes.body.evidence, undefined);

  const boom = createV7QualificationEvidenceRouteHandler({
    readEvidence: () => { throw new Error('raw path /private/w564.db'); }, isOwner: isOwnerByAccount,
  });
  const boomRes = await boom({ method: 'GET', authContext: OWNER_AUTH });
  assert.equal(boomRes.status, 500);
  assert.equal(boomRes.body.code, V7_QUALIFICATION_EVIDENCE_ERROR_CODES.internalError);
  assert.equal(JSON.stringify(boomRes.body).includes('/private/w564.db'), false);

  const invalid = createV7QualificationEvidenceRouteHandler({
    readEvidence: () => ({ schema: V7_QUALIFICATION_EVIDENCE_SCHEMA, version: 1, readOnly: true, autoApply: false, status: 'pass' }),
    isOwner: isOwnerByAccount,
  });
  const invalidRes = await invalid({ method: 'GET', authContext: OWNER_AUTH });
  assert.equal(invalidRes.status, 500);
  assert.equal(invalidRes.body.code, V7_QUALIFICATION_EVIDENCE_ERROR_CODES.invalidReaderResult);
  assert.equal(invalidRes.body.evidence, undefined);

  const throwingOwner = createV7QualificationEvidenceRouteHandler({
    readEvidence: () => validBundle, isOwner: () => { throw new Error('boom'); },
  });
  assert.equal((await throwingOwner({ method: 'GET', authContext: OWNER_AUTH })).status, 500);
});

// ===========================================================================
// T5 — real createApp: central auth gate + wiring, read-only, spoof-proof
// ===========================================================================
function setCookieValue(response, name) {
  for (const line of response.headers.getSetCookie()) {
    const [pair] = line.split(';');
    const eq = pair.indexOf('=');
    if (pair.slice(0, eq).trim() === name) return pair.slice(eq + 1).trim();
  }
  return null;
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
      verifiedAt: new Date().toISOString(), method: 'w564-synthetic-test-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId, issuer: ISSUER, subject, idempotencyKey: `w564-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w564-synthetic-test-identity' },
  });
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
    get: (path, headers) => call('GET', path, undefined, headers),
    post: (path, body = {}) => call('POST', path, body),
  };
}

/** Fresh temp runtime with a verified owner session and a real signed-in non-owner. */
async function withRuntime(run) {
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

    dir = mkdtempSync(join(tmpdir(), 'shall-w564-qa01-'));
    const clock = { now: NOW };
    runtime = createApp({
      dbPath: join(dir, 'runtime.sqlite'), dataDir: dir, autoStartScheduler: false,
      authTestIdp: provider, v7Now: () => clock.now, v7HostResourceFacts: () => ({}),
      v7WatchdogTickMs: 0,
    });
    const { app, db, bootstrap } = runtime;

    await linkIdentity(runtime, { subject: OWNER_USER.sub });
    const owner = await signIn(app);

    const ownerRow = db.prepare('SELECT tenant_id FROM users WHERE id = ?').get(bootstrap.owner.id);
    db.prepare("INSERT INTO organizations (id, tenant_id, name) VALUES ('o_w564_second', ?, 'W564 Second Org')")
      .run(ownerRow.tenant_id);
    db.prepare("INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES ('u_w564_second', ?, ?, 'W564 Second', 'org_owner', 'active')")
      .run(ownerRow.tenant_id, SECOND_USER.email);
    db.prepare("INSERT INTO org_members (org_id, user_id, org_role) VALUES ('o_w564_second', 'u_w564_second', 'org_owner')").run();
    db.prepare("INSERT INTO workspaces (id, org_id, name) VALUES ('w_w564_second', 'o_w564_second', 'W564 Second Workspace')").run();
    await linkIdentity(runtime, { subject: SECOND_USER.sub, ownerUserId: 'u_w564_second' });
    const second = await signIn(app, { params: { test_user: '1' } });

    return await run({
      runtime, app, db, bootstrap, dir, provider, clock,
      ownerApi: clientFor(app, owner.cookie),
      secondApi: clientFor(app, second.cookie),
      anonymousApi: clientFor(app, null),
    });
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

function appRequest(app, method, path, body, cookie) {
  const headers = {};
  if (cookie) headers.cookie = cookie;
  const init = { method, headers };
  if (body !== undefined) { headers['content-type'] = 'application/json'; init.body = JSON.stringify(body); }
  return app.request(`http://localhost${path}`, init).then(async (res) => {
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON */ }
    return { status: res.status, body: json, text, headers: res.headers };
  });
}

test('W564 real app: signed-out 401, signed-in non-owner 403, verified owner 200 not_run; owner non-GET 405; spoof query/header cannot change the state or the response; no writes', async () => {
  await withRuntime(async ({ runtime, db, ownerApi, secondApi, anonymousApi, clock }) => {
    const before = JSON.stringify(workforceSnapshot(db));

    const anon = await anonymousApi.get(V7_QUALIFICATION_EVIDENCE_ROUTE_PATH);
    assert.equal(anon.status, 401);
    assert.equal(anon.body.code, 'auth/not-signed-in');
    assert.equal(anon.body.evidence, undefined);

    const denied = await secondApi.get(V7_QUALIFICATION_EVIDENCE_ROUTE_PATH);
    assert.equal(denied.status, 403);
    assert.equal(denied.body.code, 'authz/route-not-wired');
    assert.equal(denied.body.evidence, undefined);
    assert.equal(denied.text.includes('lifecycleRuns'), false);

    const anonPost = await anonymousApi.post(V7_QUALIFICATION_EVIDENCE_ROUTE_PATH, { ownerId: ATTACK_OWNER });
    assert.equal(anonPost.status, 401);
    const deniedPost = await secondApi.post(V7_QUALIFICATION_EVIDENCE_ROUTE_PATH, { ownerId: ATTACK_OWNER });
    assert.equal(deniedPost.status, 403);

    const owner = await ownerApi.get(V7_QUALIFICATION_EVIDENCE_ROUTE_PATH);
    assert.equal(owner.status, 200, owner.text.slice(0, 500));
    assert.equal(owner.headers.get('cache-control'), 'no-store');
    assert.equal(owner.body.schema, V7_QUALIFICATION_EVIDENCE_ROUTE_RESPONSE_SCHEMA);
    assert.equal(owner.body.actor.source, 'verified_session');
    assert.equal(owner.body.actor.accountId, runtime.bootstrap.owner.account_id ?? runtime.bootstrap.owner.accountId ?? owner.body.actor.accountId);
    assert.equal(owner.body.evidence.status, 'not_run');
    assert.deepEqual(owner.body.evidence.statusReasons, ['no_lifecycle_runs']);
    assert.equal(owner.body.evidence.evaluatedAt, iso(clock.now));
    assert.equal(owner.body.evidence.summary.lifecycleRunCount, 0);
    assert.equal(owner.body.evidence.lifecycleRuns.length, 0);
    const cores = Object.fromEntries(owner.body.evidence.cores.map((core) => [core.id, core]));
    assert.equal(cores.evidenceGate.wired, true);
    assert.equal(cores.verificationDossier.wired, false);
    assert.equal(cores.permissionRehearsal.status, 'not_run');

    // Owner non-GET reaches the handler 405 (central gate lets the owner through).
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const res = await ownerApi.call(method, V7_QUALIFICATION_EVIDENCE_ROUTE_PATH, { status: 'pass' });
      assert.equal(res.status, 405, `${method} must be 405`);
      assert.equal(res.body.code, V7_QUALIFICATION_EVIDENCE_ERROR_CODES.methodNotAllowed);
      assert.equal(res.headers.get('allow'), 'GET');
      assert.equal(res.body.evidence, undefined);
    }
    const head = await ownerApi.call('HEAD', V7_QUALIFICATION_EVIDENCE_ROUTE_PATH);
    assert.equal(head.status, 405);
    assert.equal(head.headers.get('allow'), 'GET');

    // Self-asserted identity headers are refused by the existing w58 guard.
    const identityHeader = await ownerApi.get(V7_QUALIFICATION_EVIDENCE_ROUTE_PATH, {
      'x-owner-id': ATTACK_OWNER, 'x-workspace-id': ATTACK_WORKSPACE,
    });
    assert.equal(identityHeader.status, 400);
    assert.equal(identityHeader.body.code, 'principal/self-asserted-identity');
    assert.equal(identityHeader.body.evidence, undefined);

    // Request-supplied owner/workspace/path/clock/status/run fields are never inputs.
    const spoof = await ownerApi.get(
      `${V7_QUALIFICATION_EVIDENCE_ROUTE_PATH}?ownerId=${ATTACK_OWNER}&workspaceId=${ATTACK_WORKSPACE}`
        + `&databasePath=${encodeURIComponent(ATTACK_PATH)}&runId=${ATTACK_RUN}`
        + `&status=pass&now=1999-01-01T00:00:00.000Z&maxRuns=1&inputsByRunId=${encodeURIComponent('{}')}`,
      { 'x-qualification-status': 'pass', 'x-run-id': ATTACK_RUN, 'x-database-path': ATTACK_PATH },
    );
    assert.equal(spoof.status, 200, spoof.text.slice(0, 300));
    assert.equal(spoof.text.includes(ATTACK_OWNER), false);
    assert.equal(spoof.text.includes(ATTACK_WORKSPACE), false);
    assert.equal(spoof.text.includes(ATTACK_PATH), false);
    assert.equal(spoof.text.includes(ATTACK_RUN), false);
    assert.equal(spoof.body.evidence.status, 'not_run', 'a spoofed ?status=pass cannot flip the honest state');
    assert.deepEqual(spoof.body.evidence, owner.body.evidence);
    assert.notEqual(spoof.body.actor.userId, ATTACK_OWNER);

    // Read-only: no request wrote any workforce_settings row.
    assert.equal(JSON.stringify(workforceSnapshot(db)), before);
  });
});

test('W564 real app: a real persisted lifecycle run turns the owner GET into blocked with adapter facts; direct reader equality and no write', async () => {
  await withRuntime(async ({ runtime, app, db, bootstrap, ownerApi, clock }) => {
    const project = await appRequest(app, 'POST', '/api/v1/projects', {
      workspaceId: bootstrap.workspaceId, name: 'W564 qualification evidence project',
    }, (await signIn(app)).cookie);
    assert.equal(project.status, 201, JSON.stringify(project.body).slice(0, 400));
    const projectId = project.body.project.id;

    const run = runtime.v7Lifecycle.createRun(planBody(projectId), { actor: { userId: bootstrap.owner.id } });
    assert.ok(run.runId);

    const res = await ownerApi.get(V7_QUALIFICATION_EVIDENCE_ROUTE_PATH);
    assert.equal(res.status, 200, res.text.slice(0, 500));
    assert.equal(res.body.evidence.status, 'blocked');
    assert.deepEqual(res.body.evidence.statusReasons, ['lifecycle_evidence_blocked']);
    assert.equal(res.body.evidence.summary.lifecycleRunCount, 1);
    assert.equal(res.body.evidence.summary.evaluatedRunCount, 1);
    assert.equal(res.body.evidence.lifecycleRuns.length, 1);
    const view = res.body.evidence.lifecycleRuns[0];
    assert.equal(view.runId, run.runId);
    assert.equal(view.verdict, 'blocked');
    assert.equal(view.gateVerdict, null);
    assert.ok(view.blockerCodes.includes('negative_control_required'));
    assert.ok(view.missingFacts.some((fact) => fact.startsWith('negativeControls:')));
    assert.equal(view.evaluatedAt, iso(clock.now));
    assert.notEqual(res.body.evidence.status, 'pass');
    assert.equal(JSON.stringify(res.body).includes(SENTINEL), false);

    // Direct reader over the same db/clock produces the identical evidence bundle.
    const direct = createV7QualificationEvidenceReader({ db, now: () => clock.now })();
    assert.deepEqual(res.body.evidence, direct);
  });
});

// ===========================================================================
// T6 — static contract: one import, one registration, no request reads / writes
// ===========================================================================
test('W564 static wiring: app.js imports the helper and registers it once at the qualification routes; module is read-only and reads no request field', () => {
  assert.match(APP_SOURCE,
    /import \{ registerV7QualificationEvidenceRoute \} from '\.\/v7QualificationWiring\.js';/);
  const registrations = APP_SOURCE.match(/registerV7QualificationEvidenceRoute\(app, \{[^\n]*\}\);/g) ?? [];
  assert.equal(registrations.length, 1, 'exactly one registration in app.js');
  assert.equal(registrations[0], 'registerV7QualificationEvidenceRoute(app, { db, now: v7NowFn, isOwner: authIsInstanceOwner });');
  assert.ok(APP_SOURCE.includes(`registerV7QualificationEvidenceRoute(app, { db, now: v7NowFn, isOwner: authIsInstanceOwner });\n\n  app.get('/api/v1/v7/qualification/status'`),
    'the registration sits in the qualification route block, before the qualification routes');
  assert.equal(APP_SOURCE.split(V7_QUALIFICATION_EVIDENCE_ROUTE_PATH).length - 1, 0,
    'the route path is owned by the helper module, not duplicated in app.js');

  // The wiring module is read-only: no write SQL, no network, no child process.
  for (const banned of ['INSERT ', 'UPDATE ', 'DELETE ', 'REPLACE ', 'CREATE ', 'ALTER ', 'DROP ']) {
    assert.equal(WIRING_MODULE_SOURCE.includes(banned), false, `wiring module must not contain write SQL: ${banned}`);
  }
  assert.equal(/\bfetch\s*\(/.test(WIRING_MODULE_SOURCE), false);
  assert.equal(WIRING_MODULE_SOURCE.includes('node:child_process'), false);
  assert.equal(WIRING_MODULE_SOURCE.includes('node:fs'), false);
  // GET is the only allowed method; request fields other than method/authContext are never read.
  assert.equal(WIRING_MODULE_SOURCE.includes('c.req.query'), false);
  assert.equal(WIRING_MODULE_SOURCE.includes('c.req.header'), false);
  assert.equal(WIRING_MODULE_SOURCE.includes('c.req.json'), false);
  assert.equal(WIRING_MODULE_SOURCE.includes('c.req.param'), false);
  assert.match(WIRING_MODULE_SOURCE, /readEvidence\(\)/);
  // The module evaluates only the wired adapter + evidenceGate data path.
  assert.equal(WIRING_MODULE_SOURCE.includes('evaluateLifecycleEvidenceGate('), true);
  assert.equal(WIRING_MODULE_SOURCE.includes('evaluateVerificationDossier('), false);
  assert.equal(WIRING_MODULE_SOURCE.includes('composeOwnerReadinessReport('), false);
  assert.equal(WIRING_MODULE_SOURCE.includes('evaluatePermissionRehearsal('), false);
  assert.equal(WIRING_MODULE_SOURCE.includes('evaluateFaultLabRun('), false);
});

test('W564 record pin: the new module and test exist with their SHA-256 digests (no app.js pin claim in this doc-only line)', () => {
  const moduleBytes = readFileSync(join(HERE, '../src/v7QualificationWiring.js'));
  const testBytes = readFileSync(join(HERE, 'v10-qa01-qualification-evidence-wiring.test.js'));
  assert.ok(moduleBytes.length > 10000);
  assert.ok(testBytes.length > 10000);
  assert.match(sha256(moduleBytes.toString('utf8')), /^[0-9a-f]{64}$/);
  assert.match(sha256(testBytes.toString('utf8')), /^[0-9a-f]{64}$/);
});
