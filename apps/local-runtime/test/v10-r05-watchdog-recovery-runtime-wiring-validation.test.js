// V10 R05 / SW-572 — independent validation of SW-568's production wiring of
// the durable watchdog recovery seam into the V7 runtime + goal-aware prompt
// worker. VALIDATION ONLY: no product source edits.
//
// Real temp SQLite FILE (node:sqlite DatabaseSync), real createV7Runtime, real
// createGoalPromptWorker with its production dependency-injection contract and
// an injected deterministic clock. No network, provider, keychain/SecureStore,
// OS process kill, or full-suite execution is used here.
//
// Evidence: reports/evidence/v10-r05-watchdog-recovery-runtime-wiring-validation-2026-12-23.json
// Report:   docs/implementation/workstreams/v10-r05-watchdog-recovery-runtime-wiring-validation.md
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { createV7Runtime } from '../src/v7Runtime.js';
import { createGoalPromptWorker } from '../src/goalPromptWorker.js';
import { openStore, migrate } from '../../../packages/shall-store/src/index.js';
import { GoalService, GoalError } from '../../../packages/shall-product/src/goals.js';

const BASE = Date.parse('2026-12-23T12:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();
const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const W572_HEAD = '3de37c8983c6dbfed9a6a9979834bb75e97f4fbc';
const W572_PREFIX = '58f1f4f1337485095a918634c7c6bc7412a747b8';
const CHECKPOINT_SCHEMA = 'shall.watchdogRecovery.checkpoint.v1';
const RECEIPT_SCHEMA = 'shall.watchdogRecovery.receipt.v1';
const PROMPT_STATE_SCHEMA = 'shall.watchdogRecovery.promptState.v1';

// A deliberately independent canonical serializer (sorted keys, no undefined
// object members) so the checkpoint/receipt digest assertions do not just call
// the same helper the production store uses.
function canonical(value) {
  if (value === null) return 'null';
  const type = typeof value;
  if (type === 'number') return Number.isFinite(value) ? JSON.stringify(value === 0 ? 0 : value) : 'null';
  if (type === 'string' || type === 'boolean') return JSON.stringify(value);
  if (type === 'undefined' || type === 'function' || type === 'symbol') return undefined;
  if (Array.isArray(value)) return `[${value.map((item) => canonical(item) ?? 'null').join(',')}]`;
  const keys = Object.keys(value).filter((key) => value[key] !== undefined).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
}

function checkpointDigest(runId, cursor, state) {
  return `sha256:${sha256(canonical({ schema: CHECKPOINT_SCHEMA, runId, cursor, state }))}`;
}

function receiptDigest(receipt) {
  return `sha256:${sha256(canonical(receipt))}`;
}

function assertVerifiedCheckpointRow(row, runId) {
  assert.ok(row, 'checkpoint row exists');
  assert.equal(row.schema, CHECKPOINT_SCHEMA);
  const state = JSON.parse(row.state_json);
  assert.equal(canonical(state), row.state_json, 'state_json is canonical');
  assert.equal(
    row.checkpoint_digest,
    checkpointDigest(runId, row.cursor, state),
    'checkpoint digest recomputed independently from row bytes',
  );
  return state;
}

function assertVerifiedReceiptRow(row) {
  assert.ok(row, 'receipt row exists');
  assert.equal(row.schema, RECEIPT_SCHEMA);
  const receipt = JSON.parse(row.receipt_json);
  assert.equal(canonical(receipt), row.receipt_json, 'receipt_json is canonical');
  assert.equal(row.receipt_digest, receiptDigest(receipt), 'receipt digest recomputed independently');
  return receipt;
}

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

function insertRun(db, id, { attempts = 1, mode = 'execute', projectId = 'project_w572' } = {}) {
  const at = iso(BASE);
  db.prepare(`INSERT INTO prompt_runs
    (id, project_id, status, mode, provider, prompt_text, steps_json, attempts, heartbeat_at, started_at, updated_at, scheduled_for)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    id, projectId, 'running', mode, null, 'SW-572 validation synthetic prompt', '[]', attempts, at, at, at, null,
  );
}

function readSteps(db, id) {
  return JSON.parse(db.prepare('SELECT steps_json FROM prompt_runs WHERE id = ?').get(id)?.steps_json ?? '[]');
}

function checkpointRows(db, runId) {
  const prefix = `prompt:${runId}:g`;
  return db.prepare(`SELECT * FROM watchdog_recovery_checkpoints
    WHERE substr(run_id, 1, ?) = ? ORDER BY rowid ASC`).all(prefix.length, prefix);
}

function receiptRows(db, checkpointId) {
  return db.prepare('SELECT * FROM watchdog_recovery_receipts WHERE run_id = ? ORDER BY rowid ASC').all(checkpointId);
}

function checkpointRow(db, checkpointId) {
  return db.prepare('SELECT * FROM watchdog_recovery_checkpoints WHERE run_id = ?').get(checkpointId) ?? null;
}

// The real goalPromptWorker with production dependency injection. Only the
// peer services (GoalService claim, admission gates, step writer, budget
// hooks) are small deterministic doubles; the V7 runtime is the real
// createV7Runtime over the temp SQLite file.
function makeHarness({
  db, clock, runtimeRef, attachments = [], claimDispatch, lifecycle = null,
  boundary = null, boundaryFacadeOn = false, queue = {}, budget = {},
}) {
  const counters = { claims: 0 };
  const worker = createGoalPromptWorker({
    readPromptRun: (id) => db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(id) ?? null,
    queue: {
      restoreGroomedPrompt: (row) => ({ row, changed: false }),
      promptDispatchBlockers: () => [],
      holdMetadataForBlockers: () => {},
      goalAttachmentRowsForPrompt: () => attachments,
      runActorId: () => 'actor_w572',
      ...queue,
    },
    goals: {
      claimDispatch: (input) => {
        counters.claims += 1;
        return claimDispatch ? claimDispatch(input) : { round: counters.claims, maxRounds: 5 };
      },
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
      boundary: () => boundary,
      boundaryFacadeOn: () => boundaryFacadeOn,
      policy: () => ({ isEnforced: () => false }),
      lifecycle: () => lifecycle,
    },
    budget: {
      legacyBudgetGuard: () => null,
      holdPromptForSpending: () => {},
      holdPromptForBudget: () => {},
      clearPromptSpendingHold: () => {},
      spendingMutated: () => {},
      ...budget,
    },
  });
  return { worker, counters };
}

function captureFences(runtime) {
  const fences = [];
  const api = runtime.watchdogRecovery;
  const original = api.beginPromptDispatch;
  api.beginPromptDispatch = (...args) => {
    const result = original.apply(api, args);
    fences.push(result.fence);
    return result;
  };
  return fences;
}

function withTempDb(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w572-watchdog-'));
  const dbPath = join(dir, 'watchdog-wiring-validation.db');
  return Promise.resolve().then(() => fn({ dir, dbPath }))
    .finally(() => { try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ } });
}

// ---------------------------------------------------------------------------
// W572-C1 — order: verified durable checkpoint BEFORE the Goal round claim and
// BEFORE innerWorker; cursor/state/owner/clock are the real worker's values.
// ---------------------------------------------------------------------------
test('W572 C1: real worker commits a digest-verified checkpoint before Goal claim and innerWorker, under the injected clock', () => withTempDb(async ({ dbPath }) => {
  const clock = { value: BASE };
  const db = openDb(dbPath);
  try {
    const runId = 'pr_w572_order';
    insertRun(db, runId, { attempts: 1 });
    const runtime = createV7Runtime({ db, now: () => clock.value });
    const checkpointId = `prompt:${runId}:g1`;
    let rowAtClaim = null;
    let rowAtInner = null;
    let innerCalls = 0;
    const harness = makeHarness({
      db, clock, runtimeRef: { runtime }, attachments: [{ goal_id: 'goal_w572_order' }],
      claimDispatch: () => {
        rowAtClaim = checkpointRow(db, checkpointId);
        assert.ok(rowAtClaim, 'checkpoint row exists when goals.claimDispatch is applied');
        assert.equal(rowAtClaim.status, 'open');
        assert.equal(rowAtClaim.fence_epoch, 1);
        assert.equal(rowAtClaim.cursor, 1);
        assert.equal(rowAtClaim.created_at, BASE, 'injected clock produced createdAt');
        assert.equal(rowAtClaim.owner_worker, 'owner_w572_order#1');
        assert.equal(db.isTransaction, true, 'the Goal claim runs inside the fenced receipt BEGIN IMMEDIATE');
        return { round: 1, maxRounds: 3 };
      },
    });
    const outcome = await harness.worker(
      { id: runId, attempts: 1, status: 'running' },
      { signal: { aborted: false }, ownerId: 'owner_w572_order' },
      async () => {
        innerCalls += 1;
        rowAtInner = checkpointRow(db, checkpointId);
        assert.ok(rowAtInner, 'checkpoint row exists before innerWorker');
        assert.equal(rowAtInner.status, 'open');
        assert.equal(rowAtInner.fence_epoch, 1);
        assert.equal(innerCalls, 1);
        assert.equal(harness.counters.claims, 1);
        const steps = readSteps(db, runId);
        assert.deepEqual(steps.map((step) => step.label), ['Goal dispatch claimed', 'Watchdog recovery']);
        assert.match(steps[1].detail, /fence epoch 1/);
        assert.match(steps[1].detail, /dispatch admitted/);
        return { status: 'completed', output: 'ordered' };
      },
    );
    assert.equal(outcome.status, 'completed');
    assert.equal(innerCalls, 1);
    assert.equal(harness.counters.claims, 1);

    // Independent digest verification of the bytes captured at both instants.
    const stateAtClaim = assertVerifiedCheckpointRow(rowAtClaim, checkpointId);
    assert.deepEqual(stateAtClaim, {
      schema: PROMPT_STATE_SCHEMA, runId, phase: 'dispatching', attempt: 1, mode: 'execute', projectId: 'project_w572',
    });
    assertVerifiedCheckpointRow(rowAtInner, checkpointId);
    const finalRow = checkpointRow(db, checkpointId);
    assertVerifiedCheckpointRow(finalRow, checkpointId);
    assert.equal(finalRow.status, 'completed');
    assert.equal(finalRow.fence_epoch, 1);
    assert.equal(finalRow.completed_at, BASE);
    for (const receipt of receiptRows(db, checkpointId)) assertVerifiedReceiptRow(receipt);
    const ids = receiptRows(db, checkpointId).map((row) => row.effect_id).sort();
    assert.deepEqual(ids, [
      `goal-dispatch:${runId}:goal_w572_order:1`,
      `prompt-dispatch:${runId}:1`,
    ]);
  } finally {
    try { db.close(); } catch { /* ignore */ }
  }
}));

// ---------------------------------------------------------------------------
// W572-C2 — reopen resumes the same checkpoint at cursor 2 / fence epoch 2; the
// pre-reopen fence is stale on effect+terminal writes and cannot advance or
// overwrite; epoch-1 receipts replay byte-identically under epoch 2 with NO
// second apply, Goal round or step.
// ---------------------------------------------------------------------------
test('W572 C2: reopen resumes the same checkpoint at epoch 2; stale epoch-1 fence is rejected; epoch-1 receipts replay byte-identically with no second apply, Goal round or step', () => withTempDb(async ({ dbPath }) => {
  const clock = { value: BASE };
  const runId = 'pr_w572_reopen';
  const checkpointId = `prompt:${runId}:g1`;
  let db = openDb(dbPath);
  let pendingA;
  try {
    insertRun(db, runId, { attempts: 1 });
    const runtimeA = createV7Runtime({ db, now: () => clock.value });
    const fencesA = captureFences(runtimeA);
    let enteredA;
    const enteredPromise = new Promise((resolve) => { enteredA = resolve; });
    let releaseA;
    const gateA = new Promise((resolve) => { releaseA = resolve; });
    const harnessA = makeHarness({
      db, clock, runtimeRef: { runtime: runtimeA }, attachments: [{ goal_id: 'goal_w572_reopen' }],
      claimDispatch: () => ({ round: 1, maxRounds: 4 }),
    });
    pendingA = harnessA.worker(
      { id: runId, attempts: 1, status: 'running' },
      { signal: { aborted: false }, ownerId: 'owner_w572_a' },
      async () => { enteredA(); await gateA; return { status: 'completed', output: 'attempt 1 was lost' }; },
    );
    await enteredPromise;
    const fenceA = fencesA[0];
    assert.ok(fenceA, 'attempt-1 fence captured');
    const before = checkpointRow(db, checkpointId);
    assertVerifiedCheckpointRow(before, checkpointId);
    assert.equal(before.status, 'open');
    assert.equal(before.fence_epoch, 1);
    assert.equal(before.cursor, 1);
    assert.equal(before.created_at, BASE);
    const receiptsBefore = receiptRows(db, checkpointId);
    assert.equal(receiptsBefore.length, 2);
    for (const row of receiptsBefore) assertVerifiedReceiptRow(row);
    const receiptBytesBefore = new Map(receiptsBefore.map((row) => [row.effect_id, row.receipt_json]));
    const stepsBefore = readSteps(db, runId).length;
    assert.equal(harnessA.counters.claims, 1);

    // --- simulated process loss: close the handle and reopen the file --------
    db.close();
    clock.value = BASE + 5_000;
    db = openDb(dbPath);
    db.prepare('UPDATE prompt_runs SET status = ?, attempts = ?, updated_at = ? WHERE id = ?')
      .run('running', 2, iso(clock.value), runId);

    const runtimeB = createV7Runtime({ db, now: () => clock.value });
    const fencesB = captureFences(runtimeB);
    let replayed = 0;
    const harnessB = makeHarness({
      db, clock, runtimeRef: { runtime: runtimeB }, attachments: [{ goal_id: 'goal_w572_reopen' }],
      claimDispatch: () => ({ round: 2, maxRounds: 4 }),
    });
    const outcomeB = await harnessB.worker(
      { id: runId, attempts: 2, status: 'running' },
      { signal: { aborted: false }, ownerId: 'owner_w572_b' },
      async () => {
        const fenceB = fencesB[0];
        assert.ok(fenceB, 'attempt-2 fence captured');
        const resumed = runtimeB.watchdogRecovery.promptRecoveryStatus(runId);
        assert.equal(resumed.found, true);
        assert.equal(resumed.checkpointId, checkpointId, 'the same durable checkpoint is resumed after reopen');
        assert.equal(resumed.verify.verified, true);
        assert.equal(resumed.checkpoint.status, 'open');
        assert.equal(resumed.checkpoint.fenceEpoch, 2, 'fence epoch incremented across the reopen');
        assert.equal(resumed.checkpoint.cursor, 2, 'cursor advanced to the scheduler attempt');
        assert.equal(resumed.checkpoint.state.attempt, 2);
        assert.equal(resumed.checkpoint.createdAt, BASE, 'createdAt is preserved');
        assert.equal(resumed.checkpoint.updatedAt, BASE + 5_000, 'resume uses the injected clock');
        assert.equal(resumed.checkpoint.ownerWorker, 'owner_w572_b#2');
        assert.equal(harnessB.counters.claims, 1, 'attempt 2 claims its own Goal round once');

        // Replay BOTH epoch-1 receipts under the current epoch-2 fence. The
        // apply callbacks must never run and the stored receipt bytes must not
        // change.
        for (const effectId of [
          `goal-dispatch:${runId}:goal_w572_reopen:1`,
          `prompt-dispatch:${runId}:1`,
        ]) {
          const replay = runtimeB.watchdogRecovery.commitPromptEffect(runId, fenceB, {
            effectId,
            apply: () => { throw new Error('a stored receipt must never re-apply'); },
          });
          assert.equal(replay.applied, false);
          assert.equal(replay.replayed, true);
          assert.equal(replay.identical, true);
          assert.equal(replay.epoch, 1, 'a replayed receipt keeps its original epoch');
          assert.equal(replay.digest, receiptDigest(JSON.parse(receiptBytesBefore.get(effectId))));
          assert.deepEqual(replay.receipt, JSON.parse(receiptBytesBefore.get(effectId)));
          replayed += 1;
        }
        assert.equal(replayed, 2);
        for (const row of receiptRows(db, checkpointId)) {
          if (receiptBytesBefore.has(row.effect_id)) {
            assert.equal(row.receipt_json, receiptBytesBefore.get(row.effect_id), 'stored receipt bytes unchanged by replay');
          }
        }
        const stepsNow = readSteps(db, runId);
        assert.equal(stepsNow.length, stepsBefore + 2, 'attempt 2 adds its Goal step and one admission step only');
        assert.deepEqual(stepsNow.map((step) => step.label), [
          'Goal dispatch claimed', 'Watchdog recovery', 'Goal dispatch claimed', 'Watchdog recovery',
        ]);
        assert.equal(stepsNow.filter((step) => step.label === 'Watchdog recovery').length, 2);
        assert.equal(harnessB.counters.claims, 1, 'receipt replay consumed no extra Goal round');
        return { status: 'completed', output: 'resumed after reopen' };
      },
    );
    assert.deepEqual(outcomeB, { status: 'completed', output: 'resumed after reopen' });
    assert.equal(harnessB.counters.claims, 1);
    const afterB = checkpointRow(db, checkpointId);
    assertVerifiedCheckpointRow(afterB, checkpointId);
    assert.equal(afterB.status, 'completed');
    assert.equal(afterB.fence_epoch, 2);
    assert.equal(afterB.cursor, 2);
    assert.equal(afterB.completed_at, BASE + 5_000);
    const receiptsAfterB = receiptRows(db, checkpointId);
    assert.equal(receiptsAfterB.length, 4, 'two receipts per dispatched attempt, no duplicates');

    // Now the pre-reopen worker's fence is stale, both before and after the
    // newer worker completes. It cannot apply, close, advance or overwrite.
    let staleApplies = 0;
    assert.throws(
      () => runtimeB.watchdogRecovery.commitPromptEffect(runId, fenceA, {
        effectId: 'w572-stale-effect',
        apply: () => { staleApplies += 1; },
      }),
      (error) => error?.code === 'watchdog-recovery/stale-fence',
    );
    assert.equal(staleApplies, 0, 'stale fence effect callback is never applied');
    assert.throws(
      () => runtimeB.watchdogRecovery.settlePromptDispatch(runId, fenceA, { status: 'lost', code: 'stale' }),
      (error) => error?.code === 'watchdog-recovery/stale-fence',
    );
    const afterStale = checkpointRow(db, checkpointId);
    assert.deepEqual(afterStale, afterB, 'stale fence changed no checkpoint byte/field');
    assert.equal(receiptRows(db, checkpointId).length, 4, 'stale fence added no receipt');
    assert.equal(runtimeB.watchdogRecovery.promptRecoveryStatus(runId).checkpoint.fenceEpoch, 2);
    void pendingA;
    void releaseA;
  } finally {
    try { db.close(); } catch { /* ignore */ }
  }
}));

// ---------------------------------------------------------------------------
// W572-C3 — a corrupt/invalid checkpoint fails CLOSED before any Goal claim or
// innerWorker, releases the admission reservation made earlier, writes a
// durable failure step, and leaves the corrupt row untouched (no generation
// churn, no overwrite).
// ---------------------------------------------------------------------------
test('W572 C3: corrupt checkpoint fails closed — no Goal claim, no innerWorker, boundary reservation released, durable step, corrupt bytes untouched', () => withTempDb(async ({ dbPath }) => {
  const clock = { value: BASE };
  const db = openDb(dbPath);
  try {
    const runId = 'pr_w572_corrupt_checkpoint';
    const checkpointId = `prompt:${runId}:g1`;
    insertRun(db, runId, { attempts: 1 });
    const runtime = createV7Runtime({ db, now: () => clock.value });
    // Seed a genuine verified checkpoint, then corrupt its state bytes.
    const seeded = runtime.watchdogRecovery.beginPromptDispatch(
      { id: runId, attempts: 1, mode: 'execute', project_id: 'project_w572' },
      { workerId: 'seed_w572' },
    );
    assert.equal(seeded.checkpointId, checkpointId);
    assert.equal(seeded.fence.epoch, 1);
    const goodRow = checkpointRow(db, checkpointId);
    assertVerifiedCheckpointRow(goodRow, checkpointId);
    db.prepare('UPDATE watchdog_recovery_checkpoints SET state_json = REPLACE(state_json, ?, ?) WHERE run_id = ?')
      .run('"dispatching"', '"tampered"', checkpointId);
    assert.throws(() => assertVerifiedCheckpointRow(checkpointRow(db, checkpointId), checkpointId));
    const tamperedRow = checkpointRow(db, checkpointId);

    const boundaryCalls = { claim: 0, authorize: 0, release: [] };
    const boundary = {
      claimPrompt: () => { boundaryCalls.claim += 1; return { allowed: true, spending: { allowed: true } }; },
      authorizePromptDispatch: () => { boundaryCalls.authorize += 1; return { allowed: true }; },
      releasePromptClaim: (id, options) => { boundaryCalls.release.push({ id, options }); },
    };
    let innerCalls = 0;
    const harness = makeHarness({
      db, clock, runtimeRef: { runtime }, attachments: [{ goal_id: 'goal_w572_corrupt' }],
      boundary, boundaryFacadeOn: true,
    });
    const outcome = await harness.worker(
      { id: runId, attempts: 2, status: 'running' },
      { signal: { aborted: false }, ownerId: 'owner_w572_corrupt' },
      async () => { innerCalls += 1; return { status: 'completed' }; },
    );
    assert.equal(outcome.status, 'blocked');
    assert.equal(outcome.code, 'watchdog-recovery/checkpoint-corrupt');
    assert.match(outcome.error, /does not verify|failed/i);
    assert.equal(innerCalls, 0, 'no unsafe innerWorker step after a corrupt checkpoint');
    assert.equal(harness.counters.claims, 0, 'no Goal round is consumed after a corrupt checkpoint');
    assert.equal(boundaryCalls.claim, 1);
    assert.equal(boundaryCalls.authorize, 0, 'pre-dispatch authorization was never reached');
    assert.equal(boundaryCalls.release.length, 1, 'the facade claim reservation is released exactly once');
    assert.equal(boundaryCalls.release[0].id, runId);
    assert.match(boundaryCalls.release[0].options.reason, /watchdog recovery checkpoint failed before dispatch/);

    assert.deepEqual(checkpointRow(db, checkpointId), tamperedRow, 'the corrupt checkpoint row is not overwritten');
    assert.equal(checkpointRows(db, runId).length, 1, 'fail-closed did not open another generation');
    const steps = readSteps(db, runId);
    assert.ok(steps.length >= 1);
    const last = steps[steps.length - 1];
    assert.equal(last.label, 'Watchdog recovery');
    assert.match(last.detail, /checkpoint failed before dispatch/);
    assert.match(last.detail, /checkpoint-corrupt/);
  } finally {
    try { db.close(); } catch { /* ignore */ }
  }
}));

// ---------------------------------------------------------------------------
// W572-C4 — a REAL receipt insert failure (SQLite trigger ABORT) during the
// fenced dispatch-admission write fails CLOSED: the in-transaction admission
// step is rolled back, innerWorker is never called, the checkpoint is reported
// lost, the reservation is released, a durable failure step is written, and a
// later retry opens a fresh generation and completes.
// ---------------------------------------------------------------------------
test('W572 C4: dispatch-admission receipt write failure fails closed (rollback, no innerWorker, reportLost, reservation released); retry after removing the failure completes', () => withTempDb(async ({ dbPath }) => {
  const clock = { value: BASE };
  const db = openDb(dbPath);
  try {
    const runId = 'pr_w572_receipt_failure';
    insertRun(db, runId, { attempts: 1 });
    const runtime = createV7Runtime({ db, now: () => clock.value });
    // Lazily create the production recovery tables so the failure trigger can
    // be installed BEFORE dispatch; no row is inserted by this status read.
    const empty = runtime.watchdogRecovery.promptRecoveryStatus(runId);
    assert.equal(empty.found, false);
    db.exec(`
      CREATE TRIGGER w572_block_admission_receipt
      BEFORE INSERT ON watchdog_recovery_receipts
      WHEN NEW.effect_id LIKE 'prompt-dispatch:%'
      BEGIN SELECT RAISE(ABORT, 'w572 synthetic receipt write failure'); END;
    `);

    const boundaryCalls = { claim: 0, authorize: 0, release: [] };
    const boundary = {
      claimPrompt: () => { boundaryCalls.claim += 1; return { allowed: true, spending: { allowed: true } }; },
      authorizePromptDispatch: () => { boundaryCalls.authorize += 1; return { allowed: true }; },
      releasePromptClaim: (id, options) => { boundaryCalls.release.push({ id, options }); },
    };
    let innerCalls = 0;
    const harness = makeHarness({
      db, clock, runtimeRef: { runtime }, attachments: [{ goal_id: 'goal_w572_receipt' }],
      boundary, boundaryFacadeOn: true,
    });
    const blocked = await harness.worker(
      { id: runId, attempts: 1, status: 'running' },
      { signal: { aborted: false }, ownerId: 'owner_w572_receipt' },
      async () => { innerCalls += 1; return { status: 'completed' }; },
    );
    assert.equal(blocked.status, 'blocked');
    assert.equal(blocked.code, 'ERR_SQLITE_ERROR', 'the real SQLite receipt error is surfaced as blocked');
    assert.match(blocked.error, /w572 synthetic receipt write failure/);
    assert.equal(innerCalls, 0, 'no dispatch after the receipt insert failed');
    assert.equal(boundaryCalls.authorize, 1, 'pre-dispatch authorization ran before the failed admission write');
    assert.equal(boundaryCalls.release.length, 1, 'reservation released once on the fail-closed path');

    const rows = checkpointRows(db, runId);
    assert.equal(rows.length, 1);
    const cpId = rows[0].run_id;
    assertVerifiedCheckpointRow(rows[0], cpId);
    assert.equal(rows[0].status, 'lost', 'the failed dispatch is explicitly reported lost');
    assert.equal(rows[0].fence_epoch, 1);
    assert.match(JSON.parse(rows[0].result_json).reason, /^worker_outcome:blocked:ERR_SQLITE_ERROR/);
    const receipts = receiptRows(db, cpId);
    assert.deepEqual(receipts.map((row) => row.effect_id), [`goal-dispatch:${runId}:goal_w572_receipt:1`],
      'the Goal receipt committed; the failed admission receipt rolled back');
    assertVerifiedReceiptRow(receipts[0]);
    assert.equal(harness.counters.claims, 1);
    const steps = readSteps(db, runId);
    assert.deepEqual(steps.map((step) => step.label), ['Goal dispatch claimed', 'Watchdog recovery'],
      'the rolled-back "dispatch admitted" step is not present; the durable refusal step is');
    assert.match(steps[1].detail, /dispatch admission refused/);
    assert.match(steps[1].detail, /w572 synthetic receipt write failure/);
    assert.equal(steps.some((step) => /dispatch admitted/.test(step.detail)), false);

    // Remove the injected storage failure; the next attempt must open a fresh
    // generation and complete normally.
    db.exec('DROP TRIGGER w572_block_admission_receipt');
    clock.value = BASE + 3_000;
    db.prepare('UPDATE prompt_runs SET attempts = ?, updated_at = ? WHERE id = ?').run(2, iso(clock.value), runId);
    const retry = await harness.worker(
      { id: runId, attempts: 2, status: 'running' },
      { signal: { aborted: false }, ownerId: 'owner_w572_retry' },
      async () => { innerCalls += 1; return { status: 'completed', output: 'retry ok' }; },
    );
    assert.equal(retry.status, 'completed');
    assert.equal(innerCalls, 1);
    const gens = checkpointRows(db, runId);
    assert.equal(gens.length, 2, 'one lost generation, one new completed generation');
    assertVerifiedCheckpointRow(gens[0], gens[0].run_id);
    assertVerifiedCheckpointRow(gens[1], gens[1].run_id);
    assert.equal(gens[0].status, 'lost');
    assert.equal(gens[1].status, 'completed');
    assert.equal(gens[1].fence_epoch, 1, 'a new generation starts at a fresh epoch');
    assert.equal(gens[1].cursor, 2);
  } finally {
    try { db.close(); } catch { /* ignore */ }
  }
}));

// ---------------------------------------------------------------------------
// W572-C5 — a corrupt stored receipt fails CLOSED (receipt-corrupt) before
// innerWorker; the checkpoint is reported lost and the corrupt receipt bytes
// are left untouched (not silently replaced).
// ---------------------------------------------------------------------------
test('W572 C5: corrupt stored admission receipt fails closed — no innerWorker, reportLost, corrupt receipt bytes untouched', () => withTempDb(async ({ dbPath }) => {
  const clock = { value: BASE };
  const db = openDb(dbPath);
  try {
    const runId = 'pr_w572_corrupt_receipt';
    insertRun(db, runId, { attempts: 1 });
    const runtime = createV7Runtime({ db, now: () => clock.value });
    const seeded = runtime.watchdogRecovery.beginPromptDispatch(
      { id: runId, attempts: 1, mode: 'execute', project_id: 'project_w572' },
      { workerId: 'seed_w572' },
    );
    const effectId = `prompt-dispatch:${runId}:1`;
    db.prepare(`INSERT INTO watchdog_recovery_receipts
      (run_id, effect_id, schema, fence_epoch, worker_id, receipt_json, receipt_digest, created_at)
      VALUES (?,?,?,?,?,?,?,?)`).run(
      seeded.checkpointId, effectId, RECEIPT_SCHEMA, 1, 'seed_w572', '{not-json', 'sha256:not-a-real-digest', BASE,
    );
    const corruptBefore = receiptRows(db, seeded.checkpointId)[0];
    assert.equal(corruptBefore.receipt_json, '{not-json');

    let innerCalls = 0;
    const harness = makeHarness({
      db, clock, runtimeRef: { runtime }, attachments: [{ goal_id: 'goal_w572_corrupt_receipt' }],
      claimDispatch: () => ({ round: 1, maxRounds: 2 }),
    });
    const outcome = await harness.worker(
      { id: runId, attempts: 1, status: 'running' },
      { signal: { aborted: false }, ownerId: 'owner_w572_corrupt_receipt' },
      async () => { innerCalls += 1; return { status: 'completed' }; },
    );
    assert.equal(outcome.status, 'blocked');
    assert.equal(outcome.code, 'watchdog-recovery/receipt-corrupt');
    assert.equal(innerCalls, 0, 'no dispatch after a corrupt receipt');
    const cp = checkpointRow(db, seeded.checkpointId);
    assertVerifiedCheckpointRow(cp, seeded.checkpointId);
    assert.equal(cp.status, 'lost');
    assert.equal(cp.fence_epoch, 2, 'the attempt resumed the pre-existing generation at epoch 2');
    assert.match(JSON.parse(cp.result_json).reason, /^worker_outcome:blocked:watchdog-recovery\/receipt-corrupt/);
    const after = receiptRows(db, seeded.checkpointId).find((row) => row.effect_id === effectId);
    assert.deepEqual(after, corruptBefore, 'the corrupt receipt is not overwritten by the fail-closed path');
    assert.equal(harness.counters.claims, 1, 'the Goal claim receipt (a different effect id) committed before admission');
    const steps = readSteps(db, runId);
    assert.match(steps[steps.length - 1].detail, /dispatch admission refused/);
    assert.match(steps[steps.length - 1].detail, /receipt-corrupt/);
  } finally {
    try { db.close(); } catch { /* ignore */ }
  }
}));

// ---------------------------------------------------------------------------
// W572-C6 — outcome settlement mapping: completed -> completeCheckpoint,
// failed/blocked/cancelled/thrown -> reportLost with the real outcome reason,
// deferred statuses stay open for a later epoch, shutdown-abort maps paused and
// non-shutdown abort maps cancelled.
// ---------------------------------------------------------------------------
test('W572 C6: settlement maps completed to completed, failed/blocked/cancelled/thrown to lost, deferred outcomes stay open, aborted outcomes map to paused/cancelled', () => withTempDb(async ({ dbPath }) => {
  const clock = { value: BASE };
  const db = openDb(dbPath);
  try {
    const runtime = createV7Runtime({ db, now: () => clock.value });
    const runWorker = async (runId, attempts, inner, ctx = {}) => {
      insertRun(db, runId, { attempts });
      const harness = makeHarness({ db, clock, runtimeRef: { runtime } });
      const outcome = await harness.worker(
        { id: runId, attempts, status: 'running' },
        { signal: { aborted: false }, ownerId: `owner_${runId}`, ...ctx },
        inner,
      );
      return { outcome, harness };
    };

    // completed → completed with a bounded result summary + result digest.
    const completedId = 'pr_w572_completed';
    const completed = await runWorker(completedId, 1, async () => ({
      status: 'completed', code: 'C'.repeat(250), error: 'E'.repeat(600), output: 'output is not stored in the summary',
    }));
    assert.equal(completed.outcome.status, 'completed');
    let cp = checkpointRows(db, completedId)[0];
    assertVerifiedCheckpointRow(cp, cp.run_id);
    assert.equal(cp.status, 'completed');
    assert.equal(cp.fence_epoch, 1);
    assert.equal(cp.completed_at, BASE);
    const result = JSON.parse(cp.result_json);
    assert.equal(result.status, 'completed');
    assert.equal(result.code.length, 200, 'completed summary code is bounded to 200 chars');
    assert.equal(result.error.length, 500, 'completed summary error is bounded to 500 chars');
    assert.equal(cp.result_digest, `sha256:${sha256(canonical(result))}`);
    assert.equal(Object.hasOwn(result, 'output'), false);

    // failed / blocked / cancelled → lost with a reason derived from the real
    // outcome, and a result digest over the stored result bytes.
    for (const [index, status] of ['failed', 'blocked', 'cancelled'].entries()) {
      clock.value = BASE + 1_000 * (index + 1);
      const runId = `pr_w572_outcome_${status}`;
      const resultFor = await runWorker(runId, 1, async () => ({ status, code: `synthetic/${status}`, error: 'E'.repeat(700) }));
      assert.equal(resultFor.outcome.status, status);
      const row = checkpointRows(db, runId)[0];
      assertVerifiedCheckpointRow(row, row.run_id);
      assert.equal(row.status, 'lost');
      assert.equal(row.completed_at, clock.value);
      const expected = { reason: `worker_outcome:${status}:synthetic/${status}` };
      assert.deepEqual(JSON.parse(row.result_json), expected);
      assert.equal(row.result_digest, `sha256:${sha256(canonical(expected))}`);
    }

    // A thrown innerWorker is re-thrown unchanged and explicitly reported lost.
    clock.value = BASE + 10_000;
    const thrownId = 'pr_w572_thrown';
    const boom = Object.assign(new Error('synthetic thrown failure'), { code: 'synthetic/throw' });
    insertRun(db, thrownId, { attempts: 1 });
    const throwHarness = makeHarness({ db, clock, runtimeRef: { runtime } });
    await assert.rejects(
      throwHarness.worker(
        { id: thrownId, attempts: 1, status: 'running' },
        { signal: { aborted: false }, ownerId: 'owner_w572_thrown' },
        async () => { throw boom; },
      ),
      (error) => error === boom,
    );
    const thrownRow = checkpointRows(db, thrownId)[0];
    assertVerifiedCheckpointRow(thrownRow, thrownRow.run_id);
    assert.equal(thrownRow.status, 'lost');
    assert.deepEqual(JSON.parse(thrownRow.result_json), { reason: 'worker_outcome:failed:synthetic/throw' });
    assert.equal(throwHarness.counters.claims, 0);

    // Deferred outcomes leave the checkpoint open and resumable at epoch 2.
    for (const status of ['paused', 'queued', 'waiting', 'running']) {
      const runId = `pr_w572_defer_${status}`;
      const { outcome } = await runWorker(runId, 1, async () => ({ status }));
      assert.equal(outcome.status, status);
      let row = checkpointRows(db, runId)[0];
      assertVerifiedCheckpointRow(row, row.run_id);
      assert.equal(row.status, 'open', `${status} must leave the checkpoint open`);
      assert.equal(row.result_json, null);
      assert.equal(row.completed_at, null);
      assert.equal(row.fence_epoch, 1);
      const resumed = runtime.watchdogRecovery.beginPromptDispatch(
        { id: runId, attempts: 2, mode: 'execute', project_id: 'project_w572' },
        { workerId: `resume_${status}` },
      );
      assert.equal(resumed.resumed, true);
      assert.equal(resumed.fence.epoch, 2);
      assert.equal(resumed.cursor, 2);
      const closed = runtime.watchdogRecovery.settlePromptDispatch(runId, resumed.fence, { status: 'completed' });
      assert.equal(closed.closed, 'completed');
      row = checkpointRows(db, runId)[0];
      assert.equal(row.status, 'completed');
      assert.equal(row.fence_epoch, 2);
    }

    // ctx.signal.aborted maps the settle status: shutdown -> paused (deferred,
    // still open), any other abort reason -> cancelled (reportLost).
    const shutdownId = 'pr_w572_abort_shutdown';
    const shutdownRun = await runWorker(
      shutdownId, 1, async () => ({ status: 'completed', output: 'raw outcome preserved' }),
      { signal: { aborted: true, reason: 'shutdown' } },
    );
    assert.equal(shutdownRun.outcome.status, 'completed', 'the scheduler still gets the raw outcome');
    let shutdownRow = checkpointRows(db, shutdownId)[0];
    assert.equal(shutdownRow.status, 'open', 'shutdown-aborted work stays resumable');
    assert.equal(shutdownRow.fence_epoch, 1);
    const cancelId = 'pr_w572_abort_cancel';
    const cancelRun = await runWorker(
      cancelId, 1, async () => ({ status: 'completed' }),
      { signal: { aborted: true, reason: 'user-stop' } },
    );
    assert.equal(cancelRun.outcome.status, 'completed');
    const cancelRow = checkpointRows(db, cancelId)[0];
    assert.equal(cancelRow.status, 'lost');
    assert.deepEqual(JSON.parse(cancelRow.result_json), { reason: 'worker_outcome:cancelled' });
  } finally {
    try { db.close(); } catch { /* ignore */ }
  }
}));

// ---------------------------------------------------------------------------
// W572-C7 — abandon settlement: a terminal admission block after an earlier
// open checkpoint reports that checkpoint lost (reason from the blocked gate);
// it is a no-op when no checkpoint is open and never alters a completed one.
// ---------------------------------------------------------------------------
test('W572 C7: ownership-guarded abandon reports its own open checkpoint lost on a terminal admission block; no-op without an open checkpoint or after completion', () => withTempDb(async ({ dbPath }) => {
  const clock = { value: BASE };
  const db = openDb(dbPath);
  try {
    const runtime = createV7Runtime({ db, now: () => clock.value });
    let innerCalls = 0;
    const lifecycle = {
      admitPromptClaim: () => ({ linked: true, allowed: false, code: 'lifecycle/lease-stale', reason: 'lease mismatch' }),
    };

    // (a) own open checkpoint (same attempt + owner) -> terminal admission
    // block -> lost. W572-O1 made this guard mandatory: another owner's
    // checkpoint is never closed by a blocked attempt.
    const abandonId = 'pr_w572_abandon';
    insertRun(db, abandonId, { attempts: 2 });
    const opened = runtime.watchdogRecovery.beginPromptDispatch(
      { id: abandonId, attempts: 2, mode: 'execute', project_id: 'project_w572' },
      { workerId: 'blocked_w572#2' },
    );
    assert.equal(opened.fence.epoch, 1);
    const harness = makeHarness({
      db, clock, runtimeRef: { runtime }, lifecycle, attachments: [{ goal_id: 'goal_w572_abandon' }],
    });
    const blocked = await harness.worker(
      { id: abandonId, attempts: 2, status: 'running' },
      { signal: { aborted: false }, ownerId: 'blocked_w572' },
      async () => { innerCalls += 1; return { status: 'completed' }; },
    );
    assert.equal(blocked.status, 'blocked');
    assert.equal(blocked.code, 'lifecycle/lease-stale');
    assert.equal(innerCalls, 0);
    assert.equal(harness.counters.claims, 0, 'Goal round is never claimed behind a refused admission');
    const rows = checkpointRows(db, abandonId);
    assert.equal(rows.length, 1, 'abandon closes the existing generation, it does not open another');
    const abandoned = rows[0];
    assertVerifiedCheckpointRow(abandoned, abandoned.run_id);
    assert.equal(abandoned.status, 'lost');
    assert.equal(abandoned.fence_epoch, 1);
    assert.deepEqual(JSON.parse(abandoned.result_json), { reason: 'lifecycle admission blocked: lifecycle/lease-stale' });
    assert.equal(abandoned.completed_at, BASE);
    assert.equal(readSteps(db, abandonId).some((step) => step.label === 'Lifecycle admission'), true);

    // (b) no checkpoint at all -> abandon is a no-op (no checkpoint invented).
    const noOpenId = 'pr_w572_abandon_none';
    insertRun(db, noOpenId, { attempts: 1 });
    const harnessNone = makeHarness({ db, clock, runtimeRef: { runtime }, lifecycle });
    const blockedNone = await harnessNone.worker(
      { id: noOpenId, attempts: 1, status: 'running' },
      { signal: { aborted: false }, ownerId: 'blocked_none_w572' },
      async () => { innerCalls += 1; return { status: 'completed' }; },
    );
    assert.equal(blockedNone.status, 'blocked');
    assert.equal(innerCalls, 0);
    assert.equal(checkpointRows(db, noOpenId).length, 0);
    assert.equal(runtime.watchdogRecovery.promptRecoveryStatus(noOpenId).found, false);
    assert.equal(runtime.watchdogRecovery.abandonPromptRecovery(noOpenId, { reason: 'noop' }), null);

    // (c) a completed checkpoint is untouched by a later admission block.
    const completedId = 'pr_w572_abandon_completed';
    insertRun(db, completedId, { attempts: 1 });
    const completedRun = await makeHarness({ db, clock, runtimeRef: { runtime } }).worker(
      { id: completedId, attempts: 1, status: 'running' },
      { signal: { aborted: false }, ownerId: 'completed_w572' },
      async () => ({ status: 'completed', output: 'done' }),
    );
    assert.equal(completedRun.status, 'completed');
    const completedBefore = checkpointRow(db, checkpointRows(db, completedId)[0].run_id);
    assert.equal(completedBefore.status, 'completed');
    db.prepare('UPDATE prompt_runs SET attempts = ? WHERE id = ?').run(2, completedId);
    const blockedAfterComplete = await makeHarness({ db, clock, runtimeRef: { runtime }, lifecycle }).worker(
      { id: completedId, attempts: 2, status: 'running' },
      { signal: { aborted: false }, ownerId: 'blocked_after_w572' },
      async () => { innerCalls += 1; return { status: 'completed' }; },
    );
    assert.equal(blockedAfterComplete.status, 'blocked');
    assert.equal(innerCalls, 0);
    const completedAfter = checkpointRow(db, completedBefore.run_id);
    assert.deepEqual(completedAfter, completedBefore, 'abandon never overwrites a terminal checkpoint');
    assert.equal(completedAfter.status, 'completed');
    assert.equal(checkpointRows(db, completedId).length, 1, 'no new generation from a refused admission');
  } finally {
    try { db.close(); } catch { /* ignore */ }
  }
}));

// ---------------------------------------------------------------------------
// W572-C8 — retry after a lost generation: the next owner gets a NEW
// generation key at fresh epoch 1 / advanced cursor, completes it, and the old
// generation's fence is rejected (checkpoint-closed) — never able to apply,
// re-open, advance or overwrite.
// ---------------------------------------------------------------------------
test('W572 C8: retry after a lost generation opens g2 at fresh epoch 1 and completes; old g1 fence is rejected and its receipts stay isolated', () => withTempDb(async ({ dbPath }) => {
  const clock = { value: BASE };
  const db = openDb(dbPath);
  try {
    const runId = 'pr_w572_lost_retry';
    insertRun(db, runId, { attempts: 1 });
    const runtime = createV7Runtime({ db, now: () => clock.value });
    const fences = captureFences(runtime);
    const harness = makeHarness({
      db, clock, runtimeRef: { runtime }, attachments: [{ goal_id: 'goal_w572_lost' }],
    });
    // Attempt 1 fails terminally -> generation g1 is lost.
    const failed = await harness.worker(
      { id: runId, attempts: 1, status: 'running' },
      { signal: { aborted: false }, ownerId: 'owner_w572_lost_1' },
      async () => ({ status: 'failed', code: 'synthetic/lost', error: 'lost generation' }),
    );
    assert.equal(failed.status, 'failed');
    assert.equal(harness.counters.claims, 1);
    let rows = checkpointRows(db, runId);
    assert.equal(rows.length, 1);
    const g1 = rows[0];
    assert.equal(g1.run_id, `prompt:${runId}:g1`);
    assertVerifiedCheckpointRow(g1, g1.run_id);
    assert.equal(g1.status, 'lost');
    assert.equal(g1.fence_epoch, 1);
    assert.equal(g1.cursor, 1);
    assert.equal(fences[0].runId, g1.run_id);
    const g1ReceiptBytes = receiptRows(db, g1.run_id).map((row) => ({ effectId: row.effect_id, bytes: row.receipt_json }));
    assert.equal(g1ReceiptBytes.length, 2);
    for (const row of receiptRows(db, g1.run_id)) assertVerifiedReceiptRow(row);

    // Owner retry: same prompt run id, attempts 2 -> a NEW generation.
    clock.value = BASE + 2_000;
    db.prepare('UPDATE prompt_runs SET attempts = ?, updated_at = ? WHERE id = ?').run(2, iso(clock.value), runId);
    const completed = await harness.worker(
      { id: runId, attempts: 2, status: 'running' },
      { signal: { aborted: false }, ownerId: 'owner_w572_lost_2' },
      async () => ({ status: 'completed', output: 'retry after lost succeeded' }),
    );
    assert.equal(completed.status, 'completed');
    assert.equal(harness.counters.claims, 2);
    rows = checkpointRows(db, runId);
    assert.equal(rows.length, 2, 'one lost generation plus one new completed generation');
    assert.equal(rows[0].run_id, `prompt:${runId}:g1`);
    assert.equal(rows[1].run_id, `prompt:${runId}:g2`);
    assertVerifiedCheckpointRow(rows[0], rows[0].run_id);
    assertVerifiedCheckpointRow(rows[1], rows[1].run_id);
    assert.equal(rows[0].status, 'lost');
    assert.equal(rows[1].status, 'completed');
    assert.equal(rows[1].fence_epoch, 1, 'a new generation starts at a fresh epoch');
    assert.equal(rows[1].cursor, 2, 'the cursor still reflects the scheduler attempt');
    assert.equal(rows[1].completed_at, BASE + 2_000);
    assert.equal(fences[1].runId, rows[1].run_id);

    // Receipts are isolated per generation; the g2 receipts have their own
    // effect ids for attempt 2 and g1's stored receipt bytes did not change.
    assert.deepEqual(
      receiptRows(db, g1.run_id).map((row) => ({ effectId: row.effect_id, bytes: row.receipt_json })),
      g1ReceiptBytes,
    );
    const g2EffectIds = receiptRows(db, rows[1].run_id).map((row) => row.effect_id).sort();
    assert.deepEqual(g2EffectIds, [
      `goal-dispatch:${runId}:goal_w572_lost:2`,
      `prompt-dispatch:${runId}:2`,
    ]);
    for (const row of receiptRows(db, rows[1].run_id)) assertVerifiedReceiptRow(row);

    // The lost generation's fence can never apply, advance or overwrite.
    let staleApplies = 0;
    assert.throws(
      () => runtime.watchdogRecovery.commitPromptEffect(runId, fences[0], {
        effectId: 'w572-g1-stale-effect',
        apply: () => { staleApplies += 1; },
      }),
      (error) => error?.code === 'watchdog-recovery/checkpoint-closed',
    );
    assert.equal(staleApplies, 0);
    assert.throws(
      () => runtime.watchdogRecovery.settlePromptDispatch(runId, fences[0], { status: 'completed' }),
      (error) => error?.code === 'watchdog-recovery/checkpoint-closed',
    );
    assert.throws(
      () => runtime.watchdogRecovery.settlePromptDispatch(runId, fences[0], { status: 'lost' }),
      (error) => error?.code === 'watchdog-recovery/checkpoint-closed',
    );
    const rowsAfter = checkpointRows(db, runId);
    assert.deepEqual(rowsAfter, rows, 'stale generation fence changed no checkpoint row');
    assert.equal(receiptRows(db, rows[1].run_id).length, 2);
  } finally {
    try { db.close(); } catch { /* ignore */ }
  }
}));

// ---------------------------------------------------------------------------
// W572-C9 — a late old worker (two live SQLite connections, two runtimes):
// the newer owner resumes at epoch 2 and completes; when the old worker's
// innerWorker finally returns, its epoch-1 settle is refused, the newer
// completed checkpoint is byte-identical, and the refusal is durably visible.
// ---------------------------------------------------------------------------
test('W572 C9: late old worker cannot overwrite or advance a newer completed epoch-2 checkpoint; refusal is logged and outcome is preserved', () => withTempDb(async ({ dbPath }) => {
  const clock = { value: BASE };
  const runId = 'pr_w572_late_old_worker';
  const dbA = openDb(dbPath);
  let dbB = null;
  try {
    insertRun(dbA, runId, { attempts: 1 });
    const runtimeA = createV7Runtime({ db: dbA, now: () => clock.value });
    const fencesA = captureFences(runtimeA);
    let enteredA;
    const enteredPromise = new Promise((resolve) => { enteredA = resolve; });
    let releaseA;
    const gateA = new Promise((resolve) => { releaseA = resolve; });
    const harnessA = makeHarness({
      db: dbA, clock, runtimeRef: { runtime: runtimeA }, attachments: [{ goal_id: 'goal_w572_late' }],
    });
    const workerAPromise = harnessA.worker(
      { id: runId, attempts: 1, status: 'running' },
      { signal: { aborted: false }, ownerId: 'owner_w572_late_a' },
      async () => {
        enteredA();
        await gateA;
        return { status: 'completed', output: 'late old worker outcome' };
      },
    );
    await enteredPromise;
    const fenceA = fencesA[0];
    assert.ok(fenceA, 'attempt-1 fence captured');
    assert.equal(checkpointRow(dbA, fenceA.runId).fence_epoch, 1);

    // New owner on a second connection resumes the open checkpoint and
    // completes it while the old innerWorker is still running.
    dbB = openDb(dbPath);
    clock.value = BASE + 4_000;
    dbB.prepare('UPDATE prompt_runs SET attempts = ?, updated_at = ? WHERE id = ?').run(2, iso(clock.value), runId);
    const runtimeB = createV7Runtime({ db: dbB, now: () => clock.value });
    const harnessB = makeHarness({
      db: dbB, clock, runtimeRef: { runtime: runtimeB }, attachments: [{ goal_id: 'goal_w572_late' }],
    });
    const outcomeB = await harnessB.worker(
      { id: runId, attempts: 2, status: 'running' },
      { signal: { aborted: false }, ownerId: 'owner_w572_late_b' },
      async () => ({ status: 'completed', output: 'new owner outcome' }),
    );
    assert.equal(outcomeB.status, 'completed');
    const completedByB = checkpointRow(dbB, fenceA.runId);
    assertVerifiedCheckpointRow(completedByB, completedByB.run_id);
    assert.equal(completedByB.status, 'completed');
    assert.equal(completedByB.fence_epoch, 2);
    assert.equal(completedByB.cursor, 2);
    assert.equal(JSON.parse(completedByB.result_json).status, 'completed');
    const receiptBytesBefore = receiptRows(dbB, completedByB.run_id).map((row) => row.receipt_json);
    const receiptCountBefore = receiptBytesBefore.length;
    assert.equal(receiptCountBefore, 4);

    // The old worker's async innerWorker returns now. Its raw outcome is still
    // returned unchanged, but its stale fence cannot close/overwrite anything.
    releaseA();
    const lateOutcome = await workerAPromise;
    assert.deepEqual(lateOutcome, { status: 'completed', output: 'late old worker outcome' });
    const after = checkpointRow(dbB, fenceA.runId);
    assert.deepEqual(after, completedByB, 'newer completed checkpoint is byte-identical after the late worker returns');
    assert.equal(after.status, 'completed');
    assert.equal(after.fence_epoch, 2, 'a stale worker cannot advance the fence epoch');
    assert.equal(checkpointRows(dbB, runId).length, 1, 'a stale worker cannot create another generation');
    assert.deepEqual(receiptRows(dbB, completedByB.run_id).map((row) => row.receipt_json), receiptBytesBefore);
    const steps = readSteps(dbB, runId);
    assert.ok(steps.some((step) => step.label === 'Watchdog recovery'
      && step.detail.includes('terminal outcome not recorded')
      && step.detail.includes('stale-fence')), 'stale winner rejection is durably visible');

    // And the stale fence cannot apply a new effect after completion either.
    let staleApplies = 0;
    assert.throws(
      () => runtimeA.watchdogRecovery.commitPromptEffect(runId, fenceA, {
        effectId: 'w572-late-effect',
        apply: () => { staleApplies += 1; },
      }),
      (error) => error?.code === 'watchdog-recovery/stale-fence',
    );
    assert.equal(staleApplies, 0);
    assert.deepEqual(checkpointRow(dbB, fenceA.runId), completedByB);
  } finally {
    try { dbB?.close(); } catch { /* ignore */ }
    try { dbA.close(); } catch { /* ignore */ }
  }
}));

// ---------------------------------------------------------------------------
// W572-C10 — receipt boundary / at-least-once caveat: the async innerWorker
// runs after the admission receipt committed and OUTSIDE any SQLite
// transaction, and there is no innerWorker receipt. After a simulated process
// loss inside innerWorker, a resumed epoch-2 worker runs the side effect again
// (at-least-once), which is the documented limit rather than a hidden failure.
// ---------------------------------------------------------------------------
test('W572 C10: innerWorker runs outside the receipt transaction and is not receipt-protected — a resumed worker re-invokes it (at-least-once limit)', () => withTempDb(async ({ dbPath }) => {
  const clock = { value: BASE };
  const runId = 'pr_w572_at_least_once';
  let db = openDb(dbPath);
  let pendingA;
  try {
    insertRun(db, runId, { attempts: 1 });
    const runtimeA = createV7Runtime({ db, now: () => clock.value });
    const fencesA = captureFences(runtimeA);
    const sideEffects = [];
    let enteredA;
    const enteredPromise = new Promise((resolve) => { enteredA = resolve; });
    let releaseA;
    const gateA = new Promise((resolve) => { releaseA = resolve; });
    const harnessA = makeHarness({
      db, clock, runtimeRef: { runtime: runtimeA }, attachments: [{ goal_id: 'goal_w572_alo' }],
    });
    pendingA = harnessA.worker(
      { id: runId, attempts: 1, status: 'running' },
      { signal: { aborted: false }, ownerId: 'owner_w572_alo_a' },
      async () => {
        assert.equal(db.isTransaction, false, 'innerWorker runs after the receipt transaction committed');
        sideEffects.push('external-effect-attempt-1');
        enteredA();
        await gateA; // simulated process loss after the external side effect
        return { status: 'completed' };
      },
    );
    await enteredPromise;
    assert.ok(fencesA[0]);
    assert.deepEqual(sideEffects, ['external-effect-attempt-1']);
    const open = checkpointRow(db, fencesA[0].runId);
    assert.equal(open.status, 'open');
    assert.equal(open.fence_epoch, 1);
    const recIds = receiptRows(db, fencesA[0].runId).map((row) => row.effect_id).sort();
    assert.deepEqual(recIds, [
      `goal-dispatch:${runId}:goal_w572_alo:1`,
      `prompt-dispatch:${runId}:1`,
    ], 'the only receipts are the synchronous Goal claim and admission step; innerWorker has none');

    db.close();
    clock.value = BASE + 1_000;
    db = openDb(dbPath);
    db.prepare('UPDATE prompt_runs SET attempts = ?, updated_at = ? WHERE id = ?').run(2, iso(clock.value), runId);
    const runtimeB = createV7Runtime({ db, now: () => clock.value });
    const harnessB = makeHarness({
      db, clock, runtimeRef: { runtime: runtimeB }, attachments: [{ goal_id: 'goal_w572_alo' }],
    });
    let sawOpenEpoch2 = false;
    const outcomeB = await harnessB.worker(
      { id: runId, attempts: 2, status: 'running' },
      { signal: { aborted: false }, ownerId: 'owner_w572_alo_b' },
      async () => {
        assert.equal(db.isTransaction, false, 'retry innerWorker also runs outside any transaction');
        sideEffects.push('external-effect-attempt-2');
        const during = checkpointRow(db, fencesA[0].runId);
        sawOpenEpoch2 = during.status === 'open' && during.fence_epoch === 2;
        return { status: 'completed', output: 'retry completed' };
      },
    );
    assert.equal(outcomeB.status, 'completed');
    assert.equal(sawOpenEpoch2, true);
    assert.deepEqual(sideEffects, ['external-effect-attempt-1', 'external-effect-attempt-2'],
      'the same external innerWorker effect ran twice across the crash/retry — at-least-once');
    const finalRow = checkpointRow(db, fencesA[0].runId);
    assert.equal(finalRow.status, 'completed');
    assert.equal(finalRow.fence_epoch, 2);
    assert.equal(harnessA.counters.claims, 1);
    assert.equal(harnessB.counters.claims, 1);
    assert.equal(receiptRows(db, fencesA[0].runId).some((row) => /inner|external/.test(row.effect_id)), false);
    void pendingA;
    void releaseA;
  } finally {
    try { db.close(); } catch { /* ignore */ }
  }
}));

// ---------------------------------------------------------------------------
// W572-C11 — negative controls / pre-fix sensitivity:
//   (a) an UNWIRED runtime double (the pre-SW-568 production shape: no
//       watchdogRecovery property) lets the same real worker run with NO
//       checkpoint, NO recovery tables and NO recovery steps before
//       innerWorker — so C1's positive invariant is not vacuous;
//   (b) the actual pre-merge source blobs (58f1f4f1) contain no wiring
//       symbols, while current source does, and the current call order is
//       begin -> Goal loop -> admission receipt -> await innerWorker;
//   (c) the GoalService transaction-join path the wiring relies on exists.
// ---------------------------------------------------------------------------
test('W572 C11: negative controls — unwired runtime has no checkpoint/table/step before innerWorker; pre-fix source lacks wiring; current source order and GoalService join exist', (t) => withTempDb(async ({ dbPath }) => {
  const clock = { value: BASE };
  const db = openDb(dbPath);
  try {
    const runId = 'pr_w572_unwired_control';
    insertRun(db, runId, { attempts: 1 });
    let observeCalls = 0;
    let outcomeCalls = 0;
    const legacyRuntime = {
      // The pre-SW-568 runtime shape: no watchdogRecovery adapter at all.
      observePromptRun: () => { observeCalls += 1; },
      observePromptOutcome: () => { outcomeCalls += 1; },
      watchdogAdmissionDecision: () => null,
    };
    let innerCalls = 0;
    let tablesInside = -1;
    let recoveryStepsInside = -1;
    const harness = makeHarness({
      db, clock, runtimeRef: { runtime: legacyRuntime }, attachments: [{ goal_id: 'goal_w572_control' }],
    });
    const outcome = await harness.worker(
      { id: runId, attempts: 1, status: 'running' },
      { signal: { aborted: false }, ownerId: 'owner_w572_control' },
      async () => {
        innerCalls += 1;
        tablesInside = db.prepare(`SELECT COUNT(*) AS n FROM sqlite_master
          WHERE type = 'table' AND name LIKE 'watchdog_recovery_%'`).get().n;
        recoveryStepsInside = readSteps(db, runId).filter((step) => step.label === 'Watchdog recovery').length;
        return { status: 'completed', output: 'unwired control ran' };
      },
    );
    assert.equal(outcome.status, 'completed');
    assert.equal(innerCalls, 1);
    assert.equal(harness.counters.claims, 1);
    assert.equal(observeCalls, 1);
    assert.equal(outcomeCalls, 1);
    assert.equal(tablesInside, 0, 'without the wiring no watchdog_recovery_* table exists before innerWorker');
    assert.equal(recoveryStepsInside, 0, 'without the wiring no recovery admission step exists');
    assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM sqlite_master
      WHERE type = 'table' AND name LIKE 'watchdog_recovery_%'`).get().n, 0,
    'an unwired runtime never creates the lazy recovery tables');

    // Pre-fix source blob (the first parent of the SW-568 merge) has no wiring.
    const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
    let preGoal = null;
    let preRuntime = null;
    try {
      preGoal = execFileSync('git', ['show', `${W572_PREFIX}:apps/local-runtime/src/goalPromptWorker.js`],
        { cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      preRuntime = execFileSync('git', ['show', `${W572_PREFIX}:apps/local-runtime/src/v7Runtime.js`],
        { cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
      t.diagnostic('git history unavailable; pre-fix blob comparisons skipped');
    }
    if (preGoal !== null) {
      assert.equal(preGoal.includes('watchdogRecovery'), false, 'pre-fix goalPromptWorker has no recovery wiring');
      assert.equal(preGoal.includes('beginPromptDispatch'), false, 'pre-fix goalPromptWorker never opens a checkpoint');
      assert.equal(preGoal.includes('innerWorker'), true, 'pre-fix worker still had innerWorker');
      assert.equal(preGoal.includes('goals.claimDispatch'), true, 'pre-fix worker still claimed Goal rounds directly');
    }
    if (preRuntime !== null) {
      assert.equal(preRuntime.includes('watchdogRecovery'), false, 'pre-fix v7Runtime has no watchdogRecovery property');
      assert.equal(preRuntime.includes('createWatchdogRecoveryRuntime'), false);
    }

    // Current source order: checkpoint -> Goal claim loop -> admission receipt
    // -> await innerWorker -> settle.
    const goalWorker = readFileSync(new URL('../src/goalPromptWorker.js', import.meta.url), 'utf8');
    const v7Runtime = readFileSync(new URL('../src/v7Runtime.js', import.meta.url), 'utf8');
    const app = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
    const goals = readFileSync(new URL('../../../packages/shall-product/src/goals.js', import.meta.url), 'utf8');
    const beginAt = goalWorker.indexOf('v7RecoveryApi.beginPromptDispatch(restored,');
    const goalLoopAt = goalWorker.indexOf('for (const attachment of goalAttachmentRowsForPrompt(restored))');
    const admissionAt = goalWorker.indexOf('effectId: `prompt-dispatch:${restored.id}:${Number(restored.attempts ?? 0) || 0}`');
    const innerAt = goalWorker.indexOf('outcome = await innerWorker({ ...restored }, ctx)');
    const settleAt = goalWorker.indexOf('settleWatchdogRecovery(outcome);');
    assert.ok(beginAt > 0 && goalLoopAt > beginAt, 'beginPromptDispatch precedes the Goal claim loop in source');
    assert.ok(admissionAt > goalLoopAt && innerAt > admissionAt, 'admission receipt precedes await innerWorker');
    assert.ok(settleAt > innerAt, 'settlement happens after innerWorker');
    assert.ok(goalWorker.includes('try { return goals.claimDispatch(claimInput); }'),
      'the Goal claim is the fenced receipt apply callback');
    assert.ok(goalWorker.includes('goalDispatchBlockedError(result)'),
      'a GoalService dispatch block is rethrown from its committed receipt sentinel (SW-608 W572-O2)');
    assert.ok(v7Runtime.includes('createWatchdogRecoveryRuntime(db, { now: clock })'),
      'v7Runtime builds the adapter over its own db + injected clock');
    assert.ok(/return \{[\s\S]*\bwatchdogRecovery,/.test(v7Runtime), 'v7Runtime exposes watchdogRecovery');
    assert.ok(app.includes('createGoalPromptWorker({') && app.includes('runtime: () => v7Runtime,'),
      'app.js composes the real worker with a live runtime getter');
    assert.ok(goals.includes('if (this.db.isTransaction === true) return work();'),
      'GoalService joins an already-open receipt transaction instead of nesting BEGIN');
  } finally {
    try { db.close(); } catch { /* ignore */ }
  }
}));

// ---------------------------------------------------------------------------
// W572-O1 regression (fixed by SW-608): abandonPromptRecovery() now requires
// an ownership + fence guard (expectedAttempt / expectedWorkerId /
// expectedCheckpointId / expectedEpoch) and refuses to close a checkpoint
// owned by another attempt. A later admission-blocked attempt can no longer
// close a still-live attempt's open checkpoint (state.attempt 2, owner
// owner_live_b#2); the live worker's real completion is recorded.
// ---------------------------------------------------------------------------
test('W572 O1 regression: guarded abandon cannot close a still-live attempt checkpoint when a later attempt is admission-blocked; the live attempt completes', () => withTempDb(async ({ dbPath }) => {
  const clock = { value: BASE };
  const db = openDb(dbPath);
  try {
    const runId = 'pr_w572_abandon_live';
    insertRun(db, runId, { attempts: 2 });
    const runtime = createV7Runtime({ db, now: () => clock.value });
    const fences = captureFences(runtime);
    let enteredB;
    const enteredPromise = new Promise((resolve) => { enteredB = resolve; });
    let releaseB;
    const gateB = new Promise((resolve) => { releaseB = resolve; });
    const harnessB = makeHarness({
      db, clock, runtimeRef: { runtime }, attachments: [{ goal_id: 'goal_w572_live' }],
    });
    const pendingB = harnessB.worker(
      { id: runId, attempts: 2, status: 'running' },
      { signal: { aborted: false }, ownerId: 'owner_live_b' },
      async () => { enteredB(); await gateB; return { status: 'completed', output: 'live attempt completed' }; },
    );
    await enteredPromise;
    const live = checkpointRow(db, fences[0].runId);
    assert.equal(live.status, 'open');
    assert.equal(live.fence_epoch, 1);
    assert.equal(live.owner_worker, 'owner_live_b#2');
    assert.equal(JSON.parse(live.state_json).attempt, 2);
    assert.equal(harnessB.counters.claims, 1);

    // A LATER attempt (attempts 3) is refused at lifecycle admission BEFORE it
    // acquires a fence of its own. Its abandon call nevertheless closes the
    // still-open checkpoint owned by the live attempt 2 worker.
    db.prepare('UPDATE prompt_runs SET attempts = ? WHERE id = ?').run(3, runId);
    const lifecycle = {
      admitPromptClaim: () => ({ linked: true, allowed: false, code: 'lifecycle/lease-stale', reason: 'lease mismatch' }),
    };
    let innerCalls = 0;
    const blocked = await makeHarness({
      db, clock, runtimeRef: { runtime }, lifecycle, attachments: [{ goal_id: 'goal_w572_live' }],
    }).worker(
      { id: runId, attempts: 3, status: 'running' },
      { signal: { aborted: false }, ownerId: 'owner_blocked_c' },
      async () => { innerCalls += 1; return { status: 'completed' }; },
    );
    assert.equal(blocked.status, 'blocked');
    assert.equal(innerCalls, 0);
    const afterAbandon = checkpointRow(db, fences[0].runId);
    assert.equal(afterAbandon.fence_epoch, 1, 'the refused abandon does not advance the fencing epoch');
    assert.equal(afterAbandon.owner_worker, 'owner_live_b#2', 'the live owner is still recorded');
    assert.equal(afterAbandon.status, 'open', 'FIXED: the blocked non-owner did not close the live checkpoint');
    assert.equal(afterAbandon.result_json, null, 'no loss result was written by the mismatched abandon');
    assert.equal(afterAbandon.completed_at, null);
    assert.equal(JSON.parse(afterAbandon.state_json).attempt, 2);
    assert.equal(checkpointRows(db, runId).length, 1, 'no new generation is opened by a refused admission');

    // The live worker's genuine success is still recorded on its own fence.
    releaseB();
    const lateOutcome = await pendingB;
    assert.equal(lateOutcome.status, 'completed');
    const finalRow = checkpointRow(db, fences[0].runId);
    assert.equal(finalRow.status, 'completed', 'FIXED: the live worker completion was accepted');
    assert.equal(finalRow.fence_epoch, 1);
    assert.equal(finalRow.owner_worker, 'owner_live_b#2');
    assert.ok(finalRow.completed_at !== null);
    const steps = readSteps(db, runId);
    assert.equal(steps.some((step) => step.detail.includes('terminal outcome not recorded')), false,
      'no checkpoint-closed refusal is logged for the live worker');
    assert.equal(harnessB.counters.claims, 1);
  } finally {
    try { db.close(); } catch { /* ignore */ }
  }
}));

// Real GoalService fixture: temp SQLite through the real migrations up to
// 0061, the same legacy seed shape as packages/shall-product/test/goals.test.js
// (only the tables these two real-GoalService checks need), then migrate().
const GOAL_FIXED_NOW = '2026-12-23T12:00:00.000Z';

function openRealGoalFixture(dir, filename) {
  const db = openStore(join(dir, filename));
  const migrationsDir = fileURLToPath(new URL('../../../packages/shall-store/migrations/', import.meta.url));
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version TEXT PRIMARY KEY,
    applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );`);
  const files = readdirSync(migrationsDir).filter((file) => file.endsWith('.sql')).sort();
  for (const file of files) {
    const version = file.replace(/\.sql$/, '');
    if (version > '0061_v6_godot_web_build_target') break;
    db.exec('BEGIN');
    try {
      db.exec(readFileSync(join(migrationsDir, file), 'utf8'));
      db.prepare('INSERT INTO schema_migrations (version) VALUES (?)').run(version);
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  db.exec(`
    INSERT INTO tenants (id, slug, name) VALUES ('t1','personal','Personal');
    INSERT INTO users (id, tenant_id, email, display_name, role, status)
      VALUES ('u_owner','t1','owner@goals.invalid','Owner','org_owner','active');
    INSERT INTO organizations (id, tenant_id, name) VALUES ('o1','t1','Org One');
    INSERT INTO org_members (org_id, user_id, org_role) VALUES ('o1','u_owner','org_owner');
    INSERT INTO workspaces (id, org_id, name) VALUES ('w1','o1','Main');
    INSERT INTO projects (id, workspace_id, name, kind) VALUES ('p1','w1','Goal Project','greenfield');
    INSERT INTO prompt_runs (id, project_id, prompt_text) VALUES ('pr1','p1','Work on the goal');
    INSERT INTO objectives (id, project_id, title, status) VALUES ('obj1','p1','Mission linked to goal','draft');
  `);
  migrate(db);
  const goals = new GoalService(db, { now: () => GOAL_FIXED_NOW });
  return { db, goals };
}

function createValidationGoal(goals, { title, objective }) {
  const goal = goals.create({
    actorId: 'u_owner', workspaceId: 'w1', projectId: 'p1', missionId: 'obj1',
    title, objective,
    acceptanceCriteria: [{ id: 'crit_a', text: 'x', weight: 1 }], scope: [], exclusions: [], priority: 'high',
    budget: { limitUsd: 10 }, modelPolicy: { allowed: ['local-a'], requireLocal: true, maxCostUsdPerRun: 0.25 },
    approvalPolicy: { mode: 'auto', approvers: [], requiredFor: [] }, checkpoints: [],
    requiredCredentials: [], maxRounds: 5,
  });
  goals.activate({ goalId: goal.id, actorId: 'u_owner' });
  return goal.id;
}

// ---------------------------------------------------------------------------
// W572-C12 — with the REAL GoalService, the Goal round claim and its receipt
// are one SQLite transaction: a forced receipt insert failure rolls back the
// round increment and the dispatch_claimed event; after removing the failure
// the same fenced effect claims once, and its replay consumes NO second Goal
// round (byte-identical stored receipt).
// ---------------------------------------------------------------------------
test('W572 C12: real GoalService claim is atomic with its fenced receipt — receipt insert failure rolls back rounds/events; replay consumes no second Goal round', () => withTempDb(async ({ dir }) => {
  const { db, goals } = openRealGoalFixture(dir, 'w572-goals-atomic.db');
  try {
    const goalId = createValidationGoal(goals, {
      title: 'W572 atomic Goal claim', objective: 'Prove Goal round claim + receipt share one transaction',
    });
    const roundsUsed = () => goals.get({ goalId, actorId: 'u_owner' }).roundGuard.roundsUsed;
    const eventsOfType = (type) => goals.history({ goalId, actorId: 'u_owner' }).events
      .filter((event) => event.type === type).length;
    assert.equal(roundsUsed(), 0);
    const runtime = createV7Runtime({ db, now: () => BASE });
    const begun = runtime.watchdogRecovery.beginPromptDispatch(
      { id: 'pr1', attempts: 1, mode: 'execute', project_id: 'p1' }, { workerId: 'owner_w572_atomic#1' },
    );
    const claimInput = { goalId, actorId: 'u_owner', kind: 'dispatch', promptRunId: 'pr1' };
    const effectId = `goal-dispatch:pr1:${goalId}:1`;

    db.exec(`CREATE TRIGGER w572_block_goal_receipt
      BEFORE INSERT ON watchdog_recovery_receipts
      WHEN NEW.effect_id LIKE 'goal-dispatch:%'
      BEGIN SELECT RAISE(ABORT, 'w572 synthetic goal receipt failure'); END;`);
    assert.throws(
      () => runtime.watchdogRecovery.commitPromptEffect('pr1', begun.fence, {
        effectId, apply: () => goals.claimDispatch(claimInput),
      }),
      (error) => error?.code === 'ERR_SQLITE_ERROR',
    );
    assert.equal(roundsUsed(), 0, 'the Goal round increment rolled back with the failed receipt insert');
    assert.equal(eventsOfType('dispatch_claimed'), 0, 'the dispatch_claimed audit event rolled back too');
    assert.equal(receiptRows(db, begun.checkpointId).length, 0);
    assert.equal(checkpointRow(db, begun.checkpointId).status, 'open');

    // Remove the failure: the same fenced effect claims round 1 exactly once.
    db.exec('DROP TRIGGER w572_block_goal_receipt');
    const committed = runtime.watchdogRecovery.commitPromptEffect('pr1', begun.fence, {
      effectId, apply: () => goals.claimDispatch(claimInput),
    });
    assert.equal(committed.applied, true);
    assert.equal(committed.receipt.result.round, 1);
    assert.equal(roundsUsed(), 1);
    assert.equal(eventsOfType('dispatch_claimed'), 1);
    assert.equal(checkpointRow(db, begun.checkpointId).status, 'open');
    const storedReceipt = receiptRows(db, begun.checkpointId)[0];
    assertVerifiedReceiptRow(storedReceipt);

    // Replay returns the stored receipt and consumes no second Goal round.
    const replay = runtime.watchdogRecovery.commitPromptEffect('pr1', begun.fence, {
      effectId, apply: () => { throw new Error('a stored receipt must never re-apply'); },
    });
    assert.equal(replay.applied, false);
    assert.equal(replay.replayed, true);
    assert.equal(replay.identical, true);
    assert.equal(replay.receipt.result.round, 1);
    assert.equal(roundsUsed(), 1, 'receipt replay consumed no second Goal round');
    assert.equal(eventsOfType('dispatch_claimed'), 1, 'receipt replay emitted no second dispatch_claimed event');
    assert.equal(receiptRows(db, begun.checkpointId)[0].receipt_json, storedReceipt.receipt_json);
  } finally {
    try { db.close(); } catch { /* ignore */ }
  }
}));

// ---------------------------------------------------------------------------
// W572-O2 low-level control (fixed at the worker seam by SW-608) — this direct
// commitPromptEffect call still proves the receipt primitive's atomicity: an
// apply callback that THROWS rolls the whole transaction back, including the
// GoalService `dispatch_blocked` event written before GoalError. The worker no
// longer lets a `goals/dispatch-blocked` throw escape its apply callback: it
// returns a serializable blocked sentinel so the event + an idempotent receipt
// commit together (see the SW-608 O2 regression). Called directly (pre-wiring
// behavior / outside an outer transaction) the same claim leaves one event.
// ---------------------------------------------------------------------------
test('W572 O2 control: a throwing receipt apply still rolls back the GoalService dispatch_blocked event (receipt atomicity preserved); direct claim keeps the event — worker sentinel covered by SW-608 O2', () => withTempDb(async ({ dir }) => {
  const { db, goals } = openRealGoalFixture(dir, 'w572-goals-full.db');
  try {
    const goalId = createValidationGoal(goals, {
      title: 'W572 audit event control', objective: 'Probe a transactional audit side effect',
    });
    goals.pause({ goalId, actorId: 'u_owner', reason: 'w572 audit probe' });
    const blockedEvents = () => goals.history({ goalId, actorId: 'u_owner' }).events
      .filter((event) => event.type === 'dispatch_blocked').length;
    assert.equal(blockedEvents(), 0);

    const runtime = createV7Runtime({ db, now: () => BASE });
    const begun = runtime.watchdogRecovery.beginPromptDispatch(
      { id: 'pr1', attempts: 1, mode: 'execute', project_id: 'p1' }, { workerId: 'owner_w572_goal_audit#1' },
    );
    const claimInput = { goalId, actorId: 'u_owner', kind: 'dispatch', promptRunId: 'pr1' };
    let captured = null;
    assert.throws(
      () => runtime.watchdogRecovery.commitPromptEffect('pr1', begun.fence, {
        effectId: `goal-dispatch:pr1:${goalId}:1`,
        apply: () => goals.claimDispatch(claimInput),
      }),
      (error) => { captured = error; return error instanceof GoalError && error.code === 'goals/dispatch-blocked'; },
    );
    assert.ok(captured?.details?.reasons?.some((reason) => reason.code === 'goal_paused'));
    assert.equal(blockedEvents(), 0,
      'OBSERVATION: the GoalService dispatch_blocked event written before the GoalError was rolled back with the receipt transaction');
    assert.equal(receiptRows(db, begun.checkpointId).length, 0, 'the blocked Goal claim produced no receipt');
    assert.equal(checkpointRow(db, begun.checkpointId).status, 'open', 'the attempted claim did not consume the checkpoint');

    // Pre-wiring behavior (direct call, no surrounding transaction): the same
    // blocked claim DOES leave its durable dispatch_blocked event.
    assert.throws(() => goals.claimDispatch(claimInput),
      (error) => error instanceof GoalError && error.code === 'goals/dispatch-blocked');
    assert.equal(blockedEvents(), 1, 'direct claim keeps the event; only the fenced-receipt wrapper loses it');
  } finally {
    try { db.close(); } catch { /* ignore */ }
  }
}));
