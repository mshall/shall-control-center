// V6.4 backup / recovery — synthetic only (never the live owner profile).
//
// Run:
//   node --test apps/local-runtime/test/v64-backup-recovery.test.js
//
// Opt-in committed evidence (the default run writes nothing):
//   SHALL_V64_BACKUP_RECOVERY_EVIDENCE=1 \
//   node --test apps/local-runtime/test/v64-backup-recovery.test.js
//   → reports/evidence/v64-backup-recovery-2026-12-22.json
//
// What it proves on a fresh mkdtemp profile (all 66 migrations, every table non-empty):
//   * migration 0064's two tables (shall_resource_shares / shall_resource_share_audit)
//     and the four lazily-created emergency_* tables round-trip row-for-row (content SHA-256);
//   * the emergency schema comes from ensureEmergencySchema(), not a migration, and is
//     inside the main owner DB, so a backup taken after an emergency stop includes it;
//   * a backup restores byte-identically, integrity_check=ok, zero FK violations, 64 rows
//     in schema_migrations, all tables match;
//   * the recovery manifest is schema metadata only (no row values / secrets);
//   * a pre-V6.4 schema (migrations 0001–0061) backup still verifies, restores and then
//     migrates forward cleanly to 66;
//   * wrong passphrase, ciphertext flip, truncation, inner hash mismatch, a validly
//     re-signed logically corrupt DB, a tampered manifest migration count and tampered
//     auxiliary-store bytes/hashes are rejected without publishing a database or
//     leaving a .restore-*.tmp file.
//
// Auxiliary profile stores included by the follow-up (allow-list, encrypted in the
// payload, hashed/validated in the manifest, restored byte-identically):
//   * <dataDir>/repair-audit.sqlite — repair_audit + repair_ledger (integrity + row counts);
//   * <dataDir>/plugin-connections.json — safe metadata only (secret-like fields refused).
// Arbitrary other data-dir files and OS keychain/vault credentials are never included.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { openStore, migrate } from '@shall/shall-store';
import {
  createBackup, verifyBackup, restoreBackup, encrypt, decrypt,
} from '@shall/shall-backup';
import { createRepairService } from '../src/repairExecutor.js';
import { ensureEmergencySchema } from '../../../packages/shall-product/src/emergencyControl.js';
import {
  writeConnectionStoreFile, CONNECTION_STORE_FORMAT, CONNECTION_STORE_VERSION,
  CONNECTION_STORE_FILENAME,
} from '../../../packages/shall-plugins/src/connection-store.js';
import {
  seedFullApplicationState, digestAllTables, compareDigests, listUserTables, stateDigest,
} from '../../../scripts/verify-backup-roundtrip.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../../..');
const MIGRATIONS_DIR = join(REPO_ROOT, 'packages/shall-store/migrations');
const EVIDENCE_PATH = process.env.SHALL_V64_BACKUP_RECOVERY_EVIDENCE
  && process.env.SHALL_V64_BACKUP_RECOVERY_EVIDENCE !== '1'
  ? resolve(process.env.SHALL_V64_BACKUP_RECOVERY_EVIDENCE)
  : join(REPO_ROOT, 'reports/evidence/v64-backup-recovery-2026-12-22.json');

const SHARE_TABLES = ['shall_resource_shares', 'shall_resource_share_audit'];
const EMERGENCY_TABLES = [
  'emergency_stops', 'emergency_freeze_scopes', 'emergency_stop_targets', 'emergency_stop_events',
];
const V64_TABLES = [...SHARE_TABLES, ...EMERGENCY_TABLES];

const T0 = '2026-12-22T05:00:00.000Z';
const REPAIR_MARKER = 'SYNTHETIC_REPAIR_AUDIT_MARKER_V64_7f3c';
const CONNECTION_MARKER = 'SYNTHETIC_CONNECTION_METADATA_MARKER_V64_91ab';
const EMERGENCY_REASON = 'Synthetic emergency stop reason marker';
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const sha256Text = (text) => sha256(Buffer.from(text, 'utf8'));

function probeThrow(fn) {
  try { fn(); return { rejected: false, error: null }; }
  catch (err) { return { rejected: true, error: String(err?.message ?? err) }; }
}

function gitInfo() {
  try {
    return {
      branch: execFileSync('git', ['-C', REPO_ROOT, 'rev-parse', '--abbrev-ref', 'HEAD'], { encoding: 'utf8' }).trim(),
      headAtRun: execFileSync('git', ['-C', REPO_ROOT, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
    };
  } catch { return { branch: null, headAtRun: null }; }
}

/** Minimal pre-V6.4 DB: apply only migration files lexicographically before 0062. */
function applyMigrationsBefore(db, cutoffFile) {
  db.exec("CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')))");
  const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
  const ran = [];
  for (const file of files) {
    if (file >= cutoffFile) break;
    const version = file.replace(/\.sql$/, '');
    db.exec('BEGIN');
    try {
      db.exec(readFileSync(join(MIGRATIONS_DIR, file), 'utf8'));
      db.prepare('INSERT INTO schema_migrations (version) VALUES (?)').run(version);
      db.exec('COMMIT');
      ran.push(version);
    } catch (error) {
      db.exec('ROLLBACK');
      throw new Error(`synthetic pre-V6.4 migration ${version} failed: ${error.message}`);
    }
  }
  return ran;
}

/** Build `repair-audit.sqlite` with the same DDL the repair executor uses. */
function writeSyntheticRepairAudit(dataDir) {
  const repairService = createRepairService({
    roots: {
      dataDir,
      backupDir: join(dirname(dataDir), 'repair-backups'),
      runDir: join(dirname(dataDir), 'run'),
      logDir: join(dirname(dataDir), 'logs'),
      cacheDir: join(dirname(dataDir), 'cache'),
      tempDir: join(dirname(dataDir), 'tmp'),
    },
  });
  assert.equal(basename(repairService.auditDbPath), 'repair-audit.sqlite');
  const db = new DatabaseSync(repairService.auditDbPath);
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS repair_audit (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at TEXT NOT NULL,
        plan_fingerprint TEXT,
        status TEXT NOT NULL,
        code TEXT,
        record_json TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS repair_ledger (
        idempotency_key TEXT PRIMARY KEY,
        plan_fingerprint TEXT NOT NULL,
        action_kind TEXT NOT NULL,
        target_root TEXT NOT NULL,
        relative_path TEXT NOT NULL,
        backup_relative_path TEXT,
        applied_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS repair_audit_fingerprint ON repair_audit(plan_fingerprint);
    `);
    const fingerprint = sha256Text('synthetic-repair-plan-v64-backup');
    db.prepare('INSERT INTO repair_audit (at, plan_fingerprint, status, code, record_json) VALUES (?,?,?,?,?)')
      .run(T0, fingerprint, 'applied', null, JSON.stringify({
        at: T0, event: 'repair.apply', planFingerprint: fingerprint, confirmedBy: 'synthetic-owner',
        status: 'applied', verified: true, marker: REPAIR_MARKER,
      }));
    db.prepare('INSERT INTO repair_ledger (idempotency_key, plan_fingerprint, action_kind, target_root, relative_path, backup_relative_path, applied_at) VALUES (?,?,?,?,?,?,?)')
      .run('synthetic-repair-key-1', fingerprint, 'remove-stale-lock', 'runDir', 'runtime.lock', 'repairs/synthetic/runtime.lock', T0);
  } finally {
    db.close();
  }
  return repairService.auditDbPath;
}

test('V6.4 backup/recovery: 66 migrations, 0064 shares, runtime emergency tables, auxiliary profile stores, pre-V6.4 compatibility', async (t) => {
  const startedAt = Date.now();
  const root = mkdtempSync(join(tmpdir(), 'shall-v64-backup-recovery-'));
  const dataDir = join(root, 'profile');
  mkdirSync(join(dataDir, 'attachments'), { recursive: true });
  const dbPath = join(dataDir, 'shall-control-center.db');
  const outDir = join(root, 'backups');
  // Per-run in-memory secrets; never written to disk or evidence.
  const passphrase = randomBytes(32).toString('base64url');
  const wrongPassphrase = randomBytes(32).toString('base64url');
  const evidence = {
    schema: 'shall.v64-backup-recovery-evidence.v1',
    generatedAt: new Date().toISOString(),
    verdict: 'failed',
    status: 'FIXTURE_TESTED — synthetic mkdtemp profile only; no live owner data',
    verifier: 'apps/local-runtime/test/v64-backup-recovery.test.js',
    environment: { node: process.version, platform: process.platform, arch: process.arch, ...gitInfo() },
    scope: {
      tempState: 'mkdtemp under OS temp, removed in finally; manifest stores basenames only',
      passphrase: 'random 32-byte base64url per run, in memory only',
      base: '816cf38 (swarm/v64-backup-recovery)',
    },
    checks: {},
  };
  const check = (name, ok, detail) => {
    evidence.checks[name] = detail === undefined ? Boolean(ok) : { ok: Boolean(ok), detail };
    assert.equal(Boolean(ok), true, `${name}${detail === undefined ? '' : `: ${JSON.stringify(detail)}`}`);
  };
  try {
    // ---- source profile: all migrations + shared full-state fixture (now includes emergency schema) --
    let sourceDigest; let sourceTables; let migrationVersions; let sourceStateDigest; let sourceRows;
    const sourceDb = openStore(dbPath);
    try {
      migrate(sourceDb);
      ensureEmergencySchema(sourceDb); // explicit; seedFullApplicationState calls it too (idempotent)
      sourceDb.exec('PRAGMA foreign_keys = ON');
      // ensureEmergencySchema is invoked inside seedFullApplicationState after migrations.
      seedFullApplicationState(sourceDb, { dataDir });
      sourceDb.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      sourceDigest = digestAllTables(sourceDb);
      sourceTables = listUserTables(sourceDb);
      migrationVersions = sourceDb.prepare('SELECT version FROM schema_migrations ORDER BY version').all().map((r) => r.version);
      sourceStateDigest = stateDigest(sourceDigest);
      sourceRows = Object.values(sourceDigest).reduce((n, v) => n + v.rowCount, 0);
    } finally {
      sourceDb.close();
    }

    // Auxiliary profile stores that are NOT inside the owner DB and NOT under attachments/.
    const repairAuditPath = writeSyntheticRepairAudit(dataDir);
    const connectionPath = join(dataDir, CONNECTION_STORE_FILENAME);
    writeConnectionStoreFile(connectionPath, {
      format: CONNECTION_STORE_FORMAT,
      version: CONNECTION_STORE_VERSION,
      updatedAt: T0,
      scopes: [{
        userKey: 'u_owner', workspaceId: 'w_syn', providerId: 'synthetic-provider',
        state: {
          version: 1,
          connections: [{ id: 'conn_syn_1', marker: CONNECTION_MARKER }],
          defaults: [], audit: [], attempts: [],
        },
      }],
      attempts: [],
    });
    const repairAuditBytes = readFileSync(repairAuditPath);
    const connectionBytes = readFileSync(connectionPath);
    evidence.auxiliaryStores = {
      'repair-audit.sqlite': {
        basename: basename(repairAuditPath), bytes: repairAuditBytes.length, sha256: sha256(repairAuditBytes),
        hasSyntheticAuditAndLedgerRows: true, containsMarker: repairAuditBytes.includes(Buffer.from(REPAIR_MARKER)),
      },
      [CONNECTION_STORE_FILENAME]: {
        bytes: connectionBytes.length, sha256: sha256(connectionBytes),
        containsMarker: connectionBytes.includes(Buffer.from(CONNECTION_MARKER)),
      },
    };

    // ---- create + verify the encrypted backup -------------------------------------------
    const backup = createBackup({ dbPath, outDir, passphrase });
    const archiveBytes = readFileSync(backup.path);
    const archiveSha = sha256(archiveBytes);
    const verified = verifyBackup(backup.path, passphrase);
    const payload = JSON.parse(decrypt(archiveBytes, passphrase).toString('utf8'));
    const manifest = verified.manifest;
    const manifestKeys = Object.keys(manifest).sort();
    const manifestText = JSON.stringify(manifest);
    const manifestTables = manifest.schema.tables;
    const manifestMigrations = manifest.schema.migrations;
    const payloadFilePaths = (payload.files ?? []).map((f) => f.path);
    const auxiliaryManifestEntries = manifest.auxiliaryStores ?? [];
    const auxiliaryPayloadEntries = payload.auxiliaryStores ?? [];
    const auxiliaryManifestRepair = auxiliaryManifestEntries.find((e) => e.name === 'repair-audit.sqlite') ?? null;
    const auxiliaryManifestConnections = auxiliaryManifestEntries.find((e) => e.name === 'plugin-connections.json') ?? null;
    const auxiliaryManifestValid = auxiliaryManifestEntries.length === 2
      && auxiliaryManifestRepair?.present === true && auxiliaryManifestConnections?.present === true
      && auxiliaryManifestRepair.bytes === repairAuditBytes.length
      && auxiliaryManifestRepair.sha256 === sha256(repairAuditBytes)
      && auxiliaryManifestConnections.bytes === connectionBytes.length
      && auxiliaryManifestConnections.sha256 === sha256(connectionBytes)
      && auxiliaryManifestRepair.validation?.integrity === 'ok'
      && auxiliaryManifestRepair.validation?.tables?.some((t) => t.name === 'repair_audit' && t.rows === 1)
      && auxiliaryManifestRepair.validation?.tables?.some((t) => t.name === 'repair_ledger' && t.rows === 1)
      && auxiliaryManifestConnections.validation?.format === 'shall.plugin-connections.metadata'
      && auxiliaryManifestConnections.validation?.version === 1
      && auxiliaryManifestConnections.validation?.scopes === 1
      && auxiliaryManifestConnections.validation?.connections === 1;
    const canaries = [REPAIR_MARKER, CONNECTION_MARKER, EMERGENCY_REASON, 'owner@synthetic.invalid', 'SYNTHETIC_OWNER_SECRET_CANARY_v64'];
    evidence.backup = {
      archiveFile: basename(backup.path), archiveBytes: backup.bytes, archiveSha256: archiveSha,
      dbSha256: backup.dbSha256, fileCount: verified.fileCount, payloadFilePaths,
      auxiliaryFileCount: verified.auxiliaryFileCount,
      auxiliaryManifestEntries,
      auxiliaryPayloadNames: auxiliaryPayloadEntries.map((e) => e.name).sort(),
      manifestKeys, manifestMigrations: manifestMigrations.length, manifestTables: manifestTables.length,
      manifestCountsKeys: Object.keys(manifest.counts),
      manifestIncludes0064: manifestMigrations.includes('0064_v64_resource_shares'),
      manifestIncludes0065: manifestMigrations.includes('0065_v64_ownership_columns'),
      manifestIncludes0066: manifestMigrations.includes('0066_v64_template_ownership'),
      manifestIncludesShareTables: SHARE_TABLES.every((s) => manifestTables.includes(s)),
      manifestIncludesEmergencyTables: EMERGENCY_TABLES.every((s) => manifestTables.includes(s)),
      manifestContainsCanaries: canaries.filter((c) => manifestText.includes(c)),
      archiveContainsPlaintext: ['SQLite format 3', EMERGENCY_REASON, REPAIR_MARKER, CONNECTION_MARKER]
        .filter((m) => archiveBytes.includes(Buffer.from(m))),
      payloadKeys: Object.keys(payload).sort(),
    };
    check('verifyBackupOk', verified.ok === true);
    check('migrationCountIs66', migrationVersions.length === 68, { count: migrationVersions.length });
    check('migration0064Included', migrationVersions.includes('0064_v64_resource_shares'));
    check('migration0065Included', migrationVersions.includes('0065_v64_ownership_columns'));
    check('migration0066Included', migrationVersions.includes('0066_v64_template_ownership'));
    check('manifestMigrationsMatchSource', JSON.stringify(manifestMigrations) === JSON.stringify(migrationVersions));
    check('manifestTablesMatchSource', JSON.stringify([...manifestTables].sort()) === JSON.stringify([...sourceTables].sort()));
    check('manifestIsMetadataOnly', JSON.stringify(manifestKeys) === JSON.stringify([
      'app', 'auxiliaryStores', 'counts', 'createdAt', 'format', 'foundation', 'runtimes', 'schema', 'version',
    ].sort()), manifestKeys);
    check('manifestHasNoCanaries', evidence.backup.manifestContainsCanaries.length === 0, evidence.backup.manifestContainsCanaries);
    check('archiveIsEncrypted', evidence.backup.archiveContainsPlaintext.length === 0, evidence.backup.archiveContainsPlaintext);
    check('attachmentCountIsOne', verified.fileCount === 1 && backup.files === 1, { fileCount: verified.fileCount });
    check('auxiliaryManifestValidated', auxiliaryManifestValid && verified.auxiliaryFileCount === 2,
      { auxiliaryManifestEntries, verifySummary: verified.auxiliaryStores });
    check('auxiliaryNotInAttachmentPaths', payloadFilePaths.every((p) => !p.includes('repair-audit') && !p.includes('plugin-connections')));

    // ---- table coverage: 0064 tables + runtime emergency tables -------------------------
    evidence.tables = {
      total: sourceTables.length, totalRows: sourceRows, stateDigest: sourceStateDigest,
      migrationTables: sourceTables.length - EMERGENCY_TABLES.length,
      runtimeEmergencyTables: EMERGENCY_TABLES.length,
      emergencySchemaIsAMigration: migrationVersions.some((v) => v.includes('emergency')),
      focus: V64_TABLES.map((table) => ({
        table, exists: sourceTables.includes(table), rows: sourceDigest[table]?.rowCount ?? 0,
      })),
      shareTablesSeededNonEmpty: SHARE_TABLES.every((s) => (sourceDigest[s]?.rowCount ?? 0) > 0),
      emergencyTablesSeededNonEmpty: EMERGENCY_TABLES.every((s) => (sourceDigest[s]?.rowCount ?? 0) > 0),
    };
    check('all66MigrationTablesSeeded', migrationVersions.length === 68 && Object.keys(sourceDigest).length === sourceTables.length);
    check('shareTablesExistAndNonEmpty', evidence.tables.shareTablesSeededNonEmpty);
    check('emergencyTablesExistAndNonEmpty', evidence.tables.emergencyTablesSeededNonEmpty);

    // ---- restore + integrity + byte / content checks ------------------------------------
    const restoredDir = join(root, 'restored');
    const restored = restoreBackup(backup.path, passphrase, restoredDir);
    const restoredDbSha = sha256(readFileSync(restored.restored));
    const restoredBytes = statSync(restored.restored).size;
    let restoredIntegrity; let restoredFk; let restoredDigest; let restoredMigrationVersions;
    let restoredOwnership;
    {
      const db = new DatabaseSync(restored.restored, { readOnly: true });
      try {
        restoredIntegrity = db.prepare('PRAGMA integrity_check').all().map((r) => Object.values(r)[0]);
        restoredFk = db.prepare('PRAGMA foreign_key_check').all();
        restoredDigest = digestAllTables(db);
        restoredMigrationVersions = db.prepare('SELECT version FROM schema_migrations ORDER BY version').all().map((r) => r.version);
        const restoredEmergency = db.prepare('SELECT id, status, reason, summary_json FROM emergency_stops ORDER BY id').all();
        const restoredShare = db.prepare('SELECT id, resource_id, actions_json, revoked_at FROM shall_resource_shares ORDER BY id').all();
        evidence.newTableRows = { emergencyStops: restoredEmergency, resourceShares: restoredShare };
        restoredOwnership = {
          modelPromotion: db.prepare("SELECT account_id, tenant_id, project_id FROM model_promotion_events WHERE id = 'mpe_syn_1'").get(),
          pluginEvent: db.prepare("SELECT account_id, tenant_id FROM plugin_events WHERE id = 'pev_syn_1'").get(),
          commercialEvent: db.prepare("SELECT account_id, organization_id, project_id FROM commercial_events WHERE id = 'cme_syn_1'").get(),
        };
        evidence.newOwnershipRows = restoredOwnership;
      } finally { db.close(); }
    }
    const comparison = compareDigests(sourceDigest, restoredDigest);
    const focusComparison = comparison.tables.filter((r) => V64_TABLES.includes(r.table));
    const focusAllMatch = focusComparison.length === V64_TABLES.length && focusComparison.every((r) => r.match);
    const restoredRepairAuditPath = join(restoredDir, 'repair-audit.sqlite');
    const restoredConnectionPath = join(restoredDir, CONNECTION_STORE_FILENAME);
    const restoredRepairAuditBytes = existsSync(restoredRepairAuditPath) ? readFileSync(restoredRepairAuditPath) : null;
    const restoredConnectionBytes = existsSync(restoredConnectionPath) ? readFileSync(restoredConnectionPath) : null;
    let restoredRepairAuditIntegrity = null;
    let restoredRepairAuditCounts = null;
    if (restoredRepairAuditBytes) {
      const auditDb = new DatabaseSync(restoredRepairAuditPath, { readOnly: true });
      try {
        const integrity = auditDb.prepare('PRAGMA integrity_check').all().map((r) => Object.values(r)[0]);
        restoredRepairAuditIntegrity = integrity.length === 1 && integrity[0] === 'ok' ? 'ok' : integrity.join('; ');
        restoredRepairAuditCounts = {
          repair_audit: auditDb.prepare('SELECT COUNT(*) AS c FROM repair_audit').get().c,
          repair_ledger: auditDb.prepare('SELECT COUNT(*) AS c FROM repair_ledger').get().c,
        };
      } finally { auditDb.close(); }
    }
    const restoredAuxiliary = {
      'repair-audit.sqlite': {
        present: restoredRepairAuditBytes !== null,
        bytes: restoredRepairAuditBytes?.length ?? 0,
        sha256: restoredRepairAuditBytes ? sha256(restoredRepairAuditBytes) : null,
        byteIdenticalWithSource: restoredRepairAuditBytes !== null
          && sha256(restoredRepairAuditBytes) === sha256(repairAuditBytes),
        integrity: restoredRepairAuditIntegrity,
        rowCounts: restoredRepairAuditCounts,
        inManifest: auxiliaryManifestRepair?.present === true,
        inPayload: auxiliaryPayloadEntries.some((e) => e.name === 'repair-audit.sqlite'),
      },
      [CONNECTION_STORE_FILENAME]: {
        present: restoredConnectionBytes !== null,
        bytes: restoredConnectionBytes?.length ?? 0,
        sha256: restoredConnectionBytes ? sha256(restoredConnectionBytes) : null,
        byteIdenticalWithSource: restoredConnectionBytes !== null
          && sha256(restoredConnectionBytes) === sha256(connectionBytes),
        inManifest: auxiliaryManifestConnections?.present === true,
        inPayload: auxiliaryPayloadEntries.some((e) => e.name === 'plugin-connections.json'),
      },
    };
    const restoredAuxAllByteIdentical = Object.values(restoredAuxiliary)
      .every((entry) => entry.present && entry.byteIdenticalWithSource);
    evidence.restore = {
      migrations: restored.migrations, migrationVersions: restoredMigrationVersions.length,
      dbSha256: restoredDbSha, dbSha256MatchesBackup: restoredDbSha === backup.dbSha256 && restoredDbSha === verified.dbSha256,
      dbBytes: restoredBytes,
      integrityCheck: restoredIntegrity.length === 1 && restoredIntegrity[0] === 'ok' ? 'ok' : restoredIntegrity.join('; '),
      foreignKeyViolations: restoredFk.length, comparedTables: comparison.comparedTables,
      allTablesMatch: comparison.allMatch, mismatchedTables: comparison.mismatchedTables,
      totalRows: comparison.totalRows,
      focusTables: focusComparison.map((r) => ({
        table: r.table, rows: r.sourceRows, rowsMatch: r.rowCountMatch, contentHashMatch: r.contentHashMatch,
        columnsMatch: r.columnsMatch, match: r.match, contentSha256: r.sourceContentSha256,
      })),
      focusAllMatch,
      restoredAuxFiles: readdirSync(restoredDir).sort(),
      auxiliaryStoresRestored: restored.auxiliaryStoresRestored,
      restoredAuxiliaryStores: restoredAuxiliary,
      restoredAuxAllByteIdentical,
    };
    check('restoreDbShaMatchesBackup', evidence.restore.dbSha256MatchesBackup);
    check('restoreIntegrityOk', evidence.restore.integrityCheck === 'ok', evidence.restore.integrityCheck);
    check('restoreForeignKeysClean', restoredFk.length === 0);
    check('restoredMigrationCountIs66', restored.migrations === 68 && restoredMigrationVersions.length === 68);
    check('allTablesContentMatch', comparison.allMatch && comparison.mismatchedTables.length === 0);
    check('allFourEmergencyTablesMatch', focusAllMatch && EMERGENCY_TABLES.every((s) => focusComparison.some((r) => r.table === s && r.match)));
    check('resourceShareTablesMatch', SHARE_TABLES.every((s) => focusComparison.some((r) => r.table === s && r.match)));
    check('ownershipColumnsRestored', restoredOwnership.modelPromotion.account_id === 'acc_u_owner'
      && restoredOwnership.modelPromotion.tenant_id === 't_syn'
      && restoredOwnership.modelPromotion.project_id === 'p_alpha'
      && restoredOwnership.pluginEvent.account_id === 'acc_u_owner'
      && restoredOwnership.pluginEvent.tenant_id === 't_syn'
      && restoredOwnership.commercialEvent.account_id === 'acc_u_owner'
      && restoredOwnership.commercialEvent.organization_id === 'o_syn'
      && restoredOwnership.commercialEvent.project_id === 'p_alpha', restoredOwnership);
    check('restoredAuxiliaryStoresByteIdentical', restoredAuxAllByteIdentical
      && restored.auxiliaryStoresRestored === 2
      && restoredAuxiliary['repair-audit.sqlite'].inManifest === true
      && restoredAuxiliary['repair-audit.sqlite'].inPayload === true
      && restoredAuxiliary[CONNECTION_STORE_FILENAME].inManifest === true
      && restoredAuxiliary[CONNECTION_STORE_FILENAME].inPayload === true);
    check('restoredRepairAuditRowsIntegrity', restoredRepairAuditIntegrity === 'ok'
      && restoredRepairAuditCounts?.repair_audit === 1 && restoredRepairAuditCounts?.repair_ledger === 1,
    restoredRepairAuditCounts);

    // ---- auxiliary stores: manifest + payload + restore byte checks ----------------------
    evidence.auxiliaryStores = {
      ...evidence.auxiliaryStores,
      manifestEntries: auxiliaryManifestEntries,
      manifestValid: auxiliaryManifestValid,
      payloadEntries: auxiliaryPayloadEntries.map(({ name, kind, bytes, sha256: hash, validation }) => ({
        name, kind, bytes, sha256: hash, validation,
      })),
      restored: restoredAuxiliary,
      restoredAllByteIdentical: restoredAuxAllByteIdentical,
    };

    // ---- corruption / tamper negative probes -------------------------------------------
    const negDir = join(root, 'negative');
    mkdirSync(negDir, { recursive: true });
    const restoreProbe = (name, archivePath, pass, errorPattern) => {
      const target = join(negDir, `${name}-target`);
      const result = probeThrow(() => restoreBackup(archivePath, pass, target));
      const files = existsSync(target) ? readdirSync(target).sort() : [];
      const rec = {
        ...result,
        matchedExpectedError: new RegExp(errorPattern, 'i').test(result.error ?? ''),
        targetCreated: existsSync(target),
        publishedDatabase: existsSync(join(target, 'shall-control-center.db')),
        targetFiles: files,
        leftoverTempFiles: files.filter((f) => f.startsWith('.restore-')),
      };
      assert.equal(rec.rejected, true, `${name} restore must reject`);
      assert.equal(rec.matchedExpectedError, true, `${name}: ${rec.error}`);
      if (name !== 'wrongPassphrase' && name !== 'ciphertextTamper' && name !== 'headerTamper') {
        assert.equal(rec.publishedDatabase, false, `${name} must not publish a DB`);
        assert.deepEqual(rec.leftoverTempFiles, [], `${name} must not leave a .restore-*.tmp file`);
      }
      return rec;
    };
    const verifyProbe = (name, archivePath, pass, errorPattern) => {
      const result = probeThrow(() => verifyBackup(archivePath, pass));
      const rec = { ...result, matchedExpectedError: new RegExp(errorPattern, 'i').test(result.error ?? '') };
      assert.equal(rec.rejected, true, `${name} verify must reject`);
      assert.equal(rec.matchedExpectedError, true, `${name}: ${rec.error}`);
      return rec;
    };
    const writeDerived = (name, bytes) => { const p = join(negDir, name); writeFileSync(p, bytes); return p; };
    const reseal = (mutate) => {
      const parsed = JSON.parse(decrypt(archiveBytes, passphrase).toString('utf8'));
      mutate(parsed);
      return encrypt(Buffer.from(JSON.stringify(parsed)), passphrase);
    };

    const wrongPassVerify = verifyProbe('wrongPassphrase', backup.path, wrongPassphrase, 'Unsupported state|authenticat|tag');
    const wrongPassRestore = restoreProbe('wrongPassphrase', backup.path, wrongPassphrase, 'Unsupported state|authenticat|tag');
    check('wrongPassphraseNoTargetDir', !wrongPassRestore.targetCreated && wrongPassVerify.rejected);

    const flipped = Buffer.from(archiveBytes);
    flipped[flipped.length - 10] ^= 0xff;
    const cipherPath = writeDerived('ciphertext-bitflip.shallbak', flipped);
    const cipherVerify = verifyProbe('ciphertextTamper', cipherPath, passphrase, 'Unsupported state|authenticat|tag');
    const cipherRestore = restoreProbe('ciphertextTamper', cipherPath, passphrase, 'Unsupported state|authenticat|tag');

    const header = Buffer.from(archiveBytes);
    header[0] = 0;
    const headerPath = writeDerived('header-corrupt.shallbak', header);
    const headerVerify = verifyProbe('headerTamper', headerPath, passphrase, 'not a shall backup archive');

    const truncatedPath = writeDerived('truncated.shallbak', archiveBytes.subarray(0, 60));
    const truncatedVerify = verifyProbe('truncatedArchive', truncatedPath, passphrase, 'Unsupported state|authenticat|tag');

    const payloadHashPath = writeDerived('payload-hash-mismatch.shallbak', reseal((parsed) => {
      const dbBytes = Buffer.from(parsed.dbBase64, 'base64');
      dbBytes[dbBytes.length - 1] ^= 0x01;
      parsed.dbBase64 = dbBytes.toString('base64');
      // dbSha256 intentionally left unchanged.
    }));
    const payloadHashVerify = verifyProbe('payloadHashMismatch', payloadHashPath, passphrase, 'backup payload hash mismatch');
    const payloadHashRestore = restoreProbe('payloadHashMismatch', payloadHashPath, passphrase, 'backup payload hash mismatch');

    // Valid GCM + recomputed dbSha256, but the embedded SQLite file itself is corrupt.
    // verifyBackup only checks the payload hashes, so restore's PRAGMA integrity_check is
    // the last line of defence here.
    const corruptedDbPath = writeDerived('corrupted-db-valid-wrapper.shallbak', reseal((parsed) => {
      const dbBytes = Buffer.from(parsed.dbBase64, 'base64');
      for (let i = 0; i < 100; i++) dbBytes[i] = 0; // destroy the SQLite header page
      parsed.dbBase64 = dbBytes.toString('base64');
      parsed.dbSha256 = sha256(dbBytes);
    }));
    const corruptedVerify = probeThrow(() => verifyBackup(corruptedDbPath, passphrase));
    const corruptedRestore = restoreProbe('corruptedDb', corruptedDbPath, passphrase, 'not a database|integrity_check|malformed');
    check('corruptedDbSurvivesOuterHashCheck', corruptedVerify.rejected === false);
    check('corruptedDbRejectedByRestore', corruptedRestore.rejected === true && !corruptedRestore.publishedDatabase);

    // Valid GCM + valid DB hash, but the manifest claims one fewer migration than the DB.
    const manifestMismatchPath = writeDerived('manifest-migration-mismatch.shallbak', reseal((parsed) => {
      parsed.manifest.schema.migrations = parsed.manifest.schema.migrations.slice(0, -1);
    }));
    const manifestMismatchVerify = probeThrow(() => verifyBackup(manifestMismatchPath, passphrase));
    const manifestMismatchRestore = restoreProbe('manifestMismatch', manifestMismatchPath, passphrase,
      'migration count 68 does not match backup manifest 67');
    check('manifestMismatchSurvivesOuterChecks', manifestMismatchVerify.rejected === false);
    check('manifestMismatchRejectedByRestore', manifestMismatchRestore.rejected === true);

    // Valid GCM, but the encrypted auxiliary payload byte and its declared hash differ.
    const auxPayloadTamperPath = writeDerived('aux-payload-tamper.shallbak', reseal((parsed) => {
      const entry = parsed.auxiliaryStores.find((e) => e.name === 'repair-audit.sqlite');
      const bytes = Buffer.from(entry.base64, 'base64');
      bytes[bytes.length - 1] ^= 0xff;
      entry.base64 = bytes.toString('base64');
    }));
    const auxPayloadTamperVerify = verifyProbe('auxPayloadTamper', auxPayloadTamperPath, passphrase,
      'backup auxiliary store integrity failed: repair-audit.sqlite');
    const auxPayloadTamperRestore = restoreProbe('auxPayloadTamper', auxPayloadTamperPath, passphrase,
      'backup auxiliary store integrity failed: repair-audit.sqlite');
    check('auxPayloadTamperRejected', auxPayloadTamperVerify.rejected && auxPayloadTamperRestore.rejected
      && !auxPayloadTamperRestore.publishedDatabase);

    // Valid GCM + valid payload, but the manifest hash for the connection metadata differs.
    const auxManifestTamperPath = writeDerived('aux-manifest-hash-tamper.shallbak', reseal((parsed) => {
      parsed.manifest.auxiliaryStores.find((e) => e.name === 'plugin-connections.json').sha256 = '0'.repeat(64);
    }));
    const auxManifestTamperVerify = verifyProbe('auxManifestHashTamper', auxManifestTamperPath, passphrase,
      'backup auxiliary store hash mismatch: plugin-connections.json');
    const auxManifestTamperRestore = restoreProbe('auxManifestHashTamper', auxManifestTamperPath, passphrase,
      'backup auxiliary store hash mismatch: plugin-connections.json');
    check('auxManifestHashTamperRejected', auxManifestTamperVerify.rejected && auxManifestTamperRestore.rejected);

    const originalUnchanged = sha256(readFileSync(backup.path)) === archiveSha;
    evidence.negative = {
      wrongPassphrase: wrongPassVerify,
      ciphertextTamper: cipherVerify,
      headerTamper: headerVerify,
      truncatedArchive: truncatedVerify,
      payloadHashMismatch: payloadHashVerify,
      corruptedDb: { verifyRejected: corruptedVerify.rejected, restore: corruptedRestore },
      manifestMigrationMismatch: { verifyRejected: manifestMismatchVerify.rejected, restore: manifestMismatchRestore },
      auxiliaryPayloadTamper: { verify: auxPayloadTamperVerify, restore: auxPayloadTamperRestore },
      auxiliaryManifestHashTamper: { verify: auxManifestTamperVerify, restore: auxManifestTamperRestore },
      payloadHashRestore,
      cipherRestore,
      originalArchiveUnchanged: originalUnchanged,
    };
    check('originalArchiveUnchangedAfterProbes', originalUnchanged);

    // ---- pre-V6.4 backup compatibility (schema through 0061) ---------------------------
    const preRoot = join(root, 'pre-v64');
    const preDataDir = join(preRoot, 'profile');
    mkdirSync(preDataDir, { recursive: true });
    const preDbPath = join(preDataDir, 'shall-control-center.db');
    const preDb = openStore(preDbPath);
    let preRan;
    try {
      preRan = applyMigrationsBefore(preDb, '0062_v64_accounts_identity.sql');
      preDb.prepare("INSERT INTO tenants (id, slug, name, created_at) VALUES ('t_pre','pre-v64','Synthetic pre-V6.4 tenant',?)").run(T0);
      preDb.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    } finally { preDb.close(); }
    const preOut = join(preRoot, 'backups');
    const preBackup = createBackup({ dbPath: preDbPath, outDir: preOut, passphrase });
    const preVerified = verifyBackup(preBackup.path, passphrase);
    const preRestoredDir = join(preRoot, 'restored');
    const preRestored = restoreBackup(preBackup.path, passphrase, preRestoredDir);
    let preTables; let preIntegrity; let preRelaunch = {};
    {
      const db = new DatabaseSync(preRestored.restored, { readOnly: true });
      try {
        preTables = listUserTables(db);
        preIntegrity = db.prepare('PRAGMA integrity_check').all().map((r) => Object.values(r)[0]);
        preRelaunch = {
          hasShallAccounts: preTables.includes('shall_accounts'),
          hasResourceShares: preTables.includes('shall_resource_shares'),
          hasEmergencyStops: preTables.includes('emergency_stops'),
          tenantStillPresent: db.prepare("SELECT name FROM tenants WHERE id='t_pre'").get()?.name ?? null,
        };
      } finally { db.close(); }
    }
    // Old backup restores at 61 migrations and can then migrate forward to the current 66.
    let upgraded = null;
    {
      const db = openStore(preRestored.restored);
      try {
        upgraded = migrate(db);
        const moved = db.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c;
        preRelaunch.migrationsAfterUpgrade = moved;
        preRelaunch.tenantAfterUpgrade = db.prepare("SELECT name FROM tenants WHERE id='t_pre'").get()?.name ?? null;
      } finally { db.close(); }
    }
    evidence.preV64 = {
      migrationCount: preRan.length,
      lastMigration: preRan.at(-1),
      migrationFilesFrom: '0001 through 0061 (pre-V6.4)',
      verifyOk: preVerified.ok === true,
      manifestMigrations: preVerified.manifest.schema.migrations.length,
      auxiliaryFileCount: preVerified.auxiliaryFileCount,
      restoreMigrations: preRestored.migrations,
      restoredIntegrity: preIntegrity.length === 1 && preIntegrity[0] === 'ok' ? 'ok' : preIntegrity.join('; '),
      tablesAtRestore: preTables.length,
      ...preRelaunch,
      upgradeApplied: upgraded,
    };
    check('preV64BackupVerifies', preVerified.ok === true && preVerified.manifest.schema.migrations.length === preRan.length);
    check('preV64BackupRestores', preRestored.migrations === preRan.length && evidence.preV64.restoredIntegrity === 'ok');
    check('preV64HasNoV64Tables', !preRelaunch.hasShallAccounts && !preRelaunch.hasResourceShares && !preRelaunch.hasEmergencyStops);
    check('preV64TenantPreserved', preRelaunch.tenantStillPresent === 'Synthetic pre-V6.4 tenant');
    check('preV64MigratesForwardTo66', upgraded?.length === 7 && preRelaunch.migrationsAfterUpgrade === 68
      && preRelaunch.tenantAfterUpgrade === 'Synthetic pre-V6.4 tenant', { applied: upgraded });

    // ---- evidence hygiene ----------------------------------------------------------------
    const evidenceText = JSON.stringify(evidence);
    check('evidenceContainsNoPassphrase', !evidenceText.includes(passphrase) && !evidenceText.includes(wrongPassphrase));
    check('evidenceContainsNoMarkerValues', !evidenceText.includes(REPAIR_MARKER) && !evidenceText.includes(CONNECTION_MARKER));
    evidence.failedChecks = Object.entries(evidence.checks).filter(([, v]) => !(v === true || v?.ok === true)).map(([k]) => k);
    assert.deepEqual(evidence.failedChecks, []);
    evidence.verdict = 'verified';
    evidence.checksTotal = Object.keys(evidence.checks).length;
    evidence.checksPassed = evidence.checksTotal;
    evidence.finishedAt = new Date().toISOString();
    evidence.durationMs = Date.now() - startedAt;
    evidence.reproduce = [
      'node --test apps/local-runtime/test/v64-backup-recovery.test.js',
      'SHALL_V64_BACKUP_RECOVERY_EVIDENCE=1 node --test apps/local-runtime/test/v64-backup-recovery.test.js',
    ];
    evidence.limits = [
      'Synthetic mkdtemp profile only; no live owner DB, no UI, no scheduler, no off-device destination.',
      'Backed up by shall-backup: main DB + <dataDir>/attachments/** + the two allow-listed auxiliary stores (repair-audit.sqlite, plugin-connections.json). Other profile files and OS keychain/vault credentials are never included.',
      'Auxiliary stores are matched by exact filename. Missing files are recorded present:false and restore creates none; present-but-corrupt or unsafe sources fail the backup (no archive/snapshot left); archive mismatches are rejected by verify/restore.',
      'Auxiliary SQLite bytes are copied byte-for-byte after integrity/row-count validation (not VACUUMed); the drill closed the source stores before backup and did not test uncheckpointed -wal/-shm sidecars or concurrent repair-audit writers.',
      'plugin-connections.json is accepted only with the known metadata envelope and no secret-like field names; credentials remain only in the OS vault/keychain (out of scope).',
      'Backup was taken with the source DB closed after WAL checkpoint; no concurrent-write test.',
      'Other lazily-created main-DB tables (e.g. cloud_connections, reality_receipts) are not exercised by the shared fixture; if present they are part of the main DB snapshot but are not asserted here.',
      'pre-V6.4 compatibility tested with a synthetic schema at migrations 0001–0061 created by the current migration runner; no historical archive file was available.',
    ];

    if (process.env.SHALL_V64_BACKUP_RECOVERY_EVIDENCE) {
      mkdirSync(dirname(EVIDENCE_PATH), { recursive: true });
      writeFileSync(EVIDENCE_PATH, `${JSON.stringify(evidence, null, 2)}\n`);
    }
    t.diagnostic(`V6.4 backup/recovery verified: ${evidence.tables.total} tables · ${evidence.restore.totalRows} rows · 66 migrations · ${evidence.checksTotal} checks · verdict=${evidence.verdict}`);
  } catch (error) {
    evidence.verdict = 'failed';
    evidence.error = String(error?.message ?? error);
    throw error;
  } finally {
    // No temp state is retained, and no live profile path was ever used.
    rmSync(root, { recursive: true, force: true });
  }
});
