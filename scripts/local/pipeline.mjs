#!/usr/bin/env node
// Vanthor — reproducible local pipeline (L0..L4).
//
// Dependency-free wrapper that shares the repository's existing CI building
// blocks (scripts/secret-scan.mjs, scripts/privacy-scan.mjs, the CI test flags
// and scripts/ci/run-budgeted-tests.mjs) instead of duplicating them.
//
// Safety defaults:
//   - L1/L2/L3 never run a full suite unless an explicit selection is given.
//   - Glob/full-suite selection is refused unless --allow-glob is passed.
//   - Test processes get a throwaway HOME/TMPDIR/XDG/SHALL_DATA_DIR/SHALL_STATE_DIR
//     and SHALL_KEYCHAIN_VAULT_TEST=0 (keychain-free by default).
//   - L2 refuses the main checkout and requires the caller's linked worktree.
//   - L3 migrations use an isolated temp DB, never the default data DB.
//   - L4 is plan-only unless --execute is passed: it never launches the heavy
//     suite by default and checks container-engine availability first.
//   - No network, credentials, live devices or billing operations anywhere.
import { spawn, spawnSync } from 'node:child_process';
import {
  accessSync,
  constants as fsConstants,
  existsSync,
  globSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const PIPELINE_SCHEMA = 'shall.local-pipeline.v1';
export const EXIT = Object.freeze({ OK: 0, FAILED: 1, USAGE: 2, NOT_VERIFIED: 3 });
export const LEVELS = Object.freeze(['L0', 'L1', 'L2', 'L3', 'L4']);
export const L3_DEFAULT_STEPS = Object.freeze(['security', 'tests', 'migrations', 'build', 'browser']);
export const DEFAULT_TEST_TIMEOUT_MS = 120000;
export const MAX_CONSERVATIVE_CONCURRENCY = 2;
export const MAX_HEAVY_CONCURRENCY = 4;
export const L4_DEFAULT_BUDGET_SECONDS = 900;
export const L4_MIN_BUDGET_SECONDS = 60;
export const L4_MAX_BUDGET_SECONDS = 7200;
export const L4_BUDGET_ENV_VAR = 'CI_TEST_BUDGET_SECONDS';
export const L4_BUDGET_HOST_ENV = 'L4_BUDGET_SECONDS';

const L3_STEP_NAMES = new Set(L3_DEFAULT_STEPS);
const JS_FILE_RE = /\.(?:js|mjs|cjs)$/i;
const TEST_FILE_RE = /\.(?:test|spec)\.(?:js|mjs|cjs)$/i;
const BROWSER_TEST_RE = /(?:browser|e2e|playwright|live-ui)/i;
const NPM = process.platform === 'win32' ? 'npm.cmd' : 'npm';

export class UsageError extends Error {}

export function levelList() {
  return [
    { level: 'L0', summary: 'Fast syntax, package-manifest JSON, workflow-trigger validator (if present), secret scan, advisory privacy scan and blocking legacy-brand guard (when present)' },
    { level: 'L1', summary: 'Targeted/affected unit tests selected explicitly with --test-files/--files or --since <sha>' },
    { level: 'L2', summary: 'Per-worker module/contract tests inside the caller\'s linked worktree with per-run isolated HOME/data/state' },
    { level: 'L3', summary: 'Combined local batch: security, targeted tests, temp-DB migrations, available build script, browser E2E only with verified prerequisites' },
    { level: 'L4', summary: 'Clean disposable Linux container plan (pinned Node 24, npm ci --ignore-scripts, full regression, packaging smoke, Playwright); plan-only by default' },
  ];
}

export function usage(level = null) {
  const common = [
    'Usage:',
    '  node scripts/local/pipeline.mjs --list | --help',
    '  node scripts/local/pipeline.mjs L0 [options]',
    '  node scripts/local/pipeline.mjs L1 --test-files <test.js> [more...] [options]',
    '  node scripts/local/pipeline.mjs L1 --since <sha> [options]',
    '  node scripts/local/pipeline.mjs L2 --test-files <test.js> [options]   # from a linked worktree',
    '  node scripts/local/pipeline.mjs L3 --sha <integrated-sha> --since <base-sha> [options]',
    '  node scripts/local/pipeline.mjs L4 --plan [options]                 # default plan-only',
    '',
    'Common options:',
    '  --json                      Emit machine-readable JSON (schema shall.local-pipeline.v1)',
    '  --files <p...>              Explicit file selectors (L0: JS files; L1-L3: test files)',
    '  --test-files <p...>         Alias for --files on L1-L3',
    '  --since <sha>               Select changed/new files since a commit (git diff + untracked)',
    '  --allow-glob                Explicitly allow glob selectors (full-suite globs are refused otherwise)',
    '  --concurrency <1..2>        node --test concurrency (default: 1 for L1/L2, 2 for L3)',
    '  --allow-heavy-concurrency   Explicitly raise the cap to 4 (never automatic)',
    '  --timeout-ms <ms>           node --test-timeout (default: 120000)',
    '  --keep-temp                 Keep the throwaway isolation directory for debugging',
    '',
    'Level options:',
    '  L0: --no-privacy            Skip the optional advisory privacy scan',
    '  L2: --worktree <dir>        Target another linked worktree (main checkout is refused)',
    '  L3: --sha <sha>             Assert current HEAD equals the integrated SHA (clean tree required)',
    '      --allow-dirty           Record a dirty tree with --sha instead of refusing',
    '      --steps <a,b,...>       Subset of security,tests,migrations,build,browser (default: all)',
    '      --browser-test-files    Explicit browser/E2E test files',
    '      --chromium <path>       Override Chromium prereq detection (missing path = missing prereq)',
    '      --playwright-core <dir> Override playwright-core prereq detection',
    '      --history[=N|all] | --no-history   Override the security wrapper history scan depth',
    '      --audit                 Opt in to npm audit (network; off by default)',
    '  L4: --plan                  Emit the validated command plan without executing (default)',
    '      --execute               Run the plan only if prerequisites pass (owner permission required)',
    '      --cpus <n> --memory <e.g. 10g> --pids-limit <n>   Plan resource limits',
    '      --budget-seconds <60..7200>   Local L4 test wall budget (default 900; env L4_BUDGET_SECONDS)',
    '                            Passed to the container as CI_TEST_BUDGET_SECONDS=<n>',
    '',
    'Exit codes:',
    '  0  all requested applicable checks passed (or L4 plan emitted)',
    '  1  a check failed',
    '  2  usage / invalid selection / guard refused',
    '  3  not verified: missing prerequisite or skip prevented a requested check',
    '',
    'Safety notes:',
    '  - A skip or missing prerequisite is never counted as verified (see verifiedChecks).',
    '  - Test runs receive throwaway HOME/TMPDIR/XDG/SHALL_DATA_DIR/SHALL_STATE_DIR and',
    '    SHALL_KEYCHAIN_VAULT_TEST=0. Keychain STOP: no full macOS/Keychain suite here.',
    '  - L2/L3 never touch the main checkout; L3 migrations use a temp DB only.',
    '  - L4 default does not launch Docker/VM work; it only records engine availability.',
  ];
  if (level) {
    const entry = levelList().find((item) => item.level === level);
    return [`${level}: ${entry ? entry.summary : ''}`, '', ...common, ''].join('\n');
  }
  return [
    'Vanthor — local pipeline (dependency-free)',
    '',
    ...levelList().map((item) => `  ${item.level}  ${item.summary}`),
    '',
    ...common,
    '',
  ].join('\n');
}

export function parseLevelArgs(level, argv) {
  const opts = {
    json: false,
    help: false,
    files: [],
    browserFiles: [],
    since: null,
    allowGlob: false,
    concurrency: null,
    timeoutMs: null,
    allowHeavyConcurrency: false,
    sha: null,
    steps: null,
    worktree: null,
    noPrivacy: false,
    history: undefined,
    noHistory: false,
    audit: false,
    chromium: null,
    playwrightCore: null,
    execute: false,
    plan: false,
    keepTemp: false,
    allowDirty: false,
    cpus: null,
    memory: null,
    pidsLimit: null,
    budgetSeconds: null,
    positional: [],
  };

  const valueFor = (arg, name, index) => {
    const eq = arg.indexOf('=');
    if (eq !== -1) return { value: arg.slice(eq + 1), next: index };
    if (index + 1 >= argv.length) throw new UsageError(`${name} requires a value`);
    return { value: argv[index + 1], next: index + 1 };
  };

  const takeFileList = (arg, name, index) => {
    const values = [];
    let cursor = index;
    const eq = arg.indexOf('=');
    if (eq !== -1) {
      values.push(...arg.slice(eq + 1).split(','));
    } else {
      if (cursor + 1 >= argv.length || argv[cursor + 1].startsWith('-')) throw new UsageError(`${name} requires at least one path`);
      cursor += 1;
      values.push(...argv[cursor].split(','));
    }
    while (cursor + 1 < argv.length && !argv[cursor + 1].startsWith('-')) {
      cursor += 1;
      values.push(...argv[cursor].split(','));
    }
    const cleaned = values.map((item) => item.trim()).filter(Boolean);
    if (cleaned.length === 0) throw new UsageError(`${name} requires at least one path`);
    return { values: cleaned, next: cursor };
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') {
      opts.positional.push(...argv.slice(i + 1));
      break;
    }
    if (!arg.startsWith('-')) {
      opts.positional.push(arg);
      continue;
    }
    const name = arg.includes('=') ? arg.slice(0, arg.indexOf('=')) : arg;
    if (name === '--json') opts.json = true;
    else if (name === '--help' || name === '-h') opts.help = true;
    else if (name === '--allow-glob') opts.allowGlob = true;
    else if (name === '--allow-heavy-concurrency') opts.allowHeavyConcurrency = true;
    else if (name === '--no-privacy') opts.noPrivacy = true;
    else if (name === '--no-history') opts.noHistory = true;
    else if (name === '--audit') opts.audit = true;
    else if (name === '--execute') opts.execute = true;
    else if (name === '--plan') opts.plan = true;
    else if (name === '--keep-temp') opts.keepTemp = true;
    else if (name === '--allow-dirty') opts.allowDirty = true;
    else if (name === '--files' || name === '--test-files') {
      const taken = takeFileList(arg, name, i);
      opts.files.push(...taken.values);
      i = taken.next;
    } else if (name === '--browser-test-files' || name === '--browser-files') {
      const taken = takeFileList(arg, name, i);
      opts.browserFiles.push(...taken.values);
      i = taken.next;
    } else if (name === '--since') {
      const taken = valueFor(arg, name, i);
      opts.since = taken.value;
      i = taken.next;
    } else if (name === '--concurrency' || name === '--test-concurrency') {
      const taken = valueFor(arg, name, i);
      opts.concurrency = Number(taken.value);
      i = taken.next;
    } else if (name === '--timeout-ms' || name === '--test-timeout-ms') {
      const taken = valueFor(arg, name, i);
      opts.timeoutMs = Number(taken.value);
      i = taken.next;
    } else if (name === '--sha') {
      const taken = valueFor(arg, name, i);
      opts.sha = taken.value;
      i = taken.next;
    } else if (name === '--steps') {
      const taken = valueFor(arg, name, i);
      opts.steps = taken.value;
      i = taken.next;
    } else if (name === '--chromium') {
      const taken = valueFor(arg, name, i);
      opts.chromium = taken.value;
      i = taken.next;
    } else if (name === '--playwright-core') {
      const taken = valueFor(arg, name, i);
      opts.playwrightCore = taken.value;
      i = taken.next;
    } else if (name === '--worktree' || name === '--cwd') {
      const taken = valueFor(arg, name, i);
      opts.worktree = taken.value;
      i = taken.next;
    } else if (name === '--history') {
      if (arg.includes('=')) {
        opts.history = arg.slice(arg.indexOf('=') + 1);
      } else if (i + 1 < argv.length && !argv[i + 1].startsWith('-')) {
        opts.history = argv[++i];
      } else {
        opts.history = '50';
      }
      if (opts.history !== 'all' && !(Number.isInteger(Number(opts.history)) && Number(opts.history) >= 1)) {
        throw new UsageError('--history expects a positive integer or "all"');
      }
      opts.noHistory = false;
    } else if (name === '--cpus') {
      const taken = valueFor(arg, name, i);
      opts.cpus = Number(taken.value);
      i = taken.next;
    } else if (name === '--memory') {
      const taken = valueFor(arg, name, i);
      opts.memory = taken.value;
      i = taken.next;
    } else if (name === '--pids-limit') {
      const taken = valueFor(arg, name, i);
      opts.pidsLimit = Number(taken.value);
      i = taken.next;
    } else if (name === '--budget-seconds') {
      const taken = valueFor(arg, name, i);
      opts.budgetSeconds = taken.value;
      i = taken.next;
    } else {
      throw new UsageError(`unknown option: ${arg}`);
    }
  }

  if (opts.positional.length) {
    if (level === 'L4') throw new UsageError(`unexpected positional argument for L4: ${opts.positional[0]}`);
    opts.files.push(...opts.positional);
    opts.positional = [];
  }
  if (level !== 'L1' && level !== 'L2' && level !== 'L3' && opts.browserFiles.length) {
    throw new UsageError('--browser-test-files is only valid for L3');
  }
  if (level !== 'L3' && level !== 'L4' && opts.sha) throw new UsageError('--sha is only valid for L3/L4');
  if (level !== 'L3' && opts.steps) throw new UsageError('--steps is only valid for L3');
  if (level !== 'L2' && opts.worktree) throw new UsageError('--worktree is only valid for L2');
  if (level !== 'L3' && (opts.chromium || opts.playwrightCore)) throw new UsageError('--chromium/--playwright-core are only valid for L3');
  if (level !== 'L4' && (opts.execute || opts.plan || opts.cpus || opts.memory || opts.pidsLimit || opts.budgetSeconds !== null)) {
    throw new UsageError('--plan/--execute/--cpus/--memory/--pids-limit/--budget-seconds are only valid for L4');
  }
  if (level === 'L0' && (opts.audit || opts.history || opts.noHistory)) throw new UsageError('--audit/--history are only valid for L3 (security stage)');
  if (level !== 'L3' && (opts.audit || opts.history || opts.noHistory)) throw new UsageError('--audit/--history are only valid for L3');
  if (level !== 'L0' && opts.noPrivacy) throw new UsageError('--no-privacy is only valid for L0');
  if (level === 'L4' && (opts.files.length || opts.since || opts.concurrency !== null || opts.timeoutMs !== null)) {
    throw new UsageError('L4 does not accept --files/--since/--concurrency/--timeout-ms');
  }
  return opts;
}

// ---------------------------------------------------------------------------
// Generic helpers
// ---------------------------------------------------------------------------

function toPosix(value) {
  return value.split(path.sep).join('/');
}

function isGlobSelector(value) {
  return /[*?[\]{}]/.test(value);
}

function dedupeSorted(values) {
  return [...new Set(values)].sort((a, b) => a.localeCompare(b));
}

function tail(text, limit) {
  const value = String(text ?? '');
  return value.length <= limit ? value : value.slice(value.length - limit);
}

export function displayCommand(argv) {
  return argv
    .map((arg, index) => {
      let shown = String(arg);
      if (arg === process.execPath) shown = 'node';
      const needsQuotes = /[\s"'`$\\]/.test(shown);
      return needsQuotes ? JSON.stringify(shown) : shown;
    })
    .join(' ');
}

function gitRun(cwd, args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 128 * 1024 * 1024 });
  return {
    exitCode: typeof result.status === 'number' ? result.status : (result.error ? 127 : 1),
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    error: result.error ? result.error.message : null,
  };
}

function gitInfo(root) {
  const head = gitRun(root, ['rev-parse', 'HEAD']).stdout.trim();
  const branchRaw = gitRun(root, ['branch', '--show-current']).stdout.trim();
  const gitDirRaw = gitRun(root, ['rev-parse', '--git-dir']).stdout.trim();
  const commonRaw = gitRun(root, ['rev-parse', '--git-common-dir']).stdout.trim();
  const gitDir = gitDirRaw ? (path.isAbsolute(gitDirRaw) ? gitDirRaw : path.resolve(root, gitDirRaw)) : null;
  const commonDir = commonRaw ? (path.isAbsolute(commonRaw) ? commonRaw : path.resolve(root, commonRaw)) : null;
  const status = gitRun(root, ['status', '--porcelain=v1']);
  const isLinkedWorktree = Boolean(gitDir && commonDir && gitDir !== commonDir);
  return {
    head,
    branch: branchRaw || null,
    gitDir,
    commonDir,
    isLinkedWorktree,
    isMainCheckout: !isLinkedWorktree,
    dirty: status.stdout.trim().length > 0,
  };
}

function bootRepo(cwd = process.cwd()) {
  const top = gitRun(cwd, ['rev-parse', '--show-toplevel']);
  if (top.exitCode !== 0) throw new UsageError('not a git repository (or git is unavailable)');
  const root = realpathSync(top.stdout.trim());
  return { root, git: gitInfo(root) };
}

function applyGit(report, git) {
  report.sha = git.head || null;
  report.branch = git.branch;
  report.workingTreeDirty = git.dirty;
  report.isLinkedWorktree = git.isLinkedWorktree;
}

export function newReport(level, root = null) {
  return {
    schema: PIPELINE_SCHEMA,
    level,
    generator: 'scripts/local/pipeline.mjs',
    generatedAt: new Date().toISOString(),
    durationMs: 0,
    exitCode: EXIT.OK,
    status: 'passed',
    verified: false,
    root,
    sha: null,
    branch: null,
    workingTreeDirty: null,
    requestedSteps: level === 'L3' ? [] : undefined,
    notRequestedSteps: level === 'L3' ? [] : undefined,
    commands: [],
    steps: [],
    failures: [],
    missingPrerequisites: [],
    skips: [],
    notApplicable: [],
    verifiedChecks: [],
    advisory: [],
  };
}

function addMissing(report, id, reason, blocking = true) {
  report.missingPrerequisites.push({ id, reason, blocking });
}

function addSkip(report, id, reason, blocking = true) {
  report.skips.push({ id, reason, blocking });
}

function addNotApplicable(report, id, reason) {
  report.notApplicable.push({ id, reason });
}

function makeStep(id, argv, result, extra = {}) {
  const failed = result.exitCode !== 0;
  const step = {
    id,
    command: displayCommand(argv),
    argv,
    exitCode: result.exitCode,
    durationMs: result.durationMs,
    status: extra.status ?? (failed ? 'failed' : 'passed'),
    signal: result.signal ?? null,
    ...extra,
  };
  if (failed) {
    step.message = result.error && result.spawnFailed ? `command could not start: ${result.error}` : `command exited ${result.exitCode}`;
    step.stderrTail = tail(result.stderr, 3000);
    step.stdoutTail = tail(result.stdout, 2000);
  }
  return step;
}

function recordStep(report, step) {
  report.steps.push(step);
  if (step.argv) {
    const commandRecord = {
      id: step.id,
      command: step.command,
      argv: step.argv,
      exitCode: step.exitCode,
      durationMs: step.durationMs,
      status: step.status,
      advisory: step.advisory === true,
    };
    if (typeof step.stderrTail === 'string') commandRecord.stderrTail = step.stderrTail;
    if (typeof step.stdoutTail === 'string') commandRecord.stdoutTail = step.stdoutTail;
    report.commands.push(commandRecord);
  }
  if (step.status === 'failed') {
    report.failures.push({
      stepId: step.id,
      message: step.message ?? `command exited ${step.exitCode}`,
      exitCode: step.exitCode,
    });
  } else if (step.status === 'passed' && step.advisory !== true) {
    report.verifiedChecks.push(step.id);
  }
  if (step.advisory === true && step.status !== 'failed') report.advisory.push(step.id);
  return step;
}

function finish(report, started) {
  report.durationMs = Date.now() - started;
  if (report.failures.length > 0) {
    report.status = 'failed';
    report.exitCode = EXIT.FAILED;
  } else if (report.missingPrerequisites.some((item) => item.blocking) || report.skips.some((item) => item.blocking)) {
    report.status = 'not-verified';
    report.exitCode = EXIT.NOT_VERIFIED;
  } else {
    report.status = 'passed';
    report.exitCode = EXIT.OK;
  }
  report.verified = report.status === 'passed';
  return report;
}

/**
 * Spawn an asynchronous child, capture bounded output and optionally forward
 * it live to stderr (never stdout, so --json output stays machine-readable).
 */
function runChild(argv, { cwd = process.cwd(), env = process.env, forward = false, timeoutMs = 0 } = {}) {
  return new Promise((resolve) => {
    const started = Date.now();
    const childEnv = { ...env };
    // A nested `node --test` inherits this marker from an outer test runner and
    // would skip every file with exit 0. Always strip it from pipeline children.
    delete childEnv.NODE_TEST_CONTEXT;
    let child;
    try {
      child = spawn(argv[0], argv.slice(1), { cwd, env: childEnv, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      resolve({ exitCode: 127, signal: null, durationMs: Date.now() - started, stdout: '', stderr: '', spawnFailed: true, error: error.message });
      return;
    }
    const MAX_CAPTURE = 8 * 1024 * 1024;
    let stdout = '';
    let stderr = '';
    let settled = false;
    let timer = null;
    const done = (value) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(value);
    };
    child.stdout.on('data', (chunk) => {
      const text = chunk.toString('utf8');
      if (stdout.length < MAX_CAPTURE) stdout += text.slice(0, MAX_CAPTURE - stdout.length);
      if (forward) process.stderr.write(text);
    });
    child.stderr.on('data', (chunk) => {
      const text = chunk.toString('utf8');
      if (stderr.length < MAX_CAPTURE) stderr += text.slice(0, MAX_CAPTURE - stderr.length);
      if (forward) process.stderr.write(text);
    });
    child.on('error', (error) => {
      done({ exitCode: 127, signal: null, durationMs: Date.now() - started, stdout, stderr, spawnFailed: true, error: error.message });
    });
    child.on('close', (code, signal) => {
      done({ exitCode: typeof code === 'number' ? code : 1, signal: signal ?? null, durationMs: Date.now() - started, stdout, stderr, spawnFailed: false, error: null });
    });
    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        try { child.kill('SIGTERM'); } catch { /* already gone */ }
        setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* already gone */ } }, 2000).unref();
      }, timeoutMs);
    }
  });
}

// ---------------------------------------------------------------------------
// Selection and isolation helpers
// ---------------------------------------------------------------------------

function fileKindMatches(rel, kind) {
  if (kind === 'js') return JS_FILE_RE.test(rel);
  if (kind === 'test') return TEST_FILE_RE.test(rel);
  return false;
}

function validateFileSelector(root, rootReal, selector, kind) {
  const value = String(selector ?? '').trim();
  if (!value) throw new UsageError('empty file selector');
  if (value.includes('\0')) throw new UsageError('file selector contains a NUL byte');
  const absolute = path.isAbsolute(value) ? path.resolve(value) : path.resolve(rootReal, value);
  if (!existsSync(absolute)) throw new UsageError(`${kind === 'test' ? 'test' : 'JS'} file not found: ${value}`);
  let real;
  try {
    real = realpathSync(absolute);
  } catch {
    throw new UsageError(`file cannot be resolved: ${value}`);
  }
  if (!statSync(real).isFile()) throw new UsageError(`not a regular file: ${value}`);
  if (!(real === rootReal || real.startsWith(rootReal + path.sep))) throw new UsageError(`file is outside the repository/worktree: ${value}`);
  const rel = toPosix(path.relative(rootReal, real));
  if (!fileKindMatches(rel, kind)) {
    throw new UsageError(kind === 'test'
      ? `not a JS test file (expected *.test.js|*.test.mjs|*.test.cjs): ${value}`
      : `not a JavaScript file (expected .js/.mjs/.cjs): ${value}`);
  }
  if (rel.startsWith('node_modules/') || rel.startsWith('.git/') || rel.startsWith('.worktrees/')) {
    throw new UsageError(`refusing a file outside the source scope: ${rel}`);
  }
  return rel;
}

export function validateSelection(root, rawList, { kind, allowGlob = false } = {}) {
  const rootReal = realpathSync(root);
  const results = [];
  for (const raw of rawList ?? []) {
    const value = String(raw ?? '').trim();
    if (!value) continue;
    if (isGlobSelector(value)) {
      if (!allowGlob) {
        throw new UsageError(`glob/full-suite selector refused: ${value}. Pass explicit test files, or --allow-glob to opt in explicitly.`);
      }
      let matches = [];
      try {
        matches = globSync(value, {
          cwd: rootReal,
          exclude: (candidate) => {
            const normalized = toPosix(candidate);
            return normalized === 'node_modules' || normalized.startsWith('node_modules/')
              || normalized === '.git' || normalized.startsWith('.git/')
              || normalized === '.worktrees' || normalized.startsWith('.worktrees/');
          },
        });
      } catch (error) {
        throw new UsageError(`invalid glob selector ${value}: ${error.message}`);
      }
      const files = matches.filter((candidate) => {
        try {
          const abs = path.resolve(rootReal, candidate);
          return statSync(abs).isFile() && fileKindMatches(toPosix(candidate), kind);
        } catch {
          return false;
        }
      });
      if (files.length === 0) throw new UsageError(`glob selector matched no ${kind === 'test' ? 'JS test' : 'JavaScript'} files: ${value}`);
      for (const candidate of files) results.push(validateFileSelector(root, rootReal, candidate, kind));
    } else {
      results.push(validateFileSelector(root, rootReal, value, kind));
    }
  }
  return dedupeSorted(results);
}

export function resolveCommit(root, sha) {
  if (!/^[0-9a-fA-F]{4,40}$/.test(String(sha ?? ''))) {
    throw new UsageError(`--since expects a commit SHA (4-40 hex characters), got: ${sha}`);
  }
  const result = gitRun(root, ['rev-parse', '--verify', `${sha}^{commit}`]);
  if (result.exitCode !== 0) throw new UsageError(`--since is not a valid commit in this repository: ${sha}`);
  return result.stdout.trim();
}

export function changedFilesSince(root, since) {
  const base = resolveCommit(root, since);
  const paths = new Set();
  for (const args of [
    ['diff', '--name-only', '--diff-filter=ACMR', '-z', `${base}...HEAD`],
    ['diff', '--name-only', '--diff-filter=ACMR', '-z', base],
    ['ls-files', '--others', '--exclude-standard', '-z'],
  ]) {
    const result = gitRun(root, args);
    if (result.exitCode !== 0) throw new UsageError(`git ${args[0]} failed: ${result.stderr.trim()}`);
    for (const entry of result.stdout.split('\0')) if (entry) paths.add(entry);
  }
  return [...paths];
}

function changedMatching(root, since, kind) {
  const rootReal = realpathSync(root);
  const matches = changedFilesSince(root, since).filter((rel) => fileKindMatches(rel, kind));
  const validated = [];
  for (const rel of matches) {
    try {
      // Only existing tracked/untracked files are selectable; deletions are ignored.
      if (!statSync(path.join(rootReal, rel)).isFile()) continue;
      validated.push(validateFileSelector(root, rootReal, rel, kind));
    } catch {
      // A path filtered by git (e.g. a deleted test) is simply not selected.
    }
  }
  return dedupeSorted(validated);
}

function selectTestFiles(root, opts) {
  const explicit = validateSelection(root, opts.files, { kind: 'test', allowGlob: opts.allowGlob });
  const changed = opts.since ? changedMatching(root, opts.since, 'test') : [];
  return dedupeSorted([...explicit, ...changed]);
}

function defaultL0JsFiles(root) {
  const rootReal = realpathSync(root);
  const paths = new Set();
  for (const args of [
    ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', 'scripts'],
    ['diff', '--name-only', '--diff-filter=ACMR', '-z', 'HEAD'],
    ['ls-files', '--others', '--exclude-standard', '-z'],
  ]) {
    const result = gitRun(root, args);
    if (result.exitCode !== 0) continue;
    for (const rel of result.stdout.split('\0')) {
      if (!rel || !JS_FILE_RE.test(rel)) continue;
      if (rel.startsWith('node_modules/') || rel.startsWith('.git/') || rel.startsWith('.worktrees/')) continue;
      try {
        if (statSync(path.join(rootReal, rel)).isFile()) paths.add(rel);
      } catch { /* vanished or untracked path */ }
    }
  }
  return dedupeSorted([...paths]);
}

export function resolveConcurrency(opts, defaultConcurrency) {
  const value = opts.concurrency ?? defaultConcurrency;
  if (!Number.isInteger(value) || value < 1) throw new UsageError('--concurrency expects a positive integer');
  const cap = opts.allowHeavyConcurrency ? MAX_HEAVY_CONCURRENCY : MAX_CONSERVATIVE_CONCURRENCY;
  if (value > cap) {
    throw new UsageError(`test concurrency ${value} exceeds the cap of ${cap}; pass --allow-heavy-concurrency (max ${MAX_HEAVY_CONCURRENCY}) only when the host can afford it`);
  }
  return value;
}

function resolveTimeout(opts) {
  const value = opts.timeoutMs ?? DEFAULT_TEST_TIMEOUT_MS;
  if (!Number.isInteger(value) || value < 1) throw new UsageError('--timeout-ms expects a positive integer');
  return value;
}

function testArgv(files, concurrency, timeoutMs) {
  return [process.execPath, '--test', `--test-concurrency=${concurrency}`, `--test-timeout=${timeoutMs}`, ...files];
}

function createIsolation({ keepTemp = false } = {}) {
  const base = mkdtempSync(path.join(os.tmpdir(), 'shall-local-pipeline-'));
  const dirs = {
    home: path.join(base, 'home'),
    tmp: path.join(base, 'tmp'),
    config: path.join(base, 'home', '.config'),
    dataHome: path.join(base, 'home', '.local', 'share'),
    cache: path.join(base, 'home', '.cache'),
    data: path.join(base, 'data'),
    state: path.join(base, 'state'),
  };
  for (const dir of Object.values(dirs)) mkdirSync(dir, { recursive: true });
  const env = { ...process.env };
  for (const key of [
    'GH_TOKEN', 'GITHUB_TOKEN', 'NPM_TOKEN', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY',
    'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN',
    'SHALL_PROFILE_NAME', 'SHALL_CHANNEL', 'SHALL_KEYCHAIN_CHANNEL', 'SHALL_CHROME_PATH', 'CHROME_PATH',
    'NODE_TEST_CONTEXT',
  ]) {
    delete env[key];
  }
  Object.assign(env, {
    HOME: dirs.home,
    TMPDIR: dirs.tmp,
    TMP: dirs.tmp,
    TEMP: dirs.tmp,
    XDG_CONFIG_HOME: dirs.config,
    XDG_DATA_HOME: dirs.dataHome,
    XDG_CACHE_HOME: dirs.cache,
    SHALL_DATA_DIR: dirs.data,
    SHALL_STATE_DIR: dirs.state,
    SHALL_KEYCHAIN_VAULT_TEST: '0',
    SHALL_LOCAL_PIPELINE_ISOLATION: '1',
  });
  return {
    base,
    dirs,
    env,
    info: {
      root: base,
      home: dirs.home,
      tmp: dirs.tmp,
      data: dirs.data,
      state: dirs.state,
      keychainDisabled: true,
      retained: Boolean(keepTemp),
    },
    cleanup() {
      if (keepTemp) return;
      try { rmSync(base, { recursive: true, force: true }); } catch { /* best-effort cleanup */ }
    },
  };
}

function existsExecutable(file) {
  if (!file) return false;
  try {
    if (!statSync(file).isFile()) return false;
    accessSync(file, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function findOnPath(name, pathEnv = process.env.PATH || '') {
  for (const dir of pathEnv.split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, name);
    if (existsExecutable(candidate)) return candidate;
  }
  return null;
}

function findChromium(env, override = null) {
  if (override !== null && override !== undefined) return existsExecutable(override) ? override : null;
  const candidates = [
    env.SHALL_CHROME_PATH,
    env.CHROME_PATH,
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
  ];
  for (const candidate of candidates) if (existsExecutable(candidate)) return candidate;
  return null;
}

function findPlaywrightCore(root, env, override = null) {
  if (override !== null && override !== undefined) {
    const absolute = path.resolve(root, override);
    return existsSync(path.join(absolute, 'package.json')) ? absolute : null;
  }
  const candidates = [env.SHALL_PLAYWRIGHT_CORE_PATH, path.join(root, 'node_modules', 'playwright-core')].filter(Boolean);
  for (const candidate of candidates) {
    const absolute = path.resolve(root, candidate);
    if (existsSync(path.join(absolute, 'package.json'))) return absolute;
  }
  return null;
}

function readJson(file) {
  try {
    return { ok: true, value: JSON.parse(readFileSync(file, 'utf8')) };
  } catch (error) {
    return { ok: false, error: error && error.message ? error.message : String(error) };
  }
}

function rootPackageScripts(root) {
  const parsed = readJson(path.join(root, 'package.json'));
  if (!parsed.ok || !parsed.value || typeof parsed.value.scripts !== 'object' || parsed.value.scripts === null) return {};
  return parsed.value.scripts;
}

// ---------------------------------------------------------------------------
// L0 — fast skeleton checks
// ---------------------------------------------------------------------------

async function runL0(opts, started) {
  const { root, git } = bootRepo();
  const report = newReport('L0', root);
  applyGit(report, git);

  // 1. node --check on changed/new JS files or on repo scripts (plus working-tree changes).
  let jsFiles;
  if (opts.files.length > 0 || opts.since) {
    const explicit = validateSelection(root, opts.files, { kind: 'js', allowGlob: opts.allowGlob });
    const changed = opts.since ? changedMatching(root, opts.since, 'js') : [];
    jsFiles = dedupeSorted([...explicit, ...changed]);
  } else {
    jsFiles = defaultL0JsFiles(root);
  }
  if (jsFiles.length === 0) {
    addNotApplicable(report, 'syntax-js', opts.since ? `no changed/new JS files since ${opts.since}` : 'no JS files found to syntax-check');
  } else {
    for (const rel of jsFiles) {
      const argv = [process.execPath, '--check', rel];
      const result = await runChild(argv, { cwd: root, env: process.env, forward: false });
      recordStep(report, makeStep(`syntax:${rel}`, argv, result, { group: 'syntax-js', file: rel }));
    }
  }
  report.syntaxFiles = jsFiles;

  // 2. package manifest JSON syntax (root, lockfile, CI budget, workspace manifests).
  const manifests = [];
  for (const rel of ['package.json', 'package-lock.json', '.github/ci-budget.json']) {
    if (existsSync(path.join(root, rel))) manifests.push(rel);
  }
  for (const dir of ['apps', 'packages']) {
    let entries = [];
    try { entries = readdirSync(path.join(root, dir), { withFileTypes: true }); } catch { entries = []; }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const rel = `${dir}/${entry.name}/package.json`;
      if (existsSync(path.join(root, rel))) manifests.push(rel);
    }
  }
  const manifestErrors = [];
  const manifestStarted = Date.now();
  for (const rel of manifests) {
    const parsed = readJson(path.join(root, rel));
    if (!parsed.ok) manifestErrors.push({ file: rel, message: parsed.error });
  }
  const manifestStep = {
    id: 'manifests',
    kind: 'internal',
    status: manifestErrors.length ? 'failed' : 'passed',
    exitCode: manifestErrors.length ? 1 : 0,
    durationMs: Date.now() - manifestStarted,
    details: { files: manifests, errors: manifestErrors },
  };
  if (manifestErrors.length) manifestStep.message = `invalid JSON in ${manifestErrors.map((item) => item.file).join(', ')}`;
  recordStep(report, manifestStep);

  // 3. Workflow trigger validator: additive detection of the workflow worker's script.
  const validator = 'scripts/ci/verify-workflow-triggers.mjs';
  if (existsSync(path.join(root, validator))) {
    const argv = [process.execPath, validator];
    const result = await runChild(argv, { cwd: root, env: process.env, forward: !opts.json });
    recordStep(report, makeStep('workflow-triggers', argv, result, { group: 'workflow-triggers' }));
  } else {
    addMissing(
      report,
      'workflow-trigger-validator',
      `${validator} not present; YAML parse/workflow trigger validation not performed (additive detection; never counted as verified)`,
      true,
    );
    addSkip(report, 'workflow-triggers', 'validator not present — YAML/trigger syntax is not verified', true);
  }

  // 4. Secret scan (shared blocking gate from CI).
  const secretScript = 'scripts/secret-scan.mjs';
  if (existsSync(path.join(root, secretScript))) {
    const argv = [process.execPath, secretScript];
    const result = await runChild(argv, { cwd: root, env: process.env, forward: !opts.json });
    recordStep(report, makeStep('secret-scan', argv, result, { group: 'secret-scan' }));
  } else {
    addMissing(report, 'secret-scan-script', `${secretScript} not present; secret gate cannot run`, true);
    addSkip(report, 'secret-scan', 'scripts/secret-scan.mjs not present', true);
  }

  // 5. Optional advisory privacy scan (current tree only; --no-gh = no network).
  if (opts.noPrivacy) {
    addSkip(report, 'privacy-scan', 'disabled by --no-privacy (optional, advisory)', false);
  } else if (existsSync(path.join(root, 'scripts/privacy-scan.mjs'))) {
    const argv = [process.execPath, 'scripts/privacy-scan.mjs', '--json', '--no-gh'];
    const result = await runChild(argv, { cwd: root, env: process.env, forward: !opts.json });
    let data = null;
    try { data = JSON.parse(result.stdout); } catch { data = null; }
    const tree = data?.summary?.tree ?? null;
    const findings = tree?.findings ?? null;
    if (result.exitCode === 0 || result.exitCode === 1) {
      if (!data) {
        const step = makeStep('privacy-scan', argv, { ...result, exitCode: 2 }, { group: 'privacy-scan', advisory: true });
        step.message = 'privacy scan did not return JSON; advisory result unavailable';
        recordStep(report, step);
      } else {
        const clean = result.exitCode === 0 && (findings ?? 0) === 0;
        const step = makeStep('privacy-scan', argv, result, {
          group: 'privacy-scan',
          advisory: true,
          status: clean ? 'passed' : 'reported',
          findings,
          byCategory: tree?.byCategory ?? null,
          byRule: tree?.byRule ?? null,
          filesScanned: tree?.filesScanned ?? null,
          filesWithFindings: tree?.filesWithFindings ?? null,
        });
        recordStep(report, step);
        report.privacyScan = {
          advisory: true,
          exitCode: result.exitCode,
          findings,
          credentialFindings: tree?.byCategory?.credential ?? 0,
          filesScanned: tree?.filesScanned ?? null,
          filesWithFindings: tree?.filesWithFindings ?? null,
        };
      }
    } else {
      const step = makeStep('privacy-scan', argv, result, { group: 'privacy-scan', advisory: true });
      step.message = `privacy scan exited ${result.exitCode}`;
      recordStep(report, step);
    }
  } else {
    addMissing(report, 'privacy-scan', 'scripts/privacy-scan.mjs not present; optional advisory scan skipped', false);
    addSkip(report, 'privacy-scan', 'optional scanner not present', false);
  }

  // 6. Blocking legacy-brand regression guard (VANTHOR-BRAND-GUARD /
  // VANTHOR-GUARD-BLOCKING). When the candidate checkout ships the guard it is
  // an enforced L0 gate: exit 0 passes (reviewed allowlisted findings may
  // remain), while exit 1 (unallowed findings) and exit 2 (invalid/expired
  // allowlist) fail L0 through the normal failures list. Minimal fixture
  // repositories without the guard keep the non-blocking, never-verified skip.
  const brandGuardScript = 'scripts/branding/check-legacy-branding.mjs';
  if (existsSync(path.join(root, brandGuardScript))) {
    const argv = [process.execPath, brandGuardScript, '--json'];
    const result = await runChild(argv, { cwd: root, env: process.env, forward: false });
    let data = null;
    try { data = JSON.parse(result.stdout); } catch { data = null; }
    const decision = data && typeof data.summary === 'object' && data.summary !== null ? data.summary : null;
    const configError = result.exitCode === 2 || Boolean(data && Array.isArray(data.errors) && data.errors.length > 0);
    const passed = result.exitCode === 0;
    const allowlistErrors = decision?.allowlistErrors ?? (data && Array.isArray(data.errors) ? data.errors.length : null);
    const step = makeStep('branding-guard', argv, result, {
      group: 'branding-guard',
      blocking: true,
      schema: data?.schema ?? null,
      findings: decision?.findings ?? null,
      allowlisted: decision?.allowlisted ?? null,
      unallowed: decision?.unallowed ?? null,
      filesScanned: decision?.filesScanned ?? null,
      allowlistEntries: decision?.allowlistEntries ?? null,
      allowlistUnusedEntries: decision?.allowlistUnusedEntries ?? null,
      allowlistErrors,
      expiredEntries: decision?.expiredEntries ?? null,
    });
    if (passed) {
      step.message = decision
        ? `legacy-brand guard passed: ${decision.findings} finding(s), ${decision.allowlisted} allowlisted, ${decision.unallowed} unallowed`
        : 'legacy-brand guard exited 0 (JSON report unavailable)';
    } else if (configError) {
      step.message = `legacy-brand guard allowlist invalid or expired (${allowlistErrors ?? 'unknown'} error(s)); blocking`;
    } else if (decision && Number(decision.unallowed) > 0) {
      step.message = `${decision.unallowed} unallowed legacy-brand finding(s) remain; blocking`;
    } else if (!data) {
      step.message = `legacy-brand guard did not return JSON (exit ${result.exitCode}); blocking`;
    } else if (result.spawnFailed) {
      step.message = `legacy-brand guard could not start: ${result.error ?? 'spawn failed'}; blocking`;
    } else {
      step.message = `legacy-brand guard exited ${result.exitCode}; blocking`;
    }
    recordStep(report, step);
    report.brandGuard = {
      blocking: true,
      status: passed ? 'clean' : (configError ? 'error' : (decision && Number(decision.unallowed) > 0 ? 'findings' : 'unavailable')),
      exitCode: result.exitCode,
      schema: data?.schema ?? null,
      findings: decision?.findings ?? null,
      allowlisted: decision?.allowlisted ?? null,
      unallowed: decision?.unallowed ?? null,
      filesScanned: decision?.filesScanned ?? null,
      allowlistEntries: decision?.allowlistEntries ?? null,
      allowlistUnusedEntries: decision?.allowlistUnusedEntries ?? null,
      allowlistErrors,
      expiredEntries: decision?.expiredEntries ?? null,
    };
  } else {
    report.brandGuard = {
      blocking: false,
      status: 'skipped',
      exitCode: null,
      schema: null,
      findings: null,
      allowlisted: null,
      unallowed: null,
      filesScanned: null,
      allowlistEntries: null,
      allowlistUnusedEntries: null,
      allowlistErrors: null,
      expiredEntries: null,
    };
    addSkip(report, 'branding-guard', 'scripts/branding/check-legacy-branding.mjs not present; optional legacy-brand guard skipped (non-blocking; never counted as verified)', false);
  }

  // 7. Lint/format/type scripts: only when the repository actually defines them.
  const scripts = rootPackageScripts(root);
  const categories = [
    ['lint', ['lint', 'lint:local', 'format:check', 'format']],
    ['types', ['typecheck', 'typecheck:local', 'types', 'check:types']],
  ];
  for (const [category, candidates] of categories) {
    const present = candidates.filter((name) => typeof scripts[name] === 'string');
    if (present.length === 0) {
      addNotApplicable(report, category, `no ${category === 'types' ? 'typecheck/types' : 'lint/format'} script in root package.json (nothing to run; no external deps required)`);
      continue;
    }
    for (const name of present) {
      const argv = [NPM, 'run', name];
      const result = await runChild(argv, { cwd: root, env: process.env, forward: !opts.json });
      if (result.spawnFailed && /ENOENT/i.test(result.error ?? '')) {
        addMissing(report, 'npm', 'npm executable not found; lint/type script not run', true);
        addSkip(report, `${category}:${name}`, 'npm not available', true);
        continue;
      }
      recordStep(report, makeStep(`${category}:${name}`, argv, result, { group: category, script: name }));
    }
  }

  return finish(report, started);
}

// ---------------------------------------------------------------------------
// L1 — targeted unit tests
// ---------------------------------------------------------------------------

async function runL1(opts, started) {
  const { root, git } = bootRepo();
  const report = newReport('L1', root);
  applyGit(report, git);
  const files = selectTestFiles(root, opts);
  if (files.length === 0) {
    throw new UsageError('no test files selected: pass --test-files/--files (or positional test files), or --since <sha>; full suites and globs are never run by default');
  }
  const concurrency = resolveConcurrency(opts, 1);
  const timeoutMs = resolveTimeout(opts);
  report.selectedTestFiles = files;
  report.concurrency = concurrency;
  report.timeoutMs = timeoutMs;
  const isolation = createIsolation({ keepTemp: opts.keepTemp });
  report.isolation = isolation.info;
  try {
    const argv = testArgv(files, concurrency, timeoutMs);
    const result = await runChild(argv, { cwd: root, env: isolation.env, forward: !opts.json });
    recordStep(report, makeStep('tests', argv, result, { group: 'tests', files, concurrency, timeoutMs }));
  } finally {
    isolation.cleanup();
  }
  return finish(report, started);
}

// ---------------------------------------------------------------------------
// L2 — per-worker module/contract integration in a linked worktree
// ---------------------------------------------------------------------------

async function runL2(opts, started) {
  let cwd = process.cwd();
  if (opts.worktree) {
    cwd = path.resolve(process.cwd(), opts.worktree);
    if (!existsSync(cwd) || !statSync(cwd).isDirectory()) throw new UsageError(`--worktree is not a directory: ${opts.worktree}`);
  }
  const top = gitRun(cwd, ['rev-parse', '--show-toplevel']);
  if (top.exitCode !== 0) throw new UsageError('not a git repository (or git is unavailable)');
  const root = realpathSync(top.stdout.trim());
  const git = gitInfo(root);
  if (!git.isLinkedWorktree || git.isMainCheckout) {
    throw new UsageError('L2 refuses the main checkout: run it from your dedicated linked worktree (git worktree add …) or pass --worktree <linked-worktree>');
  }
  if (!git.branch || git.branch === 'main' || git.branch === 'master') {
    throw new UsageError(`L2 refuses branch ${git.branch ?? '(detached)'}: main/master worktrees are not worker isolation`);
  }
  const report = newReport('L2', root);
  applyGit(report, git);
  report.worktree = root;
  const files = selectTestFiles(root, opts);
  if (files.length === 0) {
    throw new UsageError('no test files selected: pass --test-files/--files (or positional test files), or --since <sha>; full suites and globs are never run by default');
  }
  const concurrency = resolveConcurrency(opts, 1);
  const timeoutMs = resolveTimeout(opts);
  report.selectedTestFiles = files;
  report.concurrency = concurrency;
  report.timeoutMs = timeoutMs;
  const isolation = createIsolation({ keepTemp: opts.keepTemp });
  report.isolation = isolation.info;
  try {
    const argv = testArgv(files, concurrency, timeoutMs);
    const result = await runChild(argv, { cwd: root, env: isolation.env, forward: !opts.json });
    recordStep(report, makeStep('tests', argv, result, { group: 'tests', files, concurrency, timeoutMs }));
  } finally {
    isolation.cleanup();
  }
  return finish(report, started);
}

// ---------------------------------------------------------------------------
// L3 — combined local batch
// ---------------------------------------------------------------------------

const MIGRATION_RUNNER = [
  "import { pathToFileURL } from 'node:url';",
  'const modulePath = process.argv[2];',
  'const dbPath = process.argv[3];',
  'const mod = await import(pathToFileURL(modulePath).href);',
  "if (typeof mod.openStore !== 'function' || typeof mod.migrate !== 'function') {",
  "  console.error('migrate module must export openStore(dbPath) and migrate(db)');",
  '  process.exit(2);',
  '}',
  'const db = mod.openStore(dbPath);',
  'let ran;',
  'try {',
  '  ran = await mod.migrate(db);',
  '} finally {',
  '  try { if (db && typeof db.close === "function") db.close(); } catch {}',
  '}',
  "console.log(JSON.stringify({ applied: Array.isArray(ran) ? ran.length : null, dbPath }));",
  '',
].join('\n');

function summarizeSecurity(data) {
  return {
    schema: data.schema ?? null,
    status: data.status ?? null,
    exitCode: data.exitCode ?? null,
    verified: data.verified === true,
    verifiedChecks: data.verifiedChecks ?? [],
    advisoryChecks: data.advisoryChecks ?? [],
    networkUsed: data.networkUsed === true,
    counts: data.counts ?? {},
    secretScan: data.secretScan ?? null,
    privacy: data.privacy
      ? {
          exitCode: data.privacy.exitCode ?? null,
          tree: data.privacy.tree ? { findings: data.privacy.tree.findings, credentialFindings: data.privacy.tree.credentialFindings, filesScanned: data.privacy.tree.filesScanned } : null,
          history: data.privacy.history ? { mode: data.privacy.history.mode, limit: data.privacy.history.limit, commitsScanned: data.privacy.history.commitsScanned, findings: data.privacy.history.findings, credentialFindings: data.privacy.history.credentialFindings } : null,
        }
      : null,
    dependencies: data.dependencies ?? null,
    missingPrerequisites: data.missingPrerequisites ?? [],
    skips: data.skips ?? [],
  };
}

async function runL3(opts, started) {
  const { root, git } = bootRepo();
  const report = newReport('L3', root);
  applyGit(report, git);

  if (opts.sha) {
    const requested = String(opts.sha).trim().toLowerCase();
    if (!/^[0-9a-f]{4,40}$/.test(requested)) throw new UsageError('--sha expects a commit SHA (4-40 hex characters)');
    if (!git.head.toLowerCase().startsWith(requested)) {
      throw new UsageError(`--sha ${opts.sha} does not match current HEAD ${git.head}; check out the integrated commit first`);
    }
    if (git.dirty && !opts.allowDirty) {
      throw new UsageError('--sha requires a clean working tree (integrated SHA verification): commit/stash changes or pass --allow-dirty to record a dirty verification');
    }
    report.requestedSha = opts.sha;
  }

  let steps = [...L3_DEFAULT_STEPS];
  if (opts.steps !== null) {
    const requested = String(opts.steps).split(',').map((item) => item.trim().toLowerCase()).filter(Boolean);
    if (requested.length === 0) throw new UsageError('--steps needs at least one of security,tests,migrations,build,browser');
    for (const step of requested) if (!L3_STEP_NAMES.has(step)) throw new UsageError(`unknown L3 step: ${step}`);
    steps = L3_DEFAULT_STEPS.filter((step) => requested.includes(step));
  }
  report.requestedSteps = steps;
  report.notRequestedSteps = L3_DEFAULT_STEPS.filter((step) => !steps.includes(step));

  const selected = selectTestFiles(root, opts);
  const explicitBrowser = validateSelection(root, opts.browserFiles, { kind: 'test', allowGlob: opts.allowGlob });
  const browserCandidates = dedupeSorted([
    ...explicitBrowser,
    ...selected.filter((rel) => BROWSER_TEST_RE.test(path.basename(rel))),
  ]);
  const genericSelected = selected.filter((rel) => !browserCandidates.includes(rel));
  report.selectedTestFiles = selected;
  report.browserTestFiles = browserCandidates;
  report.genericTestFiles = genericSelected;

  const isolation = createIsolation({ keepTemp: opts.keepTemp });
  report.isolation = isolation.info;
  try {
    // 1. Security: shared local wrapper around secret-scan/privacy-scan/dependency checks.
    if (steps.includes('security')) {
      const wrapper = 'scripts/local/security-scan.mjs';
      if (!existsSync(path.join(root, wrapper))) {
        addMissing(report, 'security-scan-wrapper', `${wrapper} not present; security stage not verified`, true);
        addSkip(report, 'security', 'local security wrapper not present', true);
      } else {
        const argv = [process.execPath, wrapper, '--json'];
        if (opts.noHistory) argv.push('--no-history');
        else if (opts.history) argv.push(`--history=${opts.history}`);
        if (opts.audit) argv.push('--audit');
        const result = await runChild(argv, { cwd: root, env: isolation.env, forward: false });
        let data = null;
        try { data = JSON.parse(result.stdout); } catch { data = null; }
        if (data) report.security = summarizeSecurity(data);
        if (result.exitCode === 0 && data) {
          recordStep(report, makeStep('security', argv, result, { group: 'security', security: report.security }));
        } else if (result.exitCode === EXIT.NOT_VERIFIED && data) {
          addSkip(report, 'security', 'security scan not verified: required gate could not run', true);
          for (const item of data.missingPrerequisites ?? []) {
            if (item.blocking) addMissing(report, `security:${item.id}`, item.reason, true);
          }
          recordStep(report, makeStep('security', argv, result, { group: 'security', status: 'skipped', security: report.security }));
        } else {
          const step = makeStep('security', argv, result, { group: 'security', security: report.security });
          step.message = data ? `security scan ${data.status} (exit ${result.exitCode})` : 'security scan did not return JSON';
          recordStep(report, step);
        }
      }
    }

    // 2. Targeted tests (excluding browser/E2E candidates, which need prereq checks).
    if (steps.includes('tests')) {
      if (genericSelected.length === 0) {
        if (selected.length === 0) {
          addMissing(report, 'test-selection', 'no test files selected: pass --test-files/--files, or --since <sha>', true);
          addSkip(report, 'tests', 'no test files selected', true);
        } else {
          addNotApplicable(report, 'tests', 'all selected tests are browser/E2E candidates handled by the browser step');
        }
      } else {
        const concurrency = resolveConcurrency(opts, 2);
        const timeoutMs = resolveTimeout(opts);
        const budget = 'scripts/ci/run-budgeted-tests.mjs';
        const baseTests = ['--test', `--test-concurrency=${concurrency}`, `--test-timeout=${timeoutMs}`, ...genericSelected];
        const argv = existsSync(path.join(root, budget))
          ? [process.execPath, budget, '--', process.execPath, ...baseTests]
          : [process.execPath, ...baseTests];
        const result = await runChild(argv, { cwd: root, env: isolation.env, forward: !opts.json });
        recordStep(report, makeStep('tests', argv, result, { group: 'tests', files: genericSelected, concurrency, timeoutMs }));
      }
    }

    // Browser/E2E candidates are only executed by the browser step, after prerequisites pass.
    if (!steps.includes('browser') && browserCandidates.length > 0) {
      addSkip(
        report,
        'browser-e2e',
        `${browserCandidates.length} browser/E2E test(s) were selected but the browser step was not requested; refusing to run them without prerequisite checks`,
        true,
      );
    }

    // 3. Migrations in an isolated temp DB (never the default data DB, never `npm run migrate`).
    if (steps.includes('migrations')) {
      const migrateModule = 'packages/shall-store/src/migrate.js';
      if (!existsSync(path.join(root, migrateModule))) {
        addMissing(report, 'migrate-module', `${migrateModule} not present; migrations not verified`, true);
        addSkip(report, 'migrations', 'migrate module not present', true);
      } else {
        const dbDir = path.join(isolation.base, 'migrations');
        mkdirSync(dbDir, { recursive: true });
        const dbPath = path.join(dbDir, 'l3-migration-check.sqlite');
        const runnerPath = path.join(isolation.base, 'l3-migrate-runner.mjs');
        writeFileSync(runnerPath, MIGRATION_RUNNER, 'utf8');
        const argv = [process.execPath, runnerPath, path.join(root, migrateModule), dbPath];
        const result = await runChild(argv, { cwd: root, env: isolation.env, forward: !opts.json });
        let parsed = null;
        for (const line of result.stdout.trim().split('\n').reverse()) {
          try { parsed = JSON.parse(line); break; } catch { /* not the summary line */ }
        }
        const step = makeStep('migrations', argv, result, {
          group: 'migrations',
          isolatedTempDb: true,
          dbPath,
          insideRepo: dbPath === root || dbPath.startsWith(root + path.sep),
        });
        if (result.exitCode === 0 && !existsSync(dbPath)) {
          step.status = 'failed';
          step.message = 'migration check did not create the isolated temp database';
          step.exitCode = 1;
        } else if (result.exitCode === 0) {
          step.applied = parsed?.applied ?? null;
        }
        recordStep(report, step);
        report.isolation.tempDb = dbPath;
      }
    }

    // 4. Build/package only when the root package actually defines a safe script.
    if (steps.includes('build')) {
      const scripts = rootPackageScripts(root);
      const scriptName = ['build', 'build:local', 'package', 'package:local'].find((name) => typeof scripts[name] === 'string');
      if (!scriptName) {
        addNotApplicable(report, 'build', 'no root build/package script in package.json (nothing available to run)');
      } else {
        const argv = [NPM, 'run', scriptName];
        const result = await runChild(argv, { cwd: root, env: isolation.env, forward: !opts.json });
        if (result.spawnFailed && /ENOENT/i.test(result.error ?? '')) {
          addMissing(report, 'npm', 'npm executable not found for the build/package step', true);
          addSkip(report, 'build', 'npm not available', true);
        } else {
          recordStep(report, makeStep('build', argv, result, { group: 'build', script: scriptName }));
        }
      }
    }

    // 5. Browser E2E only when the selected browser/E2E tests AND real prerequisites exist.
    if (steps.includes('browser')) {
      if (browserCandidates.length === 0) {
        addNotApplicable(report, 'browser-e2e', 'no browser/E2E test files selected (pass --browser-test-files, or include browser/e2e-named tests via --test-files/--since)');
      } else {
        const chromium = findChromium(process.env, opts.chromium);
        const playwrightCore = findPlaywrightCore(root, process.env, opts.playwrightCore);
        if (!chromium) addMissing(report, 'chromium', 'Chromium executable not found (set SHALL_CHROME_PATH or CHROME_PATH; standard Linux and macOS paths were checked)', true);
        if (!playwrightCore) addMissing(report, 'playwright-core', 'playwright-core module not installed (run npm ci or set SHALL_PLAYWRIGHT_CORE_PATH)', true);
        if (!chromium || !playwrightCore) {
          addSkip(
            report,
            'browser-e2e',
            `browser E2E not run: missing ${[!chromium ? 'Chromium' : null, !playwrightCore ? 'playwright-core' : null].filter(Boolean).join(' and ')}`,
            true,
          );
        } else {
          const timeoutMs = resolveTimeout(opts);
          const argv = testArgv(browserCandidates, 1, timeoutMs);
          const env = {
            ...isolation.env,
            SHALL_CHROME_PATH: chromium,
            CHROME_PATH: chromium,
            SHALL_PLAYWRIGHT_CORE_PATH: playwrightCore,
          };
          const result = await runChild(argv, { cwd: root, env, forward: !opts.json });
          recordStep(report, makeStep('browser-e2e', argv, result, {
            group: 'browser',
            files: browserCandidates,
            chromium,
            playwrightCore,
            concurrency: 1,
            timeoutMs,
          }));
        }
      }
    }
  } finally {
    isolation.cleanup();
  }

  return finish(report, started);
}

// ---------------------------------------------------------------------------
// L4 — clean disposable Linux container plan (plan-only by default)
// ---------------------------------------------------------------------------

function shellQuote(value) {
  return `'${String(value).replace(/'/g, "'\\''")}'`;
}

export const L4_CHECKOUT_BRANCH = 'l4-candidate';

/**
 * Empty-shell-safe commands that create a clean disposable checkout at the
 * exact SHA on a local non-detached branch. build-source-manifest/R01 needs a
 * current branch name; a detached HEAD makes it fail with detached-head. The
 * branch exists only inside the caller-provided $L4_WORK/src directory.
 * Submodules are intentionally NOT initialized: the vendor/cezar gitlink is
 * excluded by R01 and tests that need it skip when it is uninitialized.
 */
export function l4CleanCheckoutLines(root, sha, sourceDir = '"$L4_WORK/src"') {
  const source = String(sourceDir);
  return [
    `git clone --no-hardlinks --no-checkout ${shellQuote(root)} ${source}`,
    `git -C ${source} checkout -B ${L4_CHECKOUT_BRANCH} ${shellQuote(sha)}`,
    `test "$(git -C ${source} rev-parse HEAD)" = ${shellQuote(sha)}`,
    `test "$(git -C ${source} symbolic-ref --quiet --short HEAD)" = ${shellQuote(L4_CHECKOUT_BRANCH)}`,
    `test -z "$(git -C ${source} status --porcelain)"`,
  ];
}

function detectContainerEngine(env) {
  const attempts = [];
  for (const name of ['docker', 'podman']) {
    const found = findOnPath(name, env.PATH || '');
    if (!found) continue;
    const args = name === 'docker' ? ['info', '--format', '{{.ServerVersion}}'] : ['info', '--format', '{{.Version.Version}}'];
    const probe = spawnSync(found, args, { encoding: 'utf8', timeout: 5000, env, maxBuffer: 1024 * 1024 });
    if (probe.status === 0) {
      return { name, path: found, available: true, version: (probe.stdout || '').trim().split('\n')[0].slice(0, 120), probe: `${name} ${args.join(' ')}` };
    }
    attempts.push({
      name,
      path: found,
      available: false,
      reason: probe.error ? probe.error.message : ((probe.stderr || '').trim().split('\n')[0] || `exit ${probe.status}`).slice(0, 200),
      probe: `${name} ${args.join(' ')}`,
    });
  }
  if (attempts.length === 0) {
    return { name: null, path: null, available: false, version: null, attempts: [], reason: 'docker/podman not found on PATH' };
  }
  const first = attempts[0];
  return { ...first, attempts };
}

/**
 * Local-only L4 wall-clock budget. The official CI budget
 * (.github/ci-budget.json and .github/workflows/ci.yml) stays at 900s; this
 * value only becomes CI_TEST_BUDGET_SECONDS inside the disposable L4 container.
 */
export function parseL4BudgetSeconds(raw, source = 'L4 budget') {
  const text = String(raw ?? '').trim();
  if (!/^\d+$/.test(text)) {
    throw new UsageError(`${source} expects an integer number of seconds between ${L4_MIN_BUDGET_SECONDS} and ${L4_MAX_BUDGET_SECONDS}`);
  }
  const seconds = Number(text);
  if (!Number.isInteger(seconds) || seconds < L4_MIN_BUDGET_SECONDS || seconds > L4_MAX_BUDGET_SECONDS) {
    throw new UsageError(`${source} expects an integer number of seconds between ${L4_MIN_BUDGET_SECONDS} and ${L4_MAX_BUDGET_SECONDS}`);
  }
  return seconds;
}

/** Flag wins over environment; an unset/empty environment falls back to 900. */
export function resolveL4BudgetSeconds(flagValue = null, env = process.env) {
  if (flagValue !== null && flagValue !== undefined) {
    return { budgetSeconds: parseL4BudgetSeconds(flagValue, '--budget-seconds'), source: 'flag' };
  }
  const envValue = env[L4_BUDGET_HOST_ENV];
  if (envValue !== undefined && String(envValue).trim() !== '') {
    return { budgetSeconds: parseL4BudgetSeconds(envValue, L4_BUDGET_HOST_ENV), source: 'env' };
  }
  return { budgetSeconds: L4_DEFAULT_BUDGET_SECONDS, source: 'default' };
}

function validatePlan(planText, dockerfileText, containerScriptText, { sha = null, budgetSeconds = L4_DEFAULT_BUDGET_SECONDS } = {}) {
  const checks = [];
  const addCheck = (id, ok, detail = null) => checks.push({ id, ok, ...(detail ? { detail } : {}) });
  const allText = `${planText}\n${dockerfileText}\n${containerScriptText}`;
  addCheck('pinned-node-24', /node:24-bookworm/.test(dockerfileText), 'Dockerfile FROM node:24-bookworm');
  addCheck('npm-ci-ignore-scripts', /npm ci --ignore-scripts --no-audit --no-fund/.test(dockerfileText));
  addCheck('playwright-chromium-in-image', /node_modules\/playwright-core\/cli\.js install --with-deps chromium/.test(dockerfileText));
  addCheck('full-regression-ci-command', /run-budgeted-tests\.mjs -- node --test --test-concurrency=2 --test-timeout=120000 apps\/local-runtime\/test\/\*\.test\.js packages\/\*\/test\/\*\.test\.js/.test(allText));
  addCheck('network-none-at-run', /--network none/.test(planText));
  addCheck('cpu-budget', /--cpus 2\b/.test(planText));
  addCheck('memory-budget', /--memory 10g\b/.test(planText));
  addCheck('pids-budget', /--pids-limit 512\b/.test(planText));
  const budgetMatch = planText.match(new RegExp(`(?:^|\\s)-e ${L4_BUDGET_ENV_VAR}=(\\d+)(?=\\s|$)`));
  const planBudgetSeconds = budgetMatch ? Number(budgetMatch[1]) : null;
  addCheck(
    'l4-wall-budget-env',
    planBudgetSeconds !== null
      && Number.isInteger(budgetSeconds)
      && budgetSeconds >= L4_MIN_BUDGET_SECONDS
      && budgetSeconds <= L4_MAX_BUDGET_SECONDS
      && planBudgetSeconds === budgetSeconds,
    planBudgetSeconds === null
      ? `docker run must pass -e ${L4_BUDGET_ENV_VAR}=${budgetSeconds}`
      : `docker run passes -e ${L4_BUDGET_ENV_VAR}=${planBudgetSeconds} (matches plan budget ${budgetSeconds}s)`,
  );
  addCheck(
    'container-honours-test-budget',
    /CI_TEST_BUDGET_SECONDS/.test(containerScriptText) && /run-budgeted-tests\.mjs/.test(containerScriptText),
    'container forwards CI_TEST_BUDGET_SECONDS to scripts/ci/run-budgeted-tests.mjs',
  );
  addCheck('single-container-run', ((planText.match(/ (?:run) /g) || []).length === 1), 'exactly one container run command');
  addCheck('packaging-smoke', /git archive --format=tar\.gz --prefix=shall-control-center\//.test(containerScriptText) && /scripts\/shall\.mjs --version/.test(containerScriptText));
  const shaText = typeof sha === 'string' && /^[0-9a-f]{40}$/i.test(sha) ? sha : null;
  addCheck(
    'clean-clone-at-exact-sha',
    /git clone --no-hardlinks --no-checkout/.test(planText)
      && /rev-parse HEAD\)" = '/.test(planText)
      && Boolean(shaText)
      && planText.includes(`rev-parse HEAD)" = '${shaText}'`),
    shaText ? `clone at exact SHA ${shaText}` : 'missing expected SHA for verification',
  );
  addCheck(
    'non-detached-local-branch',
    planText.includes(`checkout -B ${L4_CHECKOUT_BRANCH} `)
      && !/checkout --detach\b/.test(planText)
      && planText.includes('symbolic-ref --quiet --short HEAD')
      && (!shaText || planText.includes(`checkout -B ${L4_CHECKOUT_BRANCH} '${shaText}'`))
      && planText.includes(`symbolic-ref --quiet --short HEAD)" = '${L4_CHECKOUT_BRANCH}'`),
    `local branch ${L4_CHECKOUT_BRANCH} checked out at the exact SHA and verified by name (not detached)`,
  );
  addCheck(
    'clean-working-tree',
    planText.includes('test -z "$(git -C "$L4_WORK/src" status --porcelain)"'),
    'clean status asserted after checkout',
  );
  addCheck(
    'no-submodule-network-init',
    !/\bsubmodule\s+update\b|--recurse-submodules/.test(allText),
    'vendor/cezar gitlink intentionally left uninitialized (R01 excludes gitlinks; dependent tests skip)',
  );
  const dockerUsers = [...dockerfileText.matchAll(/^USER\s+(\S+)\s*$/gm)].map((match) => match[1]);
  const finalDockerUser = dockerUsers.length ? dockerUsers[dockerUsers.length - 1] : 'root';
  addCheck('nonroot-node-user', finalDockerUser === 'node', `final Dockerfile USER is ${finalDockerUser}`);
  addCheck('node-home-env', /^ENV HOME=\/home\/node\s*$/m.test(dockerfileText), 'HOME=/home/node for the unprivileged test user');
  addCheck(
    'playwright-cache-node-home',
    /^ENV PLAYWRIGHT_BROWSERS_PATH=\/home\/node\/\.cache\/ms-playwright\s*$/m.test(dockerfileText)
      && /ms-playwright/.test(containerScriptText)
      && /PLAYWRIGHT_BROWSERS_PATH|\$\{?HOME\}?/.test(containerScriptText),
    'browser cache installed/read under node HOME, never root cache',
  );
  addCheck(
    'workdir-not-work-substring',
    /^WORKDIR \/shall-control-center\s*$/m.test(dockerfileText) && !/^WORKDIR \/work\s*$/m.test(dockerfileText),
    'WORKDIR /shall-control-center avoids the /work substring in help-package metadata',
  );
  addCheck(
    'checkout-owned-by-node',
    /COPY --chown=node:node \. \./.test(dockerfileText) && /chown -R node:node \/shall-control-center/.test(dockerfileText),
    'checkout is writable by the non-root node user',
  );
  addCheck('lsof-installed', /apt-get install[^\n]*\blsof\b[^\n]*/.test(dockerfileText), 'lsof required for runtime-diagnostics port observation');
  addCheck(
    'container-refuses-root',
    /id -u/.test(containerScriptText) && /refus(?:e|ing)[^\n]*root/i.test(containerScriptText),
    'l4-container.sh refuses root so chmod-000 parity is enforced',
  );
  const forbidden = [
    ['gh-cli', /(^|[\s;&|])gh\s/],
    ['aws-cli', /(^|[\s;&|])aws\s/],
    ['kiorly', /kiorly/i],
    ['live-mode', /--live\b/],
    ['terraform', /\bterraform\b/],
    ['privileged', /--privileged/],
    ['host-network', /--network host\b/],
    ['host-volume-mount', /(^|\s)(?:-v|--volume)[\s=]/],
    ['ssh', /(^|[\s;&|])ssh\s/],
  ];
  const hits = [];
  for (const [id, regex] of forbidden) if (regex.test(allText)) hits.push(id);
  addCheck('no-live-or-external-operations', hits.length === 0, hits.length ? `forbidden patterns: ${hits.join(', ')}` : null);
  return { ok: checks.every((check) => check.ok), checks };
}

async function runL4(opts, started) {
  const { root, git } = bootRepo();
  const report = newReport('L4', root);
  applyGit(report, git);
  if (opts.sha) {
    const requested = String(opts.sha).trim().toLowerCase();
    if (!/^[0-9a-f]{4,40}$/.test(requested)) throw new UsageError('--sha expects a commit SHA (4-40 hex characters)');
    if (!git.head.toLowerCase().startsWith(requested)) throw new UsageError(`--sha ${opts.sha} does not match current HEAD ${git.head}`);
    report.requestedSha = opts.sha;
  }
  const cpus = opts.cpus ?? 2;
  if (!Number.isInteger(cpus) || cpus < 1 || cpus > 4) throw new UsageError('--cpus expects an integer between 1 and 4');
  const memory = opts.memory ?? '10g';
  if (!/^\d+[mg]$/.test(memory)) throw new UsageError('--memory expects a value like 10g or 8192m');
  const pidsLimit = opts.pidsLimit ?? 512;
  if (!Number.isInteger(pidsLimit) || pidsLimit < 64) throw new UsageError('--pids-limit expects an integer >= 64');
  const budget = resolveL4BudgetSeconds(opts.budgetSeconds, process.env);
  const budgetSeconds = budget.budgetSeconds;

  const dockerfilePath = path.join(root, 'scripts/local/l4.Dockerfile');
  const containerScriptPath = path.join(root, 'scripts/local/l4-container.sh');
  const dockerfileText = existsSync(dockerfilePath) ? readFileSync(dockerfilePath, 'utf8') : '';
  const containerScriptText = existsSync(containerScriptPath) ? readFileSync(containerScriptPath, 'utf8') : '';
  const engine = detectContainerEngine(process.env);
  const rootPkg = readJson(path.join(root, 'package.json'));
  const enginesNode = rootPkg.ok ? rootPkg.value?.engines?.node ?? null : null;

  const prerequisites = [
    { id: 'clean-checkout-source', satisfied: Boolean(git.head), required: true, detail: `HEAD ${git.head}` },
    { id: 'node-24-image', satisfied: true, required: true, detail: 'FROM node:24-bookworm (matches CI setup-node 24)' },
    { id: 'package-lock', satisfied: existsSync(path.join(root, 'package-lock.json')), required: true, detail: 'npm ci --ignore-scripts --no-audit --no-fund' },
    { id: 'dockerfile', satisfied: existsSync(dockerfilePath), required: true, detail: 'scripts/local/l4.Dockerfile' },
    { id: 'container-script', satisfied: existsSync(containerScriptPath), required: true, detail: 'scripts/local/l4-container.sh' },
    { id: 'container-engine', satisfied: engine.available, required: true, detail: engine.available ? `${engine.name} ${engine.version} at ${engine.path}` : `unavailable: ${engine.reason ?? 'engine probe failed'}` },
    { id: 'host-node', satisfied: Number(process.versions.node.split('.')[0]) >= 22, required: false, detail: `host node ${process.version}; package engines.node=${enginesNode ?? '(unset)'}` },
  ];
  report.prerequisites = prerequisites;
  for (const item of prerequisites) {
    if (!item.satisfied && item.required) addMissing(report, item.id, item.detail, true);
  }
  report.engine = engine;
  report.resources = {
    cpus,
    memory,
    pidsLimit,
    budgetSeconds,
    testConcurrency: 2,
    maxTestConcurrency: MAX_HEAVY_CONCURRENCY,
    testTimeoutMs: DEFAULT_TEST_TIMEOUT_MS,
    maxHeavySuites: 1,
    maxContainers: 1,
    networkAtRun: 'none',
  };
  report.node = { host: process.version, image: 'node:24-bookworm', enginesNode };
  report.budgetSeconds = budgetSeconds;
  report.budget = {
    budgetSeconds,
    source: budget.source,
    envVar: L4_BUDGET_ENV_VAR,
    hostEnvVar: L4_BUDGET_HOST_ENV,
    defaultSeconds: L4_DEFAULT_BUDGET_SECONDS,
    minSeconds: L4_MIN_BUDGET_SECONDS,
    maxSeconds: L4_MAX_BUDGET_SECONDS,
  };

  const engineName = engine.available ? engine.name : 'docker';
  const imageName = `shall-local-l4:${git.head.slice(0, 12)}`;
  const fullRegression = 'node scripts/ci/run-budgeted-tests.mjs -- node --test --test-concurrency=2 --test-timeout=120000 apps/local-runtime/test/*.test.js packages/*/test/*.test.js';
  const containerCommands = [
    { id: 'install-dependencies', command: 'npm ci --ignore-scripts --no-audit --no-fund' },
    { id: 'install-chromium', command: 'node node_modules/playwright-core/cli.js install --with-deps chromium' },
    { id: 'secret-scan', command: 'node scripts/secret-scan.mjs' },
    { id: 'full-regression', command: fullRegression },
    { id: 'packaging-smoke', command: 'git archive --format=tar.gz --prefix=shall-control-center/ -o "$L4_ARCHIVE" HEAD && tar -xzf "$L4_ARCHIVE" -C "$L4_UNPACK" && test -f "$L4_UNPACK/shall-control-center/package.json" && (cd "$L4_UNPACK/shall-control-center" && node scripts/shall.mjs --version)' },
  ];
  const checkoutLines = l4CleanCheckoutLines(root, git.head);
  const planSteps = [
    {
      id: 'clean-checkout',
      description: 'Create a clean disposable checkout of the integrated SHA in a temp directory on a local non-detached branch (l4-candidate); no worktree metadata in the caller repository',
      command: checkoutLines.join(' && '),
    },
    {
      id: 'build-image',
      description: 'Build the pinned Node 24 image (npm ci --ignore-scripts --no-audit --no-fund + Playwright Chromium install)',
      command: `cd "$L4_WORK/src" && ${engineName} build -t "$L4_IMAGE" -f scripts/local/l4.Dockerfile .`,
    },
    {
      id: 'run-full-regression',
      description: `One container only: no network at run time, capped CPUs/memory/pids, local L4 wall budget ${budgetSeconds}s via ${L4_BUDGET_ENV_VAR}; secret scan + full regression with the CI budget wrapper + packaging smoke`,
      command: `${engineName} run --rm --name "$L4_NAME" --network none --cpus ${cpus} --memory ${memory} --pids-limit ${pidsLimit} -e ${L4_BUDGET_ENV_VAR}=${budgetSeconds} "$L4_IMAGE" bash scripts/local/l4-container.sh`,
    },
    {
      id: 'cleanup',
      description: 'Remove the disposable image and checkout',
      command: `${engineName} image rm -f "$L4_IMAGE" >/dev/null 2>&1 || true; rm -rf "$L4_WORK"`,
    },
  ];
  const planShell = [
    'set -euo pipefail',
    'L4_WORK="$(mktemp -d "${TMPDIR:-/tmp}/shall-local-l4-XXXXXX")"',
    `L4_IMAGE=${shellQuote(imageName)}`,
    'L4_NAME="shall-local-l4-$$"',
    `trap '${engineName} image rm -f "$L4_IMAGE" >/dev/null 2>&1 || true; rm -rf "$L4_WORK"' EXIT`,
    ...checkoutLines,
    'cd "$L4_WORK/src"',
    `${engineName} build -t "$L4_IMAGE" -f scripts/local/l4.Dockerfile .`,
    `${engineName} run --rm --name "$L4_NAME" --network none --cpus ${cpus} --memory ${memory} --pids-limit ${pidsLimit} -e ${L4_BUDGET_ENV_VAR}=${budgetSeconds} "$L4_IMAGE" bash scripts/local/l4-container.sh`,
    '',
  ].join('\n');

  report.plan = {
    schema: 'shall.local-l4-plan.v1',
    sha: git.head,
    budgetSeconds,
    steps: planSteps,
    shell: planShell,
    containerCommands,
    dockerfile: { path: 'scripts/local/l4.Dockerfile', content: dockerfileText },
    containerScript: { path: 'scripts/local/l4-container.sh', content: containerScriptText },
    checkout: {
      branch: L4_CHECKOUT_BRANCH,
      localBranch: true,
      detached: false,
      exactSha: git.head,
      headVerified: true,
      cleanStatusVerified: true,
      disposable: true,
      submodulesInitialized: false,
    },
  };
  report.planValidation = validatePlan([planShell, ...containerCommands.map((item) => item.command)].join('\n'), dockerfileText, containerScriptText, { sha: git.head, budgetSeconds });
  report.executed = false;
  report.planOnly = true;
  report.verified = false;
  report.status = 'plan-only';
  report.exitCode = EXIT.OK;
  report.commands = [];
  report.durationMs = Date.now() - started;
  report.skips.push({
    id: 'heavy-execution',
    reason: 'L4 is plan-only by default; no container, image build or heavy suite was executed (pass --execute only when the engine is available and the owner permits it)',
    blocking: false,
  });
  report.verifiedChecks = [];

  if (opts.execute) {
    const blockingMissing = report.missingPrerequisites.some((item) => item.blocking);
    if (!engine.available || blockingMissing || !report.planValidation.ok) {
      report.executed = false;
      report.planOnly = false;
      report.status = 'not-verified';
      report.exitCode = EXIT.NOT_VERIFIED;
      report.verified = false;
      addSkip(report, 'execute-l4', 'L4 --execute refused: required prerequisites/plan validation are not satisfied', true);
      return report;
    }
    const argv = ['bash', '-c', planShell];
    const result = await runChild(argv, { cwd: root, env: process.env, forward: !opts.json });
    report.executed = true;
    report.planOnly = false;
    report.skips = report.skips.filter((item) => item.id !== 'heavy-execution');
    const step = makeStep('l4-clean-container', argv, result, { group: 'l4', command: `${engineName} build + one run of scripts/local/l4-container.sh` });
    step.command = `${engineName} build + one run of scripts/local/l4-container.sh (via validated L4 plan shell)`;
    recordStep(report, step);
    report.durationMs = Date.now() - started;
    if (result.exitCode === 0) {
      report.status = 'passed';
      report.exitCode = EXIT.OK;
      report.verified = true;
    } else {
      report.status = 'failed';
      report.exitCode = EXIT.FAILED;
      report.verified = false;
    }
  }
  return report;
}

// ---------------------------------------------------------------------------
// Human-readable summary
// ---------------------------------------------------------------------------

export function renderHuman(report) {
  const lines = [];
  lines.push(`[${report.level}] ${String(report.status || '').toUpperCase()}${report.verified ? ' (verified)' : ''} in ${report.durationMs}ms — exit ${report.exitCode}`);
  if (report.sha) lines.push(`  sha ${report.sha}  branch ${report.branch ?? '(detached)'}${report.workingTreeDirty ? '  (working tree dirty)' : ''}`);
  const commands = report.commands ?? [];
  if (commands.length) {
    lines.push('Commands:');
    for (const command of commands) {
      const mark = command.status === 'passed' ? 'PASS' : command.status === 'failed' ? 'FAIL' : String(command.status || '').toUpperCase();
      const text = command.command.length > 180 ? `${command.command.slice(0, 177)}...` : command.command;
      lines.push(`  ${mark} ${command.id}: ${text} (exit ${command.exitCode}, ${command.durationMs}ms)`);
    }
  }
  if (report.privacyScan) {
    lines.push(`  privacy scan (advisory): ${report.privacyScan.findings ?? '?'} findings (credential ${report.privacyScan.credentialFindings ?? 0}), ${report.privacyScan.filesScanned ?? '?'} files scanned`);
  }
  if (report.brandGuard) {
    const guard = report.brandGuard;
    if (guard.status === 'skipped') {
      lines.push('  legacy-brand guard: skipped (guard script not present; non-blocking, not verified)');
    } else {
      lines.push(`  legacy-brand guard (blocking): ${guard.status === 'clean' ? 'PASS' : 'FAIL'} — ${guard.findings ?? '?'} findings, ${guard.allowlisted ?? '?'} allowlisted, ${guard.unallowed ?? '?'} unallowed; ${guard.allowlistEntries ?? '?'} allowlist entries, ${guard.allowlistErrors ?? '?'} errors, ${guard.expiredEntries ?? '?'} expired`);
    }
  }
  if (report.security?.privacy?.tree) {
    lines.push(`  security wrapper: secret-scan ${report.security.secretScan?.status ?? '?'}; privacy tree ${report.security.privacy.tree.findings ?? '?'} findings (credential ${report.security.privacy.tree.credentialFindings ?? 0})`);
  }
  if (report.failures?.length) {
    lines.push('Failures:');
    for (const failure of report.failures) lines.push(`  - ${failure.stepId}: ${failure.message}`);
  }
  if (report.missingPrerequisites?.length) {
    lines.push('Missing prerequisites:');
    for (const item of report.missingPrerequisites) lines.push(`  - ${item.id}${item.blocking ? ' [blocking]' : ' [advisory]'}: ${item.reason}`);
  }
  if (report.skips?.length) {
    lines.push('Skips (never counted as verified):');
    for (const item of report.skips) lines.push(`  - ${item.id}${item.blocking ? ' [blocking]' : ''}: ${item.reason}`);
  }
  if (report.notApplicable?.length) {
    lines.push('Not applicable:');
    for (const item of report.notApplicable) lines.push(`  - ${item.id}: ${item.reason}`);
  }
  if (report.notRequestedSteps?.length) lines.push(`  not requested steps: ${report.notRequestedSteps.join(', ')}`);
  lines.push(`  verified checks: ${report.verifiedChecks?.length ? report.verifiedChecks.join(', ') : '(none)'}`);
  if (report.advisory?.length) lines.push(`  advisory checks: ${report.advisory.join(', ')}`);
  for (const item of report.missingPrerequisites ?? []) {
    if (item.id === 'npm-audit' && !item.blocking) lines.push('  not claimed: vulnerability audit (pass --audit to opt in to the network call)');
  }
  if (report.status === 'not-verified') lines.push('NOT VERIFIED: missing prerequisites/skips are not counted as passed.');
  if (report.level === 'L4' && report.plan) {
    lines.push(`L4 plan (${report.executed ? 'EXECUTED' : 'not executed — plan only'}):`);
    for (const step of report.plan.steps) lines.push(`  - ${step.id}: ${step.command}`);
    lines.push(`  plan validation: ${report.planValidation?.ok ? 'ok' : 'FAILED'}`);
    lines.push('');
    lines.push(report.plan.shell);
  }
  return `${lines.join('\n')}\n`;
}

// ---------------------------------------------------------------------------
// CLI entry
// ---------------------------------------------------------------------------

export async function main(argv = process.argv.slice(2), started = Date.now()) {
  const wantsJson = argv.includes('--json');
  let level = null;
  try {
    if (argv.length === 0 || argv[0] === '--help' || argv[0] === '-h' || argv[0] === 'help') {
      process.stdout.write(usage());
      return EXIT.OK;
    }
    if (argv[0] === '--list' || argv[0] === 'list') {
      if (argv.includes('--json')) {
        process.stdout.write(`${JSON.stringify({ schema: 'shall.local-pipeline.levels.v1', levels: levelList() }, null, 2)}\n`);
      } else {
        process.stdout.write(`${levelList().map((item) => `${item.level}  ${item.summary}`).join('\n')}\n`);
      }
      return EXIT.OK;
    }
    if (argv[0] === '--version') {
      process.stdout.write(`${PIPELINE_SCHEMA}\n`);
      return EXIT.OK;
    }
    const rawLevel = argv[0];
    if (!/^L[0-4]$/i.test(rawLevel)) throw new UsageError(`unknown level or command: ${rawLevel} (levels: L0, L1, L2, L3, L4; use --list)`);
    level = rawLevel.toUpperCase();
    const rest = argv.slice(1);
    if (rest.includes('--help') || rest.includes('-h')) {
      process.stdout.write(usage(level));
      return EXIT.OK;
    }
    const opts = parseLevelArgs(level, rest);
    let report;
    if (level === 'L0') report = await runL0(opts, started);
    else if (level === 'L1') report = await runL1(opts, started);
    else if (level === 'L2') report = await runL2(opts, started);
    else if (level === 'L3') report = await runL3(opts, started);
    else report = await runL4(opts, started);
    process.stdout.write(opts.json ? `${JSON.stringify(report, null, 2)}\n` : renderHuman(report));
    return report.exitCode;
  } catch (error) {
    if (error instanceof UsageError) {
      process.stderr.write(`local-pipeline: ${error.message}\n`);
      if (wantsJson) {
        const report = newReport(level ?? 'unknown');
        report.status = 'usage-error';
        report.exitCode = EXIT.USAGE;
        report.durationMs = Date.now() - started;
        report.failures.push({ stepId: 'usage', message: error.message, exitCode: EXIT.USAGE });
        process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
      }
      return EXIT.USAGE;
    }
    process.stderr.write(`local-pipeline: unexpected error: ${error && error.message ? error.message : String(error)}\n`);
    if (wantsJson) {
      const report = newReport(level ?? 'unknown');
      report.status = 'failed';
      report.exitCode = EXIT.FAILED;
      report.durationMs = Date.now() - started;
      report.failures.push({ stepId: 'internal', message: error && error.message ? error.message : String(error), exitCode: EXIT.FAILED });
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    }
    return EXIT.FAILED;
  }
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMainModule()) {
  main(process.argv.slice(2), Date.now()).then((code) => {
    process.exitCode = code;
  }).catch((error) => {
    process.stderr.write(`local-pipeline: fatal: ${error && error.message ? error.message : String(error)}\n`);
    process.exitCode = EXIT.FAILED;
  });
}
