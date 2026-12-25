#!/usr/bin/env node
// Vanthor remote job runner — installed as a user-level file on Device B at
//   ~/vanthor/worker/vanthor-remote-job-runner.mjs
// and started by the controller over SSH with a fixed argv and a JSON request
// on stdin. It is standalone (node built-ins only) and reads no credentials.
//
// Protocol (stdin JSON, one JSON line on stdout):
//   { schema: 'shall.remote-worker.job-request.v1', op: 'start', jobId, commit,
//     idempotencyKey, sourceDir, evidenceRoot, workload, attempt }
//   { ...same, op: 'status', jobId, commit, evidenceRoot }
//
// `start` is idempotent per jobId: a completed result.json is adopted, a live
// marker pid is reported running, and only an absent/dead marker starts a new
// detached attempt. Files live under <evidenceRoot>/<jobId>/:
//   request.json marker.json result.json stdout.tap stderr.txt attempts.ndjson

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SELF = fileURLToPath(import.meta.url);
const RUNNER_VERSION = '1.0.0';
const REQUEST_SCHEMA = 'shall.remote-worker.job-request.v1';
const MARKER_SCHEMA = 'shall.remote-worker.marker.v1';
const RESULT_SCHEMA = 'shall.remote-worker.result.v1';
const ATTEMPT_SCHEMA = 'shall.remote-worker.attempt.v1';
const NODE_BIN = '/usr/local/bin/node';
const CHILD_PATH = '/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin';
const JOB_ID_RE = /^[a-z0-9][a-z0-9-]{2,63}$/;
const COMMIT_RE = /^[0-9a-f]{40}$/;
const IDEMPOTENCY_RE = /^[a-z0-9][a-z0-9-]{7,127}$/;
const FILE_RE = /^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*\.test\.js$/;

class RunnerError extends Error {
  constructor(code, message) { super(message); this.name = 'RunnerError'; this.code = code; }
}

const sha256 = (value) => createHash('sha256').update(value).digest('hex');

// A small, explicit environment: never leak a parent test-runner context
// (NODE_TEST_CONTEXT / NODE_OPTIONS) into the workload child.
function childEnvironment() {
  const env = { PATH: CHILD_PATH };
  for (const key of ['HOME', 'TMPDIR', 'TMP', 'TEMP', 'USER', 'LOGNAME', 'LANG', 'LC_ALL', 'SHELL']) {
    if (typeof process.env[key] === 'string' && process.env[key]) env[key] = process.env[key];
  }
  if (!env.HOME) env.HOME = os.homedir();
  if (!env.TMPDIR) env.TMPDIR = os.tmpdir();
  return env;
}

function emit(value, exitCode = 0) {
  process.stdout.write(`${JSON.stringify(value)}\n`);
  process.exitCode = exitCode;
}

function bad(message, code = 'invalid-request') { throw new RunnerError(code, message); }

function atomicWrite(file, body, mode = 0o600) {
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, body, { mode });
  fs.renameSync(tmp, file);
  try { fs.chmodSync(file, mode); } catch { /* best effort */ }
}

function atomicJson(file, value) { atomicWrite(file, `${JSON.stringify(value, null, 2)}\n`); }

function readJson(file) {
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  return JSON.parse(raw);
}

function assertAbsolute(value, name) {
  if (typeof value !== 'string' || !value || value.length > 500 || value.includes('\0') || !path.isAbsolute(value)) bad(`${name} must be an absolute path`);
  const normalized = path.resolve(value);
  if (normalized.split(path.sep).includes('..')) bad(`${name} must not contain traversal`);
  if (normalized === path.sep) bad(`${name} must not be the filesystem root`);
  return normalized;
}

function jobDirFor(request) {
  const root = assertAbsolute(request.evidenceRoot, 'evidenceRoot');
  if (!JOB_ID_RE.test(request.jobId ?? '')) bad('jobId is invalid');
  return path.join(root, request.jobId);
}

function validateStatusRequest(request) {
  if (request.schema !== REQUEST_SCHEMA) bad('request schema mismatch');
  if (typeof request.jobId !== 'string' || !JOB_ID_RE.test(request.jobId)) bad('jobId is invalid');
  if (typeof request.commit !== 'string' || !COMMIT_RE.test(request.commit)) bad('commit must be a 40-hex SHA');
}

function validateStartRequest(request) {
  if (request.schema !== REQUEST_SCHEMA) bad('request schema mismatch');
  validateStatusRequest(request);
  if (typeof request.idempotencyKey !== 'string' || !IDEMPOTENCY_RE.test(request.idempotencyKey)) bad('idempotencyKey is invalid');
  const sourceDir = assertAbsolute(request.sourceDir, 'sourceDir');
  const workload = request.workload;
  if (!workload || typeof workload !== 'object' || Array.isArray(workload)) bad('workload is required');
  if (workload.nodeBin !== NODE_BIN) bad(`workload.nodeBin must be ${NODE_BIN}`);
  if (!Number.isInteger(workload.timeoutMs) || workload.timeoutMs < 1000 || workload.timeoutMs > 900000) bad('workload.timeoutMs is out of range');
  if (!Array.isArray(workload.files) || workload.files.length < 1 || workload.files.length > 20) bad('workload.files must contain 1..20 test files');
  if (!Number.isInteger(request.attempt) || request.attempt < 1 || request.attempt > 50) bad('attempt must be within 1..50');
  const realSource = fs.realpathSync(sourceDir);
  for (const entry of workload.files) {
    if (typeof entry !== 'string' || entry.length > 300 || !FILE_RE.test(entry)) bad(`unsafe workload file path: ${String(entry)}`);
    if (entry.split('/').some((part) => part === '.' || part === '..' || part === '')) bad(`unsafe workload file path: ${entry}`);
    const candidate = path.join(realSource, entry);
    let real;
    try { real = fs.realpathSync(candidate); } catch { bad(`workload file is missing from the synced source: ${entry}`, 'missing-source-file'); }
    if (!real.startsWith(`${realSource}${path.sep}`)) bad(`workload file escapes the source directory: ${entry}`);
    if (!fs.statSync(real).isFile()) bad(`workload path is not a file: ${entry}`);
  }
}

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; }
}

function inspectExisting(jobDir, request) {
  const resultPath = path.join(jobDir, 'result.json');
  const markerPath = path.join(jobDir, 'marker.json');
  let result = null;
  try { result = readJson(resultPath); } catch { result = null; }
  if (result && result.jobId === request.jobId && result.commit === request.commit && (result.status === 'completed' || result.status === 'failed')) {
    return { markerFound: true, state: result.status, result, pidAlive: false };
  }
  let marker = null;
  try { marker = readJson(markerPath); } catch { marker = null; }
  if (!marker) return { markerFound: false, state: 'absent' };
  if (marker.jobId !== request.jobId || marker.commit !== request.commit) throw new RunnerError('marker-mismatch', 'remote marker belongs to a different job/commit');
  if (!['running', 'completed', 'failed'].includes(marker.state)) return { markerFound: false, state: 'absent' };
  if (marker.state === 'completed' || marker.state === 'failed') {
    // A terminal marker without a readable matching result is torn evidence:
    // report it as a dead run so the controller can rerun within its attempt cap.
    return { markerFound: true, state: 'running', pidAlive: false, pid: null, attempt: marker.attempt, evidenceIncomplete: true };
  }
  return {
    markerFound: true, state: 'running', pid: marker.pid ?? null,
    pidAlive: pidAlive(marker.pid), attempt: marker.attempt, startedAt: marker.startedAt,
  };
}

function appendAttempt(jobDir, entry) {
  const line = { schema: ATTEMPT_SCHEMA, ...entry };
  fs.appendFileSync(path.join(jobDir, 'attempts.ndjson'), `${JSON.stringify(line)}\n`, { encoding: 'utf8', mode: 0o600 });
}

function handleStatus(request) {
  validateStatusRequest(request);
  const jobDir = jobDirFor(request);
  if (!fs.existsSync(jobDir)) return emit({ ok: true, markerFound: false, state: 'absent', jobId: request.jobId, commit: request.commit });
  const observation = inspectExisting(jobDir, request);
  return emit({ ok: true, jobId: request.jobId, commit: request.commit, ...observation });
}

function acquireLock(jobDir) {
  const lockPath = path.join(jobDir, 'start.lock');
  for (let tries = 0; tries < 2; tries += 1) {
    try {
      const fd = fs.openSync(lockPath, 'wx', 0o600);
      fs.writeFileSync(fd, `${process.pid}\n`);
      fs.closeSync(fd);
      return lockPath;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      let holder = null;
      try { holder = Number(fs.readFileSync(lockPath, 'utf8').trim()); } catch { holder = null; }
      if (pidAlive(holder)) throw new RunnerError('start-busy', 'another start request currently holds the job lock');
      try { fs.unlinkSync(lockPath); } catch { /* raced */ }
    }
  }
  throw new RunnerError('start-busy', 'could not acquire the job start lock');
}

function handleStart(request) {
  validateStartRequest(request);
  const jobDir = jobDirFor(request);
  fs.mkdirSync(jobDir, { recursive: true, mode: 0o700 });
  const before = inspectExisting(jobDir, request);
  if (before.state === 'completed' || before.state === 'failed') {
    return emit({ ok: true, state: before.state, adopted: true, jobId: request.jobId, commit: request.commit, attempt: before.result?.attempt ?? null });
  }
  if (before.state === 'running' && before.pidAlive === true) {
    return emit({ ok: true, state: 'running', resumed: true, jobId: request.jobId, pid: before.pid, attempt: before.attempt });
  }

  const lockPath = acquireLock(jobDir);
  try {
    // Re-inspect under the lock: another start may have spawned between checks.
    const again = inspectExisting(jobDir, request);
    if (again.state === 'completed' || again.state === 'failed') {
      return emit({ ok: true, state: again.state, adopted: true, jobId: request.jobId, attempt: again.result?.attempt ?? null });
    }
    if (again.state === 'running' && again.pidAlive === true) {
      return emit({ ok: true, state: 'running', resumed: true, jobId: request.jobId, pid: again.pid, attempt: again.attempt });
    }

    const startedAt = new Date().toISOString();
    const normalized = {
      ...request,
      sourceDir: path.resolve(request.sourceDir),
      evidenceRoot: path.resolve(request.evidenceRoot),
      workload: {
        kind: 'node-test-files',
        files: [...new Set(request.workload.files)],
        nodeBin: request.workload.nodeBin,
        timeoutMs: request.workload.timeoutMs,
        ...(request.workload.name ? { name: request.workload.name } : {}),
      },
    };
    atomicJson(path.join(jobDir, 'request.json'), normalized);

    const markerPath = path.join(jobDir, 'marker.json');
    const baseMarker = {
      schema: MARKER_SCHEMA, jobId: request.jobId, idempotencyKey: request.idempotencyKey,
      commit: request.commit, state: 'running', attempt: request.attempt,
      startedAt, updatedAt: startedAt, pid: null,
      runner: { version: RUNNER_VERSION },
    };
    atomicJson(markerPath, baseMarker);

    const child = spawn(process.execPath, [SELF, '--execute', jobDir], {
      cwd: normalized.sourceDir,
      env: childEnvironment(),
      detached: true,
      stdio: 'ignore',
    });
    child.unref();
    appendAttempt(jobDir, { event: 'started', jobId: request.jobId, attempt: request.attempt, at: startedAt, pid: child.pid ?? null });

    // The child may already have written a terminal marker; only fill in a
    // still-running marker without a pid.
    try {
      const current = readJson(markerPath);
      if (current && current.state === 'running' && current.attempt === request.attempt && current.pid == null) {
        atomicJson(markerPath, { ...current, pid: child.pid ?? null, updatedAt: new Date().toISOString() });
      }
    } catch { /* child won the race; its marker is authoritative */ }
    return emit({ ok: true, state: 'running', jobId: request.jobId, commit: request.commit, attempt: request.attempt, pid: child.pid ?? null, startedAt });
  } finally {
    try { fs.unlinkSync(lockPath); } catch { /* best effort */ }
  }
}

function parseTapSummary(tapText) {
  const text = String(tapText ?? '');
  if (!/^\s*(?:TAP version 13|# Subtest:)/mu.test(text)) return null;
  const values = {};
  for (const line of text.split(/\r?\n/u)) {
    const match = /^# (tests|suites|pass|fail|cancelled|skipped|todo|duration_ms) (\d+(?:\.\d+)?)\s*$/u.exec(line.trim());
    if (match) values[match[1]] = Number(match[2]);
  }
  if (values.tests == null || values.pass == null || values.fail == null) return null;
  return {
    tests: values.tests, suites: values.suites ?? 0, pass: values.pass, fail: values.fail,
    cancelled: values.cancelled ?? 0, skipped: values.skipped ?? 0, todo: values.todo ?? 0,
    durationMs: values.duration_ms ?? null,
    passed: values.fail === 0 && (values.cancelled ?? 0) === 0 && values.pass === values.tests && values.tests > 0,
  };
}

function readOsVersion() {
  try {
    const out = spawnSync('/usr/bin/sw_vers', ['-productVersion'], { encoding: 'utf8', timeout: 5000 });
    if (out.status === 0 && out.stdout.trim()) return out.stdout.trim();
  } catch { /* fall through */ }
  return os.release();
}

function runTests(request) {
  return new Promise((resolve) => {
    const args = ['--test', '--test-reporter=tap', ...request.workload.files];
    let child;
    try {
      child = spawn(request.workload.nodeBin, args, {
        cwd: request.sourceDir,
        env: childEnvironment(),
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (error) {
      resolve({ stdout: '', stderr: '', exitCode: null, signal: null, timedOut: false, spawnError: error });
      return;
    }
    const out = []; const err = [];
    let timedOut = false; let killTimer = null; let settled = false;
    const finish = (value) => { if (settled) return; settled = true; clearTimeout(timer); if (killTimer) clearTimeout(killTimer); resolve(value); };
    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill('SIGTERM'); } catch { /* gone */ }
      killTimer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } }, 2000);
      killTimer.unref();
    }, request.workload.timeoutMs);
    child.stdout.on('data', (chunk) => out.push(chunk));
    child.stderr.on('data', (chunk) => err.push(chunk));
    child.on('error', (error) => finish({ stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8'), exitCode: null, signal: null, timedOut, spawnError: error }));
    child.on('close', (exitCode, signal) => finish({ stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8'), exitCode, signal, timedOut, spawnError: null }));
  });
}

function buildResult(request, run, startedAt, finishedAt, durationMs) {
  const summary = parseTapSummary(run.stdout);
  let sourceCommitObserved = null;
  try { sourceCommitObserved = fs.readFileSync(path.join(request.sourceDir, 'SOURCE_COMMIT'), 'utf8').trim() || null; } catch { sourceCommitObserved = null; }
  const sourceCommitMatches = sourceCommitObserved === request.commit;
  const failureReasons = [];
  if (run.spawnError) failureReasons.push(`spawn-error: ${run.spawnError.code ?? run.spawnError.message}`);
  if (run.timedOut) failureReasons.push(`timeout after ${request.workload.timeoutMs}ms`);
  if (run.exitCode !== 0 && !run.timedOut) failureReasons.push(`exit-code ${run.exitCode}`);
  if (!summary) failureReasons.push('no TAP summary');
  else if (!summary.passed) failureReasons.push(`tests failed (pass ${summary.pass}/${summary.tests}, fail ${summary.fail}, cancelled ${summary.cancelled})`);
  if (!sourceCommitMatches) failureReasons.push(`SOURCE_COMMIT ${sourceCommitObserved ?? 'missing'} does not match ${request.commit}`);
  const completed = failureReasons.length === 0;
  const result = {
    schema: RESULT_SCHEMA,
    jobId: request.jobId,
    idempotencyKey: request.idempotencyKey,
    commit: request.commit,
    attempt: request.attempt,
    status: completed ? 'completed' : 'failed',
    startedAt,
    finishedAt,
    durationMs,
    exitCode: run.exitCode,
    signal: run.signal,
    timedOut: Boolean(run.timedOut),
    spawnError: run.spawnError ? String(run.spawnError.code ?? run.spawnError.message) : null,
    failureReasons,
    summary,
    config: {
      nodeBin: request.workload.nodeBin,
      args: ['--test', '--test-reporter=tap', ...request.workload.files],
      files: request.workload.files,
      timeoutMs: request.workload.timeoutMs,
      cwd: request.sourceDir,
      path: CHILD_PATH,
    },
    sourceCommitObserved,
    sourceCommitMatches,
    device: {
      hostname: os.hostname(), arch: os.arch(), platform: os.platform(),
      osVersion: readOsVersion(), nodeVersion: process.version,
      nodeExecPath: process.execPath, runnerVersion: RUNNER_VERSION,
    },
    logDigests: {
      stdoutSha256: sha256(run.stdout),
      stderrSha256: sha256(run.stderr),
      combinedSha256: sha256(`${run.stdout}\n${run.stderr}`),
    },
    logs: {
      stdoutFile: 'stdout.tap', stderrFile: 'stderr.txt',
      stdoutBytes: Buffer.byteLength(run.stdout, 'utf8'), stderrBytes: Buffer.byteLength(run.stderr, 'utf8'),
    },
  };
  return { result, summary, stdout: run.stdout, stderr: run.stderr };
}

async function executeJob(jobDir) {
  if (typeof jobDir !== 'string' || !path.isAbsolute(jobDir)) throw new RunnerError('invalid-request', 'execute needs an absolute job directory');
  const request = JSON.parse(fs.readFileSync(path.join(jobDir, 'request.json'), 'utf8'));
  const markerPath = path.join(jobDir, 'marker.json');
  const startedAt = new Date().toISOString();
  const hrtimeStart = process.hrtime.bigint();
  const run = await runTests(request);
  const finishedAt = new Date().toISOString();
  const durationMs = Math.round(Number(process.hrtime.bigint() - hrtimeStart) / 1e6 * 1000) / 1000;
  const built = buildResult(request, run, startedAt, finishedAt, durationMs);
  atomicWrite(path.join(jobDir, 'stdout.tap'), built.stdout);
  atomicWrite(path.join(jobDir, 'stderr.txt'), built.stderr);
  atomicJson(path.join(jobDir, 'result.json'), built.result);

  let previous = {};
  try { previous = JSON.parse(fs.readFileSync(markerPath, 'utf8')); } catch { previous = {}; }
  atomicJson(markerPath, {
    schema: MARKER_SCHEMA, jobId: request.jobId, idempotencyKey: request.idempotencyKey,
    commit: request.commit, state: built.result.status, attempt: request.attempt,
    startedAt, updatedAt: finishedAt, finishedAt, exitCode: run.exitCode,
    pid: previous.pid ?? process.pid, runner: { version: RUNNER_VERSION },
  });
  appendAttempt(jobDir, {
    event: 'finished', jobId: request.jobId, attempt: request.attempt, at: finishedAt,
    state: built.result.status, exitCode: run.exitCode, timedOut: Boolean(run.timedOut), durationMs,
  });
}

async function main() {
  const mode = process.argv[2];
  if (mode === '--execute') {
    try {
      await executeJob(process.argv[3]);
    } catch (error) {
      try {
        const dir = process.argv[3];
        if (dir && path.isAbsolute(dir)) {
          const failedAt = new Date().toISOString();
          const result = {
            schema: RESULT_SCHEMA, jobId: path.basename(dir), status: 'failed',
            startedAt: failedAt, finishedAt: failedAt, durationMs: 0, exitCode: null,
            timedOut: false, failureReasons: [`runner-error: ${error.code ?? 'error'}: ${String(error.message).slice(0, 300)}`],
            summary: null,
          };
          atomicJson(path.join(dir, 'result.json'), result);
          let prev = {};
          try { prev = JSON.parse(fs.readFileSync(path.join(dir, 'marker.json'), 'utf8')); } catch { prev = {}; }
          atomicJson(path.join(dir, 'marker.json'), { ...prev, state: 'failed', updatedAt: failedAt, finishedAt: failedAt });
        }
      } catch { /* nothing more we can record */ }
    }
    return;
  }
  try {
    const raw = fs.readFileSync(0, 'utf8');
    let request;
    try { request = JSON.parse(raw); } catch { bad('request on stdin must be JSON'); }
    if (request === null || typeof request !== 'object' || Array.isArray(request)) bad('request must be an object');
    if (request.op === 'status') return handleStatus(request);
    if (request.op === 'start') return handleStart(request);
    bad(`unknown op ${String(request.op)}`);
  } catch (error) {
    const code = error instanceof RunnerError ? error.code : 'runner-error';
    emit({ ok: false, error: { code, message: String(error.message).slice(0, 400) } }, 1);
  }
}

main();
