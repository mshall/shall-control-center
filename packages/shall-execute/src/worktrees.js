// Safe git worktree lifecycle for isolated agent workspaces.
//
// The canonical store is the registry: `repositories.local_path` names the
// primary checkout and `worktrees` rows record isolated worktrees created for
// agents. Every git invocation is argv-only (execFile, no shell) with a
// timeout. Release is a soft state change: the row is preserved as evidence
// and a branch is deleted only when the caller explicitly asks for it.
//
// This module never merges, rebases, pushes, or touches the vendor tree; it
// only creates linked worktrees, lists them, and removes them again.

import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, realpathSync, rmSync, rmdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export class WorktreeError extends Error {
  constructor(code, message, options = {}) {
    super(message, options.cause ? { cause: options.cause } : undefined);
    this.name = 'WorktreeError';
    this.code = code;
    if (options.details !== undefined) this.details = options.details;
  }
}

export const DEFAULT_GIT_TIMEOUT_MS = 30_000;

const PROTECTED_BRANCHES = new Set(['main', 'master']);
const MODULE_SOURCE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const MAX_BRANCH_LENGTH = 160;

function defaultWorktreeRoot() {
  if (process.platform === 'darwin') {
    return join(homedir(), 'Library', 'Application Support', 'shall-control-center', 'worktrees');
  }
  if (process.platform === 'win32') {
    return join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'shall-control-center', 'worktrees');
  }
  return join(process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share'), 'shall-control-center', 'worktrees');
}

/**
 * Resolve a path that may not exist yet by canonicalising its closest existing
 * ancestor (macOS /tmp and /var are symlinks, so this matters for comparisons).
 */
function looseRealpath(target) {
  const absolute = resolve(target);
  const tail = [];
  let current = absolute;
  for (;;) {
    try {
      return resolve(realpathSync(current), ...tail.reverse());
    } catch { /* keep walking up until something exists */ }
    const parent = dirname(current);
    if (parent === current) return absolute;
    tail.push(basename(current));
    current = parent;
  }
}

function isInsideOrEqual(parent, candidate) {
  const rel = relative(parent, candidate);
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel));
}

function entryExists(target) {
  try {
    lstatSync(target);
    return true;
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return false;
    throw error;
  }
}

/** Path segment for `<worktreeRoot>/<repositoryId>/<id>`; never contains dots or separators. */
function safePathSegment(value) {
  const segment = String(value).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 80);
  return segment.length > 0 ? segment : 'repository';
}

function describeGitFailure(result) {
  const text = `${result.stderr ?? ''}\n${result.stdout ?? ''}`.trim();
  if (!text) return `git exited with status ${result.status}`;
  return text.split('\n').filter(Boolean).slice(0, 6).join(' | ');
}

/**
 * Run git with an argv array. Never uses a shell. Resolves (never rejects) on
 * a non-zero exit so callers can inspect the failure; rejects only for spawn
 * errors and timeouts.
 */
function runGit(cwd, args, { timeoutMs = DEFAULT_GIT_TIMEOUT_MS } = {}) {
  return new Promise((resolvePromise, reject) => {
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      reject(new WorktreeError('worktree/invalid-argument', 'timeoutMs must be a positive number'));
      return;
    }
    let child;
    try {
      child = execFile('git', ['-C', cwd, ...args], {
        encoding: 'utf8',
        timeout: timeoutMs,
        maxBuffer: 4 * 1024 * 1024,
        windowsHide: true,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
      }, (error, stdout, stderr) => {
        const out = typeof stdout === 'string' ? stdout : String(stdout ?? '');
        const err = typeof stderr === 'string' ? stderr : String(stderr ?? '');
        if (error && error.code === 'ENOENT' && typeof error.syscall === 'string' && error.syscall.startsWith('spawn')) {
          reject(new WorktreeError('worktree/git-unavailable', 'the git executable was not found on PATH'));
          return;
        }
        if (error && error.killed) {
          reject(new WorktreeError('worktree/git-timeout', `git ${args[0] ?? ''} timed out after ${timeoutMs}ms`, { cause: error }));
          return;
        }
        resolvePromise({
          ok: !error,
          status: error ? (typeof error.code === 'number' ? error.code : 1) : 0,
          stdout: out,
          stderr: err,
        });
      });
    } catch (error) {
      reject(new WorktreeError('worktree/git-unavailable', `could not start git: ${error.message}`, { cause: error }));
      return;
    }
    child?.on?.('error', () => { /* the execFile callback reports spawn errors */ });
  });
}

/** Validate `repositories.local_path` is the root of a real git working tree. */
async function assertGitRepositoryRoot(localPath, timeoutMs) {
  if (typeof localPath !== 'string' || !localPath.trim()) {
    throw new WorktreeError('worktree/repository-invalid', 'repository local_path is not configured');
  }
  let real;
  try {
    real = realpathSync(localPath);
  } catch {
    throw new WorktreeError('worktree/repository-missing', `repository local_path does not exist: ${localPath}`);
  }
  let stat;
  try {
    stat = statSync(real);
  } catch (error) {
    throw new WorktreeError('worktree/repository-missing', `repository local_path is not readable: ${error.message}`, { cause: error });
  }
  if (!stat.isDirectory()) {
    throw new WorktreeError('worktree/repository-not-git', `repository local_path is not a directory: ${localPath}`);
  }
  const inside = await runGit(real, ['rev-parse', '--is-inside-work-tree'], { timeoutMs });
  if (!inside.ok || inside.stdout.trim() !== 'true') {
    throw new WorktreeError('worktree/repository-not-git', `repository local_path is not a git working tree: ${localPath}`);
  }
  const top = await runGit(real, ['rev-parse', '--show-toplevel'], { timeoutMs });
  let topReal = null;
  try {
    topReal = top.ok ? realpathSync(top.stdout.trim()) : null;
  } catch { /* handled below */ }
  if (!topReal || topReal !== real) {
    throw new WorktreeError('worktree/repository-not-root', `repository local_path must be the root of its git worktree: ${localPath}`);
  }
  return real;
}

function resolveSourceRoot(sourceRoot) {
  if (sourceRoot !== undefined) {
    if (sourceRoot === null || sourceRoot === '') return null;
    if (typeof sourceRoot !== 'string') {
      throw new WorktreeError('worktree/invalid-argument', 'sourceRoot must be a path string when given');
    }
    try {
      return realpathSync(sourceRoot);
    } catch {
      throw new WorktreeError('worktree/invalid-argument', `sourceRoot does not exist: ${sourceRoot}`);
    }
  }
  const configured = process.env.SHALL_SOURCE_ROOT ?? MODULE_SOURCE_ROOT;
  try {
    return realpathSync(configured);
  } catch {
    return null;
  }
}

async function validateBranchName(repoRoot, branch, { selfDevelopment, defaultBranch, timeoutMs }) {
  if (typeof branch !== 'string' || branch.length === 0) {
    throw new WorktreeError('worktree/invalid-argument', 'branch must be a non-empty string');
  }
  if (branch.length > MAX_BRANCH_LENGTH) {
    throw new WorktreeError('worktree/branch-invalid', `branch name is too long (max ${MAX_BRANCH_LENGTH} characters)`);
  }
  if (branch !== branch.trim() || /[\s\x00-\x1f\x7f]/.test(branch)) {
    throw new WorktreeError('worktree/branch-invalid', 'branch name contains whitespace or control characters');
  }
  if (branch.startsWith('-')) {
    throw new WorktreeError('worktree/branch-invalid', 'branch name must not start with "-"');
  }
  if (branch === 'HEAD' || branch === '@' || branch.includes('@{') || branch.startsWith('refs/')) {
    throw new WorktreeError('worktree/branch-invalid', `"${branch}" is not a plain branch name`);
  }
  if (PROTECTED_BRANCHES.has(branch)) {
    throw new WorktreeError('worktree/branch-forbidden', `branch "${branch}" is forbidden for isolated worktrees; use a dedicated feature branch`);
  }
  if (selfDevelopment && defaultBranch && branch === defaultBranch) {
    throw new WorktreeError('worktree/branch-forbidden', `branch "${branch}" is the default branch of the running source checkout; use a dedicated feature branch`);
  }
  const format = await runGit(repoRoot, ['check-ref-format', '--branch', branch], { timeoutMs });
  if (!format.ok) {
    throw new WorktreeError('worktree/branch-invalid', `branch name is not a valid git ref: "${branch}"`);
  }
}

async function resolveBaseCommit(repoRoot, baseRef, timeoutMs) {
  if (typeof baseRef !== 'string' || !baseRef.trim() || baseRef.length > 200) {
    throw new WorktreeError('worktree/invalid-argument', 'baseRef must be a non-empty string (max 200 characters)');
  }
  if (baseRef.startsWith('-') || /[\s\x00-\x1f\x7f]/.test(baseRef)) {
    throw new WorktreeError('worktree/base-ref-invalid', 'baseRef must be a git commit-ish without leading "-" or whitespace');
  }
  const result = await runGit(repoRoot, ['rev-parse', '--verify', '--quiet', `${baseRef}^{commit}`], { timeoutMs });
  const sha = result.stdout.trim();
  if (!result.ok || !/^[0-9a-f]{40,64}$/i.test(sha)) {
    throw new WorktreeError('worktree/base-ref-invalid', `baseRef "${baseRef}" does not resolve to a commit in repository ${repoRoot}`);
  }
  return sha;
}

async function branchExists(repoRoot, branch, timeoutMs) {
  const result = await runGit(repoRoot, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`], { timeoutMs });
  return result.ok;
}

async function revParse(repoRoot, ref, timeoutMs) {
  const result = await runGit(repoRoot, ['rev-parse', '--verify', '--quiet', ref], { timeoutMs });
  return result.ok ? result.stdout.trim() : null;
}

/** Parse `git worktree list --porcelain` into linked-worktree entries. */
async function listRegisteredWorktrees(repoRoot, timeoutMs) {
  const result = await runGit(repoRoot, ['worktree', 'list', '--porcelain'], { timeoutMs });
  if (!result.ok) {
    throw new WorktreeError('worktree/git-failed', `git worktree list failed: ${describeGitFailure(result)}`);
  }
  const entries = [];
  let current = null;
  for (const line of result.stdout.split('\n')) {
    if (line === '') {
      if (current) { entries.push(current); current = null; }
      continue;
    }
    const space = line.indexOf(' ');
    const key = space === -1 ? line : line.slice(0, space);
    const value = space === -1 ? '' : line.slice(space + 1);
    if (key === 'worktree') {
      if (current) entries.push(current);
      current = { path: value, branch: null, head: null, detached: false, bare: false, locked: false, prunable: false };
    } else if (current && key === 'branch') current.branch = value;
    else if (current && key === 'HEAD') current.head = value;
    else if (current && key === 'detached') current.detached = true;
    else if (current && key === 'bare') current.bare = true;
    else if (current && key === 'locked') current.locked = true;
    else if (current && key === 'prunable') current.prunable = true;
  }
  if (current) entries.push(current);
  for (const entry of entries) entry.pathReal = looseRealpath(entry.path);
  return entries;
}

/** Create missing parent directories; returns the list of directories this call created (deepest first). */
function createParentDirectories(dir) {
  const created = [];
  let current = dir;
  for (;;) {
    let stat = null;
    try {
      stat = statSync(current);
    } catch (error) {
      if (error.code !== 'ENOENT') {
        throw new WorktreeError('worktree/path-create-failed', `could not inspect parent directory ${current}: ${error.message}`, { cause: error });
      }
    }
    if (stat) {
      if (!stat.isDirectory()) {
        throw new WorktreeError('worktree/path-conflict', `parent path is not a directory: ${current}`);
      }
      break;
    }
    created.push(current);
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  try {
    mkdirSync(dir, { recursive: true });
  } catch (error) {
    removeCreatedDirectories(created);
    throw new WorktreeError('worktree/path-create-failed', `could not create worktree parent directory ${dir}: ${error.message}`, { cause: error });
  }
  return created;
}

function removeCreatedDirectories(dirs) {
  for (const dir of dirs) {
    try { rmdirSync(dir); } catch { /* not empty or already gone */ }
  }
}

/**
 * Best-effort rollback of a failed `git worktree add`. Only removes the target
 * path (which did not exist before this call), parent directories this call
 * created, and a branch whose tip is still the exact base commit we passed.
 */
async function rollbackCreation(repoRoot, target, branch, baseCommit, createdDirs, timeoutMs) {
  try {
    const entries = await listRegisteredWorktrees(repoRoot, timeoutMs).catch(() => []);
    const registered = entries.findIndex((entry) => entry.pathReal === looseRealpath(target));
    if (registered > 0) {
      await runGit(repoRoot, ['worktree', 'remove', '--force', target], { timeoutMs }).catch(() => {});
    }
  } catch { /* best effort */ }
  if (entryExists(target)) {
    try { rmSync(target, { recursive: true, force: true }); } catch { /* best effort */ }
  }
  const branchTip = await revParse(repoRoot, `refs/heads/${branch}`, timeoutMs).catch(() => null);
  if (branchTip && branchTip === baseCommit) {
    // Safe attribution: the branch was verified absent beforehand and still
    // points at the commit this call passed to `worktree add -b`.
    await runGit(repoRoot, ['branch', '-D', '--', branch], { timeoutMs }).catch(() => {});
  }
  removeCreatedDirectories(createdDirs);
}

export function getWorktree(db, id) {
  if (!db || typeof db.prepare !== 'function') throw new WorktreeError('worktree/invalid-argument', 'getWorktree requires the canonical store (db)');
  if (typeof id !== 'string' || !id) throw new WorktreeError('worktree/invalid-argument', 'worktree id must be a non-empty string');
  return db.prepare('SELECT * FROM worktrees WHERE id = ?').get(id) ?? null;
}

/**
 * List worktrees, optionally filtered by repository. Rows are returned in
 * creation order and include state/path/branch/release evidence.
 */
export function listWorktrees(db, repositoryId = undefined, { state = undefined } = {}) {
  if (!db || typeof db.prepare !== 'function') throw new WorktreeError('worktree/invalid-argument', 'listWorktrees requires the canonical store (db)');
  if (repositoryId !== undefined && repositoryId !== null && (typeof repositoryId !== 'string' || !repositoryId)) {
    throw new WorktreeError('worktree/invalid-argument', 'repositoryId must be a non-empty string when given');
  }
  const where = [];
  const params = [];
  if (repositoryId) { where.push('repository_id = ?'); params.push(repositoryId); }
  if (state !== undefined && state !== null) {
    if (!['active', 'released', 'abandoned'].includes(state)) {
      throw new WorktreeError('worktree/invalid-argument', 'state must be one of active, released, abandoned');
    }
    where.push('state = ?'); params.push(state);
  }
  const sql = `SELECT * FROM worktrees${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at ASC, id ASC`;
  return db.prepare(sql).all(...params);
}

/**
 * Create an isolated linked worktree on a fresh branch and register it as an
 * active row in the canonical `worktrees` table.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {object} input
 * @param {string} input.repositoryId  repositories.id
 * @param {string} input.branch         new branch (never main/master)
 * @param {string|null} [input.agentId]
 * @param {string} [input.baseRef='HEAD'] commit-ish the new branch starts at
 * @param {string|null} [input.path] absolute path; default `<worktreeRoot>/<repositoryId>/<id>`
 * @param {string|null} [input.worktreeRoot] default `SHALL_WORKTREE_ROOT` or the app-support dir
 * @param {string|null} [input.sourceRoot] running source checkout (must not contain the worktree)
 * @param {number} [input.timeoutMs]
 * @returns {Promise<object>} the active `worktrees` row
 */
export async function createIsolatedWorktree(db, input = {}) {
  if (!db || typeof db.prepare !== 'function') {
    throw new WorktreeError('worktree/invalid-argument', 'createIsolatedWorktree requires the canonical store (db)');
  }
  const {
    repositoryId, branch, agentId = null, baseRef = 'HEAD',
    path: explicitPath = null, worktreeRoot = null, sourceRoot = undefined,
    timeoutMs = DEFAULT_GIT_TIMEOUT_MS,
  } = input ?? {};

  if (typeof repositoryId !== 'string' || !repositoryId.trim() || repositoryId.length > 120) {
    throw new WorktreeError('worktree/invalid-argument', 'repositoryId must be a non-empty string (max 120 characters)');
  }
  if (agentId !== null && (typeof agentId !== 'string' || !agentId.trim() || agentId.length > 120)) {
    throw new WorktreeError('worktree/invalid-argument', 'agentId must be a non-empty string when given');
  }

  const repository = db.prepare('SELECT * FROM repositories WHERE id = ?').get(repositoryId);
  if (!repository) throw new WorktreeError('worktree/repository-not-found', `repository not found: ${repositoryId}`);

  const repoRoot = await assertGitRepositoryRoot(repository.local_path, timeoutMs);
  const source = resolveSourceRoot(sourceRoot);
  const selfDevelopment = Boolean(source) && source === repoRoot;

  await validateBranchName(repoRoot, branch, {
    selfDevelopment, defaultBranch: repository.default_branch, timeoutMs,
  });
  const baseCommit = await resolveBaseCommit(repoRoot, baseRef, timeoutMs);

  // Duplicate attempts are rejected explicitly: same branch already active, or
  // the branch already exists in git (we never reuse/reset an existing ref).
  const active = db.prepare(
    "SELECT id, path FROM worktrees WHERE repository_id = ? AND branch = ? AND state = 'active'",
  ).get(repositoryId, branch);
  if (active) {
    throw new WorktreeError(
      'worktree/active-exists',
      `an active worktree already exists for repository ${repositoryId} on branch "${branch}" (${active.id})`,
      { details: { worktreeId: active.id, path: active.path } },
    );
  }
  if (await branchExists(repoRoot, branch, timeoutMs)) {
    throw new WorktreeError('worktree/branch-exists', `branch "${branch}" already exists; refusing to reuse or reset it`);
  }

  const id = `wt_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
  let target;
  if (explicitPath !== null && explicitPath !== undefined) {
    if (typeof explicitPath !== 'string' || !explicitPath.trim()) {
      throw new WorktreeError('worktree/invalid-argument', 'path must be a non-empty string when given');
    }
    if (!isAbsolute(explicitPath)) {
      throw new WorktreeError('worktree/invalid-path', 'an explicit worktree path must be absolute');
    }
    target = looseRealpath(explicitPath);
  } else {
    const rootInput = worktreeRoot ?? process.env.SHALL_WORKTREE_ROOT ?? defaultWorktreeRoot();
    if (typeof rootInput !== 'string' || !rootInput.trim()) {
      throw new WorktreeError('worktree/invalid-argument', 'worktreeRoot must be a non-empty path');
    }
    const root = looseRealpath(rootInput);
    target = join(root, safePathSegment(repositoryId), id);
  }

  // The worktree must live outside every source checkout, never inside it.
  for (const checkout of [repoRoot, source]) {
    if (checkout && isInsideOrEqual(checkout, target)) {
      throw new WorktreeError('worktree/path-inside-source', `worktree path must live outside the source checkout (${checkout}): ${target}`);
    }
  }
  if (entryExists(target)) {
    throw new WorktreeError('worktree/path-exists', `worktree path already exists: ${target}`);
  }
  // Released rows keep their path as evidence, so a recorded path stays
  // reserved even after release (the UNIQUE(path) constraint is intentional).
  const recordedPath = db.prepare('SELECT id, state FROM worktrees WHERE path = ?').get(target);
  if (recordedPath) {
    throw new WorktreeError('worktree/path-recorded', `path is already recorded in worktrees (${recordedPath.id}, ${recordedPath.state}): ${target}`);
  }

  const createdDirs = createParentDirectories(dirname(target));

  let added;
  try {
    added = await runGit(repoRoot, [
      'worktree', 'add', '--no-track', '-b', branch, target, baseCommit,
    ], { timeoutMs });
  } catch (error) {
    await rollbackCreation(repoRoot, target, branch, baseCommit, createdDirs, timeoutMs);
    throw error;
  }
  if (!added.ok) {
    await rollbackCreation(repoRoot, target, branch, baseCommit, createdDirs, timeoutMs);
    throw new WorktreeError(
      'worktree/git-add-failed',
      `git worktree add failed: ${describeGitFailure(added)}`,
      { details: { repositoryId, branch, path: target } },
    );
  }

  let realTarget;
  try {
    realTarget = realpathSync(target);
  } catch (error) {
    await rollbackCreation(repoRoot, target, branch, baseCommit, createdDirs, timeoutMs);
    throw new WorktreeError('worktree/git-add-failed', `git reported success but the worktree directory is missing: ${target}`, { cause: error });
  }

  try {
    db.prepare(
      "INSERT INTO worktrees (id, repository_id, path, branch, state, created_by_agent_id) VALUES (?, ?, ?, ?, 'active', ?)",
    ).run(id, repositoryId, realTarget, branch, agentId);
  } catch (error) {
    await rollbackCreation(repoRoot, target, branch, baseCommit, createdDirs, timeoutMs);
    throw new WorktreeError(
      'worktree/register-failed',
      `git worktree was created but the worktrees row could not be recorded; creation was rolled back: ${error.message}`,
      { cause: error },
    );
  }

  return getWorktree(db, id);
}

/**
 * Soft-release a worktree: inspect git status, refuse dirty worktrees unless
 * `force`, remove the linked worktree (`git worktree remove`, `--force` only
 * when explicitly requested), keep the row with state 'released' and
 * released_at, and optionally delete the branch (`git branch -d`/`-D`).
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} worktreeId
 * @param {{force?: boolean, deleteBranch?: boolean, timeoutMs?: number}} [options]
 * @returns {Promise<object>} the released (preserved) `worktrees` row
 */
export async function releaseWorktree(db, worktreeId, options = {}) {
  if (!db || typeof db.prepare !== 'function') {
    throw new WorktreeError('worktree/invalid-argument', 'releaseWorktree requires the canonical store (db)');
  }
  if (typeof worktreeId !== 'string' || !worktreeId.trim()) {
    throw new WorktreeError('worktree/invalid-argument', 'worktreeId must be a non-empty string');
  }
  const { force = false, deleteBranch = false, timeoutMs = DEFAULT_GIT_TIMEOUT_MS } = options ?? {};
  if (typeof force !== 'boolean' || typeof deleteBranch !== 'boolean') {
    throw new WorktreeError('worktree/invalid-argument', 'force and deleteBranch must be booleans');
  }

  const row = db.prepare('SELECT * FROM worktrees WHERE id = ?').get(worktreeId);
  if (!row) throw new WorktreeError('worktree/not-found', `worktree not found: ${worktreeId}`);
  const repository = db.prepare('SELECT * FROM repositories WHERE id = ?').get(row.repository_id);
  if (!repository) {
    throw new WorktreeError('worktree/repository-not-found', `repository not found for worktree ${worktreeId}: ${row.repository_id}`);
  }
  const repoRoot = await assertGitRepositoryRoot(repository.local_path, timeoutMs);
  const source = resolveSourceRoot(undefined);

  // Pre-validate branch deletion before mutating anything.
  if (deleteBranch) {
    const branch = row.branch;
    if (typeof branch !== 'string' || !branch || branch.startsWith('-') || /[\s\x00-\x1f\x7f]/.test(branch)
      || branch === 'HEAD' || branch === '@' || branch.includes('@{') || branch.startsWith('refs/')) {
      throw new WorktreeError('worktree/branch-invalid', `refusing to delete invalid branch name from worktrees row: ${JSON.stringify(branch ?? null)}`);
    }
    if (PROTECTED_BRANCHES.has(branch) || (repository.default_branch && branch === repository.default_branch)) {
      throw new WorktreeError('worktree/branch-protected', `refusing to delete protected/default branch "${branch}"`);
    }
  }

  if (row.state !== 'released') {
    const target = looseRealpath(row.path);
    if (target === repoRoot) {
      throw new WorktreeError('worktree/refuse-repository-root', 'refusing to remove the repository root');
    }
    if (source && target === source) {
      throw new WorktreeError('worktree/refuse-source-root', 'refusing to remove the running source checkout');
    }

    const entries = await listRegisteredWorktrees(repoRoot, timeoutMs);
    const index = entries.findIndex((entry) => entry.pathReal === target);
    if (index === 0) {
      throw new WorktreeError('worktree/refuse-repository-root', `refusing to remove the main worktree (repository root): ${target}`);
    }
    const targetExists = entryExists(target);
    if (index === -1) {
      if (targetExists) {
        // Never delete an arbitrary directory the store happens to point at;
        // only linked worktrees registered in git may be removed.
        throw new WorktreeError('worktree/not-registered', `path is not a linked git worktree of repository ${repository.id}; refusing to delete it: ${target}`);
      }
      // Stale row whose worktree and git metadata are already gone.
    } else {
      if (targetExists) {
        let stat;
        try { stat = statSync(target); } catch (error) {
          throw new WorktreeError('worktree/path-invalid', `could not inspect worktree path ${target}: ${error.message}`, { cause: error });
        }
        if (!stat.isDirectory()) {
          throw new WorktreeError('worktree/path-invalid', `worktree path is not a directory: ${target}`);
        }
        const status = await runGit(target, ['status', '--porcelain=v1', '--untracked-files=normal'], { timeoutMs });
        if (!status.ok) {
          throw new WorktreeError('worktree/status-failed', `could not inspect git status for ${target}: ${describeGitFailure(status)}`);
        }
        const changes = status.stdout.split('\n').filter((line) => line.length > 0);
        if (changes.length > 0 && !force) {
          throw new WorktreeError(
            'worktree/dirty',
            `worktree has ${changes.length} uncommitted or untracked change(s); commit/stash them or pass {force: true} to discard: ${changes.slice(0, 5).join(', ')}`,
            { details: { count: changes.length, changedFiles: changes.slice(0, 50) } },
          );
        }
      }
      const removeArgs = ['worktree', 'remove'];
      if (force) removeArgs.push('--force');
      removeArgs.push(target);
      const removed = await runGit(repoRoot, removeArgs, { timeoutMs });
      if (!removed.ok) {
        throw new WorktreeError('worktree/remove-failed', `git worktree remove failed: ${describeGitFailure(removed)}`);
      }
    }

    // Soft release: keep the row (evidence), only flip state and timestamp.
    db.prepare(
      "UPDATE worktrees SET state = 'released', released_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?",
    ).run(row.id);
  }

  if (deleteBranch) {
    const branch = row.branch;
    if (await branchExists(repoRoot, branch, timeoutMs)) {
      const deleted = await runGit(repoRoot, ['branch', force ? '-D' : '-d', '--', branch], { timeoutMs });
      if (!deleted.ok) {
        throw new WorktreeError(
          'worktree/branch-delete-failed',
          `worktree ${row.id} is released and its directory is removed, but branch "${branch}" was not deleted: ${describeGitFailure(deleted)}`,
          { details: { worktreeId: row.id, branch } },
        );
      }
    }
  }

  return getWorktree(db, row.id);
}
