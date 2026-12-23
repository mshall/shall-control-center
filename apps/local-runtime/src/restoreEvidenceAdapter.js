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
import { ISOLATED_RESTORE_RUNTIME_MANIFEST_SCHEMA } from './isolatedRestoreService.js';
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
      const columns = db.prepare(`PRAGMA table_info(${quoteIdent(name)})`).all().map((col) => col.name);
      const raw = db.prepare(`SELECT * FROM ${quoteIdent(name)}`).all().map((row) => ({ ...row }));
      let mapped;
      if (columns.includes('id')) {
        mapped = raw.map((row) => ({ id: String(row.id), json: JSON.stringify(row) }));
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

function isPlainRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Verify a sealed restored-runtime manifest against the caller-collected
 * `targetAfter` manifest (actual restored DB rows + file observations) and
 * return its runtime collections for the restoreDrill input.
 *
 * Requirements: a valid SHA-256 seal over canonical JSON without `seal`; all
 * four runtime collections present with counts that match; and restored-state
 * facts that agree with targetAfter (schema version + migration head, table
 * row counts/bytes, profile file hashes/sizes/modes, runtime row counts).
 * Any problem returns ok:false and runtime:null, so the adapter omits the
 * runtime evidence and restoreDrill blocks with runtime_manifest_missing.
 */
export function verifyServiceRuntimeManifest(manifest, { targetAfter } = {}) {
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
  const unique = [...new Set(problems)];
  return {
    ok: unique.length === 0,
    problems: unique,
    runtime: unique.length === 0 ? collections : null,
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
  if (report.runtimeManifest !== undefined && report.runtimeManifest !== null) {
    const verifiedRuntime = verifyServiceRuntimeManifest(report.runtimeManifest, { targetAfter });
    if (verifiedRuntime.ok) {
      targetAfterOut = { ...targetAfter, runtime: verifiedRuntime.runtime };
    }
  }

  return {
    sourceBefore: withExclusions(sourceBefore),
    sourceAfter: withExclusions(sourceAfter),
    targetBefore,
    targetAfter: targetAfterOut,
    backup,
    restore,
    receipts: receiptsOut,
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
      sourceBefore, sourceAfter, targetBefore, targetAfter,
      targetProfileId,
    }),
  };
  const evaluated = evaluateRestoreRehearsal(input, options);
  return { plan, input, report: evaluated };
}
