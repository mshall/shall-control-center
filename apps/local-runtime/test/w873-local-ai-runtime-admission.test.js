// W873 — local-AI runtime admission coordinator tests (P0 Wave A G1).
//
// Deterministic, inference-free, offline. Fake clock + synthetic telemetry +
// synthetic quality evidence only. No model call, no socket, no network, no
// timers, no DB, no provider/credential access.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import {
  createLocalAIRuntimeAdmission,
  LOCAL_AI_RUNTIME_ADMISSION_DECISIONS,
  LOCAL_AI_RUNTIME_ADMISSION_MODES,
  LOCAL_AI_RUNTIME_ADMISSION_VERSION,
  LOCAL_AI_RUNTIME_REASON_CODES as RC,
  LOCAL_AI_RUNTIME_ADMISSION_RETRY_DEFAULTS,
} from '../src/localAIRuntimeAdmission.js';
import {
  DEVICE_B_W818_STRICT_QUALITY_EVIDENCE,
  DEVICE_B_W818_STRICT_QUALITY_OBSERVATIONS,
  evaluateLocalModelQuality,
} from '../../../packages/shall-product/src/localModelQualityLedger.js';
import { LOCAL_MODEL_POOL_LIMITATIONS } from '../../../packages/shall-product/src/localModelPoolController.js';

const GIB = 1024 ** 3;
const T0 = 1_800_000_000_000;
const W818_NOW = DEVICE_B_W818_STRICT_QUALITY_EVIDENCE.recordedAt + 60 * 60 * 1000;
const QWEN_DIGEST = DEVICE_B_W818_STRICT_QUALITY_EVIDENCE.modelDigest;
const QWEN_ID = 'qwen2.5:0.5b';
const QWEN_WEIGHTS = 407882176;

const readSource = (name) => readFileSync(fileURLToPath(new URL(`../src/${name}`, import.meta.url)), 'utf8');

function deviceB(overrides = {}) {
  return {
    id: 'device-b',
    architecture: 'x64',
    totalMemoryBytes: 16 * GIB,
    availableMemoryBytes: 6 * GIB,
    cpuCount: 12,
    loadAverage1m: 2.4,
    ci: { running: 0, pending: 0 },
    thermal: 'nominal',
    power: { onAc: true },
    ...overrides,
  };
}

function deviceA(overrides = {}) {
  return {
    id: 'device-a',
    architecture: 'arm64',
    totalMemoryBytes: 64 * GIB,
    availableMemoryBytes: 32 * GIB,
    cpuCount: 18,
    loadAverage1m: 2.0,
    thermal: 'nominal',
    power: { onAc: true },
    kiorly: { active: false, priority: 'normal', loadPerCore: null },
    ...overrides,
  };
}

function measured(deviceId = 'device-b', maxConcurrent = 4, testedLevels = [1, 2, 3, 4]) {
  return {
    maxConcurrent,
    testedLevels,
    deviceId,
    modelId: QWEN_ID,
    contextTokensPerSlot: 2048,
  };
}

const QWEN = Object.freeze({
  id: QWEN_ID,
  digest: QWEN_DIGEST,
  weightsBytes: QWEN_WEIGHTS,
  contextTokensPerSlot: 2048,
  measuredParallelism: measured('device-b', 4, [1, 2, 3, 4]),
});

const QWEN_A = Object.freeze({
  ...QWEN,
  measuredParallelism: measured('device-a', 1, [1]),
});

const QUALIFIED_TASK_CLASSES = ['repo_summary', 'docs_prep', 'review_prep', 'structured_extraction', 'codegen', 'tool_driving'];

// Synthetic trusted report (compact form) — explicit `trusted: true`, exact
// model id + digest. Used only to exercise the allowed path.
const QUALIFIED_REPORT = Object.freeze({
  trusted: true,
  modelId: QWEN_ID,
  modelDigest: QWEN_DIGEST,
  qualifiedTaskClasses: QUALIFIED_TASK_CLASSES,
  qualifiedQualityTiers: ['low', 'standard', 'high'],
});

const policyFor = (slots, { concurrency = {}, broker = {} } = {}) => ({
  concurrency: { maxSlots: slots, ...concurrency },
  broker: { maxSlots: slots, ...broker },
});

function makeEnv(options = {}) {
  const {
    now = T0,
    model = QWEN,
    qualityReport = QUALIFIED_REPORT,
    qualitySource,
    qualityEvidence,
    qualityPolicy,
    slots = 2,
    policy,
    leaseTtlMs = 1000,
    maxLeaseTtlMs = 10000,
    maxAttempts,
    device = deviceB(),
    observedAtOffset = -1000,
    dropObservedAt = false,
    telemetrySnapshot,
  } = options;
  const clock = { now };
  const state = { device };
  const snapshot = () => {
    const snap = { ...state.device };
    if (!dropObservedAt) snap.observedAt = clock.now + observedAtOffset;
    return snap;
  };
  const admission = createLocalAIRuntimeAdmission({
    now: () => clock.now,
    telemetrySnapshot: telemetrySnapshot ?? snapshot,
    model,
    ...(qualityReport !== null ? { qualityReport } : {}),
    ...(qualitySource !== undefined ? { qualitySource } : {}),
    ...(qualityEvidence !== undefined ? { qualityEvidence } : {}),
    ...(qualityPolicy !== undefined ? { qualityPolicy } : {}),
    slots,
    ...(policy !== undefined ? { policy } : {}),
    leaseTtlMs,
    maxLeaseTtlMs,
    ...(maxAttempts !== undefined ? { maxAttempts } : {}),
  });
  return { admission, clock, state };
}

function strictObservations({
  taskClasses = ['repo_summary'],
  passed = 16,
  total = 16,
  recordedAt = T0 - 1000,
  strict = true,
  modelId = QWEN_ID,
  modelDigest = QWEN_DIGEST,
  harnessVersion = 'w873-synthetic-strict-v1',
  baseline = 'synthetic-fixture',
} = {}) {
  return taskClasses.map((taskClass) => ({
    id: `w873-${taskClass}-${passed}-${total}`,
    modelId,
    modelDigest,
    taskClass,
    passed,
    total,
    strict,
    harnessVersion,
    baseline,
    recordedAt,
  }));
}

// ---------------------------------------------------------------------------
// Static boundary / purity
// ---------------------------------------------------------------------------

test('W873 static: coordinator is composition only — no timers, ambient clock, randomness, network or spawning', () => {
  const source = readSource('localAIRuntimeAdmission.js');
  assert.match(source, /export function createLocalAIRuntimeAdmission\(options = \{\}\) \{/);
  for (const name of ['acquire', 'renew', 'release', 'complete', 'cancel', 'snapshot']) {
    assert.match(source, new RegExp(`\\b${name}\\b`), `coordinator exposes ${name}`);
  }
  assert.doesNotMatch(source, /\bsetInterval\s*\(/, 'no interval timer');
  assert.doesNotMatch(source, /\bsetTimeout\s*\(/, 'no timeout timer');
  assert.doesNotMatch(source, /\bDate\.now\s*\(/, 'no ambient clock read');
  assert.doesNotMatch(source, /\bnew\s+Date\s*\(/, 'no ambient Date');
  assert.doesNotMatch(source, /\bMath\.random\s*\(/, 'no randomness');
  assert.doesNotMatch(source, /\bfetch\s*\(/, 'no network fetch');
  assert.doesNotMatch(source, /child_process|node:fs|node:net|node:http|node:https|node:dgram/, 'no filesystem/network/spawn');
  assert.doesNotMatch(source, /from\s+['"][^'"]*app\.js['"]/, 'must not import app.js');
  const imports = source.split('\n').filter((line) => /^import\s/.test(line));
  assert.ok(imports.length >= 1);
  // Every module import must stay inside the pure shall-product planners.
  for (const line of imports) {
    if (line.includes("from '")) {
      assert.match(line, /from '\.\.\/\.\.\/\.\.\/packages\/shall-product\/src\/(localModelPoolController|localModelQualityLedger|localModelConcurrencyPolicy)\.js';/);
    }
  }
  assert.deepEqual([...LOCAL_AI_RUNTIME_ADMISSION_MODES], ['governed', 'off']);
  assert.deepEqual([...LOCAL_AI_RUNTIME_ADMISSION_DECISIONS], ['allowed', 'queued', 'deferred', 'blocked']);
  assert.equal(LOCAL_AI_RUNTIME_ADMISSION_VERSION, 1);
  assert.ok(LOCAL_MODEL_POOL_LIMITATIONS.length > 0);
});

test('W873 static: constructor validates clock/model/policy/slots and fails closed on misconfiguration', () => {
  assert.throws(() => createLocalAIRuntimeAdmission({ telemetrySnapshot: deviceB() }), /injected now\(\) clock/);
  assert.throws(() => createLocalAIRuntimeAdmission({ now: 'later', telemetrySnapshot: deviceB() }), /injected now\(\) clock/);
  const base = { now: () => T0, telemetrySnapshot: deviceB() };
  // A clock that later returns a non-finite value fails closed per call.
  const badClock = createLocalAIRuntimeAdmission({ ...base, now: () => Number.NaN });
  const badDecision = badClock.acquire({ runId: 'run-bad-clock', taskClass: 'repo_summary' });
  assert.equal(badDecision.decision, 'blocked');
  assert.equal(badDecision.reasonCode, RC.ADMISSION_ERROR);
  assert.equal(badDecision.detail, 'clock_error');
  assert.throws(() => createLocalAIRuntimeAdmission({ ...base, leaseTtlMs: 0 }), /leaseTtlMs/);
  assert.throws(() => createLocalAIRuntimeAdmission({ ...base, leaseTtlMs: 2000, maxLeaseTtlMs: 1000 }), /maxLeaseTtlMs/);
  assert.throws(() => createLocalAIRuntimeAdmission({ ...base, slots: 5 }), /at most 4|0\.\.4/);
  assert.throws(() => createLocalAIRuntimeAdmission({ ...base, slots: 2, policy: { concurrency: { maxSlots: 99 } } }), /invalid local-model pool policy/);
  assert.throws(() => createLocalAIRuntimeAdmission({ ...base, qualitySource: 'nope' }), /qualitySource/);
});

// ---------------------------------------------------------------------------
// Allowed path, idempotency, completion
// ---------------------------------------------------------------------------

test('W873 allowed: acquire returns a fenced local lease; replay is idempotent and does not consume a slot', () => {
  const { admission } = makeEnv({ slots: 2 });
  const a1 = admission.acquire({ runId: 'run-1', taskClass: 'repo_summary' });
  assert.equal(a1.decision, 'allowed');
  assert.equal(a1.allowed, true);
  assert.equal(a1.reasonCode, RC.ALLOWED);
  assert.equal(a1.detail, 'lease_acquired');
  assert.equal(a1.quality.qualified, true);
  assert.equal(a1.quality.evidenceTrusted, true);
  assert.equal(a1.gate.slotsAllowed, 2);
  assert.equal(a1.gate.slotsUsed, 1);
  assert.equal(a1.lease.runId, 'run-1');
  assert.equal(a1.lease.slotId, 'local-slot-1');
  assert.equal(a1.lease.fencingToken, 1);
  assert.equal(a1.lease.attempt, 1);
  assert.equal(a1.lease.expiresAt, T0 + 1000);
  assert.equal(a1.lease.ttlMs, 1000);
  assert.equal(a1.lease.modelId, QWEN_ID);
  assert.equal(a1.lease.deviceId, 'device-b');
  assert.equal(a1.lease.taskClass, 'repo_summary');

  let snap = admission.snapshot();
  assert.equal(snap.counts.active, 1);
  assert.equal(snap.pools.length, 1);
  assert.equal(snap.pools[0].activeLeases.length, 1);
  assert.deepEqual(snap.pools[0].fencingWatermarks, { 'run-1': 1 });

  const replay = admission.acquire({ runId: 'run-1', taskClass: 'repo_summary' });
  assert.equal(replay.decision, 'allowed');
  assert.equal(replay.detail, 'lease_replayed');
  assert.equal(replay.idempotentReplay, true);
  assert.equal(replay.lease.leaseId, a1.lease.leaseId);
  assert.equal(replay.lease.fencingToken, a1.lease.fencingToken);
  assert.equal(replay.lease.attempt, a1.lease.attempt);
  assert.equal(replay.lease.expiresAt, a1.lease.expiresAt);
  assert.equal(replay.gate.slotsUsed, 1);
  snap = admission.snapshot();
  assert.equal(snap.counts.active, 1);
  assert.equal(snap.pools[0].activeLeases.length, 1);

  // A second distinct request takes the second slot, never the same one.
  const other = admission.acquire({ runId: 'run-2', taskClass: 'docs_prep' });
  assert.equal(other.decision, 'allowed');
  assert.equal(other.lease.slotId, 'local-slot-2');
  assert.equal(other.gate.slotsUsed, 2);

  const done = admission.complete({ runId: 'run-1', lease: a1.lease, outcome: 'succeeded' });
  assert.equal(done.decision, 'allowed');
  assert.equal(done.reasonCode, RC.COMPLETED);
  assert.equal(done.released, true);
  assert.equal(done.lease, null);
  assert.equal(done.releasedLease.leaseId, a1.lease.leaseId);
  snap = admission.snapshot();
  assert.equal(snap.counts.completed, 1);
  assert.equal(snap.counts.active, 1);
  assert.deepEqual(snap.pools[0].activeLeases.map((lease) => lease.runId), ['run-2']);

  // A terminal request id is single-use: no silent re-lease.
  const again = admission.acquire({ runId: 'run-1', taskClass: 'repo_summary' });
  assert.equal(again.decision, 'blocked');
  assert.equal(again.reasonCode, RC.REQUEST_TERMINAL);
  assert.equal(again.detail, 'request_completed');
  assert.equal(again.lease, null);
});

test('W873 allowed: dispatching a different request shape under a live runId is rejected, not remapped', () => {
  const { admission } = makeEnv({ slots: 2 });
  const first = admission.acquire({ runId: 'run-1', taskClass: 'repo_summary' });
  assert.equal(first.decision, 'allowed');
  const mismatch = admission.acquire({ runId: 'run-1', taskClass: 'codegen' });
  assert.equal(mismatch.decision, 'blocked');
  assert.equal(mismatch.reasonCode, RC.REQUEST_INVALID);
  assert.equal(mismatch.detail, 'run_id_reused_with_different_request');
  const prio = admission.acquire({ runId: 'run-1', taskClass: 'repo_summary', priority: 55 });
  assert.equal(prio.decision, 'blocked');
  assert.equal(prio.detail, 'run_id_reused_with_different_request');
  // The original lease is untouched by the rejected replays.
  const snap = admission.snapshot();
  assert.equal(snap.pools[0].activeLeases.length, 1);
  assert.equal(snap.pools[0].activeLeases[0].runId, 'run-1');
});

// ---------------------------------------------------------------------------
// Capacity / slots / fairness
// ---------------------------------------------------------------------------

test('W873 capacity: slot caps 1..4 are never oversubscribed; overflow is queued and freed capacity admits a waiter', () => {
  for (const cap of [1, 2, 3, 4]) {
    const { admission } = makeEnv({ slots: cap, policy: policyFor(cap) });
    const granted = [];
    for (let i = 1; i <= cap; i += 1) {
      const decision = admission.acquire({ runId: `run-${i}`, taskClass: 'repo_summary' });
      assert.equal(decision.decision, 'allowed', `cap ${cap} run-${i}`);
      assert.equal(decision.gate.slotsAllowed, cap);
      assert.equal(decision.gate.slotsUsed, i);
      granted.push(decision.lease);
    }
    assert.equal(new Set(granted.map((lease) => lease.slotId)).size, cap, 'each lease gets a distinct slot');
    assert.equal(new Set(granted.map((lease) => lease.leaseId)).size, cap);

    const overflow = admission.acquire({ runId: `overflow-a-${cap}`, taskClass: 'repo_summary' });
    assert.equal(overflow.decision, 'queued', `cap ${cap} overflow must queue`);
    assert.equal(overflow.reasonCode, 'defer_capacity');
    assert.equal(overflow.lease, null);
    assert.ok(overflow.retryAfterMs > 0);
    const overflow2 = admission.acquire({ runId: `overflow-b-${cap}`, taskClass: 'repo_summary' });
    assert.equal(overflow2.decision, 'queued');
    let snap = admission.snapshot();
    assert.equal(snap.pools[0].activeLeases.length, cap);
    assert.equal(snap.pools[0].activeLeases.length <= snap.pools[0].activeLeases.length, true);

    // Complete one holder: exactly one waiter is admitted on that same tick.
    const done = admission.complete({ runId: 'run-1', lease: granted[0], outcome: 'succeeded' });
    assert.equal(done.decision, 'allowed');
    snap = admission.snapshot();
    assert.equal(snap.pools[0].activeLeases.length, cap, `cap ${cap} refilled to exactly the cap`);
    assert.equal(snap.pools[0].activeLeases.some((lease) => lease.runId === `overflow-a-${cap}`), true);
    assert.equal(snap.pools[0].activeLeases.some((lease) => lease.runId === `overflow-b-${cap}`), false);

    const waiter = admission.acquire({ runId: `overflow-a-${cap}`, taskClass: 'repo_summary' });
    assert.equal(waiter.decision, 'allowed');
    assert.equal(waiter.idempotentReplay, false);
    assert.equal(waiter.lease.fencingToken, 1);
    assert.equal(waiter.lease.attempt, 1);
    // Still at cap: the second waiter does not start early.
    const still = admission.acquire({ runId: `overflow-b-${cap}`, taskClass: 'repo_summary' });
    assert.equal(still.decision, 'queued');
    assert.equal(admission.snapshot().pools[0].activeLeases.length, cap);
  }
});

test('W873 capacity: default policy ceiling is 2 shared slots even when 4 slot descriptors exist', () => {
  const { admission } = makeEnv({ slots: 4 });
  const d1 = admission.acquire({ runId: 'run-1', taskClass: 'repo_summary' });
  const d2 = admission.acquire({ runId: 'run-2', taskClass: 'repo_summary' });
  const d3 = admission.acquire({ runId: 'run-3', taskClass: 'repo_summary' });
  assert.equal(d1.decision, 'allowed');
  assert.equal(d2.decision, 'allowed');
  assert.equal(d3.decision, 'queued');
  assert.equal(d1.gate.slotsAllowed, 2, 'concurrency policy default maxSlots 2 is the effective ceiling');
  assert.equal(admission.snapshot().pools[0].activeLeases.length, 2);
});

test('W873 capacity: FIFO among equal priority, higher priority wins, aging is delegated to the broker', () => {
  const { admission, clock } = makeEnv({ slots: 1, policy: policyFor(1), leaseTtlMs: 10000 });
  const hold = admission.acquire({ runId: 'run-hold', taskClass: 'repo_summary', priority: 100 });
  assert.equal(hold.decision, 'allowed');
  const low = admission.acquire({ runId: 'run-low', taskClass: 'repo_summary', priority: 1 });
  assert.equal(low.decision, 'queued');
  clock.now += 500;
  const high = admission.acquire({ runId: 'run-high', taskClass: 'repo_summary', priority: 100 });
  assert.equal(high.decision, 'queued');
  // Completion of the holder admits exactly one waiter: the higher priority one.
  const done = admission.complete({ runId: 'run-hold', lease: hold.lease, outcome: 'succeeded' });
  assert.equal(done.decision, 'allowed');
  const snap = admission.snapshot();
  assert.equal(snap.pools[0].activeLeases.length, 1);
  assert.equal(snap.pools[0].activeLeases[0].runId, 'run-high');
  const highLease = admission.acquire({ runId: 'run-high', taskClass: 'repo_summary', priority: 100 });
  assert.equal(highLease.decision, 'allowed');
  const lowStill = admission.acquire({ runId: 'run-low', taskClass: 'repo_summary', priority: 1 });
  assert.equal(lowStill.decision, 'queued');
});

test('W873 capacity: fair share across owners prefers the owner with fewer live leases', () => {
  const { admission } = makeEnv({
    slots: 2,
    policy: policyFor(2, { broker: { fairShareAcrossOwners: true } }),
  });
  const holdA1 = admission.acquire({ runId: 'hold-a1', taskClass: 'repo_summary', owner: 'owner-a', priority: 10 });
  const holdA2 = admission.acquire({ runId: 'hold-a2', taskClass: 'repo_summary', owner: 'owner-a', priority: 10 });
  assert.equal(holdA1.decision, 'allowed');
  assert.equal(holdA2.decision, 'allowed');
  const qA = admission.acquire({ runId: 'run-a3', taskClass: 'repo_summary', owner: 'owner-a', priority: 50 });
  const qB = admission.acquire({ runId: 'run-b1', taskClass: 'repo_summary', owner: 'owner-b', priority: 50 });
  assert.equal(qA.decision, 'queued');
  assert.equal(qB.decision, 'queued');
  // Free one slot: owner-a still holds a lease, owner-b holds none → owner-b wins.
  assert.equal(admission.complete({ runId: 'hold-a1', lease: holdA1.lease, outcome: 'succeeded' }).decision, 'allowed');
  const snap = admission.snapshot();
  assert.equal(snap.pools[0].activeLeases.length, 2);
  assert.ok(snap.pools[0].activeLeases.some((lease) => lease.runId === 'run-b1'), 'owner-b waiter admitted first');
  assert.equal(snap.pools[0].activeLeases.some((lease) => lease.runId === 'run-a3'), false);
  const b = admission.acquire({ runId: 'run-b1', taskClass: 'repo_summary', owner: 'owner-b', priority: 50 });
  assert.equal(b.decision, 'allowed');
  assert.equal(b.lease.runId, 'run-b1');
});

test('W873 capacity: queue backpressure and zero capacity fail closed with explicit reasons', () => {
  const env = makeEnv({
    slots: 1,
    policy: policyFor(1, { concurrency: { maxQueueDepth: 1 }, broker: { maxQueueDepth: 1 } }),
  });
  const active = env.admission.acquire({ runId: 'run-0', taskClass: 'repo_summary' });
  assert.equal(active.decision, 'allowed');
  const queued = env.admission.acquire({ runId: 'run-1', taskClass: 'repo_summary' });
  assert.equal(queued.decision, 'queued');
  const over = env.admission.acquire({ runId: 'run-2', taskClass: 'repo_summary' });
  assert.equal(over.decision, 'deferred');
  assert.equal(over.reasonCode, 'defer_backpressure');
  assert.equal(over.terminal, false);
  assert.ok(over.retryAfterMs >= LOCAL_AI_RUNTIME_ADMISSION_RETRY_DEFAULTS.deferredMs);
  assert.equal(env.admission.snapshot().pools[0].activeLeases.length, 1);

  // capacity zero: concurrency ceiling 0 → blocked (not silently run, not leased).
  const zero = makeEnv({ slots: 2, policy: { concurrency: { maxSlots: 0 }, broker: { maxSlots: 2 } } });
  const z = zero.admission.acquire({ runId: 'run-z', taskClass: 'repo_summary' });
  assert.equal(z.decision, 'blocked');
  assert.equal(z.reasonCode, RC.CAPACITY_ZERO);
  assert.equal(z.lease, null);
  assert.equal(zero.admission.snapshot().pools[0].activeLeases.length, 0);
  assert.equal(zero.admission.snapshot().counts.active, 0);

  // zero slot descriptors → blocked capacity_zero no_slots_configured.
  const noSlots = makeEnv({ slots: 0, policy: { concurrency: { maxSlots: 1 }, broker: { maxSlots: 0 } } });
  const z0 = noSlots.admission.acquire({ runId: 'run-z0', taskClass: 'repo_summary' });
  assert.equal(z0.decision, 'blocked');
  assert.equal(z0.reasonCode, RC.CAPACITY_ZERO);
});

// ---------------------------------------------------------------------------
// Device / resource / telemetry fail-closed gates
// ---------------------------------------------------------------------------

test('W873 CI: running or pending CI on Device B defers before any lease; clearing CI admits', () => {
  const env = makeEnv({ slots: 2 });
  env.state.device = deviceB({ ci: { running: 1, pending: 0 } });
  const d1 = env.admission.acquire({ runId: 'run-ci-1', taskClass: 'repo_summary' });
  assert.equal(d1.decision, 'deferred');
  assert.equal(d1.reasonCode, 'defer_ci_priority');
  assert.equal(d1.detail, 'ci_running=1;ci_pending=0');
  assert.equal(d1.lease, null);
  assert.equal(d1.gate.blocked, true);
  assert.equal(d1.gate.slotsAllowed, 0);
  assert.equal(d1.terminal, false);
  assert.ok(d1.retryAfterMs > 0);
  let snap = env.admission.snapshot();
  assert.equal(snap.pools[0].activeLeases.length, 0, 'no lease created while CI blocks');
  assert.equal(snap.counts.active, 0);
  assert.equal(snap.counts.waiting, 1);

  env.state.device = deviceB({ ci: { running: 0, pending: 2 } });
  const d2 = env.admission.acquire({ runId: 'run-ci-2', taskClass: 'repo_summary' });
  assert.equal(d2.decision, 'deferred');
  assert.equal(d2.reasonCode, 'defer_ci_priority');
  assert.equal(d2.detail, 'ci_running=0;ci_pending=2');

  env.state.device = deviceB({ ci: { running: 0, pending: 0 } });
  const admitted = env.admission.acquire({ runId: 'run-ci-1', taskClass: 'repo_summary' });
  assert.equal(admitted.decision, 'allowed');
  assert.equal(admitted.lease.runId, 'run-ci-1');
  snap = env.admission.snapshot();
  // Both queued requests were waiting and there are 2 slots: both are admitted
  // (never more than slotsAllowed). Each receives its own fenced lease.
  assert.equal(snap.pools[0].activeLeases.length, 2);
  assert.ok(snap.pools[0].activeLeases.some((lease) => lease.runId === 'run-ci-1'));
  assert.ok(snap.pools[0].activeLeases.some((lease) => lease.runId === 'run-ci-2'));
  const second = env.admission.acquire({ runId: 'run-ci-2', taskClass: 'repo_summary' });
  assert.equal(second.decision, 'allowed');
  assert.equal(second.idempotentReplay, false, 'first delivery of a pre-started queued lease is not a replay');
});

test('W873 Kiorly: active / high-priority Kiorly on Device A defers new work and invalidates an active lease on renewal', () => {
  const env = makeEnv({ slots: 2, model: QWEN_A, device: deviceA() });
  const held = env.admission.acquire({ runId: 'run-a1', taskClass: 'repo_summary' });
  assert.equal(held.decision, 'allowed');
  assert.equal(held.gate.slotsAllowed, 1, 'Device A allows one shared slot');

  env.state.device = deviceA({ kiorly: { active: true, priority: 'normal', loadPerCore: null } });
  const blockedNew = env.admission.acquire({ runId: 'run-a2', taskClass: 'repo_summary' });
  assert.equal(blockedNew.decision, 'deferred');
  assert.equal(blockedNew.reasonCode, 'defer_kiorly_priority');
  assert.equal(blockedNew.detail, 'kiorly_active');
  assert.equal(blockedNew.lease, null);

  const renewed = env.admission.renew({ runId: 'run-a1', lease: held.lease });
  assert.equal(renewed.decision, 'deferred', 'active lease is cooperatively preempted by Kiorly priority');
  assert.equal(renewed.reasonCode, 'defer_kiorly_priority');
  assert.equal(renewed.lease, null);
  assert.equal(renewed.leaseInvalidated, true);
  assert.equal(env.admission.snapshot().pools[0].activeLeases.length, 0);

  // High priority without active also defers.
  env.state.device = deviceA({ kiorly: { active: false, priority: 'high', loadPerCore: null } });
  const prio = env.admission.acquire({ runId: 'run-a2', taskClass: 'repo_summary' });
  assert.equal(prio.decision, 'deferred');
  assert.equal(prio.reasonCode, 'defer_kiorly_priority');
  assert.equal(prio.detail, 'kiorly_priority_high');

  // High Kiorly load per core also defers.
  env.state.device = deviceA({ kiorly: { active: false, priority: 'normal', loadPerCore: 0.95 } });
  const load = env.admission.acquire({ runId: 'run-a2', taskClass: 'repo_summary' });
  assert.equal(load.decision, 'deferred');
  assert.equal(load.reasonCode, 'defer_kiorly_priority');
  assert.equal(load.detail, 'kiorly_load_high');

  env.state.device = deviceA();
  // Kiorly yielded: the earlier (FIFO) preempted request is re-admitted first
  // with a fresh fence; the newer waiters stay queued behind the 1-slot cap.
  const readmitted = env.admission.acquire({ runId: 'run-a1', taskClass: 'repo_summary' });
  assert.equal(readmitted.decision, 'allowed');
  assert.equal(readmitted.detail, 'lease_reacquired');
  assert.equal(readmitted.lease.attempt, 2);
  assert.equal(readmitted.lease.fencingToken, 2);
  const stillQueued = env.admission.acquire({ runId: 'run-a2', taskClass: 'repo_summary' });
  assert.equal(stillQueued.decision, 'queued');
  assert.equal(env.admission.snapshot().pools[0].activeLeases.length, 1);
  // Completing the holder admits the FIFO waiter.
  assert.equal(env.admission.complete({ runId: 'run-a1', lease: readmitted.lease, outcome: 'succeeded' }).decision, 'allowed');
  const admitted = env.admission.acquire({ runId: 'run-a2', taskClass: 'repo_summary' });
  assert.equal(admitted.decision, 'allowed');
  assert.equal(admitted.lease.runId, 'run-a2');
});

test('W873 memory: below-floor and model-does-not-fit telemetry defers with defer_memory', () => {
  const low = makeEnv({ slots: 2, device: deviceB({ availableMemoryBytes: 3 * GIB }) });
  const dLow = low.admission.acquire({ runId: 'run-m1', taskClass: 'repo_summary' });
  assert.equal(dLow.decision, 'deferred');
  assert.equal(dLow.reasonCode, 'defer_memory');
  assert.equal(dLow.detail, 'below_memory_floor');
  assert.equal(dLow.lease, null);
  assert.equal(low.admission.snapshot().pools[0].activeLeases.length, 0);

  const tight = makeEnv({ slots: 2, device: deviceB({ availableMemoryBytes: 4.5 * GIB }) });
  const dTight = tight.admission.acquire({ runId: 'run-m2', taskClass: 'repo_summary' });
  assert.equal(dTight.decision, 'deferred');
  assert.equal(dTight.reasonCode, 'defer_memory');
  assert.equal(dTight.detail, 'model_exceeds_memory_budget');
  assert.equal(dTight.lease, null);

  // Enough headroom at 6 GiB available → allowed.
  const ok = makeEnv({ slots: 2, device: deviceB({ availableMemoryBytes: 6 * GIB }) });
  assert.equal(ok.admission.acquire({ runId: 'run-m3', taskClass: 'repo_summary' }).decision, 'allowed');
});

test('W873 thermal/power/telemetry: serious thermal, battery, unknown, stale, untimestamped and failing telemetry all defer', () => {
  const serious = makeEnv({ slots: 2, device: deviceB({ thermal: 'serious' }) });
  const dThermal = serious.admission.acquire({ runId: 'run-t1', taskClass: 'repo_summary' });
  assert.equal(dThermal.decision, 'deferred');
  assert.equal(dThermal.reasonCode, 'defer_thermal');
  assert.equal(dThermal.detail, 'thermal_serious');
  assert.equal(dThermal.lease, null);

  const critical = makeEnv({ slots: 2, device: deviceB({ thermal: 'critical' }) });
  assert.equal(critical.admission.acquire({ runId: 'run-t2', taskClass: 'repo_summary' }).reasonCode, 'defer_thermal');

  const battery = makeEnv({ slots: 2, device: deviceB({ power: { onAc: false } }) });
  const dBattery = battery.admission.acquire({ runId: 'run-p1', taskClass: 'repo_summary' });
  assert.equal(dBattery.decision, 'deferred');
  assert.equal(dBattery.reasonCode, 'defer_power');
  assert.equal(dBattery.detail, 'on_battery_not_allowed');
  assert.equal(dBattery.lease, null);

  const unknownField = makeEnv({ slots: 2, device: deviceB({ thermal: 'unknown' }) });
  const dUnknown = unknownField.admission.acquire({ runId: 'run-u1', taskClass: 'repo_summary' });
  assert.equal(dUnknown.decision, 'deferred');
  assert.equal(dUnknown.reasonCode, 'defer_unknown_telemetry');
  assert.equal(dUnknown.detail, 'missing_telemetry:thermal');
  assert.equal(dUnknown.lease, null);

  const stale = makeEnv({ slots: 2, observedAtOffset: -200000 });
  const dStale = stale.admission.acquire({ runId: 'run-u2', taskClass: 'repo_summary' });
  assert.equal(dStale.decision, 'deferred');
  assert.equal(dStale.reasonCode, 'defer_unknown_telemetry');
  assert.equal(dStale.detail, 'telemetry_stale');
  assert.equal(dStale.lease, null);

  const noTimestamp = makeEnv({ slots: 2, dropObservedAt: true });
  const dNoTs = noTimestamp.admission.acquire({ runId: 'run-u3', taskClass: 'repo_summary' });
  assert.equal(dNoTs.decision, 'deferred');
  assert.equal(dNoTs.reasonCode, 'defer_unknown_telemetry');
  assert.equal(dNoTs.detail, 'missing_telemetry:observedAt');
  assert.equal(dNoTs.lease, null);

  const throwing = makeEnv({ slots: 2, telemetrySnapshot: () => { throw new Error('sensor offline'); } });
  const dThrow = throwing.admission.acquire({ runId: 'run-u4', taskClass: 'repo_summary' });
  assert.equal(dThrow.decision, 'deferred');
  assert.equal(dThrow.reasonCode, 'defer_unknown_telemetry');
  assert.equal(dThrow.detail, 'telemetry_source_error');
  assert.equal(dThrow.lease, null);

  // CPU load per core at/above the threshold is a capacity deferral (not a lease).
  const busy = makeEnv({ slots: 2, device: deviceB({ loadAverage1m: 13 }) });
  const dBusy = busy.admission.acquire({ runId: 'run-u5', taskClass: 'repo_summary' });
  assert.equal(dBusy.decision, 'deferred');
  assert.equal(dBusy.reasonCode, 'defer_capacity');
  assert.equal(dBusy.detail, 'cpu_load_per_core');
  assert.equal(dBusy.lease, null);
});

test('W873 device/model metadata: unknown device, incompatible arch and unknown model memory are blocked', () => {
  const unknownDevice = makeEnv({ slots: 2, device: deviceB({ id: 'device-z' }) });
  const dDevice = unknownDevice.admission.acquire({ runId: 'run-d1', taskClass: 'repo_summary' });
  assert.equal(dDevice.decision, 'blocked');
  assert.equal(dDevice.reasonCode, RC.DEVICE_NOT_ELIGIBLE);
  assert.equal(dDevice.detail, 'unknown_device_profile:device-z');
  assert.equal(dDevice.lease, null);

  const badArch = makeEnv({ slots: 2, device: deviceB({ architecture: 'arm64' }) });
  const dArch = badArch.admission.acquire({ runId: 'run-d2', taskClass: 'repo_summary' });
  assert.equal(dArch.decision, 'blocked');
  assert.equal(dArch.reasonCode, 'defer_incompatible');
  assert.equal(dArch.detail, 'architecture_mismatch:arm64');
  assert.equal(dArch.lease, null);

  const noWeights = makeEnv({
    slots: 2,
    model: { id: QWEN_ID, digest: QWEN_DIGEST, contextTokensPerSlot: 2048, measuredParallelism: QWEN.measuredParallelism },
  });
  const dModel = noWeights.admission.acquire({ runId: 'run-d3', taskClass: 'repo_summary' });
  assert.equal(dModel.decision, 'blocked');
  assert.equal(dModel.reasonCode, RC.MODEL_MEMORY_UNKNOWN);
  assert.equal(dModel.detail, 'model_memory_metadata_unknown');
  assert.equal(dModel.lease, null);

  const noModel = makeEnv({ slots: 2, model: null });
  const dNoModel = noModel.admission.acquire({ runId: 'run-d4', taskClass: 'repo_summary' });
  assert.equal(dNoModel.decision, 'blocked');
  assert.equal(dNoModel.reasonCode, RC.MODEL_MEMORY_UNKNOWN);
  assert.equal(dNoModel.detail, 'model_not_configured');
});

// ---------------------------------------------------------------------------
// Lease expiry / renewals / fencing
// ---------------------------------------------------------------------------

test('W873 lease expiry + fencing: renewal after expiry is refused, re-acquire fences a new token and stale completion is rejected', () => {
  const { admission, clock } = makeEnv({ slots: 1, policy: policyFor(1), leaseTtlMs: 1000 });
  const first = admission.acquire({ runId: 'run-1', taskClass: 'repo_summary' });
  assert.equal(first.decision, 'allowed');
  assert.equal(first.lease.fencingToken, 1);
  assert.equal(first.lease.attempt, 1);
  assert.equal(first.lease.expiresAt, T0 + 1000);

  // Advance exactly to the expiry boundary: the lease is expired at now >= expiresAt.
  clock.now += 1000;
  const lateRenew = admission.renew({ runId: 'run-1', lease: first.lease });
  assert.equal(lateRenew.decision, 'blocked');
  assert.equal(lateRenew.reasonCode, RC.LEASE_EXPIRED);
  assert.equal(lateRenew.upstreamReasonCode, 'renewal_rejected_lease_expired');
  assert.equal(lateRenew.lease, null);

  // The reclaimed request is re-fenced: a new attempt and strictly larger token.
  const second = admission.acquire({ runId: 'run-1', taskClass: 'repo_summary' });
  assert.equal(second.decision, 'allowed');
  assert.equal(second.detail, 'lease_reacquired');
  assert.equal(second.idempotentReplay, false);
  assert.equal(second.lease.attempt, 2);
  assert.equal(second.lease.fencingToken, 2);
  assert.ok(second.lease.fencingToken > first.lease.fencingToken);
  assert.notEqual(second.lease.leaseId, first.lease.leaseId);
  assert.equal(second.lease.expiresAt, clock.now + 1000);

  // Stale completion with the old lease handle is rejected and does NOT free
  // the new holder's slot.
  const staleComplete = admission.complete({ runId: 'run-1', lease: first.lease, outcome: 'succeeded' });
  assert.equal(staleComplete.decision, 'blocked');
  assert.equal(staleComplete.reasonCode, RC.STALE_FENCING_TOKEN);
  assert.equal(staleComplete.detail, 'fencing_token_mismatch');
  let snap = admission.snapshot();
  assert.equal(snap.pools[0].activeLeases.length, 1);
  assert.equal(snap.pools[0].activeLeases[0].attempt, 2);

  // Stale renewal carrying the current lease id with an old token is rejected.
  const tokenMismatch = admission.renew({
    runId: 'run-1',
    lease: { ...second.lease, fencingToken: first.lease.fencingToken },
  });
  assert.equal(tokenMismatch.decision, 'blocked');
  assert.equal(tokenMismatch.reasonCode, RC.STALE_FENCING_TOKEN);
  assert.equal(tokenMismatch.upstreamReasonCode, 'renewal_rejected_stale_fencing_token');

  // A renewal refusal for the old expired lease id is also rejected.
  const oldRenew = admission.renew({ runId: 'run-1', lease: first.lease });
  assert.equal(oldRenew.decision, 'blocked');
  assert.ok([RC.LEASE_UNKNOWN, RC.STALE_FENCING_TOKEN, RC.LEASE_EXPIRED].includes(oldRenew.reasonCode), oldRenew.reasonCode);

  // The current holder can still complete normally and releases the slot.
  const done = admission.complete({ runId: 'run-1', lease: second.lease, outcome: 'succeeded' });
  assert.equal(done.decision, 'allowed');
  assert.equal(done.reasonCode, RC.COMPLETED);
  snap = admission.snapshot();
  assert.equal(snap.pools[0].activeLeases.length, 0);

  // Late duplicate completion with the fresh lease is a terminal refusal.
  const duplicate = admission.complete({ runId: 'run-1', lease: second.lease, outcome: 'succeeded' });
  assert.equal(duplicate.decision, 'blocked');
  assert.equal(duplicate.reasonCode, RC.REQUEST_TERMINAL);
});

test('W873 lease expiry: completing with an expired lease handle is rejected as lease_expired (no release)', () => {
  const { admission, clock } = makeEnv({ slots: 1, policy: policyFor(1), leaseTtlMs: 1000 });
  const lease = admission.acquire({ runId: 'run-x', taskClass: 'repo_summary' });
  assert.equal(lease.decision, 'allowed');
  clock.now += 1000;
  const expired = admission.complete({ runId: 'run-x', lease: lease.lease, outcome: 'succeeded' });
  assert.equal(expired.decision, 'blocked');
  assert.equal(expired.reasonCode, RC.LEASE_EXPIRED);
  assert.equal(expired.terminal, false);
  // The next acquire reclaims and re-fences instead of reusing the stale lease.
  const reacquired = admission.acquire({ runId: 'run-x', taskClass: 'repo_summary' });
  assert.equal(reacquired.decision, 'allowed');
  assert.equal(reacquired.lease.attempt, 2);
  assert.equal(reacquired.lease.fencingToken, 2);
});

test('W873 renew: accepted renewal extends expiry; TTL out of range and non-extending renewal are rejected', () => {
  const { admission, clock } = makeEnv({ slots: 1, policy: policyFor(1), leaseTtlMs: 1000, maxLeaseTtlMs: 5000 });
  const lease = admission.acquire({ runId: 'run-r', taskClass: 'repo_summary' });
  assert.equal(lease.decision, 'allowed');
  assert.equal(lease.lease.expiresAt, T0 + 1000);

  clock.now += 400;
  const renewed = admission.renew({ runId: 'run-r', lease: lease.lease });
  assert.equal(renewed.decision, 'allowed');
  assert.equal(renewed.reasonCode, RC.RENEWED);
  assert.equal(renewed.detail, 'lease_renewed');
  assert.equal(renewed.lease.expiresAt, T0 + 1400);
  assert.equal(renewed.lease.fencingToken, lease.lease.fencingToken);
  assert.equal(renewed.lease.attempt, lease.lease.attempt);
  assert.equal(renewed.lease.leaseId, lease.lease.leaseId);
  assert.equal(renewed.previousExpiresAt, T0 + 1000);
  assert.equal(admission.snapshot().pools[0].activeLeases[0].expiresAt, T0 + 1400);

  // Same clock again: now + ttl does not strictly extend the current deadline.
  const notExtending = admission.renew({ runId: 'run-r', lease: lease.lease });
  assert.equal(notExtending.decision, 'blocked');
  assert.equal(notExtending.reasonCode, RC.RENEWAL_REJECTED);
  assert.equal(notExtending.upstreamReasonCode, 'renewal_rejected_not_extending');

  // TTL beyond maxLeaseTtlMs is rejected and does not change the deadline.
  const tooLong = admission.renew({ runId: 'run-r', lease: lease.lease, ttlMs: 6000 });
  assert.equal(tooLong.decision, 'blocked');
  assert.equal(tooLong.reasonCode, RC.RENEWAL_REJECTED);
  assert.equal(tooLong.upstreamReasonCode, 'renewal_rejected_ttl_out_of_range');
  assert.equal(admission.snapshot().pools[0].activeLeases[0].expiresAt, T0 + 1400);

  // Unknown request / missing credentials never renew.
  assert.equal(admission.renew({ runId: 'no-such-run', lease: lease.lease }).reasonCode, RC.LEASE_UNKNOWN);
  assert.equal(admission.renew({ runId: 'run-r' }).reasonCode, RC.LEASE_CREDENTIALS_INVALID);

  // Still live and completable with the original handle after accepted renewal.
  clock.now += 200; // T0+600 < T0+1400
  const done = admission.complete({ runId: 'run-r', lease: lease.lease, outcome: 'succeeded' });
  assert.equal(done.decision, 'allowed');
});

test('W873 renew: a device gate that closes during the run refuses renewal and invalidates the lease', () => {
  const env = makeEnv({ slots: 1, policy: policyFor(1), leaseTtlMs: 1000 });
  const held = env.admission.acquire({ runId: 'run-1', taskClass: 'repo_summary' });
  assert.equal(held.decision, 'allowed');
  env.state.device = deviceB({ thermal: 'critical' });
  env.clock.now += 100;
  const renewed = env.admission.renew({ runId: 'run-1', lease: held.lease });
  assert.equal(renewed.decision, 'deferred');
  assert.equal(renewed.reasonCode, 'defer_thermal');
  assert.equal(renewed.leaseInvalidated, true);
  assert.equal(renewed.lease, null);
  assert.equal(env.admission.snapshot().pools[0].activeLeases.length, 0);
  // The holder can no longer complete its invalidated lease.
  const stale = env.admission.complete({ runId: 'run-1', lease: held.lease, outcome: 'succeeded' });
  assert.equal(stale.decision, 'blocked');
  assert.equal(stale.reasonCode, RC.LEASE_UNKNOWN);
  // Cooling down re-admits the same request with a fresh fence.
  env.state.device = deviceB();
  const again = env.admission.acquire({ runId: 'run-1', taskClass: 'repo_summary' });
  assert.equal(again.decision, 'allowed');
  assert.equal(again.lease.attempt, 2);
  assert.equal(again.lease.fencingToken, 2);
});

// ---------------------------------------------------------------------------
// Cancel / error release / terminal release
// ---------------------------------------------------------------------------

test('W873 cancel/error: cancel and error release free the slot; waiting requests can be cancelled; stale holder cannot cancel a new lease', () => {
  const { admission, clock } = makeEnv({ slots: 1, policy: policyFor(1), leaseTtlMs: 1000 });
  const a = admission.acquire({ runId: 'run-1', taskClass: 'repo_summary' });
  assert.equal(a.decision, 'allowed');
  const cancelled = admission.cancel({ runId: 'run-1', lease: a.lease, reason: 'owner-cancel' });
  assert.equal(cancelled.decision, 'allowed');
  assert.equal(cancelled.reasonCode, RC.CANCELLED);
  assert.equal(cancelled.released, true);
  assert.equal(admission.snapshot().counts.cancelled, 1);
  assert.equal(admission.snapshot().pools[0].activeLeases.length, 0);

  // Slot is reusable after cancel.
  const b = admission.acquire({ runId: 'run-2', taskClass: 'repo_summary' });
  assert.equal(b.decision, 'allowed');
  // Error release: explicit failed outcome releases the slot and is terminal.
  const errored = admission.release({ runId: 'run-2', lease: b.lease, outcome: 'error', reason: 'model-call-failed' });
  assert.equal(errored.decision, 'allowed');
  assert.equal(errored.reasonCode, RC.RELEASED);
  assert.equal(errored.detail, 'lease_released_on_failure');
  assert.equal(errored.released, true);
  assert.equal(admission.snapshot().pools[0].activeLeases.length, 0);
  assert.equal(admission.snapshot().counts.failed, 1);
  // Terminal for that request id; a fresh attempt must use a fresh request id.
  assert.equal(admission.acquire({ runId: 'run-2', taskClass: 'repo_summary' }).reasonCode, RC.REQUEST_TERMINAL);
  assert.equal(admission.release({ runId: 'run-2', lease: b.lease, outcome: 'failed' }).reasonCode, RC.REQUEST_TERMINAL);

  // complete(outcome:'failed') is also a terminal error release.
  const c = admission.acquire({ runId: 'run-3', taskClass: 'repo_summary' });
  assert.equal(c.decision, 'allowed');
  const failed = admission.complete({ runId: 'run-3', lease: c.lease, outcome: 'failed' });
  assert.equal(failed.decision, 'allowed');
  assert.equal(failed.reasonCode, RC.RELEASED);
  assert.equal(admission.snapshot().pools[0].activeLeases.length, 0);

  // Stale holder cannot cancel a re-fenced lease for the same request id.
  const d = admission.acquire({ runId: 'run-4', taskClass: 'repo_summary' });
  assert.equal(d.decision, 'allowed');
  clock.now += 1000; // expiry
  const re = admission.acquire({ runId: 'run-4', taskClass: 'repo_summary' });
  assert.equal(re.decision, 'allowed');
  assert.equal(re.lease.fencingToken, 2);
  const staleCancel = admission.cancel({ runId: 'run-4', lease: d.lease, reason: 'stale-holder' });
  assert.equal(staleCancel.decision, 'blocked');
  assert.equal(staleCancel.reasonCode, RC.STALE_FENCING_TOKEN);
  assert.equal(staleCancel.detail, 'fencing_token_mismatch');
  assert.equal(admission.snapshot().pools[0].activeLeases.length, 1, 'live lease is unaffected by stale cancel');
  assert.equal(admission.snapshot().counts.cancelled, 1);

  // Waiting request can be cancelled by runId without a lease handle.
  const e = admission.acquire({ runId: 'run-5', taskClass: 'repo_summary' });
  assert.equal(e.decision, 'queued');
  const waitCancel = admission.cancel({ runId: 'run-5', reason: 'withdrawn' });
  assert.equal(waitCancel.decision, 'allowed');
  assert.equal(waitCancel.reasonCode, RC.CANCELLED);
  assert.equal(admission.snapshot().counts.waiting, 0);
  assert.equal(admission.acquire({ runId: 'run-5', taskClass: 'repo_summary' }).reasonCode, RC.REQUEST_TERMINAL);

  // Idempotent repeat cancel is allowed; cancelling a completed run is rejected.
  assert.equal(admission.cancel({ runId: 'run-5' }).detail, 'already_cancelled');
  assert.equal(admission.complete({ runId: 'run-4', lease: re.lease, outcome: 'succeeded' }).decision, 'allowed');
  const cancelCompleted = admission.cancel({ runId: 'run-4' });
  assert.equal(cancelCompleted.decision, 'blocked');
  assert.equal(cancelCompleted.reasonCode, RC.REQUEST_TERMINAL);
  assert.equal(cancelCompleted.detail, 'request_completed');
});

test('W873 cancel: missing credentials never release; stale token release does not free the live slot', () => {
  const { admission } = makeEnv({ slots: 1, policy: policyFor(1) });
  const a = admission.acquire({ runId: 'run-c', taskClass: 'repo_summary' });
  assert.equal(a.decision, 'allowed');
  const noCreds = admission.complete({ runId: 'run-c', outcome: 'succeeded' });
  assert.equal(noCreds.decision, 'blocked');
  assert.equal(noCreds.reasonCode, RC.LEASE_CREDENTIALS_INVALID);
  const badOutcome = admission.complete({ runId: 'run-c', lease: a.lease, outcome: 'whatever' });
  assert.equal(badOutcome.decision, 'blocked');
  assert.equal(badOutcome.reasonCode, RC.REQUEST_INVALID);
  assert.equal(admission.snapshot().pools[0].activeLeases.length, 1);
  assert.equal(admission.complete({ runId: 'no-such', lease: a.lease, outcome: 'succeeded' }).reasonCode, RC.LEASE_UNKNOWN);
});

// ---------------------------------------------------------------------------
// Quality / G2 boundary
// ---------------------------------------------------------------------------

test('W873 quality: no trusted evidence is blocked with model_qualification_unknown and never silently allowed', () => {
  const { admission } = makeEnv({ slots: 2, qualityReport: null });
  const d = admission.acquire({ runId: 'run-q1', taskClass: 'repo_summary' });
  assert.equal(d.decision, 'blocked');
  assert.equal(d.reasonCode, 'model_qualification_unknown');
  assert.equal(d.detail, 'no_trusted_quality_report');
  assert.equal(d.terminal, true);
  assert.equal(d.lease, null);
  assert.equal(d.quality.qualified, false);
  assert.equal(d.quality.evidenceTrusted, false);
  assert.equal(admission.snapshot().pools.length, 0, 'blocked quality creates no lease/pool state');
  assert.equal(admission.snapshot().counts.active, 0);

  // Repeated acquire stays blocked; no state was consumed.
  const again = admission.acquire({ runId: 'run-q1', taskClass: 'repo_summary' });
  assert.equal(again.decision, 'blocked');
  assert.equal(again.reasonCode, 'model_qualification_unknown');

  // A caller-supplied model.qualifiedTaskClasses list is NOT trusted evidence.
  const spoof = makeEnv({
    slots: 2,
    qualityReport: null,
    model: { ...QWEN, qualifiedTaskClasses: QUALIFIED_TASK_CLASSES, qualifiedQualityTiers: ['low', 'standard', 'high'] },
  });
  const spoofed = spoof.admission.acquire({ runId: 'run-q2', taskClass: 'repo_summary' });
  assert.equal(spoofed.decision, 'blocked');
  assert.equal(spoofed.reasonCode, 'model_qualification_unknown');
  assert.equal(spoofed.detail, 'no_trusted_quality_report');
});

test('W873 quality: untrusted reports, digest mismatch, missing digest and failing sources fail closed', () => {
  const observations = strictObservations({ taskClasses: ['repo_summary'] });
  const ledgerReport = evaluateLocalModelQuality({ now: T0, model: { id: QWEN_ID, digest: QWEN_DIGEST }, observations });

  // Raw ledger report without an explicit trust marker is not trusted.
  const untrustedRaw = makeEnv({ slots: 2, qualityReport: ledgerReport });
  const dRaw = untrustedRaw.admission.acquire({ runId: 'run-u1', taskClass: 'repo_summary' });
  assert.equal(dRaw.decision, 'blocked');
  assert.equal(dRaw.reasonCode, 'model_qualification_unknown');
  assert.equal(dRaw.detail, 'quality_evidence_untrusted');

  // Explicit trusted:false wrapper is rejected even if the observations qualify.
  const untrustedWrap = makeEnv({ slots: 2, qualityReport: null, qualityEvidence: { trusted: false, observations } });
  const dWrap = untrustedWrap.admission.acquire({ runId: 'run-u2', taskClass: 'repo_summary' });
  assert.equal(dWrap.decision, 'blocked');
  assert.equal(dWrap.detail, 'quality_evidence_untrusted');

  // Trusted report bound to another digest/model/image is a mismatch.
  const wrongDigest = makeEnv({
    slots: 2,
    qualityReport: { ...QUALIFIED_REPORT, modelDigest: 'f'.repeat(64) },
  });
  const dDigest = wrongDigest.admission.acquire({ runId: 'run-u3', taskClass: 'repo_summary' });
  assert.equal(dDigest.decision, 'blocked');
  assert.equal(dDigest.reasonCode, 'model_qualification_unknown');
  assert.equal(dDigest.detail, 'quality_model_mismatch');

  const wrongModel = makeEnv({
    slots: 2,
    qualityReport: { ...QUALIFIED_REPORT, modelId: 'llama3:8b' },
  });
  assert.equal(wrongModel.admission.acquire({ runId: 'run-u4', taskClass: 'repo_summary' }).detail, 'quality_model_mismatch');

  // No digest on the configured model → identity cannot be bound → blocked.
  const noDigest = makeEnv({
    slots: 2,
    model: { id: QWEN_ID, weightsBytes: QWEN_WEIGHTS, contextTokensPerSlot: 2048, measuredParallelism: QWEN.measuredParallelism },
  });
  const dNoDigest = noDigest.admission.acquire({ runId: 'run-u5', taskClass: 'repo_summary' });
  assert.equal(dNoDigest.decision, 'blocked');
  assert.equal(dNoDigest.detail, 'model_digest_unknown');

  // Trusted compact report without digest binding is rejected.
  const noBoundDigest = makeEnv({
    slots: 2,
    qualityReport: { trusted: true, modelId: QWEN_ID, qualifiedTaskClasses: ['repo_summary'], qualifiedQualityTiers: ['low'] },
  });
  assert.equal(noBoundDigest.admission.acquire({ runId: 'run-u6', taskClass: 'repo_summary' }).detail, 'quality_digest_unbound');

  // A throwing quality source is fail closed, not a fallback.
  const throwingSource = makeEnv({
    slots: 2,
    qualitySource: () => { throw new Error('ledger offline'); },
  });
  const dThrow = throwingSource.admission.acquire({ runId: 'run-u7', taskClass: 'repo_summary' });
  assert.equal(dThrow.decision, 'blocked');
  assert.equal(dThrow.reasonCode, 'model_qualification_unknown');
  assert.equal(dThrow.detail, 'quality_source_error');

  // A source that returns nothing is unknown.
  const nullSource = makeEnv({ slots: 2, qualitySource: () => null });
  const dNull = nullSource.admission.acquire({ runId: 'run-u8', taskClass: 'repo_summary' });
  assert.equal(dNull.decision, 'blocked');
  assert.equal(dNull.detail, 'no_trusted_quality_report');
});

test('W873 quality: w818 strict 0/16 evidence does NOT qualify — blocked with explicit model_qualification_unknown', () => {
  // Default ledger policy (16 samples per class, >=90% strict pass).
  const env = makeEnv({
    slots: 2,
    now: W818_NOW,
    qualityReport: null,
    qualityEvidence: { trusted: true, observations: DEVICE_B_W818_STRICT_QUALITY_OBSERVATIONS },
  });
  for (const taskClass of ['repo_summary', 'structured_extraction', 'review_prep', 'codegen']) {
    const d = env.admission.acquire({ runId: `w818-${taskClass}`, taskClass });
    assert.equal(d.decision, 'blocked', taskClass);
    assert.equal(d.reasonCode, 'model_qualification_unknown', taskClass);
    assert.equal(d.terminal, true);
    assert.equal(d.lease, null);
    assert.equal(d.quality.qualified, false);
    assert.equal(d.quality.evidenceTrusted, true, 'evidence is trusted, it simply does not qualify');
    assert.equal(d.quality.passed, 0);
    assert.equal(d.quality.total, 4);
    assert.match(d.quality.detail, /^quality_(insufficient_data|unqualified):/);
  }
  assert.equal(env.admission.snapshot().pools.length, 0);
  assert.equal(env.admission.snapshot().counts.active, 0);

  // Same evidence with the sample threshold lowered to the 4 runs per class:
  // the bucket is evaluated as unqualified (0/4 pass rate < 90%).
  const strictEnv = makeEnv({
    slots: 2,
    now: W818_NOW,
    qualityReport: null,
    qualityEvidence: { trusted: true, observations: DEVICE_B_W818_STRICT_QUALITY_OBSERVATIONS, policy: { minSamples: 4 } },
  });
  const dStrict = strictEnv.admission.acquire({ runId: 'w818-strict-codegen', taskClass: 'codegen' });
  assert.equal(dStrict.decision, 'blocked');
  assert.equal(dStrict.reasonCode, 'model_qualification_unknown');
  assert.equal(dStrict.detail, 'quality_unqualified:pass_rate_below_threshold');
  assert.equal(dStrict.quality.ledgerStatus, 'unqualified');
  assert.equal(DEVICE_B_W818_STRICT_QUALITY_EVIDENCE.strictPasses, 0);
  assert.equal(DEVICE_B_W818_STRICT_QUALITY_EVIDENCE.strictTotal, 16);
});

test('W873 quality: trusted qualified evidence allows — trusted report, wrapped ledger report, strict observations and dynamic source', () => {
  // 1. Trusted compact report.
  const compact = makeEnv({ slots: 2 });
  const d1 = compact.admission.acquire({ runId: 'run-ok-1', taskClass: 'codegen' });
  assert.equal(d1.decision, 'allowed');
  assert.equal(d1.quality.qualified, true);
  assert.equal(d1.quality.source, 'trusted_quality_report');
  assert.equal(d1.quality.evidenceTrusted, true);

  // 2. Wrapped full ledger report computed from strict passing observations.
  const observations = strictObservations({ taskClasses: ['repo_summary', 'codegen'], passed: 16, total: 16 });
  const ledgerReport = evaluateLocalModelQuality({ now: T0, model: { id: QWEN_ID, digest: QWEN_DIGEST }, observations });
  assert.deepEqual([...ledgerReport.qualifiedTaskClasses].sort(), ['codegen', 'repo_summary']);
  const wrapped = makeEnv({ slots: 2, qualityReport: { trusted: true, report: ledgerReport } });
  const d2 = wrapped.admission.acquire({ runId: 'run-ok-2', taskClass: 'codegen' });
  assert.equal(d2.decision, 'allowed');
  assert.equal(d2.quality.source, 'quality_ledger');
  assert.equal(d2.quality.ledgerStatus, 'qualified');
  // A task class without strict evidence stays blocked even though the same
  // model is qualified for another class.
  const d2b = wrapped.admission.acquire({ runId: 'run-ok-2b', taskClass: 'tool_driving' });
  assert.equal(d2b.decision, 'blocked');
  assert.equal(d2b.reasonCode, 'model_qualification_unknown');
  assert.match(d2b.detail, /^quality_insufficient_data:|^quality_unqualified:/);

  // 3. Trusted observations evaluated at the injected clock (tier/risk aware).
  const obsEnv = makeEnv({
    slots: 2,
    qualityReport: null,
    qualityEvidence: { trusted: true, observations },
  });
  const d3 = obsEnv.admission.acquire({ runId: 'run-ok-3', taskClass: 'repo_summary' });
  assert.equal(d3.decision, 'allowed');
  assert.equal(d3.quality.source, 'quality_ledger');

  // 4. Dynamic server-owned quality source returning the trusted report.
  const dynamic = makeEnv({
    slots: 2,
    qualityReport: null,
    qualitySource: ({ model, now }) => ({ trusted: true, modelId: model.id, modelDigest: model.digest, qualifiedTaskClasses: ['repo_summary'], qualifiedQualityTiers: ['low'], now }),
  });
  const d4 = dynamic.admission.acquire({ runId: 'run-ok-4', taskClass: 'repo_summary' });
  assert.equal(d4.decision, 'allowed');
  assert.equal(d4.quality.qualified, true);

  // 5. Requesting a quality tier the trusted evidence does not cover is blocked.
  const tierEnv = makeEnv({
    slots: 2,
    qualityReport: { trusted: true, modelId: QWEN_ID, modelDigest: QWEN_DIGEST, qualifiedTaskClasses: ['repo_summary'], qualifiedQualityTiers: ['low'] },
  });
  const tierBlocked = tierEnv.admission.acquire({ runId: 'run-ok-5', taskClass: 'repo_summary', requiredTier: 'high' });
  assert.equal(tierBlocked.decision, 'blocked');
  assert.equal(tierBlocked.reasonCode, 'model_qualification_unknown');
  assert.equal(tierBlocked.detail, 'quality_tier_not_qualified');
  // Default tier comes from the trusted report (lowest qualified tier).
  const tierDefault = tierEnv.admission.acquire({ runId: 'run-ok-6', taskClass: 'repo_summary' });
  assert.equal(tierDefault.decision, 'allowed');
});

test('W873 quality: gpt-oss:20b is not auto-enabled by name or by single-sample w870-style evidence', () => {
  const gptOss = {
    id: 'gpt-oss:20b',
    digest: 'f38aa0c5'.padEnd(64, '0'),
    weightsBytes: 13792000000,
    contextTokensPerSlot: 4096,
    measuredParallelism: { maxConcurrent: 1, testedLevels: [1], deviceId: 'device-b', modelId: 'gpt-oss:20b', contextTokensPerSlot: 4096 },
  };
  const noEvidence = makeEnv({ slots: 2, model: gptOss, qualityReport: null });
  const d1 = noEvidence.admission.acquire({ runId: 'gpt-1', taskClass: 'codegen' });
  assert.equal(d1.decision, 'blocked');
  assert.equal(d1.reasonCode, 'model_qualification_unknown');
  assert.equal(d1.detail, 'no_trusted_quality_report');

  // A single non-strict sample (w870 n=1 style) is not strict qualification evidence.
  const singleSample = [{
    id: 'w870-style-single-sample',
    modelId: 'gpt-oss:20b',
    modelDigest: gptOss.digest,
    taskClass: 'repo_summary',
    passed: 11,
    total: 11,
    strict: false,
    harnessVersion: 'w870-r249-single-sample',
    baseline: 'local-model-qualification-r249',
    recordedAt: T0 - 1000,
  }];
  const single = makeEnv({
    slots: 2,
    model: gptOss,
    qualityReport: null,
    qualityEvidence: { trusted: true, observations: singleSample },
  });
  const d2 = single.admission.acquire({ runId: 'gpt-2', taskClass: 'repo_summary' });
  assert.equal(d2.decision, 'blocked');
  assert.equal(d2.reasonCode, 'model_qualification_unknown');
  assert.equal(d2.quality.evidenceTrusted, true);
  assert.match(d2.detail, /^quality_insufficient_data:/);
  // Only explicit trusted strict evidence for the exact identity+digest could qualify it.
  // On its own 64 GiB Device A host profile, explicit trusted strict evidence
  // is the only thing that can qualify it (never its name or a default).
  const gptOssOnA = {
    ...gptOss,
    measuredParallelism: { maxConcurrent: 1, testedLevels: [1], deviceId: 'device-a', modelId: 'gpt-oss:20b', contextTokensPerSlot: 4096 },
  };
  const explicit = makeEnv({
    slots: 2,
    model: gptOssOnA,
    device: deviceA(),
    qualityReport: null,
    qualityEvidence: { trusted: true, observations: strictObservations({ modelId: 'gpt-oss:20b', modelDigest: gptOss.digest, taskClasses: ['repo_summary'], passed: 16, total: 16 }) },
  });
  const explicitDecision = explicit.admission.acquire({ runId: 'gpt-3', taskClass: 'repo_summary' });
  assert.equal(explicitDecision.decision, 'allowed');
  assert.equal(explicitDecision.quality.qualified, true);
});

test('W873 quality: qualification is re-evaluated on later ticks — losing evidence blocks renewal', () => {
  let evidence = strictObservations({ taskClasses: ['repo_summary'], passed: 16, total: 16 });
  const env = makeEnv({
    slots: 1,
    policy: policyFor(1),
    leaseTtlMs: 1000,
    qualityReport: null,
    qualitySource: () => (evidence === null ? null : { trusted: true, observations: evidence }),
  });
  const held = env.admission.acquire({ runId: 'run-qd', taskClass: 'repo_summary' });
  assert.equal(held.decision, 'allowed');
  evidence = null;
  env.clock.now += 100;
  const renewed = env.admission.renew({ runId: 'run-qd', lease: held.lease });
  assert.equal(renewed.decision, 'blocked');
  assert.equal(renewed.reasonCode, 'model_qualification_unknown');
  assert.equal(renewed.leaseInvalidated, true);
  assert.equal(env.admission.snapshot().pools[0].activeLeases.length, 0);
});

// ---------------------------------------------------------------------------
// Input validation
// ---------------------------------------------------------------------------

test('W873 validation: malformed requests are rejected with explicit codes and never produce a lease', () => {
  const { admission } = makeEnv({ slots: 2 });
  for (const [input, detail] of [
    [{ taskClass: 'repo_summary' }, 'runId_required'],
    [{ runId: 'r', taskClass: 'not_a_class' }, 'task_class_invalid'],
    [{ runId: 'r', taskClass: 'repo_summary', priority: 1.5 }, 'priority_invalid'],
    [{ runId: 'r', taskClass: 'repo_summary', requiredTier: 'ultra' }, 'required_tier_invalid'],
    [{ runId: 'r', taskClass: 'repo_summary', maxAttempts: 0 }, 'max_attempts_invalid'],
    [{ runId: 'r', taskClass: 'repo_summary', owner: '' }, 'owner_invalid'],
  ]) {
    const d = admission.acquire(input);
    assert.equal(d.decision, 'blocked', JSON.stringify(input));
    assert.equal(d.reasonCode, RC.REQUEST_INVALID);
    assert.equal(d.detail, detail);
    assert.equal(d.lease, null);
  }
  assert.equal(admission.snapshot().pools.length, 0);
  assert.equal(admission.snapshot().counts.active, 0);

  // Unknown request id on renew/complete/cancel is refused.
  assert.equal(admission.renew({ runId: 'nope', leaseId: 'x', fencingToken: 1, attempt: 1 }).reasonCode, RC.LEASE_UNKNOWN);
  assert.equal(admission.complete({ runId: 'nope', leaseId: 'x', fencingToken: 1, attempt: 1 }).reasonCode, RC.LEASE_UNKNOWN);
  assert.equal(admission.cancel({ runId: 'nope' }).reasonCode, RC.LEASE_UNKNOWN);
});
