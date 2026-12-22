import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  EVIDENCE_GATE_VERSION,
  EVIDENCE_GATE_PLAN_SCHEMA,
  EVIDENCE_GATE_REPORT_SCHEMA,
  EVIDENCE_GATE_DOMAINS,
  EVIDENCE_GATE_STATUSES,
  EVIDENCE_GATE_OUTCOMES,
  EVIDENCE_GATE_WAIVER_AUTHORITIES,
  EvidenceGateError,
  canonicalJson,
  predeclareEvidencePlan,
  evaluateEvidenceGate,
  digestEvidenceRecord,
  compareEvidenceBinding,
  createEvidenceGate,
} from '../src/evidenceGate.js';

const PREDECLARED_AT = Date.parse('2026-12-23T10:00:00.000Z');
const DISPATCH_AT = PREDECLARED_AT + 60_000;
const OBSERVED_AT = DISPATCH_AT + 60_000;
const REVIEWED_AT = OBSERVED_AT + 60_000;
const EVALUATED_AT = REVIEWED_AT + 60_000;
const MAX_AGE_MS = 60 * 60 * 1000;
const SOURCE_DIGEST = 'sha256:source-candidate-a';
const INTEGRATION_ID = 'integration-a';

function makeBinding(over = {}) {
  return {
    sourceDigest: SOURCE_DIGEST,
    dependencies: [{ name: 'node', version: '24.15.0', digest: 'sha256:deps-a' }],
    model: { provider: 'local-fixture', name: 'fixture-model', version: '1' },
    dataset: { name: 'synthetic-a', version: '1', digest: 'sha256:dataset-a' },
    policy: { name: 'release-policy', version: '1', digest: 'sha256:policy-a' },
    build: { id: 'build-a', digest: 'sha256:build-a' },
    environment: { os: 'macos', arch: 'arm64', runtime: 'node-24.15.0' },
    ...over,
  };
}

function criterion(over = {}) {
  return {
    id: 'unit',
    title: 'Unit check passes',
    domain: 'correctness',
    risk: 'high',
    threshold: { metric: 'passRate', comparator: 'gte', value: 1 },
    test: { command: 'npm run test:unit', version: 'node:test@24.15.0' },
    ...over,
  };
}

function makePlanInput(criteria = [criterion()], over = {}) {
  return {
    gateId: 'release-gate-1',
    dispatchAt: DISPATCH_AT,
    maxAgeMs: MAX_AGE_MS,
    declaredChangedFiles: ['src/a.js'],
    ...over,
    requiredDomains: over.requiredDomains ?? [...new Set(criteria.map((item) => item.domain))],
    criteria,
  };
}

function makePlan(criteria = [criterion()], over = {}) {
  return predeclareEvidencePlan(makePlanInput(criteria, over), { now: PREDECLARED_AT });
}

function evidenceFor(item, over = {}) {
  const { binding: bindingOver = {}, ...rest } = over;
  return {
    id: `ev-${item.id}-1`,
    criterionId: item.id,
    implementerId: 'worker-1',
    outcome: 'passed',
    observedAt: OBSERVED_AT,
    binding: makeBinding(bindingOver),
    test: { ...item.test },
    metrics: { passRate: 1 },
    integrated: true,
    integrationId: INTEGRATION_ID,
    ...rest,
  };
}

function reviewFor(item, record, over = {}) {
  return {
    id: `review-${item.id}-1`,
    reviewerId: 'reviewer-1',
    criterionId: item.id,
    evidenceId: record.id,
    evidenceDigest: digestEvidenceRecord(record),
    candidateDigest: SOURCE_DIGEST,
    verdict: 'approved',
    reviewedAt: REVIEWED_AT,
    ...over,
  };
}

function candidateFor(over = {}) {
  return {
    id: 'candidate-a',
    sourceDigest: SOURCE_DIGEST,
    integrated: true,
    integrationId: INTEGRATION_ID,
    actualChangedFiles: ['src/a.js'],
    ...over,
  };
}

function evaluate(plan, evidence, reviews, over = {}) {
  const input = {
    plan,
    evidence,
    reviews,
    waivers: over.waivers ?? [],
    candidate: over.candidate ?? candidateFor(),
    currentBinding: over.currentBinding ?? makeBinding(),
  };
  return evaluateEvidenceGate(input, { now: over.now ?? EVALUATED_AT });
}

function happySetup(criteria = [criterion()], planOver = {}, evidenceOverrides = []) {
  const plan = makePlan(criteria, planOver);
  const evidence = criteria.map((item, index) => evidenceFor(item, evidenceOverrides[index] ?? {}));
  const reviews = criteria.map((item, index) => reviewFor(item, evidence[index]));
  return { plan, evidence, reviews };
}

function criterionResult(report, id) {
  const found = report.criteria.find((item) => item.id === id);
  assert.ok(found, `report must contain criterion ${id}`);
  return found;
}

function freezeAll(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) freezeAll(value[key]);
  }
  return value;
}

test('predeclares a sealed immutable plan strictly before dispatch', () => {
  const input = makePlanInput([criterion()]);
  const plan = predeclareEvidencePlan(input, { now: PREDECLARED_AT });
  assert.equal(plan.schema, EVIDENCE_GATE_PLAN_SCHEMA);
  assert.equal(plan.version, EVIDENCE_GATE_VERSION);
  assert.equal(plan.predeclaredAt, PREDECLARED_AT);
  assert.equal(plan.dispatchAt, DISPATCH_AT);
  assert.equal(plan.maxAgeMs, MAX_AGE_MS);
  assert.match(plan.planDigest, /^sha256:[0-9a-f]{64}$/);
  assert.equal(plan.criteria.length, 1);
  assert.ok(Object.isFrozen(plan));
  assert.ok(Object.isFrozen(plan.criteria[0]));
  assert.throws(() => {
    plan.criteria[0].weight = 99;
  }, TypeError);

  const again = predeclareEvidencePlan(makePlanInput([criterion()]), { now: PREDECLARED_AT });
  assert.deepEqual(plan, again);
  const changed = predeclareEvidencePlan(makePlanInput([criterion({ weight: 2 })]), { now: PREDECLARED_AT });
  assert.notEqual(plan.planDigest, changed.planDigest);

  assert.throws(
    () => predeclareEvidencePlan(makePlanInput([criterion()], { dispatchAt: PREDECLARED_AT }), { now: PREDECLARED_AT }),
    (error) => error instanceof EvidenceGateError && error.code === 'evidenceGate/criteria_not_predeclared_before_dispatch',
  );
  assert.throws(
    () => predeclareEvidencePlan(makePlanInput([criterion()])),
    (error) => error instanceof EvidenceGateError && error.code === 'evidenceGate/missing-clock',
  );
});

test('requires a mandatory criterion for every declared quality domain and critical criteria mandatory', () => {
  assert.throws(
    () =>
      predeclareEvidencePlan(
        makePlanInput([criterion()], { requiredDomains: ['correctness', 'security'] }),
        { now: PREDECLARED_AT },
      ),
    (error) => error instanceof EvidenceGateError && error.code === 'evidenceGate/required_domain_not_covered',
  );
  assert.throws(
    () =>
      predeclareEvidencePlan(makePlanInput([criterion({ risk: 'critical', mandatory: false })]), {
        now: PREDECLARED_AT,
      }),
    (error) => error instanceof EvidenceGateError && error.code === 'evidenceGate/critical_criterion_must_be_mandatory',
  );
  assert.throws(
    () => predeclareEvidencePlan(makePlanInput([]), { now: PREDECLARED_AT }),
    (error) => error instanceof EvidenceGateError && error.code.startsWith('evidenceGate/'),
  );
});

test('passes only after verified threshold evidence and independent review', () => {
  const setup = happySetup();
  const report = evaluate(setup.plan, setup.evidence, setup.reviews);
  assert.equal(report.schema, EVIDENCE_GATE_REPORT_SCHEMA);
  assert.equal(report.verdict, 'pass');
  assert.equal(report.passed, true);
  assert.equal(report.blockers.length, 0);
  assert.equal(report.warnings.length, 0);
  assert.equal(report.evaluatedAt, EVALUATED_AT);
  assert.equal(report.planDigest, setup.plan.planDigest);
  assert.equal(report.scoring.method, 'verified_outcomes_only');
  assert.equal(report.scoring.declaredWeight, 1);
  assert.equal(report.scoring.verifiedWeight, 1);
  assert.equal(report.scoring.verifiedPercent, 100);
  assert.equal(report.scoring.mandatoryVerified, 1);
  assert.equal(report.scoring.mandatoryUnverified, 0);
  const result = criterionResult(report, 'unit');
  assert.equal(result.status, 'verified');
  assert.equal(result.verified, true);
  assert.equal(result.countedWeight, 1);
  assert.equal(result.review.reviewerId, 'reviewer-1');
  assert.equal(result.review.verdict, 'approved');
  assert.equal(result.evidence.id, 'ev-unit-1');
  assert.equal(result.evidence.evidenceDigest, digestEvidenceRecord(setup.evidence[0]));
  assert.equal(result.negativeControls.length, 0);
  assert.ok(Object.isFrozen(report));
  assert.ok(Object.isFrozen(result));
  assert.ok(Object.isFrozen(result.evidence));
  assert.match(report.reportDigest, /^sha256:[0-9a-f]{64}$/);
});

test('rejects implementer self-review and does not verify without an independent reviewer', () => {
  const item = criterion();
  const setup = happySetup([item]);
  const selfReview = [{ ...setup.reviews[0], reviewerId: '  WORKER-1 ' }];
  const report = evaluate(setup.plan, setup.evidence, selfReview);
  assert.equal(report.verdict, 'blocked');
  assert.equal(report.passed, false);
  const result = criterionResult(report, 'unit');
  assert.equal(result.status, 'pending_review');
  assert.equal(result.verified, false);
  assert.equal(result.countedWeight, 0);
  assert.ok(result.reasonCodes.includes('self_review_rejected'));
  assert.equal(report.scoring.verifiedWeight, 0);
  assert.ok(report.blockers.some((entry) => entry.code === 'self_review_rejected'));
  assert.equal(report.reviewOutcomes[0].accepted, false);
  assert.ok(report.reviewOutcomes[0].reasonCodes.includes('self_review_rejected'));
  assert.equal(report.reviewOutcomes[0].reviewerId, 'WORKER-1');
});

test('implementer cannot self-approve or waive a mandatory failing criterion', () => {
  const item = criterion();
  const setup = happySetup([item], {}, [{ metrics: { passRate: 0.5 } }]);
  const waiver = {
    id: 'waiver-1',
    criterionId: 'unit',
    actorId: 'worker-1',
    authority: 'release_owner',
    reason: 'Worker tries to waive its own failing criterion',
    approvedAt: REVIEWED_AT,
  };
  const report = evaluate(setup.plan, setup.evidence, setup.reviews, { waivers: [waiver] });
  assert.equal(report.verdict, 'blocked');
  const result = criterionResult(report, 'unit');
  assert.equal(result.status, 'failed');
  assert.equal(result.verified, false);
  assert.ok(result.reasonCodes.includes('threshold_not_met'));
  assert.equal(report.waiverOutcomes.length, 1);
  assert.equal(report.waiverOutcomes[0].accepted, false);
  assert.ok(report.waiverOutcomes[0].reasonCodes.includes('self_waiver_rejected'));
  assert.ok(report.waiverOutcomes[0].reasonCodes.includes('mandatory_criterion_cannot_be_waived'));
  assert.ok(report.blockers.some((entry) => entry.code === 'threshold_not_met'));

  const independentWaiver = { ...waiver, actorId: 'quality-owner-1', authority: 'quality_owner' };
  const second = evaluate(setup.plan, setup.evidence, setup.reviews, { waivers: [independentWaiver] });
  assert.equal(second.verdict, 'blocked');
  assert.equal(criterionResult(second, 'unit').status, 'failed');
  assert.equal(second.waiverOutcomes[0].accepted, false);
  assert.ok(second.waiverOutcomes[0].reasonCodes.includes('mandatory_criterion_cannot_be_waived'));
});

test('waives only non-mandatory criteria with qualified independent authority and excludes their weight', () => {
  const mandatory = criterion();
  const optional = criterion({
    id: 'style',
    title: 'Optional style check',
    domain: 'accessibility',
    risk: 'low',
    mandatory: false,
    weight: 3,
    threshold: { metric: 'passRate', comparator: 'gte', value: 1 },
    test: { command: 'npm run check:style', version: 'style@1' },
  });
  const plan = makePlan([mandatory, optional], { requiredDomains: ['correctness'] });
  const unitEvidence = evidenceFor(mandatory);
  const unitReview = reviewFor(mandatory, unitEvidence);
  const styleEvidence = evidenceFor(optional, { metrics: { passRate: 0 } });
  const waiver = {
    id: 'waiver-style',
    criterionId: 'style',
    actorId: 'quality-owner-1',
    authority: 'quality_owner',
    reason: 'Accepted accessibility style debt for this non-mandatory check',
    approvedAt: REVIEWED_AT,
  };
  const report = evaluate(plan, [unitEvidence, styleEvidence], [unitReview], { waivers: [waiver] });
  assert.equal(report.verdict, 'pass');
  const unitResult = criterionResult(report, 'unit');
  assert.equal(unitResult.status, 'verified');
  const styleResult = criterionResult(report, 'style');
  assert.equal(styleResult.status, 'waived');
  assert.equal(styleResult.verified, false);
  assert.equal(styleResult.countedWeight, 0);
  assert.equal(styleResult.blocking, false);
  assert.equal(styleResult.waiver.id, 'waiver-style');
  assert.ok(styleResult.reasonCodes.includes('waived_by_authority'));
  assert.equal(report.waiverOutcomes[0].accepted, true);
  assert.equal(report.warnings.length, 0);
  assert.equal(report.scoring.declaredWeight, 4);
  assert.equal(report.scoring.verifiedWeight, 1);
  assert.equal(report.scoring.verifiedPercent, 25);

  const unauthorized = { ...waiver, id: 'waiver-bad', authority: 'worker_self' };
  const blocked = evaluate(plan, [unitEvidence, styleEvidence], [unitReview], { waivers: [unauthorized] });
  assert.ok(blocked.waiverOutcomes[0].reasonCodes.includes('waiver_authority_not_allowed'));
  assert.equal(blocked.waiverOutcomes[0].accepted, false);
  assert.equal(criterionResult(blocked, 'style').status, 'failed');
});

test('invalidates evidence on every relevant binding edit and names the changed fields', () => {
  const setup = happySetup();
  const changes = {
    sourceDigest: 'sha256:source-candidate-b',
    dependencies: [{ name: 'node', version: '24.15.0', digest: 'sha256:deps-b' }],
    model: { provider: 'local-fixture', name: 'fixture-model', version: '2' },
    dataset: { name: 'synthetic-b', version: '1', digest: 'sha256:dataset-b' },
    policy: { name: 'release-policy', version: '2', digest: 'sha256:policy-b' },
    build: { id: 'build-b', digest: 'sha256:build-b' },
    environment: { os: 'macos', arch: 'arm64', runtime: 'node-24.99.0' },
  };
  for (const [field, next] of Object.entries(changes)) {
    const currentBinding = makeBinding({ [field]: next });
    const candidate = field === 'sourceDigest' ? candidateFor({ sourceDigest: next }) : candidateFor();
    const report = evaluateEvidenceGate(
      {
        plan: setup.plan,
        evidence: setup.evidence,
        reviews: setup.reviews,
        waivers: [],
        candidate,
        currentBinding,
      },
      { now: EVALUATED_AT },
    );
    assert.equal(report.verdict, 'blocked', `edit of ${field} must block`);
    const result = criterionResult(report, 'unit');
    assert.equal(result.status, 'stale', `edit of ${field} must make evidence stale`);
    assert.ok(result.mismatchedBindingFields.includes(field), `edit of ${field} must be named`);
    assert.equal(result.countedWeight, 0);
    assert.ok(result.reasonCodes.includes('evidence_stale_binding'));
    assert.ok(report.blockers.some((entry) => entry.code === 'evidence_stale_binding'));
    const cmp = compareEvidenceBinding(setup.evidence[0].binding, currentBinding);
    assert.equal(cmp.matches, false);
    assert.ok(cmp.mismatchedFields.includes(field));
  }
  const unchanged = compareEvidenceBinding(makeBinding(), makeBinding());
  assert.equal(unchanged.matches, true);
  assert.deepEqual(unchanged.mismatchedFields, []);
});

test('invalidates wrong predeclared test command or test version', () => {
  const item = criterion();
  const setup = happySetup([item]);
  const wrongCommand = [{ ...setup.evidence[0], test: { ...item.test, command: 'npm test' } }];
  const reviewsForWrong = [reviewFor(item, wrongCommand[0])];
  const report = evaluate(setup.plan, wrongCommand, reviewsForWrong);
  assert.equal(report.verdict, 'blocked');
  assert.equal(criterionResult(report, 'unit').status, 'invalid');
  assert.ok(criterionResult(report, 'unit').reasonCodes.includes('test_command_mismatch'));
  assert.equal(report.blockers.find((entry) => entry.code === 'test_command_mismatch').retest.command, item.test.command);

  const wrongVersion = [{ ...setup.evidence[0], test: { ...item.test, version: 'node:test@1.0.0' } }];
  const second = evaluate(setup.plan, wrongVersion, [reviewFor(item, wrongVersion[0])]);
  assert.equal(second.verdict, 'blocked');
  assert.ok(criterionResult(second, 'unit').reasonCodes.includes('test_version_mismatch'));
});

test('expires evidence using the injected clock and explicit expiry', () => {
  const setup = happySetup();
  const later = EVALUATED_AT + MAX_AGE_MS;
  const expired = evaluate(setup.plan, setup.evidence, setup.reviews, { now: later });
  assert.equal(expired.verdict, 'blocked');
  assert.equal(criterionResult(expired, 'unit').status, 'stale');
  assert.ok(criterionResult(expired, 'unit').reasonCodes.includes('evidence_expired'));
  assert.ok(expired.surfaces.stale.some((entry) => entry.criterionId === 'unit'));

  const explicit = [{ ...setup.evidence[0], expiresAt: OBSERVED_AT + 30_000 }];
  const explicitReport = evaluate(setup.plan, explicit, [reviewFor(setup.plan.criteria[0], explicit[0])]);
  assert.equal(explicitReport.verdict, 'blocked');
  assert.ok(criterionResult(explicitReport, 'unit').reasonCodes.includes('evidence_expired_explicit'));

  assert.throws(
    () =>
      evaluateEvidenceGate({
        plan: setup.plan,
        evidence: setup.evidence,
        reviews: setup.reviews,
        candidate: candidateFor(),
        currentBinding: makeBinding(),
      }),
    (error) => error instanceof EvidenceGateError && error.code === 'evidenceGate/missing-clock',
  );
  const clocked = evaluateEvidenceGate(
    {
      plan: setup.plan,
      evidence: setup.evidence,
      reviews: setup.reviews,
      candidate: candidateFor(),
      currentBinding: makeBinding(),
    },
    { clock: () => EVALUATED_AT },
  );
  assert.equal(clocked.verdict, 'pass');
});

test('surfaces skipped, flaky, unsupported and missing evidence and never verifies it', () => {
  const outcomes = ['skipped', 'flaky', 'unsupported', 'missing'];
  const criteria = outcomes.map((outcome, index) =>
    criterion({
      id: `check-${index}`,
      title: `Check ${index}`,
      test: { command: `npm run check:${index}`, version: 'node:test@24.15.0' },
    }),
  );
  const plan = makePlan(criteria);
  const evidence = criteria.map((item, index) =>
    evidenceFor(item, { outcome: outcomes[index], metrics: { passRate: 1 } }),
  );
  const reviews = criteria.map((item, index) => reviewFor(item, evidence[index]));
  const report = evaluate(plan, evidence, reviews);
  assert.equal(report.verdict, 'blocked');
  assert.equal(report.scoring.verifiedWeight, 0);
  assert.equal(report.scoring.verifiedPercent, 0);
  for (const outcome of outcomes) {
    assert.equal(report.surfaces[outcome].length, 1, `${outcome} must be surfaced`);
  }
  assert.ok(report.blockers.some((entry) => entry.code === 'evidence_skipped'));
  assert.ok(report.blockers.some((entry) => entry.code === 'evidence_flaky'));
  assert.ok(report.blockers.some((entry) => entry.code === 'evidence_unsupported'));
  assert.ok(report.blockers.some((entry) => entry.code === 'evidence_missing'));
  assert.equal(criterionResult(report, 'check-0').status, 'skipped');
  assert.equal(criterionResult(report, 'check-1').status, 'flaky');
  assert.equal(criterionResult(report, 'check-2').status, 'unsupported');
  assert.equal(criterionResult(report, 'check-3').status, 'missing');
  for (const id of ['check-0', 'check-1', 'check-2', 'check-3']) {
    assert.equal(criterionResult(report, id).verified, false);
    assert.equal(criterionResult(report, id).countedWeight, 0);
  }
});

test('blocks mandatory criteria with no evidence at all', () => {
  const plan = makePlan([criterion()]);
  const report = evaluate(plan, [], []);
  assert.equal(report.verdict, 'blocked');
  const result = criterionResult(report, 'unit');
  assert.equal(result.status, 'missing');
  assert.equal(result.evidence, null);
  assert.ok(result.reasonCodes.includes('evidence_missing'));
  assert.equal(report.scoring.verifiedWeight, 0);
  assert.equal(report.retestPaths.length, 1);
  assert.equal(report.retestPaths[0].command, 'npm run test:unit');
  assert.equal(report.blockers[0].retest.command, 'npm run test:unit');
});

test('mandatory negative controls must actually fail; passing, skipped or absent controls block', () => {
  const control = { id: 'injected-defect', command: 'npm run negative:inject', version: 'control@1' };
  const item = criterion({ negativeControls: [control] });

  function runWithControls(negativeControls, extra = {}) {
    const plan = makePlan([item]);
    const ev = evidenceFor(item, { negativeControls, ...extra });
    const rv = reviewFor(item, ev);
    return evaluate(plan, [ev], [rv]);
  }

  const pass = runWithControls([{ ...control, outcome: 'failed', exitCode: 1 }]);
  assert.equal(pass.verdict, 'pass');
  assert.equal(criterionResult(pass, 'unit').negativeControls[0].failsAsRequired, true);

  const didNotFail = runWithControls([{ ...control, outcome: 'passed', exitCode: 0 }]);
  assert.equal(didNotFail.verdict, 'blocked');
  assert.equal(criterionResult(didNotFail, 'unit').status, 'failed');
  assert.ok(criterionResult(didNotFail, 'unit').reasonCodes.includes('negative_control_did_not_fail'));
  assert.equal(criterionResult(didNotFail, 'unit').negativeControls[0].failsAsRequired, false);
  assert.ok(didNotFail.blockers.some((entry) => entry.code === 'negative_control_did_not_fail'));

  const absent = runWithControls(undefined);
  assert.equal(absent.verdict, 'blocked');
  assert.ok(criterionResult(absent, 'unit').reasonCodes.includes('negative_control_missing'));

  const skipped = runWithControls([{ ...control, outcome: 'skipped' }]);
  assert.equal(skipped.verdict, 'blocked');
  assert.ok(criterionResult(skipped, 'unit').reasonCodes.includes('negative_control_skipped'));

  const wrongCommand = runWithControls([{ ...control, command: 'npm run other', outcome: 'failed' }]);
  assert.equal(wrongCommand.verdict, 'blocked');
  assert.ok(criterionResult(wrongCommand, 'unit').reasonCodes.includes('negative_control_command_mismatch'));
});

test('declared changed files must equal the actual integrated diff', () => {
  const setup = happySetup();
  const report = evaluate(setup.plan, setup.evidence, setup.reviews, {
    candidate: candidateFor({ actualChangedFiles: ['src/a.js', 'src/extra.js'] }),
  });
  assert.equal(report.verdict, 'blocked');
  assert.equal(report.diff.matches, false);
  assert.deepEqual(report.diff.unexpected, ['src/extra.js']);
  assert.deepEqual(report.diff.missing, []);
  assert.ok(report.blockers.some((entry) => entry.code === 'changed_files_mismatch'));
  assert.equal(report.scoring.verifiedPercent, 100);
  assert.equal(report.hasCriticalBlocker, true);

  const plan = makePlan([criterion()], { declaredChangedFiles: ['./src/a.js', 'src//b.js', 'src/b.js'] });
  assert.deepEqual(plan.declaredChangedFiles, ['src/a.js', 'src/b.js']);
  const ev = evidenceFor(plan.criteria[0]);
  const matching = evaluateEvidenceGate(
    {
      plan,
      evidence: [ev],
      reviews: [reviewFor(plan.criteria[0], ev)],
      candidate: candidateFor({ actualChangedFiles: ['src/a.js', 'src/b.js'] }),
      currentBinding: makeBinding(),
    },
    { now: EVALUATED_AT },
  );
  assert.equal(matching.verdict, 'pass');
  assert.equal(matching.diff.matches, true);

  assert.throws(
    () =>
      evaluate(setup.plan, setup.evidence, setup.reviews, {
        candidate: candidateFor({ actualChangedFiles: ['../escape.js'] }),
      }),
    (error) => error instanceof EvidenceGateError && error.code === 'evidenceGate/invalid-input',
  );
});

test('requires evidence against the exact integrated candidate, not a pre-integration run', () => {
  const item = criterion();
  const setup = happySetup([item]);

  const notIntegratedEvidence = [{ ...setup.evidence[0], integrated: false, integrationId: null }];
  const first = evaluate(setup.plan, notIntegratedEvidence, [reviewFor(item, notIntegratedEvidence[0])]);
  assert.equal(first.verdict, 'blocked');
  assert.ok(criterionResult(first, 'unit').reasonCodes.includes('evidence_not_integrated'));

  const oldIntegration = [{ ...setup.evidence[0], integrationId: 'integration-old' }];
  const second = evaluate(setup.plan, oldIntegration, [reviewFor(item, oldIntegration[0])]);
  assert.equal(second.verdict, 'blocked');
  assert.ok(criterionResult(second, 'unit').reasonCodes.includes('evidence_integration_mismatch'));

  const third = evaluate(setup.plan, setup.evidence, setup.reviews, {
    candidate: candidateFor({ integrated: false, integrationId: null }),
  });
  assert.equal(third.verdict, 'blocked');
  const thirdResult = criterionResult(third, 'unit');
  assert.equal(thirdResult.status, 'stale');
  assert.ok(thirdResult.reasonCodes.includes('candidate_not_integrated'));

  assert.throws(
    () =>
      evaluateEvidenceGate(
        {
          plan: setup.plan,
          evidence: setup.evidence,
          reviews: setup.reviews,
          candidate: candidateFor(),
          currentBinding: makeBinding({ sourceDigest: 'sha256:different' }),
        },
        { now: EVALUATED_AT },
      ),
    (error) => error instanceof EvidenceGateError && error.code === 'evidenceGate/candidate_source_mismatch',
  );
});

test('a failing integrated contract blocks despite green units and a high aggregate score', () => {
  const unit = criterion({
    id: 'unit',
    title: 'Unit checks pass',
    domain: 'correctness',
    risk: 'high',
    weight: 9,
    test: { command: 'npm run test:unit', version: 'node:test@24.15.0' },
  });
  const contract = criterion({
    id: 'contract',
    title: 'Integrated contract passes',
    domain: 'architecture',
    risk: 'critical',
    weight: 1,
    threshold: { metric: 'contractPassRate', comparator: 'gte', value: 1 },
    test: { command: 'npm run test:contract', version: 'contract@2' },
  });
  const plan = makePlan([unit, contract]);
  const unitEvidence = evidenceFor(unit);
  const contractEvidence = evidenceFor(contract, { metrics: { contractPassRate: 0.5 } });
  const reviews = [reviewFor(unit, unitEvidence), reviewFor(contract, contractEvidence)];
  const report = evaluate(plan, [unitEvidence, contractEvidence], reviews);
  assert.equal(report.verdict, 'blocked');
  assert.equal(criterionResult(report, 'unit').verified, true);
  const contractResult = criterionResult(report, 'contract');
  assert.equal(contractResult.status, 'failed');
  assert.equal(contractResult.verified, false);
  assert.equal(contractResult.risk, 'critical');
  assert.ok(contractResult.reasonCodes.includes('threshold_not_met'));
  assert.equal(report.scoring.verifiedWeight, 9);
  assert.equal(report.scoring.declaredWeight, 10);
  assert.equal(report.scoring.verifiedPercent, 90);
  assert.equal(report.hasCriticalBlocker, true);
  assert.ok(report.blockers.some((entry) => entry.criterionId === 'contract' && entry.code === 'threshold_not_met'));
  assert.ok(report.blockers.some((entry) => entry.risk === 'critical'));
  assert.equal(report.retestPaths.some((entry) => entry.criterionId === 'contract'), true);
});

test('a budget breach or failed restore blocks even when other criteria are green', () => {
  const base = criterion({ test: { command: 'npm run test:unit', version: 'node:test@24.15.0' } });
  const budget = criterion({
    id: 'budget',
    title: 'Cost budget respects the predeclared ceiling',
    domain: 'cost',
    risk: 'high',
    threshold: { metric: 'costIncreasePercent', comparator: 'lte', value: 5 },
    test: { command: 'npm run check:budget', version: 'budget@1' },
  });
  const restore = criterion({
    id: 'restore',
    title: 'Backup restore passes',
    domain: 'recovery',
    risk: 'critical',
    threshold: { metric: 'restorePassRate', comparator: 'gte', value: 1 },
    test: { command: 'npm run check:restore', version: 'restore@1' },
  });
  const plan = makePlan([base, budget, restore], { requiredDomains: ['correctness', 'cost', 'recovery'] });
  const baseEv = evidenceFor(base);
  const budgetEv = evidenceFor(budget, { metrics: { costIncreasePercent: 12 } });
  const restoreEv = evidenceFor(restore, { metrics: { restorePassRate: 0.5 } });
  const reviews = [
    reviewFor(base, baseEv),
    reviewFor(budget, budgetEv),
    reviewFor(restore, restoreEv),
  ];
  const report = evaluate(plan, [baseEv, budgetEv, restoreEv], reviews);
  assert.equal(report.verdict, 'blocked');
  assert.equal(criterionResult(report, 'unit').verified, true);
  assert.equal(criterionResult(report, 'budget').status, 'failed');
  assert.equal(criterionResult(report, 'restore').status, 'failed');
  assert.ok(criterionResult(report, 'budget').reasonCodes.includes('threshold_not_met'));
  assert.ok(criterionResult(report, 'restore').reasonCodes.includes('threshold_not_met'));
  assert.equal(report.scoring.verifiedWeight, 1);
  assert.equal(report.hasCriticalBlocker, true);
  assert.ok(report.blockers.some((entry) => entry.criterionId === 'budget'));
  assert.ok(report.blockers.some((entry) => entry.criterionId === 'restore' && entry.risk === 'critical'));
  assert.deepEqual(
    report.retestPaths.map((entry) => entry.criterionId).sort(),
    ['budget', 'restore'],
  );
});

test('counts weights only for verified outcomes and keeps optional failures as warnings', () => {
  const mandatory = criterion({ weight: 1 });
  const perf = criterion({
    id: 'perf',
    title: 'Performance budget holds',
    domain: 'performance',
    risk: 'high',
    mandatory: false,
    weight: 3,
    threshold: { metric: 'p95Ms', comparator: 'lte', value: 200 },
    test: { command: 'npm run perf:check', version: 'perf@1' },
  });
  const a11y = criterion({
    id: 'a11y',
    title: 'Optional accessibility check',
    domain: 'accessibility',
    risk: 'low',
    mandatory: false,
    weight: 2,
    test: { command: 'npm run check:a11y', version: 'a11y@1' },
  });
  const plan = makePlan([mandatory, perf, a11y], { requiredDomains: ['correctness'] });
  const mandatoryEv = evidenceFor(mandatory);
  const perfEv = evidenceFor(perf, { metrics: { p95Ms: 100 } });
  const a11yEv = evidenceFor(a11y, { metrics: { passRate: 0.5 } });
  const reviews = [reviewFor(mandatory, mandatoryEv), reviewFor(perf, perfEv), reviewFor(a11y, a11yEv)];
  const report = evaluate(plan, [mandatoryEv, perfEv, a11yEv], reviews);
  assert.equal(report.verdict, 'pass');
  assert.equal(report.blockers.length, 0);
  assert.ok(report.warnings.some((entry) => entry.criterionId === 'a11y' && entry.code === 'threshold_not_met'));
  assert.equal(report.scoring.declaredWeight, 6);
  assert.equal(report.scoring.verifiedWeight, 4);
  assert.equal(report.scoring.unverifiedWeight, 2);
  assert.equal(report.scoring.verifiedPercent, 66.67);
  assert.equal(report.scoring.optionalVerified, 1);
  assert.equal(report.scoring.mandatoryVerified, 1);
  assert.equal(report.scoring.mandatoryUnverified, 0);
  const a11yResult = criterionResult(report, 'a11y');
  assert.equal(a11yResult.verified, false);
  assert.equal(a11yResult.blocking, false);
  assert.equal(a11yResult.countedWeight, 0);
  assert.equal(criterionResult(report, 'perf').countedWeight, 3);
});

test('report is explainable, deterministic, JSON-safe and bound to its digest', () => {
  const item = criterion();
  const setup = happySetup([item], {}, [{ metrics: { passRate: 0.4 } }]);
  const first = evaluate(setup.plan, setup.evidence, setup.reviews);
  const second = evaluate(
    setup.plan,
    [...setup.evidence].reverse(),
    [...setup.reviews].reverse(),
  );
  assert.deepEqual(first, second);
  assert.equal(first.reportDigest, second.reportDigest);
  assert.deepEqual(JSON.parse(JSON.stringify(first)), first);

  assert.equal(first.verdict, 'blocked');
  assert.ok(first.blockers.length > 0);
  for (const blocker of first.blockers) {
    assert.equal(typeof blocker.reason, 'string');
    assert.ok(blocker.reason.length > 10);
    assert.equal(typeof blocker.remedy, 'string');
    assert.ok(blocker.remedy.length > 10);
    assert.equal(blocker.severity, 'blocker');
    assert.ok(blocker.retest === null || typeof blocker.retest.command === 'string');
  }
  const result = criterionResult(first, 'unit');
  assert.equal(result.status, 'failed');
  assert.deepEqual(result.threshold, item.threshold);
  assert.deepEqual(result.test, item.test);
  assert.ok(result.reasons.length > 0);
  assert.ok(result.remedy.length > 0);
  assert.deepEqual(result.retest, item.test);
  assert.ok(result.reasonCodes.includes('threshold_not_met'));
  assert.equal(first.retestPaths[0].criterionId, 'unit');
  assert.equal(first.retestPaths[0].command, item.test.command);
  assert.equal(first.retestPaths[0].version, item.test.version);
  assert.ok(first.blockers.every((entry) => typeof entry.reason === 'string' && typeof entry.remedy === 'string'));
});

test('rejects a tampered plan and malformed evidence fails closed', () => {
  const item = criterion();
  const setup = happySetup([item]);
  const tampered = structuredClone(setup.plan);
  tampered.criteria[0].weight = 99;
  assert.throws(
    () => evaluate(tampered, setup.evidence, setup.reviews),
    (error) => error instanceof EvidenceGateError && error.code === 'evidenceGate/plan_digest_mismatch',
  );

  const withUnknownKey = [{ ...setup.evidence[0], unexpected: true }];
  assert.throws(
    () => evaluate(setup.plan, withUnknownKey, setup.reviews),
    (error) => error instanceof EvidenceGateError && error.code === 'evidenceGate/invalid-input',
  );
  assert.throws(
    () => evaluate(setup.plan, [setup.evidence[0], setup.evidence[0]], setup.reviews),
    (error) => error instanceof EvidenceGateError && error.code === 'evidenceGate/duplicate_evidence',
  );
  assert.throws(
    () =>
      evaluate(setup.plan, [{ ...setup.evidence[0], criterionId: 'does-not-exist' }], setup.reviews),
    (error) => error instanceof EvidenceGateError && error.code === 'evidenceGate/unknown_criterion',
  );
  assert.throws(
    () => evaluate(setup.plan, [{ ...setup.evidence[0], outcome: 'maybe' }], setup.reviews),
    (error) => error instanceof EvidenceGateError && error.code === 'evidenceGate/invalid-input',
  );
  assert.throws(
    () => evaluate(setup.plan, setup.evidence, [{ ...setup.reviews[0], verdict: 'looks-fine' }]),
    (error) => error instanceof EvidenceGateError && error.code === 'evidenceGate/invalid-input',
  );
});

test('reviews must bind to the evidence digest, candidate digest and follow the observation', () => {
  const item = criterion();
  const setup = happySetup([item]);
  const base = setup.reviews[0];
  const cases = [
    [{ ...base, evidenceDigest: 'sha256:not-the-evidence-digest' }, 'review_evidence_digest_mismatch'],
    [{ ...base, candidateDigest: 'sha256:another-candidate' }, 'review_candidate_digest_mismatch'],
    [{ ...base, evidenceId: 'ev-unit-old' }, 'review_evidence_mismatch'],
    [{ ...base, reviewedAt: OBSERVED_AT - 1 }, 'review_before_evidence'],
    [{ ...base, reviewedAt: EVALUATED_AT + 1 }, 'review_from_future'],
  ];
  for (const [review, expectedCode] of cases) {
    const report = evaluate(setup.plan, setup.evidence, [review]);
    assert.equal(report.verdict, 'blocked', expectedCode);
    assert.equal(criterionResult(report, 'unit').status, 'pending_review', expectedCode);
    assert.equal(report.reviewOutcomes[0].accepted, false, expectedCode);
    assert.ok(report.reviewOutcomes[0].reasonCodes.includes(expectedCode), expectedCode);
    assert.ok(criterionResult(report, 'unit').reasonCodes.includes('independent_review_missing'), expectedCode);
  }
});

test('uses the latest attempt and surfaces superseded skipped or flaky runs in history', () => {
  const item = criterion();
  const plan = makePlan([item]);
  const oldSkipped = evidenceFor(item, { id: 'ev-unit-old', outcome: 'skipped', observedAt: OBSERVED_AT });
  const newerPassed = evidenceFor(item, { id: 'ev-unit-new', observedAt: OBSERVED_AT + 30_000 });
  const review = reviewFor(item, newerPassed, { id: 'review-unit-new', reviewedAt: REVIEWED_AT + 30_000 });
  const report = evaluate(plan, [oldSkipped, newerPassed], [review], { now: EVALUATED_AT + 30_000 });
  assert.equal(report.verdict, 'pass');
  const result = criterionResult(report, 'unit');
  assert.equal(result.evidence.id, 'ev-unit-new');
  assert.equal(result.verified, true);
  assert.equal(result.history.length, 2);
  assert.equal(result.history[0].id, 'ev-unit-old');
  assert.equal(result.history[0].current, false);
  assert.equal(result.history[0].outcome, 'skipped');
  assert.equal(result.history[1].current, true);
  assert.equal(report.surfaces.skipped.length, 1);
  assert.equal(report.surfaces.skipped[0].current, false);

  const laterFlaky = evidenceFor(item, { id: 'ev-unit-newer', outcome: 'flaky', observedAt: OBSERVED_AT + 60_000 });
  const newer = evaluate(plan, [newerPassed, laterFlaky], [review], { now: EVALUATED_AT + 60_000 });
  assert.equal(newer.verdict, 'blocked');
  assert.equal(criterionResult(newer, 'unit').status, 'flaky');
  assert.equal(criterionResult(newer, 'unit').evidence.id, 'ev-unit-newer');
  assert.equal(newer.surfaces.flaky.length, 1);
  assert.equal(newer.surfaces.flaky[0].current, true);
});

test('threshold comparators behave deterministically', () => {
  const comparators = [
    ['gte', 90, 90, true],
    ['gt', 90, 91, true],
    ['lte', 90, 90, true],
    ['lt', 90, 89, true],
    ['eq', 90, 90, true],
  ];
  const criteria = comparators.map(([comparator, value], index) =>
    criterion({
      id: `metric-${index}`,
      title: `Metric check ${index}`,
      threshold: { metric: 'metricValue', comparator, value },
      test: { command: `npm run metric:${index}`, version: 'metrics@1' },
    }),
  );
  const plan = makePlan(criteria);
  const evidence = criteria.map((item, index) =>
    evidenceFor(item, { metrics: { metricValue: comparators[index][2] }, observedAt: OBSERVED_AT + index }),
  );
  const reviews = criteria.map((item, index) => reviewFor(item, evidence[index], { reviewedAt: REVIEWED_AT + index }));
  const pass = evaluate(plan, evidence, reviews);
  assert.equal(pass.verdict, 'pass', JSON.stringify(pass.blockers.slice(0, 2)));

  const failing = criteria.map((item, index) =>
    criterion({
      ...item,
      id: `metric-fail-${index}`,
      title: `Failing metric check ${index}`,
      threshold: { ...item.threshold, comparator: comparators[index][0], value: 90 },
    }),
  );
  const failPlan = makePlan(failing);
  const equalEvidence = failing.map((item) => evidenceFor(item, { metrics: { metricValue: 90 } }));
  const failReviews = failing.map((item, index) => reviewFor(item, equalEvidence[index]));
  const failReport = evaluate(failPlan, equalEvidence, failReviews);
  assert.equal(failReport.verdict, 'blocked');
  assert.equal(criterionResult(failReport, 'metric-fail-0').verified, true);
  assert.equal(criterionResult(failReport, 'metric-fail-1').status, 'failed');
  assert.equal(criterionResult(failReport, 'metric-fail-2').verified, true);
  assert.equal(criterionResult(failReport, 'metric-fail-3').status, 'failed');
  assert.equal(criterionResult(failReport, 'metric-fail-4').verified, true);
});

test('pure core never mutates inputs, reads a wall clock or uses randomness', () => {
  const item = criterion();
  const setup = happySetup([item]);
  const input = freezeAll({
    plan: setup.plan,
    evidence: structuredClone(setup.evidence),
    reviews: structuredClone(setup.reviews),
    waivers: [],
    candidate: candidateFor(),
    currentBinding: makeBinding(),
  });
  const snapshot = JSON.stringify(input);
  const originalNow = Date.now;
  const originalRandom = Math.random;
  let wallCalls = 0;
  let randomCalls = 0;
  Date.now = () => {
    wallCalls += 1;
    return originalNow();
  };
  Math.random = () => {
    randomCalls += 1;
    return originalRandom();
  };
  try {
    const report = evaluateEvidenceGate(input, { now: EVALUATED_AT });
    assert.equal(report.verdict, 'pass');
    const plan = predeclareEvidencePlan(makePlanInput([criterion()]), { now: PREDECLARED_AT });
    assert.match(plan.planDigest, /^sha256:/);
  } finally {
    Date.now = originalNow;
    Math.random = originalRandom;
  }
  assert.equal(wallCalls, 0);
  assert.equal(randomCalls, 0);
  assert.equal(JSON.stringify(input), snapshot);

  let clockCalls = 0;
  const clocked = evaluateEvidenceGate(
    {
      plan: setup.plan,
      evidence: setup.evidence,
      reviews: setup.reviews,
      candidate: candidateFor(),
      currentBinding: makeBinding(),
    },
    {
      clock: () => {
        clockCalls += 1;
        return EVALUATED_AT;
      },
    },
  );
  assert.equal(clocked.verdict, 'pass');
  assert.equal(clockCalls, 1);

  const sourceUrl = new URL('../src/evidenceGate.js', import.meta.url);
  const source = readFileSync(fileURLToPath(sourceUrl), 'utf8');
  assert.equal(source.includes('Date.now('), false, 'module must not read Date.now()');
  assert.equal(source.includes('Math.random('), false, 'module must not use Math.random()');
  assert.equal(source.includes("from 'node:fs'"), false);
  assert.equal(source.includes("from 'node:http'"), false);
  assert.equal(source.includes('fetch('), false);
  assert.equal(source.includes("from 'node:crypto'"), true);
});

test('createEvidenceGate binds an injected clock and remains stateless between calls', () => {
  let tick = PREDECLARED_AT;
  const gate = createEvidenceGate({ clock: () => tick });
  const item = criterion();
  const plan = gate.predeclare(makePlanInput([item]));
  assert.equal(plan.predeclaredAt, PREDECLARED_AT);
  const ev = evidenceFor(item);
  const rv = reviewFor(item, ev);
  tick = EVALUATED_AT;
  const report = gate.evaluate({
    plan,
    evidence: [ev],
    reviews: [rv],
    candidate: candidateFor(),
    currentBinding: makeBinding(),
  });
  assert.equal(report.verdict, 'pass');
  assert.equal(report.evaluatedAt, EVALUATED_AT);
  const again = gate.evaluate({
    plan,
    evidence: [ev],
    reviews: [rv],
    candidate: candidateFor(),
    currentBinding: makeBinding(),
  });
  assert.deepEqual(report, again);
  assert.throws(
    () => createEvidenceGate({}),
    (error) => error instanceof EvidenceGateError && error.code === 'evidenceGate/missing-clock',
  );
});

test('published constants and common export helpers are stable', () => {
  assert.equal(EVIDENCE_GATE_VERSION, 1);
  assert.ok(EVIDENCE_GATE_DOMAINS.includes('correctness'));
  assert.ok(EVIDENCE_GATE_DOMAINS.includes('recovery'));
  assert.ok(EVIDENCE_GATE_STATUSES.includes('verified'));
  assert.ok(EVIDENCE_GATE_STATUSES.includes('pending_review'));
  assert.ok(EVIDENCE_GATE_OUTCOMES.includes('flaky'));
  assert.ok(EVIDENCE_GATE_WAIVER_AUTHORITIES.includes('quality_owner'));
  assert.equal(canonicalJson({ b: 1, a: [1, 'x'] }), '{"a":[1,"x"],"b":1}');
  assert.throws(() => canonicalJson({ a: undefined }), (error) => error instanceof EvidenceGateError);
  assert.equal(typeof digestEvidenceRecord, 'function');
  assert.equal(typeof compareEvidenceBinding, 'function');
});
