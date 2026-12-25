// C3-SLICE (tree tree-5b69afa374319480, leaf c2-hardware; C3 pivot after the
// existing /api/v1/v7/hardware route was found to already expose profile and
// throttle explanations) — read-only provenance / revocation / redaction
// diagnostics over the persisted C3 Context Manager document
// (`workforce_settings['v7.context.state.v1']`).
//
// Safety contract
// - GET only through the central owner auth gate (signed-out 401, signed-in
//   non-owner 403, instance owner 200). No second auth path is added and no
//   query, body or header can select an owner, tenant, path or clock.
// - No state is written: the persisted digest-checked document is loaded with
//   SELECT only and structurally validated through ContextManager.restore
//   (pure) — no mutator, no expiry materialisation, no audit append, no
//   persistContext and no lazy table creation. A missing/corrupt state fails
//   closed with a fixed code (never a raw error message).
// - Content-free: raw title, content, topic, tags, source refs, scope values,
//   owners, actors and project ids are never copied into the response. Only
//   counts, fixed codes, opaque entry/audit ids and timestamps are returned.
// - Strict query: only a single optional `limit` (1..50, default 10) is
//   accepted; every unknown key, duplicate key or malformed value answers 400
//   with a fixed code. `limit` caps every returned sample list; counts stay
//   exact and truncatedLists says which list was cut.
// - Deterministic: the injected clock is the only time source and the same
//   snapshot + clock + limit produce identical JSON.
import {
  ContextManager,
  CONTEXT_LAYERS,
  CONTEXT_STATUSES,
  CONTEXT_SOURCE_TYPES,
  CONTEXT_EXTERNAL_SOURCE_TYPES,
  CONTEXT_TRUST_LEVELS,
  redactSensitive,
} from '../../../packages/shall-product/src/contextManager.js';
import { loadPersistedContextState } from './contextQualityAdapter.js';

export const CONTEXT_GOVERNANCE_DIAGNOSTICS_SCHEMA = 'shall.contextGovernance.diagnostics.v1';
export const CONTEXT_GOVERNANCE_DIAGNOSTICS_VERSION = 1;
export const CONTEXT_GOVERNANCE_DIAGNOSTICS_PATH = '/api/v1/v7/context/governance-diagnostics';
export const CONTEXT_GOVERNANCE_DIAGNOSTICS_DEFAULT_LIMIT = 10;
export const CONTEXT_GOVERNANCE_DIAGNOSTICS_MAX_LIMIT = 50;
export const CONTEXT_GOVERNANCE_STATE_KEY = 'v7.context.state.v1';

export const CONTEXT_GOVERNANCE_ERROR_CODES = Object.freeze({
  invalidQuery: 'context_governance/invalid_query',
  invalidLimit: 'context_governance/invalid_limit',
  stateUnavailable: 'context_governance/state_unavailable',
  unavailable: 'context_governance/unavailable',
});

const SEVERITY_RANK = Object.freeze({ info: 0, warning: 1, critical: 2 });

const RECOMMENDATIONS = Object.freeze({
  review_overdue_entries: 'Review the overdue entries through the existing owner context entries route, which materialises due expiry; this diagnostics endpoint changes nothing.',
  review_revoked_entries: 'Review revoked entries and explicitly delete any content that should no longer be retained; retrieval, summary and export already exclude revoked entries.',
  inspect_state_integrity: 'Inspect the persisted context state through the existing owner context status and audit routes; no automatic repair or rewrite is performed.',
  review_redaction: 'Review the flagged entries through the existing owner context entry route; redaction summaries are recomputed only by an explicit owner edit and this diagnostics endpoint changes nothing.',
});

const LIMITATIONS = Object.freeze([
  'Read-only projection over the digest-verified persisted v7.context.state.v1 document: it never calls a ContextManager mutator, never materialises due expiry, never appends audit records and never persists state.',
  'Content-free: raw title, content, topic, tags, source refs, scope values, owner and actor values are never copied; only counts, fixed codes, opaque entry/audit ids and timestamps are returned.',
  'Entry expiry is materialised lazily by the existing ContextManager list/get paths; this endpoint reports entries whose expiresAt <= now without changing their persisted status.',
  'Redaction summary mismatches compare the stored redaction count/kinds with the [REDACTED:<kind>] markers still present in the stored title and content; the original unredacted text is not recoverable here.',
  'Residual pattern detection re-runs the existing deterministic redactSensitive() classifier over stored title/content and reports only counts and kinds; pattern redaction is defence in depth and does not guarantee detection of unlabelled free-text PHI.',
  'The optional limit caps only the returned sample lists; every count stays exact and truncatedLists names the lists that were cut.',
  'The persisted state digest is an unkeyed SHA-256 check: it detects accidental corruption or a state change relative to the stored digest, not a writer who can rewrite both.',
]);

const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const compareText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const isIso = (value) => typeof value === 'string' && Number.isFinite(Date.parse(value));
const finiteNonNegative = (value) => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null);

function countMap(keys) {
  const out = {};
  for (const key of keys) out[key] = 0;
  return out;
}

function sortedCounts(raw) {
  return Object.fromEntries(Object.entries(raw).sort(([a], [b]) => compareText(a, b)));
}

/**
 * Parse the optional `?limit=` value (a single URLSearchParams value).
 * Returns null for every malformed or out-of-range value; an absent value
 * uses the default.
 */
export function parseContextGovernanceDiagnosticsLimit(raw) {
  if (raw === undefined) return CONTEXT_GOVERNANCE_DIAGNOSTICS_DEFAULT_LIMIT;
  if (typeof raw !== 'string' || !/^[1-9]\d{0,2}$/.test(raw)) return null;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > CONTEXT_GOVERNANCE_DIAGNOSTICS_MAX_LIMIT) return null;
  return value;
}

function assertLimit(limit) {
  if (!Number.isInteger(limit) || limit < 1 || limit > CONTEXT_GOVERNANCE_DIAGNOSTICS_MAX_LIMIT) {
    throw new RangeError(`limit must be an integer from 1 to ${CONTEXT_GOVERNANCE_DIAGNOSTICS_MAX_LIMIT}`);
  }
}

/**
 * Strict query validation. Only one `limit` parameter is accepted; any other
 * key, a duplicated key or a malformed value is rejected with a fixed code.
 * The parameter object is the URLSearchParams-like view of the request URL.
 */
export function parseContextGovernanceDiagnosticsQuery(searchParams) {
  if (!searchParams || typeof searchParams.keys !== 'function' || typeof searchParams.getAll !== 'function') {
    return { ok: false, code: CONTEXT_GOVERNANCE_ERROR_CODES.invalidQuery };
  }
  const keys = [...searchParams.keys()];
  if (keys.some((key) => key !== 'limit')) {
    return { ok: false, code: CONTEXT_GOVERNANCE_ERROR_CODES.invalidQuery };
  }
  const limitValues = searchParams.getAll('limit');
  if (limitValues.length > 1) {
    return { ok: false, code: CONTEXT_GOVERNANCE_ERROR_CODES.invalidQuery };
  }
  const limit = parseContextGovernanceDiagnosticsLimit(limitValues.length === 1 ? limitValues[0] : undefined);
  if (limit === null) return { ok: false, code: CONTEXT_GOVERNANCE_ERROR_CODES.invalidLimit };
  return { ok: true, limit };
}

/**
 * Read + verify the persisted context document without writing anything.
 * `loadPersistedContextState` issues a single SELECT and checks schema/version
 * plus the unkeyed canonical digest; `ContextManager.restore` is pure and
 * re-validates the full manager state shape. Any failure is a fixed code.
 */
export function readContextGovernanceSnapshot(db, { nowMs } = {}) {
  try {
    const loaded = loadPersistedContextState(db);
    ContextManager.restore(loaded.managerState, {
      clock: () => nowMs,
      authorizedActors: ['owner'],
    });
    return {
      available: true,
      stateKey: CONTEXT_GOVERNANCE_STATE_KEY,
      managerState: loaded.managerState,
      savedAt: typeof loaded.savedAt === 'string' ? loaded.savedAt : null,
      digestVerified: loaded.digestVerified === true,
    };
  } catch {
    return { available: false, code: CONTEXT_GOVERNANCE_ERROR_CODES.stateUnavailable };
  }
}

function observedRedactionMarkers(entry) {
  const counts = {};
  let count = 0;
  const re = /\[REDACTED:([a-z]+)\]/g;
  for (const text of [entry.title, entry.content]) {
    if (typeof text !== 'string') continue;
    re.lastIndex = 0;
    let match;
    while ((match = re.exec(text)) !== null) {
      count += 1;
      // The persisted redaction summary kind is expected to be a short token;
      // bound anything else so a tampered marker cannot inflate the response.
      const kind = /^[a-z][a-z0-9_-]{0,23}$/.test(match[1]) ? match[1] : 'other';
      counts[kind] = (counts[kind] ?? 0) + 1;
    }
  }
  return { count, counts, kinds: Object.keys(counts).sort() };
}

function residualRedactionKinds(entry) {
  const kinds = {};
  let matched = false;
  for (const text of [entry.title, entry.content]) {
    if (typeof text !== 'string' || text.length === 0) continue;
    let result;
    try { result = redactSensitive(text); } catch { continue; }
    if (result.redacted === true) {
      matched = true;
      for (const kind of result.kinds) kinds[kind] = (kinds[kind] ?? 0) + 1;
    }
  }
  return { matched, counts: kinds, kinds: Object.keys(kinds).sort() };
}

/**
 * Pure deterministic projection over an already-loaded, restore-validated
 * managerState snapshot. Does not touch a database, clock, filesystem,
 * environment, network or child process.
 */
export function buildContextGovernanceDiagnostics({ now, limit = CONTEXT_GOVERNANCE_DIAGNOSTICS_DEFAULT_LIMIT, snapshot } = {}) {
  assertLimit(limit);
  if (typeof now !== 'number' || !Number.isFinite(now) || now < 0) {
    throw new RangeError('now must be a finite non-negative epoch millisecond value');
  }
  if (!isRecord(snapshot) || snapshot.available !== true || !isRecord(snapshot.managerState)) {
    throw new TypeError('an available context snapshot is required');
  }
  const nowMs = Math.floor(now);
  const state = snapshot.managerState;
  const entries = Array.isArray(state.entries) ? state.entries : [];
  const audit = Array.isArray(state.audit) ? state.audit : [];
  const policies = Array.isArray(state.policies) ? state.policies : [];

  const byStatus = countMap(CONTEXT_STATUSES);
  const byLayer = countMap(CONTEXT_LAYERS);
  const bySourceType = countMap(CONTEXT_SOURCE_TYPES);
  const byTrustLevel = countMap(CONTEXT_TRUST_LEVELS);

  const entryIds = new Set();
  for (const entry of entries) if (isRecord(entry) && typeof entry.id === 'string') entryIds.add(entry.id);

  // --- audit stream: counts, provenance links and references to missing entries
  const byActionRaw = {};
  const createAuditEntryIds = new Set();
  const transferAuditNewIds = new Set();
  const orphanReferences = [];
  let orphanReferenceCount = 0;
  for (const record of audit) {
    if (!isRecord(record)) continue;
    if (typeof record.action === 'string') byActionRaw[record.action] = (byActionRaw[record.action] ?? 0) + 1;
    if (record.action === 'create' && typeof record.entryId === 'string') createAuditEntryIds.add(record.entryId);
    if (record.action === 'transfer' && typeof record.newEntryId === 'string') transferAuditNewIds.add(record.newEntryId);
    for (const field of ['entryId', 'newEntryId']) {
      const referencedId = record[field];
      if (typeof referencedId !== 'string' || entryIds.has(referencedId)) continue;
      orphanReferenceCount += 1;
      orphanReferences.push({
        auditId: typeof record.id === 'string' ? record.id : null,
        seq: Number.isInteger(record.seq) ? record.seq : null,
        action: typeof record.action === 'string' ? record.action : null,
        at: isIso(record.at) ? new Date(Date.parse(record.at)).toISOString() : null,
        field,
        referencedId: referencedId.slice(0, 120),
      });
    }
  }

  // --- per-entry diagnostics
  let classifiedCount = 0;
  let activeCount = 0;
  let approvedCount = 0;
  let approvedExternalCount = 0;
  let withSourceRefCount = 0;
  let withCapturedAtCount = 0;
  let entriesWithoutCreationAudit = 0;
  let transferredEntriesCount = 0;
  let transfersWithoutAuditCount = 0;
  let overdueCount = 0;
  let revokedCount = 0;
  let revokedPinnedCount = 0;
  let revokedMissingTimestampCount = 0;
  let revocationTimestampOnNonRevokedCount = 0;
  let expiredMissingTimestampCount = 0;
  let deletedRetainsContentCount = 0;
  let deletedMissingTimestampCount = 0;
  let declaredRedactionTotal = 0;
  let observedMarkerTotal = 0;
  let entriesWithStoredRedaction = 0;
  let entriesWithObservedMarkers = 0;
  let mismatchedEntries = 0;
  let residualSensitiveEntries = 0;
  const observedKindTotals = {};
  const residualKindTotals = {};
  const overdue = [];
  const lifecycleAnomalies = [];
  const provenanceGaps = [];
  const redactionMismatches = [];

  for (const entry of entries) {
    if (!isRecord(entry) || typeof entry.id !== 'string') continue;
    const entryId = entry.id;
    const layer = typeof entry.layer === 'string' && CONTEXT_LAYERS.includes(entry.layer) ? entry.layer : null;
    const status = typeof entry.status === 'string' ? entry.status : null;
    if (status !== null && hasOwn(byStatus, status)) byStatus[status] += 1;
    if (layer !== null) byLayer[layer] += 1;

    // Creation evidence is either a `create` audit line or the `transfer`
    // audit line whose newEntryId is this transferred copy (transfer does not
    // emit a second create record). Deleted tombstones keep that evidence too.
    if (!createAuditEntryIds.has(entryId) && !transferAuditNewIds.has(entryId)) {
      entriesWithoutCreationAudit += 1;
      provenanceGaps.push({ entryId, layer, code: 'creation_audit_missing' });
    }

    if (status === 'deleted') {
      // Tombstones keep only id/layer/status/timestamps; content must be gone.
      if (!isIso(entry.deletedAt)) {
        deletedMissingTimestampCount += 1;
        lifecycleAnomalies.push({ entryId, layer, status, code: 'deleted_missing_timestamp' });
      }
      if ((typeof entry.title === 'string' && entry.title.length > 0)
        || (typeof entry.content === 'string' && entry.content.length > 0)
        || (typeof entry.excerpt === 'string' && entry.excerpt.length > 0)) {
        deletedRetainsContentCount += 1;
        lifecycleAnomalies.push({ entryId, layer, status, code: 'deleted_retains_content' });
      }
      continue;
    }

    classifiedCount += 1;
    if (status === 'approved') approvedCount += 1;
    if (status === 'proposed' || status === 'approved') activeCount += 1;

    if (isRecord(entry.source)) {
      const sourceType = entry.source.type;
      if (typeof sourceType === 'string' && hasOwn(bySourceType, sourceType)) {
        bySourceType[sourceType] += 1;
        if (status === 'approved' && CONTEXT_EXTERNAL_SOURCE_TYPES.includes(sourceType)) approvedExternalCount += 1;
      }
      if (typeof entry.source.ref === 'string' && entry.source.ref.length > 0) withSourceRefCount += 1;
      if (isIso(entry.source.capturedAt)) withCapturedAtCount += 1;
    }
    if (typeof entry.trustLevel === 'string' && hasOwn(byTrustLevel, entry.trustLevel)) byTrustLevel[entry.trustLevel] += 1;

    if (isRecord(entry.transferredFrom)) {
      transferredEntriesCount += 1;
      if (!transferAuditNewIds.has(entryId)) {
        transfersWithoutAuditCount += 1;
        provenanceGaps.push({ entryId, layer, code: 'transfer_audit_missing' });
      }
    }

    if (status === 'revoked') {
      revokedCount += 1;
      if (!isIso(entry.revokedAt)) {
        revokedMissingTimestampCount += 1;
        lifecycleAnomalies.push({ entryId, layer, status, code: 'revoked_missing_timestamp' });
      }
      if (entry.pinned === true) {
        revokedPinnedCount += 1;
        lifecycleAnomalies.push({ entryId, layer, status, code: 'revoked_pinned' });
      }
    } else if (isIso(entry.revokedAt)) {
      revocationTimestampOnNonRevokedCount += 1;
      lifecycleAnomalies.push({ entryId, layer, status, code: 'revocation_timestamp_on_non_revoked' });
    }

    if (status === 'expired' && !isIso(entry.expiredAt)) {
      expiredMissingTimestampCount += 1;
      lifecycleAnomalies.push({ entryId, layer, status, code: 'expired_missing_timestamp' });
    }

    // Same eligibility as ContextManager.#expireDue (proposed/approved) but
    // reported only: the persisted status is never switched by this reader.
    if ((status === 'proposed' || status === 'approved') && isIso(entry.expiresAt)) {
      const expiresMs = Date.parse(entry.expiresAt);
      if (expiresMs <= nowMs) {
        overdueCount += 1;
        overdue.push({ entryId, layer, status, expiresAt: new Date(expiresMs).toISOString(), overdueMs: nowMs - expiresMs });
      }
    }

    // --- redaction summary vs the markers still present in stored text
    const observed = observedRedactionMarkers(entry);
    const declaredCount = isRecord(entry.redaction) && Number.isInteger(entry.redaction.count) && entry.redaction.count >= 0
      ? entry.redaction.count : 0;
    const declaredKinds = isRecord(entry.redaction) && Array.isArray(entry.redaction.kinds)
      ? [...new Set(entry.redaction.kinds.filter((kind) => typeof kind === 'string'
        && /^[a-z][a-z0-9_-]{0,23}$/.test(kind)))].sort().slice(0, 16) : [];
    declaredRedactionTotal += declaredCount;
    observedMarkerTotal += observed.count;
    if (declaredCount > 0) entriesWithStoredRedaction += 1;
    if (observed.count > 0) entriesWithObservedMarkers += 1;
    for (const kind of observed.kinds) observedKindTotals[kind] = (observedKindTotals[kind] ?? 0) + observed.counts[kind];
    if (declaredCount !== observed.count || declaredKinds.join(',') !== observed.kinds.join(',')) {
      mismatchedEntries += 1;
      redactionMismatches.push({
        entryId,
        layer,
        declaredCount,
        observedCount: observed.count,
        declaredKinds,
        observedKinds: observed.kinds,
      });
    }

    // Re-classify the stored (already redacted) text: any match is a residual
    // pattern the deterministic redaction layer would still remove. Only the
    // count and kind names leave this function — never the text itself.
    const residual = residualRedactionKinds(entry);
    if (residual.matched) {
      residualSensitiveEntries += 1;
      for (const kind of residual.kinds) residualKindTotals[kind] = (residualKindTotals[kind] ?? 0) + residual.counts[kind];
    }
  }

  // --- deterministic ordering + bounded samples
  overdue.sort((a, b) => (b.overdueMs - a.overdueMs) || compareText(a.entryId, b.entryId));
  lifecycleAnomalies.sort((a, b) => compareText(a.entryId, b.entryId) || compareText(a.code, b.code));
  provenanceGaps.sort((a, b) => compareText(a.entryId, b.entryId) || compareText(a.code, b.code));
  redactionMismatches.sort((a, b) => compareText(a.entryId, b.entryId));
  orphanReferences.sort((a, b) => ((a.seq ?? 0) - (b.seq ?? 0)) || compareText(a.field, b.field) || compareText(a.referencedId, b.referencedId));

  const totalAnomalies = lifecycleAnomalies.length;
  const totalGaps = provenanceGaps.length;
  const totalMismatches = redactionMismatches.length;
  const totalOrphans = orphanReferences.length;

  const truncatedLists = [];
  if (overdueCount > limit) truncatedLists.push('lifecycle.overdue');
  if (totalAnomalies > limit) truncatedLists.push('lifecycle.anomalies');
  if (totalGaps > limit) truncatedLists.push('provenance.gaps');
  if (totalMismatches > limit) truncatedLists.push('redaction.mismatches');
  if (totalOrphans > limit) truncatedLists.push('audit.orphanReferences');

  // --- aggregated findings (fixed text; counts only)
  const findings = [];
  const addFinding = (severity, code, message, recommendationCode) => {
    findings.push({
      severity,
      code,
      message,
      recommendation: { code: recommendationCode, text: RECOMMENDATIONS[recommendationCode] },
      automaticAction: 'none',
    });
  };
  if (overdueCount > 0) {
    addFinding('warning', 'expiry_overdue',
      `${overdueCount} entries are past expiresAt while still persisted as proposed/approved. Expiry is materialised lazily by the existing ContextManager entry paths; this read did not change them.`,
      'review_overdue_entries');
  }
  if (revokedCount > 0) {
    addFinding('info', 'revoked_content_retained',
      `${revokedCount} revoked entries still retain owner-visible content until explicitly deleted; retrieval, summary and export already exclude revoked entries.`,
      'review_revoked_entries');
  }
  if (revokedMissingTimestampCount + revocationTimestampOnNonRevokedCount > 0) {
    addFinding('warning', 'revocation_timestamp_inconsistent',
      `Revocation timestamps are inconsistent: revokedMissingTimestamp=${revokedMissingTimestampCount}, nonRevokedWithRevocationTimestamp=${revocationTimestampOnNonRevokedCount}.`,
      'inspect_state_integrity');
  }
  if (revokedPinnedCount > 0) {
    addFinding('warning', 'revoked_entry_pinned',
      `${revokedPinnedCount} revoked entries are still marked pinned.`,
      'inspect_state_integrity');
  }
  if (expiredMissingTimestampCount > 0) {
    addFinding('warning', 'expired_without_timestamp',
      `${expiredMissingTimestampCount} entries have status expired without an expiredAt timestamp.`,
      'inspect_state_integrity');
  }
  if (deletedRetainsContentCount > 0) {
    addFinding('critical', 'deleted_tombstone_retains_content',
      `${deletedRetainsContentCount} deleted tombstones still retain title/content/excerpt text; a deleted entry must be a content-free tombstone.`,
      'review_redaction');
  }
  if (deletedMissingTimestampCount > 0) {
    addFinding('warning', 'deleted_tombstone_missing_timestamp',
      `${deletedMissingTimestampCount} deleted tombstones have no deletedAt timestamp.`,
      'inspect_state_integrity');
  }
  if (mismatchedEntries > 0) {
    addFinding('warning', 'redaction_summary_mismatch',
      `${mismatchedEntries} entries have a stored redaction summary that differs from the [REDACTED:<kind>] markers in their stored title/content.`,
      'review_redaction');
  }
  if (residualSensitiveEntries > 0) {
    addFinding('warning', 'redaction_residual_sensitive_content',
      `${residualSensitiveEntries} entries still match the deterministic redaction classifier in stored title/content (kinds: ${Object.keys(residualKindTotals).sort().join(', ')}).`,
      'review_redaction');
  }
  if (entriesWithoutCreationAudit + transfersWithoutAuditCount > 0) {
    addFinding('warning', 'provenance_audit_gap',
      `Provenance audit gaps: entriesWithoutCreationAudit=${entriesWithoutCreationAudit}, transfersWithoutAudit=${transfersWithoutAuditCount}.`,
      'inspect_state_integrity');
  }
  if (orphanReferenceCount > 0) {
    addFinding('warning', 'audit_orphan_reference',
      `${orphanReferenceCount} audit references point at entry ids that do not exist in the persisted state.`,
      'inspect_state_integrity');
  }

  findings.sort((a, b) => (SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity]) || compareText(a.code, b.code));
  const bySeverity = { critical: 0, warning: 0, info: 0 };
  for (const finding of findings) bySeverity[finding.severity] += 1;

  const actionByCode = new Map();
  for (const finding of findings) {
    const code = finding.recommendation.code;
    if (!actionByCode.has(code)) {
      actionByCode.set(code, {
        code,
        text: finding.recommendation.text,
        highestSeverity: finding.severity,
        automatic: false,
      });
    }
  }
  const recommendedOwnerActions = [...actionByCode.values()].sort((a, b) => (
    (SEVERITY_RANK[b.highestSeverity] - SEVERITY_RANK[a.highestSeverity]) || compareText(a.code, b.code)));

  const status = (bySeverity.critical + bySeverity.warning) > 0 ? 'attention' : 'nominal';

  return {
    schema: CONTEXT_GOVERNANCE_DIAGNOSTICS_SCHEMA,
    version: CONTEXT_GOVERNANCE_DIAGNOSTICS_VERSION,
    route: { method: 'GET', path: CONTEXT_GOVERNANCE_DIAGNOSTICS_PATH },
    readOnly: true,
    advisoryOnly: true,
    actionsAvailable: false,
    automaticActions: [],
    asOf: new Date(nowMs).toISOString(),
    nowMs,
    state: {
      stateKey: CONTEXT_GOVERNANCE_STATE_KEY,
      managerSchema: typeof state.schema === 'string' ? state.schema : null,
      schemaVerified: true,
      digestVerified: snapshot.digestVerified === true,
      savedAt: isIso(snapshot.savedAt) ? new Date(Date.parse(snapshot.savedAt)).toISOString() : null,
      revision: Number.isInteger(state.revision) ? state.revision : null,
      indexGeneration: Number.isInteger(state.indexGeneration) ? state.indexGeneration : null,
      counters: isRecord(state.counters)
        ? {
          entry: finiteNonNegative(state.counters.entry),
          audit: finiteNonNegative(state.counters.audit),
        }
        : { entry: null, audit: null },
      policyCount: policies.length,
    },
    limits: {
      limit,
      maxLimit: CONTEXT_GOVERNANCE_DIAGNOSTICS_MAX_LIMIT,
      truncated: truncatedLists.length > 0,
      truncatedLists,
    },
    summary: {
      status,
      findingCount: findings.length,
      bySeverity,
      entryCount: entries.length,
      auditCount: audit.length,
      policyCount: policies.length,
    },
    provenance: {
      bySourceType,
      byTrustLevel,
      counts: {
        entries: entries.length,
        classified: classifiedCount,
        active: activeCount,
        approved: approvedCount,
        approvedExternal: approvedExternalCount,
        withSourceRef: withSourceRefCount,
        withCapturedAt: withCapturedAtCount,
        createAuditEvents: createAuditEntryIds.size,
        entriesWithoutCreationAudit,
        transferAuditEvents: transferAuditNewIds.size,
        entriesWithTransferProvenance: transferredEntriesCount,
        transfersWithoutAudit: transfersWithoutAuditCount,
      },
      gaps: provenanceGaps.slice(0, limit),
    },
    lifecycle: {
      byStatus,
      byLayer,
      counts: {
        overdueExpiry: overdueCount,
        revoked: revokedCount,
        revokedPinned: revokedPinnedCount,
        revokedMissingTimestamp: revokedMissingTimestampCount,
        nonRevokedWithRevocationTimestamp: revocationTimestampOnNonRevokedCount,
        expiredMissingTimestamp: expiredMissingTimestampCount,
        deleted: byStatus.deleted,
        deletedRetainsContent: deletedRetainsContentCount,
        deletedMissingTimestamp: deletedMissingTimestampCount,
      },
      overdue: overdue.slice(0, limit),
      anomalies: lifecycleAnomalies.slice(0, limit),
    },
    redaction: {
      counts: {
        entriesWithStoredRedaction,
        entriesWithObservedMarkers,
        declaredRedactionTotal,
        observedMarkerTotal,
        byObservedKind: sortedCounts(observedKindTotals),
        mismatchedEntries,
        residualSensitiveEntries,
        residualKindCounts: sortedCounts(residualKindTotals),
      },
      mismatches: redactionMismatches.slice(0, limit),
    },
    audit: {
      total: audit.length,
      byAction: sortedCounts(byActionRaw),
      firstAt: audit.length > 0 && isIso(audit[0]?.at) ? audit[0].at : null,
      lastAt: audit.length > 0 && isIso(audit[audit.length - 1]?.at) ? audit[audit.length - 1].at : null,
      createAuditEvents: createAuditEntryIds.size,
      transferAuditEvents: transferAuditNewIds.size,
      orphanReferenceCount,
      orphanReferences: orphanReferences.slice(0, limit),
    },
    findings,
    recommendedOwnerActions,
    limitations: LIMITATIONS,
  };
}

const QUERY_ERROR_MESSAGES = Object.freeze({
  [CONTEXT_GOVERNANCE_ERROR_CODES.invalidQuery]: 'query may contain only a single optional limit parameter',
  [CONTEXT_GOVERNANCE_ERROR_CODES.invalidLimit]: `limit must be an integer from 1 to ${CONTEXT_GOVERNANCE_DIAGNOSTICS_MAX_LIMIT}`,
  [CONTEXT_GOVERNANCE_ERROR_CODES.stateUnavailable]: 'context state is unavailable or failed its integrity check',
  [CONTEXT_GOVERNANCE_ERROR_CODES.unavailable]: 'context governance diagnostics unavailable',
});

/**
 * Register the owner-only, GET-only context governance diagnostics route.
 * The existing central auth gate already answers 401 for signed-out callers
 * and 403 for a signed-in non-owner on every /api/v1/v7/* path that falls
 * through to its instance-owner branch; this module adds no auth bypass and
 * reads no caller-supplied actor/owner/tenant/clock. No other HTTP method is
 * registered, so the router answers 404 for owner POST/PUT/PATCH/DELETE.
 */
export function registerV7ContextGovernanceDiagnosticsRoute(app, {
  db,
  now = () => Date.now(),
} = {}) {
  if (!app || typeof app.get !== 'function') throw new TypeError('app.get is required');
  if (!db || typeof db.prepare !== 'function') throw new TypeError('db is required');
  if (typeof now !== 'function') throw new TypeError('now must be a function');

  app.get(CONTEXT_GOVERNANCE_DIAGNOSTICS_PATH, (c) => {
    c.header('cache-control', 'no-store');
    const fail = (status, code) => c.json({ error: QUERY_ERROR_MESSAGES[code], code }, status);
    try {
      let searchParams;
      try { searchParams = new URL(c.req.url).searchParams; } catch { return fail(400, CONTEXT_GOVERNANCE_ERROR_CODES.invalidQuery); }
      const parsed = parseContextGovernanceDiagnosticsQuery(searchParams);
      if (!parsed.ok) return fail(400, parsed.code);

      const nowMs = Math.floor(now());
      if (!Number.isFinite(nowMs) || nowMs < 0) return fail(500, CONTEXT_GOVERNANCE_ERROR_CODES.unavailable);

      const snapshot = readContextGovernanceSnapshot(db, { nowMs });
      if (snapshot.available !== true) return fail(503, CONTEXT_GOVERNANCE_ERROR_CODES.stateUnavailable);

      return c.json(buildContextGovernanceDiagnostics({ now: nowMs, limit: parsed.limit, snapshot }));
    } catch {
      return fail(500, CONTEXT_GOVERNANCE_ERROR_CODES.unavailable);
    }
  });
}
