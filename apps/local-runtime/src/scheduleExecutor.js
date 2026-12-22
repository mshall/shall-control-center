// V7 schedule executor — consumes durable queued schedule_runs and materializes
// them as ordinary prompt_runs rows for the existing DurablePromptScheduler.
//
// Safety boundaries (see docs/implementation/workstreams/v7-schedule-executor.md):
//   * only `status = 'queued'`, `requires_approval = 0`, safe runs of an active,
//     non-deleted, non-expired schedule are consumed;
//   * external_write runs stay queued pending explicit owner approval — this
//     module has no approval path and never dispatches them;
//   * claim + prompt materialization happen in one SQLite transaction, with the
//     schedule run's unique idempotency key as the prompt commandId;
//   * lifecycle transitions always go through ScheduleService.beginRun/finishRun
//     so retry / pause / skip / cancellation policy stays in one place;
//   * the worker wrapper reports the real prompt outcome and reconciles stale or
//     interrupted claims on the next tick (restart recovery).

export const SCHEDULE_EXECUTOR_COMMAND_PREFIX = 'schedule-executor:';
export const SCHEDULE_EXECUTOR_DEFAULT_LIMIT = 50;
export const SCHEDULE_EXECUTOR_DEFAULT_TICK_MS = 30_000;
export const SCHEDULE_PROMPT_LINK_KEY = 'schedule';

function isRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function parseJsonRecord(raw) {
  try {
    const parsed = JSON.parse(raw ?? '{}');
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function errorMessage(error) {
  return String(error?.message ?? error ?? 'unknown schedule executor error').slice(0, 1000);
}

/** Stable commandId for the prompt created from exactly one schedule run. */
export function scheduleRunCommandId(run) {
  if (!isRecord(run) || typeof run.idempotency_key !== 'string' || !run.idempotency_key) {
    throw new Error('schedule run idempotency_key is missing');
  }
  return `${SCHEDULE_EXECUTOR_COMMAND_PREFIX}${run.idempotency_key}`;
}

/**
 * The existing schedule schema has no separate action payload: `instructions`
 * (or, when absent, the required `title`) is the owner-authored prompt text.
 */
export function buildSchedulePromptText(schedule) {
  const instructions = typeof schedule?.instructions === 'string' ? schedule.instructions.trim() : '';
  if (instructions) return instructions;
  const title = typeof schedule?.title === 'string' ? schedule.title.trim() : '';
  if (!title) throw new Error('schedule has no instructions or title to materialize');
  return title;
}

export function schedulePromptTitle(schedule, promptText) {
  const title = typeof schedule?.title === 'string' ? schedule.title.trim() : '';
  return (title || promptText || 'Scheduled prompt').slice(0, 240);
}

export class ScheduleExecutor {
  /**
   * @param {object} options
   * @param {object} options.db canonical SQLite store (migration 0067 applied)
   * @param {object} options.schedules ScheduleService instance
   * @param {object} options.scheduler DurablePromptScheduler instance (kick/cancel)
   * @param {(input:object)=>object} options.materializePrompt creates the real
   *   prompt_runs row + execution context inside the caller's transaction.
   * @param {() => (number|string|Date)} [options.clock] injectable clock
   * @param {object} [options.setInterval] injectable timer function
   * @param {object} [options.clearInterval] injectable timer clearer
   */
  constructor({
    db, schedules, scheduler, materializePrompt, clock, now,
    limit = SCHEDULE_EXECUTOR_DEFAULT_LIMIT,
    setInterval: setIntervalFn = setInterval,
    clearInterval: clearIntervalFn = clearInterval,
    onError = null,
  } = {}) {
    if (!db || typeof db.prepare !== 'function' || typeof db.exec !== 'function') {
      throw new Error('ScheduleExecutor requires a SQLite store handle');
    }
    if (!schedules || typeof schedules.beginRun !== 'function' || typeof schedules.finishRun !== 'function') {
      throw new Error('ScheduleExecutor requires the ScheduleService ledger transitions');
    }
    if (!scheduler || typeof scheduler.kick !== 'function') {
      throw new Error('ScheduleExecutor requires the durable prompt scheduler');
    }
    if (typeof materializePrompt !== 'function') {
      throw new Error('ScheduleExecutor requires a prompt materializer');
    }
    if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
      throw new Error('ScheduleExecutor limit must be an integer between 1 and 500');
    }
    if (typeof setIntervalFn !== 'function' || typeof clearIntervalFn !== 'function') {
      throw new Error('ScheduleExecutor requires injectable timer functions');
    }
    const clockFn = typeof clock === 'function' ? clock : (typeof now === 'function' ? now : () => Date.now());
    this.db = db;
    this.schedules = schedules;
    this.scheduler = scheduler;
    this.materializePrompt = materializePrompt;
    this.clock = clockFn;
    this.now = clockFn;
    this.limit = limit;
    this.setIntervalFn = setIntervalFn;
    this.clearIntervalFn = clearIntervalFn;
    this.onError = typeof onError === 'function' ? onError : null;
    this.timer = null;
    this.started = false;
    this.lastError = null;
  }

  /** Resolve the injected clock to a finite epoch-ms instant. */
  nowMs(value) {
    const raw = value === undefined || value === null ? this.clock() : value;
    const ms = raw instanceof Date ? raw.getTime()
      : (typeof raw === 'number' ? raw : (typeof raw === 'string' ? Date.parse(raw) : NaN));
    if (!Number.isFinite(ms)) throw new Error('ScheduleExecutor clock must return a valid Date, epoch ms or ISO string');
    return ms;
  }

  #reportError(error, context = 'tick') {
    this.lastError = error;
    if (this.onError) {
      try { this.onError(error, context); } catch { /* error reporting must never break the executor */ }
    }
  }

  #linkedPrompt(run, schedule) {
    if (!schedule || typeof schedule.project_id !== 'string' || !schedule.project_id) {
      return { prompt: null, conflict: false };
    }
    const commandId = scheduleRunCommandId(run);
    const prompt = this.db.prepare(`SELECT * FROM prompt_runs
      WHERE project_id = ? AND json_extract(COALESCE(metadata_json,'{}'), '$.commandId') = ?`).get(schedule.project_id, commandId) ?? null;
    if (!prompt) return { prompt: null, conflict: false };
    const meta = parseJsonRecord(prompt.metadata_json);
    if (!this.#matchesLink(meta, run, commandId)) {
      return { prompt: null, conflict: true, existingPromptId: prompt.id };
    }
    return { prompt, conflict: false };
  }

  /** The prompt metadata must match exactly what this executor would write. */
  #matchesLink(meta, run, commandId) {
    const link = isRecord(meta) ? meta[SCHEDULE_PROMPT_LINK_KEY] : null;
    return meta?.commandId === commandId
      && isRecord(link)
      && link.runId === run.id
      && link.scheduleId === run.schedule_id
      && link.occurrenceId === run.occurrence_id
      && Number(link.attempt) === Number(run.attempt);
  }

  #runOutcomeForPrompt(prompt) {
    if (!prompt) return null;
    if (prompt.status === 'completed') return { status: 'succeeded' };
    if (prompt.status === 'cancelled') return { status: 'cancelled' };
    if (prompt.status === 'failed' || prompt.status === 'blocked') {
      return { status: 'failed', error: String(prompt.error ?? `scheduled prompt ${prompt.status}`).slice(0, 1000) };
    }
    return null;
  }

  #finish(runId, outcome, nowMs, summary) {
    const input = { runId, status: outcome.status, now: nowMs };
    if (outcome.status === 'failed') input.error = outcome.error ?? 'scheduled prompt failed';
    try {
      this.schedules.finishRun(input);
      return true;
    } catch (error) {
      // A run already terminal for another reason (for example superseded by
      // overlap `replace`) must not crash the worker or the tick.
      this.#reportError(error, 'finishRun');
      summary.errors.push({ runId, message: errorMessage(error) });
      return false;
    }
  }

  #reconcileRunning(nowMs, summary, limit = this.limit) {
    const rows = this.db.prepare("SELECT * FROM schedule_runs WHERE status = 'running' ORDER BY rowid ASC LIMIT ?").all(limit);
    for (const run of rows) {
      const schedule = this.db.prepare('SELECT * FROM schedules WHERE id = ?').get(run.schedule_id) ?? null;
      const { prompt } = this.#linkedPrompt(run, schedule);
      if (!prompt) {
        // Claimed but no prompt row exists (crash between transitions, or a
        // direct/legacy beginRun): fail through the service so the schedule's
        // failure policy (bounded retry / pause / skip) applies.
        if (this.#finish(run.id, { status: 'failed', error: 'stale schedule run claim: no prompt was materialized' }, nowMs, summary)) {
          summary.staleClaimsFailed += 1;
          summary.reconciled += 1;
        }
        continue;
      }
      const outcome = this.#runOutcomeForPrompt(prompt);
      if (!outcome) continue; // queued/running/waiting prompt: still in progress
      if (this.#finish(run.id, outcome, nowMs, summary)) summary.reconciled += 1;
    }
  }

  #expireQueued(nowMs, nowIso, summary, limit = this.limit) {
    const rows = this.db.prepare(`SELECT r.id FROM schedule_runs r JOIN schedules s ON s.id = r.schedule_id
      WHERE r.status = 'queued' AND s.expires_at IS NOT NULL AND s.expires_at <= ?
      ORDER BY r.rowid ASC LIMIT ?`).all(nowIso, limit);
    for (const row of rows) {
      this.db.exec('BEGIN IMMEDIATE');
      try {
        const run = this.db.prepare('SELECT * FROM schedule_runs WHERE id = ?').get(row.id);
        if (!run || run.status !== 'queued') { this.db.exec('COMMIT'); continue; }
        if (this.#finish(run.id, { status: 'cancelled', error: 'schedule expired' }, nowMs, summary)) {
          summary.expiredCancelled += 1;
          summary.reconciled += 1;
        }
        this.db.exec('COMMIT');
      } catch (error) {
        try { if (this.db.isTransaction) this.db.exec('ROLLBACK'); } catch { /* no active transaction */ }
        this.#reportError(error, 'expireQueued');
        summary.errors.push({ runId: row.id, message: errorMessage(error) });
      }
    }
  }

  #cancelLinkedPrompts(summary) {
    const rows = this.db.prepare(`SELECT id, metadata_json FROM prompt_runs
      WHERE status IN ('queued', 'running')
        AND json_valid(COALESCE(metadata_json,'{}'))
        AND json_extract(COALESCE(metadata_json,'{}'), '$.schedule.runId') IS NOT NULL`).all();
    for (const row of rows) {
      const link = parseJsonRecord(row.metadata_json)[SCHEDULE_PROMPT_LINK_KEY];
      if (!isRecord(link) || typeof link.runId !== 'string') continue;
      const run = this.db.prepare('SELECT status FROM schedule_runs WHERE id = ?').get(link.runId);
      if (!run || run.status !== 'cancelled') continue;
      try {
        const result = this.scheduler.cancel(row.id, 'schedule run cancelled');
        if (result?.changed) summary.promptsCancelled += 1;
      } catch (error) {
        this.#reportError(error, 'cancelLinkedPrompt');
        summary.errors.push({ runId: link.runId, message: errorMessage(error) });
      }
    }
  }

  #consumeQueued(runId, nowMs, summary) {
    this.db.exec('BEGIN IMMEDIATE');
    let claimedAndMaterialized = false;
    try {
      const run = this.db.prepare('SELECT * FROM schedule_runs WHERE id = ?').get(runId);
      if (!run || run.status !== 'queued') { this.db.exec('COMMIT'); return false; }
      const schedule = this.db.prepare('SELECT * FROM schedules WHERE id = ?').get(run.schedule_id);
      if (!schedule || schedule.deleted_at) { this.db.exec('COMMIT'); return false; }
      if (schedule.state !== 'active') { this.db.exec('COMMIT'); return false; }
      if (schedule.expires_at && nowMs >= Date.parse(schedule.expires_at)) {
        this.#finish(run.id, { status: 'cancelled', error: 'schedule expired' }, nowMs, summary);
        summary.expiredCancelled += 1;
        this.db.exec('COMMIT');
        return false;
      }
      if (Number(run.requires_approval) === 1 || schedule.action_safety === 'external_write') {
        this.db.exec('COMMIT');
        return false;
      }

      const commandId = scheduleRunCommandId(run);
      const promptText = buildSchedulePromptText(schedule);
      const title = schedulePromptTitle(schedule, promptText);
      const existing = this.#linkedPrompt(run, schedule);

      // Claim (queued -> running) and materialize in the same transaction. The
      // service's own transaction helper joins this BEGIN IMMEDIATE. beginRun
      // re-checks active/not-deleted and the queued occurrence state.
      this.schedules.beginRun({ runId: run.id, now: nowMs });
      summary.claimed += 1;

      if (existing.conflict) {
        this.#finish(run.id, {
          status: 'failed',
          error: `schedule prompt idempotency key conflict with prompt ${existing.existingPromptId}`,
        }, nowMs, summary);
        summary.failures += 1;
        this.db.exec('COMMIT');
        return false;
      }

      let prompt = existing.prompt;
      if (!prompt) {
        // SAVEPOINT: keep the beginRun claim transition, but roll back any
        // partially inserted prompt/conversation rows if materialization fails
        // (then finishRun records the failed attempt through failure policy).
        this.db.exec('SAVEPOINT schedule_executor_materialize');
        try {
          const materialized = this.materializePrompt({
            run, schedule, nowMs, nowIso: new Date(nowMs).toISOString(),
            commandId, promptText, title,
          });
          if (!materialized || typeof materialized.id !== 'string') {
            throw new Error('schedule prompt materializer returned no prompt id');
          }
          prompt = this.db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(materialized.id);
          if (!prompt) throw new Error('schedule prompt materializer did not persist a prompt row');
          this.db.exec('RELEASE schedule_executor_materialize');
          summary.promptCreated += 1;
        } catch (error) {
          try {
            this.db.exec('ROLLBACK TO schedule_executor_materialize');
            this.db.exec('RELEASE schedule_executor_materialize');
          } catch { /* savepoint already released/transaction aborted */ }
          // The claim transition is kept and recorded as a failed attempt so
          // the schedule's failure policy (bounded retry / pause / skip) applies.
          this.#finish(run.id, { status: 'failed', error: errorMessage(error) }, nowMs, summary);
          summary.failures += 1;
          summary.errors.push({ runId: run.id, message: errorMessage(error) });
          this.db.exec('COMMIT');
          return false;
        }
      } else {
        summary.promptReused += 1;
        const outcome = this.#runOutcomeForPrompt(prompt);
        if (outcome) {
          if (this.#finish(run.id, outcome, nowMs, summary)) summary.reconciled += 1;
          this.db.exec('COMMIT');
          return false;
        }
      }

      this.db.exec('COMMIT');
      claimedAndMaterialized = true;
    } catch (error) {
      try { if (this.db.isTransaction) this.db.exec('ROLLBACK'); } catch { /* no active transaction */ }
      this.#reportError(error, 'consumeQueued');
      summary.errors.push({ runId, message: errorMessage(error) });
      return false;
    }
    return claimedAndMaterialized;
  }

  /**
   * One synchronous executor tick: reconcile interrupted runs, expire queued
   * runs past their schedule's expiry, cancel prompts of cancelled schedule
   * runs, then claim/materialize eligible queued runs.
   */
  tick(input = {}) {
    const nowMs = this.nowMs(input?.now);
    const nowIso = new Date(nowMs).toISOString();
    const limit = Number.isInteger(input?.limit) && input.limit > 0 && input.limit <= 500 ? input.limit : this.limit;
    const summary = {
      now: nowIso, queuedScanned: 0, claimed: 0, promptCreated: 0, promptReused: 0,
      reconciled: 0, staleClaimsFailed: 0, expiredCancelled: 0, promptsCancelled: 0,
      failures: 0, skippedPaused: 0, skippedDeleted: 0, skippedApproval: 0, errors: [],
    };
    try {
      this.#reconcileRunning(nowMs, summary, limit);
      this.#expireQueued(nowMs, nowIso, summary, limit);
      this.#cancelLinkedPrompts(summary);
      const candidates = this.db.prepare(`SELECT r.id FROM schedule_runs r JOIN schedules s ON s.id = r.schedule_id
        WHERE r.status = 'queued' AND r.requires_approval = 0 AND s.action_safety = 'safe'
          AND s.deleted_at IS NULL AND s.state = 'active'
          AND (s.expires_at IS NULL OR s.expires_at > ?)
        ORDER BY r.queued_at ASC, r.rowid ASC LIMIT ?`).all(nowIso, limit);
      summary.queuedScanned = candidates.length;
      let kick = false;
      for (const candidate of candidates) {
        if (this.#consumeQueued(candidate.id, nowMs, summary)) kick = true;
      }
      // Remaining queued work that is deliberately not consumed (visibility only).
      try {
        const rest = this.db.prepare(`SELECT
            SUM(CASE WHEN r.requires_approval = 1 OR s.action_safety = 'external_write' THEN 1 ELSE 0 END) AS approval,
            SUM(CASE WHEN r.requires_approval = 0 AND s.action_safety = 'safe' AND s.deleted_at IS NOT NULL THEN 1 ELSE 0 END) AS deleted,
            SUM(CASE WHEN r.requires_approval = 0 AND s.action_safety = 'safe' AND s.deleted_at IS NULL AND s.state <> 'active' THEN 1 ELSE 0 END) AS paused
          FROM schedule_runs r JOIN schedules s ON s.id = r.schedule_id WHERE r.status = 'queued'`).get();
        summary.skippedApproval = Number(rest?.approval ?? 0);
        summary.skippedDeleted = Number(rest?.deleted ?? 0);
        summary.skippedPaused = Number(rest?.paused ?? 0);
      } catch { /* summary-only */ }
      if (kick) {
        try { this.scheduler.kick(); } catch (error) {
          this.#reportError(error, 'kick');
          summary.errors.push({ runId: null, message: errorMessage(error) });
        }
      }
    } catch (error) {
      this.#reportError(error, 'tick');
      summary.errors.push({ runId: null, message: errorMessage(error) });
    }
    return summary;
  }

  /** Restart recovery entry point: tick also reconciles running claims first. */
  recover(input = {}) { return this.tick(input); }

  /** Timer seam for standalone use; app.js reuses its single schedule timer. */
  start({ intervalMs = SCHEDULE_EXECUTOR_DEFAULT_TICK_MS } = {}) {
    if (this.started) return this;
    const every = Number(intervalMs);
    if (!Number.isFinite(every) || every <= 0) throw new Error('ScheduleExecutor intervalMs must be positive');
    this.started = true;
    this.tick();
    this.timer = this.setIntervalFn(() => { this.tick(); }, Math.max(1000, Math.floor(every)));
    this.timer?.unref?.();
    return this;
  }

  stop() {
    if (this.timer !== null) {
      try { this.clearIntervalFn(this.timer); } catch { /* timer already gone */ }
    }
    this.timer = null;
    this.started = false;
    return this;
  }

  /**
   * Wrap the real prompt worker: link the claimed prompt back to its schedule
   * run, block cancelled schedule runs before execution, report the outcome via
   * finishRun, and never swallow a worker error (the scheduler still records
   * the prompt failure).
   */
  wrapWorker(baseWorker) {
    if (typeof baseWorker !== 'function') throw new Error('ScheduleExecutor requires a prompt worker to wrap');
    return async (promptRun, ctx) => {
      const meta = parseJsonRecord(promptRun?.metadata_json);
      const link = meta[SCHEDULE_PROMPT_LINK_KEY];
      if (!isRecord(link) || typeof link.runId !== 'string' || !link.runId) {
        return baseWorker(promptRun, ctx);
      }
      const scheduledRun = this.db.prepare('SELECT * FROM schedule_runs WHERE id = ?').get(link.runId);
      if (!scheduledRun) return baseWorker(promptRun, ctx);
      let expectedCommandId;
      try { expectedCommandId = scheduleRunCommandId(scheduledRun); } catch { return baseWorker(promptRun, ctx); }
      const linkedSchedule = this.db.prepare('SELECT project_id FROM schedules WHERE id = ?').get(scheduledRun.schedule_id);
      if (!this.#matchesLink(meta, scheduledRun, expectedCommandId)
          || !linkedSchedule || linkedSchedule.project_id !== promptRun.project_id) {
        // Not a prompt this executor materialized (for example a user-supplied
        // metadata object): treat it as an ordinary prompt, never as a schedule
        // outcome. This prevents forged metadata from touching another run.
        return baseWorker(promptRun, ctx);
      }
      if (scheduledRun.status !== 'running') {
        // For example overlap `replace` cancelled the run while its prompt was
        // still queued in the prompt scheduler: never execute stale work.
        return { status: 'cancelled', error: `schedule run is ${scheduledRun.status}; prompt not executed` };
      }
      let result;
      try {
        result = await baseWorker(promptRun, ctx);
      } catch (error) {
        this.#reportWorkerOutcome(promptRun, link.runId, { status: 'failed', error: errorMessage(error) }, ctx);
        throw error;
      }
      const outcome = this.#reportWorkerOutcome(promptRun, link.runId, result, ctx);
      if (outcome === 'cancelled') {
        return { ...(isRecord(result) ? result : {}), status: 'cancelled', error: isRecord(result) && result.error ? result.error : 'schedule run was cancelled' };
      }
      return result;
    };
  }

  #reportWorkerOutcome(promptRun, scheduleRunId, result, ctx) {
    const run = this.db.prepare('SELECT status FROM schedule_runs WHERE id = ?').get(scheduleRunId);
    if (!run || run.status !== 'running') return run?.status === 'cancelled' ? 'cancelled' : null;
    const signal = ctx?.signal;
    const abortReason = signal?.aborted ? String(signal.reason ?? '') : '';
    // shutdown => the scheduler returns the prompt to queued; lease-lost =>
    // another owner/recovery decides. Leave the schedule claim running in both.
    if (abortReason === 'shutdown' || abortReason === 'lease-lost') return null;
    const fresh = this.db.prepare('SELECT status, lease_owner, cancel_requested FROM prompt_runs WHERE id = ?').get(promptRun.id);
    if (!fresh || fresh.status !== 'running' || (typeof ctx?.ownerId === 'string' && fresh.lease_owner !== ctx.ownerId)) {
      return null; // this worker no longer owns the prompt row
    }
    let outcome;
    if (abortReason === 'cancelled' || fresh.cancel_requested) outcome = 'cancelled';
    else if (abortReason) outcome = 'cancelled';
    else {
      const status = isRecord(result) ? result.status : 'completed';
      if (status === 'completed') outcome = 'succeeded';
      else if (status === 'cancelled') outcome = 'cancelled';
      else if (status === 'failed' || status === 'blocked') outcome = 'failed';
      else if (status === 'waiting' || status === 'queued' || status === 'paused') return null;
      else outcome = 'failed';
    }
    const finishInput = { runId: scheduleRunId, status: outcome, now: this.nowMs() };
    if (outcome === 'failed') {
      finishInput.error = String((isRecord(result) && result.error) || 'scheduled prompt failed').slice(0, 1000);
    }
    try {
      this.schedules.finishRun(finishInput);
      return 'finished';
    } catch (error) {
      this.#reportError(error, 'workerFinishRun');
      return null;
    }
  }
}
