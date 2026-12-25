// C4-SLICE — owner-only GET consolidated backup / restore-recovery readiness
// diagnostics over the already-persisted backup ledger, legacy full-DB backup
// rows and persisted restore/recovery drill rows.
//
// Synthetic only: in-memory SQLite fixtures, a temp SQLite runtime under
// tmpdir, a loopback test IdP, an injected clock and invented values. No real
// owner data, credential, Keychain, network, deploy, backup, restore or
// mutation is involved.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

import { createApp } from '../src/app.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import { canonicalJson } from '../../../packages/shall-backup/src/encryptedBackup.js';
import {
  RECOVERY_DIAGNOSTICS_SCHEMA,
  RECOVERY_DIAGNOSTICS_VERSION,
  RECOVERY_DIAGNOSTICS_PATH,
  RECOVERY_DIAGNOSTICS_DEFAULT_LIMIT,
  RECOVERY_DIAGNOSTICS_MAX_LIMIT,
  RECOVERY_BACKUP_STATE_KEY,
  RECOVERY_BACKUP_STATE_SCHEMA,
  RECOVERY_BACKUP_STATE_VERSION,
  RECOVERY_BACKUP_STALE_MS,
  RECOVERY_RESTORE_STALE_MS,
  RECOVERY_STAGING_STALE_MS,
  RECOVERY_DIAGNOSTICS_ERROR_CODES,
  buildRecoveryDiagnostics,
  parseRecoveryDiagnosticsLimit,
  parseRecoveryDiagnosticsQuery,
  readRecoveryDiagnosticsSnapshot,
} from '../src/recoveryDiagnostics.js';

const T = Date.parse('2026-12-25T10:00:00.000Z');
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const iso = (ms) => new Date(ms).toISOString();
const sha256Hex = (value) => createHash('sha256').update(value, 'utf8').digest('hex');

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function tableNames(db) {
  return db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all().map((row) => row.name);
}

function dumpSqlite(db) {
  const out = {};
  for (const name of tableNames(db)) {
    out[name] = db.prepare(`SELECT * FROM "${name.replace(/"/g, '""')}" ORDER BY rowid`).all();
  }
  return JSON.stringify(out);
}

// ---------------------------------------------------------------------------
// Synthetic fixture builders (same shapes the real C4 runtime persists).
// ---------------------------------------------------------------------------

function emptySecurity() {
  return { epochs: { access: 0, device: 0, publication: 0 }, revoked: [], published: [] };
}

function backupStateDoc({ backups = [], staging = [], security = emptySecurity(), retention = null, savedAt = iso(T) } = {}) {
  const content = { backups, staging, security, retention };
  return {
    schema: RECOVERY_BACKUP_STATE_SCHEMA,
    version: RECOVERY_BACKUP_STATE_VERSION,
    savedAt,
    digest: sha256Hex(canonicalJson(content)),
    ...content,
  };
}

function backupRecord(overrides = {}) {
  return {
    id: 'v7b_synthetic_alpha',
    createdAt: iso(T - 2 * HOUR),
    archiveFile: 'SYNTHETIC_ARCHIVE_FILE_SENTINEL.shallenc',
    archiveSha256: 'a'.repeat(64),
    bytes: 4096,
    manifest: {
      files: [{ path: 'SYNTHETIC_PROFILE_PATH_SENTINEL.txt', size: 10 }],
      accountId: 'SYNTHETIC_ACCOUNT_SENTINEL',
    },
    sources: ['settings', 'safe-snapshot'],
    losses: [{ path: 'SYNTHETIC_LOSS_PATH_SENTINEL', reason: 'SYNTHETIC_LOSS_REASON_SENTINEL' }],
    idempotencyKey: 'SYNTHETIC_IDEMPOTENCY_SENTINEL',
    requestFingerprint: 'b'.repeat(64),
    ...overrides,
  };
}

function stagingMeta(overrides = {}) {
  return {
    stagingId: 'stg_00000000000000000001',
    archiveId: 'v7b_synthetic_alpha',
    createdAt: iso(T - 3 * HOUR),
    baseFingerprint: 'c'.repeat(64),
    selection: null,
    replacePaths: [],
    overwriteExisting: false,
    stagedFileCount: 2,
    preservedFileCount: 1,
    committedAt: iso(T - 2 * HOUR),
    ...overrides,
  };
}

function readerDb() {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE workforce_settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at TEXT NOT NULL DEFAULT '');
    CREATE TABLE backups (id TEXT PRIMARY KEY, ts TEXT NOT NULL DEFAULT '', destination TEXT NOT NULL, manifest_json TEXT NOT NULL, size_bytes INTEGER, integrity_hash TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'completed');
    CREATE TABLE recovery_tests (id TEXT PRIMARY KEY, backup_id TEXT NOT NULL, started_at TEXT NOT NULL, finished_at TEXT, result_json TEXT);
    CREATE TABLE devices (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, name TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'pending_enrollment', revoked_at TEXT, os TEXT);
  `);
  return db;
}

function putState(db, doc, updatedAt = iso(T)) {
  db.prepare('INSERT OR REPLACE INTO workforce_settings (key, value_json, updated_at) VALUES (?,?,?)')
    .run(RECOVERY_BACKUP_STATE_KEY, JSON.stringify(doc), updatedAt);
}

function insertLegacyBackup(db, { id, ts, status = 'completed', sizeBytes = 1000, integrityHash = 'd'.repeat(64) }) {
  db.prepare('INSERT INTO backups (id, ts, destination, manifest_json, integrity_hash, size_bytes, status) VALUES (?,?,?,?,?,?,?)')
    .run(id, ts, 'SYNTHETIC_DESTINATION_SENTINEL', '{"fixture":true}', integrityHash, sizeBytes, status);
}

function insertRecoveryTest(db, { id, backupId = 'bk_synthetic_a', startedAt, finishedAt, resultJson }) {
  db.prepare('INSERT INTO recovery_tests (id, backup_id, started_at, finished_at, result_json) VALUES (?,?,?,?,?)')
    .run(id, backupId, startedAt, finishedAt ?? null, resultJson ?? null);
}

/** A healthy synthetic snapshot that must project with zero findings at T. */
function healthySnapshotDb() {
  const db = readerDb();
  const doc = backupStateDoc({
    backups: [
      backupRecord({ id: 'v7b_synthetic_beta', createdAt: iso(T - 1 * HOUR), bytes: 2048, archiveSha256: 'e'.repeat(64) }),
      backupRecord({ id: 'v7b_synthetic_alpha', createdAt: iso(T - 2 * HOUR), bytes: 4096 }),
    ],
    staging: [stagingMeta()],
    security: {
      epochs: { access: 2, device: 1, publication: 0 },
      revoked: [{ id: 'device:synthetic_revoked', subject: 'SYNTHETIC_SUBJECT_SENTINEL' }],
      published: [],
    },
    retention: { keepLast: 5, keepDays: 30, appliedAt: iso(T - 1 * HOUR), removedCount: 0 },
  });
  putState(db, doc);
  insertLegacyBackup(db, { id: 'bk_synthetic_a', ts: iso(T - 1 * HOUR), sizeBytes: 1024 });
  insertRecoveryTest(db, {
    id: 'rt_synthetic_ok', startedAt: iso(T - 2 * HOUR), finishedAt: iso(T - 1 * HOUR),
    resultJson: JSON.stringify({ ok: true, method: 'SYNTHETIC_RESULT_JSON_SENTINEL' }),
  });
  return db;
}

// ---------------------------------------------------------------------------
// 1. Pure projection: healthy evidence is nominal, content-free, deterministic
//    and leaves the SQLite footprint byte-identical.
// ---------------------------------------------------------------------------

test('C4 recovery diagnostics: healthy persisted evidence projects nominally, content-free and deterministically', () => {
  const db = healthySnapshotDb();
  try {
    const before = dumpSqlite(db);
    const snapshot = readRecoveryDiagnosticsSnapshot(db);
    assert.equal(dumpSqlite(db), before, 'the snapshot reader must not change any row or create a table');

    assert.equal(snapshot.tablesReadable, true);
    assert.equal(snapshot.state.present, true);
    assert.equal(snapshot.state.available, true);
    assert.equal(snapshot.state.schemaVerified, true);
    assert.equal(snapshot.state.digestVerified, true);
    assert.equal(snapshot.state.savedAt, iso(T));
    assert.equal(snapshot.state.code, null);

    const report = buildRecoveryDiagnostics({ now: T, snapshot });
    assert.equal(report.schema, RECOVERY_DIAGNOSTICS_SCHEMA);
    assert.equal(report.version, RECOVERY_DIAGNOSTICS_VERSION);
    assert.deepEqual(report.route, { method: 'GET', path: RECOVERY_DIAGNOSTICS_PATH });
    assert.equal(report.readOnly, true);
    assert.equal(report.advisoryOnly, true);
    assert.equal(report.actionsAvailable, false);
    assert.deepEqual(report.automaticActions, []);
    assert.equal(report.asOf, iso(T));
    assert.equal(report.nowMs, T);
    assert.equal(report.limits.limit, RECOVERY_DIAGNOSTICS_DEFAULT_LIMIT);
    assert.equal(report.limits.maxLimit, RECOVERY_DIAGNOSTICS_MAX_LIMIT);
    assert.equal(report.limits.truncated, false);
    assert.deepEqual(report.limits.truncatedLists, []);

    assert.equal(report.summary.status, 'nominal');
    assert.equal(report.summary.findingCount, 0);
    assert.deepEqual(report.findings, []);
    assert.deepEqual(report.recommendedOwnerActions, []);
    assert.deepEqual(report.summary.bySeverity, { critical: 0, warning: 0, info: 0 });
    assert.equal(report.summary.encryptedBackupCount, 2);
    assert.equal(report.summary.pendingStagingCount, 0);
    assert.equal(report.summary.legacyBackupCount, 1);
    assert.equal(report.summary.verifiedRestoreDrillAt, iso(T - 1 * HOUR));

    assert.equal(report.state.available, true);
    assert.equal(report.state.digestVerified, true);
    assert.equal(report.state.code, null);

    // encrypted backup ledger counts (no manifest/path/account content)
    assert.equal(report.backup.count, 2);
    assert.equal(report.backup.duplicateIds, 0);
    assert.equal(report.backup.totalBytes, 6144);
    assert.equal(report.backup.missingArchiveSha256, 0);
    assert.equal(report.backup.latestCreatedAt, iso(T - 1 * HOUR));
    assert.equal(report.backup.latestAgeMs, 1 * HOUR);
    assert.equal(report.backup.oldestCreatedAt, iso(T - 2 * HOUR));
    assert.deepEqual(report.backup.bySource, {
      attachments: 0, 'game-projects': 0, previews: 0, 'safe-snapshot': 2, settings: 2,
    });
    assert.equal(report.backup.recent.length, 2);
    assert.equal(report.backup.recent[0].id, 'v7b_synthetic_beta');
    assert.equal(report.backup.recent[0].ageMs, 1 * HOUR);
    assert.equal(report.backup.recent[1].id, 'v7b_synthetic_alpha');
    assert.equal(report.backup.recent[1].sourceCount, 2);
    assert.equal(report.backup.recent[1].manifestFileCount, 1);
    assert.equal(report.backup.recent[1].lossCount, 1);
    assert.equal(report.backup.recent[1].archiveSha256Present, true);

    // staging: one committed session, no pending leftovers
    assert.equal(report.staging.total, 1);
    assert.equal(report.staging.pending, 0);
    assert.equal(report.staging.committed, 1);
    assert.equal(report.staging.stalePending, 0);
    assert.equal(report.staging.recent[0].committed, true);

    // security / retention are counts only
    assert.deepEqual(report.security.epochs, { access: 2, device: 1, publication: 0 });
    assert.equal(report.security.epochTotal, 3);
    assert.equal(report.security.revokedCount, 1);
    assert.equal(report.security.publishedCount, 0);
    assert.equal(report.security.revokedDeviceRows, 0);
    assert.equal(report.retention.configured, true);
    assert.equal(report.retention.keepLast, 5);
    assert.equal(report.retention.keepDays, 30);
    assert.equal(report.retention.removedCount, 0);

    // legacy full-DB backups table
    assert.equal(report.legacyBackups.tablePresent, true);
    assert.equal(report.legacyBackups.total, 1);
    assert.equal(report.legacyBackups.completed, 1);
    assert.equal(report.legacyBackups.failed, 0);
    assert.equal(report.legacyBackups.totalBytes, 1024);
    assert.equal(report.legacyBackups.latestAt, iso(T - 1 * HOUR));
    assert.equal(report.legacyBackups.missingIntegrityHash, 0);
    assert.equal(report.legacyBackups.recent.length, 1);
    assert.equal(report.legacyBackups.recent[0].id, 'bk_synthetic_a');
    assert.equal(report.legacyBackups.recent[0].integrityHashPresent, true);

    // persisted recovery/rehearsal drill rows
    assert.equal(report.recoveryDrills.tablePresent, true);
    assert.equal(report.recoveryDrills.totalRows, 1);
    assert.equal(report.recoveryDrills.ok, 1);
    assert.equal(report.recoveryDrills.failed, 0);
    assert.equal(report.recoveryDrills.synthetic, 0);
    assert.equal(report.recoveryDrills.invalidResult, 0);
    assert.equal(report.recoveryDrills.latestVerifiedAt, iso(T - 1 * HOUR));
    assert.equal(report.recoveryDrills.latestVerifiedAgeMs, 1 * HOUR);
    assert.equal(report.recoveryDrills.recent[0].backupId, 'bk_synthetic_a');
    assert.equal(report.recoveryDrills.recent[0].ok, true);
    assert.equal(report.recoveryDrills.recent[0].synthetic, false);

    // content-free: sentinels living inside persisted metadata never leak
    const text = JSON.stringify(report);
    for (const secret of [
      'SYNTHETIC_ARCHIVE_FILE_SENTINEL', 'SYNTHETIC_PROFILE_PATH_SENTINEL', 'SYNTHETIC_ACCOUNT_SENTINEL',
      'SYNTHETIC_LOSS_PATH_SENTINEL', 'SYNTHETIC_LOSS_REASON_SENTINEL', 'SYNTHETIC_IDEMPOTENCY_SENTINEL',
      'SYNTHETIC_SUBJECT_SENTINEL', 'SYNTHETIC_RESULT_JSON_SENTINEL', 'SYNTHETIC_DESTINATION_SENTINEL',
      'a'.repeat(64), 'e'.repeat(64), 'd'.repeat(64),
    ]) {
      assert.equal(text.includes(secret), false, `response must not echo ${secret.slice(0, 48)}`);
    }
    for (const forbiddenKey of ['"manifest"', '"archiveFile"', '"result_json"', '"archiveSha256"', '"destination"']) {
      assert.equal(text.includes(forbiddenKey), false, `response must not carry a ${forbiddenKey} field`);
    }
    assert.equal(Object.keys(report.backup.recent[0]).some((key) => key.includes('path')), false);

    // deterministic for the same snapshot clock, and pure from a fresh read
    const again = buildRecoveryDiagnostics({ now: T, snapshot: readRecoveryDiagnosticsSnapshot(db) });
    assert.deepEqual(again, report);
    assert.equal(dumpSqlite(db), before, 'building the projection must not write anything');
  } finally {
    db.close();
  }
});

// ---------------------------------------------------------------------------
// 2. Anomalies: fixed-code findings, severities, recommendations and bounded
//    lists / truncation.
// ---------------------------------------------------------------------------

test('C4 recovery diagnostics: anomalies surface as fixed-code findings with severity ordering and bounded samples', () => {
  const db = readerDb();
  try {
    const doc = backupStateDoc({
      backups: [
        backupRecord({ id: 'v7b_stale_a', createdAt: iso(T - 10 * DAY), archiveSha256: '' }),
        backupRecord({ id: 'v7b_stale_b', createdAt: iso(T - 9 * DAY) }),
        backupRecord({ id: 'v7b_stale_b', createdAt: iso(T - 9 * DAY) }),
        backupRecord({ id: 'v7b_bad_time', createdAt: 'not-a-timestamp' }),
      ],
      staging: [
        stagingMeta({ stagingId: 'stg_00000000000000000002', committedAt: null, createdAt: iso(T - 1 * HOUR), archiveId: 'v7b_stale_a' }),
        stagingMeta({ stagingId: 'stg_00000000000000000003', committedAt: null, createdAt: iso(T - 2 * DAY), archiveId: 'v7b_missing_archive' }),
        stagingMeta({ stagingId: 'stg_00000000000000000004', committedAt: iso(T - 2 * HOUR) }),
        null,
      ],
      security: { epochs: { access: 1, device: 0, publication: 0 }, revoked: [{ id: 'device:x', subject: 'subject' }], published: [] },
      retention: null,
    });
    putState(db, doc);
    // revoked device row: counted (info), never its identifier
    db.prepare("INSERT INTO devices (id, user_id, name, state, revoked_at) VALUES (?,?,?,?,?)")
      .run('dev_synthetic_revoked', 'user_synthetic', 'SYNTHETIC_DEVICE_NAME_SENTINEL', 'revoked', iso(T - 5 * DAY));
    insertLegacyBackup(db, { id: 'bk_synthetic_done', ts: iso(T - 20 * DAY), status: 'completed' });
    insertLegacyBackup(db, { id: 'bk_synthetic_failed', ts: iso(T - 5 * DAY), status: 'failed', integrityHash: '' });
    insertLegacyBackup(db, { id: 'bk_synthetic_pending', ts: iso(T - 4 * DAY), status: 'running', integrityHash: 'f'.repeat(64) });
    insertRecoveryTest(db, { id: 'rt1', backupId: 'bk_synthetic_done', startedAt: iso(T - 2 * HOUR), finishedAt: iso(T - 1 * HOUR), resultJson: JSON.stringify({ ok: false }) });
    insertRecoveryTest(db, { id: 'rt2', backupId: 'bk_synthetic_done', startedAt: iso(T - 40 * DAY), finishedAt: iso(T - 40 * DAY), resultJson: JSON.stringify({ ok: true }) });
    insertRecoveryTest(db, { id: 'rt3', backupId: 'bk_synthetic_done', startedAt: iso(T - 3 * HOUR), finishedAt: iso(T - 2 * HOUR), resultJson: JSON.stringify({ ok: true, synthetic: true }) });
    insertRecoveryTest(db, { id: 'rt4', backupId: 'bk_synthetic_done', startedAt: iso(T - 3 * HOUR), finishedAt: iso(T - 2 * HOUR), resultJson: '{not-json' });
    insertRecoveryTest(db, { id: 'rt5', backupId: 'bk_missing_legacy', startedAt: iso(T - 4 * HOUR), finishedAt: null, resultJson: JSON.stringify({ ok: true }) });

    const before = dumpSqlite(db);
    const snapshot = readRecoveryDiagnosticsSnapshot(db);
    const report = buildRecoveryDiagnostics({ now: T, limit: 1, snapshot });
    assert.equal(dumpSqlite(db), before, 'no write while reading/classifying');

    const codes = report.findings.map((finding) => finding.code);
    for (const expected of [
      'encrypted_backup_stale', 'backup_timestamp_invalid', 'backup_integrity_reference_missing',
      'backup_id_duplicate', 'backup_state_entry_malformed', 'restore_staging_pending',
      'restore_staging_stale', 'restore_staging_archive_missing', 'revoked_devices_present',
      'backup_retention_unset', 'legacy_backup_not_completed', 'legacy_backup_integrity_missing',
      'restore_drill_failed', 'restore_drill_stale', 'restore_drill_synthetic_ignored',
      'recovery_test_result_invalid', 'recovery_test_unknown_backup',
    ]) {
      assert.ok(codes.includes(expected), `expected finding code ${expected}`);
    }

    assert.equal(report.summary.status, 'attention');
    assert.equal(report.summary.bySeverity.critical, 1, 'only restore_drill_failed is critical');
    assert.ok(report.summary.bySeverity.warning > 0);
    assert.ok(report.summary.bySeverity.info > 0);
    // severity ordering: critical first, then warning, then info; code sorted inside a severity
    const rank = { critical: 2, warning: 1, info: 0 };
    for (let i = 1; i < report.findings.length; i += 1) {
      const a = report.findings[i - 1]; const b = report.findings[i];
      assert.ok(rank[a.severity] > rank[b.severity] || (rank[a.severity] === rank[b.severity] && a.code <= b.code));
    }
    assert.equal(report.findings[0].code, 'restore_drill_failed');
    assert.equal(report.findings[0].automaticAction, 'none');
    assert.equal(report.findings[0].recommendation.code, 'review_restore_drills');
    assert.ok(report.recommendedOwnerActions.length > 0);
    assert.ok(report.recommendedOwnerActions.every((action) => action.automatic === false));
    assert.equal(new Set(report.recommendedOwnerActions.map((action) => action.code)).size, report.recommendedOwnerActions.length, 'each recommended owner action appears once');

    // counters stay exact while every returned list is capped by limit
    assert.equal(report.backup.count, 4);
    assert.equal(report.backup.duplicateIds, 1);
    assert.equal(report.backup.missingCreatedAt, 1);
    assert.equal(report.backup.missingArchiveSha256, 1);
    assert.equal(report.backup.recent.length, 1);
    assert.equal(report.backup.recent[0].id, 'v7b_stale_b');
    assert.equal(report.staging.total, 4);
    assert.equal(report.staging.malformedRecords, 1);
    assert.equal(report.staging.pending, 2);
    assert.equal(report.staging.committed, 1);
    assert.equal(report.staging.stalePending, 1);
    assert.equal(report.staging.pendingMissingArchive, 1);
    assert.equal(report.staging.recent.length, 1);
    assert.equal(report.staging.recent[0].stagingId, 'stg_00000000000000000003', 'oldest pending staging first');
    assert.equal(report.legacyBackups.total, 3);
    assert.equal(report.legacyBackups.completed, 1);
    assert.equal(report.legacyBackups.failed, 1);
    assert.equal(report.legacyBackups.other, 1);
    assert.equal(report.legacyBackups.missingIntegrityHash, 1);
    assert.equal(report.legacyBackups.recent.length, 1);
    assert.equal(report.recoveryDrills.totalRows, 5);
    assert.equal(report.recoveryDrills.completed, 4);
    assert.equal(report.recoveryDrills.unfinished, 1);
    assert.equal(report.recoveryDrills.ok, 1);
    assert.equal(report.recoveryDrills.failed, 1);
    assert.equal(report.recoveryDrills.synthetic, 1);
    assert.equal(report.recoveryDrills.invalidResult, 1);
    assert.equal(report.recoveryDrills.orphanBackupReferences, 1);
    assert.equal(report.recoveryDrills.latestVerifiedAt, iso(T - 40 * DAY));
    assert.equal(report.recoveryDrills.latestFailedAt, iso(T - 1 * HOUR));
    assert.equal(report.recoveryDrills.latestAt, iso(T - 1 * HOUR));
    assert.equal(report.recoveryDrills.recent.length, 1);
    assert.equal(report.recoveryDrills.scanTruncated, false);

    assert.equal(report.limits.limit, 1);
    assert.equal(report.limits.truncated, true);
    for (const name of ['backup.recent', 'staging.recent', 'legacyBackups.recent', 'recoveryDrills.recent']) {
      assert.ok(report.limits.truncatedLists.includes(name), `truncatedLists must name ${name}`);
    }

    // the max limit returns the same counters and no truncation when enough room
    const wide = buildRecoveryDiagnostics({ now: T, limit: RECOVERY_DIAGNOSTICS_MAX_LIMIT, snapshot });
    assert.equal(wide.limits.truncated, false);
    assert.deepEqual(wide.limits.truncatedLists, []);
    assert.equal(wide.backup.recent.length, 4);
    assert.equal(wide.legacyBackups.recent.length, 3);
    assert.equal(wide.recoveryDrills.recent.length, 5);
    assert.equal(wide.summary.bySeverity.critical, report.summary.bySeverity.critical);
    assert.equal(wide.summary.findingCount, report.summary.findingCount);

    // content-free even with anomalies: no device name, raw result json or path
    const text = JSON.stringify(report);
    for (const secret of ['SYNTHETIC_DEVICE_NAME_SENTINEL', 'SYNTHETIC_PROFILE_PATH_SENTINEL', 'not-json', 'rt1', 'rt2']) {
      assert.equal(text.includes(secret), false, `must not echo ${secret}`);
    }
  } finally {
    db.close();
  }
});

// ---------------------------------------------------------------------------
// 3. Ledger integrity: missing / unreadable / schema / shape / digest
//    mismatch never echo raw state and never write.
// ---------------------------------------------------------------------------

test('C4 recovery diagnostics: a missing or tampered backup ledger fails closed with fixed codes and no write', () => {
  // a database with no tables at all stays untouched (no lazy table creation)
  const empty = new DatabaseSync(':memory:');
  try {
    const before = dumpSqlite(empty);
    const snapshot = readRecoveryDiagnosticsSnapshot(empty);
    assert.equal(dumpSqlite(empty), before);
    assert.equal(snapshot.state.present, false);
    assert.equal(snapshot.state.available, false);
    assert.equal(snapshot.state.code, 'backup_state_missing');
    const report = buildRecoveryDiagnostics({ now: T, snapshot });
    assert.equal(report.state.available, false);
    assert.equal(report.backup, null);
    assert.equal(report.staging, null);
    assert.equal(report.security, null);
    assert.equal(report.retention, null);
    assert.ok(report.findings.some((finding) => finding.code === 'backup_state_missing' && finding.severity === 'warning'));
    assert.equal(report.summary.encryptedBackupCount, null);
  } finally {
    empty.close();
  }

  const db = readerDb();
  try {
    // no ledger row yet
    let snapshot = readRecoveryDiagnosticsSnapshot(db);
    assert.equal(snapshot.state.code, 'backup_state_missing');
    let report = buildRecoveryDiagnostics({ now: T, snapshot });
    assert.equal(report.summary.status, 'attention');
    assert.ok(report.findings.some((finding) => finding.code === 'backup_state_missing'));

    // malformed JSON
    putState(db, { invalid: true });
    db.prepare('UPDATE workforce_settings SET value_json = ? WHERE key = ?').run('{not-json', RECOVERY_BACKUP_STATE_KEY);
    snapshot = readRecoveryDiagnosticsSnapshot(db);
    assert.equal(snapshot.state.code, 'backup_state_unreadable');

    // schema mismatch
    const good = backupStateDoc({ backups: [backupRecord()], staging: [] });
    putState(db, { ...good, schema: 'shall.v7Backup.state.v0' });
    snapshot = readRecoveryDiagnosticsSnapshot(db);
    assert.equal(snapshot.state.code, 'backup_state_schema_mismatch');
    assert.equal(snapshot.state.schemaVerified, false);

    // shape invalid (arrays replaced) — digest is recomputed for that shape
    const badShape = { ...good, backups: 'not-an-array' };
    putState(db, badShape);
    snapshot = readRecoveryDiagnosticsSnapshot(db);
    assert.equal(snapshot.state.code, 'backup_state_shape_invalid');

    // digest mismatch: state contents are NOT projected
    putState(db, { ...good, digest: '0'.repeat(64) });
    const before = dumpSqlite(db);
    snapshot = readRecoveryDiagnosticsSnapshot(db);
    assert.equal(snapshot.state.present, true);
    assert.equal(snapshot.state.available, false);
    assert.equal(snapshot.state.schemaVerified, true);
    assert.equal(snapshot.state.digestVerified, false);
    assert.equal(snapshot.state.code, 'backup_state_digest_mismatch');
    assert.equal(snapshot.state.backups.length, 0, 'tampered contents are never handed to the builder');
    report = buildRecoveryDiagnostics({ now: T, snapshot });
    assert.equal(report.summary.status, 'attention');
    assert.equal(report.backup, null);
    assert.ok(report.findings.some((finding) => finding.code === 'backup_state_integrity_failed' && finding.severity === 'critical'));
    const text = JSON.stringify(report);
    assert.equal(text.includes('0'.repeat(64)), false, 'the digest value is never echoed');
    assert.equal(text.includes('v7b_synthetic_alpha'), false, 'tampered ledger ids are never echoed');
    assert.equal(dumpSqlite(db), before);

    // a valid digest over a structural validation is accepted again
    putState(db, good);
    snapshot = readRecoveryDiagnosticsSnapshot(db);
    assert.equal(snapshot.state.available, true);
    assert.equal(snapshot.state.digestVerified, true);
    // but with no legacy/drill rows the honest findings are present
    report = buildRecoveryDiagnostics({ now: T, snapshot });
    assert.ok(report.findings.some((finding) => finding.code === 'restore_drill_not_recorded'));
  } finally {
    db.close();
  }
});

// ---------------------------------------------------------------------------
// 4. Strict query parsing: only one optional integer limit, fixed codes.
// ---------------------------------------------------------------------------

test('C4 recovery diagnostics: strict query parsing uses fixed codes for unknown, duplicate and malformed input', () => {
  assert.equal(parseRecoveryDiagnosticsLimit(undefined), RECOVERY_DIAGNOSTICS_DEFAULT_LIMIT);
  assert.equal(parseRecoveryDiagnosticsLimit('1'), 1);
  assert.equal(parseRecoveryDiagnosticsLimit(String(RECOVERY_DIAGNOSTICS_MAX_LIMIT)), RECOVERY_DIAGNOSTICS_MAX_LIMIT);
  for (const raw of ['0', '51', '101', 'abc', '1.5', '', '-1', '01', ' 1', '1 ']) {
    assert.equal(parseRecoveryDiagnosticsLimit(raw), null, `limit ${JSON.stringify(raw)} must be rejected`);
  }

  let parsed = parseRecoveryDiagnosticsQuery(new URLSearchParams(''));
  assert.deepEqual(parsed, { ok: true, limit: RECOVERY_DIAGNOSTICS_DEFAULT_LIMIT });
  parsed = parseRecoveryDiagnosticsQuery(new URLSearchParams('limit=7'));
  assert.deepEqual(parsed, { ok: true, limit: 7 });
  parsed = parseRecoveryDiagnosticsQuery(new URLSearchParams('limit=0'));
  assert.deepEqual(parsed, { ok: false, code: RECOVERY_DIAGNOSTICS_ERROR_CODES.invalidLimit });
  for (const query of ['limit=1&limit=2', 'foo=1', 'limit=1&foo=2', 'now=0', 'ownerId=attacker', 'limit=1&ownerId=attacker']) {
    assert.deepEqual(parseRecoveryDiagnosticsQuery(new URLSearchParams(query)),
      { ok: false, code: RECOVERY_DIAGNOSTICS_ERROR_CODES.invalidQuery }, query);
  }
  assert.deepEqual(parseRecoveryDiagnosticsQuery(null), { ok: false, code: RECOVERY_DIAGNOSTICS_ERROR_CODES.invalidQuery });
});

test('C4 recovery diagnostics: builder/reader input validation rejects malformed args with Range/Type errors', () => {
  const db = healthySnapshotDb();
  try {
    const snapshot = readRecoveryDiagnosticsSnapshot(db);
    for (const bad of [0, -1, 51, 1.5, '5', null]) {
      assert.throws(() => buildRecoveryDiagnostics({ now: T, limit: bad, snapshot }), RangeError);
    }
    for (const badNow of [-1, NaN, Infinity, '0']) {
      assert.throws(() => buildRecoveryDiagnostics({ now: badNow, snapshot }), RangeError);
    }
    assert.throws(() => buildRecoveryDiagnostics({ now: T, snapshot: null }), TypeError);
    assert.throws(() => readRecoveryDiagnosticsSnapshot(null), TypeError);
  } finally {
    db.close();
  }
});

// ---------------------------------------------------------------------------
// 5. Real createApp HTTP proof: central owner auth, GET-only, strict query,
//    deterministic read-only projection and no DB footprint mutation.
// ---------------------------------------------------------------------------

const CLIENT_ID = '1234567890-w736c4.apps.googleusercontent.com';
// Synthetic, non-live local test IdP secret (assembled from parts).
const CLIENT_SECRET = ['w736', 'c4', 'test-only-secret'].join('-');
const REDIRECT_URI = 'http://127.0.0.1:43176/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-owner-w736c4', email: 'w736c4-owner@example.invalid', email_verified: true,
  name: 'W736C4 Owner', picture: 'https://example.invalid/w736c4-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-second-w736c4', email: 'w736c4-second@example.invalid', email_verified: true,
  name: 'W736C4 Second', picture: 'https://example.invalid/w736c4-second.png',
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
      verifiedAt: new Date().toISOString(), method: 'w736c4-synthetic-test-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId, issuer: ISSUER, subject, idempotencyKey: `w736c4-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w736c4-synthetic-test-identity' },
  });
}

// Recovery footprint: every table's row count plus the full workforce_settings
// rows and audit_events. Auth session rows are only counted — the pre-existing
// auth layer slides session timestamps on every authenticated request.
function recoveryFootprint(db) {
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

    dir = mkdtempSync(join(tmpdir(), 'shall-c4-recovery-diagnostics-http-'));
    const clock = { now: T };
    runtime = createApp({
      dbPath: join(dir, 'runtime.sqlite'), dataDir: dir, autoStartScheduler: false,
      authTestIdp: provider, v7Now: () => clock.now, v7HostResourceFacts: () => ({}),
      v7WatchdogTickMs: 0,
      pluginConnectionVaultFactory: () => { throw new Error('W736C4 keychain-free test: plugin credential vault must never be created'); },
    });
    const { app, db, bootstrap } = runtime;

    await linkIdentity(runtime, { subject: OWNER_USER.sub });
    const owner = await signIn(app);
    const ownerRow = db.prepare('SELECT tenant_id FROM users WHERE id = ?').get(bootstrap.owner.id);
    db.prepare("INSERT INTO organizations (id, tenant_id, name) VALUES ('o_w736c4_second', ?, 'W736C4 Second Org')")
      .run(ownerRow.tenant_id);
    db.prepare("INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES ('u_w736c4_second', ?, ?, 'W736C4 Second', 'org_owner', 'active')")
      .run(ownerRow.tenant_id, SECOND_USER.email);
    db.prepare("INSERT INTO org_members (org_id, user_id, org_role) VALUES ('o_w736c4_second', 'u_w736c4_second', 'org_owner')").run();
    db.prepare("INSERT INTO workspaces (id, org_id, name) VALUES ('w_w736c4_second', 'o_w736c4_second', 'W736C4 Second Workspace')").run();
    await linkIdentity(runtime, { subject: SECOND_USER.sub, ownerUserId: 'u_w736c4_second' });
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

test('C4 recovery diagnostics HTTP: central owner auth, GET-only, strict query, deterministic read-only projection and no DB writes', async () => {
  await withAuthRuntime(async ({ app, db, clock, owner, second }) => {
    const path = RECOVERY_DIAGNOSTICS_PATH;

    // --- central auth gate + GET-only -------------------------------------
    let res = await httpCall(app, 'GET', path);
    assert.equal(res.status, 401);
    assert.equal(res.body.code, 'auth/not-signed-in');
    assert.equal(res.body.summary, undefined);

    res = await httpCall(app, 'GET', path, { cookie: second.cookie });
    assert.equal(res.status, 403);
    assert.equal(res.body.code, 'authz/route-not-wired');
    assert.equal(res.body.summary, undefined);

    res = await httpCall(app, 'POST', path, { cookie: second.cookie, body: {} });
    assert.equal(res.status, 403, 'non-owner is denied before any method branch');

    res = await httpCall(app, 'GET', path, { cookie: owner.cookie });
    assert.equal(res.status, 200, res.text.slice(0, 500));
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.body.schema, RECOVERY_DIAGNOSTICS_SCHEMA);
    assert.equal(res.body.version, RECOVERY_DIAGNOSTICS_VERSION);
    assert.equal(res.body.readOnly, true);
    assert.equal(res.body.advisoryOnly, true);
    assert.equal(res.body.actionsAvailable, false);
    assert.deepEqual(res.body.automaticActions, []);
    assert.equal(res.body.asOf, iso(T));
    assert.equal(res.body.nowMs, T);
    assert.equal(res.body.state.available, true, 'createApp persists a valid empty backup ledger at boot');
    assert.equal(res.body.state.digestVerified, true);
    assert.equal(res.body.limits.limit, RECOVERY_DIAGNOSTICS_DEFAULT_LIMIT);
    // a fresh runtime has no backup or restore drill yet: honest warnings, not a pass
    assert.ok(res.body.findings.some((finding) => finding.code === 'no_encrypted_backup_recorded'));
    assert.ok(res.body.findings.some((finding) => finding.code === 'restore_drill_not_recorded'));
    assert.equal(res.body.summary.status, 'attention');

    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      res = await httpCall(app, method, path, { cookie: owner.cookie, body: method === 'DELETE' ? undefined : {} });
      assert.equal(res.status, 404, `owner ${method} has no route (GET-only surface)`);
    }

    // --- strict query: fixed 400 codes and no report body -------------------
    for (const raw of ['0', '51', '101', 'abc', '1.5', '', '-1', '01']) {
      res = await httpCall(app, 'GET', `${path}?limit=${encodeURIComponent(raw)}`, { cookie: owner.cookie });
      assert.equal(res.status, 400, `limit ${JSON.stringify(raw)}`);
      assert.equal(res.body.code, RECOVERY_DIAGNOSTICS_ERROR_CODES.invalidLimit);
      assert.equal(res.body.error, `limit must be an integer from 1 to ${RECOVERY_DIAGNOSTICS_MAX_LIMIT}`);
      assert.equal(res.body.summary, undefined);
      assert.equal(res.body.schema, undefined);
    }
    for (const query of ['limit=1&limit=2', 'foo=1', 'limit=1&foo=2', 'now=0', 'ownerId=attacker',
      'limit=1&ownerId=attacker', 'automaticActions=approve', 'actor=owner']) {
      res = await httpCall(app, 'GET', `${path}?${query}`, { cookie: owner.cookie });
      assert.equal(res.status, 400, query);
      assert.equal(res.body.code, RECOVERY_DIAGNOSTICS_ERROR_CODES.invalidQuery, query);
      assert.equal(res.body.error, 'query may contain only a single optional limit parameter');
      assert.equal(res.body.summary, undefined);
    }

    res = await httpCall(app, 'GET', path, { cookie: owner.cookie, headers: { 'x-shall-owner-id': 'attacker', 'x-shall-role': 'owner' } });
    assert.equal(res.status, 400);
    assert.equal(res.body.code, 'principal/self-asserted-identity');

    // --- seed synthetic persisted evidence directly (no API action triggered) ---
    const seededDoc = backupStateDoc({
      backups: [
        backupRecord({ id: 'v7b_http_beta', createdAt: iso(T - 1 * HOUR), bytes: 2048, archiveSha256: 'e'.repeat(64) }),
        backupRecord({ id: 'v7b_http_alpha', createdAt: iso(T - 2 * HOUR), bytes: 4096 }),
      ],
      staging: [stagingMeta({ committedAt: iso(T - 2 * HOUR), createdAt: iso(T - 3 * HOUR) })],
      security: {
        epochs: { access: 2, device: 1, publication: 0 },
        revoked: [{ id: 'device:synthetic_revoked', subject: 'SYNTHETIC_SUBJECT_SENTINEL' }],
        published: [],
      },
      retention: { keepLast: 5, keepDays: 30, appliedAt: iso(T - 1 * HOUR), removedCount: 0 },
    });
    db.prepare('INSERT OR REPLACE INTO workforce_settings (key, value_json, updated_at) VALUES (?,?,?)')
      .run(RECOVERY_BACKUP_STATE_KEY, JSON.stringify(seededDoc), iso(T));
    db.prepare('INSERT INTO backups (id, ts, destination, manifest_json, integrity_hash, status) VALUES (?,?,?,?,?,?)')
      .run('bk_http_a', iso(T - 1 * HOUR), 'SYNTHETIC_DESTINATION_SENTINEL', '{"fixture":true}', 'd'.repeat(64), 'completed');
    db.prepare('INSERT INTO recovery_tests (id, backup_id, started_at, finished_at, result_json) VALUES (?,?,?,?,?)')
      .run('rt_http_a', 'bk_http_a', iso(T - 2 * HOUR), iso(T - 1 * HOUR), JSON.stringify({ ok: true, method: 'SYNTHETIC_RESULT_JSON_SENTINEL' }));
    db.prepare('INSERT INTO recovery_tests (id, backup_id, started_at, finished_at, result_json) VALUES (?,?,?,?,?)')
      .run('rt_http_b', 'bk_http_a', iso(T - 3 * HOUR), iso(T - 2 * HOUR), JSON.stringify({ ok: true, method: 'SYNTHETIC_RESULT_JSON_SENTINEL' }));

    const secrets = [
      'SYNTHETIC_ARCHIVE_FILE_SENTINEL', 'SYNTHETIC_PROFILE_PATH_SENTINEL', 'SYNTHETIC_ACCOUNT_SENTINEL',
      'SYNTHETIC_LOSS_PATH_SENTINEL', 'SYNTHETIC_LOSS_REASON_SENTINEL', 'SYNTHETIC_IDEMPOTENCY_SENTINEL',
      'SYNTHETIC_SUBJECT_SENTINEL', 'SYNTHETIC_RESULT_JSON_SENTINEL', 'SYNTHETIC_DESTINATION_SENTINEL',
      'a'.repeat(64), 'e'.repeat(64), 'd'.repeat(64), 'SYNTHETIC_DEVICE_NAME_SENTINEL',
    ];

    const beforeFootprint = recoveryFootprint(db);

    // --- owner GET: exact, content-free, deterministic read-only projection ---
    const first = await httpCall(app, 'GET', path, { cookie: owner.cookie });
    assert.equal(first.status, 200, first.text.slice(0, 500));
    assert.equal(first.headers.get('cache-control'), 'no-store');
    assert.equal(first.body.schema, RECOVERY_DIAGNOSTICS_SCHEMA);
    assert.equal(first.body.state.available, true);
    assert.equal(first.body.state.digestVerified, true);
    assert.equal(first.body.summary.status, 'nominal');
    assert.equal(first.body.summary.findingCount, 0);
    assert.deepEqual(first.body.findings, []);
    assert.equal(first.body.summary.encryptedBackupCount, 2);
    assert.equal(first.body.summary.legacyBackupCount, 1);
    assert.equal(first.body.summary.pendingStagingCount, 0);
    assert.equal(first.body.summary.verifiedRestoreDrillAt, iso(T - 1 * HOUR));
    assert.equal(first.body.backup.count, 2);
    assert.equal(first.body.backup.latestAgeMs, 1 * HOUR);
    assert.equal(first.body.backup.recent.length, 2);
    assert.equal(first.body.backup.recent[0].id, 'v7b_http_beta');
    assert.equal(first.body.staging.total, 1);
    assert.equal(first.body.staging.committed, 1);
    assert.equal(first.body.security.epochTotal, 3);
    assert.equal(first.body.security.revokedDeviceRows, 0);
    assert.equal(first.body.legacyBackups.total, 1);
    assert.equal(first.body.legacyBackups.recent.length, 1);
    assert.equal(first.body.recoveryDrills.totalRows, 2);
    assert.equal(first.body.recoveryDrills.ok, 2);
    assert.equal(first.body.recoveryDrills.latestVerifiedAt, iso(T - 1 * HOUR));

    for (const secret of secrets) {
      assert.equal(first.text.includes(secret), false, `response must not echo ${secret.slice(0, 48)}`);
    }
    for (const forbiddenKey of ['"manifest"', '"archiveFile"', '"result_json"', '"archiveSha256"', '"destination"']) {
      assert.equal(first.text.includes(forbiddenKey), false, `response must not carry a ${forbiddenKey} field`);
    }

    const secondRead = await httpCall(app, 'GET', path, { cookie: owner.cookie });
    assert.equal(secondRead.status, 200);
    assert.deepEqual(secondRead.body, first.body);
    assert.equal(recoveryFootprint(db), beforeFootprint, 'diagnostics GETs changed no persisted row or audit event');
    const stateRowAfter = db.prepare('SELECT value_json, updated_at FROM workforce_settings WHERE key = ?').get(RECOVERY_BACKUP_STATE_KEY);
    assert.equal(stateRowAfter.value_json, JSON.stringify(seededDoc));

    // --- bounded list / truncation at limit=1 (counters stay exact) ---------
    const bounded = await httpCall(app, 'GET', `${path}?limit=1`, { cookie: owner.cookie });
    assert.equal(bounded.status, 200, bounded.text.slice(0, 500));
    assert.equal(bounded.body.limits.limit, 1);
    assert.equal(bounded.body.limits.truncated, true);
    assert.deepEqual(bounded.body.limits.truncatedLists, ['backup.recent', 'recoveryDrills.recent']);
    assert.equal(bounded.body.backup.recent.length, 1);
    assert.equal(bounded.body.backup.recent[0].id, 'v7b_http_beta');
    assert.equal(bounded.body.backup.count, 2);
    assert.equal(bounded.body.recoveryDrills.recent.length, 1);
    assert.equal(bounded.body.recoveryDrills.recent[0].finishedAt, iso(T - 1 * HOUR));
    assert.equal(bounded.body.recoveryDrills.ok, 2);
    assert.equal(recoveryFootprint(db), beforeFootprint, 'the bounded read changed no row');

    // --- injected clock only: stale evidence appears without a DB write -----
    clock.now = T + 8 * DAY;
    const stale = await httpCall(app, 'GET', path, { cookie: owner.cookie });
    assert.equal(stale.status, 200, stale.text.slice(0, 500));
    assert.equal(stale.body.nowMs, T + 8 * DAY);
    assert.equal(stale.body.asOf, iso(T + 8 * DAY));
    assert.equal(stale.body.summary.status, 'attention');
    assert.deepEqual(stale.body.findings.map((finding) => finding.code), ['encrypted_backup_stale']);
    assert.equal(stale.body.findings[0].severity, 'warning');
    assert.equal(stale.body.summary.bySeverity.warning, 1);
    assert.equal(stale.body.backup.latestAgeMs, 8 * DAY + 1 * HOUR);
    assert.equal(stale.body.recoveryDrills.latestVerifiedAgeMs, 8 * DAY + 1 * HOUR);
    assert.equal(recoveryFootprint(db), beforeFootprint, 'a clock-driven read changed no row');

    clock.now = T;
    const restoredClock = await httpCall(app, 'GET', path, { cookie: owner.cookie });
    assert.deepEqual(restoredClock.body, first.body);

    // --- tampered persisted ledger: fixed code, no contents, no write -------
    const tampered = clone(seededDoc);
    tampered.digest = '0'.repeat(64);
    db.prepare('UPDATE workforce_settings SET value_json = ? WHERE key = ?').run(JSON.stringify(tampered), RECOVERY_BACKUP_STATE_KEY);
    const tamperedFootprint = recoveryFootprint(db);
    res = await httpCall(app, 'GET', path, { cookie: owner.cookie });
    assert.equal(res.status, 200, res.text.slice(0, 500));
    assert.equal(res.body.state.available, false);
    assert.equal(res.body.state.digestVerified, false);
    assert.equal(res.body.state.code, 'backup_state_digest_mismatch');
    assert.equal(res.body.backup, null);
    assert.equal(res.body.summary.encryptedBackupCount, null);
    assert.equal(res.body.findings[0].code, 'backup_state_integrity_failed');
    assert.equal(res.body.findings[0].severity, 'critical');
    assert.equal(res.text.includes('0'.repeat(64)), false, 'the digest value is never echoed');
    assert.equal(res.text.includes('v7b_http_alpha'), false, 'tampered ledger ids are never echoed');
    // the still-readable recovery_tests rows keep being reported
    assert.equal(res.body.recoveryDrills.ok, 2);
    assert.equal(recoveryFootprint(db), tamperedFootprint, 'the tampered read changed no row');
  });
});

// ---------------------------------------------------------------------------
// 6. Static safety: GET-only, SELECT-only, no fs/env/child-process/network.
// ---------------------------------------------------------------------------

test('C4 recovery diagnostics: module is GET-only, SELECT-only and carries no fs/env/child-process/network surface', () => {
  const source = readFileSync(new URL('../src/recoveryDiagnostics.js', import.meta.url), 'utf8');
  for (const banned of ['node:fs', 'node:child_process', 'process.env', 'child_process', 'fetch(', 'setTimeout',
    'setInterval', 'Math.random', 'node:http', 'node:https', 'node:net', 'node:os', 'node:path']) {
    assert.equal(source.includes(banned), false, `module must not contain ${banned}`);
  }
  // exactly one route registration, GET only (no other HTTP method helper)
  assert.equal((source.match(/app\.get\(/g) ?? []).length, 1, 'exactly one app.get registration');
  assert.equal(/app\.(post|put|patch|delete|all|on)\(/.test(source), false, 'no non-GET method is registered');
  // no SQL write/DDL keyword anywhere (comments included)
  assert.equal(/\b(INSERT|UPDATE|DELETE|CREATE|DROP|ALTER|REPLACE|PRAGMA)\b/.test(source), false, 'module must not contain a SQL write/DDL keyword');
  // no statement execution helper other than read-only prepare/all/get
  assert.equal(/\.(run|exec|execSync)\s*\(/.test(source), false, 'module must not execute/write a statement');
  assert.equal(/\b(mkdir|writeFile|rmSync|unlink|rename|readFile)/.test(source), false, 'no filesystem helper is referenced');
  // the only Date.now occurrence is the injectable route clock default
  const nowLines = source.split('\n').filter((line) => line.includes('Date.now'));
  assert.deepEqual(nowLines.map((line) => line.trim()), ['now = () => Date.now(),']);
  // read-only snapshot reader is the only DB entry point the route uses
  assert.ok(source.includes('readRecoveryDiagnosticsSnapshot(db)'));
  assert.ok(source.includes('buildRecoveryDiagnostics({ now: nowMs, limit: parsed.limit, snapshot })'));
});

test('C4 recovery diagnostics: app.js wiring is minimal add-only and keeps the exact recorded line budget', () => {
  const source = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
  const lines = source.split('\n').length - (source.endsWith('\n') ? 1 : 0);
  assert.equal(lines, 16410, `app.js stays at the exact 16410-line budget (same-line additive edits only); got ${lines}`);
  assert.equal((source.match(/from '\.\/recoveryDiagnostics\.js'/g) ?? []).length, 1);
  assert.equal((source.match(/registerV7RecoveryDiagnosticsRoute\(app/g) ?? []).length, 1);
  assert.ok(source.includes("registerV7RecoveryDiagnosticsRoute(app, { db, now: v7NowFn })"));
  assert.equal(/app\.(post|put|delete|patch)\(\s*['"]\/api\/v1\/v7\/recovery/.test(source), false,
    'no write recovery diagnostics route exists');
});
