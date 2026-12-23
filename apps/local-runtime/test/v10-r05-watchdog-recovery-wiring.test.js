// V10 R05 / SW-568 — runtime/worker wiring of the durable watchdog recovery
// seam (SW-560 watchdogRecovery.js). Real temp SQLite FILE, real createV7Runtime
// and the real createGoalPromptWorker composition seam; injected clock only.
// No network, provider, keychain, OS process kill or SecureStore access.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createV7Runtime } from '../src/v7Runtime.js';
import { createGoalPromptWorker } from '../src/goalPromptWorker.js';

const BASE = Date.parse('2026-12-23T12:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();

function openDb(path) {
  const db = new DatabaseSync(path);
  // Minimal real store: only the tables createV7Runtime + goalPromptWorker
  // touch in this keychain-free slice. The two watchdog_recovery_* tables are
  // created lazily by the production wiring itself (not by this fixture).
  db.exec(`
    CREATE TABLE IF NOT EXISTS workforce_settings (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS prompt_runs (
      id TEXT PRIMARY KEY,
      project_id TEXT,
      status TEXT,
      mode TEXT,
      provider TEXT,
      prompt_text TEXT,
      steps_json TEXT DEFAULT '[]',
      attempts INTEGER DEFAULT 1,
      heartbeat_at TEXT,
      started_at TEXT,
      updated_at TEXT,
      completed_at TEXT,
      scheduled_for TEXT,
      cancel_requested INTEGER DEFAULT 0,
      cancel_reason TEXT,
      output_text TEXT,
      error TEXT
    );
  `);
  return db;
}

function insertRun(db, id, { attempts = 1, mode = 'execute' } = {}) {
  const at = iso(BASE);
  db.prepare(`INSERT INTO prompt_runs
    (id, project_id, status, mode, provider, prompt_text, steps_json, attempts, heartbeat_at, started_at, updated_at, scheduled_for)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    id, 'project_w568', 'running', mode, null, 'SW-568 synthetic prompt', '[]', attempts, at, at, at, null,
  );
}

function readSteps(db, id) {
  return JSON.parse(db.prepare('SELECT steps_json FROM prompt_runs WHERE id = ?').get(id)?.steps_json ?? '[]');
}

// The real goalPromptWorker receives every dependency through its injected
// env. Only queue/Goal/policy/budget adapters are light doubles here; the V7
// runtime is the real createV7Runtime over the temp SQLite file.
function makeHarness({ runtimeRef, db, clock, attachments = [], claimDispatch, lifecycle = null }) {
  return { worker: createGoalPromptWorker({
    readPromptRun: (id) => db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(id) ?? null,
    queue: {
      restoreGroomedPrompt: (row) => ({ row, changed: false }),
      promptDispatchBlockers: () => [],
      holdMetadataForBlockers: () => {},
      goalAttachmentRowsForPrompt: () => attachments,
      runActorId: () => 'actor_w568',
    },
    goals: {
      claimDispatch: claimDispatch ?? (() => ({ round: 1, maxRounds: 2 })),
    },
    GoalError: class GoalError extends Error {
      constructor(code, message, details = {}) {
        super(message);
        this.name = 'GoalError';
        this.code = code;
        this.details = details;
      }
    },
    pushStep: (id, label, detail = '') => {
      const row = db.prepare('SELECT steps_json FROM prompt_runs WHERE id = ?').get(id);
      const steps = JSON.parse(row?.steps_json ?? '[]');
      steps.push({ ts: iso(clock.value), label, detail });
      db.prepare('UPDATE prompt_runs SET steps_json = ?, updated_at = ? WHERE id = ?')
        .run(JSON.stringify(steps), iso(clock.value), id);
      try { runtimeRef.runtime?.notePromptStep?.(id, label, detail); } catch { /* advisory */ }
    },
    live: {
      runtime: () => runtimeRef.runtime,
      spending: () => null,
      unifiedSpendingOn: () => false,
      boundary: () => null,
      boundaryFacadeOn: () => false,
      policy: () => ({ isEnforced: () => false }),
      lifecycle: () => lifecycle,
    },
    budget: {
      legacyBudgetGuard: () => null,
      holdPromptForSpending: () => {},
      holdPromptForBudget: () => {},
      clearPromptSpendingHold: () => {},
      spendingMutated: () => {},
    },
  }) };
}

function withTempDb(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w568-watchdog-'));
  const dbPath = join(dir, 'watchdog-wiring.db');
  return Promise.resolve().then(() => fn({ dir, dbPath }))
    .finally(() => { try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ } });
}

test('SW-568 runtime reopen: verified checkpoint, monotonic fence, stale fence rejected, duplicate receipt replays without applying', () => withTempDb(async ({ dbPath }) => {
  const clock = { value: BASE };
  let db = openDb(dbPath);
  try {
    let runtime = createV7Runtime({ db, now: () => clock.value });
    const run = { id: 'pr_w568_reopen', attempts: 1, mode: 'execute', project_id: 'project_w568' };

    // --- attempt 1: checkpoint is committed before any effect ---------------
    const first = runtime.watchdogRecovery.beginPromptDispatch(run, { workerId: 'worker-a' });
    assert.equal(first.fence.epoch, 1, 'first claim gets a fresh fence epoch');
    assert.equal(first.cursor, 1, 'cursor is the durable attempt counter');
    assert.equal(first.resumed, false);
    let status = runtime.watchdogRecovery.promptRecoveryStatus(run.id);
    assert.equal(status.found, true);
    assert.equal(status.verify.verified, true, 'read-back digest verification passes');
    assert.equal(status.checkpoint.status, 'open');
    assert.equal(status.checkpoint.createdAt, BASE, 'timestamps come from the injected clock');
    assert.equal(status.checkpoint.state.phase, 'dispatching');

    let applies = 0;
    const effectId = 'goal-dispatch:pr_w568_reopen:goal_w568:1';
    const applied = runtime.watchdogRecovery.commitPromptEffect(run.id, first.fence, {
      effectId,
      apply: () => { applies += 1; return { round: 1, maxRounds: 3 }; },
    });
    assert.equal(applied.applied, true);
    assert.equal(applies, 1);
    const sameFenceReplay = runtime.watchdogRecovery.commitPromptEffect(run.id, first.fence, {
      effectId,
      apply: () => { applies += 1; return { round: 99, maxRounds: 99 }; },
    });
    assert.equal(sameFenceReplay.applied, false);
    assert.equal(sameFenceReplay.replayed, true);
    assert.equal(sameFenceReplay.identical, true);
    assert.equal(applies, 1, 'a duplicate receipt never re-applies the effect');
    assert.deepEqual(sameFenceReplay.receipt.result, { round: 1, maxRounds: 3 });
    assert.equal(sameFenceReplay.digest, applied.digest);

    // --- restart: close and reopen the SQLite file ---------------------------
    db.close();
    clock.value = BASE + 60_000;
    db = openDb(dbPath);
    runtime = createV7Runtime({ db, now: () => clock.value });

    const second = runtime.watchdogRecovery.beginPromptDispatch({ ...run, attempts: 2 }, { workerId: 'worker-b' });
    assert.equal(second.checkpointId, first.checkpointId, 'the same durable checkpoint is resumed after reopen');
    assert.equal(second.resumed, true);
    assert.equal(second.cursor, 2, 'attempt counter advanced the checkpoint cursor');
    assert.equal(second.fence.epoch, 2, 'fence epoch is monotonic across restart');
    assert.equal(second.state.attempt, 2);
    status = runtime.watchdogRecovery.promptRecoveryStatus(run.id);
    assert.equal(status.verify.verified, true);
    assert.equal(status.checkpoint.fenceEpoch, 2);
    assert.equal(status.checkpoint.updatedAt, BASE + 60_000, 'later write uses the injected clock');

    // A stale writer from before the reopen is rejected on BOTH write paths.
    let staleApplies = 0;
    assert.throws(
      () => runtime.watchdogRecovery.commitPromptEffect(run.id, first.fence, {
        effectId: 'stale-effect',
        apply: () => { staleApplies += 1; },
      }),
      (error) => error?.code === 'watchdog-recovery/stale-fence',
      'stale fence epoch is rejected for a fenced effect',
    );
    assert.equal(staleApplies, 0);
    assert.throws(
      () => runtime.watchdogRecovery.settlePromptDispatch(run.id, first.fence, { status: 'completed' }),
      (error) => error?.code === 'watchdog-recovery/stale-fence',
      'stale fence epoch is rejected for the terminal outcome',
    );

    // Replaying the pre-reopen receipt under the new fence returns the stored
    // bytes and does not call apply again.
    const replayed = runtime.watchdogRecovery.commitPromptEffect(run.id, second.fence, {
      effectId,
      apply: () => { applies += 1; return { round: 99, maxRounds: 99 }; },
    });
    assert.equal(replayed.applied, false);
    assert.equal(replayed.replayed, true);
    assert.equal(replayed.identical, true);
    assert.equal(replayed.digest, applied.digest);
    assert.equal(applies, 1);

    const completed = runtime.watchdogRecovery.settlePromptDispatch(run.id, second.fence, { status: 'completed', output: 'done' });
    assert.equal(completed.closed, 'completed');
    status = runtime.watchdogRecovery.promptRecoveryStatus(run.id);
    assert.equal(status.checkpoint.status, 'completed');
    assert.equal(status.checkpoint.result.status, 'completed');
    assert.equal(status.checkpoint.completedAt, BASE + 60_000);
    assert.equal(status.verify.resumable, false);

    // A later owner retry (same run id, higher attempts) gets a NEW generation
    // checkpoint once the previous one is terminal; it is not blocked forever
    // by the closed checkpoint.
    const third = runtime.watchdogRecovery.beginPromptDispatch({ ...run, attempts: 3 }, { workerId: 'worker-c' });
    assert.notEqual(third.checkpointId, first.checkpointId);
    assert.equal(third.generation, 2);
    assert.equal(third.resumed, false);
    assert.equal(third.fence.epoch, 1);
    const lost = runtime.watchdogRecovery.settlePromptDispatch(run.id, third.fence, {
      status: 'blocked', code: 'policy/denied', error: 'blocked by synthetic policy',
    });
    assert.equal(lost.closed, 'lost');
    status = runtime.watchdogRecovery.promptRecoveryStatus(run.id);
    assert.equal(status.checkpoint.status, 'lost');
    assert.equal(status.checkpoint.result.reason, 'worker_outcome:blocked:policy/denied');
  } finally {
    try { db.close(); } catch { /* already closed */ }
  }
}));

test('SW-568 real worker after process loss: checkpoint exists before innerWorker, attempt 2 resumes at epoch 2, stale attempt-1 fence rejected, receipt replay adds no duplicate step', () => withTempDb(async ({ dbPath }) => {
  const clock = { value: BASE };
  const runId = 'pr_w568_worker_restart';
  let db = openDb(dbPath);
  let pendingWorkerA = null;
  try {
    insertRun(db, runId, { attempts: 1 });

    // --- attempt 1: crashes (never resolves) while innerWorker is running ----
    const runtimeA = createV7Runtime({ db, now: () => clock.value });
    const runtimeRefA = { runtime: runtimeA };
    let fenceA = null;
    const originalBeginA = runtimeA.watchdogRecovery.beginPromptDispatch;
    runtimeA.watchdogRecovery.beginPromptDispatch = (...args) => {
      const result = originalBeginA(...args);
      fenceA = result.fence;
      return result;
    };
    let goalClaimsA = 0;
    let enteredA;
    const innerEnteredA = new Promise((resolve) => { enteredA = resolve; });
    let releaseA;
    const gateA = new Promise((resolve) => { releaseA = resolve; });
    const harnessA = makeHarness({
      runtimeRef: runtimeRefA, db, clock,
      attachments: [{ goal_id: 'goal_w568' }],
      claimDispatch: () => { goalClaimsA += 1; return { round: 1, maxRounds: 3 }; },
    });
    pendingWorkerA = harnessA.worker(
      { id: runId, attempts: 1, status: 'running' },
      { signal: { aborted: false }, ownerId: 'owner_w568_a' },
      async () => {
        // BEFORE the unsafe step returns: the durable checkpoint is already
        // verified, open and fenced to this worker.
        const before = runtimeA.watchdogRecovery.promptRecoveryStatus(runId);
        assert.equal(before.found, true);
        assert.equal(before.verify.verified, true);
        assert.equal(before.checkpoint.status, 'open');
        assert.equal(before.checkpoint.fenceEpoch, 1);
        assert.equal(before.checkpoint.cursor, 1);
        assert.equal(before.checkpoint.state.phase, 'dispatching');
        assert.ok(before.checkpoint.ownerWorker.includes('owner_w568_a'));
        assert.equal(goalClaimsA, 1, 'Goal round claimed exactly once under the fenced receipt');
        const recoverySteps = readSteps(db, runId).filter((step) => step.label === 'Watchdog recovery');
        assert.equal(recoverySteps.length, 1, 'dispatch-admission step written once under the receipt');
        assert.match(recoverySteps[0].detail, /fence epoch 1/);

        // Same-fence duplicate effect: stored receipt returned, no second Goal
        // round is consumed and no second admission step is written.
        const replay = runtimeA.watchdogRecovery.commitPromptEffect(runId, fenceA, {
          effectId: `goal-dispatch:${runId}:goal_w568:1`,
          apply: () => { goalClaimsA += 1; return { round: 99, maxRounds: 99 }; },
        });
        assert.equal(replay.applied, false);
        assert.equal(replay.replayed, true);
        assert.equal(replay.identical, true);
        assert.equal(goalClaimsA, 1);
        assert.equal(readSteps(db, runId).filter((step) => step.label === 'Watchdog recovery').length, 1);

        enteredA();
        await gateA; // the simulated process is lost here; it never settles
        return { status: 'completed', output: 'stale attempt must never be observed' };
      },
    ).catch(() => {});
    await innerEnteredA;
    assert.ok(fenceA, 'attempt-1 fence captured');
    const statusA = runtimeA.watchdogRecovery.promptRecoveryStatus(runId);
    assert.equal(statusA.checkpoint.status, 'open');
    assert.equal(statusA.checkpoint.fenceEpoch, 1);
    assert.ok(statusA.receipts.some((receipt) => receipt.effectId === `goal-dispatch:${runId}:goal_w568:1` && receipt.epoch === 1));

    // --- simulated process loss + reopen -------------------------------------
    db.close();
    clock.value = BASE + 5_000;
    db = openDb(dbPath);
    db.prepare('UPDATE prompt_runs SET status = ?, attempts = ?, updated_at = ? WHERE id = ?')
      .run('running', 2, iso(clock.value), runId);

    const runtimeB = createV7Runtime({ db, now: () => clock.value });
    const runtimeRefB = { runtime: runtimeB };
    let fenceB = null;
    const originalBeginB = runtimeB.watchdogRecovery.beginPromptDispatch;
    runtimeB.watchdogRecovery.beginPromptDispatch = (...args) => {
      const result = originalBeginB(...args);
      fenceB = result.fence;
      return result;
    };
    let goalClaimsB = 0;
    const harnessB = makeHarness({
      runtimeRef: runtimeRefB, db, clock,
      attachments: [{ goal_id: 'goal_w568' }],
      claimDispatch: () => { goalClaimsB += 1; return { round: 2, maxRounds: 3 }; },
    });
    let replayedFromAttempt1 = null;
    const outcomeB = await harnessB.worker(
      { id: runId, attempts: 2, status: 'running' },
      { signal: { aborted: false }, ownerId: 'owner_w568_b' },
      async () => {
        const resumed = runtimeB.watchdogRecovery.promptRecoveryStatus(runId);
        assert.equal(resumed.found, true);
        assert.equal(resumed.verify.verified, true);
        assert.equal(resumed.checkpoint.status, 'open');
        assert.equal(resumed.checkpoint.fenceEpoch, 2, 'restart resumed the checkpoint at epoch 2');
        assert.equal(resumed.checkpoint.cursor, 2);
        assert.equal(resumed.checkpoint.state.attempt, 2);
        assert.ok(resumed.checkpoint.ownerWorker.includes('owner_w568_b'));
        assert.equal(goalClaimsB, 1, 'attempt 2 claims its own Goal round once');
        // The epoch-1 receipt from the crashed attempt still replays
        // byte-identically under epoch 2 and never re-applies.
        replayedFromAttempt1 = runtimeB.watchdogRecovery.commitPromptEffect(runId, fenceB, {
          effectId: `goal-dispatch:${runId}:goal_w568:1`,
          apply: () => { throw new Error('a stored receipt must never re-apply'); },
        });
        assert.equal(replayedFromAttempt1.applied, false);
        assert.equal(replayedFromAttempt1.replayed, true);
        assert.equal(replayedFromAttempt1.identical, true);
        assert.equal(replayedFromAttempt1.epoch, 1);
        return { status: 'completed', output: 'resumed after reopen' };
      },
    );
    assert.deepEqual(outcomeB, { status: 'completed', output: 'resumed after reopen' });
    assert.ok(replayedFromAttempt1?.replayed);
    assert.equal(goalClaimsB, 1);

    const statusB = runtimeB.watchdogRecovery.promptRecoveryStatus(runId);
    assert.equal(statusB.verify.verified, true);
    assert.equal(statusB.checkpoint.status, 'completed');
    assert.equal(statusB.checkpoint.fenceEpoch, 2);
    assert.equal(statusB.checkpoint.result.status, 'completed');
    assert.equal(statusB.checkpoint.completedAt, BASE + 5_000);

    // The pre-restart worker's fence is stale after the new owner resumed.
    let staleApplies = 0;
    assert.throws(
      () => runtimeB.watchdogRecovery.commitPromptEffect(runId, fenceA, {
        effectId: `prompt-dispatch:${runId}:1`,
        apply: () => { staleApplies += 1; },
      }),
      (error) => error?.code === 'watchdog-recovery/stale-fence',
    );
    assert.equal(staleApplies, 0);
    assert.throws(
      () => runtimeB.watchdogRecovery.settlePromptDispatch(runId, fenceA, { status: 'completed' }),
      (error) => error?.code === 'watchdog-recovery/stale-fence',
    );

    // Exactly two dispatch-admission steps: attempt 1 and attempt 2. The
    // duplicate receipt replay did not add a third.
    const recoveryLabels = readSteps(db, runId).filter((step) => step.label === 'Watchdog recovery');
    assert.equal(recoveryLabels.length, 2);
    assert.match(recoveryLabels[0].detail, /fence epoch 1/);
    assert.match(recoveryLabels[1].detail, /fence epoch 2/);
  } finally {
    try { db.close(); } catch { /* already closed */ }
    void pendingWorkerA;
  }
}));

test('SW-568 real worker after restart: reportLost closes a resumed failed attempt, a retry opens a new generation and can complete', () => withTempDb(async ({ dbPath }) => {
  const clock = { value: BASE };
  const runId = 'pr_w568_worker_lost';
  let db = openDb(dbPath);
  try {
    insertRun(db, runId, { attempts: 1 });

    // Attempt 1: open a real checkpoint, then simulate process loss mid-dispatch.
    const runtimeA = createV7Runtime({ db, now: () => clock.value });
    let entered;
    const enteredPromise = new Promise((resolve) => { entered = resolve; });
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const harnessA = makeHarness({
      runtimeRef: { runtime: runtimeA }, db, clock,
    });
    const pending = harnessA.worker(
      { id: runId, attempts: 1, status: 'running' },
      { signal: { aborted: false }, ownerId: 'owner_lost_a' },
      async () => { entered(); await gate; return { status: 'completed' }; },
    ).catch(() => {});
    await enteredPromise;
    db.close();
    clock.value = BASE + 10_000;

    // Attempt 2 (after reopen): the worker fails terminally -> reportLost.
    db = openDb(dbPath);
    db.prepare('UPDATE prompt_runs SET status = ?, attempts = ?, updated_at = ? WHERE id = ?')
      .run('running', 2, iso(clock.value), runId);
    const runtimeB = createV7Runtime({ db, now: () => clock.value });
    const harnessB = makeHarness({ runtimeRef: { runtime: runtimeB }, db, clock });
    const failed = await harnessB.worker(
      { id: runId, attempts: 2, status: 'running' },
      { signal: { aborted: false }, ownerId: 'owner_lost_b' },
      async () => ({ status: 'failed', error: 'synthetic capacity rejection', code: 'synthetic/failed' }),
    );
    assert.deepEqual(failed, { status: 'failed', error: 'synthetic capacity rejection', code: 'synthetic/failed' });
    let status = runtimeB.watchdogRecovery.promptRecoveryStatus(runId);
    assert.equal(status.verify.verified, true);
    assert.equal(status.checkpoint.status, 'lost', 'a terminal failed outcome is reportLost, not silently dropped');
    assert.equal(status.checkpoint.fenceEpoch, 2);
    assert.equal(status.checkpoint.cursor, 2);
    assert.equal(status.checkpoint.result.reason, 'worker_outcome:failed:synthetic/failed');

    // Owner retry: same prompt run id, next attempt -> a fresh generation.
    db.prepare('UPDATE prompt_runs SET status = ?, attempts = ?, updated_at = ?, error = NULL WHERE id = ?')
      .run('running', 3, iso(clock.value), runId);
    const harnessC = makeHarness({ runtimeRef: { runtime: runtimeB }, db, clock });
    const completed = await harnessC.worker(
      { id: runId, attempts: 3, status: 'running' },
      { signal: { aborted: false }, ownerId: 'owner_lost_c' },
      async () => ({ status: 'completed', output: 'retry after lost succeeded' }),
    );
    assert.equal(completed.status, 'completed');
    status = runtimeB.watchdogRecovery.promptRecoveryStatus(runId);
    assert.equal(status.checkpoint.status, 'completed');
    assert.equal(status.checkpoint.result.status, 'completed');
    assert.equal(status.checkpoint.fenceEpoch, 1, 'new generation starts at a fresh epoch');
    assert.equal(status.checkpoint.cursor, 3);
    const generations = db.prepare(`SELECT run_id, status, fence_epoch, cursor FROM watchdog_recovery_checkpoints
      WHERE substr(run_id, 1, ?) = ? ORDER BY rowid ASC`).all(`prompt:${runId}:g`.length, `prompt:${runId}:g`);
    assert.equal(generations.length, 2, 'one lost generation + one completed generation');
    assert.equal(generations[0].status, 'lost');
    assert.equal(generations[0].fence_epoch, 2);
    assert.equal(generations[1].status, 'completed');
    assert.equal(generations[1].fence_epoch, 1);
    void pending;
    void release;
  } finally {
    try { db.close(); } catch { /* already closed */ }
  }
}));

test('SW-568 a late old worker after a newer owner resumed: outcome still returns, stale fence cannot overwrite the checkpoint', () => withTempDb(async ({ dbPath }) => {
  const clock = { value: BASE };
  const runId = 'pr_w568_late_old_worker';
  const dbA = openDb(dbPath);
  let dbB = null;
  try {
    insertRun(dbA, runId, { attempts: 1 });
    const runtimeA = createV7Runtime({ db: dbA, now: () => clock.value });
    let fenceA = null;
    const originalBeginA = runtimeA.watchdogRecovery.beginPromptDispatch;
    runtimeA.watchdogRecovery.beginPromptDispatch = (...args) => {
      const result = originalBeginA(...args);
      fenceA = result.fence;
      return result;
    };
    let enteredA;
    const enteredPromise = new Promise((resolve) => { enteredA = resolve; });
    let releaseA;
    const gateA = new Promise((resolve) => { releaseA = resolve; });
    const harnessA = makeHarness({ runtimeRef: { runtime: runtimeA }, db: dbA, clock });
    const workerAPromise = harnessA.worker(
      { id: runId, attempts: 1, status: 'running' },
      { signal: { aborted: false }, ownerId: 'owner_late_a' },
      async () => {
        enteredA();
        await gateA;
        return { status: 'completed', output: 'late old worker outcome' };
      },
    );
    await enteredPromise;
    assert.ok(fenceA, 'attempt-1 fence captured');

    // New owner opens a second connection to the same SQLite file and resumes
    // the open checkpoint while the old worker is still inside innerWorker.
    dbB = openDb(dbPath);
    dbB.prepare('UPDATE prompt_runs SET attempts = ?, updated_at = ? WHERE id = ?').run(2, iso(clock.value), runId);
    const runtimeB = createV7Runtime({ db: dbB, now: () => clock.value });
    const harnessB = makeHarness({ runtimeRef: { runtime: runtimeB }, db: dbB, clock });
    const outcomeB = await harnessB.worker(
      { id: runId, attempts: 2, status: 'running' },
      { signal: { aborted: false }, ownerId: 'owner_late_b' },
      async () => ({ status: 'completed', output: 'new owner outcome' }),
    );
    assert.equal(outcomeB.status, 'completed');
    let status = runtimeB.watchdogRecovery.promptRecoveryStatus(runId);
    assert.equal(status.checkpoint.status, 'completed');
    assert.equal(status.checkpoint.fenceEpoch, 2);

    // The old worker's async innerWorker now returns; it returns its outcome
    // unchanged but its stale fence cannot close or overwrite the new owner's
    // completed checkpoint, and the refusal is recorded as a recovery step.
    releaseA();
    const lateOutcome = await workerAPromise;
    assert.equal(lateOutcome.status, 'completed', 'existing worker outcome semantics are preserved');
    assert.equal(lateOutcome.output, 'late old worker outcome');
    status = runtimeB.watchdogRecovery.promptRecoveryStatus(runId);
    assert.equal(status.checkpoint.status, 'completed', 'new owner checkpoint is untouched');
    assert.equal(status.checkpoint.fenceEpoch, 2);
    assert.equal(status.checkpoint.result.status, 'completed');
    const labels = readSteps(dbB, runId);
    assert.ok(labels.some((step) => step.label === 'Watchdog recovery'
      && step.detail.includes('terminal outcome not recorded')
      && step.detail.includes('stale-fence')),
    'stale winner rejection is visible in the durable step log');
  } finally {
    try { dbB?.close(); } catch { /* ignore */ }
    try { dbA.close(); } catch { /* ignore */ }
  }
}));

test('SW-568/W572-O1 worker admission block abandons only an ownership-matching open checkpoint (reportLost), never a live other-owner checkpoint', () => withTempDb(async ({ dbPath }) => {
  const clock = { value: BASE };
  const db = openDb(dbPath);
  try {
    const runId = 'pr_w568_worker_abandon';
    insertRun(db, runId, { attempts: 2 });
    const runtime = createV7Runtime({ db, now: () => clock.value });
    // This attempt owns an OPEN checkpoint (same attempt + worker id as the
    // blocked invocation below), so the ownership-guarded abandon may close it.
    const opened = runtime.watchdogRecovery.beginPromptDispatch({ id: runId, attempts: 2, mode: 'execute', project_id: 'project_w568' }, { workerId: 'owner_abandon#2' });
    assert.equal(opened.fence.epoch, 1);

    const harness = makeHarness({
      runtimeRef: { runtime }, db, clock,
      // New attempt is terminally blocked before it can acquire its own fence.
      lifecycle: { admitPromptClaim: () => ({ linked: true, allowed: false, code: 'lifecycle/lease-stale', reason: 'lease mismatch' }) },
    });
    let innerCalls = 0;
    const blocked = await harness.worker(
      { id: runId, attempts: 2, status: 'running' },
      { signal: { aborted: false }, ownerId: 'owner_abandon' },
      async () => { innerCalls += 1; return { status: 'completed' }; },
    );
    assert.equal(blocked.status, 'blocked');
    assert.equal(blocked.code, 'lifecycle/lease-stale');
    assert.equal(innerCalls, 0, 'blocked admission never reaches the unsafe step');

    const status = runtime.watchdogRecovery.promptRecoveryStatus(runId);
    assert.equal(status.verify.verified, true);
    assert.equal(status.checkpoint.status, 'lost', 'earlier open checkpoint is explicitly reported lost');
    assert.equal(status.checkpoint.result.reason, 'lifecycle admission blocked: lifecycle/lease-stale');
    assert.equal(status.checkpoint.fenceEpoch, 1);
  } finally {
    try { db.close(); } catch { /* ignore */ }
  }
}));
