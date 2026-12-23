// V7.1 P1-07 (SW-393) — read-only SQLite -> adaptive scorecard outcome adapter.
//
// The pure lifecycle -> scorecard adapter (scorecardOutcomeAdapter.js) accepts
// a persisted `shall.v7Lifecycle.run.v1` document, the optional persisted
// integration state and optional caller cost receipts. This module loads those
// persisted documents from the REAL 67-migration SQLite schema, strips every
// field the scorecard adapter does not read (content-free projection with
// redaction), then hands the sanitized lifecycle doc / integration state to
// that adapter and runs the pure core.
//
// What is read from SQLite (SELECT only):
//   - workforce_settings['v7.lifecycle.run.<runId>']  — one lifecycle run doc
//   - workforce_settings['v7.lifecycle.integration.state'] — persisted queue
//     state + run bindings (projection keeps only the queues/candidate for the
//     candidate bound to this run)
//   - caller-supplied cost receipts: the 67-migration schema persists no
//     scorecard cost receipt for lifecycle attempts (there is no such table or
//     settings key), so cost can only come from explicit `costReceipts`
//     caller input. Absent stays absent -> `unpriced` / costMinor null.
//   - caller labels (taskType, difficultyBucket, sensitivity, policyArm),
//     policy and `now` are REQUIRED at the bundle builder. Nothing is guessed:
//     labels cannot be read from the lifecycle doc, and no wall clock exists.
//
// Hard boundaries:
//   - read-only: only `db.prepare('SELECT ...').get(...)` is issued. The
//     convenience entry point opens `new DatabaseSync(path, { readOnly: true })`
//     and closes it. No mutating SQL, no transaction, no write, no persistence,
//     no scheduler/route/UI/provider call. Bytes are unchanged (tested).
//   - no fabricated facts: missing provider/model stay null and attempts stay
//     unrecordable; missing independent review stays outcome null with
//     blockers; missing cost stays unpriced/null. The underlying adapter's
//     blockers are preserved verbatim.
//   - content-free output + redaction: the sanitized lifecycle view keeps only
//     fields the scorecard adapter reads. Goal text, titles, task instructions,
//     finding statements, error messages, output digests, evidence expected /
//     observed payloads, changed file lists etc. are never copied. Every
//     retained free-text value passes `redactSecrets` and a length limit; an
//     identifier that redaction truncates/changes is replaced by a stable
//     `sha256:<hex>` token so equality between the compared identities is
//     preserved. Acceptance criterion statements are retained (redacted,
//     bounded) because the core requires a criterion description and the
//     upstream adapter reads `task.acceptanceCriteria[].statement`.
//   - deterministic: fixed ordering (arrays keep persisted order; queue keys
//     are sorted), no clock, randomness, filesystem or network access. `now`
//     is injected by the caller and only passed through to the core.
//   - deep frozen: the sources and the built bundle are deeply frozen. Parsed
//     rows are newly constructed projections; input objects are not mutated.
//
// Directive anchors:
//   docs/implementation/workstreams/v71-p107-scorecard-adapter.md
//   docs/implementation/workstreams/v71-p107-scorecard-sqlite-adapter.md
//   apps/local-runtime/src/scorecardOutcomeAdapter.js
//   apps/local-runtime/src/lifecycleRuntime.js (workforce_settings layout)
//   apps/local-runtime/src/lifecycleIntegration.js (integration state layout)
//   packages/shall-store/migrations/ (real 67-migration schema)
//   packages/shall-product/src/projectHealth.js (redactSecrets)
//
// Import:
//   import { buildScorecardFromSqlite } from
//     './apps/local-runtime/src/scorecardSqliteAdapter.js';

import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { redactSecrets } from '../../../packages/shall-product/src/projectHealth.js';
import {
  SCORECARD_OUTCOME_INTEGRATION_STATE_SCHEMA,
  SCORECARD_OUTCOME_LIFECYCLE_SCHEMA,
  SCORECARD_OUTCOME_LIFECYCLE_VERSION,
  buildLifecycleScorecardReport,
} from './scorecardOutcomeAdapter.js';

export const SCORECARD_SQLITE_ADAPTER_SCHEMA = 'shall.scorecardSqliteAdapter.v1';
export const SCORECARD_SQLITE_ADAPTER_VERSION = 1;
export const SCORECARD_SQLITE_SOURCES_SCHEMA = 'shall.scorecardSqliteAdapter.sources.v1';
export const SCORECARD_SQLITE_SOURCES_VERSION = 1;
export const SCORECARD_SQLITE_ADAPTER_INPUT_SCHEMA = 'shall.scorecardSqliteAdapter.input.v1';
export const SCORECARD_SQLITE_PROVENANCE_SCHEMA = 'shall.scorecardSqliteAdapter.provenance.v1';
export const SCORECARD_SQLITE_LIFECYCLE_SCHEMA = SCORECARD_OUTCOME_LIFECYCLE_SCHEMA;
export const SCORECARD_SQLITE_LIFECYCLE_VERSION = SCORECARD_OUTCOME_LIFECYCLE_VERSION;
export const SCORECARD_SQLITE_LIFECYCLE_KEY_PREFIX = 'v7.lifecycle.run.';
export const SCORECARD_SQLITE_INTEGRATION_SETTINGS_KEY = 'v7.lifecycle.integration.state';
export const SCORECARD_SQLITE_INTEGRATION_STATE_SCHEMA = SCORECARD_OUTCOME_INTEGRATION_STATE_SCHEMA;
export const SCORECARD_SQLITE_INTEGRATION_STATE_VERSION = 1;
export const SCORECARD_SQLITE_CHAR_LIMITS = Object.freeze({
  identifier: 160,
  text: 200,
  statement: 500,
});

export const SCORECARD_SQLITE_LIMITATIONS = Object.freeze([
  'Reads exactly one lifecycle run (workforce_settings key v7.lifecycle.run.<runId>) and the single persisted integration state key. It never lists or merges multiple runs; a multi-run ledger needs a future owner.',
  'The 67-migration schema persists no scorecard cost receipt for lifecycle attempts. Cost receipts exist only as explicit caller input (options.costReceipts), never derived from cost_records, spending state or labels; absent is unpriced/null, never zero.',
  'The returned lifecycle/integration views are sanitized projections: only fields read by scorecardOutcomeAdapter are retained; free text is redacted and bounded. Acceptance criterion statements (redacted, bounded) are the single retained prose because the core requires a criterion description.',
  'Caller labels (taskType, difficultyBucket, sensitivity, policyArm), policy and now are required. Missing labels produce the underlying adapter blockers; there is no default policy and no wall clock.',
  'The loader re-checks the persisted document shapes the adapter itself validates. It does not verify a lifecycle digest, actor authority, git refs, artifact bytes or reviewer identity outside those adapter checks; delivery verification remains record verification.',
  'No app.js, route, UI, scheduler, persistence, package export or provider is wired. The adapter only reads and returns frozen data; no automatic routing action exists.',
  'A caller-owned database handle is trusted to be read-only. The convenience entry point opens DatabaseSync with readOnly: true and closes it; for a WAL-free database the file bytes are unchanged (tested by SHA-256).',
]);

export class ScorecardSqliteAdapterError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ScorecardSqliteAdapterError';
    this.code = code;
  }
}

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const nonEmptyString = (value) => typeof value === 'string' && value.trim().length > 0;

const FULL_SHA_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const LIFECYCLE_STATUSES = new Set([
  'ask', 'plan', 'authorized', 'executing', 'review', 'correction', 're_review',
  'stopping', 'cancelled', 'blocked', 'ready_for_integration', 'delivered',
]);

function fail(code, message) {
  throw new ScorecardSqliteAdapterError(code, message);
}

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

function sha256Hex(text) {
  return createHash('sha256').update(String(text), 'utf8').digest('hex');
}

function project(out, key, value, transform) {
  if (value === undefined) return;
  out[key] = value === null ? null : transform(value);
}

/**
 * Equality-preserving identifier projection. A short, unchanged identifier is
 * kept verbatim; anything redaction alters, trims or truncates becomes a
 * stable digest token (so two equal ids still compare equal and two different
 * ids never collapse onto the same truncated prefix).
 */
function safeIdentifier(value) {
  if (typeof value !== 'string' || value.trim() === '') return null;
  const redacted = redactSecrets(value, SCORECARD_SQLITE_CHAR_LIMITS.identifier);
  if (redacted === value) return value;
  return `sha256:${sha256Hex(value)}`;
}

/** Redacted, bounded free text; empty stays null. */
function safeText(value, maxLength = SCORECARD_SQLITE_CHAR_LIMITS.text) {
  if (typeof value !== 'string') return null;
  const out = redactSecrets(value, maxLength);
  return out === '' ? null : out;
}

/**
 * Equality-safe literal projection: only an exact, already-redacted value is
 * kept; anything else becomes null so the adapter comparison fails closed.
 */
function safeLiteral(value, maxLength = 80) {
  if (typeof value !== 'string' || value.length > maxLength) return null;
  const out = redactSecrets(value, maxLength);
  return out === value ? value : null;
}

function safeTimestamp(value) {
  if (typeof value !== 'string' || value.length > 64) return null;
  return Number.isFinite(Date.parse(value)) ? value : null;
}

function safeSha(value) {
  return typeof value === 'string' && FULL_SHA_RE.test(value) ? value : null;
}

function safeIdentityField(out, key, value) {
  if (value === undefined) return;
  if (value === null) { out[key] = null; return; }
  if (typeof value === 'string') {
    if (value === '') { out[key] = ''; return; }
    const identifier = safeIdentifier(value);
    out[key] = identifier === null ? '[invalid]' : identifier;
    return;
  }
  // A present non-string value must stay "present and mismatching" instead of
  // silently becoming absent (which would weaken a cost metadata comparison).
  out[key] = '[invalid]';
}

function sanitizeAcceptanceCriterion(raw) {
  if (!isRecord(raw)) return {};
  const out = {};
  project(out, 'id', raw.id, safeIdentifier);
  project(out, 'statement', raw.statement, (value) => safeText(value, SCORECARD_SQLITE_CHAR_LIMITS.statement));
  return out;
}

function sanitizeTask(raw) {
  if (!isRecord(raw) || !nonEmptyString(raw.id)) {
    fail('scorecard_sqlite/invalid_lifecycle_doc', 'every persisted lifecycle task needs a non-empty id');
  }
  const out = { id: safeIdentifier(raw.id) };
  if (Number.isInteger(raw.attempt)) out.attempt = raw.attempt;
  project(out, 'identity', raw.identity, safeIdentifier);
  project(out, 'role', raw.role, safeIdentifier);
  if (Array.isArray(raw.acceptanceCriteria)) {
    out.acceptanceCriteria = raw.acceptanceCriteria.map(sanitizeAcceptanceCriterion);
  }
  return out;
}

const EVENT_TYPES = new Set([
  'run_planned', 'plan_edited', 'task_dispatch_intent', 'outcome_rejected', 'integration_delivered',
]);

function sanitizeEvent(raw) {
  if (!isRecord(raw)) return null;
  const type = safeLiteral(raw.type, 80);
  if (type === null || !EVENT_TYPES.has(type)) return null;
  const out = { type };
  if (type === 'run_planned' || type === 'plan_edited') {
    if (Number.isInteger(raw.planRevision)) out.planRevision = raw.planRevision;
    project(out, 'at', raw.at, safeTimestamp);
    return out;
  }
  if (type === 'task_dispatch_intent') {
    project(out, 'taskId', raw.taskId, safeIdentifier);
    if (Number.isInteger(raw.planRevision)) out.planRevision = raw.planRevision;
    if (Number.isInteger(raw.attempt)) out.attempt = raw.attempt;
    if (Number.isInteger(raw.seq)) out.seq = raw.seq;
    project(out, 'phase', raw.phase, (value) => safeLiteral(value, 40));
    project(out, 'at', raw.at, safeTimestamp);
    return out;
  }
  if (type === 'outcome_rejected') {
    project(out, 'phase', raw.phase, (value) => safeLiteral(value, 40));
    project(out, 'taskId', raw.taskId, safeIdentifier);
    if (Number.isInteger(raw.attempt)) out.attempt = raw.attempt;
    project(out, 'code', raw.code, safeText);
    if (Number.isInteger(raw.seq)) out.seq = raw.seq;
    return out;
  }
  // integration_delivered
  project(out, 'candidateId', raw.candidateId, safeIdentifier);
  project(out, 'integratedSha', raw.integratedSha, safeSha);
  project(out, 'verifiedRefSha', raw.verifiedRefSha, safeSha);
  return out;
}

function sanitizeReceipt(raw) {
  if (!isRecord(raw)) return null;
  const kind = safeLiteral(raw.kind, 80);
  if (kind !== 'prompt_outcome') return null;
  const phase = safeLiteral(raw.phase, 40);
  if (phase !== 'implement' && phase !== 'correction' && phase !== 'review') return null;
  const out = { kind: 'prompt_outcome', phase };
  project(out, 'taskId', raw.taskId, safeIdentifier);
  if (Number.isInteger(raw.attempt)) out.attempt = raw.attempt;
  project(out, 'promptId', raw.promptId, safeIdentifier);
  project(out, 'promptStatus', raw.promptStatus, (value) => safeLiteral(value, 80));
  if (typeof raw.accepted === 'boolean') out.accepted = raw.accepted;
  project(out, 'verdict', raw.verdict, (value) => safeLiteral(value, 40));
  project(out, 'reviewerIdentity', raw.reviewerIdentity, safeIdentifier);
  project(out, 'reviewerRole', raw.reviewerRole, safeIdentifier);
  project(out, 'provider', raw.provider, safeIdentifier);
  project(out, 'model', raw.model, safeIdentifier);
  project(out, 'evidenceDigest', raw.evidenceDigest, (value) => safeText(value, SCORECARD_SQLITE_CHAR_LIMITS.text));
  if (Number.isInteger(raw.findingsCount)) out.findingsCount = raw.findingsCount;
  project(out, 'at', raw.at, safeTimestamp);
  project(out, 'workerOwner', raw.workerOwner, safeIdentifier);
  project(out, 'code', raw.code, safeText);
  return out;
}

function sanitizeEvidence(raw) {
  if (!isRecord(raw)) return null;
  const out = {};
  project(out, 'source', raw.source, (value) => safeLiteral(value, 40));
  project(out, 'phase', raw.phase, (value) => safeLiteral(value, 40));
  project(out, 'taskId', raw.taskId, safeIdentifier);
  if (Number.isInteger(raw.attempt)) out.attempt = raw.attempt;
  project(out, 'criterionId', raw.criterionId, safeIdentifier);
  if (typeof raw.satisfied === 'boolean') out.satisfied = raw.satisfied;
  if (typeof raw.stale === 'boolean') out.stale = raw.stale;
  return out;
}

function sanitizeFinding(raw) {
  if (!isRecord(raw)) return null;
  const out = {};
  project(out, 'id', raw.id, safeIdentifier);
  project(out, 'taskId', raw.taskId, safeIdentifier);
  project(out, 'criterionId', raw.criterionId, safeIdentifier);
  if (Number.isInteger(raw.attempt)) out.attempt = raw.attempt;
  if (typeof raw.stale === 'boolean') out.stale = raw.stale;
  return out;
}

function sanitizeCheckResults(rawChecks) {
  if (!Array.isArray(rawChecks)) return undefined;
  // A non-record entry is kept as null: the adapter's checkPassed() treats it
  // as a failed check, so dropping it could turn a failed gate into a pass.
  return rawChecks.map((check) => {
    if (!isRecord(check)) return null;
    const name = safeIdentifier(check.name);
    return { name: typeof name === 'string' ? name : '', passed: check.passed === true };
  });
}

function sanitizeCheckNames(rawChecks) {
  if (!Array.isArray(rawChecks)) return undefined;
  const names = [];
  for (const check of rawChecks) {
    const name = typeof check === 'string'
      ? safeIdentifier(check)
      : (isRecord(check) ? safeIdentifier(check.name) : null);
    if (typeof name === 'string' && name.length > 0) names.push(name);
  }
  return names;
}

function sanitizeDelivery(raw) {
  if (!isRecord(raw)) return null;
  const out = {};
  project(out, 'status', raw.status, (value) => safeLiteral(value, 40));
  project(out, 'integratedSha', raw.integratedSha, safeSha);
  project(out, 'verifiedRefSha', raw.verifiedRefSha, safeSha);
  project(out, 'candidateId', raw.candidateId, safeIdentifier);
  project(out, 'repository', raw.repository, safeIdentifier);
  project(out, 'targetBranch', raw.targetBranch, safeIdentifier);
  const checks = sanitizeCheckResults(raw.checks);
  if (checks !== undefined) out.checks = checks;
  return out;
}

function sanitizeIntegrationBinding(raw) {
  if (!isRecord(raw)) return null;
  const out = {};
  project(out, 'candidateId', raw.candidateId, safeIdentifier);
  project(out, 'candidateSha', raw.candidateSha, safeSha);
  project(out, 'baseSha', raw.baseSha, safeSha);
  project(out, 'repository', raw.repository, safeIdentifier);
  project(out, 'targetBranch', raw.targetBranch, safeIdentifier);
  const checks = sanitizeCheckNames(raw.checks);
  if (checks !== undefined) out.checks = checks;
  return out;
}

function sanitizeIntegrationCandidate(raw) {
  if (!isRecord(raw)) return null;
  const out = {};
  project(out, 'status', raw.status, (value) => safeLiteral(value, 40));
  project(out, 'candidateSha', raw.candidateSha, safeSha);
  project(out, 'baseSha', raw.baseSha, safeSha);
  if (raw.conflict !== undefined) {
    out.conflict = raw.conflict === null ? null : { code: isRecord(raw.conflict) ? (safeText(raw.conflict.code ?? null, 120) ?? null) : null };
  }
  if (raw.validation !== undefined) {
    out.validation = raw.validation === null ? null : (() => {
      const validation = isRecord(raw.validation) ? raw.validation : {};
      const view = {};
      project(view, 'status', validation.status, (value) => safeLiteral(value, 40));
      project(view, 'code', validation.code, safeText);
      project(view, 'stage', validation.stage, (value) => safeLiteral(value, 60));
      const checks = sanitizeCheckResults(validation.checks);
      if (checks !== undefined) view.checks = checks;
      return view;
    })();
  }
  if (raw.integrated !== undefined) {
    out.integrated = raw.integrated === null ? null : (() => {
      const integrated = isRecord(raw.integrated) ? raw.integrated : {};
      const view = {};
      project(view, 'integratedSha', integrated.integratedSha, safeSha);
      project(view, 'candidateSha', integrated.candidateSha, safeSha);
      project(view, 'baseSha', integrated.baseSha, safeSha);
      const checks = sanitizeCheckResults(integrated.checks);
      if (checks !== undefined) view.checks = checks;
      return view;
    })();
  }
  return out;
}

function sanitizeIntegrationDoc(raw) {
  if (!isRecord(raw)) return null;
  const out = {};
  project(out, 'candidateId', raw.candidateId, safeIdentifier);
  project(out, 'candidateSha', raw.candidateSha, safeSha);
  project(out, 'baseSha', raw.baseSha, safeSha);
  project(out, 'integratedSha', raw.integratedSha, safeSha);
  project(out, 'repository', raw.repository, safeIdentifier);
  project(out, 'targetBranch', raw.targetBranch, safeIdentifier);
  project(out, 'phase', raw.phase, (value) => safeLiteral(value, 40));
  const checks = sanitizeCheckNames(raw.checks);
  if (checks !== undefined) out.checks = checks;
  if (raw.lastOutcome !== undefined) {
    if (raw.lastOutcome === null) out.lastOutcome = null;
    else {
      const source = isRecord(raw.lastOutcome) ? raw.lastOutcome : {};
      const view = {};
      project(view, 'type', source.type, (value) => safeLiteral(value, 80));
      project(view, 'code', source.code, safeText);
      project(view, 'kind', source.kind, (value) => safeLiteral(value, 80));
      out.lastOutcome = view;
    }
  }
  return out;
}

/**
 * Sanitized, content-free projection of one persisted lifecycle run document.
 * Only fields scorecardOutcomeAdapter reads are retained. Unknown extra fields
 * (goal, title, task instructions, finding statements, error messages, output
 * digests, expected/observed evidence payloads, ...) are dropped.
 *
 * @param {object} doc parsed shall.v7Lifecycle.run.v1 document
 * @returns {object} frozen sanitized lifecycle doc (adapter input shape)
 */
export function sanitizeScorecardLifecycleDoc(doc) {
  if (!isRecord(doc)) fail('scorecard_sqlite/invalid_lifecycle_doc', 'lifecycle document must be an object');
  if (doc.schema !== SCORECARD_SQLITE_LIFECYCLE_SCHEMA || doc.version !== SCORECARD_SQLITE_LIFECYCLE_VERSION) {
    fail('scorecard_sqlite/invalid_lifecycle_doc', 'lifecycle document must be a shall.v7Lifecycle.run.v1 version 1 document');
  }
  if (!nonEmptyString(doc.runId)) fail('scorecard_sqlite/invalid_lifecycle_doc', 'lifecycle document needs a non-empty runId');
  for (const field of ['tasks', 'events', 'receipts']) {
    if (!Array.isArray(doc[field])) fail('scorecard_sqlite/invalid_lifecycle_doc', `lifecycle document ${field} must be an array`);
  }
  for (const field of ['evidence', 'findings']) {
    if (doc[field] !== undefined && !Array.isArray(doc[field])) {
      fail('scorecard_sqlite/invalid_lifecycle_doc', `lifecycle document ${field} must be an array when present`);
    }
  }
  const out = {
    schema: doc.schema,
    version: doc.version,
    runId: safeIdentifier(doc.runId),
    tasks: doc.tasks.map(sanitizeTask),
    events: doc.events.map(sanitizeEvent).filter((event) => event !== null),
    receipts: doc.receipts.map(sanitizeReceipt).filter((receipt) => receipt !== null),
    evidence: (Array.isArray(doc.evidence) ? doc.evidence : []).map(sanitizeEvidence).filter((entry) => entry !== null),
    findings: (Array.isArray(doc.findings) ? doc.findings : []).map(sanitizeFinding).filter((finding) => finding !== null),
  };
  if (Number.isInteger(doc.planRevision)) out.planRevision = doc.planRevision;
  project(out, 'correlationId', doc.correlationId, safeIdentifier);
  project(out, 'status', doc.status, (value) => (LIFECYCLE_STATUSES.has(value) ? safeLiteral(value, 40) : null));
  project(out, 'createdAt', doc.createdAt, safeTimestamp);
  if (isRecord(doc.review)) {
    const review = {};
    project(review, 'identity', doc.review.identity, safeIdentifier);
    project(review, 'role', doc.review.role, safeIdentifier);
    out.review = review;
  }
  const integration = sanitizeIntegrationDoc(doc.integration);
  if (integration !== null) out.integration = integration;
  const delivery = sanitizeDelivery(doc.delivery);
  if (delivery !== null) out.delivery = delivery;
  return deepFreeze(out);
}

/**
 * Sanitized, content-free projection of the persisted integration state for
 * one run. Only the run binding and the queue entries for that run's candidate
 * (all matching queues, so ambiguity stays visible) are retained.
 *
 * @param {object|null} state persisted shall.v7Lifecycle.integration.state.v1 doc
 * @param {{runId: string, candidateId?: string|null}} options runId is the
 *        already-sanitized lifecycle run id; candidateId is the sanitized
 *        lifecycle doc `integration.candidateId` fallback used by the adapter.
 * @returns {object|null} frozen sanitized integration state (or null)
 */
export function sanitizeScorecardIntegrationState(state, options = {}) {
  if (state === undefined || state === null) return null;
  if (!isRecord(state)) fail('scorecard_sqlite/invalid_integration_state', 'integration state must be an object');
  if (state.schema !== SCORECARD_SQLITE_INTEGRATION_STATE_SCHEMA) {
    fail('scorecard_sqlite/invalid_integration_state', 'integration state must be a shall.v7Lifecycle.integration.state.v1 document');
  }
  if (!isRecord(state.queue) || !isRecord(state.queue.queues) || !isRecord(state.bindings)) {
    fail('scorecard_sqlite/invalid_integration_state', 'integration state needs a queue.queues map and a bindings map');
  }
  const opts = isRecord(options) ? options : {};
  const runId = typeof opts.runId === 'string' && opts.runId.length > 0 ? opts.runId : null;
  if (runId === null) fail('scorecard_sqlite/invalid_integration_state', 'sanitizeScorecardIntegrationState needs options.runId');
  const rawBinding = isRecord(state.bindings[runId]) ? state.bindings[runId] : null;
  const binding = rawBinding ? sanitizeIntegrationBinding(rawBinding) : null;
  const candidateId = binding && nonEmptyString(binding.candidateId)
    ? binding.candidateId
    : (nonEmptyString(opts.candidateId) ? opts.candidateId : null);

  const queueEntries = [];
  if (candidateId !== null) {
    for (const key of Object.keys(state.queue.queues).sort()) {
      const queue = state.queue.queues[key];
      if (!isRecord(queue) || !isRecord(queue.candidates) || !isRecord(queue.candidates[candidateId])) continue;
      const candidate = sanitizeIntegrationCandidate(queue.candidates[candidateId]);
      if (candidate === null) continue;
      queueEntries.push([safeIdentifier(key) ?? `queue-${queueEntries.length}`, { candidates: { [candidateId]: candidate } }]);
    }
  }
  queueEntries.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const queues = {};
  for (const [key, queue] of queueEntries) queues[key] = queue;

  return deepFreeze({
    schema: SCORECARD_SQLITE_INTEGRATION_STATE_SCHEMA,
    version: Number.isInteger(state.version) ? state.version : SCORECARD_SQLITE_INTEGRATION_STATE_VERSION,
    queue: {
      schema: typeof state.queue.schema === 'string' ? state.queue.schema : null,
      version: Number.isInteger(state.queue.version) ? state.queue.version : null,
      queues,
    },
    bindings: binding ? { [runId]: binding } : {},
  });
}

/**
 * Sanitized cost receipts (caller-supplied evidence only — the schema has no
 * persisted lifecycle cost receipt). Accepts an array or an object keyed by
 * attemptId and normalises to an array in deterministic order. Fields the
 * adapter reads are retained; anything else is dropped. Presence semantics
 * (undefined vs null vs empty string) are preserved for link/metadata checks.
 *
 * @param {Array|object|null|undefined} costReceipts
 * @returns {Array} frozen sanitized receipts
 */
export function sanitizeScorecardCostReceipts(costReceipts) {
  if (costReceipts === undefined || costReceipts === null) return deepFreeze([]);
  let entries;
  if (Array.isArray(costReceipts)) {
    entries = costReceipts.map((receipt) => ({ receipt, key: undefined }));
  } else if (isRecord(costReceipts)) {
    entries = Object.keys(costReceipts).sort().map((key) => ({ receipt: costReceipts[key], key }));
  } else {
    fail('scorecard_sqlite/invalid_cost_receipts', 'costReceipts must be an array or an object keyed by attemptId');
  }
  const out = [];
  for (let index = 0; index < entries.length; index += 1) {
    const { receipt, key } = entries[index];
    if (!isRecord(receipt)) fail('scorecard_sqlite/invalid_cost_receipts', `cost receipt ${index} must be an object`);
    const clean = {};
    project(clean, 'id', receipt.id, safeIdentifier);
    if (receipt.attemptId === undefined && key !== undefined) clean.attemptId = safeIdentifier(key);
    else safeIdentityField(clean, 'attemptId', receipt.attemptId);
    safeIdentityField(clean, 'runId', receipt.runId);
    safeIdentityField(clean, 'taskId', receipt.taskId);
    safeIdentityField(clean, 'promptId', receipt.promptId);
    if (receipt.attempt === undefined) {
      // absent stays absent
    } else if (receipt.attempt === null) clean.attempt = null;
    else if (Number.isInteger(receipt.attempt)) clean.attempt = receipt.attempt;
    else clean.attempt = 'invalid';
    safeIdentityField(clean, 'provider', receipt.provider);
    safeIdentityField(clean, 'model', receipt.model);
    project(clean, 'costBasis', receipt.costBasis, (value) => safeLiteral(value, 40));
    if (receipt.costMinor !== undefined) {
      if (receipt.costMinor === null) clean.costMinor = null;
      else if (typeof receipt.costMinor === 'number') clean.costMinor = receipt.costMinor;
      else clean.costMinor = safeText(String(receipt.costMinor), 60) ?? 'invalid';
    }
    out.push(clean);
  }
  return deepFreeze(out);
}

function validateLoadOptions(options) {
  if (options === undefined || options === null) return {};
  if (!isRecord(options)) fail('scorecard_sqlite/invalid_options', 'options must be an object');
  for (const key of Object.keys(options)) {
    if (key !== 'costReceipts') fail('scorecard_sqlite/invalid_options', `unknown loader option "${key}"`);
  }
  return options;
}

/**
 * Load one lifecycle run + the persisted integration state through an injected
 * SQLite handle. Only a single SELECT statement is prepared. The returned
 * lifecycle/integration documents are sanitized adapter inputs; the parsed raw
 * row values are never returned or mutated.
 *
 * @param {{prepare: Function}} db database handle exposing prepare()
 * @param {string} runId lifecycle run id (key suffix after v7.lifecycle.run.)
 * @param {{costReceipts?: Array|object}} [options]
 * @returns {object} deeply frozen shall.scorecardSqliteAdapter.sources.v1
 */
export function loadScorecardSqliteSources(db, runId, options = {}) {
  if (!db || typeof db.prepare !== 'function') fail('scorecard_sqlite/invalid_db', 'db must expose prepare()');
  if (typeof runId !== 'string' || runId.trim() === '' || runId.length > 160 || runId.includes('\u0000')) {
    fail('scorecard_sqlite/invalid_run_id', 'runId must be a non-empty lifecycle run id');
  }
  const opts = validateLoadOptions(options);
  let select;
  try {
    select = db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?');
  } catch (error) {
    fail('scorecard_sqlite/sqlite_read_failed', `could not prepare the scorecard source read: ${error?.message ?? error}`);
  }
  let row;
  try {
    row = select.get(SCORECARD_SQLITE_LIFECYCLE_KEY_PREFIX + runId);
  } catch (error) {
    fail('scorecard_sqlite/sqlite_read_failed', `could not read the lifecycle run: ${error?.message ?? error}`);
  }
  if (!row || typeof row.value_json !== 'string') {
    fail('scorecard_sqlite/run_not_found', `lifecycle run ${runId} was not found`);
  }
  let rawDoc;
  try {
    rawDoc = JSON.parse(row.value_json);
  } catch {
    fail('scorecard_sqlite/invalid_lifecycle_json', 'persisted lifecycle state is not valid JSON');
  }
  if (!isRecord(rawDoc) || rawDoc.runId !== runId) {
    fail('scorecard_sqlite/lifecycle_run_mismatch', 'persisted lifecycle runId does not match the requested run');
  }
  const lifecycleDoc = sanitizeScorecardLifecycleDoc(rawDoc);

  let rawIntegrationText = null;
  let integrationState = null;
  let integrationRowFound = false;
  let integrationRow;
  try {
    integrationRow = select.get(SCORECARD_SQLITE_INTEGRATION_SETTINGS_KEY);
  } catch (error) {
    fail('scorecard_sqlite/sqlite_read_failed', `could not read the integration state: ${error?.message ?? error}`);
  }
  if (integrationRow && typeof integrationRow.value_json === 'string') {
    integrationRowFound = true;
    rawIntegrationText = integrationRow.value_json;
    let rawIntegration;
    try {
      rawIntegration = JSON.parse(rawIntegrationText);
    } catch {
      fail('scorecard_sqlite/invalid_integration_json', 'persisted integration state is not valid JSON');
    }
    integrationState = sanitizeScorecardIntegrationState(rawIntegration, {
      runId: lifecycleDoc.runId,
      candidateId: lifecycleDoc.integration ? lifecycleDoc.integration.candidateId ?? null : null,
    });
  }

  const costReceipts = sanitizeScorecardCostReceipts(opts.costReceipts);
  let bindingFound = false;
  let candidateMatched = false;
  if (integrationState) {
    bindingFound = isRecord(integrationState.bindings) && Object.keys(integrationState.bindings).length > 0;
    const bindingCandidate = bindingFound ? integrationState.bindings[lifecycleDoc.runId]?.candidateId : null;
    const candidateId = nonEmptyString(bindingCandidate)
      ? bindingCandidate
      : (lifecycleDoc.integration ? lifecycleDoc.integration.candidateId ?? null : null);
    if (candidateId) {
      for (const queue of Object.values(integrationState.queue.queues)) {
        if (isRecord(queue?.candidates?.[candidateId])) candidateMatched = true;
      }
    }
  }

  const provenance = {
    schema: SCORECARD_SQLITE_PROVENANCE_SCHEMA,
    version: 1,
    readOnly: true,
    lifecycleKey: SCORECARD_SQLITE_LIFECYCLE_KEY_PREFIX + runId,
    integrationKey: SCORECARD_SQLITE_INTEGRATION_SETTINGS_KEY,
    lifecycle: {
      found: true,
      sha256: sha256Hex(row.value_json),
      bytes: Buffer.byteLength(row.value_json, 'utf8'),
      taskCount: lifecycleDoc.tasks.length,
      eventCount: lifecycleDoc.events.length,
      receiptCount: lifecycleDoc.receipts.length,
    },
    integration: {
      found: integrationRowFound,
      sha256: integrationRowFound ? sha256Hex(rawIntegrationText) : null,
      bytes: integrationRowFound ? Buffer.byteLength(rawIntegrationText, 'utf8') : 0,
      bindingFound,
      candidateMatched,
    },
    costReceipts: {
      source: opts.costReceipts === undefined || opts.costReceipts === null ? 'absent' : 'caller_supplied',
      count: costReceipts.length,
    },
    charLimits: SCORECARD_SQLITE_CHAR_LIMITS,
  };

  return deepFreeze({
    schema: SCORECARD_SQLITE_SOURCES_SCHEMA,
    version: SCORECARD_SQLITE_SOURCES_VERSION,
    readOnly: true,
    runId: lifecycleDoc.runId,
    lifecycleDoc,
    integrationState,
    costReceipts,
    provenance,
  });
}

function assertSources(sources) {
  if (!isRecord(sources) || sources.schema !== SCORECARD_SQLITE_SOURCES_SCHEMA || sources.version !== SCORECARD_SQLITE_SOURCES_VERSION) {
    fail('scorecard_sqlite/invalid_sources', 'sources must be the output of loadScorecardSqliteSources()');
  }
  if (!isRecord(sources.lifecycleDoc) || !Array.isArray(sources.costReceipts)) {
    fail('scorecard_sqlite/invalid_sources', 'sources.lifecycleDoc/costReceipts are missing');
  }
  if (sources.readOnly !== true) fail('scorecard_sqlite/invalid_sources', 'sources must be marked readOnly');
}

function validateBuildOptions(options) {
  if (!isRecord(options)) fail('scorecard_sqlite/invalid_options', 'options must be an object');
  for (const key of Object.keys(options)) {
    if (key !== 'labels' && key !== 'policy' && key !== 'now') {
      fail('scorecard_sqlite/invalid_options', `unknown build option "${key}"`);
    }
  }
  if (options.labels === undefined || options.labels === null) {
    fail('scorecard_sqlite/missing_labels', 'caller labels are required (taskType, difficultyBucket, sensitivity, policyArm); they are never guessed');
  }
  if (options.policy === undefined || options.policy === null) {
    fail('scorecard_sqlite/missing_policy', 'caller policy is required; no default policy is applied here');
  }
  if (options.now === undefined || options.now === null) {
    fail('scorecard_sqlite/missing_now', 'now is required (injected clock); this adapter reads no wall clock');
  }
  return { labels: options.labels, policy: options.policy, now: options.now };
}

/**
 * Pure mapping of loaded sources + required caller labels/policy/now into the
 * lifecycle scorecard adapter input object. No database access, no core run.
 *
 * @param {object} sources output of loadScorecardSqliteSources()
 * @param {{labels: object, policy: object, now: string|number|Date}} options
 * @returns {object} deeply frozen input wrapper
 */
export function mapScorecardSqliteInput(sources, options) {
  assertSources(sources);
  const safe = validateBuildOptions(options);
  return deepFreeze({
    schema: SCORECARD_SQLITE_ADAPTER_INPUT_SCHEMA,
    version: 1,
    readOnly: true,
    input: {
      lifecycleDoc: sources.lifecycleDoc,
      integrationState: sources.integrationState,
      costReceipts: sources.costReceipts,
      labels: safe.labels,
      now: safe.now,
      policy: safe.policy,
    },
    provenance: sources.provenance,
  });
}

/**
 * Build the frozen adaptive-routing scorecard bundle from loaded sources.
 * Requires caller labels, policy and now; feeds scorecardOutcomeAdapter's
 * buildLifecycleScorecardReport unchanged inside its existing contract.
 *
 * @param {object} sources output of loadScorecardSqliteSources()
 * @param {{labels: object, policy: object, now: string|number|Date}} options
 * @returns {object} deeply frozen shall.scorecardSqliteAdapter.v1 bundle
 */
export function buildScorecardSqliteBundle(sources, options) {
  const mapped = mapScorecardSqliteInput(sources, options);
  const result = buildLifecycleScorecardReport(mapped.input);
  return deepFreeze({
    schema: SCORECARD_SQLITE_ADAPTER_SCHEMA,
    version: SCORECARD_SQLITE_ADAPTER_VERSION,
    readOnly: true,
    provenance: sources.provenance,
    inputs: mapped.input,
    result,
    ledger: result.ledger,
    report: result.report,
  });
}

/**
 * End-to-end read-only entry point: open the SQLite file strictly read-only,
 * load one lifecycle run + integration state into sanitized adapter inputs,
 * build the scorecard with caller labels/policy/now and close the connection.
 * Never writes; the database file bytes are not changed by this call.
 *
 * @param {string} dbPath path to the SQLite file
 * @param {string} runId lifecycle run id
 * @param {{labels: object, policy: object, now: string|number|Date, costReceipts?: Array|object}} options
 * @returns {object} deeply frozen shall.scorecardSqliteAdapter.v1 bundle
 */
export function buildScorecardFromSqlite(dbPath, runId, options) {
  if (typeof dbPath !== 'string' || dbPath.trim() === '') {
    fail('scorecard_sqlite/invalid_db_path', 'dbPath must be a non-empty string');
  }
  if (!isRecord(options)) fail('scorecard_sqlite/invalid_options', 'options must be an object');
  for (const key of Object.keys(options)) {
    if (!['labels', 'policy', 'now', 'costReceipts'].includes(key)) {
      fail('scorecard_sqlite/invalid_options', `unknown option "${key}"`);
    }
  }
  if (options.labels === undefined || options.labels === null) {
    fail('scorecard_sqlite/missing_labels', 'caller labels are required (taskType, difficultyBucket, sensitivity, policyArm); they are never guessed');
  }
  if (options.policy === undefined || options.policy === null) {
    fail('scorecard_sqlite/missing_policy', 'caller policy is required; no default policy is applied here');
  }
  if (options.now === undefined || options.now === null) {
    fail('scorecard_sqlite/missing_now', 'now is required (injected clock); this adapter reads no wall clock');
  }
  let db;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
  } catch (error) {
    fail('scorecard_sqlite/sqlite_open_failed', `could not open the scorecard database read-only: ${error?.message ?? error}`);
  }
  try {
    const loadOptions = options.costReceipts === undefined ? {} : { costReceipts: options.costReceipts };
    const sources = loadScorecardSqliteSources(db, runId, loadOptions);
    return buildScorecardSqliteBundle(sources, {
      labels: options.labels,
      policy: options.policy,
      now: options.now,
    });
  } finally {
    try { db.close(); } catch { /* already closed */ }
  }
}
