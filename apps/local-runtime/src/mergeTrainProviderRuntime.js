/**
 * W808 — real server-owned Local Merge Train provider runtime.
 *
 * W805 wired the integration-queue merge train into the lifecycle integration
 * service + owner-only route but required a trusted server-side provider
 * (createApp option `v7MergeTrainProvider`). This module is the REAL default
 * provider that createApp builds when the owner has supplied a trusted
 * server-side merge-train CI suite configuration.
 *
 * It closes the three missing producers honestly:
 *   admission    — derived ONLY from persisted lifecycle run state (the review
 *                  pass verdict for the source candidate, run readiness, live
 *                  authorization) + a persisted OWNER composed-candidate review
 *                  authorization for the exact queued change set. It never
 *                  copies a source-candidate review onto the composed commit.
 *   ciRunner     — deterministic node-only checks from an owner-registered
 *                  config (argv arrays ONLY, no shell, no interpolation, no
 *                  network code, sanitized env, bounded output, hard timeout,
 *                  cwd = the composed disposable worktree, HEAD/tree verified).
 *   gateInputFor — w781 evidence built with createLocalCIEvidence from the
 *                  ACTUAL measured CI result, bound to the exact composed
 *                  commit/tree/base/trainId, with the owner composed-candidate
 *                  review authorization materialised as the exact-commit
 *                  review/ownership/merge authorization. No synthetic reviewer:
 *                  the reviewer identity is the authenticated owner who
 *                  explicitly approved the exact queue state through the
 *                  owner-only route (`POST .../merge-train/review`). The owner
 *                  policy decides whether single-owner self-review/self-auth
 *                  is permitted (prohibitSelfApproval/prohibitSelfAuthorization).
 *
 * Local-only: no push/fetch/PR/network/credentials. The CI config is server
 * configuration (createApp option or SHALL_V7_MERGE_TRAIN_CI_CONFIG file), never
 * request-supplied data.
 */

import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import {
  LOCAL_CI_CHECK_CATEGORIES,
  createLocalCIEvidence,
  localCISha256,
} from '../../../packages/shall-product/src/localCIEvidenceGate.js';
import {
  getIntegrationQueue,
  integrationQueueDigest,
} from '../../../packages/shall-product/src/integrationQueue.js';

export const MERGE_TRAIN_CI_CONFIG_SCHEMA = 'shall.v7.mergeTrainCi.config.v1';
export const MERGE_TRAIN_CI_RUN_SCHEMA = 'shall.v7.mergeTrainCi.run.v1';
export const MERGE_TRAIN_PROVIDER_INFO_SCHEMA = 'shall.v7.mergeTrain.provider.info.v1';
export const V7_MERGE_TRAIN_REVIEW_SCHEMA = 'shall.v7Lifecycle.mergeTrain.composedReview.v1';
export const V7_MERGE_TRAIN_REVIEW_DEFAULT_TTL_MS = 30 * 60 * 1000;
export const V7_MERGE_TRAIN_REVIEW_MAX_TTL_MS = 24 * 60 * 60 * 1000;

const CONFIG_KEYS = new Set(['schema', 'suiteId', 'deviceId', 'commands', 'timeoutMs', 'maxOutputBytes', 'configDigest']);
const COMMAND_KEYS = new Set(['id', 'category', 'argv', 'timeoutMs', 'expectExitCode']);
const SAFE_NODE_FLAGS = new Set(['--test', '--test-reporter=spec', '--test-reporter=tap', '--test-concurrency=1']);
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const REL_PATH_RE = /^[A-Za-z0-9._@+/-]+$/;
const GIT_SHA_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const CI_CONFIG_MAX_BYTES = 256 * 1024;
const MIN_TIMEOUT_MS = 100;
const MAX_TIMEOUT_MS = 10 * 60 * 1000;
const MAX_COMMANDS = 32;
const MIN_OUTPUT_BYTES = 1024;
const MAX_OUTPUT_BYTES = 1024 * 1024;

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

const HOST_ARCHITECTURE = process.arch === 'x64' ? 'x86_64' : process.arch;

export class MergeTrainCiConfigError extends Error {
  constructor(code, message) {
    super(`${code}: ${message}`);
    this.name = 'MergeTrainCiConfigError';
    this.code = code;
  }
}

function configError(message) {
  throw new MergeTrainCiConfigError('merge_train/ci_config_invalid', message);
}

function normalizeArgv(raw) {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 64) {
    configError('each CI command needs a non-empty argv array (at most 64 entries)');
  }
  const argv = [];
  for (const value of raw) {
    if (typeof value !== 'string' || value.length === 0 || value.length > 500 || /[\0\r\n]/.test(value)) {
      configError('CI argv entries must be short non-empty strings without control characters');
    }
    argv.push(value);
  }
  // Only the current Node binary may be executed; never an arbitrary program.
  if (argv[0] !== 'node' && argv[0] !== process.execPath) {
    configError('CI command argv[0] must be "node" (the local Node runtime)');
  }
  for (const arg of argv.slice(1)) {
    if (arg.startsWith('-')) {
      if (!SAFE_NODE_FLAGS.has(arg)) configError('CI command uses a Node flag outside the allowlist');
      continue;
    }
    // Positional arguments are workspace-relative files/directories only.
    if (isAbsolute(arg) || arg.includes('\\') || arg.includes('://') || /^[A-Za-z][A-Za-z0-9+.-]*:/.test(arg)) {
      configError('CI command positional arguments must be workspace-relative paths');
    }
    if (!REL_PATH_RE.test(arg)) configError('CI command positional argument contains unsupported characters');
    const segments = arg.split('/');
    if (segments.some((segment) => segment === '..' || segment === '.' || segment === '')) {
      configError('CI command positional argument must not contain empty or traversal path segments');
    }
  }
  return Object.freeze(argv);
}

/**
 * Validate + normalise the trusted server-side merge-train CI suite config.
 * Strict allowlist: unknown fields, non-node executables, eval flags, absolute
 * or traversal paths and arbitrary programs are rejected.
 */
export function normalizeMergeTrainCiConfig(input) {
  if (!isRecord(input)) configError('the merge-train CI config must be a JSON object');
  for (const key of Object.keys(input)) if (!CONFIG_KEYS.has(key)) configError('the merge-train CI config contains an unsupported field');
  if (input.schema !== MERGE_TRAIN_CI_CONFIG_SCHEMA) configError('unsupported merge-train CI config schema');
  if (typeof input.suiteId !== 'string' || !ID_RE.test(input.suiteId)) configError('suiteId must be a short identifier');
  if (typeof input.deviceId !== 'string' || !ID_RE.test(input.deviceId)) configError('deviceId must be a short identifier');

  const timeoutMs = input.timeoutMs === undefined ? 120_000 : input.timeoutMs;
  if (!Number.isInteger(timeoutMs) || timeoutMs < MIN_TIMEOUT_MS || timeoutMs > MAX_TIMEOUT_MS) {
    configError('timeoutMs must be an integer within the supported bounds');
  }
  const maxOutputBytes = input.maxOutputBytes === undefined ? 64 * 1024 : input.maxOutputBytes;
  if (!Number.isInteger(maxOutputBytes) || maxOutputBytes < MIN_OUTPUT_BYTES || maxOutputBytes > MAX_OUTPUT_BYTES) {
    configError('maxOutputBytes must be an integer within the supported bounds');
  }
  if (!Array.isArray(input.commands) || input.commands.length === 0 || input.commands.length > MAX_COMMANDS) {
    configError('commands must be a non-empty array of trusted CI commands');
  }
  const seenIds = new Set();
  const seenChecks = new Set();
  const commands = input.commands.map((raw) => {
    if (!isRecord(raw)) configError('each CI command must be an object');
    for (const key of Object.keys(raw)) if (!COMMAND_KEYS.has(key)) configError('a CI command contains an unsupported field');
    if (typeof raw.id !== 'string' || !ID_RE.test(raw.id)) configError('each CI command needs a short id');
    if (seenIds.has(raw.id)) configError('CI command ids must be unique');
    seenIds.add(raw.id);
    if (!LOCAL_CI_CHECK_CATEGORIES.includes(raw.category)) configError('CI command category is not a Local CI check category');
    if (seenChecks.has(`${raw.category}\u0000${raw.id}`)) configError('duplicate CI check id within a category');
    seenChecks.add(`${raw.category}\u0000${raw.id}`);
    const commandTimeout = raw.timeoutMs === undefined ? timeoutMs : raw.timeoutMs;
    if (!Number.isInteger(commandTimeout) || commandTimeout < MIN_TIMEOUT_MS || commandTimeout > MAX_TIMEOUT_MS) {
      configError('command timeoutMs must be an integer within the supported bounds');
    }
    const expectExitCode = raw.expectExitCode === undefined ? 0 : raw.expectExitCode;
    if (!Number.isInteger(expectExitCode) || expectExitCode < 0 || expectExitCode > 255) {
      configError('command expectExitCode must be an integer 0..255');
    }
    return Object.freeze({
      id: raw.id,
      category: raw.category,
      argv: normalizeArgv(raw.argv),
      timeoutMs: commandTimeout,
      expectExitCode,
    });
  });

  const body = Object.freeze({
    schema: MERGE_TRAIN_CI_CONFIG_SCHEMA,
    suiteId: input.suiteId,
    deviceId: input.deviceId,
    timeoutMs,
    maxOutputBytes,
    commands: Object.freeze(commands),
  });
  const configDigest = localCISha256(body);
  return Object.freeze({ ...body, configDigest });
}

/** Read + validate the trusted owner CI config file (bounded, local only). */
export function readMergeTrainCiConfigFile(path) {
  if (typeof path !== 'string' || !path.trim()) {
    throw new MergeTrainCiConfigError('merge_train/ci_config_unreadable', 'a CI config file path is required');
  }
  let text;
  try {
    const stat = statSync(path);
    if (!stat.isFile() || stat.size > CI_CONFIG_MAX_BYTES) {
      throw new MergeTrainCiConfigError('merge_train/ci_config_unreadable', 'CI config file is missing or too large');
    }
    text = readFileSync(path, 'utf8');
  } catch (error) {
    if (error instanceof MergeTrainCiConfigError) throw error;
    throw new MergeTrainCiConfigError('merge_train/ci_config_unreadable', 'the CI config file could not be read');
  }
  let parsed;
  try { parsed = JSON.parse(text); } catch {
    throw new MergeTrainCiConfigError('merge_train/ci_config_invalid', 'the CI config file is not valid JSON');
  }
  return normalizeMergeTrainCiConfig(parsed);
}

const sha256Hex = (value) => createHash('sha256').update(value).digest('hex');

function nowValue(now, fallback) {
  const raw = typeof now === 'function' ? now() : now;
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  if (raw instanceof Date && Number.isFinite(raw.getTime())) return raw.getTime();
  if (typeof raw === 'string' && raw.trim()) {
    const parsed = Date.parse(raw);
    if (Number.isFinite(parsed)) return parsed;
  }
  if (fallback !== undefined) return fallback;
  throw new MergeTrainCiConfigError('merge_train/invalid_clock', 'the merge-train CI clock returned an invalid time');
}

function safeCiEnv(scratchDir) {
  // Deliberately built from scratch: no SHALL_* / provider / cloud / proxy /
  // token variables, no NODE_OPTIONS or NODE_PATH, no inherited test context.
  const path = typeof process.env.PATH === 'string' && process.env.PATH.includes('/')
    ? process.env.PATH : '/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin';
  return {
    PATH: path,
    HOME: scratchDir,
    TMPDIR: scratchDir,
    LANG: 'C.UTF-8',
    LC_ALL: 'C.UTF-8',
    TZ: 'UTC',
    NO_COLOR: '1',
    FORCE_COLOR: '0',
    NODE_ENV: 'test',
    GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
  };
}

function gitProbe(workspacePath, args) {
  const res = spawnSync('git', ['-C', workspacePath, ...args], {
    encoding: 'utf8', timeout: 15_000, maxBuffer: 1024 * 1024,
    env: { PATH: process.env.PATH ?? '/usr/bin:/bin', GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
    shell: false,
  });
  if (res.error || res.status !== 0) return null;
  return String(res.stdout ?? '').trim().toLowerCase();
}

function positionalFilesInsideWorkspace(argv, workspacePath) {
  let workspaceReal;
  try { workspaceReal = realpathSync(workspacePath); } catch { return { ok: false, detail: 'the composed worktree path is missing' }; }
  for (const arg of argv.slice(1)) {
    if (arg.startsWith('-')) continue;
    // Resolve against the canonical workspace path so macOS /var -> /private/var
    // symlinks do not look like an escape.
    const full = resolve(workspaceReal, arg);
    const rel = relative(workspaceReal, full);
    if (!full.startsWith(workspaceReal + sep) || rel.startsWith('..') || isAbsolute(rel)) {
      return { ok: false, detail: 'a configured CI path resolves outside the composed worktree' };
    }
    let real;
    try { real = realpathSync(full); } catch { return { ok: false, detail: `configured CI path is missing: ${arg}` }; }
    if (real !== workspaceReal && !real.startsWith(workspaceReal + sep)) {
      return { ok: false, detail: 'a configured CI path escapes the composed worktree through a symlink' };
    }
  }
  return { ok: true };
}

function runCiCommand(command, { workspacePath, env, maxOutputBytes, now }) {
  return new Promise((resolveCommand) => {
    let startedAt;
    try { startedAt = now(); } catch (error) {
      resolveCommand({ id: command.id, category: command.category, argv: [...command.argv], pass: false, detail: 'invalid clock' });
      return;
    }
    let child;
    try {
      child = spawn(process.execPath, command.argv.slice(1), {
        cwd: workspacePath, env, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch {
      resolveCommand({
        id: command.id, category: command.category, argv: [...command.argv], expectedExitCode: command.expectExitCode,
        startedAt: new Date(startedAt).toISOString(), endedAt: new Date(startedAt).toISOString(), durationMs: 0,
        exitCode: null, signal: null, timedOut: false, outputLimitExceeded: false,
        stdoutBytes: 0, stderrBytes: 0, stdoutSha256: 'sha256:' + sha256Hex(''), stderrSha256: 'sha256:' + sha256Hex(''),
        outputDigest: 'sha256:' + sha256Hex(''), pass: false, status: 'fail', detail: 'spawn_failed',
      });
      return;
    }
    const stdoutHash = createHash('sha256');
    const stderrHash = createHash('sha256');
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let boundedBytes = 0;
    let outputLimitExceeded = false;
    let timedOut = false;
    let settled = false;
    let exitCode = null;
    let signal = null;
    let spawnError = null;

    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill('SIGKILL'); } catch { /* already gone */ }
    }, command.timeoutMs);

    const onData = (which, chunk) => {
      if (settled) return;
      const remaining = maxOutputBytes - boundedBytes;
      const take = chunk.length <= remaining ? chunk : chunk.subarray(0, Math.max(0, remaining));
      if (which === 'stdout') { stdoutBytes += chunk.length; stdoutHash.update(take); } else { stderrBytes += chunk.length; stderrHash.update(take); }
      boundedBytes += take.length;
      if (chunk.length > take.length) {
        outputLimitExceeded = true;
        try { child.kill('SIGKILL'); } catch { /* already gone */ }
      }
    };
    child.stdout.on('data', (chunk) => onData('stdout', chunk));
    child.stderr.on('data', (chunk) => onData('stderr', chunk));
    child.on('error', (error) => { spawnError = String(error?.code ?? 'spawn_error'); });
    child.on('close', (code, closeSignal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      exitCode = Number.isInteger(code) ? code : null;
      signal = closeSignal ?? null;
      let endedAt;
      try { endedAt = now(); } catch { endedAt = startedAt; }
      const durationMs = Math.max(0, endedAt - startedAt);
      const stdoutSha256 = `sha256:${stdoutHash.digest('hex')}`;
      const stderrSha256 = `sha256:${stderrHash.digest('hex')}`;
      const outputDigest = `sha256:${sha256Hex(`${stdoutSha256}\n${stderrSha256}`)}`;
      const pass = !spawnError && !timedOut && !outputLimitExceeded && signal === null && exitCode === command.expectExitCode;
      let detail = null;
      if (spawnError) detail = `spawn_failed:${spawnError}`;
      else if (timedOut) detail = 'timeout';
      else if (outputLimitExceeded) detail = 'output_limit_exceeded';
      else if (signal !== null) detail = 'terminated_by_signal';
      else if (!pass) detail = `exit_code_${exitCode === null ? 'null' : exitCode}_expected_${command.expectExitCode}`;
      resolveCommand({
        id: command.id, category: command.category, argv: [...command.argv], expectedExitCode: command.expectExitCode,
        startedAt: new Date(startedAt).toISOString(), endedAt: new Date(endedAt).toISOString(), durationMs,
        exitCode, signal, timedOut, outputLimitExceeded,
        stdoutBytes, stderrBytes, stdoutSha256, stderrSha256, outputDigest,
        pass, status: pass ? 'pass' : 'fail', detail,
      });
    });
  });
}

/**
 * Deterministic local CI for the composed disposable worktree.
 * Returns a result shaped for `normalizeLocalMergeTrainCiResult` (status
 * pass/fail + measured facts) and for the evidence builder below.
 */
export function createMergeTrainCiRunner({ ciConfig, now = () => Date.now() } = {}) {
  const config = normalizeMergeTrainCiConfig(ciConfig);
  const clock = () => nowValue(now);
  const hostArchitecture = HOST_ARCHITECTURE;
  const supportedArch = ['arm64', 'x86_64'].includes(hostArchitecture);

  return async function mergeTrainCiRunner(ctx = {}) {
    const startedAt = clock();
    const base = {
      schema: MERGE_TRAIN_CI_RUN_SCHEMA,
      suiteId: config.suiteId,
      configDigest: config.configDigest,
      architecture: hostArchitecture,
      os: process.platform,
      runtimeVersions: { node: process.version },
      toolchainVersions: {},
      startedAt: new Date(startedAt).toISOString(),
    };
    const failed = (detail, extra = {}) => {
      const endedAt = clock();
      return {
        ...base, status: 'fail', detail,
        endedAt: new Date(endedAt).toISOString(), durationMs: Math.max(0, endedAt - startedAt),
        commands: [], checks: [], logDigest: null, artifactHashes: null, ...extra,
      };
    };
    if (!supportedArch) return failed(`unsupported_host_architecture:${hostArchitecture}`);
    const workspacePath = ctx.workspacePath;
    if (typeof workspacePath !== 'string' || !isAbsolute(workspacePath) || !existsSync(workspacePath)) {
      return failed('composed_worktree_missing');
    }
    if (typeof ctx.commitSha !== 'string' || !GIT_SHA_RE.test(ctx.commitSha)
      || typeof ctx.treeHash !== 'string' || !GIT_SHA_RE.test(ctx.treeHash)) {
      return failed('composed_commit_or_tree_invalid');
    }
    const head = gitProbe(workspacePath, ['rev-parse', 'HEAD']);
    const tree = gitProbe(workspacePath, ['rev-parse', 'HEAD^{tree}']);
    if (head !== ctx.commitSha || tree !== ctx.treeHash) {
      return failed('composed_worktree_does_not_match_commit_and_tree');
    }

    let scratchDir;
    try { scratchDir = mkdtempSync(join(tmpdir(), 'shall-mt-ci-env-')); } catch { scratchDir = tmpdir(); }
    const env = safeCiEnv(scratchDir);
    const commands = [];
    let failedDetail = null;
    try {
      for (const command of config.commands) {
        const filesOk = positionalFilesInsideWorkspace(command.argv, workspacePath);
        if (!filesOk.ok) {
          failedDetail = `command ${command.id}: ${filesOk.detail}`;
          commands.push({
            id: command.id, category: command.category, argv: [...command.argv], expectedExitCode: command.expectExitCode,
            startedAt: new Date(clock()).toISOString(), endedAt: new Date(clock()).toISOString(), durationMs: 0,
            exitCode: null, signal: null, timedOut: false, outputLimitExceeded: false,
            stdoutBytes: 0, stderrBytes: 0, stdoutSha256: `sha256:${sha256Hex('')}`, stderrSha256: `sha256:${sha256Hex('')}`,
            outputDigest: `sha256:${sha256Hex('')}`, pass: false, status: 'fail', detail: filesOk.detail,
          });
          break;
        }
        const result = await runCiCommand(command, {
          workspacePath, env, maxOutputBytes: config.maxOutputBytes, now: clock,
        });
        commands.push(result);
        if (!result.pass) { failedDetail = `command ${command.id}: ${result.detail ?? 'failed'}`; break; }
      }
    } finally {
      if (scratchDir !== tmpdir()) {
        try { rmSync(scratchDir, { recursive: true, force: true }); } catch { /* best effort */ }
      }
    }

    const endedAt = clock();
    const allPassed = commands.length === config.commands.length && commands.every((entry) => entry.pass === true);
    const checks = commands.map((entry) => ({
      id: entry.id, category: entry.category, status: entry.pass === true ? 'pass' : 'fail', mandatory: true,
    }));
    const logDigest = localCISha256({
      schema: 'shall.v7.mergeTrainCi.log.v1',
      suiteId: config.suiteId,
      configDigest: config.configDigest,
      commands: commands.map((entry) => ({
        id: entry.id, category: entry.category, argv: entry.argv,
        exitCode: entry.exitCode ?? null, signal: entry.signal ?? null,
        timedOut: entry.timedOut === true, outputLimitExceeded: entry.outputLimitExceeded === true,
        stdoutSha256: entry.stdoutSha256, stderrSha256: entry.stderrSha256,
        stdoutBytes: entry.stdoutBytes, stderrBytes: entry.stderrBytes,
      })),
    });
    return {
      ...base,
      status: allPassed ? 'pass' : 'fail',
      detail: allPassed
        ? `suite ${config.suiteId}: ${commands.length} trusted CI check(s) passed`
        : (failedDetail ?? `suite ${config.suiteId}: trusted CI failed`),
      endedAt: new Date(endedAt).toISOString(),
      durationMs: Math.max(0, endedAt - startedAt),
      commands,
      checks,
      logDigest,
      artifactHashes: { 'merge-train-ci-log': logDigest },
    };
  };
}

// ---------------------------------------------------------------------------
// Composed-candidate review authorization lookup (persisted integration doc)
// ---------------------------------------------------------------------------

/**
 * Find a live owner composed-candidate review authorization in the persisted
 * integration doc that covers the requested exact queue state / base / policy
 * (and, when given, a candidate or the actual composed entry list).
 *
 * The authorization is NOT a copy of a source-candidate review: it is the
 * server-recorded result of the owner's explicit review action on the exact
 * queued change set (see lifecycleIntegration.reviewMergeTrain). During a
 * train it is materialised as an approval record for the EXACT composed commit
 * the engine produced from those sources.
 */
export function findMergeTrainReviewAuthorization(doc, query = {}) {
  const {
    repository, targetBranch, baseSha, policy, nowMs, queueDigest, entries, candidate,
  } = query;
  const list = Array.isArray(doc?.mergeTrainReviewAuthorizations) ? doc.mergeTrainReviewAuthorizations : [];
  const policyDigest = isRecord(policy) ? localCISha256(policy) : null;
  for (let index = list.length - 1; index >= 0; index -= 1) {
    const review = list[index];
    if (!isRecord(review) || review.schema !== V7_MERGE_TRAIN_REVIEW_SCHEMA) continue;
    if (typeof review.authorizationId !== 'string' || !review.authorizationId) continue;
    if (typeof review.actorUserId !== 'string' || !review.actorUserId) continue;
    if (repository !== undefined && review.repository !== repository) continue;
    if (review.targetBranch !== targetBranch) continue;
    if (review.baseSha !== baseSha) continue;
    if (policyDigest !== null && review.policyDigest !== policyDigest) continue;
    if (queueDigest !== undefined && review.queueDigest !== queueDigest) continue;
    const expiresMs = Date.parse(review.expiresAt);
    if (!Number.isFinite(expiresMs) || expiresMs <= nowMs) continue;
    const approvedMs = Date.parse(review.approvedAt);
    if (!Number.isFinite(approvedMs) || approvedMs > nowMs + 60_000) continue;
    if (!Array.isArray(review.entries)) continue;

    if (candidate) {
      const wantedId = candidate.id ?? candidate.candidateId;
      const match = review.entries.find((entry) => isRecord(entry) && entry.candidateId === wantedId);
      if (!match) continue;
      if (match.candidateSha !== candidate.candidateSha || match.treeHash !== candidate.treeHash) continue;
    }
    if (Array.isArray(entries)) {
      let lastIndex = -1;
      let covered = true;
      for (const entry of entries) {
        const candidateId = entry?.candidateId ?? null;
        const sourceSha = entry?.sourceCommitSha ?? entry?.commitSha ?? entry?.candidateSha ?? null;
        const sourceTree = entry?.sourceTreeHash ?? entry?.treeHash ?? null;
        const at = review.entries.findIndex((item) => isRecord(item) && item.candidateId === candidateId);
        if (at < 0 || at <= lastIndex) { covered = false; break; }
        const authorized = review.entries[at];
        if (authorized.candidateSha !== sourceSha || authorized.treeHash !== sourceTree) { covered = false; break; }
        lastIndex = at;
      }
      if (!covered) continue;
    }
    return review;
  }
  return null;
}

function openFindingsForCandidate(doc, lifecycle, candidateId) {
  if (!lifecycle || typeof lifecycle.getRun !== 'function' || !isRecord(doc?.bindings)) return [];
  const bindings = Object.entries(doc.bindings).filter(([, binding]) => isRecord(binding) && binding.candidateId === candidateId);
  const findings = [];
  for (const [runId] of bindings) {
    let run;
    try { run = lifecycle.getRun(runId); } catch { continue; }
    if (!Array.isArray(run?.findings)) continue;
    for (const finding of run.findings) {
      if (!isRecord(finding) || finding.stale === true || finding.status !== 'open') continue;
      findings.push({ code: 'lifecycle/open_finding', id: typeof finding.id === 'string' ? finding.id.slice(0, 120) : null });
      if (findings.length >= 50) return findings;
    }
  }
  return findings;
}

// ---------------------------------------------------------------------------
// Provider factory
// ---------------------------------------------------------------------------

/**
 * Build the real provider consumed by lifecycleIntegration.runLocalMergeTrain
 * through the W805 mergeTrainProvider contract.
 *
 * @param {object} options
 * @param {() => object} options.getIntegrationDoc  read the PERSISTED integration doc (lifecycle doc owned by lifecycleIntegration)
 * @param {object} options.lifecycle                createV7LifecycleRuntime() instance (read-only getRun)
 * @param {object} options.evidenceStore            localCIEvidenceStore (owner policy)
 * @param {object} options.ciConfig                 trusted server-side CI config (see normalizeMergeTrainCiConfig)
 * @param {Function} [options.now]                  server clock
 */
export function createMergeTrainProviderRuntime({
  getIntegrationDoc, lifecycle = null, evidenceStore = null, ciConfig, now = () => Date.now(), writerId = null,
} = {}) {
  if (typeof getIntegrationDoc !== 'function') {
    throw new MergeTrainCiConfigError('merge_train/provider_config_invalid', 'getIntegrationDoc must be a function');
  }
  if (!evidenceStore || typeof evidenceStore.getPolicy !== 'function') {
    throw new MergeTrainCiConfigError('merge_train/provider_config_invalid', 'the owner Local CI evidence store is required');
  }
  const config = normalizeMergeTrainCiConfig(ciConfig);
  const clock = () => nowValue(now);
  const readDoc = () => getIntegrationDoc();
  const readPolicy = () => evidenceStore.getPolicy();
  const ciRunner = createMergeTrainCiRunner({ ciConfig: config, now });
  const hostArchitecture = HOST_ARCHITECTURE;

  const admission = ({ candidate, queue, repository, targetBranch, run, binding, runId }) => {
    if (!isRecord(candidate) || typeof candidate.id !== 'string') return null;
    if (!isRecord(run) || !isRecord(binding)) return null;
    if (binding.candidateId !== candidate.id) return null;
    if (run.integration?.candidateId !== candidate.id) return null;
    if (binding.repository !== repository || binding.targetBranch !== targetBranch) return null;
    const repoRoot = binding.repositoryRoot;
    let treeHash = null;
    if (typeof repoRoot === 'string' && repoRoot) {
      treeHash = gitProbe(repoRoot, ['rev-parse', '--verify', '--quiet', `${candidate.candidateSha}^{tree}`]);
    }
    if (typeof treeHash !== 'string' || !GIT_SHA_RE.test(treeHash)) return null;

    const lastResult = isRecord(run.reviewState) ? run.reviewState.lastResult : null;
    const reviewed = isRecord(lastResult) && lastResult.verdict === 'pass'
      && run.reviewState?.needsRereview !== true
      && isRecord(run.review) && typeof run.review.identity === 'string' && run.review.identity.trim().length > 0;
    const eligible = run.status === 'ready_for_integration' && !run.stop
      && isRecord(run.authorization) && !run.authorization.revokedAt;

    let gateDecision = null;
    if (reviewed && eligible) {
      let policy = null;
      let doc = null;
      let queueDigest;
      try { policy = readPolicy(); } catch { policy = null; }
      try { doc = readDoc(); queueDigest = integrationQueueDigest(doc.queue); } catch { doc = null; }
      if (doc && isRecord(policy)) {
        const review = findMergeTrainReviewAuthorization(doc, {
          repository, targetBranch, baseSha: queue?.baseSha, policy, nowMs: clock(), queueDigest,
          candidate: { id: candidate.id, candidateSha: candidate.candidateSha, treeHash },
        });
        if (review) {
          gateDecision = {
            decision: 'pass',
            code: 'owner_composed_candidate_review',
            authorizationId: review.authorizationId,
            queueDigest: review.queueDigest,
          };
        }
      }
    }
    return {
      branch: `lifecycle/${candidate.id}`,
      treeHash,
      reviewed,
      eligible,
      gateDecision,
      requiredEvidence: [],
      satisfiedEvidence: [],
    };
  };

  const preflight = ({ repository, targetBranch, liveTipSha, policy, now }) => {
    const doc = readDoc();
    const queue = getIntegrationQueue(doc.queue, { repository, targetBranch });
    if (!queue) {
      return { ok: false, code: 'merge_train/queue_missing', message: 'no integration queue exists for this repository and targetBranch', details: {} };
    }
    const queuedIds = queue.candidateOrder.filter((candidateId) => queue.candidates[candidateId]?.status === 'queued');
    if (queuedIds.length === 0) return { ok: true };
    if (!isRecord(policy)) {
      return { ok: false, code: 'merge_train/policy_missing', message: 'an owner-configured Local CI merge policy is required for the merge train', details: { missingProducers: ['owner_policy'] } };
    }
    const nowMs = nowValue(now, clock());
    const queueDigest = integrationQueueDigest(doc.queue);
    const baseSha = typeof liveTipSha === 'string' && liveTipSha ? liveTipSha : queue.baseSha;
    const review = findMergeTrainReviewAuthorization(doc, {
      repository, targetBranch, baseSha, policy, nowMs, queueDigest,
    });
    if (!review) {
      return {
        ok: false,
        code: 'merge_train/composed_review_required',
        message: 'the queued change set has no live owner composed-candidate review authorization for the current queue state/base/policy; an owner must POST /api/v1/v7/local-ci/merge-train/review before the composed train may run',
        details: { missingProducers: ['composed_candidate_owner_review'], requiredAction: 'POST /api/v1/v7/local-ci/merge-train/review' },
      };
    }
    return { ok: true, reviewAuthorizationId: review.authorizationId, queueDigest };
  };

  const gateInputFor = (ctx = {}) => {
    const policy = isRecord(ctx.policy) ? ctx.policy : null;
    if (!policy) throw new Error('merge_train/gate_input_policy_missing');
    const ciResult = isRecord(ctx.ciResult) ? ctx.ciResult : null;
    if (!ciResult || ciResult.status !== 'pass') throw new Error('merge_train/gate_input_ci_not_passed');
    if (ciResult.suiteId !== config.suiteId || ciResult.configDigest !== config.configDigest) {
      throw new Error('merge_train/gate_input_ci_result_unrecognised');
    }
    if (ciResult.architecture !== hostArchitecture || ciResult.os !== process.platform) {
      throw new Error('merge_train/gate_input_ci_architecture_mismatch');
    }
    if (!Array.isArray(ciResult.commands) || ciResult.commands.length !== config.commands.length
      || !Array.isArray(ciResult.checks) || ciResult.checks.length !== config.commands.length) {
      throw new Error('merge_train/gate_input_ci_result_incomplete');
    }
    for (const command of config.commands) {
      const measured = ciResult.commands.find((entry) => isRecord(entry) && entry.id === command.id && entry.category === command.category);
      if (!measured || measured.pass !== true || measured.status !== 'pass') {
        throw new Error('merge_train/gate_input_ci_result_incomplete');
      }
      if (measured.exitCode !== command.expectExitCode || measured.timedOut === true || measured.outputLimitExceeded === true) {
        throw new Error('merge_train/gate_input_ci_result_invalid');
      }
      const measuredCheck = ciResult.checks.find((check) => isRecord(check)
        && check.id === command.id && check.category === command.category);
      if (!measuredCheck || measuredCheck.status !== 'pass') {
        throw new Error('merge_train/gate_input_ci_result_incomplete');
      }
    }
    const startedMs = Date.parse(ciResult.startedAt);
    const endedMs = Date.parse(ciResult.endedAt);
    if (!Number.isFinite(startedMs) || !Number.isFinite(endedMs) || endedMs < startedMs) {
      throw new Error('merge_train/gate_input_ci_timestamps_invalid');
    }
    if (typeof ciResult.logDigest !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(ciResult.logDigest)) {
      throw new Error('merge_train/gate_input_ci_log_digest_invalid');
    }
    if (!isRecord(ciResult.artifactHashes) || ciResult.artifactHashes['merge-train-ci-log'] !== ciResult.logDigest) {
      throw new Error('merge_train/gate_input_ci_artifact_digest_invalid');
    }

    let doc;
    try { doc = readDoc(); } catch { doc = null; }
    if (!doc) throw new Error('merge_train/gate_input_integration_state_unavailable');
    const nowMs = clock();
    const review = findMergeTrainReviewAuthorization(doc, {
      targetBranch: ctx.targetBranch ?? ctx.branch,
      baseSha: ctx.baseSha,
      policy,
      nowMs,
      queueDigest: integrationQueueDigest(doc.queue),
      entries: Array.isArray(ctx.entries) ? ctx.entries : null,
    });
    if (!review) throw new Error('merge_train/composed_review_missing');

    const configHashes = {
      'merge-train:ci-config': config.configDigest,
      'merge-train:policy': localCISha256(policy),
    };
    const lockfileHashes = { 'git:tree': ctx.treeHash };
    const runtimeVersions = { node: process.version };
    const toolchainVersions = {};
    const checks = ciResult.checks.map((check) => ({
      id: check.id, category: check.category, status: check.status, mandatory: true,
    }));
    const evidence = createLocalCIEvidence({
      evidenceId: `merge-train-ci:${ctx.trainId}:${ctx.attempt}:${ctx.ciAttempt}:${hostArchitecture}`,
      repoId: ctx.repoId,
      branch: ctx.branch ?? ctx.targetBranch,
      commitSha: ctx.commitSha,
      treeHash: ctx.treeHash,
      baseSha: ctx.baseSha,
      candidateId: ctx.trainId,
      mergeTrainId: ctx.trainId,
      deviceId: config.deviceId,
      os: process.platform,
      architecture: hostArchitecture,
      runtimeVersions,
      toolchainVersions,
      lockfileHashes,
      configHashes,
      suiteId: config.suiteId,
      startedAt: ciResult.startedAt,
      endedAt: ciResult.endedAt,
      checks,
      artifactHashes: { 'merge-train-ci-log': ciResult.logDigest },
      logDigest: ciResult.logDigest,
      policyId: policy.policyId,
      policyVersion: policy.version,
    });

    const blockingFindings = [];
    // Open findings are per source candidate; map them from ctx.entries.
    if (Array.isArray(ctx.entries)) {
      for (const entry of ctx.entries) {
        for (const finding of openFindingsForCandidate(doc, lifecycle, entry.candidateId)) {
          if (blockingFindings.length >= 50) break;
          blockingFindings.push(finding);
        }
        if (blockingFindings.length >= 50) break;
      }
    }

    const reviewRequirement = {
      id: `owner-composed-review:${review.authorizationId}:${ctx.commitSha}`,
      reviewerId: review.actorUserId,
      role: review.role ?? 'owner',
      state: 'approved',
      commitSha: ctx.commitSha,
      at: review.approvedAt,
      source: 'owner-composed-candidate-review',
      authorizationId: review.authorizationId,
    };
    const ownership = {
      ownerId: review.actorUserId,
      taskId: ctx.trainId,
      branch: ctx.branch ?? ctx.targetBranch,
      status: 'active',
    };
    const authorization = {
      authorizationId: `owner-composed-merge:${review.authorizationId}:${ctx.trainId}:${ctx.commitSha.slice(0, 16)}`,
      actorId: review.actorUserId,
      role: review.role ?? 'owner',
      commitSha: ctx.commitSha,
      baseSha: ctx.baseSha,
      policyId: policy.policyId,
      policyVersion: policy.version,
      issuedAt: review.approvedAt,
      expiresAt: review.expiresAt,
    };
    return {
      evidenceSet: [evidence],
      candidate: {
        configHashes,
        lockfileHashes,
        runtimeVersions,
        toolchainVersions,
        taskId: ctx.trainId,
        authorId: review.actorUserId,
      },
      requirements: {
        reviews: [reviewRequirement],
        ownership,
        authorization,
        blockingFindings,
      },
    };
  };

  const describe = () => ({
    schema: MERGE_TRAIN_PROVIDER_INFO_SCHEMA,
    kind: 'local-ci-composed-runner',
    configured: true,
    suiteId: config.suiteId,
    configDigest: config.configDigest,
    architecture: hostArchitecture,
    os: process.platform,
    commandCount: config.commands.length,
    timeoutMs: config.timeoutMs,
    maxOutputBytes: config.maxOutputBytes,
    composedReviewRequired: true,
    ...(typeof writerId === 'string' && writerId ? { writerId } : {}),
  });

  // W813 — the trusted CI command allowlist exposed to the server-owned
  // delivery-evidence workflow (it only names command ids; commands/argv
  // remain server-side config and are never accepted from a request).
  const deliveryEvidenceConfig = () => ({
    schema: 'shall.v7Lifecycle.mergeTrain.deliveryEvidenceConfig.v1',
    suiteId: config.suiteId,
    configDigest: config.configDigest,
    architecture: hostArchitecture,
    os: process.platform,
    commands: config.commands.map((command) => ({
      id: command.id, category: command.category, argv: [...command.argv],
      timeoutMs: command.timeoutMs, expectExitCode: command.expectExitCode,
    })),
  });

  return {
    schema: MERGE_TRAIN_PROVIDER_INFO_SCHEMA,
    admission,
    ciRunner,
    gateInputFor,
    preflight,
    policy: () => readPolicy(),
    describe,
    deliveryEvidenceConfig,
  };
}
