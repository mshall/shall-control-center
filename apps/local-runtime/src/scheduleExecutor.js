// V7 schedule executor — consumes durable queued schedule_runs and materializes
// them as ordinary prompt_runs rows for the existing DurablePromptScheduler.
//
// Safety boundaries (see docs/implementation/workstreams/v7-schedule-executor.md):
//   * only `status = 'queued'` runs of an active, non-deleted, non-expired
//     schedule are consumed: safe runs without an approval flag, or runs that
//     carry a consumed single-use owner approval whose plan still matches the
//     current schedule snapshot and whose approval has not expired;
//   * an unapproved external_write run stays queued; a consumed approval that
//     expired or no longer matches is cancelled without a prompt (w742 F1);
//   * claim + prompt materialization happen in one SQLite transaction, with the
//     schedule run's unique idempotency key as the prompt commandId;
//   * lifecycle transitions always go through ScheduleService.beginRun/finishRun
//     so retry / pause / skip / cancellation policy stays in one place;
//   * the worker wrapper reports the real prompt outcome and reconciles stale or
//     interrupted claims on the next tick (restart recovery).
//   * W362-F1: a stop-control pause barrier that blocks prompt materialization is
//     an operator hold, not a failed attempt. The claim transaction is rolled back
//     so the run/occurrence stay queued and no retry budget or failure policy is
//     consumed. The next tick retries once the barrier is released;
//   * W362-F2: queued schedule work is re-validated against the schedule's current
//     rule before it is claimed. Rule edits supersede queued old-grid occurrences
//     (never running/committed work); new-grid occurrences that were skipped only
//     because a stale queued occurrence was still open are reinstated and queued;
//   * W362-F4: cancellation reasons are persisted on the schedule run row so
//     history shows why a run was cancelled (for example `schedule expired`).
//   * S-03: a queued retry attempt is gated by its persisted `nextRetryAt`
//     (`retry_scheduled` schedule_events detail). The candidate query and the
//     claim re-check both refuse to start it before that instant, so backoff
//     survives restarts and an immediate retry is never claimed.

import { randomUUID } from 'node:crypto';
import { enumerateOccurrenceSlots, isRunNowOccurrenceId } from '../../../packages/shall-product/src/schedules.js';
import { promptDestinationArchiveState } from '../../../packages/shall-product/src/promptDestinationArchive.js';
import {
  SCHEDULE_RUN_APPROVAL_CONSUMED_EVENT, SCHEDULE_GRID_RUN_APPROVAL_REQUESTED_EVENT,
  scheduleRunApprovalConsumedState,
} from '../../../packages/shall-product/src/scheduleApproval.js';
import { SCHEDULE_RETRY_EVENTS } from '../../../packages/shall-product/src/scheduleRetry.js';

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

/**
 * The stop-control runtime blocks prompt admission with a SQLite BEFORE INSERT
 * trigger that RAISE(ABORT, 'stop control barrier active'). It is an operator
 * hold (transient), not a failure of the scheduled task.
 */
export function isStopControlBarrierError(error) {
  const text = `${error?.message ?? error ?? ''} ${error?.cause?.message ?? ''}`;
  return /stop control barrier active/i.test(text);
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
    if (prompt.status === 'cancelled') {
      return { status: 'cancelled', error: String(prompt.error ?? 'scheduled prompt cancelled').slice(0, 1000) };
    }
    if (prompt.status === 'failed' || prompt.status === 'blocked') {
      return { status: 'failed', error: String(prompt.error ?? `scheduled prompt ${prompt.status}`).slice(0, 1000) };
    }
    return null;
  }

  /**
   * ScheduleService.finishRun intentionally stores `error` only for failed runs.
   * W362-F4: keep the executor's cancellation reason on the cancelled run row so
   * schedule history (and the Schedules UI, which renders run.error) explains a
   * cancellation such as expiry or a rule supersession.
   */
  #persistCancelledReason(runId, reason) {
    if (typeof reason !== 'string' || !reason.trim()) return;
    try {
      this.db.prepare(`UPDATE schedule_runs SET error = ?
        WHERE id = ? AND status = 'cancelled' AND error IS NULL`).run(reason.slice(0, 2000), runId);
    } catch (error) {
      // Observability must never turn a successful ledger transition into a failed tick.
      this.#reportError(error, 'persistCancelReason');
    }
  }

  #finish(runId, outcome, nowMs, summary) {
    const input = { runId, status: outcome.status, now: nowMs };
    if (outcome.status === 'failed') input.error = outcome.error ?? 'scheduled prompt failed';
    if (outcome.status === 'cancelled' && typeof outcome.error === 'string' && outcome.error) {
      input.error = outcome.error;
    }
    try {
      this.schedules.finishRun(input);
      if (outcome.status === 'cancelled') this.#persistCancelledReason(runId, input.error);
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

  /**
   * W362-F2: does this occurrence still belong to the schedule's current rule grid?
   * Re-enumerates the grid around the occurrence's nominal instant with the same
   * product helper the ScheduleService uses (same timezone/DST/quiet-hours rules)
   * and returns { checkable, slot }. `checkable:false` means the stored rule could
   * not be evaluated (or the scan truncated); callers must not cancel on that.
   */
  #currentRuleSlot(schedule, occurrence) {
    // Explicit owner manual run-now admissions live in the `occ_now_` namespace
    // and are NOT part of the recurrence grid. They passed their own
    // admission-time checks (owner, active, not expired, safe, project,
    // archive, stop-control, overlap) and must not be cancelled as "stale"
    // when a later rule edit changes the grid. `checkable:false` keeps the
    // existing fail-open contract of #reconcileStaleQueued.
    if (isRunNowOccurrenceId(occurrence.id)) return { checkable: false, slot: null };
    const nominalMs = Date.parse(occurrence.nominal_at);
    if (!Number.isFinite(nominalMs)) return { checkable: false, slot: null };
    let recurrence;
    let quietHours;
    try {
      recurrence = JSON.parse(schedule.recurrence_json);
      quietHours = schedule.quiet_hours_json ? JSON.parse(schedule.quiet_hours_json) : null;
    } catch {
      return { checkable: false, slot: null };
    }
    try {
      const { slots, truncated } = enumerateOccurrenceSlots({
        timeZone: schedule.timezone,
        recurrence,
        startsAtMs: Date.parse(schedule.starts_at),
        expiresAtMs: schedule.expires_at ? Date.parse(schedule.expires_at) : null,
        quietHours,
        // Quiet hours can only defer forward and never by more than a day; this
        // window also keeps the scan bounded to the neighbourhood of the occurrence.
        notBeforeMs: nominalMs - 2 * 86_400_000,
        nominalMaxMs: nominalMs,
        scheduleId: schedule.id,
      });
      const slot = slots.find((entry) => entry.occurrenceId === occurrence.id) ?? null;
      if (!slot && truncated) return { checkable: false, slot: null };
      return { checkable: true, slot };
    } catch {
      return { checkable: false, slot: null };
    }
  }

  /** Append an audit/schedule event for a rule-edit recovery (append-only tables). */
  #recordRuleRecoveryEvent(schedule, occurrence, nowMs) {
    const id = `sevt_${randomUUID().replace(/-/g, '')}`;
    const createdAt = new Date(nowMs).toISOString();
    const detail = {
      scheduleId: schedule.id, workspaceId: schedule.workspace_id,
      occurrenceId: occurrence.id, nominalAt: occurrence.nominal_at,
      scheduledFor: occurrence.scheduled_for, reason: 'rule_changed',
    };
    this.db.prepare(`INSERT INTO schedule_events
        (id, schedule_id, occurrence_id, run_id, type, actor_user_id, detail_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, schedule.id, occurrence.id, null, 'rule_changed_requeued', null, JSON.stringify(detail), createdAt);
    this.db.prepare(`INSERT INTO audit_events (id, ts, tenant_id, user_id, project_id, action, payload_json)
        VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(id, createdAt, schedule.tenant_id, null, schedule.project_id ?? null,
        'schedule.rule_changed_requeued', JSON.stringify(detail));
  }

  /**
   * W362-F2: a new-grid occurrence may have been marked `skipped_overlap` by the
   * schedule tick that ran just before this executor tick saw the stale queued
   * occurrence. Now that the stale blocker is cancelled, put that occurrence back
   * to pending so the normal schedule tick can queue it under the current rule.
   * Only occurrences whose overlap event names the stale occurrence as a blocker
   * are touched, and only while they still match the current grid.
   */
  #requeueOverlapSkipped(schedule, staleOccurrence, nowMs, summary) {
    const events = this.db.prepare(`SELECT occurrence_id, detail_json FROM schedule_events
      WHERE schedule_id = ? AND type = 'overlap_skipped' ORDER BY rowid ASC`).all(schedule.id);
    const candidates = [];
    for (const event of events) {
      if (!event.occurrence_id) continue;
      let detail;
      try { detail = JSON.parse(event.detail_json ?? '{}'); } catch { continue; }
      const blockers = Array.isArray(detail?.blockingOccurrenceIds) ? detail.blockingOccurrenceIds : [];
      if (!blockers.includes(staleOccurrence.id)) continue;
      const occurrence = this.db.prepare('SELECT * FROM schedule_occurrences WHERE id = ?').get(event.occurrence_id);
      if (!occurrence || occurrence.status !== 'skipped_overlap') continue;
      const check = this.#currentRuleSlot(schedule, occurrence);
      if (!check.checkable || !check.slot || check.slot.scheduledFor !== occurrence.scheduled_for) continue;
      candidates.push(occurrence);
    }
    if (candidates.length === 0) return 0;
    const nowIso = new Date(nowMs).toISOString();
    let requeued = 0;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      for (const occurrence of candidates) {
        const result = this.db.prepare(`UPDATE schedule_occurrences
            SET status = 'pending', completed_at = NULL, catch_up = 0, updated_at = ?
          WHERE id = ? AND status = 'skipped_overlap'`).run(nowIso, occurrence.id);
        if (Number(result.changes) !== 1) continue;
        this.#recordRuleRecoveryEvent(schedule, occurrence, nowMs);
        requeued += 1;
        summary.overlapRequeued += 1;
      }
      this.db.exec('COMMIT');
    } catch (error) {
      try { if (this.db.isTransaction) this.db.exec('ROLLBACK'); } catch { /* no active transaction */ }
      this.#reportError(error, 'requeueOverlapSkipped');
      summary.errors.push({ runId: null, message: errorMessage(error) });
      return 0;
    }
    return requeued;
  }

  /**
   * W362-F2: re-validate every queued run against the schedule's current rule
   * before any queued run is claimed. A run/occurrence that is no longer on the
   * current grid (edited time, timezone, start/expiry, quiet hours or recurrence)
   * is cancelled through ScheduleService.finishRun (reason persisted by W362-F4).
   * Running runs and materialized prompts are deliberately NOT selected: they are
   * already committed work and finish with their original prompt outcome.
   */
  #reconcileStaleQueued(nowMs, summary) {
    // Deliberately no LIMIT: a busy queue of approval-held/paused runs must not
    // starve the revalidation of another schedule's stale queued run.
    const rows = this.db.prepare(`SELECT id, occurrence_id, schedule_id FROM schedule_runs
      WHERE status = 'queued' ORDER BY rowid ASC`).all();
    let recovered = 0;
    for (const row of rows) {
      const schedule = this.db.prepare('SELECT * FROM schedules WHERE id = ?').get(row.schedule_id);
      const occurrence = this.db.prepare('SELECT * FROM schedule_occurrences WHERE id = ?').get(row.occurrence_id);
      if (!schedule || !occurrence || occurrence.status !== 'queued') continue;
      const check = this.#currentRuleSlot(schedule, occurrence);
      if (!check.checkable) continue; // fail open to the previous behaviour
      if (check.slot && check.slot.scheduledFor === occurrence.scheduled_for) continue; // still current
      if (this.#finish(row.id, {
        status: 'cancelled',
        error: 'schedule rule changed; stale queued occurrence cancelled',
      }, nowMs, summary)) {
        summary.ruleStaleCancelled += 1;
        if (schedule.state === 'active' && !schedule.deleted_at) {
          recovered += this.#requeueOverlapSkipped(schedule, occurrence, nowMs, summary);
        }
      }
    }
    if (recovered > 0) {
      // Queue the reinstated current-grid occurrences through the normal service
      // tick (same now); the candidate query below can then claim them.
      try {
        this.schedules.tick({ now: nowMs });
      } catch (error) {
        this.#reportError(error, 'requeueRuleChangedTick');
        summary.errors.push({ runId: null, message: errorMessage(error) });
      }
    }
    return recovered;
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
    let claimRecorded = false;
    try {
      const run = this.db.prepare('SELECT * FROM schedule_runs WHERE id = ?').get(runId);
      if (!run || run.status !== 'queued') { this.db.exec('COMMIT'); return false; }
      // S-03 defence in depth: never claim a retry gated by nextRetryAt. The
      // candidate query already excludes it; an unreadable gate fails closed.
      const retryGate = this.db.prepare(`SELECT detail_json FROM schedule_events
        WHERE run_id = ? AND type = ? ORDER BY rowid ASC LIMIT 1`).get(run.id, SCHEDULE_RETRY_EVENTS.scheduled);
      if (retryGate) {
        let gateDetail = null;
        try { gateDetail = JSON.parse(retryGate.detail_json ?? '{}'); } catch { gateDetail = null; }
        const nextMs = gateDetail ? Date.parse(gateDetail.nextRetryAt) : NaN;
        if (!Number.isFinite(nextMs) || nextMs > nowMs) { this.db.exec('COMMIT'); return false; }
      }
      const schedule = this.db.prepare('SELECT * FROM schedules WHERE id = ?').get(run.schedule_id);
      if (!schedule || schedule.deleted_at) { this.db.exec('COMMIT'); return false; }
      if (schedule.state !== 'active') { this.db.exec('COMMIT'); return false; }
      if (schedule.expires_at && nowMs >= Date.parse(schedule.expires_at)) {
        this.#finish(run.id, { status: 'cancelled', error: 'schedule expired' }, nowMs, summary);
        summary.expiredCancelled += 1;
        this.db.exec('COMMIT');
        return false;
      }
      // A requires_approval run is eligible ONLY when a single-use owner
      // approval covers THIS exact run and the approval plan still matches the
      // CURRENT schedule snapshot and has not expired. A DB-level
      // requires_approval=1 flag without that approval is never self-authorizing.
      let needsGridApprovalConsumption = false;
      if (Number(run.requires_approval) === 1) {
        const approvalState = scheduleRunApprovalConsumedState(this.db, run, schedule, nowMs);
        if (!approvalState.valid) {
          if (approvalState.reason === 'not-consumed') {
            // S-01: a grid-created run has no marker yet. Consumption is
            // attempted below, immediately before the claim and AFTER the
            // archive gate, so a deferred/archived run cannot burn an approval.
            needsGridApprovalConsumption = true;
          } else if (approvalState.reason === 'approval-expired') {
            // w742 F1: an approval that expired after admission cannot authorize
            // execution. Cancel the queued run once, with a fixed reason and
            // additive counter, and never materialize a prompt.
            if (this.#finish(run.id, {
              status: 'cancelled',
              error: 'schedule run approval expired before execution',
            }, nowMs, summary)) summary.approvalExpiredCancelled += 1;
            this.db.exec('COMMIT');
            return false;
          } else {
            // A consumed approval whose binding no longer validates (schedule
            // edited after admission, tampered approval row) must never execute.
            if (this.#finish(run.id, {
              status: 'cancelled',
              error: 'schedule changed after approval; the consumed approval plan no longer matches',
            }, nowMs, summary)) summary.approvalStaleCancelled += 1;
            this.db.exec('COMMIT');
            return false;
          }
        }
      } else if (schedule.action_safety !== 'safe') {
        // Defence in depth: an unflagged run on an external_write schedule is
        // still withheld (only the approval-checked admission stores 1).
        this.db.exec('COMMIT');
        return false;
      }
      // V7.1 P0 archive boundary: an archived destination must not materialize
      // scheduled work. Leave the schedule run/occurrence queued untouched (no
      // beginRun claim, no prompt_runs row, no worker), like an operator hold.
      const destinationArchive = promptDestinationArchiveState(this.db, {
        projectId: schedule.project_id,
        actorId: schedule.owner_user_id ?? schedule.created_by ?? null,
      });
      if (destinationArchive.archived) {
        summary.archivedDeferred += 1;
        this.db.exec('COMMIT');
        return false;
      }

      if (needsGridApprovalConsumption) {
        // Consume the registered owner-approved plan bound to THIS exact run
        // in the same BEGIN IMMEDIATE transaction as the claim + materialization
        // below (and only after the archive gate). A rollback refunds the
        // approval; a commit makes it single-use via the marker PRIMARY KEY.
        if (typeof this.schedules.consumeQueuedRunApproval !== 'function') {
          this.db.exec('COMMIT');
          return false;
        }
        const consumed = this.schedules.consumeQueuedRunApproval({ runId: run.id, now: nowMs });
        if (!consumed || consumed.consumed !== true) { this.db.exec('COMMIT'); return false; }
        const approvalState = scheduleRunApprovalConsumedState(this.db, run, schedule, nowMs);
        if (!approvalState.valid) { this.db.exec('COMMIT'); return false; }
      }

      const commandId = scheduleRunCommandId(run);
      const promptText = buildSchedulePromptText(schedule);
      const title = schedulePromptTitle(schedule, promptText);
      const existing = this.#linkedPrompt(run, schedule);

      // Claim (queued -> running) and materialize in the same transaction. The
      // service's own transaction helper joins this BEGIN IMMEDIATE. beginRun
      // re-checks active/not-deleted and the queued occurrence state.
      this.schedules.beginRun({ runId: run.id, now: nowMs });
      claimRecorded = true;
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

          if (isStopControlBarrierError(error)) {
            // W362-F1: an active stop-control barrier blocks prompt admission by
            // DB trigger. Treat it as an operator hold: roll back the whole claim
            // transaction (beginRun -> queued again, no run_started event, no
            // failed attempt) so neither retry budget nor failurePolicy=pause is
            // spent. No immediate retry loop: the next tick will re-evaluate the
            // same queued run once the operator resumes.
            try {
              this.db.exec('ROLLBACK');
            } catch (rollbackError) {
              // Let the outer handler report/clean the transaction.
              throw rollbackError;
            }
            if (claimRecorded) summary.claimed = Math.max(0, summary.claimed - 1);
            summary.barrierDeferred += 1;
            return false;
          }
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
      if (isStopControlBarrierError(error) && claimRecorded) {
        // Defensive path: a barrier error outside the materializer SAVEPOINT
        // still rolls the whole claim back instead of consuming the attempt.
        try { if (this.db.isTransaction) this.db.exec('ROLLBACK'); } catch { /* no active transaction */ }
        summary.claimed = Math.max(0, summary.claimed - 1);
        summary.barrierDeferred += 1;
        return false;
      }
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
      barrierDeferred: 0, ruleStaleCancelled: 0, overlapRequeued: 0,
      archivedDeferred: 0, retryDeferred: 0,
      failures: 0, skippedPaused: 0, skippedDeleted: 0, skippedApproval: 0, approvalStaleCancelled: 0,
      approvalExpiredCancelled: 0, errors: [],
    };
    try {
      this.#reconcileRunning(nowMs, summary, limit);
      this.#expireQueued(nowMs, nowIso, summary, limit);
      this.#cancelLinkedPrompts(summary);
      // W362-F2: validate queued work against the current rule before claiming.
      this.#reconcileStaleQueued(nowMs, summary);
      const candidates = this.db.prepare(`SELECT r.id FROM schedule_runs r JOIN schedules s ON s.id = r.schedule_id
        WHERE r.status = 'queued'
          AND s.deleted_at IS NULL AND s.state = 'active'
          AND (s.expires_at IS NULL OR s.expires_at > ?)
          AND NOT EXISTS (
                SELECT 1 FROM schedule_events rg
                WHERE rg.run_id = r.id AND rg.type = ?
                  AND (json_extract(rg.detail_json, '$.nextRetryAt') IS NULL
                       OR json_extract(rg.detail_json, '$.nextRetryAt') > ?))
          AND ((r.requires_approval = 0 AND s.action_safety = 'safe')
               OR (r.requires_approval = 1 AND EXISTS (
                     SELECT 1 FROM schedule_events e
                     WHERE e.run_id = r.id AND e.type = ?))
               OR (r.requires_approval = 1 AND EXISTS (
                     SELECT 1 FROM schedule_events e
                     JOIN approvals a ON a.id = json_extract(e.detail_json, '$.approvalId')
                     WHERE e.run_id = r.id AND e.type = ?
                       AND json_extract(e.detail_json, '$.mode') = 'grid_run'
                       AND a.kind = 'schedule.run_now' AND a.scope = 'project' AND a.scope_id = s.project_id
                       AND a.status = 'approved' AND a.requested_by = s.owner_user_id AND a.decided_by = s.owner_user_id
                       AND a.expires_at > ? AND a.payload_hash = json_extract(e.detail_json, '$.approvalPayloadHash')
                   )))
        ORDER BY r.queued_at ASC, r.rowid ASC LIMIT ?`)
        .all(nowIso, SCHEDULE_RETRY_EVENTS.scheduled, nowIso,
          SCHEDULE_RUN_APPROVAL_CONSUMED_EVENT, SCHEDULE_GRID_RUN_APPROVAL_REQUESTED_EVENT, nowIso, limit);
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
        summary.retryDeferred = Number(this.db.prepare(`SELECT COUNT(*) AS n FROM schedule_runs r
          WHERE r.status = 'queued' AND EXISTS (SELECT 1 FROM schedule_events e
            WHERE e.run_id = r.id AND e.type = ? AND json_extract(e.detail_json, '$.nextRetryAt') > ?)`)
          .get(SCHEDULE_RETRY_EVENTS.scheduled, nowIso)?.n ?? 0);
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
    if (outcome === 'cancelled') {
      finishInput.error = String(
        (isRecord(result) && result.error)
        || (abortReason && abortReason !== 'cancelled' ? `scheduled prompt ${abortReason}` : 'scheduled prompt cancelled'),
      ).slice(0, 1000);
    }
    try {
      this.schedules.finishRun(finishInput);
      if (outcome === 'cancelled') this.#persistCancelledReason(scheduleRunId, finishInput.error);
      return 'finished';
    } catch (error) {
      this.#reportError(error, 'workerFinishRun');
      return null;
    }
  }
}
