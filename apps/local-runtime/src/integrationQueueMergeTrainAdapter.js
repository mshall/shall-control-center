/**
 * Integration queue <-> Local Merge Train adapter (P0/P1, w802).
 *
 * The pure integration queue in packages/shall-product/src/integrationQueue.js
 * and the real-git Local Merge Train in ./localMergeTrainGit.js both exist and
 * are tested, but nothing joins them. This module is that join:
 *
 *   queue snapshot + owner admission facts
 *     -> planner candidates (planLocalMergeTrain shape; no invented evidence)
 *     -> runLocalMergeTrain (real git composition, injected CI, w781 gate)
 *     -> pure queue outcome mapping (merged / isolated / deferred / skipped)
 *     -> existing integrationQueue transitions (integrateCandidate,
 *        observeTargetBase, rejectCandidate) with a writer-lease preflight.
 *
 * Honesty / safety contract:
 *   - this module never runs `git merge`, `git cherry-pick`, `git commit` or
 *     any ref update. All real git work is done by runLocalMergeTrain and the
 *     w781 integrator it calls, which is the only path that can move a ref;
 *   - the adapter never invents review approvals, evidence, gate decisions,
 *     eligibility or merge authorization. Queue admission facts (branch,
 *     treeHash, reviewed, eligible, gateDecision, required/satisfied
 *     evidence, ...) are supplied by the owner's `admission` callback; missing
 *     facts stay missing and the planner defers the candidate. The composed
 *     commit is always re-validated by the real CI runner + w781 gate inside
 *     runLocalMergeTrain regardless of what the admission callback claimed;
 *   - the adapter never mutates queue internals. Every queue change is an
 *     exported integrationQueue transition: `integrateCandidate` (with
 *     attestation-only injected operations for a train result that was
 *     already produced by the real engine), `observeTargetBase` and
 *     `rejectCandidate`. Where the queue has no safe transition for a fact
 *     (structured isolation evidence), the fact stays in the returned outcome
 *     contract and `remainingHooks` names the owner hook;
 *   - no push / pull / fetch / remote / network / credentials / clock.
 *     `now` is always passed in explicitly.
 *
 * The queue's `integrateCandidate` transition was built for one-candidate
 * integration with real per-call git operations. After a train has already
 * composed, validated and fast-forwarded a batch of commits, this adapter
 * replays the *recorded* outcome through that same transition using
 * attestation-only operations: createWorkspace echoes the exact current
 * queue base/candidate, rebaseCandidate/mergeCandidate return the engine's
 * already-recorded composed commit SHAs (never a new git object), and the
 * `mergeGate` hook re-asserts the w781 pass binding that the engine recorded
 * for the exact composed train commit (candidateId/mergeTrainId = trainId,
 * commitSha/treeHash/baseSha/targetTipSha + bindingDigest). If those facts do
 * not match, the transition is not taken (`attestation_failed`).
 */

import {
  INTEGRATION_QUEUE_SCHEMA,
  getIntegrationQueue,
  integrateCandidate,
  rejectCandidate,
  observeTargetBase,
  integrationQueueDigest,
} from '../../../packages/shall-product/src/integrationQueue.js';
import { planLocalMergeTrain } from '../../../packages/shall-product/src/localMergeTrain.js';
import {
  LOCAL_MERGE_TRAIN_RUN_SCHEMA,
  LOCAL_MERGE_TRAIN_RUN_VERSION,
  runLocalMergeTrain,
} from './localMergeTrainGit.js';

export const INTEGRATION_QUEUE_MERGE_TRAIN_ADAPTER_SCHEMA =
  'shall.integrationQueueMergeTrain.adapter.v1';
export const INTEGRATION_QUEUE_MERGE_TRAIN_INPUT_SCHEMA =
  'shall.integrationQueueMergeTrain.input.v1';
export const INTEGRATION_QUEUE_MERGE_TRAIN_PLAN_SCHEMA =
  'shall.integrationQueueMergeTrain.plan.v1';
export const INTEGRATION_QUEUE_MERGE_TRAIN_OUTCOME_SCHEMA =
  'shall.integrationQueueMergeTrain.outcome.v1';
export const INTEGRATION_QUEUE_MERGE_TRAIN_APPLICATION_SCHEMA =
  'shall.integrationQueueMergeTrain.application.v1';
export const INTEGRATION_QUEUE_MERGE_TRAIN_VERSION = 1;

/** Facts the queue schema cannot hold; the owner lifecycle/app hook must store them. */
export const INTEGRATION_QUEUE_MERGE_TRAIN_REMAINING_HOOKS = Object.freeze([
  Object.freeze({
    id: 'owner_gate_input_for_composed_train',
    owner: 'lifecycleIntegration.js / app.js (w787 owner)',
    detail:
      'Supply gateInputFor(ctx) returning w781 evidence + reviews/ownership/merge authorization bound to the exact composed train commit ctx.commitSha/treeHash/baseSha and ctx.trainId (mergeTrainId). It must not reuse single-candidate evidence or fabricate approvals.',
  }),
  Object.freeze({
    id: 'owner_ci_runner',
    owner: 'lifecycleIntegration.js / app.js (w787 owner)',
    detail:
      'Supply a real local ciRunner(ctx) that runs the owner CI against ctx.workspacePath (the disposable composed worktree) and returns normalized pass/fail/transient plus the evidence fields gateInputFor needs.',
  }),
  Object.freeze({
    id: 'owner_policy',
    owner: 'app.js / local CI policy store',
    detail:
      'Read the owner-configured local CI merge policy (localCIGateProvider.getPolicy()/store) and pass it as `policy`; there is no implicit default policy.',
  }),
  Object.freeze({
    id: 'lifecycle_delivery_projection',
    owner: 'lifecycleIntegration.js',
    detail:
      'After a successful run, persist doc.queue = result.state, then project each merged outcome candidate onto its lifecycle run/binding: verifiedRefSha, integratedSha, targetChecks, recordIntegrationDelivered(...). The adapter does not know runIds and does not edit lifecycleIntegration.js.',
  }),
  Object.freeze({
    id: 'persist_isolation_evidence',
    owner: 'lifecycleIntegration.js / app.js audit',
    detail:
      'Queue candidates only keep the conflict diagnostic (queue conflict/validation/checks). Full isolation evidence (ciResult, ciAttempts, gateDecision, evidenceSet, attempts) and deferral reasons live in the returned outcome + evidenceDir; append a bounded summary to doc.audit or an owner evidence store. No queue schema field was added.',
  }),
  Object.freeze({
    id: 'owner_route_and_scheduling',
    owner: 'app.js route owner',
    detail:
      'Expose an owner-only route (existing v7 integration auth + writer lease) that calls runIntegrationQueueMergeTrain under the current writer lease and persists the returned state atomically; serialize train runs with the existing single scheduler/writer lease. Not added in this workstream.',
  }),
]);

export class IntegrationQueueMergeTrainAdapterError extends Error {
  constructor(code, message, details = {}) {
    super(`${code}: ${message}`);
    this.name = 'IntegrationQueueMergeTrainAdapterError';
    this.code = code;
    this.details = details;
  }
}

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isText = (value) => typeof value === 'string' && value.trim().length > 0;
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const SHA_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;
const isSha = (value) => typeof value === 'string' && SHA_RE.test(value.trim());
const normSha = (value) => (typeof value === 'string' ? value.trim().toLowerCase() : value);

function fail(code, message, details = {}) {
  throw new IntegrationQueueMergeTrainAdapterError(code, message, details);
}

function truncate(value, max = 500) {
  const text = typeof value === 'string' ? value : String(value ?? '');
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function cloneJson(value) {
  if (Array.isArray(value)) return value.map(cloneJson);
  if (isRecord(value)) {
    const out = {};
    for (const [key, item] of Object.entries(value)) out[key] = cloneJson(item);
    return out;
  }
  return value;
}

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

function clockMs(value) {
  let ms = null;
  if (typeof value === 'number' && Number.isFinite(value)) ms = value;
  else if (value instanceof Date && Number.isFinite(value.getTime())) ms = value.getTime();
  else if (typeof value === 'string' && value.trim()) ms = Date.parse(value);
  if (ms === null || !Number.isFinite(ms)) {
    fail(
      'integration_queue_merge_train/invalid_clock',
      'now must be an ISO-8601 timestamp, Date or epoch milliseconds (there is no wall-clock fallback)',
    );
  }
  return ms;
}

function assertOperation(condition, message, details = {}) {
  if (!condition) {
    fail('integration_queue_merge_train/attestation_failed', message, details);
  }
}

// ---------------------------------------------------------------------------
// Writer-lease authority preflight (same facts assertCurrentLease checks)
// ---------------------------------------------------------------------------

/**
 * Read-only preflight: the current queue writer lease must belong to
 * `writerId` + `token`, be live at the explicit `now`, and not have a claimed
 * candidate. The queue core still checks the same lease again inside every
 * integrateCandidate() transition; this preflight makes the adapter refuse
 * BEFORE the real train can move a ref.
 */
export function assertQueueWriterAuthority(queue, { writerId, token, now } = {}) {
  if (!isRecord(queue) || !isRecord(queue.writerLease)) {
    fail(
      'integration_queue_merge_train/writer_lease_missing',
      'an active queue writer lease is required before a merge train may run',
    );
  }
  const nowMs = clockMs(now);
  if (typeof writerId !== 'string' || writerId.trim().length === 0) {
    fail('integration_queue_merge_train/invalid_writer', 'writerId must be a non-empty string');
  }
  if (!Number.isSafeInteger(token) || token < 1) {
    fail('integration_queue_merge_train/invalid_token', 'token must be the positive integer ownership token of the writer lease');
  }
  const lease = queue.writerLease;
  if (lease.writerId !== writerId || lease.token !== token) {
    fail(
      'integration_queue_merge_train/writer_unauthorized',
      'the writer lease does not belong to this writerId + ownership token',
      { leaseWriterId: lease.writerId, leaseToken: lease.token, writerId, token },
    );
  }
  if (nowMs < Date.parse(lease.lastHeartbeatAt)) {
    fail(
      'integration_queue_merge_train/clock_regression',
      'now is earlier than the last writer-lease heartbeat',
      { now: new Date(nowMs).toISOString(), lastHeartbeatAt: lease.lastHeartbeatAt },
    );
  }
  if (nowMs >= Date.parse(lease.expiresAt)) {
    fail(
      'integration_queue_merge_train/lease_expired',
      'the writer lease is expired at the explicit now',
      { now: new Date(nowMs).toISOString(), expiresAt: lease.expiresAt },
    );
  }
  if (lease.candidateId !== null && lease.candidateId !== undefined) {
    fail(
      'integration_queue_merge_train/writer_has_candidate',
      `the writer lease already claims candidate "${lease.candidateId}"; finish or release it before starting a train`,
      { candidateId: lease.candidateId },
    );
  }
  return {
    writerId: lease.writerId,
    token: lease.token,
    acquiredAt: lease.acquiredAt,
    lastHeartbeatAt: lease.lastHeartbeatAt,
    expiresAt: lease.expiresAt,
  };
}

// ---------------------------------------------------------------------------
// Pure-ish input preparation: queue snapshot + owner admission -> planner input
// ---------------------------------------------------------------------------

/**
 * Accept the shapes the existing surfaces return:
 *   - a pure integration queue state (`shall.integrationQueue.state.v1`);
 *   - `createV7LifecycleIntegration(...).snapshot()` -> { queue: <state>, ... };
 *   - a lifecycle-integration-like service object with a `snapshot()` method;
 *   - a wrapper { state: <queue state> }.
 * Returns the queue state or null. Reading a service snapshot is read-only;
 * persisting the resulting state remains the lifecycle owner's hook (the
 * service exposes no setter for doc.queue).
 */
export function integrationQueueStateFromSnapshot(input) {
  if (!isRecord(input)) return null;
  if (input.schema === INTEGRATION_QUEUE_SCHEMA && isRecord(input.queues)) return input;
  if (isRecord(input.queue) && input.queue.schema === INTEGRATION_QUEUE_SCHEMA) return input.queue;
  if (isRecord(input.state) && input.state.schema === INTEGRATION_QUEUE_SCHEMA) return input.state;
  if (typeof input.snapshot === 'function') {
    let snapshot;
    try {
      snapshot = input.snapshot();
    } catch {
      return null;
    }
    if (isRecord(snapshot) && isRecord(snapshot.queue)
      && snapshot.queue.schema === INTEGRATION_QUEUE_SCHEMA) return snapshot.queue;
  }
  return null;
}

/**
 * Build planner candidate inputs from the real queue snapshot. The queue is
 * authoritative for which candidates exist, their candidateSha, changedFiles,
 * canonical resourceKeys, author and status. The owner's `admission` callback
 * (or a map keyed by candidateId) is the only source of admission facts:
 *
 *   { branch, treeHash, reviewed, eligible, gateDecision,
 *     requiredEvidence, satisfiedEvidence, blockingFindings,
 *     priority, dependencies, risk, estimatedCiDurationMs,
 *     conflictProbability, historicalFailureRate, ownerId, taskId,
 *     ownership, ownershipKey, worktree, resourceKeys? }
 *
 * Nothing is defaulted to "reviewed/eligible/gate passed". Missing admission
 * => deferred with `admission_missing`; a supplied fact is passed through
 * unchanged and the planner itself defers not_reviewed/not_eligible/
 * gate_not_passed/required_evidence_missing. `resourceKeys` is the union of
 * the queue's canonical keys and any extra keys supplied by admission.
 *
 * The callback may be sync or async. It is only called for `queued`
 * candidates with no shared-resource holder conflict.
 */
export async function prepareIntegrationQueueMergeTrainInput({
  queueState,
  repository,
  targetBranch,
  admission,
  landedCandidateIds,
} = {}) {
  const queueStateInput = integrationQueueStateFromSnapshot(queueState) ?? queueState;
  let queue;
  try {
    queue = getIntegrationQueue(queueStateInput, { repository, targetBranch });
  } catch (error) {
    fail(
      'integration_queue_merge_train/invalid_queue_state',
      `queueState is not a valid integration queue state for this target: ${error?.message ?? error}`,
      { causeCode: error?.code ?? null },
    );
  }
  if (!queue) {
    fail(
      'integration_queue_merge_train/queue_not_found',
      'no integration queue exists for this repository + targetBranch',
      { repository, targetBranch },
    );
  }

  let admit;
  if (typeof admission === 'function') {
    admit = admission;
  } else if (isRecord(admission)) {
    admit = async ({ candidate }) => (
      Object.prototype.hasOwnProperty.call(admission, candidate.id) ? admission[candidate.id] : null
    );
  } else {
    fail(
      'integration_queue_merge_train/invalid_admission',
      'admission must be a function ({candidate, queue, repository, targetBranch}) -> facts | null, or a map keyed by candidateId',
    );
  }

  const candidates = [];
  const deferred = [];
  const skipped = [];

  for (const candidateId of queue.candidateOrder) {
    const candidate = queue.candidates[candidateId];
    if (!isRecord(candidate)) {
      fail(
        'integration_queue_merge_train/corrupt_queue',
        `queue state has no candidate record for order entry "${candidateId}"`,
      );
    }
    if (candidate.status !== 'queued') {
      skipped.push({
        candidateId,
        queueStatus: candidate.status,
        reasons: [{
          code: `queue_status_${candidate.status}`,
          message: `queue candidate status is "${candidate.status}" and is not an input to the train`,
        }],
      });
      continue;
    }

    const heldReasons = [];
    for (const resourceKey of [...(candidate.resourceKeys ?? [])].sort(cmp)) {
      const holder = queue.resourceHolders[resourceKey];
      if (holder && holder.candidateId !== candidate.id) {
        heldReasons.push({
          code: 'resource_held',
          message: `shared resource "${resourceKey}" is held by candidate "${holder.candidateId}"`,
          details: { resourceKey, holderCandidateId: holder.candidateId },
        });
      }
    }
    if (heldReasons.length > 0) {
      deferred.push({ candidateId, reasons: heldReasons });
      continue;
    }

    let facts;
    try {
      facts = await admit({
        candidate,
        queue,
        repository: queue.target.repository,
        targetBranch: queue.target.targetBranch,
      });
    } catch (error) {
      deferred.push({
        candidateId,
        reasons: [{
          code: 'admission_error',
          message: truncate(error instanceof Error ? error.message : String(error), 500),
        }],
      });
      continue;
    }
    if (facts === undefined || facts === null) {
      deferred.push({
        candidateId,
        reasons: [{
          code: 'admission_missing',
          message: 'no owner admission facts were supplied for this queued candidate',
        }],
      });
      continue;
    }
    if (!isRecord(facts)) {
      deferred.push({
        candidateId,
        reasons: [{
          code: 'admission_invalid',
          message: 'owner admission facts must be an object or null',
        }],
      });
      continue;
    }
    if (facts.candidateId !== undefined && facts.candidateId !== candidate.id) {
      deferred.push({
        candidateId,
        reasons: [{
          code: 'admission_candidate_id_mismatch',
          message: `admission facts are for candidate "${String(facts.candidateId)}", not "${candidate.id}"`,
        }],
      });
      continue;
    }
    if (facts.candidateSha !== undefined && normSha(facts.candidateSha) !== candidate.candidateSha) {
      deferred.push({
        candidateId,
        reasons: [{
          code: 'admission_candidate_sha_mismatch',
          message: 'admission candidateSha does not equal the queue candidateSha',
          details: { queue: candidate.candidateSha, admission: facts.candidateSha },
        }],
      });
      continue;
    }

    const admittedResourceKeys = Array.isArray(facts.resourceKeys)
      ? facts.resourceKeys.filter((key) => typeof key === 'string')
      : [];
    const resourceKeys = [...new Set([...(candidate.resourceKeys ?? []), ...admittedResourceKeys])].sort(cmp);

    const planCandidate = cloneJson({
      candidateId: candidate.id,
      branch: facts.branch,
      commitSha: candidate.candidateSha,
      treeHash: facts.treeHash,
      priority: facts.priority,
      dependencies: facts.dependencies,
      risk: facts.risk,
      estimatedCiDurationMs: facts.estimatedCiDurationMs,
      requiredEvidence: facts.requiredEvidence,
      satisfiedEvidence: facts.satisfiedEvidence,
      reviewed: facts.reviewed,
      eligible: facts.eligible,
      gateDecision: facts.gateDecision,
      blockingFindings: facts.blockingFindings,
      conflictProbability: facts.conflictProbability,
      historicalFailureRate: facts.historicalFailureRate,
      ownershipKey: facts.ownershipKey,
      ownership: facts.ownership,
      worktree: facts.worktree,
      ownerId: facts.ownerId ?? candidate.author?.id,
      taskId: facts.taskId ?? candidate.id,
      resourceKeys,
      changedFiles: candidate.changedFiles,
    });
    candidates.push(planCandidate);
  }

  const landed = new Set();
  for (const candidateId of queue.candidateOrder) {
    const candidate = queue.candidates[candidateId];
    if (candidate && candidate.status === 'integrated') landed.add(candidateId);
  }
  if (landedCandidateIds !== undefined) {
    if (!Array.isArray(landedCandidateIds)) {
      fail('integration_queue_merge_train/invalid_input', 'landedCandidateIds must be an array of strings');
    }
    for (const id of landedCandidateIds) {
      if (typeof id !== 'string' || !id.trim()) {
        fail('integration_queue_merge_train/invalid_input', 'landedCandidateIds must be an array of non-empty strings');
      }
      landed.add(id.trim());
    }
  }

  return deepFreeze({
    schema: INTEGRATION_QUEUE_MERGE_TRAIN_INPUT_SCHEMA,
    version: INTEGRATION_QUEUE_MERGE_TRAIN_VERSION,
    repository: queue.target.repository,
    targetBranch: queue.target.targetBranch,
    queueKey: queue.key,
    queueCandidateOrder: [...queue.candidateOrder],
    queueDigestBefore: integrationQueueDigest(queueStateInput),
    queueBaseSha: queue.baseSha,
    candidates,
    deferred,
    skipped,
    landedCandidateIds: [...landed].sort(cmp),
  });
}

// Compatibility alias: clearer name for callers who say "build".
export const buildIntegrationQueueMergeTrainInput = prepareIntegrationQueueMergeTrainInput;

/**
 * Pure planning preview: no git, no mutation, no state change. Uses
 * planLocalMergeTrain on the prepared admission candidates and the explicit
 * `targetTipSha` (or the queue-observed base when omitted). `runLocalMergeTrain`
 * still re-plans on the live git tip inside a real run.
 */
export async function planIntegrationQueueMergeTrain({
  targetTipSha,
  config,
  queueDepth,
  resourceAvailability,
  historicalFailureRates,
  conflictProbability,
  ...prepareOptions
} = {}) {
  const prepared = await prepareIntegrationQueueMergeTrainInput(prepareOptions);
  const tip = targetTipSha ?? prepared.queueBaseSha;
  if (!isSha(tip)) {
    fail(
      'integration_queue_merge_train/missing_target_tip',
      'a 40/64-char targetTipSha (or a queue base) is required to plan a merge train',
    );
  }
  const plan = planLocalMergeTrain({
    targetBranch: prepared.targetBranch,
    targetTipSha: tip,
    candidates: prepared.candidates,
    config: config ?? {},
    ...(queueDepth !== undefined ? { queueDepth } : {}),
    ...(resourceAvailability !== undefined ? { resourceAvailability } : {}),
    ...(historicalFailureRates !== undefined ? { historicalFailureRates } : {}),
    ...(conflictProbability !== undefined ? { conflictProbability } : {}),
    landedCandidateIds: prepared.landedCandidateIds,
  });
  return {
    schema: INTEGRATION_QUEUE_MERGE_TRAIN_PLAN_SCHEMA,
    version: INTEGRATION_QUEUE_MERGE_TRAIN_VERSION,
    prepared,
    plan,
  };
}

// ---------------------------------------------------------------------------
// Train result validation + pure mapping to the queue outcome contract
// ---------------------------------------------------------------------------

function validateTrainRunResult(prepared, result) {
  if (
    !isRecord(result)
    || result.schema !== LOCAL_MERGE_TRAIN_RUN_SCHEMA
    || result.version !== LOCAL_MERGE_TRAIN_RUN_VERSION
  ) {
    fail(
      'integration_queue_merge_train/invalid_train_result',
      'result must be a shall.localMergeTrain.run.v1 object returned by runLocalMergeTrain',
    );
  }
  if (result.targetBranch !== prepared.targetBranch) {
    fail(
      'integration_queue_merge_train/invalid_train_result',
      `result.targetBranch "${String(result.targetBranch)}" does not equal the queue targetBranch "${prepared.targetBranch}"`,
    );
  }
  if (!isSha(result.baseShaBefore) || !isSha(result.tipShaBefore) || !isSha(result.tipShaAfter)) {
    fail(
      'integration_queue_merge_train/invalid_train_result',
      'result baseShaBefore/tipShaBefore/tipShaAfter must be full git SHAs',
    );
  }
  if (normSha(result.tipShaBefore) !== normSha(result.baseShaBefore)) {
    fail(
      'integration_queue_merge_train/invalid_train_result',
      'result.tipShaBefore must equal result.baseShaBefore (the live tip read when the train started)',
    );
  }
  for (const field of ['attempts', 'merged', 'isolated', 'deferred', 'invalid']) {
    if (!Array.isArray(result[field])) {
      fail('integration_queue_merge_train/invalid_train_result', `result.${field} must be an array`);
    }
  }

  const admitted = new Map(prepared.candidates.map((candidate) => [candidate.candidateId, candidate]));
  const attemptsByRound = new Map();
  const seenMergedIds = new Set();
  const seenIsolatedIds = new Set();

  for (const attempt of result.attempts) {
    if (!isRecord(attempt) || !Number.isInteger(attempt.round) || attempt.round < 1
      || !isText(attempt.trainId) || !Array.isArray(attempt.entryCandidateIds)) {
      fail('integration_queue_merge_train/invalid_train_result', 'every attempt needs round, trainId and entryCandidateIds');
    }
    if (attemptsByRound.has(attempt.round)) {
      fail('integration_queue_merge_train/invalid_train_result', `duplicate attempt round ${attempt.round}`);
    }
    attemptsByRound.set(attempt.round, attempt);
    for (const id of attempt.entryCandidateIds) {
      if (!admitted.has(id)) {
        fail(
          'integration_queue_merge_train/invalid_train_result',
          `attempt round ${attempt.round} names "${id}", which was not an admitted queue candidate`,
        );
      }
    }
    if (attempt.outcome !== 'merged') continue;

    const gate = attempt.gateDecision;
    const binding = isRecord(gate) ? gate.binding : null;
    const gateIsRecord = isRecord(gate);
    const bindingOk = isRecord(binding)
      && binding.candidateId === attempt.trainId
      && binding.mergeTrainId === attempt.trainId
      && normSha(binding.commitSha) === normSha(attempt.commitSha)
      && normSha(binding.treeHash) === normSha(attempt.treeHash)
      && normSha(binding.baseSha) === normSha(attempt.baseSha)
      && normSha(binding.targetTipSha) === normSha(attempt.baseSha)
      && binding.branch === prepared.targetBranch;
    if (
      !gateIsRecord || gate.decision !== 'pass' || gate.allowed !== true || !bindingOk
      || typeof gate.bindingDigest !== 'string' || gate.bindingDigest.length === 0
      || gate.bindingDigest !== attempt.gateBindingDigest
    ) {
      fail(
        'integration_queue_merge_train/invalid_train_result',
        `merged attempt round ${attempt.round} has no exact w781 gate pass binding for its composed commit`,
        { trainId: attempt.trainId },
      );
    }
    if (!Array.isArray(attempt.appliedEntries)
      || attempt.appliedEntries.length !== attempt.entryCandidateIds.length) {
      fail(
        'integration_queue_merge_train/invalid_train_result',
        `merged attempt round ${attempt.round} must carry one applied entry per entryCandidateId`,
      );
    }
    const appliedIds = attempt.appliedEntries.map((entry) => entry.candidateId);
    if (JSON.stringify(appliedIds) !== JSON.stringify(attempt.entryCandidateIds)) {
      fail(
        'integration_queue_merge_train/invalid_train_result',
        `merged attempt round ${attempt.round} appliedEntries order does not equal entryCandidateIds`,
      );
    }
    let parentSha = attempt.baseSha;
    for (const [index, entry] of attempt.appliedEntries.entries()) {
      const admittedCandidate = admitted.get(entry.candidateId);
      if (!isRecord(entry) || entry.candidateId !== attempt.entryCandidateIds[index]
        || normSha(entry.parentSha) !== normSha(parentSha)
        || normSha(entry.sourceCommitSha) !== normSha(admittedCandidate.commitSha)
        || normSha(entry.sourceTreeHash) !== normSha(admittedCandidate.treeHash)
        || !isSha(entry.appliedCommitSha) || !isSha(entry.appliedTreeHash)) {
        fail(
          'integration_queue_merge_train/invalid_train_result',
          `merged attempt round ${attempt.round} has an inconsistent applied commit chain at entry ${index}`,
        );
      }
      parentSha = entry.appliedCommitSha;
    }
    const lastEntry = attempt.appliedEntries[attempt.appliedEntries.length - 1];
    if (!lastEntry || normSha(lastEntry.appliedCommitSha) !== normSha(attempt.commitSha)
      || normSha(lastEntry.appliedTreeHash) !== normSha(attempt.treeHash)) {
      fail(
        'integration_queue_merge_train/invalid_train_result',
        `merged attempt round ${attempt.round} applied chain does not end at the composed commit/tree`,
      );
    }
    for (const entry of attempt.appliedEntries) {
      if (seenMergedIds.has(entry.candidateId)) {
        fail(
          'integration_queue_merge_train/invalid_train_result',
          `candidate "${entry.candidateId}" appears in more than one merged applied entry`,
        );
      }
      seenMergedIds.add(entry.candidateId);
    }
  }

  for (const record of result.merged) {
    if (!isRecord(record)) {
      fail('integration_queue_merge_train/invalid_train_result', 'every merged record must be an object');
    }
    const attempt = attemptsByRound.get(record.round);
    if (!attempt || attempt.outcome !== 'merged' || attempt.trainId !== record.trainId) {
      fail(
        'integration_queue_merge_train/invalid_train_result',
        `merged record for "${record.candidateId}" does not match a merged attempt`,
      );
    }
    const entry = attempt.appliedEntries.find((item) => item.candidateId === record.candidateId);
    if (!entry) {
      fail(
        'integration_queue_merge_train/invalid_train_result',
        `merged record for "${record.candidateId}" has no applied entry in attempt round ${record.round}`,
      );
    }
    const consistent =
      record.trainId === attempt.trainId
      && record.round === attempt.round
      && normSha(record.baseSha) === normSha(attempt.baseSha)
      && normSha(record.sourceCommitSha) === normSha(entry.sourceCommitSha)
      && normSha(record.sourceTreeHash) === normSha(entry.sourceTreeHash)
      && normSha(record.appliedCommitSha) === normSha(entry.appliedCommitSha)
      && normSha(record.appliedTreeHash) === normSha(entry.appliedTreeHash)
      && normSha(record.mergedSha) === normSha(attempt.mergedSha)
      && normSha(record.mergedTreeHash) === normSha(attempt.mergedTreeHash)
      && (record.updatedVia ?? null) === (attempt.updatedVia ?? null);
    if (!consistent) {
      fail(
        'integration_queue_merge_train/invalid_train_result',
        `merged record for "${record.candidateId}" does not equal the applied entry / attempt evidence`,
      );
    }
  }

  const isolatedRounds = new Set();
  for (const record of result.isolated) {
    if (!isRecord(record) || !isText(record.candidateId)) {
      fail('integration_queue_merge_train/invalid_train_result', 'every isolated record must name a candidate');
    }
    const attempt = attemptsByRound.get(record.round);
    if (
      !attempt || attempt.outcome !== 'failed' || attempt.entryCandidateIds.length !== 1
      || attempt.entryCandidateIds[0] !== record.candidateId
    ) {
      fail(
        'integration_queue_merge_train/invalid_train_result',
        `isolated record for "${record.candidateId}" does not match a single-candidate failed attempt`,
      );
    }
    const expectedReason = attempt.failureKind ?? attempt.stage ?? 'failed';
    if (
      record.trainId !== attempt.trainId || record.reason !== expectedReason
      || (record.stage ?? null) !== (attempt.stage ?? null)
      || normSha(record.baseSha) !== normSha(attempt.baseSha)
      || (record.commitSha == null ? null : normSha(record.commitSha)) !== (attempt.commitSha == null ? null : normSha(attempt.commitSha))
      || (record.treeHash == null ? null : normSha(record.treeHash)) !== (attempt.treeHash == null ? null : normSha(attempt.treeHash))
      || !isRecord(record.attempt)
    ) {
      fail(
        'integration_queue_merge_train/invalid_train_result',
        `isolated record for "${record.candidateId}" does not equal its failed attempt evidence`,
      );
    }
    if (seenMergedIds.has(record.candidateId) || seenIsolatedIds.has(record.candidateId)) {
      fail(
        'integration_queue_merge_train/invalid_train_result',
        `candidate "${record.candidateId}" was classified more than once`,
      );
    }
    seenIsolatedIds.add(record.candidateId);
    isolatedRounds.add(record.round);
  }

  for (const attempt of result.attempts) {
    if (attempt.outcome === 'failed' && attempt.entryCandidateIds.length === 1 && !isolatedRounds.has(attempt.round)) {
      fail(
        'integration_queue_merge_train/invalid_train_result',
        `failed single-candidate attempt round ${attempt.round} has no isolated record`,
      );
    }
  }

  const mergedIds = result.merged.map((record) => record?.candidateId);
  if (JSON.stringify(mergedIds) !== JSON.stringify(result.mergedCandidates)) {
    fail(
      'integration_queue_merge_train/invalid_train_result',
      'result.mergedCandidates must equal result.merged[].candidateId (in order)',
    );
  }
  const isolatedIds = result.isolated.map((record) => record?.candidateId);
  if (JSON.stringify(isolatedIds) !== JSON.stringify(result.isolatedCandidates)) {
    fail(
      'integration_queue_merge_train/invalid_train_result',
      'result.isolatedCandidates must equal result.isolated[].candidateId (in order)',
    );
  }
  for (const record of result.merged) {
    if (!admitted.has(record.candidateId)) {
      fail(
        'integration_queue_merge_train/invalid_train_result',
        `merged record names "${record.candidateId}", which was not an admitted queue candidate`,
      );
    }
  }
  for (const record of result.isolated) {
    if (!admitted.has(record.candidateId)) {
      fail(
        'integration_queue_merge_train/invalid_train_result',
        `isolated record names "${record.candidateId}", which was not an admitted queue candidate`,
      );
    }
  }
}

function isolateQueueTransition(reason) {
  switch (reason) {
    case 'conflict':
      return { queueStatusAfter: 'conflict', queueTransition: 'conflict_compose' };
    case 'ci_failed':
    case 'transient_exhausted':
      return { queueStatusAfter: 'conflict', queueTransition: 'conflict_checks' };
    case 'gate_rejected':
    case 'gate_input_invalid':
    case 'gate_evaluation_error':
      return { queueStatusAfter: 'conflict', queueTransition: 'conflict_gate' };
    case 'candidate_mismatch':
      return { queueStatusAfter: 'rejected', queueTransition: 'reject' };
    default:
      // Unknown / blocked-like isolation: leave the candidate queued and hand
      // it to the owner with the full evidence; never auto-merge or guess.
      return { queueStatusAfter: 'queued', queueTransition: 'none' };
  }
}

/**
 * Pure mapping: validated train result -> queue outcome contract.
 *
 * Per candidate disposition:
 *   merged    -> queueStatusAfter 'integrated' (applied via integrateCandidate)
 *   isolated  -> 'conflict' for conflict/CI/gate isolation, 'rejected' for
 *                candidate_mismatch, 'queued' (no mutation, owner review) for
 *                reasons the queue has no safe transition for
 *   deferred  -> 'queued' with the planner reasons
 *   invalid   -> 'queued' with the planner invalid code
 *   skipped   -> unchanged (candidate was not queued before the train)
 *   blocked   -> 'queued' with train_blocked reason
 *   incomplete-> 'queued' (round stop before a disposition)
 */
export function mapLocalMergeTrainResultToQueueOutcome({ prepared, result } = {}) {
  if (
    !isRecord(prepared) || prepared.schema !== INTEGRATION_QUEUE_MERGE_TRAIN_INPUT_SCHEMA
    || prepared.version !== INTEGRATION_QUEUE_MERGE_TRAIN_VERSION
    || !Array.isArray(prepared.candidates) || !Array.isArray(prepared.deferred)
    || !Array.isArray(prepared.skipped) || !Array.isArray(prepared.queueCandidateOrder)
  ) {
    fail(
      'integration_queue_merge_train/invalid_input',
      'prepared must be the object returned by prepareIntegrationQueueMergeTrainInput',
    );
  }
  validateTrainRunResult(prepared, result);

  const admitted = new Map(prepared.candidates.map((candidate) => [candidate.candidateId, candidate]));
  const attemptsByRound = new Map(result.attempts.map((attempt) => [attempt.round, attempt]));
  const mapped = new Map();

  for (const skipped of prepared.skipped) {
    mapped.set(skipped.candidateId, {
      candidateId: skipped.candidateId,
      disposition: 'skipped',
      queueStatusBefore: skipped.queueStatus,
      queueStatusAfter: skipped.queueStatus,
      reasons: cloneJson(skipped.reasons),
    });
  }
  for (const deferred of prepared.deferred) {
    mapped.set(deferred.candidateId, {
      candidateId: deferred.candidateId,
      disposition: 'deferred',
      queueStatusBefore: 'queued',
      queueStatusAfter: 'queued',
      reasons: cloneJson(deferred.reasons),
    });
  }

  for (const record of result.merged) {
    const attempt = attemptsByRound.get(record.round);
    const index = attempt.appliedEntries.findIndex((entry) => entry.candidateId === record.candidateId);
    const entry = attempt.appliedEntries[index];
    mapped.set(record.candidateId, {
      candidateId: record.candidateId,
      disposition: 'merged',
      queueStatusBefore: 'queued',
      queueStatusAfter: 'integrated',
      queueTransition: 'integrate',
      trainId: record.trainId,
      round: record.round,
      baseSha: record.baseSha,
      expectedBaseSha: entry.parentSha,
      appliedOrder: index + 1,
      sourceCommitSha: record.sourceCommitSha,
      sourceTreeHash: record.sourceTreeHash,
      appliedCommitSha: record.appliedCommitSha,
      appliedTreeHash: record.appliedTreeHash,
      mergedSha: record.mergedSha,
      mergedTreeHash: record.mergedTreeHash,
      updatedVia: record.updatedVia ?? null,
      gateBindingDigest: attempt.gateBindingDigest,
    });
  }

  for (const record of result.isolated) {
    const transition = isolateQueueTransition(record.reason);
    mapped.set(record.candidateId, {
      candidateId: record.candidateId,
      disposition: 'isolated',
      queueStatusBefore: 'queued',
      queueStatusAfter: transition.queueStatusAfter,
      queueTransition: transition.queueTransition,
      isolationReason: record.reason,
      stage: record.stage ?? null,
      trainId: record.trainId,
      round: record.round,
      baseSha: record.baseSha,
      commitSha: record.commitSha ?? null,
      treeHash: record.treeHash ?? null,
      detail: record.detail ?? null,
      conflict: cloneJson(record.conflict ?? null),
      ciAttempts: cloneJson(record.ciAttempts ?? []),
      ciResult: cloneJson(record.ciResult ?? null),
      gateDecision: cloneJson(record.gateDecision ?? null),
      findingCodes: cloneJson(record.findingCodes ?? []),
      evidenceSet: cloneJson(record.evidenceSet ?? null),
      attempt: cloneJson(record.attempt),
      ...(transition.queueTransition === 'reject'
        ? {
          rejectReason: truncate(
            `merge-train:${record.trainId}:${record.reason}: ${record.detail ?? 'isolated at precheck'}`,
            500,
          ),
        }
        : {}),
    });
  }

  for (const entry of result.invalid) {
    if (!isRecord(entry)) continue;
    const candidateId = typeof entry.candidateId === 'string' ? entry.candidateId : null;
    if (!candidateId || !admitted.has(candidateId)) continue;
    mapped.set(candidateId, {
      candidateId,
      disposition: 'invalid',
      queueStatusBefore: 'queued',
      queueStatusAfter: 'queued',
      reasons: [{
        code: typeof entry.code === 'string' ? entry.code : 'local_merge_train/invalid_candidate',
        message: typeof entry.message === 'string' ? entry.message : 'candidate is invalid for the planner',
      }],
    });
  }

  for (const deferred of result.deferred) {
    if (!isRecord(deferred) || !admitted.has(deferred.candidateId)) {
      fail(
        'integration_queue_merge_train/invalid_train_result',
        'result.deferred names a candidate that was not an admitted queue candidate',
      );
    }
    if (mapped.has(deferred.candidateId)) {
      fail(
        'integration_queue_merge_train/invalid_train_result',
        `candidate "${deferred.candidateId}" is both deferred and otherwise classified by the train result`,
      );
    }
    mapped.set(deferred.candidateId, {
      candidateId: deferred.candidateId,
      disposition: 'deferred',
      queueStatusBefore: 'queued',
      queueStatusAfter: 'queued',
      reasons: cloneJson(deferred.reasons ?? []),
    });
  }

  // Every admitted candidate that the planner never classified was in a train
  // attempt that did not reach a terminal per-candidate disposition (blocked
  // target worktree, stale-target replan interrupted by round limit, a
  // multi-candidate failure cut short by the round limit, ...). Do not invent
  // an integration: leave it queued and say so.
  for (const candidateId of admitted.keys()) {
    if (mapped.has(candidateId)) continue;
    const attempt = [...result.attempts].reverse().find(
      (item) => Array.isArray(item.entryCandidateIds) && item.entryCandidateIds.includes(candidateId),
    );
    let disposition = 'incomplete';
    let code = 'train_incomplete';
    let message = 'the train run ended before this candidate reached a terminal disposition';
    if (result.status === 'blocked' && attempt && attempt.outcome === 'blocked') {
      disposition = 'blocked';
      code = 'train_blocked';
      message = `the train run was blocked: ${String(result.stopReason ?? attempt.blockedReason ?? 'blocked')}`;
    } else if (attempt && attempt.outcome === 'stale_target') {
      disposition = 'stale_target_pending';
      code = 'stale_target_pending';
      message = 'the target moved before this candidate was validated; the run ended before a fresh train completed';
    }
    mapped.set(candidateId, {
      candidateId,
      disposition,
      queueStatusBefore: 'queued',
      queueStatusAfter: 'queued',
      reasons: [{ code, message }],
    });
  }

  const candidates = prepared.queueCandidateOrder.map((candidateId) => {
    const entry = mapped.get(candidateId);
    if (!entry) {
      fail(
        'integration_queue_merge_train/invalid_train_result',
        `no outcome could be mapped for queued candidate "${candidateId}"`,
      );
    }
    return entry;
  });

  const outcome = {
    schema: INTEGRATION_QUEUE_MERGE_TRAIN_OUTCOME_SCHEMA,
    version: INTEGRATION_QUEUE_MERGE_TRAIN_VERSION,
    repository: prepared.repository,
    targetBranch: prepared.targetBranch,
    queueKey: prepared.queueKey,
    queueDigestBefore: prepared.queueDigestBefore,
    queueBaseShaBefore: prepared.queueBaseSha,
    train: {
      status: result.status,
      stopReason: result.stopReason ?? null,
      targetBranch: result.targetBranch,
      repoId: result.repoId ?? null,
      baseShaBefore: result.baseShaBefore,
      tipShaBefore: result.tipShaBefore,
      tipShaAfter: result.tipShaAfter,
      rounds: result.rounds,
      ciRuns: result.ciRuns,
      mergedCandidates: [...result.mergedCandidates],
      isolatedCandidates: [...result.isolatedCandidates],
      landedCandidateIds: [...result.landedCandidateIds],
      deferred: cloneJson(result.deferred),
      invalid: cloneJson(result.invalid),
      planIds: [...result.planIds],
      lastAttemptedTrainId: result.lastAttemptedTrainId ?? null,
      evidenceDir: result.evidenceDir ?? null,
      attempts: cloneJson(result.attempts),
    },
    candidates,
    mergedCandidates: [...result.mergedCandidates],
    isolatedCandidates: [...result.isolatedCandidates],
    remainingHooks: cloneJson(INTEGRATION_QUEUE_MERGE_TRAIN_REMAINING_HOOKS),
  };
  return deepFreeze(outcome);
}

// ---------------------------------------------------------------------------
// Attestation-only queue operations (no git writes, no fresh validation)
// ---------------------------------------------------------------------------

function isolationEvidenceSummary(mapping) {
  const ci = isRecord(mapping.ciResult) ? mapping.ciResult : null;
  return {
    code: 'merge-train/isolation',
    trainId: mapping.trainId,
    round: mapping.round,
    reason: mapping.isolationReason,
    stage: mapping.stage,
    detail: typeof mapping.detail === 'string' ? mapping.detail.slice(0, 500) : null,
    ciAttempts: Array.isArray(mapping.ciAttempts)
      ? mapping.ciAttempts.slice(0, 20).map((attempt) => ({
        attempt: attempt.attempt,
        status: attempt.status,
        detail: typeof attempt.detail === 'string' ? attempt.detail.slice(0, 200) : null,
      }))
      : [],
    ciResult: ci
      ? {
        status: typeof ci.status === 'string' ? ci.status : null,
        detail: typeof ci.detail === 'string' ? ci.detail.slice(0, 500) : null,
        logDigest: typeof ci.logDigest === 'string' ? ci.logDigest : null,
      }
      : null,
    findingCodes: Array.isArray(mapping.findingCodes) ? mapping.findingCodes.slice(0, 50) : [],
  };
}

function mergedTrainOperations(mapping, attempt) {
  const ciAttempts = Array.isArray(attempt.ciAttempts) ? attempt.ciAttempts.length : 0;
  return {
    createWorkspace(input) {
      assertOperation(
        input.candidateId === mapping.candidateId,
        'createWorkspace candidateId does not match the merged outcome candidate',
        { expected: mapping.candidateId, received: input.candidateId },
      );
      return {
        workspaceId: `merge-train:${mapping.trainId}:${mapping.candidateId}`,
        disposable: true,
        baseSha: input.baseSha,
        candidateSha: input.candidateSha,
      };
    },
    rebaseCandidate(input) {
      assertOperation(
        normSha(input.ontoBaseSha) === normSha(mapping.expectedBaseSha),
        'rebaseCandidate ontoBaseSha is not the applied entry parent recorded by the train',
        { expected: mapping.expectedBaseSha, received: input.ontoBaseSha },
      );
      return { ok: true, candidateSha: mapping.appliedCommitSha, baseSha: input.ontoBaseSha };
    },
    mergeCandidate(input) {
      assertOperation(
        normSha(input.baseSha) === normSha(mapping.expectedBaseSha),
        'mergeCandidate baseSha is not the applied entry parent recorded by the train',
        { expected: mapping.expectedBaseSha, received: input.baseSha },
      );
      return { ok: true, integratedSha: mapping.appliedCommitSha, baseSha: input.baseSha };
    },
    runCombinedChecks(input) {
      assertOperation(
        normSha(input.integratedSha) === normSha(mapping.appliedCommitSha),
        'runCombinedChecks does not target the composed commit recorded by the train',
        { expected: mapping.appliedCommitSha, received: input.integratedSha },
      );
      return {
        candidateSha: input.candidateSha,
        baseSha: input.baseSha,
        integratedSha: input.integratedSha,
        passed: true,
        checks: [
          {
            name: 'merge-train:ci',
            passed: true,
            message: `merge train ${mapping.trainId} round ${mapping.round}: CI passed for composed train commit ${mapping.mergedSha} (${ciAttempts} attempt(s))`,
          },
          {
            name: 'merge-train:local-ci-gate',
            passed: true,
            message: `merge train ${mapping.trainId}: w781 Local CI gate passed for composed commit ${attempt.commitSha} (binding ${mapping.gateBindingDigest})`,
          },
        ],
      };
    },
    disposeWorkspace() {
      return { disposed: true };
    },
  };
}

function mergedTrainGate(mapping, attempt) {
  return function mergeTrainGateAttestation(input) {
    const gate = attempt.gateDecision;
    const binding = isRecord(gate) && isRecord(gate.binding) ? gate.binding : null;
    const matches = gate && gate.decision === 'pass' && gate.allowed === true && binding
      && binding.candidateId === attempt.trainId
      && binding.mergeTrainId === attempt.trainId
      && normSha(binding.commitSha) === normSha(attempt.commitSha)
      && normSha(binding.treeHash) === normSha(attempt.treeHash)
      && normSha(binding.baseSha) === normSha(attempt.baseSha)
      && normSha(binding.targetTipSha) === normSha(attempt.baseSha)
      && gate.bindingDigest === attempt.gateBindingDigest
      && typeof gate.bindingDigest === 'string' && gate.bindingDigest.length > 0
      && normSha(input.integratedSha) === normSha(mapping.appliedCommitSha);
    if (!matches) {
      return {
        allowed: false,
        code: 'merge-train/gate-attestation-mismatch',
        findings: [{
          code: 'merge-train/gate-attestation-mismatch',
          message: 'the composed-train w781 gate pass does not attest this applied commit/base/tree/train id',
        }],
      };
    }
    return {
      allowed: true,
      code: 'merge-train/w781-gate-pass',
      bindingDigest: gate.bindingDigest,
    };
  };
}

function conflictTrainOperations(mapping) {
  const detail = isRecord(mapping.conflict) && typeof mapping.conflict.detail === 'string'
    ? mapping.conflict.detail : (typeof mapping.detail === 'string' ? mapping.detail : null);
  const files = isRecord(mapping.conflict) && Array.isArray(mapping.conflict.files)
    ? mapping.conflict.files.filter((file) => typeof file === 'string') : [];
  const message = truncate(
    `merge train ${mapping.trainId} round ${mapping.round}: candidate composition conflict${detail ? ` — ${detail}` : ''}`,
    500,
  );
  const conflicts = files.length > 0
    ? files.map((path) => ({ path, kind: 'conflict', message }))
    : [{ path: null, kind: 'conflict', message }];
  const conflictResult = () => ({ ok: false, conflicts: cloneJson(conflicts) });
  return {
    createWorkspace(input) {
      return {
        workspaceId: `merge-train:${mapping.trainId}:${mapping.candidateId}`,
        disposable: true,
        baseSha: input.baseSha,
        candidateSha: input.candidateSha,
      };
    },
    rebaseCandidate() {
      return conflictResult();
    },
    mergeCandidate() {
      return conflictResult();
    },
    runCombinedChecks() {
      throw new IntegrationQueueMergeTrainAdapterError(
        'integration_queue_merge_train/attestation_failed',
        'a composition-conflict isolation must never reach combined checks',
      );
    },
    disposeWorkspace() {
      return { disposed: true };
    },
  };
}

function postComposeIsolationOperations(mapping) {
  const composedCommitSha = mapping.commitSha;
  const expectedBaseSha = mapping.baseSha;
  assertOperation(
    isSha(composedCommitSha),
    'a compose/gate isolation requires a real composed commit SHA',
    { candidateId: mapping.candidateId, reason: mapping.isolationReason },
  );
  const checksTransition = mapping.queueTransition === 'conflict_checks';
  const checkMessage = truncate(
    `${mapping.isolationReason}: ${mapping.detail ?? 'merge train CI isolation'} (merge train ${mapping.trainId} round ${mapping.round})`,
    500,
  );
  return {
    createWorkspace(input) {
      return {
        workspaceId: `merge-train:${mapping.trainId}:${mapping.candidateId}`,
        disposable: true,
        baseSha: input.baseSha,
        candidateSha: input.candidateSha,
      };
    },
    rebaseCandidate(input) {
      assertOperation(
        normSha(input.ontoBaseSha) === normSha(expectedBaseSha),
        'rebaseCandidate ontoBaseSha does not equal the failed train attempt base',
        { expected: expectedBaseSha, received: input.ontoBaseSha },
      );
      return { ok: true, candidateSha: composedCommitSha, baseSha: input.ontoBaseSha };
    },
    mergeCandidate(input) {
      assertOperation(
        normSha(input.baseSha) === normSha(expectedBaseSha),
        'mergeCandidate baseSha does not equal the failed train attempt base',
        { expected: expectedBaseSha, received: input.baseSha },
      );
      return { ok: true, integratedSha: composedCommitSha, baseSha: input.baseSha };
    },
    runCombinedChecks(input) {
      assertOperation(
        normSha(input.integratedSha) === normSha(composedCommitSha),
        'runCombinedChecks does not target the failed train attempt composed commit',
        { expected: composedCommitSha, received: input.integratedSha },
      );
      if (checksTransition) {
        return {
          candidateSha: input.candidateSha,
          baseSha: input.baseSha,
          integratedSha: input.integratedSha,
          passed: false,
          checks: [{ name: 'merge-train:ci', passed: false, message: checkMessage }],
          diagnostics: [isolationEvidenceSummary(mapping)],
        };
      }
      return {
        candidateSha: input.candidateSha,
        baseSha: input.baseSha,
        integratedSha: input.integratedSha,
        passed: true,
        checks: [{
          name: 'merge-train:ci',
          passed: true,
          message: `merge train ${mapping.trainId} round ${mapping.round}: CI passed for the composed candidate; the w781 gate rejected it`,
        }],
      };
    },
    disposeWorkspace() {
      return { disposed: true };
    },
  };
}

function isolatedTrainGate(mapping) {
  return function mergeTrainGateAttestation() {
    if (mapping.isolationReason === 'gate_rejected' && isRecord(mapping.gateDecision)) {
      const decision = mapping.gateDecision;
      const findings = Array.isArray(decision.findings)
        ? decision.findings.slice(0, 100).map((finding) => ({
          code: isRecord(finding) && typeof finding.code === 'string'
            ? finding.code : 'local_ci_merge_gate/rejected',
          ...(isRecord(finding) && typeof finding.message === 'string'
            ? { message: finding.message.slice(0, 500) } : {}),
        }))
        : [];
      return {
        allowed: false,
        code: typeof decision.code === 'string' ? decision.code : 'local_ci_merge_gate/rejected',
        bindingDigest: typeof decision.bindingDigest === 'string' ? decision.bindingDigest : null,
        findings,
      };
    }
    let code;
    if (mapping.isolationReason === 'gate_input_invalid') code = 'merge-train/gate_input_invalid';
    else if (mapping.isolationReason === 'gate_evaluation_error') code = 'merge-train/gate_evaluation_error';
    else code = 'merge-train/gate-isolation';
    return {
      allowed: false,
      code,
      bindingDigest: null,
      findings: [{
        code,
        message: truncate(mapping.detail ?? mapping.isolationReason ?? 'gate isolation', 500),
      }],
    };
  };
}

// ---------------------------------------------------------------------------
// Applying a mapped outcome through existing integrationQueue transitions
// ---------------------------------------------------------------------------

function isOutcomeFullyApplied(state, outcome) {
  let queue;
  try {
    queue = getIntegrationQueue(state, {
      repository: outcome.repository,
      targetBranch: outcome.targetBranch,
    });
  } catch {
    return false;
  }
  if (!queue) return false;
  if (normSha(queue.baseSha) !== normSha(outcome.train.tipShaAfter)) return false;
  for (const candidate of outcome.candidates) {
    if (candidate.disposition === 'skipped') continue;
    const actual = queue.candidates[candidate.candidateId];
    if (!actual) return false;
    if (candidate.disposition === 'merged') {
      if (actual.status !== 'integrated'
        || normSha(actual.integrated?.integratedSha) !== normSha(candidate.appliedCommitSha)) return false;
    } else if (candidate.queueStatusAfter === 'conflict') {
      if (actual.status !== 'conflict') return false;
    } else if (candidate.queueStatusAfter === 'rejected') {
      if (actual.status !== 'rejected') return false;
    } else if (candidate.disposition !== 'skipped') {
      if (actual.status !== 'queued') return false;
    }
  }
  return true;
}

function observeQueueBase(state, baseSha, source, now, repository, targetBranch, baseTransitions) {
  let result;
  try {
    result = observeTargetBase(state, { repository, targetBranch, baseSha, now, source });
  } catch (error) {
    fail(
      'integration_queue_merge_train/base_alignment_failed',
      `could not align the queue base to the train's observed base: ${error?.message ?? error}`,
      { baseSha, source, causeCode: error?.code ?? null },
    );
  }
  if (result.changed) {
    baseTransitions.push({ from: result.previousBaseSha, to: baseSha, source, requeued: result.requeued });
  }
  const aligned = getIntegrationQueue(result.state, { repository, targetBranch });
  if (!aligned || normSha(aligned.baseSha) !== normSha(baseSha)) {
    fail(
      'integration_queue_merge_train/base_alignment_failed',
      'observeTargetBase did not leave the queue base at the requested train base',
      { baseSha, source },
    );
  }
  return result.state;
}

/**
 * Apply a pure outcome through existing queue transitions.
 *
 * Order of operations is the train's real chronological order (round asc, and
 * appliedEntries order inside a merged round), so isolated candidates are
 * blocked against the same base the train attempted them on. Before each
 * event the queue base is aligned with the base the engine actually observed
 * (`observeTargetBase`), which handles target movement/replan. After all
 * events the queue base is aligned with result.tipShaAfter.
 *
 * Replay safe: the caller's state is never mutated (all transitions return
 * new frozen states). If the input digest does not equal the outcome's
 * `queueDigestBefore`, the call only succeeds when the outcome is already
 * fully applied (idempotent no-op); otherwise it fails with
 * `queue_state_mismatch`. A failed call leaves the caller's state untouched
 * because no partially-applied state is returned or persisted.
 */
export function applyIntegrationQueueMergeTrainOutcome({
  queueState,
  writerId,
  token,
  now,
  outcome,
} = {}) {
  if (!isRecord(outcome) || outcome.schema !== INTEGRATION_QUEUE_MERGE_TRAIN_OUTCOME_SCHEMA
    || outcome.version !== INTEGRATION_QUEUE_MERGE_TRAIN_VERSION) {
    fail(
      'integration_queue_merge_train/invalid_input',
      'outcome must be the object returned by mapLocalMergeTrainResultToQueueOutcome',
    );
  }
  const repository = outcome.repository;
  const targetBranch = outcome.targetBranch;
  const stateInput = integrationQueueStateFromSnapshot(queueState) ?? queueState;
  const beforeDigest = integrationQueueDigest(stateInput);
  let queue = getIntegrationQueue(stateInput, { repository, targetBranch });
  if (!queue) {
    fail('integration_queue_merge_train/queue_not_found', 'no integration queue exists for the outcome target');
  }

  if (beforeDigest !== outcome.queueDigestBefore) {
    if (isOutcomeFullyApplied(stateInput, outcome)) {
      return {
        schema: INTEGRATION_QUEUE_MERGE_TRAIN_APPLICATION_SCHEMA,
        version: INTEGRATION_QUEUE_MERGE_TRAIN_VERSION,
        idempotent: true,
        applied: [],
        alreadyApplied: outcome.candidates
          .filter((candidate) => candidate.disposition === 'merged' || candidate.disposition === 'isolated')
          .map((candidate) => ({ candidateId: candidate.candidateId, disposition: candidate.disposition })),
        baseTransitions: [],
        queueDigestBefore: beforeDigest,
        queueDigestAfter: beforeDigest,
        baseShaBefore: queue.baseSha,
        baseShaAfter: queue.baseSha,
        state: stateInput,
        remainingHooks: cloneJson(INTEGRATION_QUEUE_MERGE_TRAIN_REMAINING_HOOKS),
      };
    }
    fail(
      'integration_queue_merge_train/queue_state_mismatch',
      'queueState is neither the state this outcome was mapped from nor its fully-applied result',
      { expectedDigestBefore: outcome.queueDigestBefore, currentDigest: beforeDigest },
    );
  }

  assertQueueWriterAuthority(queue, { writerId, token, now });

  let state = stateInput;
  const baseTransitions = [];
  const applied = [];
  const alreadyApplied = [];
  const attemptsByRound = new Map(outcome.train.attempts.map((attempt) => [attempt.round, attempt]));

  const events = outcome.candidates
    .filter((candidate) => candidate.disposition === 'merged'
      || (candidate.disposition === 'isolated' && candidate.queueTransition !== 'none'))
    .sort((a, b) => (a.round - b.round)
      || ((a.appliedOrder ?? 0) - (b.appliedOrder ?? 0))
      || cmp(a.candidateId, b.candidateId));

  for (const event of events) {
    let currentQueue = getIntegrationQueue(state, { repository, targetBranch });
    const currentCandidate = currentQueue.candidates[event.candidateId];
    if (!currentCandidate) {
      fail(
        'integration_queue_merge_train/queue_state_mismatch',
        `the queue no longer has candidate "${event.candidateId}"`,
      );
    }

    if (event.disposition === 'merged') {
      if (currentCandidate.status === 'integrated'
        && normSha(currentCandidate.integrated?.integratedSha) === normSha(event.appliedCommitSha)) {
        alreadyApplied.push({ candidateId: event.candidateId, action: 'integrated' });
        continue;
      }
      if (currentCandidate.status !== 'queued') {
        fail(
          'integration_queue_merge_train/unexpected_candidate_status',
          `candidate "${event.candidateId}" is ${currentCandidate.status}, expected queued before train integration`,
          { candidateId: event.candidateId, status: currentCandidate.status },
        );
      }
      if (normSha(currentQueue.baseSha) !== normSha(event.expectedBaseSha)) {
        state = observeQueueBase(
          state, event.expectedBaseSha,
          `merge-train:${event.trainId}:round-${event.round}:expected-base`,
          now, repository, targetBranch, baseTransitions,
        );
        currentQueue = getIntegrationQueue(state, { repository, targetBranch });
      }
      assertQueueWriterAuthority(currentQueue, { writerId, token, now });

      const attempt = attemptsByRound.get(event.round);
      const transition = integrateCandidate({
        state,
        repository,
        targetBranch,
        writerId,
        token,
        candidateId: event.candidateId,
        now,
        requiredChecks: [],
        operations: mergedTrainOperations(event, attempt),
        mergeGate: mergedTrainGate(event, attempt),
      });
      if (!transition.outcome || transition.outcome.status !== 'integrated'
        || normSha(transition.outcome.integratedSha) !== normSha(event.appliedCommitSha)) {
        fail(
          'integration_queue_merge_train/queue_transition_failed',
          `integrateCandidate did not record the train's applied commit for "${event.candidateId}"`,
          { candidateId: event.candidateId, outcome: transition.outcome ?? null },
        );
      }
      const after = getIntegrationQueue(transition.state, { repository, targetBranch });
      if (normSha(after.baseSha) !== normSha(event.appliedCommitSha)) {
        fail(
          'integration_queue_merge_train/queue_transition_failed',
          'queue base did not advance to the train applied commit after integration',
          { candidateId: event.candidateId, expected: event.appliedCommitSha, actual: after.baseSha },
        );
      }
      state = transition.state;
      applied.push({
        candidateId: event.candidateId,
        action: 'integrated',
        transition: 'integrateCandidate',
        trainId: event.trainId,
        round: event.round,
        integratedSha: event.appliedCommitSha,
        gateBindingDigest: event.gateBindingDigest,
      });
      continue;
    }

    // ---- isolated candidate -------------------------------------------------
    if (event.queueStatusAfter === 'conflict') {
      if (currentCandidate.status === 'conflict') {
        alreadyApplied.push({ candidateId: event.candidateId, action: 'conflict' });
        continue;
      }
      if (currentCandidate.status !== 'queued') {
        fail(
          'integration_queue_merge_train/unexpected_candidate_status',
          `candidate "${event.candidateId}" is ${currentCandidate.status}, expected queued before isolating it`,
          { candidateId: event.candidateId, status: currentCandidate.status },
        );
      }
      if (normSha(currentQueue.baseSha) !== normSha(event.baseSha)) {
        state = observeQueueBase(
          state, event.baseSha,
          `merge-train:${event.trainId}:round-${event.round}:failed-base`,
          now, repository, targetBranch, baseTransitions,
        );
        currentQueue = getIntegrationQueue(state, { repository, targetBranch });
      }
      assertQueueWriterAuthority(currentQueue, { writerId, token, now });

      const transition = integrateCandidate({
        state,
        repository,
        targetBranch,
        writerId,
        token,
        candidateId: event.candidateId,
        now,
        requiredChecks: [],
        operations: event.queueTransition === 'conflict_compose'
          ? conflictTrainOperations(event)
          : postComposeIsolationOperations(event),
        ...(event.queueTransition === 'conflict_gate'
          ? { mergeGate: isolatedTrainGate(event) } : {}),
      });
      const kind = transition.outcome?.kind ?? null;
      const expectedKinds = event.queueTransition === 'conflict_compose'
        ? ['rebase_conflict', 'merge_conflict']
        : event.queueTransition === 'conflict_checks'
          ? ['combined_check_failed']
          : ['local_ci_merge_gate_rejected'];
      if (transition.outcome?.status !== 'blocked' || !expectedKinds.includes(kind)) {
        fail(
          'integration_queue_merge_train/queue_transition_failed',
          `integrateCandidate did not isolate "${event.candidateId}" as ${event.queueTransition}`,
          { candidateId: event.candidateId, kind, outcome: transition.outcome ?? null },
        );
      }
      const after = getIntegrationQueue(transition.state, { repository, targetBranch });
      if (after.baseSha !== currentQueue.baseSha) {
        fail(
          'integration_queue_merge_train/queue_transition_failed',
          'an isolated candidate must not advance the queue base',
          { candidateId: event.candidateId },
        );
      }
      state = transition.state;
      applied.push({
        candidateId: event.candidateId,
        action: event.queueTransition,
        transition: 'integrateCandidate',
        trainId: event.trainId,
        round: event.round,
        isolationReason: event.isolationReason,
        queueConflictKind: kind,
      });
      continue;
    }

    if (event.queueStatusAfter === 'rejected') {
      if (currentCandidate.status === 'rejected') {
        alreadyApplied.push({ candidateId: event.candidateId, action: 'rejected' });
        continue;
      }
      if (currentCandidate.status !== 'queued') {
        fail(
          'integration_queue_merge_train/unexpected_candidate_status',
          `candidate "${event.candidateId}" is ${currentCandidate.status}, expected queued before rejection`,
          { candidateId: event.candidateId, status: currentCandidate.status },
        );
      }
      const transition = rejectCandidate(state, {
        repository,
        targetBranch,
        candidateId: event.candidateId,
        now,
        reason: event.rejectReason,
      });
      state = transition.state;
      applied.push({
        candidateId: event.candidateId,
        action: 'rejected',
        transition: 'rejectCandidate',
        trainId: event.trainId,
        round: event.round,
        isolationReason: event.isolationReason,
      });
      continue;
    }
  }

  // Align with the real tip the engine observed at the end (covers external
  // movement and stale-target replans that did not end in a merge).
  let finalQueue = getIntegrationQueue(state, { repository, targetBranch });
  if (normSha(finalQueue.baseSha) !== normSha(outcome.train.tipShaAfter)) {
    state = observeQueueBase(
      state, outcome.train.tipShaAfter, 'merge-train:final-tip',
      now, repository, targetBranch, baseTransitions,
    );
    finalQueue = getIntegrationQueue(state, { repository, targetBranch });
  }

  // The queue must now say exactly what the outcome contract promised.
  const mismatches = [];
  for (const candidate of outcome.candidates) {
    if (candidate.disposition === 'skipped') continue;
    const actual = finalQueue.candidates[candidate.candidateId];
    if (!actual) {
      mismatches.push({ candidateId: candidate.candidateId, reason: 'candidate_missing' });
      continue;
    }
    if (candidate.queueStatusAfter === 'integrated') {
      if (actual.status !== 'integrated'
        || normSha(actual.integrated?.integratedSha) !== normSha(candidate.appliedCommitSha)) {
        mismatches.push({ candidateId: candidate.candidateId, expected: 'integrated', actual: actual.status });
      }
    } else if (candidate.queueStatusAfter === 'conflict') {
      if (actual.status !== 'conflict') {
        mismatches.push({ candidateId: candidate.candidateId, expected: 'conflict', actual: actual.status });
      }
    } else if (candidate.queueStatusAfter === 'rejected') {
      if (actual.status !== 'rejected') {
        mismatches.push({ candidateId: candidate.candidateId, expected: 'rejected', actual: actual.status });
      }
    } else if (candidate.queueStatusAfter === 'queued' && actual.status !== 'queued') {
      mismatches.push({ candidateId: candidate.candidateId, expected: 'queued', actual: actual.status });
    }
  }
  if (mismatches.length > 0) {
    fail(
      'integration_queue_merge_train/post_apply_mismatch',
      'queue state after applying the outcome does not match the outcome contract',
      { mismatches },
    );
  }

  return {
    schema: INTEGRATION_QUEUE_MERGE_TRAIN_APPLICATION_SCHEMA,
    version: INTEGRATION_QUEUE_MERGE_TRAIN_VERSION,
    idempotent: false,
    applied,
    alreadyApplied,
    baseTransitions,
    queueDigestBefore: beforeDigest,
    queueDigestAfter: integrationQueueDigest(state),
    baseShaBefore: queue.baseSha,
    baseShaAfter: finalQueue.baseSha,
    state,
    remainingHooks: cloneJson(INTEGRATION_QUEUE_MERGE_TRAIN_REMAINING_HOOKS),
  };
}

// ---------------------------------------------------------------------------
// High-level run: prepare -> real train -> map -> apply
// ---------------------------------------------------------------------------

/**
 * Run the Local Merge Train for the currently queued candidates of one
 * integration queue and apply the mapped outcome to the queue state.
 *
 * Required: queueState, repository, targetBranch, admission, repoRoot, policy,
 * ciRunner, gateInputFor, now, writerId, token.
 *
 * The current writer lease is checked BEFORE runLocalMergeTrain is called, so
 * an unauthorized/stale writer cannot move the target ref and then discover
 * the queue refuses the transition. `now` is the one explicit clock used for
 * the w781 gate and every queue transition; the lease must be live at it.
 *
 * Returns { schema, version, prepared, result, outcome, application, state }.
 * `state` is the new integration queue state (application.state); the caller
 * persists it atomically (and must add the lifecycle/audit hooks listed in
 * outcome.remainingHooks). If any step throws, the caller's queueState is
 * still exactly as supplied.
 */
export async function runIntegrationQueueMergeTrain(options = {}) {
  if (!isRecord(options)) {
    fail('integration_queue_merge_train/invalid_input', 'options must be an object');
  }
  const {
    queueState,
    repository,
    targetBranch,
    admission,
    repoRoot,
    policy,
    ciRunner,
    gateInputFor,
    now,
    writerId,
    token,
    config,
    gitBinary,
    commitDate,
    beforeRefUpdate,
    evidenceDir,
    maxRounds,
    keepWorktrees,
    queueDepth,
    resourceAvailability,
    historicalFailureRates,
    conflictProbability,
    landedCandidateIds,
    repoId,
  } = options;

  // Normalise once: a lifecycle snapshot / service is read exactly one time so
  // preparation and application see the same queue state.
  const queueStateInput = integrationQueueStateFromSnapshot(queueState) ?? queueState;
  const prepared = await prepareIntegrationQueueMergeTrainInput({
    queueState: queueStateInput,
    repository,
    targetBranch,
    admission,
    landedCandidateIds,
  });

  const queue = getIntegrationQueue(queueStateInput, {
    repository: prepared.repository,
    targetBranch: prepared.targetBranch,
  });
  assertQueueWriterAuthority(queue, { writerId, token, now });

  const result = await runLocalMergeTrain({
    repoRoot,
    targetBranch: prepared.targetBranch,
    candidates: prepared.candidates,
    config,
    ciRunner,
    policy,
    gateInputFor,
    now,
    ...(gitBinary !== undefined ? { gitBinary } : {}),
    ...(commitDate !== undefined ? { commitDate } : {}),
    ...(beforeRefUpdate !== undefined ? { beforeRefUpdate } : {}),
    ...(evidenceDir !== undefined ? { evidenceDir } : {}),
    ...(maxRounds !== undefined ? { maxRounds } : {}),
    ...(keepWorktrees !== undefined ? { keepWorktrees } : {}),
    ...(queueDepth !== undefined ? { queueDepth } : {}),
    ...(resourceAvailability !== undefined ? { resourceAvailability } : {}),
    ...(historicalFailureRates !== undefined ? { historicalFailureRates } : {}),
    ...(conflictProbability !== undefined ? { conflictProbability } : {}),
    ...(repoId !== undefined ? { repoId } : {}),
    landedCandidateIds: prepared.landedCandidateIds,
  });

  const outcome = mapLocalMergeTrainResultToQueueOutcome({ prepared, result });
  const application = applyIntegrationQueueMergeTrainOutcome({
    queueState: queueStateInput,
    writerId,
    token,
    now,
    outcome,
  });

  return {
    schema: INTEGRATION_QUEUE_MERGE_TRAIN_ADAPTER_SCHEMA,
    version: INTEGRATION_QUEUE_MERGE_TRAIN_VERSION,
    prepared,
    result,
    outcome,
    application,
    state: application.state,
  };
}
