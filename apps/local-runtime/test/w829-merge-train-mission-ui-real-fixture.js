// W829 — shared synthetic governed merge-train fixture for the real-route live
// Chromium smoke (and its separate 404 negative control).
//
// This is the W826 persisted-fixture logic (real pure integration-queue
// functions + the persisted integration doc + persisted lifecycle run docs),
// parameterised on an explicit clock and with one addition: a persisted
// delivery-evidence authorization so the Mission view's delivery-evidence
// section renders its real "valid" state (W826 only seeded the composed review
// authorization, leaving delivery evidence honestly pending).
//
// Local-only / synthetic: no production data, no real git, no network.

import {
  MERGE_TRAIN_PENDING_SEAL_SCHEMA,
} from '../../../packages/shall-product/src/mergeTrainMissionView.js';
import {
  createIntegrationQueueState, enqueueCandidate, integrationQueueDigest,
} from '../../../packages/shall-product/src/integrationQueue.js';
import {
  V7_INTEGRATION_STATE_SCHEMA, V7_INTEGRATION_STATE_VERSION, V7_INTEGRATION_SETTINGS_KEY,
} from '../src/lifecycleIntegration.js';

export const W829_VIEW_PATH = '/api/v1/v7/local-ci/merge-train/mission-view';

export const W829_FIXTURE = Object.freeze({
  repository: '/tmp/shall-w829-synthetic-repository',
  targetBranch: 'main',
  mergedCandidate: 'cand_w829_merged',
  isolatedCandidate: 'cand_w829_iso',
  conflictCandidate: 'cand_w829_conflict',
  mergedRun: 'lr_w829_merged',
  isolatedRun: 'lr_w829_iso',
  unreferencedRun: 'lr_w829_unreferenced',
  mergedBranch: 'feature/w829-merged',
  isolatedBranch: 'feature/w829-iso',
  validSeal: 'mtpend_w829_valid',
  invalidSeal: 'mtpend_w829_invalid',
  trainId: 'train_w829_1',
  reviewAuthorizationId: 'mtra_w829_synthetic',
  deliveryEvidenceAuthorizationId: 'mtdel_w829_synthetic',
});

export const W829_SECRET_SENTINEL = 'W829_SYNTHETIC_SECRET_SENTINEL_DO_NOT_RENDER';
export const W829_FENCING_TOKEN = 'W829_RAW_FENCING_TOKEN_SENTINEL';

const iso = (ms) => new Date(ms).toISOString();

export function setSetting(db, key, value, nowMs) {
  db.prepare(`INSERT INTO workforce_settings (key, value_json, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`)
    .run(key, JSON.stringify(value), iso(nowMs));
}

export function seedLifecycleRun(db, nowMs, runId, {
  candidateId = null, branch = null, executionBranch = null, verdict = null,
  status = 'ready_for_integration',
} = {}) {
  const doc = {
    schema: 'shall.v7Lifecycle.run.v1',
    version: 1,
    runId,
    correlationId: `corr-w829-${runId}`,
    title: `W829 synthetic ${runId}`,
    status,
    projectId: 'p_w829',
    workspaceId: 'w_w829',
    tenantId: 't_w829',
    tasks: [],
    events: [],
    receipts: [],
    evidence: [],
    findings: [],
    commands: {},
    reviewState: {
      attempt: 1, promptId: null, lease: null, claim: null, outcome: null, status: null,
      lastResult: { verdict: 'pass' }, needsRereview: false,
    },
    integration: { candidateId, phase: 'queued' },
    execution: executionBranch ? { branch: executionBranch } : undefined,
    prDraft: branch ? { branch } : undefined,
    evidenceGate: verdict ? { schema: 'shall.v7Lifecycle.evidenceGate.v1', verdict } : undefined,
    delivery: status === 'delivered' ? { status: 'delivered' } : null,
  };
  setSetting(db, `v7.lifecycle.run.${runId}`, doc, nowMs);
}

/**
 * Seed the governed merge-train mission state on a real runtime's SQLite DB.
 *
 * @param {{db: any}} runtime createApp() runtime
 * @param {{now: number}} options explicit clock (same instant as createApp v7Now)
 */
export function seedGovernedMergeTrainFixture(runtime, { now: nowMs }) {
  const db = runtime.db;
  const baseSha = '1'.repeat(40);
  const mergedSha = '2'.repeat(40);
  const isolatedSha = '3'.repeat(40);
  const conflictSha = '4'.repeat(40);
  const appliedSha = 'c'.repeat(40);
  const appliedTreeHash = '9'.repeat(40);
  const sourceTreeHash = '8'.repeat(40);
  const { repository: REPOSITORY, targetBranch: TARGET_BRANCH } = W829_FIXTURE;

  let state = createIntegrationQueueState();
  const enqueue = (candidateId, candidateSha) => {
    state = enqueueCandidate(state, {
      repository: REPOSITORY,
      targetBranch: TARGET_BRANCH,
      now: nowMs,
      candidateId,
      candidateSha,
      baseSha,
      changedFiles: ['src/w829.txt'],
      resourceKeys: [],
      author: { id: 'owner-w829', name: 'W829 Owner' },
      title: `W829 fixture ${candidateId}`,
    }).state;
  };
  enqueue(W829_FIXTURE.mergedCandidate, mergedSha);
  enqueue(W829_FIXTURE.isolatedCandidate, isolatedSha);
  enqueue(W829_FIXTURE.conflictCandidate, conflictSha);
  // The pure queue returns frozen state; fixture edits happen on a writable
  // JSON clone (the persisted doc is plain JSON, exactly like the real store).
  state = JSON.parse(JSON.stringify(state));

  const queueKey = Object.keys(state.queues)[0];
  const queue = state.queues[queueKey];
  queue.candidates[W829_FIXTURE.mergedCandidate].status = 'integrated';
  queue.candidates[W829_FIXTURE.mergedCandidate].integrated = {
    integratedSha: appliedSha, baseSha, checks: [],
  };
  queue.candidates[W829_FIXTURE.conflictCandidate].status = 'conflict';
  queue.candidates[W829_FIXTURE.conflictCandidate].conflict = { code: 'merge_conflict' };
  queue.writerLease = {
    writerId: 'writer-w829',
    acquiredAt: iso(nowMs - 60_000),
    lastHeartbeatAt: iso(nowMs - 1_000),
    expiresAt: iso(nowMs + 600_000),
    candidateId: W829_FIXTURE.isolatedCandidate,
    token: W829_FENCING_TOKEN,
  };
  state.lastSeq = (Number(state.lastSeq) || 0) + 3;
  state.updatedAt = iso(nowMs - 1_000);
  const queueDigest = integrationQueueDigest(state);

  const approvedAt = iso(nowMs - 120_000);
  const expiresAt = iso(nowMs + 3_600_000);

  const validSeal = {
    schema: MERGE_TRAIN_PENDING_SEAL_SCHEMA,
    pendingId: W829_FIXTURE.validSeal,
    status: 'pending',
    repository: REPOSITORY,
    targetBranch: TARGET_BRANCH,
    authorizationId: W829_FIXTURE.deliveryEvidenceAuthorizationId,
    reviewAuthorizationId: W829_FIXTURE.reviewAuthorizationId,
    actorUserId: 'owner-w829',
    policyId: 'policy-w829',
    policyVersion: 1,
    policyDigest: `sha256:${'d'.repeat(64)}`,
    configDigest: `sha256:${'f'.repeat(64)}`,
    suiteId: 'w829-suite',
    queueDigestBefore: queueDigest,
    baseSha,
    targetTipSha: baseSha,
    trainId: W829_FIXTURE.trainId,
    round: 1,
    candidateId: W829_FIXTURE.mergedCandidate,
    runId: W829_FIXTURE.mergedRun,
    appliedOrder: 0,
    appliedCommitSha: appliedSha,
    appliedTreeHash,
    parentSha: baseSha,
    sourceCommitSha: mergedSha,
    sourceTreeHash,
    prospectiveCandidateSha: appliedSha,
    criterionChecks: [{ name: W829_SECRET_SENTINEL }],
    checks: [{ name: W829_SECRET_SENTINEL, passed: true }],
    options: { bindingFacts: { nested: W829_SECRET_SENTINEL } },
    ciLogDigest: `sha256:${'7'.repeat(64)}`,
    gateCapturedAt: iso(nowMs - 30_000),
    authorizationApprovedAt: approvedAt,
    authorizationExpiresAt: expiresAt,
  };
  const invalidSeal = {
    ...validSeal,
    schema: 'shall.v7Lifecycle.mergeTrain.deliveryPendingSeal.v0',
    pendingId: W829_FIXTURE.invalidSeal,
    candidateId: W829_FIXTURE.isolatedCandidate,
    runId: W829_FIXTURE.isolatedRun,
    options: { bindingFacts: { nested: W829_SECRET_SENTINEL } },
  };
  delete invalidSeal.appliedTreeHash;

  const lastRun = {
    schema: 'shall.v7Lifecycle.mergeTrain.run.v1',
    version: 1,
    at: iso(nowMs - 5 * 60_000),
    actorUserId: 'owner-w829',
    train: {
      status: 'blocked',
      stopReason: 'round_limit',
      baseShaBefore: baseSha,
      tipShaBefore: baseSha,
      tipShaAfter: appliedSha,
      observedTargetTipSha: appliedSha,
      rounds: 1,
      ciRuns: 2,
      mergedCandidates: [W829_FIXTURE.mergedCandidate],
      isolatedCandidates: [W829_FIXTURE.isolatedCandidate],
      lastAttemptedTrainId: W829_FIXTURE.trainId,
      planIds: [],
      evidenceDir: null,
    },
    candidates: [
      {
        candidateId: W829_FIXTURE.mergedCandidate, disposition: 'merged', reason: 'merged',
        queueStatusBefore: 'queued', queueStatusAfter: 'integrated', runId: W829_FIXTURE.mergedRun,
      },
      {
        candidateId: W829_FIXTURE.isolatedCandidate, disposition: 'isolated', isolationReason: 'checks_failed',
        stage: 'combined_checks', findingCodes: ['tests_failed'],
        queueStatusBefore: 'queued', queueStatusAfter: 'queued', runId: W829_FIXTURE.isolatedRun,
      },
    ],
    mergedCandidates: [W829_FIXTURE.mergedCandidate],
    isolatedCandidates: [W829_FIXTURE.isolatedCandidate],
    queueDigestBefore: queueDigest,
    queueDigestAfter: queueDigest,
    delivered: [{
      runId: W829_FIXTURE.mergedRun, candidateId: W829_FIXTURE.mergedCandidate,
      integratedSha: appliedSha, baseSha,
    }],
    deliveryPending: [],
    blockedRuns: [],
    idempotent: false,
    auditSeq: 1,
  };

  setSetting(db, V7_INTEGRATION_SETTINGS_KEY, {
    schema: V7_INTEGRATION_STATE_SCHEMA,
    version: V7_INTEGRATION_STATE_VERSION,
    queue: state,
    bindings: {
      [W829_FIXTURE.mergedRun]: {
        candidateId: W829_FIXTURE.mergedCandidate, repository: REPOSITORY, targetBranch: TARGET_BRANCH,
      },
      [W829_FIXTURE.isolatedRun]: {
        candidateId: W829_FIXTURE.isolatedCandidate, repository: REPOSITORY, targetBranch: TARGET_BRANCH,
      },
    },
    targetChecks: {},
    mergeTrain: lastRun,
    mergeTrainDeliveryPendingSeals: [validSeal, invalidSeal],
    mergeTrainReviewAuthorizations: [{
      authorizationId: W829_FIXTURE.reviewAuthorizationId,
      actorUserId: 'owner-w829',
      baseSha,
      queueDigest,
      policyDigest: `sha256:${'d'.repeat(64)}`,
      approvedAt,
      expiresAt,
      candidateIds: [
        W829_FIXTURE.mergedCandidate, W829_FIXTURE.isolatedCandidate, W829_FIXTURE.conflictCandidate,
      ],
    }],
    // Addition over the W826 fixture: a governed delivery-evidence
    // authorization whose fields line up with the composed review, queue
    // digest and candidate set so the read-only projection renders "valid".
    mergeTrainDeliveryEvidenceAuthorizations: [{
      authorizationId: W829_FIXTURE.deliveryEvidenceAuthorizationId,
      actorUserId: 'owner-w829',
      reviewAuthorizationId: W829_FIXTURE.reviewAuthorizationId,
      baseSha,
      queueDigest,
      policyDigest: `sha256:${'d'.repeat(64)}`,
      configDigest: `sha256:${'f'.repeat(64)}`,
      approvedAt,
      expiresAt,
      entries: [
        { candidateId: W829_FIXTURE.mergedCandidate, runId: W829_FIXTURE.mergedRun },
        { candidateId: W829_FIXTURE.isolatedCandidate, runId: W829_FIXTURE.isolatedRun },
      ],
      criteria: [
        { criterionId: 'crit_w829_a', commandId: 'cmd_w829_a' },
        { criterionId: 'crit_w829_b', commandId: 'cmd_w829_b' },
      ],
      negativeControls: [
        { id: 'neg_w829_a' }, { id: 'neg_w829_b' }, { id: 'neg_w829_c' },
      ],
    }],
    updatedAt: iso(nowMs - 1_000),
  }, nowMs);

  // Referenced runs: merged -> governed evidenceGate pass; isolated -> persisted
  // run exists but has no evidenceGate verdict (not_evaluated).
  seedLifecycleRun(db, nowMs, W829_FIXTURE.mergedRun, {
    candidateId: W829_FIXTURE.mergedCandidate, branch: W829_FIXTURE.mergedBranch,
    verdict: 'pass', status: 'delivered',
  });
  seedLifecycleRun(db, nowMs, W829_FIXTURE.isolatedRun, {
    candidateId: W829_FIXTURE.isolatedCandidate, executionBranch: W829_FIXTURE.isolatedBranch,
  });
  // NOT referenced by lastRun: its 'fail' verdict must never be counted.
  seedLifecycleRun(db, nowMs, W829_FIXTURE.unreferencedRun, {
    branch: 'feature/w829-unreferenced', verdict: 'fail',
  });

  return { queueDigest, validSeal, invalidSeal, lastRun, approvedAt, expiresAt };
}
