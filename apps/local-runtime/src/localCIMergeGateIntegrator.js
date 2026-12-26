/**
 * P0-CI-MERGE-GATE — real local git adapter for the deterministic Local CI
 * merge gate (`packages/shall-product/src/localCIEvidenceGate.js`).
 *
 * This is a bounded, local-only, fast-forward integrator:
 *   - reads the exact target ref tip, candidate commit and candidate tree from
 *     the real local git repository (no network, no fetch/push/PR);
 *   - runs the pure `evaluateLocalCIMergeGate` against that live snapshot;
 *   - only when the gate returns `decision === 'pass'` AND the candidate
 *     commit descends from the exact target base tip may the target branch be
 *     fast-forwarded (checked-out clean worktree: `git merge --ff-only`;
 *     otherwise an atomic compare-and-swap `git update-ref <ref> <new> <old>`);
 *   - before the ref update it re-reads the live target tip and re-evaluates
 *     the gate; any target movement aborts with `target_base_moved` and leaves
 *     the target branch untouched (no TOCTOU);
 *   - after the update it reads the ref back and proves the target tree equals
 *     the candidate tree hash.
 *
 * Deliberate P0 limits (documented in
 * docs/implementation/workstreams/local-ci-merge-gate.md):
 *   - fast-forward only: a candidate that does not descend from the exact
 *     current target tip is rejected (`candidate/not_fast_forward`); rebase the
 *     candidate and produce fresh evidence for the new commit/tree instead;
 *   - no merge commit, no force update, no ref rewinding, no push/fetch/PR;
 *   - no cross-process lock beyond git's own atomic compare-and-swap ref
 *     update (checked-out worktrees are re-verified clean before `--ff-only`);
 *   - it is not wired into `createApp`/`createV7LifecycleIntegration`; the
 *     exact lifecycle hook is documented in the workstream note.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import {
  evaluateLocalCIMergeGate,
  isLocalCIGitSha,
  localCISha256,
} from '../../../packages/shall-product/src/localCIEvidenceGate.js';

const GIT_TIMEOUT_MS = 120_000;
const MAX_GIT_BUFFER = 32 * 1024 * 1024;
const GIT_IDENTITY = [
  '-c', 'user.name=Vanthor Local CI Gate',
  '-c', 'user.email=local-ci-gate@vanthor.invalid',
  '-c', 'commit.gpgsign=false',
  '-c', 'core.hooksPath=/dev/null',
];

export class LocalCIMergeGateIntegratorError extends Error {
  constructor(code, message, details = {}) {
    super(`${code}: ${message}`);
    this.name = 'LocalCIMergeGateIntegratorError';
    this.code = code;
    this.details = details;
  }
}

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = (value) => typeof value === 'string' && value.trim().length > 0;

// ---------------------------------------------------------------------------
// Git helpers (argv only, shell:false, local repository only)
// ---------------------------------------------------------------------------

function runGit(repoRoot, args, { gitBinary = 'git', allowFailure = false } = {}) {
  const res = spawnSync(gitBinary, ['-C', repoRoot, ...args], {
    encoding: 'utf8',
    timeout: GIT_TIMEOUT_MS,
    maxBuffer: MAX_GIT_BUFFER,
    shell: false,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' },
  });
  if (res.error) {
    if (allowFailure) return { ok: false, status: 1, stdout: '', stderr: String(res.error.message ?? res.error) };
    throw new LocalCIMergeGateIntegratorError('integrator/git_failed', `git ${args[0] ?? ''} could not start: ${res.error.message ?? res.error}`);
  }
  const ok = res.status === 0;
  if (!ok && !allowFailure) {
    throw new LocalCIMergeGateIntegratorError(
      'integrator/git_failed',
      `git ${args[0] ?? ''} exited ${res.status}: ${String(res.stderr ?? '').trim().slice(0, 500)}`,
    );
  }
  return { ok, status: Number.isInteger(res.status) ? res.status : 1, stdout: res.stdout ?? '', stderr: res.stderr ?? '' };
}

function assertRepository(repoRoot, gitBinary) {
  if (!text(repoRoot)) throw new LocalCIMergeGateIntegratorError('integrator/invalid_repo', 'repoRoot is required');
  const top = runGit(repoRoot, ['rev-parse', '--git-dir'], { gitBinary, allowFailure: true });
  if (!top.ok) throw new LocalCIMergeGateIntegratorError('integrator/not_a_git_repository', `not a local git repository: ${repoRoot}`);
  return top.stdout.trim();
}

function readRefSha(repoRoot, branch, gitBinary) {
  if (!text(branch)) throw new LocalCIMergeGateIntegratorError('integrator/invalid_branch', 'branch is required');
  const res = runGit(repoRoot, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}^{commit}`], { gitBinary, allowFailure: true });
  if (!res.ok) return null;
  const sha = res.stdout.trim().toLowerCase();
  return isLocalCIGitSha(sha) ? sha : null;
}

function readTreeSha(repoRoot, commitSha, gitBinary) {
  const res = runGit(repoRoot, ['rev-parse', '--verify', '--quiet', `${commitSha}^{tree}`], { gitBinary, allowFailure: true });
  if (!res.ok) return null;
  const sha = res.stdout.trim().toLowerCase();
  return isLocalCIGitSha(sha) ? sha : null;
}

function resolveCommit(repoRoot, commitSha, gitBinary) {
  if (!isLocalCIGitSha(commitSha)) return null;
  const res = runGit(repoRoot, ['rev-parse', '--verify', '--quiet', `${commitSha}^{commit}`], { gitBinary, allowFailure: true });
  if (!res.ok) return null;
  const full = res.stdout.trim().toLowerCase();
  return full === commitSha ? full : null;
}

function isAncestor(repoRoot, ancestor, descendant, gitBinary) {
  return runGit(repoRoot, ['merge-base', '--is-ancestor', ancestor, descendant], { gitBinary, allowFailure: true }).ok;
}

function listCheckedOutWorktrees(repoRoot, branch, gitBinary) {
  const res = runGit(repoRoot, ['worktree', 'list', '--porcelain'], { gitBinary, allowFailure: true });
  if (!res.ok) return [];
  const out = [];
  let current = null;
  for (const line of res.stdout.split('\n')) {
    if (line.startsWith('worktree ')) {
      current = { path: line.slice('worktree '.length).trim(), branch: null };
      out.push(current);
    } else if (line.startsWith('branch ') && current) {
      current.branch = line.slice('branch '.length).trim();
    } else if (line.trim() === '') {
      current = null;
    }
  }
  return out.filter((entry) => entry.branch === `refs/heads/${branch}`);
}

/**
 * Stable repository identity derived from the commit graph root(s). A root
 * commit is shared by every clone of the same history, so evidence produced on
 * another device can bind to the same repo id. Callers may pass an explicit
 * project-level repoId instead.
 */
export function deriveLocalCIRepoId({ repoRoot, commitSha, gitBinary = 'git' } = {}) {
  assertRepository(repoRoot, gitBinary);
  const res = runGit(repoRoot, ['rev-list', '--max-parents=0', commitSha], { gitBinary, allowFailure: true });
  if (!res.ok) throw new LocalCIMergeGateIntegratorError('integrator/repo_id_unavailable', `cannot derive repo id from commit ${commitSha}`);
  const roots = res.stdout.split('\n').map((line) => line.trim()).filter(Boolean).sort();
  if (roots.length === 0) throw new LocalCIMergeGateIntegratorError('integrator/repo_id_unavailable', 'commit has no observable root');
  return localCISha256({ localRepoRoots: roots });
}

/** Read the live git snapshot needed by a Local CI merge candidate. */
export function collectLocalCICandidateContext({ repoRoot, branch, commitSha, gitBinary = 'git' } = {}) {
  assertRepository(repoRoot, gitBinary);
  const targetTipSha = readRefSha(repoRoot, branch, gitBinary);
  if (!targetTipSha) throw new LocalCIMergeGateIntegratorError('integrator/target_branch_missing', `target branch ${branch} does not exist`);
  const commit = resolveCommit(repoRoot, commitSha, gitBinary);
  if (!commit) throw new LocalCIMergeGateIntegratorError('integrator/candidate_commit_missing', `candidate commit ${commitSha} does not exist in the local repository`);
  const treeHash = readTreeSha(repoRoot, commit, gitBinary);
  if (!treeHash) throw new LocalCIMergeGateIntegratorError('integrator/candidate_tree_missing', `candidate tree for ${commit} is unreadable`);
  return {
    repoId: deriveLocalCIRepoId({ repoRoot, commitSha: commit, gitBinary }),
    branch,
    commitSha: commit,
    treeHash,
    baseSha: targetTipSha,
    targetTipSha,
  };
}

/**
 * Evaluate the Local CI merge gate and, only on a pass, fast-forward the local
 * target branch to the exact candidate commit.
 *
 * @param {object} input
 * @param {string} input.repoRoot local git repository (working tree or bare)
 * @param {string} input.branch target branch short name (e.g. "main")
 * @param {object} input.candidate candidate metadata; its commitSha, treeHash,
 *   baseSha and targetTipSha are re-read from git and override caller claims
 * @param {Array|object} input.evidenceSet Local CI evidence record(s)
 * @param {object} input.policy versioned merge policy
 * @param {object} [input.requirements] reviews/ownership/authorization/now and
 *   optional observed artifact hashes/log digest
 * @param {string|number|Date} input.now required explicit clock
 * @param {string} [input.repoId] optional trusted repository id; when omitted
 *   the root-commit-derived repo id is used and any candidate.repoId must match
 * @param {string} [input.gitBinary]
 * @param {Function} [input.beforeRefUpdate] optional test/telemetry hook called
 *   after the first gate pass and before the final live target re-read
 * @returns {object} frozen decision-like result (`status: 'merged' | 'rejected'`)
 */
export function integrateLocalCICandidate({
  repoRoot,
  branch,
  candidate,
  evidenceSet,
  policy,
  requirements,
  now,
  repoId,
  gitBinary = 'git',
  beforeRefUpdate,
} = {}) {
  assertRepository(repoRoot, gitBinary);
  if (!text(branch)) throw new LocalCIMergeGateIntegratorError('integrator/invalid_branch', 'branch is required');
  if (!isRecord(candidate)) throw new LocalCIMergeGateIntegratorError('integrator/invalid_candidate', 'candidate must be an object');
  const explicitNow = now !== undefined ? now : (isRecord(requirements) ? requirements.now : undefined);
  if (explicitNow === undefined) throw new LocalCIMergeGateIntegratorError('integrator/now_required', 'an explicit now is required');

  const targetRef = `refs/heads/${branch}`;
  const reject = (stage, reason, decision, extra = {}) => Object.freeze({
    status: 'rejected',
    merged: false,
    stage,
    reason,
    decision: decision ?? null,
    candidateId: isRecord(candidate) ? candidate.candidateId ?? null : null,
    candidateSha: extra.candidateSha ?? null,
    mergedSha: null,
    mergedTreeHash: null,
    candidateTreeHash: extra.candidateTreeHash ?? null,
    targetRef,
    targetShaBefore: extra.targetShaBefore ?? null,
    targetShaAfter: extra.targetShaAfter ?? extra.targetShaBefore ?? null,
    ...extra,
  });

  const targetTipSha = readRefSha(repoRoot, branch, gitBinary);
  if (!targetTipSha) return reject('target', 'target_branch_missing', null, { targetShaBefore: null });

  const candidateSha = resolveCommit(repoRoot, candidate.commitSha, gitBinary);
  if (!candidateSha) return reject('precheck', 'candidate_commit_missing', null, { targetShaBefore: targetTipSha });
  const candidateTreeHash = readTreeSha(repoRoot, candidateSha, gitBinary);
  const declaredTree = isLocalCIGitSha(candidate.treeHash) ? candidate.treeHash.toLowerCase() : null;
  if (!candidateTreeHash || declaredTree !== candidateTreeHash) {
    return reject('precheck', 'candidate_tree_hash_mismatch', null, {
      targetShaBefore: targetTipSha, candidateSha, candidateTreeHash,
      declaredTreeHash: candidate.treeHash ?? null,
    });
  }

  let expectedRepoId;
  if (text(repoId)) expectedRepoId = repoId;
  else {
    expectedRepoId = deriveLocalCIRepoId({ repoRoot, commitSha: candidateSha, gitBinary });
    if (candidate.repoId !== undefined && candidate.repoId !== expectedRepoId) {
      return reject('precheck', 'candidate/repo_mismatch', null, { targetShaBefore: targetTipSha, candidateSha, candidateTreeHash });
    }
  }
  if (candidate.repoId !== undefined && candidate.repoId !== expectedRepoId) {
    return reject('precheck', 'candidate/repo_mismatch', null, { targetShaBefore: targetTipSha, candidateSha, candidateTreeHash });
  }

  // Bind live git facts into the candidate; caller-supplied targetTipSha is
  // never trusted for the no-TOCTOU check.
  const boundCandidate = {
    ...candidate,
    repoId: expectedRepoId,
    branch,
    commitSha: candidateSha,
    treeHash: candidateTreeHash,
    targetTipSha,
  };
  const evalInput = {
    candidate: boundCandidate,
    evidenceSet,
    policy,
    requirements: { ...(isRecord(requirements) ? requirements : {}), now: explicitNow },
    now: explicitNow,
  };
  let decision = evaluateLocalCIMergeGate(evalInput);
  if (decision.decision !== 'pass') {
    return reject('gate', decision.findingCodes[0] ?? 'local_ci_merge_gate/rejected', decision, {
      targetShaBefore: targetTipSha, targetShaAfter: targetTipSha, candidateSha, candidateTreeHash,
    });
  }

  // Fast-forward only at the exact base. A base drift or a non-descendant
  // candidate needs a rebase + fresh evidence for the new commit/tree.
  if (!isAncestor(repoRoot, targetTipSha, candidateSha, gitBinary)) {
    return reject('precheck', 'candidate/not_fast_forward', decision, {
      targetShaBefore: targetTipSha, targetShaAfter: targetTipSha, candidateSha, candidateTreeHash,
    });
  }

  // Optional external event (test/telemetry) happens BEFORE the final live
  // target read, so a target movement here is still observed and rejected.
  if (typeof beforeRefUpdate === 'function') {
    beforeRefUpdate({
      repoRoot, branch, targetRef, targetTipSha, candidateSha, candidateTreeHash,
      candidateId: candidate.candidateId ?? null, bindingDigest: decision.bindingDigest ?? null,
    });
  }

  const confirmedTip = readRefSha(repoRoot, branch, gitBinary);
  if (!confirmedTip) {
    return reject('toctou', 'target_branch_missing', decision, {
      targetShaBefore: targetTipSha, targetShaAfter: null, candidateSha, candidateTreeHash,
    });
  }
  if (confirmedTip !== targetTipSha) {
    const movedCandidate = { ...boundCandidate, targetTipSha: confirmedTip };
    const movedDecision = evaluateLocalCIMergeGate({ ...evalInput, candidate: movedCandidate });
    const reason = movedDecision.findingCodes[0] ?? 'target/base_moved';
    return reject('toctou', reason, movedDecision, {
      targetShaBefore: targetTipSha, targetShaAfter: confirmedTip, candidateSha, candidateTreeHash,
    });
  }
  // Re-evaluate at the second live snapshot: freshness/authorization and the
  // binding digest must still be exactly the pass we issued.
  const reDecision = evaluateLocalCIMergeGate({ ...evalInput, candidate: { ...boundCandidate, targetTipSha: confirmedTip } });
  if (reDecision.decision !== 'pass' || reDecision.bindingDigest !== decision.bindingDigest) {
    return reject('toctou', reDecision.findingCodes[0] ?? 'local_ci_merge_gate/binding_changed', reDecision, {
      targetShaBefore: targetTipSha, targetShaAfter: confirmedTip, candidateSha, candidateTreeHash,
    });
  }
  decision = reDecision;

  // Checked-out target worktree: never touch a dirty tree; otherwise use the
  // ordinary fast-forward merge so the working tree follows the branch.
  const checkedOut = listCheckedOutWorktrees(repoRoot, branch, gitBinary);
  let updatedVia = null;
  if (checkedOut.length > 0) {
    const worktreePath = existsSync(checkedOut[0].path) ? realpathSync(checkedOut[0].path) : checkedOut[0].path;
    const status = runGit(worktreePath, ['status', '--porcelain'], { gitBinary, allowFailure: true });
    if (!status.ok) {
      return reject('ref-update', 'target_worktree_unreadable', decision, {
        targetShaBefore: targetTipSha, targetShaAfter: confirmedTip, candidateSha, candidateTreeHash,
      });
    }
    if (status.stdout.trim().length > 0) {
      return reject('ref-update', 'target_worktree_dirty', decision, {
        targetShaBefore: targetTipSha, targetShaAfter: confirmedTip, candidateSha, candidateTreeHash,
      });
    }
    const head = runGit(worktreePath, ['rev-parse', 'HEAD'], { gitBinary, allowFailure: true }).stdout.trim().toLowerCase();
    if (head !== confirmedTip) {
      return reject('toctou', 'target_worktree_head_changed', decision, {
        targetShaBefore: targetTipSha, targetShaAfter: readRefSha(repoRoot, branch, gitBinary), candidateSha, candidateTreeHash,
      });
    }
    const merged = runGit(worktreePath, [...GIT_IDENTITY, 'merge', '--ff-only', '--quiet', candidateSha], { gitBinary, allowFailure: true });
    if (!merged.ok) {
      const nowTip = readRefSha(repoRoot, branch, gitBinary);
      return reject('ref-update', nowTip !== confirmedTip ? 'target/base_moved' : 'ref_update_failed', decision, {
        targetShaBefore: targetTipSha, targetShaAfter: nowTip, candidateSha, candidateTreeHash,
      });
    }
    updatedVia = 'ff-merge';
  } else {
    const updated = runGit(repoRoot, ['update-ref', targetRef, candidateSha, confirmedTip], { gitBinary, allowFailure: true });
    if (!updated.ok) {
      const nowTip = readRefSha(repoRoot, branch, gitBinary);
      return reject('ref-update', nowTip !== confirmedTip ? 'target/base_moved' : 'ref_update_failed', decision, {
        targetShaBefore: targetTipSha, targetShaAfter: nowTip, candidateSha, candidateTreeHash,
      });
    }
    updatedVia = 'update-ref';
  }

  const targetShaAfter = readRefSha(repoRoot, branch, gitBinary);
  const branchTreeHash = targetShaAfter ? readTreeSha(repoRoot, targetShaAfter, gitBinary) : null;
  if (targetShaAfter !== candidateSha || branchTreeHash !== candidateTreeHash) {
    return reject('verify', 'merged_tree_verification_failed', decision, {
      targetShaBefore: targetTipSha, targetShaAfter, candidateSha, candidateTreeHash,
      mergedSha: targetShaAfter, mergedTreeHash: branchTreeHash, updatedVia,
    });
  }

  return Object.freeze({
    status: 'merged',
    merged: true,
    candidateId: candidate.candidateId ?? null,
    candidateSha,
    mergedSha: targetShaAfter,
    mergedTreeHash: branchTreeHash,
    candidateTreeHash,
    treeMatchesCandidate: branchTreeHash === candidateTreeHash,
    fastForward: true,
    targetRef,
    targetShaBefore: targetTipSha,
    targetShaAfter,
    updatedVia,
    gateDecision: decision,
    gateBindingDigest: decision.bindingDigest ?? null,
  });
}
