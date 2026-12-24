import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  RESTORE_DRILL_VERSION,
  RESTORE_DRILL_PLAN_SCHEMA,
  RESTORE_DRILL_REPORT_SCHEMA,
  RESTORE_DRILL_ISSUES as I,
  RESTORE_DRILL_ERROR_CODES as E,
  RESTORE_DRILL_REQUIRED_STEPS,
  RESTORE_DRILL_EXCLUSION_CATEGORIES,
  RESTORE_DRILL_GOAL_APPROVAL_RECONCILIATION_SCHEMA,
  RestoreDrillError,
  canonicalJson,
  createRestoreDrillPlan,
  evaluateRestoreRehearsal,
  createRestoreDrill,
} from '../src/restoreDrill.js';

const T0 = Date.parse('2026-12-23T08:00:00.000Z');
const T1 = T0 + 60_000;
const NOW0 = { now: T0 };
const NOW1 = { now: T1 };

const SOURCE_ID = 'profile-source';
const SOURCE_PATH = '/profiles/source';
const TARGET_ID = 'profile-rehearsal';
const TARGET_PATH = '/profiles/rehearsal-empty';
const MIGRATIONS = ['0001_init', '0002_schedules', '0003_audit'];
const sha = (text) => createHash('sha256').update(text).digest('hex');
const ARCHIVE_SHA = sha('synthetic-encrypted-archive');
const clone = (value) => structuredClone(value);
const row = (id, text) => ({ id, sha256: sha(text), bytes: Buffer.byteLength(text) });
const file = (path, text, mode = 0o600, owner = 'owner', group = 'staff') => ({
  path,
  sha256: sha(text),
  bytes: Buffer.byteLength(text),
  mode,
  owner,
  group,
});

function basePlanInput() {
  return {
    planId: 'drill-r02-1',
    source: { profileId: SOURCE_ID, path: SOURCE_PATH },
    target: { profileId: TARGET_ID, path: TARGET_PATH, isolated: true },
    backup: { id: 'backup-1', archiveSha256: ARCHIVE_SHA },
    expectedSchema: { version: 3, supportedBackupVersions: [2, 3], migrations: [...MIGRATIONS] },
  };
}

function makePlan({ expectedSchema, ...over } = {}) {
  const input = basePlanInput();
  const merged = { ...input, ...over };
  if (expectedSchema !== undefined) merged.expectedSchema = { ...input.expectedSchema, ...expectedSchema };
  return createRestoreDrillPlan(merged, NOW0);
}

function sourceRuntime() {
  return {
    schedules: [
      { id: 'schedule-1', active: true, enabled: true, nextRunAt: '2026-12-24T00:00:00.000Z' },
    ],
    devices: [{ id: 'device-1', active: true, trusted: true, enabled: true }],
    approvals: [
      { id: 'approval-1', active: true, effective: true, effectiveAt: '2026-12-23T09:00:00.000Z', valid: true },
    ],
    inFlightWrites: [{ id: 'write-1', active: true, inFlight: true, replayable: true }],
  };
}

function restoredRuntime() {
  return {
    schedules: [
      {
        id: 'schedule-1',
        active: false,
        pendingReconciliation: true,
        state: 'pending_reconciliation',
        enabled: false,
        nextRunAt: null,
      },
    ],
    devices: [
      {
        id: 'device-1',
        active: false,
        pendingReconciliation: true,
        state: 'pending_reconciliation',
        trusted: false,
        enabled: false,
      },
    ],
    approvals: [
      {
        id: 'approval-1',
        active: false,
        pendingReconciliation: true,
        state: 'pending_reconciliation',
        effective: false,
        effectiveAt: null,
        valid: false,
        requiresReapproval: true,
      },
    ],
    inFlightWrites: [
      {
        id: 'write-1',
        active: false,
        pendingReconciliation: true,
        state: 'pending_reconciliation',
        inFlight: false,
        replayable: false,
      },
    ],
  };
}

function sourceManifest() {
  return {
    profile: { profileId: SOURCE_ID, path: SOURCE_PATH },
    data: {
      tables: [
        { name: 'settings', rows: [row('theme', 'dark'), row('language', 'en')] },
        { name: 'conversations', rows: [row('conv-1', 'hello world'), row('conv-2', 'restore drill')] },
        { name: 'schedules', rows: [row('schedule-1', 'schedule payload')] },
      ],
    },
    schema: { version: 3, migrations: [...MIGRATIONS] },
    files: [
      file('settings/settings.json', '{"theme":"dark"}', 0o600),
      file('notes/runbook.md', 'backup restore rehearsal', 0o640),
      file('attachments/board.bin', 'synthetic binary attachment', 0o600),
    ],
    audit: [
      { id: 'audit-1', sequence: 1, hash: sha('audit-1'), prevHash: null },
      { id: 'audit-2', sequence: 2, hash: sha('audit-2'), prevHash: sha('audit-1') },
      { id: 'audit-3', sequence: 3, hash: sha('audit-3'), prevHash: sha('audit-2') },
    ],
    account: { accountId: 'acct-owner', consentEpoch: 4, revocationEpoch: 7, revoked: ['device-revoked-1'] },
    runtime: sourceRuntime(),
    excluded: {
      externalProjects: ['external/kiorly-synthetic'],
      binaries: ['bin/helper'],
      tokens: ['secrets/login.tokens.json'],
      deviceSecrets: ['secrets/device.key'],
    },
  };
}

function restoredManifest() {
  const manifest = sourceManifest();
  manifest.profile = { profileId: TARGET_ID, path: TARGET_PATH };
  manifest.runtime = restoredRuntime();
  return manifest;
}

function totalBytes(manifest) {
  const rows = manifest.data.tables.reduce(
    (sum, table) => sum + table.rows.reduce((inner, entry) => inner + entry.bytes, 0),
    0,
  );
  return rows + manifest.files.reduce((sum, entry) => sum + entry.bytes, 0);
}

function makeEvidence(plan = makePlan()) {
  const source = sourceManifest();
  return {
    plan,
    goalApprovalReconciliation: {
      schema: RESTORE_DRILL_GOAL_APPROVAL_RECONCILIATION_SCHEMA,
      pendingOwnerReconciliation: false,
      pendingDecisions: 0,
      pendingGoals: [],
    },
    sourceBefore: source,
    sourceAfter: clone(source),
    targetBefore: {
      profile: { profileId: TARGET_ID, path: TARGET_PATH },
      isolated: true,
      files: [],
      data: { tables: [] },
    },
    targetAfter: restoredManifest(),
    backup: {
      id: plan.backup.id,
      archiveSha256: plan.backup.archiveSha256,
      outcome: 'ok',
      excluded: clone(source.excluded),
    },
    restore: {
      attemptId: 'attempt-1',
      outcome: 'completed',
      target: { profileId: TARGET_ID, path: TARGET_PATH },
      steps: RESTORE_DRILL_REQUIRED_STEPS.map((name) => ({ name, outcome: 'ok' })),
      space: { availableBytes: 5_000_000 },
    },
    receipts: {
      recovery: { startedAt: T0 + 1_000, finishedAt: T0 + 5_000 },
      dataLoss: { rows: 0, bytes: 0 },
    },
  };
}

function hasBlocker(report, code) {
  return report.blockers.some((blocker) => blocker.code === code);
}

function assertBlocked(report, ...codes) {
  assert.equal(report.ok, false);
  assert.equal(report.verdict, 'blocked');
  for (const code of codes) {
    assert.ok(hasBlocker(report, code), `expected blocker ${code}; got ${report.blockers.map((b) => b.code).join(', ')}`);
  }
}

function mutateRestored(evidence, fn) {
  fn(evidence.targetAfter);
  return evidence;
}

function mutateSourceBoth(evidence, fn) {
  fn(evidence.sourceBefore);
  evidence.sourceAfter = clone(evidence.sourceBefore);
  return evidence;
}

function step(evidence, name) {
  return evidence.restore.steps.find((entry) => entry.name === name);
}

// ---------------------------------------------------------------------------
// Happy path, determinism, immutability, clock
// ---------------------------------------------------------------------------

test('identical restore into an empty isolated profile passes with complete evidence', () => {
  const plan = makePlan();
  const evidence = makeEvidence(plan);
  const before = clone(evidence);

  const report = evaluateRestoreRehearsal(evidence, NOW1);

  assert.equal(report.schema, RESTORE_DRILL_REPORT_SCHEMA);
  assert.equal(report.version, RESTORE_DRILL_VERSION);
  assert.equal(report.planId, plan.planId);
  assert.equal(report.planDigest, plan.planDigest);
  assert.equal(report.verdict, 'pass');
  assert.equal(report.ok, true);
  assert.deepEqual(report.blockers, []);
  assert.equal(report.checkedAt, T1);
  assert.equal(report.checkedAtIso, new Date(T1).toISOString());

  assert.equal(report.checks.isolation.ok, true);
  assert.equal(report.checks.isolation.isolated, true);
  assert.equal(report.checks.isolation.targetWasEmpty, true);
  assert.equal(report.checks.isolation.originalUnchanged, true);
  assert.equal(report.checks.isolation.promoted, false);
  assert.equal(report.checks.isolation.sourceBeforeDigest, report.checks.isolation.sourceAfterDigest);
  assert.notEqual(report.checks.isolation.sourceBeforeDigest, report.checks.isolation.targetAfterDigest);

  assert.equal(report.checks.backup.ok, true);
  assert.equal(report.checks.backup.verified, true);
  assert.equal(report.checks.restore.ok, true);
  assert.equal(report.checks.restore.outcome, 'completed');
  assert.equal(report.checks.restore.allRequiredStepsOk, true);
  assert.deepEqual(report.checks.restore.missingSteps, []);

  assert.equal(report.checks.space.ok, true);
  assert.equal(report.checks.space.status, 'sufficient');
  assert.equal(report.checks.space.availableBytes, 5_000_000);
  assert.equal(report.checks.space.requiredBytes, totalBytes(evidence.sourceBefore));
  assert.equal(
    report.checks.space.headroomBytes,
    5_000_000 - totalBytes(evidence.sourceBefore),
  );

  assert.equal(report.checks.schema.ok, true);
  assert.equal(report.checks.schema.sourceVersion, 3);
  assert.equal(report.checks.schema.restoredVersion, 3);
  assert.equal(report.checks.schema.downgrade, false);
  assert.deepEqual(report.diff.schema.missingMigrations, []);

  assert.equal(report.checks.data.ok, true);
  assert.equal(report.checks.data.summary.rows.source, 5);
  assert.equal(report.checks.data.summary.rows.restored, 5);
  assert.equal(report.checks.data.summary.rows.missing, 0);
  assert.equal(report.checks.data.summary.rows.unexpected, 0);
  assert.equal(report.checks.data.summary.rows.changed, 0);
  assert.equal(report.checks.data.summary.tables.source, 3);
  assert.equal(report.checks.data.summary.tables.restored, 3);
  assert.deepEqual(report.diff.data.missingRows, []);
  assert.deepEqual(report.diff.data.changedRows, []);

  assert.equal(report.checks.files.ok, true);
  assert.equal(report.checks.files.counts.source, 3);
  assert.equal(report.checks.files.counts.restored, 3);
  assert.equal(report.checks.files.bytes.source, report.checks.files.bytes.restored);
  assert.deepEqual(report.diff.files, { added: [], removed: [], changed: [] });

  assert.equal(report.checks.audit.ok, true);
  assert.equal(report.checks.audit.counts.source, 3);
  assert.equal(report.checks.audit.counts.restored, 3);
  assert.equal(report.checks.audit.firstSequence, 1);
  assert.equal(report.checks.audit.lastSequence, 3);
  assert.equal(report.checks.audit.chainVerified, true);

  assert.equal(report.checks.security.ok, true);
  assert.equal(report.checks.security.accountId, 'acct-owner');
  assert.equal(report.checks.security.consentEpochDelta, 0);
  assert.equal(report.checks.security.revocationEpochDelta, 0);
  assert.deepEqual(report.diff.security.revokedLost, []);

  assert.equal(report.checks.runtime.ok, true);
  assert.equal(report.checks.runtime.allInactive, true);
  assert.deepEqual(report.checks.runtime.violations, []);
  assert.deepEqual(report.checks.runtime.counts.source, {
    schedules: 1, devices: 1, approvals: 1, inFlightWrites: 1,
  });

  assert.equal(report.checks.exclusions.ok, true);
  assert.equal(report.checks.exclusions.backupCovered, true);
  assert.equal(report.checks.exclusions.restoredAny, false);
  assert.deepEqual(report.excluded.externalProjects, ['external/kiorly-synthetic']);
  assert.deepEqual(report.excluded.binaries, ['bin/helper']);
  assert.deepEqual(report.excluded.tokens, ['secrets/login.tokens.json']);
  assert.deepEqual(report.excluded.deviceSecrets, ['secrets/device.key']);

  assert.equal(report.diff.identical, true);
  assert.equal(report.recoveryTime.status, 'measured');
  assert.equal(report.recoveryTime.elapsedMs, 4_000);
  assert.equal(report.recoveryTime.startedAt, T0 + 1_000);
  assert.equal(report.recoveryTime.finishedAt, T0 + 5_000);
  assert.equal(report.recoveryTime.source, 'caller_receipt');
  assert.equal(report.recoveryTime.maxMs, null);
  assert.equal(report.dataLoss.status, 'measured');
  assert.equal(report.dataLoss.rows, 0);
  assert.equal(report.dataLoss.bytes, 0);
  assert.equal(report.dataLoss.source, 'caller_receipt');
  assert.equal(report.recoveryEvidence.backupArchiveSha256, ARCHIVE_SHA);
  assert.equal(report.recoveryEvidence.restoreAttemptId, 'attempt-1');
  assert.equal(report.recoveryEvidence.measuredEvidence.recoveryTime, 'measured');
  assert.equal(report.recoveryEvidence.measuredEvidence.dataLoss, 'measured');
  assert.equal(report.recoveryEvidence.restoreSteps.length, RESTORE_DRILL_REQUIRED_STEPS.length);

  // Inputs are never mutated and the report is deeply frozen.
  assert.deepEqual(evidence, before);
  assert.equal(Object.isFrozen(report), true);
  assert.equal(Object.isFrozen(report.checks), true);
  assert.equal(Object.isFrozen(report.checks.data.summary.bytes), true);
  assert.equal(Object.isFrozen(report.recoveryTime), true);
  assert.equal(Object.isFrozen(report.diff.files.changed), true);
  assert.throws(() => { report.verdict = 'pass'; }, TypeError);
});

test('same inputs and injected clock produce an identical report', () => {
  const evidence = makeEvidence();
  const a = evaluateRestoreRehearsal(evidence, NOW1);
  const b = evaluateRestoreRehearsal(evidence, NOW1);
  assert.deepEqual(a, b);
  assert.equal(JSON.stringify(a), JSON.stringify(b));

  const later = evaluateRestoreRehearsal(evidence, { now: T1 + 5_000 });
  assert.equal(later.checkedAt, T1 + 5_000);
  assert.equal(later.verdict, 'pass');
  // The evaluation clock is not recovery time.
  assert.equal(later.recoveryTime.elapsedMs, 4_000);
});

test('canonicalJson is key-order independent', () => {
  assert.equal(canonicalJson({ b: 1, a: [2, { d: 4, c: 3 }] }), '{"a":[2,{"c":3,"d":4}],"b":1}');
  assert.equal(canonicalJson({ a: 1, b: undefined }), '{"a":1}');
});

test('plan is frozen, sealed and digest-bound', () => {
  const plan = makePlan();
  assert.equal(plan.schema, RESTORE_DRILL_PLAN_SCHEMA);
  assert.equal(plan.createdAt, T0);
  assert.match(plan.planDigest, /^[0-9a-f]{64}$/);
  assert.equal(Object.isFrozen(plan), true);
  assert.equal(Object.isFrozen(plan.expectedSchema.migrations), true);

  const evidence = makeEvidence(plan);
  const tampered = clone(plan);
  tampered.expectedSchema.version = 4;
  assert.throws(
    () => evaluateRestoreRehearsal({ ...evidence, plan: tampered }, NOW1),
    (error) => error instanceof RestoreDrillError && error.code === E.PLAN_DIGEST_MISMATCH,
  );

  const tamperedLimit = clone(plan);
  tamperedLimit.maxRecoveryMs = 1;
  assert.throws(
    () => evaluateRestoreRehearsal({ ...evidence, plan: tamperedLimit }, NOW1),
    (error) => error.code === E.PLAN_DIGEST_MISMATCH,
  );
});

test('planning an unsafe target is rejected', () => {
  const base = basePlanInput();
  const expectCode = (input, code) => {
    assert.throws(
      () => createRestoreDrillPlan(input, NOW0),
      (error) => error instanceof RestoreDrillError && error.code === code,
    );
  };

  expectCode({ ...base, target: { ...base.target, path: SOURCE_PATH } }, E.TARGET_MATCHES_SOURCE);
  expectCode({ ...base, target: { ...base.target, profileId: SOURCE_ID } }, E.TARGET_MATCHES_SOURCE);
  expectCode({ ...base, target: { ...base.target, path: `${SOURCE_PATH}/inside` } }, E.TARGET_NOT_ISOLATED);
  expectCode({ ...base, target: { ...base.target, path: '/profiles' } }, E.TARGET_NOT_ISOLATED);
  expectCode({ ...base, target: { ...base.target, isolated: false } }, E.TARGET_NOT_ISOLATED);
  expectCode({ ...base, target: { ...base.target, isolated: undefined } }, E.TARGET_NOT_ISOLATED);
  expectCode({ ...base, target: { ...base.target, path: '/profiles/../source' } }, E.UNSAFE_PATH);
  expectCode({ ...base, expectedSchema: { ...base.expectedSchema, supportedBackupVersions: [2] } }, E.INVALID_SCHEMA_PLAN);
  expectCode({ ...base, expectedSchema: { ...base.expectedSchema, migrations: ['0001_init', '0001_init'] } }, E.INVALID_MIGRATIONS);
  expectCode({ ...base, backup: { id: 'backup-1', archiveSha256: 'not-a-sha' } }, E.INVALID_BACKUP_BINDING);
  expectCode({ ...base, maxRecoveryMs: 0 }, E.INVALID_LIMIT);
});

test('a caller must inject a clock; no wall-clock fallback exists', () => {
  const plan = makePlan();
  const evidence = makeEvidence(plan);
  assert.throws(
    () => evaluateRestoreRehearsal(evidence, {}),
    (error) => error instanceof RestoreDrillError && error.code === E.CLOCK_REQUIRED,
  );
  assert.throws(
    () => createRestoreDrillPlan(basePlanInput(), {}),
    (error) => error.code === E.CLOCK_REQUIRED,
  );
  assert.throws(
    () => evaluateRestoreRehearsal(evidence, { now: 'not-a-timestamp' }),
    (error) => error.code === E.INVALID_CLOCK,
  );
  assert.throws(
    () => evaluateRestoreRehearsal(evidence, { clock: () => { throw new Error('clock failed'); } }),
    (error) => error.code === E.INVALID_CLOCK,
  );

  const drill = createRestoreDrill({ clock: () => T1 });
  const report = drill.evaluate(evidence);
  assert.equal(report.checkedAt, T1);
  assert.equal(report.verdict, 'pass');
  const planned = createRestoreDrill({ now: T0 }).plan(basePlanInput());
  assert.equal(planned.createdAt, T0);
  assert.throws(() => createRestoreDrill({}), (error) => error.code === E.CLOCK_REQUIRED);
});

test('the module source uses only node:crypto and no wall clock or randomness', () => {
  const sourcePath = fileURLToPath(new URL('../src/restoreDrill.js', import.meta.url));
  const source = readFileSync(sourcePath, 'utf8');
  assert.equal(/Date\.now\b/.test(source), false);
  assert.equal(/Math\.random\b/.test(source), false);
  assert.equal(/new\s+Date\(\s*\)/.test(source), false);
  assert.equal(/\brandomBytes\b/.test(source), false);
  assert.equal(/\bfetch\s*\(/.test(source), false);
  assert.equal(/from\s+['"]node:(fs|fs\/promises|net|http|https|child_process|worker_threads|timers)['"]/.test(source), false);
  assert.deepEqual(
    [...source.matchAll(/from\s+['"](node:[^'"]+)['"]/g)].map((match) => match[1]),
    ['node:crypto'],
  );
  assert.equal(Object.isFrozen(I), true);
  assert.equal(Object.isFrozen(RESTORE_DRILL_REQUIRED_STEPS), true);
  assert.equal(Object.isFrozen(RESTORE_DRILL_EXCLUSION_CATEGORIES), true);
});

// ---------------------------------------------------------------------------
// Data / files / audit mismatches
// ---------------------------------------------------------------------------

test('a missing restored data row blocks the rehearsal and reports the count delta', () => {
  const evidence = makeEvidence();
  mutateRestored(evidence, (target) => {
    const table = target.data.tables.find((entry) => entry.name === 'conversations');
    table.rows = table.rows.filter((entry) => entry.id !== 'conv-1');
  });
  const report = evaluateRestoreRehearsal(evidence, NOW1);
  assertBlocked(report, I.DATA_ROW_MISSING);
  assert.equal(report.checks.data.ok, false);
  assert.equal(report.checks.data.summary.rows.source, 5);
  assert.equal(report.checks.data.summary.rows.restored, 4);
  assert.equal(report.checks.data.summary.rows.missing, 1);
  assert.ok(report.diff.data.missingRows.some((entry) => entry.table === 'conversations' && entry.id === 'conv-1'));
  assert.equal(report.diff.identical, false);
});

test('a changed restored data hash or byte length blocks', () => {
  const changedHash = makeEvidence();
  mutateRestored(changedHash, (target) => {
    target.data.tables.find((entry) => entry.name === 'settings').rows.find((entry) => entry.id === 'theme').sha256 = sha('dark-changed');
  });
  const hashReport = evaluateRestoreRehearsal(changedHash, NOW1);
  assertBlocked(hashReport, I.DATA_ROW_HASH_MISMATCH);
  assert.ok(hashReport.diff.data.changedRows.some((entry) => entry.id === 'theme' && entry.fields.includes('sha256')));

  const changedBytes = makeEvidence();
  mutateRestored(changedBytes, (target) => {
    target.data.tables.find((entry) => entry.name === 'settings').rows.find((entry) => entry.id === 'theme').bytes += 1;
  });
  const bytesReport = evaluateRestoreRehearsal(changedBytes, NOW1);
  assertBlocked(bytesReport, I.DATA_ROW_SIZE_MISMATCH);
  assert.ok(bytesReport.diff.data.changedRows.some((entry) => entry.id === 'theme' && entry.fields.includes('bytes')));
});

test('unexpected restored rows and tables block', () => {
  const extraRow = makeEvidence();
  mutateRestored(extraRow, (target) => {
    target.data.tables.find((entry) => entry.name === 'settings').rows.push(row('theme-extra', 'unexpected'));
  });
  const rowReport = evaluateRestoreRehearsal(extraRow, NOW1);
  assertBlocked(rowReport, I.DATA_ROW_UNEXPECTED);
  assert.equal(rowReport.checks.data.summary.rows.unexpected, 1);

  const extraTable = makeEvidence();
  mutateRestored(extraTable, (target) => {
    target.data.tables.push({ name: 'ghost', rows: [row('g1', 'ghost')] });
  });
  const tableReport = evaluateRestoreRehearsal(extraTable, NOW1);
  assertBlocked(tableReport, I.DATA_TABLE_UNEXPECTED);

  const missingTable = makeEvidence();
  mutateRestored(missingTable, (target) => {
    target.data.tables = target.data.tables.filter((entry) => entry.name !== 'schedules');
  });
  const missingReport = evaluateRestoreRehearsal(missingTable, NOW1);
  assertBlocked(missingReport, I.DATA_TABLE_MISSING);
});

test('a changed restored file mode or owner blocks', () => {
  const modeEvidence = makeEvidence();
  mutateRestored(modeEvidence, (target) => {
    target.files.find((entry) => entry.path === 'settings/settings.json').mode = 0o644;
  });
  const modeReport = evaluateRestoreRehearsal(modeEvidence, NOW1);
  assertBlocked(modeReport, I.FILE_MODE_MISMATCH);
  assert.equal(modeReport.checks.files.ok, false);
  assert.ok(modeReport.diff.files.changed.some((entry) => entry.path === 'settings/settings.json' && entry.fields.includes('mode')));

  const ownerEvidence = makeEvidence();
  mutateRestored(ownerEvidence, (target) => {
    target.files.find((entry) => entry.path === 'settings/settings.json').owner = 'another-user';
  });
  const ownerReport = evaluateRestoreRehearsal(ownerEvidence, NOW1);
  assertBlocked(ownerReport, I.FILE_OWNER_MISMATCH);

  const groupEvidence = makeEvidence();
  mutateRestored(groupEvidence, (target) => {
    target.files.find((entry) => entry.path === 'settings/settings.json').group = 'another-group';
  });
  const groupReport = evaluateRestoreRehearsal(groupEvidence, NOW1);
  assertBlocked(groupReport, I.FILE_GROUP_MISMATCH);
});

test('missing, unexpected and hash-changed restored files block', () => {
  const missing = makeEvidence();
  mutateRestored(missing, (target) => {
    target.files = target.files.filter((entry) => entry.path !== 'notes/runbook.md');
  });
  const missingReport = evaluateRestoreRehearsal(missing, NOW1);
  assertBlocked(missingReport, I.FILE_MISSING);
  assert.deepEqual(missingReport.diff.files.removed, ['notes/runbook.md']);

  const unexpected = makeEvidence();
  mutateRestored(unexpected, (target) => {
    target.files.push(file('tmp/leftover.txt', 'leftover'));
  });
  const unexpectedReport = evaluateRestoreRehearsal(unexpected, NOW1);
  assertBlocked(unexpectedReport, I.FILE_UNEXPECTED);
  assert.deepEqual(unexpectedReport.diff.files.added, ['tmp/leftover.txt']);

  const changed = makeEvidence();
  mutateRestored(changed, (target) => {
    target.files.find((entry) => entry.path === 'notes/runbook.md').sha256 = sha('different content');
  });
  const changedReport = evaluateRestoreRehearsal(changed, NOW1);
  assertBlocked(changedReport, I.FILE_HASH_MISMATCH);
});

test('audit history id, sequence, hash and chain mismatches block', () => {
  const missing = makeEvidence();
  mutateRestored(missing, (target) => {
    target.audit = target.audit.filter((entry) => entry.id !== 'audit-3');
  });
  const missingReport = evaluateRestoreRehearsal(missing, NOW1);
  assertBlocked(missingReport, I.AUDIT_MISSING);
  assert.deepEqual(missingReport.diff.audit.missing, ['audit-3']);

  const unexpected = makeEvidence();
  mutateRestored(unexpected, (target) => {
    target.audit.push({ id: 'audit-4', sequence: 4, hash: sha('audit-4'), prevHash: sha('audit-3') });
  });
  const unexpectedReport = evaluateRestoreRehearsal(unexpected, NOW1);
  assertBlocked(unexpectedReport, I.AUDIT_UNEXPECTED);
  assert.deepEqual(unexpectedReport.diff.audit.unexpected, ['audit-4']);

  const sequence = makeEvidence();
  mutateRestored(sequence, (target) => {
    target.audit[1].sequence = 9;
  });
  const sequenceReport = evaluateRestoreRehearsal(sequence, NOW1);
  assertBlocked(sequenceReport, I.AUDIT_SEQUENCE_MISMATCH);
  assert.ok(sequenceReport.diff.audit.sequenceChanges.some((entry) => entry.id === 'audit-2'));

  const hash = makeEvidence();
  mutateRestored(hash, (target) => {
    target.audit[1].hash = sha('tampered-audit-2');
  });
  const hashReport = evaluateRestoreRehearsal(hash, NOW1);
  assertBlocked(hashReport, I.AUDIT_HASH_MISMATCH);
  assert.ok(hashReport.diff.audit.hashChanges.some((entry) => entry.id === 'audit-2'));

  const order = makeEvidence();
  mutateRestored(order, (target) => {
    target.audit = [target.audit[1], target.audit[0], target.audit[2]];
  });
  const orderReport = evaluateRestoreRehearsal(order, NOW1);
  assertBlocked(orderReport, I.AUDIT_ORDER_MISMATCH);

  const chain = makeEvidence();
  mutateRestored(chain, (target) => {
    target.audit[2].prevHash = sha('not-audit-2');
  });
  const chainReport = evaluateRestoreRehearsal(chain, NOW1);
  assertBlocked(chainReport, I.AUDIT_CHAIN_BROKEN);
  assert.equal(chainReport.checks.audit.chainVerified, false);
});

// ---------------------------------------------------------------------------
// Backup, schema, space
// ---------------------------------------------------------------------------

test('a wrong recovery key blocks with a dedicated outcome', () => {
  const evidence = makeEvidence();
  evidence.backup.outcome = 'wrong_key';
  evidence.restore.steps.find((entry) => entry.name === 'decrypt').outcome = 'wrong_key';
  evidence.restore.outcome = 'aborted';
  const report = evaluateRestoreRehearsal(evidence, NOW1);
  assertBlocked(report, I.BACKUP_WRONG_KEY, I.RESTORE_INCOMPLETE);
  assert.equal(report.checks.backup.verified, false);
  assert.equal(report.checks.backup.outcome, 'wrong_key');
});

test('a corrupt backup blocks with a dedicated outcome', () => {
  const evidence = makeEvidence();
  evidence.backup.outcome = 'corrupt';
  step(evidence, 'decrypt').outcome = 'corrupt';
  evidence.restore.outcome = 'aborted';
  const report = evaluateRestoreRehearsal(evidence, NOW1);
  assertBlocked(report, I.BACKUP_CORRUPT, I.RESTORE_INCOMPLETE);
  assert.equal(report.checks.backup.verified, false);
});

test('the backup verification must be bound to the sealed plan', () => {
  const evidence = makeEvidence();
  evidence.backup.archiveSha256 = sha('some-other-archive');
  const report = evaluateRestoreRehearsal(evidence, NOW1);
  assertBlocked(report, I.BACKUP_MISMATCH);
  assert.equal(report.checks.backup.archiveMatches, false);
  assert.equal(report.checks.backup.verified, false);

  const missing = makeEvidence();
  delete missing.backup;
  const missingReport = evaluateRestoreRehearsal(missing, NOW1);
  assertBlocked(missingReport, I.BACKUP_UNVERIFIED);
});

test('incompatible schema and schema downgrade are blocked', () => {
  const higher = makeEvidence();
  mutateRestored(higher, (target) => { target.schema.version = 4; });
  assertBlocked(evaluateRestoreRehearsal(higher, NOW1), I.SCHEMA_INCOMPATIBLE);

  const lower = makeEvidence();
  mutateRestored(lower, (target) => { target.schema.version = 2; });
  const downgradeReport = evaluateRestoreRehearsal(lower, NOW1);
  assertBlocked(downgradeReport, I.SCHEMA_DOWNGRADE);
  assert.equal(downgradeReport.checks.schema.downgrade, true);

  const oldSource = makeEvidence();
  mutateSourceBoth(oldSource, (source) => { source.schema.version = 1; });
  assertBlocked(evaluateRestoreRehearsal(oldSource, NOW1), I.SCHEMA_INCOMPATIBLE);

  const newerSource = makeEvidence();
  mutateSourceBoth(newerSource, (source) => { source.schema.version = 4; });
  assertBlocked(evaluateRestoreRehearsal(newerSource, NOW1), I.SCHEMA_DOWNGRADE);

  const missing = makeEvidence();
  mutateRestored(missing, (target) => { target.schema.version = 1; });
  assertBlocked(evaluateRestoreRehearsal(missing, NOW1), I.SCHEMA_DOWNGRADE);
});

test('migration missing, unexpected, reordered or incompatible source paths block', () => {
  const missing = makeEvidence();
  mutateRestored(missing, (target) => { target.schema.migrations = ['0001_init', '0003_audit']; });
  const missingReport = evaluateRestoreRehearsal(missing, NOW1);
  assertBlocked(missingReport, I.MIGRATION_MISSING);
  assert.deepEqual(missingReport.diff.schema.missingMigrations, ['0002_schedules']);

  const unexpected = makeEvidence();
  mutateRestored(unexpected, (target) => { target.schema.migrations = [...MIGRATIONS, '0004_extra']; });
  const unexpectedReport = evaluateRestoreRehearsal(unexpected, NOW1);
  assertBlocked(unexpectedReport, I.MIGRATION_UNEXPECTED);
  assert.deepEqual(unexpectedReport.diff.schema.unexpectedMigrations, ['0004_extra']);

  const reordered = makeEvidence();
  mutateRestored(reordered, (target) => {
    target.schema.migrations = ['0001_init', '0003_audit', '0002_schedules'];
  });
  const reorderedReport = evaluateRestoreRehearsal(reordered, NOW1);
  assertBlocked(reorderedReport, I.MIGRATION_ORDER_MISMATCH);
  assert.equal(reorderedReport.diff.schema.orderMismatch, true);

  const badPrefix = makeEvidence();
  mutateSourceBoth(badPrefix, (source) => {
    source.schema.migrations = ['0001_init', '0999_unrelated', '0003_audit'];
  });
  assertBlocked(evaluateRestoreRehearsal(badPrefix, NOW1), I.MIGRATION_PATH_INCOMPATIBLE);
});

test('an interrupted migration is detected and is never a successful restore', () => {
  const evidence = makeEvidence();
  evidence.restore.outcome = 'aborted';
  evidence.restore.steps = evidence.restore.steps.map((entry) => {
    if (entry.name === 'migrate') return { name: entry.name, outcome: 'interrupted' };
    if (entry.name === 'write' || entry.name === 'verify_restored') return { name: entry.name, outcome: 'skipped' };
    return entry;
  });
  mutateRestored(evidence, (target) => {
    target.data.tables.find((entry) => entry.name === 'conversations').rows = [
      row('conv-1', 'hello world'),
    ];
  });
  const report = evaluateRestoreRehearsal(evidence, NOW1);
  assertBlocked(report, I.MIGRATION_INTERRUPTED, I.RESTORE_INCOMPLETE, I.DATA_ROW_MISSING);
  assert.equal(report.checks.restore.allRequiredStepsOk, false);
  assert.equal(report.diff.identical, false);
});

test('insufficient and unknown available space block', () => {
  const insufficient = makeEvidence();
  insufficient.restore.space.availableBytes = 1;
  const report = evaluateRestoreRehearsal(insufficient, NOW1);
  assertBlocked(report, I.INSUFFICIENT_SPACE);
  assert.equal(report.checks.space.status, 'insufficient');
  assert.equal(report.checks.space.availableBytes, 1);
  assert.equal(report.checks.space.requiredBytes, totalBytes(insufficient.sourceBefore));

  const explicitRequired = makeEvidence();
  explicitRequired.restore.space = { availableBytes: 5_000_000, requiredBytes: 9_000_000 };
  assertBlocked(evaluateRestoreRehearsal(explicitRequired, NOW1), I.INSUFFICIENT_SPACE);

  const unknown = makeEvidence();
  delete unknown.restore.space.availableBytes;
  const unknownReport = evaluateRestoreRehearsal(unknown, NOW1);
  assertBlocked(unknownReport, I.SPACE_UNKNOWN);
  assert.equal(unknownReport.checks.space.status, 'unknown');

  const blockedStep = makeEvidence();
  step(blockedStep, 'check_space').outcome = 'blocked';
  assertBlocked(evaluateRestoreRehearsal(blockedStep, NOW1), I.INSUFFICIENT_SPACE);
});

// ---------------------------------------------------------------------------
// Restored runtime stays inactive
// ---------------------------------------------------------------------------

test('an active or enabled restored schedule blocks', () => {
  for (const [field, value, code] of [
    ['enabled', true, I.SCHEDULE_ENABLED],
    ['active', true, I.RUNTIME_ACTIVE],
    ['nextRunAt', '2026-12-25T00:00:00.000Z', I.SCHEDULE_NEXT_RUN],
  ]) {
    const evidence = makeEvidence();
    evidence.targetAfter.runtime.schedules[0][field] = value;
    const report = evaluateRestoreRehearsal(evidence, NOW1);
    assertBlocked(report, code);
    assert.equal(report.checks.runtime.ok, false);
    assert.equal(report.checks.runtime.allInactive, false);
    assert.ok(report.checks.runtime.violations.some((entry) => entry.collection === 'schedules' && entry.field === field));
  }
});

test('a trusted or enabled restored device blocks', () => {
  for (const [field, value, code] of [
    ['trusted', true, I.DEVICE_TRUSTED],
    ['enabled', true, I.DEVICE_ENABLED],
  ]) {
    const evidence = makeEvidence();
    evidence.targetAfter.runtime.devices[0][field] = value;
    const report = evaluateRestoreRehearsal(evidence, NOW1);
    assertBlocked(report, code);
    assert.equal(report.checks.runtime.allInactive, false);
  }
});

test('a restored approval is not valid: effective, approved and reapproval checks block', () => {
  const effective = makeEvidence();
  effective.targetAfter.runtime.approvals[0].effective = true;
  assertBlocked(evaluateRestoreRehearsal(effective, NOW1), I.APPROVAL_EFFECTIVE);

  const effectiveAt = makeEvidence();
  effectiveAt.targetAfter.runtime.approvals[0].effectiveAt = '2026-12-23T10:00:00.000Z';
  assertBlocked(evaluateRestoreRehearsal(effectiveAt, NOW1), I.APPROVAL_EFFECTIVE_AT);

  const noReapproval = makeEvidence();
  noReapproval.targetAfter.runtime.approvals[0].requiresReapproval = false;
  assertBlocked(evaluateRestoreRehearsal(noReapproval, NOW1), I.APPROVAL_REQUIRES_REAPPROVAL);

  const valid = makeEvidence();
  valid.targetAfter.runtime.approvals[0].valid = true;
  assertBlocked(evaluateRestoreRehearsal(valid, NOW1), I.APPROVAL_VALID);
});

test('restored in-flight writes are not in flight and not replayable', () => {
  for (const [field, value, code] of [
    ['inFlight', true, I.INFLIGHT_ACTIVE],
    ['replayable', true, I.INFLIGHT_REPLAYABLE],
    ['active', true, I.RUNTIME_ACTIVE],
    ['pendingReconciliation', false, I.RUNTIME_PENDING_RECONCILIATION_MISSING],
    ['state', 'active', I.RUNTIME_STATE_INVALID],
  ]) {
    const evidence = makeEvidence();
    evidence.targetAfter.runtime.inFlightWrites[0][field] = value;
    const report = evaluateRestoreRehearsal(evidence, NOW1);
    assertBlocked(report, code);
    assert.equal(report.checks.runtime.allInactive, false);
  }
});

test('a revoked restored approval may skip reapproval but stays inactive', () => {
  const evidence = makeEvidence();
  evidence.targetAfter.runtime.approvals[0].state = 'revoked';
  evidence.targetAfter.runtime.approvals[0].requiresReapproval = false;
  const report = evaluateRestoreRehearsal(evidence, NOW1);
  assert.equal(report.verdict, 'pass');
  assert.equal(report.checks.runtime.allInactive, true);
});

// ---------------------------------------------------------------------------
// Isolation, original profile, partial/abandoned target
// ---------------------------------------------------------------------------

test('a non-empty target or a reported overwrite blocks', () => {
  const notEmptyFiles = makeEvidence();
  notEmptyFiles.targetBefore.files = [{ path: 'pre-existing.txt' }];
  assertBlocked(evaluateRestoreRehearsal(notEmptyFiles, NOW1), I.TARGET_NOT_EMPTY);

  const notEmptyData = makeEvidence();
  notEmptyData.targetBefore.data.tables = [{ name: 'settings', rows: [row('theme', 'dark')] }];
  const dataReport = evaluateRestoreRehearsal(notEmptyData, NOW1);
  assertBlocked(dataReport, I.TARGET_NOT_EMPTY);
  assert.equal(dataReport.checks.isolation.targetWasEmpty, false);

  const overwrote = makeEvidence();
  overwrote.restore.overwroteExisting = true;
  assertBlocked(evaluateRestoreRehearsal(overwrote, NOW1), I.SILENT_OVERWRITE);
});

test('target evidence must match the sealed target and never be the source', () => {
  const wrongTarget = makeEvidence();
  wrongTarget.targetAfter.profile = { profileId: 'profile-other', path: '/profiles/other' };
  const wrongReport = evaluateRestoreRehearsal(wrongTarget, NOW1);
  assertBlocked(wrongReport, I.TARGET_PROFILE_MISMATCH);

  const sourceAsTarget = makeEvidence();
  sourceAsTarget.targetAfter.profile = { profileId: SOURCE_ID, path: SOURCE_PATH };
  assertBlocked(evaluateRestoreRehearsal(sourceAsTarget, NOW1), I.TARGET_MATCHES_SOURCE);

  const notIsolated = makeEvidence();
  notIsolated.targetBefore.isolated = false;
  const notIsolatedReport = evaluateRestoreRehearsal(notIsolated, NOW1);
  assertBlocked(notIsolatedReport, I.TARGET_NOT_ISOLATED);
  assert.equal(notIsolatedReport.checks.isolation.isolated, false);
});

test('promoting the target or changing the original profile blocks', () => {
  const promoted = makeEvidence();
  promoted.targetAfter.promotedToOriginal = true;
  assertBlocked(evaluateRestoreRehearsal(promoted, NOW1), I.TARGET_PROMOTED);

  const restorePromoted = makeEvidence();
  restorePromoted.restore.promoted = true;
  assertBlocked(evaluateRestoreRehearsal(restorePromoted, NOW1), I.TARGET_PROMOTED);

  const changed = makeEvidence();
  changed.sourceAfter.data.tables[0].rows[0].sha256 = sha('changed-original');
  const changedReport = evaluateRestoreRehearsal(changed, NOW1);
  assertBlocked(changedReport, I.ORIGINAL_CHANGED);
  assert.equal(changedReport.checks.isolation.originalUnchanged, false);
  assert.notEqual(changedReport.checks.isolation.sourceBeforeDigest, changedReport.checks.isolation.sourceAfterDigest);

  const missing = makeEvidence();
  delete missing.sourceAfter;
  const missingReport = evaluateRestoreRehearsal(missing, NOW1);
  assertBlocked(missingReport, I.ORIGINAL_UNCHANGED_UNKNOWN);
  assert.equal(missingReport.checks.isolation.originalUnchanged, null);
});

test('an abandoned partial target stays isolated and leaves the original unchanged', () => {
  const evidence = makeEvidence();
  evidence.restore.outcome = 'aborted';
  step(evidence, 'migrate').outcome = 'interrupted';
  step(evidence, 'write').outcome = 'skipped';
  step(evidence, 'verify_restored').outcome = 'skipped';
  mutateRestored(evidence, (target) => {
    target.reportedComplete = false;
    target.data.tables.find((entry) => entry.name === 'conversations').rows = [row('conv-1', 'hello world')];
    target.files = target.files.filter((entry) => entry.path !== 'notes/runbook.md');
  });
  evidence.receipts = {
    recovery: { startedAt: T0 + 1_000, finishedAt: T0 + 4_000 },
    dataLoss: { rows: 2, bytes: 150 },
  };

  const report = evaluateRestoreRehearsal(evidence, NOW1);

  assertBlocked(report, I.MIGRATION_INTERRUPTED, I.RESTORE_INCOMPLETE, I.DATA_ROW_MISSING, I.FILE_MISSING);
  assert.equal(report.checks.isolation.ok, true);
  assert.equal(report.checks.isolation.isolated, true);
  assert.equal(report.checks.isolation.originalUnchanged, true);
  assert.equal(report.checks.isolation.targetWasEmpty, true);
  assert.equal(report.checks.isolation.promoted, false);
  assert.equal(report.checks.isolation.targetAfterProfile.profileId, TARGET_ID);
  assert.equal(report.checks.isolation.targetAfterProfile.path, TARGET_PATH);
  assert.equal(report.checks.isolation.sourceBeforeDigest, report.checks.isolation.sourceAfterDigest);
  assert.notEqual(report.checks.isolation.sourceBeforeDigest, report.checks.isolation.targetAfterDigest);
  assert.equal(hasBlocker(report, I.TARGET_PROMOTED), false);
  assert.equal(report.recoveryTime.status, 'measured');
  assert.equal(report.recoveryTime.elapsedMs, 3_000);
  assert.equal(report.dataLoss.status, 'measured');
});

test('an aborted restore reported as complete is explicitly rejected', () => {
  const evidence = makeEvidence();
  evidence.restore.outcome = 'aborted';
  step(evidence, 'migrate').outcome = 'interrupted';
  evidence.targetAfter.reportedComplete = true;
  const report = evaluateRestoreRehearsal(evidence, NOW1);
  assertBlocked(report, I.PARTIAL_REPORTED_COMPLETE, I.MIGRATION_INTERRUPTED, I.RESTORE_INCOMPLETE);
});

test('a completed restore receipt with a missing required step blocks', () => {
  const evidence = makeEvidence();
  evidence.restore.steps = evidence.restore.steps.filter((entry) => entry.name !== 'verify_restored');
  const report = evaluateRestoreRehearsal(evidence, NOW1);
  assertBlocked(report, I.RESTORE_STEP_MISSING);
  assert.deepEqual(report.checks.restore.missingSteps, ['verify_restored']);
  assert.equal(report.checks.restore.allRequiredStepsOk, false);

  const failed = makeEvidence();
  step(failed, 'write').outcome = 'failed';
  const failedReport = evaluateRestoreRehearsal(failed, NOW1);
  assertBlocked(failedReport, I.RESTORE_STEP_FAILED);
});

// ---------------------------------------------------------------------------
// Exclusions
// ---------------------------------------------------------------------------

test('excluded external projects, binaries, tokens and device secrets are reported and absent', () => {
  const report = evaluateRestoreRehearsal(makeEvidence(), NOW1);
  for (const category of RESTORE_DRILL_EXCLUSION_CATEGORIES) {
    assert.ok(Array.isArray(report.excluded[category]));
    assert.equal(report.excluded[category].length, 1);
  }
  assert.equal(report.checks.exclusions.restoredAny, false);
});

test('the backup must have excluded every required path', () => {
  const evidence = makeEvidence();
  evidence.backup.excluded.tokens = [];
  const report = evaluateRestoreRehearsal(evidence, NOW1);
  assertBlocked(report, I.EXCLUDED_NOT_COVERED);
  assert.equal(report.checks.exclusions.backupCovered, false);

  const missingCategory = makeEvidence();
  delete missingCategory.sourceBefore.excluded.binaries;
  missingCategory.sourceAfter = clone(missingCategory.sourceBefore);
  const missingReport = evaluateRestoreRehearsal(missingCategory, NOW1);
  assertBlocked(missingReport, I.EXCLUDED_MANIFEST_MISSING);
});

test('excluded token or device-secret content restored into the target blocks', () => {
  const evidence = makeEvidence();
  evidence.targetAfter.files.push(file('secrets/device.key', 'synthetic-device-secret'));
  const report = evaluateRestoreRehearsal(evidence, NOW1);
  assertBlocked(report, I.EXCLUDED_CONTENT_RESTORED, I.FILE_UNEXPECTED);
  assert.equal(report.checks.exclusions.restoredAny, true);

  const nested = makeEvidence();
  nested.targetAfter.files.push(file('external/kiorly-synthetic/notes.md', 'synthetic-project-file'));
  assertBlocked(evaluateRestoreRehearsal(nested, NOW1), I.EXCLUDED_CONTENT_RESTORED);
});

// ---------------------------------------------------------------------------
// Consent / revocation epochs
// ---------------------------------------------------------------------------

test('account mismatch, consent/revocation epoch regressions and lost revocations block', () => {
  const account = makeEvidence();
  mutateRestored(account, (target) => { target.account.accountId = 'acct-other'; });
  assertBlocked(evaluateRestoreRehearsal(account, NOW1), I.ACCOUNT_MISMATCH);

  const consent = makeEvidence();
  mutateRestored(consent, (target) => { target.account.consentEpoch = 3; });
  const consentReport = evaluateRestoreRehearsal(consent, NOW1);
  assertBlocked(consentReport, I.CONSENT_EPOCH_REGRESSED);
  assert.equal(consentReport.checks.security.consentEpochDelta, -1);

  const revocation = makeEvidence();
  mutateRestored(revocation, (target) => { target.account.revocationEpoch = 6; });
  const revocationReport = evaluateRestoreRehearsal(revocation, NOW1);
  assertBlocked(revocationReport, I.REVOCATION_EPOCH_REGRESSED);
  assert.equal(revocationReport.checks.security.revocationEpochDelta, -1);

  const lost = makeEvidence();
  mutateRestored(lost, (target) => { target.account.revoked = []; });
  const lostReport = evaluateRestoreRehearsal(lost, NOW1);
  assertBlocked(lostReport, I.REVOCATION_LOST);
  assert.deepEqual(lostReport.diff.security.revokedLost, ['device-revoked-1']);

  const advanced = makeEvidence();
  mutateRestored(advanced, (target) => {
    target.account.consentEpoch = 5;
    target.account.revocationEpoch = 8;
    target.account.revoked.push('device-revoked-2');
  });
  const advancedReport = evaluateRestoreRehearsal(advanced, NOW1);
  assert.equal(advancedReport.verdict, 'pass');
  assert.equal(advancedReport.checks.security.consentEpochDelta, 1);
  assert.equal(advancedReport.checks.security.revocationEpochDelta, 1);
});

// ---------------------------------------------------------------------------
// Recovery time and data loss: measured vs unknown, never invented
// ---------------------------------------------------------------------------

test('measured recovery time and data loss come only from caller receipts', () => {
  const evidence = makeEvidence();
  evidence.receipts = {
    recovery: { startedAt: T0 + 12_345, finishedAt: T0 + 17_890 },
    dataLoss: { rows: 2, bytes: 345 },
  };
  const report = evaluateRestoreRehearsal(evidence, NOW1);
  assert.equal(report.verdict, 'pass');
  assert.equal(report.recoveryTime.status, 'measured');
  assert.equal(report.recoveryTime.elapsedMs, 5_545);
  assert.equal(report.recoveryTime.startedAt, T0 + 12_345);
  assert.equal(report.recoveryTime.finishedAt, T0 + 17_890);
  assert.equal(report.recoveryTime.source, 'caller_receipt');
  assert.equal(report.dataLoss.status, 'measured');
  assert.equal(report.dataLoss.rows, 2);
  assert.equal(report.dataLoss.bytes, 345);
  assert.equal(report.dataLoss.source, 'caller_receipt');
});

test('absent receipts yield unknown time/data loss with null values, never invented', () => {
  const evidence = makeEvidence();
  delete evidence.receipts;
  const report = evaluateRestoreRehearsal(evidence, NOW1);

  assertBlocked(report, I.RECOVERY_TIME_UNKNOWN, I.DATA_LOSS_UNKNOWN);
  assert.equal(report.recoveryTime.status, 'unknown');
  assert.equal(report.recoveryTime.elapsedMs, null);
  assert.equal(report.recoveryTime.startedAt, null);
  assert.equal(report.recoveryTime.finishedAt, null);
  assert.equal(report.recoveryTime.startedAtIso, null);
  assert.equal(report.recoveryTime.finishedAtIso, null);
  assert.equal(report.recoveryTime.source, null);
  assert.equal(report.recoveryTime.withinLimit, null);
  assert.equal(report.dataLoss.status, 'unknown');
  assert.equal(report.dataLoss.rows, null);
  assert.equal(report.dataLoss.bytes, null);
  assert.equal(report.dataLoss.source, null);
  assert.equal(report.dataLoss.withinLimits, null);
  assert.equal(report.recoveryEvidence.measuredEvidence.recoveryTime, 'unknown');
  assert.equal(report.recoveryEvidence.measuredEvidence.dataLoss, 'unknown');
});

test('unknown measurements do not block when the plan does not require them', () => {
  const plan = makePlan({ requireMeasuredRecovery: false, requireMeasuredDataLoss: false });
  const evidence = makeEvidence(plan);
  delete evidence.receipts;
  const report = evaluateRestoreRehearsal(evidence, NOW1);
  assert.equal(report.verdict, 'pass');
  assert.equal(report.recoveryTime.status, 'unknown');
  assert.equal(report.recoveryTime.elapsedMs, null);
  assert.equal(report.dataLoss.status, 'unknown');
  assert.equal(report.dataLoss.rows, null);
  assert.equal(report.dataLoss.bytes, null);
});

test('invalid recovery timestamps and data-loss receipts block', () => {
  const backwards = makeEvidence();
  backwards.receipts.recovery = { startedAt: T0 + 5_000, finishedAt: T0 + 1_000 };
  const backwardsReport = evaluateRestoreRehearsal(backwards, NOW1);
  assertBlocked(backwardsReport, I.RECOVERY_TIME_INVALID, I.RECOVERY_TIME_UNKNOWN);
  assert.equal(backwardsReport.recoveryTime.status, 'unknown');
  assert.equal(backwardsReport.recoveryTime.elapsedMs, null);

  const invalidTime = makeEvidence();
  invalidTime.receipts.recovery = { startedAt: 'not-a-time', finishedAt: T0 };
  assertBlocked(evaluateRestoreRehearsal(invalidTime, NOW1), I.RECOVERY_TIME_INVALID);

  const invalidLoss = makeEvidence();
  invalidLoss.receipts.dataLoss = { rows: 0 };
  const invalidLossReport = evaluateRestoreRehearsal(invalidLoss, NOW1);
  assertBlocked(invalidLossReport, I.DATA_LOSS_INVALID, I.DATA_LOSS_UNKNOWN);
  assert.equal(invalidLossReport.dataLoss.status, 'unknown');
  assert.equal(invalidLossReport.dataLoss.rows, null);
});

test('sealed recovery and data-loss limits are enforced on measured receipts', () => {
  const slowPlan = makePlan({ maxRecoveryMs: 3_000 });
  const slow = evaluateRestoreRehearsal(makeEvidence(slowPlan), NOW1);
  assertBlocked(slow, I.RECOVERY_TIME_EXCEEDED);
  assert.equal(slow.recoveryTime.withinLimit, false);
  assert.equal(slow.recoveryTime.elapsedMs, 4_000);

  const lossPlan = makePlan({ maxDataLossRows: 0, maxDataLossBytes: 0 });
  const lossEvidence = makeEvidence(lossPlan);
  lossEvidence.receipts.dataLoss = { rows: 1, bytes: 0 };
  const loss = evaluateRestoreRehearsal(lossEvidence, NOW1);
  assertBlocked(loss, I.DATA_LOSS_EXCEEDED);
  assert.equal(loss.dataLoss.withinLimits, false);
});

test('a measured data-loss receipt that understates the observed difference blocks', () => {
  const evidence = makeEvidence();
  mutateRestored(evidence, (target) => {
    target.data.tables.find((entry) => entry.name === 'settings').rows.pop();
  });
  evidence.receipts.dataLoss = { rows: 0, bytes: 0 };
  const report = evaluateRestoreRehearsal(evidence, NOW1);
  assertBlocked(report, I.DATA_ROW_MISSING, I.DATA_LOSS_UNDERSTATED);
});

test('evaluating malformed evidence blocks instead of throwing', () => {
  const report = evaluateRestoreRehearsal({ plan: makePlan() }, NOW1);
  assert.equal(report.verdict, 'blocked');
  assert.ok(hasBlocker(report, I.BACKUP_UNVERIFIED));
  assert.ok(hasBlocker(report, I.RESTORE_RECEIPT_MISSING));
  assert.ok(hasBlocker(report, I.ORIGINAL_UNCHANGED_UNKNOWN));
  assert.ok(hasBlocker(report, I.DATA_MANIFEST_MISSING));
  assert.ok(hasBlocker(report, I.FILE_MANIFEST_MISSING));
  assert.ok(hasBlocker(report, I.AUDIT_MANIFEST_MISSING));
  assert.ok(hasBlocker(report, I.RUNTIME_MANIFEST_MISSING));
  assert.ok(hasBlocker(report, I.ACCOUNT_MANIFEST_MISSING));
  assert.equal(report.checks.isolation.isolated, false);
  assert.equal(report.checks.runtime.allInactive, false);
  assert.equal(report.recoveryTime.status, 'unknown');
  assert.equal(report.dataLoss.status, 'unknown');

  assert.throws(
    () => evaluateRestoreRehearsal(null, NOW1),
    (error) => error instanceof RestoreDrillError && error.code === E.INVALID_INPUT,
  );
});

test('W694-F2: goalApprovalReconciliation is required evidence; omission and malformed facts fail closed', () => {
  // Omission must not silently evaluate as ok/pass.
  const missing = makeEvidence();
  delete missing.goalApprovalReconciliation;
  const missingReport = evaluateRestoreRehearsal(missing, NOW1);
  assertBlocked(missingReport, I.GOAL_APPROVAL_RECONCILIATION_MISSING);
  assert.equal(missingReport.checks.goalApprovals.ok, false);
  assert.equal(missingReport.checks.goalApprovals.evaluated, false);
  assert.equal(missingReport.checks.goalApprovals.pendingOwnerReconciliation, null);
  assert.equal(missingReport.verdict, 'blocked');

  const nulled = makeEvidence();
  nulled.goalApprovalReconciliation = null;
  assertBlocked(evaluateRestoreRehearsal(nulled, NOW1), I.GOAL_APPROVAL_RECONCILIATION_MISSING);

  // A wrong schema or malformed shape is an invalid, blocking fact.
  const wrongSchema = makeEvidence();
  wrongSchema.goalApprovalReconciliation.schema = 'shall.something-else.v1';
  assertBlocked(evaluateRestoreRehearsal(wrongSchema, NOW1), I.GOAL_APPROVAL_RECONCILIATION_INVALID);

  const badCount = makeEvidence();
  badCount.goalApprovalReconciliation.pendingDecisions = '0';
  assertBlocked(evaluateRestoreRehearsal(badCount, NOW1), I.GOAL_APPROVAL_RECONCILIATION_INVALID);

  const badGoals = makeEvidence();
  badGoals.goalApprovalReconciliation.pendingGoals = [{ goalId: 42, scopes: ['dispatch'] }];
  assertBlocked(evaluateRestoreRehearsal(badGoals, NOW1), I.GOAL_APPROVAL_RECONCILIATION_INVALID);

  const badScopes = makeEvidence();
  badScopes.goalApprovalReconciliation.pendingGoals = [{ goalId: 'goal-1', scopes: [7] }];
  assertBlocked(evaluateRestoreRehearsal(badScopes, NOW1), I.GOAL_APPROVAL_RECONCILIATION_INVALID);
});

test('W694: pending approved goal_approvals reconciliation blocks the drill; zero pending explicit evidence passes', () => {
  const clean = evaluateRestoreRehearsal(makeEvidence(), NOW1);
  assert.equal(clean.verdict, 'pass');
  assert.deepEqual(clean.blockers, []);
  assert.equal(clean.checks.goalApprovals.evaluated, true);
  assert.equal(clean.checks.goalApprovals.ok, true);
  assert.equal(clean.checks.goalApprovals.pendingOwnerReconciliation, false);
  assert.equal(clean.checks.goalApprovals.pendingDecisions, 0);
  assert.deepEqual(clean.checks.goalApprovals.pendingGoalIds, []);

  const pending = makeEvidence();
  pending.goalApprovalReconciliation = {
    schema: RESTORE_DRILL_GOAL_APPROVAL_RECONCILIATION_SCHEMA,
    pendingOwnerReconciliation: true,
    pendingDecisions: 2,
    pendingGoals: [
      { goalId: 'goal-draft', scopes: ['dispatch'] },
      { goalId: 'goal-paused', scopes: ['resume', 'complete'] },
    ],
  };
  const report = evaluateRestoreRehearsal(pending, NOW1);
  assertBlocked(report, I.GOAL_APPROVALS_PENDING_OWNER_RECONCILIATION);
  assert.equal(report.checks.goalApprovals.ok, false);
  assert.equal(report.checks.goalApprovals.evaluated, true);
  assert.equal(report.checks.goalApprovals.pendingOwnerReconciliation, true);
  assert.equal(report.checks.goalApprovals.pendingDecisions, 2);
  assert.deepEqual(report.checks.goalApprovals.pendingGoalIds, ['goal-draft', 'goal-paused']);
  const blocker = report.blockers.find((entry) => entry.code === I.GOAL_APPROVALS_PENDING_OWNER_RECONCILIATION);
  assert.equal(blocker.details.pendingDecisions, 2);
  assert.deepEqual(blocker.details.pendingGoalIds, ['goal-draft', 'goal-paused']);

  // Even a contradictory fact fails closed: no pending flag but non-zero counts.
  const contradictory = makeEvidence();
  contradictory.goalApprovalReconciliation = {
    schema: RESTORE_DRILL_GOAL_APPROVAL_RECONCILIATION_SCHEMA,
    pendingOwnerReconciliation: false,
    pendingDecisions: 1,
    pendingGoals: [{ goalId: 'goal-x', scopes: ['resume'] }],
  };
  const contradictoryReport = evaluateRestoreRehearsal(contradictory, NOW1);
  assertBlocked(contradictoryReport, I.GOAL_APPROVALS_PENDING_OWNER_RECONCILIATION);
  assert.equal(contradictoryReport.checks.goalApprovals.pendingOwnerReconciliation, true);
});

test('R02-RESTORE-REAPPROVAL: the optional restoreEpoch (goal-approval watermark) is carried and validated; malformed epochs fail closed', () => {
  // Facts produced before the epoch existed (and bare unit-test evidence) stay
  // valid evidence: the field is optional, and a missing epoch is reported as null.
  const legacy = evaluateRestoreRehearsal(makeEvidence(), NOW1);
  assert.equal(legacy.verdict, 'pass');
  assert.equal(legacy.checks.goalApprovals.restoreEpoch, null);

  // A clean fact with the sealed watermark passes and reports it.
  const withEpoch = makeEvidence();
  withEpoch.goalApprovalReconciliation.restoreEpoch = 7;
  const clean = evaluateRestoreRehearsal(withEpoch, NOW1);
  assert.equal(clean.verdict, 'pass');
  assert.equal(clean.checks.goalApprovals.restoreEpoch, 7);
  assert.equal(clean.checks.goalApprovals.evaluated, true);

  // A pending fact with an epoch still blocks (pending semantics are unchanged).
  const pending = makeEvidence();
  pending.goalApprovalReconciliation = {
    schema: RESTORE_DRILL_GOAL_APPROVAL_RECONCILIATION_SCHEMA,
    pendingOwnerReconciliation: true,
    pendingDecisions: 1,
    pendingGoals: [{ goalId: 'goal-paused', scopes: ['resume'] }],
    restoreEpoch: 7,
  };
  const pendingReport = evaluateRestoreRehearsal(pending, NOW1);
  assertBlocked(pendingReport, I.GOAL_APPROVALS_PENDING_OWNER_RECONCILIATION);
  assert.equal(pendingReport.checks.goalApprovals.restoreEpoch, 7);

  for (const bad of [-1, 1.5, '7', null, Number.MAX_SAFE_INTEGER + 1]) {
    const evidence = makeEvidence();
    evidence.goalApprovalReconciliation.restoreEpoch = bad;
    const report = evaluateRestoreRehearsal(evidence, NOW1);
    assertBlocked(report, I.GOAL_APPROVAL_RECONCILIATION_INVALID);
    assert.equal(report.checks.goalApprovals.evaluated, false);
    assert.equal(report.checks.goalApprovals.restoreEpoch, null);
  }
});
