// V10 QA-01 / SW-357-F2 — INDEPENDENT audit of the w645 verificationDossier
// wiring in apps/local-runtime/src/v7QualificationWiring.js.
//
// Task: QA01-DOSSIER-INDEPENDENT-AUDIT (w646). This suite is additive: it
// imports the production wiring and the pure dossier core unmodified and tries
// to break the persisted-input contract, the digest, the status mapping, the
// aggregate status, the owner-only route and the sanitized response.
//
// Honest scope:
//   - local-only, synthetic fixtures in in-memory/temp SQLite databases;
//   - no Keychain / SecureStore / credentials / real data / external network;
//     the only socket is the gated loopback test identity provider the
//     existing w564 suite already uses;
//   - no product or existing-test edit; this file is new.
//
// Verification commands (from apps/local-runtime):
//   node --test test/v10-qa01-verification-dossier-wiring-independent-audit.test.js

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

import { createApp } from '../src/app.js';
import {
  LIFECYCLE_EVIDENCE_LIFECYCLE_KEY_PREFIX,
} from '../src/lifecycleEvidenceAdapter.js';
import {
  canonicalJson,
  digestVerificationDossierPlan,
  evaluateVerificationDossier,
  predeclareVerificationDossierPlan,
  verifyVerificationDossierReport,
  VERIFICATION_DOSSIER_AREAS,
  VERIFICATION_DOSSIER_REPORT_SCHEMA,
  VERIFICATION_DOSSIER_STATUSES,
  VERIFICATION_DOSSIER_VERDICTS,
  VERIFICATION_DOSSIER_VERSION,
} from '../../../packages/shall-product/src/verificationDossier.js';
import {
  EVIDENCE_GATE_BINDING_FIELDS,
  EVIDENCE_GATE_DOMAINS,
  EVIDENCE_GATE_REPORT_SCHEMA,
  EVIDENCE_GATE_VERDICTS,
  EVIDENCE_GATE_VERSION,
} from '../../../packages/shall-product/src/evidenceGate.js';
import {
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
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import {
  V7_QUALIFICATION_DOSSIER_INPUT_KEYS,
  V7_QUALIFICATION_DOSSIER_INPUT_SCHEMA,
  V7_QUALIFICATION_DOSSIER_INPUT_VERSION,
  V7_QUALIFICATION_DOSSIER_STATE_KEY,
  V7_QUALIFICATION_EVIDENCE_ERROR_CODES,
  V7_QUALIFICATION_EVIDENCE_LIMITATIONS,
  V7_QUALIFICATION_EVIDENCE_MAX_RUNS,
  V7_QUALIFICATION_EVIDENCE_ROUTE_METHOD,
  V7_QUALIFICATION_EVIDENCE_ROUTE_PATH,
  V7_QUALIFICATION_EVIDENCE_ROUTE_RESPONSE_SCHEMA,
  V7_QUALIFICATION_EVIDENCE_ROUTE_VERSION,
  V7_QUALIFICATION_EVIDENCE_SCHEMA,
  V7_QUALIFICATION_EVIDENCE_SCOPE,
  V7_QUALIFICATION_EVIDENCE_STATUSES,
  V7_QUALIFICATION_EVIDENCE_VERSION,
  createV7QualificationEvidenceReader,
  createV7QualificationEvidenceRouteHandler,
  digestV7QualificationDossierInput,
} from '../src/v7QualificationWiring.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const APP_SOURCE = readFileSync(join(HERE, '../src/app.js'), 'utf8');
const WIRING_SOURCE = readFileSync(join(HERE, '../src/v7QualificationWiring.js'), 'utf8');

// ---------------------------------------------------------------------------
// Deterministic synthetic clock (the reader is only ever driven by this)
// ---------------------------------------------------------------------------
const CLOCK_NOW = Date.parse('2026-12-23T09:00:00.000Z');
const T_PLAN = CLOCK_NOW - 30 * 60 * 1000;
const T_BUILD = CLOCK_NOW - 25 * 60 * 1000;
const T_EVIDENCE = CLOCK_NOW - 20 * 60 * 1000;
const T_ATTEST = CLOCK_NOW - 15 * 60 * 1000;
const T_NOW = CLOCK_NOW;
const ISO_NOW = new Date(T_NOW).toISOString();
const BUILD_HASH = `sha256:${'b'.repeat(64)}`;
const SCOPE_ID = 'W646_SCOPE_ID_SENTINEL';

// Every string here is planted into a persisted input field and must never be
// echoed by the reader/route (the report is a content-free summary).
const S = Object.freeze({
  dossierId: 'W646_DOSSIER_ID_SENTINEL',
  candidateId: 'W646_CANDIDATE_ID_SENTINEL',
  buildId: 'W646_BUILD_ID_SENTINEL',
  sourceRevision: 'W646_SOURCE_REVISION_SENTINEL',
  candidateLabel: 'W646_CANDIDATE_LABEL_SENTINEL',
  candidateVersion: 'W646_CANDIDATE_VERSION_SENTINEL',
  scopeLabel: 'W646_SCOPE_LABEL_SENTINEL',
  scopeLimitation: 'W646_SCOPE_LIMITATION_SENTINEL',
  evidenceId: 'W646_EVIDENCE_ID_SENTINEL',
  evidenceRef: 'W646_EVIDENCE_REF_SENTINEL',
  evidenceNote: 'W646_EVIDENCE_NOTE_SENTINEL',
  checkId: 'W646_CHECK_ID_SENTINEL',
  attestationId: 'W646_ATTESTATION_ID_SENTINEL',
  reviewerId: 'W646_REVIEWER_ID_SENTINEL',
  attestationName: 'W646_ATTESTATION_NAME_SENTINEL',
  vendorId: 'W646_VENDOR_ID_SENTINEL',
  signature: 'W646_SIGNATURE_SENTINEL',
  assignmentRef: 'W646_ASSIGNMENT_REF_SENTINEL',
  attestationNotes: 'W646_ATTESTATION_NOTES_SENTINEL',
  defectId: 'W646_DEFECT_ID_SENTINEL',
  defectTitle: 'W646_DEFECT_TITLE_SENTINEL',
  findingId: 'W646_FINDING_ID_SENTINEL',
  findingTitle: 'W646_FINDING_TITLE_SENTINEL',
  gateId: 'W646_GATE_ID_SENTINEL',
  gateReason: 'W646_GATE_REASON_SENTINEL',
  // Secret-shaped values: also planted in free text and never echoed.
  skSecret: 'sk-W646_SECRET_SHAPED_SENTINEL',
  ghpSecret: 'ghp_W646SECRETSHAPEDSENTINEL0123456789',
  akiaSecret: 'AKIAW646SECRETSENTINEL',
  pemSecret: '-----BEGIN W646-PRIVATE KEY-----W646_SECRET_SENTINEL',
  bearerSecret: 'Bearer W646_TOKEN_SENTINEL',
});
const SENTINEL_VALUES = Object.freeze(Object.values(S));

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const sortedUnique = (values) => [...new Set(values.filter((value) => typeof value === 'string'))].sort(cmp);
const clone = (value) => JSON.parse(JSON.stringify(value));

const FAULT_LAB_CRITICAL_CRITERIA = getFaultLabCatalog().scenarios.reduce(
  (count, scenario) => count + scenario.criteria.filter((criterion) => criterion.critical === true).length,
  0,
);

// ---------------------------------------------------------------------------
// Synthetic sealed GO fixture (built independently of the w645 test fixtures)
// ---------------------------------------------------------------------------
function baseCandidate(overrides = {}) {
  return {
    candidateId: S.candidateId,
    buildId: S.buildId,
    buildHash: BUILD_HASH,
    builtAt: T_BUILD,
    implementerIds: [`impl-${S.reviewerId}`],
    sourceRevision: S.sourceRevision,
    label: S.candidateLabel,
    version: S.candidateVersion,
    ...overrides,
  };
}

function makeScope(overrides = {}) {
  return { kind: 'general', scopeId: SCOPE_ID, label: S.scopeLabel, ...overrides };
}

function makePlan(scopes = [makeScope()], options = {}) {
  return predeclareVerificationDossierPlan({ dossierId: S.dossierId, scopes }, { now: T_PLAN, ...options });
}

function lowDefect() {
  return {
    defectId: `defect-${S.defectId}`,
    severity: 'low',
    status: 'open',
    scopeId: null,
    area: null,
    title: `${S.defectTitle} ${S.akiaSecret}`,
    evidenceRefs: [`defect:${S.evidenceRef}`],
  };
}

function lowFinding() {
  return {
    findingId: `finding-${S.findingId}`,
    severity: 'low',
    scopeId: null,
    area: 'recovery',
    title: S.findingTitle,
    recheck: null,
  };
}

function goGate() {
  return {
    gateId: `gate-${S.gateId}`,
    verdict: 'GO',
    scopeId: '*',
    reason: `${S.gateReason} ${S.bearerSecret}`,
  };
}

function buildBundle({
  plan = makePlan(),
  candidate = baseCandidate(),
  defects = [lowDefect()],
  priorFindings = [lowFinding()],
  priorGates = [goGate()],
} = {}) {
  const bind = { candidateId: candidate.candidateId, buildId: candidate.buildId, buildHash: candidate.buildHash };
  const evidence = [];
  const attestations = [];
  for (const scope of plan.scopes) {
    for (const area of VERIFICATION_DOSSIER_AREAS) {
      const evidenceId = `ev:${S.evidenceId}:${scope.scopeId}:${area}`;
      evidence.push({
        evidenceId,
        scopeId: scope.scopeId,
        area,
        ...bind,
        status: 'passed',
        observedAt: T_EVIDENCE,
        evidenceRefs: [`receipt:${S.evidenceRef}:${area}`],
        checks: [{ checkId: `check-${S.checkId}`, status: 'passed' }],
        notes: `${S.evidenceNote} ${S.skSecret}`,
      });
      attestations.push({
        attestationId: `att:${S.attestationId}:${scope.scopeId}:${area}`,
        reviewerId: `reviewer-${S.reviewerId}`,
        reviewerName: S.attestationName,
        vendorId: `vendor-${S.vendorId}`,
        independent: true,
        cleanContext: true,
        scopeId: scope.scopeId,
        area,
        ...bind,
        verdict: 'approved',
        attestedAt: T_ATTEST,
        signature: `${S.signature} ${S.pemSecret}`,
        evidenceRefs: [evidenceId],
        assignmentRef: S.assignmentRef,
        notes: `${S.attestationNotes} ${S.ghpSecret}`,
      });
    }
  }
  const bundle = {
    schema: V7_QUALIFICATION_DOSSIER_INPUT_SCHEMA,
    version: V7_QUALIFICATION_DOSSIER_INPUT_VERSION,
    plan,
    candidate,
    evidence,
    attestations,
    defects,
    priorFindings,
    priorGates,
  };
  bundle.digest = digestV7QualificationDossierInput(bundle);
  return bundle;
}

function reseal(bundle) {
  const copy = clone(bundle);
  copy.digest = digestV7QualificationDossierInput(copy);
  return copy;
}

function resealPlan(plan) {
  const copy = { ...clone(plan) };
  delete copy.digest;
  copy.digest = digestVerificationDossierPlan(copy);
  return copy;
}

function pureInputOf(bundle) {
  return {
    plan: bundle.plan,
    candidate: bundle.candidate,
    evidence: bundle.evidence,
    attestations: bundle.attestations,
    defects: bundle.defects,
    priorFindings: bundle.priorFindings,
    priorGates: bundle.priorGates,
  };
}

// ---------------------------------------------------------------------------
// SQLite helpers
// ---------------------------------------------------------------------------
function makeDb() {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE workforce_settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at TEXT NOT NULL)');
  return db;
}

function seedRow(db, valueJson, key = V7_QUALIFICATION_DOSSIER_STATE_KEY) {
  db.prepare(
    'INSERT INTO workforce_settings (key, value_json, updated_at) VALUES (?, ?, ?) '
    + 'ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at',
  ).run(key, valueJson, ISO_NOW);
}

function snapshot(db) {
  return db.prepare('SELECT key, value_json, updated_at FROM workforce_settings ORDER BY key').all();
}

function readAt(db, now = T_NOW) {
  return createV7QualificationEvidenceReader({ db, now: () => now })();
}

// ---------------------------------------------------------------------------
// Expected pure-report summary (independent transcription of the contract)
// ---------------------------------------------------------------------------
function expectedDossierSummary(pure) {
  const counts = pure.counts;
  return {
    schema: pure.schema,
    version: pure.version,
    planDigest: pure.planDigest,
    digest: pure.digest,
    reportVerified: true,
    evaluatedAt: new Date(pure.evaluatedAt).toISOString(),
    status: pure.status,
    verdict: pure.verdict,
    kiorlyAccessAuthorized: false,
    blockerCount: pure.blockers.length,
    blockerCodes: sortedUnique(pure.blockers.map((item) => item.code)),
    pendingCount: pure.pending.length,
    pendingCodes: sortedUnique(pure.pending.map((item) => item.code)),
    counts: {
      scopes: counts.scopes,
      scopesByStatus: {
        pending: counts.scopesByStatus.pending,
        blocked: counts.scopesByStatus.blocked,
        limited: counts.scopesByStatus.limited,
        verified: counts.scopesByStatus.verified,
      },
      scopesByVerdict: {
        'NO-GO': counts.scopesByVerdict['NO-GO'],
        LIMITED: counts.scopesByVerdict.LIMITED,
        GO: counts.scopesByVerdict.GO,
      },
      areasRequired: counts.areasRequired,
      areasVerified: counts.areasVerified,
      areasPending: counts.areasPending,
      areasBlocked: counts.areasBlocked,
      evidenceRecords: counts.evidenceRecords,
      acceptedEvidenceRecords: counts.acceptedEvidenceRecords,
      attestations: counts.attestations,
      acceptedAttestations: counts.acceptedAttestations,
      rejectedAttestations: counts.rejectedAttestations,
      blockers: counts.blockers,
      pending: counts.pending,
      defects: counts.defects,
      openDefects: counts.openDefects,
      blockingDefects: counts.blockingDefects,
      priorFindings: counts.priorFindings,
      requiredPriorFindings: counts.requiredPriorFindings,
      satisfiedPriorFindings: counts.satisfiedPriorFindings,
      blockingPriorFindings: counts.blockingPriorFindings,
      priorGates: counts.priorGates,
      appliedPriorGates: counts.appliedPriorGates,
    },
  };
}

function assertDossierMatchesPure(vd, pure, label = '') {
  assert.equal(vd.wired, true, `${label}: wired`);
  assert.equal(vd.reportStatus, pure.status, `${label}: reportStatus`);
  assert.equal(vd.verdict, pure.verdict, `${label}: verdict`);
  assert.equal(vd.status, pure.status === 'verified' && pure.verdict === 'GO' ? 'pass' : 'blocked', `${label}: wired status`);
  assert.deepEqual(vd.report, expectedDossierSummary(pure), `${label}: compact summary equals the pure report projection`);
  assert.equal(vd.report.reportVerified, true, `${label}: report digest verified`);
  assert.equal(vd.report.kiorlyAccessAuthorized, false, `${label}: kiorly never authorized`);
}

// ---------------------------------------------------------------------------
// Invariant checker applied to every state this suite produces
// ---------------------------------------------------------------------------
const KNOWN_STATUS_REASONS = new Set([
  'no_lifecycle_runs',
  'lifecycle_evidence_blocked',
  'lifecycle_run_unreadable',
  'lifecycle_runs_omitted',
  'lifecycle_evidence_not_evaluated',
  'no_qualification_plans',
  'qualification_state_unreadable',
  'owner_readiness_composition_failed',
  'owner_readiness_limited',
  'owner_readiness_no_go',
  'no_verification_dossier_input',
  'verification_dossier_unreadable',
  'verification_dossier_evaluation_failed',
  'verification_dossier_report_unverified',
  'verification_dossier_limited',
  'verification_dossier_pending',
  'verification_dossier_no_go',
  'no_permission_rehearsal_input',
  'permission_rehearsal_unreadable',
  'permission_rehearsal_evaluation_failed',
  'permission_rehearsal_report_unverified',
  'permission_rehearsal_failed',
  'permission_rehearsal_pending',
  'permission_rehearsal_blocked',
  'no_fault_lab_input',
  'fault_lab_failed',
  'fault_lab_incomplete_coverage',
  'fault_lab_unreadable',
  'fault_lab_evaluation_failed',
  'fault_lab_report_unverified',
  'wired_cores_incomplete',
]);

const DOSSIER_CORRUPTION_REASONS = new Set([
  'state_unreadable', 'input_parse', 'input_duplicate_member', 'input_schema', 'input_digest',
  'input_digest_mismatch', 'plan_invalid', 'evaluate_failed', 'report_unverified',
]);

const DOSSIER_CORRUPTION_TO_REASON = Object.freeze({
  state_unreadable: 'verification_dossier_unreadable',
  input_parse: 'verification_dossier_unreadable',
  input_duplicate_member: 'verification_dossier_unreadable',
  input_schema: 'verification_dossier_unreadable',
  input_digest: 'verification_dossier_unreadable',
  input_digest_mismatch: 'verification_dossier_unreadable',
  plan_invalid: 'verification_dossier_unreadable',
  evaluate_failed: 'verification_dossier_evaluation_failed',
  report_unverified: 'verification_dossier_report_unverified',
});

const SHA256_RE = /^sha256:[0-9a-f]{64}$/;
const SAFE_DOSSIER_ERROR_CODE_RE = /^verificationDossier\/[a-z0-9-]{1,60}$/;

function lifecycleReasonsOf(bundle) {
  const summary = bundle.summary;
  if (summary.lifecycleRunCount === 0) return ['no_lifecycle_runs'];
  const reasons = new Set();
  if (bundle.lifecycleRuns.some((run) => run.verdict !== 'pass')) reasons.add('lifecycle_evidence_blocked');
  if (bundle.lifecycleRuns.some((run) => typeof run.errorCode === 'string')) reasons.add('lifecycle_run_unreadable');
  if (summary.omittedRunCount > 0) reasons.add('lifecycle_runs_omitted');
  if (bundle.lifecycleRuns.length === 0) reasons.add('lifecycle_evidence_not_evaluated');
  return [...reasons].sort(cmp);
}

function expectedLifecycleStatus(bundle) {
  if (bundle.summary.lifecycleRunCount === 0) return 'not_run';
  return lifecycleReasonsOf(bundle).length === 0 ? 'pass' : 'blocked';
}

function assertBundleInvariants(bundle, label = '') {
  const at = (message) => (label ? `${label}: ${message}` : message);

  assert.equal(bundle.schema, V7_QUALIFICATION_EVIDENCE_SCHEMA, at('schema'));
  assert.equal(bundle.version, V7_QUALIFICATION_EVIDENCE_VERSION, at('version'));
  assert.equal(bundle.readOnly, true, at('readOnly'));
  assert.equal(bundle.autoApply, false, at('autoApply'));
  assert.equal(bundle.scope, V7_QUALIFICATION_EVIDENCE_SCOPE, at('scope'));
  assert.equal(typeof bundle.evaluatedAt, 'string', at('evaluatedAt'));
  assert.equal(Number.isFinite(Date.parse(bundle.evaluatedAt)), true, at('evaluatedAt parses'));
  assert.ok(V7_QUALIFICATION_EVIDENCE_STATUSES.includes(bundle.status), at('status enum'));
  assert.deepEqual(
    Object.keys(bundle).sort(),
    [
      'schema', 'version', 'readOnly', 'autoApply', 'scope', 'evaluatedAt', 'status', 'statusReasons',
      'summary', 'lifecycleRuns', 'ownerReadiness', 'verificationDossier', 'permissionRehearsal', 'faultLab',
      'cores', 'gaps', 'limitations', 'provenance',
    ].sort(),
    at('top-level key set must not grow a raw-input or prose field'),
  );

  // ---- statusReasons: sorted, unique, finite, known fixed codes ----
  assert.ok(Array.isArray(bundle.statusReasons), at('statusReasons array'));
  assert.deepEqual(bundle.statusReasons, [...bundle.statusReasons].sort(cmp), at('statusReasons sorted'));
  assert.equal(new Set(bundle.statusReasons).size, bundle.statusReasons.length, at('statusReasons unique'));
  for (const reason of bundle.statusReasons) assert.ok(KNOWN_STATUS_REASONS.has(reason), at(`unknown status reason ${reason}`));

  // ---- summary + lifecycle rows ----
  const summary = bundle.summary;
  assert.deepEqual(
    Object.keys(summary).sort(),
    ['lifecycleRunCount', 'evaluatedRunCount', 'omittedRunCount', 'passingRunCount', 'blockedRunCount'].sort(),
    at('summary keys'),
  );
  for (const value of Object.values(summary)) {
    assert.ok(Number.isSafeInteger(value) && value >= 0, at('summary counts are non-negative integers'));
  }
  assert.ok(Array.isArray(bundle.lifecycleRuns), at('lifecycleRuns array'));
  assert.equal(summary.evaluatedRunCount, bundle.lifecycleRuns.length, at('evaluatedRunCount'));
  assert.equal(summary.omittedRunCount, Math.max(0, summary.lifecycleRunCount - bundle.lifecycleRuns.length), at('omittedRunCount'));
  assert.equal(summary.passingRunCount, bundle.lifecycleRuns.filter((run) => run.verdict === 'pass').length, at('passingRunCount'));
  assert.equal(summary.blockedRunCount, bundle.lifecycleRuns.filter((run) => run.verdict !== 'pass').length, at('blockedRunCount'));
  assert.ok(summary.blockedRunCount + summary.passingRunCount === summary.evaluatedRunCount, at('run counts add up'));
  for (const run of bundle.lifecycleRuns) assert.ok(run.verdict === 'pass' || run.verdict === 'blocked', at('run verdict enum'));

  // ---- five cores, fixed order, real pure-core sizes ----
  assert.ok(Array.isArray(bundle.cores), at('cores array'));
  assert.deepEqual(
    bundle.cores.map((core) => core.id),
    ['evidenceGate', 'verificationDossier', 'ownerReadinessReport', 'permissionRehearsal', 'faultLab'],
    at('core order'),
  );
  const byId = Object.fromEntries(bundle.cores.map((core) => [core.id, core]));

  const gate = byId.evidenceGate;
  assert.equal(gate.wired, summary.evaluatedRunCount > 0, at('evidenceGate wired iff a run was evaluated'));
  assert.equal(gate.status, expectedLifecycleStatus(bundle), at('evidenceGate status matches run verdicts'));
  assert.equal(gate.via, 'lifecycleEvidenceAdapter.evaluateLifecycleEvidenceGate', at('evidenceGate via'));
  assert.equal(gate.schema, EVIDENCE_GATE_REPORT_SCHEMA, at('evidenceGate schema'));
  assert.equal(gate.version, EVIDENCE_GATE_VERSION, at('evidenceGate version'));
  assert.deepEqual(gate.sizes, {
    domains: EVIDENCE_GATE_DOMAINS.length,
    bindingFields: EVIDENCE_GATE_BINDING_FIELDS.length,
    verdicts: [...EVIDENCE_GATE_VERDICTS],
  }, at('evidenceGate sizes'));
  assert.equal(gate.evaluatedRunCount, summary.evaluatedRunCount, at('gate evaluatedRunCount'));
  assert.equal(gate.passingRunCount, summary.passingRunCount, at('gate passingRunCount'));
  assert.equal(gate.blockedRunCount, summary.blockedRunCount, at('gate blockedRunCount'));
  assert.equal(typeof gate.note, 'string', at('gate note'));

  const dc = byId.verificationDossier;
  assert.equal(dc.via, 'evaluateVerificationDossier', at('dossier via'));
  assert.equal(dc.schema, VERIFICATION_DOSSIER_REPORT_SCHEMA, at('dossier schema'));
  assert.equal(dc.version, VERIFICATION_DOSSIER_VERSION, at('dossier version'));
  assert.deepEqual(dc.sizes, {
    areas: VERIFICATION_DOSSIER_AREAS.length,
    verdicts: [...VERIFICATION_DOSSIER_VERDICTS],
  }, at('dossier sizes'));
  assert.equal(typeof dc.note, 'string', at('dossier note'));

  const oc = byId.ownerReadinessReport;
  assert.equal(oc.via, 'composeOwnerReadinessReport', at('owner via'));
  assert.equal(oc.schema, OWNER_READINESS_REPORT_SCHEMA, at('owner schema'));
  assert.equal(oc.version, OWNER_READINESS_REPORT_VERSION, at('owner version'));
  assert.deepEqual(oc.sizes, {
    capabilities: Object.keys(OWNER_READINESS_CAPABILITIES).length,
    defaultQualificationDays: OWNER_READINESS_DEFAULT_QUALIFICATION_DAYS,
    verdicts: [...OWNER_READINESS_VERDICTS],
  }, at('owner sizes'));
  assert.equal(typeof oc.note, 'string', at('owner note'));

  const pr = byId.permissionRehearsal;
  // This audit suite never seeds the permissionRehearsal or faultLab rows, so
  // those wired cores stay honest not_run/unwired in every state exercised here.
  assert.equal(pr.wired, false, at('permissionRehearsal is unwired without its persisted row'));
  assert.equal(pr.status, 'not_run', at('permissionRehearsal is not_run without its persisted row'));
  assert.equal(pr.via, 'evaluatePermissionRehearsal', at('permission via'));
  assert.equal(pr.schema, PERMISSION_REHEARSAL_REPORT_SCHEMA, at('permission schema'));
  assert.equal(pr.version, PERMISSION_REHEARSAL_VERSION, at('permission version'));
  assert.deepEqual(pr.sizes, {
    scenarios: PERMISSION_REHEARSAL_SCENARIOS.length,
    verdicts: ['pass', 'fail', 'pending', 'blocked'],
  }, at('permission sizes'));
  assert.deepEqual(pr.statusReasons, ['no_permission_rehearsal_input'], at('permission absent reason'));
  assert.equal(pr.reportStatus, null, at('permission absent reportStatus'));
  assert.equal(pr.verdict, null, at('permission absent verdict'));
  assert.equal(pr.reportDigest, null, at('permission absent reportDigest'));
  assert.equal(pr.inputDigest, null, at('permission absent inputDigest'));
  assert.equal(pr.corruptionReason, null, at('permission absent corruptionReason'));
  assert.equal(pr.evaluationErrorCode, null, at('permission absent evaluationErrorCode'));
  assert.deepEqual(pr.failureCodes, [], at('permission absent failureCodes'));
  assert.deepEqual(pr.pendingCodes, [], at('permission absent pendingCodes'));
  assert.equal(pr.counts, null, at('permission absent counts'));
  assert.equal(pr.failureCount, null, at('permission absent failureCount'));
  assert.equal(pr.pendingCount, null, at('permission absent pendingCount'));
  assert.equal(typeof pr.note, 'string', at('permission note'));

  const fl = byId.faultLab;
  assert.equal(fl.wired, false, at('faultLab is not_run without its persisted row'));
  assert.equal(fl.status, 'not_run', at('faultLab stays not_run without its persisted row'));
  assert.deepEqual(fl.statusReasons, ['no_fault_lab_input'], at('faultLab absent reason'));
  assert.equal(fl.schema, FAULT_LAB_REPORT_SCHEMA, at('faultLab schema'));
  assert.equal(fl.version, FAULT_LAB_VERSION, at('faultLab version'));
  assert.deepEqual(fl.sizes, {
    scenarios: FAULT_LAB_SCENARIO_IDS.length,
    invariants: FAULT_LAB_INVARIANT_IDS.length,
    criticalCriteria: FAULT_LAB_CRITICAL_CRITERIA,
  }, at('faultLab sizes'));
  assert.equal(typeof fl.note, 'string', at('faultLab note'));

  // ---- verificationDossier section <-> descriptor consistency ----
  const vd = bundle.verificationDossier;
  assert.deepEqual(
    Object.keys(vd).sort(),
    ['wired', 'status', 'statusReasons', 'source', 'corruptionReason', 'evaluationErrorCode', 'reportStatus', 'verdict', 'report'].sort(),
    at('verificationDossier keys'),
  );
  assert.deepEqual(
    Object.keys(vd.source).sort(),
    ['key', 'schema', 'statePresent', 'inputDigest', 'inputIntegrityVerified'].sort(),
    at('dossier source keys'),
  );
  assert.equal(vd.source.key, V7_QUALIFICATION_DOSSIER_STATE_KEY, at('dossier source key'));
  assert.equal(vd.source.schema, V7_QUALIFICATION_DOSSIER_INPUT_SCHEMA, at('dossier source schema'));
  assert.equal(typeof vd.source.statePresent, 'boolean', at('statePresent boolean'));
  assert.equal(typeof vd.source.inputIntegrityVerified, 'boolean', at('inputIntegrityVerified boolean'));
  assert.ok(vd.source.inputDigest === null || SHA256_RE.test(vd.source.inputDigest), at('inputDigest is null or sha256'));
  assert.ok(['not_run', 'blocked', 'pass'].includes(vd.status), at('dossier status enum'));
  assert.ok(vd.wired === true || vd.wired === false, at('dossier wired boolean'));
  if (vd.status === 'not_run') {
    assert.equal(vd.wired, false, at('not_run is unwired'));
    assert.equal(vd.source.statePresent, false, at('not_run has no input present'));
    assert.equal(vd.report, null, at('not_run report null'));
    assert.equal(vd.reportStatus, null, at('not_run reportStatus null'));
    assert.equal(vd.verdict, null, at('not_run verdict null'));
    assert.equal(vd.corruptionReason, null, at('not_run corruptionReason null'));
    assert.equal(vd.evaluationErrorCode, null, at('not_run evaluationErrorCode null'));
    assert.equal(vd.source.inputDigest, null, at('not_run inputDigest null'));
    assert.equal(vd.source.inputIntegrityVerified, false, at('not_run not integrity-verified'));
    assert.deepEqual(vd.statusReasons, ['no_verification_dossier_input'], at('not_run reason'));
  }
  if (vd.report !== null) {
    // A verified report always means wired true; the status may be blocked.
    assert.equal(vd.wired, true, at('report means wired'));
    assert.equal(vd.corruptionReason, null, at('report means no corruptionReason'));
    assert.equal(vd.evaluationErrorCode, null, at('report means no evaluationErrorCode'));
    assert.ok(VERIFICATION_DOSSIER_STATUSES.includes(vd.reportStatus), at('reportStatus enum'));
    assert.ok(VERIFICATION_DOSSIER_VERDICTS.includes(vd.verdict), at('verdict enum'));
    assert.equal(vd.source.inputIntegrityVerified, true, at('report means integrity verified'));
    assert.ok(SHA256_RE.test(vd.source.inputDigest), at('report means well-formed inputDigest'));
    const report = vd.report;
    assert.deepEqual(
      Object.keys(report),
      [
        'schema', 'version', 'planDigest', 'digest', 'reportVerified', 'evaluatedAt', 'status', 'verdict',
        'kiorlyAccessAuthorized', 'blockerCount', 'blockerCodes', 'pendingCount', 'pendingCodes', 'counts',
      ],
      at('compact report key set'),
    );
    assert.equal(report.schema, VERIFICATION_DOSSIER_REPORT_SCHEMA, at('report schema'));
    assert.equal(report.version, VERIFICATION_DOSSIER_VERSION, at('report version'));
    assert.ok(SHA256_RE.test(report.planDigest), at('planDigest format'));
    assert.ok(SHA256_RE.test(report.digest), at('report digest format'));
    assert.equal(report.reportVerified, true, at('reportVerified'));
    assert.equal(report.evaluatedAt, bundle.evaluatedAt, at('report evaluatedAt is the injected clock'));
    assert.equal(report.status, vd.reportStatus, at('report status matches section'));
    assert.equal(report.verdict, vd.verdict, at('report verdict matches section'));
    assert.equal(report.kiorlyAccessAuthorized, false, at('kiorlyAccessAuthorized false'));
    assert.equal(typeof report.blockerCount, 'number', at('blockerCount'));
    assert.equal(typeof report.pendingCount, 'number', at('pendingCount'));
    assert.ok(Array.isArray(report.blockerCodes), at('blockerCodes array'));
    assert.ok(Array.isArray(report.pendingCodes), at('pendingCodes array'));
    for (const code of [...report.blockerCodes, ...report.pendingCodes]) {
      assert.match(code, /^[A-Za-z0-9_.:@-]{1,160}$/, at('safe blocker/pending code'));
    }
    assert.deepEqual(report.blockerCodes, [...report.blockerCodes].sort(cmp), at('blockerCodes sorted'));
    assert.deepEqual(report.pendingCodes, [...report.pendingCodes].sort(cmp), at('pendingCodes sorted'));
    const counts = report.counts;
    assert.deepEqual(Object.keys(counts).sort(), [
      'scopes', 'scopesByStatus', 'scopesByVerdict', 'areasRequired', 'areasVerified', 'areasPending', 'areasBlocked',
      'evidenceRecords', 'acceptedEvidenceRecords', 'attestations', 'acceptedAttestations', 'rejectedAttestations',
      'blockers', 'pending', 'defects', 'openDefects', 'blockingDefects', 'priorFindings', 'requiredPriorFindings',
      'satisfiedPriorFindings', 'blockingPriorFindings', 'priorGates', 'appliedPriorGates',
    ].sort(), at('counts keys'));
    assert.deepEqual(Object.keys(counts.scopesByStatus).sort(), ['pending', 'blocked', 'limited', 'verified'].sort(), at('scopesByStatus keys'));
    assert.deepEqual(Object.keys(counts.scopesByVerdict).sort(), ['NO-GO', 'LIMITED', 'GO'].sort(), at('scopesByVerdict keys'));
    for (const [key, value] of Object.entries(counts)) {
      if (key === 'scopesByStatus' || key === 'scopesByVerdict') {
        for (const [innerKey, inner] of Object.entries(value)) {
          assert.ok(Number.isSafeInteger(inner) && inner >= 0, at(`counts.${key}.${innerKey} integer`));
        }
      } else {
        assert.ok(Number.isSafeInteger(value) && value >= 0, at(`counts.${key} integer`));
      }
    }
    assert.equal(report.blockerCount, counts.blockers, at('blockerCount equals counts.blockers'));
    assert.equal(report.pendingCount, counts.pending, at('pendingCount equals counts.pending'));
    assert.equal(report.status === 'verified', report.verdict === 'GO', at('pure status/verdict invariants: verified iff GO'));
    if (vd.status === 'pass') {
      assert.equal(vd.reportStatus, 'verified', at('pass needs verified status'));
      assert.equal(vd.verdict, 'GO', at('pass needs GO verdict'));
      assert.deepEqual(vd.statusReasons, [], at('pass has no reasons'));
      assert.equal(counts.blockers, 0, at('pass needs zero blockers'));
      assert.equal(counts.pending, 0, at('pass needs zero pending'));
      assert.equal(counts.scopesByStatus.verified, counts.scopes, at('pass needs every scope verified'));
      assert.equal(counts.scopesByVerdict.GO, counts.scopes, at('pass needs every scope GO'));
      assert.equal(counts.areasVerified, counts.areasRequired, at('pass needs every area verified'));
    } else {
      assert.equal(vd.status, 'blocked', at('non-pass report is blocked'));
      assert.equal(vd.statusReasons.length, 1, at('non-pass report has one reason'));
      const expectedReason = vd.reportStatus === 'limited'
        ? 'verification_dossier_limited'
        : vd.reportStatus === 'pending'
          ? 'verification_dossier_pending'
          : 'verification_dossier_no_go';
      assert.equal(vd.statusReasons[0], expectedReason, at('report reason matches reportStatus'));
      assert.equal(vd.verdict === 'GO', false, at('blocked report is not GO'));
    }
  } else {
    assert.equal(vd.wired, false, at('no report means unwired'));
    assert.equal(vd.reportStatus, null, at('no report reportStatus null'));
    assert.equal(vd.verdict, null, at('no report verdict null'));
    if (vd.status === 'blocked') {
      assert.ok(DOSSIER_CORRUPTION_REASONS.has(vd.corruptionReason), at('blocked unwired has whitespace-free corruptionReason'));
      assert.deepEqual(vd.statusReasons, [DOSSIER_CORRUPTION_TO_REASON[vd.corruptionReason]], at('blocked reason matches corruptionReason'));
      if (vd.corruptionReason === 'plan_invalid' || vd.corruptionReason === 'evaluate_failed' || vd.corruptionReason === 'report_unverified') {
        assert.equal(vd.source.inputIntegrityVerified, true, at('post-digest failure keeps inputIntegrityVerified true'));
        assert.ok(SHA256_RE.test(vd.source.inputDigest), at('post-digest failure carries the declared digest'));
      }
      if (vd.corruptionReason === 'input_digest_mismatch') {
        assert.equal(vd.source.inputIntegrityVerified, false, at('mismatch is not verified'));
        assert.ok(SHA256_RE.test(vd.source.inputDigest), at('mismatch reports the declared digest'));
      }
      if (vd.corruptionReason === 'report_unverified' || vd.corruptionReason === 'evaluate_failed' || vd.corruptionReason === 'plan_invalid') {
        assert.ok(vd.evaluationErrorCode === null || SAFE_DOSSIER_ERROR_CODE_RE.test(vd.evaluationErrorCode), at('error code safe/whitelisted'));
      } else {
        assert.equal(vd.evaluationErrorCode, null, at('schema/parse failures carry no pure error code'));
      }
    }
  }
  assert.equal(dc.wired, vd.wired, at('descriptor wired matches section'));
  assert.equal(dc.status, vd.status, at('descriptor status matches section'));
  assert.equal(dc.reportStatus, vd.reportStatus, at('descriptor reportStatus matches section'));
  assert.equal(dc.verdict, vd.verdict, at('descriptor verdict matches section'));
  assert.deepEqual(dc.statusReasons, vd.statusReasons, at('descriptor statusReasons match section'));
  assert.equal(dc.inputDigest, vd.source.inputDigest, at('descriptor inputDigest matches section'));
  assert.equal(dc.planDigest, vd.report === null ? null : vd.report.planDigest, at('descriptor planDigest'));
  assert.equal(dc.reportDigest, vd.report === null ? null : vd.report.digest, at('descriptor reportDigest'));
  assert.equal(dc.blockerCount, vd.report === null ? null : vd.report.blockerCount, at('descriptor blockerCount'));
  assert.equal(dc.pendingCount, vd.report === null ? null : vd.report.pendingCount, at('descriptor pendingCount'));
  assert.deepEqual(dc.counts, vd.report === null ? null : vd.report.counts, at('descriptor counts'));
  assert.equal(dc.corruptionReason, vd.corruptionReason, at('descriptor corruptionReason'));
  assert.equal(dc.evaluationErrorCode, vd.evaluationErrorCode, at('descriptor evaluationErrorCode'));

  // ---- ownerReadiness section <-> descriptor consistency ----
  const owner = bundle.ownerReadiness;
  assert.deepEqual(
    Object.keys(owner).sort(),
    ['wired', 'status', 'statusReasons', 'source', 'corruptionReason', 'verdict', 'qualificationDays', 'defectRecordCount', 'report'].sort(),
    at('ownerReadiness keys'),
  );
  assert.deepEqual(Object.keys(owner.source).sort(), ['key', 'schema', 'statePresent', 'planCount'].sort(), at('owner source keys'));
  assert.equal(owner.source.key, 'v7.qualification.state.v1', at('owner source key'));
  assert.equal(owner.source.schema, 'shall.v7QualificationRuntime.state.v1', at('owner source schema'));
  assert.equal(typeof owner.source.statePresent, 'boolean', at('owner statePresent'));
  assert.ok(Number.isSafeInteger(owner.source.planCount) && owner.source.planCount >= 0, at('owner planCount'));
  assert.ok(['not_run', 'blocked', 'pass'].includes(owner.status), at('owner status enum'));
  assert.deepEqual(owner.statusReasons, [...owner.statusReasons].sort(cmp), at('owner reasons sorted'));
  for (const reason of owner.statusReasons) assert.ok(KNOWN_STATUS_REASONS.has(reason), at(`owner unknown reason ${reason}`));
  if (owner.wired) {
    assert.ok(owner.report !== null, at('owner wired implies report'));
    assert.equal(owner.report.reportVerified, true, at('owner report verified'));
    assert.equal(owner.report.verdict, owner.verdict, at('owner verdict matches report'));
    assert.equal(owner.verdict === 'GO', owner.status === 'pass', at('owner pass iff GO'));
    assert.deepEqual(
      owner.statusReasons,
      owner.verdict === 'GO' ? [] : [owner.verdict === 'LIMITED' ? 'owner_readiness_limited' : 'owner_readiness_no_go'],
      at('owner reason matches verdict'),
    );
    assert.equal(owner.report.reportStatus, owner.verdict === 'GO' ? 'verified' : owner.verdict === 'LIMITED' ? 'limited' : 'blocked', at('owner reportStatus mapping'));
  } else {
    assert.equal(owner.report, null, at('owner unwired has null report'));
    assert.equal(owner.verdict, null, at('owner unwired has null verdict'));
    if (owner.status === 'not_run') assert.deepEqual(owner.statusReasons, ['no_qualification_plans'], at('owner not_run reason'));
    else if (owner.status === 'blocked') assert.ok(owner.statusReasons.length === 1, at('owner blocked one reason'));
  }
  assert.equal(oc.wired, owner.wired, at('owner descriptor wired'));
  assert.equal(oc.status, owner.status, at('owner descriptor status'));
  assert.deepEqual(oc.statusReasons, owner.statusReasons, at('owner descriptor reasons'));
  assert.equal(oc.verdict, owner.verdict, at('owner descriptor verdict'));
  assert.equal(oc.reportDigest, owner.report === null ? null : owner.report.digest, at('owner descriptor reportDigest'));
  assert.equal(oc.planCount, owner.source.planCount, at('owner descriptor planCount'));
  assert.equal(oc.qualificationDays, owner.qualificationDays, at('owner descriptor qualificationDays'));
  assert.equal(oc.defectRecordCount, owner.defectRecordCount, at('owner descriptor defectRecordCount'));
  assert.equal(oc.corruptionReason, owner.corruptionReason, at('owner descriptor corruptionReason'));

  // ---- permissionRehearsal section <-> descriptor consistency (absent state) ----
  const rehearsal = bundle.permissionRehearsal;
  assert.deepEqual(
    Object.keys(rehearsal).sort(),
    ['wired', 'status', 'statusReasons', 'source', 'corruptionReason', 'evaluationErrorCode', 'reportStatus', 'verdict', 'report'].sort(),
    at('permissionRehearsal keys'),
  );
  assert.deepEqual(
    Object.keys(rehearsal.source).sort(),
    ['key', 'schema', 'statePresent', 'inputDigest', 'inputIntegrityVerified'].sort(),
    at('permissionRehearsal source keys'),
  );
  assert.equal(rehearsal.source.key, 'v7.qualification.permissionRehearsal.v1', at('permission source key'));
  assert.equal(rehearsal.source.schema, 'shall.v7QualificationPermissionRehearsalInput.v1', at('permission source schema'));
  assert.deepEqual(rehearsal.source, {
    key: 'v7.qualification.permissionRehearsal.v1',
    schema: 'shall.v7QualificationPermissionRehearsalInput.v1',
    statePresent: false,
    inputDigest: null,
    inputIntegrityVerified: false,
  }, at('permission source absent shape'));
  assert.equal(rehearsal.wired, false, at('permission section wired'));
  assert.equal(rehearsal.status, 'not_run', at('permission section status'));
  assert.deepEqual(rehearsal.statusReasons, ['no_permission_rehearsal_input'], at('permission section reason'));
  assert.equal(rehearsal.report, null, at('permission section report'));
  assert.equal(rehearsal.reportStatus, null, at('permission section reportStatus'));
  assert.equal(rehearsal.verdict, null, at('permission section verdict'));
  assert.equal(rehearsal.corruptionReason, null, at('permission section corruptionReason'));
  assert.equal(rehearsal.evaluationErrorCode, null, at('permission section evaluationErrorCode'));
  assert.equal(pr.wired, rehearsal.wired, at('permission descriptor wired'));
  assert.equal(pr.status, rehearsal.status, at('permission descriptor status'));
  assert.deepEqual(pr.statusReasons, rehearsal.statusReasons, at('permission descriptor reasons'));
  assert.equal(pr.reportStatus, rehearsal.reportStatus, at('permission descriptor reportStatus'));
  assert.equal(pr.verdict, rehearsal.verdict, at('permission descriptor verdict'));
  assert.equal(pr.inputDigest, rehearsal.source.inputDigest, at('permission descriptor inputDigest'));
  assert.equal(pr.planDigest, null, at('permission descriptor planDigest'));
  assert.equal(pr.reportDigest, null, at('permission descriptor reportDigest'));
  assert.equal(pr.corruptionReason, rehearsal.corruptionReason, at('permission descriptor corruptionReason'));
  assert.equal(pr.evaluationErrorCode, rehearsal.evaluationErrorCode, at('permission descriptor evaluationErrorCode'));

  // ---- aggregate status: independently recomputed from the five wired cores ----
  const lifecycleEvaluated = summary.lifecycleRunCount > 0;
  const ownerEvaluated = owner.status !== 'not_run';
  const dossierEvaluated = vd.status !== 'not_run';
  const rehearsalEvaluated = rehearsal.status !== 'not_run';
  const faultLab = bundle.faultLab;
  const faultLabEvaluated = faultLab.status !== 'not_run';
  const rehearsalCoverageComplete = rehearsal.report !== null
    && rehearsal.report.coverageComplete === true
    && rehearsal.report.catalogScenarios === 68
    && rehearsal.report.scenarioCount === 68;
  const faultLabCoverageComplete = faultLab.report !== null
    && faultLab.report.coverageComplete === true
    && faultLab.report.catalogScenarios === FAULT_LAB_SCENARIO_IDS.length
    && faultLab.report.catalogInvariants === FAULT_LAB_INVARIANT_IDS.length
    && faultLab.report.catalogCriteria === 31
    && faultLab.report.catalogCriticalCriteria === 31
    && faultLab.report.scenarioCount === 9
    && faultLab.report.invariantCount === 9
    && faultLab.report.criterionCount === 31
    && faultLab.report.criticalCriteriaCount === 31;
  let expectedStatus;
  if (!lifecycleEvaluated && !ownerEvaluated && !dossierEvaluated && !rehearsalEvaluated
    && !faultLabEvaluated) expectedStatus = 'not_run';
  else if (lifecycleEvaluated && gate.status === 'pass' && ownerEvaluated && owner.status === 'pass'
    && dossierEvaluated && vd.status === 'pass'
    && rehearsalEvaluated && rehearsal.status === 'pass' && rehearsalCoverageComplete
    && faultLabEvaluated && faultLab.status === 'pass' && faultLabCoverageComplete) expectedStatus = 'pass';
  else expectedStatus = 'blocked';
  assert.equal(bundle.status, expectedStatus, at('aggregated status derived from the five wired cores'));

  const reasonSet = new Set([
    ...lifecycleReasonsOf(bundle), ...owner.statusReasons, ...vd.statusReasons,
    ...rehearsal.statusReasons, ...faultLab.statusReasons,
  ]);
  if (rehearsalEvaluated && rehearsal.status === 'pass' && !rehearsalCoverageComplete) {
    reasonSet.add('permission_rehearsal_incomplete_coverage');
  }
  if (faultLabEvaluated && faultLab.status === 'pass' && !faultLabCoverageComplete) {
    reasonSet.add('fault_lab_incomplete_coverage');
  }
  let expectedReasons = [...reasonSet].sort(cmp);
  if (expectedStatus === 'pass') expectedReasons = [];
  if (expectedStatus === 'blocked' && expectedReasons.length === 0) expectedReasons = ['wired_cores_incomplete'];
  assert.deepEqual(bundle.statusReasons, expectedReasons, at('aggregated reasons are the sorted union of the five core reasons'));
  if (expectedStatus === 'pass') {
    assert.equal(gate.status, 'pass', at('overall pass needs evidenceGate pass'));
    assert.equal(owner.status, 'pass', at('overall pass needs owner pass'));
    assert.equal(vd.status, 'pass', at('overall pass needs dossier pass'));
    assert.equal(rehearsal.status, 'pass', at('overall pass needs permissionRehearsal pass'));
    assert.equal(faultLab.status, 'pass', at('overall pass needs faultLab pass'));
  }
  if (expectedStatus === 'not_run') {
    assert.equal(summary.lifecycleRunCount, 0, at('not_run has no lifecycle run'));
    assert.equal(owner.status, 'not_run', at('not_run has owner not_run'));
    assert.equal(vd.status, 'not_run', at('not_run has dossier not_run'));
    assert.equal(rehearsal.status, 'not_run', at('not_run has permissionRehearsal not_run'));
    assert.equal(faultLab.status, 'not_run', at('not_run has faultLab not_run'));
  }

  // ---- provenance / limitations / gaps ----
  assert.deepEqual(bundle.provenance, {
    schema: 'shall.v7QualificationEvidence.provenance.v1',
    source: 'persisted_v7_lifecycle_runs_qualification_state_dossier_permission_rehearsal_and_fault_lab_input',
    store: 'workforce_settings',
    keyPrefix: LIFECYCLE_EVIDENCE_LIFECYCLE_KEY_PREFIX,
    integrationStateKey: 'v7.lifecycle.integration.state',
    ownerReadinessStateKey: 'v7.qualification.state.v1',
    ownerReadinessStateSchema: 'shall.v7QualificationRuntime.state.v1',
    verificationDossierStateKey: V7_QUALIFICATION_DOSSIER_STATE_KEY,
    verificationDossierStateSchema: V7_QUALIFICATION_DOSSIER_INPUT_SCHEMA,
    verificationDossierDigest: 'sha256_canonical_json_without_digest',
    permissionRehearsalStateKey: 'v7.qualification.permissionRehearsal.v1',
    permissionRehearsalStateSchema: 'shall.v7QualificationPermissionRehearsalInput.v1',
    permissionRehearsalDigest: 'sha256_canonical_json_without_digest',
    permissionRehearsalCoverage: 'full_catalog_required_for_pass',
    permissionRehearsalCatalogScenarios: 68,
    permissionRehearsalSizeSemantics: 'sizes.scenarios_is_catalog_size_not_evaluated_scope',
    faultLabStateKey: 'v7.qualification.faultLab.v1',
    faultLabStateSchema: 'shall.v7QualificationFaultLabInput.v1',
    faultLabDigest: 'sha256_canonical_json_without_digest',
    faultLabCoverage: 'full_catalog_required_for_pass',
    faultLabCatalogScenarios: FAULT_LAB_SCENARIO_IDS.length,
    faultLabCatalogInvariants: FAULT_LAB_INVARIANT_IDS.length,
    faultLabCatalogCriteria: 31,
    faultLabCatalogCriticalCriteria: 31,
    faultLabSizeSemantics: 'sizes.scenarios_is_catalog_size_not_evaluated_scope',
    clock: 'injected_runtime_clock',
    evaluatedAt: bundle.evaluatedAt,
    requestReads: [],
    maxRuns: V7_QUALIFICATION_EVIDENCE_MAX_RUNS,
  }, at('provenance'));
  assert.deepEqual(bundle.limitations, [...V7_QUALIFICATION_EVIDENCE_LIMITATIONS], at('limitations copy'));
  assert.ok(bundle.limitations.some((line) => /all five wired cores to be evaluated/.test(line)), at('limitation names five wired cores'));
  assert.equal(bundle.limitations.some((line) => /faultLab is reported not wired/.test(line)), false, at('no unwired core is claimed'));
  assert.ok(bundle.limitations.some((line) => /faultLab full-catalog coverage/.test(line)), at('limitation names faultLab coverage'));
  assert.ok(bundle.limitations.some((line) => /There is no producer route or UI/.test(line)), at('limitation names absent producer'));
  assert.ok(bundle.limitations.some((line) => /unkeyed SHA-256/.test(line)), at('limitation names unkeyed digest'));
  assert.ok(Array.isArray(bundle.gaps), at('gaps array'));
  assert.equal(bundle.gaps.length, 5, at('gaps length'));
  for (const prefix of ['verificationDossier:', 'ownerReadinessReport:', 'permissionRehearsal:', 'faultLab:', 'evidenceGate:']) {
    assert.ok(bundle.gaps.some((line) => typeof line === 'string' && line.startsWith(prefix)), at(`gaps mention ${prefix}`));
  }
}

function assertSanitized(value, label = 'response') {
  const text = JSON.stringify(value);
  for (const sentinel of SENTINEL_VALUES) {
    assert.equal(text.includes(sentinel), false, `${label}: must not echo ${sentinel}`);
  }
  for (const fragment of ['sk-W646', 'ghp_W646', 'AKIAW646', 'W646-PRIVATE KEY', 'Bearer W646']) {
    assert.equal(text.includes(fragment), false, `${label}: must not echo secret-shaped ${fragment}`);
  }
}

// ===========================================================================
// T1 — absent row: honest not_run/unwired, no seeding, SELECT-only, lookalikes
// ===========================================================================
test('W646 absent dossier row: not_run/unwired, report null, no row seeded, lookalike keys ignored, reader issues SELECT-only SQL', () => {
  const db = makeDb();
  seedRow(db, JSON.stringify({ v7: 'not a dossier' }), 'v7.qualification.dossier.v10');
  seedRow(db, '{"anything":true}', 'v7.qualification.dossier.v1.backup');
  const before = JSON.stringify(snapshot(db));

  const statements = [];
  const reader = createV7QualificationEvidenceReader({
    db: { prepare(sql) { statements.push(sql); return db.prepare(sql); } },
    now: () => T_NOW,
  });
  const bundle = reader();

  assert.equal(bundle.status, 'not_run');
  assert.deepEqual(bundle.statusReasons, [
    'no_fault_lab_input', 'no_lifecycle_runs', 'no_permission_rehearsal_input', 'no_qualification_plans', 'no_verification_dossier_input',
  ]);
  const vd = bundle.verificationDossier;
  assert.equal(vd.wired, false);
  assert.equal(vd.status, 'not_run');
  assert.equal(vd.report, null);
  assert.equal(vd.reportStatus, null);
  assert.equal(vd.verdict, null);
  assert.equal(vd.corruptionReason, null);
  assert.equal(vd.evaluationErrorCode, null);
  assert.deepEqual(vd.source, {
    key: V7_QUALIFICATION_DOSSIER_STATE_KEY,
    schema: V7_QUALIFICATION_DOSSIER_INPUT_SCHEMA,
    statePresent: false,
    inputDigest: null,
    inputIntegrityVerified: false,
  });
  assertBundleInvariants(bundle, 'absent');

  // Deterministic, ignores any argument a caller might pass to the reader.
  assert.deepEqual(reader(), bundle);
  assert.deepEqual(reader({ status: 'pass', dossier: { digest: 'x' } }), bundle);
  assert.equal(JSON.stringify(snapshot(db)), before, 'no row was seeded, repaired or rewritten');
  assert.equal(statements.length > 0, true);
  for (const sql of statements) {
    assert.match(sql.trim(), /^SELECT\b/i, `only SELECT SQL is issued by the reader: ${sql}`);
    assert.equal(/\b(INSERT|UPDATE|DELETE|REPLACE|CREATE|ALTER|DROP|PRAGMA|ATTACH|DETACH|VACUUM)\b/i.test(sql), false, `no write SQL: ${sql}`);
  }
});

// ===========================================================================
// T2 — valid sealed synthetic GO bundle: the only true pass for this core
// ===========================================================================
test('W646 valid sealed synthetic GO bundle: pure evaluate -> wired true/pass, compact verified report matches the pure projection, overall stays blocked; sanitized and read-only', () => {
  const fixture = buildBundle();
  const pure = evaluateVerificationDossier(pureInputOf(fixture), { now: T_NOW });
  assert.equal(pure.status, 'verified');
  assert.equal(pure.verdict, 'GO');
  assert.equal(verifyVerificationDossierReport(pure).valid, true);

  const db = makeDb();
  seedRow(db, JSON.stringify(fixture));
  const before = JSON.stringify(snapshot(db));
  const statements = [];
  const reader = createV7QualificationEvidenceReader({
    db: { prepare(sql) { statements.push(sql); return db.prepare(sql); } },
    now: () => T_NOW,
  });
  const bundle = reader();

  assertBundleInvariants(bundle, 'GO');
  assert.equal(bundle.status, 'blocked', 'a GO dossier alone cannot make the three-core overall status pass');
  assert.deepEqual(bundle.statusReasons, [
    'no_fault_lab_input', 'no_lifecycle_runs', 'no_permission_rehearsal_input', 'no_qualification_plans',
  ]);
  assert.equal(bundle.evaluatedAt, ISO_NOW);

  const vd = bundle.verificationDossier;
  assert.equal(vd.wired, true);
  assert.equal(vd.status, 'pass');
  assert.deepEqual(vd.statusReasons, []);
  assert.equal(vd.reportStatus, 'verified');
  assert.equal(vd.verdict, 'GO');
  assert.equal(vd.source.statePresent, true);
  assert.equal(vd.source.inputDigest, fixture.digest);
  assert.equal(vd.source.inputIntegrityVerified, true);
  assertDossierMatchesPure(vd, pure, 'GO');
  assert.equal(vd.report.evaluatedAt, ISO_NOW, 'injected clock drives the report timestamp');
  assert.equal(vd.report.digest, pure.digest);
  assert.equal(vd.report.planDigest, fixture.plan.digest);
  assert.equal(vd.report.counts.scopes, 1);
  assert.equal(vd.report.counts.areasRequired, VERIFICATION_DOSSIER_AREAS.length);
  assert.equal(vd.report.counts.areasVerified, VERIFICATION_DOSSIER_AREAS.length);
  assert.equal(vd.report.counts.acceptedAttestations, VERIFICATION_DOSSIER_AREAS.length);
  assert.equal(vd.report.counts.openDefects, 1, 'the low open defect is counted, not blocking');
  assert.equal(vd.report.counts.blockingDefects, 0);
  assert.equal(vd.report.counts.appliedPriorGates, 0);
  const core = bundle.cores.find((item) => item.id === 'verificationDossier');
  assert.equal(core.wired, true);
  assert.equal(core.status, 'pass');
  assert.equal(core.inputDigest, fixture.digest);
  assert.equal(core.planDigest, fixture.plan.digest);
  assert.equal(core.reportDigest, pure.digest);
  assert.equal(core.blockerCount, 0);
  assert.equal(core.pendingCount, 0);
  assert.deepEqual(core.counts, vd.report.counts);

  // The response carries no persisted candidate/evidence/attestation/defect/
  // finding/gate prose and no secret-shaped value planted in that input.
  assertSanitized(bundle, 'GO bundle');
  const text = JSON.stringify(bundle);
  for (const forbidden of ['dossierId', 'candidate', 'scopes', 'evidence', 'attestations', 'defects', 'priorFindings',
    'priorGates', 'kiorly', 'boundary', 'attestationRejections']) {
    assert.equal(Object.prototype.hasOwnProperty.call(vd.report, forbidden), false, `compact summary must not copy report.${forbidden}`);
  }
  assert.equal(text.includes('independent-vendor'), false);

  // Direct reader call equality, argument-ignoring, read-only, deterministic.
  assert.deepEqual(reader({ verifier: 'attacker', now: '1999-01-01T00:00:00.000Z' }), bundle);
  assert.equal(JSON.stringify(snapshot(db)), before, 'the seeded row is byte-identical after reads');
  for (const sql of statements) {
    assert.match(sql.trim(), /^SELECT\b/i, `only SELECT SQL is issued on the valid path: ${sql}`);
  }

  // Key order in the JSON text does not change the canonical digest result.
  const reordered = Object.fromEntries(Object.entries(fixture).reverse());
  const db2 = makeDb();
  seedRow(db2, JSON.stringify(reordered));
  const vd2 = readAt(db2).verificationDossier;
  assert.equal(vd2.wired, true);
  assert.equal(vd2.status, 'pass');
  assert.equal(vd2.report.digest, pure.digest);
  assert.equal(vd2.source.inputDigest, fixture.digest);
});

// ===========================================================================
// T3 — digest helper: independently recomputed, order-independent, strict
// ===========================================================================
test('W646 digestV7QualificationDossierInput equals an independent sha256(canonicalJson(payload)) without digest, is order-independent and changes on every content edit', () => {
  const bundle = buildBundle();
  const payload = { ...bundle };
  delete payload.digest;
  const expected = `sha256:${createHash('sha256').update(canonicalJson(payload), 'utf8').digest('hex')}`;
  assert.equal(bundle.digest, expected);
  assert.equal(digestV7QualificationDossierInput(bundle), expected);
  assert.match(bundle.digest, SHA256_RE);

  // The digest field itself is excluded from its own input.
  assert.equal(digestV7QualificationDossierInput({ ...bundle, digest: `sha256:${'f'.repeat(64)}` }), expected);
  const reordered = Object.fromEntries(Object.entries(bundle).reverse());
  assert.equal(digestV7QualificationDossierInput(reordered), bundle.digest, 'top-level key order does not matter');

  const edits = [
    ['candidate label', (copy) => { copy.candidate.label = 'W646_EDITED'; }],
    ['evidence notes', (copy) => { copy.evidence[0].notes = 'W646_EDITED'; }],
    ['attestation signature', (copy) => { copy.attestations[0].signature = 'W646_EDITED'; }],
    ['defect title', (copy) => { copy.defects[0].title = 'W646_EDITED'; }],
    ['finding title', (copy) => { copy.priorFindings[0].title = 'W646_EDITED'; }],
    ['gate reason', (copy) => { copy.priorGates[0].reason = 'W646_EDITED'; }],
    ['plan dossier id', (copy) => { copy.plan.dossierId = 'W646_EDITED'; }],
  ];
  for (const [name, edit] of edits) {
    const copy = clone(bundle);
    edit(copy);
    assert.notEqual(digestV7QualificationDossierInput(copy), bundle.digest, `${name} must change the digest`);
  }

  assert.throws(() => digestV7QualificationDossierInput(null), TypeError);
  assert.throws(() => digestV7QualificationDossierInput([]), TypeError);
  assert.throws(() => digestV7QualificationDossierInput('x'), TypeError);
  assert.throws(() => digestV7QualificationDossierInput(undefined), TypeError);
});

// ===========================================================================
// T4 — tamper/corruption matrix: blocked, unwired, report null, never repaired
// ===========================================================================
test('W646 tamper/corruption matrix: malformed JSON, schema drift, missing keys/types, digest tamper, recomputed malformed plan, duplicate ids, unknown scope, future records and prototype keys are all blocked/unwired with a safe reason and no repair', () => {
  const go = buildBundle();

  const cases = [];
  const jsonCase = (label, raw, reason, extra = {}) => cases.push({ label, raw, reason, ...extra });
  jsonCase('truncated JSON', '{W646_RAW_CORRUPT_SENTINEL_MUST_NOT_ECHO', 'input_parse', { errorCode: null });
  jsonCase('empty text', '', 'input_parse', { errorCode: null });
  jsonCase('JSON null', 'null', 'input_schema', { errorCode: null });
  jsonCase('JSON number', '123', 'input_schema', { errorCode: null });
  jsonCase('JSON array', JSON.stringify([go]), 'input_schema', { errorCode: null });
  jsonCase('JSON string', JSON.stringify('W646_STRING_SENTINEL'), 'input_schema', { errorCode: null });

  jsonCase('wrong schema', JSON.stringify({ ...go, schema: 'shall.wrong.v1' }), 'input_schema');
  jsonCase('wrong version', JSON.stringify({ ...go, version: 2 }), 'input_schema');
  jsonCase('string version', JSON.stringify({ ...go, version: '1' }), 'input_schema');

  for (const [field, value] of [
    ['plan', []], ['candidate', []], ['evidence', {}], ['attestations', null],
    ['defects', 'x'], ['priorFindings', {}], ['priorGates', 'x'],
  ]) {
    jsonCase(`wrong type ${field}`, JSON.stringify({ ...go, [field]: value }), 'input_schema');
  }
  for (const key of V7_QUALIFICATION_DOSSIER_INPUT_KEYS) {
    if (key === 'digest') continue;
    const copy = clone(go);
    delete copy[key];
    jsonCase(`missing required key ${key}`, JSON.stringify(copy), 'input_schema');
  }
  jsonCase('extra top-level key', JSON.stringify({ ...go, extra: 'W646_EXTRA_SENTINEL' }), 'input_schema');

  const noDigest = clone(go);
  delete noDigest.digest;
  jsonCase('missing digest', JSON.stringify(noDigest), 'input_digest');
  jsonCase('uppercase digest hex', JSON.stringify({ ...go, digest: `sha256:${'A'.repeat(64)}` }), 'input_digest');
  jsonCase('unprefixed 64 hex digest', JSON.stringify({ ...go, digest: 'a'.repeat(64) }), 'input_digest');
  jsonCase('short digest', JSON.stringify({ ...go, digest: 'sha256:abc' }), 'input_digest');
  jsonCase('digest with whitespace', JSON.stringify({ ...go, digest: ` ${go.digest}` }), 'input_digest');
  jsonCase('numeric digest', JSON.stringify({ ...go, digest: 7 }), 'input_digest');
  jsonCase('object digest', JSON.stringify({ ...go, digest: { value: go.digest } }), 'input_digest');
  jsonCase('all-zero digest', JSON.stringify({ ...go, digest: `sha256:${'0'.repeat(64)}` }), 'input_digest_mismatch');
  jsonCase('candidate label tamper without reseal', JSON.stringify({ ...go, candidate: { ...go.candidate, label: 'W646_TAMPER' } }), 'input_digest_mismatch');

  // Digest recomputed by the attacker around a malformed sealed plan.
  const weakPlan = clone(go);
  weakPlan.plan.requiredAreas = weakPlan.plan.requiredAreas.slice(0, 3);
  weakPlan.digest = digestV7QualificationDossierInput(weakPlan);
  jsonCase('malformed sealed plan with valid bundle digest', JSON.stringify(weakPlan), 'plan_invalid', {
    integrity: true, errorCode: 'verificationDossier/plan-tampered',
  });

  const badPlanDigest = clone(go);
  badPlanDigest.plan.digest = `sha256:${'0'.repeat(64)}`;
  badPlanDigest.digest = digestV7QualificationDossierInput(badPlanDigest);
  jsonCase('plan.digest replaced and bundle resealed', JSON.stringify(badPlanDigest), 'plan_invalid', {
    integrity: true, errorCode: 'verificationDossier/plan-digest-mismatch',
  });

  const limitedWithoutBoundary = clone(go);
  limitedWithoutBoundary.plan.scopes[0].limited = true;
  limitedWithoutBoundary.plan.digest = digestVerificationDossierPlan(limitedWithoutBoundary.plan);
  limitedWithoutBoundary.digest = digestV7QualificationDossierInput(limitedWithoutBoundary);
  jsonCase('limited scope without limitation, plan resealed', JSON.stringify(limitedWithoutBoundary), 'plan_invalid', {
    integrity: true, errorCode: 'verificationDossier/invalid-plan',
  });

  // A valid sealed plan from another bundle swapped in without touching the digest.
  const otherPlan = makePlan([makeScope({ scopeId: 'w646-other-scope', label: 'other' })]);
  jsonCase('mixed valid plan swap without digest recompute', JSON.stringify({ ...go, plan: otherPlan }), 'input_digest_mismatch');

  // Resealed swap: the plan is valid but the records reference unknown scopes.
  const mixedResealed = { ...go, plan: otherPlan };
  mixedResealed.digest = digestV7QualificationDossierInput(mixedResealed);
  jsonCase('resealed plan swap with records for unknown scope', JSON.stringify(mixedResealed), 'evaluate_failed', {
    integrity: true, errorCode: 'verificationDossier/unknown-scope',
  });

  // Duplicate ids survive digest+plan validation and fail in the pure evaluator.
  const dupEvidence = clone(go);
  dupEvidence.evidence[1].evidenceId = dupEvidence.evidence[0].evidenceId;
  dupEvidence.digest = digestV7QualificationDossierInput(dupEvidence);
  jsonCase('duplicate evidenceId with valid digest', JSON.stringify(dupEvidence), 'evaluate_failed', {
    integrity: true, errorCode: 'verificationDossier/duplicate-id',
  });

  // A valid sealed plan whose predeclaration is later than the injected clock.
  const futurePlan = predeclareVerificationDossierPlan(
    { dossierId: S.dossierId, scopes: [makeScope()] },
    { now: T_NOW + 60_000 },
  );
  jsonCase('valid sealed plan from the future', JSON.stringify(buildBundle({ plan: futurePlan })), 'evaluate_failed', {
    integrity: true, errorCode: 'verificationDossier/plan-from-future',
  });

  // Candidate built after the injected runtime clock.
  jsonCase('candidate built after injected clock', JSON.stringify(buildBundle({ candidate: baseCandidate({ builtAt: T_NOW + 60_000 }) })), 'evaluate_failed', {
    integrity: true, errorCode: 'verificationDossier/candidate-from-future',
  });

  // Raw duplicate digest key: member-name duplication is rejected by the
  // strict raw-JSON scan before JSON.parse, so the last-wins value is never
  // consulted (no digest mismatch is reached).
  const rawWithWrongLastDigest = `${JSON.stringify(go).slice(0, -1)},"digest":"sha256:${'0'.repeat(64)}"}`;
  jsonCase('duplicate digest key (last wrong)', rawWithWrongLastDigest, 'input_duplicate_member');

  // Prototype-named keys — top-level, plan and evidence record.
  const pollutedTop = `${JSON.stringify(go).slice(0, -1)},"__proto__":{"polluted":true}}`;
  jsonCase('top-level __proto__ key', pollutedTop, 'input_schema');
  const pollutedPlanBundle = clone(go);
  pollutedPlanBundle.plan = JSON.parse(`${JSON.stringify(go.plan).slice(0, -1)},"__proto__":{"polluted":true}}`);
  pollutedPlanBundle.digest = digestV7QualificationDossierInput(pollutedPlanBundle);
  jsonCase('nested plan.__proto__ key with valid digest', JSON.stringify(pollutedPlanBundle), 'plan_invalid', {
    integrity: true, errorCode: 'verificationDossier/invalid-input',
  });
  const pollutedEvidenceBundle = clone(go);
  pollutedEvidenceBundle.evidence[0] = JSON.parse(`${JSON.stringify(go.evidence[0]).slice(0, -1)},"__proto__":{"polluted":true}}`);
  pollutedEvidenceBundle.digest = digestV7QualificationDossierInput(pollutedEvidenceBundle);
  jsonCase('nested evidence[0].__proto__ key with valid digest', JSON.stringify(pollutedEvidenceBundle), 'evaluate_failed', {
    integrity: true, errorCode: 'verificationDossier/invalid-input',
  });

  for (const item of cases) {
    const db = makeDb();
    seedRow(db, item.raw);
    const before = JSON.stringify(snapshot(db));
    const bundle = readAt(db);
    const vd = bundle.verificationDossier;

    assert.equal(bundle.status, 'blocked', item.label);
    assert.equal(vd.wired, false, item.label);
    assert.equal(vd.status, 'blocked', item.label);
    assert.equal(vd.report, null, item.label);
    assert.equal(vd.reportStatus, null, item.label);
    assert.equal(vd.verdict, null, item.label);
    assert.equal(vd.corruptionReason, item.reason, item.label);
    assert.equal(vd.source.statePresent, true, item.label);
    assert.equal(vd.source.inputIntegrityVerified, item.integrity === true, item.label);
    assert.equal(vd.statusReasons.length, 1, item.label);
    assert.equal(vd.evaluationErrorCode, item.errorCode === undefined ? null : item.errorCode, item.label);
    assert.equal(
      item.errorCode === undefined || item.errorCode === null ? true : SAFE_DOSSIER_ERROR_CODE_RE.test(vd.evaluationErrorCode),
      true,
      `${item.label}: safe pure error code only`,
    );
    assertBundleInvariants(bundle, item.label);
    assert.equal(JSON.stringify(bundle).includes('W646_RAW_CORRUPT_SENTINEL'), false, item.label);
    assert.equal(JSON.stringify(bundle).includes('W646_TAMPER'), false, item.label);
    assert.equal(JSON.stringify(bundle).includes(item.raw) && item.raw.length > 80, false, `${item.label}: raw bundle text is not echoed`);
    assert.equal(JSON.stringify(snapshot(db)), before, `${item.label}: corrupt row is left byte-identical`);
    assert.deepEqual(readAt(db), bundle, `${item.label}: deterministic`);
    assert.equal(Object.prototype.polluted, undefined, `${item.label}: no global prototype pollution`);
  }
});

// ===========================================================================
// T5 — duplicate raw JSON keys: W646-O1 FIXED (rejected before evaluation)
// ===========================================================================
test('W646-O1 fixed: duplicate raw JSON member names at any depth are rejected before digest/evaluation with input_duplicate_member, never last-wins, and cannot bypass the digest, plan or verdict checks', () => {
  const go = buildBundle();
  const text = JSON.stringify(go);

  const expectDuplicateBlock = (rawText, label) => {
    const db = makeDb();
    seedRow(db, rawText);
    const before = JSON.stringify(snapshot(db));
    const bundle = readAt(db);
    const vd = bundle.verificationDossier;
    const core = bundle.cores.find((entry) => entry.id === 'verificationDossier');
    assert.equal(bundle.status, 'blocked', label);
    assert.equal(vd.wired, false, label);
    assert.equal(vd.status, 'blocked', label);
    assert.equal(vd.report, null, label);
    assert.equal(vd.reportStatus, null, label);
    assert.equal(vd.verdict, null, label);
    assert.equal(vd.corruptionReason, 'input_duplicate_member', label);
    assert.equal(vd.evaluationErrorCode, null, label);
    assert.equal(vd.source.statePresent, true, label);
    assert.equal(vd.source.inputDigest, null, label);
    assert.equal(vd.source.inputIntegrityVerified, false, label);
    assert.deepEqual(vd.statusReasons, ['verification_dossier_unreadable'], label);
    assert.equal(core.wired, false, label);
    assert.equal(core.status, 'blocked', label);
    assert.equal(core.corruptionReason, 'input_duplicate_member', label);
    assert.equal(core.reportDigest, null, label);
    assert.equal(core.verdict, null, label);
    assertBundleInvariants(bundle, label);
    assert.equal(JSON.stringify(bundle).includes(rawText), false, `${label}: raw bundle text is not echoed`);
    assert.equal(JSON.stringify(snapshot(db)), before, `${label}: corrupt row is left byte-identical`);
    assert.deepEqual(readAt(db), bundle, `${label}: deterministic`);
    assert.equal(Object.prototype.polluted, undefined, `${label}: no global prototype pollution`);
    assertSanitized(bundle, `${label}: sanitized`);
    return bundle;
  };

  // (a) A shadowed, malformed plan first, the valid sealed plan last, original
  // digest. JSON.parse itself still keeps the last value, but the raw-JSON
  // duplicate-member scan now blocks this input before it is ever parsed.
  const weak = { ...go.plan, requiredAreas: go.plan.requiredAreas.slice(0, 2) };
  const shadowPlanText = text.replace('"plan":', `"plan":${JSON.stringify(weak)},"plan":`);
  const parsedShadow = JSON.parse(shadowPlanText);
  assert.equal(parsedShadow.plan.requiredAreas.length, VERIFICATION_DOSSIER_AREAS.length, 'JSON.parse itself is still last-wins');
  expectDuplicateBlock(shadowPlanText, 'duplicate plan (last valid)');

  // (b) Duplicate schema, wrong first and right last: blocked as duplicate.
  const shadowSchemaText = text.replace(
    `"schema":"${V7_QUALIFICATION_DOSSIER_INPUT_SCHEMA}"`,
    `"schema":"shall.wrong.v1","schema":"${V7_QUALIFICATION_DOSSIER_INPUT_SCHEMA}"`,
  );
  expectDuplicateBlock(shadowSchemaText, 'duplicate schema');

  // (c) Duplicate digest, valid first and wrong last: still rejected as a
  // duplicate member before any digest comparison happens.
  const wrongLastDigest = `${text.slice(0, -1)},"digest":"sha256:${'0'.repeat(64)}"}`;
  expectDuplicateBlock(wrongLastDigest, 'duplicate digest (last wrong)');

  // (d) Duplicate digest, wrong first and valid last: previously accepted
  // last-wins, now blocked before digest evaluation.
  const wrongFirstDigest = text.replace(
    `"digest":"${go.digest}"`,
    `"digest":"sha256:${'0'.repeat(64)}","digest":"${go.digest}"`,
  );
  expectDuplicateBlock(wrongFirstDigest, 'duplicate digest (last valid)');

  // (e) Valid plan first, malformed plan last, original digest for the valid
  // plan: rejected as a duplicate instead of evaluating either occurrence.
  const badLastPlanText = `${text.slice(0, -1)},"plan":${JSON.stringify(weak)}}`;
  expectDuplicateBlock(badLastPlanText, 'duplicate plan (last malformed)');

  // (f) A non-duplicate bundle whose parsed last plan is malformed but whose
  // digest was computed over that parsed object still fails plan validation.
  const parsedBad = JSON.parse(badLastPlanText);
  parsedBad.digest = digestV7QualificationDossierInput(parsedBad);
  // Re-emit as a single (non-duplicate) object carrying the recomputed digest.
  const resealedParsed = readAtAt(JSON.stringify(parsedBad));
  assert.equal(resealedParsed.verificationDossier.corruptionReason, 'plan_invalid');

  // (g) Escaped member names decode to the same name as their literal
  // spelling, so "\u0070lan" + "plan" is a duplicate at the raw-text level.
  const escapedPlanText = text.replace('"plan":', `"plan":${JSON.stringify(weak)},"\\u0070lan":`);
  assert.equal(JSON.parse(escapedPlanText).plan.requiredAreas.length, VERIFICATION_DOSSIER_AREAS.length, 'sanity: JS string escape is decoded by JSON.parse');
  expectDuplicateBlock(escapedPlanText, 'escaped duplicate plan member');

  // (h) Duplicates in nested objects and inside array elements are rejected
  // just like top-level duplicates.
  const scopeId = go.plan.scopes[0].scopeId;
  const nestedScopeText = text.replace(
    `"scopeId":${JSON.stringify(scopeId)}`,
    `"scopeId":${JSON.stringify(scopeId)},"scopeId":${JSON.stringify(scopeId)}`,
  );
  assert.notEqual(nestedScopeText, text, 'sanity: nested scopeId occurrence exists');
  expectDuplicateBlock(nestedScopeText, 'duplicate nested plan.scopes[0].scopeId');

  const checkId = go.evidence[0].checks[0].checkId;
  const nestedCheckText = text.replace(
    `"checkId":${JSON.stringify(checkId)}`,
    `"checkId":${JSON.stringify(checkId)},"checkId":${JSON.stringify(checkId)}`,
  );
  assert.notEqual(nestedCheckText, text, 'sanity: nested checkId occurrence exists');
  expectDuplicateBlock(nestedCheckText, 'duplicate nested evidence[0].checks[0].checkId');

  const duplicateEvidenceMemberText = text.replace(
    `"evidenceId":${JSON.stringify(go.evidence[0].evidenceId)}`,
    `"evidenceId":${JSON.stringify(go.evidence[0].evidenceId)},"evidenceId":${JSON.stringify(go.evidence[0].evidenceId)}`,
  );
  assert.notEqual(duplicateEvidenceMemberText, text, 'sanity: evidence array element occurrence exists');
  expectDuplicateBlock(duplicateEvidenceMemberText, 'duplicate member in an array element object');

  // (i) Duplicate __proto__ member names are rejected without any prototype
  // pollution and without the invented member names/values being echoed.
  const protoDupeText = text.replace(
    '"candidate":{',
    '"candidate":{"W646_DUPKEY_SENTINEL":{"W646_DUPVAL_SENTINEL":1},"W646_DUPKEY_SENTINEL":{"W646_DUPVAL_SENTINEL":2},',
  );
  assert.notEqual(protoDupeText, text);
  const protoBundle = expectDuplicateBlock(protoDupeText, 'duplicate arbitrary member name');
  assert.equal(JSON.stringify(protoBundle).includes('W646_DUPKEY_SENTINEL'), false, 'duplicate member name is not echoed');
  assert.equal(JSON.stringify(protoBundle).includes('W646_DUPVAL_SENTINEL'), false, 'duplicate member value is not echoed');
  const protoProtoText = text.replace(
    '"candidate":{',
    '"candidate":{"__proto__":{"polluted":true},"__proto__":{"polluted":false},',
  );
  assert.notEqual(protoProtoText, text);
  expectDuplicateBlock(protoProtoText, 'duplicate __proto__ member names');

  // (j) Control: the untouched valid sealed bundle still evaluates to pass, so
  // the duplicate scan is not rejecting valid JSON.
  const control = readAtAt(text);
  assert.equal(control.verificationDossier.wired, true);
  assert.equal(control.verificationDossier.status, 'pass');
  assert.equal(control.verificationDossier.corruptionReason, null);
  assertSanitized(control, 'valid duplicate-free control');
});

// Small helper kept near T5 for readability: seed one raw text into a fresh DB.
function readAtAt(rawText) {
  const db = makeDb();
  seedRow(db, rawText);
  return readAt(db);
}

// ===========================================================================
// T6 — honest mapping of near-GO and non-GO crafted bundles
// ===========================================================================
test('W646 mapping: LIMITED, pending, blocked and crafted near-GO bundles never map to pass; the wiring summary equals the pure report projection in every case', () => {
  const base = buildBundle();
  const cloneBase = () => clone(base);
  const resealed = (mutate) => {
    const copy = cloneBase();
    mutate(copy);
    copy.digest = digestV7QualificationDossierInput(copy);
    return copy;
  };

  const variants = [];
  const add = (label, bundle, expectNotPass = true) => {
    const pure = evaluateVerificationDossier(pureInputOf(bundle), { now: T_NOW });
    variants.push({ label, bundle, pure, expectNotPass });
  };

  add('valid GO (control)', base, false);
  add('pending: one attestation missing', resealed((b) => { b.attestations = b.attestations.slice(1); }));
  add('blocked: open critical defect', buildBundle({
    defects: [{ defectId: 'defect-crit', severity: 'critical', status: 'open', scopeId: null, area: null, title: `${S.defectTitle} critical` }],
  }));
  add('blocked: open high defect', buildBundle({
    defects: [{ defectId: 'defect-high', severity: 'high', status: 'open', scopeId: null, area: null, title: S.defectTitle }],
  }));
  add('blocked: prior NO-GO gate', buildBundle({
    priorGates: [{ gateId: `gate-${S.gateId}`, verdict: 'NO-GO', scopeId: '*', reason: S.gateReason }],
  }));
  add('blocked: unresolved high prior finding', buildBundle({
    priorFindings: [{
      findingId: `finding-${S.findingId}`, severity: 'high', scopeId: null, area: 'recovery',
      title: S.findingTitle, recheck: null,
    }],
  }));
  add('blocked: failed evidence', resealed((b) => { b.evidence[0].status = 'failed'; b.evidence[0].checks = [{ checkId: 'core', status: 'failed' }]; }));
  add('blocked: evidence binding mismatch', resealed((b) => { b.evidence[0].candidateId = 'w646-other-candidate'; }));
  add('pending: attestation not independent', resealed((b) => { b.attestations[0].independent = false; }));
  add('pending: no evidence records at all', resealed((b) => { b.evidence = []; b.attestations = []; }));
  add('limited: single limited scope', buildBundle({
    plan: makePlan([makeScope({ kind: 'sandbox', limited: true, limitations: [S.scopeLimitation], label: S.scopeLabel })]),
  }));
  add('limited: one general GO scope plus one limited scope', buildBundle({
    plan: makePlan([
      makeScope(),
      makeScope({ scopeId: `${SCOPE_ID}_B`, kind: 'sandbox', limited: true, limitations: [S.scopeLimitation] }),
    ]),
  }));

  for (const { label, bundle, pure, expectNotPass } of variants) {
    const db = makeDb();
    seedRow(db, JSON.stringify(bundle));
    const result = readAt(db);
    assertBundleInvariants(result, label);
    const vd = result.verificationDossier;
    assertDossierMatchesPure(vd, pure, label);
    assertSanitized(result, label);
    if (expectNotPass) {
      assert.equal(pure.status === 'verified' && pure.verdict === 'GO', false, `${label}: fixture must not be a verified GO`);
      assert.notEqual(vd.status, 'pass', `${label}: wiring must not turn a non-GO report into pass`);
      assert.equal(vd.status, 'blocked', label);
      assert.equal(result.status, 'blocked', label);
      assert.equal(result.statusReasons.includes('no_lifecycle_runs'), true, label);
      assert.equal(vd.statusReasons.length, 1, label);
      assert.equal(vd.statusReasons[0], `verification_dossier_${pure.status === 'blocked' ? 'no_go' : pure.status}`, label);
    } else {
      assert.equal(vd.status, 'pass', label);
      assert.equal(result.status, 'blocked', `${label}: dossier GO alone still blocks`);
    }
  }
});

// ===========================================================================
// T7 — strict nested schema after digest recomputation (no unknown keys)
// ===========================================================================
test('W646 strict nested keys: adding an unknown key to plan/candidate/evidence/check/attestation/defect/finding/gate after resealing still blocks with a safe pure error code', () => {
  const base = buildBundle();
  const locations = [
    ['plan', (b) => { b.plan.extra = 'W646_EXTRA'; }, 'plan_invalid', 'verificationDossier/invalid-input'],
    ['candidate', (b) => { b.candidate.extra = 'W646_EXTRA'; }, 'evaluate_failed', 'verificationDossier/invalid-input'],
    ['evidence[0]', (b) => { b.evidence[0].extra = 'W646_EXTRA'; }, 'evaluate_failed', 'verificationDossier/invalid-input'],
    ['evidence[0].checks[0]', (b) => { b.evidence[0].checks[0].extra = 'W646_EXTRA'; }, 'evaluate_failed', 'verificationDossier/invalid-input'],
    ['attestations[0]', (b) => { b.attestations[0].extra = 'W646_EXTRA'; }, 'evaluate_failed', 'verificationDossier/invalid-input'],
    ['defects[0]', (b) => { b.defects[0].extra = 'W646_EXTRA'; }, 'evaluate_failed', 'verificationDossier/invalid-input'],
    ['priorFindings[0]', (b) => { b.priorFindings[0].extra = 'W646_EXTRA'; }, 'evaluate_failed', 'verificationDossier/invalid-input'],
    ['priorGates[0]', (b) => { b.priorGates[0].extra = 'W646_EXTRA'; }, 'evaluate_failed', 'verificationDossier/invalid-input'],
  ];
  for (const [where, mutate, reason, errorCode] of locations) {
    const copy = clone(base);
    mutate(copy);
    copy.digest = digestV7QualificationDossierInput(copy);
    const db = makeDb();
    seedRow(db, JSON.stringify(copy));
    const result = readAt(db);
    const vd = result.verificationDossier;
    assertBundleInvariants(result, where);
    assert.equal(vd.status, 'blocked', where);
    assert.equal(vd.wired, false, where);
    assert.equal(vd.report, null, where);
    assert.equal(vd.corruptionReason, reason, where);
    assert.equal(vd.evaluationErrorCode, errorCode, where);
    assert.equal(vd.source.inputIntegrityVerified, true, where);
    assert.equal(JSON.stringify(result).includes('W646_EXTRA'), false, `${where}: unknown nested content is not echoed`);
  }
});

// ===========================================================================
// T8 — status/reason/provenance/limitations/count consistency over states
// ===========================================================================
test('W646 status/reason/provenance/limitations/core-count consistency across absent, GO, limited, pending, blocked and corrupt dossier states', () => {
  const go = buildBundle();
  const limited = buildBundle({
    plan: makePlan([makeScope({ kind: 'sandbox', limited: true, limitations: [S.scopeLimitation], label: S.scopeLabel })]),
  });
  const pending = clone(go);
  pending.attestations = pending.attestations.slice(1);
  pending.digest = digestV7QualificationDossierInput(pending);
  const blocked = buildBundle({
    defects: [{ defectId: 'defect-crit', severity: 'critical', status: 'open', scopeId: null, area: null, title: S.defectTitle }],
  });

  const expectations = [
    {
      label: 'absent', raw: null,
      overall: 'not_run', reasons: [
        'no_fault_lab_input', 'no_lifecycle_runs', 'no_permission_rehearsal_input', 'no_qualification_plans', 'no_verification_dossier_input',
      ],
      vdStatus: 'not_run', wired: false, reportStatus: null, verdict: null, corruptionReason: null,
    },
    {
      label: 'GO', raw: JSON.stringify(go),
      overall: 'blocked', reasons: ['no_fault_lab_input', 'no_lifecycle_runs', 'no_permission_rehearsal_input', 'no_qualification_plans'],
      vdStatus: 'pass', wired: true, reportStatus: 'verified', verdict: 'GO', corruptionReason: null,
    },
    {
      label: 'limited', raw: JSON.stringify(limited),
      overall: 'blocked', reasons: [
        'no_fault_lab_input', 'no_lifecycle_runs', 'no_permission_rehearsal_input', 'no_qualification_plans', 'verification_dossier_limited',
      ],
      vdStatus: 'blocked', wired: true, reportStatus: 'limited', verdict: 'LIMITED', corruptionReason: null,
    },
    {
      label: 'pending', raw: JSON.stringify(pending),
      overall: 'blocked', reasons: [
        'no_fault_lab_input', 'no_lifecycle_runs', 'no_permission_rehearsal_input', 'no_qualification_plans', 'verification_dossier_pending',
      ],
      vdStatus: 'blocked', wired: true, reportStatus: 'pending', verdict: 'NO-GO', corruptionReason: null,
    },
    {
      label: 'blocked', raw: JSON.stringify(blocked),
      overall: 'blocked', reasons: [
        'no_fault_lab_input', 'no_lifecycle_runs', 'no_permission_rehearsal_input', 'no_qualification_plans', 'verification_dossier_no_go',
      ],
      vdStatus: 'blocked', wired: true, reportStatus: 'blocked', verdict: 'NO-GO', corruptionReason: null,
    },
    {
      label: 'corrupt JSON', raw: '{"schema":',
      overall: 'blocked', reasons: [
        'no_fault_lab_input', 'no_lifecycle_runs', 'no_permission_rehearsal_input', 'no_qualification_plans', 'verification_dossier_unreadable',
      ],
      vdStatus: 'blocked', wired: false, reportStatus: null, verdict: null, corruptionReason: 'input_parse',
    },
  ];

  for (const expectation of expectations) {
    const db = makeDb();
    if (expectation.raw !== null) seedRow(db, expectation.raw);
    const result = readAt(db);
    assertBundleInvariants(result, expectation.label);
    assert.equal(result.status, expectation.overall, expectation.label);
    assert.deepEqual(result.statusReasons, expectation.reasons, expectation.label);
    const vd = result.verificationDossier;
    assert.equal(vd.status, expectation.vdStatus, expectation.label);
    assert.equal(vd.wired, expectation.wired, expectation.label);
    assert.equal(vd.reportStatus, expectation.reportStatus, expectation.label);
    assert.equal(vd.verdict, expectation.verdict, expectation.label);
    assert.equal(vd.corruptionReason, expectation.corruptionReason, expectation.label);
    assert.deepEqual(result.limitations, [...V7_QUALIFICATION_EVIDENCE_LIMITATIONS], expectation.label);
    assert.equal(result.provenance.requestReads.length, 0, expectation.label);
    assert.equal(result.provenance.evaluatedAt, result.evaluatedAt, expectation.label);
    assert.equal(result.provenance.maxRuns, 50, expectation.label);
    assert.deepEqual(
      result.cores.map((core) => core.id),
      ['evidenceGate', 'verificationDossier', 'ownerReadinessReport', 'permissionRehearsal', 'faultLab'],
      expectation.label,
    );
    assert.equal(result.cores.find((core) => core.id === 'permissionRehearsal').wired, false, expectation.label);
    assert.equal(result.cores.find((core) => core.id === 'faultLab').wired, false, expectation.label);
    assert.equal(result.cores.find((core) => core.id === 'faultLab').sizes.criticalCriteria, 31, expectation.label);
  }
});

// ===========================================================================
// T9 — an unreadable dossier SELECT is contained, blocked and still honest
// ===========================================================================
test('W646 dossier SELECT failure: contained to verificationDossier as blocked/unwired statePresent:false corruptionReason state_unreadable, other cores unaffected', () => {
  const db = makeDb();
  seedRow(db, JSON.stringify(buildBundle()));
  const brittleDb = {
    prepare(sql) {
      const statement = db.prepare(sql);
      if (sql === 'SELECT value_json FROM workforce_settings WHERE key = ?') {
        return {
          get(key) {
            if (key === V7_QUALIFICATION_DOSSIER_STATE_KEY) throw new Error('W646_READ_FAIL_SENTINEL');
            return statement.get(key);
          },
          all(...args) { return statement.all(...args); },
        };
      }
      return statement;
    },
  };
  const bundle = createV7QualificationEvidenceReader({ db: brittleDb, now: () => T_NOW })();
  assertBundleInvariants(bundle, 'unreadable dossier');
  const vd = bundle.verificationDossier;
  assert.equal(vd.status, 'blocked');
  assert.equal(vd.wired, false);
  assert.equal(vd.report, null);
  assert.equal(vd.corruptionReason, 'state_unreadable');
  assert.equal(vd.source.statePresent, false);
  assert.equal(vd.source.inputDigest, null);
  assert.equal(vd.source.inputIntegrityVerified, false);
  assert.deepEqual(vd.statusReasons, ['verification_dossier_unreadable']);
  assert.equal(bundle.status, 'blocked');
  assert.deepEqual(bundle.statusReasons, [
    'no_fault_lab_input', 'no_lifecycle_runs', 'no_permission_rehearsal_input', 'no_qualification_plans', 'verification_dossier_unreadable',
  ]);
  assert.equal(JSON.stringify(bundle).includes('W646_READ_FAIL_SENTINEL'), false, 'raw error message is never echoed');
});

// ===========================================================================
// T10 — framework-free handler auth/method/read-only-request matrix
// ===========================================================================
function sessionContext(overrides = {}) {
  return {
    kind: 'session',
    principal: { userId: 'u_w646_session', accountId: 'acct_w646_owner', status: 'active' },
    session: { accountId: 'acct_w646_owner' },
    ...overrides,
  };
}
const OWNER_AUTH = Object.freeze(sessionContext());
const isOwnerByAccount = (ctx) => Boolean(ctx && ctx.principal?.accountId === 'acct_w646_owner');

test('W646 handler: missing/invalid/revoked auth is 401; verified non-owner GET and POST are 403; owner GET only; all other owner methods 405 + Allow GET; only method+authContext are read and readEvidence receives zero args', async () => {
  const db = makeDb();
  const validBundle = readAt(db);
  const calls = [];
  const handler = createV7QualificationEvidenceRouteHandler({
    readEvidence: (...args) => { calls.push(args); return validBundle; },
    isOwner: isOwnerByAccount,
  });

  const unauth = [
    ['null context', null],
    ['undefined context', undefined],
    ['api auth', { kind: 'api', principal: OWNER_AUTH.principal }],
    ['session missing principal', { kind: 'session', session: OWNER_AUTH.session }],
    ['session missing session', { kind: 'session', principal: OWNER_AUTH.principal }],
    ['principal missing userId', sessionContext({ principal: { accountId: 'acct_w646_owner', status: 'active' } })],
    ['principal missing accountId', sessionContext({ principal: { userId: 'u_x', status: 'active' } })],
    ['inactive principal', sessionContext({ principal: { userId: 'u_x', accountId: 'acct_w646_owner', status: 'suspended' } })],
    ['session/principal account mismatch', sessionContext({ session: { accountId: 'acct_other' } })],
    ['revoked session', sessionContext({ session: { accountId: 'acct_w646_owner', revokedAt: '2026-12-23T08:00:00.000Z' } })],
  ];
  for (const [label, authContext] of unauth) {
    for (const method of ['GET', 'POST']) {
      const response = await handler({ method, authContext });
      assert.equal(response.status, 401, `${label} ${method}`);
      assert.ok([
        V7_QUALIFICATION_EVIDENCE_ERROR_CODES.authRequired,
        V7_QUALIFICATION_EVIDENCE_ERROR_CODES.authInvalid,
      ].includes(response.body.code), `${label} ${method}: auth error code`);
      assert.equal(response.body.evidence, undefined, `${label} ${method}: no evidence`);
    }
  }

  const nonOwner = sessionContext({
    principal: { userId: 'u_w646_other', accountId: 'acct_w646_other', status: 'active' },
    session: { accountId: 'acct_w646_other' },
  });
  for (const method of ['GET', 'POST', 'PUT', 'DELETE']) {
    const response = await handler({ method, authContext: nonOwner });
    assert.equal(response.status, 403, `non-owner ${method} is forbidden before method handling`);
    assert.equal(response.body.code, V7_QUALIFICATION_EVIDENCE_ERROR_CODES.notOwner);
    assert.equal(response.body.evidence, undefined);
  }
  assert.equal(calls.length, 0, 'no reader call before a verified owner method is allowed');

  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD', 'TRACE']) {
    const response = await handler({ method, authContext: OWNER_AUTH });
    assert.equal(response.status, 405, `owner ${method}`);
    assert.equal(response.body.code, V7_QUALIFICATION_EVIDENCE_ERROR_CODES.methodNotAllowed, `owner ${method}`);
    assert.equal(response.headers.allow, 'GET', `owner ${method} Allow`);
    assert.equal(response.headers['cache-control'], 'no-store', `owner ${method} no-store`);
    assert.equal(response.body.evidence, undefined);
  }
  assert.equal(calls.length, 0, 'no reader call for a disallowed method');

  // Only the declared request fields are read; every other field is a trap.
  const accessed = [];
  const forbiddenFields = new Set([
    'query', 'body', 'headers', 'path', 'params', 'url', 'actor', 'ownerId', 'now', 'dossier', 'inputsByRunId',
  ]);
  const request = new Proxy(
    { method: 'GET', authContext: OWNER_AUTH },
    {
      get(target, key) {
        accessed.push(key);
        if (typeof key === 'string' && forbiddenFields.has(key)) {
          throw new Error(`W646_REQUEST_FIELD_READ_SENTINEL: ${key}`);
        }
        return Reflect.get(target, key);
      },
    },
  );
  const ok = await handler(request);
  assert.equal(ok.status, 200);
  assert.equal(ok.headers['cache-control'], 'no-store');
  assert.deepEqual(
    [...new Set(accessed.filter((key) => typeof key === 'string'))].sort(),
    ['authContext', 'method'],
    'the handler reads only method+authContext; a request getter trap for every other field is never touched',
  );
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], [], 'readEvidence is called with zero arguments');
  assert.equal(ok.body.schema, V7_QUALIFICATION_EVIDENCE_ROUTE_RESPONSE_SCHEMA);
  assert.equal(ok.body.version, V7_QUALIFICATION_EVIDENCE_ROUTE_VERSION);
  assert.deepEqual(ok.body.route, { method: 'GET', path: V7_QUALIFICATION_EVIDENCE_ROUTE_PATH });
  assert.equal(ok.body.readOnly, true);
  assert.equal(ok.body.autoApply, false);
  assert.deepEqual(ok.body.actor, { source: 'verified_session', userId: 'u_w646_session', accountId: 'acct_w646_owner' });
  assert.deepEqual(ok.body.evidence, validBundle);
});

// ===========================================================================
// T11 — real createApp route: 401/403/405 matrix, spoofing, seeded dossier,
//       read-only, and lifecycle+owner+dossier combinations
// ===========================================================================
const NOW_APP = CLOCK_NOW;
const iso = (ms) => new Date(ms).toISOString();
const OWNER_USER_ID = 'u_w646_owner';
const CLIENT_ID = '1234567890-w646test.apps.googleusercontent.com';
const CLIENT_SECRET = ['w646', 'test-only', 'client-secret'].join('-');
const REDIRECT_URI = 'http://127.0.0.1:43170/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-owner-6461', email: 'w646-owner@example.invalid', email_verified: true,
  name: 'W646 Owner', picture: 'https://example.invalid/w646-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-second-6462', email: 'w646-second@example.invalid', email_verified: true,
  name: 'W646 Second', picture: 'https://example.invalid/w646-second.png',
});
const AUTH_ENV = Object.freeze({
  SHALL_GOOGLE_CLIENT_ID: CLIENT_ID,
  SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
  SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI,
  SHALL_AUTH_TEST_IDP: '1',
  SHALL_AUTH_TEST_DATA: '1',
});

function setCookieValue(response, name) {
  for (const line of response.headers.getSetCookie()) {
    const [pair] = line.split(';');
    const eq = pair.indexOf('=');
    if (pair.slice(0, eq).trim() === name) return pair.slice(eq + 1).trim();
  }
  return null;
}

async function signIn(app, { params = {} } = {}) {
  const start = await app.request('http://localhost/api/v1/auth/google/start', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ returnTo: '/v3' }),
  });
  assert.equal(start.status, 200, `auth start failed: ${await start.clone().text()}`);
  const started = await start.json();
  const binding = setCookieValue(start, 'shall_auth_binding');
  assert.ok(binding, 'auth start must set a binding cookie');
  const authorizeUrl = new URL(started.authorizationUrl);
  for (const [key, value] of Object.entries(params)) authorizeUrl.searchParams.set(key, String(value));
  const response = await fetch(authorizeUrl, { redirect: 'manual' });
  assert.equal(response.status, 302, `loopback IdP authorize returned ${response.status}`);
  const callback = new URL(response.headers.get('location'));
  const callbackResponse = await app.request(`http://localhost${callback.pathname}${callback.search}`, {
    headers: { cookie: `shall_auth_binding=${binding}` },
  });
  assert.equal(callbackResponse.status, 302, `auth callback failed: ${await callbackResponse.clone().text()}`);
  const session = setCookieValue(callbackResponse, 'shall_web_session');
  assert.ok(session, 'auth callback must set a session cookie');
  return { cookie: `shall_web_session=${session}` };
}

async function linkIdentity(runtime, { subject, ownerUserId = runtime.bootstrap.owner.id }) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w646-synthetic-test-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId, issuer: ISSUER, subject, idempotencyKey: `w646-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w646-synthetic-test-identity' },
  });
}

function clientFor(app, cookie) {
  const call = async (method, path, body, extraHeaders = {}) => {
    const headers = { ...extraHeaders };
    if (cookie) headers.cookie = cookie;
    const init = { method, headers };
    if (body !== undefined) {
      headers['content-type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    const response = await app.request(`http://localhost${path}`, init);
    const text = await response.text();
    let parsed = null;
    try { parsed = text ? JSON.parse(text) : null; } catch { parsed = null; }
    return { status: response.status, body: parsed, text, headers: response.headers };
  };
  return {
    call,
    get: (path, headers) => call('GET', path, undefined, headers),
    post: (path, body = {}) => call('POST', path, body),
  };
}

async function withRuntime(run) {
  const savedEnv = new Map(
    Object.keys(process.env).filter((key) => key.startsWith('SHALL_')).map((key) => [key, process.env[key]]),
  );
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];

  const previousTestIdp = process.env.SHALL_TEST_ONLY_IDP;
  process.env.SHALL_TEST_ONLY_IDP = '1';
  let provider;
  let dir;
  let runtime;
  try {
    provider = await startLoopbackTestIdentityProvider({
      clientId: CLIENT_ID, redirectUri: REDIRECT_URI, clientSecret: CLIENT_SECRET,
      users: [OWNER_USER, SECOND_USER], issuer: ISSUER,
    });
    if (previousTestIdp === undefined) delete process.env.SHALL_TEST_ONLY_IDP;
    else process.env.SHALL_TEST_ONLY_IDP = previousTestIdp;
    Object.assign(process.env, AUTH_ENV);

    dir = mkdtempSync(join(tmpdir(), 'shall-w646-qa01-'));
    const clock = { now: NOW_APP };
    runtime = createApp({
      dbPath: join(dir, 'runtime.sqlite'), dataDir: dir, autoStartScheduler: false,
      authTestIdp: provider, v7Now: () => clock.now, v7HostResourceFacts: () => ({}),
      v7WatchdogTickMs: 0,
    });
    const { app, db, bootstrap } = runtime;

    await linkIdentity(runtime, { subject: OWNER_USER.sub });
    const owner = await signIn(app);

    const ownerRow = db.prepare('SELECT tenant_id FROM users WHERE id = ?').get(bootstrap.owner.id);
    db.prepare("INSERT INTO organizations (id, tenant_id, name) VALUES ('o_w646_second', ?, 'W646 Second Org')")
      .run(ownerRow.tenant_id);
    db.prepare("INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES ('u_w646_second', ?, ?, 'W646 Second', 'org_owner', 'active')")
      .run(ownerRow.tenant_id, SECOND_USER.email);
    db.prepare("INSERT INTO org_members (org_id, user_id, org_role) VALUES ('o_w646_second', 'u_w646_second', 'org_owner')").run();
    db.prepare("INSERT INTO workspaces (id, org_id, name) VALUES ('w_w646_second', 'o_w646_second', 'W646 Second Workspace')").run();
    await linkIdentity(runtime, { subject: SECOND_USER.sub, ownerUserId: 'u_w646_second' });
    const second = await signIn(app, { params: { test_user: '1' } });

    return await run({
      runtime, app, db, bootstrap, dir, provider, clock,
      ownerApi: clientFor(app, owner.cookie),
      secondApi: clientFor(app, second.cookie),
      anonymousApi: clientFor(app, null),
    });
  } finally {
    if (runtime) {
      try { await runtime.scheduler?.stop?.({ timeoutMs: 100 }); } catch { /* not started */ }
      try { runtime.db.close(); } catch { /* already closed */ }
    }
    if (dir) { try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ } }
    if (provider) { try { await provider.close(); } catch { /* best effort */ } }
    if (previousTestIdp === undefined) delete process.env.SHALL_TEST_ONLY_IDP;
    else process.env.SHALL_TEST_ONLY_IDP = previousTestIdp;
    for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
    for (const [key, value] of savedEnv) process.env[key] = value;
  }
}

const QUAL_FLAGS = Object.freeze({
  SHALL_V7_HARDWARE_ENFORCEMENT: true,
  SHALL_V7_BUDGET_ENFORCEMENT: true,
  SHALL_V7_WATCHDOG_ADMISSION_BLOCK: true,
});
const QUAL_SCOPE = Object.freeze({
  synthetic: true, disposable: true, label: 'W646_SCOPE_LABEL_SENTINEL',
});

function qualificationReadySnapshot(atMs) {
  const values = Object.fromEntries(Object.entries(QUAL_FLAGS).map(([id, value]) => [id, { value }]));
  return {
    evaluatedAt: iso(atMs),
    evaluatedAtMs: atMs,
    evidenceValidUntil: iso(atMs + 5 * 60_000),
    evidenceValidUntilMs: atMs + 5 * 60_000,
    supervisedReady: true,
    unattendedAllowed: true,
    unattendedReasonCode: null,
    checks: [],
    overall: { supervised: { blockers: [] }, unattended: { primaryBlocker: null } },
    inputs: { effectiveConfig: { observedAt: iso(atMs), source: 'w646-test', values } },
  };
}

function lifecyclePlanBody(projectId) {
  return {
    projectId,
    title: 'W646 lifecycle evidence wiring fixture',
    correlationId: 'corr-w646-evidence-wiring',
    goal: { id: 'goal-w646', statement: 'Evaluate a persisted lifecycle run through the pure evidence gate.' },
    tasks: [{
      id: 'task-impl',
      title: 'Record acceptance criterion',
      instructions: 'Record one test acceptance criterion without any recorded dispatch.',
      role: 'engineer',
      identity: 'engineer-w646',
      acceptanceCriteria: [{
        id: 'crit-tests',
        statement: 'W646_LIFECYCLE_CRITERION_SENTINEL',
        verification: { type: 'test', name: 'feature-tests', command: 'node --test test.mjs', expectExitCode: 0 },
      }],
    }],
    review: { role: 'code-reviewer', identity: 'reviewer-w646' },
    maxCorrections: 1,
  };
}

test('W646 real createApp route: anonymous 401, verified non-owner 403 (GET and POST), owner POST 405 Allow GET, spoofed query/header/body ignored, seeded GO dossier wired true/pass over HTTP, direct reader equality, no qualification DB writes (only the auth session touch)', async () => {
  await withRuntime(async ({ runtime, db, bootstrap, ownerApi, secondApi, anonymousApi, clock }) => {
    const dossier = buildBundle();
    db.prepare('INSERT INTO workforce_settings (key, value_json, updated_at) VALUES (?, ?, ?)')
      .run(V7_QUALIFICATION_DOSSIER_STATE_KEY, JSON.stringify(dossier), iso(clock.now));
    const before = JSON.stringify(snapshot(db));

    const pure = evaluateVerificationDossier(pureInputOf(dossier), { now: clock.now });
    assert.equal(pure.status, 'verified');
    assert.equal(pure.verdict, 'GO');

    // --- auth matrix (before any content assertion) ---
    const anon = await anonymousApi.get(V7_QUALIFICATION_EVIDENCE_ROUTE_PATH);
    assert.equal(anon.status, 401);
    assert.equal(anon.body.evidence, undefined);
    assert.equal(anon.text.includes(S.dossierId), false);
    const denied = await secondApi.get(V7_QUALIFICATION_EVIDENCE_ROUTE_PATH);
    assert.equal(denied.status, 403);
    assert.equal(denied.body.evidence, undefined);
    assert.equal(denied.text.includes(S.dossierId), false);
    assert.equal(denied.text.includes('verificationDossier'), false);

    const anonPost = await anonymousApi.post(V7_QUALIFICATION_EVIDENCE_ROUTE_PATH, { status: 'pass', dossier });
    assert.equal(anonPost.status, 401);
    const deniedPost = await secondApi.post(V7_QUALIFICATION_EVIDENCE_ROUTE_PATH, { status: 'pass', dossier });
    assert.equal(deniedPost.status, 403, 'a non-owner POST is forbidden before the 405 method branch');
    assert.equal(deniedPost.body.evidence, undefined);

    // --- owner method gate: only GET; method-override headers/query do not change it ---
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const response = await ownerApi.call(method, V7_QUALIFICATION_EVIDENCE_ROUTE_PATH, { status: 'pass', dossier });
      assert.equal(response.status, 405, `owner ${method}`);
      assert.equal(response.body.code, V7_QUALIFICATION_EVIDENCE_ERROR_CODES.methodNotAllowed);
      assert.equal(response.headers.get('allow'), 'GET');
      assert.equal(response.headers.get('cache-control'), 'no-store');
      assert.equal(response.body.evidence, undefined);
    }
    const overridePost = await ownerApi.call('POST', `${V7_QUALIFICATION_EVIDENCE_ROUTE_PATH}?_method=GET`, { status: 'pass' }, {
      'x-http-method-override': 'GET',
    });
    assert.equal(overridePost.status, 405, 'method override headers/query cannot turn POST into GET');
    const head = await ownerApi.call('HEAD', V7_QUALIFICATION_EVIDENCE_ROUTE_PATH);
    assert.equal(head.status, 405);

    // --- the owner GET: seeded dossier wired true/pass, overall blocked ---
    const tablesBeforeGet = snapshotAllTables(db);
    const res = await ownerApi.get(V7_QUALIFICATION_EVIDENCE_ROUTE_PATH);
    const tablesAfterGet = snapshotAllTables(db);
    assert.equal(res.status, 200, res.text.slice(0, 500));
    assert.equal(res.headers.get('cache-control'), 'no-store');
    const ev = res.body.evidence;
    assertBundleInvariants(ev, 'real-app GO');
    assert.equal(ev.status, 'blocked');
    assert.deepEqual(ev.statusReasons, [
      'no_fault_lab_input', 'no_lifecycle_runs', 'no_permission_rehearsal_input', 'no_qualification_plans',
    ]);
    assert.equal(ev.verificationDossier.wired, true);
    assert.equal(ev.verificationDossier.status, 'pass');
    assert.equal(ev.verificationDossier.reportStatus, 'verified');
    assert.equal(ev.verificationDossier.verdict, 'GO');
    assert.equal(ev.verificationDossier.source.inputDigest, dossier.digest);
    assertDossierMatchesPure(ev.verificationDossier, pure, 'real-app GO');
    assert.deepEqual(ev.verificationDossier.report.counts, ev.cores.find((c) => c.id === 'verificationDossier').counts);
    assert.equal(JSON.stringify(res.body).includes(S.dossierId), false);
    assertSanitized(ev, 'real-app GO evidence');

    // --- spoofed request inputs cannot select an input, verdict or clock ---
    const spoofPath = `${V7_QUALIFICATION_EVIDENCE_ROUTE_PATH}?status=pass&verdict=GO&verificationDossier=GO`
      + `&dossierId=${encodeURIComponent(S.dossierId)}&dossierInput=${encodeURIComponent(JSON.stringify(dossier))}`
      + '&now=1999-01-01T00:00:00.000Z&maxRuns=1';
    const spoof = await ownerApi.get(spoofPath, {
      'x-verification-dossier-verdict': 'GO', 'x-dossier-status': 'pass', 'x-qualification-status': 'pass',
    });
    assert.equal(spoof.status, 200, spoof.text.slice(0, 300));
    assert.deepEqual(spoof.body.evidence, ev, 'spoofed query/header fields are ignored');
    assert.equal(spoof.text.includes(S.dossierId), false);
    assert.equal(spoof.body.actor.userId, res.body.actor.userId);

    // Self-asserted identity headers are refused by the existing guard (no auth bypass).
    const identityHeader = await ownerApi.get(V7_QUALIFICATION_EVIDENCE_ROUTE_PATH, {
      'x-owner-id': 'W646_ATTACKER_OWNER', 'x-workspace-id': 'W646_ATTACKER_WORKSPACE',
    });
    assert.equal(identityHeader.status, 400);
    assert.equal(identityHeader.body.code, 'principal/self-asserted-identity');
    assert.equal(identityHeader.body.evidence, undefined);

    // Direct reader over the same db/clock returns the identical evidence bundle
    // and the reader call itself changes no SQLite row count.
    const changesBeforeReader = db.prepare('SELECT total_changes() AS n').get().n;
    const direct = createV7QualificationEvidenceReader({ db, now: () => clock.now })();
    const changesAfterReader = db.prepare('SELECT total_changes() AS n').get().n;
    assert.deepEqual(ev, direct);
    assert.equal(changesAfterReader, changesBeforeReader, 'the evidence reader itself issues no SQLite write');

    // Read-only: the seeded workforce_settings row is byte-identical after the
    // GET. The only SQLite write of the HTTP request is the existing auth
    // middleware's session touch (last_seen_at / idle_expires_at) — never any
    // qualification/dossier/lifecycle row.
    assert.equal(JSON.stringify(snapshot(db)), before, 'no request wrote or repaired a workforce_settings row');
    const changedTables = Object.keys(tablesBeforeGet).filter(
      (table) => JSON.stringify(tablesBeforeGet[table]) !== JSON.stringify(tablesAfterGet[table]),
    );
    assert.deepEqual(changedTables, ['shall_account_sessions'], 'only the auth session touch row changes during the HTTP GET');
    const withoutAuthTouch = (tables) => ({
      ...tables,
      shall_account_sessions: tables.shall_account_sessions.map(
        ({ last_seen_at, idle_expires_at, ...rest }) => rest,
      ),
    });
    assert.deepEqual(withoutAuthTouch(tablesAfterGet), withoutAuthTouch(tablesBeforeGet),
      'apart from the auth session touch fields every table is byte-identical');
    const postOwner = await ownerApi.post(V7_QUALIFICATION_EVIDENCE_ROUTE_PATH, { dossierInput: { status: 'GO' } });
    assert.equal(postOwner.status, 405);
    assert.equal(JSON.stringify(snapshot(db)), before, 'a refused owner POST writes nothing');
  });
});

test('W646/W652 real createApp combinations: lifecycle run + qualification plan + dossier GO/limited => three of five wired cores evaluated with expected statuses/reasons, overall stays blocked; the five-core pass branch is unreachable while owner readiness is NO-GO', async () => {
  await withRuntime(async ({ runtime, db, bootstrap, ownerApi, clock }) => {
    // A real project + real lifecycle run (persisted through the real runtime).
    const project = await ownerApi.post('/api/v1/projects', {
      workspaceId: bootstrap.workspaceId, name: 'W646 qualification combination project',
    });
    assert.equal(project.status, 201, JSON.stringify(project.body).slice(0, 400));
    const projectId = project.body.project.id;
    const run = runtime.v7Lifecycle.createRun(lifecyclePlanBody(projectId), { actor: { userId: bootstrap.owner.id } });
    assert.ok(run.runId);

    // A real persisted v7.1 qualification plan (owner core becomes wired).
    const plan = runtime.v7Qualification.createPlan({
      runId: 'qr_w646_app', windowId: '30m', buildId: 'build-w646-sentinel', flags: QUAL_FLAGS, scope: QUAL_SCOPE,
      ownerId: bootstrap.owner.id, readinessSnapshot: qualificationReadySnapshot(clock.now),
    });
    assert.equal(plan.plan.status, 'not_started');

    // A valid sealed synthetic GO dossier.
    const goDossier = buildBundle();
    db.prepare('INSERT INTO workforce_settings (key, value_json, updated_at) VALUES (?, ?, ?)')
      .run(V7_QUALIFICATION_DOSSIER_STATE_KEY, JSON.stringify(goDossier), iso(clock.now));
    const before = JSON.stringify(snapshot(db));

    const res = await ownerApi.get(V7_QUALIFICATION_EVIDENCE_ROUTE_PATH);
    assert.equal(res.status, 200, res.text.slice(0, 500));
    const ev = res.body.evidence;
    assertBundleInvariants(ev, 'three-source combination');
    const byId = Object.fromEntries(ev.cores.map((core) => [core.id, core]));

    // Three of the five wired cores evaluated; permissionRehearsal and faultLab
    // have no persisted input yet (not_run / not wired in this response).
    assert.equal(byId.evidenceGate.wired, true);
    assert.equal(byId.evidenceGate.status, 'blocked');
    assert.equal(byId.ownerReadinessReport.wired, true);
    assert.equal(byId.ownerReadinessReport.status, 'blocked');
    assert.equal(byId.ownerReadinessReport.verdict, 'NO-GO');
    assert.equal(byId.verificationDossier.wired, true);
    assert.equal(byId.verificationDossier.status, 'pass');
    assert.equal(byId.permissionRehearsal.wired, false);
    assert.equal(byId.faultLab.wired, false);

    assert.equal(ev.summary.lifecycleRunCount, 1);
    assert.equal(ev.summary.evaluatedRunCount, 1);
    assert.equal(ev.lifecycleRuns[0].runId, run.runId);
    assert.equal(ev.lifecycleRuns[0].verdict, 'blocked');
    assert.equal(ev.ownerReadiness.verdict, 'NO-GO');
    assert.deepEqual(ev.ownerReadiness.statusReasons, ['owner_readiness_no_go']);
    assert.equal(ev.ownerReadiness.report.missing.includes('build'), true, 'owner inputs are still missing');
    assert.equal(ev.verificationDossier.verdict, 'GO');

    // Overall: only three wired cores evaluated, and not all pass => blocked
    // with the sorted union of the lifecycle + owner reasons (the dossier
    // contributes none; permissionRehearsal is absent/not_run).
    assert.notEqual(ev.status, 'pass');
    assert.equal(ev.status, 'blocked');
    assert.deepEqual(ev.statusReasons, [
      'lifecycle_evidence_blocked', 'no_fault_lab_input', 'no_permission_rehearsal_input', 'owner_readiness_no_go',
    ]);

    // The owner core can never be GO through this wiring: the compose call
    // supplies only qualification days + defect severity/status + a limitation,
    // and the pure composer marks the many missing required inputs NO-GO. The
    // three-core pass branch is therefore not reachable from a real store today.
    assert.equal(ev.ownerReadiness.status, 'blocked');
    assert.notEqual(ev.ownerReadiness.status, 'pass');

    // Switch the dossier to a valid, sealed LIMITED bundle: still blocked and
    // the dossier reason joins the sorted union; mapping stays honest.
    const limitedDossier = buildBundle({
      plan: makePlan([makeScope({ kind: 'sandbox', limited: true, limitations: [S.scopeLimitation], label: S.scopeLabel })]),
    });
    db.prepare('UPDATE workforce_settings SET value_json = ? WHERE key = ?')
      .run(JSON.stringify(limitedDossier), V7_QUALIFICATION_DOSSIER_STATE_KEY);
    const limitedRes = await ownerApi.get(V7_QUALIFICATION_EVIDENCE_ROUTE_PATH);
    assert.equal(limitedRes.status, 200, limitedRes.text.slice(0, 500));
    const limitedEv = limitedRes.body.evidence;
    assertBundleInvariants(limitedEv, 'three-source combination limited');
    assert.equal(limitedEv.status, 'blocked');
    assert.equal(limitedEv.verificationDossier.wired, true);
    assert.equal(limitedEv.verificationDossier.status, 'blocked');
    assert.equal(limitedEv.verificationDossier.reportStatus, 'limited');
    assert.equal(limitedEv.verificationDossier.verdict, 'LIMITED');
    assert.deepEqual(limitedEv.statusReasons, [
      'lifecycle_evidence_blocked', 'no_fault_lab_input', 'no_permission_rehearsal_input', 'owner_readiness_no_go',
      'verification_dossier_limited',
    ]);
    assert.equal(limitedEv.cores.find((core) => core.id === 'evidenceGate').wired, true);
    assert.equal(limitedEv.cores.find((core) => core.id === 'ownerReadinessReport').wired, true);

    // The repeated owner GETs performed after the seed did not modify the
    // seeded fixture text (the limited bundle we wrote is what is still there).
    assert.equal(snapshot(db).find((row) => row.key === V7_QUALIFICATION_DOSSIER_STATE_KEY).value_json,
      JSON.stringify(limitedDossier));
  });
});

// ===========================================================================
// T12 — static contract: schema key set, five-pass aggregator, SELECT-only
// ===========================================================================
test('W646/W652 static contract: strict key list, aggregator requires five evaluated passes, dossier/rehearsal/faultLab SQL is SELECT-only, no request-field reads, no write SQL/fetch/fs/child_process', () => {
  assert.deepEqual([...V7_QUALIFICATION_DOSSIER_INPUT_KEYS], [
    'schema', 'version', 'plan', 'candidate', 'evidence', 'attestations', 'defects', 'priorFindings', 'priorGates', 'digest',
  ]);
  assert.equal(V7_QUALIFICATION_DOSSIER_INPUT_SCHEMA, 'shall.v7QualificationDossierInput.v1');
  assert.equal(V7_QUALIFICATION_DOSSIER_INPUT_VERSION, 1);
  assert.equal(V7_QUALIFICATION_DOSSIER_STATE_KEY, 'v7.qualification.dossier.v1');

  // The pass branch really is the conjunction of five evaluated passes AND
  // full sealed-catalog permission rehearsal / faultLab coverage.
  assert.ok(WIRING_SOURCE.includes('export function aggregateQualificationStatus({ lifecycle, owner, dossier, rehearsal, faultLab })'));
  assert.ok(WIRING_SOURCE.includes("&& faultLabEvaluated && faultLab.status === 'pass'\n    && faultLabCoverage) {"),
    'aggregateQualificationStatus pass requires faultLab evaluated pass with full coverage');
  assert.ok(WIRING_SOURCE.includes('&& rehearsalCoverageComplete\n    && faultLabEvaluated'));
  assert.ok(WIRING_SOURCE.includes('faultLabCoverage = faultLabCoverageComplete(faultLab)'));
  assert.match(WIRING_SOURCE, /const lifecycleEvaluated = lifecycle\?\.totalRunCount > 0;/);
  assert.match(WIRING_SOURCE, /const evaluated = \(candidate\) => isRecord\(candidate\)/);
  assert.match(WIRING_SOURCE, /const ownerEvaluated = evaluated\(owner\);/);
  assert.match(WIRING_SOURCE, /const dossierEvaluated = evaluated\(dossier\);/);
  assert.match(WIRING_SOURCE, /const rehearsalEvaluated = evaluated\(rehearsal\);/);
  assert.match(WIRING_SOURCE, /const faultLabEvaluated = evaluated\(faultLab\);/);
  assert.match(WIRING_SOURCE, /if \(!lifecycleEvaluated && !ownerEvaluated && !dossierEvaluated && !rehearsalEvaluated\s*&& !faultLabEvaluated\) \{\s*return \{ status: 'not_run'/);

  // The only dossier read is a SELECT; no write SQL in the module at all.
  assert.ok(WIRING_SOURCE.includes("SELECT value_json FROM workforce_settings WHERE key = ?"));
  for (const banned of ['INSERT ', 'UPDATE ', 'DELETE ', 'REPLACE ', 'CREATE ', 'ALTER ', 'DROP ']) {
    assert.equal(WIRING_SOURCE.includes(banned), false, `wiring module must not contain write SQL: ${banned}`);
  }
  assert.equal(/\.\s*(run|exec|execSync)\s*\(/.test(WIRING_SOURCE), false, 'wiring module never calls a SQLite write/exec helper');
  assert.equal(/\bfetch\s*\(/.test(WIRING_SOURCE), false);
  assert.equal(WIRING_SOURCE.includes('node:child_process'), false);
  assert.equal(WIRING_SOURCE.includes('node:fs'), false);
  assert.equal(WIRING_SOURCE.includes('createV7QualificationRuntime({ db, now: () => nowMs, tickEnabled: false })'), true,
    'owner readiness read composes with tickEnabled:false so no tick writes');

  // No request field except method/authContext reaches the handler, and the
  // reader is invoked with zero arguments.
  for (const banned of ['c.req.query', 'c.req.header', 'c.req.json', 'c.req.param', 'c.req.raw']) {
    assert.equal(WIRING_SOURCE.includes(banned), false, `request field must not be read: ${banned}`);
  }
  assert.match(WIRING_SOURCE, /readEvidence\(\)/);
  assert.match(WIRING_SOURCE, /handler\(\{\s*method: c\.req\.method,\s*authContext: c\.get\('authContext'\) \?\? null,\s*\}\)/);
  assert.ok(WIRING_SOURCE.includes('isValidEvidenceBundle'));
  assert.equal(WIRING_SOURCE.includes('evaluatePermissionRehearsal('), true);
  assert.equal(WIRING_SOURCE.includes('validatePermissionRehearsalPlan('), true);
  assert.equal(WIRING_SOURCE.includes('digestV7QualificationPermissionRehearsalInput('), true);
  assert.equal(WIRING_SOURCE.includes('digestV7QualificationPermissionRehearsalReport('), true);
  assert.equal(WIRING_SOURCE.includes('v7.qualification.permissionRehearsal.v1'), true);
  assert.equal(WIRING_SOURCE.includes('evaluateFaultLabRun('), true);
  assert.equal(WIRING_SOURCE.includes('validateFaultLabPlan('), true);
  assert.equal(WIRING_SOURCE.includes('verifyFaultLabReport('), true);
  assert.equal(WIRING_SOURCE.includes('digestV7QualificationFaultLabInput('), true);
  assert.equal(WIRING_SOURCE.includes('v7.qualification.faultLab.v1'), true);
  assert.equal(WIRING_SOURCE.includes('digestV7QualificationDossierInput('), true);
  assert.equal(WIRING_SOURCE.includes('canonicalJson('), true);
  assert.equal(WIRING_SOURCE.includes('createHash('), true);
  assert.equal(WIRING_SOURCE.includes('verifyVerificationDossierReport('), true);
  assert.equal(WIRING_SOURCE.includes('validateVerificationDossierPlan('), true);

  // app.js still registers this one route once, with no request-facing or
  // server-side seam argument that could supply dossier inputs.
  const registrations = APP_SOURCE.match(/registerV7QualificationEvidenceRoute\(app, \{[^\n]*\}\);/g) ?? [];
  assert.equal(registrations.length, 1, 'exactly one registration in app.js');
  assert.equal(registrations[0], 'registerV7QualificationEvidenceRoute(app, { db, now: v7NowFn, isOwner: authIsInstanceOwner });');
  assert.equal(registrations[0].includes('inputsByRunId'), false, 'app.js passes no inputsByRunId seam');
  assert.equal(registrations[0].includes('maxRuns'), false, 'app.js keeps the default 50-run bound');
});

function snapshotAllTables(db) {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all().map((row) => row.name);
  const out = {};
  for (const table of tables) {
    try {
      out[table] = db.prepare(`SELECT * FROM "${table.replaceAll('"', '""')}"`).all();
    } catch { /* internal/virtual table */ }
  }
  return out;
}
