// Local-only re-validation tests for CI-TRAIN-INDEPENDENT-AUDIT round 138
// (worker w642, branch swarm/v10-ci-train-reaudit, base
// df96df90f515d3409839a5f77e47522c5f529551 = w642 audit + w643 F1-F3 fixes).
//
// Re-tests the three fixed findings (exact merge-SHA binding, fail-closed PR
// view fields, metrics total_count re-check), the prior CI-train invariants,
// and bypass attempts around manifest.mergeSha, idempotent repeats, empty
// head/headRefOid and runAttempt. All GitHub/gh interactions are injected
// in-memory: no network, no Keychain, no browser, no real `gh`, no token.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

import {
  HeavyTestAdmission, AdmissionError, LEASE_POLICY, LEASE_WINDOW_MS, LEASE_MIN_REMAINING_MS,
  LEASE_METADATA_PATH, leaseBucket, leaseRefForBucket, runAdmissionCli,
} from '../../../scripts/ci/admission-lease.mjs';
import { evaluateCapacity, CAPACITY_DEFAULTS, CAPACITY_EXIT } from '../../../scripts/ci/capacity-gate.mjs';
import {
  defaultCapacityConfigPath, runReadCapacityCli,
} from '../../../scripts/ci/read-capacity-metadata.mjs';
import {
  validateManifest, validateChecks, evaluateTrain, evaluatePrChecks, evaluateMainRun,
  applyRecordOpen, applyRecordMerged, initialTrainState, runPrTrainCli, TRAIN_STATE_SCHEMA,
} from '../../../scripts/ci/pr-train.mjs';
import {
  SNAPSHOT_SCHEMA, summarizeRuns, summarizeRepoMetrics, computeRunnerMinutes, maxConcurrency,
  computeQueueLatency, percentile, compareSnapshots, collectSnapshot,
} from '../../../scripts/ci/ci-metrics.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../../..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');
const ciText = read('.github/workflows/ci.yml');
const releaseText = read('.github/workflows/release.yml');

const NOW = Date.parse('2026-12-23T12:00:00.000Z');
const HEAD = 'a'.repeat(40);
const MERGE = 'b'.repeat(40);
const BASE_BUCKET = Math.floor(NOW / LEASE_WINDOW_MS);
const BUCKET_START = BASE_BUCKET * LEASE_WINDOW_MS;
const IN_BUCKET = BUCKET_START + 60_000; // 44 minutes left: enough for the 25 minute heavy job + 5 minute buffer
// Deliberately not a GitHub-token shape so the repository secret-scan does not flag the fixture.
const AUDIT_TOKEN = 'lease-audit-synthetic-not-a-real-token-DO-NOT-LEAK';

function tempDir(prefix) {
  return mkdtempSync(path.join(tmpdir(), prefix));
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

// ---------------------------------------------------------------------------
// Small structural helpers for the workflow text (own implementation)
// ---------------------------------------------------------------------------

function jobBlock(yaml, id) {
  const lines = yaml.split('\n');
  const jobsAt = lines.indexOf('jobs:');
  const start = lines.findIndex((line, i) => i > jobsAt && line === `  ${id}:`);
  if (start < 0) throw new Error(`job not found: ${id}`);
  const out = [];
  for (let i = start + 1; i < lines.length; i += 1) {
    if (/^  [A-Za-z0-9_-]+:\s*$/.test(lines[i]) || /^\S/.test(lines[i])) break;
    out.push(lines[i]);
  }
  // Drop comment lines (including the inter-job owner comments) so text
  // assertions only see executable job content.
  return out.filter((line) => !line.trim().startsWith('#')).join('\n');
}

// ---------------------------------------------------------------------------
// Independent in-memory GitHub git-data API (atomic ref creation, no network)
// ---------------------------------------------------------------------------

function createFakeGitHub() {
  const blobs = new Map();
  const trees = new Map();
  const commits = new Map();
  const refs = new Map();
  const requests = [];
  const refCreates = [];
  const refConflicts = [];
  const deletes = [];
  let sequence = 0;
  const nextId = (prefix) => `${prefix}${(sequence += 1)}`;

  async function request({ method, path: repoPath, body }) {
    requests.push({ method, path: repoPath, body: body === undefined ? undefined : clone(body) });
    const at = repoPath.indexOf('/git/');
    if (at < 0) return { status: 404, data: null };
    const rest = repoPath.slice(at);

    if (method === 'POST' && rest === '/git/blobs') {
      const sha = nextId('blob');
      blobs.set(sha, String(body.content));
      return { status: 201, data: { sha } };
    }
    if (method === 'POST' && rest === '/git/trees') {
      const sha = nextId('tree');
      trees.set(sha, clone(body.tree));
      return { status: 201, data: { sha } };
    }
    if (method === 'POST' && rest === '/git/commits') {
      const sha = nextId('commit');
      commits.set(sha, { sha, tree: { sha: body.tree }, message: body.message, parents: body.parents || [] });
      return { status: 201, data: { sha } };
    }
    if (method === 'POST' && rest === '/git/refs') {
      // The fake emulates the one atomic operation the real design relies on.
      if (refs.has(body.ref)) {
        refConflicts.push(body.ref);
        return { status: 422, data: { message: 'Reference already exists' } };
      }
      refs.set(body.ref, body.sha);
      refCreates.push({ ref: body.ref, sha: body.sha });
      return { status: 201, data: { ref: body.ref, object: { sha: body.sha } } };
    }
    if (method === 'GET' && rest.startsWith('/git/ref/')) {
      const name = decodeURIComponent(rest.slice('/git/ref/'.length));
      const full = name.startsWith('refs/') ? name : `refs/${name}`;
      const sha = refs.get(full);
      if (!sha) return { status: 404, data: { message: 'Not Found' } };
      return { status: 200, data: { ref: full, object: { sha } } };
    }
    if (method === 'GET' && rest.startsWith('/git/commits/')) {
      const commit = commits.get(rest.slice('/git/commits/'.length));
      return commit ? { status: 200, data: clone(commit) } : { status: 404, data: null };
    }
    if (method === 'GET' && rest.startsWith('/git/trees/')) {
      const sha = rest.slice('/git/trees/'.length);
      const tree = trees.get(sha);
      return tree ? { status: 200, data: { sha, tree: clone(tree) } } : { status: 404, data: null };
    }
    if (method === 'GET' && rest.startsWith('/git/blobs/')) {
      const sha = rest.slice('/git/blobs/'.length);
      if (!blobs.has(sha)) return { status: 404, data: null };
      return { status: 200, data: { sha, encoding: 'base64', content: Buffer.from(blobs.get(sha), 'utf8').toString('base64') } };
    }
    if (method === 'DELETE' && rest.startsWith('/git/refs/')) {
      const full = `refs/${decodeURIComponent(rest.slice('/git/refs/'.length))}`;
      if (!refs.has(full)) return { status: 404, data: null };
      const deletedSha = refs.get(full);
      refs.delete(full);
      deletes.push({ ref: full, sha: deletedSha });
      return { status: 204, data: null };
    }
    return { status: 404, data: null };
  }

  return { blobs, trees, commits, refs, requests, refCreates, refConflicts, deletes, request };
}

function metadataFor(fake, leaseRef) {
  const commitSha = fake.refs.get(leaseRef);
  if (!commitSha) return null;
  const commit = fake.commits.get(commitSha);
  const entry = (fake.trees.get(commit.tree.sha) || []).find((item) => item.path === LEASE_METADATA_PATH);
  if (!entry) return null;
  return JSON.parse(fake.blobs.get(entry.sha));
}

// Virtual clock whose sleepers only wake when the test advances time.
function createVirtualClock(startMs) {
  let now = startMs;
  const timers = [];
  let seq = 0;
  const sleep = (ms) => new Promise((resolve) => {
    timers.push({ at: now + Math.max(0, ms), resolve, seq: (seq += 1) });
  });
  const flushDue = () => {
    for (;;) {
      const due = timers.filter((timer) => timer.at <= now).sort((a, b) => a.at - b.at || a.seq - b.seq);
      if (due.length === 0) return;
      for (const timer of due) {
        const index = timers.indexOf(timer);
        if (index >= 0) timers.splice(index, 1);
        timer.resolve();
      }
    }
  };
  return {
    now: () => now,
    sleep,
    advance(ms) {
      now += Math.max(0, ms);
      flushDue();
    },
    nextAt: () => (timers.length ? Math.min(...timers.map((timer) => timer.at)) : null),
  };
}

// A clock that advances immediately; used only for single-caller flows where
// no interleaving between waiters is being tested.
function createSteppingClock(startMs) {
  let now = startMs;
  return {
    now: () => now,
    sleep: async (ms) => { now += Math.max(0, ms); },
  };
}

function staticClock(ms) {
  return { now: () => ms, sleep: async () => {} };
}

async function flushMicrotasks(rounds = 4) {
  for (let i = 0; i < rounds; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

async function driveClock(clock, predicate, { maxSteps = 20_000 } = {}) {
  for (let step = 0; step < maxSteps; step += 1) {
    await flushMicrotasks(4);
    if (predicate()) return true;
    const next = clock.nextAt();
    if (next === null) {
      await flushMicrotasks(4);
      if (predicate()) return true;
      throw new Error('clock drive stalled');
    }
    const delta = Math.max(0, next - clock.now());
    clock.advance(delta);
    if (delta === 0) await flushMicrotasks(2);
  }
  throw new Error('clock drive exhausted');
}

async function waitUntil(predicate) {
  for (let i = 0; i < 1000; i += 1) {
    if (predicate()) return true;
    await new Promise((resolve) => setImmediate(resolve));
  }
  return predicate();
}

function makeLease(fake, clock, overrides = {}) {
  return new HeavyTestAdmission({
    repo: 'example/repo',
    token: AUDIT_TOKEN,
    runId: '9100',
    sha: '1'.repeat(40),
    ref: 'refs/heads/train/audit-fixture',
    workflow: 'ci',
    now: clock.now,
    sleep: clock.sleep,
    request: fake.request,
    pollIntervalMs: 1000,
    maxWaitMs: 60 * 60_000,
    ...overrides,
  });
}

function auditEntry(id, overrides = {}) {
  return {
    id, kind: 'source', area: 'help-search', topic: 'audit fixture topic', risk: 'medium',
    files: [`packages/help/src/${id.toLowerCase()}.js`],
    ...overrides,
  };
}

function auditManifest(overrides = {}) {
  return {
    id: 'audit-train-1',
    area: 'help-search',
    headSha: HEAD,
    entries: [
      auditEntry('SRC-1'),
      auditEntry('SRC-2'),
      auditEntry('CI-1', { kind: 'ci', files: ['.github/workflows/ci.yml'] }),
      auditEntry('TEST-1', { kind: 'test', files: ['apps/local-runtime/test/audit.test.js'] }),
      auditEntry('REPORT-1', { kind: 'report', files: ['docs/implementation/workstreams/audit.md'] }),
    ],
    ...overrides,
  };
}

function auditChecks(manifest, overrides = {}) {
  const headSha = manifest.headSha || HEAD;
  return {
    headSha,
    checkedAt: new Date(NOW).toISOString(),
    entries: Object.fromEntries(manifest.entries.map((entry) => [entry.id, { status: 'passed', sha: headSha }])),
    ...overrides,
  };
}

function allowSnapshot(checkedAt = NOW) {
  return {
    checkedAt: new Date(checkedAt).toISOString(),
    repos: [
      { repo: 'example/shared', queued: 0, in_progress: 1 },
      { repo: 'example/priority', priority: true, queued: 0, in_progress: 0 },
    ],
  };
}

function greenMainRun(overrides = {}) {
  return {
    id: 9001, name: 'ci', status: 'completed', conclusion: 'success', event: 'push',
    head_branch: 'main', head_sha: MERGE, ...overrides,
  };
}

function writeTrainFixture(dir, { manifest = auditManifest(), checks = auditChecks(manifest), snapshot = allowSnapshot(), state = null } = {}) {
  const files = {
    manifest: path.join(dir, 'manifest.json'),
    checks: path.join(dir, 'checks.json'),
    snapshot: path.join(dir, 'snapshot.json'),
    state: path.join(dir, 'state.json'),
  };
  writeFileSync(files.manifest, JSON.stringify(manifest));
  writeFileSync(files.checks, JSON.stringify(checks));
  writeFileSync(files.snapshot, JSON.stringify(snapshot));
  if (state) writeFileSync(files.state, JSON.stringify(state));
  else if (existsSync(files.state)) rmSync(files.state);
  return files;
}

function openedTrainState(manifest = auditManifest()) {
  const opened = applyRecordOpen(initialTrainState(), {
    manifest, trainId: manifest.id, now: new Date(NOW).toISOString(), pr: { number: 42 },
  });
  assert.equal(opened.ok, true, JSON.stringify(opened.errors));
  return opened.state;
}

async function runTrainCli(argv, deps = {}) {
  const stdout = [];
  const stderr = [];
  const { env, gh, cwd, now, sleep } = deps;
  const code = await runPrTrainCli(argv, {
    env: env || {},
    cwd: cwd || ROOT,
    gh,
    now,
    sleep: sleep || (async () => {}),
    stdout: (line) => stdout.push(line),
    stderr: (line) => stderr.push(line),
  });
  return { code, stdout, stderr, json: JSON.parse(stdout.join('') || '{}') };
}

function metricRun(id, conclusion, status = 'completed') {
  return {
    id, name: 'ci', status, conclusion,
    created_at: '2026-12-22T00:00:00Z',
    run_started_at: '2026-12-22T00:00:00Z',
    updated_at: '2026-12-22T00:05:00Z',
  };
}

function metricsSnapshot(metrics, { since = '2026-12-21T00:00:00Z', until = '2026-12-23T00:00:00Z', includeJobs = true } = {}) {
  return {
    schema: SNAPSHOT_SCHEMA,
    kind: 'ci-metrics',
    complete: true,
    errors: [],
    window: { since, until, hours: 48 },
    options: { includeJobs, perPage: 100, maxConcurrency: 2, delayMs: 0 },
    repos: [{ repo: 'example/repo', role: 'primary', complete: true, errors: [], metrics }],
  };
}

// ---------------------------------------------------------------------------
// shared gh / view fixtures for the merge CLI tests
// ---------------------------------------------------------------------------

function mergeView(overrides = {}) {
  return {
    state: 'OPEN',
    headRefOid: HEAD,
    mergeable: 'MERGEABLE',
    statusCheckRollup: [{ __typename: 'CheckRun', name: 'ci', status: 'COMPLETED', conclusion: 'SUCCESS' }],
    ...overrides,
  };
}

function mainRunFor(sha) {
  return {
    databaseId: 9001, headSha: sha, status: 'completed', conclusion: 'success',
    workflowName: 'ci', event: 'push', headBranch: 'main',
  };
}

function makeMergeGh({
  view = mergeView(), mergeCommit = MERGE, mainRuns = [mainRunFor(MERGE)], calls = [],
} = {}) {
  const gh = async (args) => {
    const joined = args.join(' ');
    calls.push(joined);
    if (joined.startsWith('pr view 42 --json statusCheckRollup')) {
      return { ok: true, status: 0, stdout: JSON.stringify(view), stderr: '' };
    }
    if (joined.startsWith('pr merge 42 ')) return { ok: true, status: 0, stdout: 'merged', stderr: '' };
    if (joined.startsWith('pr view 42 --json mergeCommit')) {
      return { ok: true, status: 0, stdout: JSON.stringify({ mergeCommit: mergeCommit ? { oid: mergeCommit } : null, state: 'MERGED' }), stderr: '' };
    }
    if (joined.startsWith('run list --branch main --event push ')) {
      return { ok: true, status: 0, stdout: JSON.stringify(mainRuns), stderr: '' };
    }
    return { ok: false, status: 1, stdout: '', stderr: `unexpected gh ${joined}` };
  };
  return { gh, calls };
}

function mergeCommandArgs(files) {
  return [
    'merge', '--manifest', files.manifest, '--checks', files.checks, '--capacity', files.snapshot,
    '--state', files.state, '--now', new Date(NOW).toISOString(), '--pr', '42',
    '--wait-seconds', '0', '--poll-seconds', '0',
  ];
}

// ---------------------------------------------------------------------------
// R-W: prior workflow invariants, re-established independently
// ---------------------------------------------------------------------------

test('R-W1 workflow: only PR-number runs cancel; preserve every main/dispatch run; release untouched; no skip-ci', () => {
  const block = /^concurrency:\n((?: {2}.*\n)+)/m.exec(ciText)?.[1];
  assert.ok(block, 'top-level concurrency block exists');
  assert.match(block, /group: ci-\$\{\{ github\.event_name == 'pull_request' && format\('pr-\{0\}', github\.event\.pull_request\.number\) \|\| format\('run-\{0\}', github\.run_id\) \}\}/);
  assert.match(block, /cancel-in-progress: \$\{\{ github\.event_name == 'pull_request' \}\}/);
  assert.doesNotMatch(block, /github\.ref\b|event_name == 'push'/);
  assert.equal((ciText.match(/^concurrency:/gm) || []).length, 1);
  assert.equal((ciText.match(/cancel-in-progress:/g) || []).length, 1);
  assert.match(releaseText, /concurrency:\n {2}group: release-\$\{\{ github\.ref \}\}\n {2}cancel-in-progress: false/);
  assert.doesNotMatch(ciText, /\[skip ci\]|skip-ci/i);
  assert.doesNotMatch(ciText, /^\s+paths(?:-ignore)?:/m);
  assert.match(ciText, /FORCE_FULL: 'false'/);
  assert.match(ciText, /on:\n {2}push:\n {4}branches: \[main\]\n {2}pull_request:\n {2}workflow_dispatch:/);
});

test('R-W2 workflow: sequential chain, token only in the two write jobs, timeouts/Node24/caches/900s/docs-only retained', () => {
  const changes = jobBlock(ciText, 'changes');
  const secret = jobBlock(ciText, 'secret-scan');
  const admission = jobBlock(ciText, 'admission');
  const testJob = jobBlock(ciText, 'test');
  const release = jobBlock(ciText, 'release-lease');

  assert.doesNotMatch(changes, /^\s+needs:/m);
  assert.match(secret, /^\s+needs: changes\s*$/m);
  assert.match(admission, /^\s+needs: \[changes, secret-scan\]\s*$/m);
  assert.match(testJob, /^\s+needs: admission\s*$/m);
  assert.match(release, /^\s+needs: \[admission, test\]\s*$/m);
  assert.match(admission, /if: needs\.changes\.outputs\.code == 'true'/);
  assert.doesNotMatch(secret, /^\s+if:/m);
  assert.match(testJob, /if: needs\.admission\.outputs\.admitted == 'true'/);
  assert.doesNotMatch(testJob, /always\(\)/);
  assert.match(release, /if: always\(\) && needs\.admission\.result == 'success' && needs\.admission\.outputs\.admitted == 'true'/);

  assert.match(ciText, /^permissions:\n {2}contents: read$/m);
  assert.equal((ciText.match(/^\s+contents: write$/gm) || []).length, 2);
  assert.match(admission, /permissions:\n\s+contents: write/);
  assert.match(release, /permissions:\n\s+contents: write/);
  assert.doesNotMatch(changes, /contents: write/);
  assert.doesNotMatch(secret, /contents: write/);
  assert.doesNotMatch(testJob, /permissions:/);
  assert.equal((ciText.match(/^\s+GITHUB_TOKEN:/gm) || []).length, 2);
  assert.match(admission, /GITHUB_TOKEN: \$\{\{ secrets\.GITHUB_TOKEN \}\}/);
  assert.match(release, /GITHUB_TOKEN: \$\{\{ secrets\.GITHUB_TOKEN \}\}/);
  assert.doesNotMatch(testJob, /GITHUB_TOKEN/);
  assert.doesNotMatch(ciText, /continue-on-error:\s*true/);

  assert.match(changes, /timeout-minutes: 5/);
  assert.match(secret, /timeout-minutes: 5/);
  assert.match(admission, /timeout-minutes: 70/);
  assert.match(admission, /CI_ADMISSION_MAX_WAIT_MINUTES: '55'/);
  assert.match(testJob, /timeout-minutes: 25/);
  assert.match(release, /timeout-minutes: 5/);
  assert.equal((ciText.match(/node-version: 24/g) || []).length, 4);
  assert.match(testJob, /cache: npm/);
  assert.match(testJob, /path: ~\/\.cache\/ms-playwright/);
  assert.match(testJob, /fetch-depth: 0/);
  assert.match(testJob, /submodules: true/);
  assert.match(testJob, /CI_TEST_BUDGET_SECONDS: 900/);
  assert.match(testJob, /run-budgeted-tests\.mjs -- node --test --test-concurrency=2 --test-timeout=120000/);
  assert.match(secret, /run: node scripts\/secret-scan\.mjs/);
});

// ---------------------------------------------------------------------------
// R-L: prior lease invariants + runAttempt bypass probe
// ---------------------------------------------------------------------------

test('R-L1 lease math/policy unchanged: exactly 30m remaining allowed; 1ms less waits; 25m heavy + 5m buffer', async () => {
  assert.equal(LEASE_POLICY.windowMinutes, 45);
  assert.equal(LEASE_POLICY.minRemainingMinutes, 30);
  assert.equal(LEASE_POLICY.heavyJobTimeoutMinutes, 25);
  assert.equal(LEASE_POLICY.releaseJobTimeoutMinutes, 5);
  assert.equal(LEASE_MIN_REMAINING_MS - LEASE_POLICY.heavyJobTimeoutMinutes * 60_000, 5 * 60_000);

  const exactBoundary = BUCKET_START + LEASE_WINDOW_MS - LEASE_MIN_REMAINING_MS;
  const fakeA = createFakeGitHub();
  const admitted = await makeLease(fakeA, createSteppingClock(exactBoundary), { runId: 'r-boundary-ok', sha: 'a1'.repeat(20) }).acquire();
  assert.equal(admitted.bucket, BASE_BUCKET);
  assert.equal(fakeA.refs.has(admitted.leaseRef), true);

  const fakeB = createFakeGitHub();
  const lateClock = createSteppingClock(exactBoundary + 1);
  const next = await makeLease(fakeB, lateClock, { runId: 'r-boundary-late', sha: 'a2'.repeat(20) }).acquire();
  assert.equal(next.bucket, BASE_BUCKET + 1);
  assert.equal(next.leaseRef, leaseRefForBucket(BASE_BUCKET + 1));
  assert.ok(!fakeB.requests.some((r) => r.method === 'POST' && r.path.endsWith('/git/refs') && r.body?.ref === leaseRefForBucket(BASE_BUCKET)));
  assert.equal(lateClock.now(), BUCKET_START + LEASE_WINDOW_MS);
  assert.equal(leaseBucket(BUCKET_START + LEASE_WINDOW_MS - 1).bucket, BASE_BUCKET);
  assert.equal(leaseBucket(BUCKET_START + LEASE_WINDOW_MS).bucket, BASE_BUCKET + 1);
});

test('R-L2 atomic race: concurrent submissions get exactly one ref; waiters recover after own release; no PATCH/force', async () => {
  const fake = createFakeGitHub();
  const clock = createVirtualClock(IN_BUCKET);
  const racers = [1, 2, 3].map((i) => makeLease(fake, clock, { runId: `r-race-${i}`, sha: String(i).repeat(40) }));
  const results = [];
  const settled = [];
  const pending = racers.map((racer, i) => racer.acquire().then((value) => {
    results[i] = value;
    settled.push(i);
    return value;
  }));

  await driveClock(clock, () => settled.length === 1);
  assert.equal(settled.length, 1);
  assert.equal(fake.refs.size, 1);
  assert.equal(fake.refCreates.length, 1);
  assert.ok(fake.refConflicts.length >= 1, 'the atomic 422 path was hit');
  clock.advance(60_000);
  await flushMicrotasks(8);
  assert.equal(settled.length, 1, 'still held: no second heavy job admitted');

  for (let index = 1; index < racers.length; index += 1) {
    const previous = settled[index - 1];
    const released = await racers[previous].release(results[previous].leaseRef);
    assert.equal(released.released, true);
    await driveClock(clock, () => settled.length >= index + 1);
    const winner = settled[index];
    assert.equal(results[winner].admitted, true);
    assert.equal(results[winner].leaseRef, results[previous].leaseRef);
  }
  const last = settled[settled.length - 1];
  await racers[last].release(results[last].leaseRef);
  await Promise.all(pending);
  assert.equal(fake.refs.size, 0);
  assert.equal(fake.refCreates.length, 3);
  assert.equal(fake.requests.filter((r) => r.method === 'PATCH').length, 0);
  assert.equal(fake.requests.filter((r) => r.method === 'DELETE').length, 3);
});

test('R-L3 same-holder re-acquire is idempotent; a wrong holder cannot delete the lease', async () => {
  const fake = createFakeGitHub();
  const clock = createSteppingClock(IN_BUCKET);
  const lease = makeLease(fake, clock, { runId: 'r-same', sha: 'c'.repeat(40) });
  const first = await lease.acquire();
  const [a, b] = await Promise.all([lease.acquire(), lease.acquire()]);
  assert.equal(a.reused, true);
  assert.equal(b.reused, true);
  assert.equal(a.commitSha, first.commitSha);
  assert.equal(b.commitSha, first.commitSha);
  assert.equal(fake.refCreates.length, 1);

  const stranger = makeLease(fake, clock, { runId: 'r-stranger', sha: 'd'.repeat(40) });
  const foreign = await stranger.release(first.leaseRef);
  assert.equal(foreign.released, false);
  assert.equal(foreign.reason, 'not-owner');
  assert.equal(fake.refs.has(first.leaseRef), true);
  assert.equal(fake.requests.filter((r) => r.method === 'DELETE').length, 0);
  const own = await lease.release(first.leaseRef);
  assert.equal(own.released, true);
  assert.equal((await lease.release(first.leaseRef)).alreadyReleased, true);
});

test('R-L4 a cancelled holder leaves its ref until bucket roll; the waiter rolls without breaking or moving it', async () => {
  const fake = createFakeGitHub();
  const clock = createSteppingClock(IN_BUCKET);
  const held = await makeLease(fake, clock, { runId: 'r-cancelled', sha: 'd'.repeat(40) }).acquire();
  assert.equal(held.bucket, BASE_BUCKET);
  const waiter = makeLease(fake, clock, {
    runId: 'r-waiter', sha: 'e'.repeat(40), pollIntervalMs: 60_000, maxWaitMs: 2 * LEASE_WINDOW_MS,
  });
  const next = await waiter.acquire();
  assert.equal(next.bucket, held.bucket + 1);
  assert.equal(fake.refs.has(held.leaseRef), true, 'the old bucket ref is never stale-broken');
  assert.equal(fake.refs.get(held.leaseRef), held.commitSha);
  assert.equal(fake.refs.has(next.leaseRef), true);
  assert.ok(!fake.requests.some((r) => r.method === 'DELETE' || r.method === 'PATCH'));
});

test('R-L5 runAttempt bypass probe: same-run re-attempt adopts its own lease; another run id/sha cannot; attempt is metadata only', async () => {
  const fake = createFakeGitHub();
  const clock = createSteppingClock(IN_BUCKET);
  const first = makeLease(fake, clock, { runId: 'r-attempt-run', sha: 'e'.repeat(40), runAttempt: '1' });
  const lease = await first.acquire();
  assert.equal(metadataFor(fake, lease.leaseRef).runAttempt, '1');

  // Same run id/sha/workflow (a GitHub re-run, attempt 2) => same holder; the
  // existing lease is reused without a second atomic create.
  const attempt2 = makeLease(fake, clock, { runId: 'r-attempt-run', sha: 'e'.repeat(40), runAttempt: '2' });
  const again = await attempt2.acquire();
  assert.equal(again.reused, true);
  assert.equal(again.commitSha, lease.commitSha);
  assert.equal(fake.refCreates.length, 1);
  assert.equal((await attempt2.release(lease.leaseRef)).released, true);

  const fake2 = createFakeGitHub();
  const clock2 = createSteppingClock(IN_BUCKET);
  const owner = makeLease(fake2, clock2, { runId: 'r-owner', sha: 'e'.repeat(40), runAttempt: '1' });
  const owned = await owner.acquire();
  const impostor = makeLease(fake2, clock2, { runId: 'r-impostor', sha: 'e'.repeat(40), runAttempt: '2' });
  assert.notEqual(impostor.holder, owner.holder);
  const denied = await impostor.release(owned.leaseRef);
  assert.equal(denied.released, false);
  assert.equal(denied.reason, 'not-owner');
  assert.equal(fake2.refs.has(owned.leaseRef), true, 'a different run id cannot adopt or delete the lease by matching runAttempt');
  const sameRunOtherSha = makeLease(fake2, clock2, { runId: 'r-owner', sha: 'f'.repeat(40), runAttempt: '1' });
  assert.notEqual(sameRunOtherSha.holder, owner.holder);
});

test('R-L6 known residual: duplicate concurrent release can still delete a successor ref (no compare-and-delete)', async () => {
  const fake = createFakeGitHub();
  const clock = staticClock(IN_BUCKET);
  const gate = [];
  const gatedRequest = async (req) => {
    if (req.method === 'DELETE') return await new Promise((resolve) => { gate.push({ req, resolve }); });
    return fake.request(req);
  };
  const owner = makeLease(fake, clock, { runId: 'r-dup-owner', sha: 'f'.repeat(40), request: gatedRequest });
  const lease = await owner.acquire();
  const originalSha = lease.commitSha;
  const releaseA = owner.release(lease.leaseRef);
  const releaseB = owner.release(lease.leaseRef);
  assert.ok(await waitUntil(() => gate.length === 2));
  const [deleteA, deleteB] = gate;
  gate.length = 0;
  deleteA.resolve(await fake.request(deleteA.req));
  assert.equal((await releaseA).released, true);
  const successor = makeLease(fake, clock, { runId: 'r-dup-successor', sha: '9'.repeat(40) });
  assert.equal((await successor.acquire()).admitted, true);
  const successorSha = fake.refs.get(lease.leaseRef);
  assert.notEqual(successorSha, originalSha);
  deleteB.resolve(await fake.request(deleteB.req));
  assert.equal((await releaseB).released, true);
  assert.equal(fake.refs.has(lease.leaseRef), false, 'residual: successor ref removed by the duplicate DELETE');
  assert.deepEqual(fake.deletes.map((d) => d.sha), [originalSha, successorSha]);
});

test('R-L7 token/retry fail-closed and metadata redaction still hold', async () => {
  const noTokenFake = createFakeGitHub();
  await assert.rejects(
    makeLease(noTokenFake, staticClock(IN_BUCKET), { token: '', runId: 'r-no-token', sha: '6'.repeat(40) }).acquire(),
    (e) => e instanceof AdmissionError && e.code === 'missing-token',
  );
  assert.equal(noTokenFake.requests.length, 0);

  const roFake = createFakeGitHub();
  const readOnly = async (req) => (req.method === 'GET'
    ? roFake.request(req)
    : { status: 403, data: { message: 'Resource not accessible by integration' } });
  await assert.rejects(
    makeLease(roFake, staticClock(IN_BUCKET), { runId: 'r-readonly', sha: '5'.repeat(40), request: readOnly }).acquire(),
    (e) => e instanceof AdmissionError && e.code === 'lease-write-denied',
  );
  assert.equal(roFake.refs.size, 0);

  const fake = createFakeGitHub();
  let lookups = 0;
  const flaky = async (req) => {
    if (req.method === 'GET' && req.path.includes('/git/ref/') && (lookups += 1) <= 3) throw new Error('ECONNRESET (synthetic)');
    return fake.request(req);
  };
  const result = await makeLease(fake, staticClock(IN_BUCKET), { runId: 'r-retry', sha: '7'.repeat(40), request: flaky }).acquire();
  assert.equal(result.admitted, true);
  assert.equal(lookups, 4, 'initial attempt + 3 retries');
  assert.ok(!JSON.stringify(metadataFor(fake, result.leaseRef)).includes(AUDIT_TOKEN));
  assert.ok(!JSON.stringify(result).includes(AUDIT_TOKEN));

  let attempts = 0;
  const alwaysFail = async () => { attempts += 1; throw new Error('network down (synthetic)'); };
  await assert.rejects(
    makeLease(fake, staticClock(IN_BUCKET), { runId: 'r-exhaust', sha: '8'.repeat(40), request: alwaysFail }).acquire(),
    (e) => e instanceof AdmissionError && e.code === 'github-unavailable',
  );
  assert.equal(attempts, LEASE_POLICY.maxTransientRetries + 1);
});

// ---------------------------------------------------------------------------
// R-C: capacity gate + collector invariants
// ---------------------------------------------------------------------------

test('R-C1 capacity gate: stale/skew/tight boundaries, priority busy/unknown and malformed inputs still defer', () => {
  const snap = (repos = [{ repo: 'example/shared', queued: 0, in_progress: 0 }], checkedAt = new Date(NOW).toISOString()) => ({ checkedAt, repos });
  assert.equal(evaluateCapacity(snap(), { now: NOW }).decision, 'allow');
  assert.equal(evaluateCapacity(snap(undefined, new Date(NOW + CAPACITY_DEFAULTS.maxFutureSkewMs).toISOString()), { now: NOW }).decision, 'allow');
  assert.equal(evaluateCapacity(snap(undefined, new Date(NOW + CAPACITY_DEFAULTS.maxFutureSkewMs + 1).toISOString()), { now: NOW }).reason, 'snapshot-clock-skew');
  assert.equal(evaluateCapacity(snap(undefined, new Date(NOW - CAPACITY_DEFAULTS.maxSnapshotAgeMs).toISOString()), { now: NOW }).decision, 'allow');
  assert.equal(evaluateCapacity(snap(undefined, new Date(NOW - CAPACITY_DEFAULTS.maxSnapshotAgeMs - 1).toISOString()), { now: NOW }).reason, 'snapshot-stale');
  assert.equal(evaluateCapacity(snap([{ repo: 'example/shared', queued: 0, in_progress: CAPACITY_DEFAULTS.maxInProgress }]), { now: NOW }).reason, 'capacity-tight-running');
  assert.equal(evaluateCapacity(snap([{ repo: 'example/shared', queued: CAPACITY_DEFAULTS.maxJobs, in_progress: 0 }]), { now: NOW }).reason, 'capacity-tight-total');
  assert.equal(evaluateCapacity(snap([{ repo: 'example/shared', queued: 3, in_progress: 3 }]), { now: NOW }).decision, 'allow');
  assert.equal(evaluateCapacity(snap([
    { repo: 'example/shared', queued: 0, in_progress: 0 },
    { repo: 'example/priority', priority: true, queued: 1, in_progress: 0 },
  ]), { now: NOW }).reason, 'priority-repo-busy');
  assert.equal(evaluateCapacity(snap([
    { repo: 'example/shared', queued: 0, in_progress: 0 },
    { repo: 'example/priority', priority: true, known: false, queued: null, in_progress: null },
  ]), { now: NOW }).reason, 'priority-repo-unknown');
  assert.equal(evaluateCapacity(undefined, { now: NOW }).reason, 'snapshot-missing');
  assert.equal(evaluateCapacity(snap([{ repo: 'example/shared', queued: -1, in_progress: 0 }]), { now: NOW }).decision, 'defer');
  const source = read('scripts/ci/capacity-gate.mjs');
  assert.doesNotMatch(source, /\bfetch\s*\(|node:https|node:http\b|XMLHttpRequest/);
});

test('R-C2 collector still GET-only, never prints/stores the token, and a 403 repo → unknown → gate defer', async () => {
  const temp = tempDir('shall-reval-capacity-');
  try {
    const outPath = path.join(temp, 'capacity-snapshot.json');
    const methods = [];
    const request = async ({ method, url }) => {
      methods.push(method);
      if (url.includes('/repos/example/a/')) return { status: 200, data: { total_count: 1 } };
      if (url.includes('/repos/example/b/')) return { status: 403, data: { message: `forbidden raw body ${AUDIT_TOKEN}` } };
      return { status: 404, data: null };
    };
    const stdout = [];
    const stderr = [];
    const code = await runReadCapacityCli(['--out', outPath], {
      env: { GITHUB_TOKEN: AUDIT_TOKEN, SHALL_CAPACITY_REPOS: 'example/a,example/b', SHALL_CAPACITY_PRIORITY_REPOS: 'example/b' },
      request, now: NOW, cwd: temp, stdout: (l) => stdout.push(l), stderr: (l) => stderr.push(l),
    });
    assert.equal(code, 0);
    assert.ok(methods.length > 0 && methods.every((m) => m === 'GET'));
    const snapshot = JSON.parse(stdout.join(''));
    const written = readFileSync(outPath, 'utf8');
    for (const text of [stdout.join(''), stderr.join(''), written]) {
      assert.ok(!text.includes(AUDIT_TOKEN));
      assert.ok(!text.includes('forbidden raw body'));
    }
    const a = snapshot.repos.find((e) => e.repo === 'example/a');
    const b = snapshot.repos.find((e) => e.repo === 'example/b');
    assert.equal(a.known, true);
    assert.equal(b.known, false);
    assert.equal(b.error, 'http-403');
    assert.equal(snapshot.complete, false);
    const decision = evaluateCapacity(snapshot, { now: NOW });
    assert.equal(decision.decision, 'defer');
    assert.equal(decision.reason, 'priority-repo-unknown');
    const defaultConfig = defaultCapacityConfigPath(temp);
    assert.ok(defaultConfig.includes(`${path.sep}.git${path.sep}`));
    const tracked = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' }).split('\n');
    assert.ok(!tracked.some((f) => f.endsWith('shall-capacity-config.json') || f.endsWith('shall-capacity-snapshot.json')));
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});
// ---------------------------------------------------------------------------
// R-T: manifest/checks/state/hour + gated publish/merge invariants
// ---------------------------------------------------------------------------

test('R-T1 manifest/checks/train state and hourly policy revalidated', () => {
  const manifest = auditManifest();
  assert.equal(validateManifest(manifest).ok, true);
  assert.ok(validateManifest({ ...manifest, entries: manifest.entries.slice(0, 4) }).errors.some((e) => e.code === 'batch-too-small'));
  const mixedArea = manifest.entries.map((entry, i) => (i === 1 ? { ...entry, area: 'other' } : entry));
  assert.ok(validateManifest({ ...manifest, entries: mixedArea }).errors.some((e) => e.code === 'unrelated-areas'));
  assert.ok(validateManifest({ ...manifest, entries: manifest.entries.map((entry, i) => (i === 0 ? { ...entry, risk: 'high' } : entry)) }).errors.some((e) => e.code === 'high-risk-mixed'));
  assert.ok(validateManifest({ ...manifest, entries: manifest.entries.filter((e) => e.kind !== 'report') }).errors.some((e) => e.code === 'source-missing-report-refresh'));
  assert.ok(validateManifest({ ...manifest, entries: manifest.entries.map((e, i) => ({ ...e, kind: ['report', 'r01', 'docs'][i % 3] })) }).errors.some((e) => e.code === 'evidence-only-train'));

  const checks = auditChecks(manifest);
  assert.equal(validateChecks(manifest, checks, { now: NOW }).ok, true);
  assert.ok(!validateChecks(manifest, { ...checks, headSha: 'c'.repeat(40) }, { now: NOW }).ok);
  const missingRecord = clone(checks);
  delete missingRecord.entries['TEST-1'];
  assert.ok(validateChecks(manifest, missingRecord, { now: NOW }).errors.some((e) => e.code === 'checks-missing-entry' && e.entryId === 'TEST-1'));
  const stale = { ...checks, checkedAt: new Date(NOW - 7 * 3_600_000).toISOString() };
  assert.ok(validateChecks(manifest, stale, { now: NOW }).errors.some((e) => e.code === 'checks-stale'));

  const allowed = evaluateTrain({ manifest, checks, capacity: allowSnapshot(), state: initialTrainState(), now: NOW });
  assert.equal(allowed.decision, 'allow');
  assert.equal(allowed.mode, 'new');
  assert.equal(evaluateTrain({ manifest, checks, capacity: undefined, state: initialTrainState(), now: NOW }).decision, 'defer');
  const busy = { checkedAt: new Date(NOW).toISOString(), repos: [{ repo: 'example/priority', priority: true, queued: 1, in_progress: 0 }] };
  assert.equal(evaluateTrain({ manifest, checks, capacity: busy, state: initialTrainState(), now: NOW }).decision, 'defer');

  const opened = openedTrainState(manifest);
  const same = evaluateTrain({ manifest, checks, capacity: allowSnapshot(NOW + 7_200_000), state: opened, now: NOW + 7_200_000 });
  assert.equal(same.decision, 'allow');
  assert.equal(same.mode, 'update');
  const other = auditManifest({ id: 'audit-train-2' });
  const blocked = evaluateTrain({ manifest: other, checks: auditChecks(other), capacity: allowSnapshot(NOW + 60_000), state: opened, now: NOW + 60_000 });
  assert.ok(blocked.reasons.includes('train-already-open'));

  const merged = applyRecordMerged(opened, { trainId: manifest.id, now: new Date(NOW + 60_000).toISOString(), mainRun: greenMainRun(), mergeSha: MERGE });
  assert.equal(merged.ok, true, JSON.stringify(merged.errors));
  assert.equal(merged.state.openTrain, null);
  assert.equal(merged.state.lastOpenedAt, opened.lastOpenedAt);
  assert.ok(evaluateTrain({ manifest: other, checks: auditChecks(other), capacity: allowSnapshot(NOW + 3_599_999), state: merged.state, now: NOW + 3_599_999 }).reasons.includes('hourly-limit'));
  assert.equal(evaluateTrain({ manifest: other, checks: auditChecks(other), capacity: allowSnapshot(NOW + 3_600_000), state: merged.state, now: NOW + 3_600_000 }).decision, 'allow');
});

test('R-T2 deferred capacity still makes zero gh calls for publish and merge; dry-run is inert and no command pushes', async () => {
  const dir = tempDir('shall-reval-gate-');
  try {
    const manifest = auditManifest();
    const files = writeTrainFixture(dir, { manifest, state: openedTrainState(manifest) });
    const busy = path.join(dir, 'busy.json');
    writeFileSync(busy, JSON.stringify({ checkedAt: new Date(NOW).toISOString(), repos: [{ repo: 'example/priority', priority: true, queued: 1, in_progress: 0 }] }));
    let calls = 0;
    const noGh = async () => { calls += 1; throw new Error('gh must not be called when deferred'); };
    const common = ['--manifest', files.manifest, '--checks', files.checks, '--state', files.state, '--now', new Date(NOW).toISOString()];

    const pub = await runTrainCli(['publish', ...common, '--capacity', busy, '--branch', 'train/reval'], { cwd: dir, gh: noGh });
    assert.equal(pub.code, 2);
    assert.equal(calls, 0);
    rmSync(files.state, { force: true }); // publish's dry-run requires mode "new" (no open train)
    const dry = await runTrainCli(['publish', ...common, '--capacity', files.snapshot, '--branch', 'train/reval', '--dry-run'], { cwd: dir, gh: noGh });
    assert.equal(dry.code, 0);
    assert.equal(calls, 0);
    assert.ok(!dry.json.ghArgs.includes('push'));
    assert.equal(existsSync(files.state), false, 'dry-run writes no state');
    writeFileSync(files.state, JSON.stringify(openedTrainState(manifest)));
    const before = readFileSync(files.state, 'utf8');
    const mergeDeferred = await runTrainCli([
      'merge', ...common, '--capacity', busy, '--pr', '42', '--wait-seconds', '0', '--poll-seconds', '0',
    ], { cwd: dir, gh: noGh });
    assert.equal(mergeDeferred.code, 2);
    assert.equal(calls, 0);
    assert.equal(readFileSync(files.state, 'utf8'), before);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('R-M1 metric definitions: failureCount excludes cancelled/skipped; runner minutes/concurrency/queue; expected reductions', () => {
  const outcomes = summarizeRuns([
    metricRun(1, 'success'),
    metricRun(2, 'failure'),
    metricRun(3, 'timed_out'),
    metricRun(4, 'cancelled'),
    metricRun(5, 'skipped'),
    metricRun(6, null, 'in_progress'),
    metricRun(7, null, 'queued'),
  ]);
  assert.deepEqual({
    total: outcomes.total, success: outcomes.success, failures: outcomes.failures, cancelled: outcomes.cancelled,
    skipped: outcomes.skipped, inProgress: outcomes.inProgress, queued: outcomes.queued, unknownIncomplete: outcomes.unknownIncomplete,
  }, { total: 7, success: 1, failures: 2, cancelled: 1, skipped: 1, inProgress: 1, queued: 1, unknownIncomplete: 0 });

  const jobs = [
    { status: 'completed', conclusion: 'success', started_at: '2026-12-22T00:00:00Z', completed_at: '2026-12-22T00:01:00Z' },
    { status: 'completed', conclusion: 'cancelled', started_at: '2026-12-22T00:00:00Z', completed_at: '2026-12-22T00:00:30Z' },
    { status: 'completed', conclusion: 'skipped', started_at: '2026-12-22T00:00:00Z', completed_at: '2026-12-22T00:05:00Z' },
    { status: 'in_progress', conclusion: null, started_at: '2026-12-22T00:00:00Z' },
    { status: 'completed', conclusion: 'success' },
  ];
  assert.equal(computeRunnerMinutes(jobs), 1.5, 'completed non-skipped wall minutes only (1m + 0.5m)');
  assert.equal(maxConcurrency([
    { start: '2026-12-22T00:00:00Z', end: '2026-12-22T00:00:10Z' },
    { start: '2026-12-22T00:00:05Z', end: '2026-12-22T00:00:15Z' },
    { start: '2026-12-22T00:00:15Z', end: '2026-12-22T00:00:20Z' },
  ]), 2, 'back-to-back intervals do not overlap');
  assert.equal(percentile([1, 2, 3, 4], 0.5), 2.5);

  const queue = computeQueueLatency([
    { created_at: '2026-12-22T00:00:00Z', started_at: '2026-12-22T00:00:01Z' },
    { created_at: '2026-12-22T00:00:00Z', started_at: '2026-12-22T00:00:02Z' },
    { created_at: '2026-12-22T00:00:00Z', started_at: '2026-12-22T00:00:03Z' },
    { created_at: '2026-12-22T00:00:00Z', started_at: '2026-12-22T00:00:04Z' },
    { created_at: '2026-12-22T00:00:00Z', started_at: null },
  ]);
  assert.equal(queue.count, 4);
  assert.equal(queue.p50, 2.5);
  assert.equal(queue.p95, 3.85);
  assert.equal(queue.excluded, 1);

  const baselineMetrics = summarizeRepoMetrics({
    runs: [metricRun(1, 'success'), metricRun(2, 'failure'), metricRun(3, 'failure'), metricRun(4, 'cancelled')],
    jobs: [],
  });
  const afterMetrics = summarizeRepoMetrics({
    runs: [metricRun(5, 'success'), metricRun(6, 'success')],
    jobs: [],
  });
  const baseline = metricsSnapshot(baselineMetrics, { since: '2026-12-21T00:00:00Z', until: '2026-12-23T00:00:00Z' });
  const after = metricsSnapshot(afterMetrics, { since: '2026-12-25T00:00:00Z', until: '2026-12-27T00:00:00Z' });
  const comparison = compareSnapshots(baseline, after, { now: NOW });
  assert.equal(comparison.ok, true, JSON.stringify(comparison.error || {}));
  const primary = comparison.roles.primary.metrics;
  assert.equal(primary.runCount.baseline, 4);
  assert.equal(primary.runCount.after, 2);
  assert.equal(primary.runCount.delta, -2);
  assert.equal(primary.runCount.reductionPct, 50);
  assert.equal(primary.failureCount.baseline, 2);
  assert.equal(primary.failureCount.after, 0);
  assert.equal(primary.failureCount.reductionPct, 100);
  assert.equal(primary.wallRunnerMinutes.unit, 'minutes');
  assert.equal(primary.jobConcurrencyMax.available, true);
});

test('R-M2 compare refuses incomplete/mismatched snapshots', () => {
  const baseMetrics = summarizeRepoMetrics({ runs: [metricRun(1, 'success')], jobs: [] });
  const base = metricsSnapshot(baseMetrics);
  const after = metricsSnapshot(baseMetrics, { since: '2026-12-25T00:00:00Z', until: '2026-12-27T00:00:00Z' });
  assert.equal(compareSnapshots(base, after, { now: NOW }).ok, true);

  const cases = [];
  { const b = clone(base); b.complete = false; cases.push([b, after, 'baseline-incomplete']); }
  { const b = clone(base); b.repos[0].complete = false; cases.push([b, after, 'baseline-incomplete']); }
  { const b = clone(base); b.repos[0].errors = [{ code: 'runs-truncated' }]; cases.push([b, after, 'baseline-incomplete']); }
  { const a = clone(after); a.complete = false; cases.push([base, a, 'after-incomplete']); }
  { const a = clone(after); a.repos[0].errors = [{ code: 'jobs-truncated' }]; cases.push([base, a, 'after-incomplete']); }
  { const a = clone(after); a.repos.push({ ...clone(a.repos[0]), repo: 'example/other' }); cases.push([base, a, 'repo-set-mismatch']); }
  { const a = clone(after); a.repos[0].role = 'comparable'; cases.push([base, a, 'repo-role-mismatch']); }
  { const a = clone(after); a.options.includeJobs = false; cases.push([base, a, 'job-collection-mismatch']); }
  for (const [baselineInput, afterInput, expected] of cases) {
    const result = compareSnapshots(baselineInput, afterInput, { now: NOW });
    assert.equal(result.ok, false, `expected rejection for ${expected}`);
    assert.equal(result.error?.code, expected);
  }
});
// ---------------------------------------------------------------------------
// F1 re-validation: exact merge-SHA binding at every entry point
// ---------------------------------------------------------------------------

test('RF1-1 evaluateMainRun: missing/blank/non-string mergeSha fail closed; wrong sha rejected; empty head rejected', () => {
  const run = greenMainRun();
  assert.equal(evaluateMainRun(run, { mergeSha: MERGE }).green, true);
  const missingVerdict = evaluateMainRun(run);
  assert.equal(missingVerdict.green, false);
  assert.ok(missingVerdict.reasons.includes('merge-sha-required'));
  for (const missing of [undefined, '', '   ', null, 123, {}]) {
    const verdict = evaluateMainRun(run, { mergeSha: missing });
    assert.equal(verdict.green, false, `mergeSha=${JSON.stringify(missing)} must fail closed`);
    assert.ok(verdict.reasons.includes('merge-sha-required'));
  }
  const wrong = evaluateMainRun(greenMainRun({ head_sha: 'c'.repeat(40) }), { mergeSha: MERGE });
  assert.equal(wrong.green, false);
  assert.ok(wrong.reasons.includes('main-run-sha-mismatch'));
  assert.equal(evaluateMainRun(greenMainRun({ head_sha: '' }), { mergeSha: MERGE }).reasons.includes('main-run-missing-sha'), true);
  assert.equal(evaluateMainRun(greenMainRun({ head_sha: null }), { mergeSha: MERGE }).green, false);
  assert.equal(evaluateMainRun(greenMainRun({ head_sha: '   ' }), { mergeSha: MERGE }).green, false);
  assert.equal(evaluateMainRun(greenMainRun({ head_sha: MERGE.toUpperCase() }), { mergeSha: MERGE }).green, true, 'SHA comparison is case-insensitive');
  assert.equal(evaluateMainRun(undefined, { mergeSha: MERGE }).green, false);
  assert.equal(evaluateMainRun(null).green, false);
});

test('RF1-2 applyRecordMerged: missing or mismatching mergeSha leaves state intact; exact match closes and records that sha', () => {
  const manifest = auditManifest();
  const opened = openedTrainState(manifest);
  const before = JSON.stringify(opened);
  const now = new Date(NOW + 60_000).toISOString();
  const wrongRun = greenMainRun({ head_sha: 'c'.repeat(40) });

  const missing = applyRecordMerged(opened, { trainId: manifest.id, now, mainRun: greenMainRun(), mergeSha: undefined });
  assert.equal(missing.ok, false);
  assert.ok(missing.errors.some((e) => e.code === 'merge-sha-required'));
  assert.equal(missing.state, undefined);

  const wrongSha = applyRecordMerged(opened, { trainId: manifest.id, now, mainRun: greenMainRun(), mergeSha: 'c'.repeat(40) });
  assert.equal(wrongSha.ok, false);
  assert.ok(wrongSha.errors.some((e) => e.code === 'main-run-sha-mismatch'));
  assert.equal(wrongSha.state, undefined);

  const wrongRunResult = applyRecordMerged(opened, { trainId: manifest.id, now, mainRun: wrongRun, mergeSha: MERGE });
  assert.equal(wrongRunResult.ok, false);
  assert.ok(wrongRunResult.errors.some((e) => e.code === 'main-run-sha-mismatch'));

  assert.equal(JSON.stringify(opened), before, 'the input state must not be mutated by any rejected attempt');
  assert.equal(opened.openTrain.id, manifest.id);
  assert.equal(opened.lastMergedAt, null);

  const good = applyRecordMerged(opened, { trainId: manifest.id, now, mainRun: greenMainRun(), mergeSha: MERGE });
  assert.equal(good.ok, true, JSON.stringify(good.errors));
  assert.equal(good.state.openTrain, null);
  assert.equal(good.state.history.find((item) => item.id === manifest.id).mergeSha, MERGE);
  assert.equal(good.state.lastOpenedAt, opened.lastOpenedAt);
});

test('RF1-3 record-merged CLI: missing/wrong sha or run defers with byte-identical state; correct, manifest and flag-precedence paths behave', async () => {
  const dir = tempDir('shall-reval-f1-cli-');
  try {
    const manifest = auditManifest(); // no manifest.mergeSha
    const files = writeTrainFixture(dir, { manifest, state: openedTrainState(manifest) });
    const opened = readFileSync(files.state, 'utf8');
    const correctPath = path.join(dir, 'run-correct.json');
    writeFileSync(correctPath, JSON.stringify(greenMainRun()));
    const wrongRunPath = path.join(dir, 'run-wrong.json');
    writeFileSync(wrongRunPath, JSON.stringify(greenMainRun({ head_sha: 'c'.repeat(40) })));
    const nowIso = new Date(NOW + 60_000).toISOString();

    const argsFor = (manifestPath = files.manifest) => ['record-merged', '--manifest', manifestPath, '--state', files.state, '--now', nowIso];

    const missing = await runTrainCli([...argsFor(), '--main-run', correctPath], { cwd: dir });
    assert.equal(missing.code, 2, 'missing --merge-sha and no manifest.mergeSha defers');
    assert.ok(missing.json.reasons.includes('merge-sha-required'));
    assert.equal(readFileSync(files.state, 'utf8'), opened);

    const wrongRun = await runTrainCli([...argsFor(), '--main-run', wrongRunPath, '--merge-sha', MERGE], { cwd: dir });
    assert.equal(wrongRun.code, 2);
    assert.ok(wrongRun.json.reasons.includes('main-run-sha-mismatch'));
    assert.equal(readFileSync(files.state, 'utf8'), opened);

    const wrongFlag = await runTrainCli([...argsFor(), '--main-run', correctPath, '--merge-sha', 'c'.repeat(40)], { cwd: dir });
    assert.equal(wrongFlag.code, 2);
    assert.ok(wrongFlag.json.reasons.includes('main-run-sha-mismatch'));
    assert.equal(readFileSync(files.state, 'utf8'), opened);

    const missingFlagValue = await runTrainCli([...argsFor(), '--main-run', correctPath, '--merge-sha', '   '], { cwd: dir });
    assert.equal(missingFlagValue.code, 2);
    assert.ok(missingFlagValue.json.reasons.includes('merge-sha-required'));
    assert.equal(readFileSync(files.state, 'utf8'), opened);

    const correct = await runTrainCli([...argsFor(), '--main-run', correctPath, '--merge-sha', MERGE], { cwd: dir });
    assert.equal(correct.code, 0, JSON.stringify(correct.json));
    const closed = JSON.parse(readFileSync(files.state, 'utf8'));
    assert.equal(closed.openTrain, null);
    assert.equal(closed.history.find((item) => item.id === manifest.id).mergeSha, MERGE);
    const closedBytes = readFileSync(files.state, 'utf8');

    // After success an idempotent repeat needs the SAME sha; wrong/missing still defer and do not rewrite state.
    const repeat = await runTrainCli([...argsFor(), '--main-run', correctPath, '--merge-sha', MERGE], { cwd: dir });
    assert.equal(repeat.code, 0);
    assert.equal(repeat.json.idempotent, true);
    assert.equal(readFileSync(files.state, 'utf8'), closedBytes);

    const repeatWrong = await runTrainCli([...argsFor(), '--main-run', correctPath, '--merge-sha', 'c'.repeat(40)], { cwd: dir });
    assert.equal(repeatWrong.code, 2);
    assert.ok(repeatWrong.json.reasons.includes('merge-sha-mismatch'));
    assert.equal(readFileSync(files.state, 'utf8'), closedBytes);

    const repeatMissing = await runTrainCli([...argsFor(), '--main-run', correctPath], { cwd: dir });
    assert.equal(repeatMissing.code, 2);
    assert.ok(repeatMissing.json.reasons.includes('merge-sha-required'));
    assert.equal(readFileSync(files.state, 'utf8'), closedBytes);

    // manifest.mergeSha is the explicit alternative (no flag). A mismatching manifest.mergeSha defers with state intact.
    writeFileSync(files.state, opened);
    const manifestGood = path.join(dir, 'manifest-good-sha.json');
    writeFileSync(manifestGood, JSON.stringify({ ...manifest, mergeSha: MERGE }));
    const viaManifest = await runTrainCli([...argsFor(manifestGood), '--main-run', correctPath], { cwd: dir });
    assert.equal(viaManifest.code, 0, JSON.stringify(viaManifest.json));
    assert.equal(JSON.parse(readFileSync(files.state, 'utf8')).openTrain, null);

    writeFileSync(files.state, opened);
    const manifestWrong = path.join(dir, 'manifest-wrong-sha.json');
    writeFileSync(manifestWrong, JSON.stringify({ ...manifest, mergeSha: 'c'.repeat(40) }));
    const wrongManifest = await runTrainCli([...argsFor(manifestWrong), '--main-run', correctPath], { cwd: dir });
    assert.equal(wrongManifest.code, 2);
    assert.ok(wrongManifest.json.reasons.includes('main-run-sha-mismatch'), 'manifest.mergeSha must match the run head_sha');
    assert.equal(readFileSync(files.state, 'utf8'), opened);

    const manifestBlank = path.join(dir, 'manifest-blank-sha.json');
    writeFileSync(manifestBlank, JSON.stringify({ ...manifest, mergeSha: '   ' }));
    const blankManifest = await runTrainCli([...argsFor(manifestBlank), '--main-run', correctPath], { cwd: dir });
    assert.equal(blankManifest.code, 2);
    assert.ok(blankManifest.json.reasons.includes('merge-sha-required'));
    assert.equal(readFileSync(files.state, 'utf8'), opened);

    // Flag precedence, both directions: an explicit correct flag overrides a wrong manifest value,
    // while an explicit wrong flag is not rescued by a correct manifest value.
    const flagWins = await runTrainCli([...argsFor(manifestWrong), '--main-run', correctPath, '--merge-sha', MERGE], { cwd: dir });
    assert.equal(flagWins.code, 0, 'explicit --merge-sha wins over manifest.mergeSha; the run is bound to the flag');
    writeFileSync(files.state, opened);
    const wrongFlagWithRightManifest = await runTrainCli([...argsFor(manifestGood), '--main-run', correctPath, '--merge-sha', 'c'.repeat(40)], { cwd: dir });
    assert.equal(wrongFlagWithRightManifest.code, 2);
    assert.ok(wrongFlagWithRightManifest.json.reasons.includes('main-run-sha-mismatch'));
    assert.equal(readFileSync(files.state, 'utf8'), opened);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('RF1-4 merge command: post-merge main run must be at the exact resolved merge SHA; a green run for another SHA never closes the train', async () => {
  const dir = tempDir('shall-reval-f1-merge-');
  try {
    const manifest = auditManifest();
    const files = writeTrainFixture(dir, { manifest, state: openedTrainState(manifest) });
    const openedBytes = readFileSync(files.state, 'utf8');

    const ghWrong = makeMergeGh({ mainRuns: [mainRunFor('c'.repeat(40))] });
    const wrong = await runTrainCli(mergeCommandArgs(files), { cwd: dir, gh: ghWrong.gh });
    assert.equal(wrong.code, 2);
    assert.ok(wrong.json.reasons.includes('main-run-not-observed'));
    assert.equal(readFileSync(files.state, 'utf8'), openedBytes, 'train stays open when only another SHA is green');
    assert.ok(ghWrong.calls.includes(`pr merge 42 --squash --match-head-commit ${HEAD}`), 'the merge itself was pinned to the reviewed PR head');

    const ghRed = makeMergeGh({ mainRuns: [{ ...mainRunFor(MERGE), conclusion: 'failure' }] });
    const red = await runTrainCli(mergeCommandArgs(files), { cwd: dir, gh: ghRed.gh });
    assert.equal(red.code, 2);
    assert.ok(red.json.reasons.includes('main-run-not-green'));
    assert.equal(readFileSync(files.state, 'utf8'), openedBytes);

    const ghGood = makeMergeGh({ mainRuns: [mainRunFor('c'.repeat(40)), mainRunFor(MERGE)] });
    const good = await runTrainCli(mergeCommandArgs(files), { cwd: dir, gh: ghGood.gh });
    assert.equal(good.code, 0, JSON.stringify(good.json));
    const closed = JSON.parse(readFileSync(files.state, 'utf8'));
    assert.equal(closed.openTrain, null);
    assert.equal(closed.history.find((item) => item.id === manifest.id).mergeSha, MERGE);
    assert.equal(good.json.mergeSha, MERGE);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('RF1-5 idempotent repeat: same merge SHA is a no-op allow; a wrong or missing SHA is refused and state is unchanged', () => {
  const manifest = auditManifest();
  const opened = openedTrainState(manifest);
  const merged = applyRecordMerged(opened, { trainId: manifest.id, now: new Date(NOW + 60_000).toISOString(), mainRun: greenMainRun(), mergeSha: MERGE });
  assert.equal(merged.ok, true);
  const closedBytes = JSON.stringify(merged.state);

  const repeat = applyRecordMerged(merged.state, { trainId: manifest.id, now: new Date(NOW + 999_000).toISOString(), mainRun: greenMainRun(), mergeSha: MERGE });
  assert.equal(repeat.ok, true);
  assert.equal(repeat.idempotent, true);
  assert.equal(JSON.stringify(repeat.state), closedBytes, 'a repeat does not move lastMergedAt/history timestamps');
  assert.equal(merged.state.openTrain, null);

  const repeatWrong = applyRecordMerged(merged.state, { trainId: manifest.id, now: new Date(NOW + 999_000).toISOString(), mainRun: greenMainRun(), mergeSha: 'c'.repeat(40) });
  assert.equal(repeatWrong.ok, false);
  assert.ok(repeatWrong.errors.some((e) => e.code === 'merge-sha-mismatch'));
  assert.equal(JSON.stringify(merged.state), closedBytes);

  const repeatMissing = applyRecordMerged(merged.state, { trainId: manifest.id, now: new Date(NOW + 999_000).toISOString(), mainRun: greenMainRun() });
  assert.equal(repeatMissing.ok, false);
  assert.ok(repeatMissing.errors.some((e) => e.code === 'merge-sha-required'));
  assert.equal(JSON.stringify(merged.state), closedBytes);

  const otherId = applyRecordMerged(merged.state, { trainId: 'some-other-train', now: new Date(NOW + 999_000).toISOString(), mainRun: greenMainRun(), mergeSha: MERGE });
  assert.equal(otherId.ok, false);
  assert.ok(otherId.errors.some((e) => e.code === 'no-open-train'));
});

test('RF4 FIXED: a closed history entry without a recorded mergeSha fails closed; same-SHA repeat stays idempotent', async () => {
  const manifest = auditManifest();
  const opened = openedTrainState(manifest);
  // Build the closed shape with no history.mergeSha (legacy/corrupt/hand-edited
  // local state). The fixed branch must refuse to treat this as the same merge.
  const closed = clone(opened);
  closed.openTrain = null;
  closed.lastMergedAt = new Date(NOW + 60_000).toISOString();
  closed.history[0].mergedAt = closed.lastMergedAt;
  delete closed.history[0].mergeSha;
  const closedBytes = JSON.stringify(closed);
  const arbitrarySha = 'd'.repeat(40);

  const result = applyRecordMerged(closed, {
    trainId: manifest.id, now: new Date(NOW + 120_000).toISOString(),
    mainRun: greenMainRun({ head_sha: 'f'.repeat(40) }), mergeSha: arbitrarySha,
  });
  assert.equal(result.ok, false, 'RF4 FIXED: a closed entry without mergeSha cannot prove the same SHA');
  assert.notEqual(result.idempotent, true);
  assert.ok(result.errors.some((e) => e.code === 'closed-history-merge-sha-missing'), JSON.stringify(result.errors));
  assert.equal(JSON.stringify(closed), closedBytes, 'the input state is not mutated');
  assert.equal(JSON.stringify(result.state ?? closed), closedBytes, 'no replacement state is produced');

  // null / blank / non-string recorded values are just as unproven as a missing one.
  for (const recorded of [null, '', '   ', 0, false, 42]) {
    const legacy = clone(closed);
    legacy.history[0].mergeSha = recorded;
    const before = JSON.stringify(legacy);
    const verdict = applyRecordMerged(legacy, {
      trainId: manifest.id, now: new Date(NOW + 120_000).toISOString(),
      mainRun: greenMainRun({ head_sha: 'f'.repeat(40) }), mergeSha: arbitrarySha,
    });
    assert.equal(verdict.ok, false, `recorded mergeSha=${JSON.stringify(recorded)} must fail closed`);
    assert.ok(verdict.errors.some((e) => e.code === 'closed-history-merge-sha-missing'));
    assert.equal(JSON.stringify(legacy), before);
  }

  // Control: a normally closed record still accepts only the exact same SHA.
  const merged = applyRecordMerged(opened, { trainId: manifest.id, now: new Date(NOW + 60_000).toISOString(), mainRun: greenMainRun(), mergeSha: MERGE });
  assert.equal(merged.ok, true, JSON.stringify(merged.errors));
  const mergedBytes = JSON.stringify(merged.state);
  const repeat = applyRecordMerged(merged.state, { trainId: manifest.id, now: new Date(NOW + 999_000).toISOString(), mainRun: greenMainRun(), mergeSha: MERGE });
  assert.equal(repeat.ok, true);
  assert.equal(repeat.idempotent, true);
  assert.equal(JSON.stringify(repeat.state), mergedBytes, 'a same-SHA repeat does not move timestamps');
  const wrong = applyRecordMerged(merged.state, { trainId: manifest.id, now: new Date(NOW + 999_000).toISOString(), mainRun: greenMainRun(), mergeSha: arbitrarySha });
  assert.equal(wrong.ok, false);
  assert.ok(wrong.errors.some((e) => e.code === 'merge-sha-mismatch'));
  assert.equal(JSON.stringify(merged.state), mergedBytes);

  // Through the CLI the missing-history-SHA shape now defers with exit 2 and
  // the state file byte-identical; only the same-SHA repeat still exits 0.
  const dir = tempDir('shall-reval-rf4-');
  try {
    const files = writeTrainFixture(dir, { manifest, state: closed });
    const before = readFileSync(files.state, 'utf8');
    const runF = path.join(dir, 'run-f.json');
    writeFileSync(runF, JSON.stringify(greenMainRun({ head_sha: 'f'.repeat(40) })));
    const cli = await runTrainCli([
      'record-merged', '--manifest', files.manifest, '--state', files.state,
      '--now', new Date(NOW + 120_000).toISOString(), '--main-run', runF, '--merge-sha', arbitrarySha,
    ], { cwd: dir });
    assert.equal(cli.code, 2, 'RF4 FIXED: CLI rejects an arbitrary merge-sha for a closed record without a recorded sha');
    assert.ok(cli.json.reasons.includes('closed-history-merge-sha-missing'), JSON.stringify(cli.json.reasons));
    assert.notEqual(cli.json.idempotent, true);
    assert.equal(readFileSync(files.state, 'utf8'), before, 'state file stays byte-identical');

    const goodFiles = writeTrainFixture(dir, { manifest, state: merged.state });
    const goodBefore = readFileSync(goodFiles.state, 'utf8');
    const goodRun = path.join(dir, 'run-good.json');
    writeFileSync(goodRun, JSON.stringify(greenMainRun()));
    const same = await runTrainCli([
      'record-merged', '--manifest', goodFiles.manifest, '--state', goodFiles.state,
      '--now', new Date(NOW + 999_000).toISOString(), '--main-run', goodRun, '--merge-sha', MERGE,
    ], { cwd: dir });
    assert.equal(same.code, 0, JSON.stringify(same.json));
    assert.equal(same.json.idempotent, true);
    assert.equal(readFileSync(goodFiles.state, 'utf8'), goodBefore, 'same-SHA repeat leaves the state bytes unchanged');

    const wrongCli = await runTrainCli([
      'record-merged', '--manifest', goodFiles.manifest, '--state', goodFiles.state,
      '--now', new Date(NOW + 999_000).toISOString(), '--main-run', goodRun, '--merge-sha', arbitrarySha,
    ], { cwd: dir });
    assert.equal(wrongCli.code, 2);
    assert.ok(wrongCli.json.reasons.includes('merge-sha-mismatch'));
    assert.equal(readFileSync(goodFiles.state, 'utf8'), goodBefore);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
// ---------------------------------------------------------------------------
// F2 re-validation: PR view fields must be present; head is always pinned
// ---------------------------------------------------------------------------

test('RF2-1 merge fails closed on missing/blank/non-string headRefOid: pr-head-missing, one view only, state byte-identical', async () => {
  const dir = tempDir('shall-reval-f2-head-');
  try {
    const manifest = auditManifest();
    const files = writeTrainFixture(dir, { manifest, state: openedTrainState(manifest) });
    const before = readFileSync(files.state, 'utf8');

    for (const head of [undefined, null, '', '   ', 123]) {
      const view = mergeView();
      if (head === undefined) delete view.headRefOid;
      else view.headRefOid = head;
      const gh = makeMergeGh({ view });
      const result = await runTrainCli(mergeCommandArgs(files), { cwd: dir, gh: gh.gh });
      assert.equal(result.code, 2, `headRefOid=${JSON.stringify(head)} must defer`);
      assert.ok(result.json.reasons.includes('pr-head-missing'), `reason for ${JSON.stringify(head)}`);
      assert.equal(gh.calls.length, 1, 'only the read-only gh pr view is made');
      assert.ok(!gh.calls.some((call) => call.startsWith('pr merge ')), 'no gh pr merge without a head');
      assert.equal(readFileSync(files.state, 'utf8'), before, 'state stays open and byte-identical');
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('RF2-2 merge fails closed on missing/blank state; non-OPEN state is refused before any merge call', async () => {
  const dir = tempDir('shall-reval-f2-state-');
  try {
    const manifest = auditManifest();
    const files = writeTrainFixture(dir, { manifest, state: openedTrainState(manifest) });
    const before = readFileSync(files.state, 'utf8');

    for (const state of [undefined, null, '', '   ']) {
      const view = mergeView();
      if (state === undefined) delete view.state;
      else view.state = state;
      const gh = makeMergeGh({ view });
      const result = await runTrainCli(mergeCommandArgs(files), { cwd: dir, gh: gh.gh });
      assert.equal(result.code, 2, `state=${JSON.stringify(state)} must defer`);
      assert.ok(result.json.reasons.includes('pr-state-missing'));
      assert.equal(gh.calls.length, 1);
      assert.ok(!gh.calls.some((call) => call.startsWith('pr merge ')));
      assert.equal(readFileSync(files.state, 'utf8'), before);
    }

    for (const state of ['CLOSED', 'MERGED']) {
      const gh = makeMergeGh({ view: mergeView({ state }) });
      const result = await runTrainCli(mergeCommandArgs(files), { cwd: dir, gh: gh.gh });
      assert.equal(result.code, 2);
      assert.ok(result.json.reasons.includes('pr-not-open'));
      assert.equal(gh.calls.length, 1);
      assert.ok(!gh.calls.some((call) => call.startsWith('pr merge ')));
      assert.equal(readFileSync(files.state, 'utf8'), before);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('RF2-3 head mismatch defers (control); matching non-empty headRefOid is always passed to --match-head-commit before recording', async () => {
  const dir = tempDir('shall-reval-f2-match-');
  try {
    const manifest = auditManifest();
    const files = writeTrainFixture(dir, { manifest, state: openedTrainState(manifest) });
    const before = readFileSync(files.state, 'utf8');

    const mismatchGh = makeMergeGh({ view: mergeView({ headRefOid: 'd'.repeat(40) }) });
    const mismatch = await runTrainCli(mergeCommandArgs(files), { cwd: dir, gh: mismatchGh.gh });
    assert.equal(mismatch.code, 2);
    assert.ok(mismatch.json.reasons.includes('pr-head-mismatch'));
    assert.equal(mismatchGh.calls.length, 1);
    assert.ok(!mismatchGh.calls.some((call) => call.startsWith('pr merge ')));
    assert.equal(readFileSync(files.state, 'utf8'), before);

    const goodGh = makeMergeGh({ view: mergeView(), mergeCommit: MERGE, mainRuns: [mainRunFor(MERGE)] });
    const good = await runTrainCli(mergeCommandArgs(files), { cwd: dir, gh: goodGh.gh });
    assert.equal(good.code, 0, JSON.stringify(good.json));
    assert.ok(goodGh.calls.includes(`pr merge 42 --squash --match-head-commit ${HEAD}`));
    assert.equal(goodGh.calls.filter((call) => call.startsWith('pr merge ')).length, 1);
    assert.equal(JSON.parse(readFileSync(files.state, 'utf8')).openTrain, null);

    // Trimmed-but-equal head is accepted and the trimmed value is what gets pinned.
    writeFileSync(files.state, JSON.stringify(openedTrainState(manifest)));
    const spacedGh = makeMergeGh({ view: mergeView({ headRefOid: `  ${HEAD}  ` }) });
    const spaced = await runTrainCli(mergeCommandArgs(files), { cwd: dir, gh: spacedGh.gh });
    assert.equal(spaced.code, 0, JSON.stringify(spaced.json));
    assert.ok(spacedGh.calls.includes(`pr merge 42 --squash --match-head-commit ${HEAD}`));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// F3 re-validation: total_count re-check on every requested page
// ---------------------------------------------------------------------------

const WINDOW = {
  since: '2026-12-21T00:00:00Z',
  until: '2026-12-23T00:00:00Z',
  now: NOW,
  delayMs: 0,
};

function pageNumberOf(url) {
  return Number(/[?&]page=(\d+)/.exec(url)[1]);
}

test('RF3-1 runs total_count growth on a later page → incomplete runs-truncated; compare refuses; decrease also incomplete', async () => {
  const makeRequest = (secondTotal) => {
    const urls = [];
    const request = async ({ method, url }) => {
      assert.equal(method, 'GET');
      urls.push(url);
      if (url.includes('/actions/runs?')) {
        const page = pageNumberOf(url);
        if (page === 1) return { status: 200, data: { total_count: 2, workflow_runs: [metricRun(1, 'success'), metricRun(2, 'success')] } };
        if (page === 2) return { status: 200, data: { total_count: secondTotal, workflow_runs: [metricRun(3, 'success')] } };
        return { status: 200, data: { total_count: secondTotal, workflow_runs: [] } };
      }
      if (url.includes('/jobs?')) return { status: 200, data: { total_count: 0, jobs: [] } };
      return { status: 404, data: null };
    };
    return { request, urls };
  };

  // Growth from 2 to 3 on page 2: page 1 is full (2 == per_page), so page 2 is requested.
  const grown = makeRequest(3);
  const snapshot = await collectSnapshot({
    repos: [{ repo: 'example/repo', role: 'primary' }], ...WINDOW, includeJobs: true, perPage: 2, request: grown.request,
  });
  assert.ok(grown.urls.some((url) => /[?&]page=2\b/.test(url) && url.includes('/actions/runs?')), 'page 2 was requested');
  assert.equal(snapshot.complete, false);
  assert.equal(snapshot.repos[0].complete, false);
  assert.equal(snapshot.repos[0].metrics, null, 'no misleading partial metrics for a failed run listing');
  const err = snapshot.errors.find((e) => e.stage === 'runs');
  assert.ok(err);
  assert.equal(err.code, 'runs-truncated');
  assert.equal(err.expected, 3);
  assert.equal(err.got, 2);

  const completeBaseline = metricsSnapshot(summarizeRepoMetrics({ runs: [metricRun(1, 'success')], jobs: [] }));
  assert.equal(compareSnapshots(completeBaseline, snapshot, { now: NOW }).ok, false);
  assert.equal(compareSnapshots(completeBaseline, snapshot, { now: NOW }).error.code, 'after-incomplete');
  assert.equal(compareSnapshots(snapshot, completeBaseline, { now: NOW }).error.code, 'baseline-incomplete');

  // A decrease mid-pagination is also an inconsistent snapshot (no silent success).
  const shrunk = makeRequest(1);
  const shrunkSnapshot = await collectSnapshot({
    repos: [{ repo: 'example/repo', role: 'primary' }], ...WINDOW, includeJobs: true, perPage: 2, request: shrunk.request,
  });
  assert.equal(shrunkSnapshot.complete, false);
  assert.equal(shrunkSnapshot.errors.find((e) => e.stage === 'runs').code, 'runs-truncated');
});

test('RF3-2 jobs total_count growth on a later page → jobs-truncated; snapshot incomplete and compare refuses', async () => {
  const job = (id) => ({
    id, name: 'test', status: 'completed', conclusion: 'success',
    created_at: '2026-12-22T00:00:00Z', started_at: '2026-12-22T00:00:10Z', completed_at: '2026-12-22T00:01:00Z',
  });
  const jobPages = [];
  const request = async ({ method, url }) => {
    assert.equal(method, 'GET');
    if (url.includes('/actions/runs?')) {
      const page = pageNumberOf(url);
      if (page === 1) return { status: 200, data: { total_count: 1, workflow_runs: [metricRun(9, 'success')] } };
      return { status: 200, data: { total_count: 1, workflow_runs: [] } };
    }
    if (url.includes('/jobs?')) {
      const page = pageNumberOf(url);
      jobPages.push(page);
      if (page === 1) return { status: 200, data: { total_count: 1, jobs: [job(1)] } };
      if (page === 2) return { status: 200, data: { total_count: 2, jobs: [job(2)] } };
      return { status: 200, data: { total_count: 2, jobs: [] } };
    }
    return { status: 404, data: null };
  };
  const snapshot = await collectSnapshot({
    repos: [{ repo: 'example/repo', role: 'primary' }], ...WINDOW, includeJobs: true, perPage: 1, request,
  });
  assert.ok(jobPages.includes(2), 'full jobs page 1 is followed by page 2');
  assert.equal(snapshot.complete, false);
  const err = snapshot.errors.find((e) => e.stage === 'jobs');
  assert.ok(err);
  assert.equal(err.code, 'jobs-truncated');
  assert.equal(err.expected, 2);
  assert.equal(err.got, 1);
  const baseline = metricsSnapshot(summarizeRepoMetrics({ runs: [metricRun(1, 'success')], jobs: [] }));
  assert.equal(compareSnapshots(baseline, snapshot, { now: NOW }).ok, false);
  assert.equal(compareSnapshots(baseline, snapshot, { now: NOW }).error.code, 'after-incomplete');
});

test('RF3-3 total_count growth first seen on page 3 is still caught; stable normal pagination remains complete', async () => {
  const requestFor = (thirdTotal) => {
    const urls = [];
    const request = async ({ method, url }) => {
      assert.equal(method, 'GET');
      urls.push(url);
      if (url.includes('/actions/runs?')) {
        const page = pageNumberOf(url);
        if (page === 1) return { status: 200, data: { total_count: 3, workflow_runs: [metricRun(1, 'success')] } };
        if (page === 2) return { status: 200, data: { total_count: 3, workflow_runs: [metricRun(2, 'success')] } };
        if (page === 3) return { status: 200, data: { total_count: thirdTotal, workflow_runs: [metricRun(3, 'success')] } };
        return { status: 200, data: { total_count: thirdTotal, workflow_runs: [] } };
      }
      return { status: 200, data: { total_count: 0, jobs: [] } };
    };
    return { request, urls };
  };

  const grown = requestFor(4);
  const bad = await collectSnapshot({
    repos: [{ repo: 'example/repo', role: 'primary' }], ...WINDOW, includeJobs: false, perPage: 1, request: grown.request,
  });
  assert.ok(grown.urls.some((url) => pageNumberOf(url) === 3 && url.includes('/actions/runs?')));
  assert.equal(bad.complete, false);
  assert.equal(bad.errors.find((e) => e.stage === 'runs').code, 'runs-truncated');

  const stable = requestFor(3);
  const good = await collectSnapshot({
    repos: [{ repo: 'example/repo', role: 'primary' }], ...WINDOW, includeJobs: false, perPage: 1, request: stable.request,
  });
  assert.equal(good.complete, true, JSON.stringify(good.errors));
  assert.equal(good.repos[0].metrics.runs.total, 3);
  assert.ok(stable.urls.some((url) => pageNumberOf(url) === 4), 'after page 3 (short: 1 run but total_count 3 reached) no further page is needed');

  // Normal full-page boundary: page 1 full (2/2), page 2 empty with same total → complete with both runs.
  const normalUrls = [];
  const normalRequest = async ({ method, url }) => {
    normalUrls.push(url);
    if (url.includes('/actions/runs?')) {
      if (pageNumberOf(url) === 1) return { status: 200, data: { total_count: 2, workflow_runs: [metricRun(1, 'success'), metricRun(2, 'success')] } };
      return { status: 200, data: { total_count: 2, workflow_runs: [] } };
    }
    return { status: 200, data: { total_count: 0, jobs: [] } };
  };
  const normal = await collectSnapshot({
    repos: [{ repo: 'example/repo', role: 'primary' }], ...WINDOW, includeJobs: false, perPage: 2, request: normalRequest,
  });
  assert.equal(normal.complete, true, JSON.stringify(normal.errors));
  assert.equal(normal.repos[0].metrics.runs.total, 2);
  assert.ok(normalUrls.some((url) => url.includes('/actions/runs?') && pageNumberOf(url) === 2));
});

test('RF3-4 jobs are fetched from the run attempt recorded on the run object (attempt mismatch is not silently treated as attempt 1)', async () => {
  const jobUrls = [];
  const request = async ({ method, url }) => {
    assert.equal(method, 'GET');
    if (url.includes('/actions/runs?')) {
      return { status: 200, data: { total_count: 1, workflow_runs: [{ ...metricRun(9, 'success'), run_attempt: 2 }] } };
    }
    if (url.includes('/jobs?')) {
      jobUrls.push(url);
      return { status: 200, data: { total_count: 0, jobs: [] } };
    }
    return { status: 404, data: null };
  };
  const snapshot = await collectSnapshot({
    repos: [{ repo: 'example/repo', role: 'primary' }], ...WINDOW, includeJobs: true, perPage: 100, request,
  });
  assert.equal(snapshot.complete, true, JSON.stringify(snapshot.errors));
  assert.equal(jobUrls.length, 1);
  assert.match(jobUrls[0], /\/actions\/runs\/9\/attempts\/2\/jobs\?/);
});
