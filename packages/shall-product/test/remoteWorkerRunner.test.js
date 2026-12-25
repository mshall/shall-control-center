// P0 REMOTE-WORKER-RESILIENCE — local integration tests for the standalone
// remote job runner, driven against a throwaway temp source tree (no SSH).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RUNNER = path.resolve(HERE, '../../../scripts/local/vanthor-remote-job-runner.mjs');
const NODE_BIN = '/usr/local/bin/node';
const EMPTY_SHA = createHash('sha256').update('').digest('hex');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function makeFixture(t, commit = 'a26c2ad258c0018c6a1c99fca828ade510cfb399') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vanthor-rw-runner-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const sourceDir = path.join(root, 'src');
  const evidenceRoot = path.join(root, 'evidence', 'worker-jobs');
  fs.mkdirSync(sourceDir, { recursive: true });
  fs.mkdirSync(evidenceRoot, { recursive: true });
  fs.writeFileSync(path.join(sourceDir, 'SOURCE_COMMIT'), commit);
  return { root, sourceDir, evidenceRoot, commit };
}

function callRunner(request) {
  const run = spawnSync(process.execPath, [RUNNER], { input: `${JSON.stringify(request)}\n`, encoding: 'utf8', timeout: 30000 });
  let parsed = null;
  for (const line of run.stdout.split('\n').map((entry) => entry.trim()).filter(Boolean).reverse()) {
    try { parsed = JSON.parse(line); break; } catch { /* next */ }
  }
  assert.ok(parsed, `runner printed no JSON (status ${run.status}): ${run.stderr.slice(0, 300)}`);
  return parsed;
}

function startRequest(fixture, jobId, overrides = {}) {
  return {
    schema: 'shall.remote-worker.job-request.v1', op: 'start', jobId, commit: fixture.commit,
    idempotencyKey: `${jobId}-key-1`, sourceDir: fixture.sourceDir, evidenceRoot: fixture.evidenceRoot,
    workload: { kind: 'node-test-files', files: ['sample.test.js'], nodeBin: NODE_BIN, timeoutMs: 20000 },
    attempt: 1, ...overrides,
  };
}

function statusRequest(fixture, jobId) {
  return { schema: 'shall.remote-worker.job-request.v1', op: 'status', jobId, commit: fixture.commit, evidenceRoot: fixture.evidenceRoot };
}

async function waitForTerminal(fixture, jobId, timeoutMs = 30000) {
  const until = Date.now() + timeoutMs;
  let observation = null;
  while (Date.now() < until) {
    observation = callRunner(statusRequest(fixture, jobId));
    if (observation.state === 'completed' || observation.state === 'failed') return observation;
    await sleep(50);
  }
  throw new Error(`runner job ${jobId} did not reach a terminal state: ${JSON.stringify(observation)}`);
}

test('runner executes a real test file detached, records evidence and adopts a duplicate start', async (t) => {
  const fixture = makeFixture(t);
  fs.writeFileSync(path.join(fixture.sourceDir, 'sample.test.js'), [
    "import { test } from 'node:test';",
    "import assert from 'node:assert/strict';",
    "test('sample one', () => assert.equal(1 + 1, 2));",
    "test('sample two', () => assert.deepEqual([1, 2], [1, 2]));",
    '',
  ].join('\n'));

  // absent marker
  const absent = callRunner(statusRequest(fixture, 'runner-job-1'));
  assert.equal(absent.ok, true);
  assert.equal(absent.markerFound, false);
  assert.equal(absent.state, 'absent');

  const started = callRunner(startRequest(fixture, 'runner-job-1'));
  assert.equal(started.ok, true);
  assert.equal(started.state, 'running');
  assert.equal(started.commit, fixture.commit);
  assert.ok(Number.isInteger(started.pid) && started.pid > 0);

  const observation = await waitForTerminal(fixture, 'runner-job-1');
  assert.equal(observation.state, 'completed');
  assert.equal(observation.markerFound, true);
  const result = observation.result;
  assert.equal(result.schema, 'shall.remote-worker.result.v1');
  assert.equal(result.jobId, 'runner-job-1');
  assert.equal(result.commit, fixture.commit);
  assert.equal(result.status, 'completed');
  assert.equal(result.exitCode, 0);
  assert.equal(result.timedOut, false);
  assert.equal(result.summary.tests, 2);
  assert.equal(result.summary.pass, 2);
  assert.equal(result.summary.fail, 0);
  assert.equal(result.summary.passed, true);
  assert.equal(result.sourceCommitObserved, fixture.commit);
  assert.equal(result.sourceCommitMatches, true);
  assert.equal(result.device.hostname, os.hostname());
  assert.equal(result.device.arch, os.arch());
  assert.equal(result.device.nodeVersion, process.version);
  assert.equal(result.device.nodeExecPath, process.execPath);
  assert.match(result.device.osVersion, /^\d+/);
  assert.ok(result.durationMs > 0);
  assert.deepEqual(result.config.args, ['--test', '--test-reporter=tap', 'sample.test.js']);
  assert.equal(result.config.cwd, fixture.sourceDir);
  assert.equal(result.config.timeoutMs, 20000);

  const jobDir = path.join(fixture.evidenceRoot, 'runner-job-1');
  const stdout = fs.readFileSync(path.join(jobDir, 'stdout.tap'), 'utf8');
  const stderr = fs.readFileSync(path.join(jobDir, 'stderr.txt'), 'utf8');
  assert.equal(result.logDigests.stdoutSha256, createHash('sha256').update(stdout).digest('hex'));
  assert.equal(result.logDigests.stderrSha256, createHash('sha256').update(stderr).digest('hex'));
  assert.ok(stdout.includes('# pass 2'));
  assert.equal(result.logs.stdoutBytes, Buffer.byteLength(stdout));

  for (const name of ['request.json', 'marker.json', 'result.json', 'stdout.tap', 'stderr.txt', 'attempts.ndjson']) {
    assert.ok(fs.existsSync(path.join(jobDir, name)), `${name} must be written`);
  }
  assert.ok(!fs.existsSync(path.join(jobDir, 'start.lock')), 'the start lock must be released');
  const attempts = fs.readFileSync(path.join(jobDir, 'attempts.ndjson'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  assert.deepEqual(attempts.map((entry) => entry.event), ['started', 'finished']);
  assert.equal(attempts[0].attempt, 1);
  assert.equal(attempts[1].state, 'completed');

  // Duplicate start must adopt the existing result and never spawn another run.
  const duplicate = callRunner(startRequest(fixture, 'runner-job-1'));
  assert.equal(duplicate.ok, true);
  assert.equal(duplicate.state, 'completed');
  assert.equal(duplicate.adopted, true);
  const attemptsAfter = fs.readFileSync(path.join(jobDir, 'attempts.ndjson'), 'utf8').trim().split('\n');
  assert.equal(attemptsAfter.length, 2, 'duplicate start must not append another attempt');

  const marker = JSON.parse(fs.readFileSync(path.join(jobDir, 'marker.json'), 'utf8'));
  assert.equal(marker.schema, 'shall.remote-worker.marker.v1');
  assert.equal(marker.state, 'completed');
  assert.equal(marker.attempt, 1);
  assert.equal(marker.commit, fixture.commit);
});

test('runner rejects traversal, missing source files and unpinned binaries without running anything', (t) => {
  const fixture = makeFixture(t);
  fs.writeFileSync(path.join(fixture.sourceDir, 'sample.test.js'), "import { test } from 'node:test'; test('x', () => {});\n");
  const jobId = 'runner-reject-1';

  const traversal = callRunner(startRequest(fixture, jobId, {
    workload: { kind: 'node-test-files', files: ['../outside.test.js'], nodeBin: NODE_BIN, timeoutMs: 20000 },
  }));
  assert.equal(traversal.ok, false);
  assert.equal(traversal.error.code, 'invalid-request');

  const missing = callRunner(startRequest(fixture, jobId, {
    workload: { kind: 'node-test-files', files: ['missing.test.js'], nodeBin: NODE_BIN, timeoutMs: 20000 },
  }));
  assert.equal(missing.ok, false);
  assert.equal(missing.error.code, 'missing-source-file');

  const badBin = callRunner(startRequest(fixture, jobId, {
    workload: { kind: 'node-test-files', files: ['sample.test.js'], nodeBin: '/bin/sh', timeoutMs: 20000 },
  }));
  assert.equal(badBin.ok, false);
  assert.equal(badBin.error.code, 'invalid-request');

  const badJobId = callRunner(startRequest(fixture, '../escape', {}));
  assert.equal(badJobId.ok, false);
  assert.equal(badJobId.error.code, 'invalid-request');

  const badCommit = callRunner(startRequest(fixture, jobId, { commit: 'not-a-commit' }));
  assert.equal(badCommit.ok, false);

  assert.ok(!fs.existsSync(path.join(fixture.evidenceRoot, jobId)), 'rejected requests must not create evidence dirs');
});

test('runner enforces the timeout and records a failed evidence result', async (t) => {
  const fixture = makeFixture(t);
  fs.writeFileSync(path.join(fixture.sourceDir, 'sample.test.js'), [
    "import { test } from 'node:test';",
    "test('too slow', async () => { await new Promise((resolve) => setTimeout(resolve, 4000)); });",
    '',
  ].join('\n'));

  const started = callRunner(startRequest(fixture, 'runner-timeout-1', {
    workload: { kind: 'node-test-files', files: ['sample.test.js'], nodeBin: NODE_BIN, timeoutMs: 1000 },
  }));
  assert.equal(started.ok, true);
  const observation = await waitForTerminal(fixture, 'runner-timeout-1', 20000);
  assert.equal(observation.state, 'failed');
  assert.equal(observation.result.status, 'failed');
  assert.equal(observation.result.timedOut, true);
  assert.ok(observation.result.failureReasons.some((reason) => reason.includes('timeout')));
  // A failed marker is terminal: a retry must be a controller decision, not an implicit rerun.
  const again = callRunner(startRequest(fixture, 'runner-timeout-1', {
    workload: { kind: 'node-test-files', files: ['sample.test.js'], nodeBin: NODE_BIN, timeoutMs: 1000 }, attempt: 2,
  }));
  assert.equal(again.state, 'failed');
  assert.equal(again.adopted, true);
  void EMPTY_SHA;
});
