// V10 R05 / SW-608 — regressions for the two W572 LOW observations:
//   W572-O1  abandonPromptRecovery must be ownership/fence-guarded so a
//            stale/later attempt cannot close another attempt's live checkpoint.
//   W572-O2  the worker's GoalService dispatch_blocked goal/audit event must be
//            durable exactly once without breaking receipt atomicity/replay.
//
// Real temp SQLite files (node:sqlite DatabaseSync), real createV7Runtime and
// real createGoalPromptWorker; the O2 tests use the real GoalService over the
// real SQL migrations. No network, provider, Keychain/SecureStore, OS process
// kill, browser or full `npm test` is used (targeted, keychain-free only).
import test from 'node:test';
import assert from 'node:assert/strict';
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
const GOAL_FIXED_NOW = '2026-12-23T12:00:00.000Z';

function withTempDb(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w608-watchdog-low-'));
  const dbPath = join(dir, 'watchdog-low-fixes.db');
  return Promise.resolve().then(() => fn({ dir, dbPath }))
    .finally(() => { try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ } });
}

function openDb(path) {
  const db = new DatabaseSync(path);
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

function insertRun(db, id, { attempts = 1, mode = 'execute', projectId = 'project_w608' } = {}) {
  const at = iso(BASE);
  db.prepare(`INSERT INTO prompt_runs
    (id, project_id, status, mode, provider, prompt_text, steps_json, attempts, heartbeat_at, started_at, updated_at, scheduled_for)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    id, projectId, 'running', mode, null, 'SW-608 synthetic prompt', '[]', attempts, at, at, at, null,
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

function checkpointRow(db, checkpointId) {
  return db.prepare('SELECT * FROM watchdog_recovery_checkpoints WHERE run_id = ?').get(checkpointId) ?? null;
}

function receiptRows(db, checkpointId) {
  return db.prepare('SELECT * FROM watchdog_recovery_receipts WHERE run_id = ? ORDER BY rowid ASC').all(checkpointId);
}

// Production goalPromptWorker with the light peer doubles the watchdog tests
// use; the V7 runtime is the real createV7Runtime over the temp SQLite file.
function makeHarness({ db, clock, runtimeRef, attachments = [], lifecycle = null, goals = null, actorId = 'actor_w608' }) {
  const counters = { claims: 0 };
  const worker = createGoalPromptWorker({
    readPromptRun: (id) => db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(id) ?? null,
    queue: {
      restoreGroomedPrompt: (row) => ({ row, changed: false }),
      promptDispatchBlockers: () => [],
      holdMetadataForBlockers: () => {},
      goalAttachmentRowsForPrompt: () => attachments,
      runActorId: () => actorId,
    },
    goals: goals ?? {
      claimDispatch: () => {
        counters.claims += 1;
        return { round: counters.claims, maxRounds: 5 };
      },
    },
    GoalError,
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
  });
  return { worker, counters };
}

// ---------------------------------------------------------------------------
// W572-O1 (fixed) — the abandon API is guarded. A missing/partial/mismatched
// ownership or fence guard is a no-op; only the matching own checkpoint closes.
// ---------------------------------------------------------------------------
test('SW-608 O1: abandonPromptRecovery requires matching attempt+owner and optional checkpoint/epoch fence — stale or partial guards never close a live checkpoint', () => withTempDb(async ({ dbPath }) => {
  const clock = { value: BASE };
  const db = openDb(dbPath);
  try {
    const runId = 'pr_w608_guard_matrix';
    insertRun(db, runId, { attempts: 2 });
    const runtime = createV7Runtime({ db, now: () => clock.value });
    const opened = runtime.watchdogRecovery.beginPromptDispatch(
      { id: runId, attempts: 2, mode: 'execute', project_id: 'project_w608' },
      { workerId: 'owner_live_b#2' },
    );
    assert.equal(opened.fence.epoch, 1);
    const checkpointId = opened.checkpointId;
    const before = { ...checkpointRow(db, checkpointId) };
    const abandon = (options) => runtime.watchdogRecovery.abandonPromptRecovery(runId, options);

    // No guard (the old unfenced call), partial ownership, wrong attempt/owner,
    // wrong checkpoint id and wrong epoch are all no-ops.
    assert.equal(abandon({ reason: 'unfenced' }), null);
    assert.equal(abandon({ expectedAttempt: 2 }), null, 'attempt alone is not an ownership proof');
    assert.equal(abandon({ expectedWorkerId: 'owner_live_b#2' }), null, 'owner alone is not an ownership proof');
    assert.equal(abandon({ expectedAttempt: 3, expectedWorkerId: 'owner_live_b#2' }), null, 'stale/later attempt');
    assert.equal(abandon({ expectedAttempt: 2, expectedWorkerId: 'owner_blocked_c#2' }), null, 'other owner');
    assert.equal(abandon({ expectedAttempt: 2, expectedWorkerId: 'owner_live_b#2', expectedCheckpointId: `${checkpointId}x` }), null);
    assert.equal(abandon({ expectedAttempt: 2, expectedWorkerId: 'owner_live_b#2', expectedEpoch: 2 }), null);
    assert.deepEqual({ ...checkpointRow(db, checkpointId) }, before, 'every refused guard left the checkpoint byte-identical');
    assert.equal(before.status, 'open');
    assert.equal(before.fence_epoch, 1);

    // The legitimate, fully matching guard still reports the own checkpoint lost.
    const closed = abandon({
      reason: 'own abandon',
      expectedAttempt: 2,
      expectedWorkerId: 'owner_live_b#2',
      expectedCheckpointId: checkpointId,
      expectedEpoch: 1,
    });
    assert.ok(closed && closed.checkpointId === checkpointId);
    const after = checkpointRow(db, checkpointId);
    assert.equal(after.status, 'lost');
    assert.deepEqual(JSON.parse(after.result_json), { reason: 'own abandon' });
    assert.equal(after.fence_epoch, 1, 'abandon does not advance or overwrite the fence');
    assert.equal(after.owner_worker, 'owner_live_b#2');
    assert.equal(after.completed_at, BASE);
    assert.equal(abandon({
      expectedAttempt: 2, expectedWorkerId: 'owner_live_b#2',
    }), null, 'a closed checkpoint is never re-abandoned');
  } finally {
    try { db.close(); } catch { /* ignore */ }
  }
}));

// ---------------------------------------------------------------------------
// W572-O1 reproduction flipped — while attempt 2 is live inside innerWorker
// (open checkpoint, epoch 1, owner owner_live_b#2), a later attempt 3 refused
// at lifecycle admission must NOT close it. The live attempt then completes.
// The same worker path still abandons its own matching checkpoint.
// ---------------------------------------------------------------------------
test('SW-608 O1 worker: a later admission-blocked attempt cannot close a live attempt checkpoint; matching own checkpoint still abandons', () => withTempDb(async ({ dbPath }) => {
  const clock = { value: BASE };
  const db = openDb(dbPath);
  try {
    const runId = 'pr_w608_abandon_live';
    insertRun(db, runId, { attempts: 2 });
    const runtime = createV7Runtime({ db, now: () => clock.value });
    let enteredB;
    const enteredPromise = new Promise((resolve) => { enteredB = resolve; });
    let releaseB;
    const gateB = new Promise((resolve) => { releaseB = resolve; });
    const harnessB = makeHarness({
      db, clock, runtimeRef: { runtime }, attachments: [{ goal_id: 'goal_w608_live' }],
    });
    const pendingB = harnessB.worker(
      { id: runId, attempts: 2, status: 'running' },
      { signal: { aborted: false }, ownerId: 'owner_live_b' },
      async () => { enteredB(); await gateB; return { status: 'completed', output: 'live attempt completed' }; },
    );
    await enteredPromise;
    const checkpointId = `prompt:${runId}:g1`;
    const live = checkpointRow(db, checkpointId);
    assert.equal(live.status, 'open');
    assert.equal(live.fence_epoch, 1);
    assert.equal(live.owner_worker, 'owner_live_b#2');
    assert.equal(JSON.parse(live.state_json).attempt, 2);

    db.prepare('UPDATE prompt_runs SET attempts = ? WHERE id = ?').run(3, runId);
    const lifecycle = {
      admitPromptClaim: () => ({ linked: true, allowed: false, code: 'lifecycle/lease-stale', reason: 'lease mismatch' }),
    };
    let innerCalls = 0;
    const blocked = await makeHarness({
      db, clock, runtimeRef: { runtime }, lifecycle, attachments: [{ goal_id: 'goal_w608_live' }],
    }).worker(
      { id: runId, attempts: 3, status: 'running' },
      { signal: { aborted: false }, ownerId: 'owner_blocked_c' },
      async () => { innerCalls += 1; return { status: 'completed' }; },
    );
    assert.equal(blocked.status, 'blocked');
    assert.equal(innerCalls, 0);
    const stillLive = checkpointRow(db, checkpointId);
    assert.equal(stillLive.status, 'open', 'the blocked non-owner did not close the live checkpoint');
    assert.equal(stillLive.fence_epoch, 1);
    assert.equal(stillLive.owner_worker, 'owner_live_b#2');
    assert.equal(stillLive.result_json, null);
    assert.equal(checkpointRows(db, runId).length, 1);

    releaseB();
    assert.equal((await pendingB).status, 'completed');
    const completed = checkpointRow(db, checkpointId);
    assert.equal(completed.status, 'completed', 'the live attempt recorded its real completion');
    assert.equal(completed.fence_epoch, 1);
    assert.equal(completed.owner_worker, 'owner_live_b#2');
    assert.ok(completed.completed_at !== null);
    assert.equal(readSteps(db, runId).some((step) => step.detail.includes('terminal outcome not recorded')), false);
    assert.equal(harnessB.counters.claims, 1);

    // Legitimate abandon still works when the blocked invocation owns the open
    // checkpoint (same attempt number + same worker id).
    const ownRunId = 'pr_w608_abandon_own';
    insertRun(db, ownRunId, { attempts: 2 });
    const ownerRuntimeRun = runtime.watchdogRecovery.beginPromptDispatch(
      { id: ownRunId, attempts: 2, mode: 'execute', project_id: 'project_w608' },
      { workerId: 'owner_same#2' },
    );
    assert.equal(ownerRuntimeRun.fence.epoch, 1);
    const ownBlocked = await makeHarness({ db, clock, runtimeRef: { runtime }, lifecycle }).worker(
      { id: ownRunId, attempts: 2, status: 'running' },
      { signal: { aborted: false }, ownerId: 'owner_same' },
      async () => { innerCalls += 1; return { status: 'completed' }; },
    );
    assert.equal(ownBlocked.status, 'blocked');
    const ownCheckpoint = checkpointRow(db, ownerRuntimeRun.checkpointId);
    assert.equal(ownCheckpoint.status, 'lost', 'the matching own checkpoint is still abandoned');
    assert.deepEqual(JSON.parse(ownCheckpoint.result_json), { reason: 'lifecycle admission blocked: lifecycle/lease-stale' });
    assert.equal(ownCheckpoint.fence_epoch, 1);
    assert.equal(ownCheckpoint.owner_worker, 'owner_same#2');
  } finally {
    try { db.close(); } catch { /* ignore */ }
  }
}));

// Real GoalService fixture: temp SQLite through the real migrations up to
// 0061, the legacy seed shape, then migrate() to the current head.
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
  db.prepare(`UPDATE prompt_runs SET attempts = 1 WHERE id = 'pr1'`).run();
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
// W572-O2 regression (real GoalService + real migrations + real worker) — a
// GoalService dispatch_block writes its durable dispatch_blocked goal/audit
// event before throwing. The worker returns a serializable blocked sentinel
// from the fenced apply so the event + an idempotent receipt commit together;
// it then takes the normal Goal-gate path. Replaying the same effect writes
// no second event, no round and no second receipt. A new attempt records one
// event again, and after the goal resumes a new attempt claims atomically.
// ---------------------------------------------------------------------------
test('SW-608 O2: worker Goal gate persists dispatch_blocked event and a replayable receipt exactly once; replay adds nothing, new attempt after resume claims normally', () => withTempDb(async ({ dir }) => {
  const { db, goals } = openRealGoalFixture(dir, 'w608-goals-event.db');
  try {
    const goalId = createValidationGoal(goals, {
      title: 'SW-608 blocked event durability', objective: 'Prove dispatch_blocked survives the receipt transaction',
    });
    goals.pause({ goalId, actorId: 'u_owner', reason: 'w608 blocked event probe' });
    const events = () => goals.history({ goalId, actorId: 'u_owner' }).events;
    const blockedEvents = () => events().filter((event) => event.type === 'dispatch_blocked').length;
    const claimedEvents = () => events().filter((event) => event.type === 'dispatch_claimed').length;
    const roundsUsed = () => goals.get({ goalId, actorId: 'u_owner' }).roundGuard.roundsUsed;
    const auditBlocked = () => db.prepare(`SELECT COUNT(*) AS n FROM audit_events WHERE action = 'goal.dispatch_blocked'`).get().n;
    assert.equal(blockedEvents(), 0);
    assert.equal(roundsUsed(), 0);

    const clock = { value: BASE };
    const runtime = createV7Runtime({ db, now: () => clock.value });
    const runtimeRef = { runtime };
    const lifecycle = null;
    const attachments = [{ goal_id: goalId }];
    let innerCalls = 0;
    const harness = makeHarness({ db, clock, runtimeRef, attachments, lifecycle, goals, actorId: 'u_owner' });

    // Attempt 1: blocked at the Goal gate.
    const first = await harness.worker(
      { id: 'pr1', attempts: 1, status: 'running' },
      { signal: { aborted: false }, ownerId: 'owner_w608_o2' },
      async () => { innerCalls += 1; return { status: 'completed' }; },
    );
    assert.equal(first.status, 'waiting');
    assert.match(first.error, /goal dispatch blocked/);
    assert.equal(innerCalls, 0, 'the blocked Goal gate never reaches innerWorker');
    assert.equal(blockedEvents(), 1, 'the GoalService dispatch_blocked goal event is durable');
    assert.equal(auditBlocked(), 1, 'the mirrored audit event is durable');
    assert.equal(claimedEvents(), 0);
    assert.equal(roundsUsed(), 0, 'no Goal round was consumed by the block');
    const checkpointId = `prompt:pr1:g1`;
    assert.equal(checkpointRow(db, checkpointId).status, 'open');
    const blockedReceipts = receiptRows(db, checkpointId);
    assert.equal(blockedReceipts.length, 1);
    const storedReceipt = blockedReceipts[0];
    assert.equal(storedReceipt.effect_id, `goal-dispatch:pr1:${goalId}:1`);
    assert.equal(JSON.parse(storedReceipt.receipt_json).result.schema, 'shall.goalPromptWorker.goalDispatchBlocked.v1');
    assert.equal(readSteps(db, 'pr1').filter((step) => step.label === 'Goal gate').length, 1);

    // Replay of the same effect (same attempt): the stored blocked receipt is
    // returned byte-identically, no second event/round/receipt is produced.
    const replay = await harness.worker(
      { id: 'pr1', attempts: 1, status: 'running' },
      { signal: { aborted: false }, ownerId: 'owner_w608_o2' },
      async () => { innerCalls += 1; return { status: 'completed' }; },
    );
    assert.equal(replay.status, 'waiting');
    assert.equal(innerCalls, 0);
    assert.equal(blockedEvents(), 1, 'replaying the blocked effect emitted no second goal event');
    assert.equal(auditBlocked(), 1, 'replaying the blocked effect emitted no second audit event');
    assert.equal(claimedEvents(), 0);
    assert.equal(roundsUsed(), 0);
    assert.equal(receiptRows(db, checkpointId).length, 1);
    assert.equal(receiptRows(db, checkpointId)[0].receipt_json, storedReceipt.receipt_json);
    assert.equal(checkpointRow(db, checkpointId).status, 'open');
    assert.equal(JSON.parse(checkpointRow(db, checkpointId).state_json).attempt, 1);
    assert.equal(checkpointRow(db, checkpointId).fence_epoch, 2, 're-entry resumed the same checkpoint fence');

    // A genuinely new attempt is evaluated again: one more blocked event,
    // one more blocked receipt, still no round and no claim event.
    db.prepare('UPDATE prompt_runs SET attempts = ? WHERE id = ?').run(2, 'pr1');
    const second = await harness.worker(
      { id: 'pr1', attempts: 2, status: 'running' },
      { signal: { aborted: false }, ownerId: 'owner_w608_o2' },
      async () => { innerCalls += 1; return { status: 'completed' }; },
    );
    assert.equal(second.status, 'waiting');
    assert.equal(blockedEvents(), 2, 'each distinct attempt records its own block once');
    assert.equal(auditBlocked(), 2);
    assert.equal(claimedEvents(), 0);
    assert.equal(roundsUsed(), 0);
    assert.equal(receiptRows(db, checkpointId).length, 2);
    assert.equal(checkpointRow(db, checkpointId).status, 'open');

    // Resume the goal and claim a third attempt: the fenced successful claim
    // still consumes exactly one round with its receipt and reaches innerWorker.
    goals.resume({ goalId, actorId: 'u_owner' });
    db.prepare('UPDATE prompt_runs SET attempts = ? WHERE id = ?').run(3, 'pr1');
    let outcomeSeen = null;
    const third = await harness.worker(
      { id: 'pr1', attempts: 3, status: 'running' },
      { signal: { aborted: false }, ownerId: 'owner_w608_o2' },
      async () => { innerCalls += 1; outcomeSeen = { status: 'completed', output: 'w608 done' }; return outcomeSeen; },
    );
    assert.deepEqual(third, outcomeSeen);
    assert.equal(innerCalls, 1);
    assert.equal(blockedEvents(), 2, 'the successful attempt emitted no new block event');
    assert.equal(claimedEvents(), 1);
    assert.equal(roundsUsed(), 1);
    const finalReceipts = receiptRows(db, checkpointId);
    assert.equal(finalReceipts.length, 4, 'two blocked Goal receipts + one claimed Goal receipt + one dispatch-admission receipt');
    assert.deepEqual(finalReceipts.map((row) => row.effect_id), [
      `goal-dispatch:pr1:${goalId}:1`,
      `goal-dispatch:pr1:${goalId}:2`,
      `goal-dispatch:pr1:${goalId}:3`,
      'prompt-dispatch:pr1:3',
    ]);
    assert.equal(checkpointRow(db, checkpointId).status, 'completed');
    assert.equal(readSteps(db, 'pr1').filter((step) => step.label === 'Goal dispatch claimed').length, 1);
  } finally {
    try { db.close(); } catch { /* ignore */ }
  }
}));

// ---------------------------------------------------------------------------
// W572-O2 atomicity control — when the receipt insert itself fails, the
// blocked audit event still rolls back with the transaction (no half-written
// audit). Removing the failure and retrying on a new attempt records the
// blocked event exactly once again; the round claim stays atomic.
// ---------------------------------------------------------------------------
test('SW-608 O2 atomicity: a failed receipt insert still rolls back the blocked audit event; the recovered attempt records it exactly once', () => withTempDb(async ({ dir }) => {
  const { db, goals } = openRealGoalFixture(dir, 'w608-goals-atomic.db');
  try {
    const goalId = createValidationGoal(goals, {
      title: 'SW-608 blocked audit rollback control', objective: 'Keep receipt atomicity for a failed insert',
    });
    goals.pause({ goalId, actorId: 'u_owner', reason: 'w608 atomic probe' });
    const blockedEvents = () => goals.history({ goalId, actorId: 'u_owner' }).events
      .filter((event) => event.type === 'dispatch_blocked').length;
    const roundsUsed = () => goals.get({ goalId, actorId: 'u_owner' }).roundGuard.roundsUsed;
    const clock = { value: BASE };
    const runtime = createV7Runtime({ db, now: () => clock.value });
    runtime.watchdogRecovery.promptRecoveryStatus('pr1'); // create the lazy recovery tables before adding a trigger
    const harness = makeHarness({
      db, clock, runtimeRef: { runtime }, attachments: [{ goal_id: goalId }], goals, actorId: 'u_owner',
    });
    db.exec(`CREATE TRIGGER w608_block_goal_receipt
      BEFORE INSERT ON watchdog_recovery_receipts
      WHEN NEW.effect_id LIKE 'goal-dispatch:%'
      BEGIN SELECT RAISE(ABORT, 'w608 synthetic goal receipt failure'); END;`);
    await assert.rejects(
      () => harness.worker(
        { id: 'pr1', attempts: 1, status: 'running' },
        { signal: { aborted: false }, ownerId: 'owner_w608_atomic' },
        async () => ({ status: 'completed' }),
      ),
      (error) => error?.code === 'ERR_SQLITE_ERROR',
    );
    assert.equal(blockedEvents(), 0, 'the blocked audit event rolled back with the failed receipt insert');
    assert.equal(roundsUsed(), 0);
    assert.equal(receiptRows(db, 'prompt:pr1:g1').length, 0);
    assert.equal(checkpointRow(db, 'prompt:pr1:g1').status, 'lost');

    db.exec('DROP TRIGGER w608_block_goal_receipt');
    db.prepare('UPDATE prompt_runs SET attempts = ? WHERE id = ?').run(2, 'pr1');
    const recovered = await harness.worker(
      { id: 'pr1', attempts: 2, status: 'running' },
      { signal: { aborted: false }, ownerId: 'owner_w608_atomic' },
      async () => ({ status: 'completed' }),
    );
    assert.equal(recovered.status, 'waiting');
    assert.equal(blockedEvents(), 1, 'the recovered attempt records the blocked event exactly once');
    assert.equal(roundsUsed(), 0, 'the blocked recovered attempt consumed no round');
    const rows = checkpointRows(db, 'pr1');
    assert.equal(rows.length, 2, 'the lost generation was followed by a fresh generation');
    const fresh = rows.find((row) => row.status === 'open');
    assert.ok(fresh, 'the fresh generation stays open for a later retry');
    assert.equal(JSON.parse(fresh.state_json).attempt, 2);
    assert.equal(fresh.fence_epoch, 1);
    assert.equal(receiptRows(db, fresh.run_id).length, 1);
    assert.equal(receiptRows(db, fresh.run_id)[0].effect_id, `goal-dispatch:pr1:${goalId}:2`);
    assert.equal(JSON.parse(receiptRows(db, fresh.run_id)[0].receipt_json).result.schema,
      'shall.goalPromptWorker.goalDispatchBlocked.v1');
  } finally {
    try { db.close(); } catch { /* ignore */ }
  }
}));
