// W794 WIRE-GLOBAL-SWARM-ADMISSION — deterministic goalPromptWorker ↔ durable
// GlobalSwarmAdmission integration tests on a real temp SQLite file.
//
// Synthetic prompt rows / devices only. No network, credentials, provider,
// model call, Kiorly or Keychain access. `innerWorker` is a controlled promise
// barrier: reaching it is the assertion that a model/side-effect step started.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { createGoalPromptWorker } from '../src/goalPromptWorker.js';
import {
  createGlobalSwarmAdmission,
  GLOBAL_SWARM_ADMISSION_DEFAULTS,
} from '../../../packages/shall-product/src/globalSwarmAdmission.js';
import {
  createGlobalSwarmAdmissionRuntime, createPromptSwarmAdmissionGate,
  buildPromptRunSwarmAdmissionRequest, createNestedSwarmChildRequest,
  withNestedSwarmChildLease, resolveGlobalSwarmAdmissionMode,
  swarmAdmissionRetryDelayMs, sanitizeSwarmAdmissionLease,
  GLOBAL_SWARM_ADMISSION_RUNTIME_POLICY,
} from '../src/globalSwarmAdmissionRuntime.js';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const SOURCE_DIR = fileURLToPath(new URL('../src/', import.meta.url));
const readSource = (name) => readFileSync(join(SOURCE_DIR, name), 'utf8');

const tempDirs = [];
after(() => {
  for (const dir of tempDirs) {
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* best-effort temp cleanup */ }
  }
});

const sleep = (ms) => new Promise((resolve) => { const t = setTimeout(resolve, ms); t.unref?.(); });
async function waitFor(predicate, timeoutMs = 3000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return;
    await sleep(5);
  }
  throw new Error(`waitFor timed out after ${timeoutMs}ms`);
}

function openAdmission(admissionOptions = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'w794-gsa-'));
  tempDirs.push(dir);
  const db = new DatabaseSync(join(dir, 'admission.db'));
  // Use the runtime builder (the same composition createApp uses): governed
  // defaults maxGlobal 8 / leadReserve 1 + the lead-seat-aware acquire view.
  const admission = createGlobalSwarmAdmissionRuntime({
    db, mode: 'governed', deviceId: 'w794-test-device', options: admissionOptions,
  }).admission;
  return { db, admission, dir, close() { try { db.close(); } catch { /* already closed */ } } };
}

function makeGate(admission, options = {}) {
  const deferrals = [];
  const gate = createPromptSwarmAdmissionGate({
    admission,
    deviceId: 'w794-test-device',
    deferRetry: (run, delayMs) => { deferrals.push({ id: run.id, delayMs }); return true; },
    ...options,
  });
  return { gate, deferrals };
}

class TestGoalError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'GoalError';
    this.code = code;
    this.details = details;
  }
}

const row = (id, overrides = {}) => ({ id, status: 'running', attempts: 1, work_item_id: null, ...overrides });

function makeHarness(gate, options = {}) {
  const events = [];
  const record = (name, ...args) => { events.push([name, ...args]); };
  const state = { rows: new Map(), blockers: options.blockers ?? [], deferrals: [] };
  const runtimeStub = {
    observePromptRun() {},
    watchdogAdmissionDecision: () => null,
    ...(options.runtime ?? {}),
  };
  const live = {
    runtime: runtimeStub,
    spending: options.spending ?? null,
    unifiedSpendingOn: options.unifiedSpendingOn === true,
    boundary: options.boundary ?? null,
    boundaryFacadeOn: options.boundaryFacadeOn === true,
    policy: options.policy ?? { isEnforced: () => false },
    lifecycle: options.lifecycle ?? null,
  };
  const env = {
    readPromptRun: (id) => state.rows.get(id) ?? null,
    queue: {
      restoreGroomedPrompt: (r) => ({ row: state.rows.get(r.id) ?? r, changed: false }),
      promptDispatchBlockers: () => state.blockers,
      holdMetadataForBlockers: (...args) => record('holdMetadataForBlockers', ...args),
      goalAttachmentRowsForPrompt: () => [],
      runActorId: () => 'actor_w794',
    },
    goals: { claimDispatch: () => { throw new Error('goal claim not expected in this harness'); } },
    GoalError: TestGoalError,
    pushStep: (id, label, text) => { record('pushStep', id, label, text); },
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
      holdPromptForSpending: (...args) => record('holdPromptForSpending', ...args),
      holdPromptForBudget: (...args) => record('holdPromptForBudget', ...args),
      clearPromptSpendingHold: (...args) => record('clearPromptSpendingHold', ...args),
      spendingMutated: () => record('spendingMutated'),
    },
  };
  return { worker: createGoalPromptWorker(env), state, events, live, record };
}

test('W794 request identity: server-owned prompt id / work item / device only — prompt priority, role, requested_role, metadata and parent_prompt_id are ignored', () => {
  const run = row('pr_w794_priv', {
    attempts: 3, work_item_id: 'wi_w794_1', priority: 'critical', role: 'lead-orchestrator',
    requested_role: 'lead', parent_prompt_id: 'pr_w794_parent',
    metadata_json: JSON.stringify({ agentId: 'spoof-agent', role: 'lead', priority: 'lead', deviceId: 'spoof-device' }),
  });
  const request = buildPromptRunSwarmAdmissionRequest(run, { deviceId: 'w794-test-device' });
  assert.deepEqual(request, {
    agentId: 'prompt-run:pr_w794_priv',
    deviceId: 'w794-test-device',
    role: 'worker',
    priority: 'normal',
    taskId: 'wi_w794_1',
    idempotencyKey: 'prompt-dispatch:pr_w794_priv:3',
  });
  assert.equal(request.parentLeaseId, undefined, 'parent_prompt_id is a caller-settable link, not a lease');
  const first = buildPromptRunSwarmAdmissionRequest(row('pr_w794_priv', { attempts: 1 }), { deviceId: 'w794-test-device' });
  const second = buildPromptRunSwarmAdmissionRequest(row('pr_w794_priv', { attempts: 2 }), { deviceId: 'w794-test-device' });
  assert.notEqual(first.idempotencyKey, second.idempotencyKey, 'a scheduler retry must use a fresh idempotency key');

  // Runtime defaults: founder ceiling 8 incl. Lead, 1 Lead-only reserved seat.
  assert.deepEqual({ ...GLOBAL_SWARM_ADMISSION_RUNTIME_POLICY }, {
    maxGlobal: 8, hardMaxGlobal: 8, leadReserve: 1, reserveEligiblePriorities: ['lead'],
  });
  assert.equal(GLOBAL_SWARM_ADMISSION_DEFAULTS.maxGlobal, 8);

  // Retry delay is bounded and monotone (bounded backoff, never unbounded wait).
  assert.equal(swarmAdmissionRetryDelayMs(1), 1000);
  assert.equal(swarmAdmissionRetryDelayMs(2), 2000);
  assert.equal(swarmAdmissionRetryDelayMs(3), 4000);
  assert.equal(swarmAdmissionRetryDelayMs(100), 30000);
  assert.equal(swarmAdmissionRetryDelayMs(0), 1000);
  assert.ok(swarmAdmissionRetryDelayMs(10, { baseDelayMs: 50, maxDelayMs: 250 }) <= 250);

  // Explicit compat opt-out only; unknown modes fail closed (throw).
  assert.equal(resolveGlobalSwarmAdmissionMode('governed'), 'governed');
  assert.equal(resolveGlobalSwarmAdmissionMode('compat'), 'compat');
  assert.throws(() => resolveGlobalSwarmAdmissionMode('off'), /must be one of governed, compat/);
});

test('W794 worker: 7 internal leases admitted; 8th is deferred retryable with no innerWorker call; a release admits the next; all leases release on completion', async () => {
  const f = openAdmission();
  try {
    const { gate, deferrals } = makeGate(f.admission);
    const h = makeHarness(gate);
    let innerCalls = 0;
    const releases = [];
    const inner = async () => {
      innerCalls += 1;
      return await new Promise((resolve) => { releases.push(() => resolve({ status: 'completed' })); });
    };
    const runs = Array.from({ length: 8 }, (_, i) => row(`pr_w794_c${i}`));
    for (const r of runs) h.state.rows.set(r.id, r);

    const pending = runs.slice(0, 7).map((r) => h.worker(r, {}, inner));
    await waitFor(() => innerCalls === 7);
    assert.equal(f.admission.status().activeCount, 7);
    const snapshot = f.admission.status();
    assert.equal(snapshot.capacity.maxGlobal, 8);
    assert.equal(snapshot.capacity.leadReserve, 1);
    assert.equal(snapshot.capacity.normalCapacity, 7);
    assert.equal(snapshot.policy.reserveEligiblePriorities.includes('lead'), true);
    assert.equal(snapshot.policy.reserveEligiblePriorities.includes('critical'), false);
    assert.equal(snapshot.leases.every((l) => l.role === 'worker' && l.priority === 'normal'), true);
    assert.equal(JSON.stringify(snapshot).includes('fencingToken'), false, 'status is token-free');

    let deniedInnerCalls = 0;
    const denied = await h.worker(runs[7], {}, async () => { deniedInnerCalls += 1; return { status: 'completed' }; });
    assert.equal(deniedInnerCalls, 0, 'the 8th worker must not start model/network work');
    assert.equal(innerCalls, 7);
    assert.equal(denied.status, 'queued', 'deferred outcome is retryable, not failed');
    assert.equal(denied.code, 'swarm_admission/deferred');
    assert.equal(denied.swarmAdmission.admitted, false);
    assert.equal(denied.swarmAdmission.reasonCode, 'priority-reserve');
    assert.ok(Number.isInteger(denied.retryAfterMs) && denied.retryAfterMs >= 1 && denied.retryAfterMs <= 30000);
    assert.deepEqual(deferrals, [{ id: runs[7].id, delayMs: denied.retryAfterMs }]);
    assert.equal(f.admission.status().activeCount, 7, 'a denied attempt holds no lease');
    assert.equal(f.admission.auditCounts().acquire, 7);
    assert.ok(f.admission.auditCounts().reject >= 1);
    assert.ok(h.events.some(([name, id, label, text]) => name === 'pushStep' && id === runs[7].id && label === 'Swarm admission' && text.includes('retry in')));

    // Release one held worker: the lease returns and the deferred run is admitted.
    releases.shift()();
    await waitFor(() => f.admission.status().activeCount === 6);
    const retryRun = { ...runs[7], attempts: 2 };
    h.state.rows.set(retryRun.id, retryRun);
    const retryPromise = h.worker(retryRun, {}, inner);
    await waitFor(() => innerCalls === 8);
    assert.equal(f.admission.status().activeCount, 7);
    while (releases.length) releases.shift()();
    await Promise.all([...pending, retryPromise]);
    await waitFor(() => f.admission.status().activeCount === 0);
    assert.equal(f.admission.status().activeCount, 0, 'every admitted lease is released on completion');
    assert.equal(f.admission.getLease(snapshot.leases[0].leaseId).state, 'released');
    assert.equal(f.admission.status().leases.length, 0);
  } finally { f.close(); }
});

test('W794 worker: an explicitly acquired Lead lease takes the reserved seat (total 8); the next internal worker is denied capacity and admitted after a slot frees', async () => {
  const f = openAdmission();
  try {
    const { gate } = makeGate(f.admission);
    const h = makeHarness(gate);
    const internal = [];
    for (let i = 0; i < 7; i += 1) {
      const r = row(`pr_w794_fill${i}`);
      h.state.rows.set(r.id, r);
      const d = f.admission.acquire(buildPromptRunSwarmAdmissionRequest(r, { deviceId: 'w794-test-device' }));
      assert.equal(d.admitted, true, JSON.stringify(d));
      internal.push(d.lease);
    }
    const lead = f.admission.acquire({
      agentId: 'lead-orchestrator-w794', deviceId: 'w794-lead-device',
      role: 'lead-orchestrator', priority: 'lead', taskId: 'task-w794-lead',
    });
    assert.equal(lead.admitted, true, JSON.stringify(lead));
    assert.equal(f.admission.status().activeCount, 8);
    assert.equal(f.admission.status().capacity.reservedSeatsInUse, 1);

    let calls = 0;
    const run8 = row('pr_w794_take8');
    h.state.rows.set(run8.id, run8);
    const denied = await h.worker(run8, {}, async () => { calls += 1; return { status: 'completed' }; });
    assert.equal(calls, 0);
    assert.equal(denied.status, 'queued');
    assert.equal(denied.swarmAdmission.reasonCode, 'capacity');

    // Free one internal lease; the same deferred worker is admitted next time.
    const freed = f.admission.release({
      leaseId: internal[0].leaseId, fencingToken: internal[0].fencingToken, agentId: internal[0].agentId,
    });
    assert.equal(freed.released, true);
    const retried = { ...run8, attempts: 2 };
    h.state.rows.set(retried.id, retried);
    let activeAtInner = 0;
    const result = await h.worker(retried, {}, async () => { calls += 1; activeAtInner = f.admission.status().activeCount; return { status: 'completed' }; });
    assert.equal(calls, 1);
    assert.equal(activeAtInner, 8, 'Lead + 7 internal workers reach the maxGlobal ceiling while the worker runs');
    assert.deepEqual(result, { status: 'completed' });
    assert.equal(f.admission.status().activeCount, 7, 'the admitted worker released its lease: 6 internal + lead remain');
    for (const lease of internal.slice(1)) {
      f.admission.release({ leaseId: lease.leaseId, fencingToken: lease.fencingToken, agentId: lease.agentId });
    }
    f.admission.release({ leaseId: lead.lease.leaseId, fencingToken: lead.lease.fencingToken, agentId: lead.lease.agentId });
    assert.equal(f.admission.status().activeCount, 0);
  } finally { f.close(); }
});

test('W794 lead-first: a pre-acquired Lead lease still leaves all 7 normal seats for internal workers (total 8)', async () => {
  const f = openAdmission();
  try {
    const lead = f.admission.acquire({
      agentId: 'lead-orchestrator-w794-first', deviceId: 'w794-lead-device',
      role: 'lead-orchestrator', priority: 'lead',
    });
    assert.equal(lead.admitted, true, JSON.stringify(lead));
    const handles = [];
    for (let i = 0; i < 7; i += 1) {
      const r = row(`pr_w794_leadfirst${i}`);
      const d = f.admission.acquire(buildPromptRunSwarmAdmissionRequest(r, { deviceId: 'w794-test-device' }));
      assert.equal(d.admitted, true, `internal worker ${i} must be admitted while Lead holds its reserved seat: ${JSON.stringify(d)}`);
      handles.push(d.lease);
    }
    assert.equal(f.admission.status().activeCount, 8);
    assert.equal(f.admission.status().capacity.reservedSeatsInUse, 1);
    assert.ok(handles.every((h) => h.priority === 'normal' && h.role === 'worker'));

    const { gate } = makeGate(f.admission);
    const h = makeHarness(gate);
    const extra = row('pr_w794_leadfirst_extra');
    h.state.rows.set(extra.id, extra);
    let calls = 0;
    const denied = await h.worker(extra, {}, async () => { calls += 1; return { status: 'completed' }; });
    assert.equal(calls, 0);
    assert.equal(denied.status, 'queued');
    assert.equal(denied.swarmAdmission.reasonCode, 'capacity');
    assert.equal(f.admission.status().activeCount, 8);
    for (const lease of handles) f.admission.release({ leaseId: lease.leaseId, fencingToken: lease.fencingToken, agentId: lease.agentId });
    assert.equal(f.admission.status().activeCount, 1, 'only the Lead lease remains');
    f.admission.release({ leaseId: lead.lease.leaseId, fencingToken: lead.lease.fencingToken, agentId: lead.lease.agentId });
    assert.equal(f.admission.status().activeCount, 0);
  } finally { f.close(); }
});

test('W794 worker: a long-running innerWorker keeps its lease alive via periodic fenced renewal past the TTL, then releases it', async () => {
  const f = openAdmission({ defaultTtlMs: 400, maxTtlMs: 2000 });
  try {
    const { gate } = makeGate(f.admission);
    assert.ok(gate.renewEveryMs < 400, 'default renew cadence must precede the TTL');
    const h = makeHarness(gate);
    const run = row('pr_w794_renew');
    h.state.rows.set(run.id, run);
    let innerStarted;
    const started = new Promise((resolve) => { innerStarted = resolve; });
    let finishInner;
    const innerDone = new Promise((resolve) => { finishInner = resolve; });
    let innerCalls = 0;
    const pending = h.worker(run, {}, async () => {
      innerCalls += 1;
      innerStarted();
      await innerDone;
      return { status: 'completed' };
    });
    await started;
    await waitFor(() => f.admission.status().activeCount === 1);
    const first = f.admission.status();
    const leaseId = first.leases[0].leaseId;
    const initialExpiry = first.leases[0].expiresAt;
    await sleep(560); // well beyond the original 400ms TTL
    const during = f.admission.status();
    assert.equal(during.activeCount, 1, 'the lease must survive while the innerWorker is still running');
    assert.ok(during.leases[0].expiresAt > initialExpiry, 'renew extended expiresAt');
    assert.ok(during.leases[0].heartbeatAt >= first.leases[0].heartbeatAt);
    assert.ok(f.admission.auditCounts().renew >= 1);
    assert.equal(innerCalls, 1);
    finishInner();
    assert.deepEqual(await pending, { status: 'completed' });
    assert.equal(f.admission.status().activeCount, 0);
    assert.equal(f.admission.getLease(leaseId).state, 'released');
  } finally { f.close(); }
});

test('W794 worker: an owner revoke stops renewal; the stale holder cannot renew or release and the outcome is not masked', async () => {
  const f = openAdmission({ defaultTtlMs: 120, maxTtlMs: 1000 });
  try {
    const { gate } = makeGate(f.admission);
    const h = makeHarness(gate);
    const run = row('pr_w794_revoked');
    h.state.rows.set(run.id, run);
    let finishInner;
    const innerDone = new Promise((resolve) => { finishInner = resolve; });
    let started;
    const startedP = new Promise((resolve) => { started = resolve; });
    const pending = h.worker(run, {}, async () => {
      started();
      await innerDone;
      return { status: 'completed' };
    });
    await startedP;
    await waitFor(() => f.admission.status().activeCount === 1);
    const leaseId = f.admission.status().leases[0].leaseId;
    const revoked = f.admission.revoke(leaseId, { reason: 'w794 test owner revoke' });
    assert.equal(revoked.revoked, true);
    assert.equal(f.admission.status().activeCount, 0);
    // Wait for at least one renewal tick to be refused by the revoked lease.
    await waitFor(() => f.admission.listAuditEvents({ limit: 10 }).some((e) => e.type === 'reject' && e.reasonCode === 'revoked'));
    finishInner();
    const outcome = await pending;
    assert.deepEqual(outcome, { status: 'completed' });
    assert.equal(f.admission.status().activeCount, 0);
    assert.equal(f.admission.getLease(leaseId).state, 'revoked', 'a stale holder cannot release a revoked lease');
    assert.ok(h.events.some(([name, , label, text]) => name === 'pushStep' && label === 'Swarm admission' && text.includes('renewal refused')));
  } finally { f.close(); }
});

test('W794 worker: a thrown innerWorker still releases the fenced lease and rethrows; the next attempt is admitted', async () => {
  const f = openAdmission();
  try {
    const { gate } = makeGate(f.admission);
    const h = makeHarness(gate);
    const run = row('pr_w794_throw');
    h.state.rows.set(run.id, run);
    await assert.rejects(h.worker(run, {}, async () => { throw new Error('inner worker exploded'); }), /inner worker exploded/);
    assert.equal(f.admission.status().activeCount, 0, 'finally released the lease after the throw');
    assert.ok(f.admission.auditCounts().release >= 1);
    let calls = 0;
    const retry = { ...run, attempts: 2 };
    h.state.rows.set(retry.id, retry);
    const outcome = await h.worker(retry, {}, async () => { calls += 1; return { status: 'completed' }; });
    assert.equal(calls, 1);
    assert.deepEqual(outcome, { status: 'completed' });
    assert.equal(f.admission.status().activeCount, 0);
  } finally { f.close(); }
});

test('W794 expiry/crash reclaim: after TTL an abandoned lease expires; a retry with a fresh token is admitted and the old token is refused', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'w794-expire-'));
  tempDirs.push(dir);
  const db = new DatabaseSync(join(dir, 'expiry.db'));
  let now = 5_000_000;
  try {
    const admission = createGlobalSwarmAdmission({
      db, now: () => now, maxGlobal: 8, hardMaxGlobal: 8, leadReserve: 1,
      reserveEligiblePriorities: ['lead'], defaultTtlMs: 100, maxTtlMs: 500,
    });
    const run = row('pr_w794_crash');
    const firstRequest = buildPromptRunSwarmAdmissionRequest(run, { deviceId: 'w794-test-device' });
    const first = admission.acquire(firstRequest);
    assert.equal(first.admitted, true);
    const firstToken = first.lease.fencingToken;
    now += 101; // the process would be dead here: no release, no renew
    const replay = admission.acquire(firstRequest);
    assert.equal(replay.admitted, false, 'same idempotency key never creates a second lease');
    assert.equal(replay.reasonCode, 'expired');
    const retry = admission.acquire({ ...firstRequest, idempotencyKey: 'prompt-dispatch:pr_w794_crash:2' });
    assert.equal(retry.admitted, true, JSON.stringify(retry));
    assert.ok(retry.lease.fencingToken > firstToken, 'reclaim uses a fresh monotonic fencing token');
    assert.notEqual(retry.lease.leaseId, first.lease.leaseId);
    assert.equal(admission.status().activeCount, 1, 'never more than one active lease');
    assert.equal(admission.verifyLease({ leaseId: retry.lease.leaseId, fencingToken: firstToken }).reasonCode, 'stale-fencing-token');
    assert.equal(admission.renew({ leaseId: first.lease.leaseId, fencingToken: firstToken }).reasonCode, 'expired');
    assert.equal(admission.release({ leaseId: first.lease.leaseId, fencingToken: firstToken }).reasonCode, 'expired');
    assert.equal(admission.verifyLease({ leaseId: retry.lease.leaseId, fencingToken: retry.lease.fencingToken }).valid, true);
    assert.equal(admission.release({ leaseId: retry.lease.leaseId, fencingToken: retry.lease.fencingToken }).released, true);
  } finally { try { db.close(); } catch { /* already closed */ } }
});

test('W794 nested child helper: carries the parent lease id, is counted toward the cap and depth, and is refused at max-depth / capacity', () => {
  const f = openAdmission({ maxGlobal: 4, hardMaxGlobal: 4, leadReserve: 0, maxDepth: 2 });
  try {
    const admission = f.admission;
    const parent = admission.acquire({ agentId: 'agent-parent', deviceId: 'w794-test-device', role: 'worker', priority: 'normal' });
    assert.equal(parent.admitted, true);
    const parentLease = parent.lease;
    assert.throws(() => createNestedSwarmChildRequest(null, { agentId: 'x', deviceId: 'd' }), /parent lease handle/);
    assert.throws(() => createNestedSwarmChildRequest(parentLease, { agentId: 'x', deviceId: 'd', depth: 1 }), /server-derived/);
    const childRequest = createNestedSwarmChildRequest(parentLease, { agentId: 'agent-child', deviceId: 'w794-test-device', role: 'worker', priority: 'normal' });
    assert.equal(childRequest.parentLeaseId, parentLease.leaseId);
    assert.equal(Object.prototype.hasOwnProperty.call(childRequest, 'parentId'), false, 'parentId is server-derived from the parent row');
    const child = admission.acquire(childRequest);
    assert.equal(child.admitted, true, JSON.stringify(child));
    assert.equal(child.lease.depth, 1);
    assert.equal(child.lease.parentLeaseId, parentLease.leaseId);
    assert.equal(child.lease.parentId, 'agent-parent');
    assert.equal(admission.status().activeCount, 2, 'parent + child count toward the same cap');

    const grandchild = admission.acquire(createNestedSwarmChildRequest(child.lease, { agentId: 'agent-grandchild', deviceId: 'w794-test-device' }));
    assert.equal(grandchild.admitted, true);
    assert.equal(grandchild.lease.depth, 2);
    const tooDeep = admission.acquire(createNestedSwarmChildRequest(grandchild.lease, { agentId: 'agent-too-deep', deviceId: 'w794-test-device' }));
    assert.equal(tooDeep.admitted, false);
    assert.equal(tooDeep.reasonCode, 'max-depth');

    const orphan = admission.acquire({ agentId: 'agent-orphan', deviceId: 'w794-test-device', parentLeaseId: 'does-not-exist' });
    assert.equal(orphan.reasonCode, 'parent-invalid');

    const extra = admission.acquire({ agentId: 'agent-extra-root', deviceId: 'w794-test-device' });
    assert.equal(extra.admitted, true, '4th active lease fills maxGlobal');
    const capped = admission.acquire(createNestedSwarmChildRequest(parentLease, { agentId: 'agent-child-capped', deviceId: 'w794-test-device' }));
    assert.equal(capped.admitted, false);
    assert.equal(capped.reasonCode, 'capacity');

    const released = admission.release({ leaseId: parentLease.leaseId, fencingToken: parentLease.fencingToken, agentId: parentLease.agentId });
    assert.equal(released.released, true);
    assert.equal(released.cascaded.length, 2, 'parent release cascades to child and grandchild');
    assert.equal(admission.status().activeCount, 1, 'only the unrelated extra root remains');
    const afterParentGone = admission.acquire(createNestedSwarmChildRequest(parentLease, { agentId: 'agent-child-after', deviceId: 'w794-test-device' }));
    assert.equal(afterParentGone.reasonCode, 'parent-invalid');
  } finally { f.close(); }
});

test('W794 withNestedSwarmChildLease runs with a fenced child lease and releases it on success and throw', async () => {
  const f = openAdmission({ maxGlobal: 5, hardMaxGlobal: 5, leadReserve: 0, maxDepth: 3 });
  try {
    const admission = f.admission;
    const parent = admission.acquire({ agentId: 'agent-parent-helper', deviceId: 'w794-test-device' }).lease;
    let seen = null;
    const result = await withNestedSwarmChildLease(admission, parent, { agentId: 'agent-child-helper', deviceId: 'w794-test-device' }, async (childLease) => {
      seen = childLease;
      assert.equal(childLease.depth, 1);
      assert.equal(childLease.parentLeaseId, parent.leaseId);
      assert.equal(admission.status().activeCount, 2);
      return { ok: true };
    });
    assert.equal(result.admitted, true);
    assert.equal(result.ran, true);
    assert.deepEqual(result.result, { ok: true });
    assert.ok(seen && seen.leaseId);
    assert.equal(admission.status().activeCount, 1, 'only the parent stays active after the child completes');

    let throwSeenLeaseId = null;
    await assert.rejects(
      withNestedSwarmChildLease(admission, parent, { agentId: 'agent-child-throwing', deviceId: 'w794-test-device' }, async (childLease) => {
        throwSeenLeaseId = childLease.leaseId;
        throw new Error('child worker exploded');
      }),
      /child worker exploded/,
    );
    assert.ok(throwSeenLeaseId);
    assert.equal(admission.getLease(throwSeenLeaseId).state, 'released', 'the child lease is released in the throw path');
    assert.equal(admission.status().activeCount, 1);

    const noParent = await withNestedSwarmChildLease(admission, { leaseId: 'missing', agentId: 'x', fencingToken: 1 }, { agentId: 'agent-orphan-helper', deviceId: 'w794-test-device' }, async () => ({ ran: true }));
    assert.equal(noParent.admitted, false);
    assert.equal(noParent.ran, false);
    assert.equal(noParent.decision.reasonCode, 'parent-invalid');
  } finally { f.close(); }
});

test('W794 gates run before admission: pause/stop blockers, watchdog escalation and a policy claim deny never acquire a lease', async () => {
  const f = openAdmission();
  try {
    const { gate } = makeGate(f.admission);
    // 1) queue blockers (pause/stop/policy hold helpers) short-circuit before admission.
    const blocked = makeHarness(gate, { blockers: [{ code: 'goal_paused', message: 'goal is paused' }] });
    const bRun = row('pr_w794_blocked');
    blocked.state.rows.set(bRun.id, bRun);
    let blockedInner = 0;
    const blockedOutcome = await blocked.worker(bRun, {}, async () => { blockedInner += 1; return { status: 'completed' }; });
    assert.equal(blockedInner, 0);
    assert.equal(blockedOutcome.status, 'waiting');
    assert.equal(f.admission.auditCounts().acquire, 0);

    // 2) watchdog escalation blocks before admission.
    const watchdog = makeHarness(gate, {
      runtime: { watchdogAdmissionDecision: () => ({ blocked: true, code: 'watchdog/stalled', reason: 'no progress' }) },
    });
    const wRun = row('pr_w794_watchdog');
    watchdog.state.rows.set(wRun.id, wRun);
    const wOutcome = await watchdog.worker(wRun, {}, async () => { throw new Error('must not run'); });
    assert.equal(wOutcome.code, 'v7/watchdog-escalation');
    assert.equal(f.admission.auditCounts().acquire, 0);

    // 3) claim-time execution policy deny blocks before admission.
    const policyDeny = makeHarness(gate, {
      boundaryFacadeOn: true,
      boundary: {
        claimPrompt: () => ({ allowed: false, decision: 'deny', code: 'execution_policy/denied', reasons: [{ message: 'policy denies' }] }),
      },
    });
    const pRun = row('pr_w794_policy');
    policyDeny.state.rows.set(pRun.id, pRun);
    const pOutcome = await policyDeny.worker(pRun, {}, async () => { throw new Error('must not run'); });
    assert.equal(pOutcome.status, 'blocked');
    assert.equal(pOutcome.code, 'execution_policy/denied');
    assert.equal(f.admission.auditCounts().acquire, 0);
    assert.equal(f.admission.status().activeCount, 0);
  } finally { f.close(); }
});

test('W794 a capacity denial releases the existing spending/policy reservation without starting innerWorker', async () => {
  const f = openAdmission({ maxGlobal: 1, hardMaxGlobal: 1, leadReserve: 0, maxDepth: 4 });
  try {
    const { gate } = makeGate(f.admission);
    const h = makeHarness(gate, { boundaryFacadeOn: true, unifiedSpendingOn: true });
    const calls = [];
    h.live.boundary = {
      claimPrompt: () => ({ allowed: true, spending: { allowed: true } }),
      authorizePromptDispatch: () => ({ allowed: true }),
      releasePromptClaim: (...args) => calls.push(['releasePromptClaim', ...args]),
    };
    h.live.spending = { releasePromptDispatch: (...args) => calls.push(['releasePromptDispatch', ...args]) };
    h.live.runtime = { observePromptRun() {}, watchdogAdmissionDecision: () => null };
    const occupied = f.admission.acquire({ agentId: 'occupied-agent', deviceId: 'w794-test-device', role: 'worker', priority: 'normal' });
    assert.equal(occupied.admitted, true);
    const run = row('pr_w794_reserved');
    h.state.rows.set(run.id, run);
    let innerCalls = 0;
    const outcome = await h.worker(run, {}, async () => { innerCalls += 1; return { status: 'completed' }; });
    assert.equal(innerCalls, 0);
    assert.equal(outcome.status, 'queued');
    assert.equal(outcome.swarmAdmission.reasonCode, 'capacity');
    assert.equal(calls.length, 1);
    assert.equal(calls[0][0], 'releasePromptClaim');
    assert.equal(calls[0][1], run.id);
    assert.ok(String(calls[0][2].reason).includes('swarm admission deferred'));
    assert.ok(h.events.some(([name]) => name === 'spendingMutated'));
    assert.equal(f.admission.status().activeCount, 1, 'only the pre-existing occupied lease remains');
  } finally { f.close(); }
});

test('W794 source audit: ONE scheduler seam; every wrapper delegates through goalAwarePromptWorker; sanitize strips tokens', () => {
  const app = readSource('app.js');
  // APPJS-EXTRACTION-5: the central auth gate body moved to requestAuthGate.js.
  const gateSource = readSource('requestAuthGate.js');
  const worker = readSource('goalPromptWorker.js');
  assert.equal((app.match(/new DurablePromptScheduler\(/g) ?? []).length, 1, 'one prompt scheduler');
  assert.equal((app.match(/goalPromptWorker = createGoalPromptWorker\(/g) ?? []).length, 1, 'one goal-aware worker');
  assert.equal((app.match(/worker: \(run, ctx\) => goalAwarePromptWorker\(run, ctx, promptWorker\)/g) ?? []).length, 1);
  for (const wrap of [
    'scheduler.worker = scheduleExecutor.wrapWorker(scheduler.worker);',
    'scheduler.worker = nightShiftExecutor.wrapWorker(scheduler.worker);',
    'scheduler.worker = v7StopControl.wrapPromptWorker(scheduler.worker);',
  ]) assert.ok(app.includes(wrap), `wrapper present: ${wrap}`);
  // The deferred admission outcome must be a queued/retryable status, never failed/blocked.
  assert.ok(worker.includes("status: 'queued'"));
  assert.ok(worker.includes('swarm_admission/deferred'));
  assert.ok(worker.includes('swarmGate.admission.acquire('));
  assert.ok(worker.includes('swarmGate.admission.renew('));
  assert.ok(worker.includes('releaseSwarmLease();'));

  const safe = sanitizeSwarmAdmissionLease({
    leaseId: 'l1', agentId: 'a1', fencingToken: 99, idempotencyKey: 'k1',
    requestFingerprint: 'fp', role: 'worker', state: 'active',
  });
  assert.deepEqual(safe, { leaseId: 'l1', agentId: 'a1', role: 'worker', state: 'active' });
  assert.equal(JSON.stringify(safe).includes('fencingToken'), false);
  assert.equal(JSON.stringify(safe).includes('idempotencyKey'), false);

  // Governed is the default and compat is the only documented opt-out in app.js.
  const modeLine = app.split('\n').find((line) => line.includes("const v7GlobalSwarmAdmissionMode = resolveGlobalSwarmAdmissionMode"));
  assert.ok(modeLine, 'app.js resolves the admission mode at createApp');
  assert.ok(gateSource.includes("if (path === '/api/v1/v7/swarm/admission' || path.startsWith('/api/v1/v7/swarm/admission/'))"));
  assert.ok(app.includes('registerGlobalSwarmAdmissionRoutes(app, {'));
});
