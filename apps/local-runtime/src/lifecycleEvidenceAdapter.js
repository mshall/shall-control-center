// V10 QA-01 / V7.1 P0-08 — read-only lifecycle evidence -> evidenceGate adapter.
//
// The persisted lifecycle run (`shall.v7Lifecycle.run.v1`, stored in
// `workforce_settings['v7.lifecycle.run.<runId>']`) is the real record of what
// happened: the owner's predeclared acceptance criteria, the task/review
// attempts, the worker result and its recorded exit receipts, the
// reviewer's own recorded evidence and verdict receipt, the integration
// binding (changed files, candidate/base SHAs) and the delivered target-ref
// SHA. The optional persisted integration state
// (`shall.v7Lifecycle.integration.state.v1`) adds the queue candidate and its
// combined-check results.
//
// This module maps those persisted facts into the pure evidenceGate input
// (predeclared plan, evidence records, independent review records, integrated
// candidate, current binding) and evaluates the pure gate. It never writes,
// never runs a test, never hashes workspace files, never authenticates an
// identity and never grants authority.
//
// Hard boundaries:
//   - pure/read-only: the lifecycle document and integration state are only
//     read; every output is a new deeply frozen object. The optional SQLite
//     loader opens the database readOnly:true and only SELECTs.
//   - no invented facts: lifecycle does not persist dependencies, a dataset
//     id, negative-control runs or a test-runner/tool version. Those must be
//     supplied by the caller (options.bindingFacts / options.negativeControls
//     / options.testVersions) or the bundle stays blocked. No placeholder is
//     ever reported as a verified fact.
//   - no user text is copied: criterion statements, instructions, goal text,
//     findings statements, titles, review notes and worker output are not in
//     the mapped input, report, blockers or provenance. Criterion titles are
//     generated from ids only.
//   - the gate's verdict is authoritative for mapped records, but this
//     adapter adds a final `verdict` that is `blocked` whenever any required
//     fact is absent (negative control, binding fact, delivery proof).

import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import {
  canonicalJson,
  predeclareEvidencePlan,
  evaluateEvidenceGate,
  digestEvidenceRecord,
} from '../../../packages/shall-product/src/evidenceGate.js';

export const LIFECYCLE_EVIDENCE_ADAPTER_SCHEMA = 'shall.lifecycleEvidenceAdapter.v1';
export const LIFECYCLE_EVIDENCE_ADAPTER_VERSION = 1;
export const LIFECYCLE_EVIDENCE_PROVENANCE_SCHEMA = 'shall.lifecycleEvidenceAdapter.provenance.v1';
export const LIFECYCLE_EVIDENCE_DELIVERY_SCHEMA = 'shall.lifecycleEvidenceAdapter.delivery.v1';
export const LIFECYCLE_EVIDENCE_LIFECYCLE_SCHEMA = 'shall.v7Lifecycle.run.v1';
export const LIFECYCLE_EVIDENCE_LIFECYCLE_KEY_PREFIX = 'v7.lifecycle.run.';
export const LIFECYCLE_EVIDENCE_INTEGRATION_STATE_SCHEMA = 'shall.v7Lifecycle.integration.state.v1';
export const LIFECYCLE_EVIDENCE_INTEGRATION_SETTINGS_KEY = 'v7.lifecycle.integration.state';
export const LIFECYCLE_EVIDENCE_DEFAULT_MAX_AGE_MS = 24 * 60 * 60 * 1000;
/** Explicit sentinel used only when no recorded test version/receipt exists. */
export const LIFECYCLE_EVIDENCE_UNRECORDED_TEST_VERSION = 'unrecorded';
/** Source label for the adapter-derived source binding digest. */
export const LIFECYCLE_EVIDENCE_SOURCE_DIGEST_KIND = 'shall.lifecycleEvidenceAdapter.source.v1';

export class LifecycleEvidenceAdapterError extends Error {
  constructor(code, message) {
    super(message ?? code);
    this.name = 'LifecycleEvidenceAdapterError';
    this.code = code;
  }
}

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const compareStrings = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const nonEmptyString = (value) => typeof value === 'string' && value.trim().length > 0;
const FULL_SHA_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const SHA256_RE = /^[a-f0-9]{64}$/;

function fail(code, message) {
  throw new LifecycleEvidenceAdapterError(code, message);
}

function deepFreeze(value) {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
}

function sha256Hex(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function sha256DigestOfValue(value) {
  return `sha256:${sha256Hex(canonicalJson(value))}`;
}

function normalizeIdentity(value) {
  return String(value ?? '').normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');
}

function normalizeCommandText(text) {
  return String(text ?? '').trim().replace(/\s+/g, ' ');
}

/** The gate criterion id for a lifecycle task/criterion pair. */
export function lifecycleEvidenceCriterionId(taskId, criterionId) {
  return `lifecycle:${taskId}:${criterionId}`;
}

function normalizeFileList(value) {
  if (!Array.isArray(value)) return null;
  const out = new Set();
  for (const item of value) {
    if (typeof item !== 'string') return null;
    let path = item.trim().replace(/\\/g, '/');
    if (!path || path.includes('\u0000')) return null;
    if (path.startsWith('/') || /^[A-Za-z]:\//.test(path)) return null;
    path = path.replace(/\/+/g, '/');
    while (path.startsWith('./')) path = path.slice(2);
    const segments = [];
    for (const segment of path.split('/')) {
      if (segment === '' || segment === '.') continue;
      if (segment === '..') return null;
      segments.push(segment);
    }
    if (segments.length === 0) return null;
    out.add(segments.join('/'));
  }
  return [...out].sort(compareStrings);
}

function sameStringList(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  for (let index = 0; index < a.length; index += 1) if (a[index] !== b[index]) return false;
  return true;
}

function parseTime(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  if (value instanceof Date && Number.isFinite(value.getTime())) return value.getTime();
  return null;
}

function lastMatch(list, predicate) {
  if (!Array.isArray(list)) return null;
  for (let index = list.length - 1; index >= 0; index -= 1) {
    if (predicate(list[index], index)) return list[index];
  }
  return null;
}

function assertLifecycleDoc(lifecycleDoc) {
  if (!isRecord(lifecycleDoc)) fail('lifecycle_evidence/invalid_document', 'lifecycleDoc must be a persisted lifecycle run object');
  if (lifecycleDoc.schema !== LIFECYCLE_EVIDENCE_LIFECYCLE_SCHEMA || lifecycleDoc.version !== 1) {
    fail('lifecycle_evidence/invalid_document', 'lifecycleDoc must be a shall.v7Lifecycle.run.v1 version 1 document');
  }
  if (!nonEmptyString(lifecycleDoc.runId)) fail('lifecycle_evidence/invalid_document', 'lifecycleDoc.runId is required');
  if (!Array.isArray(lifecycleDoc.tasks) || !Array.isArray(lifecycleDoc.events) || !Array.isArray(lifecycleDoc.receipts)) {
    fail('lifecycle_evidence/invalid_document', 'lifecycleDoc must carry tasks, events and receipts arrays');
  }
  if (lifecycleDoc.evidence !== undefined && lifecycleDoc.evidence !== null && !Array.isArray(lifecycleDoc.evidence)) {
    fail('lifecycle_evidence/invalid_document', 'lifecycleDoc.evidence must be an array when present');
  }
  if (!isRecord(lifecycleDoc.reviewState) || !isRecord(lifecycleDoc.review)) {
    fail('lifecycle_evidence/invalid_document', 'lifecycleDoc must carry persisted reviewState and review records');
  }
  return lifecycleDoc;
}

function assertIntegrationState(integrationState) {
  if (!isRecord(integrationState) || integrationState.schema !== LIFECYCLE_EVIDENCE_INTEGRATION_STATE_SCHEMA
    || !isRecord(integrationState.queue) || !isRecord(integrationState.queue.queues)
    || !isRecord(integrationState.bindings)) {
    fail('lifecycle_evidence/invalid_integration_state', 'integrationState must be a shall.v7Lifecycle.integration.state.v1 snapshot');
  }
  return integrationState;
}

/**
 * Inspect the persisted delivery chain without trusting `doc.status` alone.
 * Returns a frozen, inspectable result whose `verified` is true only when the
 * lifecycle delivery record, the integration binding, the delivery event and
 * (when supplied) the persisted integration queue candidate/checks agree.
 */
export function verifyLifecycleEvidenceDelivery(lifecycleDoc, integrationState = null) {
  const doc = assertLifecycleDoc(lifecycleDoc);
  const state = integrationState === null || integrationState === undefined ? null : assertIntegrationState(integrationState);
  const reasons = [];
  const add = (code) => { if (!reasons.includes(code)) reasons.push(code); };

  const delivery = isRecord(doc.delivery) ? doc.delivery : null;
  const integration = isRecord(doc.integration) ? doc.integration : null;
  if (doc.status !== 'delivered') add('run_not_delivered');
  if (!delivery) add('delivery_missing');
  if (!integration) add('integration_missing');

  let changedFiles = [];
  let checks = [];

  if (delivery) {
    if (delivery.status !== 'delivered') add('delivery_status_not_delivered');
    if (!FULL_SHA_RE.test(delivery.integratedSha ?? '')) add('integrated_sha_invalid');
    if (delivery.verifiedRefSha !== delivery.integratedSha) add('verified_ref_sha_mismatch');
    if (!nonEmptyString(delivery.candidateId)) add('delivery_candidate_missing');
    if (!Array.isArray(delivery.checks)) add('delivery_checks_missing');
    else {
      const map = new Map();
      let invalid = false;
      for (const check of delivery.checks) {
        if (!isRecord(check) || !nonEmptyString(check.name) || typeof check.passed !== 'boolean') { invalid = true; continue; }
        const previous = map.get(check.name);
        if (previous !== undefined && previous !== check.passed) { invalid = true; continue; }
        map.set(check.name, check.passed);
      }
      if (invalid) add('delivery_checks_invalid');
      if (map.size === 0) add('delivery_checks_missing');
      checks = [...map.entries()].map(([name, passed]) => ({ name, passed })).sort((a, b) => compareStrings(a.name, b.name));
    }
    if (!delivery.repository || !delivery.targetBranch) add('delivery_target_missing');
  }

  if (integration) {
    if (!nonEmptyString(integration.candidateId)) add('integration_candidate_missing');
    if (!FULL_SHA_RE.test(integration.candidateSha ?? '')) add('candidate_sha_invalid');
    if (!FULL_SHA_RE.test(integration.baseSha ?? '')) add('base_sha_invalid');
    if (!FULL_SHA_RE.test(integration.integratedSha ?? '')) add('integration_integrated_sha_missing');
    if (integration.phase !== 'delivered') add('integration_not_delivered');
    if (!Array.isArray(integration.changedFiles) || integration.changedFiles.length === 0) add('changed_files_missing');
    else {
      const normalized = normalizeFileList(integration.changedFiles);
      if (normalized === null || normalized.length === 0) add('changed_files_invalid');
      else changedFiles = normalized;
    }
    if (Array.isArray(integration.checks)) {
      const names = integration.checks.filter((name) => typeof name === 'string').slice().sort(compareStrings);
      if (checks.length > 0) {
        const resultNames = checks.map((check) => check.name).slice().sort(compareStrings);
        if (!sameStringList(names, resultNames)) add('integration_check_set_mismatch');
      }
    }
  }

  if (delivery && integration) {
    if (delivery.candidateId !== integration.candidateId) add('delivery_candidate_mismatch');
    if (delivery.integratedSha !== integration.integratedSha) add('integration_delivery_sha_mismatch');
    if (delivery.repository !== integration.repository) add('delivery_repository_mismatch');
    if (delivery.targetBranch !== integration.targetBranch) add('delivery_target_branch_mismatch');
  }

  const deliveredEvent = lastMatch(doc.events, (event) => isRecord(event) && event.type === 'integration_delivered');
  if (!deliveredEvent) add('integration_delivered_event_missing');
  else if (!delivery || deliveredEvent.integratedSha !== delivery.integratedSha || deliveredEvent.candidateId !== delivery.candidateId) {
    add('integration_delivered_event_mismatch');
  }

  let stateCandidate = null;
  if (state) {
    const binding = state.bindings[doc.runId];
    if (!isRecord(binding)) add('integration_state_binding_missing');
    else {
      if (binding.candidateId !== integration?.candidateId) add('integration_state_candidate_mismatch');
      if (binding.repository !== integration?.repository) add('integration_state_repository_mismatch');
      if (binding.targetBranch !== integration?.targetBranch) add('integration_state_target_mismatch');
      if (Array.isArray(binding.changedFiles)) {
        const list = normalizeFileList(binding.changedFiles);
        if (list === null || !sameStringList(list, changedFiles)) add('integration_state_changed_files_mismatch');
      } else add('integration_state_changed_files_mismatch');
      if (binding.integratedSha !== undefined && binding.integratedSha !== delivery?.integratedSha) add('integration_state_integrated_sha_mismatch');
      if (binding.verifiedRefSha !== undefined && binding.verifiedRefSha !== delivery?.verifiedRefSha) add('integration_state_verified_ref_sha_mismatch');
    }

    let queue = null;
    let candidateId = integration?.candidateId ?? null;
    const queues = state.queue.queues;
    for (const key of Object.keys(queues)) {
      const item = queues[key];
      if (!isRecord(item) || !isRecord(item.target) || !isRecord(item.candidates)) continue;
      if (item.target.repository === integration?.repository && item.target.targetBranch === integration?.targetBranch) {
        queue = item;
        break;
      }
    }
    if (!queue) {
      for (const key of Object.keys(queues)) {
        const item = queues[key];
        if (isRecord(item) && isRecord(item.candidates) && candidateId && Object.hasOwn(item.candidates, candidateId)) { queue = item; break; }
      }
    }
    if (!queue) add('integration_state_queue_missing');
    else {
      stateCandidate = candidateId ? queue.candidates[candidateId] : null;
      if (!isRecord(stateCandidate)) add('integration_state_candidate_missing');
      else {
        if (stateCandidate.status !== 'integrated') add('integration_state_candidate_not_integrated');
        if (stateCandidate.candidateSha !== integration?.candidateSha) add('integration_state_candidate_sha_mismatch');
        if (stateCandidate.baseSha !== undefined && stateCandidate.baseSha !== integration?.baseSha) add('integration_state_base_sha_mismatch');
        const list = normalizeFileList(stateCandidate.changedFiles);
        if (list === null || !sameStringList(list, changedFiles)) add('integration_state_changed_files_mismatch');
        const integrated = isRecord(stateCandidate.integrated) ? stateCandidate.integrated : null;
        if (!integrated) add('integration_state_integrated_record_missing');
        else {
          if (integrated.integratedSha !== delivery?.integratedSha) add('integration_state_integrated_sha_mismatch');
          if (integrated.candidateSha !== undefined && integrated.candidateSha !== integration?.candidateSha) add('integration_state_candidate_sha_mismatch');
          if (integrated.baseSha !== undefined && integrated.baseSha !== integration?.baseSha) add('integration_state_base_sha_mismatch');
          if (!Array.isArray(integrated.checks)) add('integration_state_checks_missing');
          else {
            const stateChecks = new Map();
            let invalid = false;
            for (const check of integrated.checks) {
              if (!isRecord(check) || !nonEmptyString(check.name) || typeof check.passed !== 'boolean') { invalid = true; continue; }
              stateChecks.set(check.name, check.passed);
            }
            if (invalid) add('integration_state_checks_invalid');
            if (stateChecks.size !== checks.length) add('integration_state_checks_mismatch');
            else {
              for (const check of checks) {
                if (!stateChecks.has(check.name) || stateChecks.get(check.name) !== check.passed) { add('integration_state_checks_mismatch'); break; }
              }
            }
          }
        }
      }
    }
  }

  return deepFreeze({
    schema: LIFECYCLE_EVIDENCE_DELIVERY_SCHEMA,
    verified: reasons.length === 0,
    reasons,
    runId: doc.runId,
    status: doc.status ?? null,
    candidateId: delivery?.candidateId ?? integration?.candidateId ?? null,
    candidateSha: integration?.candidateSha ?? null,
    baseSha: integration?.baseSha ?? null,
    integratedSha: delivery?.integratedSha ?? null,
    verifiedRefSha: delivery?.verifiedRefSha ?? null,
    repository: delivery?.repository ?? integration?.repository ?? null,
    targetBranch: delivery?.targetBranch ?? integration?.targetBranch ?? null,
    changedFiles,
    checks,
    integrationStateSupplied: Boolean(state),
  });
}

function criterionMetas(doc) {
  const metas = [];
  for (const task of doc.tasks) {
    if (!isRecord(task) || !nonEmptyString(task.id) || !nonEmptyString(task.identity)) {
      fail('lifecycle_evidence/invalid_document', 'each lifecycle task must carry an id and a recorded executor identity');
    }
    if (!Array.isArray(task.acceptanceCriteria) || task.acceptanceCriteria.length === 0) continue;
    for (const criterion of task.acceptanceCriteria) {
      if (!isRecord(criterion) || !nonEmptyString(criterion.id) || !isRecord(criterion.verification)) {
        fail('lifecycle_evidence/invalid_document', `task ${task.id} carries a malformed acceptance criterion`);
      }
      const verification = criterion.verification;
      if (verification.type !== 'test' && verification.type !== 'artifact_sha256') {
        fail('lifecycle_evidence/invalid_document', `task ${task.id} criterion ${criterion.id} has an unsupported verification type`);
      }
      if (verification.type === 'test' && !nonEmptyString(verification.command)) {
        fail('lifecycle_evidence/invalid_document', `task ${task.id} criterion ${criterion.id} has no recorded test command`);
      }
      if (verification.type === 'artifact_sha256' && (!nonEmptyString(verification.name) || !SHA256_RE.test(verification.sha256 ?? ''))) {
        fail('lifecycle_evidence/invalid_document', `task ${task.id} criterion ${criterion.id} has no valid artifact expectation`);
      }
      const gateId = lifecycleEvidenceCriterionId(task.id, criterion.id);
      const attempt = Number.isInteger(task.attempt) ? task.attempt : 0;
      const artifactsValid = isRecord(task.attemptArtifacts)
        && task.attemptArtifacts.attempt === task.attempt
        && task.attemptArtifacts.planRevision === doc.planRevision;
      const workerEntry = lastMatch(doc.evidence ?? [], (entry) => isRecord(entry)
        && entry.taskId === task.id && entry.criterionId === criterion.id
        && entry.attempt === task.attempt && entry.stale !== true
        && entry.phase !== 'review' && entry.source !== 'review');
      let recordedTest = null;
      let recordedArtifact = null;
      if (artifactsValid) {
        if (verification.type === 'test') {
          recordedTest = (task.attemptArtifacts.tests ?? []).find((item) => isRecord(item) && item.name === verification.name) ?? null;
        } else {
          recordedArtifact = (task.attemptArtifacts.artifacts ?? []).find((item) => isRecord(item) && item.name === verification.name) ?? null;
        }
      }
      let expectExitCode = 0;
      if (verification.type === 'test') {
        expectExitCode = verification.expectExitCode === undefined ? 0 : verification.expectExitCode;
      }
      metas.push({
        gateId, task, criterion, verification, type: verification.type,
        taskId: task.id, criterionId: criterion.id, taskAttempt: attempt,
        expectExitCode, workerEntry, recordedTest, recordedArtifact, artifactsValid,
      });
    }
  }
  return metas;
}

function planTimestamps(doc) {
  const revision = doc.planRevision;
  let planEvent = null;
  let dispatchEvent = null;
  for (const event of doc.events) {
    if (!isRecord(event) || event.planRevision !== revision) continue;
    if (event.type === 'run_planned' || event.type === 'plan_edited') {
      if (!planEvent || (Number(event.seq) || 0) > (Number(planEvent.seq) || 0)) planEvent = event;
    }
  }
  for (const event of doc.events) {
    if (!isRecord(event) || event.planRevision !== revision) continue;
    if (event.type !== 'task_dispatch_intent' && event.type !== 'review_dispatch_intent') continue;
    if (!dispatchEvent || (Number(event.seq) || 0) < (Number(dispatchEvent.seq) || 0)) dispatchEvent = event;
  }
  return {
    predeclaredAt: planEvent ? parseTime(planEvent.at) : null,
    dispatchAt: dispatchEvent ? parseTime(dispatchEvent.at) : null,
    planEvent: planEvent ? { seq: planEvent.seq ?? null, type: planEvent.type, at: planEvent.at ?? null } : null,
    dispatchEvent: dispatchEvent ? { seq: dispatchEvent.seq ?? null, type: dispatchEvent.type, at: dispatchEvent.at ?? null } : null,
  };
}

function reviewContext(doc) {
  const rs = doc.reviewState;
  const attempt = rs.attempt;
  const result = rs.lastResult;
  if (!isRecord(result) || result.attempt !== attempt || result.verdict !== 'pass' || result.criteriaSatisfied !== true) return null;
  const receipt = lastMatch(doc.receipts, (entry) => isRecord(entry)
    && entry.kind === 'prompt_outcome' && entry.phase === 'review'
    && entry.attempt === attempt && entry.accepted === true
    && entry.verdict === 'pass' && entry.criteriaSatisfied === true
    && entry.promptStatus === 'completed');
  if (!receipt || !nonEmptyString(receipt.reviewerIdentity)) return null;
  if (doc.review.identity !== receipt.reviewerIdentity) return null;
  if (nonEmptyString(doc.review.role) && nonEmptyString(receipt.reviewerRole) && receipt.reviewerRole !== doc.review.role) return null;
  const reviewedAt = parseTime(receipt.at);
  if (reviewedAt === null) return null;
  if (receipt.promptId !== rs.promptId) return null;
  return {
    attempt,
    reviewerIdentity: receipt.reviewerIdentity,
    reviewerRole: nonEmptyString(receipt.reviewerRole) ? receipt.reviewerRole : (nonEmptyString(doc.review.role) ? doc.review.role : null),
    reviewedAt,
    receiptId: receipt.id ?? null,
  };
}

function reviewEvidenceFor(doc, meta, reviewAttempt) {
  const entry = lastMatch(doc.evidence ?? [], (item) => isRecord(item)
    && item.phase === 'review' && item.source === 'review'
    && item.taskId === meta.taskId && item.criterionId === meta.criterionId
    && item.attempt === reviewAttempt && item.stale !== true);
  if (!entry || !isRecord(entry.observed)) return null;
  if (meta.type === 'test') {
    if (!Number.isInteger(entry.observed.exitCode)) return null;
    if (entry.observed.exitCode !== meta.expectExitCode) return null;
  } else if (entry.observed.sha256 !== meta.verification.sha256) return null;
  return entry;
}

function chooseTestVersion(meta, suppliedVersions) {
  const supplied = suppliedVersions.get(meta.gateId);
  if (supplied !== undefined) return { version: supplied, source: 'supplied' };
  if (meta.type === 'artifact_sha256') return { version: `expected-sha256:${meta.verification.sha256}`, source: 'expected-sha256' };
  const outputSha = meta.recordedTest?.outputSha256 ?? meta.workerEntry?.observed?.outputSha256;
  if (typeof outputSha === 'string' && SHA256_RE.test(outputSha)) {
    return { version: `recorded-output-sha256:${outputSha}`, source: 'recorded-output-sha256' };
  }
  const exitCode = meta.recordedTest?.exitCode ?? meta.workerEntry?.observed?.exitCode;
  if (Number.isInteger(exitCode)) return { version: `recorded-exit-code:${exitCode}`, source: 'recorded-exit-code' };
  return { version: LIFECYCLE_EVIDENCE_UNRECORDED_TEST_VERSION, source: 'unrecorded' };
}

function bindingFromDoc(doc, delivery, bindingFacts = {}) {
  const missing = [];
  const missingSet = new Set();
  const addMissing = (name) => { if (!missingSet.has(name)) { missingSet.add(name); missing.push(name); } };

  let sourceDigest = null;
  const sourceFacts = {
    kind: LIFECYCLE_EVIDENCE_SOURCE_DIGEST_KIND,
    runId: doc.runId ?? null,
    correlationId: doc.correlationId ?? null,
    planRevision: doc.planRevision ?? null,
    planDigest: doc.planDigest ?? null,
    goalDigest: doc.goalDigest ?? null,
    baseSha: delivery.baseSha ?? null,
    candidateSha: delivery.candidateSha ?? null,
    integratedSha: delivery.integratedSha ?? null,
    changedFiles: delivery.changedFiles,
  };
  const integration = isRecord(doc.integration) ? doc.integration : null;
  const bundle = Array.isArray(integration?.bundle)
    ? integration.bundle.filter((item) => isRecord(item) && nonEmptyString(item.name) && typeof item.sha256 === 'string')
      .map((item) => ({ name: item.name, sha256: item.sha256 })).sort((a, b) => compareStrings(a.name, b.name))
    : [];
  if (bundle.length > 0) sourceFacts.artifacts = bundle;
  const missingSource = ['runId', 'planDigest', 'goalDigest', 'baseSha', 'candidateSha', 'integratedSha']
    .filter((key) => !nonEmptyString(String(sourceFacts[key] ?? '')));
  if (missingSource.length > 0 || !delivery.verified) addMissing('binding.sourceDigest');
  else sourceDigest = sha256DigestOfValue(sourceFacts);

  // model: only facts actually echoed by the persisted worker/review outcome receipts.
  let model = null;
  const implementers = {};
  let modelMissing = false;
  for (const task of doc.tasks) {
    const receipt = lastMatch(doc.receipts, (entry) => isRecord(entry)
      && entry.kind === 'prompt_outcome' && entry.phase !== 'review'
      && entry.taskId === task.id && entry.attempt === task.attempt
      && entry.accepted === true && entry.promptStatus === 'completed');
    if (!receipt || !nonEmptyString(receipt.model)) { modelMissing = true; continue; }
    const entry = { model: receipt.model };
    if (nonEmptyString(receipt.provider)) entry.provider = receipt.provider;
    implementers[task.id] = entry;
  }
  const finalReview = reviewContext(doc);
  const reviewReceipt = lastMatch(doc.receipts, (entry) => isRecord(entry)
    && entry.kind === 'prompt_outcome' && entry.phase === 'review'
    && entry.attempt === doc.reviewState.attempt && entry.accepted === true
    && entry.verdict === 'pass' && entry.criteriaSatisfied === true && entry.promptStatus === 'completed');
  let reviewerModel = null;
  if (reviewReceipt && finalReview && nonEmptyString(reviewReceipt.model)) {
    reviewerModel = { model: reviewReceipt.model };
    if (nonEmptyString(reviewReceipt.provider)) reviewerModel.provider = reviewReceipt.provider;
  } else modelMissing = true;
  if (!modelMissing) model = { implementers, reviewer: reviewerModel };
  else addMissing('binding.model');

  // policy: the owner's live authorization grant must bind the current plan.
  let policy = null;
  const auth = isRecord(doc.authorization) ? doc.authorization : null;
  if (!auth || !nonEmptyString(auth.grantId) || !nonEmptyString(auth.mode)
    || auth.planRevision !== doc.planRevision || auth.planDigest !== doc.planDigest || auth.goalDigest !== doc.goalDigest
    || auth.revokedAt) {
    addMissing('binding.policy');
  } else {
    policy = {
      grantId: auth.grantId,
      authorizedBy: auth.authorizedBy ?? null,
      authorizedAt: auth.authorizedAt ?? null,
      mode: auth.mode,
      planRevision: auth.planRevision,
      planDigest: auth.planDigest,
      goalDigest: auth.goalDigest,
    };
  }

  // build: the exact integrated candidate/build facts and tested artifact hashes.
  let build = null;
  if (!delivery.verified || bundle.length === 0) addMissing('binding.build');
  else {
    build = {
      baseSha: delivery.baseSha,
      candidateSha: delivery.candidateSha,
      integratedSha: delivery.integratedSha,
      artifacts: bundle,
    };
  }

  // environment: scope + repository facts persisted on the run/integration.
  let environment = null;
  const environmentBase = {
    runId: doc.runId ?? null,
    correlationId: doc.correlationId ?? null,
    tenantId: doc.tenantId ?? null,
    projectId: doc.projectId ?? null,
    workspaceId: doc.workspaceId ?? null,
    repository: integration?.repository ?? null,
    targetBranch: integration?.targetBranch ?? null,
    targetRef: doc.delivery?.targetRef ?? null,
  };
  const environmentMissing = Object.keys(environmentBase).filter((key) => !nonEmptyString(String(environmentBase[key] ?? '')));
  if (environmentMissing.length > 0) addMissing('binding.environment');
  else {
    environment = { ...environmentBase };
    if (isRecord(doc.execution) && Object.keys(doc.execution).length > 0) {
      const execution = {};
      for (const key of ['repositoryId', 'branch', 'worktreeId', 'baseBranch']) {
        if (nonEmptyString(doc.execution[key])) execution[key] = doc.execution[key];
      }
      if (Object.keys(execution).length > 0) environment.execution = execution;
    }
  }

  let dependencies = null;
  if (bindingFacts.dependencies === undefined || bindingFacts.dependencies === null) addMissing('binding.dependencies');
  else dependencies = bindingFacts.dependencies;
  let dataset = null;
  if (bindingFacts.dataset === undefined || bindingFacts.dataset === null) addMissing('binding.dataset');
  else dataset = bindingFacts.dataset;

  const binding = missing.length === 0
    ? { sourceDigest, dependencies, model, dataset, policy, build, environment }
    : null;
  return { binding, missing };
}

const NOTES = Object.freeze([
  'The adapter maps persisted lifecycle records only; it does not execute tests, recompute git diffs, hash workspace files or authenticate actors.',
  'evidenceGate hashes and bindings are unkeyed SHA-256 tamper-evidence, not signatures or attestations.',
  'sourceDigest is an adapter-computed sha256 over the delivered run/candidate facts; it is not a git tree digest.',
  'Lifecycle does not persist dependency/dataset facts or negative-control runs; missing values block and are never defaulted.',
  'The gate test.version is an exact command-receipt token derived from the recorded test output when the caller does not supply a recorded tool version.',
  'User-authored text (goal, instructions, criteria statements, findings, titles, output) is not copied into this bundle.',
]);

const OPTION_KEYS = new Set([
  'now', 'clock', 'integrationState', 'gateId', 'maxAgeMs', 'declaredChangedFiles',
  'bindingFacts', 'currentBinding', 'testVersions', 'negativeControls',
]);
const BINDING_FIELD_SET = new Set([
  'sourceDigest', 'dependencies', 'model', 'dataset', 'policy', 'build', 'environment',
]);

function validateOptions(options) {
  if (options === undefined) options = {};
  if (!isRecord(options)) fail('lifecycle_evidence/invalid_options', 'options must be a plain object');
  for (const key of Object.keys(options)) {
    if (!OPTION_KEYS.has(key)) fail('lifecycle_evidence/invalid_options', `unsupported option: ${key}`);
  }
  return options;
}

function resolveNow(options) {
  let value;
  if (options.now !== undefined) value = options.now;
  else if (typeof options.clock === 'function') value = options.clock();
  else fail('lifecycle_evidence/missing_clock', 'An injected clock is required: pass options.now or options.clock()');
  const epoch = parseTime(value);
  if (epoch === null) fail('lifecycle_evidence/invalid_clock', 'options.now / options.clock() must be a parseable timestamp');
  return epoch;
}

function compileNegativeControls(raw, metas) {
  const byCriterion = new Map();
  if (raw === undefined || raw === null) return byCriterion;
  if (!Array.isArray(raw)) fail('lifecycle_evidence/invalid_negative_controls', 'options.negativeControls must be an array');
  const known = new Set(metas.map((meta) => meta.gateId));
  for (const item of raw) {
    if (!isRecord(item)) fail('lifecycle_evidence/invalid_negative_controls', 'each negative control must be an object');
    if (!nonEmptyString(item.criterionId) || !known.has(item.criterionId)) {
      fail('lifecycle_evidence/invalid_negative_controls', `negative control references unknown criterion "${String(item.criterionId ?? '')}"`);
    }
    if (!nonEmptyString(item.id) || !nonEmptyString(item.command) || !nonEmptyString(item.version)) {
      fail('lifecycle_evidence/invalid_negative_controls', `negative control ${String(item.id ?? '')} needs id, command and version`);
    }
    if (typeof item.outcome !== 'string' || !['passed', 'failed', 'skipped', 'flaky', 'unsupported', 'missing'].includes(item.outcome)) {
      fail('lifecycle_evidence/invalid_negative_controls', `negative control ${item.id} has an invalid outcome`);
    }
    if (item.observedAt !== undefined && item.observedAt !== null && parseTime(item.observedAt) === null) {
      fail('lifecycle_evidence/invalid_negative_controls', `negative control ${item.id} has an invalid observedAt`);
    }
    if (item.exitCode !== undefined && item.exitCode !== null && (typeof item.exitCode !== 'number' || !Number.isFinite(item.exitCode))) {
      fail('lifecycle_evidence/invalid_negative_controls', `negative control ${item.id} has an invalid exitCode`);
    }
    const list = byCriterion.get(item.criterionId) ?? [];
    list.push(item);
    byCriterion.set(item.criterionId, list);
  }
  return byCriterion;
}

function compileTestVersions(raw, metas) {
  const out = new Map();
  if (raw === undefined || raw === null) return out;
  if (!isRecord(raw)) fail('lifecycle_evidence/invalid_test_versions', 'options.testVersions must be an object keyed by gate criterion id');
  const known = new Set(metas.map((meta) => meta.gateId));
  for (const [id, value] of Object.entries(raw)) {
    if (!known.has(id)) fail('lifecycle_evidence/invalid_test_versions', `testVersions references unknown criterion "${id}"`);
    if (!nonEmptyString(value)) fail('lifecycle_evidence/invalid_test_versions', `testVersions["${id}"] must be a non-empty string`);
    out.set(id, String(value).trim());
  }
  return out;
}

function compileBindingFacts(raw) {
  if (raw === undefined || raw === null) return {};
  if (!isRecord(raw)) fail('lifecycle_evidence/invalid_binding_facts', 'options.bindingFacts must be an object');
  for (const key of Object.keys(raw)) {
    if (key !== 'dependencies' && key !== 'dataset') {
      fail('lifecycle_evidence/invalid_binding_facts', `unsupported bindingFacts field: ${key}`);
    }
  }
  return raw;
}

function compileCurrentBinding(raw) {
  if (raw === undefined || raw === null) return {};
  if (!isRecord(raw)) fail('lifecycle_evidence/invalid_current_binding', 'options.currentBinding must be an object');
  for (const key of Object.keys(raw)) {
    if (!BINDING_FIELD_SET.has(key)) fail('lifecycle_evidence/invalid_current_binding', `unsupported currentBinding field: ${key}`);
  }
  return raw;
}

function deliveryBlocker(code) {
  return {
    code,
    severity: 'blocker',
    scope: 'delivery',
    reason: `Persisted lifecycle delivery could not be verified: ${code}.`,
    remedy: 'Complete the owner lifecycle integration on the exact delivered candidate with every integrated check passing, then re-evaluate the persisted records.',
  };
}

function makeProvenance({ doc, metas, timestamps, delivery, bindingMissing, declaredSource, versionSources, negativeControlCount, integrationStateSupplied, previousPlanError }) {
  return {
    schema: LIFECYCLE_EVIDENCE_PROVENANCE_SCHEMA,
    runId: doc.runId ?? null,
    lifecycleStatus: doc.status ?? null,
    planRevision: doc.planRevision ?? null,
    planDigest: doc.planDigest ?? null,
    goalDigest: doc.goalDigest ?? null,
    predeclaration: timestamps?.planEvent ?? null,
    dispatch: timestamps?.dispatchEvent ?? null,
    criterionCount: metas.length,
    testCriterionCount: metas.filter((meta) => meta.type === 'test').length,
    artifactCriterionCount: metas.filter((meta) => meta.type === 'artifact_sha256').length,
    delivery: {
      verified: delivery?.verified === true,
      reasons: delivery?.reasons ?? [],
      candidateId: delivery?.candidateId ?? null,
      candidateSha: delivery?.candidateSha ?? null,
      baseSha: delivery?.baseSha ?? null,
      integratedSha: delivery?.integratedSha ?? null,
      changedFiles: delivery?.changedFiles ?? [],
      checkCount: delivery?.checks?.length ?? 0,
      integrationStateSupplied: delivery?.integrationStateSupplied === true || integrationStateSupplied === true,
    },
    binding: {
      derivedFields: ['sourceDigest', 'model', 'policy', 'build', 'environment'],
      suppliedFields: ['dependencies', 'dataset'],
      missing: bindingMissing ?? [],
    },
    declaredChangedFilesSource: declaredSource ?? 'missing',
    testVersionSources: versionSources ?? {},
    negativeControlCount: negativeControlCount ?? 0,
    ...(previousPlanError ? { previousPlanError } : {}),
  };
}

/**
 * Pure read-only mapping + evaluation. Returns a deeply frozen bundle.
 *
 * @param {object} lifecycleDoc persisted shall.v7Lifecycle.run.v1 document
 * @param {object} [options] see the handoff doc; now|clock is required
 */
export function evaluateLifecycleEvidenceGate(lifecycleDoc, options = {}) {
  const doc = assertLifecycleDoc(lifecycleDoc);
  const opts = validateOptions(options);
  const now = resolveNow(opts);
  const state = opts.integrationState === undefined || opts.integrationState === null
    ? null
    : assertIntegrationState(opts.integrationState);

  const gateId = opts.gateId === undefined ? `lifecycle-evidence:${doc.runId}` : opts.gateId;
  const maxAgeMs = opts.maxAgeMs === undefined ? LIFECYCLE_EVIDENCE_DEFAULT_MAX_AGE_MS : opts.maxAgeMs;
  if (!nonEmptyString(gateId)) fail('lifecycle_evidence/invalid_options', 'options.gateId must be a non-empty string');
  if (!Number.isSafeInteger(maxAgeMs) || maxAgeMs <= 0) fail('lifecycle_evidence/invalid_options', 'options.maxAgeMs must be a positive safe integer');

  const metas = criterionMetas(doc);
  const timestamps = planTimestamps(doc);
  const delivery = verifyLifecycleEvidenceDelivery(doc, state);
  const bindingFacts = compileBindingFacts(opts.bindingFacts);
  const currentOverride = compileCurrentBinding(opts.currentBinding);
  const testVersions = compileTestVersions(opts.testVersions, metas);
  const negativeControls = compileNegativeControls(opts.negativeControls, metas);

  const adapterBlockers = [];
  const missingFacts = [];
  const missingSet = new Set();
  const addMissing = (name) => { if (!missingSet.has(name)) { missingSet.add(name); missingFacts.push(name); } };
  const addAdapterBlocker = (blocker) => adapterBlockers.push(blocker);

  if (metas.length === 0) {
    addAdapterBlocker({
      code: 'no_acceptance_criteria', severity: 'blocker', scope: 'gate',
      reason: 'The persisted lifecycle run has no predeclared acceptance criteria to map.',
      remedy: 'Create a lifecycle plan with at least one acceptance criterion and rerun the gate.',
    });
  }
  if (timestamps.predeclaredAt === null) {
    addAdapterBlocker({
      code: 'predeclaration_event_missing', severity: 'blocker', scope: 'gate',
      reason: 'No persisted run_planned / plan_edited event carries the current planRevision timestamp.',
      remedy: 'Use a persisted lifecycle run whose current plan revision has its predeclaration event.',
    });
  }
  if (timestamps.dispatchAt === null) {
    addAdapterBlocker({
      code: 'dispatch_event_missing', severity: 'blocker', scope: 'gate',
      reason: 'No persisted task_dispatch_intent / review_dispatch_intent event exists for the current planRevision.',
      remedy: 'Dispatch the predeclared plan at least once before evaluating it.',
    });
  }
  if (timestamps.predeclaredAt !== null && timestamps.dispatchAt !== null
    && !(timestamps.predeclaredAt < timestamps.dispatchAt)) {
    addAdapterBlocker({
      code: 'criteria_not_predeclared_before_dispatch', severity: 'blocker', scope: 'gate',
      reason: 'The persisted plan revision timestamp is not strictly before its first dispatch timestamp.',
      remedy: 'Predeclare the acceptance criteria before dispatching the run.',
    });
  }

  if (!delivery.verified) {
    for (const code of delivery.reasons) addAdapterBlocker(deliveryBlocker(code));
  }

  let bindingResult = { binding: null, missing: [] };
  if (delivery.verified) {
    bindingResult = bindingFromDoc(doc, delivery, bindingFacts);
    for (const fact of bindingResult.missing) {
      addMissing(fact);
      addAdapterBlocker({
        code: 'binding_fact_missing', severity: 'blocker', scope: 'gate',
        reason: `Required exact binding fact is missing: ${fact}.`,
        remedy: fact === 'binding.dependencies' || fact === 'binding.dataset'
          ? `Supply the recorded ${fact.split('.')[1]} fact in options.bindingFacts; the adapter never invents it.`
          : 'Use a delivered lifecycle run whose recorded evidence/authorization fields provide this binding fact.',
      });
    }
  }

  const versionSources = {};
  for (const meta of metas) {
    const chosen = chooseTestVersion(meta, testVersions);
    meta.version = chosen.version;
    meta.versionSource = chosen.source;
    versionSources[chosen.source] = (versionSources[chosen.source] ?? 0) + 1;
  }

  let negativeControlCount = 0;
  for (const meta of metas) {
    const list = negativeControls.get(meta.gateId) ?? [];
    meta.negativeControls = list;
    negativeControlCount += list.length;
    if (list.length === 0) {
      addMissing(`negativeControls:${meta.gateId}`);
      addAdapterBlocker({
        code: 'negative_control_required', severity: 'blocker', scope: 'criterion', criterionId: meta.gateId,
        reason: `No recorded negative-control run was supplied for criterion "${meta.gateId}".`,
        remedy: 'Record a negative control that declares command+version and actually fails (outcome "failed"), then supply it in options.negativeControls. Negative controls are mandatory for every criterion.',
      });
    }
  }

  let declaredChangedFiles;
  let declaredSource;
  if (opts.declaredChangedFiles !== undefined) {
    declaredChangedFiles = opts.declaredChangedFiles;
    declaredSource = 'option';
  } else {
    const names = new Set();
    for (const meta of metas) if (meta.type === 'artifact_sha256') names.add(meta.verification.name);
    declaredChangedFiles = [...names].sort(compareStrings);
    declaredSource = 'artifact_criteria';
  }

  const auditProvenance = (extra = {}) => makeProvenance({
    doc, metas, timestamps, delivery,
    bindingMissing: bindingResult.missing,
    declaredSource,
    versionSources,
    negativeControlCount,
    integrationStateSupplied: Boolean(state),
    ...extra,
  });

  if (adapterBlockers.length > 0) {
    return deepFreeze({
      schema: LIFECYCLE_EVIDENCE_ADAPTER_SCHEMA,
      version: LIFECYCLE_EVIDENCE_ADAPTER_VERSION,
      readOnly: true,
      autoApply: false,
      runId: doc.runId,
      gateId,
      evaluatedAt: now,
      verdict: 'blocked',
      gateVerdict: null,
      report: null,
      plan: null,
      candidate: null,
      input: null,
      binding: bindingResult.binding,
      currentBinding: null,
      blockers: adapterBlockers,
      adapterBlockers,
      missingFacts,
      provenance: auditProvenance(),
      notes: NOTES,
    });
  }

  const binding = bindingResult.binding;
  const currentBinding = { ...binding, ...currentOverride };
  for (const field of BINDING_FIELD_SET) {
    if (currentBinding[field] === undefined || currentBinding[field] === null) {
      fail('lifecycle_evidence/invalid_current_binding', `currentBinding.${field} is required`);
    }
  }

  // Plan: criteria come from the persisted acceptance criteria; predeclaredAt
  // is the persisted plan revision event, dispatchAt its first dispatch event.
  const planCriteria = metas.map((meta) => {
    const isTest = meta.type === 'test';
    const base = {
      id: meta.gateId,
      title: `Lifecycle ${meta.type === 'test' ? 'test' : 'artifact'} criterion ${meta.criterionId} of task ${meta.taskId}`,
      domain: 'correctness',
      risk: 'high',
      mandatory: true,
      weight: 1,
      threshold: isTest
        ? { metric: 'exit_code', comparator: 'eq', value: meta.expectExitCode }
        : { metric: 'artifact_sha256_match', comparator: 'eq', value: 1 },
      test: isTest
        ? { command: normalizeCommandText(meta.verification.command), version: meta.version }
        : { command: `artifact-sha256:${meta.verification.name}`, version: meta.version },
      negativeControls: meta.negativeControls.map((control) => ({
        id: control.id, command: control.command, version: control.version,
      })),
    };
    return base;
  });

  const plan = predeclareEvidencePlan({
    gateId,
    dispatchAt: timestamps.dispatchAt,
    maxAgeMs,
    requiredDomains: ['correctness'],
    declaredChangedFiles,
    criteria: planCriteria,
  }, { now: timestamps.predeclaredAt });

  const checksByName = new Map(delivery.checks.map((check) => [check.name, check.passed]));
  const bundleByName = new Map();
  if (isRecord(doc.integration) && Array.isArray(doc.integration.bundle)) {
    for (const item of doc.integration.bundle) {
      if (isRecord(item) && nonEmptyString(item.name)) bundleByName.set(item.name, item.sha256 ?? null);
    }
  }

  const evidence = [];
  for (const meta of metas) {
    const entry = meta.workerEntry;
    if (!entry || !isRecord(entry.observed)) continue;
    const observedAt = parseTime(entry.at);
    if (observedAt === null) continue;
    let outcome;
    let metrics;
    let test;
    let integrated;
    if (meta.type === 'test') {
      if (!meta.recordedTest || !Number.isInteger(meta.recordedTest.exitCode)) continue;
      const receiptExit = meta.recordedTest.exitCode;
      const evidenceExit = entry.observed.exitCode;
      if (!Number.isInteger(evidenceExit)) continue;
      const consistent = receiptExit === evidenceExit;
      outcome = consistent && receiptExit === meta.expectExitCode ? 'passed' : 'failed';
      const checkName = `criterion:${doc.runId}:${meta.taskId}:${meta.criterionId}`;
      const checkPassed = checksByName.get(checkName);
      if (checkPassed === undefined) integrated = false;
      else {
        integrated = true;
        if (checkPassed !== true) outcome = 'failed';
      }
      metrics = { exit_code: receiptExit };
      const actualCommand = nonEmptyString(meta.recordedTest.command)
        ? normalizeCommandText(meta.recordedTest.command)
        : normalizeCommandText(meta.verification.command);
      test = { command: actualCommand, version: meta.version };
    } else {
      if (!meta.recordedArtifact || typeof entry.observed.sha256 !== 'string') continue;
      const observedSha = entry.observed.sha256;
      const receiptSha = meta.recordedArtifact.sha256;
      if (typeof receiptSha !== 'string') continue;
      const consistent = observedSha === receiptSha;
      const match = consistent && receiptSha === meta.verification.sha256;
      outcome = match ? 'passed' : 'failed';
      metrics = { artifact_sha256_match: observedSha === meta.verification.sha256 ? 1 : 0 };
      test = {
        command: `artifact-sha256:${meta.verification.name}`,
        version: meta.version,
      };
      integrated = bundleByName.get(meta.verification.name) === meta.verification.sha256;
    }
    const record = {
      id: `lifecycle-evidence:${meta.taskId}:${meta.criterionId}:${meta.taskAttempt}`,
      criterionId: meta.gateId,
      implementerId: meta.task.identity,
      outcome,
      observedAt: entry.at,
      binding,
      test,
      metrics,
      negativeControls: meta.negativeControls.map((control) => {
        const result = {
          id: control.id,
          command: control.command,
          version: control.version,
          outcome: control.outcome,
        };
        if (control.observedAt !== undefined && control.observedAt !== null) result.observedAt = control.observedAt;
        if (control.exitCode !== undefined && control.exitCode !== null) result.exitCode = control.exitCode;
        return result;
      }),
      integrated,
    };
    if (integrated) record.integrationId = delivery.candidateId;
    if (nonEmptyString(entry.id)) record.evidenceRef = String(entry.id).slice(0, 2000);
    record.notes = `lifecycle worker evidence; task ${meta.taskId}; criterion ${meta.criterionId}; attempt ${meta.taskAttempt}; ${meta.type}`;
    evidence.push(record);
  }

  const review = reviewContext(doc);
  const reviews = [];
  if (review) {
    for (const meta of metas) {
      const record = evidence.find((item) => item.criterionId === meta.gateId);
      if (!record) continue;
      if (!reviewEvidenceFor(doc, meta, review.attempt)) continue;
      const reviewedAt = review.reviewedAt;
      const evidenceDigest = digestEvidenceRecord(record);
      reviews.push({
        id: `lifecycle-review:${meta.taskId}:${meta.criterionId}:${review.attempt}`,
        reviewerId: review.reviewerIdentity,
        criterionId: meta.gateId,
        evidenceId: record.id,
        evidenceDigest,
        candidateDigest: currentBinding.sourceDigest,
        verdict: 'approved',
        reviewedAt: new Date(reviewedAt).toISOString(),
        notes: `lifecycle independent review; attempt ${review.attempt}; role ${review.reviewerRole ?? 'unknown'}`,
      });
    }
  }

  if (review) {
    const implementerIdentities = new Set();
    for (const task of doc.tasks) {
      implementerIdentities.add(normalizeIdentity(task.identity));
      if (nonEmptyString(task.role)) implementerIdentities.add(normalizeIdentity(task.role));
    }
    if (implementerIdentities.has(normalizeIdentity(review.reviewerIdentity))) {
      addAdapterBlocker({
        code: 'reviewer_not_independent', severity: 'blocker', scope: 'gate',
        reason: `The recorded reviewer identity "${review.reviewerIdentity}" collides with an implementing identity or role.`,
        remedy: 'Run the independent review with an identity and role distinct from every implementer and re-record its evidence receipt.',
      });
    }
  }

  const candidate = {
    id: delivery.candidateId,
    sourceDigest: currentBinding.sourceDigest,
    integrated: true,
    integrationId: delivery.candidateId,
    actualChangedFiles: delivery.changedFiles,
  };

  const input = { plan, evidence, reviews, waivers: [], candidate, currentBinding };
  const report = evaluateEvidenceGate(input, { now });

  const verdict = report.verdict === 'pass' && adapterBlockers.length === 0 ? 'pass' : 'blocked';
  const blockers = [...adapterBlockers, ...report.blockers];

  return deepFreeze({
    schema: LIFECYCLE_EVIDENCE_ADAPTER_SCHEMA,
    version: LIFECYCLE_EVIDENCE_ADAPTER_VERSION,
    readOnly: true,
    autoApply: false,
    runId: doc.runId,
    gateId,
    evaluatedAt: now,
    verdict,
    gateVerdict: report.verdict,
    report,
    input,
    plan,
    candidate,
    binding,
    currentBinding,
    blockers,
    adapterBlockers,
    missingFacts,
    provenance: auditProvenance(),
    notes: NOTES,
  });
}

/**
 * Expose the mapped gate input without evaluating it. Returns `input: null`
 * when required facts are missing (use `evaluateLifecycleEvidenceGate` for
 * the full blocked bundle). The returned object is deep-frozen.
 */
export function mapLifecycleEvidenceGateInput(lifecycleDoc, options = {}) {
  const bundle = evaluateLifecycleEvidenceGate(lifecycleDoc, options);
  if (!bundle.report) {
    return deepFreeze({
      schema: LIFECYCLE_EVIDENCE_ADAPTER_SCHEMA,
      version: LIFECYCLE_EVIDENCE_ADAPTER_VERSION,
      readOnly: true,
      runId: bundle.runId,
      gateId: bundle.gateId,
      input: null,
      missingFacts: bundle.missingFacts,
      blockers: bundle.blockers,
      provenance: bundle.provenance,
    });
  }
  return deepFreeze({
    schema: LIFECYCLE_EVIDENCE_ADAPTER_SCHEMA,
    version: LIFECYCLE_EVIDENCE_ADAPTER_VERSION,
    readOnly: true,
    runId: bundle.runId,
    gateId: bundle.gateId,
    input: bundle.input,
    missingFacts: bundle.missingFacts,
    blockers: bundle.blockers,
    provenance: bundle.provenance,
  });
}

/** Read the two persisted sources with read-only SELECTs. */
export function loadLifecycleEvidenceSources(db, runId) {
  if (!db || typeof db.prepare !== 'function') {
    fail('lifecycle_evidence/invalid_db', 'loadLifecycleEvidenceSources requires a SQLite database handle');
  }
  if (!nonEmptyString(runId) || runId.includes('\u0000')) {
    fail('lifecycle_evidence/invalid_run_id', 'runId must be a non-empty string');
  }
  let runRow;
  try {
    runRow = db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(`${LIFECYCLE_EVIDENCE_LIFECYCLE_KEY_PREFIX}${runId}`) ?? null;
  } catch (error) {
    fail('lifecycle_evidence/state_unreadable', `lifecycle state could not be read: ${error?.message ?? error}`);
  }
  if (!runRow) fail('lifecycle_evidence/run_not_found', `lifecycle run ${runId} was not found`);
  let lifecycleDoc;
  try { lifecycleDoc = JSON.parse(runRow.value_json); }
  catch { fail('lifecycle_evidence/invalid_json', 'persisted lifecycle state is not valid JSON'); }
  let integrationState = null;
  try {
    const row = db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(LIFECYCLE_EVIDENCE_INTEGRATION_SETTINGS_KEY) ?? null;
    if (row) integrationState = JSON.parse(row.value_json);
  } catch {
    integrationState = null;
  }
  return deepFreeze({
    schema: 'shall.lifecycleEvidenceAdapter.sources.v1',
    runId,
    lifecycleDoc,
    integrationState,
  });
}

/** Open SQLite readOnly:true, load the run + integration state, evaluate, close. */
export function evaluateLifecycleEvidenceFromSqlite(dbPath, runId, options = {}) {
  if (!nonEmptyString(dbPath)) fail('lifecycle_evidence/invalid_db_path', 'dbPath must be a non-empty string');
  let db;
  try { db = new DatabaseSync(dbPath, { readOnly: true }); }
  catch (error) { fail('lifecycle_evidence/db_open_failed', `could not open the SQLite store read-only: ${error?.message ?? error}`); }
  try {
    const sources = loadLifecycleEvidenceSources(db, runId);
    return evaluateLifecycleEvidenceGate(sources.lifecycleDoc, {
      ...options,
      integrationState: sources.integrationState,
    });
  } finally {
    try { db.close(); } catch { /* best effort */ }
  }
}

// ---------------------------------------------------------------------------
// IMM-02 — persisted evidence-gate options for the lifecycle delivery gate.
//
// The lifecycle run document records WHAT happened; the pure gate still needs
// recorded facts the runtime never invents (dependency/dataset binding facts,
// negative-control runs, supplier-recorded test versions, an explicit current
// binding override). Those per-run facts live in ONE existing
// workforce_settings KV row:
//
//   key   v7.lifecycle.evidenceGate.options.<runId>
//   value { schema, version, runId, options }
//
// The time (now/clock) and the persisted integration state are NEVER taken
// from this row: the runtime injects its own clock and reads the integration
// state itself. The row is an input to the same pure derive/evaluate path,
// not a verdict and not an authority bypass. A locally writable row can lie
// about supplied facts exactly as any other locally supplied evidence can.
// ---------------------------------------------------------------------------
export const LIFECYCLE_EVIDENCE_GATE_OPTIONS_SCHEMA = 'shall.lifecycleEvidenceGate.options.v1';
export const LIFECYCLE_EVIDENCE_GATE_OPTIONS_VERSION = 1;
export const LIFECYCLE_EVIDENCE_GATE_OPTIONS_KEY_PREFIX = 'v7.lifecycle.evidenceGate.options.';
export const LIFECYCLE_EVIDENCE_GATE_PERSISTED_OPTION_KEYS = Object.freeze([
  'gateId', 'maxAgeMs', 'declaredChangedFiles', 'bindingFacts', 'currentBinding', 'testVersions', 'negativeControls',
]);

export function lifecycleEvidenceGateOptionsKey(runId) {
  if (!nonEmptyString(runId)) fail('lifecycle_evidence/invalid_run_id', 'runId must be a non-empty string');
  return `${LIFECYCLE_EVIDENCE_GATE_OPTIONS_KEY_PREFIX}${runId}`;
}

/**
 * Persist the owner-recorded per-run gate inputs (upsert into the existing
 * workforce_settings table). Only the non-time input options are accepted.
 */
export function writeLifecycleEvidenceGateOptions(db, runId, options, { now } = {}) {
  if (!db || typeof db.prepare !== 'function') {
    fail('lifecycle_evidence/invalid_db', 'writeLifecycleEvidenceGateOptions requires a SQLite database handle');
  }
  const key = lifecycleEvidenceGateOptionsKey(runId);
  if (!isRecord(options)) fail('lifecycle_evidence/invalid_options', 'options must be a plain object');
  for (const key_ of Object.keys(options)) {
    if (key_ === 'now' || key_ === 'clock' || key_ === 'integrationState') {
      fail('lifecycle_evidence/invalid_options', `option ${key_} cannot be persisted: the runtime injects it`);
    }
    if (!LIFECYCLE_EVIDENCE_GATE_PERSISTED_OPTION_KEYS.includes(key_)) {
      fail('lifecycle_evidence/invalid_options', `unsupported persisted option: ${key_}`);
    }
  }
  validateOptions({ ...options, now: 0 });
  // No wall-clock call in this module: without an injected `now` the store's
  // own timestamp expression supplies updated_at.
  let atIso;
  const atMs = parseTime(now);
  if (atMs !== null) atIso = new Date(atMs).toISOString();
  else {
    try { atIso = db.prepare("SELECT strftime('%Y-%m-%dT%H:%M:%fZ','now') AS at").get()?.at ?? '1970-01-01T00:00:00.000Z'; }
    catch { atIso = '1970-01-01T00:00:00.000Z'; }
  }
  const record = {
    schema: LIFECYCLE_EVIDENCE_GATE_OPTIONS_SCHEMA,
    version: LIFECYCLE_EVIDENCE_GATE_OPTIONS_VERSION,
    runId,
    options,
  };
  db.prepare(`INSERT INTO workforce_settings (key, value_json, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`)
    .run(key, JSON.stringify(record), atIso);
  return { key, updatedAt: atIso };
}

/** Read the persisted per-run gate inputs (read-only SELECT). */
export function readLifecycleEvidenceGateOptions(db, runId) {
  if (!db || typeof db.prepare !== 'function') {
    fail('lifecycle_evidence/invalid_db', 'readLifecycleEvidenceGateOptions requires a SQLite database handle');
  }
  const key = lifecycleEvidenceGateOptionsKey(runId);
  let row = null;
  try { row = db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(key) ?? null; }
  catch { return { found: false, options: null, corrupt: false, unavailable: true }; }
  if (!row) return { found: false, options: null, corrupt: false };
  try {
    const record = JSON.parse(row.value_json);
    if (!isRecord(record) || record.schema !== LIFECYCLE_EVIDENCE_GATE_OPTIONS_SCHEMA
      || record.version !== LIFECYCLE_EVIDENCE_GATE_OPTIONS_VERSION || record.runId !== runId
      || !isRecord(record.options)) {
      return { found: true, options: null, corrupt: true, reason: 'invalid_options_document' };
    }
    for (const optionKey of Object.keys(record.options)) {
      if (!LIFECYCLE_EVIDENCE_GATE_PERSISTED_OPTION_KEYS.includes(optionKey)) {
        return { found: true, options: null, corrupt: true, reason: 'unsupported_persisted_option' };
      }
    }
    return { found: true, options: record.options, corrupt: false };
  } catch {
    return { found: true, options: null, corrupt: true, reason: 'invalid_json' };
  }
}
