// P0 REMOTE-WORKER-RESILIENCE — durable checkpoint store tests against real
// temporary files (no SSH, no network, no secrets).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  applyHeartbeatResult,
  applyProbeResult,
  applyReconciliation,
  beginJobAttempt,
  createRemoteWorkerState,
  queueJob,
  validateRemoteWorkerState,
} from '../src/remoteWorkerState.js';
import {
  REMOTE_WORKER_JOURNAL_SCHEMA,
  RemoteWorkerStore,
  defaultRemoteWorkerStateDir,
} from '../../../scripts/local/vanthor-remote-worker-store.mjs';

const NODE_ID = 'cn_3bda8b13-1cc';
const COMMIT = 'a26c2ad258c0018c6a1c99fca828ade510cfb399';
const T0 = '2026-12-25T10:00:00.000Z';
const stamp = (ms) => new Date(Date.parse(T0) + ms).toISOString();
const DEVICE = { hostname: 'fixture-intel', arch: 'x64', platform: 'darwin', osVersion: '26.5.2', nodeVersion: 'v24.15.0', home: '/Users/fixture' };
const WORKLOAD = { kind: 'node-test-files', files: ['packages/shall-product/test/computeNetwork.test.js'], timeoutMs: 60000 };
const ID = 'job-one';
const KEY = 'job-one-key-1';

function tempStore(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vanthor-rw-store-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { dir, store: new RemoteWorkerStore({ dir }) };
}

function freshState(overrides = {}) {
  return createRemoteWorkerState({
    nodeId: NODE_ID, nodeName: 'fixture-node', sshHost: 'fixture-host',
    expectedDevice: { hostname: 'fixture-intel', arch: 'x64', osVersion: '26.5.2', nodeVersion: 'v24.15.0' },
    now: T0, maxConnectionAttempts: 3, heartbeatTtlMs: 60000, heartbeatIntervalMs: 10000, ...overrides,
  });
}

function onlineState(at = T0) {
  let state = applyProbeResult(freshState(), { at, ok: true, device: DEVICE });
  const hb = applyHeartbeatResult(state, { at, httpStatus: 200, node: { id: NODE_ID, networkHealth: 'online', lastHeartbeatAt: '2026-12-25T09:59:59.000Z' } });
  assert.equal(hb.verified, true);
  return hb.state;
}

test('state lives outside the repo in Application Support keyed by node name', () => {
  const dir = defaultRemoteWorkerStateDir('vanthor-intel-worker', '/Users/fixture');
  assert.equal(dir, '/Users/fixture/Library/Application Support/shall-control-center-dev/remote-workers/vanthor-intel-worker');
  assert.ok(path.isAbsolute(dir));
  assert.ok(!dir.startsWith(`${process.cwd()}${path.sep}`));
});

test('init writes state.json (0600) and journal.ndjson (0600) in a 0700 dir; load round-trips', (t) => {
  const { dir, store } = tempStore(t);
  assert.equal(store.load(), null);
  const state = freshState();
  const first = store.init(state);
  assert.equal(first.created, true);
  assert.deepEqual(first.state, state);
  assert.equal((fs.statSync(store.statePath).mode & 0o777), 0o600);
  assert.equal((fs.statSync(dir).mode & 0o777), 0o700);
  assert.equal((fs.statSync(store.journalPath).mode & 0o777), 0o600);

  const loaded = new RemoteWorkerStore({ dir }).load();
  assert.deepEqual(loaded, state);
  validateRemoteWorkerState(loaded);

  const journal = store.readJournal();
  assert.equal(journal.length, 1);
  assert.equal(journal[0].schema, REMOTE_WORKER_JOURNAL_SCHEMA);
  assert.equal(journal[0].seq, 1);
  assert.equal(journal[0].event, 'init');
  assert.equal(journal[0].nodeId, NODE_ID);

  // idempotent init with the same identity returns the stored state
  const second = store.init(freshState());
  assert.equal(second.created, false);
  assert.deepEqual(second.state, state);
});

test('journal is append-only, sequence continues after reload, and no temp files linger', (t) => {
  const { dir, store } = tempStore(t);
  let state = freshState();
  store.init(state);
  const firstLine = fs.readFileSync(store.journalPath, 'utf8').split('\n')[0];

  state = applyProbeResult(state, { at: stamp(1000), ok: true, device: DEVICE });
  store.save(state, { event: 'probe-online', at: stamp(1000) });
  state = applyHeartbeatResult(state, { at: stamp(1000), httpStatus: 200, node: { id: NODE_ID, networkHealth: 'online', lastHeartbeatAt: stamp(999) } }).state;
  store.save(state, { event: 'heartbeat-verified', at: stamp(1000) });
  state = queueJob(state, { id: ID, idempotencyKey: KEY, commit: COMMIT, workload: WORKLOAD, at: stamp(2000) });
  store.save(state, { event: 'job-queued', at: stamp(2000) });

  // original journal line stayed byte-identical
  assert.equal(fs.readFileSync(store.journalPath, 'utf8').split('\n')[0], firstLine);
  assert.deepEqual(store.readJournal().map((entry) => entry.seq), [1, 2, 3, 4]);
  assert.deepEqual(store.readJournal().map((entry) => entry.event), ['init', 'probe-online', 'heartbeat-verified', 'job-queued']);

  // a new store instance (process restart) continues the sequence without a gap
  const restarted = new RemoteWorkerStore({ dir });
  state = beginJobAttempt(restarted.load(), { at: stamp(3000) });
  restarted.save(state, { event: 'job-attempt-started', at: stamp(3000) });
  assert.deepEqual(restarted.readJournal().map((entry) => entry.seq), [1, 2, 3, 4, 5]);
  assert.equal(restarted.readJournal().at(-1).job.status, 'running');
  assert.equal(restarted.readJournal().at(-1).job.attempts, 1);

  // no temp files left behind by atomic writes
  assert.ok(!fs.readdirSync(dir).some((name) => name.includes('.tmp-')), 'atomic temp files must be renamed away');
  assert.deepEqual(fs.readdirSync(dir).sort(), ['journal.ndjson', 'state.json']);
});

test('init refuses a conflicting identity and never overwrites existing state', (t) => {
  const { store } = tempStore(t);
  store.init(freshState());
  const before = fs.readFileSync(store.statePath, 'utf8');

  assert.throws(() => store.init(freshState({ nodeName: 'another-node' })), (error) => error.code === 'state-mismatch');
  assert.throws(() => store.init(freshState({ sshHost: 'another-host' })), (error) => error.code === 'state-mismatch');
  assert.throws(() => store.init(freshState({ expectedDevice: { hostname: 'other-intel', arch: 'x64' } })), (error) => error.code === 'state-mismatch');
  assert.equal(fs.readFileSync(store.statePath, 'utf8'), before);
});

test('corrupt state fails closed: load errors, init and save refuse to clobber it', (t) => {
  const { dir, store } = tempStore(t);
  store.init(freshState());
  fs.writeFileSync(store.statePath, '{"schema": "broken"');
  const corruptBytes = fs.readFileSync(store.statePath, 'utf8');

  assert.throws(() => store.load(), (error) => error.code === 'corrupt-state');
  assert.throws(() => new RemoteWorkerStore({ dir }).load(), (error) => error.code === 'corrupt-state');
  assert.throws(() => store.init(freshState()), (error) => error.code === 'corrupt-state');
  assert.throws(() => store.save(freshState()), (error) => error.code === 'corrupt-state');
  assert.equal(fs.readFileSync(store.statePath, 'utf8'), corruptBytes, 'corrupt bytes must stay untouched for inspection');

  // Valid JSON but invalid shape is also corrupt (fail closed).
  const invalidShape = freshState();
  invalidShape.status = 'flying';
  fs.writeFileSync(store.statePath, JSON.stringify(invalidShape));
  assert.throws(() => store.load(), (error) => error.code === 'corrupt-state');

  // Empty file is corrupt too.
  fs.writeFileSync(store.statePath, '');
  assert.throws(() => store.load(), (error) => error.code === 'corrupt-state');
});

test('a secret-bearing state is rejected before any write and journal entries contain no token', (t) => {
  const { store } = tempStore(t);
  const good = freshState();
  store.init(good);
  const beforeState = fs.readFileSync(store.statePath, 'utf8');
  const beforeJournal = fs.readFileSync(store.journalPath, 'utf8');

  const token = `wt_${'ef'.repeat(24)}`;
  const poisoned = JSON.parse(JSON.stringify(good));
  poisoned.connection.lastFailure = { kind: 'network', detail: token, at: T0 };
  assert.throws(() => store.save(poisoned), (error) => error.code === 'secret-material');
  assert.equal(fs.readFileSync(store.statePath, 'utf8'), beforeState);
  assert.equal(fs.readFileSync(store.journalPath, 'utf8'), beforeJournal);

  const headerPoisoned = JSON.parse(JSON.stringify(good));
  headerPoisoned.connection.lastFailure = { kind: 'network', detail: 'x-compute-worker-token: abcdef0123456789', at: T0 };
  assert.throws(() => store.save(headerPoisoned), (error) => error.code === 'secret-material');

  // Normal checkpoints never introduce token-shaped material into the journal.
  let state = onlineState();
  state = queueJob(state, { id: ID, idempotencyKey: KEY, commit: COMMIT, workload: WORKLOAD, at: T0 });
  store.save(state, { event: 'job-queued', at: T0 });
  const journalText = fs.readFileSync(store.journalPath, 'utf8');
  assert.ok(!/wt_[0-9a-f]{20,}/iu.test(journalText));
  assert.ok(!/x-compute-worker-token/iu.test(journalText));
});

test('reload mid-job: queued -> running -> interrupted -> reconnect -> adopted, with attempts preserved', (t) => {
  const { dir, store } = tempStore(t);
  let state = onlineState();
  store.init(state);

  state = queueJob(state, { id: ID, idempotencyKey: KEY, commit: COMMIT, workload: WORKLOAD, at: stamp(1000) });
  store.save(state, { event: 'job-queued', at: stamp(1000) });

  // Process restart: everything comes back from disk.
  let reloaded = new RemoteWorkerStore({ dir }).load();
  assert.equal(reloaded.status, 'queued');
  assert.equal(reloaded.jobs[0].workloadDigest, state.jobs[0].workloadDigest);
  state = beginJobAttempt(reloaded, { at: stamp(2000) });
  store.save(state, { event: 'job-attempt-started', at: stamp(2000) });
  assert.equal(store.load().jobs[0].attempts, 1);

  // Transport loss is persisted with the scheduled retry, then recovered.
  state = applyProbeResult(state, { at: stamp(5000), ok: false, failure: { kind: 'network', retryable: true, detail: 'Connection reset' }, rng: () => 0.5 });
  store.save(state, { event: 'probe-failed', at: stamp(5000) });
  reloaded = store.load();
  const scheduled = reloaded.connection.nextAttemptAt;
  assert.equal(scheduled, stamp(6000));
  assert.equal(reloaded.jobs[0].status, 'offline');
  assert.equal(reloaded.jobs[0].needsReconciliation, true);

  state = applyProbeResult(reloaded, { at: stamp(6000), ok: true, device: DEVICE, rng: () => 0.5 });
  store.save(state, { event: 'probe-online', at: stamp(6000) });
  const hb = applyHeartbeatResult(state, { at: stamp(6000), httpStatus: 200, node: { id: NODE_ID, networkHealth: 'online', lastHeartbeatAt: stamp(5999) } });
  assert.equal(hb.verified, true);
  state = hb.state;
  store.save(state, { event: 'heartbeat-verified', at: stamp(6000) });
  assert.equal(store.load().jobs[0].status, 'offline', 'a reconnect alone must not reset an interrupted job');

  const result = { jobId: ID, commit: COMMIT, status: 'completed', finishedAt: stamp(5500), summary: { tests: 73, pass: 73, fail: 0 } };
  const rec = applyReconciliation(store.load(), {
    at: stamp(7000),
    observation: { markerFound: true, jobId: ID, commit: COMMIT, state: 'completed', result },
  });
  assert.equal(rec.action, 'adopted');
  state = rec.state;
  store.save(state, { event: 'reconcile-adopted', at: stamp(7000) });

  // Another restart shows the completed job, attempt count still 1, no rerun.
  const after = new RemoteWorkerStore({ dir }).load();
  assert.equal(after.status, 'completed');
  assert.equal(after.jobs[0].attempts, 1);
  assert.deepEqual(after.jobs[0].result.summary, result.summary);
  assert.equal(after.jobs[0].needsReconciliation, false);
  assert.equal(after.jobs[0].marker.state, 'completed');

  const events = store.readJournal().map((entry) => entry.event);
  assert.deepEqual(events, [
    'init', 'job-queued', 'job-attempt-started', 'probe-failed', 'probe-online',
    'heartbeat-verified', 'reconcile-adopted',
  ]);

  // Duplicate invoke after restart is a no-op against the persisted job.
  const replayed = queueJob(after, { id: ID, idempotencyKey: KEY, commit: COMMIT, workload: WORKLOAD, at: stamp(8000) });
  assert.equal(replayed.jobs.length, 1);
  assert.equal(replayed.jobs[0].attempts, 1);
  assert.deepEqual(replayed, after);
});

test('readJournal surfaces a torn journal while state load stays authoritative', (t) => {
  const { store } = tempStore(t);
  store.init(freshState());
  fs.appendFileSync(store.journalPath, '{"torn": \n');
  assert.throws(() => store.readJournal(), (error) => error.code === 'corrupt-journal');
  const loaded = store.load();
  assert.equal(loaded.status, 'idle');
  // Next save continues the sequence past the torn line instead of rewinding.
  const next = applyProbeResult(loaded, { at: stamp(1000), ok: true, device: DEVICE });
  store.save(next, { event: 'probe-online', at: stamp(1000) });
  const lines = fs.readFileSync(store.journalPath, 'utf8').split('\n').filter(Boolean);
  const last = JSON.parse(lines.at(-1));
  assert.equal(last.seq, 2);
  assert.equal(last.event, 'probe-online');
});

test('journal detail is bounded/redacted and appendJournal alone leaves state.json byte-identical', (t) => {
  const { store } = tempStore(t);
  let state = freshState();
  store.init(state);
  state = applyProbeResult(state, { at: stamp(1000), ok: true, device: { ...DEVICE, hostname: 'fixture-intel.local' } });
  assert.equal(state.connection.state, 'identity-mismatch');
  store.save(state, { event: 'probe-failed', at: stamp(1000) });
  const before = fs.readFileSync(store.statePath, 'utf8');

  const token = `wt_${'ab'.repeat(24)}`;
  store.appendJournal(state, {
    event: 'identity-reconcile-rejected', at: stamp(2000),
    detail: `reconcile-identity rejected after observing ${token}; operator reason: hostname flap`,
  });
  assert.equal(fs.readFileSync(store.statePath, 'utf8'), before, 'a journal-only audit line must not touch the state checkpoint');
  const rejected = store.readJournal().at(-1);
  assert.equal(rejected.seq, 3);
  assert.equal(rejected.event, 'identity-reconcile-rejected');
  assert.equal(rejected.connection.state, 'identity-mismatch');
  assert.equal(rejected.connection.lastFailureKind, 'identity-mismatch');
  assert.ok(!JSON.stringify(rejected).includes(token), 'journal detail is sanitised');
  assert.match(rejected.detail, /\[REDACTED\]/u);

  store.appendJournal(state, {
    event: 'identity-reconcile-rejected', at: stamp(3000),
    detail: 'operator reason: verified hostname back to pinned value; '.repeat(12),
  });
  const bounded = store.readJournal().at(-1);
  assert.equal(bounded.seq, 4);
  assert.ok(bounded.detail.length <= 300, 'journal detail is bounded');
  assert.equal(fs.readFileSync(store.statePath, 'utf8'), before, 'appendJournal never touches state.json');
  assert.throws(() => store.appendJournal(state, { event: 'identity-reconcile-rejected', at: stamp(4000), detail: 42 }), (error) => error.code === 'invalid-input');
});
