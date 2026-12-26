// V7.1 P0-01 / P0-05 — server-side integration adapter for lifecycle candidates.
//
// This module is the ONLY place where a lifecycle candidate meets real git. It
// is deliberately local-only: real `git` binary, real disposable worktrees,
// real allowlisted test commands on the exact integrated commit, and a real
// atomic/ff update of the owner-supplied target branch ref. It never pushes,
// opens a PR, force-updates a ref or touches a dirty owner working tree.
//
// The pure deterministic queue in packages/shall-product/src/integrationQueue.js
// owns all state transitions (writer lease/ownership token, shared resources,
// rebase/merge/combined-check validation, requeue on base drift, conflicts and
// diagnostics). Its state is persisted as ONE additive workforce_settings row
// (`v7.lifecycle.integration.state`, no migration). Lifecycle run records get
// an additive `integration` binding and a terminal `delivered` status only
// after the actual target ref has been read back equal to the integrated SHA.
//
// Honest limits (also in docs/implementation/workstreams/v7-p001-integration.md):
//   - local repositories only (owner-supplied canonical absolute path); no
//     external git hosting, no fetch/push/PR, no remote credentials.
//   - the candidate is built from the lifecycle allowed workspace's CURRENT
//     uncommitted changes whose paths/SHA-256 have objective attempt evidence;
//     the workspace HEAD is the candidate's base commit. The base commit must
//     already exist in the target repository (same repository or a clone with
//     shared history) and be an ancestor of the current target branch tip.
//   - a dirty target worktree (or a dirty main worktree) is refused, never
//     cleaned. A clean worktree that checks out the target branch is advanced
//     with `git merge --ff-only`; a branch not checked out is advanced with the
//     compare-and-swap `git update-ref <ref> <new> <old>`.
//   - combined checks are the run's allowlisted acceptance-test commands plus
//     every check previously accumulated for the same target queue; there is
//     no arbitrary shell, no test runner plugin and no external CI.
//   - single-process/node synchronous operations; queue state is persisted
//     without a cross-process CAS/lockfile beyond SQLite's single connection.
//   - the workspace revision/dirty state at Run time is not snapshotted, so a
//     pre-existing non-secret dirty file reported by git is part of the
//     candidate (the lifecycle worker hashed the same changed-file list).

import { createHash, randomBytes } from 'node:crypto';
import {
  copyFileSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  INTEGRATION_QUEUE_SCHEMA, INTEGRATION_QUEUE_VERSION, IntegrationQueueError,
  createIntegrationQueueState, openIntegrationQueue, acquireWriterLease, heartbeatWriterLease,
  releaseWriterLease, expireWriterLease, enqueueCandidate, observeTargetBase, claimCandidate,
  integrateCandidate, requeueCandidate, rejectCandidate, getIntegrationQueue, getIntegrationCandidate,
  releaseCandidateResources, snapshotIntegrationQueue, integrationQueueDigest, integrationTargetKey,
  normalizeRepository, normalizeTargetBranch,
} from '../../../packages/shall-product/src/integrationQueue.js';
import { validateAllowedArgv } from '../../../packages/shall-execute/src/codingAgent.js';
import { observeArtifact, parseCommandText } from './lifecycleEvidence.js';
import {
  createLocalCIGateProvider, resolveLocalCIMergeGateMode,
} from './localCIEvidenceStore.js';
import { localCISha256 } from '../../../packages/shall-product/src/localCIEvidenceGate.js';
import { deriveLocalCIRepoId } from './localCIMergeGateIntegrator.js';
import {
  runIntegrationQueueMergeTrain,
  assertQueueWriterAuthority,
} from './integrationQueueMergeTrainAdapter.js';
import {
  V7_MERGE_TRAIN_REVIEW_SCHEMA,
  V7_MERGE_TRAIN_REVIEW_DEFAULT_TTL_MS,
  V7_MERGE_TRAIN_REVIEW_MAX_TTL_MS,
  findMergeTrainReviewAuthorization,
} from './mergeTrainProviderRuntime.js';
import {
  V7_MERGE_TRAIN_DELIVERY_EVIDENCE_SCHEMA,
  V7_MERGE_TRAIN_DELIVERY_EVIDENCE_DEFAULT_TTL_MS,
  V7_MERGE_TRAIN_DELIVERY_EVIDENCE_MAX_TTL_MS,
  V7_MERGE_TRAIN_DELIVERY_EVIDENCE_MAX_MAPPINGS,
  V7_MERGE_TRAIN_DELIVERY_SEAL_SCHEMA,
  V7_MERGE_TRAIN_DELIVERY_PENDING_SEAL_SCHEMA,
  MergeTrainDeliveryEvidenceError,
  normalizeDeliveryEvidenceSubmission,
  deliveryEvidenceAuthorizationBlockers,
  buildAttemptDeliveryEvidence,
} from './mergeTrainDeliveryEvidence.js';
import {
  buildMergeTrainMissionView,
  MERGE_TRAIN_MISSION_VIEW_SCHEMA,
  MERGE_TRAIN_MISSION_VIEW_LIMITS,
} from '../../../packages/shall-product/src/mergeTrainMissionView.js';

export const V7_INTEGRATION_STATE_SCHEMA = 'shall.v7Lifecycle.integration.state.v1';
export const V7_INTEGRATION_STATE_VERSION = 1;
export const V7_INTEGRATION_SETTINGS_KEY = 'v7.lifecycle.integration.state';
export const V7_INTEGRATION_BINDING_SCHEMA = 'shall.v7Lifecycle.integration.binding.v1';
export const V7_INTEGRATION_CHECK_PREFIX = 'criterion:';
export const V7_INTEGRATION_APPROVAL_SCHEMA = 'shall.v7Lifecycle.integration.approval.v1';

const SHA_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const GIT_TIMEOUT_MS = 120_000;
const CHECK_TIMEOUT_MS = 120_000;
const MAX_GIT_BUFFER = 32 * 1024 * 1024;
const GIT_IDENTITY = ['-c', 'user.name=Vanthor Lifecycle Integration', '-c', 'user.email=lifecycle-integration@vanthor.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null'];

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const sha256Hex = (value) => createHash('sha256').update(value).digest('hex');
const canonicalJson = (value) => {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (isRecord(value)) {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
};

export class LifecycleIntegrationError extends Error {
  constructor(code, message, status = 400, details = {}) {
    super(message);
    this.name = 'LifecycleIntegrationError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}
export function v7IntegrationErrorStatus(error) {
  return Number.isInteger(error?.status) ? error.status : 500;
}

function fromQueueError(error) {
  if (error instanceof IntegrationQueueError) {
    const prefix = `${error.code}: `;
    const message = typeof error.message === 'string' && error.message.startsWith(prefix)
      ? error.message.slice(prefix.length) : error.message;
    return new LifecycleIntegrationError(error.code, message, 409, error.details && typeof error.details === 'object' ? error.details : {});
  }
  return error;
}
function queueCall(fn) {
  try { return fn(); } catch (error) { throw fromQueueError(error); }
}

function defaultRunCommand(argv, { cwd, timeoutMs = CHECK_TIMEOUT_MS } = {}) {
  try { validateAllowedArgv(argv); } catch (error) {
    return { exitCode: 126, output: error?.message ?? 'command denied', denied: true, timedOut: false };
  }
  const env = { ...process.env, CI: '1', NPM_CONFIG_FUND: 'false', NPM_CONFIG_AUDIT: 'false' };
  // A nested `node --test` must not inherit an outer test-runner child context.
  delete env.NODE_TEST_CONTEXT;
  const started = Date.now();
  const res = spawnSync(argv[0], argv.slice(1), {
    cwd, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024, env, shell: false,
  });
  let exitCode = Number.isInteger(res.status) ? res.status : 1;
  let timedOut = false;
  if (res.error) {
    exitCode = res.error.code === 'ETIMEDOUT' ? 124 : 127;
    timedOut = res.error.code === 'ETIMEDOUT';
  }
  if (res.signal) exitCode = exitCode || 1;
  return {
    exitCode, timedOut, denied: false, durationMs: Date.now() - started,
    output: `${res.stdout ?? ''}${res.stderr ?? ''}${res.error ? `\nspawn error: ${res.error.message}` : ''}`,
  };
}

export function createV7LifecycleIntegration({
  db,
  ownerUserId = null,
  lifecycle = null,
  now = () => Date.now(),
  leaseMs = 10 * 60 * 1000,
  resolveWorkspace = null,
  runCommand = null,
  gitBinary = 'git',
  requireApproval = false,
  // W787 — governed Local CI merge gate (DEFAULT governed). The trusted
  // provider and/or evidence store are injected by createApp; compat is an
  // explicit, documented opt-out for legacy ungated-merge behaviour tests
  // (createApp option or SHALL_V7_LOCAL_CI_MERGE_GATE_MODE=compat).
  localCIMergeGateMode = undefined,
  localCIGateProvider: injectedLocalCIGateProvider = null,
  localCIEvidenceStore = null,
  // W805 — trusted SERVER-SIDE provider for the integration-queue merge train
  // runtime path. It is supplied by createApp (tests inject a deterministic
  // provider); request data can never populate or override any part of it.
  // Absent/incomplete => runLocalMergeTrain fails closed and reports the exact
  // missing producer. See runLocalMergeTrain below for the contract.
  mergeTrainProvider = null,
} = {}) {
  if (!db || typeof db.prepare !== 'function') {
    throw new LifecycleIntegrationError('integration/invalid-db', 'createV7LifecycleIntegration requires the canonical SQLite store', 500);
  }
  if (!lifecycle) throw new LifecycleIntegrationError('integration/invalid-lifecycle', 'createV7LifecycleIntegration requires the lifecycle runtime', 500);
  const effectiveLeaseMs = Number.isInteger(leaseMs) && leaseMs > 0 ? leaseMs : 10 * 60 * 1000;
  const runCommandImpl = typeof runCommand === 'function' ? runCommand : defaultRunCommand;
  const approvalRequired = requireApproval === true;
  const resolvedLocalCIGateMode = resolveLocalCIMergeGateMode(localCIMergeGateMode);
  const localCIGateProviderInstance = injectedLocalCIGateProvider
    ?? (localCIEvidenceStore ? createLocalCIGateProvider({ store: localCIEvidenceStore, mode: resolvedLocalCIGateMode }) : null);
  const selectSetting = db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?');
  const upsertSetting = db.prepare(`INSERT INTO workforce_settings (key, value_json, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`);

  const fail = (code, message, status = 400, details = {}) => { throw new LifecycleIntegrationError(code, message, status, details); };
  const clockMs = () => {
    const value = typeof now === 'function' ? now() : now;
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (value instanceof Date && Number.isFinite(value.getTime())) return value.getTime();
    if (typeof value === 'string' && value.trim()) {
      const ms = Date.parse(value);
      if (Number.isFinite(ms)) return ms;
    }
    fail('integration/invalid-clock', 'the injected clock returned an invalid time', 500);
  };
  const nowIso = () => new Date(clockMs()).toISOString();
  const requireOwner = (actor) => {
    if (!ownerUserId) fail('integration/owner-unconfigured', 'the integration runtime has no configured instance owner', 500);
    if (!actor || typeof actor.userId !== 'string' || actor.userId !== ownerUserId) {
      fail('integration/owner-required', 'only the authenticated instance owner may enqueue or integrate lifecycle candidates', 403);
    }
  };

  // ---- persistent integration doc (queue state + bindings) -----------------
  const freshDoc = () => ({
    schema: V7_INTEGRATION_STATE_SCHEMA, version: V7_INTEGRATION_STATE_VERSION,
    queue: createIntegrationQueueState(), bindings: {}, targetChecks: {}, updatedAt: null,
  });
  const loadDoc = () => {
    let row;
    try { row = selectSetting.get(V7_INTEGRATION_SETTINGS_KEY) ?? null; }
    catch (error) { fail('integration/state-unreadable', `integration state is unreadable: ${error?.message ?? error}`, 503); }
    if (!row) return freshDoc();
    let doc;
    try { doc = JSON.parse(row.value_json); }
    catch { fail('integration/state-corrupt', 'persisted integration state is not valid JSON', 503); }
    if (!isRecord(doc) || doc.schema !== V7_INTEGRATION_STATE_SCHEMA || doc.version !== V7_INTEGRATION_STATE_VERSION
      || !isRecord(doc.queue) || doc.queue.schema !== INTEGRATION_QUEUE_SCHEMA || doc.queue.version !== INTEGRATION_QUEUE_VERSION
      || !isRecord(doc.queue.queues) || !isRecord(doc.bindings) || !isRecord(doc.targetChecks)) {
      fail('integration/state-corrupt', 'persisted integration state has an unsupported shape', 503);
    }
    return doc;
  };
  const saveDoc = (doc) => {
    doc.updatedAt = nowIso();
    upsertSetting.run(V7_INTEGRATION_SETTINGS_KEY, JSON.stringify(doc), doc.updatedAt);
    return doc;
  };

  // ---- git helpers (read-only on the owner tree) ---------------------------
  const gitTry = (cwd, args, { timeoutMs = GIT_TIMEOUT_MS, env } = {}) => spawnSync(gitBinary, ['-C', cwd, ...args], {
    encoding: 'utf8', timeout: timeoutMs, maxBuffer: MAX_GIT_BUFFER,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...(env ?? {}) }, shell: false,
  });
  const gitOut = (cwd, args) => {
    const res = gitTry(cwd, args);
    if (res.error || res.status !== 0) {
      fail('integration/git-failed', `git ${args.slice(0, 4).join(' ')} failed: ${String(res.stderr ?? res.error?.message ?? '').trim().slice(0, 300)}`, 500, {
        gitArgs: args.slice(0, 4), exitCode: res.status ?? null,
      });
    }
    return String(res.stdout ?? '').trim();
  };
  const gitOk = (cwd, args) => {
    const res = gitTry(cwd, args);
    return !res.error && res.status === 0;
  };
  const gitBlob = (cwd, spec) => {
    const res = spawnSync(gitBinary, ['-C', cwd, 'show', spec], { timeout: GIT_TIMEOUT_MS, maxBuffer: MAX_GIT_BUFFER });
    if (res.error || res.status !== 0) return null;
    return res.stdout;
  };
  const readTargetRef = (repoRoot, targetBranch) => {
    const res = gitTry(repoRoot, ['rev-parse', '--verify', '--quiet', `refs/heads/${targetBranch}^{commit}`]);
    if (res.error || res.status !== 0) return null;
    const sha = String(res.stdout ?? '').trim().toLowerCase();
    return SHA_RE.test(sha) ? sha : null;
  };
  const isAncestor = (repoRoot, ancestor, descendant) => gitOk(repoRoot, ['merge-base', '--is-ancestor', ancestor, descendant]);
  const commitExists = (repoRoot, sha) => gitOk(repoRoot, ['cat-file', '-e', `${sha}^{commit}`]);

  const parseWorktreeList = (text) => {
    const blocks = String(text ?? '').split(/\n\s*\n/).map((block) => block.trim()).filter(Boolean);
    return blocks.map((block) => {
      const entry = { path: null, head: null, branch: null, bare: false, detached: false };
      for (const line of block.split('\n')) {
        if (line.startsWith('worktree ')) entry.path = line.slice('worktree '.length).trim();
        else if (line.startsWith('HEAD ')) entry.head = line.slice('HEAD '.length).trim();
        else if (line.startsWith('branch ')) entry.branch = line.slice('branch '.length).trim();
        else if (line === 'bare') entry.bare = true;
        else if (line === 'detached') entry.detached = true;
      }
      return entry.path ? entry : null;
    }).filter(Boolean);
  };
  const listWorktrees = (repoRoot) => parseWorktreeList(gitOut(repoRoot, ['worktree', 'list', '--porcelain']));
  const samePath = (a, b) => {
    if (!a || !b) return false;
    try { return realpathSync(a) === realpathSync(b); } catch { return resolve(a) === resolve(b); }
  };
  const statusPorcelain = (dir) => {
    const res = gitTry(dir, ['status', '--porcelain=v1', '--untracked-files=all']);
    if (res.error || res.status !== 0) return null;
    return String(res.stdout ?? '');
  };

  /**
   * Refuse to integrate when the target checkout is dirty. Never runs clean,
   * checkout, reset or anything that could rewrite owner files.
   */
  const assertTargetSafe = ({ repoRoot, targetBranch, workspaceDir }) => {
    const refFull = `refs/heads/${targetBranch}`;
    const worktrees = listWorktrees(repoRoot);
    if (worktrees.length === 0) fail('integration/target-repo-invalid', `no git worktree found in ${repoRoot}`, 409);
    const main = worktrees[0];
    for (const wt of worktrees) {
      const dirtyText = statusPorcelain(wt.path);
      const dirty = dirtyText === null || dirtyText.length > 0;
      if (!dirty) continue;
      const isWorkspace = workspaceDir ? samePath(wt.path, workspaceDir) : false;
      if (wt.branch === refFull) {
        fail('integration/target-worktree-dirty',
          `the worktree that checks out target branch ${targetBranch} has uncommitted changes; refusing to touch it`, 409,
          { worktree: wt.path });
      }
      if (!isWorkspace && samePath(wt.path, main.path)) {
        fail('integration/target-repo-dirty',
          'the target repository main worktree has uncommitted changes; refusing to touch it', 409, { worktree: wt.path });
      }
    }
    return worktrees;
  };

  const updateTargetRef = ({ repoRoot, targetBranch, expectedBase, integratedSha }) => {
    const refFull = `refs/heads/${targetBranch}`;
    const checkedOut = listWorktrees(repoRoot).find((wt) => wt.branch === refFull) ?? null;
    if (checkedOut) {
      // Clean checkout of the target branch: a real fast-forward merge updates
      // the branch ref and that worktree together (git refuses non-ff).
      const res = gitTry(checkedOut.path, ['merge', '--ff-only', '--quiet', integratedSha]);
      if (res.error || res.status !== 0) {
        return { ok: false, via: 'ff-merge', detail: String(res.stderr ?? res.error?.message ?? '').trim().slice(0, 300) };
      }
    } else {
      // Atomic compare-and-swap of the branch ref only.
      const res = gitTry(repoRoot, ['update-ref', refFull, integratedSha, expectedBase]);
      if (res.error || res.status !== 0) {
        return { ok: false, via: 'update-ref', detail: String(res.stderr ?? res.error?.message ?? '').trim().slice(0, 300) };
      }
    }
    const actual = readTargetRef(repoRoot, targetBranch);
    return { ok: actual === integratedSha, via: checkedOut ? 'ff-merge' : 'update-ref', actual };
  };

  // ---- lifecycle workspace + candidate snapshot ----------------------------
  const resolveWorkspaceDir = (run, { repositoryRoot }) => {
    if (typeof resolveWorkspace !== 'function') fail('integration/workspace-resolver-missing', 'no lifecycle workspace resolver is configured', 500);
    let resolved;
    try { resolved = resolveWorkspace(run); }
    catch (error) {
      if (error instanceof LifecycleIntegrationError) throw error;
      fail('integration/workspace-unavailable', `the lifecycle allowed workspace could not be resolved: ${error?.message ?? error}`, 409, { code: error?.code ?? null });
    }
    const directory = resolved?.directory;
    if (typeof directory !== 'string' || !directory) fail('integration/workspace-unavailable', 'the lifecycle workspace resolver returned no directory', 409);
    let real;
    try { real = realpathSync(directory); } catch { fail('integration/workspace-missing', 'the lifecycle workspace directory is missing', 409); }
    if (!statSync(real).isDirectory()) fail('integration/workspace-missing', 'the lifecycle workspace is not a directory', 409);
    let top;
    try { top = realpathSync(gitOut(real, ['rev-parse', '--show-toplevel'])); }
    catch { fail('integration/workspace-not-git', 'the lifecycle workspace is not a git worktree', 409); }
    if (top !== real) fail('integration/workspace-not-root', 'the lifecycle workspace directory is not the git worktree root', 409);
    return { ...resolved, directory: real };
  };

  const parsePorcelainZ = (raw) => {
    const parts = String(raw).split('\0');
    const entries = [];
    let index = 0;
    while (index < parts.length) {
      const record = parts[index];
      if (!record) { index += 1; continue; }
      const xy = record.slice(0, 2);
      const path = record.slice(3);
      if (xy[0] === 'R' || xy[0] === 'C') {
        entries.push({ xy, path, from: parts[index + 1] || null });
        index += 2;
      } else {
        entries.push({ xy, path, from: null });
        index += 1;
      }
    }
    return entries;
  };

  /**
   * Verify the objective artifact evidence of the latest attempt against the
   * actual lifecycle workspace bytes and git status. Fail closed on any
   * non-secret changed file that was not part of that evidence.
   */
  const collectCandidateBundle = (run, workspaceDir) => {
    const artifacts = new Map();
    for (const task of Array.isArray(run.tasks) ? run.tasks : []) {
      const state = task.attemptArtifacts;
      if (!isRecord(state) || !Array.isArray(state.artifacts) || state.artifacts.length === 0) {
        fail('integration/no-candidate-artifacts', `task ${task.id} has no objective file-hash evidence for its latest attempt`, 409, { taskId: task.id });
      }
      if (state.planRevision !== run.planRevision || state.attempt !== task.attempt) {
        fail('integration/stale-artifacts', `task ${task.id} artifact evidence does not belong to the current plan revision/attempt`, 409, {
          taskId: task.id, expected: { planRevision: run.planRevision, attempt: task.attempt }, recorded: { planRevision: state.planRevision, attempt: state.attempt },
        });
      }
      for (const artifact of state.artifacts) {
        if (!isRecord(artifact) || typeof artifact.name !== 'string' || !artifact.name || typeof artifact.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(artifact.sha256)) {
          fail('integration/invalid-artifact-evidence', `task ${task.id} carries an invalid artifact evidence entry`, 409);
        }
        // Tasks run sequentially in the same workspace: a later task may
        // legitimately modify the same file again, so the LAST recorded task
        // evidence for a path is the reviewed final state that is verified
        // against the current workspace bytes below.
        artifacts.set(artifact.name, artifact.sha256);
      }
    }
    if (artifacts.size === 0) fail('integration/no-candidate-artifacts', 'the lifecycle run has no objective artifact evidence to build a candidate from', 409);

    const bundle = [];
    for (const [name, sha256] of [...artifacts.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))) {
      const observed = observeArtifact(workspaceDir, name);
      if (!observed.sha256) {
        fail('integration/artifact-unavailable', `workspace artifact ${name} cannot be observed (${observed.skipped})`, 409, { name, reason: observed.skipped });
      }
      if (observed.sha256 !== sha256) {
        fail('integration/artifact-mismatch', `workspace artifact ${name} no longer matches the reviewed attempt evidence`, 409, {
          name, expectedSha256: sha256, observedSha256: observed.sha256,
        });
      }
      bundle.push({ name: observed.name, sha256: observed.sha256, bytes: observed.bytes });
    }

    // Any other current non-secret change means the workspace drifted from what
    // the independent review observed. Secret-like paths/content are skipped by
    // the same objective evidence filters and never enter the candidate.
    // NOTE: keep raw stdout: `gitOut` trims, and porcelain's XY field may start with a space.
    const statusRes = gitTry(workspaceDir, ['status', '--porcelain=v1', '-z', '--untracked-files=all']);
    if (statusRes.error || statusRes.status !== 0) fail('integration/git-failed', 'could not read the lifecycle workspace git status', 500);
    const status = String(statusRes.stdout ?? '');
    const entries = parsePorcelainZ(status);
    const deletions = [];
    const byName = new Map(bundle.map((a) => [a.name, a]));
    for (const entry of entries) {
      const listed = [entry.path, ...(entry.from ? [entry.from] : [])].filter(Boolean);
      for (const rawPath of listed) {
        const deleted = entry.xy.includes('D') || (entry.from && rawPath === entry.from && (entry.xy[0] === 'R' || entry.xy[0] === 'C'));
        if (deleted) {
          if (byName.has(rawPath)) fail('integration/workspace-drift', `workspace artifact ${rawPath} was deleted after its evidence was recorded`, 409, { path: rawPath });
          deletions.push(rawPath);
          continue;
        }
        const observed = observeArtifact(workspaceDir, rawPath);
        if (observed.sha256) {
          const known = byName.get(observed.name);
          if (!known) {
            fail('integration/workspace-drift', `the workspace contains a changed file not covered by the reviewed attempt evidence: ${observed.name}`, 409, { path: observed.name });
          }
          if (known.sha256 !== observed.sha256) {
            fail('integration/artifact-mismatch', `workspace artifact ${observed.name} changed after its evidence was recorded`, 409, { name: observed.name });
          }
          continue;
        }
        // Not hashable evidence: only deliberate secret-like exclusions are allowed.
        if (observed.skipped === 'secret-content' || observed.skipped === 'protected'
          || observed.skipped === 'not-regular-file' || observed.skipped === 'path-escape') continue;
        fail('integration/workspace-drift', `the workspace contains an unexpected change (${observed.skipped}): ${rawPath}`, 409, { path: rawPath, reason: observed.skipped });
      }
    }
    return { bundle, deletions };
  };

  /**
   * Build a real candidate commit from verified artifact bytes inside a
   * disposable detached worktree of the TARGET repository. The owner target
   * worktree is never checked out or modified.
   */
  const buildCandidateCommit = ({ repoRoot, workspaceDir, run, bundle, deletions }) => {
    const baseSha = gitOut(workspaceDir, ['rev-parse', 'HEAD']).toLowerCase();
    if (!SHA_RE.test(baseSha)) fail('integration/base-invalid', 'the lifecycle workspace has no valid HEAD commit', 409);
    if (!commitExists(repoRoot, baseSha)) {
      fail('integration/base-unknown-in-target', 'the lifecycle workspace base commit does not exist in the target repository (same repository or a clone with shared history is required)', 409, { baseSha });
    }
    const root = mkdtempSync(join(tmpdir(), 'shall-lc-candidate-'));
    const worktreeDir = join(root, 'wt');
    try {
      const added = gitTry(repoRoot, ['worktree', 'add', '--detach', '--quiet', worktreeDir, baseSha]);
      if (added.error || added.status !== 0) fail('integration/candidate-worktree-failed', `git worktree add failed: ${String(added.stderr ?? added.error?.message ?? '').trim().slice(0, 300)}`, 500);
      if (gitOut(worktreeDir, ['rev-parse', 'HEAD']).toLowerCase() !== baseSha) fail('integration/candidate-base-mismatch', 'the candidate worktree was not created at the workspace base commit', 500);
      for (const artifact of bundle) {
        const source = resolve(workspaceDir, artifact.name);
        const destination = resolve(worktreeDir, artifact.name);
        const rel = relative(worktreeDir, destination);
        if (!rel || rel.startsWith('..') || isAbsolute(rel)) fail('integration/artifact-path-escape', `artifact path escapes the candidate workspace: ${artifact.name}`, 409);
        mkdirSync(dirname(destination), { recursive: true });
        copyFileSync(source, destination);
        const copied = observeArtifact(worktreeDir, artifact.name);
        if (copied.sha256 !== artifact.sha256) fail('integration/copy-verification-failed', `copied artifact ${artifact.name} does not match the reviewed hash`, 500);
      }
      for (const deletion of deletions) {
        const destination = resolve(worktreeDir, deletion);
        const rel = relative(worktreeDir, destination);
        if (!rel || rel.startsWith('..') || isAbsolute(rel)) fail('integration/deletion-path-escape', `deletion path escapes the candidate workspace: ${deletion}`, 409);
        try { if (existsSync(destination)) rmSync(destination, { force: true }); } catch { /* staged below */ }
      }
      gitOut(worktreeDir, ['add', '-A', '--', '.']);
      if (gitOk(worktreeDir, ['diff', '--cached', '--quiet'])) {
        fail('integration/no-candidate-diff', 'the verified lifecycle artifacts produce no change against the workspace base commit', 409, { baseSha });
      }
      const message = `lifecycle candidate ${run.runId}: ${String(run.title ?? '').slice(0, 120)}`.trim();
      const committed = gitTry(worktreeDir, [...GIT_IDENTITY, 'commit', '--quiet', '--no-verify', '-m', message]);
      if (committed.error || committed.status !== 0) fail('integration/candidate-commit-failed', `git commit failed: ${String(committed.stderr ?? committed.error?.message ?? '').trim().slice(0, 300)}`, 500);
      const candidateSha = gitOut(worktreeDir, ['rev-parse', 'HEAD']).toLowerCase();
      if (!SHA_RE.test(candidateSha) || candidateSha === baseSha) fail('integration/candidate-commit-invalid', 'the candidate commit id is invalid', 500);
      const parents = gitOut(worktreeDir, ['rev-list', '--parents', '-n', '1', candidateSha]).split(/\s+/).slice(1);
      if (parents.length !== 1 || parents[0].toLowerCase() !== baseSha) fail('integration/candidate-parent-mismatch', 'the candidate commit must have the workspace HEAD as its exact base parent', 500);
      const changedFiles = gitOut(worktreeDir, ['diff', '--name-only', '-z', baseSha, candidateSha]).split('\0').filter(Boolean).sort();
      if (changedFiles.length === 0) fail('integration/no-candidate-diff', 'the candidate commit changes no files', 409);
      for (const artifact of bundle) {
        if (!changedFiles.includes(artifact.name)) fail('integration/artifact-not-in-candidate', `candidate commit does not contain artifact ${artifact.name}`, 500);
      }
      const candidateRef = `refs/shall-lifecycle/candidates/${run.runId}`;
      const refRes = gitTry(repoRoot, ['update-ref', candidateRef, candidateSha]);
      if (refRes.error || refRes.status !== 0) fail('integration/candidate-ref-failed', 'could not keep the candidate commit reachable', 500);
      return { baseSha, candidateSha, changedFiles, candidateRef };
    } finally {
      try { gitTry(repoRoot, ['worktree', 'remove', '--force', worktreeDir]); } catch { /* best effort */ }
      try { rmSync(root, { recursive: true, force: true }); } catch { /* best effort */ }
    }
  };

  const verifyCandidateBundleInRepo = (repoRoot, candidateSha, binding, changedFiles, baseSha) => {
    if (!commitExists(repoRoot, candidateSha)) fail('integration/candidate-missing', 'the recorded candidate commit is missing from the target repository', 409, { candidateSha });
    for (const artifact of binding.bundle ?? []) {
      const blob = gitBlob(repoRoot, `${candidateSha}:${artifact.name}`);
      if (!blob) fail('integration/candidate-artifact-missing', `candidate commit ${candidateSha} does not contain ${artifact.name}`, 409, { name: artifact.name });
      if (sha256Hex(blob) !== artifact.sha256) {
        fail('integration/candidate-artifact-mismatch', `candidate commit content for ${artifact.name} does not match the reviewed SHA-256`, 409, { name: artifact.name });
      }
    }
    if (Array.isArray(changedFiles)) {
      const actual = gitOut(repoRoot, ['diff', '--name-only', '-z', baseSha ?? binding.baseSha, candidateSha]).split('\0').filter(Boolean).sort();
      if (actual.length !== changedFiles.length || actual.some((name, i) => name !== changedFiles[i])) {
        fail('integration/candidate-files-mismatch', 'candidate commit changed files differ from the recorded queue candidate', 409, { actual, recorded: changedFiles });
      }
    }
  };

  // ---- combined checks -----------------------------------------------------
  const deriveRunChecks = (run) => {
    const checks = [];
    const seen = new Set();
    for (const task of Array.isArray(run.tasks) ? run.tasks : []) {
      for (const criterion of Array.isArray(task.acceptanceCriteria) ? task.acceptanceCriteria : []) {
        const verification = criterion?.verification;
        if (!verification || verification.type !== 'test') continue;
        const command = typeof verification.command === 'string' ? verification.command.trim() : '';
        if (!command) {
          fail('integration/check-command-missing', `test criterion ${criterion.id} has no runnable command; combined checks cannot be attested`, 409, { taskId: task.id, criterionId: criterion.id });
        }
        const argv = parseCommandText(command);
        if (!argv) fail('integration/check-command-invalid', `test criterion ${criterion.id} has an invalid command`, 409, { taskId: task.id, criterionId: criterion.id });
        try { validateAllowedArgv(argv); } catch (error) {
          fail('integration/check-command-invalid', `test criterion ${criterion.id} command is not allowlisted: ${error?.message ?? error}`, 409, { taskId: task.id, criterionId: criterion.id });
        }
        const name = `${V7_INTEGRATION_CHECK_PREFIX}${run.runId}:${task.id}:${criterion.id}`;
        if (seen.has(name)) continue;
        seen.add(name);
        checks.push({
          name, argv: argv.map(String), command,
          expectExitCode: Number.isInteger(verification.expectExitCode) ? verification.expectExitCode : 0,
        });
      }
    }
    if (checks.length === 0) {
      fail('integration/no-runnable-check', 'the lifecycle run declares no runnable test criterion command for a combined integration check', 409);
    }
    checks.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    return checks;
  };
  const mergeChecks = (...lists) => {
    const map = new Map();
    for (const list of lists) {
      for (const item of Array.isArray(list) ? list : []) {
        if (!isRecord(item) || typeof item.name !== 'string' || !Array.isArray(item.argv)) continue;
        map.set(item.name, {
          name: item.name, argv: item.argv.map(String), command: typeof item.command === 'string' ? item.command : item.argv.join(' '),
          expectExitCode: Number.isInteger(item.expectExitCode) ? item.expectExitCode : 0,
        });
      }
    }
    return [...map.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  };

  // ---- injected git operations for the pure queue --------------------------
  const createGitOperations = ({ repoRoot, checks, workspaces }) => {
    const byName = new Map(checks.map((check) => [check.name, check]));
    return {
      createWorkspace(input) {
        const root = mkdtempSync(join(tmpdir(), 'shall-integration-ws-'));
        const dir = join(root, 'wt');
        const added = gitTry(repoRoot, ['worktree', 'add', '--detach', '--quiet', dir, input.baseSha]);
        if (added.error || added.status !== 0) {
          try { rmSync(root, { recursive: true, force: true }); } catch { /* best effort */ }
          throw new Error(`git worktree add failed: ${String(added.stderr ?? added.error?.message ?? '').trim().slice(0, 300)}`);
        }
        const head = gitOut(dir, ['rev-parse', 'HEAD']).toLowerCase();
        const dirty = statusPorcelain(dir);
        if (head !== input.baseSha || (dirty !== null && dirty.length > 0)) {
          try { gitTry(repoRoot, ['worktree', 'remove', '--force', dir]); } catch { /* best effort */ }
          try { rmSync(root, { recursive: true, force: true }); } catch { /* best effort */ }
          throw new Error('disposable integration workspace did not start at the exact clean base commit');
        }
        workspaces.set(dir, { dir, root, repoRoot, baseSha: input.baseSha, candidateSha: input.candidateSha, attempt: input.attempt, token: input.token, writerId: input.writerId, candidateId: input.candidateId });
        return { workspaceId: dir, disposable: true, baseSha: head, candidateSha: input.candidateSha };
      },
      rebaseCandidate(input) {
        const ws = workspaces.get(input.workspaceId);
        if (!ws) throw new Error('unknown disposable integration workspace');
        ws.candidateSha = input.candidateSha;
        if (gitOut(ws.dir, ['rev-parse', 'HEAD']).toLowerCase() !== input.ontoBaseSha) {
          throw new Error('disposable workspace is not at the exact rebase base');
        }
        if (!commitExists(repoRoot, input.candidateSha)) throw new Error('candidate commit is missing from the target repository');
        const picked = gitTry(ws.dir, [...GIT_IDENTITY, 'cherry-pick', '--no-edit', input.candidateSha]);
        if (picked.error || picked.status !== 0) {
          let conflicts = [];
          try {
            const raw = gitOut(ws.dir, ['diff', '--name-only', '--diff-filter=U', '-z']);
            conflicts = raw.split('\0').filter(Boolean).sort().map((path) => ({ path, kind: 'conflict', message: 'rebase conflict' }));
          } catch { /* no index info */ }
          gitTry(ws.dir, ['cherry-pick', '--abort']);
          // Leave the disposable workspace; the pure core disposes it.
          if (conflicts.length === 0) conflicts = [{ path: null, kind: 'conflict', message: String(picked.stderr ?? picked.error?.message ?? 'rebase conflict').trim().slice(0, 300) }];
          return { ok: false, conflicts };
        }
        const newSha = gitOut(ws.dir, ['rev-parse', 'HEAD']).toLowerCase();
        const parents = gitOut(ws.dir, ['rev-list', '--parents', '-n', '1', newSha]).split(/\s+/).slice(1);
        if (parents.length !== 1 || parents[0].toLowerCase() !== input.ontoBaseSha) {
          throw new Error('rebased candidate is not parented on the exact base commit');
        }
        ws.candidateSha = newSha;
        ws.baseSha = input.ontoBaseSha;
        return { ok: true, candidateSha: newSha, baseSha: input.ontoBaseSha };
      },
      mergeCandidate(input) {
        const ws = workspaces.get(input.workspaceId);
        if (!ws) throw new Error('unknown disposable integration workspace');
        const headNow = gitOut(ws.dir, ['rev-parse', 'HEAD']).toLowerCase();
        const dirty = statusPorcelain(ws.dir);
        if (dirty !== null && dirty.length > 0) throw new Error('disposable workspace is not clean before merge');
        if (!commitExists(repoRoot, input.candidateSha)) throw new Error('candidate commit is missing from the target repository');
        if (headNow === input.candidateSha) {
          // The preceding real rebase already produced exactly this candidate
          // commit on top of the current base: the merge is its fast-forward.
          if (!isAncestor(repoRoot, input.baseSha, headNow)) throw new Error('rebased candidate does not descend from the exact merge base');
          return { ok: true, integratedSha: headNow, baseSha: input.baseSha };
        }
        if (headNow !== input.baseSha) throw new Error('disposable workspace is not at the exact merge base');
        let merged;
        if (isAncestor(repoRoot, input.baseSha, input.candidateSha)) {
          merged = gitTry(ws.dir, ['merge', '--ff-only', '--quiet', input.candidateSha]);
        } else {
          merged = gitTry(ws.dir, [...GIT_IDENTITY, 'merge', '--no-ff', '--no-edit', input.candidateSha]);
        }
        if (merged.error || merged.status !== 0) {
          let conflicts = [];
          try {
            const raw = gitOut(ws.dir, ['diff', '--name-only', '--diff-filter=U', '-z']);
            conflicts = raw.split('\0').filter(Boolean).sort().map((path) => ({ path, kind: 'conflict', message: 'merge conflict' }));
          } catch { /* none */ }
          gitTry(ws.dir, ['merge', '--abort']);
          if (conflicts.length === 0) conflicts = [{ path: null, kind: 'conflict', message: String(merged.stderr ?? merged.error?.message ?? 'merge conflict').trim().slice(0, 300) }];
          return { ok: false, conflicts };
        }
        const integratedSha = gitOut(ws.dir, ['rev-parse', 'HEAD']).toLowerCase();
        const after = statusPorcelain(ws.dir);
        if (after !== null && after.length > 0) throw new Error('disposable workspace is not clean after merge');
        if (!isAncestor(repoRoot, input.candidateSha, integratedSha)) throw new Error('integrated commit does not contain the candidate');
        return { ok: true, integratedSha, baseSha: input.baseSha };
      },
      runCombinedChecks(input) {
        const ws = workspaces.get(input.workspaceId);
        if (!ws) throw new Error('unknown disposable integration workspace');
        const head = gitOut(ws.dir, ['rev-parse', 'HEAD']).toLowerCase();
        if (head !== input.integratedSha) throw new Error('combined checks are not running on the exact integrated commit');
        if (!isAncestor(repoRoot, input.baseSha, head)) throw new Error('integrated commit does not descend from the verified base');
        if (!isAncestor(repoRoot, input.candidateSha, head)) throw new Error('integrated commit does not contain the candidate commit');
        const checks = [];
        const diagnostics = [];
        let passed = true;
        for (const name of [...(input.requiredChecks ?? [])].sort()) {
          const def = byName.get(name);
          if (!def) {
            passed = false;
            checks.push({ name, passed: false, message: 'no runnable command is registered for this required check' });
            diagnostics.push({ name, code: 'check-command-unknown' });
            continue;
          }
          let result;
          try {
            result = runCommandImpl(def.argv, { cwd: ws.dir, timeoutMs: CHECK_TIMEOUT_MS });
          } catch (error) {
            // Let an unexpected runner failure propagate: the pure queue leaves
            // the persisted integrating claim intact for a same-token retry.
            throw new Error(`combined check ${name} could not be started: ${error?.message ?? error}`);
          }
          result = result && typeof result.then === 'function' ? null : result;
          if (!result || !Number.isInteger(result.exitCode)) throw new Error(`combined check ${name} returned no integer exit code`);
          const expected = def.expectExitCode;
          const checkPassed = result.exitCode === expected && result.timedOut !== true && result.denied !== true;
          if (!checkPassed) passed = false;
          const outputText = typeof result.output === 'string' ? result.output : '';
          const outputSha256 = sha256Hex(Buffer.from(outputText, 'utf8'));
          const excerpt = outputText.replace(/[^\x20-\x7e\n\t]/g, '').replace(/\s+/g, ' ').trim().slice(-300);
          const message = checkPassed
            ? `exit ${result.exitCode} (output sha256 ${outputSha256})`
            : `exit ${result.exitCode}, expected ${expected} (output sha256 ${outputSha256})${excerpt ? ` · ${excerpt}` : ''}`;
          checks.push({ name, passed: checkPassed, message });
          diagnostics.push({
            name, argv: def.argv, exitCode: result.exitCode, expectedExitCode: expected,
            passed: checkPassed, timedOut: result.timedOut === true, denied: result.denied === true,
            outputSha256, durationMs: Number.isInteger(result.durationMs) ? result.durationMs : null,
          });
        }
        return {
          candidateSha: input.candidateSha, baseSha: input.baseSha, integratedSha: head,
          passed, checks, diagnostics,
        };
      },
      disposeWorkspace(input) {
        const ws = workspaces.get(input.workspaceId);
        if (!ws) return { disposed: !existsSync(input.workspaceId) };
        const removed = gitTry(repoRoot, ['worktree', 'remove', '--force', ws.dir]);
        try { rmSync(ws.root, { recursive: true, force: true }); } catch { /* best effort */ }
        workspaces.delete(input.workspaceId);
        return { disposed: !existsSync(ws.dir) };
      },
    };
  };

  // ---- approval / audit helpers --------------------------------------------
  // The integration doc is additive JSON in the existing workforce_settings
  // row. `approvals` holds single-use owner approvals bound to one immutable
  // integration digest; `audit` is the correlation-carrying record of the
  // approval and release decisions that are not queue state transitions.
  const appendIntegrationAudit = (doc, entry) => {
    if (!Array.isArray(doc.audit)) doc.audit = [];
    const record = { seq: doc.audit.length + 1, at: nowIso(), ...entry };
    doc.audit.push(record);
    if (doc.audit.length > 2000) doc.audit.splice(0, doc.audit.length - 2000);
    return record;
  };
  const approvalChecksFor = (doc, binding, target) => mergeChecks(
    doc.targetChecks?.[integrationTargetKey(target)] ?? [], binding.checks ?? [],
  );
  const approvalDigestInput = ({ runId, binding, candidate, queue, checks }) => ({
    schema: V7_INTEGRATION_APPROVAL_SCHEMA,
    runId,
    candidateId: candidate.id,
    candidateSha: candidate.candidateSha,
    candidateBaseSha: candidate.baseSha,
    targetBaseSha: queue.baseSha,
    repository: binding.repository,
    targetBranch: binding.targetBranch,
    changedFiles: [...(candidate.changedFiles ?? [])].sort(),
    requiredChecks: [...(checks ?? [])].map((check) => ({
      name: check.name,
      argv: [...check.argv].map(String),
      expectExitCode: Number.isInteger(check.expectExitCode) ? check.expectExitCode : 0,
    })).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)),
    bundle: (binding.bundle ?? []).map((artifact) => ({ name: artifact.name, sha256: artifact.sha256 }))
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)),
  });
  const computeApprovalDigest = (input) => `sha256:${sha256Hex(canonicalJson(approvalDigestInput(input)))}`;
  const latestApprovalFor = (doc, runId) => {
    if (!isRecord(doc.approvals)) return null;
    const rows = Object.values(doc.approvals).filter((entry) => isRecord(entry) && entry.runId === runId);
    if (rows.length === 0) return null;
    rows.sort((a, b) => (a.issuedAt < b.issuedAt ? -1 : a.issuedAt > b.issuedAt ? 1 : 0));
    return rows[rows.length - 1];
  };

  // ---- views ---------------------------------------------------------------
  const buildStatus = (runId, run, doc) => {
    const binding = doc.bindings[runId] ?? null;
    const queueDigest = integrationQueueDigest(doc.queue);
    const audit = (Array.isArray(doc.audit) ? doc.audit : []).filter((entry) => entry?.runId === runId).slice(-100);
    if (!binding) {
      return {
        schema: V7_INTEGRATION_STATE_SCHEMA, runId, status: run.status, revision: run.revision,
        integration: run.integration ?? null, binding: null, candidate: null, queue: null, lease: null,
        events: [], delivery: run.delivery ?? null,
        queueDigest,
        approvalDigest: null, approval: null, approvalRequired: approvalRequired, audit,
        localCIMergeGateMode: resolvedLocalCIGateMode,
      };
    }
    const target = { repository: binding.repository, targetBranch: binding.targetBranch };
    const queue = getIntegrationQueue(doc.queue, target);
    const candidate = queue ? getIntegrationCandidate(doc.queue, { ...target, candidateId: binding.candidateId }) : null;
    const currentChecks = approvalChecksFor(doc, binding, target);
    const approvalDigest = queue && candidate
      ? computeApprovalDigest({ runId, binding, candidate, queue, checks: currentChecks }) : null;
    return {
      schema: V7_INTEGRATION_STATE_SCHEMA, runId, status: run.status, revision: run.revision,
      integration: run.integration ?? null, delivery: run.delivery ?? null,
      binding: { ...binding, bundle: binding.bundle?.map((a) => ({ name: a.name, sha256: a.sha256, bytes: a.bytes ?? null })) ?? [] },
      candidate,
      queue: queue ? {
        key: queue.key, target: queue.target, baseSha: queue.baseSha, baseGeneration: queue.baseGeneration,
        seq: queue.seq, nextOwnershipToken: queue.nextOwnershipToken, candidateOrder: [...queue.candidateOrder],
        writerLease: queue.writerLease,
      } : null,
      lease: queue?.writerLease ?? null,
      events: queue ? queue.events.slice(-200) : [],
      queueDigest,
      approvalDigest,
      approval: latestApprovalFor(doc, runId),
      approvalRequired: approvalRequired,
      audit,
      checks: Array.isArray(binding.checks) ? binding.checks.map((c) => ({ name: c.name, argv: c.argv, expectExitCode: c.expectExitCode })) : [],
      localCIMergeGateMode: resolvedLocalCIGateMode,
    };
  };
  const status = (runId, { actor } = {}) => {
    if (actor !== undefined && actor !== null && actor.userId !== ownerUserId) fail('integration/owner-required', 'only the authenticated instance owner may read integration status', 403);
    const run = lifecycle.getRun(runId);
    const doc = loadDoc();
    return buildStatus(runId, run, doc);
  };

  // ---- enqueue -------------------------------------------------------------
  const enqueue = (runId, body, { actor } = {}) => {
    requireOwner(actor);
    if (!isRecord(body)) fail('integration/invalid-body', 'a JSON object body is required', 400);
    const allowed = ['repository', 'targetBranch', 'writerId', 'leaseMs', 'resourceKeys', 'resources'];
    for (const key of Object.keys(body)) if (!allowed.includes(key)) fail('integration/invalid-body-field', `unsupported field: ${key}`, 400);
    if (typeof body.repository !== 'string' || !body.repository.trim()) fail('integration/repository-required', 'repository (local absolute path) is required', 400);
    if (typeof body.targetBranch !== 'string' || !body.targetBranch.trim()) fail('integration/target-branch-required', 'targetBranch is required', 400);
    if (body.writerId !== undefined && (typeof body.writerId !== 'string' || !body.writerId.trim() || body.writerId.length > 200)) fail('integration/invalid-writer-id', 'writerId must be a non-empty string of at most 200 characters', 400);
    if (body.leaseMs !== undefined && (!Number.isInteger(body.leaseMs) || body.leaseMs <= 0 || body.leaseMs > 24 * 60 * 60 * 1000)) fail('integration/invalid-lease', 'leaseMs must be a positive integer no larger than 24h', 400);
    if (body.resourceKeys !== undefined && !Array.isArray(body.resourceKeys)) fail('integration/invalid-resource-keys', 'resourceKeys must be an array', 400);
    if (body.resources !== undefined && !Array.isArray(body.resources)) fail('integration/invalid-resources', 'resources must be an array', 400);

    let repoRoot;
    try { repoRoot = realpathSync(body.repository); } catch { fail('integration/repository-missing', 'the target repository path does not exist', 400); }
    if (!statSync(repoRoot).isDirectory()) fail('integration/repository-invalid', 'the target repository path is not a directory', 400);
    const topTry = gitTry(repoRoot, ['rev-parse', '--show-toplevel']);
    if (topTry.error || topTry.status !== 0) fail('integration/repository-invalid', 'the target repository path is not a git repository', 400);
    const topReal = realpathSync(String(topTry.stdout).trim());
    if (topReal !== repoRoot) fail('integration/repository-not-root', 'the target repository path must be the git worktree root', 400);
    let canonicalRepository;
    let targetBranch;
    try { canonicalRepository = normalizeRepository(repoRoot); targetBranch = normalizeTargetBranch(body.targetBranch); }
    catch (error) { throw fromQueueError(error); }

    const run = lifecycle.getRun(runId);
    const doc = loadDoc();
    const existing = doc.bindings[runId];
    if (existing) {
      if (existing.repository === canonicalRepository && existing.targetBranch === targetBranch) {
        return { ...buildStatus(runId, run, doc), idempotent: true, ownershipToken: existing.ownershipToken, writerId: existing.writerId };
      }
      fail('integration/already-enqueued', 'this lifecycle run already has an integration candidate bound to a different target', 409, {
        repository: existing.repository, targetBranch: existing.targetBranch,
      });
    }
    if (run.integration) fail('integration/state-inconsistent', 'the lifecycle run records an integration binding the queue state does not know', 503);
    if (run.stop) fail('integration/run-stopped', 'a stopped lifecycle run cannot be enqueued for integration', 409);
    if (run.status !== 'ready_for_integration') fail('integration/run-not-ready', `the lifecycle run must be ready_for_integration (current: ${run.status})`, 409, { status: run.status });

    const checks = deriveRunChecks(run);
    const workspace = resolveWorkspaceDir(run, { repositoryRoot: repoRoot });
    assertTargetSafe({ repoRoot, targetBranch, workspaceDir: workspace.directory });
    const tip = readTargetRef(repoRoot, targetBranch);
    if (!tip) fail('integration/target-branch-missing', `target branch ${targetBranch} does not exist in ${repoRoot}`, 409, { targetBranch });

    const collections = collectCandidateBundle(run, workspace.directory);
    const built = buildCandidateCommit({ repoRoot, workspaceDir: workspace.directory, run, bundle: collections.bundle, deletions: collections.deletions });
    if (!isAncestor(repoRoot, built.baseSha, tip)) {
      fail('integration/base-not-ancestor', 'the lifecycle workspace base commit is not an ancestor of the target branch tip (the target diverged or was rewritten)', 409, { baseSha: built.baseSha, targetBranch, targetTip: tip });
    }

    const at = clockMs();
    const writerId = typeof body.writerId === 'string' && body.writerId.trim() ? body.writerId.trim() : `owner:${actor.userId}`;
    const requestedLeaseMs = Number.isInteger(body.leaseMs) ? body.leaseMs : effectiveLeaseMs;
    let state = doc.queue;
    let acquiredToken;
    let lease;
    try {
      const opened = queueCall(() => openIntegrationQueue(state, { repository: canonicalRepository, targetBranch, now: at }));
      state = opened.state;
      const acquired = queueCall(() => acquireWriterLease(state, { repository: canonicalRepository, targetBranch, writerId, now: at, leaseMs: requestedLeaseMs }));
      state = acquired.state;
      acquiredToken = acquired.ownershipToken;
      lease = acquired.lease;
      const enqueued = queueCall(() => enqueueCandidate(state, {
        repository: canonicalRepository, targetBranch, candidateSha: built.candidateSha, baseSha: built.baseSha,
        changedFiles: built.changedFiles, ...(body.resourceKeys !== undefined ? { resourceKeys: body.resourceKeys } : {}),
        ...(body.resources !== undefined ? { resources: body.resources } : {}),
        author: { id: actor.userId, name: null }, title: run.title, now: at,
      }));
      state = enqueued.state;
      const candidateId = enqueued.candidateId;
      // The observed target tip may already be ahead of the workspace base:
      // record that drift so the pure queue requeues (needsRebase) the candidate.
      let queue = getIntegrationQueue(state, { repository: canonicalRepository, targetBranch });
      if (tip !== queue.baseSha) {
        const observed = queueCall(() => observeTargetBase(state, {
          repository: canonicalRepository, targetBranch, baseSha: tip, now: at, source: 'enqueue-observed-tip',
        }));
        state = observed.state;
        queue = getIntegrationQueue(state, { repository: canonicalRepository, targetBranch });
      }
      const candidate = getIntegrationCandidate(state, { repository: canonicalRepository, targetBranch, candidateId });
      doc.queue = state;
      doc.bindings[runId] = {
        schema: V7_INTEGRATION_BINDING_SCHEMA, runId, correlationId: run.correlationId,
        repository: canonicalRepository, repositoryRoot: repoRoot, targetBranch,
        candidateId, submittedSha: built.candidateSha, candidateSha: candidate.candidateSha, baseSha: built.baseSha,
        workspaceBaseSha: built.baseSha, candidateRef: built.candidateRef,
        changedFiles: built.changedFiles, resourceKeys: candidate.resourceKeys,
        bundle: collections.bundle,
        writerId, ownershipToken: acquiredToken, leaseMs: requestedLeaseMs, leaseExpiresAt: queue.writerLease?.expiresAt ?? null,
        enqueuedAt: nowIso(), checks,
        requiredChecks: checks.map((c) => c.name),
        title: run.title,
      };
      doc.targetChecks = isRecord(doc.targetChecks) ? doc.targetChecks : {};
      saveDoc(doc);
      lifecycle.recordIntegrationEnqueued(runId, {
        actor,
        binding: {
          candidateId, candidateSha: candidate.candidateSha, baseSha: built.baseSha,
          submittedSha: built.candidateSha, changedFiles: built.changedFiles, resourceKeys: candidate.resourceKeys,
          repository: canonicalRepository, targetBranch, workspaceBaseSha: built.baseSha,
          writerId, ownershipToken: acquiredToken, leaseMs: requestedLeaseMs, leaseExpiresAt: queue.writerLease?.expiresAt ?? null,
          candidateRef: built.candidateRef, checks: checks.map((c) => c.name), bundle: collections.bundle,
        },
      });
      const freshRun = lifecycle.getRun(runId);
      return { ...buildStatus(runId, freshRun, loadDoc()), idempotent: false, ownershipToken: acquiredToken, writerId };
    } catch (error) {
      // Do not leave a half-persisted queue/binding on failure.
      if (error instanceof IntegrationQueueError) throw fromQueueError(error);
      throw error;
    }
  };

  // ---- integrate -----------------------------------------------------------
  const persistOutcomeEvent = (runId, run, actor, type, data) => {
    try { lifecycle.recordIntegrationAttempt(runId, { actor, type, data }); }
    catch { /* audit event failure must not mask the integration outcome already persisted */ }
    return lifecycle.getRun(runId);
  };

  // ---- W787 governed Local CI merge-gate binding ---------------------------
  // The trusted provider is injected by createApp (or built from the injected
  // durable evidence store). This adapter only maps TRUSTED server-side facts
  // (live git commit/tree/target tip, queue candidate/author, lifecycle review
  // receipt, the verified session actor and the current owner policy) into the
  // pure w781 gate. Request bodies never supply any of these values.
  //
  // Binding: evidence is bound to the EXACT integrated commit and its git tree
  // (`integratedSha^{tree}`), the live target tip and the queue base. In the
  // normal lifecycle flow the candidate is fast-forward (integratedSha ===
  // candidateSha); a non-fast-forward merge commit would need evidence bound to
  // that exact merge commit tree and is rejected otherwise (fail closed).
  //
  // Config / lockfile binding: the lifecycle candidate has no repo-specific
  // package-lock parsing, so the deterministic trusted bindings are the
  // combined-check command contract (`lifecycle:checks`) and the full git tree
  // hash (`git:tree`). Both change when the check definitions or the committed
  // tree change, invalidating old evidence.
  const buildLocalCIGateReviews = (run, commitSha) => {
    const reviews = [];
    const lastResult = isRecord(run?.reviewState) ? run.reviewState.lastResult : null;
    if (isRecord(run?.review) && typeof run.review.identity === 'string' && run.review.identity.trim()
      && isRecord(lastResult) && lastResult.verdict === 'pass'
      && run.reviewState.needsRereview !== true
      && typeof lastResult.at === 'string' && Number.isFinite(Date.parse(lastResult.at))) {
      // The lifecycle independent review receipt reviewed the exact reviewed
      // artifact hashes from which this candidate commit was built (verified
      // byte-for-byte by collectCandidateBundle/verifyCandidateBundleInRepo).
      reviews.push({
        reviewerId: run.review.identity,
        ...(typeof run.review.role === 'string' && run.review.role ? { role: run.review.role } : {}),
        commitSha,
        state: 'approved',
        at: lastResult.at,
      });
    }
    return reviews;
  };

  const evaluateLocalCIGateForIntegration = ({
    gateInput, runId, run, candidate, binding, combinedChecks, actor,
  }) => {
    const reject = (code, message) => Object.freeze({
      allowed: false,
      code,
      findingCodes: [code],
      findings: Object.freeze([Object.freeze({ code, message })]),
      bindingDigest: null,
    });
    try {
      if (!localCIGateProviderInstance || typeof localCIGateProviderInstance.evaluate !== 'function') {
        return reject('local_ci_merge_gate/unavailable', 'no trusted Local CI gate provider is configured; the governed gate fails closed');
      }
      const repoRoot = binding.repositoryRoot;
      const integratedSha = gateInput.integratedSha;
      const treeHash = gitOut(repoRoot, ['rev-parse', `${integratedSha}^{tree}`]).toLowerCase();
      if (!SHA_RE.test(treeHash)) return reject('local_ci_merge_gate/context_unavailable', 'the integrated commit tree could not be read');
      const targetTipSha = readTargetRef(repoRoot, binding.targetBranch);
      let repoId;
      try { repoId = deriveLocalCIRepoId({ repoRoot, commitSha: integratedSha, gitBinary }); }
      catch { return reject('local_ci_merge_gate/context_unavailable', 'the repository identity could not be derived'); }
      const canonicalChecks = (Array.isArray(combinedChecks) ? combinedChecks : [])
        .map((check) => ({
          name: check.name,
          argv: Array.isArray(check.argv) ? check.argv.map(String) : [],
          expectExitCode: Number.isInteger(check.expectExitCode) ? check.expectExitCode : 0,
        }))
        .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      const candidateContext = {
        candidateId: binding.candidateId,
        taskId: binding.candidateId,
        repoId,
        branch: binding.targetBranch,
        commitSha: integratedSha,
        treeHash,
        baseSha: gateInput.baseSha,
        targetTipSha: targetTipSha ?? null,
        mergeTrainId: null,
        configHashes: { 'lifecycle:checks': localCISha256(canonicalChecks) },
        lockfileHashes: { 'git:tree': treeHash },
        runtimeVersions: { node: process.version },
        toolchainVersions: {},
      };
      let policy = null;
      try {
        policy = typeof localCIGateProviderInstance.getPolicy === 'function'
          ? localCIGateProviderInstance.getPolicy() : null;
      } catch { policy = null; } // the provider reports local_ci_policy/corrupt itself
      const authorization = policy ? {
        authorizationId: `lifecycle-owner-merge:${runId}:${binding.candidateId}:${gateInput.attempt}`,
        actorId: actor.userId,
        role: 'owner',
        commitSha: integratedSha,
        baseSha: gateInput.baseSha,
        policyId: policy.policyId,
        policyVersion: policy.version,
        issuedAt: gateInput.now,
      } : undefined;
      const ownershipClaim = {
        ownerId: isRecord(candidate.author) ? candidate.author.id ?? null : null,
        taskId: candidate.id,
        branch: binding.targetBranch,
        status: 'active',
      };
      const blockingFindings = (Array.isArray(run?.findings) ? run.findings : [])
        .filter((finding) => isRecord(finding) && finding.stale !== true && finding.status === 'open')
        .slice(0, 50)
        .map((finding) => ({ code: 'lifecycle/open_finding', id: typeof finding.id === 'string' ? finding.id.slice(0, 120) : null }));
      const requirements = {
        reviews: buildLocalCIGateReviews(run, integratedSha),
        ownership: [ownershipClaim],
        ...(authorization ? { authorization } : {}),
        blockingFindings,
      };
      return localCIGateProviderInstance.evaluate({
        candidate: candidateContext,
        requirements,
        now: gateInput.now,
        runId,
        attempt: gateInput.attempt,
      });
    } catch (error) {
      return reject('local_ci_merge_gate/context_unavailable', 'the Local CI gate context could not be built from trusted state');
    }
  };

  const integrate = (runId, body, { actor } = {}) => {
    requireOwner(actor);
    if (!isRecord(body)) fail('integration/invalid-body', 'a JSON object body is required', 400);
    const allowed = ['writerId', 'token', 'approvalId'];
    for (const key of Object.keys(body)) if (!allowed.includes(key)) fail('integration/invalid-body-field', `unsupported field: ${key}`, 400);
    if (typeof body.writerId !== 'string' || !body.writerId.trim()) fail('integration/writer-required', 'writerId is required', 400);
    if (!Number.isSafeInteger(body.token) || body.token < 1) fail('integration/token-required', 'a positive integer ownership token is required', 400);
    if (body.approvalId !== undefined && (typeof body.approvalId !== 'string' || !body.approvalId.trim() || body.approvalId.length > 200)) {
      fail('integration/invalid-approval-id', 'approvalId must be a non-empty string of at most 200 characters', 400);
    }
    const writerId = body.writerId.trim();
    const token = body.token;
    const approvalId = typeof body.approvalId === 'string' ? body.approvalId.trim() : null;
    const run = lifecycle.getRun(runId);
    const doc = loadDoc();
    const binding = doc.bindings[runId] ?? null;
    if (!binding) fail('integration/not-enqueued', 'this lifecycle run has no enqueued integration candidate', 409);
    if (run.integration?.candidateId !== binding.candidateId) fail('integration/state-inconsistent', 'the lifecycle run and queue binding disagree on the candidate', 503);
    const target = { repository: binding.repository, targetBranch: binding.targetBranch };
    const repoRoot = binding.repositoryRoot;
    let state = doc.queue;
    let candidate = getIntegrationCandidate(state, { ...target, candidateId: binding.candidateId });
    if (!candidate) fail('integration/candidate-missing', 'the enqueued candidate is missing from the persisted queue', 409);

    // Idempotent replay: the candidate was already integrated and the actual
    // target ref still equals its integrated commit. Reconcile delivery if a
    // crash happened between persisting the integrated queue state and marking
    // the lifecycle run delivered. No new workspace/check/commit is created.
    if (candidate.status === 'integrated') {
      const integratedSha = candidate.integrated?.integratedSha ?? null;
      const actual = readTargetRef(repoRoot, binding.targetBranch);
      if (!integratedSha || actual !== integratedSha) {
        fail('integration/integrated-ref-mismatch', 'the candidate is recorded integrated but the actual target ref does not equal the integrated commit', 409, {
          integratedSha, actualRefSha: actual ?? null,
        });
      }
      let freshRun = run;
      if (run.status !== 'delivered') {
        freshRun = lifecycle.recordIntegrationDelivered(runId, {
          actor,
          delivery: {
            integratedSha, verifiedRefSha: actual, repository: binding.repository, targetBranch: binding.targetBranch,
            candidateId: binding.candidateId, checks: candidate.integrated.checks ?? candidate.validation?.checks ?? [],
            baseSha: candidate.integrated.baseSha ?? null,
          },
        });
      }
      const freshDoc = loadDoc();
      return {
        ...buildStatus(runId, freshRun, freshDoc), integrationStatus: 'integrated', idempotent: true,
        outcome: { status: 'integrated', candidateId: binding.candidateId, candidateSha: candidate.candidateSha, integratedSha, checks: candidate.integrated.checks ?? [] },
        integratedSha, verifiedRefSha: actual, workspaceDisposed: true,
      };
    }
    if (run.stop) fail('integration/run-stopped', 'a stopped lifecycle run cannot be integrated', 409);
    if (run.status !== 'ready_for_integration') fail('integration/run-not-ready', `the lifecycle run must be ready_for_integration (current: ${run.status})`, 409, { status: run.status });

    const queue = getIntegrationQueue(state, target);
    if (!queue) fail('integration/queue-missing', 'the persisted target queue is missing', 503);
    const lease = queue.writerLease;
    if (!lease || lease.token !== token || lease.writerId !== writerId) {
      fail('integration_queue/stale_writer', 'the writer ownership token is not the current lease holder for this target branch', 409, {
        currentToken: lease?.token ?? null, currentWriterId: lease?.writerId ?? null,
      });
    }
    const at = clockMs();
    if (at >= Date.parse(lease.expiresAt)) {
      const expired = queueCall(() => expireWriterLease(state, { ...target, now: at }));
      doc.queue = expired.state;
      saveDoc(doc);
      persistOutcomeEvent(runId, run, actor, 'integration_requeued', {
        candidateId: binding.candidateId, code: 'integration_queue/lease_expired', reason: 'writer-lease-expired',
      });
      fail('integration_queue/lease_expired', 'the writer lease has expired; acquire/claim a fresh ownership token', 409, { expiredAt: lease.expiresAt });
    }

    const workspace = resolveWorkspaceDir(run, { repositoryRoot: repoRoot });
    assertTargetSafe({ repoRoot, targetBranch: binding.targetBranch, workspaceDir: workspace.directory });

    // Base drift observed at the live target ref: record it, requeue, and let
    // the next owner integrate call rebase + re-run combined checks.
    const actualTip = readTargetRef(repoRoot, binding.targetBranch);
    if (!actualTip) fail('integration/target-branch-missing', `target branch ${binding.targetBranch} does not exist`, 409);
    if (actualTip !== queue.baseSha) {
      if (!isAncestor(repoRoot, queue.baseSha, actualTip)) {
        fail('integration/target-ref-diverged', 'the target branch tip moved to a non-descendant commit (rewritten history); refusing to rewind the queue base', 409, {
          queueBaseSha: queue.baseSha, targetRefSha: actualTip,
        });
      }
      const observed = queueCall(() => observeTargetBase(state, {
        repository: binding.repository, targetBranch: binding.targetBranch, baseSha: actualTip, now: at, source: 'integrate-observed-tip',
      }));
      doc.queue = observed.state;
      saveDoc(doc);
      const freshRun = persistOutcomeEvent(runId, run, actor, 'integration_requeued', {
        candidateId: binding.candidateId, reason: 'base_drift', code: 'integration/base-drift', previousBaseSha: queue.baseSha, baseSha: actualTip,
      });
      const freshDoc = loadDoc();
      return {
        ...buildStatus(runId, freshRun, freshDoc), integrationStatus: 'requeued', idempotent: false,
        outcome: { status: 'requeued', kind: 'base_drift', candidateId: binding.candidateId, previousBaseSha: queue.baseSha, baseSha: actualTip, requeued: observed.requeued },
      };
    }

    // Fresh candidate check after possible prior requeues.
    candidate = getIntegrationCandidate(state, { ...target, candidateId: binding.candidateId });
    if (candidate.status === 'conflict' || candidate.status === 'rejected') {
      fail('integration/candidate-blocked', `candidate ${candidate.id} is ${candidate.status}; resolve the conflict/reject and requeue it first`, 409, { status: candidate.status, conflict: candidate.conflict ?? null });
    }
    if (candidate.status !== 'queued' && candidate.status !== 'integrating') {
      fail('integration/candidate-not-claimable', `candidate ${candidate.id} is ${candidate.status}`, 409, { status: candidate.status });
    }
    verifyCandidateBundleInRepo(repoRoot, candidate.candidateSha, binding, candidate.changedFiles, candidate.baseSha);

    const combinedChecks = mergeChecks(doc.targetChecks?.[integrationTargetKey(target)] ?? [], binding.checks ?? []);
    if (combinedChecks.length === 0) fail('integration/no-runnable-check', 'no combined check is available for this target', 409);
    const requiredChecks = combinedChecks.map((c) => c.name);
    const workspaces = new Map();
    const operations = createGitOperations({ repoRoot, checks: combinedChecks, workspaces });

    // Integration-specific owner approval: validated against the EXACT
    // candidate/base/changed-files/checks digest immediately before claim/ref
    // update, and consumed in the same persisted write as the candidate claim
    // (before any real git operation). `requireApproval` is opt-in.
    const approvalDigest = computeApprovalDigest({ runId, binding, candidate, queue, checks: combinedChecks });
    const approvals = isRecord(doc.approvals) ? doc.approvals : {};
    const storedApproval = approvalId ? (approvals[approvalId] ?? null) : null;
    const resumeBinding = isRecord(binding.approval) ? binding.approval : null;
    const resumingApprovedClaim = candidate.status === 'integrating'
      && isRecord(resumeBinding) && isRecord(storedApproval)
      && resumeBinding.approvalId === approvalId
      && storedApproval.consumedAt
      && candidate.activeAttempt?.token === token && candidate.activeAttempt?.writerId === writerId
      && queue.writerLease?.candidateId === binding.candidateId
      && storedApproval.digest === approvalDigest;
    let approvalToConsume = null;
    if (approvalId) {
      if (!isRecord(storedApproval)) fail('integration/approval-not-found', 'no integration approval with this id exists', 409, { approvalId });
      if (storedApproval.runId !== runId || storedApproval.candidateId !== binding.candidateId) {
        fail('integration/approval-wrong-scope', 'the integration approval is bound to a different run or candidate', 409, { approvalId });
      }
      if (storedApproval.consumedAt) {
        if (!resumingApprovedClaim) {
          fail('integration/approval-consumed', 'this owner approval was already consumed; a new approval is required', 409, {
            approvalId, consumedAt: storedApproval.consumedAt,
          });
        }
      } else if (storedApproval.supersededAt) {
        fail('integration/approval-superseded', 'this owner approval was superseded by a newer approval', 409, {
          approvalId, supersededAt: storedApproval.supersededAt,
        });
      } else {
        if (at >= Date.parse(storedApproval.expiresAt)) {
          fail('integration/approval-expired', 'this owner approval has expired', 409, { approvalId, expiresAt: storedApproval.expiresAt });
        }
        if (storedApproval.digest !== approvalDigest) {
          fail('integration/approval-stale', 'the approval digest no longer matches the candidate, base, changed files and required checks', 409, {
            approvalId, approvedDigest: storedApproval.digest, digest: approvalDigest,
          });
        }
        approvalToConsume = storedApproval;
      }
    } else if (approvalRequired) {
      if (!resumingApprovedClaim) {
        fail('integration/approval-required', 'an unexpired owner approval bound to the exact integration digest is required', 409, {
          digest: approvalDigest,
        });
      }
    }

    // Single-writer claim is persisted BEFORE any real git side effect, so a
    // crash leaves an integrating candidate with the same token to resume.
    // A shared-resource conflict is not an error: the pure queue turns it into
    // a durable blocked diagnostic (candidate_conflict) with owner choices.
    let resourceConflict = false;
    if (candidate.status === 'queued') {
      let claimed = null;
      try {
        claimed = queueCall(() => claimCandidate(state, {
          repository: binding.repository, targetBranch: binding.targetBranch, writerId, token, candidateId: binding.candidateId, now: at,
        }));
      } catch (error) {
        if (error instanceof LifecycleIntegrationError && error.code === 'integration_queue/resource_conflict') resourceConflict = true;
        else throw error;
      }
      if (!resourceConflict) {
        state = claimed.state;
        doc.queue = state;
        let approvalAudit = null;
        if (approvalToConsume) {
          const consumedAt = nowIso();
          approvalToConsume.consumedAt = consumedAt;
          approvalToConsume.consumedBy = actor.userId;
          if (!isRecord(doc.approvals)) doc.approvals = {};
          doc.approvals[approvalToConsume.approvalId] = approvalToConsume;
          doc.bindings[runId] = {
            ...binding,
            approval: {
              approvalId: approvalToConsume.approvalId, digest: approvalToConsume.digest,
              issuedAt: approvalToConsume.issuedAt, expiresAt: approvalToConsume.expiresAt, consumedAt,
            },
          };
          approvalAudit = appendIntegrationAudit(doc, {
            type: 'integration_approval_consumed', runId,
            correlationId: approvalToConsume.correlationId ?? run.correlationId ?? null,
            candidateId: binding.candidateId, approvalId: approvalToConsume.approvalId,
            digest: approvalToConsume.digest, consumedAt, actorUserId: actor.userId,
          });
        }
        saveDoc(doc);
        persistOutcomeEvent(runId, run, actor, 'integration_integrating', {
          candidateId: binding.candidateId, attempt: claimed.claim.attempt, baseSha: queue.baseSha, candidateSha: candidate.candidateSha,
          writerId, token,
          ...(approvalAudit ? { approval: { approvalId: approvalAudit.approvalId, digest: approvalAudit.digest } } : {}),
        });
      }
    } else if (!candidate.activeAttempt || candidate.activeAttempt.token !== token || candidate.activeAttempt.writerId !== writerId
      || queue.writerLease?.candidateId !== binding.candidateId) {
      fail('integration/candidate-already-claimed', 'the candidate is integrating under a different writer/token', 409);
    }
    candidate = getIntegrationCandidate(state, { ...target, candidateId: binding.candidateId });

    // W787: governed Local CI merge gate. The callback runs inside the pure
    // queue AFTER combined checks pass and BEFORE the candidate is marked
    // integrated / before any target ref can be updated. Compat mode passes no
    // callback at all (explicit, documented legacy opt-out).
    const mergeGateCallback = resolvedLocalCIGateMode === 'governed'
      ? (gateInput) => evaluateLocalCIGateForIntegration({
        gateInput, runId, run, candidate, binding, combinedChecks, actor,
      })
      : null;
    let result;
    try {
      result = queueCall(() => integrateCandidate({
        state, repository: binding.repository, targetBranch: binding.targetBranch,
        writerId, token, candidateId: binding.candidateId, now: clockMs(), operations, requiredChecks,
        ...(mergeGateCallback ? { mergeGate: mergeGateCallback } : {}),
      }));
    } catch (error) {
      // The persisted state is the integrating claim from just above (no
      // half-applied pure state is saved). A same-token retry resumes it.
      throw error;
    }
    const outcome = result.outcome;
    const candidateAfter = result.candidate ?? null;

    // W787 — the governed Local CI merge gate rejected this attempt after the
    // combined checks. The target ref was NOT touched and the in-memory
    // `result.state` (a blocked clone) is deliberately NOT persisted: we
    // persist a requeue from the pre-integrateCandidate persisted claim `state`
    // so the candidate is isolated on the queue and the owner can produce fresh
    // evidence for the exact commit/tree and retry. Only sanitised codes/digests
    // are recorded — never evidence bodies or check messages.
    if (outcome?.status === 'blocked' && outcome?.kind === 'local_ci_merge_gate_rejected') {
      const diagnostic = isRecord(outcome.diagnostic) ? outcome.diagnostic : {};
      const gateSummary = isRecord(diagnostic.mergeGate) ? diagnostic.mergeGate : {};
      const gateCode = typeof gateSummary.code === 'string' ? gateSummary.code.slice(0, 200) : 'local_ci_merge_gate/rejected';
      const findingCodes = (Array.isArray(gateSummary.findingCodes) ? gateSummary.findingCodes : [])
        .filter((code) => typeof code === 'string').slice(0, 100);
      const bindingDigest = typeof gateSummary.bindingDigest === 'string' ? gateSummary.bindingDigest : null;
      const gateRejection = {
        allowed: false, code: gateCode, findingCodes, bindingDigest,
      };
      const previousBaseSha = queue.baseSha;
      let requeued;
      try {
        requeued = queueCall(() => requeueCandidate(state, {
          repository: binding.repository, targetBranch: binding.targetBranch,
          candidateId: binding.candidateId, now: clockMs(), reason: 'local-ci-merge-gate-rejected',
        }));
      } catch (error) {
        throw error;
      }
      doc.queue = requeued.state;
      // If the live target moved since the queue base was observed, record that
      // drift from the requeued state too (the next integrate must rebase and
      // produce fresh evidence for the new candidate commit).
      const liveAfterGate = readTargetRef(repoRoot, binding.targetBranch);
      if (liveAfterGate && liveAfterGate !== previousBaseSha && isAncestor(repoRoot, previousBaseSha, liveAfterGate)) {
        const observed = queueCall(() => observeTargetBase(doc.queue, {
          repository: binding.repository, targetBranch: binding.targetBranch,
          baseSha: liveAfterGate, now: clockMs(), source: 'local-ci-gate-rejected-observed-tip',
        }));
        doc.queue = observed.state;
      }
      appendIntegrationAudit(doc, {
        type: 'local_ci_merge_gate_rejected', runId,
        correlationId: isRecord(binding) ? binding.correlationId ?? run.correlationId ?? null : run.correlationId ?? null,
        candidateId: binding.candidateId,
        candidateSha: candidate.candidateSha,
        baseSha: previousBaseSha,
        integratedSha: typeof diagnostic.integratedSha === 'string' ? diagnostic.integratedSha : null,
        code: gateCode, findingCodes, bindingDigest,
        actorUserId: actor.userId,
      });
      saveDoc(doc);
      const freshRun = persistOutcomeEvent(runId, run, actor, 'integration_blocked', {
        candidateId: binding.candidateId,
        candidateSha: candidateAfter?.candidateSha ?? candidate.candidateSha,
        baseSha: previousBaseSha,
        integratedSha: diagnostic.integratedSha ?? null,
        code: 'local_ci_merge_gate_rejected',
        message: 'Local CI merge gate rejected the candidate; the target ref was not updated',
        mergeGate: gateRejection,
      });
      const freshDoc = loadDoc();
      const freshCandidate = getIntegrationCandidate(freshDoc.queue, {
        repository: binding.repository, targetBranch: binding.targetBranch, candidateId: binding.candidateId,
      });
      return {
        ...buildStatus(runId, freshRun, freshDoc), integrationStatus: 'blocked', idempotent: false,
        outcome: {
          status: 'blocked', kind: 'local_ci_merge_gate_rejected', code: 'local_ci_merge_gate_rejected',
          candidateId: binding.candidateId, diagnostic, mergeGate: gateRejection,
        },
        candidate: freshCandidate ?? candidateAfter ?? undefined,
        localCiGate: gateRejection,
        refUpdated: false,
        workspaceDisposed: result.workspaceDisposed === true,
        cleanupError: result.cleanupError ?? null,
      };
    }

    if (outcome?.status === 'integrated') {
      const integratedSha = outcome.integratedSha;
      const baseShaBefore = outcome.baseShaBefore;
      // Re-check the actual target ref immediately before the ref update. If
      // another actor advanced it in the meantime, discard the in-memory
      // integrated state and requeue from the persisted integrating state.
      const liveTip = readTargetRef(repoRoot, binding.targetBranch);
      if (liveTip !== baseShaBefore) {
        if (liveTip && isAncestor(repoRoot, baseShaBefore, liveTip)) {
          const observed = queueCall(() => observeTargetBase(state, {
            repository: binding.repository, targetBranch: binding.targetBranch, baseSha: liveTip, now: clockMs(), source: 'post-check-observed-tip',
          }));
          doc.queue = observed.state;
          saveDoc(doc);
          const freshRun = persistOutcomeEvent(runId, run, actor, 'integration_requeued', {
            candidateId: binding.candidateId, reason: 'base_drift', code: 'integration/base-drift',
            previousBaseSha: baseShaBefore, baseSha: liveTip, integratedSha, path: 'discarded-before-ref-update',
          });
          const freshDoc = loadDoc();
          return {
            ...buildStatus(runId, freshRun, freshDoc), integrationStatus: 'requeued', idempotent: false,
            outcome: { status: 'requeued', kind: 'base_drift', candidateId: binding.candidateId, previousBaseSha: baseShaBefore, baseSha: liveTip, integratedSha },
            workspaceDisposed: result.workspaceDisposed === true,
          };
        }
        if (!liveTip) fail('integration/target-ref-diverged', 'the target ref disappeared before the update', 409);
        fail('integration/target-ref-diverged', 'the target branch tip moved to a non-descendant commit before the ref update', 409, { queueBaseSha: baseShaBefore, targetRefSha: liveTip });
      }
      // IMM-02 governed delivery precondition: evaluate the evidence gate
      // BEFORE the target branch ref moves, so a blocked gate can never leave
      // the branch advanced while the lifecycle run stays ready_for_integration
      // (recordIntegrationDelivered re-evaluates + persists the pass summary
      // only after the verified ref update). Explicit compat keeps legacy flow.
      const deliveryForGate = {
        integratedSha, verifiedRefSha: integratedSha, repository: binding.repository, targetBranch: binding.targetBranch,
        candidateId: binding.candidateId, baseSha: baseShaBefore,
        checks: outcome.checks ?? candidateAfter?.integrated?.checks ?? [],
      };
      const gateTargetKey = integrationTargetKey(target);
      if ((lifecycle.evidenceGatePolicy ?? 'governed') === 'governed') {
        if (typeof lifecycle.checkDeliveryEvidenceGate !== 'function') {
          fail('integration/evidence-gate-blocked', 'delivery refused: governed delivery evidence-gate precondition is unavailable', 409, {
            verdict: 'blocked', blockerCodes: ['evidence_gate_unavailable'], missingFacts: [], reason: 'evidence_gate_unavailable', refUpdated: false,
          });
        }
        // The adapter verifies the persisted integration state record for the
        // exact integrated candidate. Hand the read-only gate the PROSPECTIVE
        // state this delivery would persist (queue=integrated, binding bound to
        // the sha) WITHOUT writing it: a blocked gate must leave the persisted
        // queue claim and the target ref untouched.
        const gateCheckedAt = nowIso();
        const prospectiveIntegratedState = {
          ...doc,
          queue: result.state,
          targetChecks: {
            ...(isRecord(doc.targetChecks) ? doc.targetChecks : {}),
            [gateTargetKey]: mergeChecks(
              (isRecord(doc.targetChecks) ? doc.targetChecks[gateTargetKey] : undefined) ?? [], binding.checks ?? [],
            ),
          },
          bindings: {
            ...doc.bindings,
            [runId]: {
              ...(doc.bindings[runId] ?? binding),
              candidateSha: candidateAfter?.candidateSha ?? binding.candidateSha,
              integratedSha, integratedAt: gateCheckedAt, verifiedRefSha: integratedSha,
            },
          },
        };
        const pre = lifecycle.checkDeliveryEvidenceGate(runId, { delivery: deliveryForGate, integrationState: prospectiveIntegratedState });
        if (!pre || pre.allowed !== true) {
          fail('integration/evidence-gate-blocked', 'delivery refused: independent evidence gate is blocked before the target ref update', 409, {
            verdict: pre?.verdict ?? 'blocked',
            blockerCodes: Array.isArray(pre?.blockerCodes) ? pre.blockerCodes.slice(0, 50) : [],
            missingFacts: Array.isArray(pre?.missingFacts) ? pre.missingFacts.slice(0, 50) : [],
            reason: typeof pre?.reason === 'string' ? pre.reason.slice(0, 120) : 'evidence_gate_blocked',
            refUpdated: false,
          });
        }
      }
      assertTargetSafe({ repoRoot, targetBranch: binding.targetBranch, workspaceDir: workspace.directory });
      const updated = updateTargetRef({ repoRoot, targetBranch: binding.targetBranch, expectedBase: baseShaBefore, integratedSha });
      if (!updated.ok) {
        const nowTip = readTargetRef(repoRoot, binding.targetBranch);
        if (nowTip && nowTip !== baseShaBefore && isAncestor(repoRoot, baseShaBefore, nowTip)) {
          const observed = queueCall(() => observeTargetBase(state, {
            repository: binding.repository, targetBranch: binding.targetBranch, baseSha: nowTip, now: clockMs(), source: 'ref-update-raced',
          }));
          doc.queue = observed.state;
          saveDoc(doc);
          const freshRun = persistOutcomeEvent(runId, run, actor, 'integration_requeued', {
            candidateId: binding.candidateId, reason: 'base_drift', code: 'integration/base-drift', previousBaseSha: baseShaBefore, baseSha: nowTip,
          });
          const freshDoc = loadDoc();
          return {
            ...buildStatus(runId, freshRun, freshDoc), integrationStatus: 'requeued', idempotent: false,
            outcome: { status: 'requeued', kind: 'base_drift', candidateId: binding.candidateId, previousBaseSha: baseShaBefore, baseSha: nowTip },
            workspaceDisposed: result.workspaceDisposed === true,
          };
        }
        fail('integration/ref-update-failed', `the target branch ref could not be updated atomically: ${updated.detail ?? 'compare-and-swap failed'}`, 409, {
          baseSha: baseShaBefore, integratedSha, actualRefSha: nowTip ?? null,
        });
      }
      const verified = readTargetRef(repoRoot, binding.targetBranch);
      if (verified !== integratedSha) {
        fail('integration/ref-verification-failed', 'the target branch ref does not equal the integrated commit after the update', 500, {
          integratedSha, verifiedRefSha: verified ?? null,
        });
      }
      // Persist the integrated pure-queue state and accumulated target checks,
      // then record lifecycle `delivered` — only now that the actual ref matches.
      doc.queue = result.state;
      doc.targetChecks = isRecord(doc.targetChecks) ? doc.targetChecks : {};
      doc.targetChecks[gateTargetKey] = mergeChecks(doc.targetChecks[gateTargetKey] ?? [], binding.checks ?? []);
      doc.bindings[runId] = {
        ...(doc.bindings[runId] ?? binding),
        candidateSha: candidateAfter?.candidateSha ?? binding.candidateSha,
        integratedSha, integratedAt: nowIso(), verifiedRefSha: verified,
      };
      saveDoc(doc);
      const delivered = lifecycle.recordIntegrationDelivered(runId, {
        actor,
        delivery: {
          integratedSha, verifiedRefSha: verified, repository: binding.repository, targetBranch: binding.targetBranch,
          candidateId: binding.candidateId, checks: outcome.checks ?? candidateAfter?.integrated?.checks ?? [], baseSha: baseShaBefore,
        },
      });
      const freshDoc = loadDoc();
      return {
        ...buildStatus(runId, delivered, freshDoc), integrationStatus: 'integrated', idempotent: false,
        outcome, integratedSha, verifiedRefSha: verified, targetRef: `refs/heads/${binding.targetBranch}`,
        workspaceDisposed: result.workspaceDisposed === true, cleanupError: result.cleanupError ?? null,
        runStatus: 'delivered',
      };
    }

    // Blocked (conflict / combined-check failure) or requeued (stale echo) —
    // persist exactly what the pure queue decided; the target ref/base is
    // unchanged and no lifecycle delivery is recorded.
    doc.queue = result.state;
    saveDoc(doc);
    const diagnostic = outcome?.diagnostic ?? null;
    const summary = {
      candidateId: binding.candidateId,
      candidateSha: candidateAfter?.candidateSha ?? null,
      baseSha: queue.baseSha,
      integratedSha: diagnostic?.integratedSha ?? null,
      code: diagnostic?.code ?? outcome?.code ?? outcome?.kind ?? null,
      message: diagnostic?.message ?? outcome?.message ?? null,
      failedChecks: (diagnostic?.failedChecks ?? []).map((c) => c.name).filter(Boolean),
      conflicts: (diagnostic?.conflicts ?? []).map((c) => c.path).filter(Boolean).slice(0, 100),
      resources: Array.isArray(diagnostic?.resources) ? diagnostic.resources : [],
      resourceKeys: Array.isArray(diagnostic?.resources) ? diagnostic.resources.map((r) => r.resourceKey).filter(Boolean) : [],
      resolution: diagnostic?.resolution ?? null,
      diagnostic: diagnostic ?? null,
    };
    const type = outcome?.status === 'blocked' ? 'integration_blocked' : 'integration_requeued';
    const freshRun = persistOutcomeEvent(runId, run, actor, type, summary);
    const freshDoc = loadDoc();
    return {
      ...buildStatus(runId, freshRun, freshDoc), integrationStatus: outcome?.status ?? 'blocked', idempotent: false,
      outcome: outcome ?? null, candidate: candidateAfter ?? undefined,
      workspaceDisposed: result.workspaceDisposed === true, cleanupError: result.cleanupError ?? null,
    };
  };

  // ---- integration-specific owner approval ---------------------------------
  // An approval is a deliberate owner decision bound to the EXACT candidate
  // commit, candidate/target base, changed files, required checks and
  // reviewed bundle hashes. It is single-use, expires, and is consumed in the
  // same persisted write as the candidate claim, before any git operation.
  const approve = (runId, body, { actor } = {}) => {
    requireOwner(actor);
    if (body === undefined || body === null) body = {};
    if (!isRecord(body)) fail('integration/invalid-body', 'a JSON object body is required', 400);
    const allowed = ['confirm', 'ttlMs', 'reason', 'expectedDigest'];
    for (const key of Object.keys(body)) if (!allowed.includes(key)) fail('integration/invalid-body-field', `unsupported field: ${key}`, 400);
    if (body.confirm !== true) fail('integration/confirmation-required', 'issuing an integration approval requires confirm:true', 400);
    if (body.ttlMs !== undefined && (!Number.isInteger(body.ttlMs) || body.ttlMs <= 0 || body.ttlMs > 24 * 60 * 60 * 1000)) {
      fail('integration/invalid-approval-ttl', 'ttlMs must be a positive integer no larger than 24h', 400);
    }
    if (body.reason !== undefined && (typeof body.reason !== 'string' || !body.reason.trim() || body.reason.length > 500)) {
      fail('integration/invalid-approval-reason', 'reason must be a non-empty string of at most 500 characters', 400);
    }
    if (body.expectedDigest !== undefined && (typeof body.expectedDigest !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(body.expectedDigest))) {
      fail('integration/invalid-approval-digest', 'expectedDigest must be a sha256:<64 hex> digest', 400);
    }
    const run = lifecycle.getRun(runId);
    if (run.status === 'delivered') fail('integration/already-delivered', 'a delivered lifecycle run cannot be approved again', 409);
    if (run.stop) fail('integration/run-stopped', 'a stopped lifecycle run cannot be approved for integration', 409);
    if (run.status !== 'ready_for_integration') fail('integration/run-not-ready', `the lifecycle run must be ready_for_integration (current: ${run.status})`, 409, { status: run.status });
    const doc = loadDoc();
    const binding = doc.bindings[runId] ?? null;
    if (!binding) fail('integration/not-enqueued', 'this lifecycle run has no enqueued integration candidate', 409);
    const target = { repository: binding.repository, targetBranch: binding.targetBranch };
    const queue = getIntegrationQueue(doc.queue, target);
    if (!queue) fail('integration/queue-missing', 'the persisted target queue is missing', 503);
    const candidate = getIntegrationCandidate(doc.queue, { ...target, candidateId: binding.candidateId });
    if (!candidate) fail('integration/candidate-missing', 'the enqueued candidate is missing from the persisted queue', 409);
    if (candidate.status !== 'queued') {
      fail('integration/candidate-not-approvable', `candidate ${candidate.id} is ${candidate.status}; only a queued candidate can be approved`, 409, { status: candidate.status });
    }
    const checks = approvalChecksFor(doc, binding, target);
    if (checks.length === 0) fail('integration/no-runnable-check', 'no combined check is available for this target', 409);
    const input = { runId, binding, candidate, queue, checks };
    const digest = computeApprovalDigest(input);
    if (body.expectedDigest !== undefined && body.expectedDigest !== digest) {
      fail('integration/approval-digest-mismatch', 'expectedDigest does not match the current candidate/base/changed-files/checks digest', 409, {
        expectedDigest: body.expectedDigest, digest,
      });
    }
    const at = clockMs();
    const issuedAt = new Date(at).toISOString();
    const ttlMs = Number.isInteger(body.ttlMs) ? body.ttlMs : 15 * 60 * 1000;
    const expiresAt = new Date(at + ttlMs).toISOString();
    if (!isRecord(doc.approvals)) doc.approvals = {};
    const supersededApprovalIds = [];
    for (const existing of Object.values(doc.approvals)) {
      if (!isRecord(existing) || existing.runId !== runId) continue;
      if (!existing.consumedAt && !existing.supersededAt) {
        existing.supersededAt = issuedAt;
        supersededApprovalIds.push(existing.approvalId);
      }
    }
    const approvalId = `iapv_${randomBytes(9).toString('hex')}`;
    const approval = {
      schema: V7_INTEGRATION_APPROVAL_SCHEMA, approvalId, runId,
      correlationId: run.correlationId ?? binding.correlationId ?? null,
      digest,
      candidateId: candidate.id, candidateSha: candidate.candidateSha,
      candidateBaseSha: candidate.baseSha, targetBaseSha: queue.baseSha,
      repository: binding.repository, targetBranch: binding.targetBranch,
      changedFiles: [...(candidate.changedFiles ?? [])].sort(),
      requiredChecks: checks.map((check) => check.name),
      issuedBy: actor.userId, issuedAt, expiresAt,
      consumedAt: null, consumedBy: null, supersededAt: null,
      ...(typeof body.reason === 'string' ? { reason: body.reason.trim() } : {}),
    };
    doc.approvals[approvalId] = approval;
    appendIntegrationAudit(doc, {
      type: 'integration_approval_issued', runId, correlationId: approval.correlationId,
      candidateId: candidate.id, candidateSha: candidate.candidateSha, approvalId, digest,
      expiresAt, supersededApprovalIds, actorUserId: actor.userId,
    });
    saveDoc(doc);
    const freshRun = lifecycle.getRun(runId);
    return {
      ...buildStatus(runId, freshRun, loadDoc()),
      approval, approvalId, digest, issuedAt, expiresAt,
    };
  };

  // ---- owner release of a candidate's shared-resource holds ----------------
  // Scoped to this run's bound candidate only. Used after delivery (an
  // integrated change holds its declared resources until the owner explicitly
  // frees them) or for any non-integrating candidate. Confirmation required.
  const releaseResources = (runId, body, { actor } = {}) => {
    requireOwner(actor);
    if (body === undefined || body === null) body = {};
    if (!isRecord(body)) fail('integration/invalid-body', 'a JSON object body is required', 400);
    const allowed = ['confirm', 'reason'];
    for (const key of Object.keys(body)) if (!allowed.includes(key)) fail('integration/invalid-body-field', `unsupported field: ${key}`, 400);
    if (body.confirm !== true) {
      fail('integration/confirmation-required', 'releasing shared-resource holds requires confirm:true scoped to this run\'s candidate', 400);
    }
    if (body.reason !== undefined && (typeof body.reason !== 'string' || !body.reason.trim() || body.reason.length > 500)) {
      fail('integration/invalid-release-reason', 'reason must be a non-empty string of at most 500 characters', 400);
    }
    const run = lifecycle.getRun(runId);
    if (run.stop) fail('integration/run-stopped', 'a stopped lifecycle run cannot release resources', 409);
    const doc = loadDoc();
    const binding = doc.bindings[runId] ?? null;
    if (!binding) fail('integration/not-enqueued', 'this lifecycle run has no enqueued integration candidate', 409);
    const target = { repository: binding.repository, targetBranch: binding.targetBranch };
    const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 500) : 'owner-release-resources';
    const result = queueCall(() => releaseCandidateResources(doc.queue, {
      ...target, candidateId: binding.candidateId, now: clockMs(), reason,
    }));
    let freshDoc = doc;
    if (result.released.length > 0) {
      doc.queue = result.state;
      appendIntegrationAudit(doc, {
        type: 'integration_resources_released', runId,
        correlationId: binding.correlationId ?? run.correlationId ?? null,
        candidateId: binding.candidateId, resourceKeys: [...result.released],
        reason, actorUserId: actor.userId,
      });
      saveDoc(doc);
      freshDoc = loadDoc();
    }
    return {
      ...buildStatus(runId, lifecycle.getRun(runId), freshDoc),
      action: 'release-resources', released: result.released, releasedResourceKeys: [...result.released],
    };
  };

  // ---- lease management (owner-only token lifecycle) -----------------------
  const lease = (runId, body, { actor } = {}) => {
    requireOwner(actor);
    if (!isRecord(body)) fail('integration/invalid-body', 'a JSON object body is required', 400);
    const allowed = ['action', 'writerId', 'token', 'leaseMs'];
    for (const key of Object.keys(body)) if (!allowed.includes(key)) fail('integration/invalid-body-field', `unsupported field: ${key}`, 400);
    if (!['acquire', 'heartbeat', 'release'].includes(body.action)) fail('integration/invalid-lease-action', 'action must be acquire, heartbeat or release', 400);
    if (body.leaseMs !== undefined && (!Number.isInteger(body.leaseMs) || body.leaseMs <= 0 || body.leaseMs > 24 * 60 * 60 * 1000)) fail('integration/invalid-lease', 'leaseMs must be a positive integer no larger than 24h', 400);
    if (body.writerId !== undefined && (typeof body.writerId !== 'string' || !body.writerId.trim() || body.writerId.length > 200)) fail('integration/invalid-writer-id', 'writerId must be a non-empty string of at most 200 characters', 400);
    const run = lifecycle.getRun(runId);
    // Releasing the writer lease after delivery is the normal way to let the
    // next writer own the target branch; acquiring/heartbeating is refused.
    if (run.status === 'delivered' && body.action !== 'release') fail('integration/already-delivered', 'a delivered lifecycle run cannot change its writer lease', 409);
    if (run.stop) fail('integration/run-stopped', 'a stopped lifecycle run cannot change its writer lease', 409);
    const doc = loadDoc();
    const binding = doc.bindings[runId] ?? null;
    if (!binding) fail('integration/not-enqueued', 'this lifecycle run has no enqueued integration candidate', 409);
    const target = { repository: binding.repository, targetBranch: binding.targetBranch };
    const state = doc.queue;
    const writerId = typeof body.writerId === 'string' && body.writerId.trim() ? body.writerId.trim() : binding.writerId;
    const token = body.token ?? binding.ownershipToken;
    const at = clockMs();
    let next;
    let leaseView;
    let newToken = token;
    if (body.action === 'acquire') {
      next = queueCall(() => acquireWriterLease(state, { ...target, writerId, now: at, leaseMs: Number.isInteger(body.leaseMs) ? body.leaseMs : (binding.leaseMs ?? effectiveLeaseMs) }));
      leaseView = next.lease; newToken = next.ownershipToken;
    } else if (body.action === 'heartbeat') {
      next = queueCall(() => heartbeatWriterLease(state, { ...target, writerId, token, now: at, ...(Number.isInteger(body.leaseMs) ? { leaseMs: body.leaseMs } : {}) }));
      leaseView = next.lease; newToken = leaseView.token;
    } else {
      next = queueCall(() => releaseWriterLease(state, { ...target, writerId, token, now: at }));
      leaseView = next.lease ?? null; newToken = token;
    }
    doc.queue = next.state;
    doc.bindings[runId] = {
      ...binding, writerId: body.action === 'acquire' ? writerId : binding.writerId,
      ownershipToken: newToken,
      leaseExpiresAt: body.action === 'release' ? null : (leaseView?.expiresAt ?? null),
      leaseMs: Number.isInteger(body.leaseMs) ? body.leaseMs : binding.leaseMs,
    };
    saveDoc(doc);
    const freshRun = lifecycle.getRun(runId);
    return {
      ...buildStatus(runId, freshRun, loadDoc()), action: body.action,
      released: body.action === 'release' ? next.released : undefined,
      requeued: next.requeued,
      ownershipToken: body.action === 'release' ? null : newToken,
    };
  };

  // ---- owner conflict decisions --------------------------------------------
  const requeue = (runId, body, { actor } = {}) => {
    requireOwner(actor);
    if (body !== undefined && body !== null && !isRecord(body)) fail('integration/invalid-body', 'a JSON object body is required', 400);
    const reason = typeof body?.reason === 'string' ? body.reason.slice(0, 500) : 'owner-requeue';
    const run = lifecycle.getRun(runId);
    if (run.status === 'delivered') fail('integration/already-delivered', 'a delivered candidate cannot be requeued', 409);
    const doc = loadDoc();
    const binding = doc.bindings[runId] ?? null;
    if (!binding) fail('integration/not-enqueued', 'this lifecycle run has no enqueued integration candidate', 409);
    const target = { repository: binding.repository, targetBranch: binding.targetBranch };
    const result = queueCall(() => requeueCandidate(doc.queue, { ...target, candidateId: binding.candidateId, now: clockMs(), reason }));
    doc.queue = result.state;
    saveDoc(doc);
    const freshRun = persistOutcomeEvent(runId, run, actor, 'integration_requeued', { candidateId: binding.candidateId, reason, ownerDecision: 'requeue', requeued: result.requeued });
    return { ...buildStatus(runId, freshRun, loadDoc()), candidate: result.candidate, requeued: result.requeued };
  };
  const reject = (runId, body, { actor } = {}) => {
    requireOwner(actor);
    if (body !== undefined && body !== null && !isRecord(body)) fail('integration/invalid-body', 'a JSON object body is required', 400);
    const reason = typeof body?.reason === 'string' ? body.reason.slice(0, 500) : 'owner-reject';
    const run = lifecycle.getRun(runId);
    if (run.status === 'delivered') fail('integration/already-delivered', 'a delivered candidate cannot be rejected', 409);
    const doc = loadDoc();
    const binding = doc.bindings[runId] ?? null;
    if (!binding) fail('integration/not-enqueued', 'this lifecycle run has no enqueued integration candidate', 409);
    const target = { repository: binding.repository, targetBranch: binding.targetBranch };
    const result = queueCall(() => rejectCandidate(doc.queue, { ...target, candidateId: binding.candidateId, now: clockMs(), reason }));
    doc.queue = result.state;
    saveDoc(doc);
    const freshRun = persistOutcomeEvent(runId, run, actor, 'integration_rejected', { candidateId: binding.candidateId, reason, rejected: result.rejected });
    return { ...buildStatus(runId, freshRun, loadDoc()), candidate: result.candidate, rejected: result.rejected };
  };

  // ---- W805 integration-queue merge train runtime wiring --------------------
  // `runLocalMergeTrain` is the lifecycle owner hook the w802 adapter asks for.
  // It loads the PERSISTED queue snapshot, runs the real merge train through
  // `runIntegrationQueueMergeTrain` (real git + real w781 gate + the current
  // queue writer lease), persists `doc.queue = application.state` in the same
  // single workforce_settings JSON doc write, and projects every merged queue
  // candidate onto its lifecycle run (`recordIntegrationDelivered`) exactly
  // once. No per-candidate `integrate()` call is made for train candidates.
  //
  // Trusted inputs come ONLY from the server-side `mergeTrainProvider`:
  //   { admission: fn|map, ciRunner: fn, gateInputFor: fn, policy?: fn|object,
  //     config?, commitDate?, beforeRefUpdate?, evidenceDir?, maxRounds?,
  //     keepWorktrees?, queueDepth?, resourceAvailability?,
  //     historicalFailureRates?, conflictProbability?, repoId? }
  // The owner-only route may pass only {repository,targetBranch,writerId,token};
  // no policy/evidence/review/authorization/runner/command field is accepted.
  // When a producer is missing the call fails closed BEFORE any train runs.
  const MERGE_TRAIN_RUN_SCHEMA = 'shall.v7Lifecycle.mergeTrain.run.v1';
  const MERGE_TRAIN_BINDING_SCHEMA = 'shall.v7Lifecycle.mergeTrain.binding.v1';
  let mergeTrainInFlight = false;

  const mergeTrainMissingProducers = (provider) => {
    const missing = [];
    if (!isRecord(provider)) return ['admission', 'ciRunner', 'gateInputFor'];
    if (!(typeof provider.admission === 'function' || isRecord(provider.admission))) missing.push('admission');
    if (typeof provider.ciRunner !== 'function') missing.push('ciRunner');
    if (typeof provider.gateInputFor !== 'function') missing.push('gateInputFor');
    return missing;
  };
  const mergeTrainProviderAvailable = (provider) => mergeTrainMissingProducers(provider).length === 0;
  const mergeTrainError = (error) => {
    if (error instanceof LifecycleIntegrationError) return error;
    const code = typeof error?.code === 'string' && error.code ? error.code : 'merge_train/internal_error';
    const message = String(error?.message ?? error ?? 'merge train failed').slice(0, 500);
    // Never forward `.details`: the adapter's writer-authority error includes the
    // current lease token. The route exposes only the code + sanitised message.
    return new LifecycleIntegrationError(code, message, code === 'merge_train/internal_error' ? 500 : 409, {});
  };
  const mergeTrainCandidateSummary = (c) => {
    const summary = {
      candidateId: c.candidateId,
      disposition: c.disposition,
      queueStatusBefore: c.queueStatusBefore ?? null,
      queueStatusAfter: c.queueStatusAfter ?? null,
      queueTransition: c.queueTransition ?? null,
    };
    if (c.disposition === 'merged') {
      Object.assign(summary, {
        trainId: c.trainId, round: c.round, baseSha: c.baseSha ?? null, expectedBaseSha: c.expectedBaseSha ?? null,
        sourceCommitSha: c.sourceCommitSha, sourceTreeHash: c.sourceTreeHash,
        appliedCommitSha: c.appliedCommitSha, appliedTreeHash: c.appliedTreeHash,
        mergedSha: c.mergedSha, mergedTreeHash: c.mergedTreeHash,
        gateBindingDigest: c.gateBindingDigest ?? null, updatedVia: c.updatedVia ?? null,
      });
    } else if (c.disposition === 'isolated') {
      summary.trainId = c.trainId ?? null;
      summary.round = c.round ?? null;
      summary.isolationReason = c.isolationReason ?? null;
      summary.stage = c.stage ?? null;
      summary.findingCodes = (Array.isArray(c.findingCodes) ? c.findingCodes : [])
        .filter((code) => typeof code === 'string').slice(0, 20);
    } else if (Array.isArray(c.reasons)) {
      summary.reasonCodes = c.reasons.slice(0, 20)
        .map((reason) => (isRecord(reason) && typeof reason.code === 'string' ? reason.code : 'reason'));
    }
    return summary;
  };

  const mergeTrainStatus = ({ actor } = {}) => {
    if (actor !== undefined && actor !== null && actor.userId !== ownerUserId) {
      fail('integration/owner-required', 'only the authenticated instance owner may read merge train status', 403);
    }
    const doc = loadDoc();
    const state = snapshotIntegrationQueue(doc.queue);
    const queues = Object.keys(state.queues).map((key) => {
      const queue = state.queues[key];
      return {
        key,
        target: queue.target,
        baseSha: queue.baseSha,
        baseGeneration: queue.baseGeneration,
        seq: queue.seq,
        candidateOrder: [...queue.candidateOrder],
        candidates: queue.candidateOrder.map((candidateId) => {
          const candidate = queue.candidates[candidateId];
          return {
            candidateId,
            status: candidate.status,
            candidateSha: candidate.candidateSha ?? null,
            baseSha: candidate.baseSha ?? null,
            integratedSha: candidate.integrated?.integratedSha ?? null,
          };
        }),
        writerLease: queue.writerLease ? {
          writerId: queue.writerLease.writerId,
          acquiredAt: queue.writerLease.acquiredAt,
          lastHeartbeatAt: queue.writerLease.lastHeartbeatAt,
          expiresAt: queue.writerLease.expiresAt,
          candidateId: queue.writerLease.candidateId ?? null,
        } : null,
      };
    });
    let providerInfo = null;
    try {
      if (mergeTrainProvider && typeof mergeTrainProvider.describe === 'function') providerInfo = mergeTrainProvider.describe();
    } catch { providerInfo = null; }
    const reviews = Array.isArray(doc.mergeTrainReviewAuthorizations)
      ? doc.mergeTrainReviewAuthorizations.filter(isRecord) : [];
    const latestReview = reviews.length > 0 ? reviews[reviews.length - 1] : null;
    return {
      ok: true,
      schema: 'shall.v7Lifecycle.mergeTrain.status.v1',
      version: 1,
      configured: mergeTrainProviderAvailable(mergeTrainProvider),
      missingProducers: mergeTrainMissingProducers(mergeTrainProvider),
      localCIMergeGateMode: resolvedLocalCIGateMode,
      mergeTrainGate: 'w781-governed-always',
      evidenceGatePolicy: lifecycle.evidenceGatePolicy ?? null,
      queueDigest: integrationQueueDigest(doc.queue),
      queues,
      lastRun: isRecord(doc.mergeTrain) ? doc.mergeTrain : null,
      providerInfo,
      composedReview: {
        required: 'owner-explicit-exact-queue-state',
        latest: latestReview ? {
          authorizationId: latestReview.authorizationId ?? null,
          actorUserId: latestReview.actorUserId ?? null,
          baseSha: latestReview.baseSha ?? null,
          queueDigest: latestReview.queueDigest ?? null,
          policyDigest: latestReview.policyDigest ?? null,
          approvedAt: latestReview.approvedAt ?? null,
          expiresAt: latestReview.expiresAt ?? null,
          candidateIds: Array.isArray(latestReview.candidateIds) ? [...latestReview.candidateIds] : [],
        } : null,
      },
      deliveryEvidence: {
        requiredForGovernedDelivery: (lifecycle.evidenceGatePolicy ?? 'governed') !== 'compat',
        latest: (() => {
          const list = Array.isArray(doc.mergeTrainDeliveryEvidenceAuthorizations)
            ? doc.mergeTrainDeliveryEvidenceAuthorizations.filter(isRecord) : [];
          const latest = list.length > 0 ? list[list.length - 1] : null;
          if (!latest) return null;
          return {
            authorizationId: latest.authorizationId ?? null,
            actorUserId: latest.actorUserId ?? null,
            reviewAuthorizationId: latest.reviewAuthorizationId ?? null,
            queueDigest: latest.queueDigest ?? null,
            baseSha: latest.baseSha ?? null,
            policyDigest: latest.policyDigest ?? null,
            configDigest: latest.configDigest ?? null,
            approvedAt: latest.approvedAt ?? null,
            expiresAt: latest.expiresAt ?? null,
            candidateIds: Array.isArray(latest.entries) ? latest.entries.map((entry) => entry.candidateId) : [],
            criterionMappingCount: Array.isArray(latest.criteria) ? latest.criteria.length : 0,
            negativeControlCount: Array.isArray(latest.negativeControls) ? latest.negativeControls.length : 0,
          };
        })(),
      },
    };
  };

  // ---- W826 read-only Mission Control view ---------------------------------
  // Server-side composition of the pure W823 projection. The status payload is
  // unchanged; this read only adds the safe, server-derived inputs that the
  // GET status does not expose today:
  //   * structural pending-seal metadata from doc.mergeTrainDeliveryPendingSeals
  //     (never options/checks/criterionChecks/authorization ids/actor ids);
  //   * the persisted lifecycle source branch for a queued candidate;
  //   * the persisted evidenceGate verdict of lifecycle runs referenced by
  //     lastRun (merged/isolated candidate runs, delivered, deliveryPending).
  // No write, no fetch, no clock read outside the injected clock. When a source
  // is absent the pure projection keeps pendingSeals/evidenceGate unavailable.
  const mergeTrainMissionViewPendingSeals = (doc) => {
    if (!Array.isArray(doc.mergeTrainDeliveryPendingSeals)) return null;
    return doc.mergeTrainDeliveryPendingSeals.map((raw) => {
      if (!isRecord(raw)) return null;
      // Explicit whitelist: structural binding + capture-time facts only.
      return {
        schema: raw.schema,
        pendingId: raw.pendingId,
        status: raw.status,
        trainId: raw.trainId,
        round: raw.round,
        candidateId: raw.candidateId,
        runId: raw.runId,
        appliedCommitSha: raw.appliedCommitSha,
        appliedTreeHash: raw.appliedTreeHash,
        parentSha: raw.parentSha,
        sourceCommitSha: raw.sourceCommitSha,
        sourceTreeHash: raw.sourceTreeHash,
        queueDigestBefore: raw.queueDigestBefore,
        gateCapturedAt: raw.gateCapturedAt,
        authorizationExpiresAt: raw.authorizationExpiresAt,
        authorizationApprovedAt: raw.authorizationApprovedAt,
      };
    });
  };

  const mergeTrainMissionViewBranch = (doc, status) => {
    const boundRuns = new Map();
    if (isRecord(doc.bindings)) {
      for (const [runId, binding] of Object.entries(doc.bindings)) {
        if (!isRecord(binding) || typeof binding.candidateId !== 'string') continue;
        boundRuns.set(binding.candidateId, {
          runId, repository: binding.repository, targetBranch: binding.targetBranch,
        });
      }
    }
    if (boundRuns.size === 0) return status;
    const branches = new Map();
    const branchForRun = (runId) => {
      if (branches.has(runId)) return branches.get(runId);
      let branch = null;
      try {
        const run = lifecycle.getRun(runId);
        const persisted = run?.prDraft?.branch ?? run?.execution?.branch ?? null;
        branch = typeof persisted === 'string' && persisted.trim() ? persisted.trim() : null;
      } catch { branch = null; }
      branches.set(runId, branch);
      return branch;
    };
    return {
      ...status,
      queues: (Array.isArray(status.queues) ? status.queues : []).map((queue) => {
        const target = isRecord(queue?.target) ? queue.target : {};
        const candidates = Array.isArray(queue?.candidates) ? queue.candidates.map((candidate) => {
          if (!isRecord(candidate) || typeof candidate.candidateId !== 'string') return candidate;
          const bound = boundRuns.get(candidate.candidateId);
          if (!bound || bound.repository !== target.repository || bound.targetBranch !== target.targetBranch) {
            return candidate;
          }
          const branch = branchForRun(bound.runId);
          return branch ? { ...candidate, branch } : candidate;
        }) : queue?.candidates;
        return { ...queue, candidates };
      }),
    };
  };

  const mergeTrainMissionViewRunSummaries = (lastRun) => {
    if (!isRecord(lastRun)) return null;
    const runIds = new Set();
    const addRunId = (value) => {
      if (typeof value === 'string' && value.length > 0 && value.length <= 120) runIds.add(value);
    };
    for (const candidate of (Array.isArray(lastRun.candidates) ? lastRun.candidates : [])) {
      if (!isRecord(candidate)) continue;
      if (candidate.disposition !== 'merged' && candidate.disposition !== 'isolated') continue;
      addRunId(candidate.runId);
    }
    for (const field of ['delivered', 'deliveryPending']) {
      if (!Array.isArray(lastRun[field])) continue;
      for (const entry of lastRun[field]) if (isRecord(entry)) addRunId(entry.runId);
    }
    if (runIds.size === 0) return null;
    const ordered = [...runIds].sort().slice(0, MERGE_TRAIN_MISSION_VIEW_LIMITS.maxRunSummaries);
    const summaries = [];
    for (const runId of ordered) {
      let run;
      try { run = lifecycle.getRun(runId); } catch { continue; }
      let verdict = null;
      try {
        const raw = isRecord(run?.evidenceGate) ? run.evidenceGate.verdict : null;
        if (typeof raw === 'string' && raw.length <= 64 && /^[a-z][a-z0-9_-]*$/.test(raw)) verdict = raw;
      } catch { verdict = null; }
      summaries.push({ runId, evidenceGate: verdict === null ? null : { verdict } });
    }
    // No readable persisted lifecycle doc => nothing was supplied: the pure
    // projection keeps evidenceGate.state 'unavailable' (never a claimed pass).
    return summaries.length === 0 ? null : summaries;
  };

  const mergeTrainMissionView = ({ actor } = {}) => {
    if (!ownerUserId) fail('integration/owner-unconfigured', 'the integration runtime has no configured instance owner', 500);
    if (!actor || typeof actor.userId !== 'string' || actor.userId !== ownerUserId) {
      fail('integration/owner-required', 'only the authenticated instance owner may read the merge-train mission view', 403);
    }
    const status = mergeTrainStatus({ actor });
    const doc = loadDoc();
    const options = { now: nowIso() };
    const pendingSeals = mergeTrainMissionViewPendingSeals(doc);
    if (pendingSeals !== null) options.pendingSeals = pendingSeals;
    const runSummaries = mergeTrainMissionViewRunSummaries(doc.mergeTrain);
    if (runSummaries !== null) options.runSummaries = runSummaries;
    const view = buildMergeTrainMissionView(mergeTrainMissionViewBranch(doc, status), options);
    return { ok: true, schema: MERGE_TRAIN_MISSION_VIEW_SCHEMA, view };
  };

  // ---- W813 governed composed-delivery evidence -----------------------------
  // The lifecycle delivery evidence gate needs, for every merged train
  // candidate, the composed candidateSha/baseSha, the exact criterion check
  // results and the binding facts / negative controls / test versions. Those
  // inputs can only come from the real configured CI result of the exact
  // composed attempt; this owner-only workflow records WHICH trusted CI
  // commands implement WHICH predeclared criterion (and its negative control),
  // bound to the exact queue/base/policy/review candidate set and TTL.
  const mergeTrainDeliveryEvidenceGoverned = () => (lifecycle.evidenceGatePolicy ?? 'governed') !== 'compat';

  const fromDeliveryEvidenceError = (error) => {
    if (!(error instanceof MergeTrainDeliveryEvidenceError)) return error;
    const prefix = `${error.code}: `;
    return new LifecycleIntegrationError(error.code, String(error.message ?? '').startsWith(prefix)
      ? String(error.message).slice(prefix.length) : String(error.message ?? ''), error.status ?? 400, error.details ?? {});
  };

  const deliveryEvidenceConfigFor = (provider) => {
    if (!provider || typeof provider.deliveryEvidenceConfig !== 'function') return null;
    try {
      const config = provider.deliveryEvidenceConfig();
      if (!isRecord(config) || typeof config.configDigest !== 'string' || typeof config.suiteId !== 'string'
        || !Array.isArray(config.commands) || config.commands.length === 0) return null;
      return config;
    } catch { return null; }
  };

  const deliveryEvidenceQueuedEntries = (doc, queue, queuedIds, review, repository, targetBranch) => {
    const runIdForCandidate = new Map();
    for (const [runId, binding] of Object.entries(doc.bindings ?? {})) {
      if (!isRecord(binding)) continue;
      if (binding.repository === repository && binding.targetBranch === targetBranch) {
        runIdForCandidate.set(binding.candidateId, runId);
      }
    }
    const reviewEntries = new Map((Array.isArray(review?.entries) ? review.entries : [])
      .filter(isRecord).map((entry) => [entry.candidateId, entry]));
    const entries = [];
    for (const candidateId of queuedIds) {
      const candidate = queue.candidates[candidateId];
      const authEntry = reviewEntries.get(candidateId);
      const runId = runIdForCandidate.get(candidateId);
      if (!candidate || !authEntry || !runId) return null;
      if (authEntry.candidateSha !== candidate.candidateSha) return null;
      entries.push({
        candidateId,
        candidateSha: candidate.candidateSha,
        treeHash: authEntry.treeHash,
        candidateBaseSha: authEntry.candidateBaseSha ?? candidate.baseSha ?? null,
        runId,
      });
    }
    return entries;
  };

  const findActiveDeliveryEvidenceAuthorization = (doc, context, { checkEntries = true } = {}) => {
    const list = Array.isArray(doc.mergeTrainDeliveryEvidenceAuthorizations)
      ? doc.mergeTrainDeliveryEvidenceAuthorizations.filter(isRecord) : [];
    let lastBlockers = ['delivery_evidence_authorization_missing'];
    for (let index = list.length - 1; index >= 0; index -= 1) {
      const authorization = list[index];
      if (authorization.schema !== V7_MERGE_TRAIN_DELIVERY_EVIDENCE_SCHEMA) continue;
      const blockers = deliveryEvidenceAuthorizationBlockers({
        ...context,
        authorization,
        entries: checkEntries ? context.entries : (Array.isArray(authorization.entries) ? authorization.entries : []),
      });
      if (blockers.length === 0) return { authorization, blockerCodes: [] };
      lastBlockers = blockers;
    }
    return { authorization: null, blockerCodes: lastBlockers };
  };

  // ---- W821 governed delivery: gate-time snapshot + git-verified seal ------
  //
  // W820-F1: the delivery-evidence authorization TTL is a LIVE gate-time
  // decision, evaluated by findActiveDeliveryEvidenceAuthorization above BEFORE
  // the w781 gate may move the target ref. Once that gate has passed, the exact
  // derived options/checks must be persisted as a pending seal bound to the
  // composed commit so the post-train seal (and crash reconciliation) never
  // re-reads the wall clock for the TTL. The pending snapshot is usable only
  // for that exact trainId/round/applied commit/tree/parent/queue state.
  const governedDeliveryGitVerified = (record, repoRoot, tipSha) => {
    if (!isRecord(record) || typeof record.appliedCommitSha !== 'string' || !SHA_RE.test(record.appliedCommitSha)) return false;
    if (!record.appliedTreeHash || !record.parentSha) return false;
    if (!commitExists(repoRoot, record.appliedCommitSha)) return false;
    let tree = null;
    let parent = null;
    try {
      tree = gitOut(repoRoot, ['rev-parse', `${record.appliedCommitSha}^{tree}`]).toLowerCase();
      parent = gitOut(repoRoot, ['rev-parse', `${record.appliedCommitSha}^`]).toLowerCase();
    } catch { return false; }
    if (tree !== record.appliedTreeHash || parent !== record.parentSha) return false;
    if (!tipSha || !isAncestor(repoRoot, record.appliedCommitSha, tipSha)) return false;
    return true;
  };

  const governedGateCaptureBlockers = (record) => {
    const blockers = [];
    const captured = Date.parse(record?.gateCapturedAt ?? '');
    const expires = Date.parse(record?.authorizationExpiresAt ?? '');
    const approved = Date.parse(record?.authorizationApprovedAt ?? '');
    if (!Number.isFinite(captured) || !Number.isFinite(expires) || !(captured < expires)) {
      blockers.push('delivery_evidence_gate_capture_expired');
    }
    if (!Number.isFinite(approved) || approved > captured + 60_000) {
      blockers.push('delivery_evidence_gate_capture_future');
    }
    return blockers;
  };

  const governedDeliveryChecksMatch = (record, stateCandidate) => {
    const actualChecks = Array.isArray(stateCandidate?.integrated?.checks) ? stateCandidate.integrated.checks : [];
    const savedChecks = Array.isArray(record?.checks) ? record.checks : [];
    if (savedChecks.length === 0 || savedChecks.length !== actualChecks.length) return false;
    const actual = new Map(actualChecks.map((check) => [check?.name, check?.passed]));
    return savedChecks.every((check) => actual.get(check?.name) === check?.passed);
  };

  // The pending/seal snapshot is bound to the composed-candidate review
  // authorization that was live at gate time. Re-match that persisted review
  // record (identity/repo/policy/queue digest and the source candidate entry)
  // instead of trusting the id string alone.
  const governedPendingReviewMatches = (doc, pending) => {
    const list = Array.isArray(doc.mergeTrainReviewAuthorizations) ? doc.mergeTrainReviewAuthorizations : [];
    const review = list.find((item) => isRecord(item) && item.authorizationId === pending.reviewAuthorizationId) ?? null;
    if (!review) return false;
    if (review.actorUserId !== pending.actorUserId) return false;
    if (review.repository !== pending.repository || review.targetBranch !== pending.targetBranch) return false;
    if (review.policyDigest !== pending.policyDigest) return false;
    if (review.queueDigest !== pending.queueDigestBefore) return false;
    const entry = (Array.isArray(review.entries) ? review.entries : [])
      .find((item) => isRecord(item) && item.candidateId === pending.candidateId) ?? null;
    if (!entry) return false;
    if (entry.candidateSha !== pending.sourceCommitSha || entry.treeHash !== pending.sourceTreeHash) return false;
    return true;
  };

  const governedPendingSeal = (pending, sealedAt, queueDigestAfter) => ({
    schema: V7_MERGE_TRAIN_DELIVERY_SEAL_SCHEMA,
    sealId: `mtseal_${randomBytes(9).toString('hex')}`,
    authorizationId: pending.authorizationId,
    reviewAuthorizationId: pending.reviewAuthorizationId,
    actorUserId: pending.actorUserId,
    trainId: pending.trainId,
    round: pending.round,
    candidateId: pending.candidateId,
    runId: pending.runId,
    appliedCommitSha: pending.appliedCommitSha,
    appliedTreeHash: pending.appliedTreeHash,
    parentSha: pending.parentSha,
    sourceCommitSha: pending.sourceCommitSha,
    sourceTreeHash: pending.sourceTreeHash,
    queueDigestBefore: pending.queueDigestBefore,
    queueDigestAfter,
    gateBindingDigest: pending.gateBindingDigest ?? null,
    checks: pending.checks,
    options: pending.options,
    ciLogDigest: pending.ciLogDigest ?? null,
    gateCapturedAt: pending.gateCapturedAt ?? null,
    authorizationExpiresAt: pending.authorizationExpiresAt ?? null,
    sealedAt,
  });

  /**
   * W821: reconcile a gate-time pending snapshot whose exact composed commit is
   * now in the real target ref (crash AFTER the ref move but BEFORE the post-
   * train seal write), or a pending snapshot whose queue candidate is already
   * integrated. The snapshot is authoritative ONLY for that exact commit;
   * every use re-verifies the real git tree/parent/ancestry and the bound
   * policy/config/actor/queue state. A ref that does NOT contain the commit
   * (crash before the ref move) never delivers.
   *
   * Returns the number of snapshots converted to seals (caller saves the doc).
   */
  const reconcilePendingGovernedDelivery = ({ doc, repoRoot, targetBranch, target, actor, policy, config }) => {
    if (!mergeTrainDeliveryEvidenceGoverned() || !config) return 0;
    const pendingAll = Array.isArray(doc.mergeTrainDeliveryPendingSeals)
      ? doc.mergeTrainDeliveryPendingSeals.filter(isRecord) : [];
    if (pendingAll.length === 0) return 0;
    const liveTip = readTargetRef(repoRoot, targetBranch);
    if (!liveTip) return 0;
    const queueKey = integrationTargetKey(target);
    if (!isRecord(doc.queue?.queues?.[queueKey]) || !isRecord(doc.bindings)) return 0;
    const policyDigest = localCISha256(policy);
    const originalDigest = integrationQueueDigest(doc.queue);
    let queue = doc.queue.queues[queueKey];
    const seals = Array.isArray(doc.mergeTrainDeliverySeals) ? [...doc.mergeTrainDeliverySeals] : [];
    const remaining = [];
    const rebuilt = [];
    for (const pending of pendingAll) {
      const usable = pending.schema === V7_MERGE_TRAIN_DELIVERY_PENDING_SEAL_SCHEMA
        && pending.repository === target.repository
        && pending.targetBranch === targetBranch
        && pending.actorUserId === actor.userId
        && pending.policyDigest === policyDigest
        && pending.configDigest === config.configDigest
        && pending.suiteId === config.suiteId
        && pending.queueDigestBefore === originalDigest
        && typeof pending.runId === 'string'
        && governedPendingReviewMatches(doc, pending)
        && governedGateCaptureBlockers(pending).length === 0
        && governedDeliveryGitVerified(pending, repoRoot, liveTip);
      if (!usable) { remaining.push(pending); continue; }
      const candidate = queue.candidates?.[pending.candidateId];
      if (!isRecord(candidate)) { remaining.push(pending); continue; }
      if (candidate.status === 'integrated') {
        // Queue state already records this exact integration; only the seal
        // write was lost. Never re-wire a different sha/check set.
        if (candidate.integrated?.integratedSha !== pending.appliedCommitSha
          || !governedDeliveryChecksMatch(pending, candidate)) {
          remaining.push(pending); continue;
        }
      } else if (candidate.status === 'queued') {
        // Fast-forward reconstruction is allowed only from the exact queue the
        // gate saw: chain parent == current queue base and candidate == source.
        if (queue.baseSha !== pending.parentSha
          || candidate.candidateSha !== pending.sourceCommitSha) {
          remaining.push(pending); continue;
        }
        const prospective = typeof pending.prospectiveCandidateSha === 'string'
          ? pending.prospectiveCandidateSha : pending.appliedCommitSha;
        const nextCandidate = {
          ...candidate,
          status: 'integrated',
          candidateSha: prospective,
          baseSha: pending.parentSha,
          integrated: {
            candidateSha: prospective,
            baseSha: pending.parentSha,
            integratedSha: pending.appliedCommitSha,
            checks: pending.checks,
            verifiedAt: pending.gateCapturedAt ?? null,
          },
          validation: {
            status: 'passed', at: pending.gateCapturedAt ?? null,
            candidateSha: prospective, baseSha: pending.parentSha,
            integratedSha: pending.appliedCommitSha, checks: pending.checks,
          },
          conflict: null,
          needsRebase: false,
          updatedAt: pending.gateCapturedAt ?? null,
        };
        queue = {
          ...queue,
          candidates: { ...queue.candidates, [pending.candidateId]: nextCandidate },
          baseSha: pending.appliedCommitSha,
        };
      } else {
        remaining.push(pending); continue;
      }
      const binding = isRecord(doc.bindings[pending.runId]) ? doc.bindings[pending.runId] : {};
      doc.bindings[pending.runId] = {
        ...binding,
        candidateId: pending.candidateId,
        repository: target.repository,
        targetBranch,
        candidateSha: pending.prospectiveCandidateSha ?? pending.appliedCommitSha,
        baseSha: pending.parentSha,
        integratedSha: pending.appliedCommitSha,
        verifiedRefSha: pending.appliedCommitSha,
        integratedAt: pending.gateCapturedAt ?? null,
        mergeTrain: {
          schema: MERGE_TRAIN_BINDING_SCHEMA,
          trainId: pending.trainId,
          round: pending.round,
          appliedCommitSha: pending.appliedCommitSha,
          mergedSha: null,
          gateBindingDigest: pending.gateBindingDigest ?? null,
          trainTipShaAfter: liveTip,
          observedTargetTipSha: liveTip,
          queueDigestAfter: null,
        },
      };
      rebuilt.push(pending);
    }
    if (rebuilt.length === 0) return 0;
    queue = { ...queue, baseSha: liveTip };
    doc.queue = { ...doc.queue, queues: { ...doc.queue.queues, [queueKey]: queue } };
    const digestAfter = integrationQueueDigest(doc.queue);
    const sealedAt = nowIso();
    for (const pending of rebuilt) {
      seals.push(governedPendingSeal(pending, sealedAt, digestAfter));
      const binding = doc.bindings[pending.runId];
      if (isRecord(binding) && isRecord(binding.mergeTrain)) binding.mergeTrain.queueDigestAfter = digestAfter;
    }
    doc.mergeTrainDeliverySeals = seals.slice(-50);
    doc.mergeTrainDeliveryPendingSeals = remaining.slice(-50);
    appendIntegrationAudit(doc, {
      type: 'merge_train_delivery_seal_reconciled',
      actorUserId: actor.userId,
      candidateIds: rebuilt.map((pending) => pending.candidateId),
      runIds: rebuilt.map((pending) => pending.runId),
      appliedCommitShas: rebuilt.map((pending) => pending.appliedCommitSha),
      queueDigestAfter: digestAfter,
      targetTipSha: liveTip,
    });
    return rebuilt.length;
  };

  const submitDeliveryEvidence = (body, { actor } = {}) => {
    requireOwner(actor);
    if (!isRecord(body)) fail('merge_train/invalid_body', 'a JSON object body is required', 400);
    const allowed = ['repository', 'targetBranch', 'writerId', 'token', 'confirm', 'ttlMs',
      'expectedQueueDigest', 'expectedReviewAuthorizationId', 'criteria', 'negativeControls'];
    for (const key of Object.keys(body)) {
      if (!allowed.includes(key)) fail('merge_train/invalid_body_field', 'the request body contains an unsupported field', 400);
    }
    if (typeof body.repository !== 'string' || !body.repository.trim()) {
      fail('merge_train/repository_required', 'repository (local absolute path) is required', 400);
    }
    if (typeof body.targetBranch !== 'string' || !body.targetBranch.trim()) {
      fail('merge_train/target_branch_required', 'targetBranch is required', 400);
    }
    if (typeof body.writerId !== 'string' || !body.writerId.trim() || body.writerId.length > 200) {
      fail('merge_train/invalid_writer_id', 'writerId must be a non-empty string of at most 200 characters', 400);
    }
    if (!Number.isSafeInteger(body.token) || body.token < 1) {
      fail('merge_train/invalid_token', 'token must be the positive integer ownership token of the current writer lease', 400);
    }
    if (body.confirm !== true) {
      fail('merge_train/confirmation_required', 'recording merge-train delivery evidence requires confirm:true', 400);
    }
    if (body.ttlMs !== undefined && (!Number.isInteger(body.ttlMs) || body.ttlMs <= 0
      || body.ttlMs > V7_MERGE_TRAIN_DELIVERY_EVIDENCE_MAX_TTL_MS)) {
      fail('merge_train/invalid_delivery_evidence_ttl', 'ttlMs must be a positive integer no larger than 24h', 400);
    }
    if (typeof body.expectedQueueDigest !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(body.expectedQueueDigest)) {
      fail('merge_train/expected_queue_digest_required', 'expectedQueueDigest must be the sha256:<64 hex> digest of the queue state being bound', 400);
    }
    if (typeof body.expectedReviewAuthorizationId !== 'string' || !/^mtrev_[a-f0-9]{1,64}$/.test(body.expectedReviewAuthorizationId)) {
      fail('merge_train/expected_review_authorization_required', 'expectedReviewAuthorizationId must name the live composed-candidate review authorization', 400);
    }
    if (!Array.isArray(body.criteria) || body.criteria.length > V7_MERGE_TRAIN_DELIVERY_EVIDENCE_MAX_MAPPINGS) {
      fail('merge_train/delivery_evidence_criteria_required', 'criteria must be an array of criterion -> trusted CI command mappings', 400);
    }
    if (!Array.isArray(body.negativeControls) || body.negativeControls.length > V7_MERGE_TRAIN_DELIVERY_EVIDENCE_MAX_MAPPINGS) {
      fail('merge_train/delivery_evidence_negative_controls_required', 'negativeControls must be an array of criterion -> trusted CI command mappings', 400);
    }
    const writerId = body.writerId.trim();
    const token = body.token;

    let repoRoot;
    try { repoRoot = realpathSync(body.repository); }
    catch { fail('merge_train/repository_missing', 'the target repository path does not exist', 400); }
    if (!statSync(repoRoot).isDirectory()) fail('merge_train/repository_invalid', 'the target repository path is not a directory', 400);
    const topTry = gitTry(repoRoot, ['rev-parse', '--show-toplevel']);
    if (topTry.error || topTry.status !== 0) fail('merge_train/repository_invalid', 'the target repository path is not a git repository', 400);
    const topReal = realpathSync(String(topTry.stdout).trim());
    if (topReal !== repoRoot) fail('merge_train/repository_not_root', 'the target repository path must be the git worktree root', 400);
    let canonicalRepository;
    let targetBranch;
    try { canonicalRepository = normalizeRepository(repoRoot); targetBranch = normalizeTargetBranch(body.targetBranch); }
    catch (error) { throw fromQueueError(error); }
    const target = { repository: canonicalRepository, targetBranch };

    if (mergeTrainInFlight) fail('merge_train/in_progress', 'another merge train run is already in progress in this runtime', 409);

    const doc = loadDoc();
    const queue = getIntegrationQueue(doc.queue, target);
    if (!queue) fail('merge_train/queue_missing', 'no integration queue exists for this repository and targetBranch', 409);
    const at = clockMs();
    try { assertQueueWriterAuthority(queue, { writerId, token, now: at }); }
    catch (error) { throw mergeTrainError(error); }
    const queueDigest = integrationQueueDigest(doc.queue);
    if (body.expectedQueueDigest !== queueDigest) {
      fail('merge_train/queue_changed_review_required',
        'the persisted integration queue changed since it was read; read the current queue digest and review again',
        409, { currentQueueDigest: queueDigest });
    }

    let policy = null;
    try {
      if (mergeTrainProvider && typeof mergeTrainProvider.policy === 'function') policy = mergeTrainProvider.policy({ repository: canonicalRepository, targetBranch, actor });
      else if (localCIGateProviderInstance && typeof localCIGateProviderInstance.getPolicy === 'function') policy = localCIGateProviderInstance.getPolicy();
    } catch { fail('merge_train/policy_unavailable', 'the owner-configured Local CI merge policy could not be read', 409); }
    if (!isRecord(policy)) {
      fail('merge_train/policy_missing', 'an owner-configured Local CI merge policy is required before delivery evidence can be bound', 409, {
        missingProducers: ['owner_policy'],
      });
    }

    const liveTip = readTargetRef(repoRoot, targetBranch);
    if (!liveTip) fail('merge_train/target_ref_missing', 'the target branch ref could not be read', 409);
    if (liveTip !== queue.baseSha) {
      fail('merge_train/queue_base_stale',
        'the queue base does not equal the live target tip; the queue must observe the current base before delivery evidence can be bound',
        409, { queueBaseSha: queue.baseSha, liveTargetTipSha: liveTip });
    }
    const queuedIds = queue.candidateOrder.filter((candidateId) => queue.candidates[candidateId]?.status === 'queued');
    if (queuedIds.length === 0) fail('merge_train/no_queued_candidates', 'there are no queued candidates to bind delivery evidence to', 409);
    if (queuedIds.length > 200) fail('merge_train/too_many_candidates', 'at most 200 queued candidates may be bound at once', 409);

    const review = findMergeTrainReviewAuthorization(doc, {
      repository: canonicalRepository, targetBranch, baseSha: liveTip, policy, nowMs: at, queueDigest,
    });
    if (!review) {
      fail('merge_train/composed_review_required',
        'a live owner composed-candidate review authorization is required before delivery evidence can be bound',
        409, { missingProducers: ['composed_candidate_owner_review'], requiredAction: 'POST /api/v1/v7/local-ci/merge-train/review' });
    }
    if (review.authorizationId !== body.expectedReviewAuthorizationId) {
      fail('merge_train/delivery_evidence_review_mismatch',
        'expectedReviewAuthorizationId does not match the live composed-candidate review authorization for the current queue state',
        409, { currentReviewAuthorizationId: review.authorizationId });
    }
    const entries = deliveryEvidenceQueuedEntries(doc, queue, queuedIds, review, canonicalRepository, targetBranch);
    if (!entries) {
      fail('merge_train/delivery_evidence_review_incomplete',
        'the live review authorization does not cover every currently queued candidate/tree/run', 409);
    }
    const config = deliveryEvidenceConfigFor(mergeTrainProvider);
    if (!config) {
      fail('merge_train/delivery_evidence_unavailable',
        'no trusted merge-train CI command config is available to bind delivered criterion checks',
        409, { missingProducers: ['merge_train_delivery_evidence_config'] });
    }
    const runsByRunId = new Map();
    for (const entry of entries) {
      const run = lifecycle.getRun(entry.runId);
      if (run.status !== 'ready_for_integration' || run.stop) {
        fail('merge_train/composed_review_candidate_not_ready', 'only ready_for_integration, non-stopped lifecycle runs may be bound', 409, { candidateId: entry.candidateId });
      }
      runsByRunId.set(entry.runId, run);
    }
    let mappings;
    try {
      mappings = normalizeDeliveryEvidenceSubmission({ body, commands: config.commands, entries, runsByRunId });
    } catch (error) { throw fromDeliveryEvidenceError(error); }

    const approvedAt = nowIso();
    const ttlMs = Number.isInteger(body.ttlMs) ? body.ttlMs : V7_MERGE_TRAIN_DELIVERY_EVIDENCE_DEFAULT_TTL_MS;
    const expiresAt = new Date(Date.parse(approvedAt) + ttlMs).toISOString();
    const record = {
      schema: V7_MERGE_TRAIN_DELIVERY_EVIDENCE_SCHEMA,
      authorizationId: `mtevd_${randomBytes(9).toString('hex')}`,
      actorUserId: actor.userId,
      role: 'owner',
      repository: canonicalRepository,
      targetBranch,
      baseSha: liveTip,
      queueDigest,
      policyId: policy.policyId,
      policyVersion: policy.version,
      policyDigest: localCISha256(policy),
      reviewAuthorizationId: review.authorizationId,
      configDigest: config.configDigest,
      suiteId: config.suiteId,
      approvedAt,
      expiresAt,
      entries,
      criteria: mappings.criteria,
      negativeControls: mappings.negativeControls,
      source: 'owner-explicit-merge-train-delivery-evidence',
    };
    const existing = Array.isArray(doc.mergeTrainDeliveryEvidenceAuthorizations)
      ? doc.mergeTrainDeliveryEvidenceAuthorizations.filter(isRecord) : [];
    const live = existing.filter((item) => Number.isFinite(Date.parse(item.expiresAt)) && Date.parse(item.expiresAt) > at);
    live.push(record);
    doc.mergeTrainDeliveryEvidenceAuthorizations = live.slice(-25);
    appendIntegrationAudit(doc, {
      type: 'merge_train_delivery_evidence_approved',
      actorUserId: actor.userId,
      authorizationId: record.authorizationId,
      reviewAuthorizationId: review.authorizationId,
      queueDigest,
      policyDigest: record.policyDigest,
      configDigest: record.configDigest,
      candidateIds: [...queuedIds],
      criterionMappingCount: mappings.criteria.length,
      negativeControlCount: mappings.negativeControls.length,
      expiresAt,
    });
    saveDoc(doc);
    return {
      ok: true,
      schema: V7_MERGE_TRAIN_DELIVERY_EVIDENCE_SCHEMA,
      authorizationId: record.authorizationId,
      deliveryEvidence: record,
      queueDigest,
      liveTipSha: liveTip,
      queueBaseSha: queue.baseSha,
      expiresAt,
    };
  };

  // ---- owner composed-candidate review authorization -----------------------
  // The owner explicitly reviews the EXACT currently queued change set at the
  // current queue base/policy and records that decision server-side. It is
  // never derived from a request-supplied reviewer and never copied from a
  // source-candidate lifecycle review: the reviewer identity is the verified
  // session owner (v7LcActor), bound to the persisted queue digest, base,
  // policy digest and each source candidate commit/tree.
  //
  // The real provider materialises an exact-composed-commit review record from
  // this authorization at gate time (commitSha = the composed commit produced
  // from the reviewed sources). The w781 owner policy decides whether a
  // single-owner self-review/self-authorization is allowed.
  const reviewMergeTrain = (body, { actor } = {}) => {
    requireOwner(actor);
    if (!isRecord(body)) fail('merge_train/invalid_body', 'a JSON object body is required', 400);
    const allowed = ['repository', 'targetBranch', 'writerId', 'token', 'confirm', 'ttlMs', 'expectedQueueDigest'];
    for (const key of Object.keys(body)) {
      if (!allowed.includes(key)) fail('merge_train/invalid_body_field', 'the request body contains an unsupported field', 400);
    }
    if (typeof body.repository !== 'string' || !body.repository.trim()) {
      fail('merge_train/repository_required', 'repository (local absolute path) is required', 400);
    }
    if (typeof body.targetBranch !== 'string' || !body.targetBranch.trim()) {
      fail('merge_train/target_branch_required', 'targetBranch is required', 400);
    }
    if (typeof body.writerId !== 'string' || !body.writerId.trim() || body.writerId.length > 200) {
      fail('merge_train/invalid_writer_id', 'writerId must be a non-empty string of at most 200 characters', 400);
    }
    if (!Number.isSafeInteger(body.token) || body.token < 1) {
      fail('merge_train/invalid_token', 'token must be the positive integer ownership token of the current writer lease', 400);
    }
    if (body.confirm !== true) {
      fail('merge_train/confirmation_required', 'recording a composed-candidate review requires confirm:true', 400);
    }
    if (body.ttlMs !== undefined && (!Number.isInteger(body.ttlMs) || body.ttlMs <= 0 || body.ttlMs > V7_MERGE_TRAIN_REVIEW_MAX_TTL_MS)) {
      fail('merge_train/invalid_review_ttl', 'ttlMs must be a positive integer no larger than 24h', 400);
    }
    if (typeof body.expectedQueueDigest !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(body.expectedQueueDigest)) {
      fail('merge_train/expected_queue_digest_required', 'expectedQueueDigest must be the sha256:<64 hex> digest of the queue state being reviewed', 400);
    }
    const writerId = body.writerId.trim();
    const token = body.token;

    let repoRoot;
    try { repoRoot = realpathSync(body.repository); }
    catch { fail('merge_train/repository_missing', 'the target repository path does not exist', 400); }
    if (!statSync(repoRoot).isDirectory()) fail('merge_train/repository_invalid', 'the target repository path is not a directory', 400);
    const topTry = gitTry(repoRoot, ['rev-parse', '--show-toplevel']);
    if (topTry.error || topTry.status !== 0) fail('merge_train/repository_invalid', 'the target repository path is not a git repository', 400);
    const topReal = realpathSync(String(topTry.stdout).trim());
    if (topReal !== repoRoot) fail('merge_train/repository_not_root', 'the target repository path must be the git worktree root', 400);
    let canonicalRepository;
    let targetBranch;
    try { canonicalRepository = normalizeRepository(repoRoot); targetBranch = normalizeTargetBranch(body.targetBranch); }
    catch (error) { throw fromQueueError(error); }
    const target = { repository: canonicalRepository, targetBranch };

    if (mergeTrainInFlight) fail('merge_train/in_progress', 'another merge train run is already in progress in this runtime', 409);

    const doc = loadDoc();
    const queue = getIntegrationQueue(doc.queue, target);
    if (!queue) fail('merge_train/queue_missing', 'no integration queue exists for this repository and targetBranch', 409);
    const at = clockMs();
    try { assertQueueWriterAuthority(queue, { writerId, token, now: at }); }
    catch (error) { throw mergeTrainError(error); }

    const queueDigest = integrationQueueDigest(doc.queue);
    if (body.expectedQueueDigest !== queueDigest) {
      fail('merge_train/queue_changed_review_required',
        'the persisted integration queue changed since it was read; read the current queue digest and review again',
        409, { currentQueueDigest: queueDigest });
    }

    let policy = null;
    try {
      if (localCIGateProviderInstance && typeof localCIGateProviderInstance.getPolicy === 'function') {
        policy = localCIGateProviderInstance.getPolicy();
      }
    } catch { fail('merge_train/policy_unavailable', 'the owner-configured Local CI merge policy could not be read', 409); }
    if (!isRecord(policy)) {
      fail('merge_train/policy_missing', 'an owner-configured Local CI merge policy is required before a composed-candidate review', 409, {
        missingProducers: ['owner_policy'],
      });
    }

    const liveTip = readTargetRef(repoRoot, targetBranch);
    if (!liveTip) fail('merge_train/target_ref_missing', 'the target branch ref could not be read', 409);
    if (liveTip !== queue.baseSha) {
      fail('merge_train/queue_base_stale',
        'the queue base does not equal the live target tip; the queue must observe the current base before this state can be reviewed',
        409, { queueBaseSha: queue.baseSha, liveTargetTipSha: liveTip });
    }

    const queuedIds = queue.candidateOrder.filter((candidateId) => queue.candidates[candidateId]?.status === 'queued');
    if (queuedIds.length === 0) fail('merge_train/no_queued_candidates', 'there are no queued candidates to review', 409);
    if (queuedIds.length > 200) fail('merge_train/too_many_candidates', 'at most 200 queued candidates may be reviewed at once', 409);

    const runIdForCandidate = new Map();
    for (const [runId, binding] of Object.entries(doc.bindings)) {
      if (!isRecord(binding)) continue;
      if (binding.repository === canonicalRepository && binding.targetBranch === targetBranch) {
        runIdForCandidate.set(binding.candidateId, runId);
      }
    }
    const entries = [];
    for (const candidateId of queuedIds) {
      const candidate = queue.candidates[candidateId];
      const runId = runIdForCandidate.get(candidateId);
      if (!runId) {
        fail('merge_train/composed_review_candidate_unbound', 'a queued candidate has no lifecycle run binding to review', 409, { candidateId });
      }
      let run;
      try { run = lifecycle.getRun(runId); } catch {
        fail('merge_train/composed_review_candidate_unbound', 'the lifecycle run for a queued candidate could not be read', 409, { candidateId });
      }
      if (run.status !== 'ready_for_integration' || run.stop) {
        fail('merge_train/composed_review_candidate_not_ready',
          'only a ready_for_integration, non-stopped lifecycle run may be reviewed for the merge train',
          409, { candidateId, status: run.status ?? null });
      }
      const lastResult = isRecord(run.reviewState) ? run.reviewState.lastResult : null;
      if (!(isRecord(lastResult) && lastResult.verdict === 'pass' && run.reviewState?.needsRereview !== true)) {
        fail('merge_train/composed_review_source_not_reviewed',
          'the source candidate has no current passing lifecycle review receipt', 409, { candidateId });
      }
      const treeTry = gitTry(repoRoot, ['rev-parse', '--verify', '--quiet', `${candidate.candidateSha}^{tree}`]);
      if (treeTry.error || treeTry.status !== 0) {
        fail('merge_train/composed_review_candidate_missing', 'the candidate commit/tree is not present in the target repository', 409, { candidateId });
      }
      const candidateTree = String(treeTry.stdout ?? '').trim().toLowerCase();
      if (!SHA_RE.test(candidateTree)) {
        fail('merge_train/composed_review_candidate_missing', 'the candidate tree could not be resolved', 409, { candidateId });
      }
      entries.push({
        candidateId,
        candidateSha: candidate.candidateSha,
        treeHash: candidateTree,
        candidateBaseSha: candidate.baseSha ?? null,
      });
    }

    const approvedAt = nowIso();
    const ttlMs = Number.isInteger(body.ttlMs) ? body.ttlMs : V7_MERGE_TRAIN_REVIEW_DEFAULT_TTL_MS;
    const expiresAt = new Date(Date.parse(approvedAt) + ttlMs).toISOString();
    const review = {
      schema: V7_MERGE_TRAIN_REVIEW_SCHEMA,
      authorizationId: `mtrev_${randomBytes(9).toString('hex')}`,
      actorUserId: actor.userId,
      role: 'owner',
      repository: canonicalRepository,
      targetBranch,
      baseSha: liveTip,
      queueDigest,
      policyId: policy.policyId,
      policyVersion: policy.version,
      policyDigest: localCISha256(policy),
      approvedAt,
      expiresAt,
      candidateIds: [...queuedIds],
      entries,
      source: 'owner-explicit-composed-candidate-review',
    };
    const existing = Array.isArray(doc.mergeTrainReviewAuthorizations)
      ? doc.mergeTrainReviewAuthorizations.filter(isRecord) : [];
    const live = existing.filter((item) => Number.isFinite(Date.parse(item.expiresAt)) && Date.parse(item.expiresAt) > at);
    live.push(review);
    doc.mergeTrainReviewAuthorizations = live.slice(-25);
    appendIntegrationAudit(doc, {
      type: 'merge_train_composed_review_approved',
      actorUserId: actor.userId,
      authorizationId: review.authorizationId,
      baseSha: liveTip,
      queueDigest,
      policyDigest: review.policyDigest,
      candidateIds: [...queuedIds],
      expiresAt,
    });
    saveDoc(doc);
    return {
      ok: true,
      schema: V7_MERGE_TRAIN_REVIEW_SCHEMA,
      authorizationId: review.authorizationId,
      review,
      queueDigest,
      liveTipSha: liveTip,
      queueBaseSha: queue.baseSha,
      expiresAt,
    };
  };

  const runLocalMergeTrain = async (body, { actor } = {}) => {
    requireOwner(actor);
    if (!isRecord(body)) fail('merge_train/invalid_body', 'a JSON object body is required', 400);
    const allowed = ['repository', 'targetBranch', 'writerId', 'token'];
    for (const key of Object.keys(body)) {
      // Content-free: never echo an arbitrary request field name.
      if (!allowed.includes(key)) fail('merge_train/invalid_body_field', 'the request body contains an unsupported field', 400);
    }
    if (typeof body.repository !== 'string' || !body.repository.trim()) {
      fail('merge_train/repository_required', 'repository (local absolute path) is required', 400);
    }
    if (typeof body.targetBranch !== 'string' || !body.targetBranch.trim()) {
      fail('merge_train/target_branch_required', 'targetBranch is required', 400);
    }
    if (typeof body.writerId !== 'string' || !body.writerId.trim() || body.writerId.length > 200) {
      fail('merge_train/invalid_writer_id', 'writerId must be a non-empty string of at most 200 characters', 400);
    }
    if (!Number.isSafeInteger(body.token) || body.token < 1) {
      fail('merge_train/invalid_token', 'token must be the positive integer ownership token of the current writer lease', 400);
    }
    const writerId = body.writerId.trim();
    const token = body.token;

    let repoRoot;
    try { repoRoot = realpathSync(body.repository); }
    catch { fail('merge_train/repository_missing', 'the target repository path does not exist', 400); }
    if (!statSync(repoRoot).isDirectory()) fail('merge_train/repository_invalid', 'the target repository path is not a directory', 400);
    const topTry = gitTry(repoRoot, ['rev-parse', '--show-toplevel']);
    if (topTry.error || topTry.status !== 0) fail('merge_train/repository_invalid', 'the target repository path is not a git repository', 400);
    const topReal = realpathSync(String(topTry.stdout).trim());
    if (topReal !== repoRoot) fail('merge_train/repository_not_root', 'the target repository path must be the git worktree root', 400);
    let canonicalRepository;
    let targetBranch;
    try { canonicalRepository = normalizeRepository(repoRoot); targetBranch = normalizeTargetBranch(body.targetBranch); }
    catch (error) { throw fromQueueError(error); }
    const target = { repository: canonicalRepository, targetBranch };

    if (mergeTrainInFlight) {
      fail('merge_train/in_progress', 'another merge train run is already in progress in this runtime', 409);
    }

    const doc = loadDoc();
    let queueBefore = getIntegrationQueue(doc.queue, target);
    if (!queueBefore) fail('merge_train/queue_missing', 'no integration queue exists for this repository and targetBranch', 409);
    const at = clockMs();
    try { assertQueueWriterAuthority(queueBefore, { writerId, token, now: at }); }
    catch (error) { throw mergeTrainError(error); }

    const provider = mergeTrainProvider;
    const missingProducers = mergeTrainMissingProducers(provider);
    if (missingProducers.length > 0) {
      fail('merge_train/provider_unconfigured',
        `no trusted merge-train provider is configured; missing server-side producer(s): ${missingProducers.join(', ')}`,
        409, { missingProducers });
    }

    let policy = null;
    try {
      if (typeof provider.policy === 'function') policy = provider.policy({ repository: canonicalRepository, targetBranch, actor });
      else if (isRecord(provider.policy)) policy = provider.policy;
      else if (localCIGateProviderInstance && typeof localCIGateProviderInstance.getPolicy === 'function') {
        policy = localCIGateProviderInstance.getPolicy();
      }
    } catch { fail('merge_train/policy_unavailable', 'the owner-configured Local CI merge policy could not be read', 409); }
    if (!isRecord(policy)) {
      fail('merge_train/policy_missing', 'an owner-configured Local CI merge policy is required for the merge train', 409, {
        missingProducers: ['owner_policy'],
      });
    }

    // W821 — recover the crash window AFTER the ref move but BEFORE the
    // post-train seal write: a gate-time pending snapshot whose exact composed
    // commit is now really in the target ref (git tree/parent/ancestry
    // verified) is converted to a seal. A pending snapshot whose ref has NOT
    // moved is never delivered (ref check).
    if (mergeTrainDeliveryEvidenceGoverned()) {
      const reconcileConfig = deliveryEvidenceConfigFor(provider);
      if (reconcileConfig) {
        const reconciledCount = reconcilePendingGovernedDelivery({
          doc, repoRoot, targetBranch, target, actor, policy, config: reconcileConfig,
        });
        if (reconciledCount > 0) {
          saveDoc(doc);
          queueBefore = getIntegrationQueue(doc.queue, target);
        }
      }
    }

    const bindingByCandidate = new Map();
    for (const [runId, binding] of Object.entries(doc.bindings)) {
      if (!isRecord(binding)) continue;
      if (binding.repository !== canonicalRepository || binding.targetBranch !== targetBranch) continue;
      bindingByCandidate.set(binding.candidateId, { runId, binding });
    }
    const baseAdmission = provider.admission;
    let admission = baseAdmission;
    if (typeof baseAdmission === 'function') {
      admission = async (admissionArgs) => {
        const record = bindingByCandidate.get(admissionArgs?.candidate?.id) ?? null;
        let run = null;
        if (record) {
          try { run = lifecycle.getRun(record.runId); } catch { run = null; }
        }
        return baseAdmission({
          ...admissionArgs,
          runId: record?.runId ?? null,
          binding: record?.binding ?? null,
          run,
          actor,
        });
      };
    }

    // Optional trusted provider preflight: lets the real server-owned provider
    // fail closed with an explicit code BEFORE the adapter runs any CI/git work
    // (e.g. an owner composed-candidate review authorization is missing for the
    // current queue state/base/policy). Injected test providers without a
    // preflight keep the W805 behaviour unchanged.
    if (typeof provider.preflight === 'function') {
      let preflightResult;
      try {
        preflightResult = await provider.preflight({
          repository: canonicalRepository,
          targetBranch,
          queueState: doc.queue,
          liveTipSha: readTargetRef(repoRoot, targetBranch),
          policy,
          now: at,
          actor,
        });
      } catch {
        fail('merge_train/provider_preflight_failed', 'the trusted merge-train provider preflight could not be evaluated', 409);
      }
      if (isRecord(preflightResult) && preflightResult.ok === false) {
        fail(
          typeof preflightResult.code === 'string' && preflightResult.code ? preflightResult.code : 'merge_train/preflight_failed',
          typeof preflightResult.message === 'string' ? preflightResult.message.slice(0, 500) : 'the trusted merge-train provider preflight refused the run',
          409,
          isRecord(preflightResult.details) ? preflightResult.details : {},
        );
      }
    }

    // W813 — governed composed-delivery evidence precondition (BEFORE any CI or
    // ref work). The immutable evidence inputs are the owner-recorded explicit
    // criterion -> trusted CI command mappings, bound to this exact queue
    // digest / base / policy / composed-candidate review / candidate entries /
    // trusted CI config with a TTL. Missing/stale inputs fail closed with the
    // exact missing producer + blocker codes. The actual measured check results
    // are derived later, from the real CI result, before the ref may move.
    if (mergeTrainDeliveryEvidenceGoverned()) {
      const governedQueuedIds = queueBefore.candidateOrder
        .filter((candidateId) => queueBefore.candidates[candidateId]?.status === 'queued');
      if (governedQueuedIds.length > 0) {
        const config = deliveryEvidenceConfigFor(provider);
        if (!config) {
          fail('merge_train/delivery_evidence_unavailable',
            'governed lifecycle delivery requires a trusted merge-train CI command config for the delivery-evidence workflow',
            409, { missingProducers: ['merge_train_delivery_evidence_config'], evidenceGatePolicy: lifecycle.evidenceGatePolicy ?? 'governed' });
        }
        const governedQueueDigest = integrationQueueDigest(doc.queue);
        const governedLiveTip = readTargetRef(repoRoot, targetBranch);
        const governedReview = findMergeTrainReviewAuthorization(doc, {
          repository: canonicalRepository, targetBranch, baseSha: governedLiveTip, policy, nowMs: at, queueDigest: governedQueueDigest,
        });
        const governedEntries = governedReview
          ? deliveryEvidenceQueuedEntries(doc, queueBefore, governedQueuedIds, governedReview, canonicalRepository, targetBranch) : null;
        const foundEvidence = findActiveDeliveryEvidenceAuthorization(doc, {
          repository: canonicalRepository, targetBranch,
          queueDigest: governedQueueDigest, baseSha: governedLiveTip,
          policyDigest: localCISha256(policy),
          reviewAuthorizationId: governedReview?.authorizationId ?? null,
          configDigest: config.configDigest, suiteId: config.suiteId,
          entries: governedEntries ?? [], nowMs: at, actorUserId: actor.userId,
        });
        if (!foundEvidence.authorization) {
          fail('merge_train/lifecycle_delivery_evidence_required',
            'governed lifecycle delivery requires a live owner delivery-evidence authorization bound to the exact queue state/base/policy/review/candidates and trusted CI config',
            409, {
              missingProducers: ['lifecycle_delivery_evidence_authorization'],
              blockerCodes: foundEvidence.blockerCodes,
              requiredAction: 'POST /api/v1/v7/local-ci/merge-train/delivery-evidence',
              evidenceGatePolicy: lifecycle.evidenceGatePolicy ?? 'governed',
            });
        }
      }
    }

    // W813 — gateInputFor wrapper: after the trusted CI runner has measured the
    // exact composed attempt and before the w781 gate may move the ref, derive
    // the governed lifecycle delivery checks/options from the ACTUAL measured
    // CI result and require the unchanged IMM-02 adapter gate to pass against
    // the prospective composed delivered lifecycle doc + post-train queue state.
    const baseGateInputFor = provider.gateInputFor;
    const governedGateInputFor = async (ctx) => {
      const gateInput = await baseGateInputFor(ctx);
      if (!mergeTrainDeliveryEvidenceGoverned()) return gateInput;
      const currentDoc = loadDoc();
      const config = deliveryEvidenceConfigFor(provider);
      if (!config) throw new Error('merge_train/governed_delivery_gate_blocked:delivery_evidence_config_missing');
      const governedQueueDigest = integrationQueueDigest(currentDoc.queue);
      const review = findMergeTrainReviewAuthorization(currentDoc, {
        targetBranch: ctx.targetBranch ?? ctx.branch, baseSha: ctx.baseSha, policy: ctx.policy,
        nowMs: clockMs(), queueDigest: governedQueueDigest,
        entries: Array.isArray(ctx.entries) ? ctx.entries : null,
      });
      if (!review) throw new Error('merge_train/governed_delivery_gate_blocked:composed_review_missing');
      const authorizationNowMs = clockMs();
      const policyDigestAtGate = localCISha256(ctx.policy ?? policy);
      const found = findActiveDeliveryEvidenceAuthorization(currentDoc, {
        repository: canonicalRepository, targetBranch,
        queueDigest: governedQueueDigest, baseSha: ctx.baseSha,
        policyDigest: policyDigestAtGate,
        reviewAuthorizationId: review.authorizationId,
        configDigest: config.configDigest, suiteId: config.suiteId,
        entries: [], nowMs: authorizationNowMs, actorUserId: review.actorUserId,
      }, { checkEntries: false });
      const blockers = [...found.blockerCodes];
      if (!found.authorization) {
        throw new Error(`merge_train/governed_delivery_gate_blocked:${[...new Set(blockers)].slice(0, 20).join(',')}`);
      }
      const authorization = found.authorization;
      const savedByCandidate = new Map((Array.isArray(authorization.entries) ? authorization.entries : [])
        .filter(isRecord).map((entry) => [entry.candidateId, entry]));
      const attemptEntries = [];
      const runsByRunId = new Map();
      for (const entry of Array.isArray(ctx.entries) ? ctx.entries : []) {
        const record = bindingByCandidate.get(entry.candidateId) ?? null;
        const saved = savedByCandidate.get(entry.candidateId) ?? null;
        if (!record || !saved) { blockers.push('delivery_evidence_candidate_changed'); continue; }
        if (saved.candidateSha !== entry.sourceCommitSha || saved.treeHash !== entry.sourceTreeHash) {
          blockers.push('delivery_evidence_candidate_changed');
          continue;
        }
        const run = lifecycle.getRun(record.runId);
        runsByRunId.set(record.runId, run);
        attemptEntries.push({ ...entry, runId: record.runId });
      }
      const derived = buildAttemptDeliveryEvidence({
        authorization, ciResult: ctx.ciResult, commands: config.commands,
        configDigest: config.configDigest, policyDigest: policyDigestAtGate,
        entries: attemptEntries, runsByRunId,
      });
      const queueNow = getIntegrationQueue(currentDoc.queue, target);
      const queueKey = integrationTargetKey(target);
      const queueState = currentDoc.queue.queues[queueKey];
      if (!queueNow || !queueState) throw new Error('merge_train/governed_delivery_gate_blocked:queue_state_missing');
      const gateValidated = [];
      for (const entry of attemptEntries) {
        const per = derived.perCandidate[entry.candidateId];
        if (!per || per.errors.length > 0 || !per.options) {
          blockers.push(...(per?.errors ?? ['delivery_evidence_derivation_failed']));
          continue;
        }
        const candidate = queueNow.candidates[entry.candidateId];
        if (!candidate) { blockers.push('delivery_evidence_candidate_missing'); continue; }
        let actualTree = null;
        try { actualTree = gitOut(ctx.repoRoot, ['rev-parse', `${entry.appliedCommitSha}^{tree}`]).toLowerCase(); } catch { actualTree = null; }
        if (actualTree !== entry.appliedTreeHash) { blockers.push('delivery_evidence_composed_tree_mismatch'); continue; }
        const prospectiveCandidateSha = candidate.baseSha === entry.parentSha
          ? candidate.candidateSha : entry.appliedCommitSha;
        const checkNames = per.deliveryChecks.map((check) => check.name);
        const prospectiveQueue = {
          ...currentDoc.queue,
          queues: {
            ...currentDoc.queue.queues,
            [queueKey]: {
              ...queueState,
              baseSha: entry.appliedCommitSha,
              candidates: {
                ...queueState.candidates,
                [entry.candidateId]: {
                  ...candidate, status: 'integrated', candidateSha: prospectiveCandidateSha, baseSha: entry.parentSha,
                  integrated: {
                    candidateSha: prospectiveCandidateSha, baseSha: entry.parentSha,
                    integratedSha: entry.appliedCommitSha, checks: per.deliveryChecks,
                  },
                },
              },
            },
          },
        };
        const prospectiveState = {
          ...currentDoc, queue: prospectiveQueue,
          bindings: {
            ...currentDoc.bindings,
            [entry.runId]: {
              ...(currentDoc.bindings[entry.runId] ?? {}),
              candidateSha: prospectiveCandidateSha, baseSha: entry.parentSha,
              integratedSha: entry.appliedCommitSha, verifiedRefSha: entry.appliedCommitSha,
            },
          },
        };
        const delivery = {
          integratedSha: entry.appliedCommitSha, verifiedRefSha: entry.appliedCommitSha,
          repository: canonicalRepository, targetBranch, candidateId: entry.candidateId,
          baseSha: entry.parentSha, checks: per.deliveryChecks.map(({ name, passed }) => ({ name, passed })),
        };
        let gate;
        try {
          gate = lifecycle.checkDeliveryEvidenceGate(entry.runId, {
            delivery, evidenceGate: per.options, integrationState: prospectiveState,
            prospective: { candidateSha: prospectiveCandidateSha, baseSha: entry.parentSha, checks: checkNames },
          });
        } catch (error) {
          blockers.push(`evidence_gate_error:${typeof error?.code === 'string' ? error.code : 'evaluation_failed'}`);
          continue;
        }
        if (!gate || gate.allowed !== true) {
          blockers.push(...(Array.isArray(gate?.blockerCodes) && gate.blockerCodes.length > 0 ? gate.blockerCodes : ['evidence_gate_blocked']));
          continue;
        }
        gateValidated.push({ entry, per, prospectiveCandidateSha });
      }
      if (blockers.length > 0) {
        throw new Error(`merge_train/governed_delivery_gate_blocked:${[...new Set(blockers)].slice(0, 20).join(',')}`);
      }
      // W821 / W820-F1: the governed gate just passed while the authorization
      // was LIVE (authorizationNowMs). Persist the exact gate-time result as a
      // pending seal BEFORE returning to the w781 gate / ref move. It is bound
      // to the exact trainId/round/applied commit/tree/parent/base/queue digest/
      // policy/review/actor/checks/options. Re-load + digest re-check make the
      // write concurrency-safe against any other persisted queue mutation.
      if (gateValidated.length > 0) {
        const capturedAtIso = new Date(authorizationNowMs).toISOString();
        const capturedExpiryMs = Date.parse(authorization.expiresAt);
        if (!Number.isFinite(capturedExpiryMs) || !(authorizationNowMs < capturedExpiryMs)) {
          throw new Error('merge_train/governed_delivery_gate_blocked:delivery_evidence_expired');
        }
        const pendingRecords = gateValidated.map(({ entry, per, prospectiveCandidateSha }) => ({
          schema: V7_MERGE_TRAIN_DELIVERY_PENDING_SEAL_SCHEMA,
          pendingId: `mtpend_${randomBytes(9).toString('hex')}`,
          status: 'pending',
          repository: canonicalRepository,
          targetBranch,
          authorizationId: authorization.authorizationId,
          reviewAuthorizationId: authorization.reviewAuthorizationId,
          actorUserId: authorization.actorUserId,
          policyId: authorization.policyId ?? null,
          policyVersion: authorization.policyVersion ?? null,
          policyDigest: policyDigestAtGate,
          configDigest: config.configDigest,
          suiteId: config.suiteId,
          queueDigestBefore: governedQueueDigest,
          baseSha: ctx.baseSha,
          targetTipSha: ctx.targetTipSha ?? ctx.baseSha,
          trainId: ctx.trainId,
          round: ctx.attempt,
          candidateId: entry.candidateId,
          runId: entry.runId,
          appliedOrder: Number.isInteger(entry.order) ? entry.order : null,
          appliedCommitSha: entry.appliedCommitSha,
          appliedTreeHash: entry.appliedTreeHash,
          parentSha: entry.parentSha,
          sourceCommitSha: entry.sourceCommitSha,
          sourceTreeHash: entry.sourceTreeHash,
          prospectiveCandidateSha,
          criterionChecks: per.criterionChecks,
          checks: per.deliveryChecks.map(({ name, passed }) => ({ name, passed })),
          options: per.options,
          ciLogDigest: ctx.ciResult?.logDigest ?? null,
          gateCapturedAt: capturedAtIso,
          authorizationApprovedAt: authorization.approvedAt,
          authorizationExpiresAt: authorization.expiresAt,
        }));
        const persistDoc = loadDoc();
        if (integrationQueueDigest(persistDoc.queue) !== governedQueueDigest) {
          throw new Error('merge_train/governed_delivery_gate_blocked:queue_changed_at_gate_capture');
        }
        const existingPending = Array.isArray(persistDoc.mergeTrainDeliveryPendingSeals)
          ? persistDoc.mergeTrainDeliveryPendingSeals.filter(isRecord) : [];
        const pendingKeys = new Set(pendingRecords.map((record) => `${record.trainId}|${record.round}|${record.candidateId}|${record.appliedCommitSha}`));
        const keptPending = existingPending.filter((record) => !pendingKeys.has(
          `${record.trainId}|${record.round}|${record.candidateId}|${record.appliedCommitSha}`,
        ));
        persistDoc.mergeTrainDeliveryPendingSeals = [...keptPending, ...pendingRecords].slice(-50);
        appendIntegrationAudit(persistDoc, {
          type: 'merge_train_delivery_seal_pending',
          actorUserId: authorization.actorUserId,
          authorizationId: authorization.authorizationId,
          reviewAuthorizationId: authorization.reviewAuthorizationId,
          trainId: ctx.trainId,
          round: ctx.attempt,
          candidateIds: pendingRecords.map((record) => record.candidateId),
          pendingIds: pendingRecords.map((record) => record.pendingId),
          appliedCommitShas: pendingRecords.map((record) => record.appliedCommitSha),
          queueDigestBefore: governedQueueDigest,
          gateCapturedAt: capturedAtIso,
          authorizationExpiresAt: authorization.expiresAt,
        });
        saveDoc(persistDoc);
      }
      return gateInput;
    };

    const options = {
      queueState: doc.queue,
      repository: canonicalRepository,
      targetBranch,
      admission,
      repoRoot,
      policy,
      ciRunner: provider.ciRunner,
      gateInputFor: governedGateInputFor,
      now: at,
      writerId,
      token,
      gitBinary,
    };
    for (const key of ['config', 'commitDate', 'beforeRefUpdate', 'evidenceDir', 'maxRounds', 'keepWorktrees',
      'queueDepth', 'resourceAvailability', 'historicalFailureRates', 'conflictProbability', 'repoId']) {
      if (provider[key] !== undefined) options[key] = provider[key];
    }

    mergeTrainInFlight = true;
    try {
      let runResult;
      try { runResult = await runIntegrationQueueMergeTrain(options); }
      catch (error) { throw mergeTrainError(error); }

      const outcome = runResult.outcome;
      let state = runResult.state;
      const application = runResult.application;

      // Another writer changed the persisted queue while the async train was
      // running: do not overwrite it. (The in-process guard prevents our own
      // concurrent train calls; this catches every other persisted mutation.)
      const freshDoc = loadDoc();
      if (integrationQueueDigest(freshDoc.queue) !== outcome.queueDigestBefore) {
        fail('merge_train/queue_changed_during_run',
          'the persisted integration queue changed while the merge train was running; the returned queue state was not persisted',
          409);
      }

      const actualTip = readTargetRef(repoRoot, targetBranch);
      if (!actualTip) fail('merge_train/target_ref_missing', 'the target branch ref could not be read after the merge train', 409);
      if (actualTip !== outcome.train.tipShaAfter && !isAncestor(repoRoot, outcome.train.tipShaAfter, actualTip)) {
        fail('merge_train/target_ref_diverged', 'the target branch moved to a non-descendant commit during the merge train', 409, {
          trainTipShaAfter: outcome.train.tipShaAfter, actualTipSha: actualTip,
        });
      }

      const runIdForCandidate = new Map();
      for (const [runId, binding] of Object.entries(freshDoc.bindings)) {
        if (!isRecord(binding)) continue;
        if (binding.repository === canonicalRepository && binding.targetBranch === targetBranch) {
          runIdForCandidate.set(binding.candidateId, runId);
        }
      }

      const nextDoc = freshDoc;
      nextDoc.queue = state;
      nextDoc.targetChecks = isRecord(nextDoc.targetChecks) ? nextDoc.targetChecks : {};
      const targetKey = integrationTargetKey(target);
      let targetChecks = nextDoc.targetChecks[targetKey] ?? [];
      const atIso = nowIso();
      let effectiveQueueDigestAfter = application.queueDigestAfter;

      for (const c of outcome.candidates) {
        if (c.disposition !== 'merged') continue;
        const runId = runIdForCandidate.get(c.candidateId);
        if (!runId) fail('merge_train/projection_inconsistent', `merged queue candidate ${c.candidateId} has no lifecycle run binding`, 409);
        const binding = nextDoc.bindings[runId];
        const stateCandidate = getIntegrationCandidate(state, { ...target, candidateId: c.candidateId });
        if (!stateCandidate || stateCandidate.status !== 'integrated') {
          fail('merge_train/projection_inconsistent', `merged queue candidate ${c.candidateId} is not integrated in the returned queue state`, 409);
        }
        const appliedSha = stateCandidate.integrated?.integratedSha ?? null;
        if (appliedSha !== c.appliedCommitSha) {
          fail('merge_train/projection_inconsistent', `queue integrated commit for ${c.candidateId} differs from the train outcome`, 409);
        }
        // Trusted git re-verification before a lifecycle delivery is recorded:
        // the composed commit exists, is contained by the observed target tip,
        // and its tree is the tree the w781 gate attested.
        if (!commitExists(repoRoot, appliedSha)) {
          fail('merge_train/projection_inconsistent', `composed commit ${appliedSha} is missing from the target repository`, 409);
        }
        if (!isAncestor(repoRoot, appliedSha, actualTip)) {
          fail('merge_train/projection_inconsistent', `composed commit ${appliedSha} is not contained by the target branch tip`, 409);
        }
        const appliedTree = gitOut(repoRoot, ['rev-parse', `${appliedSha}^{tree}`]).toLowerCase();
        if (appliedTree !== c.appliedTreeHash) {
          fail('merge_train/projection_inconsistent', `composed commit ${appliedSha} tree differs from the attested train tree`, 409);
        }
        nextDoc.bindings[runId] = {
          ...(isRecord(binding) ? binding : {}),
          candidateSha: stateCandidate.candidateSha,
          baseSha: stateCandidate.integrated?.baseSha ?? stateCandidate.baseSha ?? null,
          integratedSha: appliedSha,
          verifiedRefSha: appliedSha,
          integratedAt: atIso,
          mergeTrain: {
            schema: MERGE_TRAIN_BINDING_SCHEMA,
            trainId: c.trainId,
            round: c.round,
            appliedCommitSha: appliedSha,
            mergedSha: c.mergedSha,
            gateBindingDigest: c.gateBindingDigest ?? null,
            trainTipShaAfter: outcome.train.tipShaAfter,
            observedTargetTipSha: actualTip,
            queueDigestAfter: effectiveQueueDigestAfter,
          },
        };
        targetChecks = mergeChecks(targetChecks, binding.checks ?? []);
      }
      nextDoc.targetChecks[targetKey] = targetChecks;

      // ---- W821 governed delivery seal + criterion checks ----------------
      // W820-F1: the seal is FINALIZED from the gate-time pending snapshot
      // persisted BEFORE the ref update (the governed IMM-02 gate had passed
      // while the authorization was still live). No wall-clock TTL is re-read
      // here. The snapshot must match the actual train outcome commit/tree/
      // parent and the real git object; the persisted integrated queue
      // candidate's checks are augmented with the same measured criterion
      // checks so the evidence adapter's queue cross-check sees one exact set.
      const governedDelivery = mergeTrainDeliveryEvidenceGoverned();
      const governedDrafts = new Map();
      const consumedPendingIds = new Set();
      let governedPendingAfter = Array.isArray(nextDoc.mergeTrainDeliveryPendingSeals)
        ? nextDoc.mergeTrainDeliveryPendingSeals.filter(isRecord) : [];
      if (governedDelivery && outcome.mergedCandidates.length > 0) {
        const attemptsByRound = new Map((Array.isArray(outcome.train.attempts) ? outcome.train.attempts : [])
          .map((attempt) => [attempt.round, attempt]));
        const evidenceConfig = deliveryEvidenceConfigFor(provider);
        if (!evidenceConfig) {
          fail('merge_train/projection_inconsistent', 'trusted merge-train CI command config is missing after the train', 409);
        }
        const policyDigestNow = localCISha256(policy);
        for (const c of outcome.candidates) {
          if (c.disposition !== 'merged') continue;
          const runId = runIdForCandidate.get(c.candidateId);
          const attempt = attemptsByRound.get(c.round);
          const appliedEntries = Array.isArray(attempt?.appliedEntries) ? attempt.appliedEntries : [];
          const applied = appliedEntries.find((entry) => entry.candidateId === c.candidateId) ?? null;
          if (!runId || !attempt || !applied) continue;
          const pending = governedPendingAfter.find((item) => isRecord(item)
            && item.schema === V7_MERGE_TRAIN_DELIVERY_PENDING_SEAL_SCHEMA
            && item.candidateId === c.candidateId && item.runId === runId
            && item.trainId === c.trainId && item.round === c.round
            && item.appliedCommitSha === c.appliedCommitSha
            && item.appliedTreeHash === c.appliedTreeHash
            && item.parentSha === applied.parentSha
            && item.sourceCommitSha === c.sourceCommitSha
            && item.sourceTreeHash === c.sourceTreeHash);
          if (!pending) continue;
          if (pending.repository !== canonicalRepository || pending.targetBranch !== targetBranch) continue;
          if (pending.actorUserId !== actor.userId) continue;
          if (pending.policyDigest !== policyDigestNow
            || pending.configDigest !== evidenceConfig.configDigest
            || pending.suiteId !== evidenceConfig.suiteId) continue;
          if (pending.queueDigestBefore !== outcome.queueDigestBefore) continue;
          if (pending.baseSha !== attempt.baseSha) continue;
          if (!governedPendingReviewMatches(nextDoc, pending)) continue;
          if (governedGateCaptureBlockers(pending).length > 0) continue;
          if (pending.options?.bindingFacts?.dependencies?.['git:tree'] !== pending.appliedTreeHash) continue;
          if (!governedDeliveryGitVerified(pending, repoRoot, actualTip)) continue;
          governedDrafts.set(c.candidateId, {
            pendingId: pending.pendingId,
            authorizationId: pending.authorizationId,
            reviewAuthorizationId: pending.reviewAuthorizationId,
            actorUserId: pending.actorUserId,
            trainId: c.trainId, round: c.round, candidateId: c.candidateId, runId,
            appliedCommitSha: c.appliedCommitSha, appliedTreeHash: c.appliedTreeHash,
            parentSha: applied.parentSha, sourceCommitSha: c.sourceCommitSha, sourceTreeHash: c.sourceTreeHash,
            gateBindingDigest: c.gateBindingDigest ?? pending.gateBindingDigest ?? null,
            criterionChecks: Array.isArray(pending.criterionChecks) ? pending.criterionChecks : [],
            deliveryChecks: Array.isArray(pending.checks) ? pending.checks : [],
            options: pending.options,
            ciLogDigest: pending.ciLogDigest ?? attempt.ciResult?.logDigest ?? null,
            gateCapturedAt: pending.gateCapturedAt ?? null,
            authorizationExpiresAt: pending.authorizationExpiresAt ?? null,
          });
          consumedPendingIds.add(pending.pendingId);
        }
        if (governedDrafts.size > 0) {
          const queueKeyValue = integrationTargetKey(target);
          const currentQueue = state.queues[queueKeyValue];
          if (currentQueue) {
            const candidates = { ...currentQueue.candidates };
            let changed = false;
            for (const [candidateId, draft] of governedDrafts) {
              const current = candidates[candidateId];
              if (!current || !isRecord(current.integrated)) continue;
              const existingChecks = Array.isArray(current.integrated.checks) ? current.integrated.checks : [];
              const have = new Set(existingChecks.map((check) => check?.name));
              const extra = draft.criterionChecks.filter((check) => !have.has(check.name) && !check.name.startsWith('merge-train:'));
              candidates[candidateId] = {
                ...current,
                integrated: { ...current.integrated, checks: [...existingChecks, ...extra] },
              };
              changed = true;
            }
            if (changed) {
              state = {
                ...state,
                queues: { ...state.queues, [queueKeyValue]: { ...currentQueue, candidates } },
              };
              nextDoc.queue = state;
              effectiveQueueDigestAfter = integrationQueueDigest(state);
              const seals = Array.isArray(nextDoc.mergeTrainDeliverySeals) ? [...nextDoc.mergeTrainDeliverySeals] : [];
              for (const draft of governedDrafts.values()) {
                seals.push({
                  schema: V7_MERGE_TRAIN_DELIVERY_SEAL_SCHEMA,
                  sealId: `mtseal_${randomBytes(9).toString('hex')}`,
                  authorizationId: draft.authorizationId,
                  reviewAuthorizationId: draft.reviewAuthorizationId,
                  actorUserId: draft.actorUserId,
                  trainId: draft.trainId, round: draft.round,
                  candidateId: draft.candidateId, runId: draft.runId,
                  appliedCommitSha: draft.appliedCommitSha, appliedTreeHash: draft.appliedTreeHash,
                  parentSha: draft.parentSha,
                  sourceCommitSha: draft.sourceCommitSha, sourceTreeHash: draft.sourceTreeHash,
                  queueDigestBefore: outcome.queueDigestBefore,
                  queueDigestAfter: effectiveQueueDigestAfter,
                  gateBindingDigest: draft.gateBindingDigest,
                  checks: draft.deliveryChecks.map(({ name, passed }) => ({ name, passed })),
                  options: draft.options,
                  ciLogDigest: draft.ciLogDigest,
                  gateCapturedAt: draft.gateCapturedAt,
                  authorizationExpiresAt: draft.authorizationExpiresAt,
                  sealedAt: atIso,
                });
              }
              nextDoc.mergeTrainDeliverySeals = seals.slice(-50);
              for (const draft of governedDrafts.values()) {
                const bindingNow = nextDoc.bindings[draft.runId];
                if (isRecord(bindingNow) && isRecord(bindingNow.mergeTrain)) {
                  nextDoc.bindings[draft.runId] = {
                    ...bindingNow,
                    mergeTrain: { ...bindingNow.mergeTrain, queueDigestAfter: effectiveQueueDigestAfter },
                  };
                }
              }
            }
          }
        }
      }
      // Consumed snapshots become seals above; any remaining snapshot captured
      // for THIS run's pre-train queue state that did not match a real merged
      // (git-verified) candidate is discarded: it can never authorize a later
      // train or a changed queue.
      if (governedDelivery) {
        if (consumedPendingIds.size > 0) {
          governedPendingAfter = governedPendingAfter.filter((item) => !consumedPendingIds.has(item.pendingId));
        }
        governedPendingAfter = governedPendingAfter.filter((item) => item.queueDigestBefore !== outcome.queueDigestBefore);
        nextDoc.mergeTrainDeliveryPendingSeals = governedPendingAfter.slice(-50);
      }

      const summary = {
        schema: MERGE_TRAIN_RUN_SCHEMA,
        version: 1,
        at: atIso,
        actorUserId: actor.userId,
        train: {
          status: outcome.train.status,
          stopReason: outcome.train.stopReason ?? null,
          baseShaBefore: outcome.train.baseShaBefore,
          tipShaBefore: outcome.train.tipShaBefore,
          tipShaAfter: outcome.train.tipShaAfter,
          observedTargetTipSha: actualTip,
          rounds: outcome.train.rounds,
          ciRuns: outcome.train.ciRuns,
          mergedCandidates: [...outcome.mergedCandidates],
          isolatedCandidates: [...outcome.isolatedCandidates],
          lastAttemptedTrainId: outcome.train.lastAttemptedTrainId ?? null,
          planIds: [...outcome.train.planIds],
          evidenceDir: outcome.train.evidenceDir ?? null,
        },
        candidates: outcome.candidates.map((c) => ({
          ...mergeTrainCandidateSummary(c),
          runId: runIdForCandidate.get(c.candidateId) ?? null,
        })),
        mergedCandidates: [...outcome.mergedCandidates],
        isolatedCandidates: [...outcome.isolatedCandidates],
        queueDigestBefore: outcome.queueDigestBefore,
        queueDigestAfter: effectiveQueueDigestAfter,
        queueBaseShaBefore: outcome.queueBaseShaBefore,
        delivered: [],
        deliveryPending: [],
        blockedRuns: [],
        idempotent: false,
        auditSeq: null,
      };
      const auditRecord = appendIntegrationAudit(nextDoc, {
        type: 'merge_train_run',
        actorUserId: actor.userId,
        trainId: summary.train.lastAttemptedTrainId,
        status: summary.train.status,
        stopReason: summary.train.stopReason,
        baseShaBefore: summary.train.baseShaBefore,
        tipShaBefore: summary.train.tipShaBefore,
        tipShaAfter: summary.train.tipShaAfter,
        rounds: summary.train.rounds,
        ciRuns: summary.train.ciRuns,
        mergedCandidates: summary.mergedCandidates.slice(0, 200),
        isolatedCandidates: summary.isolatedCandidates.slice(0, 200),
        dispositions: summary.candidates.slice(0, 200).map((c) => ({
          candidateId: c.candidateId,
          disposition: c.disposition,
          queueStatusAfter: c.queueStatusAfter,
          code: c.isolationReason ?? c.reasonCodes?.[0] ?? null,
          findingCodes: c.findingCodes ?? [],
        })),
        queueDigestBefore: summary.queueDigestBefore,
        queueDigestAfter: summary.queueDigestAfter,
        evidenceDir: summary.train.evidenceDir,
      });
      summary.auditSeq = auditRecord.seq;
      nextDoc.mergeTrain = summary;
      // ONE atomic JSON doc write: queue state + merged bindings + target checks
      // + bounded audit + last-run summary land together in workforce_settings.
      saveDoc(nextDoc);

      // Project integrated candidates onto their lifecycle runs. This also
      // reconciles a crash window where the queue/ref persisted but the run did
      // not reach delivered, and never calls the per-candidate integrate().
      const deliveredNow = [];
      const deliveryPending = [];
      for (const [runId, binding] of Object.entries(nextDoc.bindings)) {
        if (!isRecord(binding)) continue;
        if (binding.repository !== canonicalRepository || binding.targetBranch !== targetBranch) continue;
        const stateCandidate = getIntegrationCandidate(state, { ...target, candidateId: binding.candidateId });
        if (!stateCandidate || stateCandidate.status !== 'integrated') continue;
        const appliedSha = stateCandidate.integrated?.integratedSha ?? null;
        if (!appliedSha) continue;
        let runNow;
        try { runNow = lifecycle.getRun(runId); } catch { continue; }
        if (runNow.status === 'delivered') {
          if (runNow.delivery?.integratedSha !== appliedSha) {
            deliveryPending.push({ runId, candidateId: stateCandidate.id, reason: 'delivered_at_different_sha' });
          }
          continue;
        }
        if (runNow.status !== 'ready_for_integration' || runNow.stop) {
          deliveryPending.push({ runId, candidateId: stateCandidate.id, reason: 'run_not_ready_for_integration', status: runNow.status ?? null });
          continue;
        }
        const baseSha = stateCandidate.integrated?.baseSha ?? stateCandidate.baseSha ?? null;
        const deliveryChecks = stateCandidate.integrated?.checks ?? [];
        let governedSeal = null;
        if (governedDelivery) {
          const seals = Array.isArray(nextDoc.mergeTrainDeliverySeals) ? nextDoc.mergeTrainDeliverySeals : [];
          governedSeal = seals.find((seal) => isRecord(seal)
            && seal.schema === V7_MERGE_TRAIN_DELIVERY_SEAL_SCHEMA
            && seal.runId === runId && seal.appliedCommitSha === appliedSha) ?? null;
          if (!governedSeal || !isRecord(governedSeal.options)) {
            deliveryPending.push({ runId, candidateId: stateCandidate.id, reason: 'governed_delivery_seal_missing' });
            continue;
          }
          const actualChecks = new Map(deliveryChecks.map((check) => [check?.name, check?.passed]));
          const sealedChecks = Array.isArray(governedSeal.checks) ? governedSeal.checks : [];
          const checksMatch = sealedChecks.length === actualChecks.size
            && sealedChecks.every((check) => actualChecks.get(check.name) === check.passed);
          if (!checksMatch) {
            deliveryPending.push({ runId, candidateId: stateCandidate.id, reason: 'governed_delivery_seal_mismatch' });
            continue;
          }
          // W821 / W820-F3: the persisted seal tree/parent are not trusted on
          // their own. Before delivery (or reconciliation) re-read the REAL git
          // object for seal.appliedCommitSha and require the exact tree, exact
          // parent, and that the commit is really contained by the live target
          // ref tip. Any mismatch fails closed with one fixed code and the run
          // stays ready_for_integration.
          const liveDeliveryTip = readTargetRef(repoRoot, targetBranch);
          if (!liveDeliveryTip
            || !governedDeliveryGitVerified(governedSeal, repoRoot, liveDeliveryTip)
            || governedSeal.parentSha !== baseSha
            || governedSeal.options?.bindingFacts?.dependencies?.['git:tree'] !== governedSeal.appliedTreeHash) {
            deliveryPending.push({ runId, candidateId: stateCandidate.id, reason: 'governed_delivery_seal_git_mismatch' });
            continue;
          }
        }
        const deliveryCheckNames = deliveryChecks.map((check) => check?.name).filter((name) => typeof name === 'string');
        const currentCheckNames = Array.isArray(runNow.integration?.checks) ? runNow.integration.checks : [];
        try {
          if (runNow.integration?.candidateSha !== stateCandidate.candidateSha
              || runNow.integration?.baseSha !== baseSha
              || (governedDelivery && (currentCheckNames.length !== deliveryCheckNames.length
                || currentCheckNames.some((name, index) => name !== deliveryCheckNames[index])))) {
            lifecycle.recordIntegrationAttempt(runId, {
              actor,
              type: 'integration_integrating',
              data: {
                candidateId: stateCandidate.id,
                candidateSha: stateCandidate.candidateSha,
                baseSha,
                integratedSha: appliedSha,
                mergeTrain: true,
                ...(governedDelivery ? { checks: deliveryCheckNames } : {}),
              },
            });
          }
          const delivered = lifecycle.recordIntegrationDelivered(runId, {
            actor,
            delivery: {
              integratedSha: appliedSha,
              verifiedRefSha: appliedSha,
              repository: canonicalRepository,
              targetBranch,
              candidateId: stateCandidate.id,
              checks: deliveryChecks,
              baseSha,
            },
            ...(governedDelivery ? { evidenceGate: governedSeal.options } : {}),
          });
          void delivered;
          deliveredNow.push({ runId, candidateId: stateCandidate.id, integratedSha: appliedSha, baseSha });
        } catch (error) {
          deliveryPending.push({
            runId, candidateId: stateCandidate.id,
            reason: typeof error?.code === 'string' ? error.code : 'lifecycle_delivery_failed',
          });
        }
      }

      // Sanitised integration_blocked lifecycle events for candidates the train
      // did not merge (isolated/deferred/invalid/incomplete/blocked). Skipped
      // (already settled) candidates and merged candidates are not touched.
      // Repeat runs with the same outcome do not append a duplicate event.
      const blockedRuns = [];
      for (const c of outcome.candidates) {
        if (c.disposition === 'merged' || c.disposition === 'skipped') continue;
        const runId = runIdForCandidate.get(c.candidateId);
        if (!runId) continue;
        let current;
        try { current = lifecycle.getRun(runId); } catch { continue; }
        if (current.status !== 'ready_for_integration' || current.stop) continue;
        const data = {
          candidateId: c.candidateId,
          disposition: c.disposition,
          trainId: c.trainId ?? null,
          round: c.round ?? null,
          code: c.isolationReason ?? c.disposition,
          stage: c.stage ?? null,
          findingCodes: (Array.isArray(c.findingCodes) ? c.findingCodes : [])
            .filter((code) => typeof code === 'string').slice(0, 20),
          reasonCodes: Array.isArray(c.reasons)
            ? c.reasons.slice(0, 20).map((reason) => (isRecord(reason) && typeof reason.code === 'string' ? reason.code : 'reason'))
            : [],
          message: 'merge train did not integrate this candidate; no delivery was recorded for it',
        };
        const last = current.integration?.lastOutcome;
        if (isRecord(last) && last.type === 'integration_blocked' && last.code === data.code
            && last.disposition === data.disposition && (last.trainId ?? null) === data.trainId
            && (last.round ?? null) === data.round) continue;
        try {
          lifecycle.recordIntegrationAttempt(runId, { actor, type: 'integration_blocked', data });
          blockedRuns.push({ runId, candidateId: c.candidateId, code: data.code, disposition: data.disposition });
        } catch { /* the persisted queue outcome remains the source of truth */ }
      }

      const finished = loadDoc();
      const persisted = isRecord(finished.mergeTrain) ? finished.mergeTrain : summary;
      const idempotent = outcome.candidates.every((c) => c.disposition === 'skipped') && deliveredNow.length === 0;
      finished.mergeTrain = {
        ...persisted,
        delivered: deliveredNow.slice(0, 200),
        deliveryPending: deliveryPending.slice(0, 200),
        blockedRuns: blockedRuns.slice(0, 200),
        idempotent,
      };
      saveDoc(finished);
      const last = finished.mergeTrain;
      return {
        ok: true,
        schema: MERGE_TRAIN_RUN_SCHEMA,
        version: 1,
        idempotent,
        train: last.train,
        candidates: last.candidates,
        mergedCandidates: last.mergedCandidates,
        isolatedCandidates: last.isolatedCandidates,
        delivered: last.delivered,
        deliveryPending: last.deliveryPending,
        blockedRuns: last.blockedRuns,
        queueDigestBefore: last.queueDigestBefore,
        queueDigestAfter: last.queueDigestAfter,
        queueDigest: integrationQueueDigest(finished.queue),
        queueBaseSha: getIntegrationQueue(finished.queue, target)?.baseSha ?? null,
        auditSeq: last.auditSeq,
      };
    } finally {
      mergeTrainInFlight = false;
    }
  };

  // ---- read-only helper for ops/testing ------------------------------------
  const snapshot = () => {
    const doc = loadDoc();
    const state = snapshotIntegrationQueue(doc.queue);
    return { schema: V7_INTEGRATION_STATE_SCHEMA, queue: state, bindings: JSON.parse(JSON.stringify(doc.bindings)), targetChecks: JSON.parse(JSON.stringify(doc.targetChecks)) };
  };

  return {
    schema: V7_INTEGRATION_STATE_SCHEMA,
    settingsKey: V7_INTEGRATION_SETTINGS_KEY,
    leaseMs: effectiveLeaseMs,
    approvalRequired, approvalDigestFor: (input) => computeApprovalDigest(input),
    localCIMergeGateMode: resolvedLocalCIGateMode,
    status, enqueue, integrate, approve, lease, releaseResources, requeue, reject, snapshot,
    runLocalMergeTrain, mergeTrainStatus, mergeTrainMissionView, reviewMergeTrain, submitDeliveryEvidence,
    _loadDoc: loadDoc,
  };
}
