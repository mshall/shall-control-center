// V7.1 P1-07 / SW-421 / R05 — independent validation of the read-only SQLite
// scorecard adapter (scorecardSqliteAdapter.js).
//
// VALIDATION ONLY. This file is NEW and edits no source. Every fixture is
// synthetic, lives in a fresh temp SQLite file migrated with the real
// shall-store schema (68 migrations), and is deleted afterwards. No owner
// database, real account, provider, network, route or scheduler is touched.
//
// What it independently exercises through the REAL adapter entry points:
//   - temp SQLite: 68 real migrations, synthetic persisted lifecycle docs and
//     integration state inserted into workforce_settings;
//   - read-only: DB file SHA-256/bytes, directory entries, table row counts and
//     workforce_settings rows are unchanged; a read-only handle refuses writes;
//   - sanitized projection: prompt/goal/title/error/evidence content dropped,
//     secret-shaped markers redacted, identifiers equality-safe;
//   - delivered → corrected → verified attempt, failed/conflict delivery,
//     inconsistent delivery after persisted-state tamper;
//   - missing provider/model (unrecordable) and missing review (pending);
//   - absent cost stays unpriced/null; explicit measured receipts flow through;
//     metadata mismatch stays unpriced/null;
//   - bad labels / policy / now fail closed with typed errors;
//   - tampered and missing rows: precise error codes / inconsistent states,
//     doc-only delivery note when the integration row is absent;
//   - three recorded finding probes (see findings in the evidence JSON/doc).
//
// Evidence output is opt-in and never written by a default run:
//   SHALL_W421_SCORECARD_SQLITE_VALIDATION_EVIDENCE=<path> \
//     node --test apps/local-runtime/test/v7-p107-scorecard-sqlite-validation.test.js
//
// No self-certification: this file produces validation evidence only. The
// adapter stays unwired; nothing here declares release or routing readiness.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

import { migrate } from '../../../packages/shall-store/src/migrate.js';
import { AdaptiveRoutingScorecardError } from '../../../packages/shall-product/src/adaptiveRoutingScorecards.js';
import { LifecycleScorecardAdapterError } from '../src/scorecardOutcomeAdapter.js';
import {
  SCORECARD_SQLITE_ADAPTER_INPUT_SCHEMA,
  SCORECARD_SQLITE_ADAPTER_SCHEMA,
  SCORECARD_SQLITE_ADAPTER_VERSION,
  SCORECARD_SQLITE_CHAR_LIMITS,
  SCORECARD_SQLITE_INTEGRATION_SETTINGS_KEY,
  SCORECARD_SQLITE_INTEGRATION_STATE_SCHEMA,
  SCORECARD_SQLITE_LIFECYCLE_KEY_PREFIX,
  SCORECARD_SQLITE_LIFECYCLE_SCHEMA,
  SCORECARD_SQLITE_LIFECYCLE_VERSION,
  SCORECARD_SQLITE_LIMITATIONS,
  SCORECARD_SQLITE_PROVENANCE_SCHEMA,
  SCORECARD_SQLITE_SOURCES_SCHEMA,
  SCORECARD_SQLITE_SOURCES_VERSION,
  ScorecardSqliteAdapterError,
  buildScorecardFromSqlite,
  buildScorecardSqliteBundle,
  loadScorecardSqliteSources,
  mapScorecardSqliteInput,
  sanitizeScorecardCostReceipts,
  sanitizeScorecardIntegrationState,
  sanitizeScorecardLifecycleDoc,
} from '../src/scorecardSqliteAdapter.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..', '..', '..');
const ADAPTER_PATH = join(REPO_ROOT, 'apps', 'local-runtime', 'src', 'scorecardSqliteAdapter.js');
const MIGRATIONS_DIR = join(REPO_ROOT, 'packages', 'shall-store', 'migrations');
const EVIDENCE_RAW = process.env.SHALL_W421_SCORECARD_SQLITE_VALIDATION_EVIDENCE || '';
const EVIDENCE_PATH = EVIDENCE_RAW ? resolve(EVIDENCE_RAW) : null;

const TASK = 'SW-421/P1-07/R05';
const WORKER = 'w421-scorecard-validation';
const BRANCH = 'swarm/v71-p107-scorecard-sqlite-validation';
const WORKTREE = '.worktrees/worker-421-scorecard-validation';
const BASE_COMMIT = '822a84488cef490f42b0d015b042d477f243dc72';
const TREE = 'tree-5b69afa374319480';

const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const fileSha = (path) => sha256(readFileSync(path));

const BASE_MS = Date.parse('2026-12-23T06:00:00.000Z');
const T = (minutes) => new Date(BASE_MS + minutes * 60_000).toISOString();
const NOW = T(60);

const RUN_DELIVERED = 'lr_w421_delivered';
const RUN_FAILED = 'lr_w421_failed';
const RUN_PENDING = 'lr_w421_pending';
const RUN_UNRECORDABLE = 'lr_w421_unrecordable';

const CAND_DELIVERED = 'cand_w421_delivered';
const CAND_FAILED = 'cand_w421_failed';
const CAND_OTHER = 'cand_w421_other_sentinel';
const CAND_UNRELATED = 'cand_w421_unrelated';

const REPO = '/repos/w421-synthetic';
const SHA_A = '1'.repeat(40);
const SHA_B = '2'.repeat(40);
const SHA_I = '3'.repeat(40);
const SHA_TAMPER = '9'.repeat(40);

const SENTINELS = Object.freeze([
  'W421_PROMPT_SENTINEL', 'W421_PROMPT_TEXT_SENTINEL', 'W421_GOAL_SENTINEL',
  'W421_TITLE_SENTINEL', 'W421_TASK_TITLE_SENTINEL', 'W421_INSTRUCTIONS_SENTINEL',
  'W421_FINDING_STATEMENT_SENTINEL', 'W421_EVIDENCE_REASON_SENTINEL',
  'W421_EVIDENCE_EXPECTED_SENTINEL', 'W421_EVIDENCE_OBSERVED_SENTINEL',
  'W421_RECEIPT_ERROR_SENTINEL', 'W421_RECEIPT_OUTPUT_SENTINEL',
  'W421_RECEIPT_PROMPT_SENTINEL', 'W421_RECEIPT_PROMPT_TEXT_SENTINEL',
  'W421_QUEUE_TITLE_SENTINEL', 'W421_CHANGED_FILE_SENTINEL', 'W421_BUNDLE_SENTINEL',
  'W421_OTHER_QUEUE_SENTINEL', 'W421_TARGET_CHECK_SENTINEL', 'W421_BLOCK_REASON_SENTINEL',
  'W421_COST_NOTE_SENTINEL', 'W421_UNRELATED_BINDING_SENTINEL',
]);
const SECRET_MARKER = 'w421syntheticsecret0001';
const COST_SECRET_MARKER = 'w421syntheticsecret0002';

const LABELS = Object.freeze({
  taskType: 'coding', difficultyBucket: 'standard', sensitivity: 'synthetic', policyArm: 'candidate',
});
const POLICY = Object.freeze({ minSamples: 1 });
const BASE_OPTIONS = Object.freeze({ labels: LABELS, policy: POLICY, now: NOW });

// ---------------------------------------------------------------------------
// Synthetic persisted documents (same shapes the lifecycle runtime writes into
// workforce_settings; all prose is a sentinel used to prove it is not copied).
// ---------------------------------------------------------------------------

function criteria() {
  return [
    {
      id: 'crit-artifact',
      statement: `artifact matches the accepted sha api_key=${SECRET_MARKER}`,
      verification: { type: 'artifact_sha256', name: 'feature.mjs', sha256: 'd'.repeat(64) },
    },
    {
      id: 'crit-tests',
      statement: 'the feature-tests check exits zero',
      verification: { type: 'test', name: 'feature-tests', command: 'node test.mjs', expectExitCode: 0 },
    },
  ];
}

function workerReceipt(overrides = {}) {
  return {
    id: 'lrc_w421_work_1', at: T(8), kind: 'prompt_outcome', phase: 'implement',
    taskId: 'task-impl', attempt: 1, promptId: 'pr_w421_1', promptStatus: 'completed', accepted: true,
    provider: 'fixture-provider', model: 'fixture-coder-v1', workerOwner: 'worker-w421',
    errorSummary: 'W421_RECEIPT_ERROR_SENTINEL', error: 'W421_RECEIPT_ERROR_SENTINEL',
    outputDigest: 'W421_RECEIPT_OUTPUT_SENTINEL', prompt: 'W421_RECEIPT_PROMPT_SENTINEL',
    promptText: 'W421_RECEIPT_PROMPT_TEXT_SENTINEL',
    ...overrides,
  };
}

function deliveredDoc() {
  return {
    schema: SCORECARD_SQLITE_LIFECYCLE_SCHEMA, version: 1, runId: RUN_DELIVERED,
    correlationId: 'corr-w421-delivered', revision: 12, createdAt: T(0), updatedAt: T(30),
    status: 'delivered', planRevision: 1,
    title: 'W421_TITLE_SENTINEL',
    prompt: 'W421_PROMPT_SENTINEL', promptText: 'W421_PROMPT_TEXT_SENTINEL',
    goal: { id: 'goal-w421', revision: 'g1', statement: 'W421_GOAL_SENTINEL' },
    blockReason: { code: 'W421_BLOCK_REASON_SENTINEL', message: 'W421_BLOCK_REASON_SENTINEL' },
    tasks: [{
      id: 'task-impl', title: 'W421_TASK_TITLE_SENTINEL', instructions: 'W421_INSTRUCTIONS_SENTINEL',
      description: 'W421_INSTRUCTIONS_SENTINEL', role: 'engineer', identity: 'engineer-w421', attempt: 2,
      acceptanceCriteria: criteria(),
      outcome: { outputDigest: 'W421_RECEIPT_OUTPUT_SENTINEL', prompt: 'W421_PROMPT_SENTINEL' },
    }],
    review: { role: 'reviewer', identity: 'reviewer-w421' },
    events: [
      { seq: 1, at: T(0), type: 'run_planned', planRevision: 1 },
      { seq: 2, at: T(5), type: 'task_dispatch_intent', taskId: 'task-impl', attempt: 1, planRevision: 1, phase: 'implement' },
      { seq: 6, at: T(20), type: 'task_dispatch_intent', taskId: 'task-impl', attempt: 2, planRevision: 1, phase: 'correction' },
      { seq: 9, at: T(28), type: 'integration_delivered', candidateId: CAND_DELIVERED, integratedSha: SHA_I, verifiedRefSha: SHA_I },
      { seq: 10, at: T(29), type: 'unknown_event_with_sentinel', message: 'W421_GOAL_SENTINEL' },
    ],
    receipts: [
      workerReceipt(),
      {
        id: 'lrc_w421_review_1', at: T(12), kind: 'prompt_outcome', phase: 'review', attempt: 1,
        promptStatus: 'completed', accepted: true, verdict: 'defect', findingsCount: 1,
        reviewerIdentity: 'reviewer-w421', reviewerRole: 'reviewer', evidenceDigest: 'sha256:def',
        provider: 'fixture-review-provider', model: 'fixture-reviewer-v1',
      },
      workerReceipt({
        id: 'lrc_w421_work_2', at: T(22), phase: 'correction', attempt: 2, promptId: 'pr_w421_2',
      }),
      {
        id: 'lrc_w421_review_2', at: T(26), kind: 'prompt_outcome', phase: 'review', attempt: 2,
        promptStatus: 'completed', accepted: true, verdict: 'pass', findingsCount: 0,
        reviewerIdentity: 'reviewer-w421', reviewerRole: 'reviewer', evidenceDigest: 'sha256:def',
        provider: 'fixture-review-provider', model: 'fixture-reviewer-v1',
      },
    ],
    evidence: [
      {
        id: 'le_w421_1', source: 'review', phase: 'review', taskId: 'task-impl', attempt: 1,
        criterionId: 'crit-artifact', satisfied: false, stale: false,
        reason: 'W421_EVIDENCE_REASON_SENTINEL', expected: 'W421_EVIDENCE_EXPECTED_SENTINEL',
        observed: 'W421_EVIDENCE_OBSERVED_SENTINEL',
      },
      {
        id: 'le_w421_2', source: 'review', phase: 'review', taskId: 'task-impl', attempt: 1,
        criterionId: 'crit-tests', satisfied: true, stale: false,
        reason: 'W421_EVIDENCE_REASON_SENTINEL', expected: 'W421_EVIDENCE_EXPECTED_SENTINEL',
        observed: 'W421_EVIDENCE_OBSERVED_SENTINEL',
      },
      { id: 'le_w421_3', source: 'review', phase: 'review', taskId: 'task-impl', attempt: 2, criterionId: 'crit-artifact', satisfied: true, stale: false },
      { id: 'le_w421_4', source: 'review', phase: 'review', taskId: 'task-impl', attempt: 2, criterionId: 'crit-tests', satisfied: true, stale: false },
    ],
    findings: [{
      id: 'fd-w421-1', taskId: 'task-impl', criterionId: 'crit-artifact', attempt: 1,
      stale: false, statement: 'W421_FINDING_STATEMENT_SENTINEL', severity: 'high', status: 'resolved',
    }],
    integration: {
      candidateId: CAND_DELIVERED, candidateSha: SHA_A, baseSha: SHA_B, repository: REPO,
      targetBranch: 'main', checks: ['feature-tests'], phase: 'delivered', integratedSha: SHA_I,
      lastOutcome: { type: 'integration_delivered', status: 'integrated' },
    },
    delivery: {
      status: 'delivered', integratedSha: SHA_I, verifiedRefSha: SHA_I, candidateId: CAND_DELIVERED,
      repository: REPO, targetBranch: 'main', checks: [{ name: 'feature-tests', passed: true }],
    },
  };
}

function failedIntegrationDoc() {
  const doc = deliveredDoc();
  doc.runId = RUN_FAILED;
  doc.correlationId = 'corr-w421-failed';
  doc.status = 'ready_for_integration';
  doc.tasks[0].attempt = 1;
  doc.events = [
    { seq: 1, at: T(0), type: 'run_planned', planRevision: 1 },
    { seq: 2, at: T(5), type: 'task_dispatch_intent', taskId: 'task-impl', attempt: 1, planRevision: 1, phase: 'implement' },
    { seq: 8, at: T(20), type: 'integration_blocked', code: 'combined_check_failed' },
  ];
  doc.receipts = [
    workerReceipt(),
    {
      id: 'lrc_w421_review_pass', at: T(12), kind: 'prompt_outcome', phase: 'review', attempt: 1,
      promptStatus: 'completed', accepted: true, verdict: 'pass', findingsCount: 0,
      reviewerIdentity: 'reviewer-w421', reviewerRole: 'reviewer', evidenceDigest: 'sha256:pass',
      provider: 'fixture-review-provider', model: 'fixture-reviewer-v1',
    },
  ];
  doc.evidence = [
    { id: 'le_f_1', source: 'review', phase: 'review', taskId: 'task-impl', attempt: 1, criterionId: 'crit-artifact', satisfied: true, stale: false },
    { id: 'le_f_2', source: 'review', phase: 'review', taskId: 'task-impl', attempt: 1, criterionId: 'crit-tests', satisfied: true, stale: false },
  ];
  doc.findings = [];
  doc.integration = {
    candidateId: CAND_FAILED, candidateSha: SHA_A, baseSha: SHA_B, repository: REPO,
    targetBranch: 'main', checks: ['feature-tests'], phase: 'queued',
    lastOutcome: { type: 'integration_blocked', code: 'combined_check_failed' },
  };
  doc.delivery = null;
  return doc;
}

function pendingReviewDoc() {
  return {
    schema: SCORECARD_SQLITE_LIFECYCLE_SCHEMA, version: 1, runId: RUN_PENDING,
    correlationId: 'corr-w421-pending', revision: 4, createdAt: T(0), updatedAt: T(10),
    status: 'review', planRevision: 1,
    title: 'W421_TITLE_SENTINEL', prompt: 'W421_PROMPT_SENTINEL',
    tasks: [{
      id: 'task-impl', title: 'W421_TASK_TITLE_SENTINEL', instructions: 'W421_INSTRUCTIONS_SENTINEL',
      role: 'engineer', identity: 'engineer-w421', attempt: 1, acceptanceCriteria: criteria(),
    }],
    review: { role: 'reviewer', identity: 'reviewer-w421' },
    events: [
      { seq: 1, at: T(0), type: 'run_planned', planRevision: 1 },
      { seq: 2, at: T(5), type: 'task_dispatch_intent', taskId: 'task-impl', attempt: 1, planRevision: 1, phase: 'implement' },
    ],
    receipts: [workerReceipt()],
    evidence: [],
    findings: [],
    integration: null,
    delivery: null,
  };
}

function unrecordableDoc() {
  const doc = pendingReviewDoc();
  doc.runId = RUN_UNRECORDABLE;
  doc.correlationId = 'corr-w421-unrecordable';
  doc.receipts = [workerReceipt({ provider: null, model: null })];
  return doc;
}

function deliveredCandidate() {
  return {
    schema: 'shall.integrationQueue.candidate.v1', id: CAND_DELIVERED, queueKey: 'queue-w421-delivered',
    title: 'W421_QUEUE_TITLE_SENTINEL', submittedSha: SHA_A, candidateSha: SHA_A, baseSha: SHA_B,
    originBaseSha: SHA_B, changedFiles: ['W421_CHANGED_FILE_SENTINEL.js'], resourceKeys: ['W421_RESOURCE_SENTINEL'],
    author: { id: 'W421_AUTHOR_SENTINEL' }, status: 'integrated', attempts: 1,
    validation: {
      status: 'passed', stage: 'combined_checks', at: T(26),
      candidateSha: SHA_A, baseSha: SHA_B, integratedSha: SHA_I,
      checks: [{ name: 'feature-tests', passed: true }],
    },
    integrated: {
      candidateSha: SHA_A, baseSha: SHA_B, integratedSha: SHA_I,
      checks: [{ name: 'feature-tests', passed: true }], verifiedAt: T(28),
      writerId: 'integration-writer', token: 1, attempt: 1,
    },
    conflict: null,
  };
}

function failedCandidate() {
  return {
    schema: 'shall.integrationQueue.candidate.v1', id: CAND_FAILED, queueKey: 'queue-w421-failed',
    title: 'W421_QUEUE_TITLE_SENTINEL', submittedSha: SHA_A, candidateSha: SHA_A, baseSha: SHA_B,
    changedFiles: ['W421_CHANGED_FILE_SENTINEL.js'], status: 'conflict', attempts: 1,
    validation: {
      status: 'failed', stage: 'combined_checks', code: 'combined_check_failed',
      checks: [{ name: 'feature-tests', passed: false }],
    },
    integrated: null,
    conflict: { code: 'combined_check_failed', at: T(20) },
  };
}

function integrationState() {
  return {
    schema: SCORECARD_SQLITE_INTEGRATION_STATE_SCHEMA, version: 1,
    queue: {
      schema: 'shall.integrationQueue.state.v1', version: 1,
      queues: {
        'queue-w421-delivered': {
          key: 'queue-w421-delivered',
          target: { repository: REPO, targetBranch: 'main' },
          candidates: { [CAND_DELIVERED]: deliveredCandidate() },
        },
        'queue-w421-failed': {
          key: 'queue-w421-failed',
          target: { repository: REPO, targetBranch: 'main' },
          candidates: { [CAND_FAILED]: failedCandidate() },
        },
        'queue-w421-other': {
          key: 'queue-w421-other',
          target: { repository: '/repos/w421-other-sentinel', targetBranch: 'other' },
          candidates: { [CAND_OTHER]: { status: 'integrated', title: 'W421_OTHER_QUEUE_SENTINEL' } },
        },
      },
    },
    bindings: {
      [RUN_DELIVERED]: {
        schema: 'shall.v7Lifecycle.integration.binding.v1', runId: RUN_DELIVERED,
        correlationId: 'corr-w421-delivered', repository: REPO, targetBranch: 'main',
        candidateId: CAND_DELIVERED, candidateSha: SHA_A, baseSha: SHA_B, checks: ['feature-tests'],
        changedFiles: ['W421_CHANGED_FILE_SENTINEL.js'], bundle: 'W421_BUNDLE_SENTINEL',
        writerId: 'integration-writer', ownershipToken: 1,
      },
      [RUN_FAILED]: {
        schema: 'shall.v7Lifecycle.integration.binding.v1', runId: RUN_FAILED,
        correlationId: 'corr-w421-failed', repository: REPO, targetBranch: 'main',
        candidateId: CAND_FAILED, candidateSha: SHA_A, baseSha: SHA_B, checks: ['feature-tests'],
        changedFiles: ['W421_CHANGED_FILE_SENTINEL.js'], bundle: 'W421_BUNDLE_SENTINEL',
      },
      lr_w421_unrelated_binding: {
        candidateId: CAND_UNRELATED, repository: '/repos/w421-unrelated',
        targetBranch: 'other', bundle: 'W421_UNRELATED_BINDING_SENTINEL',
      },
    },
    targetChecks: { W421_TARGET_CHECK_SENTINEL: true },
    updatedAt: T(30),
  };
}

// ---------------------------------------------------------------------------
// Temp SQLite fixture + helpers
// ---------------------------------------------------------------------------

const tempDirs = [];
let clean;

function createFixtureDb() {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w421-scorecard-validation-'));
  tempDirs.push(dir);
  const dbPath = join(dir, 'scorecard.db');
  const db = new DatabaseSync(dbPath);
  let applied;
  try {
    db.exec('PRAGMA journal_mode = WAL');
    applied = migrate(db);
    // Exact byte comparison needs a WAL-free database (no -wal/-shm sidecars).
    db.exec('PRAGMA journal_mode = DELETE');
  } finally {
    db.close();
  }
  const writer = new DatabaseSync(dbPath);
  try {
    const insert = writer.prepare('INSERT INTO workforce_settings (key, value_json, updated_at) VALUES (?, ?, ?)');
    for (const doc of [deliveredDoc(), failedIntegrationDoc(), pendingReviewDoc(), unrecordableDoc()]) {
      insert.run(SCORECARD_SQLITE_LIFECYCLE_KEY_PREFIX + doc.runId, JSON.stringify(doc), doc.updatedAt ?? NOW);
    }
    insert.run(SCORECARD_SQLITE_INTEGRATION_SETTINGS_KEY, JSON.stringify(integrationState()), NOW);
  } finally {
    writer.close();
  }
  const migrationFiles = readdirSync(MIGRATIONS_DIR).filter((name) => name.endsWith('.sql')).sort().map((name) => name.replace(/\.sql$/, ''));
  return { dir, dbPath, applied, migrationFiles };
}

function copyCleanDb(prefix = 'shall-w421-scorecard-tamper-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  const dbPath = join(dir, 'scorecard.db');
  copyFileSync(clean.dbPath, dbPath);
  return { dir, dbPath };
}

function readSourcesFromPath(dbPath, runId, options = {}) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    return loadScorecardSqliteSources(db, runId, options);
  } finally {
    db.close();
  }
}

function mutateSetting(dbPath, key, mutate) {
  const db = new DatabaseSync(dbPath);
  try {
    const row = db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(key);
    assert.ok(row, `expected a workforce_settings row for ${key}`);
    const next = mutate(JSON.parse(row.value_json));
    db.prepare('UPDATE workforce_settings SET value_json = ? WHERE key = ?').run(JSON.stringify(next), key);
  } finally {
    db.close();
  }
}

function deleteSetting(dbPath, key) {
  const db = new DatabaseSync(dbPath);
  try {
    const info = db.prepare('DELETE FROM workforce_settings WHERE key = ?').run(key);
    assert.equal(info.changes, 1, `expected to delete one setting row for ${key}`);
  } finally {
    db.close();
  }
}

function setRawSetting(dbPath, key, value) {
  const db = new DatabaseSync(dbPath);
  try {
    db.prepare('UPDATE workforce_settings SET value_json = ? WHERE key = ?').run(value, key);
  } finally {
    db.close();
  }
}

function snapshotDb(dbPath) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  let rowCounts;
  let settings;
  try {
    const tables = db.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    ).all().map((row) => row.name);
    rowCounts = {};
    for (const name of tables) {
      rowCounts[name] = db.prepare(`SELECT COUNT(*) AS c FROM "${name.replaceAll('"', '""')}"`).get().c;
    }
    settings = db.prepare('SELECT key, value_json, updated_at FROM workforce_settings ORDER BY key').all();
  } finally {
    db.close();
  }
  const bytes = readFileSync(dbPath);
  return {
    sha256: sha256(bytes),
    bytes: bytes.length,
    directoryEntries: readdirSync(dirname(dbPath)).sort(),
    tableCount: Object.keys(rowCounts).length,
    rowCounts,
    settingsRows: settings.length,
    settingsSha256: sha256(JSON.stringify(settings)),
  };
}

function assertErrorCode(fn, code, ErrorClass = Error) {
  let thrown = null;
  try {
    fn();
  } catch (error) {
    thrown = error;
  }
  assert.ok(thrown, `expected an error with code ${code}`);
  assert.equal(thrown.code, code, `expected code ${code}, got ${thrown.code} (${thrown.message})`);
  assert.ok(thrown instanceof ErrorClass, `expected ${ErrorClass.name}, got ${thrown.name}`);
  return { name: thrown.name, code: thrown.code, message: thrown.message };
}

function assertSentinelFree(text, sentinels = SENTINELS) {
  for (const sentinel of sentinels) {
    assert.equal(text.includes(sentinel), false, `sentinel leaked: ${sentinel}`);
  }
}

function walkJsFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkJsFiles(full));
    else if (entry.isFile() && entry.name.endsWith('.js')) out.push(full);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Evaluation bookkeeping (evidence is written only when the env path is set)
// ---------------------------------------------------------------------------

const evaluations = [];
const observed = { delivered: {}, failed: {}, inconsistent: {}, pending: {}, unrecordable: {}, cost: {}, tamper: {}, probes: {} };

function evaluate(group, name, fn) {
  try {
    const detail = fn();
    evaluations.push({ group, name, ok: true, detail: detail ?? null });
    return detail;
  } catch (error) {
    evaluations.push({ group, name, ok: false, error: `${error?.name ?? 'Error'}: ${error?.message ?? String(error)}` });
    return undefined;
  }
}

before(() => {
  clean = createFixtureDb();
});

after(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// 1. Real schema, exports, unwired
// ---------------------------------------------------------------------------

test('real 68-migration temp SQLite schema, adapter surface and unwired boundary', () => {
  evaluate('schema', 'the real shall-store schema applies all 68 migrations to a fresh temp SQLite file', () => {
    assert.equal(clean.migrationFiles.length, 68);
    assert.equal(clean.applied.length, 68);
    assert.deepEqual(clean.applied, clean.migrationFiles);
    assert.equal(clean.migrationFiles[0], '0001_init');
    assert.equal(clean.migrationFiles[66], '0067_v66_schedules');
    assert.equal(clean.migrationFiles[67], '0069_v10_account_security');
    return { migrationCount: clean.applied.length, first: clean.applied[0], last: clean.applied.at(-1) };
  });

  evaluate('schema', 'workforce_settings holds the synthetic lifecycle docs and integration state; no scorecard table exists', () => {
    const db = new DatabaseSync(clean.dbPath, { readOnly: true });
    let keys;
    let tables;
    try {
      keys = db.prepare('SELECT key FROM workforce_settings ORDER BY key').all().map((row) => row.key);
      tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all().map((row) => row.name);
    } finally {
      db.close();
    }
    assert.deepEqual(keys, [
      SCORECARD_SQLITE_INTEGRATION_SETTINGS_KEY,
      ...['delivered', 'failed', 'pending', 'unrecordable'].map((name) => `${SCORECARD_SQLITE_LIFECYCLE_KEY_PREFIX}lr_w421_${name}`),
    ].sort());
    assert.equal(keys.length, 5);
    assert.ok(tables.includes('workforce_settings'));
    assert.deepEqual(tables.filter((name) => /scorecard/i.test(name)), [], 'the 68 migrations persist no scorecard receipt/outcome table');
    return { settingsKeys: keys.length, tableCount: tables.length, scorecardTables: [] };
  });

  evaluate('surface', 'adapter schema constants and honest-limits list match the contract', () => {
    assert.equal(SCORECARD_SQLITE_ADAPTER_SCHEMA, 'shall.scorecardSqliteAdapter.v1');
    assert.equal(SCORECARD_SQLITE_ADAPTER_VERSION, 1);
    assert.equal(SCORECARD_SQLITE_SOURCES_SCHEMA, 'shall.scorecardSqliteAdapter.sources.v1');
    assert.equal(SCORECARD_SQLITE_SOURCES_VERSION, 1);
    assert.equal(SCORECARD_SQLITE_ADAPTER_INPUT_SCHEMA, 'shall.scorecardSqliteAdapter.input.v1');
    assert.equal(SCORECARD_SQLITE_PROVENANCE_SCHEMA, 'shall.scorecardSqliteAdapter.provenance.v1');
    assert.equal(SCORECARD_SQLITE_LIFECYCLE_SCHEMA, 'shall.v7Lifecycle.run.v1');
    assert.equal(SCORECARD_SQLITE_LIFECYCLE_VERSION, 1);
    assert.equal(SCORECARD_SQLITE_INTEGRATION_STATE_SCHEMA, 'shall.v7Lifecycle.integration.state.v1');
    assert.equal(SCORECARD_SQLITE_LIFECYCLE_KEY_PREFIX, 'v7.lifecycle.run.');
    assert.equal(SCORECARD_SQLITE_INTEGRATION_SETTINGS_KEY, 'v7.lifecycle.integration.state');
    assert.deepEqual(SCORECARD_SQLITE_CHAR_LIMITS, { identifier: 160, text: 200, statement: 500 });
    for (const fn of [loadScorecardSqliteSources, mapScorecardSqliteInput, buildScorecardSqliteBundle, buildScorecardFromSqlite,
      sanitizeScorecardLifecycleDoc, sanitizeScorecardIntegrationState, sanitizeScorecardCostReceipts]) {
      assert.equal(typeof fn, 'function');
    }
    assert.ok(SCORECARD_SQLITE_LIMITATIONS.length >= 6);
    assert.ok(SCORECARD_SQLITE_LIMITATIONS.some((line) => line.includes('no scorecard cost receipt')));
    assert.ok(SCORECARD_SQLITE_LIMITATIONS.some((line) => line.includes('Caller labels')));
    assert.ok(SCORECARD_SQLITE_LIMITATIONS.some((line) => line.includes('No app.js')));
    assert.ok(Object.isFrozen(SCORECARD_SQLITE_LIMITATIONS));
    return { limitationCount: SCORECARD_SQLITE_LIMITATIONS.length, charLimits: SCORECARD_SQLITE_CHAR_LIMITS };
  });

  evaluate('unwired', 'no runtime source imports the adapter, app/index do not mention it and package exports do not expose it', () => {
    const srcDir = join(REPO_ROOT, 'apps', 'local-runtime', 'src');
    const files = walkJsFiles(srcDir);
    const importers = files.filter((file) => file !== ADAPTER_PATH && readFileSync(file, 'utf8').includes('scorecardSqliteAdapter'));
    assert.deepEqual(importers, []);
    assert.equal(readFileSync(join(srcDir, 'app.js'), 'utf8').toLowerCase().includes('scorecard'), false);
    assert.equal(readFileSync(join(srcDir, 'index.js'), 'utf8').toLowerCase().includes('scorecard'), false);
    const pkg = JSON.parse(readFileSync(join(REPO_ROOT, 'apps', 'local-runtime', 'package.json'), 'utf8'));
    assert.equal(JSON.stringify(pkg.exports).includes('scorecard'), false);
    return { runtimeSourceFilesScanned: files.length, importers: [], appMentionsScorecard: false, indexMentionsScorecard: false, packageExportMentionsScorecard: false };
  });
});

// ---------------------------------------------------------------------------
// 2. Read-only boundary
// ---------------------------------------------------------------------------

test('read-only: DB bytes, directory entries, table row counts and settings rows are unchanged', () => {
  evaluate('read-only', 'loadScorecardSqliteSources and buildScorecardFromSqlite leave file bytes and every row unchanged', () => {
    const before = snapshotDb(clean.dbPath);
    const readOnlyDb = new DatabaseSync(clean.dbPath, { readOnly: true });
    let sources;
    try {
      sources = loadScorecardSqliteSources(readOnlyDb, RUN_DELIVERED, {
        costReceipts: [{ id: 'cost-w421-ro', taskId: 'task-impl', attempt: 1, provider: 'fixture-provider', model: 'fixture-coder-v1', costBasis: 'measured', costMinor: 5 }],
      });
    } finally {
      readOnlyDb.close();
    }
    assert.equal(sources.costReceipts.length, 1);
    const bundle = buildScorecardFromSqlite(clean.dbPath, RUN_DELIVERED, {
      ...BASE_OPTIONS,
      costReceipts: [{ id: 'cost-w421-ro', taskId: 'task-impl', attempt: 1, provider: 'fixture-provider', model: 'fixture-coder-v1', costBasis: 'measured', costMinor: 5 }],
    });
    assert.equal(bundle.result.attempts[0].cost.costMinor, 5);
    const after = snapshotDb(clean.dbPath);
    assert.deepEqual(after, before);
    return {
      fileSha256Before: before.sha256, fileSha256After: after.sha256, bytes: before.bytes,
      tableCount: before.tableCount, settingsRows: before.settingsRows, settingsSha256: before.settingsSha256,
      rowCountsSha256Equal: true, directoryEntries: before.directoryEntries,
    };
  });

  evaluate('read-only', 'a read-only DatabaseSync handle refuses a write and leaves the file bytes unchanged', () => {
    const before = snapshotDb(clean.dbPath);
    const db = new DatabaseSync(clean.dbPath, { readOnly: true });
    let rejected = false;
    try {
      let threw = false;
      try {
        db.exec("INSERT INTO workforce_settings (key, value_json, updated_at) VALUES ('w421-tamper', '{}', '2026-12-23T06:00:00.000Z')");
      } catch {
        threw = true;
      }
      assert.equal(threw, true, 'read-only handle must refuse INSERT');
      rejected = threw;
      const count = db.prepare('SELECT COUNT(*) AS c FROM workforce_settings').get().c;
      assert.equal(count, 5);
    } finally {
      db.close();
    }
    const after = snapshotDb(clean.dbPath);
    assert.deepEqual(after, before);
    return { writeRejected: rejected, fileShaUnchanged: after.sha256 === before.sha256, settingsRows: after.settingsRows };
  });

  evaluate('read-only', 'adapter source: one prepared SELECT, no mutating SQL, no wall clock/random/network/exec/run', () => {
    const source = readFileSync(ADAPTER_PATH, 'utf8');
    assert.equal(/Date\.now\s*\(/.test(source), false, 'no implicit wall clock');
    assert.equal(/new Date\s*\(/.test(source), false, 'no implicit wall clock');
    assert.equal(/Math\.random\s*\(/.test(source), false, 'no randomness');
    assert.equal(/\bfetch\s*\(|https?\.request|http\.request/.test(source), false, 'no network');
    assert.equal(/\.exec\s*\(/.test(source), false, 'no exec');
    assert.equal(/\.run\s*\(/.test(source), false, 'no statement run()');
    assert.equal(/\b(?:INSERT|UPDATE|DELETE|REPLACE|CREATE|DROP|ALTER|ATTACH|DETACH|VACUUM|REINDEX)\b/.test(source), false, 'no mutating SQL vocabulary');
    assert.match(source, /new DatabaseSync\(dbPath, \{ readOnly: true \}\)/);
    assert.match(source, /'SELECT value_json FROM workforce_settings WHERE key = \?'/);
    const codeOnly = source.split('\n').filter((line) => !/^\s*\/\//.test(line)).join('\n');
    assert.equal((codeOnly.match(/\.prepare\s*\(/g) ?? []).length, 1, 'one prepared SELECT statement');
    return { prepareCount: 1, statements: ['SELECT value_json FROM workforce_settings WHERE key = ?'], readOnlyOpen: true };
  });
});

// ---------------------------------------------------------------------------
// 3. Sanitized projection + redaction
// ---------------------------------------------------------------------------

test('sanitized projection is content-free, drops prose, redacts markers and is equality-safe', () => {
  const sources = readSourcesFromPath(clean.dbPath, RUN_DELIVERED);
  const bundle = buildScorecardFromSqlite(clean.dbPath, RUN_DELIVERED, BASE_OPTIONS);
  const serialized = JSON.stringify(sources);

  evaluate('sanitize', 'every prompt/goal/title/error/evidence sentinel is absent from the sanitized sources', () => {
    assertSentinelFree(serialized);
    assert.equal(serialized.includes(SECRET_MARKER), false);
    return { sentinelsChecked: SENTINELS.length, rawSecretMarkerPresent: false };
  });

  evaluate('sanitize', 'the bundle (inputs + result + ledger + report) carries none of the dropped content or raw marker', () => {
    const bundleText = JSON.stringify(bundle);
    assertSentinelFree(bundleText);
    assert.equal(bundleText.includes(SECRET_MARKER), false);
    assert.ok(bundleText.includes('[REDACTED]'), 'redaction placeholder should be present in retained criterion prose');
    return { sentinelsChecked: SENTINELS.length, redactionPlaceholderPresent: true };
  });

  evaluate('sanitize', 'non-allowlisted content keys are not carried by the sanitized lifecycle projection', () => {
    const doc = sources.lifecycleDoc;
    for (const key of ['title', 'goal', 'prompt', 'promptText', 'blockReason', 'description', 'revision', 'updatedAt']) {
      assert.equal(Object.prototype.hasOwnProperty.call(doc, key), false, `lifecycleDoc.${key} must be dropped`);
    }
    for (const key of ['title', 'instructions', 'description', 'outcome']) {
      assert.equal(Object.prototype.hasOwnProperty.call(doc.tasks[0], key), false, `task.${key} must be dropped`);
    }
    const receipt = doc.receipts[0];
    for (const key of ['errorSummary', 'error', 'outputDigest', 'prompt', 'promptText']) {
      assert.equal(Object.prototype.hasOwnProperty.call(receipt, key), false, `receipt.${key} must be dropped`);
    }
    for (const key of ['reason', 'expected', 'observed']) {
      assert.equal(Object.prototype.hasOwnProperty.call(doc.evidence[0], key), false, `evidence.${key} must be dropped`);
    }
    for (const key of ['statement', 'severity', 'status']) {
      assert.equal(Object.prototype.hasOwnProperty.call(doc.findings[0], key), false, `finding.${key} must be dropped`);
    }
    assert.equal(doc.events.length, 4, 'unknown event types are dropped; only adapter-read types survive');
    return { droppedTopLevelKeys: 8, droppedTaskKeys: 4, droppedReceiptKeys: 5, droppedEvidenceKeys: 3, droppedFindingKeys: 3, eventsKept: doc.events.length };
  });

  evaluate('sanitize', 'retained acceptance-criterion prose is redacted and bounded; the secret marker never survives raw', () => {
    const criteriaOut = bundle.result.acceptances[0].criteria;
    assert.equal(criteriaOut.length, 2);
    assert.ok(criteriaOut[0].description.includes('api_key=[REDACTED]'));
    assert.equal(criteriaOut[0].description.includes(SECRET_MARKER), false);
    assert.equal(criteriaOut[1].description, 'the feature-tests check exits zero');
    assert.equal(bundle.inputs.lifecycleDoc.tasks[0].acceptanceCriteria[0].statement, criteriaOut[0].description);
    for (const criterion of bundle.inputs.lifecycleDoc.tasks[0].acceptanceCriteria) {
      assert.ok(criterion.statement.length <= SCORECARD_SQLITE_CHAR_LIMITS.statement);
    }
    return { criterionCount: criteriaOut.length, firstDescription: criteriaOut[0].description, maxStatementLength: SCORECARD_SQLITE_CHAR_LIMITS.statement };
  });

  evaluate('sanitize', 'integration projection keeps only the requested candidate queues/binding and drops unrelated sentinels', () => {
    const state = sources.integrationState;
    assert.equal(state.schema, SCORECARD_SQLITE_INTEGRATION_STATE_SCHEMA);
    assert.deepEqual(Object.keys(state.queue.queues), ['queue-w421-delivered']);
    assert.deepEqual(Object.keys(state.bindings), [RUN_DELIVERED]);
    assert.equal(Object.prototype.hasOwnProperty.call(state, 'targetChecks'), false);
    assert.equal(JSON.stringify(state).includes('W421_OTHER_QUEUE_SENTINEL'), false);
    assert.equal(JSON.stringify(state).includes('W421_CHANGED_FILE_SENTINEL'), false);
    assert.equal(JSON.stringify(state).includes('W421_BUNDLE_SENTINEL'), false);
    assert.equal(JSON.stringify(state).includes('W421_UNRELATED_BINDING_SENTINEL'), false);
    assert.equal(sources.provenance.integration.bindingFound, true);
    assert.equal(sources.provenance.integration.candidateMatched, true);
    return { queuesKept: Object.keys(state.queue.queues), bindingsKept: Object.keys(state.bindings), bindingFound: true, candidateMatched: true };
  });

  evaluate('sanitize', 'identifier projection: a long identity becomes a stable sha256 token and the raw doc is not mutated', () => {
    const longIdentity = `engineer-${'z'.repeat(220)}`;
    const doc = deliveredDoc();
    doc.tasks[0].identity = longIdentity;
    doc.tasks[0].role = longIdentity;
    doc.review = { role: longIdentity, identity: longIdentity };
    const before = JSON.stringify(doc);
    const sanitized = sanitizeScorecardLifecycleDoc(doc);
    assert.equal(JSON.stringify(doc), before, 'sanitizing must not mutate the parsed raw doc');
    assert.match(sanitized.tasks[0].identity, /^sha256:[0-9a-f]{64}$/);
    assert.equal(sanitized.tasks[0].identity, sanitized.tasks[0].role);
    assert.equal(sanitized.tasks[0].identity, sanitized.review.identity);
    assert.equal(sanitized.tasks[0].identity, sanitized.review.role);
    assert.equal(JSON.stringify(sanitized).includes('z'.repeat(200)), false);
    return { identityTokenShape: 'sha256:<64 hex>', equalityPreserved: true, rawDocUnchanged: true };
  });
});

// ---------------------------------------------------------------------------
// 4. Delivered → corrected → verified
// ---------------------------------------------------------------------------

test('delivered-after-correction lifecycle: rejected then verified attempt, corroborated delivery, deterministic report', () => {
  evaluate('delivered', 'two attempts: rejected with the finding id as regression, corrected attempt verified with retry linkage', () => {
    const bundle = buildScorecardFromSqlite(clean.dbPath, RUN_DELIVERED, BASE_OPTIONS);
    const attempts = bundle.result.attempts;
    assert.equal(attempts.length, 2);
    assert.equal(attempts[0].state, 'rejected');
    assert.equal(attempts[0].recordable, true);
    assert.equal(attempts[0].outcome.independentAcceptance, 'reject');
    assert.deepEqual(attempts[0].outcome.regressions, ['fd-w421-1']);
    assert.equal(attempts[0].provider, 'fixture-provider');
    assert.equal(attempts[0].modelVersion, 'fixture-coder-v1');
    assert.equal(attempts[1].state, 'verified');
    assert.equal(attempts[1].recordable, true);
    assert.equal(attempts[1].acceptedByReview, true);
    assert.equal(attempts[1].outcome.independentAcceptance, 'accept');
    assert.equal(attempts[1].outcome.reviewer, 'reviewer-w421');
    assert.equal(attempts[1].outcome.userAcceptance, 'unknown');
    assert.equal(attempts[1].retryOf, attempts[0].attemptId);
    assert.equal(attempts[1].retries, 1);
    observed.delivered.attemptStates = attempts.map((attempt) => attempt.state);
    observed.delivered.regressions = attempts[0].outcome.regressions;
    return { attemptStates: attempts.map((attempt) => attempt.state), regressions: attempts[0].outcome.regressions, retryLinked: true };
  });

  evaluate('delivered', 'summary, ledger and pure report agree: 1 verified + 1 rejected outcome', () => {
    const bundle = buildScorecardFromSqlite(clean.dbPath, RUN_DELIVERED, BASE_OPTIONS);
    assert.deepEqual(bundle.result.summary, {
      taskCount: 1, acceptanceCount: 1, attemptCount: 2, recordableAttempts: 2,
      unrecordableAttempts: 0, verified: 1, rejected: 1, pending: 0, failed: 0,
      completedAttempts: 2, costReceiptFailures: 0, unpricedAttempts: 2,
    });
    assert.equal(Object.keys(bundle.ledger.acceptances).length, 1);
    assert.equal(Object.keys(bundle.ledger.attempts).length, 2);
    assert.equal(bundle.report.schema, 'shall.adaptiveRouting.scorecardReport.v1');
    assert.equal(bundle.report.generatedAt, NOW);
    assert.equal(bundle.report.totals.attempts, 2);
    assert.equal(bundle.report.totals.verifiedOutcomes, 1);
    assert.equal(bundle.report.totals.rejectedOutcomes, 1);
    assert.equal(bundle.result.attemptInputs.length, 2);
    assert.equal(bundle.result.completionInputs.length, 2);
    observed.delivered.summary = bundle.result.summary;
    return { summary: bundle.result.summary, reportTotals: bundle.report.totals, reportSchema: bundle.report.schema };
  });

  evaluate('delivered', 'delivery is verified only when persisted lifecycle delivery, event, binding, candidate and checks agree', () => {
    const bundle = buildScorecardFromSqlite(clean.dbPath, RUN_DELIVERED, BASE_OPTIONS);
    const delivery = bundle.result.delivery;
    assert.equal(delivery.verified, true);
    assert.equal(delivery.state, 'verified');
    assert.deepEqual(delivery.reasons, []);
    assert.equal(delivery.corroboratedByIntegrationState, true);
    assert.equal(delivery.candidateId, CAND_DELIVERED);
    assert.equal(delivery.integratedSha, SHA_I);
    assert.deepEqual(delivery.requiredChecks, ['feature-tests']);
    assert.deepEqual(delivery.checks, [{ name: 'feature-tests', passed: true }]);
    observed.delivered.delivery = { state: delivery.state, verified: delivery.verified, reasons: delivery.reasons, corroboratedByIntegrationState: delivery.corroboratedByIntegrationState };
    return observed.delivered.delivery;
  });

  evaluate('delivered', 'rebuild is byte-identical (deterministic) and all returned objects are deeply frozen', () => {
    const first = buildScorecardFromSqlite(clean.dbPath, RUN_DELIVERED, BASE_OPTIONS);
    const second = buildScorecardFromSqlite(clean.dbPath, RUN_DELIVERED, BASE_OPTIONS);
    assert.deepEqual(second, first);
    assert.equal(JSON.stringify(second), JSON.stringify(first));
    assert.equal(Object.isFrozen(first), true);
    assert.equal(Object.isFrozen(first.result), true);
    assert.equal(Object.isFrozen(first.result.attempts[0]), true);
    assert.equal(Object.isFrozen(first.report), true);
    assert.equal(Object.isFrozen(first.provenance), true);
    return { deterministic: true, deepFrozen: true, serializedSha256: sha256(JSON.stringify(first)) };
  });
});

// ---------------------------------------------------------------------------
// 5. Failed/conflict and inconsistent delivery
// ---------------------------------------------------------------------------

test('failed/conflict and inconsistent delivery stay separate from independent acceptance', () => {
  const failedBundle = buildScorecardFromSqlite(clean.dbPath, RUN_FAILED, BASE_OPTIONS);

  evaluate('failed', 'conflict + failed validation reports state failed with reasons; the reviewed attempt stays verified', () => {
    const delivery = failedBundle.result.delivery;
    assert.equal(delivery.verified, false);
    assert.equal(delivery.state, 'failed');
    assert.equal(delivery.runStatus, 'ready_for_integration');
    assert.equal(delivery.candidateId, CAND_FAILED);
    assert.ok(delivery.reasons.includes('combined_check_failed'));
    assert.ok(delivery.reasons.includes('integration_validation_combined_checks'));
    assert.equal(delivery.corroboratedByIntegrationState, true);
    assert.equal(failedBundle.result.attempts[0].state, 'verified');
    assert.equal(failedBundle.result.summary.verified, 1);
    assert.equal(failedBundle.report.totals.verifiedOutcomes, 1);
    observed.failed.delivery = { state: delivery.state, verified: delivery.verified, reasons: delivery.reasons };
    observed.failed.attemptState = failedBundle.result.attempts[0].state;
    return { deliveryState: delivery.state, verified: delivery.verified, reasons: delivery.reasons, attemptState: failedBundle.result.attempts[0].state };
  });

  evaluate('inconsistent', 'tampered persisted candidate integratedSha → state inconsistent + integration_integrated_sha_mismatch, attempt still verified', () => {
    const tampered = copyCleanDb();
    mutateSetting(tampered.dbPath, SCORECARD_SQLITE_INTEGRATION_SETTINGS_KEY, (state) => {
      state.queue.queues['queue-w421-delivered'].candidates[CAND_DELIVERED].integrated.integratedSha = SHA_TAMPER;
      return state;
    });
    const bundle = buildScorecardFromSqlite(tampered.dbPath, RUN_DELIVERED, BASE_OPTIONS);
    assert.equal(bundle.result.delivery.verified, false);
    assert.equal(bundle.result.delivery.state, 'inconsistent');
    assert.ok(bundle.result.delivery.reasons.includes('integration_integrated_sha_mismatch'), JSON.stringify(bundle.result.delivery.reasons));
    assert.equal(bundle.result.attempts[1].state, 'verified');
    observed.inconsistent.tamperedCandidateSha = { state: bundle.result.delivery.state, verified: bundle.result.delivery.verified, reasons: bundle.result.delivery.reasons };
    return observed.inconsistent.tamperedCandidateSha;
  });

  evaluate('inconsistent', 'tampered persisted candidate status queued → state inconsistent + integration_candidate_not_integrated, attempt still verified', () => {
    const tampered = copyCleanDb();
    mutateSetting(tampered.dbPath, SCORECARD_SQLITE_INTEGRATION_SETTINGS_KEY, (state) => {
      state.queue.queues['queue-w421-delivered'].candidates[CAND_DELIVERED].status = 'queued';
      return state;
    });
    const bundle = buildScorecardFromSqlite(tampered.dbPath, RUN_DELIVERED, BASE_OPTIONS);
    assert.equal(bundle.result.delivery.verified, false);
    assert.equal(bundle.result.delivery.state, 'inconsistent');
    assert.ok(bundle.result.delivery.reasons.includes('integration_candidate_not_integrated'));
    assert.equal(bundle.result.attempts[1].state, 'verified');
    observed.inconsistent.candidateQueued = { state: bundle.result.delivery.state, reasons: bundle.result.delivery.reasons };
    return observed.inconsistent.candidateQueued;
  });
});

// ---------------------------------------------------------------------------
// 6. Missing provider/model and missing review
// ---------------------------------------------------------------------------

test('missing independent review stays pending and missing provider/model stays unrecordable, never fabricated', () => {
  evaluate('pending', 'worker outcome without a review receipt → state pending, outcome null, review_outcome_missing, no completion', () => {
    const bundle = buildScorecardFromSqlite(clean.dbPath, RUN_PENDING, BASE_OPTIONS);
    const attempt = bundle.result.attempts[0];
    assert.equal(bundle.result.attempts.length, 1);
    assert.equal(attempt.state, 'pending');
    assert.equal(attempt.outcome, null);
    assert.ok(attempt.blockers.includes('review_outcome_missing'), JSON.stringify(attempt.blockers));
    assert.equal(bundle.result.completionInputs.length, 0);
    assert.equal(bundle.result.summary.pending, 1);
    assert.equal(bundle.result.summary.verified, 0);
    assert.equal(bundle.report.totals.verifiedOutcomes, 0);
    assert.equal(attempt.cost.costBasis, 'unpriced');
    assert.equal(attempt.cost.costMinor, null);
    observed.pending = { state: attempt.state, outcomeNull: attempt.outcome === null, blockers: attempt.blockers, summary: bundle.result.summary };
    return { state: attempt.state, blockers: attempt.blockers, completionInputs: 0, verifiedOutcomes: 0 };
  });

  evaluate('unrecordable', 'null provider/model on the worker receipt → state unrecordable with both blockers and no ledger attempt', () => {
    const bundle = buildScorecardFromSqlite(clean.dbPath, RUN_UNRECORDABLE, BASE_OPTIONS);
    const attempt = bundle.result.attempts[0];
    assert.equal(attempt.state, 'unrecordable');
    assert.equal(attempt.recordable, false);
    assert.equal(attempt.provider, null);
    assert.equal(attempt.modelVersion, null);
    assert.ok(attempt.blockers.includes('provider_missing'), JSON.stringify(attempt.blockers));
    assert.ok(attempt.blockers.includes('model_version_missing'), JSON.stringify(attempt.blockers));
    assert.equal(bundle.result.attemptInputs.length, 0);
    assert.equal(bundle.result.completionInputs.length, 0);
    assert.equal(bundle.result.summary.unrecordableAttempts, 1);
    assert.equal(bundle.result.summary.recordableAttempts, 0);
    assert.equal(bundle.report.totals.attempts, 0);
    assert.equal(bundle.report.groups.length, 0);
    observed.unrecordable = { state: attempt.state, recordable: attempt.recordable, provider: attempt.provider, modelVersion: attempt.modelVersion, blockers: attempt.blockers };
    return observed.unrecordable;
  });
});

// ---------------------------------------------------------------------------
// 7. Cost: absent is null/unpriced; explicit receipts flow; mismatch stays null
// ---------------------------------------------------------------------------

test('cost: absent stays unpriced/null, explicit measured receipts flow into totals, mismatch stays unpriced/null', () => {
  evaluate('cost', 'no receipts → both attempts cost status missing, costBasis unpriced, costMinor null, report totals null and costComplete false', () => {
    const bundle = buildScorecardFromSqlite(clean.dbPath, RUN_DELIVERED, BASE_OPTIONS);
    assert.equal(bundle.provenance.costReceipts.source, 'absent');
    assert.equal(bundle.provenance.costReceipts.count, 0);
    assert.deepEqual(bundle.result.attempts.map((attempt) => ({
      status: attempt.cost.status, basis: attempt.cost.costBasis, minor: attempt.cost.costMinor,
    })), [
      { status: 'missing', basis: 'unpriced', minor: null },
      { status: 'missing', basis: 'unpriced', minor: null },
    ]);
    assert.equal(bundle.result.summary.unpricedAttempts, 2);
    const seriesCost = bundle.report.groups[0].series[0].cost;
    assert.equal(seriesCost.totalCostMinor, null);
    assert.equal(seriesCost.costComplete, false);
    assert.ok(bundle.report.groups[0].series[0].flags.includes('unpriced_not_free'));
    observed.cost.absent = { totalCostMinor: seriesCost.totalCostMinor, costComplete: seriesCost.costComplete, unpricedAttempts: bundle.result.summary.unpricedAttempts, flag: 'unpriced_not_free' };
    return observed.cost.absent;
  });

  evaluate('cost', 'explicit measured 40+60 receipts → total 100, per verified outcome 100, failed attempt cost 40, costComplete true', () => {
    const receipts = [
      {
        id: 'cost-w421-a1', taskId: 'task-impl', attempt: 1, provider: 'fixture-provider', model: 'fixture-coder-v1',
        costBasis: 'measured', costMinor: 40, note: 'W421_COST_NOTE_SENTINEL', token: COST_SECRET_MARKER,
      },
      {
        id: 'cost-w421-a2', taskId: 'task-impl', attempt: 2, provider: 'fixture-provider', model: 'fixture-coder-v1',
        costBasis: 'measured', costMinor: 60,
      },
    ];
    const bundle = buildScorecardFromSqlite(clean.dbPath, RUN_DELIVERED, { ...BASE_OPTIONS, costReceipts: receipts });
    assert.equal(bundle.provenance.costReceipts.source, 'caller_supplied');
    assert.equal(bundle.provenance.costReceipts.count, 2);
    assert.equal(bundle.result.attempts[0].cost.costBasis, 'measured');
    assert.equal(bundle.result.attempts[0].cost.costMinor, 40);
    assert.equal(bundle.result.attempts[0].cost.receiptId, 'cost-w421-a1');
    assert.equal(bundle.result.attempts[1].cost.costMinor, 60);
    assert.equal(bundle.result.summary.unpricedAttempts, 0);
    assert.equal(bundle.result.summary.costReceiptFailures, 0);
    const seriesCost = bundle.report.groups[0].series[0].cost;
    assert.equal(seriesCost.totalCostMinor, 100);
    assert.equal(seriesCost.costPerVerifiedOutcomeMinor, 100);
    assert.equal(seriesCost.failedAttemptCostMinor, 40);
    assert.equal(seriesCost.costComplete, true);
    assert.equal(bundle.report.groups[0].series[0].flags.includes('unpriced_not_free'), false);
    const text = JSON.stringify(bundle);
    assert.equal(text.includes('W421_COST_NOTE_SENTINEL'), false);
    assert.equal(text.includes(COST_SECRET_MARKER), false);
    observed.cost.explicit = { totalCostMinor: seriesCost.totalCostMinor, costPerVerifiedOutcomeMinor: seriesCost.costPerVerifiedOutcomeMinor, failedAttemptCostMinor: seriesCost.failedAttemptCostMinor, costComplete: seriesCost.costComplete, unpricedNotFreeFlag: false };
    return observed.cost.explicit;
  });

  evaluate('cost', 'object-keyed receipts link by adapter attemptId and still measure 40+60', () => {
    const key = (attempt) => `lcscore:${RUN_DELIVERED}:p1:task-impl:a${attempt}`;
    const bundle = buildScorecardFromSqlite(clean.dbPath, RUN_DELIVERED, {
      ...BASE_OPTIONS,
      costReceipts: {
        [key(1)]: { id: 'cost-w421-obj-1', provider: 'fixture-provider', model: 'fixture-coder-v1', costBasis: 'measured', costMinor: 40 },
        [key(2)]: { id: 'cost-w421-obj-2', provider: 'fixture-provider', model: 'fixture-coder-v1', costBasis: 'measured', costMinor: 60 },
      },
    });
    assert.equal(bundle.provenance.costReceipts.source, 'caller_supplied');
    assert.equal(bundle.result.attempts[0].cost.costMinor, 40);
    assert.equal(bundle.result.attempts[1].cost.costMinor, 60);
    assert.equal(bundle.report.groups[0].series[0].cost.totalCostMinor, 100);
    return { totalCostMinor: 100, linkedByAttemptId: true };
  });

  evaluate('cost', 'provider metadata mismatch → metadata_mismatch, unpriced, costMinor null, receipts failure counted, totals incomplete', () => {
    const bundle = buildScorecardFromSqlite(clean.dbPath, RUN_DELIVERED, {
      ...BASE_OPTIONS,
      costReceipts: [{
        id: 'cost-w421-mismatch', taskId: 'task-impl', attempt: 1, provider: 'another-provider',
        model: 'fixture-coder-v1', costBasis: 'measured', costMinor: 10,
      }],
    });
    const cost = bundle.result.attempts[0].cost;
    assert.equal(cost.costBasis, 'unpriced');
    assert.equal(cost.costMinor, null);
    assert.equal(cost.status, 'metadata_mismatch');
    assert.equal(cost.reason, 'cost_receipt_provider_mismatch');
    assert.equal(bundle.result.summary.costReceiptFailures, 1);
    assert.ok(bundle.report.groups[0].series[0].flags.includes('unpriced_not_free'));
    observed.cost.mismatch = { status: cost.status, reason: cost.reason, costBasis: cost.costBasis, costMinor: cost.costMinor, costReceiptFailures: 1 };
    return observed.cost.mismatch;
  });
});

// ---------------------------------------------------------------------------
// 8. Bad labels / policy / now
// ---------------------------------------------------------------------------

test('bad labels, policy and now fail closed with typed errors; labels are never guessed', () => {
  const sources = readSourcesFromPath(clean.dbPath, RUN_DELIVERED);

  evaluate('labels', 'missing labels / policy / now and unknown fields fail with ScorecardSqliteAdapterError codes at every entry point', () => {
    const codes = {};
    codes.mapNoOptions = assertErrorCode(() => mapScorecardSqliteInput(sources, {}), 'scorecard_sqlite/missing_labels', ScorecardSqliteAdapterError).code;
    codes.mapMissingPolicy = assertErrorCode(() => mapScorecardSqliteInput(sources, { labels: LABELS, now: NOW }), 'scorecard_sqlite/missing_policy', ScorecardSqliteAdapterError).code;
    codes.mapMissingNow = assertErrorCode(() => mapScorecardSqliteInput(sources, { labels: LABELS, policy: POLICY }), 'scorecard_sqlite/missing_now', ScorecardSqliteAdapterError).code;
    codes.mapUnknownOption = assertErrorCode(() => mapScorecardSqliteInput(sources, { ...BASE_OPTIONS, extra: true }), 'scorecard_sqlite/invalid_options', ScorecardSqliteAdapterError).code;
    codes.mapBadSources = assertErrorCode(() => mapScorecardSqliteInput({ schema: 'other' }, BASE_OPTIONS), 'scorecard_sqlite/invalid_sources', ScorecardSqliteAdapterError).code;
    codes.buildMissingLabels = assertErrorCode(() => buildScorecardSqliteBundle(sources, { policy: POLICY, now: NOW }), 'scorecard_sqlite/missing_labels', ScorecardSqliteAdapterError).code;
    codes.sqliteMissingLabels = assertErrorCode(() => buildScorecardFromSqlite(clean.dbPath, RUN_DELIVERED, { policy: POLICY, now: NOW }), 'scorecard_sqlite/missing_labels', ScorecardSqliteAdapterError).code;
    codes.sqliteMissingPolicy = assertErrorCode(() => buildScorecardFromSqlite(clean.dbPath, RUN_DELIVERED, { labels: LABELS, now: NOW }), 'scorecard_sqlite/missing_policy', ScorecardSqliteAdapterError).code;
    codes.sqliteMissingNow = assertErrorCode(() => buildScorecardFromSqlite(clean.dbPath, RUN_DELIVERED, { labels: LABELS, policy: POLICY }), 'scorecard_sqlite/missing_now', ScorecardSqliteAdapterError).code;
    codes.sqliteUnknownOption = assertErrorCode(() => buildScorecardFromSqlite(clean.dbPath, RUN_DELIVERED, { ...BASE_OPTIONS, unknown: true }), 'scorecard_sqlite/invalid_options', ScorecardSqliteAdapterError).code;
    assert.equal(Object.keys(codes).length, 10);
    return { codes };
  });

  evaluate('labels', 'unknown label fields and non-object labels are refused by the outcome adapter (invalid-labels)', () => {
    const unknownField = assertErrorCode(
      () => buildScorecardFromSqlite(clean.dbPath, RUN_DELIVERED, { ...BASE_OPTIONS, labels: { ...LABELS, unexpected: 'x' } }),
      'scorecardOutcome/invalid-labels', LifecycleScorecardAdapterError,
    );
    const notObject = assertErrorCode(
      () => buildScorecardFromSqlite(clean.dbPath, RUN_DELIVERED, { ...BASE_OPTIONS, labels: 'not-an-object' }),
      'scorecardOutcome/invalid-labels', LifecycleScorecardAdapterError,
    );
    return { unknownField: unknownField.code, notObject: notObject.code };
  });

  evaluate('labels', 'non-allowlisted sensitivity (internal) and missing per-task labels produce blockers and zero recordable attempts', () => {
    const refused = buildScorecardFromSqlite(clean.dbPath, RUN_DELIVERED, {
      ...BASE_OPTIONS, labels: { ...LABELS, sensitivity: 'internal' },
    });
    assert.equal(refused.result.summary.acceptanceCount, 0);
    assert.equal(refused.result.summary.recordableAttempts, 0);
    assert.ok(refused.result.attempts[0].blockers.includes('label_sensitivity_not_allowed'));
    const missing = buildScorecardFromSqlite(clean.dbPath, RUN_DELIVERED, {
      ...BASE_OPTIONS, labels: { sensitivity: 'synthetic' },
    });
    assert.equal(missing.result.summary.acceptanceCount, 0);
    assert.equal(missing.result.summary.recordableAttempts, 0);
    assert.ok(missing.result.attempts[0].blockers.includes('label_task_type_missing'));
    assert.ok(missing.result.attempts[0].blockers.includes('label_policy_arm_missing'));
    return {
      sensitivityInternalBlockers: refused.result.attempts[0].blockers,
      missingLabelsBlockers: missing.result.attempts[0].blockers,
      acceptanceCount: 0, recordableAttempts: 0,
    };
  });

  evaluate('policy', 'invalid policy values/unknown fields fail with AdaptiveRoutingScorecardError invalid-policy', () => {
    const zero = assertErrorCode(
      () => buildScorecardFromSqlite(clean.dbPath, RUN_DELIVERED, { ...BASE_OPTIONS, policy: { minSamples: 0 } }),
      'adaptiveRouting/invalid-policy', AdaptiveRoutingScorecardError,
    );
    const unknown = assertErrorCode(
      () => buildScorecardFromSqlite(clean.dbPath, RUN_DELIVERED, { ...BASE_OPTIONS, policy: { noSuchPolicyField: true } }),
      'adaptiveRouting/invalid-policy', AdaptiveRoutingScorecardError,
    );
    return { minSamplesZero: zero.code, unknownField: unknown.code };
  });

  evaluate('now', 'an unparseable clock and a clock before dispatch fail with AdaptiveRoutingScorecardError invalid-time / future-timestamp', () => {
    const invalid = assertErrorCode(
      () => buildScorecardFromSqlite(clean.dbPath, RUN_DELIVERED, { ...BASE_OPTIONS, now: 'definitely-not-a-clock' }),
      'adaptiveRouting/invalid-time', AdaptiveRoutingScorecardError,
    );
    const early = assertErrorCode(
      () => buildScorecardFromSqlite(clean.dbPath, RUN_DELIVERED, { ...BASE_OPTIONS, now: T(1) }),
      'adaptiveRouting/future-timestamp', AdaptiveRoutingScorecardError,
    );
    return { invalidClock: invalid.code, clockBeforeDispatch: early.code, injectedNow: NOW };
  });
});

// ---------------------------------------------------------------------------
// 9. Tamper / missing-row handling
// ---------------------------------------------------------------------------

test('tamper and missing-row handling: fail closed with precise codes, or inconsistent rather than verified', () => {
  evaluate('tamper', 'missing lifecycle run row → scorecard_sqlite/run_not_found', () => {
    const error = assertErrorCode(
      () => buildScorecardFromSqlite(clean.dbPath, 'lr_w421_does_not_exist', BASE_OPTIONS),
      'scorecard_sqlite/run_not_found', ScorecardSqliteAdapterError,
    );
    return { code: error.code };
  });

  evaluate('tamper', 'invalid lifecycle JSON, runId mismatch and wrong schema each fail closed with typed codes', () => {
    const invalidJson = copyCleanDb();
    setRawSetting(invalidJson.dbPath, SCORECARD_SQLITE_LIFECYCLE_KEY_PREFIX + RUN_DELIVERED, '{not-json');
    const invalid = assertErrorCode(() => buildScorecardFromSqlite(invalidJson.dbPath, RUN_DELIVERED, BASE_OPTIONS), 'scorecard_sqlite/invalid_lifecycle_json', ScorecardSqliteAdapterError);

    const mismatch = copyCleanDb();
    mutateSetting(mismatch.dbPath, SCORECARD_SQLITE_LIFECYCLE_KEY_PREFIX + RUN_DELIVERED, (doc) => ({ ...doc, runId: 'lr_w421_other_identity' }));
    const wrongRun = assertErrorCode(() => buildScorecardFromSqlite(mismatch.dbPath, RUN_DELIVERED, BASE_OPTIONS), 'scorecard_sqlite/lifecycle_run_mismatch', ScorecardSqliteAdapterError);

    const badSchema = copyCleanDb();
    mutateSetting(badSchema.dbPath, SCORECARD_SQLITE_LIFECYCLE_KEY_PREFIX + RUN_DELIVERED, (doc) => ({ ...doc, schema: 'shall.someOther.v9' }));
    const wrongSchema = assertErrorCode(() => buildScorecardFromSqlite(badSchema.dbPath, RUN_DELIVERED, BASE_OPTIONS), 'scorecard_sqlite/invalid_lifecycle_doc', ScorecardSqliteAdapterError);

    return { invalidJson: invalid.code, runIdMismatch: wrongRun.code, wrongSchema: wrongSchema.code };
  });

  evaluate('tamper', 'invalid integration JSON fails closed; missing integration row yields doc-only verification with an explicit note', () => {
    const invalidJson = copyCleanDb();
    setRawSetting(invalidJson.dbPath, SCORECARD_SQLITE_INTEGRATION_SETTINGS_KEY, '{not-json');
    const invalid = assertErrorCode(() => buildScorecardFromSqlite(invalidJson.dbPath, RUN_DELIVERED, BASE_OPTIONS), 'scorecard_sqlite/invalid_integration_json', ScorecardSqliteAdapterError);

    const missing = copyCleanDb();
    deleteSetting(missing.dbPath, SCORECARD_SQLITE_INTEGRATION_SETTINGS_KEY);
    const bundle = buildScorecardFromSqlite(missing.dbPath, RUN_DELIVERED, BASE_OPTIONS);
    assert.equal(bundle.provenance.integration.found, false);
    assert.equal(bundle.provenance.integration.sha256, null);
    assert.equal(bundle.provenance.integration.bytes, 0);
    assert.equal(bundle.result.delivery.verified, true);
    assert.equal(bundle.result.delivery.corroboratedByIntegrationState, false);
    assert.ok(bundle.result.notes.some((note) => note.startsWith('integration_state_not_supplied:')));
    observed.tamper.missingIntegrationRow = { found: false, deliveryState: bundle.result.delivery.state, corroboratedByIntegrationState: false, notePrefix: 'integration_state_not_supplied:' };
    return { invalidJson: invalid.code, ...observed.tamper.missingIntegrationRow };
  });

  evaluate('tamper', 'tampered delivery verifiedRefSha → inconsistent + verified_ref_sha_mismatch (never verified)', () => {
    const tampered = copyCleanDb();
    mutateSetting(tampered.dbPath, SCORECARD_SQLITE_LIFECYCLE_KEY_PREFIX + RUN_DELIVERED, (doc) => {
      doc.delivery.verifiedRefSha = SHA_TAMPER;
      return doc;
    });
    const bundle = buildScorecardFromSqlite(tampered.dbPath, RUN_DELIVERED, BASE_OPTIONS);
    assert.equal(bundle.result.delivery.verified, false);
    assert.equal(bundle.result.delivery.state, 'inconsistent');
    assert.ok(bundle.result.delivery.reasons.includes('verified_ref_sha_mismatch'), JSON.stringify(bundle.result.delivery.reasons));
    observed.tamper.deliveryVerifiedRefSha = { state: bundle.result.delivery.state, reasons: bundle.result.delivery.reasons };
    return observed.tamper.deliveryVerifiedRefSha;
  });

  evaluate('tamper', 'missing integration binding or missing candidate → inconsistent with the precise missing reason', () => {
    const missingBinding = copyCleanDb();
    mutateSetting(missingBinding.dbPath, SCORECARD_SQLITE_INTEGRATION_SETTINGS_KEY, (state) => {
      delete state.bindings[RUN_DELIVERED];
      return state;
    });
    const noBinding = buildScorecardFromSqlite(missingBinding.dbPath, RUN_DELIVERED, BASE_OPTIONS);
    assert.equal(noBinding.result.delivery.verified, false);
    assert.equal(noBinding.result.delivery.state, 'inconsistent');
    assert.ok(noBinding.result.delivery.reasons.includes('integration_binding_missing'), JSON.stringify(noBinding.result.delivery.reasons));

    const missingCandidate = copyCleanDb();
    mutateSetting(missingCandidate.dbPath, SCORECARD_SQLITE_INTEGRATION_SETTINGS_KEY, (state) => {
      delete state.queue.queues['queue-w421-delivered'].candidates[CAND_DELIVERED];
      return state;
    });
    const noCandidate = buildScorecardFromSqlite(missingCandidate.dbPath, RUN_DELIVERED, BASE_OPTIONS);
    assert.equal(noCandidate.result.delivery.verified, false);
    assert.equal(noCandidate.result.delivery.state, 'inconsistent');
    assert.ok(noCandidate.result.delivery.reasons.includes('integration_candidate_missing'), JSON.stringify(noCandidate.result.delivery.reasons));

    observed.tamper.missingBinding = { state: noBinding.result.delivery.state, reasons: noBinding.result.delivery.reasons };
    observed.tamper.missingCandidate = { state: noCandidate.result.delivery.state, reasons: noCandidate.result.delivery.reasons };
    return { missingBinding: observed.tamper.missingBinding, missingCandidate: observed.tamper.missingCandidate };
  });

  evaluate('tamper', 'the same candidate appearing in two queues is kept visible by sanitization and reported as integration_candidate_ambiguous', () => {
    const tampered = copyCleanDb();
    mutateSetting(tampered.dbPath, SCORECARD_SQLITE_INTEGRATION_SETTINGS_KEY, (state) => {
      const candidate = state.queue.queues['queue-w421-delivered'].candidates[CAND_DELIVERED];
      state.queue.queues['queue-w421-duplicate'] = {
        key: 'queue-w421-duplicate',
        target: { repository: REPO, targetBranch: 'main' },
        candidates: { [CAND_DELIVERED]: JSON.parse(JSON.stringify(candidate)) },
      };
      return state;
    });
    const sources = readSourcesFromPath(tampered.dbPath, RUN_DELIVERED);
    assert.deepEqual(Object.keys(sources.integrationState.queue.queues), ['queue-w421-delivered', 'queue-w421-duplicate']);
    const bundle = buildScorecardFromSqlite(tampered.dbPath, RUN_DELIVERED, BASE_OPTIONS);
    assert.equal(bundle.result.delivery.verified, false);
    assert.equal(bundle.result.delivery.state, 'inconsistent');
    assert.ok(bundle.result.delivery.reasons.includes('integration_candidate_ambiguous'), JSON.stringify(bundle.result.delivery.reasons));
    observed.tamper.ambiguousCandidate = { state: bundle.result.delivery.state, reasons: bundle.result.delivery.reasons, queuesKept: 2 };
    return observed.tamper.ambiguousCandidate;
  });
});

// ---------------------------------------------------------------------------
// 10. Finding probes (observed issues; validation records, does not edit source)
// ---------------------------------------------------------------------------

test('finding probes: caller objects frozen in place; redacted runId loses binding lookup; non-string integration row treated as absent', () => {
  evaluate('probe F1', 'mapScorecardSqliteInput / buildScorecardFromSqlite freeze caller-owned labels and policy objects in place', () => {
    const labels = { taskType: 'coding', difficultyBucket: 'standard', sensitivity: 'synthetic', policyArm: 'candidate' };
    const policy = { minSamples: 1 };
    assert.equal(Object.isFrozen(labels), false);
    assert.equal(Object.isFrozen(policy), false);
    const bundle = buildScorecardFromSqlite(clean.dbPath, RUN_DELIVERED, { labels, policy, now: NOW });
    assert.equal(bundle.result.summary.verified, 1);
    assert.equal(Object.isFrozen(labels), true, 'caller labels object was frozen by the adapter');
    assert.equal(Object.isFrozen(policy), true, 'caller policy object was frozen by the adapter');
    let mutateThrows = false;
    try { labels.extra = 'x'; } catch { mutateThrows = true; }
    assert.equal(mutateThrows, true);
    observed.probes.callerObjectsFrozen = { labelsFrozenAfterCall: true, policyFrozenAfterCall: true, mutationAfterCallThrows: true };
    return observed.probes.callerObjectsFrozen;
  });

  evaluate('probe F2', 'a runId changed by redaction is hashed, so the persisted raw-key binding is no longer found → inconsistent/integration_binding_missing (fail-closed)', () => {
    const redactedRunId = 'lr_w421-secret=abcd1234';
    assert.ok(redactedRunId.length <= 160);
    const tampered = copyCleanDb();
    // Move the delivered run doc to the redaction-changing runId key and re-key the raw binding.
    const db = new DatabaseSync(tampered.dbPath);
    try {
      const row = db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(SCORECARD_SQLITE_LIFECYCLE_KEY_PREFIX + RUN_DELIVERED);
      const doc = JSON.parse(row.value_json);
      doc.runId = redactedRunId;
      db.prepare('UPDATE workforce_settings SET key = ?, value_json = ? WHERE key = ?')
        .run(SCORECARD_SQLITE_LIFECYCLE_KEY_PREFIX + redactedRunId, JSON.stringify(doc), SCORECARD_SQLITE_LIFECYCLE_KEY_PREFIX + RUN_DELIVERED);
      const stateRow = db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(SCORECARD_SQLITE_INTEGRATION_SETTINGS_KEY);
      const state = JSON.parse(stateRow.value_json);
      const rawBinding = state.bindings[RUN_DELIVERED];
      delete state.bindings[RUN_DELIVERED];
      state.bindings[redactedRunId] = { ...rawBinding, runId: redactedRunId };
      db.prepare('UPDATE workforce_settings SET value_json = ? WHERE key = ?').run(JSON.stringify(state), SCORECARD_SQLITE_INTEGRATION_SETTINGS_KEY);
    } finally {
      db.close();
    }
    const sources = readSourcesFromPath(tampered.dbPath, redactedRunId);
    assert.match(sources.lifecycleDoc.runId, /^sha256:[0-9a-f]{64}$/);
    assert.equal(sources.runId, sources.lifecycleDoc.runId);
    assert.equal(sources.provenance.integration.bindingFound, false, 'the raw binding exists under the raw runId but not under its hash');
    const bundle = buildScorecardFromSqlite(tampered.dbPath, redactedRunId, BASE_OPTIONS);
    assert.equal(bundle.result.delivery.verified, false);
    assert.equal(bundle.result.delivery.state, 'inconsistent');
    assert.ok(bundle.result.delivery.reasons.includes('integration_binding_missing'), JSON.stringify(bundle.result.delivery.reasons));
    observed.probes.redactedRunIdBindingLoss = {
      runIdLength: redactedRunId.length,
      redactionChangesRunId: true,
      sanitizedRunIdIsSha256: true,
      provenanceBindingFound: false,
      deliveryState: bundle.result.delivery.state,
      reasons: bundle.result.delivery.reasons,
    };
    return observed.probes.redactedRunIdBindingLoss;
  });

  evaluate('probe F3', 'a present integration state row with a non-string (BLOB) value_json is treated exactly like an absent row (doc-only verification) instead of invalid_integration_json', () => {
    const tampered = copyCleanDb();
    setRawSetting(tampered.dbPath, SCORECARD_SQLITE_INTEGRATION_SETTINGS_KEY, new Uint8Array([0x7b, 0x7d]));
    const sources = readSourcesFromPath(tampered.dbPath, RUN_DELIVERED);
    assert.equal(sources.provenance.integration.found, false);
    assert.equal(sources.integrationState, null);
    const bundle = buildScorecardFromSqlite(tampered.dbPath, RUN_DELIVERED, BASE_OPTIONS);
    assert.equal(bundle.result.delivery.verified, true);
    assert.equal(bundle.result.delivery.corroboratedByIntegrationState, false);
    assert.ok(bundle.result.notes.some((note) => note.startsWith('integration_state_not_supplied:')));
    observed.probes.nonStringIntegrationRow = {
      rowPresent: true,
      provenanceFound: false,
      deliveryState: bundle.result.delivery.state,
      deliveryVerified: bundle.result.delivery.verified,
      corroboratedByIntegrationState: false,
      notePrefix: 'integration_state_not_supplied:',
    };
    return observed.probes.nonStringIntegrationRow;
  });
});

// ---------------------------------------------------------------------------
// Evidence summary (written only when SHALL_W421_SCORECARD_SQLITE_VALIDATION_EVIDENCE
// is set). Validation only — no self-certification.
// ---------------------------------------------------------------------------

test('validation evidence summary: every recorded evaluation passed (validation evidence only)', () => {
  const failed = evaluations.filter((item) => !item.ok);
  const environment = {
    node: process.version, platform: process.platform, arch: process.arch,
  };
  const findings = [
    {
      id: 'F1',
      severity: 'low',
      status: 'open',
      title: 'mapScorecardSqliteInput / buildScorecardSqliteBundle / buildScorecardFromSqlite freeze the caller-owned labels and policy objects in place',
      observed: 'Fresh labels and policy objects are mutable before the call and Object.isFrozen(...) === true after it; later property assignment throws in strict mode. The frozen bundle embeds these caller objects by reference.',
      impact: 'No persisted/user data is changed and values are preserved, but the sqlite-adapter handoff says caller labels/policy are "not mutated by this layer"; a caller that reuses or augments its label object after the call sees a surprising TypeError. No security or read-only-byte impact.',
      recommendation: 'Clone labels/policy (structuredClone / JSON round-trip for label fields) before deep-freezing the returned wrapper, or correct the doc wording to say caller objects are adopted and frozen.',
      reproducibleCheck: 'probe F1 evaluation',
    },
    {
      id: 'F2',
      severity: 'low',
      status: 'documented-limit',
      title: 'a runId changed by redaction (e.g. a secret-shaped token) is hashed, so the raw-key integration binding is not found; delivery degrades to inconsistent/integration_binding_missing',
      observed: 'A <=160-char runId containing a secret-shaped value (lr_w421-secret=abcd1234) with a matching lifecycle row, matching raw persisted binding and matching integrated candidate becomes sha256:<hex> after sanitization and still reports provenance.integration.bindingFound=false and delivery state inconsistent (integration_binding_missing). This is fail-closed and already noted in SCORECARD_SQLITE_LIMITATIONS ("a sanitized lookup key that no longer matches raw keys (e.g. a very long runId) fails closed"). Note: the documented "very long runId" example is not reachable — loadScorecardSqliteSources rejects runId > 160 chars with scorecard_sqlite/invalid_run_id; the reachable triggers are redaction-changing runIds (secret-shaped tokens, odd whitespace).',
      impact: 'Secret-shaped run ids can never receive a corroborated delivery verdict even when the persisted records agree. Verification is not weakened (it fails closed), but a legitimate delivered run loses its delivery verification.',
      recommendation: 'Keep the fail-closed behaviour, record it as a known limit and correct the doc example (runId >160 is rejected earlier); a future owner could keep a separate raw lookup key (never returned in the sanitized output) for binding lookup.',
      reproducibleCheck: 'probe F2 evaluation',
    },
    {
      id: 'F3',
      severity: 'low',
      status: 'open',
      title: 'a present integration state row with a non-string (BLOB) value_json is silently classified as "not found" instead of invalid_integration_json',
      observed: 'Replacing only the integration settings row value_json with a BLOB makes provenance.integration.found=false and integrationState=null; the adapter then verifies delivery from the lifecycle doc only (corroboratedByIntegrationState=false, integration_state_not_supplied note). A malformed/typed-corrupt row is therefore indistinguishable from a genuinely absent row. (value_json is NOT NULL, so NULL is impossible in this schema.)',
      impact: 'No false "verified" is produced for a doc that was not already doc-only-verifiable (doc-only verification is an accepted documented mode with the note), but a corrupt integration row bypasses the invalid_integration_json path and loses explicit corruption signal.',
      recommendation: 'If the row exists but value_json is not a string, fail with scorecard_sqlite/invalid_integration_json (or a distinct invalid type code), or document the absent-row equivalence explicitly.',
      reproducibleCheck: 'probe F3 evaluation',
    },
  ];
  const evidence = {
    schema: 'shall.evidence.v1',
    id: 'v71-p107-scorecard-sqlite-validation-2026-12-23',
    kind: 'v71-p107-scorecard-sqlite-validation',
    workstream: 'V7.1 P1-07 — independent validation of the read-only SQLite adaptive-scorecard adapter',
    task: TASK,
    worker: WORKER,
    branch: BRANCH,
    worktree: WORKTREE,
    baseCommit: BASE_COMMIT,
    timeline: { treeId: TREE, tasks: [TASK] },
    asOf: '2026-12-23',
    scope: {
      newFiles: [
        'apps/local-runtime/test/v7-p107-scorecard-sqlite-validation.test.js',
        'docs/implementation/workstreams/v71-p107-scorecard-sqlite-validation.md',
        'reports/evidence/v71-p107-scorecard-sqlite-validation-2026-12-23.json',
      ],
      existingFilesModified: false,
      sourceEdits: false,
      runtimeCodeModified: false,
      validationOnly: true,
      independentVerificationOnly: true,
      selfCertification: false,
      wired: false,
    },
    environment,
    fixture: {
      synthetic: true,
      tempDirPrefix: 'shall-w421-scorecard-validation-',
      migrationsApplied: clean.applied.length,
      migrationFirst: clean.applied[0],
      migrationLast: clean.applied.at(-1),
      lifecycleRunsSeeded: [RUN_DELIVERED, RUN_FAILED, RUN_PENDING, RUN_UNRECORDABLE],
      integrationStateSeeded: true,
      sentinelsChecked: SENTINELS.length,
      secretMarkersAreSynthetic: true,
      now: NOW,
      options: { labels: LABELS, policy: POLICY },
    },
    command: EVIDENCE_PATH
      ? 'SHALL_W421_SCORECARD_SQLITE_VALIDATION_EVIDENCE=reports/evidence/v71-p107-scorecard-sqlite-validation-2026-12-23.json node --test apps/local-runtime/test/v7-p107-scorecard-sqlite-validation.test.js'
      : 'node --test apps/local-runtime/test/v7-p107-scorecard-sqlite-validation.test.js',
    evaluations,
    evaluationSummary: {
      total: evaluations.length,
      passed: evaluations.filter((item) => item.ok).length,
      failed: failed.length,
    },
    observed,
    findings,
    result: {
      ok: failed.length === 0,
      failedEvaluations: failed.map((item) => `${item.group}: ${item.name}`),
      verdict: failed.length === 0 ? 'PASS' : 'FAIL',
      note: 'Independent validation evidence only; NOT a certification, release approval or routing-readiness claim. The adapter remains unwired and no source was edited by this slice.',
    },
    limits: [
      'Independent validation only: no source file, wiring, route, UI, scheduler, migration, package export or provider was changed. The adapter remains imported by no runtime source (asserted by the unwired evaluation).',
      'Synthetic fixtures only: 4 synthetic shall.v7Lifecycle.run.v1 docs + 1 synthetic integration state in a fresh temp SQLite file with the real 68 shall-store migrations; no real owner DB, account, network or credential was used and all temp dirs were removed.',
      'This is record verification of a sanitized projection, not proof that a real review, git ref, artifact or lifecycle digest is valid; reviewer identity comparison is not proof of independence and userAcceptance stays unknown.',
      'Cost receipts exist only as explicit caller input (no scorecard cost receipt table exists after 68 migrations); absent stays unpriced/null and is never zero. No FX, estimation or summing logic was tested because none exists.',
      'Read-only byte-unchanged proof is on a WAL-free (journal_mode=DELETE) temp database; a WAL-mode database would have SQLite-managed -wal/-shm sidecars. A caller-supplied database handle is trusted read-only.',
      'Finding probes record observed issues without editing source: F1 caller label/policy objects are frozen in place; F2 redaction-changed runIds fail closed and lose binding corroboration (already a documented limit, with an inaccurate "very long runId" example); F3 a present integration row with a non-string (BLOB) value_json is treated as absent rather than invalid.',
      'The validation test default run writes nothing to the repository; evidence JSON is written only when SHALL_W421_SCORECARD_SQLITE_VALIDATION_EVIDENCE is set. No self-certification or release-ready claim is made.',
    ],
  };

  if (EVIDENCE_PATH) {
    mkdirSync(dirname(EVIDENCE_PATH), { recursive: true });
    writeFileSync(EVIDENCE_PATH, `${JSON.stringify(evidence, null, 2)}\n`);
  }

  assert.deepEqual(failed.map((item) => `${item.group}: ${item.name} — ${item.error}`), [], 'all recorded evaluations must pass');
  assert.equal(evidence.result.ok, true);
  assert.equal(evidence.result.verdict, 'PASS');
  assert.ok(evaluations.length >= 40, `expected at least 40 recorded evaluations, got ${evaluations.length}`);
  assert.equal(Object.keys(observed).every((key) => Object.keys(observed[key]).length > 0), true);
});
