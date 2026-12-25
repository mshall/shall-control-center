// C4-SLICE (tree tree-5b69afa374319480, leaf c4-backup-security) — owner-only
// GET consolidated backup / restore-recovery readiness diagnostics over the
// already-persisted C4 backup ledger, the legacy full-DB backup rows and the
// persisted restore/recovery drill rows (`recovery_tests`).
//
// The existing GET /api/v1/v7/restore/readiness answers "can this runtime run
// an isolated restore right now", GET /api/v1/v7/backups/status counts the
// encrypted backup ledger and GET /api/v1/v7/readiness evaluates one backup
// observation. None of them gives the owner one bounded, content-free view of
// the persisted evidence (ledger integrity, staging leftovers, revocation
// ledger, legacy backup rows, recovery drills). This module adds that missing
// READ-ONLY projection; it adds no backup/restore capability.
//
// Safety contract
// - GET only through the central owner auth gate (signed-out 401, signed-in
//   non-owner 403, instance owner 200). No second auth path is added and no
//   query, body or header can select an owner, tenant, path or clock.
// - SELECT only: every DB read goes through readRecoveryDiagnosticsSnapshot,
//   which uses SELECT statements only and never prepares a write or DDL
//   statement, never creates a table and never mutates a row. No fs, network,
//   keychain, child-process, timer or randomness surface is imported.
// - Nothing is executed: this endpoint never triggers a backup, verify,
//   preview, stage, restore, rehearsal or recovery run, never opens an archive
//   file, never derives/accepts a passphrase or key and never decrypts.
// - Content-free: archive/profile paths, manifest file paths, raw
//   recovery_tests.result_json, device/account identifiers and passphrases are
//   never copied into the response; only counts, fixed codes, opaque ids and
//   timestamps are returned. The state digest itself is compared, never echoed.
// - Fail closed on the persisted ledger: an unreadable/invalid/digest-mismatched
//   v7.backup.state.v1 row is reported as a fixed code (state.available=false)
//   and its contents are not projected. No raw parser/database error is echoed.
// - Strict query: only a single optional `limit` (1..50, default 10) is
//   accepted; every unknown key, duplicate key or malformed value answers 400
//   with a fixed code. `limit` caps every returned sample list; counters stay
//   exact and truncatedLists names the lists that were cut.
// - Deterministic: the injected clock is the only time source and the same
//   persisted snapshot + clock + limit produce identical JSON.
import { createHash } from 'node:crypto';
import { canonicalJson } from '../../../packages/shall-backup/src/encryptedBackup.js';

export const RECOVERY_DIAGNOSTICS_SCHEMA = 'shall.recoveryDiagnostics.v1';
export const RECOVERY_DIAGNOSTICS_VERSION = 1;
export const RECOVERY_DIAGNOSTICS_PATH = '/api/v1/v7/recovery/diagnostics';
export const RECOVERY_DIAGNOSTICS_DEFAULT_LIMIT = 10;
export const RECOVERY_DIAGNOSTICS_MAX_LIMIT = 50;
export const RECOVERY_BACKUP_STATE_KEY = 'v7.backup.state.v1';
export const RECOVERY_BACKUP_STATE_SCHEMA = 'shall.v7Backup.state.v1';
export const RECOVERY_BACKUP_STATE_VERSION = 1;
// Fixed, content-free bounds and thresholds (the same staleness windows the
// execution readiness defaults use: 7 days for a backup, 30 days for a
// verified restore; uncommitted restore staging is stale after 24 hours).
export const RECOVERY_MAX_RECOVERY_TEST_SCAN = 500;
export const RECOVERY_BACKUP_STALE_MS = 7 * 24 * 60 * 60 * 1000;
export const RECOVERY_RESTORE_STALE_MS = 30 * 24 * 60 * 60 * 1000;
export const RECOVERY_STAGING_STALE_MS = 24 * 60 * 60 * 1000;
export const RECOVERY_FUTURE_SKEW_MS = 60 * 1000;

export const RECOVERY_DIAGNOSTICS_ERROR_CODES = Object.freeze({
  invalidQuery: 'recovery_diagnostics/invalid_query',
  invalidLimit: 'recovery_diagnostics/invalid_limit',
  unavailable: 'recovery_diagnostics/unavailable',
});

const RECOMMENDATIONS = Object.freeze({
  review_backup_state: 'Inspect the persisted v7.backup.state.v1 ledger through the existing owner backup status route; this diagnostics endpoint changes nothing and performs no automatic repair.',
  review_encrypted_backups: 'Create or verify an encrypted backup through the existing owner backup routes (POST /api/v1/v7/backups, POST /api/v1/v7/backups/:id/verify) when the owner chooses; this endpoint triggers none of them.',
  review_restore_staging: 'Review pending restore staging through the existing owner staging routes and discard or commit it explicitly as owner; this endpoint changes nothing.',
  review_restore_drills: 'Run the existing isolated restore flow explicitly as owner to refresh restore evidence; this endpoint never runs a restore, rehearsal or recovery action.',
  review_legacy_backups: 'Inspect the legacy full-DB backups table through the existing owner health/readiness surface; this endpoint changes nothing.',
  review_revocation_ledger: 'Review revoked devices/subjects in the existing owner account-security surface; the restore security gate refuses backups that predate a revocation.',
  review_retention_policy: 'Consider an explicit owner retention policy through the existing owner backup retention route; this endpoint applies no retention.',
});

const LIMITATIONS = Object.freeze([
  'Read-only advisory projection over already-persisted local rows only: the endpoint writes nothing, starts nothing and never creates a backup, verify, preview, stage, restore, rehearsal or recovery run.',
  'It never opens backup archive files, never derives or accepts a passphrase/key, never uses the OS keychain and makes no network request. It only re-reports stored metadata and counts.',
  'Content-free: archive/profile paths, manifest file paths, raw recovery test result_json and any owner/account/device identifiers are never copied; only counts, fixed codes, opaque ids and timestamps are returned.',
  'The persisted backup-ledger digest is an unkeyed SHA-256 check over canonical JSON; verification detects accidental corruption or edits of that row but is not a cryptographic MAC and does not prove archive bytes exist or still match archiveSha256.',
  'Staleness thresholds mirror the readiness policy defaults: backup 7 days, verified restore drill 30 days, uncommitted restore staging 24 hours. The injected clock is the only time source.',
  'Synthetic recovery test rows (result.synthetic === true) are counted but never treated as verified restore evidence, matching GET /api/v1/v7/readiness.',
  'This diagnostics projection is not a pass verdict, recovery proof or qualification. The existing owner routes GET /api/v1/v7/restore/readiness, GET /api/v1/v7/backups/status and GET /api/v1/v7/readiness remain the separate, authoritative surfaces.',
  'Recovery drills are reported from persisted recovery_tests rows only; this endpoint never claims a restore was verified when no persisted evidence says so.',
]);

const EPOCH_DOMAINS = Object.freeze(['access', 'device', 'publication']);
const KNOWN_BACKUP_SOURCES = Object.freeze(['settings', 'attachments', 'previews', 'game-projects', 'safe-snapshot']);
const SEVERITY_RANK = Object.freeze({ info: 0, warning: 1, critical: 2 });
const EMPTY_SECURITY = Object.freeze({
  epochs: Object.freeze({ access: 0, device: 0, publication: 0 }),
  revoked: Object.freeze([]),
  published: Object.freeze([]),
});

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const compareText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const sha256Hex = (value) => createHash('sha256').update(value, 'utf8').digest('hex');
const finiteNonNegative = (value) => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null);
const clipText = (value, max = 200) => (typeof value === 'string' && value.length > 0 ? value.slice(0, max) : null);

/** Parse a zone-qualified timestamp / epoch ms into epoch ms, or null. */
function toMs(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.length > 0) {
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}
const isoOrNull = (value) => {
  const ms = toMs(value);
  return ms === null ? null : new Date(ms).toISOString();
};

/**
 * Parse the optional `?limit=` value (a single URLSearchParams value).
 * Returns null for every malformed or out-of-range value; an absent value
 * uses the default.
 */
export function parseRecoveryDiagnosticsLimit(raw) {
  if (raw === undefined) return RECOVERY_DIAGNOSTICS_DEFAULT_LIMIT;
  if (typeof raw !== 'string' || !/^[1-9]\d{0,2}$/.test(raw)) return null;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > RECOVERY_DIAGNOSTICS_MAX_LIMIT) return null;
  return value;
}

function assertLimit(limit) {
  if (!Number.isInteger(limit) || limit < 1 || limit > RECOVERY_DIAGNOSTICS_MAX_LIMIT) {
    throw new RangeError(`limit must be an integer from 1 to ${RECOVERY_DIAGNOSTICS_MAX_LIMIT}`);
  }
}

/**
 * Strict query validation. Only one `limit` parameter is accepted; any other
 * key, a duplicated key or a malformed value is rejected with a fixed code.
 */
export function parseRecoveryDiagnosticsQuery(searchParams) {
  if (!searchParams || typeof searchParams.keys !== 'function' || typeof searchParams.getAll !== 'function') {
    return { ok: false, code: RECOVERY_DIAGNOSTICS_ERROR_CODES.invalidQuery };
  }
  const keys = [...searchParams.keys()];
  if (keys.some((key) => key !== 'limit')) {
    return { ok: false, code: RECOVERY_DIAGNOSTICS_ERROR_CODES.invalidQuery };
  }
  const limitValues = searchParams.getAll('limit');
  if (limitValues.length > 1) {
    return { ok: false, code: RECOVERY_DIAGNOSTICS_ERROR_CODES.invalidQuery };
  }
  const limit = parseRecoveryDiagnosticsLimit(limitValues.length === 1 ? limitValues[0] : undefined);
  if (limit === null) return { ok: false, code: RECOVERY_DIAGNOSTICS_ERROR_CODES.invalidLimit };
  return { ok: true, limit };
}

// ---------------------------------------------------------------------------
// Snapshot reader — SELECT only, never throws on bad persisted data.
// ---------------------------------------------------------------------------

function emptyState(code) {
  return {
    present: false, available: false, code,
    schemaVerified: false, digestVerified: false, savedAt: null,
    backups: [], staging: [], security: null, retention: null,
  };
}

/**
 * Verify the persisted v7.backup.state.v1 document exactly like the C4 backup
 * runtime loads it (schema/version + canonical-JSON SHA-256 digest), except
 * that nothing is normalized away or written back. Any mismatch is a fixed
 * code; the raw error text is never carried forward.
 */
function readBackupState(db, tablePresent) {
  if (!tablePresent) return emptyState('backup_state_missing');
  let row;
  try {
    row = db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(RECOVERY_BACKUP_STATE_KEY) ?? null;
  } catch {
    return emptyState('backup_state_unreadable');
  }
  if (!row) return emptyState('backup_state_missing');
  if (typeof row.value_json !== 'string') return emptyState('backup_state_unreadable');
  let doc;
  try { doc = JSON.parse(row.value_json); } catch { return emptyState('backup_state_unreadable'); }
  if (!isRecord(doc)) return emptyState('backup_state_unreadable');
  if (doc.schema !== RECOVERY_BACKUP_STATE_SCHEMA || doc.version !== RECOVERY_BACKUP_STATE_VERSION) {
    return { ...emptyState('backup_state_schema_mismatch'), present: true };
  }
  if (!Array.isArray(doc.backups) || !Array.isArray(doc.staging)) {
    return { ...emptyState('backup_state_shape_invalid'), present: true, schemaVerified: true };
  }
  // The runtime persists `security: normalizeSecurityMetadata(x)` and digests
  // the canonical JSON of {backups, staging, security, retention}. When the
  // security key is absent the loader substitutes the normalized empty value
  // before the digest check, so the same substitution is made here.
  const security = doc.security === undefined ? EMPTY_SECURITY : doc.security;
  let digest;
  try {
    digest = sha256Hex(canonicalJson({
      backups: doc.backups, staging: doc.staging, security, retention: doc.retention ?? null,
    }));
  } catch { return { ...emptyState('backup_state_shape_invalid'), present: true, schemaVerified: true }; }
  if (typeof doc.digest !== 'string' || doc.digest !== digest) {
    return { ...emptyState('backup_state_digest_mismatch'), present: true, schemaVerified: true };
  }
  return {
    present: true, available: true, code: null,
    schemaVerified: true, digestVerified: true,
    savedAt: isoOrNull(doc.savedAt),
    backups: doc.backups, staging: doc.staging,
    security, retention: doc.retention ?? null,
  };
}

function readLegacyBackups(db, tablePresent) {
  const out = {
    tablePresent, readable: true,
    total: 0, completed: 0, failed: 0, other: 0,
    totalBytes: 0, latestAt: null, latestCompletedAt: null,
    missingIntegrityHash: 0,
    byStatus: [], recentRows: [],
  };
  if (!tablePresent) return out;
  try {
    const totals = db.prepare(`SELECT COUNT(*) AS total,
      COALESCE(SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END), 0) AS completed,
      COALESCE(SUM(CASE WHEN status = 'failed' OR status = 'error' THEN 1 ELSE 0 END), 0) AS failed,
      COALESCE(SUM(size_bytes), 0) AS totalBytes,
      COALESCE(SUM(CASE WHEN integrity_hash IS NULL OR TRIM(integrity_hash) = '' THEN 1 ELSE 0 END), 0) AS missingIntegrityHash
      FROM backups`).get() ?? {};
    out.total = Number(totals.total) || 0;
    out.completed = Number(totals.completed) || 0;
    out.failed = Number(totals.failed) || 0;
    out.other = Math.max(0, out.total - out.completed - out.failed);
    out.totalBytes = Number(totals.totalBytes) || 0;
    out.missingIntegrityHash = Number(totals.missingIntegrityHash) || 0;
    const byStatus = db.prepare('SELECT status, COUNT(*) AS c FROM backups GROUP BY status ORDER BY status').all();
    out.byStatus = byStatus.map((row) => ({
      status: clipText(row?.status, 40) ?? 'unknown',
      count: Number(row?.c) || 0,
    })).sort((a, b) => compareText(a.status, b.status));
    const recent = db.prepare(`SELECT id, ts, status, size_bytes, integrity_hash FROM backups
      ORDER BY ts DESC, rowid DESC LIMIT ?`).all(RECOVERY_DIAGNOSTICS_MAX_LIMIT + 1);
    out.recentRows = recent.map((row) => ({
      id: clipText(row?.id, 200),
      ts: isoOrNull(row?.ts),
      status: clipText(row?.status, 40) ?? 'unknown',
      sizeBytes: finiteNonNegative(row?.size_bytes),
      integrityHashPresent: typeof row?.integrity_hash === 'string' && row.integrity_hash.trim().length > 0,
    }));
    const latest = db.prepare('SELECT ts FROM backups ORDER BY ts DESC, rowid DESC LIMIT 1').get() ?? null;
    out.latestAt = isoOrNull(latest?.ts);
    const completed = db.prepare("SELECT ts FROM backups WHERE status = 'completed' ORDER BY ts DESC, rowid DESC LIMIT 1").get() ?? null;
    out.latestCompletedAt = isoOrNull(completed?.ts);
  } catch {
    out.readable = false;
  }
  return out;
}

function classifyRecoveryResult(raw) {
  let parsed;
  try { parsed = JSON.parse(raw); } catch { return { valid: false, ok: null, synthetic: false }; }
  if (!isRecord(parsed)) return { valid: false, ok: null, synthetic: false };
  const synthetic = parsed.synthetic === true;
  if (typeof parsed.ok !== 'boolean') return { valid: false, ok: null, synthetic };
  return { valid: true, ok: parsed.ok, synthetic };
}

function readRecoveryTests(db, tablePresent, backupsTablePresent) {
  const out = {
    tablePresent, readable: true,
    totalRows: 0, scannedRows: 0, scanLimit: RECOVERY_MAX_RECOVERY_TEST_SCAN, scanTruncated: false,
    completed: 0, unfinished: 0,
    validResults: 0, ok: 0, failed: 0, synthetic: 0, invalidResult: 0,
    latestVerifiedAt: null, latestFailedAt: null, latestAt: null,
    orphanBackupReferences: 0,
    recentRows: [],
  };
  if (!tablePresent) return out;
  try {
    out.totalRows = Number(db.prepare('SELECT COUNT(*) AS c FROM recovery_tests').get()?.c) || 0;
    const rows = db.prepare(`SELECT id, backup_id, started_at, finished_at, result_json FROM recovery_tests
      ORDER BY (finished_at IS NULL) ASC, COALESCE(finished_at, started_at) DESC, rowid DESC LIMIT ?`)
      .all(RECOVERY_MAX_RECOVERY_TEST_SCAN + 1);
    out.scanTruncated = rows.length > RECOVERY_MAX_RECOVERY_TEST_SCAN;
    const scanned = rows.slice(0, RECOVERY_MAX_RECOVERY_TEST_SCAN);
    out.scannedRows = scanned.length;
    let latestVerifiedMs = null;
    let latestFailedMs = null;
    let latestMs = null;
    for (const row of scanned) {
      const finishedMs = toMs(row?.finished_at);
      const startedMs = toMs(row?.started_at);
      if (finishedMs === null) out.unfinished += 1; else out.completed += 1;
      const classification = classifyRecoveryResult(row?.result_json);
      if (classification.synthetic) out.synthetic += 1;
      if (!classification.valid) out.invalidResult += 1;
      else {
        out.validResults += 1;
        // Only a finished, non-synthetic row counts as restore evidence, the
        // same rule the readiness backup observation applies.
        if (!classification.synthetic && finishedMs !== null) {
          if (classification.ok) {
            out.ok += 1;
            if (latestVerifiedMs === null || finishedMs > latestVerifiedMs) latestVerifiedMs = finishedMs;
          } else {
            out.failed += 1;
            if (latestFailedMs === null || finishedMs > latestFailedMs) latestFailedMs = finishedMs;
          }
        }
      }
      const rowMs = finishedMs ?? startedMs;
      if (rowMs !== null && (latestMs === null || rowMs > latestMs)) latestMs = rowMs;
      out.recentRows.push({
        finishedAt: finishedMs === null ? null : new Date(finishedMs).toISOString(),
        startedAt: startedMs === null ? null : new Date(startedMs).toISOString(),
        valid: classification.valid,
        ok: classification.valid && !classification.synthetic ? classification.ok : null,
        synthetic: classification.synthetic,
        backupId: clipText(row?.backup_id, 200),
      });
    }
    out.latestVerifiedAt = latestVerifiedMs === null ? null : new Date(latestVerifiedMs).toISOString();
    out.latestFailedAt = latestFailedMs === null ? null : new Date(latestFailedMs).toISOString();
    out.latestAt = latestMs === null ? null : new Date(latestMs).toISOString();
    if (backupsTablePresent) {
      out.orphanBackupReferences = Number(db.prepare(`SELECT COUNT(*) AS c FROM recovery_tests rt
        WHERE NOT EXISTS (SELECT 1 FROM backups b WHERE b.id = rt.backup_id)`).get()?.c) || 0;
    }
  } catch {
    out.readable = false;
  }
  return out;
}

function readRevokedDevices(db, tablePresent) {
  if (!tablePresent) return { tablePresent: false, revokedCount: null };
  try {
    const row = db.prepare("SELECT COUNT(*) AS c FROM devices WHERE state = 'revoked' OR revoked_at IS NOT NULL").get() ?? null;
    return { tablePresent: true, revokedCount: Number(row?.c) || 0 };
  } catch {
    return { tablePresent: true, revokedCount: null };
  }
}

/**
 * Read every fact this endpoint reports with SELECT statements only. The DB
 * handle is never asked to write, create a table or migrate. A malformed /
 * missing row is represented with a fixed code, never a raw error message.
 */
export function readRecoveryDiagnosticsSnapshot(db) {
  if (!db || typeof db.prepare !== 'function') {
    throw new TypeError('readRecoveryDiagnosticsSnapshot requires a SQLite database handle');
  }
  let tables = null;
  try {
    tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()
      .map((row) => (row && typeof row.name === 'string' ? row.name : null))
      .filter((name) => name !== null));
  } catch {
    tables = null;
  }
  if (tables === null) {
    return {
      tablesReadable: false,
      state: emptyState('backup_state_unreadable'),
      legacyBackups: { tablePresent: false, readable: false, total: 0, completed: 0, failed: 0, other: 0, totalBytes: 0, latestAt: null, latestCompletedAt: null, missingIntegrityHash: 0, byStatus: [], recentRows: [] },
      recoveryTests: { tablePresent: false, readable: false, totalRows: 0, scannedRows: 0, scanLimit: RECOVERY_MAX_RECOVERY_TEST_SCAN, scanTruncated: false, completed: 0, unfinished: 0, validResults: 0, ok: 0, failed: 0, synthetic: 0, invalidResult: 0, latestVerifiedAt: null, latestFailedAt: null, latestAt: null, orphanBackupReferences: 0, recentRows: [] },
      revokedDevices: { tablePresent: false, revokedCount: null },
    };
  }
  const has = (name) => tables.has(name);
  const state = readBackupState(db, has('workforce_settings'));
  const legacyBackups = readLegacyBackups(db, has('backups'));
  const recoveryTests = readRecoveryTests(db, has('recovery_tests'), has('backups'));
  const revokedDevices = readRevokedDevices(db, has('devices'));
  return { tablesReadable: true, state, legacyBackups, recoveryTests, revokedDevices };
}

// ---------------------------------------------------------------------------
// Pure deterministic projection over an already-loaded snapshot.
// ---------------------------------------------------------------------------

function selectSample(list, limit, truncatedLists, name) {
  if (list.length > limit) {
    truncatedLists.push(name);
    return list.slice(0, limit);
  }
  return list;
}

/**
 * Build the content-free diagnostics projection. Does not touch a database,
 * clock, filesystem, network or process: same snapshot + now + limit always
 * produces identical JSON.
 */
export function buildRecoveryDiagnostics({ now, limit = RECOVERY_DIAGNOSTICS_DEFAULT_LIMIT, snapshot } = {}) {
  assertLimit(limit);
  if (typeof now !== 'number' || !Number.isFinite(now) || now < 0) {
    throw new RangeError('now must be a finite non-negative epoch millisecond value');
  }
  if (!isRecord(snapshot) || !isRecord(snapshot.state)) {
    throw new TypeError('a recovery diagnostics snapshot is required');
  }
  const nowMs = Math.floor(now);
  const truncatedLists = [];
  const state = snapshot.state;
  const legacy = isRecord(snapshot.legacyBackups) ? snapshot.legacyBackups : null;
  const drills = isRecord(snapshot.recoveryTests) ? snapshot.recoveryTests : null;
  const revokedDevices = isRecord(snapshot.revokedDevices) ? snapshot.revokedDevices : { tablePresent: false, revokedCount: null };

  // --- persisted encrypted backup ledger (only when digest-verified) --------
  let backup = null;
  let staging = null;
  let security = null;
  let retention = null;
  if (state.available === true) {
    const rawBackups = Array.isArray(state.backups) ? state.backups : [];
    const rawStaging = Array.isArray(state.staging) ? state.staging : [];
    const backupIds = new Set();
    const bySourceRaw = {};
    for (const id of KNOWN_BACKUP_SOURCES) bySourceRaw[id] = 0;
    let totalBytes = 0;
    let bytesMissing = 0;
    let missingArchiveSha256 = 0;
    let missingCreatedAt = 0;
    let futureCreatedAt = 0;
    let idempotencyKeys = 0;
    let malformedRecords = 0;
    let latestMs = null;
    let oldestMs = null;
    const normalizedBackups = [];
    for (const record of rawBackups) {
      if (!isRecord(record)) { malformedRecords += 1; continue; }
      const id = clipText(record.id, 200);
      if (id === null) { malformedRecords += 1; continue; }
      backupIds.add(id);
      const createdMs = toMs(record.createdAt);
      if (createdMs === null) missingCreatedAt += 1;
      else {
        if (createdMs > nowMs + RECOVERY_FUTURE_SKEW_MS) futureCreatedAt += 1;
        if (latestMs === null || createdMs > latestMs) latestMs = createdMs;
        if (oldestMs === null || createdMs < oldestMs) oldestMs = createdMs;
      }
      const bytes = finiteNonNegative(record.bytes);
      if (bytes === null) bytesMissing += 1; else totalBytes += bytes;
      const shaPresent = typeof record.archiveSha256 === 'string' && record.archiveSha256.trim().length > 0;
      if (!shaPresent) missingArchiveSha256 += 1;
      if (typeof record.idempotencyKey === 'string' && record.idempotencyKey.length > 0) idempotencyKeys += 1;
      const sources = Array.isArray(record.sources) ? record.sources : [];
      const normalizedSources = [];
      for (const source of sources) {
        if (typeof source !== 'string') continue;
        normalizedSources.push(source.slice(0, 80));
        if (Object.prototype.hasOwnProperty.call(bySourceRaw, source)) bySourceRaw[source] += 1;
      }
      const manifestFiles = isRecord(record.manifest) && Array.isArray(record.manifest.files) ? record.manifest.files.length : null;
      normalizedBackups.push({
        id,
        createdMs,
        createdAt: createdMs === null ? null : new Date(createdMs).toISOString(),
        ageMs: createdMs === null ? null : nowMs - createdMs,
        bytes,
        archiveSha256Present: shaPresent,
        sourceCount: normalizedSources.length,
        manifestFileCount: finiteNonNegative(manifestFiles),
        lossCount: Array.isArray(record.losses) ? record.losses.length : null,
        idempotencyKeyPresent: typeof record.idempotencyKey === 'string' && record.idempotencyKey.length > 0,
      });
    }
    normalizedBackups.sort((a, b) => {
      if (a.createdMs !== null && b.createdMs !== null && a.createdMs !== b.createdMs) return b.createdMs - a.createdMs;
      if ((a.createdMs === null) !== (b.createdMs === null)) return a.createdMs === null ? 1 : -1;
      return compareText(a.id, b.id);
    });
    const duplicateIds = rawBackups.length - backupIds.size;
    backup = {
      count: rawBackups.length,
      malformedRecords,
      duplicateIds,
      totalBytes,
      bytesMissing,
      missingArchiveSha256,
      missingCreatedAt,
      futureCreatedAt,
      withIdempotencyKey: idempotencyKeys,
      latestCreatedAt: latestMs === null ? null : new Date(latestMs).toISOString(),
      latestAgeMs: latestMs === null ? null : nowMs - latestMs,
      oldestCreatedAt: oldestMs === null ? null : new Date(oldestMs).toISOString(),
      bySource: Object.fromEntries(Object.entries(bySourceRaw).sort(([a], [b]) => compareText(a, b))),
      recent: selectSample(normalizedBackups, limit, truncatedLists, 'backup.recent'),
    };

    // --- staging leftovers ---------------------------------------------------
    let pendingCount = 0;
    let committedCount = 0;
    let stalePending = 0;
    let futurePending = 0;
    let pendingMissingArchive = 0;
    let stagingMissingCreatedAt = 0;
    let malformedStaging = 0;
    const normalizedStaging = [];
    for (const item of rawStaging) {
      if (!isRecord(item)) { malformedStaging += 1; continue; }
      const stagingId = clipText(item.stagingId, 120);
      if (stagingId === null) { malformedStaging += 1; continue; }
      const createdMs = toMs(item.createdAt);
      const committed = typeof item.committedAt === 'string' && item.committedAt.length > 0;
      if (committed) committedCount += 1; else {
        pendingCount += 1;
        if (createdMs === null) stagingMissingCreatedAt += 1;
        else {
          if (nowMs - createdMs > RECOVERY_STAGING_STALE_MS) stalePending += 1;
          if (createdMs > nowMs + RECOVERY_FUTURE_SKEW_MS) futurePending += 1;
        }
        const archiveId = typeof item.archiveId === 'string' ? item.archiveId : null;
        if (archiveId === null || !backupIds.has(archiveId)) pendingMissingArchive += 1;
      }
      normalizedStaging.push({
        stagingId,
        archiveId: clipText(item.archiveId, 200),
        createdAt: createdMs === null ? null : new Date(createdMs).toISOString(),
        committed,
        ageMs: createdMs === null ? null : nowMs - createdMs,
        stagedFileCount: finiteNonNegative(item.stagedFileCount),
        preservedFileCount: finiteNonNegative(item.preservedFileCount),
      });
    }
    normalizedStaging.sort((a, b) => {
      if (a.committed !== b.committed) return a.committed ? 1 : -1;
      const aMs = toMs(a.createdAt); const bMs = toMs(b.createdAt);
      if (aMs !== null && bMs !== null && aMs !== bMs) return aMs - bMs;
      if ((aMs === null) !== (bMs === null)) return aMs === null ? 1 : -1;
      return compareText(a.stagingId, b.stagingId);
    });
    staging = {
      total: rawStaging.length,
      malformedRecords: malformedStaging,
      pending: pendingCount,
      committed: committedCount,
      stalePending,
      futurePending,
      pendingMissingArchive,
      missingCreatedAt: stagingMissingCreatedAt,
      recent: selectSample(normalizedStaging, limit, truncatedLists, 'staging.recent'),
    };

    // --- security metadata (counts only) ------------------------------------
    const sec = isRecord(state.security) ? state.security : {};
    const epochs = {};
    let epochTotal = 0;
    for (const domain of EPOCH_DOMAINS) {
      const value = isRecord(sec.epochs) ? sec.epochs[domain] : undefined;
      epochs[domain] = Number.isSafeInteger(value) && value >= 0 ? value : null;
      if (epochs[domain] !== null) epochTotal += epochs[domain];
    }
    security = {
      epochs,
      epochTotal,
      revokedCount: Array.isArray(sec.revoked) ? sec.revoked.length : null,
      publishedCount: Array.isArray(sec.published) ? sec.published.length : null,
      revokedDeviceRows: revokedDevices.revokedCount === null ? null : revokedDevices.revokedCount,
    };

    // --- last applied retention policy -------------------------------------
    const ret = isRecord(state.retention) ? state.retention : null;
    retention = {
      configured: ret !== null,
      keepLast: ret ? finiteNonNegative(ret.keepLast) : null,
      keepDays: ret ? finiteNonNegative(ret.keepDays) : null,
      appliedAt: ret ? isoOrNull(ret.appliedAt) : null,
      removedCount: ret ? finiteNonNegative(ret.removedCount) : null,
    };
  }

  // --- legacy full-DB backup rows (persisted `backups` table) ---------------
  const legacyBackups = {
    tablePresent: legacy?.tablePresent === true,
    readable: legacy?.readable !== false,
    total: 0, completed: 0, failed: 0, other: 0, totalBytes: 0,
    latestAt: null, latestAgeMs: null, latestCompletedAt: null, latestCompletedAgeMs: null,
    missingIntegrityHash: 0, byStatus: [], recent: [],
  };
  if (legacy && legacy.readable !== false) {
    legacyBackups.total = Number(legacy.total) || 0;
    legacyBackups.completed = Number(legacy.completed) || 0;
    legacyBackups.failed = Number(legacy.failed) || 0;
    legacyBackups.other = Number(legacy.other) || 0;
    legacyBackups.totalBytes = Number(legacy.totalBytes) || 0;
    legacyBackups.missingIntegrityHash = Number(legacy.missingIntegrityHash) || 0;
    legacyBackups.byStatus = Array.isArray(legacy.byStatus) ? legacy.byStatus.map((row) => ({ status: row.status, count: row.count })) : [];
    const latestMs = toMs(legacy.latestAt);
    const completedMs = toMs(legacy.latestCompletedAt);
    legacyBackups.latestAt = latestMs === null ? null : new Date(latestMs).toISOString();
    legacyBackups.latestAgeMs = latestMs === null ? null : nowMs - latestMs;
    legacyBackups.latestCompletedAt = completedMs === null ? null : new Date(completedMs).toISOString();
    legacyBackups.latestCompletedAgeMs = completedMs === null ? null : nowMs - completedMs;
    const rows = Array.isArray(legacy.recentRows) ? legacy.recentRows : [];
    if (legacyBackups.total > limit) truncatedLists.push('legacyBackups.recent');
    legacyBackups.recent = rows.slice(0, limit);
  }

  // --- persisted restore/recovery drill rows --------------------------------
  const recoveryDrills = {
    tablePresent: drills?.tablePresent === true,
    readable: drills?.readable !== false,
    totalRows: 0, scannedRows: 0,
    scanLimit: RECOVERY_MAX_RECOVERY_TEST_SCAN, scanTruncated: false,
    completed: 0, unfinished: 0, validResults: 0,
    ok: 0, failed: 0, synthetic: 0, invalidResult: 0,
    latestVerifiedAt: null, latestVerifiedAgeMs: null, latestFailedAt: null,
    latestAt: null, orphanBackupReferences: 0, recent: [],
  };
  if (drills && drills.readable !== false) {
    recoveryDrills.totalRows = Number(drills.totalRows) || 0;
    recoveryDrills.scannedRows = Number(drills.scannedRows) || 0;
    recoveryDrills.scanTruncated = drills.scanTruncated === true;
    recoveryDrills.completed = Number(drills.completed) || 0;
    recoveryDrills.unfinished = Number(drills.unfinished) || 0;
    recoveryDrills.validResults = Number(drills.validResults) || 0;
    recoveryDrills.ok = Number(drills.ok) || 0;
    recoveryDrills.failed = Number(drills.failed) || 0;
    recoveryDrills.synthetic = Number(drills.synthetic) || 0;
    recoveryDrills.invalidResult = Number(drills.invalidResult) || 0;
    const verifiedMs = toMs(drills.latestVerifiedAt);
    recoveryDrills.latestVerifiedAt = verifiedMs === null ? null : new Date(verifiedMs).toISOString();
    recoveryDrills.latestVerifiedAgeMs = verifiedMs === null ? null : nowMs - verifiedMs;
    recoveryDrills.latestFailedAt = isoOrNull(drills.latestFailedAt);
    recoveryDrills.latestAt = isoOrNull(drills.latestAt);
    recoveryDrills.orphanBackupReferences = Number(drills.orphanBackupReferences) || 0;
    const rows = Array.isArray(drills.recentRows) ? drills.recentRows : [];
    if (recoveryDrills.totalRows > limit) truncatedLists.push('recoveryDrills.recent');
    recoveryDrills.recent = rows.slice(0, limit);
  }

  // --- aggregate findings (fixed text; counts only) -------------------------
  const findings = [];
  const addFinding = (severity, code, message, recommendationCode) => {
    findings.push({
      severity, code, message,
      recommendation: { code: recommendationCode, text: RECOMMENDATIONS[recommendationCode] },
      automaticAction: 'none',
    });
  };
  const stateIsAvailable = state.available === true;
  if (snapshot.tablesReadable === false) {
    addFinding('critical', 'recovery_tables_unreadable',
      'The local SQLite table list could not be read; no persisted recovery evidence is projected.', 'review_backup_state');
  }
  if (!stateIsAvailable) {
    if (state.code === 'backup_state_missing') {
      addFinding('warning', 'backup_state_missing',
        'No persisted encrypted backup ledger row (v7.backup.state.v1) exists yet.', 'review_backup_state');
    } else {
      const fixed = ['backup_state_unreadable', 'backup_state_schema_mismatch', 'backup_state_shape_invalid', 'backup_state_digest_mismatch'];
      const code = fixed.includes(state.code) ? state.code : 'backup_state_unreadable';
      addFinding('critical', 'backup_state_integrity_failed',
        `The persisted encrypted backup ledger failed verification (${code}); its contents were not projected.`, 'review_backup_state');
    }
  }
  if (stateIsAvailable) {
    if (backup.count === 0) {
      addFinding('warning', 'no_encrypted_backup_recorded',
        'The encrypted backup ledger is valid but contains no backup records.', 'review_encrypted_backups');
    }
    if (backup.missingCreatedAt > 0 || (backup.latestAgeMs !== null && backup.latestAgeMs > RECOVERY_BACKUP_STALE_MS)) {
      if (backup.missingCreatedAt > 0) {
        addFinding('warning', 'backup_timestamp_invalid',
          `${backup.missingCreatedAt} encrypted backup records have no parseable createdAt timestamp.`, 'review_backup_state');
      }
      if (backup.latestAgeMs !== null && backup.latestAgeMs > RECOVERY_BACKUP_STALE_MS) {
        addFinding('warning', 'encrypted_backup_stale',
          `The newest encrypted backup is ${backup.latestAgeMs} ms old, beyond ${RECOVERY_BACKUP_STALE_MS} ms.`, 'review_encrypted_backups');
      }
    }
    if (backup.futureCreatedAt > 0) {
      addFinding('warning', 'backup_timestamp_in_future',
        `${backup.futureCreatedAt} encrypted backup records have a createdAt timestamp ahead of the injected clock.`, 'review_backup_state');
    }
    if (backup.missingArchiveSha256 > 0) {
      addFinding('warning', 'backup_integrity_reference_missing',
        `${backup.missingArchiveSha256} encrypted backup records have no archiveSha256 integrity reference.`, 'review_backup_state');
    }
    if (backup.duplicateIds > 0) {
      addFinding('warning', 'backup_id_duplicate',
        `${backup.duplicateIds} encrypted backup records duplicate an existing id.`, 'review_backup_state');
    }
    if (backup.malformedRecords > 0 || staging.malformedRecords > 0) {
      addFinding('warning', 'backup_state_entry_malformed',
        `The digest-verified ledger contains malformed entries: backups=${backup.malformedRecords}, staging=${staging.malformedRecords}.`, 'review_backup_state');
    }
    if (staging.pending > 0) {
      addFinding('warning', 'restore_staging_pending',
        `${staging.pending} restore staging session(s) are uncommitted; staged files are plaintext under the controlled staging directory.`, 'review_restore_staging');
    }
    if (staging.stalePending > 0) {
      addFinding('warning', 'restore_staging_stale',
        `${staging.stalePending} uncommitted restore staging session(s) are older than ${RECOVERY_STAGING_STALE_MS} ms.`, 'review_restore_staging');
    }
    if (staging.pendingMissingArchive > 0) {
      addFinding('warning', 'restore_staging_archive_missing',
        `${staging.pendingMissingArchive} uncommitted restore staging session(s) reference an archive id that is not in the backup ledger.`, 'review_restore_staging');
    }
    if (security && security.revokedDeviceRows !== null && security.revokedDeviceRows > 0) {
      addFinding('info', 'revoked_devices_present',
        `${security.revokedDeviceRows} revoked device row(s) are present; the restore security gate refuses backups that predate a revocation.`, 'review_revocation_ledger');
    }
    if (!retention.configured) {
      addFinding('info', 'backup_retention_unset',
        'No owner retention policy has been applied to the encrypted backup ledger.', 'review_retention_policy');
    }
  }
  if (legacyBackups.readable && legacyBackups.total > 0) {
    if (legacyBackups.failed > 0 || legacyBackups.other > 0) {
      addFinding('warning', 'legacy_backup_not_completed',
        `The legacy full-DB backups table has non-completed rows: failed=${legacyBackups.failed}, other=${legacyBackups.other}.`, 'review_legacy_backups');
    }
    if (legacyBackups.missingIntegrityHash > 0) {
      addFinding('warning', 'legacy_backup_integrity_missing',
        `${legacyBackups.missingIntegrityHash} legacy full-DB backup rows have no integrity hash.`, 'review_legacy_backups');
    }
  }
  if (recoveryDrills.readable) {
    if (recoveryDrills.failed > 0) {
      addFinding('critical', 'restore_drill_failed',
        `${recoveryDrills.failed} persisted restore/recovery drill row(s) report ok=false (latest ${recoveryDrills.latestFailedAt ?? 'unknown'}).`, 'review_restore_drills');
    }
    if (recoveryDrills.ok === 0 && recoveryDrills.failed === 0) {
      if (recoveryDrills.synthetic > 0) {
        addFinding('warning', 'restore_drill_not_recorded',
          'No non-synthetic verified restore drill is persisted; only synthetic recovery test rows exist and they are not evidence.', 'review_restore_drills');
      } else {
        addFinding('warning', 'restore_drill_not_recorded',
          'No non-synthetic verified restore drill is persisted.', 'review_restore_drills');
      }
    } else if (recoveryDrills.ok > 0 && recoveryDrills.latestVerifiedAgeMs !== null && recoveryDrills.latestVerifiedAgeMs > RECOVERY_RESTORE_STALE_MS) {
      addFinding('warning', 'restore_drill_stale',
        `The newest verified restore drill is ${recoveryDrills.latestVerifiedAgeMs} ms old, beyond ${RECOVERY_RESTORE_STALE_MS} ms.`, 'review_restore_drills');
    }
    if (recoveryDrills.synthetic > 0) {
      addFinding('info', 'restore_drill_synthetic_ignored',
        `${recoveryDrills.synthetic} synthetic recovery test row(s) are counted but ignored as verified restore evidence.`, 'review_restore_drills');
    }
    if (recoveryDrills.invalidResult > 0) {
      addFinding('warning', 'recovery_test_result_invalid',
        `${recoveryDrills.invalidResult} persisted recovery test rows have an unreadable or non-boolean result; content was not copied.`, 'review_restore_drills');
    }
    if (recoveryDrills.orphanBackupReferences > 0) {
      addFinding('info', 'recovery_test_unknown_backup',
        `${recoveryDrills.orphanBackupReferences} recovery test row(s) reference a legacy backup id that no longer exists.`, 'review_restore_drills');
    }
    if (recoveryDrills.scanTruncated) {
      addFinding('info', 'recovery_test_scan_truncated',
        `Only the newest ${recoveryDrills.scanLimit} recovery test rows were classified (total ${recoveryDrills.totalRows}); counts describe the scanned window.`, 'review_restore_drills');
    }
  }
  if (legacy && legacy.tablePresent === true && legacy.readable === false) {
    addFinding('warning', 'legacy_backup_table_unreadable',
      'The legacy full-DB backups table exists but could not be read; no counts are reported.', 'review_legacy_backups');
  }
  if (drills && drills.tablePresent === true && drills.readable === false) {
    addFinding('warning', 'recovery_test_table_unreadable',
      'The persisted recovery_tests table exists but could not be read; no counts are reported.', 'review_restore_drills');
  }

  findings.sort((a, b) => (SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity]) || compareText(a.code, b.code));
  const bySeverity = { critical: 0, warning: 0, info: 0 };
  for (const finding of findings) if (finding.severity in bySeverity) bySeverity[finding.severity] += 1;

  const actionByCode = new Map();
  for (const finding of findings) {
    const code = finding.recommendation.code;
    if (!actionByCode.has(code)) {
      actionByCode.set(code, {
        code, text: finding.recommendation.text,
        highestSeverity: finding.severity, automatic: false,
      });
    }
  }
  const recommendedOwnerActions = [...actionByCode.values()].sort((a, b) => (
    (SEVERITY_RANK[b.highestSeverity] - SEVERITY_RANK[a.highestSeverity]) || compareText(a.code, b.code)));

  const status = (bySeverity.critical + bySeverity.warning) > 0 ? 'attention' : 'nominal';

  return {
    schema: RECOVERY_DIAGNOSTICS_SCHEMA,
    version: RECOVERY_DIAGNOSTICS_VERSION,
    route: { method: 'GET', path: RECOVERY_DIAGNOSTICS_PATH },
    readOnly: true,
    advisoryOnly: true,
    actionsAvailable: false,
    automaticActions: [],
    asOf: new Date(nowMs).toISOString(),
    nowMs,
    limits: {
      limit,
      maxLimit: RECOVERY_DIAGNOSTICS_MAX_LIMIT,
      truncated: truncatedLists.length > 0,
      truncatedLists,
    },
    summary: {
      status,
      findingCount: findings.length,
      bySeverity,
      encryptedBackupCount: stateIsAvailable ? backup.count : null,
      pendingStagingCount: stateIsAvailable ? staging.pending : null,
      legacyBackupCount: legacyBackups.readable && legacyBackups.tablePresent ? legacyBackups.total : null,
      verifiedRestoreDrillAt: recoveryDrills.readable ? recoveryDrills.latestVerifiedAt : null,
    },
    state: {
      stateKey: RECOVERY_BACKUP_STATE_KEY,
      present: state.present === true,
      available: stateIsAvailable,
      code: state.code ?? null,
      schemaVerified: state.schemaVerified === true,
      digestVerified: state.digestVerified === true,
      savedAt: isoOrNull(state.savedAt),
    },
    backup,
    staging,
    security,
    retention,
    legacyBackups,
    recoveryDrills,
    findings,
    recommendedOwnerActions,
    limitations: LIMITATIONS,
  };
}

const QUERY_ERROR_MESSAGES = Object.freeze({
  [RECOVERY_DIAGNOSTICS_ERROR_CODES.invalidQuery]: 'query may contain only a single optional limit parameter',
  [RECOVERY_DIAGNOSTICS_ERROR_CODES.invalidLimit]: `limit must be an integer from 1 to ${RECOVERY_DIAGNOSTICS_MAX_LIMIT}`,
  [RECOVERY_DIAGNOSTICS_ERROR_CODES.unavailable]: 'recovery diagnostics unavailable',
});

/**
 * Register the owner-only, GET-only consolidated recovery diagnostics route.
 * The existing central auth gate already answers 401 for signed-out callers
 * and 403 for a signed-in non-owner on every /api/v1/v7/* path that falls
 * through to its instance-owner branch; this module adds no auth bypass and
 * reads no caller-supplied actor/owner/tenant/clock. No other HTTP method is
 * registered, so the router answers 404 for every non-GET HTTP method.
 */
export function registerV7RecoveryDiagnosticsRoute(app, {
  db,
  now = () => Date.now(),
} = {}) {
  if (!app || typeof app.get !== 'function') throw new TypeError('app.get is required');
  if (!db || typeof db.prepare !== 'function') throw new TypeError('db is required');
  if (typeof now !== 'function') throw new TypeError('now must be a function');

  app.get(RECOVERY_DIAGNOSTICS_PATH, (c) => {
    c.header('cache-control', 'no-store');
    const fail = (status, code) => c.json({ error: QUERY_ERROR_MESSAGES[code], code }, status);
    try {
      let searchParams;
      try { searchParams = new URL(c.req.url).searchParams; } catch { return fail(400, RECOVERY_DIAGNOSTICS_ERROR_CODES.invalidQuery); }
      const parsed = parseRecoveryDiagnosticsQuery(searchParams);
      if (!parsed.ok) return fail(400, parsed.code);

      const nowMs = Math.floor(now());
      if (!Number.isFinite(nowMs) || nowMs < 0) return fail(500, RECOVERY_DIAGNOSTICS_ERROR_CODES.unavailable);

      const snapshot = readRecoveryDiagnosticsSnapshot(db);
      return c.json(buildRecoveryDiagnostics({ now: nowMs, limit: parsed.limit, snapshot }));
    } catch {
      return fail(500, RECOVERY_DIAGNOSTICS_ERROR_CODES.unavailable);
    }
  });
}
