// W787 — durable Local CI evidence + merge-policy store, trusted gate
// provider and owner-only HTTP surface.
//
// This module is the persistence/wiring seam for the w781 deterministic Local
// CI merge gate (`packages/shall-product/src/localCIEvidenceGate.js`):
//
//   - `local_ci_evidence_v1`  — immutable evidence records keyed by their
//     canonical digest. The body is the exact validated `shall.localCI.evidence.v1`
//     record; it is never rewritten. The same digest is idempotent; the same
//     evidenceId with a *different* digest is a conflict.
//   - `local_ci_policy_v1`    — ONE owner-configured policy row. There is no
//     implicit policy: without an owner PUT the gate fails closed.
//   - `local_ci_gate_decisions_v1` — a bounded, sanitised history of gate
//     decisions (codes + digests only; never evidence/check message text).
//
// The tables are additive lazy tables (CREATE TABLE IF NOT EXISTS). No
// migration is edited and no existing table is touched.
//
// Failure / echo discipline: error bodies are fixed content-free code/message
// pairs. Raw request values, validator messages, check messages and evidence
// bodies are never echoed in an HTTP error.

import {
  createLocalCIPolicy,
  normalizeLocalCIPolicy,
  validateLocalCIEvidence,
  evaluateLocalCIMergeGate,
  localCISha256,
  isLocalCIGitSha,
} from '../../../packages/shall-product/src/localCIEvidenceGate.js';

export const LOCAL_CI_GATE_MODE_ENV = 'SHALL_V7_LOCAL_CI_MERGE_GATE_MODE';
export const LOCAL_CI_GATE_MODES = Object.freeze(['governed', 'compat']);
export const LOCAL_CI_EVIDENCE_BODY_MAX_BYTES = 256 * 1024;
export const LOCAL_CI_EVIDENCE_LIST_DEFAULT_LIMIT = 50;
export const LOCAL_CI_EVIDENCE_LIST_MAX_LIMIT = 200;
export const LOCAL_CI_DECISION_HISTORY_LIMIT = 50;
export const LOCAL_CI_DECISION_LIST_DEFAULT_LIMIT = 10;
export const LOCAL_CI_MEASUREMENT_SCHEMA = 'shall.localCI.evidenceStoreStatus.v1';
export const LOCAL_CI_GATE_PROVIDER_SCHEMA = 'shall.localCI.gateProvider.v1';

export class LocalCIEvidenceStoreError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.name = 'LocalCIEvidenceStoreError';
    this.code = code;
    this.status = status;
  }
}

/** Resolve the merge-gate mode: explicit option > env > safe governed default. */
export function resolveLocalCIMergeGateMode(value) {
  const raw = value === undefined || value === null
    ? (process.env[LOCAL_CI_GATE_MODE_ENV] ?? 'governed')
    : value;
  const mode = String(raw).trim().toLowerCase();
  if (!LOCAL_CI_GATE_MODES.includes(mode)) {
    throw new LocalCIEvidenceStoreError(
      'local_ci_gate/invalid_mode',
      `merge gate mode must be one of ${LOCAL_CI_GATE_MODES.join(', ')}`,
      500,
    );
  }
  return mode;
}

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = (value) => typeof value === 'string' && value.trim().length > 0;
const SHA_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const DIGEST_RE = /^sha256:[0-9a-f]{64}$/;

// ---------------------------------------------------------------------------
// Strict field allowlists (the pure validator normalises known fields but does
// not reject additive unknown ones — the ingestion boundary must refuse them).
// ---------------------------------------------------------------------------

const EVIDENCE_TOP_LEVEL_FIELDS = new Set([
  'schema', 'version', 'evidenceId', 'repoId', 'branch', 'commitSha', 'treeHash', 'baseSha',
  'candidateId', 'mergeTrainId', 'deviceId', 'os', 'architecture', 'runtimeVersions',
  'toolchainVersions', 'lockfileHashes', 'configHashes', 'suiteId', 'startedAt', 'endedAt',
  'outcomes', 'checks', 'artifactHashes', 'logDigest', 'policyId', 'policyVersion',
  'blockingFindings', 'digest',
]);
const EVIDENCE_CHECK_FIELDS = new Set(['id', 'category', 'status', 'mandatory', 'message']);
const EVIDENCE_OUTCOME_FIELDS = new Set(['pass', 'fail', 'skip']);

function unknownEvidenceField(record) {
  if (!isRecord(record)) return null;
  for (const key of Object.keys(record)) if (!EVIDENCE_TOP_LEVEL_FIELDS.has(key)) return key;
  if (Array.isArray(record.checks)) {
    for (const check of record.checks) {
      if (!isRecord(check)) continue;
      for (const key of Object.keys(check)) if (!EVIDENCE_CHECK_FIELDS.has(key)) return `checks.${key}`;
    }
  }
  if (isRecord(record.outcomes)) {
    for (const key of Object.keys(record.outcomes)) if (!EVIDENCE_OUTCOME_FIELDS.has(key)) return `outcomes.${key}`;
  }
  if (record.blockingFindings !== undefined && record.blockingFindings !== null && !Array.isArray(record.blockingFindings)) {
    return 'blockingFindings';
  }
  return null;
}

const POLICY_TOP_LEVEL_FIELDS = new Set([
  'schema', 'version', 'policyId', 'requiredTests', 'requiredSecurityChecks',
  'requiredArchitectureChecks', 'requiredArchitectures', 'requiredSuites', 'freshness', 'review',
  'ownership', 'mergeAuthorization', 'requiredRuntimeVersions', 'requiredToolchainVersions',
  'expectedConfigHashes', 'expectedLockfileHashes',
]);
const POLICY_SUB_FIELDS = Object.freeze({
  freshness: new Set(['maxEvidenceAgeMs', 'maxFutureSkewMs']),
  review: new Set(['minimumApprovals', 'requiredReviewers', 'requiredRoles', 'prohibitSelfApproval']),
  ownership: new Set(['requiredOwnerId', 'requiredTaskId', 'requiredBranch', 'allowedStatuses']),
  mergeAuthorization: new Set(['authorizedActors', 'authorizedRoles', 'prohibitSelfAuthorization']),
});

function unknownPolicyField(policy) {
  if (!isRecord(policy)) return null;
  for (const key of Object.keys(policy)) if (!POLICY_TOP_LEVEL_FIELDS.has(key)) return key;
  for (const [sub, allowed] of Object.entries(POLICY_SUB_FIELDS)) {
    const value = policy[sub];
    if (value === undefined) continue;
    if (!isRecord(value)) return sub;
    for (const key of Object.keys(value)) if (!allowed.has(key)) return `${sub}.${key}`;
  }
  return null;
}

const SAFE_VALIDATION_MESSAGES = Object.freeze({
  'evidence/digest_missing': 'evidence.digest must be sha256:<hex>',
  'evidence/digest_mismatch': 'evidence digest does not match the evidence body',
  'evidence/invalid_timestamps': 'evidence timestamps are invalid',
  'evidence/outcomes_inconsistent': 'evidence outcome counts do not match its checks',
  'evidence/invalid_artifact_digest': 'evidence artifact hashes are invalid',
  'evidence/invalid_log_digest': 'evidence log digest is invalid',
  'evidence/invalid': 'evidence record is invalid',
});

function evidenceValidationMessage(code) {
  return SAFE_VALIDATION_MESSAGES[code] ?? 'Local CI evidence was rejected by the schema validator';
}

// ---------------------------------------------------------------------------
// Durable store
// ---------------------------------------------------------------------------

/**
 * @param {object} input
 * @param {object} input.db SQLite handle (`prepare`/`exec`)
 * @param {() => number} [input.now] epoch-ms clock for ingestion metadata
 * @param {'governed'|'compat'} [input.mode] resolved gate mode (status display)
 */
export function createLocalCIEvidenceStore({ db, now = () => Date.now(), mode = 'governed' } = {}) {
  if (!db || typeof db.prepare !== 'function' || typeof db.exec !== 'function') {
    throw new LocalCIEvidenceStoreError('local_ci_store/invalid_db', 'createLocalCIEvidenceStore requires the canonical SQLite store', 500);
  }
  if (typeof now !== 'function') throw new LocalCIEvidenceStoreError('local_ci_store/invalid_clock', 'now must be a function', 500);
  const resolvedMode = LOCAL_CI_GATE_MODES.includes(mode) ? mode : 'governed';

  db.exec(`
    CREATE TABLE IF NOT EXISTS local_ci_evidence_v1 (
      digest TEXT PRIMARY KEY,
      evidence_id TEXT NOT NULL UNIQUE,
      candidate_id TEXT,
      commit_sha TEXT NOT NULL,
      tree_hash TEXT NOT NULL,
      repo_id TEXT NOT NULL,
      branch TEXT NOT NULL,
      architecture TEXT NOT NULL,
      suite_id TEXT NOT NULL,
      policy_id TEXT NOT NULL,
      policy_version INTEGER NOT NULL,
      ended_at TEXT NOT NULL,
      record_json TEXT NOT NULL,
      ingested_at TEXT NOT NULL,
      ingested_by TEXT
    );
    CREATE INDEX IF NOT EXISTS local_ci_evidence_v1_candidate
      ON local_ci_evidence_v1 (candidate_id, commit_sha, tree_hash);
    CREATE INDEX IF NOT EXISTS local_ci_evidence_v1_commit
      ON local_ci_evidence_v1 (commit_sha, tree_hash);
    CREATE TABLE IF NOT EXISTS local_ci_policy_v1 (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      policy_json TEXT NOT NULL,
      policy_digest TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      updated_by TEXT
    );
    CREATE TABLE IF NOT EXISTS local_ci_gate_decisions_v1 (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      decided_at TEXT NOT NULL,
      candidate_id TEXT,
      commit_sha TEXT,
      tree_hash TEXT,
      allowed INTEGER NOT NULL,
      code TEXT NOT NULL,
      finding_codes_json TEXT NOT NULL,
      binding_digest TEXT,
      policy_digest TEXT,
      evidence_digest TEXT,
      run_id TEXT,
      attempt INTEGER
    );
  `);

  const nowIso = () => {
    const ms = now();
    if (typeof ms !== 'number' || !Number.isFinite(ms)) {
      throw new LocalCIEvidenceStoreError('local_ci_store/invalid_clock', 'the evidence-store clock returned an invalid time', 500);
    }
    return new Date(ms).toISOString();
  };

  const metadataFromRow = (row) => {
    let record = null;
    try { record = JSON.parse(row.record_json); } catch { record = null; }
    return Object.freeze({
      evidenceId: row.evidence_id,
      digest: row.digest,
      repoId: row.repo_id,
      branch: row.branch,
      commitSha: row.commit_sha,
      treeHash: row.tree_hash,
      baseSha: isRecord(record) ? record.baseSha ?? null : null,
      candidateId: row.candidate_id,
      mergeTrainId: isRecord(record) ? record.mergeTrainId ?? null : null,
      architecture: row.architecture,
      suiteId: row.suite_id,
      policyId: row.policy_id,
      policyVersion: row.policy_version,
      deviceId: isRecord(record) ? record.deviceId ?? null : null,
      os: isRecord(record) ? record.os ?? null : null,
      startedAt: isRecord(record) ? record.startedAt ?? null : null,
      endedAt: row.ended_at,
      outcomes: isRecord(record) && isRecord(record.outcomes)
        ? { pass: record.outcomes.pass ?? 0, fail: record.outcomes.fail ?? 0, skip: record.outcomes.skip ?? 0 }
        : null,
      checkCount: isRecord(record) && Array.isArray(record.checks) ? record.checks.length : 0,
      ingestedAt: row.ingested_at,
      ingestedBy: row.ingested_by ?? null,
    });
  };

  const selectByDigest = db.prepare('SELECT * FROM local_ci_evidence_v1 WHERE digest = ?');
  const selectByEvidenceId = db.prepare('SELECT * FROM local_ci_evidence_v1 WHERE evidence_id = ?');

  const recordFromRow = (row) => (row ? JSON.parse(row.record_json) : null);

  /**
   * Validate and persist ONE sealed evidence record. Exact repeated digest is
   * idempotent; the same evidenceId with a different digest is a conflict.
   */
  const ingestEvidence = (record, { actorId = null } = {}) => {
    if (!isRecord(record)) {
      throw new LocalCIEvidenceStoreError('evidence/invalid', 'Local CI evidence must be a JSON object', 400);
    }
    const unknown = unknownEvidenceField(record);
    if (unknown !== null) {
      throw new LocalCIEvidenceStoreError('evidence/unknown_field', 'Local CI evidence contains unsupported fields', 400);
    }
    const validation = validateLocalCIEvidence(record);
    if (!validation.valid) {
      const code = typeof validation.code === 'string' ? validation.code : 'evidence/invalid';
      throw new LocalCIEvidenceStoreError(code, evidenceValidationMessage(code), 400);
    }
    if (validation.digest !== record.digest) {
      throw new LocalCIEvidenceStoreError('evidence/digest_mismatch', evidenceValidationMessage('evidence/digest_mismatch'), 400);
    }
    const existing = selectByDigest.get(record.digest) ?? null;
    if (existing) {
      return { idempotent: true, record: recordFromRow(existing), metadata: metadataFromRow(existing) };
    }
    const byId = selectByEvidenceId.get(record.evidenceId) ?? null;
    if (byId) {
      throw new LocalCIEvidenceStoreError(
        'evidence/conflict', 'an evidence record with this evidenceId already exists with a different digest', 409,
      );
    }
    const ingestedAt = nowIso();
    try {
      db.prepare(`INSERT INTO local_ci_evidence_v1
        (digest, evidence_id, candidate_id, commit_sha, tree_hash, repo_id, branch, architecture,
         suite_id, policy_id, policy_version, ended_at, record_json, ingested_at, ingested_by)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
        record.digest, record.evidenceId, record.candidateId ?? null, record.commitSha, record.treeHash,
        record.repoId, record.branch, record.architecture, record.suiteId, record.policyId,
        record.policyVersion, record.endedAt, JSON.stringify(record), ingestedAt, actorId,
      );
    } catch (error) {
      // Single-process SQLite: a concurrent insert may still hit UNIQUE. Re-read
      // and resolve by digest (idempotent) or conflict (different body).
      const raced = selectByDigest.get(record.digest) ?? null;
      if (raced) return { idempotent: true, record: recordFromRow(raced), metadata: metadataFromRow(raced) };
      if (selectByEvidenceId.get(record.evidenceId)) {
        throw new LocalCIEvidenceStoreError(
          'evidence/conflict', 'an evidence record with this evidenceId already exists with a different digest', 409,
        );
      }
      throw error;
    }
    const row = selectByDigest.get(record.digest);
    return { idempotent: false, record: recordFromRow(row), metadata: metadataFromRow(row) };
  };

  const getEvidenceByDigest = (digest) => {
    if (typeof digest !== 'string' || !DIGEST_RE.test(digest)) return null;
    return recordFromRow(selectByDigest.get(digest) ?? null);
  };

  const getEvidenceByEvidenceId = (evidenceId) => {
    if (!text(evidenceId)) return null;
    return recordFromRow(selectByEvidenceId.get(evidenceId) ?? null);
  };

  const normaliseListFilters = ({ candidateId, commitSha, treeHash, policyId, policyVersion, limit } = {}) => {
    const where = [];
    const args = [];
    if (candidateId !== undefined && candidateId !== null) {
      if (typeof candidateId !== 'string' || !candidateId.trim() || candidateId.length > 200) {
        throw new LocalCIEvidenceStoreError('local_ci_evidence/invalid_filter', 'candidateId filter must be a non-empty string of at most 200 characters', 400);
      }
      where.push('candidate_id = ?'); args.push(candidateId.trim());
    }
    if (commitSha !== undefined && commitSha !== null) {
      const value = String(commitSha).toLowerCase();
      if (!SHA_RE.test(value)) throw new LocalCIEvidenceStoreError('local_ci_evidence/invalid_filter', 'commitSha filter must be a 40/64-char git SHA', 400);
      where.push('commit_sha = ?'); args.push(value);
    }
    if (treeHash !== undefined && treeHash !== null) {
      const value = String(treeHash).toLowerCase();
      if (!SHA_RE.test(value)) throw new LocalCIEvidenceStoreError('local_ci_evidence/invalid_filter', 'treeHash filter must be a 40/64-char git SHA', 400);
      where.push('tree_hash = ?'); args.push(value);
    }
    if (policyId !== undefined && policyId !== null) {
      if (typeof policyId !== 'string' || !policyId.trim() || policyId.length > 200) {
        throw new LocalCIEvidenceStoreError('local_ci_evidence/invalid_filter', 'policyId filter must be a non-empty string of at most 200 characters', 400);
      }
      where.push('policy_id = ?'); args.push(policyId.trim());
    }
    if (policyVersion !== undefined && policyVersion !== null) {
      if (!Number.isInteger(policyVersion) || policyVersion < 1) {
        throw new LocalCIEvidenceStoreError('local_ci_evidence/invalid_filter', 'policyVersion filter must be a positive integer', 400);
      }
      where.push('policy_version = ?'); args.push(policyVersion);
    }
    let resolvedLimit = LOCAL_CI_EVIDENCE_LIST_DEFAULT_LIMIT;
    if (limit !== undefined && limit !== null) {
      if (!Number.isInteger(limit) || limit < 1 || limit > LOCAL_CI_EVIDENCE_LIST_MAX_LIMIT) {
        throw new LocalCIEvidenceStoreError('local_ci_evidence/invalid_limit', `limit must be an integer between 1 and ${LOCAL_CI_EVIDENCE_LIST_MAX_LIMIT}`, 400);
      }
      resolvedLimit = limit;
    }
    return { where, args, limit: resolvedLimit };
  };

  /** Bounded metadata list (never the raw record body/messages). */
  const listEvidence = (filters = {}) => {
    const { where, args, limit } = normaliseListFilters(filters);
    const sql = `SELECT * FROM local_ci_evidence_v1 ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY ingested_at DESC, digest ASC LIMIT ?`;
    const rows = db.prepare(sql).all(...args, limit);
    return rows.map(metadataFromRow);
  };

  /** Full validated records for one gate decision (internal gate path only). */
  const evidenceForDecision = ({ candidateId = null, commitSha, treeHash, policyId, policyVersion } = {}) => {
    if (!isLocalCIGitSha(commitSha) || !isLocalCIGitSha(treeHash)) return [];
    if (!text(policyId) || !Number.isInteger(policyVersion)) return [];
    const rows = candidateId === null || candidateId === undefined
      ? db.prepare(`SELECT record_json FROM local_ci_evidence_v1
          WHERE candidate_id IS NULL AND commit_sha = ? AND tree_hash = ? AND policy_id = ? AND policy_version = ?
          ORDER BY architecture ASC, suite_id ASC, digest ASC`).all(commitSha, treeHash, policyId, policyVersion)
      : db.prepare(`SELECT record_json FROM local_ci_evidence_v1
          WHERE candidate_id = ? AND commit_sha = ? AND tree_hash = ? AND policy_id = ? AND policy_version = ?
          ORDER BY architecture ASC, suite_id ASC, digest ASC`).all(candidateId, commitSha, treeHash, policyId, policyVersion);
    return rows.map((row) => JSON.parse(row.record_json));
  };

  const evidenceCount = () => Number(db.prepare('SELECT COUNT(*) AS c FROM local_ci_evidence_v1').get().c ?? 0);
  const decisionCount = () => Number(db.prepare('SELECT COUNT(*) AS c FROM local_ci_gate_decisions_v1').get().c ?? 0);

  const policyMetadata = () => {
    const row = db.prepare('SELECT policy_digest, updated_at, updated_by FROM local_ci_policy_v1 WHERE id = 1').get() ?? null;
    if (!row) return null;
    let policy = null;
    try { policy = JSON.parse(db.prepare('SELECT policy_json FROM local_ci_policy_v1 WHERE id = 1').get().policy_json); } catch { policy = null; }
    return Object.freeze({
      configured: true,
      policyId: isRecord(policy) ? policy.policyId ?? null : null,
      version: isRecord(policy) ? policy.version ?? null : null,
      digest: row.policy_digest,
      updatedAt: row.updated_at,
      updatedBy: row.updated_by ?? null,
    });
  };

  /**
   * The persisted policy is re-validated and digest-checked on every read: a
   * corrupted/tampered row fails closed instead of silently relaxing the gate.
   */
  const getPolicy = () => {
    const row = db.prepare('SELECT policy_json, policy_digest FROM local_ci_policy_v1 WHERE id = 1').get() ?? null;
    if (!row) return null;
    let parsed;
    try { parsed = JSON.parse(row.policy_json); } catch {
      throw new LocalCIEvidenceStoreError('local_ci_policy/corrupt', 'the persisted Local CI policy is not valid JSON', 503);
    }
    let normalized;
    try { normalized = normalizeLocalCIPolicy(parsed); } catch {
      throw new LocalCIEvidenceStoreError('local_ci_policy/corrupt', 'the persisted Local CI policy does not pass schema validation', 503);
    }
    if (localCISha256(normalized) !== row.policy_digest) {
      throw new LocalCIEvidenceStoreError('local_ci_policy/corrupt', 'the persisted Local CI policy digest does not match its body', 503);
    }
    return normalized;
  };

  const putPolicy = (input, { actorId = null } = {}) => {
    if (!isRecord(input)) throw new LocalCIEvidenceStoreError('local_ci_policy/invalid', 'the Local CI policy must be a JSON object', 400);
    const unknown = unknownPolicyField(input);
    if (unknown !== null) {
      throw new LocalCIEvidenceStoreError('local_ci_policy/unknown_field', 'the Local CI policy contains unsupported fields', 400);
    }
    let policy;
    try {
      policy = createLocalCIPolicy(input);
    } catch (error) {
      if (error && typeof error.code === 'string' && error.code.startsWith('policy/')) {
        throw new LocalCIEvidenceStoreError('local_ci_policy/invalid', 'the Local CI policy did not pass validation', 400);
      }
      throw error;
    }
    const digest = localCISha256(policy);
    const updatedAt = nowIso();
    db.prepare(`INSERT INTO local_ci_policy_v1 (id, policy_json, policy_digest, updated_at, updated_by)
      VALUES (1, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET policy_json = excluded.policy_json, policy_digest = excluded.policy_digest,
        updated_at = excluded.updated_at, updated_by = excluded.updated_by`).run(JSON.stringify(policy), digest, updatedAt, actorId);
    return { policy, digest, updatedAt, updatedBy: actorId, metadata: policyMetadata() };
  };

  /** Persist a sanitised summary of a pure gate decision (codes + digests only). */
  const recordDecision = (decision, { commitSha = null, treeHash = null, runId = null, attempt = null } = {}) => {
    if (!isRecord(decision)) return null;
    const findingCodes = Array.isArray(decision.findingCodes)
      ? decision.findingCodes.filter((code) => typeof code === 'string').slice(0, 100)
      : [];
    const decidedAt = typeof decision.evaluatedAt === 'string' && Number.isFinite(Date.parse(decision.evaluatedAt))
      ? decision.evaluatedAt : nowIso();
    const info = db.prepare(`INSERT INTO local_ci_gate_decisions_v1
      (decided_at, candidate_id, commit_sha, tree_hash, allowed, code, finding_codes_json,
       binding_digest, policy_digest, evidence_digest, run_id, attempt)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      decidedAt,
      typeof decision.candidateId === 'string' ? decision.candidateId : null,
      typeof commitSha === 'string' ? commitSha : null,
      typeof treeHash === 'string' ? treeHash : null,
      decision.allowed === true ? 1 : 0,
      typeof decision.code === 'string' ? decision.code.slice(0, 200) : 'local_ci_merge_gate/rejected',
      JSON.stringify(findingCodes),
      typeof decision.bindingDigest === 'string' ? decision.bindingDigest : null,
      typeof decision.policyDigest === 'string' ? decision.policyDigest : null,
      typeof decision.evidenceDigest === 'string' ? decision.evidenceDigest : null,
      typeof runId === 'string' ? runId : null,
      Number.isInteger(attempt) ? attempt : null,
    );
    // Bounded history: keep the most recent LOCAL_CI_DECISION_HISTORY_LIMIT rows.
    try {
      db.prepare(`DELETE FROM local_ci_gate_decisions_v1 WHERE seq NOT IN
        (SELECT seq FROM local_ci_gate_decisions_v1 ORDER BY seq DESC LIMIT ?)`)
        .run(LOCAL_CI_DECISION_HISTORY_LIMIT);
    } catch { /* bounded history is best-effort; the decision row above is durable */ }
    return Number(info.lastInsertRowid ?? 0) || null;
  };

  const decisionView = (row) => {
    let findingCodes = [];
    try { findingCodes = JSON.parse(row.finding_codes_json); } catch { findingCodes = []; }
    return Object.freeze({
      seq: row.seq,
      decidedAt: row.decided_at,
      candidateId: row.candidate_id ?? null,
      commitSha: row.commit_sha ?? null,
      treeHash: row.tree_hash ?? null,
      allowed: Number(row.allowed) === 1,
      code: row.code,
      findingCodes: Array.isArray(findingCodes) ? findingCodes : [],
      bindingDigest: row.binding_digest ?? null,
      policyDigest: row.policy_digest ?? null,
      evidenceDigest: row.evidence_digest ?? null,
      runId: row.run_id ?? null,
      attempt: row.attempt ?? null,
    });
  };

  const listDecisions = (limit = LOCAL_CI_DECISION_LIST_DEFAULT_LIMIT) => {
    const cap = Number.isInteger(limit) && limit > 0 && limit <= LOCAL_CI_DECISION_HISTORY_LIMIT
      ? limit : LOCAL_CI_DECISION_LIST_DEFAULT_LIMIT;
    return db.prepare('SELECT * FROM local_ci_gate_decisions_v1 ORDER BY seq DESC LIMIT ?').all(cap).map(decisionView);
  };

  const status = () => Object.freeze({
    schema: LOCAL_CI_MEASUREMENT_SCHEMA,
    version: 1,
    mode: resolvedMode,
    policy: policyMetadata() ?? { configured: false },
    evidenceCount: evidenceCount(),
    decisionCount: decisionCount(),
    lastDecisions: listDecisions(LOCAL_CI_DECISION_LIST_DEFAULT_LIMIT),
  });

  return Object.freeze({
    mode: resolvedMode,
    ingestEvidence,
    getEvidenceByDigest,
    getEvidenceByEvidenceId,
    listEvidence,
    evidenceForDecision,
    evidenceCount,
    getPolicy,
    putPolicy,
    policyMetadata,
    recordDecision,
    listDecisions,
    decisionCount,
    status,
  });
}

// ---------------------------------------------------------------------------
// Trusted gate provider
// ---------------------------------------------------------------------------

const rejectSummary = (code, message, extra = {}) => Object.freeze({
  allowed: false,
  decision: 'reject',
  code,
  findingCodes: [code],
  findings: Object.freeze([Object.freeze({ code, message })]),
  bindingDigest: null,
  policyDigest: null,
  evidenceDigest: null,
  evaluatedAt: extra.evaluatedAt ?? null,
  ...extra,
});

/**
 * Wrap the durable store into the synchronous gate seam the lifecycle
 * integration calls after combined checks pass. Evaluation:
 *   - loads the owner-configured policy (missing/corrupt => explicit reject);
 *   - selects evidence for the exact candidateId + commitSha + treeHash and
 *     the current policyId/version (evidence for another commit/tree or an old
 *     policy is not part of this decision);
 *   - runs the pure w781 `evaluateLocalCIMergeGate` with the supplied explicit
 *     clock and requirements;
 *   - records a sanitised decision summary (codes + digests only).
 */
export function createLocalCIGateProvider({ store, mode = 'governed' } = {}) {
  if (!store || typeof store.getPolicy !== 'function' || typeof store.evidenceForDecision !== 'function') {
    throw new LocalCIEvidenceStoreError('local_ci_gate/invalid_store', 'createLocalCIGateProvider requires a Local CI evidence store', 500);
  }
  const resolvedMode = LOCAL_CI_GATE_MODES.includes(mode) ? mode : 'governed';

  const evaluate = ({ candidate, requirements, now, runId = null, attempt = null } = {}) => {
    let policy;
    try {
      policy = store.getPolicy();
    } catch (error) {
      return rejectSummary('local_ci_policy/corrupt', 'the persisted Local CI policy failed its integrity check');
    }
    if (!policy) {
      return rejectSummary('local_ci_policy/missing', 'no owner-configured Local CI merge policy exists; the gate fails closed');
    }
    let evidence;
    try {
      evidence = store.evidenceForDecision({
        candidateId: candidate?.candidateId ?? null,
        commitSha: candidate?.commitSha,
        treeHash: candidate?.treeHash,
        policyId: policy.policyId,
        policyVersion: policy.version,
      });
    } catch {
      return rejectSummary('local_ci_evidence/unreadable', 'the Local CI evidence store could not be read');
    }
    let decision;
    try {
      decision = evaluateLocalCIMergeGate({ candidate, evidenceSet: evidence, policy, requirements, now });
    } catch {
      return rejectSummary('local_ci_merge_gate/error', 'the Local CI merge gate could not evaluate this candidate');
    }
    try {
      store.recordDecision(decision, {
        commitSha: candidate?.commitSha ?? null, treeHash: candidate?.treeHash ?? null, runId, attempt,
      });
    } catch { /* decision history is best-effort; the pure decision below is authoritative */ }
    return Object.freeze({
      ...decision,
      mode: resolvedMode,
    });
  };

  const status = () => Object.freeze({ ...store.status(), mode: resolvedMode });

  return Object.freeze({
    schema: LOCAL_CI_GATE_PROVIDER_SCHEMA, version: 1, mode: resolvedMode, evaluate, status,
    getPolicy: () => store.getPolicy(),
  });
}

// ---------------------------------------------------------------------------
// Owner-only HTTP routes
// ---------------------------------------------------------------------------

export const LOCAL_CI_ROUTES = Object.freeze({
  evidence: '/api/v1/v7/local-ci/evidence',
  policy: '/api/v1/v7/local-ci/policy',
  status: '/api/v1/v7/local-ci/status',
});

function fixedErrorResponse(c, status, code, error) {
  return c.json({ error, code }, status);
}

const EVIDENCE_QUERY_KEYS = new Set(['candidateId', 'commitSha', 'treeHash', 'limit']);
const PUBLIC_EVIDENCE_ERRORS = Object.freeze({
  'evidence/unknown_field': [400, 'Local CI evidence contains unsupported fields'],
  'evidence/digest_missing': [400, 'evidence.digest must be sha256:<hex>'],
  'evidence/digest_mismatch': [400, 'evidence digest does not match the evidence body'],
  'evidence/conflict': [409, 'an evidence record with this evidenceId already exists with a different digest'],
});

/**
 * Register the owner-only Local CI evidence / policy / status routes.
 *
 * Actor identity comes ONLY from the verified session (`authContext`); a
 * request body can never name an actor. The central auth gate already answers
 * 401 for a signed-out caller when auth is configured; this module re-checks
 * the owner principal (non-owner => 403) and treats the legacy no-auth local
 * mode exactly like the rest of the app (bootstrap owner).
 */
export function registerLocalCIEvidenceRoutes(app, deps = {}) {
  const { store, provider = null, isInstanceOwner, ownerUserId, authGateEnabled = null } = deps;
  if (!app || typeof app.get !== 'function' || typeof app.post !== 'function' || typeof app.put !== 'function') {
    throw new TypeError('registerLocalCIEvidenceRoutes requires a Hono app');
  }
  if (!store || typeof store.ingestEvidence !== 'function') {
    throw new TypeError('registerLocalCIEvidenceRoutes requires the Local CI evidence store');
  }
  if (typeof isInstanceOwner !== 'function') throw new TypeError('registerLocalCIEvidenceRoutes requires isInstanceOwner');
  const gate = provider && typeof provider.evaluate === 'function' ? provider : createLocalCIGateProvider({ store, mode: store.mode ?? 'governed' });

  const actorForRequest = (c) => {
    const authContext = c.get('authContext') ?? null;
    const gateEnabled = typeof authGateEnabled === 'function' ? authGateEnabled() === true : Boolean(authContext);
    if (gateEnabled && authContext === null) return { error: 'authRequired' };
    if (authContext !== null && isInstanceOwner(authContext) !== true) return { error: 'ownerOnly' };
    const userId = authContext?.principal?.userId;
    if (typeof userId === 'string' && userId.trim()) return { actor: { userId: userId.trim() } };
    // Legacy single-owner local mode (auth not configured): the server-bound
    // bootstrap owner is the actor — never a request-supplied identity.
    if (typeof ownerUserId === 'string' && ownerUserId.trim()) return { actor: { userId: ownerUserId.trim() } };
    return { error: 'ownerOnly' };
  };

  const requireOwner = (c) => {
    const resolved = actorForRequest(c);
    if (resolved.error === 'authRequired') return { response: fixedErrorResponse(c, 401, 'auth/not-signed-in', 'authentication is required') };
    if (resolved.error || !resolved.actor) {
      return { response: fixedErrorResponse(c, 403, 'authz/route-not-wired', 'Local CI evidence and merge policy are restricted to the instance owner') };
    }
    return { actor: resolved.actor };
  };

  const readBoundedJson = async (c) => {
    const declared = Number(c.req.header('content-length'));
    if (Number.isFinite(declared) && declared > LOCAL_CI_EVIDENCE_BODY_MAX_BYTES) {
      return { status: 413, code: 'local_ci/body_too_large', error: 'the request body exceeds the Local CI limit' };
    }
    const raw = await c.req.text().catch(() => '');
    if (Buffer.byteLength(raw, 'utf8') > LOCAL_CI_EVIDENCE_BODY_MAX_BYTES) {
      return { status: 413, code: 'local_ci/body_too_large', error: 'the request body exceeds the Local CI limit' };
    }
    if (!raw.trim()) return { status: 400, code: 'local_ci/invalid_body', error: 'a JSON object body is required' };
    let parsed;
    try { parsed = JSON.parse(raw); } catch { return { status: 400, code: 'local_ci/invalid_json', error: 'the request body is not valid JSON' }; }
    if (!isRecord(parsed)) return { status: 400, code: 'local_ci/invalid_body', error: 'a JSON object body is required' };
    return { body: parsed };
  };

  const storeErrorResponse = (c, error) => {
    const code = typeof error?.code === 'string' ? error.code : 'local_ci/error';
    const status = Number.isInteger(error?.status) ? error.status : 500;
    if (PUBLIC_EVIDENCE_ERRORS[code]) {
      const [mappedStatus, message] = PUBLIC_EVIDENCE_ERRORS[code];
      return fixedErrorResponse(c, mappedStatus, code, message);
    }
    if (code.startsWith('evidence/')) return fixedErrorResponse(c, 400, code, 'Local CI evidence was rejected by the schema validator');
    if (code === 'local_ci_evidence/invalid_filter' || code === 'local_ci_evidence/invalid_limit') {
      return fixedErrorResponse(c, 400, code, 'the Local CI evidence query parameters are invalid');
    }
    if (code === 'local_ci_policy/unknown_field') return fixedErrorResponse(c, 400, code, 'the Local CI policy contains unsupported fields');
    if (code === 'local_ci_policy/invalid') return fixedErrorResponse(c, 400, code, 'the Local CI policy did not pass validation');
    if (code === 'local_ci_policy/corrupt') return fixedErrorResponse(c, 503, code, 'the persisted Local CI policy failed its integrity check');
    return fixedErrorResponse(c, status, code, status >= 500 ? 'the Local CI evidence store failed' : 'the Local CI request was rejected');
  };

  // POST /api/v1/v7/local-ci/evidence — ingest one sealed evidence record.
  app.post(LOCAL_CI_ROUTES.evidence, async (c) => {
    const authz = requireOwner(c);
    if (authz.response) return authz.response;
    const parsed = await readBoundedJson(c);
    if (parsed.error) return fixedErrorResponse(c, parsed.status, parsed.code, parsed.error);
    try {
      const result = store.ingestEvidence(parsed.body, { actorId: authz.actor.userId });
      return c.json({
        ok: true,
        idempotent: result.idempotent === true,
        digest: result.metadata.digest,
        evidence: result.metadata,
      }, result.idempotent === true ? 200 : 201);
    } catch (error) { return storeErrorResponse(c, error); }
  });

  // GET /api/v1/v7/local-ci/evidence — bounded metadata list, optional exact filters.
  app.get(LOCAL_CI_ROUTES.evidence, (c) => {
    const authz = requireOwner(c);
    if (authz.response) return authz.response;
    const query = c.req.query();
    for (const key of Object.keys(query)) {
      if (!EVIDENCE_QUERY_KEYS.has(key)) {
        return fixedErrorResponse(c, 400, 'local_ci_evidence/invalid_filter', 'unsupported Local CI evidence query parameter');
      }
    }
    let limit;
    if (query.limit !== undefined) {
      if (!/^[1-9][0-9]{0,2}$/.test(String(query.limit))) {
        return fixedErrorResponse(c, 400, 'local_ci_evidence/invalid_limit', 'the limit parameter must be an integer between 1 and 200');
      }
      limit = Number(query.limit);
    }
    try {
      const evidence = store.listEvidence({
        ...(query.candidateId !== undefined ? { candidateId: query.candidateId } : {}),
        ...(query.commitSha !== undefined ? { commitSha: query.commitSha } : {}),
        ...(query.treeHash !== undefined ? { treeHash: query.treeHash } : {}),
        ...(limit !== undefined ? { limit } : {}),
      });
      return c.json({
        ok: true,
        count: evidence.length,
        limit: limit ?? LOCAL_CI_EVIDENCE_LIST_DEFAULT_LIMIT,
        evidence,
      });
    } catch (error) { return storeErrorResponse(c, error); }
  });

  // GET /api/v1/v7/local-ci/policy — the one owner-configured policy (or configured:false).
  app.get(LOCAL_CI_ROUTES.policy, (c) => {
    const authz = requireOwner(c);
    if (authz.response) return authz.response;
    try {
      const policy = store.getPolicy();
      if (!policy) return c.json({ ok: true, configured: false, policy: null });
      const meta = store.policyMetadata();
      return c.json({ ok: true, configured: true, policy, digest: meta?.digest ?? null, updatedAt: meta?.updatedAt ?? null, updatedBy: meta?.updatedBy ?? null });
    } catch (error) { return storeErrorResponse(c, error); }
  });

  // PUT /api/v1/v7/local-ci/policy — strict owner policy replacement.
  app.put(LOCAL_CI_ROUTES.policy, async (c) => {
    const authz = requireOwner(c);
    if (authz.response) return authz.response;
    const parsed = await readBoundedJson(c);
    if (parsed.error) return fixedErrorResponse(c, parsed.status, parsed.code, parsed.error);
    try {
      const result = store.putPolicy(parsed.body, { actorId: authz.actor.userId });
      return c.json({
        ok: true, configured: true, policy: result.policy, digest: result.digest,
        updatedAt: result.updatedAt, updatedBy: result.updatedBy,
      });
    } catch (error) { return storeErrorResponse(c, error); }
  });

  // GET /api/v1/v7/local-ci/status — gate mode, policy metadata, counts, last decisions.
  app.get(LOCAL_CI_ROUTES.status, (c) => {
    const authz = requireOwner(c);
    if (authz.response) return authz.response;
    try {
      const base = typeof gate.status === 'function' ? gate.status() : store.status();
      const policy = store.policyMetadata();
      return c.json({
        ...base,
        mode: gate.mode ?? store.mode ?? 'governed',
        policy: policy ?? { configured: false },
        evidenceCount: store.evidenceCount(),
      });
    } catch (error) { return storeErrorResponse(c, error); }
  });

  return { routes: LOCAL_CI_ROUTES, gate };
}
