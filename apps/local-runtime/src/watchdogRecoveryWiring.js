// V10 R05 / SW-568 — production wiring for the durable watchdog recovery seam
// (`watchdogRecovery.js`, SW-560).
//
// The seam owns SQLite checkpoint/fence/receipt primitives; this module maps
// them onto the real prompt-worker lifecycle used by `v7Runtime.js` and
// `goalPromptWorker.js`:
//
//   beginPromptDispatch(run)        verified checkpoint + monotonic fence epoch
//                                   BEFORE the first dispatch write/effect.
//   commitPromptEffect(runId, ...)  fence-checked, idempotent receipt around a
//                                   synchronous durable write on the worker path.
//   settlePromptDispatch(...)       completion (`completeCheckpoint`) or
//                                   explicit loss (`reportLost`) from the real
//                                   worker outcome.
//
// Checkpoint key / generation model:
//   A prompt run can be retried after a failed/blocked/cancelled attempt
//   (`POST /api/v1/prompts/:id/retry` keeps the same prompt_runs id). One open
//   checkpoint is therefore reused across restarts/re-claims of that run, while
//   a NEW generation key is allocated once a previous generation reached a
//   terminal completed/lost outcome. The attempt counter (prompt_runs.attempts,
//   incremented by the scheduler on every claim) is the checkpoint cursor and
//   advances monotonically across a crash + restart.
//
// All time comes from the caller-injected `now` (the same clock passed to
// `createV7Runtime`); this module never reads a wall clock, performs network or
// provider I/O, or touches any store other than the caller's SQLite handle.

import { createHash } from 'node:crypto';
import { createWatchdogRecoveryStore, WatchdogRecoveryError } from './watchdogRecovery.js';

export const WATCHDOG_RECOVERY_PROMPT_STATE_SCHEMA = 'shall.watchdogRecovery.promptState.v1';
export const WATCHDOG_RECOVERY_PROMPT_KEY_PREFIX = 'prompt:';
const MAX_ID_LENGTH = 200;
// Terminal prompt outcomes that mean "this acknowledgement can never be
// completed". `completed` closes as completed; waiting/queued/paused/running
// stay open so a later claim resumes the same checkpoint (monotonic cursor and
// fence epoch). `blocked` is terminal in the scheduler and retryable by the
// owner, so the next attempt allocates a new checkpoint generation.
const DEFERRED_OUTCOMES = new Set(['paused', 'queued', 'waiting', 'running']);

function keyBase(runId) {
  const raw = `${WATCHDOG_RECOVERY_PROMPT_KEY_PREFIX}${runId}`;
  if (raw.length <= MAX_ID_LENGTH - 16) return raw;
  // Keep the store's 200-char id bound even for an adversarial run id. The
  // digest keeps the prefix deterministic and collision-resistant.
  return `${WATCHDOG_RECOVERY_PROMPT_KEY_PREFIX}${createHash('sha256').update(runId).digest('hex')}`;
}

function keyPrefix(runId) {
  return `${keyBase(runId)}:g`;
}

function generationOf(key) {
  const match = /:g(\d+)$/.exec(typeof key === 'string' ? key : '');
  return match ? Number(match[1]) : 0;
}

function normalizeEffectId(effectId) {
  const text = typeof effectId === 'string' ? effectId : '';
  if (text.trim().length === 0) {
    throw new WatchdogRecoveryError('invalid-id', 'effectId must be a non-empty string');
  }
  if (text.length <= MAX_ID_LENGTH) return text;
  return `sha256:${createHash('sha256').update(text).digest('hex')}`;
}

function assertFenceForRun(runId, fence) {
  if (!fence || typeof fence.runId !== 'string' || !fence.runId) {
    throw new WatchdogRecoveryError('invalid-fence', 'a fence returned by beginPromptDispatch is required');
  }
  if (typeof runId === 'string' && !fence.runId.startsWith(keyPrefix(runId))) {
    throw new WatchdogRecoveryError('invalid-fence', `fence for "${fence.runId}" does not belong to prompt run "${runId}"`);
  }
}

function boundedText(value, max = 500) {
  return typeof value === 'string' ? value.slice(0, max) : null;
}

function outcomeSummary(outcome) {
  return {
    status: typeof outcome?.status === 'string' ? outcome.status : 'failed',
    code: boundedText(outcome?.code, 200),
    error: boundedText(outcome?.error, 500),
  };
}

function clockValue(now) {
  const value = typeof now === 'function' ? now() : now;
  if (!Number.isFinite(value) || value < 0) {
    throw new WatchdogRecoveryError('invalid-clock', 'now must return finite epoch milliseconds');
  }
  return Math.floor(value);
}

/**
 * Build the prompt-worker recovery adapter over the caller-owned SQLite handle.
 * The `watchdogRecovery.js` store (and its two additive tables) is created
 * lazily on first use, so a runtime that never dispatches leaves no new tables
 * behind and existing boot behaviour is unchanged.
 */
export function createWatchdogRecoveryRuntime(db, { now = () => Date.now() } = {}) {
  if (!db || typeof db.prepare !== 'function' || typeof db.exec !== 'function') {
    throw new WatchdogRecoveryError('invalid-db', 'createWatchdogRecoveryRuntime requires a SQLite database handle');
  }
  if (typeof now !== 'function') {
    throw new WatchdogRecoveryError('invalid-clock', 'now must be an injected clock function');
  }

  let store = null;
  let lastError = null;

  const getStore = () => {
    if (!store) {
      // Fail early if the injected clock is unusable, before any table write.
      clockValue(now);
      store = createWatchdogRecoveryStore(db, { now });
    }
    return store;
  };

  const recordError = (error) => {
    lastError = {
      code: error?.code ?? 'watchdog-recovery/error',
      message: error?.message ?? String(error),
      at: (() => { try { return clockValue(now); } catch { return null; } })(),
    };
  };

  function promptCheckpointRows(runId) {
    getStore();
    const prefix = keyPrefix(runId);
    return db.prepare(`SELECT run_id, status, cursor, updated_at
      FROM watchdog_recovery_checkpoints
      WHERE substr(run_id, 1, ?) = ?
      ORDER BY rowid ASC`).all(prefix.length, prefix);
  }

  function latestPromptKey(runId) {
    const rows = promptCheckpointRows(runId);
    if (rows.length === 0) return null;
    rows.sort((a, b) => generationOf(a.run_id) - generationOf(b.run_id));
    return rows[rows.length - 1].run_id;
  }

  /**
   * Safe checkpoint BEFORE an unsafe step. Reuses the open checkpoint for this
   * prompt (across a reopen/restart and its higher `attempts` cursor), or opens
   * a fresh generation after a previously terminal outcome. Every call then
   * increments the persisted fence epoch and assigns this worker as owner, so
   * any earlier worker's epoch is immediately stale.
   */
  function beginPromptDispatch(run, { workerId } = {}) {
    try {
      getStore();
      if (!run || typeof run.id !== 'string' || run.id.trim().length === 0) {
        throw new WatchdogRecoveryError('invalid-id', 'run.id must be a non-empty prompt run id');
      }
      const runId = run.id;
      const rawAttempts = Number(run.attempts);
      const cursor = Number.isInteger(rawAttempts) && rawAttempts > 0 ? rawAttempts : 0;
      const owner = typeof workerId === 'string' && workerId.trim().length > 0
        ? workerId.slice(0, MAX_ID_LENGTH)
        : 'prompt-worker';
      const state = {
        schema: WATCHDOG_RECOVERY_PROMPT_STATE_SCHEMA,
        runId,
        phase: 'dispatching',
        attempt: cursor,
        mode: typeof run.mode === 'string' ? run.mode : null,
        projectId: typeof run.project_id === 'string' ? run.project_id : null,
      };

      const rows = promptCheckpointRows(runId);
      const open = rows
        .filter((row) => row.status === 'open')
        .sort((a, b) => generationOf(a.run_id) - generationOf(b.run_id))[0];
      let checkpointId;
      if (open) {
        checkpointId = open.run_id;
      } else {
        const highest = rows.reduce((max, row) => Math.max(max, generationOf(row.run_id)), 0);
        checkpointId = `${keyPrefix(runId)}${highest + 1}`;
      }

      getStore().recordCheckpoint({ runId: checkpointId, cursor, state, workerId: owner });
      const resumed = getStore().resumeCheckpoint({ runId: checkpointId, workerId: owner });
      lastError = null;
      return {
        runId,
        checkpointId,
        cursor: resumed.cursor,
        state: resumed.state,
        fence: resumed.fence,
        resumed: Boolean(open),
        generation: generationOf(checkpointId),
      };
    } catch (error) {
      recordError(error);
      throw error;
    }
  }

  /**
   * Apply one synchronous durable effect under the current fence epoch. An
   * existing receipt for (checkpoint, effectId) is returned byte-identically
   * and `apply` is NOT invoked again; a stale epoch/owner is rejected.
   */
  function commitPromptEffect(runId, fence, { effectId, apply } = {}) {
    try {
      getStore();
      assertFenceForRun(runId, fence);
      if (typeof apply !== 'function') {
        throw new WatchdogRecoveryError('invalid-effect', 'apply must be a synchronous function');
      }
      const id = normalizeEffectId(effectId);
      const result = getStore().commitFencedEffect({
        runId: fence.runId,
        effectId: id,
        epoch: fence.epoch,
        workerId: fence.workerId ?? null,
        apply,
      });
      lastError = null;
      return { ...result, effectId: id };
    } catch (error) {
      recordError(error);
      throw error;
    }
  }

  /**
   * Close the checkpoint from the real worker outcome. Completed work is
   * `completeCheckpoint`; failed/blocked/cancelled work is `reportLost` (with a
   * bounded reason) so it is never silently dropped. Non-terminal outcomes
   * leave the checkpoint open for the next claim to resume.
   */
  function settlePromptDispatch(runId, fence, outcome = {}) {
    try {
      getStore();
      assertFenceForRun(runId, fence);
      const status = typeof outcome?.status === 'string' ? outcome.status : 'failed';
      if (DEFERRED_OUTCOMES.has(status)) {
        lastError = null;
        return { closed: null, deferred: true, status };
      }
      if (status === 'completed') {
        const checkpoint = getStore().completeCheckpoint({
          runId: fence.runId,
          epoch: fence.epoch,
          workerId: fence.workerId ?? null,
          result: outcomeSummary(outcome),
        });
        lastError = null;
        return { closed: 'completed', status, checkpoint };
      }
      const code = boundedText(outcome?.code, 120);
      const reason = `worker_outcome:${status}${code ? `:${code}` : ''}`.slice(0, 200);
      const checkpoint = getStore().reportLost({
        runId: fence.runId,
        epoch: fence.epoch,
        workerId: fence.workerId ?? null,
        reason,
      });
      lastError = null;
      return { closed: 'lost', status, reason, checkpoint };
    } catch (error) {
      recordError(error);
      throw error;
    }
  }

  /**
   * Fenced abandon for an OPEN checkpoint. The caller must identify the
   * checkpoint it expects to abandon; there is deliberately no unfenced form
   * that closes whichever checkpoint happens to be open.
   *
   * Required ownership guard: `expectedAttempt` must equal the checkpoint
   * state's attempt (falling back to its cursor) and `expectedWorkerId` must
   * equal the persisted owner. Optional fence guard: `expectedCheckpointId`
   * must equal the open checkpoint run id and `expectedEpoch` must equal its
   * current epoch. Both ownership fields are required and every provided field
   * must match, otherwise the call is a no-op (returns null).
   * That prevents a stale/late or later admission-blocked attempt from closing
   * a checkpoint owned by another attempt (W572-O1).
   */
  function abandonPromptRecovery(runId, {
    reason = 'work_abandoned',
    expectedAttempt,
    expectedWorkerId,
    expectedCheckpointId,
    expectedEpoch,
  } = {}) {
    try {
      getStore();
      if (expectedAttempt === undefined || expectedWorkerId === undefined) return null;
      const rows = promptCheckpointRows(runId);
      const open = rows
        .filter((row) => row.status === 'open')
        .sort((a, b) => generationOf(a.run_id) - generationOf(b.run_id))[0];
      if (!open) return null;
      const fence = getStore().currentFence(open.run_id);
      if (!fence || fence.status !== 'open') return null;
      const current = getStore().getCheckpoint(open.run_id);
      if (!current) return null;
      const stateAttempt = Number.isInteger(Number(current.state?.attempt))
        ? Number(current.state.attempt)
        : current.cursor;
      if (
        (expectedAttempt !== undefined && Number(expectedAttempt) !== stateAttempt)
        || (expectedWorkerId !== undefined && fence.workerId !== expectedWorkerId)
        || (expectedCheckpointId !== undefined && current.runId !== expectedCheckpointId)
        || (expectedEpoch !== undefined && Number(expectedEpoch) !== fence.epoch)
      ) return null;
      const checkpoint = getStore().reportLost({
        runId: open.run_id,
        epoch: fence.epoch,
        // Re-check ownership inside reportLost's transaction as well.
        workerId: expectedWorkerId,
        reason: String(reason).slice(0, 200),
      });
      lastError = null;
      return { checkpointId: open.run_id, reason: String(reason).slice(0, 200), checkpoint };
    } catch (error) {
      recordError(error);
      throw error;
    }
  }

  /** Read-only diagnostics for the latest checkpoint generation of a prompt. */
  function promptRecoveryStatus(runId) {
    try {
      const checkpointId = latestPromptKey(runId);
      if (!checkpointId) return { runId, found: false, checkpointId: null, checkpoint: null, verify: null, receipts: [] };
      const checkpoint = getStore().getCheckpoint(checkpointId);
      const verify = getStore().verifyCheckpoint(checkpointId);
      const receipts = db.prepare(`SELECT effect_id, receipt_digest, fence_epoch, worker_id, created_at
        FROM watchdog_recovery_receipts WHERE run_id = ? ORDER BY rowid ASC`).all(checkpointId)
        .map((row) => ({
          effectId: row.effect_id,
          digest: row.receipt_digest,
          epoch: row.fence_epoch,
          workerId: row.worker_id,
          createdAt: row.created_at,
        }));
      return { runId, found: true, checkpointId, checkpoint, verify, receipts };
    } catch (error) {
      recordError(error);
      throw error;
    }
  }

  return {
    schema: 'shall.watchdogRecovery.promptWiring.v1',
    beginPromptDispatch,
    commitPromptEffect,
    settlePromptDispatch,
    abandonPromptRecovery,
    promptRecoveryStatus,
    get lastError() { return lastError; },
  };
}
