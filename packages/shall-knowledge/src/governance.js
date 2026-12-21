// shall-knowledge governance — project-scoped lifecycle building blocks for
// engineering memory: pin/unpin, soft delete/restore, edit with optimistic
// concurrency and automatic snapshots, search, version history, freshness,
// export/import and retention.
//
// Additive only: KnowledgeService (index.js) and its HTTP routes are untouched.
// Every exported operation requires an explicit projectId and checks record
// ownership before reading or writing, so a record can never be acted on
// through another project's scope.

import { createHash, randomUUID } from 'node:crypto';
import { KnowledgeService, CONTEXT_CATEGORIES } from './index.js';

// Kept in sync with KnowledgeService in index.js (the list is not exported there).
const CLASSIFICATIONS = Object.freeze([
  'public', 'internal', 'confidential', 'highly_confidential', 'restricted',
]);

const DAY_MS = 86_400_000;
export const DEFAULT_STALE_AFTER_DAYS = 90;
export const RETENTION_DELETE_REASON = 'retention_expired';
export const RETENTION_ACTOR = 'system:retention';

let savepointCounter = 0;

/** Raised for optimistic-concurrency conflicts and lineage conflicts (HTTP 409 territory). */
export class KnowledgeConflictError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = 'KnowledgeConflictError';
    this.code = 'KNOWLEDGE_CONFLICT';
    this.status = 409;
    this.conflict = true;
    Object.assign(this, details);
  }
}

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function assertDb(db) {
  if (!db || typeof db.prepare !== 'function' || typeof db.exec !== 'function') {
    throw new Error('knowledge governance requires a store handle');
  }
}

function requireExplicitProjectId(projectId) {
  if (typeof projectId !== 'string' || projectId.length === 0 || projectId.trim() !== projectId) {
    throw new Error('an explicit projectId is required');
  }
}

function requireProject(db, projectId) {
  assertDb(db);
  requireExplicitProjectId(projectId);
  const row = db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId);
  if (!row) throw new Error(`project not found: ${projectId}`);
  return row.id;
}

function requireRecordId(recordId) {
  if (typeof recordId !== 'string' || recordId.length === 0 || recordId.trim() !== recordId) {
    throw new Error('recordId is required');
  }
}

// Not-found is deliberately identical for "no such record" and "record belongs
// to another project", so a caller in project B cannot probe project A's ids.
function requireOwnedRecord(db, { recordId, projectId, allowDeleted = false }) {
  requireProject(db, projectId);
  requireRecordId(recordId);
  const row = db.prepare('SELECT * FROM knowledge_records WHERE id = ? AND project_id = ?').get(recordId, projectId);
  if (!row) throw new Error('knowledge record not found in the explicit project');
  if (!allowDeleted && row.deleted_at != null) throw new Error('knowledge record is deleted');
  return row;
}

function requireActor(changedBy, label = 'changedBy') {
  if (changedBy === null || changedBy === undefined) return null;
  if (typeof changedBy !== 'string' || changedBy.trim() === '') {
    throw new Error(`${label} must be a non-empty string when provided`);
  }
  return changedBy;
}

function parseTime(value, label = 'now') {
  let date;
  if (value instanceof Date) {
    date = new Date(value.getTime());
  } else if (typeof value === 'number' && Number.isFinite(value)) {
    date = new Date(value);
  } else if (typeof value === 'string' && value.trim() !== '') {
    date = new Date(value);
  } else {
    throw new Error(`invalid ${label}`);
  }
  if (Number.isNaN(date.getTime())) throw new Error(`invalid ${label}`);
  return date;
}

// Savepoints make multi-statement governance writes atomic and still nest
// safely if a caller already opened a transaction on the same connection.
function withSavepoint(db, fn) {
  const name = `shall_governance_${++savepointCounter}`;
  db.exec(`SAVEPOINT ${name}`);
  try {
    const result = fn();
    db.exec(`RELEASE ${name}`);
    return result;
  } catch (err) {
    try {
      db.exec(`ROLLBACK TO ${name}`);
      db.exec(`RELEASE ${name}`);
    } catch {
      // The original error is the useful one.
    }
    throw err;
  }
}

function audit(db, { projectId, action, payload = {} }) {
  db.prepare('INSERT INTO audit_events (id, project_id, action, payload_json) VALUES (?,?,?,?)')
    .run(`ae_${randomUUID()}`, projectId, action, JSON.stringify(payload));
}

// The caller may pass the existing KnowledgeService instance. It must be bound
// to the same store handle so ownership checks and writes hit the same DB.
function resolveService(db, service) {
  const svc = service ?? new KnowledgeService(db);
  if (!svc || typeof svc.exportPackage !== 'function' || typeof svc.importPackage !== 'function') {
    throw new Error('a KnowledgeService-compatible service is required');
  }
  if (svc.db !== db) {
    throw new Error('service must use the same store handle as the governance call');
  }
  return svc;
}

function escapeLike(value) {
  return value.replace(/[\\%_]/g, '\\$&');
}

/**
 * Freshness for a knowledge record. The clock basis is verified_at when the
 * record is verified, else updated_at, else created_at. `stale` is purely
 * age-based (> staleAfterDays); verification is reported separately.
 *
 * @param {object} record raw row or camelCase governance view
 * @param {Date|string|number} [now=new Date()]
 * @param {{staleAfterDays?: number}} [options]
 */
export function freshnessFor(record, now = new Date(), options = {}) {
  if (!record || typeof record !== 'object') throw new Error('freshnessFor requires a knowledge record');
  const opts = options ?? {};
  const staleAfterDays = opts.staleAfterDays ?? DEFAULT_STALE_AFTER_DAYS;
  if (typeof staleAfterDays !== 'number' || !Number.isFinite(staleAfterDays) || staleAfterDays < 0) {
    throw new Error('staleAfterDays must be a non-negative number');
  }
  const nowDate = parseTime(now, 'now');
  const verifiedStatus = record.verification_status ?? record.verificationStatus ?? 'unverified';
  const verified = verifiedStatus === 'verified';
  const verifiedAt = record.verified_at ?? record.verifiedAt ?? null;
  const updatedAt = record.updated_at ?? record.updatedAt ?? null;
  const createdAt = record.created_at ?? record.createdAt ?? null;

  let basis = null;
  let timestamp = null;
  if (verifiedAt) {
    basis = 'verified_at';
    timestamp = verifiedAt;
  } else if (updatedAt) {
    basis = 'updated_at';
    timestamp = updatedAt;
  } else if (createdAt) {
    basis = 'created_at';
    timestamp = createdAt;
  }

  let ageDays = null;
  let stale = true;
  if (timestamp) {
    const when = parseTime(timestamp, 'record timestamp');
    ageDays = Math.max(0, Math.floor((nowDate.getTime() - when.getTime()) / DAY_MS));
    stale = ageDays > staleAfterDays;
  }

  return {
    ageDays,
    stale,
    verified,
    needsVerification: !verified,
    basis,
    staleAfterDays,
    asOf: nowDate.toISOString(),
  };
}

function toKnowledgeView(row, now = new Date()) {
  const pinnedAt = row.pinned_at ?? null;
  const deletedAt = row.deleted_at ?? null;
  return {
    id: row.id,
    projectId: row.project_id,
    repositoryId: row.repository_id ?? null,
    category: row.category,
    content: row.content,
    sourceUri: row.source_uri ?? null,
    gitRev: row.git_rev ?? null,
    docVersion: row.doc_version ?? null,
    contentHash: row.content_hash,
    classification: row.classification,
    approvalStatus: row.approval_status,
    verificationStatus: row.verification_status,
    verifiedAt: row.verified_at ?? null,
    source: {
      uri: row.source_uri ?? null,
      gitRev: row.git_rev ?? null,
      repositoryId: row.repository_id ?? null,
    },
    pinned: pinnedAt !== null,
    pinnedAt,
    retentionUntil: row.retention_until ?? null,
    deleted: deletedAt !== null,
    deletedAt,
    deletedReason: row.deleted_reason ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at ?? null,
    updatedBy: row.updated_by ?? null,
    freshness: freshnessFor(row, now),
  };
}

/** Read one record through an explicit project scope. */
export function getKnowledgeRecord(db, { recordId, projectId, includeDeleted = false, now = new Date() } = {}) {
  requireProject(db, projectId);
  if (typeof includeDeleted !== 'boolean') throw new Error('includeDeleted must be a boolean');
  parseTime(now, 'now');
  const row = requireOwnedRecord(db, { recordId, projectId, allowDeleted: true });
  if (!includeDeleted && row.deleted_at != null) throw new Error('knowledge record is deleted');
  return toKnowledgeView(row, now);
}

/** Pin (default) or unpin a live record. Idempotent; pinning keeps the first pinned_at. */
export function pinKnowledgeRecord(db, { recordId, projectId, pinned = true, changedBy = null } = {}) {
  if (typeof pinned !== 'boolean') throw new Error('pinned must be a boolean');
  const actor = requireActor(changedBy);
  const row = requireOwnedRecord(db, { recordId, projectId });
  const now = new Date().toISOString();

  return withSavepoint(db, () => {
    if (pinned) {
      if (row.pinned_at != null) {
        return { id: row.id, pinned: true, pinnedAt: row.pinned_at, changed: false };
      }
      const result = db.prepare(
        'UPDATE knowledge_records SET pinned_at = ?, updated_at = ?, updated_by = COALESCE(?, updated_by) WHERE id = ? AND project_id = ? AND deleted_at IS NULL'
      ).run(now, now, actor, recordId, projectId);
      if (Number(result.changes) !== 1) throw new Error('knowledge record could not be pinned');
      audit(db, { projectId, action: 'knowledge.pinned', payload: { id: recordId, pinnedAt: now, changedBy: actor } });
      return { id: recordId, pinned: true, pinnedAt: now, changed: true };
    }
    if (row.pinned_at == null) {
      return { id: row.id, pinned: false, pinnedAt: null, changed: false };
    }
    const result = db.prepare(
      'UPDATE knowledge_records SET pinned_at = NULL, updated_at = ?, updated_by = COALESCE(?, updated_by) WHERE id = ? AND project_id = ? AND deleted_at IS NULL'
    ).run(now, actor, recordId, projectId);
    if (Number(result.changes) !== 1) throw new Error('knowledge record could not be unpinned');
    audit(db, { projectId, action: 'knowledge.unpinned', payload: { id: recordId, unpinnedAt: now, changedBy: actor } });
    return { id: recordId, pinned: false, pinnedAt: null, changed: true };
  });
}

/** Convenience wrapper around pinKnowledgeRecord(pinned=false). */
export function unpinKnowledgeRecord(db, { recordId, projectId, changedBy = null } = {}) {
  return pinKnowledgeRecord(db, { recordId, projectId, pinned: false, changedBy });
}

/**
 * Soft delete: the row, its content and its version snapshots stay in SQLite.
 * A non-empty reason is mandatory. Already-deleted records are an idempotent
 * no-op. pinned_at is preserved so restore brings the pin back too.
 */
export function softDeleteKnowledgeRecord(db, { recordId, projectId, reason, changedBy = null } = {}) {
  const actor = requireActor(changedBy);
  if (typeof reason !== 'string' || reason.trim() === '') {
    throw new Error('a non-empty reason is required to soft-delete a knowledge record');
  }
  const row = requireOwnedRecord(db, { recordId, projectId, allowDeleted: true });
  if (row.deleted_at != null) {
    return {
      id: row.id,
      deleted: true,
      alreadyDeleted: true,
      deletedAt: row.deleted_at,
      deletedReason: row.deleted_reason,
    };
  }
  const now = new Date().toISOString();
  const cleanReason = reason.trim();
  return withSavepoint(db, () => {
    const result = db.prepare(
      'UPDATE knowledge_records SET deleted_at = ?, deleted_reason = ?, updated_at = ?, updated_by = COALESCE(?, updated_by) WHERE id = ? AND project_id = ? AND deleted_at IS NULL'
    ).run(now, cleanReason, now, actor, recordId, projectId);
    if (Number(result.changes) !== 1) throw new Error('knowledge record could not be soft-deleted');
    audit(db, { projectId, action: 'knowledge.soft_deleted', payload: { id: recordId, reason: cleanReason, changedBy: actor } });
    return { id: recordId, deleted: true, alreadyDeleted: false, deletedAt: now, deletedReason: cleanReason };
  });
}

/** Restore a soft-deleted record. Restoring a live record is a no-op. */
export function restoreKnowledgeRecord(db, { recordId, projectId, changedBy = null } = {}) {
  const actor = requireActor(changedBy);
  const row = requireOwnedRecord(db, { recordId, projectId, allowDeleted: true });
  if (row.deleted_at == null) {
    return { id: row.id, deleted: false, restored: false, deletedAt: null };
  }
  const now = new Date().toISOString();
  return withSavepoint(db, () => {
    const result = db.prepare(
      'UPDATE knowledge_records SET deleted_at = NULL, deleted_reason = NULL, updated_at = ?, updated_by = COALESCE(?, updated_by) WHERE id = ? AND project_id = ? AND deleted_at IS NOT NULL'
    ).run(now, actor, recordId, projectId);
    if (Number(result.changes) !== 1) throw new Error('knowledge record could not be restored');
    audit(db, { projectId, action: 'knowledge.restored', payload: { id: recordId, changedBy: actor } });
    return { id: recordId, deleted: false, restored: true, deletedAt: null };
  });
}

/** Set or clear (retentionUntil null) the retention deadline for a live record. */
export function setKnowledgeRetention(db, { recordId, projectId, retentionUntil = null, changedBy = null } = {}) {
  const actor = requireActor(changedBy);
  const row = requireOwnedRecord(db, { recordId, projectId });
  let retention = null;
  if (retentionUntil !== null && retentionUntil !== undefined) {
    retention = parseTime(retentionUntil, 'retentionUntil').toISOString();
  }
  if ((row.retention_until ?? null) === retention) {
    return { id: row.id, retentionUntil: retention, changed: false };
  }
  const now = new Date().toISOString();
  return withSavepoint(db, () => {
    const result = db.prepare(
      'UPDATE knowledge_records SET retention_until = ?, updated_at = ?, updated_by = COALESCE(?, updated_by) WHERE id = ? AND project_id = ? AND deleted_at IS NULL'
    ).run(retention, now, actor, recordId, projectId);
    if (Number(result.changes) !== 1) throw new Error('knowledge record retention could not be updated');
    audit(db, {
      projectId,
      action: retention === null ? 'knowledge.retention_cleared' : 'knowledge.retention_set',
      payload: { id: recordId, retentionUntil: retention, changedBy: actor },
    });
    return { id: recordId, retentionUntil: retention, changed: true };
  });
}

/**
 * Edit a live record in place. The SQLite trigger snapshots the OLD row
 * automatically; doc_version is incremented. Pass expectedDocVersion and/or
 * expectedContentHash for optimistic concurrency (mismatch throws
 * KnowledgeConflictError with code KNOWLEDGE_CONFLICT / status 409).
 *
 * Only the head (highest doc_version) of a (category, source_uri) lineage may
 * be edited in place; older rows are immutable history. Moving a record to a
 * source_uri that already exists in the same project/category is a conflict.
 */
export function editKnowledgeRecord(db, args = {}) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('editKnowledgeRecord requires an options object');
  const { recordId, projectId, changedBy = null, expectedDocVersion, expectedContentHash } = args;
  const actor = requireActor(changedBy);
  const row = requireOwnedRecord(db, { recordId, projectId });
  const has = (key) => Object.prototype.hasOwnProperty.call(args, key);

  const content = has('content') ? args.content : row.content;
  if (typeof content !== 'string' || content.trim() === '') throw new Error('content is required');
  const classification = has('classification') ? args.classification : row.classification;
  if (!CLASSIFICATIONS.includes(classification)) throw new Error(`invalid classification: ${classification}`);
  const sourceUri = has('sourceUri') ? (args.sourceUri ?? null) : (row.source_uri ?? null);
  if (sourceUri !== null && typeof sourceUri !== 'string') throw new Error('sourceUri must be a string or null');

  const expectedVersionProvided = expectedDocVersion !== undefined && expectedDocVersion !== null;
  const expectedHashProvided = expectedContentHash !== undefined && expectedContentHash !== null;
  if (expectedVersionProvided && String(expectedDocVersion) !== String(row.doc_version)) {
    throw new KnowledgeConflictError(
      `knowledge record conflict: expected doc_version ${expectedDocVersion} but found ${row.doc_version}`,
      { recordId: row.id, projectId, expectedDocVersion, actualDocVersion: row.doc_version },
    );
  }
  if (expectedHashProvided && expectedContentHash !== row.content_hash) {
    throw new KnowledgeConflictError(
      `knowledge record conflict: expected content hash ${expectedContentHash} but found ${row.content_hash}`,
      { recordId: row.id, projectId, expectedContentHash, actualContentHash: row.content_hash },
    );
  }

  const changedFields = [];
  if (content !== row.content) changedFields.push('content');
  if (classification !== row.classification) changedFields.push('classification');
  if (sourceUri !== (row.source_uri ?? null)) changedFields.push('source_uri');

  if (changedFields.length === 0) {
    return {
      id: row.id, docVersion: row.doc_version, contentHash: row.content_hash,
      changed: false, changedFields: [],
    };
  }

  const head = db.prepare(
    `SELECT id, doc_version FROM knowledge_records
     WHERE project_id = ? AND category = ? AND IFNULL(source_uri, '') = IFNULL(?, '')
     ORDER BY CAST(doc_version AS INTEGER) DESC, created_at DESC, rowid DESC LIMIT 1`
  ).get(projectId, row.category, row.source_uri);
  if (head && head.id !== row.id) {
    throw new KnowledgeConflictError(
      `knowledge record conflict: only the current version (${head.doc_version}) of a lineage may be edited`,
      { recordId: row.id, projectId, headId: head.id, actualDocVersion: row.doc_version },
    );
  }

  if ((sourceUri ?? '') !== (row.source_uri ?? '')) {
    const collision = db.prepare(
      `SELECT id FROM knowledge_records
       WHERE project_id = ? AND category = ? AND IFNULL(source_uri, '') = ? AND id <> ? LIMIT 1`
    ).get(projectId, row.category, sourceUri ?? '', row.id);
    if (collision) {
      throw new KnowledgeConflictError(
        'knowledge record conflict: target source lineage already exists in this project',
        { recordId: row.id, projectId, targetRecordId: collision.id, sourceUri },
      );
    }
  }

  const currentNumber = Number(row.doc_version ?? 1);
  if (!Number.isFinite(currentNumber)) {
    throw new Error('knowledge record has a non-numeric doc_version; cannot edit');
  }
  const nextDocVersion = String(currentNumber + 1);
  const nextHash = sha256(content);
  const now = new Date().toISOString();

  return withSavepoint(db, () => {
    // Guarded UPDATE re-checks the version/hash so a concurrent writer on
    // another connection cannot slip between the read above and this write.
    const result = db.prepare(
      `UPDATE knowledge_records
       SET content = ?, content_hash = ?, source_uri = ?, classification = ?, doc_version = ?,
           updated_at = ?, updated_by = COALESCE(?, updated_by)
       WHERE id = ? AND project_id = ? AND doc_version IS ? AND content_hash = ? AND deleted_at IS NULL`
    ).run(
      content, nextHash, sourceUri, classification, nextDocVersion,
      now, actor, recordId, projectId, row.doc_version, row.content_hash,
    );
    if (Number(result.changes) !== 1) {
      throw new KnowledgeConflictError('knowledge record conflict: record changed concurrently', {
        recordId, projectId,
        expectedDocVersion: row.doc_version, expectedContentHash: row.content_hash,
      });
    }
    audit(db, {
      projectId,
      action: 'knowledge.edited',
      payload: {
        id: recordId,
        fromDocVersion: row.doc_version,
        toDocVersion: nextDocVersion,
        fromContentHash: row.content_hash,
        toContentHash: nextHash,
        changedFields,
        changedBy: actor,
      },
    });
    return { id: recordId, docVersion: nextDocVersion, contentHash: nextHash, changed: true, changedFields };
  });
}

/**
 * Project-scoped search over live (or explicitly all) records.
 * LIKE wildcards in `query` are matched literally. Pinned records sort first,
 * then most recently updated. Returns camelCase views with source, verification,
 * pin, deletion and freshness metadata.
 */
export function searchKnowledge(db, {
  projectId, query = null, category = null, includeDeleted = false, limit = 50, now = new Date(),
} = {}) {
  requireProject(db, projectId);
  if (typeof includeDeleted !== 'boolean') throw new Error('includeDeleted must be a boolean');
  if (!Number.isInteger(limit) || limit < 1 || limit > 500) throw new Error('limit must be an integer between 1 and 500');
  if (category !== null && category !== undefined && !CONTEXT_CATEGORIES.includes(category)) {
    throw new Error(`unknown context category: ${category}`);
  }
  let text = null;
  if (query !== null && query !== undefined) {
    if (typeof query !== 'string') throw new Error('query must be a string');
    text = query.trim() === '' ? null : query.trim();
  }
  parseTime(now, 'now');

  const where = ['project_id = ?'];
  const params = [projectId];
  if (!includeDeleted) where.push('deleted_at IS NULL');
  if (category !== null && category !== undefined) {
    where.push('category = ?');
    params.push(category);
  }
  if (text !== null) {
    const pattern = `%${escapeLike(text)}%`;
    where.push("(content LIKE ? ESCAPE '\\' OR IFNULL(source_uri, '') LIKE ? ESCAPE '\\')");
    params.push(pattern, pattern);
  }
  params.push(limit);

  const rows = db.prepare(
    `SELECT * FROM knowledge_records WHERE ${where.join(' AND ')}
     ORDER BY (pinned_at IS NULL) ASC, COALESCE(updated_at, created_at) DESC, created_at DESC, id ASC
     LIMIT ?`
  ).all(...params);
  return rows.map((row) => toKnowledgeView(row, now));
}

/**
 * Superseded states of one record, oldest first. Ownership is checked through
 * the owning record; soft-deleted records still expose their history.
 */
export function listKnowledgeVersions(db, { recordId, projectId } = {}) {
  const record = requireOwnedRecord(db, { recordId, projectId, allowDeleted: true });
  const rows = db.prepare(
    `SELECT id, record_id, doc_version, snapshot_json, changed_by, changed_at
     FROM knowledge_record_versions WHERE record_id = ? ORDER BY changed_at ASC, rowid ASC`
  ).all(record.id);
  return rows.map((v) => {
    let snapshot;
    try {
      snapshot = JSON.parse(v.snapshot_json);
    } catch {
      throw new Error(`knowledge record version ${v.id} has an invalid snapshot`);
    }
    return {
      id: v.id,
      recordId: v.record_id,
      docVersion: v.doc_version ?? null,
      changedBy: v.changed_by ?? null,
      changedAt: v.changed_at,
      snapshot,
    };
  });
}

function exportRecordKey(record) {
  return JSON.stringify([record.category ?? null, record.sourceUri ?? '', record.docVersion ?? null, record.contentHash ?? null]);
}

function rowRecordKey(row) {
  return JSON.stringify([row.category ?? null, row.source_uri ?? '', row.doc_version ?? null, row.content_hash ?? null]);
}

/**
 * Portable v1 package for a project, excluding soft-deleted records.
 * Wraps KnowledgeService.exportPackage (same format and records) and
 * recomputes packageHash after removing tombstoned rows. Pin/retention state
 * is local governance metadata and is intentionally not part of the v1 package.
 * A supplied service must be bound to the same store handle as `db`.
 */
export function exportKnowledgePackage(db, { projectId, service } = {}) {
  requireProject(db, projectId);
  const svc = resolveService(db, service);
  const base = svc.exportPackage(projectId);
  if (!base || base.format !== 'shall-context-package' || base.version !== 1
      || base.projectId !== projectId || !Array.isArray(base.records)) {
    throw new Error('export service returned a package outside the explicit project');
  }

  const deletedRows = db.prepare(
    'SELECT category, source_uri, doc_version, content_hash FROM knowledge_records WHERE project_id = ? AND deleted_at IS NOT NULL'
  ).all(projectId);
  const deletedCounts = new Map();
  for (const row of deletedRows) {
    const key = rowRecordKey(row);
    deletedCounts.set(key, (deletedCounts.get(key) ?? 0) + 1);
  }

  const records = [];
  for (const rec of base.records) {
    const key = exportRecordKey(rec);
    const remaining = deletedCounts.get(key) ?? 0;
    if (remaining > 0) {
      deletedCounts.set(key, remaining - 1);
      continue;
    }
    records.push(rec);
  }
  return { ...base, records, packageHash: sha256(JSON.stringify(records)) };
}

function validatePackageForProject(projectId, pkg) {
  if (!pkg || typeof pkg !== 'object' || Array.isArray(pkg)) throw new Error('knowledge package must be an object');
  if (pkg.format !== 'shall-context-package' || pkg.version !== 1) throw new Error('unsupported package format');
  if (typeof pkg.projectId !== 'string' || pkg.projectId !== projectId) {
    throw new Error('package projectId must match the explicit projectId');
  }
  if (!Array.isArray(pkg.records)) throw new Error('package records must be an array');
  if (typeof pkg.packageHash !== 'string' || pkg.packageHash.length === 0) throw new Error('package hash is required');
  if (sha256(JSON.stringify(pkg.records)) !== pkg.packageHash) {
    throw new Error('package hash mismatch — refusing tampered package');
  }

  for (let i = 0; i < pkg.records.length; i++) {
    const r = pkg.records[i];
    const where = `invalid knowledge package record ${i}`;
    if (!r || typeof r !== 'object' || Array.isArray(r)) throw new Error(where);
    if (!CONTEXT_CATEGORIES.includes(r.category)) throw new Error(`${where}: unknown context category: ${r.category}`);
    if (typeof r.content !== 'string' || r.content.trim() === '') throw new Error(`${where}: content is required`);
    if (!CLASSIFICATIONS.includes(r.classification)) throw new Error(`${where}: invalid classification: ${r.classification}`);
    if (r.sourceUri !== null && r.sourceUri !== undefined && typeof r.sourceUri !== 'string') {
      throw new Error(`${where}: sourceUri must be a string or null`);
    }
    if (r.gitRev !== null && r.gitRev !== undefined && typeof r.gitRev !== 'string') {
      throw new Error(`${where}: gitRev must be a string or null`);
    }
    if (r.docVersion !== null && r.docVersion !== undefined
        && typeof r.docVersion !== 'string' && typeof r.docVersion !== 'number') {
      throw new Error(`${where}: docVersion must be a string`);
    }
    if (r.verificationStatus !== null && r.verificationStatus !== undefined
        && r.verificationStatus !== 'verified' && r.verificationStatus !== 'unverified') {
      throw new Error(`${where}: invalid verificationStatus: ${r.verificationStatus}`);
    }
    if (typeof r.contentHash !== 'string' || sha256(r.content) !== r.contentHash) {
      throw new Error(`record integrity failure in category ${r.category}`);
    }
  }
}

/**
 * Import a v1 package into the SAME explicitly named project. The package's
 * projectId must equal projectId; packages bound to another (or no) project are
 * rejected before any write. Every record is validated up front; the write then
 * runs inside a savepoint around KnowledgeService.importPackage, so a failure
 * leaves no partial import. Returns { projectId, imported, unchanged, total }.
 */
export function importKnowledgePackage(db, { projectId, service, pkg } = {}) {
  requireProject(db, projectId);
  const svc = resolveService(db, service);
  validatePackageForProject(projectId, pkg);
  return withSavepoint(db, () => {
    const res = svc.importPackage(projectId, pkg);
    return { projectId, imported: res.imported, unchanged: res.unchanged, total: res.total };
  });
}

/**
 * Soft-delete unpinned, live records whose retention_until is strictly before
 * `now`. This never hard-deletes anything: verified records are retired too
 * (recoverable with restoreKnowledgeRecord, content and history intact).
 * Pinned records, already-deleted records, future/no-deadline records and other
 * projects are untouched. dryRun reports the ids without writing.
 */
export function applyRetention(db, {
  projectId, now = new Date(), dryRun = false, changedBy = RETENTION_ACTOR,
} = {}) {
  requireProject(db, projectId);
  if (typeof dryRun !== 'boolean') throw new Error('dryRun must be a boolean');
  const actor = requireActor(changedBy) ?? RETENTION_ACTOR;
  const nowIso = parseTime(now, 'now').toISOString();

  const candidates = db.prepare(
    `SELECT id FROM knowledge_records
     WHERE project_id = ? AND deleted_at IS NULL AND pinned_at IS NULL
       AND retention_until IS NOT NULL
       AND julianday(retention_until) IS NOT NULL
       AND julianday(retention_until) < julianday(?)
     ORDER BY retention_until ASC, id ASC`
  ).all(projectId, nowIso);
  const candidateIds = candidates.map((r) => r.id);

  if (dryRun || candidateIds.length === 0) {
    return { projectId, now: nowIso, dryRun, ids: candidateIds, count: candidateIds.length };
  }

  return withSavepoint(db, () => {
    const stmt = db.prepare(
      `UPDATE knowledge_records
       SET deleted_at = ?, deleted_reason = ?, updated_at = ?, updated_by = ?
       WHERE id = ? AND project_id = ? AND deleted_at IS NULL AND pinned_at IS NULL`
    );
    const ids = [];
    for (const id of candidateIds) {
      const result = stmt.run(nowIso, RETENTION_DELETE_REASON, nowIso, actor, id, projectId);
      if (Number(result.changes) === 1) ids.push(id);
    }
    if (ids.length > 0) {
      audit(db, {
        projectId,
        action: 'knowledge.retention_applied',
        payload: { ids, now: nowIso, reason: RETENTION_DELETE_REASON, changedBy: actor },
      });
    }
    return { projectId, now: nowIso, dryRun: false, ids, count: ids.length };
  });
}
