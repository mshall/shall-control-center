// restoreEvidenceAdapter.js — V10 R02 / C4 evidence adapter for the additive
// isolated full-database restore service.
//
// This module maps the ACTUAL artifacts produced by isolatedRestoreService.js
// (the on-disk recovery report, receipt chain, verified-backup result and
// source/restored DB+file observations) into the restoreDrill evaluator's
// input contract. It never invents an evaluator field: when the service has
// no honest evidence for a contract field (account consent/revocation epochs,
// restore steps or a space observation on an older report) the field stays
// omitted and the evaluator blocks. A sealed restored-runtime manifest is
// mapped into `targetAfter.runtime` only when its SHA-256 seal and its
// restored-state facts agree with the actual target manifest.
//
// Two kinds of helpers live here:
//   - collectors that read actual SQLite rows / file stat data into the
//     evaluator's manifest shape (callers capture `sourceBefore` BEFORE the
//     restore and `sourceAfter` after it);
//   - pure mappers from the service's real report/receipts to the evaluator's
//     plan, backup, restore, space and receipts fields.
//
// It performs no restore, never edits a restored target and is not wired into
// app.js / HTTP / UI.

import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { canonicalJson } from '../../../packages/shall-backup/src/encryptedBackup.js';
import {
  ISOLATED_RESTORE_DURABLE_JOB_ACTIVE_STATUSES,
  ISOLATED_RESTORE_DURABLE_JOB_TABLES,
  ISOLATED_RESTORE_GOAL_APPROVAL_RECONCILIATION_SCHEMA,
  ISOLATED_RESTORE_HARDENING_SCHEMA,
  ISOLATED_RESTORE_HARDENING_TABLES,
  ISOLATED_RESTORE_RUNTIME_MANIFEST_SCHEMA,
  verifyRestoreEvidenceAuthenticity,
  verifyRestoreAccountEvidence,
  verifyRestoreRuntimeManifest,
} from './isolatedRestoreService.js';
import {
  ACCOUNT_SECURITY_MANIFEST_PROVENANCE,
  ACCOUNT_SECURITY_MANIFEST_SCHEMA,
  ACCOUNT_SECURITY_MANIFEST_VERSION,
  ACCOUNT_SECURITY_TABLES,
  accountSecurityLedgerDigests,
} from '../../../packages/shall-product/src/accountSecurity.js';
import {
  createRestoreDrillPlan,
  evaluateRestoreRehearsal,
} from '../../../packages/shall-product/src/restoreDrill.js';

export const RESTORE_EVIDENCE_ADAPTER_SCHEMA = 'shall.isolated-full-restore.evidence-adapter.v1';
export const RESTORE_EVIDENCE_ROW_EXCLUSION_CATEGORIES = Object.freeze([
  'identityAndSession',
  'accountDependent',
]);

const PATH_EXCLUSION_CATEGORIES = Object.freeze(['externalProjects', 'binaries', 'tokens', 'deviceSecrets']);
const SORTED_CATEGORIES = Object.freeze([...PATH_EXCLUSION_CATEGORIES]);

const sha256Hex = (value) => createHash('sha256').update(value).digest('hex');
const quoteIdent = (name) => `"${String(name).replaceAll('"', '""')}"`;
const sorted = (list) => [...list].sort();

function sha256Text(text) {
  return sha256Hex(Buffer.from(String(text), 'utf8'));
}

function openImmutable(dbPath) {
  return new DatabaseSync(`${pathToFileURL(dbPath).href}?immutable=1`, { readOnly: true });
}

/** Actual all-table, all-row data manifest for restoreDrill. */
export function collectRestoreDrillDataManifest(dbPath) {
  const db = openImmutable(dbPath);
  try {
    const names = db.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    ).all().map((row) => row.name);
    const tables = [];
    let rowCount = 0;
    let byteCount = 0;
    for (const name of names) {
      if (name === 'schema_migrations') continue;
      const columnInfo = db.prepare(`PRAGMA table_info(${quoteIdent(name)})`).all();
      const columns = columnInfo.map((col) => col.name);
      const raw = db.prepare(`SELECT * FROM ${quoteIdent(name)}`).all().map((row) => ({ ...row }));
      let mapped;
      // Prefer `id`; otherwise a single-column primary key is a stable row
      // identity (for example shall_offline_outbox.seq — a createApp-created
      // runtime table). Only truly composite/keyless tables use synthetic
      // sorted-JSON ids.
      const primaryKey = columnInfo.filter((col) => Number(col.pk) > 0);
      const identityColumn = columns.includes('id')
        ? 'id'
        : (primaryKey.length === 1 ? primaryKey[0].name : null);
      if (identityColumn !== null) {
        mapped = raw.map((row) => ({ id: String(row[identityColumn]), json: JSON.stringify(row) }));
        mapped.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      } else {
        mapped = raw.map((row) => JSON.stringify(row)).sort()
          .map((json, index) => ({ id: `row:${index}`, json }));
      }
      const rows = mapped.map((row) => ({
        id: row.id,
        sha256: sha256Text(row.json),
        bytes: Buffer.byteLength(row.json, 'utf8'),
      }));
      for (const row of rows) { rowCount += 1; byteCount += row.bytes; }
      tables.push({ name, rows });
    }
    return { tables, rowCount, byteCount };
  } finally {
    db.close();
  }
}

/** Schema from the actual schema_migrations rows (ordered text names). */
export function collectRestoreDrillSchemaManifest(dbPath) {
  const db = openImmutable(dbPath);
  try {
    const migrations = db.prepare('SELECT version FROM schema_migrations ORDER BY rowid').all()
      .map((row) => String(row.version));
    return { version: migrations.length, migrations };
  } finally {
    db.close();
  }
}

/**
 * Structural audit manifest from actual audit_events rows. The store has no
 * hash/prevHash columns, so the sequence is the row order (ts,id) and the hash
 * is sha256 of the real row JSON. This is a comparison digest, not a
 * product-maintained hash chain (prevHash is intentionally omitted).
 */
export function collectRestoreDrillAuditManifest(dbPath) {
  const db = openImmutable(dbPath);
  try {
    const rows = db.prepare('SELECT * FROM audit_events ORDER BY ts, id').all();
    return rows.map((row, index) => ({
      id: String(row.id),
      sequence: index + 1,
      hash: sha256Text(JSON.stringify({ ...row })),
    }));
  } finally {
    db.close();
  }
}

/** One actual file observation: sha256, byte length, mode, stat uid/gid. */
export function collectRestoreDrillFileEntry(rootDir, relativePath) {
  const absolute = join(rootDir, ...relativePath.split('/'));
  const stat = statSync(absolute);
  const bytes = readFileSync(absolute);
  return {
    path: relativePath,
    sha256: sha256Hex(bytes),
    bytes: bytes.length,
    mode: stat.mode & 0o777,
    owner: String(stat.uid),
    group: String(stat.gid),
  };
}

export function collectRestoreDrillFilesManifest(rootDir, relativePaths) {
  return sorted(relativePaths).map((relativePath) => collectRestoreDrillFileEntry(rootDir, relativePath));
}

/**
 * Collect a restoreDrill manifest from actual DB rows + actual file stat data.
 * Optional manifest sections are only attached when the caller supplies them;
 * an omitted section stays omitted (the evaluator then blocks).
 */
export function collectRestoreDrillManifest({
  profileId,
  profilePath,
  dbPath,
  rootDir,
  filePaths,
  excluded,
  excludedData,
  account,
  runtime,
  isolated,
} = {}) {
  const data = collectRestoreDrillDataManifest(dbPath);
  const manifest = {
    profile: { profileId, path: profilePath },
    data: { tables: data.tables },
    schema: collectRestoreDrillSchemaManifest(dbPath),
    files: collectRestoreDrillFilesManifest(rootDir, filePaths),
    audit: collectRestoreDrillAuditManifest(dbPath),
  };
  if (excluded !== undefined) manifest.excluded = excluded;
  if (excludedData !== undefined) manifest.excludedData = excludedData;
  if (account !== undefined) manifest.account = account;
  if (runtime !== undefined) manifest.runtime = runtime;
  if (isolated !== undefined) manifest.isolated = isolated;
  return manifest;
}

/**
 * Map the service's actual excluded-file list to the evaluator's four path
 * exclusion categories. The default secret-path rules are token/credential
 * paths except the dedicated device-secret rule. `externalProjects` and
 * `binaries` stay empty: this service has no such exclusion category and the
 * adapter does not claim one.
 */
export function mapServiceExcludedFiles(excludedFiles) {
  const categories = { externalProjects: [], binaries: [], tokens: [], deviceSecrets: [] };
  if (!Array.isArray(excludedFiles)) return categories;
  for (const entry of excludedFiles) {
    const path = typeof entry === 'string' ? entry : entry?.path;
    if (typeof path !== 'string' || path.length === 0) continue;
    const rule = typeof entry === 'object' ? entry.rule : undefined;
    const category = rule === 'device-secret' ? 'deviceSecrets' : 'tokens';
    if (!categories[category].includes(path)) categories[category].push(path);
  }
  for (const category of SORTED_CATEGORIES) categories[category] = sorted(categories[category]);
  return categories;
}

/**
 * Map the report's explicit sanctioned row-exclusion categories to the
 * evaluator's manifest shape. Returns null when the report carries no such
 * evidence (the caller must not substitute empty lists, which would silently
 * hide the real removed rows).
 */
export function mapServiceRowExclusions(report) {
  const tables = report?.dataExclusions?.tables;
  if (!Array.isArray(tables)) return null;
  const categories = { identityAndSession: [], accountDependent: [] };
  for (const table of tables) {
    if (!table || typeof table.name !== 'string') continue;
    if (table.existed === false) continue;
    const category = table.category;
    if (!Object.prototype.hasOwnProperty.call(categories, category)) continue;
    if (!categories[category].includes(table.name)) categories[category].push(table.name);
  }
  for (const category of Object.keys(categories)) categories[category] = sorted(categories[category]);
  return categories;
}

const RUNTIME_COLLECTION_NAMES = Object.freeze(['schedules', 'devices', 'approvals', 'inFlightWrites']);
const RUNTIME_COLLECTION_TABLES = Object.freeze({
  schedules: 'schedules',
  devices: 'devices',
  approvals: 'approvals',
});
const RUNTIME_DURABLE_JOB_TABLES = ISOLATED_RESTORE_DURABLE_JOB_TABLES;

function isPlainRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Verify a sealed restored-runtime manifest against the caller-collected
 * `targetAfter` manifest (actual restored DB rows + file observations) and
 * return its runtime collections for the restoreDrill input.
 *
 * Requirements: a valid SHA-256 seal over canonical JSON without `seal`; all
 * four runtime collections present with counts that match; restored-state
 * facts that agree with targetAfter (schema version + migration head, table
 * row counts/bytes, profile file hashes/sizes/modes, runtime row counts); and
 * the same restored-state facts agreeing with the AUTHORITATIVE
 * verifyRestoreRuntimeManifest re-derivation from the actual target on disk.
 * `targetDir` is the trusted actual target path; when it is omitted the
 * caller-collected targetAfter.profile.path is used. With neither, the
 * verifier fails closed (runtime_manifest_authoritative_target_required).
 * Any problem returns ok:false and runtime:null, so the adapter omits the
 * runtime evidence and restoreDrill blocks with runtime_manifest_missing.
 *
 * W686-F2-F1: the authoritative verifier must also return
 * `authenticity.authenticated === true` (the backup-passphrase keyed HMAC
 * verified). Keyed evidence without a passphrase (`key-required`) and
 * legacy-unkeyed evidence both add `runtime_manifest_authenticity_unverified`
 * and omit the runtime evidence: unauthenticated metadata is never a pass.
 */
export function verifyServiceRuntimeManifest(manifest, { targetAfter, targetDir, passphrase } = {}) {
  const problems = [];
  if (!isPlainRecord(manifest)) return { ok: false, problems: ['runtime_manifest_missing'], runtime: null };
  if (manifest.schema !== ISOLATED_RESTORE_RUNTIME_MANIFEST_SCHEMA || manifest.version !== 1) {
    problems.push('runtime_manifest_schema_invalid');
  }
  const seal = manifest.seal;
  if (!isPlainRecord(seal) || seal.algorithm !== 'sha256' || seal.canonicalization !== 'canonicalJson'
    || typeof seal.digest !== 'string' || !/^[0-9a-f]{64}$/.test(seal.digest)) {
    problems.push('runtime_manifest_seal_invalid');
  } else {
    const { seal: ignoredSeal, ...unsigned } = manifest;
    void ignoredSeal;
    if (sha256Hex(canonicalJson(unsigned)) !== seal.digest) problems.push('runtime_manifest_seal_mismatch');
  }
  const runtime = manifest.runtime;
  let collections = null;
  if (!isPlainRecord(runtime) || runtime.sealed !== true
    || !isPlainRecord(runtime.collections) || !isPlainRecord(runtime.counts)) {
    problems.push('runtime_manifest_collections_invalid');
  } else {
    collections = runtime.collections;
    for (const collection of RUNTIME_COLLECTION_NAMES) {
      if (!Array.isArray(collections[collection])) {
        problems.push('runtime_manifest_collections_invalid');
        continue;
      }
      if (runtime.counts[collection] !== collections[collection].length) {
        problems.push('runtime_manifest_count_mismatch');
      }
      const tableName = RUNTIME_COLLECTION_TABLES[collection];
      if (tableName && isPlainRecord(targetAfter?.data)) {
        const table = Array.isArray(targetAfter.data.tables)
          ? targetAfter.data.tables.find((entry) => entry?.name === tableName)
          : null;
        const rowCount = Array.isArray(table?.rows) ? table.rows.length : 0;
        if (collections[collection].length !== rowCount) problems.push('runtime_manifest_target_table_mismatch');
      }
    }
  }
  const durableJobs = runtime?.durableJobs;
  if (!isPlainRecord(durableJobs) || durableJobs.sealed !== true
    || durableJobs.pendingReconciliation !== true
    || !isPlainRecord(durableJobs.collections) || !isPlainRecord(durableJobs.counts)) {
    problems.push('runtime_manifest_durable_jobs_missing');
  } else {
    for (const collection of Object.keys(RUNTIME_DURABLE_JOB_TABLES)) {
      const rows = durableJobs.collections[collection];
      if (!Array.isArray(rows)) {
        problems.push('runtime_manifest_durable_jobs_invalid');
        continue;
      }
      const activeStatuses = ISOLATED_RESTORE_DURABLE_JOB_ACTIVE_STATUSES[collection] ?? [];
      for (const record of rows) {
        if (!isPlainRecord(record)
          || record.state !== 'pending_reconciliation'
          || record.active !== false
          || record.pendingReconciliation !== true
          || record.inFlight !== false
          || record.replayable !== false
          || activeStatuses.includes(record.status)) {
          problems.push('runtime_manifest_durable_jobs_active');
          break;
        }
        if (collection === 'prompt_runs' && record.hasLease !== false) {
          problems.push('runtime_manifest_durable_jobs_active');
          break;
        }
        if (collection === 'goals' && record.dispatchFrozen !== true
          && !['draft', 'completed', 'cancelled', 'archived', 'deleted'].includes(record.status)) {
          problems.push('runtime_manifest_durable_jobs_active');
          break;
        }
      }
      if (durableJobs.counts[collection] !== rows.length) {
        problems.push('runtime_manifest_durable_job_count_mismatch');
      }
      const tableName = RUNTIME_DURABLE_JOB_TABLES[collection];
      if (isPlainRecord(targetAfter?.data)) {
        const table = Array.isArray(targetAfter.data.tables)
          ? targetAfter.data.tables.find((entry) => entry?.name === tableName)
          : null;
        const rowCount = Array.isArray(table?.rows) ? table.rows.length : 0;
        if (rows.length !== rowCount) problems.push('runtime_manifest_durable_job_target_table_mismatch');
      }
    }
  }
  const outbox = runtime?.outbox;
  if (!isPlainRecord(outbox) || outbox.sealed !== true || outbox.pendingReconciliation !== true
    || typeof outbox.present !== 'boolean' || !isPlainRecord(outbox.counts)) {
    problems.push('runtime_manifest_outbox_missing');
  } else {
    for (const field of ['inflight', 'leased', 'dispatchable']) {
      if (outbox.counts[field] !== 0) problems.push('runtime_manifest_outbox_dispatchable');
    }
    const outboxTable = Array.isArray(targetAfter?.data?.tables)
      ? targetAfter.data.tables.find((entry) => entry?.name === 'shall_offline_outbox')
      : null;
    if (outbox.present) {
      if (!outboxTable) problems.push('runtime_manifest_outbox_target_table_missing');
      else if (outbox.counts.entries !== outboxTable.rows.length) problems.push('runtime_manifest_outbox_count_mismatch');
  } else if (outboxTable) {
      problems.push('runtime_manifest_outbox_count_mismatch');
    }
  }
  const blockingControls = runtime?.blockingControls;
  if (!isPlainRecord(blockingControls) || blockingControls.sealed !== true
    || blockingControls.preserved !== true || typeof blockingControls.present !== 'boolean'
    || !isPlainRecord(blockingControls.counts)) {
    problems.push('runtime_manifest_blocking_controls_missing');
  } else {
    const controlTableNames = {
      emergencyStops: 'emergency_stops',
      emergencyFreezeScopes: 'emergency_freeze_scopes',
      emergencyStopTargets: 'emergency_stop_targets',
      emergencyStopEvents: 'emergency_stop_events',
      stopControlGates: 'stop_control_gates',
    };
    for (const [field, tableName] of Object.entries(controlTableNames)) {
      const table = Array.isArray(targetAfter?.data?.tables)
        ? targetAfter.data.tables.find((entry) => entry?.name === tableName)
        : null;
      const rowCount = Array.isArray(table?.rows) ? table.rows.length : 0;
      if (blockingControls.counts[field] !== rowCount) {
        problems.push('runtime_manifest_blocking_control_count_mismatch');
      }
    }
    const controlCounts = blockingControls.counts;
    if (controlCounts.emergencyStopsActive
        !== controlCounts.emergencyStopsRequested + controlCounts.emergencyStopsConfirmed
      || controlCounts.emergencyStopsActive > controlCounts.emergencyStops
      || controlCounts.emergencyStopsActive + controlCounts.emergencyStopsResumed > controlCounts.emergencyStops) {
      problems.push('runtime_manifest_blocking_control_counts_invalid');
    }
  }
  const goalApprovalReconciliation = manifest.goalApprovalReconciliation;
  if (!isPlainRecord(goalApprovalReconciliation)
    || goalApprovalReconciliation.schema !== ISOLATED_RESTORE_GOAL_APPROVAL_RECONCILIATION_SCHEMA
    || typeof goalApprovalReconciliation.pendingOwnerReconciliation !== 'boolean'
    || !Number.isSafeInteger(goalApprovalReconciliation.pendingDecisions)
    || !Array.isArray(goalApprovalReconciliation.pendingGoals)
    || (goalApprovalReconciliation.restoreEpoch !== undefined
      && (!Number.isSafeInteger(goalApprovalReconciliation.restoreEpoch)
        || goalApprovalReconciliation.restoreEpoch < 0))) {
    problems.push('runtime_manifest_goal_approval_reconciliation_invalid');
  }
  const restoredState = manifest.restoredState;
  if (!isPlainRecord(restoredState) || !Array.isArray(restoredState.tables)
    || !Array.isArray(restoredState.profileFiles)) {
    problems.push('runtime_manifest_restored_state_invalid');
  } else if (!isPlainRecord(targetAfter)) {
    problems.push('runtime_manifest_target_manifest_required');
  } else {
    const schema = targetAfter.schema;
    if (!isPlainRecord(schema) || schema.version !== restoredState.schemaVersion) {
      problems.push('runtime_manifest_schema_mismatch');
    }
    if (!isPlainRecord(schema) || !Array.isArray(schema.migrations)
      || (schema.migrations[schema.migrations.length - 1] ?? null) !== restoredState.migrationHead) {
      problems.push('runtime_manifest_schema_mismatch');
    }
    if (isPlainRecord(targetAfter.data) && Array.isArray(targetAfter.data.tables)) {
      const collected = targetAfter.data.tables;
      if (collected.length !== restoredState.tableCount || collected.length !== restoredState.tables.length) {
        problems.push('runtime_manifest_table_set_mismatch');
      }
      if (restoredState.tablesDigest !== sha256Hex(canonicalJson(restoredState.tables))) {
        problems.push('runtime_manifest_tables_digest_invalid');
      }
      let totalRows = 0;
      let totalBytes = 0;
      for (const table of restoredState.tables) {
        const actual = collected.find((entry) => entry?.name === table?.name);
        const actualRows = Array.isArray(actual?.rows) ? actual.rows.length : 0;
        const actualBytes = Array.isArray(actual?.rows)
          ? actual.rows.reduce((sum, row) => sum + (Number.isSafeInteger(row?.bytes) ? row.bytes : 0), 0)
          : 0;
        totalRows += actualRows;
        totalBytes += actualBytes;
        if (!actual || actualRows !== table.rows || actualBytes !== table.bytes) {
          problems.push('runtime_manifest_table_mismatch');
        }
      }
      if (totalRows !== restoredState.rowCount) problems.push('runtime_manifest_row_count_mismatch');
      if (totalBytes !== restoredState.byteCount) problems.push('runtime_manifest_byte_count_mismatch');
    } else {
      problems.push('runtime_manifest_target_tables_required');
    }
    if (Array.isArray(targetAfter.files)) {
      if (targetAfter.files.length !== restoredState.profileFiles.length) {
        problems.push('runtime_manifest_profile_files_mismatch');
      }
      for (const file of restoredState.profileFiles) {
        const actual = targetAfter.files.find((entry) => entry?.path === file?.path);
        if (!actual || actual.sha256 !== file.sha256 || actual.bytes !== file.bytes || actual.mode !== file.mode) {
          problems.push('runtime_manifest_profile_files_mismatch');
        }
      }
    } else {
      problems.push('runtime_manifest_target_files_required');
    }
  }
  // The resealable SHA-256 seal only proves internal consistency. Anchor the
  // manifest's restoredState to the actual target with the authoritative
  // service verifier (it re-reads the target audit chain/report, database
  // rows and profile files; W414-F1/F2/F3). Only the restored-state claims
  // are anchored here: runtime collection semantics (active/trusted) remain
  // the evaluator's job (W414-F4 boundary).
  const actualTargetDir = typeof targetDir === 'string' && targetDir.length > 0
    ? targetDir
    : (typeof targetAfter?.profile?.path === 'string' && targetAfter.profile.path.length > 0
      ? targetAfter.profile.path
      : null);
  let authenticity = null;
  if (actualTargetDir === null) {
    problems.push('runtime_manifest_authoritative_target_required');
  } else {
    let authoritative = null;
    try {
      authoritative = verifyRestoreRuntimeManifest({
        targetDir: actualTargetDir,
        ...(passphrase === undefined ? {} : { passphrase }),
      });
    } catch {
      problems.push('runtime_manifest_authoritative_verification_failed');
    }
    if (authoritative !== null) {
      authenticity = authoritative.authenticity ?? null;
      if (authenticity?.authenticated !== true) {
        problems.push('runtime_manifest_authenticity_unverified');
      }
    }
    if (authoritative !== null && isPlainRecord(restoredState)) {
      if (restoredState.schemaVersion !== authoritative.schemaVersion
        || restoredState.migrationHead !== authoritative.migrationHead
        || restoredState.migrationCount !== authoritative.migrationCount
        || restoredState.migrationsSha256 !== authoritative.migrationsSha256) {
        problems.push('runtime_manifest_authoritative_migration_mismatch');
      }
      if (restoredState.tableCount !== authoritative.tableCount
        || restoredState.rowCount !== authoritative.rowCount
        || restoredState.byteCount !== authoritative.byteCount
        || restoredState.tablesDigest !== authoritative.tablesDigest
        || !Array.isArray(restoredState.tables)
        || canonicalJson(restoredState.tables) !== canonicalJson(authoritative.tables)) {
        problems.push('runtime_manifest_authoritative_tables_mismatch');
      }
      if (restoredState.profileFilesDigest !== authoritative.profileFilesDigest
        || !Array.isArray(restoredState.profileFiles)
        || canonicalJson(restoredState.profileFiles) !== canonicalJson(authoritative.profileFiles)) {
        problems.push('runtime_manifest_authoritative_profile_files_mismatch');
      }
      if (restoredState.databaseFile !== authoritative.databaseFile) {
        problems.push('runtime_manifest_authoritative_database_file_mismatch');
      }
    }
    if (authoritative !== null && isPlainRecord(manifest.runtime)
      && isPlainRecord(manifest.runtime.counts)
      && canonicalJson(manifest.runtime.counts) !== canonicalJson(authoritative.runtimeCounts)) {
      problems.push('runtime_manifest_authoritative_runtime_counts_mismatch');
    }
    if (authoritative !== null && isPlainRecord(manifest.runtime?.durableJobs)
      && isPlainRecord(manifest.runtime.durableJobs.counts)
      && canonicalJson(manifest.runtime.durableJobs.counts) !== canonicalJson(authoritative.durableJobCounts)) {
      problems.push('runtime_manifest_authoritative_durable_job_counts_mismatch');
    }
    if (authoritative !== null && isPlainRecord(manifest.runtime?.outbox)
      && isPlainRecord(manifest.runtime.outbox.counts)
      && (canonicalJson(manifest.runtime.outbox.counts) !== canonicalJson(authoritative.outboxCounts)
        || manifest.runtime.outbox.present !== authoritative.outbox?.present)) {
      problems.push('runtime_manifest_authoritative_outbox_counts_mismatch');
    }
    if (authoritative !== null && isPlainRecord(manifest.runtime?.blockingControls)
      && isPlainRecord(manifest.runtime.blockingControls.counts)
      && (canonicalJson(manifest.runtime.blockingControls.counts) !== canonicalJson(authoritative.blockingControlCounts)
        || manifest.runtime.blockingControls.present !== authoritative.blockingControls?.present)) {
      problems.push('runtime_manifest_authoritative_blocking_control_counts_mismatch');
    }
    if (authoritative !== null && isPlainRecord(goalApprovalReconciliation)
      && canonicalJson(goalApprovalReconciliation) !== canonicalJson(authoritative.goalApprovalReconciliation)) {
      problems.push('runtime_manifest_goal_approval_reconciliation_mismatch');
    }
  }
  const unique = [...new Set(problems)];
  return {
    ok: unique.length === 0,
    problems: unique,
    authenticity,
    runtime: unique.length === 0 ? collections : null,
    durableJobs: unique.length === 0 && isPlainRecord(durableJobs)
      ? { collections: durableJobs.collections, counts: durableJobs.counts }
      : null,
    outbox: unique.length === 0 && isPlainRecord(outbox)
      ? {
        present: outbox.present,
        sealed: outbox.sealed,
        pendingReconciliation: outbox.pendingReconciliation,
        counts: outbox.counts,
      }
      : null,
    blockingControls: unique.length === 0 && isPlainRecord(blockingControls)
      ? {
        present: blockingControls.present,
        sealed: blockingControls.sealed,
        preserved: blockingControls.preserved,
        policy: blockingControls.policy,
        counts: blockingControls.counts,
      }
      : null,
    goalApprovalReconciliation: unique.length === 0 && isPlainRecord(goalApprovalReconciliation)
      ? goalApprovalReconciliation
      : null,
  };
}

const HARDENING_TABLE_SET = new Set(ISOLATED_RESTORE_HARDENING_TABLES);

function collectedTableRowMap(container, tableName) {
  const table = container?.data?.tables?.find?.((entry) => entry?.name === tableName);
  if (!Array.isArray(table?.rows)) return null;
  const map = new Map();
  for (const row of table.rows) {
    if (!isPlainRecord(row) || typeof row.id !== 'string') continue;
    map.set(row.id, { sha256: row.sha256, bytes: row.bytes });
  }
  return map;
}

/**
 * Verify that the report's sanctioned hardening record exactly explains every
 * source→restored row difference in the caller-collected manifests and that
 * no changed row lies outside the hardening table allow-list.
 *
 * The evaluator accepts sanctioned row changes only when this returns ok:true;
 * otherwise the data check keeps its normal changed-row blockers.
 */
export function verifyServiceRestoreHardening(report, { sourceBefore, targetAfter } = {}) {
  const problems = [];
  const hardening = report?.hardening;
  if (!isPlainRecord(hardening)) {
    return { ok: false, problems: ['restore_hardening_missing'], hardening: null };
  }
  if (hardening.schema !== ISOLATED_RESTORE_HARDENING_SCHEMA) problems.push('restore_hardening_schema_invalid');
  if (hardening.applied !== true) problems.push('restore_hardening_not_applied');
  if (hardening.transactional !== true) problems.push('restore_hardening_not_transactional');
  if (!Array.isArray(hardening.transformations)) problems.push('restore_hardening_transformations_invalid');

  const claimed = new Map();
  for (const entry of Array.isArray(hardening.transformations) ? hardening.transformations : []) {
    if (!isPlainRecord(entry) || typeof entry.table !== 'string'
      || !HARDENING_TABLE_SET.has(entry.table) || !Array.isArray(entry.changedRows)
      || entry.changedRows.some((id) => typeof id !== 'string' || id.length === 0)
      || new Set(entry.changedRows).size !== entry.changedRows.length
      || (entry.changedCount !== undefined && entry.changedCount !== entry.changedRows.length)
      || !Array.isArray(entry.changedRowDigests)
      || entry.changedRowDigests.length !== entry.changedRows.length
      || claimed.has(entry.table)) {
      problems.push('restore_hardening_transformation_invalid');
      continue;
    }
    const ids = new Set(entry.changedRows);
    const digests = new Map();
    for (const row of entry.changedRowDigests) {
      if (!isPlainRecord(row) || typeof row.id !== 'string' || !ids.has(row.id)
        || typeof row.beforeSha256 !== 'string' || typeof row.afterSha256 !== 'string'
        || !Number.isSafeInteger(row.beforeBytes) || !Number.isSafeInteger(row.afterBytes)
        || digests.has(row.id)) {
        problems.push('restore_hardening_row_digest_invalid');
        continue;
      }
      digests.set(row.id, {
        beforeSha256: row.beforeSha256,
        afterSha256: row.afterSha256,
        beforeBytes: row.beforeBytes,
        afterBytes: row.afterBytes,
      });
    }
    if (digests.size !== ids.size) problems.push('restore_hardening_row_digest_invalid');
    claimed.set(entry.table, { ids, digests });
  }
  let claimedTotal = 0;
  for (const entry of claimed.values()) claimedTotal += entry.ids.size;
  if (!Number.isSafeInteger(hardening.totals?.rowsChanged) || hardening.totals.rowsChanged !== claimedTotal) {
    problems.push('restore_hardening_total_mismatch');
  }

  const sourceTables = new Map();
  const targetTables = new Map();
  const sourceList = sourceBefore?.data?.tables;
  const targetList = targetAfter?.data?.tables;
  if (!Array.isArray(sourceList) || !Array.isArray(targetList)) {
    problems.push('restore_hardening_manifests_required');
  } else {
    for (const entry of sourceList) if (typeof entry?.name === 'string') sourceTables.set(entry.name, entry);
    for (const entry of targetList) if (typeof entry?.name === 'string') targetTables.set(entry.name, entry);
    for (const table of HARDENING_TABLE_SET) {
      const sourceRows = collectedTableRowMap(sourceBefore, table) ?? new Map();
      const targetRows = collectedTableRowMap(targetAfter, table) ?? new Map();
      const changed = [];
      for (const id of new Set([...sourceRows.keys(), ...targetRows.keys()])) {
        const a = sourceRows.get(id);
        const b = targetRows.get(id);
        if (a && b && a.sha256 === b.sha256 && a.bytes === b.bytes) continue;
        changed.push(id);
      }
      const claimedForTable = claimed.get(table) ?? { ids: new Set(), digests: new Map() };
      const actual = changed.sort();
      const expected = [...claimedForTable.ids].sort();
      if (canonicalJson(actual) !== canonicalJson(expected)) {
        problems.push(`restore_hardening_changed_rows_mismatch:${table}`);
      }
      for (const id of changed) {
        const a = sourceRows.get(id);
        const b = targetRows.get(id);
        const claim = claimedForTable.digests.get(id);
        if (!claim || !a || !b
          || a.sha256 !== claim.beforeSha256 || a.bytes !== claim.beforeBytes
          || b.sha256 !== claim.afterSha256 || b.bytes !== claim.afterBytes) {
          problems.push(`restore_hardening_row_digest_mismatch:${table}`);
        }
      }
    }
    // No changed row may live outside the hardening allow-list (compare only
    // tables present on both sides; added/missing tables are data blockers on
    // their own and are not converted into sanctioned changes here).
    // Sanctioned row-excluded tables are legitimately emptied and are covered
    // by the evaluator's own row-exclusion check, not by this hardening record.
    const sanctionedExcluded = new Set();
    const rowExclusions = mapServiceRowExclusions(report);
    if (rowExclusions) {
      for (const list of Object.values(rowExclusions)) {
        for (const name of list) sanctionedExcluded.add(name);
      }
    }
    for (const name of sourceTables.keys()) {
      if (!targetTables.has(name) || HARDENING_TABLE_SET.has(name) || sanctionedExcluded.has(name)) continue;
      const sourceRows = collectedTableRowMap(sourceBefore, name);
      const targetRows = collectedTableRowMap(targetAfter, name);
      if (!sourceRows || !targetRows) continue;
      for (const id of new Set([...sourceRows.keys(), ...targetRows.keys()])) {
        const a = sourceRows.get(id);
        const b = targetRows.get(id);
        if (a && b && a.sha256 === b.sha256 && a.bytes === b.bytes) continue;
        problems.push('restore_hardening_unexpected_change');
        break;
      }
    }
  }
  const unique = [...new Set(problems)];
  if (unique.length > 0) return { ok: false, problems: unique, hardening: null };
  return {
    ok: true,
    problems: [],
    hardening: {
      schema: hardening.schema,
      policy: hardening.policy,
      applied: true,
      transactional: true,
      at: hardening.at,
      transformations: hardening.transformations
        .filter((entry) => entry.changedCount > 0)
        .map((entry) => ({
          table: entry.table,
          changedRows: entry.changedRowDigests.map((row) => ({
            id: row.id,
            beforeSha256: row.beforeSha256,
            afterSha256: row.afterSha256,
            beforeBytes: row.beforeBytes,
            afterBytes: row.afterBytes,
          })),
        })),
      rowsChanged: claimedTotal,
    },
  };
}

function mapServiceSteps(steps) {
  if (!Array.isArray(steps)) return undefined;
  return steps.map((step) => ({
    name: step?.name,
    outcome: step?.outcome,
  }));
}

function mapServiceDataLoss(report) {
  const loss = report?.dataComparison?.dataLoss;
  if (!loss || loss.status !== 'measured') return undefined;
  if (!Number.isSafeInteger(loss.rows) || !Number.isSafeInteger(loss.bytes)) return undefined;
  const receipt = { rows: loss.rows, bytes: loss.bytes };
  for (const field of ['intentionalRows', 'intentionalBytes', 'unintendedRows', 'unintendedBytes']) {
    if (Number.isSafeInteger(loss[field]) && loss[field] >= 0) receipt[field] = loss[field];
  }
  return receipt;
}

/**
 * Build the evaluator input's restore/backup/receipts fields from the actual
 * service report, receipt chain and verified-backup result.
 *
 * `sourceBefore`, `sourceAfter`, `targetBefore` and `targetAfter` are the
 * caller-collected manifests (see collectRestoreDrillManifest). Only the
 * report-derived pieces that represent exclusion/sanction evidence are added
 * here, identically to sourceBefore and sourceAfter so their digests remain
 * comparable.
 */
export function mapServiceRestoreToDrillInput({
  report,
  receipts,
  verifiedBackup,
  sourceBefore,
  sourceAfter,
  targetBefore,
  targetAfter,
  targetDir,
  passphrase,
  targetProfileId,
} = {}) {
  if (!report || typeof report !== 'object') throw new Error('mapServiceRestoreToDrillInput requires the recovery report');
  const excluded = mapServiceExcludedFiles(report.archive?.excludedFiles);
  const excludedData = mapServiceRowExclusions(report);
  const shared = { excluded };
  if (excludedData !== null) shared.excludedData = excludedData;
  const withExclusions = (manifest) => (manifest ? { ...manifest, ...shared } : manifest);

  const receiptList = Array.isArray(receipts) ? receipts : [];
  const tip = receiptList.length > 0 ? receiptList[receiptList.length - 1] : null;
  const attemptId = typeof tip?.receiptHash === 'string' && tip.receiptHash.length > 0 ? tip.receiptHash : null;

  const verifiedBinding = verifiedBackup?.ok === true
    && verifiedBackup.archiveSha256 === report.archive?.archiveSha256
    && verifiedBackup.backupId === report.archive?.backupId;
  const backup = {
    id: report.archive?.backupId,
    archiveSha256: report.archive?.archiveSha256,
    outcome: verifiedBinding ? 'ok' : 'unverified',
    excluded,
  };
  if (excludedData !== null) backup.excludedData = excludedData;

  const restore = {
    attemptId,
    // Semantic equivalence only: the service's own complete outcome is mapped
    // to the evaluator's completed token; every other outcome is passed
    // through unchanged and therefore blocks.
    outcome: report.outcome === 'restored_and_schema_verified' ? 'completed' : (report.outcome ?? null),
    target: {
      profileId: targetProfileId,
      path: report.target?.canonicalPath,
    },
  };
  const steps = mapServiceSteps(report.steps);
  if (steps !== undefined) restore.steps = steps;
  if (report.space !== undefined) restore.space = report.space;
  if (report.target?.createdNew === true) restore.overwroteExisting = false;
  if (report.target?.isolated === true) restore.promoted = false;

  const receiptsOut = {};
  if (report.recoveryTime?.status === 'measured') {
    receiptsOut.recovery = {
      startedAt: report.recoveryTime.startedAt,
      finishedAt: report.recoveryTime.finishedAt,
    };
  }
  const dataLoss = mapServiceDataLoss(report);
  if (dataLoss !== undefined) receiptsOut.dataLoss = dataLoss;

  // The sealed restored-runtime manifest is actual evidence only when its
  // SHA-256 seal and restored-state facts verify against the caller-collected
  // target manifest. Otherwise the runtime evidence is omitted and the
  // evaluator keeps reporting runtime_manifest_missing.
  let targetAfterOut = targetAfter;
  let goalApprovalReconciliation;
  if (report.runtimeManifest !== undefined && report.runtimeManifest !== null) {
    const verifiedRuntime = verifyServiceRuntimeManifest(report.runtimeManifest, { targetAfter, targetDir, passphrase });
    if (verifiedRuntime.ok) {
      targetAfterOut = { ...targetAfter, runtime: verifiedRuntime.runtime };
      if (verifiedRuntime.durableJobs !== null) {
        targetAfterOut = { ...targetAfterOut, durableJobs: verifiedRuntime.durableJobs };
      }
      if (verifiedRuntime.outbox !== null) {
        targetAfterOut = { ...targetAfterOut, outbox: verifiedRuntime.outbox };
      }
      if (verifiedRuntime.blockingControls !== null) {
        targetAfterOut = { ...targetAfterOut, blockingControls: verifiedRuntime.blockingControls };
      }
      if (verifiedRuntime.goalApprovalReconciliation !== null
        && verifiedRuntime.goalApprovalReconciliation !== undefined) {
        goalApprovalReconciliation = verifiedRuntime.goalApprovalReconciliation;
      }
    }
  }
  // Genuine product-db account evidence (schema v2) is attached to the default
  // evaluator input ONLY when the sealed report evidence verifies against the
  // actual source+target DB rows and the collected manifests. The opt-in v1
  // caller-supplied helper (applyVerifiedServiceAccountManifests) is never
  // called here; no caller-provided account value is accepted.
  let sourceBeforeOut = withExclusions(sourceBefore);
  let sourceAfterOut = withExclusions(sourceAfter);
  if (report.accountEvidence !== undefined && report.accountEvidence !== null) {
    const verifiedAccount = verifyServiceAccountEvidence(report, {
      sourceBefore,
      sourceAfter,
      targetAfter,
      targetDir,
      passphrase,
    });
    if (verifiedAccount.ok) {
      sourceBeforeOut = { ...sourceBeforeOut, account: verifiedAccount.sourceAccount };
      if (isPlainRecord(sourceAfterOut)) {
        sourceAfterOut = { ...sourceAfterOut, account: verifiedAccount.sourceAccount };
      }
      targetAfterOut = { ...targetAfterOut, account: verifiedAccount.targetAccount };
    }
  }

  // Sanctioned hardening evidence is forwarded ONLY after it exactly explains
  // every source→restored row difference in the collected manifests. If it is
  // missing or inconsistent, `hardening` is absent and the evaluator's data
  // check keeps its normal changed-row blockers.
  const verifiedHardening = verifyServiceRestoreHardening(report, { sourceBefore, targetAfter });

  return {
    sourceBefore: sourceBeforeOut,
    sourceAfter: sourceAfterOut,
    targetBefore,
    targetAfter: targetAfterOut,
    backup,
    restore,
    receipts: receiptsOut,
    ...(verifiedHardening.ok ? { hardening: verifiedHardening.hardening } : {}),
    ...(goalApprovalReconciliation !== undefined ? { goalApprovalReconciliation } : {}),
  };
}

/**
 * Create the sealed restoreDrill plan from a service recovery report.
 * expectedSchema is the caller's sealed expectation (version + ordered
 * migration chain); it is never derived from the restored schema here.
 */
export function mapServiceRestoreToDrillPlan({
  report,
  sourceProfileId,
  targetProfileId,
  planId,
  expectedSchema,
  maxRecoveryMs = null,
  maxDataLossRows = null,
  maxDataLossBytes = null,
} = {}, options = {}) {
  if (!report || typeof report !== 'object') throw new Error('mapServiceRestoreToDrillPlan requires the recovery report');
  if (!expectedSchema) throw new Error('mapServiceRestoreToDrillPlan requires the sealed expectedSchema');
  return createRestoreDrillPlan({
    planId,
    source: { profileId: sourceProfileId, path: report.target?.liveDataDir },
    target: {
      profileId: targetProfileId,
      path: report.target?.canonicalPath,
      isolated: report.target?.isolated === true,
    },
    backup: {
      id: report.archive?.backupId,
      archiveSha256: report.archive?.archiveSha256,
    },
    expectedSchema,
    // A plan with no required categories would make the exclusion checks
    // vacuous. This adapter requires the four path categories and the two
    // sanctioned row-exclusion categories so a missing evidence array blocks.
    requiredExclusionCategories: [...PATH_EXCLUSION_CATEGORIES],
    requiredRowExclusionCategories: [...RESTORE_EVIDENCE_ROW_EXCLUSION_CATEGORIES],
    maxRecoveryMs,
    maxDataLossRows,
    maxDataLossBytes,
  }, options);
}

/**
 * High-level convenience mapper: build the sealed plan and the evaluator input
 * from actual service evidence, then evaluate with the merged restoreDrill.
 * Returns { plan, input, report }.
 */
export function evaluateServiceRestoreEvidence({
  report,
  receipts,
  verifiedBackup,
  sourceBefore,
  sourceAfter,
  targetBefore,
  targetAfter,
  targetDir,
  passphrase,
  sourceProfileId,
  targetProfileId,
  planId,
  expectedSchema,
  maxRecoveryMs = null,
  maxDataLossRows = null,
  maxDataLossBytes = null,
} = {}, options = {}) {
  const plan = mapServiceRestoreToDrillPlan({
    report, sourceProfileId, targetProfileId, planId, expectedSchema,
    maxRecoveryMs, maxDataLossRows, maxDataLossBytes,
  }, options);
  const input = {
    plan,
    ...mapServiceRestoreToDrillInput({
      report, receipts, verifiedBackup,
      sourceBefore, sourceAfter, targetBefore, targetAfter, targetDir,
      passphrase, targetProfileId,
    }),
  };
  const evaluated = evaluateRestoreRehearsal(input, options);
  // W581-F2 keyed authenticity (W686-F2-F1 strict boundary). The evaluator
  // verdict may only pass when the keyed HMAC tag verified with the backup
  // passphrase (`authenticity.authenticated === true`). Keyed evidence
  // without a passphrase (`key-required`), legacy-unkeyed evidence without a
  // key, and any failed verification all block: an explicit `legacy-unkeyed`
  // status stays visible for honest compatibility, but never yields a pass or
  // a zero-blocker verdict.
  const actualTargetDir = typeof targetDir === 'string' && targetDir.length > 0
    ? targetDir
    : (typeof targetAfter?.profile?.path === 'string' && targetAfter.profile.path.length > 0
      ? targetAfter.profile.path
      : (typeof report?.target?.canonicalPath === 'string' && report.target.canonicalPath.length > 0
        ? report.target.canonicalPath
        : null));
  let authenticity;
  if (actualTargetDir === null) {
    const receiptsDeclareKeyed = Array.isArray(receipts)
      && receipts.some((receipt) => isPlainRecord(receipt)
        && Object.prototype.hasOwnProperty.call(receipt, 'authenticity'));
    authenticity = receiptsDeclareKeyed
      ? {
        ok: false, keyed: true, authenticated: false, status: 'key-required',
        note: 'keyed restore evidence: an authoritative targetDir and the backup passphrase are required to verify the authenticity tag',
      }
      : {
        ok: false, keyed: false, authenticated: false, status: 'unavailable',
        note: 'no target directory was supplied; keyed authenticity could not be checked',
      };
  } else {
    try {
      authenticity = verifyRestoreEvidenceAuthenticity({
        targetDir: actualTargetDir,
        ...(passphrase === undefined ? {} : { passphrase }),
      });
    } catch (error) {
      authenticity = {
        ok: false,
        keyed: error?.code !== 'ERR_RESTORE_AUTHENTICITY_UNKEYED',
        authenticated: false,
        status: 'failed',
        errorCode: typeof error?.code === 'string' ? error.code : null,
        note: 'keyed restore evidence authenticity verification failed; no pass is claimed',
      };
    }
  }
  let finalReport = evaluated;
  if (authenticity.authenticated !== true) {
    const authenticityStatus = typeof authenticity.status === 'string' ? authenticity.status : 'unverified';
    const blocker = {
      code: 'restore_authenticity_unverified',
      message: authenticity.keyed === false
        ? 'restore evidence is legacy unkeyed SHA-256 consistency-only and is not authenticated by a keyed HMAC; a pass requires backup-passphrase-verified keyed authenticity'
        : 'keyed restore evidence authenticity is not verified (supply the backup passphrase; wrong key or tampered evidence is refused)',
      authenticityStatus,
    };
    finalReport = {
      ...evaluated,
      verdict: 'blocked',
      ok: false,
      blockers: Array.isArray(evaluated.blockers) ? [...evaluated.blockers, blocker] : [blocker],
      diff: { ...evaluated.diff, identical: false },
      authenticity,
    };
  } else {
    finalReport = { ...evaluated, authenticity };
  }
  return { plan, input, report: finalReport, authenticity };
}

// ---------------------------------------------------------------------------
// Sealed account manifest — CALLER-SUPPLIED CONTRACT ONLY (product model absent)
// ---------------------------------------------------------------------------
//
// The product has no account consent/revocation epoch model:
//   - no consentEpoch / revocationEpoch column or table exists in any of the
//     67 migrations; capture consent is an in-memory, per-preview state
//     machine, never an account epoch;
//   - the only durable security ledger is the V7 backup security metadata
//     ({ epochs: { access, device, publication }, revoked[], published[] }
//     persisted in workforce_settings key 'v7.backup.state.v1'), which is
//     domain-scoped, has three domain epochs instead of one account
//     revocationEpoch, and has no consent epoch at all;
//   - shall_accounts and every account/session/identity row is deliberately
//     excluded from an isolated full-database archive, and
//     verifyArchiveInternal rejects an account-bound archive, so no accountId
//     can be attested from the backup or the restored target.
//
// restoreEvidenceAdapter therefore never derives these four values. The
// helpers below verify/seal an EXPLICITLY caller-supplied account manifest
// whose provenance says exactly that (evidenceSource:'caller-supplied',
// productModel:'absent'). They are a contract for a future real product
// model, not product evidence today: createSealedAccountManifest is a pure
// fixture/contract helper, applyVerifiedServiceAccountManifests is NOT called
// by mapServiceRestoreToDrillInput / evaluateServiceRestoreEvidence, and the
// real restore path stays blocked with account_manifest_missing x2.

export const RESTORE_EVIDENCE_ACCOUNT_MANIFEST_SCHEMA = 'shall.isolated-full-restore.account-manifest.v1';
export const RESTORE_EVIDENCE_ACCOUNT_MANIFEST_VERSION = 1;
export const RESTORE_EVIDENCE_ACCOUNT_MANIFEST_PROVENANCE = Object.freeze({
  evidenceSource: 'caller-supplied',
  productModel: 'absent',
});

const ACCOUNT_MANIFEST_HEX64 = /^[0-9a-f]{64}$/;

function isHex64(value) {
  return typeof value === 'string' && ACCOUNT_MANIFEST_HEX64.test(value);
}

/**
 * The actual evidence facts an account manifest is bound to: profileId,
 * profile path, schema, data, files and audit of the collected restoreDrill
 * manifest. `account`, `runtime`, `isolated` and adapter-added `excluded` /
 * `excludedData` are deliberately not part of this binding.
 */
function accountBindingEvidence(manifest) {
  if (!isPlainRecord(manifest)) return null;
  const profile = isPlainRecord(manifest.profile) ? manifest.profile : {};
  return {
    profileId: typeof profile.profileId === 'string' ? profile.profileId : null,
    profilePath: typeof profile.path === 'string' ? profile.path : null,
    schema: manifest.schema ?? null,
    data: manifest.data ?? null,
    files: manifest.files ?? null,
    audit: manifest.audit ?? null,
  };
}

/** sha256(canonicalJson(accountBindingEvidence(manifest))). */
export function accountEvidenceBindingDigest(manifest) {
  return sha256Hex(canonicalJson(accountBindingEvidence(manifest)));
}

function normalizeCallerAccount(account) {
  if (!isPlainRecord(account)) return { account: null, problems: ['account_manifest_account_invalid'] };
  const problems = [];
  const accountId = typeof account.accountId === 'string' && account.accountId.length > 0 ? account.accountId : null;
  if (accountId === null) problems.push('account_manifest_account_id_invalid');
  const { consentEpoch, revocationEpoch } = account;
  if (!Number.isSafeInteger(consentEpoch) || consentEpoch < 0) problems.push('account_manifest_consent_epoch_invalid');
  if (!Number.isSafeInteger(revocationEpoch) || revocationEpoch < 0) problems.push('account_manifest_revocation_epoch_invalid');
  const revoked = [];
  if (account.revoked !== undefined) {
    if (!Array.isArray(account.revoked)) {
      problems.push('account_manifest_revoked_invalid');
    } else {
      for (const item of account.revoked) {
        let id = null;
        if (typeof item === 'string' && item.length > 0) id = item;
        else if (isPlainRecord(item)) {
          if (typeof item.id === 'string' && item.id.length > 0) id = item.id;
          else if (typeof item.subject === 'string' && item.subject.length > 0) id = item.subject;
        }
        if (id === null) {
          problems.push('account_manifest_revoked_invalid');
          continue;
        }
        if (!revoked.includes(id)) revoked.push(id);
      }
    }
  }
  if (problems.length > 0) return { account: null, problems: [...new Set(problems)] };
  revoked.sort();
  return { account: { accountId, consentEpoch, revocationEpoch, revoked }, problems: [] };
}

/**
 * Build a sealed account manifest for an EXPLICITLY caller-supplied account
 * snapshot (product model absent — contract fixture only). The manifest is
 * bound to `actualManifest`, the collected restoreDrill manifest for the same
 * side, through profileId + accountEvidenceBindingDigest(actualManifest).
 * The SHA-256 seal is an integrity check over canonical JSON, not a signature.
 */
export function createSealedAccountManifest({ account, side, actualManifest } = {}) {
  const normalized = normalizeCallerAccount(account);
  if (normalized.problems.length > 0) {
    throw new Error(`createSealedAccountManifest: invalid account (${normalized.problems.join(', ')})`);
  }
  if (side !== 'source' && side !== 'target') {
    throw new Error('createSealedAccountManifest: side must be source or target');
  }
  const profileId = isPlainRecord(actualManifest?.profile) && typeof actualManifest.profile.profileId === 'string'
    ? actualManifest.profile.profileId : null;
  if (profileId === null || profileId.length === 0) {
    throw new Error('createSealedAccountManifest: actualManifest.profile.profileId is required for binding');
  }
  const unsigned = {
    schema: RESTORE_EVIDENCE_ACCOUNT_MANIFEST_SCHEMA,
    version: RESTORE_EVIDENCE_ACCOUNT_MANIFEST_VERSION,
    provenance: { ...RESTORE_EVIDENCE_ACCOUNT_MANIFEST_PROVENANCE },
    side,
    binding: {
      profileId,
      evidenceDigest: accountEvidenceBindingDigest(actualManifest),
    },
    account: normalized.account,
  };
  return {
    ...unsigned,
    seal: {
      algorithm: 'sha256',
      canonicalization: 'canonicalJson',
      digest: sha256Hex(canonicalJson(unsigned)),
    },
  };
}

/**
 * Verify a sealed caller-supplied account manifest against the actual
 * collected manifest for its side. Requires: known schema/version, the exact
 * caller-supplied + productModel:'absent' provenance, a valid SHA-256 seal
 * over canonical JSON without `seal`, valid account fields, the expected
 * side, and a binding whose profileId and evidenceDigest match the actual
 * manifest. Any problem returns ok:false and account:null.
 */
export function verifyServiceAccountManifest(manifest, { side, actualManifest } = {}) {
  if (!isPlainRecord(manifest)) {
    return { ok: false, problems: ['account_manifest_missing'], account: null };
  }
  const problems = [];
  if (manifest.schema !== RESTORE_EVIDENCE_ACCOUNT_MANIFEST_SCHEMA) problems.push('account_manifest_schema_unknown');
  if (manifest.version !== RESTORE_EVIDENCE_ACCOUNT_MANIFEST_VERSION) problems.push('account_manifest_version_unknown');
  const provenance = manifest.provenance;
  if (!isPlainRecord(provenance)
    || provenance.evidenceSource !== RESTORE_EVIDENCE_ACCOUNT_MANIFEST_PROVENANCE.evidenceSource
    || provenance.productModel !== RESTORE_EVIDENCE_ACCOUNT_MANIFEST_PROVENANCE.productModel) {
    problems.push('account_manifest_provenance_invalid');
  }
  const seal = manifest.seal;
  if (!isPlainRecord(seal) || seal.algorithm !== 'sha256' || seal.canonicalization !== 'canonicalJson'
    || !isHex64(seal.digest)) {
    problems.push('account_manifest_seal_invalid');
  } else {
    const { seal: ignoredSeal, ...unsigned } = manifest;
    void ignoredSeal;
    if (sha256Hex(canonicalJson(unsigned)) !== seal.digest) problems.push('account_manifest_seal_mismatch');
  }
  if (manifest.side !== 'source' && manifest.side !== 'target') {
    problems.push('account_manifest_side_invalid');
  } else if (side !== undefined && manifest.side !== side) {
    problems.push('account_manifest_side_mismatch');
  }
  const normalized = normalizeCallerAccount(manifest.account);
  problems.push(...normalized.problems);

  const binding = manifest.binding;
  if (!isPlainRecord(binding)
    || typeof binding.profileId !== 'string' || binding.profileId.length === 0
    || !isHex64(binding.evidenceDigest)) {
    problems.push('account_manifest_binding_invalid');
  }
  if (!isPlainRecord(actualManifest)) {
    problems.push('account_manifest_actual_manifest_required');
  } else if (isPlainRecord(binding)) {
    const actualProfileId = isPlainRecord(actualManifest.profile)
      && typeof actualManifest.profile.profileId === 'string' ? actualManifest.profile.profileId : null;
    if (binding.profileId !== actualProfileId) problems.push('account_manifest_binding_mismatch');
    if (binding.evidenceDigest !== accountEvidenceBindingDigest(actualManifest)) {
      problems.push('account_manifest_binding_mismatch');
    }
  }
  const unique = [...new Set(problems)];
  return {
    ok: unique.length === 0,
    problems: unique,
    account: unique.length === 0 ? normalized.account : null,
  };
}

/**
 * Opt-in contract helper: attach two verified caller-supplied account
 * manifests to an already-mapped restoreDrill input. NEVER called by the
 * default adapter flow. The caller must explicitly acknowledge that the
 * product account model is absent; the values stay the caller's own.
 *
 * The source account is attached to both sourceBefore and sourceAfter so the
 * evaluator's original-unchanged digest comparison stays intact, and the
 * target account to targetAfter. restoreDrill itself still enforces
 * accountId equality, non-decreasing consent/revocation epochs and revoked
 * preservation. On any problem the original input is returned unchanged
 * (fail closed: the evaluator keeps account_manifest_missing x2).
 */
export function applyVerifiedServiceAccountManifests(input, {
  sourceManifest,
  targetManifest,
  acknowledgeProductModelAbsent = false,
} = {}) {
  if (!isPlainRecord(input) || !isPlainRecord(input.sourceBefore) || !isPlainRecord(input.targetAfter)) {
    return { ok: false, problems: ['drill_input_required'], input };
  }
  if (acknowledgeProductModelAbsent !== true) {
    return { ok: false, problems: ['account_manifest_product_model_absent_not_acknowledged'], input };
  }
  const sourceCheck = verifyServiceAccountManifest(sourceManifest, {
    side: 'source',
    actualManifest: input.sourceBefore,
  });
  const targetCheck = verifyServiceAccountManifest(targetManifest, {
    side: 'target',
    actualManifest: input.targetAfter,
  });
  const problems = [
    ...sourceCheck.problems.map((problem) => `source:${problem}`),
    ...targetCheck.problems.map((problem) => `target:${problem}`),
  ];
  const unique = [...new Set(problems)];
  if (unique.length > 0) return { ok: false, problems: unique, input };
  const attached = {
    ...input,
    sourceBefore: { ...input.sourceBefore, account: sourceCheck.account },
    targetAfter: { ...input.targetAfter, account: targetCheck.account },
  };
  if (isPlainRecord(input.sourceAfter)) {
    attached.sourceAfter = { ...input.sourceAfter, account: sourceCheck.account };
  }
  return { ok: true, problems: [], input: attached };
}

// ---------------------------------------------------------------------------
// Genuine product-db account evidence — schema v2 (default flow)
// ---------------------------------------------------------------------------
//
// isolatedRestoreService emits report.accountEvidence with two sealed v2
// manifests whose provenance is product-db / productModel:'present'. The
// adapter verifies them against the ACTUAL source+restored DB rows (via
// verifyRestoreAccountEvidence) and against the collected restoreDrill data
// manifests before attaching `account` to the evaluator input. The v1
// caller-supplied helper above is never called by this default path.

export const RESTORE_EVIDENCE_ACCOUNT_MANIFEST_V2_SCHEMA = ACCOUNT_SECURITY_MANIFEST_SCHEMA;
export const RESTORE_EVIDENCE_ACCOUNT_MANIFEST_V2_VERSION = ACCOUNT_SECURITY_MANIFEST_VERSION;
export const RESTORE_EVIDENCE_ACCOUNT_MANIFEST_V2_PROVENANCE = ACCOUNT_SECURITY_MANIFEST_PROVENANCE;

function collectedTable(manifest, name) {
  if (!isPlainRecord(manifest) || !isPlainRecord(manifest.data)
    || !Array.isArray(manifest.data.tables)) return null;
  const table = manifest.data.tables.find((entry) => entry?.name === name);
  if (!isPlainRecord(table) || !Array.isArray(table.rows)) return null;
  return table;
}

/**
 * Check that the exact ledger rows that produced a sealed v2 manifest are
 * present in an actual collected restoreDrill data manifest (the collector
 * hashed every DB row). This binds account values to the caller-collected
 * sourceBefore/targetAfter data evidence, not to caller-supplied values.
 */
function accountLedgerRowsMatchCollectedManifest(manifest, ledger, label) {
  const problems = [];
  const digests = accountSecurityLedgerDigests(ledger);
  const state = collectedTable(manifest, ACCOUNT_SECURITY_TABLES.state);
  if (!state || !state.rows.some((row) => row?.sha256 === digests.stateRowHash)) {
    problems.push(`${label}:account_security_state_row_mismatch`);
  }
  const revocation = collectedTable(manifest, ACCOUNT_SECURITY_TABLES.revocation);
  if (!revocation) {
    problems.push(`${label}:account_security_revocation_table_missing`);
  } else {
    for (const hash of digests.revocationRowHashes) {
      if (!revocation.rows.some((row) => row?.sha256 === hash)) {
        problems.push(`${label}:account_security_revocation_row_mismatch`);
        break;
      }
    }
  }
  const audit = collectedTable(manifest, ACCOUNT_SECURITY_TABLES.audit);
  if (!audit) {
    problems.push(`${label}:account_security_audit_table_missing`);
  } else {
    for (let index = 0; index < digests.auditRowIds.length; index += 1) {
      const id = digests.auditRowIds[index];
      const hash = digests.auditRowHashes[index];
      if (!audit.rows.some((row) => row?.id === id && row?.sha256 === hash)) {
        problems.push(`${label}:account_security_audit_row_mismatch`);
        break;
      }
    }
  }
  return [...new Set(problems)];
}

/**
 * Default-flow verifier for the sealed product-db account evidence.
 *
 * 1. verifyRestoreAccountEvidence re-reads the actual target/source DB rows,
 *    the report receipt chain and both v2 seals (from `targetDir`);
 * 2. this function additionally requires the passed report.accountEvidence to
 *    equal the evidence re-read from disk (a caller-edited report fails);
 * 3. sourceBefore/sourceAfter/targetAfter collected data manifests must
 *    contain the exact ledger row hashes of the sealed manifests;
 * 4. accountId must agree and the restored epochs/revocations must not regress.
 *
 * Any problem returns ok:false and no account value; the default mapper then
 * leaves account absent, so restoreDrill keeps account_manifest_missing x2.
 *
 * W686-F2-F1: `verified.authenticity.authenticated === true` (keyed HMAC
 * verified with the supplied backup passphrase) is required. Keyed evidence
 * without a passphrase and legacy-unkeyed evidence both return
 * `account_evidence_authenticity_unverified` with no account value.
 */
export function verifyServiceAccountEvidence(report, {
  sourceBefore,
  sourceAfter,
  targetAfter,
  targetDir,
  passphrase,
} = {}) {
  if (!isPlainRecord(report) || !isPlainRecord(report.accountEvidence)) {
    return { ok: false, problems: ['account_evidence_missing'], accountId: null, sourceAccount: null, targetAccount: null };
  }
  const actualTargetDir = typeof targetDir === 'string' && targetDir.length > 0
    ? targetDir
    : (isPlainRecord(targetAfter?.profile) && typeof targetAfter.profile.path === 'string'
      && targetAfter.profile.path.length > 0 ? targetAfter.profile.path : null);
  if (actualTargetDir === null) {
    return { ok: false, problems: ['account_evidence_authoritative_target_required'], accountId: null, sourceAccount: null, targetAccount: null };
  }
  let verified;
  try {
    verified = verifyRestoreAccountEvidence({
      targetDir: actualTargetDir,
      ...(passphrase === undefined ? {} : { passphrase }),
    });
  } catch (error) {
    return {
      ok: false,
      problems: [`account_evidence_authoritative_verification_failed:${error?.code ?? 'unknown'}`],
      errorCode: error?.code ?? null,
      accountId: null,
      sourceAccount: null,
      targetAccount: null,
    };
  }
  if (verified.authenticity?.authenticated !== true) {
    return {
      ok: false,
      problems: ['account_evidence_authenticity_unverified'],
      accountId: null,
      sourceAccount: null,
      targetAccount: null,
      authenticity: verified.authenticity ?? null,
    };
  }
  if (canonicalJson(report.accountEvidence) !== canonicalJson(verified.evidence)) {
    return {
      ok: false,
      problems: ['account_evidence_report_mismatch'],
      accountId: null,
      sourceAccount: null,
      targetAccount: null,
    };
  }
  if (!isPlainRecord(sourceBefore) || !isPlainRecord(targetAfter)) {
    return {
      ok: false,
      problems: ['account_evidence_collected_manifest_required'],
      accountId: null,
      sourceAccount: null,
      targetAccount: null,
    };
  }
  const problems = [];
  problems.push(...accountLedgerRowsMatchCollectedManifest(sourceBefore, verified.sourceLedger, 'sourceBefore'));
  if (isPlainRecord(sourceAfter)) {
    problems.push(...accountLedgerRowsMatchCollectedManifest(sourceAfter, verified.sourceLedger, 'sourceAfter'));
  }
  problems.push(...accountLedgerRowsMatchCollectedManifest(targetAfter, verified.targetLedger, 'targetAfter'));
  const sourceAccount = verified.sourceAccount;
  const targetAccount = verified.targetAccount;
  if (!isPlainRecord(sourceAccount) || !isPlainRecord(targetAccount)) {
    problems.push('account_evidence_account_missing');
  } else {
    if (sourceAccount.accountId !== targetAccount.accountId) problems.push('account_evidence_account_mismatch');
    if (targetAccount.consentEpoch < sourceAccount.consentEpoch) problems.push('account_evidence_consent_epoch_regressed');
    if (targetAccount.revocationEpoch < sourceAccount.revocationEpoch) problems.push('account_evidence_revocation_epoch_regressed');
    for (const subject of Array.isArray(sourceAccount.revoked) ? sourceAccount.revoked : []) {
      if (!Array.isArray(targetAccount.revoked) || !targetAccount.revoked.includes(subject)) {
        problems.push('account_evidence_revocation_lost');
        break;
      }
    }
  }
  const unique = [...new Set(problems)];
  if (unique.length > 0) {
    return {
      ok: false,
      problems: unique,
      accountId: verified.accountId,
      sourceAccount: null,
      targetAccount: null,
    };
  }
  return {
    ok: true,
    problems: [],
    accountId: verified.accountId,
    sourceAccount,
    targetAccount,
    evidence: verified,
    authenticity: verified.authenticity ?? null,
  };
}
