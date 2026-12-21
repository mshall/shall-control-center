#!/usr/bin/env node
// Reproducible live verification of the controlled local coding agent.
//
// What it does:
//   1. Starts its own `ollama serve` child on an ephemeral 127.0.0.1 port against
//      an already-installed model directory (no pulls, no model mutations, no cloud).
//   2. Creates a disposable git repo with a failing Node fixture
//      (`add(a, b)` returns a - b; `npm test` expects a + b).
//   3. Runs the product's LocalCodingAgent + ollamaCodingModel against that repo with
//      requiredChange: true, a bounded loop and an overall watchdog.
//   4. Independently re-runs `npm test`, captures the real git diff, the agent events
//      and per-turn model output, then writes one JSON evidence file.
//   5. Stops the Ollama child (SIGTERM -> SIGKILL fallback), verifies the port is
//      closed and no descendant is left, and removes the temp repo.
//
// Configuration (Ollama binary, model directories, output path) comes only from argv.
// No secrets are read or written; no app database is opened; no model is pulled.
//
// Exit: 0 = independently verified; 1 = not verified or setup/runtime failure;
//       2 = usage error.

import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync,
  rmSync, writeFileSync,
} from 'node:fs';
import { connect as netConnect, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';

const USAGE = `Live controlled local coding-agent verification (Ollama on loopback).

Usage:
  node scripts/verify-local-agent.mjs --ollama-bin <path> --out <evidence.json> [options]

Required:
  --ollama-bin <path>       Existing Ollama binary (started as \`ollama serve\`).
  --out <path>              JSON evidence output path (relative to cwd).

Options:
  --ollama-home <dir>       Value for the child's OLLAMA_HOME.
  --ollama-models <dir>     Value for the child's OLLAMA_MODELS (already-installed models only).
  --model <name>            Model to use; default = qwen2.5-coder:7b if installed, else
                            the smallest installed coder model, else the smallest installed model.
  --max-iterations <n>      Agent model-turn limit (default 6, max 32).
  --max-tool-calls <n>      Agent tool-call limit (default 24, max 100).
  --command-timeout-ms <n>  Per-command timeout (default 120000).
  --watchdog-ms <n>         Overall agent-run watchdog (default 660000).
  --port <n>                Loopback port; 0 = choose an ephemeral free port (default 0).
  --keep-temp               Do not delete the temp fixture directory (debugging only).
  -h, --help                Show this help.

The runner starts and stops its own loopback Ollama server. It never pulls or removes
models, never opens the app database, and never modifies product source.`;

const TASK_PROMPT = [
  'In this repository, calc.js exports add(a, b) but it currently returns a - b. The Node test suite in test/calc.test.js expects add(2, 3) === 5.',
  'Steps:',
  '1. Inspect calc.js and the test.',
  '2. Fix add() in calc.js so that it returns a + b. Do not modify the test file or package.json.',
  '3. Run `npm test` with the run_command tool and confirm that it passes.',
  '4. Call the finish tool with a short summary of the change and the verification you ran.',
].join('\n');

const FIXTURE_FILES = {
  'package.json': `${JSON.stringify({
    name: 'shall-local-agent-fixture',
    version: '1.0.0',
    private: true,
    type: 'module',
    scripts: { test: 'node --test' },
  }, null, 2)}\n`,
  'calc.js': 'export function add(a, b) {\n  return a - b;\n}\n',
  'test/calc.test.js': [
    "import { test } from 'node:test';",
    "import assert from 'node:assert/strict';",
    "import { add } from '../calc.js';",
    '',
    "test('add returns the sum of two numbers', () => {",
    '  assert.equal(add(2, 3), 5);',
    '});',
    '',
  ].join('\n'),
};

const sleep = (ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
const iso = (ms = Date.now()) => new Date(ms).toISOString();

function errorText(error) {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

function headExcerpt(text, max = 4000) {
  const s = typeof text === 'string' ? text : String(text ?? '');
  return s.length <= max ? s : `${s.slice(0, max)}\n...[truncated; ${s.length} chars total]`;
}

function tailExcerpt(text, max = 4000) {
  const s = typeof text === 'string' ? text : String(text ?? '');
  return s.length <= max ? s : `...[truncated; ${s.length} chars total]\n${s.slice(-max)}`;
}

function usageError(message) {
  process.stderr.write(`verify-local-agent: ${message}\n\n${USAGE}\n`);
  process.exit(2);
}

function intArg(flag, raw, { min, max }) {
  if (!/^\d+$/.test(raw)) usageError(`${flag} must be a non-negative integer`);
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    usageError(`${flag} must be between ${min} and ${max}`);
  }
  return value;
}

function parseArgv(argv) {
  const options = {
    maxIterations: 6,
    maxToolCalls: 24,
    commandTimeoutMs: 120_000,
    watchdogMs: 660_000,
    port: 0,
    keepTemp: false,
  };
  const valued = new Set([
    '--ollama-bin', '--ollama-home', '--ollama-models', '--model', '--out',
    '--max-iterations', '--max-tool-calls', '--command-timeout-ms', '--watchdog-ms', '--port',
  ]);
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      process.stdout.write(`${USAGE}\n`);
      process.exit(0);
    }
    if (arg === '--keep-temp') {
      options.keepTemp = true;
      continue;
    }
    if (!valued.has(arg)) usageError(`unknown argument: ${arg}`);
    if (i + 1 >= argv.length) usageError(`${arg} requires a value`);
    const value = argv[++i];
    if (arg === '--ollama-bin') options.ollamaBin = value;
    else if (arg === '--ollama-home') options.ollamaHome = value;
    else if (arg === '--ollama-models') options.ollamaModels = value;
    else if (arg === '--model') options.model = value;
    else if (arg === '--out') options.out = value;
    else if (arg === '--max-iterations') options.maxIterations = intArg(arg, value, { min: 1, max: 32 });
    else if (arg === '--max-tool-calls') options.maxToolCalls = intArg(arg, value, { min: 1, max: 100 });
    else if (arg === '--command-timeout-ms') options.commandTimeoutMs = intArg(arg, value, { min: 1000, max: 600_000 });
    else if (arg === '--watchdog-ms') options.watchdogMs = intArg(arg, value, { min: 10_000, max: 1_800_000 });
    else if (arg === '--port') options.port = intArg(arg, value, { min: 0, max: 65_535 });
  }
  if (!options.ollamaBin) usageError('--ollama-bin is required');
  if (!options.out) usageError('--out is required');
  if (!existsSync(options.ollamaBin)) usageError(`--ollama-bin does not exist: ${options.ollamaBin}`);
  if (options.ollamaHome && !existsSync(options.ollamaHome)) usageError(`--ollama-home does not exist: ${options.ollamaHome}`);
  if (options.ollamaModels && !existsSync(options.ollamaModels)) usageError(`--ollama-models does not exist: ${options.ollamaModels}`);
  return options;
}

function sha256File(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function runSync(command, args, { cwd, timeoutMs = 120_000, env = process.env } = {}) {
  const started = Date.now();
  const result = spawnSync(command, args, {
    cwd, timeout: timeoutMs, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, env,
  });
  return {
    command: [command, ...args],
    exitCode: typeof result.status === 'number' ? result.status : null,
    signal: result.signal ?? null,
    timedOut: Boolean(result.error && result.error.code === 'ETIMEDOUT'),
    error: result.error ? errorText(result.error) : null,
    durationMs: Date.now() - started,
    output: `${result.stdout ?? ''}${result.stderr ?? ''}`,
  };
}

function git(cwd, args) {
  return runSync('git', ['-C', cwd, ...args], { timeoutMs: 30_000 });
}

function mustGit(cwd, args) {
  const result = git(cwd, args);
  if (result.exitCode !== 0) {
    throw new Error(`git ${args.join(' ')} failed (exit ${result.exitCode}): ${tailExcerpt(result.output, 600)}`);
  }
  return result.output;
}

function npmTest(repoDir, timeoutMs) {
  const run = runSync('npm', ['test'], {
    cwd: repoDir,
    timeoutMs,
    env: { ...process.env, CI: '1', NPM_CONFIG_FUND: 'false', NPM_CONFIG_AUDIT: 'false' },
  });
  return {
    command: ['npm', 'test'],
    exitCode: run.exitCode,
    signal: run.signal,
    timedOut: run.timedOut,
    error: run.error,
    durationMs: run.durationMs,
    outputExcerpt: tailExcerpt(run.output, 5000),
  };
}

function findFreePort() {
  return new Promise((resolvePromise, rejectPromise) => {
    const server = createServer();
    server.once('error', rejectPromise);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close((error) => (error ? rejectPromise(error) : resolvePromise(port)));
    });
  });
}

function canConnect(port, timeoutMs = 800) {
  return new Promise((resolvePromise) => {
    const socket = netConnect({ host: '127.0.0.1', port });
    let settled = false;
    const finish = (connected) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolvePromise(connected);
    };
    socket.setTimeout(timeoutMs, () => finish(false));
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
  });
}

function descendantPids(rootPid) {
  const r = spawnSync('ps', ['-axo', 'pid=,ppid='], { encoding: 'utf8', timeout: 5000 });
  if (r.status !== 0) return [];
  const table = r.stdout.split('\n')
    .map((line) => line.trim().split(/\s+/))
    .filter((parts) => parts.length === 2)
    .map(([pid, ppid]) => ({ pid: Number(pid), ppid: Number(ppid) }))
    .filter(({ pid, ppid }) => Number.isInteger(pid) && Number.isInteger(ppid));
  const out = [];
  const queue = [rootPid];
  const seen = new Set(queue);
  while (queue.length) {
    const parent = queue.shift();
    for (const entry of table) {
      if (entry.ppid === parent && !seen.has(entry.pid)) {
        seen.add(entry.pid);
        out.push(entry.pid);
        queue.push(entry.pid);
      }
    }
  }
  return out;
}

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return Boolean(error && error.code === 'EPERM');
  }
}

function watchChild(child) {
  const state = {
    code: null, signal: null, closed: false, spawnError: null,
    exitAt: null, closeAt: null,
  };
  let resolveClosed;
  const closedPromise = new Promise((resolvePromise) => { resolveClosed = resolvePromise; });
  child.once('exit', (code, signal) => {
    state.code = code;
    state.signal = signal;
    state.exitAt = Date.now();
  });
  child.once('error', (error) => { state.spawnError = errorText(error); });
  child.once('close', (code, signal) => {
    if (state.code === null) state.code = code;
    if (state.signal === null) state.signal = signal;
    state.closed = true;
    state.closeAt = Date.now();
    resolveClosed();
  });
  return { state, closedPromise };
}

async function waitForExit(closedPromise, timeoutMs) {
  let timer;
  const timeout = new Promise((resolvePromise) => {
    timer = setTimeout(() => resolvePromise(false), timeoutMs);
  });
  const closed = await Promise.race([closedPromise.then(() => true), timeout]);
  clearTimeout(timer);
  return closed;
}

async function getJson(url, timeoutMs = 5000) {
  const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok) throw new Error(`GET ${new URL(url).pathname} -> HTTP ${response.status}`);
  return response.json();
}

function startOllama({ options, port, logPath }) {
  const env = {
    PATH: '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin',
    HOME: process.env.HOME ?? tmpdir(),
    TMPDIR: process.env.TMPDIR ?? tmpdir(),
    OLLAMA_HOST: `127.0.0.1:${port}`,
    OLLAMA_NO_CLOUD: '1',
  };
  if (options.ollamaHome) env.OLLAMA_HOME = options.ollamaHome;
  if (options.ollamaModels) env.OLLAMA_MODELS = options.ollamaModels;
  const logFd = openSync(logPath, 'a');
  let child;
  try {
    child = spawn(options.ollamaBin, ['serve'], { env, stdio: ['ignore', logFd, logFd] });
  } finally {
    closeSync(logFd);
  }
  const watcher = watchChild(child);
  return {
    child, watcher, logPath, startedAtMs: Date.now(),
    envNonSecret: Object.fromEntries(Object.entries(env).filter(([key]) => key.startsWith('OLLAMA_'))),
  };
}

async function waitForTags({ server, endpoint, timeoutMs = 60_000 }) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    if (server.watcher.state.spawnError) {
      throw new Error(`could not start ollama serve: ${server.watcher.state.spawnError}`);
    }
    if (server.watcher.state.closed) {
      throw new Error(`ollama serve exited before readiness (exit ${server.watcher.state.code}, signal ${server.watcher.state.signal})`);
    }
    try {
      const response = await fetch(`${endpoint}/api/tags`, { signal: AbortSignal.timeout(2000) });
      if (response.ok) return await response.json();
      lastError = new Error(`GET /api/tags -> HTTP ${response.status}`);
    } catch (error) {
      lastError = error;
    }
    await sleep(250);
  }
  throw new Error(`timed out after ${timeoutMs}ms waiting for ${endpoint}/api/tags: ${errorText(lastError)}`);
}

function normalizeTags(body) {
  return (body?.models ?? []).map((model) => ({
    name: model.name ?? null,
    model: model.model ?? null,
    size: model.size ?? null,
    digest: model.digest ?? null,
    modified_at: model.modified_at ?? null,
    details: model.details ?? null,
  }));
}

function selectModel(tags, requested) {
  if (requested) {
    const found = tags.find((tag) => tag.name === requested || tag.name === `${requested}:latest` || tag.model === requested);
    if (!found) {
      throw new Error(`requested model '${requested}' is not installed; /api/tags has: ${tags.map((tag) => tag.name).join(', ') || '(none)'}`);
    }
    return { model: found, reason: 'requested via --model and present in /api/tags' };
  }
  const preferred = tags.find((tag) => tag.name === 'qwen2.5-coder:7b');
  if (preferred) return { model: preferred, reason: 'preferred smallest installed coder model (qwen2.5-coder:7b)' };
  const coders = tags.filter((tag) => /coder/i.test(tag.name ?? ''))
    .sort((a, b) => (a.size ?? Infinity) - (b.size ?? Infinity));
  if (coders.length) return { model: coders[0], reason: 'smallest installed model with "coder" in its name' };
  const sorted = [...tags].sort((a, b) => (a.size ?? Infinity) - (b.size ?? Infinity));
  if (!sorted.length) throw new Error('Ollama /api/tags returned no installed models');
  return { model: sorted[0], reason: 'no coder model found; smallest installed model' };
}

async function stopRuntime(server, port) {
  const info = {
    requestedAt: iso(),
    childPid: server?.child?.pid ?? null,
    signals: [],
    exited: false,
    exitCode: null,
    exitSignal: null,
    exitAt: null,
    stoppedAt: null,
    processAliveAfterStop: null,
    portClosedAfterStop: null,
    descendantsBeforeStop: [],
    descendantsAliveAfterStop: [],
    descendantsSignalled: [],
    signalErrors: [],
    ok: false,
  };
  if (!server || !server.child || !server.child.pid) {
    info.note = 'no Ollama server child was started';
    return info;
  }
  const { child, watcher } = server;
  info.descendantsBeforeStop = descendantPids(child.pid);
  if (!watcher.state.closed) {
    try {
      child.kill('SIGTERM');
      info.signals.push('SIGTERM');
    } catch (error) {
      info.signalErrors.push(errorText(error));
    }
    await waitForExit(watcher.closedPromise, 5000);
  }
  if (!watcher.state.closed) {
    try {
      child.kill('SIGKILL');
      info.signals.push('SIGKILL');
    } catch (error) {
      info.signalErrors.push(errorText(error));
    }
    await waitForExit(watcher.closedPromise, 3000);
  }
  await sleep(150);
  info.exited = watcher.state.closed;
  info.exitCode = watcher.state.code;
  info.exitSignal = watcher.state.signal;
  info.exitAt = watcher.state.exitAt ? iso(watcher.state.exitAt) : null;
  info.stoppedAt = iso();
  info.processAliveAfterStop = pidAlive(child.pid);
  info.portClosedAfterStop = !(await canConnect(port));

  const aliveDescendants = info.descendantsBeforeStop.filter(pidAlive);
  for (const pid of aliveDescendants) {
    info.descendantsSignalled.push(pid);
    try { process.kill(pid, 'SIGTERM'); } catch { /* already gone or not ours */ }
  }
  if (aliveDescendants.length) {
    await sleep(500);
    for (const pid of aliveDescendants.filter(pidAlive)) {
      try { process.kill(pid, 'SIGKILL'); } catch { /* already gone or not ours */ }
    }
    await sleep(200);
  }
  info.descendantsAliveAfterStop = info.descendantsBeforeStop.filter(pidAlive);
  info.ok = Boolean(info.exited) && !info.processAliveAfterStop && info.portClosedAfterStop
    && info.descendantsAliveAfterStop.length === 0;
  return info;
}

function extractServerLogHighlights(logText) {
  const lines = logText.split('\n').filter(Boolean);
  const highlight = /Listening on|inference compute|total blobs|Ollama cloud|default_num_ctx|model recommendation|starting or restarting/i;
  const errorLine = /\blevel=(?:ERROR|WARN)\b|error|failed|panic/i;
  return {
    highlights: lines.filter((line) => highlight.test(line)).slice(-25).map((line) => headExcerpt(line, 600)),
    errors: lines.filter((line) => errorLine.test(line)).slice(-20).map((line) => headExcerpt(line, 600)),
    totalLines: lines.length,
  };
}

function createEvidence(options) {
  return {
    schema: 'shall.local-agent-live-evidence.v1',
    generatedAt: null,
    verdict: 'not_verified',
    verdictReasons: [],
    harness: {
      script: 'scripts/verify-local-agent.mjs',
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      options,
      nodeModulesProduct: '@shall/shall-execute (packages/shall-execute/src/index.js)',
      startedAt: null,
      finishedAt: null,
    },
    runtime: {
      provider: 'Ollama (existing user-space binary)',
      binaryPathArg: options.ollamaBin,
      ollamaHomeArg: options.ollamaHome ?? null,
      ollamaModelsArg: options.ollamaModels ?? null,
      loopbackOnly: true,
      cloudDisabledViaEnv: true,
      startedByHarness: false,
      startedAt: null,
      readyAt: null,
      startupMs: null,
      endpoint: null,
      port: null,
      version: null,
      apiVersionResponse: null,
      tags: [],
      modelCount: 0,
      selectedModel: null,
      modelSelectionReason: null,
      apiPsAfterRun: null,
      stop: null,
      serverLog: null,
      serverLogTailOnFailure: null,
    },
    fixture: {
      tempRoot: null,
      repoDir: null,
      files: FIXTURE_FILES,
      initialGitRev: null,
      branch: null,
      baseline: null,
      hashesBefore: null,
      hashesAfter: null,
      testFileUnchanged: null,
      packageJsonUnchanged: null,
    },
    agent: {
      task: TASK_PROMPT,
      class: 'LocalCodingAgent (packages/shall-execute/src/codingAgent.js)',
      modelAdapter: 'ollamaCodingModel (same module; model + loopback endpoint bound in a modelCall wrapper)',
      limits: {
        maxIterations: options.maxIterations,
        maxToolCalls: options.maxToolCalls,
        verification: { requiredChange: true, argv: ['npm', 'test'], timeoutMs: options.commandTimeoutMs },
        overallWatchdogMs: options.watchdogMs,
        contextWindow: 16_384,
      },
      startedAt: null,
      endedAt: null,
      durationMs: null,
      watchdogFired: false,
      result: null,
      events: [],
      modelTurns: [],
      harnessException: null,
    },
    independentVerification: null,
    cleanup: null,
    failures: [],
    error: null,
  };
}

async function main() {
  const options = parseArgv(process.argv.slice(2));
  const evidence = createEvidence(options);
  const outPath = resolve(process.cwd(), options.out);
  let tempRoot = null;
  let server = null;
  let runResult = null;
  let readLog = null;

  try {
    evidence.harness.startedAt = iso();
    tempRoot = mkdtempSync(join(tmpdir(), 'shall-local-agent-live-'));
    const repoDir = join(tempRoot, 'repo');
    mkdirSync(join(repoDir, 'test'), { recursive: true });
    for (const [name, content] of Object.entries(FIXTURE_FILES)) {
      writeFileSync(join(repoDir, name), content, 'utf8');
    }
    mustGit(repoDir, ['init', '-q', '-b', 'main']);
    mustGit(repoDir, ['config', 'user.email', 'live-agent@shall.local']);
    mustGit(repoDir, ['config', 'user.name', 'Shall Live Agent Fixture']);
    mustGit(repoDir, ['config', 'commit.gpgsign', 'false']);
    mustGit(repoDir, ['add', '.']);
    mustGit(repoDir, ['commit', '-q', '-m', 'fixture: broken add()']);
    const initialGitRev = mustGit(repoDir, ['rev-parse', 'HEAD']).trim();
    const hashesBefore = Object.fromEntries(Object.keys(FIXTURE_FILES).map((name) => [name, sha256File(join(repoDir, name))]));

    evidence.fixture.tempRoot = tempRoot;
    evidence.fixture.repoDir = repoDir;
    evidence.fixture.initialGitRev = initialGitRev;
    evidence.fixture.branch = mustGit(repoDir, ['branch', '--show-current']).trim();
    evidence.fixture.hashesBefore = hashesBefore;

    const baseline = npmTest(repoDir, options.commandTimeoutMs);
    evidence.fixture.baseline = baseline;
    if (baseline.exitCode === 0) {
      throw new Error('fixture is invalid: baseline `npm test` unexpectedly passed before any agent action');
    }
    if (baseline.exitCode !== 1) {
      throw new Error(`fixture baseline did not fail as expected (exit ${baseline.exitCode}, timedOut ${baseline.timedOut})`);
    }

    const port = options.port === 0 ? await findFreePort() : options.port;
    const endpoint = `http://127.0.0.1:${port}`;
    evidence.runtime.port = port;
    evidence.runtime.endpoint = endpoint;
    const logPath = join(tempRoot, 'ollama-serve.log');

    const spawnStartedMs = Date.now();
    evidence.runtime.startedAt = iso(spawnStartedMs);
    server = startOllama({ options, port, logPath });
    evidence.runtime.startedByHarness = true;
    evidence.runtime.envNonSecret = server.envNonSecret;
    const tagsBody = await waitForTags({ server, endpoint, timeoutMs: 60_000 });
    evidence.runtime.readyAt = iso();
    evidence.runtime.startupMs = Date.now() - spawnStartedMs;

    const versionBody = await getJson(`${endpoint}/api/version`);
    const tags = normalizeTags(tagsBody);
    evidence.runtime.apiVersionResponse = versionBody;
    evidence.runtime.version = versionBody?.version ?? null;
    evidence.runtime.tags = tags;
    evidence.runtime.modelCount = tags.length;
    const selection = selectModel(tags, options.model);
    evidence.runtime.selectedModel = selection.model;
    evidence.runtime.modelSelectionReason = selection.reason;

    const modelName = selection.model.name;
    const product = await import(new URL('../packages/shall-execute/src/index.js', import.meta.url).href);
    const { LocalCodingAgent, ollamaCodingModel, captureWorkspaceSnapshot } = product;

    const modelTurns = [];
    let turnCounter = 0;
    const modelCall = async (callArgs) => {
      const turn = ++turnCounter;
      const startedMs = Date.now();
      try {
        const content = await ollamaCodingModel({ model: modelName, endpoint, ...callArgs });
        const text = typeof content === 'string' ? content : String(content ?? '');
        let requestedTool = null;
        try { requestedTool = JSON.parse(text.trim())?.tool ?? null; } catch { /* keep null */ }
        modelTurns.push({
          turn,
          startedAt: iso(startedMs),
          durationMs: Date.now() - startedMs,
          chars: text.length,
          requestedTool,
          contentExcerpt: headExcerpt(text, 8000),
        });
        return content;
      } catch (error) {
        modelTurns.push({
          turn,
          startedAt: iso(startedMs),
          durationMs: Date.now() - startedMs,
          error: errorText(error),
        });
        throw error;
      }
    };

    const agent = new LocalCodingAgent({ modelCall });
    const events = [];
    const controller = new AbortController();
    let watchdogFired = false;
    const watchdog = setTimeout(() => {
      watchdogFired = true;
      controller.abort(new Error(`overall watchdog fired after ${options.watchdogMs}ms`));
    }, options.watchdogMs);
    const runStartedMs = Date.now();
    evidence.agent.startedAt = iso(runStartedMs);
    try {
      runResult = await agent.run({
        task: TASK_PROMPT,
        directory: repoDir,
        verification: {
          requiredChange: true,
          argv: ['npm', 'test'],
          timeoutMs: options.commandTimeoutMs,
        },
        limits: { maxIterations: options.maxIterations, maxToolCalls: options.maxToolCalls },
        signal: controller.signal,
        contextWindow: 16_384,
        onEvent: (event) => {
          events.push({ ...event, elapsedMs: Date.now() - runStartedMs });
        },
      });
    } catch (error) {
      evidence.agent.harnessException = {
        name: error?.name ?? 'Error',
        message: error?.message ?? String(error),
        stackExcerpt: headExcerpt(error?.stack ?? '', 3000),
      };
    } finally {
      clearTimeout(watchdog);
    }
    const agentEndedMs = Date.now();
    evidence.agent.endedAt = iso(agentEndedMs);
    evidence.agent.durationMs = agentEndedMs - runStartedMs;
    evidence.agent.watchdogFired = watchdogFired;
    evidence.agent.events = events;
    evidence.agent.modelTurns = modelTurns;
    evidence.agent.result = runResult ? summarizeResult(runResult) : null;
    if (!runResult && !evidence.agent.harnessException) {
      evidence.agent.harnessException = { name: 'Error', message: 'agent.run returned no result', stackExcerpt: '' };
    }

    let psAfterRun = null;
    try {
      const psBody = await getJson(`${endpoint}/api/ps`);
      psAfterRun = {
        models: (psBody?.models ?? []).map((model) => ({
          name: model.name ?? null,
          model: model.model ?? null,
          size: model.size ?? null,
          size_vram: model.size_vram ?? null,
          expires_at: model.expires_at ?? null,
          digest: model.digest ?? null,
        })),
      };
    } catch (error) {
      psAfterRun = { error: errorText(error) };
    }
    evidence.runtime.apiPsAfterRun = psAfterRun;

    const hashesAfter = Object.fromEntries(Object.keys(FIXTURE_FILES).map((name) => {
      const path = join(repoDir, name);
      return [name, existsSync(path) ? sha256File(path) : null];
    }));
    evidence.fixture.hashesAfter = hashesAfter;
    evidence.fixture.testFileUnchanged = hashesAfter['test/calc.test.js'] === hashesBefore['test/calc.test.js'];
    evidence.fixture.packageJsonUnchanged = hashesAfter['package.json'] === hashesBefore['package.json'];

    const afterSnapshot = captureWorkspaceSnapshot(repoDir);
    const independent = npmTest(repoDir, options.commandTimeoutMs);
    const diffRaw = git(repoDir, ['diff', '--no-ext-diff']);
    const diffUntracked = git(repoDir, ['ls-files', '--others', '--exclude-standard']);
    const statusRaw = git(repoDir, ['status', '--porcelain=v1']);
    const headAfter = git(repoDir, ['rev-parse', 'HEAD']);
    const calcAfter = readFileSync(join(repoDir, 'calc.js'), 'utf8');
    evidence.independentVerification = {
      afterAgentResultStatus: runResult?.status ?? null,
      command: independent.command,
      exitCode: independent.exitCode,
      timedOut: independent.timedOut,
      durationMs: independent.durationMs,
      outputExcerpt: independent.outputExcerpt,
      changedFilesFromSnapshot: afterSnapshot.changedFiles,
      gitStatusPorcelain: statusRaw.output.trimEnd(),
      gitDiffExcerpt: headExcerpt(diffRaw.output, 8000),
      gitDiffExitCode: diffRaw.exitCode,
      untrackedFiles: diffUntracked.output.split('\n').filter(Boolean),
      headBefore: initialGitRev,
      headAfter: headAfter.output.trim(),
      headUnchanged: headAfter.output.trim() === initialGitRev,
      calcJsContentAfter: calcAfter,
      calcJsChanged: hashesAfter['calc.js'] !== hashesBefore['calc.js'],
      testFileUnchanged: evidence.fixture.testFileUnchanged,
      packageJsonUnchanged: evidence.fixture.packageJsonUnchanged,
    };
  } catch (error) {
    evidence.error = {
      name: error?.name ?? 'Error',
      message: error?.message ?? String(error),
      stackExcerpt: headExcerpt(error?.stack ?? '', 3000),
    };
    evidence.failures.push(errorText(error));
  } finally {
    if (server) {
      try {
        evidence.runtime.stop = await stopRuntime(server, evidence.runtime.port);
      } catch (error) {
        evidence.failures.push(`runtime stop failed: ${errorText(error)}`);
        evidence.runtime.stop = { ok: false, error: errorText(error) };
      }
      try {
        readLog = readFileSync(server.logPath, 'utf8');
        evidence.runtime.serverLog = extractServerLogHighlights(readLog);
      } catch (error) {
        evidence.runtime.serverLogError = errorText(error);
      }
    }
    if (tempRoot) {
      if (options.keepTemp) {
        evidence.cleanup = { tempRoot, kept: true, removed: false, reason: '--keep-temp' };
      } else {
        let cleanupError = null;
        try {
          rmSync(tempRoot, { recursive: true, force: true });
        } catch (error) {
          cleanupError = errorText(error);
        }
        evidence.cleanup = { tempRoot, kept: false, removed: !existsSync(tempRoot), error: cleanupError };
      }
    } else {
      evidence.cleanup = { tempRoot: null, kept: false, removed: true };
    }

    if (evidence.error && readLog) {
      const lines = readLog.split('\n').filter(Boolean);
      evidence.runtime.serverLogTailOnFailure = lines.slice(-40).map((line) => headExcerpt(line, 600));
    }

    const result = evidence.agent.result;
    const independent = evidence.independentVerification;
    const reasons = evidence.verdictReasons;
    const stopOk = evidence.runtime.stop?.ok === true;
    const cleanupOk = options.keepTemp || evidence.cleanup?.removed === true;
    if (evidence.error) {
      reasons.push(`runner error: ${evidence.error.message}`);
    } else if (!result) {
      reasons.push('no agent result was produced');
    } else {
      if (result.status !== 'verified') reasons.push(`agent result status is '${result.status}'${result.reason ? ` (${result.reason})` : ''}`);
      if (result.verification?.exitCode !== 0) reasons.push(`agent verification exitCode is ${result.verification?.exitCode}`);
      if (independent?.exitCode !== 0) reasons.push(`independent npm test exitCode is ${independent?.exitCode}`);
      if (!evidence.fixture.testFileUnchanged) reasons.push('test/calc.test.js was modified during the run');
      if (!evidence.fixture.packageJsonUnchanged) reasons.push('package.json was modified during the run');
      if (result.status === 'verified' && independent?.exitCode === 0
          && evidence.fixture.testFileUnchanged && evidence.fixture.packageJsonUnchanged) {
        reasons.push('LocalCodingAgent returned verified with exit 0 and the independent npm test passed with fixture files unchanged');
      }
    }
    if (!stopOk) reasons.push('Ollama runtime did not stop cleanly (see runtime.stop)');
    if (!cleanupOk) reasons.push('temporary fixture directory was not removed');
    const verified = Boolean(
      !evidence.error && result?.status === 'verified' && result?.verification?.exitCode === 0
      && independent?.exitCode === 0 && evidence.fixture.testFileUnchanged
      && evidence.fixture.packageJsonUnchanged && stopOk && cleanupOk,
    );
    evidence.verdict = verified ? 'verified' : 'not_verified';
    evidence.generatedAt = iso();
    evidence.harness.finishedAt = iso();
    evidence.harness.durationMs = Date.parse(evidence.harness.finishedAt) - Date.parse(evidence.harness.startedAt);
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, `${JSON.stringify(evidence, null, 2)}\n`, 'utf8');
    process.stdout.write(`${JSON.stringify({
      out: outPath,
      verdict: evidence.verdict,
      resultStatus: evidence.agent.result?.status ?? null,
      iterations: evidence.agent.result?.iterations ?? null,
      toolCalls: evidence.agent.result?.toolCalls ?? null,
      changedFiles: evidence.agent.result?.changedFiles ?? null,
      verificationExitCode: evidence.agent.result?.verification?.exitCode ?? null,
      independentTestExitCode: evidence.independentVerification?.exitCode ?? null,
      model: evidence.runtime.selectedModel?.name ?? null,
      modelTurns: evidence.agent.modelTurns.length,
      durationMs: evidence.agent.durationMs,
      runtimeStopped: stopOk,
      tempRemoved: evidence.cleanup?.removed ?? null,
      reasons: evidence.verdictReasons,
    }, null, 2)}\n`);
    process.exitCode = verified ? 0 : 1;
  }
}

function summarizeResult(result) {
  return {
    status: result.status ?? null,
    reason: result.reason ?? null,
    summary: result.summary ?? null,
    iterations: result.iterations ?? null,
    toolCalls: result.toolCalls ?? null,
    changed: result.changed ?? null,
    changedFiles: result.changedFiles ?? null,
    diffHash: result.diffHash ?? null,
    diffExcerpt: result.diffExcerpt != null ? headExcerpt(result.diffExcerpt, 8000) : null,
    verification: result.verification ? {
      passed: result.verification.passed ?? null,
      requiredChange: result.verification.requiredChange ?? null,
      command: result.verification.command ?? null,
      exitCode: result.verification.exitCode ?? null,
      durationMs: result.verification.durationMs ?? null,
      outputExcerpt: result.verification.outputExcerpt != null
        ? tailExcerpt(result.verification.outputExcerpt, 6000) : null,
      error: result.verification.error ?? null,
    } : null,
    gitRev: result.gitRev ?? null,
    branch: result.branch ?? null,
    directory: result.directory ?? null,
  };
}

await main();
