// W823 — deterministic synthetic tests for the read-only merge-train Mission
// Control projection. No network, no filesystem, no real clock, synthetic
// fixtures only. Each test builds its own fixture (never shares mutable state).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildMergeTrainMissionView,
  MERGE_TRAIN_MISSION_VIEW_SCHEMA,
  MERGE_TRAIN_MISSION_VIEW_VERSION,
  MERGE_TRAIN_MISSION_VIEW_LIMITS,
  MERGE_TRAIN_MISSION_VIEW_UNAVAILABLE,
  MERGE_TRAIN_OWNER_ROUTES,
  MERGE_TRAIN_PENDING_SEAL_SCHEMA,
  MERGE_TRAIN_STATUS_SCHEMA,
} from '../src/mergeTrainMissionView.js';

const NOW = '2026-12-26T05:30:00.000Z';
const NOW_MS = Date.parse(NOW);
const APPROVED = '2026-12-26T05:00:00.000Z';
const REVIEW_EXPIRES = '2026-12-26T05:30:30.000Z';
const sha = (c) => c.repeat(40);
const digest = (c) => `sha256:${c.repeat(64)}`;
const TREE = sha('5');
const SOURCE_TREE = sha('6');

function candidate(id, status, overrides = {}) {
  return {
    candidateId: id,
    status,
    candidateSha: sha('2'),
    baseSha: sha('1'),
    integratedSha: status === 'integrated' ? sha('3') : null,
    ...overrides,
  };
}

function fixture() {
  return {
    ok: true,
    schema: MERGE_TRAIN_STATUS_SCHEMA,
    version: 1,
    configured: true,
    missingProducers: [],
    localCIMergeGateMode: 'governed',
    mergeTrainGate: 'w781-governed-always',
    evidenceGatePolicy: 'governed',
    queueDigest: digest('a'),
    queues: [{
      key: '/tmp/w823/repo#main',
      target: { repository: '/tmp/w823/repo', targetBranch: 'main' },
      baseSha: sha('1'),
      baseGeneration: 2,
      seq: 3,
      candidateOrder: ['cand_a'],
      candidates: [candidate('cand_a', 'integrated')],
    }],
    composedReview: {
      required: 'owner-explicit-exact-queue-state',
      latest: {
        authorizationId: 'mtrev_abc123',
        actorUserId: 'u_owner',
        baseSha: sha('1'),
        queueDigest: digest('a'),
        policyDigest: digest('b'),
        approvedAt: APPROVED,
        expiresAt: REVIEW_EXPIRES,
        candidateIds: ['cand_a'],
      },
    },
    deliveryEvidence: {
      requiredForGovernedDelivery: true,
      latest: {
        authorizationId: 'mtevd_abc123',
        actorUserId: 'u_owner',
        reviewAuthorizationId: 'mtrev_abc123',
        queueDigest: digest('a'),
        baseSha: sha('1'),
        policyDigest: digest('b'),
        configDigest: digest('c'),
        approvedAt: APPROVED,
        expiresAt: REVIEW_EXPIRES,
        candidateIds: ['cand_a'],
        criterionMappingCount: 2,
        negativeControlCount: 3,
      },
    },
    lastRun: {
      schema: 'shall.v7Lifecycle.mergeTrain.run.v1',
      version: 1,
      at: APPROVED,
      actorUserId: 'u_owner',
      train: {
        status: 'completed',
        stopReason: null,
        baseShaBefore: sha('1'),
        tipShaBefore: sha('1'),
        tipShaAfter: sha('3'),
        observedTargetTipSha: sha('3'),
        rounds: 1,
        ciRuns: 1,
        mergedCandidates: ['cand_a'],
        isolatedCandidates: [],
        lastAttemptedTrainId: 'mtrain_abc',
        planIds: ['plan_1'],
      },
      candidates: [{
        candidateId: 'cand_a',
        disposition: 'merged',
        queueStatusBefore: 'queued',
        queueStatusAfter: 'integrated',
        trainId: 'mtrain_abc',
        round: 1,
        mergedSha: sha('3'),
      }],
      mergedCandidates: ['cand_a'],
      isolatedCandidates: [],
      queueDigestBefore: digest('a'),
      queueDigestAfter: digest('a'),
      queueBaseShaBefore: sha('1'),
      delivered: [{ runId: 'lr_a', candidateId: 'cand_a', integratedSha: sha('3'), baseSha: sha('1') }],
      deliveryPending: [],
      blockedRuns: [],
      idempotent: false,
      auditSeq: 1,
    },
  };
}

// Default fixture + one queued candidate (valid review + valid delivery
// evidence because the queue digest still matches the authorizations).
function queuedFixture() {
  const f = fixture();
  f.queues[0].candidateOrder = ['cand_a'];
  f.queues[0].candidates = [candidate('cand_a', 'queued')];
  f.lastRun = null;
  return f;
}

function happyOptions(extra = {}) {
  return {
    now: NOW,
    runSummaries: [{ runId: 'lr_a', evidenceGate: { verdict: 'pass' } }],
    ...extra,
  };
}

function pendingSeal(overrides = {}) {
  return {
    schema: MERGE_TRAIN_PENDING_SEAL_SCHEMA,
    pendingId: 'mtpend_abc123',
    status: 'pending',
    repository: '/tmp/w823/repo',
    targetBranch: 'main',
    authorizationId: 'mtevd_abc123',
    reviewAuthorizationId: 'mtrev_abc123',
    actorUserId: 'u_owner',
    policyId: 'policy_1',
    policyVersion: 1,
    policyDigest: digest('b'),
    configDigest: digest('c'),
    suiteId: 'suite_1',
    queueDigestBefore: digest('a'),
    baseSha: sha('1'),
    trainId: 'mtrain_abc',
    round: 1,
    candidateId: 'cand_a',
    runId: 'lr_a',
    appliedCommitSha: sha('3'),
    appliedTreeHash: TREE,
    parentSha: sha('1'),
    sourceCommitSha: sha('2'),
    sourceTreeHash: SOURCE_TREE,
    options: {
      bindingFacts: { dependencies: { 'git:tree': TREE } },
      marker: 'W823_OPTIONS_SECRET',
    },
    checks: [{ name: 'merge-train:ci', passed: true }],
    ciLogDigest: digest('e'),
    gateCapturedAt: APPROVED,
    authorizationApprovedAt: APPROVED,
    authorizationExpiresAt: REVIEW_EXPIRES,
    ...overrides,
  };
}

test('W823 schema/version/readOnly/actionsAvailable/frozen view contract', () => {
  const view = buildMergeTrainMissionView(fixture(), happyOptions());
  assert.equal(MERGE_TRAIN_MISSION_VIEW_SCHEMA, 'shall.missionControl.mergeTrainView.v1');
  assert.equal(MERGE_TRAIN_MISSION_VIEW_VERSION, 1);
  assert.equal(view.schema, MERGE_TRAIN_MISSION_VIEW_SCHEMA);
  assert.equal(view.version, MERGE_TRAIN_MISSION_VIEW_VERSION);
  assert.equal(view.sourceSchema, MERGE_TRAIN_STATUS_SCHEMA);
  assert.equal(view.readOnly, true);
  assert.equal(view.actionsAvailable, false);
  assert.equal(view.state, 'ready');
  assert.equal(view.now, NOW);
  for (const frozen of [
    view, view.mode, view.queue, view.queue.countsByStatus, view.queue.candidates,
    view.queue.candidates[0], view.queue.queues[0], view.composedReview,
    view.deliveryEvidence, view.pendingSeals, view.lastRun, view.lastRun.evidenceGate,
    view.alerts, view.blockers, view.ownerRoutes, view.ownerRoutes[0], view.diagnostics,
  ]) {
    assert.equal(Object.isFrozen(frozen), true);
  }
  assert.ok(Array.isArray(view.ownerRoutes));
  assert.ok(view.ownerRoutes.length >= 4);
});

test('W823 happy governed configured merged/delivered run: mode, queue, lastRun, evidence verdicts, no alerts', () => {
  const view = buildMergeTrainMissionView(fixture(), happyOptions());
  assert.equal(view.state, 'ready');
  assert.equal(view.mode.providerConfigured, true);
  assert.deepEqual(view.mode.missingProducers, []);
  assert.equal(view.mode.mergeTrainGate, 'w781-governed-always');
  assert.equal(view.mode.w781GovernedAlways, true);
  assert.equal(view.mode.localCIGateMode, 'governed');
  assert.equal(view.mode.lifecycleEvidencePolicy, 'governed');
  assert.equal(view.mode.lifecycleEvidenceCompat, false);
  assert.equal(view.mode.lifecycleEvidenceRequired, true);
  assert.equal(view.queue.digest, digest('a'));
  assert.deepEqual(view.queue.countsByStatus, {
    queued: 0, integrating: 0, integrated: 1, conflict: 0, rejected: 0, unknown: 0,
  });
  assert.equal(view.queue.totalCandidates, 1);
  assert.equal(view.queue.returnedCandidates, 1);
  assert.equal(view.queue.truncated, false);
  assert.equal(view.queue.queues[0].baseSha, sha('1'));
  assert.equal(view.queue.queues[0].baseShaShort, sha('1').slice(0, 12));
  assert.equal(view.queue.candidates[0].candidateId, 'cand_a');
  assert.equal(view.queue.candidates[0].commitShortSha, sha('2').slice(0, 12));
  assert.equal(view.queue.candidates[0].status, 'integrated');
  assert.equal(view.queue.candidates[0].queueKey, '/tmp/w823/repo#main');
  assert.equal(view.queue.candidates[0].targetBranch, 'main');
  assert.equal(view.queue.candidates[0].disposition, 'merged');
  assert.equal(view.composedReview.exists, true);
  assert.equal(view.composedReview.state, 'valid');
  assert.equal(view.composedReview.latest.authorizationId, 'mtrev_abc123');
  assert.equal(view.composedReview.latest.ttlRemainingMs, 30000);
  assert.equal(view.deliveryEvidence.state, 'valid');
  assert.equal(view.deliveryEvidence.latest.criterionMappingCount, 2);
  assert.equal(view.deliveryEvidence.latest.negativeControlCount, 3);
  assert.equal(view.lastRun.trainId, 'mtrain_abc');
  assert.equal(view.lastRun.status, 'completed');
  assert.equal(view.lastRun.rounds, 1);
  assert.equal(view.lastRun.ciRuns, 1);
  assert.equal(view.lastRun.idempotent, false);
  assert.deepEqual(view.lastRun.mergedCandidates, ['cand_a']);
  assert.deepEqual(view.lastRun.isolatedCandidates, []);
  assert.deepEqual(view.lastRun.deferredCandidates, []);
  assert.equal(view.lastRun.counts.merged, 1);
  assert.equal(view.lastRun.counts.delivered, 1);
  assert.equal(view.lastRun.delivered[0].runId, 'lr_a');
  assert.equal(view.lastRun.delivered[0].commitShortSha, sha('3').slice(0, 12));
  assert.equal(view.lastRun.candidates[0].disposition, 'merged');
  assert.equal(view.lastRun.candidates[0].reason, 'merged');
  assert.deepEqual(view.lastRun.evidenceGate.verdicts, {
    pass: 1, fail: 0, not_evaluated: 0, unknown: 0,
  });
  assert.equal(view.lastRun.evidenceGate.total, 1);
  assert.equal(view.lastRun.timings.at, APPROVED);
  assert.equal(view.lastRun.queueDigestBefore, digest('a'));
  assert.equal(view.lastRun.queueDigestAfter, digest('a'));
  assert.deepEqual(view.alerts, []);
  assert.deepEqual(view.blockers, []);
  assert.deepEqual(view.diagnostics.codes, []);
});

test('W823 compat mode is flagged honestly: policy compat, required false, warning alert, no delivery evidence blocker', () => {
  const f = fixture();
  f.evidenceGatePolicy = 'compat';
  f.deliveryEvidence.requiredForGovernedDelivery = false;
  const view = buildMergeTrainMissionView(f, happyOptions());
  assert.equal(view.mode.lifecycleEvidencePolicy, 'compat');
  assert.equal(view.mode.lifecycleEvidenceCompat, true);
  assert.equal(view.mode.lifecycleEvidenceRequired, false);
  assert.equal(view.deliveryEvidence.requiredForGovernedDelivery, false);
  assert.equal(view.deliveryEvidence.state, 'not_required');
  const compatAlert = view.alerts.find((alert) => alert.code === 'governed_compat_mode');
  assert.deepEqual(compatAlert, { code: 'governed_compat_mode', severity: 'warning' });
  assert.equal(view.alerts.filter((alert) => alert.code.startsWith('delivery_evidence')).length, 0);
  assert.equal(view.blockers.filter((blocker) => blocker.routeId === 'merge_train_delivery_evidence').length, 0);
  assert.equal(view.mode.lifecycleEvidencePolicy === 'governed', false);
  assert.equal(view.mode.w781GovernedAlways, true, 'w781 local CI gate stays governed always');
});

test('W823 provider missing: configured false + missingProducers -> critical alert and unconfigured blocker with trusted CI config need', () => {
  const f = fixture();
  f.configured = false;
  f.missingProducers = ['ciRunner', 'admission', 'gateInputFor'];
  const view = buildMergeTrainMissionView(f, happyOptions());
  assert.equal(view.mode.providerConfigured, false);
  assert.deepEqual(view.mode.missingProducers, ['admission', 'ciRunner', 'gateInputFor']);
  assert.equal(view.state, 'ready');
  assert.deepEqual(view.alerts.find((alert) => alert.code === 'provider_missing'), {
    code: 'provider_missing', severity: 'critical',
  });
  const blocker = view.blockers.find((item) => item.code === 'provider_unconfigured');
  assert.ok(blocker);
  assert.equal(blocker.severity, 'critical');
  assert.equal(blocker.needed, 'trusted_ci_config');
  assert.equal(blocker.routeId, null);
  assert.deepEqual(blocker.missingProducers, ['admission', 'ciRunner', 'gateInputFor']);
});

test('W823 composed review TTL: valid 1ms before expiry, expired at exact expiry boundary, ttlRemainingMs clamps to 0', () => {
  const expiry = '2026-12-26T05:30:00.001Z';
  const before = queuedFixture();
  before.composedReview.latest.expiresAt = expiry;
  const validView = buildMergeTrainMissionView(before, { now: NOW });
  assert.equal(validView.composedReview.state, 'valid');
  assert.equal(validView.composedReview.latest.ttlRemainingMs, 1);
  assert.deepEqual(validView.composedReview.invalidReasons, []);
  assert.equal(validView.blockers.some((blocker) => blocker.routeId === 'merge_train_review'), false);

  const atExpiry = queuedFixture();
  atExpiry.composedReview.latest.expiresAt = '2026-12-26T05:30:00.000Z';
  const expiredView = buildMergeTrainMissionView(atExpiry, { now: NOW });
  assert.equal(expiredView.composedReview.state, 'expired');
  assert.equal(expiredView.composedReview.latest.ttlRemainingMs, 0);
  assert.ok(expiredView.composedReview.invalidReasons.includes('composed_review_expired'));
  assert.equal(expiredView.alerts.find((alert) => alert.code === 'composed_review_expired').severity, 'warning');
  const blocker = expiredView.blockers.find((item) => item.code === 'owner_composed_review_expired');
  assert.ok(blocker);
  assert.equal(blocker.routeId, 'merge_train_review');
  assert.equal(blocker.needed, 'owner_explicit_composed_review');
  assert.ok(blocker.reasonCodes.includes('composed_review_expired'));
});

test('W823 composed review approval boundary: exactly approvedAt is valid; before approvedAt is pending (not yet valid)', () => {
  const atApproval = queuedFixture();
  atApproval.composedReview.latest.approvedAt = NOW;
  const valid = buildMergeTrainMissionView(atApproval, { now: NOW });
  assert.equal(valid.composedReview.state, 'valid');

  const early = queuedFixture();
  early.composedReview.latest.approvedAt = '2026-12-26T05:30:00.001Z';
  const pending = buildMergeTrainMissionView(early, { now: NOW });
  assert.equal(pending.composedReview.state, 'pending');
  assert.ok(pending.composedReview.invalidReasons.includes('composed_review_not_yet_valid'));
  assert.ok(pending.alerts.some((alert) => alert.code === 'composed_review_not_yet_valid'
    && alert.severity === 'warning'));
  assert.ok(pending.blockers.some((blocker) => blocker.code === 'owner_composed_review_not_yet_valid'));
});

test('W823 composed review queue digest mismatch is invalid with fixed reason and owner review action', () => {
  const f = queuedFixture();
  f.composedReview.latest.queueDigest = digest('d');
  const view = buildMergeTrainMissionView(f, { now: NOW });
  assert.equal(view.composedReview.state, 'invalid');
  assert.equal(view.composedReview.latest.queueDigestMatches, false);
  assert.deepEqual(view.composedReview.invalidReasons, ['composed_review_queue_digest_mismatch']);
  assert.ok(view.alerts.some((alert) => alert.code === 'composed_review_invalid'
    && alert.severity === 'warning'));
  const blocker = view.blockers.find((item) => item.code === 'owner_composed_review_invalid');
  assert.ok(blocker);
  assert.equal(blocker.routeId, 'merge_train_review');
  assert.deepEqual(blocker.reasonCodes, ['composed_review_queue_digest_mismatch']);
});

test('W823 composed review missing on a non-empty queue -> pending, missing reason, warning, review blocker', () => {
  const f = queuedFixture();
  f.composedReview.latest = null;
  const view = buildMergeTrainMissionView(f, { now: NOW });
  assert.equal(view.composedReview.exists, false);
  assert.equal(view.composedReview.state, 'pending');
  assert.equal(view.composedReview.latest, null);
  assert.deepEqual(view.composedReview.invalidReasons, ['composed_review_missing']);
  assert.ok(view.alerts.some((alert) => alert.code === 'composed_review_missing'
    && alert.severity === 'warning'));
  const blocker = view.blockers.find((item) => item.code === 'owner_composed_review_required');
  assert.ok(blocker);
  assert.equal(blocker.routeId, 'merge_train_review');
  assert.equal(blocker.severity, 'warning');
});

test('W823 composed review missing with empty queue is not_required and raises no review blocker', () => {
  const f = fixture();
  f.composedReview.latest = null;
  const view = buildMergeTrainMissionView(f, happyOptions());
  assert.equal(view.queue.countsByStatus.queued, 0);
  assert.equal(view.composedReview.exists, false);
  assert.equal(view.composedReview.state, 'not_required');
  assert.deepEqual(view.composedReview.invalidReasons, []);
  assert.equal(view.alerts.some((alert) => alert.code.startsWith('composed_review')), false);
  assert.equal(view.blockers.some((blocker) => blocker.routeId === 'merge_train_review'), false);
  assert.deepEqual(view.alerts, []);
  assert.deepEqual(view.blockers, []);
});

test('W823 pending seals exposed: count/valid states from caller-supplied snapshots; options content never copied', () => {
  const view = buildMergeTrainMissionView(fixture(), happyOptions({ pendingSeals: [pendingSeal()] }));
  assert.equal(view.pendingSeals.exposed, true);
  assert.equal(view.pendingSeals.source, 'caller_supplied');
  assert.equal(view.pendingSeals.state, 'present');
  assert.equal(view.pendingSeals.count, 1);
  assert.equal(view.pendingSeals.validCount, 1);
  assert.equal(view.pendingSeals.invalidCount, 0);
  assert.equal(view.pendingSeals.returned, 1);
  assert.equal(view.pendingSeals.truncated, false);
  assert.equal(view.pendingSeals.validationScope, 'structural_only');
  const seal = view.pendingSeals.seals[0];
  assert.equal(seal.pendingId, 'mtpend_abc123');
  assert.equal(seal.candidateId, 'cand_a');
  assert.equal(seal.runId, 'lr_a');
  assert.equal(seal.validation, 'structurally_valid');
  assert.deepEqual(seal.validationCodes, []);
  assert.equal(seal.commitShortSha, sha('3').slice(0, 12));
  assert.deepEqual(view.alerts.find((alert) => alert.code === 'pending_seals_present'), {
    code: 'pending_seals_present', severity: 'warning',
  });
  const json = JSON.stringify(view);
  assert.equal(json.includes('W823_OPTIONS_SECRET'), false);
  assert.equal(json.includes('bindingFacts'), false);
  assert.equal(json.includes('"options"'), false);

  // A future additive status field is also accepted (source: status).
  const f = fixture();
  f.pendingSeals = [pendingSeal()];
  const fromStatus = buildMergeTrainMissionView(f, happyOptions());
  assert.equal(fromStatus.pendingSeals.exposed, true);
  assert.equal(fromStatus.pendingSeals.source, 'status');
  assert.equal(fromStatus.pendingSeals.count, 1);
});

test('W823 pending seals absent from status stay explicitly unavailable (never a fake zero count)', () => {
  const view = buildMergeTrainMissionView(fixture(), happyOptions());
  assert.equal(view.pendingSeals.exposed, false);
  assert.equal(view.pendingSeals.state, 'unavailable');
  assert.equal(view.pendingSeals.count, null);
  assert.equal(view.pendingSeals.validCount, null);
  assert.equal(view.pendingSeals.invalidCount, null);
  assert.deepEqual(view.pendingSeals.seals, []);
  assert.deepEqual(view.pendingSeals.reasonCodes, ['pending_seals_not_exposed']);
  assert.equal(view.alerts.some((alert) => alert.code.startsWith('pending_seals')), false);
  assert.equal(view.blockers.some((blocker) => blocker.code === 'pending_seals_invalid'), false);
});

test('W823 pending seal validation: expiry at capture, missing binding, schema, record validation -> invalid codes + critical alert/blocker', () => {
  const expiredAtCapture = pendingSeal({
    pendingId: 'mtpend_a',
    gateCapturedAt: REVIEW_EXPIRES,
  });
  const missingBinding = pendingSeal({
    pendingId: 'mtpend_b',
    appliedTreeHash: undefined,
    schema: 'wrong.schema',
  });
  const view = buildMergeTrainMissionView(fixture(), happyOptions({
    pendingSeals: [expiredAtCapture, missingBinding, 'not-a-seal'],
  }));
  assert.equal(view.pendingSeals.exposed, true);
  assert.equal(view.pendingSeals.count, 3);
  assert.equal(view.pendingSeals.validCount, 0);
  assert.equal(view.pendingSeals.invalidCount, 3);
  assert.equal(view.pendingSeals.state, 'invalid');
  assert.equal(view.pendingSeals.seals.length, 3);
  const a = view.pendingSeals.seals.find((seal) => seal.pendingId === 'mtpend_a');
  assert.equal(a.validation, 'invalid');
  assert.deepEqual(a.validationCodes, ['pending_seal_expired_at_capture']);
  const b = view.pendingSeals.seals.find((seal) => seal.pendingId === 'mtpend_b');
  assert.equal(b.validation, 'invalid');
  assert.ok(b.validationCodes.includes('pending_seal_missing_binding'));
  assert.ok(b.validationCodes.includes('pending_seal_schema_invalid'));
  const record = view.pendingSeals.seals.find((seal) => seal.pendingId === MERGE_TRAIN_MISSION_VIEW_UNAVAILABLE);
  assert.ok(record);
  assert.deepEqual(record.validationCodes, ['pending_seal_record_invalid']);
  assert.ok(view.alerts.some((alert) => alert.code === 'pending_seals_invalid'
    && alert.severity === 'critical'));
  const blocker = view.blockers.find((item) => item.code === 'pending_seals_invalid');
  assert.ok(blocker);
  assert.equal(blocker.severity, 'critical');
  assert.equal(blocker.needed, 'server_pending_seal_reconciliation');
  assert.equal(blocker.routeId, null);
});

test('W823 pending seal structural validation is gate-time, not re-evaluated against explicit now after authorization expiry', () => {
  const lateNow = '2026-12-27T00:00:00.000Z';
  const view = buildMergeTrainMissionView(fixture(), {
    now: lateNow,
    pendingSeals: [pendingSeal()],
  });
  assert.equal(view.pendingSeals.state, 'present');
  assert.equal(view.pendingSeals.validCount, 1);
  assert.equal(view.pendingSeals.invalidCount, 0);
  assert.equal(view.pendingSeals.seals[0].validation, 'structurally_valid');
  assert.deepEqual(view.pendingSeals.seals[0].validationCodes, []);
  // The same now expires the review/delivery authorizations honestly.
  assert.equal(view.composedReview.state, 'expired');
  assert.equal(view.deliveryEvidence.state, 'expired');
});

test('W823 deliveryPending non-empty -> delivery_pending critical alert/blocker with fixed reason codes, no raw extras', () => {
  const f = fixture();
  f.lastRun.deliveryPending = [
    {
      runId: 'lr_a', candidateId: 'cand_a', reason: 'governed_delivery_seal_missing',
      token: 'W823_SECRET_PENDING_TOKEN', rawDiff: 'W823_SECRET_PENDING_DIFF',
    },
    { runId: 'lr_b', candidateId: 'cand_b', reason: 'governed_delivery_seal_git_mismatch' },
  ];
  const view = buildMergeTrainMissionView(f, happyOptions());
  assert.equal(view.lastRun.deliveryPendingCount, 2);
  assert.equal(view.lastRun.counts.deliveryPending, 2);
  assert.deepEqual(view.lastRun.deliveryPending.map((item) => item.candidateId), ['cand_a', 'cand_b']);
  assert.deepEqual(view.lastRun.deliveryPendingReasons, [
    'governed_delivery_seal_git_mismatch', 'governed_delivery_seal_missing',
  ]);
  assert.equal(view.alerts[0].code, 'delivery_pending');
  assert.equal(view.alerts[0].severity, 'critical');
  const blocker = view.blockers.find((item) => item.code === 'delivery_pending');
  assert.ok(blocker);
  assert.equal(blocker.severity, 'critical');
  assert.equal(blocker.needed, 'server_delivery_reconciliation');
  assert.equal(blocker.routeId, null);
  assert.deepEqual(blocker.reasonCodes, [
    'governed_delivery_seal_git_mismatch', 'governed_delivery_seal_missing',
  ]);
  const json = JSON.stringify(view);
  assert.equal(json.includes('W823_SECRET_PENDING'), false);
});

test('W823 delivery evidence TTL: valid before expiry, expired at boundary -> expired state, invalid reason, owner delivery-evidence blocker', () => {
  const before = fixture();
  before.deliveryEvidence.latest.expiresAt = '2026-12-26T05:30:00.001Z';
  before.composedReview.latest.expiresAt = '2026-12-26T05:30:00.001Z';
  const valid = buildMergeTrainMissionView(before, { now: NOW });
  assert.equal(valid.deliveryEvidence.state, 'valid');
  assert.equal(valid.deliveryEvidence.latest.ttlRemainingMs, 1);
  assert.deepEqual(valid.deliveryEvidence.invalidReasons, []);

  const atExpiry = fixture();
  atExpiry.deliveryEvidence.latest.expiresAt = NOW;
  atExpiry.composedReview.latest.expiresAt = NOW;
  const expired = buildMergeTrainMissionView(atExpiry, { now: NOW });
  assert.equal(expired.deliveryEvidence.state, 'expired');
  assert.equal(expired.deliveryEvidence.latest.ttlRemainingMs, 0);
  assert.ok(expired.deliveryEvidence.invalidReasons.includes('delivery_evidence_expired'));
  assert.ok(expired.alerts.some((alert) => alert.code === 'delivery_evidence_authorization_expired'
    && alert.severity === 'warning'));
  const blocker = expired.blockers.find((item) => item.code === 'delivery_evidence_expired');
  assert.ok(blocker);
  assert.equal(blocker.routeId, 'merge_train_delivery_evidence');
  assert.equal(blocker.needed, 'owner_delivery_evidence_mapping');
  assert.ok(blocker.reasonCodes.includes('delivery_evidence_expired'));
});

test('W823 delivery evidence missing under governed -> pending + required blocker on the delivery-evidence owner route', () => {
  const f = fixture();
  f.deliveryEvidence.latest = null;
  const view = buildMergeTrainMissionView(f, happyOptions());
  assert.equal(view.deliveryEvidence.state, 'pending');
  assert.equal(view.deliveryEvidence.latest, null);
  assert.deepEqual(view.deliveryEvidence.invalidReasons, ['delivery_evidence_missing']);
  assert.ok(view.alerts.some((alert) => alert.code === 'delivery_evidence_required'
    && alert.severity === 'warning'));
  const blocker = view.blockers.find((item) => item.code === 'delivery_evidence_required');
  assert.ok(blocker);
  assert.equal(blocker.routeId, 'merge_train_delivery_evidence');
  assert.equal(blocker.needed, 'owner_delivery_evidence_mapping');
  assert.deepEqual(blocker.reasonCodes, ['delivery_evidence_missing']);
  assert.equal(view.mode.lifecycleEvidenceRequired, true);
});

test('W823 delivery evidence compat mode: requiredForGovernedDelivery false -> not_required; mapping counts bounded and raw criteria content excluded', () => {
  const f = fixture();
  f.evidenceGatePolicy = 'compat';
  f.deliveryEvidence.requiredForGovernedDelivery = false;
  f.deliveryEvidence.latest.criterionMappingCount = undefined;
  f.deliveryEvidence.latest.negativeControlCount = undefined;
  f.deliveryEvidence.latest.criteria = [
    { text: 'W823_RAW_CRITERION_SECRET_1' },
    { text: 'W823_RAW_CRITERION_SECRET_2' },
  ];
  f.deliveryEvidence.latest.negativeControls = [{}, {}, {}];
  const view = buildMergeTrainMissionView(f, happyOptions());
  assert.equal(view.deliveryEvidence.state, 'not_required');
  assert.equal(view.deliveryEvidence.latest.criterionMappingCount, 2);
  assert.equal(view.deliveryEvidence.latest.negativeControlCount, 3);
  assert.equal(view.deliveryEvidence.latest.candidateCount, 1);
  assert.equal(view.deliveryEvidence.latest.candidateIds[0], 'cand_a');
  const json = JSON.stringify(view);
  assert.equal(json.includes('W823_RAW_CRITERION_SECRET'), false);
  assert.equal(json.includes('W823_RAW_NEGATIVE'), false);
  assert.equal(view.mode.lifecycleEvidencePolicy, 'compat');
});

test('W823 failed/isolated candidate outcome: isolated id, reason, stage, finding codes; alert and conflict blocker', () => {
  const f = fixture();
  f.queues[0].candidateOrder = ['cand_a', 'cand_b'];
  f.queues[0].candidates.push(candidate('cand_b', 'conflict', { candidateSha: sha('4') }));
  f.lastRun.candidates = [
    f.lastRun.candidates[0],
    {
      candidateId: 'cand_b', disposition: 'isolated', isolationReason: 'ci_failed',
      stage: 'ci', findingCodes: ['mismatch', 'composed_check_failed'], runId: 'lr_b',
    },
  ];
  f.lastRun.isolatedCandidates = ['cand_b'];
  f.lastRun.train.isolatedCandidates = ['cand_b'];
  const view = buildMergeTrainMissionView(f, happyOptions());
  assert.deepEqual(view.lastRun.isolatedCandidates, ['cand_b']);
  assert.equal(view.lastRun.counts.isolated, 1);
  const outcome = view.lastRun.candidates.find((item) => item.candidateId === 'cand_b');
  assert.equal(outcome.disposition, 'isolated');
  assert.equal(outcome.reason, 'ci_failed');
  assert.equal(outcome.stage, 'ci');
  assert.deepEqual(outcome.findingCodes, ['composed_check_failed', 'mismatch']);
  assert.equal(outcome.runId, 'lr_b');
  const queueCandidate = view.queue.candidates.find((item) => item.candidateId === 'cand_b');
  assert.equal(queueCandidate.status, 'conflict');
  assert.equal(queueCandidate.reason, 'ci_failed');
  assert.equal(queueCandidate.stage, 'ci');
  assert.equal(queueCandidate.disposition, 'isolated');
  assert.equal(queueCandidate.runId, 'lr_b');
  assert.equal(view.queue.countsByStatus.conflict, 1);
  assert.ok(view.alerts.some((alert) => alert.code === 'isolated_candidates'
    && alert.severity === 'warning'));
  assert.ok(view.alerts.some((alert) => alert.code === 'queue_conflicts'
    && alert.severity === 'warning'));
  assert.ok(view.blockers.some((blocker) => blocker.code === 'queue_candidates_conflict'
    && blocker.count === 1));
});

test('W823 deferred candidate disposition surfaces deferredCandidates and info alert', () => {
  const f = fixture();
  f.queues[0].candidateOrder = ['cand_a', 'cand_d'];
  f.queues[0].candidates.push(candidate('cand_d', 'queued', { candidateSha: sha('7') }));
  f.lastRun.candidates.push({
    candidateId: 'cand_d', disposition: 'deferred', reasonCodes: [{ code: 'gate_not_passed' }],
    runId: 'lr_d',
  });
  const view = buildMergeTrainMissionView(f, happyOptions());
  assert.deepEqual(view.lastRun.deferredCandidates, ['cand_d']);
  assert.equal(view.lastRun.counts.deferred, 1);
  const outcome = view.lastRun.candidates.find((item) => item.candidateId === 'cand_d');
  assert.equal(outcome.disposition, 'deferred');
  assert.equal(outcome.reason, 'gate_not_passed');
  const queueCandidate = view.queue.candidates.find((item) => item.candidateId === 'cand_d');
  assert.equal(queueCandidate.reason, 'gate_not_passed');
  assert.equal(queueCandidate.status, 'queued');
  assert.deepEqual(view.alerts.find((alert) => alert.code === 'deferred_candidates'), {
    code: 'deferred_candidates', severity: 'info',
  });
});

test('W823 secret-like values and token-like properties are denied/redacted to unavailable with diagnostics, never echoed', () => {
  const f = fixture();
  f.token = 'W823_SECRET_TOP';
  f.queues[0].candidates[0].token = 'W823_SECRET_CAND';
  f.queues[0].candidates[0].idempotencyKey = 'W823_SECRET_IDEM';
  f.queues[0].candidates[0].branch = 'Bearer W823_SECRET_BEARER';
  f.queues[0].candidates[0].candidateId = 'ghp_W823SECRETGHPTOKEN1234';
  f.queues[0].candidates[0].changedFiles = ['W823_SECRET_CHANGED_FILE'];
  f.composedReview.latest.actorUserId = 'sk-W823SECRETSK123';
  f.lastRun.diff = 'W823_SECRET_DIFF';
  f.lastRun.candidates[0].findingCodes = ['token=W823_SECRET_FINDING'];
  f.lastRun.candidates[0].isolationReason = 'token:W823_SECRET_REASON';
  f.lastRun.candidates[0].candidateId = 'sk-W823_SECRET_SK_ID';
  f.deliveryEvidence.latest.criteria = 'W823_SECRET_CRIT';
  const view = buildMergeTrainMissionView(f, happyOptions());
  const json = JSON.stringify(view);
  for (const marker of ['W823_SECRET', 'W823SECRET', 'Bearer W823', 'ghp_', 'sk-W823']) {
    assert.equal(json.includes(marker), false, `raw secret marker ${marker} leaked`);
  }
  assert.ok(view.diagnostics.redactions > 0);
  assert.equal(view.state, 'degraded');
  assert.equal(view.queue.candidates[0].candidateId, 'unavailable');
  assert.equal(view.queue.candidates[0].branch, 'unavailable');
  assert.equal(Object.hasOwn(view, 'token'), false);
  assert.equal(Object.hasOwn(view.queue.candidates[0], 'token'), false);
  assert.equal(Object.hasOwn(view.queue.candidates[0], 'idempotencyKey'), false);
  assert.equal(Object.hasOwn(view.queue.candidates[0], 'changedFiles'), false);
  assert.equal(view.lastRun.candidates.some((item) => item.candidateId.startsWith('sk-')), false);
  assert.ok(view.alerts.some((alert) => alert.code === 'status_degraded' && alert.severity === 'info'));
});

test('W823 unknown candidate/train statuses collapse to unknown and count in the unknown bucket', () => {
  const f = fixture();
  f.queues[0].candidates[0].status = 'mystery_status';
  f.lastRun.train.status = 'exploded';
  const view = buildMergeTrainMissionView(f, happyOptions());
  assert.equal(view.queue.candidates[0].status, 'unknown');
  assert.equal(view.queue.countsByStatus.unknown, 1);
  assert.equal(view.queue.countsByStatus.integrated, 0);
  assert.equal(view.lastRun.status, 'unknown');
  assert.ok(view.diagnostics.codes.includes('candidate_status_unknown'));
  assert.ok(view.diagnostics.codes.includes('last_run_status_unknown'));
  assert.equal(view.state, 'degraded');
  const json = JSON.stringify(view);
  assert.equal(json.includes('mystery_status'), false);
  assert.equal(json.includes('exploded'), false);
});

test('W823 bounded arrays: candidate budgets, queue budget, last-run id budget, counts preserved and truncation flagged', () => {
  const f = fixture();
  const ids = Array.from({ length: 60 }, (_, i) => `cand_${String(i).padStart(2, '0')}`);
  f.queues = [{
    key: '/tmp/w823/repo#main',
    target: { repository: '/tmp/w823/repo', targetBranch: 'main' },
    baseSha: sha('1'), baseGeneration: 1, seq: 1,
    candidateOrder: ids,
    candidates: ids.map((id) => candidate(id, 'queued')),
  }];
  f.composedReview.latest.candidateIds = ids;
  f.lastRun = null;
  const view = buildMergeTrainMissionView(f, { now: NOW });
  assert.equal(view.queue.totalCandidates, 60);
  assert.equal(view.queue.returnedCandidates, MERGE_TRAIN_MISSION_VIEW_LIMITS.maxCandidates);
  assert.equal(view.queue.truncated, true);
  assert.equal(view.queue.candidates.length, MERGE_TRAIN_MISSION_VIEW_LIMITS.maxCandidates);
  assert.equal(view.queue.queues[0].candidateCount, 60);
  assert.equal(view.queue.queues[0].returnedCandidates, MERGE_TRAIN_MISSION_VIEW_LIMITS.maxCandidates);
  assert.equal(view.queue.countsByStatus.queued, 60);
  assert.equal(view.diagnostics.truncated, true);
  assert.equal(view.state, 'degraded');

  // Queue budget + last-run id budget.
  const g = fixture();
  g.queues = Array.from({ length: 25 }, (_, i) => ({
    key: `/tmp/w823/repo#branch${i}`,
    target: { repository: '/tmp/w823/repo', targetBranch: `branch${i}` },
    baseSha: sha('1'), baseGeneration: 1, seq: 1,
    candidateOrder: [`qc_${i}`],
    candidates: [candidate(`qc_${i}`, 'queued')],
  }));
  const isoIds = Array.from({ length: 60 }, (_, i) => `iso_${String(i).padStart(2, '0')}`);
  g.lastRun.isolatedCandidates = isoIds;
  g.lastRun.train.isolatedCandidates = isoIds;
  const view2 = buildMergeTrainMissionView(g, { now: NOW });
  assert.equal(view2.queue.totalQueues, 25);
  assert.equal(view2.queue.returnedQueues, MERGE_TRAIN_MISSION_VIEW_LIMITS.maxQueues);
  assert.equal(view2.queue.queuesTruncated, true);
  assert.equal(view2.queue.totalCandidates, 25);
  assert.equal(view2.queue.countsByStatus.queued, 25);
  assert.equal(view2.queue.returnedCandidates, MERGE_TRAIN_MISSION_VIEW_LIMITS.maxQueues);
  assert.equal(view2.queue.queues.length, MERGE_TRAIN_MISSION_VIEW_LIMITS.maxQueues);
  assert.equal(view2.lastRun.counts.isolated, 60);
  assert.equal(view2.lastRun.isolatedCandidates.length, MERGE_TRAIN_MISSION_VIEW_LIMITS.maxCandidateIds);
});

test('W823 oversized input fails closed with fixed code; output never echoes the oversized content', () => {
  const f = fixture();
  f.lastRun.rawDiff = `W823_OVERSIZED_${'x'.repeat(600 * 1024)}`;
  const view = buildMergeTrainMissionView(f, happyOptions());
  assert.equal(view.state, 'unavailable');
  assert.deepEqual(view.reasonCodes, ['status_oversized']);
  assert.equal(view.readOnly, true);
  assert.equal(view.actionsAvailable, false);
  assert.deepEqual(view.alerts, [{ code: 'status_unavailable', severity: 'critical' }]);
  assert.equal(view.blockers[0].code, 'status_unavailable');
  assert.equal(view.blockers[0].needed, 'valid_owner_status_payload');
  assert.ok(view.diagnostics.codes.includes('status_oversized'));
  const json = JSON.stringify(view);
  assert.equal(json.includes('W823_OVERSIZED'), false);
  assert.ok(json.length < 5000);
});

test('W823 schema mismatch / non-object / unserializable inputs fail closed with fixed codes', () => {
  const invalid = buildMergeTrainMissionView(null, { now: NOW });
  assert.equal(invalid.state, 'unavailable');
  assert.deepEqual(invalid.reasonCodes, ['status_invalid']);
  assert.equal(invalid.schema, MERGE_TRAIN_MISSION_VIEW_SCHEMA);
  assert.equal(invalid.version, MERGE_TRAIN_MISSION_VIEW_VERSION);
  assert.equal(invalid.readOnly, true);

  const badSchema = buildMergeTrainMissionView({ schema: 'something.else.v9', version: 1 }, { now: NOW });
  assert.equal(badSchema.state, 'unavailable');
  assert.deepEqual(badSchema.reasonCodes, ['status_schema_unsupported']);

  const badVersion = buildMergeTrainMissionView({
    schema: MERGE_TRAIN_STATUS_SCHEMA, version: 2,
  }, { now: NOW });
  assert.equal(badVersion.state, 'unavailable');
  assert.deepEqual(badVersion.reasonCodes, ['status_schema_unsupported']);

  const cyclic = { schema: MERGE_TRAIN_STATUS_SCHEMA, version: 1 };
  cyclic.self = cyclic;
  const unserializable = buildMergeTrainMissionView(cyclic, { now: NOW });
  assert.equal(unserializable.state, 'unavailable');
  assert.deepEqual(unserializable.reasonCodes, ['status_unserializable']);

  const bigint = buildMergeTrainMissionView({
    schema: MERGE_TRAIN_STATUS_SCHEMA, version: 1, queueDigest: 10n,
  }, { now: NOW });
  assert.equal(bigint.state, 'unavailable');
  assert.deepEqual(bigint.reasonCodes, ['status_unserializable']);
  assert.equal(JSON.stringify(bigint).includes('queueDigest'), false);
  assert.equal(bigint.queue.digest, null);
});

test('W823 missing optional sections and absent lastRun degrade gracefully without throwing', () => {
  const minimal = buildMergeTrainMissionView({
    schema: MERGE_TRAIN_STATUS_SCHEMA, version: 1,
  }, { now: NOW });
  assert.equal(minimal.state, 'degraded');
  assert.equal(minimal.mode.providerConfigured, null);
  assert.equal(minimal.lastRun, null);
  assert.equal(minimal.queue.totalCandidates, 0);
  assert.equal(minimal.composedReview.state, 'unavailable');
  assert.equal(minimal.deliveryEvidence.state, 'unavailable');
  assert.equal(minimal.pendingSeals.exposed, false);
  assert.ok(minimal.diagnostics.codes.includes('queues_unavailable'));
  assert.ok(minimal.diagnostics.codes.includes('composed_review_unavailable'));
  assert.ok(minimal.diagnostics.codes.includes('delivery_evidence_unavailable'));
  assert.doesNotThrow(() => JSON.stringify(minimal));

  const f = fixture();
  delete f.lastRun;
  const view = buildMergeTrainMissionView(f, { now: NOW });
  assert.equal(view.lastRun, null);
  assert.equal(view.state, 'ready');
  assert.deepEqual(view.alerts, []);
  assert.deepEqual(view.blockers, []);
  assert.equal(view.alerts.some((alert) => alert.code.startsWith('evidence_gate')), false);

  const g = fixture();
  delete g.deliveryEvidence;
  const noEvidence = buildMergeTrainMissionView(g, { now: NOW });
  assert.equal(noEvidence.deliveryEvidence.state, 'unavailable');
  assert.equal(noEvidence.mode.lifecycleEvidenceRequired, true, 'policy fallback still reports governed requirement');
});

test('W823 determinism: repeated calls and re-ordered queues produce byte-identical JSON; input is not mutated or frozen', () => {
  const f = fixture();
  const q2 = structuredClone(f.queues[0]);
  q2.key = '/tmp/w823/repo#zeta';
  q2.target.targetBranch = 'zeta';
  q2.candidateOrder = ['cand_z'];
  q2.candidates = [candidate('cand_z', 'queued', { candidateSha: sha('9') })];
  f.queues.push(q2);
  const before = JSON.stringify(f);
  const first = buildMergeTrainMissionView(f, happyOptions());
  const second = buildMergeTrainMissionView(f, happyOptions());
  assert.equal(JSON.stringify(first), JSON.stringify(second));
  assert.equal(JSON.stringify(f), before, 'input must not be mutated');
  assert.equal(Object.isFrozen(f), false);
  const cloned = JSON.parse(before);
  const third = buildMergeTrainMissionView(cloned, happyOptions());
  assert.equal(JSON.stringify(first), JSON.stringify(third));

  const reordered = JSON.parse(before);
  reordered.queues.reverse();
  const fourth = buildMergeTrainMissionView(reordered, happyOptions());
  assert.equal(JSON.stringify(first), JSON.stringify(fourth), 'queues are sorted deterministically');
  assert.deepEqual(first.queue.queues.map((queue) => queue.key), [
    '/tmp/w823/repo#main', '/tmp/w823/repo#zeta',
  ]);

  const shuffledIds = fixture();
  shuffledIds.lastRun.mergedCandidates = ['cand_a'];
  shuffledIds.lastRun.isolatedCandidates = ['cand_c', 'cand_b'];
  const a = buildMergeTrainMissionView(shuffledIds, happyOptions());
  shuffledIds.lastRun.isolatedCandidates = ['cand_b', 'cand_c'];
  const b = buildMergeTrainMissionView(shuffledIds, happyOptions());
  assert.equal(JSON.stringify(a), JSON.stringify(b), 'id arrays are sorted deterministically');
});

test('W823 explicit now only: Date.now is never called; missing/invalid now leaves TTL unavailable and tests unknown', () => {
  const realNow = Date.now;
  try {
    Date.now = () => { throw new Error('W823 clock read must never happen'); };
    const withNow = buildMergeTrainMissionView(queuedFixture(), { now: NOW });
    assert.equal(withNow.now, NOW);
    assert.equal(withNow.composedReview.latest.ttlRemainingMs, 30000);
    assert.equal(withNow.composedReview.state, 'valid');
    const withoutNow = buildMergeTrainMissionView(queuedFixture());
    assert.equal(withoutNow.now, null);
    assert.equal(withoutNow.composedReview.state, 'unknown');
    assert.equal(withoutNow.composedReview.latest.ttlRemainingMs, null);
    assert.equal(withoutNow.deliveryEvidence.state, 'unknown');
    assert.equal(withoutNow.deliveryEvidence.latest.ttlRemainingMs, null);
    assert.ok(withoutNow.blockers.some((blocker) => blocker.code === 'owner_composed_review_unverifiable'));
    assert.ok(withoutNow.blockers.some((blocker) => blocker.code === 'delivery_evidence_unverifiable'));
    assert.equal(withoutNow.alerts.some((alert) => alert.code.endsWith('_expired')), false);

    const badNow = buildMergeTrainMissionView(queuedFixture(), { now: 'not-a-date' });
    assert.equal(badNow.now, null);
    assert.ok(badNow.diagnostics.codes.includes('now_invalid'));
    assert.equal(badNow.state, 'degraded');
  } finally {
    Date.now = realNow;
  }
});

test('W823 now accepts ISO/number/Date equivalently and TTL is exact', () => {
  const iso = buildMergeTrainMissionView(queuedFixture(), { now: NOW });
  const number = buildMergeTrainMissionView(queuedFixture(), { now: NOW_MS });
  const date = buildMergeTrainMissionView(queuedFixture(), { now: new Date(NOW) });
  assert.equal(iso.now, NOW);
  assert.equal(number.now, NOW);
  assert.equal(date.now, NOW);
  assert.equal(iso.composedReview.latest.ttlRemainingMs, 30000);
  assert.equal(number.composedReview.latest.ttlRemainingMs, 30000);
  assert.equal(date.composedReview.latest.ttlRemainingMs, 30000);
  assert.equal(JSON.stringify(iso), JSON.stringify(number));
  assert.equal(JSON.stringify(iso), JSON.stringify(date));
  const emptyString = buildMergeTrainMissionView(queuedFixture(), { now: '' });
  assert.equal(emptyString.now, null);
  assert.ok(emptyString.diagnostics.codes.includes('now_invalid'));
});

test('W823 evidence gate verdict counts from optional run summaries; unavailable when not supplied; fail alert', () => {
  const f = fixture();
  const view = buildMergeTrainMissionView(f, {
    now: NOW,
    runSummaries: [
      { runId: 'r1', evidenceGate: { verdict: 'pass' } },
      { runId: 'r2', evidenceGate: { verdict: 'blocked' } },
      { runId: 'r3' },
      { runId: 'r4', evidenceGate: { verdict: 'weird' } },
      'pass',
    ],
  });
  assert.equal(view.lastRun.evidenceGate.state, 'available');
  assert.deepEqual(view.lastRun.evidenceGate.verdicts, {
    pass: 2, fail: 1, not_evaluated: 1, unknown: 1,
  });
  assert.equal(view.lastRun.evidenceGate.total, 5);
  assert.ok(view.alerts.some((alert) => alert.code === 'evidence_gate_verdicts_failed'
    && alert.severity === 'warning'));

  const noSummaries = buildMergeTrainMissionView(fixture(), { now: NOW });
  assert.equal(noSummaries.lastRun.evidenceGate.state, 'unavailable');
  assert.deepEqual(noSummaries.lastRun.evidenceGate.reasonCodes, ['evidence_gate_verdicts_unavailable']);
  assert.ok(noSummaries.alerts.some((alert) => alert.code === 'evidence_gate_verdicts_unavailable'
    && alert.severity === 'info'));
  assert.equal(noSummaries.state, 'ready');
});

test('W823 candidate branch is optional: copied only when supplied, never fabricated; commitShortSha is 12 hex chars', () => {
  const withoutBranch = buildMergeTrainMissionView(fixture(), happyOptions());
  assert.equal(withoutBranch.queue.candidates[0].branch, null);
  const f = fixture();
  f.queues[0].candidates[0].branch = 'lifecycle/cand_a';
  const withBranch = buildMergeTrainMissionView(f, happyOptions());
  assert.equal(withBranch.queue.candidates[0].branch, 'lifecycle/cand_a');
  const short = withBranch.queue.candidates[0].commitShortSha;
  assert.equal(short.length, 12);
  assert.match(short, /^[0-9a-f]{12}$/);
  assert.equal(short, sha('2').slice(0, 12));
  assert.ok(Object.isFrozen(withBranch.queue.candidates[0]));
});

test('W823 raw payload content never reaches the model and owner routes are static', () => {
  const f = fixture();
  f.diff = 'W823_RAW_DIFF_SENTINEL';
  f.stdout = 'W823_RAW_STDOUT_SENTINEL';
  f.stderr = 'W823_RAW_STDERR_SENTINEL';
  f.queues[0].candidates[0].changedFiles = ['W823_RAW_CHANGED_SENTINEL'];
  f.lastRun.rawDiff = 'W823_RAW_LASTDIFF_SENTINEL';
  f.lastRun.candidates[0].message = 'W823_RAW_MESSAGE_SENTINEL';
  f.lastRun.candidates[0].output = 'W823_RAW_OUTPUT_SENTINEL';
  f.composedReview.latest.actorUserId = 'W823_RAW_ACTOR_SENTINEL';
  f.deliveryEvidence.latest.rawCriteria = 'W823_RAW_CRITERIA_SENTINEL';
  const view = buildMergeTrainMissionView(f, happyOptions({
    pendingSeals: [pendingSeal({ options: { marker: 'W823_RAW_SEAL_OPTIONS_SENTINEL' } })],
    runSummaries: [{
      runId: 'lr_a', evidenceGate: { verdict: 'pass' },
      stdout: 'W823_RAW_RUN_STDOUT_SENTINEL',
    }],
  }));
  const json = JSON.stringify(view);
  for (const sentinel of [
    'W823_RAW_DIFF_SENTINEL', 'W823_RAW_STDOUT_SENTINEL', 'W823_RAW_STDERR_SENTINEL',
    'W823_RAW_CHANGED_SENTINEL', 'W823_RAW_LASTDIFF_SENTINEL', 'W823_RAW_MESSAGE_SENTINEL',
    'W823_RAW_OUTPUT_SENTINEL', 'W823_RAW_ACTOR_SENTINEL', 'W823_RAW_CRITERIA_SENTINEL',
    'W823_RAW_SEAL_OPTIONS_SENTINEL', 'W823_RAW_RUN_STDOUT_SENTINEL',
  ]) {
    assert.equal(json.includes(sentinel), false, `${sentinel} leaked into the view`);
  }
  assert.equal(Object.hasOwn(view, 'diff'), false);
  assert.equal(Object.hasOwn(view.lastRun, 'rawDiff'), false);
  assert.equal(Object.hasOwn(view.queue.candidates[0], 'changedFiles'), false);
  assert.equal(view.readOnly, true);
  assert.equal(view.actionsAvailable, false);
  assert.equal(Object.isFrozen(view.ownerRoutes), true);
  assert.equal(Object.isFrozen(view.ownerRoutes[0]), true);
  for (const route of view.ownerRoutes) {
    assert.ok(['GET', 'POST', 'PUT'].includes(route.method));
    assert.ok(route.path.startsWith('/api/v1/v7/local-ci/'));
    assert.equal(typeof route.id, 'string');
    assert.equal(typeof route.purpose, 'string');
  }
  assert.ok(view.ownerRoutes.some((route) => route.id === 'merge_train_review'
    && route.method === 'POST' && route.path === '/api/v1/v7/local-ci/merge-train/review'));
  assert.deepEqual(view.ownerRoutes, MERGE_TRAIN_OWNER_ROUTES);
});
