// W799 — crash-restart admission-lease reconciliation regression tests.
//
// W794 acquires a fenced GlobalSwarmAdmission lease for each prompt attempt.
// A process that dies before its `finally` leaves that lease active (default
// TTL 120s), so the scheduler's recovered claim for the same run was answered
// `duplicate` and the prompt stayed deferred until the TTL lapsed. These tests
// pin the fix: a scheduler re-claim (attempts > 1) revokes the orphaned
// same-run lease and acquires a fresh fenced lease; attempt 1 and foreign
// leases are never displaced; the cap still counts the recovered worker.
//
// Synthetic temp SQLite files only. No network, credentials, provider, model
// call, Kiorly or Keychain access.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createApp } from '../src/app.js';
import { createGoalPromptWorker } from '../src/goalPromptWorker.js';
import {
  createGlobalSwarmAdmissionRuntime, createPromptSwarmAdmissionGate,
  buildPromptRunSwarmAdmissionRequest, reclaimOrphanedPromptSwarmLease,
} from '../src/globalSwarmAdmissionRuntime.js';

const sleep = (ms) => new Promise((resolve) => { const t = setTimeout(resolve, ms); t.unref?.(); });

async function waitFor(predicate, timeoutMs, label) {
  const started = Date.now();
  let last = null;
  while (Date.now() - started < timeoutMs) {
    try { last = predicate(); } catch (error) { last = error; }
    if (last) return last;
    await sleep(10);
  }
  throw new Error(`waitFor(${label}) timed out after ${timeoutMs}ms (last=${last instanceof Error ? last.message : String(last)})`);
}

const tempDirs = [];
after(() => {
  for (const dir of tempDirs) {
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* best-effort temp cleanup */ }
  }
});

class TestGoalError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'GoalError';
    this.code = code;
    this.details = details;
  }
}

function makeWorkerEnv(gate) {
  const events = [];
  const state = { rows: new Map() };
  const live = {
    runtime: { observePromptRun() {}, watchdogAdmissionDecision: () => null },
    spending: null, unifiedSpendingOn: false, boundary: null, boundaryFacadeOn: false,
    policy: { isEnforced: () => false }, lifecycle: null,
  };
  const env = {
    readPromptRun: (id) => state.rows.get(id) ?? null,
    queue: {
      restoreGroomedPrompt: (r) => ({ row: state.rows.get(r.id) ?? r, changed: false }),
      promptDispatchBlockers: () => [],
      holdMetadataForBlockers: () => {},
      goalAttachmentRowsForPrompt: () => [],
      runActorId: () => 'actor_w799',
    },
    goals: { claimDispatch: () => { throw new Error('goal claim not expected in this harness'); } },
    GoalError: TestGoalError,
    pushStep: (id, label, text) => { events.push([id, label, text]); },
    swarmAdmission: gate,
    live: {
      runtime: () => live.runtime,
      spending: () => live.spending,
      unifiedSpendingOn: () => live.unifiedSpendingOn,
      boundary: () => live.boundary,
      boundaryFacadeOn: () => live.boundaryFacadeOn,
      policy: () => live.policy,
      lifecycle: () => live.lifecycle,
    },
    budget: {
      legacyBudgetGuard: () => null,
      holdPromptForSpending: () => {},
      holdPromptForBudget: () => {},
      clearPromptSpendingHold: () => {},
      spendingMutated: () => {},
    },
  };
  return { worker: createGoalPromptWorker(env), state, events };
}

const row = (id, attempts) => ({ id, status: 'running', attempts, work_item_id: null });

test('W799 crash-recovery: a re-claimed run revokes its orphaned active lease, acquires a fresh fenced lease at the unchanged cap, and completes', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'w799-reclaim-'));
  tempDirs.push(dir);
  const db = new DatabaseSync(join(dir, 'reclaim.db'));
  const DEVICE = 'w799-test-device';
  const AGENT = 'prompt-run:pr_w799_crash';
  try {
    // Narrow test cap (3): the orphaned lease must still occupy a seat and the
    // recovered worker must count toward the same cap.
    const admission = createGlobalSwarmAdmissionRuntime({
      db, mode: 'governed', deviceId: DEVICE,
      options: { maxGlobal: 3, hardMaxGlobal: 3, leadReserve: 0, maxDepth: 4 },
    }).admission;
    const gate = createPromptSwarmAdmissionGate({ admission, deviceId: DEVICE });
    const harness = makeWorkerEnv(gate);

    // Attempt 1 acquired and then crashed: no release, no renew, lease active.
    const attempt1 = row('pr_w799_crash', 1);
    const first = admission.acquire(buildPromptRunSwarmAdmissionRequest(attempt1, { deviceId: DEVICE }));
    assert.equal(first.admitted, true, JSON.stringify(first));
    const oldLease = first.lease;
    assert.equal(admission.status().activeCount, 1);
    const occupants = ['w799-occupant-a', 'w799-occupant-b'].map((agentId) => admission.acquire({
      agentId, deviceId: DEVICE, role: 'worker', priority: 'normal',
    }));
    assert.ok(occupants.every((decision) => decision.admitted === true), 'the other two seats are occupied');
    assert.equal(admission.status().activeCount, 3, 'precondition: the orphaned lease occupies the last seat');

    // Scheduler re-claim: attempts was incremented to 2 and gets a fresh key.
    const attempt2 = row('pr_w799_crash', 2);
    harness.state.rows.set(attempt2.id, attempt2);
    let innerCalls = 0;
    let releaseInner = null;
    let markInnerStarted = null;
    const innerStarted = new Promise((resolve) => { markInnerStarted = resolve; });
    const innerGate = new Promise((resolve) => { releaseInner = resolve; });
    const observed = {};
    const recovered = harness.worker(attempt2, {}, async () => {
      innerCalls += 1;
      const snapshot = admission.status();
      const activeForRun = snapshot.leases.filter((lease) => lease.agentId === AGENT);
      const freshRow = db.prepare(`SELECT lease_id, fencing_token, state, idempotency_key
        FROM global_swarm_admission_leases WHERE agent_id = ? AND state = 'active'`).get(AGENT);
      observed.activeCount = snapshot.activeCount;
      observed.activeForRun = activeForRun;
      observed.freshRow = freshRow;
      observed.oldOnOld = admission.verifyLease({ leaseId: oldLease.leaseId, fencingToken: oldLease.fencingToken });
      observed.oldOnNew = admission.verifyLease({ leaseId: freshRow.lease_id, fencingToken: oldLease.fencingToken });
      observed.newOnNew = admission.verifyLease({ leaseId: freshRow.lease_id, fencingToken: freshRow.fencing_token });
      markInnerStarted();
      await innerGate;
      return { status: 'completed' };
    });
    await innerStarted;

    // Cap still enforced while the recovered worker holds its fresh lease:
    // a further prompt is capacity-denied and never reaches innerWorker.
    const extraRun = row('pr_w799_extra', 1);
    harness.state.rows.set(extraRun.id, extraRun);
    let extraCalls = 0;
    const extraOutcome = await harness.worker(extraRun, {}, async () => { extraCalls += 1; return { status: 'completed' }; });
    assert.equal(extraCalls, 0, 'a capacity-denied prompt must not start innerWorker');
    assert.equal(extraOutcome.status, 'queued');
    assert.equal(extraOutcome.swarmAdmission.reasonCode, 'capacity');

    releaseInner();
    assert.deepEqual(await recovered, { status: 'completed' });
    assert.equal(innerCalls, 1);

    // Exactly one active lease for the run, at the same cap, with a fresh
    // leaseId and a monotonic fencing token.
    assert.equal(observed.activeCount, 3, 'revoke + re-acquire keeps the recovered worker counted in the cap');
    assert.equal(observed.activeForRun.length, 1, 'only one active lease for the re-claimed run');
    assert.equal(observed.activeForRun[0].leaseId, observed.freshRow.lease_id);
    assert.notEqual(observed.freshRow.lease_id, oldLease.leaseId, 'the recovered worker got a new lease, not a replay');
    assert.ok(observed.freshRow.fencing_token > oldLease.fencingToken, 'reclaim uses a fresh monotonic fencing token');
    assert.equal(observed.freshRow.idempotency_key, 'prompt-dispatch:pr_w799_crash:2');

    // Old fencing token is dead on both the old and the new lease.
    assert.equal(observed.oldOnOld.valid, false);
    assert.equal(observed.oldOnOld.reasonCode, 'revoked');
    assert.equal(observed.oldOnNew.valid, false);
    assert.equal(observed.oldOnNew.reasonCode, 'stale-fencing-token');
    assert.equal(observed.newOnNew.valid, true);

    // The stale holder cannot renew or release; the new lease was released in
    // the worker's finally.
    assert.equal(admission.getLease(oldLease.leaseId).state, 'revoked');
    assert.equal(admission.renew({ leaseId: oldLease.leaseId, fencingToken: oldLease.fencingToken }).reasonCode, 'revoked');
    assert.equal(admission.release({ leaseId: oldLease.leaseId, fencingToken: oldLease.fencingToken }).reasonCode, 'revoked');
    assert.equal(admission.getLease(observed.freshRow.lease_id).state, 'released');
    assert.equal(admission.status().activeCount, 2, 'only the two other occupants remain after the recovered worker released');
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM global_swarm_admission_leases WHERE agent_id = ?').get(AGENT).c, 2,
      'one revoked old lease + one released new lease, never a second active one');
    assert.equal(admission.auditCounts().revoke, 1);
    assert.equal(admission.listAuditEvents({ type: 'revoke', limit: 10 }).filter((e) => e.leaseId === oldLease.leaseId).length, 1);
    assert.ok(harness.events.some(([id, label, text]) => id === attempt2.id && label === 'Swarm admission' && text.includes('reclaimed orphaned lease')),
      'the reclaim is audited as a step (lease id only, no fencing token)');
    assert.equal(harness.events.some(([id, label, text]) => id === attempt2.id && label === 'Swarm admission' && text.includes('deferred')), false,
      'the recovered run is admitted on the first re-claim, not deferred');
  } finally {
    try { db.close(); } catch { /* already closed */ }
  }
});

test('W799 safety: an attempt-1 duplicate or a foreign lease is never displaced; normal admission/release is unchanged', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'w799-safety-'));
  tempDirs.push(dir);
  const db = new DatabaseSync(join(dir, 'safety.db'));
  const DEVICE = 'w799-test-device';
  try {
    const admission = createGlobalSwarmAdmissionRuntime({
      db, mode: 'governed', deviceId: DEVICE,
      options: { maxGlobal: 4, hardMaxGlobal: 4, leadReserve: 0, maxDepth: 4 },
    }).admission;
    const gate = createPromptSwarmAdmissionGate({ admission, deviceId: DEVICE });
    const harness = makeWorkerEnv(gate);

    // Someone holds an active lease for the same agent while this worker is
    // still attempt 1 (different idempotency key). That is not a scheduler
    // re-claim, so the worker must defer without stealing/displacing it.
    const held = admission.acquire({
      agentId: 'prompt-run:pr_w799_live', deviceId: DEVICE, role: 'worker', priority: 'normal',
      taskId: null, idempotencyKey: 'foreign-live-holder:pr_w799_live',
    });
    assert.equal(held.admitted, true, JSON.stringify(held));
    const run = row('pr_w799_live', 1);
    harness.state.rows.set(run.id, run);
    let innerCalls = 0;
    const outcome = await harness.worker(run, {}, async () => { innerCalls += 1; return { status: 'completed' }; });
    assert.equal(innerCalls, 0, 'a non-reclaim duplicate must not dispatch');
    assert.equal(outcome.status, 'queued');
    assert.equal(outcome.code, 'swarm_admission/deferred');
    assert.equal(outcome.swarmAdmission.reasonCode, 'duplicate');
    assert.equal(admission.getLease(held.lease.leaseId).state, 'active', 'the live lease is untouched');
    assert.equal(admission.verifyLease({ leaseId: held.lease.leaseId, fencingToken: held.lease.fencingToken }).valid, true);
    assert.equal(admission.auditCounts().revoke, 0);

    // The helper itself refuses to revoke a lease owned by another agent even
    // if a malformed decision points at it — identity is re-checked server-side.
    const foreign = admission.acquire({ agentId: 'w799-unrelated-agent', deviceId: DEVICE, role: 'worker', priority: 'normal' });
    assert.equal(foreign.admitted, true);
    const bogusDecision = { admitted: false, reasonCode: 'duplicate', details: { activeLeaseId: foreign.lease.leaseId } };
    const refused = reclaimOrphanedPromptSwarmLease({
      admission,
      request: buildPromptRunSwarmAdmissionRequest(row('pr_w799_foreign', 2), { deviceId: DEVICE }),
      decision: bogusDecision,
      attempts: 2,
    });
    assert.equal(refused, null);
    assert.equal(admission.getLease(foreign.lease.leaseId).state, 'active', 'a foreign agent lease is never revoked');
    // A non-duplicate denial reason never triggers reclamation either.
    assert.equal(reclaimOrphanedPromptSwarmLease({
      admission,
      request: buildPromptRunSwarmAdmissionRequest(row('pr_w799_live', 2), { deviceId: DEVICE }),
      decision: { admitted: false, reasonCode: 'capacity', details: {} },
      attempts: 2,
    }), null);
    assert.equal(admission.auditCounts().revoke, 0, 'no revoke was issued by the refused reclamations');

    // Clean the live holders and prove the ordinary path is unchanged: an
    // attempt-1 claim acquires, runs, releases, and a retry (attempt 2) can
    // then be admitted with no orphan to reclaim.
    assert.equal(admission.release({ leaseId: held.lease.leaseId, fencingToken: held.lease.fencingToken, agentId: held.lease.agentId }).released, true);
    assert.equal(admission.release({ leaseId: foreign.lease.leaseId, fencingToken: foreign.lease.fencingToken, agentId: foreign.lease.agentId }).released, true);
    let normalCalls = 0;
    const normal = row('pr_w799_normal', 1);
    harness.state.rows.set(normal.id, normal);
    const normalOutcome = await harness.worker(normal, {}, async () => { normalCalls += 1; return { status: 'completed' }; });
    assert.deepEqual(normalOutcome, { status: 'completed' });
    assert.equal(normalCalls, 1);
    assert.equal(admission.status().activeCount, 0, 'normal completion released its fenced lease');
    const retry = row('pr_w799_normal', 2);
    harness.state.rows.set(retry.id, retry);
    const retryOutcome = await harness.worker(retry, {}, async () => { normalCalls += 1; return { status: 'completed' }; });
    assert.deepEqual(retryOutcome, { status: 'completed' });
    assert.equal(normalCalls, 2, 'a normal retry is admitted without any stale lease to reclaim');
    assert.equal(admission.auditCounts().revoke, 0, 'no revoke happened on the normal path');
  } finally {
    try { db.close(); } catch { /* already closed */ }
  }
});

function withCleanShallEnv() {
  const saved = new Map();
  for (const key of Object.keys(process.env)) {
    if (key.startsWith('SHALL_')) { saved.set(key, process.env[key]); delete process.env[key]; }
  }
  return () => {
    for (const key of Object.keys(process.env)) {
      if (key.startsWith('SHALL_')) delete process.env[key];
    }
    for (const [key, value] of saved) process.env[key] = value;
  };
}

async function http(runtime, method, path, body) {
  const init = { method, headers: {} };
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const res = await runtime.app.request(`http://localhost${path}`, init);
  const raw = await res.text();
  let parsed = null;
  try { parsed = raw ? JSON.parse(raw) : null; } catch { parsed = null; }
  return { status: res.status, body: parsed, raw };
}

test('W799 crash-restart (real createApp + scheduler): a persisted active lease does not block the recovered claim; the old token is revoked and the new one released', async () => {
  const restoreEnv = withCleanShallEnv();
  const dir = mkdtempSync(join(tmpdir(), 'w799-app-restart-'));
  tempDirs.push(dir);
  const dataDir = join(dir, 'data');
  mkdirSync(dataDir, { recursive: true });
  const dbPath = join(dir, 'runtime.sqlite');
  const BASE = Date.parse('2026-12-23T00:00:00Z');
  const clock = { now: BASE };
  let ctxA = null;
  let ctxB = null;
  const makeApp = (worker) => createApp({
    dbPath, dataDir, autoStartScheduler: true,
    // W876: this crash-recovery suite exercises the GLOBAL SWARM lease with a stubbed worker; local-AI admission is out of scope (explicit opt-out).
    localAIAdmissionMode: 'off',
    v7Now: () => clock.now, v7HostResourceFacts: () => ({}), v7WatchdogTickMs: 0,
    scheduler: {
      concurrency: 2, perProjectConcurrency: 2, pollMs: 10, heartbeatMs: 40, leaseMs: 200, monitorMs: 20,
      now: () => clock.now,
      worker,
    },
  });
  try {
    let startedA = 0;
    let releaseA = null;
    const held = new Promise((resolve) => { releaseA = resolve; });
    ctxA = { runtime: makeApp(async () => { startedA += 1; await held; return { status: 'completed' }; }) };
    const runtimeA = ctxA.runtime;
    const projectRes = await http(runtimeA, 'POST', '/api/v1/projects', { workspaceId: runtimeA.bootstrap.workspaceId, name: 'W799 crash recovery project' });
    assert.equal(projectRes.status, 201, projectRes.raw.slice(0, 300));
    const promptRes = await http(runtimeA, 'POST', '/api/v1/prompts', {
      projectId: projectRes.body.project.id, promptText: 'W799 crash-restart admission lease recovery', mode: 'ask',
    });
    assert.equal(promptRes.status, 201, promptRes.raw.slice(0, 300));
    const promptId = promptRes.body.id;
    await waitFor(() => startedA === 1, 5000, 'runtime A claimed the prompt');
    await waitFor(() => runtimeA.v7GlobalSwarmAdmission.status().activeCount === 1, 3000, 'runtime A admission lease active');
    const oldLeaseRow = runtimeA.db.prepare(`SELECT lease_id, fencing_token, idempotency_key, state
      FROM global_swarm_admission_leases WHERE agent_id = ?`).get(`prompt-run:${promptId}`);
    assert.equal(oldLeaseRow.state, 'active');
    assert.equal(oldLeaseRow.idempotency_key, `prompt-dispatch:${promptId}:1`);
    assert.equal(runtimeA.db.prepare('SELECT attempts, status FROM prompt_runs WHERE id = ?').get(promptId).attempts, 1);

    // Simulate a process crash: no settle, no release, timers cleared, DB closed.
    const oldScheduler = runtimeA.scheduler;
    oldScheduler.stopping = true; oldScheduler.started = false;
    if (oldScheduler.timer) { clearTimeout(oldScheduler.timer); oldScheduler.timer = null; }
    for (const entry of oldScheduler.active.values()) { clearInterval(entry.heartbeatTimer); clearInterval(entry.monitorTimer); }
    runtimeA.db.close();
    ctxA.runtime = null;

    clock.now += 1000; // the scheduler lease (200ms) has expired; the admission TTL has NOT
    let startedB = 0;
    ctxB = {
      runtime: makeApp(async () => { startedB += 1; return { status: 'completed' }; }),
    };
    const runtimeB = ctxB.runtime;
    // Regression: with the orphaned lease still active this never completed
    // within 8s (the scheduler deferred every retry as `duplicate`).
    await waitFor(() => runtimeB.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(promptId)?.status === 'completed',
      4000, 'recovered prompt completed after admission lease reclaim');
    assert.equal(startedB, 1, 'exactly one recovered worker dispatch ran');
    assert.equal(runtimeB.db.prepare('SELECT attempts FROM prompt_runs WHERE id = ?').get(promptId).attempts, 2);

    // Exactly one new attempt's lease: the old one was revoked, never replayed.
    const leases = runtimeB.db.prepare(`SELECT lease_id, fencing_token, idempotency_key, state
      FROM global_swarm_admission_leases WHERE agent_id = ? ORDER BY fencing_token ASC`).all(`prompt-run:${promptId}`);
    assert.equal(leases.length, 2, 'old attempt lease + recovered attempt lease only');
    assert.equal(leases[0].lease_id, oldLeaseRow.lease_id);
    assert.equal(leases[0].state, 'revoked', 'the crashed attempt lease is terminal, not left active');
    assert.equal(leases[1].idempotency_key, `prompt-dispatch:${promptId}:2`);
    assert.equal(leases[1].state, 'released', 'the recovered attempt released its lease on completion');
    assert.ok(leases[1].fencing_token > oldLeaseRow.fencing_token, 'the recovered lease has a fresh fencing token');
    assert.equal(runtimeB.v7GlobalSwarmAdmission.status().activeCount, 0);
    const oldCheck = runtimeB.v7GlobalSwarmAdmission.verifyLease({ leaseId: oldLeaseRow.lease_id, fencingToken: oldLeaseRow.fencing_token });
    assert.equal(oldCheck.valid, false);
    assert.equal(oldCheck.reasonCode, 'revoked');
    assert.equal(runtimeB.v7GlobalSwarmAdmission.renew({ leaseId: oldLeaseRow.lease_id, fencingToken: oldLeaseRow.fencing_token }).reasonCode, 'revoked');
    const revokes = runtimeB.v7GlobalSwarmAdmission.listAuditEvents({ type: 'revoke', limit: 10 })
      .filter((event) => event.leaseId === oldLeaseRow.lease_id);
    assert.equal(revokes.length, 1);
    assert.equal(revokes[0].details.reason, 'prompt-reclaimed-attempt-2');
    // The live old worker promise (simulated dead process) is never settled.
    assert.equal(typeof releaseA, 'function');
  } finally {
    try { if (ctxA?.runtime) await ctxA.runtime.scheduler.stop({ timeoutMs: 200 }); } catch { /* closed */ }
    try { if (ctxB?.runtime) await ctxB.runtime.scheduler.stop({ timeoutMs: 500 }); } catch { /* best effort */ }
    try { ctxA?.runtime?.db?.close(); } catch { /* already closed */ }
    try { ctxB?.runtime?.db?.close(); } catch { /* best effort */ }
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
    restoreEnv();
  }
});
