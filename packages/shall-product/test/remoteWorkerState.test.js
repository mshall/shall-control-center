// P0 REMOTE-WORKER-RESILIENCE — pure controller-side state machine tests.
// Everything is synthetic: explicit timestamps, injected RNG, no SSH, no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_HEARTBEAT_TTL_MS,
  REMOTE_WORKER_STATE_SCHEMA,
  RemoteWorkerStateError,
  activeJobOf,
  applyHeartbeatResult,
  applyProbeResult,
  applyReconciliation,
  assertNoSecretMaterial,
  beginJobAttempt,
  classifySshFailure,
  computeBackoffDelayMs,
  createRemoteWorkerState,
  deviceIdentityMismatches,
  expireHeartbeatIfStale,
  heartbeatDue,
  heartbeatFresh,
  isOnline,
  normalizeIdentityReconcileReason,
  normalizeWorkloadSpec,
  queueJob,
  reconcileIdentityMismatch,
  recordJobCompleted,
  recordJobFailed,
  recordJobInterrupted,
  sanitizeDetail,
  shouldReportNodeOffline,
  markNodeOfflineReported,
  summarizeState,
  validateRemoteWorkerState,
  workloadDigest,
} from '../src/remoteWorkerState.js';

const NODE_ID = 'cn_3bda8b13-1cc';
const COMMIT = 'a26c2ad258c0018c6a1c99fca828ade510cfb399';
const T0 = '2026-12-25T10:00:00.000Z';
const t = (ms) => new Date(Date.parse(T0) + ms).toISOString();
const DEVICE = {
  hostname: 'fixture-intel', arch: 'x64', platform: 'darwin', osVersion: '26.5.2',
  nodeVersion: 'v24.15.0', home: '/Users/fixture',
};
const WORKLOAD = { kind: 'node-test-files', files: ['packages/shall-product/test/computeNetwork.test.js'], timeoutMs: 60000 };
const ID = 'job-one';
const KEY = 'job-one-key-1';
const fixed = (value) => () => value;

function baseState(overrides = {}) {
  return createRemoteWorkerState({
    nodeId: NODE_ID, nodeName: 'fixture-node', sshHost: 'fixture-host',
    expectedDevice: { hostname: 'fixture-intel', arch: 'x64', osVersion: '26.5.2', nodeVersion: 'v24.15.0' },
    now: T0, maxConnectionAttempts: 3, heartbeatTtlMs: 60000, heartbeatIntervalMs: 10000, ...overrides,
  });
}

function onlineState(at = T0, lastHeartbeatAt = '2026-12-25T09:59:59.000Z') {
  let state = applyProbeResult(baseState(), { at, ok: true, device: DEVICE });
  const result = applyHeartbeatResult(state, {
    at, httpStatus: 200, node: { id: NODE_ID, networkHealth: 'online', lastHeartbeatAt },
  });
  assert.equal(result.verified, true);
  return result.state;
}

function queuedState(overrides = {}) {
  return queueJob(onlineState(), {
    id: ID, idempotencyKey: KEY, commit: COMMIT, workload: WORKLOAD, at: T0, ...overrides,
  });
}

function assertValid(state) { validateRemoteWorkerState(state); }

// ---------------------------------------------------------------------------
// classification
// ---------------------------------------------------------------------------

test('SSH failures classify host-key, auth, timeout, network and remote errors', () => {
  const hostKey = classifySshFailure({ stderr: '@@@@@@@@@@\nHost key verification failed.', exitCode: 255 });
  assert.equal(hostKey.kind, 'host-key');
  assert.equal(hostKey.retryable, false);
  assert.equal(hostKey.requiresOperator, true);

  const changed = classifySshFailure({ stderr: 'REMOTE HOST IDENTIFICATION HAS CHANGED!', exitCode: 255 });
  assert.equal(changed.kind, 'host-key');

  const auth = classifySshFailure({ stderr: 'Permission denied (publickey).', exitCode: 255 });
  assert.equal(auth.kind, 'auth');
  assert.equal(auth.retryable, false);
  assert.equal(auth.requiresOperator, true);

  const timeout = classifySshFailure({ timedOut: true, exitCode: null, stderr: '' });
  assert.equal(timeout.kind, 'timeout');
  assert.equal(timeout.retryable, true);

  const refused = classifySshFailure({ stderr: 'ssh: connect to host fixture port 22: Connection refused', exitCode: 255 });
  assert.equal(refused.kind, 'network');
  assert.equal(refused.retryable, true);

  const networkOnly = classifySshFailure({ stderr: '', exitCode: 255 });
  assert.equal(networkOnly.kind, 'network');
  assert.equal(networkOnly.retryable, true);

  const remote = classifySshFailure({ stderr: 'shasum: /missing: No such file or directory', exitCode: 1 });
  assert.equal(remote.kind, 'remote');
  assert.equal(remote.retryable, false);

  const unknown = classifySshFailure({ stderr: '', stdout: '', exitCode: 0 });
  assert.equal(unknown.kind, 'unknown');
  assert.equal(unknown.retryable, false);
});

test('failure detail is bounded and redacts token material', () => {
  const token = `wt_${'ab'.repeat(24)}`;
  const cls = classifySshFailure({ stderr: `Permission denied (publickey). ${token}`, exitCode: 255 });
  assert.equal(cls.kind, 'auth');
  assert.ok(!cls.detail.includes('wt_'), 'raw token must not appear in the detail');
  assert.ok(cls.detail.includes('[REDACTED]'));
  assert.ok(cls.detail.length <= 300);

  const long = 'x'.repeat(2000);
  assert.ok(classifySshFailure({ stderr: long, exitCode: 1 }).detail.length <= 300);

  const redacted = sanitizeDetail('header x-compute-worker-token: abcdef0123456789 end');
  assert.ok(!redacted.includes('abcdef0123456789'));

  const leakedProbe = applyProbeResult(baseState(), {
    at: T0, ok: false,
    failure: { kind: 'network', retryable: true, detail: `Connection reset ${token}` }, rng: fixed(0.5),
  });
  assert.ok(!JSON.stringify(leakedProbe).includes('wt_'));
  assert.ok(validateRemoteWorkerState(leakedProbe));
});

// ---------------------------------------------------------------------------
// backoff
// ---------------------------------------------------------------------------

test('backoff is exponential, bounded and jitter is injected/deterministic', () => {
  const policy = { baseMs: 1000, maxMs: 8000, factor: 2, jitterRatio: 0.25 };
  const mid = [1, 2, 3, 4, 5, 10].map((attempt) => computeBackoffDelayMs(attempt, policy, fixed(0.5)));
  assert.deepEqual(mid, [1000, 2000, 4000, 8000, 8000, 8000]);

  assert.equal(computeBackoffDelayMs(1, policy, fixed(0)), 750);
  assert.equal(computeBackoffDelayMs(1, policy, fixed(1)), 1250);
  for (let attempt = 1; attempt <= 20; attempt += 1) {
    for (const rngValue of [0, 0.13, 0.5, 0.87, 1]) {
      const delay = computeBackoffDelayMs(attempt, policy, fixed(rngValue));
      assert.ok(delay >= 0 && delay <= policy.maxMs, `attempt ${attempt} delay ${delay} must stay within bounds`);
    }
  }
  // deterministic for the same injected RNG value
  assert.equal(computeBackoffDelayMs(2, policy, fixed(0.3)), computeBackoffDelayMs(2, policy, fixed(0.3)));
  assert.throws(() => computeBackoffDelayMs(0, policy, fixed(0.5)), RemoteWorkerStateError);
  assert.throws(() => computeBackoffDelayMs(1, { baseMs: 0, maxMs: 10 }, fixed(0.5)), RemoteWorkerStateError);
});

// ---------------------------------------------------------------------------
// probe state machine
// ---------------------------------------------------------------------------

test('offline -> bounded backoff -> online: no tight loop, retries cap and reset', () => {
  let state = onlineState();
  assert.equal(isOnline(state, Date.parse(T0)), true);

  const networkFailure = { kind: 'network', retryable: true, detail: 'Connection refused' };
  state = applyProbeResult(state, { at: t(1000), ok: false, failure: networkFailure, rng: fixed(0.5) });
  assert.equal(state.connection.state, 'offline');
  assert.equal(state.connection.consecutiveFailures, 1);
  assert.equal(state.connection.nextAttemptAt, t(2000)); // at + 1000ms
  assert.equal(isOnline(state, Date.parse(t(1000))), false);
  assert.equal(heartbeatFresh(state, Date.parse(t(1000))), false);
  assertValid(state);

  state = applyProbeResult(state, { at: state.connection.nextAttemptAt, ok: false, failure: networkFailure, rng: fixed(0.5) });
  assert.equal(state.connection.consecutiveFailures, 2);
  assert.equal(state.connection.nextAttemptAt, t(4000)); // t(2000) + 2000ms

  state = applyProbeResult(state, { at: state.connection.nextAttemptAt, ok: false, failure: networkFailure, rng: fixed(0.5) });
  assert.equal(state.connection.consecutiveFailures, 3);
  assert.equal(state.connection.nextAttemptAt, null, 'third failure reaches maxConnectionAttempts and stops scheduling');
  assertValid(state);

  // bounded: another failure does not schedule more attempts
  state = applyProbeResult(state, { at: t(9000), ok: false, failure: networkFailure, rng: fixed(0.5) });
  assert.equal(state.connection.consecutiveFailures, 4);
  assert.equal(state.connection.nextAttemptAt, null);

  // reconnect: probe success resets failure counter; still not "online" until heartbeat verified
  state = applyProbeResult(state, { at: t(10000), ok: true, device: DEVICE, rng: fixed(0.5) });
  assert.equal(state.connection.state, 'online');
  assert.equal(state.connection.consecutiveFailures, 0);
  assert.equal(state.connection.nextAttemptAt, null);
  assert.equal(state.connection.lastFailure, null);
  assert.equal(isOnline(state, Date.parse(t(10000))), false, 'probe alone must not mark the node online');
  assert.equal(state.heartbeat.state, 'stale');
  assertValid(state);

  const hb = applyHeartbeatResult(state, { at: t(10000), httpStatus: 200, node: { id: NODE_ID, networkHealth: 'online', lastHeartbeatAt: t(9999) } });
  assert.equal(hb.verified, true);
  assert.equal(isOnline(hb.state, Date.parse(t(10000))), true);
  assertValid(hb.state);
});

test('a simulated reconnect loop waits exactly the scheduled backoff and never spins', () => {
  let state = onlineState();
  const failures = { kind: 'timeout', retryable: true, detail: 'ssh command timed out' };
  const probes = [];
  let now = 0;
  let attempts = 0;
  while (attempts < 10) {
    if (state.connection.nextAttemptAt) {
      const waitMs = Date.parse(state.connection.nextAttemptAt) - Date.parse(T0) - now;
      assert.ok(waitMs > 0, 'next probe must be scheduled in the future');
      now += waitMs;
      probes.push(waitMs);
    }
    attempts += 1;
    state = applyProbeResult(state, { at: new Date(Date.parse(T0) + now).toISOString(), ok: false, failure: failures, rng: fixed(0.5) });
    if (state.connection.nextAttemptAt === null) break;
  }
  assert.equal(attempts, 3);
  assert.deepEqual(probes, [1000, 2000], 'two waits for three bounded attempts; no wait after exhaustion');
  assert.equal(state.connection.nextAttemptAt, null);
});

test('host-key, auth and identity mismatches are non-retryable operator states', () => {
  const hostKey = applyProbeResult(baseState(), { at: T0, ok: false, failure: classifySshFailure({ stderr: 'Host key verification failed.', exitCode: 255 }) });
  assert.equal(hostKey.connection.state, 'host-key-failed');
  assert.equal(hostKey.connection.nextAttemptAt, null);
  assert.equal(hostKey.connection.consecutiveFailures, 1);

  const auth = applyProbeResult(baseState(), { at: T0, ok: false, failure: classifySshFailure({ stderr: 'Permission denied (publickey).', exitCode: 255 }) });
  assert.equal(auth.connection.state, 'auth-failed');
  assert.equal(auth.connection.nextAttemptAt, null);

  const mismatch = applyProbeResult(baseState(), { at: T0, ok: true, device: { ...DEVICE, hostname: 'some-other-host' } });
  assert.equal(mismatch.connection.state, 'identity-mismatch');
  assert.equal(mismatch.connection.nextAttemptAt, null);
  assert.match(mismatch.connection.lastFailure.detail, /hostname/);
  assertValid(mismatch);

  const archMismatch = applyProbeResult(baseState(), { at: T0, ok: true, device: { ...DEVICE, arch: 'arm64' } });
  assert.equal(archMismatch.connection.state, 'identity-mismatch');
  assert.match(archMismatch.connection.lastFailure.detail, /arch/);

  assertValid(hostKey);
  assertValid(auth);
});

// ---------------------------------------------------------------------------
// heartbeat
// ---------------------------------------------------------------------------

test('heartbeat: online only after a verified, advanced lastHeartbeatAt', () => {
  const probed = applyProbeResult(baseState(), { at: T0, ok: true, device: DEVICE });
  assert.equal(probed.connection.state, 'online');
  assert.equal(probed.heartbeat.state, 'unknown');
  assert.equal(isOnline(probed, Date.parse(T0)), false, 'unknown heartbeat is not online');

  const missing = applyHeartbeatResult(probed, { at: T0, httpStatus: 200, node: { id: NODE_ID, networkHealth: 'online', lastHeartbeatAt: null } });
  assert.equal(missing.verified, false);
  assert.notEqual(missing.state.heartbeat.state, 'fresh');
  assert.equal(isOnline(missing.state, Date.parse(T0)), false);

  const wrongNode = applyHeartbeatResult(probed, { at: T0, httpStatus: 200, node: { id: 'cn_other-node', networkHealth: 'online', lastHeartbeatAt: t(1) } });
  assert.equal(wrongNode.verified, false);

  const offlineHealth = applyHeartbeatResult(probed, { at: T0, httpStatus: 200, node: { id: NODE_ID, networkHealth: 'offline', lastHeartbeatAt: t(1) } });
  assert.equal(offlineHealth.verified, false);
  assert.notEqual(offlineHealth.state.heartbeat.state, 'fresh');

  const httpError = applyHeartbeatResult(probed, { at: T0, httpStatus: 500, node: null, error: { kind: 'http-error', detail: 'HTTP 500' } });
  assert.equal(httpError.verified, false);
  assert.equal(httpError.state.heartbeat.lastHttpStatus, 500);

  const first = applyHeartbeatResult(probed, { at: T0, httpStatus: 200, node: { id: NODE_ID, networkHealth: 'online', lastHeartbeatAt: t(0) } });
  assert.equal(first.verified, true);
  assert.equal(first.state.heartbeat.state, 'fresh');
  assert.equal(first.state.heartbeat.lastHeartbeatAt, t(0));
  assert.equal(isOnline(first.state, Date.parse(T0)), true);

  // The same server timestamp means the refresh did NOT advance: not verified.
  const repeated = applyHeartbeatResult(first.state, { at: t(5000), httpStatus: 200, node: { id: NODE_ID, networkHealth: 'online', lastHeartbeatAt: t(0) } });
  assert.equal(repeated.verified, false);
  assert.equal(repeated.state.heartbeat.lastVerifiedAt, T0, 'lastVerifiedAt must not advance without an advanced server timestamp');
  assert.equal(repeated.state.heartbeat.lastHeartbeatAt, t(0));

  const advanced = applyHeartbeatResult(first.state, { at: t(5000), httpStatus: 200, node: { id: NODE_ID, networkHealth: 'online', lastHeartbeatAt: t(4999) } });
  assert.equal(advanced.verified, true);
  assert.equal(advanced.state.heartbeat.lastHeartbeatAt, t(4999));
  assert.equal(advanced.state.heartbeat.lastVerifiedAt, t(5000));
  assertValid(advanced.state);
});

test('heartbeat TTL expiry marks the heartbeat stale, connection offline and job offline', () => {
  let state = queuedState();
  state = beginJobAttempt(state, { at: t(1000) });
  assert.equal(isOnline(state, Date.parse(t(1000))), true);

  assert.equal(heartbeatDue(state, Date.parse(t(1000))), false);
  assert.equal(heartbeatDue(state, Date.parse(t(10000))), true);

  const still = expireHeartbeatIfStale(state, { at: t(60000) });
  assert.equal(still.expired, false, 'exactly at TTL is still fresh');

  const expired = expireHeartbeatIfStale(state, { at: t(60001) });
  assert.equal(expired.expired, true);
  assert.equal(expired.state.heartbeat.state, 'stale');
  assert.equal(expired.state.connection.state, 'offline');
  assert.equal(expired.state.connection.lastFailure.kind, 'heartbeat-stale');
  assert.equal(activeJobOf(expired.state).status, 'offline');
  assert.equal(activeJobOf(expired.state).needsReconciliation, true);
  assert.equal(isOnline(expired.state, Date.parse(t(60001))), false);
  assert.equal(isOnline(state, Date.parse(t(1000 + DEFAULT_HEARTBEAT_TTL_MS + 1))), false, 'freshness is computed from lastVerifiedAt');
  assertValid(expired.state);
});

// ---------------------------------------------------------------------------
// idempotent queueing and workload validation
// ---------------------------------------------------------------------------

test('queueJob is idempotent for the same id/key/commit/workload and conflicts on reuse', () => {
  let state = onlineState();
  state = queueJob(state, { id: ID, idempotencyKey: KEY, commit: COMMIT, workload: WORKLOAD, at: T0 });
  assert.equal(state.status, 'queued');
  assert.equal(state.activeJobId, ID);
  assert.equal(state.jobs.length, 1);
  const digest = state.jobs[0].workloadDigest;
  assert.equal(digest, workloadDigest(normalizeWorkloadSpec(WORKLOAD)));
  assertValid(state);

  const before = JSON.stringify(state);
  const again = queueJob(state, { id: ID, idempotencyKey: KEY, commit: COMMIT, workload: WORKLOAD, at: t(5000) });
  assert.equal(JSON.stringify(again), before, 'duplicate invoke must be a no-op');
  assert.equal(again.jobs.length, 1);
  assert.equal(again.jobs[0].createdAt, T0);

  assert.throws(
    () => queueJob(state, { id: ID, idempotencyKey: KEY, commit: COMMIT, workload: { ...WORKLOAD, timeoutMs: 30000 }, at: T0 }),
    (error) => error.code === 'idempotency-conflict',
  );
  assert.throws(
    () => queueJob(state, { id: 'job-two', idempotencyKey: KEY, commit: COMMIT, workload: WORKLOAD, at: T0 }),
    (error) => error.code === 'idempotency-conflict',
  );
  assert.throws(
    () => queueJob(state, { id: 'job-two', idempotencyKey: 'job-two-key-1', commit: COMMIT, workload: WORKLOAD, at: T0 }),
    (error) => error.code === 'job-in-progress',
  );

  // after completion a new job is allowed and the completed record is retained
  let done = beginJobAttempt(state, { at: t(1000) });
  done = recordJobCompleted(done, { at: t(2000), result: { jobId: ID, commit: COMMIT, status: 'completed' } });
  const next = queueJob(done, { id: 'job-two', idempotencyKey: 'job-two-key-1', commit: COMMIT, workload: WORKLOAD, at: t(3000) });
  assert.equal(next.jobs.length, 2);
  assert.equal(next.activeJobId, 'job-two');
  assert.equal(next.status, 'queued');
  assert.equal(next.jobs[0].status, 'completed');
  assertValid(next);
});

test('workload spec rejects traversal, absolute paths, wrong bins and bad timeouts', () => {
  const good = normalizeWorkloadSpec(WORKLOAD);
  assert.deepEqual(good.files, WORKLOAD.files);

  for (const files of [['../escape.test.js'], ['/abs/path.test.js'], ['packages/a/../../b.test.js'], ['packages/x.js'], [''], [], Array.from({ length: 21 }, (_, i) => `t${i}.test.js`)]) {
    assert.throws(() => normalizeWorkloadSpec({ ...WORKLOAD, files }), (error) => error.code === 'invalid-workload', `files ${JSON.stringify(files)} must be rejected`);
  }
  assert.throws(() => normalizeWorkloadSpec({ ...WORKLOAD, nodeBin: '/bin/sh' }), (error) => error.code === 'invalid-workload');
  assert.throws(() => normalizeWorkloadSpec({ ...WORKLOAD, timeoutMs: 1 }), (error) => error.code === 'invalid-workload');
  assert.throws(() => normalizeWorkloadSpec({ ...WORKLOAD, kind: 'shell' }), (error) => error.code === 'invalid-workload');
  assert.throws(() => queueJob(onlineState(), { id: '../bad', idempotencyKey: KEY, commit: COMMIT, workload: WORKLOAD, at: T0 }), (error) => error.code === 'invalid-input');
  assert.throws(() => queueJob(onlineState(), { id: ID, idempotencyKey: KEY, commit: 'abc123', workload: WORKLOAD, at: T0 }), (error) => error.code === 'invalid-input');
});

// ---------------------------------------------------------------------------
// interruption / reconciliation
// ---------------------------------------------------------------------------

function interruptedState() {
  let state = queuedState();
  state = beginJobAttempt(state, { at: t(1000) });
  state = applyProbeResult(state, { at: t(5000), ok: false, failure: { kind: 'network', retryable: true, detail: 'Connection reset' }, rng: fixed(0.5) });
  assert.equal(activeJobOf(state).status, 'offline');
  assert.equal(activeJobOf(state).needsReconciliation, true);
  assert.equal(activeJobOf(state).attempts, 1);
  // reconnect: probe + verified heartbeat, the job stays offline pending reconciliation
  state = applyProbeResult(state, { at: t(8000), ok: true, device: DEVICE, rng: fixed(0.5) });
  const hb = applyHeartbeatResult(state, { at: t(8000), httpStatus: 200, node: { id: NODE_ID, networkHealth: 'online', lastHeartbeatAt: t(7999) } });
  assert.equal(hb.verified, true);
  state = hb.state;
  assert.equal(activeJobOf(state).status, 'offline');
  assert.equal(activeJobOf(state).needsReconciliation, true);
  assert.equal(isOnline(state, Date.parse(t(8000))), true);
  return state;
}

const RESULT = { jobId: ID, commit: COMMIT, status: 'completed', finishedAt: t(6000), summary: { tests: 73, pass: 73, fail: 0 } };

test('interrupted job: a completed remote marker is adopted, never re-executed', () => {
  const state = interruptedState();
  const reconciled = applyReconciliation(state, {
    at: t(9000),
    observation: { markerFound: true, jobId: ID, commit: COMMIT, state: 'completed', result: RESULT },
  });
  assert.equal(reconciled.action, 'adopted');
  assert.equal(reconciled.state.status, 'completed');
  assert.equal(activeJobOf(reconciled.state).attempts, 1, 'adoption must not consume another attempt');
  assert.equal(activeJobOf(reconciled.state).needsReconciliation, false);
  assert.deepEqual(activeJobOf(reconciled.state).result, RESULT);
  assert.equal(activeJobOf(reconciled.state).marker.found, true);
  assertValid(reconciled.state);

  assert.throws(() => beginJobAttempt(reconciled.state, { at: t(10000) }), (error) => error.code === 'invalid-transition');
  const replayed = queueJob(reconciled.state, { id: ID, idempotencyKey: KEY, commit: COMMIT, workload: WORKLOAD, at: t(10000) });
  assert.equal(replayed.jobs.length, 1, 'duplicate invoke after adoption still does not create a second job');
});

test('interrupted job: a live running marker resumes without bumping attempts', () => {
  const state = interruptedState();
  const reconciled = applyReconciliation(state, {
    at: t(9000),
    observation: { markerFound: true, jobId: ID, commit: COMMIT, state: 'running', pidAlive: true, pid: 4242 },
  });
  assert.equal(reconciled.action, 'resumed');
  assert.equal(reconciled.state.status, 'running');
  assert.equal(activeJobOf(reconciled.state).attempts, 1);
  assertValid(reconciled.state);
});

test('interrupted job: a dead running marker or missing marker queues a bounded rerun', () => {
  const state = interruptedState();

  const dead = applyReconciliation(state, {
    at: t(9000),
    observation: { markerFound: true, jobId: ID, commit: COMMIT, state: 'running', pidAlive: false },
  });
  assert.equal(dead.action, 'rerun');
  assert.equal(dead.state.status, 'queued');
  const retried = beginJobAttempt(dead.state, { at: t(9000) });
  assert.equal(activeJobOf(retried).attempts, 2);
  assert.equal(retried.status, 'running');
  assertValid(retried);

  const missing = applyReconciliation(state, {
    at: t(9000),
    observation: { markerFound: false, state: 'absent' },
  });
  assert.equal(missing.action, 'rerun');
  assert.equal(missing.state.status, 'queued');
  assert.equal(activeJobOf(missing.state).marker.found, false);
  const retriedMissing = beginJobAttempt(missing.state, { at: t(9000) });
  assert.equal(activeJobOf(retriedMissing).attempts, 2);
  assertValid(retriedMissing);
});

test('reruns are bounded by maxAttempts and stop at attempts-exhausted', () => {
  let state = queueJob(onlineState(), { id: ID, idempotencyKey: KEY, commit: COMMIT, workload: WORKLOAD, at: T0, maxAttempts: 2 });
  state = beginJobAttempt(state, { at: t(1000) });
  state = recordJobInterrupted(state, { at: t(2000), failure: { kind: 'timeout', detail: 'ssh timeout' } });
  let rec = applyReconciliation(state, { at: t(3000), observation: { markerFound: false } });
  assert.equal(rec.action, 'rerun');
  state = beginJobAttempt(rec.state, { at: t(3000) });
  assert.equal(activeJobOf(state).attempts, 2);
  state = recordJobInterrupted(state, { at: t(4000), failure: { kind: 'timeout', detail: 'ssh timeout' } });
  rec = applyReconciliation(state, { at: t(5000), observation: { markerFound: false } });
  assert.equal(rec.action, 'exhausted');
  assert.equal(rec.state.status, 'failed');
  assert.equal(activeJobOf(rec.state).lastError.kind, 'attempts-exhausted');
  assert.equal(activeJobOf(rec.state).attempts, 2);
  assert.throws(() => beginJobAttempt(rec.state, { at: t(6000) }), (error) => error.code === 'invalid-transition');
  assertValid(rec.state);
});

test('reconciliation rejects markers for a different job or commit', () => {
  const state = interruptedState();
  assert.throws(
    () => applyReconciliation(state, { at: t(9000), observation: { markerFound: true, jobId: 'other-job', commit: COMMIT, state: 'completed', result: RESULT } }),
    (error) => error.code === 'marker-mismatch',
  );
  assert.throws(
    () => applyReconciliation(state, { at: t(9000), observation: { markerFound: true, jobId: ID, commit: 'b'.repeat(40), state: 'completed', result: RESULT } }),
    (error) => error.code === 'marker-mismatch',
  );
  assert.throws(
    () => applyReconciliation(state, { at: t(9000), observation: { markerFound: true, jobId: ID, commit: COMMIT, state: 'completed', result: { jobId: ID, commit: COMMIT } } }),
    () => true,
  );
});

// ---------------------------------------------------------------------------
// terminal job transitions and state validation
// ---------------------------------------------------------------------------

test('recordJobCompleted / recordJobFailed produce valid terminal states', () => {
  let state = beginJobAttempt(queuedState(), { at: t(1000) });
  const completed = recordJobCompleted(state, { at: t(2000), result: RESULT, evidenceRef: 'reports/evidence/run-summary.json' });
  assert.equal(completed.status, 'completed');
  assert.equal(completed.jobs[0].finishedAt, t(2000));
  assert.equal(completed.jobs[0].evidenceRef, 'reports/evidence/run-summary.json');
  assertValid(completed);

  const failed = recordJobFailed(state, { at: t(2000), error: { kind: 'remote-job-failed', detail: 'exit 1' } });
  assert.equal(failed.status, 'failed');
  assert.equal(failed.jobs[0].lastError.kind, 'remote-job-failed');
  assertValid(failed);
});

test('validateRemoteWorkerState fails closed on shape corruption', () => {
  const good = queuedState();
  assert.equal(validateRemoteWorkerState(good).schema, REMOTE_WORKER_STATE_SCHEMA);

  assert.throws(() => validateRemoteWorkerState({ ...good, schema: 'nope' }), (error) => error.code === 'corrupt-state');
  assert.throws(() => validateRemoteWorkerState({ ...good, version: 99 }), (error) => error.code === 'corrupt-state');
  assert.throws(() => validateRemoteWorkerState({ ...good, status: 'flying' }), (error) => error.code === 'corrupt-state');
  assert.throws(() => validateRemoteWorkerState({ ...good, updatedAt: 'not-a-time' }), (error) => error.code === 'corrupt-state');

  const badAttempts = JSON.parse(JSON.stringify(good));
  badAttempts.jobs[0].attempts = -1;
  assert.throws(() => validateRemoteWorkerState(badAttempts), (error) => error.code === 'corrupt-state');

  const badWorkload = JSON.parse(JSON.stringify(good));
  badWorkload.jobs[0].workload.files = ['../escape.test.js'];
  assert.throws(() => validateRemoteWorkerState(badWorkload), (error) => error.code === 'corrupt-state');

  const completedWithoutResult = JSON.parse(JSON.stringify(good));
  completedWithoutResult.jobs[0].status = 'completed';
  completedWithoutResult.jobs[0].finishedAt = t(1000);
  completedWithoutResult.status = 'completed';
  assert.throws(() => validateRemoteWorkerState(completedWithoutResult), (error) => error.code === 'corrupt-state');

  const orphanActiveJob = JSON.parse(JSON.stringify(good));
  orphanActiveJob.activeJobId = 'does-not-exist';
  assert.throws(() => validateRemoteWorkerState(orphanActiveJob), (error) => error.code === 'corrupt-state');

  // summary view is plain JSON
  assert.equal(summarizeState(good).activeJob.id, ID);
});

// ---------------------------------------------------------------------------
// no token leakage
// ---------------------------------------------------------------------------

test('credential material is rejected in state and never retained in failure details', () => {
  const token = `wt_${'cd'.repeat(24)}`;
  assert.throws(() => assertNoSecretMaterial({ foo: { bar: token } }), (error) => error.code === 'secret-material');
  assert.throws(() => assertNoSecretMaterial({ connection: { token } }), (error) => error.code === 'secret-material');
  assert.throws(() => assertNoSecretMaterial({ note: 'x-compute-worker-token: abcdef0123456789' }), (error) => error.code === 'secret-material');
  assert.throws(() => assertNoSecretMaterial({ pem: '-----BEGIN OPENSSH PRIVATE KEY-----\nabc' }), (error) => error.code === 'secret-material');
  assert.doesNotThrow(() => assertNoSecretMaterial({ tokenFile: '/some/path.token', workerTokenExpiresAt: '2027-01-01T00:00:00.000Z' }));

  const poisoned = applyProbeResult(baseState(), { at: T0, ok: false, failure: { kind: 'network', retryable: true, detail: `echo ${token}` }, rng: fixed(0.5) });
  assert.ok(!JSON.stringify(poisoned).includes(token));
  assertValid(poisoned);

  const forged = JSON.parse(JSON.stringify(queuedState()));
  forged.jobs[0].lastError = { kind: 'network', detail: token, at: T0 };
  assert.throws(() => validateRemoteWorkerState(forged), (error) => error.code === 'secret-material');

  const headerForged = JSON.parse(JSON.stringify(queuedState()));
  headerForged.connection.lastFailure = { kind: 'network', detail: 'x-compute-worker-token: deadbeefdeadbeef', at: T0 };
  assert.throws(() => validateRemoteWorkerState(headerForged), (error) => error.code === 'secret-material');
});

// ---------------------------------------------------------------------------
// optional offline reporting helper
// ---------------------------------------------------------------------------

test('node offline reporting is a bounded, single-shot decision per outage', () => {
  let state = onlineState();
  state = applyProbeResult(state, { at: t(1000), ok: false, failure: { kind: 'network', retryable: true, detail: 'down' }, rng: fixed(0.5) });
  assert.equal(shouldReportNodeOffline(state, { threshold: 2 }), false, 'one failure is not yet enough');
  state = applyProbeResult(state, { at: t(3000), ok: false, failure: { kind: 'network', retryable: true, detail: 'down' }, rng: fixed(0.5) });
  assert.equal(shouldReportNodeOffline(state, { threshold: 2 }), true);
  const reported = markNodeOfflineReported(state, { at: t(3000), httpStatus: 200 });
  assert.equal(shouldReportNodeOffline(reported, { threshold: 2 }), false, 'must not re-report the same failure count');
  assertValid(reported);
  const stillDown = applyProbeResult(reported, { at: t(10000), ok: false, failure: { kind: 'network', retryable: true, detail: 'down' }, rng: fixed(0.5) });
  assert.equal(shouldReportNodeOffline(stillDown, { threshold: 2 }), true, 'a later failure re-arms reporting');
  const back = applyProbeResult(stillDown, { at: t(12000), ok: true, device: DEVICE });
  assert.equal(shouldReportNodeOffline(back, { threshold: 2 }), false);
  assertValid(back);
});

// ---------------------------------------------------------------------------
// explicit operator identity reconciliation (identity-mismatch only)
// ---------------------------------------------------------------------------

test('deviceIdentityMismatches checks every pinned expectedDevice field and is shared by probe + reconcile', () => {
  const expected = baseState().expectedDevice;
  assert.deepEqual(deviceIdentityMismatches(DEVICE, expected), []);
  assert.deepEqual(deviceIdentityMismatches({ ...DEVICE, hostname: 'fixture-intel.local' }, expected), ['hostname fixture-intel.local != fixture-intel']);
  assert.deepEqual(deviceIdentityMismatches({ ...DEVICE, arch: 'arm64' }, expected), ['arch arm64 != x64']);
  assert.deepEqual(deviceIdentityMismatches({ ...DEVICE, osVersion: '26.6' }, expected), ['osVersion 26.6 != 26.5.2']);
  assert.deepEqual(deviceIdentityMismatches({ ...DEVICE, nodeVersion: 'v24.16.0' }, expected), ['nodeVersion v24.16.0 != v24.15.0']);
  assert.deepEqual(
    deviceIdentityMismatches({ ...DEVICE, hostname: 'x', arch: 'arm64', osVersion: '1', nodeVersion: 'v1.0.0' }, expected),
    ['hostname x != fixture-intel', 'arch arm64 != x64', 'osVersion 1 != 26.5.2', 'nodeVersion v1.0.0 != v24.15.0'],
  );
  // Unpinned optional fields are not compared (same rule as before).
  assert.deepEqual(deviceIdentityMismatches({ ...DEVICE, osVersion: null, nodeVersion: null }, { hostname: 'fixture-intel', arch: 'x64' }), []);
});

test('reconcileIdentityMismatch rejects a persisting/partial mismatch or wrong precondition; only an exact match clears', () => {
  const reason = 'operator verified B hostname returned to pinned value';
  const mismatched = applyProbeResult(baseState(), { at: T0, ok: true, device: { ...DEVICE, hostname: 'fixture-intel.local' } });
  assert.equal(mismatched.connection.state, 'identity-mismatch');
  assert.equal(mismatched.connection.nextAttemptAt, null);
  const before = JSON.parse(JSON.stringify(mismatched));

  for (const device of [
    { ...DEVICE, hostname: 'fixture-intel.local' },
    { ...DEVICE, arch: 'arm64' },
    { ...DEVICE, osVersion: '26.6' },
    { ...DEVICE, nodeVersion: 'v24.16.0' },
  ]) {
    const rejected = reconcileIdentityMismatch(mismatched, { at: t(1000), reason, device });
    assert.equal(rejected.ok, false);
    assert.ok(rejected.mismatches.length > 0);
    assert.deepEqual(rejected.state, before, 'a rejected reconcile never mutates or weakens the blocked state');
    assert.equal(rejected.state.connection.state, 'identity-mismatch');
    assert.equal(rejected.state.connection.lastIdentityReconciliation, undefined);
  }

  // Non-identity-mismatch states are refused: host-key and auth blocks can
  // never be cleared by this operator identity command.
  const hostKey = applyProbeResult(baseState(), { at: T0, ok: false, failure: { kind: 'host-key', retryable: false, requiresOperator: true, detail: 'Host key verification failed.' } });
  const auth = applyProbeResult(baseState(), { at: T0, ok: false, failure: { kind: 'auth', retryable: false, requiresOperator: true, detail: 'Permission denied (publickey).' } });
  for (const state of [baseState(), onlineState(), hostKey, auth]) {
    assert.throws(() => reconcileIdentityMismatch(state, { at: t(1000), reason, device: DEVICE }), (error) => error.code === 'invalid-transition');
  }
  for (const bad of [undefined, null, '', 'short', '        ', 'ok\nnot allowed as one line']) {
    assert.throws(() => normalizeIdentityReconcileReason(bad), (error) => error.code === 'invalid-input');
  }
  assert.throws(
    () => reconcileIdentityMismatch(mismatched, { at: t(1000), reason, device: null }),
    (error) => error.code === 'invalid-input',
  );
  assert.throws(
    () => reconcileIdentityMismatch(mismatched, { at: 'not-a-timestamp', reason, device: DEVICE }),
    (error) => error.code === 'invalid-timestamp',
  );

  const accepted = reconcileIdentityMismatch(mismatched, { at: t(1000), reason, device: DEVICE });
  assert.equal(accepted.ok, true);
  const next = accepted.state;
  assertValid(next);
  assert.equal(next.connection.state, 'online');
  assert.equal(next.connection.lastFailure, null);
  assert.equal(next.connection.consecutiveFailures, 0);
  assert.equal(next.connection.nextAttemptAt, null);
  assert.equal(next.connection.lastOnlineAt, t(1000));
  assert.equal(next.device.hostname, 'fixture-intel');
  assert.equal(next.device.probedAt, t(1000));
  assert.deepEqual(next.expectedDevice, before.expectedDevice, 'expectedDevice pins are untouched');
  assert.deepEqual(next.connection.lastIdentityReconciliation, {
    action: 'reconcile-identity', at: t(1000), reason,
    previousState: 'identity-mismatch', previousFailure: before.connection.lastFailure,
  });
  assert.equal(next.connection.lastIdentityReconciliation.previousFailure.kind, 'identity-mismatch');
  assert.match(next.connection.lastIdentityReconciliation.previousFailure.detail, /hostname fixture-intel\.local != fixture-intel/u);
});

test('reconcileIdentityMismatch always forces heartbeat stale: fresh requires a new verified heartbeat; audit rejects secrets/forgery', () => {
  const reason = 'operator verified B hostname after WiFi flap';
  const mismatched = applyProbeResult(baseState(), { at: T0, ok: true, device: { ...DEVICE, hostname: 'fixture-intel.local' } });

  // Reproduce the incident shape: a fresh heartbeat co-existing with an
  // identity-mismatch block (the worker bug that is fixed to never send that
  // heartbeat again). Reconcile must NOT treat that old heartbeat as fresh.
  const hb = applyHeartbeatResult(mismatched, {
    at: T0, httpStatus: 200, node: { id: NODE_ID, networkHealth: 'online', lastHeartbeatAt: '2026-12-25T09:59:59.000Z' },
  });
  assert.equal(hb.verified, true);
  assert.equal(hb.state.heartbeat.state, 'fresh');
  assert.equal(hb.state.connection.state, 'identity-mismatch');
  const reconciled = reconcileIdentityMismatch(hb.state, { at: t(1000), reason, device: DEVICE });
  assert.equal(reconciled.ok, true);
  assert.equal(reconciled.state.heartbeat.state, 'stale', 'old fresh heartbeat is invalidated by reconciliation');
  assert.equal(isOnline(reconciled.state, Date.parse(t(1000))), false, 'online only after a NEW verified heartbeat');
  assert.equal(heartbeatDue(reconciled.state, Date.parse(t(1000))), true);
  assertValid(reconciled.state);

  // Only a later, genuinely advanced verified heartbeat makes it fresh again.
  const verified = applyHeartbeatResult(reconciled.state, {
    at: t(2000), httpStatus: 200, node: { id: NODE_ID, networkHealth: 'online', lastHeartbeatAt: '2026-12-25T09:59:59.500Z' },
  });
  assert.equal(verified.verified, true);
  assert.equal(isOnline(verified.state, Date.parse(t(2000))), true);

  // Operator reason is sanitised: token-shaped material is redacted and never persisted.
  const token = `wt_${'ef'.repeat(24)}`;
  const redacted = reconcileIdentityMismatch(mismatched, {
    at: t(1000), reason: `operator confirmed hostname after seeing ${token} in a log`, device: DEVICE,
  });
  assert.equal(redacted.ok, true);
  assert.ok(!JSON.stringify(redacted.state).includes(token));
  assert.match(redacted.state.connection.lastIdentityReconciliation.reason, /\[REDACTED\]/u);
  assertValid(redacted.state);

  // A forged audit record fails closed on load.
  const forgedAction = JSON.parse(JSON.stringify(reconciled.state));
  forgedAction.connection.lastIdentityReconciliation.action = 'auto-recover';
  assert.throws(() => validateRemoteWorkerState(forgedAction), (error) => error.code === 'corrupt-state');
  const forgedFailure = JSON.parse(JSON.stringify(reconciled.state));
  forgedFailure.connection.lastIdentityReconciliation.previousFailure.kind = 'network';
  assert.throws(() => validateRemoteWorkerState(forgedFailure), (error) => error.code === 'corrupt-state');
  const forgedReason = JSON.parse(JSON.stringify(reconciled.state));
  forgedReason.connection.lastIdentityReconciliation.reason = '';
  assert.throws(() => validateRemoteWorkerState(forgedReason), (error) => error.code === 'corrupt-state');
});
