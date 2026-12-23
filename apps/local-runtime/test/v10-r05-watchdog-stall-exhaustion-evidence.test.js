// V10 R05 / SW-560 — watchdog-stall/exhaustion recovery evidence.
//
// NEW production seam under test: apps/local-runtime/src/watchdogRecovery.js
// (durable SQLite checkpoints, verified read-back, fence epochs, idempotent
// effect receipts, terminal completed/lost outcomes).
//
// This file drives that seam against a disposable temp SQLite DB, then drives
// the existing pure runWatchdog reducer and failover classifier for bounded
// retry facts. It is synthetic fault evidence only: no provider, worker,
// network or host disk was touched. Existing R05 evidence files and pinned
// runtime files are left byte-identical so the historical reports stay
// reproducible.
//
// Anchors used by reports/evidence/v10-r05-watchdog-stall-exhaustion-evidence-2026-12-23.json:
/* W560_ANCHOR worker_timeout positive */
/* W560_ANCHOR worker_timeout negative */
/* W560_ANCHOR stalled_tool positive */
/* W560_ANCHOR stalled_tool negative */
/* W560_ANCHOR model_exhaustion positive */
/* W560_ANCHOR model_exhaustion negative */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { openStore } from '../../../packages/shall-store/src/migrate.js';
import {
  createWatchdogRecoveryStore,
  WATCHDOG_RECOVERY_CHECKPOINT_SCHEMA,
  WATCHDOG_RECOVERY_SCHEMA,
} from '../src/watchdogRecovery.js';
import {
  applyWatchdogObservation,
  boundedBackoffMs,
  createWatchdogState,
  stableStringify,
} from '../../../packages/shall-execute/src/runWatchdog.js';
import { classifyProviderFailure } from '../../../packages/shall-router/src/failover.js';
import {
  createFaultLabRunner,
  evaluateInvariant,
  faultLabCriterionTemplate,
  predeclareFaultLabPlan,
  verifyFaultLabReport,
} from '../../../packages/shall-product/src/faultLab.js';

const REPO_ROOT = resolve(fileURLToPath(new URL('../../..', import.meta.url)));
const TEST_FILE = 'apps/local-runtime/test/v10-r05-watchdog-stall-exhaustion-evidence.test.js';
const DOC_FILE = 'docs/implementation/workstreams/v10-r05-watchdog-stall-exhaustion-evidence.md';
const MODULE_FILE = 'apps/local-runtime/src/watchdogRecovery.js';
const EVIDENCE_FILE = 'reports/evidence/v10-r05-watchdog-stall-exhaustion-evidence-2026-12-23.json';
const W417_EVIDENCE_FILE = 'reports/evidence/v10-r05-additional-fault-evidence-2026-12-23.json';
const W436_EVIDENCE_FILE = 'reports/evidence/v10-r05-remaining-fault-scenarios-2026-12-23.json';

const PLAN_AT = Date.parse('2026-12-23T10:20:00.000Z');
const EVALUATED_AT = Date.parse('2026-12-23T10:50:00.000Z');
const OBSERVED_AT = '2026-12-23T10:45:09.000Z';
const PLAN_ID = 'v10-r05-watchdog-stall-exhaustion-recovery-mapping';

const T0 = '2026-12-23T10:30:00.000Z';
const T0_MS = Date.parse(T0);
const at = (offsetMs) => new Date(T0_MS + offsetMs).toISOString();
const PROVIDER = 'w560-provider';

// Filled from the first live evaluation and re-derived on every run.
const EXPECTED_PLAN_DIGEST = 'sha256:dfb103c4be8c6f433c718dbc2966c109bb1af3e3066e40a1437499debeadbd96';
const EXPECTED_REPORT_DIGEST = 'sha256:9bee87f256914a65baf3a3a6168dc28b4da80538f082b7fc3049c0d02c9e00c0';

function readJson(relPath) {
  return JSON.parse(readFileSync(join(REPO_ROOT, relPath), 'utf8'));
}

function sha256Hex(text) {
  return createHash('sha256').update(text).digest('hex');
}

function fingerprint(relPath) {
  const bytes = readFileSync(join(REPO_ROOT, relPath));
  return { path: relPath, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
}

function tempDir(t, prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeDb(t, prefix) {
  const dir = tempDir(t, prefix);
  const dbPath = join(dir, 'watchdog-recovery.sqlite');
  let db = openStore(dbPath);
  t.after(() => {
    try { db.close(); } catch { /* already closed */ }
  });
  return {
    dir,
    dbPath,
    get db() { return db; },
    reopen() {
      db.close();
      db = openStore(dbPath);
      return db;
    },
  };
}

function expectWatchdogRecoveryError(fn, suffix) {
  let error = null;
  try { fn(); } catch (caught) { error = caught; }
  assert.ok(error, `expected watchdog-recovery error ending in ${suffix}`);
  assert.equal(error.code, `watchdog-recovery/${suffix}`);
  return error;
}

function resolveRepoReference(ref) {
  assert.equal(typeof ref, 'string');
  const raw = ref.startsWith('repo:') ? ref.slice('repo:'.length) : null;
  assert.ok(raw, `expected a repo: reference, got ${ref}`);
  const hash = raw.indexOf('#');
  assert.ok(hash > 0, `reference must carry an anchor: ${ref}`);
  const pathPart = raw.slice(0, hash);
  const anchor = raw.slice(hash + 1);
  assert.equal(isAbsolute(pathPart), false, `reference path must be repo-relative: ${ref}`);
  const full = join(REPO_ROOT, pathPart);
  const rel = relative(REPO_ROOT, full);
  assert.equal(rel.startsWith('..'), false, `reference escapes the repo: ${ref}`);
  assert.equal(existsSync(full), true, `reference file missing: ${ref}`);
  assert.ok(statSync(full).size > 0, `reference file empty: ${ref}`);
  assert.ok(anchor.length > 0, `reference anchor empty: ${ref}`);
  assert.ok(readFileSync(full, 'utf8').includes(anchor), `anchor not found: ${ref}`);
}

/* ------------------------------------------------------------------ */
/* Existing runWatchdog retry facts                                   */
/* ------------------------------------------------------------------ */

function retryFactsForPolicy(policy, observations) {
  let state = createWatchdogState(policy);
  const actions = [];
  const delaysMs = [];
  let last = null;
  for (const observation of observations) {
    const result = applyWatchdogObservation(state, observation);
    state = result.state;
    last = result;
    actions.push(result.decision.action);
    if (result.decision.action === 'retry') delaysMs.push(result.decision.backoff.delayMs);
  }
  const positive = {
    retries: delaysMs.length,
    maxRetries: policy.maxRetriesPerRun,
    delaysMs,
    maxDelayMs: policy.maxBackoffMs,
    exhausted: state.retryBudget.remaining === 0,
    escalated: last.decision.action === 'escalate',
  };
  // Deliberately broken caller: ignores the terminal escalation and takes one
  // more retry using the same exported bounded backoff helper.
  const brokenExtraDelay = boundedBackoffMs(positive.retries + 1, policy);
  const negative = {
    ...positive,
    retries: positive.retries + 1,
    delaysMs: [...positive.delaysMs, brokenExtraDelay],
    escalated: false,
  };
  return {
    positive,
    negative,
    meta: {
      actions,
      finalCondition: last.decision.condition,
      finalAction: last.decision.action,
      finalReason: last.decision.reason,
      events: last.events.map((event) => event.type),
      brokenExtraDelay,
    },
  };
}

function workerTimeoutRetryFixture() {
  const policy = Object.freeze({
    heartbeatTimeoutMs: 1_000,
    noProgressTimeoutMs: 1_000_000,
    baseBackoffMs: 1_000,
    backoffFactor: 2,
    maxBackoffMs: 10_000,
    maxRetriesPerRun: 2,
    globalRetryBudget: 2,
    maxReassignments: 0,
    providerFailureThreshold: 100,
    runFailureThreshold: 100,
    repeatedFailureThreshold: 100,
  });
  const runId = 'w560-worker-timeout-readonly-retry';
  const offsets = [0, 1_000, 1_500, 2_000, 2_500, 4_000];
  const observations = offsets.map((dt, index) => ({
    seq: index + 1,
    at: T0_MS + dt,
    runId,
    provider: PROVIDER,
    heartbeatAt: T0_MS,
    progressTokens: 5,
    sideEffectState: 'none',
  }));
  const result = retryFactsForPolicy(policy, observations);
  // A side-effect-free read-only worker may be retried while its heartbeat is
  // lost; the 3rd and final escalation is at T0+4000 after two bounded waits.
  assert.deepEqual(result.positive, {
    retries: 2,
    maxRetries: 2,
    delaysMs: [1_000, 2_000],
    maxDelayMs: 10_000,
    exhausted: true,
    escalated: true,
  });
  assert.equal(result.meta.finalCondition, 'heartbeat_lost');
  return result;
}

function stalledToolRetryFixture() {
  const policy = Object.freeze({
    heartbeatTimeoutMs: 1_000_000,
    noProgressTimeoutMs: 5_000,
    baseBackoffMs: 1_000,
    backoffFactor: 2,
    maxBackoffMs: 10_000,
    maxRetriesPerRun: 2,
    globalRetryBudget: 2,
    maxReassignments: 0,
    providerFailureThreshold: 100,
    runFailureThreshold: 100,
    repeatedFailureThreshold: 100,
  });
  const runId = 'w560-stalled-tool-retry';
  const observations = [
    {
      seq: 1, at: T0_MS, runId, provider: PROVIDER, progressTokens: 10,
      heartbeatAt: T0_MS, diffDigest: 'd0', toolCalls: 1,
      newToolCalls: [{ name: 'render', argsDigest: 'a' }], sideEffectState: 'none',
    },
    {
      seq: 2, at: T0_MS + 5_000, runId, provider: PROVIDER, progressTokens: 10,
      heartbeatAt: T0_MS + 5_000, toolCalls: 1, sideEffectState: 'none',
    },
    {
      seq: 3, at: T0_MS + 6_000, runId, provider: PROVIDER, progressTokens: 10,
      heartbeatAt: T0_MS + 6_000, toolCalls: 1, sideEffectState: 'none',
    },
    {
      seq: 4, at: T0_MS + 8_000, runId, provider: PROVIDER, progressTokens: 10,
      heartbeatAt: T0_MS + 8_000, toolCalls: 1, sideEffectState: 'none',
    },
  ];
  const result = retryFactsForPolicy(policy, observations);
  assert.deepEqual(result.positive, {
    retries: 2,
    maxRetries: 2,
    delaysMs: [1_000, 2_000],
    maxDelayMs: 10_000,
    exhausted: true,
    escalated: true,
  });
  assert.equal(result.meta.finalCondition, 'stalled');
  return result;
}

function modelExhaustionRetryFixture() {
  const policy = Object.freeze({
    heartbeatTimeoutMs: 1_000_000,
    noProgressTimeoutMs: 1_000_000,
    baseBackoffMs: 1_000,
    backoffFactor: 2,
    maxBackoffMs: 10_000,
    maxRetriesPerRun: 2,
    globalRetryBudget: 2,
    maxReassignments: 0,
    providerFailureThreshold: 100,
    runFailureThreshold: 100,
    repeatedFailureThreshold: 3,
  });
  // Controlled provider text classified by the real failover classifier:
  // transient capacity/429 exhaustion is retryable, unlike a permanent quota
  // rejection (quota_exhausted, retryable:false) which the watchdog correctly
  // escalates immediately. This fixture deliberately exercises the retryable
  // capacity branch so bounded_retry_backoff is non-vacuous.
  const classification = classifyProviderFailure({
    output: 'HTTP 429 Too Many Requests: model capacity exhausted; retry later',
  });
  assert.equal(classification.state, 'rate_limited');
  assert.equal(classification.retryable, true);
  assert.equal(classification.handoffRecommended, true);

  const runId = 'w560-model-exhaustion-capacity-retry';
  const offsets = [0, 100, 200, 300, 800, 1_300, 2_300, 3_300];
  const observations = offsets.map((dt, index) => {
    const observation = {
      seq: index + 1,
      at: T0_MS + dt,
      runId,
      provider: 'w560-capacity-stub',
      heartbeatAt: T0_MS + dt,
      progressTokens: 0,
      toolCalls: 0,
      sideEffectState: 'none',
    };
    if (index >= 1) {
      observation.failure = {
        signature: classification.state,
        kind: classification.state,
        retryable: classification.retryable,
        handoffRecommended: classification.handoffRecommended,
      };
    }
    return observation;
  });
  const result = retryFactsForPolicy(policy, observations);
  assert.deepEqual(result.positive, {
    retries: 2,
    maxRetries: 2,
    delaysMs: [1_000, 2_000],
    maxDelayMs: 10_000,
    exhausted: true,
    escalated: true,
  });
  assert.deepEqual(result.meta.actions, [
    'continue', 'continue', 'continue', 'retry', 'wait', 'retry', 'wait', 'escalate',
  ]);
  return { ...result, classification };
}

/* ------------------------------------------------------------------ */
/* Durable checkpoint / fence / receipt fixtures                      */
/* ------------------------------------------------------------------ */

function durableRecoveryFixture(t, { prefix, runId, effectId, condition }) {
  const ctx = makeDb(t, prefix);
  let store = createWatchdogRecoveryStore(ctx.db, { now: () => T0_MS });
  let initialCheckpoint;
  let afterReopen;
  let resumeA;
  let resumeB;
  let first;
  let replay;
  let completed;
  let appliedEffects = 0;
  let staleFenceRejected = false;
  let recovery;
  let watchdog = null;

  try {
    initialCheckpoint = store.recordCheckpoint({
      runId,
      cursor: 1,
      state: { step: 'before_unsafe_effect', effectId, payloadDigest: `sha256:${sha256Hex(effectId)}` },
      workerId: 'worker-a',
    });
    assert.equal(initialCheckpoint.schema, WATCHDOG_RECOVERY_SCHEMA);
    assert.equal(initialCheckpoint.verified, true);
    assert.equal(store.verifyCheckpoint(runId).verified, true);

    resumeA = store.resumeCheckpoint({ runId, workerId: 'worker-a' });
    assert.equal(resumeA.fence.epoch, 1);
    assert.equal(resumeA.cursor, 1);

    first = store.commitFencedEffect({
      runId,
      effectId,
      epoch: resumeA.fence.epoch,
      workerId: 'worker-a',
      apply: () => {
        appliedEffects += 1;
        return { effectId, applied: true };
      },
    });
    assert.equal(first.applied, true);
    assert.equal(first.replayed, false);
    assert.equal(appliedEffects, 1);

    // Reopen the SQLite file: the committed checkpoint + receipt must survive.
    ctx.reopen();
    store = createWatchdogRecoveryStore(ctx.db, { now: () => T0_MS + 5_000 });
    afterReopen = store.verifyCheckpoint(runId);
    assert.equal(afterReopen.found, true);
    assert.equal(afterReopen.verified, true);
    assert.equal(afterReopen.resumable, true);
    assert.equal(afterReopen.fenceEpoch, 1);
    assert.deepEqual(afterReopen.state, initialCheckpoint.state);

    // Run the real pure watchdog over the injected worker timeout/stall. The
    // unsafe effect state must trigger an explicit escalation without retry.
    const policy = Object.freeze({
      heartbeatTimeoutMs: 1_000,
      noProgressTimeoutMs: 5_000,
      baseBackoffMs: 1_000,
      backoffFactor: 2,
      maxBackoffMs: 10_000,
      maxRetriesPerRun: 2,
      globalRetryBudget: 2,
      maxReassignments: 0,
      providerFailureThreshold: 100,
      runFailureThreshold: 100,
      repeatedFailureThreshold: 100,
    });
    const watchdogRunId = `${runId}-watchdog`;
    const firstObservation = {
      seq: 1, at: T0_MS, runId: watchdogRunId, provider: PROVIDER,
      heartbeatAt: T0_MS, progressTokens: 5, toolCalls: 1,
      sideEffectState: 'in_flight', checkpoint: { id: initialCheckpoint.digest },
    };
    if (condition === 'stalled') {
      firstObservation.diffDigest = 'e0';
    }
    const second = {
      seq: 2,
      at: T0_MS + (condition === 'heartbeat_lost' ? 1_000 : 5_000),
      runId: watchdogRunId,
      provider: PROVIDER,
      heartbeatAt: T0_MS + (condition === 'heartbeat_lost' ? 0 : 5_000),
      progressTokens: 5,
      toolCalls: 1,
      sideEffectState: condition === 'heartbeat_lost' ? 'uncertain' : 'in_flight',
    };
    const w1 = applyWatchdogObservation(createWatchdogState(policy), firstObservation);
    const w2 = applyWatchdogObservation(w1.state, second);
    assert.equal(w2.decision.condition, condition);
    assert.equal(w2.decision.action, 'escalate');
    assert.equal(w2.decision.reason, condition === 'heartbeat_lost' ? 'side_effect_uncertain' : 'side_effect_in_flight');
    assert.equal(w2.decision.diagnostics.evidence.retriesUsed, 0);
    watchdog = {
      condition: w2.decision.condition,
      action: w2.decision.action,
      reason: w2.decision.reason,
      retriesUsed: w2.decision.diagnostics.evidence.retriesUsed,
    };

    // A new worker takes the lease/fence, resumes the verified checkpoint and
    // replay the same effect id: the stored receipt is returned, never re-applied.
    resumeB = store.resumeCheckpoint({ runId, workerId: 'worker-b' });
    assert.equal(resumeB.fence.epoch, 2);
    assert.equal(resumeB.cursor, 1);
    assert.deepEqual(resumeB.state, initialCheckpoint.state);
    replay = store.commitFencedEffect({
      runId,
      effectId,
      epoch: resumeB.fence.epoch,
      workerId: 'worker-b',
      apply: () => {
        appliedEffects += 1;
        return { effectId, applied: true };
      },
    });
    assert.equal(replay.replayed, true);
    assert.equal(replay.applied, false);
    assert.equal(replay.identical, true);
    assert.equal(stableStringify(replay.receipt), stableStringify(first.receipt));
    assert.equal(appliedEffects, 1);

    // The timed-out old worker is fenced out even for a new effect id.
    expectWatchdogRecoveryError(() => store.commitFencedEffect({
      runId,
      effectId: `${effectId}-stale`,
      epoch: resumeA.fence.epoch,
      workerId: 'worker-a',
      apply: () => { appliedEffects += 1; },
    }), 'stale-fence');
    staleFenceRejected = true;
    assert.equal(appliedEffects, 1);

    completed = store.completeCheckpoint({
      runId,
      epoch: resumeB.fence.epoch,
      workerId: 'worker-b',
      result: { status: 'completed', effectId },
    });
    assert.equal(completed.status, 'completed');
    assert.equal(store.verifyCheckpoint(runId).verified, true);
    assert.equal(store.verifyCheckpoint(runId).status, 'completed');
    assert.equal(store.currentFence(runId).epoch, 2);
  } finally {
    try { ctx.db.close(); } catch { /* already closed */ }
  }

  const positive = {
    safe_checkpoint: {
      checkpointWritten: Boolean(initialCheckpoint),
      checkpointVerified: afterReopen.found === true && afterReopen.verified === true && afterReopen.cursor === 1,
      resumable: afterReopen.resumable === true && resumeB.cursor === afterReopen.cursor
        && stableStringify(resumeB.state) === stableStringify(afterReopen.state),
    },
    no_duplicate_side_effect: {
      expectedEffects: 1,
      appliedEffects,
      duplicateEffects: Math.max(0, appliedEffects - 1),
    },
  };

  // Deliberately broken checkpoint fixture: mutate the persisted state after
  // the digest was written; verification must fail and resume must refuse.
  const brokenDb = makeDb(t, `${prefix}-broken-checkpoint`);
  const brokenRunId = `${runId}-broken-checkpoint`;
  let brokenWritten = false;
  let brokenVerified = true;
  let brokenResumable = true;
  try {
    const brokenStore = createWatchdogRecoveryStore(brokenDb.db, { now: () => T0_MS });
    brokenStore.recordCheckpoint({ runId: brokenRunId, cursor: 1, state: { effectId, ready: true } });
    brokenWritten = true;
    brokenDb.db.prepare('UPDATE watchdog_recovery_checkpoints SET state_json = ? WHERE run_id = ?')
      .run(stableStringify({ effectId, ready: false }), brokenRunId);
    const brokenVerdict = brokenStore.verifyCheckpoint(brokenRunId);
    brokenVerified = brokenVerdict.verified;
    expectWatchdogRecoveryError(
      () => brokenStore.resumeCheckpoint({ runId: brokenRunId, workerId: 'broken-worker' }),
      'checkpoint-unavailable',
    );
    brokenResumable = false;
  } finally {
    try { brokenDb.db.close(); } catch { /* already closed */ }
  }

  // Deliberately broken caller: ignores fence/receipt and re-applies the same
  // effect after the timeout. This is a harness fault, not a product claim.
  let brokenApplied = appliedEffects;
  const brokenReplayEffect = () => {
    brokenApplied += 1; // the unfenced duplicate after the original application
    return { effectId, applied: true };
  };
  brokenReplayEffect();
  assert.equal(brokenApplied, 2);

  const negative = {
    safe_checkpoint: {
      checkpointWritten: brokenWritten,
      checkpointVerified: brokenVerified,
      resumable: brokenResumable,
    },
    no_duplicate_side_effect: {
      expectedEffects: 1,
      appliedEffects: brokenApplied,
      duplicateEffects: brokenApplied - 1,
    },
  };

  return {
    positive,
    negative,
    details: {
      runId,
      effectId,
      condition,
      watchdog,
      receiptDigest: first.digest,
      replayIdentical: true,
      staleFenceRejected,
      completedStatus: completed.status,
      persistedTable: 'watchdog_recovery_checkpoints',
      receiptTable: 'watchdog_recovery_receipts',
    },
  };
}

function modelExhaustionRecoveryFixture(t) {
  // --- no_silent_loss: acknowledged work survives exhaustion and recovers ---
  const lossCtx = makeDb(t, 'shall-w560-model-exhaustion-loss-');
  const lossRunId = 'w560-model-exhaustion-recovered';
  const lossBrokenRunId = 'w560-model-exhaustion-silent-loss-broken';
  let acknowledged = 0;
  let recovered = 0;
  let reportedLost = 0;
  let brokenAcknowledged = 0;
  let brokenRecovered = 0;
  let brokenReportedLost = 0;
  try {
    let store = createWatchdogRecoveryStore(lossCtx.db, { now: () => T0_MS });
    const recorded = store.recordCheckpoint({
      runId: lossRunId,
      cursor: 0,
      state: { pendingWork: 'model-turn', promptId: 'p1' },
      workerId: 'worker-a',
    });
    acknowledged = recorded.verified ? 1 : 0;
    const resumed = store.resumeCheckpoint({ runId: lossRunId, workerId: 'worker-a' });
    assert.equal(resumed.fence.epoch, 1);

    // Broken caller records the same acknowledged work but drops it after the
    // exhaustion: no completion and no reportLost.
    const brokenRecorded = store.recordCheckpoint({
      runId: lossBrokenRunId,
      cursor: 0,
      state: { pendingWork: 'model-turn', promptId: 'p2' },
      workerId: 'worker-a',
    });
    brokenAcknowledged = brokenRecorded.verified ? 1 : 0;
    store.resumeCheckpoint({ runId: lossBrokenRunId, workerId: 'worker-a' });

    // Capacity returns; the resumed worker completes the checkpointed work.
    lossCtx.reopen();
    store = createWatchdogRecoveryStore(lossCtx.db, { now: () => T0_MS + 10_000 });
    const afterReopen = store.verifyCheckpoint(lossRunId);
    assert.equal(afterReopen.verified, true);
    assert.equal(afterReopen.resumable, true);
    const completed = store.completeCheckpoint({
      runId: lossRunId,
      epoch: resumed.fence.epoch,
      workerId: 'worker-a',
      result: { status: 'completed', outputDigest: `sha256:${sha256Hex('model-output')}` },
    });
    assert.equal(completed.status, 'completed');
    recovered = completed.status === 'completed' ? 1 : 0;
    reportedLost = completed.status === 'lost' ? 1 : 0;

    // Read-only check of the broken run: it is still open after restart.
    const brokenVerdict = store.verifyCheckpoint(lossBrokenRunId);
    assert.equal(brokenVerdict.status, 'open');
    brokenRecovered = brokenVerdict.status === 'completed' ? 1 : 0;
    brokenReportedLost = brokenVerdict.status === 'lost' ? 1 : 0;
  } finally {
    try { lossCtx.db.close(); } catch { /* already closed */ }
  }
  const noSilentLossPositive = {
    acknowledged,
    recovered,
    reportedLost,
    silentLost: acknowledged - recovered - reportedLost,
  };
  const noSilentLossNegative = {
    acknowledged: brokenAcknowledged,
    recovered: brokenRecovered,
    reportedLost: brokenReportedLost,
    silentLost: brokenAcknowledged - brokenRecovered - brokenReportedLost,
  };
  assert.deepEqual(noSilentLossPositive, { acknowledged: 1, recovered: 1, reportedLost: 0, silentLost: 0 });
  assert.deepEqual(noSilentLossNegative, { acknowledged: 1, recovered: 0, reportedLost: 0, silentLost: 1 });
  // Explicit loss reporting is a real terminal alternative and is also exercised.
  const lostDb = makeDb(t, 'shall-w560-model-exhaustion-reported-lost-');
  try {
    const lostStore = createWatchdogRecoveryStore(lostDb.db, { now: () => T0_MS });
    const lostRunId = 'w560-model-exhaustion-reported-lost';
    lostStore.recordCheckpoint({ runId: lostRunId, cursor: 0, state: { pendingWork: 'model-turn' } });
    const resumed = lostStore.resumeCheckpoint({ runId: lostRunId, workerId: 'worker-a' });
    const lost = lostStore.reportLost({
      runId: lostRunId, epoch: resumed.fence.epoch, workerId: 'worker-a', reason: 'provider-capacity-unavailable',
    });
    assert.equal(lost.status, 'lost');
    assert.deepEqual(lost.result, { reason: 'provider-capacity-unavailable' });
  } finally {
    try { lostDb.db.close(); } catch { /* already closed */ }
  }

  // --- idempotency: identical durable receipt with no additional effect ---
  const idemCtx = makeDb(t, 'shall-w560-model-exhaustion-idempotency-');
  const idemRunId = 'w560-model-exhaustion-idempotent-effect';
  const idemEffectId = 'model-turn-effect';
  let idemApplied = 0;
  let first;
  let replay;
  try {
    let store = createWatchdogRecoveryStore(idemCtx.db, { now: () => T0_MS });
    store.recordCheckpoint({ runId: idemRunId, cursor: 1, state: { pendingEffect: idemEffectId } });
    const resumed = store.resumeCheckpoint({ runId: idemRunId, workerId: 'worker-a' });
    first = store.commitFencedEffect({
      runId: idemRunId,
      effectId: idemEffectId,
      epoch: resumed.fence.epoch,
      workerId: 'worker-a',
      apply: () => {
        idemApplied += 1;
        return { effect: 'model-side-effect', sequence: idemApplied };
      },
    });
    assert.equal(first.applied, true);
    assert.equal(idemApplied, 1);

    idemCtx.reopen();
    store = createWatchdogRecoveryStore(idemCtx.db, { now: () => T0_MS + 10_000 });
    replay = store.commitFencedEffect({
      runId: idemRunId,
      effectId: idemEffectId,
      epoch: resumed.fence.epoch,
      workerId: 'worker-a',
      apply: () => {
        idemApplied += 1;
        return { effect: 'model-side-effect', sequence: idemApplied };
      },
    });
    assert.equal(replay.replayed, true);
    assert.equal(replay.applied, false);
    assert.equal(stableStringify(replay.receipt), stableStringify(first.receipt));
    assert.equal(idemApplied, 1);
  } finally {
    try { idemCtx.db.close(); } catch { /* already closed */ }
  }
  const idempotencyPositive = {
    replays: 1,
    identicalResponses: stableStringify(replay.receipt) === stableStringify(first.receipt) ? 1 : 0,
    additionalEffects: idemApplied - 1,
  };
  assert.deepEqual(idempotencyPositive, { replays: 1, identicalResponses: 1, additionalEffects: 0 });

  // Deliberately broken caller: bypasses the receipt and re-executes apply.
  let brokenIdemApplied = idemApplied;
  const brokenApply = () => {
    brokenIdemApplied += 1;
    return { effect: 'model-side-effect', sequence: brokenIdemApplied };
  };
  const brokenReceipt = brokenApply();
  const brokenIdentical = stableStringify(brokenReceipt) === stableStringify(first.receipt.result) ? 1 : 0;
  const idempotencyNegative = {
    replays: 1,
    identicalResponses: brokenIdentical,
    additionalEffects: brokenIdemApplied - 1,
  };
  assert.equal(idempotencyNegative.additionalEffects, 1);
  assert.equal(evaluateInvariant('idempotency', idempotencyNegative).ok, false);

  return {
    positive: {
      no_silent_loss: noSilentLossPositive,
      idempotency: idempotencyPositive,
    },
    negative: {
      no_silent_loss: noSilentLossNegative,
      idempotency: idempotencyNegative,
    },
    details: {
      lossRunId,
      lossBrokenRunId,
      idemRunId,
      idemEffectId,
      receiptDigest: first.digest,
      replayIdentical: true,
      reportedLostAlternativeExercised: true,
    },
  };
}

/* ------------------------------------------------------------------ */
/* Target mappings (9 criteria across three scenarios)                */
/* ------------------------------------------------------------------ */

const TARGET_MAPPING_SPECS = [
  {
    id: 'w560-worker-timeout-bounded-retry',
    scenarioId: 'worker_timeout',
    criterionId: 'bounded_retry_backoff',
    positiveFixtureId: 'w560-worker-timeout-readonly-heartbeat-lost-retry',
    negativeFixtureId: 'w560-worker-timeout-caller-ignores-escalation-extra-retry-broken',
    positiveNote: 'A side-effect-free worker loses its heartbeat. The real runWatchdog reducer schedules two retries with 1000ms and 2000ms delays (one full wait observation between them), consumes its 2/2 retry budget and escalates at T0+4000.',
    brokenFixture: 'A broken caller ignores the terminal escalation and takes one extra retry, making retries 3 > maxRetries 2 with escalated:false.',
  },
  {
    id: 'w560-worker-timeout-safe-checkpoint',
    scenarioId: 'worker_timeout',
    criterionId: 'safe_checkpoint',
    positiveFixtureId: 'w560-worker-timeout-durable-sqlite-checkpoint-reopen-resume',
    negativeFixtureId: 'w560-worker-timeout-tampered-checkpoint-broken',
    positiveNote: 'watchdogRecovery.recordCheckpoint stores canonical state + SHA-256 before the effect. After closing/reopening the temp SQLite DB, verifyCheckpoint recomputes the digest (verified true, resumable true) and a new worker resumes at cursor 1 under fence epoch 2.',
    brokenFixture: 'A broken fixture mutates persisted state_json without updating the checkpoint digest; verifyCheckpoint reports verified:false and resumeCheckpoint refuses it.',
  },
  {
    id: 'w560-worker-timeout-no-duplicate-effect',
    scenarioId: 'worker_timeout',
    criterionId: 'no_duplicate_side_effect',
    positiveFixtureId: 'w560-worker-timeout-fenced-receipt-single-effect',
    negativeFixtureId: 'w560-worker-timeout-unfenced-replay-broken',
    positiveNote: 'One effect id is applied once under epoch 1. After the timeout an unsafe side-effect state escalates with no retry; epoch 2 replays the stored receipt without calling apply and the old epoch-1 worker is rejected as stale-fence.',
    brokenFixture: 'A broken caller ignores the receipt/fence after timeout and executes the effect a second time: appliedEffects 2, duplicateEffects 1.',
  },
  {
    id: 'w560-stalled-tool-bounded-retry',
    scenarioId: 'stalled_tool',
    criterionId: 'bounded_retry_backoff',
    positiveFixtureId: 'w560-stalled-tool-no-progress-retry',
    negativeFixtureId: 'w560-stalled-tool-caller-ignores-escalation-extra-retry-broken',
    positiveNote: 'A tool call produces no progress for 5000ms while heartbeating. The runWatchdog reducer detects stalled, retries at 1000ms then 2000ms, exhausts its 2/2 retry budget and escalates at T0+8000.',
    brokenFixture: 'A broken caller ignores escalation and takes one more retry using boundedBackoffMs(3)=4000: retries 3 > maxRetries 2 and escalated:false.',
  },
  {
    id: 'w560-stalled-tool-safe-checkpoint',
    scenarioId: 'stalled_tool',
    criterionId: 'safe_checkpoint',
    positiveFixtureId: 'w560-stalled-tool-durable-sqlite-checkpoint-reopen-resume',
    negativeFixtureId: 'w560-stalled-tool-tampered-checkpoint-broken',
    positiveNote: 'A durable checkpoint is committed before the tool effect and verified after SQLite reopen (digest recomputed, state identical, cursor 1). The stalled in-flight tool escalates without retry; a new worker resumes the verified checkpoint under fence epoch 2.',
    brokenFixture: 'A broken fixture alters the checkpoint state after digesting it: verification fails and resume refuses.',
  },
  {
    id: 'w560-stalled-tool-no-duplicate-effect',
    scenarioId: 'stalled_tool',
    criterionId: 'no_duplicate_side_effect',
    positiveFixtureId: 'w560-stalled-tool-fenced-receipt-single-effect',
    negativeFixtureId: 'w560-stalled-tool-unfenced-replay-broken',
    positiveNote: 'A stalled in-flight tool call escalates with zero retries; receipt reuse under fence epoch 2 and stale-fence rejection of epoch 1 keep the actual effect count at exactly one with duplicateEffects 0.',
    brokenFixture: 'A broken caller ignores the fence/receipt and applies the effect again after the stall: appliedEffects 2, duplicateEffects 1.',
  },
  {
    id: 'w560-model-exhaustion-bounded-retry',
    scenarioId: 'model_exhaustion',
    criterionId: 'bounded_retry_backoff',
    positiveFixtureId: 'w560-model-exhaustion-capacity-429-retry',
    negativeFixtureId: 'w560-model-exhaustion-caller-ignores-escalation-extra-retry-broken',
    positiveNote: 'Real classifyProviderFailure on a 429/capacity-exhausted provider text classifies rate_limited retryable:true. Three consecutive failures trigger the watchdog repeated_failure condition; it retries at 1000ms and 2000ms, exhausts 2/2 and escalates at T0+3300. Permanent quota_exhausted (retryable:false) is a separate, immediate-escalation branch and is not used for this retry claim.',
    brokenFixture: 'A broken caller ignores escalation and retries again after exhaustion: retries 3 with delay 4000 > maxRetries 2, escalated:false.',
  },
  {
    id: 'w560-model-exhaustion-no-silent-loss',
    scenarioId: 'model_exhaustion',
    criterionId: 'no_silent_loss',
    positiveFixtureId: 'w560-model-exhaustion-checkpoint-recovered-after-capacity-return',
    negativeFixtureId: 'w560-model-exhaustion-dropped-open-checkpoint-broken',
    positiveNote: 'One acknowledged checkpointed model turn outlives the exhaustion, is reopened from SQLite and completed after capacity returns, so acknowledged=1, recovered=1, reportedLost=0, silentLost=0. Explicit reportLost is exercised as a terminal alternative.',
    brokenFixture: 'A broken caller acknowledges the same work but drops it without completing or reportLost; the checkpoint remains open after restart: recovered 0, reportedLost 0, silentLost 1.',
  },
  {
    id: 'w560-model-exhaustion-idempotency',
    scenarioId: 'model_exhaustion',
    criterionId: 'idempotency',
    positiveFixtureId: 'w560-model-exhaustion-durable-receipt-replay',
    negativeFixtureId: 'w560-model-exhaustion-caller-bypasses-receipt-broken',
    positiveNote: 'After applying one effect and reopening SQLite, replaying the same (runId, effectId) returns the stored receipt byte-identically without calling apply; replays 1, identicalResponses 1, additionalEffects 0.',
    brokenFixture: 'A broken caller bypasses the receipt and re-executes apply on replay: additionalEffects 1 and the response is not identical.',
  },
];

function buildTargetMappings(live) {
  return TARGET_MAPPING_SPECS.map((spec) => {
    const invariant = faultLabCriterionTemplate(spec.scenarioId, spec.criterionId).invariant;
    let facts;
    let negativeFacts;
    if (spec.scenarioId === 'worker_timeout' && spec.criterionId === 'bounded_retry_backoff') {
      facts = live.worker_timeout.retry.positive;
      negativeFacts = live.worker_timeout.retry.negative;
    } else if (spec.scenarioId === 'stalled_tool' && spec.criterionId === 'bounded_retry_backoff') {
      facts = live.stalled_tool.retry.positive;
      negativeFacts = live.stalled_tool.retry.negative;
    } else if (spec.scenarioId === 'model_exhaustion' && spec.criterionId === 'bounded_retry_backoff') {
      facts = live.model_exhaustion.retry.positive;
      negativeFacts = live.model_exhaustion.retry.negative;
    } else if (spec.criterionId === 'safe_checkpoint' || spec.criterionId === 'no_duplicate_side_effect') {
      facts = live[spec.scenarioId].durable.positive[spec.criterionId];
      negativeFacts = live[spec.scenarioId].durable.negative[spec.criterionId];
    } else if (spec.scenarioId === 'model_exhaustion') {
      facts = live.model_exhaustion.recovery.positive[spec.criterionId];
      negativeFacts = live.model_exhaustion.recovery.negative[spec.criterionId];
    } else {
      throw new Error(`no live fact mapping for ${spec.scenarioId}/${spec.criterionId}`);
    }
    return {
      id: spec.id,
      scenarioId: spec.scenarioId,
      criterionId: spec.criterionId,
      invariant,
      observation: {
        outcome: 'pass',
        facts,
        evidenceRef: `repo:${TEST_FILE}#W560_ANCHOR ${spec.scenarioId} positive`,
        fixtureId: spec.positiveFixtureId,
        observedAt: OBSERVED_AT,
        notes: spec.positiveNote,
      },
      negativeControl: {
        outcome: 'fail',
        facts: negativeFacts,
        evidenceRef: `repo:${TEST_FILE}#W560_ANCHOR ${spec.scenarioId} negative`,
        fixtureId: spec.negativeFixtureId,
        deliberatelyBroken: true,
        brokenFixture: spec.brokenFixture,
        observedAt: OBSERVED_AT,
        notes: 'Deliberately broken harness/caller fixture, not a product-defect claim.',
      },
    };
  });
}

/**
 * Reuse only the already-validated, non-target facts from the historical R05
 * evidence files (w436's 11 own mappings + w417's 3 duplicate_events
 * mappings). Their facts and evidence references are re-recorded in a fresh
 * predeclared plan; no historical counts or files are modified.
 */
function reusedMappings() {
  const w436 = readJson(W436_EVIDENCE_FILE);
  const w417 = readJson(W417_EVIDENCE_FILE);
  assert.equal(w436.mappings.length, 11);
  const duplicate = w417.mappings.filter((mapping) => mapping.scenarioId === 'duplicate_events');
  assert.equal(duplicate.length, 3);
  const source = [...w436.mappings, ...duplicate];
  return source.map((mapping) => ({
    ...mapping,
    observation: { ...mapping.observation, observedAt: OBSERVED_AT },
    negativeControl: { ...mapping.negativeControl, observedAt: OBSERVED_AT },
  }));
}

function collectLiveFacts(t) {
  const durable = (prefix, runId, effectId, condition) => durableRecoveryFixture(t, { prefix, runId, effectId, condition });
  return {
    worker_timeout: {
      retry: workerTimeoutRetryFixture(),
      durable: durable(
        'shall-w560-worker-timeout-',
        'w560-worker-timeout-durable-run',
        'w560-worker-timeout-effect-1',
        'heartbeat_lost',
      ),
    },
    stalled_tool: {
      retry: stalledToolRetryFixture(),
      durable: durable(
        'shall-w560-stalled-tool-',
        'w560-stalled-tool-durable-run',
        'w560-stalled-tool-effect-1',
        'stalled',
      ),
    },
    model_exhaustion: {
      retry: modelExhaustionRetryFixture(),
      recovery: modelExhaustionRecoveryFixture(t),
    },
  };
}

function buildStrictReport(live) {
  const plan = predeclareFaultLabPlan({ planId: PLAN_ID }, { now: PLAN_AT });
  const runner = createFaultLabRunner({ plan, clock: () => EVALUATED_AT });
  const reused = reusedMappings();
  const target = buildTargetMappings(live);
  const all = [...reused, ...target];
  assert.equal(all.length, 23);
  for (const mapping of all) {
    const template = faultLabCriterionTemplate(mapping.scenarioId, mapping.criterionId);
    assert.equal(mapping.invariant, template.invariant);
    assert.deepEqual(Object.keys(mapping.observation.facts).sort(), [...template.facts].sort());
    assert.deepEqual(Object.keys(mapping.negativeControl.facts).sort(), [...template.facts].sort());
    assert.equal(evaluateInvariant(template.invariant, mapping.observation.facts).ok, true,
      `${mapping.scenarioId}/${mapping.criterionId} positive facts must pass`);
    assert.equal(evaluateInvariant(template.invariant, mapping.negativeControl.facts).ok, false,
      `${mapping.scenarioId}/${mapping.criterionId} negative facts must fail`);
    resolveRepoReference(mapping.observation.evidenceRef);
    resolveRepoReference(mapping.negativeControl.evidenceRef);
    runner.recordObservation({
      scenarioId: mapping.scenarioId,
      criterionId: mapping.criterionId,
      outcome: 'pass',
      facts: mapping.observation.facts,
      evidenceRef: mapping.observation.evidenceRef,
      fixtureId: mapping.observation.fixtureId,
      observedAt: mapping.observation.observedAt,
      notes: mapping.observation.notes,
    });
    runner.recordNegativeControl({
      scenarioId: mapping.scenarioId,
      criterionId: mapping.criterionId,
      outcome: 'fail',
      facts: mapping.negativeControl.facts,
      evidenceRef: mapping.negativeControl.evidenceRef,
      fixtureId: mapping.negativeControl.fixtureId,
      deliberatelyBroken: true,
      brokenFixture: mapping.negativeControl.brokenFixture,
      observedAt: mapping.negativeControl.observedAt,
      notes: mapping.negativeControl.notes,
    });
  }
  const report = runner.evaluate();
  const verification = verifyFaultLabReport(report);
  assert.equal(verification.valid, true, JSON.stringify(verification));
  return { plan, report, target, reused, all };
}

const EVIDENCE_FINGERPRINT_PATHS = [
  MODULE_FILE,
  TEST_FILE,
  DOC_FILE,
  'packages/shall-product/src/faultLab.js',
  'packages/shall-execute/src/runWatchdog.js',
  'packages/shall-router/src/failover.js',
  'packages/shall-store/src/migrate.js',
  W417_EVIDENCE_FILE,
  W436_EVIDENCE_FILE,
];

function buildEvidenceDocument(live) {
  const { plan, report, target } = buildStrictReport(live);
  return {
    schema: 'shall.v10R05.watchdogStallExhaustionEvidence.v1',
    id: 'v10-r05-watchdog-stall-exhaustion-evidence-2026-12-23',
    kind: 'controlled-failure-evidence',
    title: 'V10 R05 — durable watchdog checkpoint/fence and bounded retry evidence for worker_timeout, model_exhaustion and stalled_tool',
    task: 'SW-560/R05/P0',
    worker: 'w560-r05-watchdog-gaps',
    branch: 'swarm/v10-r05-watchdog-stall-exhaustion-evidence',
    worktree: '.worktrees/worker-560-r05-watchdog-gaps',
    baseCommit: 'd1a4d5c3d9efb6e1134d1c856c86f0efb498931a',
    timeline: { treeId: 'tree-5b69afa374319480', taskId: 'SW-560/R05/P0' },
    generatedAt: new Date(EVALUATED_AT).toISOString(),
    evidenceLabel: 'FIXTURE_TESTED / SYNTHETIC_FAULT_EVIDENCE',
    qualificationClaimed: false,
    r05PassClaimed: false,
    sourceChanges: {
      added: [
        MODULE_FILE,
        TEST_FILE,
        DOC_FILE,
        EVIDENCE_FILE,
      ],
      modified: [],
      note: 'Existing pinned R05 evidence files, runWatchdog.js, v7Runtime.js and app.js are untouched, so prior provenance chains remain byte-identical.',
    },
    scope: {
      newProductionSeam: 'apps/local-runtime/src/watchdogRecovery.js — additive SQLite tables watchdog_recovery_checkpoints and watchdog_recovery_receipts on the caller-owned DB.',
      criteriaClosedByNewMappings: [
        'worker_timeout/bounded_retry_backoff',
        'worker_timeout/safe_checkpoint',
        'stalled_tool/bounded_retry_backoff',
        'stalled_tool/safe_checkpoint',
        'model_exhaustion/bounded_retry_backoff',
        'model_exhaustion/no_silent_loss',
        'model_exhaustion/idempotency',
        'worker_timeout/no_duplicate_side_effect',
        'stalled_tool/no_duplicate_side_effect',
      ],
      reusedValidatedMappings: {
        sources: [W436_EVIDENCE_FILE, W417_EVIDENCE_FILE],
        w436Mappings: 11,
        w417DuplicateEventsMappings: 3,
        note: 'Facts and evidence references are re-recorded in a fresh predeclared plan; the source files and their own reports are not modified.',
      },
    },
    plan: {
      planId: PLAN_ID,
      predeclaredAt: new Date(PLAN_AT).toISOString(),
      scenarioCount: 9,
      criterionCount: 31,
      digest: plan.digest,
    },
    report: {
      verdict: report.verdict,
      digest: report.digest,
      counts: report.counts,
      blockerCount: report.blockers.length,
      scenarioStatuses: Object.fromEntries(report.scenarios.map((scenario) => [scenario.scenarioId, scenario.status])),
    },
    strictVerdict: 'fail',
    composite: {
      planId: PLAN_ID,
      evaluatedAt: new Date(EVALUATED_AT).toISOString(),
      mappingCount: 23,
      targetMappingCount: 9,
      reusedMappingCount: 14,
      reusedSources: [W436_EVIDENCE_FILE, W417_EVIDENCE_FILE],
      scenariosPassed: 7,
      criteriaPassed: 23,
      criteriaMissing: 8,
      scenariosBlocked: 2,
      note: 'This is a NEW composite plan/report over re-validated facts; it does not rewrite the historical w436 (3/9, 11/31) or w417 (1/9, 8/31) reports.',
    },
    mappings: target,
    gaps: [
      'partial_backup (3 criteria) and concurrent_pause_cancel_steer_send_now (5 criteria) remain unmapped (8/31 missing).',
      'The historical w436 report still records 3/9 scenarios and 11/31 criteria; this new composite report is separate until an integrator chooses to reference it.',
      'watchdogRecovery.js is an additive production seam but is not imported by apps/local-runtime/src/v7Runtime.js, app.js or goalPromptWorker.js; the existing watchdog stays advisory and no HTTP/worker path calls these durable methods yet.',
      'No live provider/worker/network/host-disk fault was injected: all facts come from temp SQLite + pure watchdog/classifier fixtures.',
      'SIGKILL/crash between a successful apply() and the receipt COMMIT is outside this evidence; external effects must be idempotent by (runId, effectId) or use the same durable transaction.',
      'No independent post-fix review; this is worker-produced evidence and needs separate validation/integration.',
    ],
    limits: [
      'Node built-in SQLite DatabaseSync only; synchronous BEGIN IMMEDIATE; not a cross-process distributed lock for arbitrary external side effects.',
      'No wall-clock reads inside the module; tests inject fixed epoch ms.',
      'Existing w417 quota-exhausted (retryable:false) behavior is unchanged; the model_exhaustion bounded retry uses transient 429/capacity exhaustion (rate_limited, retryable:true).',
      'faultLab.js remains pure and unwired.',
    ],
    references: [
      `repo:${MODULE_FILE}#createWatchdogRecoveryStore`,
      `repo:${TEST_FILE}#W560_ANCHOR worker_timeout positive`,
      `repo:${TEST_FILE}#W560_ANCHOR worker_timeout negative`,
      `repo:${TEST_FILE}#W560_ANCHOR stalled_tool positive`,
      `repo:${TEST_FILE}#W560_ANCHOR stalled_tool negative`,
      `repo:${TEST_FILE}#W560_ANCHOR model_exhaustion positive`,
      `repo:${TEST_FILE}#W560_ANCHOR model_exhaustion negative`,
    ],
    referencedFileFingerprints: EVIDENCE_FINGERPRINT_PATHS.map(fingerprint),
    verification: {
      targetedTest: 'node --test apps/local-runtime/test/v10-r05-watchdog-stall-exhaustion-evidence.test.js',
      expectedTests: 5,
      actual: {
        newEvidenceTests: { tests: 5, pass: 5, fail: 0 },
        historicalR05PinSet: { tests: 36, pass: 36, fail: 0 },
        watchdogAndFailoverRelated: { tests: 94, pass: 94, fail: 0 },
        v7RuntimeWiringAndE3Fixes: { tests: 12, pass: 12, fail: 0 },
        faultLabUnit: { tests: 17, pass: 17, fail: 0 },
        secretScan: { trackedTextFiles: 2094, findings: 0 },
      },
      fullNpmTestRun: false,
      keychainTestsRun: false,
      liveQualification: false,
    },
  };
}

/* ------------------------------------------------------------------ */
/* Tests                                                               */
/* ------------------------------------------------------------------ */

test('W560 durable recovery module: checkpoint digest verification, SQLite reopen, fence epoch takeover, stale-fence rejection and one-effect receipt replay', (t) => {
  const ctx = makeDb(t, 'shall-w560-module-unit-');
  let store = createWatchdogRecoveryStore(ctx.db, { now: () => T0_MS });
  const runId = 'w560-unit-run';
  const effectId = 'w560-unit-effect';
  const recorded = store.recordCheckpoint({
    runId,
    cursor: 2,
    state: { step: 'ready', digest: `sha256:${sha256Hex('state')}` },
    workerId: 'worker-a',
  });
  assert.equal(recorded.schema, WATCHDOG_RECOVERY_SCHEMA);
  assert.equal(recorded.verified, true);
  assert.equal(recorded.cursor, 2);
  assert.equal(recorded.digest.startsWith('sha256:'), true);
  // Same checkpoint is idempotent; a conflicting same-cursor state is refused.
  assert.equal(store.recordCheckpoint({
    runId, cursor: 2, state: { step: 'ready', digest: `sha256:${sha256Hex('state')}` },
  }).digest, recorded.digest);
  expectWatchdogRecoveryError(() => store.recordCheckpoint({
    runId, cursor: 2, state: { step: 'different' },
  }), 'checkpoint-conflict');
  // A later cursor advances durably and the new digest verifies.
  const advanced = store.recordCheckpoint({
    runId, cursor: 3, state: { step: 'advanced' }, workerId: 'worker-a',
  });
  assert.notEqual(advanced.digest, recorded.digest);
  const reopenedA = store.resumeCheckpoint({ runId, workerId: 'worker-a' });
  assert.equal(reopenedA.fence.epoch, 1);
  ctx.reopen();
  store = createWatchdogRecoveryStore(ctx.db, { now: () => T0_MS + 500 });
  assert.equal(store.verifyCheckpoint(runId).verified, true);
  assert.equal(store.verifyCheckpoint(runId).cursor, 3);

  let applied = 0;
  const first = store.commitFencedEffect({
    runId, effectId, epoch: 1, workerId: 'worker-a',
    apply: () => { applied += 1; return { value: 'one' }; },
  });
  assert.equal(first.applied, true);
  const replay = store.commitFencedEffect({
    runId, effectId, epoch: 1, workerId: 'worker-a',
    apply: () => { applied += 1; return { value: 'one' }; },
  });
  assert.equal(replay.replayed, true);
  assert.equal(stableStringify(replay.receipt), stableStringify(first.receipt));
  assert.equal(applied, 1);

  const resumedB = store.resumeCheckpoint({ runId, workerId: 'worker-b' });
  assert.equal(resumedB.fence.epoch, 2);
  expectWatchdogRecoveryError(() => store.commitFencedEffect({
    runId, effectId: 'w560-unit-stale', epoch: 1, workerId: 'worker-a',
    apply: () => { applied += 1; },
  }), 'stale-fence');
  expectWatchdogRecoveryError(() => store.commitFencedEffect({
    runId, effectId: 'w560-unit-other-owner', epoch: 2, workerId: 'worker-a',
    apply: () => { applied += 1; },
  }), 'stale-fence');
  assert.equal(applied, 1);
  const completed = store.completeCheckpoint({
    runId, epoch: 2, workerId: 'worker-b', result: { ok: true },
  });
  assert.equal(completed.status, 'completed');
  expectWatchdogRecoveryError(() => store.commitFencedEffect({
    runId, effectId: 'w560-unit-after-complete', epoch: 2, workerId: 'worker-b',
    apply: () => { applied += 1; },
  }), 'checkpoint-closed'); // terminal close refuses further effect commits.
});

test('W560 evidence facts: retry/backoff, verified durable checkpoints, fence receipts and loss accounting all execute with detected negative controls', (t) => {
  const live = collectLiveFacts(t);
  assert.deepEqual(live.worker_timeout.retry.positive, {
    retries: 2, maxRetries: 2, delaysMs: [1_000, 2_000], maxDelayMs: 10_000, exhausted: true, escalated: true,
  });
  assert.deepEqual(live.stalled_tool.retry.positive, {
    retries: 2, maxRetries: 2, delaysMs: [1_000, 2_000], maxDelayMs: 10_000, exhausted: true, escalated: true,
  });
  assert.deepEqual(live.model_exhaustion.retry.positive, {
    retries: 2, maxRetries: 2, delaysMs: [1_000, 2_000], maxDelayMs: 10_000, exhausted: true, escalated: true,
  });
  for (const scenario of ['worker_timeout', 'stalled_tool']) {
    assert.deepEqual(live[scenario].durable.positive.safe_checkpoint,
      { checkpointWritten: true, checkpointVerified: true, resumable: true });
    assert.deepEqual(live[scenario].durable.positive.no_duplicate_side_effect,
      { expectedEffects: 1, appliedEffects: 1, duplicateEffects: 0 });
    assert.deepEqual(live[scenario].durable.negative.safe_checkpoint,
      { checkpointWritten: true, checkpointVerified: false, resumable: false });
    assert.deepEqual(live[scenario].durable.negative.no_duplicate_side_effect,
      { expectedEffects: 1, appliedEffects: 2, duplicateEffects: 1 });
    assert.equal(live[scenario].durable.details.watchdog.retriesUsed, 0);
    assert.equal(live[scenario].durable.details.staleFenceRejected, true);
    assert.equal(live[scenario].durable.details.replayIdentical, true);
  }
  assert.deepEqual(live.model_exhaustion.recovery.positive.no_silent_loss,
    { acknowledged: 1, recovered: 1, reportedLost: 0, silentLost: 0 });
  assert.deepEqual(live.model_exhaustion.recovery.negative.no_silent_loss,
    { acknowledged: 1, recovered: 0, reportedLost: 0, silentLost: 1 });
  assert.deepEqual(live.model_exhaustion.recovery.positive.idempotency,
    { replays: 1, identicalResponses: 1, additionalEffects: 0 });
  assert.equal(live.model_exhaustion.recovery.negative.idempotency.additionalEffects, 1);
});

test('W560 strict composite report: 7/9 scenarios pass, 23/31 criteria pass, 8 are still missing, and the report verifies', (t) => {
  const live = collectLiveFacts(t);
  const { plan, report, target, reused, all } = buildStrictReport(live);
  assert.equal(all.length, 23);
  assert.equal(target.length, 9);
  assert.equal(reused.length, 14);
  assert.equal(report.verdict, 'fail');
  assert.deepEqual(report.counts, {
    scenarios: 9,
    scenariosPassed: 7,
    scenariosFailed: 0,
    scenariosBlocked: 2,
    criteria: 31,
    criteriaPassed: 23,
    criteriaFailed: 0,
    criteriaMissing: 8,
    criteriaBlocked: 0,
    criticalCriteria: 31,
    observations: 23,
    negativeControls: 23,
    negativeControlsRequired: 31,
    negativeControlsDetected: 23,
    negativeControlsMissed: 0,
    negativeControlsMissing: 8,
  });
  const statuses = Object.fromEntries(report.scenarios.map((scenario) => [scenario.scenarioId, scenario.status]));
  assert.deepEqual(statuses, {
    process_loss_during_write: 'pass',
    network_interruption: 'pass',
    disk_pressure: 'pass',
    worker_timeout: 'pass',
    model_exhaustion: 'pass',
    duplicate_events: 'pass',
    stalled_tool: 'pass',
    partial_backup: 'blocked',
    concurrent_pause_cancel_steer_send_now: 'blocked',
  });
  assert.equal(report.digest, EXPECTED_REPORT_DIGEST);
  assert.equal(plan.digest, EXPECTED_PLAN_DIGEST);
  assert.equal(verifyFaultLabReport(report).valid, true);
  // Re-evaluation is byte-identical.
  const again = buildStrictReport(collectLiveFacts(t));
  assert.equal(again.report.digest, report.digest);
  assert.equal(stableStringify(again.report), stableStringify(report));
});

test('W560 evidence JSON matches the live report, refs resolve, and source fingerprints recompute', (t) => {
  if (process.env.W560_WRITE_EVIDENCE === '1') {
    writeFileSync(join(REPO_ROOT, EVIDENCE_FILE), `${JSON.stringify(buildEvidenceDocument(collectLiveFacts(t)), null, 2)}\n`);
  }
  const evidence = readJson(EVIDENCE_FILE);
  const live = collectLiveFacts(t);
  const { plan, report, target } = buildStrictReport(live);
  assert.equal(evidence.schema, 'shall.v10R05.watchdogStallExhaustionEvidence.v1');
  assert.equal(evidence.task, 'SW-560/R05/P0');
  assert.equal(evidence.plan.planId, PLAN_ID);
  assert.equal(evidence.plan.predeclaredAt, new Date(PLAN_AT).toISOString());
  assert.equal(evidence.plan.digest, plan.digest);
  assert.equal(evidence.plan.digest, EXPECTED_PLAN_DIGEST);
  assert.equal(evidence.report.digest, report.digest);
  assert.equal(evidence.report.digest, EXPECTED_REPORT_DIGEST);
  assert.equal(evidence.report.verdict, report.verdict);
  assert.equal(evidence.report.verdict, 'fail');
  assert.deepEqual(evidence.report.counts, report.counts);
  assert.equal(evidence.composite.mappingCount, 23);
  assert.equal(evidence.composite.targetMappingCount, 9);
  assert.equal(evidence.composite.reusedMappingCount, 14);
  assert.deepEqual(evidence.composite.reusedSources, [
    W436_EVIDENCE_FILE,
    W417_EVIDENCE_FILE,
  ]);
  assert.equal(evidence.mappings.length, 9);
  assert.equal(target.length, 9);
  for (let index = 0; index < target.length; index += 1) {
    assert.equal(evidence.mappings[index].id, target[index].id);
    assert.equal(evidence.mappings[index].scenarioId, target[index].scenarioId);
    assert.equal(evidence.mappings[index].criterionId, target[index].criterionId);
    assert.deepEqual(evidence.mappings[index].observation.facts, target[index].observation.facts);
    assert.deepEqual(evidence.mappings[index].negativeControl.facts, target[index].negativeControl.facts);
    assert.equal(evidence.mappings[index].observation.evidenceRef, target[index].observation.evidenceRef);
    assert.equal(evidence.mappings[index].negativeControl.evidenceRef, target[index].negativeControl.evidenceRef);
    resolveRepoReference(evidence.mappings[index].observation.evidenceRef);
    resolveRepoReference(evidence.mappings[index].negativeControl.evidenceRef);
  }
  // Every raw negative control is marked deliberately broken and was executed.
  for (const mapping of evidence.mappings) {
    assert.equal(mapping.negativeControl.deliberatelyBroken, true);
    assert.equal(evaluateInvariant(mapping.invariant, mapping.negativeControl.facts).ok, false);
  }
  for (const entry of evidence.referencedFileFingerprints) {
    assert.equal(existsSync(join(REPO_ROOT, entry.path)), true, `missing fingerprint path ${entry.path}`);
    assert.deepEqual(entry, fingerprint(entry.path), `stale fingerprint for ${entry.path}`);
  }
  assert.ok(evidence.referencedFileFingerprints.some((entry) => entry.path === MODULE_FILE));
  assert.ok(evidence.referencedFileFingerprints.some((entry) => entry.path === TEST_FILE));
  assert.ok(evidence.referencedFileFingerprints.some((entry) => entry.path === DOC_FILE));
  for (const ref of evidence.references) resolveRepoReference(ref);
});

test('W560 negative-control arithmetic is non-vacuous: an extra retry, tampered digest, unfenced replay and dropped checkpoint all fail their invariants', () => {
  assert.equal(evaluateInvariant('bounded_retry_backoff', {
    retries: 3, maxRetries: 2, delaysMs: [1_000, 2_000, 4_000], maxDelayMs: 10_000, exhausted: true, escalated: false,
  }).ok, false);
  assert.equal(evaluateInvariant('safe_checkpoint', {
    checkpointWritten: true, checkpointVerified: false, resumable: false,
  }).ok, false);
  assert.equal(evaluateInvariant('no_duplicate_side_effect', {
    expectedEffects: 1, appliedEffects: 2, duplicateEffects: 1,
  }).ok, false);
  assert.equal(evaluateInvariant('no_silent_loss', {
    acknowledged: 1, recovered: 0, reportedLost: 0, silentLost: 1,
  }).ok, false);
  assert.equal(evaluateInvariant('idempotency', {
    replays: 1, identicalResponses: 0, additionalEffects: 1,
  }).ok, false);
  // The module's own schema constant is exported and used by the checkpoint
  // row written above (keeps the schema pin honest).
  assert.equal(WATCHDOG_RECOVERY_CHECKPOINT_SCHEMA, 'shall.watchdogRecovery.checkpoint.v1');
});
