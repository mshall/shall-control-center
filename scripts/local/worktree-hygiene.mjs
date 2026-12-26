#!/usr/bin/env node
// D-06 local worktree hygiene: fail-closed plan/apply cleanup for idle,
// clean, fully merged worker worktrees of one local repository.
//
// Safety contract (see --help and docs/implementation/workstreams/v10-worktree-hygiene-d06.md):
//   * default mode is plan (read-only); removal needs BOTH --apply and --yes
//   * ONLY `git worktree remove <absolute-path>` (no force flag is accepted anywhere)
//   * branch refs are never deleted; no reset/clean/rm-rf/network command exists
//   * a worktree is eligible only when it is inside .worktrees/worker-<n>-*,
//     present, unlocked, attached to its branch, the branch ref and worktree
//     HEAD are the same commit, that commit is an ancestor of --main-ref,
//     git status (tracked + untracked + ignored + submodule-aware) is empty,
//     no git operation is in progress, no listed owner protects it,
//     no process references it, and its last activity is older than --active-hours
//   * every candidate is re-verified immediately before its removal; any failed
//     probe skips that candidate; failures never fall back to a stronger action
//   * no `git worktree prune` is performed automatically (prunable/missing
//     records are reported as stale and preserved)
//
// Usage:
//   node scripts/local/worktree-hygiene.mjs --plan [options]
//   node scripts/local/worktree-hygiene.mjs --apply --yes [options]
//
// The script is dependency-free and uses argv arrays only (no shell).

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const SCHEMA = 'shall.local-worktree-hygiene.v1';
export const TASK = 'D-06';
export const TREE = 'tree-5b69afa374319480';

// Exact active-owner paths from the D-06 assignment (tree-5b69afa374319480),
// plus this task's own worktree. They stay protected even if their mtime ages.
// Add new owners with --protect <name-or-path> (repeatable).
export const DEFAULT_PROTECTED_NAMES = Object.freeze([
  'lead-local-first',
  'worker-746-s01-grid-approval',
  'worker-747-skipped-l4',
  'worker-748-worktree-hygiene',
  'worker-749-ops-observation',
  'worker-750-approval-ui',
  'worker-751-help-review',
  'worker-752-acceptance',
]);

export const OPERATION_FILES = Object.freeze([
  'MERGE_HEAD',
  'CHERRY_PICK_HEAD',
  'REVERT_HEAD',
  'REBASE_HEAD',
  'BISECT_LOG',
  'BISECT_START',
  'AUTO_MERGE',
  'sequencer',
  'rebase-merge',
  'rebase-apply',
]);

const DEFAULTS = Object.freeze({
  mode: 'plan',
  repo: process.cwd(),
  mainRef: 'origin/main',
  out: null,
  json: false,
  activeHours: 24,
  batchSize: 20,
  maxRemove: 0,
  protect: [],
  noActiveRoster: false,
  skipDisk: false,
  help: false,
});

export class UsageError extends Error {}

export function usage() {
  return [
    'Vanthor local worktree hygiene — D-06 (fail-closed plan/apply)',
    '',
    'Usage:',
    '  node scripts/local/worktree-hygiene.mjs --plan [options]   (default, read-only)',
    '  node scripts/local/worktree-hygiene.mjs --apply --yes [options]',
    '',
    'Options:',
    '  --plan                    inventory + eligibility only (default; no removal)',
    '  --apply --yes             remove only eligible worktrees, in batches; both flags required',
    '  --repo <dir>              repository or linked worktree to inspect (default: cwd)',
    '  --main-ref <ref>          local merge-proof ref (default: origin/main; never fetched)',
    '  --out <file>              write the path-free JSON audit evidence to <file>',
    '  --json                    also print the audit JSON to stdout',
    '  --active-hours <n>        recent-activity window in hours (default: 24)',
    '  --batch-size <n>          candidates per re-verify/remove batch (default: 20)',
    '  --max-remove <n>          cap successful removals this run (0 = all eligible)',
    '  --protect <name|path>     extra active owner to exclude (repeatable)',
    '  --no-active-roster        do not use the built-in D-06 active-owner names',
    '  --skip-disk               skip du/statfs disk measurements (faster plan)',
    '  -h, --help                this help',
    '',
    'Eligibility (ALL must hold, fail-closed):',
    '  linked worker-<n>-* worktree inside <repo>/.worktrees, path present and canonical',
    '  not the main checkout, not locked, not bare, not prunable, not detached',
    '  attached branch ref exists and equals the worktree HEAD',
    '  HEAD is an ancestor of --main-ref (no unique commits; remote tracking ref only)',
    '  git status --porcelain=v1 -z (tracked, untracked, ignored, submodules) is empty',
    '  no MERGE_HEAD/CHERRY_PICK_HEAD/REVERT_HEAD/REBASE_HEAD/sequencer/rebase dir/*.lock',
    '  no protected owner, no lsof cwd/open-file reference, no ps argument reference',
    '  last activity (root/index/HEAD/reflog mtime, branch tip commit time) is older than --active-hours',
    '  process scan available (lsof+ps); if it cannot be proven, nothing is eligible',
    '',
    'Never: force flags, branch deletion, reset --hard, clean, recursive rm, fetch/network, prune.',
    'Exit codes: 0 success/plan, 2 usage or guard refusal, 1 runtime failure.',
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
  const o = { ...DEFAULTS, protect: [] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      o.help = true;
      continue;
    }
    if (arg === '--plan') {
      o.mode = 'plan';
      continue;
    }
    if (arg === '--apply') {
      o.mode = 'apply';
      continue;
    }
    if (arg === '--yes') {
      o.yes = true;
      continue;
    }
    if (arg === '--json') {
      o.json = true;
      continue;
    }
    if (arg === '--skip-disk') {
      o.skipDisk = true;
      continue;
    }
    if (arg === '--no-active-roster') {
      o.noActiveRoster = true;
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
      case '--repo':
        o.repo = take();
        break;
      case '--main-ref': {
        const v = take();
        if (!v || v.startsWith('-') || /\s/.test(v)) throw new UsageError('--main-ref expects a local ref name');
        o.mainRef = v;
        break;
      }
      case '--out':
        o.out = take();
        break;
      case '--active-hours':
        o.activeHours = intValue(name, take(), 1, 24 * 365);
        break;
      case '--batch-size':
        o.batchSize = intValue(name, take(), 1, 500);
        break;
      case '--max-remove':
        o.maxRemove = intValue(name, take(), 0, 100000);
        break;
      case '--protect':
        o.protect.push(take());
        break;
      default:
        if (name === '--force' || name === '--force-twice') {
          throw new UsageError('force removal is not supported by this script');
        }
        throw new UsageError(`Unknown option: ${arg}`);
    }
  }
  if (o.mode === 'apply' && o.yes !== true) {
    throw new UsageError('--apply requires --yes (run --plan first and inspect the candidates)');
  }
  if (o.yes === true && o.mode !== 'apply') {
    throw new UsageError('--yes is only valid together with --apply');
  }
  return o;
}

// ---------------------------------------------------------------------------
// Process helpers (argv arrays only; no shell)
// ---------------------------------------------------------------------------

class Stats {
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

function runProc(cmd, args, { cwd, timeoutMs = 120000, maxBuffer = 256 * 1024 * 1024, env } = {}) {
  const started = Date.now();
  const res = spawnSync(cmd, args, {
    cwd,
    env: env || process.env,
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return {
    ok: !res.error && res.status === 0,
    status: res.status,
    signal: res.signal,
    stdout: res.stdout || '',
    stderr: res.stderr || '',
    error: res.error ? res.error.code || String(res.error) : null,
    ms: Date.now() - started,
  };
}

function gitEnv() {
  const env = {
    ...process.env,
    GIT_OPTIONAL_LOCKS: '0',
    GIT_TERMINAL_PROMPT: '0',
    GIT_PAGER: 'cat',
  };
  for (const k of [
    'GIT_DIR',
    'GIT_WORK_TREE',
    'GIT_INDEX_FILE',
    'GIT_COMMON_DIR',
    'GIT_OBJECT_DIRECTORY',
    'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  ]) {
    delete env[k];
  }
  return env;
}

// Read-only Git vocabulary. The only mutating call is the exact, non-forced
// three-argument `worktree remove <path>` issued by removeOne().
function assertGitAllowed(args, { mutating = false } = {}) {
  if (args.some((a) => a === '-f' || a === '--force' || a === '--force-twice')) {
    throw new Error('force flags are forbidden');
  }
  if (mutating) {
    if (!(args[0] === 'worktree' && args[1] === 'remove' && args.length === 3 && args[2].startsWith('/'))) {
      throw new Error('only `git worktree remove <absolute-path>` is allowed as a mutation');
    }
    return;
  }
  const ok =
    args[0] === 'rev-parse' ||
    args[0] === 'rev-list' ||
    args[0] === 'symbolic-ref' ||
    (args[0] === 'merge-base' && args[1] === '--is-ancestor') ||
    args[0] === 'for-each-ref' ||
    (args[0] === 'worktree' && args[1] === 'list') ||
    (args[0] === 'status' && args[1] === '--porcelain=v1');
  if (!ok) throw new Error(`git command not allowlisted: ${args[0]} ${args[1] ?? ''}`.trim());
}

function runGit(args, { cwd, stats, label, timeoutMs = 120000, mutating = false } = {}) {
  assertGitAllowed(args, { mutating });
  const started = Date.now();
  const res = runProc('git', args, { cwd, timeoutMs, env: gitEnv(), maxBuffer: 256 * 1024 * 1024 });
  if (stats && label) stats.record(label, Date.now() - started);
  return res;
}

const shaId = (p) => `wt-${createHash('sha256').update(p).digest('hex').slice(0, 8)}`;
const shortSha = (s) => (s ? s.slice(0, 12) : null);

function statOrNull(p) {
  try {
    return fs.statSync(p);
  } catch {
    return null;
  }
}

function readlinkSafe(p) {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return null;
  }
}

export function parseWorktreePorcelainZ(text) {
  // `git worktree list --porcelain -z`: NUL-separated fields, records end on an
  // empty field. A record starts with `worktree <path>`.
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
      cur = {
        path: token.slice('worktree '.length),
        locked: false,
        lockedReason: null,
        prunable: false,
        prunableReason: null,
        detached: false,
        bare: false,
      };
      continue;
    }
    if (!cur) continue;
    if (token.startsWith('HEAD ')) cur.head = token.slice(5);
    else if (token.startsWith('branch ')) cur.branch = token.slice(7);
    else if (token === 'detached') cur.detached = true;
    else if (token === 'bare') cur.bare = true;
    else if (token === 'locked' || token.startsWith('locked ')) {
      cur.locked = true;
      cur.lockedReason = token.slice(7) || null;
    } else if (token === 'prunable' || token.startsWith('prunable ')) {
      cur.prunable = true;
      cur.prunableReason = token.slice(9) || null;
    }
  }
  if (cur) records.push(cur);
  return records;
}

export function parseStatusCounts(stdout) {
  // `git status --porcelain=v1 -z`: XY PATH NUL, rename/copy pairs carry the
  // original path as one additional NUL field.
  const counts = {
    trackedChanges: 0,
    stagedChanges: 0,
    unstagedChanges: 0,
    unmergedEntries: 0,
    untrackedEntries: 0,
    ignoredEntries: 0,
  };
  const fields = stdout.split('\0');
  for (let i = 0; i < fields.length; i++) {
    const f = fields[i];
    if (!f) continue;
    if (f.length < 4 || f[2] !== ' ') continue;
    const x = f[0];
    const y = f[1];
    if (x === '?' && y === '?') {
      counts.untrackedEntries++;
      continue;
    }
    if (x === '!' && y === '!') {
      counts.ignoredEntries++;
      continue;
    }
    counts.trackedChanges++;
    const conflict = x === 'U' || y === 'U' || ['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU'].includes(x + y);
    if (conflict) counts.unmergedEntries++;
    else {
      if (x !== ' ') counts.stagedChanges++;
      if (y !== ' ') counts.unstagedChanges++;
    }
    if (x === 'R' || x === 'C' || y === 'R' || y === 'C') i++;
  }
  return counts;
}

function resolveGitDir(worktreePath) {
  const dot = path.join(worktreePath, '.git');
  let st;
  try {
    st = fs.statSync(dot);
  } catch {
    return null;
  }
  if (st.isDirectory()) return dot;
  try {
    const m = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(dot, 'utf8'));
    return m ? path.resolve(worktreePath, m[1]) : null;
  } catch {
    return null;
  }
}

function maxMtime(paths) {
  let max = 0;
  for (const p of paths) {
    const st = statOrNull(p);
    if (st && st.mtimeMs > max) max = st.mtimeMs;
  }
  return max;
}

function operationMarkers(gitDir) {
  if (!gitDir) return ['no-git-dir'];
  const found = [];
  for (const f of OPERATION_FILES) {
    try {
      fs.lstatSync(path.join(gitDir, f));
      found.push(f);
    } catch {
      // absent
    }
  }
  try {
    for (const ent of fs.readdirSync(gitDir)) {
      if (ent.endsWith('.lock')) found.push(ent);
    }
  } catch {
    found.push('unreadable-git-dir');
  }
  return found;
}

function listAllOpenReferences(worktreesDir) {
  // Returns the set of worktree basenames referenced by a process cwd/open file.
  // Fail-closed: {available:false} when lsof cannot be executed/parsed.
  const out = { available: false, openRefs: new Set(), cwdRefs: new Set(), error: null, lsof: null };
  const candidates = ['/usr/sbin/lsof', '/usr/bin/lsof', 'lsof'];
  let res = null;
  for (const bin of candidates) {
    res = runProc(bin, ['-nP', '-w', '-Fn'], { timeoutMs: 60000 });
    if (!res.error) {
      out.lsof = bin;
      break;
    }
  }
  if (!res || res.error) {
    out.error = res && res.error ? res.error : 'lsof-unavailable';
    return out;
  }
  // lsof can exit non-zero in partial-permission cases but still print usable
  // records. Treat a usable parse as available only when it returns 0.
  if (res.status !== 0) {
    out.error = `lsof-exit-${res.status}`;
    return out;
  }
  const prefix = worktreesDir + path.sep;
  const collect = (stdout, set) => {
    for (const line of stdout.split('\n')) {
      if (!line.startsWith('n')) continue;
      const p = line.slice(1);
      if (!p.startsWith(prefix)) continue;
      const tail = p.slice(prefix.length);
      const name = tail.split('/')[0];
      if (name) set.add(name);
    }
  };
  collect(res.stdout, out.openRefs);
  const cwdRes = runProc(out.lsof, ['-nP', '-w', '-d', 'cwd', '-Fn'], { timeoutMs: 30000 });
  if (cwdRes.error || cwdRes.status !== 0) {
    out.error = `lsof-cwd-${cwdRes.error || cwdRes.status}`;
    return out;
  }
  collect(cwdRes.stdout, out.cwdRefs);
  out.available = true;
  return out;
}

function listArgReferences(worktreePaths) {
  // Fail-closed process-argument scan: any command line mentioning the
  // absolute worktree path counts as a live reference.
  const out = { available: false, names: new Set(), error: null };
  const res = runProc('ps', ['-axo', 'pid=,command='], { timeoutMs: 30000 });
  if (!res.ok) {
    out.error = res.error || `ps-exit-${res.status}`;
    return out;
  }
  const names = new Map();
  for (const p of worktreePaths) names.set(p, path.basename(p));
  for (const line of res.stdout.split('\n')) {
    for (const [p, name] of names) {
      if (line.includes(p)) out.names.add(name);
    }
  }
  out.available = true;
  return out;
}

function statfsKib(repoRoot) {
  try {
    if (typeof fs.statfsSync !== 'function') return null;
    const s = fs.statfsSync(repoRoot);
    const block = Number(s.bsize || s.frsize || 0);
    return {
      blockBytes: block,
      totalKiB: Math.round((Number(s.blocks) * block) / 1024),
      freeKiB: Math.round((Number(s.bfree) * block) / 1024),
      availableKiB: Math.round((Number(s.bavail) * block) / 1024),
    };
  } catch (e) {
    return { error: e && e.code ? e.code : String(e) };
  }
}

function measureDirKiB(dir, timeoutMs = 600000) {
  // du -sk on one directory; returns {ok, kib, ms, error?}
  const started = Date.now();
  const res = runProc('du', ['-sk', dir], { timeoutMs });
  const ms = Date.now() - started;
  if (!res.ok) return { ok: false, error: res.error || `du-exit-${res.status}`, ms };
  const m = /^(\d+)\s/.exec(res.stdout);
  if (!m) return { ok: false, error: 'du-no-output', ms };
  return { ok: true, kib: Number(m[1]), ms };
}

function measurePathsKiB(paths, stats) {
  // du -sk for a set of existing paths, in argv-sized chunks.
  const out = new Map();
  const errors = [];
  const chunkSize = 80;
  for (let i = 0; i < paths.length; i += chunkSize) {
    const chunk = paths.slice(i, i + chunkSize);
    const started = Date.now();
    const res = runProc('du', ['-sk', ...chunk], { timeoutMs: 600000 });
    if (stats) stats.record('du-candidates', Date.now() - started);
    if (!res.ok) {
      errors.push(res.error || `du-exit-${res.status}`);
      continue;
    }
    for (const line of res.stdout.split('\n')) {
      const tab = line.indexOf('\t');
      if (tab < 0) continue;
      const kib = Number(line.slice(0, tab));
      const p = line.slice(tab + 1);
      if (Number.isFinite(kib)) out.set(p, kib);
    }
  }
  return { sizes: out, errors };
}

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * p) - 1)];
}

function nowIso() {
  return new Date().toISOString();
}

function round(n) {
  return Math.round(n * 100) / 100;
}

// ---------------------------------------------------------------------------
// Context + inventory
// ---------------------------------------------------------------------------

function resolveContext(repoInput, mainRef, stats) {
  const cwd = path.resolve(repoInput);
  const top = runGit(['rev-parse', '--show-toplevel'], { cwd, stats, label: 'git-rev-parse' });
  if (!top.ok) return { error: `not a git worktree: ${cwd}` };
  const common = runGit(['rev-parse', '--git-common-dir'], { cwd, stats, label: 'git-rev-parse' });
  if (!common.ok) return { error: 'cannot resolve git common dir' };
  const commonDir = path.resolve(cwd, common.stdout.trim());
  const mainHeadRes = runGit(['rev-parse', '--verify', `${mainRef}^{commit}`], {
    cwd,
    stats,
    label: 'git-rev-parse',
  });
  if (!mainHeadRes.ok) return { error: `main ref not resolvable (local ref only, no fetch): ${mainRef}` };
  const mainHead = mainHeadRes.stdout.trim();
  const listRes = runGit(['worktree', 'list', '--porcelain', '-z'], {
    cwd,
    stats,
    label: 'git-worktree-list',
    timeoutMs: 180000,
  });
  if (!listRes.ok) return { error: 'git worktree list failed' };
  const raw = parseWorktreePorcelainZ(listRes.stdout);
  if (raw.length === 0) return { error: 'git worktree list returned no records' };
  // The first record is the primary checkout.
  const repoRoot = path.resolve(raw[0].path);
  const worktreesDir = path.join(repoRoot, '.worktrees');
  const reachRes = runGit(['rev-list', mainHead], {
    cwd,
    stats,
    label: 'git-rev-list-main',
    timeoutMs: 180000,
  });
  if (!reachRes.ok) return { error: 'git rev-list main failed' };
  const mainReachable = new Set(reachRes.stdout.split('\n').filter(Boolean));
  const refsRes = runGit(
    ['for-each-ref', '--format=%(refname)%09%(objectname)%09%(committerdate:unix)', 'refs/heads'],
    { cwd, stats, label: 'git-for-each-ref', timeoutMs: 60000 },
  );
  const branchRefs = new Map();
  if (refsRes.ok) {
    for (const line of refsRes.stdout.split('\n')) {
      if (!line) continue;
      const [ref, objectname, date] = line.split('\t');
      if (!ref || !objectname) continue;
      branchRefs.set(ref, { head: objectname, tipMs: date ? Number(date) * 1000 : 0 });
    }
  }
  const selfTop = top.stdout.trim();
  return {
    cwd,
    repoRoot,
    commonDir,
    worktreesDir,
    mainRef,
    mainHead,
    mainReachable,
    branchRefs,
    raw,
    selfTop,
    listMs: listRes.ms,
  };
}

function buildProtection(ctx, opts) {
  const names = new Set(opts.noActiveRoster ? [] : DEFAULT_PROTECTED_NAMES);
  const paths = new Set();
  const selfName = path.basename(ctx.selfTop);
  if (ctx.selfTop === ctx.repoRoot || ctx.selfTop.startsWith(ctx.worktreesDir + path.sep)) {
    names.add(selfName);
  }
  for (const raw of opts.protect) {
    if (raw.includes('/')) paths.add(path.resolve(ctx.repoRoot, raw));
    else names.add(raw);
  }
  return { names, paths };
}

function statusFor(ctx, worktreePath, stats) {
  // Fresh, read-only status; GIT_OPTIONAL_LOCKS=0 keeps the index stat cache
  // untouched. --ignore-submodules=none makes submodule worktree state visible;
  // --ignored=matching surfaces ignored top-level paths so they block removal.
  const res = runGit(
    [
      'status',
      '--porcelain=v1',
      '-z',
      '--untracked-files=normal',
      '--ignored=matching',
      '--ignore-submodules=none',
    ],
    { cwd: worktreePath, stats, label: 'git-status', timeoutMs: 60000 },
  );
  if (!res.ok) {
    return { ok: false, error: res.error || `git-status-exit-${res.status}`, counts: null };
  }
  return { ok: true, counts: parseStatusCounts(res.stdout), bytes: res.stdout.length };
}

function probeUniqueCommits(ctx, head, stats, memo) {
  if (memo.has(head)) return memo.get(head);
  const res = runGit(['rev-list', '--count', head, '--not', ctx.mainHead], {
    cwd: ctx.repoRoot,
    stats,
    label: 'git-rev-list-count',
    timeoutMs: 60000,
  });
  const n = res.ok ? Number(res.stdout.trim()) : null;
  memo.set(head, n);
  return n;
}

function analyze(ctx, opts, stats, { diskForEligible = false, scanOpen, scanArgs } = {}) {
  const now = Date.now();
  const cutoff = now - opts.activeHours * 3600 * 1000;
  const protection = buildProtection(ctx, opts);

  // Process references: scan once for all names under .worktrees.
  const openScan = scanOpen || listAllOpenReferences(ctx.worktreesDir);
  const pathsForArgs = ctx.raw.map((w) => w.path);
  const argScan = scanArgs || listArgReferences(pathsForArgs);
  const processAvailable = openScan.available && argScan.available;

  const records = [];
  const usedIds = new Set();
  const uniqueMemo = new Map();
  for (let index = 0; index < ctx.raw.length; index++) {
    const w = ctx.raw[index];
    let id = shaId(w.path);
    while (usedIds.has(id)) id += 'x';
    usedIds.add(id);
    const role = index === 0 ? 'main' : 'linked';
    const name = path.basename(w.path);
    const resolvedPath = path.resolve(w.path);
    const exists = (() => {
      try {
        return fs.statSync(w.path).isDirectory();
      } catch {
        return false;
      }
    })();
    const branchName = w.branch ? w.branch.replace(/^refs\/heads\//, '') : null;
    const refInfo = w.branch && ctx.branchRefs ? ctx.branchRefs.get(w.branch) : null;
    const tipMs = refInfo ? refInfo.tipMs : 0;

    let lastActivityMs = 0;
    let gitDir = null;
    let markers = [];
    if (exists) {
      gitDir = resolveGitDir(w.path);
      const paths = [w.path];
      if (gitDir) {
        paths.push(
          path.join(gitDir, 'index'),
          path.join(gitDir, 'HEAD'),
          path.join(gitDir, 'ORIG_HEAD'),
          path.join(gitDir, 'logs', 'HEAD'),
        );
        markers = operationMarkers(gitDir);
      }
      lastActivityMs = maxMtime(paths);
    }
    if (tipMs > lastActivityMs) lastActivityMs = tipMs;
    if (lastActivityMs === 0) lastActivityMs = null;
    const recent = lastActivityMs !== null && lastActivityMs >= cutoff;

    const merged = Boolean(w.head) && ctx.mainReachable.has(w.head);
    const uniqueCommits = merged ? 0 : w.head ? probeUniqueCommits(ctx, w.head, stats, uniqueMemo) : null;

    const ownerProtected =
      protection.names.has(name) ||
      protection.paths.has(resolvedPath) ||
      protection.paths.has(w.path);
    const underWorktreeDir = resolvedPath.startsWith(ctx.worktreesDir + path.sep);
    const workerName = /^worker-\d+-[A-Za-z0-9._-]+$/.test(name);
    let canonical = true;
    if (exists) {
      const real = readlinkSafe(w.path);
      canonical = real === resolvedPath;
    }

    const processRef = processAvailable
      ? openScan.openRefs.has(name) || openScan.cwdRefs.has(name) || argScan.names.has(name)
      : false;

    let statusOk = false;
    let counts = null;
    let statusError = null;
    if (exists && role !== 'main') {
      const s = statusFor(ctx, w.path, stats);
      statusOk = s.ok;
      counts = s.counts;
      statusError = s.ok ? null : s.error;
    }

    records.push({
      id,
      path: w.path,
      name,
      role,
      branch: branchName,
      head: w.head || null,
      detached: Boolean(w.detached),
      locked: Boolean(w.locked),
      lockedReason: w.lockedReason || null,
      prunable: Boolean(w.prunable),
      bare: Boolean(w.bare),
      exists,
      underWorktreeDir,
      workerName,
      canonical,
      ownerProtected,
      branchRefExists: Boolean(refInfo),
      branchRefHead: refInfo ? refInfo.head : null,
      mergedIntoMain: merged,
      uniqueCommits,
      lastActivityAt: lastActivityMs ? new Date(lastActivityMs).toISOString() : null,
      recent,
      processRef,
      processAvailable,
      processSignals: processAvailable
        ? [
            openScan.openRefs.has(name) ? 'open' : null,
            openScan.cwdRefs.has(name) ? 'cwd' : null,
            argScan.names.has(name) ? 'args' : null,
          ].filter(Boolean)
        : [],
      opMarkers: markers,
      gitDir,
      statusOk,
      statusError,
      statusCounts: counts,
      statusCheckedAt: statusOk ? nowIso() : null,
    });
  }

  // Classify fail-closed.
  for (const r of records) {
    const reasons = [];
    const c = r.statusCounts;
    if (!r.exists) reasons.push('missing-path');
    if (r.prunable) reasons.push('prunable');
    if (r.role === 'main') reasons.push('main-checkout');
    if (r.detached || !r.branch) reasons.push('detached-head');
    if (r.locked) reasons.push('locked');
    if (r.bare) reasons.push('bare');
    if (!r.underWorktreeDir) reasons.push('outside-worktrees-dir');
    if (!r.workerName) reasons.push('non-worker-name');
    if (!r.canonical) reasons.push('path-not-canonical');
    if (r.ownerProtected) reasons.push('active-owner-list');
    if (r.recent) reasons.push('recent-activity');
    if (!r.processAvailable) reasons.push('process-scan-unavailable');
    if (r.processRef) reasons.push('process-reference');
    if (r.opMarkers.length) reasons.push('operation-in-progress');
    if (r.statusError) reasons.push('status-error');
    if (c && c.trackedChanges > 0) reasons.push('tracked-changes');
    if (c && c.unmergedEntries > 0) reasons.push('unmerged-entries');
    if (c && c.untrackedEntries > 0) reasons.push('untracked-files');
    if (c && c.ignoredEntries > 0) reasons.push('ignored-files');
    if (!r.statusOk && r.exists && r.role !== 'main') reasons.push('status-not-checked');
    if (!r.mergedIntoMain) reasons.push('not-ancestor-of-main');
    if (r.role !== 'main' && r.exists) {
      if (!r.branchRefExists) reasons.push('branch-ref-missing');
      else if (r.branchRefHead !== r.head) reasons.push('branch-head-mismatch');
    }
    if (r.uniqueCommits !== null && r.uniqueCommits > 0) reasons.push('unique-commits');

    const hasActiveSignal = r.ownerProtected || r.recent || r.processRef;
    let state;
    if (!r.exists || r.prunable) state = 'stale';
    else if (hasActiveSignal) state = 'active';
    else if (
      r.role === 'main' ||
      r.detached ||
      !r.branch ||
      r.locked ||
      r.bare ||
      !r.underWorktreeDir ||
      !r.workerName ||
      !r.canonical ||
      r.opMarkers.length > 0
    )
      state = 'protected';
    else if (!r.statusOk || !c || c.trackedChanges > 0 || c.unmergedEntries > 0 || c.untrackedEntries > 0 || c.ignoredEntries > 0)
      state = 'dirty';
    else if (!r.mergedIntoMain || r.branchRefHead !== r.head || !r.branchRefExists)
      state = 'unmerged';
    else state = 'merged-eligible';

    const activeSignalLabels = [];
    if (r.ownerProtected) activeSignalLabels.push('owner-list');
    if (r.recent) activeSignalLabels.push('recent-activity');
    if (r.processRef) activeSignalLabels.push('process');
    r.activity = hasActiveSignal ? 'active' : 'idle';
    r.state = state;
    r.reasons = [...new Set(reasons)];
    r.eligible = state === 'merged-eligible' && r.reasons.length === 0;
    r.ownership = {
      owner: r.name,
      basis: ['path-name', 'active-owner-list', 'recent-mtime', 'process-scan'],
      activeSignals: activeSignalLabels,
    };
  }

  let eligible = records.filter((r) => r.eligible);
  if (diskForEligible && eligible.length) {
    const m = measurePathsKiB(eligible.map((r) => r.path), stats);
    for (const r of eligible) {
      const v = m.sizes.get(r.path);
      if (typeof v === 'number') r.diskKiB = v;
    }
    eligible = records.filter((r) => r.eligible);
  }

  return { records, eligible, processScan: { available: processAvailable, openScan, argScan }, now, cutoff };
}

function summaryOf(records, eligible) {
  const n = (pred) => records.filter(pred).length;
  const reasons = {};
  for (const r of records) {
    for (const x of r.reasons) reasons[x] = (reasons[x] || 0) + 1;
  }
  const byState = {};
  for (const s of ['active', 'protected', 'dirty', 'unmerged', 'stale', 'merged-eligible']) {
    byState[s] = n((r) => r.state === s);
  }
  const eligibleDiskVals = eligible.map((r) => r.diskKiB).filter((v) => typeof v === 'number');
  return {
    total: records.length,
    main: n((r) => r.role === 'main'),
    linked: n((r) => r.role === 'linked'),
    states: {
      active: n((r) => r.activity === 'active'),
      idle: n((r) => r.activity === 'idle'),
      mergedEligible: eligible.length,
      protected: byState.protected,
      dirty: byState.dirty,
      unmerged: byState.unmerged,
      stale: byState.stale,
    },
    byState,
    reasons,
    eligible: eligible.length,
    eligibleDiskKiB: eligibleDiskVals.length ? eligibleDiskVals.reduce((a, b) => a + b, 0) : null,
    eligibleDiskMeasured: eligibleDiskVals.length,
    flags: {
      missing: n((r) => !r.exists),
      locked: n((r) => r.locked),
      detached: n((r) => r.detached),
      bare: n((r) => r.bare),
      prunable: n((r) => r.prunable),
      recent: n((r) => r.recent),
      processRefs: n((r) => r.processRef),
      ownerProtected: n((r) => r.ownerProtected),
    },
    mergedAncestorCount: n((r) => r.mergedIntoMain),
    notAncestorCount: n((r) => !r.mergedIntoMain),
    conflictRecords: n((r) => r.statusCounts && r.statusCounts.unmergedEntries > 0),
    statusErrors: n((r) => Boolean(r.statusError)),
  };
}

function publicRecord(r) {
  return {
    id: r.id,
    name: r.name,
    branch: r.branch,
    head: r.head,
    state: r.state,
    activity: r.activity,
    eligible: r.eligible,
    reasons: r.reasons,
    ownership: r.ownership,
    mergedIntoMain: r.mergedIntoMain,
    uniqueCommits: r.uniqueCommits,
    lastActivityAt: r.lastActivityAt,
    recent: r.recent,
    locked: r.locked,
    detached: r.detached,
    prunable: r.prunable,
    exists: r.exists,
    statusCounts: r.statusCounts,
    opMarkers: r.opMarkers,
    diskKiB: typeof r.diskKiB === 'number' ? r.diskKiB : null,
  };
}

function publicEligible(r, batchIndex) {
  return {
    id: r.id,
    name: r.name,
    branch: r.branch,
    head: r.head,
    headShort: shortSha(r.head),
    lastActivityAt: r.lastActivityAt,
    diskKiB: typeof r.diskKiB === 'number' ? r.diskKiB : null,
    ...(batchIndex ? { plannedBatch: batchIndex } : {}),
  };
}

// ---------------------------------------------------------------------------
// Apply: immediate pre-removal re-verification
// ---------------------------------------------------------------------------

function freshRegistry(ctx, stats) {
  const res = runGit(['worktree', 'list', '--porcelain', '-z'], {
    cwd: ctx.repoRoot,
    stats,
    label: 'git-worktree-list-refresh',
    timeoutMs: 180000,
  });
  if (!res.ok) return null;
  const raw = parseWorktreePorcelainZ(res.stdout);
  const map = new Map();
  for (const w of raw) map.set(path.resolve(w.path), w);
  return { raw, map, count: raw.length };
}

function verifyFresh(ctx, rec, opts, stats, registry, openScan, argScan) {
  const fail = (why) => ({ ok: false, why });
  const w = registry.map.get(path.resolve(rec.path));
  if (!w) return fail('not-registered-now');
  if (path.dirname(rec.path) !== ctx.worktreesDir) return fail('outside-worktrees-now');
  if (!/^worker-\d+-[A-Za-z0-9._-]+$/.test(path.basename(rec.path))) return fail('non-worker-name-now');
  if (readlinkSafe(rec.path) !== path.resolve(rec.path)) return fail('path-not-canonical-now');
  const st = statOrNull(rec.path);
  if (!st || !st.isDirectory()) return fail('missing-now');
  if (w.locked) return fail('locked-now');
  if (w.prunable) return fail('prunable-now');
  if (w.detached || !w.branch) return fail('detached-now');
  if (w.branch.replace(/^refs\/heads\//, '') !== rec.branch) return fail('branch-changed');
  if (w.head !== rec.head) return fail('head-changed');

  const protection = buildProtection(ctx, opts);
  const name = path.basename(rec.path);
  if (protection.names.has(name) || protection.paths.has(rec.path)) return fail('protected-now');

  // Recheck recent activity and operation markers.
  const gitDir = resolveGitDir(rec.path);
  const last = maxMtime([
    rec.path,
    ...(gitDir ? [path.join(gitDir, 'index'), path.join(gitDir, 'HEAD'), path.join(gitDir, 'ORIG_HEAD'), path.join(gitDir, 'logs', 'HEAD')] : []),
  ]);
  if (last >= Date.now() - opts.activeHours * 3600 * 1000) return fail('recent-activity-now');
  if (operationMarkers(gitDir).length) return fail('operation-in-progress-now');

  if (!openScan.available || !argScan.available) return fail('process-scan-unavailable');
  if (openScan.openRefs.has(name) || openScan.cwdRefs.has(name) || argScan.names.has(name)) {
    return fail('process-reference-now');
  }

  const headRes = runGit(['rev-parse', 'HEAD'], { cwd: rec.path, stats, label: 'verify-rev-parse-head', timeoutMs: 30000 });
  if (!headRes.ok || headRes.stdout.trim() !== rec.head) return fail('head-unreadable-now');
  const sym = runGit(['symbolic-ref', '--quiet', '--short', 'HEAD'], { cwd: rec.path, stats, label: 'verify-symbolic-ref', timeoutMs: 30000 });
  if (!sym.ok || sym.stdout.trim() !== rec.branch) return fail('branch-unreadable-now');
  const refRes = runGit(['rev-parse', '--verify', `refs/heads/${rec.branch}^{commit}`], {
    cwd: ctx.repoRoot,
    stats,
    label: 'verify-branch-ref',
    timeoutMs: 30000,
  });
  if (!refRes.ok || refRes.stdout.trim() !== rec.head) return fail('branch-ref-mismatch-now');

  const anc = runGit(['merge-base', '--is-ancestor', rec.head, ctx.mainHead], {
    cwd: ctx.repoRoot,
    stats,
    label: 'verify-is-ancestor',
    timeoutMs: 30000,
  });
  if (anc.status !== 0) return fail('not-ancestor-now');

  const status = statusFor(ctx, rec.path, stats);
  if (!status.ok) return fail('status-error-now');
  const c = status.counts;
  if (c.trackedChanges || c.unmergedEntries || c.untrackedEntries || c.ignoredEntries) {
    return fail('dirty-now');
  }
  return { ok: true };
}

function removeOne(ctx, rec, stats) {
  // The ONLY mutation in this script: standard, non-forced worktree removal.
  // No branch ref is touched; no force option is ever appended.
  const started = Date.now();
  const res = runGit(['worktree', 'remove', rec.path], {
    cwd: ctx.repoRoot,
    stats,
    label: 'git-worktree-remove',
    timeoutMs: 180000,
    mutating: true,
  });
  const ms = Date.now() - started;
  let gone = false;
  try {
    fs.statSync(rec.path);
    gone = false;
  } catch {
    gone = true;
  }
  return { ok: res.ok && gone, ms, status: res.status, error: res.error, stderr: (res.stderr || '').trim().slice(0, 400), gone };
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

export async function main(argv) {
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
    process.stdout.write(`${usage()}\n`);
    return 0;
  }

  const startedAt = nowIso();
  const startMs = Date.now();
  const stats = new Stats();
  const ctx = resolveContext(opts.repo, opts.mainRef, stats);
  if (ctx.error) {
    console.error(ctx.error);
    return 1;
  }
  const records0 = analyze(ctx, opts, stats, { diskForEligible: false });
  const beforeCount = ctx.raw.length;
  const eligible0 = records0.eligible;

  // Optional disk numbers (skippable for a fast plan).
  let diskBefore = null;
  let diskAfter = null;
  let statfsBefore = null;
  let statfsAfter = null;
  if (!opts.skipDisk) {
    statfsBefore = statfsKib(ctx.repoRoot);
    diskBefore = measureDirKiB(ctx.worktreesDir);
    stats.record('du-worktrees', diskBefore.ms);
  }
  let eligibleSized = eligible0;
  if (opts.mode === 'plan' && !opts.skipDisk && eligible0.length) {
    const m = measurePathsKiB(eligible0.map((r) => r.path), stats);
    for (const r of eligible0) r.diskKiB = m.sizes.get(r.path);
    eligibleSized = eligible0;
  }

  const beforeSummary = summaryOf(records0.records, eligibleSized);
  const out = {
    schema: SCHEMA,
    task: TASK,
    tree: TREE,
    generatedAt: nowIso(),
    startedAt,
    finishedAt: null,
    mode: opts.mode,
    dryRun: opts.mode !== 'apply',
    policy: {
      default: 'plan (dry run)',
      applyRequires: ['--apply', '--yes'],
      eligiblePolicy:
        'worker-<n>-* worktree under <repo>/.worktrees, present, canonical, unlocked, attached, branch ref == worktree HEAD, HEAD ancestor of --main-ref, empty status incl ignored/submodules, no in-progress git operation, no protected owner/process, last activity older than activeHours; re-verified immediately before each removal',
      activeHours: opts.activeHours,
      batchSize: opts.batchSize,
      maxRemove: opts.maxRemove,
      forceAllowed: false,
      branchDeletion: false,
      pruneExecuted: false,
      network: false,
      protectedNames: [...buildProtection(ctx, opts).names].sort(),
      protectedPaths: [...buildProtection(ctx, opts).paths].sort(),
    },
    repo: {
      mainRef: ctx.mainRef,
      mainHead: ctx.mainHead,
      mainRefIsLocalOnly: true,
      mainReachableCommits: ctx.mainReachable.size,
      registeredWorktrees: beforeCount,
      location: 'worktree-dir',
    },
    before: {
      measuredAt: startedAt,
      count: beforeCount,
      summary: beforeSummary,
      diskKiB: diskBefore && diskBefore.ok ? diskBefore.kib : null,
      diskMeasured: Boolean(diskBefore && diskBefore.ok),
      statfs: statfsBefore,
      latencyMs: {
        worktreeList: ctx.listMs,
      },
    },
    disk: {
      skipped: Boolean(opts.skipDisk),
      dir: '.worktrees',
      beforeKiB: diskBefore && diskBefore.ok ? diskBefore.kib : null,
      afterKiB: null,
      reclaimedKiB: null,
      removedMeasureKiB: null,
      note: 'du -sk block accounting; shared APFS extents are not deduplicated; concurrent activity may affect before/after delta.',
    },
    eligible: eligibleSized.map((r) => publicEligible(r)),
    preservedSamples: [],
    removed: [],
    skipped: [],
    failures: [],
    batches: [],
    after: null,
    summary: null,
    latency: null,
    activeWorkload: null,
    safety: {
      forceUsed: false,
      branchDeletions: 0,
      networkCalls: 0,
      pruneExecuted: false,
      mutation: opts.mode === 'apply' ? 'git worktree remove <path> only (non-forced)' : 'none',
      confirmationsRequired: ['--apply', '--yes'],
    },
    run: {
      startedAt,
      finishedAt: null,
      elapsedMs: null,
      json: opts.json,
      out: opts.out,
    },
  };

  // Preserve samples by state (path-free; never leak absolute paths).
  const samples = {};
  for (const s of ['active', 'protected', 'dirty', 'unmerged', 'stale']) {
    samples[s] = records0.records
      .filter((r) => r.state === s)
      .slice(0, 12)
      .map(publicRecord);
  }
  out.preservedSamples = samples;

  // Prune is never run; record the observation (stale / prunable / missing).
  out.prune = {
    checked: true,
    executed: false,
    prunable: beforeSummary.flags.prunable,
    missing: beforeSummary.flags.missing,
    reason: 'Standard prune is not needed automatically here; stale records are preserved for explicit review (no branch refs touched).',
  };

  let finalRecords = records0.records;
  let finalRegistry = { count: beforeCount };
  let exitCode = 0;

  if (opts.mode === 'apply') {
    const removed = [];
    const skipped = [];
    const failures = [];
    const batches = [];
    let remainingBudget = opts.maxRemove > 0 ? opts.maxRemove : Number.POSITIVE_INFINITY;
    let consecutiveFailures = 0;
    let stopReason = null;

    // Batch boundaries are taken from the initial eligible list; every member
    // is re-verified from scratch right before its removal.
    const eligibleList = [...eligible0];
    const maxBatches = Math.ceil(eligibleList.length / opts.batchSize);

    for (let bi = 0; bi < maxBatches; bi++) {
      if (remainingBudget <= 0) {
        stopReason = 'max-remove-reached';
        break;
      }
      if (stopReason) break;
      const batchRecords = eligibleList.slice(bi * opts.batchSize, (bi + 1) * opts.batchSize);
      if (batchRecords.length === 0) break;

      // Fresh scans for this batch only.
      const registry = freshRegistry(ctx, stats);
      if (!registry) {
        stopReason = 'worktree-list-refresh-failed';
        failures.push({ stage: 'refresh', batch: bi + 1, error: 'git worktree list failed' });
        break;
      }
      const openScan = listAllOpenReferences(ctx.worktreesDir);
      const argScan = listArgReferences(registry.raw.map((w) => w.path));
      const batch = {
        index: bi + 1,
        candidates: batchRecords.length,
        removed: 0,
        skipped: 0,
        failed: 0,
        startedAt: nowIso(),
        durationMs: 0,
        idsRemoved: [],
      };
      const attempt = [];
      for (const rec of batchRecords) {
        if (remainingBudget <= 0) break;
        const ver = verifyFresh(ctx, rec, opts, stats, registry, openScan, argScan);
        if (!ver.ok) {
          const entry = { id: rec.id, name: rec.name, branch: rec.branch, head: rec.head, why: ver.why, batch: bi + 1 };
          skipped.push(entry);
          batch.skipped++;
          continue;
        }
        attempt.push(rec);
      }

      // Measure disk for candidates that passed verification, immediately
      // before their removal.
      let sizes = new Map();
      if (attempt.length) sizes = measurePathsKiB(attempt.map((r) => r.path), stats).sizes;

      for (const rec of attempt) {
        if (remainingBudget <= 0) break;
        // The last look at process refs and protected list happens right above;
        // the non-forced remove itself is the final clean-tree guard.
        const r = removeOne(ctx, rec, stats);
        if (r.ok) {
          removed.push({
            id: rec.id,
            name: rec.name,
            branch: rec.branch,
            head: rec.head,
            headShort: shortSha(rec.head),
            lastActivityAt: rec.lastActivityAt,
            diskKiB: sizes.get(rec.path) ?? null,
            batch: bi + 1,
            removedAt: nowIso(),
            method: 'git worktree remove <path> (non-forced)',
            result: 'removed',
          });
          batch.removed++;
          batch.idsRemoved.push(rec.id);
          remainingBudget--;
          consecutiveFailures = 0;
        } else {
          failures.push({
            stage: 'remove',
            batch: bi + 1,
            id: rec.id,
            name: rec.name,
            branch: rec.branch,
            head: rec.head,
            exitStatus: r.status,
            error: r.error,
            stderr: r.stderr,
            pathStillPresent: !r.gone,
          });
          batch.failed++;
          consecutiveFailures++;
          if (consecutiveFailures >= 3) {
            stopReason = 'three-consecutive-remove-failures';
          }
        }
      }
      batch.durationMs = Date.now() - Date.parse(batch.startedAt);
      batch.endedAt = nowIso();
      batch.consecutiveFailures = consecutiveFailures;
      batches.push(batch);
      process.stdout.write(
        `batch ${batch.index}/${maxBatches}: removed ${batch.removed}/${batch.candidates} · skipped ${batch.skipped} · failed ${batch.failed}\n`,
      );
      if (stopReason) break;
    }

    out.removed = removed;
    out.skipped = skipped;
    out.failures = failures;
    out.batches = batches;
    out.run.stopReason = stopReason;

    const afterRegistry = freshRegistry(ctx, stats);
    finalRegistry = afterRegistry ? { count: afterRegistry.count } : { count: null };
    if (!afterRegistry) exitCode = 1;
    // The post-apply inventory must be based on the refreshed registration map,
    // not the pre-removal snapshot held in ctx.raw.
    if (afterRegistry) ctx.raw = afterRegistry.raw;

    if (!opts.skipDisk) {
      statfsAfter = statfsKib(ctx.repoRoot);
      diskAfter = measureDirKiB(ctx.worktreesDir);
      stats.record('du-worktrees', diskAfter.ms);
    }

    // Fresh post-apply inventory (status + state) for counts/reasons after.
    const afterAnalysis = analyze(ctx, opts, stats, { diskForEligible: false });
    finalRecords = afterAnalysis.records;
    const afterSummary = summaryOf(finalRecords, afterAnalysis.eligible);
    const removedDisk = removed.reduce((a, r) => a + (Number.isFinite(r.diskKiB) ? r.diskKiB : 0), 0);
    out.after = {
      measuredAt: nowIso(),
      count: finalRegistry.count,
      summary: afterSummary,
      diskKiB: diskAfter && diskAfter.ok ? diskAfter.kib : null,
      diskMeasured: Boolean(diskAfter && diskAfter.ok),
      statfs: statfsAfter,
      eligibleRemaining: afterAnalysis.eligible.length,
    };
    out.disk.afterKiB = diskAfter && diskAfter.ok ? diskAfter.kib : null;
    out.disk.reclaimedKiB =
      diskBefore && diskBefore.ok && diskAfter && diskAfter.ok ? diskBefore.kib - diskAfter.kib : null;
    out.disk.removedMeasureKiB = removed.length ? removedDisk : null;
    out.disk.removedMeasuredCount = removed.filter((r) => Number.isFinite(r.diskKiB)).length;
    out.summary = {
      beforeWorktrees: beforeCount,
      afterWorktrees: finalRegistry.count,
      removed: removed.length,
      skippedAtVerification: skipped.length,
      removeFailures: failures.length,
      preservedStateCounts: afterSummary.byState,
      preservedReasonCounts: afterSummary.reasons,
      reclaimedKiB: out.disk.reclaimedKiB,
      removedMeasureKiB: out.disk.removedMeasureKiB,
      stopReason: stopReason || 'all-eligible-processed',
    };
    if (failures.length) exitCode = 1;
  } else {
    // plan mode final numbers
    out.summary = {
      beforeWorktrees: beforeCount,
      afterWorktrees: beforeCount,
      removed: 0,
      skippedAtVerification: 0,
      removeFailures: 0,
      preservedStateCounts: beforeSummary.byState,
      preservedReasonCounts: beforeSummary.reasons,
      reclaimedKiB: 0,
      stopReason: 'plan-only',
    };
    out.after = null;
  }

  // Latency baseline: 3 warm calls each for worktree list and status.
  const latencyAfter = {};
  if (opts.mode === 'apply') {
    const latList = [];
    for (let i = 0; i < 3; i++) {
      const t = Date.now();
      runGit(['worktree', 'list', '--porcelain', '-z'], { cwd: ctx.repoRoot, timeoutMs: 180000 });
      latList.push(Date.now() - t);
    }
    const latStatus = [];
    for (let i = 0; i < 3; i++) {
      const t = Date.now();
      runGit(['status', '--porcelain=v1', '-z'], { cwd: ctx.repoRoot, timeoutMs: 60000 });
      latStatus.push(Date.now() - t);
    }
    const med = (arr) => [...arr].sort((a, b) => a - b)[Math.floor(arr.length / 2)];
    latencyAfter.worktreeListMedianMs = med(latList);
    latencyAfter.statusMainMedianMs = med(latStatus);
    latencyAfter.samples = { worktreeList: latList, statusMain: latStatus };
    out.latency = { after: latencyAfter, timings: stats.summary() };
  } else {
    const t = Date.now();
    runGit(['status', '--porcelain=v1', '-z'], { cwd: ctx.repoRoot, timeoutMs: 60000 });
    latencyAfter.statusMainMedianMs = Date.now() - t;
    out.latency = { after: latencyAfter, timings: stats.summary() };
  }

  // Active workload snapshot after: lsof/ps references and statfs availability.
  const postOpen = listAllOpenReferences(ctx.worktreesDir);
  const postArgs = listArgReferences(finalRecords.filter((r) => r.exists).map((r) => r.path));
  const collectNames = (s) => [...s].sort();
  out.activeWorkload = {
    before: {
      lsofAvailable: records0.processScan.openScan.available,
      psAvailable: records0.processScan.argScan.available,
      lsofOpenRefCount: records0.processScan.openScan.openRefs.size,
      lsofCwdRefCount: records0.processScan.openScan.cwdRefs.size,
      psArgRefCount: records0.processScan.argScan.names.size,
      openRefNames: collectNames(records0.processScan.openScan.openRefs),
      cwdRefNames: collectNames(records0.processScan.openScan.cwdRefs),
      argRefNames: collectNames(records0.processScan.argScan.names),
      statfsBefore,
    },
    after: {
      lsofAvailable: postOpen.available,
      psAvailable: postArgs.available,
      lsofOpenRefCount: postOpen.openRefs.size,
      lsofCwdRefCount: postOpen.cwdRefs.size,
      psArgRefCount: postArgs.names.size,
      openRefNames: collectNames(postOpen.openRefs),
      cwdRefNames: collectNames(postOpen.cwdRefs),
      argRefNames: collectNames(postArgs.names),
      statfsAfter,
    },
    removedPathsStillReferenced: out.removed
      ? out.removed.filter((r) => postOpen.openRefs.has(r.name) || postOpen.cwdRefs.has(r.name) || postArgs.names.has(r.name)).map((r) => r.id)
      : [],
  };

  out.finishedAt = nowIso();
  out.run.finishedAt = out.finishedAt;
  out.run.elapsedMs = Date.now() - startMs;

  if (opts.out) {
    const outPath = path.resolve(opts.out);
    out.run.outWritten = path.relative(process.cwd(), outPath) || path.basename(outPath);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    const body = JSON.stringify(out, null, 2) + '\n';
    const tmp = `${outPath}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, body);
    fs.renameSync(tmp, outPath);
  }

  if (opts.json) process.stdout.write(JSON.stringify(out, null, 2) + '\n');
  else process.stdout.write(humanReport(out, ctx) + '\n');

  return exitCode;
}

function humanReport(out, ctx) {
  const s = out.summary;
  const lines = [];
  lines.push(`Vanthor local worktree hygiene — D-06 — ${out.mode.toUpperCase()} (${out.dryRun ? 'dry run: no removal' : 'apply'})`);
  lines.push(`repo ${ctx.repoRoot.split('/').pop()} · mainRef ${out.repo.mainRef}@${shortSha(out.repo.mainHead)} · registered ${out.repo.registeredWorktrees}`);
  lines.push(`before states: ${JSON.stringify(out.before.summary.states)}`);
  lines.push(`before reasons: ${JSON.stringify(out.before.summary.reasons)}`);
  lines.push(`eligible: ${out.before.summary.eligible} · eligibleDiskKiB ${out.before.summary.eligibleDiskKiB ?? 'n/a'}`);
  if (out.mode === 'apply') {
    lines.push(
      `removed: ${out.removed.length} · skipped at re-verify: ${out.skipped.length} · failures: ${out.failures.length} · after worktrees: ${s.afterWorktrees} · reclaimedKiB ${out.disk.reclaimedKiB ?? 'n/a'}`,
    );
    for (const b of out.batches) {
      lines.push(`  batch ${b.index}: candidates ${b.candidates} removed ${b.removed} skipped ${b.skipped} failed ${b.failed} ${b.durationMs}ms`);
    }
    lines.push(`stopReason: ${out.run.stopReason}`);
  } else {
    for (const e of out.eligible.slice(0, 25)) {
      lines.push(`  eligible ${e.id} ${e.name} ${e.branch} ${shortSha(e.head)} ${e.diskKiB != null ? `${e.diskKiB} KiB` : ''}`);
    }
    if (out.eligible.length > 25) lines.push(`  ... ${out.eligible.length - 25} more (see JSON evidence)`);
  }
  lines.push(`after states: ${JSON.stringify(out.after ? out.after.summary.states : null)}`);
  if (out.latency && out.latency.after) lines.push(`latency after: ${JSON.stringify(out.latency.after)}`);
  lines.push(`artifacts: ${out.run.outWritten || '(not written; pass --out)'} · elapsed ${out.run.elapsedMs}ms`);
  lines.push(out.dryRun ? 'PLAN only. No worktree, branch or file was removed.' : 'Apply used non-forced `git worktree remove` only; no branch was deleted.');
  return lines.join('\n');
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
