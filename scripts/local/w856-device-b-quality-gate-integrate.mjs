#!/usr/bin/env node
// w856 — real local git replica + integrator proof for the eleventh Device B
// candidate 684b53b1 (DEVICE-B-LOCAL-MODEL-QUALITY-LEDGER, LOCAL ONLY).
//
// Steps:
//   1. Clone the shared local object store into a throwaway /tmp replica,
//      remove the clone-created origin remote, and create/checkout the target
//      branch at the exact base 70d9f591.
//   2. Call the real-git integrator integrateLocalCICandidate
//      (checked-out clean target -> ff-merge path), assert gate PASS + exact
//      before/after SHA/tree.
//   3. Create the durable shared-repo ref
//      refs/heads/swarm/device-b-local-model-quality-gated at the
//      integrated candidate (create-only; never overwrites; lead HEAD is
//      untouched).
//   4. Negative controls in a second replica: stale evidence, wrong-commit
//      evidence, tampered evidence digest, and target-moved TOCTOU.
//
// No network, no push/fetch/PR, never the Lead's HEAD or main.
//
// Usage: node scripts/local/w856-device-b-quality-gate-integrate.mjs
//
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createLocalCIEvidence,
  evaluateLocalCIMergeGate,
} from '../../packages/shall-product/src/localCIEvidenceGate.js';
import {
  integrateLocalCICandidate,
  deriveLocalCIRepoId,
} from '../../apps/local-runtime/src/localCIMergeGateIntegrator.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const EV = join(ROOT, 'reports/evidence/device-b-git-gate-2026-12-25-r245');
const CANDIDATE = '684b53b12d84bd81d3d66a9d62b3112400ffe52f';
const CANDIDATE_TREE = 'da4e4c646aab0aab82e1d34094ebb600ca32c860';
const PARENT = '70d9f5915d8833230736845c516f2c4a5ade18ea';
const BASE = '70d9f5915d8833230736845c516f2c4a5ade18ea';
const BASE_TREE = '49b36781546322d132d7f235de779a0b681b9285';
const BRANCH = 'swarm/device-b-local-model-quality-ledger';
const REF = `refs/heads/${BRANCH}`;
const GATED_BRANCH = 'swarm/device-b-local-model-quality-gated';
const GATED_REF = `refs/heads/${GATED_BRANCH}`;
const VERIFY_REF = 'refs/w856-verify/device-b-local-model-quality-ledger';
const EVIDENCE_COMMIT = '49d8482544a4223d953fde4e33e979be5cfa3c4a';
const REPLICA = '/tmp/w856-localci-replica';
const NEGATIVE_REPLICA = '/tmp/w856-localci-negative-replica';
const ZERO = '0'.repeat(40);

function assert(condition, message) {
  if (!condition) throw new Error(`ASSERT: ${message}`);
}
function git(cwd, args, opts = {}) {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...opts }).trim();
}
function revParseOptional(cwd, ref) {
  try { return git(cwd, ['rev-parse', '--verify', '--quiet', ref]); } catch { return null; }
}
function rmReplica(path) {
  assert(path === REPLICA || path === NEGATIVE_REPLICA, `refusing to remove unexpected path ${path}`);
  assert(path.startsWith('/tmp/w856-'), 'temp path guard');
  if (existsSync(path)) rmSync(path, { recursive: true, force: true });
}
function makeReplica(path) {
  rmReplica(path);
  const commonDir = git(ROOT, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  execFileSync('git', ['clone', '--shared', '--quiet', commonDir, path], { stdio: ['ignore', 'pipe', 'pipe'] });
  // Purely local replica: remove the clone-created origin remote so no fetch
  // from any remote can happen. Objects remain reachable via local alternates.
  git(path, ['remote', 'remove', 'origin']);
  assert(git(path, ['remote']).split('\n').filter(Boolean).length === 0, 'replica has no remotes');
  git(path, ['checkout', '--quiet', '-B', BRANCH, BASE]);
  assert(git(path, ['rev-parse', 'HEAD']) === BASE, 'replica HEAD at base');
  assert(git(path, ['branch', '--show-current']) === BRANCH, 'replica on target branch');
  assert(git(path, ['cat-file', '-t', CANDIDATE]) === 'commit', 'candidate object present in replica');
  assert(git(path, ['rev-parse', `${CANDIDATE}^{tree}`]) === CANDIDATE_TREE, 'candidate tree');
  assert(git(path, ['status', '--porcelain']) === '', 'replica clean before integration');
  return {
    path,
    commonDir,
    targetShaBefore: git(path, ['rev-parse', REF]),
    targetTreeBefore: git(path, ['rev-parse', `${REF}^{tree}`]),
    headBefore: git(path, ['rev-parse', 'HEAD']),
  };
}

const policy = JSON.parse(readFileSync(join(EV, 'policy.json'), 'utf8'));
const candidate = JSON.parse(readFileSync(join(EV, 'candidate.json'), 'utf8'));
const requirements = JSON.parse(readFileSync(join(EV, 'requirements.json'), 'utf8'));
const evidenceX86 = JSON.parse(readFileSync(join(EV, 'evidence-x86_64.json'), 'utf8'));
const evidenceArm = JSON.parse(readFileSync(join(EV, 'evidence-arm64.json'), 'utf8'));
const evidenceSet = [evidenceX86, evidenceArm];
const NOW = requirements.now;
assert(Number.isFinite(Date.parse(NOW)), 'explicit now');

// ---------------------------------------------------------------------------
// 1+2. Positive: fresh local replica, real-git integrator.
// ---------------------------------------------------------------------------
const replica = makeReplica(REPLICA);
assert(replica.targetShaBefore === BASE, `replica target before ${replica.targetShaBefore}`);
assert(replica.targetTreeBefore === BASE_TREE, `replica base tree ${replica.targetTreeBefore}`);
const repoId = deriveLocalCIRepoId({ repoRoot: REPLICA, commitSha: CANDIDATE });
assert(repoId === candidate.repoId, `repoId replica ${repoId} vs candidate ${candidate.repoId}`);

const result = integrateLocalCICandidate({
  repoRoot: REPLICA,
  branch: BRANCH,
  candidate,
  evidenceSet,
  policy,
  requirements,
  now: NOW,
});
assert(result.status === 'merged' && result.merged === true, `integrator did not merge: ${JSON.stringify(result.findingCodes ?? result.reason ?? result.status)} ${JSON.stringify(result.gateDecision?.findingCodes ?? [])}`);
assert(result.targetShaBefore === BASE, 'integrator targetShaBefore');
assert(result.targetShaAfter === CANDIDATE, 'integrator targetShaAfter');
assert(result.candidateSha === CANDIDATE, 'integrator candidateSha');
assert(result.mergedTreeHash === CANDIDATE_TREE && result.candidateTreeHash === CANDIDATE_TREE, 'integrator tree proof');
assert(result.treeMatchesCandidate === true, 'integrator treeMatchesCandidate');
assert(result.updatedVia === 'ff-merge', `integrator updatedVia ${result.updatedVia}`);

const afterSha = git(REPLICA, ['rev-parse', REF]);
assert(afterSha === CANDIDATE, `replica target after ${afterSha}`);
const afterTree = git(REPLICA, ['rev-parse', `${REF}^{tree}`]);
assert(afterTree === CANDIDATE_TREE, `replica target tree after ${afterTree}`);
const headAfter = git(REPLICA, ['rev-parse', 'HEAD']);
assert(headAfter === CANDIDATE, `replica HEAD after ${headAfter}`);
const statusAfter = git(REPLICA, ['status', '--porcelain']);
assert(statusAfter === '', `replica worktree dirty after: ${statusAfter}`);
let ffCheck = true;
try { git(REPLICA, ['merge-base', '--is-ancestor', BASE, afterSha]); } catch { ffCheck = false; }
assert(ffCheck, 'after is a fast-forward descendant of base');
assert(git(REPLICA, ['rev-list', '--count', `${BASE}..${afterSha}`]) === '1', 'exactly one commit in the fast-forward (684b53b1)');
assert(git(REPLICA, ['rev-parse', '--short', '--abbrev-ref', 'HEAD']) === BRANCH, 'HEAD is target branch');

const gateDecision = result.gateDecision;
const gateDecisionFile = JSON.parse(readFileSync(join(EV, 'gate-decision.json'), 'utf8'));
assert(gateDecision.decision === 'pass' && gateDecision.allowed === true, 'integrator gate pass');
assert(gateDecision.bindingDigest === gateDecisionFile.bindingDigest, `bindingDigest replica ${gateDecision.bindingDigest} vs evaluation ${gateDecisionFile.bindingDigest}`);
assert(gateDecision.policyDigest === gateDecisionFile.policyDigest && gateDecision.candidateDigest === gateDecisionFile.candidateDigest && gateDecision.evidenceDigest === gateDecisionFile.evidenceDigest, 'replica gate digests equal the stored gate decision');

// ---------------------------------------------------------------------------
// 3. Durable shared-repo ref (create-only; no checkout, no HEAD change).
// ---------------------------------------------------------------------------
const sharedHeadBefore = git(ROOT, ['rev-parse', 'HEAD']);
const sharedBranchBefore = git(ROOT, ['branch', '--show-current']);
const sharedCandidateBranchBefore = revParseOptional(ROOT, REF);
assert(sharedCandidateBranchBefore === EVIDENCE_COMMIT, `shared candidate branch stays at w855 evidence commit ${EVIDENCE_COMMIT}, got ${sharedCandidateBranchBefore}`);
const verifyRefSha = revParseOptional(ROOT, VERIFY_REF);
assert(verifyRefSha === CANDIDATE, `verify ref ${verifyRefSha}`);
const existing = revParseOptional(ROOT, GATED_REF);
let durableAction;
if (existing === null) {
  execFileSync('git', ['-C', ROOT, 'update-ref', GATED_REF, CANDIDATE, ZERO], { stdio: ['ignore', 'pipe', 'pipe'] });
  durableAction = 'created';
} else {
  assert(existing === CANDIDATE, `durable ref exists at unexpected ${existing}`);
  durableAction = 'already-at-candidate';
}
const durableAfter = git(ROOT, ['rev-parse', GATED_REF]);
const durableTree = git(ROOT, ['rev-parse', `${GATED_REF}^{tree}`]);
assert(durableAfter === CANDIDATE && durableTree === CANDIDATE_TREE, 'durable ref at candidate');
assert(git(ROOT, ['rev-parse', 'HEAD']) === sharedHeadBefore, 'shared repo HEAD unchanged');
assert(git(ROOT, ['branch', '--show-current']) === sharedBranchBefore, 'shared repo current branch unchanged');
assert(git(ROOT, ['rev-parse', REF]) === sharedCandidateBranchBefore, 'shared candidate branch unchanged by replica or gated ref');

const generatedAt = new Date().toISOString();
const integrationResult = {
  schema: 'w856.device-b-local-model-quality-ledger.gate.integration-result.v1',
  generatedAt,
  localOnly: true,
  network: 'none (no remote was used or fetched; replica origin remote removed; clone --shared from local common object dir)',
  gateNow: NOW,
  replicaRoot: REPLICA,
  replicaCommonDir: replica.commonDir,
  targetRef: REF,
  branch: BRANCH,
  candidate: { sha: CANDIDATE, tree: CANDIDATE_TREE, parent: PARENT, base: BASE, baseTree: BASE_TREE, candidateId: candidate.candidateId },
  before: { sha: replica.targetShaBefore, tree: replica.targetTreeBefore, head: replica.headBefore },
  after: { sha: afterSha, tree: afterTree, head: headAfter, worktreeClean: statusAfter === '' },
  fastForward: { isDescendant: ffCheck, commitsInRange: Number(git(REPLICA, ['rev-list', '--count', `${BASE}..${afterSha}`])) },
  updatedVia: result.updatedVia,
  result,
  durableRef: { ref: GATED_REF, action: durableAction, before: existing, after: durableAfter, tree: durableTree, sharedHeadBefore, sharedHeadAfter: git(ROOT, ['rev-parse', 'HEAD']), sharedBranchBefore, sharedBranchAfter: git(ROOT, ['branch', '--show-current']) },
  sharedRefs: {
    candidateBranch: { ref: REF, shaBefore: sharedCandidateBranchBefore, shaAfter: git(ROOT, ['rev-parse', REF]), note: 'pre-existing w855 evidence branch observed before/after; NOT moved by this gate (the /tmp replica only resets its own local branch to base)' },
    verifyRef: { ref: VERIFY_REF, sha: revParseOptional(ROOT, VERIFY_REF), note: 'local verification ref created by the w856 bundle fetch (no checkout)' },
    workerHead: { shaBefore: sharedHeadBefore, shaAfter: git(ROOT, ['rev-parse', 'HEAD']), branchBefore: sharedBranchBefore, branchAfter: git(ROOT, ['branch', '--show-current']), note: 'this worker worktree HEAD/branch (not the Lead worktree); left unchanged by the gate' },
  },
};
writeFileSync(join(EV, 'integration-result.json'), JSON.stringify(integrationResult, null, 2) + '\n');

// ---------------------------------------------------------------------------
// 4. Negative controls — all must reject and never advance a non-replica target.
// ---------------------------------------------------------------------------
const controls = [];

// 4a. Stale evidence: same records evaluated 25 h later than the run window.
{
  const staleNow = new Date(Date.parse(NOW) + 25 * 60 * 60 * 1000).toISOString();
  const decision = evaluateLocalCIMergeGate({ candidate, evidenceSet, policy, requirements: { ...requirements, now: staleNow }, now: staleNow });
  assert(decision.decision === 'reject' && decision.findingCodes.includes('evidence/stale'), `stale control did not reject as expected: ${decision.findingCodes.join(',')}`);
  controls.push({ id: 'stale-evidence', description: 'same sealed evidence evaluated 25h later (beyond 24h maxEvidenceAgeMs)', now: staleNow, decision: decision.decision, allowed: decision.allowed, findingCodes: decision.findingCodes, expectedIncludes: 'evidence/stale' });
}

// 4b. Wrong-commit evidence: reseal the arm64 record body against base commit/tree.
{
  const wrong = createLocalCIEvidence({ ...evidenceArm, evidenceId: 'ev-NEGATIVE-wrong-commit-684b53b1-as-base', commitSha: BASE, treeHash: BASE_TREE });
  const decision = evaluateLocalCIMergeGate({ candidate, evidenceSet: [evidenceX86, wrong], policy, requirements, now: NOW });
  assert(decision.decision === 'reject' && decision.findingCodes.includes('evidence/commit_mismatch'), `wrong-commit control: ${decision.findingCodes.join(',')}`);
  controls.push({ id: 'wrong-commit-evidence', description: 'arm64 evidence resealed (valid digest) against base commit/tree instead of candidate', decision: decision.decision, allowed: decision.allowed, findingCodes: decision.findingCodes, expectedIncludes: 'evidence/commit_mismatch' });
}

// 4c. Tampered evidence digest: flip body field without resealing.
{
  const tampered = { ...evidenceArm, commitSha: BASE };
  const decision = evaluateLocalCIMergeGate({ candidate, evidenceSet: [evidenceX86, tampered], policy, requirements, now: NOW });
  assert(decision.decision === 'reject' && decision.findingCodes.includes('evidence/digest_mismatch'), `tampered-digest control: ${decision.findingCodes.join(',')}`);
  controls.push({ id: 'tampered-evidence-digest', description: 'arm64 evidence.commitSha edited without resealing the digest', decision: decision.decision, allowed: decision.allowed, findingCodes: decision.findingCodes, expectedIncludes: 'evidence/digest_mismatch' });
}

// 4d. Target moved TOCTOU: fresh negative replica advances its target right
// after the gate pass and before the integrator's final live re-read.
{
  makeReplica(NEGATIVE_REPLICA);
  const movedSha = git(NEGATIVE_REPLICA, ['-c', 'user.name=w856 negative control', '-c', 'user.email=w856-negative-control@shall.invalid', 'commit-tree', BASE_TREE, '-p', BASE, '-m', 'w856 negative control: target moved between gate pass and ref update']);
  assert(movedSha !== BASE && movedSha !== CANDIDATE, 'moved sha distinct');
  let hookInvoked = false;
  const negResult = integrateLocalCICandidate({
    repoRoot: NEGATIVE_REPLICA,
    branch: BRANCH,
    candidate,
    evidenceSet,
    policy,
    requirements,
    now: NOW,
    beforeRefUpdate: ({ targetRef }) => {
      hookInvoked = true;
      execFileSync('git', ['-C', NEGATIVE_REPLICA, 'update-ref', targetRef, movedSha, BASE]);
    },
  });
  const finalSha = git(NEGATIVE_REPLICA, ['rev-parse', REF]);
  assert(hookInvoked === true, 'negative hook invoked');
  assert(negResult.status === 'rejected' && negResult.merged === false, `moved target not rejected: ${negResult.status}`);
  assert(negResult.stage === 'toctou', `moved target stage ${negResult.stage}`);
  assert(finalSha === movedSha, `moved target final sha ${finalSha} != ${movedSha}`);
  controls.push({
    id: 'target-moved-toctou',
    description: 'target branch advanced between the first gate pass and the final live re-read (beforeRefUpdate hook); negative replica only',
    expectedStage: 'toctou', status: negResult.status, merged: negResult.merged, stage: negResult.stage, reason: negResult.reason,
    findingCodes: negResult.decision?.findingCodes ?? [], targetShaBefore: negResult.targetShaBefore, targetShaAfter: negResult.targetShaAfter,
    finalTargetSha: finalSha, movedSha, targetUnchangedByIntegrator: finalSha === movedSha, negativeReplica: NEGATIVE_REPLICA,
  });
}

const negativeControls = {
  schema: 'w856.device-b-local-model-quality-ledger.gate.negative-controls.v1',
  generatedAt,
  gateNow: NOW,
  allRejectedAsExpected: controls.every((c) => (c.decision ? c.decision === 'reject' : c.status === 'rejected')),
  controls,
};
assert(negativeControls.allRejectedAsExpected === true, 'all negative controls rejected');
writeFileSync(join(EV, 'negative-controls.json'), JSON.stringify(negativeControls, null, 2) + '\n');

console.log(JSON.stringify({
  status: result.status,
  updatedVia: result.updatedVia,
  targetRef: REF,
  targetShaBefore: result.targetShaBefore,
  targetShaAfter: result.targetShaAfter,
  mergedTreeHash: result.mergedTreeHash,
  gateBindingDigest: gateDecision.bindingDigest,
  durableRef: integrationResult.durableRef,
  negativeControls: controls.map((c) => ({ id: c.id, outcome: c.decision ?? c.status, codes: c.findingCodes })),
}, null, 2));
