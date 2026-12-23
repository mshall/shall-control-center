// V10 R02 — account-scoped consent/revocation security model.
//
// This module is the genuine product source for the four restoreDrill account
// fields (accountId, consentEpoch, revocationEpoch, revoked[]) and for the
// sealed product-db account-evidence manifest (v2).
//
// Security properties (see migration 0069_v10_account_security.sql):
//   * Persistent, account-scoped state created by a versioned migration.
//   * Backfill (migration) and `ensureAccountSecurityState` create
//     consent_state='not_recorded', epochs 0. Consent is NEVER inferred from
//     legacy users, sessions, devices or any existing row.
//   * Only an explicit call to grantAccountConsent / withdrawAccountConsent /
//     revokeAccount / deleteAccount transitions consent or revocation. There is
//     no UI/route wiring in this module and no automatic transition call.
//   * consent_epoch and revocation_epoch are per-account monotonic counters;
//     the DB triggers reject regressions, immutable ids, terminal resurrection
//     and any DELETE/UPDATE of append-only revocation/audit rows.
//   * The state row (tombstone) is permanent. revoked/deleted are terminal.
//   * Every transition updates state + appends audit (and a revocation subject
//     for revocation transitions) in one SAVEPOINT transaction, then reads the
//     ledger back and validates the internal audit chain.
//   * Reads validate the ledger (epoch/audit arithmetic, state consistency,
//     revocation subjects). A damaged/missing ledger fails closed.
//
// Integrity is a SHA-256 consistency check (same mechanism as the runtime
// manifest and restore-audit chain), not a signature or host authentication. A
// fully consistent rewrite of the database cannot be detected by these hashes.

import { createHash, randomUUID } from 'node:crypto';
import { canonicalJson } from '../../shall-backup/src/encryptedBackup.js';

export const ACCOUNT_SECURITY_SCHEMA = 'shall.account-security.ledger.v1';
export const ACCOUNT_SECURITY_TABLES = Object.freeze({
  state: 'shall_account_security_state',
  revocation: 'shall_account_revocation',
  audit: 'shall_account_security_audit',
});
export const ACCOUNT_SECURITY_LIFECYCLE_STATES = Object.freeze([
  'active', 'suspended', 'disabled', 'revoked', 'deleted',
]);
export const ACCOUNT_SECURITY_CONSENT_STATES = Object.freeze([
  'not_recorded', 'granted', 'withdrawn',
]);
export const ACCOUNT_SECURITY_ACTIONS = Object.freeze([
  'consent_granted', 'consent_withdrawn', 'account_revoked', 'account_deleted',
]);
export const ACCOUNT_SECURITY_REVOCATION_REASONS = Object.freeze([
  'consent_withdrawn', 'account_revoked', 'account_deleted',
]);
export const ACCOUNT_SECURITY_TERMINAL_STATES = Object.freeze(['revoked', 'deleted']);

/** v2 product-source manifest (the w411 v1 caller-supplied schema stays distinct). */
export const ACCOUNT_SECURITY_MANIFEST_SCHEMA = 'shall.isolated-full-restore.account-manifest.v2';
export const ACCOUNT_SECURITY_MANIFEST_VERSION = 2;
export const ACCOUNT_SECURITY_MANIFEST_PROVENANCE = Object.freeze({
  evidenceSource: 'product-db',
  productModel: 'present',
});
export const ACCOUNT_SECURITY_EVIDENCE_SCHEMA = 'shall.isolated-full-restore.account-evidence.v1';
export const ACCOUNT_SECURITY_EVIDENCE_VERSION = 1;

export const ACCOUNT_SECURITY_ERROR_CODES = Object.freeze({
  INVALID_INPUT: 'ERR_ACCOUNT_SECURITY_INVALID_INPUT',
  SCHEMA_MISSING: 'ERR_ACCOUNT_SECURITY_SCHEMA_MISSING',
  ACCOUNT_NOT_FOUND: 'ERR_ACCOUNT_SECURITY_ACCOUNT_NOT_FOUND',
  LEDGER_INVALID: 'ERR_ACCOUNT_SECURITY_LEDGER_INVALID',
  LEDGER_MISSING: 'ERR_ACCOUNT_SECURITY_LEDGER_MISSING',
  CONSENT_NOT_RECORDED: 'ERR_ACCOUNT_SECURITY_CONSENT_NOT_RECORDED',
  CONSENT_WITHDRAWN: 'ERR_ACCOUNT_SECURITY_CONSENT_WITHDRAWN',
  CONSENT_NOT_GRANTED: 'ERR_ACCOUNT_SECURITY_CONSENT_NOT_GRANTED',
  ACCOUNT_REVOKED: 'ERR_ACCOUNT_SECURITY_ACCOUNT_REVOKED',
  ACCOUNT_DELETED: 'ERR_ACCOUNT_SECURITY_ACCOUNT_DELETED',
  CONFLICT: 'ERR_ACCOUNT_SECURITY_CONFLICT',
});

export class AccountSecurityError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'AccountSecurityError';
    this.code = code;
    this.details = details;
  }
}

const fail = (code, message, details) => { throw new AccountSecurityError(code, message, details); };
const sha256Hex = (value) => createHash('sha256').update(value).digest('hex');
const isPlainRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function requireText(value, field, max = 200) {
  if (typeof value !== 'string') fail(ACCOUNT_SECURITY_ERROR_CODES.INVALID_INPUT, `${field} must be text`, { field });
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > max) fail(ACCOUNT_SECURITY_ERROR_CODES.INVALID_INPUT, `${field} must be 1..${max} characters`, { field });
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) fail(ACCOUNT_SECURITY_ERROR_CODES.INVALID_INPUT, `${field} must not contain control characters`, { field });
  return trimmed;
}

function normalizeAt(value) {
  if (value === undefined || value === null) return new Date().toISOString();
  if (typeof value !== 'string' || value.trim().length === 0) {
    fail(ACCOUNT_SECURITY_ERROR_CODES.INVALID_INPUT, 'at must be a non-empty ISO-8601 string');
  }
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime())) fail(ACCOUNT_SECURITY_ERROR_CODES.INVALID_INPUT, 'at must be a valid date/time');
  return value;
}

function requireActor(value) {
  return requireText(value, 'actor', 200);
}

function requireDb(db) {
  if (!db || typeof db.prepare !== 'function' || typeof db.exec !== 'function') {
    fail(ACCOUNT_SECURITY_ERROR_CODES.INVALID_INPUT, 'db must be an open shall-store SQLite handle');
  }
}

function tableNames(db) {
  return new Set(db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
  ).all().map((row) => row.name));
}

/** True when all three ledger tables exist (false on pre-0069 schemas). */
export function hasAccountSecurityLedgerSchema(db) {
  requireDb(db);
  const names = tableNames(db);
  return names.has(ACCOUNT_SECURITY_TABLES.state)
    && names.has(ACCOUNT_SECURITY_TABLES.revocation)
    && names.has(ACCOUNT_SECURITY_TABLES.audit);
}

/** Sorted account ids with a security-state row ([] when the tables do not exist). */
export function listAccountSecurityAccountIds(db) {
  requireDb(db);
  if (!hasAccountSecurityLedgerSchema(db)) return [];
  return db.prepare(`SELECT account_id FROM ${ACCOUNT_SECURITY_TABLES.state} ORDER BY account_id`).all()
    .map((row) => String(row.account_id));
}

/** Deterministic revocation-subject refs derived from the account id and epoch. */
export function accountSecurityRevocationSubject(action, accountId, afterEpoch) {
  if (action === 'consent_withdrawn') return `consent:withdrawn:${accountId}:${afterEpoch}`;
  if (action === 'account_revoked') return `account:revoked:${accountId}:${afterEpoch}`;
  if (action === 'account_deleted') return `account:deleted:${accountId}:${afterEpoch}`;
  return null;
}

const HEX64 = /^[0-9a-f]{64}$/;

function normalizeAccountShape(account) {
  if (!isPlainRecord(account)) return { ok: false, problems: ['account_security_account_invalid'], account: null };
  const problems = [];
  const accountId = typeof account.accountId === 'string' && account.accountId.length > 0 ? account.accountId : null;
  if (accountId === null) problems.push('account_security_account_id_invalid');
  const { consentEpoch, revocationEpoch } = account;
  if (!Number.isSafeInteger(consentEpoch) || consentEpoch < 0) problems.push('account_security_consent_epoch_invalid');
  if (!Number.isSafeInteger(revocationEpoch) || revocationEpoch < 0) problems.push('account_security_revocation_epoch_invalid');
  const revoked = [];
  if (account.revoked !== undefined) {
    if (!Array.isArray(account.revoked)) {
      problems.push('account_security_revoked_invalid');
    } else {
      for (const item of account.revoked) {
        if (typeof item !== 'string' || item.length === 0) {
          problems.push('account_security_revoked_invalid');
          continue;
        }
        if (!revoked.includes(item)) revoked.push(item);
      }
    }
  }
  if (problems.length > 0) return { ok: false, problems: [...new Set(problems)], account: null };
  revoked.sort();
  return { ok: true, problems: [], account: { accountId, consentEpoch, revocationEpoch, revoked } };
}

/**
 * Read and validate one account's ledger from the actual DB rows.
 * Returns { ok, problems, ledger }. ledger is null unless every check passes.
 */
export function readAccountSecurityLedger(db, accountId) {
  requireDb(db);
  let id;
  try { id = requireText(accountId, 'accountId', 200); } catch (error) {
    return { ok: false, problems: ['account_security_account_id_invalid'], ledger: null, errorCode: error.code };
  }
  if (!hasAccountSecurityLedgerSchema(db)) {
    return { ok: false, problems: ['account_security_ledger_missing'], ledger: null };
  }
  let stateRow;
  let revocationRows;
  let auditRows;
  try {
    stateRow = db.prepare(`SELECT * FROM ${ACCOUNT_SECURITY_TABLES.state} WHERE account_id = ?`).get(id);
    revocationRows = db.prepare(
      `SELECT * FROM ${ACCOUNT_SECURITY_TABLES.revocation} WHERE account_id = ? ORDER BY subject_ref`,
    ).all(id).map((row) => ({ ...row }));
    auditRows = db.prepare(
      `SELECT * FROM ${ACCOUNT_SECURITY_TABLES.audit} WHERE account_id = ? ORDER BY rowid`,
    ).all(id).map((row) => ({ ...row }));
  } catch {
    return { ok: false, problems: ['account_security_ledger_invalid'], ledger: null };
  }
  if (!stateRow) return { ok: false, problems: ['account_security_state_missing'], ledger: null };
  stateRow = { ...stateRow };
  const problems = [];
  const invalid = (code) => { if (!problems.includes(code)) problems.push(code); };

  if (typeof stateRow.account_id !== 'string' || stateRow.account_id.length === 0 || stateRow.account_id !== id) {
    invalid('account_security_state_invalid');
  }
  if (!ACCOUNT_SECURITY_LIFECYCLE_STATES.includes(stateRow.lifecycle_state)) invalid('account_security_lifecycle_invalid');
  if (!ACCOUNT_SECURITY_CONSENT_STATES.includes(stateRow.consent_state)) invalid('account_security_consent_state_invalid');
  for (const field of ['consent_epoch', 'revocation_epoch', 'revision']) {
    if (!Number.isSafeInteger(stateRow[field]) || stateRow[field] < 0) invalid('account_security_state_invalid');
  }
  if (Number.isSafeInteger(stateRow.revision) && stateRow.revision < 1) invalid('account_security_state_invalid');
  if (typeof stateRow.updated_at !== 'string' || stateRow.updated_at.length === 0) invalid('account_security_state_invalid');

  for (const row of revocationRows) {
    if (typeof row.subject_ref !== 'string' || row.subject_ref.length === 0
      || typeof row.revoked_at !== 'string' || row.revoked_at.length === 0
      || !ACCOUNT_SECURITY_REVOCATION_REASONS.includes(row.reason_code)) {
      invalid('account_security_revocation_invalid');
    }
  }
  for (const row of auditRows) {
    if (typeof row.id !== 'string' || row.id.length === 0
      || typeof row.at !== 'string' || row.at.length === 0
      || typeof row.actor !== 'string' || row.actor.trim().length === 0
      || !ACCOUNT_SECURITY_ACTIONS.includes(row.action)
      || typeof row.detail_digest !== 'string' || !HEX64.test(row.detail_digest)) {
      invalid('account_security_audit_invalid');
      continue;
    }
    for (const field of ['consent_epoch_before', 'consent_epoch_after', 'revocation_epoch_before', 'revocation_epoch_after']) {
      if (!Number.isSafeInteger(row[field]) || row[field] < 0) invalid('account_security_audit_invalid');
    }
    for (const field of ['revision_before', 'revision_after']) {
      if (!Number.isSafeInteger(row[field]) || row[field] < 1) invalid('account_security_audit_invalid');
    }
    if (row.account_id !== id) invalid('account_security_audit_invalid');
  }
  if (problems.length > 0) return { ok: false, problems: [...new Set(problems)], ledger: null };

  // Internal arithmetic / chain validation. Starts from a fresh backfilled
  // state (epochs 0, revision 1, no audit rows).
  let consent = 0;
  let revocation = 0;
  let revision = 1;
  let previousConsentAction = null;
  let terminalFromAudit = null;
  let deleted = false;
  const expectedRevocations = new Map();
  for (const row of auditRows) {
    if (row.consent_epoch_before !== consent
      || row.revocation_epoch_before !== revocation
      || row.revision_before !== revision
      || row.revision_after !== revision + 1) {
      invalid('account_security_audit_chain_invalid');
      break;
    }
    const consentBefore = row.consent_epoch_before;
    const revocationBefore = row.revocation_epoch_before;
    if (row.action === 'consent_granted') {
      if (previousConsentAction === 'consent_granted') invalid('account_security_audit_chain_invalid');
      if (row.consent_epoch_after !== consentBefore + 1 || row.revocation_epoch_after !== revocationBefore) {
        invalid('account_security_audit_chain_invalid');
      }
      previousConsentAction = 'consent_granted';
    } else if (row.action === 'consent_withdrawn') {
      if (previousConsentAction !== 'consent_granted') invalid('account_security_audit_chain_invalid');
      if (row.consent_epoch_after !== consentBefore + 1 || row.revocation_epoch_after !== revocationBefore + 1) {
        invalid('account_security_audit_chain_invalid');
      }
      previousConsentAction = 'consent_withdrawn';
    } else if (row.action === 'account_revoked') {
      if (row.consent_epoch_after !== consentBefore || row.revocation_epoch_after !== revocationBefore + 1) {
        invalid('account_security_audit_chain_invalid');
      }
      if (terminalFromAudit !== null) invalid('account_security_audit_chain_invalid');
      terminalFromAudit = 'revoked';
    } else if (row.action === 'account_deleted') {
      if (row.consent_epoch_after !== consentBefore || row.revocation_epoch_after !== revocationBefore + 1) {
        invalid('account_security_audit_chain_invalid');
      }
      if (deleted) invalid('account_security_audit_chain_invalid');
      deleted = true;
      terminalFromAudit = 'deleted';
    }
    if (deleted && row.action !== 'account_deleted') invalid('account_security_audit_chain_invalid');
    if (ACCOUNT_SECURITY_ACTIONS.includes(row.action) && (row.action === 'consent_withdrawn' || row.action === 'account_revoked' || row.action === 'account_deleted')) {
      const subject = accountSecurityRevocationSubject(row.action, id, row.revocation_epoch_after);
      if (subject === null) invalid('account_security_audit_chain_invalid');
      else expectedRevocations.set(subject, row);
    }
    consent = row.consent_epoch_after;
    revocation = row.revocation_epoch_after;
    revision = row.revision_after;
  }
  if (problems.length === 0) {
    if (consent !== stateRow.consent_epoch) invalid('account_security_audit_chain_invalid');
    if (revocation !== stateRow.revocation_epoch) invalid('account_security_audit_chain_invalid');
    if (revision !== stateRow.revision) invalid('account_security_audit_chain_invalid');
  }

  const expectedConsentState = previousConsentAction === 'consent_granted' ? 'granted'
    : previousConsentAction === 'consent_withdrawn' ? 'withdrawn' : 'not_recorded';
  if (expectedConsentState !== stateRow.consent_state) invalid('account_security_consent_state_inconsistent');
  if (stateRow.consent_state === 'not_recorded' && stateRow.consent_epoch !== 0) invalid('account_security_consent_state_inconsistent');
  if (stateRow.consent_state !== 'not_recorded' && stateRow.consent_epoch < 1) invalid('account_security_consent_state_inconsistent');

  if (terminalFromAudit === 'deleted' && stateRow.lifecycle_state !== 'deleted') invalid('account_security_lifecycle_inconsistent');
  if (terminalFromAudit === 'revoked' && stateRow.lifecycle_state !== 'revoked' && stateRow.lifecycle_state !== 'deleted') {
    invalid('account_security_lifecycle_inconsistent');
  }
  if (terminalFromAudit === null && (stateRow.lifecycle_state === 'revoked' || stateRow.lifecycle_state === 'deleted')) {
    invalid('account_security_lifecycle_inconsistent');
  }
  if (auditRows.length > 0 && stateRow.updated_at !== auditRows[auditRows.length - 1].at) {
    invalid('account_security_audit_chain_invalid');
  }

  const actualRevocationSubjects = revocationRows.map((row) => row.subject_ref).sort();
  const expectedSubjects = [...expectedRevocations.keys()].sort();
  if (actualRevocationSubjects.length !== expectedSubjects.length
    || actualRevocationSubjects.some((subject, index) => subject !== expectedSubjects[index])) {
    invalid('account_security_revocation_set_inconsistent');
  } else {
    for (const row of revocationRows) {
      const audit = expectedRevocations.get(row.subject_ref);
      const reasonByAction = { consent_withdrawn: 'consent_withdrawn', account_revoked: 'account_revoked', account_deleted: 'account_deleted' };
      if (!audit || row.reason_code !== reasonByAction[audit.action] || row.revoked_at !== audit.at) {
        invalid('account_security_revocation_set_inconsistent');
        break;
      }
    }
  }
  if (problems.length > 0) return { ok: false, problems: [...new Set(problems)], ledger: null };

  const ledger = {
    schema: ACCOUNT_SECURITY_SCHEMA,
    accountId: id,
    lifecycleState: stateRow.lifecycle_state,
    consentState: stateRow.consent_state,
    consentEpoch: stateRow.consent_epoch,
    revocationEpoch: stateRow.revocation_epoch,
    revision: stateRow.revision,
    updatedAt: stateRow.updated_at,
    account: {
      accountId: id,
      consentEpoch: stateRow.consent_epoch,
      revocationEpoch: stateRow.revocation_epoch,
      revoked: revocationRows.map((row) => row.subject_ref).sort(),
    },
    stateRow,
    revocationRows,
    auditRows,
  };
  return { ok: true, problems: [], ledger };
}

/** Digests over the exact ledger rows plus restoreDrill-collector style row hashes. */
export function accountSecurityLedgerDigests(ledger) {
  if (!isPlainRecord(ledger) || !isPlainRecord(ledger.stateRow)
    || !Array.isArray(ledger.revocationRows) || !Array.isArray(ledger.auditRows)) {
    fail(ACCOUNT_SECURITY_ERROR_CODES.INVALID_INPUT, 'accountSecurityLedgerDigests requires a ledger from readAccountSecurityLedger');
  }
  const collectorRowHash = (row) => sha256Hex(JSON.stringify(row));
  return {
    stateDigest: sha256Hex(canonicalJson(ledger.stateRow)),
    revocationDigest: sha256Hex(canonicalJson(ledger.revocationRows)),
    auditDigest: sha256Hex(canonicalJson(ledger.auditRows)),
    ledgerDigest: sha256Hex(canonicalJson({
      accountId: ledger.accountId,
      stateRow: ledger.stateRow,
      revocationRows: ledger.revocationRows,
      auditRows: ledger.auditRows,
    })),
    stateRowHash: collectorRowHash(ledger.stateRow),
    revocationRowHashes: ledger.revocationRows.map(collectorRowHash),
    auditRowIds: ledger.auditRows.map((row) => String(row.id)),
    auditRowHashes: ledger.auditRows.map(collectorRowHash),
  };
}

/**
 * Build the sealed v2 account manifest for one side from validated ledger rows.
 * provenance product-db/present; SHA-256 seal over canonical JSON without seal.
 */
export function buildAccountSecurityManifest({ ledger, side, binding } = {}) {
  if (!isPlainRecord(ledger) || !isPlainRecord(ledger.account)) {
    fail(ACCOUNT_SECURITY_ERROR_CODES.INVALID_INPUT, 'buildAccountSecurityManifest requires a validated ledger');
  }
  if (side !== 'source' && side !== 'target') {
    fail(ACCOUNT_SECURITY_ERROR_CODES.INVALID_INPUT, 'side must be source or target');
  }
  if (!isPlainRecord(binding)) {
    fail(ACCOUNT_SECURITY_ERROR_CODES.INVALID_INPUT, 'binding must be a plain object');
  }
  const digests = accountSecurityLedgerDigests(ledger);
  const unsigned = {
    schema: ACCOUNT_SECURITY_MANIFEST_SCHEMA,
    version: ACCOUNT_SECURITY_MANIFEST_VERSION,
    provenance: { ...ACCOUNT_SECURITY_MANIFEST_PROVENANCE },
    side,
    accountId: ledger.accountId,
    account: {
      accountId: ledger.accountId,
      consentEpoch: ledger.consentEpoch,
      revocationEpoch: ledger.revocationEpoch,
      revoked: [...ledger.account.revoked],
    },
    ledger: {
      lifecycleState: ledger.lifecycleState,
      consentState: ledger.consentState,
      consentEpoch: ledger.consentEpoch,
      revocationEpoch: ledger.revocationEpoch,
      revision: ledger.revision,
      updatedAt: ledger.updatedAt,
      stateRows: 1,
      revocationRows: ledger.revocationRows.length,
      auditRows: ledger.auditRows.length,
      ...digests,
    },
    binding,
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
 * Pure v2 manifest check: schema/version, exact product-db provenance, side,
 * SHA-256 seal and account/ledger field consistency. Authoritative row
 * re-derivation is a separate step (isolatedRestoreService.verifyRestoreAccountEvidence).
 */
export function verifyAccountSecurityManifest(manifest, { side } = {}) {
  if (!isPlainRecord(manifest)) {
    return { ok: false, problems: ['account_manifest_v2_missing'], manifest: null, account: null };
  }
  const problems = [];
  if (manifest.schema !== ACCOUNT_SECURITY_MANIFEST_SCHEMA) problems.push('account_manifest_v2_schema_unknown');
  if (manifest.version !== ACCOUNT_SECURITY_MANIFEST_VERSION) problems.push('account_manifest_v2_version_unknown');
  const provenance = manifest.provenance;
  if (!isPlainRecord(provenance)
    || provenance.evidenceSource !== ACCOUNT_SECURITY_MANIFEST_PROVENANCE.evidenceSource
    || provenance.productModel !== ACCOUNT_SECURITY_MANIFEST_PROVENANCE.productModel) {
    problems.push('account_manifest_v2_provenance_invalid');
  }
  if (manifest.side !== 'source' && manifest.side !== 'target') problems.push('account_manifest_v2_side_invalid');
  else if (side !== undefined && manifest.side !== side) problems.push('account_manifest_v2_side_mismatch');
  const seal = manifest.seal;
  if (!isPlainRecord(seal) || seal.algorithm !== 'sha256' || seal.canonicalization !== 'canonicalJson'
    || typeof seal.digest !== 'string' || !HEX64.test(seal.digest)) {
    problems.push('account_manifest_v2_seal_invalid');
  } else {
    const { seal: ignoredSeal, ...unsigned } = manifest;
    void ignoredSeal;
    if (sha256Hex(canonicalJson(unsigned)) !== seal.digest) problems.push('account_manifest_v2_seal_mismatch');
  }
  const normalized = normalizeAccountShape(manifest.account);
  problems.push(...normalized.problems);
  if (normalized.account) {
    if (manifest.accountId !== normalized.account.accountId) problems.push('account_manifest_v2_account_id_mismatch');
    if (manifest.accountId !== undefined && (typeof manifest.accountId !== 'string' || manifest.accountId.length === 0)) {
      problems.push('account_manifest_v2_account_id_invalid');
    }
  }
  const ledger = manifest.ledger;
  if (!isPlainRecord(ledger)) {
    problems.push('account_manifest_v2_ledger_invalid');
  } else {
    if (!ACCOUNT_SECURITY_LIFECYCLE_STATES.includes(ledger.lifecycleState)) problems.push('account_manifest_v2_ledger_invalid');
    if (!ACCOUNT_SECURITY_CONSENT_STATES.includes(ledger.consentState)) problems.push('account_manifest_v2_ledger_invalid');
    for (const field of ['consentEpoch', 'revocationEpoch', 'revision', 'stateRows', 'revocationRows', 'auditRows']) {
      if (!Number.isSafeInteger(ledger[field]) || ledger[field] < 0) problems.push('account_manifest_v2_ledger_invalid');
    }
    if (ledger.stateRows !== 1) problems.push('account_manifest_v2_ledger_invalid');
    if (normalized.account) {
      if (ledger.consentEpoch !== normalized.account.consentEpoch
        || ledger.revocationEpoch !== normalized.account.revocationEpoch
        || ledger.revocationRows !== normalized.account.revoked.length) {
        problems.push('account_manifest_v2_ledger_invalid');
      }
    }
    for (const field of ['stateDigest', 'revocationDigest', 'auditDigest', 'ledgerDigest', 'stateRowHash']) {
      if (typeof ledger[field] !== 'string' || !HEX64.test(ledger[field])) problems.push('account_manifest_v2_ledger_invalid');
    }
    for (const field of ['revocationRowHashes', 'auditRowHashes']) {
      if (!Array.isArray(ledger[field]) || ledger[field].some((hash) => typeof hash !== 'string' || !HEX64.test(hash))) {
        problems.push('account_manifest_v2_ledger_invalid');
      }
    }
    if (!Array.isArray(ledger.auditRowIds) || ledger.auditRowIds.some((id) => typeof id !== 'string' || id.length === 0)) {
      problems.push('account_manifest_v2_ledger_invalid');
    }
  }
  const unique = [...new Set(problems)];
  return {
    ok: unique.length === 0,
    problems: unique,
    manifest: unique.length === 0 ? manifest : null,
    account: unique.length === 0 ? normalized.account : null,
  };
}

function requireExistingState(db, accountId) {
  if (!hasAccountSecurityLedgerSchema(db)) {
    fail(ACCOUNT_SECURITY_ERROR_CODES.SCHEMA_MISSING, 'account security ledger tables are not present; apply migration 0069');
  }
  const read = readAccountSecurityLedger(db, accountId);
  if (!read.ok) {
    if (read.problems.includes('account_security_state_missing')) {
      fail(ACCOUNT_SECURITY_ERROR_CODES.LEDGER_MISSING, 'no account security state exists for the account', { accountId, problems: read.problems });
    }
    fail(ACCOUNT_SECURITY_ERROR_CODES.LEDGER_INVALID, 'account security ledger is invalid', { accountId, problems: read.problems });
  }
  return read.ledger;
}

function withSavepoint(db, fn) {
  const name = 'shall_account_security_tx';
  db.exec(`SAVEPOINT ${name}`);
  try {
    const result = fn();
    db.exec(`RELEASE ${name}`);
    return result;
  } catch (error) {
    try {
      db.exec(`ROLLBACK TO ${name}`);
      db.exec(`RELEASE ${name}`);
    } catch { /* the original error wins */ }
    throw error;
  }
}

function auditDetailDigest(accountId, action, actor) {
  return sha256Hex(canonicalJson({ accountId, action, actor }));
}

function insertAudit(db, {
  accountId, actor, at, action,
  consentBefore, consentAfter, revocationBefore, revocationAfter, revisionBefore, revisionAfter,
}) {
  const id = `asa_${randomUUID()}`;
  db.prepare(`INSERT INTO ${ACCOUNT_SECURITY_TABLES.audit}
    (id, at, account_id, actor, action,
     consent_epoch_before, consent_epoch_after, revocation_epoch_before, revocation_epoch_after,
     revision_before, revision_after, detail_digest)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    id, at, accountId, actor, action,
    consentBefore, consentAfter, revocationBefore, revocationAfter,
    revisionBefore, revisionAfter, auditDetailDigest(accountId, action, actor),
  );
  return id;
}

/**
 * Create the default `not_recorded` state row for an account (never consent).
 * Idempotent: an existing ledger row is left untouched. Used by new-account
 * creation paths after migration 0069 and by explicit transitions.
 */
export function ensureAccountSecurityState(db, { accountId, at } = {}) {
  requireDb(db);
  const id = requireText(accountId, 'accountId', 200);
  if (!hasAccountSecurityLedgerSchema(db)) {
    fail(ACCOUNT_SECURITY_ERROR_CODES.SCHEMA_MISSING, 'account security ledger tables are not present; apply migration 0069');
  }
  const account = db.prepare('SELECT id, status, updated_at FROM shall_accounts WHERE id = ?').get(id);
  if (!account) fail(ACCOUNT_SECURITY_ERROR_CODES.ACCOUNT_NOT_FOUND, 'account not found', { accountId: id });
  const existing = db.prepare(`SELECT account_id FROM ${ACCOUNT_SECURITY_TABLES.state} WHERE account_id = ?`).get(id);
  if (existing) {
    return { created: false, ledger: requireExistingState(db, id) };
  }
  const lifecycle = account.status === 'suspended' ? 'suspended' : account.status === 'disabled' ? 'disabled' : 'active';
  const updatedAt = at === undefined || at === null
    ? (typeof account.updated_at === 'string' && account.updated_at.length > 0 ? account.updated_at : new Date().toISOString())
    : normalizeAt(at);
  db.prepare(`INSERT INTO ${ACCOUNT_SECURITY_TABLES.state}
    (account_id, lifecycle_state, consent_state, consent_epoch, revocation_epoch, revision, updated_at)
    VALUES (?,?,?,?,?,?,?)`).run(id, lifecycle, 'not_recorded', 0, 0, 1, updatedAt);
  return { created: true, ledger: requireExistingState(db, id) };
}

/**
 * Explicit owner/server action: record granted consent and advance consent_epoch.
 * Refuses terminal accounts and duplicate grants (no double increment).
 */
export function grantAccountConsent(db, { accountId, actor, at } = {}) {
  requireDb(db);
  const id = requireText(accountId, 'accountId', 200);
  const who = requireActor(actor);
  const when = normalizeAt(at);
  return withSavepoint(db, () => {
    const state = db.prepare(`SELECT * FROM ${ACCOUNT_SECURITY_TABLES.state} WHERE account_id = ?`).get(id);
    if (!state) {
      if (!hasAccountSecurityLedgerSchema(db)) fail(ACCOUNT_SECURITY_ERROR_CODES.SCHEMA_MISSING, 'account security ledger tables are not present; apply migration 0069');
      ensureAccountSecurityState(db, { accountId: id, at: when });
    }
    const current = requireExistingState(db, id);
    if (current.lifecycleState === 'revoked' || current.lifecycleState === 'deleted') {
      fail(current.lifecycleState === 'deleted' ? ACCOUNT_SECURITY_ERROR_CODES.ACCOUNT_DELETED : ACCOUNT_SECURITY_ERROR_CODES.ACCOUNT_REVOKED,
        'a revoked/deleted account cannot be granted consent', { accountId: id, lifecycleState: current.lifecycleState });
    }
    if (current.consentState === 'granted') {
      fail(ACCOUNT_SECURITY_ERROR_CODES.CONFLICT, 'consent is already granted; duplicate grants are refused', { accountId: id });
    }
    const consentAfter = current.consentEpoch + 1;
    const revisionAfter = current.revision + 1;
    insertAudit(db, {
      accountId: id, actor: who, at: when, action: 'consent_granted',
      consentBefore: current.consentEpoch, consentAfter,
      revocationBefore: current.revocationEpoch, revocationAfter: current.revocationEpoch,
      revisionBefore: current.revision, revisionAfter,
    });
    db.prepare(`UPDATE ${ACCOUNT_SECURITY_TABLES.state}
      SET consent_state = 'granted', consent_epoch = ?, revision = ?, updated_at = ?
      WHERE account_id = ?`).run(consentAfter, revisionAfter, when, id);
    return requireExistingState(db, id);
  });
}

/**
 * Explicit owner/server action: withdraw consent, advance consent_epoch and
 * revocation_epoch, append a consent:withdrawn:<account>:<epoch> subject and an
 * audit row. Terminal accounts cannot withdraw (they are already revoked).
 */
export function withdrawAccountConsent(db, { accountId, actor, at } = {}) {
  requireDb(db);
  const id = requireText(accountId, 'accountId', 200);
  const who = requireActor(actor);
  const when = normalizeAt(at);
  return withSavepoint(db, () => {
    const current = requireExistingState(db, id);
    if (current.lifecycleState === 'revoked' || current.lifecycleState === 'deleted') {
      fail(current.lifecycleState === 'deleted' ? ACCOUNT_SECURITY_ERROR_CODES.ACCOUNT_DELETED : ACCOUNT_SECURITY_ERROR_CODES.ACCOUNT_REVOKED,
        'a revoked/deleted account has no grantable consent to withdraw', { accountId: id, lifecycleState: current.lifecycleState });
    }
    if (current.consentState !== 'granted') {
      fail(ACCOUNT_SECURITY_ERROR_CODES.CONFLICT, 'only granted consent can be withdrawn', { accountId: id, consentState: current.consentState });
    }
    const consentAfter = current.consentEpoch + 1;
    const revocationAfter = current.revocationEpoch + 1;
    const revisionAfter = current.revision + 1;
    insertAudit(db, {
      accountId: id, actor: who, at: when, action: 'consent_withdrawn',
      consentBefore: current.consentEpoch, consentAfter,
      revocationBefore: current.revocationEpoch, revocationAfter,
      revisionBefore: current.revision, revisionAfter,
    });
    db.prepare(`INSERT INTO ${ACCOUNT_SECURITY_TABLES.revocation}
      (account_id, subject_ref, revoked_at, reason_code) VALUES (?,?,?,?)`).run(
      id, accountSecurityRevocationSubject('consent_withdrawn', id, revocationAfter), when, 'consent_withdrawn',
    );
    db.prepare(`UPDATE ${ACCOUNT_SECURITY_TABLES.state}
      SET consent_state = 'withdrawn', consent_epoch = ?, revocation_epoch = ?, revision = ?, updated_at = ?
      WHERE account_id = ?`).run(consentAfter, revocationAfter, revisionAfter, when, id);
    return requireExistingState(db, id);
  });
}

/**
 * Explicit owner/server action: terminal revocation. Advances revocation_epoch,
 * appends an account-revoked subject/audit row and mirrors disabled into
 * shall_accounts (so first-party session creation cannot treat it as active).
 * The security ledger, not the legacy status projection, is authoritative.
 */
export function revokeAccount(db, { accountId, actor, at } = {}) {
  requireDb(db);
  const id = requireText(accountId, 'accountId', 200);
  const who = requireActor(actor);
  const when = normalizeAt(at);
  return withSavepoint(db, () => {
    const current = requireExistingState(db, id);
    if (current.lifecycleState === 'deleted') {
      fail(ACCOUNT_SECURITY_ERROR_CODES.ACCOUNT_DELETED, 'a deleted account is terminal', { accountId: id });
    }
    if (current.lifecycleState === 'revoked') {
      fail(ACCOUNT_SECURITY_ERROR_CODES.CONFLICT, 'account is already revoked', { accountId: id });
    }
    const revocationAfter = current.revocationEpoch + 1;
    const revisionAfter = current.revision + 1;
    insertAudit(db, {
      accountId: id, actor: who, at: when, action: 'account_revoked',
      consentBefore: current.consentEpoch, consentAfter: current.consentEpoch,
      revocationBefore: current.revocationEpoch, revocationAfter,
      revisionBefore: current.revision, revisionAfter,
    });
    db.prepare(`INSERT INTO ${ACCOUNT_SECURITY_TABLES.revocation}
      (account_id, subject_ref, revoked_at, reason_code) VALUES (?,?,?,?)`).run(
      id, accountSecurityRevocationSubject('account_revoked', id, revocationAfter), when, 'account_revoked',
    );
    db.prepare(`UPDATE ${ACCOUNT_SECURITY_TABLES.state}
      SET lifecycle_state = 'revoked', revocation_epoch = ?, revision = ?, updated_at = ?
      WHERE account_id = ?`).run(revocationAfter, revisionAfter, when, id);
    try {
      db.prepare("UPDATE shall_accounts SET status = 'disabled', updated_at = ? WHERE id = ? AND status <> 'disabled'").run(when, id);
    } catch { /* the account row may already be excluded/absent in an isolated copy */ }
    return requireExistingState(db, id);
  });
}

/**
 * Explicit owner/server action: terminal deletion before the account is
 * terminal. A revoked account is already terminal (its session is disabled by
 * the first-party gate and the lifecycle cannot be promoted again), so
 * revoked -> deleted is refused. Delete directly from a non-terminal state.
 */
export function deleteAccount(db, { accountId, actor, at } = {}) {
  requireDb(db);
  const id = requireText(accountId, 'accountId', 200);
  const who = requireActor(actor);
  const when = normalizeAt(at);
  return withSavepoint(db, () => {
    const current = requireExistingState(db, id);
    if (current.lifecycleState === 'deleted') {
      fail(ACCOUNT_SECURITY_ERROR_CODES.ACCOUNT_DELETED, 'account is already deleted', { accountId: id });
    }
    if (current.lifecycleState === 'revoked') {
      fail(ACCOUNT_SECURITY_ERROR_CODES.ACCOUNT_REVOKED, 'a revoked account is terminal; deletion is not available after revocation', { accountId: id });
    }
    const revocationAfter = current.revocationEpoch + 1;
    const revisionAfter = current.revision + 1;
    insertAudit(db, {
      accountId: id, actor: who, at: when, action: 'account_deleted',
      consentBefore: current.consentEpoch, consentAfter: current.consentEpoch,
      revocationBefore: current.revocationEpoch, revocationAfter,
      revisionBefore: current.revision, revisionAfter,
    });
    db.prepare(`INSERT INTO ${ACCOUNT_SECURITY_TABLES.revocation}
      (account_id, subject_ref, revoked_at, reason_code) VALUES (?,?,?,?)`).run(
      id, accountSecurityRevocationSubject('account_deleted', id, revocationAfter), when, 'account_deleted',
    );
    db.prepare(`UPDATE ${ACCOUNT_SECURITY_TABLES.state}
      SET lifecycle_state = 'deleted', revocation_epoch = ?, revision = ?, updated_at = ?
      WHERE account_id = ?`).run(revocationAfter, revisionAfter, when, id);
    try {
      db.prepare("UPDATE shall_accounts SET status = 'disabled', updated_at = ? WHERE id = ? AND status <> 'disabled'").run(when, id);
    } catch { /* the account row may already be excluded/absent in an isolated copy */ }
    return requireExistingState(db, id);
  });
}
