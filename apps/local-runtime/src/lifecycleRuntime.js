// V7.1 P0-01 — durable lifecycle coordinator (first vertical slice).
//
// This module owns the *lifecycle record* only. It never creates a second
// scheduler or queue: every side effect is one ordinary prompt_runs row created
// through the existing owner POST /api/v1/prompts route (same validation,
// conversation/context transaction, commandId idempotency and scheduler.kick)
// and claimed by the existing DurablePromptScheduler. The coordinator observes
// the real scheduler claim/outcome from the worker wrapper in app.js.
//
// Durable state lives in the existing workforce_settings KV table, one row per
// lifecycle run, key prefix 'v7.lifecycle.run.' (no migration):
//   { schema:'shall.v7Lifecycle.run.v1', version:1, runId, correlationId,
//     revision, planRevision, planDigest, goalDigest, status, tasks[], ... }
//
// Honest limits for this slice (also in docs/implementation/workstreams/
// v7-p001-lifecycle.md):
//   - Phase 1 stops at ready_for_integration + PR *draft metadata*. No merge,
//     branch creation, worktree mutation, integration queue or delivery exists.
//   - Structured acceptance evidence comes from the in-process scheduler worker
//     result (`outcome.lifecycleResult`). The real local coding path emits it
//     through lifecycleEvidence.js from actual changed-file hashes and real
//     command exit receipts (review evidence is observed in a distinct local
//     review context); a worker without real evidence stays blocked. Provider
//     CLI workers do not emit this shape. The evidence is still produced by a
//     deterministic local worker/reviewer in tests, not an external provider.
//   - Single-process/single SQLite connection serialization only. Cross-process
//     concurrency is not claimed (the prompt route commandId unique lookup is
//     the last-resort duplicate guard).
//   - Policy checks are the owner route gate + owner/tenant/workspace/account
//     revalidation at Run, admission and advance; this is not the full P0-03
//     policy engine and no new policy authority is invented.
//   - Egress guardrail is the whitelisted clean review prompt builder (no task
//     instructions, implementer output, conversation or attachments); it is not
//     the full P0-11 classifier/destination ledger.
//
// IMM-02 — evidence-gate enforcement boundary:
//   * governed (default): recordIntegrationDelivered refuses unless the
//     EXISTING lifecycleEvidenceAdapter returns verdict "pass" for the
//     prospective delivered document (exact integrated candidate, persisted
//     delivery proof, recorded evidence/reviews, fresh binding, negative
//     controls, independent reviewer). The verdict summary is stored on the
//     delivered doc as doc.evidenceGate. Recorded per-run gate inputs live in
//     workforce_settings `v7.lifecycle.evidenceGate.options.<runId>`
//     (lifecycleEvidenceAdapter.writeLifecycleEvidenceGateOptions).
//   * explicit compat (option / SHALL_V7_LIFECYCLE_EVIDENCE_GATE_MODE=compat)
//     keeps the legacy ungated behaviour for old callers/tests only.
//   * The pure gate contract requires candidate.integrated === true and the
//     adapter verifies persisted delivery proof; neither exists before
//     integration. ready_for_integration therefore remains an intermediate,
//     non-deliverable state: no advance/ready path sets `delivered` (only
//     recordIntegrationDelivered does), and that transition is gated.
//     checkDeliveryEvidenceGate(runId, { delivery }) is the read-only
//     precondition for lifecycleIntegration.integrate to call BEFORE it moves
//     the target ref.
//   * Review-outcome independence now compares the recorded reviewer identity
//     (and any echo) with every implementing identity AND role after Unicode/
//     case normalization.

import { randomUUID, createHash } from 'node:crypto';
import { lifecycleEvidenceBindingMismatch } from './lifecycleEvidence.js';
import {
  LIFECYCLE_EVIDENCE_INTEGRATION_SETTINGS_KEY,
  evaluateLifecycleEvidenceGate,
  readLifecycleEvidenceGateOptions,
} from './lifecycleEvidenceAdapter.js';

export const V7_LIFECYCLE_SCHEMA = 'shall.v7Lifecycle.run.v1';
export const V7_LIFECYCLE_PROMPT_SCHEMA = 'shall.v7Lifecycle.prompt.v1';
export const V7_LIFECYCLE_KEY_PREFIX = 'v7.lifecycle.run.';
export const V7_LIFECYCLE_STATE_VERSION = 1;
export const V7_LIFECYCLE_STATUSES = Object.freeze([
  'ask', 'plan', 'authorized', 'executing', 'review', 'correction', 're_review',
  'stopping', 'cancelled', 'blocked', 'ready_for_integration', 'delivered',
]);
export const V7_LIFECYCLE_TERMINAL_STATUSES = Object.freeze(['cancelled', 'blocked', 'ready_for_integration', 'delivered']);

// IMM-02 — lifecycle evidence-gate enforcement policy.
//   governed (DEFAULT) — recordIntegrationDelivered evaluates the existing
//                         lifecycle evidenceGate adapter against a prospective
//                         delivered document and refuses to record delivery
//                         unless its verdict is "pass".
//   compat             — explicit legacy mode for old callers/tests only.
// Never selected implicitly; can be set by option or
// SHALL_V7_LIFECYCLE_EVIDENCE_GATE_MODE.
export const V7_LIFECYCLE_EVIDENCE_GATE_POLICIES = Object.freeze(['governed', 'compat']);
export const V7_LIFECYCLE_EVIDENCE_GATE_POLICY_ENV = 'SHALL_V7_LIFECYCLE_EVIDENCE_GATE_MODE';
export const V7_LIFECYCLE_EVIDENCE_GATE_SCHEMA = 'shall.v7Lifecycle.deliveryEvidenceGate.v1';

export class V7LifecycleError extends Error {
  constructor(code, message, status = 400, details = {}) {
    super(message);
    this.name = 'V7LifecycleError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}
export function v7LifecycleErrorStatus(error) {
  return Number.isInteger(error?.status) ? error.status : 500;
}

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const clone = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));
const sha256Hex = (text) => createHash('sha256').update(String(text), 'utf8').digest('hex');

/** Deterministic JSON (sorted object keys) for digests and fingerprints. */
export function stableStringify(value) {
  if (value === null || value === undefined) return 'null';
  if (typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  return `{${Object.keys(value).sort().filter((k) => value[k] !== undefined).map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
}

const SLUG_RE = /^[a-z0-9-]{1,80}$/;
const ID_RE = /^[A-Za-z0-9_.:-]{1,80}$/;
const SHA_RE = /^[a-f0-9]{64}$/;
const CORRELATION_RE = /^[A-Za-z0-9_.:-]{1,160}$/;
const WORKER_OWNER_PREFIX = 'lifecycle:';
const MAX_TASKS = 20;
const MAX_CRITERIA = 12;

function nonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

/** Parse the lifecycle link stored in prompt_runs.metadata_json. */
export function lifecycleLinkFromRun(runRow) {
  try {
    const meta = JSON.parse(runRow?.metadata_json ?? '{}');
    const link = meta?.lifecycle;
    if (!isRecord(link) || link.schema !== V7_LIFECYCLE_PROMPT_SCHEMA) return null;
    if (typeof link.runId !== 'string' || !link.runId) return null;
    if (link.phase !== 'implement' && link.phase !== 'correction' && link.phase !== 'review') return null;
    return link;
  } catch { return null; }
}

export function normalizeLifecycleEvidence(raw) {
  const tests = [];
  const artifacts = [];
  if (isRecord(raw)) {
    for (const item of Array.isArray(raw.tests) ? raw.tests.slice(0, 200) : []) {
      if (!isRecord(item) || !nonEmptyString(item.name)) continue;
      if (!Number.isInteger(item.exitCode)) continue;
      tests.push({
        name: String(item.name).slice(0, 200),
        command: typeof item.command === 'string' ? item.command.slice(0, 400) : null,
        exitCode: item.exitCode,
        outputSha256: typeof item.outputSha256 === 'string' && SHA_RE.test(item.outputSha256) ? item.outputSha256 : null,
      });
    }
    for (const item of Array.isArray(raw.artifacts) ? raw.artifacts.slice(0, 200) : []) {
      if (!isRecord(item) || !nonEmptyString(item.name)) continue;
      if (typeof item.sha256 !== 'string' || !SHA_RE.test(item.sha256)) continue;
      artifacts.push({
        name: String(item.name).slice(0, 200),
        sha256: item.sha256,
        bytes: Number.isInteger(item.bytes) && item.bytes >= 0 ? item.bytes : null,
      });
    }
  }
  return { tests, artifacts };
}

function evaluateCriterion(criterion, evidence) {
  const v = criterion.verification;
  if (v.type === 'test') {
    const match = evidence.tests.find((t) => t.name === v.name) ?? null;
    const expectedExitCode = v.expectExitCode ?? 0;
    const satisfied = Boolean(match && match.exitCode === expectedExitCode);
    return {
      criterionId: criterion.id,
      type: 'test',
      expected: { name: v.name, exitCode: expectedExitCode },
      observed: match ? { exitCode: match.exitCode, outputSha256: match.outputSha256 } : null,
      satisfied,
      reason: match ? (satisfied ? 'test-exit-code-matched' : 'test-exit-code-mismatch') : 'test-evidence-missing',
    };
  }
  const match = evidence.artifacts.find((a) => a.name === v.name) ?? null;
  const satisfied = Boolean(match && match.sha256 === v.sha256);
  return {
    criterionId: criterion.id,
    type: 'artifact_sha256',
    expected: { name: v.name, sha256: v.sha256 },
    observed: match ? { name: match.name, sha256: match.sha256, bytes: match.bytes } : null,
    satisfied,
    reason: match ? (satisfied ? 'artifact-sha256-matched' : 'artifact-sha256-mismatch') : 'artifact-evidence-missing',
  };
}

function evaluateTaskCriteria(task, evidence) {
  return task.acceptanceCriteria.map((criterion) => evaluateCriterion(criterion, evidence));
}

function evidenceDigestOf(evidence) {
  return sha256Hex(stableStringify(evidence));
}

export function createV7LifecycleRuntime({
  db,
  ownerUserId = null,
  now = () => Date.now(),
  leaseMs = 10 * 60 * 1000,
  maxPromptChars = 20_000,
  evidenceGatePolicy = undefined,
} = {}) {
  if (!db || typeof db.prepare !== 'function') {
    throw new V7LifecycleError('lifecycle/invalid-db', 'createV7LifecycleRuntime requires the canonical SQLite store', 500);
  }
  const evidenceGatePolicyRaw = evidenceGatePolicy === undefined || evidenceGatePolicy === null
    ? (process.env[V7_LIFECYCLE_EVIDENCE_GATE_POLICY_ENV] ?? 'governed')
    : evidenceGatePolicy;
  const resolvedEvidenceGatePolicy = String(evidenceGatePolicyRaw).trim().toLowerCase();
  if (!V7_LIFECYCLE_EVIDENCE_GATE_POLICIES.includes(resolvedEvidenceGatePolicy)) {
    throw new V7LifecycleError('lifecycle/invalid-evidence-gate-policy', `evidenceGatePolicy must be one of ${V7_LIFECYCLE_EVIDENCE_GATE_POLICIES.join(', ')}`, 500);
  }
  const effectiveLeaseMs = Number.isFinite(leaseMs) && leaseMs > 0 ? Math.floor(leaseMs) : 10 * 60 * 1000;
  const clockNow = () => {
    const value = typeof now === 'function' ? now() : now;
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (value instanceof Date && Number.isFinite(value.getTime())) return value.getTime();
    if (typeof value === 'string' && value.trim()) {
      const ms = Date.parse(value);
      if (Number.isFinite(ms)) return ms;
    }
    throw new V7LifecycleError('lifecycle/invalid-clock', 'the injected clock returned an invalid time', 500);
  };
  const nowIso = () => new Date(clockNow()).toISOString();
  const upsert = db.prepare(`INSERT INTO workforce_settings (key, value_json, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`);
  const selectSetting = db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?');

  const fail = (code, message, status = 400, details = {}) => { throw new V7LifecycleError(code, message, status, details); };

  const ownerRecord = () => {
    if (!ownerUserId) return null;
    try { return db.prepare('SELECT id, tenant_id, status FROM users WHERE id = ?').get(ownerUserId) ?? null; }
    catch { return null; }
  };
  const ownerTenantId = () => ownerRecord()?.tenant_id ?? null;

  const projectScope = (projectId) => {
    try {
      return db.prepare(`SELECT p.id AS id, p.workspace_id AS workspace_id, w.org_id AS org_id, o.tenant_id AS tenant_id
        FROM projects p JOIN workspaces w ON w.id = p.workspace_id JOIN organizations o ON o.id = w.org_id
        WHERE p.id = ?`).get(projectId) ?? null;
    } catch { return null; }
  };

  const getPromptRow = (promptId) => {
    if (typeof promptId !== 'string' || !promptId) return null;
    try { return db.prepare('SELECT id, status, lease_owner, lease_expires_at, attempts, requested_role, mode, conversation_id FROM prompt_runs WHERE id = ?').get(promptId) ?? null; }
    catch { return null; }
  };
  const promptIsLive = (promptId) => {
    const row = getPromptRow(promptId);
    return Boolean(row && ['queued', 'running', 'waiting'].includes(row.status));
  };

  // ---- state persistence / view -------------------------------------------
  const loadRun = (runId) => {
    if (typeof runId !== 'string' || !ID_RE.test(runId) || !runId.startsWith('lr_')) {
      fail('lifecycle/invalid-run-id', 'runId must be a lifecycle run id', 400);
    }
    let row = null;
    try { row = selectSetting.get(V7_LIFECYCLE_KEY_PREFIX + runId) ?? null; }
    catch (error) { fail('lifecycle/state-unreadable', `lifecycle state is unreadable: ${error?.message ?? error}`, 503); }
    if (!row) fail('lifecycle/run-not-found', `lifecycle run ${runId} was not found`, 404);
    let doc;
    try { doc = JSON.parse(row.value_json); }
    catch { fail('lifecycle/state-corrupt', 'persisted lifecycle state is not valid JSON', 503); }
    if (!isRecord(doc) || doc.schema !== V7_LIFECYCLE_SCHEMA || doc.version !== V7_LIFECYCLE_STATE_VERSION
      || doc.runId !== runId || !Array.isArray(doc.tasks) || !Array.isArray(doc.events) || !Array.isArray(doc.receipts)) {
      fail('lifecycle/state-corrupt', 'persisted lifecycle state has an unsupported shape', 503);
    }
    if (!isRecord(doc.reviewState)) doc.reviewState = { attempt: 0, promptId: null, lease: null, claim: null, outcome: null, status: null, lastResult: null, needsRereview: false };
    if (!isRecord(doc.commands)) doc.commands = {};
    if (!Array.isArray(doc.evidence)) doc.evidence = [];
    if (!Array.isArray(doc.findings)) doc.findings = [];
    if (!Number.isInteger(doc.lastSeq)) doc.lastSeq = doc.events.reduce((max, e) => Math.max(max, Number(e?.seq) || 0), 0);
    if (!Object.hasOwn(doc, 'integration')) doc.integration = null;
    if (!Object.hasOwn(doc, 'delivery')) doc.delivery = null;
    return doc;
  };
  const saveRun = (doc) => {
    doc.updatedAt = nowIso();
    upsert.run(V7_LIFECYCLE_KEY_PREFIX + doc.runId, JSON.stringify(doc), doc.updatedAt);
    return doc;
  };
  const bump = (doc) => { doc.revision = (Number(doc.revision) || 0) + 1; };
  const appendEvent = (doc, type, data = {}) => {
    doc.lastSeq += 1;
    const event = { seq: doc.lastSeq, at: nowIso(), type, runId: doc.runId, correlationId: doc.correlationId, ...data };
    doc.events.push(event);
    if (doc.events.length > 2000) doc.events.splice(0, doc.events.length - 2000);
    return event;
  };
  const publicView = (doc, extra = {}) => {
    const view = clone(doc);
    delete view.commands;
    return { ...view, ...extra };
  };
  const listRunViews = () => {
    const rows = db.prepare('SELECT key, value_json FROM workforce_settings WHERE key LIKE ? ORDER BY updated_at DESC, key ASC')
      .all(`${V7_LIFECYCLE_KEY_PREFIX}%`);
    const out = [];
    for (const row of rows) {
      const runId = row.key.slice(V7_LIFECYCLE_KEY_PREFIX.length);
      try {
        const doc = loadRun(runId);
        out.push({
          runId: doc.runId, correlationId: doc.correlationId, title: doc.title, status: doc.status,
          projectId: doc.projectId, workspaceId: doc.workspaceId, planRevision: doc.planRevision,
          revision: doc.revision, taskCount: doc.tasks.length, createdAt: doc.createdAt, updatedAt: doc.updatedAt,
          eventCount: doc.events.length, receiptCount: doc.receipts.length,
        });
      } catch { /* a corrupt sibling must not hide healthy runs */ }
    }
    return out;
  };

  // ---- validation ---------------------------------------------------------
  const validateGoal = (rawGoal) => {
    const goal = typeof rawGoal === 'string' ? { statement: rawGoal } : rawGoal;
    if (!isRecord(goal)) fail('lifecycle/invalid-goal', 'goal must be a string or an object with a statement', 400);
    for (const key of Object.keys(goal)) {
      if (!['id', 'revision', 'statement'].includes(key)) fail('lifecycle/invalid-goal', `unsupported goal field: ${key}`, 400);
    }
    if (!nonEmptyString(goal.statement) || goal.statement.length > 8000) {
      fail('lifecycle/invalid-goal', 'goal.statement must be a non-empty string of at most 8000 characters', 400);
    }
    const out = { statement: goal.statement.trim() };
    if (goal.id !== undefined && goal.id !== null) {
      if (!nonEmptyString(goal.id) || String(goal.id).length > 120) fail('lifecycle/invalid-goal', 'goal.id must be a string of at most 120 characters', 400);
      out.id = String(goal.id);
    }
    if (goal.revision !== undefined && goal.revision !== null) {
      const revision = typeof goal.revision === 'number' ? goal.revision : String(goal.revision);
      if ((typeof revision === 'string' && (revision.length === 0 || revision.length > 120)) || (typeof revision === 'number' && !Number.isFinite(revision))) {
        fail('lifecycle/invalid-goal', 'goal.revision must be a finite number or a non-empty string of at most 120 characters', 400);
      }
      out.revision = revision;
    }
    return out;
  };

  const normalizeCriteria = (rawCriteria, taskId) => {
    if (!Array.isArray(rawCriteria) || rawCriteria.length === 0) {
      fail('lifecycle/invalid-criteria', `task ${taskId} must declare at least one acceptance criterion`, 400);
    }
    if (rawCriteria.length > MAX_CRITERIA) fail('lifecycle/invalid-criteria', `task ${taskId} has more than ${MAX_CRITERIA} acceptance criteria`, 400);
    const seen = new Set();
    return rawCriteria.map((raw, index) => {
      if (!isRecord(raw)) fail('lifecycle/invalid-criteria', `task ${taskId} criterion ${index} must be an object`, 400);
      for (const key of Object.keys(raw)) if (!['id', 'statement', 'verification'].includes(key)) fail('lifecycle/invalid-criteria', `unsupported criterion field: ${key}`, 400);
      const id = typeof raw.id === 'string' && raw.id ? raw.id : null;
      if (!id || !ID_RE.test(id)) fail('lifecycle/invalid-criteria', `task ${taskId} criterion ${index} needs a valid id`, 400);
      if (seen.has(id)) fail('lifecycle/invalid-criteria', `task ${taskId} has duplicate criterion id ${id}`, 400);
      seen.add(id);
      if (!nonEmptyString(raw.statement) || raw.statement.length > 600) fail('lifecycle/invalid-criteria', `criterion ${id} needs a statement of at most 600 characters`, 400);
      const v = raw.verification;
      if (!isRecord(v)) fail('lifecycle/invalid-criteria', `criterion ${id} needs verification {type,...}`, 400);
      if (v.type === 'test') {
        if (!nonEmptyString(v.name) || v.name.length > 200) fail('lifecycle/invalid-criteria', `criterion ${id} test verification needs a name`, 400);
        const expectExitCode = v.expectExitCode === undefined ? 0 : v.expectExitCode;
        if (!Number.isInteger(expectExitCode)) fail('lifecycle/invalid-criteria', `criterion ${id} expectExitCode must be an integer`, 400);
        return { id, statement: raw.statement.trim(), verification: { type: 'test', name: String(v.name), ...(typeof v.command === 'string' ? { command: v.command.slice(0, 400) } : {}), expectExitCode } };
      }
      if (v.type === 'artifact_sha256') {
        if (!nonEmptyString(v.name) || v.name.length > 200) fail('lifecycle/invalid-criteria', `criterion ${id} artifact verification needs a name`, 400);
        if (typeof v.sha256 !== 'string' || !SHA_RE.test(v.sha256)) fail('lifecycle/invalid-criteria', `criterion ${id} artifact verification needs a lowercase SHA-256`, 400);
        return { id, statement: raw.statement.trim(), verification: { type: 'artifact_sha256', name: String(v.name), sha256: v.sha256 } };
      }
      fail('lifecycle/invalid-criteria', `criterion ${id} has unsupported verification type`, 400);
    });
  };

  const normalizeTasks = (rawTasks, { allowEmpty = false } = {}) => {
    if (!Array.isArray(rawTasks) || (rawTasks.length === 0 && !allowEmpty)) fail('lifecycle/invalid-tasks', 'tasks must be a non-empty array', 400);
    if (rawTasks.length > MAX_TASKS) fail('lifecycle/invalid-tasks', `at most ${MAX_TASKS} tasks are allowed`, 400);
    const seen = new Set();
    return rawTasks.map((raw, index) => {
      if (!isRecord(raw)) fail('lifecycle/invalid-tasks', `task ${index} must be an object`, 400);
      for (const key of Object.keys(raw)) {
        if (!['id', 'title', 'instructions', 'description', 'role', 'identity', 'acceptanceCriteria'].includes(key)) fail('lifecycle/invalid-tasks', `unsupported task field: ${key}`, 400);
      }
      const id = typeof raw.id === 'string' && raw.id ? raw.id : null;
      if (!id || !ID_RE.test(id)) fail('lifecycle/invalid-tasks', `task ${index} needs a valid id`, 400);
      if (seen.has(id)) fail('lifecycle/invalid-tasks', `duplicate task id ${id}`, 400);
      seen.add(id);
      if (!nonEmptyString(raw.title) || raw.title.length > 240) fail('lifecycle/invalid-tasks', `task ${id} needs a title of at most 240 characters`, 400);
      const instructions = typeof raw.instructions === 'string' ? raw.instructions : (typeof raw.description === 'string' ? raw.description : null);
      if (!nonEmptyString(instructions) || instructions.length > 8000) fail('lifecycle/invalid-tasks', `task ${id} needs instructions of at most 8000 characters`, 400);
      if (typeof raw.role !== 'string' || !SLUG_RE.test(raw.role)) fail('lifecycle/invalid-tasks', `task ${id} needs a valid role slug`, 400);
      if (!nonEmptyString(raw.identity) || raw.identity.length > 120) fail('lifecycle/invalid-tasks', `task ${id} needs an executor identity`, 400);
      return {
        id, title: raw.title.trim(), instructions: instructions.trim(), role: raw.role, identity: raw.identity.trim(),
        acceptanceCriteria: normalizeCriteria(raw.acceptanceCriteria, id),
      };
    });
  };

  const normalizeReview = (rawReview) => {
    if (!isRecord(rawReview)) fail('lifecycle/invalid-review', 'review must be {role, identity}', 400);
    for (const key of Object.keys(rawReview)) if (!['role', 'identity'].includes(key)) fail('lifecycle/invalid-review', `unsupported review field: ${key}`, 400);
    if (typeof rawReview.role !== 'string' || !SLUG_RE.test(rawReview.role)) fail('lifecycle/invalid-review', 'review.role must be a valid role slug', 400);
    if (!nonEmptyString(rawReview.identity) || rawReview.identity.length > 120) fail('lifecycle/invalid-review', 'review.identity must be a non-empty string', 400);
    return { role: rawReview.role, identity: rawReview.identity.trim() };
  };
  const assertReviewerIndependent = (review, tasks) => {
    if (!review) return;
    for (const task of tasks) {
      if (task.role === review.role || task.identity === review.identity) {
        fail('lifecycle/self-review-refused', 'the reviewer role and identity must be distinct from every implementing executor; self-review is not allowed', 400, { taskId: task.id, reviewerRole: review.role, reviewerIdentity: review.identity });
      }
    }
  };

  const normalizeExecution = (rawExecution) => {
    if (rawExecution === undefined || rawExecution === null) return {};
    if (!isRecord(rawExecution)) fail('lifecycle/invalid-execution', 'execution must be an object', 400);
    const out = {};
    for (const key of ['repositoryId', 'branch', 'worktreeId', 'baseBranch']) {
      if (rawExecution[key] === undefined || rawExecution[key] === null) continue;
      if (!nonEmptyString(rawExecution[key]) || String(rawExecution[key]).length > 200) fail('lifecycle/invalid-execution', `execution.${key} must be a non-empty string`, 400);
      out[key] = String(rawExecution[key]);
    }
    return out;
  };

  const planCoreOf = (doc) => ({
    goalDigest: doc.goalDigest,
    tasks: doc.tasks.map((t) => ({ id: t.id, title: t.title, instructions: t.instructions, role: t.role, identity: t.identity, acceptanceCriteria: t.acceptanceCriteria })),
    review: doc.review,
    maxCorrections: doc.maxCorrections,
  });
  const recomputePlanDigest = (doc) => {
    doc.goalDigest = sha256Hex(stableStringify(doc.goal));
    doc.planDigest = sha256Hex(stableStringify(planCoreOf({ ...doc, goalDigest: doc.goalDigest })));
  };

  const assertOwnerActor = (actor) => {
    if (!ownerUserId) fail('lifecycle/owner-unconfigured', 'the lifecycle runtime has no configured instance owner', 500);
    if (!actor || typeof actor.userId !== 'string' || actor.userId !== ownerUserId) {
      fail('lifecycle/owner-required', 'only the authenticated instance owner may manage lifecycle runs', 403);
    }
  };
  /** Re-derive the owner/tenant/workspace/account precondition from DB rows. */
  const assertScopeValid = (doc) => {
    const owner = ownerRecord();
    if (!owner) fail('lifecycle/owner-account-missing', 'the instance owner account no longer exists', 403);
    if (owner.status && owner.status !== 'active') fail('lifecycle/owner-account-inactive', `the instance owner account is not active (${owner.status})`, 403);
    const scope = projectScope(doc.projectId);
    if (!scope) fail('lifecycle/project-missing', 'the lifecycle project no longer exists', 403);
    if (scope.tenant_id !== owner.tenant_id || scope.tenant_id !== doc.tenantId) {
      fail('lifecycle/project-outside-owner-tenant', 'the lifecycle project is outside the owner tenant', 403);
    }
    if (scope.workspace_id !== doc.workspaceId) {
      fail('lifecycle/project-workspace-changed', 'the lifecycle project no longer belongs to the recorded workspace', 403);
    }
    return scope;
  };

  const commandFingerprint = (payload) => sha256Hex(stableStringify(payload));
  const commandReplay = (doc, commandId, kind, fingerprint) => {
    if (!commandId) return null;
    const record = doc.commands[commandId];
    if (!record) return null;
    if (record.kind !== kind || record.fingerprint !== fingerprint) {
      fail('lifecycle/command-conflict', 'commandId was already used for a different lifecycle operation', 409);
    }
    return record;
  };
  const recordCommand = (doc, commandId, kind, fingerprint) => {
    if (!commandId) return;
    doc.commands[commandId] = { kind, fingerprint, at: nowIso() };
    const keys = Object.keys(doc.commands);
    if (keys.length > 500) for (const key of keys.slice(0, keys.length - 400)) delete doc.commands[key];
  };
  const parseCommandId = (body) => {
    const raw = body?.commandId ?? null;
    if (raw === null || raw === undefined) return null;
    if (typeof raw !== 'string' || !raw.trim() || raw.length > 160) fail('lifecycle/invalid-command-id', 'commandId must be a non-empty string of at most 160 characters', 400);
    return raw;
  };
  const requireExpectedRevision = (body, doc) => {
    if (!Number.isInteger(body?.expectedRevision) || body.expectedRevision < 1) {
      fail('lifecycle/revision-required', 'expectedRevision is required and must be a positive integer', 400);
    }
    if (body.expectedRevision !== doc.revision) {
      fail('lifecycle/revision-conflict', `lifecycle revision ${body.expectedRevision} is stale; current revision is ${doc.revision}`, 409, { currentRevision: doc.revision });
    }
  };

  // ---- evidence / receipt records -----------------------------------------
  const addEvidenceEntries = (doc, task, phase, attempt, evidence, criteria, source) => {
    const at = nowIso();
    for (const result of criteria) {
      doc.evidence.push({
        id: `le_${randomUUID().slice(0, 8)}`, taskId: task.id, criterionId: result.criterionId, source,
        phase, attempt, at, satisfied: result.satisfied, reason: result.reason,
        expected: result.expected, observed: result.observed, stale: false,
      });
    }
    return { evidenceDigest: evidenceDigestOf(evidence), at };
  };
  const addReceipt = (doc, receipt) => {
    const full = { id: `lrc_${randomUUID().slice(0, 8)}`, at: nowIso(), ...receipt };
    doc.receipts.push(full);
    return full;
  };

  // ---- prompt text builders (deterministic for commandId idempotency) -----
  const truncate = (text, max = maxPromptChars) => (text.length > max ? `${text.slice(0, max)}\n...[truncated]` : text);
  const criteriaLines = (tasks, { includeStatements = true } = {}) => tasks.map((task) => {
    const lines = [`### Task ${task.id}: ${task.title}`];
    for (const c of task.acceptanceCriteria) {
      const v = c.verification;
      const spec = v.type === 'test'
        ? `test name="${v.name}" expectExitCode=${v.expectExitCode}${v.command ? ` command="${v.command}"` : ''}`
        : `artifact name="${v.name}" sha256=${v.sha256}`;
      lines.push(`- criterion ${c.id}${includeStatements ? `: ${c.statement}` : ''} [verify ${spec}]`);
    }
    return lines.join('\n');
  }).join('\n\n');

  const buildImplementPrompt = (doc, task, attempt, phase, findings) => {
    const parts = [
      `# Vanthor lifecycle ${phase} task`,
      `Lifecycle run: ${doc.runId}`,
      `Correlation id: ${doc.correlationId}`,
      `Plan revision: ${doc.planRevision}`,
      `Goal (revision ${doc.goal.revision ?? 'unspecified'}):`,
      doc.goal.statement,
      '',
      `Task ${task.id}: ${task.title}`,
      `Executor role: ${task.role} · identity: ${task.identity}`,
      '',
      task.instructions,
      '',
      'Acceptance criteria (the independent reviewer will verify these against objective evidence):',
      criteriaLines([task]),
      '',
      'When you finish, you must report objective evidence drawn from what actually happened: test command names with their real exit codes and artifact sha256 computed from the files you changed. A claim without matching evidence is not accepted.',
    ];
    if (phase === 'correction') {
      parts.push('', 'Open independent review findings to correct (retained from the reviewer):');
      for (const f of findings) parts.push(`- [${f.criterionId ?? 'general'}] ${f.statement}`);
    }
    return truncate(parts.join('\n'));
  };

  const buildReviewPrompt = (doc, attempt) => {
    // Whitelist only plan-level fields. Never include task.instructions, the
    // implementer prompt, implementer output, prior findings, conversation or
    // attachments — the reviewer gets a clean, independently verifiable context.
    const parts = [
      '# Vanthor independent lifecycle review',
      `Lifecycle run: ${doc.runId}`,
      `Correlation id: ${doc.correlationId}`,
      `Plan revision: ${doc.planRevision}`,
      `Reviewer role: ${doc.review.role} · identity: ${doc.review.identity}`,
      `Review attempt: ${attempt}`,
      `Goal (revision ${doc.goal.revision ?? 'unspecified'}):`,
      doc.goal.statement,
      '',
      'You are an independent reviewer. Do not modify files. Re-run the acceptance checks yourself against the current artifacts and return objective evidence: test names with real exit codes and artifact sha256 values you observed. Do not approve unless every mandatory criterion is backed by matching evidence. Report any defect as a finding referencing the criterion id.',
      '',
      'Acceptance criteria:',
      criteriaLines(doc.tasks, { includeStatements: true }),
      '',
      'Return in your worker result: lifecycleResult = { verdict: "pass"|"defect", reviewedBy: "<your identity>", findings: [{criterionId, taskId, statement}], evidence: { tests:[{name, exitCode, command?}], artifacts:[{name, sha256, bytes?}] } }.',
    ];
    return truncate(parts.join('\n'));
  };

  const buildPromptPayload = (doc, target, phase, attempt) => {
    const isReview = phase === 'review';
    const task = isReview ? null : target;
    const promptText = isReview ? buildReviewPrompt(doc, attempt) : buildImplementPrompt(doc, task, attempt, phase, doc.findings.filter((f) => f.status === 'open' && !f.stale && (f.taskId === task.id || !f.taskId)));
    const commandId = `v7lc:${doc.runId}:${isReview ? 'review' : task.id}:${attempt}:${doc.planRevision}:${phase}`;
    const role = isReview ? doc.review.role : task.role;
    const identity = isReview ? doc.review.identity : task.identity;
    const metadata = {
      lifecycle: {
        schema: V7_LIFECYCLE_PROMPT_SCHEMA, runId: doc.runId, correlationId: doc.correlationId,
        phase, taskId: isReview ? null : task.id, attempt, planRevision: doc.planRevision,
        identity, role, promptCommandId: commandId,
      },
    };
    const payload = {
      projectId: doc.projectId, promptText,
      title: `[lifecycle] ${doc.title.slice(0, 110)} · ${isReview ? 'review' : task.id} · attempt ${attempt}`.slice(0, 240),
      mode: isReview ? 'review' : (doc.semantics === 'autonomous' ? 'autonomous' : 'execute'),
      role, priority: 'medium', commandId, metadata,
    };
    for (const key of ['repositoryId', 'branch', 'worktreeId']) {
      if (doc.execution && nonEmptyString(doc.execution[key])) payload[key] = doc.execution[key];
    }
    return { payload, commandId, promptDigest: sha256Hex(promptText) };
  };

  // ---- dispatch orchestration ---------------------------------------------
  const dispatchPreparedIntent = async (doc, { dispatchPrompt, kind, target, attempt, phase }) => {
    const { payload, promptDigest } = buildPromptPayload(doc, target, phase, attempt);
    const isReview = phase === 'review';
    // Intent/attempt/lease/event sequence is already persisted by the caller
    // BEFORE this asynchronous side effect. Append a marker only.
    appendEvent(doc, 'side_effect_dispatch_started', { phase, taskId: isReview ? null : target.id, attempt, promptDigest });
    saveRun(doc);
    let result;
    try { result = await dispatchPrompt(payload); }
    catch (error) { result = { status: 0, body: { error: error?.message ?? String(error), code: 'lifecycle/dispatch-error' } }; }
    const fresh = loadRun(doc.runId);
    const ok = result && (result.status === 201 || result.status === 200) && isRecord(result.body) && typeof result.body.id === 'string' && result.body.id;
    const targetAfter = isReview ? fresh.reviewState : fresh.tasks.find((t) => t.id === target.id);
    if (!ok) {
      fresh.lastDispatchError = { at: nowIso(), phase, taskId: isReview ? null : target.id, attempt, httpStatus: result?.status ?? 0, code: result?.body?.code ?? 'lifecycle/dispatch-failed', message: String(result?.body?.error ?? 'prompt creation failed').slice(0, 400) };
      appendEvent(fresh, 'side_effect_dispatch_failed', { phase, taskId: isReview ? null : target.id, attempt, httpStatus: result?.status ?? 0, errorCode: fresh.lastDispatchError.code });
      bump(fresh); saveRun(fresh);
      fail('lifecycle/dispatch-failed', `prompt creation failed (${fresh.lastDispatchError.httpStatus}): ${fresh.lastDispatchError.message}`, 502, { phase, attempt, httpStatus: fresh.lastDispatchError.httpStatus, code: fresh.lastDispatchError.code });
    }
    const promptId = result.body.id;
    // The scheduler may already have claimed the prompt while we awaited the
    // route. Keep the recorded attempt link intact and only fill a null promptId.
    if (!targetAfter) fail('lifecycle/state-corrupt', 'lifecycle target disappeared during dispatch', 503);
    if (targetAfter.promptId && targetAfter.promptId !== promptId) {
      fail('lifecycle/duplicate-prompt', 'a different prompt id was already recorded for this attempt', 409, { existing: targetAfter.promptId, received: promptId });
    }
    if (!targetAfter.promptId) {
      targetAfter.promptId = promptId;
      if (isReview) { if (targetAfter.status === 'intent') targetAfter.status = 'queued'; }
      else if (targetAfter.status === 'intent') targetAfter.status = 'queued';
    }
    fresh.lastDispatchError = null;
    appendEvent(fresh, 'prompt_queued', { phase, taskId: isReview ? null : target.id, attempt, promptId, promptStatus: result.body.status ?? null, idempotentRoute: result.body.idempotent === true });
    bump(fresh); saveRun(fresh);
    return { promptId, promptStatus: result.body.status ?? null, idempotent: result.body.idempotent === true };
  };

  const prepareTaskDispatchIntent = (doc, task, { phase, attempt }) => {
    task.attempt = attempt;
    task.promptId = null;
    task.claim = null;
    task.outcome = null;
    task.attemptArtifacts = null;
    task.lease = {
      owner: `${WORKER_OWNER_PREFIX}${doc.runId}`, attempt,
      acquiredAt: nowIso(), expiresAt: new Date(clockNow() + effectiveLeaseMs).toISOString(),
    };
    task.status = 'intent';
    appendEvent(doc, 'task_dispatch_intent', {
      taskId: task.id, phase, attempt, leaseOwner: task.lease.owner, leaseExpiresAt: task.lease.expiresAt,
      planRevision: doc.planRevision, correlationId: doc.correlationId,
    });
  };
  const prepareReviewDispatchIntent = (doc, attempt) => {
    doc.reviewState = {
      ...doc.reviewState, attempt, promptId: null, claim: null, outcome: null, status: 'intent',
      lease: { owner: `${WORKER_OWNER_PREFIX}${doc.runId}`, attempt, acquiredAt: nowIso(), expiresAt: new Date(clockNow() + effectiveLeaseMs).toISOString() },
    };
    appendEvent(doc, 'review_dispatch_intent', {
      phase: 'review', attempt, leaseOwner: doc.reviewState.lease.owner, leaseExpiresAt: doc.reviewState.lease.expiresAt,
      planRevision: doc.planRevision, reviewerRole: doc.review.role, reviewerIdentity: doc.review.identity,
    });
  };

  // Reconcile an already-persisted intent whose prompt was never recorded
  // (crash between intent commit and route response). Safe because the prompt
  // route commandId is stable per run/phase/task/attempt/planRevision.
  const findPendingIntent = (doc) => {
    for (const task of doc.tasks) if (task.status === 'intent') return { kind: 'task', task };
    if (doc.reviewState?.status === 'intent') return { kind: 'review' };
    return null;
  };
  const reconcilePendingIntent = async (doc, { dispatchPrompt }) => {
    const pending = findPendingIntent(doc);
    if (!pending) return null;
    if (pending.kind === 'review') {
      const attempt = doc.reviewState.attempt;
      appendEvent(doc, 'dispatch_intent_reconciled', { phase: 'review', attempt });
      const out = await dispatchPreparedIntent(doc, { dispatchPrompt, kind: 'review', target: null, attempt, phase: 'review' });
      return { ...out, reconciled: true };
    }
    const task = pending.task;
    const phase = task.attempt > 1 ? 'correction' : 'implement';
    appendEvent(doc, 'dispatch_intent_reconciled', { taskId: task.id, phase, attempt: task.attempt });
    const out = await dispatchPreparedIntent(doc, { dispatchPrompt, kind: phase, target: task, attempt: task.attempt, phase });
    return { ...out, reconciled: true };
  };

  // ---- owner operations ----------------------------------------------------
  const createRun = (body, { actor } = {}) => {
    assertOwnerActor(actor);
    if (!isRecord(body)) fail('lifecycle/invalid-body', 'a JSON object body is required', 400);
    for (const key of Object.keys(body)) {
      if (!['title', 'goal', 'tasks', 'review', 'projectId', 'workspaceId', 'correlationId', 'intent', 'maxCorrections', 'execution', 'semantics', 'commandId'].includes(key)) {
        fail('lifecycle/invalid-body-field', `unsupported field: ${key}`, 400);
      }
    }
    const commandId = parseCommandId(body);
    if (!nonEmptyString(body.projectId)) fail('lifecycle/project-required', 'projectId is required', 400);
    const scope = projectScope(body.projectId);
    if (!scope) fail('lifecycle/project-not-found', 'project not found', 404);
    const tenant = ownerTenantId();
    if (!tenant || scope.tenant_id !== tenant) fail('lifecycle/project-outside-owner-tenant', 'the project is outside the owner tenant', 403);
    if (body.workspaceId !== undefined && body.workspaceId !== null && body.workspaceId !== scope.workspace_id) {
      fail('lifecycle/workspace-mismatch', 'workspaceId does not match the project workspace', 400);
    }
    const intent = body.intent === undefined ? 'plan' : body.intent;
    if (intent !== 'plan' && intent !== 'ask') fail('lifecycle/invalid-intent', 'intent must be "plan" or "ask"', 400);
    const goal = validateGoal(body.goal);
    const tasksNormalized = normalizeTasks(body.tasks ?? [], { allowEmpty: intent === 'ask' });
    const review = normalizeReview(body.review);
    assertReviewerIndependent(review, tasksNormalized);
    const maxCorrections = body.maxCorrections === undefined ? 1 : body.maxCorrections;
    if (!Number.isInteger(maxCorrections) || maxCorrections < 0 || maxCorrections > 5) fail('lifecycle/invalid-max-corrections', 'maxCorrections must be an integer between 0 and 5', 400);
    const semantics = body.semantics === 'autonomous' ? 'autonomous' : 'execute';
    const title = body.title === undefined ? goal.statement.trim().split('\n')[0].slice(0, 120) : body.title;
    if (!nonEmptyString(title) || title.length > 240) fail('lifecycle/invalid-title', 'title must be a non-empty string of at most 240 characters', 400);
    const correlationId = body.correlationId === undefined ? `corr_${randomUUID()}` : body.correlationId;
    if (typeof correlationId !== 'string' || !CORRELATION_RE.test(correlationId)) fail('lifecycle/invalid-correlation-id', 'correlationId must match [A-Za-z0-9_.:-]{1,160}', 400);
    const runId = `lr_${randomUUID().slice(0, 12)}`;
    const at = nowIso();
    const doc = {
      schema: V7_LIFECYCLE_SCHEMA, version: V7_LIFECYCLE_STATE_VERSION, runId, correlationId,
      revision: 1, createdAt: at, updatedAt: at, createdBy: actor.userId,
      projectId: scope.id, workspaceId: scope.workspace_id, tenantId: scope.tenant_id,
      title: title.trim(), goal, goalDigest: null, semantics,
      status: intent === 'ask' ? 'ask' : (tasksNormalized.length ? 'plan' : 'ask'),
      planRevision: 1, planDigest: null,
      tasks: tasksNormalized.map((t) => ({
        ...t, status: 'pending', attempt: 0, promptId: null, lease: null, claim: null, outcome: null,
        criterionResults: null, evidenceRecordedAt: null, attemptArtifacts: null,
      })),
      review, maxCorrections, correctionsUsed: 0,
      reviewState: { attempt: 0, promptId: null, lease: null, claim: null, outcome: null, status: null, lastResult: null, needsRereview: false },
      authorization: null, stop: null, lastSeq: 0, commands: {},
      events: [], receipts: [], evidence: [], findings: [], prDraft: null,
      integration: null, delivery: null,
      execution: normalizeExecution(body.execution),
      limits: { leaseMs: effectiveLeaseMs },
    };
    recomputePlanDigest(doc);
    appendEvent(doc, 'run_planned', { planRevision: doc.planRevision, status: doc.status, goalDigest: doc.goalDigest, taskCount: doc.tasks.length, correlationId });
    if (commandId) recordCommand(doc, commandId, 'create', commandFingerprint({ body, runId }));
    saveRun(doc);
    return publicView(doc);
  };

  const getRun = (runId) => publicView(loadRun(runId));
  const listRuns = () => ({ runs: listRunViews() });
  const lifecycleStatus = () => {
    const runs = listRunViews();
    const byStatus = {};
    for (const run of runs) byStatus[run.status] = (byStatus[run.status] ?? 0) + 1;
    return { schema: V7_LIFECYCLE_SCHEMA, version: V7_LIFECYCLE_STATE_VERSION, runCount: runs.length, byStatus };
  };

  const editPlan = (runId, body, { actor } = {}) => {
    assertOwnerActor(actor);
    if (!isRecord(body)) fail('lifecycle/invalid-body', 'a JSON object body is required', 400);
    const allowed = ['expectedRevision', 'title', 'goal', 'tasks', 'review', 'maxCorrections', 'execution', 'commandId'];
    for (const key of Object.keys(body)) if (!allowed.includes(key)) fail('lifecycle/invalid-body-field', `unsupported field: ${key}`, 400);
    const doc = loadRun(runId);
    requireExpectedRevision(body, doc);
    if (doc.stop) fail('lifecycle/stopped', 'this run is stopped; resume before editing the plan', 409);
    if (doc.integration) fail('lifecycle/integration-active', 'the plan cannot be edited after integration has been enqueued; the recorded candidate and target binding are immutable', 409, { candidateId: doc.integration.candidateId ?? null });
    if (!['ask', 'plan', 'blocked', 'ready_for_integration', 'executing', 'review', 'correction', 're_review'].includes(doc.status)) {
      fail('lifecycle/edit-not-allowed', `plan cannot be edited while the run is ${doc.status}`, 409);
    }
    // Never edit under a live prompt or a pending dispatch intent.
    for (const task of doc.tasks) {
      if (task.status === 'intent' || promptIsLive(task.promptId)) fail('lifecycle/task-in-flight', 'a task prompt is in flight; stop or wait before editing the plan', 409);
    }
    if (doc.reviewState.status === 'intent' || promptIsLive(doc.reviewState.promptId)) fail('lifecycle/task-in-flight', 'a review prompt is in flight; stop or wait before editing the plan', 409);
    const hasChange = ['title', 'goal', 'tasks', 'review', 'maxCorrections', 'execution'].some((key) => body[key] !== undefined);
    if (!hasChange) fail('lifecycle/no-plan-change', 'at least one plan field (title, goal, tasks, review, maxCorrections, execution) is required', 400);
    const next = clone(doc);
    if (body.title !== undefined) {
      if (!nonEmptyString(body.title) || body.title.length > 240) fail('lifecycle/invalid-title', 'title must be a non-empty string of at most 240 characters', 400);
      next.title = body.title.trim();
    }
    if (body.goal !== undefined) next.goal = validateGoal(body.goal);
    if (body.tasks !== undefined) {
      const normalized = normalizeTasks(body.tasks);
      next.tasks = normalized.map((t) => ({
        ...t, status: 'pending', attempt: 0, promptId: null, lease: null, claim: null, outcome: null,
        criterionResults: null, evidenceRecordedAt: null, attemptArtifacts: null,
      }));
    } else {
      next.tasks = next.tasks.map((t) => ({
        ...t, status: 'pending', attempt: 0, promptId: null, lease: null, claim: null, outcome: null,
        criterionResults: null, evidenceRecordedAt: null, attemptArtifacts: null,
      }));
    }
    if (body.review !== undefined) next.review = normalizeReview(body.review);
    assertReviewerIndependent(next.review, next.tasks);
    if (body.maxCorrections !== undefined) {
      if (!Number.isInteger(body.maxCorrections) || body.maxCorrections < 0 || body.maxCorrections > 5) fail('lifecycle/invalid-max-corrections', 'maxCorrections must be an integer between 0 and 5', 400);
      next.maxCorrections = body.maxCorrections;
    }
    if (body.execution !== undefined) next.execution = normalizeExecution(body.execution);
    const staleEvidence = next.evidence.filter((entry) => !entry.stale).length;
    for (const entry of next.evidence) if (!entry.stale) { entry.stale = true; entry.staleAt = nowIso(); entry.staleReason = 'plan-edited'; }
    for (const finding of next.findings) if (!finding.stale && finding.status === 'open') { finding.stale = true; finding.staleAt = nowIso(); finding.staleReason = 'plan-edited'; }
    const hadAuthorization = Boolean(next.authorization);
    next.authorization = null;
    next.reviewState = { attempt: 0, promptId: null, lease: null, claim: null, outcome: null, status: null, lastResult: null, needsRereview: false };
    next.correctionsUsed = 0;
    next.prDraft = null;
    next.status = next.tasks.length ? 'plan' : 'ask';
    next.planRevision = (Number(doc.planRevision) || 0) + 1;
    next.stop = null;
    recomputePlanDigest(next);
    appendEvent(next, 'plan_edited', {
      planRevision: next.planRevision, planDigest: next.planDigest, staleEvidenceCount: staleEvidence,
      invalidatedAuthorization: hadAuthorization, status: next.status,
    });
    bump(next); saveRun(next);
    return publicView(next);
  };

  const authorizeRun = async (runId, body, { actor, dispatchPrompt } = {}) => {
    assertOwnerActor(actor);
    if (!isRecord(body)) fail('lifecycle/invalid-body', 'a JSON object body is required', 400);
    for (const key of Object.keys(body)) if (!['expectedRevision', 'confirm', 'commandId', 'mode'].includes(key)) fail('lifecycle/invalid-body-field', `unsupported field: ${key}`, 400);
    const commandId = parseCommandId(body);
    const mode = body.mode === undefined ? null : body.mode;
    if (mode !== null && mode !== 'execute' && mode !== 'autonomous') fail('lifecycle/invalid-mode', 'mode must be "execute" or "autonomous"', 400);
    const fingerprint = commandFingerprint({ runId, kind: 'run', expectedRevision: body.expectedRevision, confirm: body.confirm, mode });
    let doc = loadRun(runId);
    const replay = commandReplay(doc, commandId, 'run', fingerprint);
    if (replay) return publicView(doc, { idempotent: true });
    if (doc.stop) fail('lifecycle/stopped', 'this run is stopped; resume before running it again', 409);
    if (body.confirm !== true) fail('lifecycle/confirmation-required', 'Run requires explicit confirm:true (owner authorization)', 400);
    assertScopeValid(doc);
    if (doc.status === 'ask') fail('lifecycle/not-planned', 'the run has no executable plan; edit the plan with tasks and acceptance criteria first', 409);
    if (doc.status === 'plan') {
      requireExpectedRevision(body, doc);
      if (!doc.tasks.length) fail('lifecycle/not-planned', 'the plan has no tasks', 409);
      for (const task of doc.tasks) {
        if (!task.acceptanceCriteria?.length) fail('lifecycle/not-planned', `task ${task.id} has no acceptance criteria`, 409);
      }
      assertReviewerIndependent(doc.review, doc.tasks);
      if (doc.authorization && !doc.authorization.revokedAt && doc.authorization.planRevision === doc.planRevision) {
        // already authorized under this plan revision: idempotent
        return publicView(doc, { idempotent: true });
      }
      const grantId = `lg_${randomUUID().slice(0, 12)}`;
      doc.authorization = {
        grantId, authorizedBy: actor.userId, authorizedAt: nowIso(), planRevision: doc.planRevision,
        planDigest: doc.planDigest, goalDigest: doc.goalDigest, mode: mode ?? 'execute', revokedAt: null,
      };
      doc.semantics = mode ?? doc.semantics;
      doc.status = 'authorized';
      appendEvent(doc, 'run_authorized', {
        grantId, authorizedBy: actor.userId, planRevision: doc.planRevision, planDigest: doc.planDigest,
        goalDigest: doc.goalDigest, mode: doc.semantics, confirmed: true,
      });
      const firstTask = doc.tasks.find((t) => t.status === 'pending' || t.status === 'intent');
      if (firstTask) prepareTaskDispatchIntent(doc, firstTask, { phase: 'implement', attempt: 1 });
      doc.status = 'executing';
      appendEvent(doc, 'run_started', { grantId, firstTaskId: firstTask?.id ?? null });
      bump(doc); saveRun(doc);
      if (firstTask) {
        if (typeof dispatchPrompt !== 'function') fail('lifecycle/dispatch-unavailable', 'prompt dispatch is not available', 500);
        await dispatchPreparedIntent(doc, { dispatchPrompt, kind: 'implement', target: firstTask, attempt: 1, phase: 'implement' });
      }
      const fresh = loadRun(runId);
      if (commandId) { recordCommand(fresh, commandId, 'run', fingerprint); bump(fresh); saveRun(fresh); }
      return publicView(loadRun(runId));
    }
    // Authorized/executing/review/correction/re_review/ready: duplicate Run
    // requests are idempotent and must not create a second prompt. If a prior
    // dispatch intent was committed but its prompt id was never recorded, finish
    // that same idempotent dispatch (same commandId) rather than creating new.
    if (['authorized', 'executing', 'review', 'correction', 're_review', 'ready_for_integration'].includes(doc.status)) {
      if (typeof dispatchPrompt === 'function' && findPendingIntent(doc)) {
        await reconcilePendingIntent(doc, { dispatchPrompt });
      }
      const fresh = loadRun(runId);
      if (commandId) { recordCommand(fresh, commandId, 'run', fingerprint); bump(fresh); saveRun(fresh); }
      return publicView(loadRun(runId), { idempotent: true });
    }
    fail('lifecycle/run-not-allowed', `the run cannot be started from status ${doc.status}; edit the plan or resume first`, 409, { status: doc.status });
  };

  const advance = async (runId, body, { actor, dispatchPrompt } = {}) => {
    assertOwnerActor(actor);
    if (!isRecord(body)) fail('lifecycle/invalid-body', 'a JSON object body is required', 400);
    for (const key of Object.keys(body)) if (!['expectedRevision', 'commandId'].includes(key)) fail('lifecycle/invalid-body-field', `unsupported field: ${key}`, 400);
    const commandId = parseCommandId(body);
    const fingerprint = commandFingerprint({ runId, kind: 'advance', expectedRevision: body.expectedRevision });
    let doc = loadRun(runId);
    if (commandReplay(doc, commandId, 'advance', fingerprint)) return publicView(doc, { idempotent: true });
    requireExpectedRevision(body, doc);
    if (doc.stop || doc.status === 'stopping' || doc.status === 'cancelled') fail('lifecycle/stopped', 'this run is stopped; no further transitions are allowed', 409, { status: doc.status });
    if (doc.status === 'blocked') fail('lifecycle/blocked', `this run is blocked: ${doc.blockReason?.code ?? 'blocked'} — ${doc.blockReason?.message ?? 'edit the plan to continue'}`, 409, { blockReason: doc.blockReason ?? null });
    if (doc.status === 'ready_for_integration') {
      if (commandId) { recordCommand(doc, commandId, 'advance', fingerprint); bump(doc); saveRun(doc); }
      return publicView(loadRun(runId), { idempotent: true });
    }
    assertScopeValid(doc);
    if (typeof dispatchPrompt !== 'function') fail('lifecycle/dispatch-unavailable', 'prompt dispatch is not available', 500);

    // Reconcile a persisted intent first (crash/restart recovery).
    if (findPendingIntent(doc)) {
      const reconciled = await reconcilePendingIntent(doc, { dispatchPrompt });
      const fresh = loadRun(runId);
      if (commandId) { recordCommand(fresh, commandId, 'advance', fingerprint); bump(fresh); saveRun(fresh); }
      return publicView(loadRun(runId), { idempotent: Boolean(reconciled?.reconciled), reconciled: true });
    }
    // Any live prompt means the transition is not due yet.
    if (doc.tasks.some((t) => promptIsLive(t.promptId)) || promptIsLive(doc.reviewState.promptId)) {
      return publicView(doc, { idempotent: true, waiting: true });
    }

    if (doc.status === 'authorized' || doc.status === 'executing') {
      // Dispatch the next pending implementation task.
      const nextTask = doc.tasks.find((t) => t.status === 'pending' || t.status === 'failed' || t.status === 'needs_evidence');
      if (nextTask) {
        if (nextTask.status === 'failed' || nextTask.status === 'needs_evidence') {
          fail('lifecycle/task-not-eligible', `task ${nextTask.id} is ${nextTask.status}; edit the plan before running it again`, 409, { taskId: nextTask.id, status: nextTask.status });
        }
        prepareTaskDispatchIntent(doc, nextTask, { phase: 'implement', attempt: 1 });
        appendEvent(doc, 'task_advance_dispatch', { taskId: nextTask.id, phase: 'implement', attempt: 1 });
        bump(doc); saveRun(doc);
        await dispatchPreparedIntent(doc, { dispatchPrompt, kind: 'implement', target: nextTask, attempt: 1, phase: 'implement' });
        const fresh = loadRun(runId);
        if (commandId) { recordCommand(fresh, commandId, 'advance', fingerprint); bump(fresh); saveRun(fresh); }
        return publicView(loadRun(runId));
      }
      const allRecorded = doc.tasks.length > 0 && doc.tasks.every((t) => t.status === 'evidence_recorded' || t.status === 'verified');
      if (!allRecorded) {
        const blocking = doc.tasks.filter((t) => !['evidence_recorded', 'verified'].includes(t.status)).map((t) => ({ taskId: t.id, status: t.status }));
        fail('lifecycle/task-not-complete', 'implementation tasks are not complete; advance cannot dispatch review yet', 409, { tasks: blocking });
      }
      const attempt = (Number(doc.reviewState.attempt) || 0) + 1;
      doc.status = 'review';
      doc.reviewState.needsRereview = false;
      prepareReviewDispatchIntent(doc, attempt);
      appendEvent(doc, 'review_advance_dispatch', { attempt });
      bump(doc); saveRun(doc);
      await dispatchPreparedIntent(doc, { dispatchPrompt, kind: 'review', target: null, attempt, phase: 'review' });
      const fresh = loadRun(runId);
      if (commandId) { recordCommand(fresh, commandId, 'advance', fingerprint); bump(fresh); saveRun(fresh); }
      return publicView(loadRun(runId));
    }

    if (doc.status === 'correction') {
      const pendingCorrection = doc.tasks.find((t) => t.status === 'correction_pending');
      if (pendingCorrection) {
        const attempt = (Number(pendingCorrection.attempt) || 1) + 1;
        if ((Number(doc.correctionsUsed) || 0) >= doc.maxCorrections) {
          doc.status = 'blocked';
          doc.blockReason = { code: 'lifecycle/corrections-exhausted', message: 'the configured correction bound is exhausted', at: nowIso() };
          appendEvent(doc, 'run_blocked', { code: doc.blockReason.code });
          bump(doc); saveRun(doc);
          fail('lifecycle/corrections-exhausted', 'the configured correction bound is exhausted', 409);
        }
        doc.correctionsUsed = (Number(doc.correctionsUsed) || 0) + 1;
        prepareTaskDispatchIntent(doc, pendingCorrection, { phase: 'correction', attempt });
        appendEvent(doc, 'correction_advance_dispatch', { taskId: pendingCorrection.id, attempt, correctionsUsed: doc.correctionsUsed, maxCorrections: doc.maxCorrections });
        bump(doc); saveRun(doc);
        await dispatchPreparedIntent(doc, { dispatchPrompt, kind: 'correction', target: pendingCorrection, attempt, phase: 'correction' });
        const fresh = loadRun(runId);
        if (commandId) { recordCommand(fresh, commandId, 'advance', fingerprint); bump(fresh); saveRun(fresh); }
        return publicView(loadRun(runId));
      }
      const allRecorded = doc.tasks.length > 0 && doc.tasks.every((t) => t.status === 'evidence_recorded' || t.status === 'verified');
      if (doc.reviewState.needsRereview === true && allRecorded) {
        const attempt = (Number(doc.reviewState.attempt) || 0) + 1;
        doc.status = 're_review';
        prepareReviewDispatchIntent(doc, attempt);
        appendEvent(doc, 'review_advance_dispatch', { attempt, rereview: true });
        bump(doc); saveRun(doc);
        await dispatchPreparedIntent(doc, { dispatchPrompt, kind: 'review', target: null, attempt, phase: 'review' });
        const fresh = loadRun(runId);
        if (commandId) { recordCommand(fresh, commandId, 'advance', fingerprint); bump(fresh); saveRun(fresh); }
        return publicView(loadRun(runId));
      }
      fail('lifecycle/no-eligible-advance', 'no correction or re-review is eligible from the current task state', 409);
    }

    fail('lifecycle/no-eligible-advance', `no lifecycle transition is eligible from status ${doc.status}`, 409, { status: doc.status });
  };

  const stopInternal = (doc, { actor, cancelPrompt, reason }) => {
    if (doc.stop) return publicView(doc, { idempotent: true });
    const at = nowIso();
    doc.stop = {
      requestedAt: at, by: actor.userId, reason: typeof reason === 'string' ? reason.slice(0, 500) : 'owner stop',
      acks: {},
    };
    appendEvent(doc, 'stop_requested', { reason: doc.stop.reason, by: actor.userId });
    // Persist the barrier BEFORE requesting any cancellation.
    bump(doc); saveRun(doc);
    const promptIds = [];
    for (const task of doc.tasks) if (task.promptId) promptIds.push({ promptId: task.promptId, taskId: task.id });
    if (doc.reviewState.promptId) promptIds.push({ promptId: doc.reviewState.promptId, taskId: null });
    let anyLive = false;
    for (const { promptId, taskId } of promptIds) {
      const before = getPromptRow(promptId);
      if (!before) continue;
      if (['queued', 'waiting', 'running'].includes(before.status)) {
        let cancelResult = null;
        try { cancelResult = typeof cancelPrompt === 'function' ? cancelPrompt(promptId, `lifecycle stopped: ${doc.stop.reason}`) : null; }
        catch (error) { cancelResult = { error: error?.message ?? String(error) }; }
        const after = getPromptRow(promptId);
        const stillLive = Boolean(after && ['queued', 'waiting', 'running'].includes(after.status));
        if (stillLive) anyLive = true;
        doc.stop.acks[promptId] = {
          at: nowIso(), taskId, before: before.status, cancelChanged: cancelResult?.changed ?? null,
          cancelling: cancelResult?.cancelling === true, after: after?.status ?? null, resolved: !stillLive,
        };
        appendEvent(doc, stillLive ? 'prompt_cancel_pending' : 'prompt_cancelled', { promptId, taskId, statusAfter: after?.status ?? null, cancelling: cancelResult?.cancelling === true });
      } else {
        doc.stop.acks[promptId] = { at: nowIso(), taskId, before: before.status, after: before.status, resolved: true };
      }
    }
    doc.status = anyLive ? 'stopping' : 'cancelled';
    appendEvent(doc, anyLive ? 'stop_pending_effect' : 'run_cancelled', { unresolvedPrompts: anyLive ? Object.values(doc.stop.acks).filter((a) => !a.resolved).length : 0 });
    bump(doc); saveRun(doc);
    return publicView(doc);
  };

  const stop = (runId, body, { actor, cancelPrompt } = {}) => {
    assertOwnerActor(actor);
    if (body !== undefined && body !== null && !isRecord(body)) fail('lifecycle/invalid-body', 'a JSON object body is required', 400);
    const doc = loadRun(runId);
    if (doc.stop) return publicView(doc, { idempotent: true });
    if (!['ask', 'plan', 'authorized', 'executing', 'review', 'correction', 're_review', 'blocked', 'ready_for_integration'].includes(doc.status)) {
      return publicView(doc);
    }
    return stopInternal(doc, { actor, cancelPrompt, reason: body?.reason });
  };

  const revoke = (runId, body, { actor, cancelPrompt } = {}) => {
    assertOwnerActor(actor);
    if (body !== undefined && body !== null && !isRecord(body)) fail('lifecycle/invalid-body', 'a JSON object body is required', 400);
    const doc = loadRun(runId);
    if (!doc.authorization) fail('lifecycle/no-authorization', 'this run has no authorization grant to revoke', 409);
    if (doc.authorization.revokedAt) return publicView(doc, { idempotent: true });
    // A locally delivered run is terminal: revoking after delivery must not
    // rewrite the delivered outcome or touch the already-updated target ref.
    if (doc.status === 'delivered') return publicView(doc, { idempotent: true });
    doc.authorization.revokedAt = nowIso();
    doc.authorization.revokedBy = actor.userId;
    doc.authorization.revokeReason = typeof body?.reason === 'string' ? body.reason.slice(0, 500) : 'authorization revoked by owner';
    appendEvent(doc, 'authorization_revoked', { grantId: doc.authorization.grantId, by: actor.userId, reason: doc.authorization.revokeReason });
    if (doc.stop) { bump(doc); saveRun(doc); return publicView(doc); }
    bump(doc);
    return stopInternal(doc, { actor, cancelPrompt, reason: 'authorization revoked' });
  };

  const resume = (runId, body, { actor } = {}) => {
    assertOwnerActor(actor);
    if (!isRecord(body)) fail('lifecycle/invalid-body', 'a JSON object body is required', 400);
    for (const key of Object.keys(body)) if (!['expectedRevision', 'confirm', 'commandId', 'preview'].includes(key)) fail('lifecycle/invalid-body-field', `unsupported field: ${key}`, 400);
    const doc = loadRun(runId);
    if (!doc.stop) fail('lifecycle/not-stopped', 'this run is not stopped', 409);
    if (doc.status === 'stopping') fail('lifecycle/still-running', 'effects are still unresolved; stop acknowledgements are required before resume', 409, { stop: doc.stop });
    if (body.preview === true) {
      return { preview: true, runId, wouldResetTo: 'plan', planRevisionAfter: (Number(doc.planRevision) || 0) + 1, invalidatesEvidence: true, requiresNewAuthorization: true };
    }
    if (body.confirm !== true) fail('lifecycle/confirmation-required', 'resume requires explicit confirm:true', 400);
    requireExpectedRevision(body, doc);
    for (const task of doc.tasks) {
      if (task.status === 'intent' || promptIsLive(task.promptId)) fail('lifecycle/still-running', 'a task prompt is still live; cannot resume yet', 409);
    }
    if (promptIsLive(doc.reviewState.promptId)) fail('lifecycle/still-running', 'a review prompt is still live; cannot resume yet', 409);
    for (const entry of doc.evidence) if (!entry.stale) { entry.stale = true; entry.staleAt = nowIso(); entry.staleReason = 'run-resumed'; }
    for (const finding of doc.findings) if (!finding.stale && finding.status === 'open') { finding.stale = true; finding.staleAt = nowIso(); finding.staleReason = 'run-resumed'; }
    doc.stop = null;
    doc.authorization = null;
    doc.reviewState = { attempt: 0, promptId: null, lease: null, claim: null, outcome: null, status: null, lastResult: null, needsRereview: false };
    doc.correctionsUsed = 0;
    doc.prDraft = null;
    doc.integration = null;
    doc.delivery = null;
    doc.tasks = doc.tasks.map((t) => ({
      ...t, status: 'pending', attempt: 0, promptId: null, lease: null, claim: null, outcome: null, criterionResults: null, evidenceRecordedAt: null, attemptArtifacts: null,
    }));
    doc.status = doc.tasks.length ? 'plan' : 'ask';
    doc.planRevision = (Number(doc.planRevision) || 0) + 1;
    recomputePlanDigest(doc);
    appendEvent(doc, 'run_resumed_to_plan', { planRevision: doc.planRevision, requiresNewAuthorization: true });
    bump(doc); saveRun(doc);
    return publicView(doc);
  };

  // ---- scheduler worker hooks ---------------------------------------------
  const rejectCurrentAttempt = (doc, link, code, message, { block = false } = {}) => {
    appendEvent(doc, 'claim_rejected', { phase: link.phase, taskId: link.taskId ?? null, attempt: link.attempt, promptId: null, code, message: String(message).slice(0, 300) });
    if (block && !doc.stop) {
      doc.status = 'blocked';
      doc.blockReason = { code, message: String(message).slice(0, 400), at: nowIso(), remedy: 'owner edits the plan (invalidates stale evidence) or resumes and authorizes a new attempt' };
      appendEvent(doc, 'run_blocked', { code, taskId: link.taskId ?? null, attempt: link.attempt });
    }
    bump(doc); saveRun(doc);
  };

  /** Called by the scheduler worker wrapper for every claimed prompt. */
  const admitPromptClaim = (runRow, workerCtx = {}) => {
    const link = lifecycleLinkFromRun(runRow);
    if (!link) return { linked: false, allowed: true };
    let doc;
    try { doc = loadRun(link.runId); }
    catch (error) { return { linked: true, allowed: false, code: 'lifecycle/state-unavailable', reason: 'lifecycle state for this prompt is unavailable; fail closed' }; }
    const currentLinkMatches = link.correlationId === doc.correlationId && link.planRevision === doc.planRevision;
    const isReview = link.phase === 'review';
    const target = isReview ? doc.reviewState : doc.tasks.find((t) => t.id === link.taskId);
    if (!target) {
      rejectCurrentAttempt(doc, link, 'lifecycle/stale-attempt', 'prompt refers to a task or review that no longer exists');
      return { linked: true, allowed: false, code: 'lifecycle/stale-attempt', reason: 'stale lifecycle task reference' };
    }
    const sameAttempt = link.attempt === target.attempt;
    const samePrompt = !target.promptId || target.promptId === runRow.id;
    if (!currentLinkMatches || !sameAttempt || !samePrompt) {
      rejectCurrentAttempt(doc, link, 'lifecycle/stale-attempt', 'the prompt does not match the current lifecycle attempt/plan revision');
      return { linked: true, allowed: false, code: 'lifecycle/stale-attempt', reason: 'stale attempt or plan revision' };
    }
    if (doc.stop || doc.status === 'stopping' || doc.status === 'cancelled') {
      rejectCurrentAttempt(doc, link, 'lifecycle/stopped', 'the run is stopped; the queued attempt cannot start');
      return { linked: true, allowed: false, code: 'lifecycle/stopped', reason: 'run stopped' };
    }
    if (!doc.authorization || doc.authorization.revokedAt) {
      rejectCurrentAttempt(doc, link, 'lifecycle/authorization-revoked', 'the authorization grant is missing or revoked');
      return { linked: true, allowed: false, code: 'lifecycle/authorization-revoked', reason: 'authorization revoked' };
    }
    if (doc.authorization.planRevision !== doc.planRevision || doc.authorization.goalDigest !== doc.goalDigest || doc.authorization.planDigest !== doc.planDigest) {
      rejectCurrentAttempt(doc, link, 'lifecycle/stale-authorization', 'the authorization no longer matches the current plan/goal digest');
      return { linked: true, allowed: false, code: 'lifecycle/stale-authorization', reason: 'stale authorization' };
    }
    if (!target.lease || target.lease.attempt !== link.attempt) {
      rejectCurrentAttempt(doc, link, 'lifecycle/stale-lease', 'the attempt has no matching lease');
      return { linked: true, allowed: false, code: 'lifecycle/stale-lease', reason: 'stale lease' };
    }
    if (Date.parse(target.lease.expiresAt) <= clockNow()) {
      rejectCurrentAttempt(doc, link, 'lifecycle/lease-expired', 'the lifecycle dispatch lease deadline has passed', { block: true });
      return { linked: true, allowed: false, code: 'lifecycle/lease-expired', reason: 'lease expired' };
    }
    try { assertScopeValid(doc); }
    catch (error) {
      rejectCurrentAttempt(doc, link, error?.code ?? 'lifecycle/scope-invalid', error?.message ?? 'scope is no longer valid', { block: true });
      return { linked: true, allowed: false, code: error?.code ?? 'lifecycle/scope-invalid', reason: error?.message ?? 'scope invalid' };
    }
    const schedulerAttempt = Number.isInteger(runRow.attempts) ? runRow.attempts : null;
    if (target.outcome && target.outcome.attempt === link.attempt && target.outcome.promptId === runRow.id) {
      rejectCurrentAttempt(doc, link, 'lifecycle/attempt-already-settled', 'this attempt already has a recorded outcome; duplicate delivery refused');
      return { linked: true, allowed: false, code: 'lifecycle/attempt-already-settled', reason: 'attempt already settled' };
    }
    if (target.claim) {
      const sameDelivery = target.claim.promptId === runRow.id && target.claim.attempt === link.attempt
        && (schedulerAttempt === null || Number(target.claim.schedulerAttempt) === schedulerAttempt);
      if (sameDelivery) {
        rejectCurrentAttempt(doc, link, 'lifecycle/duplicate-claim', 'this exact scheduler claim was already acknowledged; duplicate delivery refused');
        return { linked: true, allowed: false, code: 'lifecycle/duplicate-claim', reason: 'duplicate claim' };
      }
      // A genuine scheduler re-claim after pause/restart increments attempts.
      if (schedulerAttempt === null || Number(schedulerAttempt) <= Number(target.claim.schedulerAttempt ?? 0)) {
        rejectCurrentAttempt(doc, link, 'lifecycle/stale-lease', 'a different worker already holds the current attempt lease');
        return { linked: true, allowed: false, code: 'lifecycle/stale-lease', reason: 'stale lease' };
      }
      appendEvent(doc, 'attempt_reclaimed', { phase: link.phase, taskId: link.taskId ?? null, attempt: link.attempt, promptId: runRow.id, previousOwner: target.claim.owner ?? null, workerOwner: workerCtx?.ownerId ?? null });
    }
    target.claim = {
      owner: typeof workerCtx?.ownerId === 'string' ? workerCtx.ownerId : null,
      attempt: link.attempt, promptId: runRow.id, schedulerAttempt,
      at: nowIso(), leaseExpiresAt: runRow.lease_expires_at ?? null,
    };
    target.promptId = runRow.id;
    if (isReview) doc.reviewState.status = 'running'; else target.status = 'running';
    appendEvent(doc, 'attempt_claimed', {
      phase: link.phase, taskId: link.taskId ?? null, attempt: link.attempt, promptId: runRow.id,
      workerOwner: target.claim.owner, schedulerAttempt,
    });
    bump(doc); saveRun(doc);
    return { linked: true, allowed: true, runId: doc.runId, correlationId: doc.correlationId, attempt: link.attempt, phase: link.phase, taskId: link.taskId ?? null };
  };

  const normalizeFindings = (rawFindings, doc, attempt, tasks) => {
    const out = [];
    const byCriterion = new Map();
    for (const task of tasks) for (const c of task.acceptanceCriteria) byCriterion.set(c.id, task.id);
    for (const raw of Array.isArray(rawFindings) ? rawFindings.slice(0, 50) : []) {
      if (!isRecord(raw) || !nonEmptyString(raw.statement)) continue;
      const criterionId = typeof raw.criterionId === 'string' && byCriterion.has(raw.criterionId) ? raw.criterionId : null;
      const explicitTask = typeof raw.taskId === 'string' && tasks.some((t) => t.id === raw.taskId) ? raw.taskId : null;
      const taskId = explicitTask ?? (criterionId ? byCriterion.get(criterionId) : null);
      out.push({
        id: `fd_${randomUUID().slice(0, 8)}`, criterionId, taskId,
        statement: String(raw.statement).slice(0, 1500),
        severity: ['low', 'medium', 'high', 'critical'].includes(raw.severity) ? raw.severity : 'high',
        status: 'open', attempt, at: nowIso(), stale: false,
      });
    }
    return out;
  };

  const recordStopOutcome = (doc, link, target, runRow, workerCtx, outcome) => {
    const at = nowIso();
    target.outcome = {
      attempt: link.attempt, promptId: runRow.id, status: outcome?.status ?? 'cancelled', at,
      outputDigest: sha256Hex(String(outcome?.output ?? '')), errorCode: typeof outcome?.code === 'string' ? outcome.code.slice(0, 120) : null,
    };
    target.status = outcome?.status === 'completed' ? 'stopped_after_result' : 'cancelled';
    // The prompt row of THIS outcome is still 'running' until the scheduler
    // finalizes it after this hook, so exclude it from the live check.
    const reviewLive = Boolean(doc.reviewState.promptId && doc.reviewState.promptId !== runRow.id && promptIsLive(doc.reviewState.promptId));
    const tasksLive = doc.tasks.some((t) => t.promptId && t.promptId !== runRow.id && promptIsLive(t.promptId));
    if (doc.status === 'stopping' && !reviewLive && !tasksLive) doc.status = 'cancelled';
    appendEvent(doc, 'outcome_recorded_after_stop', { phase: link.phase, taskId: link.taskId ?? null, attempt: link.attempt, promptId: runRow.id, outcomeStatus: outcome?.status ?? null });
    addReceipt(doc, {
      kind: 'prompt_outcome', phase: link.phase, taskId: link.taskId ?? null, attempt: link.attempt, promptId: runRow.id,
      promptStatus: outcome?.status ?? null, schedulerAttempts: runRow.attempts ?? null, workerOwner: workerCtx?.ownerId ?? null,
      provider: outcome?.provider ?? null, model: outcome?.model ?? null,
      outputDigest: target.outcome.outputDigest, accepted: false, stopped: true,
    });
    bump(doc); saveRun(doc);
    return { linked: true, accepted: true, stopped: true };
  };

  /** Called by the scheduler worker wrapper after the real worker returned. */
  const recordPromptOutcome = (runRow, workerCtx = {}, outcome = {}) => {
    const link = lifecycleLinkFromRun(runRow);
    if (!link) return { linked: false };
    let doc;
    try { doc = loadRun(link.runId); }
    catch { return { linked: true, accepted: false, code: 'lifecycle/state-unavailable' }; }
    const isReview = link.phase === 'review';
    const target = isReview ? doc.reviewState : doc.tasks.find((t) => t.id === link.taskId);
    if (!target) {
      appendEvent(doc, 'outcome_rejected', { phase: link.phase, taskId: link.taskId ?? null, attempt: link.attempt, code: 'lifecycle/stale-attempt' });
      bump(doc); saveRun(doc);
      return { linked: true, accepted: false, code: 'lifecycle/stale-attempt' };
    }
    const workerOwner = typeof workerCtx?.ownerId === 'string' ? workerCtx.ownerId : null;
    const schedulerAttempt = Number.isInteger(runRow.attempts) ? runRow.attempts : null;
    const stale = link.correlationId !== doc.correlationId || link.planRevision !== doc.planRevision
      || link.attempt !== target.attempt || target.promptId !== runRow.id;
    const badLease = !target.claim || target.claim.attempt !== link.attempt || target.claim.promptId !== runRow.id
      || target.claim.owner !== workerOwner
      || (schedulerAttempt !== null && Number(target.claim.schedulerAttempt) !== schedulerAttempt);
    const already = Boolean(target.outcome && target.outcome.attempt === link.attempt && target.outcome.promptId === runRow.id);
    if (stale || badLease || already) {
      const code = already ? 'lifecycle/duplicate-delivery' : (stale ? 'lifecycle/stale-attempt' : 'lifecycle/stale-lease');
      // Do not let a stale/late delivery mutate the current attempt.
      appendEvent(doc, 'outcome_rejected', { phase: link.phase, taskId: link.taskId ?? null, attempt: link.attempt, promptId: runRow.id, code, workerOwner });
      bump(doc); saveRun(doc);
      return { linked: true, accepted: false, code };
    }
    if (doc.stop || doc.status === 'stopping' || doc.status === 'cancelled') {
      return recordStopOutcome(doc, link, target, runRow, workerCtx, outcome);
    }
    const status = typeof outcome?.status === 'string' ? outcome.status : 'failed';
    const lcRaw = isRecord(outcome?.lifecycleResult) ? outcome.lifecycleResult : null;
    // P0-08 stale-attempt guard: evidence must be bound to the attempt/plan
    // this prompt is actually for. A payload carrying an older attempt/plan
    // revision can never satisfy a criterion in the current attempt.
    const evidenceMismatch = lcRaw ? lifecycleEvidenceBindingMismatch(link, lcRaw) : null;
    const lc = evidenceMismatch ? null : lcRaw;
    if (evidenceMismatch) {
      appendEvent(doc, 'evidence_rejected', {
        phase: link.phase, taskId: link.taskId ?? null, attempt: link.attempt, promptId: runRow.id,
        code: 'lifecycle/stale-evidence', field: evidenceMismatch.field,
        expected: evidenceMismatch.expected, declared: evidenceMismatch.declared,
      });
    }
    const outputDigest = sha256Hex(String(outcome?.output ?? ''));
    const baseOutcome = {
      attempt: link.attempt, promptId: runRow.id, status, at: nowIso(), outputDigest,
      errorCode: typeof outcome?.code === 'string' ? outcome.code.slice(0, 120) : null,
      errorSummary: typeof outcome?.error === 'string' ? outcome.error.slice(0, 400) : null,
      ...(evidenceMismatch ? { evidenceRejected: 'lifecycle/stale-evidence', evidenceRejectedField: evidenceMismatch.field } : {}),
    };
    const receipt = {
      kind: 'prompt_outcome', phase: link.phase, taskId: link.taskId ?? null, attempt: link.attempt,
      promptId: runRow.id, promptStatus: status, schedulerAttempts: schedulerAttempt, workerOwner,
      provider: outcome?.provider ?? null, model: outcome?.model ?? null,
      outputDigest, accepted: false,
      ...(evidenceMismatch ? { evidenceRejected: 'lifecycle/stale-evidence', evidenceRejectedField: evidenceMismatch.field } : {}),
    };

    if (status !== 'completed') {
      target.outcome = baseOutcome;
      target.status = status === 'blocked' ? 'blocked' : (status === 'cancelled' ? 'cancelled' : 'failed');
      doc.status = 'blocked';
      doc.blockReason = {
        code: `lifecycle/worker-${status}`, message: outcome?.error ? String(outcome.error).slice(0, 400) : `the worker returned ${status}`,
        at: nowIso(), remedy: 'owner inspects the failure and edits the plan (invalidating stale evidence) or starts a new run',
      };
      appendEvent(doc, 'task_outcome_failed', { phase: link.phase, taskId: link.taskId ?? null, attempt: link.attempt, promptId: runRow.id, status, errorCode: baseOutcome.errorCode, outputDigest });
      appendEvent(doc, 'run_blocked', { code: doc.blockReason.code, remedy: doc.blockReason.remedy });
      addReceipt(doc, receipt);
      bump(doc); saveRun(doc);
      return { linked: true, accepted: true, runStatus: doc.status };
    }

    if (!isReview) {
      const evidence = normalizeLifecycleEvidence(lc?.evidence);
      // P0-01/P0-05 integration input: the objective file hashes observed by the
      // worker for THIS attempt are retained so the integration adapter can
      // rebuild and verify the candidate from the allowed workspace. Only the
      // latest attempt survives (reset on dispatch / plan edit / resume).
      target.attemptArtifacts = {
        attempt: link.attempt, planRevision: doc.planRevision, at: nowIso(),
        artifacts: evidence.artifacts.map((a) => ({ ...a })),
        tests: evidence.tests.map((t) => ({ ...t })),
      };
      const criteria = evaluateTaskCriteria(target, evidence);
      const allSatisfied = criteria.every((c) => c.satisfied);
      const { evidenceDigest, at } = addEvidenceEntries(doc, target, link.phase, link.attempt, evidence, criteria, link.phase === 'correction' ? 'correction' : 'implementation');
      target.criterionResults = criteria;
      target.evidenceRecordedAt = at;
      target.outcome = { ...baseOutcome, evidenceDigest, criteriaSatisfied: allSatisfied, evidencePresent: (evidence.tests.length + evidence.artifacts.length) > 0 };
      target.status = 'evidence_recorded';
      if (link.phase === 'correction') doc.reviewState.needsRereview = true;
      appendEvent(doc, 'task_evidence_recorded', {
        phase: link.phase, taskId: target.id, attempt: link.attempt, promptId: runRow.id, status,
        evidenceDigest, tests: evidence.tests.length, artifacts: evidence.artifacts.length,
        criteriaSatisfied: allSatisfied,
        satisfied: criteria.filter((c) => c.satisfied).map((c) => c.criterionId),
        unmet: criteria.filter((c) => !c.satisfied).map((c) => c.criterionId),
      });
      if (allSatisfied) appendEvent(doc, 'task_evidence_matched', { taskId: target.id, attempt: link.attempt, evidenceDigest });
      else appendEvent(doc, 'task_evidence_incomplete', { taskId: target.id, attempt: link.attempt, evidenceDigest });
      addReceipt(doc, { ...receipt, accepted: true, evidenceDigest, criteriaSatisfied: allSatisfied, evidence: { tests: evidence.tests.length, artifacts: evidence.artifacts.length } });
      bump(doc); saveRun(doc);
      return { linked: true, accepted: true, criteriaSatisfied: allSatisfied };
    }

    // ---- independent review outcome ----
    const reviewerEcho = typeof lc?.reviewedBy === 'string' ? lc.reviewedBy : null;
    const normLifecycleIdentity = (value) => String(value ?? '').normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');
    const implementerIdentities = new Set();
    for (const t of doc.tasks) { implementerIdentities.add(normLifecycleIdentity(t.identity)); implementerIdentities.add(normLifecycleIdentity(t.role)); }
    // IMM-02: the recorded reviewer identity (and any echoed identity) must be
    // distinct from every implementing identity AND role after normalization.
    // Previously only a case-sensitive echo was compared.
    const reviewerIdentities = [doc.review.identity, reviewerEcho].filter((value) => typeof value === 'string' && value.trim().length > 0);
    if (reviewerIdentities.some((value) => implementerIdentities.has(normLifecycleIdentity(value)))) {
      target.outcome = { ...baseOutcome, verdict: 'refused', findingsCount: 0 };
      target.status = 'recorded';
      target.lastResult = { attempt: link.attempt, verdict: 'refused', reason: 'self-review', at: nowIso() };
      doc.status = 'blocked';
      doc.blockReason = { code: 'lifecycle/self-review-refused', message: 'the reviewer claimed an implementing identity; self-approval is refused', at: nowIso(), remedy: 'run an independent reviewer with a distinct identity' };
      appendEvent(doc, 'self_review_refused', { attempt: link.attempt, promptId: runRow.id, reviewerEcho });
      appendEvent(doc, 'run_blocked', { code: 'lifecycle/self-review-refused' });
      addReceipt(doc, { ...receipt, accepted: false, code: 'lifecycle/self-review-refused' });
      bump(doc); saveRun(doc);
      return { linked: true, accepted: true, runStatus: 'blocked', code: 'lifecycle/self-review-refused' };
    }
    const evidence = normalizeLifecycleEvidence(lc?.evidence);
    const perTask = doc.tasks.map((task) => ({ taskId: task.id, criteria: evaluateTaskCriteria(task, evidence) }));
    const allSatisfied = perTask.every((entry) => entry.criteria.every((c) => c.satisfied));
    let findings = normalizeFindings(lc?.findings, doc, link.attempt, doc.tasks);
    // Truthful progress: a pass verdict without matching reviewer evidence is
    // not a pass. Derive an explicit finding for every unmet criterion.
    for (const entry of perTask) {
      for (const result of entry.criteria) {
        if (result.satisfied) continue;
        if (findings.some((f) => f.criterionId === result.criterionId)) continue;
        const task = doc.tasks.find((t) => t.id === entry.taskId);
        const criterion = task?.acceptanceCriteria.find((c) => c.id === result.criterionId);
        findings.push({
          id: `fd_${randomUUID().slice(0, 8)}`, criterionId: result.criterionId, taskId: entry.taskId,
          statement: `Acceptance criterion not verified by reviewer evidence (${result.reason}): ${criterion?.statement ?? result.criterionId}`.slice(0, 1500),
          severity: 'high', status: 'open', attempt: link.attempt, at: nowIso(), stale: false, code: 'acceptance-evidence-not-verified',
        });
      }
    }
    let verdict = lc?.verdict === 'pass' ? 'pass' : 'defect';
    if (verdict === 'pass' && (findings.length > 0 || !allSatisfied)) verdict = 'defect';
    const evidenceDigest = evidenceDigestOf(evidence);
    target.outcome = { ...baseOutcome, verdict, evidenceDigest, findingsCount: findings.length, criteriaSatisfied: allSatisfied };
    target.status = 'recorded';
    target.lastResult = {
      attempt: link.attempt, verdict, at: nowIso(), evidenceDigest, findingsCount: findings.length,
      criteria: perTask, criteriaSatisfied: allSatisfied,
      evidencePresent: (evidence.tests.length + evidence.artifacts.length) > 0,
    };
    for (const entry of perTask) {
      const task = doc.tasks.find((t) => t.id === entry.taskId);
      if (task) addEvidenceEntries(doc, task, 'review', link.attempt, evidence, entry.criteria, 'review');
    }
    addReceipt(doc, { ...receipt, accepted: true, verdict, evidenceDigest, criteriaSatisfied: allSatisfied, findingsCount: findings.length, reviewerRole: doc.review.role, reviewerIdentity: doc.review.identity });

    if (verdict === 'pass') {
      try { assertScopeValid(doc); }
      catch (error) {
        doc.status = 'blocked';
        doc.blockReason = { code: error?.code ?? 'lifecycle/scope-invalid', message: error?.message ?? 'owner scope is no longer valid', at: nowIso(), remedy: 'restore the owner account/workspace or edit the plan' };
        appendEvent(doc, 'review_pass_blocked_by_policy', { code: doc.blockReason.code, attempt: link.attempt });
        appendEvent(doc, 'run_blocked', { code: doc.blockReason.code });
        bump(doc); saveRun(doc);
        return { linked: true, accepted: true, runStatus: 'blocked', code: doc.blockReason.code };
      }
      target.needsRereview = false;
      for (const finding of doc.findings) {
        if (!finding.stale && finding.status === 'open') {
          finding.status = 'resolved'; finding.resolvedByReviewAttempt = link.attempt; finding.resolvedAt = nowIso();
        }
      }
      doc.status = 'ready_for_integration';
      doc.prDraft = {
        status: 'draft_metadata_only', title: `[draft] ${doc.title}`,
        branch: doc.execution?.branch ?? `lifecycle/${doc.runId}`,
        baseBranch: doc.execution?.baseBranch ?? null,
        integration: 'not_performed', mergeRequested: false,
        createdAt: nowIso(), correlationId: doc.correlationId, runId: doc.runId,
        planRevision: doc.planRevision, evidenceDigest,
      };
      appendEvent(doc, 'review_passed', {
        attempt: link.attempt, promptId: runRow.id, reviewerRole: doc.review.role, reviewerIdentity: doc.review.identity,
        evidenceDigest, criteriaSatisfied: true, criteriaCount: perTask.reduce((n, e) => n + e.criteria.length, 0),
      });
      appendEvent(doc, 'ready_for_integration', {
        attempt: link.attempt, planRevision: doc.planRevision, evidenceDigest,
        prDraftStatus: 'draft_metadata_only', integrationPerformed: false,
      });
      bump(doc); saveRun(doc);
      return { linked: true, accepted: true, runStatus: 'ready_for_integration' };
    }

    // Defect: retain findings, invalidate the failing tasks' old evidence for
    // the next attempt and bound the correction loop.
    const newFindingIds = [];
    for (const finding of findings) {
      doc.findings.push(finding);
      newFindingIds.push(finding.id);
    }
    const failingTaskIds = new Set(findings.map((f) => f.taskId).filter(Boolean));
    for (const entry of perTask) {
      if (entry.criteria.some((c) => !c.satisfied)) failingTaskIds.add(entry.taskId);
    }
    if (failingTaskIds.size === 0) for (const t of doc.tasks) failingTaskIds.add(t.id);
    for (const task of doc.tasks) {
      if (failingTaskIds.has(task.id)) {
        task.status = 'correction_pending';
        appendEvent(doc, 'task_marked_for_correction', { taskId: task.id, attempt: link.attempt });
      }
    }
    const canCorrect = (Number(doc.correctionsUsed) || 0) < doc.maxCorrections;
    if (canCorrect) {
      doc.status = 'correction';
      appendEvent(doc, 'review_defect', {
        attempt: link.attempt, promptId: runRow.id, findings: findings.length, findingIds: newFindingIds,
        failingTaskIds: [...failingTaskIds], evidenceDigest, criteriaSatisfied: allSatisfied,
        next: 'correction', correctionsUsed: doc.correctionsUsed, maxCorrections: doc.maxCorrections,
      });
    } else {
      doc.status = 'blocked';
      doc.blockReason = {
        code: 'lifecycle/corrections-exhausted',
        message: `independent review still reports ${findings.length} defect(s) after ${doc.correctionsUsed}/${doc.maxCorrections} correction attempt(s)`,
        at: nowIso(), findingIds: newFindingIds, remedy: 'owner edits the plan (invalidating stale evidence) or starts a new run',
      };
      appendEvent(doc, 'review_defect', {
        attempt: link.attempt, promptId: runRow.id, findings: findings.length, findingIds: newFindingIds,
        failingTaskIds: [...failingTaskIds], evidenceDigest, criteriaSatisfied: allSatisfied,
        next: 'blocked', correctionsUsed: doc.correctionsUsed, maxCorrections: doc.maxCorrections,
      });
      appendEvent(doc, 'run_blocked', { code: doc.blockReason.code, remedy: doc.blockReason.remedy });
    }
    bump(doc); saveRun(doc);
    return { linked: true, accepted: true, runStatus: doc.status, verdict: 'defect', findings: findings.length };
  };


  // ---- P0-05 integration boundary -----------------------------------------
  // These methods only record what the server-side integration adapter (which
  // owns git, the disposable workspace and the pure queue state) observed.
  // `recordIntegrationDelivered` is the ONLY path to the terminal `delivered`
  // status and the caller supplies the target-ref SHA it actually verified.
  const isFullCommitSha = (value) => typeof value === 'string' && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value);
  const assertReadyForIntegration = (doc, action) => {
    if (doc.status === 'delivered') fail('lifecycle/already-delivered', `the run is already delivered; ${action} is not allowed`, 409, { integratedSha: doc.delivery?.integratedSha ?? null });
    if (doc.stop || doc.status === 'stopping' || doc.status === 'cancelled') fail('lifecycle/stopped', 'a stopped run cannot be integrated', 409, { status: doc.status });
    if (doc.status !== 'ready_for_integration') fail('lifecycle/not-ready-for-integration', `the run must be ready_for_integration (current: ${doc.status})`, 409, { status: doc.status });
    if (!isRecord(doc.authorization) || doc.authorization.revokedAt) fail('lifecycle/authorization-revoked', 'the integration requires the live owner authorization grant', 409);
    if (doc.authorization.planRevision !== doc.planRevision || doc.authorization.planDigest !== doc.planDigest || doc.authorization.goalDigest !== doc.goalDigest) {
      fail('lifecycle/stale-authorization', 'the authorization no longer matches the current plan/goal digest', 409);
    }
  };

  // ---- IMM-02 delivery evidence-gate precondition -------------------------
  const readIntegrationStateSnapshot = () => {
    try {
      const row = selectSetting.get(LIFECYCLE_EVIDENCE_INTEGRATION_SETTINGS_KEY);
      if (!row) return null;
      const parsed = JSON.parse(row.value_json);
      return isRecord(parsed) ? parsed : null;
    } catch { return null; }
  };

  /**
   * Build the document that WOULD be persisted if this delivery were accepted,
   * without touching the live doc or the database. The existing
   * lifecycleEvidenceAdapter delivery proof is evaluated against this
   * prospective record (status delivered, delivery block, integration phase,
   * integration_delivered event) so a gate pass is only possible for the
   * exact delivered candidate.
   */
  const buildProspectiveDeliveredDoc = (doc, delivery, at) => {
    const checks = Array.isArray(delivery.checks)
      ? delivery.checks.slice(0, 200).map((c) => ({ name: String(c?.name ?? '').slice(0, 200), passed: c?.passed === true }))
      : [];
    const next = clone(doc);
    next.status = 'delivered';
    next.delivery = {
      status: 'delivered', integratedSha: delivery.integratedSha, verifiedRefSha: delivery.integratedSha,
      targetRef: `refs/heads/${delivery.targetBranch}`, repository: delivery.repository,
      targetBranch: delivery.targetBranch, candidateId: next.integration.candidateId,
      checks, verifiedAt: at, deliveredAt: at, correlationId: next.correlationId,
    };
    next.integration = {
      ...next.integration, phase: 'delivered', integratedSha: delivery.integratedSha,
      integratedAt: at, deliveredAt: at,
      lastOutcome: {
        type: 'integration_delivered', status: 'integrated', at, integratedSha: delivery.integratedSha,
        baseSha: delivery.baseSha ?? next.integration.baseSha, candidateId: next.integration.candidateId, checks,
      },
    };
    if (isRecord(next.prDraft)) {
      next.prDraft = {
        ...next.prDraft, status: 'local_ref_updated', integration: 'local_branch_ref_updated',
        mergeRequested: true, deliveredSha: delivery.integratedSha, deliveredAt: at,
      };
    }
    next.lastSeq = Number(next.lastSeq) || 0;
    next.lastSeq += 1;
    next.events.push({
      seq: next.lastSeq, at, type: 'integration_delivered', runId: next.runId, correlationId: next.correlationId,
      candidateId: next.integration.candidateId, integratedSha: delivery.integratedSha,
      baseSha: delivery.baseSha ?? null, targetRef: `refs/heads/${delivery.targetBranch}`,
      verifiedRefSha: delivery.integratedSha, repository: delivery.repository, targetBranch: delivery.targetBranch,
      checks: checks.map((c) => c.name),
    });
    return { next, checks };
  };

  /**
   * Evaluate the existing lifecycle evidenceGate adapter against the
   * prospective delivered document. Returns a small serializable summary; a
   * pass requires the adapter verdict "pass" (zero adapter blockers and pure
   * gate verdict pass). Any adapter error is fail-closed (allowed:false).
   */
  const evaluateDeliveryEvidenceGate = (doc, delivery, at, explicitOptions = undefined, integrationStateOverride = undefined) => {
    let gateOptions = {};
    let optionsSource = 'none';
    if (explicitOptions !== undefined && explicitOptions !== null) {
      if (!isRecord(explicitOptions)) {
        return { allowed: false, verdict: 'blocked', reason: 'lifecycle/evidence-gate-options-invalid', blockerCodes: ['invalid_options'], missingFacts: [], optionsSource: 'argument' };
      }
      gateOptions = explicitOptions;
      optionsSource = 'argument';
    } else {
      let stored;
      try { stored = readLifecycleEvidenceGateOptions(db, doc.runId); }
      catch (error) {
        return { allowed: false, verdict: 'blocked', reason: 'lifecycle/evidence-gate-options-unavailable', blockerCodes: ['options_unavailable'], missingFacts: [], optionsSource: 'persisted', detail: String(error?.code ?? 'read_failed') };
      }
      if (stored.corrupt) {
        return { allowed: false, verdict: 'blocked', reason: 'lifecycle/evidence-gate-options-invalid', blockerCodes: ['options_corrupt'], missingFacts: [], optionsSource: 'persisted', detail: stored.reason ?? null };
      }
      if (stored.found) { gateOptions = stored.options; optionsSource = 'persisted'; }
    }
    for (const forbidden of ['now', 'clock', 'integrationState']) {
      if (Object.prototype.hasOwnProperty.call(gateOptions, forbidden)) {
        return { allowed: false, verdict: 'blocked', reason: 'lifecycle/evidence-gate-options-invalid', blockerCodes: ['forbidden_option'], missingFacts: [], optionsSource };
      }
    }
    const { next } = buildProspectiveDeliveredDoc(doc, delivery, at);
    let bundle;
    try {
      bundle = evaluateLifecycleEvidenceGate(next, {
        ...gateOptions,
        integrationState: integrationStateOverride !== undefined ? integrationStateOverride : readIntegrationStateSnapshot(),
        now: at,
      });
    } catch (error) {
      const detail = typeof error?.code === 'string' ? error.code : 'evaluation_failed';
      return { allowed: false, verdict: 'blocked', reason: 'lifecycle/evidence-gate-invalid', blockerCodes: ['evidence_gate_error'], missingFacts: [], optionsSource, detail: detail.slice(0, 120) };
    }
    const blockers = Array.isArray(bundle.blockers) ? bundle.blockers : [];
    const blockerCodes = [...new Set(blockers.map((blocker) => blocker?.code).filter((code) => typeof code === 'string'))].sort().slice(0, 50);
    const missingFacts = Array.isArray(bundle.missingFacts) ? bundle.missingFacts.slice(0, 50) : [];
    const allowed = bundle.verdict === 'pass';
    return {
      allowed,
      verdict: allowed ? 'pass' : 'blocked',
      gateVerdict: bundle.gateVerdict ?? null,
      gateId: bundle.gateId ?? null,
      evaluatedAt: bundle.evaluatedAt ?? at,
      planDigest: bundle.plan?.planDigest ?? null,
      reportDigest: bundle.report?.reportDigest ?? null,
      candidateId: bundle.candidate?.id ?? doc.integration?.candidateId ?? null,
      candidateDigest: bundle.report?.candidate?.sourceDigest ?? bundle.currentBinding?.sourceDigest ?? null,
      blockerCount: blockers.length,
      blockerCodes,
      missingFacts,
      optionsSource,
      reason: allowed ? null : (blockerCodes[0] ?? missingFacts[0] ?? 'gate_blocked'),
    };
  };

  /**
   * Route-independent read-only precondition: evaluate whether a proposed
   * delivery of this run would pass the evidence gate, WITHOUT mutating the
   * run. `lifecycleIntegration.integrate` should call this BEFORE updating the
   * target ref so a blocked gate cannot leave the branch advanced while the
   * run stays undelivered.
   */
  const checkDeliveryEvidenceGate = (runId, { delivery, evidenceGate, integrationState, prospective } = {}) => {
    if (!isRecord(delivery)) fail('lifecycle/invalid-delivery', 'a delivery object is required', 400);
    if (!isFullCommitSha(delivery.integratedSha)) fail('lifecycle/invalid-delivery', 'delivery.integratedSha must be a full commit id', 400);
    if (!nonEmptyString(delivery.repository) || !nonEmptyString(delivery.targetBranch)) fail('lifecycle/invalid-delivery', 'delivery needs repository and targetBranch', 400);
    let doc = loadRun(runId);
    if (doc.status !== 'ready_for_integration') fail('lifecycle/not-ready-for-integration', `the run must be ready_for_integration (current: ${doc.status})`, 409, { status: doc.status });
    if (!isRecord(doc.integration) || !nonEmptyString(doc.integration.candidateId)) fail('lifecycle/not-enqueued', 'the run has no enqueued integration candidate', 409);
    // W813 — server-internal prospective composition override. A merge train
    // composes a new commit from queued sources, so the persisted run still has
    // the pre-compose candidateSha/baseSha when this READ-ONLY precondition is
    // evaluated before the ref moves. Only the exact prospective fields may be
    // overridden (never the run status, plan/evidence, receipts or delivery).
    if (prospective !== undefined && prospective !== null) {
      if (!isRecord(prospective)) fail('lifecycle/invalid-delivery', 'prospective must be an object', 400);
      for (const key of Object.keys(prospective)) {
        if (!['candidateSha', 'baseSha', 'checks'].includes(key)) {
          fail('lifecycle/invalid-delivery', `prospective contains an unsupported field: ${key}`, 400);
        }
      }
      const next = clone(doc);
      if (prospective.candidateSha !== undefined) {
        if (!isFullCommitSha(prospective.candidateSha)) fail('lifecycle/invalid-delivery', 'prospective.candidateSha must be a full commit id', 400);
        next.integration.candidateSha = prospective.candidateSha;
      }
      if (prospective.baseSha !== undefined) {
        if (!isFullCommitSha(prospective.baseSha)) fail('lifecycle/invalid-delivery', 'prospective.baseSha must be a full commit id', 400);
        next.integration.baseSha = prospective.baseSha;
      }
      if (prospective.checks !== undefined) {
        if (!Array.isArray(prospective.checks) || prospective.checks.some((name) => !nonEmptyString(name))) {
          fail('lifecycle/invalid-delivery', 'prospective.checks must be an array of check names', 400);
        }
        next.integration.checks = [...prospective.checks];
      }
      doc = next;
    }
    const summary = evaluateDeliveryEvidenceGate(doc, delivery, nowIso(), evidenceGate, integrationState);
    return { schema: V7_LIFECYCLE_EVIDENCE_GATE_SCHEMA, runId, ...summary };
  };

  const recordIntegrationEnqueued = (runId, { actor, binding } = {}) => {
    assertOwnerActor(actor);
    if (!isRecord(binding)) fail('lifecycle/invalid-integration-binding', 'an integration binding object is required', 400);
    if (!nonEmptyString(binding.candidateId) || !nonEmptyString(binding.repository) || !nonEmptyString(binding.targetBranch)) {
      fail('lifecycle/invalid-integration-binding', 'the binding needs candidateId, repository and targetBranch', 400);
    }
    if (!isFullCommitSha(binding.candidateSha) || !isFullCommitSha(binding.baseSha)) {
      fail('lifecycle/invalid-integration-binding', 'the binding needs full candidateSha and baseSha commit ids', 400);
    }
    if (!Array.isArray(binding.changedFiles) || binding.changedFiles.length === 0) {
      fail('lifecycle/invalid-integration-binding', 'the binding needs a non-empty changedFiles list', 400);
    }
    const doc = loadRun(runId);
    if (doc.integration && doc.integration.candidateId === binding.candidateId) return publicView(doc, { idempotent: true });
    if (doc.integration) fail('lifecycle/integration-active', 'this run already has a different integration candidate bound', 409, { candidateId: doc.integration.candidateId ?? null });
    assertReadyForIntegration(doc, 'enqueue');
    assertScopeValid(doc);
    const at = nowIso();
    doc.integration = {
      ...clone(binding), schema: 'shall.v7Lifecycle.integration.binding.v1', runId, correlationId: doc.correlationId,
      phase: 'queued', enqueuedAt: at, lastOutcome: null,
    };
    appendEvent(doc, 'integration_enqueued', {
      candidateId: binding.candidateId, candidateSha: binding.candidateSha, baseSha: binding.baseSha,
      repository: binding.repository, targetBranch: binding.targetBranch,
      writerId: binding.writerId ?? null, ownershipToken: binding.ownershipToken ?? null,
      changedFiles: binding.changedFiles.length,
      checks: Array.isArray(binding.checks) ? binding.checks.map((c) => c.name) : [],
    });
    bump(doc); saveRun(doc);
    return publicView(doc);
  };

  const recordIntegrationAttempt = (runId, { actor, type, data } = {}) => {
    assertOwnerActor(actor);
    if (!['integration_integrating', 'integration_blocked', 'integration_requeued', 'integration_rejected'].includes(type)) {
      fail('lifecycle/invalid-integration-event', 'unsupported integration attempt event', 400);
    }
    const doc = loadRun(runId);
    if (doc.status === 'delivered') return publicView(doc, { idempotent: true });
    assertReadyForIntegration(doc, type);
    if (!isRecord(doc.integration) || !nonEmptyString(doc.integration.candidateId)) {
      fail('lifecycle/not-enqueued', 'the run has no enqueued integration candidate', 409);
    }
    const payload = isRecord(data) ? clone(data) : {};
    for (const key of ['candidateSha', 'baseSha', 'integratedSha']) {
      if (payload[key] !== undefined && payload[key] !== null && !isFullCommitSha(payload[key])) {
        fail('lifecycle/invalid-integration-event', `${key} must be a full commit id`, 400);
      }
    }
    const at = nowIso();
    if (isFullCommitSha(payload.candidateSha)) doc.integration.candidateSha = payload.candidateSha;
    if (isFullCommitSha(payload.baseSha)) doc.integration.baseSha = payload.baseSha;
    if (typeof payload.attempt === 'number') doc.integration.attempt = payload.attempt;
    // W813 — a governed merge-train delivery declares the exact check set the
    // integrated queue candidate attested (train checks + measured criterion
    // checks). Only names are taken here; delivery checks carry passed bits and
    // are compared to the persisted queue candidate by the evidence adapter.
    if (Array.isArray(payload.checks) && payload.checks.every((name) => typeof name === 'string' && name)) {
      doc.integration.checks = [...new Set(payload.checks)].slice(0, 200);
    }
    doc.integration.lastOutcome = { type, at, ...payload };
    appendEvent(doc, type, payload);
    bump(doc); saveRun(doc);
    return publicView(doc);
  };

  const recordIntegrationDelivered = (runId, { actor, delivery, evidenceGate } = {}) => {
    assertOwnerActor(actor);
    if (!isRecord(delivery)) fail('lifecycle/invalid-delivery', 'a delivery object is required', 400);
    if (!isFullCommitSha(delivery.integratedSha)) fail('lifecycle/invalid-delivery', 'delivery.integratedSha must be a full commit id', 400);
    if (!nonEmptyString(delivery.repository) || !nonEmptyString(delivery.targetBranch)) fail('lifecycle/invalid-delivery', 'delivery needs repository and targetBranch', 400);
    if (delivery.verifiedRefSha !== delivery.integratedSha) {
      fail('lifecycle/ref-not-verified', 'the actual target ref must equal the integrated commit before delivery is recorded', 409, {
        integratedSha: delivery.integratedSha, verifiedRefSha: delivery.verifiedRefSha ?? null,
      });
    }
    const doc = loadRun(runId);
    if (doc.status === 'delivered') {
      if (doc.delivery?.integratedSha !== delivery.integratedSha) {
        fail('lifecycle/delivery-conflict', 'this run was already delivered at a different integrated commit', 409, { existingDeliverySha: doc.delivery?.integratedSha ?? null });
      }
      return publicView(doc, { idempotent: true });
    }
    assertReadyForIntegration(doc, 'delivery');
    if (!isRecord(doc.integration) || !nonEmptyString(doc.integration.candidateId)) fail('lifecycle/not-enqueued', 'the run has no enqueued integration candidate', 409);
    assertScopeValid(doc);
    const at = nowIso();
    // IMM-02: governed delivery requires the existing lifecycle evidenceGate
    // adapter to return verdict "pass" for the prospective delivered document
    // (exact integrated candidate, recorded evidence/reviews, fresh binding,
    // negative controls, independent reviewer). A blocked/missing/expired gate
    // throws BEFORE any mutation: the run stays ready_for_integration.
    let gateSummary = null;
    if (resolvedEvidenceGatePolicy === 'governed') {
      const gate = evaluateDeliveryEvidenceGate(doc, delivery, at, evidenceGate);
      if (!gate.allowed) {
        fail('lifecycle/evidence-gate-blocked', `delivery refused: independent evidence gate is blocked (${gate.reason ?? 'no passing verdict'})`, 409, gate);
      }
      gateSummary = {
        schema: V7_LIFECYCLE_EVIDENCE_GATE_SCHEMA,
        verdict: 'pass',
        gateId: gate.gateId,
        evaluatedAt: new Date(gate.evaluatedAt).toISOString(),
        planDigest: gate.planDigest,
        reportDigest: gate.reportDigest,
        candidateId: gate.candidateId,
        candidateDigest: gate.candidateDigest,
        optionsSource: gate.optionsSource,
        planRevision: doc.planRevision,
      };
    }
    const checks = Array.isArray(delivery.checks)
      ? delivery.checks.slice(0, 200).map((c) => ({ name: String(c?.name ?? '').slice(0, 200), passed: c?.passed === true }))
      : [];
    doc.status = 'delivered';
    if (gateSummary) doc.evidenceGate = gateSummary;
    doc.delivery = {
      status: 'delivered', integratedSha: delivery.integratedSha, verifiedRefSha: delivery.integratedSha,
      targetRef: `refs/heads/${delivery.targetBranch}`, repository: delivery.repository,
      targetBranch: delivery.targetBranch, candidateId: doc.integration.candidateId,
      checks, verifiedAt: at, deliveredAt: at, correlationId: doc.correlationId,
    };
    doc.integration = {
      ...doc.integration, phase: 'delivered', integratedSha: delivery.integratedSha,
      integratedAt: at, deliveredAt: at,
      lastOutcome: { type: 'integration_delivered', status: 'integrated', at, integratedSha: delivery.integratedSha,
        baseSha: delivery.baseSha ?? doc.integration.baseSha, candidateId: doc.integration.candidateId, checks },
    };
    if (isRecord(doc.prDraft)) {
      doc.prDraft = {
        ...doc.prDraft, status: 'local_ref_updated', integration: 'local_branch_ref_updated',
        mergeRequested: true, deliveredSha: delivery.integratedSha, deliveredAt: at,
      };
    }
    appendEvent(doc, 'integration_delivered', {
      candidateId: doc.integration.candidateId, integratedSha: delivery.integratedSha,
      baseSha: delivery.baseSha ?? null, targetRef: `refs/heads/${delivery.targetBranch}`,
      verifiedRefSha: delivery.integratedSha, repository: delivery.repository, targetBranch: delivery.targetBranch,
      checks: checks.map((c) => c.name),
      ...(gateSummary ? { evidenceGate: { verdict: gateSummary.verdict, reportDigest: gateSummary.reportDigest } } : {}),
    });
    bump(doc); saveRun(doc);
    return publicView(doc);
  };

  return {
    schema: V7_LIFECYCLE_SCHEMA,
    leaseMs: effectiveLeaseMs,
    createRun, getRun, listRuns, lifecycleStatus, editPlan, authorizeRun, advance, stop, revoke, resume,
    admitPromptClaim, recordPromptOutcome,
    recordIntegrationEnqueued, recordIntegrationAttempt, recordIntegrationDelivered,
    checkDeliveryEvidenceGate,
    evidenceGatePolicy: resolvedEvidenceGatePolicy,
    // test/ops read-only helpers (no side effects)
    _loadRawRun: loadRun,
  };
}
