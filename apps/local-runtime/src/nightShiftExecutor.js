// V7 C1 follow-up — Night Shift executor: persisted NightShiftController
// session -> real prompt_runs rows for the existing DurablePromptScheduler.
//
// The pure controller (packages/shall-product/src/nightShift.js) decides what
// may run, in which window, within which budget / parallelism / write scopes
// and after which explicit approvals. This module only materialises the
// controller's chosen operation as an ordinary owner prompt and reports the
// real prompt outcome back to the controller.
//
// Hard boundaries (see docs/implementation/workstreams/v7-nightshift-execution.md):
//   * an owner/route or an explicit `autoRunNightShift` tick drives the loop;
//     nothing here starts a timer, a model or a paid provider call;
//   * only controller-approved safe categories are ever materialized; the
//     executor re-checks category / tools / project / consumed approval before
//     writing a prompt row (defence in depth next to the controller);
//   * dispatch reservation + prompt insert + controller state persistence
//     commit in one BEGIN IMMEDIATE transaction with a stable commandId
//     `ns:<sessionId>:<taskId>:<attempt>` and a unique prompt expression index,
//     so a duplicate/concurrent tick can never create a second prompt;
//   * stop/expiry checkpoint signals never kill an active prompt: queued or
//     waiting linked prompts are cancelled before they can start, running
//     prompts are only marked (metadata + durable ack ledger) and may drain;
//   * prompt outcomes settle the controller through reportResult (worker
//     wrapper) or completion reconciliation in tick; terminal states that the
//     controller cannot express (cancelled) stay in_flight for explicit owner
//     reconciliation after stop / expiry.

import {
  NightShiftController,
  NightShiftError,
  NIGHT_SHIFT_SAFE_CATEGORIES,
} from '../../../packages/shall-product/src/nightShift.js';

export const NIGHT_SHIFT_EXECUTION_SCHEMA = 'shall.nightShift.execution.v1';
export const NIGHT_SHIFT_ACK_SCHEMA = 'shall.nightShift.acks.v1';
export const NIGHT_SHIFT_COMMAND_PREFIX = 'ns:';
export const NIGHT_SHIFT_STATE_KEY = 'v7.nightshift.state.v1';
export const NIGHT_SHIFT_ACK_KEY = 'v7.nightshift.execution-acks.v1';
export const NIGHT_SHIFT_EXECUTOR_DEFAULT_LIMIT = 8;

const isRecord = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

function parseJsonRecord(raw) {
  try {
    const parsed = JSON.parse(raw ?? '{}');
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function errorMessage(error) {
  return String(error?.message ?? error ?? 'unknown night shift executor error').slice(0, 1000);
}

function iso(ms) {
  return new Date(ms).toISOString();
}

/**
 * Stable, unique idempotency key for exactly one Night Shift task attempt.
 * The colon-joined form is part of the persisted prompt metadata contract.
 */
export function nightShiftCommandId(sessionId, taskId, attempt) {
  if (typeof sessionId !== 'string' || !sessionId) {
    throw new NightShiftError('nightshift/invalid-argument', 'sessionId is required for the Night Shift commandId');
  }
  if (typeof taskId !== 'string' || !taskId) {
    throw new NightShiftError('nightshift/invalid-argument', 'taskId is required for the Night Shift commandId');
  }
  if (!Number.isSafeInteger(attempt) || attempt < 1) {
    throw new NightShiftError('nightshift/invalid-argument', 'attempt must be a positive integer for the Night Shift commandId');
  }
  return `${NIGHT_SHIFT_COMMAND_PREFIX}${sessionId}:${taskId}:${attempt}`;
}

/**
 * Prompt text materialized for a dispatched safe task. The controller's task
 * spec has no free-form instruction field, so the text is built only from the
 * confirmed task fields; nothing from a caller body is interpolated.
 */
export function buildNightShiftPromptText(task, sessionId = null) {
  if (!isRecord(task) || typeof task.id !== 'string' || !task.id) {
    throw new NightShiftError('nightshift/invalid-argument', 'a dispatched task is required to build the prompt text');
  }
  const lines = [];
  lines.push(`Night Shift task: ${typeof task.title === 'string' && task.title.trim() ? task.title.trim() : task.id}`);
  lines.push(`Task id: ${task.id}`);
  if (typeof sessionId === 'string' && sessionId) lines.push(`Session: ${sessionId}`);
  lines.push(`Category: ${task.category}`);
  lines.push(`Attempt: ${task.attempt ?? task.attempts ?? 1}`);
  lines.push(`Allowed tools: ${Array.isArray(task.tools) && task.tools.length ? task.tools.join(', ') : '(none)'}`);
  if (Array.isArray(task.writeScopes) && task.writeScopes.length) {
    lines.push(`Write scopes: ${task.writeScopes.join(', ')}`);
  }
  lines.push('');
  lines.push('This is an owner-approved, policy-bounded Night Shift task. Work only inside the listed write scopes and allowed tools.');
  lines.push('Do not perform external writes, purchases, publications, irreversible deletes, external messaging, account changes or privilege escalation.');
  lines.push('Report what you changed and the verification you ran. Do not claim work you did not perform.');
  return lines.join('\n');
}

export function nightShiftPromptTitle(task, promptText = '') {
  const title = typeof task?.title === 'string' ? task.title.trim() : '';
  return (title || (typeof promptText === 'string' && promptText.trim().split('\n')[0]) || 'Night Shift task').slice(0, 240);
}

/** True only when the persisted prompt really is the attempt the executor created. */
function promptLinkMatches(row, expected) {
  const meta = parseJsonRecord(row?.metadata_json);
  const link = isRecord(meta.nightShift) ? meta.nightShift : null;
  if (!link) return false;
  if (meta.commandId !== expected.commandId) return false;
  if (link.version !== 1) return false;
  if (link.sessionId !== expected.sessionId) return false;
  if (link.taskId !== expected.taskId) return false;
  if (Number(link.attempt) !== Number(expected.attempt)) return false;
  if (link.projectId !== expected.projectId) return false;
  if (row.project_id !== expected.projectId) return false;
  if (typeof expected.dispatchId === 'string' && link.dispatchId !== expected.dispatchId) return false;
  return true;
}

/** Re-check at materialization time what the controller already guaranteed. */
function assertSafeDispatch(decision, sessionConfig, taskState) {
  const task = decision.task;
  const fail = (code, message) => { throw new NightShiftError(code, message); };
  if (!isRecord(task)) fail('nightshift/invalid-argument', 'dispatch decision has no task payload');
  if (!NIGHT_SHIFT_SAFE_CATEGORIES.includes(task.category)) {
    fail('nightshift/forbidden-category', `category ${String(task.category)} is not a safe Night Shift category`);
  }
  if (!Array.isArray(sessionConfig?.allowedTools)) fail('nightshift/invalid-state', 'session config has no allowedTools');
  for (const tool of Array.isArray(task.tools) ? task.tools : []) {
    if (!sessionConfig.allowedTools.includes(tool)) {
      fail('nightshift/tool-not-allowed', `tool ${String(tool)} is not in the confirmed allowedTools`);
    }
  }
  if (!Array.isArray(sessionConfig?.selectedProjects) || !sessionConfig.selectedProjects.includes(task.projectId)) {
    fail('nightshift/project-not-selected', `project ${String(task.projectId)} is not in the confirmed selectedProjects`);
  }
  if (!Number.isSafeInteger(task.estimatedMaxMinor) || task.estimatedMaxMinor < 0) {
    fail('nightshift/unbounded-cost', 'task has no finite non-negative estimatedMaxMinor');
  }
  if (task.requiresApproval === true && taskState?.approval?.status !== 'consumed') {
    fail('nightshift/approval-not-consumed', `task ${task.id} requires a consumed approval before dispatch`);
  }
  if (!taskState || taskState.status !== 'in_flight' || taskState.attempts !== task.attempt) {
    fail('nightshift/task-not-in-flight', `task ${task.id} is not the in_flight attempt being dispatched`);
  }
  return true;
}

export class NightShiftExecutor {
  /**
   * @param {object} options
   * @param {object} options.db canonical SQLite store (67 migrations)
   * @param {object} options.scheduler DurablePromptScheduler (`kick`/`cancel`)
   * @param {(input:object)=>object} options.materializePrompt creates the real
   *   prompt_runs row + execution context inside the caller's transaction
   * @param {() => (number|string|Date)} [options.clock] injectable clock
   * @param {string} [options.stateKey] workforce_settings key of the controller
   * @param {string} [options.acknowledgeKey] workforce_settings key of the ack ledger
   * @param {string} [options.actor] controller actor sentinel (default 'owner')
   * @param {(input:object)=> (number|null)} [options.actualCostMinor] optional
   *   actual-cost seam; the default reads `actualCostMinor`/`costMinor` from
   *   the worker outcome and otherwise reports UNKNOWN (never zero)
   * @param {object|null} [options.spending] optional unified spending runtime
   *   (v7.1 P0-04). When supplied, each tick upserts the session's confirmed
   *   maxSpendMinor as an overnight_session budget node + unattended profile
   *   in the ONE SpendingAuthority and settles terminal prompt reservations
   *   before reporting the authority's actual back to the controller. The
   *   pure controller's own reservedMinor remains a planning mirror; the
   *   authority makes the one real hold per prompt attempt.
   * @param {number} [options.limit] max prompts materialized per tick (1..64)
   */
  constructor({
    db, scheduler, materializePrompt, clock, now,
    stateKey = NIGHT_SHIFT_STATE_KEY,
    acknowledgeKey = NIGHT_SHIFT_ACK_KEY,
    actor = 'owner',
    authorizedActors,
    actualCostMinor = null,
    spending = null,
    limit = NIGHT_SHIFT_EXECUTOR_DEFAULT_LIMIT,
    onError = null,
  } = {}) {
    if (!db || typeof db.prepare !== 'function' || typeof db.exec !== 'function') {
      throw new Error('NightShiftExecutor requires a SQLite store handle');
    }
    if (!scheduler || typeof scheduler.kick !== 'function' || typeof scheduler.cancel !== 'function') {
      throw new Error('NightShiftExecutor requires the durable prompt scheduler');
    }
    if (typeof materializePrompt !== 'function') {
      throw new Error('NightShiftExecutor requires a prompt materializer');
    }
    if (!Number.isInteger(limit) || limit < 1 || limit > 64) {
      throw new Error('NightShiftExecutor limit must be an integer between 1 and 64');
    }
    if (typeof stateKey !== 'string' || !stateKey) throw new Error('NightShiftExecutor requires a stateKey');
    if (typeof acknowledgeKey !== 'string' || !acknowledgeKey) throw new Error('NightShiftExecutor requires an acknowledgeKey');
    if (typeof actor !== 'string' || !actor) throw new Error('NightShiftExecutor requires an actor');
    const actors = Array.isArray(authorizedActors) && authorizedActors.length ? [...authorizedActors] : [actor];
    const clockFn = typeof clock === 'function' ? clock : (typeof now === 'function' ? now : () => Date.now());
    this.db = db;
    this.scheduler = scheduler;
    this.materializePrompt = materializePrompt;
    this.clock = clockFn;
    this.now = clockFn;
    this.stateKey = stateKey;
    this.acknowledgeKey = acknowledgeKey;
    this.actor = actor;
    this.authorizedActors = actors;
    this.actualCostMinor = typeof actualCostMinor === 'function' ? actualCostMinor : null;
    this.spending = spending && typeof spending === 'object' ? spending : null;
    this.limit = limit;
    this.onError = typeof onError === 'function' ? onError : null;
    this.lastError = null;
    this.started = false;
  }

  #nowMs() {
    const raw = this.clock();
    const ms = raw instanceof Date ? raw.getTime()
      : (typeof raw === 'number' ? raw : (typeof raw === 'string' ? Date.parse(raw) : NaN));
    if (!Number.isFinite(ms)) throw new Error('NightShiftExecutor clock must return a valid Date, epoch ms or ISO string');
    return ms;
  }

  #reportError(error, context = 'tick') {
    this.lastError = error;
    if (this.onError) {
      try { this.onError(error, context); } catch { /* error reporting must never break the executor */ }
    }
  }

  #loadController() {
    let row;
    try {
      row = this.db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(this.stateKey) ?? null;
    } catch (error) {
      throw new NightShiftError('nightshift/store-unreadable', `Night Shift state store is unreadable: ${errorMessage(error)}`);
    }
    if (!row) {
      return {
        controller: new NightShiftController({
          clock: () => this.clock(),
          authorizedActors: this.authorizedActors,
          persist: (serialized) => { this.#writeState(serialized); },
        }),
        existed: false,
      };
    }
    if (typeof row.value_json !== 'string' || !row.value_json.trim()) {
      throw new NightShiftError('nightshift/invalid-state', 'persisted Night Shift state is empty');
    }
    let document;
    try { document = JSON.parse(row.value_json); }
    catch { throw new NightShiftError('nightshift/invalid-state', 'persisted Night Shift state is not valid JSON'); }
    const controller = NightShiftController.restore(document, {
      clock: () => this.clock(),
      authorizedActors: this.authorizedActors,
      persist: (serialized) => { this.#writeState(serialized); },
    });
    return { controller, existed: true };
  }

  #writeState(serialized) {
    const text = typeof serialized === 'string' ? serialized : JSON.stringify(serialized);
    this.db.prepare(`INSERT INTO workforce_settings (key, value_json, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`)
      .run(this.stateKey, text, iso(this.#nowMs()));
  }

  #readAcks() {
    let row = null;
    try {
      row = this.db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(this.acknowledgeKey) ?? null;
    } catch { row = null; }
    if (row && typeof row.value_json === 'string') {
      try {
        const parsed = JSON.parse(row.value_json);
        if (isRecord(parsed) && isRecord(parsed.acks)) {
          return { schema: NIGHT_SHIFT_ACK_SCHEMA, version: 1, acks: { ...parsed.acks } };
        }
      } catch { /* the ack ledger is traceability only; rebuild it from controller signals */ }
    }
    return { schema: NIGHT_SHIFT_ACK_SCHEMA, version: 1, acks: {} };
  }

  #writeAcks(ledger) {
    this.db.prepare(`INSERT INTO workforce_settings (key, value_json, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`)
      .run(this.acknowledgeKey, JSON.stringify(ledger), iso(this.#nowMs()));
  }

  #promptsByCommandId(commandId) {
    return this.db.prepare(`SELECT * FROM prompt_runs
      WHERE json_extract(COALESCE(metadata_json, '{}'), '$.commandId') = ?
      ORDER BY rowid ASC`).all(commandId);
  }

  #initiatorId(row) {
    const ctx = parseJsonRecord(row?.context_json);
    return typeof ctx.initiatingUserId === 'string' ? ctx.initiatingUserId : null;
  }

  #newAckSummary(at) {
    return {
      schema: NIGHT_SHIFT_ACK_SCHEMA,
      at,
      signalsAcknowledged: 0,
      acknowledgedSignals: [],
      promptsCancelled: 0,
      activePromptsSignaled: 0,
      expiredSettled: 0,
      errors: [],
    };
  }

  /**
   * Apply every not-yet-acknowledged controller checkpoint signal:
   *   - queued/waiting attempt prompt -> scheduler.cancel (it never started);
   *   - running attempt prompt        -> metadata mark ONLY (no kill/abort);
   *   - anything else                 -> ack only.
   * The ack ledger is a separate workforce_settings KV row (traceability only).
   */
  #acknowledgeSignals(controller, summary) {
    let signals;
    try { signals = controller.signals(); } catch { return false; }
    if (!Array.isArray(signals) || signals.length === 0) return false;
    let stateMutated = false;
    const ledger = this.#readAcks();
    const nowIso = iso(this.#nowMs());
    let dirty = false;
    let sessionId = null;
    try { sessionId = controller.status().sessionId ?? null; } catch { sessionId = null; }

    for (const signal of signals) {
      if (!isRecord(signal) || typeof signal.id !== 'string' || ledger.acks[signal.id]) continue;
      const ack = {
        signalId: signal.id,
        kind: signal.kind,
        taskId: signal.taskId,
        epoch: signal.epoch,
        reason: signal.reason,
        requestedAt: signal.at,
        acknowledgedAt: nowIso,
        promptId: null,
        promptStatus: null,
        action: 'no_prompt',
      };
      let task = null;
      try { task = controller.task(signal.taskId); } catch { task = null; }
      if (task && sessionId) {
        ack.attempt = task.attempts;
        let commandId = null;
        try { commandId = nightShiftCommandId(sessionId, task.id, task.attempts); } catch { commandId = null; }
        const rows = commandId ? this.#promptsByCommandId(commandId) : [];
        const match = rows.find((row) => {
          const parsed = parseJsonRecord(row.metadata_json);
          const link = isRecord(parsed.nightShift) ? parsed.nightShift : null;
          return Boolean(link) && link.sessionId === sessionId && link.taskId === task.id
            && Number(link.attempt) === Number(task.attempts) && parsed.commandId === commandId;
        });
        if (match) {
          ack.promptId = match.id;
          ack.promptStatus = match.status;
          if (match.status === 'queued' || match.status === 'waiting') {
            try {
              const cancelled = this.scheduler.cancel(match.id, `night shift checkpoint (${String(signal.reason ?? 'stop')})`);
              if (cancelled?.changed) {
                ack.action = 'not_started_cancelled';
                summary.promptsCancelled += 1;
              } else {
                ack.action = 'cancel_noop';
              }
            } catch (error) {
              ack.action = 'cancel_error';
              ack.error = errorMessage(error);
              summary.errors.push({ taskId: task.id, message: ack.error });
            }
            // Window expiry is terminal for this controller: the cancelled
            // prompt never ran (actual cost 0 is truthful) and no owner
            // resume is possible, so settle this attempt so its reservation
            // and in_flight count do not stay stuck. Owner stops / stop-rule
            // stops keep the task in_flight for explicit reconciliation.
            if (signal.reason === 'expired' && task.status === 'in_flight' && ack.action !== 'cancel_error') {
              try {
                const reported = controller.reportResult(task.id, {
                  outcome: 'failed', retryable: false, actualCostMinor: 0,
                  error: 'Night Shift prompt was cancelled before start at window expiry',
                });
                ack.action = 'not_started_cancelled_expired';
                ack.settledExpiredAttempt = { outcome: 'failed', taskStatus: reported.taskStatus, actualCostMinor: 0 };
                summary.expiredSettled = (summary.expiredSettled ?? 0) + 1;
                stateMutated = true;
              } catch (error) {
                ack.error = errorMessage(error);
                summary.errors.push({ taskId: task.id, message: ack.error });
              }
            }
          } else if (match.status === 'running') {
            // Never kill or abort an active prompt. Mark the durable row and
            // let the worker finish / be reconciled explicitly by the owner.
            try {
              const fresh = this.db.prepare('SELECT metadata_json FROM prompt_runs WHERE id = ?').get(match.id);
              const meta = parseJsonRecord(fresh?.metadata_json);
              const link = isRecord(meta.nightShift) ? meta.nightShift : null;
              if (link) {
                meta.nightShift = {
                  ...link,
                  checkpoint: {
                    signalId: signal.id,
                    epoch: signal.epoch,
                    reason: signal.reason,
                    requestedAt: signal.at,
                    acknowledgedAt: nowIso,
                    action: 'active_no_kill',
                  },
                };
                this.db.prepare('UPDATE prompt_runs SET metadata_json = ?, updated_at = ? WHERE id = ?')
                  .run(JSON.stringify(meta), nowIso, match.id);
                ack.action = 'active_no_kill';
                summary.activePromptsSignaled += 1;
              } else {
                ack.action = 'no_active_prompt';
              }
            } catch (error) {
              ack.action = 'mark_error';
              ack.error = errorMessage(error);
              summary.errors.push({ taskId: task.id, message: ack.error });
            }
          } else {
            ack.action = 'no_active_prompt';
          }
        }
      }
      ledger.acks[signal.id] = ack;
      dirty = true;
      summary.signalsAcknowledged += 1;
      summary.acknowledgedSignals.push(ack);
    }
    if (dirty) this.#writeAcks(ledger);
    return stateMutated;
  }

  #actualCostFor({ prompt, result, task, session }) {
    if (this.actualCostMinor) {
      try {
        const value = this.actualCostMinor({
          prompt: prompt ? { id: prompt.id, status: prompt.status } : null,
          result,
          task: task ? { id: task.id, title: task.title, projectId: task.projectId, category: task.category, attempt: task.attempts ?? task.attempt } : null,
          session: session ? { id: session.id, currency: session.config?.currency ?? session.currency ?? null } : null,
        });
        if (Number.isSafeInteger(value) && value >= 0) return value;
      } catch (error) {
        this.#reportError(error, 'actualCostMinor');
      }
    }
    if (isRecord(result)) {
      for (const field of ['actualCostMinor', 'costMinor']) {
        const value = result[field];
        if (Number.isSafeInteger(value) && value >= 0) return value;
      }
    }
    // Unknown is NEVER zero: the caller omits actualCostMinor so the pure
    // controller records an unresolved unknown-cost entry.
    return null;
  }

  #markPromptOutcome(promptId, outcome) {
    try {
      const row = this.db.prepare('SELECT metadata_json FROM prompt_runs WHERE id = ?').get(promptId);
      if (!row) return;
      const meta = parseJsonRecord(row.metadata_json);
      if (!isRecord(meta.nightShift)) return;
      meta.nightShift = { ...meta.nightShift, outcome };
      this.db.prepare('UPDATE prompt_runs SET metadata_json = ? WHERE id = ?')
        .run(JSON.stringify(meta), promptId);
    } catch { /* traceability only; never change the real outcome */ }
  }

  /**
   * Settle one controller task from a real prompt outcome. Returns true when
   * reportResult was applied. `cancelled`, `waiting`, `queued` and `paused`
   * are deliberately NOT reported: the controller has no cancelled report and
   * a paused prompt may resume; both wait for explicit reconciliation / a
   * later real terminal prompt status.
   */
  #reportPromptOutcome(controller, session, promptRow, task, result, { via }, summary) {
    const status = isRecord(result) && typeof result.status === 'string' ? result.status : 'completed';
    if (status === 'cancelled' || status === 'waiting' || status === 'queued' || status === 'paused') return false;
    let outcome = 'succeeded';
    let retryable;
    if (status === 'completed') {
      outcome = 'succeeded';
    } else {
      outcome = 'failed';
      // A worker-reported failure is retryable under the controller's maxRetries
      // policy; a policy `blocked` (or unknown worker status) is not.
      retryable = status === 'failed';
    }
    const actual = this.#actualCostFor({ prompt: promptRow, result, task, session });
    const input = { outcome };
    if (actual !== null) input.actualCostMinor = actual;
    if (outcome === 'failed') {
      input.error = String((isRecord(result) && result.error) || `night shift prompt ${status}`).slice(0, 500);
      if (retryable !== undefined) input.retryable = retryable;
    }
    let reported;
    try {
      reported = controller.reportResult(task.id, input);
    } catch (error) {
      summary.errors.push({ taskId: task.id, message: errorMessage(error), code: error?.code ?? null });
      return false;
    }
    if (outcome === 'failed') summary.failures += 1;
    if (!Array.isArray(summary.results)) summary.results = [];
    summary.results.push({
      taskId: task.id,
      attempt: task.attempts,
      outcome,
      taskStatus: reported.taskStatus,
      retryScheduled: reported.retryScheduled,
      finalFailure: reported.finalFailure,
      actualKnown: reported.actualKnown,
      stopTriggered: reported.stopTriggered,
      stopRule: reported.stopRule ?? null,
      via,
    });
    this.#markPromptOutcome(promptRow.id, {
      taskId: task.id,
      attempt: task.attempts,
      outcome,
      taskStatus: reported.taskStatus,
      retryScheduled: reported.retryScheduled,
      stopTriggered: reported.stopTriggered,
      actualKnown: reported.actualKnown,
      reportedAt: iso(this.#nowMs()),
      via,
    });
    return true;
  }

  /** Completion reconciliation: settle in_flight tasks whose linked prompt is terminal. */
  #reconcileTerminalPrompts(controller, session, summary) {
    let status;
    try { status = controller.status(); } catch { return; }
    for (const task of status.tasks) {
      if (task.status !== 'in_flight') continue;
      let commandId;
      try { commandId = nightShiftCommandId(session.id, task.id, task.attempts); } catch { continue; }
      const rows = this.#promptsByCommandId(commandId);
      const expected = {
        commandId, sessionId: session.id, taskId: task.id,
        attempt: task.attempts, dispatchId: task.lastDispatchId, projectId: task.projectId,
      };
      const match = rows.find((row) => promptLinkMatches(row, expected));
      if (!match) {
        if (rows.length > 0) {
          summary.errors.push({ taskId: task.id, code: 'nightshift/prompt-link-conflict', message: `commandId ${commandId} does not match the current attempt link` });
        }
        continue;
      }
      let result = null;
      if (match.status === 'completed') result = { status: 'completed' };
      else if (match.status === 'failed' || match.status === 'blocked') {
        result = { status: match.status, error: match.error ?? `night shift prompt ${match.status}` };
      }
      if (!result) continue; // queued / running / waiting / cancelled: not auto-settled
      if (this.#reportPromptOutcome(controller, session, match, task, result, { via: 'reconcile' }, summary)) {
        summary.reconciled += 1;
      }
    }
  }

  #reportDispatchFailure(controller, task, message, summary) {
    summary.failures += 1;
    const error = String(message ?? 'night shift dispatch failed').slice(0, 500);
    try {
      const reported = controller.reportResult(task.id, { outcome: 'failed', retryable: false, actualCostMinor: 0, error });
      if (!Array.isArray(summary.results)) summary.results = [];
      summary.results.push({
        taskId: task.id, attempt: task.attempt ?? null, outcome: 'failed', taskStatus: reported.taskStatus,
        retryScheduled: reported.retryScheduled, finalFailure: reported.finalFailure, actualKnown: reported.actualKnown,
        stopTriggered: reported.stopTriggered, stopRule: reported.stopRule ?? null, via: 'materialize',
      });
    } catch (reportError) {
      summary.errors.push({ taskId: task.id, message: errorMessage(reportError), code: reportError?.code ?? null });
    }
  }

  /** Materialize a controller dispatch decision as one real, linked prompt row. */
  #materializeDispatch(controller, decision, session, nowIso, summary) {
    const task = decision.task;
    const taskId = decision.taskId;
    const attempt = decision.attempt;
    const dispatchId = decision.dispatchId;
    const expected = { sessionId: session.id, taskId, attempt, dispatchId, projectId: task?.projectId };
    let commandId;
    try {
      commandId = nightShiftCommandId(session.id, taskId, attempt);
      expected.commandId = commandId;
    } catch (error) {
      summary.errors.push({ taskId, message: errorMessage(error), code: error?.code ?? null });
      this.#reportDispatchFailure(controller, task, errorMessage(error), summary);
      return false;
    }
    let taskState = null;
    try { taskState = controller.task(taskId); } catch { taskState = null; }
    try {
      assertSafeDispatch(decision, session.config, taskState);
    } catch (error) {
      summary.errors.push({ taskId, message: errorMessage(error), code: error?.code ?? null });
      this.#reportDispatchFailure(controller, task, errorMessage(error), summary);
      return false;
    }

    const existing = this.#promptsByCommandId(commandId);
    if (existing.length > 0) {
      const match = existing.find((row) => promptLinkMatches(row, expected));
      if (match) {
        // A prior commit already materialized this exact attempt: never a second prompt.
        summary.promptReused += 1;
        summary.dispatched.push({ taskId, attempt, dispatchId, commandId, promptId: match.id, projectId: task.projectId, reservationMinor: decision.reservationMinor, reused: true });
        return true;
      }
      const conflict = `night shift commandId ${commandId} already belongs to a different prompt`;
      summary.errors.push({ taskId, message: conflict, code: 'nightshift/prompt-link-conflict' });
      this.#reportDispatchFailure(controller, task, conflict, summary);
      return false;
    }

    const savepoint = `nightshift_materialize_${attempt}_${summary.dispatched.length}`;
    this.db.exec(`SAVEPOINT ${savepoint}`);
    try {
      const materialized = this.materializePrompt({
        session: {
          id: session.id,
          workspaceId: session.workspaceId,
          ownerId: session.ownerId,
          currency: session.config.currency,
        },
        task,
        attempt,
        dispatchId,
        commandId,
        nowIso,
        reservationMinor: decision.reservationMinor,
      });
      if (!materialized || typeof materialized.id !== 'string') {
        throw new Error('night shift prompt materializer returned no prompt id');
      }
      const prompt = this.db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(materialized.id);
      if (!prompt) throw new Error('night shift prompt materializer did not persist a prompt row');
      if (!promptLinkMatches(prompt, expected)) {
        throw new Error('night shift prompt materializer did not persist the expected command/link metadata');
      }
      this.db.exec(`RELEASE ${savepoint}`);
      summary.promptCreated += 1;
      summary.dispatched.push({
        taskId, attempt, dispatchId, commandId, promptId: prompt.id,
        projectId: task.projectId, reservationMinor: decision.reservationMinor,
      });
      return true;
    } catch (error) {
      try {
        this.db.exec(`ROLLBACK TO ${savepoint}`);
        this.db.exec(`RELEASE ${savepoint}`);
      } catch { /* savepoint already gone: the outer transaction still rolls back on fatal errors */ }
      const message = errorMessage(error);
      summary.errors.push({ taskId, message, code: error?.code ?? null });
      // A failed materialization ran nothing: actual cost 0 is truthful. The
      // controller's own stop rules decide whether this stops the session.
      this.#reportDispatchFailure(controller, task, message, summary);
      return false;
    }
  }

  /**
   * One synchronous, transactional executor tick:
   *   tick controller (expiry/skips/completion) -> reconcile terminal prompts ->
   *   dispatchNext/materialize loop -> acknowledge checkpoint signals -> persist.
   * Duplicate or concurrent ticks share one BEGIN IMMEDIATE write lock and the
   * prompt commandId unique index, so only one prompt can exist per attempt.
   */
  tick(input = {}) {
    const nowMs = this.#nowMs();
    const nowIso = iso(nowMs);
    const limit = input && input.limit !== undefined ? input.limit : this.limit;
    if (!Number.isInteger(limit) || limit < 1 || limit > 64) {
      throw new NightShiftError('nightshift/invalid-argument', 'limit must be an integer between 1 and 64');
    }
    const summary = {
      schema: NIGHT_SHIFT_EXECUTION_SCHEMA,
      at: nowIso,
      started: false,
      sessionId: null,
      status: 'idle',
      dispatchBlockedReason: null,
      tickLimitReached: false,
      dispatched: [],
      promptCreated: 0,
      promptReused: 0,
      reconciled: 0,
      failures: 0,
      promptsCancelled: 0,
      activePromptsSignaled: 0,
      expiredSettled: 0,
      signalsAcknowledged: 0,
      acknowledgedSignals: [],
      results: [],
      tick: null,
      counts: null,
      budget: null,
      pendingReconciliation: null,
      revision: null,
      errors: [],
    };
    let inTransaction = false;
    let kick = false;
    try {
      this.db.exec('BEGIN IMMEDIATE');
      inTransaction = true;
      const loaded = this.#loadController();
      if (!loaded.existed) {
        this.db.exec('COMMIT');
        inTransaction = false;
        return summary;
      }
      const controller = loaded.controller;
      const exported = controller.exportState();
      const session = {
        id: exported.session.id,
        workspaceId: exported.session.workspaceId,
        ownerId: exported.session.ownerId,
        currency: exported.session.config.currency,
        config: exported.session.config,
      };
      summary.started = true;
      summary.sessionId = session.id;

      summary.tick = controller.tick();
      // V7.1 P0-04: settle any terminal prompt's outstanding SpendingAuthority
      // reservation before the controller reads its actual, so both views
      // report the same settled amount.
      if (this.spending) {
        try { this.spending.sweepPromptReservations?.(); }
        catch (error) { summary.errors.push({ taskId: null, message: errorMessage(error), code: error?.code ?? null }); }
      }
      let spendingSync = null;
      if (this.spending) {
        try { spendingSync = this.spending.syncNightShiftSession?.(session) ?? null; }
        catch (error) {
          spendingSync = { ok: false, code: error?.code ?? 'spending_session_sync_failed', message: errorMessage(error) };
        }
        if (spendingSync) {
          summary.spending = spendingSync;
          if (spendingSync.ok === false) {
            summary.errors.push({
              taskId: null, message: spendingSync.message ?? spendingSync.code ?? 'spending session budget sync failed',
              code: spendingSync.code ?? null,
            });
          }
        }
      }
      this.#reconcileTerminalPrompts(controller, session, summary);

      if (!(spendingSync && spendingSync.ok === false)) {
        for (let index = 0; index < limit; index += 1) {
          const decision = controller.dispatchNext();
          if (!decision.dispatched) {
            summary.dispatchBlockedReason = decision.reason;
            break;
          }
          this.#materializeDispatch(controller, decision, session, nowIso, summary);
        }
        if (summary.dispatched.length >= limit) summary.tickLimitReached = true;
      } else {
        // A session whose currency/budget cannot be represented by the one
        // spending authority never dispatches paid or unpriced work.
        summary.dispatchBlockedReason = spendingSync.code ?? 'spending_session_sync_failed';
      }

      this.#acknowledgeSignals(controller, summary);
      this.#writeState(controller.serialize());

      const end = controller.status();
      summary.status = end.status;
      summary.counts = end.counts;
      summary.budget = end.budget;
      summary.pendingReconciliation = end.pendingReconciliation;
      summary.revision = end.revision;
      if (summary.dispatchBlockedReason === null && end.dispatchBlockedReason) {
        summary.dispatchBlockedReason = end.dispatchBlockedReason;
      }
      this.db.exec('COMMIT');
      inTransaction = false;
      kick = summary.promptCreated > 0;
    } catch (error) {
      if (inTransaction) {
        try { this.db.exec('ROLLBACK'); } catch { /* no active transaction */ }
      }
      this.#reportError(error, 'tick');
      throw error;
    }
    if (kick) {
      try { this.scheduler.kick(); } catch (error) {
        this.#reportError(error, 'kick');
        summary.errors.push({ taskId: null, message: errorMessage(error) });
      }
    }
    return summary;
  }

  /**
   * Acknowledge durable checkpoint signals after a stop/tick route. Cancels
   * prompts that have not started; marks (never kills) active ones. Never
   * mutates controller state.
   */
  acknowledgeSignals() {
    const summary = this.#newAckSummary(iso(this.#nowMs()));
    let inTransaction = false;
    try {
      this.db.exec('BEGIN IMMEDIATE');
      inTransaction = true;
      const loaded = this.#loadController();
      if (loaded.existed) {
        const stateMutated = this.#acknowledgeSignals(loaded.controller, summary);
        if (stateMutated) this.#writeState(loaded.controller.serialize());
      }
      this.db.exec('COMMIT');
      inTransaction = false;
    } catch (error) {
      if (inTransaction) {
        try { this.db.exec('ROLLBACK'); } catch { /* no active transaction */ }
      }
      this.#reportError(error, 'acknowledgeSignals');
      summary.errors.push({ taskId: null, message: errorMessage(error) });
    }
    return summary;
  }

  /** Owner resolution of one unknown-cost entry recorded by reportResult. */
  resolveUnknownCost(unknownId, actualCostMinor) {
    let inTransaction = false;
    try {
      this.db.exec('BEGIN IMMEDIATE');
      inTransaction = true;
      const loaded = this.#loadController();
      if (!loaded.existed) {
        throw new NightShiftError('nightshift/not-started', 'Night Shift has not been started');
      }
      const result = loaded.controller.resolveUnknownCost(unknownId, { actor: this.actor, actualCostMinor });
      this.#writeState(loaded.controller.serialize());
      this.db.exec('COMMIT');
      inTransaction = false;
      return { ...result, at: iso(this.#nowMs()) };
    } catch (error) {
      if (inTransaction) {
        try { this.db.exec('ROLLBACK'); } catch { /* no active transaction */ }
      }
      this.#reportError(error, 'resolveUnknownCost');
      throw error;
    }
  }

  #applyWorkerResult(promptRun, link, result, ctx) {
    const signal = ctx?.signal;
    const abortReason = signal?.aborted ? String(signal.reason ?? '') : '';
    // Graceful shutdown keeps the prompt queued for recovery; lease-lost means
    // another owner decides. Neither is a controller outcome.
    if (abortReason === 'shutdown' || abortReason === 'lease-lost') return;
    // A cancelled/aborted worker attempt is not expressible through
    // reportResult; leave the task in_flight for the owner's explicit
    // reconciliation (stop/expiry safe-drain path).
    if (abortReason || (isRecord(result) && result.status === 'cancelled')) return;
    const status = isRecord(result) && typeof result.status === 'string' ? result.status : 'completed';
    if (status === 'waiting' || status === 'queued' || status === 'paused') return;

    let freshPrompt;
    try { freshPrompt = this.db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(promptRun.id) ?? null; }
    catch { return; }
    if (!freshPrompt || freshPrompt.status !== 'running') return;
    if (typeof ctx?.ownerId === 'string' && freshPrompt.lease_owner !== ctx.ownerId) return;
    if (Number(freshPrompt.cancel_requested ?? 0) === 1) return;

    let inTransaction = false;
    try {
      this.db.exec('BEGIN IMMEDIATE');
      inTransaction = true;
      const loaded = this.#loadController();
      if (!loaded.existed) { this.db.exec('COMMIT'); return; }
      const controller = loaded.controller;
      const exported = controller.exportState();
      if (exported.session.id !== link.sessionId) { this.db.exec('COMMIT'); return; }
      const session = {
        id: exported.session.id,
        workspaceId: exported.session.workspaceId,
        ownerId: exported.session.ownerId,
        currency: exported.session.config.currency,
        config: exported.session.config,
      };
      let task;
      try { task = controller.task(link.taskId); } catch { this.db.exec('COMMIT'); return; }
      if (task.status !== 'in_flight' || task.attempts !== Number(link.attempt)
        || task.lastDispatchId !== link.dispatchId || task.projectId !== freshPrompt.project_id) {
        this.db.exec('COMMIT');
        return; // the owner already reconciled/moved this attempt on
      }
      const summary = {
        failures: 0, results: [], errors: [],
        ...this.#newAckSummary(iso(this.#nowMs())),
      };
      const applied = this.#reportPromptOutcome(controller, session, freshPrompt, task, result, { via: 'worker' }, summary);
      if (applied) {
        this.#acknowledgeSignals(controller, summary);
        this.#writeState(controller.serialize());
      }
      if (summary.errors.length) this.#reportError(new Error(summary.errors[0].message), 'workerOutcome');
      this.db.exec('COMMIT');
      inTransaction = false;
    } catch (error) {
      if (inTransaction) {
        try { this.db.exec('ROLLBACK'); } catch { /* no active transaction */ }
      }
      // Never mask the real prompt outcome: the controller keeps the task
      // in_flight and the next executor tick's completion reconciliation can
      // settle it from the durable prompt row.
      this.#reportError(error, 'workerOutcome');
    }
  }

  /**
   * Wrap the real prompt worker: prompts carrying the exact Night Shift link
   * of the controller's current in_flight attempt are gated (stopped/expired
   * sessions never start them) and their outcome is reported to the
   * controller through reportResult. All other prompts pass through untouched.
   */
  wrapWorker(baseWorker) {
    if (typeof baseWorker !== 'function') throw new Error('NightShiftExecutor requires a prompt worker to wrap');
    return async (promptRun, ctx) => {
      const meta = parseJsonRecord(promptRun?.metadata_json);
      const link = isRecord(meta.nightShift) ? meta.nightShift : null;
      if (!link || typeof link.sessionId !== 'string' || typeof link.taskId !== 'string') {
        return baseWorker(promptRun, ctx);
      }
      let commandId;
      try { commandId = nightShiftCommandId(link.sessionId, link.taskId, Number(link.attempt)); }
      catch { return baseWorker(promptRun, ctx); }
      if (meta.commandId !== commandId) return baseWorker(promptRun, ctx);

      let loaded;
      try { loaded = this.#loadController(); } catch { return baseWorker(promptRun, ctx); }
      if (!loaded.existed) return baseWorker(promptRun, ctx);
      const controller = loaded.controller;
      let status;
      try { status = controller.status(); } catch { return baseWorker(promptRun, ctx); }
      if (status.sessionId !== link.sessionId) return baseWorker(promptRun, ctx);
      const exported = controller.exportState();
      // Only the owner whose session config was confirmed may own a materialized
      // attempt; a shared-principal prompt with forged metadata is ordinary.
      if (this.#initiatorId(promptRun) !== exported.session.ownerId) return baseWorker(promptRun, ctx);
      if (link.projectId !== promptRun.project_id) return baseWorker(promptRun, ctx);
      let task;
      try { task = controller.task(link.taskId); } catch { return baseWorker(promptRun, ctx); }
      if (task.projectId !== promptRun.project_id) return baseWorker(promptRun, ctx);
      // It is shaped exactly like this session's own attempt. If that attempt
      // is no longer the current in_flight one, do NOT execute stale work.
      if (task.status !== 'in_flight' || task.attempts !== Number(link.attempt) || task.lastDispatchId !== link.dispatchId) {
        return { status: 'cancelled', error: 'night shift task attempt is no longer in flight; prompt not executed' };
      }
      if (status.status !== 'active') {
        // Stop/expire happened after materialization and before this claim:
        // refuse the start (no new dispatch after the persisted stop flag).
        return { status: 'cancelled', error: `night shift session is ${status.status}; attempt not started` };
      }
      let result;
      try {
        result = await baseWorker(promptRun, ctx);
      } catch (error) {
        this.#applyWorkerResult(promptRun, link, { status: 'failed', error: errorMessage(error) }, ctx);
        throw error;
      }
      this.#applyWorkerResult(promptRun, link, result, ctx);
      return result;
    };
  }
}
