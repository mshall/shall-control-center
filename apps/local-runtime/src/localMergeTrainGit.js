/**
 * P0-LOCAL-MERGE-TRAINS — real local-git orchestrator for the deterministic
 * Local Merge Train planner (`packages/shall-product/src/localMergeTrain.js`).
 *
 * For the next planned train this module:
 *   1. reads the live target tip (the base the train is composed on);
 *   2. creates a disposable detached `git worktree` at that exact tip (the
 *      owner's checkout is never used for composing);
 *   3. applies each candidate commit in the planned order with real
 *      `git cherry-pick -x` (new commit ids on top of the base; no merge
 *      commits, no rebase of the owner's branch, no history rewrite);
 *   4. invokes the injected `ciRunner` against the composed candidate commit,
 *      tree and base (bounded transient retries for the CI stage only);
 *   5. builds the Local CI gate input through the injected `gateInputFor`
 *      (evidence bound to the exact composed commit/tree/base/train id) and
 *      calls the w781 `integrateLocalCICandidate` — it evaluates
 *      `evaluateLocalCIMergeGate` against the live target tip, fast-forwards /
 *      compare-and-swap updates only on a pass and re-checks the target tip
 *      immediately before the ref update (TOCTOU);
 *   6. on CI failure / conflict / gate rejection isolates the culprit by
 *      bisecting the failed train: the next plan is capped at ceil(n/2) so a
 *      prefix is validated (and merged when it passes), then the remaining
 *      candidates are rebuilt on the new tip without the failing candidate;
 *   7. a single-candidate failure is returned to its owner as `isolated` with
 *      its preserved evidence (also persisted to `evidenceDir` if supplied);
 *   8. if the target moved (CAS / TOCTOU / stale base) the stale candidate is
 *      rejected and the loop replans a fresh train on the new live tip.
 *
 * Deliberate local-only limits (see docs/implementation/workstreams/local-merge-trains.md):
 *   - no push / fetch / PR / GitHub / network / external status / credentials;
 *   - never force: the target only moves forward through the w781 integrator's
 *     fast-forward or `git update-ref <ref> <new> <old>` compare-and-swap;
 *   - not wired into app.js / lifecycleIntegration / integrationQueue / UI;
 *   - the host must supply the exact-bound gate input for the composed
 *     candidate (`gateInputFor`), including reviews and merge authorization
 *     bound to the composed commit. This module never fabricates evidence or
 *     review records;
 *   - CI is the injected `ciRunner`; this module does not run the L0–L4
 *     pipeline itself and does not read external status.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  normalizeLocalMergeTrainConfig,
  planLocalMergeTrain,
  planTrainIsolation,
  planTransientRetry,
} from '../../../packages/shall-product/src/localMergeTrain.js';
import {
  deriveLocalCIRepoId,
  integrateLocalCICandidate,
} from './localCIMergeGateIntegrator.js';

export const LOCAL_MERGE_TRAIN_RUN_SCHEMA = 'shall.localMergeTrain.run.v1';
export const LOCAL_MERGE_TRAIN_ATTEMPT_SCHEMA = 'shall.localMergeTrain.attempt.v1';
export const LOCAL_MERGE_TRAIN_RUN_VERSION = 1;

const GIT_TIMEOUT_MS = 120_000;
const MAX_GIT_BUFFER = 32 * 1024 * 1024;
const GIT_IDENTITY = [
  '-c', 'user.name=Vanthor Local Merge Train',
  '-c', 'user.email=local-merge-train@vanthor.invalid',
  '-c', 'commit.gpgsign=false',
  '-c', 'core.hooksPath=/dev/null',
  '-c', 'rerere.enabled=false',
  '-c', 'rerere.autoUpdate=false',
];

export class LocalMergeTrainGitError extends Error {
  constructor(code, message, details = {}) {
    super(`${code}: ${message}`);
    this.name = 'LocalMergeTrainGitError';
    this.code = code;
    this.details = details;
  }
}

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isText = (value) => typeof value === 'string' && value.trim().length > 0;

function truncate(value, max = 800) {
  const text = typeof value === 'string' ? value : String(value ?? '');
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

// ---------------------------------------------------------------------------
// Git primitives (argv only, shell:false, local repository only)
// ---------------------------------------------------------------------------

function runGit(cwd, args, { gitBinary = 'git', allowFailure = false, env = {} } = {}) {
  const res = spawnSync(gitBinary, ['-C', cwd, ...args], {
    encoding: 'utf8',
    timeout: GIT_TIMEOUT_MS,
    maxBuffer: MAX_GIT_BUFFER,
    shell: false,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...env },
  });
  if (res.error) {
    if (allowFailure) {
      return { ok: false, status: 1, stdout: '', stderr: String(res.error.message ?? res.error) };
    }
    throw new LocalMergeTrainGitError(
      'local_merge_train/git_failed',
      `git ${args[0] ?? ''} could not start: ${res.error.message ?? res.error}`,
    );
  }
  const ok = res.status === 0;
  if (!ok && !allowFailure) {
    throw new LocalMergeTrainGitError(
      'local_merge_train/git_failed',
      `git ${args[0] ?? ''} exited ${res.status}: ${truncate(res.stderr, 500)}`,
    );
  }
  return {
    ok,
    status: Number.isInteger(res.status) ? res.status : 1,
    stdout: res.stdout ?? '',
    stderr: res.stderr ?? '',
  };
}

function assertRepository(repoRoot, gitBinary) {
  if (!isText(repoRoot)) {
    throw new LocalMergeTrainGitError('local_merge_train/invalid_repo', 'repoRoot is required');
  }
  const res = runGit(repoRoot, ['rev-parse', '--git-dir'], { gitBinary, allowFailure: true });
  if (!res.ok) {
    throw new LocalMergeTrainGitError('local_merge_train/not_a_git_repository', `not a local git repository: ${repoRoot}`);
  }
}

function readRefSha(repoRoot, branch, gitBinary) {
  const res = runGit(repoRoot, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}^{commit}`], {
    gitBinary, allowFailure: true,
  });
  const sha = res.stdout.trim().toLowerCase();
  return res.ok && /^[0-9a-f]{40}([0-9a-f]{24})?$/.test(sha) ? sha : null;
}

function revParse(repoRoot, rev, gitBinary) {
  const res = runGit(repoRoot, ['rev-parse', '--verify', '--quiet', rev], { gitBinary, allowFailure: true });
  return res.ok ? res.stdout.trim().toLowerCase() : null;
}

// ---------------------------------------------------------------------------
// Disposable train workspace (never the owner's checkout)
// ---------------------------------------------------------------------------

function createDisposableWorktree(repoRoot, baseSha, gitBinary) {
  let parentDir;
  try {
    parentDir = mkdtempSync(join(tmpdir(), 'shall-local-merge-train-'));
  } catch (error) {
    return { ok: false, detail: `cannot create temp dir: ${truncate(error?.message ?? error)}` };
  }
  const workspacePath = join(parentDir, 'wt');
  const res = runGit(repoRoot, ['worktree', 'add', '--detach', '--quiet', workspacePath, baseSha], {
    gitBinary, allowFailure: true,
  });
  if (!res.ok) {
    try { rmSync(parentDir, { recursive: true, force: true }); } catch { /* best effort */ }
    return { ok: false, detail: `git worktree add failed: ${truncate(res.stderr, 500)}` };
  }
  return { ok: true, workspacePath, parentDir };
}

function disposeDisposableWorktree(repoRoot, workspace, gitBinary, { keep = false } = {}) {
  if (!workspace || keep) return { disposed: false, kept: true };
  let removed = runGit(repoRoot, ['worktree', 'remove', '--force', workspace.workspacePath], {
    gitBinary, allowFailure: true,
  }).ok;
  if (!removed && existsSync(workspace.workspacePath)) {
    try { rmSync(workspace.workspacePath, { recursive: true, force: true }); } catch { /* best effort */ }
    runGit(repoRoot, ['worktree', 'prune'], { gitBinary, allowFailure: true });
    removed = !existsSync(workspace.workspacePath);
  }
  try { rmSync(workspace.parentDir, { recursive: true, force: true }); } catch { /* best effort */ }
  return { disposed: true, removed, kept: false };
}

/**
 * Apply one candidate commit onto the disposable worktree with `git
 * cherry-pick -x` (real new commit on top of the current train head).
 * On conflict the cherry-pick is aborted and the worktree reset to the
 * previous train head; conflict files + stderr are returned.
 */
function applyOneCandidate(workspacePath, expectedParent, entry, { gitBinary, commitDate }) {
  const env = commitDate ? { GIT_COMMITTER_DATE: commitDate } : {};
  const res = runGit(workspacePath, [...GIT_IDENTITY, 'cherry-pick', '-x', entry.commitSha], {
    gitBinary, allowFailure: true, env,
  });
  if (res.ok) {
    const commitSha = revParse(workspacePath, 'HEAD', gitBinary);
    const treeHash = revParse(workspacePath, 'HEAD^{tree}', gitBinary);
    const parentSha = revParse(workspacePath, 'HEAD^', gitBinary);
    if (!commitSha || !treeHash || parentSha !== expectedParent) {
      return {
        ok: false,
        conflict: {
          candidateId: entry.candidateId,
          sourceCommitSha: entry.commitSha,
          files: [],
          detail: 'cherry-pick produced an unexpected commit parent/tree',
        },
      };
    }
    return { ok: true, commitSha, treeHash, parentSha };
  }
  const conflictFiles = runGit(workspacePath, ['diff', '--name-only', '--diff-filter=U'], {
    gitBinary, allowFailure: true,
  }).stdout.split('\n').map((line) => line.trim()).filter(Boolean).sort();
  const stderr = truncate(res.stderr, 500);
  let aborted = runGit(workspacePath, ['cherry-pick', '--abort'], { gitBinary, allowFailure: true }).ok;
  if (!aborted) {
    runGit(workspacePath, ['cherry-pick', '--quit'], { gitBinary, allowFailure: true });
    aborted = runGit(workspacePath, ['reset', '--hard', expectedParent], { gitBinary, allowFailure: true }).ok;
  }
  return {
    ok: false,
    conflict: {
      candidateId: entry.candidateId,
      sourceCommitSha: entry.commitSha,
      files: conflictFiles,
      detail: stderr || 'cherry-pick failed',
      aborted,
    },
  };
}

// ---------------------------------------------------------------------------
// Injected CI result normalisation
// ---------------------------------------------------------------------------

const CI_PASS_WORDS = new Set(['pass', 'passed', 'ok', 'success', 'succeeded']);
const CI_TRANSIENT_WORDS = new Set(['transient', 'infra_error', 'infra-error', 'retryable', 'transient_error', 'transient-error']);

/**
 * Normalise an injected CI runner result to one of `pass` | `fail` |
 * `transient`. Unknown / malformed results are `fail` (fail closed).
 * The original fields (checks, architectures, artifacts, logDigest, detail,
 * durationMs, …) are preserved so `gateInputFor` can build honest evidence.
 */
export function normalizeLocalMergeTrainCiResult(raw) {
  if (typeof raw === 'boolean') return { status: raw ? 'pass' : 'fail' };
  if (!isRecord(raw)) {
    return { status: 'fail', detail: raw === undefined ? 'ci runner returned no result' : truncate(raw) };
  }
  if (raw.transient === true) return { ...raw, status: 'transient' };
  const word = raw.status ?? raw.outcome ?? raw.result;
  if (typeof word === 'string') {
    const key = word.trim().toLowerCase();
    if (CI_PASS_WORDS.has(key)) return { ...raw, status: 'pass' };
    if (CI_TRANSIENT_WORDS.has(key)) return { ...raw, status: 'transient' };
    return { ...raw, status: 'fail' };
  }
  if (raw.ok === true || raw.passed === true) return { ...raw, status: 'pass' };
  if (raw.ok === false || raw.passed === false) return { ...raw, status: 'fail' };
  return { ...raw, status: 'fail', detail: raw.detail ?? 'ci runner result has no recognisable status' };
}

function ciContext({
  repoRoot, targetBranch, policy, repoId, train, appliedEntries, commitSha, treeHash, round, ciAttempt,
  workspacePath, baseSha,
}) {
  const ctx = {
    repoRoot,
    branch: targetBranch,
    targetBranch,
    trainId: train.trainId,
    candidateId: train.trainId,
    baseSha,
    targetTipSha: baseSha,
    commitSha,
    treeHash,
    repoId,
    attempt: round,
    ciAttempt,
    workspacePath,
    policy,
    entries: appliedEntries,
    entryCandidateIds: appliedEntries.map((entry) => entry.candidateId),
  };
  return ctx;
}

// ---------------------------------------------------------------------------
// One train attempt: compose -> CI -> gate -> (only then) merge
// ---------------------------------------------------------------------------

async function performTrainAttempt({
  repoRoot, targetBranch, gitBinary, repoId, config, policy, now, ciRunner, gateInputFor,
  beforeRefUpdate, train, round, commitDate, keepWorktrees,
}) {
  const baseSha = train.baseSha;
  const record = {
    schema: LOCAL_MERGE_TRAIN_ATTEMPT_SCHEMA,
    version: LOCAL_MERGE_TRAIN_RUN_VERSION,
    round,
    trainId: train.trainId,
    candidateId: train.trainId,
    baseSha,
    targetTipSha: baseSha,
    entryCandidateIds: [...train.candidateIds],
    entries: train.entries.map((entry) => ({
      order: entry.order,
      candidateId: entry.candidateId,
      sourceCommitSha: entry.commitSha,
      sourceTreeHash: entry.treeHash,
      abstractCommitSha: entry.abstractCommitSha,
      abstractTreeHash: entry.abstractTreeHash,
    })),
    outcome: 'failed',
    stage: null,
    failureKind: null,
    detail: null,
    commitSha: null,
    treeHash: null,
    appliedEntries: [],
    ciAttempts: [],
    ciResult: null,
    gateDecision: null,
    gateBindingDigest: null,
    evidenceSet: null,
    conflict: null,
    workspacePath: null,
    workspaceDisposed: null,
  };

  const workspace = createDisposableWorktree(repoRoot, baseSha, gitBinary);
  if (!workspace.ok) {
    record.outcome = 'blocked';
    record.stage = 'workspace';
    record.failureKind = 'workspace_create_failed';
    record.blockedReason = 'workspace_create_failed';
    record.detail = workspace.detail ?? null;
    return record;
  }
  record.workspacePath = workspace.workspacePath;

  try {
    // ---- precheck: the queued commit/tree claim must match real local git --
    for (const entry of train.entries) {
      const resolvedCommit = revParse(repoRoot, `${entry.commitSha}^{commit}`, gitBinary);
      const resolvedTree = revParse(repoRoot, `${entry.commitSha}^{tree}`, gitBinary);
      if (resolvedCommit !== entry.commitSha || resolvedTree !== entry.treeHash) {
        record.outcome = 'failed';
        record.stage = 'precheck';
        record.failureKind = 'candidate_mismatch';
        record.mismatch = {
          candidateId: entry.candidateId,
          commitSha: entry.commitSha,
          treeHash: entry.treeHash,
          resolvedCommit,
          resolvedTree,
        };
        record.detail = resolvedCommit !== entry.commitSha
          ? `candidate ${entry.candidateId} commit ${entry.commitSha} is not present in this repository`
          : `candidate ${entry.candidateId} declared tree ${entry.treeHash} but git reports ${resolvedTree}`;
        return record;
      }
    }

    // ---- compose on the disposable worktree (real git commits) ------------
    const appliedEntries = [];
    let head = baseSha;
    for (const entry of train.entries) {
      const picked = applyOneCandidate(workspace.workspacePath, head, entry, { gitBinary, commitDate });
      if (!picked.ok) {
        record.outcome = 'failed';
        record.stage = 'compose';
        record.failureKind = 'conflict';
        record.conflict = picked.conflict;
        record.detail = picked.conflict.detail ?? null;
        record.appliedEntries = appliedEntries;
        return record;
      }
      appliedEntries.push({
        order: entry.order,
        candidateId: entry.candidateId,
        branch: entry.branch,
        sourceCommitSha: entry.commitSha,
        sourceTreeHash: entry.treeHash,
        parentSha: head,
        appliedCommitSha: picked.commitSha,
        appliedTreeHash: picked.treeHash,
      });
      head = picked.commitSha;
    }
    record.appliedEntries = appliedEntries;
    record.commitSha = head;
    record.treeHash = appliedEntries[appliedEntries.length - 1]?.appliedTreeHash ?? null;

    // ---- injected CI runner (bounded transient retry for ci only) ---------
    let ciResult = null;
    let passed = false;
    for (;;) {
      const ciAttempt = record.ciAttempts.length + 1;
      const ctx = ciContext({
        repoRoot, targetBranch, policy, repoId, train, appliedEntries, commitSha: head,
        treeHash: record.treeHash, round, ciAttempt, workspacePath: workspace.workspacePath, baseSha,
      });
      let raw;
      try {
        raw = await ciRunner({ ...ctx, ciAttempt });
      } catch (error) {
        const transient = isRecord(error) && error.transient === true;
        raw = { status: transient ? 'transient' : 'fail', detail: truncate(error?.message ?? error) };
      }
      const normalized = normalizeLocalMergeTrainCiResult(raw);
      ciResult = normalized;
      const ciAttemptRecord = {
        attempt: ciAttempt,
        status: normalized.status,
        detail: normalized.detail ?? null,
      };
      record.ciAttempts.push(ciAttemptRecord);
      if (normalized.status === 'pass') {
        passed = true;
        break;
      }
      if (normalized.status === 'transient') {
        const retryDecision = planTransientRetry({
          stage: 'ci', transient: true, attemptsSoFar: ciAttempt, config,
        });
        ciAttemptRecord.retry = retryDecision.retry;
        ciAttemptRecord.retryReason = retryDecision.reason;
        if (retryDecision.retry) continue;
        record.outcome = 'failed';
        record.stage = 'ci';
        record.failureKind = 'transient_exhausted';
        record.ciResult = ciResult;
        record.detail = normalized.detail ?? 'transient CI failure exhausted its bounded retries';
        return record;
      }
      record.outcome = 'failed';
      record.stage = 'ci';
      record.failureKind = 'ci_failed';
      record.ciResult = ciResult;
      record.detail = normalized.detail ?? 'CI reported a deterministic failure';
      return record;
    }
    record.ciResult = ciResult;
    if (!passed) {
      record.outcome = 'failed';
      record.stage = 'ci';
      record.failureKind = 'ci_failed';
      return record;
    }

    // ---- Local CI gate input: exact composed candidate binding ------------
    const gateCtx = {
      ...ciContext({
        repoRoot, targetBranch, policy, repoId, train, appliedEntries, commitSha: head,
        treeHash: record.treeHash, round, ciAttempt: record.ciAttempts.length,
        workspacePath: workspace.workspacePath, baseSha,
      }),
      ciResult,
    };
    let gateInput;
    try {
      gateInput = await gateInputFor(gateCtx);
    } catch (error) {
      record.outcome = 'failed';
      record.stage = 'gate_input';
      record.failureKind = 'gate_input_invalid';
      record.detail = truncate(error?.message ?? error);
      return record;
    }
    if (!isRecord(gateInput) || gateInput.evidenceSet === undefined) {
      record.outcome = 'failed';
      record.stage = 'gate_input';
      record.failureKind = 'gate_input_invalid';
      record.detail = 'gateInputFor must return { evidenceSet, candidate?, requirements? }';
      return record;
    }
    record.evidenceSet = gateInput.evidenceSet;

    const candidate = {
      ...(isRecord(gateInput.candidate) ? gateInput.candidate : {}),
      candidateId: train.trainId,
      repoId,
      branch: targetBranch,
      commitSha: head,
      treeHash: record.treeHash,
      baseSha,
      targetTipSha: baseSha,
      mergeTrainId: train.trainId,
    };
    const requirements = isRecord(gateInput.requirements) ? { ...gateInput.requirements, now } : { now };

    // ---- w781 integrator: gate -> TOCTOU re-check -> FF/CAS update --------
    let integration;
    try {
      integration = integrateLocalCICandidate({
        repoRoot,
        branch: targetBranch,
        candidate,
        evidenceSet: gateInput.evidenceSet,
        policy,
        requirements,
        now,
        repoId,
        gitBinary,
        ...(typeof beforeRefUpdate === 'function' ? { beforeRefUpdate } : {}),
      });
    } catch (error) {
      record.outcome = 'failed';
      record.stage = 'gate';
      record.failureKind = 'gate_evaluation_error';
      record.detail = truncate(error?.message ?? error);
      return record;
    }

    // `integrateLocalCICandidate` returns `gateDecision` on a merge and
    // `decision` on a gate/rejection result; both are the w781 decision object.
    const gateDecision = integration.gateDecision ?? integration.decision ?? null;
    record.gateDecision = gateDecision;
    record.gateBindingDigest = integration.gateBindingDigest ?? gateDecision?.bindingDigest ?? null;
    record.integration = {
      status: integration.status,
      stage: integration.stage ?? null,
      reason: integration.reason ?? null,
      updatedVia: integration.updatedVia ?? null,
      targetShaBefore: integration.targetShaBefore ?? null,
      targetShaAfter: integration.targetShaAfter ?? null,
    };

    if (integration.status === 'merged') {
      record.outcome = 'merged';
      record.stage = 'ref-update';
      record.mergedSha = integration.mergedSha ?? null;
      record.mergedTreeHash = integration.mergedTreeHash ?? null;
      record.updatedVia = integration.updatedVia ?? null;
      delete record.evidenceSet; // pass evidence is captured by gateDecision digests
      return record;
    }

    const findingCodes = Array.isArray(gateDecision?.findingCodes) ? gateDecision.findingCodes : [];
    const reason = integration.reason ?? null;
    const stage = integration.stage ?? null;
    const targetMoved = stage === 'toctou'
      || findingCodes.includes('target/base_moved')
      || reason === 'target/base_moved'
      || reason === 'candidate/not_fast_forward';
    if (targetMoved) {
      record.outcome = 'stale_target';
      record.stage = 'gate-toctou';
      record.failureKind = 'stale_target';
      record.detail = reason ?? findingCodes[0] ?? 'target moved during train validation';
      return record;
    }
    if (stage === 'ref-update' && reason === 'target_worktree_dirty') {
      record.outcome = 'blocked';
      record.stage = 'ref-update';
      record.failureKind = 'target_worktree_dirty';
      record.blockedReason = 'target_worktree_dirty';
      record.detail = reason;
      return record;
    }
    if (stage === 'ref-update' && reason === 'target_worktree_unreadable') {
      record.outcome = 'blocked';
      record.stage = 'ref-update';
      record.failureKind = 'target_worktree_unreadable';
      record.blockedReason = 'target_worktree_unreadable';
      record.detail = reason;
      return record;
    }

    record.outcome = 'failed';
    record.stage = stage === 'gate' ? 'gate' : (stage ?? 'gate');
    record.failureKind = stage === 'gate' ? 'gate_rejected' : 'integration_rejected';
    record.detail = reason ?? findingCodes[0] ?? 'candidate rejected by the local CI merge gate';
    record.integrationReason = reason;
    record.findingCodes = findingCodes;
    return record;
  } finally {
    const disposal = disposeDisposableWorktree(repoRoot, workspace, gitBinary, { keep: keepWorktrees === true });
    record.workspaceDisposed = disposal.disposed === true;
    record.workspaceKept = disposal.kept === true;
  }
}

// ---------------------------------------------------------------------------
// Public orchestrator
// ---------------------------------------------------------------------------

/**
 * Run a Local Merge Train over a queue of reviewed/eligible candidates using
 * real local git. Local-only: never push / fetch / PR / force.
 *
 * @param {object} options
 * @param {string} options.repoRoot local git repository working tree
 * @param {string} options.targetBranch target branch short name (e.g. "main")
 * @param {Array<object>} options.candidates queued candidate descriptors (pure planner shape)
 * @param {object} [options.config] Local Merge Train config
 * @param {Function} options.ciRunner async/sync injected CI:
 *        `(ctx) => ({ status: 'pass'|'fail'|'transient', checks?, architectures?, artifacts?, logDigest?, detail? })`
 * @param {object} options.policy w781 Local CI merge policy
 * @param {Function} options.gateInputFor
 *        `(ctx) => ({ evidenceSet, candidate?, requirements? })` — must produce
 *        Local CI evidence bound to the exact composed commit/tree/base/train
 *        id in `ctx`, and reviews/authorization bound to that composed commit.
 * @param {string|number|Date} options.now explicit clock required by the w781 gate
 * @param {string} [options.gitBinary]
 * @param {string} [options.commitDate] optional fixed GIT_COMMITTER_DATE (deterministic tests)
 * @param {Function} [options.beforeRefUpdate] w781 TOCTOU hook (test/telemetry)
 * @param {string} [options.evidenceDir] optional directory to persist attempt evidence JSON
 * @param {number} [options.maxRounds] safety bound on train attempts
 * @param {boolean} [options.keepWorktrees] keep disposable worktrees for debugging (default false)
 * @param {number} [options.queueDepth] optional queue depth for adaptive batching
 * @param {number} [options.resourceAvailability] optional free workspaces/runners
 * @param {number|number[]|object} [options.historicalFailureRates]
 * @param {number} [options.conflictProbability]
 * @param {string[]} [options.landedCandidateIds] candidates already merged before this run
 */
export async function runLocalMergeTrain(options = {}) {
  if (!isRecord(options)) {
    throw new LocalMergeTrainGitError('local_merge_train/invalid_options', 'options must be an object');
  }
  const {
    repoRoot, targetBranch, candidates, ciRunner, policy, gateInputFor, now,
    gitBinary = 'git', commitDate, beforeRefUpdate, evidenceDir, keepWorktrees = false,
    queueDepth, resourceAvailability, historicalFailureRates, conflictProbability,
  } = options;
  if (!isText(targetBranch)) {
    throw new LocalMergeTrainGitError('local_merge_train/invalid_options', 'targetBranch is required');
  }
  if (!Array.isArray(candidates)) {
    throw new LocalMergeTrainGitError('local_merge_train/invalid_options', 'candidates must be an array');
  }
  if (typeof ciRunner !== 'function') {
    throw new LocalMergeTrainGitError('local_merge_train/invalid_options', 'ciRunner must be a function');
  }
  if (typeof gateInputFor !== 'function') {
    throw new LocalMergeTrainGitError('local_merge_train/invalid_options', 'gateInputFor must be a function');
  }
  if (!isRecord(policy)) {
    throw new LocalMergeTrainGitError('local_merge_train/invalid_options', 'policy (Local CI merge policy) is required');
  }
  if (now === undefined) {
    throw new LocalMergeTrainGitError('local_merge_train/invalid_options', 'an explicit now is required');
  }
  if (commitDate !== undefined && !isText(commitDate)) {
    throw new LocalMergeTrainGitError('local_merge_train/invalid_options', 'commitDate must be a date string when supplied');
  }
  if (beforeRefUpdate !== undefined && typeof beforeRefUpdate !== 'function') {
    throw new LocalMergeTrainGitError('local_merge_train/invalid_options', 'beforeRefUpdate must be a function when supplied');
  }
  assertRepository(repoRoot, gitBinary);

  const config = normalizeLocalMergeTrainConfig(options.config ?? {});
  const baseShaBefore = readRefSha(repoRoot, targetBranch, gitBinary);
  if (!baseShaBefore) {
    throw new LocalMergeTrainGitError('local_merge_train/target_branch_missing', `target branch ${targetBranch} does not exist`);
  }
  const repoId = options.repoId ?? deriveLocalCIRepoId({ repoRoot, commitSha: baseShaBefore, gitBinary });
  const landed = new Set(Array.isArray(options.landedCandidateIds) ? options.landedCandidateIds : []);
  let remaining = [...candidates];
  let ceiling = config.maxTrainSize;
  let round = 0;
  let status = 'completed';
  let stopReason = null;
  let lastPlan = null;
  let lastAttemptedTrainId = null;
  let ciRuns = 0;
  const attempts = [];
  const mergedRecords = [];
  const isolatedRecords = [];
  const planIds = [];
  const maxRounds = Number.isInteger(options.maxRounds) && options.maxRounds > 0
    ? options.maxRounds
    : Math.max(16, candidates.length * (config.maxTransientRetries + 1) * 6 + 8);
  const evidenceDirResolved = isText(evidenceDir) ? resolve(evidenceDir) : null;
  if (evidenceDirResolved) mkdirSync(evidenceDirResolved, { recursive: true });

  const persistAttempt = (record) => {
    if (!evidenceDirResolved) return;
    const name = `round-${String(record.round).padStart(3, '0')}-${record.trainId}.json`;
    writeFileSync(join(evidenceDirResolved, name), `${JSON.stringify(record, null, 2)}\n`, 'utf8');
  };

  for (;;) {
    if (round >= maxRounds) {
      status = 'round_limit_exceeded';
      stopReason = 'max_rounds_exhausted';
      break;
    }
    const tipNow = readRefSha(repoRoot, targetBranch, gitBinary);
    if (!tipNow) {
      status = 'blocked';
      stopReason = 'target_branch_missing';
      break;
    }
    const plan = planLocalMergeTrain({
      targetBranch,
      targetTipSha: tipNow,
      candidates: remaining,
      config: ceiling === config.maxTrainSize ? config : { ...config, maxTrainSize: ceiling },
      landedCandidateIds: [...landed],
      ...(queueDepth !== undefined ? { queueDepth } : {}),
      ...(resourceAvailability !== undefined ? { resourceAvailability } : {}),
      ...(historicalFailureRates !== undefined ? { historicalFailureRates } : {}),
      ...(conflictProbability !== undefined ? { conflictProbability } : {}),
    });
    lastPlan = plan;
    planIds.push(plan.planId);
    if (!plan.train) break;

    const train = plan.train;
    round += 1;
    lastAttemptedTrainId = train.trainId;
    const attempt = await performTrainAttempt({
      repoRoot, targetBranch, gitBinary, repoId, config, policy, now, ciRunner, gateInputFor,
      beforeRefUpdate, train, round, commitDate, keepWorktrees,
    });
    ciRuns += attempt.ciAttempts.length;
    attempts.push(attempt);
    persistAttempt(attempt);

    if (attempt.outcome === 'merged') {
      for (const entry of attempt.appliedEntries) {
        mergedRecords.push({
          candidateId: entry.candidateId,
          sourceCommitSha: entry.sourceCommitSha,
          sourceTreeHash: entry.sourceTreeHash,
          trainId: train.trainId,
          round,
          baseSha: train.baseSha,
          appliedCommitSha: entry.appliedCommitSha,
          appliedTreeHash: entry.appliedTreeHash,
          mergedSha: attempt.mergedSha,
          mergedTreeHash: attempt.mergedTreeHash,
          updatedVia: attempt.updatedVia ?? null,
        });
        landed.add(entry.candidateId);
      }
      const mergedIds = new Set(attempt.entryCandidateIds);
      remaining = remaining.filter((candidate) => !(
        isRecord(candidate) && typeof candidate.candidateId === 'string'
        && mergedIds.has(candidate.candidateId.trim())
      ));
      ceiling = config.maxTrainSize;
      continue;
    }

    if (attempt.outcome === 'stale_target') {
      // The target moved while this candidate was being validated. It is stale
      // and never merged: replan a fresh train on the new live tip.
      ceiling = config.maxTrainSize;
      continue;
    }

    if (attempt.outcome === 'blocked') {
      status = 'blocked';
      stopReason = attempt.blockedReason ?? attempt.detail ?? 'blocked';
      break;
    }

    // ---- failure: isolate by bisecting, or return a single culprit ---------
    if (attempt.entryCandidateIds.length <= 1) {
      const candidateId = attempt.entryCandidateIds[0] ?? null;
      isolatedRecords.push({
        candidateId,
        isolated: true,
        reason: attempt.failureKind ?? attempt.stage ?? 'failed',
        stage: attempt.stage ?? null,
        trainId: train.trainId,
        round,
        baseSha: train.baseSha,
        entryCandidateIds: [...attempt.entryCandidateIds],
        commitSha: attempt.commitSha,
        treeHash: attempt.treeHash,
        detail: attempt.detail ?? null,
        conflict: attempt.conflict ?? null,
        ciAttempts: attempt.ciAttempts,
        ciResult: attempt.ciResult ?? null,
        gateDecision: attempt.gateDecision ?? null,
        findingCodes: attempt.findingCodes ?? attempt.gateDecision?.findingCodes ?? [],
        evidenceSet: attempt.evidenceSet ?? null,
        attempt,
      });
      if (candidateId !== null) {
        remaining = remaining.filter((candidate) => !(
          isRecord(candidate) && typeof candidate.candidateId === 'string'
          && candidate.candidateId.trim() === candidateId
        ));
      }
      ceiling = config.maxTrainSize;
      continue;
    }

    // Multi-candidate failure: bisect the failed train by capping the next
    // plan at ceil(n/2). The passing prefix is merged, then the remainder is
    // rebuilt on the new tip without the failing candidate.
    const isolation = planTrainIsolation({ train });
    ceiling = isolation.nextTrainSize;
  }

  const tipShaAfter = readRefSha(repoRoot, targetBranch, gitBinary);
  const result = {
    schema: LOCAL_MERGE_TRAIN_RUN_SCHEMA,
    version: LOCAL_MERGE_TRAIN_RUN_VERSION,
    status,
    stopReason,
    targetBranch,
    repoId,
    baseShaBefore,
    tipShaBefore: baseShaBefore,
    tipShaAfter,
    merged: mergedRecords,
    mergedCandidates: mergedRecords.map((entry) => entry.candidateId),
    isolated: isolatedRecords,
    isolatedCandidates: isolatedRecords.map((entry) => entry.candidateId),
    landedCandidateIds: [...landed].sort(),
    deferred: lastPlan ? lastPlan.deferred : [],
    invalid: lastPlan ? lastPlan.invalid : [],
    lastAttemptedTrainId,
    planIds,
    attempts,
    rounds: round,
    ciRuns,
    evidenceDir: evidenceDirResolved,
  };
  if (evidenceDirResolved) {
    writeFileSync(join(evidenceDirResolved, 'summary.json'), `${JSON.stringify(result, null, 2)}\n`, 'utf8');
  }
  return result;
}
