// V10 QA-01 / SW-357-F2 — read-only qualification evidence status wiring.
//
// SW-357/F2 found that the pure qualification cores (evidenceGate,
// verificationDossier, ownerReadinessReport, permissionRehearsal, faultLab)
// and the lifecycleEvidenceAdapter were imported by tests only: no runtime
// module or route ever evaluated them. This module wires all five read-only
// cores to real persisted inputs and exposes an owner-only, read-only status
// surface:
//
//   lifecycleEvidenceAdapter -> evidenceGate   (persisted lifecycle runs)
//   composeOwnerReadinessReport                (verified persisted v7.1
//                                               qualification state: sealed
//                                               plans, qualified-interval
//                                               accounting, defect records)
//   evaluateVerificationDossier                (verified persisted sealed
//                                               dossier input bundle under
//                                               v7.qualification.dossier.v1)
//   evaluatePermissionRehearsal                (verified persisted permission
//                                               rehearsal input bundle under
//                                               v7.qualification.permissionRehearsal.v1)
//   evaluateFaultLabRun                        (verified persisted controlled-
//                                               failure input bundle under
//                                               v7.qualification.faultLab.v1)
//
//   GET /api/v1/v7/qualification/evidence
//
// Honest boundaries:
//   - read-only: SELECTs workforce_settings (`v7.lifecycle.run.<runId>`,
//     `v7.lifecycle.integration.state`, `v7.qualification.state.v1`,
//     `v7.qualification.dossier.v1`, `v7.qualification.permissionRehearsal.v1`,
//     `v7.qualification.faultLab.v1`) through the already-open db handle and
//     evaluates the pure cores. It never writes, dispatches, runs a test,
//     injects a fault, seeds a plan, approves a review, supplies missing facts
//     or closes findings.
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
//     verificationDossier is wired only when its exact persisted input bundle
//     exists, passes the strict schema + unkeyed canonical-JSON integrity
//     digest + sealed-plan validation, and evaluates through the pure core.
//     Raw JSON object member names are scanned for duplicates (at any depth,
//     after JSON string-escape decoding) before JSON.parse; ambiguous input is
//     blocked with corruptionReason input_duplicate_member, never last-wins.
//     permissionRehearsal is wired under the same strict rules from the
//     persisted v7.qualification.permissionRehearsal.v1 bundle (optional
//     sealed plan, observations, negative controls, live tests, live
//     authorizations). faultLab is wired under the same strict rules from the
//     persisted v7.qualification.faultLab.v1 bundle (sealed plan, injected
//     observations and negative controls). Absent/corrupt input stays
//     not_run/blocked and report:null. `pass` requires EVERY evaluated wired
//     core to pass AND all five wired cores to be evaluated: the lifecycle
//     evidenceGate (sealed
//     predeclaration, independent review, exact binding, recorded negative
//     controls, nothing omitted), the ownerReadinessReport (GO), the
//     verificationDossier (pure status verified + GO) and the
//     permissionRehearsal (pure verdict pass over the full sealed catalog:
//     all 68 catalog scenarios evaluated exactly once, no missing/extra/
//     duplicate scenario ids), and the faultLab (pure verdict pass over the
//     full sealed catalog: all 9 scenarios, all 9 invariants and all 31
//     critical criteria evaluated exactly once). Anything else is blocked.
//     This is not a release qualification.

import { createHash } from 'node:crypto';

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
  canonicalJson,
  evaluateVerificationDossier,
  validateVerificationDossierPlan,
  verifyVerificationDossierReport,
  VERIFICATION_DOSSIER_STATUSES,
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
  PERMISSION_REHEARSAL_MATRIX_SCHEMA,
  PERMISSION_REHEARSAL_SCENARIO_IDS,
  PERMISSION_REHEARSAL_SCENARIOS,
  PERMISSION_REHEARSAL_STATUSES,
  PERMISSION_REHEARSAL_VERSION,
  evaluatePermissionRehearsal,
  validatePermissionRehearsalPlan,
} from '../../../packages/shall-product/src/permissionRehearsal.js';
import {
  FAULT_LAB_CRITERION_STATUSES,
  FAULT_LAB_INVARIANT_IDS,
  FAULT_LAB_NEGATIVE_CONTROL_STATUSES,
  FAULT_LAB_REPORT_SCHEMA,
  FAULT_LAB_SCENARIO_IDS,
  FAULT_LAB_SCENARIO_STATUSES,
  FAULT_LAB_VERDICTS,
  FAULT_LAB_VERSION,
  evaluateFaultLabRun,
  getFaultLabCatalog,
  validateFaultLabPlan,
  verifyFaultLabReport,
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

/**
 * The only persisted input the verificationDossier core is evaluated from.
 * It is a single workforce_settings row (SELECT only); no production code in
 * this module writes or seeds it.
 */
export const V7_QUALIFICATION_DOSSIER_STATE_KEY = 'v7.qualification.dossier.v1';
export const V7_QUALIFICATION_DOSSIER_INPUT_SCHEMA = 'shall.v7QualificationDossierInput.v1';
export const V7_QUALIFICATION_DOSSIER_INPUT_VERSION = 1;

/** Strict top-level key set of the persisted dossier input bundle. */
export const V7_QUALIFICATION_DOSSIER_INPUT_KEYS = Object.freeze([
  'schema',
  'version',
  'plan',
  'candidate',
  'evidence',
  'attestations',
  'defects',
  'priorFindings',
  'priorGates',
  'digest',
]);

/**
 * The only persisted input the permissionRehearsal core is evaluated from.
 * It is a single workforce_settings row (SELECT only); no production code in
 * this module writes or seeds it.
 */
export const V7_QUALIFICATION_PERMISSION_REHEARSAL_STATE_KEY = 'v7.qualification.permissionRehearsal.v1';
export const V7_QUALIFICATION_PERMISSION_REHEARSAL_INPUT_SCHEMA = 'shall.v7QualificationPermissionRehearsalInput.v1';
export const V7_QUALIFICATION_PERMISSION_REHEARSAL_INPUT_VERSION = 1;

/**
 * Strict top-level key set of the persisted permission rehearsal input bundle.
 * `plan` is optional: the pure core evaluates the full sealed catalog when it
 * is absent, and a supplied plan must pass validatePermissionRehearsalPlan.
 */
export const V7_QUALIFICATION_PERMISSION_REHEARSAL_INPUT_KEYS = Object.freeze([
  'schema',
  'version',
  'plan',
  'observations',
  'negativeControls',
  'liveTests',
  'liveAuthorizations',
  'digest',
]);

/** Keys that must be present on every persisted permission rehearsal bundle. */
export const V7_QUALIFICATION_PERMISSION_REHEARSAL_REQUIRED_INPUT_KEYS = Object.freeze([
  'schema',
  'version',
  'observations',
  'negativeControls',
  'liveTests',
  'liveAuthorizations',
  'digest',
]);

/**
 * The only persisted input the faultLab core is evaluated from. It is a single
 * workforce_settings row (SELECT only); no production code in this module
 * writes or seeds it. The three pure-input keys are exactly the allowed input
 * keys of evaluateFaultLabRun: plan, observations and negativeControls.
 */
export const V7_QUALIFICATION_FAULT_LAB_STATE_KEY = 'v7.qualification.faultLab.v1';
export const V7_QUALIFICATION_FAULT_LAB_INPUT_SCHEMA = 'shall.v7QualificationFaultLabInput.v1';
export const V7_QUALIFICATION_FAULT_LAB_INPUT_VERSION = 1;

export const V7_QUALIFICATION_FAULT_LAB_INPUT_KEYS = Object.freeze([
  'schema',
  'version',
  'plan',
  'observations',
  'negativeControls',
  'digest',
]);

/** Every top-level key of a persisted fault lab bundle is required. */
export const V7_QUALIFICATION_FAULT_LAB_REQUIRED_INPUT_KEYS = Object.freeze([
  'schema',
  'version',
  'plan',
  'observations',
  'negativeControls',
  'digest',
]);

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

function countFaultLabCatalogCriteria() {
  try {
    const catalog = getFaultLabCatalog();
    let criteria = 0;
    let criticalCriteria = 0;
    for (const scenario of catalog.scenarios) {
      for (const criterion of scenario.criteria) {
        criteria += 1;
        if (criterion.critical === true) criticalCriteria += 1;
      }
    }
    return { criteria, criticalCriteria };
  } catch {
    return { criteria: null, criticalCriteria: null };
  }
}

const FAULT_LAB_CATALOG_COUNTS = countFaultLabCatalogCriteria();
const FAULT_LAB_CRITERIA_COUNT = FAULT_LAB_CATALOG_COUNTS.criteria;
const FAULT_LAB_CRITICAL_CRITERIA = FAULT_LAB_CATALOG_COUNTS.criticalCriteria;

/** Fixed, content-free limits that accompany every successful status report. */
export const V7_QUALIFICATION_EVIDENCE_LIMITATIONS = Object.freeze([
  'Read-only: evaluates persisted lifecycle records, the persisted v7.1 qualification state, the persisted sealed verification dossier input bundle, the persisted permission rehearsal input bundle and the persisted fault lab input bundle; it never writes, runs a test, dispatches work, injects a fault, seals a plan, approves a review, supplies missing facts or closes a finding.',
  'Wired cores: all five pure qualification cores are wired to persisted inputs and none is left unwired — lifecycleEvidenceAdapter -> evidenceGate over persisted lifecycle runs, ownerReadinessReport over the verified persisted v7.1 qualification state (sealed plans, qualified-interval accounting and persisted qualification defects), verificationDossier over the verified persisted sealed dossier input bundle (v7.qualification.dossier.v1: sealed plan, candidate binding, evidence, attestations, defects, prior findings, prior gates), permissionRehearsal over the verified persisted permission rehearsal input bundle (v7.qualification.permissionRehearsal.v1: optional sealed plan, observations, negative controls, live tests, live authorizations), and faultLab over the verified persisted fault lab input bundle (v7.qualification.faultLab.v1: sealed plan, injected observations and negative controls). This is NOT a QA-01, R04, R05 or R07 pass and it is not a release qualification.',
  'A lifecycle run reports pass only when the pure evidenceGate returns pass with zero adapter blockers for a sealed predeclaration, independently reviewed criterion evidence, the exact candidate binding and recorded negative controls. Missing facts stay missing: negative controls, dependencies/dataset binding facts and test versions are never invented.',
  'ownerReadinessReport is composed only from persisted qualification facts: elapsed qualification days (union of the qualified active intervals of completed runs) and recorded qualification defect severity/status. Build, provenance, test totals, help coverage/search, performance, scope verdicts, actions, rollback and evidence paths are not persisted by that runtime, stay missing (NO-GO) and are never invented; defect titles and details are never copied into this surface.',
  'A pass status requires every evaluated wired core to pass AND all five wired cores to be evaluated. A missing core evaluation, a NO-GO or LIMITED owner readiness report, a LIMITED/pending/NO-GO verification dossier, a fail/pending/blocked permission rehearsal, a permission rehearsal pass that does not cover the full sealed catalog, a fault lab fail or a fault lab pass that does not cover the full sealed catalog, or an unreadable source forces blocked. This is still a read-only status surface, never a qualification-pass claim.',
  `permissionRehearsal full-catalog coverage: a pure verdict pass satisfies this core only when all ${PERMISSION_REHEARSAL_SCENARIOS.length} sealed catalog scenarios were evaluated exactly once, with no missing, extra or duplicate scenario id. A valid sealed subset plan is still evaluated and reported honestly (wired true, its own verdict and counts), but its core status is blocked with permission_rehearsal_incomplete_coverage and the overall status can never pass. In the compact report, scenarioCount is the evaluated scope, catalogScenarios is ${PERMISSION_REHEARSAL_SCENARIOS.length}, coverageComplete says whether the two match the catalog exactly, and sizes.scenarios is always the catalog size, not the evaluated scope.`,
  `faultLab full-catalog coverage: a pure verdict pass satisfies this core only when all ${FAULT_LAB_SCENARIO_IDS.length} sealed catalog scenarios, all ${FAULT_LAB_INVARIANT_IDS.length} invariants and all ${FAULT_LAB_CRITICAL_CRITERIA} critical criteria were evaluated exactly once, with no missing, extra or duplicate scenario, criterion or invariant. A valid sealed subset plan is still evaluated and reported honestly (wired true, its own verdict and counts), but its core status is blocked with fault_lab_incomplete_coverage and the overall status can never pass. In the compact report, scenarioCount/criterionCount/invariantCount/criticalCriteriaCount are the evaluated scope, catalogScenarios/catalogCriteria/catalogInvariants/catalogCriticalCriteria are the sealed catalog sizes, coverageComplete says whether they match exactly, and sizes.scenarios is always the catalog size, not the evaluated scope.`,
  'verificationDossier is evaluated only from the exact persisted v7.qualification.dossier.v1 bundle after its strict schema, sealed plan and unkeyed SHA-256 canonical-JSON integrity digest are verified; raw duplicate JSON object member names at any nesting are rejected before evaluation (input_duplicate_member, never last-wins). There is no producer route or UI for that row yet; absent input is not_run and no request field can supply it. A LOCAL writer who can rewrite the row and recompute the digest is not detected.',
  'permissionRehearsal is evaluated only from the exact persisted v7.qualification.permissionRehearsal.v1 bundle after its strict schema, optional sealed plan and unkeyed SHA-256 canonical-JSON integrity digest are verified; raw duplicate JSON object member names at any nesting are rejected before evaluation (input_duplicate_member, never last-wins). A live observation is only a persisted claim, not a test performed by this route: no live test is executed and no authorization is granted. The pure core exports no report verifier or report digest, so the wiring checks report schema/verdict/count consistency and compares an unkeyed canonical-JSON sha256 of a deterministic replay at the same injected clock. There is no producer route or UI for that row yet; absent input is not_run and no request field can supply it. A LOCAL writer who can rewrite the row and recompute the digest is not detected.',
  'faultLab is evaluated only from the exact persisted v7.qualification.faultLab.v1 bundle (sealed plan, injected observations, injected negative controls) after its strict schema, sealed-plan validation and unkeyed SHA-256 canonical-JSON integrity digest are verified; raw duplicate JSON object member names at any nesting are rejected before evaluation (input_duplicate_member, never last-wins). No fault is injected, no scenario is run, no observation is recorded and no negative control is executed by this route: the bundle is only evaluated by the pure core. The wiring verifies the pure report digest, replays the same pure evaluation at the same injected clock and requires a byte-identical canonical report plus internally consistent verdict/count/status invariants. There is no producer route or UI for that row yet; absent input is not_run and no request field can supply it. A LOCAL writer who can rewrite the row and recompute the unkeyed digest is not detected.',
  'Negative controls, binding facts and test versions are not persisted by the lifecycle runtime, so a persisted run that lacks them stays blocked until server-side wiring supplies recorded facts; no HTTP request field can supply them.',
  'The route accepts no request-supplied inputs: query, header, body, path and actor fields are never read. Persisted state is evaluated with the injected runtime clock only.',
  'Owner-only requires a verified signed-in instance-owner session (the same contract as the other owner-only read routes): auth-unconfigured local mode receives 401 auth/not-signed-in.',
  'The lifecycle run listing is bounded to the newest 50 runs; any omitted run forces status blocked so an old pass cannot be shown as current evidence.',
  'The elapsed qualification days reported here are the persisted v7.1 qualification runtime accounting (qualified-interval union of completed runs); no other qualification time is reported and no real qualification day is claimed by this surface.',
  'Lifecycle records, qualification state, the verification dossier input bundle, the permission rehearsal input bundle and the fault lab input bundle are user-writable rows in the local SQLite store; the unkeyed SHA-256 seals detect internal inconsistency and tampering, not a local writer who rewrites the rows and recomputes the digest.',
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

const SHA256_DIGEST_RE = /^sha256:[0-9a-f]{64}$/;
const SAFE_DOSSIER_ERROR_CODE_RE = /^verificationDossier\/[a-z0-9-]{1,60}$/;

function safeDigest(value) {
  return typeof value === 'string' && SHA256_DIGEST_RE.test(value) ? value : null;
}

function safeDossierErrorCode(error) {
  const code = isRecord(error) || error instanceof Error ? error.code : undefined;
  return typeof code === 'string' && SAFE_DOSSIER_ERROR_CODE_RE.test(code) ? code : null;
}

/**
 * SHA-256 over the canonical JSON of the persisted dossier bundle without its
 * `digest` field. The pure core's canonicalJson sorts object keys, so the
 * digest is independent of the JSON text's key order. This is an unkeyed
 * integrity digest: it detects internal inconsistency and accidental drift,
 * not a local writer who can rewrite the row and recompute it.
 */
export function digestV7QualificationDossierInput(bundle) {
  if (!isRecord(bundle)) throw new TypeError('verification dossier input bundle must be an object');
  const payload = {};
  for (const key of Object.keys(bundle)) {
    if (key === 'digest') continue;
    payload[key] = bundle[key];
  }
  return `sha256:${createHash('sha256').update(canonicalJson(payload), 'utf8').digest('hex')}`;
}

/**
 * SHA-256 over the canonical JSON of the persisted permission rehearsal input
 * bundle without its `digest` field. Like the dossier digest this is unkeyed:
 * it detects internal inconsistency and accidental drift, not a local writer
 * who can rewrite the row and recompute it.
 */
export function digestV7QualificationPermissionRehearsalInput(bundle) {
  if (!isRecord(bundle)) throw new TypeError('permission rehearsal input bundle must be an object');
  const payload = {};
  for (const key of Object.keys(bundle)) {
    if (key === 'digest') continue;
    payload[key] = bundle[key];
  }
  return `sha256:${createHash('sha256').update(canonicalJson(payload), 'utf8').digest('hex')}`;
}

/**
 * Deterministic SHA-256 of the canonical JSON pure permissionRehearsal report.
 * The pure core exports no verify function and embeds no report digest, so
 * this unkeyed digest is the wiring's replay-integrity check and is never a
 * signature or an authorship proof.
 */
export function digestV7QualificationPermissionRehearsalReport(report) {
  if (!isRecord(report)) throw new TypeError('permission rehearsal report must be an object');
  return `sha256:${createHash('sha256').update(canonicalJson(report), 'utf8').digest('hex')}`;
}

/**
 * Bounded duplicate-member scanner for raw persisted dossier JSON. One
 * linear pass with an explicit stack (no recursion, no regex backtracking):
 * returns 'duplicate' for well-formed JSON that repeats an object member name
 * at any nesting depth, 'malformed' when the text is not JSON, and 'ok' for
 * well-formed JSON without duplicate member names.
 *
 * Member names are decoded as JSON strings before comparison, so escaped
 * spellings such as "\u0070lan" collide with "plan". Names are held only in
 * per-object Set values (never assigned onto an object), so a __proto__ name
 * cannot pollute any prototype. The scanner builds no parsed value and never
 * returns a member name or other raw content to its caller.
 *
 * The caller lets JSON.parse remain the syntax authority (malformed text maps
 * to the existing input_parse reason); a 'malformed' result is not trusted to
 * reject anything on its own, so valid JSON is never refused because the
 * scanner fell short.
 */
export function scanV7QualificationDossierInputJson(text) {
  if (typeof text !== 'string') return 'malformed';
  const n = text.length;
  let i = 0;
  let duplicateFound = false;
  const stack = [];

  const skipWs = () => {
    while (i < n) {
      const c = text.charCodeAt(i);
      if (c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d) i += 1;
      else break;
    }
  };

  const isDigit = (c) => c >= 0x30 && c <= 0x39;

  // text[i] must be '"'. Returns the decoded string, or null when malformed.
  const readString = () => {
    i += 1;
    let out = '';
    while (i < n) {
      const c = text.charCodeAt(i);
      if (c === 0x22) { i += 1; return out; }
      if (c === 0x5c) {
        i += 1;
        const e = text[i];
        if (e === '"') { out += '"'; i += 1; }
        else if (e === '\\') { out += '\\'; i += 1; }
        else if (e === '/') { out += '/'; i += 1; }
        else if (e === 'b') { out += '\b'; i += 1; }
        else if (e === 'f') { out += '\f'; i += 1; }
        else if (e === 'n') { out += '\n'; i += 1; }
        else if (e === 'r') { out += '\r'; i += 1; }
        else if (e === 't') { out += '\t'; i += 1; }
        else if (e === 'u') {
          const hex = text.slice(i + 1, i + 5);
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) return null;
          out += String.fromCharCode(parseInt(hex, 16));
          i += 5;
        } else return null;
      } else if (c < 0x20) {
        return null;
      } else {
        let j = i + 1;
        while (j < n) {
          const d = text.charCodeAt(j);
          if (d === 0x22 || d === 0x5c || d < 0x20) break;
          j += 1;
        }
        out += text.slice(i, j);
        i = j;
      }
    }
    return null;
  };

  const readNumber = () => {
    if (text[i] === '-') i += 1;
    if (i >= n) return false;
    if (text[i] === '0') {
      i += 1;
    } else if (text[i] >= '1' && text[i] <= '9') {
      i += 1;
      while (i < n && isDigit(text.charCodeAt(i))) i += 1;
    } else return false;
    if (i < n && text[i] === '.') {
      i += 1;
      if (i >= n || !isDigit(text.charCodeAt(i))) return false;
      while (i < n && isDigit(text.charCodeAt(i))) i += 1;
    }
    if (i < n && (text[i] === 'e' || text[i] === 'E')) {
      i += 1;
      if (i < n && (text[i] === '+' || text[i] === '-')) i += 1;
      if (i >= n || !isDigit(text.charCodeAt(i))) return false;
      while (i < n && isDigit(text.charCodeAt(i))) i += 1;
    }
    return true;
  };

  // Consumes one JSON value at text[i] (leading whitespace already skipped).
  // Container values push a frame that the main loop completes.
  const beginValue = () => {
    if (i >= n) return false;
    const c = text.charCodeAt(i);
    if (c === 0x7b) {
      i += 1;
      stack.push({ kind: 'object', keys: new Set(), after: false });
      return true;
    }
    if (c === 0x5b) {
      i += 1;
      stack.push({ kind: 'array', after: false });
      return true;
    }
    if (c === 0x22) return readString() !== null;
    if (c === 0x2d || isDigit(c)) return readNumber();
    if (text.startsWith('true', i)) { i += 4; return true; }
    if (text.startsWith('false', i)) { i += 5; return true; }
    if (text.startsWith('null', i)) { i += 4; return true; }
    return false;
  };

  skipWs();
  if (!beginValue()) return 'malformed';

  while (stack.length > 0) {
    const frame = stack[stack.length - 1];
    skipWs();
    if (frame.kind === 'array') {
      if (!frame.after) {
        if (text[i] === ']') { i += 1; stack.pop(); continue; }
        frame.after = true;
        if (!beginValue()) return 'malformed';
        continue;
      }
      if (text[i] === ',') {
        i += 1;
        skipWs();
        if (!beginValue()) return 'malformed';
        continue;
      }
      if (text[i] === ']') { i += 1; stack.pop(); continue; }
      return 'malformed';
    }
    if (!frame.after) {
      if (text[i] === '}') { i += 1; stack.pop(); continue; }
      if (text[i] !== '"') return 'malformed';
      const key = readString();
      if (key === null) return 'malformed';
      if (frame.keys.has(key)) duplicateFound = true;
      else frame.keys.add(key);
      skipWs();
      if (text[i] !== ':') return 'malformed';
      i += 1;
      skipWs();
      frame.after = true;
      if (!beginValue()) return 'malformed';
      continue;
    }
    if (text[i] === ',') {
      i += 1;
      skipWs();
      if (text[i] !== '"') return 'malformed';
      const key = readString();
      if (key === null) return 'malformed';
      if (frame.keys.has(key)) duplicateFound = true;
      else frame.keys.add(key);
      skipWs();
      if (text[i] !== ':') return 'malformed';
      i += 1;
      skipWs();
      if (!beginValue()) return 'malformed';
      continue;
    }
    if (text[i] === '}') { i += 1; stack.pop(); continue; }
    return 'malformed';
  }
  skipWs();
  if (i !== n) return 'malformed';
  return duplicateFound ? 'duplicate' : 'ok';
}

function countOrNull(value) {
  return Number.isInteger(value) && value >= 0 ? value : null;
}

/** Compact, content-free view of a verified verificationDossier report. */
function summarizeVerificationDossierReport(report, reportVerified) {
  const counts = isRecord(report.counts) ? report.counts : {};
  const scopesByStatus = isRecord(counts.scopesByStatus) ? counts.scopesByStatus : {};
  const scopesByVerdict = isRecord(counts.scopesByVerdict) ? counts.scopesByVerdict : {};
  return {
    schema: typeof report.schema === 'string' ? report.schema : null,
    version: Number.isInteger(report.version) ? report.version : null,
    planDigest: safeDigest(report.planDigest),
    digest: safeDigest(report.digest),
    reportVerified: reportVerified === true,
    evaluatedAt: isoOrNull(report.evaluatedAt),
    status: VERIFICATION_DOSSIER_STATUSES.includes(report.status) ? report.status : null,
    verdict: VERIFICATION_DOSSIER_VERDICTS.includes(report.verdict) ? report.verdict : null,
    kiorlyAccessAuthorized: report.kiorlyAccessAuthorized === true,
    blockerCount: Array.isArray(report.blockers) ? report.blockers.length : 0,
    blockerCodes: safeReportCodes(Array.isArray(report.blockers) ? report.blockers.map((item) => item?.code) : []),
    pendingCount: Array.isArray(report.pending) ? report.pending.length : 0,
    pendingCodes: safeReportCodes(Array.isArray(report.pending) ? report.pending.map((item) => item?.code) : []),
    counts: {
      scopes: countOrNull(counts.scopes),
      scopesByStatus: {
        pending: countOrNull(scopesByStatus.pending),
        blocked: countOrNull(scopesByStatus.blocked),
        limited: countOrNull(scopesByStatus.limited),
        verified: countOrNull(scopesByStatus.verified),
      },
      scopesByVerdict: {
        'NO-GO': countOrNull(scopesByVerdict['NO-GO']),
        LIMITED: countOrNull(scopesByVerdict.LIMITED),
        GO: countOrNull(scopesByVerdict.GO),
      },
      areasRequired: countOrNull(counts.areasRequired),
      areasVerified: countOrNull(counts.areasVerified),
      areasPending: countOrNull(counts.areasPending),
      areasBlocked: countOrNull(counts.areasBlocked),
      evidenceRecords: countOrNull(counts.evidenceRecords),
      acceptedEvidenceRecords: countOrNull(counts.acceptedEvidenceRecords),
      attestations: countOrNull(counts.attestations),
      acceptedAttestations: countOrNull(counts.acceptedAttestations),
      rejectedAttestations: countOrNull(counts.rejectedAttestations),
      blockers: countOrNull(counts.blockers),
      pending: countOrNull(counts.pending),
      defects: countOrNull(counts.defects),
      openDefects: countOrNull(counts.openDefects),
      blockingDefects: countOrNull(counts.blockingDefects),
      priorFindings: countOrNull(counts.priorFindings),
      requiredPriorFindings: countOrNull(counts.requiredPriorFindings),
      satisfiedPriorFindings: countOrNull(counts.satisfiedPriorFindings),
      blockingPriorFindings: countOrNull(counts.blockingPriorFindings),
      priorGates: countOrNull(counts.priorGates),
      appliedPriorGates: countOrNull(counts.appliedPriorGates),
    },
  };
}

/**
 * Evaluate verificationDossier from the single persisted bundle at
 * v7.qualification.dossier.v1 only. The request has no input path here:
 * malformed/corrupt input is blocked with a fixed corruptionReason and
 * report:null, and the row is never rewritten, repaired or reset.
 */
function evaluateVerificationDossierWired(db, nowMs) {
  const base = {
    wired: false,
    status: 'not_run',
    statusReasons: ['no_verification_dossier_input'],
    reportStatus: null,
    verdict: null,
    report: null,
    inputPresent: false,
    inputDigest: null,
    inputIntegrityVerified: false,
    corruptionReason: null,
    evaluationErrorCode: null,
  };
  const blocked = (present, corruptionReason, statusReason, fields = {}) => ({
    ...present,
    status: 'blocked',
    statusReasons: [statusReason],
    reportStatus: null,
    verdict: null,
    report: null,
    corruptionReason,
    ...fields,
  });

  let row;
  try {
    row = db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?')
      .get(V7_QUALIFICATION_DOSSIER_STATE_KEY);
  } catch {
    return blocked(base, 'state_unreadable', 'verification_dossier_unreadable');
  }
  if (row === undefined || row === null) return base;
  const present = { ...base, inputPresent: true };

  if (typeof row.value_json !== 'string') {
    return blocked(present, 'input_parse', 'verification_dossier_unreadable');
  }
  let bundle;
  // W646-O1 fix: JSON.parse silently keeps the last of duplicate raw member
  // names. Scan the exact persisted text first (decoded names, any depth) and
  // fail closed on ambiguity before any schema/digest/evaluation work.
  // Malformed text falls through to JSON.parse and stays input_parse.
  if (scanV7QualificationDossierInputJson(row.value_json) === 'duplicate') {
    return blocked(present, 'input_duplicate_member', 'verification_dossier_unreadable');
  }
  try { bundle = JSON.parse(row.value_json); } catch {
    return blocked(present, 'input_parse', 'verification_dossier_unreadable');
  }
  if (!isRecord(bundle)) {
    return blocked(present, 'input_schema', 'verification_dossier_unreadable');
  }
  const keys = Object.keys(bundle);
  if (keys.some((key) => !V7_QUALIFICATION_DOSSIER_INPUT_KEYS.includes(key))) {
    return blocked(present, 'input_schema', 'verification_dossier_unreadable');
  }
  for (const key of V7_QUALIFICATION_DOSSIER_INPUT_KEYS) {
    if (key === 'digest') continue;
    if (!Object.prototype.hasOwnProperty.call(bundle, key)) {
      return blocked(present, 'input_schema', 'verification_dossier_unreadable');
    }
  }
  if (bundle.schema !== V7_QUALIFICATION_DOSSIER_INPUT_SCHEMA
    || bundle.version !== V7_QUALIFICATION_DOSSIER_INPUT_VERSION
    || !isRecord(bundle.plan)
    || !isRecord(bundle.candidate)
    || !Array.isArray(bundle.evidence)
    || !Array.isArray(bundle.attestations)
    || !Array.isArray(bundle.defects)
    || !Array.isArray(bundle.priorFindings)
    || !Array.isArray(bundle.priorGates)) {
    return blocked(present, 'input_schema', 'verification_dossier_unreadable');
  }

  const statedDigest = safeDigest(bundle.digest);
  if (statedDigest === null) {
    return blocked(present, 'input_digest', 'verification_dossier_unreadable');
  }
  let expectedDigest;
  try { expectedDigest = digestV7QualificationDossierInput(bundle); } catch {
    return blocked(present, 'input_schema', 'verification_dossier_unreadable', { inputDigest: statedDigest });
  }
  if (expectedDigest !== statedDigest) {
    return blocked(present, 'input_digest_mismatch', 'verification_dossier_unreadable', { inputDigest: statedDigest });
  }

  try {
    validateVerificationDossierPlan(bundle.plan);
  } catch (error) {
    return blocked(present, 'plan_invalid', 'verification_dossier_unreadable', {
      inputDigest: statedDigest,
      inputIntegrityVerified: true,
      evaluationErrorCode: safeDossierErrorCode(error),
    });
  }

  let report;
  try {
    report = evaluateVerificationDossier({
      plan: bundle.plan,
      candidate: bundle.candidate,
      evidence: bundle.evidence,
      attestations: bundle.attestations,
      defects: bundle.defects,
      priorFindings: bundle.priorFindings,
      priorGates: bundle.priorGates,
    }, { now: nowMs });
  } catch (error) {
    return blocked(present, 'evaluate_failed', 'verification_dossier_evaluation_failed', {
      inputDigest: statedDigest,
      inputIntegrityVerified: true,
      evaluationErrorCode: safeDossierErrorCode(error),
    });
  }

  let verification = null;
  try { verification = verifyVerificationDossierReport(report); } catch { verification = null; }
  if (!isRecord(report) || !isRecord(verification) || verification.valid !== true) {
    return blocked(present, 'report_unverified', 'verification_dossier_report_unverified', {
      inputDigest: statedDigest,
      inputIntegrityVerified: true,
    });
  }

  const reportStatus = VERIFICATION_DOSSIER_STATUSES.includes(report.status) ? report.status : null;
  const verdict = VERIFICATION_DOSSIER_VERDICTS.includes(report.verdict) ? report.verdict : null;
  const passed = reportStatus === 'verified' && verdict === 'GO';
  let statusReasons;
  if (passed) statusReasons = [];
  else if (reportStatus === 'limited') statusReasons = ['verification_dossier_limited'];
  else if (reportStatus === 'pending') statusReasons = ['verification_dossier_pending'];
  else statusReasons = ['verification_dossier_no_go'];

  return {
    wired: true,
    status: passed ? 'pass' : 'blocked',
    statusReasons,
    reportStatus,
    verdict,
    report: summarizeVerificationDossierReport(report, true),
    inputPresent: true,
    inputDigest: statedDigest,
    inputIntegrityVerified: true,
    corruptionReason: null,
    evaluationErrorCode: null,
  };
}

const SAFE_PERMISSION_REHEARSAL_ERROR_CODE_RE = /^permissionRehearsal\/[a-z0-9-]{1,60}$/;

function safePermissionRehearsalErrorCode(error) {
  const code = isRecord(error) || error instanceof Error ? error.code : undefined;
  return typeof code === 'string' && SAFE_PERMISSION_REHEARSAL_ERROR_CODE_RE.test(code) ? code : null;
}

const PERMISSION_REHEARSAL_SUMMARY_COUNT_KEYS = Object.freeze([
  'total',
  'passed',
  'failed',
  'pending',
  'blocked',
  'criticalTotal',
  'criticalPassed',
  'criticalFailed',
  'criticalPending',
  'criticalBlocked',
  'liveTestsPending',
  'liveTestsBlocked',
]);

/**
 * The pure permissionRehearsal core exports no verify* function and embeds no
 * report digest. The wiring therefore checks the report's own schema, verdict
 * and count consistency, then compares an unkeyed sha256 over the canonical
 * JSON of a deterministic replay at the same injected clock. This proves
 * internal consistency only; it is not a signature or an authorship proof.
 */
function verifyPermissionRehearsalReportIntegrity(report, replay) {
  try {
    if (!isRecord(report) || !isRecord(replay)) return null;
    if (report.schema !== PERMISSION_REHEARSAL_REPORT_SCHEMA
      || report.version !== PERMISSION_REHEARSAL_VERSION
      || replay.schema !== PERMISSION_REHEARSAL_REPORT_SCHEMA
      || replay.version !== PERMISSION_REHEARSAL_VERSION) return null;
    if (!PERMISSION_REHEARSAL_STATUSES.includes(report.verdict)) return null;
    if (!isRecord(report.aggregate) || report.aggregate.verdict !== report.verdict) return null;
    if (report.ok !== (report.verdict === 'pass') || report.aggregate.ok !== report.ok) return null;
    if (report.criticalFailure !== report.aggregate.criticalFailure) return null;
    if (!Array.isArray(report.scenarios) || !Array.isArray(report.failures)
      || !Array.isArray(report.pending) || !isRecord(report.summary)) return null;

    const counts = { pass: 0, fail: 0, pending: 0, blocked: 0 };
    const critical = { pass: 0, fail: 0, pending: 0, blocked: 0 };
    let criticalTotal = 0;
    let liveTestsPending = 0;
    let liveTestsBlocked = 0;
    for (const scenario of report.scenarios) {
      if (!isRecord(scenario) || !PERMISSION_REHEARSAL_STATUSES.includes(scenario.status)) return null;
      counts[scenario.status] += 1;
      if (scenario.critical === true) {
        criticalTotal += 1;
        critical[scenario.status] += 1;
      }
      const disposition = isRecord(scenario.liveTestDisposition) ? scenario.liveTestDisposition.status : null;
      if (disposition === 'pending') liveTestsPending += 1;
      else if (disposition === 'blocked') liveTestsBlocked += 1;
    }

    const summary = report.summary;
    if (summary.total !== report.scenarios.length
      || summary.passed !== counts.pass
      || summary.failed !== counts.fail
      || summary.pending !== counts.pending
      || summary.blocked !== counts.blocked
      || summary.criticalTotal !== criticalTotal
      || summary.criticalPassed !== critical.pass
      || summary.criticalFailed !== critical.fail
      || summary.criticalPending !== critical.pending
      || summary.criticalBlocked !== critical.blocked
      || summary.liveTestsPending !== liveTestsPending
      || summary.liveTestsBlocked !== liveTestsBlocked) return null;

    const expectedVerdict = report.failures.length > 0 ? 'fail'
      : counts.blocked > 0 ? 'blocked'
        : counts.pending > 0 ? 'pending'
          : 'pass';
    if (report.verdict !== expectedVerdict) return null;

    const digest = digestV7QualificationPermissionRehearsalReport(report);
    const replayDigest = digestV7QualificationPermissionRehearsalReport(replay);
    if (digest !== replayDigest) return null;
    return { valid: true, digest };
  } catch {
    return null;
  }
}

/**
 * Full-catalog coverage of a pure permissionRehearsal report. The pure core
 * accepts a sealed subset plan, so `verdict: 'pass'` alone does not mean the
 * sealed 68-scenario catalog was evaluated. Coverage is derived only from the
 * evaluated scenario ids on the verified report (never trusted from input):
 * every catalog id exactly once, with no missing, extra or duplicate id.
 */
function permissionRehearsalCoverage(report) {
  const catalog = PERMISSION_REHEARSAL_SCENARIO_IDS;
  const catalogIds = new Set(catalog);
  const scenarios = Array.isArray(report?.scenarios) ? report.scenarios : [];
  const seen = new Set();
  let duplicateScenarioCount = 0;
  let unexpectedScenarioCount = 0;
  for (const scenario of scenarios) {
    const id = isRecord(scenario) ? scenario.scenarioId : null;
    if (typeof id !== 'string' || !catalogIds.has(id)) {
      unexpectedScenarioCount += 1;
      continue;
    }
    if (seen.has(id)) {
      duplicateScenarioCount += 1;
      continue;
    }
    seen.add(id);
  }
  const missingCatalogScenarioCount = catalog.length - seen.size;
  const scenarioCount = scenarios.length;
  return {
    catalogScenarios: catalog.length,
    scenarioCount,
    coverageComplete: scenarioCount === catalog.length
      && missingCatalogScenarioCount === 0
      && unexpectedScenarioCount === 0
      && duplicateScenarioCount === 0,
    missingCatalogScenarioCount,
    unexpectedScenarioCount,
    duplicateScenarioCount,
  };
}

/** Compact, content-free view of a verified permissionRehearsal report. */
function summarizePermissionRehearsalReport(report, reportDigest, coverage = permissionRehearsalCoverage(report)) {
  const summary = isRecord(report.summary) ? report.summary : {};
  const failures = Array.isArray(report.failures) ? report.failures : [];
  const pending = Array.isArray(report.pending) ? report.pending : [];
  const liveTests = isRecord(report.liveTests) ? report.liveTests : {};
  const scenarioIds = (list) => safeReportCodes(Array.isArray(list) ? list : []);
  const counts = {};
  for (const key of PERMISSION_REHEARSAL_SUMMARY_COUNT_KEYS) counts[key] = countOrNull(summary[key]);
  return {
    schema: report.schema === PERMISSION_REHEARSAL_REPORT_SCHEMA ? report.schema : null,
    version: report.version === PERMISSION_REHEARSAL_VERSION ? report.version : null,
    matrixSchema: report.matrixSchema === PERMISSION_REHEARSAL_MATRIX_SCHEMA ? report.matrixSchema : null,
    planDigest: safeDigest(report.planDigest),
    digest: safeDigest(reportDigest),
    reportVerified: true,
    evaluatedAt: isoOrNull(report.evaluatedAt),
    verdict: PERMISSION_REHEARSAL_STATUSES.includes(report.verdict) ? report.verdict : null,
    ok: report.ok === true,
    criticalFailure: report.criticalFailure === true,
    scenarioCount: coverage.scenarioCount,
    catalogScenarios: coverage.catalogScenarios,
    coverageComplete: coverage.coverageComplete,
    missingCatalogScenarioCount: coverage.missingCatalogScenarioCount,
    unexpectedScenarioCount: coverage.unexpectedScenarioCount,
    duplicateScenarioCount: coverage.duplicateScenarioCount,
    summary: counts,
    failureCount: failures.length,
    failureCodes: safeReportCodes(failures.map((item) => item?.code)),
    pendingCount: pending.length,
    pendingCodes: safeReportCodes(pending.map((item) => item?.code)),
    liveTests: {
      pendingCount: countOrNull(summary.liveTestsPending),
      blockedCount: countOrNull(summary.liveTestsBlocked),
      pendingScenarioIds: scenarioIds(liveTests.pending),
      blockedScenarioIds: scenarioIds(liveTests.blocked),
    },
  };
}

/**
 * Evaluate permissionRehearsal from the single persisted bundle at
 * v7.qualification.permissionRehearsal.v1 only. There is no request input
 * path: malformed/corrupt input is blocked with a fixed corruptionReason and
 * report:null, and the row is never rewritten, repaired or reset. A live
 * observation in the bundle is a persisted claim; this route runs no live
 * test and grants no authorization.
 */
function evaluatePermissionRehearsalWired(db, nowMs) {
  const base = {
    wired: false,
    status: 'not_run',
    statusReasons: ['no_permission_rehearsal_input'],
    reportStatus: null,
    verdict: null,
    report: null,
    inputPresent: false,
    inputDigest: null,
    inputIntegrityVerified: false,
    corruptionReason: null,
    evaluationErrorCode: null,
    coverageComplete: null,
    catalogScenarios: PERMISSION_REHEARSAL_SCENARIO_IDS.length,
    scenarioCount: null,
    missingCatalogScenarioCount: null,
    unexpectedScenarioCount: null,
    duplicateScenarioCount: null,
  };
  const blocked = (present, corruptionReason, statusReason, fields = {}) => ({
    ...present,
    status: 'blocked',
    statusReasons: [statusReason],
    reportStatus: null,
    verdict: null,
    report: null,
    corruptionReason,
    ...fields,
  });

  let row;
  try {
    row = db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?')
      .get(V7_QUALIFICATION_PERMISSION_REHEARSAL_STATE_KEY);
  } catch {
    return blocked(base, 'state_unreadable', 'permission_rehearsal_unreadable');
  }
  if (row === undefined || row === null) return base;
  const present = { ...base, inputPresent: true };

  if (typeof row.value_json !== 'string') {
    return blocked(present, 'input_parse', 'permission_rehearsal_unreadable');
  }
  let bundle;
  // Reuse the bounded duplicate-member scanner before JSON.parse. JSON.parse
  // keeps the last of repeated raw member names; fail closed on ambiguity.
  if (scanV7QualificationDossierInputJson(row.value_json) === 'duplicate') {
    return blocked(present, 'input_duplicate_member', 'permission_rehearsal_unreadable');
  }
  try { bundle = JSON.parse(row.value_json); } catch {
    return blocked(present, 'input_parse', 'permission_rehearsal_unreadable');
  }
  if (!isRecord(bundle)) {
    return blocked(present, 'input_schema', 'permission_rehearsal_unreadable');
  }
  const keys = Object.keys(bundle);
  if (keys.some((key) => !V7_QUALIFICATION_PERMISSION_REHEARSAL_INPUT_KEYS.includes(key))) {
    return blocked(present, 'input_schema', 'permission_rehearsal_unreadable');
  }
  for (const key of V7_QUALIFICATION_PERMISSION_REHEARSAL_REQUIRED_INPUT_KEYS) {
    // A missing digest is its own fixed reason (input_digest), matching the
    // dossier wiring's error precedence.
    if (key === 'digest') continue;
    if (!Object.prototype.hasOwnProperty.call(bundle, key)) {
      return blocked(present, 'input_schema', 'permission_rehearsal_unreadable');
    }
  }
  const hasPlan = Object.prototype.hasOwnProperty.call(bundle, 'plan');
  if (bundle.schema !== V7_QUALIFICATION_PERMISSION_REHEARSAL_INPUT_SCHEMA
    || bundle.version !== V7_QUALIFICATION_PERMISSION_REHEARSAL_INPUT_VERSION
    || (hasPlan && !isRecord(bundle.plan))
    || !Array.isArray(bundle.observations)
    || !Array.isArray(bundle.negativeControls)
    || !Array.isArray(bundle.liveTests)
    || !Array.isArray(bundle.liveAuthorizations)) {
    return blocked(present, 'input_schema', 'permission_rehearsal_unreadable');
  }

  const statedDigest = safeDigest(bundle.digest);
  if (statedDigest === null) {
    return blocked(present, 'input_digest', 'permission_rehearsal_unreadable');
  }
  let expectedDigest;
  try { expectedDigest = digestV7QualificationPermissionRehearsalInput(bundle); } catch {
    return blocked(present, 'input_schema', 'permission_rehearsal_unreadable', { inputDigest: statedDigest });
  }
  if (expectedDigest !== statedDigest) {
    return blocked(present, 'input_digest_mismatch', 'permission_rehearsal_unreadable', { inputDigest: statedDigest });
  }

  if (hasPlan) {
    try {
      validatePermissionRehearsalPlan(bundle.plan);
    } catch (error) {
      return blocked(present, 'plan_invalid', 'permission_rehearsal_unreadable', {
        inputDigest: statedDigest,
        inputIntegrityVerified: true,
        evaluationErrorCode: safePermissionRehearsalErrorCode(error),
      });
    }
  }

  // Copy only the fields evaluatePermissionRehearsal accepts from the bundle
  // (never schema/version/digest). Omit plan when absent so the pure core
  // evaluates the full sealed catalog.
  const pureInput = {
    observations: bundle.observations,
    negativeControls: bundle.negativeControls,
    liveTests: bundle.liveTests,
    liveAuthorizations: bundle.liveAuthorizations,
  };
  if (hasPlan) pureInput.plan = bundle.plan;

  let report;
  try {
    report = evaluatePermissionRehearsal(pureInput, { now: nowMs });
  } catch (error) {
    return blocked(present, 'evaluate_failed', 'permission_rehearsal_evaluation_failed', {
      inputDigest: statedDigest,
      inputIntegrityVerified: true,
      evaluationErrorCode: safePermissionRehearsalErrorCode(error),
    });
  }

  let verification = null;
  try {
    const replay = evaluatePermissionRehearsal(pureInput, { now: nowMs });
    verification = verifyPermissionRehearsalReportIntegrity(report, replay);
  } catch {
    verification = null;
  }
  if (!isRecord(verification) || verification.valid !== true) {
    return blocked(present, 'report_unverified', 'permission_rehearsal_report_unverified', {
      inputDigest: statedDigest,
      inputIntegrityVerified: true,
    });
  }

  const coverage = permissionRehearsalCoverage(report);
  const reportStatus = PERMISSION_REHEARSAL_STATUSES.includes(report.verdict) ? report.verdict : null;
  const verdict = reportStatus;
  const passed = verdict === 'pass' && coverage.coverageComplete;
  let statusReasons;
  if (passed) statusReasons = [];
  else if (verdict === 'fail') statusReasons = ['permission_rehearsal_failed'];
  else if (verdict === 'pending') statusReasons = ['permission_rehearsal_pending'];
  else if (verdict === 'blocked') statusReasons = ['permission_rehearsal_blocked'];
  else if (verdict === 'pass') statusReasons = ['permission_rehearsal_incomplete_coverage'];
  else statusReasons = ['permission_rehearsal_report_unverified'];

  return {
    wired: true,
    status: passed ? 'pass' : 'blocked',
    statusReasons,
    reportStatus,
    verdict,
    report: summarizePermissionRehearsalReport(report, verification.digest, coverage),
    inputPresent: true,
    inputDigest: statedDigest,
    inputIntegrityVerified: true,
    corruptionReason: null,
    evaluationErrorCode: null,
    coverageComplete: coverage.coverageComplete,
    catalogScenarios: coverage.catalogScenarios,
    scenarioCount: coverage.scenarioCount,
    missingCatalogScenarioCount: coverage.missingCatalogScenarioCount,
    unexpectedScenarioCount: coverage.unexpectedScenarioCount,
    duplicateScenarioCount: coverage.duplicateScenarioCount,
  };
}

const SAFE_FAULT_LAB_ERROR_CODE_RE = /^faultLab\/[a-z0-9-]{1,60}$/;

function safeFaultLabErrorCode(error) {
  const code = isRecord(error) || error instanceof Error ? error.code : undefined;
  return typeof code === 'string' && SAFE_FAULT_LAB_ERROR_CODE_RE.test(code) ? code : null;
}

function safeFaultLabCodes(values) {
  if (!Array.isArray(values)) return [];
  return uniqueSorted(values.filter((value) => typeof value === 'string' && SAFE_FAULT_LAB_ERROR_CODE_RE.test(value)));
}

const FAULT_LAB_SUMMARY_COUNT_KEYS = Object.freeze([
  'scenarios',
  'scenariosPassed',
  'scenariosFailed',
  'scenariosBlocked',
  'criteria',
  'criteriaPassed',
  'criteriaFailed',
  'criteriaMissing',
  'criteriaBlocked',
  'criticalCriteria',
  'observations',
  'negativeControls',
  'negativeControlsRequired',
  'negativeControlsDetected',
  'negativeControlsMissing',
  'negativeControlsMissed',
]);

/**
 * SHA-256 over the canonical JSON of the persisted fault lab input bundle
 * without its `digest` field. This is an unkeyed integrity digest: it detects
 * internal inconsistency and accidental drift, not a local writer who can
 * rewrite the row and recompute it.
 */
export function digestV7QualificationFaultLabInput(bundle) {
  if (!isRecord(bundle)) throw new TypeError('fault lab input bundle must be an object');
  const payload = {};
  for (const key of Object.keys(bundle)) {
    if (key === 'digest') continue;
    payload[key] = bundle[key];
  }
  return `sha256:${createHash('sha256').update(canonicalJson(payload), 'utf8').digest('hex')}`;
}

/**
 * Full sealed-catalog coverage of a pure faultLab report. The pure core
 * accepts a sealed subset plan, so `verdict: 'pass'` alone does not mean the
 * sealed catalog was evaluated. Coverage is derived only from the criteria
 * present on the verified report: every catalog scenario once, every
 * (scenarioId, criterionId) pair exactly once, all catalog invariant ids and
 * all critical criteria. The catalog, not the report, defines what is expected.
 */
function faultLabCoverage(report) {
  const catalog = getFaultLabCatalog();
  const catalogScenarioIds = new Set(FAULT_LAB_SCENARIO_IDS);
  const catalogInvariantIds = new Set(FAULT_LAB_INVARIANT_IDS);
  const expectedCriteriaByScenario = new Map(catalog.scenarios.map((scenario) => [
    scenario.scenarioId,
    new Set(scenario.criteria.map((criterion) => criterion.criterionId)),
  ]));
  const scenarios = Array.isArray(report?.scenarios) ? report.scenarios : [];
  const seenScenarios = new Set();
  const seenCriteria = new Set();
  const seenInvariants = new Set();
  let unexpectedScenarioCount = 0;
  let duplicateScenarioCount = 0;
  let unexpectedCriterionCount = 0;
  let duplicateCriterionCount = 0;
  let criterionCount = 0;
  let criticalCriteriaCount = 0;
  let catalogCriteria = 0;
  let catalogCriticalCriteria = 0;
  for (const scenario of catalog.scenarios) {
    for (const criterion of scenario.criteria) {
      catalogCriteria += 1;
      if (criterion.critical === true) catalogCriticalCriteria += 1;
    }
  }
  for (const scenario of scenarios) {
    const scenarioId = isRecord(scenario) ? scenario.scenarioId : null;
    const knownScenario = typeof scenarioId === 'string' && catalogScenarioIds.has(scenarioId);
    if (!knownScenario) unexpectedScenarioCount += 1;
    else if (seenScenarios.has(scenarioId)) duplicateScenarioCount += 1;
    else seenScenarios.add(scenarioId);
    const criteria = isRecord(scenario) && Array.isArray(scenario.criteria) ? scenario.criteria : [];
    const expectedCriteria = knownScenario
      ? expectedCriteriaByScenario.get(scenarioId)
      : null;
    for (const criterion of criteria) {
      criterionCount += 1;
      const criterionId = isRecord(criterion) ? criterion.criterionId : null;
      const invariant = isRecord(criterion) ? criterion.invariant : null;
      if (isRecord(criterion) && criterion.critical === true) criticalCriteriaCount += 1;
      if (expectedCriteria !== null && typeof criterionId === 'string'
        && expectedCriteria.has(criterionId)) {
        const key = `${scenarioId}\u0000${criterionId}`;
        if (seenCriteria.has(key)) duplicateCriterionCount += 1;
        else seenCriteria.add(key);
        if (typeof invariant === 'string' && catalogInvariantIds.has(invariant)) seenInvariants.add(invariant);
      } else {
        unexpectedCriterionCount += 1;
      }
    }
  }
  const missingCatalogScenarioCount = FAULT_LAB_SCENARIO_IDS.length - seenScenarios.size;
  const missingCatalogCriterionCount = catalogCriteria - seenCriteria.size;
  const missingCatalogInvariantCount = FAULT_LAB_INVARIANT_IDS.length - seenInvariants.size;
  return {
    catalogScenarios: FAULT_LAB_SCENARIO_IDS.length,
    catalogInvariants: FAULT_LAB_INVARIANT_IDS.length,
    catalogCriteria,
    catalogCriticalCriteria,
    scenarioCount: scenarios.length,
    criterionCount,
    invariantCount: seenInvariants.size,
    criticalCriteriaCount,
    coverageComplete: scenarios.length === FAULT_LAB_SCENARIO_IDS.length
      && missingCatalogScenarioCount === 0
      && unexpectedScenarioCount === 0
      && duplicateScenarioCount === 0
      && criterionCount === catalogCriteria
      && missingCatalogCriterionCount === 0
      && unexpectedCriterionCount === 0
      && duplicateCriterionCount === 0
      && criticalCriteriaCount === catalogCriticalCriteria
      && seenInvariants.size === FAULT_LAB_INVARIANT_IDS.length,
    missingCatalogScenarioCount,
    missingCatalogCriterionCount,
    missingCatalogInvariantCount,
    unexpectedScenarioCount,
    duplicateScenarioCount,
    unexpectedCriterionCount,
    duplicateCriterionCount,
  };
}

/**
 * Recheck the pure faultLab report's own digest, deterministic replay,
 * verdict/count/status invariants and sealed-catalog criterion identity. The
 * pure core has verifyFaultLabReport and an embedded digest; this wrapper adds
 * a byte-identical replay at the same injected clock and a structural
 * invariant check over the report the route is about to summarize.
 */
function verifyFaultLabReportIntegrity(report, replay, plan) {
  try {
    if (!isRecord(report) || !isRecord(replay) || !isRecord(plan)) return null;
    if (report.schema !== FAULT_LAB_REPORT_SCHEMA || replay.schema !== FAULT_LAB_REPORT_SCHEMA) return null;
    if (report.version !== FAULT_LAB_VERSION || replay.version !== FAULT_LAB_VERSION) return null;
    if (report.planDigest !== plan.digest || replay.planDigest !== plan.digest) return null;
    if (!FAULT_LAB_VERDICTS.includes(report.verdict)) return null;
    const verified = verifyFaultLabReport(report);
    if (!isRecord(verified) || verified.valid !== true) return null;
    if (canonicalJson(report) !== canonicalJson(replay)) return null;
    if (!Array.isArray(report.scenarios) || !isRecord(report.counts)
      || !Array.isArray(report.blockers) || !Array.isArray(report.retestPaths)) return null;

    const catalog = getFaultLabCatalog();
    const catalogCriteriaByScenario = new Map(catalog.scenarios.map((scenario) => [
      scenario.scenarioId,
      new Map(scenario.criteria.map((criterion) => [criterion.criterionId, criterion])),
    ]));
    const tally = {
      scenarios: 0,
      scenariosPassed: 0,
      scenariosFailed: 0,
      scenariosBlocked: 0,
      criteria: 0,
      criteriaPassed: 0,
      criteriaFailed: 0,
      criteriaMissing: 0,
      criteriaBlocked: 0,
      criticalCriteria: 0,
      observations: 0,
      negativeControls: 0,
      negativeControlsRequired: 0,
      negativeControlsDetected: 0,
      negativeControlsMissing: 0,
      negativeControlsMissed: 0,
    };

    for (const scenario of report.scenarios) {
      if (!isRecord(scenario) || !FAULT_LAB_SCENARIO_STATUSES.includes(scenario.status)) return null;
      const expectedCriteria = catalogCriteriaByScenario.get(scenario.scenarioId);
      if (expectedCriteria === undefined || !Array.isArray(scenario.criteria)) return null;
      if (scenario.criteria.length !== expectedCriteria.size) return null;
      let failed = 0;
      let missing = 0;
      let blocked = 0;
      for (const criterion of scenario.criteria) {
        if (!isRecord(criterion) || !FAULT_LAB_CRITERION_STATUSES.includes(criterion.status)) return null;
        const expected = expectedCriteria.get(criterion.criterionId);
        if (expected === undefined
          || criterion.invariant !== expected.invariant
          || criterion.critical !== expected.critical) return null;
        tally.criteria += 1;
        if (criterion.critical === true) tally.criticalCriteria += 1;
        if (criterion.status === 'passed') tally.criteriaPassed += 1;
        else if (criterion.status === 'failed') {
          tally.criteriaFailed += 1;
          failed += 1;
        } else if (criterion.status === 'missing') {
          tally.criteriaMissing += 1;
          missing += 1;
        } else {
          tally.criteriaBlocked += 1;
          blocked += 1;
        }
        if (isRecord(criterion.evidence) && criterion.evidence.present === true) tally.observations += 1;
        const control = criterion.negativeControl;
        if (!isRecord(control) || !FAULT_LAB_NEGATIVE_CONTROL_STATUSES.includes(control.status)) return null;
        if (control.present === true) tally.negativeControls += 1;
        if (criterion.critical === true) tally.negativeControlsRequired += 1;
        if (control.status === 'detected') tally.negativeControlsDetected += 1;
        else if (control.status === 'missed') tally.negativeControlsMissed += 1;
        else if (control.status === 'missing') tally.negativeControlsMissing += 1;
      }
      const expectedStatus = failed > 0 ? 'fail' : (missing > 0 || blocked > 0) ? 'blocked' : 'pass';
      if (scenario.status !== expectedStatus) return null;
      tally.scenarios += 1;
      if (scenario.status === 'pass') tally.scenariosPassed += 1;
      else if (scenario.status === 'fail') tally.scenariosFailed += 1;
      else tally.scenariosBlocked += 1;
    }
    for (const key of FAULT_LAB_SUMMARY_COUNT_KEYS) {
      if (report.counts[key] !== tally[key]) return null;
    }
    const expectedVerdict = tally.criteriaPassed === tally.criteria && tally.criteria > 0 ? 'pass' : 'fail';
    if (report.verdict !== expectedVerdict) return null;
    return { valid: true, digest: verified.digest };
  } catch {
    return null;
  }
}

/** Compact, content-free view of a verified faultLab report. */
function summarizeFaultLabReport(report, coverage = faultLabCoverage(report)) {
  const counts = isRecord(report.counts) ? report.counts : {};
  const summaryCounts = {};
  for (const key of FAULT_LAB_SUMMARY_COUNT_KEYS) summaryCounts[key] = countOrNull(counts[key]);
  const blockers = Array.isArray(report.blockers) ? report.blockers : [];
  const retestPaths = Array.isArray(report.retestPaths) ? report.retestPaths : [];
  return {
    schema: report.schema === FAULT_LAB_REPORT_SCHEMA ? report.schema : null,
    version: report.version === FAULT_LAB_VERSION ? report.version : null,
    planDigest: safeDigest(report.planDigest),
    digest: safeDigest(report.digest),
    reportVerified: true,
    predeclaredAt: isoOrNull(report.predeclaredAt),
    evaluatedAt: isoOrNull(report.evaluatedAt),
    verdict: FAULT_LAB_VERDICTS.includes(report.verdict) ? report.verdict : null,
    coverageComplete: coverage.coverageComplete,
    catalogScenarios: coverage.catalogScenarios,
    catalogInvariants: coverage.catalogInvariants,
    catalogCriteria: coverage.catalogCriteria,
    catalogCriticalCriteria: coverage.catalogCriticalCriteria,
    scenarioCount: coverage.scenarioCount,
    criterionCount: coverage.criterionCount,
    invariantCount: coverage.invariantCount,
    criticalCriteriaCount: coverage.criticalCriteriaCount,
    missingCatalogScenarioCount: coverage.missingCatalogScenarioCount,
    missingCatalogCriterionCount: coverage.missingCatalogCriterionCount,
    missingCatalogInvariantCount: coverage.missingCatalogInvariantCount,
    unexpectedScenarioCount: coverage.unexpectedScenarioCount,
    duplicateScenarioCount: coverage.duplicateScenarioCount,
    unexpectedCriterionCount: coverage.unexpectedCriterionCount,
    duplicateCriterionCount: coverage.duplicateCriterionCount,
    counts: summaryCounts,
    blockerCount: blockers.length,
    blockerCodes: safeFaultLabCodes(blockers.map((blocker) => blocker?.code)),
    retestPathCount: retestPaths.length,
    retestCodes: safeFaultLabCodes(retestPaths.map((path) => path?.code)),
  };
}

/**
 * Evaluate faultLab from the single persisted bundle at
 * v7.qualification.faultLab.v1 only. There is no request input path:
 * malformed/corrupt input is blocked with a fixed corruptionReason and
 * report:null, and the row is never rewritten, repaired or reset. Observations
 * and negative controls in the bundle are persisted claims; this route injects
 * no fault, runs no scenario and records no evidence.
 */
function evaluateFaultLabWired(db, nowMs) {
  const base = {
    wired: false,
    status: 'not_run',
    statusReasons: ['no_fault_lab_input'],
    reportStatus: null,
    verdict: null,
    report: null,
    inputPresent: false,
    inputDigest: null,
    inputIntegrityVerified: false,
    corruptionReason: null,
    evaluationErrorCode: null,
    coverageComplete: null,
    catalogScenarios: FAULT_LAB_SCENARIO_IDS.length,
    catalogInvariants: FAULT_LAB_INVARIANT_IDS.length,
    catalogCriteria: FAULT_LAB_CRITERIA_COUNT,
    catalogCriticalCriteria: FAULT_LAB_CRITICAL_CRITERIA,
    scenarioCount: null,
    criterionCount: null,
    invariantCount: null,
    criticalCriteriaCount: null,
    missingCatalogScenarioCount: null,
    missingCatalogCriterionCount: null,
    missingCatalogInvariantCount: null,
    unexpectedScenarioCount: null,
    duplicateScenarioCount: null,
    unexpectedCriterionCount: null,
    duplicateCriterionCount: null,
  };
  const blocked = (present, corruptionReason, statusReason, fields = {}) => ({
    ...present,
    status: 'blocked',
    statusReasons: [statusReason],
    reportStatus: null,
    verdict: null,
    report: null,
    corruptionReason,
    ...fields,
  });

  let row;
  try {
    row = db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?')
      .get(V7_QUALIFICATION_FAULT_LAB_STATE_KEY);
  } catch {
    return blocked(base, 'state_unreadable', 'fault_lab_unreadable');
  }
  if (row === undefined || row === null) return base;
  const present = { ...base, inputPresent: true };

  if (typeof row.value_json !== 'string') {
    return blocked(present, 'input_parse', 'fault_lab_unreadable');
  }
  let bundle;
  // Reuse the bounded duplicate-member scanner before JSON.parse. JSON.parse
  // keeps the last of repeated raw member names; fail closed on ambiguity.
  if (scanV7QualificationDossierInputJson(row.value_json) === 'duplicate') {
    return blocked(present, 'input_duplicate_member', 'fault_lab_unreadable');
  }
  try { bundle = JSON.parse(row.value_json); } catch {
    return blocked(present, 'input_parse', 'fault_lab_unreadable');
  }
  if (!isRecord(bundle)) {
    return blocked(present, 'input_schema', 'fault_lab_unreadable');
  }
  const keys = Object.keys(bundle);
  if (keys.some((key) => !V7_QUALIFICATION_FAULT_LAB_INPUT_KEYS.includes(key))) {
    return blocked(present, 'input_schema', 'fault_lab_unreadable');
  }
  for (const key of V7_QUALIFICATION_FAULT_LAB_REQUIRED_INPUT_KEYS) {
    if (key === 'digest') continue;
    if (!Object.prototype.hasOwnProperty.call(bundle, key)) {
      return blocked(present, 'input_schema', 'fault_lab_unreadable');
    }
  }
  if (bundle.schema !== V7_QUALIFICATION_FAULT_LAB_INPUT_SCHEMA
    || bundle.version !== V7_QUALIFICATION_FAULT_LAB_INPUT_VERSION
    || !isRecord(bundle.plan)
    || !Array.isArray(bundle.observations)
    || !Array.isArray(bundle.negativeControls)) {
    return blocked(present, 'input_schema', 'fault_lab_unreadable');
  }

  const statedDigest = safeDigest(bundle.digest);
  if (statedDigest === null) {
    return blocked(present, 'input_digest', 'fault_lab_unreadable');
  }
  let expectedDigest;
  try { expectedDigest = digestV7QualificationFaultLabInput(bundle); } catch {
    return blocked(present, 'input_schema', 'fault_lab_unreadable', { inputDigest: statedDigest });
  }
  if (expectedDigest !== statedDigest) {
    return blocked(present, 'input_digest_mismatch', 'fault_lab_unreadable', { inputDigest: statedDigest });
  }

  try {
    validateFaultLabPlan(bundle.plan);
  } catch (error) {
    return blocked(present, 'plan_invalid', 'fault_lab_unreadable', {
      inputDigest: statedDigest,
      inputIntegrityVerified: true,
      evaluationErrorCode: safeFaultLabErrorCode(error),
    });
  }

  // Copy only the three fields evaluateFaultLabRun accepts from the bundle
  // (never schema/version/digest).
  const pureInput = {
    plan: bundle.plan,
    observations: bundle.observations,
    negativeControls: bundle.negativeControls,
  };

  let report;
  try {
    report = evaluateFaultLabRun(pureInput, { now: nowMs });
  } catch (error) {
    return blocked(present, 'evaluate_failed', 'fault_lab_evaluation_failed', {
      inputDigest: statedDigest,
      inputIntegrityVerified: true,
      evaluationErrorCode: safeFaultLabErrorCode(error),
    });
  }

  let verification = null;
  try {
    const replay = evaluateFaultLabRun(pureInput, { now: nowMs });
    verification = verifyFaultLabReportIntegrity(report, replay, bundle.plan);
  } catch {
    verification = null;
  }
  if (!isRecord(verification) || verification.valid !== true) {
    return blocked(present, 'report_unverified', 'fault_lab_report_unverified', {
      inputDigest: statedDigest,
      inputIntegrityVerified: true,
    });
  }

  const coverage = faultLabCoverage(report);
  const verdict = FAULT_LAB_VERDICTS.includes(report.verdict) ? report.verdict : null;
  const passed = verdict === 'pass' && coverage.coverageComplete;
  const statusReasons = [];
  if (!passed) {
    if (verdict !== 'pass') statusReasons.push('fault_lab_failed');
    if (!coverage.coverageComplete) statusReasons.push('fault_lab_incomplete_coverage');
    if (statusReasons.length === 0) statusReasons.push('fault_lab_report_unverified');
  }

  return {
    wired: true,
    status: passed ? 'pass' : 'blocked',
    statusReasons,
    reportStatus: verdict,
    verdict,
    report: summarizeFaultLabReport(report, coverage),
    inputPresent: true,
    inputDigest: statedDigest,
    inputIntegrityVerified: true,
    corruptionReason: null,
    evaluationErrorCode: null,
    ...coverage,
  };
}

/**
 * A passing permissionRehearsal only satisfies the overall gate when its
 * compact report proves full sealed-catalog coverage. The report (not the
 * caller's status word) is authoritative: missing coverage evidence fails
 * closed.
 */
function permissionRehearsalCoverageComplete(rehearsal) {
  const report = isRecord(rehearsal) && isRecord(rehearsal.report) ? rehearsal.report : null;
  return report !== null
    && report.coverageComplete === true
    && report.catalogScenarios === PERMISSION_REHEARSAL_SCENARIO_IDS.length
    && report.scenarioCount === report.catalogScenarios;
}

/**
 * A passing faultLab only satisfies the overall gate when its compact report
 * proves full sealed-catalog coverage: all catalog scenarios, criteria and
 * critical criteria, and all catalog invariants, with no missing/extra/dup.
 * The report (not the caller's status word) is authoritative.
 */
function faultLabCoverageComplete(faultLab) {
  const report = isRecord(faultLab) && isRecord(faultLab.report) ? faultLab.report : null;
  return report !== null
    && report.coverageComplete === true
    && report.catalogScenarios === FAULT_LAB_SCENARIO_IDS.length
    && report.catalogInvariants === FAULT_LAB_INVARIANT_IDS.length
    && report.catalogCriteria === FAULT_LAB_CRITERIA_COUNT
    && report.catalogCriticalCriteria === FAULT_LAB_CRITICAL_CRITERIA
    && report.scenarioCount === report.catalogScenarios
    && report.invariantCount === report.catalogInvariants
    && report.criterionCount === report.catalogCriteria
    && report.criticalCriteriaCount === report.catalogCriticalCriteria
    && report.missingCatalogScenarioCount === 0
    && report.unexpectedScenarioCount === 0
    && report.duplicateScenarioCount === 0
    && report.missingCatalogCriterionCount === 0
    && report.unexpectedCriterionCount === 0
    && report.duplicateCriterionCount === 0
    && report.missingCatalogInvariantCount === 0;
}

/**
 * Overall status over the five wired cores. Pass only when all five are
 * evaluated and pass, AND the permissionRehearsal and faultLab passes cover
 * their full sealed catalogs. Exported as a pure helper so tests can pin the
 * gating without inventing persisted qualification facts.
 */
export function aggregateQualificationStatus({ lifecycle, owner, dossier, rehearsal, faultLab }) {
  const reasons = new Set();
  for (const reason of Array.isArray(lifecycle?.statusReasons) ? lifecycle.statusReasons : []) {
    if (isNonEmptyString(reason)) reasons.add(reason);
  }
  for (const reason of Array.isArray(owner?.statusReasons) ? owner.statusReasons : []) {
    if (isNonEmptyString(reason)) reasons.add(reason);
  }
  for (const reason of Array.isArray(dossier?.statusReasons) ? dossier.statusReasons : []) {
    if (isNonEmptyString(reason)) reasons.add(reason);
  }
  for (const reason of Array.isArray(rehearsal?.statusReasons) ? rehearsal.statusReasons : []) {
    if (isNonEmptyString(reason)) reasons.add(reason);
  }
  for (const reason of Array.isArray(faultLab?.statusReasons) ? faultLab.statusReasons : []) {
    if (isNonEmptyString(reason)) reasons.add(reason);
  }
  const lifecycleEvaluated = lifecycle?.totalRunCount > 0;
  const evaluated = (candidate) => isRecord(candidate)
    && typeof candidate.status === 'string' && candidate.status !== 'not_run';
  const ownerEvaluated = evaluated(owner);
  const dossierEvaluated = evaluated(dossier);
  const rehearsalEvaluated = evaluated(rehearsal);
  const faultLabEvaluated = evaluated(faultLab);
  const rehearsalCoverageComplete = permissionRehearsalCoverageComplete(rehearsal);
  const faultLabCoverage = faultLabCoverageComplete(faultLab);
  if (!lifecycleEvaluated && !ownerEvaluated && !dossierEvaluated && !rehearsalEvaluated
    && !faultLabEvaluated) {
    return { status: 'not_run', statusReasons: [...reasons].sort(compareStrings) };
  }
  if (rehearsalEvaluated && rehearsal?.status === 'pass' && !rehearsalCoverageComplete) {
    reasons.add('permission_rehearsal_incomplete_coverage');
  }
  if (faultLabEvaluated && faultLab?.status === 'pass' && !faultLabCoverage) {
    reasons.add('fault_lab_incomplete_coverage');
  }
  if (lifecycleEvaluated && lifecycle.status === 'pass'
    && ownerEvaluated && owner.status === 'pass'
    && dossierEvaluated && dossier.status === 'pass'
    && rehearsalEvaluated && rehearsal.status === 'pass'
    && rehearsalCoverageComplete
    && faultLabEvaluated && faultLab.status === 'pass'
    && faultLabCoverage) {
    return { status: 'pass', statusReasons: [] };
  }
  if (reasons.size === 0) reasons.add('wired_cores_incomplete');
  return { status: 'blocked', statusReasons: [...reasons].sort(compareStrings) };
}

/**
 * Component sizes as declared by the pure cores themselves (no copy of the
 * numbers in this module). These are the promises the SW-357/F2 finding cites.
 */
function coreDescriptors({ lifecycleStatus, evaluatedRunCount, passingRunCount, blockedRunCount, owner, dossier, rehearsal, faultLab }) {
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
      wired: dossier.wired === true,
      status: dossier.status,
      via: 'evaluateVerificationDossier',
      schema: VERIFICATION_DOSSIER_REPORT_SCHEMA,
      version: VERIFICATION_DOSSIER_VERSION,
      sizes: {
        areas: VERIFICATION_DOSSIER_AREAS.length,
        verdicts: [...VERIFICATION_DOSSIER_VERDICTS],
      },
      statusReasons: [...dossier.statusReasons],
      reportStatus: dossier.reportStatus,
      verdict: dossier.verdict,
      inputDigest: dossier.inputDigest,
      planDigest: dossier.report?.planDigest ?? null,
      reportDigest: dossier.report?.digest ?? null,
      blockerCount: dossier.report?.blockerCount ?? null,
      pendingCount: dossier.report?.pendingCount ?? null,
      counts: dossier.report?.counts ?? null,
      corruptionReason: dossier.corruptionReason,
      evaluationErrorCode: dossier.evaluationErrorCode,
      note: dossier.wired === true
        ? 'Evaluated from the verified persisted v7 qualification dossier input bundle (sealed plan, candidate binding, evidence, attestations, defects, prior findings, prior gates) through the pure evaluateVerificationDossier with the injected runtime clock. The pure core still caps LIMITED or blocked/NO-GO scopes and never authorizes Kiorly access.'
        : dossier.status === 'blocked'
          ? 'The persisted dossier input bundle failed schema, sealed-plan, integrity digest or evaluation validation, so no dossier report is composed (blocked, not wired).'
          : 'No persisted dossier input bundle exists at v7.qualification.dossier.v1, so no dossier report is composed (not_run, not wired).',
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
      wired: rehearsal.wired === true,
      status: rehearsal.status,
      via: 'evaluatePermissionRehearsal',
      schema: PERMISSION_REHEARSAL_REPORT_SCHEMA,
      version: PERMISSION_REHEARSAL_VERSION,
      sizes: {
        scenarios: PERMISSION_REHEARSAL_SCENARIOS.length,
        verdicts: [...PERMISSION_REHEARSAL_STATUSES],
      },
      statusReasons: [...rehearsal.statusReasons],
      reportStatus: rehearsal.reportStatus,
      verdict: rehearsal.verdict,
      inputDigest: rehearsal.inputDigest,
      planDigest: rehearsal.report?.planDigest ?? null,
      reportDigest: rehearsal.report?.digest ?? null,
      counts: rehearsal.report?.summary ?? null,
      failureCount: rehearsal.report?.failureCount ?? null,
      pendingCount: rehearsal.report?.pendingCount ?? null,
      failureCodes: rehearsal.report?.failureCodes ?? [],
      pendingCodes: rehearsal.report?.pendingCodes ?? [],
      catalogScenarios: PERMISSION_REHEARSAL_SCENARIO_IDS.length,
      scenarioCount: rehearsal.report?.scenarioCount ?? null,
      coverageComplete: rehearsal.report?.coverageComplete === true,
      missingCatalogScenarioCount: rehearsal.report?.missingCatalogScenarioCount ?? null,
      unexpectedScenarioCount: rehearsal.report?.unexpectedScenarioCount ?? null,
      duplicateScenarioCount: rehearsal.report?.duplicateScenarioCount ?? null,
      corruptionReason: rehearsal.corruptionReason,
      evaluationErrorCode: rehearsal.evaluationErrorCode,
      note: rehearsal.wired === true
        ? `Evaluated from the verified persisted v7 qualification permission rehearsal input bundle (observations, negative controls, live tests, live authorizations and optional sealed plan) through the pure evaluatePermissionRehearsal with the injected runtime clock. A pure pass satisfies this core only when coverageComplete is true: all ${PERMISSION_REHEARSAL_SCENARIO_IDS.length} sealed catalog scenarios were evaluated exactly once with no missing, extra or duplicate scenario id. sizes.scenarios is the catalog size, not the evaluated scope. A live observation is only a persisted claim: no live test is executed and no authorization is granted.`
        : rehearsal.status === 'blocked'
          ? 'The persisted permission rehearsal input bundle failed schema, sealed-plan, integrity digest, evaluation or report validation, so no permission rehearsal report is composed (blocked, not wired).'
          : 'No persisted permission rehearsal input bundle exists at v7.qualification.permissionRehearsal.v1, so no permission rehearsal report is composed (not_run, not wired).',
    },
    {
      id: 'faultLab',
      wired: faultLab.wired === true,
      status: faultLab.status,
      via: 'evaluateFaultLabRun',
      schema: FAULT_LAB_REPORT_SCHEMA,
      version: FAULT_LAB_VERSION,
      sizes: {
        scenarios: FAULT_LAB_SCENARIO_IDS.length,
        invariants: FAULT_LAB_INVARIANT_IDS.length,
        criticalCriteria: FAULT_LAB_CRITICAL_CRITERIA,
      },
      statusReasons: [...faultLab.statusReasons],
      reportStatus: faultLab.reportStatus,
      verdict: faultLab.verdict,
      inputDigest: faultLab.inputDigest,
      planDigest: faultLab.report?.planDigest ?? null,
      reportDigest: faultLab.report?.digest ?? null,
      counts: faultLab.report?.counts ?? null,
      blockerCount: faultLab.report?.blockerCount ?? null,
      blockerCodes: faultLab.report?.blockerCodes ?? [],
      catalogScenarios: faultLab.catalogScenarios,
      catalogInvariants: faultLab.catalogInvariants,
      catalogCriteria: faultLab.catalogCriteria,
      catalogCriticalCriteria: faultLab.catalogCriticalCriteria,
      scenarioCount: faultLab.report?.scenarioCount ?? null,
      criterionCount: faultLab.report?.criterionCount ?? null,
      invariantCount: faultLab.report?.invariantCount ?? null,
      criticalCriteriaCount: faultLab.report?.criticalCriteriaCount ?? null,
      coverageComplete: faultLab.report?.coverageComplete === true,
      missingCatalogScenarioCount: faultLab.report?.missingCatalogScenarioCount ?? null,
      missingCatalogCriterionCount: faultLab.report?.missingCatalogCriterionCount ?? null,
      missingCatalogInvariantCount: faultLab.report?.missingCatalogInvariantCount ?? null,
      unexpectedScenarioCount: faultLab.report?.unexpectedScenarioCount ?? null,
      duplicateScenarioCount: faultLab.report?.duplicateScenarioCount ?? null,
      unexpectedCriterionCount: faultLab.report?.unexpectedCriterionCount ?? null,
      duplicateCriterionCount: faultLab.report?.duplicateCriterionCount ?? null,
      corruptionReason: faultLab.corruptionReason,
      evaluationErrorCode: faultLab.evaluationErrorCode,
      note: faultLab.wired === true
        ? `Evaluated from the verified persisted v7 qualification fault lab input bundle (sealed plan, injected observations, injected negative controls) through the pure evaluateFaultLabRun with the injected runtime clock. A pure pass satisfies this core only when coverageComplete is true: all ${FAULT_LAB_SCENARIO_IDS.length} sealed catalog scenarios, all ${FAULT_LAB_INVARIANT_IDS.length} invariants and all ${FAULT_LAB_CRITICAL_CRITERIA} critical criteria were evaluated exactly once with no missing, extra or duplicate. sizes.scenarios is the catalog size, not the evaluated scope. No fault is injected and no scenario is executed by this route: observations and negative controls are only persisted claims.`
        : faultLab.status === 'blocked'
          ? 'The persisted fault lab input bundle failed schema, sealed-plan, integrity digest, evaluation or report validation, so no fault lab report is composed (blocked, not wired).'
          : 'No persisted fault lab input bundle exists at v7.qualification.faultLab.v1, so no fault lab report is composed (not_run, not wired).',
    },
  ];
}

function gapsText() {
  return [
    'verificationDossier: wired only when the verified persisted dossier input bundle exists at v7.qualification.dossier.v1 — sealed plan, candidate binding, evidence, attestations, defects, prior findings and prior gates are read from that one row and evaluated through evaluateVerificationDossier with the injected clock. Absent input stays not_run and no request field can supply it; there is no producer route or UI for that row yet.',
    'ownerReadinessReport: wired only when a verified persisted v7.1 qualification state with at least one plan exists — elapsed qualification days (qualified-interval union accounting) and persisted qualification defect severity/status are composed. Build, provenance, test totals, help coverage/search, performance, scope verdicts, actions, rollback and evidence paths are not persisted and stay missing, so the report is NO-GO or LIMITED, never a release qualification.',
    `permissionRehearsal: wired only when the verified persisted permission rehearsal input bundle exists at v7.qualification.permissionRehearsal.v1 — observations, negative controls, live tests, live authorizations and an optional sealed plan are read from that one row and evaluated through evaluatePermissionRehearsal with the injected clock. sizes.scenarios is always the ${PERMISSION_REHEARSAL_SCENARIOS.length}-scenario sealed catalog size, not the evaluated scope; a pure verdict pass satisfies this core and the overall gate only when scenarioCount equals the catalog and coverageComplete is true (all ${PERMISSION_REHEARSAL_SCENARIOS.length} catalog scenarios evaluated exactly once, no missing/extra/duplicate). A valid sealed subset plan is evaluated and wired true but blocked with permission_rehearsal_incomplete_coverage. Absent input stays not_run and no request field can supply it; there is no producer route or UI for that row yet. A live observation is only a persisted claim, not a test executed by this route.`,
    `faultLab: wired only when the verified persisted fault lab input bundle exists at v7.qualification.faultLab.v1 — a sealed plan, injected observations and injected negative controls are read from that one row and evaluated through evaluateFaultLabRun with the injected clock. sizes.scenarios is always the ${FAULT_LAB_SCENARIO_IDS.length}-scenario sealed catalog size, not the evaluated scope; a pure verdict pass satisfies this core and the overall gate only when coverageComplete is true (all ${FAULT_LAB_SCENARIO_IDS.length} catalog scenarios, all ${FAULT_LAB_INVARIANT_IDS.length} invariants and all ${FAULT_LAB_CRITICAL_CRITERIA} critical criteria evaluated exactly once, no missing/extra/duplicate). A valid sealed subset plan is evaluated and wired true but blocked with fault_lab_incomplete_coverage. Absent input stays not_run and no request field can supply it; there is no producer route or UI for that row yet. No fault is injected and no scenario is executed by this route: observations and negative controls are only persisted claims.`,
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
    const dossier = evaluateVerificationDossierWired(db, nowMs);
    const rehearsal = evaluatePermissionRehearsalWired(db, nowMs);
    const faultLab = evaluateFaultLabWired(db, nowMs);
    const { status, statusReasons } = aggregateQualificationStatus({
      lifecycle: { totalRunCount, status: lifecycle.status, statusReasons: lifecycle.statusReasons },
      owner,
      dossier,
      rehearsal,
      faultLab,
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
      verificationDossier: {
        wired: dossier.wired,
        status: dossier.status,
        statusReasons: [...dossier.statusReasons],
        source: {
          key: V7_QUALIFICATION_DOSSIER_STATE_KEY,
          schema: V7_QUALIFICATION_DOSSIER_INPUT_SCHEMA,
          statePresent: dossier.inputPresent,
          inputDigest: dossier.inputDigest,
          inputIntegrityVerified: dossier.inputIntegrityVerified,
        },
        corruptionReason: dossier.corruptionReason,
        evaluationErrorCode: dossier.evaluationErrorCode,
        reportStatus: dossier.reportStatus,
        verdict: dossier.verdict,
        report: dossier.report,
      },
      permissionRehearsal: {
        wired: rehearsal.wired,
        status: rehearsal.status,
        statusReasons: [...rehearsal.statusReasons],
        source: {
          key: V7_QUALIFICATION_PERMISSION_REHEARSAL_STATE_KEY,
          schema: V7_QUALIFICATION_PERMISSION_REHEARSAL_INPUT_SCHEMA,
          statePresent: rehearsal.inputPresent,
          inputDigest: rehearsal.inputDigest,
          inputIntegrityVerified: rehearsal.inputIntegrityVerified,
        },
        corruptionReason: rehearsal.corruptionReason,
        evaluationErrorCode: rehearsal.evaluationErrorCode,
        reportStatus: rehearsal.reportStatus,
        verdict: rehearsal.verdict,
        report: rehearsal.report,
      },
      faultLab: {
        wired: faultLab.wired,
        status: faultLab.status,
        statusReasons: [...faultLab.statusReasons],
        source: {
          key: V7_QUALIFICATION_FAULT_LAB_STATE_KEY,
          schema: V7_QUALIFICATION_FAULT_LAB_INPUT_SCHEMA,
          statePresent: faultLab.inputPresent,
          inputDigest: faultLab.inputDigest,
          inputIntegrityVerified: faultLab.inputIntegrityVerified,
        },
        corruptionReason: faultLab.corruptionReason,
        evaluationErrorCode: faultLab.evaluationErrorCode,
        reportStatus: faultLab.reportStatus,
        verdict: faultLab.verdict,
        report: faultLab.report,
        coverageComplete: faultLab.coverageComplete,
        catalogScenarios: faultLab.catalogScenarios,
        catalogInvariants: faultLab.catalogInvariants,
        catalogCriteria: faultLab.catalogCriteria,
        catalogCriticalCriteria: faultLab.catalogCriticalCriteria,
        scenarioCount: faultLab.scenarioCount,
        criterionCount: faultLab.criterionCount,
        invariantCount: faultLab.invariantCount,
        criticalCriteriaCount: faultLab.criticalCriteriaCount,
        missingCatalogScenarioCount: faultLab.missingCatalogScenarioCount,
        missingCatalogCriterionCount: faultLab.missingCatalogCriterionCount,
        missingCatalogInvariantCount: faultLab.missingCatalogInvariantCount,
        unexpectedScenarioCount: faultLab.unexpectedScenarioCount,
        duplicateScenarioCount: faultLab.duplicateScenarioCount,
        unexpectedCriterionCount: faultLab.unexpectedCriterionCount,
        duplicateCriterionCount: faultLab.duplicateCriterionCount,
      },
      cores: coreDescriptors({
        lifecycleStatus: lifecycle.status,
        evaluatedRunCount: runs.length,
        passingRunCount,
        blockedRunCount,
        owner,
        dossier,
        rehearsal,
        faultLab,
      }),
      gaps: gapsText(),
      limitations: [...V7_QUALIFICATION_EVIDENCE_LIMITATIONS],
      provenance: {
        schema: 'shall.v7QualificationEvidence.provenance.v1',
        source: 'persisted_v7_lifecycle_runs_qualification_state_dossier_permission_rehearsal_and_fault_lab_input',
        store: 'workforce_settings',
        keyPrefix: LIFECYCLE_EVIDENCE_LIFECYCLE_KEY_PREFIX,
        integrationStateKey: 'v7.lifecycle.integration.state',
        ownerReadinessStateKey: V7_QUALIFICATION_STATE_KEY,
        ownerReadinessStateSchema: V7_QUALIFICATION_STATE_SCHEMA,
        verificationDossierStateKey: V7_QUALIFICATION_DOSSIER_STATE_KEY,
        verificationDossierStateSchema: V7_QUALIFICATION_DOSSIER_INPUT_SCHEMA,
        verificationDossierDigest: 'sha256_canonical_json_without_digest',
        permissionRehearsalStateKey: V7_QUALIFICATION_PERMISSION_REHEARSAL_STATE_KEY,
        permissionRehearsalStateSchema: V7_QUALIFICATION_PERMISSION_REHEARSAL_INPUT_SCHEMA,
        permissionRehearsalDigest: 'sha256_canonical_json_without_digest',
        permissionRehearsalCoverage: 'full_catalog_required_for_pass',
        permissionRehearsalCatalogScenarios: PERMISSION_REHEARSAL_SCENARIO_IDS.length,
        permissionRehearsalSizeSemantics: 'sizes.scenarios_is_catalog_size_not_evaluated_scope',
        faultLabStateKey: V7_QUALIFICATION_FAULT_LAB_STATE_KEY,
        faultLabStateSchema: V7_QUALIFICATION_FAULT_LAB_INPUT_SCHEMA,
        faultLabDigest: 'sha256_canonical_json_without_digest',
        faultLabCoverage: 'full_catalog_required_for_pass',
        faultLabCatalogScenarios: FAULT_LAB_SCENARIO_IDS.length,
        faultLabCatalogInvariants: FAULT_LAB_INVARIANT_IDS.length,
        faultLabCatalogCriteria: FAULT_LAB_CRITERIA_COUNT,
        faultLabCatalogCriticalCriteria: FAULT_LAB_CRITICAL_CRITERIA,
        faultLabSizeSemantics: 'sizes.scenarios_is_catalog_size_not_evaluated_scope',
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
