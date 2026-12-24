// V10 R02 / SW-575 — owner-only isolated restore readiness / preview / apply wiring.
//
// This is the runtime wiring lane for the existing additive isolated restore
// service (isolatedRestoreService.js) and its evidence adapter
// (restoreEvidenceAdapter.js). It adds NO restore logic of its own:
//
//   GET  /api/v1/v7/restore/readiness  read-only capability + source facts
//   POST /api/v1/v7/restore/preview    verify archive + preflight a NEW target
//   POST /api/v1/v7/restore/apply      explicit confirm + preview digest → restore
//
// Safety contract (all enforced here and re-enforced by the service):
//   - owner-only: the handler validates the verified session context and
//     requires isOwner(authContext) === true; the central auth gate already
//     rejects signed-out (401) and signed-in non-owner (403) callers.
//   - no request spoof: paths/passphrase are read only from the explicit JSON
//     request body. Query strings, headers and path params are never read and
//     cannot select an archive, target, owner, account, clock or passphrase.
//   - fail closed: preview is required and returns a single-use, expiring
//     previewDigest bound to archive sha256/backupId + canonical target path +
//     resolved archive path + account scope. apply requires confirm:true AND
//     that digest; replay, expiry, or a changed archive/target/account refuses.
//   - new isolated target only: preview preflights with the service's
//     preflightIsolatedRestoreTarget (target must not exist, must be outside
//     the live data directory, parent must exist) and apply re-checks it.
//   - live source at rest: the runtime's SQLite store is WAL-mode. The service
//     reads source evidence with an immutable connection, so apply performs one
//     explicit WAL checkpoint on the server-owned db handle and verifies there
//     is no non-empty -wal/-journal before it reads source manifests. If the
//     checkpoint is busy the request fails closed before any target is created.
//   - secrets: passphrases are used only for the service call, never logged,
//     never returned, never put in state/URL, and the response bodies are
//     built from explicit allow-listed scalar fields (no filesystem paths, no
//     raw service error details).
//   - honest verdict: apply maps the real service report/receipts/account
//     evidence into the product restoreDrill evaluator
//     (evaluateServiceRestoreEvidence). A missing/unverified account ledger
//     stays `blocked` with account_manifest_missing (no pass claimed); a pass
//     is only reported when the evaluator returns pass with zero blockers.
//   - nothing starts: no scheduler, executor, watchdog, server, job, timer or
//     child process is started or restarted, and the restored copy is not
//     activated after the restore.
//
// Imports of sibling workspace packages are relative on purpose so a worktree
// always tests its own copy of shall-backup/shall-store.

import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { canonicalJson } from '../../../packages/shall-backup/src/encryptedBackup.js';
import {
  ISOLATED_RESTORE_ERROR_CODES,
  ISOLATED_RESTORE_RECEIPTS_PATH,
  preflightIsolatedRestoreTarget,
  restoreFullDatabaseBackup,
  verifyFullDatabaseBackup,
  verifyRestoreAccountEvidence,
  verifyRestoreAuditChain,
  verifyRestoreRuntimeManifest,
} from './isolatedRestoreService.js';
import {
  collectRestoreDrillManifest,
  evaluateServiceRestoreEvidence,
} from './restoreEvidenceAdapter.js';

export const V7_RESTORE_SCHEMA = 'shall.v7IsolatedRestore.v1';
export const V7_RESTORE_VERSION = 1;
export const V7_RESTORE_READINESS_PATH = '/api/v1/v7/restore/readiness';
export const V7_RESTORE_PREVIEW_PATH = '/api/v1/v7/restore/preview';
export const V7_RESTORE_APPLY_PATH = '/api/v1/v7/restore/apply';
export const V7_RESTORE_PREVIEW_TTL_MS = 10 * 60 * 1000;
export const V7_RESTORE_MAX_PREVIEWS = 32;
export const V7_RESTORE_SOURCE_PROFILE_ID = 'v7-isolated-restore-source';
export const V7_RESTORE_TARGET_PROFILE_ID = 'v7-isolated-restore-target';

export const V7_RESTORE_ERROR_CODES = Object.freeze({
  authRequired: 'auth/not-signed-in',
  authInvalid: 'auth/invalid-context',
  notOwner: 'authz/route-not-wired',
  methodNotAllowed: 'restore/method-not-allowed',
  invalidBody: 'restore/invalid-body',
  invalidInput: 'restore/invalid-input',
  confirmationRequired: 'restore/confirmation-required',
  previewRequired: 'restore/preview-required',
  previewStale: 'restore/preview-stale',
  previewMismatch: 'restore/preview-mismatch',
  credentialShapedValue: 'restore/credential-shaped-value',
  internalError: 'restore/internal-error',
});

const E = ISOLATED_RESTORE_ERROR_CODES;
const R = V7_RESTORE_ERROR_CODES;

/**
 * Fixed, content-free limits. The restoreDrill verdict returned by apply is a
 * real product evaluator result over real service receipts, but it is NOT an
 * R02 qualification, independent acceptance or evidence for a release.
 */
export const V7_RESTORE_LIMITATIONS = Object.freeze([
  'Owner-only: requires a verified signed-in instance-owner session; signed-out callers get 401 and other signed-in accounts get 403.',
  'Isolated copy only: the target directory must be brand new and outside the live data directory. This route never replaces, merges into or promotes into the live SQLite database or profile files.',
  'Nothing is started after the restore: no scheduler, executor, watchdog, server, job or timer is started or restarted, and the restored copy is not activated.',
  'Preview authenticates the archive and validates the candidate target without creating it. Recovery time is measured only by apply; account evidence is verified only by apply.',
  'Apply checkpoints the live SQLite WAL on the server-owned connection so the service immutable reader sees committed rows, then re-checks that no non-empty -wal/-journal remains. If the checkpoint is busy the request fails closed before any target is created. The checkpoint does not change logical rows.',
  'Paths and passphrase are accepted only from the explicit JSON request body, never from query/header/path parameters, and are never logged or returned. Responses omit filesystem paths and raw service error details.',
  'Apply requires confirm:true plus a single-use previewDigest bound to the previewed archive sha256/backupId, canonical target and account scope. Missing, expired, replayed or mismatched previews are refused.',
  'The verdict is the real restoreDrill evaluator result over the service report, receipt chain, runtime manifest and product-db account evidence. A missing or unverifiable account ledger stays blocked with honest blockers; no pass is claimed while blocked.',
  'A pass verdict is NOT an R02/R05 qualification, independent acceptance or release evidence. restoreDrill seals are unkeyed SHA-256 consistency checks and this surface does not start or qualify the restored runtime.',
  'The live source must be the runtime database file directly inside the live data directory (the service derives its source path from the archive metadata file name). Readiness reports a blocker when that is not the case.',
]);

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const sha256Hex = (text) => createHash('sha256').update(String(text), 'utf8').digest('hex');
const nowMsFrom = (now) => {
  let value;
  try { value = typeof now === 'function' ? now() : now; } catch { value = undefined; }
  const ms = value instanceof Date ? value.getTime() : Number(value);
  return Number.isFinite(ms) ? ms : Date.now();
};
const iso = (ms) => new Date(ms).toISOString();

export class V7RestoreWiringError extends Error {
  constructor(code, message, status = 400, extra = {}) {
    super(message);
    this.name = 'V7RestoreWiringError';
    this.code = code;
    this.status = status;
    this.extra = isRecord(extra) ? extra : {};
  }
}

// --- safe service error mapping -------------------------------------------
// Raw IsolatedRestoreError messages may include filesystem paths or other
// request-derived text. The route returns only the stable code and a fixed
// message; no `details` from the service are forwarded.
const SAFE_SERVICE_MESSAGES = Object.freeze({
  [E.CONFIRM_REQUIRED]: 'explicit confirmation is required',
  [E.TARGET_REQUIRED]: 'targetDir is required',
  [E.TARGET_EXISTS]: 'the target directory already exists; choose a new directory',
  [E.TARGET_NOT_ISOLATED]: 'the target directory must be outside the live data directory',
  [E.TARGET_PARENT_INVALID]: 'the target parent directory must already exist and be a directory',
  [E.INVALID_INPUT]: 'the restore input is invalid or the archive is not an encrypted full-database archive',
  [E.SOURCE_INVALID]: 'the live data directory or its database file is unavailable',
  [E.SOURCE_NOT_AT_REST]: 'the live database has pending WAL/journal state and could not be checkpointed safely',
  [E.ARCHIVE_NOT_FULL_DATABASE]: 'the archive is not an encrypted isolated full-database archive',
  [E.ARCHIVE_CONTAINS_SECRET_PATH]: 'the archive contains a secret path that must not be restored',
  [E.ARCHIVE_META_MISMATCH]: 'the archive metadata does not match its payload',
  [E.DB_INTEGRITY_FAILED]: 'the archived or restored database failed its integrity check',
  [E.DB_FOREIGN_KEY_VIOLATION]: 'the archived or restored database failed its foreign-key check',
  [E.DB_INTEGRITY_MISMATCH]: 'the restored database does not match the archive',
  [E.EXCLUDED_TABLE_NOT_EMPTY]: 'a policy-excluded table was not empty after sanitization',
  [E.SCHEMA_MISMATCH]: 'the restored schema does not match the expected migration chain',
  [E.MIGRATION_FAILED]: 'the restored database could not be migrated',
  [E.DATA_MISMATCH]: 'the restored data does not match the archived snapshot',
  [E.SECURITY_EPOCH_STALE]: 'the archive security epochs are stale relative to the live source',
  [E.INSUFFICIENT_SPACE]: 'there is not enough free space for the restore target',
  [E.PROFILE_MISMATCH]: 'the restored profile files do not match the archive',
  [E.AUDIT_TAMPERED]: 'the restore audit receipt chain failed verification',
  [E.RUNTIME_MANIFEST_TAMPERED]: 'the restored runtime manifest failed verification',
  [E.AUTHENTICITY_FAILED]: 'the keyed restore evidence authenticity tag did not verify (wrong backup passphrase or tampered evidence)',
  [E.AUTHENTICITY_TAMPERED]: 'the keyed restore evidence authenticity claim is malformed or detached',
  [E.AUTHENTICITY_UNKEYED]: 'the restore evidence is legacy unkeyed SHA-256 consistency-only and has no keyed authenticity claim',
  [E.CREDENTIAL_VALUE_DETECTED]: 'the archive contains credential-shaped values that must not be restored',
  [E.CREDENTIAL_VALUE_SCAN_LIMIT_EXCEEDED]: 'the credential value scan exceeded its bounded limit; refusing to restore without a complete scan',
  [E.CREDENTIAL_VALUE_SCAN_FAILED]: 'the credential value scan could not complete; refusing to restore',
  [E.ACCOUNT_EVIDENCE_TAMPERED]: 'the product-db account evidence failed verification',
  [E.ACCOUNT_SECURITY_SCOPE_REQUIRED]: 'the archive holds more than one account; an explicit accountId is required',
  [E.ACCOUNT_SECURITY_SCOPE_MISMATCH]: 'the accountId is not part of the archive/source account security scope',
  [E.ACCOUNT_SECURITY_LEDGER_MISSING]: 'the account security ledger is missing; the restore cannot be account-verified',
  [E.ACCOUNT_SECURITY_LEDGER_INVALID]: 'the account security ledger is invalid',
  [E.ACCOUNT_SECURITY_CONSENT_REQUIRED]: 'the account consent ledger is not granted on both sides',
  [E.ACCOUNT_SECURITY_NOT_ACTIVE]: 'the account lifecycle is not active',
  [E.ACCOUNT_SECURITY_REVOKED]: 'the account is revoked (terminal)',
  [E.ACCOUNT_SECURITY_DELETED]: 'the account is deleted (terminal)',
  [E.ACCOUNT_SECURITY_EPOCH_REGRESSED]: 'the archive consent/revocation epoch is older than the live source',
  [E.ACCOUNT_SECURITY_EPOCH_MISMATCH]: 'the archive consent/revocation epoch does not match the live source',
  [E.ACCOUNT_SECURITY_REVOCATION_LOST]: 'the archive lost a revocation subject still present in the live source',
  [E.ACCOUNT_SECURITY_LEDGER_MISMATCH]: 'the archive and live source account security ledgers differ',
  [E.ACCOUNT_SECURITY_TARGET_MISMATCH]: 'the restored target account security ledger differs from the archive',
  ERR_BACKUP_AUTH_FAILED: 'the archive could not be authenticated with the supplied passphrase',
  ERR_BACKUP_TRUNCATED: 'the archive is truncated',
  ERR_BACKUP_MALFORMED: 'the archive is malformed',
  ERR_BACKUP_UNSAFE_PATH: 'the archive contains an unsafe path',
  ERR_BACKUP_TOO_LARGE: 'the archive exceeds the supported size limit',
  ERR_BACKUP_SCHEMA_UNSUPPORTED: 'the archive schema version is not supported',
});

function statusForServiceCode(code) {
  if (code === E.CONFIRM_REQUIRED || code === E.TARGET_EXISTS) return 409;
  if (code === E.TARGET_NOT_ISOLATED || code === E.TARGET_PARENT_INVALID) return 400;
  if (code === E.SOURCE_NOT_AT_REST) return 409;
  if (code === E.CREDENTIAL_VALUE_DETECTED) return 409;
  if (typeof code === 'string' && code.startsWith('ERR_RESTORE_ACCOUNT_SECURITY')) return 409;
  if (code === E.SECURITY_EPOCH_STALE) return 409;
  if (code === E.AUTHENTICITY_FAILED || code === E.AUTHENTICITY_TAMPERED || code === E.AUTHENTICITY_UNKEYED) return 409;
  if (typeof code === 'string' && (code.startsWith('ERR_RESTORE_') || code.startsWith('ERR_BACKUP_'))) return 400;
  return 500;
}

function serviceError(error) {
  if (error instanceof V7RestoreWiringError) return error;
  const code = isRecord(error) && typeof error.code === 'string' && error.code.length > 0
    ? error.code
    : 'restore/service-error';
  const safe = SAFE_SERVICE_MESSAGES[code] ?? 'the isolated restore service refused the request';
  return new V7RestoreWiringError(code, safe, statusForServiceCode(code));
}

function wiringError(code, message, status) {
  return new V7RestoreWiringError(code, message, status);
}

// Preview/apply must not present a credential-bearing archive as safe to
// restore. The service's content scan names only table/column/JSON path/kind;
// this forwards that redacted summary (never a matched value) as a structured
// refusal with no previewDigest, so apply cannot proceed.
function assertCredentialScanSafe(verified) {
  const scan = isRecord(verified) && isRecord(verified.credentialScan) ? verified.credentialScan : null;
  // Defense-in-depth (W639-F7): only a scan explicitly reporting ok:true is
  // safe. A missing, non-object or non-ok scan must fail closed exactly like a
  // finding — the shipped service always returns the scan, but the seam must
  // not treat its absence as safe.
  if (scan !== null && scan.ok === true) return;
  const findings = scan !== null && Array.isArray(scan.findings) ? scan.findings : [];
  const count = scan !== null && Number.isFinite(scan.findingCount) ? scan.findingCount : findings.length;
  const locations = findings.slice(0, 5).map((finding) => {
    const table = isRecord(finding) && typeof finding.table === 'string' ? finding.table : 'unknown-table';
    const column = isRecord(finding) && typeof finding.column === 'string' ? finding.column : 'unknown-column';
    const path = isRecord(finding) && typeof finding.path === 'string' && finding.path.length > 0 ? ` ${finding.path}` : '';
    const kind = isRecord(finding) && typeof finding.kind === 'string' ? finding.kind : 'credential-shape';
    return `${table}.${column}${path} [${kind}]`;
  });
  let message;
  if (scan === null) {
    message = 'the archive verification did not report a credential value scan; refusing to preview or restore without a safe scan (fail closed)';
  } else if (count > 0) {
    message = `the archive contains ${count} credential-shaped value(s) at ${locations.join(', ') || 'restored data'}; refusing to preview or restore credential material (matched values are not echoed)`;
  } else {
    message = 'the archive credential value scan did not complete cleanly (ok is not true); refusing to preview or restore without a safe scan (fail closed)';
  }
  throw new V7RestoreWiringError(R.credentialShapedValue, message, 409, {
    blockers: [{ code: R.credentialShapedValue, message }],
    credentialScan: {
      schema: scan !== null && typeof scan.schema === 'string' ? scan.schema : null,
      ok: false,
      complete: scan !== null && scan.complete === true,
      findingCount: count,
      findings: findings.slice(0, 12).map((finding) => ({
        table: isRecord(finding) && typeof finding.table === 'string' ? finding.table : null,
        column: isRecord(finding) && typeof finding.column === 'string' ? finding.column : null,
        rowRef: isRecord(finding) && (typeof finding.rowRef === 'number' || typeof finding.rowRef === 'string') ? finding.rowRef : null,
        path: isRecord(finding) && typeof finding.path === 'string' ? finding.path : null,
        kind: isRecord(finding) && typeof finding.kind === 'string' ? finding.kind : null,
      })),
      findingsTruncated: scan !== null && (scan.findingsTruncated === true || count > Math.min(findings.length, 12)),
      heuristic: scan !== null && typeof scan.heuristic === 'string' ? scan.heuristic : null,
    },
  });
}

function normalizeAccountId(value) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 256) return undefined;
  return trimmed;
}

function assertStringPath(value, label) {
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > 4096 || value.includes('\0')) {
    throw wiringError(R.invalidInput, `${label} must be a non-empty filesystem path string`, 400);
  }
  return value;
}

function assertPassphrase(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 4096) {
    throw wiringError(R.invalidInput, 'passphrase must be a non-empty string in the request body', 400);
  }
  return value;
}

function assertAllowedKeys(body, allowed) {
  if (!isRecord(body)) throw wiringError(R.invalidBody, 'a JSON object body is required', 400);
  for (const key of Object.keys(body)) {
    if (!allowed.has(key)) throw wiringError(R.invalidInput, 'request body contains an unsupported field', 400);
  }
}

function errorResult(status, code, message, extra = {}) {
  const body = {
    schema: V7_RESTORE_SCHEMA,
    version: V7_RESTORE_VERSION,
    ok: false,
    error: message,
    code,
    blockers: [{ code, message }],
    ...extra,
  };
  return { status, headers: { 'cache-control': 'no-store' }, body };
}
function result(status, body) {
  return { status, headers: { 'cache-control': 'no-store' }, body };
}

function validateSessionContext(authContext) {
  if (authContext === undefined || authContext === null) {
    return { error: errorResult(401, R.authRequired, 'not signed in') };
  }
  if (!isRecord(authContext) || authContext.kind !== 'session') {
    return { error: errorResult(401, R.authInvalid, 'invalid authentication context') };
  }
  const principal = authContext.principal;
  const session = authContext.session;
  if (!isRecord(principal) || !isRecord(session)
    || typeof principal.userId !== 'string' || !principal.userId
    || typeof principal.accountId !== 'string' || !principal.accountId
    || (principal.status !== undefined && principal.status !== 'active')) {
    return { error: errorResult(401, R.authInvalid, 'invalid authentication context') };
  }
  if (session.accountId !== undefined && session.accountId !== principal.accountId) {
    return { error: errorResult(401, R.authInvalid, 'invalid authentication context') };
  }
  if (session.revokedAt !== undefined && session.revokedAt !== null) {
    return { error: errorResult(401, R.authInvalid, 'invalid authentication context') };
  }
  return {
    actor: Object.freeze({
      source: 'verified_session',
      userId: principal.userId,
      accountId: principal.accountId,
    }),
  };
}

// --- WAL checkpoint / at-rest check ---------------------------------------
function checkpointSource(db) {
  if (!db || typeof db.prepare !== 'function') return { performed: false, reason: 'no-db-handle' };
  let row;
  try { row = db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get(); }
  catch { throw wiringError(E.SOURCE_NOT_AT_REST, SAFE_SERVICE_MESSAGES[E.SOURCE_NOT_AT_REST], 409); }
  const busy = Number(row?.busy ?? 0);
  const log = Number(row?.log ?? 0);
  const checkpointed = Number(row?.checkpointed ?? 0);
  if (!Number.isFinite(busy) || busy > 0) {
    throw wiringError(E.SOURCE_NOT_AT_REST, SAFE_SERVICE_MESSAGES[E.SOURCE_NOT_AT_REST], 409);
  }
  return { performed: true, busy, log, checkpointed };
}

function assertSourceAtRest(liveDataDir, databaseFile) {
  for (const suffix of ['-wal', '-journal']) {
    const path = join(liveDataDir, `${databaseFile}${suffix}`);
    try {
      if (existsSync(path) && statSync(path).size > 0) {
        throw wiringError(E.SOURCE_NOT_AT_REST, SAFE_SERVICE_MESSAGES[E.SOURCE_NOT_AT_REST], 409);
      }
    } catch (error) {
      if (error instanceof V7RestoreWiringError) throw error;
      throw wiringError(E.SOURCE_NOT_AT_REST, SAFE_SERVICE_MESSAGES[E.SOURCE_NOT_AT_REST], 409);
    }
  }
}

// --- expected schema (sealed plan expectation, latest shipped chain) -------
const MIGRATIONS_DIR = fileURLToPath(new URL('../../../packages/shall-store/migrations/', import.meta.url));
let expectedSchemaCache = null;
function readExpectedSchema() {
  if (expectedSchemaCache) return expectedSchemaCache;
  let files = [];
  try { files = readdirSync(MIGRATIONS_DIR).filter((file) => file.endsWith('.sql')).sort(); } catch { files = []; }
  const migrations = files.map((file) => file.slice(0, -4));
  expectedSchemaCache = Object.freeze({
    version: migrations.length,
    supportedBackupVersions: Object.freeze(migrations.map((_, index) => index + 1)),
    migrations: Object.freeze(migrations),
  });
  return expectedSchemaCache;
}

// --- sanitizers ------------------------------------------------------------
function buildMessageSanitizer({ passphrase, archivePath, targetDir, liveDataDir } = {}) {
  const sensitive = [passphrase, archivePath, targetDir, liveDataDir]
    .filter((value) => typeof value === 'string' && value.length >= 4);
  const needles = [...new Set(sensitive)].sort((a, b) => b.length - a.length);
  return (message) => {
    let text = String(message ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
    for (const needle of needles) text = text.split(needle).join('[withheld]');
    // Absolute POSIX / Windows paths are never echoed (request paths are also
    // explicitly replaced above, including non-absolute spellings).
    text = text.replace(/(^|[\s("'`])(?:[A-Za-z]:\\|\/)[^\s)"'`]+/g, '$1[path]');
    if (text.length > 240) text = `${text.slice(0, 237)}…`;
    return text;
  };
}

function sanitizeBlockers(blockers, sanitize) {
  const out = [];
  const seen = new Set();
  for (const raw of Array.isArray(blockers) ? blockers : []) {
    const code = typeof raw?.code === 'string' ? raw.code.slice(0, 160) : 'restore/blocker';
    const message = sanitize(raw?.message ?? 'restore blocker');
    const key = `${code}|${message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ code, message });
  }
  return out;
}

function summarizeDataLoss(loss) {
  if (!isRecord(loss)) return null;
  return {
    status: typeof loss.status === 'string' ? loss.status : 'unknown',
    rows: Number.isFinite(loss.rows) ? loss.rows : null,
    bytes: Number.isFinite(loss.bytes) ? loss.bytes : null,
    intentionalRows: Number.isFinite(loss.intentionalRows) ? loss.intentionalRows : null,
    intentionalBytes: Number.isFinite(loss.intentionalBytes) ? loss.intentionalBytes : null,
    unintendedRows: Number.isFinite(loss.unintendedRows) ? loss.unintendedRows : null,
    unintendedBytes: Number.isFinite(loss.unintendedBytes) ? loss.unintendedBytes : null,
    includesIntentionalPolicyExclusions: loss.includesIntentionalPolicyExclusions === true,
  };
}

function summarizeRecoveryTime(rt) {
  if (!isRecord(rt)) return null;
  return {
    status: typeof rt.status === 'string' ? rt.status : 'unknown',
    startedAt: typeof rt.startedAt === 'string' ? rt.startedAt : null,
    finishedAt: typeof rt.finishedAt === 'string' ? rt.finishedAt : null,
    elapsedMs: Number.isFinite(rt.elapsedMs) ? rt.elapsedMs : null,
    clock: typeof rt.clock === 'string' ? rt.clock : null,
    scope: typeof rt.scope === 'string' ? rt.scope : null,
  };
}

function summarizeCounts(value) {
  if (!isRecord(value)) return null;
  return {
    tableCount: Number.isFinite(value.tableCount) ? value.tableCount : null,
    rowCount: Number.isFinite(value.rowCount) ? value.rowCount : null,
    byteCount: Number.isFinite(value.byteCount) ? value.byteCount : null,
  };
}

function summarizeArchive(value) {
  if (!isRecord(value)) return null;
  return {
    backupId: typeof value.backupId === 'string' ? value.backupId : null,
    archiveSha256: typeof value.archiveSha256 === 'string' ? value.archiveSha256 : null,
    bytes: Number.isFinite(value.bytes) ? value.bytes : null,
    createdAt: typeof value.createdAt === 'string' ? value.createdAt : null,
    schemaVersion: Number.isFinite(value.schemaVersion) ? value.schemaVersion : null,
  };
}

function summarizeDrill(report, sanitize) {
  const checks = {};
  if (isRecord(report.checks)) {
    for (const [name, check] of Object.entries(report.checks)) checks[name] = check?.ok === true;
  }
  const blockers = sanitizeBlockers(report.blockers, sanitize);
  const verdict = report.verdict === 'pass' && blockers.length === 0 ? 'pass' : 'blocked';
  return {
    schema: typeof report.schema === 'string' ? report.schema : null,
    version: Number.isFinite(report.version) ? report.version : null,
    planId: typeof report.planId === 'string' ? report.planId : null,
    planDigest: typeof report.planDigest === 'string' ? report.planDigest : null,
    checkedAt: Number.isFinite(report.checkedAt) ? report.checkedAt : null,
    checkedAtIso: typeof report.checkedAtIso === 'string' ? report.checkedAtIso : null,
    verdict,
    ok: verdict === 'pass',
    blockers,
    checks,
    diff: { identical: report.diff?.identical === true },
  };
}

function blockedVerification(sanitize, blocks, checkedAtMs) {
  const blockers = sanitizeBlockers(blocks, sanitize);
  return {
    schema: null,
    version: null,
    planId: null,
    planDigest: null,
    checkedAt: checkedAtMs,
    checkedAtIso: iso(checkedAtMs),
    verdict: 'blocked',
    ok: false,
    blockers,
    checks: {},
    diff: { identical: false },
  };
}

function mergeBlockers(base, extras) {
  const out = [...base];
  const seen = new Set(out.map((item) => `${item.code}|${item.message}`));
  for (const item of extras) {
    const key = `${item.code}|${item.message}`;
    if (!seen.has(key)) { seen.add(key); out.push(item); }
  }
  return out;
}

function readReceiptLines(targetDir) {
  const raw = readFileSync(join(targetDir, ...ISOLATED_RESTORE_RECEIPTS_PATH.split('/')), 'utf8');
  return raw.split('\n').filter((line) => line.trim().length > 0).map((line) => JSON.parse(line));
}

function inspectLiveDataDir(liveDataDir) {
  if (typeof liveDataDir !== 'string' || liveDataDir.trim().length === 0) {
    return { ok: false, code: 'restore/live-data-dir-unconfigured', message: 'the runtime has no live data directory configured; isolated restore is unavailable' };
  }
  try {
    if (!statSync(liveDataDir).isDirectory()) {
      return { ok: false, code: 'restore/live-data-dir-unavailable', message: 'the live data directory is not a directory' };
    }
    return { ok: true };
  } catch {
    return { ok: false, code: 'restore/live-data-dir-unavailable', message: 'the live data directory is unavailable' };
  }
}

/**
 * Build the isolated restore coordinator (pure-ish service wrapper; no HTTP).
 * `service` is an optional override used by tests to simulate a service error;
 * production passes nothing and calls the real merged isolated restore service
 * and evidence adapter.
 */
export function createV7RestoreCoordinator({
  db = null,
  liveDataDir = null,
  databasePath = null,
  now = () => Date.now(),
  previewTtlMs = V7_RESTORE_PREVIEW_TTL_MS,
  maxPreviewRecords = V7_RESTORE_MAX_PREVIEWS,
  service = null,
  expectedSchema = null,
} = {}) {
  const svc = {
    preflightIsolatedRestoreTarget,
    verifyFullDatabaseBackup,
    restoreFullDatabaseBackup,
    verifyRestoreAccountEvidence,
    verifyRestoreAuditChain,
    verifyRestoreRuntimeManifest,
    collectRestoreDrillManifest,
    evaluateServiceRestoreEvidence,
    ...(isRecord(service) ? service : {}),
  };
  const nowMs = () => nowMsFrom(now);
  const previews = new Map();
  const ttl = Number.isFinite(previewTtlMs) && previewTtlMs > 0 ? previewTtlMs : V7_RESTORE_PREVIEW_TTL_MS;
  const maxRecords = Number.isFinite(maxPreviewRecords) && maxPreviewRecords > 0 ? Math.floor(maxPreviewRecords) : V7_RESTORE_MAX_PREVIEWS;
  let lastOutcome = null;

  function prunePreviews(at) {
    for (const [digest, record] of previews) {
      if (record.expiresAtMs <= at) previews.delete(digest);
    }
    while (previews.size >= maxRecords) {
      const first = previews.keys().next();
      if (first.done) break;
      previews.delete(first.value);
    }
  }

  function readiness(actor = null) {
    const blockers = [];
    const live = inspectLiveDataDir(liveDataDir);
    if (!live.ok) blockers.push({ code: live.code, message: live.message });

    let dbCheck = null;
    if (databasePath === null) {
      dbCheck = { ok: false, code: 'restore/source-database-unavailable', message: 'the runtime has no file database (in-memory store); isolated restore is unavailable' };
      blockers.push(dbCheck);
    } else if (typeof databasePath === 'string' && databasePath.length > 0) {
      try {
        const dbAbs = resolve(databasePath);
        const dataAbs = resolve(liveDataDir);
        if (dirname(dbAbs) !== dataAbs) {
          dbCheck = { ok: false, code: 'restore/source-database-not-in-live-data', message: 'the runtime database file must be directly inside the live data directory for the isolated restore service' };
          blockers.push(dbCheck);
        } else if (!statSync(dbAbs).isFile()) {
          dbCheck = { ok: false, code: 'restore/source-database-unavailable', message: 'the runtime database file is missing' };
          blockers.push(dbCheck);
        } else {
          dbCheck = { ok: true };
        }
      } catch {
        dbCheck = { ok: false, code: 'restore/source-database-unavailable', message: 'the runtime database file is unavailable' };
        blockers.push(dbCheck);
      }
    }

    const ready = blockers.length === 0;
    return {
      schema: V7_RESTORE_SCHEMA,
      version: V7_RESTORE_VERSION,
      operation: 'readiness',
      ok: ready,
      ready,
      actor: actor ?? null,
      autoRun: false,
      ownerOnly: true,
      restoredRuntimeStarted: false,
      capability: 'isolated-full-database-restore',
      targetPolicy: { mustBeNew: true, mustBeOutsideLiveData: true, parentMustExist: true },
      requirements: {
        preview: true,
        explicitConfirmField: 'confirm',
        confirmMustBeTrue: true,
        previewDigestRequired: true,
        previewSingleUse: true,
        passphraseVia: 'request-body-only',
        pathsVia: 'request-body-only',
      },
      source: {
        liveDataDirConfigured: live.ok,
        databaseFileConfigured: dbCheck !== null && dbCheck.ok === true,
      },
      blockers,
      lastOutcome,
      generatedAt: iso(nowMs()),
      limitations: V7_RESTORE_LIMITATIONS,
    };
  }

  function preview(body, actor = null) {
    assertAllowedKeys(body, new Set(['archivePath', 'passphrase', 'targetDir', 'accountId']));
    const archivePath = assertStringPath(body.archivePath, 'archivePath');
    const targetDir = assertStringPath(body.targetDir, 'targetDir');
    const passphrase = assertPassphrase(body.passphrase);
    const accountId = normalizeAccountId(body.accountId);
    if (accountId === undefined) throw wiringError(R.invalidInput, 'accountId must be a non-empty string of at most 256 characters when supplied', 400);

    let verified;
    let preflight;
    try {
      verified = svc.verifyFullDatabaseBackup({ archivePath, passphrase });
      preflight = svc.preflightIsolatedRestoreTarget({ targetDir, liveDataDir });
    } catch (error) { throw serviceError(error); }
    assertCredentialScanSafe(verified);
    const archive = summarizeArchive({ ...verified, schemaVersion: verified.schema?.version ?? null });
    if (archive.archiveSha256 === null || archive.backupId === null) {
      throw wiringError(R.internalError, 'the restore service returned an invalid archive verification result', 500);
    }
    const summary = isRecord(verified.summary) ? verified.summary : {};
    const dbSummary = isRecord(summary.db) ? summary.db : {};
    const issuedAtMs = nowMs();
    const expiresAtMs = issuedAtMs + ttl;
    const digest = sha256Hex(canonicalJson({
      kind: 'shall.v7-isolated-restore.preview.v1',
      archivePath: resolve(archivePath),
      requestedTargetDir: resolve(targetDir),
      targetDir: preflight.targetDir,
      liveDataDir: preflight.liveDataDir,
      archiveSha256: archive.archiveSha256,
      backupId: archive.backupId,
      accountId,
      issuedAtMs,
      expiresAtMs,
      nonce: randomUUID(),
    }));
    prunePreviews(issuedAtMs);
    previews.set(digest, {
      archivePath: resolve(archivePath),
      requestedTargetDir: resolve(targetDir),
      targetDir: preflight.targetDir,
      liveDataDir: preflight.liveDataDir,
      archiveSha256: archive.archiveSha256,
      backupId: archive.backupId,
      accountId,
      expiresAtMs,
    });

    let checkpointRequired = false;
    try {
      const dbFile = join(preflight.liveDataDir, verified.meta.db.targetName);
      for (const suffix of ['-wal', '-journal']) {
        const sidecar = `${dbFile}${suffix}`;
        if (existsSync(sidecar) && statSync(sidecar).size > 0) checkpointRequired = true;
      }
    } catch { /* a sidecar observation failure is reported by apply's hard at-rest check */ }

    return {
      schema: V7_RESTORE_SCHEMA,
      version: V7_RESTORE_VERSION,
      operation: 'preview',
      ok: true,
      actor: actor ?? null,
      autoRun: false,
      ownerOnly: true,
      readOnly: true,
      restoredRuntimeStarted: false,
      archive,
      archiveSummary: {
        schemaVersion: Number.isFinite(verified.schema?.version) ? verified.schema.version : null,
        tableCount: Number.isFinite(dbSummary.tableCount) ? dbSummary.tableCount : null,
        rowCount: Number.isFinite(dbSummary.rowCount) ? dbSummary.rowCount : null,
        byteCount: Number.isFinite(dbSummary.byteCount) ? dbSummary.byteCount : null,
        profileFileCount: Number.isFinite(summary.profileFileCount) ? summary.profileFileCount : null,
        profileFileBytes: Number.isFinite(summary.profileFileBytes) ? summary.profileFileBytes : null,
        excludedFileCount: Number.isFinite(summary.excludedFileCount) ? summary.excludedFileCount : null,
        excludedTableRowCount: Number.isFinite(summary.excludedTableRowCount) ? summary.excludedTableRowCount : null,
        excludedTableByteCount: Number.isFinite(summary.excludedTableByteCount) ? summary.excludedTableByteCount : null,
      },
      target: { isolated: true, isNew: true, exists: false, policy: 'new-isolated-directory-outside-live-data' },
      dataLoss: {
        status: 'expected_policy_exclusions_only',
        intentionalRows: Number.isFinite(summary.excludedTableRowCount) ? summary.excludedTableRowCount : null,
        intentionalBytes: Number.isFinite(summary.excludedTableByteCount) ? summary.excludedTableByteCount : null,
        unintended: 'measured_only_by_apply',
      },
      recoveryTime: { status: 'not_measured', measuredBy: 'apply-only' },
      accountEvidence: { status: 'not_evaluated', verified: false, evaluatedBy: 'apply-only' },
      blockers: [],
      warnings: checkpointRequired ? [{
        code: 'restore/source-checkpoint-at-apply',
        message: 'the live database has pending WAL/journal state; apply will checkpoint the server-owned connection before reading source evidence and fails closed if the checkpoint is busy',
      }] : [],
      previewDigest: digest,
      previewExpiresAt: iso(expiresAtMs),
      confirmRequired: true,
      confirmField: 'confirm',
      previewDidNotCreateTarget: true,
      limitations: V7_RESTORE_LIMITATIONS,
    };
  }

  function apply(body, actor = null) {
    assertAllowedKeys(body, new Set(['archivePath', 'passphrase', 'targetDir', 'accountId', 'confirm', 'previewDigest']));
    const archivePath = assertStringPath(body.archivePath, 'archivePath');
    const targetDir = assertStringPath(body.targetDir, 'targetDir');
    const passphrase = assertPassphrase(body.passphrase);
    const accountId = normalizeAccountId(body.accountId);
    if (accountId === undefined) throw wiringError(R.invalidInput, 'accountId must be a non-empty string of at most 256 characters when supplied', 400);
    if (body.confirm !== true) {
      throw wiringError(R.confirmationRequired, 'explicit confirmation is required; set confirm:true only after reviewing a preview', 409);
    }
    if (typeof body.previewDigest !== 'string' || !/^[0-9a-f]{64}$/.test(body.previewDigest)) {
      throw wiringError(R.previewRequired, 'a previewDigest from a successful preview is required before apply', 409);
    }
    const at = nowMs();
    const record = previews.get(body.previewDigest);
    if (!record) throw wiringError(R.previewRequired, 'the preview is missing, already used or expired; preview the archive again before apply', 409);
    if (record.expiresAtMs <= at) {
      previews.delete(body.previewDigest);
      throw wiringError(R.previewStale, 'the preview has expired; preview the archive again before apply', 409);
    }
    if (resolve(archivePath) !== record.archivePath
      || resolve(targetDir) !== record.requestedTargetDir
      || accountId !== record.accountId) {
      throw wiringError(R.previewMismatch, 'archivePath, targetDir or accountId changed since the preview; preview again before apply', 409);
    }
    // One-shot: consume the preview before any service call, so replay or a
    // second concurrent apply cannot reuse it (even if the restore fails).
    previews.delete(body.previewDigest);

    let verified;
    let preflight;
    try {
      verified = svc.verifyFullDatabaseBackup({ archivePath, passphrase });
      preflight = svc.preflightIsolatedRestoreTarget({ targetDir, liveDataDir });
    } catch (error) { throw serviceError(error); }
    assertCredentialScanSafe(verified);
    if (verified.archiveSha256 !== record.archiveSha256 || verified.backupId !== record.backupId
      || preflight.targetDir !== record.targetDir) {
      throw wiringError(R.previewMismatch, 'the archive or target changed since the preview; preview again before apply', 409);
    }
    if (!isRecord(verified.meta) || !isRecord(verified.meta.db) || typeof verified.meta.db.targetName !== 'string') {
      throw wiringError(R.internalError, 'the restore service returned an invalid archive metadata result', 500);
    }
    const databaseFile = verified.meta.db.targetName;
    const sourceDbPath = join(preflight.liveDataDir, databaseFile);
    if (typeof databasePath === 'string' && databasePath.length > 0) {
      let databasePathReal = null;
      try { databasePathReal = realpathSync(resolve(databasePath)); } catch { databasePathReal = null; }
      if (databasePathReal !== sourceDbPath) {
        throw wiringError(E.SOURCE_INVALID, SAFE_SERVICE_MESSAGES[E.SOURCE_INVALID], 400);
      }
    }

    let checkpoint = { performed: false, reason: 'not-needed' };
    try {
      if (db && typeof db.prepare === 'function') checkpoint = checkpointSource(db);
      assertSourceAtRest(preflight.liveDataDir, databaseFile);
      const profilePaths = verified.meta.profile.files.map((file) => file.path).sort();
      const liveDataDirResolved = preflight.liveDataDir;
      const expected = isRecord(expectedSchema) ? expectedSchema : readExpectedSchema();
      const sourceBefore = svc.collectRestoreDrillManifest({
        profileId: V7_RESTORE_SOURCE_PROFILE_ID,
        profilePath: liveDataDirResolved,
        dbPath: sourceDbPath,
        rootDir: liveDataDirResolved,
        filePaths: profilePaths,
        isolated: false,
      });
      const restoreResult = svc.restoreFullDatabaseBackup({
        archivePath,
        passphrase,
        targetDir,
        liveDataDir,
        confirm: true,
        ...(accountId === null ? {} : { accountId }),
      });
      if (!isRecord(restoreResult) || restoreResult.ok !== true || !isRecord(restoreResult.report)) {
        throw wiringError(R.internalError, 'the restore service returned an invalid restore result', 500);
      }
      const targetRoot = restoreResult.targetDir;
      const report = restoreResult.report;
      const targetDbPath = join(targetRoot, databaseFile);
      let sourceAfter = null;
      let targetAfter = null;
      let evidenceCollectionFailed = false;
      try {
        sourceAfter = svc.collectRestoreDrillManifest({
          profileId: V7_RESTORE_SOURCE_PROFILE_ID,
          profilePath: liveDataDirResolved,
          dbPath: sourceDbPath,
          rootDir: liveDataDirResolved,
          filePaths: profilePaths,
          isolated: false,
        });
        targetAfter = svc.collectRestoreDrillManifest({
          profileId: V7_RESTORE_TARGET_PROFILE_ID,
          profilePath: targetRoot,
          dbPath: targetDbPath,
          rootDir: targetRoot,
          filePaths: profilePaths,
          isolated: true,
        });
      } catch { evidenceCollectionFailed = true; }
      const targetBefore = {
        profile: { profileId: V7_RESTORE_TARGET_PROFILE_ID, path: targetRoot },
        isolated: true,
        files: [],
        data: { tables: [] },
      };

      const sanitize = buildMessageSanitizer({
        passphrase,
        archivePath,
        targetDir: preflight.targetDir,
        liveDataDir: preflight.liveDataDir,
      });
      const checkedAtMs = nowMs();
      const extraBlockers = [];

      let receipts = { ok: false, count: null, tipEpoch: null, tipHash: null, receipts: [] };
      let receiptList = [];
      try {
        receiptList = readReceiptLines(targetRoot);
        const chain = svc.verifyRestoreAuditChain({ targetDir: targetRoot });
        receipts = {
          ok: chain?.ok === true,
          count: Number.isFinite(chain?.count) ? chain.count : receiptList.length,
          tipEpoch: Number.isFinite(chain?.tipEpoch) ? chain.tipEpoch : null,
          tipHash: typeof chain?.tipHash === 'string' ? chain.tipHash : null,
          receipts: (Array.isArray(chain?.receipts) ? chain.receipts : []).map((receipt) => ({
            kind: typeof receipt.kind === 'string' ? receipt.kind : null,
            chainEpoch: Number.isFinite(receipt.chainEpoch) ? receipt.chainEpoch : null,
            receiptHash: typeof receipt.receiptHash === 'string' ? receipt.receiptHash : null,
          })),
        };
      } catch (error) {
        const code = isRecord(error) && typeof error.code === 'string' ? error.code : 'restore/receipts-unverified';
        receipts = { ...receipts, ok: false, errorCode: code };
        extraBlockers.push({ code, message: SAFE_SERVICE_MESSAGES[code] ?? 'the restore receipt chain could not be verified' });
      }

      let runtimeManifest = { ok: false, sealed: false };
      try {
        const runtime = svc.verifyRestoreRuntimeManifest({ targetDir: targetRoot, passphrase });
        if (runtime?.ok !== true) throw new Error('runtime manifest not verified');
        runtimeManifest = {
          ok: true,
          sealed: report.runtimeSnapshot?.sealed === true,
          schema: typeof runtime.schema === 'string' ? runtime.schema : null,
          sealDigest: typeof runtime.sealDigest === 'string' ? runtime.sealDigest : null,
          authenticated: runtime.authenticity?.authenticated === true,
          authenticityStatus: typeof runtime.authenticity?.status === 'string' ? runtime.authenticity.status : null,
          schemaVersion: Number.isFinite(runtime.schemaVersion) ? runtime.schemaVersion : null,
          migrationHead: typeof runtime.migrationHead === 'string' ? runtime.migrationHead : null,
          migrationCount: Number.isFinite(runtime.migrationCount) ? runtime.migrationCount : null,
          tableCount: Number.isFinite(runtime.tableCount) ? runtime.tableCount : null,
          rowCount: Number.isFinite(runtime.rowCount) ? runtime.rowCount : null,
          byteCount: Number.isFinite(runtime.byteCount) ? runtime.byteCount : null,
        };
      } catch (error) {
        const code = isRecord(error) && typeof error.code === 'string' ? error.code : 'restore/runtime-manifest-unverified';
        runtimeManifest = { ok: false, sealed: false, errorCode: code };
        extraBlockers.push({ code, message: SAFE_SERVICE_MESSAGES[code] ?? 'the restored runtime manifest could not be verified' });
      }

      let accountEvidence = {
        status: 'missing',
        verified: false,
        schema: null,
        accountId: null,
        provenance: null,
        note: 'the archive/source carried no validated account security ledger; no consent or revocation evidence is inferred',
      };
      if (report.accountEvidence !== undefined && report.accountEvidence !== null) {
        try {
          const checked = svc.verifyRestoreAccountEvidence({ targetDir: targetRoot, passphrase });
          if (checked?.ok !== true) throw new Error('account evidence not verified');
          accountEvidence = {
            status: 'verified',
            verified: true,
            schema: typeof checked.schema === 'string' ? checked.schema : null,
            accountId: typeof checked.accountId === 'string' ? checked.accountId : null,
            provenance: isRecord(report.accountEvidence.provenance) ? { ...report.accountEvidence.provenance } : null,
            authenticated: checked.authenticity?.authenticated === true,
            authenticityStatus: typeof checked.authenticity?.status === 'string' ? checked.authenticity.status : null,
            ledgerDigest: typeof checked.ledgerDigest === 'string' ? checked.ledgerDigest : null,
            sourceAccount: isRecord(checked.sourceAccount) ? {
              accountId: checked.sourceAccount.accountId ?? null,
              consentEpoch: checked.sourceAccount.consentEpoch ?? null,
              revocationEpoch: checked.sourceAccount.revocationEpoch ?? null,
              revokedCount: Array.isArray(checked.sourceAccount.revoked) ? checked.sourceAccount.revoked.length : null,
            } : null,
            targetAccount: isRecord(checked.targetAccount) ? {
              accountId: checked.targetAccount.accountId ?? null,
              consentEpoch: checked.targetAccount.consentEpoch ?? null,
              revocationEpoch: checked.targetAccount.revocationEpoch ?? null,
              revokedCount: Array.isArray(checked.targetAccount.revoked) ? checked.targetAccount.revoked.length : null,
            } : null,
          };
        } catch (error) {
          const code = isRecord(error) && typeof error.code === 'string' ? error.code : 'restore/account-evidence-unverified';
          accountEvidence = {
            status: 'blocked',
            verified: false,
            schema: isRecord(report.accountEvidence) && typeof report.accountEvidence.schema === 'string' ? report.accountEvidence.schema : null,
            accountId: isRecord(report.accountEvidence) && typeof report.accountEvidence.accountId === 'string' ? report.accountEvidence.accountId : null,
            provenance: isRecord(report.accountEvidence?.provenance) ? { ...report.accountEvidence.provenance } : null,
            errorCode: code,
          };
          extraBlockers.push({ code, message: SAFE_SERVICE_MESSAGES[code] ?? 'the product-db account evidence could not be verified' });
        }
      }

      let verification = evidenceCollectionFailed
        ? blockedVerification(sanitize, [{
          code: 'restore/evidence-collection-failed',
          message: 'the restore evidence could not be collected after the restore; no pass is claimed',
        }], checkedAtMs)
        : null;
      if (verification === null) {
        try {
          const evaluation = svc.evaluateServiceRestoreEvidence({
            report,
            receipts: receiptList,
            verifiedBackup: verified,
            sourceBefore,
            sourceAfter,
            targetBefore,
            targetAfter,
            sourceProfileId: V7_RESTORE_SOURCE_PROFILE_ID,
            targetProfileId: V7_RESTORE_TARGET_PROFILE_ID,
            planId: `v7-isolated-restore:${String(verified.backupId).slice(0, 80)}:${checkedAtMs}`,
            expectedSchema: expected,
            targetDir: targetRoot,
            passphrase,
          }, { now: checkedAtMs });
          verification = summarizeDrill(evaluation.report, sanitize);
        } catch {
          verification = blockedVerification(sanitize, [{
            code: 'restore/evidence-evaluation-failed',
            message: 'the restore evidence could not be evaluated; no pass is claimed',
          }], checkedAtMs);
        }
      }
      if (extraBlockers.length > 0) {
        verification.blockers = mergeBlockers(verification.blockers, sanitizeBlockers(extraBlockers, sanitize));
      }
      if (restoreResult.complete !== true) {
        verification.blockers = mergeBlockers(verification.blockers, [{
          code: 'restore/restore-incomplete',
          message: 'the restore service did not report a complete schema-verified restore',
        }]);
      }
      if (accountEvidence.status !== 'verified') {
        // The restoreDrill evaluator already emits account_manifest_missing
        // (source + target) when the evidence is absent. Do not inflate that
        // honest pair with a third synthetic entry; for a different account
        // failure (e.g. a tampered ledger) add the specific code so the
        // verdict still refuses to pass.
        const hasAccountBlocker = verification.blockers.some((item) => {
          const code = typeof item.code === 'string' ? item.code : '';
          const base = code.includes('/') ? code.slice(code.lastIndexOf('/') + 1) : code;
          return base === 'account_manifest_missing' || base === 'account_manifest_invalid'
            || base.startsWith('ERR_RESTORE_ACCOUNT');
        });
        if (!hasAccountBlocker) {
          verification.blockers = mergeBlockers(verification.blockers, [{
            code: accountEvidence.errorCode ?? 'account_manifest_missing',
            message: 'account evidence is missing or could not be verified',
          }]);
        }
      }
      verification.verdict = verification.blockers.length === 0 ? 'pass' : 'blocked';
      verification.ok = verification.verdict === 'pass';
      if (verification.verdict !== 'pass') verification.diff = { ...verification.diff, identical: false };

      const sanitizedReport = {
        schema: typeof report.schema === 'string' ? report.schema : null,
        version: Number.isFinite(report.version) ? report.version : null,
        generatedAt: typeof report.generatedAt === 'string' ? report.generatedAt : null,
        outcome: typeof report.outcome === 'string' ? report.outcome : null,
        restoreComplete: restoreResult.complete === true,
        archive: summarizeArchive(report.archive),
        target: {
          isolated: report.target?.isolated === true,
          createdNew: report.target?.createdNew === true,
          databaseFile: typeof report.target?.databaseFile === 'string' ? report.target.databaseFile : null,
        },
        schemaResult: {
          status: typeof report.schemaResult?.status === 'string' ? report.schemaResult.status : null,
          verified: report.schemaResult?.verified === true,
          migrationsBefore: Number.isFinite(report.schemaResult?.migrationsBefore) ? report.schemaResult.migrationsBefore : null,
          migrationsAfter: Number.isFinite(report.schemaResult?.migrationsAfter) ? report.schemaResult.migrationsAfter : null,
          applied: Array.isArray(report.schemaResult?.applied) ? report.schemaResult.applied.map(String) : [],
        },
        recoveryTime: summarizeRecoveryTime(report.recoveryTime),
        dataLoss: summarizeDataLoss(report.dataComparison?.dataLoss),
        dataComparison: {
          source: summarizeCounts(report.dataComparison?.source),
          archivedAfterPolicy: summarizeCounts(report.dataComparison?.archivedAfterPolicy),
          restored: summarizeCounts(report.dataComparison?.restored),
          intentionalExclusions: {
            rows: Number.isFinite(report.dataComparison?.intentionalExclusions?.rows) ? report.dataComparison.intentionalExclusions.rows : null,
            bytes: Number.isFinite(report.dataComparison?.intentionalExclusions?.bytes) ? report.dataComparison.intentionalExclusions.bytes : null,
          },
          unintendedLoss: {
            rows: Number.isFinite(report.dataComparison?.unintendedLoss?.rows) ? report.dataComparison.unintendedLoss.rows : null,
            bytes: Number.isFinite(report.dataComparison?.unintendedLoss?.bytes) ? report.dataComparison.unintendedLoss.bytes : null,
          },
        },
        profileFiles: {
          restored: Number.isFinite(report.profileFiles?.restored) ? report.profileFiles.restored : null,
          bytes: Number.isFinite(report.profileFiles?.bytes) ? report.profileFiles.bytes : null,
          modesPreserved: report.profileFiles?.modesPreserved === true,
          excluded: Number.isFinite(report.profileFiles?.excluded) ? report.profileFiles.excluded : null,
          skipped: Number.isFinite(report.profileFiles?.skipped) ? report.profileFiles.skipped : null,
        },
        steps: (Array.isArray(report.steps) ? report.steps : []).map((step) => ({
          name: typeof step?.name === 'string' ? step.name : null,
          outcome: typeof step?.outcome === 'string' ? step.outcome : null,
        })),
        space: {
          status: typeof report.space?.status === 'string' ? report.space.status : null,
          requiredBytes: Number.isFinite(report.space?.requiredBytes) ? report.space.requiredBytes : null,
          availableBytes: Number.isFinite(report.space?.availableBytes) ? report.space.availableBytes : null,
          headroomBytes: Number.isFinite(report.space?.headroomBytes) ? report.space.headroomBytes : null,
        },
        audit: {
          chainEpochCount: Number.isFinite(report.audit?.chainEpochCount) ? report.audit.chainEpochCount : null,
          hashChain: typeof report.audit?.hashChain === 'string' ? report.audit.hashChain : null,
        },
        runtimeSnapshot: {
          sealed: report.runtimeSnapshot?.sealed === true,
          manifestSchema: typeof report.runtimeSnapshot?.manifestSchema === 'string' ? report.runtimeSnapshot.manifestSchema : null,
          sealDigest: typeof report.runtimeSnapshot?.sealDigest === 'string' ? report.runtimeSnapshot.sealDigest : null,
          restoredTableRows: isRecord(report.runtimeSnapshot?.restoredTableRows) ? { ...report.runtimeSnapshot.restoredTableRows } : null,
        },
      };

      const response = {
        schema: V7_RESTORE_SCHEMA,
        version: V7_RESTORE_VERSION,
        operation: 'apply',
        ok: verification.verdict === 'pass',
        verdict: verification.verdict,
        restored: true,
        actor: actor ?? null,
        autoRun: false,
        ownerOnly: true,
        restoredRuntimeStarted: false,
        liveDataReplaced: false,
        archive: summarizeArchive({ ...verified, schemaVersion: verified.schema?.version ?? null }),
        target: { isolated: true, createdNew: true, databaseFile },
        recoveryTime: summarizeRecoveryTime(restoreResult.recoveryTime ?? report.recoveryTime),
        dataLoss: summarizeDataLoss(restoreResult.dataLoss ?? report.dataComparison?.dataLoss),
        report: sanitizedReport,
        receipts,
        runtimeManifest,
        accountEvidence,
        verification,
        blockers: verification.blockers,
        sourceCheckpoint: checkpoint,
        generatedAt: iso(checkedAtMs),
        limitations: V7_RESTORE_LIMITATIONS,
      };
      lastOutcome = {
        at: response.generatedAt,
        operation: 'apply',
        verdict: verification.verdict,
        ok: response.ok,
        restored: true,
        restoredRuntimeStarted: false,
        archive: { backupId: response.archive.backupId, archiveSha256: response.archive.archiveSha256 },
        recoveryTime: { status: response.recoveryTime?.status ?? null, elapsedMs: response.recoveryTime?.elapsedMs ?? null },
        dataLoss: response.dataLoss,
        receipts: { ok: receipts.ok, count: receipts.count ?? null, tipEpoch: receipts.tipEpoch ?? null, tipHash: receipts.tipHash ?? null },
        accountEvidence: { status: accountEvidence.status, verified: accountEvidence.verified },
        blockers: verification.blockers,
      };
      return response;
    } catch (error) {
      throw serviceError(error);
    }
  }

  return { readiness, preview, apply };
}

/**
 * Framework-free route handler. Accepts only { operation, method, authContext,
 * body, bodyValid }; no query/header/path parameter is read. Auth is checked
 * before the body is considered, and owner is checked before any service call.
 */
export function createV7RestoreRouteHandler(deps = {}) {
  if (!isRecord(deps)) throw new TypeError('isolated restore route dependencies must be an object');
  const { coordinator, isOwner } = deps;
  if (!coordinator || typeof coordinator.readiness !== 'function'
    || typeof coordinator.preview !== 'function' || typeof coordinator.apply !== 'function') {
    throw new TypeError('isolated restore route requires a coordinator with readiness/preview/apply');
  }
  if (typeof isOwner !== 'function') throw new TypeError('isolated restore route requires an isOwner function');

  return async function handleV7RestoreRequest(request = {}) {
    try {
      const req = isRecord(request) ? request : {};
      const operation = req.operation;
      if (operation !== 'readiness' && operation !== 'preview' && operation !== 'apply') {
        return errorResult(400, R.invalidInput, 'unknown isolated restore operation');
      }
      const auth = validateSessionContext(req.authContext);
      if (auth.error) return auth.error;
      let owner = false;
      try { owner = (await isOwner(req.authContext)) === true; }
      catch { return errorResult(500, R.internalError, 'isolated restore route failed'); }
      if (!owner) return errorResult(403, R.notOwner, 'isolated restore is restricted to the instance owner');

      const expectedMethod = operation === 'readiness' ? 'GET' : 'POST';
      if (String(req.method ?? '').toUpperCase() !== expectedMethod) {
        return errorResult(405, R.methodNotAllowed, `method not allowed; use ${expectedMethod}`, { allow: expectedMethod });
      }
      if (operation === 'readiness') return result(200, coordinator.readiness(auth.actor));
      if (req.bodyValid === false) return errorResult(400, R.invalidBody, 'a JSON object body is required');
      if (!isRecord(req.body)) return errorResult(400, R.invalidBody, 'a JSON object body is required');
      const outcome = operation === 'preview'
        ? coordinator.preview(req.body, auth.actor)
        : coordinator.apply(req.body, auth.actor);
      return result(200, outcome);
    } catch (error) {
      if (error instanceof V7RestoreWiringError) {
        return errorResult(error.status, error.code, error.message, error.extra);
      }
      return errorResult(500, R.internalError, 'isolated restore route failed');
    }
  };
}

/**
 * Thin Hono registration adapter. Registers `all` for each path so an
 * authenticated owner's wrong method reaches the explicit 405; signed-out and
 * non-owner callers are already rejected by the central auth gate.
 *
 * deps: { db, liveDataDir, databasePath, now, isOwner } for the standard
 * wiring, or { coordinator, isOwner } for tests.
 */
export function registerV7RestoreRoutes(app, deps = {}) {
  if (!app || typeof app.all !== 'function') {
    throw new TypeError('registerV7RestoreRoutes requires an app with all(path, handler)');
  }
  if (!isRecord(deps)) throw new TypeError('registerV7RestoreRoutes requires an options object');
  const coordinator = deps.coordinator ?? createV7RestoreCoordinator(deps);
  const handler = createV7RestoreRouteHandler({ coordinator, isOwner: deps.isOwner });
  const seal = (c, outcome) => {
    for (const [name, value] of Object.entries(outcome.headers ?? {})) c.header(name, value);
    return c.json(outcome.body, outcome.status);
  };
  const readBody = async (c) => {
    const raw = await c.req.text().catch(() => '');
    if (!raw.trim()) return { body: {}, bodyValid: true };
    try {
      const parsed = JSON.parse(raw);
      if (!isRecord(parsed)) return { body: null, bodyValid: false };
      return { body: parsed, bodyValid: true };
    } catch { return { body: null, bodyValid: false }; }
  };
  app.all(V7_RESTORE_READINESS_PATH, async (c) => {
    const outcome = await handler({
      operation: 'readiness', method: c.req.method, authContext: c.get('authContext') ?? null,
    });
    return seal(c, outcome);
  });
  app.all(V7_RESTORE_PREVIEW_PATH, async (c) => {
    const isPost = String(c.req.method ?? '').toUpperCase() === 'POST';
    const parsed = isPost ? await readBody(c) : { body: null, bodyValid: true };
    const outcome = await handler({
      operation: 'preview', method: c.req.method, authContext: c.get('authContext') ?? null,
      body: parsed.body, bodyValid: parsed.bodyValid,
    });
    return seal(c, outcome);
  });
  app.all(V7_RESTORE_APPLY_PATH, async (c) => {
    const isPost = String(c.req.method ?? '').toUpperCase() === 'POST';
    const parsed = isPost ? await readBody(c) : { body: null, bodyValid: true };
    const outcome = await handler({
      operation: 'apply', method: c.req.method, authContext: c.get('authContext') ?? null,
      body: parsed.body, bodyValid: parsed.bodyValid,
    });
    return seal(c, outcome);
  });
  return { handler, coordinator };
}
