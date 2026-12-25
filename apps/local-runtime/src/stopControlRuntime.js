// V7.1 P0-09 — runtime wiring for the pure stop-control ledger.
//
// The pure core (packages/shall-product/src/stopControl.js) owns the state
// machine: barrier kinds/scopes, task/ack/effect ledger, timeout sweep,
// honest view, safe-resume preview and resume. This module makes that core
// durable in the EXISTING canonical store and wires it to the real runtime:
//
//   * state: ONE workforce_settings row  v7.stopControl.state.v1  (no migration)
//     sha256 tamper-evident envelope; a tampered/malformed row fails closed
//     (503 on every owner route and admission denies).
//   * claim barrier: an additive runtime projection table `stop_control_gates`
//     + BEFORE INSERT / BEFORE UPDATE triggers on prompt_runs so the UNMODIFIED
//     DurablePromptScheduler cannot claim new work while a barrier is active
//     (the same DB-enforced pattern as EmergencyControlService). The gate rows
//     are rebuilt in the same transaction as the state row.
//   * tasks: every prompt run claimed by the scheduler worker is registered as
//     an active attempt (`prompt:<runId>:<attempt>`) and its real outcome is
//     reported when the worker returns. No fake completion.
//   * signals: cooperative only — scheduler.cancel(promptId, reason) flips the
//     persisted cancel flag and aborts the in-process worker controller. There
//     is NO OS process kill and no pid is ever addressed. A signal is marked
//     acknowledged ONLY when the live scheduler accepted it for an active
//     worker (scheduler.active.has(promptId)); otherwise it stays pending for
//     the explicit owner ack route.
//   * admission: create/retry prompt operations consult the ledger and the
//     existing EmergencyControlService freeze (checkDispatch) so an active
//     emergency stop still blocks new prompt admission/retry.
//   * restart: the same row is restored at boot; the gate table is rebuilt and
//     any persisted-but-unsent signal is retried (same signal id) after the
//     state is durable again.
//
// What this module DELIBERATELY does not do:
//   * it does not create a second emergency stop flag. EmergencyControlService
//     remains the stop flag; this ledger tracks tasks/acks/effects and mirrors
//     the barrier in its own ledger. app.js links a stop-control `emergency`
//     request to one existing EmergencyControlService stop and releases that
//     linked stop when the ledger resume succeeds.
//   * it does not discover provider writes; effects are declared by the real
//     caller and reconciled only with an explicit evidence string.

import { createHash } from 'node:crypto';
import {
  createStopController,
  validateStopState,
} from '../../../packages/shall-product/src/stopControl.js';

export const V7_STOP_CONTROL_STATE_KEY = 'v7.stopControl.state.v1';
export const V7_STOP_CONTROL_STATE_SCHEMA = 'shall.v7.stopControlRuntime.state.v1';
export const V7_STOP_CONTROL_STATE_VERSION = 1;
export const V7_STOP_CONTROL_STATUS_SCHEMA = 'shall.v7.stopControlRuntime.status.v1';
export const V7_STOP_CONTROL_WORKER_ID = 'local-runtime';
export const V7_STOP_CONTROL_EMERGENCY_IDEMPOTENCY_PREFIX = 'stop-control:';
export const V7_STOP_CONTROL_TASK_PREFIX = 'prompt:';

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

const sha256Hex = (text) => createHash('sha256').update(String(text), 'utf8').digest('hex');
const stableStringify = (value) => {
  if (value === null || value === undefined) return 'null';
  if (typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
};

export class StopControlRuntimeError extends Error {
  constructor(code, message, status = 400, details = {}) {
    super(message);
    this.name = 'StopControlRuntimeError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

const failRuntime = (code, message, status = 400) => {
  throw new StopControlRuntimeError(code, message, status);
};

const isoOf = (ms) => new Date(ms).toISOString();

function integrityOf(bare) {
  return `sha256:${sha256Hex(stableStringify(bare))}`;
}

function parseJson(value, fallback) {
  try {
    const parsed = JSON.parse(value ?? '');
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

// ---------------------------------------------------------------------------
// Additive runtime schema: gate projection + prompt_runs dispatch triggers.
// Mirrors the EmergencyControlService pattern (no migration, no existing table
// altered). The triggers only fire while at least one gate row exists; with no
// stop-control barrier the schema is inert.
// ---------------------------------------------------------------------------

const sqlLiteral = (value) => `'${String(value).replace(/'/g, "''")}'`;

/**
 * The claim predicate. `alias` is the prompt_runs row reference: `NEW` for the
 * INSERT / UPDATE triggers, `r` for the scheduler's candidate SELECT (D1).
 *
 * W356-D2: in a fresh legacy runtime there is no shall_accounts /
 * shall_account_memberships row yet, but the pure controller's admission scope
 * already carries the deterministic owner account id `acc_<ownerUserId>`.
 * Match that id against the owner's legacy org_members -> workspaces ->
 * projects relation, so an account-scoped barrier blocks the DB claim before
 * any normalization (without creating an account row). Normalized accounts
 * keep using their active membership rows.
 *
 * W356-D3: a task scope also matches the ledger task id
 * `prompt:<runId>:<attempt>` (the UPDATE that claims an attempt has already
 * incremented NEW.attempts). The old prompt-run-id match is kept as a
 * fail-closed alias. The pure core's view/resume matching is aligned in
 * stopControl.js.
 */
function gateMatchSql(alias = 'NEW', legacyOwnerUserId = null, attemptExpr = `${alias}.attempts`) {
  const legacyAccountClause = legacyOwnerUserId == null ? '' : `
       OR (g.scope_type = 'account' AND g.scope_id = ${sqlLiteral(`acc_${legacyOwnerUserId}`)}
             AND EXISTS (
               SELECT 1 FROM org_members om
               JOIN workspaces w2 ON w2.org_id = om.org_id
               JOIN projects p3 ON p3.workspace_id = w2.id
               WHERE om.user_id = ${sqlLiteral(legacyOwnerUserId)}
                 AND p3.id = ${alias}.project_id))`;
  return `
  EXISTS (
    SELECT 1 FROM stop_control_gates g
    WHERE g.scope_type = 'global'
       OR (g.scope_type = 'project' AND g.scope_id = ${alias}.project_id)
       OR (g.scope_type = 'workspace' AND g.scope_id = (
             SELECT p.workspace_id FROM projects p WHERE p.id = ${alias}.project_id))
       OR (g.scope_type = 'task' AND (
             g.scope_id = 'prompt:' || ${alias}.id || ':' || ${attemptExpr}
             OR g.scope_id = ${alias}.id
             OR (${alias}.work_item_id IS NOT NULL AND g.scope_id = ${alias}.work_item_id)))
       OR (g.scope_type = 'agent' AND (
             COALESCE(json_extract(${alias}.context_json, '$.agentId'),
                      json_extract(${alias}.metadata_json, '$.agentId')) = g.scope_id
             OR EXISTS (
               SELECT 1 FROM agent_assignments aa
               WHERE aa.agent_id = g.scope_id AND aa.status = 'assigned'
                 AND (aa.task_ref = ${alias}.id
                      OR (${alias}.work_item_id IS NOT NULL AND aa.task_ref = ${alias}.work_item_id)))
           ))
       OR (g.scope_type = 'account' AND EXISTS (
             SELECT 1 FROM shall_account_memberships am
             JOIN workspaces w ON w.org_id = am.organization_id
             JOIN projects p2 ON p2.workspace_id = w.id
             WHERE am.account_id = g.scope_id AND am.status = 'active'
               AND p2.id = ${alias}.project_id))${legacyAccountClause}
  )`;
}

/** The trigger SQL is rebuilt on every boot so upgraded definitions take effect. */
function stopControlRuntimeSql(legacyOwnerUserId = null) {
  const gateMatch = gateMatchSql('NEW', legacyOwnerUserId);
  return `
CREATE TABLE IF NOT EXISTS stop_control_gates (
  barrier_id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  scope_type TEXT NOT NULL,
  scope_id TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_stop_control_gates_scope ON stop_control_gates(scope_type, scope_id);

-- New work may not be admitted into the queue while a barrier covers it.
DROP TRIGGER IF EXISTS trg_stop_control_prompt_insert_v1;
CREATE TRIGGER trg_stop_control_prompt_insert_v1
BEFORE INSERT ON prompt_runs
WHEN ${gateMatch}
BEGIN SELECT RAISE(ABORT, 'stop control barrier active'); END;

-- An unmodified DurablePromptScheduler claim (queued -> running) is blocked.
DROP TRIGGER IF EXISTS trg_stop_control_prompt_claim_v1;
CREATE TRIGGER trg_stop_control_prompt_claim_v1
BEFORE UPDATE OF status ON prompt_runs
WHEN NEW.status = 'running' AND OLD.status <> 'running'
  AND ${gateMatch}
BEGIN SELECT RAISE(ABORT, 'stop control barrier active'); END;
`;
}

export const V7_STOP_CONTROL_RUNTIME_SQL = stopControlRuntimeSql();

const SCHEDULER_CLAIM_GUARD = Symbol('shall.stopControl.schedulerClaimGuard');

export function v7StopControlErrorStatus(error) {
  if (error instanceof StopControlRuntimeError && Number.isInteger(error.status)) return error.status;
  if (Number.isInteger(error?.status)) return error.status;
  const code = typeof error?.code === 'string' ? error.code : '';
  if (code === 'stop_control/state_corrupt') return 503;
  if (code === 'stop_control/clock-error') return 500;
  if (!code.startsWith('stop/')) return 500;
  switch (code) {
    case 'stop/task-not-found':
    case 'stop/signal-not-found':
    case 'stop/effect-not-found':
    case 'stop/barrier-not-found':
      return 404;
    case 'stop/resume-blocked':
    case 'stop/reauthorization-stale':
    case 'stop/reauthorization-not-fresh':
    case 'stop/reauthorization-invalid':
    case 'stop/reauthorization-expired':
    case 'stop/task-exists':
    case 'stop/task-already-terminal':
    case 'stop/worker-mismatch':
    case 'stop/effect-conflict':
    case 'stop/effect-already-reconciled':
    case 'stop/effect-not-reconcilable':
    case 'stop/signal-already-acknowledged':
    case 'stop/no-pending-signal':
    case 'stop/invalid-state':
    case 'stop/invalid-reconciliation':
      return 409;
    case 'stop/reauthorization-required':
    case 'stop/confirmation-required':
    case 'stop/invalid-input':
    case 'stop/invalid-kind':
    case 'stop/invalid-scope':
    case 'stop/invalid-outcome':
    case 'stop/invalid-ack-state':
    case 'stop/invalid-effect':
    case 'stopControl/clock-required':
    case 'stopControl/invalid-clock':
    case 'stopControl/invalid-options':
      return 400;
    default:
      return 400;
  }
}

// ---------------------------------------------------------------------------
// Runtime adapter
// ---------------------------------------------------------------------------

/**
 * @param {object} options
 * @param {object} options.db                       canonical SQLite store
 * @param {() => number|Date|string} [options.now]  injected clock (same v7Now as the app)
 * @param {string} options.ownerUserId              server-bound instance owner user id
 * @param {() => (string|null)} [options.ownerAccountId]
 * @param {() => boolean} [options.authGateEnabled]
 * @param {object|(() => object)} [options.scheduler] DurablePromptScheduler (live getter allowed)
 * @param {object|(() => object)} [options.emergencyControl] existing EmergencyControlService
 * @param {number} [options.defaultAckTimeoutMs]
 */
export function createV7StopControlRuntime({
  db,
  now = () => Date.now(),
  ownerUserId,
  ownerAccountId = null,
  authGateEnabled = () => false,
  scheduler = null,
  emergencyControl = null,
  defaultAckTimeoutMs = undefined,
} = {}) {
  if (!db || typeof db.prepare !== 'function' || typeof db.exec !== 'function') {
    throw new Error('createV7StopControlRuntime requires a SQLite store handle');
  }
  if (typeof ownerUserId !== 'string' || !ownerUserId) {
    throw new Error('createV7StopControlRuntime requires the instance owner user id');
  }

  db.exec(stopControlRuntimeSql(ownerUserId));

  const resolveScheduler = () => (typeof scheduler === 'function' ? scheduler() : scheduler);
  const resolveEmergency = () => (typeof emergencyControl === 'function' ? emergencyControl() : emergencyControl);
  const authOn = () => { try { return authGateEnabled() === true; } catch { return true; } };

  function nowMs() {
    let value;
    try { value = typeof now === 'function' ? now() : now; }
    catch { throw new StopControlRuntimeError('stop_control/clock-error', 'the stop control clock is unavailable', 500); }
    if (value instanceof Date) value = value.getTime();
    if (typeof value === 'string') value = Date.parse(value);
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new StopControlRuntimeError('stop_control/clock-error', 'the stop control clock returned an invalid time', 500);
    }
    return Math.trunc(value);
  }

  function resolveOwnerAccountId() {
    try {
      if (typeof ownerAccountId === 'function') {
        const value = ownerAccountId();
        if (typeof value === 'string' && value) return value;
      } else if (typeof ownerAccountId === 'string' && ownerAccountId) {
        return ownerAccountId;
      }
      const row = db.prepare('SELECT id FROM shall_accounts WHERE user_id = ?').get(ownerUserId)?.id ?? null;
      if (row) return row;
      if (!authOn()) {
        const user = db.prepare('SELECT id FROM users WHERE id = ?').get(ownerUserId);
        if (user) return `acc_${ownerUserId}`;
      }
      return null;
    } catch { return null; }
  }

  // ------------------------------------------------------------------ durable state

  function readRaw() {
    let row;
    try { row = db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(V7_STOP_CONTROL_STATE_KEY) ?? null; }
    catch { return { present: false, corrupt: true, doc: null, error: 'state-unavailable' }; }
    if (!row) return { present: false, corrupt: false, doc: null, error: null };
    try {
      const parsed = JSON.parse(row.value_json);
      if (!isRecord(parsed)
        || parsed.schema !== V7_STOP_CONTROL_STATE_SCHEMA
        || parsed.version !== V7_STOP_CONTROL_STATE_VERSION) {
        return { present: true, corrupt: true, doc: null, error: 'state-schema' };
      }
      const { integrity, ...bare } = parsed;
      if (typeof integrity !== 'string' || integrity !== integrityOf(bare)) {
        return { present: true, corrupt: true, doc: null, error: 'state-integrity' };
      }
      if (!isRecord(bare.state)) return { present: true, corrupt: true, doc: null, error: 'state-shape' };
      let state;
      try { state = validateStopState(bare.state); }
      catch { return { present: true, corrupt: true, doc: null, error: 'state-shape' }; }
      return { present: true, corrupt: false, doc: { ...bare, state }, error: null };
    } catch {
      return { present: true, corrupt: true, doc: null, error: 'state-parse' };
    }
  }

  function writeGates(snapshot) {
    db.exec('DELETE FROM stop_control_gates');
    const insert = db.prepare('INSERT OR REPLACE INTO stop_control_gates (barrier_id, kind, scope_type, scope_id) VALUES (?, ?, ?, ?)');
    for (const barrier of snapshot.barriers ?? []) {
      if (!barrier || barrier.status !== 'active') continue;
      const scope = barrier.scope ?? {};
      insert.run(String(barrier.id), String(barrier.kind), String(scope.type ?? 'global'), String(scope.id ?? ''));
    }
  }

  function writeFailClosedGate() {
    db.exec('DELETE FROM stop_control_gates');
    db.prepare('INSERT OR REPLACE INTO stop_control_gates (barrier_id, kind, scope_type, scope_id) VALUES (?, ?, ?, ?)')
      .run('__state_corrupt__', 'emergency', 'global', '');
  }

  let failClosedGate = false;

  function persistSnapshot(snapshot) {
    const at = isoOf(nowMs());
    const bare = {
      schema: V7_STOP_CONTROL_STATE_SCHEMA,
      version: V7_STOP_CONTROL_STATE_VERSION,
      updatedAt: at,
      state: snapshot,
    };
    const doc = { ...bare, integrity: integrityOf(bare) };
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare(`INSERT INTO workforce_settings (key, value_json, updated_at) VALUES (?, ?, ?)
                  ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`)
        .run(V7_STOP_CONTROL_STATE_KEY, JSON.stringify(doc), at);
      writeGates(snapshot);
      db.exec('COMMIT');
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch { /* no active transaction */ }
      throw error;
    }
    failClosedGate = false;
  }

  // ------------------------------------------------------------------ signal transport

  /** Per-request observation of a real scheduler cancel (never persisted). */
  const deliveryRecords = new Map();
  const activeDirectExecutions = new Map();

  function promptIdFromTaskId(taskId) {
    if (typeof taskId !== 'string' || !taskId.startsWith(V7_STOP_CONTROL_TASK_PREFIX)) return null;
    const rest = taskId.slice(V7_STOP_CONTROL_TASK_PREFIX.length);
    const sep = rest.lastIndexOf(':');
    if (sep <= 0) return null;
    const promptId = rest.slice(0, sep);
    const attempt = Number(rest.slice(sep + 1));
    if (!promptId || !Number.isSafeInteger(attempt) || attempt < 1) return null;
    return promptId;
  }

  function transport(signal) {
    const promptId = promptIdFromTaskId(signal.taskId);
    if (!promptId) {
      const direct = activeDirectExecutions.get(signal.taskId);
      if (!direct) throw new Error(`no cooperative cancel transport for task ${signal.taskId}`);
      try { direct.controller.abort(`stop-control:${signal.kind}:${signal.barrierId}`); } catch { /* already aborted */ }
      deliveryRecords.set(signal.id, {
        found: true, changed: true, status: 'cancelling', cancelling: true, activeWorker: true,
      });
      return;
    }
    const live = resolveScheduler();
    if (!live || typeof live.cancel !== 'function') throw new Error('the scheduler cooperative cancel transport is unavailable');
    const outcome = live.cancel(promptId, `stop-control:${signal.kind}:${signal.barrierId}`);
    const activeWorker = Boolean(live.active && typeof live.active.has === 'function' && live.active.has(promptId));
    deliveryRecords.set(signal.id, {
      found: outcome?.found === true,
      changed: outcome?.changed === true,
      status: outcome?.status ?? null,
      cancelling: outcome?.cancelling === true,
      activeWorker,
    });
  }

  /**
   * Mark a just-delivered signal acknowledged ONLY when the real scheduler
   * accepted the cooperative cancel for a live in-process worker. No signal =
   * no ack. A signal that was not delivered to an active worker (for example
   * after a restart with no local worker) stays pending for the explicit owner
   * ack route.
   */
  function applyDeliveryAcks(signals) {
    if (!Array.isArray(signals) || signals.length === 0) return [];
    const acked = [];
    for (const signal of signals) {
      const record = deliveryRecords.get(signal.id);
      if (!record) continue;
      if (!(record.found && record.changed && record.activeWorker)) continue;
      const current = controller.snapshot().signals.find((item) => item.id === signal.id);
      if (!current || !['pending', 'timed_out'].includes(current.ackState)) continue;
      try {
        controller.recordAck({
          taskId: signal.taskId,
          workerId: signal.workerId,
          state: 'acknowledged',
          signalId: signal.id,
          note: `cooperative cancel accepted by the live scheduler (${record.cancelling ? 'abort signalled' : `status ${record.status ?? 'unknown'}`})`,
        });
        acked.push({ signalId: signal.id, taskId: signal.taskId });
      } catch { /* an ack race must not undo the delivered barrier */ }
      deliveryRecords.delete(signal.id);
    }
    return acked;
  }

  // ------------------------------------------------------------------ controller lifecycle

  const boot = readRaw();
  const restoredState = !boot.corrupt && boot.present ? boot.doc.state : undefined;
  const controller = createStopController({
    clock: nowMs,
    persist: persistSnapshot,
    deliverSignal: transport,
    ...(restoredState ? { state: restoredState } : {}),
    ...(defaultAckTimeoutMs != null ? { defaultAckTimeoutMs } : {}),
  });

  if (boot.corrupt) {
    writeFailClosedGate();
    failClosedGate = true;
  } else if (restoredState) {
    // Rebuild the DB gate projection from the verified durable state after a
    // restart (the table is a cache of active barriers only).
    db.exec('BEGIN IMMEDIATE');
    try { writeGates(restoredState); db.exec('COMMIT'); }
    catch { try { db.exec('ROLLBACK'); } catch { /* ignore */ } }
    // A crash between "barrier persisted" and "signal delivered" leaves an
    // un-emitted signal. Re-deliver it now (same signal id) after re-persisting.
    const pendingSignals = restoredState.signals.filter((signal) => signal.emittedAt == null);
    if (pendingSignals.length > 0) {
      try { const delivered = controller.deliverPendingSignals(); applyDeliveryAcks(delivered); }
      catch { /* stays pending with deliveryError; sweep/owner retry can redeliver */ }
    }
  }

  /** Throws 503 when the persisted state is tampered / missing / diverged. */
  function expectHealthy() {
    const read = readRaw();
    if (read.corrupt) {
      if (!failClosedGate) { try { writeFailClosedGate(); } catch { /* still fail closed */ } failClosedGate = true; }
      failRuntime('stop_control/state_corrupt',
        'the persisted stop-control state failed integrity validation; stop-control routes and admission fail closed', 503);
    }
    const snapshot = controller.snapshot();
    if (!read.present) {
      if (snapshot.revision !== 0) {
        if (!failClosedGate) { try { writeFailClosedGate(); } catch { /* still fail closed */ } failClosedGate = true; }
        failRuntime('stop_control/state_corrupt', 'the persisted stop-control state is missing; fail closed', 503);
      }
      return;
    }
    if (read.doc.state.revision !== snapshot.revision
      || stableStringify(read.doc.state) !== stableStringify(snapshot)) {
      if (!failClosedGate) { try { writeFailClosedGate(); } catch { /* still fail closed */ } failClosedGate = true; }
      failRuntime('stop_control/state_corrupt', 'the persisted stop-control state diverged from the live ledger; fail closed', 503);
    }
    if (failClosedGate) {
      db.exec('BEGIN IMMEDIATE');
      try { writeGates(snapshot); db.exec('COMMIT'); failClosedGate = false; }
      catch { try { db.exec('ROLLBACK'); } catch { /* ignore */ } }
    }
  }

  // ------------------------------------------------------------------ scope helpers

  function ownerScopeFields() {
    const scope = {};
    const accountId = resolveOwnerAccountId();
    if (accountId) scope.accountId = accountId;
    return scope;
  }

  function claimScopeForProject(projectId, agentId = null) {
    const scope = {};
    if (typeof projectId === 'string' && projectId) scope.projectId = projectId;
    try {
      const project = db.prepare('SELECT workspace_id FROM projects WHERE id = ?').get(projectId);
      if (project?.workspace_id) scope.workspaceId = project.workspace_id;
    } catch { /* project lookup is best-effort; projectId already scopes the claim */ }
    if (typeof agentId === 'string' && agentId) scope.agentId = agentId;
    return { ...scope, ...ownerScopeFields() };
  }

  function scopeForPromptRun(run) {
    const scope = claimScopeForProject(run?.project_id ?? null);
    const ctx = parseJson(run?.context_json, {});
    const meta = parseJson(run?.metadata_json, {});
    const agentId = isRecord(ctx) && typeof ctx.agentId === 'string' && ctx.agentId
      ? ctx.agentId
      : (isRecord(meta) && typeof meta.agentId === 'string' && meta.agentId ? meta.agentId : null);
    if (agentId && !scope.agentId) scope.agentId = agentId;
    return scope;
  }

  function legacyEmergencyBlockers(scope) {
    const legacy = resolveEmergency();
    if (!legacy || typeof legacy.checkDispatch !== 'function') return [];
    const query = {};
    if (scope.accountId) query.accountId = scope.accountId;
    if (scope.workspaceId) query.workspaceId = scope.workspaceId;
    if (scope.projectId) query.projectId = scope.projectId;
    if (scope.agentId) query.agentId = scope.agentId;
    if (scope.taskId) query.taskId = scope.taskId;
    if (Object.keys(query).length === 0) return [];
    try {
      const result = legacy.checkDispatch(query);
      const blockers = result && result.allowed === false ? (result.blockers ?? []) : [];
      // EmergencyControlService's PAUSE controls keep their documented meaning:
      // they freeze dispatch (the claim trigger already blocks running) but
      // "queued preserved" remains allowed to exist. Only its stop controls
      // also block new prompt admission / retry here.
      return blockers.filter((blocker) => !['pause_workspace', 'pause_all_authorized_jobs'].includes(String(blocker?.control ?? '')));
    } catch { return []; }
  }

  /**
   * Runtime admission decision = pure stop-control ledger AND the existing
   * EmergencyControlService freeze flag. Never a second hold.
   */
  function admitClaim(input = {}) {
    expectHealthy();
    if (!isRecord(input)) failRuntime('stop/invalid-input', 'admitClaim input must be an object', 400);
    const scope = isRecord(input.scope) ? input.scope : {};
    const retry = input.retry === true;
    const ledgerDecision = controller.admitClaim({ scope, retry });
    if (!ledgerDecision.admitted) return ledgerDecision;
    const blockers = legacyEmergencyBlockers(scope);
    if (blockers.length > 0) {
      return {
        admitted: false,
        retry,
        code: 'emergency/dispatch-frozen',
        barrierIds: blockers.map((blocker) => blocker.stopId).filter(Boolean),
        barrierKind: 'emergency',
        emergencyBlockers: blockers,
        reason: 'dispatch is frozen by an active emergency stop',
      };
    }
    return ledgerDecision;
  }

  // ------------------------------------------------------------------ owner operations

  function statusPayload() {
    const view = controller.getView();
    return {
      ...view,
      // Same derived view under a nested key as well (the pure core returns
      // `view` to callers; status keeps the top-level fields for direct use).
      view,
      statusSchema: V7_STOP_CONTROL_STATUS_SCHEMA,
      stateKey: V7_STOP_CONTROL_STATE_KEY,
      stateSchema: V7_STOP_CONTROL_STATE_SCHEMA,
      workerId: V7_STOP_CONTROL_WORKER_ID,
      enabled: true,
      integrity: { algorithm: 'sha256', tamperEvident: true },
      transport: { kind: 'scheduler.cancel', killsProcesses: false, signalsOsProcesses: false },
    };
  }

  function status() {
    expectHealthy();
    return statusPayload();
  }

  /**
   * Strictly read-only health validation: the same fail-closed errors and codes
   * as expectHealthy(), but it never installs or repairs stop_control_gates.
   */
  function expectHealthyReadOnly() {
    const read = readRaw();
    if (read.corrupt) {
      failRuntime('stop_control/state_corrupt',
        'the persisted stop-control state failed integrity validation; stop-control routes and admission fail closed', 503);
    }
    const snapshot = controller.snapshot();
    if (!read.present) {
      if (snapshot.revision !== 0) {
        failRuntime('stop_control/state_corrupt', 'the persisted stop-control state is missing; fail closed', 503);
      }
      return;
    }
    if (read.doc.state.revision !== snapshot.revision
      || stableStringify(read.doc.state) !== stableStringify(snapshot)) {
      failRuntime('stop_control/state_corrupt', 'the persisted stop-control state diverged from the live ledger; fail closed', 503);
    }
  }

  /** Same payload as status() behind a strictly read-only health validation. */
  function statusReadOnly() {
    expectHealthyReadOnly();
    return statusPayload();
  }

  function snapshot() {
    return controller.snapshot();
  }

  function requestStop(input = {}) {
    expectHealthy();
    if (!isRecord(input)) failRuntime('stop/invalid-input', 'request body must be an object', 400);
    const actor = typeof input.actor === 'string' ? input.actor.trim() : '';
    if (!actor) failRuntime('stop-control/actor-required', 'an authenticated owner actor is required', 403);
    const allowed = ['kind', 'scope', 'reason', 'deadlineMs'];
    for (const key of Object.keys(input)) {
      if (!allowed.includes(key) && key !== 'actor') failRuntime('stop/invalid-input', `unsupported field: ${key}`, 400);
    }
    deliveryRecords.clear();
    const result = controller.requestStop({
      kind: input.kind,
      scope: input.scope,
      reason: input.reason,
      deadlineMs: input.deadlineMs,
      actor,
    });
    const acknowledged = applyDeliveryAcks(result.signals);
    // The acknowledgement the runtime just recorded changed the signal rows;
    // return the refreshed copies so the response agrees with the view.
    const signalIds = new Set(result.signals.map((signal) => signal.id));
    const signals = controller.snapshot().signals.filter((signal) => signalIds.has(signal.id));
    return { ...result, signals, acknowledged, view: controller.getView() };
  }

  function recordAck(input = {}) {
    expectHealthy();
    if (!isRecord(input)) failRuntime('stop/invalid-input', 'ack body must be an object', 400);
    const task = controller.snapshot().tasks.find((item) => item.taskId === input.taskId);
    if (!task) failRuntime('stop/task-not-found', `task ${String(input.taskId)} is not registered`, 404, { taskId: input.taskId });
    // The owner route is authenticated by the session; the ledger worker
    // identity is derived from the registered task, never from the request.
    const result = controller.recordAck({
      taskId: input.taskId,
      workerId: task.workerId,
      state: input.state,
      ...(input.signalId != null ? { signalId: input.signalId } : {}),
      ...(input.note != null ? { note: input.note } : {}),
    });
    return { ...result, view: controller.getView() };
  }

  function reportOutcome(input = {}) {
    expectHealthy();
    if (!isRecord(input)) failRuntime('stop/invalid-input', 'outcome body must be an object', 400);
    const task = controller.snapshot().tasks.find((item) => item.taskId === input.taskId);
    if (!task) failRuntime('stop/task-not-found', `task ${String(input.taskId)} is not registered`, 404, { taskId: input.taskId });
    const result = controller.reportTaskOutcome({
      taskId: input.taskId,
      outcome: input.outcome,
      ...(input.workerId != null ? { workerId: input.workerId } : {}),
    });
    return { ...result, view: controller.getView() };
  }

  function recordEffect(input = {}) {
    expectHealthy();
    if (!isRecord(input)) failRuntime('stop/invalid-input', 'effect body must be an object', 400);
    const result = controller.recordEffect({
      effectId: input.effectId,
      taskId: input.taskId,
      classification: input.classification,
      ...(input.label != null ? { label: input.label } : {}),
      ...(input.workerId != null ? { workerId: input.workerId } : {}),
    });
    return { ...result, view: controller.getView() };
  }

  function reconcileEffect(input = {}, actor = null) {
    expectHealthy();
    if (!isRecord(input)) failRuntime('stop/invalid-input', 'reconcile body must be an object', 400);
    const actorId = typeof actor === 'string' && actor ? actor : input.actor;
    if (typeof actorId !== 'string' || !actorId) failRuntime('stop-control/actor-required', 'an authenticated owner actor is required', 403);
    const result = controller.reconcileEffect({
      effectId: input.effectId,
      outcome: input.outcome,
      actor: actorId,
      evidence: input.evidence,
    });
    return { ...result, view: controller.getView() };
  }

  function sweep() {
    expectHealthy();
    deliveryRecords.clear();
    const timed = controller.sweepTimeouts();
    const delivered = controller.deliverPendingSignals();
    const acknowledged = applyDeliveryAcks(delivered);
    return { ...timed, deliveredSignals: delivered, acknowledged, view: controller.getView() };
  }

  function previewResume(input = {}) {
    expectHealthy();
    if (!isRecord(input)) failRuntime('stop/invalid-input', 'preview-resume body must be an object', 400);
    return controller.previewResume(input.barrierId == null ? {} : { barrierId: input.barrierId });
  }

  function resume(input = {}, actor = null) {
    expectHealthy();
    if (!isRecord(input)) failRuntime('stop/invalid-input', 'resume body must be an object', 400);
    const actorId = typeof actor === 'string' ? actor : (typeof actor?.userId === 'string' ? actor.userId : '');
    if (!actorId) failRuntime('stop-control/actor-required', 'an authenticated owner actor is required', 403);
    for (const key of Object.keys(input)) {
      if (!['confirm', 'barrierId', 'reauthorization', 'previewDigest', 'reason'].includes(key)) {
        failRuntime('stop/invalid-input', `unsupported field: ${key}`, 400);
      }
    }
    let reauth = null;
    if (isRecord(input.reauthorization)) {
      reauth = { ...input.reauthorization };
      if (!reauth.digest && typeof input.previewDigest === 'string' && input.previewDigest) reauth.digest = input.previewDigest;
      // The actor is the server-authenticated owner; it is never accepted
      // from the request body.
      reauth.actor = actorId;
      if (typeof reauth.grantedAt === 'string') reauth.grantedAt = Date.parse(reauth.grantedAt);
      if (typeof reauth.expiresAt === 'string') reauth.expiresAt = Date.parse(reauth.expiresAt);
    }
    // A missing reauthorization record is left to the pure core, which first
    // checks confirmation and the current-preview blockers
    // (stop/resume-blocked) before requiring fresh reauthorization.
    deliveryRecords.clear();
    const result = controller.resume({
      confirm: input.confirm,
      ...(input.barrierId != null ? { barrierId: input.barrierId } : {}),
      ...(reauth ? { reauthorization: reauth } : {}),
    });
    return { ...result, view: controller.getView() };
  }

  // ------------------------------------------------------------------ prompt admission

  function admissionError(decision) {
    return {
      status: 409,
      body: {
        error: decision.reason ?? 'a stop-control barrier blocks this claim',
        code: decision.code ?? 'stop/claim-revoked',
        barrierIds: Array.isArray(decision.barrierIds) ? decision.barrierIds : [],
        ...(decision.barrierKind ? { barrierKind: decision.barrierKind } : {}),
        ...(decision.emergencyBlockers ? { emergencyBlockers: decision.emergencyBlockers } : {}),
      },
    };
  }

  function corruptResponse(error) {
    return { status: 503, body: { error: error.message, code: error.code } };
  }

  /** Wrap the prompt queue operations used by the HTTP routes. */
  function wrapPromptQueueOperations(operations) {
    if (!operations || typeof operations.createPrompt !== 'function') return operations;
    return {
      ...operations,
      createPrompt(args) {
        const body = args?.body && typeof args.body === 'object' ? args.body : {};
        if (typeof body.projectId === 'string' && body.projectId) {
          try {
            const decision = admitClaim({
              scope: claimScopeForProject(body.projectId, typeof body.agentId === 'string' ? body.agentId : null),
            });
            if (!decision.admitted) return admissionError(decision);
          } catch (error) {
            if (error?.code === 'stop_control/state_corrupt') return corruptResponse(error);
            throw error;
          }
        }
        return operations.createPrompt(args);
      },
      retryPrompt(args) {
        const promptId = typeof args?.promptId === 'string' ? args.promptId : null;
        if (promptId) {
          let row = null;
          try { row = db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(promptId) ?? null; } catch { row = null; }
          if (row) {
            try {
              const decision = admitClaim({ scope: scopeForPromptRun(row), retry: true });
              if (!decision.admitted) return admissionError(decision);
            } catch (error) {
              if (error?.code === 'stop_control/state_corrupt') return corruptResponse(error);
              throw error;
            }
          }
        }
        return operations.retryPrompt(args);
      },
      // W577-F1: send-now is a dispatch request too. Before this gate, an
      // onBusy:'next' send-now on a busy lane returned 202 accepted and
      // persisted metadata_json.sendNowNext while a Stop barrier was active
      // (the prompt could not actually be claimed). Fail closed with the same
      // stop-control admission decision as create/retry, BEFORE any queue
      // marker or lane mutation (no scheduler.kick / no sendNowNext written).
      // A replay of a send-now commandId accepted before the barrier is also
      // refused while the barrier is active (same fail-closed admission
      // ordering as the existing createPrompt idempotency contract).
      sendNowPrompt(args) {
        const promptId = typeof args?.promptId === 'string' ? args.promptId : null;
        if (promptId) {
          let row = null;
          try { row = db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(promptId) ?? null; } catch { row = null; }
          if (row) {
            try {
              const decision = admitClaim({ scope: scopeForPromptRun(row) });
              if (!decision.admitted) return admissionError(decision);
            } catch (error) {
              if (error?.code === 'stop_control/state_corrupt') return corruptResponse(error);
              throw error;
            }
          }
        }
        return operations.sendNowPrompt(args);
      },
    };
  }

  // ---- direct POST /api/v1/execute/:workItemId (W374-D1) --------------------
  //
  // The direct path has no prompt row. It uses the same pure ledger and the
  // work item's project/workspace/owner-account (+ context agent) scope. An
  // admitted attempt becomes a ledger task `execution:<executionId>` whose
  // cooperative cancel aborts the request's AbortController (the runner gets
  // that signal): no OS process is killed. The real outcome is reported.
  function beginDirectExecution({ taskId, projectId, agentId = null, label = null } = {}) {
    expectHealthy();
    if (typeof taskId !== 'string' || !taskId) failRuntime('stop/invalid-input', 'taskId is required for a direct execution', 400);
    if (typeof projectId !== 'string' || !projectId) failRuntime('stop/invalid-input', 'projectId is required for a direct execution', 400);
    const scope = claimScopeForProject(projectId, agentId);
    const decision = admitClaim({ scope, taskId });
    if (!decision.admitted) return { admitted: false, ...admissionError(decision) };
    controller.registerTask({
      taskId,
      workerId: V7_STOP_CONTROL_WORKER_ID,
      scope,
      label: typeof label === 'string' && label ? label.slice(0, 300) : `direct execution ${taskId}`,
    });
    const abort = new AbortController();
    activeDirectExecutions.set(taskId, { controller: abort });
    return { admitted: true, taskId, scope, signal: abort.signal, decision };
  }

  function finishDirectExecution(taskId, result = null) {
    if (typeof taskId !== 'string' || !taskId) return { ok: false, code: 'stop/invalid-input' };
    const active = activeDirectExecutions.get(taskId) ?? null;
    activeDirectExecutions.delete(taskId);
    const aborted = active?.controller?.signal?.aborted === true;
    const status = isRecord(result) && typeof result.status === 'string' ? result.status : null;
    const outcome = aborted || status === 'cancelled' ? 'cancelled' : status === 'completed' ? 'completed' : 'failed';
    try {
      controller.reportTaskOutcome({ taskId, workerId: V7_STOP_CONTROL_WORKER_ID, outcome });
      return { ok: true, outcome };
    } catch (error) {
      return { ok: false, outcome, code: error?.code ?? 'stop/outcome-failed' };
    }
  }

  // ------------------------------------------------------------------ scheduler worker hook

  function taskIdForRun(run) {
    const attempt = Number.isSafeInteger(Number(run?.attempts)) && Number(run.attempts) > 0
      ? Number(run.attempts) : 1;
    return `${V7_STOP_CONTROL_TASK_PREFIX}${run.id}:${attempt}`;
  }

  function outcomeForResult(result, ctx, cancelRequested = false) {
    const signal = ctx?.signal;
    if (signal?.aborted) {
      const reason = String(signal.reason ?? '');
      // Graceful shutdown / lease loss return the prompt to the queue; the
      // attempt is not terminal and the ledger keeps the task active.
      if (reason === 'shutdown' || reason === 'lease-lost') return null;
      return 'cancelled';
    }
    const status = isRecord(result) && typeof result.status === 'string' ? result.status : null;
    // scheduler.#finalize forces a cancelled outcome when the row carries
    // cancel_requested; report the same terminal outcome the scheduler will.
    if (cancelRequested && (status === 'completed' || status === 'failed' || status === 'blocked' || status == null)) {
      return 'cancelled';
    }
    if (status === 'completed') return 'completed';
    if (status === 'cancelled') return 'cancelled';
    if (status === 'failed' || status === 'blocked') return 'failed';
    if (status === 'waiting' || status === 'queued' || status === 'paused') return null;
    return result == null ? 'completed' : 'failed';
  }

  function recordRunOutcome(taskId, result, ctx) {
    let cancelRequested = false;
    const promptId = promptIdFromTaskId(taskId);
    if (promptId) {
      try {
        cancelRequested = Number(db.prepare('SELECT cancel_requested FROM prompt_runs WHERE id = ?').get(promptId)?.cancel_requested ?? 0) === 1;
      } catch { cancelRequested = false; }
    }
    const outcome = outcomeForResult(result, ctx, cancelRequested);
    if (!outcome) return null;
    try {
      return controller.reportTaskOutcome({ taskId, outcome, workerId: V7_STOP_CONTROL_WORKER_ID });
    } catch { return null; /* task already terminal (owner reported first) or corrupt: keep worker result */ }
  }

  /**
   * Outermost scheduler worker wrapper: admission check, durable task
   * registration, real outcome reporting. Never kills an OS process and never
   * turns an abort into a fake completion.
   */
  function wrapPromptWorker(baseWorker) {
    if (typeof baseWorker !== 'function') return baseWorker;
    return async function stopControlPromptWorker(run, ctx) {
      if (!run || typeof run.id !== 'string' || !run.id) return baseWorker(run, ctx);
      const taskId = taskIdForRun(run);
      let registered = false;
      let scope = null;
      try {
        expectHealthy();
        scope = scopeForPromptRun(run);
        const decision = admitClaim({ scope });
        if (!decision.admitted) {
          // The DB trigger normally prevents this claim. This is defense in
          // depth for a barrier created between claim and worker start.
          return {
            status: 'cancelled',
            error: `stop control revoked this claim (${decision.code})`,
            code: decision.code,
          };
        }
        controller.registerTask({
          taskId,
          workerId: V7_STOP_CONTROL_WORKER_ID,
          scope,
          label: `prompt ${run.id} attempt ${run.attempts ?? 1}`,
        });
        registered = true;
      } catch (error) {
        if (error?.code === 'stop_control/state_corrupt') {
          return {
            status: 'cancelled',
            error: 'stop control state failed integrity validation; claim was not executed',
            code: 'stop_control/state_corrupt',
          };
        }
        // A registration failure must not silently authorise execution when
        // the ledger could not durably record the attempt: fail closed only
        // for the integrity path above; other bookkeeping faults are handled
        // below without changing the real worker result.
        registered = false;
      }

      let result; let caught = null;
      try { result = await baseWorker(run, ctx); }
      catch (error) { caught = error; }
      if (registered) recordRunOutcome(taskId, caught ? { status: ctx?.signal?.aborted ? 'cancelled' : 'failed', error: String(caught?.message ?? caught) } : result, ctx);
      if (caught) throw caught;
      return result;
    };
  }

  // ------------------------------------------------------------------ scheduler claim guard
  //
  // W356-D1 — a scoped barrier must not starve out-of-scope queued work. The
  // scheduler's candidate SELECT is gate-blind, so the blocked candidate is
  // re-selected after every trigger abort (scheduler.tick_failed spin).
  // DurablePromptScheduler is outside this workstream's file scope, so once a
  // stop-control trigger abort is observed we add the SAME gate predicate to
  // the scheduler's candidate SELECT through the shared SQLite handle: blocked
  // candidates are skipped and an eligible out-of-scope candidate is claimed
  // in the same tick. The gate table is the single source of truth, so
  // releasing a barrier makes its rows claimable again with no further state.
  // The trigger still aborts a blocked claim (the fail-closed floor and the
  // scheduler.tick_failed evidence).
  //
  // W356-D4 — a tampered ledger must fail closed at claim time, without a
  // preceding stop-control route call. Every guarded tick validates the
  // durable ledger BEFORE the scheduler's claim transaction; a corrupt /
  // missing / diverged state installs the fail-closed global gate first, so
  // the unmodified scheduler's UPDATE is rejected by the trigger instead of
  // claiming (and later cancelling) the first queued prompt.

  const CLAIM_CANDIDATE_PREFIX = 'SELECT r.id, r.project_id';
  const CLAIM_CANDIDATE_ANCHOR = "WHERE r.status = 'queued' AND r.cancel_requested = 0";
  let claimGateFilterActive = false;
  let claimQueryGateInstalled = false;

  function gateAwareCandidateSql(sql) {
    // The scheduler query may select extra columns (e.g. conversation_id,
    // context_json for the archive gate) between the id/project pair and
    // FROM; match the prefix and table instead of one historical full string.
    if (typeof sql !== 'string' || !sql.trimStart().startsWith(CLAIM_CANDIDATE_PREFIX)) return null;
    if (!sql.includes(' FROM prompt_runs r')) return null;
    if (!sql.includes(CLAIM_CANDIDATE_ANCHOR)) return null;
    // The claim's attempt number AFTER the UPDATE is attempts + 1 (the trigger
    // sees the already-incremented NEW.attempts), so the candidate SELECT uses
    // the same prospective attempt for the ledger taskId.
    const predicate = gateMatchSql('r', ownerUserId, '(r.attempts + 1)');
    return sql.replace(CLAIM_CANDIDATE_ANCHOR, `${CLAIM_CANDIDATE_ANCHOR}\n          AND NOT ${predicate}`);
  }

  function installClaimQueryGate() {
    if (claimQueryGateInstalled) return;
    claimQueryGateInstalled = true;
    const basePrepare = db.prepare;
    db.prepare = function stopControlGateAwarePrepare(sql, ...rest) {
      if (claimGateFilterActive) {
        const rewritten = gateAwareCandidateSql(sql);
        if (rewritten) return basePrepare.call(this, rewritten, ...rest);
      }
      return basePrepare.call(this, sql, ...rest);
    };
  }

  function stopBarrierTickFailureCount() {
    try {
      return Number(db.prepare(
        "SELECT COUNT(*) AS c FROM audit_events WHERE action = 'scheduler.tick_failed' AND payload_json LIKE '%stop control barrier active%'",
      ).get()?.c ?? 0);
    } catch { return 0; }
  }

  function installSchedulerClaimGuard() {
    const live = resolveScheduler();
    if (!live || typeof live.tick !== 'function' || live[SCHEDULER_CLAIM_GUARD] === true) return;
    installClaimQueryGate();
    const schedulerTick = live.tick;
    const guardedTick = function stopControlClaimGuardTick() {
      // W356-D4: validate the durable ledger before the claim transaction.
      // expectHealthy installs the global __state_corrupt__ gate when the
      // persisted state is not trusted; the trigger then rejects the claim.
      try { expectHealthy(); }
      catch (error) {
        if (error?.code !== 'stop_control/state_corrupt') throw error;
      }
      const failedBefore = stopBarrierTickFailureCount();
      const result = schedulerTick.call(this);
      const failedAfter = stopBarrierTickFailureCount();
      if (failedAfter > failedBefore && !claimGateFilterActive) {
        // W356-D1: the trigger rejected a gate-blocked candidate (audited).
        // Make the candidate SELECT gate-aware and retry this tick once so an
        // eligible out-of-scope row is claimed without another poll and the
        // blocked row is never reselected in a tight tick_failed loop.
        claimGateFilterActive = true;
        schedulerTick.call(this);
      }
      return result;
    };
    live.tick = guardedTick;
    live[SCHEDULER_CLAIM_GUARD] = true;
  }

  installSchedulerClaimGuard();

  return {
    stateKey: V7_STOP_CONTROL_STATE_KEY,
    workerId: V7_STOP_CONTROL_WORKER_ID,
    status,
    statusReadOnly,
    snapshot,
    requestStop,
    recordAck,
    reportOutcome,
    recordEffect,
    reconcileEffect,
    sweep,
    previewResume,
    resume,
    admitClaim,
    beginDirectExecution,
    finishDirectExecution,
    directExecutionScope: (projectId, agentId = null) => claimScopeForProject(projectId, agentId),
    taskIdForRun,
    scopeForPromptRun,
    wrapPromptQueueOperations,
    wrapPromptWorker,
    // exported for the app.js emergency-link bridge / tests
    isCorrupt: () => readRaw().corrupt,
  };
}
