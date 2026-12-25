// V6.5 §4 — first-class prompt Goals.
//
// A Goal is the durable, first-class statement of intent behind prompts: a stable id,
// an owner + workspace (optional project / mission link), title, objective, measurable
// acceptance criteria, scope, exclusions, priority, deadline, budget, model policy,
// approval policy, dependencies, checkpoints, immutable revision history, evidence,
// weighted verified progress and append-only audit.
//
// This module is storage + policy only. It does not start a scheduler, run an agent or
// call a model; callers integrate by checking `checkDispatch` / calling `claimDispatch`
// before scheduling work, and by passing an optional `credentialCheck` so resume can
// revalidate credentials the store does not own.
//
// Lifecycle: Draft → Active ⇄ Pausing/Paused/Waiting/Blocked/Needs action/Verifying →
// Completed | Cancelled | Archived | Deleted. Paused / cancelled / archived / deleted
// are never "done": `isGoalDone(state)` is true only for `completed`.
import { createHash, randomBytes } from 'node:crypto';
import {
  GOAL_EVIDENCE_GATE_CODES,
  evaluateGoalEvidenceGateForCompletion,
  normalizeGoalEvidenceIdentity,
  readGoalEvidenceGateBundle,
  resolveGoalEvidenceGatePolicy,
} from './goalEvidenceGate.js';

export const GOAL_STATES = Object.freeze([
  'draft', 'active', 'pausing', 'paused', 'waiting', 'blocked', 'needs_action', 'verifying',
  'completed', 'cancelled', 'archived', 'deleted',
]);
export const GOAL_STATE_LABELS = Object.freeze({
  draft: 'Draft', active: 'Active', pausing: 'Pausing', paused: 'Paused', waiting: 'Waiting',
  blocked: 'Blocked', needs_action: 'Needs action', verifying: 'Verifying', completed: 'Completed',
  cancelled: 'Cancelled', archived: 'Archived', deleted: 'Deleted',
});
// "Ongoing" = consuming a workspace goal slot and able to make progress. Paused and
// pausing goals are frozen and do not hold a slot.
export const GOAL_ONGOING_STATES = Object.freeze(['active', 'pausing', 'waiting', 'blocked', 'needs_action', 'verifying']);
export const GOAL_TERMINAL_STATES = Object.freeze(['completed', 'cancelled', 'archived', 'deleted']);
export const GOAL_PRIORITIES = Object.freeze(['low', 'normal', 'high', 'critical']);
export const GOAL_APPROVAL_SCOPES = Object.freeze(['dispatch', 'resume', 'complete']);
export const GOAL_EVIDENCE_KINDS = Object.freeze(['link', 'file', 'commit', 'test', 'output', 'manual', 'artifact']);
export const GOAL_DISPATCH_KINDS = Object.freeze(['dispatch', 'scheduled', 'retry']);

export const GOAL_DEFAULT_MAX_ROUNDS = 25;
export const GOAL_MAX_ROUNDS = 500;
export const GOAL_MAX_ROUNDS_LIMIT = GOAL_MAX_ROUNDS;
export const GOAL_DEFAULT_MAX_ONGOING = 5;
export const GOAL_MAX_ONGOING_LIMIT = 100;
export const GOAL_MAX_CRITERIA = 100;
export const GOAL_MAX_CHECKPOINTS = 100;
export const GOAL_MAX_EVIDENCE_TEXT = 4000;
export const GOAL_AUDIT_PREFIX = 'goal.';
export const GOAL_DEFAULT_MODEL_POLICY = Object.freeze({
  allowed: Object.freeze([]), denied: Object.freeze([]), requireLocal: false, maxCostUsdPerRun: 0,
});
export const GOAL_DEFAULT_APPROVAL_POLICY = Object.freeze({
  mode: 'auto', approvers: Object.freeze([]), requiredFor: Object.freeze([]),
});

export const GOAL_TABLES = Object.freeze([
  'goals', 'goal_revisions', 'goal_dependencies', 'goal_evidence', 'goal_verifications',
  'goal_checkpoint_events', 'goal_approvals', 'goal_accepted_results', 'goal_usage',
  'goal_events', 'goal_attachments',
]);

const CONTENT_KEYS = Object.freeze([
  'title', 'objective', 'acceptanceCriteria', 'scope', 'exclusions', 'priority', 'deadlineAt',
  'budget', 'modelPolicy', 'approvalPolicy', 'dependencies', 'checkpoints',
  'requiredCredentials', 'projectId', 'missionId', 'maxRounds',
]);
const CHANGE_KEYS = new Set(CONTENT_KEYS);
const CRITERION_KEYS = new Set(['id', 'text', 'weight', 'verification']);
const CHECKPOINT_KEYS = new Set(['id', 'title', 'required']);
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
const TERMINAL = new Set(GOAL_TERMINAL_STATES);
const WORK_TRANSITIONS = {
  waiting: ['active', 'blocked', 'needs_action', 'verifying'],
  blocked: ['active', 'waiting', 'needs_action', 'verifying'],
  needs_action: ['active', 'waiting', 'blocked', 'verifying'],
  verifying: ['active', 'waiting', 'needs_action'],
};
const REVISE_BLOCKED_STATES = new Set(['completed', 'cancelled', 'archived', 'deleted']);

export class GoalError extends Error {
  constructor(code, message, status = 400, details = {}) {
    super(message);
    this.name = 'GoalError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

const fail = (code, message, status = 400, details = {}) => { throw new GoalError(code, message, status, details); };
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const round2 = (value) => Math.round(value * 100) / 100;

/** Deterministic JSON: object keys sorted, arrays in order. Used for content hashes. */
export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') {
    if (value === undefined) throw new Error('canonicalJson cannot encode undefined');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
}

const sha256 = (text) => createHash('sha256').update(text).digest('hex');

/** Hash of the canonical goal content snapshot. */
export function goalContentHash(content) { return sha256(canonicalJson(content)); }

/** Hash of one criterion definition; evidence/verification are bound to this hash. */
export function criterionHash(criterion) {
  return sha256(canonicalJson({ id: criterion.id, text: criterion.text, weight: criterion.weight, verification: criterion.verification ?? null }));
}

/** Hash of one checkpoint definition; a met event is bound to this hash. */
export function checkpointHash(checkpoint) {
  return sha256(canonicalJson({ id: checkpoint.id, title: checkpoint.title, required: Boolean(checkpoint.required) }));
}

/** Only a completed goal is done. Paused, cancelled, archived and deleted are not done. */
export function isGoalDone(state) { return state === 'completed'; }

// ---------------------------------------------------------------------------
// input normalization
// ---------------------------------------------------------------------------

const textField = (value, field, { required = false, max = 4000 } = {}) => {
  if (value === undefined || value === null) {
    if (required) fail('goals/invalid-input', `${field} is required`, 400, { field });
    return null;
  }
  if (typeof value !== 'string') fail('goals/invalid-input', `${field} must be text`, 400, { field });
  const trimmed = value.trim();
  if (required && trimmed.length === 0) fail('goals/invalid-input', `${field} must not be empty`, 400, { field });
  if (trimmed.length > max) fail('goals/invalid-input', `${field} must be at most ${max} characters`, 400, { field });
  return trimmed;
};

const idField = (value, field, { required = false, max = 120 } = {}) => {
  const id = textField(value, field, { required, max });
  if (id != null && id.length === 0) fail('goals/invalid-input', `${field} must not be empty`, 400, { field });
  return id;
};

const stringListField = (value, field, { maxItems = 100, maxLength = 1000 } = {}) => {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) fail('goals/invalid-input', `${field} must be an array of strings`, 400, { field });
  if (value.length > maxItems) fail('goals/invalid-input', `${field} must have at most ${maxItems} entries`, 400, { field });
  const out = [];
  for (const item of value) {
    if (typeof item !== 'string' || item.trim().length === 0 || item.length > maxLength) {
      fail('goals/invalid-input', `${field} entries must be non-empty text of at most ${maxLength} characters`, 400, { field });
    }
    out.push(item.trim());
  }
  return [...new Set(out)];
};

const normalizePriority = (value) => {
  if (value === undefined || value === null) return 'normal';
  if (!GOAL_PRIORITIES.includes(value)) fail('goals/invalid-input', `priority must be one of ${GOAL_PRIORITIES.join(', ')}`, 400, { field: 'priority' });
  return value;
};

const normalizeDeadlineAt = (value) => {
  if (value === undefined || value === null) return null;
  const ms = value instanceof Date ? value.getTime() : (typeof value === 'string' ? Date.parse(value) : NaN);
  if (!Number.isFinite(ms)) fail('goals/invalid-input', 'deadlineAt must be a valid ISO-8601 date-time or null', 400, { field: 'deadlineAt' });
  return new Date(ms).toISOString();
};

const normalizeBudget = (value) => {
  if (value === undefined || value === null) return { limitUsd: 0, currency: 'USD' };
  if (!isRecord(value)) fail('goals/invalid-input', 'budget must be an object', 400, { field: 'budget' });
  for (const key of Object.keys(value)) {
    if (key !== 'limitUsd' && key !== 'currency') fail('goals/invalid-input', `unknown budget field "${key}"`, 400, { field: 'budget' });
  }
  const limitUsd = value.limitUsd ?? 0;
  if (typeof limitUsd !== 'number' || !Number.isFinite(limitUsd) || limitUsd < 0 || limitUsd > 1e12) {
    fail('goals/invalid-input', 'budget.limitUsd must be a finite non-negative number', 400, { field: 'budget' });
  }
  const currency = value.currency ?? 'USD';
  if (currency !== 'USD') fail('goals/invalid-input', 'budget.currency must be USD', 400, { field: 'budget' });
  return { limitUsd: Math.round(limitUsd * 1e6) / 1e6, currency: 'USD' };
};

const normalizeModelPolicy = (value) => {
  if (value === undefined || value === null) return { allowed: [], denied: [], requireLocal: false, maxCostUsdPerRun: 0 };
  if (!isRecord(value)) fail('goals/invalid-input', 'modelPolicy must be an object', 400, { field: 'modelPolicy' });
  for (const key of Object.keys(value)) {
    if (!['allowed', 'denied', 'requireLocal', 'maxCostUsdPerRun'].includes(key)) {
      fail('goals/invalid-input', `unknown modelPolicy field "${key}"`, 400, { field: 'modelPolicy' });
    }
  }
  const allowed = stringListField(value.allowed, 'modelPolicy.allowed', { maxItems: 200, maxLength: 200 }).sort();
  const denied = stringListField(value.denied, 'modelPolicy.denied', { maxItems: 200, maxLength: 200 }).sort();
  const overlap = allowed.filter((model) => denied.includes(model));
  if (overlap.length) fail('goals/invalid-input', `modelPolicy lists a model as both allowed and denied: ${overlap[0]}`, 400, { field: 'modelPolicy' });
  const requireLocal = value.requireLocal ?? false;
  if (typeof requireLocal !== 'boolean') fail('goals/invalid-input', 'modelPolicy.requireLocal must be a boolean', 400, { field: 'modelPolicy' });
  const maxCostUsdPerRun = value.maxCostUsdPerRun ?? 0;
  if (typeof maxCostUsdPerRun !== 'number' || !Number.isFinite(maxCostUsdPerRun) || maxCostUsdPerRun < 0 || maxCostUsdPerRun > 1e12) {
    fail('goals/invalid-input', 'modelPolicy.maxCostUsdPerRun must be a finite non-negative number', 400, { field: 'modelPolicy' });
  }
  return { allowed, denied, requireLocal, maxCostUsdPerRun: Math.round(maxCostUsdPerRun * 1e6) / 1e6 };
};

const normalizeApprovalPolicy = (value) => {
  if (value === undefined || value === null) return { mode: 'auto', approvers: [], requiredFor: [] };
  if (!isRecord(value)) fail('goals/invalid-input', 'approvalPolicy must be an object', 400, { field: 'approvalPolicy' });
  for (const key of Object.keys(value)) {
    if (!['mode', 'approvers', 'requiredFor'].includes(key)) fail('goals/invalid-input', `unknown approvalPolicy field "${key}"`, 400, { field: 'approvalPolicy' });
  }
  const mode = value.mode ?? 'auto';
  if (!['auto', 'owner', 'designated'].includes(mode)) fail('goals/invalid-input', 'approvalPolicy.mode must be auto, owner or designated', 400, { field: 'approvalPolicy' });
  const approvers = stringListField(value.approvers, 'approvalPolicy.approvers', { maxItems: 100, maxLength: 200 }).sort();
  const requiredForRaw = stringListField(value.requiredFor, 'approvalPolicy.requiredFor', { maxItems: 3, maxLength: 20 });
  for (const scope of requiredForRaw) {
    if (!GOAL_APPROVAL_SCOPES.includes(scope)) fail('goals/invalid-input', `approvalPolicy.requiredFor entry must be one of ${GOAL_APPROVAL_SCOPES.join(', ')}`, 400, { field: 'approvalPolicy' });
  }
  const requiredFor = GOAL_APPROVAL_SCOPES.filter((scope) => requiredForRaw.includes(scope));
  if (mode === 'auto') {
    if (approvers.length || requiredFor.length) fail('goals/invalid-input', 'approvalPolicy mode auto cannot declare approvers or requiredFor scopes', 400, { field: 'approvalPolicy' });
  } else if (mode === 'owner') {
    if (approvers.length) fail('goals/invalid-input', 'approvalPolicy mode owner takes no explicit approvers', 400, { field: 'approvalPolicy' });
    if (!requiredFor.length) fail('goals/invalid-input', 'approvalPolicy mode owner must declare at least one requiredFor scope', 400, { field: 'approvalPolicy' });
  } else {
    if (!approvers.length) fail('goals/invalid-input', 'approvalPolicy mode designated requires at least one approver', 400, { field: 'approvalPolicy' });
    if (!requiredFor.length) fail('goals/invalid-input', 'approvalPolicy mode designated must declare at least one requiredFor scope', 400, { field: 'approvalPolicy' });
  }
  return { mode, approvers, requiredFor };
};

const newCriterionId = () => `crit_${randomBytes(4).toString('hex')}`;
const newCheckpointId = () => `cp_${randomBytes(4).toString('hex')}`;

const normalizeCriteria = (value) => {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) fail('goals/invalid-input', 'acceptanceCriteria must be an array', 400, { field: 'acceptanceCriteria' });
  if (value.length > GOAL_MAX_CRITERIA) fail('goals/invalid-input', `acceptanceCriteria must have at most ${GOAL_MAX_CRITERIA} entries`, 400, { field: 'acceptanceCriteria' });
  const seen = new Set();
  const out = [];
  for (const raw of value) {
    if (!isRecord(raw)) fail('goals/invalid-input', 'each acceptance criterion must be an object', 400, { field: 'acceptanceCriteria' });
    for (const key of Object.keys(raw)) {
      if (!CRITERION_KEYS.has(key)) fail('goals/invalid-input', `unknown acceptance criterion field "${key}"`, 400, { field: 'acceptanceCriteria' });
    }
    let id = raw.id;
    if (id === undefined || id === null) {
      do { id = newCriterionId(); } while (seen.has(id));
    } else if (typeof id !== 'string' || !ID_PATTERN.test(id)) {
      fail('goals/invalid-input', 'acceptance criterion id must match [A-Za-z0-9][A-Za-z0-9._:-]{0,63}', 400, { field: 'acceptanceCriteria' });
    }
    if (seen.has(id)) fail('goals/invalid-input', `duplicate acceptance criterion id "${id}"`, 400, { field: 'acceptanceCriteria' });
    seen.add(id);
    const text = textField(raw.text, 'acceptanceCriteria.text', { required: true, max: 2000 });
    const weight = raw.weight === undefined ? 1 : raw.weight;
    if (typeof weight !== 'number' || !Number.isFinite(weight) || weight <= 0 || weight > 1e6) {
      fail('goals/invalid-input', 'acceptance criterion weight must be a finite number greater than 0', 400, { field: 'acceptanceCriteria' });
    }
    const verification = textField(raw.verification, 'acceptanceCriteria.verification', { max: 2000 });
    out.push({ id, text, weight, verification });
  }
  return out;
};

const normalizeCheckpoints = (value) => {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) fail('goals/invalid-input', 'checkpoints must be an array', 400, { field: 'checkpoints' });
  if (value.length > GOAL_MAX_CHECKPOINTS) fail('goals/invalid-input', `checkpoints must have at most ${GOAL_MAX_CHECKPOINTS} entries`, 400, { field: 'checkpoints' });
  const seen = new Set();
  const out = [];
  for (const raw of value) {
    if (!isRecord(raw)) fail('goals/invalid-input', 'each checkpoint must be an object', 400, { field: 'checkpoints' });
    for (const key of Object.keys(raw)) {
      if (!CHECKPOINT_KEYS.has(key)) fail('goals/invalid-input', `unknown checkpoint field "${key}"`, 400, { field: 'checkpoints' });
    }
    let id = raw.id;
    if (id === undefined || id === null) {
      do { id = newCheckpointId(); } while (seen.has(id));
    } else if (typeof id !== 'string' || !ID_PATTERN.test(id)) {
      fail('goals/invalid-input', 'checkpoint id must match [A-Za-z0-9][A-Za-z0-9._:-]{0,63}', 400, { field: 'checkpoints' });
    }
    if (seen.has(id)) fail('goals/invalid-input', `duplicate checkpoint id "${id}"`, 400, { field: 'checkpoints' });
    seen.add(id);
    const title = textField(raw.title, 'checkpoints.title', { required: true, max: 300 });
    const required = raw.required ?? false;
    if (typeof required !== 'boolean') fail('goals/invalid-input', 'checkpoint required must be a boolean', 400, { field: 'checkpoints' });
    out.push({ id, title, required });
  }
  return out;
};

const normalizeDependencies = (value) => {
  const out = stringListField(value, 'dependencies', { maxItems: 100, maxLength: 120 });
  return out.sort();
};
const normalizeCredentials = (value) => stringListField(value, 'requiredCredentials', { maxItems: 50, maxLength: 200 }).sort();

const normalizeMaxRounds = (value) => {
  if (value === undefined || value === null) return GOAL_DEFAULT_MAX_ROUNDS;
  if (!Number.isInteger(value) || value < 1 || value > GOAL_MAX_ROUNDS) {
    fail('goals/invalid-input', `maxRounds must be an integer between 1 and ${GOAL_MAX_ROUNDS}`, 400, { field: 'maxRounds' });
  }
  return value;
};

/** Normalize a full create input into the canonical revision content. */
function normalizeNewContent(input) {
  if (!isRecord(input)) fail('goals/invalid-input', 'goal input must be an object');
  return {
    title: textField(input.title, 'title', { required: true, max: 300 }),
    objective: textField(input.objective, 'objective', { required: true, max: 20000 }),
    acceptanceCriteria: normalizeCriteria(input.acceptanceCriteria),
    scope: stringListField(input.scope, 'scope', { maxItems: 100, maxLength: 1000 }),
    exclusions: stringListField(input.exclusions, 'exclusions', { maxItems: 100, maxLength: 1000 }),
    priority: normalizePriority(input.priority),
    deadlineAt: normalizeDeadlineAt(input.deadlineAt),
    budget: normalizeBudget(input.budget),
    modelPolicy: normalizeModelPolicy(input.modelPolicy),
    approvalPolicy: normalizeApprovalPolicy(input.approvalPolicy),
    dependencies: normalizeDependencies(input.dependencies),
    checkpoints: normalizeCheckpoints(input.checkpoints),
    requiredCredentials: normalizeCredentials(input.requiredCredentials),
    projectId: idField(input.projectId, 'projectId', { max: 200 }),
    missionId: idField(input.missionId, 'missionId', { max: 200 }),
    maxRounds: normalizeMaxRounds(input.maxRounds),
  };
}

/** Apply a partial `changes` patch to the current revision content. */
function applyRevisionChanges(current, changes) {
  if (!isRecord(changes)) fail('goals/invalid-input', 'changes must be an object', 400, { field: 'changes' });
  for (const key of Object.keys(changes)) {
    if (!CHANGE_KEYS.has(key)) fail('goals/invalid-input', `unknown goal field "${key}"`, 400, { field: key });
  }
  const next = { ...current };
  if ('title' in changes) next.title = textField(changes.title, 'title', { required: true, max: 300 });
  if ('objective' in changes) next.objective = textField(changes.objective, 'objective', { required: true, max: 20000 });
  if ('acceptanceCriteria' in changes) next.acceptanceCriteria = normalizeCriteria(changes.acceptanceCriteria);
  if ('scope' in changes) next.scope = stringListField(changes.scope, 'scope', { maxItems: 100, maxLength: 1000 });
  if ('exclusions' in changes) next.exclusions = stringListField(changes.exclusions, 'exclusions', { maxItems: 100, maxLength: 1000 });
  if ('priority' in changes) next.priority = normalizePriority(changes.priority);
  if ('deadlineAt' in changes) next.deadlineAt = normalizeDeadlineAt(changes.deadlineAt);
  if ('budget' in changes) {
    if (!isRecord(changes.budget)) fail('goals/invalid-input', 'budget must be an object', 400, { field: 'budget' });
    for (const key of Object.keys(changes.budget)) {
      if (key !== 'limitUsd' && key !== 'currency') fail('goals/invalid-input', `unknown budget field "${key}"`, 400, { field: 'budget' });
    }
    next.budget = normalizeBudget({ ...current.budget, ...changes.budget });
  }
  if ('modelPolicy' in changes) next.modelPolicy = normalizeModelPolicy(changes.modelPolicy);
  if ('approvalPolicy' in changes) next.approvalPolicy = normalizeApprovalPolicy(changes.approvalPolicy);
  if ('dependencies' in changes) next.dependencies = normalizeDependencies(changes.dependencies);
  if ('checkpoints' in changes) next.checkpoints = normalizeCheckpoints(changes.checkpoints);
  if ('requiredCredentials' in changes) next.requiredCredentials = normalizeCredentials(changes.requiredCredentials);
  if ('projectId' in changes) next.projectId = idField(changes.projectId, 'projectId', { max: 200 });
  if ('missionId' in changes) next.missionId = idField(changes.missionId, 'missionId', { max: 200 });
  if ('maxRounds' in changes) next.maxRounds = normalizeMaxRounds(changes.maxRounds);
  return next;
}

// ---------------------------------------------------------------------------
// GoalService
// ---------------------------------------------------------------------------

export class GoalService {
  /**
   * @param {object} db openStore() SQLite handle with the 0063 migration applied.
   * @param {{now?: () => (Date|string), credentialCheck?: (ref: string, context: object) => boolean, maxOngoingGoals?: number,
   *   authorizeSharedActor?: (input: {userId:string, workspaceId:string, projectId:string|null, organizationId:string, tenantId:string}) => (boolean|{roles?:string[], admin?:boolean}|null)}} [options]
   *   credentialCheck is the integration point for credentials the store does not own;
   *   when a goal declares requiredCredentials and no checker is supplied, resume is blocked.
   *   authorizeSharedActor is an optional, default-off shared-account adapter: it is
   *   consulted ONLY when a normalized account has no active organization membership
   *   for the workspace's organization. Callers wire it to an explicit DB-derived
   *   share grant (e.g. the w58 principal authorization core). It never adds
   *   membership and a missing/false/throwing hook leaves the legacy denial in place.
   */
  constructor(db, options = {}) {
    if (!db || typeof db.prepare !== 'function' || typeof db.exec !== 'function') {
      fail('goals/invalid-store', 'GoalService requires a SQLite store handle', 500);
    }
    if (options.credentialCheck != null && typeof options.credentialCheck !== 'function') {
      fail('goals/invalid-option', 'credentialCheck must be a function', 500);
    }
    if (options.authorizeSharedActor != null && typeof options.authorizeSharedActor !== 'function') {
      fail('goals/invalid-option', 'authorizeSharedActor must be a function', 500);
    }
    // IMM-02: governed (the default) enforces the independent evidence gate on
    // completion and rejects same-actor criterion verification. 'compat' is an
    // explicit legacy mode (constructor option or SHALL_GOAL_EVIDENCE_GATE_MODE)
    // and is never selected implicitly. See goalEvidenceGate.js header.
    let evidenceGatePolicy;
    try {
      evidenceGatePolicy = resolveGoalEvidenceGatePolicy(options.evidenceGatePolicy);
    } catch (error) {
      fail('goals/invalid-option', error?.message ?? 'invalid evidenceGatePolicy', 500);
    }
    const maxOngoing = options.maxOngoingGoals ?? GOAL_DEFAULT_MAX_ONGOING;
    if (!Number.isInteger(maxOngoing) || maxOngoing < 1 || maxOngoing > GOAL_MAX_ONGOING_LIMIT) {
      fail('goals/invalid-option', `maxOngoingGoals must be an integer between 1 and ${GOAL_MAX_ONGOING_LIMIT}`, 500);
    }
    this.db = db;
    this.credentialCheck = options.credentialCheck ?? null;
    this.authorizeSharedActor = options.authorizeSharedActor ?? null;
    this.evidenceGatePolicy = evidenceGatePolicy;
    this.maxOngoingGoals = maxOngoing;
    this.now = typeof options.now === 'function' ? options.now : () => new Date();
  }

  // ----- helpers --------------------------------------------------------------------

  #nowIso() {
    const value = this.now();
    const ms = value instanceof Date ? value.getTime() : (typeof value === 'string' ? Date.parse(value) : NaN);
    if (!Number.isFinite(ms)) fail('goals/invalid-clock', 'now must return a valid Date or ISO string', 500);
    return new Date(ms).toISOString();
  }

  #nowMs() { return Date.parse(this.#nowIso()); }

  #newId(prefix) { return `${prefix}_${randomBytes(9).toString('hex')}`; }

  #transaction(work) {
    if (this.db.isTransaction === true) return work();
    this.db.exec('BEGIN IMMEDIATE');
    try { const result = work(); this.db.exec('COMMIT'); return result; }
    catch (error) { try { this.db.exec('ROLLBACK'); } catch { /* no active transaction */ } throw error; }
  }

  /** Append one goal audit event and mirror it into the global audit_events table. */
  #event(goal, type, detail = {}, actorId = null, revisionNumber = null) {
    const id = this.#newId('gevt');
    const at = this.#nowIso();
    const payload = { goalId: goal.id, workspaceId: goal.workspace_id, ...detail };
    this.db.prepare(`INSERT INTO goal_events (id, goal_id, type, actor_user_id, revision_number, detail_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`).run(id, goal.id, type, actorId ?? null, revisionNumber ?? goal.current_revision, JSON.stringify(payload), at);
    this.db.prepare(`INSERT INTO audit_events (id, ts, tenant_id, user_id, project_id, action, payload_json)
      VALUES (?, ?, ?, ?, ?, ?, ?)`).run(id, at, goal.tenant_id, actorId ?? null, goal.project_id ?? null, `${GOAL_AUDIT_PREFIX}${type}`, JSON.stringify(payload));
    return id;
  }

  #row(goalId) { return this.db.prepare('SELECT * FROM goals WHERE id = ?').get(goalId) ?? null; }

  #requireGoal(goalId) {
    const id = idField(goalId, 'goalId', { required: true, max: 120 });
    const row = this.#row(id);
    if (!row) fail('goals/not-found', 'goal not found', 404, { goalId: id });
    return row;
  }

  /**
   * Fresh DB membership for a workspace: normalized accounts/memberships when the user
   * has an account (0062), otherwise the legacy org_members row. Never trusts roles or
   * tenant ids supplied by a caller.
   */
  #membership(userId, workspaceId, projectId = null) {
    if (typeof userId !== 'string' || !userId) return null;
    const row = this.db.prepare(`SELECT w.id AS workspace_id, w.org_id AS org_id, o.tenant_id AS tenant_id,
        u.id AS user_id, u.status AS user_status, u.role AS user_role, u.tenant_id AS user_tenant_id,
        om.org_role AS legacy_role
      FROM workspaces w
      JOIN organizations o ON o.id = w.org_id
      JOIN users u ON u.id = ?
      LEFT JOIN org_members om ON om.org_id = w.org_id AND om.user_id = u.id
      WHERE w.id = ?`).get(userId, workspaceId);
    if (!row || row.user_status !== 'active' || row.user_tenant_id !== row.tenant_id) return null;
    const account = this.db.prepare('SELECT id, status FROM shall_accounts WHERE user_id = ?').get(userId);
    if (account) {
      if (account.status !== 'active') return null;
      const membership = this.db.prepare('SELECT id, status FROM shall_account_memberships WHERE account_id = ? AND organization_id = ?').get(account.id, row.org_id);
      if (!membership || membership.status !== 'active') return this.#sharedMembership(row, userId, workspaceId, projectId);
      const roles = this.db.prepare('SELECT role FROM shall_account_membership_roles WHERE membership_id = ?').all(membership.id).map((r) => r.role);
      return { ...row, roles, admin: roles.includes('org_owner') || roles.includes('org_admin') || row.user_role === 'platform_admin' };
    }
    if (!row.legacy_role) return null;
    const roles = [row.legacy_role];
    return { ...row, roles, admin: roles.includes('org_owner') || roles.includes('org_admin') || row.user_role === 'platform_admin' };
  }

  /**
   * Optional, default-off shared-account adapter. Consulted only after a
   * normalized account exists but has no active membership for the goal's
   * organization. The caller supplies a fresh DB-derived grant decision for
   * THIS workspace; no membership row is written and any error/absence fails
   * closed (returns null, keeping the legacy not-found behaviour).
   */
  #sharedMembership(row, userId, workspaceId, projectId) {
    if (typeof this.authorizeSharedActor !== 'function') return null;
    let shared;
    try {
      shared = this.authorizeSharedActor(Object.freeze({
        userId, workspaceId, projectId: typeof projectId === 'string' && projectId ? projectId : null,
        organizationId: row.org_id, tenantId: row.tenant_id,
      }));
    } catch {
      return null;
    }
    if (shared === true) return { ...row, roles: [], admin: false };
    if (!shared || typeof shared !== 'object' || Array.isArray(shared)) return null;
    const roles = Array.isArray(shared.roles) ? shared.roles.filter((role) => typeof role === 'string') : [];
    return { ...row, roles, admin: shared.admin === true };
  }

  /** Read access: an active member of the goal's workspace. Non-members see not-found. */
  #accessible(goal, actorId) {
    if (typeof actorId !== 'string' || !actorId) fail('goals/invalid-input', 'actorId is required', 400, { field: 'actorId' });
    const membership = this.#membership(actorId, goal.workspace_id, goal.project_id ?? null);
    if (!membership) fail('goals/not-found', 'goal not found', 404, { goalId: goal.id });
    return membership;
  }

  /** Mutation access: the goal owner or a workspace org_owner/org_admin. */
  #mutable(goal, actorId) {
    const membership = this.#accessible(goal, actorId);
    if (goal.owner_user_id !== actorId && !membership.admin) {
      fail('goals/forbidden', 'only the goal owner or a workspace admin may change this goal', 403, { goalId: goal.id });
    }
    return membership;
  }

  #revision(goalId, version) {
    return this.db.prepare('SELECT * FROM goal_revisions WHERE goal_id = ? AND version = ?').get(goalId, version) ?? null;
  }

  #contentOf(goal) {
    const revision = this.#revision(goal.id, goal.current_revision);
    if (!revision) fail('goals/integrity', 'the current goal revision is missing', 500, { goalId: goal.id, revision: goal.current_revision });
    let content;
    try { content = JSON.parse(revision.content_json); } catch { fail('goals/integrity', 'the current goal revision is not valid JSON', 500, { goalId: goal.id }); }
    return { revision, content };
  }

  #revisionsOf(goalId) {
    return this.db.prepare('SELECT * FROM goal_revisions WHERE goal_id = ? ORDER BY version ASC').all(goalId);
  }

  // ----- reference validation -------------------------------------------------------

  /**
   * Validate a candidate content snapshot against the live DB for a workspace.
   * Returns an array of errors (empty when valid); never throws for data problems.
   */
  #validateCandidate(content, { goalId = null, workspaceId, tenantId, spentUsd = 0, roundsUsed = 0 }) {
    const errors = [];
    const add = (field, code, message, extra = {}) => errors.push({ field, code, message, ...extra });

    let projectRow = null;
    if (content.projectId) {
      projectRow = this.db.prepare('SELECT * FROM projects WHERE id = ?').get(content.projectId) ?? null;
      if (!projectRow || projectRow.workspace_id !== workspaceId) {
        add('projectId', 'goals/foreign-project', 'project is not in the goal workspace', { projectId: content.projectId });
        projectRow = null;
      }
    }
    if (content.missionId) {
      const mission = this.db.prepare('SELECT * FROM objectives WHERE id = ?').get(content.missionId) ?? null;
      if (!mission) {
        add('missionId', 'goals/foreign-mission', 'mission not found', { missionId: content.missionId });
      } else if (mission.project_id) {
        const missionProject = this.db.prepare('SELECT workspace_id FROM projects WHERE id = ?').get(mission.project_id) ?? null;
        if (!missionProject || missionProject.workspace_id !== workspaceId) {
          add('missionId', 'goals/foreign-mission', 'mission is not in the goal workspace', { missionId: content.missionId });
        } else if (content.projectId && mission.project_id !== content.projectId) {
          add('missionId', 'goals/mission-project-mismatch', 'mission belongs to a different project than the goal', { missionId: content.missionId });
        }
      }
    }

    for (const dependencyId of content.dependencies) {
      if (goalId && dependencyId === goalId) { add('dependencies', 'goals/self-dependency', 'a goal cannot depend on itself', { goalId }); continue; }
      const dependency = this.db.prepare('SELECT * FROM goals WHERE id = ?').get(dependencyId) ?? null;
      if (!dependency || dependency.workspace_id !== workspaceId || dependency.tenant_id !== tenantId) {
        add('dependencies', 'goals/foreign-dependency', 'dependency must be a goal in the same workspace', { dependencyId });
      } else if (['archived', 'deleted', 'cancelled'].includes(dependency.state)) {
        add('dependencies', 'goals/dependency-unavailable', `dependency is ${dependency.state} and cannot be completed`, { dependencyId, state: dependency.state });
      }
    }
    if (goalId && !errors.some((error) => error.code === 'goals/foreign-dependency' || error.code === 'goals/self-dependency')) {
      const cycle = this.#findDependencyCycle(goalId, content.dependencies);
      if (cycle) add('dependencies', 'goals/dependency-cycle', 'dependency change would create a cycle', { cycle });
    }

    for (const approverId of content.approvalPolicy.approvers) {
      if (!this.#membership(approverId, workspaceId)) {
        add('approvalPolicy', 'goals/invalid-approver', 'approver must be an active member of the goal workspace', { approverUserId: approverId });
      }
    }
    if (content.budget.limitUsd + 1e-9 < spentUsd) {
      add('budget', 'goals/budget-below-spent', 'budget limit cannot be lower than the amount already spent', { limitUsd: content.budget.limitUsd, spentUsd });
    }
    if (content.maxRounds < roundsUsed) {
      add('maxRounds', 'goals/max-rounds-below-used', 'maxRounds cannot be lower than the rounds already used', { maxRounds: content.maxRounds, roundsUsed });
    }
    return errors;
  }

  #findDependencyCycle(goalId, dependencies) {
    const edges = new Map();
    const rows = this.db.prepare('SELECT goal_id, depends_on_goal_id FROM goal_dependencies WHERE goal_id <> ?').all(goalId);
    for (const row of rows) {
      if (!edges.has(row.goal_id)) edges.set(row.goal_id, []);
      edges.get(row.goal_id).push(row.depends_on_goal_id);
    }
    const seen = new Set();
    const stack = [...dependencies];
    while (stack.length) {
      const current = stack.pop();
      if (current === goalId) return [...dependencies];
      if (seen.has(current)) continue;
      seen.add(current);
      for (const nextId of edges.get(current) ?? []) stack.push(nextId);
    }
    return null;
  }

  #promptForWorkspace(promptRunId, workspaceId) {
    const prompt = this.db.prepare(`SELECT pr.id, pr.project_id, pr.conversation_id, p.workspace_id
      FROM prompt_runs pr JOIN projects p ON p.id = pr.project_id WHERE pr.id = ?`).get(promptRunId) ?? null;
    if (!prompt || prompt.workspace_id !== workspaceId) {
      fail('goals/foreign-prompt', 'prompt is not in the goal workspace', 400, { promptRunId });
    }
    return prompt;
  }

  #conversationForWorkspace(conversationId, workspaceId) {
    const conversation = this.db.prepare(`SELECT c.id, c.project_id, p.workspace_id
      FROM conversations c JOIN projects p ON p.id = c.project_id WHERE c.id = ?`).get(conversationId) ?? null;
    if (!conversation || conversation.workspace_id !== workspaceId) {
      fail('goals/foreign-conversation', 'conversation is not in the goal workspace', 400, { conversationId });
    }
    return conversation;
  }

  // ----- projections ----------------------------------------------------------------

  #computeProgress(goalId, content) {
    const criteria = content.acceptanceCriteria.map((criterion) => {
      const hash = criterionHash(criterion);
      const verdict = this.db.prepare(`SELECT verdict, evidence_id, verified_by, note, created_at FROM goal_verifications
        WHERE goal_id = ? AND criterion_id = ? AND criterion_hash = ? ORDER BY rowid DESC LIMIT 1`)
        .get(goalId, criterion.id, hash) ?? null;
      return {
        id: criterion.id, text: criterion.text, weight: criterion.weight, verification: criterion.verification ?? null,
        criterionHash: hash, status: verdict ? verdict.verdict : 'unverified',
        evidenceId: verdict?.evidence_id ?? null, verifiedBy: verdict?.verified_by ?? null,
        verifiedAt: verdict?.created_at ?? null, note: verdict?.note ?? null,
      };
    });
    const totalWeight = criteria.reduce((sum, criterion) => sum + criterion.weight, 0);
    const verifiedWeight = criteria.filter((criterion) => criterion.status === 'verified').reduce((sum, criterion) => sum + criterion.weight, 0);
    const assessing = criteria.length === 0;
    const percent = assessing ? null : (verifiedWeight === totalWeight ? 100 : round2((verifiedWeight / totalWeight) * 100));
    return {
      assessing, percent, totalWeight, verifiedWeight,
      criteriaVerified: criteria.filter((criterion) => criterion.status === 'verified').length,
      criteriaTotal: criteria.length,
      criteria,
    };
  }

  #checkpointStates(goalId, content) {
    return content.checkpoints.map((checkpoint) => {
      const hash = checkpointHash(checkpoint);
      const event = this.db.prepare(`SELECT evidence_id, note, actor_user_id, created_at FROM goal_checkpoint_events
        WHERE goal_id = ? AND checkpoint_id = ? AND checkpoint_hash = ? ORDER BY rowid DESC LIMIT 1`).get(goalId, checkpoint.id, hash) ?? null;
      return {
        id: checkpoint.id, title: checkpoint.title, required: Boolean(checkpoint.required), hash,
        met: Boolean(event), metAt: event?.created_at ?? null, evidenceId: event?.evidence_id ?? null,
        note: event?.note ?? null, metBy: event?.actor_user_id ?? null,
      };
    });
  }

  #dependencyViews(content) {
    return content.dependencies.map((dependencyId) => {
      const dependency = this.db.prepare('SELECT id, title, state FROM goals WHERE id = ?').get(dependencyId) ?? null;
      return {
        goalId: dependencyId, title: dependency?.title ?? null, state: dependency?.state ?? 'missing',
        completed: dependency?.state === 'completed',
      };
    });
  }

  /**
   * Restore approval watermark. Isolated-restore hardening records the highest
   * goal_approvals rowid that existed at restore time in SQLite's application
   * metadata (PRAGMA user_version; schema versioning lives in schema_migrations).
   * Approvals at or below that watermark are immutable pre-restore history only:
   * the owner must append a fresh decision after the restore. A never-restored
   * database has user_version = 0, so every existing approval stays eligible and
   * normal behaviour is unchanged.
   *
   * A value outside SQLite's non-negative 32-bit user_version range is corrupt
   * metadata, never "never restored": fail closed (no approval is eligible)
   * instead of coercing a negative number to 0 and re-enabling stale decisions.
   */
  #approvalEpoch() {
    const row = this.db.prepare('PRAGMA user_version').get();
    const value = Number(row?.user_version);
    if (!Number.isSafeInteger(value) || value < 0 || value > 0x7fffffff) {
      fail('goals/integrity', 'the goal approval restore epoch (PRAGMA user_version) is corrupt', 500, {
        userVersion: Number.isFinite(value) ? value : null,
      });
    }
    return value;
  }

  #latestApproval(goalId, revisionHash, scope) {
    return this.db.prepare(`SELECT * FROM goal_approvals WHERE goal_id = ? AND revision_hash = ? AND scope = ?
      AND rowid > ? ORDER BY rowid DESC LIMIT 1`).get(goalId, revisionHash, scope, this.#approvalEpoch()) ?? null;
  }

  #approvalViews(goalId, revisionHash) {
    const rows = this.db.prepare('SELECT * FROM goal_approvals WHERE goal_id = ? AND revision_hash = ? AND rowid > ? ORDER BY rowid ASC')
      .all(goalId, revisionHash, this.#approvalEpoch());
    const latest = new Map();
    for (const row of rows) latest.set(row.scope, row);
    return [...latest.values()].map((row) => ({
      id: row.id, scope: row.scope, decision: row.decision, approverUserId: row.approver_user_id,
      note: row.note, revisionNumber: row.revision_number, createdAt: row.created_at,
    }));
  }

  #acceptedResultViews(goalId) {
    return this.db.prepare('SELECT * FROM goal_accepted_results WHERE goal_id = ? ORDER BY rowid ASC').all(goalId).map((row) => ({
      id: row.id, resultKey: row.result_key, summary: row.summary, evidenceId: row.evidence_id,
      acceptedBy: row.accepted_by, acceptedAt: row.accepted_at,
    }));
  }

  #attachmentViews(goalId, { activeOnly = false } = {}) {
    const rows = activeOnly
      ? this.db.prepare('SELECT * FROM goal_attachments WHERE goal_id = ? AND detached_at IS NULL ORDER BY rowid ASC').all(goalId)
      : this.db.prepare('SELECT * FROM goal_attachments WHERE goal_id = ? ORDER BY rowid ASC').all(goalId);
    return rows.map((row) => ({
      id: row.id, goalId: row.goal_id, promptRunId: row.prompt_run_id, conversationId: row.conversation_id,
      attachedBy: row.attached_by, attachedAt: row.attached_at,
      detachedBy: row.detached_by, detachedAt: row.detached_at, detachReason: row.detach_reason,
    }));
  }

  #evidenceViews(goalId) {
    return this.db.prepare('SELECT * FROM goal_evidence WHERE goal_id = ? ORDER BY rowid ASC').all(goalId).map((row) => ({
      id: row.id, goalId: row.goal_id, revisionNumber: row.revision_number, criterionId: row.criterion_id,
      criterionHash: row.criterion_hash, kind: row.kind, title: row.title, locator: row.locator,
      summary: row.summary, digest: row.digest, addedBy: row.added_by, createdAt: row.created_at,
    }));
  }

  #approvalPolicyBlockers(goal, content, scope, revisionHash) {
    const policy = content.approvalPolicy;
    if (policy.mode === 'auto' || !policy.requiredFor.includes(scope)) return [];
    const blockers = [];
    for (const approverId of policy.mode === 'designated' ? policy.approvers : [goal.owner_user_id]) {
      if (!this.#membership(approverId, goal.workspace_id)) {
        blockers.push({ code: 'approver_inactive', message: `approver ${approverId} is no longer an active workspace member`, scope, approverUserId: approverId });
      }
    }
    const decision = this.#latestApproval(goal.id, revisionHash, scope);
    if (!decision) blockers.push({ code: 'approval_required', message: `an approval is required before ${scope}`, scope });
    else if (decision.decision !== 'approved') blockers.push({ code: 'approval_rejected', message: `the latest ${scope} approval was rejected`, scope });
    return blockers;
  }

  #dispatchBlockers(goal, content, revisionHash, { resultKey = null } = {}) {
    const blockers = [];
    if (goal.state === 'paused' || goal.state === 'pausing') {
      blockers.push({ code: 'goal_paused', message: `goal is ${goal.state}; new dispatch, scheduled runs and retries are frozen` });
    } else if (goal.state !== 'active') {
      blockers.push({ code: 'goal_not_active', message: `goal is ${goal.state}; only an active goal may dispatch`, state: goal.state });
    }
    if (goal.dispatch_frozen) blockers.push({ code: 'dispatch_frozen', message: 'goal dispatch is frozen' });
    if (goal.rounds_used >= content.maxRounds) {
      blockers.push({ code: 'round_limit_reached', message: `goal reached its dispatch bound of ${content.maxRounds} rounds`, roundsUsed: goal.rounds_used, maxRounds: content.maxRounds });
    }
    if (resultKey) {
      const accepted = this.db.prepare('SELECT id FROM goal_accepted_results WHERE goal_id = ? AND result_key = ?').get(goal.id, resultKey);
      if (accepted) blockers.push({ code: 'already_accepted', message: 'this result key was already accepted; accepted results are never repeated', resultKey });
    }
    blockers.push(...this.#approvalPolicyBlockers(goal, content, 'dispatch', revisionHash));
    return blockers;
  }

  #preflightBlockers(goal, content, purpose, revisionHash) {
    const blockers = [];
    const membership = this.#membership(goal.owner_user_id, goal.workspace_id, goal.project_id ?? null);
    if (!membership) blockers.push({ code: 'owner_membership_inactive', message: 'the goal owner is no longer an active member of the workspace', ownerUserId: goal.owner_user_id });
    if ((content.budget.limitUsd > 0 && goal.budget_spent_usd >= content.budget.limitUsd) || goal.budget_spent_usd > content.budget.limitUsd) {
      blockers.push({ code: 'budget_exhausted', message: 'the goal budget is exhausted', limitUsd: content.budget.limitUsd, spentUsd: goal.budget_spent_usd });
    }
    for (const ref of content.requiredCredentials) {
      if (typeof this.credentialCheck !== 'function') {
        blockers.push({ code: 'credential_check_unavailable', message: `no credential checker is configured for ${ref}`, credential: ref });
        continue;
      }
      try {
        if (this.credentialCheck(ref, { goalId: goal.id, workspaceId: goal.workspace_id, ownerUserId: goal.owner_user_id, revisionNumber: goal.current_revision }) !== true) {
          blockers.push({ code: 'credential_unavailable', message: `credential ${ref} is not currently valid`, credential: ref });
        }
      } catch (error) {
        blockers.push({ code: 'credential_check_error', message: `credential check for ${ref} failed`, credential: ref, error: String(error?.message ?? error) });
      }
    }
    for (const dependency of this.#dependencyViews(content)) {
      if (!dependency.completed) {
        blockers.push({ code: dependency.state === 'missing' ? 'predecessor_missing' : 'predecessor_incomplete', message: `predecessor ${dependency.goalId} is ${dependency.state}, not completed`, dependencyGoalId: dependency.goalId, state: dependency.state });
      }
    }
    if (purpose === 'resume') {
      for (const checkpoint of this.#checkpointStates(goal.id, content)) {
        if (checkpoint.required && !checkpoint.met) {
          blockers.push({ code: 'checkpoint_unmet', message: `required checkpoint "${checkpoint.title}" is not met`, checkpointId: checkpoint.id });
        }
      }
      blockers.push(...this.#approvalPolicyBlockers(goal, content, 'resume', revisionHash));
    }
    const ongoing = this.db.prepare(`SELECT COUNT(*) AS n FROM goals WHERE workspace_id = ? AND id <> ? AND state IN (${GOAL_ONGOING_STATES.map(() => '?').join(',')})`)
      .get(goal.workspace_id, goal.id, ...GOAL_ONGOING_STATES).n;
    if (Number(ongoing) >= this.maxOngoingGoals) {
      blockers.push({ code: 'ongoing_limit_reached', message: `workspace already has ${Number(ongoing)} ongoing goals (bound ${this.maxOngoingGoals})`, ongoing: Number(ongoing), limit: this.maxOngoingGoals });
    }
    return blockers;
  }

  #preserved(goal, content) {
    const progress = this.#computeProgress(goal.id, content);
    return {
      verifiedCriteria: progress.criteria.filter((criterion) => criterion.status === 'verified').map((criterion) => criterion.id),
      metCheckpoints: this.#checkpointStates(goal.id, content).filter((checkpoint) => checkpoint.met).map((checkpoint) => checkpoint.id),
      acceptedResults: this.#acceptedResultViews(goal.id).map((result) => result.resultKey),
    };
  }

  #view(goal) {
    const { revision, content } = this.#contentOf(goal);
    const progress = this.#computeProgress(goal.id, content);
    const checkpoints = this.#checkpointStates(goal.id, content);
    const dependencies = this.#dependencyViews(content);
    const approvals = this.#approvalViews(goal.id, revision.content_hash);
    const acceptedResults = this.#acceptedResultViews(goal.id);
    const attachments = this.#attachmentViews(goal.id, { activeOnly: true });
    const dispatchReasons = this.#dispatchBlockers(goal, content, revision.content_hash);
    const revisionCount = Number(this.db.prepare('SELECT COUNT(*) AS n FROM goal_revisions WHERE goal_id = ?').get(goal.id).n);
    const nowMs = this.#nowMs();
    const deadlineMs = content.deadlineAt ? Date.parse(content.deadlineAt) : null;
    const remainingUsd = Math.max(0, Math.round((content.budget.limitUsd - goal.budget_spent_usd) * 1e6) / 1e6);
    return {
      id: goal.id, ownerUserId: goal.owner_user_id, tenantId: goal.tenant_id, workspaceId: goal.workspace_id,
      projectId: goal.project_id ?? null, missionId: goal.mission_id ?? null,
      state: goal.state, stateLabel: GOAL_STATE_LABELS[goal.state], stateReason: goal.state_reason ?? null,
      isDone: isGoalDone(goal.state), dispatchFrozen: Boolean(goal.dispatch_frozen),
      title: content.title, objective: content.objective,
      acceptanceCriteria: progress.criteria, scope: content.scope, exclusions: content.exclusions,
      priority: content.priority, deadlineAt: content.deadlineAt,
      overdue: deadlineMs != null && deadlineMs < nowMs && !TERMINAL.has(goal.state),
      budget: {
        currency: content.budget.currency, limitUsd: content.budget.limitUsd, spentUsd: goal.budget_spent_usd,
        remainingUsd, exhausted: content.budget.limitUsd > 0 && goal.budget_spent_usd >= content.budget.limitUsd,
      },
      modelPolicy: content.modelPolicy, approvalPolicy: content.approvalPolicy,
      dependencies, checkpoints, requiredCredentials: content.requiredCredentials,
      progress: {
        assessing: progress.assessing, percent: progress.percent, verifiedWeight: progress.verifiedWeight,
        totalWeight: progress.totalWeight, criteriaVerified: progress.criteriaVerified, criteriaTotal: progress.criteriaTotal,
      },
      revision: {
        number: revision.version, id: revision.id, contentHash: revision.content_hash, prevHash: revision.prev_hash ?? null,
        changeSummary: revision.change_summary ?? null, createdBy: revision.created_by, createdAt: revision.created_at,
      },
      revisionCount,
      approvals, acceptedResults, attachments,
      roundGuard: { maxRounds: content.maxRounds, roundsUsed: goal.rounds_used, remaining: Math.max(0, content.maxRounds - goal.rounds_used), exhausted: goal.rounds_used >= content.maxRounds },
      dispatch: { allowed: dispatchReasons.length === 0, reasons: dispatchReasons },
      createdAt: goal.created_at, updatedAt: goal.updated_at,
      pausingAt: goal.pausing_at ?? null, pausedAt: goal.paused_at ?? null, resumedAt: goal.resumed_at ?? null,
      completedAt: goal.completed_at ?? null, cancelledAt: goal.cancelled_at ?? null,
      archivedAt: goal.archived_at ?? null, deletedAt: goal.deleted_at ?? null,
      deletedBy: goal.deleted_by ?? null, deleteReason: goal.delete_reason ?? null,
    };
  }

  // ----- create / read ---------------------------------------------------------------

  /**
   * Create a goal in Draft (revision 1). The caller is always the owner; ownership and
   * workspace never change afterwards. Call activate() to move it to Active.
   */
  create(input = {}) {
    if (!isRecord(input)) fail('goals/invalid-input', 'goal input must be an object');
    const actorId = idField(input.actorId, 'actorId', { required: true, max: 200 });
    const workspaceId = idField(input.workspaceId, 'workspaceId', { required: true, max: 200 });
    const requestedProjectId = typeof input.projectId === 'string' && input.projectId ? input.projectId : null;
    const membership = this.#membership(actorId, workspaceId, requestedProjectId);
    if (!membership) fail('goals/workspace-not-found', 'workspace not found for this actor', 404, { workspaceId });
    const content = normalizeNewContent(input);
    const errors = this.#validateCandidate(content, { workspaceId, tenantId: membership.tenant_id });
    if (errors.length) fail('goals/invalid-input', 'goal validation failed', 400, { errors });
    const contentJson = canonicalJson(content);
    const contentHash = sha256(contentJson);
    const now = this.#nowIso();
    const goalId = this.#newId('goal');
    return this.#transaction(() => {
      this.db.prepare(`INSERT INTO goals (id, owner_user_id, tenant_id, workspace_id, project_id, mission_id,
          current_revision, state, dispatch_frozen, title, priority, deadline_at, budget_limit_usd, budget_spent_usd,
          max_rounds, rounds_used, created_by, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, 1, 'draft', 0, ?, ?, ?, ?, 0, ?, 0, ?, ?, ?)`)
        .run(goalId, actorId, membership.tenant_id, workspaceId, content.projectId, content.missionId, content.title,
          content.priority, content.deadlineAt, content.budget.limitUsd, content.maxRounds, actorId, now, now);
      this.db.prepare(`INSERT INTO goal_revisions (id, goal_id, version, prev_hash, content_json, content_hash, change_summary, created_by, created_at)
        VALUES (?, ?, 1, NULL, ?, ?, ?, ?, ?)`)
        .run(this.#newId('grev'), goalId, contentJson, contentHash, textField(input.changeSummary, 'changeSummary', { max: 2000 }) ?? 'Initial revision', actorId, now);
      for (const dependencyId of content.dependencies) {
        this.db.prepare('INSERT INTO goal_dependencies (goal_id, depends_on_goal_id, created_at) VALUES (?, ?, ?)').run(goalId, dependencyId, now);
      }
      const goal = this.#row(goalId);
      this.#event(goal, 'created', { revision: 1, contentHash, title: content.title, ownerUserId: actorId }, actorId, 1);
      return this.#view(this.#row(goalId));
    });
  }

  /** Read one goal (includes deleted/archived history views for workspace members). */
  get(input = {}) {
    const actorId = idField(input.actorId, 'actorId', { required: true, max: 200 });
    const goal = this.#requireGoal(input.goalId);
    this.#accessible(goal, actorId);
    return this.#view(goal);
  }

  /** List goals visible to the actor across their workspaces, newest update first. */
  list(input = {}) {
    const actorId = idField(input.actorId, 'actorId', { required: true, max: 200 });
    if (input.workspaceId != null) {
      const workspaceId = idField(input.workspaceId, 'workspaceId', { max: 200 });
      if (!this.#membership(actorId, workspaceId, input.projectId ?? null)) fail('goals/workspace-not-found', 'workspace not found for this actor', 404, { workspaceId });
    }
    if (input.state != null && !GOAL_STATES.includes(input.state)) {
      fail('goals/invalid-input', `state must be one of ${GOAL_STATES.join(', ')}`, 400, { field: 'state' });
    }
    const includeArchived = input.includeArchived === true;
    const includeDeleted = input.includeDeleted === true;
    const all = input.workspaceId != null
      ? this.db.prepare('SELECT * FROM goals WHERE workspace_id = ? ORDER BY updated_at DESC, id ASC').all(input.workspaceId)
      : this.db.prepare('SELECT * FROM goals ORDER BY updated_at DESC, id ASC').all();
    const items = [];
    for (const goal of all) {
      if (!this.#membership(actorId, goal.workspace_id, goal.project_id ?? null)) continue;
      if (input.ownerUserId != null && goal.owner_user_id !== input.ownerUserId) continue;
      if (input.projectId != null && (goal.project_id ?? null) !== input.projectId) continue;
      if (input.state != null) {
        if (goal.state !== input.state) continue;
      } else {
        if (!includeArchived && goal.state === 'archived') continue;
        if (!includeDeleted && goal.state === 'deleted') continue;
      }
      items.push(this.#view(goal));
    }
    return { items, total: items.length };
  }

  // ----- immutable revisions + impact preview ----------------------------------------

  #impact(goal, before, after, revision) {
    const beforeProgress = this.#computeProgress(goal.id, before);
    const afterProgress = this.#computeProgress(goal.id, after);
    const beforeById = new Map(beforeProgress.criteria.map((criterion) => [criterion.id, criterion]));
    const afterById = new Map(afterProgress.criteria.map((criterion) => [criterion.id, criterion]));
    const added = afterProgress.criteria.filter((criterion) => !beforeById.has(criterion.id)).map((criterion) => criterion.id);
    const removed = beforeProgress.criteria.filter((criterion) => !afterById.has(criterion.id)).map((criterion) => ({ criterionId: criterion.id, text: criterion.text, weight: criterion.weight, wasVerified: criterion.status === 'verified' }));
    const modified = afterProgress.criteria.filter((criterion) => beforeById.has(criterion.id) && beforeById.get(criterion.id).criterionHash !== criterion.criterionHash)
      .map((criterion) => ({ criterionId: criterion.id, text: criterion.text, wasVerified: beforeById.get(criterion.id).status === 'verified' }));
    const invalidatedVerifications = [];
    for (const prior of beforeProgress.criteria) {
      if (prior.status !== 'verified') continue;
      const next = afterById.get(prior.id);
      if (!next) invalidatedVerifications.push({ criterionId: prior.id, text: prior.text, weight: prior.weight, reason: 'removed' });
      else if (next.criterionHash !== prior.criterionHash) invalidatedVerifications.push({ criterionId: prior.id, text: prior.text, weight: prior.weight, reason: 'modified' });
    }
    const preservedVerifications = beforeProgress.criteria.filter((prior) => prior.status === 'verified' && afterById.get(prior.id)?.criterionHash === prior.criterionHash).map((prior) => prior.id);

    const beforeCheckpoints = this.#checkpointStates(goal.id, before);
    const afterCheckpoints = this.#checkpointStates(goal.id, after);
    const afterCheckpointById = new Map(afterCheckpoints.map((checkpoint) => [checkpoint.id, checkpoint]));
    const invalidatedCheckpoints = beforeCheckpoints.filter((checkpoint) => checkpoint.met && !afterCheckpointById.get(checkpoint.id)?.met)
      .map((checkpoint) => ({ checkpointId: checkpoint.id, title: checkpoint.title, reason: afterCheckpointById.has(checkpoint.id) ? 'modified' : 'removed' }));

    const beforeDependencies = new Set(before.dependencies);
    const afterDependencies = new Set(after.dependencies);
    const dependencyDelta = {
      added: after.dependencies.filter((dependencyId) => !beforeDependencies.has(dependencyId)),
      removed: before.dependencies.filter((dependencyId) => !afterDependencies.has(dependencyId)),
      unmetAfter: this.#dependencyViews(after).filter((dependency) => !dependency.completed).map((dependency) => ({ goalId: dependency.goalId, state: dependency.state })),
    };
    const previousApprovals = Number(this.db.prepare('SELECT COUNT(*) AS n FROM goal_approvals WHERE goal_id = ? AND revision_hash = ? AND rowid > ?').get(goal.id, revision.content_hash, this.#approvalEpoch()).n);
    const changedFields = CONTENT_KEYS.filter((key) => canonicalJson(before[key]) !== canonicalJson(after[key]));
    const nextHash = goalContentHash(after);
    return {
      changedFields,
      revision: { from: revision.version, to: revision.version + 1, prevHash: revision.content_hash, contentHash: nextHash },
      progress: {
        before: { assessing: beforeProgress.assessing, percent: beforeProgress.percent, verifiedWeight: beforeProgress.verifiedWeight, totalWeight: beforeProgress.totalWeight },
        after: { assessing: afterProgress.assessing, percent: afterProgress.percent, verifiedWeight: afterProgress.verifiedWeight, totalWeight: afterProgress.totalWeight },
      },
      criteria: { added, removed, modified, invalidatedVerifications, preservedVerifications },
      checkpoints: {
        added: afterCheckpoints.filter((checkpoint) => !beforeCheckpoints.some((prior) => prior.id === checkpoint.id)).map((checkpoint) => checkpoint.id),
        removed: beforeCheckpoints.filter((checkpoint) => !afterCheckpoints.some((next) => next.id === checkpoint.id)).map((checkpoint) => checkpoint.id),
        invalidated: invalidatedCheckpoints,
        requiredUnmetAfter: afterCheckpoints.filter((checkpoint) => checkpoint.required && !checkpoint.met).map((checkpoint) => checkpoint.id),
      },
      dependencies: dependencyDelta,
      approvals: { invalidated: previousApprovals > 0, previousRevisionApprovals: previousApprovals, requiresReapprovalFor: after.approvalPolicy.requiredFor },
      budget: { before: { limitUsd: before.budget.limitUsd, spentUsd: goal.budget_spent_usd }, after: { limitUsd: after.budget.limitUsd, spentUsd: goal.budget_spent_usd } },
      deadlineAt: { before: before.deadlineAt, after: after.deadlineAt },
      priority: { before: before.priority, after: after.priority },
      titleChanged: before.title !== after.title,
    };
  }

  /** Dry run: validate a proposed revision and return its impact without writing. */
  previewRevision(input = {}) {
    const actorId = idField(input.actorId, 'actorId', { required: true, max: 200 });
    const goal = this.#requireGoal(input.goalId);
    this.#mutable(goal, actorId);
    if (REVISE_BLOCKED_STATES.has(goal.state)) fail('goals/invalid-transition', `a goal in state ${goal.state} cannot be revised`, 409, { state: goal.state });
    const { revision, content } = this.#contentOf(goal);
    let candidate = null;
    let errors = [];
    try { candidate = applyRevisionChanges(content, input.changes); }
    catch (error) {
      if (!(error instanceof GoalError)) throw error;
      errors = [{ field: error.details?.field ?? null, code: error.code, message: error.message }];
    }
    if (candidate) {
      errors = this.#validateCandidate(candidate, { goalId: goal.id, workspaceId: goal.workspace_id, tenantId: goal.tenant_id, spentUsd: goal.budget_spent_usd, roundsUsed: goal.rounds_used });
      if (errors.length === 0 && goalContentHash(candidate) === revision.content_hash) {
        errors.push({ field: null, code: 'goals/no-changes', message: 'the revision would not change the goal content' });
      }
    }
    const impact = candidate ? this.#impact(goal, content, candidate, revision) : null;
    return {
      ok: errors.length === 0, goalId: goal.id, basedOnRevision: goal.current_revision, nextRevision: goal.current_revision + 1,
      contentHash: candidate ? goalContentHash(candidate) : null, errors, changedFields: impact?.changedFields ?? [], impact,
    };
  }

  /**
   * Append an immutable revision with optimistic concurrency (expectedRevision) and an
   * audit summary. Earlier revisions, evidence and verification verdicts are untouched.
   */
  revise(input = {}) {
    const actorId = idField(input.actorId, 'actorId', { required: true, max: 200 });
    const goal = this.#requireGoal(input.goalId);
    this.#mutable(goal, actorId);
    if (REVISE_BLOCKED_STATES.has(goal.state)) fail('goals/invalid-transition', `a goal in state ${goal.state} cannot be revised`, 409, { state: goal.state });
    if (!Number.isInteger(input.expectedRevision)) fail('goals/invalid-input', 'expectedRevision is required to prevent lost updates', 400, { field: 'expectedRevision' });
    if (input.expectedRevision !== goal.current_revision) {
      fail('goals/conflict', `goal revision changed to ${goal.current_revision}`, 409, { expectedRevision: input.expectedRevision, currentRevision: goal.current_revision });
    }
    const summary = textField(input.summary, 'summary', { max: 2000 });
    const { revision, content } = this.#contentOf(goal);
    const candidate = applyRevisionChanges(content, input.changes);
    const errors = this.#validateCandidate(candidate, { goalId: goal.id, workspaceId: goal.workspace_id, tenantId: goal.tenant_id, spentUsd: goal.budget_spent_usd, roundsUsed: goal.rounds_used });
    if (errors.length) fail('goals/invalid-input', 'goal validation failed', 400, { errors });
    const contentJson = canonicalJson(candidate);
    const contentHash = sha256(contentJson);
    if (contentHash === revision.content_hash) fail('goals/no-changes', 'the revision would not change the goal content', 409);
    const impact = this.#impact(goal, content, candidate, revision);
    const nextVersion = goal.current_revision + 1;
    const now = this.#nowIso();
    return this.#transaction(() => {
      this.db.prepare(`INSERT INTO goal_revisions (id, goal_id, version, prev_hash, content_json, content_hash, change_summary, created_by, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(this.#newId('grev'), goal.id, nextVersion, revision.content_hash, contentJson, contentHash, summary, actorId, now);
      this.db.prepare(`UPDATE goals SET current_revision = ?, title = ?, priority = ?, deadline_at = ?, budget_limit_usd = ?,
          project_id = ?, mission_id = ?, max_rounds = ?, updated_at = ? WHERE id = ?`)
        .run(nextVersion, candidate.title, candidate.priority, candidate.deadlineAt, candidate.budget.limitUsd, candidate.projectId, candidate.missionId, candidate.maxRounds, now, goal.id);
      this.db.prepare('DELETE FROM goal_dependencies WHERE goal_id = ?').run(goal.id);
      for (const dependencyId of candidate.dependencies) {
        this.db.prepare('INSERT INTO goal_dependencies (goal_id, depends_on_goal_id, created_at) VALUES (?, ?, ?)').run(goal.id, dependencyId, now);
      }
      this.#event(this.#row(goal.id), 'revised', {
        fromRevision: revision.version, toRevision: nextVersion, contentHash, changeSummary: summary,
        changedFields: impact.changedFields, invalidatedVerifications: impact.criteria.invalidatedVerifications.length,
        invalidatedCheckpoints: impact.checkpoints.invalidated.length,
      }, actorId, nextVersion);
      return this.#view(this.#row(goal.id));
    });
  }

  // ----- lifecycle -------------------------------------------------------------------

  /**
   * Draft → Active. Validates the owner's membership, budget, required credentials,
   * predecessors and the bounded ongoing-goal guard before releasing dispatch.
   */
  activate(input = {}) {
    const actorId = idField(input.actorId, 'actorId', { required: true, max: 200 });
    const goal = this.#requireGoal(input.goalId);
    this.#mutable(goal, actorId);
    if (goal.state !== 'draft') fail('goals/invalid-transition', `only a draft goal can be activated (state ${goal.state})`, 409, { state: goal.state });
    const { revision, content } = this.#contentOf(goal);
    const blockers = this.#preflightBlockers(goal, content, 'activate', revision.content_hash);
    if (blockers.length) {
      this.#event(goal, 'activation_blocked', { blockers: blockers.map((blocker) => blocker.code) }, actorId);
      fail('goals/activation-blocked', 'goal activation preflight failed', 409, { blockers });
    }
    const now = this.#nowIso();
    return this.#transaction(() => {
      this.db.prepare(`UPDATE goals SET state = 'active', state_reason = NULL, dispatch_frozen = 0, pausing_at = NULL,
          paused_at = NULL, resumed_at = ?, updated_at = ? WHERE id = ?`).run(now, now, goal.id);
      this.#event(this.#row(goal.id), 'activated', { contentHash: revision.content_hash, revision: goal.current_revision }, actorId);
      return this.#view(this.#row(goal.id));
    });
  }

  /** Active/ongoing → Pausing: freezes new dispatch/scheduled/retries immediately. */
  requestPause(input = {}) {
    const actorId = idField(input.actorId, 'actorId', { required: true, max: 200 });
    const goal = this.#requireGoal(input.goalId);
    this.#mutable(goal, actorId);
    if (goal.state === 'pausing' || goal.state === 'paused') return this.#view(goal);
    if (!['active', 'waiting', 'blocked', 'needs_action', 'verifying'].includes(goal.state)) {
      fail('goals/invalid-transition', `a goal in state ${goal.state} cannot be paused`, 409, { state: goal.state });
    }
    const reason = textField(input.reason, 'reason', { max: 2000 });
    const now = this.#nowIso();
    return this.#transaction(() => {
      this.db.prepare(`UPDATE goals SET state = 'pausing', state_reason = ?, dispatch_frozen = 1, pausing_at = ?, updated_at = ? WHERE id = ?`)
        .run(reason, now, now, goal.id);
      this.#event(this.#row(goal.id), 'pause_requested', { reason }, actorId);
      return this.#view(this.#row(goal.id));
    });
  }

  /** Pausing → Paused once in-flight work has acknowledged the freeze. */
  confirmPause(input = {}) {
    const actorId = idField(input.actorId, 'actorId', { required: true, max: 200 });
    const goal = this.#requireGoal(input.goalId);
    this.#mutable(goal, actorId);
    if (goal.state === 'paused') return this.#view(goal);
    if (goal.state !== 'pausing') fail('goals/invalid-transition', `a goal in state ${goal.state} is not pausing`, 409, { state: goal.state });
    const now = this.#nowIso();
    return this.#transaction(() => {
      this.db.prepare(`UPDATE goals SET state = 'paused', dispatch_frozen = 1, paused_at = ?, updated_at = ? WHERE id = ?`).run(now, now, goal.id);
      this.#event(this.#row(goal.id), 'paused', { confirmed: true }, actorId);
      return this.#view(this.#row(goal.id));
    });
  }

  /** Immediate pause: any ongoing state → Paused, freezing dispatch at once. */
  pause(input = {}) {
    const actorId = idField(input.actorId, 'actorId', { required: true, max: 200 });
    const goal = this.#requireGoal(input.goalId);
    this.#mutable(goal, actorId);
    if (goal.state === 'paused') return this.#view(goal);
    if (!['active', 'pausing', 'waiting', 'blocked', 'needs_action', 'verifying'].includes(goal.state)) {
      fail('goals/invalid-transition', `a goal in state ${goal.state} cannot be paused`, 409, { state: goal.state });
    }
    const reason = textField(input.reason, 'reason', { max: 2000 });
    const now = this.#nowIso();
    return this.#transaction(() => {
      this.db.prepare(`UPDATE goals SET state = 'paused', state_reason = ?, dispatch_frozen = 1, paused_at = ?, updated_at = ? WHERE id = ?`)
        .run(reason, now, now, goal.id);
      this.#event(this.#row(goal.id), 'paused', { reason }, actorId);
      return this.#view(this.#row(goal.id));
    });
  }

  /** Dry run of resume: returns blockers and what resume would preserve; writes nothing. */
  dryRunResume(input = {}) {
    const actorId = idField(input.actorId, 'actorId', { required: true, max: 200 });
    const goal = this.#requireGoal(input.goalId);
    this.#mutable(goal, actorId);
    const { revision, content } = this.#contentOf(goal);
    const blockers = this.#preflightBlockers(goal, content, 'resume', revision.content_hash);
    if (goal.state !== 'paused') blockers.unshift({ code: 'not_paused', message: `only a paused goal can resume (state ${goal.state})`, state: goal.state });
    return {
      goalId: goal.id, actorId, state: goal.state, eligible: blockers.length === 0, blockers,
      wouldBe: 'active', preserved: this.#preserved(goal, content), checkedAt: this.#nowIso(),
    };
  }

  /**
   * Paused → Active after preflight: membership, credentials, policy, budget,
   * predecessors and required checkpoints. Accepted results are preserved and never
   * repeated (claimDispatch rejects their resultKey).
   */
  resume(input = {}) {
    const actorId = idField(input.actorId, 'actorId', { required: true, max: 200 });
    const goal = this.#requireGoal(input.goalId);
    this.#mutable(goal, actorId);
    if (goal.state !== 'paused') fail('goals/invalid-transition', `only a paused goal can resume (state ${goal.state})`, 409, { state: goal.state });
    const { revision, content } = this.#contentOf(goal);
    const blockers = this.#preflightBlockers(goal, content, 'resume', revision.content_hash);
    if (blockers.length) {
      this.#event(goal, 'resume_blocked', { blockers: blockers.map((blocker) => blocker.code), detail: blockers }, actorId);
      fail('goals/resume-blocked', 'goal resume preflight failed', 409, { blockers });
    }
    const preserved = this.#preserved(goal, content);
    const now = this.#nowIso();
    return this.#transaction(() => {
      this.db.prepare(`UPDATE goals SET state = 'active', state_reason = NULL, dispatch_frozen = 0, pausing_at = NULL,
          paused_at = NULL, resumed_at = ?, updated_at = ? WHERE id = ?`).run(now, now, goal.id);
      this.#event(this.#row(goal.id), 'resumed', { preserved, contentHash: revision.content_hash }, actorId);
      return this.#view(this.#row(goal.id));
    });
  }

  /**
   * Explicit workflow transitions between ongoing states, cancellation, and reactivation
   * from waiting/blocked/needs_action/verifying (which re-runs the resume preflight).
   */
  transition(input = {}) {
    const actorId = idField(input.actorId, 'actorId', { required: true, max: 200 });
    const goal = this.#requireGoal(input.goalId);
    this.#mutable(goal, actorId);
    const to = input.to;
    const reason = textField(input.reason, 'reason', { max: 2000 });
    if (!['active', 'waiting', 'blocked', 'needs_action', 'verifying', 'cancelled'].includes(to)) {
      fail('goals/invalid-input', 'to must be active, waiting, blocked, needs_action, verifying or cancelled', 400, { field: 'to' });
    }
    if (to === goal.state) return this.#view(goal);
    if (to === 'cancelled') {
      if (!['draft', 'active', 'pausing', 'paused', 'waiting', 'blocked', 'needs_action', 'verifying'].includes(goal.state)) {
        fail('goals/invalid-transition', `a goal in state ${goal.state} cannot be cancelled`, 409, { state: goal.state });
      }
      const now = this.#nowIso();
      return this.#transaction(() => {
        this.db.prepare(`UPDATE goals SET state = 'cancelled', state_reason = ?, dispatch_frozen = 1, cancelled_at = ?, updated_at = ? WHERE id = ?`)
          .run(reason, now, now, goal.id);
        this.#event(this.#row(goal.id), 'cancelled', { fromState: goal.state, reason }, actorId);
        return this.#view(this.#row(goal.id));
      });
    }
    if (to === 'active') {
      if (goal.state === 'pausing') {
        const now = this.#nowIso();
        return this.#transaction(() => {
          this.db.prepare(`UPDATE goals SET state = 'active', state_reason = ?, dispatch_frozen = 0, pausing_at = NULL, updated_at = ? WHERE id = ?`)
            .run(reason, now, goal.id);
          this.#event(this.#row(goal.id), 'pause_cancelled', { reason }, actorId);
          return this.#view(this.#row(goal.id));
        });
      }
      if (!['waiting', 'blocked', 'needs_action', 'verifying'].includes(goal.state)) {
        fail('goals/invalid-transition', `a goal in state ${goal.state} cannot return to active this way`, 409, { state: goal.state });
      }
      const { revision, content } = this.#contentOf(goal);
      const blockers = this.#preflightBlockers(goal, content, 'resume', revision.content_hash);
      if (blockers.length) fail('goals/resume-blocked', 'goal reactivation preflight failed', 409, { blockers });
      const now = this.#nowIso();
      return this.#transaction(() => {
        this.db.prepare(`UPDATE goals SET state = 'active', state_reason = ?, dispatch_frozen = 0, paused_at = NULL, resumed_at = ?, updated_at = ? WHERE id = ?`)
          .run(reason, now, now, goal.id);
        this.#event(this.#row(goal.id), 'reactivated', { fromState: goal.state, reason, contentHash: revision.content_hash }, actorId);
        return this.#view(this.#row(goal.id));
      });
    }
    if (!(WORK_TRANSITIONS[to] ?? []).includes(goal.state)) {
      fail('goals/invalid-transition', `transition ${goal.state} → ${to} is not allowed`, 409, { state: goal.state, to });
    }
    const now = this.#nowIso();
    return this.#transaction(() => {
      this.db.prepare(`UPDATE goals SET state = ?, state_reason = ?, updated_at = ? WHERE id = ?`).run(to, reason, now, goal.id);
      this.#event(this.#row(goal.id), 'state_changed', { fromState: goal.state, toState: to, reason }, actorId);
      return this.#view(this.#row(goal.id));
    });
  }

  /**
   * Verifying → Completed. Requires at least one criterion, 100% weighted verified
   * progress, every required checkpoint met, required approval and completed
   * predecessors. Never completes from Paused/Cancelled/Archived/Deleted.
   *
   * IMM-02: in governed mode (the default) completion additionally requires:
   *   - every latest criterion verification was recorded by an actor distinct
   *     from that evidence's author (self-verification is refused), and
   *   - a persisted, sealed goal evidenceGate bundle for the CURRENT revision
   *     re-evaluates to verdict "pass" at completion time (candidate/source/
   *     dependency/environment binding, threshold, negative-control, freshness
   *     and independent-review checks all run in the existing pure gate).
   * All checks run before any write; a blocked completion leaves state, events
   * and evidence untouched. In explicit compat mode a gate bundle that exists
   * for the goal is still enforced (an owner-declared plan is not ignorable).
   */
  complete(input = {}) {
    const actorId = idField(input.actorId, 'actorId', { required: true, max: 200 });
    const goal = this.#requireGoal(input.goalId);
    this.#mutable(goal, actorId);
    if (goal.state !== 'verifying') fail('goals/invalid-transition', `only a verifying goal can be completed (state ${goal.state})`, 409, { state: goal.state });
    const { revision, content } = this.#contentOf(goal);
    const progress = this.#computeProgress(goal.id, content);
    if (progress.assessing) fail('goals/no-criteria', 'a goal without measurable acceptance criteria cannot be completed', 409);
    if (progress.criteriaVerified !== progress.criteriaTotal) {
      fail('goals/incomplete', 'every acceptance criterion must be verified before completion', 409, {
        percent: progress.percent, unverified: progress.criteria.filter((criterion) => criterion.status !== 'verified').map((criterion) => criterion.id),
      });
    }
    const unmetCheckpoints = this.#checkpointStates(goal.id, content).filter((checkpoint) => checkpoint.required && !checkpoint.met);
    if (unmetCheckpoints.length) {
      fail('goals/checkpoint-unmet', 'every required checkpoint must be met before completion', 409, { checkpoints: unmetCheckpoints.map((checkpoint) => checkpoint.id) });
    }
    const incompletePredecessors = this.#dependencyViews(content).filter((dependency) => !dependency.completed);
    if (incompletePredecessors.length) {
      fail('goals/predecessor-incomplete', 'every predecessor goal must be completed before completion', 409, { dependencies: incompletePredecessors });
    }
    const approvalBlockers = this.#approvalPolicyBlockers(goal, content, 'complete', revision.content_hash);
    if (approvalBlockers.length) fail('goals/approval-required', 'completion approval is required', 409, { blockers: approvalBlockers });
    this.#assertCompletionEvidenceGate(goal, content, revision);
    const note = textField(input.note, 'note', { max: 2000 });
    const now = this.#nowIso();
    return this.#transaction(() => {
      this.db.prepare(`UPDATE goals SET state = 'completed', state_reason = ?, dispatch_frozen = 1, completed_at = ?, updated_at = ? WHERE id = ?`)
        .run(note, now, now, goal.id);
      this.#event(this.#row(goal.id), 'completed', { contentHash: revision.content_hash, percent: progress.percent, verifiedWeight: progress.verifiedWeight, totalWeight: progress.totalWeight, note }, actorId);
      return this.#view(this.#row(goal.id));
    });
  }

  /**
   * Read the persisted goal evidenceGate bundle. Never throws for a missing
   * row or a missing KV table; corrupt JSON and unreadable state are reported
   * so callers can fail closed.
   */
  #readEvidenceGateBundle(goalId) {
    try {
      return readGoalEvidenceGateBundle(this.db, goalId);
    } catch (error) {
      return { found: false, bundle: null, corrupt: false, unavailable: true, reason: String(error?.code ?? 'state-unreadable') };
    }
  }

  /** True when the goal is governed or an owner-sealed gate plan exists for it. */
  #evidenceGateApplies(goalId) {
    if (this.evidenceGatePolicy === 'governed') return true;
    return this.#readEvidenceGateBundle(goalId).found === true;
  }

  #assertCompletionEvidenceGate(goal, content, revision) {
    const loaded = this.#readEvidenceGateBundle(goal.id);
    if (this.evidenceGatePolicy !== 'governed' && !loaded.found && !loaded.corrupt && !loaded.unavailable) return;
    if (loaded.unavailable) {
      fail(GOAL_EVIDENCE_GATE_CODES.invalid, 'the goal evidence gate state could not be read', 503, { reason: loaded.reason ?? 'state-unreadable' });
    }
    if (loaded.corrupt) {
      fail(GOAL_EVIDENCE_GATE_CODES.invalid, 'the persisted goal evidence gate bundle is corrupt JSON', 409, { goalId: goal.id });
    }
    if (!loaded.found) {
      fail(GOAL_EVIDENCE_GATE_CODES.required, 'goal completion requires a passing independent evidence gate for the current revision; no sealed goal evidence gate bundle exists', 409, {
        goalId: goal.id, revision: goal.current_revision,
      });
    }
    // Defence in depth (governed only): refuse a completion whose latest
    // criterion verification was recorded by the same actor who authored the
    // evidence, even if those rows predate governed mode or were written around
    // verifyCriterion. Explicit compat mode keeps legacy behaviour.
    for (const criterion of this.evidenceGatePolicy === 'governed' ? content.acceptanceCriteria : []) {
      const hash = criterionHash(criterion);
      const verdict = this.db.prepare(`SELECT verdict, evidence_id, verified_by FROM goal_verifications
        WHERE goal_id = ? AND criterion_id = ? AND criterion_hash = ? ORDER BY rowid DESC LIMIT 1`).get(goal.id, criterion.id, hash) ?? null;
      if (!verdict) continue;
      const evidence = this.db.prepare('SELECT added_by FROM goal_evidence WHERE id = ? AND goal_id = ?').get(verdict.evidence_id, goal.id) ?? null;
      if (evidence && normalizeGoalEvidenceIdentity(verdict.verified_by) === normalizeGoalEvidenceIdentity(evidence.added_by)) {
        fail(GOAL_EVIDENCE_GATE_CODES.selfVerification, 'criterion verification must be recorded by an actor distinct from the evidence author', 409, {
          criterionId: criterion.id, evidenceId: verdict.evidence_id,
        });
      }
    }
    const result = evaluateGoalEvidenceGateForCompletion({
      bundle: loaded.bundle, goalId: goal.id, goalRevision: goal.current_revision,
      goalContentHash: revision.content_hash, acceptanceCriteria: content.acceptanceCriteria, now: this.#nowMs(),
    });
    if (!result.ok) fail(result.code, result.message, 409, result.details ?? {});
  }

  // ----- evidence / verification / checkpoints / approvals ----------------------------

  #assertWorkOpen(goal, action) {
    if (TERMINAL.has(goal.state)) fail('goals/invalid-transition', `cannot ${action} a goal in state ${goal.state}`, 409, { state: goal.state });
  }

  /** Append evidence (immutable). Optionally bound to a current criterion + hash. */
  addEvidence(input = {}) {
    const actorId = idField(input.actorId, 'actorId', { required: true, max: 200 });
    const goal = this.#requireGoal(input.goalId);
    this.#mutable(goal, actorId);
    this.#assertWorkOpen(goal, 'add evidence to');
    const { content } = this.#contentOf(goal);
    const kind = input.kind ?? 'manual';
    if (!GOAL_EVIDENCE_KINDS.includes(kind)) fail('goals/invalid-input', `kind must be one of ${GOAL_EVIDENCE_KINDS.join(', ')}`, 400, { field: 'kind' });
    const title = textField(input.title, 'title', { required: true, max: 300 });
    const locator = textField(input.locator, 'locator', { max: GOAL_MAX_EVIDENCE_TEXT });
    const summary = textField(input.summary, 'summary', { max: GOAL_MAX_EVIDENCE_TEXT });
    const digest = textField(input.digest, 'digest', { max: 200 });
    let criterionId = null;
    let criterionHashValue = null;
    if (input.criterionId != null) {
      criterionId = idField(input.criterionId, 'criterionId', { required: true, max: 120 });
      const criterion = content.acceptanceCriteria.find((item) => item.id === criterionId);
      if (!criterion) fail('goals/unknown-criterion', 'criterion is not part of the current revision', 400, { criterionId });
      criterionHashValue = criterionHash(criterion);
    }
    const id = this.#newId('gevid');
    const now = this.#nowIso();
    return this.#transaction(() => {
      this.db.prepare(`INSERT INTO goal_evidence (id, goal_id, revision_number, criterion_id, criterion_hash, kind, title, locator, summary, digest, added_by, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(id, goal.id, goal.current_revision, criterionId, criterionHashValue, kind, title, locator, summary, digest, actorId, now);
      this.#event(goal, 'evidence_added', { evidenceId: id, criterionId, kind, title, digest }, actorId);
      return {
        id, goalId: goal.id, revisionNumber: goal.current_revision, criterionId, criterionHash: criterionHashValue,
        kind, title, locator, summary, digest, addedBy: actorId, createdAt: now,
      };
    });
  }

  /**
   * Record a verified|rejected verdict for a criterion. The evidence must belong to the
   * same goal AND the exact current criterion hash; a rewritten criterion can never
   * inherit stale evidence.
   */
  verifyCriterion(input = {}) {
    const actorId = idField(input.actorId, 'actorId', { required: true, max: 200 });
    const goal = this.#requireGoal(input.goalId);
    this.#mutable(goal, actorId);
    this.#assertWorkOpen(goal, 'verify a criterion of');
    const criterionId = idField(input.criterionId, 'criterionId', { required: true, max: 120 });
    const evidenceId = idField(input.evidenceId, 'evidenceId', { required: true, max: 120 });
    const verdict = input.verdict ?? 'verified';
    if (!['verified', 'rejected'].includes(verdict)) fail('goals/invalid-input', 'verdict must be verified or rejected', 400, { field: 'verdict' });
    const note = textField(input.note, 'note', { max: 2000 });
    const { content } = this.#contentOf(goal);
    const criterion = content.acceptanceCriteria.find((item) => item.id === criterionId);
    if (!criterion) fail('goals/unknown-criterion', 'criterion is not part of the current revision', 400, { criterionId });
    const hash = criterionHash(criterion);
    const evidence = this.db.prepare('SELECT * FROM goal_evidence WHERE id = ? AND goal_id = ?').get(evidenceId, goal.id) ?? null;
    if (!evidence) fail('goals/evidence-not-found', 'evidence not found for this goal', 400, { evidenceId });
    if (evidence.criterion_id !== criterionId || evidence.criterion_hash !== hash) {
      fail('goals/evidence-mismatch', 'evidence is bound to a different criterion or an older criterion revision', 409, { criterionId, evidenceId });
    }
    // IMM-02: an evidence author/implementer cannot verify their own evidence.
    // Governed mode always applies; compat mode applies once an owner-sealed
    // goal evidence gate plan exists for the goal.
    if (this.#evidenceGateApplies(goal.id) && normalizeGoalEvidenceIdentity(evidence.added_by) === normalizeGoalEvidenceIdentity(actorId)) {
      fail(GOAL_EVIDENCE_GATE_CODES.selfVerification, 'a criterion cannot be verified by the same actor who authored the evidence; an independent verifier is required', 409, {
        criterionId, evidenceId,
      });
    }
    const id = this.#newId('gver');
    const now = this.#nowIso();
    return this.#transaction(() => {
      this.db.prepare(`INSERT INTO goal_verifications (id, goal_id, criterion_id, criterion_hash, revision_number, verdict, evidence_id, verified_by, note, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(id, goal.id, criterionId, hash, goal.current_revision, verdict, evidenceId, actorId, note, now);
      this.#event(goal, verdict === 'verified' ? 'criterion_verified' : 'criterion_rejected', { verificationId: id, criterionId, evidenceId, verdict, note }, actorId);
      return this.#view(this.#row(goal.id));
    });
  }

  /** Mark a checkpoint met (bound to the current checkpoint definition hash). */
  meetCheckpoint(input = {}) {
    const actorId = idField(input.actorId, 'actorId', { required: true, max: 200 });
    const goal = this.#requireGoal(input.goalId);
    this.#mutable(goal, actorId);
    this.#assertWorkOpen(goal, 'meet a checkpoint of');
    const checkpointId = idField(input.checkpointId, 'checkpointId', { required: true, max: 120 });
    const { content } = this.#contentOf(goal);
    const checkpoint = content.checkpoints.find((item) => item.id === checkpointId);
    if (!checkpoint) fail('goals/unknown-checkpoint', 'checkpoint is not part of the current revision', 400, { checkpointId });
    const hash = checkpointHash(checkpoint);
    if (this.#checkpointStates(goal.id, content).find((item) => item.id === checkpointId)?.met) return this.#view(goal);
    let evidenceId = null;
    if (input.evidenceId != null) {
      evidenceId = idField(input.evidenceId, 'evidenceId', { required: true, max: 120 });
      if (!this.db.prepare('SELECT id FROM goal_evidence WHERE id = ? AND goal_id = ?').get(evidenceId, goal.id)) {
        fail('goals/evidence-not-found', 'evidence not found for this goal', 400, { evidenceId });
      }
    }
    const note = textField(input.note, 'note', { max: 2000 });
    const now = this.#nowIso();
    return this.#transaction(() => {
      this.db.prepare(`INSERT INTO goal_checkpoint_events (id, goal_id, checkpoint_id, checkpoint_hash, revision_number, evidence_id, note, actor_user_id, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(this.#newId('gcp'), goal.id, checkpointId, hash, goal.current_revision, evidenceId, note, actorId, now);
      this.#event(goal, 'checkpoint_met', { checkpointId, checkpointHash: hash, evidenceId, note }, actorId);
      return this.#view(this.#row(goal.id));
    });
  }

  /** Approve or reject a gated scope for the current revision (designated approvers or owner). */
  approve(input = {}) {
    const actorId = idField(input.actorId, 'actorId', { required: true, max: 200 });
    const goal = this.#requireGoal(input.goalId);
    this.#accessible(goal, actorId);
    this.#assertWorkOpen(goal, 'approve');
    const scope = input.scope;
    if (!GOAL_APPROVAL_SCOPES.includes(scope)) fail('goals/invalid-input', `scope must be one of ${GOAL_APPROVAL_SCOPES.join(', ')}`, 400, { field: 'scope' });
    const decision = input.decision ?? 'approved';
    if (!['approved', 'rejected'].includes(decision)) fail('goals/invalid-input', 'decision must be approved or rejected', 400, { field: 'decision' });
    const note = textField(input.note, 'note', { max: 2000 });
    const { revision, content } = this.#contentOf(goal);
    const policy = content.approvalPolicy;
    if (policy.mode === 'auto') fail('goals/approval-not-required', 'this goal policy does not require approvals', 409);
    if (!policy.requiredFor.includes(scope)) fail('goals/invalid-input', `approval scope ${scope} is not required by this goal policy`, 400, { field: 'scope' });
    const eligible = goal.owner_user_id === actorId || (policy.mode === 'designated' && policy.approvers.includes(actorId));
    if (!eligible) fail('goals/forbidden', 'actor is not an eligible approver for this goal', 403, { goalId: goal.id });
    if (!this.#membership(actorId, goal.workspace_id, goal.project_id ?? null)) fail('goals/not-found', 'goal not found', 404, { goalId: goal.id });
    const id = this.#newId('gapr');
    const now = this.#nowIso();
    return this.#transaction(() => {
      this.db.prepare(`INSERT INTO goal_approvals (id, goal_id, revision_number, revision_hash, scope, approver_user_id, decision, note, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, goal.id, goal.current_revision, revision.content_hash, scope, actorId, decision, note, now);
      this.#event(goal, `approval_${decision}`, { approvalId: id, scope, decision, note, revisionHash: revision.content_hash }, actorId);
      return this.#view(this.#row(goal.id));
    });
  }

  /** Accept a delivered result key (immutable). Repeat calls with the same key are idempotent. */
  acceptResult(input = {}) {
    const actorId = idField(input.actorId, 'actorId', { required: true, max: 200 });
    const goal = this.#requireGoal(input.goalId);
    this.#mutable(goal, actorId);
    this.#assertWorkOpen(goal, 'accept a result for');
    const resultKey = textField(input.resultKey, 'resultKey', { required: true, max: 200 });
    const summary = textField(input.summary, 'summary', { max: 2000 });
    let evidenceId = null;
    if (input.evidenceId != null) {
      evidenceId = idField(input.evidenceId, 'evidenceId', { required: true, max: 120 });
      if (!this.db.prepare('SELECT id FROM goal_evidence WHERE id = ? AND goal_id = ?').get(evidenceId, goal.id)) {
        fail('goals/evidence-not-found', 'evidence not found for this goal', 400, { evidenceId });
      }
    }
    const existing = this.db.prepare('SELECT * FROM goal_accepted_results WHERE goal_id = ? AND result_key = ?').get(goal.id, resultKey);
    if (existing) return this.#acceptedResultView(existing, true);
    const id = this.#newId('gres');
    const now = this.#nowIso();
    return this.#transaction(() => {
      this.db.prepare(`INSERT INTO goal_accepted_results (id, goal_id, result_key, summary, evidence_id, accepted_by, accepted_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)`).run(id, goal.id, resultKey, summary, evidenceId, actorId, now);
      this.#event(goal, 'result_accepted', { resultId: id, resultKey, evidenceId }, actorId);
      return this.#acceptedResultView(this.db.prepare('SELECT * FROM goal_accepted_results WHERE id = ?').get(id), false);
    });
  }

  #acceptedResultView(row, duplicate) {
    return {
      id: row.id, goalId: row.goal_id, resultKey: row.result_key, summary: row.summary, evidenceId: row.evidence_id,
      acceptedBy: row.accepted_by, acceptedAt: row.accepted_at, duplicate,
    };
  }

  /** Record budget usage in the append-only ledger; over-budget usage is rejected. */
  recordUsage(input = {}) {
    const actorId = idField(input.actorId, 'actorId', { required: true, max: 200 });
    const goal = this.#requireGoal(input.goalId);
    this.#mutable(goal, actorId);
    this.#assertWorkOpen(goal, 'record usage for');
    if (goal.state === 'draft') fail('goals/invalid-transition', 'a draft goal has no usage to record', 409);
    const amountUsd = input.amountUsd;
    if (typeof amountUsd !== 'number' || !Number.isFinite(amountUsd) || amountUsd <= 0 || amountUsd > 1e12) {
      fail('goals/invalid-input', 'amountUsd must be a finite positive number', 400, { field: 'amountUsd' });
    }
    const amount = Math.round(amountUsd * 1e6) / 1e6;
    const note = textField(input.note, 'note', { max: 1000 });
    const idempotencyKey = textField(input.idempotencyKey, 'idempotencyKey', { max: 200 });
    if (idempotencyKey) {
      const existing = this.db.prepare('SELECT * FROM goal_usage WHERE goal_id = ? AND idempotency_key = ?').get(goal.id, idempotencyKey);
      if (existing) return { duplicate: true, usage: this.#usageView(existing), budget: this.#budgetView(goal, this.#contentOf(goal).content) };
    }
    const { content } = this.#contentOf(goal);
    if (goal.budget_spent_usd + amount > content.budget.limitUsd + 1e-9) {
      fail('goals/budget-exceeded', 'recording this usage would exceed the goal budget', 409, {
        limitUsd: content.budget.limitUsd, spentUsd: goal.budget_spent_usd, amountUsd: amount,
      });
    }
    const id = this.#newId('guse');
    const now = this.#nowIso();
    const spent = Math.round((goal.budget_spent_usd + amount) * 1e6) / 1e6;
    return this.#transaction(() => {
      this.db.prepare('INSERT INTO goal_usage (id, goal_id, amount_usd, note, idempotency_key, recorded_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(id, goal.id, amount, note, idempotencyKey, actorId, now);
      this.db.prepare('UPDATE goals SET budget_spent_usd = ?, updated_at = ? WHERE id = ?').run(spent, now, goal.id);
      this.#event(this.#row(goal.id), 'usage_recorded', { usageId: id, amountUsd: amount, note, idempotencyKey }, actorId);
      return {
        duplicate: false,
        usage: { id, goalId: goal.id, amountUsd: amount, note, idempotencyKey, recordedBy: actorId, createdAt: now },
        budget: this.#budgetView(this.#row(goal.id), content),
      };
    });
  }

  #usageView(row) {
    return { id: row.id, goalId: row.goal_id, amountUsd: row.amount_usd, note: row.note, idempotencyKey: row.idempotency_key, recordedBy: row.recorded_by, createdAt: row.created_at };
  }

  #budgetView(goal, content) {
    return {
      currency: content.budget.currency, limitUsd: content.budget.limitUsd, spentUsd: goal.budget_spent_usd,
      remainingUsd: Math.max(0, Math.round((content.budget.limitUsd - goal.budget_spent_usd) * 1e6) / 1e6),
      exhausted: content.budget.limitUsd > 0 && goal.budget_spent_usd >= content.budget.limitUsd,
    };
  }

  // ----- attachments -----------------------------------------------------------------

  /** Attach a goal to a prompt run and/or conversation in the same workspace. */
  attach(input = {}) {
    const actorId = idField(input.actorId, 'actorId', { required: true, max: 200 });
    const goal = this.#requireGoal(input.goalId);
    this.#mutable(goal, actorId);
    if (goal.state === 'deleted') fail('goals/invalid-transition', 'a deleted goal cannot be attached', 409);
    const promptRunId = input.promptRunId == null ? null : idField(input.promptRunId, 'promptRunId', { required: true, max: 200 });
    const conversationId = input.conversationId == null ? null : idField(input.conversationId, 'conversationId', { required: true, max: 200 });
    if (!promptRunId && !conversationId) fail('goals/invalid-input', 'promptRunId or conversationId is required', 400);
    if (promptRunId) {
      const prompt = this.#promptForWorkspace(promptRunId, goal.workspace_id);
      if (conversationId && prompt.conversation_id !== conversationId) {
        fail('goals/invalid-input', 'conversationId does not match the prompt conversation', 400, { field: 'conversationId' });
      }
    }
    if (conversationId) this.#conversationForWorkspace(conversationId, goal.workspace_id);
    const existing = this.db.prepare(`SELECT * FROM goal_attachments WHERE goal_id = ? AND detached_at IS NULL
      AND ((prompt_run_id IS NOT NULL AND prompt_run_id = ?) OR (conversation_id IS NOT NULL AND conversation_id = ?))`)
      .get(goal.id, promptRunId, conversationId);
    if (existing) return { ...this.#attachmentView(existing), duplicate: true };
    const id = this.#newId('gatt');
    const now = this.#nowIso();
    return this.#transaction(() => {
      this.db.prepare(`INSERT INTO goal_attachments (id, goal_id, prompt_run_id, conversation_id, attached_by, attached_at)
        VALUES (?, ?, ?, ?, ?, ?)`).run(id, goal.id, promptRunId, conversationId, actorId, now);
      this.#event(goal, 'attached', { attachmentId: id, promptRunId, conversationId }, actorId);
      return { ...this.#attachmentView(this.db.prepare('SELECT * FROM goal_attachments WHERE id = ?').get(id)), duplicate: false };
    });
  }

  #attachmentView(row) {
    return {
      id: row.id, goalId: row.goal_id, promptRunId: row.prompt_run_id, conversationId: row.conversation_id,
      attachedBy: row.attached_by, attachedAt: row.attached_at, detachedBy: row.detached_by,
      detachedAt: row.detached_at, detachReason: row.detach_reason,
    };
  }

  /** Detach from a prompt/conversation without changing the goal's lifecycle state. */
  detach(input = {}) {
    const actorId = idField(input.actorId, 'actorId', { required: true, max: 200 });
    const goal = this.#requireGoal(input.goalId);
    this.#mutable(goal, actorId);
    const attachmentId = input.attachmentId == null ? null : idField(input.attachmentId, 'attachmentId', { required: true, max: 120 });
    const promptRunId = input.promptRunId == null ? null : idField(input.promptRunId, 'promptRunId', { required: true, max: 200 });
    const conversationId = input.conversationId == null ? null : idField(input.conversationId, 'conversationId', { required: true, max: 200 });
    if (!attachmentId && !promptRunId && !conversationId) fail('goals/invalid-input', 'attachmentId, promptRunId or conversationId is required', 400);
    const rows = this.db.prepare('SELECT * FROM goal_attachments WHERE goal_id = ? AND detached_at IS NULL ORDER BY rowid ASC').all(goal.id);
    const matches = rows.filter((row) => (attachmentId ? row.id === attachmentId : true)
      && (promptRunId ? row.prompt_run_id === promptRunId : true)
      && (conversationId ? row.conversation_id === conversationId : true));
    if (!matches.length) fail('goals/attachment-not-found', 'active goal attachment not found', 404, { goalId: goal.id });
    const reason = textField(input.reason, 'reason', { max: 1000 });
    const now = this.#nowIso();
    return this.#transaction(() => {
      for (const row of matches) {
        this.db.prepare('UPDATE goal_attachments SET detached_by = ?, detached_at = ?, detach_reason = ? WHERE id = ? AND detached_at IS NULL')
          .run(actorId, now, reason, row.id);
      }
      this.#event(goal, 'detached', { attachmentIds: matches.map((row) => row.id), promptRunId, conversationId, reason }, actorId);
      return matches.map((row) => this.#attachmentView(this.db.prepare('SELECT * FROM goal_attachments WHERE id = ?').get(row.id)));
    });
  }

  // ----- archive / restore / delete --------------------------------------------------

  /** Archive: keeps the goal and its prompt attachments, freezes dispatch. */
  archive(input = {}) {
    const actorId = idField(input.actorId, 'actorId', { required: true, max: 200 });
    const goal = this.#requireGoal(input.goalId);
    this.#mutable(goal, actorId);
    if (goal.state === 'archived') return this.#view(goal);
    if (goal.state === 'deleted') fail('goals/invalid-transition', 'a deleted goal cannot be archived; restore it first', 409);
    const reason = textField(input.reason, 'reason', { max: 2000 });
    const now = this.#nowIso();
    return this.#transaction(() => {
      this.db.prepare(`UPDATE goals SET state = 'archived', state_reason = ?, dispatch_frozen = 1, archived_at = ?, updated_at = ? WHERE id = ?`)
        .run(reason, now, now, goal.id);
      this.#event(this.#row(goal.id), 'archived', { fromState: goal.state, reason }, actorId);
      return this.#view(this.#row(goal.id));
    });
  }

  /**
   * Restore an archived or deleted goal. Always returns in Paused with dispatch frozen:
   * restoring never auto-restarts; a fresh resume preflight (or activation) is required.
   */
  restore(input = {}) {
    const actorId = idField(input.actorId, 'actorId', { required: true, max: 200 });
    const goal = this.#requireGoal(input.goalId);
    this.#mutable(goal, actorId);
    if (!['archived', 'deleted'].includes(goal.state)) fail('goals/invalid-transition', `only an archived or deleted goal can be restored (state ${goal.state})`, 409, { state: goal.state });
    const now = this.#nowIso();
    return this.#transaction(() => {
      this.db.prepare(`UPDATE goals SET state = 'paused', paused_at = ?, state_reason = NULL, dispatch_frozen = 1,
          archived_at = NULL, deleted_at = NULL, deleted_by = NULL, delete_reason = NULL, updated_at = ? WHERE id = ?`).run(now, now, goal.id);
      this.#event(this.#row(goal.id), 'restored', { fromState: goal.state, resetTo: 'paused' }, actorId);
      return this.#view(this.#row(goal.id));
    });
  }

  /**
   * Soft delete (default and only mode): sets Deleted, freezes dispatch, detaches active
   * prompt attachments, and preserves the row, revisions, evidence and audit forever.
   * It never auto-restarts; restore() comes back Paused.
   */
  delete(input = {}) {
    const actorId = idField(input.actorId, 'actorId', { required: true, max: 200 });
    const goal = this.#requireGoal(input.goalId);
    this.#mutable(goal, actorId);
    if (input.hard === true || input.mode === 'hard' || input.mode === 'purge') {
      fail('goals/hard-delete-forbidden', 'hard delete is not supported: goal history and evidence are preserved', 400);
    }
    if (goal.state === 'deleted') return this.#view(goal);
    const reason = textField(input.reason, 'reason', { max: 2000 });
    const now = this.#nowIso();
    return this.#transaction(() => {
      const attachments = this.db.prepare('SELECT id FROM goal_attachments WHERE goal_id = ? AND detached_at IS NULL').all(goal.id);
      for (const attachment of attachments) {
        this.db.prepare("UPDATE goal_attachments SET detached_by = ?, detached_at = ?, detach_reason = 'goal_deleted' WHERE id = ? AND detached_at IS NULL").run(actorId, now, attachment.id);
      }
      this.db.prepare(`UPDATE goals SET state = 'deleted', state_reason = ?, dispatch_frozen = 1, deleted_at = ?, deleted_by = ?, delete_reason = ?, updated_at = ? WHERE id = ?`)
        .run(reason, now, actorId, reason, now, goal.id);
      this.#event(this.#row(goal.id), 'deleted', { fromState: goal.state, reason, detachedAttachmentIds: attachments.map((row) => row.id) }, actorId);
      return this.#view(this.#row(goal.id));
    });
  }

  // ----- dispatch helpers ------------------------------------------------------------

  #dispatchInputs(input) {
    const actorId = idField(input.actorId, 'actorId', { required: true, max: 200 });
    const goal = this.#requireGoal(input.goalId);
    this.#mutable(goal, actorId);
    const kind = input.kind ?? 'dispatch';
    if (!GOAL_DISPATCH_KINDS.includes(kind)) fail('goals/invalid-input', `kind must be one of ${GOAL_DISPATCH_KINDS.join(', ')}`, 400, { field: 'kind' });
    const resultKey = input.resultKey == null ? null : textField(input.resultKey, 'resultKey', { required: true, max: 200 });
    const promptRunId = input.promptRunId == null ? null : idField(input.promptRunId, 'promptRunId', { required: true, max: 200 });
    if (promptRunId) this.#promptForWorkspace(promptRunId, goal.workspace_id);
    const { revision, content } = this.#contentOf(goal);
    return { actorId, goal, kind, resultKey, promptRunId, revision, content };
  }

  /** Pure check: may this goal dispatch/schedule/retry work right now? */
  checkDispatch(input = {}) {
    const { goal, kind, resultKey, promptRunId, revision, content } = this.#dispatchInputs(input);
    const reasons = this.#dispatchBlockers(goal, content, revision.content_hash, { resultKey });
    return {
      allowed: reasons.length === 0, reasons, goalId: goal.id, kind, resultKey, promptRunId,
      state: goal.state, dispatchFrozen: Boolean(goal.dispatch_frozen),
      roundsUsed: goal.rounds_used, maxRounds: content.maxRounds,
      roundsRemaining: Math.max(0, content.maxRounds - goal.rounds_used),
    };
  }

  /**
   * Consume one bounded dispatch slot and record the claim. Refuses while Pausing or
   * Paused (and every other non-active state), after the round bound, when a required
   * approval is missing, and for a resultKey that was already accepted (no repeat).
   */
  claimDispatch(input = {}) {
    const { actorId, goal, kind, resultKey, promptRunId, revision, content } = this.#dispatchInputs(input);
    const reasons = this.#dispatchBlockers(goal, content, revision.content_hash, { resultKey });
    if (reasons.length) {
      this.#event(goal, 'dispatch_blocked', { kind, resultKey, promptRunId, reasons: reasons.map((reason) => reason.code) }, actorId);
      fail('goals/dispatch-blocked', 'goal dispatch is blocked', 409, { reasons, state: goal.state, dispatchFrozen: Boolean(goal.dispatch_frozen) });
    }
    const now = this.#nowIso();
    const round = goal.rounds_used + 1;
    return this.#transaction(() => {
      this.db.prepare('UPDATE goals SET rounds_used = ?, updated_at = ? WHERE id = ?').run(round, now, goal.id);
      const claimId = this.#event(this.#row(goal.id), 'dispatch_claimed', { kind, resultKey, promptRunId, round, maxRounds: content.maxRounds }, actorId);
      return {
        claimed: true, claimId, goalId: goal.id, kind, resultKey, promptRunId, round,
        maxRounds: content.maxRounds, roundsRemaining: Math.max(0, content.maxRounds - round),
      };
    });
  }

  /** Evaluate a model/cost candidate against the goal's model policy. */
  checkModelPolicy(input = {}) {
    const actorId = idField(input.actorId, 'actorId', { required: true, max: 200 });
    const goal = this.#requireGoal(input.goalId);
    this.#accessible(goal, actorId);
    const { content } = this.#contentOf(goal);
    const policy = content.modelPolicy;
    const model = textField(input.model, 'model', { required: true, max: 200 });
    const local = input.local === true;
    const costUsd = input.costUsd ?? 0;
    if (typeof costUsd !== 'number' || !Number.isFinite(costUsd) || costUsd < 0) {
      fail('goals/invalid-input', 'costUsd must be a non-negative number', 400, { field: 'costUsd' });
    }
    const violations = [];
    if (policy.allowed.length && !policy.allowed.includes(model)) violations.push({ code: 'model_not_allowed', message: `${model} is not in the goal model allow-list` });
    if (policy.denied.includes(model)) violations.push({ code: 'model_denied', message: `${model} is denied by the goal model policy` });
    if (policy.requireLocal && !local) violations.push({ code: 'local_model_required', message: 'the goal model policy requires a local model' });
    if (costUsd > policy.maxCostUsdPerRun) violations.push({ code: 'run_cost_exceeds_policy', message: `cost ${costUsd} exceeds maxCostUsdPerRun ${policy.maxCostUsdPerRun}`, costUsd, maxCostUsdPerRun: policy.maxCostUsdPerRun });
    return { allowed: violations.length === 0, violations, goalId: goal.id, model, local, costUsd, policy };
  }

  // ----- audit / proof / integrity ---------------------------------------------------

  /** Full history: immutable revisions (with content) and the chronological event trail. */
  history(input = {}) {
    const actorId = idField(input.actorId, 'actorId', { required: true, max: 200 });
    const goal = this.#requireGoal(input.goalId);
    this.#accessible(goal, actorId);
    const revisions = this.#revisionsOf(goal.id).map((row) => ({
      id: row.id, version: row.version, prevHash: row.prev_hash ?? null, contentHash: row.content_hash,
      changeSummary: row.change_summary ?? null, createdBy: row.created_by, createdAt: row.created_at,
      content: JSON.parse(row.content_json),
    }));
    const events = this.db.prepare('SELECT * FROM goal_events WHERE goal_id = ? ORDER BY rowid ASC').all(goal.id).map((row) => ({
      id: row.id, type: row.type, actorUserId: row.actor_user_id, revisionNumber: row.revision_number,
      detail: JSON.parse(row.detail_json), createdAt: row.created_at,
    }));
    return { goalId: goal.id, revisions, events };
  }

  /** Proof view: criteria verdicts plus the full immutable evidence/verification trail. */
  proof(input = {}) {
    const actorId = idField(input.actorId, 'actorId', { required: true, max: 200 });
    const goal = this.#requireGoal(input.goalId);
    this.#accessible(goal, actorId);
    const { revision, content } = this.#contentOf(goal);
    const progress = this.#computeProgress(goal.id, content);
    const evidence = this.#evidenceViews(goal.id);
    const verifications = this.db.prepare('SELECT * FROM goal_verifications WHERE goal_id = ? ORDER BY rowid ASC').all(goal.id).map((row) => ({
      id: row.id, criterionId: row.criterion_id, criterionHash: row.criterion_hash, revisionNumber: row.revision_number,
      verdict: row.verdict, evidenceId: row.evidence_id, verifiedBy: row.verified_by, note: row.note, createdAt: row.created_at,
    }));
    const checkpointEvents = this.db.prepare('SELECT * FROM goal_checkpoint_events WHERE goal_id = ? ORDER BY rowid ASC').all(goal.id).map((row) => ({
      id: row.id, checkpointId: row.checkpoint_id, checkpointHash: row.checkpoint_hash, revisionNumber: row.revision_number,
      evidenceId: row.evidence_id, note: row.note, actorUserId: row.actor_user_id, createdAt: row.created_at,
    }));
    const approvalEpoch = this.#approvalEpoch();
    const approvals = this.db.prepare('SELECT rowid AS approval_rowid, * FROM goal_approvals WHERE goal_id = ? ORDER BY rowid ASC').all(goal.id).map((row) => ({
      id: row.id, revisionNumber: row.revision_number, revisionHash: row.revision_hash, scope: row.scope,
      approverUserId: row.approver_user_id, decision: row.decision, note: row.note, createdAt: row.created_at,
      eligible: Number(row.approval_rowid) > approvalEpoch,
    }));
    return {
      goalId: goal.id, state: goal.state, isDone: isGoalDone(goal.state), revisionNumber: revision.version,
      contentHash: revision.content_hash, approvalEpoch, generatedAt: this.#nowIso(),
      progress: { assessing: progress.assessing, percent: progress.percent, verifiedWeight: progress.verifiedWeight, totalWeight: progress.totalWeight },
      criteria: progress.criteria.map((criterion) => ({
        ...criterion,
        evidence: evidence.filter((item) => item.criterionId === criterion.id && item.criterionHash === criterion.criterionHash),
        verifications: verifications.filter((item) => item.criterionId === criterion.id),
      })),
      evidence, verifications, checkpoints: this.#checkpointStates(goal.id, content), checkpointEvents,
      approvals, acceptedResults: this.#acceptedResultViews(goal.id),
    };
  }

  /**
   * Recompute the revision hash chain and the goals-row projection. Detects tampering
   * that bypassed the append-only triggers (e.g. dropped triggers / hand edits).
   */
  verifyIntegrity(input = {}) {
    const actorId = idField(input.actorId, 'actorId', { required: true, max: 200 });
    const goal = this.#requireGoal(input.goalId);
    this.#accessible(goal, actorId);
    const errors = [];
    const revisions = this.#revisionsOf(goal.id);
    if (!revisions.length) errors.push({ code: 'goals/integrity', message: 'goal has no revisions' });
    let previousHash = null;
    let lastContent = null;
    revisions.forEach((revision, index) => {
      if (revision.version !== index + 1) errors.push({ code: 'goals/integrity-revision-gap', message: `revision sequence gap at ${revision.version}` });
      if ((revision.prev_hash ?? null) !== previousHash) errors.push({ code: 'goals/integrity-prev-hash', message: `revision ${revision.version} prev_hash does not chain`, version: revision.version });
      let parsed = null;
      try { parsed = JSON.parse(revision.content_json); } catch { errors.push({ code: 'goals/integrity-json', message: `revision ${revision.version} is not valid JSON`, version: revision.version }); }
      if (parsed !== null) {
        const recomputed = goalContentHash(parsed);
        if (recomputed !== revision.content_hash) errors.push({ code: 'goals/integrity-content-hash', message: `revision ${revision.version} content hash does not match`, version: revision.version });
        if (sha256(canonicalJson(parsed)) !== revision.content_hash) errors.push({ code: 'goals/integrity-canonical', message: `revision ${revision.version} is not canonical JSON`, version: revision.version });
        lastContent = parsed;
      }
      previousHash = revision.content_hash;
    });
    if (goal.current_revision !== revisions.length) errors.push({ code: 'goals/integrity-current-revision', message: 'goals.current_revision does not point at the latest revision', currentRevision: goal.current_revision, revisions: revisions.length });
    if (lastContent) {
      const projection = {
        title: goal.title, priority: goal.priority, deadline_at: goal.deadline_at, budget_limit_usd: goal.budget_limit_usd,
        project_id: goal.project_id, mission_id: goal.mission_id, max_rounds: goal.max_rounds,
      };
      const expected = {
        title: lastContent.title, priority: lastContent.priority, deadline_at: lastContent.deadlineAt,
        budget_limit_usd: lastContent.budget.limitUsd, project_id: lastContent.projectId,
        mission_id: lastContent.missionId, max_rounds: lastContent.maxRounds,
      };
      for (const key of Object.keys(expected)) {
        if ((projection[key] ?? null) !== (expected[key] ?? null)) errors.push({ code: 'goals/integrity-projection', message: `goals.${key} does not match the current revision`, field: key });
      }
      const dependencyRows = this.db.prepare('SELECT depends_on_goal_id FROM goal_dependencies WHERE goal_id = ? ORDER BY depends_on_goal_id ASC').all(goal.id).map((row) => row.depends_on_goal_id);
      const expectedDependencies = [...lastContent.dependencies].sort();
      if (canonicalJson(dependencyRows) !== canonicalJson(expectedDependencies)) errors.push({ code: 'goals/integrity-dependencies', message: 'goal_dependencies does not match the current revision' });
    }
    return { goalId: goal.id, ok: errors.length === 0, errors, revisionCount: revisions.length, currentRevision: goal.current_revision };
  }
}
