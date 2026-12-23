// V7.1 P0-09 — pure deterministic stop / pause / drain / cancel / emergency controller.
//
// This module is a PURE CORE: it has no filesystem, network, timer, process or randomness
// dependency. It imports only node:crypto for a deterministic resume-token digest.
//
// It owns no scheduler, no queue and no worker. It is the decision + bookkeeping ledger:
//
//   * `requestStop({ kind, scope, actor, reason, deadlineMs? })`
//       pause      -> block NEW admission in scope; active work keeps running (no signal)
//       drain      -> block NEW admission in scope; wait for active work to finish (no signal)
//       cancel     -> block NEW admission + send a cooperative cancel request to active tasks
//       emergency  -> GLOBAL: block admission everywhere, supersede every active barrier,
//                     send a cooperative cancel request to EVERY active task
//   * `admitClaim(...)` -> `{ admitted:false, code:'stop/claim-revoked' }` for a new claim OR a
//       retry while a barrier covers the claim scope. No claim/retry slips past a persisted
//       barrier.
//   * `recordAck(...)` -> per task/worker acknowledgement classification:
//       pending | acknowledged | unsupported | still_running | unknown (timeout)
//   * `recordEffect(...)` / `reconcileEffect(...)` -> side-effect ledger:
//       none | completed (irreversible, never reversed) | pending | unknown
//     pending/unknown effects are UNRESOLVED and block `stopped` and resume.
//   * `sweepTimeouts()` -> pending signals past their deadline become `timed_out`
//       (classified unknown) so a caller can render "still unconfirmed" honestly.
//   * `getView()` -> derived display state. `stopped` is TRUE ONLY when the barrier is a
//       drain/cancel/emergency AND no active task in scope AND no unresolved effect remains.
//       `label: 'Stopped'` is therefore never rendered while effects are unresolved.
//   * `previewResume()` -> non-mutating safe-resume preview: blockers, required explicit
//       confirmation, fresh reauthorization binding digest, irreversible effects (not reversed).
//   * `resume({ confirm:true, reauthorization })` -> releases the barrier. Requires the exact
//       current preview token (stale previews fail), a reauthorization granted after the stop,
//       no blockers (reconciliation), and never restarts cancelled work.
//   * repeated `requestStop` for an already-covered scope is idempotent: no new barrier, no new
//       signal. A stronger request on the same scope supersedes the weaker barrier.
//
// DURABILITY ORDERING (guaranteed, synchronous):
//     persist(snapshot of barrier, signals not yet emitted)
//         -> ONLY THEN deliverSignal(signal) for each task/worker
//             -> persist(snapshot with emittedAt)
//   If `persist` throws: state is unchanged and no signal is delivered. Retry `requestStop` (or
//   `deliverPendingSignals` after restoring a snapshot). If `deliverSignal` throws: the signal
//   stays un-emitted with a `deliveryError` and `deliverPendingSignals` retries the SAME signal id.
//
// NO OS PROCESSES ARE KILLED: signals are cooperative and addressed only by `workerId` of a
// registered task. There is no pid, no child_process import and no "kill" capability.
//
// Clock: `options.clock` MUST be injected and return a finite number of milliseconds (the only
// time source). Every timestamp is derived from it.

import { createHash } from 'node:crypto';

export const STOP_CONTROL_SCHEMA = 'shall.stopControl.state.v1';
export const STOP_CONTROL_VERSION = 1;
export const STOP_CONTROL_VIEW_SCHEMA = 'shall.stopControl.view.v1';
export const STOP_CONTROL_PREVIEW_SCHEMA = 'shall.stopControl.resumePreview.v1';

export const STOP_KINDS = Object.freeze(['pause', 'drain', 'cancel', 'emergency']);
export const STOP_KIND_STRENGTH = Object.freeze({ pause: 1, drain: 2, cancel: 3, emergency: 4 });
export const STOP_SCOPE_TYPES = Object.freeze(['global', 'account', 'workspace', 'project', 'agent', 'task']);
export const STOP_ACK_STATES = Object.freeze([
  'pending', 'acknowledged', 'unsupported', 'still_running', 'timed_out', 'unknown', 'none',
]);
export const STOP_ACK_INPUT_STATES = Object.freeze(['acknowledged', 'unsupported', 'still_running', 'unknown']);
export const STOP_TASK_OUTCOMES = Object.freeze(['completed', 'failed', 'cancelled']);
export const STOP_TASK_STATUSES = Object.freeze(['active', 'completed', 'failed', 'cancelled']);
export const EFFECT_CLASSIFICATIONS = Object.freeze(['none', 'completed', 'pending', 'unknown']);
export const EFFECT_RECONCILIATION_OUTCOMES = Object.freeze(['applied', 'not_applied', 'compensated']);
export const STOP_DISPLAY_STATES = Object.freeze(['active', 'paused', 'draining', 'stopping', 'reconciling', 'stopped']);

/** Frozen, explicit capability statement of the pure core. */
export const STOP_CONTROL_CAPABILITIES = Object.freeze({
  killsProcesses: false,
  signalsOsProcesses: false,
  sendsWorkerSignals: true,
  requiresWorkerAck: true,
  requiresPersistBeforeSignals: true,
  reversesCompletedEffects: false,
  restartsCancelledWork: false,
});

export const DEFAULT_ACK_TIMEOUT_MS = 30_000;
const MAX_TEXT = 2_000;
const MAX_ID = 240;
const SCOPE_FIELD_BY_TYPE = Object.freeze({
  account: 'accountId', workspace: 'workspaceId', project: 'projectId', agent: 'agentId', task: 'taskId',
});

export class StopControlError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'StopControlError';
    this.code = code;
    this.details = details;
  }
}

const fail = (code, message, details = {}) => {
  throw new StopControlError(code, message, details);
};

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const clone = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));

const requireText = (value, field, { code = 'stop/invalid-input', max = MAX_TEXT } = {}) => {
  if (typeof value !== 'string') fail(code, `${field} must be a non-empty string`);
  const text = value.trim();
  if (text.length === 0) fail(code, `${field} must be a non-empty string`);
  if (text.length > max) fail(code, `${field} must be at most ${max} characters`);
  return text;
};

const requireId = (value, field, code = 'stop/invalid-input') => requireText(value, field, { code, max: MAX_ID });

const requireFiniteNumber = (value, field, code = 'stop/invalid-input') => {
  if (typeof value !== 'number' || !Number.isFinite(value)) fail(code, `${field} must be a finite number`);
  return value;
};

const requireInteger = (value, field, { min = 0, max = Number.MAX_SAFE_INTEGER, code = 'stop/invalid-input' } = {}) => {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    fail(code, `${field} must be an integer between ${min} and ${max}`);
  }
  return value;
};

const isoOf = (ms) => new Date(ms).toISOString();

function deepFreeze(value) {
  if (value === null || typeof value !== 'object') return value;
  if (!Object.isFrozen(value)) Object.freeze(value);
  for (const key of Object.keys(value)) deepFreeze(value[key]);
  return value;
}

function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map((item) => stableStringify(item)).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
}

const sha256Hex = (text) => createHash('sha256').update(text).digest('hex');

// ---------------------------------------------------------------------------------------------
// Scope helpers
// ---------------------------------------------------------------------------------------------

function normalizeBarrierScope(scope) {
  if (!isRecord(scope)) fail('stop/invalid-scope', 'scope must be an object with type (and id)');
  if (!STOP_SCOPE_TYPES.includes(scope.type)) {
    fail('stop/invalid-scope', `scope.type must be one of ${STOP_SCOPE_TYPES.join(', ')}`);
  }
  if (scope.type === 'global') return { type: 'global' };
  return { type: scope.type, id: requireId(scope.id, 'scope.id', 'stop/invalid-scope') };
}

function normalizeTaskScope(scope, code = 'stop/invalid-scope') {
  if (!isRecord(scope)) {
    fail(code, 'scope must be an object with accountId/workspaceId/projectId/agentId');
  }
  const out = {};
  for (const key of ['accountId', 'workspaceId', 'projectId', 'agentId']) {
    if (scope[key] === undefined || scope[key] === null) continue;
    out[key] = requireId(scope[key], `scope.${key}`, code);
  }
  if (Object.keys(out).length === 0) {
    fail(code, 'scope must carry at least one of accountId, workspaceId, projectId, agentId');
  }
  return out;
}

function normalizeClaimScope(scope) {
  if (!isRecord(scope)) {
    fail('stop/invalid-scope', 'scope must be an object with accountId/workspaceId/projectId/agentId/taskId');
  }
  const out = {};
  for (const key of ['accountId', 'workspaceId', 'projectId', 'agentId', 'taskId']) {
    if (scope[key] === undefined || scope[key] === null) continue;
    out[key] = requireId(scope[key], `scope.${key}`, 'stop/invalid-scope');
  }
  if (Object.keys(out).length === 0) {
    fail('stop/invalid-scope', 'claim scope must carry at least one scope id');
  }
  return out;
}

const scopeKeyOf = (scope) => (scope.type === 'global' ? 'global' : `${scope.type}:${scope.id}`);

function barrierAppliesToClaim(barrierScope, claimScope) {
  if (barrierScope.type === 'global') return true;
  return claimScope[SCOPE_FIELD_BY_TYPE[barrierScope.type]] === barrierScope.id;
}

// A ledger taskId is `prompt:<runId>:<attempt>` (see the runtime
// taskIdForRun). A task-scoped barrier may also carry the bare prompt-run id.
// That id names every attempt of the prompt, not one specific attempt.
function ledgerTaskPromptId(taskId) {
  if (typeof taskId !== 'string' || !taskId.startsWith('prompt:')) return null;
  const sep = taskId.lastIndexOf(':');
  if (sep <= 'prompt:'.length) return null;
  const attempt = Number(taskId.slice(sep + 1));
  if (!Number.isSafeInteger(attempt) || attempt < 1) return null;
  const promptId = taskId.slice('prompt:'.length, sep);
  return promptId || null;
}

function barrierAppliesToTask(barrierScope, task) {
  if (barrierScope.type === 'global') return true;
  if (barrierScope.type === 'task') {
    if (task.taskId === barrierScope.id) return true;
    // A prompt-run id in a task scope is a conservative alias: it affects the
    // view / resume gate for every attempt of that prompt (a false "Stopped"
    // or a resume while an attempt is still active is never allowed), but it
    // is ambiguous across attempts and therefore must not emit a per-attempt
    // signal (see barrierSignalsTask below).
    return ledgerTaskPromptId(task.taskId) === barrierScope.id;
  }
  return task.scope[SCOPE_FIELD_BY_TYPE[barrierScope.type]] === barrierScope.id;
}

// Only an exact ledger taskId can target one signal. A prompt-run-id alias
// deliberately stays a view/resume hold without signalling an ambiguous
// attempt; callers that need a cooperative cancel use the ledger taskId.
function barrierSignalsTask(barrierScope, task) {
  if (barrierScope.type === 'task') return task.taskId === barrierScope.id;
  return barrierAppliesToTask(barrierScope, task);
}

const isEffectUnresolved = (effect) =>
  effect.reconciliation == null && (effect.classification === 'pending' || effect.classification === 'unknown');

function ackClassOfSignal(signal) {
  if (signal == null) return 'none';
  if (signal.ackState === 'timed_out') return 'unknown';
  return signal.ackState;
}

function latestSignalForTask(state, taskId) {
  for (let i = state.signals.length - 1; i >= 0; i -= 1) {
    if (state.signals[i].taskId === taskId) return state.signals[i];
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// State shape + validation (restart / tamper is the caller's persistence concern)
// ---------------------------------------------------------------------------------------------

function createInitialState() {
  return {
    schema: STOP_CONTROL_SCHEMA,
    version: STOP_CONTROL_VERSION,
    revision: 0,
    seq: { barrier: 0, signal: 0 },
    barriers: [],
    tasks: [],
    signals: [],
    effects: [],
  };
}

function validateStopState(raw) {
  if (!isRecord(raw)) fail('stop/invalid-state', 'state must be an object');
  if (raw.schema !== STOP_CONTROL_SCHEMA) fail('stop/invalid-state', 'state.schema is not supported');
  if (raw.version !== STOP_CONTROL_VERSION) fail('stop/invalid-state', 'state.version is not supported');
  if (!Number.isSafeInteger(raw.revision) || raw.revision < 0) fail('stop/invalid-state', 'state.revision is invalid');
  if (!isRecord(raw.seq)) fail('stop/invalid-state', 'state.seq is invalid');
  requireInteger(raw.seq.barrier, 'seq.barrier', { code: 'stop/invalid-state' });
  requireInteger(raw.seq.signal, 'seq.signal', { code: 'stop/invalid-state' });
  for (const key of ['barriers', 'tasks', 'signals', 'effects']) {
    if (!Array.isArray(raw[key])) fail('stop/invalid-state', `state.${key} must be an array`);
  }

  for (const barrier of raw.barriers) {
    if (!isRecord(barrier)) fail('stop/invalid-state', 'barrier must be an object');
    requireId(barrier.id, 'barrier.id', 'stop/invalid-state');
    if (!STOP_KINDS.includes(barrier.kind)) fail('stop/invalid-state', 'barrier.kind is invalid');
    if (!isRecord(barrier.scope) || !STOP_SCOPE_TYPES.includes(barrier.scope.type)) {
      fail('stop/invalid-state', 'barrier.scope is invalid');
    }
    if (!['active', 'released', 'superseded'].includes(barrier.status)) fail('stop/invalid-state', 'barrier.status is invalid');
    requireFiniteNumber(barrier.requestedAtMs, 'barrier.requestedAtMs', 'stop/invalid-state');
    if (!Array.isArray(barrier.signalIds)) fail('stop/invalid-state', 'barrier.signalIds must be an array');
  }
  for (const task of raw.tasks) {
    if (!isRecord(task)) fail('stop/invalid-state', 'task must be an object');
    requireId(task.taskId, 'task.taskId', 'stop/invalid-state');
    requireId(task.workerId, 'task.workerId', 'stop/invalid-state');
    if (!isRecord(task.scope)) fail('stop/invalid-state', 'task.scope is invalid');
    if (!STOP_TASK_STATUSES.includes(task.status)) fail('stop/invalid-state', 'task.status is invalid');
    requireFiniteNumber(task.createdAtMs, 'task.createdAtMs', 'stop/invalid-state');
  }
  for (const signal of raw.signals) {
    if (!isRecord(signal)) fail('stop/invalid-state', 'signal must be an object');
    requireId(signal.id, 'signal.id', 'stop/invalid-state');
    requireId(signal.barrierId, 'signal.barrierId', 'stop/invalid-state');
    requireId(signal.taskId, 'signal.taskId', 'stop/invalid-state');
    requireId(signal.workerId, 'signal.workerId', 'stop/invalid-state');
    if (!STOP_ACK_STATES.includes(signal.ackState)) fail('stop/invalid-state', 'signal.ackState is invalid');
    requireFiniteNumber(signal.issuedAtMs, 'signal.issuedAtMs', 'stop/invalid-state');
    requireFiniteNumber(signal.deadlineAtMs, 'signal.deadlineAtMs', 'stop/invalid-state');
  }
  for (const effect of raw.effects) {
    if (!isRecord(effect)) fail('stop/invalid-state', 'effect must be an object');
    requireId(effect.effectId, 'effect.effectId', 'stop/invalid-state');
    requireId(effect.taskId, 'effect.taskId', 'stop/invalid-state');
    if (!EFFECT_CLASSIFICATIONS.includes(effect.classification)) fail('stop/invalid-state', 'effect.classification is invalid');
    if (effect.reconciliation != null) {
      if (!isRecord(effect.reconciliation)
        || !EFFECT_RECONCILIATION_OUTCOMES.includes(effect.reconciliation.outcome)) {
        fail('stop/invalid-state', 'effect.reconciliation is invalid');
      }
    }
  }
  return clone(raw);
}

// ---------------------------------------------------------------------------------------------
// Controller
// ---------------------------------------------------------------------------------------------

export class StopControlController {
  /**
   * @param {object} options
   * @param {() => number} options.clock  REQUIRED injected clock (ms since epoch)
   * @param {(snapshot: object) => void} [options.persist]  synchronous barrier store; must throw to reject
   * @param {(signal: object) => void} [options.deliverSignal]  synchronous cooperative signal transport
   * @param {object} [options.state]  persisted snapshot to restore (restart while stopped)
   * @param {number} [options.defaultAckTimeoutMs]
   */
  constructor(options = {}) {
    if (!isRecord(options)) fail('stop/invalid-options', 'options must be an object');
    if (typeof options.clock !== 'function') {
      fail('stopControl/clock-required', 'an injected clock function is required (no wall-clock fallback)');
    }
    this._clock = options.clock;
    this._persist = typeof options.persist === 'function' ? options.persist : null;
    this._deliverSignal = typeof options.deliverSignal === 'function' ? options.deliverSignal : null;
    const timeout = options.defaultAckTimeoutMs == null ? DEFAULT_ACK_TIMEOUT_MS : options.defaultAckTimeoutMs;
    if (!Number.isSafeInteger(timeout) || timeout < 1) {
      fail('stopControl/invalid-options', 'defaultAckTimeoutMs must be a positive integer');
    }
    this._defaultAckTimeoutMs = timeout;
    this._state = options.state == null ? createInitialState() : validateStopState(options.state);
  }

  // ------------------------------------------------------------------ injected seams

  _now() {
    const ms = this._clock();
    if (typeof ms !== 'number' || !Number.isFinite(ms)) {
      fail('stopControl/invalid-clock', 'the injected clock must return a finite number of milliseconds');
    }
    return Math.trunc(ms);
  }

  _persistSnapshot(state) {
    if (this._persist) this._persist(deepFreeze(clone(state)));
  }

  // ------------------------------------------------------------------ snapshot

  /** Deep copy of the durable state. Mutating the result never mutates the controller. */
  snapshot() {
    return clone(this._state);
  }

  /** Current state plus the injected clock (convenience for a persistence envelope). */
  persistenceEnvelope() {
    const atMs = this._now();
    return deepFreeze({ at: isoOf(atMs), atMs, state: clone(this._state) });
  }

  // ------------------------------------------------------------------ tasks / admission

  /**
   * Record an already-active attempt. This is bookkeeping only — it does not authorize work;
   * use admitClaim for the admission decision.
   */
  registerTask(input = {}) {
    if (!isRecord(input)) fail('stop/invalid-input', 'registerTask input must be an object');
    const taskId = requireId(input.taskId, 'taskId');
    const workerId = requireId(input.workerId, 'workerId');
    const scope = normalizeTaskScope(input.scope);
    const atMs = this._now();

    const existing = this._state.tasks.find((task) => task.taskId === taskId);
    if (existing) {
      if (existing.workerId === workerId) return { created: false, task: clone(existing) };
      fail('stop/task-exists', `task ${taskId} is already registered to another worker`, { taskId });
    }

    const task = {
      taskId,
      workerId,
      scope,
      label: input.label == null ? null : requireText(input.label, 'label'),
      status: 'active',
      createdAt: isoOf(atMs),
      createdAtMs: atMs,
      terminalAt: null,
      terminalAtMs: null,
    };
    const next = clone(this._state);
    next.tasks.push(task);
    next.revision += 1;
    this._persistSnapshot(next);
    this._state = next;
    return { created: true, task: clone(task) };
  }

  /**
   * Admission decision for a new claim OR a retry. Side-effect free.
   * A persisted barrier that covers the claim scope revokes the claim/retry.
   */
  admitClaim(input = {}) {
    if (!isRecord(input)) fail('stop/invalid-input', 'admitClaim input must be an object');
    const claimScope = normalizeClaimScope(input.scope);
    const retry = input.retry === true;
    const covering = this._state.barriers
      .filter((barrier) => barrier.status === 'active' && barrierAppliesToClaim(barrier.scope, claimScope));
    if (covering.length === 0) {
      return { admitted: true, retry, code: null, barrierIds: [] };
    }
    const sorted = covering.slice().sort((a, b) => STOP_KIND_STRENGTH[b.kind] - STOP_KIND_STRENGTH[a.kind]);
    return {
      admitted: false,
      retry,
      code: 'stop/claim-revoked',
      barrierIds: sorted.map((barrier) => barrier.id),
      barrierKind: sorted[0].kind,
      reason: retry
        ? 'retries are revoked while a stop barrier covers this scope'
        : 'new claims are revoked while a stop barrier covers this scope',
    };
  }

  admitRetry(input = {}) {
    if (!isRecord(input)) fail('stop/invalid-input', 'admitRetry input must be an object');
    return this.admitClaim({ ...input, retry: true });
  }

  // ------------------------------------------------------------------ stop requests

  requestStop(input = {}) {
    if (!isRecord(input)) fail('stop/invalid-input', 'requestStop input must be an object');
    if (!STOP_KINDS.includes(input.kind)) {
      fail('stop/invalid-kind', `kind must be one of ${STOP_KINDS.join(', ')}`);
    }
    const kind = input.kind;
    const actor = requireId(input.actor, 'actor');
    const reason = input.reason == null ? null : requireText(input.reason, 'reason');
    const scope = kind === 'emergency' ? { type: 'global' } : normalizeBarrierScope(input.scope);
    let timeoutMs = this._defaultAckTimeoutMs;
    if (input.deadlineMs != null) timeoutMs = requireInteger(input.deadlineMs, 'deadlineMs', { min: 1 });
    const now = this._now();
    const nowIso = isoOf(now);

    const active = this._state.barriers.filter((barrier) => barrier.status === 'active');
    // A barrier covers this request when its scope is the same or broader (global); an
    // emergency covers every active barrier because it is about to supersede all of them.
    const covering = active.filter((barrier) => kind === 'emergency' || isCoveredBy(barrier.scope, scope));
    const strongerOrEqual = covering
      .filter((barrier) => STOP_KIND_STRENGTH[barrier.kind] >= STOP_KIND_STRENGTH[kind])
      .sort((a, b) => STOP_KIND_STRENGTH[b.kind] - STOP_KIND_STRENGTH[a.kind])[0];
    if (strongerOrEqual) {
      // Duplicate / already-covered request: no new barrier, no new signal. Still flush a
      // previously un-delivered signal if the earlier call crashed between persist and send.
      const redelivered = this._dispatchPending(
        (signal) => signal.barrierId === strongerOrEqual.id, false,
      );
      const refreshed = this._state.barriers.find((barrier) => barrier.id === strongerOrEqual.id)
        ?? strongerOrEqual;
      return {
        changed: false,
        idempotent: true,
        barrier: clone(refreshed),
        barrierId: strongerOrEqual.id,
        signals: redelivered,
        at: nowIso,
        atMs: now,
      };
    }

    const next = clone(this._state);
    const nextBarrierSeq = next.seq.barrier + 1;
    const nextBarrierId = `barrier-${nextBarrierSeq}`;
    if (kind === 'emergency') {
      for (const barrier of next.barriers) {
        if (barrier.status !== 'active') continue;
        barrier.status = 'superseded';
        barrier.supersededBy = nextBarrierId;
        barrier.supersededAt = nowIso;
      }
    } else {
      for (const barrier of next.barriers) {
        if (barrier.status !== 'active') continue;
        if (scopeKeyOf(barrier.scope) !== scopeKeyOf(scope)) continue;
        if (STOP_KIND_STRENGTH[barrier.kind] >= STOP_KIND_STRENGTH[kind]) continue;
        barrier.status = 'superseded';
        barrier.supersededBy = nextBarrierId;
        barrier.supersededAt = nowIso;
      }
    }

    next.seq.barrier = nextBarrierSeq;
    const barrierId = nextBarrierId;
    const barrier = {
      id: barrierId,
      kind,
      scope,
      scopeKey: scopeKeyOf(scope),
      actor,
      reason,
      status: 'active',
      requestedAt: nowIso,
      requestedAtMs: now,
      signaledAt: null,
      signalIds: [],
      release: null,
      supersededBy: null,
      supersededAt: null,
    };
    next.barriers.push(barrier);

    if (kind === 'cancel' || kind === 'emergency') {
      const targets = next.tasks.filter((task) =>
        task.status === 'active' && (kind === 'emergency' || barrierSignalsTask(scope, task)));
      for (const task of targets) {
        next.seq.signal += 1;
        const signal = {
          id: `signal-${next.seq.signal}`,
          barrierId,
          taskId: task.taskId,
          workerId: task.workerId,
          kind: 'cancel_requested',
          issuedAt: nowIso,
          issuedAtMs: now,
          deadlineAtMs: now + timeoutMs,
          ackState: 'pending',
          ackAt: null,
          ackAtMs: null,
          ackNote: null,
          lateAck: false,
          emittedAt: null,
          emittedAtMs: null,
          deliveryError: null,
          deliveryAttempts: 0,
        };
        next.signals.push(signal);
        barrier.signalIds.push(signal.id);
      }
    }
    next.revision += 1;

    // ---- BARRIER PERSISTED BEFORE ANY SIGNAL IS DELIVERED ----
    this._persistSnapshot(next);
    this._state = next;
    const signals = this._dispatchPending((signal) => signal.barrierId === barrierId, true);
    const currentBarrier = this._state.barriers.find((item) => item.id === barrierId);
    return {
      changed: true,
      idempotent: false,
      barrier: clone(currentBarrier),
      barrierId,
      signals,
      at: nowIso,
      atMs: now,
    };
  }

  // ------------------------------------------------------------------ signal delivery

  /**
   * Retry signalling after a crash between persist and send. Persists the pending barrier
   * BEFORE re-delivering. Same signal ids are reused (workers dedupe on id).
   */
  deliverPendingSignals() {
    return this._dispatchPending(() => true, false);
  }

  _dispatchPending(predicate, alreadyPersisted) {
    const pendingIds = this._state.signals
      .filter((signal) => signal.emittedAt == null && predicate(signal))
      .map((signal) => signal.id);
    if (pendingIds.length === 0) return [];
    if (!alreadyPersisted) this._persistSnapshot(this._state);

    const next = clone(this._state);
    const now = this._now();
    const nowIso = isoOf(now);
    for (const id of pendingIds) {
      const signal = next.signals.find((item) => item.id === id);
      if (!signal || signal.emittedAt != null) continue;
      signal.deliveryAttempts = (signal.deliveryAttempts ?? 0) + 1;
      if (this._deliverSignal) {
        try {
          this._deliverSignal(deepFreeze(clone(signal)));
          signal.emittedAt = nowIso;
          signal.emittedAtMs = now;
          signal.deliveryError = null;
        } catch (error) {
          signal.deliveryError = String(error && error.message ? error.message : error);
        }
      } else {
        // No transport configured: the returned signal objects are the dispatch surface.
        signal.emittedAt = nowIso;
        signal.emittedAtMs = now;
        signal.deliveryError = null;
      }
    }
    for (const barrier of next.barriers) {
      if (barrier.status !== 'active' || barrier.signaledAt != null) continue;
      if (barrier.signalIds.length === 0) continue;
      const allEmitted = barrier.signalIds.every((id) => {
        const signal = next.signals.find((item) => item.id === id);
        return signal != null && signal.emittedAt != null;
      });
      if (allEmitted) barrier.signaledAt = nowIso;
    }
    next.revision += 1;
    this._state = next;
    this._persistSnapshot(next);
    return next.signals.filter((signal) => pendingIds.includes(signal.id)).map((signal) => clone(signal));
  }

  // ------------------------------------------------------------------ acknowledgements

  /**
   * Per-task / per-worker acknowledgement. A late acknowledgement (after a timeout sweep) is
   * accepted and flips the classification back from unknown to acknowledged.
   */
  recordAck(input = {}) {
    if (!isRecord(input)) fail('stop/invalid-input', 'recordAck input must be an object');
    const taskId = requireId(input.taskId, 'taskId');
    const workerId = requireId(input.workerId, 'workerId');
    if (!STOP_ACK_INPUT_STATES.includes(input.state)) {
      fail('stop/invalid-ack-state', `state must be one of ${STOP_ACK_INPUT_STATES.join(', ')}`);
    }
    const task = this._state.tasks.find((item) => item.taskId === taskId);
    if (!task) fail('stop/task-not-found', `task ${taskId} is not registered`, { taskId });
    if (task.workerId !== workerId) {
      fail('stop/worker-mismatch', 'only the worker the signal was addressed to can acknowledge it', { taskId });
    }
    const note = input.note == null ? null : requireText(input.note, 'note');

    let targets;
    if (input.signalId != null) {
      const signal = this._state.signals.find((item) => item.id === input.signalId);
      if (!signal) fail('stop/signal-not-found', `signal ${input.signalId} not found`);
      if (signal.taskId !== taskId || signal.workerId !== workerId) {
        fail('stop/worker-mismatch', 'the signal is addressed to a different task/worker');
      }
      if (!['pending', 'timed_out'].includes(signal.ackState)) {
        fail('stop/signal-already-acknowledged', `signal ${signal.id} already has state ${signal.ackState}`);
      }
      targets = [signal.id];
    } else {
      targets = this._state.signals
        .filter((signal) => signal.taskId === taskId
          && ['pending', 'timed_out'].includes(signal.ackState))
        .map((signal) => signal.id);
      if (targets.length === 0) {
        fail('stop/no-pending-signal', `task ${taskId} has no pending cancellation signal to acknowledge`);
      }
    }

    const now = this._now();
    const nowIso = isoOf(now);
    const next = clone(this._state);
    let late = false;
    for (const id of targets) {
      const signal = next.signals.find((item) => item.id === id);
      const wasLate = signal.ackState === 'timed_out';
      if (wasLate) late = true;
      signal.ackState = input.state;
      signal.ackAt = nowIso;
      signal.ackAtMs = now;
      signal.ackNote = note;
      signal.lateAck = wasLate;
    }
    next.revision += 1;
    this._persistSnapshot(next);
    this._state = next;
    const updated = next.signals.filter((signal) => targets.includes(signal.id));
    return {
      taskId,
      workerId,
      state: input.state,
      late: late || updated.some((signal) => signal.lateAck === true),
      signalIds: targets,
      at: nowIso,
      atMs: now,
      signals: updated.map((signal) => clone(signal)),
    };
  }

  // ------------------------------------------------------------------ task outcome

  reportTaskOutcome(input = {}) {
    if (!isRecord(input)) fail('stop/invalid-input', 'reportTaskOutcome input must be an object');
    const taskId = requireId(input.taskId, 'taskId');
    if (!STOP_TASK_OUTCOMES.includes(input.outcome)) {
      fail('stop/invalid-outcome', `outcome must be one of ${STOP_TASK_OUTCOMES.join(', ')}`);
    }
    const task = this._state.tasks.find((item) => item.taskId === taskId);
    if (!task) fail('stop/task-not-found', `task ${taskId} is not registered`, { taskId });
    if (input.workerId != null && requireId(input.workerId, 'workerId') !== task.workerId) {
      fail('stop/worker-mismatch', 'the outcome must come from the registered worker', { taskId });
    }
    if (task.status !== 'active') {
      if (task.status === input.outcome) return { changed: false, task: clone(task) };
      fail('stop/task-already-terminal', `task ${taskId} is already ${task.status}`, { taskId });
    }
    const now = this._now();
    const next = clone(this._state);
    const target = next.tasks.find((item) => item.taskId === taskId);
    target.status = input.outcome;
    target.terminalAt = isoOf(now);
    target.terminalAtMs = now;
    next.revision += 1;
    this._persistSnapshot(next);
    this._state = next;
    return { changed: true, task: clone(target), at: isoOf(now), atMs: now };
  }

  // ------------------------------------------------------------------ effects

  recordEffect(input = {}) {
    if (!isRecord(input)) fail('stop/invalid-input', 'recordEffect input must be an object');
    const effectId = requireId(input.effectId, 'effectId');
    const taskId = requireId(input.taskId, 'taskId');
    if (!EFFECT_CLASSIFICATIONS.includes(input.classification)) {
      fail('stop/invalid-effect', `classification must be one of ${EFFECT_CLASSIFICATIONS.join(', ')}`);
    }
    const task = this._state.tasks.find((item) => item.taskId === taskId);
    if (!task) fail('stop/task-not-found', `task ${taskId} is not registered`, { taskId });
    if (input.workerId != null && requireId(input.workerId, 'workerId') !== task.workerId) {
      fail('stop/worker-mismatch', 'the effect must be reported by the registered worker', { taskId });
    }
    const existing = this._state.effects.find((item) => item.effectId === effectId);
    if (existing) {
      if (existing.taskId === taskId && existing.classification === input.classification) {
        return { changed: false, effect: clone(existing) };
      }
      fail('stop/effect-conflict', `effect ${effectId} already exists with different classification/task`);
    }
    const now = this._now();
    const effect = {
      effectId,
      taskId,
      workerId: task.workerId,
      classification: input.classification,
      label: input.label == null ? null : requireText(input.label, 'label'),
      recordedAt: isoOf(now),
      recordedAtMs: now,
      reconciliation: null,
    };
    const next = clone(this._state);
    next.effects.push(effect);
    next.revision += 1;
    this._persistSnapshot(next);
    this._state = next;
    return { changed: true, effect: clone(effect) };
  }

  /**
   * Resolve a pending/unknown side effect with explicit evidence. A completed (irreversible)
   * effect can NOT be reconciled or reversed.
   */
  reconcileEffect(input = {}) {
    if (!isRecord(input)) fail('stop/invalid-input', 'reconcileEffect input must be an object');
    const effectId = requireId(input.effectId, 'effectId');
    const effect = this._state.effects.find((item) => item.effectId === effectId);
    if (!effect) fail('stop/effect-not-found', `effect ${effectId} not found`, { effectId });
    if (!EFFECT_RECONCILIATION_OUTCOMES.includes(input.outcome)) {
      fail('stop/invalid-reconciliation', `outcome must be one of ${EFFECT_RECONCILIATION_OUTCOMES.join(', ')}`);
    }
    if (effect.reconciliation != null) {
      fail('stop/effect-already-reconciled', `effect ${effectId} is already reconciled`, { effectId });
    }
    if (effect.classification !== 'pending' && effect.classification !== 'unknown') {
      fail('stop/effect-not-reconcilable',
        `effect ${effectId} is ${effect.classification}; completed effects are irreversible and are never reversed`,
        { effectId, classification: effect.classification });
    }
    const actor = requireId(input.actor, 'actor');
    const evidence = requireText(input.evidence, 'evidence');
    const now = this._now();
    const next = clone(this._state);
    const target = next.effects.find((item) => item.effectId === effectId);
    target.reconciliation = {
      outcome: input.outcome,
      actor,
      evidence,
      reconciledAt: isoOf(now),
      reconciledAtMs: now,
    };
    next.revision += 1;
    this._persistSnapshot(next);
    this._state = next;
    return { changed: true, effect: clone(target), at: isoOf(now), atMs: now };
  }

  // ------------------------------------------------------------------ timeouts

  /**
   * Classify overdue pending signals as timed_out (view classification: unknown). A late ack is
   * still accepted afterwards. Idempotent; no persist when nothing changed.
   */
  sweepTimeouts() {
    const now = this._now();
    const overdue = this._state.signals
      .filter((signal) => signal.ackState === 'pending' && signal.deadlineAtMs <= now)
      .map((signal) => signal.id);
    if (overdue.length === 0) {
      return { changed: false, timedOutSignalIds: [], at: isoOf(now), atMs: now };
    }
    const next = clone(this._state);
    for (const id of overdue) {
      const signal = next.signals.find((item) => item.id === id);
      signal.ackState = 'timed_out';
      signal.timedOutAt = isoOf(now);
      signal.timedOutAtMs = now;
    }
    next.revision += 1;
    this._persistSnapshot(next);
    this._state = next;
    return { changed: true, timedOutSignalIds: overdue, at: isoOf(now), atMs: now };
  }

  // ------------------------------------------------------------------ derived view

  _affected(selectedBarriers) {
    const tasks = selectedBarriers.length === 0
      ? []
      : this._state.tasks.filter((task) => selectedBarriers.some((b) => barrierAppliesToTask(b.scope, task)));
    const taskIds = new Set(tasks.map((task) => task.taskId));
    const effects = this._state.effects.filter((effect) => taskIds.has(effect.taskId));
    return { tasks, taskIds, effects };
  }

  _resumeAnalysis(selectedBarriers) {
    const { tasks, taskIds, effects } = this._affected(selectedBarriers);
    const activeTasks = tasks.filter((task) => task.status === 'active');
    const unresolvedEffects = effects.filter(isEffectUnresolved);
    const nonPause = selectedBarriers.some((barrier) => barrier.kind !== 'pause');
    const taskById = new Map(tasks.map((task) => [task.taskId, task]));
    const blockers = [];
    if (nonPause && activeTasks.length > 0) {
      blockers.push({
        code: 'unresolved_tasks',
        message: `${activeTasks.length} task(s) in the stop scope are still active`,
        taskIds: activeTasks.map((task) => task.taskId),
      });
    }
    let blockingEffects = unresolvedEffects;
    if (!nonPause) {
      blockingEffects = unresolvedEffects.filter((effect) => {
        const task = taskById.get(effect.taskId);
        return effect.classification === 'unknown' || (effect.classification === 'pending' && task && task.status !== 'active');
      });
    }
    if (blockingEffects.length > 0) {
      blockers.push({
        code: 'unresolved_effects',
        message: `${blockingEffects.length} side effect(s) still require reconciliation`,
        effectIds: blockingEffects.map((effect) => effect.effectId),
      });
    }
    return {
      tasks, taskIds, effects, activeTasks, unresolvedEffects,
      blockingEffects, blockers, nonPause,
      completedEffects: effects.filter((effect) => effect.classification === 'completed'),
    };
  }

  _resumeToken(selectedBarriers, analysis) {
    return sha256Hex(stableStringify({
      schema: 'shall.stopControl.resumeToken.v1',
      barrierIds: selectedBarriers.map((barrier) => barrier.id).sort(),
      stateRevision: this._state.revision,
      blockerCodes: analysis.blockers.map((blocker) => blocker.code).sort(),
    }));
  }

  /**
   * Derived, never-mutating view. `stopped`/`label:'Stopped'` require zero active tasks in the
   * barrier scope AND zero unresolved (pending/unknown) side effects.
   */
  getView() {
    const atMs = this._now();
    const activeBarriers = this._state.barriers.filter((barrier) => barrier.status === 'active');
    const kinds = [...new Set(activeBarriers.map((barrier) => barrier.kind))];
    const { tasks: affectedTasks, effects: affectedEffects } = activeBarriers.length > 0
      ? this._affected(activeBarriers)
      : { tasks: this._state.tasks, effects: this._state.effects };
    const activeTasks = affectedTasks.filter((task) => task.status === 'active');
    const unresolvedEffects = affectedEffects.filter(isEffectUnresolved);

    let display = 'active';
    if (activeBarriers.length > 0) {
      if (kinds.includes('cancel') || kinds.includes('emergency')) {
        if (activeTasks.length > 0) display = 'stopping';
        else if (unresolvedEffects.length > 0) display = 'reconciling';
        else display = 'stopped';
      } else if (kinds.includes('drain')) {
        if (activeTasks.length > 0 || unresolvedEffects.length > 0) display = 'draining';
        else display = 'stopped';
      } else {
        display = 'paused';
      }
    }
    const labels = {
      active: 'Active', paused: 'Paused', draining: 'Draining',
      stopping: 'Stopping', reconciling: 'Reconciling', stopped: 'Stopped',
    };
    const stopped = display === 'stopped';

    const ackCounts = { pending: 0, acknowledged: 0, unsupported: 0, stillRunning: 0, unknown: 0 };
    const unresolvedAckTaskIds = [];
    for (const task of affectedTasks) {
      const cls = ackClassOfSignal(latestSignalForTask(this._state, task.taskId));
      if (cls === 'none') continue;
      if (cls === 'still_running') ackCounts.stillRunning += 1;
      else if (Object.prototype.hasOwnProperty.call(ackCounts, cls)) ackCounts[cls] += 1;
      if (task.status === 'active' && ['pending', 'unknown', 'unsupported', 'still_running'].includes(cls)) {
        unresolvedAckTaskIds.push(task.taskId);
      }
    }

    const effectSummary = {
      total: affectedEffects.length,
      unresolved: unresolvedEffects.length,
      pending: unresolvedEffects.filter((effect) => effect.classification === 'pending').length,
      unknown: unresolvedEffects.filter((effect) => effect.classification === 'unknown').length,
      completed: affectedEffects.filter((effect) => effect.classification === 'completed' && effect.reconciliation == null).length,
      none: affectedEffects.filter((effect) => effect.classification === 'none' && effect.reconciliation == null).length,
      reconciled: affectedEffects.filter((effect) => effect.reconciliation != null).length,
    };
    const taskSummary = {
      total: affectedTasks.length,
      active: activeTasks.length,
      terminal: affectedTasks.length - activeTasks.length,
      completed: affectedTasks.filter((task) => task.status === 'completed').length,
      failed: affectedTasks.filter((task) => task.status === 'failed').length,
      cancelled: affectedTasks.filter((task) => task.status === 'cancelled').length,
    };

    const analysis = this._resumeAnalysis(activeBarriers);
    const canResume = activeBarriers.length > 0 && analysis.blockers.length === 0;

    return {
      schema: STOP_CONTROL_VIEW_SCHEMA,
      version: 1,
      at: isoOf(atMs),
      atMs,
      revision: this._state.revision,
      display,
      label: labels[display],
      stopped,
      activeBarrierIds: activeBarriers.map((barrier) => barrier.id),
      barrierKinds: kinds,
      activeBarriers: activeBarriers.map((barrier) => ({
        id: barrier.id, kind: barrier.kind, scope: clone(barrier.scope),
        actor: barrier.actor, reason: barrier.reason,
        requestedAt: barrier.requestedAt, signaledAt: barrier.signaledAt,
        signalIds: barrier.signalIds.slice(),
      })),
      tasks: taskSummary,
      acknowledgments: { ...ackCounts, total: affectedTasks.filter((task) => latestSignalForTask(this._state, task.taskId) != null).length },
      effects: effectSummary,
      unresolvedTaskIds: activeTasks.map((task) => task.taskId),
      unresolvedEffectIds: unresolvedEffects.map((effect) => effect.effectId),
      unresolvedAckTaskIds,
      unresolvedWorkerIds: [...new Set(this._state.signals
        .filter((signal) => signal.emittedAt != null
          && ['pending', 'timed_out', 'unsupported', 'still_running', 'unknown'].includes(signal.ackState)
          && affectedTasks.some((task) => task.taskId === signal.taskId && task.status === 'active'))
        .map((signal) => signal.workerId))],
      canResume,
      resumeBlockers: analysis.blockers.map((blocker) => ({ ...blocker })),
      capabilities: STOP_CONTROL_CAPABILITIES,
      totals: {
        tasks: this._state.tasks.length,
        activeTasks: this._state.tasks.filter((task) => task.status === 'active').length,
        unresolvedEffects: this._state.effects.filter(isEffectUnresolved).length,
        barriers: this._state.barriers.length,
        signals: this._state.signals.length,
      },
    };
  }

  // ------------------------------------------------------------------ resume

  /**
   * Non-mutating safe-resume preview. A stale preview (state changed afterwards) fails the
   * resume token check, so reauthorization is bound to the exact reconciled state.
   */
  previewResume(input = {}) {
    if (!isRecord(input)) fail('stop/invalid-input', 'previewResume input must be an object');
    const atMs = this._now();
    let selected = this._state.barriers.filter((barrier) => barrier.status === 'active');
    if (input.barrierId != null) {
      const barrierId = requireId(input.barrierId, 'barrierId');
      const match = selected.find((barrier) => barrier.id === barrierId);
      if (!match) fail('stop/barrier-not-found', `no active barrier ${barrierId}`, { barrierId });
      selected = [match];
    }
    const activeBarrierIds = selected.map((barrier) => barrier.id);
    const kinds = [...new Set(selected.map((barrier) => barrier.kind))];
    const analysis = this._resumeAnalysis(selected);
    const blockers = selected.length === 0
      ? [{ code: 'no_active_barrier', message: 'there is no active stop barrier to resume from' }]
      : analysis.blockers.map((blocker) => ({ ...blocker }));
    const allowed = selected.length > 0 && blockers.length === 0;
    const resumeToken = selected.length === 0 ? null : this._resumeToken(selected, analysis);
    const taskBlocker = blockers.find((blocker) => blocker.code === 'unresolved_tasks');
    const effectBlocker = blockers.find((blocker) => blocker.code === 'unresolved_effects');

    return {
      schema: STOP_CONTROL_PREVIEW_SCHEMA,
      version: 1,
      at: isoOf(atMs),
      atMs,
      allowed,
      activeBarrierIds,
      barrierKinds: kinds,
      blockers,
      blockingTaskIds: taskBlocker ? taskBlocker.taskIds.slice() : [],
      blockingEffectIds: effectBlocker ? effectBlocker.effectIds.slice() : [],
      unresolvedTaskIds: analysis.activeTasks.map((task) => task.taskId),
      unresolvedEffectIds: analysis.unresolvedEffects.map((effect) => effect.effectId),
      irreversibleEffectIds: analysis.completedEffects.map((effect) => effect.effectId),
      reversesCompletedEffects: false,
      restartsCancelledWork: false,
      resumeToken,
      stateRevision: this._state.revision,
      requirements: [
        { code: 'explicit_confirmation', message: 'resume requires { confirm: true }' },
        {
          code: 'fresh_reauthorization',
          message: 'resume requires a reauthorization record granted at/after the stop request whose digest equals resumeToken',
          barrierIds: activeBarrierIds,
        },
      ],
    };
  }

  resume(input = {}) {
    if (!isRecord(input)) fail('stop/invalid-input', 'resume input must be an object');
    if (input.confirm !== true) {
      fail('stop/confirmation-required', 'resume requires explicit { confirm: true }');
    }
    const preview = this.previewResume(input.barrierId == null ? {} : { barrierId: input.barrierId });
    if (!preview.allowed) {
      fail('stop/resume-blocked', 'resume is blocked until reconciliation completes', {
        blockers: preview.blockers,
        unresolvedTaskIds: preview.unresolvedTaskIds,
        unresolvedEffectIds: preview.unresolvedEffectIds,
      });
    }
    const auth = input.reauthorization;
    if (!isRecord(auth)) {
      fail('stop/reauthorization-required', 'resume requires a fresh reauthorization record', {
        required: ['id', 'actor', 'grantedAt', 'digest'],
      });
    }
    const authId = requireId(auth.id, 'reauthorization.id', 'stop/reauthorization-required');
    const authActor = requireId(auth.actor, 'reauthorization.actor', 'stop/reauthorization-required');
    if (typeof auth.digest !== 'string' || auth.digest.length === 0
      || auth.digest !== preview.resumeToken) {
      fail('stop/reauthorization-stale', 'reauthorization digest does not match the CURRENT resume preview; take a fresh preview', {
        expected: preview.resumeToken,
      });
    }
    const grantedAt = requireFiniteNumber(auth.grantedAt, 'reauthorization.grantedAt', 'stop/reauthorization-required');
    const now = this._now();
    const latestStopMs = Math.max(...preview.activeBarrierIds
      .map((id) => this._state.barriers.find((barrier) => barrier.id === id).requestedAtMs));
    if (grantedAt < latestStopMs) {
      fail('stop/reauthorization-not-fresh', 'reauthorization was granted before the stop request; grant a fresh one');
    }
    if (grantedAt > now) {
      fail('stop/reauthorization-invalid', 'reauthorization.grantedAt is in the future');
    }
    if (auth.expiresAt != null) {
      requireFiniteNumber(auth.expiresAt, 'reauthorization.expiresAt', 'stop/reauthorization-required');
      if (auth.expiresAt <= grantedAt) {
        fail('stop/reauthorization-invalid', 'reauthorization.expiresAt must be after grantedAt');
      }
      if (now >= auth.expiresAt) {
        fail('stop/reauthorization-expired', 'reauthorization has expired', { expiresAt: auth.expiresAt, now });
      }
    }

    const nowIso = isoOf(now);
    const next = clone(this._state);
    for (const barrierId of preview.activeBarrierIds) {
      const barrier = next.barriers.find((item) => item.id === barrierId);
      barrier.status = 'released';
      barrier.release = {
        at: nowIso,
        atMs: now,
        actor: authActor,
        reauthorizationId: authId,
        digest: auth.digest,
      };
    }
    next.revision += 1;
    this._persistSnapshot(next);
    this._state = next;
    return {
      resumed: true,
      releasedBarrierIds: preview.activeBarrierIds,
      reauthorization: { id: authId, actor: authActor, grantedAt },
      at: nowIso,
      atMs: now,
      revision: next.revision,
      restartsCancelledWork: false,
    };
  }
}

/** True when the covering scope is the same or broader (only `global` is known to be broader). */
function isCoveredBy(barrierScope, scope) {
  if (barrierScope.type === 'global') return true;
  return scopeKeyOf(barrierScope) === scopeKeyOf(scope);
}

export function createStopController(options = {}) {
  return new StopControlController(options);
}

export { validateStopState };
