// E4-SLICE — owner-only GET /api/v1/v7/owner-readiness/diagnostics.
//
// Synthetic only: a temp/in-memory SQLite runtime, a loopback test IdP, an
// injected clock and invented values. No real owner data, credential,
// Keychain, network, deploy, qualification run or mutation is involved.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { createApp } from '../src/app.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import { createV7QualificationRuntime, V7_QUALIFICATION_STATE_KEY } from '../src/qualificationRuntime.js';
import { createV7QualificationEvidenceReader } from '../src/v7QualificationWiring.js';
import {
  OWNER_READINESS_DIAGNOSTICS_SCHEMA,
  OWNER_READINESS_DIAGNOSTICS_VERSION,
  OWNER_READINESS_DIAGNOSTICS_PATH,
  OWNER_READINESS_DIAGNOSTICS_DEFAULT_LIMIT,
  OWNER_READINESS_DIAGNOSTICS_MAX_LIMIT,
  OWNER_READINESS_DIAGNOSTICS_ERROR_CODES,
  OWNER_READINESS_BLOCKER_CATALOG,
  OWNER_READINESS_DIAGNOSTICS_LIMITATIONS,
  buildOwnerReadinessDiagnostics,
  parseOwnerReadinessDiagnosticsLimit,
  parseOwnerReadinessDiagnosticsQuery,
} from '../src/ownerReadinessDiagnostics.js';

const T = Date.parse('2026-12-25T10:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();
const clone = (value) => JSON.parse(JSON.stringify(value));

const QUAL_FLAGS = Object.freeze({
  SHALL_V7_HARDWARE_ENFORCEMENT: true,
  SHALL_V7_BUDGET_ENFORCEMENT: true,
  SHALL_V7_WATCHDOG_ADMISSION_BLOCK: true,
});
const QUAL_SCOPE = Object.freeze({ synthetic: true, disposable: true, label: 'W737_SCOPE_LABEL_SENTINEL' });
const QUAL_BUILD_ID = 'W737_BUILD_ID_SENTINEL';
const QUAL_OWNER_ID = 'w737-owner-sentinel@example.invalid';
const QUAL_RUN_ID = 'qr_w737_synthetic_plan';
const QUAL_DEFECT_ID = 'W737_DEFECT_ID_SENTINEL';
const QUAL_DEFECT_TITLE = 'W737_DEFECT_TITLE_SENTINEL';
const QUAL_DEFECT_DETAIL = 'W737_DEFECT_DETAIL_SENTINEL';

const EXPECTED_MISSING_FIELDS = Object.freeze([
  'build', 'evidencePaths', 'help.coverage', 'help.search', 'nextDecisions', 'ownerActions',
  'performance', 'prohibitedActions', 'provenance', 'rollback', 'safeActions',
  'scope:general', 'scope:sandbox', 'scopeVerdicts', 'tests',
]);

const SENTINELS = Object.freeze([
  QUAL_BUILD_ID, QUAL_OWNER_ID, QUAL_RUN_ID, QUAL_DEFECT_ID, QUAL_DEFECT_TITLE,
  QUAL_DEFECT_DETAIL, QUAL_SCOPE.label,
]);

function qualificationReadySnapshot(atMs) {
  const values = Object.fromEntries(Object.entries(QUAL_FLAGS).map(([id, value]) => [id, { value }]));
  return {
    evaluatedAt: iso(atMs),
    evaluatedAtMs: atMs,
    evidenceValidUntil: iso(atMs + 5 * 60 * 1000),
    evidenceValidUntilMs: atMs + 5 * 60 * 1000,
    supervisedReady: true,
    unattendedAllowed: true,
    unattendedReasonCode: null,
    checks: [],
    overall: { supervised: { blockers: [] }, unattended: { primaryBlocker: null } },
    inputs: { effectiveConfig: { observedAt: iso(atMs), source: 'w737-synthetic-test', values } },
  };
}

function kvDb() {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE workforce_settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at TEXT NOT NULL)');
  return db;
}

function dumpSettings(db) {
  return db.prepare('SELECT key, value_json, updated_at FROM workforce_settings ORDER BY key').all();
}

/** Seed one real sealed v7.1 qualification plan through the real runtime. */
function createSyntheticPlan(db, { runId = QUAL_RUN_ID } = {}) {
  const runtime = createV7QualificationRuntime({ db, now: () => T });
  runtime.createPlan({
    runId, windowId: '30m', buildId: QUAL_BUILD_ID, flags: QUAL_FLAGS, scope: QUAL_SCOPE,
    ownerId: QUAL_OWNER_ID, readinessSnapshot: qualificationReadySnapshot(T),
  });
  return runtime;
}

/** Start that plan and record one open high-severity synthetic defect. */
function recordOpenHighDefect(runtime, runId = QUAL_RUN_ID) {
  runtime.start({ runId, explicit: true, readinessSnapshot: qualificationReadySnapshot(T), effectiveFlags: QUAL_FLAGS });
  runtime.recordDefect({
    runId, id: QUAL_DEFECT_ID, title: QUAL_DEFECT_TITLE, detail: QUAL_DEFECT_DETAIL,
    severity: 'high', readiness: qualificationReadySnapshot(T),
  });
}

function readEvidence(db, now = T) {
  return createV7QualificationEvidenceReader({ db, now: () => now })();
}

function reportFrom(db, { now = T, limit } = {}) {
  const evidence = readEvidence(db, now);
  return buildOwnerReadinessDiagnostics({
    evidence, now: Date.parse(evidence.evaluatedAt),
    ...(limit === undefined ? {} : { limit }),
  });
}

// ---------------------------------------------------------------------------
// 1. Pure projection over the real persisted qualification state.
// ---------------------------------------------------------------------------

test('E4 owner readiness diagnostics: projection is fixed-code, content-free, deterministic and read-only', () => {
  const db = kvDb();
  try {
    createSyntheticPlan(db);
    const before = dumpSettings(db);
    const evidence = readEvidence(db);
    assert.equal(dumpSettings(db).length, before.length, 'reader must not add a settings row');

    const report = buildOwnerReadinessDiagnostics({ evidence, now: T });
    assert.equal(report.schema, OWNER_READINESS_DIAGNOSTICS_SCHEMA);
    assert.equal(report.version, OWNER_READINESS_DIAGNOSTICS_VERSION);
    assert.deepEqual(report.route, { method: 'GET', path: OWNER_READINESS_DIAGNOSTICS_PATH });
    assert.equal(report.readOnly, true);
    assert.equal(report.advisoryOnly, true);
    assert.equal(report.actionsAvailable, false);
    assert.deepEqual(report.automaticActions, []);
    assert.equal(report.asOf, iso(T));
    assert.equal(report.nowMs, T);
    assert.equal(report.verdict, 'NO-GO');

    assert.equal(report.state.wired, true);
    assert.equal(report.state.status, 'blocked');
    assert.deepEqual(report.state.statusReasons, ['owner_readiness_no_go']);
    assert.equal(report.state.verdict, 'NO-GO');
    assert.equal(report.state.reportVerified, true);
    assert.equal(report.state.statePresent, true);
    assert.equal(report.state.planCount, 1);
    assert.equal(report.state.qualificationDays, 0);
    assert.equal(report.state.defectRecordCount, 0);
    assert.equal(report.state.corruptionReason, null);
    assert.equal(report.state.stateKey, V7_QUALIFICATION_STATE_KEY);
    assert.equal(report.state.stateSchema, 'shall.v7QualificationRuntime.state.v1');

    assert.ok(report.report);
    assert.equal(report.report.reportId, 'v7-qualification-owner-readiness');
    assert.equal(report.report.verdict, 'NO-GO');
    assert.equal(report.report.status, 'blocked');
    assert.equal(report.report.reportVerified, true);
    assert.equal(report.report.blockerCount, 17);
    assert.equal(report.report.missingCount, 15);
    assert.deepEqual(report.report.missing, [...EXPECTED_MISSING_FIELDS].sort());
    assert.ok(report.report.blockerCodes.includes('missing:build'));
    assert.ok(report.report.blockerCodes.includes('missing:help.coverage'));
    assert.ok(report.report.blockerCodes.includes('scope_missing:sandbox'));
    assert.equal(report.report.qualification.present, true);
    assert.equal(report.report.qualification.elapsedDays, 0);
    assert.equal(report.report.qualification.requiredDays, 14);
    assert.equal(report.report.qualification.met, false);
    assert.equal(report.report.defects.present, true);
    assert.equal(report.report.defects.recordsReported, 0);

    assert.equal(report.limits.limit, OWNER_READINESS_DIAGNOSTICS_DEFAULT_LIMIT);
    assert.equal(report.limits.maxLimit, OWNER_READINESS_DIAGNOSTICS_MAX_LIMIT);
    assert.equal(report.limits.blockerCount, 17);
    assert.equal(report.limits.returnedBlockerCount, 17);
    assert.equal(report.limits.truncated, false);
    assert.deepEqual(report.limits.truncatedLists, []);

    assert.equal(report.blockerDiagnostics.length, 17);
    assert.deepEqual(report.blockerDiagnostics.map((item) => item.code), report.report.blockerCodes);
    for (const item of report.blockerDiagnostics) {
      assert.equal(item.automaticAction, 'none');
      assert.equal(typeof item.area, 'string');
      assert.ok(item.area.length > 0);
      assert.equal(typeof item.title, 'string');
      assert.ok(item.title.length > 0);
      assert.equal(typeof item.explanation, 'string');
      assert.ok(item.explanation.length > 0);
      assert.equal(typeof item.nextSafeStep, 'string');
      assert.ok(item.nextSafeStep.length > 0);
      assert.ok(Object.hasOwn(OWNER_READINESS_BLOCKER_CATALOG, item.code), `catalogue covers ${item.code}`);
    }
    assert.equal(report.blockerDiagnostics.find((item) => item.code === 'missing:build').field, 'build');
    assert.equal(report.blockerDiagnostics.find((item) => item.code === 'missing:tests').area, 'tests');
    assert.equal(report.blockerDiagnostics.find((item) => item.code === 'scope_missing:sandbox').area, 'scope');
    assert.equal(report.blockerDiagnostics.find((item) => item.code === 'missing:rollback').area, 'rollback');
    assert.ok(report.recommendedOwnerActions.length > 0);
    assert.ok(report.recommendedOwnerActions.every((action) => action.automatic === false));
    assert.deepEqual(report.limitations, [...OWNER_READINESS_DIAGNOSTICS_LIMITATIONS]);

    // Content-free: no persisted sentinel or report digest reaches the projection.
    const text = JSON.stringify(report);
    for (const sentinel of SENTINELS) assert.equal(text.includes(sentinel), false, `must not echo ${sentinel}`);
    assert.equal(text.includes(evidence.ownerReadiness.report.digest), false, 'must not echo the report digest');
    assert.equal(text.includes('"markdown"'), false);

    // Pure: the supplied evidence object is not mutated and a fresh read matches.
    const evidenceCopy = JSON.stringify(evidence);
    const again = buildOwnerReadinessDiagnostics({ evidence, now: T });
    assert.equal(JSON.stringify(evidence), evidenceCopy, 'builder must not mutate its evidence input');
    assert.deepEqual(again, report);
    assert.deepEqual(reportFrom(db), report);
    assert.deepEqual(dumpSettings(db), before, 'reading/building changed no persisted row');
  } finally {
    db.close();
  }
});

// ---------------------------------------------------------------------------
// 2. Bounds: strict limit/query parsing, exact counters and bounded lists.
// ---------------------------------------------------------------------------

test('E4 owner readiness diagnostics: limit bounds the list while counters stay exact', () => {
  const db = kvDb();
  try {
    createSyntheticPlan(db);
    const full = reportFrom(db);
    const bounded = reportFrom(db, { limit: 1 });
    assert.equal(bounded.limits.limit, 1);
    assert.equal(bounded.limits.blockerCount, 17, 'counters stay exact under a small limit');
    assert.equal(bounded.limits.returnedBlockerCount, 1);
    assert.equal(bounded.limits.truncated, true);
    assert.deepEqual(bounded.limits.truncatedLists, ['blockerDiagnostics']);
    assert.equal(bounded.blockerDiagnostics.length, 1);
    assert.equal(bounded.blockerDiagnostics[0].code, full.blockerDiagnostics[0].code);
    assert.equal(bounded.recommendedOwnerActions.length, 1);
    assert.equal(bounded.recommendedOwnerActions[0].automatic, false);
    assert.equal(bounded.report.blockerCount, 17);
    assert.equal(bounded.report.blockerCodes.length, 17, 'the full code list stays visible');
    assert.equal(bounded.state.verdict, full.state.verdict);

    const maxed = reportFrom(db, { limit: OWNER_READINESS_DIAGNOSTICS_MAX_LIMIT });
    assert.equal(maxed.limits.returnedBlockerCount, 17);
    assert.equal(maxed.limits.truncated, false);
    assert.deepEqual(maxed.limits.truncatedLists, []);
    assert.deepEqual(maxed.blockerDiagnostics, full.blockerDiagnostics);

    for (const raw of [undefined, '1', '2', '50']) assert.notEqual(parseOwnerReadinessDiagnosticsLimit(raw), null);
    assert.equal(parseOwnerReadinessDiagnosticsLimit(undefined), OWNER_READINESS_DIAGNOSTICS_DEFAULT_LIMIT);
    for (const raw of ['0', '51', '101', 'abc', '1.5', '', '-1', '01', ' 1', '1 ']) {
      assert.equal(parseOwnerReadinessDiagnosticsLimit(raw), null, `limit ${JSON.stringify(raw)} must be rejected`);
    }

    const ok = parseOwnerReadinessDiagnosticsQuery(new URLSearchParams(''));
    assert.deepEqual(ok, { ok: true, limit: OWNER_READINESS_DIAGNOSTICS_DEFAULT_LIMIT });
    assert.deepEqual(parseOwnerReadinessDiagnosticsQuery(new URLSearchParams('limit=3')), { ok: true, limit: 3 });
    for (const query of ['limit=1&limit=2', 'foo=1', 'limit=1&foo=2', 'now=0', 'ownerId=attacker',
      'limit=1&ownerId=attacker', 'automaticActions=approve', 'actor=owner', 'limit=1&limit=1']) {
      assert.deepEqual(parseOwnerReadinessDiagnosticsQuery(new URLSearchParams(query)),
        { ok: false, code: OWNER_READINESS_DIAGNOSTICS_ERROR_CODES.invalidQuery }, query);
    }
    assert.deepEqual(parseOwnerReadinessDiagnosticsQuery(new URLSearchParams('limit=0')),
      { ok: false, code: OWNER_READINESS_DIAGNOSTICS_ERROR_CODES.invalidLimit });
    assert.deepEqual(parseOwnerReadinessDiagnosticsQuery(null),
      { ok: false, code: OWNER_READINESS_DIAGNOSTICS_ERROR_CODES.invalidQuery });
  } finally {
    db.close();
  }
});

test('E4 owner readiness diagnostics: builder input validation rejects malformed args with fixed errors', () => {
  const db = kvDb();
  try {
    createSyntheticPlan(db);
    const evidence = readEvidence(db);
    for (const bad of [undefined, null, NaN, -1, Infinity, '2026-12-25']) {
      assert.throws(() => buildOwnerReadinessDiagnostics({ evidence, now: bad }), TypeError);
    }
    for (const bad of [0, 51, 1.5, -1, null, '10']) {
      assert.throws(() => buildOwnerReadinessDiagnostics({ evidence, now: T, limit: bad }), RangeError);
    }
    assert.throws(() => buildOwnerReadinessDiagnostics({ evidence: null, now: T }), TypeError);
    assert.throws(() => buildOwnerReadinessDiagnostics({ evidence: {}, now: T }), TypeError);
    assert.throws(() => buildOwnerReadinessDiagnostics({ evidence: { ownerReadiness: null }, now: T }), TypeError);
  } finally {
    db.close();
  }
});

// ---------------------------------------------------------------------------
// 3. Honest states: no plan, corrupt state, and an open high-severity defect.
// ---------------------------------------------------------------------------

test('E4 owner readiness diagnostics: absent, corrupt and defective qualification states stay honest', () => {
  const empty = kvDb();
  try {
    const report = reportFrom(empty);
    assert.equal(report.state.wired, false);
    assert.equal(report.state.status, 'not_run');
    assert.deepEqual(report.state.statusReasons, ['no_qualification_plans']);
    assert.equal(report.state.verdict, null);
    assert.equal(report.verdict, null);
    assert.equal(report.report, null);
    assert.equal(report.limits.blockerCount, 0);
    assert.deepEqual(report.blockerDiagnostics, []);
    assert.deepEqual(report.recommendedOwnerActions, []);
  } finally {
    empty.close();
  }

  const corrupt = kvDb();
  try {
    createSyntheticPlan(corrupt);
    const raw = 'W737_STATE_TAMPER_SENTINEL_NOT_JSON';
    corrupt.prepare('UPDATE workforce_settings SET value_json = ? WHERE key = ?').run(raw, V7_QUALIFICATION_STATE_KEY);
    const before = dumpSettings(corrupt);
    const report = reportFrom(corrupt);
    assert.equal(report.state.wired, false);
    assert.equal(report.state.status, 'blocked');
    assert.deepEqual(report.state.statusReasons, ['qualification_state_unreadable']);
    assert.equal(report.state.verdict, null);
    assert.equal(report.state.reportVerified, false);
    assert.equal(report.state.corruptionReason, 'state_parse');
    assert.equal(report.report, null);
    assert.deepEqual(report.blockerDiagnostics, []);
    assert.equal(JSON.stringify(report).includes(raw), false, 'raw corrupt state is never echoed');
    assert.deepEqual(dumpSettings(corrupt), before, 'a corrupt state is never repaired or rewritten');
  } finally {
    corrupt.close();
  }

  const defectDb = kvDb();
  try {
    const runtime = createSyntheticPlan(defectDb);
    recordOpenHighDefect(runtime);
    const report = reportFrom(defectDb);
    assert.equal(report.state.status, 'blocked');
    assert.equal(report.state.verdict, 'NO-GO');
    assert.equal(report.state.defectRecordCount, 1);
    assert.equal(report.report.defects.open.high, 1);
    assert.equal(report.report.defects.open.critical, 0);
    assert.ok(report.report.blockerCodes.includes('open_blocking_defects'));
    const defectDiagnostic = report.blockerDiagnostics.find((item) => item.code === 'open_blocking_defects');
    assert.ok(defectDiagnostic);
    assert.equal(defectDiagnostic.area, 'defects');
    assert.equal(defectDiagnostic.automaticAction, 'none');
    assert.ok(defectDiagnostic.nextSafeStep.includes('POST /api/v1/v7/qualification/defects/resolve'));
    const text = JSON.stringify(report);
    for (const sentinel of [QUAL_DEFECT_ID, QUAL_DEFECT_TITLE, QUAL_DEFECT_DETAIL]) {
      assert.equal(text.includes(sentinel), false, `must not echo ${sentinel}`);
    }
  } finally {
    defectDb.close();
  }
});

test('E4 owner readiness diagnostics: unknown blocker codes keep only a safe fixed-code advisory entry', () => {
  const db = kvDb();
  try {
    createSyntheticPlan(db);
    const evidence = readEvidence(db);
    const mutated = clone(evidence);
    mutated.ownerReadiness.report.blockerCodes = ['unknown_fixed_code_xyz', '<script>alert(1)</script>'];
    mutated.ownerReadiness.report.blockerCount = 2;
    const report = buildOwnerReadinessDiagnostics({ evidence: mutated, now: T });
    assert.equal(report.blockerDiagnostics.length, 1, 'an unsafe code is dropped');
    assert.equal(report.blockerDiagnostics[0].code, 'unknown_fixed_code_xyz');
    assert.equal(report.blockerDiagnostics[0].area, 'other');
    assert.equal(report.blockerDiagnostics[0].automaticAction, 'none');
    assert.equal(JSON.stringify(report).includes('script'), false);
  } finally {
    db.close();
  }
});

// ---------------------------------------------------------------------------
// 4. Real createApp HTTP proof: central owner auth, GET-only, strict query,
//    deterministic read-only projection and no DB footprint mutation.
// ---------------------------------------------------------------------------

const CLIENT_ID = '1234567890-w737e4.apps.googleusercontent.com';
// Synthetic, non-live local test IdP secret (assembled from parts).
const CLIENT_SECRET = ['w737', 'e4', 'test-only-secret'].join('-');
const REDIRECT_URI = 'http://127.0.0.1:43177/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-owner-w737e4', email: 'w737e4-owner@example.invalid', email_verified: true,
  name: 'W737E4 Owner', picture: 'https://example.invalid/w737e4-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-second-w737e4', email: 'w737e4-second@example.invalid', email_verified: true,
  name: 'W737E4 Second', picture: 'https://example.invalid/w737e4-second.png',
});
const AUTH_ENV = Object.freeze({
  SHALL_GOOGLE_CLIENT_ID: CLIENT_ID,
  SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
  SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI,
  SHALL_AUTH_TEST_IDP: '1',
  SHALL_AUTH_TEST_DATA: '1',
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
      verifiedAt: new Date().toISOString(), method: 'w737e4-synthetic-test-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId, issuer: ISSUER, subject, idempotencyKey: `w737e4-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w737e4-synthetic-test-identity' },
  });
}

function tableNames(db) {
  return db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all().map((row) => row.name);
}

// Activity footprint: every table's row count plus the full workforce_settings
// rows and audit_events. Auth session rows are only counted — the pre-existing
// auth layer slides session timestamps on every authenticated request.
function activityFootprint(db) {
  const names = tableNames(db);
  const counts = {};
  for (const name of names) {
    counts[name] = db.prepare(`SELECT COUNT(*) AS c FROM "${name.replace(/"/g, '""')}"`).get().c;
  }
  const settings = db.prepare('SELECT key, value_json, updated_at FROM workforce_settings ORDER BY key').all();
  const auditEvents = names.includes('audit_events')
    ? db.prepare('SELECT * FROM audit_events ORDER BY rowid').all() : null;
  return JSON.stringify({ names, counts, settings, auditEvents });
}

async function withAuthRuntime(run) {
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

    dir = mkdtempSync(join(tmpdir(), 'shall-w737-owner-readiness-http-'));
    const clock = { now: T };
    runtime = createApp({
      dbPath: join(dir, 'runtime.sqlite'), dataDir: dir, autoStartScheduler: false,
      authTestIdp: provider, v7Now: () => clock.now, v7HostResourceFacts: () => ({}),
      v7WatchdogTickMs: 0,
      pluginConnectionVaultFactory: () => { throw new Error('W737 keychain-free test: plugin credential vault must never be created'); },
    });
    const { app, db, bootstrap } = runtime;

    await linkIdentity(runtime, { subject: OWNER_USER.sub });
    const owner = await signIn(app);
    const ownerRow = db.prepare('SELECT tenant_id FROM users WHERE id = ?').get(bootstrap.owner.id);
    db.prepare("INSERT INTO organizations (id, tenant_id, name) VALUES ('o_w737e4_second', ?, 'W737E4 Second Org')")
      .run(ownerRow.tenant_id);
    db.prepare("INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES ('u_w737e4_second', ?, ?, 'W737E4 Second', 'org_owner', 'active')")
      .run(ownerRow.tenant_id, SECOND_USER.email);
    db.prepare("INSERT INTO org_members (org_id, user_id, org_role) VALUES ('o_w737e4_second', 'u_w737e4_second', 'org_owner')").run();
    db.prepare("INSERT INTO workspaces (id, org_id, name) VALUES ('w_w737e4_second', 'o_w737e4_second', 'W737E4 Second Workspace')").run();
    await linkIdentity(runtime, { subject: SECOND_USER.sub, ownerUserId: 'u_w737e4_second' });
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

test('E4 owner readiness diagnostics HTTP: central owner auth, GET-only, strict query, deterministic read-only projection and no DB writes', async () => {
  await withAuthRuntime(async ({ app, db, clock, owner, second, runtime }) => {
    const path = OWNER_READINESS_DIAGNOSTICS_PATH;

    // --- central auth gate + GET-only -------------------------------------
    let res = await httpCall(app, 'GET', path);
    assert.equal(res.status, 401);
    assert.equal(res.body.code, 'auth/not-signed-in');
    assert.equal(res.body.blockerDiagnostics, undefined);
    assert.equal(res.body.report, undefined);

    res = await httpCall(app, 'GET', path, { cookie: second.cookie });
    assert.equal(res.status, 403);
    assert.equal(res.body.code, 'authz/route-not-wired');
    assert.equal(res.body.blockerDiagnostics, undefined);
    assert.equal(res.body.report, undefined);

    res = await httpCall(app, 'POST', path, { cookie: second.cookie, body: {} });
    assert.equal(res.status, 403, 'non-owner is denied before any method branch');

    // --- owner GET before any qualification plan: honest not_run ----------
    res = await httpCall(app, 'GET', path, { cookie: owner.cookie });
    assert.equal(res.status, 200, res.text.slice(0, 500));
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.body.schema, OWNER_READINESS_DIAGNOSTICS_SCHEMA);
    assert.equal(res.body.version, OWNER_READINESS_DIAGNOSTICS_VERSION);
    assert.equal(res.body.readOnly, true);
    assert.equal(res.body.advisoryOnly, true);
    assert.equal(res.body.actionsAvailable, false);
    assert.deepEqual(res.body.automaticActions, []);
    assert.equal(res.body.asOf, iso(T));
    assert.equal(res.body.verdict, null);
    assert.equal(res.body.state.status, 'not_run');
    assert.deepEqual(res.body.state.statusReasons, ['no_qualification_plans']);
    assert.equal(res.body.report, null);
    assert.deepEqual(res.body.blockerDiagnostics, []);
    assert.deepEqual(res.body.recommendedOwnerActions, []);
    assert.equal(res.body.limits.limit, OWNER_READINESS_DIAGNOSTICS_DEFAULT_LIMIT);

    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      res = await httpCall(app, method, path, { cookie: owner.cookie, body: method === 'DELETE' ? undefined : {} });
      assert.equal(res.status, 404, `owner ${method} has no route (GET-only surface)`);
    }

    // --- strict query: fixed 400 codes and no report body -------------------
    for (const raw of ['0', '51', '101', 'abc', '1.5', '', '-1', '01']) {
      res = await httpCall(app, 'GET', `${path}?limit=${encodeURIComponent(raw)}`, { cookie: owner.cookie });
      assert.equal(res.status, 400, `limit ${JSON.stringify(raw)}`);
      assert.equal(res.body.code, OWNER_READINESS_DIAGNOSTICS_ERROR_CODES.invalidLimit);
      assert.equal(res.body.error, `limit must be an integer from 1 to ${OWNER_READINESS_DIAGNOSTICS_MAX_LIMIT}`);
      assert.equal(res.body.report, undefined);
      assert.equal(res.body.schema, undefined);
      assert.equal(res.body.blockerDiagnostics, undefined);
    }
    for (const query of ['limit=1&limit=2', 'foo=1', 'limit=1&foo=2', 'now=0', 'ownerId=attacker',
      'limit=1&ownerId=attacker', 'automaticActions=approve', 'actor=owner']) {
      res = await httpCall(app, 'GET', `${path}?${query}`, { cookie: owner.cookie });
      assert.equal(res.status, 400, query);
      assert.equal(res.body.code, OWNER_READINESS_DIAGNOSTICS_ERROR_CODES.invalidQuery, query);
      assert.equal(res.body.error, 'query may contain only a single optional limit parameter');
      assert.equal(res.body.report, undefined);
    }

    // --- seed one real synthetic plan through the runtime API --------------
    runtime.v7Qualification.createPlan({
      runId: QUAL_RUN_ID, windowId: '30m', buildId: QUAL_BUILD_ID, flags: QUAL_FLAGS, scope: QUAL_SCOPE,
      ownerId: QUAL_OWNER_ID, readinessSnapshot: qualificationReadySnapshot(clock.now),
    });

    const first = await httpCall(app, 'GET', path, { cookie: owner.cookie });
    assert.equal(first.status, 200, first.text.slice(0, 500));
    assert.equal(first.headers.get('cache-control'), 'no-store');
    assert.equal(first.body.schema, OWNER_READINESS_DIAGNOSTICS_SCHEMA);
    assert.equal(first.body.verdict, 'NO-GO');
    assert.equal(first.body.state.wired, true);
    assert.equal(first.body.state.status, 'blocked');
    assert.deepEqual(first.body.state.statusReasons, ['owner_readiness_no_go']);
    assert.equal(first.body.state.statePresent, true);
    assert.equal(first.body.state.planCount, 1);
    assert.equal(first.body.report.reportVerified, true);
    assert.equal(first.body.report.blockerCount, 17);
    assert.equal(first.body.report.missingCount, 15);
    assert.equal(first.body.blockerDiagnostics.length, 17);
    assert.equal(first.body.limits.blockerCount, 17);
    assert.equal(first.body.limits.truncated, false);
    assert.ok(first.body.blockerDiagnostics.every((item) => item.automaticAction === 'none'));
    for (const sentinel of [QUAL_BUILD_ID, QUAL_OWNER_ID, QUAL_RUN_ID, QUAL_SCOPE.label]) {
      assert.equal(first.text.includes(sentinel), false, `response must not echo ${sentinel}`);
    }

    const beforeReads = activityFootprint(db);
    const secondRead = await httpCall(app, 'GET', path, { cookie: owner.cookie });
    assert.equal(secondRead.status, 200);
    assert.deepEqual(secondRead.body, first.body);
    assert.equal(activityFootprint(db), beforeReads, 'diagnostics GETs changed no persisted row or audit event');

    // --- bounded list / truncation at limit=1 (counters stay exact) ---------
    const bounded = await httpCall(app, 'GET', `${path}?limit=1`, { cookie: owner.cookie });
    assert.equal(bounded.status, 200, bounded.text.slice(0, 500));
    assert.equal(bounded.body.limits.limit, 1);
    assert.equal(bounded.body.limits.truncated, true);
    assert.deepEqual(bounded.body.limits.truncatedLists, ['blockerDiagnostics']);
    assert.equal(bounded.body.blockerDiagnostics.length, 1);
    assert.equal(bounded.body.limits.blockerCount, 17);
    assert.equal(bounded.body.recommendedOwnerActions.length, 1);
    assert.equal(activityFootprint(db), beforeReads, 'the bounded read changed no row');

    // --- injected clock only: evaluatedAt/asOf move with the clock ----------
    clock.now = T + 24 * 60 * 60 * 1000;
    const moved = await httpCall(app, 'GET', path, { cookie: owner.cookie });
    assert.equal(moved.status, 200, moved.text.slice(0, 500));
    assert.equal(moved.body.nowMs, clock.now);
    assert.equal(moved.body.asOf, iso(clock.now));
    assert.equal(moved.body.report.asOf, iso(clock.now));
    assert.equal(moved.body.state.verdict, 'NO-GO');
    assert.equal(activityFootprint(db), beforeReads, 'a clock-driven read changed no row');

    clock.now = T;
    const restoredClock = await httpCall(app, 'GET', path, { cookie: owner.cookie });
    assert.deepEqual(restoredClock.body, first.body);

    // --- an open synthetic defect appears through the fixed-code catalogue ---
    runtime.v7Qualification.start({
      runId: QUAL_RUN_ID, explicit: true,
      readinessSnapshot: qualificationReadySnapshot(clock.now), effectiveFlags: QUAL_FLAGS,
    });
    runtime.v7Qualification.recordDefect({
      runId: QUAL_RUN_ID, id: QUAL_DEFECT_ID, title: QUAL_DEFECT_TITLE, detail: QUAL_DEFECT_DETAIL,
      severity: 'high', readiness: qualificationReadySnapshot(clock.now),
    });
    const withDefect = await httpCall(app, 'GET', path, { cookie: owner.cookie });
    assert.equal(withDefect.status, 200, withDefect.text.slice(0, 500));
    assert.equal(withDefect.body.state.defectRecordCount, 1);
    assert.equal(withDefect.body.report.defects.open.high, 1);
    assert.ok(withDefect.body.report.blockerCodes.includes('open_blocking_defects'));
    const defectDiag = withDefect.body.blockerDiagnostics.find((item) => item.code === 'open_blocking_defects');
    assert.ok(defectDiag);
    assert.equal(defectDiag.automaticAction, 'none');
    for (const sentinel of [QUAL_DEFECT_ID, QUAL_DEFECT_TITLE, QUAL_DEFECT_DETAIL]) {
      assert.equal(withDefect.text.includes(sentinel), false, `response must not echo ${sentinel}`);
    }

    // --- tampered persisted state: fixed code, no contents, no repair -------
    const beforeTamper = activityFootprint(db);
    db.prepare('UPDATE workforce_settings SET value_json = ? WHERE key = ?')
      .run('{"tampered":"W737_STATE_TAMPER_SENTINEL"}', V7_QUALIFICATION_STATE_KEY);
    const afterTamper = activityFootprint(db);
    assert.notEqual(afterTamper, beforeTamper);
    res = await httpCall(app, 'GET', path, { cookie: owner.cookie });
    assert.equal(res.status, 200, res.text.slice(0, 500));
    assert.equal(res.body.state.wired, false);
    assert.equal(res.body.state.status, 'blocked');
    assert.deepEqual(res.body.state.statusReasons, ['qualification_state_unreadable']);
    assert.equal(res.body.state.verdict, null);
    assert.equal(res.body.state.corruptionReason, 'state_schema');
    assert.equal(res.body.verdict, null);
    assert.equal(res.body.report, null);
    assert.deepEqual(res.body.blockerDiagnostics, []);
    assert.equal(res.body.limits.blockerCount, 0);
    assert.equal(res.text.includes('W737_STATE_TAMPER_SENTINEL'), false, 'tampered state content is never echoed');
    assert.equal(activityFootprint(db), afterTamper, 'the tampered read changed no row');
  });
});

// ---------------------------------------------------------------------------
// 5. Static safety: GET-only, no write/fs/env/child-process/network surface.
// ---------------------------------------------------------------------------

test('E4 owner readiness diagnostics: module is GET-only, read-only and carries no fs/env/child-process/network surface', () => {
  const source = readFileSync(new URL('../src/ownerReadinessDiagnostics.js', import.meta.url), 'utf8');
  for (const banned of ['node:fs', 'node:child_process', 'process.env', 'child_process', 'fetch(',
    'setTimeout', 'setInterval', 'Math.random', 'node:http', 'node:https', 'node:net', 'node:os', 'node:path']) {
    assert.equal(source.includes(banned), false, `module must not contain ${banned}`);
  }
  assert.equal((source.match(/app\.get\(/g) ?? []).length, 1, 'exactly one app.get registration');
  assert.equal(/app\.(post|put|patch|delete|all|on)\(/.test(source), false, 'no non-GET method is registered');
  assert.equal(/\b(INSERT|UPDATE|DELETE|CREATE|DROP|ALTER|REPLACE|PRAGMA)\b/.test(source), false,
    'module must not contain a SQL write/DDL keyword');
  assert.equal(/\.(run|exec|execSync)\s*\(/.test(source), false, 'module must not execute/write a statement');
  assert.equal(/\b(mkdir|writeFile|rmSync|unlink|rename|readFile)/.test(source), false, 'no filesystem helper is referenced');
  const nowLines = source.split('\n').filter((line) => line.includes('Date.now'));
  assert.deepEqual(nowLines.map((line) => line.trim()), ['now = () => Date.now(),']);
  assert.ok(source.includes('createV7QualificationEvidenceReader({ db, now })'),
    'the route reads only through the existing verified qualification evidence reader');
  assert.ok(source.includes('buildOwnerReadinessDiagnostics({ evidence, now: nowMs, limit: parsed.limit })'));
  // No power action vocabulary is introduced by this E4 slice.
  for (const forbidden of ['pmset', 'caffeinate', 'osascript', 'shutdown -', 'poweroff']) {
    assert.equal(source.includes(forbidden), false, `module must not mention ${forbidden}`);
  }
});

test('E4 owner readiness diagnostics: app.js wiring is same-line add-only and keeps the exact recorded line budget', () => {
  const source = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
  const lines = source.split('\n').length - (source.endsWith('\n') ? 1 : 0);
  assert.equal(lines, 14737, `app.js stays at the exact 14737-line budget (same-line additive edits only); got ${lines}`);
  assert.equal((source.match(/from '\.\/ownerReadinessDiagnostics\.js'/g) ?? []).length, 1);
  assert.equal((source.match(/registerV7OwnerReadinessDiagnosticsRoute\(app/g) ?? []).length, 1);
  assert.ok(source.includes('registerV7OwnerReadinessDiagnosticsRoute(app, { db, now: v7NowFn })'));
  assert.equal(/app\.(post|put|delete|patch)\(\s*['"]\/api\/v1\/v7\/owner-readiness/.test(source), false,
    'no write owner-readiness route exists');
  assert.equal(source.includes("'/api/v1/v7/owner-readiness/diagnostics'"), false,
    'the path literal lives only in the new module, not in app.js');
  // The existing read-only power-recovery route remains intact and unmodified.
  assert.equal((source.match(/registerV7PowerRecoveryRoute\(app/g) ?? []).length, 1);
  assert.ok(source.includes('registerV7PowerRecoveryRoute(app, { powerRecoveryInput, now: v7NowFn, isOwner: authIsInstanceOwner })'));
});
