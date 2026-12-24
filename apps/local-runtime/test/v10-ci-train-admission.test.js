// Keychain-free, network-free tests for the CI heavy-test admission lease, the
// local capacity gate/collector and the local PR-train coordinator. All GitHub
// and `gh` interactions are faked/injected; no live account, browser or remote
// call is made. Workflows are read from the repo and checked structurally.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

import {
  HeavyTestAdmission, AdmissionError, LEASE_POLICY, LEASE_WINDOW_MS, LEASE_MIN_REMAINING_MS, LEASE_METADATA_PATH,
  leaseBucket, leaseRefForBucket, runAdmissionCli,
} from '../../../scripts/ci/admission-lease.mjs';
import { evaluateCapacity, CAPACITY_DEFAULTS } from '../../../scripts/ci/capacity-gate.mjs';
import {
  buildCapacitySnapshot, collectCapacitySnapshot, resolveConfiguredRepos, runReadCapacityCli,
} from '../../../scripts/ci/read-capacity-metadata.mjs';
import {
  validateManifest, validateChecks, evaluateTrain, initialTrainState, applyRecordOpen, applyRecordUpdate, applyRecordMerged,
  evaluatePrChecks, evaluateMainRun, runPrTrainCli, TRAIN_DEFAULTS, TRAIN_STATE_SCHEMA,
} from '../../../scripts/ci/pr-train.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');
const ciText = read('.github/workflows/ci.yml');
const releaseText = read('.github/workflows/release.yml');

function tempDir(prefix) {
  return mkdtempSync(path.join(tmpdir(), prefix));
}

function extractJob(ciYaml, jobId) {
  const lines = ciYaml.split('\n');
  const jobsAt = lines.findIndex((line) => line === 'jobs:');
  const header = new RegExp(`^  ${jobId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}:\\s*$`);
  const idx = lines.findIndex((line, i) => i > jobsAt && header.test(line));
  if (idx < 0) throw new Error(`job not found: ${jobId}`);
  const out = [];
  for (let i = idx + 1; i < lines.length; i += 1) {
    if (/^  \S/.test(lines[i]) && /:\s*$/.test(lines[i])) break; // next job header
    if (/^\S/.test(lines[i]) && lines[i].trim()) break; // next top-level key
    out.push(lines[i]);
  }
  return out.join('\n');
}

// ---------------------------------------------------------------------------
// Fake GitHub git-data API with atomic ref creation (in-memory, no network)
// ---------------------------------------------------------------------------

function createFakeGitHub({ failWrites = null } = {}) {
  const blobs = new Map();
  const trees = new Map();
  const commits = new Map();
  const refs = new Map();
  const refCreates = [];
  const requests = [];
  let sequence = 0;
  const next = (prefix) => `${prefix}${(sequence += 1)}`;

  async function request({ method, path: fullPath, body }) {
    requests.push({ method, path: fullPath, body });
    if (failWrites && method !== 'GET' && failWrites({ method, path: fullPath, body })) {
      return { status: 403, data: { message: 'Resource not accessible by integration' } };
    }
    const at = fullPath.indexOf('/git/');
    if (at < 0) return { status: 404, data: null };
    const rest = fullPath.slice(at);
    if (method === 'POST' && rest === '/git/blobs') {
      const sha = next('blob');
      blobs.set(sha, String(body.content));
      return { status: 201, data: { sha } };
    }
    if (method === 'POST' && rest === '/git/trees') {
      const sha = next('tree');
      trees.set(sha, body.tree);
      return { status: 201, data: { sha } };
    }
    if (method === 'POST' && rest === '/git/commits') {
      const sha = next('commit');
      commits.set(sha, { sha, tree: { sha: body.tree }, message: body.message, parents: body.parents || [] });
      return { status: 201, data: { sha } };
    }
    if (method === 'POST' && rest === '/git/refs') {
      if (refs.has(body.ref)) return { status: 422, data: { message: 'Reference already exists' } };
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
      return commit ? { status: 200, data: commit } : { status: 404, data: null };
    }
    if (method === 'GET' && rest.startsWith('/git/trees/')) {
      const sha = rest.slice('/git/trees/'.length);
      const tree = trees.get(sha);
      return tree ? { status: 200, data: { sha, tree } } : { status: 404, data: null };
    }
    if (method === 'GET' && rest.startsWith('/git/blobs/')) {
      const sha = rest.slice('/git/blobs/'.length);
      if (!blobs.has(sha)) return { status: 404, data: null };
      return { status: 200, data: { sha, encoding: 'base64', content: Buffer.from(blobs.get(sha), 'utf8').toString('base64') } };
    }
    if (method === 'DELETE' && rest.startsWith('/git/refs/')) {
      const full = `refs/${decodeURIComponent(rest.slice('/git/refs/'.length))}`;
      if (!refs.has(full)) return { status: 404, data: null };
      refs.delete(full);
      return { status: 204, data: null };
    }
    return { status: 404, data: { message: 'unhandled fake route' } };
  }
  return { blobs, trees, commits, refs, refCreates, requests, request };
}

function metadataFor(fake, leaseRef) {
  const commitSha = fake.refs.get(leaseRef);
  if (!commitSha) return null;
  const commit = fake.commits.get(commitSha);
  const entry = (fake.trees.get(commit.tree.sha) || []).find((item) => item.path === LEASE_METADATA_PATH);
  if (!entry) return null;
  return JSON.parse(fake.blobs.get(entry.sha));
}

// Deterministic virtual clock: sleepers wait until the test advances time.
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
  const advance = (ms) => {
    now += Math.max(0, ms);
    flushDue();
  };
  return {
    now: () => now,
    sleep,
    advance,
    pending: () => timers.length,
    nextAt: () => (timers.length ? Math.min(...timers.map((timer) => timer.at)) : null),
  };
}

async function flushMicrotasks(rounds = 4) {
  for (let i = 0; i < rounds; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

async function driveClock(clock, predicate, { maxSteps = 5000 } = {}) {
  for (let step = 0; step < maxSteps; step += 1) {
    await flushMicrotasks(3);
    if (predicate()) return true;
    const next = clock.nextAt();
    if (next === null) {
      await flushMicrotasks(3);
      if (predicate()) return true;
      throw new Error('clock drive stalled: no pending timer and predicate is false');
    }
    const delta = Math.max(0, next - clock.now());
    clock.advance(delta);
    if (delta === 0) await flushMicrotasks(3);
  }
  throw new Error('clock drive exhausted');
}

const BASE_MS = Date.parse('2026-12-23T12:00:00.000Z');
const BASE_BUCKET = Math.floor(BASE_MS / LEASE_WINDOW_MS);
const BUCKET_START = BASE_BUCKET * LEASE_WINDOW_MS;
const IN_BUCKET = BUCKET_START + 60_000; // one minute into the bucket: 44m left >= 30m

function makeAdmission(fake, clock, overrides = {}) {
  return new HeavyTestAdmission({
    repo: 'example/repo',
    token: 'test-token',
    runId: '1001',
    sha: 'a'.repeat(40),
    ref: 'refs/heads/feature/help-search',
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
// A. Workflow: PR-only cancellation, unique main runs, sequential admission chain
// ---------------------------------------------------------------------------

test('ci.yml: only superseded PR runs cancel, by PR number; main pushes/dispatches get unique run groups', () => {
  const blockMatch = /^concurrency:\n((?: {2}.*\n)+)/m.exec(ciText);
  assert.ok(blockMatch, 'top-level concurrency block exists');
  const block = blockMatch[1];
  assert.match(block, /cancel-in-progress: \$\{\{ github\.event_name == 'pull_request' \}\}/);
  assert.match(block, /group: ci-\$\{\{ github\.event_name == 'pull_request' && format\('pr-\{0\}', github\.event\.pull_request\.number\) \|\| format\('run-\{0\}', github\.run_id\) \}\}/);
  assert.match(block, /github\.event\.pull_request\.number/);
  assert.match(block, /github\.run_id/);
  assert.doesNotMatch(block, /github\.ref\b/);
  assert.doesNotMatch(block, /event_name == 'push'/);
  // No skip-ci trigger/filter bypass: every push to main still triggers ci.
  assert.doesNotMatch(ciText, /\[skip ci\]|skip-ci|paths-ignore|^ {2}paths:/m);
  assert.match(ciText, /FORCE_FULL: 'false'/);
});

test('ci.yml: sequential changes -> secret-scan -> admission -> test -> release-lease with exact timeouts', () => {
  const changes = extractJob(ciText, 'changes');
  const secret = extractJob(ciText, 'secret-scan');
  const admission = extractJob(ciText, 'admission');
  const testJob = extractJob(ciText, 'test');
  const releaseJob = extractJob(ciText, 'release-lease');

  assert.doesNotMatch(changes, /^\s+needs:/m);
  assert.match(changes, /timeout-minutes: 5/);
  assert.match(changes, /code: \$\{\{ steps\.classify\.outputs\.code \}\}/);
  assert.match(changes, /node scripts\/ci\/classify-changes\.mjs/);

  assert.match(secret, /needs: changes\b/);
  assert.match(secret, /timeout-minutes: 5/);
  assert.match(secret, /node scripts\/secret-scan\.mjs/);
  assert.doesNotMatch(secret, /^\s+if:/m);

  assert.match(admission, /needs: \[changes, secret-scan\]/);
  assert.match(admission, /if: needs\.changes\.outputs\.code == 'true'/);
  assert.match(admission, /timeout-minutes: 70/);
  assert.match(admission, /permissions:\n\s+contents: write/);
  assert.match(admission, /outputs:/);
  assert.match(admission, /admitted: \$\{\{ steps\.acquire\.outputs\.admitted \}\}/);
  assert.match(admission, /lease_ref: \$\{\{ steps\.acquire\.outputs\.lease_ref \}\}/);
  assert.match(admission, /holder: \$\{\{ steps\.acquire\.outputs\.holder \}\}/);
  assert.match(admission, /run: node scripts\/ci\/admission-lease\.mjs acquire/);
  assert.match(admission, /GITHUB_TOKEN: \$\{\{ secrets\.GITHUB_TOKEN \}\}/);
  assert.match(admission, /GITHUB_REPOSITORY: \$\{\{ github\.repository \}\}/);
  assert.match(admission, /GITHUB_RUN_ID: \$\{\{ github\.run_id \}\}/);
  assert.match(admission, /GITHUB_SHA: \$\{\{ github\.sha \}\}/);
  assert.match(admission, /GITHUB_REF: \$\{\{ github\.ref \}\}/);
  assert.match(admission, /GITHUB_WORKFLOW: \$\{\{ github\.workflow \}\}/);
  assert.doesNotMatch(admission, /always\(\)/);
  assert.doesNotMatch(admission, /npm ci|run-budgeted-tests|secret-scan\.mjs/);

  assert.match(testJob, /needs: admission\b/);
  assert.match(testJob, /if: needs\.admission\.outputs\.admitted == 'true'/);
  assert.match(testJob, /timeout-minutes: 25/);
  assert.doesNotMatch(testJob, /contents: write/);
  assert.doesNotMatch(testJob, /permissions:/);
  assert.doesNotMatch(testJob, /GITHUB_TOKEN/);
  assert.doesNotMatch(testJob, /admission-lease/);
  assert.match(testJob, /node-version: 24/);
  assert.match(testJob, /cache: npm/);
  assert.match(testJob, /cache-dependency-path: package-lock\.json/);
  assert.match(testJob, /playwright-cache/);
  assert.match(testJob, /npm ci --ignore-scripts --no-audit --no-fund/);
  assert.match(testJob, /playwright-core\/cli\.js install --with-deps chromium/);
  assert.match(testJob, /SHALL_CHROME_PATH=/);
  assert.match(testJob, /CHROME_PATH=/);
  assert.match(testJob, /CI_TEST_BUDGET_SECONDS: 900/);
  assert.match(testJob, /run-budgeted-tests\.mjs -- node --test --test-concurrency=2 --test-timeout=120000/);
  assert.match(testJob, /fetch-depth: 0/);
  assert.match(testJob, /submodules: true/);

  assert.match(releaseJob, /needs: \[admission, test\]/);
  assert.match(releaseJob, /if: always\(\) && needs\.admission\.result == 'success' && needs\.admission\.outputs\.admitted == 'true'/);
  assert.match(releaseJob, /timeout-minutes: 5/);
  assert.match(releaseJob, /permissions:\n\s+contents: write/);
  assert.match(releaseJob, /GITHUB_TOKEN: \$\{\{ secrets\.GITHUB_TOKEN \}\}/);
  assert.match(releaseJob, /LEASE_REF: \$\{\{ needs\.admission\.outputs\.lease_ref \}\}/);
  assert.match(releaseJob, /LEASE_HOLDER: \$\{\{ needs\.admission\.outputs\.holder \}\}/);
  assert.match(releaseJob, /run: node scripts\/ci\/admission-lease\.mjs release/);

  assert.match(ciText, /^permissions:\n {2}contents: read$/m);
  assert.equal((ciText.match(/^\s+contents: write$/gm) || []).length, 2, 'only admission and release-lease get contents:write');
  assert.equal((ciText.match(/^\s+GITHUB_TOKEN:/gm) || []).length, 2, 'token only passed to admission and release-lease');
  assert.equal((ciText.match(/run: node scripts\/secret-scan\.mjs/g) || []).length, 1, 'single secret scan');
});

test('admission policy math matches workflow timeouts; the release workflow never cancels and stays manual-only', () => {
  assert.equal(LEASE_POLICY.windowMinutes, 45);
  assert.equal(LEASE_POLICY.minRemainingMinutes, 30);
  assert.equal(LEASE_POLICY.heavyJobTimeoutMinutes, 25);
  assert.ok(LEASE_MIN_REMAINING_MS >= LEASE_POLICY.heavyJobTimeoutMinutes * 60_000, 'holder always has the full heavy timeout before the bucket ends');
  assert.equal(LEASE_POLICY.releaseJobTimeoutMinutes, 5);
  assert.match(extractJob(ciText, 'admission'), new RegExp(`timeout-minutes: ${LEASE_POLICY.admissionJobTimeoutMinutes}\\b`));
  assert.match(extractJob(ciText, 'test'), new RegExp(`timeout-minutes: ${LEASE_POLICY.heavyJobTimeoutMinutes}\\b`));
  assert.match(extractJob(ciText, 'release-lease'), new RegExp(`timeout-minutes: ${LEASE_POLICY.releaseJobTimeoutMinutes}\\b`));
  const bucket = leaseBucket(LEASE_WINDOW_MS * 4 + 123, LEASE_WINDOW_MS);
  assert.deepEqual(bucket, { bucket: 4, startMs: LEASE_WINDOW_MS * 4, endMs: LEASE_WINDOW_MS * 5 });
  assert.equal(leaseRefForBucket(4), 'refs/heads/ci-admission/heavy-4');

  assert.match(releaseText, /concurrency:\n {2}group: release-\$\{\{ github\.ref \}\}\n {2}cancel-in-progress: false/);
  assert.doesNotMatch(releaseText, /cancel-in-progress: \$\{\{/);
  assert.match(releaseText, /^on:\n {2}workflow_dispatch:/m);
  assert.doesNotMatch(releaseText, /^ {2}push:/m);
  assert.match(read('.github/workflows/security.yml'), /^on:\n {2}workflow_dispatch:/m);
  assert.doesNotMatch(read('.github/workflows/security.yml'), /^ {2}schedule:/m);
});

// ---------------------------------------------------------------------------
// B. Admission lease: atomic git-ref bucket lease with an injected GitHub API
// ---------------------------------------------------------------------------

test('admission acquire: one atomic ref + one metadata commit with all required fields', async () => {
  const fake = createFakeGitHub();
  const clock = createVirtualClock(IN_BUCKET);
  const admission = makeAdmission(fake, clock, { runId: '2001', sha: '1'.repeat(40) });
  const result = await admission.acquire();
  assert.equal(result.admitted, true);
  assert.equal(result.bucket, BASE_BUCKET);
  assert.equal(result.leaseRef, leaseRefForBucket(BASE_BUCKET));
  assert.equal(fake.refs.size, 1);
  assert.equal(fake.refs.get(result.leaseRef), result.commitSha);
  const meta = metadataFor(fake, result.leaseRef);
  assert.equal(meta.runId, '2001');
  assert.equal(meta.ref, 'refs/heads/feature/help-search');
  assert.equal(meta.sha, '1'.repeat(40));
  assert.equal(meta.workflow, 'ci');
  assert.equal(meta.holder, result.holder);
  assert.equal(meta.bucket, BASE_BUCKET);
  assert.equal(meta.leaseRef, result.leaseRef);
  assert.equal(Date.parse(meta.acquiredAt), IN_BUCKET);
  assert.equal(Date.parse(meta.expiresAt), (BASE_BUCKET + 1) * LEASE_WINDOW_MS, 'lease expires when the fixed bucket ends');
  assert.ok(Date.parse(meta.expiresAt) - Date.parse(meta.acquiredAt) >= LEASE_POLICY.heavyJobTimeoutMinutes * 60_000);
  assert.equal(result.holder, `run-2001-111111111111-ci`);
  // The ref was created via POST /git/refs (atomic); no force update/PATCH/delete.
  assert.ok(fake.requests.some((r) => r.method === 'POST' && r.path.endsWith('/git/refs') && r.body.ref === result.leaseRef));
  assert.ok(!fake.requests.some((r) => r.method === 'PATCH' || r.method === 'DELETE'));
  assert.ok(!fake.requests.some((r) => /^https?:\/\//.test(r.path)), 'request paths are API-relative');
});

test('admission CLI: acquire writes GITHUB_OUTPUT/prints JSON; missing token fails closed without any request', async () => {
  const dir = tempDir('shall-lease-cli-');
  try {
    const outPath = path.join(dir, 'github-output');
    const fake = createFakeGitHub();
    const clock = createVirtualClock(IN_BUCKET);
    const baseEnv = {
      GITHUB_TOKEN: 'test-token',
      GITHUB_REPOSITORY: 'example/repo',
      GITHUB_RUN_ID: '77',
      GITHUB_SHA: 'b'.repeat(40),
      GITHUB_REF: 'refs/heads/train/help-search',
      GITHUB_WORKFLOW: 'ci',
      GITHUB_OUTPUT: outPath,
    };
    const lines = [];
    const code = await runAdmissionCli(['acquire'], {
      env: baseEnv, request: fake.request, now: clock.now, sleep: clock.sleep, stdout: (line) => lines.push(line),
    });
    assert.equal(code, 0);
    const output = readFileSync(outPath, 'utf8');
    assert.match(output, /^admitted=true$/m);
    assert.match(output, /^lease_ref=refs\/heads\/ci-admission\/heavy-\d+$/m);
    assert.match(output, /^holder=run-77-bbbbbbbbbbbb-ci$/m);
    assert.match(output, /^bucket=\d+$/m);
    assert.match(output, /^expires_at=\d{4}-\d{2}-\d{2}T/m);
    const printed = JSON.parse(lines.join(''));
    assert.equal(printed.ok, true);
    assert.equal(printed.command, 'acquire');
    assert.equal(printed.admitted, true);

    // Missing token: fail closed before touching GitHub, admitted=false output, exit 1.
    const fake2 = createFakeGitHub();
    const out2 = path.join(dir, 'github-output-2');
    const lines2 = [];
    const code2 = await runAdmissionCli(['acquire'], {
      env: { ...baseEnv, GITHUB_TOKEN: '', GITHUB_OUTPUT: out2 },
      request: fake2.request, now: clock.now, sleep: clock.sleep, stdout: (line) => lines2.push(line),
    });
    assert.equal(code2, 1);
    assert.equal(fake2.requests.length, 0);
    assert.match(readFileSync(out2, 'utf8'), /^admitted=false$/m);
    assert.match(readFileSync(out2, 'utf8'), /^reason=missing-token$/m);
    const failure = JSON.parse(lines2.join(''));
    assert.equal(failure.ok, false);
    assert.equal(failure.error.code, 'missing-token');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('admission fails closed when the token cannot write the lease (read-only token)', async () => {
  const fake = createFakeGitHub({ failWrites: () => true });
  const clock = createVirtualClock(IN_BUCKET);
  const admission = makeAdmission(fake, clock);
  await assert.rejects(admission.acquire(), (error) => error instanceof AdmissionError && error.code === 'lease-write-denied');
  assert.equal(fake.refs.size, 0);
  assert.ok(!fake.requests.some((r) => r.method === 'DELETE'));
  // An admin/read permission failure on the ref read is also a closed failure.
  const deniedRead = createFakeGitHub();
  const readDenied = async ({ method, path: p, body }) => (method === 'GET' && p.includes('/git/ref/')
    ? { status: 403, data: { message: 'Resource not accessible by integration' } }
    : deniedRead.request({ method, path: p, body }));
  const denied = makeAdmission({ request: readDenied }, clock);
  await assert.rejects(denied.acquire(), (error) => error instanceof AdmissionError && error.code === 'lease-read-denied');
});

test('admission race: exactly one winner; waiters poll and recover after release without force/deleting foreign refs', async () => {
  const fake = createFakeGitHub();
  const clock = createVirtualClock(IN_BUCKET);
  const controllers = [1, 2, 3].map((i) => makeAdmission(fake, clock, { runId: String(3000 + i), sha: String(i).repeat(40) }));
  const results = [];
  const settled = [];
  const pending = controllers.map((controller, i) => controller.acquire().then((result) => {
    results[i] = result;
    settled.push(i);
    return result;
  }));

  await driveClock(clock, () => settled.length === 1);
  assert.equal(settled.length, 1);
  assert.equal(fake.refs.size, 1);
  const winner = settled[0];
  assert.equal(results[winner].admitted, true);
  // Still held: polling for a minute must not admit a second heavy job.
  clock.advance(60_000);
  await flushMicrotasks(8);
  assert.equal(settled.length, 1);

  // Release the winner → exactly one waiter takes the same bucket ref.
  const released = await controllers[winner].release(results[winner].leaseRef);
  assert.equal(released.released, true);
  await driveClock(clock, () => settled.length === 2);
  assert.equal(settled.length, 2);
  const second = settled[1];
  assert.equal(results[second].leaseRef, results[winner].leaseRef);
  assert.notEqual(results[second].holder, results[winner].holder);
  assert.equal(fake.refs.size, 1);

  // Release the second → the last waiter recovers.
  await controllers[second].release(results[second].leaseRef);
  await driveClock(clock, () => settled.length === 3);
  const third = settled[2];
  await controllers[third].release(results[third].leaseRef);
  await Promise.all(pending);
  assert.equal(fake.refs.size, 0);
  assert.ok(results.every((r) => r.admitted === true));
  assert.equal(new Set(results.map((r) => r.holder)).size, 3);
  // No waiter ever PATCHed/force-moved a ref; deletes equal own releases only.
  assert.ok(!fake.requests.some((r) => r.method === 'PATCH'));
  // Losing racers may attempt POST /git/refs again and get 422, but only one ref is ever created per round.
  assert.equal(fake.refCreates.length, 3);
  assert.equal(fake.requests.filter((r) => r.method === 'DELETE').length, 3);
});

test('bucket roll: a crashed holder blocks only its bucket; the waiter moves to the next bucket and never touches the stale ref', async () => {
  const fake = createFakeGitHub();
  const clock = createVirtualClock(IN_BUCKET);
  const crashed = makeAdmission(fake, clock, { runId: '4001', sha: 'c'.repeat(40) });
  const waiter = makeAdmission(fake, clock, { runId: '4002', sha: 'd'.repeat(40) });
  const first = await crashed.acquire();
  let second = null;
  waiter.acquire().then((result) => { second = result; });
  await driveClock(clock, () => second !== null, { maxSteps: 20_000 });
  assert.equal(second.admitted, true);
  assert.equal(second.bucket, first.bucket + 1);
  assert.equal(second.leaseRef, leaseRefForBucket(first.bucket + 1));
  assert.equal(second.reused, false);
  assert.equal(fake.refs.has(first.leaseRef), true, 'the crashed holder ref is left untouched');
  assert.equal(fake.refs.has(second.leaseRef), true);
  assert.equal(metadataFor(fake, first.leaseRef).holder, first.holder);
  assert.equal(Date.parse(metadataFor(fake, second.leaseRef).acquiredAt), (first.bucket + 1) * LEASE_WINDOW_MS);
  assert.ok(!fake.requests.some((r) => r.method === 'DELETE' || r.method === 'PATCH'), 'no stale-break of the foreign ref');
});

test('admission refuses a bucket with less than 30 minutes left and starts fresh in the next bucket', async () => {
  const fake = createFakeGitHub();
  const clock = createVirtualClock(BUCKET_START + 20 * 60_000); // only 25m left < minRemaining 30m
  const admission = makeAdmission(fake, clock, { runId: '7001', sha: 'a'.repeat(40) });
  let result = null;
  admission.acquire().then((value) => { result = value; });
  await driveClock(clock, () => result !== null);
  assert.equal(result.bucket, BASE_BUCKET + 1);
  assert.equal(result.leaseRef, leaseRefForBucket(BASE_BUCKET + 1));
  assert.equal(Date.parse(metadataFor(fake, result.leaseRef).acquiredAt), (BASE_BUCKET + 1) * LEASE_WINDOW_MS);
  const creates = fake.requests.filter((r) => r.method === 'POST' && r.path.endsWith('/git/refs'));
  assert.equal(creates.length, 1);
  assert.equal(creates[0].body.ref, result.leaseRef);
});

test('admission timeout is a structured fail-closed error, never a bypass', async () => {
  const fake = createFakeGitHub();
  const clock = createVirtualClock(IN_BUCKET);
  const holder = makeAdmission(fake, clock, { runId: '5001', sha: 'e'.repeat(40) });
  await holder.acquire();
  const waiter = makeAdmission(fake, clock, { runId: '5002', sha: 'f'.repeat(40), maxWaitMs: 3000 });
  let error = null;
  waiter.acquire().catch((err) => { error = err; });
  await driveClock(clock, () => error !== null, { maxSteps: 1000 });
  assert.ok(error instanceof AdmissionError);
  assert.equal(error.code, 'admission-timeout');
  assert.equal(fake.refs.size, 1);
  assert.equal(fake.refs.has(leaseRefForBucket(BASE_BUCKET)), true);
});

test('own re-acquire is idempotent (reused lease, same commit) and never creates a second ref', async () => {
  const fake = createFakeGitHub();
  const clock = createVirtualClock(IN_BUCKET);
  const admission = makeAdmission(fake, clock, { runId: '6001', sha: 'a'.repeat(40) });
  const first = await admission.acquire();
  const second = await admission.acquire();
  assert.equal(second.admitted, true);
  assert.equal(second.reused, true);
  assert.equal(second.leaseRef, first.leaseRef);
  assert.equal(second.commitSha, first.commitSha);
  assert.equal(second.acquiredAt, first.acquiredAt);
  assert.equal(fake.refs.size, 1);
  assert.equal(fake.requests.filter((r) => r.method === 'POST' && r.path.endsWith('/git/refs')).length, 1);
});

test('release is idempotent, deletes only its own ref/holder, and a wrong-holder release cannot delete', async () => {
  const fake = createFakeGitHub();
  const clock = createVirtualClock(IN_BUCKET);
  const owner = makeAdmission(fake, clock, { runId: '6001', sha: 'a'.repeat(40) });
  const stranger = makeAdmission(fake, clock, { runId: '6002', sha: 'b'.repeat(40) });
  const acquired = await owner.acquire();
  const foreign = await stranger.release(acquired.leaseRef);
  assert.equal(foreign.released, false);
  assert.equal(foreign.reason, 'not-owner');
  assert.equal(fake.refs.has(acquired.leaseRef), true);
  assert.equal(fake.requests.filter((r) => r.method === 'DELETE').length, 0);

  const own = await owner.release(acquired.leaseRef);
  assert.equal(own.released, true);
  assert.equal(own.alreadyReleased, false);
  assert.equal(fake.refs.has(acquired.leaseRef), false);
  const again = await owner.release(acquired.leaseRef);
  assert.equal(again.released, true);
  assert.equal(again.alreadyReleased, true);
  assert.equal(fake.requests.filter((r) => r.method === 'DELETE').length, 1);
});

test('release rejects an invalid lease ref before any GitHub call', async () => {
  const fake = createFakeGitHub();
  const clock = createVirtualClock(IN_BUCKET);
  const admission = makeAdmission(fake, clock);
  await assert.rejects(admission.release('refs/heads/ci-admission/heavy-not-a-bucket'), (error) => error instanceof AdmissionError && error.code === 'invalid-lease-ref');
  assert.equal(fake.requests.length, 0);
});

// ---------------------------------------------------------------------------
// C. Capacity gate: pure classifier + CLI
// ---------------------------------------------------------------------------

const NOW = Date.parse('2026-12-23T12:00:00.000Z');

function capSnapshot(overrides = {}) {
  return {
    checkedAt: new Date(NOW).toISOString(),
    repos: [
      { repo: 'example/shared-a', queued: 1, in_progress: 1 },
      { repo: 'example/priority', priority: true, queued: 0, in_progress: 0 },
      { repo: 'example/shared-b', queued: 1, in_progress: 0 },
    ],
    ...overrides,
  };
}

test('capacity gate: allow only when metadata is known, fresh and below thresholds', () => {
  const decision = evaluateCapacity(capSnapshot(), { now: NOW });
  assert.equal(decision.decision, 'allow');
  assert.equal(decision.reason, 'ok');
  assert.deepEqual(decision.totals, { repos: 3, queued: 2, inProgress: 1, active: 3 });
  assert.equal(decision.thresholds.maxJobs, CAPACITY_DEFAULTS.maxJobs);
  assert.equal(decision.thresholds.maxInProgress, CAPACITY_DEFAULTS.maxInProgress);
  assert.equal(decision.checkedAt, new Date(NOW).toISOString());
  assert.equal(decision.evaluatedAt, new Date(NOW).toISOString());
});

test('capacity gate: missing/malformed/empty/unknown/stale snapshots defer', () => {
  const cases = [
    [undefined, 'snapshot-missing'],
    [null, 'snapshot-missing'],
    [{}, 'snapshot-malformed'],
    [{ checkedAt: 'not-a-date', repos: [] }, 'snapshot-malformed'],
    [capSnapshot({ repos: [] }), 'snapshot-empty'],
    [capSnapshot({ repos: null }), 'snapshot-malformed'],
    [capSnapshot({ repos: 'nope' }), 'snapshot-malformed'],
    [capSnapshot({ unknown: true }), 'snapshot-unknown'],
    [capSnapshot({ checkedAt: new Date(NOW - CAPACITY_DEFAULTS.maxSnapshotAgeMs - 1).toISOString() }), 'snapshot-stale'],
    [capSnapshot({ checkedAt: new Date(NOW + 10 * 60_000).toISOString() }), 'snapshot-clock-skew'],
    [capSnapshot({ repos: [{ repo: 'example/a', queued: -1, in_progress: 0 }] }), 'snapshot-malformed'],
    [capSnapshot({ repos: [{ repo: 'example/a', known: false }] }), 'repo-status-unknown'],
    [capSnapshot({ repos: [{ repo: 'not-a-repo', queued: 1, in_progress: 1 }] }), 'snapshot-malformed'],
    [capSnapshot({ repos: [{ repo: 'example/a', queued: 1, in_progress: 1 }, { repo: 'example/a', queued: 0, in_progress: 0 }] }), 'snapshot-malformed'],
    [capSnapshot({ repos: [{ repo: 'example/a', queued: 1, in_progress: 1, priority: 'yes' }] }), 'snapshot-malformed'],
  ];
  for (const [input, reason] of cases) {
    const decision = evaluateCapacity(input, { now: NOW });
    assert.equal(decision.decision, 'defer', `expected defer for ${reason}`);
    assert.equal(decision.reason, reason);
  }
});

test('capacity gate: a priority repository that is busy or unknown always defers', () => {
  const priorityBusyRunning = capSnapshot({ repos: [
    { repo: 'example/shared', queued: 0, in_progress: 0 },
    { repo: 'example/priority', priority: true, queued: 0, in_progress: 1 },
  ] });
  assert.equal(evaluateCapacity(priorityBusyRunning, { now: NOW }).reason, 'priority-repo-busy');
  const priorityBusyQueued = capSnapshot({ repos: [
    { repo: 'example/priority', priority: true, queued: 2, in_progress: 0 },
  ] });
  assert.equal(evaluateCapacity(priorityBusyQueued, { now: NOW }).reason, 'priority-repo-busy');
  const priorityUnknown = capSnapshot({ repos: [
    { repo: 'example/shared', queued: 0, in_progress: 0 },
    { repo: 'example/priority', priority: true, known: false, queued: null, in_progress: null },
  ] });
  const unknownDecision = evaluateCapacity(priorityUnknown, { now: NOW });
  assert.equal(unknownDecision.decision, 'defer');
  assert.equal(unknownDecision.reason, 'priority-repo-unknown');
});

test('capacity gate: tight shared capacity defers at configurable thresholds (threshold itself defers)', () => {
  const atTotal = capSnapshot({ repos: [
    { repo: 'example/a', queued: 3, in_progress: 3 },
    { repo: 'example/b', queued: 2, in_progress: 0 },
  ] });
  assert.equal(evaluateCapacity(atTotal, { now: NOW }).reason, 'capacity-tight-total');
  assert.equal(evaluateCapacity(atTotal, { now: NOW, maxJobs: 9 }).decision, 'allow');
  assert.equal(evaluateCapacity(capSnapshot(), { now: NOW, maxJobs: 3 }).reason, 'capacity-tight-total');

  const atRunning = capSnapshot({ repos: [{ repo: 'example/a', queued: 0, in_progress: 4 }] });
  assert.equal(evaluateCapacity(atRunning, { now: NOW }).reason, 'capacity-tight-running');
  assert.equal(evaluateCapacity(atRunning, { now: NOW, maxInProgress: 5 }).decision, 'allow');
  const slightlyOld = capSnapshot({ checkedAt: new Date(NOW - 10).toISOString() });
  assert.equal(evaluateCapacity(slightlyOld, { now: NOW, maxSnapshotAgeMs: 1 }).reason, 'snapshot-stale');
});

test('capacity-gate CLI: exit 0 allow, exit 2 defer for busy/missing/malformed snapshots; no network source', () => {
  const dir = tempDir('shall-gate-cli-');
  try {
    const gate = path.join(ROOT, 'scripts/ci/capacity-gate.mjs');
    const now = new Date(NOW).toISOString();
    const allowPath = path.join(dir, 'allow.json');
    writeFileSync(allowPath, JSON.stringify(capSnapshot()));
    const allow = spawnSync(process.execPath, [gate, '--snapshot', allowPath, '--now', now], { encoding: 'utf8' });
    assert.equal(allow.status, 0);
    assert.equal(JSON.parse(allow.stdout).decision, 'allow');

    const busyPath = path.join(dir, 'busy.json');
    writeFileSync(busyPath, JSON.stringify(capSnapshot({ repos: [{ repo: 'example/priority', priority: true, queued: 1, in_progress: 0 }] })));
    const busy = spawnSync(process.execPath, [gate, '--snapshot', busyPath, '--now', now], { encoding: 'utf8' });
    assert.equal(busy.status, 2);
    assert.equal(JSON.parse(busy.stdout).reason, 'priority-repo-busy');

    const missing = spawnSync(process.execPath, [gate, '--snapshot', path.join(dir, 'missing.json'), '--now', now], { encoding: 'utf8' });
    assert.equal(missing.status, 2);
    assert.equal(JSON.parse(missing.stdout).reason, 'snapshot-missing');

    const malformedPath = path.join(dir, 'malformed.json');
    writeFileSync(malformedPath, '{ not json');
    const malformed = spawnSync(process.execPath, [gate, '--snapshot', malformedPath, '--now', now], { encoding: 'utf8' });
    assert.equal(malformed.status, 2);
    assert.equal(JSON.parse(malformed.stdout).reason, 'snapshot-malformed');

    const gateSource = read('scripts/ci/capacity-gate.mjs');
    assert.doesNotMatch(gateSource, /\bfetch\s*\(/);
    assert.doesNotMatch(gateSource, /from 'node:https?'|require\('https?'\)/);
    assert.doesNotMatch(gateSource, /read-capacity-metadata/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// D. Read-only capacity metadata collector
// ---------------------------------------------------------------------------

test('capacity collector: pure snapshot builder and injectable GET-only collection', async () => {
  const built = buildCapacitySnapshot({
    checkedAt: new Date(NOW).toISOString(),
    entries: [
      { repo: 'example/a', priority: true, in_progress: 2, queued: 3, known: true },
      { repo: 'example/b', known: false, error: 'http-403' },
    ],
  });
  assert.equal(built.repos[0].known, true);
  assert.equal(built.repos[0].priority, true);
  assert.equal(built.repos[0].in_progress, 2);
  assert.equal(built.repos[1].known, false);
  assert.equal(built.repos[1].queued, null);
  assert.equal(built.complete, false);
  assert.equal(evaluateCapacity(built, { now: NOW }).decision, 'defer');

  const calls = [];
  const counts = { in_progress: 2, queued: 1, requested: 0, waiting: 0, pending: 1 };
  const request = async ({ method, url }) => {
    calls.push({ method, url });
    assert.equal(method, 'GET', 'collector must only issue GET');
    const status = new URL(url).searchParams.get('status');
    return { status: 200, data: { total_count: counts[status] ?? 0 } };
  };
  const snapshot = await collectCapacitySnapshot({ repos: [{ repo: 'example/a' }], token: 't', request, now: NOW });
  assert.equal(snapshot.repos[0].known, true);
  assert.equal(snapshot.repos[0].priority, false);
  assert.equal(snapshot.repos[0].in_progress, 2);
  assert.equal(snapshot.repos[0].queued, 2, 'queued = queued + requested + waiting + pending');
  assert.equal(snapshot.repos[0].error, undefined);
  assert.ok(calls.length >= 5);
  assert.ok(calls.every((call) => call.method === 'GET' && call.url.includes('/actions/runs?status=')));
  assert.ok(calls.every((call) => call.url.startsWith('https://api.github.com/repos/example/a/actions/runs?')));
  assert.equal(evaluateCapacity(snapshot, { now: NOW }).decision, 'allow');

  // A failed repo is unknown with a redacted error; response body never leaks.
  const secretBody = 'PRIVATE-CONTENT-SHOULD-NOT-LEAK';
  const failing = async () => ({ status: 403, data: { message: secretBody } });
  const failedSnapshot = await collectCapacitySnapshot({ repos: [{ repo: 'example/a', priority: true }], token: 't', request: failing, now: NOW });
  const failedText = JSON.stringify(failedSnapshot);
  assert.equal(failedSnapshot.repos[0].known, false);
  assert.equal(failedSnapshot.repos[0].error, 'http-403');
  assert.ok(!failedText.includes(secretBody));
  assert.equal(evaluateCapacity(failedSnapshot, { now: NOW }).reason, 'priority-repo-unknown');
  assert.equal(evaluateCapacity(failedSnapshot, { now: NOW }).decision, 'defer');

  // Missing token: unknown snapshot, zero requests.
  let called = 0;
  const noToken = await collectCapacitySnapshot({
    repos: [{ repo: 'example/a' }], token: '', now: NOW,
    request: async () => { called += 1; return { status: 200, data: { total_count: 0 } }; },
  });
  assert.equal(called, 0);
  assert.equal(noToken.unknown, true);
  assert.equal(noToken.reason, 'missing-token');
  assert.equal(evaluateCapacity(noToken, { now: NOW }).decision, 'defer');
});

test('capacity collector: local config/env parsing is generic (no repository names hardcoded)', () => {
  const fromEnv = resolveConfiguredRepos({ env: {
    SHALL_CAPACITY_REPOS: 'example/a,example/b',
    SHALL_CAPACITY_PRIORITY_REPOS: 'example/b',
  } });
  assert.deepEqual(fromEnv.repos, [
    { repo: 'example/a', priority: false },
    { repo: 'example/b', priority: true },
  ]);
  assert.equal(fromEnv.source, 'env');

  const fromJson = resolveConfiguredRepos({ env: { SHALL_CAPACITY_REPOS: '[{"repo":"example/c","priority":true},"example/d"]' } });
  assert.deepEqual(fromJson.repos, [
    { repo: 'example/c', priority: true },
    { repo: 'example/d', priority: false },
  ]);

  const missing = resolveConfiguredRepos({ env: {}, configPath: path.join(tmpdir(), 'shall-no-such-capacity-config.json') });
  assert.equal(missing.source, 'none');
  assert.deepEqual(missing.repos, []);
  assert.equal(missing.error, null);

  const invalid = resolveConfiguredRepos({ env: { SHALL_CAPACITY_REPOS: 'not-a-repo' } });
  assert.equal(invalid.error, 'invalid-env-repos');
  assert.deepEqual(invalid.repos, []);

  const dir = tempDir('shall-cap-config-');
  try {
    const configPath = path.join(dir, 'config.json');
    writeFileSync(configPath, JSON.stringify({ repos: ['example/x', { repo: 'example/y', priority: true }] }));
    const fromFile = resolveConfiguredRepos({ env: {}, configPath });
    assert.equal(fromFile.source, 'config');
    assert.deepEqual(fromFile.repos, [
      { repo: 'example/x', priority: false },
      { repo: 'example/y', priority: true },
    ]);
    const collectorSource = read('scripts/ci/read-capacity-metadata.mjs');
    const gateSource = read('scripts/ci/capacity-gate.mjs');
    assert.doesNotMatch(collectorSource + gateSource, /example\//);
    assert.doesNotMatch(collectorSource, /POST|PATCH|DELETE/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('capacity metadata CLI: missing config -> unknown snapshot -> gate defers with exit 2', () => {
  const dir = tempDir('shall-collector-cli-');
  try {
    const out = path.join(dir, 'snapshot.json');
    const now = new Date(NOW).toISOString();
    const collector = spawnSync(process.execPath, [
      path.join(ROOT, 'scripts/ci/read-capacity-metadata.mjs'),
      '--config', path.join(dir, 'no-config.json'), '--out', out, '--now', now,
    ], { encoding: 'utf8', env: { ...process.env, SHALL_CAPACITY_REPOS: '', SHALL_CAPACITY_CONFIG: '', GITHUB_TOKEN: '', GH_TOKEN: '' } });
    assert.equal(collector.status, 0);
    const snapshot = JSON.parse(readFileSync(out, 'utf8'));
    assert.equal(snapshot.unknown, true);
    assert.equal(snapshot.reason, 'no-capacity-config');
    assert.deepEqual(snapshot.repos, []);
    assert.equal(snapshot.checkedAt, now);
    const printed = JSON.parse(collector.stdout);
    assert.deepEqual(printed, snapshot);

    const gate = spawnSync(process.execPath, [
      path.join(ROOT, 'scripts/ci/capacity-gate.mjs'), '--snapshot', out, '--now', now,
    ], { encoding: 'utf8' });
    assert.equal(gate.status, 2);
    const decision = JSON.parse(gate.stdout);
    assert.equal(decision.decision, 'defer');
    assert.equal(decision.reason, 'snapshot-unknown');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// E. PR train coordinator: pure policy + local CLI with a fake gh
// ---------------------------------------------------------------------------

const TRAIN_NOW = Date.parse('2026-12-23T12:00:00.000Z');
const HEAD = 'a'.repeat(40);
const MERGE = 'm'.repeat(40);

function trainEntry(id, overrides = {}) {
  return {
    id,
    kind: 'source',
    area: 'help-search',
    topic: 'help search hardening',
    risk: 'medium',
    files: [`packages/help/src/${id.toLowerCase()}.js`],
    ...overrides,
  };
}

function validEntries() {
  return [
    trainEntry('SRC-1', { kind: 'source', files: ['packages/help/src/a.js'] }),
    trainEntry('SRC-2', { kind: 'source', files: ['packages/help/src/b.js'] }),
    trainEntry('CI-1', { kind: 'ci', files: ['.github/workflows/ci.yml'] }),
    trainEntry('TEST-1', { kind: 'test', files: ['apps/local-runtime/test/a.test.js'] }),
    trainEntry('REPORT-1', { kind: 'report', files: ['docs/implementation/workstreams/help.md'] }),
    trainEntry('DOCS-1', { kind: 'docs', files: ['docs/guide/help.md'] }),
  ];
}

function validManifest(overrides = {}) {
  return { id: 'train-test-1', area: 'help-search', headSha: HEAD, entries: validEntries(), ...overrides };
}

function checksFor(manifest, overrides = {}) {
  const headSha = manifest.headSha || HEAD;
  return {
    headSha,
    checkedAt: new Date(TRAIN_NOW).toISOString(),
    entries: Object.fromEntries(manifest.entries.map((entry) => [entry.id, { status: 'passed', sha: headSha }])),
    ...overrides,
  };
}

function allowSnapshot(now = TRAIN_NOW) {
  return {
    checkedAt: new Date(now).toISOString(),
    repos: [
      { repo: 'example/shared', queued: 0, in_progress: 1 },
      { repo: 'example/priority', priority: true, queued: 0, in_progress: 0 },
    ],
  };
}

function busySnapshot(now = TRAIN_NOW) {
  return {
    checkedAt: new Date(now).toISOString(),
    repos: [
      { repo: 'example/shared', queued: 0, in_progress: 0 },
      { repo: 'example/priority', priority: true, queued: 1, in_progress: 0 },
    ],
  };
}

function greenMainRun(overrides = {}) {
  return {
    id: 9001,
    name: 'ci',
    status: 'completed',
    conclusion: 'success',
    event: 'push',
    head_branch: 'main',
    head_sha: MERGE,
    ...overrides,
  };
}

function trainPlan(overrides = {}) {
  const manifest = overrides.manifest ?? validManifest();
  const has = (key) => Object.prototype.hasOwnProperty.call(overrides, key);
  return evaluateTrain({
    manifest,
    checks: has('checks') ? overrides.checks : checksFor(manifest),
    capacity: has('capacity') ? overrides.capacity : allowSnapshot(overrides.now ?? TRAIN_NOW),
    state: has('state') ? overrides.state : initialTrainState(),
    now: overrides.now ?? TRAIN_NOW,
    options: overrides.options,
  });
}

function writeTrainFiles(dir, { manifest, checks, snapshot, now = TRAIN_NOW }) {
  const files = {};
  files.manifest = path.join(dir, 'manifest.json');
  writeFileSync(files.manifest, JSON.stringify(manifest));
  files.checks = path.join(dir, 'checks.json');
  writeFileSync(files.checks, JSON.stringify(checks));
  files.snapshot = path.join(dir, 'snapshot.json');
  writeFileSync(files.snapshot, JSON.stringify(snapshot));
  files.state = path.join(dir, 'state.json');
  files.now = new Date(now).toISOString();
  return files;
}

function runTrain(args, env = {}) {
  return spawnSync(process.execPath, [path.join(ROOT, 'scripts/ci/pr-train.mjs'), ...args], {
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
}

test('train manifest: 5–10 entries, one area, isolated high-risk, no evidence-only trains, source bundles report/r01', () => {
  const valid = validateManifest(validManifest());
  assert.equal(valid.ok, true, JSON.stringify(valid.errors));
  assert.equal(valid.area, 'help-search');
  assert.equal(valid.entries.length, 6);

  const five = validateManifest(validManifest({ entries: validEntries().slice(0, 5) }));
  assert.equal(five.ok, true, JSON.stringify(five.errors));

  const tenManifest = validManifest({
    entries: [
      ...validEntries(),
      trainEntry('SRC-3', { files: ['packages/help/src/c.js'] }),
      trainEntry('SRC-4', { files: ['packages/help/src/d.js'] }),
      trainEntry('TEST-2', { kind: 'test', files: ['apps/local-runtime/test/b.test.js'] }),
      trainEntry('DOCS-2', { kind: 'docs', files: ['docs/guide/help-2.md'] }),
    ],
  });
  assert.equal(validateManifest(tenManifest).ok, true, JSON.stringify(validateManifest(tenManifest).errors));

  const small = validateManifest(validManifest({ entries: validEntries().slice(0, 4) }));
  assert.ok(small.errors.some((error) => error.code === 'batch-too-small'));
  const big = validateManifest(validManifest({ entries: [...tenManifest.entries, trainEntry('EXTRA-1', { kind: 'docs', files: ['docs/guide/x.md'] })] }));
  assert.ok(big.errors.some((error) => error.code === 'batch-too-large'));

  const mixedEntries = validEntries();
  mixedEntries[2] = { ...mixedEntries[2], area: 'billing' };
  const mixed = validateManifest(validManifest({ entries: mixedEntries }));
  assert.ok(mixed.errors.some((error) => error.code === 'unrelated-areas'));

  const highMixedEntries = validEntries();
  highMixedEntries[0] = { ...highMixedEntries[0], risk: 'high' };
  const highMixed = validateManifest(validManifest({ entries: highMixedEntries }));
  assert.ok(highMixed.errors.some((error) => error.code === 'high-risk-mixed'));
  assert.equal(trainPlan({ manifest: validManifest({ entries: highMixedEntries }) }).decision, 'defer');

  const allHigh = validEntries().map((entry) => ({ ...entry, risk: 'high' }));
  assert.equal(validateManifest(validManifest({ entries: allHigh })).ok, true, 'high-risk-only trains in one area are accepted');

  const evidenceOnly = ['EV-1', 'EV-2', 'EV-3', 'EV-4', 'EV-5'].map((id, index) => trainEntry(id, {
    kind: ['report', 'r01', 'docs'][index % 3],
    files: [`docs/evidence/${id}.md`],
  }));
  const evidence = validateManifest(validManifest({ entries: evidenceOnly }));
  assert.ok(evidence.errors.some((error) => error.code === 'evidence-only-train'));

  const noReport = validEntries().filter((entry) => entry.kind !== 'report');
  const missingRefresh = validateManifest(validManifest({ entries: noReport }));
  assert.ok(missingRefresh.errors.some((error) => error.code === 'source-missing-report-refresh'));
  noReport.push(trainEntry('R01-1', { kind: 'r01', files: ['reports/r01.json'] }));
  assert.equal(validateManifest(validManifest({ entries: noReport })).ok, true, 'r01 also satisfies the refresh bundle');

  const badFiles = validEntries();
  badFiles[0] = { ...badFiles[0], files: ['../escape.js'] };
  assert.ok(validateManifest(validManifest({ entries: badFiles })).errors.some((error) => error.code === 'invalid-files'));
  const badKind = validEntries();
  badKind[0] = { ...badKind[0], kind: 'mystery' };
  assert.ok(validateManifest(validManifest({ entries: badKind })).errors.some((error) => error.code === 'invalid-kind'));
  const dupe = validEntries();
  dupe[1] = { ...dupe[1], id: dupe[0].id };
  assert.ok(validateManifest(validManifest({ entries: dupe })).errors.some((error) => error.code === 'duplicate-entry-id'));
  const missingField = validEntries();
  delete missingField[0].topic;
  assert.ok(validateManifest(validManifest({ entries: missingField })).errors.some((error) => error.code === 'invalid-topic'));
});

test('train checks: every entry needs a passed, current local check at the same head', () => {
  const manifest = validManifest();
  const checks = checksFor(manifest);
  const evaluate = (candidate, now = TRAIN_NOW) => evaluateTrain({
    manifest, checks: candidate, capacity: allowSnapshot(now), state: initialTrainState(), now,
  });
  assert.equal(evaluate(checks).decision, 'allow');

  const none = evaluate(undefined);
  assert.equal(none.decision, 'defer');
  assert.ok(none.checks.errors.some((error) => error.code === 'checks-missing'));

  const stale = { ...checks, checkedAt: new Date(TRAIN_NOW - TRAIN_DEFAULTS.maxLocalCheckAgeMs - 1000).toISOString() };
  assert.ok(evaluate(stale).checks.errors.some((error) => error.code === 'checks-stale'));
  const missing = { ...checks, entries: { ...checks.entries } };
  delete missing.entries['SRC-1'];
  const missingResult = evaluate(missing);
  assert.ok(missingResult.checks.errors.some((error) => error.code === 'checks-missing-entry' && error.entryId === 'SRC-1'));
  const notPassed = { ...checks, entries: { ...checks.entries, 'CI-1': { status: 'failed' } } };
  assert.ok(evaluate(notPassed).checks.errors.some((error) => error.code === 'checks-not-passed'));
  const wrongHead = { ...checks, headSha: 'b'.repeat(40) };
  assert.ok(evaluate(wrongHead).checks.errors.some((error) => error.code === 'checks-stale-head'));
  const wrongRecord = { ...checks, entries: { ...checks.entries, 'SRC-2': { status: 'passed', sha: 'c'.repeat(40) } } };
  assert.ok(evaluate(wrongRecord).checks.errors.some((error) => error.code === 'checks-sha-mismatch'));
  const pending = { ...checks, entries: { ...checks.entries, 'SRC-2': { status: 'pending', sha: HEAD } } };
  assert.ok(evaluate(pending).checks.errors.some((error) => error.code === 'checks-not-passed'));
  for (const bad of [stale, missing, notPassed, wrongHead, wrongRecord, pending]) {
    assert.equal(evaluate(bad).decision, 'defer');
  }
});

test('train state: one open train, rolling hour for NEW trains, updates to the open train allowed within the hour', () => {
  const manifest = validManifest();
  const opened = applyRecordOpen(initialTrainState(), { manifest, trainId: 'train-test-1', now: TRAIN_NOW, pr: { number: 7 } });
  assert.equal(opened.ok, true);
  assert.equal(opened.state.lastOpenedAt, new Date(TRAIN_NOW).toISOString());
  assert.equal(opened.state.openTrain.id, 'train-test-1');
  const same = trainPlan({ state: opened.state });
  assert.equal(same.decision, 'allow');
  assert.equal(same.mode, 'update');

  const otherManifest = { ...manifest, id: 'train-test-2' };
  const otherPlan = (state, now) => evaluateTrain({
    manifest: otherManifest, checks: checksFor(otherManifest), capacity: allowSnapshot(now), state, now,
  });
  const blocked = otherPlan(opened.state, TRAIN_NOW + 60_000);
  assert.equal(blocked.decision, 'defer');
  assert.ok(blocked.reasons.includes('train-already-open'));

  const merged = applyRecordMerged(opened.state, { trainId: 'train-test-1', now: TRAIN_NOW + 60_000, mainRun: greenMainRun(), mergeSha: MERGE });
  assert.equal(merged.ok, true);
  assert.equal(merged.state.openTrain, null);
  const tooEarly = otherPlan(merged.state, TRAIN_NOW + 3_600_000 - 1);
  assert.equal(tooEarly.decision, 'defer');
  assert.ok(tooEarly.reasons.includes('hourly-limit'));
  const onTime = otherPlan(merged.state, TRAIN_NOW + 3_600_000);
  assert.equal(onTime.decision, 'allow', 'a new train is allowed after exactly 3600s');
  assert.equal(onTime.mode, 'new');

  // Updating the open train later than the hour is allowed and must not move lastOpenedAt.
  const updatedManifest = validManifest({ entries: validEntries().slice(0, 5) });
  const updated = applyRecordUpdate(opened.state, { manifest: updatedManifest, now: TRAIN_NOW + 2 * 3_600_000 });
  assert.equal(updated.ok, true);
  assert.equal(updated.state.openTrain.entryCount, 5);
  assert.equal(updated.state.lastOpenedAt, opened.state.lastOpenedAt);
  assert.equal(updated.state.openTrain.openedAt, opened.state.openTrain.openedAt);
  const updatePlan = trainPlan({ manifest: updatedManifest, state: opened.state, now: TRAIN_NOW + 3_600_000 });
  assert.equal(updatePlan.decision, 'allow');
  assert.equal(updatePlan.mode, 'update');

  // record-open for a different train inside the hour is rejected without changing state.
  const second = applyRecordOpen({ ...opened.state, openTrain: null }, { manifest: otherManifest, trainId: 'train-test-2', now: TRAIN_NOW + 1_800_000 });
  assert.equal(second.ok, false);
  assert.ok(second.errors.some((error) => error.code === 'hourly-limit'));
  const wrongUpdate = applyRecordUpdate(opened.state, { manifest: otherManifest, now: TRAIN_NOW + 1000 });
  assert.equal(wrongUpdate.ok, false);
  assert.ok(wrongUpdate.errors.some((error) => error.code === 'train-mismatch'));
});

test('train state: merging requires the exact merge sha and a green main ci push run for it; pending/red/missing leaves the train open', () => {
  const manifest = validManifest();
  const opened = applyRecordOpen(initialTrainState(), { manifest, trainId: 'train-test-1', now: TRAIN_NOW }).state;
  const failed = applyRecordMerged(opened, { trainId: 'train-test-1', now: TRAIN_NOW + 1000, mainRun: greenMainRun({ conclusion: 'failure' }), mergeSha: MERGE });
  assert.equal(failed.ok, false);
  assert.ok(failed.errors.some((error) => error.code === 'main-run-not-green'));
  const pending = applyRecordMerged(opened, { trainId: 'train-test-1', now: TRAIN_NOW + 1000, mainRun: greenMainRun({ status: 'in_progress', conclusion: null }), mergeSha: MERGE });
  assert.equal(pending.ok, false);
  const missing = applyRecordMerged(opened, { trainId: 'train-test-1', now: TRAIN_NOW + 1000, mergeSha: MERGE });
  assert.equal(missing.ok, false);
  const noSha = applyRecordMerged(opened, { trainId: 'train-test-1', now: TRAIN_NOW + 1000, mainRun: greenMainRun() });
  assert.equal(noSha.ok, false);
  assert.ok(noSha.errors.some((error) => error.code === 'merge-sha-required'));
  const wrongSha = applyRecordMerged(opened, { trainId: 'train-test-1', now: TRAIN_NOW + 1000, mainRun: greenMainRun(), mergeSha: 'c'.repeat(40) });
  assert.equal(wrongSha.ok, false);
  assert.ok(wrongSha.errors.some((error) => error.code === 'main-run-sha-mismatch'));
  assert.equal(opened.openTrain.id, 'train-test-1');
  assert.equal(opened.lastOpenedAt, new Date(TRAIN_NOW).toISOString());

  const good = applyRecordMerged(opened, { trainId: 'train-test-1', now: TRAIN_NOW + 1000, mainRun: greenMainRun(), mergeSha: MERGE });
  assert.equal(good.ok, true);
  assert.equal(good.state.openTrain, null);
  assert.equal(good.state.lastOpenedAt, opened.lastOpenedAt, 'merge does not reset the hour window');
  assert.equal(good.state.history.find((item) => item.id === 'train-test-1').mergedAt, new Date(TRAIN_NOW + 1000).toISOString());
  const repeat = applyRecordMerged(good.state, { trainId: 'train-test-1', now: TRAIN_NOW + 2000, mainRun: greenMainRun(), mergeSha: MERGE });
  assert.equal(repeat.ok, true);
  assert.equal(repeat.idempotent, true);
});

test('train capacity gate: busy/tight/missing/malformed/stale snapshots defer; allow requires all inputs valid', () => {
  const allowed = trainPlan();
  assert.equal(allowed.decision, 'allow');
  assert.equal(allowed.capacity.decision, 'allow');

  const busy = trainPlan({ capacity: busySnapshot() });
  assert.equal(busy.decision, 'defer');
  assert.equal(busy.capacity.decision, 'defer');
  assert.ok(busy.reasons.some((reason) => reason.startsWith('capacity:priority-repo-busy')));

  const tight = trainPlan({ capacity: { checkedAt: new Date(TRAIN_NOW).toISOString(), repos: [{ repo: 'example/shared', queued: 5, in_progress: 3 }] } });
  assert.ok(tight.reasons.some((reason) => reason.startsWith('capacity:capacity-tight')));
  assert.equal(tight.decision, 'defer');
  assert.ok(trainPlan({ capacity: undefined }).reasons.includes('capacity:snapshot-missing'));
  assert.ok(trainPlan({ capacity: { checkedAt: 'bad' } }).reasons.includes('capacity:snapshot-malformed'));
  assert.ok(trainPlan({ capacity: { checkedAt: new Date(TRAIN_NOW).toISOString(), repos: [] } }).reasons.includes('capacity:snapshot-empty'));
  const stale = trainPlan({ capacity: { checkedAt: new Date(TRAIN_NOW - 999_999_99).toISOString(), repos: [{ repo: 'example/shared', queued: 0, in_progress: 0 }] } });
  assert.ok(stale.reasons.includes('capacity:snapshot-stale'));

  // Even with capacity allow, missing checks/manifest errors still defer.
  assert.equal(trainPlan({ checks: undefined }).decision, 'defer');
  const badManifest = validManifest({ entries: validEntries().slice(0, 4) });
  assert.equal(trainPlan({ manifest: badManifest, checks: checksFor(badManifest) }).decision, 'defer');
});

test('merge helpers: PR checks and the main run must be green; skipped-only/empty/red/pending fail closed', () => {
  const green = [
    { __typename: 'CheckRun', name: 'ci', status: 'COMPLETED', conclusion: 'SUCCESS' },
    { __typename: 'StatusContext', context: 'security', state: 'SUCCESS' },
    { __typename: 'CheckRun', name: 'docs', status: 'COMPLETED', conclusion: 'SKIPPED' },
  ];
  assert.equal(evaluatePrChecks(green).green, true);
  const pending = evaluatePrChecks([...green, { __typename: 'CheckRun', name: 'extra', status: 'IN_PROGRESS', conclusion: '' }]);
  assert.equal(pending.green, false);
  assert.ok(pending.reasons.includes('pr-checks-pending'));
  const failing = evaluatePrChecks([{ __typename: 'CheckRun', name: 'ci', status: 'COMPLETED', conclusion: 'FAILURE' }]);
  assert.equal(failing.green, false);
  assert.ok(failing.reasons.includes('pr-checks-failed'));
  assert.equal(evaluatePrChecks([]).green, false);
  assert.equal(evaluatePrChecks([{ __typename: 'CheckRun', name: 'ci', status: 'COMPLETED', conclusion: 'SKIPPED' }]).green, false);
  assert.equal(evaluatePrChecks([{ __typename: 'StatusContext', context: 'ci', state: 'PENDING' }]).green, false);

  const run = greenMainRun();
  assert.equal(evaluateMainRun(run, { mergeSha: MERGE }).green, true);
  const mutations = [
    [{ conclusion: 'failure' }, 'main-run-not-green'],
    [{ status: 'in_progress', conclusion: null }, 'main-run-not-completed'],
    [{ head_branch: 'feature/x' }, 'main-run-not-main'],
    [{ event: 'pull_request' }, 'main-run-not-main-push'],
    [{ name: 'security' }, 'main-run-not-ci'],
    [{ head_sha: 'other' }, 'main-run-sha-mismatch'],
  ];
  for (const [patch, reason] of mutations) {
    const verdict = evaluateMainRun({ ...run, ...patch }, { mergeSha: MERGE });
    assert.equal(verdict.green, false);
    assert.ok(verdict.reasons.includes(reason), `expected ${reason}`);
  }
  assert.equal(evaluateMainRun(undefined).green, false);
  const unnamed = evaluateMainRun(run);
  assert.equal(unnamed.green, false, 'no merge sha is never accepted as "any green main run"');
  assert.ok(unnamed.reasons.includes('merge-sha-required'));
});

test('pr-train CLI: plan allow/defer; busy capacity makes publish exit 2 without calling the fake gh or touching state', () => {
  const dir = tempDir('shall-train-cli-');
  try {
    const manifest = validManifest();
    const checks = checksFor(manifest);
    const files = writeTrainFiles(dir, { manifest, checks, snapshot: allowSnapshot() });
    const busy = path.join(dir, 'busy.json');
    writeFileSync(busy, JSON.stringify(busySnapshot()));
    const marker = path.join(dir, 'gh-called');
    const fakeGh = path.join(dir, 'gh');
    writeFileSync(fakeGh, `#!/bin/sh\nprintf '%s\\n' "$@" >> "${marker}"\nexit 97\n`);
    chmodSync(fakeGh, 0o755);

    const allowPlan = runTrain(['plan', '--manifest', files.manifest, '--checks', files.checks, '--capacity', files.snapshot, '--state', files.state, '--now', files.now]);
    assert.equal(allowPlan.status, 0, allowPlan.stderr);
    const allowed = JSON.parse(allowPlan.stdout);
    assert.equal(allowed.decision, 'allow');
    assert.equal(allowed.action, 'plan');
    assert.equal(allowed.trainId, 'train-test-1');

    const busyPlan = runTrain(['plan', '--manifest', files.manifest, '--checks', files.checks, '--capacity', busy, '--state', files.state, '--now', files.now]);
    assert.equal(busyPlan.status, 2);
    const deferred = JSON.parse(busyPlan.stdout);
    assert.equal(deferred.decision, 'defer');
    assert.equal(deferred.capacity.reason, 'priority-repo-busy');

    const busyPublish = runTrain([
      'publish', '--manifest', files.manifest, '--checks', files.checks, '--capacity', busy,
      '--state', files.state, '--now', files.now, '--branch', 'train/help-search',
    ], { SHALL_PR_TRAIN_GH_BIN: fakeGh });
    assert.equal(busyPublish.status, 2);
    assert.equal(JSON.parse(busyPublish.stdout).decision, 'defer');
    assert.equal(existsSync(marker), false, 'deferred publish must not call gh');
    assert.equal(existsSync(files.state), false, 'deferred publish must not write state');

    const missingCapacity = runTrain(['plan', '--manifest', files.manifest, '--checks', files.checks, '--capacity', path.join(dir, 'none.json'), '--state', files.state, '--now', files.now]);
    assert.equal(missingCapacity.status, 2);
    assert.ok(JSON.parse(missingCapacity.stdout).reasons.includes('capacity:snapshot-missing'));

    // Failed local validation does not consume the rolling hour and writes no state.
    const badChecks = path.join(dir, 'bad-checks.json');
    writeFileSync(badChecks, JSON.stringify({ ...checks, entries: { ...checks.entries, 'SRC-1': { status: 'failed', sha: HEAD } } }));
    const invalidPlan = runTrain(['plan', '--manifest', files.manifest, '--checks', badChecks, '--capacity', files.snapshot, '--state', files.state, '--now', files.now]);
    assert.equal(invalidPlan.status, 2);
    assert.equal(existsSync(files.state), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('pr-train CLI: publish is gated, records the open train after a successful fake gh create, then updates/merges locally', () => {
  const dir = tempDir('shall-train-publish-');
  try {
    const manifest = validManifest();
    const checks = checksFor(manifest);
    const files = writeTrainFiles(dir, { manifest, checks, snapshot: allowSnapshot() });
    const marker = path.join(dir, 'gh-args');
    const fakeGh = path.join(dir, 'gh');
    writeFileSync(fakeGh, `#!/bin/sh\nprintf '%s\\n' "$@" >> "${marker}"\nif [ "$1" = "pr" ] && [ "$2" = "create" ]; then\n  echo "https://github.com/example/repo/pull/42"\n  exit 0\nfi\nexit 97\n`);
    chmodSync(fakeGh, 0o755);
    const baseArgs = ['--manifest', files.manifest, '--checks', files.checks, '--capacity', files.snapshot, '--state', files.state, '--now', files.now];

    const dry = runTrain(['publish', ...baseArgs, '--branch', 'train/help-search', '--dry-run'], { SHALL_PR_TRAIN_GH_BIN: fakeGh });
    assert.equal(dry.status, 0, dry.stderr);
    assert.equal(JSON.parse(dry.stdout).dryRun, true);
    assert.equal(existsSync(marker), false, 'dry-run must not call gh');
    assert.equal(existsSync(files.state), false, 'dry-run must not write state');

    const published = runTrain(['publish', ...baseArgs, '--branch', 'train/help-search', '--title', 'Help search train'], { SHALL_PR_TRAIN_GH_BIN: fakeGh });
    assert.equal(published.status, 0, published.stderr);
    const publishedJson = JSON.parse(published.stdout);
    assert.equal(publishedJson.decision, 'allow');
    assert.equal(publishedJson.prNumber, 42);
    assert.equal(publishedJson.state.openTrain.prNumber, 42);
    assert.equal(publishedJson.state.openTrain.branch, 'train/help-search');
    assert.equal(publishedJson.state.lastOpenedAt, files.now);
    const ghArgs = readFileSync(marker, 'utf8').split('\n');
    assert.equal(ghArgs[0], 'pr');
    assert.equal(ghArgs[1], 'create');
    assert.ok(ghArgs.includes('--base') && ghArgs.includes('--head') && ghArgs.includes('train/help-search'));
    assert.ok(!ghArgs.includes('push'), 'the coordinator never issues a push (no direct push to main)');

    // Publishing the already-open train again is refused (must use the update path) without another gh call.
    const again = runTrain(['publish', ...baseArgs, '--branch', 'train/help-search'], { SHALL_PR_TRAIN_GH_BIN: fakeGh });
    assert.equal(again.status, 2);
    assert.equal(JSON.parse(again.stdout).reasons.includes('train-already-open-use-update'), true);

    // A different train inside the hour defers (one open train + hourly limit).
    const manifest2 = { ...manifest, id: 'train-test-2' };
    writeFileSync(path.join(dir, 'manifest2.json'), JSON.stringify(manifest2));
    const laterNow = new Date(TRAIN_NOW + 10 * 60_000).toISOString();
    const laterSnapshot = path.join(dir, 'snapshot-later.json');
    writeFileSync(laterSnapshot, JSON.stringify(allowSnapshot(TRAIN_NOW + 10 * 60_000)));
    const secondPlan = runTrain([
      'plan', '--manifest', path.join(dir, 'manifest2.json'), '--checks', files.checks, '--capacity', laterSnapshot,
      '--state', files.state, '--now', laterNow,
    ]);
    assert.equal(secondPlan.status, 2);
    const secondPlanJson = JSON.parse(secondPlan.stdout);
    assert.ok(secondPlanJson.reasons.includes('train-already-open'));

    // Update the open train locally inside the hour: allowed, keeps lastOpenedAt, updates entries/updatedAt.
    const updatedManifest = validManifest({ entries: validEntries().slice(0, 5) });
    writeFileSync(path.join(dir, 'manifest-updated.json'), JSON.stringify(updatedManifest));
    const recordUpdate = runTrain(['record-update', '--manifest', path.join(dir, 'manifest-updated.json'), '--state', files.state, '--now', laterNow]);
    assert.equal(recordUpdate.status, 0, recordUpdate.stderr);
    const updatedState = JSON.parse(recordUpdate.stdout).state;
    assert.equal(updatedState.openTrain.entryCount, 5);
    assert.equal(updatedState.openTrain.updatedAt, laterNow);
    assert.equal(updatedState.lastOpenedAt, files.now);

    // record-merged without a main-run verification is refused and keeps the train open.
    const noRun = runTrain(['record-merged', '--manifest', files.manifest, '--state', files.state, '--now', laterNow]);
    assert.equal(noRun.status, 2);
    assert.equal(JSON.parse(readFileSync(files.state, 'utf8')).openTrain.id, 'train-test-1');
    // Without an explicit merge sha even a green main run is refused.
    const greenRunPath = path.join(dir, 'main-green.json');
    writeFileSync(greenRunPath, JSON.stringify(greenMainRun()));
    const noSha = runTrain(['record-merged', '--manifest', files.manifest, '--state', files.state, '--now', laterNow, '--main-run', greenRunPath]);
    assert.equal(noSha.status, 2);
    assert.ok(JSON.parse(noSha.stdout).reasons.includes('merge-sha-required'));
    assert.equal(JSON.parse(readFileSync(files.state, 'utf8')).openTrain.id, 'train-test-1');
    // A red main run is refused too.
    const redRunPath = path.join(dir, 'main-red.json');
    writeFileSync(redRunPath, JSON.stringify(greenMainRun({ conclusion: 'failure' })));
    const redMerged = runTrain(['record-merged', '--manifest', files.manifest, '--state', files.state, '--now', laterNow, '--main-run', redRunPath, '--merge-sha', MERGE]);
    assert.equal(redMerged.status, 2);
    assert.equal(JSON.parse(readFileSync(files.state, 'utf8')).openTrain.id, 'train-test-1');
    // Green main run closes the train.
    const greenMerged = runTrain(['record-merged', '--manifest', files.manifest, '--state', files.state, '--now', laterNow, '--main-run', greenRunPath, '--merge-sha', MERGE]);
    assert.equal(greenMerged.status, 0, greenMerged.stderr);
    const closed = JSON.parse(readFileSync(files.state, 'utf8'));
    assert.equal(closed.openTrain, null);
    assert.equal(closed.history.find((item) => item.id === 'train-test-1').mergedAt, laterNow);

    const status = runTrain(['status', '--state', files.state]);
    assert.equal(status.status, 0);
    assert.equal(JSON.parse(status.stdout).state.openTrain, null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('pr-train CLI: a new train is deferred inside the rolling hour even after the previous one merged; record-open consumes the hour only on success', () => {
  const dir = tempDir('shall-train-hour-');
  try {
    const manifest = validManifest();
    const checks = checksFor(manifest);
    const files = writeTrainFiles(dir, { manifest, checks, snapshot: allowSnapshot() });
    const mergedState = applyRecordOpen(initialTrainState(), { manifest, trainId: 'train-test-1', now: TRAIN_NOW }).state;
    mergedState.openTrain = null;
    mergedState.history[0].mergedAt = new Date(TRAIN_NOW + 1000).toISOString();
    writeFileSync(files.state, JSON.stringify(mergedState));

    const manifest2 = { ...manifest, id: 'train-test-2' };
    const manifest2Path = path.join(dir, 'manifest2.json');
    writeFileSync(manifest2Path, JSON.stringify(manifest2));
    const checks2 = path.join(dir, 'checks2.json');
    writeFileSync(checks2, JSON.stringify(checksFor(manifest2)));

    const tooEarlyNow = new Date(TRAIN_NOW + 3_599_000).toISOString();
    const snapEarly = path.join(dir, 'snap-early.json');
    writeFileSync(snapEarly, JSON.stringify(allowSnapshot(TRAIN_NOW + 3_599_000)));
    const early = runTrain(['plan', '--manifest', manifest2Path, '--checks', checks2, '--capacity', snapEarly, '--state', files.state, '--now', tooEarlyNow]);
    assert.equal(early.status, 2);
    assert.ok(JSON.parse(early.stdout).reasons.includes('hourly-limit'));

    const onTimeNow = new Date(TRAIN_NOW + 3_600_000).toISOString();
    const snapOnTime = path.join(dir, 'snap-ontime.json');
    writeFileSync(snapOnTime, JSON.stringify(allowSnapshot(TRAIN_NOW + 3_600_000)));
    const onTime = runTrain(['plan', '--manifest', manifest2Path, '--checks', checks2, '--capacity', snapOnTime, '--state', files.state, '--now', onTimeNow]);
    assert.equal(onTime.status, 0, onTime.stdout);
    assert.equal(JSON.parse(onTime.stdout).mode, 'new');

    // A failed record-open (invalid manifest) does not consume the hour or write state.
    const badManifestPath = path.join(dir, 'manifest-bad.json');
    writeFileSync(badManifestPath, JSON.stringify(validManifest({ id: 'train-bad', entries: validEntries().slice(0, 4) })));
    const before = readFileSync(files.state, 'utf8');
    const badRecord = runTrain(['record-open', '--manifest', badManifestPath, '--state', files.state, '--now', onTimeNow]);
    assert.equal(badRecord.status, 2);
    assert.equal(readFileSync(files.state, 'utf8'), before);

    // A valid record-open for the new train succeeds and consumes the hour.
    const recorded = runTrain(['record-open', '--manifest', manifest2Path, '--state', files.state, '--now', onTimeNow, '--pr', '43']);
    assert.equal(recorded.status, 0, recorded.stderr);
    const nextState = JSON.parse(readFileSync(files.state, 'utf8'));
    assert.equal(nextState.openTrain.id, 'train-test-2');
    assert.equal(nextState.lastOpenedAt, onTimeNow);
    assert.equal(nextState.openTrain.prNumber, 43);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('merge gate: deferred capacity makes zero gh calls; pending PR checks block gh pr merge; green PR + main run records the merge', async () => {
  const dir = tempDir('shall-train-merge-');
  try {
    const manifest = validManifest();
    const checks = checksFor(manifest);
    const files = writeTrainFiles(dir, { manifest, checks, snapshot: allowSnapshot() });
    const opened = applyRecordOpen(initialTrainState(), { manifest, trainId: 'train-test-1', now: TRAIN_NOW, pr: { number: 42 } }).state;
    writeFileSync(files.state, JSON.stringify(opened));
    const busyPath = path.join(dir, 'busy.json');
    writeFileSync(busyPath, JSON.stringify(busySnapshot()));
    const common = ['--manifest', files.manifest, '--checks', files.checks, '--state', files.state, '--now', files.now];
    let calls = [];
    const runMerge = async (extra, gh) => {
      const lines = [];
      const code = await runPrTrainCli(['merge', ...common, ...extra], {
        env: {}, cwd: dir,
        gh: async (args) => { calls.push(args.join(' ')); return gh(args); },
        stdout: (line) => lines.push(line), stderr: () => {}, sleep: async () => {},
      });
      return { code, out: JSON.parse(lines.join('')) };
    };

    // Deferred capacity: the gh runner is never called.
    const deferred = await runMerge(['--capacity', busyPath, '--pr', '42'], async () => { throw new Error('gh must not be called when deferred'); });
    assert.equal(deferred.code, 2);
    assert.equal(calls.length, 0);

    const viewBase = { headRefOid: HEAD, state: 'OPEN', mergeable: 'MERGEABLE' };
    // Pending PR check: only the read-only `gh pr view` is made, never `gh pr merge`.
    calls = [];
    const pending = await runMerge(['--capacity', files.snapshot, '--pr', '42'], async (args) => {
      if (args[0] === 'pr' && args[1] === 'view') {
        return { ok: true, status: 0, stdout: JSON.stringify({ ...viewBase, statusCheckRollup: [{ __typename: 'CheckRun', name: 'ci', status: 'IN_PROGRESS', conclusion: '' }] }), stderr: '' };
      }
      throw new Error(`unexpected gh ${args.join(' ')}`);
    });
    assert.equal(pending.code, 2);
    assert.ok(pending.out.reasons.includes('pr-checks-pending'));
    assert.ok(calls.length === 1 && calls[0].startsWith('pr view 42 --json statusCheckRollup'), 'no gh pr merge is called for pending checks');
    assert.equal(JSON.parse(readFileSync(files.state, 'utf8')).openTrain.id, 'train-test-1', 'state stays open after a refused merge');

    // A green PR rollup + green main push run for the merge sha allows the merge and records it.
    calls = [];
    const green = await runMerge(['--capacity', files.snapshot, '--pr', '42', '--wait-seconds', '0', '--poll-seconds', '0'], async (args) => {
      const joined = args.join(' ');
      if (joined.startsWith('pr view 42 --json statusCheckRollup')) {
        return { ok: true, status: 0, stdout: JSON.stringify({ ...viewBase, statusCheckRollup: [{ __typename: 'CheckRun', name: 'ci', status: 'COMPLETED', conclusion: 'SUCCESS' }] }), stderr: '' };
      }
      if (joined === 'pr merge 42 --squash --match-head-commit ' + HEAD) return { ok: true, status: 0, stdout: 'merged', stderr: '' };
      if (joined.startsWith('pr view 42 --json mergeCommit')) return { ok: true, status: 0, stdout: JSON.stringify({ mergeCommit: { oid: MERGE }, state: 'MERGED' }), stderr: '' };
      if (joined.startsWith('run list --branch main --event push ')) {
        return { ok: true, status: 0, stdout: JSON.stringify([
          { databaseId: 9001, headSha: MERGE, status: 'completed', conclusion: 'success', workflowName: 'ci', event: 'push', headBranch: 'main' },
          { databaseId: 9000, headSha: 'c'.repeat(40), status: 'completed', conclusion: 'success', workflowName: 'ci', event: 'push', headBranch: 'main' },
        ]), stderr: '' };
      }
      throw new Error(`unexpected gh ${joined}`);
    });
    assert.equal(green.code, 0, JSON.stringify(green.out));
    assert.ok(calls.includes('pr merge 42 --squash --match-head-commit ' + HEAD), 'merge pins the reviewed head commit');
    const mergedState = JSON.parse(readFileSync(files.state, 'utf8'));
    assert.equal(mergedState.openTrain, null);
    assert.ok(mergedState.lastMergedAt);
    assert.equal(mergedState.history.find((item) => item.id === 'train-test-1').mergedAt, mergedState.lastMergedAt);
    assert.ok(!calls.some((call) => /^push\b|^git push\b/.test(call)), 'merge never issues a direct push to main');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('pr-train: state defaults under the git dir and is not written into tracked paths', async () => {
  const lines = [];
  const code = await runPrTrainCli(['status'], { cwd: ROOT, env: {}, stdout: (line) => lines.push(line), stderr: () => {} });
  assert.equal(code, 0);
  const payload = JSON.parse(lines.join(''));
  assert.equal(payload.state.schema, TRAIN_STATE_SCHEMA);
  assert.ok(payload.statePath.includes(`${path.sep}.git${path.sep}`), 'default state lives in the git dir');
  assert.ok(!payload.statePath.startsWith(path.join(ROOT, 'docs') + path.sep));
  assert.ok(!payload.statePath.startsWith(path.join(ROOT, 'apps') + path.sep));
});
