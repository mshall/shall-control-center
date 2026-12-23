// V10 R05 / SW-560 — durable worker-recovery checkpoints, fence epochs and
// idempotent effect receipts for the local runtime watchdog path.
//
// The existing v7Runtime watchdog is deliberately advisory: it does not write
// a verified checkpoint, fence an old worker, or apply an effect exactly once.
// This module is the minimal durable seam those criteria need. It stores all
// state in the caller's existing SQLite handle (no new process, network,
// provider or host mutation) and never reads a wall clock: callers inject
// `now`.
//
// Semantics:
//   - recordCheckpoint() writes a canonical (stableStringify) checkpoint state
//     and SHA-256 digest. Re-reading recomputes the digest before it is
//     considered verified/resumable.
//   - resumeCheckpoint() atomically increments the persisted fence epoch and
//     assigns the caller as owner. A previous owner's epoch is immediately
//     stale.
//   - commitFencedEffect() requires the current fence epoch and an effect id.
//     If the effect receipt already exists it is returned byte-identically and
//     the injected `apply` callback is NOT called again. Otherwise the callback
//     runs once and its receipt is committed in the same SQLite transaction.
//   - completeCheckpoint()/reportLost() are fence-checked terminal outcomes so
//     acknowledged work is either recovered or explicitly reported lost.
//
// Limits: the callback is synchronous and runs while a BEGIN IMMEDIATE
// transaction is open. A real external effect should be idempotent by
// (runId, effectId) or write via the same durable store; a crash after the
// callback but before COMMIT remains the usual two-generals edge and is not
// claimed as exactly-once for arbitrary external systems.
import { createHash } from 'node:crypto';
import { stableStringify } from '../../../packages/shall-execute/src/runWatchdog.js';

export const WATCHDOG_RECOVERY_SCHEMA = 'shall.watchdogRecovery.v1';
export const WATCHDOG_RECOVERY_VERSION = 1;
export const WATCHDOG_RECOVERY_CHECKPOINT_SCHEMA = 'shall.watchdogRecovery.checkpoint.v1';
export const WATCHDOG_RECOVERY_RECEIPT_SCHEMA = 'shall.watchdogRecovery.receipt.v1';

export class WatchdogRecoveryError extends Error {
  constructor(code, message, details = null) {
    super(message);
    this.name = 'WatchdogRecoveryError';
    this.code = `watchdog-recovery/${code}`;
    this.details = details;
  }
}

function assertId(value, name) {
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > 200) {
    throw new WatchdogRecoveryError('invalid-id', `${name} must be a non-empty string (max 200)`);
  }
  return value;
}

function assertEpoch(value) {
  if (!Number.isInteger(value) || value < 1) {
    throw new WatchdogRecoveryError('invalid-fence', 'fence epoch must be a positive integer');
  }
  return value;
}

function assertCursor(value) {
  if (!Number.isInteger(value) || value < 0) {
    throw new WatchdogRecoveryError('invalid-cursor', 'checkpoint cursor must be a non-negative integer');
  }
  return value;
}

function sha256(text) {
  return createHash('sha256').update(text).digest('hex');
}

function checkpointDigest(runId, cursor, state) {
  return `sha256:${sha256(stableStringify({
    schema: WATCHDOG_RECOVERY_CHECKPOINT_SCHEMA,
    runId,
    cursor,
    state,
  }))}`;
}

function receiptDigest(receipt) {
  return `sha256:${sha256(stableStringify(receipt))}`;
}

function canonicalState(value, name) {
  let text;
  try {
    text = stableStringify(value);
  } catch (error) {
    throw new WatchdogRecoveryError('invalid-state', `${name} must be JSON-serializable: ${error?.message ?? error}`);
  }
  if (text === undefined || text === 'null') {
    throw new WatchdogRecoveryError('invalid-state', `${name} must be a JSON value`);
  }
  return text;
}

function verifyRow(row) {
  if (!row) {
    return { found: false, verified: false, digestMatches: false, canonical: false, resumable: false, reason: 'checkpoint_missing' };
  }
  let state = null;
  let parsed = false;
  try {
    state = JSON.parse(row.state_json);
    parsed = true;
  } catch { parsed = false; }
  const schemaValid = row.schema === WATCHDOG_RECOVERY_CHECKPOINT_SCHEMA;
  const canonical = parsed && stableStringify(state) === row.state_json;
  const digestMatches = parsed && checkpointDigest(row.run_id, row.cursor, state) === row.checkpoint_digest;
  const verified = Boolean(schemaValid && parsed && canonical && digestMatches);
  return {
    found: true,
    verified,
    digestMatches,
    canonical,
    schemaValid,
    cursor: row.cursor,
    state: parsed ? state : null,
    digest: row.checkpoint_digest,
    fenceEpoch: row.fence_epoch,
    ownerWorker: row.owner_worker,
    status: row.status,
    resumable: verified && row.status === 'open',
    reason: verified ? null : (schemaValid ? 'checkpoint_digest_mismatch' : 'checkpoint_schema_mismatch'),
  };
}

function publicCheckpoint(row) {
  const verdict = verifyRow(row);
  return {
    schema: WATCHDOG_RECOVERY_SCHEMA,
    version: WATCHDOG_RECOVERY_VERSION,
    runId: row.run_id,
    cursor: row.cursor,
    state: verdict.state,
    digest: row.checkpoint_digest,
    verified: verdict.verified,
    fenceEpoch: row.fence_epoch,
    ownerWorker: row.owner_worker,
    status: row.status,
    result: row.result_json === null ? null : JSON.parse(row.result_json),
    resultDigest: row.result_digest,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    completedAt: row.completed_at,
  };
}

/**
 * Create the durable recovery seam over an existing node:sqlite DatabaseSync
 * handle. The two additive tables are created lazily with IF NOT EXISTS.
 */
export function createWatchdogRecoveryStore(db, { now = () => Date.now() } = {}) {
  if (!db || typeof db.prepare !== 'function' || typeof db.exec !== 'function') {
    throw new WatchdogRecoveryError('invalid-db', 'createWatchdogRecoveryStore requires a SQLite database handle');
  }
  if (typeof now !== 'function') {
    throw new WatchdogRecoveryError('invalid-clock', 'now must be an injected clock function');
  }
  const clock = () => {
    const value = now();
    if (!Number.isFinite(value) || value < 0) throw new WatchdogRecoveryError('invalid-clock', 'now must return finite epoch milliseconds');
    return Math.floor(value);
  };

  db.exec(`
    CREATE TABLE IF NOT EXISTS watchdog_recovery_checkpoints (
      run_id TEXT PRIMARY KEY,
      schema TEXT NOT NULL,
      cursor INTEGER NOT NULL,
      state_json TEXT NOT NULL,
      checkpoint_digest TEXT NOT NULL,
      fence_epoch INTEGER NOT NULL DEFAULT 0,
      owner_worker TEXT,
      status TEXT NOT NULL DEFAULT 'open',
      result_json TEXT,
      result_digest TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      completed_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS watchdog_recovery_receipts (
      run_id TEXT NOT NULL,
      effect_id TEXT NOT NULL,
      schema TEXT NOT NULL,
      fence_epoch INTEGER NOT NULL,
      worker_id TEXT,
      receipt_json TEXT NOT NULL,
      receipt_digest TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (run_id, effect_id)
    );
  `);

  function transaction(fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch { /* the original error wins */ }
      throw error;
    }
  }

  function readCheckpoint(runId) {
    return db.prepare('SELECT * FROM watchdog_recovery_checkpoints WHERE run_id = ?').get(runId) ?? null;
  }

  function readReceipt(runId, effectId) {
    return db.prepare('SELECT * FROM watchdog_recovery_receipts WHERE run_id = ? AND effect_id = ?').get(runId, effectId) ?? null;
  }

  function recordCheckpoint({ runId, cursor, state, workerId = null } = {}) {
    assertId(runId, 'runId');
    assertCursor(cursor);
    const stateJson = canonicalState(state, 'state');
    const digest = checkpointDigest(runId, cursor, state);
    const at = clock();
    const saved = transaction(() => {
      const existing = readCheckpoint(runId);
      if (existing) {
        const existingVerdict = verifyRow(existing);
        if (!existingVerdict.verified) {
          throw new WatchdogRecoveryError('checkpoint-corrupt', `existing checkpoint for "${runId}" does not verify`, {
            runId, reason: existingVerdict.reason,
          });
        }
        if (existing.status !== 'open') {
          throw new WatchdogRecoveryError('checkpoint-closed', `checkpoint for "${runId}" is ${existing.status}`);
        }
        if (existing.cursor === cursor && existing.checkpoint_digest === digest && existing.state_json === stateJson) {
          return readCheckpoint(runId);
        }
        if (cursor <= existing.cursor) {
          throw new WatchdogRecoveryError('checkpoint-conflict', `checkpoint for "${runId}" cannot move from cursor ${existing.cursor} to ${cursor}`);
        }
        db.prepare(`UPDATE watchdog_recovery_checkpoints
          SET cursor = ?, state_json = ?, checkpoint_digest = ?, updated_at = ?
          WHERE run_id = ?`).run(cursor, stateJson, digest, at, runId);
        return readCheckpoint(runId);
      }
      db.prepare(`INSERT INTO watchdog_recovery_checkpoints
        (run_id, schema, cursor, state_json, checkpoint_digest, fence_epoch, owner_worker, status, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, 0, ?, 'open', ?, ?)`).run(
        runId, WATCHDOG_RECOVERY_CHECKPOINT_SCHEMA, cursor, stateJson, digest, workerId, at, at,
      );
      return readCheckpoint(runId);
    });
    const verdict = verifyRow(saved);
    if (!verdict.verified) {
      throw new WatchdogRecoveryError('checkpoint-unverified', `checkpoint for "${runId}" failed read-back verification`, verdict);
    }
    return { ...publicCheckpoint(saved), verified: true };
  }

  function verifyCheckpoint(runId) {
    assertId(runId, 'runId');
    const row = readCheckpoint(runId);
    const verdict = verifyRow(row);
    if (!verdict.found) return verdict;
    return {
      found: true,
      verified: verdict.verified,
      digestMatches: verdict.digestMatches,
      canonical: verdict.canonical,
      resumable: verdict.resumable,
      cursor: row.cursor,
      state: verdict.state,
      digest: row.checkpoint_digest,
      fenceEpoch: row.fence_epoch,
      ownerWorker: row.owner_worker,
      status: row.status,
      reason: verdict.reason,
    };
  }

  function getCheckpoint(runId) {
    assertId(runId, 'runId');
    const row = readCheckpoint(runId);
    return row ? publicCheckpoint(row) : null;
  }

  function resumeCheckpoint({ runId, workerId } = {}) {
    assertId(runId, 'runId');
    assertId(workerId, 'workerId');
    const at = clock();
    const row = transaction(() => {
      const current = readCheckpoint(runId);
      const verdict = verifyRow(current);
      if (!current || !verdict.verified) {
        throw new WatchdogRecoveryError('checkpoint-unavailable', `checkpoint for "${runId}" cannot be verified for resume`, {
          found: Boolean(current), reason: verdict.reason ?? 'checkpoint_missing',
        });
      }
      if (current.status !== 'open') {
        throw new WatchdogRecoveryError('checkpoint-closed', `checkpoint for "${runId}" is ${current.status}`);
      }
      db.prepare(`UPDATE watchdog_recovery_checkpoints
        SET fence_epoch = fence_epoch + 1, owner_worker = ?, updated_at = ?
        WHERE run_id = ?`).run(workerId, at, runId);
      return readCheckpoint(runId);
    });
    return {
      runId,
      cursor: row.cursor,
      state: JSON.parse(row.state_json),
      digest: row.checkpoint_digest,
      fence: { runId, epoch: row.fence_epoch, workerId: row.owner_worker },
      recoveredFromCheckpoint: true,
    };
  }

  function currentFence(runId) {
    assertId(runId, 'runId');
    const row = readCheckpoint(runId);
    if (!row) return null;
    return { runId, epoch: row.fence_epoch, workerId: row.owner_worker, status: row.status };
  }

  function assertFenceInTransaction(runId, { epoch, workerId = null }) {
    assertEpoch(epoch);
    const row = readCheckpoint(runId);
    if (!row) throw new WatchdogRecoveryError('stale-fence', `no checkpoint/fence exists for "${runId}"`);
    if (row.fence_epoch !== epoch) {
      throw new WatchdogRecoveryError('stale-fence', `fence epoch ${epoch} is stale for "${runId}" (current ${row.fence_epoch})`, {
        runId, attemptedEpoch: epoch, currentEpoch: row.fence_epoch,
      });
    }
    if (workerId !== null && row.owner_worker !== workerId) {
      throw new WatchdogRecoveryError('stale-fence', `worker "${workerId}" no longer owns "${runId}"`, {
        runId, attemptedEpoch: epoch, ownerWorker: row.owner_worker,
      });
    }
    return row;
  }

  function commitFencedEffect({ runId, effectId, epoch, workerId = null, apply } = {}) {
    assertId(runId, 'runId');
    assertId(effectId, 'effectId');
    assertEpoch(epoch);
    if (typeof apply !== 'function') throw new WatchdogRecoveryError('invalid-effect', 'apply must be a synchronous function');
    const at = clock();
    return transaction(() => {
      const checkpoint = assertFenceInTransaction(runId, { epoch, workerId });
      if (checkpoint.status !== 'open') {
        throw new WatchdogRecoveryError('checkpoint-closed', `checkpoint for "${runId}" is ${checkpoint.status}`);
      }
      const existing = readReceipt(runId, effectId);
      if (existing) {
        let receipt;
        try { receipt = JSON.parse(existing.receipt_json); } catch {
          throw new WatchdogRecoveryError('receipt-corrupt', `receipt for "${runId}/${effectId}" is unreadable`);
        }
        if (receiptDigest(receipt) !== existing.receipt_digest || existing.schema !== WATCHDOG_RECOVERY_RECEIPT_SCHEMA) {
          throw new WatchdogRecoveryError('receipt-corrupt', `receipt for "${runId}/${effectId}" failed verification`);
        }
        return {
          applied: false, replayed: true, identical: true,
          receipt, digest: existing.receipt_digest, epoch: existing.fence_epoch,
        };
      }
      const result = apply();
      if (result && typeof result.then === 'function') {
        throw new WatchdogRecoveryError('invalid-effect', 'apply must be synchronous; a promise was returned');
      }
      const receipt = {
        schema: WATCHDOG_RECOVERY_RECEIPT_SCHEMA,
        runId,
        effectId,
        epoch,
        workerId,
        result: result === undefined ? null : result,
      };
      const receiptJson = stableStringify(receipt);
      const digest = receiptDigest(receipt);
      db.prepare(`INSERT INTO watchdog_recovery_receipts
        (run_id, effect_id, schema, fence_epoch, worker_id, receipt_json, receipt_digest, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(
        runId, effectId, WATCHDOG_RECOVERY_RECEIPT_SCHEMA, epoch, workerId, receiptJson, digest, at,
      );
      return { applied: true, replayed: false, identical: false, receipt, digest, epoch };
    });
  }

  function getReceipt(runId, effectId) {
    assertId(runId, 'runId');
    assertId(effectId, 'effectId');
    const row = readReceipt(runId, effectId);
    if (!row) return null;
    const receipt = JSON.parse(row.receipt_json);
    return {
      receipt,
      digest: row.receipt_digest,
      verified: receiptDigest(receipt) === row.receipt_digest && row.schema === WATCHDOG_RECOVERY_RECEIPT_SCHEMA,
      epoch: row.fence_epoch,
      workerId: row.worker_id,
    };
  }

  function closeCheckpoint(runId, { epoch, workerId = null, status, result = null } = {}) {
    assertId(runId, 'runId');
    assertEpoch(epoch);
    if (status !== 'completed' && status !== 'lost') {
      throw new WatchdogRecoveryError('invalid-status', 'checkpoint close status must be completed or lost');
    }
    const at = clock();
    const resultJson = result === null || result === undefined ? null : canonicalState(result, 'result');
    const resultDigest = resultJson === null ? null : `sha256:${sha256(resultJson)}`;
    return transaction(() => {
      const current = assertFenceInTransaction(runId, { epoch, workerId });
      if (current.status !== 'open') {
        throw new WatchdogRecoveryError('checkpoint-closed', `checkpoint for "${runId}" is already ${current.status}`);
      }
      db.prepare(`UPDATE watchdog_recovery_checkpoints
        SET status = ?, result_json = ?, result_digest = ?, completed_at = ?, updated_at = ?
        WHERE run_id = ?`).run(status, resultJson, resultDigest, at, at, runId);
      return publicCheckpoint(readCheckpoint(runId));
    });
  }

  function completeCheckpoint({ runId, epoch, workerId = null, result = null } = {}) {
    return closeCheckpoint(runId, { epoch, workerId, status: 'completed', result });
  }

  function reportLost({ runId, epoch, workerId = null, reason = 'unrecoverable' } = {}) {
    assertId(reason, 'reason');
    return closeCheckpoint(runId, { epoch, workerId, status: 'lost', result: { reason } });
  }

  return {
    schema: WATCHDOG_RECOVERY_SCHEMA,
    version: WATCHDOG_RECOVERY_VERSION,
    recordCheckpoint,
    verifyCheckpoint,
    getCheckpoint,
    resumeCheckpoint,
    currentFence,
    commitFencedEffect,
    getReceipt,
    completeCheckpoint,
    reportLost,
  };
}
