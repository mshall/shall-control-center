// V7.1 P1-07 (SW-333) — read-only lifecycle -> adaptive scorecard outcome adapter.
//
// This module maps *persisted* lifecycle run documents
// (`shall.v7Lifecycle.run.v1`) plus optional persisted integration state and
// caller-supplied cost receipts into inputs for the pure adaptive-routing
// scorecard core (defineAcceptance / recordAttempt / completeAttempt ->
// buildScorecard / evaluateRoutingExperiment).
//
// Honest boundaries:
//   - Read-only and pure: no wall clock, randomness, filesystem, database,
//     network, timer or provider call. Timestamps only come from persisted
//     documents / caller input. It never mutates the lifecycle doc, integration
//     state or cost receipts and never writes lifecycle state.
//   - Provider/model are taken only from the persisted implementation outcome
//     receipt (`provider` / `model`). A missing value stays null and the attempt
//     is reported as unrecordable; nothing is inferred from the task, role or
//     a label.
//   - Cost is taken only from explicit caller-supplied cost receipts. No
//     receipt (or an invalid/ambiguous receipt) maps to costBasis `unpriced`
//     with costMinor null: unknown cost is never zero. No currency conversion,
//     price table or estimation happens here.
//   - Verification is an independent reviewer's accept/reject only. The
//     reviewer identity must be present and distinct from every implementing
//     role/identity. Reviewer evidence for the reviewed attempt must be
//     present and non-stale. Missing/self reviewer, missing or stale evidence
//     never completes the attempt: it stays pending (`outcome: null`).
//   - `userAcceptance` is always `unknown`: lifecycle documents record no user
//     acceptance decision. It is never inferred from a delivery or review.
//   - Review findings are the only confirmed adverse signal in a lifecycle
//     document. A rejected attempt maps that round's non-stale finding ids to
//     the scorecard `regressions` field (or the receipt's findingsCount when
//     ids are absent). An accepted attempt has regressions [].
//   - Delivery (integration) verification is reported separately in
//     `delivery`. It is never substituted for independent acceptance.
//   - Task type, difficulty bucket, sensitivity and policy arm are not in a
//     lifecycle doc; the caller must label them via `labels`. Missing labels
//     leave the task unrecordable, never guessed.
//   - Dispatch attempts are reconstructed only from current-plan
//     `task_dispatch_intent` events. Old-plan attempts are ignored (reported in
//     `ignored`); a truncated event log can therefore leave real receipts
//     unmapped rather than fabricating a dispatch time.

import {
  COST_BASES,
  SCORECARD_LEDGER_SCHEMA,
  createScorecardLedger,
  defineAcceptance,
  recordAttempt,
  completeAttempt,
  buildScorecard,
  scorecardTimeMs,
} from '../../../packages/shall-product/src/adaptiveRoutingScorecards.js';

export const SCORECARD_OUTCOME_ADAPTER_SCHEMA = 'shall.scorecardOutcomeAdapter.v1';
export const SCORECARD_OUTCOME_ADAPTER_VERSION = 1;
export const SCORECARD_OUTCOME_LIFECYCLE_SCHEMA = 'shall.v7Lifecycle.run.v1';
export const SCORECARD_OUTCOME_LIFECYCLE_VERSION = 1;
export const SCORECARD_OUTCOME_INTEGRATION_STATE_SCHEMA = 'shall.v7Lifecycle.integration.state.v1';
export const SCORECARD_OUTCOME_QUEUE_SCHEMA = 'shall.integrationQueue.state.v1';
export const SCORECARD_OUTCOME_ATTEMPT_STATES = Object.freeze(['verified', 'rejected', 'pending', 'failed', 'unrecordable']);

export class LifecycleScorecardAdapterError extends Error {
  constructor(code, message, details = null) {
    super(message);
    this.name = 'LifecycleScorecardAdapterError';
    this.code = code;
    this.details = details;
  }
}

function fail(code, message, details = null) {
  throw new LifecycleScorecardAdapterError(code, message, details);
}

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const nonEmptyString = (value) => typeof value === 'string' && value.trim().length > 0;

function deepFreeze(value) {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return value;
  Object.freeze(value);
  if (Array.isArray(value)) {
    for (const entry of value) deepFreeze(entry);
  } else {
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
}

function stableJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`;
}

function pushUnique(list, value) {
  if (value && !list.includes(value)) list.push(value);
}

function assertInputObject(input, allowedKeys) {
  if (!isRecord(input)) {
    fail('scorecardOutcome/invalid-input', 'adapter input must be an object');
  }
  const allowed = new Set(allowedKeys);
  for (const key of Object.keys(input)) {
    if (!allowed.has(key)) {
      fail('scorecardOutcome/invalid-input', `unknown adapter input field "${key}"`);
    }
  }
}

function validateLifecycleDoc(doc) {
  if (!isRecord(doc)) fail('scorecardOutcome/invalid-lifecycle-doc', 'lifecycleDoc must be a persisted lifecycle run object');
  if (doc.schema !== SCORECARD_OUTCOME_LIFECYCLE_SCHEMA || doc.version !== SCORECARD_OUTCOME_LIFECYCLE_VERSION) {
    fail('scorecardOutcome/invalid-lifecycle-doc', 'lifecycleDoc must be a shall.v7Lifecycle.run.v1 version 1 document');
  }
  if (!nonEmptyString(doc.runId)) fail('scorecardOutcome/invalid-lifecycle-doc', 'lifecycleDoc.runId is required');
  if (!Number.isInteger(doc.planRevision) || doc.planRevision < 1) {
    fail('scorecardOutcome/invalid-lifecycle-doc', 'lifecycleDoc.planRevision must be a positive integer');
  }
  for (const field of ['tasks', 'events', 'receipts']) {
    if (!Array.isArray(doc[field])) fail('scorecardOutcome/invalid-lifecycle-doc', `lifecycleDoc.${field} must be an array`);
  }
  if (!doc.tasks.every((task) => isRecord(task) && nonEmptyString(task.id))) {
    fail('scorecardOutcome/invalid-lifecycle-doc', 'every lifecycle task must be an object with a non-empty id');
  }
  if (!doc.events.every(isRecord)) {
    fail('scorecardOutcome/invalid-lifecycle-doc', 'every lifecycle event must be an object');
  }
  if (!doc.receipts.every(isRecord)) {
    fail('scorecardOutcome/invalid-lifecycle-doc', 'every lifecycle receipt must be an object');
  }
  if (doc.evidence !== undefined && !Array.isArray(doc.evidence)) {
    fail('scorecardOutcome/invalid-lifecycle-doc', 'lifecycleDoc.evidence must be an array when present');
  }
  if (doc.findings !== undefined && !Array.isArray(doc.findings)) {
    fail('scorecardOutcome/invalid-lifecycle-doc', 'lifecycleDoc.findings must be an array when present');
  }
  return doc;
}

const LABEL_FIELDS = Object.freeze(['taskType', 'difficultyBucket', 'sensitivity', 'policyArm']);

// Blockers that describe missing/uncertain scorecard outcome evidence but do
// not prevent the dispatched attempt itself from being recorded (the core can
// hold a recordAttempt with outcome null as explicit pending data).
const COMPLETION_ONLY_BLOCKERS = new Set([
  'worker_outcome_failed', 'worker_outcome_missing', 'review_outcome_missing', 'reviewer_missing',
  'self_review_forbidden', 'review_evidence_missing', 'review_evidence_stale', 'review_evidence_incomplete',
  'review_evidence_unsatisfied', 'review_findings_present', 'review_outcome_invalid', 'review_outcome_not_accepted',
  'review_not_completed', 'review_completed_at_missing', 'review_acceptance_not_final',
]);

function validateLabels(labels) {
  if (labels === undefined || labels === null) return null;
  if (!isRecord(labels)) fail('scorecardOutcome/invalid-labels', 'labels must be an object');
  const allowed = new Set([...LABEL_FIELDS, 'byTaskId']);
  for (const key of Object.keys(labels)) {
    if (!allowed.has(key)) fail('scorecardOutcome/invalid-labels', `unknown labels field "${key}"`);
  }
  if (labels.byTaskId !== undefined && labels.byTaskId !== null) {
    if (!isRecord(labels.byTaskId)) fail('scorecardOutcome/invalid-labels', 'labels.byTaskId must be an object keyed by lifecycle task id');
    for (const [taskId, override] of Object.entries(labels.byTaskId)) {
      if (!isRecord(override)) fail('scorecardOutcome/invalid-labels', `labels.byTaskId["${taskId}"] must be an object`);
      for (const key of Object.keys(override)) {
        if (!LABEL_FIELDS.includes(key)) {
          fail('scorecardOutcome/invalid-labels', `unknown labels field "${key}" for task "${taskId}"`);
        }
      }
    }
  }
  return labels;
}

function effectiveLabels(labels, taskId) {
  const merged = {};
  if (isRecord(labels)) {
    for (const field of LABEL_FIELDS) if (labels[field] !== undefined) merged[field] = labels[field];
    const override = isRecord(labels.byTaskId) && isRecord(labels.byTaskId[taskId]) ? labels.byTaskId[taskId] : null;
    if (override) for (const field of LABEL_FIELDS) if (override[field] !== undefined) merged[field] = override[field];
  }
  return merged;
}

function validateIntegrationState(state) {
  if (state === undefined || state === null) return null;
  if (!isRecord(state)) fail('scorecardOutcome/invalid-integration-state', 'integrationState must be an object');
  if (state.schema !== undefined && state.schema !== SCORECARD_OUTCOME_INTEGRATION_STATE_SCHEMA) {
    fail('scorecardOutcome/invalid-integration-state', 'integrationState must be a shall.v7Lifecycle.integration.state.v1 document/status view');
  }
  return state;
}

function normalizeCostReceipts(costReceipts) {
  if (costReceipts === undefined || costReceipts === null) return [];
  let list;
  if (Array.isArray(costReceipts)) {
    list = costReceipts.map((receipt, index) => ({ index, receipt }));
  } else if (isRecord(costReceipts)) {
    list = Object.keys(costReceipts).sort().map((key, index) => {
      const receipt = costReceipts[key];
      if (isRecord(receipt) && receipt.attemptId === undefined) {
        return { index, receipt: { ...receipt, attemptId: key } };
      }
      return { index, receipt };
    });
  } else {
    fail('scorecardOutcome/invalid-cost-receipts', 'costReceipts must be an array or an object keyed by attemptId');
  }
  for (const entry of list) {
    if (!isRecord(entry.receipt)) fail('scorecardOutcome/invalid-cost-receipts', `cost receipt ${entry.index} must be an object`);
  }
  return list;
}

function planDefinedAt(doc) {
  let chosen = null;
  for (let index = 0; index < doc.events.length; index += 1) {
    const event = doc.events[index];
    if (!isRecord(event)) continue;
    if (event.type !== 'run_planned' && event.type !== 'plan_edited') continue;
    if (event.planRevision !== doc.planRevision) continue;
    if (!nonEmptyString(event.at)) continue;
    chosen = { at: event.at, index };
  }
  if (chosen) return chosen.at;
  if (doc.planRevision === 1 && nonEmptyString(doc.createdAt)) return doc.createdAt;
  return null;
}

function labelProblemsFor(labelsForTask) {
  const blockers = [];
  if (!nonEmptyString(labelsForTask.taskType)) blockers.push('label_task_type_missing');
  if (!nonEmptyString(labelsForTask.difficultyBucket)) blockers.push('label_difficulty_bucket_missing');
  if (!nonEmptyString(labelsForTask.sensitivity)) blockers.push('label_sensitivity_missing');
  else if (labelsForTask.sensitivity !== 'synthetic' && labelsForTask.sensitivity !== 'public') blockers.push('label_sensitivity_not_allowed');
  if (!nonEmptyString(labelsForTask.policyArm)) blockers.push('label_policy_arm_missing');
  return blockers;
}

function normalizeCriteriaForAcceptance(task) {
  if (!Array.isArray(task.acceptanceCriteria) || task.acceptanceCriteria.length === 0) return null;
  const criteria = [];
  const seen = new Set();
  for (const criterion of task.acceptanceCriteria) {
    if (!isRecord(criterion) || !nonEmptyString(criterion.id) || !nonEmptyString(criterion.statement)) return null;
    if (seen.has(criterion.id)) return null;
    seen.add(criterion.id);
    criteria.push({ id: criterion.id, description: criterion.statement, required: true });
  }
  return criteria;
}

/**
 * Resolve the configuration-level reviewer independence check. `review` is the
 * lifecycle doc's declared reviewer {role, identity}. The persisted review
 * receipt carries `reviewerIdentity`/`reviewerRole`; both must agree.
 */
function reviewerConfigIssue(review, tasks) {
  if (!isRecord(review)) return null;
  const identity = nonEmptyString(review.identity) ? review.identity : null;
  const role = nonEmptyString(review.role) ? review.role : null;
  for (const task of tasks) {
    if ((identity && (task.identity === identity || task.role === identity))
      || (role && (task.role === role || task.identity === role))) {
      return 'self_review_forbidden';
    }
  }
  return null;
}

function isReviewerIndependent(reviewer, reviewerRole, declaredReview, tasks) {
  if (nonEmptyString(declaredReview?.identity) && declaredReview.identity !== reviewer) return false;
  if (nonEmptyString(declaredReview?.role) && reviewerRole && declaredReview.role !== reviewerRole) return false;
  const identities = new Set();
  const roles = new Set();
  for (const task of tasks) {
    if (nonEmptyString(task.identity)) identities.add(task.identity);
    if (nonEmptyString(task.role)) roles.add(task.role);
  }
  if (identities.has(reviewer) || roles.has(reviewer)) return false;
  if (nonEmptyString(declaredReview?.identity) && (identities.has(declaredReview.identity) || roles.has(declaredReview.identity))) return false;
  if (nonEmptyString(declaredReview?.role) && (roles.has(declaredReview.role) || identities.has(declaredReview.role))) return false;
  if (nonEmptyString(reviewerRole) && (roles.has(reviewerRole) || identities.has(reviewerRole))) return false;
  return true;
}

function findingsForTask(findings, task, reviewAttempt) {
  const criteriaIds = new Set((Array.isArray(task.acceptanceCriteria) ? task.acceptanceCriteria : [])
    .map((criterion) => (isRecord(criterion) ? criterion.id : null)).filter(Boolean));
  return (Array.isArray(findings) ? findings : []).filter((finding) => {
    if (!isRecord(finding) || finding.stale === true) return false;
    if (finding.attempt !== reviewAttempt) return false;
    if (finding.taskId === task.id) return true;
    return (finding.taskId === undefined || finding.taskId === null) && criteriaIds.has(finding.criterionId);
  });
}

function reviewEvidenceFor({ evidence, task, reviewAttempt }) {
  const all = (Array.isArray(evidence) ? evidence : []).filter((entry) => isRecord(entry)
    && entry.source === 'review' && entry.phase === 'review'
    && entry.taskId === task.id && entry.attempt === reviewAttempt);
  return {
    fresh: all.filter((entry) => entry.stale !== true),
    stale: all.filter((entry) => entry.stale === true),
  };
}

function latencyBetween(dispatchedAt, outcomeAt) {
  try {
    const start = scorecardTimeMs(dispatchedAt, 'dispatchedAt');
    const end = scorecardTimeMs(outcomeAt, 'outcomeAt');
    return Number.isFinite(start) && Number.isFinite(end) && end >= start ? end - start : null;
  } catch {
    return null;
  }
}

function findReviewRounds(receipts) {
  const byAttempt = new Map();
  receipts.forEach((receipt, index) => {
    if (!isRecord(receipt) || receipt.kind !== 'prompt_outcome' || receipt.phase !== 'review') return;
    if (!Number.isInteger(receipt.attempt) || receipt.attempt < 1) return;
    if (!byAttempt.has(receipt.attempt)) byAttempt.set(receipt.attempt, { receipt, firstIndex: index });
  });
  return [...byAttempt.values()].sort((a, b) => a.firstIndex - b.firstIndex || a.receipt.attempt - b.receipt.attempt);
}

function reviewFacts(receipt, reviewAttempt, reviewer, reviewerRole, evidenceCount) {
  return {
    attempt: reviewAttempt,
    verdict: receipt.verdict === 'pass' || receipt.verdict === 'defect' ? receipt.verdict : null,
    reviewer,
    reviewerRole,
    reviewerProvider: nonEmptyString(receipt.provider) ? receipt.provider : null,
    reviewerModel: nonEmptyString(receipt.model) ? receipt.model : null,
    evidenceDigest: nonEmptyString(receipt.evidenceDigest) ? receipt.evidenceDigest : null,
    findingsCount: Number.isInteger(receipt.findingsCount) ? receipt.findingsCount : null,
    evidenceEntries: evidenceCount,
  };
}

/**
 * Evaluate the review outcome for one implementation attempt.
 *
 * Only review rounds persisted after the worker outcome receipt are eligible.
 * A pass is accepted only with a distinct, declared reviewer and complete
 * non-stale evidence for every task criterion. A defect rejects only when the
 * round actually records an unmet criterion or a finding for this task; a
 * defect that belongs to another task leaves this attempt pending for a later
 * review round.
 */
function evaluateReviewOutcome({ task, tasks, workerReceiptIndex, rounds, findings, evidence, declaredReview, latencyMs }) {
  const blockers = [];
  let sawRound = false;
  const sortedCriteria = Array.isArray(task.acceptanceCriteria) ? task.acceptanceCriteria.filter(isRecord) : [];

  for (const round of rounds) {
    if (round.firstIndex <= workerReceiptIndex) continue;
    const receipt = round.receipt;
    sawRound = true;

    if (receipt.promptStatus !== 'completed') { pushUnique(blockers, 'review_not_completed'); continue; }
    if (receipt.accepted !== true) {
      if (receipt.code === 'lifecycle/self-review-refused') pushUnique(blockers, 'self_review_forbidden');
      else pushUnique(blockers, 'review_outcome_not_accepted');
      continue;
    }

    const reviewer = nonEmptyString(receipt.reviewerIdentity) ? receipt.reviewerIdentity : null;
    if (!reviewer) { pushUnique(blockers, 'reviewer_missing'); continue; }
    const reviewerRole = nonEmptyString(receipt.reviewerRole)
      ? receipt.reviewerRole
      : (isRecord(declaredReview) && nonEmptyString(declaredReview.role) ? declaredReview.role : null);
    if (!isReviewerIndependent(reviewer, reviewerRole, declaredReview, tasks)) {
      pushUnique(blockers, 'self_review_forbidden');
      continue;
    }
    if (!nonEmptyString(receipt.at)) { pushUnique(blockers, 'review_completed_at_missing'); continue; }

    const { fresh, stale } = reviewEvidenceFor({ evidence, task, reviewAttempt: receipt.attempt });
    if (fresh.length === 0) {
      pushUnique(blockers, stale.length > 0 ? 'review_evidence_stale' : 'review_evidence_missing');
      continue;
    }

    let allPresent = true;
    let allSatisfied = true;
    for (const criterion of sortedCriteria) {
      const entries = fresh.filter((entry) => entry.criterionId === criterion.id);
      if (entries.length === 0) {
        allPresent = false;
      } else if (!entries.every((entry) => entry.satisfied === true)) {
        allSatisfied = false;
      }
    }
    if (!allPresent) { pushUnique(blockers, 'review_evidence_incomplete'); continue; }

    const taskFindings = findingsForTask(findings, task, receipt.attempt);
    const verdict = receipt.verdict === 'pass' || receipt.verdict === 'defect' ? receipt.verdict : null;
    if (!verdict) { pushUnique(blockers, 'review_outcome_invalid'); continue; }

    if (verdict === 'pass') {
      if (!allSatisfied) { pushUnique(blockers, 'review_evidence_unsatisfied'); continue; }
      if (taskFindings.length > 0) { pushUnique(blockers, 'review_findings_present'); continue; }
      if (Number.isInteger(receipt.findingsCount) && receipt.findingsCount > 0) {
        pushUnique(blockers, 'review_findings_present');
        continue;
      }
      return {
        outcome: {
          independentAcceptance: 'accept',
          independent: true,
          reviewer,
          completedAt: receipt.at,
          userAcceptance: 'unknown',
          regressions: [],
          latencyMs,
        },
        blockers: [],
        review: reviewFacts(receipt, receipt.attempt, reviewer, reviewerRole, fresh.length),
      };
    }

    // Defect: only this task's unmet criteria / findings reject this attempt.
    if (allSatisfied && taskFindings.length === 0) continue;
    const findingIds = taskFindings.map((finding) => finding.id).filter(nonEmptyString);
    let regressions;
    if (findingIds.length > 0) regressions = [...new Set(findingIds)].sort();
    else if (Number.isInteger(receipt.findingsCount) && receipt.findingsCount >= 0) regressions = receipt.findingsCount;
    else regressions = [];
    return {
      outcome: {
        independentAcceptance: 'reject',
        independent: true,
        reviewer,
        completedAt: receipt.at,
        userAcceptance: 'unknown',
        regressions,
        latencyMs,
      },
      blockers: [],
      review: reviewFacts(receipt, receipt.attempt, reviewer, reviewerRole, fresh.length),
    };
  }

  if (!sawRound) pushUnique(blockers, 'review_outcome_missing');
  else if (blockers.length === 0) pushUnique(blockers, 'review_acceptance_not_final');
  return { outcome: null, blockers, review: null };
}

function costForAttempt(receipt, attempt) {
  const base = { costBasis: 'unpriced', costMinor: null, status: 'missing', receiptId: null, reason: 'no_cost_receipt' };
  if (!receipt) return base;
  const receiptId = nonEmptyString(receipt.id) ? receipt.id : null;
  const invalid = (reason) => ({ costBasis: 'unpriced', costMinor: null, status: 'invalid', receiptId, reason });
  for (const field of ['provider', 'model']) {
    if (receipt[field] !== undefined && receipt[field] !== null && receipt[field] !== '') {
      const attemptValue = field === 'model' ? attempt.modelVersion : attempt.provider;
      if (!nonEmptyString(receipt[field]) || attemptValue === null || receipt[field] !== attemptValue) {
        return { costBasis: 'unpriced', costMinor: null, status: 'metadata_mismatch', receiptId, reason: `cost_receipt_${field}_mismatch` };
      }
    }
  }
  const basis = receipt.costBasis;
  if (!COST_BASES.includes(basis)) return invalid('cost_basis_invalid_or_missing');
  if (basis === 'unpriced') {
    if (receipt.costMinor !== undefined && receipt.costMinor !== null) return invalid('unpriced_receipt_has_amount');
    return { costBasis: 'unpriced', costMinor: null, status: 'unpriced', receiptId, reason: 'receipt_declares_unpriced' };
  }
  if (basis === 'included') {
    if (receipt.costMinor !== undefined && receipt.costMinor !== null && receipt.costMinor !== 0) return invalid('included_receipt_has_nonzero_amount');
    return { costBasis: 'included', costMinor: 0, status: 'included', receiptId, reason: null };
  }
  if (typeof receipt.costMinor !== 'number' || !Number.isFinite(receipt.costMinor) || receipt.costMinor < 0) {
    return invalid('measured_estimated_receipt_requires_amount');
  }
  return { costBasis: basis, costMinor: receipt.costMinor, status: basis, receiptId, reason: null };
}

function resolveIntegrationEvidence(doc, integrationState) {
  const integration = isRecord(doc.integration) ? doc.integration : null;
  if (!integrationState) return { supplied: false, kind: null, binding: null, candidate: null, lookup: null };
  // lifecycleIntegration.status() view: has candidate/binding fields directly.
  if (Object.prototype.hasOwnProperty.call(integrationState, 'candidate')
    || Object.prototype.hasOwnProperty.call(integrationState, 'binding')) {
    return {
      supplied: true,
      kind: 'status_view',
      binding: isRecord(integrationState.binding) ? integrationState.binding : null,
      candidate: isRecord(integrationState.candidate) ? integrationState.candidate : null,
      lookup: isRecord(integrationState.candidate) ? 'direct' : 'missing',
    };
  }
  const persisted = isRecord(integrationState.bindings);
  const binding = persisted && isRecord(integrationState.bindings[doc.runId]) ? integrationState.bindings[doc.runId] : null;
  let queueState = null;
  if (isRecord(integrationState.queue)) queueState = integrationState.queue;
  else if (isRecord(integrationState.queues)) queueState = integrationState;
  let candidate = null;
  let lookup = 'missing';
  if (queueState) {
    const candidateId = (binding && nonEmptyString(binding.candidateId) ? binding.candidateId : null)
      ?? (integration && nonEmptyString(integration.candidateId) ? integration.candidateId : null);
    if (candidateId && isRecord(queueState.queues)) {
      const matches = [];
      for (const key of Object.keys(queueState.queues).sort()) {
        const queue = queueState.queues[key];
        if (isRecord(queue) && isRecord(queue.candidates) && isRecord(queue.candidates[candidateId])) {
          matches.push(queue.candidates[candidateId]);
        }
      }
      if (matches.length === 1) { candidate = matches[0]; lookup = 'unique'; }
      else if (matches.length > 1) lookup = 'ambiguous';
    } else if (candidateId && isRecord(queueState.candidates) && isRecord(queueState.candidates[candidateId])) {
      candidate = queueState.candidates[candidateId];
      lookup = 'unique';
    } else if (candidateId) lookup = 'missing';
  }
  return {
    supplied: true,
    kind: persisted ? 'persisted_state' : 'queue_state',
    binding: binding ?? (persisted ? null : integration),
    candidate,
    lookup,
  };
}

const FULL_SHA_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

function checkPassed(checks) {
  if (!Array.isArray(checks)) return null;
  for (const check of checks) {
    if (!isRecord(check) || check.passed !== true) return false;
  }
  return true;
}

function requiredCheckNames(integration, binding) {
  const names = new Set();
  const fromIntegration = integration && Array.isArray(integration.checks) ? integration.checks : [];
  for (const item of fromIntegration) {
    if (typeof item === 'string' && item) names.add(item);
    else if (isRecord(item) && nonEmptyString(item.name)) names.add(item.name);
  }
  const fromBinding = binding && Array.isArray(binding.checks) ? binding.checks : [];
  for (const item of fromBinding) {
    if (typeof item === 'string' && item) names.add(item);
    else if (isRecord(item) && nonEmptyString(item.name)) names.add(item.name);
  }
  return [...names].sort();
}

function evaluateDelivery(doc, integrationState, notes) {
  const delivery = isRecord(doc.delivery) ? doc.delivery : null;
  const integration = isRecord(doc.integration) ? doc.integration : null;
  const resolved = resolveIntegrationEvidence(doc, integrationState);
  const binding = resolved.binding;
  const candidate = resolved.candidate;
  const reasons = [];
  const add = (reason) => pushUnique(reasons, reason);
  const latestEvent = (() => {
    let found = null;
    for (const event of doc.events) {
      if (isRecord(event) && event.type === 'integration_delivered') found = event;
    }
    return found;
  })();

  const candidateFailure = candidate && (
    candidate.status === 'conflict'
    || candidate.status === 'rejected'
    || candidate.validation?.status === 'failed'
    || (candidate.conflict !== null && candidate.conflict !== undefined)
  );
  const candidateQueued = candidate && (candidate.status === 'queued' || candidate.status === 'integrating');
  const integrationFailure = integration && (
    integration.lastOutcome?.type === 'integration_blocked'
    || integration.lastOutcome?.type === 'integration_rejected'
    || integration.phase === 'blocked'
  );
  const integrationPending = integration && (
    integration.lastOutcome?.type === 'integration_requeued'
    || integration.phase === 'queued'
    || integration.phase === 'integrating'
    || integration.phase === 'requeued'
  );

  const checksSource = Array.isArray(delivery?.checks) ? delivery.checks
    : (Array.isArray(candidate?.integrated?.checks) ? candidate.integrated.checks
      : (Array.isArray(candidate?.validation?.checks) ? candidate.validation.checks : []));
  const checks = checksSource.filter(isRecord).map((check) => ({
    name: typeof check.name === 'string' ? check.name : '',
    passed: check.passed === true,
  }));
  const required = requiredCheckNames(integration, binding);
  const passedNames = new Set(checks.filter((check) => check.passed).map((check) => check.name));

  let state = 'not_delivered';
  let verified = false;

  if (doc.status === 'delivered') {
    state = 'inconsistent';
    if (!delivery) add('delivery_record_missing');
    else {
      if (delivery.status !== 'delivered') add('delivery_status_not_delivered');
      if (typeof delivery.integratedSha !== 'string' || !FULL_SHA_RE.test(delivery.integratedSha)) add('integrated_sha_missing');
      if (delivery.verifiedRefSha !== delivery.integratedSha) add('verified_ref_sha_mismatch');
      if (delivery.candidateId !== undefined && integration
        && delivery.candidateId !== integration.candidateId) add('delivery_candidate_mismatch');
      if (integration && delivery.repository !== undefined && integration.repository !== undefined
        && delivery.repository !== integration.repository) add('delivery_repository_mismatch');
      if (integration && delivery.targetBranch !== undefined && integration.targetBranch !== undefined
        && delivery.targetBranch !== integration.targetBranch) add('delivery_target_branch_mismatch');
      if (checkPassed(delivery.checks) === false) add('delivery_checks_failed');
      if (!integration) add('integration_binding_missing');
      if (integration && delivery.candidateId !== undefined && delivery.candidateId !== integration.candidateId) {
        add('delivery_candidate_mismatch');
      }
    }
    if (!latestEvent) add('integration_delivered_event_missing');
    else {
      if (latestEvent.integratedSha !== delivery?.integratedSha) add('integration_delivered_event_mismatch');
      if (latestEvent.candidateId !== undefined && delivery?.candidateId !== undefined
        && latestEvent.candidateId !== delivery.candidateId) add('integration_delivered_event_candidate_mismatch');
      if (latestEvent.verifiedRefSha !== undefined && latestEvent.verifiedRefSha !== delivery?.integratedSha) {
        add('integration_delivered_event_sha_mismatch');
      }
    }
    if (resolved.supplied) {
      if (!resolved.binding) add('integration_binding_missing');
      else {
        if (resolved.binding.candidateId !== undefined && delivery?.candidateId !== undefined
          && resolved.binding.candidateId !== delivery.candidateId) add('integration_binding_candidate_mismatch');
      }
      if (!candidate) add('integration_candidate_missing');
      else {
        if (candidate.status !== 'integrated') add('integration_candidate_not_integrated');
        if (candidate.integrated?.integratedSha !== delivery?.integratedSha) add('integration_integrated_sha_mismatch');
        if (candidate.candidateSha !== undefined && integration?.candidateSha !== undefined
          && candidate.candidateSha !== integration.candidateSha) add('integration_candidate_sha_mismatch');
        if (candidate.integrated?.candidateSha !== undefined && candidate.candidateSha !== undefined
          && candidate.integrated.candidateSha !== candidate.candidateSha) add('integration_candidate_sha_mismatch');
        if (candidate.integrated?.baseSha !== undefined && integration?.baseSha !== undefined
          && candidate.integrated.baseSha !== integration.baseSha) add('integration_base_sha_mismatch');
        if (checkPassed(candidate.integrated?.checks) === false) add('integration_checks_failed');
      }
    }
    for (const name of required) {
      if (!passedNames.has(name)) add('required_check_not_passed');
    }
    if (resolved.supplied && resolved.lookup === 'ambiguous') add('integration_candidate_ambiguous');
    if (reasons.length === 0) {
      verified = true;
      state = 'verified';
    }
  } else if (delivery && delivery.status === 'delivered') {
    state = 'inconsistent';
    add('run_status_not_delivered');
  } else if (candidateFailure || integrationFailure) {
    state = 'failed';
    const code = candidate?.conflict?.code ?? candidate?.validation?.code
      ?? integration?.lastOutcome?.code ?? integration?.lastOutcome?.kind
      ?? integration?.lastOutcome?.type ?? null;
    if (nonEmptyString(code)) add(code);
    else add('integration_failed');
    if (candidate?.validation?.stage) add(`integration_validation_${candidate.validation.stage}`);
  } else if (candidate && candidate.status === 'integrated') {
    state = 'inconsistent';
    add('integration_candidate_integrated_without_delivery_record');
  } else if (doc.status === 'ready_for_integration' || candidateQueued || integrationPending) {
    state = 'pending';
    add('delivery_not_recorded');
  } else {
    state = 'not_delivered';
    if (doc.status === 'blocked' || doc.status === 'cancelled') add(`run_${doc.status}`);
  }

  if (!resolved.supplied && state === 'verified') {
    notes.push('integration_state_not_supplied: delivery verified from the lifecycle delivery record and integration_delivered event only');
  }

  const deliveryBlock = {
    verified,
    state,
    reasons,
    runStatus: doc.status,
    candidateId: delivery?.candidateId ?? integration?.candidateId ?? null,
    integratedSha: delivery?.integratedSha ?? null,
    verifiedRefSha: delivery?.verifiedRefSha ?? null,
    repository: delivery?.repository ?? integration?.repository ?? null,
    targetBranch: delivery?.targetBranch ?? integration?.targetBranch ?? null,
    checks,
    requiredChecks: required,
    corroboratedByIntegrationState: Boolean(resolved.supplied),
  };
  return deliveryBlock;
}

function assembleMapped(input) {
  assertInputObject(input, ['lifecycleDoc', 'integrationState', 'costReceipts', 'labels']);
  const doc = validateLifecycleDoc(input.lifecycleDoc);
  const labels = validateLabels(input.labels);
  const integrationState = validateIntegrationState(input.integrationState);
  const costReceiptEntries = normalizeCostReceipts(input.costReceipts);
  const notes = [];
  const ignored = [];
  const tasks = doc.tasks;
  const evidence = Array.isArray(doc.evidence) ? doc.evidence : [];
  const findings = Array.isArray(doc.findings) ? doc.findings : [];
  const planRevision = doc.planRevision;
  const definedAt = planDefinedAt(doc);
  if (!definedAt) notes.push('acceptance_defined_at_missing: no plan revision event or created-at time is available for the current plan');

  // ---- one acceptance definition per lifecycle task (homogeneous group labels from the caller) ----
  const acceptances = [];
  const acceptanceByTaskId = new Map();
  for (const task of tasks) {
    const taskLabels = effectiveLabels(labels, task.id);
    const taskLabelProblems = labelProblemsFor(taskLabels);
    const criteria = normalizeCriteriaForAcceptance(task);
    if (taskLabelProblems.length > 0 || !criteria || !definedAt) continue;
    const acceptanceId = `lcscore:${doc.runId}:p${planRevision}:${task.id}`;
    const acceptance = {
      acceptanceId,
      taskType: taskLabels.taskType,
      difficultyBucket: taskLabels.difficultyBucket,
      sensitivity: taskLabels.sensitivity,
      criteria,
      definedAt,
      sourceTaskId: task.id,
    };
    acceptances.push(acceptance);
    acceptanceByTaskId.set(task.id, acceptance);
  }

  // ---- dispatch attempts from current-plan task_dispatch_intent events ----
  const dispatchByTask = new Map();
  for (let index = 0; index < doc.events.length; index += 1) {
    const event = doc.events[index];
    if (event.type !== 'task_dispatch_intent') continue;
    const task = tasks.find((candidate) => candidate.id === event.taskId);
    const seq = Number.isInteger(event.seq) ? event.seq : null;
    if (!task) {
      ignored.push({ kind: 'dispatch_intent_ignored', taskId: event.taskId ?? null, attempt: event.attempt ?? null, seq, reason: 'unknown_task' });
      continue;
    }
    if (event.planRevision !== planRevision) {
      ignored.push({ kind: 'dispatch_intent_ignored', taskId: task.id, attempt: event.attempt ?? null, planRevision: event.planRevision ?? null, seq, reason: 'plan_revision_mismatch' });
      continue;
    }
    if (!Number.isInteger(event.attempt) || event.attempt < 1) {
      ignored.push({ kind: 'dispatch_intent_ignored', taskId: task.id, attempt: event.attempt ?? null, seq, reason: 'attempt_invalid' });
      continue;
    }
    const currentAttempt = Number.isInteger(task.attempt) ? task.attempt : 0;
    if (event.attempt > currentAttempt) {
      ignored.push({ kind: 'dispatch_intent_ignored', taskId: task.id, attempt: event.attempt, seq, reason: 'attempt_not_current' });
      continue;
    }
    const key = `${task.id}\u0000${event.attempt}`;
    if (!dispatchByTask.has(key)) dispatchByTask.set(key, []);
    dispatchByTask.get(key).push({ event, index });
  }

  for (const event of doc.events) {
    if (!isRecord(event) || event.type !== 'outcome_rejected') continue;
    ignored.push({
      kind: 'runtime_rejected_outcome',
      phase: event.phase ?? null,
      taskId: event.taskId ?? null,
      attempt: event.attempt ?? null,
      code: event.code ?? null,
      seq: Number.isInteger(event.seq) ? event.seq : null,
    });
  }

  const receiptEntries = doc.receipts.map((receipt, index) => ({ receipt, index }));
  const rounds = findReviewRounds(doc.receipts);
  const declaredReview = isRecord(doc.review) ? doc.review : null;
  const reviewConfigProblem = reviewerConfigIssue(declaredReview, tasks);

  const attempts = [];

  for (const task of tasks) {
    const taskLabels = effectiveLabels(labels, task.id);
    const labelProblems = labelProblemsFor(taskLabels);
    const acceptance = acceptanceByTaskId.get(task.id) ?? null;
    const criteria = normalizeCriteriaForAcceptance(task);
    const taskDispatch = [];
    for (let attempt = 1; attempt <= (Number.isInteger(task.attempt) ? task.attempt : 0); attempt += 1) {
      const key = `${task.id}\u0000${attempt}`;
      if (dispatchByTask.has(key)) taskDispatch.push({ attempt, dispatches: dispatchByTask.get(key) });
    }

    let previousAttemptId = null;
    let priorAttemptCount = 0;

    for (const { attempt, dispatches } of taskDispatch) {
      const dispatch = dispatches[dispatches.length - 1];
      const dispatchEvent = dispatch.event;
      const attemptId = `lcscore:${doc.runId}:p${planRevision}:${task.id}:a${attempt}`;
      const scorecardTaskId = `lifecycle:${doc.runId}:${task.id}`;
      const acceptanceId = `lcscore:${doc.runId}:p${planRevision}:${task.id}`;
      const blockers = [];
      for (const blocker of labelProblems) pushUnique(blockers, blocker);
      if (!criteria) pushUnique(blockers, Array.isArray(task.acceptanceCriteria) && task.acceptanceCriteria.length > 0 ? 'acceptance_criteria_invalid' : 'acceptance_criteria_missing');
      if (!definedAt) pushUnique(blockers, 'acceptance_defined_at_missing');
      if (!acceptance) pushUnique(blockers, 'acceptance_not_definable');
      if (!nonEmptyString(task.identity)) pushUnique(blockers, 'worker_identity_missing');

      const dispatchedAt = nonEmptyString(dispatchEvent.at) ? dispatchEvent.at : null;
      if (!dispatchedAt) pushUnique(blockers, 'dispatched_at_missing');
      else {
        try {
          const dispatchedMs = scorecardTimeMs(dispatchedAt, 'dispatchedAt');
          if (definedAt) {
            const definedMs = scorecardTimeMs(definedAt, 'definedAt');
            if (dispatchedMs < definedMs) pushUnique(blockers, 'acceptance_defined_after_dispatch');
          }
        } catch {
          pushUnique(blockers, 'dispatched_at_invalid');
        }
      }

      const matchingReceipts = receiptEntries
        .filter(({ receipt }) => isRecord(receipt)
          && receipt.kind === 'prompt_outcome'
          && receipt.taskId === task.id
          && receipt.attempt === attempt
          && (receipt.phase === 'implement' || receipt.phase === 'correction'))
        .map(({ receipt }) => receipt);
      const workerEntry = matchingReceipts.length > 0
        ? (() => {
          const completedAccepted = matchingReceipts.find((receipt) => receipt.promptStatus === 'completed' && receipt.accepted === true);
          return completedAccepted ?? matchingReceipts[matchingReceipts.length - 1];
        })()
        : null;
      const workerReceiptIndex = workerEntry ? doc.receipts.indexOf(workerEntry) : -1;

      const modelVersion = workerEntry && nonEmptyString(workerEntry.model) ? workerEntry.model : null;
      const provider = workerEntry && nonEmptyString(workerEntry.provider) ? workerEntry.provider : null;
      if (!modelVersion) pushUnique(blockers, 'model_version_missing');
      if (!provider) pushUnique(blockers, 'provider_missing');

      const workerCompleted = Boolean(workerEntry && workerEntry.promptStatus === 'completed' && workerEntry.accepted === true);
      const workerFailed = Boolean(workerEntry && !workerCompleted);
      const workerMissing = !workerEntry;
      const latencyMs = workerEntry && dispatchedAt ? latencyBetween(dispatchedAt, workerEntry.at) : null;

      let outcome = null;
      let review = null;
      let completionBlockers = [];
      if (workerCompleted && workerReceiptIndex >= 0) {
        if (reviewConfigProblem) {
          completionBlockers = [reviewConfigProblem];
        } else {
          const evaluated = evaluateReviewOutcome({
            task,
            tasks,
            workerReceiptIndex,
            rounds,
            findings,
            evidence,
            declaredReview,
            latencyMs,
          });
          outcome = evaluated.outcome;
          review = evaluated.review;
          completionBlockers = evaluated.blockers;
        }
      } else if (workerFailed) {
        completionBlockers = ['worker_outcome_failed'];
      } else if (workerMissing) {
        completionBlockers = ['worker_outcome_missing'];
      }
      for (const blocker of completionBlockers) pushUnique(blockers, blocker);

      const recordable = blockers.every((blocker) => COMPLETION_ONLY_BLOCKERS.has(blocker))
        && acceptance !== null && modelVersion !== null && provider !== null
        && dispatchedAt !== null && nonEmptyString(task.identity)
        && !blockers.includes('acceptance_defined_after_dispatch');

      let state;
      if (!recordable) state = 'unrecordable';
      else if (outcome?.independentAcceptance === 'accept') state = 'verified';
      else if (outcome?.independentAcceptance === 'reject') state = 'rejected';
      else if (workerFailed) state = 'failed';
      else state = 'pending';

      const attemptRecord = {
        attemptId,
        acceptanceId,
        taskId: scorecardTaskId,
        sourceTaskId: task.id,
        attempt,
        phase: nonEmptyString(dispatchEvent.phase) ? dispatchEvent.phase : (attempt > 1 ? 'correction' : 'implement'),
        taskType: nonEmptyString(taskLabels.taskType) ? taskLabels.taskType : null,
        difficultyBucket: nonEmptyString(taskLabels.difficultyBucket) ? taskLabels.difficultyBucket : null,
        sensitivity: nonEmptyString(taskLabels.sensitivity) && (taskLabels.sensitivity === 'synthetic' || taskLabels.sensitivity === 'public')
          ? taskLabels.sensitivity : null,
        policyArm: nonEmptyString(taskLabels.policyArm) ? taskLabels.policyArm : null,
        modelVersion,
        provider,
        workerId: nonEmptyString(task.identity) ? task.identity : null,
        workerOwner: workerEntry && nonEmptyString(workerEntry.workerOwner) ? workerEntry.workerOwner : null,
        promptId: workerEntry && nonEmptyString(workerEntry.promptId) ? workerEntry.promptId : null,
        dispatchedAt,
        completedAt: outcome?.completedAt ?? null,
        latencyMs,
        retryOf: previousAttemptId,
        retries: priorAttemptCount,
        acceptedByReview: outcome?.independentAcceptance === 'accept',
        outcome,
        review,
        state,
        blockers,
        recordable,
      };

      attempts.push(attemptRecord);
      previousAttemptId = attemptId;
      priorAttemptCount += 1;
    }
  }

  // ---- receipts that have no current-plan dispatch attempt (stale/old plan/foreign) ----
  const currentAttemptKeys = new Set(attempts.map((attempt) => `${attempt.sourceTaskId}\u0000${attempt.attempt}`));
  for (let index = 0; index < doc.receipts.length; index += 1) {
    const receipt = doc.receipts[index];
    if (!isRecord(receipt) || receipt.kind !== 'prompt_outcome') continue;
    if (receipt.phase !== 'implement' && receipt.phase !== 'correction') continue;
    const key = `${receipt.taskId}\u0000${receipt.attempt}`;
    if (currentAttemptKeys.has(key)) continue;
    ignored.push({
      kind: 'implementation_receipt_ignored',
      phase: receipt.phase,
      taskId: receipt.taskId ?? null,
      attempt: receipt.attempt ?? null,
      promptId: receipt.promptId ?? null,
      reason: 'no_current_plan_dispatch_attempt',
    });
  }

  // ---- cost receipts: link to an attempt only by explicit id/promptId/task+attempt ----
  const costByAttemptId = new Map();
  for (const { index, receipt } of costReceiptEntries) {
    if (receipt.runId !== undefined && receipt.runId !== null && receipt.runId !== doc.runId) {
      ignored.push({ kind: 'cost_receipt_ignored', costReceiptId: receipt.id ?? null, index, reason: 'other_run' });
      continue;
    }
    const linked = [];
    if (receipt.attemptId !== undefined && receipt.attemptId !== null) {
      const attempt = attempts.find((candidate) => candidate.attemptId === receipt.attemptId);
      if (attempt) linked.push(attempt.attemptId);
    } else {
      let candidates = attempts;
      if (receipt.promptId !== undefined && receipt.promptId !== null) {
        candidates = candidates.filter((attempt) => attempt.promptId === receipt.promptId);
      }
      if (receipt.taskId !== undefined && receipt.taskId !== null) {
        candidates = candidates.filter((attempt) => attempt.sourceTaskId === receipt.taskId);
        if (Number.isInteger(receipt.attempt)) candidates = candidates.filter((attempt) => attempt.attempt === receipt.attempt);
        else if (receipt.attempt !== undefined && receipt.attempt !== null) candidates = [];
      } else if (receipt.attempt !== undefined && receipt.attempt !== null) {
        candidates = candidates.filter((attempt) => attempt.attempt === receipt.attempt);
      } else if ((receipt.promptId === undefined || receipt.promptId === null)) {
        candidates = [];
      }
      for (const attempt of candidates) linked.push(attempt.attemptId);
    }
    const uniqueLinked = [...new Set(linked)];
    if (uniqueLinked.length === 0) {
      ignored.push({ kind: 'cost_receipt_ignored', costReceiptId: receipt.id ?? null, index, reason: 'no_matching_attempt' });
      continue;
    }
    if (uniqueLinked.length > 1) {
      ignored.push({ kind: 'cost_receipt_ignored', costReceiptId: receipt.id ?? null, index, reason: 'ambiguous_attempt_link' });
      continue;
    }
    const target = uniqueLinked[0];
    if (!costByAttemptId.has(target)) costByAttemptId.set(target, []);
    costByAttemptId.get(target).push({ receipt, index });
  }

  for (const attempt of attempts) {
    const entries = costByAttemptId.get(attempt.attemptId) ?? [];
    // Redelivered identical receipts are the same cost fact; distinct receipts
    // for one attempt are ambiguous and never summed or guessed.
    const deduped = [];
    const seen = new Set();
    for (const entry of entries) {
      const key = stableJson(entry.receipt);
      if (seen.has(key)) continue;
      seen.add(key);
      deduped.push(entry);
    }
    let cost;
    if (deduped.length === 0) cost = costForAttempt(null, attempt);
    else if (deduped.length === 1) cost = costForAttempt(deduped[0].receipt, attempt);
    else {
      cost = {
        costBasis: 'unpriced',
        costMinor: null,
        status: 'ambiguous',
        receiptId: null,
        reason: 'multiple_distinct_cost_receipts_for_attempt',
        receiptIds: deduped.map((entry) => (nonEmptyString(entry.receipt.id) ? entry.receipt.id : null)),
      };
    }
    attempt.cost = cost;
  }

  const attemptInputs = [];
  const completionInputs = [];
  for (const attempt of attempts) {
    if (!attempt.recordable) continue;
    const input = {
      attemptId: attempt.attemptId,
      acceptanceId: attempt.acceptanceId,
      taskId: attempt.taskId,
      taskType: attempt.taskType,
      difficultyBucket: attempt.difficultyBucket,
      modelVersion: attempt.modelVersion,
      policyArm: attempt.policyArm,
      provider: attempt.provider,
      workerId: attempt.workerId,
      costBasis: attempt.cost.costBasis,
      dispatchedAt: attempt.dispatchedAt,
      sensitivity: attempt.sensitivity,
      retries: attempt.retries,
    };
    if (attempt.cost.costBasis !== 'unpriced') input.costMinor = attempt.cost.costMinor;
    if (attempt.retryOf) {
      const previous = attempts.find((candidate) => candidate.attemptId === attempt.retryOf);
      if (previous && previous.recordable) input.retryOf = attempt.retryOf;
    }
    attemptInputs.push(input);
    if (attempt.outcome) {
      completionInputs.push({
        attemptId: attempt.attemptId,
        completedAt: attempt.outcome.completedAt,
        independentAcceptance: attempt.outcome.independentAcceptance,
        independent: true,
        reviewer: attempt.outcome.reviewer,
        userAcceptance: 'unknown',
        regressions: attempt.outcome.regressions,
        latencyMs: attempt.outcome.latencyMs,
        retries: attempt.retries,
      });
    }
  }

  const delivery = evaluateDelivery(doc, integrationState, notes);

  const summary = {
    taskCount: tasks.length,
    acceptanceCount: acceptances.length,
    attemptCount: attempts.length,
    recordableAttempts: attemptInputs.length,
    unrecordableAttempts: attempts.filter((attempt) => !attempt.recordable).length,
    verified: attempts.filter((attempt) => attempt.state === 'verified').length,
    rejected: attempts.filter((attempt) => attempt.state === 'rejected').length,
    pending: attempts.filter((attempt) => attempt.state === 'pending').length,
    failed: attempts.filter((attempt) => attempt.state === 'failed').length,
    completedAttempts: completionInputs.length,
    costReceiptFailures: attempts.filter((attempt) => ['invalid', 'ambiguous', 'metadata_mismatch'].includes(attempt.cost.status)).length,
    unpricedAttempts: attempts.filter((attempt) => attempt.cost.costBasis === 'unpriced').length,
  };

  return {
    schema: SCORECARD_OUTCOME_ADAPTER_SCHEMA,
    version: SCORECARD_OUTCOME_ADAPTER_VERSION,
    readOnly: true,
    ledgerSchema: SCORECARD_LEDGER_SCHEMA,
    source: {
      runId: doc.runId,
      correlationId: nonEmptyString(doc.correlationId) ? doc.correlationId : null,
      status: typeof doc.status === 'string' ? doc.status : null,
      planRevision,
      taskCount: tasks.length,
    },
    acceptances,
    attempts,
    attemptInputs,
    completionInputs,
    delivery,
    summary,
    ignored,
    notes,
  };
}

/**
 * Pure mapping only: returns acceptance/attempt/completion inputs and the
 * human-auditable attempt records (with blockers), plus delivery verification
 * and ignored/stale source entries. The result is deeply frozen.
 */
export function mapLifecycleScorecardInput(input) {
  return deepFreeze(assembleMapped(input));
}

/**
 * Builds the frozen adaptive-routing scorecard ledger by applying the mapped
 * inputs through the pure core (defineAcceptance -> recordAttempt ->
 * completeAttempt). Attempts that lack a real provider/model/classification
 * are not fabricated; they stay in `attempts` as `unrecordable` and are
 * counted in `summary.unrecordableAttempts`.
 */
export function buildLifecycleScorecardLedger(input) {
  const mapped = assembleMapped(input);
  let ledger = createScorecardLedger();
  for (const acceptance of mapped.acceptances) ledger = defineAcceptance(ledger, acceptance);
  for (const attemptInput of mapped.attemptInputs) ledger = recordAttempt(ledger, attemptInput);
  for (const completionInput of mapped.completionInputs) ledger = completeAttempt(ledger, completionInput);
  return deepFreeze({ ...mapped, ledger });
}

/**
 * Same as buildLifecycleScorecardLedger plus the core's deterministic
 * `buildScorecard` report. `now` is required (injected clock) and `policy` is
 * optional; both are passed through to the core and never read from a wall
 * clock here.
 */
export function buildLifecycleScorecardReport(input) {
  assertInputObject(input, ['lifecycleDoc', 'integrationState', 'costReceipts', 'labels', 'now', 'policy']);
  const mappedInput = {
    lifecycleDoc: input.lifecycleDoc,
    integrationState: input.integrationState,
    costReceipts: input.costReceipts,
    labels: input.labels,
  };
  const bundle = buildLifecycleScorecardLedger(mappedInput);
  const report = buildScorecard({ ledger: bundle.ledger, now: input.now, policy: input.policy });
  return deepFreeze({ ...bundle, report });
}
