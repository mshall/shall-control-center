// W873 — goalPromptWorker ↔ local-AI runtime admission gate integration tests.
//
// Deterministic, offline, inference-free. A real coordinator
// (createLocalAIRuntimeAdmission) with fake clock + synthetic telemetry +
// synthetic trusted quality evidence is wired through
// createLocalAIRuntimeAdmissionGate into createGoalPromptWorker. `innerWorker`
// is a controlled stub: reaching it is the assertion that a model/side-effect
// step would have started. No model, DB, network, provider or credential access.
import test from 'node:test';
import assert from 'node:assert/strict';

import { createGoalPromptWorker } from '../src/goalPromptWorker.js';
import {
  createLocalAIRuntimeAdmission,
  createLocalAIRuntimeAdmissionGate,
  localAIRuntimeAdmissionRetryDelayMs,
  resolveLocalAIRuntimeAdmissionMode,
  LOCAL_AI_RUNTIME_REASON_CODES as RC,
} from '../src/localAIRuntimeAdmission.js';

const GIB = 1024 ** 3;
const T0 = 1_800_000_000_000;
const QWEN_ID = 'qwen2.5:0.5b';
const QWEN_DIGEST = '6467b5fd1dd41b31569d53f7286b0db4250515449471171370b38a96ba2216fc';
const QWEN = Object.freeze({
  id: QWEN_ID,
  digest: QWEN_DIGEST,
  weightsBytes: 397822176,
  contextTokensPerSlot: 2048,
  measuredParallelism: { maxConcurrent: 4, testedLevels: [1, 2, 3, 4], deviceId: 'device-b', modelId: QWEN_ID, contextTokensPerSlot: 2048 },
});
const QUALIFIED_REPORT = Object.freeze({
  trusted: true,
  modelId: QWEN_ID,
  modelDigest: QWEN_DIGEST,
  qualifiedTaskClasses: ['repo_summary', 'docs_prep', 'review_prep', 'structured_extraction', 'codegen', 'tool_driving'],
  qualifiedQualityTiers: ['low', 'standard', 'high'],
});

const sleep = (ms) => new Promise((resolve) => { const t = setTimeout(resolve, ms); t.unref?.(); });

function makeDeviceState(overrides = {}) {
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

function makeAdmission(options = {}) {
  const clock = { now: options.now ?? T0 };
  const state = { device: makeDeviceState(options.deviceOverrides) };
  const nowFn = options.nowFn ?? (() => clock.now);
  const observedAtOffset = options.observedAtOffset ?? -1000;
  const admission = createLocalAIRuntimeAdmission({
    now: nowFn,
    telemetrySnapshot: () => ({ ...state.device, observedAt: nowFn() + observedAtOffset }),
    model: options.model ?? QWEN,
    ...(options.qualityReport === null ? {} : { qualityReport: options.qualityReport ?? QUALIFIED_REPORT }),
    slots: options.slots ?? 2,
    ...(options.policy ? { policy: options.policy } : {}),
    leaseTtlMs: options.leaseTtlMs ?? 1000,
    maxLeaseTtlMs: options.maxLeaseTtlMs ?? 10000,
  });
  return { admission, clock, state };
}

// Server-owned classifier for the tests: only rows explicitly marked
// `local_model_run: true` are classified as local-model executions.
function classifyRun(run) {
  if (!run || run.local_model_run !== true) return null;
  return { taskClass: run.task_class ?? 'repo_summary', modelId: run.capacity_model ?? QWEN_ID };
}

function makeGate(admission, options = {}) {
  const deferrals = [];
  const gate = createLocalAIRuntimeAdmissionGate({
    admission,
    mode: options.mode ?? 'governed',
    classifyRun: options.classifyRun ?? classifyRun,
    deferRetry: (run, delayMs) => { deferrals.push({ id: run.id, delayMs }); return true; },
    retry: options.retry ?? { baseDelayMs: 1000, maxDelayMs: 4000 },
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

function makeHarness({ localGate = null, swarmGate = null, boundary = null } = {}) {
  const events = [];
  const record = (name, ...args) => { events.push([name, ...args]); };
  const state = { rows: new Map() };
  const runtimeStub = {
    observePromptRun: (...args) => record('observePromptRun', ...args),
    observePromptOutcome: (...args) => record('observePromptOutcome', ...args),
    watchdogAdmissionDecision: () => null,
    watchdogRecovery: { abandonPromptRecovery: (...args) => record('abandonPromptRecovery', ...args) },
  };
  const live = {
    runtime: runtimeStub,
    spending: null,
    unifiedSpendingOn: false,
    boundary,
    boundaryFacadeOn: boundary !== null,
    policy: { isEnforced: () => false },
    lifecycle: null,
  };
  const env = {
    readPromptRun: (id) => state.rows.get(id) ?? null,
    queue: {
      restoreGroomedPrompt: (row) => ({ row: state.rows.get(row.id) ?? row, changed: false }),
      promptDispatchBlockers: () => [],
      holdMetadataForBlockers: (...args) => record('holdMetadataForBlockers', ...args),
      goalAttachmentRowsForPrompt: () => [],
      runActorId: () => 'actor_w873',
    },
    goals: { claimDispatch: () => { throw new Error('goal claim not expected in this harness'); } },
    GoalError: TestGoalError,
    pushStep: (id, label, text) => record('pushStep', id, label, text),
    ...(localGate ? { localAIAdmission: localGate } : {}),
    ...(swarmGate ? { swarmAdmission: swarmGate } : {}),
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
  return { worker: createGoalPromptWorker(env), state, events, record };
}

function makeBoundary() {
  const calls = { claim: 0, authorize: 0, release: [] };
  return {
    calls,
    boundary: {
      claimPrompt: () => { calls.claim += 1; return { allowed: true, disposition: 'allowed', spending: { allowed: true } }; },
      authorizePromptDispatch: () => { calls.authorize += 1; return { allowed: true, disposition: 'allowed' }; },
      releasePromptClaim: (id, details) => { calls.release.push({ id, ...details }); return { released: true }; },
    },
  };
}

const row = (id, overrides = {}) => ({
  id, status: 'running', attempts: 1, work_item_id: null,
  local_model_run: false, task_class: 'repo_summary', ...overrides,
});

// ---------------------------------------------------------------------------
// Gate construction / mode handling
// ---------------------------------------------------------------------------

test('W873 gate: governed requires a server-owned classifier; off is explicit; request ids are attempt-scoped', () => {
  const { admission } = makeAdmission();
  assert.equal(resolveLocalAIRuntimeAdmissionMode('governed'), 'governed');
  assert.equal(resolveLocalAIRuntimeAdmissionMode('off'), 'off');
  assert.throws(() => resolveLocalAIRuntimeAdmissionMode('compat'), (error) => error.code === 'local_ai_admission/invalid_mode');
  assert.throws(() => createLocalAIRuntimeAdmissionGate({ admission }), (error) => error.code === 'local_ai_admission/invalid_classifier');
  assert.throws(() => createLocalAIRuntimeAdmissionGate({ admission, mode: 'governed', classifyRun: 'nope' }), /classifyRun/);

  const offGate = createLocalAIRuntimeAdmissionGate({ admission, mode: 'off' });
  assert.equal(offGate.mode, 'off');
  assert.equal(offGate.requestForRun(row('p1', { local_model_run: true })), null, 'off never classifies a run as gated');

  const { gate } = makeGate(admission);
  assert.equal(gate.mode, 'governed');
  assert.equal(gate.ttlMs, 1000);
  assert.equal(gate.requestForRun(row('p1', { local_model_run: false })), null, 'non-local run is not gated');
  const first = gate.requestForRun(row('p1', { local_model_run: true, attempts: 1, task_class: 'codegen' }));
  const second = gate.requestForRun(row('p1', { local_model_run: true, attempts: 2, task_class: 'codegen' }));
  assert.equal(first.runId, 'local-ai-prompt:p1:attempt-1');
  assert.equal(second.runId, 'local-ai-prompt:p1:attempt-2');
  assert.notEqual(first.runId, second.runId, 'a scheduler retry is a fresh, non-terminal request id');
  assert.equal(first.taskClass, 'codegen');
  assert.equal(first.modelId, QWEN_ID);

  // Bounded exponential backoff.
  assert.equal(localAIRuntimeAdmissionRetryDelayMs(1), 1000);
  assert.equal(localAIRuntimeAdmissionRetryDelayMs(2), 2000);
  assert.equal(localAIRuntimeAdmissionRetryDelayMs(3), 4000);
  assert.equal(localAIRuntimeAdmissionRetryDelayMs(10), 30000);
  assert.equal(localAIRuntimeAdmissionRetryDelayMs(0), 1000);
  assert.equal(localAIRuntimeAdmissionRetryDelayMs(10, { baseDelayMs: 50, maxDelayMs: 250 }), 250);
});

// ---------------------------------------------------------------------------
// Worker pre-dispatch behaviour
// ---------------------------------------------------------------------------

test('W873 worker: non-local run and absent gate are untouched; local run holds a fenced lease across innerWorker and completes it', async () => {
  const f = makeAdmission({ slots: 2 });
  const { gate, deferrals } = makeGate(f.admission);
  const h = makeHarness({ localGate: gate, boundary: makeBoundary().boundary });

  // Non-local row: classifier returns null → no local gate interaction.
  const nonLocalRow = row('pr-plain', { local_model_run: false });
  h.state.rows.set(nonLocalRow.id, nonLocalRow);
  let innerCalls = 0;
  const nonLocal = await h.worker(nonLocalRow, {}, async () => { innerCalls += 1; return { status: 'completed' }; });
  assert.equal(nonLocal.status, 'completed');
  assert.equal(innerCalls, 1);
  assert.equal(f.admission.snapshot().counts.active, 0);
  assert.equal(f.admission.snapshot().pools.length, 0);
  assert.equal(eventsContain(h.events, 'Local AI admission'), false);

  // Local row: lease is active while innerWorker runs, released on success.
  const localRow = row('pr-local-1', { local_model_run: true, task_class: 'repo_summary' });
  h.state.rows.set(localRow.id, localRow);
  let activeDuringInner = -1;
  let innerRunId = null;
  const inner = async (restored) => {
    innerCalls += 1;
    innerRunId = restored.id;
    activeDuringInner = f.admission.snapshot().pools[0].activeLeases.length;
    return { status: 'completed' };
  };
  const outcome = await h.worker(localRow, {}, inner);
  assert.equal(outcome.status, 'completed');
  assert.equal(innerRunId, 'pr-local-1');
  assert.equal(innerCalls, 2);
  assert.equal(activeDuringInner, 1, 'local lease is held while the inner worker executes');
  const snap = f.admission.snapshot();
  assert.equal(snap.counts.active, 0, 'local lease released in finally');
  assert.equal(snap.counts.completed, 1);
  assert.equal(snap.pools[0].activeLeases.length, 0);
  assert.equal(deferrals.length, 0);
  const step = h.events.find((e) => e[0] === 'pushStep' && e[2] === 'Local AI admission');
  assert.ok(step, 'admission is audited through pushStep');
  assert.match(step[3], /^admitted: slot local-slot-1 · attempt 1 · expiresAt /);
  const boundary = h.events.some((e) => e[0] === 'observePromptOutcome');
  assert.equal(boundary, true, 'existing worker outcome observation still runs');
});

test('W873 worker: unknown quality (no trusted evidence) blocks before innerWorker, releases the claim reservation and never defers', async () => {
  const f = makeAdmission({ slots: 2, qualityReport: null });
  const { gate, deferrals } = makeGate(f.admission);
  const b = makeBoundary();
  const h = makeHarness({ localGate: gate, boundary: b.boundary });
  const localRow = row('pr-local-blocked', { local_model_run: true, task_class: 'codegen' });
  h.state.rows.set(localRow.id, localRow);
  let innerCalls = 0;
  const outcome = await h.worker(localRow, {}, async () => { innerCalls += 1; return { status: 'completed' }; });
  assert.equal(innerCalls, 0, 'innerWorker must not run for a blocked local admission');
  assert.equal(outcome.status, 'blocked');
  assert.equal(outcome.code, 'model_qualification_unknown');
  assert.match(outcome.error, /local AI admission blocked: model_qualification_unknown/);
  assert.equal(outcome.localAIAdmission.decision, 'blocked');
  assert.equal(outcome.localAIAdmission.reasonCode, 'model_qualification_unknown');
  assert.equal(outcome.localAIAdmission.detail, 'no_trusted_quality_report');
  assert.equal(deferrals.length, 0, 'blocked is terminal, not a queued retry');
  assert.equal(b.calls.claim, 1, 'policy/budget claim happened before the local gate');
  assert.equal(b.calls.release.length, 1, 'claim reservation released on local block');
  assert.match(b.calls.release[0].reason, /local AI admission blocked before dispatch/);
  const abandoned = h.events.find((e) => e[0] === 'abandonPromptRecovery');
  assert.ok(abandoned, 'terminal local block abandons an open recovery checkpoint');
  assert.match(String(abandoned[2]?.reason ?? ''), /local AI admission blocked: model_qualification_unknown/);
  const step = h.events.find((e) => e[0] === 'pushStep' && e[2] === 'Local AI admission');
  assert.match(step[3], /^blocked: model_qualification_unknown · no_trusted_quality_report/);
  const snap = f.admission.snapshot();
  assert.equal(snap.counts.active, 0);
  assert.equal(snap.pools.length, 0, 'blocked before any pool/lease state exists');
});

test('W873 worker: CI/thermal deferral returns queued with bounded retry, schedules scheduled_for retry, never calls innerWorker; clearing telemetry admits the retry', async () => {
  const f = makeAdmission({ slots: 2, deviceOverrides: { ci: { running: 1, pending: 0 } } });
  const { gate, deferrals } = makeGate(f.admission);
  const b = makeBoundary();
  const h = makeHarness({ localGate: gate, boundary: b.boundary });
  const localRow = row('pr-local-defer', { local_model_run: true, task_class: 'repo_summary' });
  h.state.rows.set(localRow.id, localRow);
  let innerCalls = 0;
  const first = await h.worker(localRow, {}, async () => { innerCalls += 1; return { status: 'completed' }; });
  assert.equal(innerCalls, 0, 'innerWorker must not run while CI defers local admission');
  assert.equal(first.status, 'queued');
  assert.equal(first.code, 'local_ai_admission/deferred');
  assert.equal(first.retryAfterMs, 1000, 'attempt 1 backoff = base delay');
  assert.equal(first.error, 'local AI admission deferred: defer_ci_priority');
  assert.equal(first.localAIAdmission.decision, 'deferred');
  assert.equal(first.localAIAdmission.reasonCode, 'defer_ci_priority');
  assert.deepEqual(deferrals, [{ id: 'pr-local-defer', delayMs: 1000 }], 'uses the existing scheduled_for retry hook');
  assert.equal(b.calls.release.length, 1, 'claim reservation released on deferral');
  assert.match(b.calls.release[0].reason, /local AI admission deferred before dispatch/);
  const snapDeferred = f.admission.snapshot();
  assert.equal(snapDeferred.counts.active, 0);
  assert.equal(snapDeferred.pools[0].activeLeases.length, 0);
  assert.equal(snapDeferred.counts.waiting, 1);

  // Retry scheduling: same row, next scheduler attempt (attempts=2) uses a new
  // request id; backoff doubles (1000 → 2000), still bounded by maxDelayMs.
  const retryRow = { ...localRow, attempts: 2 };
  h.state.rows.set(retryRow.id, retryRow);
  const second = await h.worker(retryRow, {}, async () => { innerCalls += 1; return { status: 'completed' }; });
  assert.equal(second.status, 'queued');
  assert.equal(second.retryAfterMs, 2000);
  assert.deepEqual(deferrals[1], { id: 'pr-local-defer', delayMs: 2000 });
  // The previous attempt's still-pending request was superseded (cancelled),
  // so a ghost waiter cannot be auto-started later and hold a slot unused.
  assert.equal(f.admission.snapshot().counts.cancelled, 1);
  assert.equal(f.admission.snapshot().counts.waiting, 1);

  // Thermal critical also defers (queued); no lease issued.
  f.clock.now += 10;
  f.state.device = makeDeviceState({ thermal: 'critical' });
  const thirdRow = { ...localRow, attempts: 3 };
  h.state.rows.set(thirdRow.id, thirdRow);
  const third = await h.worker(thirdRow, {}, async () => { innerCalls += 1; return { status: 'completed' }; });
  assert.equal(third.status, 'queued');
  assert.equal(third.retryAfterMs, 4000);
  assert.equal(third.localAIAdmission.reasonCode, 'defer_thermal');
  assert.equal(innerCalls, 0);

  // Device recovers: attempt 4 is admitted and completes; lease released.
  f.state.device = makeDeviceState();
  const fourthRow = { ...localRow, attempts: 4 };
  h.state.rows.set(fourthRow.id, fourthRow);
  let activeDuringInner = -1;
  const fourth = await h.worker(fourthRow, {}, async () => {
    innerCalls += 1;
    activeDuringInner = f.admission.snapshot().pools[0].activeLeases.length;
    return { status: 'completed' };
  });
  assert.equal(fourth.status, 'completed');
  assert.equal(innerCalls, 1);
  assert.equal(activeDuringInner, 1);
  assert.equal(fourth.retryAfterMs, undefined);
  const snapFinal = f.admission.snapshot();
  assert.equal(snapFinal.counts.active, 0);
  assert.equal(snapFinal.counts.completed, 1);
});

test('W873 worker: unqualified w818-style evidence blocks local prompts; trusted qualified evidence on the same coordinator allows', async () => {
  const f = makeAdmission({ slots: 2, qualityReport: null });
  const { gate, deferrals } = makeGate(f.admission);
  const h = makeHarness({ localGate: gate });
  const localRow = row('pr-local-q', { local_model_run: true, task_class: 'repo_summary' });
  h.state.rows.set(localRow.id, localRow);
  let innerCalls = 0;
  const blocked = await h.worker(localRow, {}, async () => { innerCalls += 1; return { status: 'completed' }; });
  assert.equal(innerCalls, 0);
  assert.equal(blocked.status, 'blocked');
  assert.equal(blocked.code, 'model_qualification_unknown');
  assert.equal(deferrals.length, 0);

  // A caller-supplied trusted report is honoured without any code change.
  const trusted = makeAdmission({ slots: 2 });
  const trustedGate = makeGate(trusted.admission);
  const h2 = makeHarness({ localGate: trustedGate.gate });
  h2.state.rows.set(localRow.id, localRow);
  const allowed = await h2.worker(localRow, {}, async () => { innerCalls += 1; return { status: 'completed' }; });
  assert.equal(allowed.status, 'completed');
  assert.equal(innerCalls, 1);
  assert.equal(trusted.admission.snapshot().counts.completed, 1);
  assert.equal(trusted.admission.snapshot().counts.active, 0);
});

test('W873 worker: failed, cancelled and thrown innerWorker outcomes release the local lease (no leak); next attempt can acquire', async () => {
  const f = makeAdmission({ slots: 1, policy: { concurrency: { maxSlots: 1 }, broker: { maxSlots: 1 } } });
  const { gate } = makeGate(f.admission);
  const h = makeHarness({ localGate: gate });

  // failed outcome → failure release
  const failedRow = row('pr-fail', { local_model_run: true });
  h.state.rows.set(failedRow.id, failedRow);
  const failed = await h.worker(failedRow, {}, async () => ({ status: 'failed', error: 'model error' }));
  assert.equal(failed.status, 'failed');
  let snap = f.admission.snapshot();
  assert.equal(snap.counts.active, 0);
  assert.equal(snap.counts.failed, 1);
  assert.equal(snap.pools[0].activeLeases.length, 0);

  // thrown error → failure release, error still propagates
  const thrownRow = row('pr-throw', { local_model_run: true });
  h.state.rows.set(thrownRow.id, thrownRow);
  await assert.rejects(h.worker(thrownRow, {}, async () => { throw new Error('boom'); }), /boom/);
  snap = f.admission.snapshot();
  assert.equal(snap.counts.active, 0);
  assert.equal(snap.counts.failed, 2);
  assert.equal(snap.pools[0].activeLeases.length, 0);

  // cancelled outcome → cancelled release
  const cancelledRow = row('pr-cancel', { local_model_run: true });
  h.state.rows.set(cancelledRow.id, cancelledRow);
  const cancelled = await h.worker(cancelledRow, {}, async () => ({ status: 'cancelled' }));
  assert.equal(cancelled.status, 'cancelled');
  snap = f.admission.snapshot();
  assert.equal(snap.counts.active, 0);
  assert.equal(snap.counts.cancelled, 1);

  // Slot is reusable by a verified run after all three release paths.
  const okRow = row('pr-ok', { local_model_run: true });
  h.state.rows.set(okRow.id, okRow);
  const ok = await h.worker(okRow, {}, async () => ({ status: 'verified' }));
  assert.equal(ok.status, 'verified');
  snap = f.admission.snapshot();
  assert.equal(snap.counts.active, 0);
  assert.equal(snap.counts.completed, 1);
  assert.equal(snap.pools[0].activeLeases.length, 0);
});

test('W873 worker: swarm admission denied after local lease acquired → local lease released (no leak) and the next scheduler attempt acquires a fresh lease', async () => {
  const f = makeAdmission({ slots: 2 });
  const { gate } = makeGate(f.admission);
  const swarmDeferrals = [];
  let swarmAdmitted = false;
  const swarmGate = {
    deviceId: 'test-device',
    renewEveryMs: 100000,
    admission: {
      acquire: () => (swarmAdmitted
        ? { admitted: true, lease: { leaseId: 'swarm-lease-1', fencingToken: 1, agentId: 'prompt-run:x' } }
        : { admitted: false, decision: 'denied', reasonCode: 'max-global', lease: null }),
      renew: () => ({ renewed: true }),
      release: () => ({ released: true }),
    },
    requestForRun: (run) => ({ agentId: `prompt-run:${run.id}`, deviceId: 'test-device', role: 'worker', priority: 'normal' }),
    retryDelayMs: () => 1000,
    deferRetry: (run, delayMs) => { swarmDeferrals.push({ id: run.id, delayMs }); return true; },
  };
  const h = makeHarness({ localGate: gate, swarmGate });
  const localRow = row('pr-swarm-defer', { local_model_run: true });
  h.state.rows.set(localRow.id, localRow);
  let innerCalls = 0;
  const first = await h.worker(localRow, {}, async () => { innerCalls += 1; return { status: 'completed' }; });
  assert.equal(first.status, 'queued');
  assert.equal(first.code, 'swarm_admission/deferred');
  assert.equal(innerCalls, 0);
  assert.equal(swarmDeferrals.length, 1);
  let snap = f.admission.snapshot();
  assert.equal(snap.counts.active, 0, 'local lease must not leak when swarm defers');
  assert.equal(snap.pools[0].activeLeases.length, 0);
  const steps = h.events.filter((e) => e[0] === 'pushStep' && e[2] === 'Local AI admission');
  assert.ok(steps.some((e) => /^admitted:/.test(e[3])), 'local lease was admitted before swarm check');
  assert.ok(steps.some((e) => /^lease release refused/.test(e[3])) === false);

  // Next scheduler attempt: new attempt-scoped request id → admitted again,
  // swarm now admits → innerWorker runs and both leases release.
  swarmAdmitted = true;
  const retryRow = { ...localRow, attempts: 2 };
  h.state.rows.set(retryRow.id, retryRow);
  let activeDuringInner = -1;
  const second = await h.worker(retryRow, {}, async () => {
    innerCalls += 1;
    activeDuringInner = f.admission.snapshot().pools[0].activeLeases.length;
    return { status: 'completed' };
  });
  assert.equal(second.status, 'completed');
  assert.equal(innerCalls, 1);
  assert.equal(activeDuringInner, 1);
  snap = f.admission.snapshot();
  assert.equal(snap.counts.active, 0);
  assert.equal(snap.counts.completed, 1);
});

test('W873 worker: mode off gate is inert; a classifier error or thrown gate fails closed (blocked, no innerWorker)', async () => {
  const f = makeAdmission({ slots: 2 });
  const { gate } = makeGate(f.admission, { mode: 'off' });
  const h = makeHarness({ localGate: gate });
  const localRow = row('pr-local-off', { local_model_run: true });
  h.state.rows.set(localRow.id, localRow);
  let innerCalls = 0;
  const offOutcome = await h.worker(localRow, {}, async () => { innerCalls += 1; return { status: 'completed' }; });
  assert.equal(offOutcome.status, 'completed');
  assert.equal(innerCalls, 1);
  assert.equal(f.admission.snapshot().pools.length, 0, 'mode off performs no local admission');

  // Classifier throws → fail closed blocked with local_ai_admission_error.
  const throwingGate = {
    mode: 'governed',
    admission: f.admission,
    requestForRun: () => { throw new Error('classifier exploded'); },
  };
  const hThrow = makeHarness({ localGate: throwingGate });
  hThrow.state.rows.set(localRow.id, localRow);
  const throwOutcome = await hThrow.worker(localRow, {}, async () => { innerCalls += 1; return { status: 'completed' }; });
  assert.equal(innerCalls, 1, 'innerWorker not called on classifier error');
  assert.equal(throwOutcome.status, 'blocked');
  assert.equal(throwOutcome.code, 'local_ai_admission_error');
  assert.equal(throwOutcome.localAIAdmission.detail, 'classifier exploded');

  // Acquire throws → fail closed blocked with local_ai_admission_error.
  const brokenAdmission = { ...f.admission, acquire: () => { throw new Error('gate exploded'); } };
  const brokenGate = createLocalAIRuntimeAdmissionGate({ admission: brokenAdmission, classifyRun });
  const hBroken = makeHarness({ localGate: brokenGate });
  hBroken.state.rows.set(localRow.id, localRow);
  const brokenOutcome = await hBroken.worker(localRow, {}, async () => { innerCalls += 1; return { status: 'completed' }; });
  assert.equal(innerCalls, 1, 'innerWorker not called on gate error');
  assert.equal(brokenOutcome.status, 'blocked');
  assert.equal(brokenOutcome.code, 'local_ai_admission_error');
  assert.match(brokenOutcome.localAIAdmission.detail, /^gate_error:/);
});

test('W873 worker: local lease renewal piggybacks on the existing global-swarm renewal interval (no new timer) and keeps a long run alive', async () => {
  // Real clock for this one test: lease TTL 80 ms, renewals every 15 ms on the
  // swarm timer, innerWorker runs ~220 ms — the lease must be renewed several
  // times and still complete cleanly.
  const renewCalls = [];
  const realClock = makeAdmission({ slots: 1, nowFn: () => Date.now(), leaseTtlMs: 80, maxLeaseTtlMs: 10000 });
  const spiedAdmission = {
    ...realClock.admission,
    renew: (input) => { renewCalls.push(input); return realClock.admission.renew(input); },
  };
  const gate = createLocalAIRuntimeAdmissionGate({
    admission: spiedAdmission,
    mode: 'governed',
    classifyRun,
    deferRetry: () => true,
  });
  const swarmRenewCalls = [];
  const swarmGate = {
    deviceId: 'test-device',
    renewEveryMs: 15,
    admission: {
      acquire: () => ({ admitted: true, lease: { leaseId: 'swarm-lease-timer', fencingToken: 1, agentId: 'prompt-run:timer' } }),
      renew: (input) => { swarmRenewCalls.push(input); return { renewed: true }; },
      release: () => ({ released: true }),
    },
    requestForRun: (run) => ({ agentId: `prompt-run:${run.id}`, deviceId: 'test-device', role: 'worker', priority: 'normal' }),
    retryDelayMs: () => 1000,
    deferRetry: () => true,
  };
  const h = makeHarness({ localGate: gate, swarmGate });
  const timerRow = row('pr-local-timer', { local_model_run: true });
  h.state.rows.set(timerRow.id, timerRow);
  let leaseActiveInsideInner = false;
  const outcome = await h.worker(timerRow, {}, async () => {
    await sleep(220);
    const snap = realClock.admission.snapshot();
    leaseActiveInsideInner = snap.pools[0]?.activeLeases.length === 1;
    return { status: 'completed' };
  });
  assert.equal(outcome.status, 'completed');
  assert.ok(swarmRenewCalls.length >= 3, `swarm renewal timer ticked (${swarmRenewCalls.length})`);
  assert.ok(renewCalls.length >= 3, `local lease renewed on the same existing interval (${renewCalls.length})`);
  assert.equal(leaseActiveInsideInner, true, 'local lease still held after TTL would have expired without renewal');
  const refused = h.events.filter((e) => e[0] === 'pushStep' && e[2] === 'Local AI admission' && /refused|error/.test(e[3]));
  assert.equal(refused.length, 0, 'no local renewal was refused or errored');
  // The local renewals carried the same fenced lease identity.
  for (const call of renewCalls) {
    assert.equal(call.fencingToken, 1);
    assert.equal(call.attempt, 1);
    assert.match(call.runId, /^local-ai-prompt:pr-local-timer:attempt-1$/);
  }
  const snapFinal = realClock.admission.snapshot();
  assert.equal(snapFinal.counts.active, 0);
  assert.equal(snapFinal.counts.completed, 1);
  assert.equal(snapFinal.pools[0].activeLeases.length, 0);
});

function eventsContain(events, label) {
  return events.some((e) => e[0] === 'pushStep' && e[2] === label);
}
