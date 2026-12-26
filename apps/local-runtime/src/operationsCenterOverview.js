// W892 — Operations Center Wave 1/2 owner-only global read-only overview
// read model.
//
// GET /api/v1/v7/operations/overview
//
// One in-process, authoritative aggregation behind the existing instance-owner
// auth gate. Every section reuses an existing service/projection/store reader
// on the server (never an HTTP self-request): the runtime health identity,
// ComputeNetworkService.listNodes + its stale-heartbeat projection, the same
// storage admission handler instance (shared scanner TTL cache) behind
// /api/v1/v7/storage/admission, a grouped catalog-state read over models, the
// existing Mission Control orchestration + approval decoration, the existing
// governance diagnostics builder, and a read-only grouped count over approvals
// through the Mission Control repository.
//
// Hard boundaries
//   * GET/HEAD only. The router registers GET only (Hono answers HEAD from a
//     GET route with an empty body). Other methods are not registered and get
//     the router's 404; a direct handler call answers 405.
//   * No query or path variations. Any non-empty query string is rejected with
//     a fixed 400 and no section data. The path is matched exactly by the
//     router and rechecked by the framework-free handler.
//   * Owner only. The central app auth gate already answers 401 for signed-out
//     callers and 403 for a signed-in non-owner on the /api/v1/v7/* instance-
//     owner fallthrough; this module rechecks the same isOwner predicate and
//     the same auth-gate flag for defence in depth.
//   * Read-only. cache-control: no-store on every outcome. No audit write, no
//     approval expiry sweep (the approvals reader is a plain SELECT, not
//     ApprovalService.list), no lease expiry, no scanner process, no new timer,
//     no polling and no model/runtime probe. The storage section calls the
//     existing storage admission handler in-process so it reuses that handler's
//     process-memory scan cache; an uncached first read keeps that handler's
//     existing bounded, metadata-only read-only scanner behaviour.
//   * Honest failures. Each section is isolated: a throw or an unavailable
//     source becomes `{ available:false, reason:{ code, message } }` with null
//     data while the other sections still return and the overall status stays
//     200. Unknown is null / usage.state 'unknown', never a fabricated zero.
//   * No secrets. Only bounded summary fields are emitted; raw error messages,
//     node names, model identifiers, goal titles, prompt text, approval
//     details/hashes and the runtime dataDir are never included. Token/cost is
//     an explicit not_included section (project-scoped only).

import { STORAGE_ADMISSION_PATH } from './storageAdmissionApi.js';

export const OPERATIONS_OVERVIEW_SCHEMA = 'shall.operationsCenter.overview.v1';
export const OPERATIONS_OVERVIEW_VERSION = 1;
export const OPERATIONS_OVERVIEW_PATH = '/api/v1/v7/operations/overview';
export const OPERATIONS_OVERVIEW_METHOD = 'GET';
export const OPERATIONS_OVERVIEW_METHODS = Object.freeze(['GET', 'HEAD']);

// Source-backed sections in response order. tokenCost is always present but is
// an explicit not_included section and never counts as an available source.
export const OPERATIONS_OVERVIEW_SOURCE_SECTIONS = Object.freeze([
  'systemHealth',
  'computeNodes',
  'storageAdmission',
  'models',
  'missionWork',
  'governance',
  'approvals',
]);
export const OPERATIONS_OVERVIEW_SECTION_KEYS = Object.freeze([
  ...OPERATIONS_OVERVIEW_SOURCE_SECTIONS,
  'tokenCost',
]);
export const OPERATIONS_OVERVIEW_FRESHNESS_STATES = Object.freeze(['fresh', 'stale', 'unknown']);
export const OPERATIONS_OVERVIEW_MISSION_FRESH_MS = 5 * 60 * 1000;

const NO_STORE_HEADERS = Object.freeze({ 'cache-control': 'no-store' });
const KNOWN_APPROVAL_STATUSES = Object.freeze(['pending', 'approved', 'rejected', 'expired', 'invalidated']);

const SECTION_META = Object.freeze({
  systemHealth: Object.freeze({
    source: Object.freeze({
      path: '/api/v1/health',
      authority: 'runtime-health-identity',
      mechanism: 'in-process runtime health identity (same identity the health route returns)',
    }),
    scope: Object.freeze({ kind: 'local-runtime-instance', readOnly: true, crossWorkspace: false }),
  }),
  computeNodes: Object.freeze({
    source: Object.freeze({
      path: '/api/v1/compute/nodes',
      authority: 'canonical-sqlite:compute_nodes',
      mechanism: 'ComputeNetworkService.listNodes owner-scoped + runtime stale-heartbeat projection at read time',
    }),
    scope: Object.freeze({ kind: 'instance-owner', readOnly: true, crossWorkspace: false, ownerWide: true }),
  }),
  storageAdmission: Object.freeze({
    source: Object.freeze({
      path: STORAGE_ADMISSION_PATH,
      authority: 'storage-admission-handler:policy+fs.statfs+inventory',
      mechanism: 'existing storage admission handler in-process (same instance and scanner TTL cache as the route)',
    }),
    scope: Object.freeze({ kind: 'device-volume', readOnly: true, crossWorkspace: false }),
  }),
  models: Object.freeze({
    source: Object.freeze({
      path: '/api/v1/models',
      authority: 'canonical-sqlite:models',
      mechanism: 'grouped catalog-state aggregate; no live model call, load test or qualification probe',
    }),
    scope: Object.freeze({ kind: 'instance-catalog', readOnly: true, crossWorkspace: false }),
  }),
  missionWork: Object.freeze({
    source: Object.freeze({
      path: '/api/v1/v7/mission-control',
      authority: 'mission-control-projection:instance-owner',
      mechanism: 'existing v7Orchestration.missionControl({}) + mission control approval decoration in-process',
    }),
    scope: Object.freeze({ kind: 'instance-owner', readOnly: true, crossWorkspace: false, ownerWide: true }),
  }),
  governance: Object.freeze({
    source: Object.freeze({
      path: '/api/v1/v7/governance/diagnostics',
      authority: 'governance-diagnostics-builder',
      mechanism: 'existing read-only governance collectors + buildGovernanceDiagnostics in-process',
    }),
    scope: Object.freeze({ kind: 'instance-diagnostics', readOnly: true, crossWorkspace: false }),
  }),
  approvals: Object.freeze({
    source: Object.freeze({
      path: '/api/v1/approvals',
      authority: 'canonical-sqlite:approvals',
      mechanism: 'read-only grouped status count via the Mission Control repository; no decision details, no expiry sweep',
    }),
    scope: Object.freeze({ kind: 'instance-approvals-store', readOnly: true, crossWorkspace: false }),
  }),
  tokenCost: Object.freeze({
    source: Object.freeze({
      path: null,
      authority: 'not-collected',
      mechanism: 'none; token accounting and budget forecast are project-scoped and are not aggregated here',
    }),
    scope: Object.freeze({ kind: 'not-included', readOnly: true, crossWorkspace: false }),
  }),
});

const FALLBACK_UNAVAILABLE_CODES = Object.freeze({
  systemHealth: 'health/unavailable',
  computeNodes: 'compute_nodes/unavailable',
  storageAdmission: 'storage_admission/unavailable',
  models: 'models/unavailable',
  missionWork: 'mission_work/unavailable',
  governance: 'governance/unavailable',
  approvals: 'approvals/unavailable',
});

const UNAVAILABLE_MESSAGES = Object.freeze({
  health: 'Runtime health summary is unavailable.',
  compute_nodes: 'Compute node summary is unavailable.',
  storage_admission: 'Storage admission summary is unavailable.',
  models: 'Model catalog summary is unavailable.',
  mission_work: 'Mission and work summary is unavailable.',
  governance: 'Governance diagnostics summary is unavailable.',
  approvals: 'Approvals summary is unavailable.',
  section: 'This section is not configured in this runtime.',
});

const TOKEN_COST_REASON = Object.freeze({
  code: 'not_included',
  message: 'Token and cost totals are project-scoped and are not aggregated in this global owner overview.',
});

class OperationsOverviewUnavailableError extends Error {
  constructor(code) {
    super('operations overview section unavailable');
    this.name = 'OperationsOverviewUnavailableError';
    this.code = typeof code === 'string' && /^[a-z_]+\/[a-z_-]+$/.test(code) ? code : 'section/unavailable';
  }
}

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const nonNegInt = (value) => (typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null);
const nonNegNumber = (value) => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null);
const isoOrNull = (value) => {
  if (typeof value !== 'string' || value.length === 0) return null;
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return null;
  try { return new Date(ms).toISOString(); } catch { return null; }
};

function unavailableMessage(code) {
  const prefix = typeof code === 'string' ? code.split('/')[0] : '';
  return UNAVAILABLE_MESSAGES[prefix] ?? 'Section is unavailable.';
}

function metaCopy(meta) {
  return { source: { ...meta.source }, scope: { ...meta.scope } };
}

function freshnessFor(asOfIso, nowMs, basis, freshMs = OPERATIONS_OVERVIEW_MISSION_FRESH_MS) {
  const parsed = typeof asOfIso === 'string' ? Date.parse(asOfIso) : NaN;
  if (!Number.isFinite(parsed)) return { state: 'unknown', basis, ageMs: null };
  const ageMs = Math.max(0, nowMs - parsed);
  return { state: ageMs <= freshMs ? 'fresh' : 'stale', basis, ageMs };
}

function unavailableSection(key, nowIso, code) {
  const meta = SECTION_META[key];
  const { source, scope } = metaCopy(meta);
  return {
    available: false,
    status: 'unavailable',
    source,
    authority: source.authority,
    scope,
    asOf: null,
    freshness: { state: 'unknown', evaluatedAt: nowIso, ageMs: null, basis: 'source-unavailable' },
    data: null,
    reason: { code, message: unavailableMessage(code) },
  };
}

function tokenCostSection(nowIso) {
  const { source, scope } = metaCopy(SECTION_META.tokenCost);
  return {
    available: false,
    status: 'not_included',
    source,
    authority: source.authority,
    scope,
    asOf: null,
    freshness: { state: 'unknown', evaluatedAt: nowIso, ageMs: null, basis: 'not-collected' },
    data: null,
    reason: { ...TOKEN_COST_REASON },
  };
}

/**
 * Pure summary of an authoritative storage admission report. Never invents
 * usage: a scanner failure, truncation or any unmeasured category keeps
 * inventory.usage.state 'unknown' with a bounded reason. Category detail,
 * notes and paths are intentionally not echoed.
 */
export function summarizeStorageAdmissionReport(report) {
  if (!isRecord(report)) throw new TypeError('storage admission report must be an object');
  if (report.schema !== 'shall.storageAdmission.v1' || report.readOnly !== true) {
    throw new TypeError('storage admission report schema mismatch');
  }
  const snap = report.snapshot;
  const pressure = report.pressure;
  const inventory = report.inventory;
  if (!isRecord(snap) || !isRecord(pressure) || !isRecord(inventory)) {
    throw new TypeError('storage admission report is missing sections');
  }
  const totalBytes = nonNegNumber(snap.totalBytes);
  const freeBytes = nonNegNumber(snap.freeBytes);
  const usedBytes = nonNegNumber(snap.usedBytes);
  const level = typeof pressure.level === 'string' && pressure.level.length > 0 ? pressure.level : null;
  const measuredCategories = nonNegInt(inventory.measuredCategories);
  const categoryCount = nonNegInt(inventory.categoryCount);
  if (totalBytes === null || freeBytes === null || usedBytes === null || level === null
    || measuredCategories === null || categoryCount === null) {
    throw new TypeError('storage admission report has invalid measurement fields');
  }
  const scanner = isRecord(inventory.scanner) ? inventory.scanner : null;
  const scannerFailed = scanner?.failed === true;
  const truncated = scanner?.truncated === true
    || (Array.isArray(scanner?.truncatedCategories) && scanner.truncatedCategories.length > 0);
  const complete = !scannerFailed && !truncated && measuredCategories === categoryCount;
  const usageReason = complete ? null
    : scannerFailed ? 'scanner-unavailable'
      : truncated ? 'scanner-truncated' : 'inventory-unmeasured';
  return {
    generatedAt: isoOrNull(report.generatedAt),
    snapshot: {
      capturedAt: isoOrNull(snap.capturedAt),
      source: typeof snap.source === 'string' && snap.source ? snap.source : 'fs.statfs',
      totalBytes,
      freeBytes,
      usedBytes,
      usedRatio: typeof snap.usedRatio === 'number' && Number.isFinite(snap.usedRatio) ? snap.usedRatio : null,
    },
    pressure: {
      level,
      reasons: Array.isArray(pressure.reasons)
        ? pressure.reasons.filter((reason) => typeof reason === 'string').slice(0, 4)
        : [],
    },
    inventory: {
      source: typeof inventory.source === 'string' && inventory.source ? inventory.source : 'none',
      supplied: inventory.supplied === true,
      capturedAt: isoOrNull(inventory.capturedAt),
      measuredCategories,
      categoryCount,
      complete,
      truncated,
      scannerFailed,
      usage: { state: complete ? 'known' : 'unknown', reason: usageReason },
    },
  };
}

/**
 * Bind the existing in-process services/stores to the seven section readers.
 * Readers receive { nowMs, nowIso, authContext } from the handler. Each reader
 * returns { data, asOf, freshness } or throws OperationsOverviewUnavailableError.
 */
export function createOperationsCenterOverviewReaders(deps = {}) {
  const {
    db,
    ownerUserId = null,
    healthIdentity,
    computeNetwork,
    storageAdmission,
    approvalsRepository,
    missionControl = null,
    governance = null,
  } = isRecord(deps) ? deps : {};

  const systemHealth = async ({ nowIso }) => {
    if (typeof healthIdentity !== 'function') throw new OperationsOverviewUnavailableError('health/unavailable');
    let identity;
    try { identity = await healthIdentity(); } catch { throw new OperationsOverviewUnavailableError('health/unavailable'); }
    if (!isRecord(identity) || typeof identity.status !== 'string' || identity.status.trim().length === 0) {
      throw new OperationsOverviewUnavailableError('health/invalid-shape');
    }
    return {
      data: {
        status: identity.status.trim(),
        app: typeof identity.app === 'string' && identity.app.trim() ? identity.app.trim() : null,
        version: typeof identity.version === 'string' && identity.version.trim() ? identity.version.trim() : null,
        // The health identity also carries dataDir; only the safe profile id is emitted.
        dataProfileId: isRecord(identity.dataProfile) && typeof identity.dataProfile.id === 'string' && identity.dataProfile.id
          ? identity.dataProfile.id : null,
      },
      asOf: nowIso,
      freshness: { state: 'fresh', basis: 'runtime-health-identity-at-request-time', ageMs: 0 },
    };
  };

  const computeNodes = async ({ nowIso }) => {
    if (!computeNetwork || typeof computeNetwork.listNodes !== 'function') {
      throw new OperationsOverviewUnavailableError('compute_nodes/unavailable');
    }
    let nodes;
    try { nodes = await computeNetwork.listNodes({ ownerUserId }); } catch { nodes = null; }
    if (!Array.isArray(nodes)) throw new OperationsOverviewUnavailableError('compute_nodes/invalid-shape');
    const data = {
      total: nodes.length,
      enrolled: 0, online: 0, degraded: 0, offline: 0, unknown: 0,
      paused: 0, revoked: 0, stale: 0,
      freshHeartbeats: 0, missingHeartbeats: 0, invalidHeartbeats: 0,
      lastHeartbeatAt: null,
    };
    let latestMs = null;
    let latestAgeMs = null;
    let anyFreshHeartbeat = false;
    for (const node of nodes) {
      if (!isRecord(node) || typeof node.status !== 'string' || typeof node.networkHealth !== 'string') {
        throw new OperationsOverviewUnavailableError('compute_nodes/invalid-shape');
      }
      if (!['enrolled', 'paused', 'revoked'].includes(node.status)) {
        throw new OperationsOverviewUnavailableError('compute_nodes/invalid-shape');
      }
      if (node.heartbeatStatus === 'fresh') anyFreshHeartbeat = true;
      if (node.status === 'enrolled') {
        data.enrolled += 1;
        if (node.networkHealth === 'online') data.online += 1;
        else if (node.networkHealth === 'degraded') data.degraded += 1;
        else if (node.networkHealth === 'offline') data.offline += 1;
        else if (node.networkHealth === 'unknown') data.unknown += 1;
        else throw new OperationsOverviewUnavailableError('compute_nodes/invalid-shape');
        if (node.heartbeatStale === true) data.stale += 1;
        if (node.heartbeatStatus === 'fresh') data.freshHeartbeats += 1;
        else if (node.heartbeatStatus === 'missing') data.missingHeartbeats += 1;
        else if (node.heartbeatStatus === 'invalid') data.invalidHeartbeats += 1;
      } else if (node.status === 'paused') data.paused += 1;
      else data.revoked += 1;
      const heartbeatAt = isoOrNull(node.lastHeartbeatAt);
      if (heartbeatAt !== null) {
        const ms = Date.parse(heartbeatAt);
        if (latestMs === null || ms > latestMs) {
          latestMs = ms;
          latestAgeMs = typeof node.heartbeatAgeMs === 'number' && Number.isFinite(node.heartbeatAgeMs) && node.heartbeatAgeMs >= 0
            ? node.heartbeatAgeMs : null;
        }
      }
    }
    if (latestMs !== null) data.lastHeartbeatAt = new Date(latestMs).toISOString();
    let freshness;
    if (nodes.length === 0) {
      freshness = { state: 'unknown', basis: 'no-compute-nodes-registered', ageMs: null };
    } else if (anyFreshHeartbeat) {
      freshness = { state: 'fresh', basis: 'runtime-stale-heartbeat-projection-at-read-time', ageMs: latestAgeMs };
    } else {
      freshness = { state: 'stale', basis: 'runtime-stale-heartbeat-projection-at-read-time-no-fresh-heartbeat', ageMs: latestAgeMs };
    }
    return { data, asOf: nowIso, freshness };
  };

  const storageAdmissionReader = async ({ nowIso, authContext }) => {
    if (typeof storageAdmission !== 'function') throw new OperationsOverviewUnavailableError('storage_admission/unavailable');
    let outcome;
    try {
      outcome = await storageAdmission({
        method: OPERATIONS_OVERVIEW_METHOD,
        authContext: authContext ?? null,
        url: `http://localhost${STORAGE_ADMISSION_PATH}`,
      });
    } catch {
      throw new OperationsOverviewUnavailableError('storage_admission/unavailable');
    }
    if (!isRecord(outcome)) throw new OperationsOverviewUnavailableError('storage_admission/invalid-report');
    if (outcome.status !== 200) {
      const rawCode = isRecord(outcome.body) && typeof outcome.body.code === 'string' ? outcome.body.code : '';
      const code = /^storage_admission\/[a-z_]+$/.test(rawCode) ? rawCode : 'storage_admission/unavailable';
      throw new OperationsOverviewUnavailableError(code);
    }
    let data;
    try { data = summarizeStorageAdmissionReport(outcome.body); }
    catch { throw new OperationsOverviewUnavailableError('storage_admission/invalid-report'); }
    return {
      data,
      asOf: isoOrNull(outcome.body.generatedAt) ?? nowIso,
      freshness: {
        state: 'fresh',
        basis: 'existing-storage-admission-handler-in-process-at-request-time; scanner-result-cache-reused',
        ageMs: 0,
      },
    };
  };

  const models = async ({ nowIso }) => {
    if (!db || typeof db.prepare !== 'function') throw new OperationsOverviewUnavailableError('models/unavailable');
    let rows;
    try {
      rows = await Promise.resolve(db.prepare(
        'SELECT source, lifecycle, COUNT(*) AS count FROM models GROUP BY source, lifecycle'
      ).all());
    } catch { throw new OperationsOverviewUnavailableError('models/unavailable'); }
    if (!Array.isArray(rows)) throw new OperationsOverviewUnavailableError('models/invalid-shape');
    const data = {
      total: 0,
      ollamaCount: 0,
      ollamaActive: 0,
      ollamaQualified: 0,
      ollamaDisabled: 0,
      ollamaOther: 0,
      localAdmitted: 0,
      localOther: 0,
      otherSource: 0,
      catalogStatesOnly: true,
      qualificationEvaluated: false,
    };
    for (const row of rows) {
      if (!isRecord(row) || typeof row.source !== 'string' || typeof row.lifecycle !== 'string') {
        throw new OperationsOverviewUnavailableError('models/invalid-shape');
      }
      const count = nonNegInt(row.count);
      if (count === null) throw new OperationsOverviewUnavailableError('models/invalid-shape');
      data.total += count;
      if (row.source === 'ollama') {
        data.ollamaCount += count;
        if (row.lifecycle === 'active') data.ollamaActive += count;
        else if (row.lifecycle === 'qualified') data.ollamaQualified += count;
        else if (row.lifecycle === 'disabled') data.ollamaDisabled += count;
        else data.ollamaOther += count;
      } else {
        data.otherSource += count;
      }
    }
    data.localAdmitted = data.ollamaActive + data.ollamaQualified;
    data.localOther = data.ollamaCount - data.localAdmitted;
    return {
      data,
      asOf: nowIso,
      freshness: { state: 'fresh', basis: 'model-catalog-read-at-request-time; catalog-has-no-generated-timestamp', ageMs: 0 },
    };
  };

  const missionWork = async ({ nowMs, nowIso, authContext }) => {
    const orchestration = isRecord(missionControl) ? missionControl.orchestration : null;
    const useCases = isRecord(missionControl) ? missionControl.useCases : null;
    if (!orchestration || typeof orchestration.missionControl !== 'function') {
      throw new OperationsOverviewUnavailableError('mission_work/unavailable');
    }
    let view;
    try { view = await Promise.resolve(orchestration.missionControl({})); }
    catch { throw new OperationsOverviewUnavailableError('mission_work/unavailable'); }
    if (!isRecord(view) || view.schema !== 'shall.missionControl.v1' || !Array.isArray(view.rows) || !isRecord(view.summary)) {
      throw new OperationsOverviewUnavailableError('mission_work/invalid-shape');
    }
    // Same additive approval decoration the Mission Control route applies; it
    // is read-only and any internal failure falls back to the undecorated view.
    if (useCases && typeof useCases.decorateV7MissionApprovals === 'function') {
      try {
        const decorated = await Promise.resolve(useCases.decorateV7MissionApprovals(view, authContext ?? null));
        if (isRecord(decorated) && isRecord(decorated.summary)) view = decorated;
      } catch { /* additive decoration only */ }
    }
    const summary = view.summary;
    const rowCount = nonNegInt(summary.rowCount);
    if (rowCount === null || !isRecord(summary.byState)) throw new OperationsOverviewUnavailableError('mission_work/invalid-shape');
    const byState = {};
    for (const state of Object.keys(summary.byState).sort()) {
      const count = nonNegInt(summary.byState[state]);
      if (count === null) throw new OperationsOverviewUnavailableError('mission_work/invalid-shape');
      byState[state] = count;
    }
    const nullableCount = (container, key) => (isRecord(container) && Object.prototype.hasOwnProperty.call(container, key)
      ? nonNegInt(container[key]) : null);
    const runtime = isRecord(view.runtime) ? view.runtime : null;
    const sources = runtime && isRecord(runtime.sources) ? runtime.sources : null;
    const runningPromptRuns = sources ? nullableCount(sources, 'runningPromptRuns') : null;
    const generatedAt = isoOrNull(view.generatedAt);
    const freshness = generatedAt
      ? freshnessFor(generatedAt, nowMs, 'mission-control-projection-at-read-time')
      : { state: 'unknown', basis: 'mission-control-generated-at-not-reported', ageMs: null };
    return {
      data: {
        projection: 'mission-control-owner-wide',
        generatedAt,
        rowCount,
        byState,
        runningPromptRuns,
        runningPromptRunsAvailable: runningPromptRuns !== null,
        rowsNeedingAction: nullableCount(summary, 'rowsNeedingAction'),
        pendingOwnerDecisions: nullableCount(summary, 'pendingOwnerDecisions'),
        completedGoals: nullableCount(summary, 'completedGoals'),
      },
      asOf: generatedAt ?? nowIso,
      freshness,
    };
  };

  const governanceReader = async ({ nowMs, nowIso }) => {
    if (!isRecord(governance) || typeof governance.collect !== 'function') {
      throw new OperationsOverviewUnavailableError('governance/unavailable');
    }
    let report;
    try { report = await Promise.resolve(governance.collect()); }
    catch { throw new OperationsOverviewUnavailableError('governance/unavailable'); }
    if (!isRecord(report) || report.schema !== 'shall.governance.diagnostics.v1' || report.version !== 1
      || report.readOnly !== true || report.advisoryOnly !== true || report.actionsAvailable !== false) {
      throw new OperationsOverviewUnavailableError('governance/invalid-shape');
    }
    const summary = report.summary;
    if (!isRecord(summary) || typeof summary.status !== 'string' || !isRecord(summary.bySeverity)) {
      throw new OperationsOverviewUnavailableError('governance/invalid-shape');
    }
    const findingCount = nonNegInt(summary.findingCount);
    const critical = nonNegInt(summary.bySeverity.critical);
    const warning = nonNegInt(summary.bySeverity.warning);
    const info = nonNegInt(summary.bySeverity.info);
    if (findingCount === null || critical === null || warning === null || info === null) {
      throw new OperationsOverviewUnavailableError('governance/invalid-shape');
    }
    const nullableSummary = (key) => (Object.prototype.hasOwnProperty.call(summary, key)
      ? nonNegInt(summary[key]) : null);
    const findings = Array.isArray(report.findings)
      ? report.findings
        .filter((finding) => isRecord(finding) && typeof finding.code === 'string')
        .slice(0, 3)
        .map((finding) => ({
          severity: typeof finding.severity === 'string' ? finding.severity : 'info',
          code: finding.code,
        }))
      : [];
    const asOf = isoOrNull(report.asOf);
    return {
      data: {
        status: summary.status,
        findingCount,
        critical,
        warning,
        info,
        bySeverity: { critical, warning, info },
        pendingApprovals: nullableSummary('pendingEffectiveApprovalCount'),
        activeEmergencyStops: nullableSummary('activeEmergencyStopCount'),
        stopControlDisplay: typeof summary.stopControlDisplay === 'string' ? summary.stopControlDisplay : null,
        stopped: typeof summary.stopped === 'boolean' ? summary.stopped : null,
        effectiveAuthority: typeof summary.effectiveBudgetAuthority === 'string' ? summary.effectiveBudgetAuthority : null,
        nightShiftStatus: typeof summary.nightShiftStatus === 'string' ? summary.nightShiftStatus : null,
        unavailableSections: Array.isArray(summary.unavailableSections)
          ? summary.unavailableSections.filter((section) => typeof section === 'string').slice(0, 10)
          : [],
        findings,
        asOf,
      },
      asOf: asOf ?? nowIso,
      freshness: asOf
        ? freshnessFor(asOf, nowMs, 'governance-diagnostics-at-request-time')
        : { state: 'unknown', basis: 'governance-as-of-not-reported', ageMs: null },
    };
  };

  const approvals = async ({ nowIso }) => {
    if (!approvalsRepository || typeof approvalsRepository.approvalStatusCounts !== 'function') {
      throw new OperationsOverviewUnavailableError('approvals/unavailable');
    }
    let rows;
    try { rows = await Promise.resolve(approvalsRepository.approvalStatusCounts()); }
    catch { throw new OperationsOverviewUnavailableError('approvals/unavailable'); }
    if (!Array.isArray(rows)) throw new OperationsOverviewUnavailableError('approvals/invalid-shape');
    const counts = { pending: 0, approved: 0, rejected: 0, expired: 0, invalidated: 0, other: 0 };
    let total = 0;
    for (const row of rows) {
      if (!isRecord(row) || typeof row.status !== 'string' || row.status.length === 0) {
        throw new OperationsOverviewUnavailableError('approvals/invalid-shape');
      }
      const count = nonNegInt(row.count);
      if (count === null) throw new OperationsOverviewUnavailableError('approvals/invalid-shape');
      total += count;
      if (KNOWN_APPROVAL_STATUSES.includes(row.status)) counts[row.status] += count;
      else counts.other += count;
    }
    return {
      data: {
        total,
        ...counts,
        counts: { ...counts },
        statusBasis: 'stored-read-only',
        expirySweepPerformed: false,
      },
      asOf: nowIso,
      freshness: {
        state: 'fresh',
        basis: 'approvals-table-grouped-read-at-request-time; stored-status-no-expiry-sweep',
        ageMs: 0,
      },
    };
  };

  return { systemHealth, computeNodes, storageAdmission: storageAdmissionReader, models, missionWork, governance: governanceReader, approvals };
}

/**
 * Framework-free request handler for the overview read model. `request` is
 * { method?, authContext?, url? }; the result is { status, headers, body }.
 * The Hono registration below writes it unchanged.
 */
export function createOperationsCenterOverviewHandler({
  readers = null,
  now = () => Date.now(),
  isOwner = null,
  authGateEnabled = true,
} = {}) {
  const respond = (status, body, extraHeaders = null) => ({
    status,
    headers: extraHeaders ? { ...NO_STORE_HEADERS, ...extraHeaders } : NO_STORE_HEADERS,
    body,
  });

  return async function handleOperationsOverviewRequest(request = {}) {
    const requestRecord = isRecord(request) ? request : {};
    const authContext = requestRecord.authContext ?? null;

    let gateOn = true;
    try {
      const gateValue = typeof authGateEnabled === 'function' ? await authGateEnabled() : authGateEnabled;
      gateOn = gateValue === true;
    } catch {
      return respond(500, { error: 'operations overview unavailable', code: 'operations_overview/internal_error' });
    }
    if (authContext === null) {
      if (gateOn) return respond(401, { error: 'not signed in', code: 'auth/not-signed-in' });
    } else {
      let owner = false;
      try { owner = typeof isOwner === 'function' && (await isOwner(authContext)) === true; } catch { owner = false; }
      if (!owner) return respond(403, { error: 'this route is restricted to the instance owner', code: 'authz/route-not-wired' });
    }

    const method = typeof requestRecord.method === 'string' ? requestRecord.method.toUpperCase() : 'GET';
    if (!OPERATIONS_OVERVIEW_METHODS.includes(method)) {
      return respond(405, { error: 'method not allowed; use GET or HEAD', code: 'operations_overview/method_not_allowed' }, { allow: 'GET, HEAD' });
    }

    const rawUrl = typeof requestRecord.url === 'string' && requestRecord.url.length > 0
      ? requestRecord.url : `http://localhost${OPERATIONS_OVERVIEW_PATH}`;
    let url;
    try { url = new URL(rawUrl); } catch {
      return respond(400, { error: 'invalid request URL', code: 'operations_overview/invalid_query' });
    }
    if (url.pathname !== OPERATIONS_OVERVIEW_PATH) {
      return respond(404, { error: 'not found', code: 'operations_overview/not_found' });
    }
    const queryIndex = rawUrl.indexOf('?');
    if (queryIndex !== -1 && rawUrl.length > queryIndex + 1) {
      return respond(400, {
        error: 'query parameters are not accepted by the Operations Center overview',
        code: 'operations_overview/invalid_query',
      });
    }

    let nowMs;
    try { nowMs = Math.floor(Number(await now())); } catch { nowMs = NaN; }
    if (!Number.isFinite(nowMs) || nowMs < 0) {
      return respond(500, { error: 'operations overview unavailable', code: 'operations_overview/clock-invalid' });
    }
    let nowIso;
    try { nowIso = new Date(nowMs).toISOString(); } catch {
      return respond(500, { error: 'operations overview unavailable', code: 'operations_overview/clock-invalid' });
    }

    const sections = {};
    let availableSections = 0;
    for (const key of OPERATIONS_OVERVIEW_SOURCE_SECTIONS) {
      const meta = SECTION_META[key];
      const reader = isRecord(readers) && typeof readers[key] === 'function' ? readers[key] : null;
      if (!reader) {
        sections[key] = unavailableSection(key, nowIso, 'section/not-configured');
        continue;
      }
      try {
        const result = await reader({ nowMs, nowIso, authContext });
        if (!isRecord(result) || !isRecord(result.data)) {
          throw new OperationsOverviewUnavailableError(FALLBACK_UNAVAILABLE_CODES[key]);
        }
        const { source, scope } = metaCopy(meta);
        const resultFreshness = isRecord(result.freshness) ? result.freshness : {};
        const state = OPERATIONS_OVERVIEW_FRESHNESS_STATES.includes(resultFreshness.state)
          ? resultFreshness.state : 'unknown';
        const asOf = isoOrNull(result.asOf) ?? nowIso;
        sections[key] = {
          available: true,
          status: 'ok',
          source,
          authority: source.authority,
          scope,
          asOf,
          freshness: {
            state,
            evaluatedAt: nowIso,
            ageMs: typeof resultFreshness.ageMs === 'number' && Number.isFinite(resultFreshness.ageMs)
              ? Math.max(0, resultFreshness.ageMs) : null,
            basis: typeof resultFreshness.basis === 'string' && resultFreshness.basis
              ? resultFreshness.basis : 'in-process-read',
          },
          data: result.data,
          reason: null,
        };
        availableSections += 1;
      } catch (error) {
        const code = error instanceof OperationsOverviewUnavailableError ? error.code : FALLBACK_UNAVAILABLE_CODES[key];
        sections[key] = unavailableSection(key, nowIso, code);
      }
    }
    sections.tokenCost = tokenCostSection(nowIso);

    const totalSections = OPERATIONS_OVERVIEW_SOURCE_SECTIONS.length;
    const unavailable = OPERATIONS_OVERVIEW_SOURCE_SECTIONS.filter((key) => sections[key].available !== true);
    const overallStatus = availableSections === 0 ? 'unavailable'
      : unavailable.length === 0 ? 'complete' : 'partial';

    return respond(200, {
      schema: OPERATIONS_OVERVIEW_SCHEMA,
      version: OPERATIONS_OVERVIEW_VERSION,
      route: { method: OPERATIONS_OVERVIEW_METHOD, path: OPERATIONS_OVERVIEW_PATH },
      readOnly: true,
      sideEffects: false,
      actionsAvailable: false,
      automaticActions: [],
      asOf: nowIso,
      generatedAt: nowIso,
      scope: {
        kind: 'instance-owner',
        readOnly: true,
        crossWorkspace: false,
        ownerWide: true,
        description: 'Instance-owner read model over this runtime instance only; no other account or tenant is queried.',
      },
      overall: {
        status: overallStatus,
        availableSections,
        totalSections,
        unavailableSections: unavailable,
        notIncludedSections: ['tokenCost'],
      },
      sections,
    });
  };
}

/**
 * Register the owner-only, read-only overview route on the existing app. The
 * central auth gate runs before this handler; the handler rechecks owner scope
 * and the auth-gate flag. Only GET is registered (HEAD is answered by Hono's
 * GET route with an empty body), so other methods reach the router's 404.
 */
export function registerOperationsCenterOverviewRoute(app, deps = {}) {
  if (!app || typeof app.get !== 'function') {
    throw new TypeError('registerOperationsCenterOverviewRoute requires an app with get(path, handler)');
  }
  const readers = createOperationsCenterOverviewReaders(deps);
  const handler = createOperationsCenterOverviewHandler({
    readers,
    now: deps.now,
    isOwner: deps.isOwner,
    authGateEnabled: deps.authGateEnabled,
  });
  app.get(OPERATIONS_OVERVIEW_PATH, async (c) => {
    const outcome = await handler({
      method: c.req.method,
      authContext: c.get('authContext') ?? null,
      url: c.req.url,
    });
    for (const [name, value] of Object.entries(outcome.headers)) c.header(name, value);
    return c.json(outcome.body, outcome.status);
  });
  return handler;
}
