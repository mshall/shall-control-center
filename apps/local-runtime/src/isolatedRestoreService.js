// isolatedRestoreService.js — V10 R02 / C4 safe full-SQLite isolated restore path.
//
// ADDITIVE MODULE ONLY. It is not imported by app.js, has no HTTP route, no
// runtime wiring and does not mutate a live dataDir. The service is a library
// API for a later integration and is exercised only with synthetic temp state.
//
// The path is:
//   live SQLite DB (read-only VACUUM INTO snapshot in a private temp dir)
//     -> remove rows from the explicit session/account/identity table set
//     -> VACUUM the sanitized temp snapshot, read the final bytes, delete temp
//     -> add allow-listed profile files, with default secret path exclusions
//     -> AES-256-GCM/scrypt encrypted archive via packages/shall-backup
//   verify archive (AEAD + per-file SHA-256 + DB integrity/FK/schema/digest)
//     -> preflight a brand-new target outside the live dataDir
//     -> explicit confirm + passphrase + optional security epoch gate
//     -> write profile files with exact modes; write + migrate + verify DB
//     -> write hash-chained audit receipts + measured recovery/data-loss report
//
// What this deliberately does not do is documented in
// docs/implementation/workstreams/v10-r02-isolated-restore.md. In particular:
// no live restore, no promotion, no runtime collection sealing, and no call to
// the legacy createBackup/verifyBackup/restoreBackup flow (it lacks the
// exclusions, isolated-target gate, mode preservation and audit evidence).
//
// Imports of sibling workspace packages are relative on purpose: a worktree
// must test its own copy of shall-backup/shall-store, not a parent checkout's
// node_modules link.

import { createHash, createHmac, hkdfSync, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import {
  chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync,
  readdirSync, realpathSync, renameSync, rmSync, statfsSync, statSync, utimesSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { performance } from 'node:perf_hooks';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  ENCRYPTED_BACKUP_DEFAULT_MAX_BYTES,
  applySecretExclusions,
  assertBackupKey,
  assertSafeRelativePath,
  canonicalJson,
  createEncryptedBackup,
  decryptEncryptedBackup,
  evaluateRestoreSecurityGate,
  isDefaultSecretPath,
  isSecretLikeFieldName,
  normalizeSecurityMetadata,
  planRuntimeRestore,
  REVOCATION_EPOCH_DOMAINS,
} from '../../../packages/shall-backup/src/encryptedBackup.js';
import { migrate as runStoreMigrations } from '../../../packages/shall-store/src/migrate.js';
import {
  ACCOUNT_SECURITY_EVIDENCE_SCHEMA,
  ACCOUNT_SECURITY_EVIDENCE_VERSION,
  ACCOUNT_SECURITY_MANIFEST_PROVENANCE,
  accountSecurityLedgerDigests,
  buildAccountSecurityManifest,
  hasAccountSecurityLedgerSchema,
  listAccountSecurityAccountIds,
  readAccountSecurityLedger,
  verifyAccountSecurityManifest,
} from '../../../packages/shall-product/src/accountSecurity.js';

export const ISOLATED_RESTORE_SERVICE_SCHEMA = 'shall.isolated-full-restore.service.v1';
export const ISOLATED_RESTORE_META_FORMAT = 'shall.isolated-full-restore.meta.v1';
export const ISOLATED_RESTORE_RECEIPT_SCHEMA = 'shall.isolated-full-restore.receipt.v1';
export const ISOLATED_RESTORE_REPORT_SCHEMA = 'shall.isolated-full-restore.recovery-report.v1';
export const ISOLATED_RESTORE_RUNTIME_MANIFEST_SCHEMA = 'shall.isolated-full-restore.runtime-manifest.v1';
export const ISOLATED_RESTORE_AUDIT_DIRECTORY = 'restore-audit';
export const ISOLATED_RESTORE_RECEIPTS_PATH = 'restore-audit/receipts.jsonl';
export const ISOLATED_RESTORE_REPORT_PATH = 'restore-audit/recovery-report.json';
export const ISOLATED_RESTORE_META_PATH = 'restore-meta/manifest.json';
export const ISOLATED_RESTORE_ARCHIVED_DB_PATH = 'restore-meta/database.sqlite';
export const ISOLATED_RESTORE_HARDENING_SCHEMA = 'shall.isolated-full-restore.hardening.v1';
export const ISOLATED_RESTORE_HARDENING_POLICY = 'shall.isolated-full-restore.hardening-policy.v1';
// Keyed restore-evidence authenticity (W581-F2). This is an ADDITIVE HMAC
// layer over the existing unkeyed SHA-256 consistency seals. Its key is derived
// from the SAME owner-supplied backup passphrase via HKDF-SHA256 with a fresh
// public salt per restore and a fixed domain-separation label. Neither the
// passphrase nor the derived key is stored anywhere; only the public salt,
// label and HMAC tag are written into the final receipt.
export const ISOLATED_RESTORE_AUTHENTICITY_SCHEMA = 'shall.isolated-full-restore.authenticity.v1';
export const ISOLATED_RESTORE_AUTHENTICITY_INFO = 'shall.restore-evidence.authenticity.hmac-sha256.v1';
export const ISOLATED_RESTORE_AUTHENTICITY_DOMAIN = 'shall.isolated-full-restore.authenticity';
const ISOLATED_RESTORE_AUTHENTICITY_SALT_BYTES = 32;
const ISOLATED_RESTORE_AUTHENTICITY_KEY_BYTES = 32;

/**
 * Rows in these tables are never included in an archive. The schema stays so
 * the restored copy can still migrate; the rows are emptied and VACUUMed out
 * (secure_delete is enabled before DELETE). Names are lower-case SQLite table
 * names, matched case-insensitively from sqlite_master below.
 */
export const EXCLUDED_IDENTITY_AND_SESSION_TABLES = Object.freeze([
  'sessions',
  'invites',
  'pairing_tokens',
  'remote_sessions',
  'shall_accounts',
  'shall_account_identities',
  'shall_account_memberships',
  'shall_account_membership_roles',
  'shall_account_sessions',
  'shall_account_owner_proofs',
  'shall_account_migration_claims',
  'shall_account_migration_audit',
]);

/**
 * 0064 resource shares and their audit rows have foreign keys to
 * shall_accounts. Because account rows are intentionally excluded, leaving a
 * share behind would create a dangling authorization subject. They are
 * excluded as one explicit dependency set, not silently via ON DELETE CASCADE.
 */
export const EXCLUDED_ACCOUNT_DEPENDENT_TABLES = Object.freeze([
  'shall_resource_shares',
  'shall_resource_share_audit',
]);

export const EXCLUDED_TABLE_ROWS = Object.freeze([
  ...EXCLUDED_IDENTITY_AND_SESSION_TABLES,
  ...EXCLUDED_ACCOUNT_DEPENDENT_TABLES,
]);

/**
 * Profile roots this service is willing to read. Anything else in dataDir is
 * unclassified and never read — in particular `.env`, credentials files and
 * unknown subdirectories. Files inside these roots still go through the
 * shall-backup default secret-path denylist before any bytes are read.
 */
export const DEFAULT_PROFILE_ROOT_FILES = Object.freeze([
  'brand.json',
  'capture-settings.json',
  'resource-profile-state.json',
  'repair-audit.sqlite',
  'plugin-connections.json',
]);
export const DEFAULT_PROFILE_DIRECTORIES = Object.freeze([
  'attachments',
  'previews',
  'game-projects',
]);

export const ISOLATED_RESTORE_ERROR_CODES = Object.freeze({
  INVALID_INPUT: 'ERR_RESTORE_INVALID_INPUT',
  CONFIRM_REQUIRED: 'ERR_RESTORE_CONFIRM_REQUIRED',
  TARGET_REQUIRED: 'ERR_RESTORE_TARGET_REQUIRED',
  TARGET_NOT_ISOLATED: 'ERR_RESTORE_TARGET_NOT_ISOLATED',
  TARGET_EXISTS: 'ERR_RESTORE_TARGET_EXISTS',
  TARGET_PARENT_INVALID: 'ERR_RESTORE_TARGET_PARENT_INVALID',
  OUTPUT_INSIDE_LIVE: 'ERR_RESTORE_OUTPUT_INSIDE_LIVE',
  OUTPUT_INVALID: 'ERR_RESTORE_OUTPUT_INVALID',
  SOURCE_INVALID: 'ERR_RESTORE_SOURCE_INVALID',
  SOURCE_NOT_AT_REST: 'ERR_RESTORE_SOURCE_NOT_AT_REST',
  ARCHIVE_NOT_FULL_DATABASE: 'ERR_RESTORE_ARCHIVE_NOT_FULL_DATABASE',
  ARCHIVE_CONTAINS_SECRET_PATH: 'ERR_RESTORE_ARCHIVE_CONTAINS_SECRET_PATH',
  ARCHIVE_RESERVED_PATH: 'ERR_RESTORE_ARCHIVE_RESERVED_PATH',
  ARCHIVE_META_MISMATCH: 'ERR_RESTORE_ARCHIVE_META_MISMATCH',
  DB_INTEGRITY_FAILED: 'ERR_RESTORE_DB_INTEGRITY_FAILED',
  DB_FOREIGN_KEY_VIOLATION: 'ERR_RESTORE_DB_FOREIGN_KEY_VIOLATION',
  DB_INTEGRITY_MISMATCH: 'ERR_RESTORE_DB_INTEGRITY_MISMATCH',
  EXCLUDED_TABLE_NOT_EMPTY: 'ERR_RESTORE_EXCLUDED_TABLE_NOT_EMPTY',
  SCHEMA_MISMATCH: 'ERR_RESTORE_SCHEMA_MISMATCH',
  MIGRATION_FAILED: 'ERR_RESTORE_MIGRATION_FAILED',
  DATA_MISMATCH: 'ERR_RESTORE_DATA_MISMATCH',
  SECURITY_EPOCH_STALE: 'ERR_RESTORE_SECURITY_EPOCH_STALE',
  INSUFFICIENT_SPACE: 'ERR_RESTORE_INSUFFICIENT_SPACE',
  PROFILE_MISMATCH: 'ERR_RESTORE_PROFILE_MISMATCH',
  AUDIT_TAMPERED: 'ERR_RESTORE_AUDIT_TAMPERED',
  RUNTIME_MANIFEST_TAMPERED: 'ERR_RESTORE_RUNTIME_MANIFEST_TAMPERED',
  AUTHENTICITY_FAILED: 'ERR_RESTORE_AUTHENTICITY_FAILED',
  AUTHENTICITY_TAMPERED: 'ERR_RESTORE_AUTHENTICITY_TAMPERED',
  AUTHENTICITY_UNKEYED: 'ERR_RESTORE_AUTHENTICITY_UNKEYED',
  HARDENING_FAILED: 'ERR_RESTORE_HARDENING_FAILED',
  CREDENTIAL_COLUMN_UNHANDLED: 'ERR_RESTORE_CREDENTIAL_COLUMN_UNHANDLED',
  CREDENTIAL_VALUE_DETECTED: 'ERR_RESTORE_CREDENTIAL_VALUE_DETECTED',
  CREDENTIAL_VALUE_SCAN_LIMIT_EXCEEDED: 'ERR_RESTORE_CREDENTIAL_VALUE_SCAN_LIMIT_EXCEEDED',
  CREDENTIAL_VALUE_SCAN_FAILED: 'ERR_RESTORE_CREDENTIAL_VALUE_SCAN_FAILED',
  ACCOUNT_SECURITY_SCOPE_REQUIRED: 'ERR_RESTORE_ACCOUNT_SECURITY_SCOPE_REQUIRED',
  ACCOUNT_SECURITY_SCOPE_MISMATCH: 'ERR_RESTORE_ACCOUNT_SECURITY_SCOPE_MISMATCH',
  ACCOUNT_SECURITY_LEDGER_MISSING: 'ERR_RESTORE_ACCOUNT_SECURITY_LEDGER_MISSING',
  ACCOUNT_SECURITY_LEDGER_INVALID: 'ERR_RESTORE_ACCOUNT_SECURITY_LEDGER_INVALID',
  ACCOUNT_SECURITY_CONSENT_REQUIRED: 'ERR_RESTORE_ACCOUNT_SECURITY_CONSENT_REQUIRED',
  ACCOUNT_SECURITY_NOT_ACTIVE: 'ERR_RESTORE_ACCOUNT_SECURITY_NOT_ACTIVE',
  ACCOUNT_SECURITY_REVOKED: 'ERR_RESTORE_ACCOUNT_SECURITY_REVOKED',
  ACCOUNT_SECURITY_DELETED: 'ERR_RESTORE_ACCOUNT_SECURITY_DELETED',
  ACCOUNT_SECURITY_EPOCH_REGRESSED: 'ERR_RESTORE_ACCOUNT_SECURITY_EPOCH_REGRESSED',
  ACCOUNT_SECURITY_EPOCH_MISMATCH: 'ERR_RESTORE_ACCOUNT_SECURITY_EPOCH_MISMATCH',
  ACCOUNT_SECURITY_REVOCATION_LOST: 'ERR_RESTORE_ACCOUNT_SECURITY_REVOCATION_LOST',
  ACCOUNT_SECURITY_LEDGER_MISMATCH: 'ERR_RESTORE_ACCOUNT_SECURITY_LEDGER_MISMATCH',
  ACCOUNT_SECURITY_TARGET_MISMATCH: 'ERR_RESTORE_ACCOUNT_SECURITY_TARGET_MISMATCH',
  ACCOUNT_EVIDENCE_TAMPERED: 'ERR_RESTORE_ACCOUNT_EVIDENCE_TAMPERED',
});

export class IsolatedRestoreError extends Error {
  constructor(code, message, details) {
    super(message);
    this.name = 'IsolatedRestoreError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

const E = ISOLATED_RESTORE_ERROR_CODES;
const AUDIT_DIR = ISOLATED_RESTORE_AUDIT_DIRECTORY;

// ---------------------------------------------------------------------------
// Small pure helpers
// ---------------------------------------------------------------------------

function sha256Hex(value) {
  return createHash('sha256').update(value).digest('hex');
}

// ---------------------------------------------------------------------------
// W581-F2 — keyed restore-evidence authenticity (additive HMAC layer)
// ---------------------------------------------------------------------------
//
// The existing unkeyed SHA-256 seals answer "are these bytes internally
// consistent?" but anyone who can write the target can recompute them. This
// layer adds an HMAC-SHA256 tag keyed by an HKDF-SHA256 subkey derived from the
// SAME backup passphrase the owner already supplies for the encrypted archive.
// Domain separation: fixed HKDF info label + per-restore random salt stored
// (public) only in the final receipt. The passphrase and derived key are never
// stored; there is no key-check value; the tag is public like any MAC.
//
// The tag lives on the final (tip) receipt and covers:
//   - every field of that unsigned receipt (except receiptHash/authenticity),
//   - the previous receipt's hash (so receipt 1 "backup-verified" is bound),
//   - the archive sha256 + backupId,
//   - the recovery report's exact SHA-256 bytes (all report facts, including
//     dataComparison.dataLoss, runtimeManifest and accountEvidence),
//   - the runtime-manifest seal digest mirror and the account-evidence digest.
// `receiptHash` then covers the receipt including the tag, so editing any fact
// or the tip itself invalidates either the tag or the chain.

const AUTHENTICITY_HEX64 = /^[0-9a-f]{64}$/;
const AUTHENTICITY_DESCRIPTOR_KEYS = Object.freeze([
  'algorithm', 'canonicalization', 'info', 'kdf', 'salt', 'schema', 'tag', 'version',
]);

function isAuthenticityHex64(value) {
  return typeof value === 'string' && AUTHENTICITY_HEX64.test(value);
}

function deriveRestoreEvidenceAuthenticityKey(passphrase, saltHex) {
  if (typeof passphrase !== 'string' || passphrase.length === 0) {
    throw new IsolatedRestoreError(E.INVALID_INPUT, 'evidence passphrase must be a non-empty string');
  }
  if (!isAuthenticityHex64(saltHex)) {
    throw new IsolatedRestoreError(E.AUTHENTICITY_TAMPERED, 'restore evidence authenticity salt is not 32 hex-encoded bytes');
  }
  const derived = hkdfSync(
    'sha256',
    Buffer.from(passphrase, 'utf8'),
    Buffer.from(saltHex, 'hex'),
    Buffer.from(ISOLATED_RESTORE_AUTHENTICITY_INFO, 'utf8'),
    ISOLATED_RESTORE_AUTHENTICITY_KEY_BYTES,
  );
  return Buffer.from(derived);
}

// The exact canonical object the HMAC commits to. Reconstructed identically at
// signing and verification time from the unsigned tip receipt and the actual
// report bytes.
function restoreEvidenceAuthenticityClaims({ receipt, report, reportSha256 } = {}) {
  if (!isPlainObject(receipt)) {
    throw new IsolatedRestoreError(E.AUTHENTICITY_TAMPERED, 'restore evidence authenticity requires the unsigned tip receipt');
  }
  const {
    receiptHash: ignoredReceiptHash,
    authenticity: ignoredAuthenticity,
    ...unsignedReceipt
  } = receipt;
  void ignoredReceiptHash;
  void ignoredAuthenticity;
  return {
    schema: ISOLATED_RESTORE_AUTHENTICITY_SCHEMA,
    version: 1,
    domain: ISOLATED_RESTORE_AUTHENTICITY_DOMAIN,
    algorithm: 'hmac-sha256',
    kdf: 'hkdf-sha256',
    info: ISOLATED_RESTORE_AUTHENTICITY_INFO,
    archiveSha256: unsignedReceipt.archive?.sha256 ?? null,
    backupId: unsignedReceipt.archive?.backupId ?? null,
    previousReceiptHash: unsignedReceipt.previousHash ?? null,
    reportSha256: typeof reportSha256 === 'string' ? reportSha256 : null,
    runtimeManifestDigest: unsignedReceipt.runtime?.manifestSealDigest ?? null,
    accountEvidenceSha256: report?.accountEvidence
      ? sha256Hex(canonicalJson(report.accountEvidence))
      : null,
    receipt: unsignedReceipt,
  };
}

function computeRestoreEvidenceAuthenticityTag({ passphrase, saltHex, receipt, report, reportSha256 }) {
  const key = deriveRestoreEvidenceAuthenticityKey(passphrase, saltHex);
  try {
    return createHmac('sha256', key)
      .update(canonicalJson(restoreEvidenceAuthenticityClaims({ receipt, report, reportSha256 })), 'utf8')
      .digest('hex');
  } finally {
    key.fill(0);
  }
}

function buildRestoreEvidenceAuthenticity({ passphrase, receipt, report, reportSha256, saltHex }) {
  const salt = typeof saltHex === 'string' ? saltHex : randomBytes(ISOLATED_RESTORE_AUTHENTICITY_SALT_BYTES).toString('hex');
  const tag = computeRestoreEvidenceAuthenticityTag({ passphrase, saltHex: salt, receipt, report, reportSha256 });
  return {
    schema: ISOLATED_RESTORE_AUTHENTICITY_SCHEMA,
    version: 1,
    algorithm: 'hmac-sha256',
    kdf: 'hkdf-sha256',
    info: ISOLATED_RESTORE_AUTHENTICITY_INFO,
    canonicalization: 'canonicalJson',
    salt,
    tag,
  };
}

function assertRestoreEvidenceAuthenticityDescriptor(authenticity) {
  if (!isPlainObject(authenticity)) {
    throw new IsolatedRestoreError(E.AUTHENTICITY_TAMPERED, 'restore evidence carries a malformed authenticity claim');
  }
  const keys = Object.keys(authenticity).sort();
  if (canonicalJson(keys) !== canonicalJson([...AUTHENTICITY_DESCRIPTOR_KEYS])) {
    throw new IsolatedRestoreError(E.AUTHENTICITY_TAMPERED, 'restore evidence authenticity claim has an unexpected shape');
  }
  if (authenticity.schema !== ISOLATED_RESTORE_AUTHENTICITY_SCHEMA
    || authenticity.version !== 1
    || authenticity.algorithm !== 'hmac-sha256'
    || authenticity.kdf !== 'hkdf-sha256'
    || authenticity.info !== ISOLATED_RESTORE_AUTHENTICITY_INFO
    || authenticity.canonicalization !== 'canonicalJson'
    || !isAuthenticityHex64(authenticity.salt)
    || !isAuthenticityHex64(authenticity.tag)) {
    throw new IsolatedRestoreError(E.AUTHENTICITY_TAMPERED, 'restore evidence authenticity claim has unexpected scheme, kdf or encoding fields');
  }
}

function readRestoreEvidenceArtifacts(root) {
  const receiptsPath = join(root, ...ISOLATED_RESTORE_RECEIPTS_PATH.split('/'));
  const reportPath = join(root, ...ISOLATED_RESTORE_REPORT_PATH.split('/'));
  let receiptLines;
  try {
    receiptLines = readFileSync(receiptsPath, 'utf8').split('\n').filter((line) => line.trim().length > 0);
  } catch {
    throw new IsolatedRestoreError(E.AUDIT_TAMPERED, 'restore audit receipts are missing or unreadable');
  }
  const receipts = [];
  for (let index = 0; index < receiptLines.length; index += 1) {
    try {
      receipts.push(JSON.parse(receiptLines[index]));
    } catch {
      throw new IsolatedRestoreError(E.AUDIT_TAMPERED, `restore audit receipt ${index + 1} is not valid JSON`);
    }
  }
  let reportBytes;
  try {
    reportBytes = readFileSync(reportPath);
  } catch {
    throw new IsolatedRestoreError(E.RUNTIME_MANIFEST_TAMPERED, 'restore recovery report is missing or unreadable');
  }
  let report;
  try {
    report = JSON.parse(reportBytes.toString('utf8'));
  } catch {
    throw new IsolatedRestoreError(E.RUNTIME_MANIFEST_TAMPERED, 'restore recovery report is not valid JSON');
  }
  return { receipts, report, reportBytes, reportSha256: sha256Hex(reportBytes) };
}

function quoteIdent(name) {
  return `"${String(name).replaceAll('"', '""')}"`;
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function toDate(value) {
  if (value === undefined || value === null) return new Date();
  const date = value instanceof Date ? new Date(value.getTime()) : new Date(value);
  if (!Number.isFinite(date.getTime())) {
    throw new IsolatedRestoreError(E.INVALID_INPUT, 'now must be a valid Date, ISO string or epoch milliseconds');
  }
  return date;
}

function requireString(value, label) {
  if (typeof value !== 'string' || value.length === 0) {
    throw new IsolatedRestoreError(E.INVALID_INPUT, `${label} must be a non-empty string`);
  }
  return value;
}

function isSameOrInside(parent, child) {
  const rel = relative(parent, child);
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel));
}

function isStrictlyInside(parent, child) {
  return isSameOrInside(parent, child) && parent !== child;
}

function databaseTableNames(db) {
  return db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
  ).all().map((row) => row.name);
}

function schemaInfo(db) {
  const exists = db.prepare(
    "SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'",
  ).get();
  if (!exists) return { version: 0, migrations: [] };
  const migrations = db.prepare('SELECT version FROM schema_migrations ORDER BY rowid').all()
    .map((row) => String(row.version));
  return { version: migrations.length, migrations };
}

function assertDatabaseHealthy(db) {
  const integrity = db.prepare('PRAGMA integrity_check').all().map((row) => Object.values(row)[0]);
  if (integrity.length !== 1 || integrity[0] !== 'ok') {
    throw new IsolatedRestoreError(E.DB_INTEGRITY_FAILED, `SQLite integrity_check failed: ${integrity.join('; ')}`, { integrity });
  }
  const foreignKeys = db.prepare('PRAGMA foreign_key_check').all();
  if (foreignKeys.length !== 0) {
    throw new IsolatedRestoreError(
      E.DB_FOREIGN_KEY_VIOLATION,
      `SQLite foreign_key_check reported ${foreignKeys.length} violation(s)`,
      { count: foreignKeys.length, sample: foreignKeys.slice(0, 8) },
    );
  }
}

/**
 * Deterministic, order-free row summary. No row values are returned: only
 * per-table counts, JSON byte totals and SHA-256 over sorted canonical row
 * JSON strings. `schema_migrations` is tracked separately as schema metadata.
 */
function databaseSummary(db) {
  const tables = [];
  let rowCount = 0;
  let byteCount = 0;
  for (const name of databaseTableNames(db)) {
    if (name === 'schema_migrations') continue;
    const rows = db.prepare(`SELECT * FROM ${quoteIdent(name)}`).all();
    const rowJson = rows.map((row) => JSON.stringify({ ...row })).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    let bytes = 0;
    const hash = createHash('sha256');
    for (const json of rowJson) {
      const buffer = Buffer.from(json, 'utf8');
      bytes += buffer.length;
      hash.update(buffer);
      hash.update('\n');
    }
    tables.push({ name, rows: rowJson.length, bytes, sha256: hash.digest('hex') });
    rowCount += rowJson.length;
    byteCount += bytes;
  }
  tables.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return {
    tableCount: tables.length,
    rowCount,
    byteCount,
    digest: sha256Hex(canonicalJson(tables.map(({ name, rows, bytes, sha256 }) => ({ name, rows, bytes, sha256 })))),
    tables,
  };
}

function tableMap(summary) {
  return new Map(summary.tables.map((table) => [table.name, table]));
}

// ---------------------------------------------------------------------------
// Sealed restored-runtime manifest (evidence only; see §runtime manifest doc)
// ---------------------------------------------------------------------------

const RUNTIME_RECORD_TABLES = Object.freeze({
  schedules: 'schedules',
  devices: 'devices',
  approvals: 'approvals',
});
const RUNTIME_COLLECTION_NAMES = Object.freeze(['schedules', 'devices', 'approvals', 'inFlightWrites']);
// Every restored table that can represent executable work, a lease/fence or a
// claim is represented in the sealed runtime manifest. Records carry only the
// minimal reconciliation-relevant fields (never prompt text, package payloads,
// filesystem paths or credentials). `state: 'pending_reconciliation'` is the
// sealed disposition; `status` is the physical state/value of the row.
const RUNTIME_DURABLE_JOB_DEFINITIONS = Object.freeze([
  {
    collection: 'schedule_runs',
    table: 'schedule_runs',
    idColumn: 'id',
    read: (row) => ({
      id: String(row.id),
      scheduleId: String(row.schedule_id),
      occurrenceId: String(row.occurrence_id),
      attempt: row.attempt,
      status: row.status,
      requiresApproval: Boolean(row.requires_approval),
    }),
  },
  {
    collection: 'schedule_occurrences',
    table: 'schedule_occurrences',
    idColumn: 'id',
    read: (row) => ({
      id: String(row.id),
      scheduleId: String(row.schedule_id),
      status: row.status,
      nominalAt: row.nominal_at,
    }),
  },
  {
    collection: 'prompt_runs',
    table: 'prompt_runs',
    idColumn: 'id',
    read: (row) => ({
      id: String(row.id),
      projectId: String(row.project_id),
      status: row.status,
      cancelRequested: Boolean(row.cancel_requested),
      attempts: Number(row.attempts ?? 0),
      hasLease: Boolean(row.lease_owner || row.lease_expires_at || row.heartbeat_at),
    }),
  },
  {
    collection: 'goals',
    table: 'goals',
    idColumn: 'id',
    read: (row) => ({
      id: String(row.id),
      workspaceId: String(row.workspace_id),
      status: row.state,
      dispatchFrozen: Boolean(row.dispatch_frozen),
      roundsUsed: Number(row.rounds_used ?? 0),
    }),
  },
  {
    collection: 'compute_leases',
    table: 'compute_leases',
    idColumn: 'id',
    read: (row) => ({
      id: String(row.id),
      nodeId: String(row.node_id),
      projectId: String(row.project_id),
      status: row.status,
    }),
  },
  {
    collection: 'task_leases',
    table: 'task_leases',
    idColumn: 'id',
    read: (row) => ({
      id: String(row.id),
      workItemId: String(row.work_item_id),
      deviceId: String(row.device_id),
      status: row.state,
      fencingToken: row.fencing_token,
    }),
  },
  {
    collection: 'game_build_jobs',
    table: 'game_build_jobs',
    idColumn: 'id',
    read: (row) => ({
      id: String(row.id),
      gameId: String(row.game_id),
      target: row.target,
      status: row.status,
      attemptCount: Number(row.attempt_count ?? 0),
    }),
  },
  {
    collection: 'autopilot_runs',
    table: 'autopilot_runs',
    idColumn: 'id',
    read: (row) => ({
      id: String(row.id),
      projectId: String(row.project_id),
      scope: row.scope,
      status: row.status,
      cycle: row.cycle,
    }),
  },
  {
    collection: 'agent_assignments',
    table: 'agent_assignments',
    idColumn: 'id',
    read: (row) => ({
      id: String(row.id),
      agentId: String(row.agent_id),
      taskRef: row.task_ref ?? null,
      status: row.status,
    }),
  },
  {
    collection: 'handoff_packages',
    table: 'handoff_packages',
    idColumn: 'id',
    read: (row) => ({
      id: String(row.id),
      projectId: String(row.project_id),
      status: row.status,
      version: row.version,
    }),
  },
  {
    collection: 'worktrees',
    table: 'worktrees',
    idColumn: 'id',
    read: (row) => ({
      id: String(row.id),
      repositoryId: String(row.repository_id),
      status: row.state,
    }),
  },
  {
    collection: 'watchdog_recovery_checkpoints',
    table: 'watchdog_recovery_checkpoints',
    idColumn: 'run_id',
    read: (row) => ({
      id: String(row.run_id),
      status: row.status,
      cursor: row.cursor,
      fenceEpoch: row.fence_epoch,
    }),
  },
]);

export const ISOLATED_RESTORE_DURABLE_JOB_COLLECTIONS = Object.freeze(
  RUNTIME_DURABLE_JOB_DEFINITIONS.map((entry) => entry.collection),
);
export const ISOLATED_RESTORE_DURABLE_JOB_TABLES = Object.freeze(
  Object.fromEntries(RUNTIME_DURABLE_JOB_DEFINITIONS.map((entry) => [entry.collection, entry.table])),
);
export const ISOLATED_RESTORE_DURABLE_JOB_ACTIVE_STATUSES = Object.freeze(
  Object.fromEntries([
    ['schedule_runs', Object.freeze(['queued', 'running'])],
    ['schedule_occurrences', Object.freeze(['queued', 'running'])],
    ['prompt_runs', Object.freeze(['queued', 'running', 'waiting'])],
    ['goals', Object.freeze(['active', 'pausing', 'waiting', 'blocked', 'needs_action', 'verifying'])],
    ['compute_leases', Object.freeze(['active'])],
    ['task_leases', Object.freeze(['held'])],
    ['game_build_jobs', Object.freeze(['queued', 'running'])],
    ['autopilot_runs', Object.freeze(['open', 'drafted', 'correcting', 'verifying'])],
    ['agent_assignments', Object.freeze(['assigned'])],
    ['handoff_packages', Object.freeze(['ready', 'claimed'])],
    ['worktrees', Object.freeze(['active'])],
    ['watchdog_recovery_checkpoints', Object.freeze(['open'])],
  ]),
);

/**
 * Read the minimal reconciliation-relevant fields of the actual restored
 * runtime tables. No free-text/secret-bearing columns are copied: only the row
 * id and the state/status fields needed to decide "revoked" vs pending.
 * `inFlightWrites` has no persisted product table, so it is honestly [].
 */
function readRestoredRuntimeInputs(db) {
  const existing = new Set(databaseTableNames(db));
  const out = {};
  for (const collection of ['schedules', 'devices', 'approvals']) {
    const table = RUNTIME_RECORD_TABLES[collection];
    if (!existing.has(table)) {
      out[collection] = [];
      continue;
    }
    const rows = db.prepare(`SELECT * FROM ${quoteIdent(table)} ORDER BY id`).all();
    out[collection] = rows.map((row) => {
      if (collection === 'schedules') return { id: String(row.id), state: row.state };
      if (collection === 'devices') {
        const record = { id: String(row.id), state: row.state };
        if (typeof row.revoked_at === 'string' && row.revoked_at.length > 0) record.revokedAt = row.revoked_at;
        return record;
      }
      return { id: String(row.id), status: row.status };
    });
  }
  out.inFlightWrites = [];
  return out;
}

/**
 * Use the product's existing runtime restore plan to force every actual
 * restored runtime record inactive pending reconciliation. Records whose
 * subject is revoked in the backup/current security ledger stay revoked.
 * This is the same pure `planRuntimeRestore` the V7 encrypted backup path uses.
 */
function sealRestoredRuntimeCollections(db, { backupSecurity, currentSecurity } = {}) {
  const planned = planRuntimeRestore(readRestoredRuntimeInputs(db), {
    backupSecurity,
    currentSecurity,
  });
  return planned.runtime;
}

/**
 * Durable job/lease/claim rows are not covered by the legacy four-collection
 * runtime contract. They are read from the actual restored tables (after the
 * physical hardening pass) and sealed inactive pending reconciliation under
 * `runtime.durableJobs`, with their own collections/counts. Only
 * reconciliation-relevant fields are copied.
 */
function readRestoredDurableJobInputs(db) {
  const existing = new Set(databaseTableNames(db));
  const out = {};
  for (const definition of RUNTIME_DURABLE_JOB_DEFINITIONS) {
    const { collection, table, idColumn, read } = definition;
    if (!existing.has(table)) { out[collection] = []; continue; }
    const rows = db.prepare(
      `SELECT * FROM ${quoteIdent(table)} ORDER BY ${quoteIdent(idColumn)}`,
    ).all();
    out[collection] = rows.map((row) => read(row));
  }
  return out;
}

function sealRestoredDurableJobCollections(db) {
  const inputs = readRestoredDurableJobInputs(db);
  const collections = {};
  const counts = {};
  for (const collection of ISOLATED_RESTORE_DURABLE_JOB_COLLECTIONS) {
    collections[collection] = (inputs[collection] ?? []).map((row) => ({
      ...row,
      state: 'pending_reconciliation',
      active: false,
      pendingReconciliation: true,
      inFlight: false,
      replayable: false,
    }));
    counts[collection] = collections[collection].length;
  }
  return { collections, counts };
}

/**
 * Read the sealed outbox facts of the restored target. The four outbox tables
 * are created by createApp (not by migrations), so a migrate-only fixture has
 * no outbox and reports present:false with zero counts. After hardening a
 * present outbox has no inflight/leased/dispatchable entry.
 */
function readRestoredOutboxFacts(db) {
  const existing = new Set(databaseTableNames(db));
  const counts = {
    entries: 0, pending: 0, inflight: 0, acked: 0, failed: 0, conflict: 0,
    leased: 0, dispatchable: 0, attachments: 0, attachmentsIncomplete: 0,
  };
  const present = existing.has('shall_offline_outbox');
  if (!present) return { present: false, sealed: true, pendingReconciliation: true, counts };
  counts.entries = Number(db.prepare('SELECT COUNT(*) AS c FROM shall_offline_outbox').get().c ?? 0);
  for (const row of db.prepare('SELECT state, COUNT(*) AS c FROM shall_offline_outbox GROUP BY state').all()) {
    if (Object.prototype.hasOwnProperty.call(counts, String(row.state))) counts[String(row.state)] = Number(row.c);
  }
  counts.leased = Number(db.prepare(
    'SELECT COUNT(*) AS c FROM shall_offline_outbox WHERE lease_token IS NOT NULL OR lease_expires_at IS NOT NULL',
  ).get().c ?? 0);
  counts.dispatchable = Number(db.prepare(
    "SELECT COUNT(*) AS c FROM shall_offline_outbox WHERE state = 'pending' AND (needs_reconcile = 0 OR next_attempt_at IS NOT NULL)",
  ).get().c ?? 0);
  if (existing.has('shall_offline_outbox_attachments')) {
    counts.attachments = Number(db.prepare('SELECT COUNT(*) AS c FROM shall_offline_outbox_attachments').get().c ?? 0);
    counts.attachmentsIncomplete = Number(db.prepare(
      "SELECT COUNT(*) AS c FROM shall_offline_outbox_attachments WHERE state <> 'complete'",
    ).get().c ?? 0);
  }
  return { present: true, sealed: true, pendingReconciliation: true, counts };
}

/**
 * Read the preserved, fail-closed blocking controls of the restored target.
 *
 * These are NOT executable work: an emergency stop / stop-control barrier
 * only blocks dispatch through DB triggers. Restore must never clear them
 * (doing so would lift a stop and silently allow work), so they are preserved
 * byte-for-byte and their counts are sealed in the runtime manifest. The
 * createApp-created emergency tables are absent from a migrate-only fixture;
 * counts are then zero and `present:false`.
 */
function readRestoredBlockingControlFacts(db) {
  const existing = new Set(databaseTableNames(db));
  const count = (table, where = '') => (existing.has(table)
    ? Number(db.prepare(`SELECT COUNT(*) AS c FROM ${quoteIdent(table)}${where}`).get().c ?? 0)
    : 0);
  const stops = count('emergency_stops');
  const requested = count('emergency_stops', " WHERE status = 'requested'");
  const confirmed = count('emergency_stops', " WHERE status = 'confirmed'");
  const resumed = count('emergency_stops', " WHERE status = 'resumed'");
  const counts = {
    emergencyStops: stops,
    emergencyStopsRequested: requested,
    emergencyStopsConfirmed: confirmed,
    emergencyStopsResumed: resumed,
    emergencyStopsActive: requested + confirmed,
    emergencyFreezeScopes: count('emergency_freeze_scopes'),
    emergencyStopTargets: count('emergency_stop_targets'),
    emergencyStopEvents: count('emergency_stop_events'),
    stopControlGates: count('stop_control_gates'),
  };
  return {
    present: existing.has('emergency_stops') || existing.has('stop_control_gates'),
    sealed: true,
    preserved: true,
    policy: 'active emergency stops and stop-control barriers are fail-closed safety controls; restore preserves them so it can never lift a stop. Owner resume remains explicit.',
    counts,
  };
}

export const ISOLATED_RESTORE_GOAL_APPROVAL_RECONCILIATION_SCHEMA = 'shall.isolated-full-restore.goal-approval-reconciliation.v1';
export const ISOLATED_RESTORE_GOAL_APPROVAL_EPOCH_SCHEMA = 'shall.isolated-full-restore.goal-approval-epoch.v1';

/**
 * The restored goal-approval watermark is stored in SQLite's application
 * metadata (`PRAGMA user_version`), not in a row: hardening may not change any
 * table's row count or set. It is the highest goal_approvals.rowid that existed
 * when the isolated-restore hardening pass ran. GoalService accepts an approval
 * only when its rowid is greater than this epoch, so every pre-restore decision
 * is inert until the owner appends a fresh approval. A never-restored database
 * keeps the SQLite default 0 and all existing approvals stay eligible.
 */
const GOAL_APPROVAL_EPOCH_MAX = 0x7fffffff;

function readRestoreApprovalEpoch(db) {
  const row = db.prepare('PRAGMA user_version').get();
  const value = Number(row?.user_version);
  if (!Number.isSafeInteger(value) || value < 0 || value > GOAL_APPROVAL_EPOCH_MAX) {
    throw new Error('goal approval restore epoch (PRAGMA user_version) is corrupt: expected an integer in [0, 2147483647]');
  }
  return value;
}

/**
 * Immutable goal-approval history that can still satisfy a goal's approval
 * gate after the goals hardening rule paused the goal.
 *
 * goal_approvals is append-only by schema triggers (BEFORE UPDATE/DELETE
 * abort), so restore MUST NOT rewrite it. Instead the restored target is
 * reported as pending explicit owner reconciliation when the LATEST decision
 * for any (goal, revision_hash, scope) of ANY goal's CURRENT revision is
 * 'approved': GoalService.#approvalPolicyBlockers reads exactly that row and
 * would accept it after an explicit owner transition.
 *
 * Every goal state is considered (not only paused):
 *   - draft -> GoalService.activate() does NOT run the approval preflight and
 *     then claimDispatch()/complete() would accept a prior approved decision;
 *   - archived/deleted -> GoalService.restore() returns the goal to paused
 *     with no approval preflight, then resume() accepts the old approval;
 *   - completed/cancelled -> GoalService.archive() accepts any non-deleted
 *     state, then restore() -> paused -> resume() reaches the same gate.
 * So no state filter is applied: a rejected latest decision or an
 * old-revision approval (hash mismatch) is still not pending reconciliation.
 *
 * The restore hardening pass also raises the approval watermark
 * (`PRAGMA user_version`) to the highest goal_approvals rowid that existed at
 * restore time. GoalService ignores approvals at or below that epoch, so these
 * decisions need a fresh explicit owner approval and can no longer satisfy a
 * gate on their own. `restoreEpoch` is sealed in this fact as the watermark.
 *
 * This returns deterministic facts only (no PII); the restore-drill evaluator
 * adds the explicit `goal_approvals_pending_owner_reconciliation` blocker.
 */
export function readRestoredGoalApprovalReconciliation(db) {
  const restoreEpoch = readRestoreApprovalEpoch(db);
  const empty = {
    schema: ISOLATED_RESTORE_GOAL_APPROVAL_RECONCILIATION_SCHEMA,
    pendingOwnerReconciliation: false,
    pendingDecisions: 0,
    pendingGoals: [],
    restoreEpoch,
    policy: 'goal_approvals is append-only by schema triggers (no INSERT/UPDATE/DELETE by restore); the restore hardening pass records the highest pre-restore goal_approvals rowid in PRAGMA user_version and GoalService accepts only approvals with rowid greater than that restore epoch, so approved pre-restore decisions for the current revision of ANY goal state require a fresh explicit owner approval before they can satisfy a gate; the restore-drill evaluator still adds goal_approvals_pending_owner_reconciliation until then',
  };
  const existing = new Set(databaseTableNames(db));
  if (!existing.has('goal_approvals') || !existing.has('goals') || !existing.has('goal_revisions')) return empty;
  const rows = db.prepare(`
    SELECT a.id AS approval_id, a.goal_id AS goal_id, a.scope AS scope
    FROM goal_approvals a
    JOIN goals g ON g.id = a.goal_id
    JOIN goal_revisions r ON r.goal_id = g.id AND r.version = g.current_revision
    WHERE a.decision = 'approved'
      AND a.revision_hash = r.content_hash
      AND a.rowid <= ?
      AND a.rowid = (
        SELECT b.rowid FROM goal_approvals b
        WHERE b.goal_id = a.goal_id
          AND b.revision_hash = a.revision_hash
          AND b.scope = a.scope
        ORDER BY b.rowid DESC LIMIT 1
      )
    ORDER BY a.goal_id, a.scope, a.id
  `).all(restoreEpoch);
  if (rows.length === 0) return empty;
  const byGoal = new Map();
  for (const row of rows) {
    const goalId = String(row.goal_id);
    if (!byGoal.has(goalId)) byGoal.set(goalId, []);
    const scopes = byGoal.get(goalId);
    if (!scopes.includes(row.scope)) scopes.push(row.scope);
  }
  const pendingGoals = [...byGoal.entries()]
    .map(([goalId, scopes]) => ({ goalId, scopes }))
    .sort((a, b) => (a.goalId < b.goalId ? -1 : a.goalId > b.goalId ? 1 : 0));
  return {
    ...empty,
    pendingOwnerReconciliation: true,
    pendingDecisions: rows.length,
    pendingGoals,
  };
}

function runtimeCollectionCounts(collections) {
  const counts = {};
  for (const collection of RUNTIME_COLLECTION_NAMES) {
    counts[collection] = Array.isArray(collections[collection]) ? collections[collection].length : null;
  }
  return counts;
}

/** Actual app/runtime version facts read from this checkout's package metadata. */
function readRuntimeVersionFacts() {
  const moduleDir = dirname(fileURLToPath(import.meta.url));
  const readIdentity = (relativePath) => {
    try {
      const pkg = JSON.parse(readFileSync(resolve(moduleDir, relativePath), 'utf8'));
      return {
        name: typeof pkg.name === 'string' ? pkg.name : null,
        version: typeof pkg.version === 'string' ? pkg.version : null,
      };
    } catch {
      return { name: null, version: null };
    }
  };
  return {
    app: readIdentity('../../../package.json'),
    runtime: readIdentity('../package.json'),
    node: process.version,
    sqlite: process.versions.sqlite ?? null,
  };
}

function readRestoredProfileFileFacts(targetDir, expectedFiles) {
  return expectedFiles.map((file) => {
    const absolute = join(targetDir, ...file.path.split('/'));
    const stat = lstatSync(absolute);
    const bytes = readFileSync(absolute);
    return {
      path: file.path,
      bytes: bytes.length,
      sha256: sha256Hex(bytes),
      mode: stat.mode & 0o777,
    };
  }).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

function buildRestoredRuntimeManifest({
  finishedAt,
  schemaAfter,
  restoredSummary,
  profileFiles,
  runtimeCollections,
  durableJobs,
  outbox,
  blockingControls,
  goalApprovalReconciliation,
  databaseFile,
  credentialScan,
}) {
  const runtimeCounts = runtimeCollectionCounts(runtimeCollections);
  const durableJobCounts = durableJobs.counts;
  const payload = {
    schema: ISOLATED_RESTORE_RUNTIME_MANIFEST_SCHEMA,
    version: 1,
    generatedAt: finishedAt,
    versions: readRuntimeVersionFacts(),
    restoredState: {
      databaseFile,
      schemaVersion: schemaAfter.version,
      migrationHead: schemaAfter.migrations.length > 0
        ? schemaAfter.migrations[schemaAfter.migrations.length - 1]
        : null,
      migrationCount: schemaAfter.migrations.length,
      migrationsSha256: sha256Hex(canonicalJson(schemaAfter.migrations)),
      tableCount: restoredSummary.tableCount,
      rowCount: restoredSummary.rowCount,
      byteCount: restoredSummary.byteCount,
      tablesDigest: restoredSummary.digest,
      tables: restoredSummary.tables.map((table) => ({
        name: table.name,
        rows: table.rows,
        bytes: table.bytes,
        sha256: table.sha256,
      })),
      profileFilesDigest: sha256Hex(canonicalJson(profileFiles)),
      profileFiles,
      credentialScan: credentialScan ? {
        schema: credentialScan.valueScan.schema,
        ok: credentialScan.valueScan.ok,
        complete: credentialScan.valueScan.complete,
        findingCount: credentialScan.valueScan.findingCount,
        scanned: { ...credentialScan.valueScan.scanned },
        limits: { ...credentialScan.valueScan.limits },
        heuristic: credentialScan.valueScan.heuristic,
      } : null,
    },
    runtime: {
      sealed: true,
      pendingReconciliation: true,
      collections: runtimeCollections,
      counts: runtimeCounts,
      durableJobs: {
        sealed: true,
        pendingReconciliation: true,
        collections: durableJobs.collections,
        counts: durableJobCounts,
      },
      outbox: {
        present: outbox.present,
        sealed: outbox.sealed,
        pendingReconciliation: outbox.pendingReconciliation,
        counts: outbox.counts,
      },
      blockingControls: {
        present: blockingControls.present,
        sealed: blockingControls.sealed,
        preserved: blockingControls.preserved,
        policy: blockingControls.policy,
        counts: blockingControls.counts,
      },
      derivation: {
        schedules: 'actual restored schedules table rows, sealed inactive pending reconciliation',
        devices: 'actual restored devices table rows, sealed inactive pending reconciliation',
        approvals: 'actual restored approvals table rows, sealed inactive pending reconciliation',
        inFlightWrites: 'the restored product schema has no persisted in-flight-write table; zero rows',
        durableJobs: 'actual restored schedule_runs/schedule_occurrences rows; each sealed pending reconciliation with active=false, inFlight=false, replayable=false',
        outbox: 'actual restored shall_offline_outbox rows: inflight becomes pending with needs_reconcile=1 and next_attempt_at=NULL; lease token/expiry are NULL; counts.inflight/leased/dispatchable must be 0',
        blockingControls: 'actual restored emergency_stops/freeze/target/event and stop_control_gates rows: preserved fail-closed (never lifted by restore); counts are re-derived from the tables',
        sealRule: 'planRuntimeRestore forces every restored record inactive pending reconciliation; revoked subjects stay revoked',
      },
    },
    goalApprovalReconciliation,
  };
  const digest = sha256Hex(canonicalJson(payload));
  return {
    manifest: {
      ...payload,
      seal: {
        algorithm: 'sha256',
        canonicalization: 'canonicalJson',
        digest,
      },
    },
    digest,
    counts: runtimeCounts,
    durableJobCounts,
    outboxCounts: outbox.counts,
    outbox,
    blockingControlCounts: blockingControls.counts,
    blockingControls,
    goalApprovalReconciliation,
  };
}

function applyExcludedTablePolicy(db) {
  const existing = new Set(databaseTableNames(db));
  let removed = 0;
  db.exec('PRAGMA foreign_keys = OFF;');
  db.exec('PRAGMA secure_delete = ON;');
  for (const name of EXCLUDED_TABLE_ROWS) {
    if (!existing.has(name)) continue;
    const triggers = db.prepare(
      "SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND tbl_name = ? ORDER BY name",
    ).all(name);
    for (const trigger of triggers) db.exec(`DROP TRIGGER IF EXISTS ${quoteIdent(trigger.name)}`);
    removed += db.prepare(`DELETE FROM ${quoteIdent(name)}`).run().changes ?? 0;
    for (const trigger of triggers) {
      if (typeof trigger.sql === 'string' && trigger.sql.length > 0) db.exec(trigger.sql);
    }
  }
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA secure_delete = OFF;');
  const foreignKeys = db.prepare('PRAGMA foreign_key_check').all();
  if (foreignKeys.length !== 0) {
    throw new IsolatedRestoreError(
      E.DB_FOREIGN_KEY_VIOLATION,
      `sanitized snapshot has ${foreignKeys.length} foreign-key violation(s) after excluded-table rows were removed`,
      { count: foreignKeys.length },
    );
  }
  return removed;
}

// ---------------------------------------------------------------------------
// Restored-target hardening: physical neutralisation, before sealing/returning
// ---------------------------------------------------------------------------
//
// The sealed runtime manifest is evidence only. A future runtime that reads the
// restored DB directly must not see active schedules, runnable run rows, active
// devices/approvals, live permission grants, or a usable worker credential
// unless an owner explicitly reconciles/re-grants after the restore. This pass
// therefore rewrites the restored target rows inside one SQLite transaction
// (after migrations + exclusions, before the post-restore data comparison and
// manifest/receipt sealing). Every changed row id is recorded and reported.

export const ISOLATED_RESTORE_HARDENING_TABLES = Object.freeze([
  'schedules',
  'schedule_runs',
  'schedule_occurrences',
  'devices',
  'approvals',
  'permission_grants',
  'spending_authorizations',
  'compute_nodes',
  'shall_offline_outbox',
  'prompt_runs',
  'goals',
  'compute_leases',
  'task_leases',
  'game_build_jobs',
  'autopilot_runs',
  'agent_assignments',
  'handoff_packages',
  'worktrees',
  'watchdog_recovery_checkpoints',
  'preview_sessions',
  'device_policies',
  'project_devices',
  'permission_proposals',
  'proactive_scan_settings',
  'agent_handoffs',
  'plugins',
  'agent_definitions',
  'agent_integrations',
  'feature_overrides',
  'game_budgets',
  'game_monetization_policies',
  'game_sandbox_entitlements',
  'game_sandbox_wallets',
  'model_champions',
  'model_installations',
  'objectives',
  'project_agent_availability',
  'providers',
  'tenant_plans',
]);

const HARDENING_REASON = 'isolated restore: pending owner reconciliation';
// The watchdog recovery store keeps a canonical SHA-256 result digest next to
// result_json. The hardening pass closes open checkpoints as `lost`; the
// digests below keep that proof-bearing result internally consistent with the
// store's own canonicalisation. They cover a constant object only.
const HARDENING_WATCHDOG_RESULT_JSON = canonicalJson({ reason: HARDENING_REASON });
const HARDENING_WATCHDOG_RESULT_DIGEST = `sha256:${sha256Hex(HARDENING_WATCHDOG_RESULT_JSON)}`;
// DeviceService.checkLocalPolicy treats an EMPTY allowed path/provider list as
// unrestricted ("if paths.length && ..."). Restored device policy rows must
// therefore be set to a value that can never match a real path/provider, not
// to []. These sentinels remove every pre-restore grant without claiming that
// an empty list is a deny.
const HARDENING_DEVICE_POLICY_DENY_PATHS_JSON = '["/__shall-isolated-restore-denied__"]';
const HARDENING_DEVICE_POLICY_DENY_PROVIDERS_JSON = '["shall-isolated-restore-denied-provider"]';
// Routing champion identifiers that can never match a real local model row.
// The routers only prefer a champion whose model_identifier matches a live
// local model, so a never-matching sentinel drops the champion preference
// while keeping review/promoted history.
const HARDENING_MODEL_CHAMPION_REVOKED_IDENTIFIER = '__shall-isolated-restore-revoked-champion__';
// Sandbox ownership entitlements have a composite primary key
// (game_id, product_id) and no status column. The product_id claim itself is
// prefixed with a never-matching revoked-key prefix (the original id stays
// readable after the prefix) so GameStudio.getMonetization no longer reports
// the product as owned. The prefix is prepended to EVERY row whenever any row
// is still un-prefixed, which keeps the sorted-JSON row identity order stable
// (prepending a common prefix preserves lexicographic order); an all-prefixed
// table is a no-op on a second run.
const HARDENING_SANDBOX_ENTITLEMENT_REVOKED_PREFIX = '__shall-isolated-restore-revoked-entitlement__:';

// The only credential-named columns left after EXCLUDED_TABLE_ROWS are
// emptied. The scan below fails closed for any other secret-like column so a
// future schema addition cannot be silently restored with credentials.
const HARDENING_SCRUB_COLUMNS = Object.freeze([
  'compute_nodes.worker_token_hash',
  'compute_nodes.worker_token_issued_at',
  'shall_offline_outbox.lease_token',
]);

// isSecretLikeFieldName is deliberately broad (it also catches ids, counters
// and token *counts*). These exact columns are evidence/provenance references,
// not credential material; they are kept and named in the report.
const HARDENING_NON_CREDENTIAL_SECRET_LIKE_COLUMNS = Object.freeze([
  'design_tokens.token_type',
  'execution_contexts.session_id',
  'fencing_counters.next_token',
  'global_swarm_admission_leases.fencing_token',
  'global_swarm_admission_state.last_fencing_token',
  'preview_actions.session_id',
  'preview_annotations.session_id',
  'preview_captures.session_id',
  'preview_events.session_id',
  'preview_script_runs.session_id',
  'resource_usage.tokens_input',
  'resource_usage.tokens_output',
  'task_leases.fencing_token',
]);

const HARDENING_RULES = Object.freeze([
  {
    table: 'schedules',
    columns: ['state', 'paused_at', 'paused_by', 'pause_reason', 'revision', 'updated_at'],
    description: 'active schedules are paused pending reconciliation; the sealed manifest also sets enabled=false and nextRunAt=null (the table has no such columns)',
    sql: "UPDATE schedules SET state = 'paused', paused_at = ?, paused_by = NULL, pause_reason = ?, revision = revision + 1, updated_at = ? WHERE state = 'active'",
    params: (at) => [at, HARDENING_REASON, at],
    invariant: "SELECT COUNT(*) AS c FROM schedules WHERE state = 'active'",
  },
  {
    table: 'schedule_runs',
    columns: ['status', 'finished_at', 'error'],
    description: 'queued/running schedule runs are cancelled with finished_at set; the sealed manifest state is pending_reconciliation',
    sql: "UPDATE schedule_runs SET status = 'cancelled', finished_at = COALESCE(finished_at, ?), error = COALESCE(error, ?) WHERE status IN ('queued', 'running')",
    params: (at) => [at, HARDENING_REASON],
    invariant: "SELECT COUNT(*) AS c FROM schedule_runs WHERE status IN ('queued', 'running')",
  },
  {
    table: 'schedule_occurrences',
    columns: ['status', 'completed_at', 'updated_at'],
    description: 'queued/running schedule occurrences are cancelled with completed_at set; pending (never queued) occurrences stay for owner reconciliation',
    sql: "UPDATE schedule_occurrences SET status = 'cancelled', completed_at = ?, updated_at = ? WHERE status IN ('queued', 'running')",
    params: (at) => [at, at],
    invariant: "SELECT COUNT(*) AS c FROM schedule_occurrences WHERE status IN ('queued', 'running')",
  },
  {
    table: 'devices',
    columns: ['state', 'revoked_at'],
    description: 'every restored device is revoked (the allowed enum has no pending_reconciliation value); original revoked_at is preserved',
    sql: "UPDATE devices SET state = 'revoked', revoked_at = COALESCE(revoked_at, ?) WHERE state <> 'revoked' OR revoked_at IS NULL",
    params: (at) => [at],
    invariant: "SELECT COUNT(*) AS c FROM devices WHERE state <> 'revoked' OR revoked_at IS NULL",
  },
  {
    table: 'approvals',
    columns: ['status'],
    description: 'pending/approved approvals are invalidated; rejected/expired/invalidated rows stay inert',
    sql: "UPDATE approvals SET status = 'invalidated' WHERE status IN ('pending', 'approved')",
    params: () => [],
    invariant: "SELECT COUNT(*) AS c FROM approvals WHERE status IN ('pending', 'approved')",
  },
  {
    table: 'permission_grants',
    columns: ['revoked_at', 'revoked_reason'],
    description: 'all permission grants are revoked (existing revocations and reasons preserved); an owner must re-grant explicitly',
    sql: 'UPDATE permission_grants SET revoked_at = ?, revoked_reason = ? WHERE revoked_at IS NULL',
    params: (at) => [at, HARDENING_REASON],
    invariant: 'SELECT COUNT(*) AS c FROM permission_grants WHERE revoked_at IS NULL',
  },
  {
    table: 'spending_authorizations',
    columns: ['revoked_at'],
    description: 'all spending authorizations are revoked (existing revocations preserved); an owner must re-authorise explicitly',
    sql: 'UPDATE spending_authorizations SET revoked_at = ? WHERE revoked_at IS NULL',
    params: (at) => [at],
    invariant: 'SELECT COUNT(*) AS c FROM spending_authorizations WHERE revoked_at IS NULL',
  },
  {
    table: 'compute_nodes',
    columns: ['worker_token_hash', 'worker_token_issued_at'],
    description: 'worker credential hash/issued-at are scrubbed so no restored compute node can authenticate; node status is preserved',
    sql: 'UPDATE compute_nodes SET worker_token_hash = NULL, worker_token_issued_at = NULL WHERE worker_token_hash IS NOT NULL OR worker_token_issued_at IS NOT NULL',
    params: () => [],
    invariant: 'SELECT COUNT(*) AS c FROM compute_nodes WHERE worker_token_hash IS NOT NULL OR worker_token_issued_at IS NOT NULL',
  },
  {
    table: 'shall_offline_outbox',
    idColumn: 'seq',
    columns: ['state', 'needs_reconcile', 'next_attempt_at', 'lease_token', 'lease_expires_at', 'updated_at'],
    description: 'runtime-created outbox entries are sealed non-dispatching: inflight becomes pending with needs_reconcile=1 and next_attempt_at=NULL; lease token/expiry cleared on every row; failed/conflict/acked rows stay terminal',
    sql: `UPDATE shall_offline_outbox SET
        state = CASE WHEN state = 'inflight' THEN 'pending' ELSE state END,
        needs_reconcile = CASE WHEN state IN ('pending', 'inflight') THEN 1 ELSE needs_reconcile END,
        next_attempt_at = CASE WHEN state IN ('pending', 'inflight') THEN NULL ELSE next_attempt_at END,
        lease_token = NULL,
        lease_expires_at = NULL,
        updated_at = CASE WHEN state IN ('pending', 'inflight') OR lease_token IS NOT NULL OR lease_expires_at IS NOT NULL THEN ? ELSE updated_at END
      WHERE state IN ('pending', 'inflight') OR lease_token IS NOT NULL OR lease_expires_at IS NOT NULL`,
    params: (at) => [at],
    invariant: "SELECT COUNT(*) AS c FROM shall_offline_outbox WHERE state = 'inflight' OR lease_token IS NOT NULL OR lease_expires_at IS NOT NULL OR (state = 'pending' AND (needs_reconcile <> 1 OR next_attempt_at IS NOT NULL))",
  },
  {
    table: 'prompt_runs',
    columns: ['status', 'cancel_requested', 'cancel_reason', 'completed_at', 'updated_at', 'lease_owner', 'lease_expires_at', 'heartbeat_at'],
    description: 'queued/running/waiting prompt runs are cancelled; cancel_requested is set and every restored dispatch lease column is cleared on every row (terminal history keeps its status)',
    sql: `UPDATE prompt_runs SET
        status = CASE WHEN status IN ('queued', 'running', 'waiting') THEN 'cancelled' ELSE status END,
        cancel_requested = CASE WHEN status IN ('queued', 'running', 'waiting') THEN 1 ELSE cancel_requested END,
        cancel_reason = CASE WHEN status IN ('queued', 'running', 'waiting') THEN COALESCE(cancel_reason, ?) ELSE cancel_reason END,
        completed_at = CASE WHEN status IN ('queued', 'running', 'waiting') THEN COALESCE(completed_at, ?) ELSE completed_at END,
        lease_owner = NULL,
        lease_expires_at = NULL,
        heartbeat_at = NULL,
        updated_at = CASE WHEN status IN ('queued', 'running', 'waiting') OR lease_owner IS NOT NULL OR lease_expires_at IS NOT NULL OR heartbeat_at IS NOT NULL THEN ? ELSE updated_at END
      WHERE status IN ('queued', 'running', 'waiting') OR lease_owner IS NOT NULL OR lease_expires_at IS NOT NULL OR heartbeat_at IS NOT NULL`,
    params: (at) => [HARDENING_REASON, at, at],
    invariant: "SELECT COUNT(*) AS c FROM prompt_runs WHERE status IN ('queued', 'running', 'waiting') OR lease_owner IS NOT NULL OR lease_expires_at IS NOT NULL OR heartbeat_at IS NOT NULL",
  },
  {
    table: 'goals',
    columns: ['state', 'dispatch_frozen', 'paused_at', 'state_reason', 'updated_at'],
    description: 'active/waiting/blocked/verifying goals are paused and dispatch_frozen=1; non-terminal non-draft goals must be frozen before returning',
    sql: `UPDATE goals SET
        state = CASE WHEN state IN ('active', 'pausing', 'waiting', 'blocked', 'needs_action', 'verifying') THEN 'paused' ELSE state END,
        dispatch_frozen = CASE WHEN state IN ('active', 'pausing', 'waiting', 'blocked', 'needs_action', 'verifying')
            OR state NOT IN ('draft', 'completed', 'cancelled', 'archived', 'deleted') THEN 1 ELSE dispatch_frozen END,
        paused_at = CASE WHEN state IN ('active', 'pausing', 'waiting', 'blocked', 'needs_action', 'verifying') THEN COALESCE(paused_at, ?) ELSE paused_at END,
        state_reason = CASE WHEN state IN ('active', 'pausing', 'waiting', 'blocked', 'needs_action', 'verifying') THEN ? ELSE state_reason END,
        updated_at = CASE WHEN state IN ('active', 'pausing', 'waiting', 'blocked', 'needs_action', 'verifying')
            OR (state NOT IN ('draft', 'completed', 'cancelled', 'archived', 'deleted') AND dispatch_frozen <> 1) THEN ? ELSE updated_at END
      WHERE state IN ('active', 'pausing', 'waiting', 'blocked', 'needs_action', 'verifying')
        OR (state NOT IN ('draft', 'completed', 'cancelled', 'archived', 'deleted') AND dispatch_frozen <> 1)`,
    params: (at) => [at, HARDENING_REASON, at],
    invariant: "SELECT COUNT(*) AS c FROM goals WHERE state IN ('active', 'pausing', 'waiting', 'blocked', 'needs_action', 'verifying') OR (state NOT IN ('draft', 'completed', 'cancelled', 'archived', 'deleted') AND dispatch_frozen <> 1)",
  },
  {
    table: 'compute_leases',
    columns: ['status', 'updated_at'],
    description: 'active compute leases are released (the same terminal transition EmergencyControlService uses); released/expired/completed history is preserved',
    sql: "UPDATE compute_leases SET status = 'released', updated_at = ? WHERE status = 'active'",
    params: (at) => [at],
    invariant: "SELECT COUNT(*) AS c FROM compute_leases WHERE status = 'active'",
  },
  {
    table: 'task_leases',
    columns: ['state'],
    description: 'held device task leases are fenced; the schema requires a NOT NULL fencing_token with a per-work-item UNIQUE constraint and fencing_counters stay monotonic, so the token is preserved and the state is fenced',
    sql: "UPDATE task_leases SET state = 'fenced' WHERE state = 'held'",
    params: () => [],
    invariant: "SELECT COUNT(*) AS c FROM task_leases WHERE state = 'held'",
  },
  {
    table: 'game_build_jobs',
    columns: ['status', 'error', 'completed_at', 'updated_at'],
    description: 'queued/running game build jobs are cancelled with completed_at/error set; completed/failed/cancelled/interrupted history is preserved (interrupted is only resumable by an explicit owner run)',
    sql: "UPDATE game_build_jobs SET status = 'cancelled', error = COALESCE(error, ?), completed_at = COALESCE(completed_at, ?), updated_at = ? WHERE status IN ('queued', 'running')",
    params: (at) => [HARDENING_REASON, at, at],
    invariant: "SELECT COUNT(*) AS c FROM game_build_jobs WHERE status IN ('queued', 'running')",
  },
  {
    table: 'autopilot_runs',
    columns: ['status', 'stopped_reason', 'updated_at'],
    description: 'open/drafted/correcting/verifying autopilot runs are stopped; verified/stopped terminal history is preserved',
    sql: "UPDATE autopilot_runs SET status = 'stopped', stopped_reason = COALESCE(stopped_reason, ?), updated_at = ? WHERE status IN ('open', 'drafted', 'correcting', 'verifying')",
    params: (at) => [HARDENING_REASON, at],
    invariant: "SELECT COUNT(*) AS c FROM autopilot_runs WHERE status IN ('open', 'drafted', 'correcting', 'verifying')",
  },
  {
    table: 'agent_assignments',
    columns: ['status'],
    description: 'assigned agent claims are released (no updated_at column exists); released history is preserved',
    sql: "UPDATE agent_assignments SET status = 'released' WHERE status = 'assigned'",
    params: () => [],
    invariant: "SELECT COUNT(*) AS c FROM agent_assignments WHERE status = 'assigned'",
  },
  {
    table: 'handoff_packages',
    columns: ['status', 'revoked_at', 'revoked_reason', 'updated_at'],
    description: 'ready/claimed session handoff packages are revoked with revoked_at/reason; already-revoked history and its reason are preserved',
    sql: "UPDATE handoff_packages SET status = 'revoked', revoked_at = COALESCE(revoked_at, ?), revoked_reason = COALESCE(revoked_reason, ?), updated_at = ? WHERE status IN ('ready', 'claimed')",
    params: (at) => [at, HARDENING_REASON, at],
    invariant: "SELECT COUNT(*) AS c FROM handoff_packages WHERE status IN ('ready', 'claimed')",
  },
  {
    table: 'worktrees',
    columns: ['state', 'released_at'],
    description: 'active worktree claims are abandoned with released_at set; a source-machine path must never be silently reused on the restored target (no updated_at column exists)',
    sql: "UPDATE worktrees SET state = 'abandoned', released_at = COALESCE(released_at, ?) WHERE state = 'active'",
    params: (at) => [at],
    invariant: "SELECT COUNT(*) AS c FROM worktrees WHERE state = 'active'",
  },
  {
    // Runtime-created on first prompt dispatch (watchdogRecovery.js); absent
    // from a migrate-only fixture. Timestamps in this table are epoch ms.
    table: 'watchdog_recovery_checkpoints',
    idColumn: 'run_id',
    columns: ['status', 'result_json', 'result_digest', 'completed_at', 'updated_at', 'owner_worker', 'fence_epoch'],
    description: 'runtime-created open watchdog recovery checkpoints are closed as lost with a canonical result digest, completed_at set, owner cleared and the fence epoch bumped; completed/lost history and all receipts are preserved',
    sql: "UPDATE watchdog_recovery_checkpoints SET status = 'lost', result_json = ?, result_digest = ?, completed_at = COALESCE(completed_at, ?), updated_at = ?, owner_worker = NULL, fence_epoch = fence_epoch + 1 WHERE status = 'open'",
    params: (at, atMs) => [HARDENING_WATCHDOG_RESULT_JSON, HARDENING_WATCHDOG_RESULT_DIGEST, atMs, atMs],
    invariant: "SELECT COUNT(*) AS c FROM watchdog_recovery_checkpoints WHERE status = 'open'",
  },
  {
    // Managed preview/computer-use control state. The preview service gates
    // agent operation on status='active' AND control_owner='agent', and
    // gates owner capture/actions on status IN ('active','owner_control');
    // 'paused' resumes back to one of those. A restored open session must
    // therefore be revoked so no status transition can re-enable it without
    // an explicit owner reconciliation. 'ended'/'revoked' are terminal and
    // keep their history. Child preview_* tables carry append-only event
    // history, terminal action/script outcomes and owner review annotations;
    // none is an operable session state and all are preserved unchanged.
    table: 'preview_sessions',
    columns: ['status', 'control_owner', 'current_operation', 'ended_at', 'ended_reason', 'updated_at'],
    description: 'active/owner_control/paused preview sessions are revoked with control_owner=owner, current_operation cleared, ended_at/ended_reason set (existing values preserved) and updated_at stamped; ended/revoked terminal history is preserved',
    sql: `UPDATE preview_sessions SET
        status = 'revoked',
        control_owner = 'owner',
        current_operation = NULL,
        ended_at = COALESCE(ended_at, ?),
        ended_reason = COALESCE(ended_reason, ?),
        updated_at = ?
      WHERE status IN ('active', 'owner_control', 'paused')`,
    params: (at) => [at, HARDENING_REASON, at],
    invariant: "SELECT COUNT(*) AS c FROM preview_sessions WHERE status IN ('active', 'owner_control', 'paused')",
  },
  {
    // Device-local execution authority. The devices rule revokes every device
    // (checkLocalPolicy returns before reading this row), which is the primary
    // gate; if an owner later reconciles/re-pairs a device, its old path and
    // provider grants must not come back verbatim. Empty arrays mean
    // "unrestricted" to DeviceService, so use a never-matching sentinel.
    table: 'device_policies',
    idColumn: 'device_id',
    columns: ['allowed_paths_json', 'allowed_providers_json'],
    description: 'device path/provider grants are replaced with never-matching deny sentinels (empty arrays are treated as unrestricted by DeviceService); exec_limits_json is preserved; device rows are already revoked',
    sql: `UPDATE device_policies SET
        allowed_paths_json = ?,
        allowed_providers_json = ?
      WHERE allowed_paths_json <> ? OR allowed_providers_json <> ?`,
    params: () => [
      HARDENING_DEVICE_POLICY_DENY_PATHS_JSON,
      HARDENING_DEVICE_POLICY_DENY_PROVIDERS_JSON,
      HARDENING_DEVICE_POLICY_DENY_PATHS_JSON,
      HARDENING_DEVICE_POLICY_DENY_PROVIDERS_JSON,
    ],
    invariant: `SELECT COUNT(*) AS c FROM device_policies
      WHERE allowed_paths_json <> '${HARDENING_DEVICE_POLICY_DENY_PATHS_JSON}'
         OR allowed_providers_json <> '${HARDENING_DEVICE_POLICY_DENY_PROVIDERS_JSON}'`,
  },
  {
    // Project→device grant rows. The devices they point at are revoked by the
    // devices rule; the permissions payload is the authority this row carries.
    // The pair itself (project_id, device_id) is kept because it also lets
    // emergency-control scoping find the project's devices. Empty JSON object
    // is the schema default and carries no permission.
    //
    // The table has a composite primary key and no id column; its manifest
    // row ids are the synthetic row:0..N sorted-JSON ids. tableRowDigestMap
    // mirrors that identity so the report's changedRows equal the manifest
    // diff. JSON order is determined by project_id,device_id (the PK), so the
    // synthetic ordering is stable across this permissions_json-only update.
    table: 'project_devices',
    idColumn: null,
    columns: ['permissions_json'],
    description: 'project↔device permission payloads are cleared to the empty-object default (row mapping retained for emergency scoping; devices are revoked; composite-PK synthetic manifest ids are used for change tracking)',
    sql: "UPDATE project_devices SET permissions_json = '{}' WHERE permissions_json <> '{}'",
    params: () => [],
    invariant: "SELECT COUNT(*) AS c FROM project_devices WHERE permissions_json <> '{}'",
  },
  {
    // Manual-mode permission proposals are one-shot authority: an approved
    // (unconsumed) row can be claimed by claimManualProposal(), and a pending
    // row is still waiting for an owner decision. Restored targets must not
    // inherit either. There is no 'expired' state in the CHECK (expiry is
    // computed by the service), so the schema's terminal non-usable value
    // 'rejected' is used and the note records why. Already consumed or
    // rejected rows are history and stay untouched.
    table: 'permission_proposals',
    columns: ['state', 'decided_at', 'decided_by', 'decision_note'],
    description: 'pending/approved unconsumed permission proposals become rejected (decided_at/decided_by filled via COALESCE, note appended with the restore reason); consumed and rejected proposals keep their history',
    sql: `UPDATE permission_proposals SET
        state = 'rejected',
        decided_at = COALESCE(decided_at, ?),
        decided_by = COALESCE(decided_by, ?),
        decision_note = CASE WHEN decision_note IS NULL OR decision_note = '' THEN ? ELSE decision_note || ' | ' || ? END
      WHERE state IN ('pending', 'approved') AND consumed_at IS NULL`,
    params: (at) => [at, 'isolated-restore', HARDENING_REASON, HARDENING_REASON],
    invariant: "SELECT COUNT(*) AS c FROM permission_proposals WHERE state IN ('pending', 'approved') AND consumed_at IS NULL",
  },
  {
    // The proactive scan scheduler is created from this row at runtime boot.
    // A restored enabled=1 would re-arm background scanning before any owner
    // reconciliation. Disable it; the interval preference is left for the
    // owner to re-enable explicitly (it is not authority by itself).
    //
    // W683-F1 / W581-F4 follow-up: when no row exists this UPDATE still
    // changes nothing (the hardening engine requires unchanged row counts and
    // restoreDrill treats added rows as unexpected), and no row is inserted.
    // The absent-row case is closed at runtime boot instead: app.js arms the
    // scheduler only for an explicit present enabled=1 row, so a restored
    // target with no row stays disabled (the 300000ms interval fallback is no
    // longer an enable signal). The owner opts in with an explicit configure.
    table: 'proactive_scan_settings',
    columns: ['enabled', 'updated_at'],
    description: 'a PRESENT restored proactive scan settings row is disabled (enabled=0, updated_at stamped); interval_ms is preserved and the owner re-enables explicitly. NO ROW IS INSERTED WHEN ABSENT (row counts unchanged); app.js boots the scheduler only from an explicit present enabled=1 row, so an absent row stays disabled until the owner opts in',
    sql: 'UPDATE proactive_scan_settings SET enabled = 0, updated_at = ? WHERE enabled <> 0',
    params: (at) => [at],
    invariant: 'SELECT COUNT(*) AS c FROM proactive_scan_settings WHERE enabled <> 0',
  },
  {
    // Manual provider handoffs in 'ready' are outbound task packages an owner
    // could still import/export (they are not auto-dispatched). Cancel the
    // ready ones so a restored target does not inherit an open handoff; the
    // imported/cancelled history is preserved exactly.
    //
    // Info F2 boundary: discovery.js exportMarkdown/get/list have NO status
    // gate, so a cancelled restored handoff remains owner-readable/exportable
    // (its task_package_json is preserved). Only importResult refuses a
    // cancelled row. Say "not importable", not "inaccessible".
    table: 'agent_handoffs',
    columns: ['status', 'updated_at'],
    description: 'ready manual agent handoff task packages are cancelled with updated_at stamped; already imported/cancelled handoffs keep their history and result text; cancelled rows remain owner-readable/exportable (exportMarkdown has no status gate) — this is not an access-control change',
    sql: "UPDATE agent_handoffs SET status = 'cancelled', updated_at = ? WHERE status = 'ready'",
    params: (at) => [at],
    invariant: "SELECT COUNT(*) AS c FROM agent_handoffs WHERE status = 'ready'",
  },
  {
    // Installed plugin enablement is restored runtime authority (enabling a
    // plugin can expose its tools/permissions). Disable enabled rows; keep the
    // installation record, manifest and config so an owner can re-enable
    // explicitly. state='installed' already means not enabled and is left.
    table: 'plugins',
    columns: ['enabled', 'state', 'updated_at'],
    description: 'enabled restored plugins become enabled=0/state=disabled (updated_at stamped); installed/disabled/suspended rows and all manifests/config are preserved; the owner re-enables explicitly',
    sql: "UPDATE plugins SET enabled = 0, state = CASE WHEN state = 'enabled' THEN 'disabled' ELSE state END, updated_at = ? WHERE enabled <> 0 OR state = 'enabled'",
    params: (at) => [at],
    invariant: "SELECT COUNT(*) AS c FROM plugins WHERE enabled <> 0 OR state = 'enabled'",
  },
  {
    // Agent definitions carry provider/model/device policy, scopes and
    // budgets and are gated on lifecycle_status='active' by AgentOrg.assign
    // and role selection. 'paused' is the same reversible lifecycle paused
    // state emergency control writes; an owner must reconcile it explicitly.
    table: 'agent_definitions',
    columns: ['lifecycle_status'],
    description: 'active agent definitions become lifecycle_status=paused (the same reversible pause emergency control uses); AgentOrg.assign and role selection refuse a non-active agent; role/name/policies/scopes/budgets are preserved',
    sql: "UPDATE agent_definitions SET lifecycle_status = 'paused' WHERE lifecycle_status = 'active'",
    params: () => [],
    invariant: "SELECT COUNT(*) AS c FROM agent_definitions WHERE lifecycle_status = 'active'",
  },
  {
    // Discovery inventory rows: selected/enabled are the owner's selection
    // authority (setAgentEnabled requires selected; the UI lists enabled
    // agents as ready). Clear both; keep installation/health metadata, which
    // is re-verified live before any reuse.
    table: 'agent_integrations',
    idColumn: 'agent_key',
    columns: ['enabled', 'selected', 'updated_at'],
    description: 'enabled/selected agent integration selections are cleared (enabled=0, selected=0, updated_at stamped); installed/health/capability metadata is preserved as inventory, and an owner must re-select and enable explicitly',
    sql: 'UPDATE agent_integrations SET enabled = 0, selected = 0, updated_at = ? WHERE enabled <> 0 OR selected <> 0',
    params: (at) => [at],
    invariant: 'SELECT COUNT(*) AS c FROM agent_integrations WHERE enabled <> 0 OR selected <> 0',
  },
  {
    // Feature override rows are live entitlement grants: getPlanFeature(...)
    // returns allowed=true when an unexpired override has enabled=1.
    // Disabling the override (enabled=0) fails closed; limit/source/expiry
    // history is kept so the owner can reconcile.
    table: 'feature_overrides',
    columns: ['enabled', 'updated_at'],
    description: 'feature entitlement overrides are disabled (enabled=0, updated_at stamped); limit/source/expiry history is preserved; CommercialReadinessService.getPlanFeature returns allowed=false for a disabled override until an owner re-enables explicitly',
    sql: 'UPDATE feature_overrides SET enabled = 0, updated_at = ? WHERE enabled <> 0',
    params: (at) => [at],
    invariant: 'SELECT COUNT(*) AS c FROM feature_overrides WHERE enabled <> 0',
  },
  {
    // Game monthly spend limits are economic authority: checkCostIntent allows
    // amountCents <= max(0, monthly_limit_cents - spent_cents). A zero limit
    // denies every positive amount; spent_cents is kept as history.
    table: 'game_budgets',
    idColumn: 'game_id',
    columns: ['monthly_limit_cents', 'updated_at'],
    description: 'game monthly spend limits are set to 0 with updated_at stamped (remainingCents=0; checkCostIntent denies every positive amount); spent_cents and currency are preserved as history; an owner must set a new budget explicitly',
    sql: 'UPDATE game_budgets SET monthly_limit_cents = 0, updated_at = ? WHERE monthly_limit_cents <> 0',
    params: (at) => [at],
    invariant: 'SELECT COUNT(*) AS c FROM game_budgets WHERE monthly_limit_cents <> 0',
  },
  {
    // The sandbox switch gates earnSandboxSparks and purchaseSandboxProduct.
    // The schema CHECK already forces real_payments_enabled=0 and ads_enabled=0.
    table: 'game_monetization_policies',
    idColumn: 'game_id',
    columns: ['sandbox_enabled', 'updated_at'],
    description: 'the game monetization sandbox flag is disabled (sandbox_enabled=0, updated_at stamped); real_payments_enabled/ads_enabled are schema CHECK-forced 0; earn/purchase refuse until the owner re-enables the sandbox explicitly',
    sql: 'UPDATE game_monetization_policies SET sandbox_enabled = 0, updated_at = ? WHERE sandbox_enabled <> 0',
    params: (at) => [at],
    invariant: 'SELECT COUNT(*) AS c FROM game_monetization_policies WHERE sandbox_enabled <> 0 OR real_payments_enabled <> 0 OR ads_enabled <> 0',
  },
  {
    // Composite-PK ownership claims (game_id, product_id). The product_id is
    // the claim; prefixing every row (only when any row is un-prefixed) with a
    // common revoked-key prefix makes every product no longer match a
    // MONETIZATION_PRODUCTS id, preserves original ids inside the prefix and
    // keeps the sorted-JSON row id order stable.
    table: 'game_sandbox_entitlements',
    idColumn: null,
    columns: ['product_id'],
    description: `sandbox product ownership claims are revoked by prefixing product_id with the never-matching revoked-key sentinel (original id retained after the prefix); source/granted_at history stays; GameStudio no longer reports owned products; the prefix is applied to every row whenever any row is un-prefixed so sorted-JSON row identities stay stable`,
    sql: `UPDATE game_sandbox_entitlements SET product_id = '${HARDENING_SANDBOX_ENTITLEMENT_REVOKED_PREFIX}' || product_id
      WHERE EXISTS (SELECT 1 FROM game_sandbox_entitlements WHERE substr(product_id, 1, ${HARDENING_SANDBOX_ENTITLEMENT_REVOKED_PREFIX.length}) <> '${HARDENING_SANDBOX_ENTITLEMENT_REVOKED_PREFIX}')`,
    params: () => [],
    invariant: `SELECT COUNT(*) AS c FROM game_sandbox_entitlements WHERE substr(product_id, 1, ${HARDENING_SANDBOX_ENTITLEMENT_REVOKED_PREFIX.length}) <> '${HARDENING_SANDBOX_ENTITLEMENT_REVOKED_PREFIX}'`,
  },
  {
    // Virtual spark balances are economic state; zero them. The
    // game_sandbox_ledger transaction history is append-only evidence and is
    // preserved unchanged.
    table: 'game_sandbox_wallets',
    idColumn: 'game_id',
    columns: ['balance_sparks', 'updated_at'],
    description: 'sandbox spark wallets are zeroed (balance_sparks=0, updated_at stamped); game_sandbox_ledger history is preserved; an owner re-enabling the sandbox reconciles from 0',
    sql: 'UPDATE game_sandbox_wallets SET balance_sparks = 0, updated_at = ? WHERE balance_sparks <> 0',
    params: (at) => [at],
    invariant: 'SELECT COUNT(*) AS c FROM game_sandbox_wallets WHERE balance_sparks <> 0',
  },
  {
    // Model champions are a routing preference: the routers put a champion
    // ahead of (or boost) the local model whose identifier matches. Replace
    // the identifier with a never-matching revoked sentinel; review and
    // promotion history columns stay intact. The table has PK task_category
    // and no id column.
    table: 'model_champions',
    idColumn: 'task_category',
    columns: ['model_identifier', 'updated_at'],
    description: 'routing champion model identifiers are replaced with a never-matching revoked sentinel (updated_at stamped); model_version/review_id/promoted_at history is preserved; routers fall back to standard live evidence ranking until an owner re-promotes explicitly',
    sql: `UPDATE model_champions SET model_identifier = '${HARDENING_MODEL_CHAMPION_REVOKED_IDENTIFIER}', updated_at = ? WHERE model_identifier <> '${HARDENING_MODEL_CHAMPION_REVOKED_IDENTIFIER}'`,
    params: (at) => [at],
    invariant: `SELECT COUNT(*) AS c FROM model_champions WHERE model_identifier <> '${HARDENING_MODEL_CHAMPION_REVOKED_IDENTIFIER}'`,
  },
  {
    // Installation records are display metadata only (the routers never read
    // them), but a restored 'installed' row is still an availability claim.
    // Use a non-installed state value (the schema has no enum CHECK); the
    // state column follows the unique composite key, so sorted-JSON identity
    // order is stable.
    table: 'model_installations',
    idColumn: null,
    columns: ['state'],
    description: 'restored model installation states become pending_reconciliation (no schema CHECK exists; path/disk/measurements/installed_at stay); no installation is reported as installed until re-recorded; the unique composite key determines the sorted-JSON row identity order',
    sql: "UPDATE model_installations SET state = 'pending_reconciliation' WHERE state <> 'pending_reconciliation'",
    params: () => [],
    invariant: "SELECT COUNT(*) AS c FROM model_installations WHERE state <> 'pending_reconciliation'",
  },
  {
    // Mission execution (assess/planning/ready/active/monitoring, step
    // authorize/queue/start/verify/review) is gated on mission_status plus the
    // append-only mission_events execution projection. Suspend every
    // non-draft non-terminal mission (status synced to 'blocked' as the
    // MissionService TRANSITIONS do); mission_events and objectives
    // authorization scope fields are history and stay untouched.
    table: 'objectives',
    columns: ['mission_status', 'status', 'updated_at'],
    description: "non-draft non-terminal mission statuses become mission_status=suspended with status=blocked and updated_at stamped; mission_events history (including any prior owner execution authorization) is preserved but MissionService refuses authorize/queue/start/verify while suspended; draft/terminal/suspended missions stay; an owner re-activates explicitly",
    sql: "UPDATE objectives SET mission_status = 'suspended', status = 'blocked', updated_at = ? WHERE mission_status IN ('assessing','planning','ready','active','monitoring','waiting','blocked','reviewing','verified')",
    params: (at) => [at],
    invariant: "SELECT COUNT(*) AS c FROM objectives WHERE mission_status IN ('assessing','planning','ready','active','monitoring','waiting','blocked','reviewing','verified')",
  },
  {
    // Project-level agent availability rows are (today) not read by routing
    // yet (documented future per-project restriction) but the enabled flag is
    // a permission claim: clear it. Composite PK gives a stable sorted-JSON
    // identity (enabled/updated_at follow the unique key columns).
    table: 'project_agent_availability',
    idColumn: null,
    columns: ['enabled', 'updated_at'],
    description: 'project→agent availability rows are disabled (enabled=0, updated_at stamped); the (project_id, agent_key) mapping is kept for owner reconciliation; currently documented as not wired to routing, so this is defensive fail-closed hardening',
    sql: 'UPDATE project_agent_availability SET enabled = 0, updated_at = ? WHERE enabled <> 0',
    params: (at) => [at],
    invariant: 'SELECT COUNT(*) AS c FROM project_agent_availability WHERE enabled <> 0',
  },
  {
    // providers.auth_status='authenticated' is the live gate used by the
    // router candidate query, execution providerEligibility and
    // evaluateAdapter; eligibility_json.unattendedEligible is the second
    // gate. Reset auth to 'not_authenticated' and clear the eligibility JSON
    // (the empty-object default) so no restored provider is usable; the
    // user/kind/display_name rows stay for owner reconciliation.
    table: 'providers',
    columns: ['auth_status', 'eligibility_json'],
    description: "provider auth_status is reset to 'not_authenticated' and eligibility_json cleared to '{}' (the default), removing both the authenticated and unattended-eligible gates; the provider rows/user/kind/display_name stay; router candidate query, execution providerEligibility and evaluateAdapter all refuse it until an owner re-authenticates explicitly",
    sql: "UPDATE providers SET auth_status = 'not_authenticated', eligibility_json = '{}' WHERE auth_status IS NOT 'not_authenticated' OR eligibility_json <> '{}'",
    params: () => [],
    invariant: "SELECT COUNT(*) AS c FROM providers WHERE auth_status IS NOT 'not_authenticated' OR eligibility_json <> '{}'",
  },
  {
    // tenant_plans.status='active' is the entitlement gate
    // (getPlanFeature returns allowed=false when the plan is not active).
    // Suspend active plans; edition/assignment history stays.
    table: 'tenant_plans',
    idColumn: 'tenant_id',
    columns: ['status', 'updated_at'],
    description: "active tenant plan assignments are suspended (status=suspended, updated_at stamped); edition_id/assigned_by/assigned_at/note are preserved; CommercialReadinessService.getPlanFeature returns allowed=false ('plan is suspended') until an owner re-assigns explicitly",
    sql: "UPDATE tenant_plans SET status = 'suspended', updated_at = ? WHERE status = 'active'",
    params: (at) => [at],
    invariant: "SELECT COUNT(*) AS c FROM tenant_plans WHERE status = 'active'",
  },
]);

function tableRowDigestMap(db, table, idColumn = 'id') {
  const rows = db.prepare(`SELECT * FROM ${quoteIdent(table)}`).all();
  const map = new Map();
  if (idColumn === null) {
    // Composite-primary-key / keyless tables have no single identity column.
    // Mirror restoreEvidenceAdapter's manifest identity exactly: sort the full
    // row JSON and number the rows `row:0..N`. This keeps the hardening
    // report's changedRows/digests comparable with the source/target manifests.
    const sortedJson = rows.map((row) => JSON.stringify({ ...row })).sort();
    for (let index = 0; index < sortedJson.length; index += 1) {
      const json = sortedJson[index];
      map.set(`row:${index}`, { sha256: sha256Hex(json), bytes: Buffer.byteLength(json, 'utf8') });
    }
    return map;
  }
  for (const row of rows) {
    const json = JSON.stringify({ ...row });
    map.set(String(row[idColumn]), { sha256: sha256Hex(json), bytes: Buffer.byteLength(json, 'utf8') });
  }
  return map;
}

function scanRestoreCredentialColumns(db) {
  const excluded = new Set(EXCLUDED_TABLE_ROWS);
  const scrub = new Set(HARDENING_SCRUB_COLUMNS);
  const allowed = new Set(HARDENING_NON_CREDENTIAL_SECRET_LIKE_COLUMNS);
  const secretLikeColumns = [];
  const scrubbedColumns = [];
  const allowedNonCredentialColumns = [];
  const excludedTableColumns = [];
  for (const table of databaseTableNames(db)) {
    const columns = db.prepare(`PRAGMA table_info(${quoteIdent(table)})`).all();
    for (const column of columns) {
      if (!isSecretLikeFieldName(column.name)) continue;
      const ref = `${table}.${column.name}`;
      secretLikeColumns.push(ref);
      if (excluded.has(table)) { excludedTableColumns.push(ref); continue; }
      if (scrub.has(ref)) { scrubbedColumns.push(ref); continue; }
      if (allowed.has(ref)) { allowedNonCredentialColumns.push(ref); continue; }
      throw new IsolatedRestoreError(
        E.CREDENTIAL_COLUMN_UNHANDLED,
        `restored DB has an unhandled secret-like column ${ref}; refusing to restore credential material`,
        { column: ref },
      );
    }
  }
  return {
    secretLikeColumns: secretLikeColumns.sort(),
    scrubbedColumns: scrubbedColumns.sort(),
    allowedNonCredentialColumns: allowedNonCredentialColumns.sort(),
    excludedTableColumns: excludedTableColumns.sort(),
    heuristic: 'column-name scan using the shall-backup isSecretLikeFieldName predicate plus a content-aware value scan of every non-excluded text column: high-confidence credential shapes and a recursive JSON scan for secret-like keys with non-placeholder string values (matched values are never echoed)',
  };
}

// ---------------------------------------------------------------------------
// W581-F3 content-aware credential value scan (restore gate)
// ---------------------------------------------------------------------------
//
// The column-name scan above is necessary but not sufficient: a credential can
// sit inside an ordinary text/JSON value (for example
// workforce_settings.value_json api_key). Before ANY restored target is
// published we scan the content itself:
//
//   1. high-confidence credential shapes in every non-excluded text value
//      (GitHub/OpenAI/Anthropic/Stripe/Slack/GitLab/npm/Google/SendGrid tokens,
//      PEM private-key blocks, Bearer tokens, AWS access-key ids with a nearby
//      secret context);
//   2. a recursive JSON scan: any non-placeholder string value held by a
//      secret-like key (token/password/secret/credential/...), including
//      values under a secret-like container, is a finding. JSON object key
//      names are shape-scanned too (credential-shaped keys are redacted in the
//      finding path); duplicate keys are all walked; JSON string scalars are
//      decoded recursively within maxJsonDepth; authorization/cookie(s) are
//      contextual only as exact keys (only credential-looking values are
//      findings), their value/hash/json/... suffix variants stay strong, and
//      a strong container kind dominates a contextual child key.
//
// Findings contain only the table/column/rowid/JSON path/kind — never the
// matched value. Restore fails CLOSED: the archived DB is scanned before the
// target directory is created and the post-migration restored DB is scanned
// again inside the hardening transaction. A finding refuses the restore.
//
// The scan is deterministic and bounded. If a fixed cap is hit the restore
// fails closed with ERR_RESTORE_CREDENTIAL_VALUE_SCAN_LIMIT_EXCEEDED rather
// than claiming a partial scan is safe.

export const ISOLATED_RESTORE_CREDENTIAL_VALUE_SCAN_SCHEMA = 'shall.isolated-full-restore.credential-value-scan.v1';

export const RESTORE_CREDENTIAL_VALUE_SCAN_LIMITS = Object.freeze({
  maxTables: 1024,
  maxColumnsPerTable: 512,
  maxRowsPerTable: 200000,
  maxFieldChars: 1048576,
  maxTotalChars: 67108864,
  maxFindings: 100,
  maxJsonDepth: 32,
});

// Every column that the existing hardening policy already scrubs, and every
// column explicitly allow-listed as non-credential evidence/provenance, is
// excluded from the value scan so policy-approved data cannot become a false
// positive. Excluded-table rows are emptied before restore and are skipped too.
const CREDENTIAL_VALUE_SCAN_SKIP_COLUMNS = new Set([
  ...HARDENING_SCRUB_COLUMNS,
  ...HARDENING_NON_CREDENTIAL_SECRET_LIKE_COLUMNS,
]);

const CREDENTIAL_PLACEHOLDER_WORDS = new Set([
  '', 'null', 'undefined', 'none', 'nil', 'n/a', 'na', 'not-applicable', 'not_applicable',
  'not configured', 'not_configured', 'not-configured', 'not-set', 'not_set', 'unset',
  'redacted', 'hidden', 'masked', 'removed', 'disabled', 'pending', 'placeholder', 'example',
  'sample', 'dummy', 'fake', 'fake-secret', 'fake_secret', 'test', 'test-only', 'test_only',
  'synthetic', 'changeme', 'change-me', 'change_me', 'todo', 'tbd', 'replace-me', 'replace_me',
  'your-key-here', 'your_key_here', 'your-token-here', 'your_token_here',
  'your-secret-here', 'your_secret_here', 'your-password-here', 'your_password_here',
  'insert-key-here', 'insert_key_here',
]);

// A string under a secret-like JSON key is a placeholder (not credential
// material) when it is one of the obvious synthetic labels above, a template
// such as <token> / ${TOKEN} / {{token}}, a mask of only *x0 characters, a
// reference such as env:NAME, or a value explicitly labelled example/test.
function isPlaceholderCredentialValue(value) {
  if (typeof value !== 'string') return true;
  const trimmed = value.trim();
  if (trimmed.length === 0) return true;
  const lower = trimmed.toLowerCase();
  if (CREDENTIAL_PLACEHOLDER_WORDS.has(lower)) return true;
  if (/^(?:<[^<>]{1,120}>|\$\{[^{}]{1,120}\}|\{\{[^{}]{1,120}\}\}|%[^%]{1,120}%|\[[^\[\]]{1,120}\])$/.test(trimmed)) return true;
  if (/^[*•·xX0?._\- ]{3,}$/.test(trimmed)) return true;
  if (/^(?:env|keychain|vault|secret|op|ref):[^\s]+$/i.test(trimmed)) return true;
  if (/^(?:example|sample|dummy|fake|test|synthetic|placeholder|redacted)[-_ ]/i.test(trimmed)) return true;
  if (/[-_ ](?:example|sample|dummy|fake|test|synthetic|placeholder|redacted)$/i.test(trimmed)) return true;
  if (/(?:placeholder|redacted|not[-_ ]?configured|not[-_ ]?set|change[-_ ]?me|replace[-_ ]?me)/i.test(trimmed)) return true;
  return false;
}

// High-confidence token shapes are still skipped when the match itself is an
// obvious synthetic label (for example ghp_example... or sk-fake-...). The
// words are deliberately unambiguous; "test" is not matched as a substring so
// a real random token that happens to contain those letters is not suppressed.
function isObviousSyntheticCredentialToken(token) {
  if (/(?:placeholder|redacted|example|sample|dummy|fake)/i.test(token)) return true;
  if (/^(?:your|my)[-_]/i.test(token)) return true;
  return false;
}

// JSON secret-key detection is word-position aware, unlike the deliberately
// broad column-name predicate. A secret noun must be the final word of the
// key (apiKey, access_token, client_secret, password, credentials...), or the
// key must be a qualified "key" (apiKey, accessKey, privateKey...), or a
// secret noun followed by a value/hash/pem suffix (secretValue, password_hash).
// Trailing numeric/version suffixes (apiKey2, api_key_v2, password1,
// clientSecret2, token2) and qualified plural keys (apiKeys, authTokens) are
// normalised before matching. A bare "tokens" array/object is an OAuth-style
// token collection; maxTokens/promptTokens (usage counters) and tokenPolicy
// are deliberately not matched.
// This keeps policy/enumeration keys such as `secretExposure: "prohibited"` and
// usage counters such as `maxTokens: 1200` out of the finding set.
const CREDENTIAL_JSON_SECRET_NOUNS = new Set([
  'token', 'secret', 'secrets', 'password', 'passwords', 'passwd', 'passphrase', 'passphrases',
  'credential', 'credentials', 'bearer', 'bearertoken',
  'oauthtoken', 'refreshtoken', 'accesstoken', 'idtoken', 'sessiontoken', 'authtoken', 'csrftoken',
  'apikey', 'accesskey', 'privatekey', 'secretkey', 'signingkey', 'encryptionkey', 'masterkey',
  'recoverykey', 'backupkey', 'authkey', 'licensekey', 'sessionkey', 'clientsecret',
  'connectionstring', 'webhooksecret', 'serviceaccountkey', 'sshkey', 'devicetoken', 'devicesecret',
]);
// authorization/cookie(s) commonly carry non-secret policy metadata
// ("required", "sameSite=lax"). As an exact key they are contextual hints:
// their values are flagged only when they look like credential material (auth
// scheme + value, cookie name=value pairs, a long opaque token, or a
// high-confidence shape). A value such as "required" is not credential material
// even though the key names an authorization/cookie field. Suffix-qualified
// forms (authorizationValue, cookiesJson, ...) unambiguously name credential
// storage and are classified 'strong' in the value/hash suffix branch below.
const CREDENTIAL_JSON_CONTEXTUAL_SECRET_NOUNS = new Set([
  'authorization', 'authorizations', 'cookie', 'cookies',
]);
const CREDENTIAL_JSON_SECRET_KEY_QUALIFIERS = new Set([
  'api', 'access', 'private', 'secret', 'signing', 'encryption', 'master', 'recovery', 'backup',
  'auth', 'license', 'client', 'session', 'device', 'bearer', 'oauth', 'service', 'account', 'ssh',
]);
const CREDENTIAL_JSON_SECRET_VALUE_SUFFIXES = new Set([
  'value', 'values', 'text', 'string', 'data', 'hash', 'hashes', 'digest', 'pem', 'raw', 'json',
]);

function credentialKeyParts(name) {
  return String(name)
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

// Strip a trailing numeric or version suffix from one key part (apiKey2 ->
// apiKey, password1 -> password, v2 -> empty). Version-only trailing parts
// are dropped so api_key_v2 and token_v2 keep their semantic noun/key word.
function stripCredentialKeyVersionSuffix(part) {
  return part.replace(/(?:(?:v|ver|version|rev)\d+|\d+)$/, '');
}

function credentialKeyPartsForMatch(name) {
  const parts = credentialKeyParts(name);
  while (parts.length > 0) {
    const last = parts[parts.length - 1];
    const stripped = stripCredentialKeyVersionSuffix(last);
    if (stripped === '') {
      parts.pop();
      continue;
    }
    parts[parts.length - 1] = stripped;
    break;
  }
  return parts;
}

// 'strong' → every non-placeholder string leaf is a credential candidate;
// 'contextual' → only credential-looking values (authorization/cookie);
// null → not a secret-like key.
function classifyCredentialJsonSecretKey(key) {
  const parts = credentialKeyPartsForMatch(key);
  if (parts.length === 0) return null;
  const last = parts[parts.length - 1];
  const prefix = parts.slice(0, -1);
  if (CREDENTIAL_JSON_SECRET_NOUNS.has(last)) return 'strong';
  // A bare "tokens" array/object is an OAuth-style token collection
  // ({"tokens":["..."]}); qualified accessTokens/authTokens are token
  // collections too. Usage counters maxTokens/promptTokens keep a non-secret
  // prefix and bare tokenPolicy keeps a non-secret final word, so they are
  // not matched (numeric values never reach the string predicate anyway).
  if (last === 'tokens' && (prefix.length === 0
    || prefix.some((part) => CREDENTIAL_JSON_SECRET_KEY_QUALIFIERS.has(part)))) return 'strong';
  if ((last === 'key' || last === 'keys')
    && prefix.some((part) => CREDENTIAL_JSON_SECRET_KEY_QUALIFIERS.has(part))) return 'strong';
  if (CREDENTIAL_JSON_SECRET_VALUE_SUFFIXES.has(last)) {
    if (prefix.some((part) => CREDENTIAL_JSON_SECRET_NOUNS.has(part))) return 'strong';
    if (prefix.includes('key') && prefix.some((part) => CREDENTIAL_JSON_SECRET_KEY_QUALIFIERS.has(part))) return 'strong';
    // authorization/cookie(s) are contextual only as an exact key. A
    // value/hash/json/data/string/pem suffixed variant names credential
    // storage, so every non-placeholder string leaf is a candidate again.
    if (prefix.some((part) => CREDENTIAL_JSON_CONTEXTUAL_SECRET_NOUNS.has(part))) return 'strong';
  }
  if (CREDENTIAL_JSON_CONTEXTUAL_SECRET_NOUNS.has(last)) return 'contextual';
  return null;
}

// Deterministic high-confidence credential shapes. Global regex instances are
// reused synchronously with lastIndex reset before every scan (single-threaded
// and no reentrancy).
const CREDENTIAL_SHAPE_MATCHERS = Object.freeze([
  { kind: 'github-token', pattern: /(?<![A-Za-z0-9_])(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})(?![A-Za-z0-9_])/g },
  { kind: 'anthropic-api-key', pattern: /(?<![A-Za-z0-9_-])sk-ant-[A-Za-z0-9_-]{20,}(?![A-Za-z0-9_-])/g },
  { kind: 'openai-api-key', pattern: /(?<![A-Za-z0-9_-])sk-(?!ant-)(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,}(?![A-Za-z0-9_-])/g },
  { kind: 'stripe-live-key', pattern: /(?<![A-Za-z0-9_])(?:sk|rk)_live_[A-Za-z0-9]{16,}(?![A-Za-z0-9_])/g },
  { kind: 'stripe-webhook-secret', pattern: /(?<![A-Za-z0-9_])whsec_[A-Za-z0-9]{20,}(?![A-Za-z0-9_])/g },
  { kind: 'slack-token', pattern: /(?<![A-Za-z0-9_])xox[abprs]-[A-Za-z0-9-]{10,}(?![A-Za-z0-9_-])/g },
  { kind: 'gitlab-token', pattern: /(?<![A-Za-z0-9_-])glpat-[A-Za-z0-9_-]{20,}(?![A-Za-z0-9_-])/g },
  { kind: 'npm-token', pattern: /(?<![A-Za-z0-9_])npm_[A-Za-z0-9]{36}(?![A-Za-z0-9_])/g },
  { kind: 'google-api-key', pattern: /(?<![A-Za-z0-9_-])AIza[0-9A-Za-z_-]{35}(?![A-Za-z0-9_-])/g },
  { kind: 'sendgrid-api-key', pattern: /(?<![A-Za-z0-9_.-])SG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])/g },
  { kind: 'pem-private-key-block', pattern: /-----BEGIN (?:[A-Z0-9]+ )?PRIVATE KEY-----/g },
  { kind: 'bearer-token', pattern: /\bBearer[ \t]+[A-Za-z0-9._~+/=-]{20,}/gi },
]);
const AWS_ACCESS_KEY_ID_PATTERN = /(?<![A-Z0-9])(?:AKIA|ASIA)[0-9A-Z]{16}(?![A-Z0-9])/g;

function scanCredentialShapes(text) {
  const matches = [];
  for (const matcher of CREDENTIAL_SHAPE_MATCHERS) {
    matcher.pattern.lastIndex = 0;
    let match;
    while ((match = matcher.pattern.exec(text)) !== null) {
      if (!isObviousSyntheticCredentialToken(match[0])) {
        matches.push({ kind: matcher.kind, matchLength: match[0].length });
      }
      if (match[0].length === 0) matcher.pattern.lastIndex += 1;
    }
  }
  // AWS access-key ids are identifiers, not secrets by themselves. Flag them
  // only when a nearby secret context exists (an aws_secret_access_key key or
  // explicit secret pair in the same text field).
  const aws = AWS_ACCESS_KEY_ID_PATTERN;
  aws.lastIndex = 0;
  let awsMatch;
  while ((awsMatch = aws.exec(text)) !== null) {
    const windowStart = Math.max(0, awsMatch.index - 256);
    const windowEnd = Math.min(text.length, awsMatch.index + awsMatch[0].length + 256);
    const window = text.slice(windowStart, windowEnd);
    if (/secret/i.test(window) && !isObviousSyntheticCredentialToken(awsMatch[0])) {
      matches.push({ kind: 'aws-access-key-id-with-secret-context', matchLength: awsMatch[0].length });
    }
  }
  return matches;
}

function credentialJsonDepthLimitError(location, path) {
  return new IsolatedRestoreError(
    E.CREDENTIAL_VALUE_SCAN_LIMIT_EXCEEDED,
    `credential value scan JSON depth limit exceeded at ${location.table}.${location.column}${path}`,
    { limit: 'maxJsonDepth', ...location, path },
  );
}

// JSON.parse is last-key-wins: an earlier credential value could be hidden by a
// later placeholder under the same key. The credential scan therefore parses
// JSON itself, keeping every object entry (duplicate keys included) so every
// shadowed value is walked and checked. Object keys are decoded exactly like
// JSON.parse would decode them before the secret-key predicate sees them.
class CredentialJsonObject {
  constructor(entries) {
    this.entries = entries;
  }
}

function parseCredentialJsonDocument(text) {
  let index = 0;
  const length = text.length;
  const invalid = () => { throw new SyntaxError('invalid credential-scan JSON'); };
  const skipWhitespace = () => {
    while (index < length) {
      const code = text.charCodeAt(index);
      if (code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d) index += 1;
      else break;
    }
  };
  const parseString = () => {
    if (text.charCodeAt(index) !== 0x22) invalid();
    const start = index;
    index += 1;
    while (index < length) {
      const code = text.charCodeAt(index);
      if (code === 0x5c) { index += 2; continue; }
      if (code === 0x22) {
        index += 1;
        return JSON.parse(text.slice(start, index));
      }
      index += 1;
    }
    return invalid();
  };
  const parseValue = () => {
    skipWhitespace();
    const ch = text.charAt(index);
    if (ch === '{') {
      index += 1;
      skipWhitespace();
      const entries = [];
      if (text.charAt(index) === '}') { index += 1; return new CredentialJsonObject(entries); }
      for (;;) {
        skipWhitespace();
        const key = parseString();
        skipWhitespace();
        if (text.charAt(index) !== ':') invalid();
        index += 1;
        const value = parseValue();
        entries.push({ key, value });
        skipWhitespace();
        const separator = text.charAt(index);
        if (separator === ',') { index += 1; continue; }
        if (separator === '}') { index += 1; return new CredentialJsonObject(entries); }
        invalid();
      }
    }
    if (ch === '[') {
      index += 1;
      skipWhitespace();
      const items = [];
      if (text.charAt(index) === ']') { index += 1; return items; }
      for (;;) {
        items.push(parseValue());
        skipWhitespace();
        const separator = text.charAt(index);
        if (separator === ',') { index += 1; continue; }
        if (separator === ']') { index += 1; return items; }
        invalid();
      }
    }
    if (ch === '"') return parseString();
    if (text.startsWith('true', index)) { index += 4; return true; }
    if (text.startsWith('false', index)) { index += 5; return false; }
    if (text.startsWith('null', index)) { index += 4; return null; }
    const number = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
    number.lastIndex = index;
    const match = number.exec(text);
    if (!match) return invalid();
    index += match[0].length;
    return Number(match[0]);
  };
  const value = parseValue();
  skipWhitespace();
  if (index !== length) invalid();
  return value;
}

// Accepts JSON object/array text, and JSON string scalars (including a
// double-encoded JSON object: a JSON string whose decoded string is itself a
// JSON document). `"'[...]'"`-style scalar layers are decoded by the walker
// recursively, each layer consuming one unit of the existing maxJsonDepth cap.
function tryParseJsonContainer(value, context = null) {
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > RESTORE_CREDENTIAL_VALUE_SCAN_LIMITS.maxFieldChars) return undefined;
  const first = trimmed[0];
  if (first !== '{' && first !== '[' && first !== '"') return undefined;
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch (error) {
    // An engine RangeError means the JSON text nests deeper than the engine
    // can parse; that is an excessive nesting overflow, not ordinary malformed
    // JSON, and must fail closed.
    if (error instanceof RangeError && context) {
      throw credentialJsonDepthLimitError(context.location, context.path);
    }
    return undefined; /* not valid JSON; the raw text shape scan still runs */
  }
  if (typeof parsed === 'string') return parsed;
  if (parsed === null || typeof parsed !== 'object') return undefined;
  try {
    return parseCredentialJsonDocument(trimmed);
  } catch (error) {
    if (error instanceof RangeError && context) {
      throw credentialJsonDepthLimitError(context.location, context.path);
    }
    return undefined;
  }
}

function formatCredentialJsonPathKey(key) {
  const name = String(key);
  if (name.length > 80
    || /(?:gh[pousr]_|github_pat_|sk-ant-|sk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,}|(?:sk|rk)_live_|whsec_|xox[abprs]-|glpat-|npm_[A-Za-z0-9]{36}|AIza[0-9A-Za-z_-]{35}|AKIA[0-9A-Z]{16})/.test(name)) {
    return '[<redacted-key>]';
  }
  return /^[A-Za-z_$][A-Za-z0-9_$-]*$/.test(name) ? `.${name}` : `[${JSON.stringify(name)}]`;
}

// authorization/cookie(s) are contextual: only credential-looking values are
// flagged. A policy enum ("required"), cookie policy attribute ("sameSite=lax")
// or "no credentials" policy stays quiet, while an auth scheme value
// ("Bearer ..."/"Basic ..."), a session cookie pair, a long opaque token or a
// high-confidence shape is still a finding under these keys.
function looksLikeContextualCredentialValue(value) {
  const trimmed = value.trim();
  if (trimmed.length === 0 || isPlaceholderCredentialValue(trimmed)) return false;
  if (scanCredentialShapes(trimmed).length > 0) return true;
  if (/^(?:bearer|basic|token|digest|negotiate|aws4-hmac-sha256|apikey|api-key)\s+\S{6,}/i.test(trimmed)) return true;
  const pairs = [];
  for (const part of trimmed.split(';')) {
    const equals = part.indexOf('=');
    if (equals <= 0 || equals === part.length - 1) continue;
    pairs.push({ name: part.slice(0, equals).trim(), value: part.slice(equals + 1).trim() });
  }
  if (pairs.length >= 2) return true;
  if (pairs.length === 1) {
    const pair = pairs[0];
    if (/(?:session|token|auth|sid|csrf|jwt|remember|login|credential|secret|api[-_]?key)/i.test(pair.name)
      && pair.value.length >= 3) return true;
  }
  if (/^[A-Za-z0-9._~+/=-]{24,}$/.test(trimmed)
    && ((/[0-9]/.test(trimmed) && /[A-Za-z]/.test(trimmed))
      || (/[a-z]/.test(trimmed) && /[A-Z]/.test(trimmed))
      || /^[a-fA-F0-9]{32,}$/.test(trimmed))) return true;
  return false;
}

function combineCredentialJsonSecretKinds(inheritedKind, keyKind) {
  // Strong dominates: inside a secret-like container every non-placeholder
  // string leaf is a candidate, even when the child key would be contextual on
  // its own (credentials.authorization, password.cookie).
  if (inheritedKind === 'strong' || keyKind === 'strong') return 'strong';
  if (keyKind === 'contextual') return 'contextual';
  return inheritedKind;
}

function walkCredentialJsonValue(value, path, inheritedSecretKind, depth, sink) {
  if (depth > RESTORE_CREDENTIAL_VALUE_SCAN_LIMITS.maxJsonDepth) {
    throw credentialJsonDepthLimitError(sink.location, path);
  }
  if (typeof value === 'string') {
    if (inheritedSecretKind === 'strong') {
      if (!isPlaceholderCredentialValue(value)) {
        sink.add('json-secret-key-value', path, value.length);
      }
    } else if (inheritedSecretKind === 'contextual') {
      if (looksLikeContextualCredentialValue(value)) {
        sink.add('json-secret-key-value', path, value.length);
      }
    }
    const nested = tryParseJsonContainer(value, { location: sink.location, path });
    if (nested !== undefined) {
      walkCredentialJsonValue(nested, path, inheritedSecretKind, depth + 1, sink);
      return;
    }
    for (const hit of scanCredentialShapes(value)) sink.add(hit.kind, path, hit.matchLength);
    return;
  }
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      walkCredentialJsonValue(value[index], `${path}[${index}]`, inheritedSecretKind, depth + 1, sink);
    }
    return;
  }
  if (value instanceof CredentialJsonObject) {
    // Same deterministic key ordering as before (sorted keys); duplicate keys
    // keep their source order relative to each other and every entry is walked.
    const entries = value.entries.slice().sort((left, right) => (
      left.key < right.key ? -1 : left.key > right.key ? 1 : 0));
    for (const entry of entries) {
      const key = entry.key;
      const keyShapes = scanCredentialShapes(key);
      // Never echo a credential-shaped key: use a fixed placeholder path
      // segment for it (the finding still has its kind and matchLength).
      const childPath = keyShapes.length > 0
        ? `${path}[<redacted-key>]`
        : `${path}${formatCredentialJsonPathKey(key)}`;
      for (const hit of keyShapes) sink.add(hit.kind, childPath, hit.matchLength);
      const childSecretKind = combineCredentialJsonSecretKinds(inheritedSecretKind, classifyCredentialJsonSecretKey(key));
      walkCredentialJsonValue(entry.value, childPath, childSecretKind, depth + 1, sink);
    }
    return;
  }
  if (value !== null && typeof value === 'object') {
    // Defensive fallback for a plain object (the parser emits CredentialJsonObject).
    for (const key of Object.keys(value).sort()) {
      const keyShapes = scanCredentialShapes(key);
      const childPath = keyShapes.length > 0
        ? `${path}[<redacted-key>]`
        : `${path}${formatCredentialJsonPathKey(key)}`;
      for (const hit of keyShapes) sink.add(hit.kind, childPath, hit.matchLength);
      const childSecretKind = combineCredentialJsonSecretKinds(inheritedSecretKind, classifyCredentialJsonSecretKey(key));
      walkCredentialJsonValue(value[key], childPath, childSecretKind, depth + 1, sink);
    }
  }
}

/**
 * Deterministic, bounded content-aware credential scan of a SQLite database.
 * Reads every non-excluded text value; never writes and never records the
 * matched value (only table/column/rowid/JSON path/kind).
 */
export function scanRestoreCredentialValues(db) {
  const limits = RESTORE_CREDENTIAL_VALUE_SCAN_LIMITS;
  const findings = [];
  const seenFindings = new Set();
  const scanned = { tables: 0, columns: 0, rows: 0, textValues: 0, jsonDocuments: 0, chars: 0 };
  let findingCount = 0;
  const limitError = (limit, details, message) => new IsolatedRestoreError(
    E.CREDENTIAL_VALUE_SCAN_LIMIT_EXCEEDED,
    `credential value scan limit exceeded (${limit}): ${message}; refusing to restore without a complete scan`,
    { limit, ...details },
  );
  const addFinding = (location, kind, path, matchLength) => {
    const findingKey = `${location.table}\u0000${location.column}\u0000${String(location.rowRef)}\u0000${path ?? ''}\u0000${kind}`;
    if (findings.length < limits.maxFindings) {
      if (seenFindings.has(findingKey)) return;
      seenFindings.add(findingKey);
    }
    findingCount += 1;
    if (findings.length < limits.maxFindings) {
      findings.push({
        table: location.table,
        column: location.column,
        rowRef: location.rowRef,
        path: path ?? null,
        kind,
        ...(Number.isFinite(matchLength) ? { matchLength } : {}),
      });
    }
  };
  const tables = databaseTableNames(db);
  if (tables.length > limits.maxTables) {
    throw limitError('maxTables', { tables: tables.length }, `${tables.length} tables > ${limits.maxTables}`);
  }
  const excludedTables = new Set(EXCLUDED_TABLE_ROWS);
  for (const table of tables) {
    if (excludedTables.has(table)) continue;
    const columns = db.prepare(`PRAGMA table_info(${quoteIdent(table)})`).all();
    if (columns.length > limits.maxColumnsPerTable) {
      throw limitError('maxColumnsPerTable', { table, columns: columns.length },
        `${table} has ${columns.length} columns > ${limits.maxColumnsPerTable}`);
    }
    const scanColumns = columns.map((column) => column.name)
      .filter((name) => !CREDENTIAL_VALUE_SCAN_SKIP_COLUMNS.has(`${table}.${name}`));
    if (scanColumns.length === 0) continue;
    scanned.tables += 1;
    scanned.columns += scanColumns.length;
    let rowidAlias = '__credential_scan_rowid';
    while (scanColumns.includes(rowidAlias)) rowidAlias = `${rowidAlias}_`;
    const selectList = [`rowid AS ${quoteIdent(rowidAlias)}`, ...scanColumns.map(quoteIdent)].join(', ');
    let statement;
    try {
      statement = db.prepare(`SELECT ${selectList} FROM ${quoteIdent(table)} ORDER BY rowid LIMIT ?`);
    } catch (error) {
      throw new IsolatedRestoreError(
        E.CREDENTIAL_VALUE_SCAN_FAILED,
        `credential value scan could not read table ${table}; refusing to restore without a complete scan`,
        { table, causeCode: error?.code ?? null },
      );
    }
    let tableRows = 0;
    for (const row of statement.iterate(limits.maxRowsPerTable + 1)) {
      tableRows += 1;
      if (tableRows > limits.maxRowsPerTable) {
        throw limitError('maxRowsPerTable', { table }, `${table} has more than ${limits.maxRowsPerTable} rows`);
      }
      scanned.rows += 1;
      const rawRowRef = row[rowidAlias];
      const rowRef = typeof rawRowRef === 'bigint' ? rawRowRef.toString() : rawRowRef;
      for (const column of scanColumns) {
        const value = row[column];
        if (typeof value !== 'string' || value.length === 0) continue;
        if (value.length > limits.maxFieldChars) {
          throw limitError('maxFieldChars', { table, column, valueLength: value.length },
            `${table}.${column} text length ${value.length} > ${limits.maxFieldChars}`);
        }
        scanned.chars += value.length;
        if (scanned.chars > limits.maxTotalChars) {
          throw limitError('maxTotalChars', { table, column, scannedChars: scanned.chars },
            `total scanned text ${scanned.chars} > ${limits.maxTotalChars}`);
        }
        scanned.textValues += 1;
        const location = { table, column, rowRef };
        const locatedSink = { location, add: (kind, path, matchLength) => addFinding(location, kind, path, matchLength) };
        const parsedJson = tryParseJsonContainer(value, { location, path: '$' });
        if (parsedJson !== undefined) {
          scanned.jsonDocuments += 1;
          walkCredentialJsonValue(parsedJson, '$', null, 0, locatedSink);
        } else {
          for (const hit of scanCredentialShapes(value)) locatedSink.add(hit.kind, null, hit.matchLength);
        }
      }
    }
  }
  return {
    schema: ISOLATED_RESTORE_CREDENTIAL_VALUE_SCAN_SCHEMA,
    ok: findingCount === 0,
    complete: true,
    scanned,
    limits: { ...limits },
    findingCount,
    findings,
    findingsTruncated: findingCount > findings.length,
    heuristic: 'content-aware value scan of every non-excluded text column: high-confidence credential-token/PEM/Bearer shapes and recursive JSON secret-like-key scan (including secret-like containers, duplicate object keys, JSON object key names, and encoded/scalar JSON) for non-placeholder string values; exact authorization/cookie keys are contextual (only credential-looking values are flagged) while value/hash/json/data/string/pem suffix variants are strong, and a strong container dominates a contextual child key; matched values and credential-shaped keys are never recorded',
  };
}

function credentialValueScanError(scan) {
  const count = Number.isFinite(scan?.findingCount) ? scan.findingCount : (scan?.findings?.length ?? 0);
  const located = (scan?.findings ?? []).slice(0, 5).map((finding) =>
    `${finding.table}.${finding.column}${finding.path ? ` ${finding.path}` : ''} [${finding.kind}]`);
  const remaining = count - located.length;
  return new IsolatedRestoreError(
    E.CREDENTIAL_VALUE_DETECTED,
    `restored data contains ${count} credential-shaped value(s) at ${located.join(', ') || 'unknown location'}${remaining > 0 ? ` and ${remaining} more` : ''}; refusing to restore credential material (matched values are not echoed)`,
    { credentialScan: scan },
  );
}

function applyRestoreGoalApprovalEpoch(db, existingTables) {
  if (!existingTables.has('goal_approvals')) return null;
  const previousRow = db.prepare('PRAGMA user_version').get();
  const previousEpoch = Number(previousRow?.user_version ?? 0);
  if (!Number.isSafeInteger(previousEpoch) || previousEpoch < 0 || previousEpoch > GOAL_APPROVAL_EPOCH_MAX) {
    throw new Error('goal approval restore epoch (PRAGMA user_version) is not a non-negative 32-bit integer');
  }
  const row = db.prepare('SELECT COALESCE(MAX(rowid), 0) AS max_rowid, COUNT(*) AS approvals FROM goal_approvals').get();
  const approvalRows = Number(row?.approvals ?? 0);
  const maxRowid = Number(row?.max_rowid ?? 0);
  if (!Number.isSafeInteger(approvalRows) || !Number.isSafeInteger(maxRowid) || maxRowid < 0) {
    throw new Error('goal_approvals rowid watermark is not a non-negative safe integer');
  }
  if (maxRowid > GOAL_APPROVAL_EPOCH_MAX) throw new Error('goal_approvals rowid watermark exceeds SQLite user_version range');
  const epoch = Math.max(previousEpoch, maxRowid);
  if (epoch !== previousEpoch) db.exec(`PRAGMA user_version = ${epoch}`);
  const invalidatedApprovals = epoch > previousEpoch
    ? Number(db.prepare('SELECT COUNT(*) AS n FROM goal_approvals WHERE rowid > ? AND rowid <= ?').get(previousEpoch, epoch).n)
    : 0;
  return {
    schema: ISOLATED_RESTORE_GOAL_APPROVAL_EPOCH_SCHEMA,
    policy: 'goal_approvals is append-only and never rewritten by restore; PRAGMA user_version holds the highest goal_approvals.rowid that existed at restore time. GoalService only accepts approvals with rowid greater than that restore epoch, so every pre-restore decision is inert and a fresh explicit owner approval is required. The value is monotonic across restores (MAX of the current epoch and the current highest rowid).',
    previousEpoch,
    epoch,
    changed: epoch !== previousEpoch,
    approvalRows,
    invalidatedApprovals,
  };
}

/**
 * Apply the physical target hardening inside a single BEGIN IMMEDIATE
 * transaction. Idempotent: already-hardened rows match no rule, so a second
 * run reports zero changed rows and leaves every row and invariant intact.
 */
function applyRestoreHardening(db, { at } = {}) {
  const timestamp = typeof at === 'string' && at.length > 0 ? at : new Date().toISOString();
  const parsedAtMs = Date.parse(timestamp);
  const timestampMs = Number.isFinite(parsedAtMs) ? parsedAtMs : Date.now();
  const existing = new Set(databaseTableNames(db));
  const transformations = [];
  let rowsChanged = 0;
  let invariantsChecked = 0;
  let credentialScan;
  let goalApprovalEpoch;
  db.exec('BEGIN IMMEDIATE');
  try {
    credentialScan = scanRestoreCredentialColumns(db);
    credentialScan.valueScan = scanRestoreCredentialValues(db);
    if (credentialScan.valueScan.ok !== true) throw credentialValueScanError(credentialScan.valueScan);
    for (const rule of HARDENING_RULES) {
      if (!existing.has(rule.table)) {
        transformations.push({
          table: rule.table,
          present: false,
          changedRows: [],
          changedRowDigests: [],
          changedCount: 0,
          columns: [...rule.columns],
          rule: rule.description,
        });
        continue;
      }
      const idColumn = Object.hasOwn(rule, 'idColumn') ? rule.idColumn : 'id';
      const before = tableRowDigestMap(db, rule.table, idColumn);
      const result = db.prepare(rule.sql).run(...rule.params(timestamp, timestampMs));
      const after = tableRowDigestMap(db, rule.table, idColumn);
      if (before.size !== after.size) {
        throw new Error(`hardening ${rule.table} changed the row count (${before.size} -> ${after.size})`);
      }
      const changedRows = [];
      for (const [id, digest] of after) {
        const previous = before.get(id);
        if (!previous || previous.sha256 !== digest.sha256 || previous.bytes !== digest.bytes) changedRows.push(id);
      }
      for (const id of before.keys()) {
        if (!after.has(id)) throw new Error(`hardening ${rule.table} removed row ${id}`);
      }
      const reported = Number(result.changes ?? 0);
      if (changedRows.length !== reported) {
        throw new Error(`hardening ${rule.table} changed ${changedRows.length} row(s) but SQLite reported ${reported}`);
      }
      const remaining = Number(db.prepare(rule.invariant).get().c ?? 0);
      if (remaining !== 0) {
        throw new Error(`hardening ${rule.table} left ${remaining} active/unsafe row(s)`);
      }
      invariantsChecked += 1;
      const changedRowDigests = changedRows
        .map((id) => ({
          id,
          beforeSha256: before.get(id).sha256,
          afterSha256: after.get(id).sha256,
          beforeBytes: before.get(id).bytes,
          afterBytes: after.get(id).bytes,
        }))
        .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      changedRows.sort();
      transformations.push({
        table: rule.table,
        present: true,
        changedRows,
        changedRowDigests,
        changedCount: changedRows.length,
        columns: [...rule.columns],
        rule: rule.description,
      });
      rowsChanged += changedRows.length;
    }
    // The immutable goal_approvals ledger is not rewritten. Instead the
    // restore records the highest approval rowid that existed at restore time
    // in SQLite's application metadata (PRAGMA user_version); GoalService only
    // accepts approvals appended after that restore epoch. This is not a table
    // row: the row-count / changed-row / digest invariants above stay exact.
    goalApprovalEpoch = applyRestoreGoalApprovalEpoch(db, existing);
    // The gate scan above ran before any hardening mutation. Record a
    // post-hardening scan as the report/manifest evidence so its scanned
    // counts describe the exact state that is sealed; the gate scan remains
    // authoritative for refusing credential material.
    if (rowsChanged > 0) {
      const postHardeningValueScan = scanRestoreCredentialValues(db);
      if (postHardeningValueScan.ok !== true) throw credentialValueScanError(postHardeningValueScan);
      credentialScan.valueScan = postHardeningValueScan;
    }
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* no active transaction */ }
    if (error instanceof IsolatedRestoreError) throw error;
    throw new IsolatedRestoreError(
      E.HARDENING_FAILED,
      `restored target hardening failed and was rolled back: ${error.message}`,
      { causeCode: error?.code ?? null },
    );
  }
  return {
    schema: ISOLATED_RESTORE_HARDENING_SCHEMA,
    policy: ISOLATED_RESTORE_HARDENING_POLICY,
    applied: true,
    transactional: true,
    at: timestamp,
    goalApprovalEpoch,
    transformations,
    totals: {
      tablesInPolicy: HARDENING_RULES.length,
      tablesChanged: transformations.filter((entry) => entry.changedCount > 0).length,
      rowsChanged,
      invariantsChecked,
      credentialColumnsScrubbed: credentialScan.scrubbedColumns.length,
      credentialValuesScanned: credentialScan.valueScan.scanned.textValues,
      credentialValuesFound: credentialScan.valueScan.findingCount,
    },
    credentialScan,
  };
}

function verifyRestoreHardeningOutcome({ before, after, hardening }) {
  const beforeTables = tableMap(before);
  const afterTables = tableMap(after);
  const problems = [];
  if (beforeTables.size !== afterTables.size) problems.push('table-set-changed');
  const changedTables = new Set(
    (hardening?.transformations ?? []).filter((entry) => entry.changedCount > 0).map((entry) => entry.table),
  );
  for (const [name, beforeTable] of beforeTables) {
    const afterTable = afterTables.get(name);
    if (!afterTable) { problems.push(`table-missing:${name}`); continue; }
    if (beforeTable.rows !== afterTable.rows) {
      problems.push(`row-count-changed:${name}`);
      continue;
    }
    if (changedTables.has(name)) {
      // Row count is unchanged and the hardening report records the changed ids.
      if (beforeTable.sha256 === afterTable.sha256) problems.push(`hardening-claimed-no-change:${name}`);
    } else if (beforeTable.sha256 !== afterTable.sha256 || beforeTable.bytes !== afterTable.bytes) {
      problems.push(`unexpected-change:${name}`);
    }
  }
  for (const name of afterTables.keys()) {
    if (!beforeTables.has(name)) problems.push(`table-added:${name}`);
  }
  if (problems.length > 0) {
    throw new IsolatedRestoreError(
      E.DATA_MISMATCH,
      `restored DB differs from the pre-hardening verified snapshot outside sanctioned hardening: ${problems.join(', ')}`,
      { problems },
    );
  }
  return true;
}

/** VACUUM after exclusions rewrites the file so deleted row bytes are not left in free pages. */
function vacuumAndClose(db) {
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('VACUUM;');
  db.exec('PRAGMA journal_mode = DELETE;');
  db.close();
}

function removeEmptySidecars(dbFile) {
  for (const suffix of ['-wal', '-shm', '-journal']) {
    const path = `${dbFile}${suffix}`;
    if (!existsSync(path)) continue;
    const stat = lstatSync(path);
    if (stat.size !== 0) {
      throw new IsolatedRestoreError(E.DB_INTEGRITY_FAILED, `unexpected non-empty SQLite sidecar after restore: ${basename(path)}`);
    }
    rmSync(path, { force: true });
  }
}

function isSafeTargetName(name) {
  return typeof name === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(name) && name !== '.' && name !== '..';
}

function isReservedRestorePath(path) {
  return path === ISOLATED_RESTORE_META_PATH
    || path === ISOLATED_RESTORE_ARCHIVED_DB_PATH
    || path.startsWith('restore-meta/')
    || path === AUDIT_DIR
    || path.startsWith(`${AUDIT_DIR}/`);
}

function hashReceipt(receipt) {
  const { receiptHash: ignored, ...unsigned } = receipt;
  void ignored;
  return sha256Hex(Buffer.from(canonicalJson(unsigned), 'utf8'));
}

// ---------------------------------------------------------------------------
// Path preflight
// ---------------------------------------------------------------------------

/**
 * Read-only preflight. The target itself must not exist (not even as a
 * symlink) and its canonical path must be outside (and not an ancestor of)
 * the canonical live dataDir. Existing parent symlinks (e.g. macOS /tmp) are
 * resolved with realpath before containment is checked, so an alias into the
 * live tree is refused instead of being believed by a string prefix check.
 */
export function preflightIsolatedRestoreTarget({ targetDir, liveDataDir } = {}) {
  requireString(targetDir, 'targetDir');
  requireString(liveDataDir, 'liveDataDir');
  let liveAbs;
  let targetAbs;
  try { liveAbs = resolve(liveDataDir); targetAbs = resolve(targetDir); } catch (error) {
    throw new IsolatedRestoreError(E.INVALID_INPUT, `invalid restore path: ${error.message}`);
  }
  let liveStat;
  try { liveStat = lstatSync(liveAbs); } catch {
    throw new IsolatedRestoreError(E.INVALID_INPUT, 'liveDataDir must already exist and be a directory');
  }
  if (liveStat.isSymbolicLink() && !statSync(liveAbs).isDirectory()) {
    throw new IsolatedRestoreError(E.INVALID_INPUT, 'liveDataDir symlink does not point to a directory');
  }
  if (!statSync(liveAbs).isDirectory()) {
    throw new IsolatedRestoreError(E.INVALID_INPUT, 'liveDataDir must already exist and be a directory');
  }
  const liveReal = realpathSync(liveAbs);

  const parent = dirname(targetAbs);
  const leaf = basename(targetAbs);
  if (!leaf || leaf === '.' || leaf === '..') {
    throw new IsolatedRestoreError(E.INVALID_INPUT, 'targetDir has an invalid leaf name');
  }
  let parentStat;
  try { parentStat = lstatSync(parent); } catch {
    throw new IsolatedRestoreError(E.TARGET_PARENT_INVALID, 'the parent directory of targetDir must already exist');
  }
  if (!statSync(parent).isDirectory()) {
    throw new IsolatedRestoreError(E.TARGET_PARENT_INVALID, 'the parent of targetDir is not a directory');
  }
  const parentReal = realpathSync(parent);
  const targetCanonical = join(parentReal, leaf);

  let targetLstat = null;
  try { targetLstat = lstatSync(targetAbs); } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  if (targetLstat) {
    throw new IsolatedRestoreError(E.TARGET_EXISTS, 'targetDir already exists; refusing to overwrite or merge into it', {
      symlink: targetLstat.isSymbolicLink(),
    });
  }
  // Also check the canonical spelling (relevant when an ancestor is a symlink).
  let canonicalLstat = null;
  try { canonicalLstat = lstatSync(targetCanonical); } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  if (canonicalLstat) {
    throw new IsolatedRestoreError(E.TARGET_EXISTS, 'targetDir already exists; refusing to overwrite or merge into it');
  }

  if (isSameOrInside(liveReal, targetCanonical)) {
    throw new IsolatedRestoreError(
      E.TARGET_NOT_ISOLATED,
      'targetDir must be outside the live dataDir (the live tree is never a restore target)',
      { reason: 'target-inside-or-equal-live' },
    );
  }
  if (isSameOrInside(targetCanonical, liveReal)) {
    throw new IsolatedRestoreError(
      E.TARGET_NOT_ISOLATED,
      'targetDir must not be an ancestor of the live dataDir',
      { reason: 'live-inside-target' },
    );
  }
  return {
    ok: true,
    targetDir: targetCanonical,
    liveDataDir: liveReal,
    parentDir: parentReal,
    originalTargetDir: targetAbs,
  };
}

function prepareArchiveOutputDirectory(outDir, liveReal) {
  requireString(outDir, 'outDir');
  const outAbs = resolve(outDir);
  let existing = null;
  try { existing = lstatSync(outAbs); } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  let outReal;
  if (existing) {
    if (existing.isSymbolicLink() || !statSync(outAbs).isDirectory()) {
      throw new IsolatedRestoreError(E.OUTPUT_INVALID, 'outDir must be a real directory, not a symlink or file');
    }
    outReal = realpathSync(outAbs);
  } else {
    const parent = dirname(outAbs);
    let parentStat;
    try { parentStat = lstatSync(parent); } catch {
      throw new IsolatedRestoreError(E.OUTPUT_INVALID, 'the parent directory of outDir must already exist');
    }
    if (parentStat.isSymbolicLink() && !statSync(parent).isDirectory()) {
      throw new IsolatedRestoreError(E.OUTPUT_INVALID, 'the parent of outDir is not a directory');
    }
    if (!statSync(parent).isDirectory()) {
      throw new IsolatedRestoreError(E.OUTPUT_INVALID, 'the parent of outDir is not a directory');
    }
    outReal = join(realpathSync(parent), basename(outAbs));
    try { lstatSync(outReal); throw new IsolatedRestoreError(E.OUTPUT_INVALID, 'outDir already exists unexpectedly'); }
    catch (error) { if (error?.code !== 'ENOENT') throw error; }
  }
  if (isSameOrInside(liveReal, outReal)) {
    throw new IsolatedRestoreError(E.OUTPUT_INSIDE_LIVE, 'archive outDir must be outside the live dataDir');
  }
  if (!existing) mkdirSync(outReal, { mode: 0o700 });
  chmodSync(outReal, 0o700);
  return outReal;
}

/**
 * Read actual free space on the filesystem that will hold the new target. The
 * observation is taken after archive verification and before the target is
 * created; nothing here is derived from the restore outcome. If the OS cannot
 * report a usable value the observation stays `unknown` and the caller records
 * that honestly (the evaluator blocks an unknown space observation).
 */
function observeRestoreSpace({ parentDir, requiredBytes, observedAt }) {
  const observation = {
    status: 'unknown',
    availableBytes: null,
    requiredBytes,
    headroomBytes: null,
    path: parentDir,
    method: 'fs.statfsSync(parentDir): bavail * bsize',
    observedAt,
    observedBeforeTargetCreation: true,
  };
  try {
    const stats = statfsSync(parentDir);
    const availableBytes = Number(stats.bavail) * Number(stats.bsize);
    if (!Number.isSafeInteger(availableBytes) || availableBytes < 0) {
      throw new Error('statfsSync returned an invalid available byte count');
    }
    observation.availableBytes = availableBytes;
    observation.headroomBytes = availableBytes - requiredBytes;
    observation.status = availableBytes >= requiredBytes ? 'sufficient' : 'insufficient';
  } catch (error) {
    observation.error = String(error?.message ?? error);
  }
  return observation;
}

// ---------------------------------------------------------------------------
// Profile file collection
// ---------------------------------------------------------------------------

function resolveLiveSource({ dbPath, dataDir }) {
  requireString(dataDir, 'dataDir');
  let dataAbs;
  try { dataAbs = realpathSync(resolve(dataDir)); } catch {
    throw new IsolatedRestoreError(E.SOURCE_INVALID, 'dataDir must exist');
  }
  if (!statSync(dataAbs).isDirectory()) {
    throw new IsolatedRestoreError(E.SOURCE_INVALID, 'dataDir must be a directory');
  }
  const dbAbs = resolve(dbPath ?? join(dataAbs, 'shall-control-center.db'));
  let dbStat;
  try { dbStat = lstatSync(dbAbs); } catch {
    throw new IsolatedRestoreError(E.SOURCE_INVALID, 'dbPath must exist');
  }
  if (dbStat.isSymbolicLink() || !dbStat.isFile()) {
    throw new IsolatedRestoreError(E.SOURCE_INVALID, 'dbPath must be a regular, non-symlink SQLite file');
  }
  const dbReal = join(realpathSync(dirname(dbAbs)), basename(dbAbs));
  if (!isStrictlyInside(dataAbs, dbReal)) {
    throw new IsolatedRestoreError(E.SOURCE_INVALID, 'dbPath must be inside dataDir');
  }
  // A hot WAL/rollback journal belongs to a writer. Reading it with
  // immutable=1 would silently ignore uncheckpointed data; opening it
  // read-write would modify the live DB/sidecars. Fail closed and ask the
  // caller to checkpoint/close the source, which is what a "temp live DB"
  // snapshot drill supplies. This is not an online hot-backup claim.
  for (const suffix of ['-wal', '-journal']) {
    const sidecar = `${dbReal}${suffix}`;
    if (existsSync(sidecar) && statSync(sidecar).size > 0) {
      throw new IsolatedRestoreError(
        E.SOURCE_NOT_AT_REST,
        `source database has a non-empty ${basename(sidecar)}; checkpoint or close the source before backup (no live-write/hot-WAL backup)`,
      );
    }
  }
  return { dataDir: dataAbs, dbPath: dbReal, dbStat };
}

function walkProfileCandidates(dataDir) {
  const candidates = new Map();
  const skipped = [];
  const addRegular = (abs, rel) => {
    try { assertSafeRelativePath(rel); } catch {
      skipped.push({ path: rel.replaceAll('\\', '_'), reason: 'unsafe-path' });
      return;
    }
    let stat;
    try { stat = lstatSync(abs); } catch { return; }
    if (stat.isSymbolicLink()) {
      skipped.push({ path: rel, reason: 'symlink-not-followed' });
      return;
    }
    if (!stat.isFile()) {
      skipped.push({ path: rel, reason: 'not-regular-file' });
      return;
    }
    candidates.set(rel, { abs, stat });
  };
  const walkDirectory = (absDir, relPrefix) => {
    let entries;
    try { entries = readdirSync(absDir, { withFileTypes: true }); } catch { return; }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const abs = join(absDir, entry.name);
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      let stat;
      try { stat = lstatSync(abs); } catch { continue; }
      if (stat.isSymbolicLink()) {
        try { assertSafeRelativePath(rel); skipped.push({ path: rel, reason: 'symlink-not-followed' }); }
        catch { skipped.push({ path: rel.replaceAll('\\', '_'), reason: 'symlink-not-followed' }); }
        continue;
      }
      if (stat.isDirectory()) { walkDirectory(abs, rel); continue; }
      addRegular(abs, rel);
    }
  };

  for (const name of DEFAULT_PROFILE_ROOT_FILES) {
    const abs = join(dataDir, name);
    let stat;
    try { stat = lstatSync(abs); } catch { continue; }
    if (stat.isSymbolicLink()) { skipped.push({ path: name, reason: 'symlink-not-followed' }); continue; }
    if (stat.isFile()) addRegular(abs, name);
    else skipped.push({ path: name, reason: 'not-regular-file' });
  }
  for (const name of DEFAULT_PROFILE_DIRECTORIES) {
    const abs = join(dataDir, name);
    let stat;
    try { stat = lstatSync(abs); } catch { continue; }
    if (stat.isSymbolicLink()) { skipped.push({ path: name, reason: 'symlink-not-followed' }); continue; }
    if (stat.isDirectory()) walkDirectory(abs, name);
  }

  // Root-level files that match the default secret denylist are added as
  // placeholders so the encrypted manifest's exclusion report is honest.
  // Their bytes are never read. Other unlisted root files are simply not read.
  let rootEntries = [];
  try { rootEntries = readdirSync(dataDir, { withFileTypes: true }); } catch { /* dataDir was already validated */ }
  for (const entry of rootEntries) {
    if (candidates.has(entry.name)) continue;
    const abs = join(dataDir, entry.name);
    let stat;
    try { stat = lstatSync(abs); } catch { continue; }
    if (stat.isSymbolicLink() || !stat.isFile()) continue;
    let excluded;
    try {
      excluded = applySecretExclusions([{ path: entry.name, bytes: Buffer.alloc(0), mode: 0 }]).excluded;
    } catch { continue; }
    if (excluded.length > 0) candidates.set(entry.name, { abs, stat, secretPlaceholder: true });
  }
  return { candidates, skipped };
}

function buildProfileFileEntries(dataDir) {
  const { candidates, skipped } = walkProfileCandidates(dataDir);
  const classification = [...candidates.keys()].map((path) => ({ path, bytes: Buffer.alloc(0), mode: 0 }));
  const { included, excluded } = applySecretExclusions(classification);
  const includedSet = new Set(included.map((entry) => entry.path));
  const files = [];
  for (const entry of included) {
    const candidate = candidates.get(entry.path);
    if (!candidate || candidate.secretPlaceholder) continue;
    // Re-check the path is still a regular non-symlink file before reading.
    const stat = lstatSync(candidate.abs);
    if (stat.isSymbolicLink() || !stat.isFile()) {
      skipped.push({ path: entry.path, reason: 'changed-before-read' });
      continue;
    }
    const bytes = readFileSync(candidate.abs);
    files.push({
      path: entry.path,
      bytes,
      mode: stat.mode & 0o777,
      mtimeMs: Math.max(0, Math.floor(stat.mtimeMs)),
    });
  }
  const cleanSkipped = skipped.filter((entry) => !includedSet.has(entry.path));
  cleanSkipped.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return {
    files,
    excluded: excluded.map(({ path, reason, rule }) => ({ path, reason, ...(rule === undefined ? {} : { rule }) })),
    skipped: cleanSkipped,
  };
}

// ---------------------------------------------------------------------------
// Backup: snapshot, sanitize, encrypt
// ---------------------------------------------------------------------------

/**
 * Create an encrypted full-SQLite archive from a live DB snapshot taken in a
 * private temp directory. The live DB is opened read-only for VACUUM INTO.
 * Only a sanitized copy is ever encrypted; all temp state is removed.
 */
export function createFullDatabaseBackup({
  dbPath,
  dataDir,
  outDir,
  passphrase,
  security,
  now,
  maxBytes = ENCRYPTED_BACKUP_DEFAULT_MAX_BYTES,
} = {}) {
  assertBackupKey(passphrase);
  const createdAt = toDate(now);
  const source = resolveLiveSource({ dbPath, dataDir });
  const outReal = prepareArchiveOutputDirectory(outDir, source.dataDir);
  const tempRoot = mkdtempSync(join(tmpdir(), 'shall-r02-c4-'));
  chmodSync(tempRoot, 0o700);
  const rawSnapshot = join(tempRoot, 'snapshot.db');
  let sourceDb = null;
  let snapshotDb = null;
  try {
    // Consistent snapshot without reading the live DB file mid-write. VACUUM
    // INTO on a read-only connection does not modify the source DB.
    try {
      // immutable=1 + readOnly avoids SQLite creating -wal/-shm files in the
      // live dataDir (observed when opening a WAL-mode DB readOnly normally).
      // We already refused non-empty hot sidecars above, so the main file is
      // the complete consistent state.
      sourceDb = new DatabaseSync(`${pathToFileURL(source.dbPath).href}?immutable=1`, { readOnly: true });
      assertDatabaseHealthy(sourceDb);
      const escaped = rawSnapshot.replaceAll("'", "''");
      sourceDb.exec(`VACUUM INTO '${escaped}'`);
    } catch (error) {
      if (error instanceof IsolatedRestoreError) throw error;
      throw new IsolatedRestoreError(E.SOURCE_INVALID, `unable to snapshot the live database: ${error.message}`);
    } finally {
      try { sourceDb?.close(); } catch { /* already closed */ }
      sourceDb = null;
    }

    snapshotDb = new DatabaseSync(rawSnapshot);
    assertDatabaseHealthy(snapshotDb);
    const sourceSummary = databaseSummary(snapshotDb);
    const schemaBefore = schemaInfo(snapshotDb);
    const excludedRowsRemoved = applyExcludedTablePolicy(snapshotDb);
    vacuumAndClose(snapshotDb);
    snapshotDb = null;

    // Read the compact, sanitized snapshot only after VACUUM closed. Then
    // delete the plaintext temp file before constructing any archive payload.
    const snapshotAfter = (() => {
      const check = new DatabaseSync(rawSnapshot, { readOnly: true });
      try {
        assertDatabaseHealthy(check);
        for (const name of EXCLUDED_TABLE_ROWS) {
          if (!databaseTableNames(check).includes(name)) continue;
          const count = check.prepare(`SELECT COUNT(*) AS c FROM ${quoteIdent(name)}`).get().c;
          if (count !== 0) {
            throw new IsolatedRestoreError(E.EXCLUDED_TABLE_NOT_EMPTY, `excluded table ${name} still has ${count} row(s) in the snapshot`);
          }
        }
        return { summary: databaseSummary(check), schema: schemaInfo(check) };
      } finally { check.close(); }
    })();
    if (excludedRowsRemoved !== sourceSummary.rowCount - snapshotAfter.summary.rowCount) {
      throw new IsolatedRestoreError(E.DB_INTEGRITY_MISMATCH, 'excluded-row accounting does not match the source/snapshot summaries');
    }
    if (canonicalJson(schemaBefore) !== canonicalJson(snapshotAfter.schema)) {
      throw new IsolatedRestoreError(E.SCHEMA_MISMATCH, 'schema_migrations changed while sanitizing the snapshot');
    }
    const dbBytes = readFileSync(rawSnapshot);
    rmSync(rawSnapshot, { force: true });
    const dbSha256 = sha256Hex(dbBytes);
    const snapshotSummary = snapshotAfter.summary;

    const profile = buildProfileFileEntries(source.dataDir);
    const sourceTableMap = tableMap(sourceSummary);
    const snapshotTableMap = tableMap(snapshotSummary);
    const excludedTables = EXCLUDED_TABLE_ROWS.map((name) => {
      const before = sourceTableMap.get(name);
      const after = snapshotTableMap.get(name);
      if (!before) return { name, existed: false, rowsRemoved: 0, bytesRemoved: 0 };
      return {
        name,
        existed: true,
        rowsRemoved: before.rows - (after?.rows ?? 0),
        bytesRemoved: before.bytes - (after?.bytes ?? 0),
      };
    });
    const intentionalExcludedRows = excludedTables.reduce((sum, table) => sum + table.rowsRemoved, 0);
    const intentionalExcludedBytes = excludedTables.reduce((sum, table) => sum + table.bytesRemoved, 0);
    if (intentionalExcludedRows !== sourceSummary.rowCount - snapshotSummary.rowCount
      || intentionalExcludedBytes !== sourceSummary.byteCount - snapshotSummary.byteCount) {
      throw new IsolatedRestoreError(E.DB_INTEGRITY_MISMATCH, 'excluded-row byte/row totals do not reconcile');
    }

    const targetName = basename(source.dbPath);
    if (!isSafeTargetName(targetName)) {
      throw new IsolatedRestoreError(E.SOURCE_INVALID, 'the source database file name is not a safe restore target name');
    }
    const dbMode = source.dbStat?.mode & 0o777 || 0o600;
    const dbMtimeMs = Math.max(0, Math.floor((source.dbStat?.mtimeMs ?? 0)));

    const meta = {
      format: ISOLATED_RESTORE_META_FORMAT,
      version: 1,
      createdAt: createdAt.toISOString(),
      db: {
        archivePath: ISOLATED_RESTORE_ARCHIVED_DB_PATH,
        targetName,
        sha256: dbSha256,
        bytes: dbBytes.length,
        mode: dbMode,
        mtimeMs: dbMtimeMs,
        schema: schemaBefore,
        snapshot: snapshotSummary,
        excludedTables,
      },
      source: {
        tableCount: sourceSummary.tableCount,
        rowCount: sourceSummary.rowCount,
        byteCount: sourceSummary.byteCount,
        tables: sourceSummary.tables.map(({ name, rows, bytes }) => ({ name, rows, bytes })),
      },
      profile: {
        files: profile.files.map((file) => ({
          path: file.path, size: file.bytes.length, sha256: sha256Hex(file.bytes), mode: file.mode, mtimeMs: file.mtimeMs,
        })),
        excluded: profile.excluded,
        skipped: profile.skipped,
      },
    };
    const normalizedSecurity = normalizeSecurityMetadata(security);
    // Compute the manifest exclusions exactly as createEncryptedBackup will.
    const classification = applySecretExclusions(
      [...profile.files.map((file) => ({ path: file.path, bytes: file.bytes, mode: file.mode })),
        ...profile.excluded.map((entry) => ({ path: entry.path, bytes: Buffer.alloc(0), mode: 0 }))],
    );
    const excludedFromBuild = classification.excluded.map(({ path, reason, rule }) => ({
      path, reason, ...(rule === undefined ? {} : { rule }),
    }));
    if (canonicalJson(excludedFromBuild) !== canonicalJson(meta.profile.excluded)) {
      throw new IsolatedRestoreError(E.ARCHIVE_META_MISMATCH, 'profile exclusion report changed between collection and encryption');
    }

    const metaBytes = Buffer.from(JSON.stringify(meta), 'utf8');
    const fileEntries = [
      { path: ISOLATED_RESTORE_ARCHIVED_DB_PATH, bytes: dbBytes, mode: dbMode, mtimeMs: dbMtimeMs },
      { path: ISOLATED_RESTORE_META_PATH, bytes: metaBytes, mode: 0o600, mtimeMs: createdAt.getTime() },
      ...profile.files,
      ...profile.excluded.map((entry) => ({ path: entry.path, bytes: Buffer.alloc(0), mode: 0 })),
    ];
    const encrypted = createEncryptedBackup({
      files: fileEntries,
      passphrase,
      now: createdAt,
      security: normalizedSecurity,
      schema: { version: schemaBefore.version, migrations: schemaBefore.migrations },
      backupId: `full_${createdAt.getTime()}_${randomUUID()}`,
      maxBytes,
    });
    const archivePath = join(outReal, `${encrypted.id}.shallenc`);
    try {
      writeFileSync(archivePath, encrypted.archive, { flag: 'wx', mode: 0o600 });
      chmodSync(archivePath, 0o600);
    } catch (error) {
      if (error?.code === 'EEXIST') {
        throw new IsolatedRestoreError(E.INVALID_INPUT, 'archive output already exists; refusing to overwrite');
      }
      throw error;
    }
    // Verify the bytes just written. If verification fails, remove only this
    // archive; the caller's directory and live dataDir are untouched.
    let verified;
    try {
      verified = verifyArchiveInternal({ archivePath, passphrase, scanCredentials: false });
    } catch (error) {
      try { rmSync(archivePath, { force: true }); } catch { /* best effort */ }
      throw error;
    }
    return {
      ok: true,
      archivePath,
      archiveSha256: verified.archiveSha256,
      backupId: verified.backupId,
      createdAt: verified.createdAt,
      bytes: verified.bytes,
      manifest: verified.manifest,
      meta,
      summary: verified.summary,
      security: verified.security,
      schema: verified.schema,
      excludedTables,
      intentionalExclusions: {
        rows: intentionalExcludedRows,
        bytes: intentionalExcludedBytes,
      },
    };
  } finally {
    try { snapshotDb?.close(); } catch { /* already closed */ }
    try { sourceDb?.close(); } catch { /* already closed */ }
    try { rmSync(tempRoot, { recursive: true, force: true }); } catch { /* best effort */ }
  }
}

// ---------------------------------------------------------------------------
// Archive verification
// ---------------------------------------------------------------------------

function readArchiveMetadata(archivePath) {
  let stat;
  try { stat = lstatSync(archivePath); } catch {
    throw new IsolatedRestoreError(E.INVALID_INPUT, 'archivePath must point to an existing encrypted full-database archive');
  }
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new IsolatedRestoreError(E.INVALID_INPUT, 'archivePath must be a regular file');
  }
  return readFileSync(archivePath);
}

function parseMetaFile(entry) {
  let meta;
  try { meta = JSON.parse(entry.bytes.toString('utf8')); } catch {
    throw new IsolatedRestoreError(E.ARCHIVE_META_MISMATCH, 'encrypted archive meta manifest is not valid JSON');
  }
  if (!isPlainObject(meta) || meta.format !== ISOLATED_RESTORE_META_FORMAT || meta.version !== 1) {
    throw new IsolatedRestoreError(E.ARCHIVE_NOT_FULL_DATABASE, 'archive is not from the isolated full-database restore service');
  }
  if (!isPlainObject(meta.db) || meta.db.archivePath !== ISOLATED_RESTORE_ARCHIVED_DB_PATH
    || !isPlainObject(meta.profile) || !Array.isArray(meta.profile.files)
    || !isPlainObject(meta.source) || !Array.isArray(meta.db.excludedTables)
    || !isPlainObject(meta.db.snapshot) || !Array.isArray(meta.db.snapshot.tables)) {
    throw new IsolatedRestoreError(E.ARCHIVE_META_MISMATCH, 'encrypted archive meta manifest has an invalid shape');
  }
  return meta;
}

/**
 * Read every account-security ledger present in an open DB (usually the
 * archived snapshot or the restored target). Rows are read from the actual
 * tables; a damaged ledger is reported as ok:false rather than trusted.
 */
function readAccountSecurityFromOpenDb(db) {
  if (!hasAccountSecurityLedgerSchema(db)) return { schemaPresent: false, accounts: [] };
  const accountIds = listAccountSecurityAccountIds(db);
  const accounts = accountIds.map((accountId) => {
    const read = readAccountSecurityLedger(db, accountId);
    if (!read.ok) return { accountId, ok: false, problems: read.problems, ledger: null };
    return { accountId, ok: true, problems: [], ledger: read.ledger };
  });
  return { schemaPresent: true, accounts };
}

/**
 * Read the live source ledger through a read-only immutable connection. When
 * the source DB is unavailable the caller decides whether that is fatal: an
 * archive carrying account evidence cannot be verified without it.
 */
function readAccountSecurityFromDbFile(dbPath) {
  let db = null;
  try {
    db = new DatabaseSync(`${pathToFileURL(dbPath).href}?immutable=1`, { readOnly: true });
    return { available: true, ...readAccountSecurityFromOpenDb(db) };
  } catch {
    return { available: false, schemaPresent: false, accounts: [] };
  } finally {
    try { db?.close(); } catch { /* already closed */ }
  }
}

function inspectArchiveDatabase(dbBytes, meta, { scanCredentials = true } = {}) {
  const dbDir = mkdtempSync(join(tmpdir(), 'shall-r02-c4-verify-'));
  chmodSync(dbDir, 0o700);
  const dbFile = join(dbDir, 'archived.sqlite');
  try {
    writeFileSync(dbFile, dbBytes, { flag: 'wx', mode: 0o600 });
    let db = null;
    try {
      db = new DatabaseSync(dbFile, { readOnly: true });
      assertDatabaseHealthy(db);
      const schema = schemaInfo(db);
      if (canonicalJson(schema) !== canonicalJson(meta.db.schema)) {
        throw new IsolatedRestoreError(E.SCHEMA_MISMATCH, 'archived DB schema_migrations does not match the encrypted meta manifest');
      }
      const names = new Set(databaseTableNames(db));
      for (const expected of EXCLUDED_TABLE_ROWS) {
        const entry = meta.db.excludedTables.find((item) => item.name === expected);
        if (!entry) {
          throw new IsolatedRestoreError(E.ARCHIVE_META_MISMATCH, `archive meta manifest has no exclusion record for ${expected}`);
        }
        if (names.has(expected)) {
          const count = db.prepare(`SELECT COUNT(*) AS c FROM ${quoteIdent(expected)}`).get().c;
          if (count !== 0) {
            throw new IsolatedRestoreError(E.EXCLUDED_TABLE_NOT_EMPTY, `archived DB still contains ${count} row(s) in excluded table ${expected}`);
          }
        }
      }
      const summary = databaseSummary(db);
      if (canonicalJson(summary) !== canonicalJson(meta.db.snapshot)) {
        throw new IsolatedRestoreError(E.DB_INTEGRITY_MISMATCH, 'archived DB row summary does not match the encrypted meta manifest');
      }
      const credentialScan = scanCredentials ? scanRestoreCredentialValues(db) : null;
      return { schema, summary, accountSecurity: readAccountSecurityFromOpenDb(db), credentialScan };
    } finally {
      try { db?.close(); } catch { /* already closed */ }
    }
  } finally {
    try { rmSync(dbDir, { recursive: true, force: true }); } catch { /* best effort */ }
  }
}

function verifyArchiveInternal({ archivePath, passphrase, scanCredentials = true }) {
  assertBackupKey(passphrase);
  const archive = readArchiveMetadata(archivePath);
  let decrypted;
  try {
    decrypted = decryptEncryptedBackup(archive, passphrase);
  } catch (error) {
    // Preserve shall-backup's typed ERR_BACKUP_AUTH_FAILED etc. A wrong key and
    // tampering are intentionally indistinguishable.
    throw error;
  }
  const metaEntry = decrypted.files.find((file) => file.path === ISOLATED_RESTORE_META_PATH);
  const dbEntry = decrypted.files.find((file) => file.path === ISOLATED_RESTORE_ARCHIVED_DB_PATH);
  if (!metaEntry || !dbEntry) {
    throw new IsolatedRestoreError(E.ARCHIVE_NOT_FULL_DATABASE, 'archive is missing the opaque DB or service meta entry');
  }
  const meta = parseMetaFile(metaEntry);
  if (!isSafeTargetName(meta.db.targetName)) {
    throw new IsolatedRestoreError(E.ARCHIVE_META_MISMATCH, 'archive DB target name is unsafe');
  }
  if (meta.db.sha256 !== sha256Hex(dbEntry.bytes) || meta.db.bytes !== dbEntry.bytes.length) {
    throw new IsolatedRestoreError(E.ARCHIVE_META_MISMATCH, 'archive DB bytes do not match the encrypted meta manifest');
  }
  const manifestSchema = decrypted.schema ?? decrypted.manifest?.schema ?? null;
  if (!manifestSchema || canonicalJson(manifestSchema) !== canonicalJson(meta.db.schema)) {
    throw new IsolatedRestoreError(E.ARCHIVE_META_MISMATCH, 'encrypted envelope schema metadata does not match the archive meta manifest');
  }
  const manifestExcluded = decrypted.excluded ?? decrypted.manifest?.excluded ?? [];
  if (canonicalJson(manifestExcluded) !== canonicalJson(meta.profile.excluded)) {
    throw new IsolatedRestoreError(E.ARCHIVE_META_MISMATCH, 'encrypted envelope exclusion report does not match the archive meta manifest');
  }
  if (decrypted.accountId !== null && decrypted.accountId !== undefined) {
    throw new IsolatedRestoreError(E.ARCHIVE_META_MISMATCH, 'isolated full-database archives must not be account-bound');
  }
  if (manifestSchema.version !== meta.db.schema.version) {
    throw new IsolatedRestoreError(E.SCHEMA_MISMATCH, 'archive schema version mismatch');
  }

  const profileEntries = decrypted.files.filter((file) => file.path !== ISOLATED_RESTORE_META_PATH
    && file.path !== ISOLATED_RESTORE_ARCHIVED_DB_PATH);
  const profileByPath = new Map(profileEntries.map((file) => [file.path, file]));
  if (profileEntries.length !== meta.profile.files.length) {
    throw new IsolatedRestoreError(E.ARCHIVE_META_MISMATCH, 'archive profile file count does not match the encrypted meta manifest');
  }
  for (const file of decrypted.files) {
    if (file.path === ISOLATED_RESTORE_META_PATH || file.path === ISOLATED_RESTORE_ARCHIVED_DB_PATH) continue;
    if (isReservedRestorePath(file.path)) {
      throw new IsolatedRestoreError(E.ARCHIVE_RESERVED_PATH, `archive contains a reserved restore path: ${file.path}`);
    }
    if (isDefaultSecretPath(file.path)) {
      throw new IsolatedRestoreError(E.ARCHIVE_CONTAINS_SECRET_PATH, `archive contains a path that the default secret denylist forbids: ${file.path}`);
    }
    if (file.path === meta.db.targetName) {
      throw new IsolatedRestoreError(E.ARCHIVE_RESERVED_PATH, `profile file collides with the DB target name: ${file.path}`);
    }
  }
  for (const expected of meta.profile.files) {
    const actual = profileByPath.get(expected.path);
    if (!actual || actual.sha256 !== expected.sha256 || actual.size !== expected.size || actual.mode !== expected.mode) {
      throw new IsolatedRestoreError(E.ARCHIVE_META_MISMATCH, `profile file entry does not match the meta manifest: ${expected.path}`);
    }
  }
  // Every profile entry in the manifest must be a profile path in the payload.
  for (const file of profileEntries) {
    if (!meta.profile.files.some((expected) => expected.path === file.path)) {
      throw new IsolatedRestoreError(E.ARCHIVE_META_MISMATCH, `unexpected profile file in archive: ${file.path}`);
    }
  }

  const dbInspect = inspectArchiveDatabase(dbEntry.bytes, meta, { scanCredentials });
  const archiveSha256 = sha256Hex(archive);
  const excludedRowCount = meta.db.excludedTables.reduce((sum, table) => sum + table.rowsRemoved, 0);
  const excludedByteCount = meta.db.excludedTables.reduce((sum, table) => sum + table.bytesRemoved, 0);
  return {
    archive,
    archiveSha256,
    backupId: decrypted.backupId,
    createdAt: decrypted.createdAt,
    bytes: archive.length,
    decrypted,
    manifest: decrypted.manifest,
    security: decrypted.security,
    schema: decrypted.schema ?? decrypted.manifest?.schema,
    meta,
    accountSecurity: dbInspect.accountSecurity,
    credentialScan: dbInspect.credentialScan,
    dbBytes: dbEntry.bytes,
    profileFiles: profileEntries,
    summary: {
      db: {
        bytes: dbEntry.bytes.length,
        sha256: meta.db.sha256,
        schemaVersion: dbInspect.schema.version,
        tableCount: dbInspect.summary.tableCount,
        rowCount: dbInspect.summary.rowCount,
        byteCount: dbInspect.summary.byteCount,
      },
      profileFileCount: meta.profile.files.length,
      profileFileBytes: meta.profile.files.reduce((sum, file) => sum + file.size, 0),
      excludedFileCount: (decrypted.excluded ?? decrypted.manifest?.excluded ?? []).length,
      excludedTableRowCount: excludedRowCount,
      excludedTableByteCount: excludedByteCount,
      excludedTableNames: EXCLUDED_TABLE_ROWS.slice(),
      securityEpochs: decrypted.security?.epochs ?? null,
    },
  };
}

/** Authenticated decrypt + complete archive/DB verification without restoring. */
export function verifyFullDatabaseBackup({ archivePath, passphrase } = {}) {
  const internal = verifyArchiveInternal({ archivePath, passphrase });
  return {
    ok: true,
    archiveSha256: internal.archiveSha256,
    backupId: internal.backupId,
    createdAt: internal.createdAt,
    bytes: internal.bytes,
    manifest: internal.manifest,
    meta: internal.meta,
    security: internal.security,
    schema: internal.schema,
    summary: internal.summary,
    credentialScan: internal.credentialScan,
  };
}

// ---------------------------------------------------------------------------
// Restore + receipts + measured comparison
// ---------------------------------------------------------------------------

function compareSummaryToRestored(baseline, restored, { allowAddedTables }) {
  const before = tableMap(baseline);
  const after = tableMap(restored);
  const missing = [];
  const digestMismatch = [];
  const countMismatch = [];
  for (const [name, expected] of before) {
    const actual = after.get(name);
    if (!actual) { missing.push(name); continue; }
    if (actual.rows !== expected.rows) countMismatch.push({ name, expected: expected.rows, actual: actual.rows });
    if (actual.sha256 !== expected.sha256) digestMismatch.push({ name, expectedRows: expected.rows, actualRows: actual.rows });
  }
  const added = restored.tables.filter((table) => !before.has(table.name)).map((table) => table.name);
  const problems = [];
  if (missing.length) problems.push('missing-table');
  if (countMismatch.length) problems.push('row-count-mismatch');
  if (digestMismatch.length) problems.push('row-digest-mismatch');
  if (!allowAddedTables && added.length) problems.push('unexpected-table');
  return { ok: problems.length === 0, problems, missing, countMismatch, digestMismatch, added };
}

function assertRestoredProfileFiles(targetDir, expectedFiles) {
  for (const expected of expectedFiles) {
    const absolute = join(targetDir, ...expected.path.split('/'));
    let stat;
    try { stat = lstatSync(absolute); } catch {
      throw new IsolatedRestoreError(E.PROFILE_MISMATCH, `restored profile file is missing: ${expected.path}`);
    }
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw new IsolatedRestoreError(E.PROFILE_MISMATCH, `restored profile path is not a regular file: ${expected.path}`);
    }
    if ((stat.mode & 0o777) !== (expected.mode & 0o777)) {
      throw new IsolatedRestoreError(E.PROFILE_MISMATCH, `restored profile file mode does not match: ${expected.path}`, {
        expected: expected.mode, actual: stat.mode & 0o777,
      });
    }
    if (stat.size !== expected.size) {
      throw new IsolatedRestoreError(E.PROFILE_MISMATCH, `restored profile file size does not match: ${expected.path}`);
    }
    if (sha256Hex(readFileSync(absolute)) !== expected.sha256) {
      throw new IsolatedRestoreError(E.PROFILE_MISMATCH, `restored profile file digest does not match: ${expected.path}`);
    }
  }
}

function writeProfileFiles(targetDir, expectedFiles, decryptedFiles) {
  const bytesByPath = new Map(decryptedFiles.map((file) => [file.path, file]));
  for (const expected of expectedFiles) {
    const file = bytesByPath.get(expected.path);
    if (!file) throw new IsolatedRestoreError(E.ARCHIVE_META_MISMATCH, `restored profile bytes missing from archive: ${expected.path}`);
    const absolute = join(targetDir, ...expected.path.split('/'));
    const parent = dirname(absolute);
    mkdirSync(parent, { recursive: true, mode: 0o700 });
    chmodSync(parent, 0o700);
    writeFileSync(absolute, file.bytes, { flag: 'wx', mode: 0o600 });
    chmodSync(absolute, expected.mode & 0o777);
    if (expected.mtimeMs > 0) {
      const stamp = new Date(expected.mtimeMs);
      utimesSync(absolute, stamp, stamp);
    }
  }
}

function writeReceiptChain(targetDir, receipts, reportBytes) {
  const auditDir = join(targetDir, AUDIT_DIR);
  mkdirSync(auditDir, { mode: 0o700 });
  chmodSync(auditDir, 0o700);
  const reportPath = join(auditDir, 'recovery-report.json');
  writeFileSync(reportPath, reportBytes, { flag: 'wx', mode: 0o600 });
  chmodSync(reportPath, 0o600);
  const receiptsPath = join(auditDir, 'receipts.jsonl');
  const lines = receipts.map((receipt) => JSON.stringify(receipt)).join('\n') + '\n';
  writeFileSync(receiptsPath, lines, { flag: 'wx', mode: 0o600 });
  chmodSync(receiptsPath, 0o600);
}

/**
 * Verify the restore receipt hash chain and the referenced recovery report.
 * The chain starts at previousHash:null / chainEpoch:1 and every next receipt
 * carries the previous receiptHash; receiptHash covers canonical JSON of the
 * whole receipt without its receiptHash field.
 */
export function verifyRestoreAuditChain({ targetDir } = {}) {
  requireString(targetDir, 'targetDir');
  const root = resolve(targetDir);
  const receiptsPath = join(root, ...ISOLATED_RESTORE_RECEIPTS_PATH.split('/'));
  let text;
  try { text = readFileSync(receiptsPath, 'utf8'); } catch {
    throw new IsolatedRestoreError(E.AUDIT_TAMPERED, 'restore audit receipts are missing or unreadable');
  }
  const lines = text.split('\n').filter((line) => line.trim().length > 0);
  if (lines.length === 0) throw new IsolatedRestoreError(E.AUDIT_TAMPERED, 'restore audit receipts are empty');
  const receipts = [];
  let previousHash = null;
  for (let index = 0; index < lines.length; index += 1) {
    let receipt;
    try { receipt = JSON.parse(lines[index]); } catch {
      throw new IsolatedRestoreError(E.AUDIT_TAMPERED, `restore audit receipt ${index + 1} is not valid JSON`);
    }
    if (!isPlainObject(receipt) || receipt.schema !== ISOLATED_RESTORE_RECEIPT_SCHEMA) {
      throw new IsolatedRestoreError(E.AUDIT_TAMPERED, `restore audit receipt ${index + 1} has an invalid schema`);
    }
    if (receipt.chainEpoch !== index + 1 || receipt.previousHash !== previousHash) {
      throw new IsolatedRestoreError(E.AUDIT_TAMPERED, `restore audit receipt ${index + 1} does not link to the previous epoch`);
    }
    const recomputed = hashReceipt(receipt);
    if (typeof receipt.receiptHash !== 'string' || receipt.receiptHash !== recomputed) {
      throw new IsolatedRestoreError(E.AUDIT_TAMPERED, `restore audit receipt ${index + 1} hash does not match its content`);
    }
    const artifact = receipt.artifacts?.recoveryReport;
    if (artifact) {
      const artifactPath = join(root, ...String(artifact.path).split('/'));
      if (!isSameOrInside(root, artifactPath)) {
        throw new IsolatedRestoreError(E.AUDIT_TAMPERED, `restore audit receipt ${index + 1} references an artifact outside the target`);
      }
      let bytes;
      try { bytes = readFileSync(artifactPath); } catch {
        throw new IsolatedRestoreError(E.AUDIT_TAMPERED, `restore audit report is missing: ${artifact.path}`);
      }
      if (bytes.length !== artifact.bytes || sha256Hex(bytes) !== artifact.sha256) {
        throw new IsolatedRestoreError(E.AUDIT_TAMPERED, 'restore audit report hash does not match the receipt');
      }
    }
    receipts.push({ kind: receipt.kind, chainEpoch: receipt.chainEpoch, receiptHash: receipt.receiptHash });
    previousHash = recomputed;
  }
  return {
    ok: true,
    count: receipts.length,
    tipEpoch: receipts.length,
    tipHash: previousHash,
    receipts,
  };
}

/**
 * Verify the ADDITIVE keyed authenticity claim over the restore evidence.
 *
 * The HMAC-SHA256 tag lives on the final receipt and is keyed by an
 * HKDF-SHA256 subkey derived from the SAME backup passphrase that decrypts the
 * archive. It covers the whole unsigned tip receipt, the previous receipt hash,
 * the archive sha256/backupId, the exact recovery-report SHA-256 (hence every
 * report fact: dataLoss, runtime manifest, account evidence) and the
 * runtime-manifest/account-evidence digests.
 *
 * Statuses (never a false pass):
 *   - `keyed-verified`  : tag matched with the supplied passphrase (`ok:true`).
 *   - `key-required`    : keyed evidence exists but no passphrase was supplied
 *                         (`ok:false`, `authenticated:false`).
 *   - `legacy-unkeyed`  : historical evidence with no keyed claim at all; only
 *                         the old SHA-256 consistency check applies
 *                         (`ok:false`, `authenticated:false`, `keyed:false`).
 * A supplied passphrase that does not match the tag throws
 * ERR_RESTORE_AUTHENTICITY_FAILED; malformed/detached keyed claims throw
 * ERR_RESTORE_AUTHENTICITY_TAMPERED. The passphrase and derived key are never
 * stored or returned, and comparison uses timingSafeEqual.
 */
export function verifyRestoreEvidenceAuthenticity({ targetDir, passphrase } = {}) {
  requireString(targetDir, 'targetDir');
  const root = resolve(targetDir);
  const chain = verifyRestoreAuditChain({ targetDir: root });
  const { receipts, report, reportBytes, reportSha256 } = readRestoreEvidenceArtifacts(root);
  if (receipts.length !== chain.count) {
    throw new IsolatedRestoreError(E.AUDIT_TAMPERED, 'restore audit receipt chain changed while reading it');
  }
  const keyedIndexes = [];
  for (let index = 0; index < receipts.length; index += 1) {
    if (Object.prototype.hasOwnProperty.call(receipts[index], 'authenticity')) keyedIndexes.push(index);
  }
  const shared = {
    receiptTipHash: chain.tipHash,
    receiptEpoch: null,
    reportSha256,
    scheme: null,
    kdf: null,
    info: null,
    salt: null,
    tag: null,
  };
  if (keyedIndexes.length === 0) {
    return {
      ok: false,
      keyed: false,
      authenticated: false,
      status: 'legacy-unkeyed',
      ...shared,
      note: 'legacy unkeyed restore evidence: SHA-256 consistency only; no keyed authenticity claim is present',
    };
  }
  const tipIndex = receipts.length - 1;
  if (keyedIndexes.length !== 1 || keyedIndexes[0] !== tipIndex) {
    throw new IsolatedRestoreError(E.AUTHENTICITY_TAMPERED, 'keyed authenticity must be present exactly once on the receipt-chain tip');
  }
  const tip = receipts[tipIndex];
  const authenticity = tip.authenticity;
  assertRestoreEvidenceAuthenticityDescriptor(authenticity);
  const artifact = tip.artifacts?.recoveryReport;
  if (!isPlainObject(artifact)
    || artifact.sha256 !== reportSha256
    || artifact.bytes !== reportBytes.length) {
    throw new IsolatedRestoreError(E.AUTHENTICITY_TAMPERED, 'keyed authenticity claim is not bound to the recovery-report artifact');
  }
  const declaredManifestDigest = tip.runtime?.manifestSealDigest ?? null;
  const reportManifestDigest = report?.runtimeManifest?.seal?.digest ?? null;
  if (declaredManifestDigest !== reportManifestDigest) {
    throw new IsolatedRestoreError(E.AUTHENTICITY_TAMPERED, 'keyed authenticity claim manifest digest mirror does not match the recovery report');
  }
  const declared = {
    keyed: true,
    scheme: authenticity.algorithm,
    kdf: authenticity.kdf,
    info: authenticity.info,
    salt: authenticity.salt,
    tag: authenticity.tag,
    receiptEpoch: tip.chainEpoch,
    receiptTipHash: chain.tipHash,
    reportSha256,
  };
  if (passphrase === undefined || passphrase === null) {
    return {
      ok: false,
      authenticated: false,
      status: 'key-required',
      ...declared,
      note: 'keyed restore evidence: supply the backup passphrase to verify the HMAC authenticity tag',
    };
  }
  const expectedTagHex = computeRestoreEvidenceAuthenticityTag({
    passphrase,
    saltHex: authenticity.salt,
    receipt: tip,
    report,
    reportSha256,
  });
  const suppliedTag = Buffer.from(authenticity.tag, 'hex');
  const expectedTag = Buffer.from(expectedTagHex, 'hex');
  if (suppliedTag.length !== expectedTag.length || !timingSafeEqual(suppliedTag, expectedTag)) {
    throw new IsolatedRestoreError(
      E.AUTHENTICITY_FAILED,
      'keyed restore evidence authenticity tag did not verify (wrong passphrase or tampered evidence)',
    );
  }
  return {
    ok: true,
    authenticated: true,
    status: 'keyed-verified',
    ...declared,
  };
}

/**
 * Run keyed authenticity from an authoritative verifier. When the caller
 * supplied a passphrase, a legacy (no keyed claim) result is refused too: the
 * caller asked for keyed verification and this evidence cannot provide it.
 * Without a passphrase, the structured unverified result is returned so the
 * caller can see the explicit `key-required` / `legacy-unkeyed` status; the
 * raw verifiers below then return `ok:false` (never an accepting result).
 */
function verifyRestoreEvidenceAuthenticityForVerifier(root, passphrase) {
  const authenticity = verifyRestoreEvidenceAuthenticity({ targetDir: root, passphrase });
  if (passphrase !== undefined && passphrase !== null && authenticity.authenticated !== true) {
    if (authenticity.keyed !== true) {
      throw new IsolatedRestoreError(
        E.AUTHENTICITY_UNKEYED,
        'restore evidence is legacy unkeyed SHA-256 consistency-only; keyed authenticity cannot be verified with a passphrase',
      );
    }
    throw new IsolatedRestoreError(
      E.AUTHENTICITY_FAILED,
      'keyed restore evidence could not be authenticated with the supplied passphrase',
    );
  }
  return authenticity;
}

/**
 * Verify the sealed restored-runtime manifest embedded in the recovery report.
 *
 * 1. verifyRestoreAuditChain binds the report bytes into the receipt hash chain;
 * 2. the manifest SHA-256 seal is recomputed over canonical JSON without `seal`;
 * 3. every restored-state fact is re-derived from the actual target DB and
 *    profile files (schema version/migration head, every table's
 *    count/bytes/digest, profile hashes/modes) and the sealed runtime
 *    collections are recomputed from the actual restored runtime tables.
 *
 * Any difference throws ERR_RESTORE_RUNTIME_MANIFEST_TAMPERED. The seal itself
 * is an evidence consistency check, not a signature or secret-key
 * authentication. When a backup passphrase is supplied, the additive keyed
 * authenticity claim is also verified (ERR_RESTORE_AUTHENTICITY_FAILED on a
 * wrong key/tamper, ERR_RESTORE_AUTHENTICITY_UNKEYED for legacy evidence).
 * `ok` is true ONLY when that keyed claim verified with the supplied backup
 * passphrase (`authenticated === true`). Without a passphrase the structural
 * consistency checks still run and `consistencyOk:true` is returned, but
 * `authenticity.status` explicitly reports `key-required` (keyed evidence) or
 * `legacy-unkeyed` (no keyed claim) and `ok` is false: unauthenticated
 * metadata is never an accepting result (W686-F2-F1).
 */
export function verifyRestoreRuntimeManifest({ targetDir, passphrase } = {}) {
  requireString(targetDir, 'targetDir');
  const root = resolve(targetDir);
  verifyRestoreAuditChain({ targetDir: root });
  const reportPath = join(root, ...ISOLATED_RESTORE_REPORT_PATH.split('/'));
  let report;
  try {
    report = JSON.parse(readFileSync(reportPath, 'utf8'));
  } catch {
    throw new IsolatedRestoreError(E.RUNTIME_MANIFEST_TAMPERED, 'restore recovery report is missing or unreadable');
  }
  const manifest = report?.runtimeManifest;
  const tampered = (message) => {
    throw new IsolatedRestoreError(E.RUNTIME_MANIFEST_TAMPERED, message);
  };
  if (!isPlainObject(manifest)) tampered('restore recovery report carries no sealed runtime manifest');
  if (manifest.schema !== ISOLATED_RESTORE_RUNTIME_MANIFEST_SCHEMA || manifest.version !== 1) {
    tampered('sealed runtime manifest has an unexpected schema/version');
  }
  const seal = manifest.seal;
  if (!isPlainObject(seal) || seal.algorithm !== 'sha256' || seal.canonicalization !== 'canonicalJson'
    || typeof seal.digest !== 'string' || !/^[0-9a-f]{64}$/.test(seal.digest)) {
    tampered('sealed runtime manifest seal has an unexpected shape');
  }
  const { seal: ignoredSeal, ...unsigned } = manifest;
  void ignoredSeal;
  if (sha256Hex(canonicalJson(unsigned)) !== seal.digest) {
    tampered('sealed runtime manifest digest does not match its canonical content');
  }
  const restoredState = manifest.restoredState;
  if (!isPlainObject(restoredState) || typeof restoredState.databaseFile !== 'string'
    || !Array.isArray(restoredState.tables) || !Array.isArray(restoredState.profileFiles)) {
    tampered('sealed runtime manifest restoredState is missing or invalid');
  }
  const dbPath = join(root, ...restoredState.databaseFile.split('/'));
  if (!isSameOrInside(root, dbPath)) tampered('sealed runtime manifest databaseFile points outside the target');
  let db = null;
  let actualSchema;
  let actualSummary;
  let actualRuntimeCollections;
  let actualDurableJobs;
  let actualOutbox;
  let actualBlockingControls;
  let actualGoalApprovalReconciliation;
  let actualActiveInvariantViolations;
  let actualCredentialScan;
  try {
    db = new DatabaseSync(`${pathToFileURL(dbPath).href}?immutable=1`, { readOnly: true });
    actualSchema = schemaInfo(db);
    actualSummary = databaseSummary(db);
    actualRuntimeCollections = sealRestoredRuntimeCollections(db, {
      backupSecurity: report.securitySnapshot?.backup ?? {},
      currentSecurity: report.securitySnapshot?.current ?? {},
    });
    actualDurableJobs = sealRestoredDurableJobCollections(db);
    actualOutbox = readRestoredOutboxFacts(db);
    actualBlockingControls = readRestoredBlockingControlFacts(db);
    actualGoalApprovalReconciliation = readRestoredGoalApprovalReconciliation(db);
    actualCredentialScan = scanRestoreCredentialValues(db);
    actualActiveInvariantViolations = [];
    {
      const existing = new Set(databaseTableNames(db));
      for (const rule of HARDENING_RULES) {
        if (!existing.has(rule.table)) continue;
        const remaining = Number(db.prepare(rule.invariant).get().c ?? 0);
        if (remaining > 0) actualActiveInvariantViolations.push({ table: rule.table, count: remaining });
      }
    }
  } catch (error) {
    if (error instanceof IsolatedRestoreError) throw error;
    tampered(`sealed runtime manifest could not re-read the restored DB: ${error.message}`);
  } finally {
    try { db?.close(); } catch { /* already closed */ }
  }
  const head = actualSchema.migrations.length > 0
    ? actualSchema.migrations[actualSchema.migrations.length - 1]
    : null;
  if (restoredState.schemaVersion !== actualSchema.version
    || restoredState.migrationHead !== head
    || restoredState.migrationCount !== actualSchema.migrations.length
    || restoredState.migrationsSha256 !== sha256Hex(canonicalJson(actualSchema.migrations))) {
    tampered('sealed runtime manifest schema version/migration head does not match the restored DB');
  }
  if (restoredState.tableCount !== actualSummary.tableCount
    || restoredState.rowCount !== actualSummary.rowCount
    || restoredState.byteCount !== actualSummary.byteCount
    || restoredState.tablesDigest !== actualSummary.digest
    || canonicalJson(restoredState.tables) !== canonicalJson(actualSummary.tables)) {
    tampered('sealed runtime manifest table list/counts/digests do not match the restored DB');
  }
  const declaredCredentialScan = restoredState.credentialScan;
  if (!isPlainObject(declaredCredentialScan)
    || declaredCredentialScan.schema !== ISOLATED_RESTORE_CREDENTIAL_VALUE_SCAN_SCHEMA
    || declaredCredentialScan.ok !== true
    || declaredCredentialScan.complete !== true
    || declaredCredentialScan.findingCount !== 0
    || !isPlainObject(declaredCredentialScan.scanned)
    || typeof declaredCredentialScan.heuristic !== 'string') {
    tampered('sealed runtime manifest does not declare a completed zero-finding credential value scan');
  }
  if (!actualCredentialScan || actualCredentialScan.ok !== true || actualCredentialScan.findingCount !== 0
    || canonicalJson(declaredCredentialScan.scanned) !== canonicalJson(actualCredentialScan.scanned)) {
    tampered('sealed runtime manifest credential value scan no longer matches the restored DB');
  }
  if (sha256Hex(canonicalJson(restoredState.profileFiles)) !== restoredState.profileFilesDigest) {
    tampered('sealed runtime manifest profile file digest does not match its file list');
  }
  for (const file of restoredState.profileFiles) {
    if (!isPlainObject(file) || typeof file.path !== 'string') {
      tampered('sealed runtime manifest has an invalid profile file entry');
    }
    const absolute = join(root, ...file.path.split('/'));
    if (!isStrictlyInside(root, absolute)) tampered('sealed runtime manifest profile path points outside the target');
    let stat;
    let bytes;
    try {
      stat = lstatSync(absolute);
      bytes = readFileSync(absolute);
    } catch {
      tampered(`sealed runtime manifest profile file is missing: ${file.path}`);
    }
    if (stat.isSymbolicLink() || !stat.isFile()
      || bytes.length !== file.bytes || sha256Hex(bytes) !== file.sha256
      || (stat.mode & 0o777) !== file.mode) {
      tampered(`sealed runtime manifest profile file does not match the restored file: ${file.path}`);
    }
  }
  // A sealed manifest is a full target inventory, not only a list of files it
  // happens to mention. Reject any extra file/symlink/special entry added
  // after emission, while allowing the restore's own audit files and normal
  // SQLite sidecars for the restored database (and for restored SQLite
  // profile files such as repair-audit.sqlite).
  const expectedTargetFiles = new Set(restoredState.profileFiles.map((file) => file.path));
  expectedTargetFiles.add(ISOLATED_RESTORE_RECEIPTS_PATH);
  expectedTargetFiles.add(ISOLATED_RESTORE_REPORT_PATH);
  expectedTargetFiles.add(restoredState.databaseFile);
  const sqliteDatabases = [
    restoredState.databaseFile,
    ...restoredState.profileFiles
      .map((file) => file.path)
      .filter((path) => /\.(?:sqlite|sqlite3|db)$/i.test(path)),
  ];
  for (const databaseFile of sqliteDatabases) {
    for (const suffix of ['-wal', '-shm', '-journal']) {
      expectedTargetFiles.add(`${databaseFile}${suffix}`);
    }
  }
  const expectedTargetDirectories = new Set();
  for (const expectedFile of expectedTargetFiles) {
    const segments = expectedFile.split('/');
    for (let index = 1; index < segments.length; index += 1) {
      expectedTargetDirectories.add(segments.slice(0, index).join('/'));
    }
  }
  const unexpectedTargetEntries = [];
  const walkTarget = (directory, prefix) => {
    let entries;
    try {
      entries = readdirSync(directory, { withFileTypes: true });
    } catch {
      tampered(`sealed runtime manifest target directory is unreadable: ${prefix || '.'}`);
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const absoluteEntry = join(directory, entry.name);
      const relativeEntry = prefix ? `${prefix}/${entry.name}` : entry.name;
      let stat;
      try {
        stat = lstatSync(absoluteEntry);
      } catch {
        tampered(`sealed runtime manifest target entry disappeared during verification: ${relativeEntry}`);
      }
      if (stat.isSymbolicLink() || (!stat.isDirectory() && !stat.isFile())) {
        unexpectedTargetEntries.push(relativeEntry);
        continue;
      }
      if (stat.isDirectory()) {
        if (!expectedTargetDirectories.has(relativeEntry)) unexpectedTargetEntries.push(relativeEntry);
        walkTarget(absoluteEntry, relativeEntry);
        continue;
      }
      if (!expectedTargetFiles.has(relativeEntry)) unexpectedTargetEntries.push(relativeEntry);
    }
  };
  walkTarget(root, '');
  if (unexpectedTargetEntries.length > 0) {
    const unexpected = [...new Set(unexpectedTargetEntries)].sort();
    const shown = unexpected.slice(0, 12).join(', ');
    tampered(`restored target contains ${unexpected.length} unexpected entry/entries outside the sealed manifest inventory: ${shown}${unexpected.length > 12 ? ', ...' : ''}`);
  }
  const runtime = manifest.runtime;
  if (!isPlainObject(runtime) || runtime.sealed !== true || !isPlainObject(runtime.collections)) {
    tampered('sealed runtime manifest runtime collections are missing or not sealed');
  }
  const actualCounts = runtimeCollectionCounts(actualRuntimeCollections);
  if (canonicalJson(runtime.collections) !== canonicalJson(actualRuntimeCollections)
    || canonicalJson(runtime.counts) !== canonicalJson(actualCounts)) {
    tampered('sealed runtime manifest runtime collections do not match the restored runtime tables');
  }
  const durableJobs = runtime.durableJobs;
  if (!isPlainObject(durableJobs) || durableJobs.sealed !== true
    || durableJobs.pendingReconciliation !== true
    || !isPlainObject(durableJobs.collections) || !isPlainObject(durableJobs.counts)) {
    tampered('sealed runtime manifest durable job collections are missing or not sealed');
  }
  if (canonicalJson(durableJobs.collections) !== canonicalJson(actualDurableJobs.collections)
    || canonicalJson(durableJobs.counts) !== canonicalJson(actualDurableJobs.counts)) {
    tampered('sealed runtime manifest durable job collections do not match the restored runtime tables');
  }
  const outbox = runtime.outbox;
  if (!isPlainObject(outbox) || outbox.sealed !== true || outbox.pendingReconciliation !== true
    || typeof outbox.present !== 'boolean' || !isPlainObject(outbox.counts)) {
    tampered('sealed runtime manifest outbox facts are missing or not sealed');
  }
  if (outbox.present !== actualOutbox.present
    || canonicalJson(outbox.counts) !== canonicalJson(actualOutbox.counts)) {
    tampered('sealed runtime manifest outbox counts do not match the restored runtime tables');
  }
  if (actualOutbox.counts.inflight !== 0 || actualOutbox.counts.leased !== 0 || actualOutbox.counts.dispatchable !== 0) {
    tampered('restored outbox rows are still inflight, leased or dispatchable');
  }
  const blockingControls = runtime.blockingControls;
  if (!isPlainObject(blockingControls) || blockingControls.sealed !== true
    || blockingControls.preserved !== true || typeof blockingControls.present !== 'boolean'
    || !isPlainObject(blockingControls.counts)) {
    tampered('sealed runtime manifest blocking controls are missing or not sealed');
  }
  if (blockingControls.present !== actualBlockingControls.present
    || canonicalJson(blockingControls.counts) !== canonicalJson(actualBlockingControls.counts)) {
    tampered('sealed runtime manifest blocking control counts do not match the restored runtime tables');
  }
  if (actualBlockingControls.counts.emergencyStopsActive
    !== actualBlockingControls.counts.emergencyStopsRequested + actualBlockingControls.counts.emergencyStopsConfirmed) {
    tampered('sealed runtime manifest blocking control active count is inconsistent');
  }
  if (!isPlainObject(manifest.goalApprovalReconciliation)
    || canonicalJson(manifest.goalApprovalReconciliation) !== canonicalJson(actualGoalApprovalReconciliation)) {
    tampered('sealed runtime manifest goal-approval reconciliation facts do not match the restored DB');
  }
  if (actualActiveInvariantViolations.length > 0) {
    tampered(`restored target still contains ${actualActiveInvariantViolations.length} active/unsafe hardening table(s): ${actualActiveInvariantViolations.map((entry) => `${entry.table}:${entry.count}`).join(', ')}`);
  }
  const authenticity = verifyRestoreEvidenceAuthenticityForVerifier(root, passphrase);
  return {
    ok: authenticity.authenticated === true,
    consistencyOk: true,
    authenticated: authenticity.authenticated === true,
    authenticity,
    schema: manifest.schema,
    sealDigest: seal.digest,
    manifest,
    schemaVersion: actualSchema.version,
    migrationHead: head,
    migrationCount: actualSchema.migrations.length,
    migrationsSha256: sha256Hex(canonicalJson(actualSchema.migrations)),
    tableCount: actualSummary.tableCount,
    rowCount: actualSummary.rowCount,
    byteCount: actualSummary.byteCount,
    tablesDigest: actualSummary.digest,
    tables: actualSummary.tables,
    profileFilesDigest: restoredState.profileFilesDigest,
    profileFiles: restoredState.profileFiles,
    databaseFile: restoredState.databaseFile,
    runtimeCounts: actualCounts,
    durableJobCounts: actualDurableJobs.counts,
    durableJobCollections: actualDurableJobs.collections,
    outboxCounts: actualOutbox.counts,
    outbox: { present: actualOutbox.present, counts: actualOutbox.counts },
    blockingControlCounts: actualBlockingControls.counts,
    blockingControls: {
      present: actualBlockingControls.present,
      preserved: actualBlockingControls.preserved,
      counts: actualBlockingControls.counts,
    },
    goalApprovalReconciliation: actualGoalApprovalReconciliation,
  };
}

/**
 * Verify the sealed product-db account evidence (v2) embedded in the recovery
 * report AND re-derive both sides from the actual databases:
 *   1. verifyRestoreAuditChain binds the report bytes to the receipt chain;
 *   2. the source/target manifests must have schema v2, provenance
 *      product-db/present, side source/target and a valid SHA-256 seal;
 *   3. the target ledger is re-read from the restored DB on disk and the
 *      source ledger from the live source DB; both must rebuild the sealed
 *      manifest byte-for-byte (canonical JSON) and be equal to each other;
 *   4. consent must be 'granted' and lifecycle 'active' on both sides.
 *
 * Any mismatch throws ERR_RESTORE_ACCOUNT_EVIDENCE_TAMPERED (or a more
 * specific account-security error). The seal is an unkeyed consistency check,
 * not a signature; actual row re-derivation is what anchors the values.
 * When a backup passphrase is supplied the additive keyed authenticity claim
 * must verify as well; `ok` is true ONLY then (`authenticated === true`).
 * Without a passphrase the structural consistency checks still run and
 * `consistencyOk:true` is returned with an explicit `authenticity.status`
 * (`key-required` or `legacy-unkeyed`), but `ok` is false: unauthenticated
 * metadata is never an accepting result (W686-F2-F1).
 */
export function verifyRestoreAccountEvidence({ targetDir, passphrase } = {}) {
  requireString(targetDir, 'targetDir');
  const root = resolve(targetDir);
  verifyRestoreAuditChain({ targetDir: root });
  const reportPath = join(root, ...ISOLATED_RESTORE_REPORT_PATH.split('/'));
  let report;
  try {
    report = JSON.parse(readFileSync(reportPath, 'utf8'));
  } catch {
    throw new IsolatedRestoreError(E.ACCOUNT_EVIDENCE_TAMPERED, 'restore recovery report is missing or unreadable');
  }
  const tampered = (message, details) => {
    throw new IsolatedRestoreError(E.ACCOUNT_EVIDENCE_TAMPERED, message, details);
  };
  const evidence = report?.accountEvidence;
  if (!isPlainObject(evidence)) tampered('restore recovery report carries no product-db account evidence');
  if (evidence.schema !== ACCOUNT_SECURITY_EVIDENCE_SCHEMA || evidence.version !== ACCOUNT_SECURITY_EVIDENCE_VERSION) {
    tampered('account evidence has an unexpected schema/version');
  }
  if (!isPlainObject(evidence.provenance)
    || evidence.provenance.evidenceSource !== ACCOUNT_SECURITY_MANIFEST_PROVENANCE.evidenceSource
    || evidence.provenance.productModel !== ACCOUNT_SECURITY_MANIFEST_PROVENANCE.productModel) {
    tampered('account evidence provenance is not product-db/present');
  }
  if (typeof evidence.accountId !== 'string' || evidence.accountId.length === 0) {
    tampered('account evidence accountId is missing');
  }
  if (!isSafeTargetName(evidence.databaseFile)) {
    tampered('account evidence databaseFile is not a safe target file name');
  }
  const sourceManifest = evidence.source;
  const targetManifest = evidence.target;
  const sourceCheck = verifyAccountSecurityManifest(sourceManifest, { side: 'source' });
  const targetCheck = verifyAccountSecurityManifest(targetManifest, { side: 'target' });
  if (!sourceCheck.ok) tampered('source account manifest failed verification', { problems: sourceCheck.problems });
  if (!targetCheck.ok) tampered('target account manifest failed verification', { problems: targetCheck.problems });
  if (!isPlainObject(sourceManifest.binding)
    || !isPlainObject(targetManifest.binding)
    || canonicalJson(sourceManifest.binding) !== canonicalJson(targetManifest.binding)) {
    tampered('source/target account manifests are not bound to the same restore evidence');
  }
  const binding = sourceManifest.binding;
  if (binding.archiveSha256 !== report.archive?.archiveSha256
    || binding.backupId !== report.archive?.backupId
    || binding.databaseFile !== evidence.databaseFile) {
    tampered('account manifest binding does not match the restore archive evidence');
  }
  if (sourceManifest.accountId !== evidence.accountId || targetManifest.accountId !== evidence.accountId
    || sourceManifest.account?.accountId !== evidence.accountId || targetManifest.account?.accountId !== evidence.accountId) {
    tampered('account evidence accountId differs between source/target/evidence');
  }

  const targetDbPath = join(root, evidence.databaseFile);
  if (!isSameOrInside(root, targetDbPath)) tampered('account evidence databaseFile points outside the target');
  const targetRead = readAccountSecurityFromDbFile(targetDbPath);
  if (!targetRead.available) tampered('the restored target database could not be read for account re-derivation');
  const targetEntry = targetRead.accounts.find((entry) => entry.accountId === evidence.accountId);
  if (!targetEntry || !targetEntry.ok || !targetEntry.ledger) {
    tampered('restored target account ledger is missing or invalid', { problems: targetEntry?.problems ?? [] });
  }
  const rebuiltTarget = buildAccountSecurityManifest({
    ledger: targetEntry.ledger,
    side: 'target',
    binding: targetManifest.binding,
  });
  if (canonicalJson(rebuiltTarget) !== canonicalJson(targetManifest)) {
    tampered('sealed target account manifest does not match the restored target DB rows');
  }

  const liveDataDir = report.target?.liveDataDir;
  if (typeof liveDataDir !== 'string' || liveDataDir.length === 0) {
    tampered('restore report has no live source data directory for account re-derivation');
  }
  const sourceDbPath = join(liveDataDir, evidence.databaseFile);
  const sourceRead = readAccountSecurityFromDbFile(sourceDbPath);
  if (!sourceRead.available) tampered('the live source database could not be read for account re-derivation');
  const sourceEntry = sourceRead.accounts.find((entry) => entry.accountId === evidence.accountId);
  if (!sourceEntry || !sourceEntry.ok || !sourceEntry.ledger) {
    tampered('source account ledger is missing or invalid', { problems: sourceEntry?.problems ?? [] });
  }
  const rebuiltSource = buildAccountSecurityManifest({
    ledger: sourceEntry.ledger,
    side: 'source',
    binding: sourceManifest.binding,
  });
  if (canonicalJson(rebuiltSource) !== canonicalJson(sourceManifest)) {
    tampered('sealed source account manifest does not match the actual source DB rows');
  }
  if (accountSecurityLedgerDigests(sourceEntry.ledger).ledgerDigest
    !== accountSecurityLedgerDigests(targetEntry.ledger).ledgerDigest) {
    tampered('source and restored target account ledgers differ');
  }
  for (const [label, ledger] of [['source', sourceEntry.ledger], ['target', targetEntry.ledger]]) {
    if (ledger.lifecycleState === 'revoked' || ledger.lifecycleState === 'deleted') {
      throw new IsolatedRestoreError(E.ACCOUNT_SECURITY_REVOKED,
        `the ${label} account security lifecycle is terminal`, { accountId: evidence.accountId });
    }
    if (ledger.lifecycleState !== 'active') {
      throw new IsolatedRestoreError(E.ACCOUNT_SECURITY_NOT_ACTIVE,
        `the ${label} account is not active`, { accountId: evidence.accountId });
    }
    if (ledger.consentState !== 'granted') {
      throw new IsolatedRestoreError(E.ACCOUNT_SECURITY_CONSENT_REQUIRED,
        `the ${label} account consent is not granted`, { accountId: evidence.accountId });
    }
  }
  const authenticity = verifyRestoreEvidenceAuthenticityForVerifier(root, passphrase);
  return {
    ok: authenticity.authenticated === true,
    consistencyOk: true,
    authenticated: authenticity.authenticated === true,
    authenticity,
    schema: evidence.schema,
    accountId: evidence.accountId,
    databaseFile: evidence.databaseFile,
    evidence,
    source: sourceManifest,
    target: targetManifest,
    sourceAccount: sourceManifest.account,
    targetAccount: targetManifest.account,
    sourceLedger: sourceEntry.ledger,
    targetLedger: targetEntry.ledger,
    ledgerDigest: accountSecurityLedgerDigests(targetEntry.ledger).ledgerDigest,
  };
}

/**
 * Account-security preflight. Runs read-only BEFORE any target directory is
 * created. It compares the archive's account ledger with the live source
 * ledger and fails closed on scope/epoch/consent/revocation problems.
 *
 * Returns null when neither the archive nor the live source carries any
 * account security state (legacy/account-free databases keep the old honest
 * blocked-with-2-account_manifest_missing behavior; no evidence is emitted).
 * Otherwise returns the explicit account scope and both validated ledgers.
 */
function evaluateAccountSecurityPreflight({ internal, liveDataDir, requestedAccountId } = {}) {
  const archive = internal.accountSecurity ?? { schemaPresent: false, accounts: [] };
  const requested = requestedAccountId === undefined || requestedAccountId === null ? null : requestedAccountId;
  if (requested !== null && (typeof requested !== 'string' || requested.length === 0)) {
    throw new IsolatedRestoreError(E.INVALID_INPUT, 'accountId must be a non-empty string when supplied');
  }
  const source = readAccountSecurityFromDbFile(join(liveDataDir, internal.meta.db.targetName));
  if (archive.accounts.length === 0) {
    if (requested !== null) {
      throw new IsolatedRestoreError(E.ACCOUNT_SECURITY_LEDGER_MISSING,
        'accountId was requested but the archive carries no account security ledger', { accountId: requested });
    }
    if (source.available && source.accounts.length > 0) {
      throw new IsolatedRestoreError(E.ACCOUNT_SECURITY_LEDGER_MISSING,
        'the live source carries account security state but the archive carries no ledger; refusing a stale/legacy archive',
        { sourceAccountIds: source.accounts.map((entry) => entry.accountId).sort() });
    }
    return null;
  }
  if (!source.available) {
    throw new IsolatedRestoreError(E.ACCOUNT_SECURITY_LEDGER_MISSING,
      'the live source database could not be read; the archive account ledger cannot be compared');
  }
  const archiveIds = archive.accounts.map((entry) => entry.accountId).sort();
  const sourceIds = source.accounts.map((entry) => entry.accountId).sort();
  if (canonicalJson(archiveIds) !== canonicalJson(sourceIds)) {
    throw new IsolatedRestoreError(E.ACCOUNT_SECURITY_SCOPE_MISMATCH,
      'source and archive account security scopes differ', { archiveAccountIds: archiveIds, sourceAccountIds: sourceIds });
  }
  let accountId = requested;
  if (accountId === null) {
    if (archiveIds.length !== 1) {
      throw new IsolatedRestoreError(E.ACCOUNT_SECURITY_SCOPE_REQUIRED,
        `the account security ledger holds ${archiveIds.length} accounts; an explicit accountId scope is required`,
        { accountIds: archiveIds });
    }
    accountId = archiveIds[0];
  }
  const archiveEntry = archive.accounts.find((entry) => entry.accountId === accountId);
  if (!archiveEntry) {
    throw new IsolatedRestoreError(E.ACCOUNT_SECURITY_SCOPE_MISMATCH,
      'the requested accountId is not in the archive account security ledger', { accountId, accountIds: archiveIds });
  }
  if (!archiveEntry.ok || !archiveEntry.ledger) {
    throw new IsolatedRestoreError(E.ACCOUNT_SECURITY_LEDGER_INVALID,
      'the archived account security ledger is invalid', { accountId, problems: archiveEntry.problems });
  }
  const sourceEntry = source.accounts.find((entry) => entry.accountId === accountId);
  if (!sourceEntry) {
    throw new IsolatedRestoreError(E.ACCOUNT_SECURITY_SCOPE_MISMATCH,
      'the source account security ledger does not contain the scoped account', { accountId });
  }
  if (!sourceEntry.ok || !sourceEntry.ledger) {
    throw new IsolatedRestoreError(E.ACCOUNT_SECURITY_LEDGER_INVALID,
      'the source account security ledger is invalid', { accountId, problems: sourceEntry.problems });
  }
  const archivedLedger = archiveEntry.ledger;
  const sourceLedger = sourceEntry.ledger;

  for (const [label, ledger] of [['source', sourceLedger], ['archive', archivedLedger]]) {
    if (ledger.lifecycleState === 'deleted') {
      throw new IsolatedRestoreError(E.ACCOUNT_SECURITY_DELETED,
        `the ${label} account is deleted (terminal); refusing account-scoped restore`, { accountId });
    }
    if (ledger.lifecycleState === 'revoked') {
      throw new IsolatedRestoreError(E.ACCOUNT_SECURITY_REVOKED,
        `the ${label} account is revoked (terminal); refusing account-scoped restore`, { accountId });
    }
    if (ledger.lifecycleState !== 'active') {
      throw new IsolatedRestoreError(E.ACCOUNT_SECURITY_NOT_ACTIVE,
        `the ${label} account lifecycle is ${ledger.lifecycleState}; an active account is required`, { accountId });
    }
    if (ledger.consentState !== 'granted') {
      throw new IsolatedRestoreError(E.ACCOUNT_SECURITY_CONSENT_REQUIRED,
        `account consent is ${ledger.consentState}; an explicit granted consent record is required`,
        { accountId, side: label, consentState: ledger.consentState, consentEpoch: ledger.consentEpoch });
    }
  }
  if (sourceLedger.consentEpoch > archivedLedger.consentEpoch) {
    throw new IsolatedRestoreError(E.ACCOUNT_SECURITY_EPOCH_REGRESSED,
      'the archive consent epoch is older than the live source; refusing a stale backup',
      { accountId, epoch: 'consent', archive: archivedLedger.consentEpoch, source: sourceLedger.consentEpoch });
  }
  if (sourceLedger.consentEpoch < archivedLedger.consentEpoch) {
    throw new IsolatedRestoreError(E.ACCOUNT_SECURITY_EPOCH_MISMATCH,
      'the archive consent epoch is newer than the live source; the ledger does not match',
      { accountId, epoch: 'consent', archive: archivedLedger.consentEpoch, source: sourceLedger.consentEpoch });
  }
  if (sourceLedger.revocationEpoch > archivedLedger.revocationEpoch) {
    throw new IsolatedRestoreError(E.ACCOUNT_SECURITY_EPOCH_REGRESSED,
      'the archive revocation epoch is older than the live source; refusing a stale backup',
      { accountId, epoch: 'revocation', archive: archivedLedger.revocationEpoch, source: sourceLedger.revocationEpoch });
  }
  if (sourceLedger.revocationEpoch < archivedLedger.revocationEpoch) {
    throw new IsolatedRestoreError(E.ACCOUNT_SECURITY_EPOCH_MISMATCH,
      'the archive revocation epoch is newer than the live source; the ledger does not match',
      { accountId, epoch: 'revocation', archive: archivedLedger.revocationEpoch, source: sourceLedger.revocationEpoch });
  }
  const archiveRevoked = new Set(archivedLedger.account.revoked);
  const sourceRevoked = new Set(sourceLedger.account.revoked);
  const lost = [...sourceRevoked].filter((subject) => !archiveRevoked.has(subject)).sort();
  if (lost.length > 0) {
    throw new IsolatedRestoreError(E.ACCOUNT_SECURITY_REVOCATION_LOST,
      'the archive lost account revocation subject(s) still present in the live source', { accountId, lostCount: lost.length });
  }
  const extra = [...archiveRevoked].filter((subject) => !sourceRevoked.has(subject)).sort();
  if (extra.length > 0) {
    throw new IsolatedRestoreError(E.ACCOUNT_SECURITY_LEDGER_MISMATCH,
      'the archive contains account revocation subject(s) absent from the live source', { accountId, extraCount: extra.length });
  }
  if (accountSecurityLedgerDigests(archivedLedger).ledgerDigest
    !== accountSecurityLedgerDigests(sourceLedger).ledgerDigest) {
    throw new IsolatedRestoreError(E.ACCOUNT_SECURITY_LEDGER_MISMATCH,
      'archive and source account security ledgers differ at equal epochs/revocations', { accountId });
  }
  return {
    accountId,
    accountIds: archiveIds,
    archiveLedger: archivedLedger,
    sourceLedger,
  };
}

/** Re-read the restored target ledger and require it to equal the archive ledger. */
function verifyRestoredAccountSecurity(targetDbPath, plan) {
  const target = readAccountSecurityFromDbFile(targetDbPath);
  if (!target.available) {
    throw new IsolatedRestoreError(E.ACCOUNT_SECURITY_TARGET_MISMATCH,
      'the restored target database could not be read for account-security re-derivation');
  }
  if (plan === null) {
    if (target.accounts.length !== 0) {
      throw new IsolatedRestoreError(E.ACCOUNT_SECURITY_LEDGER_MISSING,
        'the restored target gained account security state the archive did not carry; refusing unverifiable evidence',
        { targetAccountIds: target.accounts.map((entry) => entry.accountId).sort() });
    }
    return null;
  }
  const targetIds = target.accounts.map((entry) => entry.accountId).sort();
  if (canonicalJson(targetIds) !== canonicalJson(plan.accountIds)) {
    throw new IsolatedRestoreError(E.ACCOUNT_SECURITY_TARGET_MISMATCH,
      'restored target account security scope differs from the archive', { targetAccountIds: targetIds, archiveAccountIds: plan.accountIds });
  }
  const entry = target.accounts.find((item) => item.accountId === plan.accountId);
  if (!entry || !entry.ok || !entry.ledger) {
    throw new IsolatedRestoreError(E.ACCOUNT_SECURITY_TARGET_MISMATCH,
      'restored target account security ledger is missing or invalid', { accountId: plan.accountId, problems: entry?.problems ?? [] });
  }
  if (accountSecurityLedgerDigests(entry.ledger).ledgerDigest
    !== accountSecurityLedgerDigests(plan.archiveLedger).ledgerDigest) {
    throw new IsolatedRestoreError(E.ACCOUNT_SECURITY_TARGET_MISMATCH,
      'restored target account security ledger does not equal the archived ledger', { accountId: plan.accountId });
  }
  return entry.ledger;
}

export function restoreFullDatabaseBackup({
  archivePath,
  passphrase,
  targetDir,
  liveDataDir,
  confirm,
  currentSecurity,
  accountId,
  now,
  migrateOnRestore = true,
  migrations = runStoreMigrations,
} = {}) {
  if (confirm !== true) {
    throw new IsolatedRestoreError(E.CONFIRM_REQUIRED, 'restore requires explicit confirm: true');
  }
  assertBackupKey(passphrase);
  if (typeof migrations !== 'function') throw new IsolatedRestoreError(E.INVALID_INPUT, 'migrations must be a function');
  const startedDate = toDate(now);
  const startHr = performance.now();
  // Ordered execution evidence. Every entry is recorded at the moment the real
  // sub-operation this module performed completed (or was intentionally
  // skipped); nothing is filled in from the eventual outcome or a code path.
  const steps = [];
  const recordStep = (name, outcome, detail) => {
    const step = { name, outcome };
    if (detail !== undefined) step.detail = detail;
    steps.push(step);
    return step;
  };
  const internal = verifyArchiveInternal({ archivePath, passphrase });
  recordStep('decrypt', 'ok', 'authenticated decrypt inside verifyArchiveInternal');
  recordStep('verify_archive', 'ok', 'archive/meta/manifest checks, archived DB integrity and the content-aware credential value scan inside verifyArchiveInternal');
  if (internal.credentialScan && internal.credentialScan.ok !== true) {
    throw credentialValueScanError(internal.credentialScan);
  }

  let currentEpochs = null;
  let currentSecuritySnapshot = null;
  if (currentSecurity !== undefined) {
    const gate = evaluateRestoreSecurityGate({ backupSecurity: internal.security, currentSecurity });
    if (!gate.ok) {
      throw new IsolatedRestoreError(
        E.SECURITY_EPOCH_STALE,
        'backup security epochs/revocations are stale relative to currentSecurity; refusing isolated restore',
        { issues: gate.issues, backupEpochs: gate.backupEpochs, currentEpochs: gate.currentEpochs },
      );
    }
    currentEpochs = gate.currentEpochs;
    currentSecuritySnapshot = normalizeSecurityMetadata(currentSecurity);
  }

  const preflight = preflightIsolatedRestoreTarget({ targetDir, liveDataDir });
  const accountSecurityPlan = evaluateAccountSecurityPreflight({
    internal,
    liveDataDir: preflight.liveDataDir,
    requestedAccountId: accountId,
  });
  const target = preflight.targetDir;
  let created = false;
  let db = null;
  let tempDbPath = null;
  let spaceObservation = null;
  try {
    // Space observation happens before the target exists: the parent is a real
    // directory validated by preflight. requiredBytes is the actual byte size
    // of the DB file and profile files that will be written, not an estimate
    // reconstructed from the final report.
    const bytesToWrite = internal.dbBytes.length + internal.summary.profileFileBytes;
    spaceObservation = observeRestoreSpace({
      parentDir: dirname(target),
      requiredBytes: bytesToWrite,
      observedAt: new Date(startedDate.getTime() + Math.round(performance.now() - startHr)).toISOString(),
    });
    if (spaceObservation.status === 'insufficient') {
      recordStep('check_space', 'blocked', `${spaceObservation.availableBytes} available bytes < ${bytesToWrite} required bytes`);
      throw new IsolatedRestoreError(
        E.INSUFFICIENT_SPACE,
        `not enough free space for the isolated restore: need ${bytesToWrite} bytes, have ${spaceObservation.availableBytes}`,
        { requiredBytes: bytesToWrite, availableBytes: spaceObservation.availableBytes, parentDir: dirname(target) },
      );
    }
    recordStep('check_space', spaceObservation.status === 'sufficient' ? 'ok' : 'unknown',
      spaceObservation.status === 'sufficient'
        ? `${spaceObservation.availableBytes} available bytes >= ${bytesToWrite} required bytes`
        : 'statfsSync did not yield a usable available-space observation');

    // Re-check immediately before creation to keep the brand-new guarantee.
    try { lstatSync(target); throw new IsolatedRestoreError(E.TARGET_EXISTS, 'targetDir appeared before restore creation'); }

    catch (error) { if (error?.code !== 'ENOENT') throw error; }
    mkdirSync(target, { mode: 0o700 });
    created = true;
    chmodSync(target, 0o700);

    writeProfileFiles(target, internal.meta.profile.files, internal.profileFiles);

    const targetName = internal.meta.db.targetName;
    const finalDbPath = join(target, targetName);
    tempDbPath = join(target, `.restore-${randomUUID()}.db`);
    writeFileSync(tempDbPath, internal.dbBytes, { flag: 'wx', mode: 0o600 });
    db = new DatabaseSync(tempDbPath);
    db.exec('PRAGMA journal_mode = WAL;');
    db.exec('PRAGMA foreign_keys = ON;');
    assertDatabaseHealthy(db);
    const schemaBefore = schemaInfo(db);
    if (canonicalJson(schemaBefore) !== canonicalJson(internal.meta.db.schema)) {
      throw new IsolatedRestoreError(E.SCHEMA_MISMATCH, 'restored DB schema does not match the archived schema');
    }
    recordStep('check_schema', 'ok', 'restored schema before migration equals the archived schema_migrations chain');

    let applied = [];
    if (migrateOnRestore) {
      let returned;
      try {
        returned = migrations(db);
      } catch (error) {
        throw new IsolatedRestoreError(E.MIGRATION_FAILED, `schema migration failed on restored DB: ${error.message}`);
      }
      applied = Array.isArray(returned) ? returned.map(String) : [];
      // A migration can backfill an excluded table (e.g. 0062 backfills
      // accounts from users). Apply the exclusion policy again, then VACUUM,
      // so the restored DB still has no excluded rows and no residue.
      applyExcludedTablePolicy(db);
      recordStep('migrate', 'ok', applied.length > 0 ? `applied ${applied.join(', ')}` : 'migrations ran; schema already up to date');
    } else {
      recordStep('migrate', 'skipped', 'migrateOnRestore=false: schema left pending and not claimed as migrated');
    }
    // Snapshot the post-migration/pre-hardening state. The archived snapshot
    // must match this exactly (plus migration-added tables); the hardening
    // pass that follows is only allowed to change the rows it reports.
    const preHardeningSummary = databaseSummary(db);
    if (migrateOnRestore && applied.length === 0) {
      const addedWithoutMigration = preHardeningSummary.tables
        .filter((table) => !internal.meta.db.snapshot.tables.some((baseline) => baseline.name === table.name))
        .map((table) => table.name);
      if (addedWithoutMigration.length > 0) {
        throw new IsolatedRestoreError(
          E.SCHEMA_MISMATCH,
          'migration callback added tables without recording any schema_migrations row',
          { addedTables: addedWithoutMigration },
        );
      }
    }
    const hardeningAt = startedDate.toISOString();
    const hardeningResult = applyRestoreHardening(db, { at: hardeningAt });
    recordStep(
      'harden_restored_runtime',
      'ok',
      `${hardeningResult.totals.rowsChanged} row(s) physically neutralised in ${hardeningResult.totals.tablesChanged} table(s); hostile runtime state cannot restart; post-migration credential value scan passed (${hardeningResult.totals.credentialValuesScanned} text value(s), 0 findings)`,
    );
    vacuumAndClose(db);
    db = null;
    removeEmptySidecars(tempDbPath);

    // db mode: preserve the source DB permission bits.
    chmodSync(tempDbPath, internal.meta.db.mode & 0o777);
    renameSync(tempDbPath, finalDbPath);
    tempDbPath = null;
    if (internal.meta.db.mtimeMs > 0) {
      const stamp = new Date(internal.meta.db.mtimeMs);
      utimesSync(finalDbPath, stamp, stamp);
    }
    recordStep('write', 'ok', 'profile files and final DB written into the brand-new isolated target');

    db = new DatabaseSync(finalDbPath, { readOnly: true });
    assertDatabaseHealthy(db);
    const schemaAfter = schemaInfo(db);
    const restoredSummary = databaseSummary(db);
    db.close();
    db = null;
    const comparison = compareSummaryToRestored(internal.meta.db.snapshot, preHardeningSummary, {
      allowAddedTables: migrateOnRestore,
    });
    if (!comparison.ok) {
      throw new IsolatedRestoreError(
        E.DATA_MISMATCH,
        `restored DB does not match the archived snapshot: ${comparison.problems.join(', ')}`,
        comparison,
      );
    }
    verifyRestoreHardeningOutcome({ before: preHardeningSummary, after: restoredSummary, hardening: hardeningResult });
    if (migrateOnRestore) {
      const expected = [...schemaBefore.migrations, ...applied];
      if (canonicalJson(schemaAfter.migrations) !== canonicalJson(expected)) {
        throw new IsolatedRestoreError(E.SCHEMA_MISMATCH, 'migrated schema_migrations do not equal the archived migrations plus the applied migration list', {
          expected, actual: schemaAfter.migrations,
        });
      }
    } else if (canonicalJson(schemaAfter) !== canonicalJson(schemaBefore)) {
      throw new IsolatedRestoreError(E.SCHEMA_MISMATCH, 'schema changed even though migrations were disabled');
    }
    assertRestoredProfileFiles(target, internal.meta.profile.files);
    recordStep('verify_restored', 'ok', 'post-restore DB integrity/schema/data comparison and profile file hash/mode checks passed');
    // Re-derive the account-security ledger from the ACTUAL restored target DB
    // and require it to equal the archived/source ledger. A null plan means no
    // account security state existed on either side; a target that gained
    // state anyway (e.g. a partial migration backfill) fails closed above.
    const restoredAccountLedger = verifyRestoredAccountSecurity(finalDbPath, accountSecurityPlan);

    // Everything below is measurement/reporting after the restored state has
    // been verified. Timing stops just before audit files are written.
    const elapsedMs = Math.max(0, Math.round(performance.now() - startHr));
    const finishedDate = new Date(startedDate.getTime() + elapsedMs);
    const startedAt = startedDate.toISOString();
    const finishedAt = finishedDate.toISOString();
    const excludedTables = internal.meta.db.excludedTables.filter((table) => table.existed);
    const intentionalRows = excludedTables.reduce((sum, table) => sum + table.rowsRemoved, 0);
    const intentionalBytes = excludedTables.reduce((sum, table) => sum + table.bytesRemoved, 0);
    const commonRestoredRows = preHardeningSummary.tables
      .filter((table) => internal.meta.db.snapshot.tables.some((baseline) => baseline.name === table.name))
      .reduce((sum, table) => sum + table.rows, 0);
    const unintendedRows = Math.max(0, internal.meta.db.snapshot.rowCount - commonRestoredRows);
    const unintendedBytes = Math.max(0, internal.meta.db.snapshot.byteCount - preHardeningSummary.tables
      .filter((table) => internal.meta.db.snapshot.tables.some((baseline) => baseline.name === table.name))
      .reduce((sum, table) => sum + table.bytes, 0));
    if (unintendedRows !== 0 || unintendedBytes !== 0 || comparison.digestMismatch.length) {
      throw new IsolatedRestoreError(E.DATA_MISMATCH, 'restored data loss was not zero after verified exclusions');
    }
    const schemaStatus = migrateOnRestore
      ? (applied.length > 0 ? 'migrated' : 'up_to_date')
      : 'pending';
    const schemaVerified = migrateOnRestore === true;
    const schemaEvidence = {
      status: schemaStatus,
      verified: schemaVerified,
      migrationsBefore: schemaBefore.version,
      migrationsAfter: schemaAfter.version,
      applied,
      pending: !migrateOnRestore,
      ...(migrateOnRestore ? {} : { reason: 'migrateOnRestore=false; restored schema was compared with the archive but not advanced to latest' }),
    };
    const addedTables = comparison.added.slice().sort();
    const profileBytes = internal.meta.profile.files.reduce((sum, file) => sum + file.size, 0);
    const dataLoss = {
      status: 'measured',
      rows: intentionalRows + unintendedRows,
      bytes: intentionalBytes + unintendedBytes,
      intentionalRows,
      intentionalBytes,
      unintendedRows,
      unintendedBytes,
      includesIntentionalPolicyExclusions: true,
    };
    const preHardeningTableMap = tableMap(preHardeningSummary);
    const restoredTableMap = tableMap(restoredSummary);
    const hardening = {
      ...hardeningResult,
      transformations: hardeningResult.transformations.map((entry) => {
        const before = preHardeningTableMap.get(entry.table);
        const after = restoredTableMap.get(entry.table);
        return {
          ...entry,
          before: before ? { rows: before.rows, bytes: before.bytes, sha256: before.sha256 } : null,
          after: after ? { rows: after.rows, bytes: after.bytes, sha256: after.sha256 } : null,
        };
      }),
      bytesBefore: preHardeningSummary.byteCount,
      bytesAfter: restoredSummary.byteCount,
      byteDelta: restoredSummary.byteCount - preHardeningSummary.byteCount,
      schemaNotes: {
        schedules: 'no enabled/next_run_at columns exist at this schema; the sealed manifest sets enabled=false and nextRunAt=null',
        devices: 'no active/trusted columns exist; state=revoked + revoked_at is the physical inactive form',
        scheduleJobs: 'schedule_runs/schedule_occurrences have no pending_reconciliation enum value; physical status is cancelled and the sealed manifest state is pending_reconciliation',
        inFlightWrites: 'no generic persisted in-flight-write table exists; the createApp offline outbox is sealed separately in runtime.outbox',
        outbox: 'createApp-created shall_offline_outbox: pending rows get needs_reconcile=1 and next_attempt_at=NULL, inflight becomes pending, and lease_token/lease_expires_at are cleared on every row; terminal states stay terminal and runtime.outbox counts prove 0 inflight/leased/dispatchable',
        promptRuns: 'queued/running/waiting prompt_runs become cancelled with cancel_requested=1 and cancel_reason; lease_owner/lease_expires_at/heartbeat_at are NULL on every row; terminal statuses and text are preserved',
        goals: 'active/pausing/waiting/blocked/needs_action/verifying goals become paused with dispatch_frozen=1 and paused_at set; draft/terminal goals keep their state but non-terminal goals must be frozen',
        leases: 'compute_leases active becomes released; task_leases held becomes fenced and the NOT NULL/UNIQUE fencing_token is preserved (fencing_counters stay monotonic)',
        gameBuildJobs: 'game_build_jobs queued/running become cancelled with completed_at/error; interrupted/completed/failed/cancelled history is preserved (interrupted is only resumable by an explicit owner run)',
        autopilotRuns: 'autopilot_runs open/drafted/correcting/verifying become stopped with stopped_reason; verified/stopped history is preserved',
        claims: 'agent_assignments assigned becomes released; handoff_packages ready/claimed becomes revoked with revoked_at/reason; worktrees active becomes abandoned with released_at',
        watchdogRecovery: 'runtime-created watchdog_recovery_checkpoints open rows become lost with a canonical result digest, completed_at set, owner_worker cleared and fence_epoch bumped; receipts and completed/lost history are preserved',
        previewSessions: 'active/owner_control/paused preview_sessions become revoked with control_owner=owner, current_operation NULL, ended_at/ended_reason filled with COALESCE and updated_at stamped; ended/revoked rows keep their history; preview_events/captures/annotations/actions/script_runs are preserved as evidence and are not operable state',
        devicePolicies: 'allowed_paths_json/allowed_providers_json are replaced with never-matching deny sentinels (empty arrays mean unrestricted in DeviceService.checkLocalPolicy, so [] is NOT a deny); device rows are already revoked and exec_limits_json is preserved',
        projectDevices: 'permissions_json is cleared to the empty-object default; the (project_id, device_id) row mapping is retained for emergency scoping and the referenced devices are revoked; composite-PK change tracking uses manifest-compatible synthetic row ids',
        permissionProposals: 'pending/approved unconsumed permission_proposals become rejected with decided_at/decided_by filled by COALESCE and the restore reason appended; consumed/rejected history is unchanged',
        proactiveScanSettings: 'a PRESENT restored proactive_scan_settings.enabled is set to 0 with updated_at stamped; interval_ms is preserved. No row is inserted when absent (hardening keeps row counts unchanged): app.js arms the scheduler only from an explicit present enabled=1 row, so an absent row stays disabled and the owner must opt in explicitly (W683-F1 follow-up)',
        agentHandoffs: 'ready agent_handoffs are cancelled with updated_at stamped; imported/cancelled history and result text are preserved (a cancelled row is not importable but remains owner-readable/exportable: exportMarkdown has no status gate)',
        plugins: 'enabled plugins become enabled=0/state=disabled with updated_at stamped; installed/disabled/suspended rows and manifests/config are preserved and the owner re-enables explicitly',
        agentDefinitions: 'active agent_definitions rows become lifecycle_status=paused (the same reversible pause emergency control writes); AgentOrg.assign and role selection refuse a non-active agent; scopes/budgets/policies are preserved',
        agentIntegrations: 'enabled/selected agent_integrations rows become enabled=0/selected=0 with updated_at stamped; inventory (installed/health/capabilities) is preserved and an owner re-selects/enables explicitly',
        featureOverrides: 'feature_overrides enabled=1 become enabled=0 with updated_at stamped; limit/source/expiry history is preserved; getPlanFeature returns allowed=false until the owner re-enables',
        gameBudgets: 'game_budgets.monthly_limit_cents is set to 0 with updated_at stamped (remainingCents 0; checkCostIntent denies every positive amount); spent_cents stays as history',
        gameMonetizationPolicies: 'game_monetization_policies.sandbox_enabled=1 becomes 0 with updated_at stamped; real_payments_enabled/ads_enabled stay CHECK-forced 0; earn/purchase refuse until the owner re-enables the sandbox',
        gameSandboxEntitlements: 'game_sandbox_entitlements.product_id is prefixed with the never-matching revoked-entitlement sentinel (original id recoverable after the prefix) whenever any row is un-prefixed; source/granted_at history stays; composite-PK synthetic row ids stay stable because a common prefix preserves sorted-JSON order',
        gameSandboxWallets: 'game_sandbox_wallets.balance_sparks becomes 0 with updated_at stamped; game_sandbox_ledger history is preserved',
        modelChampions: 'model_champions.model_identifier is replaced with a never-matching revoked-champion sentinel with updated_at stamped; model_version/review_id/promoted_at history stays; routers fall back to standard live ranking',
        modelInstallations: 'model_installations.state becomes pending_reconciliation (non-installed); path/disk/measurements/installed_at stay; composite-PK synthetic row ids stay stable (state follows the unique key columns)',
        objectives: 'non-draft non-terminal objectives.mission_status becomes suspended and status becomes blocked with updated_at stamped; mission_events (incl. prior execution authorization) is preserved but MissionService refuses authorize/queue/start/verify while suspended',
        projectAgentAvailability: 'project_agent_availability.enabled becomes 0 with updated_at stamped; the (project_id, agent_key) mapping stays; the table is documented as not wired to routing, so this is defensive',
        providers: "providers.auth_status becomes 'not_authenticated' and eligibility_json '{}'; router candidate query, execution providerEligibility and evaluateAdapter all refuse the provider until an owner re-authenticates",
        tenantPlans: 'active tenant_plans.status becomes suspended with updated_at stamped; edition/assignment history stays; getPlanFeature returns allowed=false for the suspended plan',
        goalApprovalReconciliation: 'goal_approvals is append-only and never touched; the hardening pass raises the approval watermark (PRAGMA user_version) to the highest goal_approvals.rowid present at restore time, and GoalService accepts only approvals with rowid greater than that restore epoch — every pre-restore decision is inert and needs a fresh explicit owner approval. Approved pre-restore decisions for the current revision of ANY goal state are sealed in the manifest as pendingOwnerReconciliation (with restoreEpoch) and the restore-drill evaluator adds goal_approvals_pending_owner_reconciliation until the owner re-approves',
        blockingControls: 'createApp emergency_stops/freeze_scopes/stop_targets/stop_events and stop_control_gates are safety barriers, not work: restored rows are preserved fail-closed and sealed as runtime.blockingControls counts (restore never lifts a stop)',
      },
    };
    const dataComparison = {
      status: 'measured',
      source: {
        tableCount: internal.meta.source.tableCount,
        rowCount: internal.meta.source.rowCount,
        byteCount: internal.meta.source.byteCount,
      },
      archivedAfterPolicy: {
        tableCount: internal.meta.db.snapshot.tableCount,
        rowCount: internal.meta.db.snapshot.rowCount,
        byteCount: internal.meta.db.snapshot.byteCount,
      },
      restored: {
        tableCount: restoredSummary.tableCount,
        rowCount: restoredSummary.rowCount,
        byteCount: restoredSummary.byteCount,
      },
      intentionalExclusions: {
        rows: intentionalRows,
        bytes: intentionalBytes,
        tables: excludedTables,
      },
      unintendedLoss: { rows: unintendedRows, bytes: unintendedBytes, tablesMissing: [], digestMismatch: [] },
      dataLoss,
      tablesAddedByMigration: migrateOnRestore ? addedTables : [],
      commonTablesDigestMatched: true,
      hardening: {
        schema: hardening.schema,
        policy: hardening.policy,
        tablesChanged: hardening.totals.tablesChanged,
        rowsChanged: hardening.totals.rowsChanged,
        bytesBefore: hardening.bytesBefore,
        bytesAfter: hardening.bytesAfter,
        byteDelta: hardening.byteDelta,
        note: 'restored digest is after sanctioned hardening; commonTablesDigestMatched refers to the verified pre-hardening snapshot',
      },
      schemaMigrationsCountedAsSchemaNotData: true,
    };
    const dataExclusions = {
      policy: 'shall.isolated-full-restore.excluded-table-policy.v1',
      categories: {
        identityAndSession: EXCLUDED_IDENTITY_AND_SESSION_TABLES.slice(),
        accountDependent: EXCLUDED_ACCOUNT_DEPENDENT_TABLES.slice(),
      },
      tables: excludedTables.map((table) => ({
        ...table,
        category: EXCLUDED_IDENTITY_AND_SESSION_TABLES.includes(table.name) ? 'identityAndSession' : 'accountDependent',
      })),
      rows: intentionalRows,
      bytes: intentionalBytes,
    };
    const restoredTableRows = (name) => {
      const table = restoredSummary.tables.find((entry) => entry.name === name);
      return table ? table.rows : null;
    };
    // Sealed product-db account evidence (v2). Emitted only for a fully
    // verified restore and only when the archive/source actually carried a
    // validated account-security ledger. Both sides are built from the real
    // ledger rows (source = live source ledger compared at preflight; target =
    // re-read from the restored DB after verification). No caller-supplied
    // account value is ever accepted here.
    const accountEvidenceBinding = {
      archiveSha256: internal.archiveSha256,
      backupId: internal.backupId,
      databaseFile: internal.meta.db.targetName,
    };
    const accountEvidence = schemaVerified && accountSecurityPlan !== null
      ? {
        schema: ACCOUNT_SECURITY_EVIDENCE_SCHEMA,
        version: ACCOUNT_SECURITY_EVIDENCE_VERSION,
        provenance: { ...ACCOUNT_SECURITY_MANIFEST_PROVENANCE },
        accountId: accountSecurityPlan.accountId,
        databaseFile: internal.meta.db.targetName,
        source: buildAccountSecurityManifest({
          ledger: accountSecurityPlan.sourceLedger,
          side: 'source',
          binding: accountEvidenceBinding,
        }),
        target: buildAccountSecurityManifest({
          ledger: restoredAccountLedger,
          side: 'target',
          binding: accountEvidenceBinding,
        }),
      }
      : null;
    const securitySnapshot = {
      source: 'caller-supplied shall-backup security metadata, normalized by normalizeSecurityMetadata',
      backup: internal.security,
      current: currentSecuritySnapshot,
      currentChecked: currentSecurity !== undefined,
      revocationDomains: [...REVOCATION_EPOCH_DOMAINS],
      revokedIds: internal.security.revoked.map((entry) => entry.id),
      accountId: accountEvidence ? accountEvidence.accountId : null,
      consentEpoch: accountEvidence ? accountEvidence.source.account.consentEpoch : null,
      revocationEpoch: accountEvidence ? accountEvidence.source.account.revocationEpoch : null,
      ...(accountEvidence
        ? {
          accountEvidence: {
            schema: accountEvidence.schema,
            accountId: accountEvidence.accountId,
            ledgerDigest: accountEvidence.source.ledger.ledgerDigest,
            sourceSealDigest: accountEvidence.source.seal.digest,
            targetSealDigest: accountEvidence.target.seal.digest,
          },
        }
        : {
          unavailableFields: {
            accountId: 'isolated full-database archives are deliberately not account-bound (verifyArchiveInternal rejects accountId)',
            consentEpoch: 'no validated account security ledger was present in this restore; no consent epoch is inferred',
            revocationEpoch: 'no validated account security ledger was present in this restore; domain epochs are not an account revocationEpoch',
          },
        }),
    };
    // Sealed restored-runtime manifest. It is emitted only for a fully verified
    // restore (all schema/data/file checks passed) and is derived from the
    // actual restored state: schema version + migration head, every table's
    // row count/byte count/sha256, the real restored profile file hashes, the
    // app/runtime version and the runtime collections sealed inactive by
    // planRuntimeRestore. A pending restore stays honestly unsealed.
    let runtimeManifest = null;
    let runtimeManifestDigest = null;
    let runtimeCounts = null;
    let durableJobCounts = null;
    let outboxCounts = null;
    let blockingControlCounts = null;
    let goalApprovalReconciliation = null;
    if (schemaVerified) {
      const runtimeDb = new DatabaseSync(`${pathToFileURL(finalDbPath).href}?immutable=1`, { readOnly: true });
      let runtimeCollections;
      let durableJobs;
      let outbox;
      let blockingControls;
      try {
        runtimeCollections = sealRestoredRuntimeCollections(runtimeDb, {
          backupSecurity: internal.security,
          currentSecurity: currentSecuritySnapshot ?? {},
        });
        durableJobs = sealRestoredDurableJobCollections(runtimeDb);
        outbox = readRestoredOutboxFacts(runtimeDb);
        blockingControls = readRestoredBlockingControlFacts(runtimeDb);
        goalApprovalReconciliation = readRestoredGoalApprovalReconciliation(runtimeDb);
      } finally {
        runtimeDb.close();
      }
      const built = buildRestoredRuntimeManifest({
        finishedAt,
        schemaAfter,
        restoredSummary,
        profileFiles: readRestoredProfileFileFacts(target, internal.meta.profile.files),
        runtimeCollections,
        durableJobs,
        outbox,
        blockingControls,
        goalApprovalReconciliation,
        databaseFile: internal.meta.db.targetName,
        credentialScan: hardeningResult.credentialScan,
      });
      runtimeManifest = built.manifest;
      runtimeManifestDigest = built.digest;
      runtimeCounts = built.counts;
      durableJobCounts = built.durableJobCounts;
      outboxCounts = built.outboxCounts;
      blockingControlCounts = built.blockingControlCounts;
      goalApprovalReconciliation = built.goalApprovalReconciliation;
    }
    const runtimeSnapshot = runtimeManifest !== null
      ? {
        sealed: true,
        manifestSchema: runtimeManifest.schema,
        sealDigest: runtimeManifestDigest,
        restoredTableRows: runtimeCounts,
        durableJobCounts,
        outboxCounts,
        blockingControlCounts,
      }
      : {
        sealed: false,
        reason: 'no sealed runtime manifest is emitted: migrateOnRestore=false left the restored schema pending, so the restore is not fully verified',
        restoredTableRows: {
          schedules: restoredTableRows('schedules'),
          devices: restoredTableRows('devices'),
          approvals: restoredTableRows('approvals'),
          inFlightWrites: null,
        },
        durableJobCounts: Object.fromEntries(
          ISOLATED_RESTORE_DURABLE_JOB_COLLECTIONS.map((collection) => [collection, restoredTableRows(collection)]),
        ),
        outboxCounts: null,
        blockingControlCounts: null,
      };
    const reportBase = {
      schema: ISOLATED_RESTORE_REPORT_SCHEMA,
      version: 1,
      generatedAt: finishedAt,
      outcome: schemaVerified ? 'restored_and_schema_verified' : 'restored_schema_pending',
      archive: {
        backupId: internal.backupId,
        archiveSha256: internal.archiveSha256,
        bytes: internal.bytes,
        createdAt: internal.createdAt,
        schemaVersion: internal.meta.db.schema.version,
        securityEpochs: internal.security.epochs,
        excludedFiles: internal.decrypted.excluded,
        excludedTableNames: EXCLUDED_TABLE_ROWS.slice(),
      },
      target: {
        isolated: true,
        canonicalPath: target,
        liveDataDir: preflight.liveDataDir,
        databaseFile: internal.meta.db.targetName,
        createdNew: true,
      },
      recoveryTime: {
        status: 'measured',
        startedAt,
        finishedAt,
        elapsedMs,
        clock: 'performance.now (monotonic)',
        scope: 'archive authentication/verification, target preflight, profile restore, DB write/migration/verification; before audit file writes',
      },
      // `schema` is the report-schema id; the schema verification evidence is
      // `schemaResult` (matching the receipt's field name). Do not overwrite it.
      schemaResult: schemaEvidence,
      dataComparison,
      dataExclusions,
      steps,
      space: spaceObservation,
      securitySnapshot,
      accountEvidence,
      hardening,
      goalApprovalReconciliation,
      runtimeSnapshot,
      runtimeManifest,
      profileFiles: {
        restored: internal.meta.profile.files.length,
        bytes: profileBytes,
        modesPreserved: true,
        modesVerifiedByPostRestoreStat: true,
        excluded: internal.decrypted.excluded.length,
        skipped: internal.meta.profile.skipped,
      },
      audit: {
        directory: AUDIT_DIR,
        receiptsPath: ISOLATED_RESTORE_RECEIPTS_PATH,
        reportPath: ISOLATED_RESTORE_REPORT_PATH,
        chainEpochCount: 2,
        hashChain: 'sha256(canonicalJson(receipt without receiptHash)); previousHash links epoch N to N-1',
        securityEpochs: {
          backup: internal.security.epochs,
          currentChecked: currentSecurity !== undefined,
          current: currentEpochs,
        },
      },
    };

    const receiptSchema = ISOLATED_RESTORE_RECEIPT_SCHEMA;
    const archiveEvidence = {
      backupId: internal.backupId,
      sha256: internal.archiveSha256,
      bytes: internal.bytes,
      createdAt: internal.createdAt,
    };
    const receipt1 = {
      schema: receiptSchema,
      chainEpoch: 1,
      kind: 'backup-verified',
      recordedAt: startedAt,
      previousHash: null,
      archive: archiveEvidence,
      schemaVersion: internal.meta.db.schema.version,
      securityEpochs: internal.security.epochs,
      manifestSummary: {
        fileCount: internal.manifest.files.length,
        excludedFileCount: internal.manifest.excluded.length,
        tableCount: internal.meta.db.snapshot.tableCount,
        rowCount: internal.meta.db.snapshot.rowCount,
        dbSha256: internal.meta.db.sha256,
      },
    };
    receipt1.receiptHash = hashReceipt(receipt1);

    const reportForHash = { ...reportBase };
    const reportBytes = Buffer.from(JSON.stringify(reportForHash, null, 2), 'utf8');
    const reportSha256 = sha256Hex(reportBytes);
    const receipt2Unsigned = {
      schema: receiptSchema,
      chainEpoch: 2,
      kind: 'isolated-restore',
      recordedAt: finishedAt,
      previousHash: receipt1.receiptHash,
      archive: archiveEvidence,
      schemaResult: schemaEvidence,
      securityEpochs: {
        backup: internal.security.epochs,
        currentChecked: currentSecurity !== undefined,
        current: currentEpochs,
      },
      timing: { status: 'measured', startedAt, finishedAt, elapsedMs },
      dataLoss,
      hardening: {
        schema: hardening.schema,
        policy: hardening.policy,
        applied: hardening.applied,
        transactional: hardening.transactional,
        at: hardening.at,
        totals: hardening.totals,
        credentialScan: {
          heuristic: hardening.credentialScan.heuristic,
          scrubbedColumns: hardening.credentialScan.scrubbedColumns.slice(),
          allowedNonCredentialColumns: hardening.credentialScan.allowedNonCredentialColumns.slice(),
          valueScan: {
            schema: hardening.credentialScan.valueScan.schema,
            ok: hardening.credentialScan.valueScan.ok,
            complete: hardening.credentialScan.valueScan.complete,
            scanned: { ...hardening.credentialScan.valueScan.scanned },
            limits: { ...hardening.credentialScan.valueScan.limits },
            findingCount: hardening.credentialScan.valueScan.findingCount,
            findingsTruncated: hardening.credentialScan.valueScan.findingsTruncated,
            heuristic: hardening.credentialScan.valueScan.heuristic,
          },
        },
        transformations: hardening.transformations.map((entry) => ({
          table: entry.table,
          present: entry.present,
          changedCount: entry.changedCount,
          changedRows: entry.changedRows.slice(),
        })),
        bytesBefore: hardening.bytesBefore,
        bytesAfter: hardening.bytesAfter,
        byteDelta: hardening.byteDelta,
      },
      runtime: {
        manifestSealDigest: runtimeManifestDigest,
        counts: runtimeCounts,
        durableJobCounts,
        outboxCounts,
        blockingControlCounts,
      },
      profileFiles: {
        restored: internal.meta.profile.files.length,
        bytes: profileBytes,
        modesPreserved: true,
        excludedFiles: internal.decrypted.excluded.length,
        skippedFiles: internal.meta.profile.skipped.length,
      },
      artifacts: {
        recoveryReport: {
          path: ISOLATED_RESTORE_REPORT_PATH,
          sha256: reportSha256,
          bytes: reportBytes.length,
        },
      },
    };
    // W581-F2: add the keyed HMAC authenticity claim over the unsigned tip
    // receipt + report SHA-256 + archive binding. The tag is computed before
    // `receiptHash` (which covers the tag) and stores only public descriptor
    // fields (scheme, HKDF info, random salt, tag) — never the passphrase or
    // derived key.
    const authenticity = buildRestoreEvidenceAuthenticity({
      passphrase,
      receipt: receipt2Unsigned,
      report: reportForHash,
      reportSha256,
    });
    const receipt2 = { ...receipt2Unsigned, authenticity };
    receipt2.receiptHash = hashReceipt(receipt2);

    writeReceiptChain(target, [receipt1, receipt2], reportBytes);
    const chain = verifyRestoreAuditChain({ targetDir: target });
    const keyedAuthenticity = verifyRestoreEvidenceAuthenticity({ targetDir: target, passphrase });
    if (keyedAuthenticity.ok !== true || keyedAuthenticity.authenticated !== true) {
      throw new IsolatedRestoreError(
        E.AUTHENTICITY_FAILED,
        'the restore could not authenticate its own keyed evidence with the supplied backup passphrase',
      );
    }
    // Fail closed: the manifest must verify against the state actually written
    // before the restore reports success (re-derives schema, tables, files and
    // runtime collections from the target).
    if (runtimeManifest !== null) verifyRestoreRuntimeManifest({ targetDir: target, passphrase });
    return {
      ok: true,
      outcome: reportBase.outcome,
      complete: schemaVerified,
      targetDir: target,
      liveDataDir: preflight.liveDataDir,
      archive: archiveEvidence,
      schema: schemaEvidence,
      recoveryTime: reportBase.recoveryTime,
      dataLoss,
      dataComparison,
      dataExclusions,
      steps,
      space: spaceObservation,
      securitySnapshot,
      accountEvidence,
      hardening,
      runtimeSnapshot,
      runtimeManifest,
      goalApprovalReconciliation,
      profileFiles: reportBase.profileFiles,
      report: reportBase,
      manifest: internal.manifest,
      receipts: {
        count: chain.count,
        tipEpoch: chain.tipEpoch,
        tipHash: chain.tipHash,
        path: ISOLATED_RESTORE_RECEIPTS_PATH,
        reportPath: ISOLATED_RESTORE_REPORT_PATH,
      },
    };
  } catch (error) {
    try { db?.close(); } catch { /* already closed */ }
    if (created) {
      try { rmSync(target, { recursive: true, force: true }); } catch { /* best effort */ }
    }
    throw error;
  }
}
