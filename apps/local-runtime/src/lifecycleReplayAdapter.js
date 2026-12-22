// V7.1 P1-08 / P0-08 — read-only lifecycle -> executionReplay adapter.
//
// The lifecycle runtime persists one run document
// (`shall.v7Lifecycle.run.v1`) in workforce_settings with an append-only event
// ledger and prompt-outcome receipts.  The pure replay core expects a slightly
// different event/receipt envelope.  This module maps the persisted lifecycle
// shape into that envelope and calls buildExecutionReplay; it owns no
// authority beyond that pure mapping.
//
// Hard boundaries:
//   - pure mapping: the lifecycle document and integration state are only read;
//     every output array/record is newly constructed and the replay DTO is
//     built by the pure executionReplay core.
//   - the optional SQLite loader opens the database readOnly:true and only
//     SELECTs workforce_settings.  It never uses the live lifecycle runtime,
//     never writes, and never consumes an approval or budget.
//   - a successful delivery is confirmed ONLY when an integration_delivered
//     event is backed by the persisted lifecycle delivery record with
//     verifiedRefSha === integratedSha (checked again by
//     verifyLifecycleReplayDelivery on the DTO).  doc.status alone is not proof.
//   - source receipts are attached to the specific outcome events they confirm
//     (a prompt outcome can support more than one success claim in the replay
//     model, e.g. task_evidence_recorded + task_evidence_matched); derived
//     receipt ids keep the source receipt id in refs.sourceReceiptId.

import { DatabaseSync } from 'node:sqlite';
import {
  EXECUTION_REPLAY_CAPABILITIES,
  EXECUTION_REPLAY_SCHEMA,
  EXECUTION_REPLAY_STATUS_TRANSITIONS,
  buildExecutionReplay,
} from '../../../packages/shall-product/src/executionReplay.js';

export const LIFECYCLE_REPLAY_ADAPTER_SCHEMA = 'shall.lifecycleReplayAdapter.v1';
export const LIFECYCLE_REPLAY_ADAPTER_VERSION = 1;
export const LIFECYCLE_REPLAY_LIFECYCLE_SCHEMA = 'shall.v7Lifecycle.run.v1';
export const LIFECYCLE_REPLAY_LIFECYCLE_KEY_PREFIX = 'v7.lifecycle.run.';
export const LIFECYCLE_REPLAY_INTEGRATION_SETTINGS_KEY = 'v7.lifecycle.integration.state';
export const LIFECYCLE_REPLAY_CAPABILITIES = EXECUTION_REPLAY_CAPABILITIES;

/**
 * Lifecycle dispatch/intent event types whose persisted position is before the
 * replay core's canonical prerequisite stage.  Mapping only changes the stage
 * class; the persisted type is kept in refs.originalType.
 *
 *   task_dispatch_intent   is persisted before `run_started`; as `claim` it is
 *                          the claim intent for the task.
 *   review_dispatch_intent is the start of the independent review stage.
 *   integration_integrating is emitted by the integration adapter but is not in
 *                          the replay core's event catalogue; it is an
 *                          `integration` stage event.
 */
export const LIFECYCLE_REPLAY_EVENT_TYPE_REMAP = Object.freeze({
  task_dispatch_intent: 'claim',
  review_dispatch_intent: 'review',
  integration_integrating: 'integration',
});

const COMMIT_SHA_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const ARTIFACT_SHA_RE = /^[0-9a-f]{64}$/;

const EVENT_REF_KEYS = Object.freeze([
  'promptId', 'phase', 'planRevision', 'goalDigest', 'planDigest', 'grantId',
  'authorizedBy', 'mode', 'confirmed', 'candidateId', 'candidateSha', 'submittedSha',
  'baseSha', 'previousBaseSha', 'integratedSha', 'verifiedRefSha', 'targetRef',
  'targetBranch', 'repository', 'writerId', 'checks', 'changedFiles', 'failedChecks',
  'conflicts', 'tests', 'artifacts', 'criteriaSatisfied', 'satisfied', 'unmet',
  'evidenceDigest', 'outputDigest', 'promptDigest', 'findings', 'findingIds',
  'failingTaskIds', 'next', 'correctionsUsed', 'maxCorrections', 'criteriaCount',
  'reviewerRole', 'reviewerIdentity', 'prDraftStatus', 'integrationPerformed',
  'requiresNewAuthorization', 'staleEvidenceCount', 'invalidatedAuthorization',
  'firstTaskId', 'taskCount', 'errorCode', 'outcomeStatus', 'schedulerAttempt',
  'previousOwner', 'workerOwner', 'leaseOwner', 'leaseExpiresAt', 'rereview',
  'code', 'reason', 'field', 'expected', 'declared', 'promptStatus', 'statusAfter',
  'cancelling', 'unresolvedPrompts', 'requeued', 'rejected', 'ownerDecision',
]);

/** Outcome events that a lifecycle prompt receipt can support. */
const OUTCOME_EVENT_TYPES = new Set([
  'task_evidence_recorded', 'task_evidence_matched', 'task_evidence_incomplete',
  'task_outcome_failed', 'review_passed', 'ready_for_integration', 'review_defect',
  'review_pass_blocked_by_policy', 'self_review_refused', 'evidence_rejected',
  'outcome_recorded_after_stop',
]);
const REVIEW_OUTCOME_TYPES = new Set([
  'review_passed', 'ready_for_integration', 'review_defect',
  'review_pass_blocked_by_policy', 'self_review_refused',
]);
const RECEIPT_SUCCESS_STATUSES = new Set([
  'succeeded', 'success', 'completed', 'complete', 'ok', 'confirmed', 'accepted',
  'done', 'verified',
]);

export class LifecycleReplayAdapterError extends Error {
  constructor(code, message) {
    super(message ?? code);
    this.name = 'LifecycleReplayAdapterError';
    this.code = code;
  }
}

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const hasOwn = (value, key) => Object.prototype.hasOwnProperty.call(value, key);

function cloneJson(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

function isIntegrationEventType(type) {
  return typeof type === 'string' && type.startsWith('integration_');
}

function assertLifecycleDoc(lifecycleDoc) {
  if (!isRecord(lifecycleDoc)) {
    throw new LifecycleReplayAdapterError('lifecycle_replay/invalid_lifecycle_doc', 'lifecycleDoc must be a plain object');
  }
  if (lifecycleDoc.schema !== LIFECYCLE_REPLAY_LIFECYCLE_SCHEMA) {
    throw new LifecycleReplayAdapterError('lifecycle_replay/unsupported_lifecycle_schema', 'lifecycleDoc.schema must be shall.v7Lifecycle.run.v1');
  }
  if (typeof lifecycleDoc.runId !== 'string' || !lifecycleDoc.runId.trim()) {
    throw new LifecycleReplayAdapterError('lifecycle_replay/invalid_run_id', 'lifecycleDoc.runId must be a non-empty string');
  }
  if (!Array.isArray(lifecycleDoc.events) || !Array.isArray(lifecycleDoc.receipts)) {
    throw new LifecycleReplayAdapterError('lifecycle_replay/invalid_lifecycle_doc', 'lifecycleDoc.events and lifecycleDoc.receipts must be arrays');
  }
  if (lifecycleDoc.correlationId !== undefined && lifecycleDoc.correlationId !== null && typeof lifecycleDoc.correlationId !== 'string') {
    throw new LifecycleReplayAdapterError('lifecycle_replay/invalid_lifecycle_doc', 'lifecycleDoc.correlationId must be a string when present');
  }
}

function assertOptions(options) {
  if (options === undefined || options === null) return {};
  if (!isRecord(options)) {
    throw new LifecycleReplayAdapterError('lifecycle_replay/invalid_options', 'options must be a plain object');
  }
  return options;
}

function mapEventActor(lifecycleDoc, rawEvent, originalType) {
  let candidate = rawEvent.actor;
  if (candidate === undefined || candidate === null) {
    if (typeof rawEvent.by === 'string' && rawEvent.by.trim()) candidate = rawEvent.by;
    else if (typeof rawEvent.authorizedBy === 'string' && rawEvent.authorizedBy.trim()) candidate = rawEvent.authorizedBy;
    else if (typeof rawEvent.workerOwner === 'string' && rawEvent.workerOwner.trim()) candidate = rawEvent.workerOwner;
    else if (typeof rawEvent.writerId === 'string' && rawEvent.writerId.trim()) candidate = rawEvent.writerId;
    else if (originalType === 'run_planned' && typeof lifecycleDoc.createdBy === 'string') candidate = lifecycleDoc.createdBy;
  }
  if (typeof candidate === 'string' && candidate.trim()) return { id: candidate.trim() };
  if (isRecord(candidate)) {
    const id = candidate.id ?? candidate.userId ?? candidate.actorId ?? candidate.name;
    if (typeof id === 'string' && id.trim()) {
      const out = { id: id.trim() };
      if (typeof candidate.role === 'string' && candidate.role.trim()) out.role = candidate.role.trim();
      return out;
    }
  }
  return undefined;
}

function mapEvents(lifecycleDoc, notes) {
  const events = [];
  let remapped = 0;
  let omitted = 0;
  for (const raw of lifecycleDoc.events) {
    if (!isRecord(raw)) { omitted += 1; continue; }
    const originalType = typeof raw.type === 'string' && raw.type.trim() ? raw.type.trim() : raw.type;
    const mappedType = typeof originalType === 'string' && hasOwn(LIFECYCLE_REPLAY_EVENT_TYPE_REMAP, originalType)
      ? LIFECYCLE_REPLAY_EVENT_TYPE_REMAP[originalType] : originalType;
    if (mappedType !== originalType) remapped += 1;
    const event = {
      seq: raw.seq,
      timestamp: raw.at ?? raw.timestamp ?? null,
      type: mappedType,
      runId: typeof raw.runId === 'string' && raw.runId.trim() ? raw.runId : lifecycleDoc.runId,
      correlationId: typeof raw.correlationId === 'string' && raw.correlationId.trim()
        ? raw.correlationId : lifecycleDoc.correlationId,
    };
    const actor = mapEventActor(lifecycleDoc, raw, originalType);
    if (actor) event.actor = actor;
    // `status` on run_planned/plan_edited is a run-level lifecycle snapshot,
    // not an event claim.  Keep it only as source metadata (never as a core
    // event status, which would raise a spurious unknown_event_status).
    if (originalType !== 'run_planned' && originalType !== 'plan_edited' && typeof raw.status === 'string') {
      event.status = raw.status;
    }
    if (typeof raw.runStatus === 'string') event.runStatus = raw.runStatus;
    if (Number.isInteger(raw.attempt) && raw.attempt >= 1 && !isIntegrationEventType(originalType)) {
      event.attempt = raw.attempt;
    }
    if (typeof raw.taskId === 'string' && raw.taskId.trim()) event.taskId = raw.taskId;

    const refs = {};
    for (const key of EVENT_REF_KEYS) {
      if (hasOwn(raw, key) && raw[key] !== undefined) refs[key] = cloneJson(raw[key]);
    }
    if (mappedType !== originalType) refs.originalType = originalType;
    if ((originalType === 'run_planned' || originalType === 'plan_edited') && typeof raw.status === 'string') {
      refs.lifecycleRunStatus = raw.status;
    }
    if (isIntegrationEventType(originalType) && Number.isInteger(raw.attempt) && raw.attempt >= 1) {
      // The lifecycle integration attempt is a separate counter from the
      // task/review attempt sequence; do not feed it into stale-attempt state.
      refs.integrationAttempt = raw.attempt;
    }
    if (originalType === 'run_authorized' && typeof raw.grantId === 'string'
        && isRecord(lifecycleDoc.authorization) && raw.grantId === lifecycleDoc.authorization.grantId) {
      // Validate the current grant's status through the replay core's approval
      // check.  Historical grants that were reset by plan edit/resume are not
      // referenced as current approvals.
      refs.approvalId = raw.grantId;
    }
    event.refs = refs;
    events.push(event);
  }
  if (remapped > 0) {
    notes.push(`adapter remapped ${remapped} lifecycle event type(s) for canonical stage ordering; the persisted type is in refs.originalType`);
  }
  if (omitted > 0) notes.push(`adapter omitted ${omitted} non-object lifecycle event record(s)`);
  attachDerivedRunStatuses(lifecycleDoc, events, notes);
  return events;
}

/**
 * The lifecycle ledger does not store a core `runStatus` snapshot per event.
 * However the lifecycle append points imply the run-level status for a set of
 * event types.  Derive those snapshots, but only emit a snapshot when the
 * replay core's own transition graph allows it; on an unsupported edge stop
 * deriving (never hide a state-graph gap as a clean transition).
 */
function nextLifecycleStatus(event, originalType, current, lifecycleDoc) {
  const refs = isRecord(event.refs) ? event.refs : {};
  const known = (value) => typeof value === 'string'
    && Object.prototype.hasOwnProperty.call(EXECUTION_REPLAY_STATUS_TRANSITIONS, value);
  switch (originalType) {
    case 'run_planned':
    case 'plan_edited':
      return known(refs.lifecycleRunStatus) ? refs.lifecycleRunStatus
        : (Array.isArray(lifecycleDoc.tasks) && lifecycleDoc.tasks.length ? 'plan' : 'ask');
    case 'run_resumed_to_plan':
      return Array.isArray(lifecycleDoc.tasks) && lifecycleDoc.tasks.length ? 'plan' : 'ask';
    case 'run_authorized': return 'authorized';
    case 'run_started': return 'executing';
    case 'review_dispatch_intent':
      return current === 'correction' ? 're_review' : 'review';
    case 'review_advance_dispatch':
      if (refs.rereview === true || current === 'correction') return 're_review';
      return current === 'review' || current === 're_review' ? current : 'review';
    case 'review_defect':
      return refs.next === 'correction' || refs.next === 'blocked' ? refs.next : current;
    case 'review_passed': return 'ready_for_integration';
    case 'review_pass_blocked_by_policy': return 'blocked';
    case 'self_review_refused': return 'blocked';
    case 'task_outcome_failed': return 'blocked';
    case 'run_blocked': return 'blocked';
    case 'stop_pending_effect': return 'stopping';
    case 'run_cancelled': return 'cancelled';
    case 'outcome_recorded_after_stop':
      return current === 'stopping' ? 'cancelled' : current;
    case 'integration_delivered': return 'delivered';
    default: return current;
  }
}

function attachDerivedRunStatuses(lifecycleDoc, events, notes) {
  const ordered = events
    .map((event, index) => ({ event, index }))
    .filter(({ event }) => Number.isInteger(event.seq) && event.seq >= 1)
    .sort((a, b) => a.seq - b.seq || a.index - b.index);
  let current = null;
  let lastEmitted = null;
  let broken = false;
  let emitted = 0;
  for (const { event } of ordered) {
    const originalType = isRecord(event.refs) && typeof event.refs.originalType === 'string'
      ? event.refs.originalType : event.type;
    let next = nextLifecycleStatus(event, originalType, current, lifecycleDoc);
    if (typeof next !== 'string' || !Object.prototype.hasOwnProperty.call(EXECUTION_REPLAY_STATUS_TRANSITIONS, next)) {
      next = current;
    }
    const explicit = typeof event.runStatus === 'string' ? event.runStatus : null;
    if (explicit) next = explicit;
    if (!next || next === current) continue;
    if (lastEmitted === null) {
      if (!explicit) event.runStatus = next;
      lastEmitted = next;
      current = next;
      emitted += 1;
      continue;
    }
    if (broken) { current = next; continue; }
    const allowed = EXECUTION_REPLAY_STATUS_TRANSITIONS[lastEmitted]?.includes(next) === true;
    if (!allowed) {
      broken = true;
      current = next;
      notes.push(`derived lifecycle run-status transition ${lastEmitted} -> ${next} at seq ${event.seq} is not in the replay status graph; further runStatus derivation stopped`);
      continue;
    }
    if (!explicit) event.runStatus = next;
    lastEmitted = next;
    current = next;
    emitted += 1;
  }
  if (emitted > 0) {
    notes.push(`adapter derived lifecycle runStatus snapshots at ${emitted} event(s); source run_planned/plan_edited status is preserved in refs.lifecycleRunStatus`);
  }
  if (current !== null && typeof lifecycleDoc.status === 'string' && lifecycleDoc.status !== current) {
    notes.push(`derived final lifecycle run status ${current} differs from persisted status ${lifecycleDoc.status}`);
  }
}

/**
 * Map a lifecycle receipt to the replay receipt status vocabulary.
 * `accepted:false` on an otherwise completed prompt (self-review refusal, a
 * stopped outcome) is a failed receipt, never confirmation.
 */
function mapPromptReceiptStatus(raw) {
  const status = typeof raw.promptStatus === 'string' ? raw.promptStatus.trim().toLowerCase() : null;
  if (raw.accepted === false && (status === null || status === 'completed' || status === 'complete' || status === 'success')) {
    return 'failed';
  }
  if (status === 'completed' || status === 'complete' || status === 'success' || status === 'succeeded' || status === 'done' || status === 'ok') {
    return 'completed';
  }
  if (status === 'cancelled' || status === 'canceled') return 'cancelled';
  if (status === 'failed' || status === 'error' || status === 'denied' || status === 'rejected' || status === 'refused' || status === 'expired') {
    return status;
  }
  if (status === 'blocked') return 'failed';
  if (status === 'pending' || status === 'started' || status === 'in_progress' || status === 'running'
      || status === 'queued' || status === 'waiting' || status === 'requested') {
    return 'pending';
  }
  if (raw.stopped === true) return 'cancelled';
  if (raw.accepted === true) return 'completed';
  return 'uncertain';
}

function receiptMatchesOutcome(raw, event) {
  if (typeof raw.promptId === 'string' && raw.promptId.trim()
      && typeof event.promptId === 'string' && event.promptId === raw.promptId) {
    return true;
  }
  if (typeof raw.evidenceDigest === 'string' && raw.evidenceDigest
      && typeof event.evidenceDigest === 'string' && event.evidenceDigest === raw.evidenceDigest) {
    if (Number.isInteger(raw.attempt) && Number.isInteger(event.attempt) && raw.attempt !== event.attempt) return false;
    if (typeof raw.taskId === 'string' && typeof event.taskId === 'string' && raw.taskId !== event.taskId) return false;
    const reviewEvent = REVIEW_OUTCOME_TYPES.has(event.type);
    if (raw.phase === 'review') return reviewEvent;
    if (raw.phase === 'implement' || raw.phase === 'correction') return !reviewEvent;
    return true;
  }
  return false;
}

function mapPromptReceiptBase(raw, lifecycleDoc, receiptId) {
  const refs = { source: 'lifecycle.receipt' };
  if (typeof raw.id === 'string' && raw.id.trim()) refs.sourceReceiptId = raw.id;
  if (typeof raw.kind === 'string' && raw.kind.trim()) refs.lifecycleKind = raw.kind;
  const refKeys = [
    'phase', 'promptId', 'promptStatus', 'accepted', 'stopped', 'schedulerAttempts',
    'provider', 'model', 'evidenceDigest', 'outputDigest', 'evidenceRejected',
    'evidenceRejectedField', 'criteriaSatisfied', 'verdict', 'findingsCount',
    'reviewerRole', 'reviewerIdentity', 'code',
  ];
  for (const key of refKeys) {
    if (hasOwn(raw, key) && raw[key] !== undefined && raw[key] !== null) refs[key] = cloneJson(raw[key]);
  }
  if (isRecord(raw.evidence)) {
    const counts = {};
    if (Number.isInteger(raw.evidence.tests)) counts.tests = raw.evidence.tests;
    if (Number.isInteger(raw.evidence.artifacts)) counts.artifacts = raw.evidence.artifacts;
    if (Object.keys(counts).length) refs.evidenceCounts = counts;
  }
  const receipt = {
    receiptId,
    runId: lifecycleDoc.runId,
    correlationId: lifecycleDoc.correlationId,
    timestamp: raw.at ?? raw.timestamp ?? null,
    action: typeof raw.kind === 'string' && raw.kind.trim() ? `lifecycle.${raw.kind.trim().slice(0, 100)}` : 'lifecycle.receipt',
    status: mapPromptReceiptStatus(raw),
    refs,
  };
  if (typeof raw.taskId === 'string' && raw.taskId.trim()) receipt.taskId = raw.taskId;
  if (Number.isInteger(raw.attempt) && raw.attempt >= 1) receipt.attempt = raw.attempt;
  const actorId = typeof raw.workerOwner === 'string' && raw.workerOwner.trim()
    ? raw.workerOwner : (typeof raw.reviewerIdentity === 'string' && raw.reviewerIdentity.trim() ? raw.reviewerIdentity : null);
  if (actorId) receipt.actor = { id: actorId };
  return receipt;
}

function mapPromptReceipts(lifecycleDoc, notes) {
  const outcomeEvents = lifecycleDoc.events.filter((event) => isRecord(event)
    && typeof event.type === 'string' && OUTCOME_EVENT_TYPES.has(event.type)
    && Number.isInteger(event.seq) && event.seq >= 1);
  const receipts = [];
  const usedIds = new Set();
  const claimId = (base, suffix) => {
    let id = `${base}${suffix}`;
    let n = 2;
    while (usedIds.has(id)) { id = `${base}${suffix}#${n}`; n += 1; }
    usedIds.add(id);
    return id;
  };
  let omitted = 0;
  lifecycleDoc.receipts.forEach((raw, index) => {
    if (!isRecord(raw)) { omitted += 1; return; }
    const sourceId = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim().slice(0, 240) : `lifecycle-receipt-${index}`;
    const targets = outcomeEvents
      .filter((event) => receiptMatchesOutcome(raw, event))
      .slice()
      .sort((a, b) => a.seq - b.seq);
    if (!targets.length) {
      receipts.push(mapPromptReceiptBase(raw, lifecycleDoc, claimId(sourceId, '')));
      return;
    }
    for (const target of targets) {
      const receipt = mapPromptReceiptBase(raw, lifecycleDoc, claimId(sourceId, `@seq-${target.seq}`));
      receipt.eventSeq = target.seq;
      receipts.push(receipt);
    }
  });
  if (omitted > 0) notes.push(`adapter omitted ${omitted} non-object lifecycle receipt record(s)`);
  return receipts;
}

function addArtifactCandidate(map, candidate) {
  if (!candidate || typeof candidate.sha256 !== 'string' || !ARTIFACT_SHA_RE.test(candidate.sha256)) return;
  const name = typeof candidate.name === 'string' ? candidate.name : null;
  const key = `${name ?? ''}|${candidate.sha256}`;
  if (map.has(key)) return;
  const artifact = {
    artifactId: candidate.artifactId,
    name,
    ref: candidate.ref ?? null,
    mediaType: null,
    sha256: candidate.sha256,
    bytes: Number.isInteger(candidate.bytes) && candidate.bytes >= 0 ? candidate.bytes : null,
    status: 'observed',
    timestamp: candidate.timestamp ?? null,
    seq: null,
    actor: null,
    attempt: Number.isInteger(candidate.attempt) && candidate.attempt >= 1 ? candidate.attempt : null,
    taskId: typeof candidate.taskId === 'string' ? candidate.taskId : null,
    operationId: null,
    refs: candidate.refs ?? {},
  };
  map.set(key, artifact);
}

function mapArtifacts(lifecycleDoc) {
  const candidates = new Map();
  const evidence = Array.isArray(lifecycleDoc.evidence) ? lifecycleDoc.evidence : [];
  for (let index = 0; index < evidence.length; index += 1) {
    const entry = evidence[index];
    if (!isRecord(entry)) continue;
    const entryId = typeof entry.id === 'string' && entry.id.trim() ? entry.id.trim() : `evidence-${index}`;
    const observed = isRecord(entry.observed) ? entry.observed : null;
    if (!observed) continue;
    const expected = isRecord(entry.expected) ? entry.expected : null;
    const commonRefs = {
      source: 'lifecycle.evidence',
      evidenceId: entryId,
      phase: entry.phase ?? null,
      evidenceSource: entry.source ?? null,
      satisfied: entry.satisfied === true,
      stale: entry.stale === true,
      criterionId: entry.criterionId ?? null,
    };
    if (typeof observed.sha256 === 'string') {
      addArtifactCandidate(candidates, {
        artifactId: `lifecycle-evidence:${entryId}`,
        name: observed.name ?? expected?.name ?? 'artifact',
        ref: `lifecycle-evidence:${entryId}`,
        sha256: observed.sha256,
        bytes: observed.bytes,
        timestamp: entry.at,
        taskId: entry.taskId,
        attempt: entry.attempt,
        refs: { ...commonRefs, kind: 'file-sha256' },
      });
    } else if (typeof observed.outputSha256 === 'string') {
      const baseName = expected?.name ?? observed.name ?? 'test-output';
      addArtifactCandidate(candidates, {
        artifactId: `lifecycle-evidence:${entryId}`,
        name: `${baseName} output`,
        ref: `lifecycle-evidence:${entryId}`,
        sha256: observed.outputSha256,
        bytes: null,
        timestamp: entry.at,
        taskId: entry.taskId,
        attempt: entry.attempt,
        refs: {
          ...commonRefs,
          kind: 'test-output-sha256',
          ...(Number.isInteger(observed.exitCode) ? { exitCode: observed.exitCode } : {}),
          ...(Number.isInteger(expected?.exitCode) ? { expectedExitCode: expected.exitCode } : {}),
        },
      });
    }
  }
  // Content-free file hashes retained on the latest task attempt.
  if (Array.isArray(lifecycleDoc.tasks)) {
    for (const task of lifecycleDoc.tasks) {
      if (!isRecord(task) || !isRecord(task.attemptArtifacts)) continue;
      const art = task.attemptArtifacts;
      const artList = Array.isArray(art.artifacts) ? art.artifacts : [];
      for (let i = 0; i < artList.length; i += 1) {
        const item = artList[i];
        if (!isRecord(item)) continue;
        addArtifactCandidate(candidates, {
          artifactId: `lifecycle-attempt:${task.id}:${art.attempt ?? 'x'}:${i}`,
          name: item.name ?? 'artifact',
          ref: `lifecycle-attempt:${task.id}`,
          sha256: item.sha256,
          bytes: item.bytes,
          timestamp: art.at,
          taskId: task.id,
          attempt: art.attempt,
          refs: { source: 'lifecycle.task.attemptArtifacts', planRevision: art.planRevision ?? null, kind: 'file-sha256' },
        });
      }
      const tests = Array.isArray(art.tests) ? art.tests : [];
      for (let i = 0; i < tests.length; i += 1) {
        const item = tests[i];
        if (!isRecord(item) || typeof item.outputSha256 !== 'string') continue;
        addArtifactCandidate(candidates, {
          artifactId: `lifecycle-attempt-test:${task.id}:${art.attempt ?? 'x'}:${i}`,
          name: `${typeof item.name === 'string' ? item.name : 'test'} output`,
          ref: `lifecycle-attempt:${task.id}`,
          sha256: item.outputSha256,
          bytes: null,
          timestamp: art.at,
          taskId: task.id,
          attempt: art.attempt,
          refs: {
            source: 'lifecycle.task.attemptArtifacts',
            kind: 'test-output-sha256',
            planRevision: art.planRevision ?? null,
            ...(Number.isInteger(item.exitCode) ? { exitCode: item.exitCode } : {}),
          },
        });
      }
    }
  }
  // Content-free file hashes the integration adapter bound to the candidate.
  const integration = isRecord(lifecycleDoc.integration) ? lifecycleDoc.integration : null;
  if (integration && Array.isArray(integration.bundle)) {
    for (let i = 0; i < integration.bundle.length; i += 1) {
      const item = integration.bundle[i];
      if (!isRecord(item)) continue;
      addArtifactCandidate(candidates, {
        artifactId: `lifecycle-integration-bundle:${i}`,
        name: item.name ?? 'artifact',
        ref: `lifecycle-integration:${typeof integration.candidateId === 'string' ? integration.candidateId : 'candidate'}`,
        sha256: item.sha256,
        bytes: item.bytes,
        timestamp: integration.enqueuedAt,
        taskId: null,
        attempt: null,
        refs: {
          source: 'lifecycle.integration.bundle',
          candidateId: integration.candidateId ?? null,
        },
      });
    }
  }
  for (const artifact of candidates.values()) {
    artifact.runId = lifecycleDoc.runId;
    artifact.correlationId = lifecycleDoc.correlationId;
  }
  return [...candidates.values()];
}

function mapApprovals(lifecycleDoc) {
  const authorization = isRecord(lifecycleDoc.authorization) ? lifecycleDoc.authorization : null;
  if (!authorization || typeof authorization.grantId !== 'string' || !authorization.grantId.trim()) return [];
  const matchingEvent = lifecycleDoc.events.find((event) => isRecord(event)
    && event.type === 'run_authorized' && event.grantId === authorization.grantId);
  const approval = {
    approvalId: authorization.grantId,
    runId: lifecycleDoc.runId,
    correlationId: lifecycleDoc.correlationId,
    status: authorization.revokedAt ? 'revoked' : 'granted',
    scope: {
      runId: lifecycleDoc.runId,
      planRevision: authorization.planRevision ?? null,
      planDigest: authorization.planDigest ?? null,
      goalDigest: authorization.goalDigest ?? null,
      mode: authorization.mode ?? null,
    },
    timestamp: authorization.authorizedAt ?? null,
    refs: {
      source: 'lifecycle.authorization',
      planRevision: authorization.planRevision ?? null,
      planDigest: authorization.planDigest ?? null,
      goalDigest: authorization.goalDigest ?? null,
      mode: authorization.mode ?? null,
      revokedAt: authorization.revokedAt ?? null,
    },
  };
  if (typeof authorization.authorizedBy === 'string' && authorization.authorizedBy.trim()) {
    approval.actor = { id: authorization.authorizedBy, role: 'owner' };
  }
  if (typeof authorization.revokeReason === 'string' && authorization.revokeReason.trim()) {
    approval.refs.revokeReason = authorization.revokeReason;
  }
  if (matchingEvent && Number.isInteger(matchingEvent.seq) && matchingEvent.seq >= 1) {
    approval.seq = matchingEvent.seq;
  }
  return [approval];
}

function inspectIntegrationQueue(lifecycleDoc, delivery, integrationState) {
  const empty = {
    provided: false, corroborated: null, valid: true, candidateId: null, integratedSha: null,
    candidateSha: null, baseSha: null, checks: [], reasons: [],
  };
  if (integrationState === undefined || integrationState === null) return empty;
  const reasons = [];
  if (!isRecord(integrationState)) {
    return { ...empty, provided: true, corroborated: false, valid: false, reasons: ['integration_state_not_object'] };
  }
  let queueState = null;
  let binding = null;
  if (isRecord(integrationState.queue) && isRecord(integrationState.queue.queues)) {
    queueState = integrationState.queue;
    binding = isRecord(integrationState.bindings) && isRecord(integrationState.bindings[lifecycleDoc.runId])
      ? integrationState.bindings[lifecycleDoc.runId] : null;
  } else if (isRecord(integrationState.queues)) {
    queueState = integrationState;
  }
  if (!queueState) {
    return { ...empty, provided: true, corroborated: false, valid: false, reasons: ['unsupported_integration_state_schema'] };
  }
  const integration = isRecord(lifecycleDoc.integration) ? lifecycleDoc.integration : null;
  const repository = typeof binding?.repository === 'string' ? binding.repository
    : (typeof integration?.repository === 'string' ? integration.repository : null);
  const targetBranch = typeof binding?.targetBranch === 'string' ? binding.targetBranch
    : (typeof integration?.targetBranch === 'string' ? integration.targetBranch : null);
  const candidateId = typeof binding?.candidateId === 'string' ? binding.candidateId
    : (typeof integration?.candidateId === 'string' ? integration.candidateId : null);
  const info = {
    provided: true, corroborated: false, valid: false, candidateId, integratedSha: null,
    candidateSha: null, baseSha: null, checks: [], reasons,
  };
  if (!repository) reasons.push('queue_repository_missing');
  if (!targetBranch) reasons.push('queue_target_branch_missing');
  if (!candidateId) reasons.push('queue_candidate_id_missing');
  if (reasons.length) return info;

  const queues = Object.values(queueState.queues).filter(isRecord);
  let queue = queues.find((entry) => isRecord(entry.target)
    && entry.target.repository === repository && entry.target.targetBranch === targetBranch) ?? null;
  let candidate = queue && isRecord(queue.candidates) && isRecord(queue.candidates[candidateId])
    ? queue.candidates[candidateId] : null;
  if (!candidate) {
    for (const entry of queues) {
      if (isRecord(entry.candidates) && isRecord(entry.candidates[candidateId])) {
        candidate = entry.candidates[candidateId];
        if (!queue) queue = entry;
        break;
      }
    }
  }
  if (!candidate) {
    reasons.push('integration_queue_candidate_missing');
    return info;
  }
  if (queue && isRecord(queue.target)
      && (queue.target.repository !== repository || queue.target.targetBranch !== targetBranch)) {
    reasons.push('integration_queue_target_mismatch');
  }
  if (typeof candidate.id === 'string' && candidate.id !== candidateId) {
    reasons.push('integration_queue_candidate_id_mismatch');
  }
  if (candidate.status !== 'integrated') reasons.push('integration_queue_candidate_not_integrated');
  const integrated = isRecord(candidate.integrated) ? candidate.integrated : null;
  if (!integrated) reasons.push('integration_queue_integrated_missing');
  const integratedSha = integrated && typeof integrated.integratedSha === 'string'
    ? integrated.integratedSha : null;
  const candidateSha = typeof candidate.candidateSha === 'string' ? candidate.candidateSha : null;
  const baseSha = typeof integrated?.baseSha === 'string' ? integrated.baseSha : null;
  info.integratedSha = integratedSha;
  info.candidateSha = candidateSha;
  info.baseSha = baseSha;
  if (integrated && typeof integrated.candidateSha === 'string' && typeof candidateSha === 'string'
      && integrated.candidateSha !== candidateSha) {
    reasons.push('integration_queue_integrated_candidate_sha_mismatch');
  }
  if (!delivery) reasons.push('queue_delivery_record_missing');
  else if (integratedSha !== delivery.integratedSha) reasons.push('integration_queue_integrated_sha_mismatch');
  if (typeof integration?.candidateSha === 'string' && typeof candidateSha === 'string'
      && integration.candidateSha !== candidateSha) {
    reasons.push('integration_queue_candidate_sha_mismatch');
  }
  if (typeof integration?.baseSha === 'string' && typeof baseSha === 'string'
      && integration.baseSha !== baseSha) {
    reasons.push('integration_queue_base_sha_mismatch');
  }
  if (Array.isArray(integrated?.checks)) {
    info.checks = integrated.checks.slice(0, 100).map((check) => (isRecord(check)
      ? { name: typeof check.name === 'string' ? check.name.slice(0, 200) : '', passed: check.passed === true }
      : { name: '', passed: false }));
  }
  info.reasons = [...new Set(reasons)];
  info.valid = info.reasons.length === 0;
  info.corroborated = info.valid;
  return info;
}

function inspectDeliverySource(lifecycleDoc, integrationState) {
  const reasons = [];
  const delivery = isRecord(lifecycleDoc.delivery) ? lifecycleDoc.delivery : null;
  const deliveryEvents = lifecycleDoc.events.filter((event) => isRecord(event)
    && event.type === 'integration_delivered' && Number.isInteger(event.seq) && event.seq >= 1);
  const event = deliveryEvents.length
    ? deliveryEvents.reduce((latest, entry) => (entry.seq >= latest.seq ? entry : latest)) : null;
  if (!delivery) {
    reasons.push('delivery_record_missing');
  } else {
    if (delivery.status !== 'delivered') reasons.push('delivery_status_not_delivered');
    if (!COMMIT_SHA_RE.test(typeof delivery.integratedSha === 'string' ? delivery.integratedSha : '')) {
      reasons.push('delivery_integrated_sha_invalid');
    }
    if (!COMMIT_SHA_RE.test(typeof delivery.verifiedRefSha === 'string' ? delivery.verifiedRefSha : '')) {
      reasons.push('delivery_verified_ref_sha_invalid');
    }
    if (typeof delivery.integratedSha === 'string' && typeof delivery.verifiedRefSha === 'string'
        && delivery.integratedSha !== delivery.verifiedRefSha) {
      reasons.push('delivery_verified_ref_sha_mismatch');
    }
    if (lifecycleDoc.status !== 'delivered') reasons.push('lifecycle_status_not_delivered');
    if (!isRecord(lifecycleDoc.integration)) {
      reasons.push('lifecycle_integration_binding_missing');
    } else if (typeof delivery.candidateId === 'string' && typeof lifecycleDoc.integration.candidateId === 'string'
        && delivery.candidateId !== lifecycleDoc.integration.candidateId) {
      reasons.push('delivery_candidate_mismatch');
    }
  }
  if (!event) {
    reasons.push('integration_delivered_event_missing');
  } else if (delivery) {
    if (event.integratedSha !== delivery.integratedSha) reasons.push('delivery_event_integrated_sha_mismatch');
    if (typeof event.verifiedRefSha === 'string' && event.verifiedRefSha !== delivery.verifiedRefSha) {
      reasons.push('delivery_event_verified_ref_sha_mismatch');
    }
    if (typeof event.candidateId === 'string' && typeof delivery.candidateId === 'string'
        && event.candidateId !== delivery.candidateId) {
      reasons.push('delivery_event_candidate_mismatch');
    }
  }
  const queue = inspectIntegrationQueue(lifecycleDoc, delivery, integrationState);
  reasons.push(...queue.reasons);
  const unique = [...new Set(reasons)];
  return { valid: unique.length === 0, reasons: unique, delivery, event, queue };
}

function mapDeliveryReceipt(lifecycleDoc, inspection) {
  const { delivery, event, valid, reasons, queue } = inspection;
  if (!delivery || !event || !Number.isInteger(event.seq) || event.seq < 1) return null;
  const refs = {
    source: 'lifecycle.delivery',
    lifecycleDelivery: true,
    verified: valid === true,
  };
  if (!valid) refs.reasons = [...reasons];
  if (typeof delivery.integratedSha === 'string') refs.integratedSha = delivery.integratedSha;
  if (typeof delivery.verifiedRefSha === 'string') refs.verifiedRefSha = delivery.verifiedRefSha;
  if (typeof delivery.targetRef === 'string') refs.targetRef = delivery.targetRef;
  if (typeof delivery.targetBranch === 'string') refs.targetBranch = delivery.targetBranch;
  if (typeof delivery.repository === 'string') refs.repository = delivery.repository;
  if (typeof delivery.candidateId === 'string') refs.candidateId = delivery.candidateId;
  if (typeof delivery.verifiedAt === 'string') refs.verifiedAt = delivery.verifiedAt;
  if (typeof delivery.deliveredAt === 'string') refs.deliveredAt = delivery.deliveredAt;
  if (typeof event.baseSha === 'string') refs.baseSha = event.baseSha;
  if (typeof queue?.candidateSha === 'string') refs.candidateSha = queue.candidateSha;
  if (queue?.provided === true) refs.queueCorroborated = queue.corroborated === true;
  if (Array.isArray(delivery.checks)) {
    refs.checks = delivery.checks.slice(0, 100).map((check) => (isRecord(check)
      ? { name: typeof check.name === 'string' ? check.name.slice(0, 200) : '', passed: check.passed === true }
      : { name: '', passed: false }));
  } else if (Array.isArray(queue?.checks) && queue.checks.length) {
    refs.checks = queue.checks.slice(0, 100).map((check) => ({ name: check.name, passed: check.passed === true }));
  }
  return {
    receiptId: `lifecycle-delivery-receipt:${lifecycleDoc.runId}:${event.seq}`,
    runId: lifecycleDoc.runId,
    correlationId: lifecycleDoc.correlationId,
    timestamp: typeof delivery.deliveredAt === 'string' ? delivery.deliveredAt
      : (typeof delivery.verifiedAt === 'string' ? delivery.verifiedAt : (event.at ?? null)),
    action: 'lifecycle.integration_delivered',
    status: valid ? 'completed' : 'uncertain',
    eventSeq: event.seq,
    refs,
  };
}

function collectSensitiveMarkers(options, lifecycleDoc, integrationState) {
  const markers = new Set();
  if (Array.isArray(options.sensitiveMarkers)) {
    for (const marker of options.sensitiveMarkers) {
      if (typeof marker === 'string' && marker.length > 0) markers.add(marker);
    }
  }
  const add = (value) => {
    if (typeof value === 'string' && value.length >= 8 && value.length <= 400) markers.add(value);
  };
  const integration = isRecord(lifecycleDoc.integration) ? lifecycleDoc.integration : null;
  add(integration?.ownershipToken);
  for (const event of lifecycleDoc.events) {
    if (!isRecord(event)) continue;
    add(event.token);
    add(event.ownershipToken);
  }
  if (isRecord(integrationState)) {
    add(integrationState.ownershipToken);
    if (isRecord(integrationState.bindings)) {
      for (const binding of Object.values(integrationState.bindings)) {
        if (isRecord(binding)) add(binding.ownershipToken);
      }
    }
    const queueState = isRecord(integrationState.queue) && isRecord(integrationState.queue.queues)
      ? integrationState.queue : (isRecord(integrationState.queues) ? integrationState : null);
    if (queueState && isRecord(queueState.queues)) {
      for (const queue of Object.values(queueState.queues)) {
        if (!isRecord(queue) || !isRecord(queue.candidates)) continue;
        for (const candidate of Object.values(queue.candidates)) {
          if (isRecord(candidate) && isRecord(candidate.integrated)) add(candidate.integrated.token);
        }
      }
    }
  }
  return [...markers].sort((a, b) => b.length - a.length || a.localeCompare(b));
}

function mapLifecycleSource(lifecycleDoc, integrationState, options, extraNotes = []) {
  assertLifecycleDoc(lifecycleDoc);
  const opts = assertOptions(options);
  if (integrationState !== undefined && integrationState !== null && !isRecord(integrationState)) {
    throw new LifecycleReplayAdapterError('lifecycle_replay/invalid_integration_state', 'integrationState must be a plain object when present');
  }
  const notes = [...extraNotes];
  const events = mapEvents(lifecycleDoc, notes);
  const receipts = mapPromptReceipts(lifecycleDoc, notes);
  const inspection = inspectDeliverySource(lifecycleDoc, integrationState ?? null);
  const deliveryReceipt = mapDeliveryReceipt(lifecycleDoc, inspection);
  if (deliveryReceipt) receipts.push(deliveryReceipt);
  const artifacts = mapArtifacts(lifecycleDoc);
  const approvals = mapApprovals(lifecycleDoc);

  const firstSeq = lifecycleDoc.events.length && isRecord(lifecycleDoc.events[0])
    && Number.isInteger(lifecycleDoc.events[0].seq) ? lifecycleDoc.events[0].seq : null;
  if (firstSeq !== null && firstSeq > 1) {
    notes.push(`lifecycle event ledger begins at seq ${firstSeq}; earlier event history is not present`);
  }
  if (lifecycleDoc.status === 'delivered' || inspection.delivery || inspection.event) {
    if (inspection.queue.provided && !inspection.queue.corroborated) {
      notes.push(`integration queue state did not corroborate the delivery: ${inspection.queue.reasons.join(', ') || 'unknown reason'}`);
    } else if (!inspection.queue.provided) {
      notes.push('integration queue state was not supplied; delivery verification relies on the lifecycle delivery record and verifiedRefSha');
    }
    if (!inspection.valid) notes.push(`delivery source validation failed: ${inspection.reasons.join(', ')}`);
  } else if (!inspection.queue.provided) {
    // no delivery was claimed; no delivery note is useful
  }

  const input = {
    runId: lifecycleDoc.runId,
    correlationId: lifecycleDoc.correlationId,
    events,
    receipts,
    artifacts,
    checkpoints: [],
    approvals,
  };
  if (typeof lifecycleDoc.title === 'string') input.title = lifecycleDoc.title;
  return {
    input,
    notes,
    inspection,
    sensitiveMarkers: collectSensitiveMarkers(opts, lifecycleDoc, integrationState ?? null),
  };
}

/**
 * Map a persisted lifecycle run document (and optional persisted integration
 * state) to the pure executionReplay input contract.
 *
 * @param {object} lifecycleDoc shall.v7Lifecycle.run.v1 document (from getRun or workforce_settings)
 * @param {object|null} [integrationState] persisted integration state doc (or raw queue state)
 * @param {{sensitiveMarkers?: string[]}} [options]
 * @returns {object} plain buildExecutionReplay input; newly constructed, no source references
 */
export function mapLifecycleReplayInput(lifecycleDoc, integrationState = null, options = {}) {
  return mapLifecycleSource(lifecycleDoc, integrationState, options).input;
}

function buildReplayFromSource(lifecycleDoc, integrationState, options) {
  const mapping = mapLifecycleSource(lifecycleDoc, integrationState, options);
  const replay = buildExecutionReplay(mapping.input, {
    runId: lifecycleDoc.runId,
    correlationId: lifecycleDoc.correlationId,
    sensitiveMarkers: mapping.sensitiveMarkers,
  });
  return { mapping, replay };
}

/**
 * Build the frozen executionReplay DTO for a persisted lifecycle run.
 * @param {object} lifecycleDoc
 * @param {object|null} [integrationState]
 * @param {{sensitiveMarkers?: string[]}} [options]
 * @returns {object} deeply frozen shall.executionReplay.v1 DTO
 */
export function buildLifecycleReplay(lifecycleDoc, integrationState = null, options = {}) {
  return buildReplayFromSource(lifecycleDoc, integrationState, options).replay;
}

/**
 * Build a frozen adapter bundle: the core replay DTO plus adapter-level notes
 * and delivery verification.  Deliberately does not expose the unredacted
 * mapping input (the DTO is the redacted evidence product).
 *
 * @param {object} lifecycleDoc
 * @param {object|null} [integrationState]
 * @param {{sensitiveMarkers?: string[]}} [options]
 * @returns {object} deeply frozen shall.lifecycleReplayAdapter.v1 bundle
 */
export function buildLifecycleReplayBundle(lifecycleDoc, integrationState = null, options = {}) {
  const { mapping, replay } = buildReplayFromSource(lifecycleDoc, integrationState, options);
  const verification = verifyLifecycleReplayDelivery(replay);
  const queue = mapping.inspection.queue;
  const bundle = {
    schema: LIFECYCLE_REPLAY_ADAPTER_SCHEMA,
    version: LIFECYCLE_REPLAY_ADAPTER_VERSION,
    readOnly: true,
    capabilities: LIFECYCLE_REPLAY_CAPABILITIES,
    lifecycle: {
      runId: lifecycleDoc.runId,
      correlationId: lifecycleDoc.correlationId ?? null,
      finalStatus: typeof lifecycleDoc.status === 'string' ? lifecycleDoc.status : null,
      revision: Number.isInteger(lifecycleDoc.revision) ? lifecycleDoc.revision : null,
      eventCount: lifecycleDoc.events.length,
      receiptCount: lifecycleDoc.receipts.length,
    },
    replay,
    delivery: {
      ...verification,
      queue: queue.provided ? {
        corroborated: queue.corroborated === true,
        candidateId: queue.candidateId,
        integratedSha: queue.integratedSha,
        candidateSha: queue.candidateSha,
        baseSha: queue.baseSha,
        reasons: [...queue.reasons],
      } : null,
    },
    notes: [...mapping.notes],
  };
  return deepFreeze(bundle);
}

/**
 * Check the DTO's delivery evidence without trusting doc.status:
 * integration_delivered must be applied as a confirmed success, linked to a
 * lifecycle delivery receipt whose verifiedRefSha equals integratedSha.
 *
 * @param {object} replay executionReplay DTO
 * @returns {object} frozen check result; verified does not grant new authority
 */
export function verifyLifecycleReplayDelivery(replay) {
  const base = {
    verified: false,
    outcomeConfirmed: false,
    outcomeStatus: null,
    integratedSha: null,
    verifiedRefSha: null,
    receiptId: null,
    eventSeq: null,
    reason: 'invalid_replay',
  };
  if (!isRecord(replay) || replay.schema !== EXECUTION_REPLAY_SCHEMA) return Object.freeze(base);
  const outcomeStatus = isRecord(replay.outcome) && typeof replay.outcome.status === 'string'
    ? replay.outcome.status : null;
  const outcomeConfirmed = isRecord(replay.outcome) && replay.outcome.status === 'delivered'
    && replay.outcome.confirmed === true;
  const make = (reason, extra = {}) => Object.freeze({
    ...base, outcomeStatus, outcomeConfirmed, reason, ...extra,
  });
  const timeline = Array.isArray(replay.timeline) ? replay.timeline : [];
  const deliveryEvents = timeline.filter((entry) => isRecord(entry) && entry.type === 'integration_delivered'
    && entry.applied === true && entry.claim === 'success' && Number.isInteger(entry.seq));
  if (!deliveryEvents.length) return make('missing_delivery_event');
  const event = deliveryEvents.reduce((latest, entry) => (entry.seq >= latest.seq ? entry : latest));
  const receipts = Array.isArray(replay.receipts) ? replay.receipts : [];
  const receipt = receipts.find((entry) => isRecord(entry) && entry.eventSeq === event.seq
    && isRecord(entry.refs) && entry.refs.lifecycleDelivery === true);
  if (!receipt) return make('missing_delivery_receipt');
  const refs = receipt.refs;
  const integratedSha = typeof refs.integratedSha === 'string' ? refs.integratedSha : null;
  const verifiedRefSha = typeof refs.verifiedRefSha === 'string' ? refs.verifiedRefSha : null;
  const located = {
    integratedSha, verifiedRefSha, receiptId: receipt.receiptId ?? null, eventSeq: event.seq,
  };
  if (!integratedSha || !verifiedRefSha || !COMMIT_SHA_RE.test(integratedSha)
      || !COMMIT_SHA_RE.test(verifiedRefSha) || integratedSha !== verifiedRefSha) {
    return make('verified_ref_sha_mismatch', located);
  }
  if (refs.verified !== true) return make('delivery_receipt_not_verified', located);
  const status = typeof receipt.status === 'string' ? receipt.status.toLowerCase() : null;
  if (!RECEIPT_SUCCESS_STATUSES.has(status)) return make('delivery_receipt_not_success', located);
  const stages = Array.isArray(replay.stages) ? replay.stages : [];
  const deliveryStage = stages.find((entry) => isRecord(entry) && entry.stage === 'delivery');
  if (!deliveryStage || deliveryStage.status !== 'completed' || deliveryStage.confirmed !== true) {
    return make('delivery_stage_not_confirmed', located);
  }
  const eventRefs = isRecord(event.refs) ? event.refs : {};
  if (typeof eventRefs.integratedSha === 'string' && eventRefs.integratedSha !== integratedSha) {
    return make('delivery_event_sha_mismatch', located);
  }
  if (typeof eventRefs.verifiedRefSha === 'string' && eventRefs.verifiedRefSha !== verifiedRefSha) {
    return make('delivery_event_ref_mismatch', located);
  }
  return Object.freeze({
    ...base,
    ...located,
    verified: true,
    outcomeConfirmed,
    outcomeStatus,
    reason: 'verified',
  });
}

/**
 * Read the lifecycle run and optional integration state through an injected
 * database handle.  Only SELECTs are issued.
 *
 * @param {{prepare: Function}} db database handle with prepare()
 * @param {string} runId lifecycle run id
 * @returns {{lifecycleDoc: object, integrationDoc: object|null}}
 */
export function loadLifecycleReplaySources(db, runId) {
  if (!db || typeof db.prepare !== 'function') {
    throw new LifecycleReplayAdapterError('lifecycle_replay/invalid_db', 'db must expose prepare()');
  }
  if (typeof runId !== 'string' || !runId.trim()) {
    throw new LifecycleReplayAdapterError('lifecycle_replay/invalid_run_id', 'runId must be a non-empty string');
  }
  let select;
  try {
    select = db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?');
  } catch (error) {
    throw new LifecycleReplayAdapterError('lifecycle_replay/sqlite_read_failed', `could not prepare lifecycle read: ${error?.message ?? error}`);
  }
  let row;
  try {
    row = select.get(LIFECYCLE_REPLAY_LIFECYCLE_KEY_PREFIX + runId);
  } catch (error) {
    throw new LifecycleReplayAdapterError('lifecycle_replay/sqlite_read_failed', `could not read lifecycle state: ${error?.message ?? error}`);
  }
  if (!row || typeof row.value_json !== 'string') {
    throw new LifecycleReplayAdapterError('lifecycle_replay/run_not_found', `lifecycle run ${runId} was not found`);
  }
  let lifecycleDoc;
  try { lifecycleDoc = JSON.parse(row.value_json); }
  catch { throw new LifecycleReplayAdapterError('lifecycle_replay/invalid_lifecycle_json', 'persisted lifecycle state is not valid JSON'); }
  let integrationDoc = null;
  let integrationRow = null;
  try {
    integrationRow = select.get(LIFECYCLE_REPLAY_INTEGRATION_SETTINGS_KEY);
  } catch (error) {
    throw new LifecycleReplayAdapterError('lifecycle_replay/sqlite_read_failed', `could not read integration state: ${error?.message ?? error}`);
  }
  if (integrationRow && typeof integrationRow.value_json === 'string') {
    try { integrationDoc = JSON.parse(integrationRow.value_json); }
    catch { throw new LifecycleReplayAdapterError('lifecycle_replay/invalid_integration_json', 'persisted integration state is not valid JSON'); }
  }
  return { lifecycleDoc, integrationDoc };
}

/**
 * Load a lifecycle run from a temp SQLite file with a strictly read-only
 * connection, then build the adapter bundle.  No writer/lifecycle runtime is
 * constructed and no row is changed.
 *
 * @param {string} dbPath path to the SQLite file
 * @param {string} runId lifecycle run id
 * @param {{sensitiveMarkers?: string[]}} [options]
 * @returns {object} deeply frozen shall.lifecycleReplayAdapter.v1 bundle
 */
export function replayLifecycleRunFromSqlite(dbPath, runId, options = {}) {
  if (typeof dbPath !== 'string' || !dbPath.trim()) {
    throw new LifecycleReplayAdapterError('lifecycle_replay/invalid_db_path', 'dbPath must be a non-empty string');
  }
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const sources = loadLifecycleReplaySources(db, runId);
    return buildLifecycleReplayBundle(sources.lifecycleDoc, sources.integrationDoc, options);
  } finally {
    try { db.close(); } catch { /* already closed */ }
  }
}
