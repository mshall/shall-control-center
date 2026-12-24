// Independent audit tests for CI-TRAIN-INDEPENDENT-AUDIT (worker-642).
//
// Scope: read-only validation of the v10 CI train (w638 admission/PR train and
// w640 metrics) as it stands at base 7431bb2b. This file intentionally does
// NOT import the authors' test helpers: it builds its own fake in-memory
// GitHub git-data API, its own virtual clock and its own fixture manifests.
// No network, no Keychain, no browser, no `gh`, no real GitHub token is used.
//
// The AUDIT-F<number> tests below started as CHARACTERIZATION tests for the
// findings recorded in docs/implementation/workstreams/v10-ci-train-independent-audit.md.
// They were updated by CI-TRAIN-AUDIT-FIXES to assert the fixed fail-closed
// behaviour (see the document's §8 addendum); the other tests keep pinning the
// original invariants and negative controls. No network, no token, no `gh`.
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
  applyRecordOpen, applyRecordMerged, initialTrainState, runPrTrainCli,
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

// ---------------------------------------------------------------------------
// AUDIT-W: workflow structure against the steer
// ---------------------------------------------------------------------------

test('AUDIT-W1 ci.yml: only PR-number runs cancel; main/workflow_dispatch get unique per-run_id groups; release concurrency untouched', () => {
  const match = /^concurrency:\n((?: {2}.*\n)+)/m.exec(ciText);
  assert.ok(match, 'top-level concurrency block exists');
  const block = match[1];
  assert.match(block, /group: ci-\$\{\{ github\.event_name == 'pull_request' && format\('pr-\{0\}', github\.event\.pull_request\.number\) \|\| format\('run-\{0\}', github\.run_id\) \}\}/);
  assert.match(block, /cancel-in-progress: \$\{\{ github\.event_name == 'pull_request' \}\}/);
  assert.doesNotMatch(block, /github\.ref\b/);
  assert.doesNotMatch(block, /event_name == 'push'/);
  // There is exactly one concurrency declaration and it is the PR-only cancelling one:
  // no job-level/shared group can re-introduce a cancelling main/dispatch group.
  assert.equal((ciText.match(/^concurrency:/gm) || []).length, 1);
  assert.equal((ciText.match(/cancel-in-progress:/g) || []).length, 1);
  const nonPr = 'format(\'run-{0}\', github.run_id)';
  assert.ok(block.includes(nonPr), 'main push and workflow_dispatch both fall through to the per-run_id group');

  // release.yml was not edited by the CI-train commit. Its own group is still
  // non-cancelling and it is unrelated to the ci group.
  assert.match(releaseText, /concurrency:\n {2}group: release-\$\{\{ github\.ref \}\}\n {2}cancel-in-progress: false/);
  assert.doesNotMatch(releaseText, /cancel-in-progress: \$\{\{/);

  // No paths filter or skip-ci escape hatch. Local-first dormant mode: the
  // only trigger is the manual workflow_dispatch (push/pull_request removed).
  assert.match(ciText, /^on:\n {2}workflow_dispatch:/m);
  assert.doesNotMatch(ciText, /\[skip ci\]|skip-ci/i);
  assert.doesNotMatch(ciText, /^\s+paths(?:-ignore)?:/m);
  assert.match(ciText, /FORCE_FULL: 'false'/);
});

test('AUDIT-W2 ci.yml: sequential chain, fail-closed gates, token only in the two write jobs, timings/caches preserved', () => {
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

  // docs-only: changes.code=false skips admission (and therefore test and release-lease),
  // while secret-scan has no `if:` and always runs.
  assert.match(admission, /if: needs\.changes\.outputs\.code == 'true'/);
  assert.doesNotMatch(secret, /^\s+if:/m);
  assert.match(testJob, /if: needs\.admission\.outputs\.admitted == 'true'/);
  assert.doesNotMatch(testJob, /always\(\)/);
  assert.match(release, /if: always\(\) && needs\.admission\.result == 'success' && needs\.admission\.outputs\.admitted == 'true'/);
  assert.match(admission, /^ {4}outputs:\n {6}admitted: \$\{\{ steps\.acquire\.outputs\.admitted \}\}/m);

  // Only admission and release-lease may write or receive a token.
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
  assert.doesNotMatch(changes, /GITHUB_TOKEN/);
  assert.doesNotMatch(secret, /GITHUB_TOKEN/);
  assert.doesNotMatch(ciText, /continue-on-error:\s*true/);

  // Timeouts (minutes) and the exact lease timeout budget.
  assert.match(changes, /timeout-minutes: 5/);
  assert.match(secret, /timeout-minutes: 5/);
  assert.match(admission, /timeout-minutes: 70/);
  assert.match(admission, /CI_ADMISSION_MAX_WAIT_MINUTES: '55'/);
  assert.match(testJob, /timeout-minutes: 25/);
  assert.match(release, /timeout-minutes: 5/);
  assert.equal(LEASE_POLICY.windowMinutes, 45);
  assert.equal(LEASE_POLICY.minRemainingMinutes, 30);
  assert.equal(LEASE_POLICY.heavyJobTimeoutMinutes, 25);
  assert.equal(LEASE_POLICY.releaseJobTimeoutMinutes, 5);
  assert.equal(LEASE_MIN_REMAINING_MS - LEASE_POLICY.heavyJobTimeoutMinutes * 60_000, 5 * 60_000);

  // Node 24 wherever setup-node is used; heavy suite behaviour/caches/budget kept.
  assert.equal((ciText.match(/node-version: 24/g) || []).length, 4);
  assert.match(testJob, /cache: npm/);
  assert.match(testJob, /cache-dependency-path: package-lock\.json/);
  assert.match(testJob, /path: ~\/\.cache\/ms-playwright/);
  assert.match(testJob, /fetch-depth: 0/);
  assert.match(testJob, /submodules: true/);
  assert.match(testJob, /CI_TEST_BUDGET_SECONDS: 900/);
  assert.match(testJob, /run-budgeted-tests\.mjs -- node --test --test-concurrency=2 --test-timeout=120000 apps\/local-runtime\/test\/\*\.test\.js packages\/\*\/test\/\*\.test\.js/);
  assert.match(testJob, /npm ci --ignore-scripts --no-audit --no-fund/);
  assert.match(secret, /run: node scripts\/secret-scan\.mjs/);

  // Admission gets the lease identity + ref output; release consumes the same.
  for (const key of ['GITHUB_REPOSITORY', 'GITHUB_RUN_ID', 'GITHUB_RUN_ATTEMPT', 'GITHUB_SHA', 'GITHUB_REF', 'GITHUB_WORKFLOW']) {
    assert.match(admission, new RegExp(key + ':'));
  }
  assert.match(release, /LEASE_REF: \$\{\{ needs\.admission\.outputs\.lease_ref \}\}/);
  assert.match(release, /LEASE_HOLDER: \$\{\{ needs\.admission\.outputs\.holder \}\}/);
  assert.match(release, /run: node scripts\/ci\/admission-lease\.mjs release/);
});

// ---------------------------------------------------------------------------
// AUDIT-L: admission lease
// ---------------------------------------------------------------------------

test('AUDIT-L1 lease math: exactly 30m remaining is allowed; 1ms less waits for the next bucket', async () => {
  // At bucket start + 15m there are exactly 30m (25m heavy + 5m buffer) left.
  const exactBoundary = BUCKET_START + LEASE_WINDOW_MS - LEASE_MIN_REMAINING_MS;
  const fakeA = createFakeGitHub();
  const owner = makeLease(fakeA, createSteppingClock(exactBoundary), { runId: 'boundary-ok', sha: 'a1'.repeat(20) });
  const admitted = await owner.acquire();
  assert.equal(admitted.bucket, BASE_BUCKET, 'exactly 30m remaining is admitted in the current bucket');
  assert.equal(admitted.leaseRef, leaseRefForBucket(BASE_BUCKET));
  assert.equal(fakeA.refs.has(admitted.leaseRef), true);

  // One millisecond later (29m59.999s remaining) the current bucket is refused.
  const fakeB = createFakeGitHub();
  const shiftedClock = createSteppingClock(exactBoundary + 1);
  const shifted = makeLease(fakeB, shiftedClock, { runId: 'boundary-late', sha: 'a2'.repeat(20) });
  const next = await shifted.acquire();
  assert.equal(next.bucket, BASE_BUCKET + 1);
  assert.equal(next.leaseRef, leaseRefForBucket(BASE_BUCKET + 1));
  assert.ok(!fakeB.requests.some((r) => r.method === 'POST' && r.path.endsWith('/git/refs') && r.body?.ref === leaseRefForBucket(BASE_BUCKET)),
    'the refused bucket is never written');
  assert.equal(shiftedClock.now(), BUCKET_START + LEASE_WINDOW_MS, 'the waiter sleeps to the bucket boundary');
  assert.deepEqual(
    leaseBucket(BUCKET_START + LEASE_WINDOW_MS - 1),
    { bucket: BASE_BUCKET, startMs: BUCKET_START, endMs: BUCKET_START + LEASE_WINDOW_MS },
  );
  assert.deepEqual(
    leaseBucket(BUCKET_START + LEASE_WINDOW_MS),
    { bucket: BASE_BUCKET + 1, startMs: BUCKET_START + LEASE_WINDOW_MS, endMs: BUCKET_START + 2 * LEASE_WINDOW_MS },
  );
});

test('AUDIT-L2 atomic race: N concurrent submissions get exactly one ref; waiters wait, recover after release, never PATCH/force', async () => {
  const fake = createFakeGitHub();
  const clock = createVirtualClock(IN_BUCKET);
  const racers = [1, 2, 3, 4].map((i) => makeLease(fake, clock, { runId: `race-${i}`, sha: String(i).repeat(40) }));
  const results = [];
  const settled = [];
  const pending = racers.map((racer, i) => racer.acquire().then((value) => {
    results[i] = value;
    settled.push(i);
    return value;
  }));

  await driveClock(clock, () => settled.length === 1);
  assert.equal(settled.length, 1, 'exactly one concurrent submission wins the bucket');
  assert.equal(fake.refs.size, 1);
  assert.equal(fake.refCreates.length, 1);
  assert.ok(fake.refConflicts.length >= 1, 'at least one loser observed the atomic 422');

  // Still held one minute later: no second holder may start.
  clock.advance(60_000);
  await flushMicrotasks(8);
  assert.equal(settled.length, 1);

  for (let index = 1; index < racers.length; index += 1) {
    const previous = settled[index - 1];
    const released = await racers[previous].release(results[previous].leaseRef);
    assert.equal(released.released, true);
    await driveClock(clock, () => settled.length >= index + 1);
    const winner = settled[index];
    assert.equal(results[winner].admitted, true);
    assert.equal(results[winner].leaseRef, results[previous].leaseRef, 'a waiter right after release uses the same bucket ref');
    assert.notEqual(results[winner].holder, results[previous].holder);
  }

  const last = settled[settled.length - 1];
  await racers[last].release(results[last].leaseRef);
  await Promise.all(pending);
  assert.equal(fake.refs.size, 0);
  assert.equal(fake.refCreates.length, 4, 'one atomic create per admitted holder');
  assert.equal(fake.requests.filter((r) => r.method === 'PATCH').length, 0);
  assert.equal(fake.requests.filter((r) => r.method === 'DELETE').length, 4);
});

test('AUDIT-L3 same-holder re-acquire is idempotent and returns the original ref/commit without a second ref', async () => {
  const fake = createFakeGitHub();
  const clock = createSteppingClock(IN_BUCKET);
  const lease = makeLease(fake, clock, { runId: 'same-holder', sha: 'c'.repeat(40) });
  const first = await lease.acquire();
  const [a, b] = await Promise.all([lease.acquire(), lease.acquire()]);
  assert.equal(a.admitted, true);
  assert.equal(b.admitted, true);
  assert.equal(a.reused, true);
  assert.equal(b.reused, true);
  assert.equal(a.leaseRef, first.leaseRef);
  assert.equal(a.commitSha, first.commitSha);
  assert.equal(b.commitSha, first.commitSha);
  assert.equal(a.acquiredAt, first.acquiredAt);
  assert.equal(fake.refs.size, 1);
  assert.equal(fake.refCreates.length, 1, 'no second ref was created for the same holder');
});

test('AUDIT-L4 a holder that never releases (cancelled run) keeps its ref until bucket roll; waiter rolls over without breaking it', async () => {
  const fake = createFakeGitHub();
  const clock = createSteppingClock(IN_BUCKET);
  const holder = makeLease(fake, clock, { runId: 'cancelled-holder', sha: 'd'.repeat(40) });
  const held = await holder.acquire();
  assert.equal(held.bucket, BASE_BUCKET);

  // No release is ever called for the holder: emulate a cancelled workflow/run
  // whose release-lease never ran. The waiter must wait out the bucket.
  const waiter = makeLease(fake, clock, {
    runId: 'rolling-waiter', sha: 'e'.repeat(40), pollIntervalMs: 60_000, maxWaitMs: 2 * LEASE_WINDOW_MS,
  });
  const next = await waiter.acquire();
  assert.equal(next.bucket, held.bucket + 1);
  assert.equal(next.leaseRef, leaseRefForBucket(held.bucket + 1));
  assert.equal(next.reused, false);

  assert.equal(fake.refs.has(held.leaseRef), true, 'the cancelled holder ref is still present (never stale-broken)');
  assert.equal(fake.refs.get(held.leaseRef), held.commitSha);
  assert.equal(metadataFor(fake, held.leaseRef).holder, held.holder);
  assert.equal(fake.refs.has(next.leaseRef), true);
  assert.ok(!fake.requests.some((r) => r.method === 'DELETE' || r.method === 'PATCH'),
    'rolling buckets never delete or move a foreign/expired ref');
});

test('AUDIT-L5 known residual: duplicate concurrent release can delete a successor ref after the re-read (no compare-and-delete)', async () => {
  const fake = createFakeGitHub();
  const clock = staticClock(IN_BUCKET);

  // Both release() calls will pause at their DELETE request only after each
  // has completed its metadata read AND its "still our commit" re-read.
  const gatedDeletes = [];
  const gatedRequest = async (req) => {
    if (req.method === 'DELETE') {
      return await new Promise((resolve) => { gatedDeletes.push({ req, resolve }); });
    }
    return fake.request(req);
  };

  const owner = makeLease(fake, clock, { runId: 'dup-release-owner', sha: 'f'.repeat(40), request: gatedRequest });
  const lease = await owner.acquire();
  const originalSha = lease.commitSha;

  const releaseA = owner.release(lease.leaseRef);
  const releaseB = owner.release(lease.leaseRef);
  assert.ok(await waitUntil(() => gatedDeletes.length === 2), 'both releases reached DELETE after their re-read');

  const [deleteA, deleteB] = gatedDeletes;
  gatedDeletes.length = 0;
  const responseA = await fake.request(deleteA.req);
  deleteA.resolve(responseA);
  const resultA = await releaseA;
  assert.equal(resultA.released, true);
  assert.equal(fake.refs.has(lease.leaseRef), false);

  // While the duplicate release is still parked at its DELETE, a new holder
  // legitimately acquires the now-free same-bucket ref.
  const successor = makeLease(fake, clock, { runId: 'successor-holder', sha: '9'.repeat(40) });
  const successorAdmitted = await successor.acquire();
  assert.equal(successorAdmitted.admitted, true);
  assert.equal(successorAdmitted.leaseRef, lease.leaseRef);
  const successorSha = fake.refs.get(lease.leaseRef);
  assert.notEqual(successorSha, originalSha);

  // The parked duplicate now executes its DELETE by ref path: GitHub REST has
  // no compare-and-delete, so it removes the successor's ref.
  const responseB = await fake.request(deleteB.req);
  deleteB.resolve(responseB);
  const resultB = await releaseB;
  assert.equal(resultB.released, true);
  assert.equal(resultB.alreadyReleased, false);
  assert.equal(fake.refs.has(lease.leaseRef), false, 'the successor lost its lease to the duplicate release (documented residual)');
  assert.deepEqual(fake.deletes.map((entry) => entry.sha), [originalSha, successorSha]);
});

test('AUDIT-L6 retries/network: transient GET failures retry then acquire; exhaustion fails closed with admitted=false and no ref', async () => {
  const temp = tempDir('shall-audit-lease-cli-');
  try {
    const fake = createFakeGitHub();
    let refLookups = 0;
    const flaky = async (req) => {
      if (req.method === 'GET' && req.path.includes('/git/ref/')) {
        refLookups += 1;
        if (refLookups <= 3) throw new Error('ECONNRESET (synthetic)');
      }
      return fake.request(req);
    };
    const lease = makeLease(fake, staticClock(IN_BUCKET), { runId: 'retry-ok', sha: '7'.repeat(40), request: flaky });
    const result = await lease.acquire();
    assert.equal(result.admitted, true);
    assert.equal(refLookups, 4, 'one initial attempt + three retries, then success');
    const metadataText = JSON.stringify(metadataFor(fake, result.leaseRef));
    assert.ok(!metadataText.includes(AUDIT_TOKEN), 'lease metadata never includes the token');
    assert.ok(!JSON.stringify(result).includes(AUDIT_TOKEN), 'acquire result never includes the token');
    assert.ok(!JSON.stringify([...fake.blobs.values()]).includes(AUDIT_TOKEN), 'no stored git object includes the token');

    let attempts = 0;
    const alwaysFail = async () => { attempts += 1; throw new Error('network down (synthetic)'); };
    const exhausted = makeLease(fake, staticClock(IN_BUCKET), { runId: 'retry-fail', sha: '8'.repeat(40), request: alwaysFail });
    await assert.rejects(exhausted.acquire(), (error) => error instanceof AdmissionError && error.code === 'github-unavailable');
    assert.equal(attempts, LEASE_POLICY.maxTransientRetries + 1, 'the retry budget is bounded');

    const outPath = path.join(temp, 'github-output');
    const lines = [];
    const code = await runAdmissionCli(['acquire'], {
      env: {
        GITHUB_TOKEN: 'synthetic-token-not-real',
        GITHUB_REPOSITORY: 'example/repo',
        GITHUB_RUN_ID: '4242',
        GITHUB_SHA: '8'.repeat(40),
        GITHUB_OUTPUT: outPath,
      },
      request: alwaysFail,
      now: () => IN_BUCKET,
      sleep: async () => {},
      stdout: (line) => lines.push(line),
    });
    assert.equal(code, 1, 'admission failure is a non-zero step result');
    assert.match(readFileSync(outPath, 'utf8'), /^admitted=false$/m);
    const failure = JSON.parse(lines.join(''));
    assert.equal(failure.ok, false);
    assert.equal(failure.error.code, 'github-unavailable');
    assert.ok(!lines.join('').includes('synthetic-token-not-real'));
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test('AUDIT-L7 missing token / read-only token fail closed without a test bypass', async () => {
  const fake = createFakeGitHub();
  const noToken = makeLease(fake, staticClock(IN_BUCKET), { token: '', runId: 'no-token', sha: '6'.repeat(40) });
  await assert.rejects(noToken.acquire(), (error) => error instanceof AdmissionError && error.code === 'missing-token');
  assert.equal(fake.requests.length, 0, 'no GitHub request is made without a token, even with an injected request');

  const readOnlyFake = createFakeGitHub();
  const readOnlyRequest = async (req) => {
    if (req.method === 'GET') return readOnlyFake.request(req);
    return { status: 403, data: { message: 'Resource not accessible by integration' } };
  };
  const readOnly = makeLease(readOnlyFake, staticClock(IN_BUCKET), {
    runId: 'read-only', sha: '5'.repeat(40), request: readOnlyRequest,
  });
  await assert.rejects(readOnly.acquire(), (error) => error instanceof AdmissionError && error.code === 'lease-write-denied');
  assert.equal(readOnlyFake.refs.size, 0);
  assert.ok(!readOnlyFake.requests.some((r) => r.method === 'DELETE' || r.method === 'PATCH'));
});

// ---------------------------------------------------------------------------
// AUDIT-C: capacity gate + read-only collector
// ---------------------------------------------------------------------------

const zeroCapRepos = [{ repo: 'example/shared', queued: 0, in_progress: 0 }];

function capSnapshot(overrides = {}) {
  return { checkedAt: new Date(NOW).toISOString(), repos: zeroCapRepos, ...overrides };
}

test('AUDIT-C1 capacity boundary math: stale/clock-skew/tight boundaries and priority rules all fail closed', () => {
  assert.equal(evaluateCapacity(capSnapshot(), { now: NOW }).decision, 'allow');

  // Clock skew: 5m into the future is tolerated, 1ms more defers; 15m old is OK, 1ms more is stale.
  const future = (ms) => ({ checkedAt: new Date(NOW + ms).toISOString(), repos: zeroCapRepos });
  const past = (ms) => ({ checkedAt: new Date(NOW - ms).toISOString(), repos: zeroCapRepos });
  assert.equal(evaluateCapacity(future(CAPACITY_DEFAULTS.maxFutureSkewMs), { now: NOW }).decision, 'allow');
  assert.equal(evaluateCapacity(future(CAPACITY_DEFAULTS.maxFutureSkewMs + 1), { now: NOW }).reason, 'snapshot-clock-skew');
  assert.equal(evaluateCapacity(past(CAPACITY_DEFAULTS.maxSnapshotAgeMs), { now: NOW }).decision, 'allow');
  assert.equal(evaluateCapacity(past(CAPACITY_DEFAULTS.maxSnapshotAgeMs + 1), { now: NOW }).reason, 'snapshot-stale');

  // Tight thresholds: reaching the threshold defers; one below allows.
  const tightRunning = evaluateCapacity(capSnapshot({ repos: [{ repo: 'example/shared', queued: 0, in_progress: CAPACITY_DEFAULTS.maxInProgress }] }), { now: NOW });
  assert.equal(tightRunning.reason, 'capacity-tight-running');
  const tightTotal = evaluateCapacity(capSnapshot({ repos: [{ repo: 'example/shared', queued: CAPACITY_DEFAULTS.maxJobs, in_progress: CAPACITY_DEFAULTS.maxInProgress }] }), { now: NOW });
  assert.equal(tightTotal.reason, 'capacity-tight-running'); // in_progress>=4 is checked before total
  const tightQueued = evaluateCapacity(capSnapshot({ repos: [{ repo: 'example/shared', queued: CAPACITY_DEFAULTS.maxJobs, in_progress: 0 }] }), { now: NOW });
  assert.equal(tightQueued.reason, 'capacity-tight-total');
  assert.equal(evaluateCapacity(capSnapshot({ repos: [{ repo: 'example/shared', queued: 3, in_progress: 3 }] }), { now: NOW }).decision, 'allow');

  // Priority repo busy is deferred even when shared totals are tiny.
  const priorityBusy = evaluateCapacity(capSnapshot({ repos: [
    { repo: 'example/shared', queued: 0, in_progress: 0 },
    { repo: 'example/priority', priority: true, queued: 1, in_progress: 0 },
  ] }), { now: NOW });
  assert.equal(priorityBusy.reason, 'priority-repo-busy');
  const priorityUnknown = evaluateCapacity(capSnapshot({ repos: [
    { repo: 'example/shared', queued: 0, in_progress: 0 },
    { repo: 'example/priority', priority: true, known: false, queued: null, in_progress: null },
  ] }), { now: NOW });
  assert.equal(priorityUnknown.reason, 'priority-repo-unknown');
  const sharedUnknown = evaluateCapacity(capSnapshot({ repos: [
    { repo: 'example/shared', known: false, queued: null, in_progress: null },
    { repo: 'example/priority', priority: true, queued: 0, in_progress: 0 },
  ] }), { now: NOW });
  assert.equal(sharedUnknown.reason, 'repo-status-unknown');

  for (const bad of [undefined, null, [], { checkedAt: 'not-a-date', repos: zeroCapRepos },
    { checkedAt: new Date(NOW).toISOString(), repos: [{ repo: 'example/shared', queued: -1, in_progress: 0 }] },
    { checkedAt: new Date(NOW).toISOString(), repos: [{ repo: 'example/shared', queued: 0.5, in_progress: 0 }] },
    { checkedAt: new Date(NOW).toISOString(), repos: 'nope' }]) {
    assert.equal(evaluateCapacity(bad, { now: NOW }).decision, 'defer');
  }
});

test('AUDIT-C2 capacity gate is local/pure (no network primitives) and reads only a snapshot JSON', () => {
  const source = read('scripts/ci/capacity-gate.mjs');
  assert.doesNotMatch(source, /\bfetch\s*\(|https?\.request|node:https|node:http\b|XMLHttpRequest|from ['"]undici['"]/);
  assert.match(source, /readFileSync/);
  assert.match(source, /CAPACITY_EXIT[^\n]*allow: 0, defer: 2, error: 1/);
  assert.equal(CAPACITY_EXIT.allow, 0);
  assert.equal(CAPACITY_EXIT.defer, 2);
  // The gate is evaluable without any network/token env and accepts a plain object.
  const decision = evaluateCapacity({ checkedAt: new Date(NOW).toISOString(), repos: zeroCapRepos }, { now: NOW });
  assert.equal(decision.decision, 'allow');
  assert.equal(decision.reason, 'ok');
  assert.equal(decision.checkedAt, new Date(NOW).toISOString());
  assert.equal(decision.totals.active, 0);
});

test('AUDIT-C3 read-only collector: GET only, token never printed/stored, 403 repo is unknown, gate then defers', async () => {
  const temp = tempDir('shall-audit-capacity-');
  try {
    const outPath = path.join(temp, 'capacity-snapshot.json');
    const methods = [];
    const request = async ({ method, url }) => {
      methods.push(method);
      if (url.includes('/repos/example/a/')) return { status: 200, data: { total_count: 1 } };
      if (url.includes('/repos/example/b/')) {
        return { status: 403, data: { message: `forbidden; raw body for ${AUDIT_TOKEN} must never be stored` } };
      }
      return { status: 404, data: null };
    };
    const stdout = [];
    const stderr = [];
    const code = await runReadCapacityCli(['--out', outPath], {
      env: {
        GITHUB_TOKEN: AUDIT_TOKEN,
        SHALL_CAPACITY_REPOS: 'example/a,example/b',
        SHALL_CAPACITY_PRIORITY_REPOS: 'example/b',
      },
      request,
      now: NOW,
      cwd: temp,
      stdout: (line) => stdout.push(line),
      stderr: (line) => stderr.push(line),
    });
    assert.equal(code, 0, 'a produced (possibly unknown) snapshot is still a successful collection');
    assert.ok(methods.length > 0);
    assert.ok(methods.every((method) => method === 'GET'), 'only GET is ever issued');
    const snapshot = JSON.parse(stdout.join(''));
    const written = readFileSync(outPath, 'utf8');
    for (const text of [stdout.join(''), stderr.join(''), written]) {
      assert.ok(!text.includes(AUDIT_TOKEN), 'token never appears in stdout/stderr/snapshot file');
      assert.ok(!text.includes('raw body for'), 'response body text is never stored');
    }
    assert.equal(snapshot.schema, 'shall.capacity-snapshot.v1');
    const entryA = snapshot.repos.find((entry) => entry.repo === 'example/a');
    const entryB = snapshot.repos.find((entry) => entry.repo === 'example/b');
    assert.equal(entryA.known, true);
    assert.equal(entryA.priority, false);
    assert.equal(entryB.known, false);
    assert.equal(entryB.priority, true);
    assert.equal(entryB.error, 'http-403');
    assert.equal(snapshot.complete, false);
    const decision = evaluateCapacity(snapshot, { now: NOW });
    assert.equal(decision.decision, 'defer');
    assert.equal(decision.reason, 'priority-repo-unknown');
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test('AUDIT-C4 local capacity config/snapshot paths live in the git dir and are not tracked; no private repo names are hardcoded', () => {
  const temp = tempDir('shall-audit-capacity-path-');
  try {
    const defaultConfig = defaultCapacityConfigPath(temp);
    assert.ok(defaultConfig.includes(`${path.sep}.git${path.sep}`), 'default config path is inside the git dir (untracked by construction)');
    assert.match(path.basename(defaultConfig), /^shall-capacity-config\.json$/);
    const tracked = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' }).split('\n');
    for (const name of ['shall-capacity-config.json', 'shall-capacity-snapshot.json', 'shall-metrics-config.json', 'shall-pr-train-state.json']) {
      assert.ok(!tracked.some((file) => file.endsWith(name)), `${name} is not a tracked file`);
    }
    const gateSource = read('scripts/ci/capacity-gate.mjs');
    const collectorSource = read('scripts/ci/read-capacity-metadata.mjs');
    for (const source of [gateSource, collectorSource]) {
      assert.doesNotMatch(source, /github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+/);
      assert.doesNotMatch(source, /\b(mshall|kiorly)\b/i);
      // The only 'owner/repo' style values are documentation placeholders in
      // comments; executable code has no literal repository name.
      const codeLines = source.split('\n').filter((line) => !line.trim().startsWith('//')).join('\n');
      assert.doesNotMatch(codeLines, /['"]owner\/[A-Za-z0-9_.-]+['"]/);
    }
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// AUDIT-T: PR-train coordinator
// ---------------------------------------------------------------------------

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

test('AUDIT-T1 manifest/check policy: 5..10 single-area entries, high-risk isolation, evidence-only, source+report/r01, all passed at one head', () => {
  const manifest = auditManifest();
  const valid = validateManifest(manifest);
  assert.equal(valid.ok, true, JSON.stringify(valid.errors));

  assert.ok(validateManifest({ ...manifest, entries: manifest.entries.slice(0, 4) }).errors.some((e) => e.code === 'batch-too-small'));
  assert.ok(validateManifest({ ...manifest, entries: [...manifest.entries, ...Array.from({ length: 6 }, (_, i) => auditEntry(`EXTRA-${i}`, { kind: 'docs', files: [`docs/x-${i}.md`] }))] }).errors.some((e) => e.code === 'batch-too-large'));

  const mixedArea = manifest.entries.map((entry, i) => (i === 1 ? { ...entry, area: 'other-area' } : entry));
  assert.ok(validateManifest({ ...manifest, entries: mixedArea }).errors.some((e) => e.code === 'unrelated-areas'));

  const highMixed = manifest.entries.map((entry, i) => (i === 0 ? { ...entry, risk: 'high' } : entry));
  assert.ok(validateManifest({ ...manifest, entries: highMixed }).errors.some((e) => e.code === 'high-risk-mixed'));
  assert.equal(validateManifest({ ...manifest, entries: manifest.entries.map((entry) => ({ ...entry, risk: 'high' })) }).ok, true);

  const evidence = manifest.entries.map((entry, i) => ({ ...entry, kind: ['report', 'r01', 'docs'][i % 3], files: [`docs/evidence-${i}.md`] }));
  assert.ok(validateManifest({ ...manifest, entries: evidence }).errors.some((e) => e.code === 'evidence-only-train'));

  const noReport = manifest.entries.filter((entry) => entry.kind !== 'report');
  assert.ok(validateManifest({ ...manifest, entries: noReport }).errors.some((e) => e.code === 'source-missing-report-refresh'));

  const checks = auditChecks(manifest);
  assert.equal(validateChecks(manifest, checks, { now: NOW }).ok, true);
  assert.ok(!validateChecks(manifest, { ...checks, headSha: 'c'.repeat(40) }, { now: NOW }).ok, 'a different checked head is rejected');
  const wrongRecord = clone(checks);
  wrongRecord.entries['SRC-1'].sha = 'c'.repeat(40);
  assert.ok(validateChecks(manifest, wrongRecord, { now: NOW }).errors.some((e) => e.code === 'checks-sha-mismatch' && e.entryId === 'SRC-1'));
  const failed = clone(checks);
  failed.entries['SRC-1'].status = 'failed';
  assert.ok(validateChecks(manifest, failed, { now: NOW }).errors.some((e) => e.code === 'checks-not-passed' && e.entryId === 'SRC-1'));
  const missing = clone(checks);
  delete missing.entries['TEST-1'];
  assert.ok(validateChecks(manifest, missing, { now: NOW }).errors.some((e) => e.code === 'checks-missing-entry' && e.entryId === 'TEST-1'));
  assert.ok(validateChecks(manifest, { ...checks, checkedAt: new Date(NOW - 7 * 3_600_000).toISOString() }, { now: NOW }).errors.some((e) => e.code === 'checks-stale'));

  // evaluateTrain fails closed with no capacity snapshot even when manifest+checks+state are valid.
  const plan = evaluateTrain({ manifest, checks, capacity: undefined, state: initialTrainState(), now: NOW });
  assert.equal(plan.decision, 'defer');
  assert.ok(plan.reasons.includes('capacity:snapshot-missing'));
  const allowed = evaluateTrain({ manifest, checks, capacity: allowSnapshot(), state: initialTrainState(), now: NOW });
  assert.equal(allowed.decision, 'allow');
  assert.equal(allowed.mode, 'new');
});

test('AUDIT-T2 state/hour: one open train, rolling hour for new trains, updates allowed, failed validation never consumes the hour', () => {
  const manifest = auditManifest();
  const checks = auditChecks(manifest);
  const opened = openedTrainState(manifest);
  assert.equal(opened.lastOpenedAt, new Date(NOW).toISOString());

  const samePlan = evaluateTrain({ manifest, checks, capacity: allowSnapshot(NOW + 7_200_000), state: opened, now: NOW + 7_200_000 });
  assert.equal(samePlan.decision, 'allow', 'the open train may be planned/updated inside or beyond the hour');
  assert.equal(samePlan.mode, 'update');

  const other = auditManifest({ id: 'audit-train-2' });
  const blocked = evaluateTrain({ manifest: other, checks: auditChecks(other), capacity: allowSnapshot(NOW + 60_000), state: opened, now: NOW + 60_000 });
  assert.equal(blocked.decision, 'defer');
  assert.ok(blocked.reasons.includes('train-already-open'));

  const merged = applyRecordMerged(opened, { trainId: manifest.id, now: new Date(NOW + 60_000).toISOString(), mainRun: greenMainRun(), mergeSha: MERGE });
  assert.equal(merged.ok, true, JSON.stringify(merged.errors));
  assert.equal(merged.state.openTrain, null);
  assert.equal(merged.state.lastOpenedAt, opened.lastOpenedAt);
  const early = evaluateTrain({ manifest: other, checks: auditChecks(other), capacity: allowSnapshot(NOW + 3_599_999), state: merged.state, now: NOW + 3_599_999 });
  assert.ok(early.reasons.includes('hourly-limit'));
  const onTime = evaluateTrain({ manifest: other, checks: auditChecks(other), capacity: allowSnapshot(NOW + 3_600_000), state: merged.state, now: NOW + 3_600_000 });
  assert.equal(onTime.decision, 'allow');
  assert.equal(onTime.mode, 'new');

  // Failed validation makes no state transition (caller keeps the previous state).
  const bad = applyRecordOpen(opened, { manifest: { ...other, entries: other.entries.slice(0, 2) }, now: new Date(NOW + 3_700_000).toISOString() });
  assert.equal(bad.ok, false);
  assert.equal(opened.openTrain.id, manifest.id, 'failed record-open does not clear or replace the open train');
  assert.equal(opened.lastOpenedAt, new Date(NOW).toISOString());

  // helpers must reject unsafe/mismatched inputs rather than silently passing
  assert.equal(evaluatePrChecks([]).green, false);
  assert.equal(evaluateMainRun(greenMainRun({ head_sha: 'c'.repeat(40) }), { mergeSha: MERGE }).green, false);
  assert.equal(evaluateMainRun(greenMainRun(), { mergeSha: MERGE }).green, true);
});

test('AUDIT-T3 gap: per-record sha and checkedAt are optional, so every entry can pass on one top-level head/checkedAt assertion', () => {
  // Documented in the workstream doc (§6.2) as optional; recorded here as a
  // provenance limitation, not an implementation edit.
  const manifest = auditManifest();
  const bareEntries = Object.fromEntries(manifest.entries.map((entry) => [entry.id, { status: 'passed' }]));
  const result = validateChecks(manifest, {
    headSha: HEAD, checkedAt: new Date(NOW).toISOString(), entries: bareEntries,
  }, { now: NOW });
  assert.equal(result.ok, true);
  assert.equal(validateChecks(manifest, {
    headSha: HEAD, checkedAt: new Date(NOW).toISOString(),
    entries: Object.fromEntries(manifest.entries.map((entry) => [entry.id, { status: 'passed', sha: HEAD }])),
  }, { now: NOW }).ok, true);
});

test('AUDIT-F1 (fixed) record-merged requires the exact merge sha and refuses a green main run for another commit', async () => {
  const manifest = auditManifest(); // no manifest.mergeSha
  const opened = openedTrainState(manifest);
  const unrelatedSha = 'c'.repeat(40);
  const unrelatedRun = greenMainRun({ head_sha: unrelatedSha });
  const correctRun = greenMainRun({ head_sha: MERGE });

  // The main-run verdict is bound to the supplied merge sha. Omitting the sha
  // is itself a failure, never "any green main push run".
  assert.equal(evaluateMainRun(correctRun, { mergeSha: MERGE }).green, true);
  assert.equal(evaluateMainRun(unrelatedRun, { mergeSha: MERGE }).green, false);
  assert.ok(evaluateMainRun(unrelatedRun, { mergeSha: MERGE }).reasons.includes('main-run-sha-mismatch'));
  const noShaVerdict = evaluateMainRun(unrelatedRun);
  assert.equal(noShaVerdict.green, false, 'F1: no merge sha => fail closed');
  assert.ok(noShaVerdict.reasons.includes('merge-sha-required'));
  assert.equal(evaluateMainRun(correctRun).green, false, 'even the right commit run is not accepted without a sha');
  assert.ok(evaluateMainRun(correctRun, { mergeSha: '   ' }).reasons.includes('merge-sha-required'));

  // Pure state transition: a mismatched or missing sha leaves openTrain intact.
  const wrong = applyRecordMerged(opened, {
    trainId: manifest.id, now: new Date(NOW + 60_000).toISOString(), mainRun: unrelatedRun, mergeSha: MERGE,
  });
  assert.equal(wrong.ok, false);
  assert.ok(wrong.errors.some((error) => error.code === 'main-run-sha-mismatch'));
  assert.equal(wrong.state, undefined, 'a refused merge produces no cleared state');
  assert.equal(opened.openTrain.id, manifest.id, 'a refused merge does not clear the open train');

  const missing = applyRecordMerged(opened, {
    trainId: manifest.id, now: new Date(NOW + 60_000).toISOString(), mainRun: correctRun,
  });
  assert.equal(missing.ok, false, 'F1: missing mergeSha is refused even with the right green run');
  assert.ok(missing.errors.some((error) => error.code === 'merge-sha-required'));
  assert.equal(opened.openTrain.id, manifest.id, 'missing mergeSha must not clear openTrain');

  const merged = applyRecordMerged(opened, {
    trainId: manifest.id, now: new Date(NOW + 60_000).toISOString(), mainRun: correctRun, mergeSha: MERGE,
  });
  assert.equal(merged.ok, true, JSON.stringify(merged.errors));
  assert.equal(merged.state.openTrain, null);
  assert.equal(merged.state.history.find((item) => item.id === manifest.id).mergeSha, MERGE, 'the recorded merge sha is the verified run sha');

  // CLI recovery path (doc §6.7): the explicit --merge-sha is mandatory, and
  // only the green main run at exactly that commit clears the train.
  const dir = tempDir('shall-audit-f1-');
  try {
    const files = writeTrainFixture(dir, { manifest, state: opened });
    const unrelatedPath = path.join(dir, 'main-run-unrelated.json');
    writeFileSync(unrelatedPath, JSON.stringify(unrelatedRun));
    const correctPath = path.join(dir, 'main-run-correct.json');
    writeFileSync(correctPath, JSON.stringify(correctRun));
    const before = readFileSync(files.state, 'utf8');
    const baseArgs = ['record-merged', '--manifest', files.manifest, '--state', files.state, '--now', new Date(NOW + 60_000).toISOString()];

    const cliMissingSha = await runTrainCli([...baseArgs, '--main-run', correctPath], { cwd: dir });
    assert.equal(cliMissingSha.code, 2, 'F1: CLI without --merge-sha defers even for a green main run');
    assert.ok(cliMissingSha.json.reasons.includes('merge-sha-required'));
    assert.equal(readFileSync(files.state, 'utf8'), before, 'missing merge sha leaves state byte-identical');

    const cliWrongRun = await runTrainCli([...baseArgs, '--main-run', unrelatedPath, '--merge-sha', MERGE], { cwd: dir });
    assert.equal(cliWrongRun.code, 2, 'F1: CLI refuses a green run for a different commit');
    assert.ok(cliWrongRun.json.reasons.includes('main-run-sha-mismatch'));
    assert.equal(readFileSync(files.state, 'utf8'), before);

    const cliWrongSha = await runTrainCli([...baseArgs, '--main-run', correctPath, '--merge-sha', unrelatedSha], { cwd: dir });
    assert.equal(cliWrongSha.code, 2, 'F1: CLI refuses a mismatching --merge-sha');
    assert.ok(cliWrongSha.json.reasons.includes('main-run-sha-mismatch'));
    assert.equal(readFileSync(files.state, 'utf8'), before);

    const cliCorrect = await runTrainCli([...baseArgs, '--main-run', correctPath, '--merge-sha', MERGE], { cwd: dir });
    assert.equal(cliCorrect.code, 0, JSON.stringify(cliCorrect.json));
    const stateAfter = JSON.parse(readFileSync(files.state, 'utf8'));
    assert.equal(stateAfter.openTrain, null, 'the train closes only for the exact merge sha + its green main run');
    assert.equal(stateAfter.history[0].mergeSha, MERGE);

    // manifest.mergeSha is the documented explicit alternative.
    writeFileSync(files.state, JSON.stringify(opened));
    const manifestWithSha = path.join(dir, 'manifest-with-sha.json');
    writeFileSync(manifestWithSha, JSON.stringify({ ...manifest, mergeSha: MERGE }));
    const cliManifestSha = await runTrainCli([
      'record-merged', '--manifest', manifestWithSha, '--state', files.state,
      '--now', new Date(NOW + 60_000).toISOString(), '--main-run', correctPath,
    ], { cwd: dir });
    assert.equal(cliManifestSha.code, 0, 'manifest.mergeSha is an accepted explicit merge sha');
    assert.equal(JSON.parse(readFileSync(files.state, 'utf8')).openTrain, null);

    // The merge command binds the post-merge main run to the merge commit it
    // resolved: a green main `ci` run for another commit never records it.
    writeFileSync(files.state, JSON.stringify(opened));
    const wrongRunGh = async (args) => {
      const joined = args.join(' ');
      if (joined.startsWith('pr view 42 --json statusCheckRollup')) {
        return { ok: true, status: 0, stdout: JSON.stringify({ state: 'OPEN', mergeable: 'MERGEABLE', headRefOid: HEAD, statusCheckRollup: [{ __typename: 'CheckRun', name: 'ci', status: 'COMPLETED', conclusion: 'SUCCESS' }] }), stderr: '' };
      }
      if (joined.startsWith('pr merge 42 ')) return { ok: true, status: 0, stdout: 'merged', stderr: '' };
      if (joined.startsWith('pr view 42 --json mergeCommit')) return { ok: true, status: 0, stdout: JSON.stringify({ mergeCommit: { oid: MERGE }, state: 'MERGED' }), stderr: '' };
      if (joined.startsWith('run list --branch main --event push ')) {
        return { ok: true, status: 0, stdout: JSON.stringify([{ databaseId: 9100, headSha: unrelatedSha, status: 'completed', conclusion: 'success', workflowName: 'ci', event: 'push', headBranch: 'main' }]), stderr: '' };
      }
      return { ok: false, status: 1, stdout: '', stderr: `unexpected gh ${joined}` };
    };
    const wrongMainRun = await runTrainCli([
      'merge', '--manifest', files.manifest, '--checks', files.checks, '--capacity', files.snapshot,
      '--state', files.state, '--now', new Date(NOW).toISOString(), '--pr', '42', '--wait-seconds', '0', '--poll-seconds', '0',
    ], { cwd: dir, gh: wrongRunGh });
    assert.equal(wrongMainRun.code, 2);
    assert.ok(wrongMainRun.json.reasons.includes('main-run-not-observed'));
    assert.equal(JSON.parse(readFileSync(files.state, 'utf8')).openTrain.id, manifest.id, 'a green main run at another sha never clears the open train');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('AUDIT-F2 (fixed) merge fails closed when gh pr view omits headRefOid or state; the reviewed head is always pinned', async () => {
  const manifest = auditManifest();
  const dir = tempDir('shall-audit-f2-');
  try {
    const files = writeTrainFixture(dir, { manifest, state: openedTrainState(manifest) });
    const common = [
      'merge', '--manifest', files.manifest, '--checks', files.checks, '--capacity', files.snapshot,
      '--state', files.state, '--now', new Date(NOW).toISOString(), '--pr', '42', '--wait-seconds', '0', '--poll-seconds', '0',
    ];

    const makeGh = (view) => {
      const calls = [];
      const gh = async (args) => {
        const joined = args.join(' ');
        calls.push(joined);
        if (joined.startsWith('pr view 42 --json statusCheckRollup')) {
          return { ok: true, status: 0, stdout: JSON.stringify(view), stderr: '' };
        }
        if (joined.startsWith('pr merge 42 ')) return { ok: true, status: 0, stdout: 'merged', stderr: '' };
        if (joined.startsWith('pr view 42 --json mergeCommit')) return { ok: true, status: 0, stdout: JSON.stringify({ mergeCommit: { oid: MERGE }, state: 'MERGED' }), stderr: '' };
        if (joined.startsWith('run list --branch main --event push ')) {
          return { ok: true, status: 0, stdout: JSON.stringify([{ databaseId: 9001, headSha: MERGE, status: 'completed', conclusion: 'success', workflowName: 'ci', event: 'push', headBranch: 'main' }]), stderr: '' };
        }
        return { ok: false, status: 1, stdout: '', stderr: `unexpected gh ${joined}` };
      };
      return { gh, calls };
    };

    const greenRollup = [{ __typename: 'CheckRun', name: 'ci', status: 'COMPLETED', conclusion: 'SUCCESS' }];
    const before = readFileSync(files.state, 'utf8');
    const missingHead = makeGh({ state: 'OPEN', mergeable: 'MERGEABLE', statusCheckRollup: greenRollup });
    const cliMissing = await runTrainCli(common, { cwd: dir, gh: missingHead.gh });
    assert.equal(cliMissing.code, 2, 'F2: missing headRefOid defers');
    assert.ok(cliMissing.json.reasons.includes('pr-head-missing'));
    assert.equal(missingHead.calls.length, 1, 'only the read-only gh pr view is made');
    assert.ok(!missingHead.calls.some((call) => call.startsWith('pr merge ')), 'F2: no gh pr merge without a pinned head');
    assert.equal(readFileSync(files.state, 'utf8'), before, 'state stays open and byte-identical');
    assert.equal(JSON.parse(before).openTrain.id, manifest.id);

    // A blank headRefOid is treated exactly like a missing one.
    writeFileSync(files.state, JSON.stringify(openedTrainState(manifest)));
    const blankHead = makeGh({ state: 'OPEN', mergeable: 'MERGEABLE', headRefOid: '   ', statusCheckRollup: greenRollup });
    const cliBlank = await runTrainCli(common, { cwd: dir, gh: blankHead.gh });
    assert.equal(cliBlank.code, 2);
    assert.ok(cliBlank.json.reasons.includes('pr-head-missing'));
    assert.ok(!blankHead.calls.some((call) => call.startsWith('pr merge ')));

    // Missing state also fails closed (it was previously checked only when truthy).
    writeFileSync(files.state, JSON.stringify(openedTrainState(manifest)));
    const missingState = makeGh({ headRefOid: HEAD, mergeable: 'MERGEABLE', statusCheckRollup: greenRollup });
    const cliMissingState = await runTrainCli(common, { cwd: dir, gh: missingState.gh });
    assert.equal(cliMissingState.code, 2);
    assert.ok(cliMissingState.json.reasons.includes('pr-state-missing'));
    assert.equal(missingState.calls.length, 1);
    assert.ok(!missingState.calls.some((call) => call.startsWith('pr merge ')));

    // Control: when headRefOid is present and differs from the checked head,
    // the merge is refused after the single gh pr view and before gh pr merge.
    writeFileSync(files.state, JSON.stringify(openedTrainState(manifest)));
    const mismatched = makeGh({ state: 'OPEN', mergeable: 'MERGEABLE', headRefOid: 'd'.repeat(40), statusCheckRollup: greenRollup });
    const cliMismatch = await runTrainCli(common, { cwd: dir, gh: mismatched.gh });
    assert.equal(cliMismatch.code, 2);
    assert.ok(cliMismatch.json.reasons.includes('pr-head-mismatch'));
    assert.equal(mismatched.calls.length, 1, 'only the read-only gh pr view is made for a mismatching head');
    assert.ok(!mismatched.calls.some((call) => call.startsWith('pr merge ')));

    // Fixed path: a matching, present headRefOid pins the merge to that exact
    // commit and only then records the merge.
    writeFileSync(files.state, JSON.stringify(openedTrainState(manifest)));
    const matching = makeGh({ state: 'OPEN', mergeable: 'MERGEABLE', headRefOid: HEAD, statusCheckRollup: greenRollup });
    const cliMatching = await runTrainCli(common, { cwd: dir, gh: matching.gh });
    assert.equal(cliMatching.code, 0, JSON.stringify(cliMatching.json));
    assert.ok(matching.calls.includes(`pr merge 42 --squash --match-head-commit ${HEAD}`));
    assert.equal(JSON.parse(readFileSync(files.state, 'utf8')).openTrain, null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('AUDIT-T4 local coordinator: publish is gated and never pushes; merge requires green PR checks and a green main ci push run', async () => {
  const dir = tempDir('shall-audit-t4-');
  try {
    const manifest = auditManifest();
    const files = writeTrainFixture(dir, { manifest });
    const common = ['--manifest', files.manifest, '--checks', files.checks, '--capacity', files.snapshot, '--state', files.state, '--now', new Date(NOW).toISOString()];

    // Busy capacity: zero gh calls, no state file.
    const busy = path.join(dir, 'busy.json');
    writeFileSync(busy, JSON.stringify({ checkedAt: new Date(NOW).toISOString(), repos: [{ repo: 'example/priority', priority: true, queued: 1, in_progress: 0 }] }));
    let ghCalls = 0;
    const noGh = async () => { ghCalls += 1; throw new Error('gh must not be called when deferred'); };
    const deferredPublish = await runTrainCli(['publish', ...common, '--capacity', busy, '--branch', 'train/audit'], { cwd: dir, gh: noGh });
    assert.equal(deferredPublish.code, 2);
    assert.equal(ghCalls, 0);
    assert.equal(existsSync(files.state), false);

    // Dry run never calls gh or writes state.
    const dry = await runTrainCli(['publish', ...common, '--branch', 'train/audit', '--dry-run'], { cwd: dir, gh: noGh });
    assert.equal(dry.code, 0);
    assert.equal(ghCalls, 0);
    assert.equal(existsSync(files.state), false);
    assert.ok(dry.json.ghArgs.includes('pr') && dry.json.ghArgs.includes('create'));
    assert.ok(!dry.json.ghArgs.includes('push'));

    // PR checks: all must be green; a failing check defers without merging.
    const makeGh = (view, calls = []) => async (args) => {
      const joined = args.join(' ');
      calls.push(joined);
      if (joined.startsWith('pr view 42 --json statusCheckRollup')) return { ok: true, status: 0, stdout: JSON.stringify(view), stderr: '' };
      if (joined.startsWith('pr merge 42 ')) return { ok: true, status: 0, stdout: 'merged', stderr: '' };
      if (joined.startsWith('pr view 42 --json mergeCommit')) return { ok: true, status: 0, stdout: JSON.stringify({ mergeCommit: { oid: MERGE }, state: 'MERGED' }), stderr: '' };
      if (joined.startsWith('run list --branch main --event push ')) return { ok: true, status: 0, stdout: JSON.stringify([{ databaseId: 9001, headSha: MERGE, status: 'completed', conclusion: 'success', workflowName: 'ci', event: 'push', headBranch: 'main' }]), stderr: '' };
      return { ok: false, status: 1, stdout: '', stderr: `unexpected gh ${joined}` };
    };

    writeFileSync(files.state, JSON.stringify(openedTrainState(manifest)));
    const mergeCommon = ['merge', ...common, '--pr', '42', '--wait-seconds', '0', '--poll-seconds', '0'];
    const failedCalls = [];
    const failing = await runTrainCli(mergeCommon, { cwd: dir, gh: makeGh({ state: 'OPEN', mergeable: 'MERGEABLE', headRefOid: HEAD, statusCheckRollup: [{ __typename: 'CheckRun', name: 'ci', status: 'COMPLETED', conclusion: 'FAILURE' }] }, failedCalls) });
    assert.equal(failing.code, 2);
    assert.ok(failing.json.reasons.includes('pr-checks-failed'));
    assert.ok(!failedCalls.some((call) => call.startsWith('pr merge ')));
    assert.equal(JSON.parse(readFileSync(files.state, 'utf8')).openTrain.id, manifest.id);

    // Green PR rollup + green main ci push run for the merge sha: merged and recorded, no push.
    writeFileSync(files.state, JSON.stringify(openedTrainState(manifest)));
    const goodCalls = [];
    const good = await runTrainCli(mergeCommon, { cwd: dir, gh: makeGh({ state: 'OPEN', mergeable: 'MERGEABLE', headRefOid: HEAD, statusCheckRollup: [{ __typename: 'CheckRun', name: 'ci', status: 'COMPLETED', conclusion: 'SUCCESS' }] }, goodCalls) });
    assert.equal(good.code, 0, JSON.stringify(good.json));
    assert.ok(goodCalls.includes(`pr merge 42 --squash --match-head-commit ${HEAD}`));
    assert.ok(!goodCalls.some((call) => /^push\b|^git push\b/.test(call)), 'no direct push to main');
    const mergedState = JSON.parse(readFileSync(files.state, 'utf8'));
    assert.equal(mergedState.openTrain, null);
    assert.equal(mergedState.history[0].mergeSha, MERGE);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// AUDIT-M: ci-metrics
// ---------------------------------------------------------------------------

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

test('AUDIT-M1 metric definitions: failureCount excludes cancelled/skipped; runner minutes/concurrency/queue; expected reductions', () => {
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

test('AUDIT-M2 compare refuses incomplete/mismatched snapshots', () => {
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

test('AUDIT-F3 (fixed) metrics pagination re-checks total_count on every page: growth after a full page 1 is incomplete and compare refuses', async () => {
  const run = (id) => ({
    id, name: 'ci', status: 'completed', conclusion: 'success',
    created_at: '2026-12-22T00:00:00Z', run_started_at: '2026-12-22T00:00:00Z', updated_at: '2026-12-22T00:01:00Z',
  });
  const job = (id) => ({
    id, name: 'test', status: 'completed', conclusion: 'success',
    created_at: '2026-12-22T00:00:00Z', started_at: '2026-12-22T00:00:10Z', completed_at: '2026-12-22T00:01:00Z',
  });
  const pageOf = (url) => Number(/[?&]page=(\d+)/.exec(url)[1]);
  const windowInput = {
    repos: [{ repo: 'example/repo', role: 'primary' }],
    since: '2026-12-21T00:00:00Z',
    until: '2026-12-23T00:00:00Z',
    delayMs: 0,
    now: NOW,
  };

  // Page 1 is full (2 == per_page), so pagination MUST continue to page 2 even
  // though page 1's total_count (2) was already reached. Page 2 reports a
  // larger total_count (3) => the run listing is not a consistent snapshot.
  const requested = [];
  const request = async ({ method, url }) => {
    assert.equal(method, 'GET');
    requested.push(url);
    if (url.includes('/actions/runs?')) {
      const page = pageOf(url);
      if (page === 1) return { status: 200, data: { total_count: 2, workflow_runs: [run(1), run(2)] } };
      if (page === 2) return { status: 200, data: { total_count: 3, workflow_runs: [run(3)] } };
      return { status: 200, data: { total_count: 3, workflow_runs: [] } };
    }
    if (url.includes('/jobs?')) return { status: 200, data: { total_count: 0, jobs: [] } };
    return { status: 404, data: null };
  };
  const snapshot = await collectSnapshot({ ...windowInput, request, includeJobs: true, perPage: 2 });
  assert.equal(requested.some((url) => /[?&]page=2\b/.test(url)), true, 'page 2 is requested after a full page 1');
  assert.equal(snapshot.complete, false, 'F3: total_count growth makes the snapshot incomplete');
  assert.equal(snapshot.repos[0].complete, false);
  assert.equal(snapshot.repos[0].metrics, null, 'no partial metrics are presented as a measured snapshot');
  const runsError = snapshot.errors.find((item) => item.stage === 'runs');
  assert.ok(runsError, 'a structured runs error is present');
  assert.equal(runsError.code, 'runs-truncated');
  assert.equal(runsError.expected, 3);
  assert.equal(runsError.got, 2);
  assert.equal(compareSnapshots(snapshot, snapshot, { now: NOW }).ok, false);
  const completeBaseline = metricsSnapshot(summarizeRepoMetrics({ runs: [metricRun(1, 'success')], jobs: [] }));
  assert.equal(compareSnapshots(completeBaseline, snapshot, { now: NOW }).error.code, 'after-incomplete');

  // Jobs: the same per-page total_count re-check applies to a run's jobs list.
  const requestedJobPages = [];
  const jobRequest = async ({ method, url }) => {
    assert.equal(method, 'GET');
    if (url.includes('/actions/runs?')) {
      const page = pageOf(url);
      if (page === 1) return { status: 200, data: { total_count: 1, workflow_runs: [run(9)] } };
      return { status: 200, data: { total_count: 1, workflow_runs: [] } };
    }
    if (url.includes('/jobs?')) {
      const page = pageOf(url);
      requestedJobPages.push(page);
      if (page === 1) return { status: 200, data: { total_count: 1, jobs: [job(1)] } };
      if (page === 2) return { status: 200, data: { total_count: 2, jobs: [job(2)] } };
      return { status: 200, data: { total_count: 2, jobs: [] } };
    }
    return { status: 404, data: null };
  };
  const jobSnapshot = await collectSnapshot({ ...windowInput, request: jobRequest, includeJobs: true, perPage: 1 });
  assert.ok(requestedJobPages.includes(2), 'a full jobs page is followed by page 2');
  assert.equal(jobSnapshot.complete, false);
  const jobsError = jobSnapshot.errors.find((item) => item.stage === 'jobs');
  assert.ok(jobsError, 'a structured jobs error is present');
  assert.equal(jobsError.code, 'jobs-truncated');
  assert.equal(compareSnapshots(jobSnapshot, jobSnapshot, { now: NOW }).ok, false);

  // Normal case unchanged: a stable total_count over a full page 1 + empty
  // page 2 is still complete:true with all items.
  const normalPages = [];
  const normalRequest = async ({ method, url }) => {
    assert.equal(method, 'GET');
    normalPages.push(url);
    if (url.includes('/actions/runs?')) {
      const page = pageOf(url);
      if (page === 1) return { status: 200, data: { total_count: 2, workflow_runs: [run(1), run(2)] } };
      return { status: 200, data: { total_count: 2, workflow_runs: [] } };
    }
    return { status: 200, data: { total_count: 0, jobs: [] } };
  };
  const normal = await collectSnapshot({ ...windowInput, request: normalRequest, includeJobs: false, perPage: 2 });
  assert.equal(normal.complete, true);
  assert.equal(normal.repos[0].metrics.runs.total, 2);
  assert.equal(normalPages.filter((url) => url.includes('/actions/runs?')).length, 2);
});
