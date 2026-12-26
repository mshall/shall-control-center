#!/usr/bin/env node
// w819 — P0 DISTRIBUTED-CI-RUNNER: real distributed local CI execution.
//
// What this does (controller side, local-only, zero spend):
//   1. fixes an explicit source root + commit (must equal HEAD) and its tree;
//   2. measures real Device A (this Mac) and Device B (SSH alias
//      `vanthor-intel-worker`, BatchMode + strict host-key checking) telemetry;
//   3. feeds those measurements to the existing pure planner
//      `packages/shall-product/src/ciWorkloadPlacement.js`;
//   4. for a placed x86_64 unit job, makes the exact commit available on B as a
//      git worktree under ~/vanthor/work/vanthor-<full sha> (incremental git
//      bundle -> ~/vanthor/repos/vanthor.git -> detached worktree, SOURCE_COMMIT
//      written, file hashes verified against the local git tree);
//   5. runs the real pure test files on B with the EXISTING w786 runner
//      (~/vanthor/worker/vanthor-remote-job-runner.mjs, digest checked); that
//      runner owns the idempotent jobId marker/result protocol;
//   6. polls/resumes over SSH without duplicating a terminal job, fetches the
//      real TAP/stdout/stderr/result, checks digests + host facts + source
//      integrity, and
//   7. seals a `shall.localCI.evidence.v1` record bound to the exact commit/tree
//      with w781's createLocalCIEvidence + validateLocalCIEvidence.
//
// Remote writes are confined to ~/vanthor/work, ~/vanthor/evidence and
// ~/vanthor/repos.  The runner never writes outside those roots (an alternate
// w786 runner copy, only if the installed one is missing/differs, is written
// under ~/vanthor/work/runner).
//
// This is NOT a general scheduler: it plans one explicit workload through the
// existing pure planner and executes it when the planner says `placed`.
//
// Usage:
//   node scripts/local/distributed-ci-runner.mjs \
//     --job-id w819-distributed-ci-b467ecc0-r235 \
//     --commit b467ecc05a4fc34d23835e6bbee9db89a77a645a \
//     --evidence-dir reports/evidence/distributed-ci-real-r235 \
//     [--suite-id distributed-ci-pure-suite] [--files a,b] [--plan-only]
//   node scripts/local/distributed-ci-runner.mjs \
//     --job-id w828-distributed-ci-e3d06c62-r237 \
//     --commit e3d06c629471899d19cf2804aa5cd6487b01ecf5 \
//     --suite device-b-expanded-pure-suite \
//     --evidence-dir reports/evidence/device-b-distributed-ci-r237
//
// Exit codes: 0 = completed + evidence valid + tests pass; 4 = placement
// deferred / tests failed (evidence still written for an executed job);
// 2 = usage; 3 = remote transport/deadline; 6 = error.

import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  planCIWorkloadPlacement,
  CI_WORKLOAD_PLACEMENT_REASONS,
} from '../../packages/shall-product/src/ciWorkloadPlacement.js';
import {
  createLocalCIEvidence,
  validateLocalCIEvidence,
  localCISha256,
} from '../../packages/shall-product/src/localCIEvidenceGate.js';
import { deriveLocalCIRepoId } from '../../apps/local-runtime/src/localCIMergeGateIntegrator.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const DISTRIBUTED_CI_REPO_ROOT = path.resolve(HERE, '../..');
export const DISTRIBUTED_CI_SUITE_ID = 'distributed-ci-pure-suite';
export const DISTRIBUTED_CI_TEST_FILES = Object.freeze([
  'packages/shall-product/test/ciCachePolicy.test.js',
  'packages/shall-product/test/changeImpactPlanner.test.js',
  'packages/shall-product/test/contextCompressionPlanner.test.js',
  'packages/shall-product/test/ciWorkloadPlacement.test.js',
]);
export const DISTRIBUTED_CI_DEFAULT_SSH_HOST = 'vanthor-intel-worker';
export const DISTRIBUTED_CI_DEFAULT_REMOTE_ROOT = '~/vanthor';
export const DISTRIBUTED_CI_NODE_BIN = '/usr/local/bin/node';
export const DISTRIBUTED_CI_SUITES_DIR = path.join(HERE, 'distributed-ci-suites');
export const DISTRIBUTED_CI_SUITE_SPEC_SCHEMA = 'w819.distributed-ci.suite.v1';
export const DISTRIBUTED_CI_SUITE_NAME_RE = /^[a-z0-9][a-z0-9-]{2,63}$/;
export const DISTRIBUTED_CI_SUITE_ID_RE = /^[a-z0-9][a-z0-9-]{2,79}$/;
export const DISTRIBUTED_CI_SSH_OPTIONS = Object.freeze([
  '-o', 'BatchMode=yes',
  '-o', 'StrictHostKeyChecking=yes',
  '-o', 'ForwardAgent=no',
  '-o', 'IdentitiesOnly=yes',
  '-o', 'PasswordAuthentication=no',
  '-o', 'KbdInteractiveAuthentication=no',
  '-o', 'ConnectTimeout=15',
  '-o', 'ServerAliveInterval=15',
  '-o', 'ServerAliveCountMax=3',
]);
const JOB_ID_RE = /^[a-z0-9][a-z0-9-]{2,63}$/;
const TEST_FILE_RE = /^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*\.test\.js$/;
const SHA40_RE = /^[0-9a-f]{40}$/;
const MIB = 1024 ** 2;
const GIB = 1024 ** 3;
const RUNNER_LOCAL_PATH = path.join(HERE, 'vanthor-remote-job-runner.mjs');

const USAGE = `w819 distributed CI runner (local-only; existing SSH alias only)

Required:
  --job-id <id>            lowercase [a-z0-9-], 3..64 chars (w786 jobId rule)
  [--commit <sha>]         commit to run; defaults to HEAD; MUST equal HEAD
  [--source-root <dir>]    local git worktree/repository (default: this repo)
  [--evidence-dir <dir>]   output dir (default: reports/evidence/distributed-ci-real-<sha7>)

Optional:
  --suite-id <id>          default: ${DISTRIBUTED_CI_SUITE_ID}
  --files <a,b>            test files (default: the built-in four-file pure suite)
  --suite <name>           load suiteId + files from scripts/local/distributed-ci-suites/<name>.json
                           (data-only spec; cannot be combined with --files or --suite-id)
  --ssh-host <alias>       default: ${DISTRIBUTED_CI_DEFAULT_SSH_HOST}
  --remote-root <path>     default: ~/vanthor
  --timeout-ms <n>         node --test timeout (default 120000)
  --max-attempts <n>       max start attempts for a dead/missing marker (default 3)
  --poll-interval-ms <n>   default 1000
  --deadline-ms <n>        overall wait deadline (default 900000)
  --plan-only              collect telemetry + plan, then stop before remote sync
  --allow-duplicate        pass allowDuplicate to the planner (same fingerprint may run again)
  --help
`;

export class UsageError extends Error {}
class RemoteRunnerError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'RemoteRunnerError';
    this.code = code;
  }
}

let failureEvidenceDir = null;
let currentStage = 'init';

// ---------------------------------------------------------------------------
// Primitive helpers (pure)
// ---------------------------------------------------------------------------

export function sha256Hex(value) {
  return createHash('sha256').update(value).digest('hex');
}

export function sha256Digest(value) {
  return `sha256:${sha256Hex(value)}`;
}

function formatError(error) {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

function clip(text, max = 500) {
  const s = String(text);
  if (s.length <= max) return s;
  return `${s.slice(0, max - 1)}…`;
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function q(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
  return file;
}

function writeText(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, value);
  return file;
}

function parseArgs(argv) {
  const opts = { _: [] };
  const booleans = new Set(['help', 'plan-only', 'allow-duplicate']);
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) { opts._.push(arg); continue; }
    const eq = arg.indexOf('=');
    const rawKey = eq >= 0 ? arg.slice(2, eq) : arg.slice(2);
    const key = rawKey.replace(/-([a-z0-9])/g, (_, c) => c.toUpperCase());
    if (booleans.has(rawKey)) {
      opts[key] = eq >= 0 ? !['0', 'false', 'no'].includes(arg.slice(eq + 1).toLowerCase()) : true;
      continue;
    }
    let value;
    if (eq >= 0) value = arg.slice(eq + 1);
    else {
      value = argv[i + 1];
      if (value === undefined) throw new UsageError(`--${rawKey} needs a value`);
      i += 1;
    }
    opts[key] = value;
  }
  return opts;
}

function intOption(opts, key, fallback) {
  if (opts[key] === undefined) return fallback;
  const n = Number(opts[key]);
  if (!Number.isFinite(n) || n <= 0) throw new UsageError(`--${key} must be a positive number`);
  return Math.floor(n);
}

// ---------------------------------------------------------------------------
// Named suite specs (repo-local, data-only JSON: no command/shell fields)
// ---------------------------------------------------------------------------

export function validateSuiteFiles(files) {
  if (!Array.isArray(files) || files.length === 0 || files.length > 20) {
    throw new UsageError('suite files must be a list of 1..20 test file paths');
  }
  const seen = new Set();
  for (const rel of files) {
    if (typeof rel !== 'string' || !TEST_FILE_RE.test(rel)
      || rel.split('/').some((part) => part === '' || part === '.' || part === '..')) {
      throw new UsageError(`unsafe or unsupported test file path: ${String(rel)}`);
    }
    if (seen.has(rel)) throw new UsageError('duplicate test file paths');
    seen.add(rel);
  }
  return [...files];
}

export function loadDistributedCISuite(name, { suitesDir = DISTRIBUTED_CI_SUITES_DIR } = {}) {
  if (typeof name !== 'string' || !DISTRIBUTED_CI_SUITE_NAME_RE.test(name)) {
    throw new UsageError(`suite name must match ${DISTRIBUTED_CI_SUITE_NAME_RE}`);
  }
  const root = path.resolve(suitesDir);
  const file = path.resolve(root, `${name}.json`);
  if (path.dirname(file) !== root) throw new UsageError(`suite ${name} resolves outside ${root}`);
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    throw new UsageError(`unknown distributed CI suite: ${name}`);
  }
  let parsed;
  try { parsed = JSON.parse(text); } catch { throw new UsageError(`suite ${name}: spec is not valid JSON`); }
  if (!isRecord(parsed) || parsed.schema !== DISTRIBUTED_CI_SUITE_SPEC_SCHEMA) {
    throw new UsageError(`suite ${name}: schema must be ${DISTRIBUTED_CI_SUITE_SPEC_SCHEMA}`);
  }
  if (typeof parsed.suiteId !== 'string' || !DISTRIBUTED_CI_SUITE_ID_RE.test(parsed.suiteId)) {
    throw new UsageError(`suite ${name}: suiteId must match ${DISTRIBUTED_CI_SUITE_ID_RE}`);
  }
  const files = validateSuiteFiles(parsed.files);
  return {
    name,
    suiteId: parsed.suiteId,
    files,
    description: typeof parsed.description === 'string' ? parsed.description : null,
    path: file,
    sha256: sha256Digest(text),
  };
}

export function resolveDistributedCISuite({ suite, suiteId, files }, { suitesDir = DISTRIBUTED_CI_SUITES_DIR } = {}) {
  if (suite !== undefined) {
    if (suiteId !== undefined || files !== undefined) {
      throw new UsageError('--suite cannot be combined with --suite-id or --files');
    }
    const spec = loadDistributedCISuite(String(suite), { suitesDir });
    return { suiteName: spec.name, suiteSpec: spec, suiteId: spec.suiteId, files: spec.files };
  }
  const resolvedFiles = files === undefined
    ? [...DISTRIBUTED_CI_TEST_FILES]
    : validateSuiteFiles(String(files).split(',').map((item) => item.trim()).filter(Boolean));
  return { suiteName: null, suiteSpec: null, suiteId: suiteId ?? DISTRIBUTED_CI_SUITE_ID, files: resolvedFiles };
}

// ---------------------------------------------------------------------------
// Pure telemetry parsers (tested without any clock/network)
// ---------------------------------------------------------------------------

export function parseTapSummary(text) {
  const s = String(text ?? '');
  if (!/^\s*(?:TAP version 13|# Subtest:)/mu.test(s)) return null;
  const values = {};
  for (const line of s.split(/\r?\n/u)) {
    const match = /^# (tests|suites|pass|fail|cancelled|skipped|todo|duration_ms) (\d+(?:\.\d+)?)\s*$/.exec(line.trim());
    if (match) values[match[1]] = Number(match[2]);
  }
  if (values.tests == null || values.pass == null || values.fail == null) return null;
  return {
    tests: values.tests,
    suites: values.suites ?? 0,
    pass: values.pass,
    fail: values.fail,
    cancelled: values.cancelled ?? 0,
    skipped: values.skipped ?? 0,
    todo: values.todo ?? 0,
    durationMs: values.duration_ms ?? null,
    passed: values.fail === 0 && (values.cancelled ?? 0) === 0 && values.pass === values.tests && values.tests > 0,
  };
}

/**
 * Interpret the real `pmset -g therm` output.  `CPU_Speed_Limit` is the
 * machine-reported CPU speed cap (0..100).  We derive a planner thermal state
 * from the observed cap; when no CPU power record exists (as on Device A) the
 * state is null = unknown and the planner must fail closed.
 */
export function parsePmsetTherm(text) {
  const s = String(text ?? '');
  const num = (re) => { const m = re.exec(s); return m ? Number(m[1]) : null; };
  const cpuSpeedLimit = num(/CPU_Speed_Limit\s*=\s*(\d+)/);
  const cpuSchedulerLimit = num(/CPU_Scheduler_Limit\s*=\s*(\d+)/);
  const cpuAvailableCpus = num(/CPU_Available_CPUs\s*=\s*(\d+)/);
  const noWarningRecorded = /No thermal warning level has been recorded/i.test(s);
  let state = null;
  let basis = 'CPU_Speed_Limit was not reported by pmset -g therm (unknown)';
  if (cpuSpeedLimit !== null) {
    const limit = Math.min(cpuSpeedLimit, cpuSchedulerLimit ?? cpuSpeedLimit);
    state = limit >= 100 ? 'nominal' : limit >= 75 ? 'fair' : limit >= 50 ? 'serious' : 'critical';
    basis = `derived from CPU_Speed_Limit ${cpuSpeedLimit} and CPU_Scheduler_Limit ${cpuSchedulerLimit ?? 'n/a'}; noWarningRecorded=${noWarningRecorded}`;
  }
  return { cpuSpeedLimit, cpuSchedulerLimit, cpuAvailableCpus, noWarningRecorded, state, basis };
}

export function parsePmsetBatt(text) {
  const s = String(text ?? '');
  const source = /Now drawing from '([^']+)'/.exec(s)?.[1] ?? null;
  const pct = /(\d+(?:\.\d+)?)%/.exec(s);
  const batteryPercent = pct ? Number(pct[1]) : null;
  let onAc = null;
  if (source !== null) onAc = /AC Power/i.test(source);
  return { source, onAc, batteryPercent };
}

export function parseMemoryPressure(text) {
  const m = /System-wide memory free percentage:\s*(\d+(?:\.\d+)?)%/.exec(String(text ?? ''));
  if (!m) return { freePercent: null, state: null };
  const freePercent = Number(m[1]);
  return {
    freePercent,
    state: freePercent >= 25 ? 'nominal' : freePercent >= 10 ? 'warning' : 'critical',
  };
}

export function parseVmStat(text) {
  const s = String(text ?? '');
  const pageMatch = /page size of (\d+) bytes/i.exec(s);
  const pages = {};
  for (const rawLine of s.split(/\r?\n/)) {
    const m = /^([A-Za-z][A-Za-z ]*?):\s+(\d+)\.?\s*$/.exec(rawLine.trim());
    if (m) pages[m[1].trim()] = Number(m[2]);
  }
  const pageSize = pageMatch ? Number(pageMatch[1]) : 4096;
  const free = pages['Pages free'];
  const inactive = pages['Pages inactive'];
  const speculative = pages['Pages speculative'] ?? 0;
  let availableBytes = null;
  if (Number.isFinite(free) && Number.isFinite(inactive)) {
    availableBytes = (free + inactive + speculative) * pageSize;
  }
  return { pageSize, pages, availableBytes };
}

export function parseShasumOutput(text) {
  const out = {};
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const m = /^([0-9a-f]{64})\s+(.+)$/.exec(line.trim());
    if (m) out[m[2].trim()] = m[1];
  }
  return out;
}

export function parseWorktreeList(text) {
  const out = [];
  let current = {};
  for (const rawLine of String(text ?? '').split('\n')) {
    const line = rawLine.trimEnd();
    if (!line.trim()) {
      if (Object.keys(current).length > 0) out.push(current);
      current = {};
      continue;
    }
    const space = line.indexOf(' ');
    const key = space < 0 ? line : line.slice(0, space);
    const value = space < 0 ? '' : line.slice(space + 1);
    if (key === 'worktree') current.worktree = value;
    else if (key === 'HEAD') current.head = value;
    else if (key === 'branch') current.branch = value;
    else if (key === 'detached') current.detached = true;
    else if (key === 'bare') current.bare = true;
    else if (key === 'prunable' || key === 'locked') current[key] = value || true;
    else current[key] = value;
  }
  if (Object.keys(current).length > 0) out.push(current);
  return out;
}

/**
 * Turn one raw host telemetry document into the exact facts the placement
 * planner consumes.  Nothing is invented: missing probes stay null.
 */
export function deriveTelemetryFacts(raw) {
  const therm = parsePmsetTherm(raw?.tools?.pmsetTherm?.stdout ?? '');
  const power = parsePmsetBatt(raw?.tools?.pmsetBatt?.stdout ?? '');
  const memory = parseMemoryPressure(raw?.tools?.memoryPressure?.stdout ?? '');
  const vm = parseVmStat(raw?.tools?.vmStat?.stdout ?? '');
  const loadAvg = Array.isArray(raw?.loadAvg) ? raw.loadAvg : [];
  const load1 = Number.isFinite(loadAvg[0]) ? loadAvg[0] : null;
  let freeDiskBytes = null;
  if (Number.isFinite(raw?.disk?.bsize) && Number.isFinite(raw?.disk?.bavail)) {
    freeDiskBytes = raw.disk.bsize * raw.disk.bavail;
  }
  const arch = raw?.arch === 'x64' ? 'x86_64' : raw?.arch === 'arm64' ? 'arm64' : (raw?.arch ?? null);
  const osName = raw?.platform === 'darwin' ? 'macos' : (raw?.platform ? String(raw.platform).toLowerCase() : null);
  return {
    hostname: raw?.hostname ?? null,
    arch,
    os: osName,
    osVersion: raw?.osVersion ?? null,
    nodeVersion: raw?.nodeVersion ?? null,
    gitVersion: raw?.gitVersion ?? null,
    cpuCores: raw?.cpuCores ?? null,
    load1,
    loadPerCore: Number.isFinite(load1) && Number.isFinite(raw?.cpuCores) && raw.cpuCores > 0
      ? load1 / raw.cpuCores : null,
    totalMemoryBytes: raw?.totalMemoryBytes ?? null,
    freeMemoryBytes: raw?.freeMemoryBytes ?? null,
    availableMemoryBytes: vm.availableBytes,
    freeDiskBytes,
    thermal: therm.state,
    thermalDetail: therm,
    power: { onAc: power.onAc, batteryPercent: power.batteryPercent },
    powerDetail: power,
    memoryPressure: memory.state,
    memoryPressureDetail: memory,
    vmStatPageSize: vm.pageSize,
    observedAt: raw?.collectedAt ?? null,
  };
}

export function deriveWorkloadFingerprint({ commit, suiteId, files, configDigest }) {
  const sorted = [...files].sort();
  return `w819-ci:${sha256Hex([commit, suiteId, sorted.join('\n'), configDigest].join('\0'))}`;
}

export function buildCIWorkload({ commit, suiteId, files, configDigest, now, estimates, fingerprint, allowDuplicate = false }) {
  return {
    id: `distributed-ci:${suiteId}:${commit.slice(0, 12)}`,
    taskId: 'DISTRIBUTED-CI-RUNNER',
    kind: 'unit',
    // This job is deliberately the x86_64 native CI run (Device B), matching
    // the real w786/w814 x86_64 evidence convention; the same pure JS suite is
    // architecture-independent, but the placement request is explicit.
    requiredArchitectures: ['x86_64'],
    os: ['macos'],
    runtimes: { node: '>=24' },
    toolchains: { git: '>=2.40' },
    estimatedCpuSec: estimates.cpuSec,
    estimatedMemoryBytes: estimates.memoryBytes,
    estimatedDiskBytes: estimates.diskBytes,
    estimateClass: 'estimated',
    priority: 100,
    resumable: true,
    checkpointable: true,
    needsGpu: false,
    nativeFrameworks: [],
    projectId: 'vanthor',
    createdAt: now,
    commit,
    suite: suiteId,
    configDigest,
    fingerprint,
    allowDuplicate,
  };
}

/**
 * Build the exact planner input from the two real telemetry documents.
 *
 * Device A (Kiorly-shared):
 *   - Kiorly activity is NOT observable by this runner => conservatively
 *     treated as active + foreground (never treated as idle);
 *   - thermal is whatever pmset reported (null when no record) => planner
 *     fails closed with defer_unknown_telemetry;
 *   - CI state is not probed on A => ci.running/pending stay null (unknown).
 *
 * Device B (Vanthor-dedicated, x86_64):
 *   - every field below is from the SSH host probe, CI marker scan and
 *     controller state read; network.stability='stable' is justified by the
 *     fact that the strict BatchMode SSH probe succeeded.
 */
export function buildPlacementInput({ now, workload, telemetryA, telemetryB, ciStateB, state }) {
  const a = deriveTelemetryFacts(telemetryA);
  const b = deriveTelemetryFacts(telemetryB);

  const deviceA = {
    id: 'device-a-m5',
    arch: a.arch,
    os: a.os,
    runtimes: a.nodeVersion ? { node: a.nodeVersion } : {},
    toolchains: a.gitVersion ? { git: a.gitVersion } : {},
    cpuCores: a.cpuCores,
    load: a.load1,
    availableMemoryBytes: a.availableMemoryBytes,
    freeDiskBytes: a.freeDiskBytes,
    thermal: a.thermal,
    power: { onAc: a.power.onAc, batteryPercent: a.power.batteryPercent },
    memoryPressure: a.memoryPressure ?? 'unknown',
    ci: { running: null, pending: null },
    kiorly: { active: true, foreground: true, priority: 'normal', reservation: false },
    network: { stability: 'stable' },
    telemetryObservedAt: a.observedAt,
    kiorlyObserved: false,
  };

  const deviceB = {
    id: 'device-b-intel',
    arch: b.arch,
    os: b.os,
    runtimes: b.nodeVersion ? { node: b.nodeVersion } : {},
    toolchains: b.gitVersion ? { git: b.gitVersion } : {},
    cpuCores: b.cpuCores,
    load: b.load1,
    availableMemoryBytes: b.availableMemoryBytes,
    freeDiskBytes: b.freeDiskBytes,
    thermal: b.thermal,
    power: { onAc: b.power.onAc, batteryPercent: b.power.batteryPercent },
    memoryPressure: b.memoryPressure ?? 'unknown',
    ci: {
      running: Number.isInteger(ciStateB?.running) ? ciStateB.running : null,
      pending: Number.isInteger(ciStateB?.pending) ? ciStateB.pending : null,
    },
    network: { stability: 'stable' },
    telemetryObservedAt: b.observedAt,
  };

  return {
    schema: 'w819.distributed-ci.placement-input.v1',
    now,
    workloads: [workload],
    devices: [deviceA, deviceB],
    state: state ?? {},
    notes: [
      'Device A Kiorly state is not observable by this runner: treated as active+foreground so the Kiorly-shared host defers new CI (policy kiorly.allowArchitecturePinnedWhileBusy=false).',
      a.thermal === null
        ? 'Device A pmset -g therm reported no CPU_Speed_Limit: thermal stays null and the planner must fail closed (defer_unknown_telemetry).'
        : 'Device A thermal was derived from measured pmset CPU limits.',
      'Device A CI state is not probed by this runner: ci.running/pending stay null (unknown).',
      'Device B telemetry is the actual SSH host probe (os, CPU load, vm_stat available memory, pmset therm/batt, memory_pressure, disk) + remote worker marker scan + controller state read; network.stability=stable because the BatchMode SSH probe succeeded.',
    ],
    derived: { a, b },
  };
}

// ---------------------------------------------------------------------------
// Local git helpers
// ---------------------------------------------------------------------------

function gitRun(repoRoot, args, { allowFailure = false, encoding = 'utf8' } = {}) {
  const result = spawnSync('git', ['-C', repoRoot, ...args], {
    encoding: encoding ?? undefined,
    maxBuffer: 256 * 1024 * 1024,
  });
  if (!allowFailure && result.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${String(result.stderr ?? '').trim().slice(0, 300)}`);
  }
  return result;
}

function gitText(repoRoot, args) {
  return String(gitRun(repoRoot, args).stdout).trim();
}

function gitBuffer(repoRoot, args) {
  const result = spawnSync('git', ['-C', repoRoot, ...args], { maxBuffer: 256 * 1024 * 1024 });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${String(result.stderr ?? '').toString().trim().slice(0, 300)}`);
  }
  return result.stdout;
}

function gitObjectExists(repoRoot, spec) {
  return spawnSync('git', ['-C', repoRoot, 'cat-file', '-e', spec], { stdio: 'ignore' }).status === 0;
}

function localLsTree(repoRoot, commit, files) {
  return String(gitRun(repoRoot, ['ls-tree', commit, '--', ...files]).stdout).trim();
}

function snapshotBytesOf(repoRoot, commit) {
  const text = String(gitRun(repoRoot, ['ls-tree', '-r', '-l', commit]).stdout);
  let total = 0;
  for (const line of text.split('\n')) {
    const m = /^\d+ \w+ [0-9a-f]+ +(\d+)\t/.exec(line);
    if (m) total += Number(m[1]);
  }
  return total;
}

function readGitBindings(repoRoot, commit, files) {
  const configCandidates = [
    'package.json',
    'packages/shall-product/package.json',
    'apps/local-runtime/package.json',
    'packages/shall-policy/package.json',
  ];
  const lockCandidates = ['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock'];
  const configHashes = {};
  for (const rel of configCandidates) {
    if (!gitObjectExists(repoRoot, `${commit}:${rel}`)) continue;
    configHashes[rel] = sha256Digest(gitBuffer(repoRoot, ['show', `${commit}:${rel}`]));
  }
  const lockfileHashes = {};
  for (const rel of lockCandidates) {
    if (!gitObjectExists(repoRoot, `${commit}:${rel}`)) continue;
    lockfileHashes[rel] = sha256Digest(gitBuffer(repoRoot, ['show', `${commit}:${rel}`]));
  }
  const suiteFileHashes = {};
  for (const rel of files) {
    suiteFileHashes[rel] = sha256Digest(gitBuffer(repoRoot, ['show', `${commit}:${rel}`]));
  }
  return {
    configHashes,
    lockfileHashes,
    suiteFileHashes,
    configDigest: localCISha256({ configHashes, lockfileHashes }),
    lsTree: localLsTree(repoRoot, commit, files),
  };
}

// ---------------------------------------------------------------------------
// Local telemetry (Device A)
// ---------------------------------------------------------------------------

function runTool(command, args, timeoutMs = 8000) {
  const result = spawnSync(command, args, { encoding: 'utf8', timeout: timeoutMs, maxBuffer: 16 * MIB });
  if (result.error) {
    return { ok: false, status: null, stdout: result.stdout ?? '', stderr: String(result.error.message) };
  }
  return { ok: result.status === 0, status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

export function collectLocalTelemetry(repoRoot) {
  let disk = null;
  try {
    const stat = fs.statfsSync(repoRoot);
    disk = {
      path: repoRoot,
      bsize: Number(stat.bsize),
      blocks: Number(stat.blocks),
      bfree: Number(stat.bfree),
      bavail: Number(stat.bavail),
    };
  } catch (error) {
    disk = { error: String(error.message) };
  }
  const gitVersionText = runTool('/usr/bin/git', ['--version']).stdout;
  const gitVersion = /git version ([0-9.]+)/.exec(gitVersionText)?.[1] ?? null;
  return {
    schema: 'w819.distributed-ci.host-telemetry.v1',
    role: 'controller',
    deviceId: 'device-a-m5',
    collectedAt: new Date().toISOString(),
    hostname: os.hostname(),
    arch: os.arch(),
    platform: process.platform,
    release: os.release(),
    osVersion: runTool('/usr/bin/sw_vers', ['-productVersion']).stdout.trim() || null,
    nodeVersion: process.version,
    nodeExecPath: process.execPath,
    gitVersion,
    cpuCores: os.cpus().length,
    loadAvg: os.loadavg(),
    totalMemoryBytes: os.totalmem(),
    freeMemoryBytes: os.freemem(),
    uptimeSec: os.uptime(),
    disk,
    tools: {
      pmsetTherm: runTool('/usr/bin/pmset', ['-g', 'therm']),
      pmsetBatt: runTool('/usr/bin/pmset', ['-g', 'batt']),
      memoryPressure: runTool('/usr/bin/memory_pressure', ['-Q']),
      vmStat: runTool('/usr/bin/vm_stat', []),
      swVers: runTool('/usr/bin/sw_vers', ['-productVersion']),
    },
    notes: [
      'Kiorly activity is not observed by this runner (no probe); placement treats Device A as Kiorly-busy.',
      'This controller has no CI queue/job marker store for Device A; ci.running/pending are unknown (null).',
    ],
  };
}

// ---------------------------------------------------------------------------
// SSH transport (same strict options as the w786 remote worker controller)
// ---------------------------------------------------------------------------

function sshExec(host, command, { input = null, timeoutMs = 30000 } = {}) {
  return new Promise((resolve) => {
    const child = spawn('ssh', [...DISTRIBUTED_CI_SSH_OPTIONS, host, command], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const out = [];
    const err = [];
    let timedOut = false;
    let settled = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill('SIGTERM'); } catch { /* gone */ }
      setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } }, 2000).unref?.();
    }, timeoutMs);
    const finish = (extra) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        status: extra.status ?? null,
        signal: extra.signal ?? null,
        timedOut,
        errorCode: extra.errorCode ?? null,
        stdout: Buffer.concat(out).toString('utf8'),
        stderr: Buffer.concat(err).toString('utf8'),
      });
    };
    child.on('error', (error) => finish({ errorCode: error.code ?? 'spawn-error' }));
    child.stdout.on('data', (chunk) => out.push(chunk));
    child.stderr.on('data', (chunk) => err.push(chunk));
    child.on('close', (status, signal) => finish({ status, signal }));
    if (input === null) child.stdin.end();
    else child.stdin.end(input);
  });
}

function sshOk(result) {
  return !result.errorCode && !result.timedOut && result.status === 0;
}

function sshDetail(result) {
  if (result.errorCode) return `spawn-error ${result.errorCode}`;
  if (result.timedOut) return 'ssh timeout';
  return `status=${result.status} stderr=${String(result.stderr ?? '').trim().slice(0, 300)}`;
}

async function sshOrThrow(host, command, what, options = {}) {
  const result = await sshExec(host, command, options);
  if (!sshOk(result)) throw new Error(`${what}: ${sshDetail(result)}`);
  return result;
}

function parseLastJsonObject(text) {
  const lines = String(text ?? '').split('\n').map((line) => line.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    try {
      const parsed = JSON.parse(lines[i]);
      if (isRecord(parsed)) return parsed;
    } catch { /* keep looking */ }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Remote host probe (executed on Device B with `/usr/local/bin/node -`)
// ---------------------------------------------------------------------------

const REMOTE_PROBE_SOURCE = `
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
function run(bin, args, timeout) {
  try {
    return { ok: true, status: 0, stdout: execFileSync(bin, args, { encoding: 'utf8', timeout: timeout || 8000, stdio: ['ignore', 'pipe', 'pipe'] }), stderr: '' };
  } catch (e) {
    return { ok: false, status: typeof e.status === 'number' ? e.status : null, stdout: String(e.stdout || ''), stderr: String(e.stderr || '') };
  }
}
const home = os.homedir();
let disk = null;
try { const s = fs.statfsSync(home); disk = { path: home, bsize: Number(s.bsize), blocks: Number(s.blocks), bfree: Number(s.bfree), bavail: Number(s.bavail) }; }
catch (e) { disk = { error: String(e.message) }; }
const jobsRoot = path.join(home, 'vanthor', 'evidence', 'worker-jobs');
let ciMarkers = [];
let ciMarkersError = null;
try {
  for (const name of fs.readdirSync(jobsRoot).sort()) {
    const dir = path.join(jobsRoot, name);
    let marker = null;
    let request = null;
    try { marker = JSON.parse(fs.readFileSync(path.join(dir, 'marker.json'), 'utf8')); } catch (e) { continue; }
    if (!marker || typeof marker !== 'object') continue;
    let alive = false;
    if (marker.state === 'running' && Number.isInteger(marker.pid)) {
      try { process.kill(marker.pid, 0); alive = true; } catch (e) { alive = e.code === 'EPERM'; }
    }
    try { request = JSON.parse(fs.readFileSync(path.join(dir, 'request.json'), 'utf8')); } catch (e) { request = null; }
    ciMarkers.push({
      jobId: marker.jobId || name,
      commit: marker.commit || null,
      state: marker.state || null,
      pid: Number.isInteger(marker.pid) ? marker.pid : null,
      pidAlive: alive,
      attempt: Number.isInteger(marker.attempt) ? marker.attempt : null,
      startedAt: marker.startedAt || null,
      updatedAt: marker.updatedAt || null,
      fingerprint: request && typeof request.fingerprint === 'string' ? request.fingerprint : null,
      suiteId: request && typeof request.suiteId === 'string' ? request.suiteId : null,
    });
  }
} catch (e) { ciMarkersError = String(e.message); }
const gitVersionOut = run('/usr/bin/git', ['--version']).stdout;
const gitMatch = /git version ([0-9.]+)/.exec(gitVersionOut);
const payload = {
  schema: 'w819.distributed-ci.remote-host-probe.v1',
  collectedAt: new Date().toISOString(),
  hostname: os.hostname(),
  arch: os.arch(),
  platform: os.platform(),
  release: os.release(),
  osVersion: run('/usr/bin/sw_vers', ['-productVersion']).stdout.trim() || null,
  nodeVersion: process.version,
  nodeExecPath: process.execPath,
  gitVersion: gitMatch ? gitMatch[1] : null,
  home,
  cpuCores: os.cpus().length,
  totalMemoryBytes: os.totalmem(),
  freeMemoryBytes: os.freemem(),
  loadAvg: os.loadavg(),
  uptimeSec: os.uptime(),
  disk,
  tools: {
    pmsetTherm: run('/usr/bin/pmset', ['-g', 'therm']),
    pmsetBatt: run('/usr/bin/pmset', ['-g', 'batt']),
    memoryPressure: run('/usr/bin/memory_pressure', ['-Q']),
    vmStat: run('/usr/bin/vm_stat', []),
    sysctlLoad: run('/usr/sbin/sysctl', ['-n', 'vm.loadavg']),
    swVers: run('/usr/bin/sw_vers', ['-productVersion']),
  },
  ciMarkers,
  ciMarkersError,
};
console.log(JSON.stringify(payload));
`;

async function collectRemoteProbe(host) {
  const result = await sshExec(host, `${q(DISTRIBUTED_CI_NODE_BIN)} -`, {
    input: REMOTE_PROBE_SOURCE,
    timeoutMs: 60000,
  });
  if (!sshOk(result)) throw new Error(`remote host probe failed: ${sshDetail(result)}`);
  const parsed = parseLastJsonObject(result.stdout);
  if (!parsed || typeof parsed.hostname !== 'string' || typeof parsed.home !== 'string'
    || !parsed.home.startsWith('/') || typeof parsed.arch !== 'string' || typeof parsed.nodeVersion !== 'string') {
    throw new Error('remote host probe returned no recognizable JSON payload');
  }
  return parsed;
}

// ---------------------------------------------------------------------------
// Controller-side remote-worker state (w786 store) + CI state
// ---------------------------------------------------------------------------

export function summarizeControllerState(state) {
  const jobs = Array.isArray(state?.jobs) ? state.jobs : [];
  return {
    stateUpdatedAt: state?.updatedAt ?? null,
    activeJobId: state?.activeJobId ?? null,
    runningJobIds: jobs.filter((job) => job.status === 'running').map((job) => job.id),
    queuedJobIds: jobs.filter((job) => job.status === 'queued' || job.status === 'offline').map((job) => job.id),
    jobCount: jobs.length,
    jobStatuses: jobs.map((job) => ({ id: job.id, status: job.status, commit: job.commit ?? null })),
  };
}

function readControllerCIState(nodeName) {
  const file = path.join(
    os.homedir(), 'Library', 'Application Support', 'shall-control-center-dev', 'remote-workers', nodeName, 'state.json',
  );
  try {
    const state = JSON.parse(fs.readFileSync(file, 'utf8'));
    return { available: true, path: file, ...summarizeControllerState(state) };
  } catch (error) {
    return { available: false, path: file, error: String(error.message) };
  }
}

export function summarizeCIState({ markers, controllerState, ownJobId }) {
  const alive = (Array.isArray(markers) ? markers : []).filter((m) => m && m.state === 'running' && m.pidAlive === true);
  const runningIds = new Set(alive.map((m) => m.jobId));
  for (const id of controllerState?.runningJobIds ?? []) runningIds.add(id);
  const pendingIds = new Set();
  for (const id of controllerState?.queuedJobIds ?? []) if (!runningIds.has(id)) pendingIds.add(id);
  return {
    observedAt: new Date().toISOString(),
    running: runningIds.size,
    pending: pendingIds.size,
    runningJobIds: [...runningIds].sort(),
    pendingJobIds: [...pendingIds].sort(),
    liveMarkers: alive.map((m) => ({ jobId: m.jobId, commit: m.commit, attempt: m.attempt, pid: m.pid })),
    markerCount: Array.isArray(markers) ? markers.length : 0,
    controllerState: controllerState?.available === false ? { available: false, error: controllerState.error } : {
      available: true,
      stateUpdatedAt: controllerState?.stateUpdatedAt ?? null,
      activeJobId: controllerState?.activeJobId ?? null,
      jobCount: controllerState?.jobCount ?? 0,
      jobStatuses: controllerState?.jobStatuses ?? [],
    },
    ownJobId: ownJobId ?? null,
  };
}

export function buildDedupeState(markers, ownJobId) {
  const running = new Set();
  const completed = new Set();
  for (const marker of Array.isArray(markers) ? markers : []) {
    if (!marker || typeof marker.fingerprint !== 'string' || !marker.fingerprint) continue;
    if (marker.state === 'running' && marker.pidAlive === true) running.add(marker.fingerprint);
    else if (marker.state === 'completed' && marker.jobId !== ownJobId) completed.add(marker.fingerprint);
  }
  return { running: [...running].sort(), completed: [...completed].sort() };
}

// ---------------------------------------------------------------------------
// Local baseline (estimates only; NOT the CI result)
// ---------------------------------------------------------------------------

function runLocalBaseline({ repoRoot, files, evidenceDir }) {
  const dir = path.join(evidenceDir, 'baseline');
  fs.mkdirSync(dir, { recursive: true });
  const startedAt = new Date().toISOString();
  const t0 = Date.now();
  let run = spawnSync('/usr/bin/time', ['-l', process.execPath, '--test', '--test-reporter=tap', ...files], {
    cwd: repoRoot, encoding: 'utf8', maxBuffer: 256 * MIB, timeout: 300000,
  });
  let timedWrapperMissing = false;
  if (run.error && run.error.code === 'ENOENT') {
    timedWrapperMissing = true;
    run = spawnSync(process.execPath, ['--test', '--test-reporter=tap', ...files], {
      cwd: repoRoot, encoding: 'utf8', maxBuffer: 256 * MIB, timeout: 300000,
    });
  }
  const wallMs = Date.now() - t0;
  const endedAt = new Date().toISOString();
  const stdout = run.stdout ?? '';
  const stderr = run.stderr ?? '';
  fs.writeFileSync(path.join(dir, 'local-baseline.tap'), stdout);
  fs.writeFileSync(path.join(dir, 'local-baseline.time.txt'), stderr);
  const summary = parseTapSummary(stdout);
  const rssMatch = /^\s*(\d+)\s+maximum resident set size/m.exec(stderr);
  const cpuMatch = /^\s*([\d.]+)\s+real\s+([\d.]+)\s+user\s+([\d.]+)\s+sys/m.exec(stderr);
  const record = {
    schema: 'w819.distributed-ci.local-baseline.v1',
    note: 'Local estimates baseline only — NOT the CI result. The CI result is the Device B run.',
    startedAt,
    endedAt,
    wallMs,
    exitCode: run.status,
    signal: run.signal,
    spawnError: run.error ? String(run.error.message) : null,
    timedWrapperMissing,
    command: timedWrapperMissing
      ? [process.execPath, '--test', '--test-reporter=tap', ...files]
      : ['/usr/bin/time', '-l', process.execPath, '--test', '--test-reporter=tap', ...files],
    cwd: repoRoot,
    summary,
    maxRssBytes: rssMatch ? Number(rssMatch[1]) : null,
    realSec: cpuMatch ? Number(cpuMatch[1]) : null,
    userSec: cpuMatch ? Number(cpuMatch[2]) : null,
    sysSec: cpuMatch ? Number(cpuMatch[3]) : null,
    stdoutSha256: sha256Digest(stdout),
    stderrSha256: sha256Digest(stderr),
  };
  writeJson(path.join(dir, 'local-baseline.json'), record);
  return record;
}

function buildEstimates(baseline, snapshotBytes) {
  const cpuFromTimes = baseline.userSec !== null && baseline.sysSec !== null
    ? baseline.userSec + baseline.sysSec
    : null;
  const cpuFromWall = baseline.wallMs ? baseline.wallMs / 1000 : null;
  const cpuSec = Math.max(1, Math.ceil(cpuFromTimes ?? cpuFromWall ?? 1));
  const memoryBytes = baseline.maxRssBytes !== null
    ? Math.max(64 * MIB, Math.ceil(baseline.maxRssBytes * 2))
    : 128 * MIB;
  return {
    cpuSec,
    memoryBytes,
    diskBytes: snapshotBytes,
    basis: {
      estimateClass: 'estimated',
      cpuSec: `${cpuFromTimes !== null ? 'ceil(user+sys)' : 'ceil(local wall)'} from local baseline at the same commit`,
      memoryBytes: baseline.maxRssBytes !== null ? '2 x measured local max RSS, floor 64 MiB' : '128 MiB fallback because time -l max RSS was missing',
      diskBytes: 'sum of tracked file sizes in git ls-tree -r -l at this commit (snapshot checkout size)',
      baselineExitCode: baseline.exitCode,
      baselineDurationMs: baseline.summary?.durationMs ?? null,
      baselineMaxRssBytes: baseline.maxRssBytes,
    },
  };
}

// ---------------------------------------------------------------------------
// Remote runner protocol (the EXISTING w786 job runner is invoked over SSH)
// ---------------------------------------------------------------------------

function expandRemoteRoot(root, home) {
  if (root === '~') return home;
  if (root.startsWith('~/')) return `${home}/${root.slice(2)}`;
  return root;
}

function remoteContext(probe, opts) {
  const home = probe.home;
  const vanthorRoot = path.posix.normalize(expandRemoteRoot(opts.remoteRoot ?? DISTRIBUTED_CI_DEFAULT_REMOTE_ROOT, home));
  if (!vanthorRoot.startsWith('/') || /[\n\0]/.test(vanthorRoot)) throw new Error('remote root is not a safe absolute path');
  return {
    host: opts.sshHost ?? DISTRIBUTED_CI_DEFAULT_SSH_HOST,
    home,
    vanthorRoot,
    workDir: `${vanthorRoot}/work`,
    evidenceDir: `${vanthorRoot}/evidence`,
    evidenceJobsDir: `${vanthorRoot}/evidence/worker-jobs`,
    reposDir: `${vanthorRoot}/repos`,
    bareRepo: `${vanthorRoot}/repos/vanthor.git`,
    runnerPath: `${vanthorRoot}/worker/vanthor-remote-job-runner.mjs`,
  };
}

async function remoteRunnerCall(ctx, request, timeoutMs = 30000) {
  const result = await sshExec(ctx.host, `${q(DISTRIBUTED_CI_NODE_BIN)} ${q(ctx.runnerPath)}`, {
    input: `${JSON.stringify(request)}\n`,
    timeoutMs,
  });
  const parsed = parseLastJsonObject(result.stdout);
  if (!sshOk(result)) {
    if (parsed && parsed.ok === false) {
      throw new RemoteRunnerError(parsed.error?.code ?? 'runner-error', parsed.error?.message ?? 'remote job runner error');
    }
    throw new Error(`remote job runner call failed: ${sshDetail(result)}`);
  }
  if (!parsed || parsed.ok !== true) {
    throw new Error('remote job runner returned no ok JSON response');
  }
  return parsed;
}

async function remoteGit(ctx, repoPath, args, { allowFailure = false } = {}) {
  const command = `git -C ${q(repoPath)} ${args.map(q).join(' ')}`;
  const result = await sshExec(ctx.host, command, { timeoutMs: 120000 });
  if (!allowFailure && !sshOk(result)) throw new Error(`remote git ${args[0]} failed: ${sshDetail(result)}`);
  return result;
}

async function ensureRemoteRunner(ctx) {
  const localBuffer = fs.readFileSync(RUNNER_LOCAL_PATH);
  const localSha = sha256Hex(localBuffer);
  const record = {
    localRunnerPath: RUNNER_LOCAL_PATH,
    localRunnerSha256: localSha,
    installedPath: ctx.runnerPath,
    installedSha256: null,
    usedPath: null,
    usedSha256: null,
    source: null,
    uploaded: false,
  };
  const installed = await sshExec(ctx.host, `shasum -a 256 ${q(ctx.runnerPath)}`, { timeoutMs: 15000 });
  if (sshOk(installed)) {
    const sha = installed.stdout.trim().split(/\s+/)[0] ?? null;
    record.installedSha256 = /^[0-9a-f]{64}$/.test(sha) ? sha : null;
  }
  if (record.installedSha256 === localSha) {
    record.usedPath = ctx.runnerPath;
    record.usedSha256 = localSha;
    record.source = 'existing-installed-w786-runner';
    return record;
  }
  // The installed w786 runner is missing or differs. Do NOT write outside the
  // allowed roots: place a digest-addressed copy under ~/vanthor/work.
  const altPath = `${ctx.workDir}/runner/vanthor-remote-job-runner-${localSha.slice(0, 16)}.mjs`;
  const altDir = path.posix.dirname(altPath);
  const existingAlt = await sshExec(ctx.host, `shasum -a 256 ${q(altPath)}`, { timeoutMs: 15000 });
  let altSha = null;
  if (sshOk(existingAlt)) altSha = existingAlt.stdout.trim().split(/\s+/)[0] ?? null;
  if (altSha !== localSha) {
    await sshOrThrow(ctx.host, `mkdir -p ${q(altDir)}`, 'mkdir remote runner dir', { timeoutMs: 15000 });
    const tmp = `${altPath}.upload-${process.pid}-${Date.now()}`;
    await sshOrThrow(ctx.host, `cat > ${q(tmp)}`, 'upload w786 runner copy', { input: localBuffer, timeoutMs: 60000 });
    const verify = await sshExec(ctx.host, `shasum -a 256 ${q(tmp)}`, { timeoutMs: 15000 });
    const got = sshOk(verify) ? verify.stdout.trim().split(/\s+/)[0] : null;
    if (got !== localSha) throw new Error('uploaded w786 runner copy digest mismatch');
    await sshOrThrow(ctx.host, `mv -f ${q(tmp)} ${q(altPath)}`, 'install w786 runner copy', { timeoutMs: 15000 });
    record.uploaded = true;
  }
  ctx.runnerPath = altPath;
  record.usedPath = altPath;
  record.usedSha256 = localSha;
  record.source = 'work-dir-runner-copy';
  return record;
}

// ---------------------------------------------------------------------------
// Exact-commit source sync (git bundle -> bare repo -> detached worktree)
// ---------------------------------------------------------------------------

async function remoteCommitObjectExists(ctx, bareRepo, commit) {
  const r = await sshExec(ctx.host, `git -C ${q(bareRepo)} cat-file -e ${q(`${commit}^{commit}`)}`, { timeoutMs: 15000 });
  return sshOk(r);
}

async function resolveBundlePrerequisite(ctx, repoRoot, commit, bareRepo) {
  const candidates = String(gitRun(repoRoot, ['rev-list', '--max-count=400', commit]).stdout)
    .split('\n').map((line) => line.trim()).filter(Boolean);
  if (candidates.length === 0) return null;
  const checked = await sshExec(ctx.host, `git -C ${q(bareRepo)} cat-file --batch-check`, {
    input: `${candidates.join('\n')}\n`,
    timeoutMs: 30000,
  });
  if (!sshOk(checked)) return null;
  const present = new Set();
  for (const line of checked.stdout.split('\n')) {
    const m = /^([0-9a-f]{40,64})\s+commit\s+\d+/.exec(line.trim());
    if (m) present.add(m[1]);
  }
  let best = null;
  for (const sha of candidates) {
    if (!present.has(sha)) continue;
    const countText = String(gitRun(repoRoot, ['rev-list', '--count', `${sha}..${commit}`]).stdout).trim();
    const count = Number(countText);
    if (!Number.isFinite(count)) continue;
    if (best === null || count < best.count) best = { sha, count };
    if (count <= 1) break;
  }
  return best;
}

function createBundleFile(repoRoot, bundlePath, prereqSha) {
  fs.mkdirSync(path.dirname(bundlePath), { recursive: true });
  try { fs.unlinkSync(bundlePath); } catch { /* absent */ }
  const args = ['-C', repoRoot, 'bundle', 'create', bundlePath];
  if (prereqSha) args.push(`^${prereqSha}`);
  args.push('HEAD');
  const r = spawnSync('git', args, { encoding: 'utf8', maxBuffer: 64 * MIB });
  if (r.status !== 0) {
    return { ok: false, error: String(r.stderr ?? '').trim().slice(0, 300) };
  }
  const buffer = fs.readFileSync(bundlePath);
  return { ok: true, bytes: buffer.length, sha256: sha256Hex(buffer), file: bundlePath };
}

async function remoteShasum(ctx, remotePath) {
  const r = await sshExec(ctx.host, `shasum -a 256 ${q(remotePath)}`, { timeoutMs: 20000 });
  if (!sshOk(r)) return null;
  const m = /^([0-9a-f]{64})\b/.exec(r.stdout.trim());
  return m ? m[1] : null;
}

async function uploadBundle(ctx, localBundlePath, remoteBundlePath) {
  const buffer = fs.readFileSync(localBundlePath);
  const localSha = sha256Hex(buffer);
  const existing = await remoteShasum(ctx, remoteBundlePath);
  if (existing === localSha) return { uploaded: false, sha256: localSha, bytes: buffer.length, remotePath: remoteBundlePath };
  const tmp = `${remoteBundlePath}.upload-${process.pid}-${Date.now()}`;
  await sshOrThrow(ctx.host, `cat > ${q(tmp)}`, 'upload git bundle', { input: buffer, timeoutMs: 300000 });
  const got = await remoteShasum(ctx, tmp);
  if (got !== localSha) throw new Error('uploaded git bundle digest mismatch');
  await sshOrThrow(ctx.host, `mv -f ${q(tmp)} ${q(remoteBundlePath)}`, 'place git bundle', { timeoutMs: 15000 });
  return { uploaded: true, sha256: localSha, bytes: buffer.length, remotePath: remoteBundlePath };
}

async function verifyRemoteWorktree(ctx, { worktreePath, commit, tree, files, localLsTree: expectedLsTree, suiteFileHashes }) {
  const headResult = await sshOrThrow(ctx.host, `git -C ${q(worktreePath)} rev-parse HEAD`, 'remote worktree HEAD');
  const treeResult = await sshOrThrow(ctx.host, `git -C ${q(worktreePath)} rev-parse HEAD^{tree}`, 'remote worktree tree');
  const sourceResult = await sshOrThrow(ctx.host, `cat ${q(`${worktreePath}/SOURCE_COMMIT`)}`, 'remote SOURCE_COMMIT');
  const statusResult = await sshOrThrow(ctx.host, `git -C ${q(worktreePath)} status --porcelain`, 'remote worktree status');
  const lsTreeResult = await sshOrThrow(ctx.host, `git -C ${q(worktreePath)} ls-tree HEAD -- ${files.map(q).join(' ')}`, 'remote ls-tree');
  const shasumResult = await sshOrThrow(ctx.host, `cd ${q(worktreePath)} && shasum -a 256 ${files.map(q).join(' ')}`, 'remote file hashes');
  const head = headResult.stdout.trim();
  const treeRead = treeResult.stdout.trim();
  const sourceCommit = sourceResult.stdout.trim();
  const statusLines = statusResult.stdout.trim().split('\n').map((line) => line.trim()).filter(Boolean);
  const lsTree = lsTreeResult.stdout.trim();
  const filesSha256 = parseShasumOutput(shasumResult.stdout);
  const expectedFileHex = Object.fromEntries(Object.entries(suiteFileHashes).map(([k, v]) => [k, v.replace(/^sha256:/, '')]));
  const matches = {
    head: head === commit,
    tree: treeRead === tree,
    sourceCommit: sourceCommit === commit,
    worktreeOnlySourceCommit: statusLines.length === 1 && statusLines[0] === '?? SOURCE_COMMIT',
    lsTree: lsTree === String(expectedLsTree).trim(),
    files: files.every((rel) => filesSha256[rel] === expectedFileHex[rel]),
  };
  return {
    worktreePath,
    head,
    tree: treeRead,
    sourceCommit,
    worktreeStatus: statusLines,
    lsTree,
    filesSha256,
    matches,
    ok: Object.values(matches).every(Boolean),
  };
}

async function ensureRemoteSource(ctx, { repoRoot, commit, tree, files, bindings, evidenceDir }) {
  const worktreePath = `${ctx.workDir}/vanthor-${commit}`;
  const snapshotRef = `refs/vanthor-ci/${commit}`;
  const record = {
    schema: 'w819.distributed-ci.source-sync.v1',
    commitSha: commit,
    treeHash: tree,
    worktreePath,
    snapshotRef,
    bareRepo: ctx.bareRepo,
    created: false,
    reused: false,
    bundle: null,
    fetch: null,
    createdAt: null,
  };

  const worktreeListResult = await sshOrThrow(ctx.host, `git -C ${q(ctx.bareRepo)} worktree list --porcelain`, 'remote worktree list');
  const worktrees = parseWorktreeList(worktreeListResult.stdout);
  const existing = worktrees.find((entry) => entry.worktree === worktreePath);
  if (existing) {
    record.reused = true;
    if (existing.head && existing.head !== commit) {
      throw new Error(`existing worktree ${worktreePath} is at ${existing.head}, expected ${commit}; refusing to disturb it`);
    }
  } else {
    const existsResult = await sshExec(ctx.host, `test -e ${q(worktreePath)}`, { timeoutMs: 15000 });
    if (existsResult.status === 0) {
      throw new Error(`remote path exists but is not a registered git worktree: ${worktreePath}`);
    }
    const bareExists = await sshExec(ctx.host, `test -d ${q(ctx.bareRepo)}`, { timeoutMs: 15000 });
    if (bareExists.status !== 0) throw new Error(`remote bare repo not found: ${ctx.bareRepo}`);

    let have = await remoteCommitObjectExists(ctx, ctx.bareRepo, commit);
    if (!have) {
      let prereq = await resolveBundlePrerequisite(ctx, repoRoot, commit, ctx.bareRepo);
      if (prereq && prereq.count === 0) prereq = null;
      let bundlePath = path.join(evidenceDir, 'source', `${commit.slice(0, 12)}-incremental.bundle`);
      let bundle = createBundleFile(repoRoot, bundlePath, prereq?.sha ?? null);
      record.bundle = {
        kind: prereq ? 'incremental' : 'full',
        prerequisiteSha: prereq?.sha ?? null,
        prerequisiteDistance: prereq?.count ?? null,
        path: bundlePath,
        ok: bundle.ok,
        bytes: bundle.bytes ?? null,
        sha256: bundle.sha256 ?? null,
        error: bundle.error ?? null,
      };
      if (!bundle.ok) throw new Error(`git bundle create failed: ${bundle.error}`);
      let upload = await uploadBundle(ctx, bundlePath, `${ctx.reposDir}/w819-${commit.slice(0, 12)}.bundle`);
      record.bundle.upload = upload;
      let fetched = await remoteGit(ctx, ctx.bareRepo, ['fetch', '--no-tags', '--no-write-fetch-head', upload.remotePath, `+HEAD:${snapshotRef}`], { allowFailure: true });
      record.fetch = { ok: sshOk(fetched), status: fetched.status, stderr: fetched.stderr.trim().slice(0, 300), fallbackFull: false };
      if (!sshOk(fetched)) {
        // Bounded fallback: the prerequisite object may exist without full
        // connectivity. Transfer the complete history once, then fetch again.
        const fullPath = path.join(evidenceDir, 'source', `${commit.slice(0, 12)}-full.bundle`);
        const full = createBundleFile(repoRoot, fullPath, null);
        if (!full.ok) throw new Error(`git bundle fallback failed: ${full.error}`);
        const fullUpload = await uploadBundle(ctx, fullPath, `${ctx.reposDir}/w819-${commit.slice(0, 12)}-full.bundle`);
        const fetchedFull = await remoteGit(ctx, ctx.bareRepo, ['fetch', '--no-tags', '--no-write-fetch-head', fullUpload.remotePath, `+HEAD:${snapshotRef}`], { allowFailure: true });
        record.fetch = {
          ok: sshOk(fetchedFull), status: fetchedFull.status, stderr: fetchedFull.stderr.trim().slice(0, 300),
          fallbackFull: true, fullBundle: full, fullUpload,
        };
        if (!sshOk(fetchedFull)) throw new Error(`remote git fetch failed: ${fetchedFull.stderr.trim().slice(0, 300)}`);
      }
      have = await remoteCommitObjectExists(ctx, ctx.bareRepo, commit);
      if (!have) throw new Error('remote bare repo still lacks the commit after bundle fetch');
      const refCommit = (await sshOrThrow(ctx.host, `git -C ${q(ctx.bareRepo)} rev-parse ${q(`${snapshotRef}^{commit}`)}`, 'verify snapshot ref')).stdout.trim();
      const refTree = (await sshOrThrow(ctx.host, `git -C ${q(ctx.bareRepo)} rev-parse ${q(`${snapshotRef}^{tree}`)}`, 'verify snapshot tree')).stdout.trim();
      if (refCommit !== commit || refTree !== tree) throw new Error('remote bundle commit/tree does not match the local git tree');
    }
    await sshOrThrow(ctx.host, `git -C ${q(ctx.bareRepo)} worktree add --detach ${q(worktreePath)} ${q(snapshotRef)}`, 'create remote git worktree', { timeoutMs: 120000 });
    record.created = true;
  }

  await sshOrThrow(ctx.host, `printf '%s\\n' ${q(commit)} > ${q(`${worktreePath}/SOURCE_COMMIT`)}`, 'write remote SOURCE_COMMIT', { timeoutMs: 15000 });
  const verify = await verifyRemoteWorktree(ctx, {
    worktreePath, commit, tree, files, localLsTree: bindings.lsTree, suiteFileHashes: bindings.suiteFileHashes,
  });
  record.verify = verify;
  if (!verify.ok) {
    throw new Error(`remote source verification failed: ${JSON.stringify(verify.matches)}`);
  }
  record.createdAt = new Date().toISOString();
  writeJson(path.join(evidenceDir, 'source', 'source-sync.json'), record);
  return { worktreePath, snapshotRef, record, verify };
}

// ---------------------------------------------------------------------------
// Job protocol driver (idempotent: status first; only start when absent/dead)
// ---------------------------------------------------------------------------

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));

function statusRequest(ctx, jobId, commit) {
  return {
    schema: 'shall.remote-worker.job-request.v1',
    op: 'status',
    jobId,
    commit,
    evidenceRoot: ctx.evidenceJobsDir,
  };
}

function startRequest(ctx, { jobId, commit, tree, suiteId, fingerprint, worktreePath, files, timeoutMs, attempt }) {
  return {
    schema: 'shall.remote-worker.job-request.v1',
    op: 'start',
    jobId,
    commit,
    idempotencyKey: `${jobId}-idem-1`,
    sourceDir: worktreePath,
    evidenceRoot: ctx.evidenceJobsDir,
    workload: {
      kind: 'node-test-files',
      files: [...files],
      nodeBin: DISTRIBUTED_CI_NODE_BIN,
      timeoutMs,
      name: suiteId,
    },
    attempt,
    // Persisted by the runner in request.json (it spreads unknown fields).
    suiteId,
    treeHash: tree,
    fingerprint,
  };
}

async function driveRemoteJob({ ctx, jobId, commit, tree, suiteId, fingerprint, worktreePath, files, timeoutMs, maxAttempts, pollIntervalMs, deadlineMs }) {
  const events = [];
  const start = Date.now();
  const deadline = start + deadlineMs;
  let starts = 0;
  let nextAttempt = 1;
  let transportErrors = 0;
  let lastStatus = null;
  let terminal = null;

  while (Date.now() <= deadline) {
    let status = null;
    try {
      status = await remoteRunnerCall(ctx, statusRequest(ctx, jobId, commit), 30000);
      transportErrors = 0;
    } catch (error) {
      transportErrors += 1;
      events.push({ at: new Date().toISOString(), kind: 'status-error', message: clip(formatError(error), 300), transportErrors });
      await sleep(Math.min(pollIntervalMs, Math.max(0, deadline - Date.now())));
      continue;
    }
    lastStatus = status;

    if (status.state === 'completed' || status.state === 'failed') {
      terminal = status;
      events.push({ at: new Date().toISOString(), kind: 'terminal', state: status.state, attempt: status.result?.attempt ?? null });
      break;
    }

    if (status.state === 'running' && status.pidAlive === true) {
      nextAttempt = Math.max(nextAttempt, (status.attempt ?? 0) + 1);
      events.push({ at: new Date().toISOString(), kind: 'running', attempt: status.attempt ?? null, pid: status.pid ?? null });
      await sleep(Math.min(pollIntervalMs, Math.max(0, deadline - Date.now())));
      continue;
    }

    // absent, dead marker or torn terminal marker -> a start request is safe.
    if (status.state === 'running') nextAttempt = Math.max(nextAttempt, (status.attempt ?? 0) + 1);
    if (starts >= maxAttempts) {
      throw new Error(`remote job did not reach a terminal state after ${starts} start attempts (last state ${status.state}); deadline ${Math.round(deadlineMs / 1000)}s`);
    }

    let started = null;
    try {
      started = await remoteRunnerCall(ctx, startRequest(ctx, {
        jobId, commit, tree, suiteId, fingerprint, worktreePath, files, timeoutMs, attempt: nextAttempt,
      }), 30000);
    } catch (error) {
      events.push({ at: new Date().toISOString(), kind: 'start-error', attempt: nextAttempt, message: clip(formatError(error), 300) });
      await sleep(Math.min(pollIntervalMs, Math.max(0, deadline - Date.now())));
      continue;
    }
    starts += 1;
    events.push({
      at: new Date().toISOString(), kind: 'start-response', attempt: nextAttempt,
      state: started.state, resumed: started.resumed === true, adopted: started.adopted === true, pid: started.pid ?? null,
    });
    if (started.state === 'running') nextAttempt = Math.max(nextAttempt, (started.attempt ?? nextAttempt) + 1);
    await sleep(Math.min(pollIntervalMs, Math.max(0, deadline - Date.now())));
  }

  if (!terminal) {
    throw new Error(`remote job ${jobId} did not reach a terminal state before the deadline (last ${JSON.stringify(lastStatus)}; starts=${starts})`);
  }
  return { terminal, events, starts, adoptedExisting: starts === 0, lastStatus };
}

async function readRemoteFileBase64(ctx, remotePath) {
  const result = await sshExec(ctx.host, `base64 < ${q(remotePath)}`, { timeoutMs: 60000 });
  if (!sshOk(result)) throw new Error(`cannot read remote ${remotePath}: ${sshDetail(result)}`);
  const cleaned = result.stdout.replace(/\s+/g, '');
  return Buffer.from(cleaned, 'base64');
}

async function tryReadRemoteText(ctx, remotePath) {
  try {
    return (await readRemoteFileBase64(ctx, remotePath)).toString('utf8');
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Evidence record (w781 shape) + artifact hashes
// ---------------------------------------------------------------------------

function walkEvidenceFiles(rootDir) {
  const out = [];
  const walk = (dir) => {
    for (const name of fs.readdirSync(dir).sort()) {
      const full = path.join(dir, name);
      const stat = fs.statSync(full);
      if (stat.isDirectory()) walk(full);
      else if (stat.isFile()) out.push(full);
    }
  };
  walk(rootDir);
  return out;
}

function collectArtifactHashes(evidenceDir, reserved) {
  const out = {};
  for (const file of walkEvidenceFiles(evidenceDir)) {
    const rel = path.relative(evidenceDir, file).split(path.sep).join('/');
    if (reserved.has(rel)) continue;
    out[rel] = sha256Digest(fs.readFileSync(file));
  }
  return out;
}

export function buildEvidenceChecks({ suiteId, files, commit, tree, worktreePath, hostname, arch, osVersion, nodeVersion, gitVersion, probeCollectedAt, result, summary, verify, manifestDigest, runnerDurationMs }) {
  const testPassed = result.status === 'completed'
    && result.exitCode === 0
    && result.timedOut !== true
    && summary !== null
    && summary.passed === true
    && (result.failureReasons ?? []).length === 0;
  const testMessage = clip(
    `${suiteId}: node --test --test-reporter=tap ${files.length} pure test files at ${commit.slice(0, 12)} on Device B x86_64; tests ${summary?.tests ?? 'n/a'}; pass ${summary?.pass ?? 'n/a'}; fail ${summary?.fail ?? 'n/a'}; skipped ${summary?.skipped ?? 'n/a'}; cancelled ${summary?.cancelled ?? 'n/a'}; duration_ms ${summary?.durationMs ?? 'n/a'}; runner durationMs ${runnerDurationMs ?? result.durationMs}; exit ${result.exitCode}; timedOut ${result.timedOut}; failureReasons ${JSON.stringify(result.failureReasons ?? [])} (raw/stdout.tap)`,
    500,
  );
  const provenancePassed = verify?.ok === true;
  const provenanceMessage = clip(
    `Device B git worktree ${worktreePath} verified at HEAD ${commit} tree ${tree}; SOURCE_COMMIT matches commit; ${files.length} suite files sha256 equal local git blobs; git ls-tree equal local; worktree status is only ?? SOURCE_COMMIT; source manifest ${manifestDigest} (source/source-sync.json)`,
    500,
  );
  const archPassed = arch === 'x86_64' && result?.device?.arch === 'x64' && result?.device?.hostname === hostname;
  const archMessage = clip(
    `Device B x86_64 host facts: hostname ${hostname}; probe os.arch x64 -> x86_64; macOS ${osVersion}; node ${nodeVersion}; git ${gitVersion}; host probe at ${probeCollectedAt}; test runner device.arch ${result?.device?.arch}; runner device.hostname ${result?.device?.hostname}`,
    500,
  );
  return [
    { id: `${suiteId}-unit`, category: 'test', status: testPassed ? 'pass' : 'fail', mandatory: true, message: testMessage },
    { id: 'source-commit-bound', category: 'security', status: provenancePassed ? 'pass' : 'fail', mandatory: true, message: provenanceMessage },
    { id: 'native-architecture-confirmed', category: 'architecture', status: archPassed ? 'pass' : 'fail', mandatory: true, message: archMessage },
  ];
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main(argv) {
  const opts = parseArgs(argv);
  if (opts.help) {
    process.stdout.write(USAGE);
    return 0;
  }
  if (opts._.length > 0) throw new UsageError(`unexpected positional arguments: ${opts._.join(' ')}`);
  if (!opts.jobId) throw new UsageError('--job-id is required');
  if (!JOB_ID_RE.test(opts.jobId)) throw new UsageError(`--job-id must match ${JOB_ID_RE}`);

  const repoRoot = path.resolve(opts.sourceRoot ?? DISTRIBUTED_CI_REPO_ROOT);
  const jobId = opts.jobId;
  const { suiteName, suiteSpec, suiteId, files } = resolveDistributedCISuite(opts);
  const timeoutMs = intOption(opts, 'timeoutMs', 120000);
  if (timeoutMs < 1000 || timeoutMs > 900000) throw new UsageError('--timeout-ms must be within 1000..900000');
  const maxAttempts = intOption(opts, 'maxAttempts', 3);
  const pollIntervalMs = intOption(opts, 'pollIntervalMs', 1000);
  const deadlineMs = intOption(opts, 'deadlineMs', 900000);
  const sshHost = opts.sshHost ?? DISTRIBUTED_CI_DEFAULT_SSH_HOST;

  currentStage = 'resolve-local-commit';
  const commit = gitText(repoRoot, ['rev-parse', '--verify', `${opts.commit ?? 'HEAD'}^{commit}`]);
  const head = gitText(repoRoot, ['rev-parse', 'HEAD']);
  if (commit !== head) {
    throw new Error(`--commit ${commit} is not HEAD (${head}); this runner only snapshots HEAD of the explicit source root`);
  }
  if (!SHA40_RE.test(commit)) throw new Error(`unsupported commit id: ${commit}`);
  const tree = gitText(repoRoot, ['rev-parse', `${commit}^{tree}`]);
  const parentsLine = gitText(repoRoot, ['rev-list', '--parents', '-n', '1', commit]);
  const parents = parentsLine.split(' ').slice(1);
  const baseSha = parents[0];
  if (!baseSha || !SHA40_RE.test(baseSha)) throw new Error('commit has no first parent to use as baseSha');
  const branchRaw = gitText(repoRoot, ['rev-parse', '--abbrev-ref', 'HEAD']);
  const branch = branchRaw === 'HEAD' ? `detached-at-${commit.slice(0, 12)}` : branchRaw;
  for (const rel of files) {
    if (!gitObjectExists(repoRoot, `${commit}:${rel}`)) throw new Error(`test file is not present at ${commit}: ${rel}`);
    const kind = gitText(repoRoot, ['cat-file', '-t', `${commit}:${rel}`]);
    if (kind !== 'blob') throw new Error(`test file is not a blob at ${commit}: ${rel}`);
  }

  currentStage = 'prepare-evidence-dir';
  const evidenceDir = path.resolve(repoRoot, opts.evidenceDir ?? path.join('reports', 'evidence', `distributed-ci-real-${commit.slice(0, 7)}`));
  failureEvidenceDir = evidenceDir;
  fs.mkdirSync(evidenceDir, { recursive: true });
  if (suiteSpec) fs.copyFileSync(suiteSpec.path, path.join(evidenceDir, 'suite-spec.json'));
  console.log(`[w819] commit ${commit} tree ${tree} branch ${branch} base ${baseSha}`);
  console.log(`[w819] job ${jobId} suite ${suiteId}${suiteName ? ` (named suite ${suiteName})` : ''} files ${files.length} evidence ${evidenceDir}`);

  // Snapshot bindings are read from the exact commit object (never the dirty checkout).
  const bindings = readGitBindings(repoRoot, commit, files);
  if (Object.keys(bindings.configHashes).length === 0) throw new Error('no config hashes at commit');
  if (Object.keys(bindings.lockfileHashes).length === 0) throw new Error('no lockfile hash at commit');
  const repoId = deriveLocalCIRepoId({ repoRoot, commitSha: commit });
  writeJson(path.join(evidenceDir, 'bindings.json'), {
    schema: 'w819.distributed-ci.bindings.v1',
    commitSha: commit,
    treeHash: tree,
    baseSha,
    parents,
    branch,
    repoId,
    ...bindings,
  });

  currentStage = 'local-baseline';
  console.log('[w819] local estimates baseline ...');
  const baseline = runLocalBaseline({ repoRoot, files, evidenceDir });
  const snapshotBytes = snapshotBytesOf(repoRoot, commit);
  const estimates = buildEstimates(baseline, snapshotBytes);
  console.log(`[w819] baseline tests ${baseline.summary?.tests ?? 'n/a'} pass ${baseline.summary?.pass ?? 'n/a'} maxRss ${baseline.maxRssBytes} bytes; estimates ${JSON.stringify({ cpuSec: estimates.cpuSec, memoryBytes: estimates.memoryBytes, diskBytes: estimates.diskBytes })}`);

  currentStage = 'local-telemetry';
  const telemetryA = collectLocalTelemetry(repoRoot);
  writeJson(path.join(evidenceDir, 'telemetry', 'telemetry-a.json'), telemetryA);

  currentStage = 'remote-probe';
  console.log(`[w819] probing ${sshHost} ...`);
  const telemetryB = await collectRemoteProbe(sshHost);
  writeJson(path.join(evidenceDir, 'telemetry', 'telemetry-b.json'), telemetryB);
  if (telemetryB.arch !== 'x64') throw new Error(`Device B probe arch is ${telemetryB.arch}; this run requires x86_64`);
  const ctx = remoteContext(telemetryB, { ...opts, sshHost });
  const controllerCIState = readControllerCIState(sshHost);
  const ciStateB = summarizeCIState({ markers: telemetryB.ciMarkers, controllerState: controllerCIState, ownJobId: jobId });
  writeJson(path.join(evidenceDir, 'telemetry', 'ci-state-b.json'), { ...ciStateB, controllerState: { ...controllerCIState, rawStateIncluded: false } });
  const factsA = deriveTelemetryFacts(telemetryA);
  const factsB = deriveTelemetryFacts(telemetryB);
  writeJson(path.join(evidenceDir, 'telemetry', 'derived-facts.json'), {
    schema: 'w819.distributed-ci.derived-telemetry.v1',
    a: factsA,
    b: factsB,
    ciStateB,
  });
  console.log(`[w819] A arch=${factsA.arch} load1=${factsA.load1} thermal=${factsA.thermal} memoryPressure=${factsA.memoryPressure}; B arch=${factsB.arch} load1=${factsB.load1} thermal=${factsB.thermal} memoryPressure=${factsB.memoryPressure} freeMem=${factsB.availableMemoryBytes} freeDisk=${factsB.freeDiskBytes} ci=${JSON.stringify({ running: ciStateB.running, pending: ciStateB.pending })}`);

  currentStage = 'placement';
  const now = new Date().toISOString();
  const fingerprint = deriveWorkloadFingerprint({
    commit, suiteId, files, configDigest: bindings.configDigest,
  });
  const workload = buildCIWorkload({
    commit, suiteId, files, configDigest: bindings.configDigest, now, estimates, fingerprint,
    allowDuplicate: opts.allowDuplicate === true,
  });
  const dedupeState = opts.allowDuplicate === true ? {} : buildDedupeState(telemetryB.ciMarkers, jobId);
  const placementInput = buildPlacementInput({
    now, workload, telemetryA, telemetryB, ciStateB, state: dedupeState,
  });
  writeJson(path.join(evidenceDir, 'placement', 'placement-input.json'), placementInput);
  const plan = planCIWorkloadPlacement(placementInput);
  writeJson(path.join(evidenceDir, 'placement', 'plan.json'), plan);
  const decision = plan.decisions.find((entry) => entry.workloadId === workload.id) ?? null;
  if (!decision) throw new Error('planner returned no decision for the workload');
  const decisionSummary = {
    workloadId: decision.workloadId,
    decision: decision.decision,
    deviceId: decision.deviceId,
    reasonCode: decision.reasonCode,
    explanation: decision.explanation,
    consideredDevices: decision.consideredDevices,
    fingerprint: decision.fingerprint,
    estimate: decision.estimate,
  };
  writeJson(path.join(evidenceDir, 'placement', 'decision.json'), decisionSummary);
  console.log(`[w819] placement: ${decision.decision} ${decision.deviceId ?? ''} (${decision.reasonCode}) — ${decision.explanation}`);

  if (decision.decision !== 'placed') {
    writeJson(path.join(evidenceDir, 'run-summary.json'), {
      schema: 'w819.distributed-ci.run-summary.v1',
      status: 'deferred',
      generatedAt: new Date().toISOString(),
      jobId, commitSha: commit, treeHash: tree, branch, suiteId, files,
      placement: decisionSummary,
      evidence: null,
    });
    return 4;
  }
  if (decision.deviceId !== 'device-b-intel') {
    throw new Error(`planner placed the x86_64 workload on unexpected device ${decision.deviceId}`);
  }
  if (opts.planOnly === true) {
    console.log('[w819] plan-only: placement was placed on device-b-intel; stopping before remote sync');
    return 0;
  }

  currentStage = 'remote-source-sync';
  console.log('[w819] syncing exact-commit source on Device B ...');
  const source = await ensureRemoteSource(ctx, { repoRoot, commit, tree, files, bindings, evidenceDir });
  console.log(`[w819] worktree ${source.worktreePath} verified (${source.record.reused ? 'reused' : 'created'})`);

  currentStage = 'remote-runner';
  const runner = await ensureRemoteRunner(ctx);
  writeJson(path.join(evidenceDir, 'source', 'runner-check.json'), runner);
  if (runner.usedSha256 !== runner.localRunnerSha256) throw new Error('remote runner digest mismatch');
  console.log(`[w819] w786 runner ${runner.usedPath} sha256 ${runner.usedSha256.slice(0, 16)}... (${runner.source})`);

  currentStage = 'remote-job';
  console.log(`[w819] driving job ${jobId} on Device B ...`);
  const driven = await driveRemoteJob({
    ctx, jobId, commit, tree, suiteId, fingerprint,
    worktreePath: source.worktreePath, files, timeoutMs, maxAttempts, pollIntervalMs, deadlineMs,
  });
  writeJson(path.join(evidenceDir, 'raw', 'job-events.json'), {
    schema: 'w819.distributed-ci.job-events.v1',
    jobId, commit, starts: driven.starts, adoptedExisting: driven.adoptedExisting,
    events: driven.events,
  });
  const terminal = driven.terminal;
  if (!terminal?.result || typeof terminal.result !== 'object') throw new Error('terminal status carried no result object');
  const result = terminal.result;
  console.log(`[w819] job terminal: ${terminal.state} tests=${result.summary?.tests} pass=${result.summary?.pass} fail=${result.summary?.fail} duration_ms=${result.summary?.durationMs} exit=${result.exitCode}`);

  currentStage = 'fetch-artifacts';
  const jobDir = `${ctx.evidenceJobsDir}/${jobId}`;
  const resultBytes = await readRemoteFileBase64(ctx, `${jobDir}/result.json`);
  const stdoutBytes = await readRemoteFileBase64(ctx, `${jobDir}/stdout.tap`);
  const stderrBytes = await readRemoteFileBase64(ctx, `${jobDir}/stderr.txt`);
  const markerText = await tryReadRemoteText(ctx, `${jobDir}/marker.json`);
  const requestText = await tryReadRemoteText(ctx, `${jobDir}/request.json`);
  const attemptsText = await tryReadRemoteText(ctx, `${jobDir}/attempts.ndjson`);
  fs.mkdirSync(path.join(evidenceDir, 'raw'), { recursive: true });
  fs.writeFileSync(path.join(evidenceDir, 'raw', 'result.json'), resultBytes);
  fs.writeFileSync(path.join(evidenceDir, 'raw', 'stdout.tap'), stdoutBytes);
  fs.writeFileSync(path.join(evidenceDir, 'raw', 'stderr.txt'), stderrBytes);
  if (markerText !== null) fs.writeFileSync(path.join(evidenceDir, 'raw', 'marker.json'), markerText);
  if (requestText !== null) fs.writeFileSync(path.join(evidenceDir, 'raw', 'request.json'), requestText);
  if (attemptsText !== null) fs.writeFileSync(path.join(evidenceDir, 'raw', 'attempts.ndjson'), attemptsText);
  const combined = Buffer.concat([stdoutBytes, Buffer.from('\n'), stderrBytes]);
  fs.writeFileSync(path.join(evidenceDir, 'raw', 'combined.log'), combined);
  const remoteResult = JSON.parse(resultBytes.toString('utf8'));
  if (JSON.stringify(remoteResult) !== JSON.stringify(result)) {
    throw new Error('remote result.json differs from the status result object');
  }
  if (remoteResult.jobId !== jobId || remoteResult.commit !== commit) throw new Error('remote result job/commit mismatch');
  const stdoutText = stdoutBytes.toString('utf8');
  const summary = parseTapSummary(stdoutText);
  if (!summary) throw new Error('remote stdout.tap contained no TAP summary');
  if (JSON.stringify(summary) !== JSON.stringify(remoteResult.summary)) throw new Error('TAP summary re-parse differs from result.summary');
  if (sha256Hex(stdoutBytes) !== remoteResult.logDigests?.stdoutSha256) throw new Error('stdout sha256 differs from result.logDigests.stdoutSha256');
  if (sha256Hex(stderrBytes) !== remoteResult.logDigests?.stderrSha256) throw new Error('stderr sha256 differs from result.logDigests.stderrSha256');
  const combinedSha256 = sha256Hex(combined);
  if (combinedSha256 !== remoteResult.logDigests?.combinedSha256) throw new Error('combined log sha256 differs from result.logDigests.combinedSha256');
  if (remoteResult.sourceCommitObserved !== commit || remoteResult.sourceCommitMatches !== true) throw new Error('remote result SOURCE_COMMIT binding is not true');
  if (remoteResult.device?.arch !== 'x64' || remoteResult.device?.hostname !== telemetryB.hostname) throw new Error('remote result device facts differ from the host probe');

  currentStage = 'post-run-source-verify';
  const postVerify = await verifyRemoteWorktree(ctx, {
    worktreePath: source.worktreePath, commit, tree, files,
    localLsTree: bindings.lsTree, suiteFileHashes: bindings.suiteFileHashes,
  });
  writeJson(path.join(evidenceDir, 'source', 'post-run-verify.json'), postVerify);
  const manifestDigest = localCISha256({
    commitSha: commit, treeHash: tree, worktreePath: source.worktreePath,
    snapshotRef: source.snapshotRef, filesSha256: source.verify.filesSha256, lsTree: source.verify.lsTree,
  });

  currentStage = 'evidence';
  const checks = buildEvidenceChecks({
    suiteId, files, commit, tree, worktreePath: source.worktreePath,
    hostname: telemetryB.hostname, arch: factsB.arch, osVersion: telemetryB.osVersion,
    nodeVersion: remoteResult.device?.nodeVersion ?? telemetryB.nodeVersion,
    gitVersion: telemetryB.gitVersion ?? null,
    probeCollectedAt: telemetryB.collectedAt,
    result: remoteResult, summary,
    verify: { ok: postVerify.ok && source.verify.ok },
    manifestDigest, runnerDurationMs: remoteResult.durationMs,
  });
  const artifactHashes = collectArtifactHashes(evidenceDir, new Set([
    'evidence-x86_64.json', 'evidence-validation.json', 'run-summary.json', 'SHA256SUMS.txt', 'run-failure.json',
  ]));
  for (const [rel, digest] of Object.entries(bindings.suiteFileHashes)) {
    artifactHashes[`suite/${rel}`] = digest;
  }
  const evidenceInput = {
    schema: 'shall.localCI.evidence.v1',
    version: 1,
    evidenceId: `ev-${commit.slice(0, 8)}-x86_64-${sshHost}-${suiteId}`,
    repoId,
    branch,
    commitSha: commit,
    treeHash: tree,
    baseSha,
    candidateId: `cand-w819-${suiteId}-${commit.slice(0, 8)}`,
    mergeTrainId: null,
    deviceId: sshHost,
    os: `macOS ${telemetryB.osVersion} (Darwin x86_64; host ${telemetryB.hostname})`,
    architecture: 'x86_64',
    runtimeVersions: { node: remoteResult.device?.nodeVersion ?? telemetryB.nodeVersion },
    toolchainVersions: telemetryB.gitVersion ? { git: telemetryB.gitVersion } : {},
    lockfileHashes: bindings.lockfileHashes,
    configHashes: bindings.configHashes,
    suiteId,
    startedAt: remoteResult.startedAt,
    endedAt: remoteResult.finishedAt,
    checks,
    artifactHashes,
    logDigest: `sha256:${combinedSha256}`,
    policyId: 'w819-distributed-ci-runner-evidence-v1',
    policyVersion: 1,
  };
  for (const check of checks) {
    if (check.message.length > 500) throw new Error(`evidence check ${check.id} message exceeds 500 chars`);
  }
  const evidence = createLocalCIEvidence(evidenceInput);
  const validation = validateLocalCIEvidence(evidence);
  writeJson(path.join(evidenceDir, 'evidence-x86_64.json'), evidence);
  writeJson(path.join(evidenceDir, 'evidence-validation.json'), {
    schema: 'w819.distributed-ci.evidence-validation.v1',
    validatedAt: new Date().toISOString(),
    valid: validation.valid,
    code: validation.code,
    digest: evidence.digest,
    expectedDigest: validation.digest ?? null,
  });
  const outcome = evidence.outcomes;
  const passed = validation.valid === true && outcome.fail === 0 && outcome.pass > 0;
  const runSummary = {
    schema: 'w819.distributed-ci.run-summary.v1',
    status: passed ? 'completed' : 'completed-with-failures',
    generatedAt: new Date().toISOString(),
    jobId,
    taskId: 'DISTRIBUTED-CI-RUNNER',
    treeId: 'tree-5b69afa374319480',
    commitSha: commit,
    treeHash: tree,
    baseSha,
    parents,
    branch,
    sourceRoot: repoRoot,
    jobIdShort: commit.slice(0, 12),
    suiteId,
    suiteName,
    suiteSpecSha256: suiteSpec?.sha256 ?? null,
    files,
    command: [DISTRIBUTED_CI_NODE_BIN, '--test', '--test-reporter=tap', ...files],
    placement: decisionSummary,
    dedupeState,
    fingerprint,
    sqlite: null,
    remote: {
      sshHost,
      hostname: telemetryB.hostname,
      arch: telemetryB.arch,
      osVersion: telemetryB.osVersion,
      nodeVersion: telemetryB.nodeVersion,
      gitVersion: telemetryB.gitVersion,
      worktreePath: source.worktreePath,
      snapshotRef: source.snapshotRef,
      worktreeCreated: source.record.created,
      worktreeReused: source.record.reused,
      runnerPath: runner.usedPath,
      runnerSha256: runner.usedSha256,
      runnerSource: runner.source,
      manifestDigest,
    },
    result: {
      status: remoteResult.status,
      exitCode: remoteResult.exitCode,
      timedOut: remoteResult.timedOut,
      failureReasons: remoteResult.failureReasons,
      startedAt: remoteResult.startedAt,
      finishedAt: remoteResult.finishedAt,
      durationMs: remoteResult.durationMs,
      summary,
      logDigests: remoteResult.logDigests,
      sourceCommitObserved: remoteResult.sourceCommitObserved,
      sourceCommitMatches: remoteResult.sourceCommitMatches,
      attempt: remoteResult.attempt,
    },
    driver: { starts: driven.starts, adoptedExisting: driven.adoptedExisting },
    evidence: {
      path: 'evidence-x86_64.json',
      digest: evidence.digest,
      valid: validation.valid,
      outcomes: outcome,
      checks: evidence.checks.map((check) => ({ id: check.id, category: check.category, status: check.status, mandatory: check.mandatory })),
      logDigest: evidence.logDigest,
    },
    identityNote: 'deviceId is the SSH alias vanthor-intel-worker; hostname is the probed machine name.',
    limits: [
      `Only the ${files.length} selected pure test files run; no L4/full suite, no install, no credentials, no cloud.`,
      'No merge-gate policy evaluation: this script produces a commit-bound evidence record, not a merge decision.',
      'Device A Kiorly state is not observable here and was conservatively treated as busy; Device A thermal/CI telemetry gaps fail closed.',
      'baseSha is the first parent of the commit; branch is the local worktree branch name.',
    ],
  };
  writeJson(path.join(evidenceDir, 'run-summary.json'), runSummary);

  // SHA256SUMS over every evidence file (excluding itself).
  const allFiles = walkEvidenceFiles(evidenceDir).filter((file) => path.basename(file) !== 'SHA256SUMS.txt').sort();
  const sums = allFiles.map((file) => {
    const rel = path.relative(evidenceDir, file).split(path.sep).join('/');
    return `${sha256Hex(fs.readFileSync(file))}  ${rel}`;
  }).join('\n');
  fs.writeFileSync(path.join(evidenceDir, 'SHA256SUMS.txt'), `${sums}\n`);

  console.log(`[w819] evidence ${validation.valid ? 'VALID' : 'INVALID'} digest ${evidence.digest}`);
  console.log(`[w819] outcomes pass=${outcome.pass} fail=${outcome.fail} skip=${outcome.skip}; tests=${summary.tests} pass=${summary.pass} fail=${summary.fail} skipped=${summary.skipped} duration_ms=${summary.durationMs}`);
  return passed ? 0 : 4;
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  }).catch((error) => {
    console.error(`[w819] ERROR (${currentStage}): ${formatError(error)}`);
    if (failureEvidenceDir) {
      try {
        fs.mkdirSync(failureEvidenceDir, { recursive: true });
        writeJson(path.join(failureEvidenceDir, 'run-failure.json'), {
          schema: 'w819.distributed-ci.run-failure.v1',
          at: new Date().toISOString(),
          stage: currentStage,
          error: formatError(error),
        });
      } catch { /* best effort */ }
    }
    process.exitCode = error instanceof UsageError ? 2 : 6;
  });
}
