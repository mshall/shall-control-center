/**
 * V7.1 P1-08 — pure deterministic read-only execution replay core.
 *
 * Reconstructs an ordered execution timeline and the ten lifecycle stages
 * (plan, authorize, claim, execute, evidence, review, correction, integration,
 * delivery, stop) from redacted events, receipts, artifact hashes, checkpoints
 * and approvals.
 *
 * Hard boundaries of this module:
 *   - It is a pure function: no filesystem, network, timer, process, clock or
 *     randomness access. The only dependency is deterministic SHA-256 hashing.
 *   - It never mutates its input. The returned DTO is deeply frozen.
 *   - It exposes no execute / cancel / retry / approve / budget / ledger
 *     capability. A replay is evidence, not authority: a new execution needs a
 *     fresh operationId and fresh authorization issued outside this module.
 *   - A success claim is only "confirmed" when a linked receipt confirms it for
 *     the external-action stages (execute, evidence, review, integration,
 *     delivery). Missing, pending, conflicting or mismatched receipts are
 *     surfaced as uncertain, never inferred as success.
 *   - Gaps, duplicate/conflicting events, unknown event types, out-of-order
 *     input, stale attempts, inconsistent stage/status transitions and stop
 *     barriers are surfaced as deterministic issues.
 *   - Sensitive fields (tokens, secrets, raw prompt/output/content) are removed
 *     or replaced by [REDACTED] before the DTO and digest are built. Artifacts
 *     expose content-free refs and SHA-256 hashes only.
 *
 * Event envelope: { correlationId, runId, seq, timestamp, actor, type, status,
 * runStatus, refs } (+ optional taskId, attempt, operationId).
 * Receipt envelope: { receiptId, action, status, seq, timestamp, actor,
 * eventSeq, attempt, taskId, operationId, refs }.
 *
 * Directive anchors:
 *   docs/implementation/V7_1_TO_V8_REQUIREMENTS_REGISTER.md P1-08 (+ P0-08, P0-11)
 *   docs/implementation/workstreams/v7-p001-lifecycle.md
 *   docs/implementation/workstreams/v7-p001-integration.md
 *   docs/implementation/workstreams/v71-execution-replay.md
 */

import { createHash } from 'node:crypto';

export const EXECUTION_REPLAY_SCHEMA = 'shall.executionReplay.v1';
export const EXECUTION_REPLAY_VERSION = 1;
export const EXECUTION_REPLAY_REDACTED = '[REDACTED]';

export const EXECUTION_REPLAY_STAGES = Object.freeze([
  'plan',
  'authorize',
  'claim',
  'execute',
  'evidence',
  'review',
  'correction',
  'integration',
  'delivery',
  'stop',
]);

/** Read-only capability declaration. Every action capability is false. */
export const EXECUTION_REPLAY_CAPABILITIES = Object.freeze({
  readOnly: true,
  canExecute: false,
  canCancel: false,
  canRetry: false,
  canApprove: false,
  canInvokeTools: false,
  canWrite: false,
  canReserveBudget: false,
  canMutateLedger: false,
  canConsumeApproval: false,
  canCreateOperation: false,
  requiresFreshAuthorizationOutsideReplay: true,
});

/**
 * States a success claim in these stages is only confirmed by a linked receipt
 * (success receipt present, no failed/pending/ambiguous/mismatched receipt).
 */
export const EXECUTION_REPLAY_RECEIPT_REQUIRED_STAGES = Object.freeze([
  'execute',
  'evidence',
  'review',
  'integration',
  'delivery',
]);

const STAGE_SET = new Set(EXECUTION_REPLAY_STAGES);
const RECEIPT_REQUIRED_STAGE_SET = new Set(EXECUTION_REPLAY_RECEIPT_REQUIRED_STAGES);

/** Known lifecycle event types. Types not listed and not a stage name are "unknown". */
export const EXECUTION_REPLAY_EVENT_TYPES = Object.freeze({
  // plan
  run_planned: { stage: 'plan', claim: 'started', resetsAttempts: true },
  plan_edited: { stage: 'plan', claim: 'started', resetsAttempts: true },
  run_resumed_to_plan: { stage: 'plan', claim: 'started', resetsAttempts: true, resumes: true },
  // authorize
  run_authorized: { stage: 'authorize', claim: 'success' },
  // claim
  attempt_claimed: { stage: 'claim', claim: 'success' },
  attempt_reclaimed: { stage: 'claim', claim: 'success' },
  claim_rejected: { stage: 'claim', claim: 'failed' },
  run_started: { stage: 'claim', claim: 'started' },
  // execute
  task_dispatch_intent: { stage: 'execute', claim: 'started' },
  review_dispatch_intent: { stage: 'execute', claim: 'started' },
  side_effect_dispatch_started: { stage: 'execute', claim: 'started' },
  side_effect_dispatch_failed: { stage: 'execute', claim: 'failed' },
  dispatch_intent_reconciled: { stage: 'execute', claim: 'started' },
  prompt_queued: { stage: 'execute', claim: 'started' },
  task_advance_dispatch: { stage: 'execute', claim: 'started' },
  review_advance_dispatch: { stage: 'execute', claim: 'started' },
  correction_advance_dispatch: { stage: 'execute', claim: 'started' },
  task_outcome_failed: { stage: 'execute', claim: 'failed' },
  // evidence
  task_evidence_recorded: { stage: 'evidence', claim: 'success' },
  task_evidence_matched: { stage: 'evidence', claim: 'success' },
  task_evidence_incomplete: { stage: 'evidence', claim: 'failed' },
  evidence_rejected: { stage: 'evidence', claim: 'failed' },
  outcome_rejected: { stage: 'evidence', claim: 'failed' },
  // review
  review_passed: { stage: 'review', claim: 'success' },
  review_defect: { stage: 'review', claim: 'failed' },
  review_pass_blocked_by_policy: { stage: 'review', claim: 'failed' },
  self_review_refused: { stage: 'review', claim: 'failed' },
  ready_for_integration: { stage: 'review', claim: 'success' },
  // correction
  task_marked_for_correction: { stage: 'correction', claim: 'started' },
  // integration
  integration_enqueued: { stage: 'integration', claim: 'started' },
  integration_blocked: { stage: 'integration', claim: 'failed' },
  integration_requeued: { stage: 'integration', claim: 'started' },
  integration_rejected: { stage: 'integration', claim: 'failed' },
  // delivery
  integration_delivered: { stage: 'delivery', claim: 'success' },
  run_delivered: { stage: 'delivery', claim: 'success' },
  // stop / revoke
  stop_requested: { stage: 'stop', claim: 'started' },
  stop_pending_effect: { stage: 'stop', claim: 'started' },
  prompt_cancel_pending: { stage: 'stop', claim: 'started' },
  prompt_cancelled: { stage: 'stop', claim: 'stopped' },
  run_cancelled: { stage: 'stop', claim: 'stopped' },
  authorization_revoked: { stage: 'stop', claim: 'stopped' },
  outcome_recorded_after_stop: { stage: 'stop', claim: 'stopped' },
  // known but stage-less
  run_blocked: { stage: null, claim: 'failed' },
  run_status: { stage: null, claim: 'neutral', statusIsRunStatus: true },
  status_changed: { stage: null, claim: 'neutral', statusIsRunStatus: true },
});

/** Prerequisite stage that must have been observed before a stage's first event. */
const STAGE_PREREQUISITE = Object.freeze({
  authorize: 'plan',
  claim: 'authorize',
  execute: 'claim',
  evidence: 'execute',
  review: 'evidence',
  correction: 'review',
  integration: 'review',
  delivery: 'integration',
});

const SUCCESS_STATUSES = new Set([
  'success', 'succeeded', 'completed', 'complete', 'passed', 'pass', 'approved',
  'ready', 'ready_for_integration', 'delivered', 'integrated', 'confirmed', 'ok',
  'recorded', 'matched', 'accepted', 'verified', 'granted', 'done',
]);
const FAILURE_STATUSES = new Set([
  'failed', 'failure', 'error', 'rejected', 'denied', 'expired', 'incomplete',
  'refused', 'needs_evidence',
]);
const BLOCKED_STATUSES = new Set(['blocked', 'blocked_for_review', 'blocked_by_policy']);
const STOPPED_STATUSES = new Set(['stopped', 'cancelled', 'canceled', 'revoked']);
const STARTED_STATUSES = new Set([
  'started', 'pending', 'in_progress', 'running', 'requested', 'authorized',
  'claimed', 'queued', 'planned', 'stopping', 'review', 'correction', 're_review',
  'executing', 'open', 'intent',
]);

const RECEIPT_SUCCESS = new Set(['succeeded', 'success', 'completed', 'complete', 'ok', 'confirmed', 'accepted', 'done', 'verified']);
const RECEIPT_FAILURE = new Set(['failed', 'failure', 'error', 'denied', 'rejected', 'cancelled', 'canceled', 'aborted', 'expired', 'refused']);
const RECEIPT_PENDING = new Set(['pending', 'started', 'in_progress', 'running', 'unknown', 'ambiguous', 'timeout', 'unconfirmed', 'uncertain']);

const APPROVAL_GRANTED = new Set(['granted', 'approved', 'active', 'ok', 'accepted']);
const APPROVAL_PENDING = new Set(['pending', 'requested', 'open']);
const APPROVAL_DENIED = new Set(['denied', 'rejected', 'refused']);
const APPROVAL_REVOKED = new Set(['revoked', 'cancelled', 'canceled', 'withdrawn']);
const APPROVAL_EXPIRED = new Set(['expired']);

/** Run-level status transition graph (mirrors lifecycleRuntime status names). */
export const EXECUTION_REPLAY_STATUS_TRANSITIONS = Object.freeze({
  ask: ['plan'],
  plan: ['authorized', 'executing', 'plan', 'blocked', 'stopping', 'cancelled'],
  authorized: ['executing', 'review', 'plan', 'authorized', 'blocked', 'stopping', 'cancelled'],
  executing: ['review', 'correction', 're_review', 'executing', 'plan', 'blocked', 'stopping', 'cancelled'],
  review: ['review', 're_review', 'ready_for_integration', 'correction', 'blocked', 'stopping', 'cancelled', 'plan'],
  re_review: ['review', 'ready_for_integration', 'correction', 'blocked', 'stopping', 'cancelled', 'plan'],
  correction: ['correction', 'executing', 'review', 're_review', 'blocked', 'stopping', 'cancelled', 'plan'],
  ready_for_integration: ['ready_for_integration', 'delivered', 'blocked', 'stopping', 'cancelled'],
  blocked: ['plan', 'blocked', 'authorized', 'stopping', 'cancelled'],
  stopping: ['stopping', 'cancelled'],
  cancelled: ['cancelled', 'plan'],
  delivered: ['delivered'],
});

const SEVERITY = Object.freeze({
  invalid_input: 'error',
  invalid_record: 'error',
  invalid_event_seq: 'error',
  invalid_event_type: 'error',
  invalid_timestamp: 'warning',
  missing_timestamp: 'warning',
  missing_actor: 'warning',
  invalid_attempt: 'warning',
  missing_scope_field: 'warning',
  excluded_out_of_scope: 'warning',
  out_of_order_event: 'warning',
  timestamp_out_of_order: 'warning',
  duplicate_event: 'warning',
  duplicate_event_conflict: 'error',
  sequence_gap: 'error',
  unknown_event_type: 'warning',
  unknown_event_status: 'warning',
  unknown_run_status: 'warning',
  inconsistent_stage_transition: 'error',
  stage_prerequisite_not_observed: 'warning',
  transition_after_delivery: 'error',
  stale_attempt: 'warning',
  success_after_stop: 'error',
  missing_receipt: 'error',
  ambiguous_receipt: 'error',
  receipt_contradicts_event: 'error',
  receipt_attempt_mismatch: 'warning',
  receipt_operation_mismatch: 'warning',
  receipt_link_ambiguous: 'warning',
  orphan_receipt: 'warning',
  unlinked_receipt: 'warning',
  duplicate_receipt: 'warning',
  duplicate_receipt_conflict: 'error',
  unknown_receipt_status: 'warning',
  invalid_artifact_hash: 'warning',
  duplicate_artifact: 'warning',
  duplicate_artifact_conflict: 'error',
  checkpoint_beyond_stream: 'warning',
  duplicate_checkpoint: 'warning',
  duplicate_checkpoint_conflict: 'error',
  unknown_approval_status: 'warning',
  duplicate_approval: 'warning',
  duplicate_approval_conflict: 'error',
  missing_approval: 'error',
  approval_not_granted: 'error',
  inconsistent_status_transition: 'error',
});

const ISSUE_MESSAGE = Object.freeze({
  invalid_input: 'Replay input must be a plain object.',
  invalid_record: 'A record in the input section was invalid and was ignored.',
  invalid_event_seq: 'An event without a positive integer seq was ignored.',
  invalid_event_type: 'An event without a usable string type was ignored.',
  invalid_timestamp: 'A record timestamp could not be parsed and is exposed as null.',
  missing_timestamp: 'An event did not provide a timestamp.',
  missing_actor: 'An event did not provide an actor.',
  invalid_attempt: 'An attempt value was not a positive integer and was ignored.',
  missing_scope_field: 'Some records omitted correlationId and/or runId; the replay scope value was used.',
  excluded_out_of_scope: 'Some records did not match the selected replay scope and were excluded.',
  out_of_order_event: 'An event arrived earlier in the input array than an event with a higher seq.',
  timestamp_out_of_order: 'A later event seq had an earlier timestamp than a previous seq.',
  duplicate_event: 'An identical duplicate event (same seq and payload) was collapsed.',
  duplicate_event_conflict: 'Two different events share a seq; all variants are marked as conflicts and none are applied to state.',
  sequence_gap: 'Event seq values are missing between observed seq values.',
  unknown_event_type: 'An event type is not known to this replay; the event is shown but not applied.',
  unknown_event_status: 'An event status was not recognised; the event type default claim was used.',
  unknown_run_status: 'A runStatus value is not part of the lifecycle status set.',
  inconsistent_stage_transition: 'A stage was reached without its prerequisite stage being observed first.',
  stage_prerequisite_not_observed: 'A stage prerequisite was not observed, but a sequence gap exists before this event.',
  transition_after_delivery: 'An event attempted to move a delivered run to another non-delivery stage.',
  stale_attempt: 'An event referenced an attempt older than the current attempt for the same task and was not applied.',
  success_after_stop: 'A success claim arrived after a stop barrier and was not applied as success.',
  missing_receipt: 'A success claim in a receipt-required stage has no linked receipt and is uncertain.',
  ambiguous_receipt: 'A success claim is contradicted by pending, ambiguous or conflicting receipt evidence and is uncertain.',
  receipt_contradicts_event: 'A linked receipt reports failure for a claimed-success event.',
  receipt_attempt_mismatch: 'A receipt is linked to an event for a different attempt.',
  receipt_operation_mismatch: 'A receipt is linked to an event for a different operationId.',
  receipt_link_ambiguous: 'A receipt could be linked to more than one event and was treated as ambiguous.',
  orphan_receipt: 'A receipt references an event seq that is absent from the replay.',
  unlinked_receipt: 'A receipt could not be linked to any event and cannot confirm anything.',
  duplicate_receipt: 'An identical duplicate receipt id was collapsed.',
  duplicate_receipt_conflict: 'Two different receipts share an id; all variants are marked as conflicts and cannot confirm anything.',
  unknown_receipt_status: 'A receipt status was not recognised and is treated as ambiguous.',
  invalid_artifact_hash: 'An artifact did not carry a valid lowercase SHA-256 and is exposed with a null hash.',
  duplicate_artifact: 'An identical duplicate artifact id was collapsed.',
  duplicate_artifact_conflict: 'Two different artifacts share an id and are marked as conflicts.',
  checkpoint_beyond_stream: 'A checkpoint references an event seq beyond the replayed event stream.',
  duplicate_checkpoint: 'An identical duplicate checkpoint id was collapsed.',
  duplicate_checkpoint_conflict: 'Two different checkpoints share an id and are marked as conflicts.',
  unknown_approval_status: 'An approval status was not recognised and is surfaced as unknown.',
  duplicate_approval: 'An identical duplicate approval id was collapsed.',
  duplicate_approval_conflict: 'Two different approvals share an id and are surfaced as conflicts; references to it are uncertain.',
  missing_approval: 'An authorization references an approvalId that is absent from the replay.',
  approval_not_granted: 'An authorization references an approval that is not granted.',
  inconsistent_status_transition: 'A runStatus transition is not allowed by the lifecycle status graph.',
});

const REDACTED = EXECUTION_REPLAY_REDACTED;
const MAX_STRING = 1000;
const MAX_REF_DEPTH = 5;
const MAX_ARRAY_ITEMS = 100;
const MAX_GAP_LIST = 100;

const SENSITIVE_KEY_NORMALISED = new Set([
  'password', 'passwd', 'passphrase', 'secret', 'secrets', 'token', 'tokens',
  'accesstoken', 'refreshtoken', 'idtoken', 'authtoken', 'bearertoken',
  'apikey', 'apisecret', 'clientsecret', 'privatekey', 'authorization',
  'cookie', 'cookies', 'setcookie', 'credential', 'credentials', 'sessionid',
  'sessiontoken', 'session', 'sessions', 'auth', 'authentication',
]);
const RAW_CONTENT_KEY_NORMALISED = new Set([
  'content', 'contents', 'body', 'raw', 'rawcontent', 'rawoutput', 'rawoutputtext',
  'output', 'outputtext', 'outputcontent', 'text', 'prompt', 'prompttext',
  'promptcontent', 'messages', 'message', 'messagecontent', 'attachment',
  'attachments', 'attachmentcontent', 'instructions', 'contextinjection',
  'filecontent', 'filedata', 'stdout', 'stderr', 'payload', 'data', 'html',
  'markdown', 'snippet', 'diff', 'sourcecode', 'response', 'completion',
  'transcript', 'notes',
]);

const EVENT_EXTRA_REF_KEYS = Object.freeze([
  'promptId', 'grantId', 'planRevision', 'phase', 'reason', 'code', 'leaseId',
  'approvalId', 'approvalIds', 'receiptId', 'receiptIds', 'artifactId',
  'artifactIds', 'artifactRefs', 'checkpointId', 'operationId', 'operationIds',
  'attempt', 'taskId', 'decisionId', 'policyDecisionId', 'integrationId',
  'candidateSha', 'baseSha', 'integratedSha', 'verifiedRefSha', 'targetBranch',
  'writerId', 'tokenDigest', 'promptDigest', 'outputDigest', 'evidenceDigest',
]);
const RECEIPT_EXTRA_REF_KEYS = Object.freeze([
  'eventSeq', 'forSeq', 'attempt', 'taskId', 'operationId', 'promptId',
  'approvalId', 'artifactId', 'artifactIds', 'artifactRefs', 'leaseId',
  'phase', 'code', 'receiptId', 'receiptIds', 'schedulerAttempts', 'workerOwner',
  'outputDigest', 'resultDigest', 'promptStatus', 'provider', 'model',
]);

export class ExecutionReplayError extends Error {
  constructor(code, message) {
    super(message ?? code);
    this.name = 'ExecutionReplayError';
    this.code = code;
  }
}

function sha256Hex(input) {
  return createHash('sha256').update(input, 'utf8').digest('hex');
}

function canonicalJson(value) {
  if (value === null || value === undefined) return 'null';
  const type = typeof value;
  if (type === 'string' || type === 'number' || type === 'boolean') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((entry) => canonicalJson(entry)).join(',')}]`;
  if (type === 'object') {
    const keys = Object.keys(value).filter((key) => value[key] !== undefined).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  return 'null';
}

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function nonEmptyString(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function normaliseKey(key) {
  return String(key).replace(/[_\-\s]/g, '').toLowerCase();
}

function isSensitiveKey(key) {
  return SENSITIVE_KEY_NORMALISED.has(normaliseKey(key));
}

function isRawContentKey(key) {
  return RAW_CONTENT_KEY_NORMALISED.has(normaliseKey(key));
}

function normaliseStatus(value) {
  const text = nonEmptyString(value);
  return text ? text.toLowerCase() : null;
}

/** Status values can only be short identifiers; scrub credential-shaped content. */
function cleanStatus(value, ctx) {
  const status = normaliseStatus(value);
  if (!status) return null;
  return scrubText(status, ctx.markers, ctx.redaction).slice(0, 120);
}

/** Identifier fields (task/operation/receipt/approval/artifact ids) are scrubbed too. */
function cleanId(value, ctx) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const text = scrubText(value.trim(), ctx.markers, ctx.redaction);
  return text ? text.slice(0, 300) : null;
}

function normaliseTimestamp(value) {
  if (value === null || value === undefined || value === '') return { iso: null, invalid: false, missing: true };
  let ms;
  if (typeof value === 'number') ms = value;
  else if (typeof value === 'string') ms = Date.parse(value);
  else return { iso: null, invalid: true, missing: false };
  if (!Number.isFinite(ms)) return { iso: null, invalid: true, missing: false };
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return { iso: null, invalid: true, missing: false };
  return { iso: date.toISOString(), invalid: false, missing: false };
}

function createRedactionState() {
  return { redactedFields: 0, redactedValues: 0, strippedContentFields: 0, truncatedStrings: 0 };
}

function scrubText(value, markers, redaction) {
  let text = String(value);
  let changed = false;
  for (const marker of markers) {
    if (!marker || !text.includes(marker)) continue;
    text = text.split(marker).join(REDACTED);
    changed = true;
  }
  const patterns = [
    [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{4,}/gi, '$1 [REDACTED]'],
    [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/g, REDACTED],
    [/\bgh[pousr]_[A-Za-z0-9]{12,}\b/g, REDACTED],
    [/\bgithub_pat_[A-Za-z0-9_]{12,}\b/g, REDACTED],
    [/\bAKIA[0-9A-Z]{16}\b/g, REDACTED],
    [/\bsk-[A-Za-z0-9_-]{8,}\b/g, REDACTED],
    [/(api[_-]?key|token|secret|password|passwd)\s*[=:]\s*[^\s,;&]+/gi, '$1=[REDACTED]'],
    [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, REDACTED],
  ];
  for (const [pattern, replacement] of patterns) {
    const next = text.replace(pattern, replacement);
    if (next !== text) changed = true;
    text = next;
  }
  if (text.length > MAX_STRING) {
    text = `${text.slice(0, MAX_STRING)}…`;
    redaction.truncatedStrings += 1;
  }
  if (changed) redaction.redactedValues += 1;
  return text;
}

function sanitizeValue(value, depth, markers, redaction) {
  if (value === null || value === undefined) return null;
  const type = typeof value;
  if (type === 'string') return scrubText(value, markers, redaction);
  if (type === 'boolean') return value;
  if (type === 'number') return Number.isFinite(value) ? value : null;
  if (type !== 'object') return null;
  if (depth >= MAX_REF_DEPTH) return '[TRUNCATED]';
  if (Array.isArray(value)) {
    return value.slice(0, MAX_ARRAY_ITEMS).map((entry) => sanitizeValue(entry, depth + 1, markers, redaction));
  }
  const out = {};
  for (const key of Object.keys(value).sort()) {
    const child = value[key];
    if (child === undefined) continue;
    const safeKey = scrubText(key, markers, redaction);
    if (isSensitiveKey(key) || isRawContentKey(key)) {
      out[safeKey] = REDACTED;
      redaction.redactedFields += 1;
      continue;
    }
    out[safeKey] = sanitizeValue(child, depth + 1, markers, redaction);
  }
  return out;
}

function sanitizeRefs(rawRefs, markers, redaction) {
  if (rawRefs === undefined || rawRefs === null) return {};
  if (!isPlainObject(rawRefs)) return { value: sanitizeValue(rawRefs, 0, markers, redaction) };
  const sanitized = sanitizeValue(rawRefs, 0, markers, redaction);
  return isPlainObject(sanitized) ? sanitized : {};
}

function addExtraRefs(refs, raw, keys, markers, redaction) {
  for (const key of keys) {
    if (Object.hasOwn(refs, key)) continue;
    if (!Object.hasOwn(raw, key)) continue;
    const value = raw[key];
    if (value === undefined || value === null) continue;
    refs[key] = sanitizeValue(value, 0, markers, redaction);
  }
  return refs;
}

function countStrippedContentFields(raw, redaction) {
  for (const key of Object.keys(raw)) {
    if (!isRawContentKey(key)) continue;
    const value = raw[key];
    if (value === undefined || value === null || value === '') continue;
    redaction.strippedContentFields += 1;
  }
}

function sanitizeActor(raw, markers, redaction) {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'string') {
    const text = scrubText(raw, markers, redaction);
    return text ? text : null;
  }
  if (!isPlainObject(raw)) return null;
  const id = raw.id ?? raw.userId ?? raw.actorId ?? raw.name ?? null;
  const role = raw.role ?? raw.type ?? raw.kind ?? null;
  const out = {};
  if (typeof id === 'string') out.id = scrubText(id, markers, redaction);
  if (typeof role === 'string') out.role = scrubText(role, markers, redaction);
  if (!Object.keys(out).length) return null;
  return out;
}

function addIssue(ctx, code, extra = {}) {
  const issue = { code, severity: SEVERITY[code] ?? 'warning', message: ISSUE_MESSAGE[code] ?? code };
  for (const [key, value] of Object.entries(extra)) {
    if (value !== undefined) issue[key] = value;
  }
  ctx.issues.push(issue);
  return issue;
}

function resolveScope(input, options) {
  const pick = (value) => (typeof value === 'string' && value.trim() ? value.trim() : null);
  const runIds = new Set();
  const correlationIds = new Set();
  for (const section of ['events', 'receipts', 'artifacts', 'checkpoints', 'approvals']) {
    const records = Array.isArray(input[section]) ? input[section] : [];
    for (const record of records) {
      if (!isPlainObject(record)) continue;
      const runId = pick(record.runId);
      const correlationId = pick(record.correlationId);
      if (runId) runIds.add(runId);
      if (correlationId) correlationIds.add(correlationId);
    }
  }
  let runId = pick(options.runId) ?? pick(input.runId);
  let correlationId = pick(options.correlationId) ?? pick(input.correlationId);
  if (!runId) {
    if (runIds.size > 1) throw new ExecutionReplayError('scope_ambiguous_run_id', 'Replay input contains multiple runIds; select one with runId.');
    if (runIds.size === 1) runId = [...runIds][0];
  }
  if (!correlationId) {
    if (correlationIds.size > 1) throw new ExecutionReplayError('scope_ambiguous_correlation_id', 'Replay input contains multiple correlationIds; select one with correlationId.');
    if (correlationIds.size === 1) correlationId = [...correlationIds][0];
  }
  return { runId, correlationId };
}

function scopeAllowed(record, scope, ctx) {
  const rawRun = nonEmptyString(record.runId);
  const rawCorrelation = nonEmptyString(record.correlationId);
  if (rawRun && scope.runId && rawRun !== scope.runId) return false;
  if (rawCorrelation && scope.correlationId && rawCorrelation !== scope.correlationId) return false;
  if (!rawRun) ctx.missingRunId += 1;
  if (!rawCorrelation) ctx.missingCorrelationId += 1;
  return true;
}

function classifyEventType(type) {
  if (typeof type !== 'string') return { known: false, stage: null, claim: null };
  const text = type.toLowerCase();
  if (STAGE_SET.has(text)) return { known: true, stage: text, claim: 'started', catalog: true };
  const entry = EXECUTION_REPLAY_EVENT_TYPES[text];
  if (!entry) return { known: false, stage: null, claim: null };
  return {
    known: true,
    stage: entry.stage ?? null,
    claim: entry.claim ?? 'neutral',
    resetsAttempts: entry.resetsAttempts === true,
    resumes: entry.resumes === true,
    statusIsRunStatus: entry.statusIsRunStatus === true,
  };
}

function claimFromStatus(status) {
  if (!status) return null;
  if (SUCCESS_STATUSES.has(status)) return 'success';
  if (FAILURE_STATUSES.has(status)) return 'failed';
  if (BLOCKED_STATUSES.has(status)) return 'blocked';
  if (STOPPED_STATUSES.has(status)) return 'stopped';
  if (STARTED_STATUSES.has(status)) return 'started';
  return null;
}

function deriveClaim(classification, status, ctx, seq) {
  if (status) {
    const mapped = claimFromStatus(status);
    if (mapped) return mapped;
    addIssue(ctx, 'unknown_event_status', { seq });
  }
  return classification.claim ?? 'started';
}

function buildRecordDigest(recordWithoutDigest) {
  return sha256Hex(canonicalJson(recordWithoutDigest));
}

function normaliseEvent(raw, scope, ctx) {
  if (!isPlainObject(raw)) {
    ctx.invalidRecords += 1;
    addIssue(ctx, 'invalid_record', { section: 'events' });
    return null;
  }
  if (!scopeAllowed(raw, scope, ctx)) {
    ctx.excluded.events += 1;
    return null;
  }
  countStrippedContentFields(raw, ctx.redaction);
  const seq = raw.seq;
  if (!Number.isInteger(seq) || seq < 1) {
    ctx.invalidRecords += 1;
    addIssue(ctx, 'invalid_event_seq', { section: 'events' });
    return null;
  }
  const typeRaw = nonEmptyString(raw.type);
  if (!typeRaw) {
    ctx.invalidRecords += 1;
    addIssue(ctx, 'invalid_event_type', { seq });
    return null;
  }
  const type = scrubText(typeRaw, ctx.markers, ctx.redaction).toLowerCase().slice(0, 200);
  const classification = classifyEventType(type);
  const ts = normaliseTimestamp(raw.timestamp ?? raw.at);
  if (ts.invalid) addIssue(ctx, 'invalid_timestamp', { seq });
  else if (ts.missing) addIssue(ctx, 'missing_timestamp', { seq });
  const actor = sanitizeActor(raw.actor, ctx.markers, ctx.redaction);
  if (actor === null) addIssue(ctx, 'missing_actor', { seq });

  const status = classification.statusIsRunStatus ? null : cleanStatus(raw.status, ctx);
  let runStatus = cleanStatus(raw.runStatus ?? raw.state, ctx);
  if (!runStatus && classification.statusIsRunStatus) runStatus = cleanStatus(raw.status, ctx);

  let attempt = raw.attempt;
  if (attempt === undefined && isPlainObject(raw.refs)) attempt = raw.refs.attempt;
  if (attempt === undefined || attempt === null) attempt = null;
  else if (!Number.isInteger(attempt) || attempt < 1) {
    addIssue(ctx, 'invalid_attempt', { seq });
    attempt = null;
  }

  let taskId = cleanId(raw.taskId, ctx);
  if (!taskId && isPlainObject(raw.refs)) taskId = cleanId(raw.refs.taskId, ctx);
  let operationId = cleanId(raw.operationId, ctx);
  if (!operationId && isPlainObject(raw.refs)) operationId = cleanId(raw.refs.operationId, ctx);

  const refs = addExtraRefs(sanitizeRefs(raw.refs, ctx.markers, ctx.redaction), raw, EVENT_EXTRA_REF_KEYS, ctx.markers, ctx.redaction);
  const record = {
    seq,
    timestamp: ts.iso,
    actor,
    type,
    status,
    runStatus,
    taskId,
    attempt,
    operationId,
    refs,
    knownType: classification.known,
    stage: classification.stage,
  };
  record.recordDigest = buildRecordDigest(record);
  return record;
}

function normaliseReceipt(raw, scope, ctx) {
  if (!isPlainObject(raw)) {
    ctx.invalidRecords += 1;
    addIssue(ctx, 'invalid_record', { section: 'receipts' });
    return null;
  }
  if (!scopeAllowed(raw, scope, ctx)) {
    ctx.excluded.receipts += 1;
    return null;
  }
  countStrippedContentFields(raw, ctx.redaction);
  let status = cleanStatus(raw.status, ctx);
  if (status && !RECEIPT_SUCCESS.has(status) && !RECEIPT_FAILURE.has(status) && !RECEIPT_PENDING.has(status)) {
    addIssue(ctx, 'unknown_receipt_status', {});
  }
  const ts = normaliseTimestamp(raw.timestamp ?? raw.at);
  if (ts.invalid) addIssue(ctx, 'invalid_timestamp', {});
  const actor = sanitizeActor(raw.actor, ctx.markers, ctx.redaction);
  const actionRaw = nonEmptyString(raw.action) ?? nonEmptyString(raw.kind) ?? nonEmptyString(raw.type) ?? 'receipt';
  const action = scrubText(actionRaw, ctx.markers, ctx.redaction).toLowerCase().slice(0, 120);
  let attempt = raw.attempt;
  if (attempt === undefined && isPlainObject(raw.refs)) attempt = raw.refs.attempt;
  if (attempt === undefined || attempt === null) attempt = null;
  else if (!Number.isInteger(attempt) || attempt < 1) attempt = null;
  let eventSeq = raw.eventSeq;
  if (eventSeq === undefined) eventSeq = raw.forSeq;
  if (eventSeq === undefined && isPlainObject(raw.refs)) eventSeq = raw.refs.eventSeq ?? raw.refs.forSeq;
  if (!Number.isInteger(eventSeq) || eventSeq < 1) eventSeq = null;
  let taskId = cleanId(raw.taskId, ctx);
  if (!taskId && isPlainObject(raw.refs)) taskId = cleanId(raw.refs.taskId, ctx);
  let operationId = cleanId(raw.operationId, ctx);
  if (!operationId && isPlainObject(raw.refs)) operationId = cleanId(raw.refs.operationId, ctx);
  let seq = Number.isInteger(raw.seq) && raw.seq >= 1 ? raw.seq : null;
  const refs = addExtraRefs(sanitizeRefs(raw.refs, ctx.markers, ctx.redaction), raw, RECEIPT_EXTRA_REF_KEYS, ctx.markers, ctx.redaction);
  if (eventSeq !== null && refs.eventSeq === undefined) refs.eventSeq = eventSeq;
  const record = {
    seq,
    timestamp: ts.iso,
    actor,
    status,
    action,
    eventSeq,
    attempt,
    taskId,
    operationId,
    refs,
  };
  const digest = buildRecordDigest(record);
  const explicitId = cleanId(raw.receiptId, ctx) ?? cleanId(raw.id, ctx);
  record.receiptId = explicitId ?? `receipt:${digest.slice(0, 16)}`;
  record.generatedId = explicitId === null;
  record.recordDigest = digest;
  return record;
}

function normaliseArtifact(raw, scope, ctx) {
  if (!isPlainObject(raw)) {
    ctx.invalidRecords += 1;
    addIssue(ctx, 'invalid_record', { section: 'artifacts' });
    return null;
  }
  if (!scopeAllowed(raw, scope, ctx)) {
    ctx.excluded.artifacts += 1;
    return null;
  }
  countStrippedContentFields(raw, ctx.redaction);
  const hashRaw = raw.sha256;
  const hashValid = typeof hashRaw === 'string' && /^[0-9a-f]{64}$/.test(hashRaw);
  if (!hashValid) addIssue(ctx, 'invalid_artifact_hash', { seq: Number.isInteger(raw.seq) ? raw.seq : undefined });
  const ts = normaliseTimestamp(raw.createdAt ?? raw.timestamp ?? raw.at);
  if (ts.invalid) addIssue(ctx, 'invalid_timestamp', {});
  const explicitId = cleanId(raw.artifactId, ctx) ?? cleanId(raw.id, ctx);
  const record = {
    artifactId: explicitId,
    name: nonEmptyString(raw.name) ? scrubText(raw.name, ctx.markers, ctx.redaction) : null,
    ref: nonEmptyString(raw.ref) ? scrubText(raw.ref, ctx.markers, ctx.redaction).slice(0, 400) : null,
    mediaType: nonEmptyString(raw.mediaType) ? scrubText(raw.mediaType, ctx.markers, ctx.redaction) : null,
    sha256: hashValid ? hashRaw : null,
    hashValid,
    bytes: Number.isInteger(raw.bytes) && raw.bytes >= 0 ? raw.bytes : null,
    status: cleanStatus(raw.status, ctx),
    timestamp: ts.iso,
    seq: Number.isInteger(raw.seq) && raw.seq >= 1 ? raw.seq : null,
    actor: sanitizeActor(raw.actor, ctx.markers, ctx.redaction),
    attempt: Number.isInteger(raw.attempt) && raw.attempt >= 1 ? raw.attempt : null,
    taskId: cleanId(raw.taskId, ctx),
    operationId: cleanId(raw.operationId, ctx),
    refs: sanitizeRefs(raw.refs, ctx.markers, ctx.redaction),
  };
  const digest = buildRecordDigest(record);
  record.artifactId = record.artifactId ?? `artifact:${digest.slice(0, 16)}`;
  record.generatedId = explicitId === null;
  record.recordDigest = digest;
  return record;
}

function normaliseCheckpoint(raw, scope, ctx) {
  if (!isPlainObject(raw)) {
    ctx.invalidRecords += 1;
    addIssue(ctx, 'invalid_record', { section: 'checkpoints' });
    return null;
  }
  if (!scopeAllowed(raw, scope, ctx)) {
    ctx.excluded.checkpoints += 1;
    return null;
  }
  countStrippedContentFields(raw, ctx.redaction);
  const ts = normaliseTimestamp(raw.timestamp ?? raw.at);
  if (ts.invalid) addIssue(ctx, 'invalid_timestamp', {});
  const explicitId = cleanId(raw.checkpointId, ctx) ?? cleanId(raw.id, ctx);
  const record = {
    checkpointId: explicitId,
    label: nonEmptyString(raw.label) ? scrubText(raw.label, ctx.markers, ctx.redaction).slice(0, 400) : null,
    name: nonEmptyString(raw.name) ? scrubText(raw.name, ctx.markers, ctx.redaction).slice(0, 400) : null,
    status: cleanStatus(raw.status, ctx),
    timestamp: ts.iso,
    actor: sanitizeActor(raw.actor, ctx.markers, ctx.redaction),
    seq: Number.isInteger(raw.seq) && raw.seq >= 1 ? raw.seq : null,
    lastEventSeq: Number.isInteger(raw.lastEventSeq) && raw.lastEventSeq >= 0 ? raw.lastEventSeq : null,
    digest: typeof raw.digest === 'string' ? scrubText(raw.digest, ctx.markers, ctx.redaction) : null,
    refs: sanitizeRefs(raw.refs, ctx.markers, ctx.redaction),
  };
  const digest = buildRecordDigest(record);
  record.checkpointId = record.checkpointId ?? `checkpoint:${digest.slice(0, 16)}`;
  record.generatedId = explicitId === null;
  record.recordDigest = digest;
  return record;
}

function normaliseApprovalStatus(status) {
  if (!status) return null;
  if (APPROVAL_GRANTED.has(status)) return 'granted';
  if (APPROVAL_PENDING.has(status)) return 'pending';
  if (APPROVAL_DENIED.has(status)) return 'denied';
  if (APPROVAL_REVOKED.has(status)) return 'revoked';
  if (APPROVAL_EXPIRED.has(status)) return 'expired';
  return 'unknown';
}

function normaliseApproval(raw, scope, ctx) {
  if (!isPlainObject(raw)) {
    ctx.invalidRecords += 1;
    addIssue(ctx, 'invalid_record', { section: 'approvals' });
    return null;
  }
  if (!scopeAllowed(raw, scope, ctx)) {
    ctx.excluded.approvals += 1;
    return null;
  }
  countStrippedContentFields(raw, ctx.redaction);
  let status = cleanStatus(raw.status, ctx);
  if (status) {
    const normalised = normaliseApprovalStatus(status);
    if (normalised === 'unknown') addIssue(ctx, 'unknown_approval_status', {});
    status = normalised;
  }
  const ts = normaliseTimestamp(raw.timestamp ?? raw.at);
  if (ts.invalid) addIssue(ctx, 'invalid_timestamp', {});
  const explicitId = cleanId(raw.approvalId, ctx) ?? cleanId(raw.id, ctx);
  const record = {
    approvalId: explicitId,
    status,
    scope: raw.scope === undefined ? null : sanitizeValue(raw.scope, 0, ctx.markers, ctx.redaction),
    actor: sanitizeActor(raw.actor ?? raw.approvedBy ?? raw.decidedBy, ctx.markers, ctx.redaction),
    timestamp: ts.iso,
    seq: Number.isInteger(raw.seq) && raw.seq >= 1 ? raw.seq : null,
    expiresAt: normaliseTimestamp(raw.expiresAt).iso,
    digest: typeof raw.digest === 'string' ? scrubText(raw.digest, ctx.markers, ctx.redaction) : null,
    operationId: cleanId(raw.operationId, ctx),
    refs: sanitizeRefs(raw.refs, ctx.markers, ctx.redaction),
  };
  const digest = buildRecordDigest(record);
  record.approvalId = record.approvalId ?? `approval:${digest.slice(0, 16)}`;
  record.generatedId = explicitId === null;
  record.recordDigest = digest;
  return record;
}

function dedupeByKey(records, keyField, ctx, issueCode, conflictCode, section) {
  const groups = new Map();
  for (const record of records) {
    const key = record[keyField];
    const list = groups.get(key);
    if (list) list.push(record);
    else groups.set(key, [record]);
  }
  const out = [];
  const keys = [...groups.keys()].sort((a, b) => String(a).localeCompare(String(b)));
  for (const key of keys) {
    const list = groups.get(key);
    const digests = new Map();
    for (const record of list) {
      const bucket = digests.get(record.recordDigest);
      if (bucket) bucket.push(record);
      else digests.set(record.recordDigest, [record]);
    }
    if (digests.size === 1) {
      const only = list[0];
      if (list.length > 1) addIssue(ctx, issueCode, section === 'receipts' ? { receiptId: key } : {});
      only.duplicateCount = list.length - 1;
      out.push(only);
    } else {
      addIssue(ctx, conflictCode, {});
      for (const digest of [...digests.keys()].sort()) {
        for (const record of digests.get(digest)) {
          record.conflict = true;
          out.push(record);
        }
      }
    }
  }
  return out;
}

/**
 * Build a deterministic read-only execution replay DTO.
 *
 * @param {object} input { correlationId?, runId?, title?, events?, receipts?, artifacts?, checkpoints?, approvals? }
 * @param {object} [options] { correlationId?, runId?, sensitiveMarkers?: string[] }
 * @returns {object} deeply frozen replay DTO including a deterministic sha256 digest
 */
export function buildExecutionReplay(input, options = {}) {
  if (!isPlainObject(input)) throw new ExecutionReplayError('invalid_input', 'Replay input must be a plain object.');
  if (options === null || options === undefined) options = {};
  if (!isPlainObject(options)) throw new ExecutionReplayError('invalid_input', 'Replay options must be a plain object.');

  const markers = [];
  if (Array.isArray(options.sensitiveMarkers)) {
    for (const marker of options.sensitiveMarkers.slice(0, 100)) {
      if (typeof marker === 'string' && marker.length > 0) markers.push(marker);
    }
  }
  markers.sort((a, b) => b.length - a.length || a.localeCompare(b));

  const scope = resolveScope(input, options);
  const ctx = {
    markers,
    redaction: createRedactionState(),
    issues: [],
    excluded: { events: 0, receipts: 0, artifacts: 0, checkpoints: 0, approvals: 0 },
    invalidRecords: 0,
    missingRunId: 0,
    missingCorrelationId: 0,
    duplicateEvents: 0,
    duplicateEventConflicts: 0,
    outOfOrderEvents: 0,
    timestampOutOfOrder: 0,
    unknownEventTypes: 0,
    unknownEventStatuses: 0,
    staleAttempts: 0,
    duplicateReceipts: 0,
    duplicateReceiptConflicts: 0,
    duplicateArtifacts: 0,
    duplicateArtifactConflicts: 0,
    duplicateCheckpoints: 0,
    duplicateCheckpointConflicts: 0,
    duplicateApprovals: 0,
    duplicateApprovalConflicts: 0,
  };
  const sections = {
    events: Array.isArray(input.events) ? input.events : [],
    receipts: Array.isArray(input.receipts) ? input.receipts : [],
    artifacts: Array.isArray(input.artifacts) ? input.artifacts : [],
    checkpoints: Array.isArray(input.checkpoints) ? input.checkpoints : [],
    approvals: Array.isArray(input.approvals) ? input.approvals : [],
  };

  // ---------- normalise all sections ----------
  const rawEvents = [];
  for (const raw of sections.events) {
    const record = normaliseEvent(raw, scope, ctx);
    if (record) rawEvents.push(record);
  }

  // out-of-order detection (input arrival order vs seq).
  {
    let maxSeq = 0;
    const flagged = new Set();
    for (const record of rawEvents) {
      if (record.seq > maxSeq) {
        maxSeq = record.seq;
      } else if (record.seq < maxSeq && !flagged.has(record.seq)) {
        flagged.add(record.seq);
        ctx.outOfOrderEvents += 1;
        addIssue(ctx, 'out_of_order_event', { seq: record.seq, afterSeq: maxSeq });
      }
    }
  }

  // group by seq: collapse identical duplicates, expose conflicts.
  const eventGroups = new Map();
  for (const record of rawEvents) {
    const list = eventGroups.get(record.seq);
    if (list) list.push(record);
    else eventGroups.set(record.seq, [record]);
  }
  const timelineBase = [];
  for (const seq of [...eventGroups.keys()].sort((a, b) => a - b)) {
    const group = eventGroups.get(seq);
    const byDigest = new Map();
    for (const record of group) {
      const bucket = byDigest.get(record.recordDigest);
      if (bucket) bucket.push(record);
      else byDigest.set(record.recordDigest, [record]);
    }
    if (byDigest.size === 1) {
      const record = group[0];
      record.duplicateCount = group.length - 1;
      record.conflict = false;
      if (record.duplicateCount > 0) {
        ctx.duplicateEvents += record.duplicateCount;
        addIssue(ctx, 'duplicate_event', { seq });
      }
      timelineBase.push(record);
    } else {
      ctx.duplicateEventConflicts += 1;
      addIssue(ctx, 'duplicate_event_conflict', { seq, variants: byDigest.size });
      for (const digest of [...byDigest.keys()].sort()) {
        for (const record of byDigest.get(digest)) {
          record.conflict = true;
          record.duplicateCount = byDigest.get(digest).length - 1;
          timelineBase.push(record);
        }
      }
    }
  }
  timelineBase.sort((a, b) => a.seq - b.seq || a.recordDigest.localeCompare(b.recordDigest));
  const timeline = timelineBase.map((record, index) => ({
    position: index + 1,
    seq: record.seq,
    timestamp: record.timestamp,
    actor: record.actor,
    type: record.type,
    status: record.status,
    runStatus: record.runStatus,
    stage: record.stage,
    knownType: record.knownType,
    taskId: record.taskId,
    attempt: record.attempt,
    operationId: record.operationId,
    refs: record.refs,
    recordDigest: record.recordDigest,
    conflict: record.conflict === true,
    duplicateCount: record.duplicateCount ?? 0,
    applied: false,
    stale: false,
    afterStop: false,
    confirmed: false,
    uncertain: false,
    claim: null,
    receiptIds: [],
    issues: [],
  }));

  // gaps between observed seq values.
  const observedSeqs = [...new Set(timeline.map((entry) => entry.seq))].sort((a, b) => a - b);
  const gaps = [];
  const gapAfterSeqs = [];
  for (let index = 1; index < observedSeqs.length; index += 1) {
    const previous = observedSeqs[index - 1];
    const current = observedSeqs[index];
    if (current - previous <= 1) continue;
    const missingCount = current - previous - 1;
    const missing = [];
    const listed = Math.min(missingCount, MAX_GAP_LIST);
    for (let index = 0; index < listed; index += 1) missing.push(previous + 1 + index);
    gaps.push({
      afterSeq: previous,
      beforeSeq: current,
      missingCount,
      missingSeqs: missing,
      truncated: missingCount > listed,
    });
    gapAfterSeqs.push(previous);
    addIssue(ctx, 'sequence_gap', { afterSeq: previous, beforeSeq: current, missingCount });
  }
  const hasGapBefore = (seq) => gapAfterSeqs.some((after) => after < seq);

  // timestamp ordering (only across canonical seq order).
  {
    let highestMs = null;
    let highestSeq = null;
    for (const entry of timeline) {
      if (!entry.timestamp) continue;
      const ms = Date.parse(entry.timestamp);
      if (!Number.isFinite(ms)) continue;
      if (highestMs !== null && ms < highestMs) {
        ctx.timestampOutOfOrder += 1;
        addIssue(ctx, 'timestamp_out_of_order', { seq: entry.seq, afterSeq: highestSeq });
        continue;
      }
      highestMs = ms;
      highestSeq = entry.seq;
    }
  }

  // ---------- receipts ----------
  const rawReceipts = [];
  for (const raw of sections.receipts) {
    const record = normaliseReceipt(raw, scope, ctx);
    if (record) rawReceipts.push(record);
  }
  let receipts = dedupeByKey(rawReceipts, 'receiptId', ctx, 'duplicate_receipt', 'duplicate_receipt_conflict', 'receipts');
  const receiptsById = new Map();
  for (const receipt of receipts) {
    receipt.duplicateCount = receipt.duplicateCount ?? 0;
    const list = receiptsById.get(receipt.receiptId);
    if (list) list.push(receipt);
    else receiptsById.set(receipt.receiptId, [receipt]);
  }
  // reverse links from events: refs.receiptId / refs.receiptIds.
  for (const entry of timeline) {
    const referenced = [];
    if (typeof entry.refs.receiptId === 'string') referenced.push(entry.refs.receiptId);
    if (Array.isArray(entry.refs.receiptIds)) {
      for (const id of entry.refs.receiptIds) if (typeof id === 'string') referenced.push(id);
    }
    for (const receiptId of new Set(referenced)) {
      const candidates = receiptsById.get(receiptId);
      if (!candidates) continue;
      for (const receipt of candidates) {
        if (receipt.eventSeq == null) receipt.eventSeq = entry.seq;
        else if (receipt.eventSeq !== entry.seq) {
          receipt.linkAmbiguous = true;
          addIssue(ctx, 'receipt_link_ambiguous', { seq: entry.seq });
        }
      }
    }
  }
  // operationId fallback for receipts that have no explicit eventSeq.
  const eventByOperationId = new Map();
  for (const entry of timeline) {
    if (!entry.operationId) continue;
    const list = eventByOperationId.get(entry.operationId);
    if (list) list.push(entry);
    else eventByOperationId.set(entry.operationId, [entry]);
  }
  for (const receipt of receipts) {
    if (receipt.eventSeq != null) continue;
    if (receipt.operationId) {
      const matches = eventByOperationId.get(receipt.operationId) ?? [];
      if (matches.length === 1) receipt.eventSeq = matches[0].seq;
      else if (matches.length > 1) {
        receipt.linkAmbiguous = true;
        addIssue(ctx, 'receipt_link_ambiguous', { count: matches.length });
      }
    }
  }
  const eventSeqs = new Set(timeline.map((entry) => entry.seq));
  const entriesBySeq = new Map();
  for (const entry of timeline) {
    const list = entriesBySeq.get(entry.seq);
    if (list) list.push(entry);
    else entriesBySeq.set(entry.seq, [entry]);
  }
  // validate links, attach receipt ids to entries.
  for (const receipt of receipts) {
    if (receipt.eventSeq == null) {
      receipt.linked = false;
      addIssue(ctx, 'unlinked_receipt', {});
      continue;
    }
    if (!eventSeqs.has(receipt.eventSeq)) {
      receipt.linked = false;
      addIssue(ctx, 'orphan_receipt', { afterSeq: receipt.eventSeq });
      continue;
    }
    receipt.linked = true;
    const entries = entriesBySeq.get(receipt.eventSeq) ?? [];
    for (const entry of entries) {
      if (!entry.receiptIds.includes(receipt.receiptId)) entry.receiptIds.push(receipt.receiptId);
      if (receipt.attempt != null && entry.attempt != null && receipt.attempt !== entry.attempt) {
        receipt.attemptMismatch = true;
        addIssue(ctx, 'receipt_attempt_mismatch', { seq: entry.seq });
      }
      if (receipt.operationId && entry.operationId && receipt.operationId !== entry.operationId) {
        receipt.operationMismatch = true;
        addIssue(ctx, 'receipt_operation_mismatch', { seq: entry.seq });
      }
    }
  }

  // receipt summary per event.
  const receiptSummary = new Map();
  for (const entry of timeline) {
    const ids = [...new Set(entry.receiptIds)].sort();
    const linked = ids.flatMap((id) => receiptsById.get(id) ?? []);
    const ambiguousLinks = linked.filter((receipt) => receipt.conflict || receipt.linkAmbiguous || receipt.attemptMismatch || receipt.operationMismatch);
    const usable = linked.filter((receipt) => !ambiguousLinks.includes(receipt));
    let success = 0;
    let failure = 0;
    let pending = 0;
    let unknown = 0;
    for (const receipt of usable) {
      const status = receipt.status;
      if (RECEIPT_SUCCESS.has(status)) success += 1;
      else if (RECEIPT_FAILURE.has(status)) failure += 1;
      else if (RECEIPT_PENDING.has(status)) pending += 1;
      else unknown += 1;
    }
    let status = 'none';
    if (ambiguousLinks.length > 0 || pending > 0 || unknown > 0) status = 'uncertain';
    else if (success > 0 && failure > 0) status = 'uncertain';
    else if (success > 0) status = 'confirmed';
    else if (failure > 0) status = 'failed';
    else if (linked.length > 0) status = 'uncertain';
    receiptSummary.set(entry.seq + ':' + entry.position, {
      receiptIds: ids,
      status,
      success,
      failure,
      pending,
      unknown,
      ambiguousLinks: ambiguousLinks.length,
    });
  }

  // ---------- artifacts ----------
  const rawArtifacts = [];
  for (const raw of sections.artifacts) {
    const record = normaliseArtifact(raw, scope, ctx);
    if (record) rawArtifacts.push(record);
  }
  const artifacts = dedupeByKey(rawArtifacts, 'artifactId', ctx, 'duplicate_artifact', 'duplicate_artifact_conflict', 'artifacts');
  for (const artifact of artifacts) artifact.duplicateCount = artifact.duplicateCount ?? 0;
  artifacts.sort((a, b) => (a.seq ?? Number.MAX_SAFE_INTEGER) - (b.seq ?? Number.MAX_SAFE_INTEGER)
    || String(a.timestamp ?? '').localeCompare(String(b.timestamp ?? ''))
    || String(a.artifactId).localeCompare(String(b.artifactId)));

  // ---------- checkpoints ----------
  const rawCheckpoints = [];
  for (const raw of sections.checkpoints) {
    const record = normaliseCheckpoint(raw, scope, ctx);
    if (record) rawCheckpoints.push(record);
  }
  const checkpoints = dedupeByKey(rawCheckpoints, 'checkpointId', ctx, 'duplicate_checkpoint', 'duplicate_checkpoint_conflict', 'checkpoints');
  for (const checkpoint of checkpoints) checkpoint.duplicateCount = checkpoint.duplicateCount ?? 0;
  const maxEventSeq = observedSeqs.length ? observedSeqs[observedSeqs.length - 1] : 0;
  for (const checkpoint of checkpoints) {
    if (checkpoint.lastEventSeq != null && checkpoint.lastEventSeq > maxEventSeq) {
      checkpoint.beyondStream = true;
      addIssue(ctx, 'checkpoint_beyond_stream', { seq: checkpoint.lastEventSeq });
    }
  }
  checkpoints.sort((a, b) => (a.lastEventSeq ?? a.seq ?? -1) - (b.lastEventSeq ?? b.seq ?? -1)
    || String(a.timestamp ?? '').localeCompare(String(b.timestamp ?? ''))
    || String(a.checkpointId).localeCompare(String(b.checkpointId)));

  // ---------- approvals ----------
  const rawApprovals = [];
  for (const raw of sections.approvals) {
    const record = normaliseApproval(raw, scope, ctx);
    if (record) rawApprovals.push(record);
  }
  const approvals = dedupeByKey(rawApprovals, 'approvalId', ctx, 'duplicate_approval', 'duplicate_approval_conflict', 'approvals');
  for (const approval of approvals) approval.duplicateCount = approval.duplicateCount ?? 0;
  approvals.sort((a, b) => (a.seq ?? Number.MAX_SAFE_INTEGER) - (b.seq ?? Number.MAX_SAFE_INTEGER)
    || String(a.timestamp ?? '').localeCompare(String(b.timestamp ?? ''))
    || String(a.approvalId).localeCompare(String(b.approvalId)));
  const approvalById = new Map();
  const conflictedApprovalIds = new Set();
  for (const approval of approvals) {
    if (approval.conflict) conflictedApprovalIds.add(approval.approvalId);
    else approvalById.set(approval.approvalId, approval);
  }

  // ---------- stage / state reconstruction ----------
  const stageStates = new Map();
  for (const stage of EXECUTION_REPLAY_STAGES) {
    stageStates.set(stage, {
      stage,
      status: 'not_started',
      confirmed: false,
      uncertain: false,
      firstSeq: null,
      lastSeq: null,
      eventCount: 0,
      attempts: new Set(),
      receiptIds: new Set(),
    });
  }
  const attemptHighWater = new Map();
  const seenStages = new Set();
  const transitions = [];
  let lastRunStatus = null;
  let lastApplied = null;
  let deliverySeen = false;
  let stopRequested = false;
  let stopResolved = false;
  let stopRevoked = false;
  let stopRequestedAtSeq = null;
  let stopResolvedAtSeq = null;
  let stopReason = null;
  let stopRequestedBy = null;
  const stopHistory = [];

  const snapshotStop = () => {
    stopHistory.push({
      requested: stopRequested,
      resolved: stopResolved,
      pending: stopRequested && !stopResolved,
      revoked: stopRevoked,
      reason: stopReason,
      requestedAtSeq: stopRequestedAtSeq,
      resolvedAtSeq: stopResolvedAtSeq,
      requestedBy: stopRequestedBy,
    });
    stopRequested = false;
    stopResolved = false;
    stopRevoked = false;
    stopRequestedAtSeq = null;
    stopResolvedAtSeq = null;
    stopReason = null;
    stopRequestedBy = null;
  };
  const touchStage = (stageState, entry) => {
    stageState.eventCount += 1;
    if (stageState.firstSeq == null) stageState.firstSeq = entry.seq;
    stageState.lastSeq = entry.seq;
    if (entry.attempt != null) stageState.attempts.add(entry.attempt);
    for (const id of entry.receiptIds) stageState.receiptIds.add(id);
  };
  const addTransition = (entry, from, to) => {
    const allowed = EXECUTION_REPLAY_STATUS_TRANSITIONS[from]?.includes(to) === true;
    const transition = { seq: entry.seq, from, to, allowed };
    transitions.push(transition);
    if (!allowed) addIssue(ctx, 'inconsistent_status_transition', { seq: entry.seq, stage: entry.stage ?? undefined });
    return allowed;
  };
  const validateApprovalsFor = (entry) => {
    const ids = [];
    if (typeof entry.refs.approvalId === 'string') ids.push(entry.refs.approvalId);
    if (Array.isArray(entry.refs.approvalIds)) {
      for (const id of entry.refs.approvalIds) if (typeof id === 'string') ids.push(id);
    }
    if (!ids.length) return { checked: false, valid: true };
    let valid = true;
    for (const id of [...new Set(ids)]) {
      if (conflictedApprovalIds.has(id) || !approvalById.has(id)) {
        addIssue(ctx, 'missing_approval', { seq: entry.seq, stage: 'authorize' });
        valid = false;
        continue;
      }
      const approval = approvalById.get(id);
      if (approval.status !== 'granted') {
        addIssue(ctx, 'approval_not_granted', { seq: entry.seq, stage: 'authorize' });
        valid = false;
      }
    }
    return { checked: true, valid };
  };

  for (const entry of timeline) {
    const classification = classifyEventType(entry.type);
    entry.knownType = classification.known;
    entry.stage = classification.stage;
    if (!classification.known) {
      ctx.unknownEventTypes += 1;
      addIssue(ctx, 'unknown_event_type', { seq: entry.seq });
      continue;
    }
    if (entry.conflict) continue;

    if (classification.resetsAttempts) attemptHighWater.clear();
    if (classification.resumes && stopRequested) snapshotStop();
    if (Number.isInteger(entry.attempt)) {
      const taskKey = entry.taskId ?? '__run__';
      const previousHigh = attemptHighWater.get(taskKey) ?? 0;
      if (entry.attempt < previousHigh) {
        entry.stale = true;
        ctx.staleAttempts += 1;
        addIssue(ctx, 'stale_attempt', { seq: entry.seq, stage: entry.stage ?? undefined, attempt: entry.attempt, afterSeq: previousHigh });
        continue;
      }
      attemptHighWater.set(taskKey, Math.max(previousHigh, entry.attempt));
    }

    if (entry.runStatus) {
      const runStatus = entry.runStatus;
      if (!Object.hasOwn(EXECUTION_REPLAY_STATUS_TRANSITIONS, runStatus)) {
        addIssue(ctx, 'unknown_run_status', { seq: entry.seq });
      } else if (lastRunStatus && lastRunStatus !== runStatus) {
        addTransition(entry, lastRunStatus, runStatus);
      } else if (lastRunStatus && lastRunStatus === runStatus) {
        transitions.push({ seq: entry.seq, from: lastRunStatus, to: runStatus, allowed: true });
      }
      if (runStatus === 'stopping' || runStatus === 'cancelled') {
        stopRequested = true;
        if (stopRequestedAtSeq == null) stopRequestedAtSeq = entry.seq;
        if (runStatus === 'cancelled') {
          stopResolved = true;
          if (stopResolvedAtSeq == null) stopResolvedAtSeq = entry.seq;
        }
      }
      lastRunStatus = runStatus;
    }

    const stage = entry.stage;
    if (stage == null) {
      entry.applied = true;
      entry.claim = deriveClaim(classification, entry.status, ctx, entry.seq);
      lastApplied = entry;
      continue;
    }

    const claim = deriveClaim(classification, entry.status, ctx, entry.seq);

    if (stage === 'stop') {
      entry.applied = true;
      entry.claim = claim;
      const stageState = stageStates.get('stop');
      touchStage(stageState, entry);
      stopRequested = true;
      if (stopRequestedAtSeq == null) stopRequestedAtSeq = entry.seq;
      if (entry.type === 'stop_requested') {
        stopRequestedBy = entry.actor ?? stopRequestedBy;
        if (typeof entry.refs.reason === 'string') stopReason = entry.refs.reason;
      }
      if (entry.type === 'authorization_revoked') stopRevoked = true;
      if (entry.type === 'run_cancelled' || (entry.type === 'stop' && claim === 'success')) {
        stopResolved = true;
        if (stopResolvedAtSeq == null) stopResolvedAtSeq = entry.seq;
      }
      if (claim === 'failed' || claim === 'blocked') {
        stageState.status = claim === 'blocked' ? 'blocked' : 'failed';
        stageState.confirmed = false;
        stageState.uncertain = false;
      } else if (stopResolved) {
        stageState.status = 'completed';
        stageState.confirmed = true;
        stageState.uncertain = false;
        entry.confirmed = true;
      } else {
        stageState.status = 'started';
        stageState.confirmed = false;
        stageState.uncertain = false;
      }
      lastApplied = entry;
      continue;
    }

    if (stopRequested && !classification.resumes && claim === 'success') {
      // After a stop barrier a non-stop claim cannot be applied as success.
      entry.afterStop = true;
      addIssue(ctx, 'success_after_stop', { seq: entry.seq, stage });
      continue;
    }

    if (deliverySeen && stage !== 'delivery' && stage !== 'stop') {
      addIssue(ctx, 'transition_after_delivery', { seq: entry.seq, stage });
      continue;
    }

    const prerequisite = STAGE_PREREQUISITE[stage];
    if (prerequisite && !seenStages.has(prerequisite)) {
      if (hasGapBefore(entry.seq)) addIssue(ctx, 'stage_prerequisite_not_observed', { seq: entry.seq, stage });
      else addIssue(ctx, 'inconsistent_stage_transition', { seq: entry.seq, stage });
    }

    entry.applied = true;
    entry.claim = claim;
    const stageState = stageStates.get(stage);
    touchStage(stageState, entry);
    seenStages.add(stage);

    if (claim === 'success') {
      let confirmed = true;
      let uncertain = false;
      let failed = false;
      if (RECEIPT_REQUIRED_STAGE_SET.has(stage)) {
        const summary = receiptSummary.get(entry.seq + ':' + entry.position);
        if (summary.status === 'confirmed') {
          confirmed = true;
        } else if (summary.status === 'failed') {
          confirmed = false;
          failed = true;
          addIssue(ctx, 'receipt_contradicts_event', { seq: entry.seq, stage });
        } else {
          confirmed = false;
          uncertain = true;
          addIssue(ctx, summary.status === 'none' ? 'missing_receipt' : 'ambiguous_receipt', { seq: entry.seq, stage });
        }
      }
      if (stage === 'authorize') {
        const approvalCheck = validateApprovalsFor(entry);
        if (!approvalCheck.valid) {
          confirmed = false;
          uncertain = true;
        }
      }
      if (failed) {
        stageState.status = 'failed';
        stageState.confirmed = false;
        stageState.uncertain = false;
        entry.confirmed = false;
      } else if (uncertain) {
        stageState.status = 'uncertain';
        stageState.confirmed = false;
        stageState.uncertain = true;
        entry.uncertain = true;
      } else {
        stageState.status = 'completed';
        stageState.confirmed = confirmed;
        stageState.uncertain = false;
        entry.confirmed = true;
      }
      if (stage === 'delivery' && stageState.status === 'completed' && stageState.confirmed) {
        deliverySeen = true;
      } else if (stage === 'delivery') {
        deliverySeen = true;
      }
    } else if (claim === 'failed' || claim === 'blocked') {
      stageState.status = claim === 'blocked' ? 'blocked' : 'failed';
      stageState.confirmed = false;
      stageState.uncertain = false;
    } else if (claim === 'stopped') {
      stageState.status = 'stopped';
      stageState.confirmed = false;
      stageState.uncertain = false;
    } else if (claim === 'started') {
      stageState.status = 'started';
      stageState.confirmed = false;
      stageState.uncertain = false;
    } else {
      // neutral: the event is applied for visibility but does not change status
      entry.applied = true;
    }
    lastApplied = entry;
  }

  const deliveryState = stageStates.get('delivery');
  const deliveredConfirmed = deliveryState.status === 'completed' && deliveryState.confirmed;

  // stop snapshot for the DTO
  const stop = {
    requested: stopRequested,
    resolved: stopResolved,
    pending: stopRequested && !stopResolved,
    revoked: stopRevoked,
    reason: stopReason,
    requestedAtSeq: stopRequestedAtSeq,
    resolvedAtSeq: stopResolvedAtSeq,
    requestedBy: stopRequestedBy,
  };

  // ---------- issues cleanup, counts, integrity ----------
  // de-duplicate identical issue objects (e.g. mismatch repeated per conflict variant).
  const seenIssues = new Set();
  const issues = [];
  for (const issue of ctx.issues) {
    const key = canonicalJson(issue);
    if (seenIssues.has(key)) continue;
    seenIssues.add(key);
    issues.push(issue);
  }
  issues.sort((a, b) => (a.seq ?? -1) - (b.seq ?? -1)
    || String(a.code).localeCompare(String(b.code))
    || String(a.stage ?? '').localeCompare(String(b.stage ?? ''))
    || canonicalJson(a).localeCompare(canonicalJson(b)));

  if (ctx.missingRunId > 0 || ctx.missingCorrelationId > 0) {
    addIssue({ issues, redaction: ctx.redaction }, 'missing_scope_field', {
      missingRunId: ctx.missingRunId,
      missingCorrelationId: ctx.missingCorrelationId,
    });
  }
  const excludedTotal = Object.values(ctx.excluded).reduce((sum, value) => sum + value, 0);
  if (excludedTotal > 0) {
    addIssue({ issues, redaction: ctx.redaction }, 'excluded_out_of_scope', { excluded: { ...ctx.excluded } });
  }
  // sort again after late additions (they have no seq and sort first by code).
  issues.sort((a, b) => (a.seq ?? -1) - (b.seq ?? -1)
    || String(a.code).localeCompare(String(b.code))
    || String(a.stage ?? '').localeCompare(String(b.stage ?? ''))
    || canonicalJson(a).localeCompare(canonicalJson(b)));

  const countIssue = (code) => issues.filter((issue) => issue.code === code).length;
  const stages = EXECUTION_REPLAY_STAGES.map((stage) => {
    const state = stageStates.get(stage);
    return {
      stage,
      status: state.status,
      confirmed: state.confirmed,
      uncertain: state.uncertain,
      firstSeq: state.firstSeq,
      lastSeq: state.lastSeq,
      eventCount: state.eventCount,
      attempts: [...state.attempts].sort((a, b) => a - b),
      receiptIds: [...state.receiptIds].sort(),
      issueCodes: [...new Set(issues.filter((issue) => issue.stage === stage).map((issue) => issue.code))].sort(),
    };
  });
  const uncertainStages = stages.filter((stage) => stage.status === 'uncertain').length;
  const allIssues = issues;
  const errorCount = allIssues.filter((issue) => issue.severity === 'error').length;

  const integrity = {
    complete: gaps.length === 0,
    clean: gaps.length === 0 && errorCount === 0,
    errorCount,
    warningCount: allIssues.filter((issue) => issue.severity === 'warning').length,
    gaps,
    outOfOrderEvents: ctx.outOfOrderEvents,
    timestampOutOfOrder: ctx.timestampOutOfOrder,
    duplicateEvents: ctx.duplicateEvents,
    duplicateEventConflicts: ctx.duplicateEventConflicts,
    unknownEventTypes: ctx.unknownEventTypes,
    unknownEventStatuses: countIssue('unknown_event_status'),
    unknownRunStatuses: countIssue('unknown_run_status'),
    invalidRecords: ctx.invalidRecords,
    staleAttempts: ctx.staleAttempts,
    inconsistentStageTransitions: countIssue('inconsistent_stage_transition'),
    inconsistentStatusTransitions: countIssue('inconsistent_status_transition'),
    inconsistentTransitions: countIssue('inconsistent_stage_transition') + countIssue('inconsistent_status_transition'),
    uncertainEvents: timeline.filter((entry) => entry.uncertain).length,
    uncertainStages,
    missingReceipts: countIssue('missing_receipt'),
    ambiguousReceipts: countIssue('ambiguous_receipt'),
    missingApprovals: countIssue('missing_approval'),
    excludedRecords: { ...ctx.excluded },
  };

  // ---------- outcome ----------
  let baseStatus;
  let baseConfirmed = false;
  let baseTerminal = false;
  if (deliveredConfirmed) {
    baseStatus = 'delivered';
    baseConfirmed = true;
    baseTerminal = true;
  } else if (stopRequested || stopResolved) {
    baseStatus = stopResolved ? 'stopped' : 'stopping';
    baseConfirmed = stopResolved;
    baseTerminal = stopResolved;
  } else if (!lastApplied) {
    baseStatus = 'empty';
  } else if (!lastApplied.stage) {
    baseStatus = lastApplied.claim === 'failed' || lastApplied.claim === 'blocked' ? 'blocked' : 'in_progress';
  } else {
    const state = stageStates.get(lastApplied.stage);
    if (state.status === 'failed') baseStatus = 'failed';
    else if (state.status === 'blocked') baseStatus = 'blocked';
    else if (state.status === 'uncertain') baseStatus = 'uncertain';
    else if (state.status === 'stopped') baseStatus = 'stopping';
    else baseStatus = 'in_progress';
  }
  let outcomeStatus = baseStatus;
  let claimedStatus = null;
  if ((baseStatus === 'delivered' || baseStatus === 'stopped') && !integrity.clean) {
    outcomeStatus = 'uncertain';
    claimedStatus = baseStatus;
  }
  const confirmed = baseConfirmed && integrity.clean;
  const outcome = {
    status: outcomeStatus,
    claimedStatus,
    confirmed,
    uncertain: !integrity.clean,
    terminal: outcomeStatus === 'delivered' || outcomeStatus === 'stopped',
    lastStage: lastApplied?.stage ?? null,
    lastSeq: lastApplied?.seq ?? null,
    observedStatus: lastRunStatus,
  };

  // ---------- observation (for fresh-execution checks) ----------
  const observedOperationIds = new Set();
  const observedAuthorizationIds = new Set();
  for (const entry of timeline) {
    if (entry.operationId) observedOperationIds.add(entry.operationId);
    if (Array.isArray(entry.refs.operationIds)) for (const id of entry.refs.operationIds) if (typeof id === 'string') observedOperationIds.add(id);
    if (typeof entry.refs.grantId === 'string') observedAuthorizationIds.add(entry.refs.grantId);
    if (typeof entry.refs.approvalId === 'string') observedAuthorizationIds.add(entry.refs.approvalId);
    if (Array.isArray(entry.refs.approvalIds)) for (const id of entry.refs.approvalIds) if (typeof id === 'string') observedAuthorizationIds.add(id);
  }
  for (const receipt of receipts) {
    if (receipt.operationId) observedOperationIds.add(receipt.operationId);
  }
  for (const artifact of artifacts) {
    if (artifact.operationId) observedOperationIds.add(artifact.operationId);
  }
  for (const approval of approvals) {
    observedAuthorizationIds.add(approval.approvalId);
    if (approval.operationId) observedOperationIds.add(approval.operationId);
  }
  const observation = {
    observedOperationIds: [...observedOperationIds].sort(),
    observedAuthorizationIds: [...observedAuthorizationIds].sort(),
  };

  const executionBoundary = {
    replayReadOnly: true,
    replayCanExecute: false,
    replayCanCancel: false,
    replayCanRetry: false,
    replayCanApprove: false,
    replayCanInvokeTools: false,
    replayCanReserveBudget: false,
    replayCanMutateLedger: false,
    newExecutionRequired: true,
    newExecution: {
      operationId: null,
      authorization: null,
      freshOperationIdRequired: true,
      freshAuthorizationRequired: true,
      issuedOutsideReplay: true,
      reusable: false,
    },
    note: 'Replay is read-only evidence. Starting a new execution requires a fresh operationId and fresh authorization issued outside replay; nothing observed here can be consumed, reused, or replayed as authority.',
  };

  const title = nonEmptyString(input.title) ? scrubText(input.title, markers, ctx.redaction) : null;

  const replay = {
    schema: EXECUTION_REPLAY_SCHEMA,
    version: EXECUTION_REPLAY_VERSION,
    readOnly: true,
    capabilities: EXECUTION_REPLAY_CAPABILITIES,
    scope: {
      correlationId: scope.correlationId == null ? null : scrubText(scope.correlationId, markers, ctx.redaction),
      runId: scope.runId == null ? null : scrubText(scope.runId, markers, ctx.redaction),
    },
    title,
    sourceCounts: {
      events: sections.events.length,
      receipts: sections.receipts.length,
      artifacts: sections.artifacts.length,
      checkpoints: sections.checkpoints.length,
      approvals: sections.approvals.length,
      timelineEvents: timeline.length,
      excluded: { ...ctx.excluded },
    },
    timeline,
    stages,
    outcome,
    stop,
    stopHistory,
    statusTransitions: transitions,
    receipts: [...receipts].sort((a, b) => (a.seq ?? Number.MAX_SAFE_INTEGER) - (b.seq ?? Number.MAX_SAFE_INTEGER)
      || String(a.timestamp ?? '').localeCompare(String(b.timestamp ?? ''))
      || String(a.receiptId).localeCompare(String(b.receiptId))),
    artifacts,
    checkpoints,
    approvals,
    integrity,
    issues,
    redactions: { ...ctx.redaction },
    executionBoundary,
    observation,
    digest: null,
  };
  const digest = digestExecutionReplay(replay);
  replay.digest = `sha256:${digest}`;
  return deepFreeze(replay);
}

/**
 * Deterministic digest of a replay DTO (excludes the digest field itself).
 * @param {object} replay
 * @returns {string} 64 lowercase hex characters
 */
export function digestExecutionReplay(replay) {
  if (!isPlainObject(replay)) throw new ExecutionReplayError('invalid_replay', 'A replay object is required.');
  const copy = {};
  for (const key of Object.keys(replay)) {
    if (key === 'digest') continue;
    copy[key] = replay[key];
  }
  return sha256Hex(canonicalJson(copy));
}

/**
 * Create a read-only replay viewer facade. The returned frozen object exposes
 * only `replay()` (plus schema/version/capabilities); it has no execute,
 * cancel, retry, approve, budget or ledger methods.
 *
 * @param {object} [defaultOptions]
 * @returns {object} frozen viewer
 */
export function createExecutionReplayViewer(defaultOptions = {}) {
  const defaults = isPlainObject(defaultOptions) ? { ...defaultOptions } : {};
  if (Array.isArray(defaultOptions?.sensitiveMarkers)) {
    defaults.sensitiveMarkers = [...defaultOptions.sensitiveMarkers];
  }
  const viewer = {
    schema: EXECUTION_REPLAY_SCHEMA,
    version: EXECUTION_REPLAY_VERSION,
    capabilities: EXECUTION_REPLAY_CAPABILITIES,
    replay(input, options = {}) {
      const merged = { ...defaults, ...options };
      if (Array.isArray(defaults.sensitiveMarkers) && Array.isArray(options?.sensitiveMarkers)) {
        merged.sensitiveMarkers = [...defaults.sensitiveMarkers, ...options.sensitiveMarkers];
      }
      return buildExecutionReplay(input, merged);
    },
  };
  return Object.freeze(viewer);
}

/**
 * Pure, read-only freshness check for a proposed new execution identity.
 *
 * This never grants authorization: it only reports whether a caller-supplied
 * operationId/authorizationId differs from everything the replay observed.
 * Actual authorization must still be issued outside replay by the owner.
 *
 * @param {object} replay a replay DTO
 * @param {{operationId?: string, authorizationId?: string}} request
 * @returns {object} frozen { fresh, reasons, grantsAuthorization: false, ... }
 */
export function checkFreshExecutionIdentity(replay, request = {}) {
  if (!isPlainObject(replay) || replay.schema !== EXECUTION_REPLAY_SCHEMA) {
    throw new ExecutionReplayError('invalid_replay', 'A replay DTO with the execution replay schema is required.');
  }
  const operationId = nonEmptyString(request?.operationId);
  const authorizationId = nonEmptyString(request?.authorizationId);
  const reasons = [];
  const observedOps = new Set(Array.isArray(replay.observation?.observedOperationIds) ? replay.observation.observedOperationIds : []);
  const observedAuths = new Set(Array.isArray(replay.observation?.observedAuthorizationIds) ? replay.observation.observedAuthorizationIds : []);
  if (!operationId) reasons.push('missing_operation_id');
  else if (observedOps.has(operationId)) reasons.push('operation_id_reused');
  if (!authorizationId) reasons.push('missing_authorization_id');
  else if (observedAuths.has(authorizationId)) reasons.push('authorization_id_reused');
  return deepFreeze({
    fresh: reasons.length === 0,
    reasons,
    operationId: operationId ?? null,
    authorizationId: authorizationId ?? null,
    grantsAuthorization: false,
    mustBeAuthorizedOutsideReplay: true,
  });
}
