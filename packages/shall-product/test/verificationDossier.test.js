import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import {
  VERIFICATION_DOSSIER_VERSION,
  VERIFICATION_DOSSIER_PLAN_SCHEMA,
  VERIFICATION_DOSSIER_REPORT_SCHEMA,
  VERIFICATION_DOSSIER_AREAS,
  VERIFICATION_DOSSIER_AREA_TITLES,
  VERIFICATION_DOSSIER_SCOPE_KINDS,
  VERIFICATION_DOSSIER_VERDICTS,
  VERIFICATION_DOSSIER_STATUSES,
  VERIFICATION_DOSSIER_EVIDENCE_STATUSES,
  VERIFICATION_DOSSIER_SEVERITIES,
  VERIFICATION_DOSSIER_DEFECT_STATUSES,
  VERIFICATION_DOSSIER_ATTESTATION_VERDICTS,
  VERIFICATION_DOSSIER_RECHECK_OUTCOMES,
  VERIFICATION_DOSSIER_KIORLY_SCOPE_ID,
  VERIFICATION_DOSSIER_DEFAULT_MAX_AGE_MS,
  VERIFICATION_DOSSIER_CAPABILITIES,
  VerificationDossierError,
  canonicalJson,
  digestVerificationDossierPlan,
  predeclareVerificationDossierPlan,
  validateVerificationDossierPlan,
  evaluateVerificationDossier,
  digestVerificationDossierReport,
  verifyVerificationDossierReport,
} from '../src/verificationDossier.js';

const T0 = Date.parse('2026-12-23T10:00:00.000Z');
const T_BUILD = Date.parse('2026-12-23T10:05:00.000Z');
const T_EVIDENCE = Date.parse('2026-12-23T10:10:00.000Z');
const T_ATTEST = Date.parse('2026-12-23T10:12:00.000Z');
const T_NOW = Date.parse('2026-12-23T10:20:00.000Z');

const BUILD_HASH = `sha256:${'a'.repeat(64)}`;
const OTHER_HASH = `sha256:${'b'.repeat(64)}`;
const CANDIDATE_ID = 'candidate-v10-rc1';
const BUILD_ID = 'build-2026-12-23-01';
const IMPLEMENTERS = ['impl-alice', 'impl-bob'];

function errorCode(fn) {
  try {
    fn();
  } catch (error) {
    return error instanceof VerificationDossierError ? error.code : `unexpected:${error && error.name}`;
  }
  return null;
}

function makePlan(scopes = [{ kind: 'general' }], policy = undefined) {
  return predeclareVerificationDossierPlan(
    { scopes, ...(policy === undefined ? {} : { policy }) },
    { now: T0 },
  );
}

function makeCandidate(overrides = {}) {
  return {
    candidateId: CANDIDATE_ID,
    buildId: BUILD_ID,
    buildHash: BUILD_HASH,
    builtAt: T_BUILD,
    implementerIds: [...IMPLEMENTERS],
    sourceRevision: '804ad13',
    ...overrides,
  };
}

function binding(overrides = {}) {
  return { candidateId: CANDIDATE_ID, buildId: BUILD_ID, buildHash: BUILD_HASH, ...overrides };
}

function evidenceId(scopeId, area) {
  return `ev:${scopeId}:${area}`;
}

function evidenceFor(plan) {
  const out = [];
  for (const scope of plan.scopes) {
    for (const area of VERIFICATION_DOSSIER_AREAS) {
      out.push({
        evidenceId: evidenceId(scope.scopeId, area),
        scopeId: scope.scopeId,
        area,
        ...binding(),
        status: 'passed',
        observedAt: T_EVIDENCE,
        evidenceRefs: [`receipt:${scope.scopeId}/${area}`],
        checks: [{ checkId: 'core', status: 'passed' }],
      });
    }
  }
  return out;
}

function attestationsFor(plan) {
  const out = [];
  for (const scope of plan.scopes) {
    for (const area of VERIFICATION_DOSSIER_AREAS) {
      out.push({
        attestationId: `att:${scope.scopeId}:${area}`,
        reviewerId: 'vendor-reviewer-1',
        reviewerName: 'Independent Vendor Reviewer',
        vendorId: 'independent-vendor',
        independent: true,
        cleanContext: true,
        scopeId: scope.scopeId,
        area,
        ...binding(),
        verdict: 'approved',
        attestedAt: T_ATTEST,
        signature: `sig:vendor:${scope.scopeId}:${area}`,
        evidenceRefs: [evidenceId(scope.scopeId, area)],
        assignmentRef: `assignment:${scope.scopeId}:${area}`,
      });
    }
  }
  return out;
}

function makeInput(plan, overrides = {}) {
  return {
    plan,
    candidate: makeCandidate(),
    evidence: evidenceFor(plan),
    attestations: attestationsFor(plan),
    defects: [],
    priorFindings: [],
    priorGates: [],
    ...overrides,
  };
}

function evaluateWith(plan, overrides = {}) {
  return evaluateVerificationDossier(makeInput(plan, overrides), { now: T_NOW });
}

function validRecheck(overrides = {}) {
  return {
    reviewerId: 'vendor-reviewer-2',
    reviewedAt: T_ATTEST,
    ...binding(),
    outcome: 'resolved',
    evidenceRefs: ['recheck:receipt:1'],
    regressionProtectionRefs: ['regression:test:protection:1'],
    ...overrides,
  };
}

function blockingFinding(overrides = {}) {
  return {
    findingId: 'finding:R05-01',
    severity: 'critical',
    area: 'recovery',
    title: 'Prior critical recovery finding',
    recheck: validRecheck(),
    ...overrides,
  };
}

function codesOf(items) {
  return items.map((item) => item.code);
}

/* ------------------------------------------------------------------ */
/* 1. Plan matrix                                                     */
/* ------------------------------------------------------------------ */

test('plan seals the ten required areas and scope matrix with a deterministic digest', () => {
  const plan = makePlan([
    { kind: 'capability', capabilityId: 'search' },
    { kind: 'general' },
    { kind: 'sandbox', limited: true, limitations: ['Synthetic fixtures only'] },
  ]);
  assert.equal(plan.schema, VERIFICATION_DOSSIER_PLAN_SCHEMA);
  assert.equal(plan.version, VERIFICATION_DOSSIER_VERSION);
  assert.equal(plan.predeclaredAt, T0);
  assert.deepEqual(plan.requiredAreas, [
    'functional',
    'architecture',
    'security',
    'performance',
    'accessibility',
    'ui',
    'data',
    'ai',
    'cost',
    'recovery',
  ]);
  assert.deepEqual(plan.requiredAreas, [...VERIFICATION_DOSSIER_AREAS]);
  assert.equal(VERIFICATION_DOSSIER_AREAS.length, 10);
  assert.equal(Object.keys(VERIFICATION_DOSSIER_AREA_TITLES).length, 10);
  assert.deepEqual(plan.scopes.map((scope) => scope.kind), ['sandbox', 'general', 'capability']);
  assert.equal(plan.scopes[0].scopeId, 'sandbox');
  assert.deepEqual(plan.scopes[0].limitations, ['Synthetic fixtures only']);
  assert.equal(plan.scopes[1].scopeId, 'general');
  assert.equal(plan.scopes[2].scopeId, 'capability:search');
  assert.equal(plan.scopes[2].capabilityId, 'search');
  assert.deepEqual(plan.policy, { maxAgeMs: VERIFICATION_DOSSIER_DEFAULT_MAX_AGE_MS });
  assert.equal(plan.digest, digestVerificationDossierPlan(plan));
  assert.equal(validateVerificationDossierPlan(plan), plan);

  // Input scope order does not change the sealed plan digest.
  const reordered = makePlan([
    { kind: 'sandbox', limited: true, limitations: ['Synthetic fixtures only'] },
    { kind: 'capability', capabilityId: 'search' },
    { kind: 'general' },
  ]);
  assert.equal(reordered.digest, plan.digest);

  assert.equal(
    errorCode(() => predeclareVerificationDossierPlan({ scopes: [{ kind: 'general' }] })),
    'verificationDossier/clock-required',
  );
  assert.equal(
    errorCode(() => predeclareVerificationDossierPlan({
      scopes: [{ kind: 'general', limited: true }],
    }, { now: T0 })),
    'verificationDossier/invalid-plan',
  );
  assert.equal(
    errorCode(() => predeclareVerificationDossierPlan({
      scopes: [{ kind: 'general', limitations: ['no limit flag'] }],
    }, { now: T0 })),
    'verificationDossier/invalid-plan',
  );
  assert.equal(
    errorCode(() => predeclareVerificationDossierPlan({
      scopes: [{ kind: 'general', scopeId: 'kiorly-review' }],
    }, { now: T0 })),
    'verificationDossier/reserved-scope',
  );
  assert.equal(
    errorCode(() => predeclareVerificationDossierPlan({
      scopes: [{ kind: 'capability', capabilityId: 'kiorly' }],
    }, { now: T0 })),
    'verificationDossier/reserved-scope',
  );
  assert.equal(
    errorCode(() => predeclareVerificationDossierPlan({
      scopes: [{ kind: 'kiorly_restricted' }],
    }, { now: T0 })),
    'verificationDossier/invalid-input',
  );
  assert.equal(
    errorCode(() => predeclareVerificationDossierPlan({
      scopes: [{ kind: 'general', unexpected: true }],
    }, { now: T0 })),
    'verificationDossier/invalid-input',
  );
  assert.equal(
    errorCode(() => predeclareVerificationDossierPlan({ scopes: [] }, { now: T0 })),
    'verificationDossier/invalid-plan',
  );

  // Tampering with the sealed plan is detected.
  const removedArea = JSON.parse(JSON.stringify(plan));
  removedArea.requiredAreas.pop();
  assert.equal(errorCode(() => validateVerificationDossierPlan(removedArea)), 'verificationDossier/plan-tampered');
  const weakenedScope = JSON.parse(JSON.stringify(plan));
  weakenedScope.scopes[0].limitations = ['weaker'];
  assert.equal(errorCode(() => validateVerificationDossierPlan(weakenedScope)), 'verificationDossier/plan-digest-mismatch');
  const badDigest = JSON.parse(JSON.stringify(plan));
  badDigest.digest = `sha256:${'0'.repeat(64)}`;
  assert.equal(errorCode(() => validateVerificationDossierPlan(badDigest)), 'verificationDossier/plan-digest-mismatch');
});

/* ------------------------------------------------------------------ */
/* 2. GO requires full independent coverage, zero blockers            */
/* ------------------------------------------------------------------ */

test('GO is returned only with all ten areas: independent, exact-candidate, fresh evidence and zero blockers', () => {
  const plan = makePlan();
  const input = makeInput(plan);
  assert.equal(input.evidence.length, 10);
  assert.equal(input.attestations.length, 10);

  const report = evaluateVerificationDossier(input, { now: T_NOW });
  assert.equal(report.schema, VERIFICATION_DOSSIER_REPORT_SCHEMA);
  assert.equal(report.version, VERIFICATION_DOSSIER_VERSION);
  assert.equal(report.status, 'verified');
  assert.equal(report.verdict, 'GO');
  assert.equal(report.evaluatedAt, T_NOW);
  assert.equal(report.candidate.candidateId, CANDIDATE_ID);
  assert.equal(report.candidate.buildId, BUILD_ID);
  assert.equal(report.candidate.buildHash, BUILD_HASH);
  assert.equal(report.kiorlyAccessAuthorized, false);
  assert.equal(report.kiorly.verdict, 'NO-GO');
  assert.equal(report.kiorly.realAccessAuthorized, false);
  assert.equal(report.kiorly.syntheticSuccessGrantsAccess, false);
  assert.equal(report.scopes.length, 1);
  assert.equal(report.scopes[0].status, 'verified');
  assert.equal(report.scopes[0].verdict, 'GO');
  assert.equal(report.scopes[0].areas.length, 10);
  for (const area of report.scopes[0].areas) {
    assert.equal(area.status, 'verified');
    assert.equal(area.evidenceStatus, 'passed');
    assert.equal(area.reviewStatus, 'verified');
    assert.deepEqual(area.issueCodes, []);
  }
  assert.equal(report.blockers.length, 0);
  assert.equal(report.pending.length, 0);
  assert.equal(report.counts.blockers, 0);
  assert.equal(report.counts.pending, 0);
  assert.equal(report.counts.areasRequired, 10);
  assert.equal(report.counts.areasVerified, 10);
  assert.equal(report.counts.acceptedEvidenceRecords, 10);
  assert.equal(report.counts.acceptedAttestations, 10);
  assert.equal(report.attestations.every((record) => record.accepted), true);
  assert.equal(report.evidence.every((record) => record.accepted), true);
  assert.equal(verifyVerificationDossierReport(report).valid, true);
  assert.equal(report.digest, digestVerificationDossierReport(report));
  assert.equal(Object.isFrozen(report), true);
  assert.equal(Object.isFrozen(report.scopes[0].areas), true);

  // Removing one fresh passing evidence record is a missing mandatory requirement, not a GO.
  const missingEvidence = makeInput(plan, {
    evidence: evidenceFor(plan).filter((record) => record.area !== 'recovery'),
  });
  const missingReport = evaluateVerificationDossier(missingEvidence, { now: T_NOW });
  assert.equal(missingReport.verdict, 'NO-GO');
  assert.equal(missingReport.status, 'blocked');
  assert.ok(codesOf(missingReport.blockers).includes('evidence_missing'));
  assert.equal(missingReport.scopes[0].areas.find((area) => area.area === 'recovery').status, 'blocked');

  // Removing one reviewer attestation leaves the review pending: no self-certification, no GO.
  const missingOneAttestation = makeInput(plan, {
    attestations: attestationsFor(plan).filter((record) => record.area !== 'cost'),
  });
  const pendingReport = evaluateVerificationDossier(missingOneAttestation, { now: T_NOW });
  assert.equal(pendingReport.verdict, 'NO-GO');
  assert.equal(pendingReport.status, 'pending');
  assert.ok(codesOf(pendingReport.pending).includes('independent_review_missing'));
  assert.equal(pendingReport.scopes[0].areas.find((area) => area.area === 'cost').reviewStatus, 'missing');
});

/* ------------------------------------------------------------------ */
/* 3. Per-scope verdicts and explicit LIMITED                         */
/* ------------------------------------------------------------------ */

test('verdicts are per scope: sandbox limited, general GO, capability GO, Kiorly always NO-GO', () => {
  const plan = makePlan([
    { kind: 'sandbox', limited: true, limitations: ['Synthetic fixtures only — no general qualification'] },
    { kind: 'general' },
    { kind: 'capability', capabilityId: 'search' },
  ]);
  const report = evaluateVerificationDossier(makeInput(plan), { now: T_NOW });
  const byId = Object.fromEntries(report.scopes.map((scope) => [scope.scopeId, scope]));

  assert.equal(byId.sandbox.verdict, 'LIMITED');
  assert.equal(byId.sandbox.status, 'limited');
  assert.equal(byId.sandbox.limited, true);
  assert.deepEqual(byId.sandbox.limitations, ['Synthetic fixtures only — no general qualification']);
  assert.equal(byId.general.verdict, 'GO');
  assert.equal(byId.general.status, 'verified');
  assert.equal(byId['capability:search'].kind, 'capability');
  assert.equal(byId['capability:search'].capabilityId, 'search');
  assert.equal(byId['capability:search'].verdict, 'GO');

  // The strictest non-Kiorly scope verdict is surfaced as the dossier verdict.
  assert.equal(report.verdict, 'LIMITED');
  assert.equal(report.status, 'limited');
  assert.deepEqual(report.scopes.map((scope) => scope.status), ['limited', 'verified', 'verified']);

  // Kiorly is never a declared scope and never receives GO.
  assert.equal(report.kiorly.scopeId, VERIFICATION_DOSSIER_KIORLY_SCOPE_ID);
  assert.equal(report.kiorly.verdict, 'NO-GO');
  assert.equal(report.kiorly.realAccessAuthorized, false);
  assert.equal(report.kiorly.syntheticSuccessGrantsAccess, false);
  assert.equal(report.kiorlyAccessAuthorized, false);
  assert.deepEqual(report.scopes.map((scope) => scope.scopeId).includes(VERIFICATION_DOSSIER_KIORLY_SCOPE_ID), false);
  assert.equal(VERIFICATION_DOSSIER_SCOPE_KINDS.includes('kiorly_restricted'), false);
  assert.equal(VERIFICATION_DOSSIER_VERDICTS.includes('GO'), true);
  assert.deepEqual(VERIFICATION_DOSSIER_STATUSES, ['pending', 'blocked', 'limited', 'verified']);
  assert.deepEqual(VERIFICATION_DOSSIER_EVIDENCE_STATUSES, ['passed', 'failed', 'skipped', 'inconsistent']);

  // Same sandbox scope without the explicit limited flag may earn GO for its own scope only.
  const nonLimitedPlan = makePlan([{ kind: 'sandbox' }]);
  const nonLimited = evaluateVerificationDossier(makeInput(nonLimitedPlan), { now: T_NOW });
  assert.equal(nonLimited.scopes[0].verdict, 'GO');
  assert.equal(nonLimited.scopes[0].limited, false);

  // A limited verdict always carries explicit limitations.
  const limited = report.scopes.find((scope) => scope.scopeId === 'sandbox');
  assert.ok(limited.limitations.length > 0);
});

/* ------------------------------------------------------------------ */
/* 4. Missing/self/non-independent review stays pending              */
/* ------------------------------------------------------------------ */

test('missing reviewer, self-review, non-independence or unclean context stays pending and NO-GO', () => {
  const plan = makePlan();

  const missing = evaluateWith(plan, { attestations: [] });
  assert.equal(missing.status, 'pending');
  assert.equal(missing.verdict, 'NO-GO');
  assert.equal(missing.counts.acceptedAttestations, 0);
  assert.equal(missing.pending.length, 10);
  assert.ok(missing.pending.every((item) => item.code === 'independent_review_missing'));
  assert.equal(missing.scopes[0].areas.every((area) => area.status === 'pending'), true);

  const selfReview = attestationsFor(plan).map((record) => ({ ...record, reviewerId: '  IMPL-ALICE  ' }));
  const selfReport = evaluateWith(plan, { attestations: selfReview });
  assert.equal(selfReport.status, 'pending');
  assert.equal(selfReport.verdict, 'NO-GO');
  assert.equal(selfReport.counts.acceptedAttestations, 0);
  assert.equal(selfReport.attestationRejections.length, 10);
  assert.ok(selfReport.attestationRejections.every((item) => item.codes.includes('self_review')));
  assert.ok(selfReport.pending.every((item) => item.code === 'self_review_invalid'));

  const notIndependent = attestationsFor(plan).map((record) => ({ ...record, independent: false }));
  const notIndependentReport = evaluateWith(plan, { attestations: notIndependent });
  assert.equal(notIndependentReport.status, 'pending');
  assert.equal(notIndependentReport.verdict, 'NO-GO');
  assert.ok(notIndependentReport.pending.every((item) => item.code === 'reviewer_not_independent'));
  assert.ok(notIndependentReport.attestationRejections.every((item) => item.codes.includes('not_independent')));

  const dirtyContext = attestationsFor(plan).map((record) => ({ ...record, cleanContext: false }));
  const dirtyReport = evaluateWith(plan, { attestations: dirtyContext });
  assert.equal(dirtyReport.status, 'pending');
  assert.equal(dirtyReport.verdict, 'NO-GO');
  assert.ok(dirtyReport.pending.every((item) => item.code === 'reviewer_context_not_clean'));

  // Structural attestation validation fails closed rather than silently certifying.
  const missingSignature = attestationsFor(plan);
  delete missingSignature[0].signature;
  assert.equal(errorCode(() => evaluateWith(plan, { attestations: missingSignature })), 'verificationDossier/invalid-input');
  const missingReviewer = attestationsFor(plan);
  delete missingReviewer[0].reviewerId;
  assert.equal(errorCode(() => evaluateWith(plan, { attestations: missingReviewer })), 'verificationDossier/invalid-input');
});

test('a stray invalid attestation does not invalidate an otherwise valid independent review', () => {
  const plan = makePlan();
  const extra = {
    ...attestationsFor(plan)[0],
    attestationId: 'att:general:functional:self',
    reviewerId: 'impl-bob',
  };
  const report = evaluateWith(plan, { attestations: [...attestationsFor(plan), extra] });
  assert.equal(report.verdict, 'GO');
  assert.equal(report.status, 'verified');
  assert.equal(report.counts.attestations, 11);
  assert.equal(report.counts.acceptedAttestations, 10);
  assert.equal(report.counts.rejectedAttestations, 1);
  assert.equal(report.attestationRejections[0].attestationId, extra.attestationId);
  assert.deepEqual(report.attestationRejections[0].codes, ['self_review']);
});

test('an attestation must reference the mapped passing evidence, bind the exact candidate and follow its evidence', () => {
  const plan = makePlan();

  const wrongRef = attestationsFor(plan).map((record) => (record.area === 'functional'
    ? { ...record, evidenceRefs: [evidenceId('general', 'security')] }
    : record));
  const wrongRefReport = evaluateWith(plan, { attestations: wrongRef });
  assert.equal(wrongRefReport.verdict, 'NO-GO');
  assert.equal(wrongRefReport.status, 'pending');
  assert.equal(wrongRefReport.attestationRejections.length, 1);
  assert.ok(wrongRefReport.attestationRejections[0].codes.includes('evidence_ref_mismatch'));
  assert.ok(codesOf(wrongRefReport.pending).includes('attestation_evidence_ref_mismatch'));

  const wrongBinding = attestationsFor(plan).map((record) => (record.area === 'functional'
    ? { ...record, buildHash: OTHER_HASH }
    : record));
  const wrongBindingReport = evaluateWith(plan, { attestations: wrongBinding });
  assert.equal(wrongBindingReport.verdict, 'NO-GO');
  assert.ok(wrongBindingReport.attestationRejections[0].codes.includes('binding_mismatch'));
  assert.ok(codesOf(wrongBindingReport.pending).includes('review_binding_mismatch'));

  const tooEarly = attestationsFor(plan).map((record) => (record.area === 'functional'
    ? { ...record, attestedAt: T_EVIDENCE - 1 }
    : record));
  const tooEarlyReport = evaluateWith(plan, { attestations: tooEarly });
  assert.equal(tooEarlyReport.status, 'pending');
  assert.equal(tooEarlyReport.verdict, 'NO-GO');
  assert.ok(tooEarlyReport.attestationRejections[0].codes.includes('before_evidence'));
  assert.ok(codesOf(tooEarlyReport.pending).includes('attestation_before_evidence'));

  const rejected = attestationsFor(plan).map((record) => (record.area === 'security'
    ? { ...record, verdict: 'rejected' }
    : record));
  const rejectedReport = evaluateWith(plan, { attestations: rejected });
  assert.equal(rejectedReport.status, 'pending');
  assert.equal(rejectedReport.verdict, 'NO-GO');
  assert.ok(rejectedReport.attestationRejections[0].codes.includes('review_rejected'));
  assert.ok(codesOf(rejectedReport.pending).includes('review_rejected'));

  const noEvidenceRefs = attestationsFor(plan);
  noEvidenceRefs[0].evidenceRefs = ['ev:does-not-exist'];
  const noRefsReport = evaluateWith(plan, { attestations: noEvidenceRefs });
  assert.equal(noRefsReport.verdict, 'NO-GO');
  assert.equal(noRefsReport.status, 'pending');
});

/* ------------------------------------------------------------------ */
/* 5. Mandatory failed/skipped/missing/stale/inconsistent blocks      */
/* ------------------------------------------------------------------ */

test('failed, skipped, inconsistent, contradictory-check and wrongly-bound evidence all block GO', () => {
  const plan = makePlan();
  const scenarios = [
    ['failed', (record) => ({ ...record, status: 'failed' }), 'evidence_failed'],
    ['skipped', (record) => ({ ...record, status: 'skipped' }), 'evidence_skipped'],
    ['inconsistent', (record) => ({ ...record, status: 'inconsistent' }), 'evidence_inconsistent'],
    ['binding mismatch', (record) => ({ ...record, buildHash: OTHER_HASH }), 'evidence_binding_mismatch'],
    ['check contradiction', (record) => ({
      ...record,
      status: 'passed',
      checks: [{ checkId: 'unit', status: 'passed' }, { checkId: 'e2e', status: 'failed' }],
    }), 'evidence_inconsistent'],
  ];
  for (const [label, patch, expectedCode] of scenarios) {
    const evidence = evidenceFor(plan).map((record) => (record.area === 'security' ? patch(record) : record));
    const report = evaluateWith(plan, { evidence });
    assert.equal(report.verdict, 'NO-GO', `${label}: verdict`);
    assert.equal(report.status, 'blocked', `${label}: status`);
    assert.ok(codesOf(report.blockers).includes(expectedCode), `${label}: expected ${expectedCode}`);
    assert.equal(report.scopes[0].areas.find((area) => area.area === 'security').status, 'blocked', label);
    assert.equal(report.counts.acceptedEvidenceRecords, 9, label);
  }
});

test('stale, pre-build and future evidence block; the plan freshness window is enforced', () => {
  const plan = makePlan();
  const tooOld = evidenceFor(plan).map((record) => (record.area === 'recovery'
    ? { ...record, observedAt: T_NOW - VERIFICATION_DOSSIER_DEFAULT_MAX_AGE_MS - 1 }
    : record));
  const staleReport = evaluateWith(plan, { evidence: tooOld });
  assert.equal(staleReport.verdict, 'NO-GO');
  assert.equal(staleReport.status, 'blocked');
  assert.ok(codesOf(staleReport.blockers).includes('evidence_stale'));
  assert.equal(staleReport.scopes[0].areas.find((area) => area.area === 'recovery').evidenceStatus, 'stale');

  const preBuild = evidenceFor(plan).map((record) => (record.area === 'recovery'
    ? { ...record, observedAt: T_BUILD - 1 }
    : record));
  const preBuildReport = evaluateWith(plan, { evidence: preBuild });
  assert.ok(codesOf(preBuildReport.blockers).includes('evidence_stale'));

  const future = evidenceFor(plan).map((record) => (record.area === 'recovery'
    ? { ...record, observedAt: T_NOW + 1 }
    : record));
  const futureReport = evaluateWith(plan, { evidence: future });
  assert.equal(futureReport.verdict, 'NO-GO');
  assert.ok(codesOf(futureReport.blockers).includes('evidence_inconsistent'));

  const shortPolicy = makePlan([{ kind: 'general' }], { maxAgeMs: 5 * 60 * 1000 });
  const shortPolicyReport = evaluateWith(shortPolicy);
  assert.equal(shortPolicyReport.verdict, 'NO-GO');
  assert.ok(codesOf(shortPolicyReport.blockers).includes('evidence_stale'));

  // A fresh attestation that is older than the plan window stays pending, not GO.
  const staleAttestation = attestationsFor(plan).map((record) => (record.area === 'cost'
    ? { ...record, attestedAt: T_BUILD - 1 }
    : record));
  const staleAttestationReport = evaluateWith(plan, { attestations: staleAttestation });
  assert.equal(staleAttestationReport.verdict, 'NO-GO');
  assert.equal(staleAttestationReport.status, 'pending');
  assert.ok(codesOf(staleAttestationReport.pending).includes('attestation_stale'));
});

/* ------------------------------------------------------------------ */
/* 6. Defects and prior findings                                      */
/* ------------------------------------------------------------------ */

test('an open critical or high defect blocks GO; medium/low or closed defects are reported only', () => {
  const plan = makePlan();
  const critical = evaluateWith(plan, {
    defects: [{ defectId: 'defect-critical', severity: 'critical', status: 'open', area: 'security', title: 'Isolation failure' }],
  });
  assert.equal(critical.verdict, 'NO-GO');
  assert.equal(critical.status, 'blocked');
  assert.ok(codesOf(critical.blockers).includes('critical_defect_open'));
  assert.equal(critical.scopes[0].areas.find((area) => area.area === 'security').status, 'blocked');
  assert.equal(critical.defects[0].blocking, true);

  const high = evaluateWith(plan, {
    defects: [{ defectId: 'defect-high', severity: 'high', status: 'open', scopeId: 'general' }],
  });
  assert.equal(high.verdict, 'NO-GO');
  assert.ok(codesOf(high.blockers).includes('high_defect_open'));

  const medium = evaluateWith(plan, {
    defects: [
      { defectId: 'defect-medium', severity: 'medium', status: 'open' },
      { defectId: 'defect-low', severity: 'low', status: 'open' },
      { defectId: 'defect-closed', severity: 'critical', status: 'closed' },
    ],
  });
  assert.equal(medium.verdict, 'GO');
  assert.equal(medium.status, 'verified');
  assert.equal(medium.counts.openDefects, 2);
  assert.equal(medium.counts.blockingDefects, 0);
  assert.equal(medium.defects.find((defect) => defect.defectId === 'defect-closed').blocking, false);
  assert.deepEqual(VERIFICATION_DOSSIER_SEVERITIES, ['critical', 'high', 'medium', 'low']);
  assert.deepEqual(VERIFICATION_DOSSIER_DEFECT_STATUSES, ['open', 'closed']);
});

test('prior critical/high findings require an independent recheck with regression-protection evidence', () => {
  const plan = makePlan();

  const missing = evaluateWith(plan, {
    priorFindings: [blockingFinding({ recheck: null })],
  });
  assert.equal(missing.verdict, 'NO-GO');
  assert.equal(missing.status, 'blocked');
  assert.ok(codesOf(missing.blockers).includes('prior_finding_not_rechecked'));
  assert.equal(missing.priorFindings[0].recheckStatus, 'missing');

  const unresolved = evaluateWith(plan, {
    priorFindings: [blockingFinding({ recheck: validRecheck({ outcome: 'unresolved' }) })],
  });
  assert.equal(unresolved.verdict, 'NO-GO');
  assert.ok(codesOf(unresolved.blockers).includes('prior_finding_unresolved'));
  assert.equal(unresolved.priorFindings[0].recheckStatus, 'unresolved');

  const noProtection = evaluateWith(plan, {
    priorFindings: [blockingFinding({ recheck: validRecheck({ regressionProtectionRefs: [] }) })],
  });
  assert.equal(noProtection.verdict, 'NO-GO');
  assert.ok(codesOf(noProtection.blockers).includes('regression_protection_missing'));

  const noRecheckEvidence = evaluateWith(plan, {
    priorFindings: [blockingFinding({ recheck: validRecheck({ evidenceRefs: [] }) })],
  });
  assert.equal(noRecheckEvidence.verdict, 'NO-GO');
  assert.ok(codesOf(noRecheckEvidence.blockers).includes('prior_finding_recheck_evidence_missing'));

  const selfRecheck = evaluateWith(plan, {
    priorFindings: [blockingFinding({ recheck: validRecheck({ reviewerId: 'impl-alice' }) })],
  });
  assert.equal(selfRecheck.verdict, 'NO-GO');
  assert.ok(codesOf(selfRecheck.blockers).includes('prior_finding_recheck_not_independent'));

  const wrongBinding = evaluateWith(plan, {
    priorFindings: [blockingFinding({ recheck: validRecheck({ buildHash: OTHER_HASH }) })],
  });
  assert.equal(wrongBinding.verdict, 'NO-GO');
  assert.ok(codesOf(wrongBinding.blockers).includes('prior_finding_binding_mismatch'));

  const resolved = evaluateWith(plan, { priorFindings: [blockingFinding()] });
  assert.equal(resolved.verdict, 'GO');
  assert.equal(resolved.status, 'verified');
  assert.equal(resolved.priorFindings[0].recheckStatus, 'satisfied');
  assert.equal(resolved.counts.requiredPriorFindings, 1);
  assert.equal(resolved.counts.satisfiedPriorFindings, 1);

  const mediumFinding = evaluateWith(plan, {
    priorFindings: [{ findingId: 'finding:medium', severity: 'medium', recheck: null }],
  });
  assert.equal(mediumFinding.verdict, 'GO');
  assert.equal(mediumFinding.priorFindings[0].requiredRecheck, false);
  assert.equal(mediumFinding.priorFindings[0].recheckStatus, 'not_required');
  assert.deepEqual(VERIFICATION_DOSSIER_RECHECK_OUTCOMES, ['resolved', 'unresolved']);
});

/* ------------------------------------------------------------------ */
/* 7. Stricter prior gates                                            */
/* ------------------------------------------------------------------ */

test('stricter prior gates cap a scope verdict and a prior NO-GO cannot be lifted by fresh evidence', () => {
  const plan = makePlan();

  const noGo = evaluateWith(plan, {
    priorGates: [{ gateId: 'R05-pending', verdict: 'NO-GO', reason: 'fault lab pending' }],
  });
  assert.equal(noGo.verdict, 'NO-GO');
  assert.equal(noGo.status, 'blocked');
  assert.ok(codesOf(noGo.blockers).includes('prior_gate_no_go'));
  assert.equal(noGo.scopes[0].computedVerdict, 'GO');
  assert.equal(noGo.scopes[0].priorGateCap, 'NO-GO');
  assert.deepEqual(noGo.scopes[0].appliedPriorGateIds, ['R05-pending']);
  assert.equal(noGo.priorGates[0].applied, true);
  assert.equal(noGo.counts.appliedPriorGates, 1);

  const limited = evaluateWith(plan, {
    priorGates: [{ gateId: 'R06-limited', verdict: 'LIMITED', reason: 'real elapsed windows pending' }],
  });
  assert.equal(limited.verdict, 'LIMITED');
  assert.equal(limited.status, 'limited');
  assert.equal(limited.blockers.length, 0);
  assert.equal(limited.scopes[0].computedVerdict, 'GO');
  assert.equal(limited.scopes[0].verdict, 'LIMITED');
  assert.equal(limited.scopes[0].priorGateCap, 'LIMITED');
  assert.deepEqual(limited.scopes[0].appliedPriorGateIds, ['R06-limited']);

  const previousGo = evaluateWith(plan, {
    priorGates: [{ gateId: 'old-go', verdict: 'GO' }],
  });
  assert.equal(previousGo.verdict, 'GO');
  assert.equal(previousGo.status, 'verified');
  assert.equal(previousGo.priorGates[0].applied, false);
  assert.equal(previousGo.counts.appliedPriorGates, 0);

  const twoScopes = makePlan([{ kind: 'general' }, { kind: 'capability', capabilityId: 'search' }]);
  const scoped = evaluateWith(twoScopes, {
    priorGates: [{ gateId: 'search-gate', verdict: 'NO-GO', scopeId: 'capability:search' }],
  });
  const general = scoped.scopes.find((scope) => scope.scopeId === 'general');
  const search = scoped.scopes.find((scope) => scope.scopeId === 'capability:search');
  assert.equal(general.verdict, 'GO');
  assert.equal(search.verdict, 'NO-GO');
  assert.equal(scoped.verdict, 'NO-GO');
  assert.equal(scoped.status, 'blocked');
  assert.ok(codesOf(scoped.blockers).every((code) => code === 'prior_gate_no_go'));

  assert.equal(
    errorCode(() => evaluateWith(plan, { priorGates: [{ gateId: 'g', verdict: 'NO-GO', scopeId: 'missing' }] })),
    'verificationDossier/unknown-scope',
  );
});

/* ------------------------------------------------------------------ */
/* 8. Kiorly boundary                                                 */
/* ------------------------------------------------------------------ */

test('synthetic success never authorizes real Kiorly access', () => {
  const plan = makePlan([
    { kind: 'sandbox', limited: true, limitations: ['Synthetic fixtures only'] },
    { kind: 'general' },
    { kind: 'capability', capabilityId: 'synthetic-rehearsal' },
  ]);
  const report = evaluateVerificationDossier(makeInput(plan), { now: T_NOW });
  assert.equal(report.verdict, 'LIMITED');
  assert.equal(report.kiorly.verdict, 'NO-GO');
  assert.equal(report.kiorly.realAccessAuthorized, false);
  assert.equal(report.kiorly.syntheticSuccessGrantsAccess, false);
  assert.equal(report.kiorly.state, 'not_authorized');
  assert.equal(report.kiorlyAccessAuthorized, false);
  assert.equal(VERIFICATION_DOSSIER_CAPABILITIES.grantsKiorlyAccess, false);
  assert.equal(report.boundary.grantsKiorlyAccess, false);
  assert.equal(JSON.stringify(report.scopes).includes('kiorly'), false);

  // Kiorly cannot be declared as a scope, capability or prior gate target.
  assert.equal(
    errorCode(() => makePlan([{ kind: 'capability', capabilityId: 'KIORLY-onboarding' }])),
    'verificationDossier/reserved-scope',
  );
  const planWithGeneral = makePlan();
  assert.equal(
    errorCode(() => evaluateWith(planWithGeneral, { priorGates: [{ gateId: 'g', verdict: 'GO', scopeId: 'kiorly' }] })),
    'verificationDossier/unknown-scope',
  );
});

/* ------------------------------------------------------------------ */
/* 9. Tamper digest                                                   */
/* ------------------------------------------------------------------ */

test('report digest detects tampering and the plan digest detects plan tampering', () => {
  const plan = makePlan();
  const report = evaluateWith(plan);
  const verified = verifyVerificationDossierReport(report);
  assert.equal(verified.valid, true);
  assert.equal(verified.digest, report.digest);
  assert.equal(verified.expectedDigest, report.digest);
  assert.equal(verified.reason, null);

  const clone = JSON.parse(JSON.stringify(report));
  assert.equal(verifyVerificationDossierReport(clone).valid, true);
  clone.scopes[0].verdict = 'LIMITED';
  assert.equal(verifyVerificationDossierReport(clone).valid, false);

  const clone2 = JSON.parse(JSON.stringify(report));
  clone2.candidate.buildHash = OTHER_HASH;
  assert.equal(verifyVerificationDossierReport(clone2).valid, false);

  const clone3 = JSON.parse(JSON.stringify(report));
  clone3.kiorly.realAccessAuthorized = true;
  assert.equal(verifyVerificationDossierReport(clone3).valid, false);

  const clone4 = JSON.parse(JSON.stringify(report));
  clone4.digest = 'sha256:' + '0'.repeat(64);
  assert.equal(verifyVerificationDossierReport(clone4).valid, false);

  assert.equal(verifyVerificationDossierReport(null).valid, false);
  assert.equal(verifyVerificationDossierReport({}).valid, false);
  assert.equal(verifyVerificationDossierReport({ schema: 'other' }).valid, false);

  const tamperedPlan = JSON.parse(JSON.stringify(plan));
  tamperedPlan.scopes[0].label = 'Something weaker';
  assert.equal(errorCode(() => validateVerificationDossierPlan(tamperedPlan)), 'verificationDossier/plan-digest-mismatch');
  assert.equal(errorCode(() => validateVerificationDossierPlan({ ...plan, requiredAreas: ['functional'] })), 'verificationDossier/plan-tampered');
  assert.equal(evaluateVerificationDossier(makeInput(plan), { now: T_NOW }).planDigest, plan.digest);
});

/* ------------------------------------------------------------------ */
/* 10. Determinism, order independence, purity, injected clock       */
/* ------------------------------------------------------------------ */

test('reports are deterministic, order-independent, tamper-detected, and input objects are not mutated', () => {
  const plan = makePlan([
    { kind: 'general' },
    { kind: 'capability', capabilityId: 'search' },
  ]);
  const base = makeInput(plan);
  const reversed = {
    ...base,
    evidence: [...base.evidence].reverse(),
    attestations: [...base.attestations].reverse(),
  };
  const a = evaluateVerificationDossier(base, { now: T_NOW });
  const b = evaluateVerificationDossier(reversed, { now: T_NOW });
  assert.equal(canonicalJson(a), canonicalJson(b));
  assert.equal(a.digest, b.digest);

  // Inputs may be frozen; evaluation must not mutate them.
  const frozenBase = JSON.parse(JSON.stringify(base));
  const freezeDeep = (value) => {
    if (value && typeof value === 'object' && !Object.isFrozen(value)) {
      Object.freeze(value);
      for (const key of Object.keys(value)) freezeDeep(value[key]);
    }
    return value;
  };
  freezeDeep(frozenBase);
  assert.doesNotThrow(() => evaluateVerificationDossier(frozenBase, { now: T_NOW }));

  // A different injected evaluation time changes the digest (freshness is time-relative).
  const later = evaluateVerificationDossier(base, { now: T_NOW + 1000 });
  assert.notEqual(a.digest, later.digest);
  assert.equal(later.evaluatedAt, T_NOW + 1000);

  // Duplicate ids, unknown scopes and malformed records fail closed.
  assert.equal(
    errorCode(() => evaluateVerificationDossier({
      ...base,
      evidence: [...base.evidence.slice(0, 9), base.evidence[0]],
    }, { now: T_NOW })),
    'verificationDossier/duplicate-id',
  );
  assert.equal(
    errorCode(() => evaluateVerificationDossier({
      ...base,
      evidence: [{ ...base.evidence[0], scopeId: 'not-in-plan' }],
    }, { now: T_NOW })),
    'verificationDossier/unknown-scope',
  );
  assert.equal(
    errorCode(() => evaluateVerificationDossier({ ...base, candidate: { ...base.candidate, buildHash: 'poor-hash' } }, { now: T_NOW })),
    'verificationDossier/invalid-digest',
  );
  assert.equal(
    errorCode(() => evaluateVerificationDossier({ ...base, candidate: { ...base.candidate, builtAt: T_NOW + 1 } }, { now: T_NOW })),
    'verificationDossier/candidate-from-future',
  );
  assert.equal(
    errorCode(() => evaluateVerificationDossier(base, { now: T0 - 1 })),
    'verificationDossier/plan-from-future',
  );
  assert.equal(
    errorCode(() => evaluateVerificationDossier(base)),
    'verificationDossier/clock-required',
  );
});

test('module purity: only node:crypto, no wall clock, randomness, filesystem, network or process access', () => {
  const source = readFileSync(fileURLToPath(new URL('../src/verificationDossier.js', import.meta.url)), 'utf8');
  const imports = [...source.matchAll(/^import[^\n]*from\s+['"]([^'"]+)['"]/gm)].map((match) => match[1]);
  assert.deepEqual(imports, ['node:crypto']);
  const forbidden = [
    /\bDate\s*\.\s*now\b/,
    /\bMath\s*\.\s*random\b/,
    /\bnew\s+Date\b/,
    /\bfetch\s*\(/,
    /\bXMLHttpRequest\b/,
    /\bprocess\s*\./,
    /\brequire\s*\(/,
    /\bfrom\s+['"](?:node:)?(?:fs|fs\/promises|net|http|https|child_process|os|worker_threads|dns)['"]/,
  ];
  for (const pattern of forbidden) assert.doesNotMatch(source, pattern, `forbidden pattern ${pattern}`);
  assert.equal(VERIFICATION_DOSSIER_CAPABILITIES.readsFilesystem, false);
  assert.equal(VERIFICATION_DOSSIER_CAPABILITIES.usesNetwork, false);
  assert.equal(VERIFICATION_DOSSIER_CAPABILITIES.spawnsProcesses, false);
  assert.equal(VERIFICATION_DOSSIER_CAPABILITIES.readsWallClock, false);
  assert.equal(VERIFICATION_DOSSIER_CAPABILITIES.usesRandomness, false);
  assert.equal(VERIFICATION_DOSSIER_CAPABILITIES.verifiesSignatures, false);
  assert.equal(VERIFICATION_DOSSIER_CAPABILITIES.grantsKiorlyAccess, false);
  assert.equal(VERIFICATION_DOSSIER_CAPABILITIES.runtimeWired, false);
  assert.equal(VERIFICATION_DOSSIER_CAPABILITIES.evaluatesInjectedEvidenceOnly, true);
});

test('the injected clock is called exactly once per predeclaration and evaluation', () => {
  const calls = [];
  const plan = predeclareVerificationDossierPlan(
    { scopes: [{ kind: 'general' }] },
    { clock: () => { calls.push('predeclare'); return T0; } },
  );
  assert.deepEqual(calls, ['predeclare']);
  const report = evaluateVerificationDossier(makeInput(plan), {
    clock: () => { calls.push('evaluate'); return T_NOW; },
  });
  assert.deepEqual(calls, ['predeclare', 'evaluate']);
  assert.equal(report.evaluatedAt, T_NOW);
  assert.equal(report.verdict, 'GO');
});
