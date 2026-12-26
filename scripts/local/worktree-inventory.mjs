#!/usr/bin/env node
// Read-only, dependency-free worktree inventory for a local Git repository.
//
// This is a dry-run planner only. It never removes a worktree, never prunes
// metadata, never deletes a branch and never performs a network operation.
// Every Git call goes through an allowlist of read-only commands and every
// child process runs with GIT_OPTIONAL_LOCKS=0, so `git status` cannot rewrite
// index stat caches. The only writes are the opt-in JSON evidence file, the
// stdout stream, and a cache file under the OS temp directory (not the repo).
//
// Low-IO / incremental behaviour:
//   * one `git worktree list --porcelain` call enumerates all registrations
//   * one `git rev-list <main>` call builds the "merged into main" proof set
//   * `git status` probes are sequential (concurrency 1), delayed, count-limited
//     and time-budgeted; results are cached by path-hash id + HEAD + index mtime
//   * disk measurement skips top-level ignored cache directories reported by
//     status (e.g. node_modules) instead of walking them; it is sampled,
//     budgeted and cached too
//   * rerunning the command continues where the previous run stopped
//
// Privacy: output records identify worktrees by a stable path-hash id
// (wt-xxxxxxxx), not by absolute path. Pass --local-paths to include paths in
// JSON output for local use only; do not commit that output.
//
// Usage: node scripts/local/worktree-inventory.mjs --help

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const SCHEMA = 'shall.local-worktree-inventory.v1';
export const CACHE_SCHEMA = 'shall.local-worktree-inventory.cache.v1';

export class UsageError extends Error {}

const DEFAULTS = Object.freeze({
  repo: process.cwd(),
  mainRef: 'main',
  statusLimit: 48,
  diskLimit: 12,
  delayMs: 30,
  budgetMs: 60000,
  statusTimeoutMs: 15000,
  diskTimeoutMs: 30000,
  recentHours: 24,
  sampleSize: 4,
  cacheTtlMin: 30,
  refresh: false,
  json: false,
  out: null,
  cache: null,
  noCache: false,
  localPaths: false,
  help: false,
});

const DEFAULT_TOP_LEVEL_CACHES = ['node_modules', '.next', 'dist', 'build', 'coverage', '.turbo', '.cache'];

// Full inventory buckets. clean-merged == strict dry-run candidate.
const BUCKETS = [
  'clean-merged',
  'ignored-only-merged',
  'clean-unmerged-review',
  'ignored-only-unmerged',
  'dirty-merged',
  'dirty-unmerged',
  'untracked-merged',
  'untracked-unmerged',
  'detached',
  'locked',
  'missing',
  'uncertain',
  'main-checkout',
  'bare',
];

const BLOCKERS = [
  'main-checkout',
  'missing',
  'locked',
  'detached',
  'bare',
  'prunable',
  'not-merged-into-main',
  'status-not-probed',
  'dirty-tracked',
  'untracked-files',
  'ignored-files',
];

export function usage() {
  return [
    'Vanthor local worktree inventory — READ-ONLY dry run',
    '',
    'Usage:',
    '  node scripts/local/worktree-inventory.mjs [options]',
    '',
    'Options:',
    '  --json                   Print the evidence JSON to stdout',
    '  --out <file>             Write the sanitized evidence JSON to <file>',
    '  --repo <dir>             Repository/worktree to inspect (default: cwd)',
    '  --main-ref <ref>         Local ref used as merge proof (default: main)',
    '  --status-limit <n>       Max new git status probes this run (default: 48)',
    '  --disk-limit <n>         Max new disk measurements this run (default: 12)',
    '  --delay-ms <n>           Delay between probes (default: 30)',
    '  --budget-ms <n>          Wall-clock budget for new probes; 0 = no budget (default: 60000)',
    '  --status-timeout-ms <n>  Per-status timeout (default: 15000)',
    '  --disk-timeout-ms <n>    Per-du timeout (default: 30000)',
    '  --recent-hours <n>       Recency window for lastActivityAt (default: 24)',
    '  --sample-size <n>        Samples per bucket in the evidence (default: 4)',
    '  --cache-ttl-min <n>      Max age of cached probe results (default: 30)',
    '  --cache <file>           Cache file (default: OS temp dir, path-hash based)',
    '  --no-cache               Neither read nor write a cache',
    '  --refresh                Ignore cached probe results (still updates the cache)',
    '  --local-paths            Include absolute worktree paths in JSON (do NOT commit)',
    '  -h, --help               Show this help',
    '',
    'Dry-run candidate policy (ALL required; removal is never executed):',
    '  linked worktree, path present, not bare/locked/prunable, NOT detached,',
    '  HEAD reachable from local main, status probed, 0 tracked changes,',
    '  0 unmerged entries, 0 untracked entries, 0 ignored entries.',
    '',
    'Ignored-only merged worktrees are reported as blocked near-misses:',
    'removing them would delete ignored files (node_modules, local .env, ...),',
    'which Git cannot restore, so they need explicit human review first.',
    '',
    'Exit codes: 0 inventory produced, 2 usage/guard error, 1 runtime failure.',
    '',
  ].join('\n');
}

function intValue(name, raw, min, max) {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new UsageError(`${name} expects an integer in [${min}, ${max}]`);
  }
  return n;
}

export function parseArgs(argv) {
  const o = { ...DEFAULTS };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h') {
      o.help = true;
      continue;
    }
    if (!arg.startsWith('--')) throw new UsageError(`Unexpected argument: ${arg}`);
    const eq = arg.indexOf('=');
    const name = eq === -1 ? arg : arg.slice(0, eq);
    const inline = eq === -1 ? undefined : arg.slice(eq + 1);
    const take = () => {
      if (inline !== undefined) return inline;
      if (i + 1 >= argv.length) throw new UsageError(`${name} requires a value`);
      return argv[++i];
    };
    switch (name) {
      case '--json':
        o.json = true;
        break;
      case '--refresh':
        o.refresh = true;
        break;
      case '--local-paths':
        o.localPaths = true;
        break;
      case '--no-cache':
        o.noCache = true;
        break;
      case '--help':
        o.help = true;
        break;
      case '--out':
        o.out = take();
        break;
      case '--repo':
        o.repo = take();
        break;
      case '--cache':
        o.cache = take();
        break;
      case '--main-ref': {
        const v = take();
        if (!v || v.startsWith('-') || /\s/.test(v)) throw new UsageError('--main-ref expects a local ref name');
        o.mainRef = v;
        break;
      }
      case '--status-limit':
        o.statusLimit = intValue(name, take(), 0, 100000);
        break;
      case '--disk-limit':
        o.diskLimit = intValue(name, take(), 0, 100000);
        break;
      case '--delay-ms':
        o.delayMs = intValue(name, take(), 0, 60000);
        break;
      case '--budget-ms':
        o.budgetMs = intValue(name, take(), 0, 86400000);
        break;
      case '--status-timeout-ms':
        o.statusTimeoutMs = intValue(name, take(), 500, 600000);
        break;
      case '--disk-timeout-ms':
        o.diskTimeoutMs = intValue(name, take(), 500, 600000);
        break;
      case '--recent-hours':
        o.recentHours = intValue(name, take(), 1, 24 * 365);
        break;
      case '--sample-size':
        o.sampleSize = intValue(name, take(), 0, 50);
        break;
      case '--cache-ttl-min':
        o.cacheTtlMin = intValue(name, take(), 0, 24 * 365);
        break;
      default:
        throw new UsageError(`Unknown option: ${arg}`);
    }
  }
  return o;
}

// ---------------------------------------------------------------------------
// Child processes and read-only Git guard
// ---------------------------------------------------------------------------

function gitEnvironment() {
  const env = { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', GIT_PAGER: 'cat' };
  for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR']) delete env[k];
  return env;
}

// This is the entire Git vocabulary of this script. Anything else throws
// before a process is spawned.
export function assertReadOnlyGit(args) {
  const [cmd, second] = args;
  const ok =
    (cmd === 'worktree' && second === 'list') ||
    cmd === 'rev-parse' ||
    cmd === 'for-each-ref' ||
    cmd === 'rev-list' ||
    cmd === 'merge-base' ||
    cmd === 'status';
  if (!ok) throw new Error(`Refusing non-allowlisted git command: ${cmd} ${second ?? ''}`.trim());
  return true;
}

function runProc(cmd, args, { cwd, timeoutMs, latency, label, maxBuffer = 64 * 1024 * 1024 } = {}) {
  const started = Date.now();
  const res = spawnSync(cmd, args, {
    cwd,
    env: cmd === 'git' ? gitEnvironment() : process.env,
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const ms = Date.now() - started;
  if (latency && label) latency.record(label, ms);
  return {
    ok: !res.error && res.status === 0,
    status: res.status,
    signal: res.signal,
    stdout: res.stdout || '',
    stderr: res.stderr || '',
    error: res.error ? res.error.code || String(res.error) : null,
    ms,
  };
}

function runGit(args, opts) {
  assertReadOnlyGit(args);
  return runProc('git', args, opts);
}

class Latency {
  constructor() {
    this.map = new Map();
  }
  record(label, ms) {
    const arr = this.map.get(label) || [];
    arr.push(ms);
    this.map.set(label, arr);
  }
  summary() {
    const out = {};
    for (const [label, raw] of [...this.map.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      const arr = [...raw].sort((a, b) => a - b);
      const n = arr.length;
      const total = arr.reduce((a, b) => a + b, 0);
      out[label] = {
        calls: n,
        totalMs: Math.round(total),
        meanMs: round1(total / n),
        medianMs: arr[Math.floor((n - 1) / 2)],
        p95Ms: arr[Math.min(n - 1, Math.ceil(n * 0.95) - 1)],
        maxMs: arr[n - 1],
      };
    }
    return out;
  }
}

const round1 = (n) => Math.round(n * 10) / 10;

// ---------------------------------------------------------------------------
// Parsers
// ---------------------------------------------------------------------------

export function parseWorktreePorcelain(text) {
  // `git worktree list --porcelain -z`: fields are NUL separated and each
  // record ends with an extra NUL (an empty token after split).
  const records = [];
  let cur = null;
  for (const token of text.split('\0')) {
    if (token === '') {
      if (cur) records.push(cur);
      cur = null;
      continue;
    }
    if (token.startsWith('worktree ')) {
      if (cur) records.push(cur);
      cur = { path: token.slice('worktree '.length), locked: false, prunable: false, detached: false, bare: false };
      continue;
    }
    if (!cur) continue;
    if (token.startsWith('HEAD ')) cur.head = token.slice(5);
    else if (token.startsWith('branch ')) cur.branch = token.slice(7);
    else if (token === 'detached') cur.detached = true;
    else if (token === 'bare') cur.bare = true;
    else if (token.startsWith('locked')) cur.locked = true;
    else if (token.startsWith('prunable')) cur.prunable = true;
  }
  if (cur) records.push(cur);
  return records;
}

export function parseStatusZ(stdout) {
  // `git status --porcelain=v1 -z`: XY PATH NUL. Rename/copy records carry the
  // original path as one extra NUL field which must be skipped.
  const fields = stdout.split('\0');
  const counts = {
    trackedChanges: 0,
    stagedChanges: 0,
    unstagedChanges: 0,
    unmergedEntries: 0,
    untrackedEntries: 0,
    ignoredEntries: 0,
  };
  const ignoredTopLevel = new Set();
  for (let i = 0; i < fields.length; i++) {
    const f = fields[i];
    if (!f) continue;
    if (f.length < 4 || f[2] !== ' ') continue;
    const x = f[0];
    const y = f[1];
    const p = f.slice(3);
    if (x === '?' && y === '?') {
      counts.untrackedEntries++;
      continue;
    }
    if (x === '!' && y === '!') {
      counts.ignoredEntries++;
      const top = p.replace(/\/+$/, '');
      if (top && !top.includes('/')) ignoredTopLevel.add(top);
      continue;
    }
    counts.trackedChanges++;
    const conflict =
      x === 'U' || y === 'U' || ['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU'].includes(x + y);
    if (conflict) counts.unmergedEntries++;
    else {
      if (x !== ' ') counts.stagedChanges++;
      if (y !== ' ') counts.unstagedChanges++;
    }
    if (x === 'R' || x === 'C' || y === 'R' || y === 'C') i++; // original path field
  }
  return { counts, ignoredTopLevel: [...ignoredTopLevel].sort() };
}

// ---------------------------------------------------------------------------
// Filesystem probes
// ---------------------------------------------------------------------------

function statOrNull(p) {
  try {
    return statSync(p);
  } catch {
    return null;
  }
}

function resolveGitDir(worktreePath) {
  const dot = path.join(worktreePath, '.git');
  let st;
  try {
    st = statSync(dot);
  } catch {
    return null;
  }
  if (st.isDirectory()) return dot;
  try {
    const text = readFileSync(dot, 'utf8').trim();
    const m = /^gitdir:\s*(.+)$/.exec(text);
    if (!m) return null;
    return path.resolve(worktreePath, m[1]);
  } catch {
    return null;
  }
}

function safeExistsDirectory(p) {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function locationOf(wtPath, index, commonDir) {
  if (index === 0) return 'main-checkout';
  const repoRoot = path.dirname(commonDir);
  const wtDir = path.join(repoRoot, '.worktrees') + path.sep;
  if (wtPath.startsWith(wtDir)) return 'worktree-dir';
  for (const tmp of [os.tmpdir(), '/tmp', '/private/tmp']) {
    if (wtPath === tmp || wtPath.startsWith(tmp + path.sep)) return 'tmp';
  }
  if (wtPath.startsWith(os.homedir() + path.sep)) return 'home-other';
  return 'other';
}

// ---------------------------------------------------------------------------
// Classification
// ---------------------------------------------------------------------------

function bucketOf(r) {
  if (r.role === 'main') return 'main-checkout';
  if (!r.exists) return 'missing';
  if (r.bare) return 'bare';
  if (r.locked) return 'locked';
  if (r.prunable) return 'uncertain';
  if (!r.statusCovered) return 'uncertain';
  if (r.detached) return 'detached';
  if (r.trackedChanges > 0) return r.mergedIntoMain ? 'dirty-merged' : 'dirty-unmerged';
  if (r.untrackedEntries > 0) return r.mergedIntoMain ? 'untracked-merged' : 'untracked-unmerged';
  if (r.ignoredEntries > 0) return r.mergedIntoMain ? 'ignored-only-merged' : 'ignored-only-unmerged';
  return r.mergedIntoMain ? 'clean-merged' : 'clean-unmerged-review';
}

function blockersOf(r) {
  const b = [];
  if (r.role === 'main') b.push('main-checkout');
  if (!r.exists) b.push('missing');
  if (r.locked) b.push('locked');
  if (r.detached) b.push('detached');
  if (r.bare) b.push('bare');
  if (r.prunable) b.push('prunable');
  if (!r.mergedIntoMain) b.push('not-merged-into-main');
  if (r.exists) {
    if (!r.statusCovered) b.push('status-not-probed');
    else {
      if (r.trackedChanges > 0 || r.unmergedEntries > 0) b.push('dirty-tracked');
      if (r.untrackedEntries > 0) b.push('untracked-files');
      if (r.ignoredEntries > 0) b.push('ignored-files');
    }
  }
  return b;
}

// ---------------------------------------------------------------------------
// Disk use: top-level entries only, skipping ignored top-level caches.
// ---------------------------------------------------------------------------

function measureDisk(worktreePath, skipNames, timeoutMs, latency) {
  let entries;
  try {
    entries = readdirSync(worktreePath, { withFileTypes: true });
  } catch (e) {
    return { ok: false, error: `readdir-${e.code || 'error'}` };
  }
  const skip = new Set(Array.isArray(skipNames) ? skipNames : DEFAULT_TOP_LEVEL_CACHES);
  const skipped = [];
  const dirs = [];
  let fileBytes = 0;
  for (const ent of entries) {
    const name = ent.name;
    if (skip.has(name)) {
      skipped.push(name);
      continue;
    }
    const p = path.join(worktreePath, name);
    try {
      if (ent.isDirectory()) dirs.push(p);
      else if (ent.isFile()) fileBytes += statSync(p).size;
      else if (ent.isSymbolicLink()) fileBytes += lstatSync(p).size;
    } catch {
      // A file disappearing mid-measurement is ignored for sizing only.
    }
  }
  let duKiB = 0;
  if (dirs.length > 0) {
    const res = runProc('du', ['-sk', ...dirs], {
      cwd: worktreePath,
      timeoutMs,
      latency,
      label: 'du',
    });
    if (!res.ok) return { ok: false, error: res.error || `du-exit-${res.status}` };
    let lines = 0;
    for (const line of res.stdout.split('\n')) {
      const m = /^(\d+)\t/.exec(line);
      if (m) {
        duKiB += Number(m[1]);
        lines++;
      }
    }
    if (lines === 0) return { ok: false, error: 'du-no-output' };
  }
  return {
    ok: true,
    diskKiB: Math.ceil(fileBytes / 1024) + duKiB,
    skippedTopLevel: skipped.sort(),
  };
}

// ---------------------------------------------------------------------------
// Formatting helpers
// ---------------------------------------------------------------------------

function formatKiB(kib) {
  if (kib >= 1024 * 1024) return `${(kib / (1024 * 1024)).toFixed(2)} GiB`;
  if (kib >= 1024) return `${(kib / 1024).toFixed(1)} MiB`;
  return `${kib} KiB`;
}

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * p) - 1)];
}

function humanReport(ev) {
  const s = ev.summary;
  const lines = [];
  lines.push('Vanthor worktree inventory — READ-ONLY dry run (no removal executed)');
  lines.push(
    `registered: ${s.totalRegistered} (main ${s.mainWorktrees} + linked ${s.linkedWorktrees}) · main ${ev.repo.mainRef}@${ev.repo.mainHead.slice(0, 12)} · main-reachable commits ${ev.repo.mainReachableCommits}`,
  );
  lines.push(
    `history: ancestor-of-main ${s.history.ancestorOfMain} · not-ancestor ${s.history.notAncestorOfMain} (unique-count unknown ${s.history.uniqueCountUnknown})`,
  );
  const bucketBits = Object.entries(s.buckets)
    .filter(([, n]) => n > 0)
    .map(([k, n]) => `${k}=${n}`);
  lines.push(`buckets: ${bucketBits.join(' · ') || 'none'}`);
  lines.push(
    `status: covered ${s.status.covered}/${s.status.applicable} · pending ${s.status.pending} · errorsThisRun ${s.status.errorsThisRun} · reusedFromCache ${ev.run.probes.statusReusedFromCache}`,
  );
  lines.push(
    `dry-run candidates (strict): ${s.dryRun.strictCandidates} · blocked by ignored extras: ${s.dryRun.blockedIgnoredExtras} · clean-unmerged review: ${s.dryRun.reviewCleanUnmerged} · detached: ${s.dryRun.blockedDetached}`,
  );
  for (const c of s.dryRun.candidates.slice(0, 20)) {
    lines.push(
      `  candidate ${c.id}  ${c.branch ?? '(detached)'}  ${c.head.slice(0, 10)}${c.diskKiB != null ? `  ${formatKiB(c.diskKiB)}` : ''}`,
    );
  }
  if (s.dryRun.candidates.length > 20) lines.push(`  … ${s.dryRun.candidates.length - 20} more in the evidence JSON`);
  lines.push(
    `disk: measured ${s.disk.measured}/${s.disk.applicable} linked worktrees · total ${formatKiB(s.disk.totalKiB)} · median ${formatKiB(s.disk.medianKiB)} · p95 ${formatKiB(s.disk.p95KiB)} · max ${formatKiB(s.disk.maxKiB)} (main checkout excluded; top-level ignored caches skipped)`,
  );
  const lat = Object.entries(s.latency)
    .map(([k, v]) => `${k}: n=${v.calls} p50=${v.medianMs}ms p95=${v.p95Ms}ms max=${v.maxMs}ms`)
    .join(' · ');
  lines.push(`latency: ${lat}`);
  lines.push(`wall: ${s.wallMs}ms · probeBudgetExhausted: ${ev.run.budgetExhausted} · complete: ${ev.run.complete}`);
  lines.push('No worktree, branch, or file was removed. Candidate removal requires explicit human approval.');
  if (ev.run.outWritten) lines.push(`evidence: ${ev.run.outWritten}`);
  return lines.join('\n') + '\n';
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main(argv) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (e) {
    if (e instanceof UsageError) {
      console.error(`usage error: ${e.message}`);
      console.error('Run with --help for options.');
      return 2;
    }
    throw e;
  }
  if (opts.help) {
    process.stdout.write(usage());
    return 0;
  }

  const runStart = Date.now();
  const latency = new Latency();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  const repo = path.resolve(opts.repo);
  const top = runGit(['rev-parse', '--show-toplevel'], {
    cwd: repo,
    timeoutMs: 15000,
    latency,
    label: 'rev-parse',
  });
  if (!top.ok) {
    console.error(`not inside a git worktree: ${repo}`);
    return 1;
  }
  const commonRes = runGit(['rev-parse', '--git-common-dir'], {
    cwd: repo,
    timeoutMs: 15000,
    latency,
    label: 'rev-parse',
  });
  if (!commonRes.ok) {
    console.error('could not resolve the common git directory');
    return 1;
  }
  const commonDir = path.resolve(repo, commonRes.stdout.trim());

  const mainRes = runGit(['rev-parse', '--verify', `${opts.mainRef}^{commit}`], {
    cwd: repo,
    timeoutMs: 15000,
    latency,
    label: 'rev-parse',
  });
  if (!mainRes.ok) {
    console.error(`local main ref not resolvable: ${opts.mainRef}`);
    return 1;
  }
  const mainHead = mainRes.stdout.trim();

  const listRes = runGit(['worktree', 'list', '--porcelain', '-z'], {
    cwd: repo,
    timeoutMs: 120000,
    latency,
    label: 'worktree-list',
  });
  if (!listRes.ok) {
    console.error('git worktree list failed');
    return 1;
  }
  const rawWorktrees = parseWorktreePorcelain(listRes.stdout);
  if (rawWorktrees.length === 0) {
    console.error('git worktree list returned no records');
    return 1;
  }

  const revRes = runGit(['rev-list', mainHead], {
    cwd: repo,
    timeoutMs: 120000,
    latency,
    label: 'rev-list-main',
    maxBuffer: 128 * 1024 * 1024,
  });
  if (!revRes.ok) {
    console.error('git rev-list main failed');
    return 1;
  }
  const mainReachable = new Set(revRes.stdout.split('\n').filter(Boolean));

  const refsRes = runGit(
    ['for-each-ref', '--format=%(refname)%09%(objectname)%09%(committerdate:unix)', 'refs/heads'],
    { cwd: repo, timeoutMs: 60000, latency, label: 'for-each-ref' },
  );
  const tipMsByRef = new Map();
  if (refsRes.ok) {
    for (const line of refsRes.stdout.split('\n')) {
      if (!line) continue;
      const parts = line.split('\t');
      if (parts.length === 3 && parts[0] && parts[2]) tipMsByRef.set(parts[0], Number(parts[2]) * 1000);
    }
  }

  // ---- Base records (cheap metadata only) ---------------------------------
  const records = [];
  const usedIds = new Set();
  rawWorktrees.forEach((w, index) => {
    let id = `wt-${createHash('sha256').update(w.path).digest('hex').slice(0, 8)}`;
    while (usedIds.has(id)) id += 'x';
    usedIds.add(id);

    const exists = safeExistsDirectory(w.path);
    let indexMtimeMs = null;
    let headMtimeMs = null;
    let rootMtimeMs = null;
    if (exists) {
      const st = statOrNull(w.path);
      rootMtimeMs = st ? st.mtimeMs : null;
      const gitDir = resolveGitDir(w.path);
      if (gitDir) {
        const indexStat = statOrNull(path.join(gitDir, 'index'));
        const headStat = statOrNull(path.join(gitDir, 'HEAD'));
        indexMtimeMs = indexStat ? indexStat.mtimeMs : null;
        headMtimeMs = headStat ? headStat.mtimeMs : null;
      }
    }
    const branchName = w.branch ? w.branch.replace(/^refs\/heads\//, '') : null;
    const tipMs = w.branch && tipMsByRef.has(w.branch) ? tipMsByRef.get(w.branch) : null;
    const lastActivityMs = exists
      ? Math.max(rootMtimeMs || 0, indexMtimeMs || 0, headMtimeMs || 0, tipMs || 0) || null
      : null;

    records.push({
      id,
      path: w.path,
      role: index === 0 ? 'main' : 'linked',
      location: locationOf(w.path, index, commonDir),
      branch: branchName,
      head: w.head,
      detached: Boolean(w.detached),
      locked: Boolean(w.locked),
      bare: Boolean(w.bare),
      prunable: Boolean(w.prunable),
      exists,
      indexMtimeMs,
      lastActivityAt: lastActivityMs ? new Date(lastActivityMs).toISOString() : null,
      mergedIntoMain: mainReachable.has(w.head),
      uniqueCommits: mainReachable.has(w.head) ? 0 : null,
      mergeBase: null,
    });
  });

  // Unique-commit count + merge base only for the (few) unmerged heads.
  {
    const memo = new Map();
    const counts = [];
    for (const rec of records) {
      if (rec.mergedIntoMain) continue;
      let m = memo.get(rec.head);
      if (!m) {
        const cr = runGit(['rev-list', '--count', rec.head, '--not', mainHead], {
          cwd: repo,
          timeoutMs: 30000,
          latency,
          label: 'rev-list-count',
        });
        const br = runGit(['merge-base', mainHead, rec.head], {
          cwd: repo,
          timeoutMs: 30000,
          latency,
          label: 'merge-base',
        });
        m = {
          uniqueCommits: cr.ok ? Number(cr.stdout.trim()) : null,
          mergeBase: br.ok ? br.stdout.trim() || null : null,
        };
        memo.set(rec.head, m);
      }
      rec.uniqueCommits = m.uniqueCommits;
      rec.mergeBase = m.mergeBase;
      counts.push(rec.id);
    }
  }

  // ---- Cache ---------------------------------------------------------------
  const repoKey = createHash('sha256').update(commonDir).digest('hex').slice(0, 12);
  const cacheFile = opts.noCache
    ? null
    : opts.cache
      ? path.resolve(opts.cache)
      : path.join(os.tmpdir(), `shall-worktree-inventory-${repoKey}.cache.json`);
  let cache = { schema: CACHE_SCHEMA, repoKey, status: {}, disk: {} };
  let cacheLoaded = false;
  if (cacheFile && !opts.refresh && existsSync(cacheFile)) {
    try {
      const parsed = JSON.parse(readFileSync(cacheFile, 'utf8'));
      if (parsed && parsed.schema === CACHE_SCHEMA && parsed.repoKey === repoKey) {
        cache = { ...cache, ...parsed, status: parsed.status || {}, disk: parsed.disk || {} };
        cacheLoaded = true;
      }
    } catch {
      // A corrupt cache is simply ignored.
    }
  }
  const persistCache = () => {
    if (!cacheFile) return;
    try {
      mkdirSync(path.dirname(cacheFile), { recursive: true });
      writeFileSync(cacheFile, JSON.stringify(cache));
    } catch (e) {
      console.error(`cache write failed: ${e.code || 'error'}`);
    }
  };

  const ttlMs = opts.cacheTtlMin * 60 * 1000;
  const isFresh = (entry, rec) =>
    Boolean(entry) &&
    !opts.refresh &&
    entry.head === rec.head &&
    entry.indexMtimeMs === rec.indexMtimeMs &&
    ttlMs > 0 &&
    Date.now() - Date.parse(entry.checkedAt) <= ttlMs;

  // ---- Status probes -------------------------------------------------------
  let statusReusedFromCache = 0;
  let statusAttemptedThisRun = 0;
  let statusErrorsThisRun = 0;
  let budgetExhausted = false;

  for (const rec of records) {
    if (!rec.exists) continue;
    const c = cache.status[rec.id];
    if (isFresh(c, rec)) {
      Object.assign(rec, c.result);
      rec.statusCovered = true;
      rec.statusCheckedAt = c.checkedAt;
      statusReusedFromCache++;
    }
  }

  for (const rec of records) {
    if (!rec.exists || rec.statusCovered) continue;
    if (statusAttemptedThisRun >= opts.statusLimit) break;
    if (opts.budgetMs > 0 && Date.now() - runStart >= opts.budgetMs) {
      budgetExhausted = true;
      break;
    }
    const res = runGit(
      ['status', '--porcelain=v1', '-z', '--untracked-files=normal', '--ignored=matching'],
      { cwd: rec.path, timeoutMs: opts.statusTimeoutMs, latency, label: 'status' },
    );
    statusAttemptedThisRun++;
    if (res.ok) {
      const parsed = parseStatusZ(res.stdout);
      const checkedAt = new Date().toISOString();
      Object.assign(rec, parsed.counts);
      rec.ignoredTopLevel = parsed.ignoredTopLevel;
      rec.statusCovered = true;
      rec.statusCheckedAt = checkedAt;
      cache.status[rec.id] = {
        head: rec.head,
        indexMtimeMs: rec.indexMtimeMs,
        checkedAt,
        result: { ...parsed.counts, ignoredTopLevel: parsed.ignoredTopLevel },
      };
      persistCache();
    } else {
      rec.statusError = res.error || `git-status-exit-${res.status}`;
      statusErrorsThisRun++;
    }
    if (opts.delayMs > 0) await sleep(opts.delayMs);
  }

  // ---- Disk probes ---------------------------------------------------------
  let diskReusedFromCache = 0;
  let diskAttemptedThisRun = 0;
  let diskErrorsThisRun = 0;

  for (const rec of records) {
    if (rec.role === 'main' || !rec.exists) continue;
    const c = cache.disk[rec.id];
    if (isFresh(c, rec)) {
      rec.diskKiB = c.result.diskKiB;
      rec.diskSkippedTopLevel = c.result.skippedTopLevel;
      rec.diskCheckedAt = c.checkedAt;
      diskReusedFromCache++;
    }
  }

  for (const rec of records) {
    if (rec.role === 'main' || !rec.exists || typeof rec.diskKiB === 'number') continue;
    if (!rec.statusCovered) continue; // want the ignored-top-level skip list from status first
    if (diskAttemptedThisRun >= opts.diskLimit) break;
    if (opts.budgetMs > 0 && Date.now() - runStart >= opts.budgetMs) {
      budgetExhausted = true;
      break;
    }
    const skip = rec.ignoredTopLevel || [];
    const res = measureDisk(rec.path, skip, opts.diskTimeoutMs, latency);
    diskAttemptedThisRun++;
    if (res.ok) {
      const checkedAt = new Date().toISOString();
      rec.diskKiB = res.diskKiB;
      rec.diskSkippedTopLevel = res.skippedTopLevel;
      rec.diskCheckedAt = checkedAt;
      cache.disk[rec.id] = {
        head: rec.head,
        indexMtimeMs: rec.indexMtimeMs,
        checkedAt,
        result: { diskKiB: res.diskKiB, skippedTopLevel: res.skippedTopLevel },
      };
      persistCache();
    } else {
      rec.diskError = res.error || 'disk-error';
      diskErrorsThisRun++;
    }
    if (opts.delayMs > 0) await sleep(opts.delayMs);
  }

  // ---- Classify ------------------------------------------------------------
  for (const rec of records) {
    rec.bucket = bucketOf(rec);
    rec.blockers = blockersOf(rec);
    rec.dryRunCandidate = rec.blockers.length === 0;
  }

  const buckets = Object.fromEntries(BUCKETS.map((b) => [b, 0]));
  for (const rec of records) buckets[rec.bucket] = (buckets[rec.bucket] || 0) + 1;

  const blockerCounts = Object.fromEntries(BLOCKERS.map((b) => [b, 0]));
  for (const rec of records) for (const b of rec.blockers) blockerCounts[b]++;

  const candidates = records.filter((r) => r.dryRunCandidate);
  const candidateSummaries = candidates.map((r) => ({
    id: r.id,
    branch: r.branch,
    head: r.head,
    diskKiB: typeof r.diskKiB === 'number' ? r.diskKiB : null,
    statusCheckedAt: r.statusCheckedAt || null,
  }));

  const statusApplicable = records.filter((r) => r.exists);
  const statusCovered = statusApplicable.filter((r) => r.statusCovered);
  const diskApplicable = records.filter((r) => r.role === 'linked' && r.exists && !r.bare);
  const diskMeasured = records.filter((r) => typeof r.diskKiB === 'number');
  const diskVals = diskMeasured.map((r) => r.diskKiB).sort((a, b) => a - b);
  const diskTotal = diskVals.reduce((a, b) => a + b, 0);

  const skippedCounts = {};
  for (const r of diskMeasured) {
    for (const name of r.diskSkippedTopLevel || []) skippedCounts[name] = (skippedCounts[name] || 0) + 1;
  }

  const sum = (getter) => records.reduce((a, r) => a + (Number.isFinite(getter(r)) ? getter(r) : 0), 0);
  const recentCutoff = Date.now() - opts.recentHours * 3600 * 1000;
  const withActivity = records.filter((r) => r.lastActivityAt);
  const recentCount = withActivity.filter((r) => Date.parse(r.lastActivityAt) >= recentCutoff).length;

  const generatedAt = new Date().toISOString();
  const mergedCount = records.filter((r) => r.mergedIntoMain).length;
  const uniqueCountUnknown = records.filter((r) => !r.mergedIntoMain && r.uniqueCommits == null).length;
  const statusPending = statusApplicable.length - statusCovered.length;
  const diskPending = diskApplicable.length - diskMeasured.length;

  const summary = {
    totalRegistered: records.length,
    mainWorktrees: records.filter((r) => r.role === 'main').length,
    linkedWorktrees: records.filter((r) => r.role === 'linked').length,
    buckets,
    flags: {
      present: records.filter((r) => r.exists).length,
      missing: records.filter((r) => !r.exists).length,
      locked: records.filter((r) => r.locked).length,
      detached: records.filter((r) => r.detached).length,
      bare: records.filter((r) => r.bare).length,
      prunable: records.filter((r) => r.prunable).length,
    },
    history: {
      mainReachableCommits: mainReachable.size,
      ancestorOfMain: mergedCount,
      notAncestorOfMain: records.length - mergedCount,
      uniqueCountUnknown,
    },
    status: {
      applicable: statusApplicable.length,
      covered: statusCovered.length,
      pending: statusPending,
      errorsThisRun: statusErrorsThisRun,
      trackedDirtyRecords: records.filter((r) => r.statusCovered && r.trackedChanges > 0).length,
      untrackedRecords: records.filter((r) => r.statusCovered && r.untrackedEntries > 0).length,
      ignoredRecords: records.filter((r) => r.statusCovered && r.ignoredEntries > 0).length,
      conflictRecords: records.filter((r) => r.statusCovered && r.unmergedEntries > 0).length,
      totals: {
        trackedChanges: sum((r) => r.trackedChanges),
        stagedChanges: sum((r) => r.stagedChanges),
        unstagedChanges: sum((r) => r.unstagedChanges),
        unmergedEntries: sum((r) => r.unmergedEntries),
        untrackedEntries: sum((r) => r.untrackedEntries),
        ignoredEntries: sum((r) => r.ignoredEntries),
      },
    },
    dryRun: {
      executed: false,
      policy:
        'linked + present + unlocked + not detached + HEAD ancestor of local main + status probed + 0 tracked changes + 0 conflicts + 0 untracked + 0 ignored; requires explicit human approval',
      strictCandidates: candidates.length,
      candidateIds: candidates.map((r) => r.id),
      candidates: candidateSummaries,
      blockedIgnoredExtras: buckets['ignored-only-merged'] || 0,
      blockedDetached: buckets.detached || 0,
      reviewCleanUnmerged: buckets['clean-unmerged-review'] || 0,
      blockerCounts,
    },
    disk: {
      mainExcluded: true,
      scope: 'linked worktrees; du -sk of top-level entries excluding top-level ignored paths from status',
      applicable: diskApplicable.length,
      measured: diskMeasured.length,
      pending: diskPending,
      errorsThisRun: diskErrorsThisRun,
      totalKiB: diskTotal,
      meanKiB: diskVals.length ? Math.round(diskTotal / diskVals.length) : 0,
      medianKiB: percentile(diskVals, 0.5),
      p95KiB: percentile(diskVals, 0.95),
      maxKiB: diskVals.length ? diskVals[diskVals.length - 1] : 0,
      excludedTopLevelNames: skippedCounts,
      note: 'Ignored top-level caches (e.g. node_modules) are skipped, not walked. Nested ignored paths are still walked. APFS clone/shared blocks are not deduplicated.',
    },
    recency: {
      thresholdHours: opts.recentHours,
      withActivityCount: withActivity.length,
      recent: recentCount,
      older: withActivity.length - recentCount,
      unknown: records.length - withActivity.length,
      basis: 'max(worktree root mtime, index mtime, gitdir HEAD mtime, branch tip commit time)',
    },
    latency: latency.summary(),
    wallMs: Date.now() - runStart,
  };

  // ---- Evidence (path-sanitized by default) --------------------------------
  const sampleBuckets = {};
  for (const [bucket, n] of Object.entries(buckets)) {
    if (!n) continue;
    sampleBuckets[bucket] = records
      .filter((r) => r.bucket === bucket)
      .slice(0, opts.sampleSize)
      .map((r) => publicRecord(r, opts.localPaths));
  }

  function publicRecord(r, withPath) {
    const out = {
      id: r.id,
      role: r.role,
      location: r.location,
      branch: r.branch,
      head: r.head,
      detached: r.detached,
      locked: r.locked,
      bare: r.bare,
      prunable: r.prunable,
      exists: r.exists,
      mergedIntoMain: r.mergedIntoMain,
      uniqueCommits: r.uniqueCommits,
      mergeBase: r.mergeBase,
      lastActivityAt: r.lastActivityAt,
      statusCovered: Boolean(r.statusCovered),
      statusCheckedAt: r.statusCheckedAt || null,
      trackedChanges: r.statusCovered ? r.trackedChanges : null,
      stagedChanges: r.statusCovered ? r.stagedChanges : null,
      unstagedChanges: r.statusCovered ? r.unstagedChanges : null,
      unmergedEntries: r.statusCovered ? r.unmergedEntries : null,
      untrackedEntries: r.statusCovered ? r.untrackedEntries : null,
      ignoredEntries: r.statusCovered ? r.ignoredEntries : null,
      bucket: r.bucket,
      blockers: r.blockers,
      dryRunCandidate: r.dryRunCandidate,
      diskKiB: typeof r.diskKiB === 'number' ? r.diskKiB : null,
      diskCheckedAt: r.diskCheckedAt || null,
      diskSkippedTopLevel: r.diskSkippedTopLevel || null,
    };
    if (r.statusError) out.statusError = r.statusError;
    if (r.diskError) out.diskError = r.diskError;
    if (withPath) out.path = r.path;
    return out;
  }

  const evidence = {
    schema: SCHEMA,
    generatedAt,
    mode: 'read-only dry run; no worktree, branch, or file removal was executed',
    repo: {
      mainRef: opts.mainRef,
      mainHead,
      mainReachableCommits: mainReachable.size,
      registeredWorktrees: records.length,
    },
    scope: {
      readOnly: true,
      deletionCommandsExecuted: 0,
      branchDeletionsExecuted: 0,
      networkCommandsExecuted: 0,
      gitOptionalLocks: '0',
      pathsIncluded: opts.localPaths === true,
      cache: cacheFile
        ? {
            used: true,
            file: path.basename(cacheFile),
            loaded: cacheLoaded,
            ttlMin: opts.cacheTtlMin,
            refresh: opts.refresh === true,
          }
        : { used: false },
    },
    run: {
      startedAt: new Date(runStart).toISOString(),
      generatedAt,
      limits: {
        statusLimit: opts.statusLimit,
        diskLimit: opts.diskLimit,
        delayMs: opts.delayMs,
        budgetMs: opts.budgetMs,
        statusTimeoutMs: opts.statusTimeoutMs,
        diskTimeoutMs: opts.diskTimeoutMs,
      },
      probes: {
        statusAttemptedThisRun,
        statusReusedFromCache,
        statusErrorsThisRun,
        diskAttemptedThisRun,
        diskReusedFromCache,
        diskErrorsThisRun,
      },
      budgetExhausted,
      complete: statusPending === 0 && diskPending === 0,
      outWritten: null,
    },
    summary,
    samples: sampleBuckets,
    worktrees: records.map((r) => publicRecord(r, opts.localPaths)),
  };

  if (opts.out) {
    const outPath = path.resolve(opts.out);
    // Keep evidence path-sanitized: never embed an absolute local path.
    evidence.run.outWritten = path.isAbsolute(opts.out) ? path.basename(outPath) : opts.out;
    mkdirSync(path.dirname(outPath), { recursive: true });
    writeFileSync(outPath, JSON.stringify(evidence, null, 2) + '\n');
  }

  if (opts.json) process.stdout.write(JSON.stringify(evidence, null, 2) + '\n');
  else process.stdout.write(humanReport(evidence));
  return 0;
}

const isEntry =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isEntry) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (err) => {
      console.error(err && err.stack ? err.stack : String(err));
      process.exitCode = 1;
    },
  );
}
