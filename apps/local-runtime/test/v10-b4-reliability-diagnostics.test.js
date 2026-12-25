// B4-SLICE — read-only reliability diagnostics projection over the existing B4
// watchdog observations and the SW-560/SW-568 durable recovery tables.
//
// Synthetic only: temp SQLite files under tmpdir, a loopback test IdP, and
// synthetic prompt/run ids. No provider, real credential, Keychain, live data,
// network, deploy, retry, reassignment or kill is involved.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { createApp } from '../src/app.js';
import { createV7Runtime } from '../src/v7Runtime.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import {
  RELIABILITY_DIAGNOSTICS_SCHEMA,
  RELIABILITY_DIAGNOSTICS_VERSION,
  RELIABILITY_DIAGNOSTICS_PATH,
  RELIABILITY_DIAGNOSTICS_DEFAULT_LIMIT,
  RELIABILITY_DIAGNOSTICS_MAX_LIMIT,
  buildReliabilityDiagnostics,
  parseReliabilityDiagnosticsLimit,
  readRecoverySnapshot,
} from '../src/reliabilityDiagnostics.js';

const T = Date.parse('2026-12-25T10:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();
const POLICY = Object.freeze({ heartbeatTimeoutMs: 1_000, noProgressTimeoutMs: 5_000 });
const EMPTY_RECOVERY = Object.freeze({
  tablesPresent: false, receiptsTablePresent: false, promptTablePresent: true,
  checkpoints: [], totalCheckpoints: 0, truncated: false,
});

function runFixture(runId, overrides = {}) {
  return {
    runId, provider: 'synthetic-provider', lastSeq: 1, lastAt: T - 100,
    lastHeartbeatAt: T - 100, lastProgressAt: T - 100, lastProgressTokens: 1,
    lastCondition: 'healthy', lastAction: 'continue', sideEffectState: 'none',
    retriesUsed: 0, reassignmentsUsed: 0, ownershipEpoch: 1, reassignAllowed: false,
    checkpoint: null,
    lastDecision: {
      condition: 'healthy', severity: 'info', action: 'continue', reason: 'progressing',
      checkpoint: { recommended: false, available: false },
      reassign: { allowed: false, blockedReasons: [] },
    },
    ...overrides,
  };
}

function checkpointFixture(checkpointId, overrides = {}) {
  const match = /^prompt:(.+):g(\d+)$/.exec(checkpointId);
  const promptRunId = match ? match[1] : null;
  return {
    checkpointId, generation: match ? Number(match[2]) : null, promptRunId,
    promptRunExists: promptRunId === null ? null : true, promptRunStatus: 'running', promptRunAttempts: 1,
    status: 'open', cursor: 1, fenceEpoch: 1, ownerWorker: 'worker_a',
    verified: true, verifyReason: null, createdAt: T - 1_000, updatedAt: T - 1_000, completedAt: null,
    receiptCount: 0, receiptMaxEpoch: null,
    ...overrides,
  };
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

// ---------------------------------------------------------------------------
// Pure bounds, empty default and deterministic projection
// ---------------------------------------------------------------------------

test('B4 diagnostics limit parser: only absent or canonical 1..100 is valid; builder/reader reject out-of-range input', () => {
  assert.equal(parseReliabilityDiagnosticsLimit(undefined), RELIABILITY_DIAGNOSTICS_DEFAULT_LIMIT);
  assert.equal(parseReliabilityDiagnosticsLimit('1'), 1);
  assert.equal(parseReliabilityDiagnosticsLimit('37'), 37);
  assert.equal(parseReliabilityDiagnosticsLimit('100'), RELIABILITY_DIAGNOSTICS_MAX_LIMIT);
  for (const bad of ['', '0', '101', '1000', '1.5', 'abc', '-1', ' 5', '5 ', '1e2', '01', '1,2', 'null']) {
    assert.equal(parseReliabilityDiagnosticsLimit(bad), null, `limit ${JSON.stringify(bad)} must be rejected`);
  }
  assert.throws(() => buildReliabilityDiagnostics({ now: T, watchdog: { runs: [] }, limit: 0 }), RangeError);
  assert.throws(() => buildReliabilityDiagnostics({ now: T, watchdog: { runs: [] }, limit: 101 }), RangeError);
  assert.throws(() => buildReliabilityDiagnostics({ now: NaN, watchdog: { runs: [] } }), RangeError);
  assert.throws(() => readRecoverySnapshot(null), /SQLite database/);
});

test('B4 diagnostics pure: empty snapshot is honest no_observations, deterministic and offers no action', () => {
  const input = {
    now: T, limit: 25,
    watchdog: { runs: [], runCount: 0, policy: { heartbeatTimeoutMs: 1_000, noProgressTimeoutMs: 5_000 } },
    recovery: EMPTY_RECOVERY,
  };
  const out = buildReliabilityDiagnostics(input);
  assert.equal(out.schema, RELIABILITY_DIAGNOSTICS_SCHEMA);
  assert.equal(out.version, RELIABILITY_DIAGNOSTICS_VERSION);
  assert.deepEqual(out.route, { method: 'GET', path: RELIABILITY_DIAGNOSTICS_PATH });
  assert.equal(out.readOnly, true);
  assert.equal(out.actionsAvailable, false);
  assert.deepEqual(out.automaticActions, []);
  assert.equal(out.asOf, iso(T));
  assert.equal(out.nowMs, T);
  assert.deepEqual(out.policy, {
    staleAfterMs: 5_000, staleAfterRule: 'max(heartbeatTimeoutMs, noProgressTimeoutMs)',
    heartbeatTimeoutMs: 1_000, noProgressTimeoutMs: 5_000,
  });
  assert.equal(out.summary.status, 'no_observations');
  assert.equal(out.summary.highestSeverity, null);
  assert.equal(out.summary.findingCount, 0);
  assert.deepEqual(out.summary.bySeverity, { critical: 0, warning: 0, info: 0 });
  assert.equal(out.summary.recoveryTablesPresent, false);
  assert.equal(out.summary.truncated, false);
  assert.deepEqual(out.runs, []);
  assert.deepEqual(out.checkpoints, []);
  assert.deepEqual(out.findings, []);
  assert.deepEqual(out.recommendedOwnerActions, []);
  assert.ok(out.limitations.length >= 5);
  assert.deepEqual(out, buildReliabilityDiagnostics(clone(input)), 'same inputs and clock produce identical output');
});

test('B4 diagnostics pure: stale, escalated, unreconciled and checkpoint-recommended runs produce ordered owner-review findings only', () => {
  const runs = [
    runFixture('run_stale', {
      lastAt: T - 6_000, lastHeartbeatAt: T - 6_000, lastProgressAt: T - 6_000,
      lastSeq: 2,
    }),
    runFixture('run_escalated', {
      lastCondition: 'stalled', lastAction: 'escalate', sideEffectState: 'uncertain',
      lastDecision: {
        condition: 'stalled', severity: 'critical', action: 'escalate', reason: 'side_effect_uncertain',
        checkpoint: { recommended: true, available: false },
        reassign: { allowed: false, blockedReasons: ['side_effect_uncertain', 'checkpoint_missing'] },
      },
    }),
    runFixture('run_retry', {
      lastCondition: 'repeated_failure', lastAction: 'retry', lastSeq: 3,
      lastDecision: {
        condition: 'repeated_failure', severity: 'warning', action: 'retry', reason: 'retry_scheduled',
        checkpoint: { recommended: false, available: false },
        reassign: { allowed: false, blockedReasons: [] },
      },
    }),
  ];
  const input = {
    now: T, limit: 25,
    watchdog: { runs, runCount: runs.length, policy: POLICY },
    recovery: EMPTY_RECOVERY,
  };
  const before = clone(input);
  const out = buildReliabilityDiagnostics(input);
  assert.deepEqual(input, before, 'the pure projection does not mutate its inputs');
  assert.deepEqual(out.runs.map((run) => run.runId), ['run_escalated', 'run_retry', 'run_stale']);
  assert.deepEqual(out.findings.map((finding) => finding.code), [
    'checkpoint_not_observed', 'observation_stale', 'run_escalated', 'side_effects_unreconciled',
    'adverse_condition_observed',
  ]);
  assert.deepEqual(out.findings.map((finding) => finding.severity), [
    'warning', 'warning', 'warning', 'warning', 'info',
  ]);
  assert.ok(out.findings.every((finding) => finding.automaticAction === 'none'));
  assert.ok(out.findings.every((finding) => typeof finding.recommendation.code === 'string' && finding.recommendation.text.length > 0));
  assert.deepEqual(out.recommendedOwnerActions.map((action) => action.code), [
    'capture_checkpoint', 'reconcile_side_effects', 'refresh_observation', 'review_escalation',
    'inspect_run_evidence',
  ]);
  assert.ok(out.recommendedOwnerActions.every((action) => action.automatic === false));
  assert.equal(out.summary.status, 'attention');
  assert.equal(out.summary.highestSeverity, 'warning');
  assert.deepEqual(out.summary.bySeverity, { critical: 0, warning: 4, info: 1 });
  assert.equal(out.summary.runCount, 3);
  assert.equal(out.summary.reportedRunCount, 3);
  assert.equal(out.summary.escalatedRunCount, 1);
  assert.equal(out.summary.staleObservationRunCount, 1);
  assert.equal(out.summary.adverseConditionRunCount, 2);
  const escalated = out.runs.find((run) => run.runId === 'run_escalated');
  assert.equal(escalated.stale, false);
  assert.equal(escalated.sideEffectState, 'uncertain');
  assert.equal(escalated.lastDecision.checkpointRecommended, true);
  assert.deepEqual(escalated.lastDecision.reassignBlockedReasons, ['side_effect_uncertain', 'checkpoint_missing']);
  const stale = out.runs.find((run) => run.runId === 'run_stale');
  assert.equal(stale.stale, true);
  assert.equal(stale.ageMs, 6_000);
  assert.equal(out.runs.find((run) => run.runId === 'run_retry').lastAction, 'retry');
  assert.deepEqual(out, buildReliabilityDiagnostics(clone(input)));
});

test('B4 diagnostics pure: durable checkpoint integrity, ownership and terminal-run anomalies are reported without mutating state', () => {
  const checkpoints = [
    checkpointFixture('prompt:pr_good:g1', { fenceEpoch: 2, ownerWorker: 'worker_a', receiptCount: 2, receiptMaxEpoch: 2 }),
    checkpointFixture('prompt:pr_bad_digest:g1', { verified: false, verifyReason: 'checkpoint_digest_mismatch' }),
    checkpointFixture('prompt:pr_unfenced:g1', { fenceEpoch: 0, ownerWorker: null }),
    checkpointFixture('prompt:pr_done:g1', { promptRunStatus: 'completed' }),
    checkpointFixture('prompt:pr_missing:g1', { promptRunExists: false, promptRunStatus: null }),
    checkpointFixture('prompt:pr_lost:g1', { status: 'lost', completedAt: T - 500, promptRunStatus: 'failed' }),
  ];
  const input = {
    now: T, limit: 25,
    watchdog: { runs: [], runCount: 0, policy: POLICY },
    recovery: {
      tablesPresent: true, receiptsTablePresent: true, promptTablePresent: true,
      checkpoints, totalCheckpoints: checkpoints.length, truncated: false,
    },
  };
  const before = clone(input);
  const out = buildReliabilityDiagnostics(input);
  assert.deepEqual(input, before);
  assert.deepEqual(out.checkpoints.map((checkpoint) => checkpoint.checkpointId), [
    'prompt:pr_bad_digest:g1', 'prompt:pr_done:g1', 'prompt:pr_good:g1',
    'prompt:pr_lost:g1', 'prompt:pr_missing:g1', 'prompt:pr_unfenced:g1',
  ]);
  assert.deepEqual(out.findings.map((finding) => finding.code), [
    'checkpoint_integrity_failed', 'checkpoint_prompt_run_missing', 'checkpoint_unfenced',
    'checkpoint_without_owner', 'terminal_run_with_open_checkpoint',
  ]);
  assert.equal(out.findings[0].severity, 'critical');
  assert.equal(out.findings[0].checkpointId, 'prompt:pr_bad_digest:g1');
  assert.equal(out.findings[0].recommendation.code, 'do_not_resume_checkpoint');
  const good = out.checkpoints.find((checkpoint) => checkpoint.checkpointId === 'prompt:pr_good:g1');
  assert.equal(good.receiptCount, 2);
  assert.equal(good.receiptMaxEpoch, 2);
  assert.equal(good.ageMs, 1_000);
  assert.equal(Object.hasOwn(good, 'state'), false, 'checkpoint state is deliberately not returned');
  assert.equal(out.summary.status, 'attention');
  assert.deepEqual(out.summary.bySeverity, { critical: 1, warning: 4, info: 0 });
  assert.equal(out.summary.unverifiedRecoveryCheckpoints, 1);
  assert.equal(out.summary.openRecoveryCheckpoints, 5);
  assert.equal(out.summary.totalRecoveryCheckpoints, 6);
  assert.deepEqual(out.recommendedOwnerActions.map((action) => action.code), [
    'do_not_resume_checkpoint', 'do_not_assume_owned', 'inspect_checkpoint_ownership',
    'inspect_checkpoint_run_link', 'review_terminal_checkpoint',
  ]);
  assert.deepEqual(out, buildReliabilityDiagnostics(clone(input)));
});

test('B4 diagnostics pure: limit caps the inspected runs/checkpoints, marks truncation and keeps summary counts honest', () => {
  const runs = [runFixture('run_b'), runFixture('run_a')];
  const checkpoints = [checkpointFixture('prompt:pr_b:g1'), checkpointFixture('prompt:pr_a:g1')];
  const out = buildReliabilityDiagnostics({
    now: T, limit: 1,
    watchdog: { runs, runCount: runs.length, policy: POLICY },
    recovery: {
      tablesPresent: true, receiptsTablePresent: true, promptTablePresent: true,
      checkpoints, totalCheckpoints: checkpoints.length, truncated: false,
    },
  });
  assert.equal(out.limits.limit, 1);
  assert.equal(out.limits.maxLimit, RELIABILITY_DIAGNOSTICS_MAX_LIMIT);
  assert.equal(out.limits.runsTruncated, true);
  assert.equal(out.limits.checkpointsTruncated, true);
  assert.equal(out.limits.truncated, true);
  assert.equal(out.summary.truncated, true);
  assert.equal(out.summary.runCount, 2);
  assert.equal(out.summary.reportedRunCount, 1);
  assert.equal(out.summary.totalRecoveryCheckpoints, 2);
  assert.equal(out.summary.reportedRecoveryCheckpoints, 1);
  assert.deepEqual(out.runs.map((run) => run.runId), ['run_a']);
  assert.deepEqual(out.checkpoints.map((checkpoint) => checkpoint.checkpointId), ['prompt:pr_a:g1']);
});

test('B4 diagnostics pure: hashed long-id checkpoint keys stay unmapped and are never reported as a missing prompt run', () => {
  const checkpointId = `prompt:${'a'.repeat(64)}:g1`;
  const checkpoints = [checkpointFixture(checkpointId, { promptRunId: null, promptRunExists: null, promptRunStatus: null })];
  const out = buildReliabilityDiagnostics({
    now: T, limit: 25,
    watchdog: { runs: [], runCount: 0, policy: POLICY },
    recovery: {
      tablesPresent: true, receiptsTablePresent: true, promptTablePresent: true,
      checkpoints, totalCheckpoints: 1, truncated: false,
    },
  });
  assert.equal(out.checkpoints[0].checkpointId, checkpointId);
  assert.equal(out.checkpoints[0].promptRunId, null);
  assert.equal(out.checkpoints[0].promptRunExists, null);
  assert.deepEqual(out.findings, []);
  assert.equal(out.summary.status, 'nominal');
});

// ---------------------------------------------------------------------------
// Real temp-SQLite snapshot reader (no DDL, no writes, real recovery writer)
// ---------------------------------------------------------------------------

function openMinimalDb() {
  const dir = mkdtempSync(join(tmpdir(), 'shall-b4-diag-db-'));
  const db = new DatabaseSync(join(dir, 'diagnostics.db'));
  db.exec(`
    CREATE TABLE workforce_settings (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE prompt_runs (
      id TEXT PRIMARY KEY,
      project_id TEXT,
      status TEXT,
      mode TEXT,
      provider TEXT,
      prompt_text TEXT,
      steps_json TEXT DEFAULT '[]',
      attempts INTEGER DEFAULT 1,
      heartbeat_at TEXT,
      started_at TEXT,
      updated_at TEXT,
      completed_at TEXT,
      scheduled_for TEXT,
      cancel_requested INTEGER DEFAULT 0,
      cancel_reason TEXT,
      output_text TEXT,
      error TEXT
    );
  `);
  return { dir, db };
}

function insertPromptRun(db, id, { status = 'running', attempts = 1 } = {}) {
  db.prepare(`INSERT INTO prompt_runs
    (id, project_id, status, mode, provider, prompt_text, steps_json, attempts, heartbeat_at, started_at, updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(
    id, 'project_b4', status, 'execute', null, 'B4 synthetic diagnostics prompt', '[]', attempts,
    iso(T), iso(T), iso(T),
  );
}

function recoveryRows(db) {
  return JSON.stringify({
    checkpoints: db.prepare('SELECT * FROM watchdog_recovery_checkpoints ORDER BY run_id').all(),
    receipts: db.prepare('SELECT * FROM watchdog_recovery_receipts ORDER BY run_id, effect_id').all(),
  });
}

test('B4 diagnostics reader: absent lazy tables are never created; real seeded checkpoint verifies, receipts count and reads leave every row untouched', () => {
  const { dir, db } = openMinimalDb();
  try {
    const namesBefore = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all().map((row) => row.name);
    const empty = readRecoverySnapshot(db, { limit: 25 });
    assert.equal(empty.tablesPresent, false);
    assert.equal(empty.receiptsTablePresent, false);
    assert.equal(empty.promptTablePresent, true);
    assert.deepEqual(empty.checkpoints, []);
    assert.equal(empty.totalCheckpoints, 0);
    assert.equal(empty.truncated, false);
    const namesAfterEmpty = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all().map((row) => row.name);
    assert.deepEqual(namesAfterEmpty, namesBefore, 'the reader issued no DDL and created no recovery table');
    assert.equal(namesAfterEmpty.some((name) => name.startsWith('watchdog_recovery_')), false);

    insertPromptRun(db, 'pr_diag');
    const clock = { value: T };
    const runtime = createV7Runtime({ db, now: () => clock.value });
    const opened = runtime.watchdogRecovery.beginPromptDispatch(
      { id: 'pr_diag', attempts: 1, mode: 'execute', project_id: 'project_b4' },
      { workerId: 'worker_diag' },
    );
    assert.equal(opened.fence.epoch, 1);
    const committed = runtime.watchdogRecovery.commitPromptEffect('pr_diag', opened.fence, {
      effectId: 'effect_1', apply: () => ({ synthetic: true }),
    });
    assert.equal(committed.applied, true);

    const rowsBeforeRead = recoveryRows(db);
    const snapshot = readRecoverySnapshot(db, { limit: 25 });
    assert.equal(snapshot.tablesPresent, true);
    assert.equal(snapshot.receiptsTablePresent, true);
    assert.equal(snapshot.promptTablePresent, true);
    assert.equal(snapshot.totalCheckpoints, 1);
    assert.equal(snapshot.truncated, false);
    assert.equal(snapshot.checkpoints.length, 1);
    const checkpoint = snapshot.checkpoints[0];
    assert.equal(checkpoint.checkpointId, opened.checkpointId);
    assert.equal(checkpoint.generation, 1);
    assert.equal(checkpoint.promptRunId, 'pr_diag');
    assert.equal(checkpoint.promptRunExists, true);
    assert.equal(checkpoint.promptRunStatus, 'running');
    assert.equal(checkpoint.status, 'open');
    assert.equal(checkpoint.cursor, 1);
    assert.equal(checkpoint.fenceEpoch, 1);
    assert.equal(checkpoint.ownerWorker, 'worker_diag');
    assert.equal(checkpoint.verified, true);
    assert.equal(checkpoint.verifyReason, null);
    assert.equal(checkpoint.receiptCount, 1);
    assert.equal(checkpoint.receiptMaxEpoch, 1);
    assert.equal(recoveryRows(db), rowsBeforeRead, 'reading changed no checkpoint/receipt row');

    // A digest-only corruption is reported by the read-only verifier; the
    // reader does not repair it.
    db.prepare("UPDATE watchdog_recovery_checkpoints SET checkpoint_digest = ? WHERE run_id = ?")
      .run(`sha256:${'0'.repeat(64)}`, opened.checkpointId);
    const corrupt = readRecoverySnapshot(db, { limit: 25 }).checkpoints[0];
    assert.equal(corrupt.verified, false);
    assert.equal(corrupt.verifyReason, 'checkpoint_digest_mismatch');

    // A second, unmapped prompt id: the newest row is selected first and
    // truncation is reported instead of silently claiming completeness.
    runtime.watchdogRecovery.beginPromptDispatch({ id: 'pr_diag_second', attempts: 1, mode: 'ask' }, { workerId: 'worker_second' });
    const limited = readRecoverySnapshot(db, { limit: 1 });
    assert.equal(limited.truncated, true);
    assert.equal(limited.totalCheckpoints, 2);
    assert.equal(limited.checkpoints.length, 1);
    assert.equal(limited.checkpoints[0].checkpointId, 'prompt:pr_diag_second:g1');
    assert.equal(limited.checkpoints[0].promptRunExists, false, 'the absent prompt_runs row is surfaced, not defaulted');
    assert.equal(limited.checkpoints[0].promptRunId, 'pr_diag_second');

    // keyBase() hashes a prompt id longer than 184 chars; the reader reports
    // that 64-hex token as unmapped instead of a missing prompt run.
    runtime.watchdogRecovery.beginPromptDispatch(
      { id: `pr_long_${'x'.repeat(200)}`, attempts: 1, mode: 'ask' }, { workerId: 'worker_long' },
    );
    const all = readRecoverySnapshot(db, { limit: 100 });
    const hashed = all.checkpoints.find((entry) => /^prompt:[0-9a-f]{64}:g1$/.test(entry.checkpointId));
    assert.ok(hashed, 'the long-id checkpoint uses the wiring hash key');
    assert.equal(hashed.promptRunId, null);
    assert.equal(hashed.promptRunExists, null);
  } finally {
    try { db.close(); } catch { /* already closed */ }
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Real createApp HTTP proof: central owner auth, GET-only, strict bounds,
// deterministic read-only projection and no lazy-table creation.
// ---------------------------------------------------------------------------

const CLIENT_ID = '1234567890-w731b4.apps.googleusercontent.com';
// Synthetic, non-live local test IdP secret (assembled from parts).
const CLIENT_SECRET = ['w731', 'b4', 'test-only-secret'].join('-');
const REDIRECT_URI = 'http://127.0.0.1:43169/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-owner-w731b4', email: 'w731b4-owner@example.invalid', email_verified: true,
  name: 'W731B4 Owner', picture: 'https://example.invalid/w731b4-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-second-w731b4', email: 'w731b4-second@example.invalid', email_verified: true,
  name: 'W731B4 Second', picture: 'https://example.invalid/w731b4-second.png',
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
      verifiedAt: new Date().toISOString(), method: 'w731b4-synthetic-test-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId, issuer: ISSUER, subject, idempotencyKey: `w731b4-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w731b4-synthetic-test-identity' },
  });
}

function tableNames(db) {
  return db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all().map((row) => row.name);
}

function dbFootprint(db) {
  const names = tableNames(db);
  const counts = {};
  for (const name of names) {
    const safe = String(name).replace(/"/g, '""');
    counts[name] = db.prepare(`SELECT COUNT(*) AS c FROM "${safe}"`).get().c;
  }
  const state = db.prepare('SELECT key, value_json, updated_at FROM workforce_settings ORDER BY key').all();
  const checkpoints = names.includes('watchdog_recovery_checkpoints')
    ? db.prepare('SELECT * FROM watchdog_recovery_checkpoints ORDER BY run_id').all() : [];
  const receipts = names.includes('watchdog_recovery_receipts')
    ? db.prepare('SELECT * FROM watchdog_recovery_receipts ORDER BY run_id, effect_id').all() : [];
  return JSON.stringify({ names, counts, state, checkpoints, receipts });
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

    dir = mkdtempSync(join(tmpdir(), 'shall-b4-diag-http-'));
    const clock = { now: T };
    runtime = createApp({
      dbPath: join(dir, 'runtime.sqlite'), dataDir: dir, autoStartScheduler: false,
      authTestIdp: provider, v7Now: () => clock.now, v7HostResourceFacts: () => ({}),
      v7WatchdogTickMs: 0,
      pluginConnectionVaultFactory: () => { throw new Error('W731B4 keychain-free test: plugin credential vault must never be created'); },
    });
    const { app, db, bootstrap } = runtime;

    await linkIdentity(runtime, { subject: OWNER_USER.sub });
    const owner = await signIn(app);
    const ownerRow = db.prepare('SELECT tenant_id FROM users WHERE id = ?').get(bootstrap.owner.id);
    db.prepare("INSERT INTO organizations (id, tenant_id, name) VALUES ('o_w731b4_second', ?, 'W731B4 Second Org')")
      .run(ownerRow.tenant_id);
    db.prepare("INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES ('u_w731b4_second', ?, ?, 'W731B4 Second', 'org_owner', 'active')")
      .run(ownerRow.tenant_id, SECOND_USER.email);
    db.prepare("INSERT INTO org_members (org_id, user_id, org_role) VALUES ('o_w731b4_second', 'u_w731b4_second', 'org_owner')").run();
    db.prepare("INSERT INTO workspaces (id, org_id, name) VALUES ('w_w731b4_second', 'o_w731b4_second', 'W731B4 Second Workspace')").run();
    await linkIdentity(runtime, { subject: SECOND_USER.sub, ownerUserId: 'u_w731b4_second' });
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

test('B4 diagnostics HTTP: central owner auth 401/403/200, GET-only 404, strict limit, deterministic read-only projection and no table creation', async () => {
  await withAuthRuntime(async ({ runtime, app, db, bootstrap, clock, owner, second }) => {
    const path = RELIABILITY_DIAGNOSTICS_PATH;
    const emptyFootprint = dbFootprint(db);

    // --- central auth gate + GET-only, before any recovery table exists -----
    let res = await httpCall(app, 'GET', path);
    assert.equal(res.status, 401);
    assert.equal(res.body.code, 'auth/not-signed-in');
    assert.equal(res.body.summary, undefined);

    res = await httpCall(app, 'GET', path, { cookie: second.cookie });
    assert.equal(res.status, 403);
    assert.equal(res.body.code, 'authz/route-not-wired');
    assert.equal(res.body.summary, undefined);

    res = await httpCall(app, 'POST', path, { cookie: second.cookie, body: {} });
    assert.equal(res.status, 403, 'non-owner is denied before the method branch');

    res = await httpCall(app, 'GET', path, { cookie: owner.cookie });
    assert.equal(res.status, 200, res.text.slice(0, 500));
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.body.schema, RELIABILITY_DIAGNOSTICS_SCHEMA);
    assert.equal(res.body.version, RELIABILITY_DIAGNOSTICS_VERSION);
    assert.equal(res.body.readOnly, true);
    assert.equal(res.body.actionsAvailable, false);
    assert.deepEqual(res.body.automaticActions, []);
    assert.equal(res.body.asOf, iso(T));
    assert.equal(res.body.summary.status, 'no_observations');
    assert.equal(res.body.summary.recoveryTablesPresent, false);
    assert.deepEqual(res.body.runs, []);
    assert.deepEqual(res.body.checkpoints, []);
    assert.deepEqual(res.body.findings, []);

    res = await httpCall(app, 'POST', path, { cookie: owner.cookie, body: { limit: 1, action: 'kill' } });
    assert.equal(res.status, 404, 'owner non-GET has no route (GET-only surface)');
    res = await httpCall(app, 'DELETE', path, { cookie: owner.cookie });
    assert.equal(res.status, 404);

    for (const raw of ['0', '101', 'abc', '1.5', '', '-1', '01']) {
      res = await httpCall(app, 'GET', `${path}?limit=${encodeURIComponent(raw)}`, { cookie: owner.cookie });
      assert.equal(res.status, 400, `limit ${JSON.stringify(raw)}`);
      assert.equal(res.body.code, 'reliability/invalid-limit');
      assert.equal(res.body.summary, undefined);
    }

    res = await httpCall(app, 'GET', `${path}?limit=1&now=0&ownerId=attacker&automaticActions=kill`, { cookie: owner.cookie });
    assert.equal(res.status, 200);
    assert.equal(res.body.limits.limit, 1);
    assert.equal(res.body.nowMs, T, 'the server clock cannot be supplied by the request');
    assert.equal(res.body.asOf, iso(T));
    assert.deepEqual(res.body.automaticActions, []);
    assert.equal(res.body.summary.recoveryTablesPresent, false);

    res = await httpCall(app, 'GET', path, { cookie: owner.cookie, headers: { 'x-shall-owner-id': 'attacker', 'x-shall-role': 'owner' } });
    assert.equal(res.status, 400);
    assert.equal(res.body.code, 'principal/self-asserted-identity');

    assert.equal(dbFootprint(db), emptyFootprint, 'all auth/method/bound GETs left the database byte-identical');
    assert.equal(tableNames(db).some((name) => name.startsWith('watchdog_recovery_')), false, 'a GET never created the lazy recovery tables');

    // --- seed real synthetic work: project, running prompt, checkpoint, receipt, observation ---
    res = await httpCall(app, 'POST', '/api/v1/projects', { cookie: owner.cookie, body: { name: 'B4 Diagnostics Project', workspaceId: bootstrap.workspaceId } });
    assert.equal(res.status, 201, res.text.slice(0, 500));
    const projectId = res.body.project.id;
    const runId = 'pr_b4_diag_http';
    db.prepare(`INSERT INTO prompt_runs
      (id, project_id, prompt_text, status, mode, attempts, heartbeat_at, started_at, updated_at, created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?)`).run(
      runId, projectId, 'B4 synthetic private prompt text', 'running', 'execute', 1,
      iso(T), iso(T), iso(T), iso(T),
    );
    const opened = runtime.v7Runtime.watchdogRecovery.beginPromptDispatch(
      { id: runId, attempts: 1, mode: 'execute', project_id: projectId },
      { workerId: 'worker_b4_http' },
    );
    assert.equal(opened.fence.epoch, 1);
    const committed = runtime.v7Runtime.watchdogRecovery.commitPromptEffect(runId, opened.fence, {
      effectId: 'effect_http_1', apply: () => ({ synthetic: true }),
    });
    assert.equal(committed.applied, true);
    const observed = runtime.v7Runtime.observePromptRun(runId);
    assert.ok(observed?.observation, 'watchdog observation seeded through the existing runtime seam');

    const seededFootprint = dbFootprint(db);
    const first = await httpCall(app, 'GET', path, { cookie: owner.cookie });
    assert.equal(first.status, 200, first.text.slice(0, 500));
    assert.equal(first.body.schema, RELIABILITY_DIAGNOSTICS_SCHEMA);
    assert.equal(first.body.summary.status, 'attention');
    assert.equal(first.body.summary.recoveryTablesPresent, true);
    assert.equal(first.body.summary.runCount, 1);
    assert.equal(first.body.summary.reportedRunCount, 1);
    assert.equal(first.body.summary.reportedRecoveryCheckpoints, 1);
    assert.equal(first.body.summary.openRecoveryCheckpoints, 1);
    assert.equal(first.body.summary.unverifiedRecoveryCheckpoints, 0);
    assert.equal(first.body.runs.length, 1);
    assert.equal(first.body.runs[0].runId, runId);
    assert.equal(first.body.runs[0].sideEffectState, 'in_flight');
    assert.equal(first.body.runs[0].durableRecovery.checkpointId, opened.checkpointId);
    assert.equal(first.body.runs[0].durableRecovery.verified, true);
    assert.equal(first.body.checkpoints.length, 1);
    const checkpoint = first.body.checkpoints[0];
    assert.equal(checkpoint.checkpointId, opened.checkpointId);
    assert.equal(checkpoint.status, 'open');
    assert.equal(checkpoint.fenceEpoch, 1);
    assert.equal(checkpoint.ownerWorker, 'worker_b4_http');
    assert.equal(checkpoint.promptRunId, runId);
    assert.equal(checkpoint.promptRunExists, true);
    assert.equal(checkpoint.promptRunStatus, 'running');
    assert.equal(checkpoint.verified, true);
    assert.equal(checkpoint.receiptCount, 1);
    assert.equal(checkpoint.receiptMaxEpoch, 1);
    assert.equal(Object.hasOwn(checkpoint, 'state'), false);
    assert.ok(first.body.findings.some((finding) => finding.code === 'side_effects_unreconciled'
      && finding.runId === runId && finding.automaticAction === 'none'));
    assert.ok(first.body.findings.every((finding) => finding.automaticAction === 'none'));
    assert.ok(first.body.recommendedOwnerActions.every((action) => action.automatic === false));
    assert.equal(first.text.includes('B4 synthetic private prompt text'), false, 'prompt text is not copied into the diagnostics response');

    // Auth and method semantics are unchanged after seeding.
    assert.equal((await httpCall(app, 'GET', path)).status, 401);
    assert.equal((await httpCall(app, 'GET', path, { cookie: second.cookie })).status, 403);
    assert.equal((await httpCall(app, 'POST', path, { cookie: owner.cookie, body: {} })).status, 404);

    // Deterministic for the same clock and state, and no read-side writes.
    const secondRead = await httpCall(app, 'GET', path, { cookie: owner.cookie });
    assert.equal(secondRead.status, 200);
    assert.deepEqual(secondRead.body, first.body);
    assert.equal(dbFootprint(db), seededFootprint, 'owner GETs changed no row, checkpoint, receipt or runtime state');

    // The injected clock, not the wall clock, decides staleness.
    clock.now = T + 400_000;
    const stale = await httpCall(app, 'GET', path, { cookie: owner.cookie });
    assert.equal(stale.status, 200);
    assert.equal(stale.body.nowMs, T + 400_000);
    assert.equal(stale.body.asOf, iso(T + 400_000));
    assert.equal(stale.body.summary.staleObservationRunCount, 1);
    assert.ok(stale.body.findings.some((finding) => finding.code === 'observation_stale' && finding.runId === runId));
    assert.equal(dbFootprint(db), seededFootprint, 'clock-driven reads still changed no database row');
  });
});
