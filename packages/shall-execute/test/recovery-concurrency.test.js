// V6.5 recovery/concurrency — durable send-now-next scheduling, lease recovery
// and claim/edit race safety for the DB-backed DurablePromptScheduler.
//
// These tests deliberately use real SQLite files (restart = a new connection
// and a new DurablePromptScheduler instance on the same temp DB), real
// migrations and the real scheduler. Workers are deterministic fakes only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore, migrate } from '@shall/shall-store';
import { DurablePromptScheduler } from '../src/index.js';

const tick = (ms = 10) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(fn, timeoutMs = 5000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (await fn()) return;
    await tick(10);
  }
  throw new Error('condition not reached');
}

function seedBase(db) {
  db.prepare("INSERT INTO tenants (id, slug, name) VALUES ('t1','personal','Personal')").run();
  db.prepare("INSERT INTO organizations (id, tenant_id, name) VALUES ('o1','t1','Org')").run();
  db.prepare("INSERT INTO workspaces (id, org_id, name) VALUES ('w1','o1','WS')").run();
  db.prepare("INSERT INTO users (id, tenant_id, email, display_name, role) VALUES ('u1','t1','o@x.io','Owner','org_owner')").run();
  db.prepare("INSERT INTO org_members (org_id, user_id, org_role) VALUES ('o1','u1','owner')").run();
  db.prepare("INSERT INTO projects (id, workspace_id, name, kind) VALUES ('p1','w1','Proj A','greenfield')").run();
  db.prepare("INSERT INTO projects (id, workspace_id, name, kind) VALUES ('p2','w1','Proj B','greenfield')").run();
  return db;
}

function memoryDb() {
  const db = openStore(':memory:');
  migrate(db);
  return seedBase(db);
}

function tempDb() {
  const dir = mkdtempSync(join(tmpdir(), 'shall-v65-recovery-'));
  const file = join(dir, 'queue.db');
  const db = openStore(file);
  migrate(db);
  seedBase(db);
  return {
    dir, file, db,
    reopen: () => openStore(file),
    cleanup: () => {
      try { db.close(); } catch { /* already closed */ }
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

function insertRun(db, id, {
  projectId = 'p1', status = 'queued', priority = 'medium',
  createdAt = '2026-01-01T00:00:00.000Z', position = 1,
  metadata = {}, leaseOwner = null, leaseExpiresAt = null, heartbeatAt = null,
  attempts = 0, scheduledFor = null, dependencies = [],
  cancelRequested = 0, cancelReason = null, completedAt = null, version = 1,
  promptText = `task ${id}`,
} = {}) {
  db.prepare(`INSERT INTO prompt_runs
      (id, project_id, prompt_text, priority, status, created_at, position, metadata_json,
       lease_owner, lease_expires_at, heartbeat_at, attempts, scheduled_for, dependencies_json,
       cancel_requested, cancel_reason, completed_at, version, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(id, projectId, promptText, priority, status, createdAt, position, JSON.stringify(metadata),
      leaseOwner, leaseExpiresAt, heartbeatAt, attempts, scheduledFor, JSON.stringify(dependencies),
      cancelRequested, cancelReason, completedAt, version, createdAt);
  return id;
}

test('V6.5 recovery: a durable sendNowNext marker survives restart and is claimed before higher-priority work, exactly once', async () => {
  const ctx = tempDb();
  try {
    // First process: one ordinary run is processed, then the scheduler is
    // stopped and its connection closed.
    insertRun(ctx.db, 'before', { priority: 'medium', createdAt: '2025-12-30T00:00:00.000Z' });
    const firstSeen = [];
    const first = new DurablePromptScheduler({
      db: ctx.db, pollMs: 5, concurrency: 1, perProjectConcurrency: 1,
      leaseMs: 3000, heartbeatMs: 100, monitorMs: 10,
      worker: async (run) => { firstSeen.push(run.id); return { status: 'completed', output: 'first' }; },
    });
    first.start();
    await until(() => ctx.db.prepare("SELECT status FROM prompt_runs WHERE id = 'before'").get()?.status === 'completed');
    await first.stop({ timeoutMs: 1000 });
    assert.deepEqual(firstSeen, ['before']);
    ctx.db.close();

    // "Crash" state on the same DB file: an expired running lease, an older
    // high-priority queued item, a low-priority queued item with the durable
    // sendNowNext marker written by send-now(onBusy:'next'), and another low.
    const db2 = ctx.reopen();
    const past = new Date(Date.now() - 60_000).toISOString();
    insertRun(db2, 'stale_running', {
      status: 'running', priority: 'high', createdAt: '2025-12-31T00:00:00.000Z',
      leaseOwner: 'dead-worker', leaseExpiresAt: past, attempts: 1,
    });
    insertRun(db2, 'high_queued', { priority: 'high', createdAt: '2026-01-01T00:00:01.000Z' });
    insertRun(db2, 'watched', {
      priority: 'low', createdAt: '2026-01-01T00:00:02.000Z',
      metadata: {
        unrelated: { keep: true },
        sendNowNext: { commandId: 'cmd-next-b', at: '2026-01-01T00:00:05.000Z', projectId: 'p1', waitingFor: ['stale_running'] },
      },
    });
    insertRun(db2, 'low_later', { priority: 'low', createdAt: '2026-01-01T00:00:03.000Z' });
    const savedMeta = JSON.parse(db2.prepare("SELECT metadata_json FROM prompt_runs WHERE id = 'watched'").get().metadata_json);
    assert.ok(savedMeta.sendNowNext, 'fixture: the pending next marker is durable in prompt_runs.metadata_json');

    const seen = [];
    let watchedMetadataAtClaim = null;
    const second = new DurablePromptScheduler({
      db: db2, pollMs: 5, concurrency: 2, perProjectConcurrency: 1,
      leaseMs: 3000, heartbeatMs: 100, monitorMs: 10,
      worker: async (run) => {
        seen.push(run.id);
        if (run.id === 'watched') watchedMetadataAtClaim = JSON.parse(run.metadata_json);
        await tick(5);
        return { status: 'completed', output: `out-${run.id}` };
      },
    });
    second.start();
    await until(() => ['watched', 'stale_running', 'high_queued', 'low_later']
      .every((id) => db2.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(id)?.status === 'completed'));
    await second.whenIdle({ timeoutMs: 2000 });
    await second.stop({ timeoutMs: 1000 });

    assert.deepEqual(seen, ['watched', 'stale_running', 'high_queued', 'low_later'],
      'the durable next marker beats high priority; remaining work keeps priority/created_at order');
    assert.equal(new Set(seen).size, 4, 'every queued prompt is executed once (no duplicate, none lost)');
    assert.equal(watchedMetadataAtClaim?.sendNowNext, undefined, 'the marker is cleared atomically by the real claim');
    assert.deepEqual(watchedMetadataAtClaim?.unrelated, { keep: true }, 'other metadata survives marker removal');
    const stale = db2.prepare("SELECT status, attempts, lease_owner FROM prompt_runs WHERE id = 'stale_running'").get();
    assert.equal(stale.status, 'completed');
    assert.equal(stale.attempts, 2, 'the expired lease was recovered and claimed again');
    assert.equal(stale.lease_owner, null);
    const watchedRow = db2.prepare("SELECT status, attempts, metadata_json FROM prompt_runs WHERE id = 'watched'").get();
    assert.equal(watchedRow.status, 'completed');
    assert.equal(watchedRow.attempts, 1);
    assert.equal(JSON.parse(watchedRow.metadata_json).sendNowNext, undefined);
    db2.close();
  } finally { ctx.cleanup(); }
});

test('V6.5 recovery: stale leases recover idempotently; live leases, goal holds, cancelled and tombstoned rows are not resurrected', async () => {
  const ctx = tempDb();
  try {
    const future = new Date(Date.now() + 60_000).toISOString();
    const past = '2000-01-01T00:00:00.000Z';
    insertRun(ctx.db, 'stale_running', {
      status: 'running', priority: 'high', createdAt: '2026-01-01T00:00:01.000Z',
      leaseOwner: 'dead-worker', leaseExpiresAt: past, attempts: 1,
    });
    insertRun(ctx.db, 'stale_no_owner', {
      status: 'running', priority: 'high', createdAt: '2026-01-01T00:00:02.000Z',
      leaseOwner: null, leaseExpiresAt: future, attempts: 0,
    });
    insertRun(ctx.db, 'live_running', {
      status: 'running', priority: 'high', createdAt: '2026-01-01T00:00:03.000Z',
      leaseOwner: 'other-live', leaseExpiresAt: future, attempts: 1,
    });
    insertRun(ctx.db, 'queued_stale_lease', {
      status: 'queued', priority: 'high', createdAt: '2026-01-01T00:00:04.000Z',
      leaseOwner: 'ghost', leaseExpiresAt: future, heartbeatAt: past,
      metadata: { keep: 'queued' },
    });
    insertRun(ctx.db, 'waiting_stale_lease', {
      status: 'waiting', priority: 'critical', createdAt: '2026-01-01T00:00:05.000Z',
      leaseOwner: 'ghost', leaseExpiresAt: future, heartbeatAt: past,
      metadata: { goalHold: { goal_1: { code: 'goal_paused' } }, holdReasons: [{ code: 'goal_paused', goalId: 'goal_1' }] },
    });
    insertRun(ctx.db, 'cancel_queued', { status: 'queued', cancelRequested: 1, priority: 'critical' });
    insertRun(ctx.db, 'cancel_running', {
      status: 'running', priority: 'critical', leaseOwner: 'dead-worker', leaseExpiresAt: past,
      cancelRequested: 1, cancelReason: 'owner cancelled', attempts: 1,
    });
    insertRun(ctx.db, 'tombstone_cancelled', {
      status: 'cancelled', cancelRequested: 1, completedAt: past,
      metadata: { tombstone: { id: 'qt_1', priorStatus: 'queued' }, keep: 1 },
    });
    insertRun(ctx.db, 'tombstone_queued', {
      status: 'queued', priority: 'critical',
      metadata: { tombstone: { id: 'qt_2', priorStatus: 'queued' }, keep: 2 },
    });
    insertRun(ctx.db, 'tombstone_running', {
      status: 'running', priority: 'critical', leaseOwner: 'dead-worker', leaseExpiresAt: past,
      metadata: { tombstone: { id: 'qt_3', priorStatus: 'queued' } },
    });
    insertRun(ctx.db, 'waiting_held', {
      status: 'waiting', priority: 'critical',
      metadata: { goalHold: { goal_1: { code: 'goal_paused' } }, holdReasons: [{ code: 'goal_paused', goalId: 'goal_1' }] },
    });
    insertRun(ctx.db, 'cancelled_plain', { status: 'cancelled', cancelRequested: 1 });
    insertRun(ctx.db, 'completed_plain', {
      status: 'completed', completedAt: '2026-01-01T00:00:09.000Z',
      metadata: { sendNowNext: { at: '2025-01-01T00:00:00.000Z' }, keep: 7 },
    });

    const calls = [];
    const scheduler = new DurablePromptScheduler({
      db: ctx.db, pollMs: 20, concurrency: 5, perProjectConcurrency: 5,
      leaseMs: 3000, heartbeatMs: 100, monitorMs: 10,
      worker: async (run) => { calls.push(run.id); return { status: 'completed', output: 'ok' }; },
    });

    assert.equal(scheduler.recoverExpired(), 2, 'only expired/ownerless non-cancelled running rows are requeued');
    assert.equal(scheduler.recoverExpired(), 0, 'a second recovery is a no-op (idempotent, does not increment attempts)');

    const get = (id) => ctx.db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(id);
    assert.equal(get('stale_running').status, 'queued');
    assert.equal(get('stale_running').lease_owner, null);
    assert.equal(get('stale_running').attempts, 1, 'recovery does not increment attempts');
    assert.equal(get('stale_no_owner').status, 'queued', 'an ownerless running lease is stale even with a future expiry');
    assert.equal(get('live_running').status, 'running');
    assert.equal(get('live_running').lease_owner, 'other-live', 'a live lease is not stolen');
    assert.equal(get('queued_stale_lease').status, 'queued');
    assert.equal(get('queued_stale_lease').lease_owner, null);
    assert.equal(get('queued_stale_lease').heartbeat_at, null);
    assert.equal(get('waiting_stale_lease').status, 'waiting');
    assert.equal(get('waiting_stale_lease').lease_owner, null);
    assert.equal(get('cancel_queued').status, 'cancelled');
    assert.equal(get('cancel_running').status, 'cancelled', 'a cancelled expired run is not requeued');
    assert.equal(get('cancel_running').lease_owner, null);
    assert.ok(get('cancel_running').completed_at);
    assert.equal(get('tombstone_cancelled').status, 'cancelled');
    assert.equal(JSON.parse(get('tombstone_cancelled').metadata_json).keep, 1);
    assert.equal(get('tombstone_queued').status, 'cancelled');
    assert.equal(get('tombstone_queued').cancel_requested, 1);
    assert.equal(get('tombstone_queued').cancel_reason, 'queue_deleted');
    assert.equal(get('tombstone_running').status, 'cancelled');
    assert.equal(get('tombstone_running').cancel_requested, 1);
    assert.equal(get('waiting_held').status, 'waiting');
    assert.deepEqual(JSON.parse(get('waiting_held').metadata_json).goalHold, { goal_1: { code: 'goal_paused' } });
    assert.equal(get('cancelled_plain').status, 'cancelled');
    assert.equal(get('completed_plain').status, 'completed');
    assert.equal(JSON.parse(get('completed_plain').metadata_json).sendNowNext, undefined,
      'stale next intent on terminal history is pruned');
    assert.equal(JSON.parse(get('completed_plain').metadata_json).keep, 7);

    scheduler.start(); // runs recoverExpired once more (still a no-op) and claims
    await until(() => calls.length >= 3 &&
      ['stale_running', 'stale_no_owner', 'queued_stale_lease']
        .every((id) => get(id).status === 'completed'));
    await tick(60);
    scheduler.stop({ timeoutMs: 1000 });

    assert.deepEqual([...calls].sort(), ['queued_stale_lease', 'stale_no_owner', 'stale_running']);
    assert.equal(new Set(calls).size, calls.length, 'no run is claimed twice');
    assert.equal(get('stale_running').attempts, 2, 'attempts from the crashed owner plus the recovered claim');
    assert.equal(get('stale_no_owner').attempts, 1);
    assert.equal(get('queued_stale_lease').attempts, 1);
    assert.equal(get('live_running').status, 'running', 'the live owner still owns its row');
    assert.equal(get('waiting_held').status, 'waiting');
    assert.equal(get('waiting_stale_lease').status, 'waiting');
    for (const id of ['cancel_queued', 'cancel_running', 'tombstone_cancelled', 'tombstone_queued', 'tombstone_running', 'cancelled_plain']) {
      assert.equal(get(id).status, 'cancelled', `${id} stays cancelled`);
    }
    ctx.db.close();
  } finally { ctx.cleanup(); }
});

test('V6.5 concurrency: two schedulers on two connections claim each queued run exactly once', async () => {
  const ctx = tempDb();
  try {
    for (let i = 0; i < 6; i += 1) {
      insertRun(ctx.db, `race_${i}`, {
        priority: i % 2 === 0 ? 'high' : 'low',
        createdAt: `2026-01-01T00:00:0${i}.000Z`,
        position: i + 1,
      });
    }
    const dbA = ctx.db;
    const dbB = ctx.reopen();
    const calls = [];
    const inFlight = new Set();
    let overlap = false;
    const makeWorker = (label) => async (run) => {
      if (inFlight.has(run.id)) overlap = true;
      inFlight.add(run.id);
      calls.push(`${label}:${run.id}`);
      await tick(5);
      inFlight.delete(run.id);
      return { status: 'completed', output: label };
    };
    const base = { concurrency: 2, perProjectConcurrency: 2, pollMs: 2, leaseMs: 2000, heartbeatMs: 100, monitorMs: 10 };
    const a = new DurablePromptScheduler({ ...base, db: dbA, ownerId: 'scheduler-A', worker: makeWorker('A') });
    const b = new DurablePromptScheduler({ ...base, db: dbB, ownerId: 'scheduler-B', worker: makeWorker('B') });
    a.start();
    b.start();
    await until(() => dbA.prepare("SELECT COUNT(*) c FROM prompt_runs WHERE status = 'completed'").get().c === 6, 5000);
    await Promise.all([a.whenIdle({ timeoutMs: 3000 }), b.whenIdle({ timeoutMs: 3000 })]);
    await tick(50);
    await Promise.all([a.stop({ timeoutMs: 1000 }), b.stop({ timeoutMs: 1000 })]);

    assert.equal(overlap, false, 'the same run was never executing under two scheduler instances');
    assert.equal(calls.length, 6, 'six queued runs produce exactly six worker invocations');
    assert.deepEqual([...new Set(calls.map((entry) => entry.split(':')[1]))].sort(),
      ['race_0', 'race_1', 'race_2', 'race_3', 'race_4', 'race_5']);
    for (let i = 0; i < 6; i += 1) {
      const row = dbA.prepare('SELECT status, attempts FROM prompt_runs WHERE id = ?').get(`race_${i}`);
      assert.equal(row.status, 'completed');
      assert.equal(row.attempts, 1, `race_${i} was claimed once`);
    }
    dbB.close();
    dbA.close();
  } finally { ctx.cleanup(); }
});

test('V6.5 concurrency: an edit racing a claim either lands before the claim or is rejected; the run is claimed once', async () => {
  const ctx = tempDb();
  try {
    const claimWorker = async (run) => { claimSeen.push({ id: run.id, text: run.prompt_text, version: run.version }); return { status: 'completed' }; };
    const claimSeen = [];
    const scheduler = new DurablePromptScheduler({
      db: ctx.db, concurrency: 1, perProjectConcurrency: 1, pollMs: 60_000,
      leaseMs: 3000, heartbeatMs: 100, monitorMs: 10, worker: claimWorker,
    });
    const editor = ctx.reopen();
    const conditionalEdit = (id, expectedRevision, text) => editor.prepare(`UPDATE prompt_runs
        SET prompt_text = ?, version = COALESCE(version, 1) + 1, updated_at = ?
        WHERE id = ? AND version = ? AND status IN ('queued', 'waiting')
          AND lease_owner IS NULL AND cancel_requested = 0`)
      .run(text, new Date().toISOString(), id, expectedRevision).changes;

    // Ordering 1: the edit transaction commits before the claim transaction.
    insertRun(ctx.db, 'edit_first', { promptText: 'original', version: 1 });
    editor.exec('BEGIN IMMEDIATE');
    const editFirstRow = editor.prepare("SELECT * FROM prompt_runs WHERE id = 'edit_first'").get();
    assert.equal(Number(editFirstRow.version), 1);
    assert.equal(Number(conditionalEdit('edit_first', editFirstRow.version, 'edited text')), 1);
    editor.exec('COMMIT');
    scheduler.started = true;
    scheduler.tick();
    await until(() => ctx.db.prepare("SELECT status FROM prompt_runs WHERE id = 'edit_first'").get()?.status === 'completed');
    assert.deepEqual(claimSeen.find((entry) => entry.id === 'edit_first'),
      { id: 'edit_first', text: 'edited text', version: 2 });
    assert.equal(ctx.db.prepare("SELECT attempts, prompt_text, version FROM prompt_runs WHERE id = 'edit_first'").get().attempts, 1);

    // Ordering 2: the editor read revision 1, then the claim wins; its
    // conditional UPDATE must change zero rows and the worker sees the
    // original text (never a half-applied edit and never a second claim).
    insertRun(ctx.db, 'claim_first', { promptText: 'original claim-first', version: 1 });
    const staleRead = editor.prepare("SELECT id, version, status FROM prompt_runs WHERE id = 'claim_first'").get();
    scheduler.tick();
    await until(() => ctx.db.prepare("SELECT status FROM prompt_runs WHERE id = 'claim_first'").get()?.status === 'completed');
    assert.equal(Number(conditionalEdit('claim_first', staleRead.version, 'late edit')), 0,
      'a conditional edit cannot overwrite a claimed/completed row');
    assert.deepEqual(claimSeen.find((entry) => entry.id === 'claim_first'),
      { id: 'claim_first', text: 'original claim-first', version: 1 });
    const claimFirstRow = ctx.db.prepare("SELECT status, attempts, prompt_text, version, lease_owner FROM prompt_runs WHERE id = 'claim_first'").get();
    assert.equal(claimFirstRow.status, 'completed');
    assert.equal(claimFirstRow.attempts, 1);
    assert.equal(claimFirstRow.prompt_text, 'original claim-first');
    assert.equal(claimFirstRow.version, 1);
    assert.equal(claimFirstRow.lease_owner, null);

    // A contended edit that starts while the claim holds the row also fails
    // its guard (lease_owner is set) rather than mutating a running prompt.
    insertRun(ctx.db, 'running_edit', { promptText: 'running original', version: 1 });
    let releaseHeld;
    const held = new Promise((resolve) => { releaseHeld = resolve; });
    const holdingScheduler = new DurablePromptScheduler({
      db: editor, concurrency: 1, perProjectConcurrency: 1, pollMs: 60_000,
      leaseMs: 3000, heartbeatMs: 100, monitorMs: 10,
      worker: async () => { await held; return { status: 'completed' }; },
    });
    holdingScheduler.started = true;
    holdingScheduler.tick();
    await until(() => editor.prepare("SELECT status FROM prompt_runs WHERE id = 'running_edit'").get()?.status === 'running');
    assert.equal(Number(conditionalEdit('running_edit', 1, 'edit while running')), 0);
    assert.equal(editor.prepare("SELECT status, prompt_text, version, attempts FROM prompt_runs WHERE id = 'running_edit'").get().status, 'running');
    assert.equal(editor.prepare("SELECT prompt_text FROM prompt_runs WHERE id = 'running_edit'").get().prompt_text, 'running original');
    assert.equal(editor.prepare("SELECT version FROM prompt_runs WHERE id = 'running_edit'").get().version, 1);
    releaseHeld();
    await until(() => editor.prepare("SELECT status FROM prompt_runs WHERE id = 'running_edit'").get()?.status === 'completed');
    await holdingScheduler.stop({ timeoutMs: 1000 });
    await scheduler.stop({ timeoutMs: 1000 });
    editor.close();
    ctx.db.close();
  } finally { ctx.cleanup(); }
});

test('V6.5 recovery: a paused-goal held row stays waiting across a restart and is claimed only after an explicit requeue', async () => {
  const ctx = tempDb();
  try {
    const holdMetadata = {
      goalHold: { goal_1: { at: '2026-01-01T00:00:00.000Z', code: 'goal_paused' } },
      holdReasons: [{ code: 'goal_paused', message: 'goal goal_1 is not dispatching', goalId: 'goal_1' }],
    };
    insertRun(ctx.db, 'held', { status: 'waiting', priority: 'critical', createdAt: '2025-12-01T00:00:00.000Z', metadata: holdMetadata });
    insertRun(ctx.db, 'normal', { priority: 'low', createdAt: '2026-01-01T00:00:00.000Z' });

    const firstSeen = [];
    const first = new DurablePromptScheduler({
      db: ctx.db, pollMs: 5, concurrency: 1, perProjectConcurrency: 1,
      leaseMs: 3000, heartbeatMs: 100, monitorMs: 10,
      worker: async (run) => { firstSeen.push(run.id); return { status: 'completed' }; },
    });
    first.start();
    await until(() => ctx.db.prepare("SELECT status FROM prompt_runs WHERE id = 'normal'").get()?.status === 'completed');
    await tick(50);
    await first.stop({ timeoutMs: 1000 });
    assert.deepEqual(firstSeen, ['normal']);
    const heldBefore = ctx.db.prepare("SELECT * FROM prompt_runs WHERE id = 'held'").get();
    assert.equal(heldBefore.status, 'waiting');
    ctx.db.close();

    const db2 = ctx.reopen();
    const seenAfterRestart = [];
    const second = new DurablePromptScheduler({
      db: db2, pollMs: 5, concurrency: 1, perProjectConcurrency: 1,
      leaseMs: 3000, heartbeatMs: 100, monitorMs: 10,
      worker: async (run) => { seenAfterRestart.push(run.id); return { status: 'completed' }; },
    });
    second.start();
    await tick(80);
    const heldAfterRecovery = db2.prepare("SELECT * FROM prompt_runs WHERE id = 'held'").get();
    assert.equal(heldAfterRecovery.status, 'waiting', 'restart recovery does not release a paused-goal hold');
    assert.deepEqual(JSON.parse(heldAfterRecovery.metadata_json), holdMetadata);
    assert.equal(heldAfterRecovery.updated_at, heldBefore.updated_at, 'recovery does not mutate an untouched held row');
    assert.equal(heldAfterRecovery.attempts, 0);
    assert.deepEqual(seenAfterRestart, [], 'the held row is never handed to the worker while waiting');

    // The app's goal resume path clears the hold and sets status=queued; the
    // scheduler then picks it up on its normal tick.
    const resumedMeta = JSON.parse(heldAfterRecovery.metadata_json);
    delete resumedMeta.goalHold; delete resumedMeta.holdReasons;
    db2.prepare("UPDATE prompt_runs SET status = 'queued', metadata_json = ?, updated_at = ? WHERE id = 'held'")
      .run(JSON.stringify(resumedMeta), new Date().toISOString());
    await until(() => db2.prepare("SELECT status FROM prompt_runs WHERE id = 'held'").get()?.status === 'completed');
    assert.deepEqual(seenAfterRestart, ['held']);
    assert.equal(db2.prepare("SELECT attempts FROM prompt_runs WHERE id = 'held'").get().attempts, 1);
    await second.stop({ timeoutMs: 1000 });
    db2.close();
  } finally { ctx.cleanup(); }
});

test('V6.5 recovery: a late finalize from a superseded lease owner cannot overwrite the recovered claim', async () => {
  const ctx = tempDb();
  try {
    insertRun(ctx.db, 'fenced', { priority: 'high', promptText: 'fence me' });
    const dbA = ctx.db;
    const dbB = ctx.reopen();
    let clockNow = 1_800_000_000_000;
    let releaseA;
    const gateA = new Promise((resolve) => { releaseA = resolve; });
    const a = new DurablePromptScheduler({
      db: dbA, ownerId: 'owner-A', concurrency: 1, perProjectConcurrency: 1,
      pollMs: 60_000, leaseMs: 100, heartbeatMs: 60_000, monitorMs: 60_000,
      now: () => clockNow,
      worker: async () => { await gateA; return { status: 'completed', output: 'late-from-A' }; },
    });
    a.start();
    await until(() => dbA.prepare("SELECT status, lease_owner FROM prompt_runs WHERE id = 'fenced'").get()?.lease_owner === 'owner-A');

    // The clock moves past A's lease; B (a fresh scheduler on another
    // connection) recovers the row and claims it for itself.
    clockNow += 1000;
    const bSeen = [];
    const b = new DurablePromptScheduler({
      db: dbB, ownerId: 'owner-B', concurrency: 1, perProjectConcurrency: 1,
      pollMs: 60_000, leaseMs: 100, heartbeatMs: 60_000, monitorMs: 60_000,
      now: () => clockNow,
      worker: async (run) => { bSeen.push(run.id); return { status: 'completed', output: 'new-from-B' }; },
    });
    b.start();
    await until(() => dbB.prepare("SELECT status FROM prompt_runs WHERE id = 'fenced'").get()?.status === 'completed');
    assert.equal(dbB.prepare("SELECT attempts, lease_owner, output_text FROM prompt_runs WHERE id = 'fenced'").get().lease_owner, null);
    assert.deepEqual(bSeen, ['fenced']);

    // A finally completes late. Its lease is gone, so its finalize is fenced.
    releaseA();
    await a.settle();
    await tick(30);
    const finalRow = dbB.prepare("SELECT status, attempts, lease_owner, output_text FROM prompt_runs WHERE id = 'fenced'").get();
    assert.equal(finalRow.status, 'completed');
    assert.equal(finalRow.attempts, 2, 'the crashed lease plus the recovery claim');
    assert.equal(finalRow.lease_owner, null);
    assert.equal(finalRow.output_text, 'new-from-B', 'the superseded owner cannot overwrite the recovered result');
    await a.stop({ timeoutMs: 1000 });
    await b.stop({ timeoutMs: 1000 });
    dbB.close();
    dbA.close();
  } finally { ctx.cleanup(); }
});

test('V6.5 concurrency: an immediate send-now groom outranks a pending next marker (replace/next precedence preserved)', async () => {
  const db = memoryDb();
  try {
    insertRun(db, 'high_normal', { priority: 'high', createdAt: '2026-01-01T00:00:00.000Z' });
    insertRun(db, 'pending_next', {
      priority: 'low', createdAt: '2026-01-01T00:00:01.000Z',
      metadata: { sendNowNext: { at: '2026-01-01T00:00:03.000Z', projectId: 'p1' } },
    });
    // Shape of the transient groom written by attemptImmediateClaim for
    // send-now / replace before it calls scheduler.tick().
    insertRun(db, 'immediate', {
      priority: 'critical', createdAt: '0000-01-01T00:00:00.000Z',
      metadata: { sendNowGroom: { createdAt: '2026-01-01T00:00:02.000Z', priority: 'low', scheduledFor: null, at: '2026-01-01T00:00:04.000Z' } },
    });
    const seen = [];
    const scheduler = new DurablePromptScheduler({
      db, pollMs: 5, concurrency: 1, perProjectConcurrency: 1,
      leaseMs: 3000, heartbeatMs: 100, monitorMs: 10,
      worker: async (run) => { seen.push(run.id); return { status: 'completed' }; },
    });
    scheduler.start();
    await until(() => ['immediate', 'pending_next', 'high_normal']
      .every((id) => db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(id)?.status === 'completed'));
    await scheduler.whenIdle({ timeoutMs: 2000 });
    await scheduler.stop({ timeoutMs: 1000 });
    assert.deepEqual(seen, ['immediate', 'pending_next', 'high_normal']);
    const pending = db.prepare("SELECT metadata_json FROM prompt_runs WHERE id = 'pending_next'").get();
    assert.equal(JSON.parse(pending.metadata_json).sendNowNext, undefined);
  } finally { db.close(); }
});
