// V10 QA-01 / SW-357-F2 — read-only qualification evidence status wiring.
//
// SW-357/F2 found that the pure qualification cores (evidenceGate,
// verificationDossier, ownerReadinessReport, permissionRehearsal, faultLab)
// and the lifecycleEvidenceAdapter were imported by tests only: no runtime
// module or route ever evaluated them. This module wires two read-only cores
// to real persisted inputs and exposes an owner-only, read-only status surface:
//
//   lifecycleEvidenceAdapter -> evidenceGate   (persisted lifecycle runs)
//   composeOwnerReadinessReport                (verified persisted v7.1
//                                               qualification state: sealed
//                                               plans, qualified-interval
//                                               accounting, defect records)
//
//   GET /api/v1/v7/qualification/evidence
//
// Honest boundaries:
//   - read-only: SELECTs workforce_settings (`v7.lifecycle.run.<runId>`,
//     `v7.lifecycle.integration.state`, `v7.qualification.state.v1`) through
//     the already-open db handle and evaluates the pure cores. It never
//     writes, dispatches, runs a test, seeds a plan, approves a review,
//     supplies missing facts or closes findings.
//   - no invented facts: the adapter maps only what the persisted lifecycle
//     run (and its persisted integration state) records. Facts that are not
//     persisted (negative controls, dependencies/dataset binding facts, test
//     versions) are never supplied by this route, so those runs stay blocked.
//     A server-side inputsByRunId seam exists for tests/future wiring only;
//     no request field can reach it.
//   - ownerReadinessReport is composed ONLY from the verified persisted v7.1
//     qualification state: elapsed qualification days (the runtime's
//     qualified-interval union accounting) and recorded qualification defect
//     severity/status. Build, provenance, test totals, help coverage/search,
//     performance, scope verdicts, actions, rollback and evidence paths are
//     not persisted by that runtime and stay missing (NO-GO). Defect titles
//     and details are never copied into this surface.
//   - owner-only + fail closed: the central auth gate runs first (signed out
//     401, non-owner 403); the handler re-validates the verified session
//     context and requires isOwner(authContext) === true. A request cannot
//     choose the run, clock, path, owner, status or inputs: readEvidence() is
//     called with zero arguments and query/header/body fields are never read.
//   - never overclaims: a core is reported `wired: true` only when it was
//     actually composed from real persisted server-side data in that response.
//     verificationDossier, permissionRehearsal and faultLab remain not wired /
//     not_run with their real sizes. `pass` requires EVERY evaluated wired core
//     to pass AND both wired cores to be evaluated: the lifecycle evidenceGate
//     (sealed predeclaration, independent review, exact binding, recorded
//     negative controls, nothing omitted) and the ownerReadinessReport (GO).
//     Anything else is blocked. This is not a release qualification.

import {
  LIFECYCLE_EVIDENCE_LIFECYCLE_KEY_PREFIX,
  evaluateLifecycleEvidenceGate,
  loadLifecycleEvidenceSources,
} from './lifecycleEvidenceAdapter.js';
import {
  EVIDENCE_GATE_BINDING_FIELDS,
  EVIDENCE_GATE_DOMAINS,
  EVIDENCE_GATE_REPORT_SCHEMA,
  EVIDENCE_GATE_VERDICTS,
  EVIDENCE_GATE_VERSION,
} from '../../../packages/shall-product/src/evidenceGate.js';
import {
  VERIFICATION_DOSSIER_AREAS,
  VERIFICATION_DOSSIER_REPORT_SCHEMA,
  VERIFICATION_DOSSIER_VERDICTS,
  VERIFICATION_DOSSIER_VERSION,
} from '../../../packages/shall-product/src/verificationDossier.js';
import {
  composeOwnerReadinessReport,
  verifyOwnerReadinessReport,
  OWNER_READINESS_CAPABILITIES,
  OWNER_READINESS_DEFAULT_QUALIFICATION_DAYS,
  OWNER_READINESS_REPORT_SCHEMA,
  OWNER_READINESS_REPORT_VERSION,
  OWNER_READINESS_VERDICTS,
} from '../../../packages/shall-product/src/ownerReadinessReport.js';
import {
  PERMISSION_REHEARSAL_REPORT_SCHEMA,
  PERMISSION_REHEARSAL_SCENARIOS,
  PERMISSION_REHEARSAL_VERSION,
} from '../../../packages/shall-product/src/permissionRehearsal.js';
import {
  FAULT_LAB_INVARIANT_IDS,
  FAULT_LAB_REPORT_SCHEMA,
  FAULT_LAB_SCENARIO_IDS,
  FAULT_LAB_VERSION,
  getFaultLabCatalog,
} from '../../../packages/shall-product/src/faultLab.js';
import {
  V7_QUALIFICATION_STATE_KEY,
  V7_QUALIFICATION_STATE_SCHEMA,
  createV7QualificationRuntime,
} from './qualificationRuntime.js';

export const V7_QUALIFICATION_EVIDENCE_SCHEMA = 'shall.v7QualificationEvidence.v1';
export const V7_QUALIFICATION_EVIDENCE_VERSION = 1;
export const V7_QUALIFICATION_EVIDENCE_SCOPE = 'wired_qualification_cores_read_only';
export const V7_QUALIFICATION_EVIDENCE_ROUTE_RESPONSE_SCHEMA = 'shall.v7QualificationEvidenceRoute.response.v1';
export const V7_QUALIFICATION_EVIDENCE_ROUTE_VERSION = 1;
export const V7_QUALIFICATION_EVIDENCE_ROUTE_METHOD = 'GET';
export const V7_QUALIFICATION_EVIDENCE_ROUTE_PATH = '/api/v1/v7/qualification/evidence';
export const V7_QUALIFICATION_EVIDENCE_MAX_RUNS = 50;

export const V7_QUALIFICATION_EVIDENCE_ERROR_CODES = Object.freeze({
  authRequired: 'auth/not-signed-in',
  authInvalid: 'auth/invalid-context',
  notOwner: 'authz/route-not-wired',
  methodNotAllowed: 'qualification_evidence_route/method_not_allowed',
  stateUnavailable: 'qualification_evidence_route/state_unavailable',
  invalidConfiguration: 'qualification_evidence_route/invalid_configuration',
  invalidReaderResult: 'qualification_evidence_route/invalid_reader_result',
  internalError: 'qualification_evidence_route/internal_error',
});

export const V7_QUALIFICATION_EVIDENCE_STATUSES = Object.freeze(['not_run', 'blocked', 'pass']);

/** Fixed, content-free limits that accompany every successful status report. */
export const V7_QUALIFICATION_EVIDENCE_LIMITATIONS = Object.freeze([
  'Read-only: evaluates persisted lifecycle records and the persisted v7.1 qualification state; it never writes, runs a test, dispatches work, seals a plan, approves a review, supplies missing facts or closes a finding.',
  'Wired cores: lifecycleEvidenceAdapter -> evidenceGate over persisted lifecycle runs, and ownerReadinessReport over the verified persisted v7.1 qualification state (sealed plans, qualified-interval accounting and persisted qualification defects). verificationDossier, permissionRehearsal and faultLab are reported not wired / not_run; this is NOT a QA-01, R04, R05 or R07 pass and it is not a release qualification.',
  'A lifecycle run reports pass only when the pure evidenceGate returns pass with zero adapter blockers for a sealed predeclaration, independently reviewed criterion evidence, the exact candidate binding and recorded negative controls. Missing facts stay missing: negative controls, dependencies/dataset binding facts and test versions are never invented.',
  'ownerReadinessReport is composed only from persisted qualification facts: elapsed qualification days (union of the qualified active intervals of completed runs) and recorded qualification defect severity/status. Build, provenance, test totals, help coverage/search, performance, scope verdicts, actions, rollback and evidence paths are not persisted by that runtime, stay missing (NO-GO) and are never invented; defect titles and details are never copied into this surface.',
  'A pass status requires every evaluated wired core to pass AND both wired cores to be evaluated. A missing core evaluation, a NO-GO or LIMITED owner readiness report, or an unreadable source forces blocked. With verificationDossier, permissionRehearsal and faultLab unwired this is still a partial qualification surface, never a qualification-pass claim.',
  'Negative controls, binding facts and test versions are not persisted by the lifecycle runtime, so a persisted run that lacks them stays blocked until server-side wiring supplies recorded facts; no HTTP request field can supply them.',
  'The route accepts no request-supplied inputs: query, header, body, path and actor fields are never read. Persisted state is evaluated with the injected runtime clock only.',
  'Owner-only requires a verified signed-in instance-owner session (the same contract as the other owner-only read routes): auth-unconfigured local mode receives 401 auth/not-signed-in.',
  'The lifecycle run listing is bounded to the newest 50 runs; any omitted run forces status blocked so an old pass cannot be shown as current evidence.',
  'The elapsed qualification days reported here are the persisted v7.1 qualification runtime accounting (qualified-interval union of completed runs); no other qualification time is reported and no real qualification day is claimed by this surface.',
  'Lifecycle records and qualification state are user-writable rows in the local SQLite store; the unkeyed SHA-256 seals detect internal inconsistency and tampering, not a local writer who rewrites the rows and recomputes the digest.',
]);

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isNonEmptyString = (value) => typeof value === 'string' && value.trim().length > 0;

export class V7QualificationEvidenceError extends Error {
  constructor(code, message, status = 503) {
    super(message);
    this.name = 'V7QualificationEvidenceError';
    this.code = code;
    this.status = status;
  }
}

function compareStrings(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function toEpochMs(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (value instanceof Date && Number.isFinite(value.getTime())) return value.getTime();
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function isoOrNull(value) {
  const ms = toEpochMs(value);
  return ms === null ? null : new Date(ms).toISOString();
}

function uniqueSorted(values) {
  return [...new Set(values.filter((value) => isNonEmptyString(value)))].sort(compareStrings);
}

function countFaultLabCriticalCriteria() {
  try {
    const catalog = getFaultLabCatalog();
    let count = 0;
    for (const scenario of catalog.scenarios) {
      for (const criterion of scenario.criteria) if (criterion.critical === true) count += 1;
    }
    return count;
  } catch {
    return null;
  }
}

const FAULT_LAB_CRITICAL_CRITERIA = countFaultLabCriticalCriteria();

const OWNER_READINESS_REPORT_ID = 'v7-qualification-owner-readiness';
const OWNER_READINESS_COMPOSITION_LIMITATION = 'Composed only from the persisted v7.1 qualification state: elapsed qualification days and recorded qualification defect severity/status. Build, provenance, test totals, help coverage/search, performance, scope verdicts, actions, rollback and evidence paths are not persisted inputs here.';
// Field/problem codes emitted by the pure composer (or the persisted runtime's
// fixed corruption reasons) are short ASCII tokens. Anything else never
// reaches the response: this is a defensive copy filter, not a field mapping.
const SAFE_REPORT_CODE_RE = /^[A-Za-z0-9_.:@-]{1,160}$/;
const SAFE_CORRUPTION_REASON_RE = /^[a-z0-9_]{1,40}$/;
const OWNER_READINESS_DEFECT_SEVERITIES = Object.freeze(['critical', 'high', 'medium', 'low']);

function safeReportCodes(values) {
  if (!Array.isArray(values)) return [];
  return uniqueSorted(values.filter((value) => typeof value === 'string' && SAFE_REPORT_CODE_RE.test(value)));
}

function defectSeverityCounts(value) {
  const source = isRecord(value) ? value : {};
  const out = {};
  for (const severity of OWNER_READINESS_DEFECT_SEVERITIES) {
    out[severity] = Number.isInteger(source[severity]) && source[severity] >= 0 ? source[severity] : null;
  }
  return out;
}

function safeCorruptionReason(value) {
  return typeof value === 'string' && SAFE_CORRUPTION_REASON_RE.test(value) ? value : null;
}

/** Compact, content-free view of a composed ownerReadinessReport (no markdown, no user text). */
function summarizeOwnerReadinessReport(report, reportVerified) {
  const qualification = isRecord(report.qualification) ? report.qualification : {};
  const defects = isRecord(report.defects) ? report.defects : null;
  return {
    schema: typeof report.schema === 'string' ? report.schema : null,
    version: Number.isInteger(report.version) ? report.version : null,
    reportId: typeof report.reportId === 'string' ? report.reportId : null,
    asOf: isoOrNull(report.asOf),
    verdict: report.verdict === 'GO' || report.verdict === 'LIMITED' ? report.verdict : 'NO-GO',
    reportStatus: typeof report.status === 'string' && SAFE_REPORT_CODE_RE.test(report.status) ? report.status : null,
    digest: typeof report.digest === 'string' ? report.digest : null,
    reportVerified: reportVerified === true,
    blockerCount: Array.isArray(report.blockers) ? report.blockers.length : 0,
    blockerCodes: safeReportCodes(report.blockers),
    missingCount: Array.isArray(report.missing) ? report.missing.length : 0,
    missing: safeReportCodes(report.missing),
    issueCount: Array.isArray(report.issues) ? report.issues.length : 0,
    limitationCount: Array.isArray(report.limitations) ? report.limitations.length : 0,
    qualification: {
      present: qualification.present === true,
      elapsedDays: Number.isFinite(qualification.elapsedDays) ? qualification.elapsedDays : null,
      requiredDays: Number.isFinite(qualification.requiredDays) ? qualification.requiredDays : null,
      met: qualification.met === true,
    },
    defects: defects === null ? null : {
      present: defects.present === true,
      source: typeof defects.source === 'string' && SAFE_REPORT_CODE_RE.test(defects.source) ? defects.source : null,
      recordsReported: Number.isInteger(defects.recordsReported) ? defects.recordsReported : null,
      open: defectSeverityCounts(defects.open),
      closed: defectSeverityCounts(defects.closed),
      unknownSeverity: Number.isInteger(defects.unknownSeverity) ? defects.unknownSeverity : 0,
      unknownStatus: Number.isInteger(defects.unknownStatus) ? defects.unknownStatus : 0,
      complete: defects.complete === true,
    },
  };
}

/**
 * Compose ownerReadinessReport from the verified persisted v7.1 qualification
 * state only. The qualification runtime owns integrity verification and the
 * qualified-interval-union accounting; this function copies only the fields
 * it needs (elapsed days, defect severity/status) and never a title/detail.
 */
function evaluateOwnerReadiness(db, nowMs, evaluatedAt) {
  const base = {
    wired: false,
    status: 'not_run',
    statusReasons: ['no_qualification_plans'],
    verdict: null,
    report: null,
    planCount: 0,
    statePresent: false,
    corruptionReason: null,
    qualificationDays: null,
    defectRecordCount: null,
  };
  try {
    const runtime = createV7QualificationRuntime({ db, now: () => nowMs, tickEnabled: false });
    let loaded;
    try { loaded = runtime.readState(); } catch { loaded = { present: true, corrupt: true, error: 'state_unreadable' }; }
    if (!isRecord(loaded) || loaded.corrupt === true) {
      return {
        ...base,
        status: 'blocked',
        statusReasons: ['qualification_state_unreadable'],
        statePresent: loaded?.present === true,
        corruptionReason: safeCorruptionReason(loaded?.error) ?? 'state_unreadable',
      };
    }
    const state = isRecord(loaded.state) ? loaded.state : null;
    const plans = state && Array.isArray(state.plans) ? state.plans : [];
    if (loaded.present !== true || state === null || plans.length === 0) {
      return { ...base, statePresent: loaded.present === true };
    }

    let status;
    try { status = runtime.status(); } catch {
      return {
        ...base,
        status: 'blocked',
        statusReasons: ['qualification_state_unreadable'],
        statePresent: true,
        planCount: plans.length,
        corruptionReason: 'state_unreadable',
      };
    }
    if (!Number.isFinite(status.qualificationDays) || status.qualificationDays < 0) {
      return {
        ...base,
        status: 'blocked',
        statusReasons: ['owner_readiness_composition_failed'],
        statePresent: true,
        planCount: plans.length,
      };
    }

    const defects = [];
    for (const entry of plans) {
      const snapshot = isRecord(entry?.snapshot) ? entry.snapshot : null;
      if (snapshot === null) continue;
      for (const defect of Array.isArray(snapshot.defects) ? snapshot.defects : []) {
        if (!isRecord(defect)) continue;
        if (!OWNER_READINESS_DEFECT_SEVERITIES.includes(defect.severity)) continue;
        const defectStatus = defect.status === 'open' ? 'open' : defect.status === 'fixed' ? 'closed' : null;
        if (defectStatus === null) continue;
        defects.push({
          severity: defect.severity,
          status: defectStatus,
        });
      }
    }

    let report;
    try {
      report = composeOwnerReadinessReport({
        reportId: OWNER_READINESS_REPORT_ID,
        asOf: evaluatedAt,
        elapsedQualificationDays: status.qualificationDays,
        defects,
        limitations: [OWNER_READINESS_COMPOSITION_LIMITATION],
      }, { now: nowMs });
    } catch {
      return {
        ...base,
        status: 'blocked',
        statusReasons: ['owner_readiness_composition_failed'],
        statePresent: true,
        planCount: plans.length,
        qualificationDays: status.qualificationDays,
        defectRecordCount: defects.length,
      };
    }

    let verified = false;
    try { verified = verifyOwnerReadinessReport(report)?.valid === true; } catch { verified = false; }
    if (!verified || !isRecord(report)) {
      return {
        ...base,
        status: 'blocked',
        statusReasons: ['owner_readiness_composition_failed'],
        statePresent: true,
        planCount: plans.length,
        qualificationDays: status.qualificationDays,
        defectRecordCount: defects.length,
      };
    }

    const verdict = report.verdict === 'GO' || report.verdict === 'LIMITED' ? report.verdict : 'NO-GO';
    const reportStatus = verdict === 'GO' ? 'pass' : 'blocked';
    return {
      wired: true,
      status: reportStatus,
      statusReasons: verdict === 'GO' ? [] : [verdict === 'LIMITED' ? 'owner_readiness_limited' : 'owner_readiness_no_go'],
      verdict,
      report: summarizeOwnerReadinessReport(report, verified),
      planCount: plans.length,
      statePresent: true,
      corruptionReason: null,
      qualificationDays: status.qualificationDays,
      defectRecordCount: defects.length,
    };
  } catch {
    return {
      ...base,
      status: 'blocked',
      statusReasons: ['qualification_state_unreadable'],
      corruptionReason: 'state_unreadable',
    };
  }
}

/** Overall status over the two wired cores. Pass only when both are evaluated and pass. */
function aggregateQualificationStatus({ lifecycle, owner }) {
  const reasons = new Set();
  for (const reason of Array.isArray(lifecycle?.statusReasons) ? lifecycle.statusReasons : []) {
    if (isNonEmptyString(reason)) reasons.add(reason);
  }
  for (const reason of Array.isArray(owner?.statusReasons) ? owner.statusReasons : []) {
    if (isNonEmptyString(reason)) reasons.add(reason);
  }
  const lifecycleEvaluated = lifecycle?.totalRunCount > 0;
  const ownerEvaluated = owner?.status !== 'not_run';
  if (!lifecycleEvaluated && !ownerEvaluated) {
    return { status: 'not_run', statusReasons: [...reasons].sort(compareStrings) };
  }
  if (lifecycleEvaluated && lifecycle.status === 'pass' && ownerEvaluated && owner.status === 'pass') {
    return { status: 'pass', statusReasons: [] };
  }
  if (reasons.size === 0) reasons.add('wired_cores_incomplete');
  return { status: 'blocked', statusReasons: [...reasons].sort(compareStrings) };
}

/**
 * Component sizes as declared by the pure cores themselves (no copy of the
 * numbers in this module). These are the promises the SW-357/F2 finding cites.
 */
function coreDescriptors({ lifecycleStatus, evaluatedRunCount, passingRunCount, blockedRunCount, owner }) {
  return [
    {
      id: 'evidenceGate',
      wired: evaluatedRunCount > 0,
      status: lifecycleStatus,
      via: 'lifecycleEvidenceAdapter.evaluateLifecycleEvidenceGate',
      schema: EVIDENCE_GATE_REPORT_SCHEMA,
      version: EVIDENCE_GATE_VERSION,
      sizes: {
        domains: EVIDENCE_GATE_DOMAINS.length,
        bindingFields: EVIDENCE_GATE_BINDING_FIELDS.length,
        verdicts: [...EVIDENCE_GATE_VERDICTS],
      },
      evaluatedRunCount,
      passingRunCount,
      blockedRunCount,
      note: evaluatedRunCount > 0
        ? 'Evaluated for every persisted lifecycle run in this report through the existing lifecycleEvidenceAdapter.'
        : 'The adapter is wired to persisted lifecycle runs, but this store has no evaluated run; zero runs were evaluated (not_run).',
    },
    {
      id: 'verificationDossier',
      wired: false,
      status: 'not_run',
      schema: VERIFICATION_DOSSIER_REPORT_SCHEMA,
      version: VERIFICATION_DOSSIER_VERSION,
      sizes: {
        areas: VERIFICATION_DOSSIER_AREAS.length,
        verdicts: [...VERIFICATION_DOSSIER_VERDICTS],
      },
      note: 'Pure core only. No persisted dossier plan, candidate binding, independent attestation or prior-finding recheck inputs are wired; no dossier report is composed.',
    },
    {
      id: 'ownerReadinessReport',
      wired: owner.wired === true,
      status: owner.status,
      via: 'composeOwnerReadinessReport',
      schema: OWNER_READINESS_REPORT_SCHEMA,
      version: OWNER_READINESS_REPORT_VERSION,
      sizes: {
        capabilities: Object.keys(OWNER_READINESS_CAPABILITIES).length,
        defaultQualificationDays: OWNER_READINESS_DEFAULT_QUALIFICATION_DAYS,
        verdicts: [...OWNER_READINESS_VERDICTS],
      },
      statusReasons: [...owner.statusReasons],
      verdict: owner.verdict,
      reportDigest: owner.report?.digest ?? null,
      planCount: owner.planCount,
      qualificationDays: owner.qualificationDays,
      defectRecordCount: owner.defectRecordCount,
      corruptionReason: owner.corruptionReason,
      note: owner.wired === true
        ? 'Composed from the verified persisted v7.1 qualification state (sealed plans, qualified-interval-union qualification days and recorded qualification defect severity/status). Inputs that runtime does not persist (build, provenance, tests, help, performance, scope verdicts, actions, evidence paths) stay missing, so this report is never a release qualification.'
        : owner.status === 'blocked'
          ? 'The persisted v7.1 qualification state failed integrity validation or composition, so no owner readiness report is composed (blocked, not wired).'
          : 'No persisted v7.1 qualification plan exists, so no owner readiness report is composed (not_run, not wired).',
    },
    {
      id: 'permissionRehearsal',
      wired: false,
      status: 'not_run',
      schema: PERMISSION_REHEARSAL_REPORT_SCHEMA,
      version: PERMISSION_REHEARSAL_VERSION,
      sizes: { scenarios: PERMISSION_REHEARSAL_SCENARIOS.length },
      note: 'Pure core only. Its scenarios need live, scoped authorization evidence and detected negative controls; none are recorded or evaluated here.',
    },
    {
      id: 'faultLab',
      wired: false,
      status: 'not_run',
      schema: FAULT_LAB_REPORT_SCHEMA,
      version: FAULT_LAB_VERSION,
      sizes: {
        scenarios: FAULT_LAB_SCENARIO_IDS.length,
        invariants: FAULT_LAB_INVARIANT_IDS.length,
        criticalCriteria: FAULT_LAB_CRITICAL_CRITERIA,
      },
      note: 'Pure core only. Its scenarios and critical criteria need injected fault runs and negative controls; none are executed or recorded here.',
    },
  ];
}

function gapsText() {
  return [
    'verificationDossier: pure core only (not wired) — no persisted plan, candidate binding, independent attestation or prior-finding recheck inputs are read, so no dossier report is composed.',
    'ownerReadinessReport: wired only when a verified persisted v7.1 qualification state with at least one plan exists — elapsed qualification days (qualified-interval union accounting) and persisted qualification defect severity/status are composed. Build, provenance, test totals, help coverage/search, performance, scope verdicts, actions, rollback and evidence paths are not persisted and stay missing, so the report is NO-GO or LIMITED, never a release qualification.',
    `permissionRehearsal: pure core only (not wired) — its ${PERMISSION_REHEARSAL_SCENARIOS.length} scenarios need live, scoped authorization evidence and detected negative controls; none are recorded or evaluated here.`,
    `faultLab: pure core only (not wired) — its ${FAULT_LAB_SCENARIO_IDS.length} scenarios / ${FAULT_LAB_CRITICAL_CRITERIA ?? 'unknown'} critical criteria need injected fault runs; none are executed or recorded here.`,
    'evidenceGate: wired through lifecycleEvidenceAdapter for persisted lifecycle runs only. Facts the lifecycle record does not persist (negative controls, dependencies/dataset binding facts, test versions) are never invented, so every run that lacks them stays blocked.',
  ];
}

/** One compact view of an evidenceGate bundle; never copies the raw plan input. */
function summarizeRunBundle(bundle) {
  const provenance = isRecord(bundle.provenance) ? bundle.provenance : {};
  const report = isRecord(bundle.report) ? bundle.report : null;
  const blockers = Array.isArray(bundle.blockers) ? bundle.blockers : [];
  const missingFacts = Array.isArray(bundle.missingFacts) ? bundle.missingFacts.filter((fact) => typeof fact === 'string') : [];
  const scoring = report && isRecord(report.scoring) ? report.scoring : null;
  const reviewOutcomes = report && Array.isArray(report.reviewOutcomes) ? report.reviewOutcomes : [];
  return {
    runId: bundle.runId,
    evaluatedAt: isoOrNull(bundle.evaluatedAt),
    verdict: bundle.verdict === 'pass' ? 'pass' : 'blocked',
    gateVerdict: bundle.gateVerdict === 'pass' || bundle.gateVerdict === 'blocked' ? bundle.gateVerdict : null,
    lifecycleStatus: typeof provenance.lifecycleStatus === 'string' ? provenance.lifecycleStatus : null,
    planRevision: Number.isInteger(provenance.planRevision) ? provenance.planRevision : null,
    planDigest: typeof provenance.planDigest === 'string' ? provenance.planDigest : null,
    criterionCount: Number.isInteger(provenance.criterionCount) ? provenance.criterionCount : 0,
    deliveryVerified: provenance.delivery?.verified === true,
    negativeControlCount: Number.isInteger(provenance.negativeControlCount) ? provenance.negativeControlCount : 0,
    blockerCount: blockers.length,
    blockerCodes: uniqueSorted(blockers.map((blocker) => blocker?.code)),
    blockerSeverityCounts: countSeverities(blockers),
    missingFactsCount: missingFacts.length,
    missingFacts,
    reportDigest: report && typeof report.reportDigest === 'string' ? report.reportDigest : null,
    reportSchema: report && typeof report.schema === 'string' ? report.schema : null,
    reviewOutcomeCount: reviewOutcomes.length,
    scoring: scoring === null ? null : {
      verifiedPercent: Number.isFinite(scoring.verifiedPercent) ? scoring.verifiedPercent : null,
      mandatoryCriteria: scoring.mandatoryCriteria ?? null,
      mandatoryVerified: scoring.mandatoryVerified ?? null,
      mandatoryUnverified: scoring.mandatoryUnverified ?? null,
    },
    provenance,
  };
}

function countSeverities(blockers) {
  const counts = { blocker: 0, high: 0, medium: 0, low: 0 };
  let other = 0;
  for (const blocker of blockers) {
    const severity = typeof blocker?.severity === 'string' ? blocker.severity : 'blocker';
    if (Object.prototype.hasOwnProperty.call(counts, severity)) counts[severity] += 1;
    else other += 1;
  }
  return other === 0 ? counts : { ...counts, other };
}

function summarizeUnreadableRun(runId, evaluatedAt, error) {
  return {
    runId,
    evaluatedAt,
    verdict: 'blocked',
    gateVerdict: null,
    lifecycleStatus: null,
    planRevision: null,
    planDigest: null,
    criterionCount: 0,
    deliveryVerified: false,
    negativeControlCount: 0,
    blockerCount: 1,
    blockerCodes: ['lifecycle_evidence_unreadable'],
    blockerSeverityCounts: { blocker: 1, high: 0, medium: 0, low: 0 },
    missingFactsCount: 0,
    missingFacts: [],
    reportDigest: null,
    reportSchema: null,
    reviewOutcomeCount: 0,
    scoring: null,
    provenance: null,
    errorCode: typeof error?.code === 'string' && /^lifecycle_evidence\//.test(error.code)
      ? error.code
      : 'lifecycle_evidence/adapter_error',
  };
}

function aggregateStatus({ totalRunCount, runs, omittedRunCount }) {
  if (totalRunCount === 0) return { status: 'not_run', statusReasons: ['no_lifecycle_runs'] };
  const reasons = new Set();
  if (runs.some((run) => run.verdict !== 'pass')) reasons.add('lifecycle_evidence_blocked');
  if (runs.some((run) => typeof run.errorCode === 'string')) reasons.add('lifecycle_run_unreadable');
  if (omittedRunCount > 0) reasons.add('lifecycle_runs_omitted');
  if (runs.length === 0) reasons.add('lifecycle_evidence_not_evaluated');
  if (reasons.size === 0) return { status: 'pass', statusReasons: [] };
  return { status: 'blocked', statusReasons: [...reasons].sort(compareStrings) };
}

const READER_INPUT_KEYS = Object.freeze([
  'gateId', 'maxAgeMs', 'declaredChangedFiles', 'bindingFacts', 'currentBinding', 'testVersions', 'negativeControls',
]);

/**
 * Build the zero-argument qualification evidence reader.
 *
 * deps:
 *   db        required SQLite handle (already-open runtime connection, SELECT only)
 *   now       required injected clock (function returning ms/ISO/Date, or a value)
 *   maxRuns   optional bound on evaluated lifecycle runs (default 50)
 *   inputsByRunId  optional SERVER-SIDE seam: { [runId]: { bindingFacts, ... } }
 *             for recorded facts the lifecycle record does not persist. Never
 *             reachable from a request; app.js does not supply it.
 */
export function createV7QualificationEvidenceReader(deps = {}) {
  if (!isRecord(deps)) throw new TypeError('createV7QualificationEvidenceReader requires an options object');
  const { db, now, maxRuns = V7_QUALIFICATION_EVIDENCE_MAX_RUNS, inputsByRunId = null } = deps;
  if (!db || typeof db.prepare !== 'function') {
    throw new TypeError('qualification evidence wiring requires a SQLite db handle with prepare()');
  }
  if (typeof now !== 'function') throw new TypeError('qualification evidence wiring requires an injected now() clock');
  if (!Number.isSafeInteger(maxRuns) || maxRuns < 1 || maxRuns > 500) {
    throw new TypeError('qualification evidence wiring maxRuns must be an integer between 1 and 500');
  }
  if (inputsByRunId !== null && !isRecord(inputsByRunId)) {
    throw new TypeError('qualification evidence wiring inputsByRunId must be a plain object or null');
  }

  return function readQualificationEvidence() {
    let nowValue;
    try { nowValue = now(); } catch { nowValue = null; }
    const nowMs = toEpochMs(nowValue);
    if (nowMs === null) {
      throw new V7QualificationEvidenceError(
        'qualification_evidence/invalid_clock',
        'qualification evidence requires a valid injected runtime clock',
        500,
      );
    }
    const evaluatedAt = new Date(nowMs).toISOString();

    let rows;
    let totalRunCount;
    try {
      const countRow = db.prepare('SELECT COUNT(*) AS count FROM workforce_settings WHERE key LIKE ?')
        .get(`${LIFECYCLE_EVIDENCE_LIFECYCLE_KEY_PREFIX}%`);
      totalRunCount = Number(countRow?.count ?? 0);
      if (!Number.isSafeInteger(totalRunCount) || totalRunCount < 0) totalRunCount = 0;
      rows = db.prepare(
        'SELECT key FROM workforce_settings WHERE key LIKE ? ORDER BY updated_at DESC, key ASC LIMIT ?',
      ).all(`${LIFECYCLE_EVIDENCE_LIFECYCLE_KEY_PREFIX}%`, maxRuns);
    } catch (error) {
      throw new V7QualificationEvidenceError(
        'qualification_evidence/state_unavailable',
        'qualification evidence could not read persisted lifecycle state',
        503,
      );
    }
    if (!Array.isArray(rows)) rows = [];

    const runs = [];
    for (const row of rows) {
      const key = typeof row?.key === 'string' ? row.key : '';
      if (!key.startsWith(LIFECYCLE_EVIDENCE_LIFECYCLE_KEY_PREFIX)) continue;
      const runId = key.slice(LIFECYCLE_EVIDENCE_LIFECYCLE_KEY_PREFIX.length);
      if (!isNonEmptyString(runId)) continue;
      let bundle;
      try {
        const sources = loadLifecycleEvidenceSources(db, runId);
        const options = { now: nowMs, integrationState: sources.integrationState };
        const supplied = inputsByRunId !== null && Object.prototype.hasOwnProperty.call(inputsByRunId, runId)
          ? inputsByRunId[runId]
          : null;
        if (isRecord(supplied)) {
          for (const name of READER_INPUT_KEYS) {
            if (Object.prototype.hasOwnProperty.call(supplied, name)) options[name] = supplied[name];
          }
        }
        bundle = evaluateLifecycleEvidenceGate(sources.lifecycleDoc, options);
      } catch (error) {
        runs.push(summarizeUnreadableRun(runId, evaluatedAt, error));
        continue;
      }
      runs.push(summarizeRunBundle(bundle));
    }

    const omittedRunCount = Math.max(0, totalRunCount - runs.length);
    const passingRunCount = runs.filter((run) => run.verdict === 'pass').length;
    const blockedRunCount = runs.length - passingRunCount;
    const lifecycle = aggregateStatus({ totalRunCount, runs, omittedRunCount });
    const owner = evaluateOwnerReadiness(db, nowMs, evaluatedAt);
    const { status, statusReasons } = aggregateQualificationStatus({
      lifecycle: { totalRunCount, status: lifecycle.status, statusReasons: lifecycle.statusReasons },
      owner,
    });

    return {
      schema: V7_QUALIFICATION_EVIDENCE_SCHEMA,
      version: V7_QUALIFICATION_EVIDENCE_VERSION,
      readOnly: true,
      autoApply: false,
      scope: V7_QUALIFICATION_EVIDENCE_SCOPE,
      evaluatedAt,
      status,
      statusReasons,
      summary: {
        lifecycleRunCount: totalRunCount,
        evaluatedRunCount: runs.length,
        omittedRunCount,
        passingRunCount,
        blockedRunCount,
      },
      lifecycleRuns: runs,
      ownerReadiness: {
        wired: owner.wired,
        status: owner.status,
        statusReasons: [...owner.statusReasons],
        source: {
          key: V7_QUALIFICATION_STATE_KEY,
          schema: V7_QUALIFICATION_STATE_SCHEMA,
          statePresent: owner.statePresent,
          planCount: owner.planCount,
        },
        corruptionReason: owner.corruptionReason,
        verdict: owner.verdict,
        qualificationDays: owner.qualificationDays,
        defectRecordCount: owner.defectRecordCount,
        report: owner.report,
      },
      cores: coreDescriptors({
        lifecycleStatus: lifecycle.status,
        evaluatedRunCount: runs.length,
        passingRunCount,
        blockedRunCount,
        owner,
      }),
      gaps: gapsText(),
      limitations: [...V7_QUALIFICATION_EVIDENCE_LIMITATIONS],
      provenance: {
        schema: 'shall.v7QualificationEvidence.provenance.v1',
        source: 'persisted_v7_lifecycle_runs_and_qualification_state',
        store: 'workforce_settings',
        keyPrefix: LIFECYCLE_EVIDENCE_LIFECYCLE_KEY_PREFIX,
        integrationStateKey: 'v7.lifecycle.integration.state',
        ownerReadinessStateKey: V7_QUALIFICATION_STATE_KEY,
        ownerReadinessStateSchema: V7_QUALIFICATION_STATE_SCHEMA,
        clock: 'injected_runtime_clock',
        evaluatedAt,
        requestReads: [],
        maxRuns,
      },
    };
  };
}

const NO_STORE_HEADERS = Object.freeze({ 'cache-control': 'no-store' });
const EMPTY_HEADERS = Object.freeze({});

function result(status, body, headers = EMPTY_HEADERS) {
  return { status, headers, body };
}

function errorResult(status, code, message, headers = EMPTY_HEADERS) {
  return result(status, { error: message, code }, { ...NO_STORE_HEADERS, ...headers });
}

function jsonClone(value) {
  try {
    const text = JSON.stringify(value);
    if (typeof text !== 'string') return null;
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function validateSessionContext(authContext) {
  if (authContext === undefined || authContext === null) {
    return { error: errorResult(401, V7_QUALIFICATION_EVIDENCE_ERROR_CODES.authRequired, 'not signed in') };
  }
  if (!isRecord(authContext) || authContext.kind !== 'session') {
    return { error: errorResult(401, V7_QUALIFICATION_EVIDENCE_ERROR_CODES.authInvalid, 'invalid authentication context') };
  }
  const principal = authContext.principal;
  const session = authContext.session;
  if (!isRecord(principal) || !isRecord(session)
    || !isNonEmptyString(principal.userId) || !isNonEmptyString(principal.accountId)
    || (principal.status !== undefined && principal.status !== 'active')) {
    return { error: errorResult(401, V7_QUALIFICATION_EVIDENCE_ERROR_CODES.authInvalid, 'invalid authentication context') };
  }
  if (session.accountId !== undefined && session.accountId !== principal.accountId) {
    return { error: errorResult(401, V7_QUALIFICATION_EVIDENCE_ERROR_CODES.authInvalid, 'invalid authentication context') };
  }
  if (session.revokedAt !== undefined && session.revokedAt !== null) {
    return { error: errorResult(401, V7_QUALIFICATION_EVIDENCE_ERROR_CODES.authInvalid, 'invalid authentication context') };
  }
  return {
    actor: Object.freeze({
      source: 'verified_session',
      userId: principal.userId,
      accountId: principal.accountId,
    }),
  };
}

function isValidEvidenceBundle(bundle) {
  return isRecord(bundle)
    && bundle.schema === V7_QUALIFICATION_EVIDENCE_SCHEMA
    && bundle.version === V7_QUALIFICATION_EVIDENCE_VERSION
    && bundle.readOnly === true
    && bundle.autoApply === false
    && V7_QUALIFICATION_EVIDENCE_STATUSES.includes(bundle.status)
    && Array.isArray(bundle.lifecycleRuns)
    && Array.isArray(bundle.cores)
    && isRecord(bundle.summary)
    && Array.isArray(bundle.limitations);
}

function readFailureResult(error) {
  const code = isRecord(error) || error instanceof Error ? error.code : undefined;
  if (code === 'qualification_evidence/state_unavailable') {
    return errorResult(503, V7_QUALIFICATION_EVIDENCE_ERROR_CODES.stateUnavailable,
      'qualification evidence is unavailable: persisted lifecycle state could not be read');
  }
  if (code === 'qualification_evidence/invalid_clock') {
    return errorResult(500, V7_QUALIFICATION_EVIDENCE_ERROR_CODES.invalidConfiguration,
      'qualification evidence route is misconfigured');
  }
  return errorResult(500, V7_QUALIFICATION_EVIDENCE_ERROR_CODES.internalError,
    'qualification evidence route failed');
}

/**
 * Framework-free handler. Accepts only { method, authContext } from its
 * caller; readEvidence() is called with zero arguments so no request field
 * can select a run, clock, path, owner, status or input.
 */
export function createV7QualificationEvidenceRouteHandler(deps = {}) {
  if (!isRecord(deps)) throw new TypeError('qualification evidence route dependencies must be an object');
  const { readEvidence, isOwner } = deps;
  if (typeof readEvidence !== 'function') throw new TypeError('readEvidence must be a function');
  if (typeof isOwner !== 'function') throw new TypeError('isOwner must be a function');

  return async function handleQualificationEvidenceRequest(request = {}) {
    try {
      const requestRecord = isRecord(request) ? request : {};
      const auth = validateSessionContext(requestRecord.authContext);
      if (auth.error) return auth.error;

      let owner = false;
      try {
        owner = (await isOwner(requestRecord.authContext)) === true;
      } catch {
        return errorResult(500, V7_QUALIFICATION_EVIDENCE_ERROR_CODES.internalError,
          'qualification evidence route failed');
      }
      if (!owner) {
        return errorResult(403, V7_QUALIFICATION_EVIDENCE_ERROR_CODES.notOwner,
          'qualification evidence is restricted to the instance owner');
      }

      if (requestRecord.method !== V7_QUALIFICATION_EVIDENCE_ROUTE_METHOD) {
        return errorResult(405, V7_QUALIFICATION_EVIDENCE_ERROR_CODES.methodNotAllowed,
          'method not allowed; use GET', { allow: V7_QUALIFICATION_EVIDENCE_ROUTE_METHOD });
      }

      let bundle;
      try {
        bundle = await readEvidence();
      } catch (error) {
        return readFailureResult(error);
      }
      if (!isValidEvidenceBundle(bundle)) {
        return errorResult(500, V7_QUALIFICATION_EVIDENCE_ERROR_CODES.invalidReaderResult,
          'qualification evidence reader returned an invalid result');
      }

      const body = jsonClone({
        schema: V7_QUALIFICATION_EVIDENCE_ROUTE_RESPONSE_SCHEMA,
        version: V7_QUALIFICATION_EVIDENCE_ROUTE_VERSION,
        route: {
          method: V7_QUALIFICATION_EVIDENCE_ROUTE_METHOD,
          path: V7_QUALIFICATION_EVIDENCE_ROUTE_PATH,
        },
        readOnly: true,
        autoApply: false,
        actor: auth.actor,
        evidence: bundle,
      });
      if (body === null) {
        return errorResult(500, V7_QUALIFICATION_EVIDENCE_ERROR_CODES.invalidReaderResult,
          'qualification evidence reader returned an invalid result');
      }
      return result(200, body, NO_STORE_HEADERS);
    } catch {
      return errorResult(500, V7_QUALIFICATION_EVIDENCE_ERROR_CODES.internalError,
        'qualification evidence route failed');
    }
  };
}

/**
 * Thin Hono registration adapter. Registers `all` so an authenticated owner's
 * non-GET reaches the explicit 405/Allow: GET response; signed-out and
 * non-owner callers are already rejected by the central auth gate.
 *
 * deps: { db, now, isOwner } for the standard wiring, or { readEvidence, isOwner }.
 */
export function registerV7QualificationEvidenceRoute(app, deps = {}) {
  if (!app || typeof app.all !== 'function') {
    throw new TypeError('registerV7QualificationEvidenceRoute requires an app with all(path, handler)');
  }
  if (!isRecord(deps)) throw new TypeError('registerV7QualificationEvidenceRoute requires an options object');
  const readEvidence = typeof deps.readEvidence === 'function'
    ? deps.readEvidence
    : createV7QualificationEvidenceReader({
      db: deps.db,
      now: deps.now,
      ...(deps.maxRuns !== undefined ? { maxRuns: deps.maxRuns } : {}),
      ...(deps.inputsByRunId !== undefined ? { inputsByRunId: deps.inputsByRunId } : {}),
    });
  const handler = createV7QualificationEvidenceRouteHandler({
    readEvidence,
    isOwner: deps.isOwner,
  });
  app.all(V7_QUALIFICATION_EVIDENCE_ROUTE_PATH, async (c) => {
    const outcome = await handler({
      method: c.req.method,
      authContext: c.get('authContext') ?? null,
    });
    for (const [name, value] of Object.entries(outcome.headers)) c.header(name, value);
    return c.json(outcome.body, outcome.status);
  });
  return handler;
}
