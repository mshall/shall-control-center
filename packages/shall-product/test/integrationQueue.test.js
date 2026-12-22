import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  INTEGRATION_QUEUE_SCHEMA,
  INTEGRATION_QUEUE_TARGET_SCHEMA,
  INTEGRATION_QUEUE_CANDIDATE_SCHEMA,
  INTEGRATION_CANDIDATE_STATUSES,
  RESOURCE_KINDS,
  INTEGRATION_RESOLUTION_CHOICES,
  REQUIRED_INTEGRATION_OPERATIONS,
  IntegrationQueueError,
  createIntegrationQueueState,
  openIntegrationQueue,
  enqueueCandidate,
  acquireWriterLease,
  heartbeatWriterLease,
  expireWriterLease,
  releaseWriterLease,
  claimCandidate,
  observeTargetBase,
  requeueCandidate,
  rejectCandidate,
  releaseCandidateResources,
  integrateCandidate,
  getIntegrationQueue,
  getIntegrationCandidate,
  snapshotIntegrationQueue,
  integrationQueueDigest,
  integrationTargetKey,
  normalizeRepository,
  normalizeTargetBranch,
  normalizeRepoPath,
  normalizeChangedFiles,
  normalizeResourceKey,
  normalizeResourceKeys,
} from '../src/integrationQueue.js';

const T0 = '2026-12-22T10:00:00.000Z';
const T0_MS = Date.parse(T0);
const at = (ms = 0) => new Date(T0_MS + ms).toISOString();

const REPO = 'github.com/acme/widget';
const BRANCH = 'main';
const TARGET = Object.freeze({ repository: REPO, targetBranch: BRANCH });

const sha = (label) => createHash('sha256').update(label).digest('hex').slice(0, 40);
const B0 = sha('base-0');
const B1 = sha('base-1');
const B2 = sha('base-2');
const CA = sha('candidate-a');
const CB = sha('candidate-b');
const CC = sha('candidate-c');
const CFIX = sha('candidate-b-fix');
const WRONG = sha('wrong-commit');

function assertIqError(fn, code) {
  assert.throws(fn, (error) => {
    assert.ok(error instanceof IntegrationQueueError, `expected IntegrationQueueError, got ${error}`);
    assert.equal(error.code, code);
    return true;
  });
}

function openQueue(state = createIntegrationQueueState(), tgt = TARGET, now = T0) {
  return openIntegrationQueue(state, { ...tgt, now }).state;
}

function enqueueOne(state, tgt = TARGET, overrides = {}) {
  const result = enqueueCandidate(state, {
    repository: tgt.repository,
    targetBranch: tgt.targetBranch,
    now: overrides.now ?? T0,
    candidateId: overrides.candidateId,
    candidateSha: overrides.candidateSha ?? CA,
    baseSha: overrides.baseSha ?? B0,
    changedFiles: overrides.changedFiles ?? ['src/app.js'],
    resourceKeys: overrides.resourceKeys ?? [],
    author: overrides.author ?? { id: 'dev-1', name: 'Dev One' },
    title: overrides.title,
  });
  return result;
}

function acquireLease(state, { writerId = 'writer-1', now = T0, leaseMs = 60_000, target: tgt = TARGET } = {}) {
  return acquireWriterLease(state, {
    repository: tgt.repository, targetBranch: tgt.targetBranch, writerId, now, leaseMs,
  });
}

function claimFor(state, {
  writerId = 'writer-1', token, candidateId, now = T0, target: tgt = TARGET,
} = {}) {
  return claimCandidate(state, {
    repository: tgt.repository, targetBranch: tgt.targetBranch,
    writerId, token, candidateId, now,
  });
}

function releaseLease(state, { writerId = 'writer-1', token, now = T0, target: tgt = TARGET } = {}) {
  return releaseWriterLease(state, {
    repository: tgt.repository, targetBranch: tgt.targetBranch, writerId, token, now,
  });
}

function queueOf(state, tgt = TARGET) {
  return getIntegrationQueue(state, tgt);
}

/**
 * In-memory simulation of the injected disposable-workspace contract. It never
 * touches git or the filesystem; commit "contents" are just feature sets so a
 * combined-check callback can fail only when two individually green changes
 * meet in one integrated commit.
 */
function makeWorld({ checkOutput, mergeConflicts, rebaseConflicts } = {}) {
  const commits = new Map();
  const calls = [];
  const workspaces = new Map();
  let workspaceCounter = 0;

  const register = (commitSha, features = []) => {
    commits.set(commitSha, { features: new Set(features) });
    return commitSha;
  };
  const featuresOf = (commitSha) => new Set(commits.get(commitSha)?.features ?? []);

  const operations = {
    createWorkspace(input) {
      calls.push({ op: 'createWorkspace', ...input });
      workspaceCounter += 1;
      const workspaceId = `ws_${workspaceCounter}`;
      workspaces.set(workspaceId, {
        baseSha: input.baseSha, candidateSha: input.candidateSha, integratedSha: null,
      });
      return {
        workspaceId, disposable: true, baseSha: input.baseSha, candidateSha: input.candidateSha,
      };
    },
    rebaseCandidate(input) {
      calls.push({ op: 'rebaseCandidate', ...input });
      const conflicts = typeof rebaseConflicts === 'function' ? rebaseConflicts(input) : rebaseConflicts;
      if (conflicts) return { ok: false, conflicts };
      const nextSha = sha(`rebase:${input.candidateSha}:${input.ontoBaseSha}:${input.attempt}`);
      if (!commits.has(nextSha)) commits.set(nextSha, { features: featuresOf(input.candidateSha) });
      const workspace = workspaces.get(input.workspaceId);
      if (workspace) { workspace.candidateSha = nextSha; workspace.baseSha = input.ontoBaseSha; }
      return { ok: true, candidateSha: nextSha, baseSha: input.ontoBaseSha };
    },
    mergeCandidate(input) {
      calls.push({ op: 'mergeCandidate', ...input });
      const conflicts = typeof mergeConflicts === 'function' ? mergeConflicts(input) : mergeConflicts;
      if (conflicts) return { ok: false, conflicts };
      const workspace = workspaces.get(input.workspaceId);
      const integratedSha = sha(`merge:${input.baseSha}:${input.candidateSha}:${workspaceCounter}`);
      const features = new Set([...featuresOf(input.baseSha), ...featuresOf(input.candidateSha)]);
      commits.set(integratedSha, { features });
      if (workspace) { workspace.integratedSha = integratedSha; workspace.baseSha = input.baseSha; }
      return { ok: true, integratedSha, baseSha: input.baseSha };
    },
    runCombinedChecks(input) {
      calls.push({ op: 'runCombinedChecks', ...input });
      const features = featuresOf(input.integratedSha);
      let result = typeof checkOutput === 'function' ? checkOutput(input, features, { calls, commits }) : checkOutput;
      if (!result) {
        const jointlyFailing = features.has('A') && features.has('B');
        result = jointlyFailing
          ? {
            passed: false,
            checks: [
              { name: 'unit', passed: true },
              { name: 'combined', passed: false, message: 'A and B are jointly incompatible' },
            ],
            diagnostics: [{ code: 'semantic-conflict', message: 'combined integration breaks invariant' }],
          }
          : {
            passed: true,
            checks: [{ name: 'unit', passed: true }, { name: 'combined', passed: true }],
          };
      }
      return {
        candidateSha: input.candidateSha,
        baseSha: input.baseSha,
        integratedSha: input.integratedSha,
        ...result,
      };
    },
    disposeWorkspace(input) {
      calls.push({ op: 'disposeWorkspace', ...input });
      workspaces.delete(input.workspaceId);
      return { disposed: true };
    },
  };

  return { operations, calls, commits, register, featuresOf, workspaces };
}

// ---------------------------------------------------------------------------
// Canonical identities
// ---------------------------------------------------------------------------

test('canonical repository, branch, changed path and shared-resource identities collapse equivalent spellings', () => {
  for (const spelling of [
    'https://GitHub.com/Acme/Widget.git',
    'http://github.com/acme/widget/',
    'ssh://git@github.com/Acme/Widget.git',
    'git@github.com:acme/widget.git',
    'github.com/acme/widget',
  ]) {
    assert.equal(normalizeRepository(spelling), 'github.com/acme/widget', spelling);
  }
  assert.equal(normalizeRepository('https://git.example.com/Team/Repo.git'), 'git.example.com/Team/Repo');
  assert.equal(normalizeRepository('/Users/me/Repo/../Repo/'), '/Users/me/Repo');
  assert.equal(normalizeRepository('file:///Users/me/Repo/'), '/Users/me/Repo');
  assert.equal(normalizeRepository('Acme/Widget'), 'Acme/Widget');
  assert.equal(integrationTargetKey({ repository: 'git@github.com:Acme/Widget.git', targetBranch: 'refs/heads/main' }),
    integrationTargetKey(TARGET));
  assert.notEqual(
    integrationTargetKey({ repository: REPO, targetBranch: 'main' }),
    integrationTargetKey({ repository: REPO, targetBranch: 'release' }),
  );

  assertIqError(() => normalizeRepository('https://github.com:443/Acme/Widget?token=1'), 'integration_queue/invalid_repository');
  assertIqError(() => normalizeRepository('https://user:password@github.com/acme/widget'), 'integration_queue/invalid_repository');
  assertIqError(() => normalizeRepository(''), 'integration_queue/invalid_repository');
  assertIqError(() => normalizeRepository('file://remote-host/Users/me/repo'), 'integration_queue/invalid_repository');

  assert.equal(normalizeTargetBranch(' refs/heads/main '), 'main');
  assert.equal(normalizeTargetBranch('release/v7.1'), 'release/v7.1');
  assertIqError(() => normalizeTargetBranch('refs/tags/v1'), 'integration_queue/invalid_branch');
  assertIqError(() => normalizeTargetBranch('main..next'), 'integration_queue/invalid_branch');
  assertIqError(() => normalizeTargetBranch('main..'), 'integration_queue/invalid_branch');

  assert.equal(normalizeRepoPath('.\\src//A/../B.ts'), 'src/B.ts');
  assert.equal(normalizeRepoPath('./docs/e\u0301.md'), normalizeRepoPath('docs/é.md'));
  assert.equal(normalizeRepoPath('a/b/../../c.txt'), 'c.txt');
  assertIqError(() => normalizeRepoPath('/etc/passwd'), 'integration_queue/invalid_path');
  assertIqError(() => normalizeRepoPath('../outside.txt'), 'integration_queue/invalid_path');
  assertIqError(() => normalizeRepoPath('.git/config'), 'integration_queue/invalid_path');
  assertIqError(() => normalizeRepoPath('src/\u0000evil.ts'), 'integration_queue/invalid_path');
  assert.deepEqual(normalizeChangedFiles(['src/b.ts', './src/a.ts', 'src\\a.ts', 'src/b.ts']), ['src/a.ts', 'src/b.ts']);

  assert.equal(normalizeResourceKey('migration:0007_add_users.sql'), 'migration_prefix:0007');
  assert.equal(
    normalizeResourceKey('migration:0007_add_users.sql'),
    normalizeResourceKey({ kind: 'migration_prefix', value: '0007' }),
  );
  assert.equal(normalizeResourceKey('migration_prefix:db/migrations/0007_users.sql'), 'migration_prefix:0007');
  assert.equal(normalizeResourceKey('generated:./docs/API.md'), 'generated_file:docs/API.md');
  assert.equal(normalizeResourceKey('generated_file:docs\\API.md'), 'generated_file:docs/API.md');
  assert.equal(normalizeResourceKey('binary:dist/./app.dmg'), normalizeResourceKey({ kind: 'binary', value: 'dist/app.dmg' }));
  assert.equal(normalizeResourceKey(`binary:sha256:${'a'.repeat(64)}`), `binary:sha256:${'a'.repeat(64)}`);
  assert.equal(normalizeResourceKey({ kind: 'port', value: '8080' }), 'port:8080');
  assert.equal(normalizeResourceKey('port:8080'), 'port:8080');
  assert.equal(
    normalizeResourceKey({ kind: 'deployment_target', value: 'Production / US-East' }),
    'deployment_target:production/us-east',
  );
  assert.equal(
    normalizeResourceKey('deploy_target:production/US-East'),
    'deployment_target:production/us-east',
  );
  assert.deepEqual(normalizeResourceKeys(['port:9000', 'port:8080', { kind: 'port', value: 8080 }]), ['port:8080', 'port:9000']);
  assertIqError(() => normalizeResourceKey('port:70000'), 'integration_queue/invalid_resource');
  assertIqError(() => normalizeResourceKey('unknown_kind:x'), 'integration_queue/invalid_resource');
  assertIqError(() => normalizeResourceKey('missing-colon'), 'integration_queue/invalid_resource');
});

// ---------------------------------------------------------------------------
// Enqueue / per-target isolation
// ---------------------------------------------------------------------------

test('enqueue canonicalises content, is idempotent for duplicates and keeps target queues isolated', () => {
  let state = openQueue();
  const release = { repository: REPO, targetBranch: 'release' };
  state = openQueue(state, release);
  const other = { repository: 'github.com/acme/other', targetBranch: 'main' };
  state = openQueue(state, other);

  const first = enqueueOne(state, TARGET, {
    candidateId: 'cand-A',
    candidateSha: CA.toUpperCase(),
    baseSha: B0,
    changedFiles: ['src/b.js', './src/a.js', 'src\\a.js'],
    resourceKeys: ['port:8080', { kind: 'migration_prefix', value: '0007_add_users.sql' }],
    title: '  Add app  ',
  });
  assert.equal(first.enqueued, true);
  assert.equal(first.candidate.status, 'queued');
  assert.equal(first.candidate.candidateSha, CA);
  assert.equal(first.candidate.submittedSha, CA);
  assert.deepEqual(first.candidate.changedFiles, ['src/a.js', 'src/b.js']);
  assert.deepEqual(first.candidate.resourceKeys, ['migration_prefix:0007', 'port:8080']);
  assert.equal(first.candidate.title, 'Add app');
  assert.deepEqual(first.candidate.author, { id: 'dev-1', name: 'Dev One' });
  assert.equal(first.candidate.needsRebase, false);
  state = first.state;
  assert.equal(Object.isFrozen(state), true);
  assert.equal(Object.isFrozen(state.queues[first.candidate.queueKey]), true);
  assert.equal(Object.isFrozen(first.candidate), true);

  const digest = integrationQueueDigest(state);
  const duplicate = enqueueOne(state, TARGET, {
    candidateId: 'cand-A',
    candidateSha: CA,
    baseSha: B0,
    changedFiles: ['src/a.js', 'src/b.js'],
    resourceKeys: ['port:8080', 'migration:0007_add_users.sql'],
    title: 'different title',
  });
  assert.equal(duplicate.enqueued, false);
  assert.equal(duplicate.duplicate, true);
  assert.equal(duplicate.state, state);
  assert.equal(integrationQueueDigest(duplicate.state), digest);
  assertIqError(
    () => enqueueOne(state, TARGET, { candidateId: 'cand-A', candidateSha: CB, baseSha: B0 }),
    'integration_queue/candidate_exists',
  );

  // Same candidate sha can live in another target/branch; resources are per queue.
  const rel = enqueueOne(state, release, { candidateId: 'cand-R', candidateSha: CA, baseSha: B0, resourceKeys: ['port:8080'] });
  const oth = enqueueOne(rel.state, other, { candidateId: 'cand-O', candidateSha: CB, baseSha: B1 });
  assert.equal(rel.enqueued, true);
  assert.equal(oth.enqueued, true);
  assert.equal(rel.candidate.queueKey, integrationTargetKey({ ...release }));
  assert.notEqual(rel.candidate.queueKey, oth.candidate.queueKey);
  assert.notEqual(rel.candidate.queueKey, first.candidate.queueKey);

  // Independent leases and independent resource reservations per target.
  state = oth.state;
  const mainLease = acquireLease(state, { writerId: 'w-main', now: at(0), leaseMs: 5_000 });
  state = mainLease.state;
  const relLease = acquireLease(state, { writerId: 'w-release', now: at(1), leaseMs: 5_000, target: release });
  state = relLease.state;
  assert.equal(mainLease.ownershipToken, 1);
  assert.equal(relLease.ownershipToken, 1);
  const mainClaim = claimFor(state, { writerId: 'w-main', token: 1, candidateId: 'cand-A', now: at(2) });
  state = mainClaim.state;
  const relClaim = claimFor(state, { writerId: 'w-release', token: 1, candidateId: 'cand-R', now: at(3), target: release });
  state = relClaim.state;
  assert.equal(queueOf(state, release).resourceHolders['port:8080'].candidateId, 'cand-R');
  // `other` queue never changed since the enqueue above.
  assert.equal(queueOf(state, other).candidates['cand-O'].status, 'queued');
});

// ---------------------------------------------------------------------------
// Writer lease / stale writer
// ---------------------------------------------------------------------------

test('writer lease is exclusive, monotonic, heartbeat-extended and reclaims after expiry; stale writers fail closed', () => {
  let state = openQueue();
  state = enqueueOne(state, TARGET, { candidateId: 'A', candidateSha: CA, baseSha: B0, resourceKeys: ['port:8080'] }).state;

  const first = acquireLease(state, { writerId: 'w1', now: at(0), leaseMs: 1_000 });
  state = first.state;
  assert.equal(first.ownershipToken, 1);
  assert.equal(first.lease.writerId, 'w1');
  assert.equal(first.lease.expiresAt, at(1_000));
  assert.equal(first.lease.candidateId, null);

  assertIqError(() => acquireLease(state, { writerId: 'w2', now: at(100), leaseMs: 500 }), 'integration_queue/writer_busy');

  const claimed = claimFor(state, { writerId: 'w1', token: 1, candidateId: 'A', now: at(100) });
  state = claimed.state;
  assert.equal(claimed.claim.attempt, 1);
  assert.equal(claimed.claim.token, 1);
  assert.equal(claimed.claim.baseSha, B0);
  assert.equal(queueOf(state).candidates.A.status, 'integrating');
  assert.equal(queueOf(state).resourceHolders['port:8080'].candidateId, 'A');
  assert.deepEqual(queueOf(state).candidates.A.activeAttempt, {
    token: 1, writerId: 'w1', attempt: 1, startedAt: at(100), baseShaAtStart: B0, candidateShaAtStart: CA,
  });

  const beat = heartbeatWriterLease(state, {
    ...TARGET, writerId: 'w1', token: 1, now: at(500), leaseMs: 1_000,
  });
  state = beat.state;
  assert.equal(beat.lease.expiresAt, at(1_500));
  assert.equal(beat.extendedByMs, 500);
  assert.equal(beat.lease.lastHeartbeatAt, at(500));
  assert.equal(beat.lease.token, 1);

  // Heartbeat at the exact expiry is refused; the expired lease can then be reclaimed.
  assertIqError(
    () => heartbeatWriterLease(state, { ...TARGET, writerId: 'w1', token: 1, now: at(1_500), leaseMs: 1_000 }),
    'integration_queue/lease_expired',
  );

  const expired = expireWriterLease(state, { ...TARGET, now: at(1_500) });
  assert.equal(expired.expired, true);
  assert.deepEqual(expired.requeued, ['A']);
  state = expired.state;
  assert.equal(queueOf(state).writerLease, null);
  assert.equal(queueOf(state).candidates.A.status, 'queued');
  assert.equal(queueOf(state).candidates.A.activeAttempt, null);
  assert.equal(queueOf(state).candidates.A.needsRebase, false);
  assert.equal(queueOf(state).candidates.A.requeueCount, 1);
  assert.equal(queueOf(state).candidates.A.lastRequeueReason, 'lease-expired');
  assert.deepEqual(queueOf(state).resourceHolders, {});

  const second = acquireLease(state, { writerId: 'w2', now: at(1_500), leaseMs: 1_000 });
  state = second.state;
  assert.equal(second.ownershipToken, 2);
  assert.equal(second.lease.expiresAt, at(2_500));

  // The old writer's token is spent: heartbeat, release, claim and integrate all fail.
  assertIqError(
    () => heartbeatWriterLease(state, { ...TARGET, writerId: 'w1', token: 1, now: at(1_600), leaseMs: 1_000 }),
    'integration_queue/stale_writer',
  );
  assertIqError(
    () => releaseLease(state, { writerId: 'w1', token: 1, now: at(1_600) }),
    'integration_queue/stale_writer',
  );
  assertIqError(
    () => claimFor(state, { writerId: 'w1', token: 1, candidateId: 'A', now: at(1_600) }),
    'integration_queue/stale_writer',
  );
  const world = makeWorld();
  world.register(B0, []); world.register(CA, ['A']);
  let calls = 0;
  assertIqError(
    () => integrateCandidate({
      state, ...TARGET, writerId: 'w1', token: 1, candidateId: 'A', now: at(1_600),
      operations: { ...world.operations, createWorkspace(...args) { calls += 1; return world.operations.createWorkspace(...args); } },
    }),
    'integration_queue/stale_writer',
  );
  assert.equal(calls, 0);
  // The rejected operation did not mutate the state.
  assert.equal(queueOf(state).writerLease.token, 2);
  assert.equal(queueOf(state).candidates.A.status, 'queued');

  const reclaimed = claimFor(state, { writerId: 'w2', token: 2, candidateId: 'A', now: at(1_600) });
  state = reclaimed.state;
  assert.equal(reclaimed.claim.attempt, 2);
  assert.equal(reclaimed.claim.token, 2);
  assert.equal(queueOf(state).candidates.A.status, 'integrating');
  assert.equal(queueOf(state).resourceHolders['port:8080'].ownershipToken, 2);
});

test('both previous writers are rejected after ownership moves on (tokens 1 -> 2 -> 3)', () => {
  let state = openQueue();
  state = enqueueOne(state, TARGET, { candidateId: 'A', candidateSha: CA, baseSha: B0 }).state;

  const l1 = acquireLease(state, { writerId: 'w1', now: at(0), leaseMs: 1_000 });
  state = releaseLease(l1.state, { writerId: 'w1', token: 1, now: at(100) }).state;

  const l2 = acquireLease(state, { writerId: 'w2', now: at(200), leaseMs: 1_000 });
  state = l2.state;
  assert.equal(l2.ownershipToken, 2);

  // Token 1 is no longer current while w2 holds token 2.
  for (const attempt of [
    () => heartbeatWriterLease(state, { ...TARGET, writerId: 'w1', token: 1, now: at(300) }),
    () => releaseLease(state, { writerId: 'w1', token: 1, now: at(300) }),
    () => claimFor(state, { writerId: 'w1', token: 1, candidateId: 'A', now: at(300) }),
  ]) assertIqError(attempt, 'integration_queue/stale_writer');

  const expired = expireWriterLease(state, { ...TARGET, now: at(1_200) });
  state = expired.state;
  assert.equal(expired.expired, true);
  const l3 = acquireLease(state, { writerId: 'w1', now: at(1_300), leaseMs: 1_000 });
  state = l3.state;
  assert.equal(l3.ownershipToken, 3);

  // Token 2 is now stale too: neither w2 heartbeat/release/claim/integrate is accepted.
  for (const attempt of [
    () => heartbeatWriterLease(state, { ...TARGET, writerId: 'w2', token: 2, now: at(1_400) }),
    () => releaseLease(state, { writerId: 'w2', token: 2, now: at(1_400) }),
    () => claimFor(state, { writerId: 'w2', token: 2, candidateId: 'A', now: at(1_400) }),
  ]) assertIqError(attempt, 'integration_queue/stale_writer');
  const world = makeWorld();
  assertIqError(
    () => integrateCandidate({
      state, ...TARGET, writerId: 'w2', token: 2, candidateId: 'A', now: at(1_400), operations: world.operations,
    }),
    'integration_queue/stale_writer',
  );
  assert.equal(world.calls.length, 0);
  assert.equal(queueOf(state).writerLease.token, 3);
  assert.equal(queueOf(state).candidates.A.status, 'queued');
});

test('releasing a writer lease requeues its claimed candidate, frees resources and spends the token', () => {
  let state = openQueue();
  state = enqueueOne(state, TARGET, {
    candidateId: 'A', candidateSha: CA, baseSha: B0, resourceKeys: ['port:9000'],
  }).state;
  const lease = acquireLease(state, { writerId: 'w1', now: at(0), leaseMs: 5_000 });
  state = lease.state;
  state = claimFor(state, { writerId: 'w1', token: 1, candidateId: 'A', now: at(100) }).state;
  assert.equal(queueOf(state).candidates.A.status, 'integrating');
  assert.equal(queueOf(state).resourceHolders['port:9000'].candidateId, 'A');

  assertIqError(
    () => releaseCandidateResources(state, { ...TARGET, candidateId: 'A', now: at(110) }),
    'integration_queue/candidate_integrating',
  );

  const released = releaseLease(state, { writerId: 'w1', token: 1, now: at(200) });
  assert.equal(released.released, true);
  assert.deepEqual(released.requeued, ['A']);
  state = released.state;
  assert.equal(queueOf(state).writerLease, null);
  assert.equal(queueOf(state).candidates.A.status, 'queued');
  assert.equal(queueOf(state).candidates.A.activeAttempt, null);
  assert.equal(queueOf(state).candidates.A.requeueCount, 1);
  assert.equal(queueOf(state).candidates.A.lastRequeueReason, 'lease-released');
  assert.deepEqual(queueOf(state).resourceHolders, {});
  assert.equal(queueOf(state).candidates.A.needsRebase, false);

  // Spent token is stale for heartbeat, claim and integrate.
  assertIqError(
    () => heartbeatWriterLease(state, { ...TARGET, writerId: 'w1', token: 1, now: at(300) }),
    'integration_queue/stale_writer',
  );
  assertIqError(
    () => claimFor(state, { writerId: 'w1', token: 1, candidateId: 'A', now: at(300) }),
    'integration_queue/stale_writer',
  );

  const second = acquireLease(state, { writerId: 'w2', now: at(300), leaseMs: 5_000 });
  state = second.state;
  assert.equal(second.ownershipToken, 2);
  const reclaimed = claimFor(state, { writerId: 'w2', token: 2, candidateId: 'A', now: at(400) });
  state = reclaimed.state;
  assert.equal(reclaimed.claim.attempt, 2);

  const world = makeWorld();
  world.register(B0, []); world.register(CA, ['A']);
  const integrated = integrateCandidate({
    state, ...TARGET, writerId: 'w2', token: 2, candidateId: 'A', now: at(500), operations: world.operations,
  });
  assert.equal(integrated.outcome.status, 'integrated');
  state = integrated.state;
  assert.equal(queueOf(state).candidates.A.status, 'integrated');
  assert.equal(queueOf(state).resourceHolders['port:9000'].candidateId, 'A');
  assert.ok(world.calls.some((call) => call.op === 'disposeWorkspace'));

  const freed = releaseCandidateResources(state, { ...TARGET, candidateId: 'A', now: at(600), reason: 'owner released after merge' });
  assert.deepEqual(freed.released, ['port:9000']);
  state = freed.state;
  assert.deepEqual(queueOf(state).resourceHolders, {});
});

// ---------------------------------------------------------------------------
// Base drift / rebase / rerun
// ---------------------------------------------------------------------------

test('target base drift requeues in-flight work; integration rebases and reruns combined checks on the new exact base', () => {
  let state = openQueue();
  state = enqueueOne(state, TARGET, {
    candidateId: 'A', candidateSha: CA, baseSha: B0, resourceKeys: ['migration:0042'],
  }).state;
  const lease = acquireLease(state, { writerId: 'w1', now: at(0), leaseMs: 30_000 });
  state = lease.state;
  state = claimFor(state, { writerId: 'w1', token: 1, candidateId: 'A', now: at(100) }).state;
  assert.equal(queueOf(state).candidates.A.status, 'integrating');
  assert.equal(queueOf(state).resourceHolders['migration_prefix:0042'].candidateId, 'A');

  const beforeBase = queueOf(state).baseSha;
  const drift = observeTargetBase(state, {
    ...TARGET, baseSha: B1, now: at(1_000), source: 'owner-commit',
  });
  assert.equal(drift.changed, true);
  assert.equal(drift.previousBaseSha, beforeBase);
  assert.equal(drift.baseSha, B1);
  assert.deepEqual(drift.requeued, ['A']);
  state = drift.state;
  const queue = queueOf(state);
  assert.equal(queue.baseSha, B1);
  assert.deepEqual(queue.baseHistory, [B0, B1]);
  assert.equal(queue.baseGeneration, 2);
  assert.equal(queue.candidates.A.status, 'queued');
  assert.equal(queue.candidates.A.activeAttempt, null);
  assert.equal(queue.candidates.A.needsRebase, true);
  assert.equal(queue.candidates.A.requeueCount, 1);
  assert.equal(queue.candidates.A.lastRequeueReason, 'base-drift-inflight');
  assert.deepEqual(queue.resourceHolders, {});
  assert.equal(queue.writerLease.candidateId, null);
  assert.equal(queue.writerLease.token, 1, 'base drift does not silently hand the writer lease to someone else');

  const same = observeTargetBase(state, { ...TARGET, baseSha: B1, now: at(1_100) });
  assert.equal(same.changed, false);
  assert.equal(same.state, state);
  assert.deepEqual(same.requeued, []);

  // Rewinding to any previously observed base is refused (no destructive rollback).
  assertIqError(
    () => observeTargetBase(state, { ...TARGET, baseSha: B0, now: at(1_200) }),
    'integration_queue/base_rollback_refused',
  );

  const world = makeWorld();
  world.register(B0, []);
  world.register(B1, ['owner-edit']);
  world.register(CA, ['A']);

  const result = integrateCandidate({
    state, ...TARGET, writerId: 'w1', token: 1, candidateId: 'A', now: at(2_000),
    operations: world.operations, requiredChecks: ['unit', 'combined'],
  });
  assert.equal(result.outcome.status, 'integrated');
  state = result.state;

  const ops = world.calls.map((call) => call.op);
  assert.deepEqual(ops, ['createWorkspace', 'rebaseCandidate', 'mergeCandidate', 'runCombinedChecks', 'disposeWorkspace']);
  const [createCall, rebaseCall, mergeCall, checkCall] = world.calls;

  assert.equal(createCall.baseSha, B1);
  assert.equal(createCall.candidateSha, CA);
  assert.equal(rebaseCall.candidateSha, CA);
  assert.equal(rebaseCall.ontoBaseSha, B1);
  assert.equal(rebaseCall.attempt, 2, 'the candidate was re-claimed for its second attempt');

  const rebased = result.candidate.candidateSha;
  assert.notEqual(rebased, CA);
  assert.equal(result.candidate.baseSha, B1);
  assert.equal(result.candidate.rebases.length, 1);
  assert.equal(result.candidate.rebases[0].fromSha, CA);
  assert.equal(result.candidate.rebases[0].toSha, rebased);
  assert.equal(result.candidate.rebases[0].ontoBaseSha, B1);

  assert.equal(mergeCall.baseSha, B1);
  assert.equal(mergeCall.candidateSha, rebased);
  assert.equal(checkCall.candidateSha, rebased, 'combined checks must name the exact rebased candidate commit');
  assert.equal(checkCall.baseSha, B1, 'combined checks must name the exact current base commit');
  assert.equal(checkCall.integratedSha, result.outcome.integratedSha);
  assert.deepEqual(checkCall.requiredChecks, ['combined', 'unit']);
  assert.equal(checkCall.attempt, 2);
  assert.equal(checkCall.candidateSha === rebaseCall.candidateSha, false, 'checks ran on the rebased commit, not the submitted one');

  const after = queueOf(state);
  assert.equal(after.baseSha, result.outcome.integratedSha);
  assert.deepEqual(after.baseHistory, [B0, B1, result.outcome.integratedSha]);
  assert.equal(after.candidates.A.status, 'integrated');
  assert.equal(after.candidates.A.validation.status, 'passed');
  assert.equal(after.candidates.A.integrated.baseSha, B1);
  assert.equal(after.candidates.A.integrated.integratedSha, result.outcome.integratedSha);
  assert.deepEqual(after.candidates.A.integrated.checks.map((check) => [check.name, check.passed]),
    [['combined', true], ['unit', true]]);
  assert.equal(after.resourceHolders['migration_prefix:0042'].candidateId, 'A');
  assert.equal(after.writerLease.candidateId, null);
  assert.equal(after.writerLease.token, 1);

  // The injected workspace only ever received the new base; the owner commit was not rewritten.
  assert.equal(world.commits.get(B1).features.has('owner-edit'), true);
  assert.equal(world.commits.get(result.outcome.integratedSha).features.has('owner-edit'), true);
  assert.equal(world.commits.get(result.outcome.integratedSha).features.has('A'), true);

  const seqs = after.events.map((event) => event.seq);
  assert.deepEqual(seqs, seqs.map((_, index) => index + 1));
  assert.equal(after.seq, after.events.length);
});

test('combined checks that do not echo the exact candidate, base or integrated commit never integrate and are requeued', () => {
  let world = null;
  let attempt = 0;
  world = makeWorld({
    checkOutput(input) {
      attempt += 1;
      if (attempt === 1) return { candidateSha: WRONG, passed: true, checks: [{ name: 'unit', passed: true }] };
      if (attempt === 2) return { baseSha: sha('other-base'), passed: true, checks: [{ name: 'unit', passed: true }] };
      if (attempt === 3) return { integratedSha: WRONG, passed: true, checks: [{ name: 'unit', passed: true }] };
      return { passed: true, checks: [{ name: 'unit', passed: true }, { name: 'combined', passed: true }] };
    },
  });
  world.register(B0, []);
  world.register(CA, ['A']);

  let state = openQueue();
  state = enqueueOne(state, TARGET, { candidateId: 'A', candidateSha: CA, baseSha: B0, resourceKeys: ['port:8181'] }).state;
  const lease = acquireLease(state, { writerId: 'w1', now: at(0), leaseMs: 60_000 });
  state = lease.state;

  const first = integrateCandidate({
    state, ...TARGET, writerId: 'w1', token: 1, candidateId: 'A', now: at(100), operations: world.operations,
  });
  assert.equal(first.outcome.status, 'requeued');
  assert.equal(first.outcome.kind, 'stale_verification');
  assert.equal(first.outcome.code, 'check-result-mismatch');
  assert.deepEqual(first.outcome.expected, { candidateSha: CA, baseSha: B0, integratedSha: first.outcome.observed.integratedSha });
  assert.equal(first.outcome.observed.candidateSha, WRONG);
  state = first.state;
  assert.equal(queueOf(state).candidates.A.status, 'queued');
  assert.equal(queueOf(state).candidates.A.integrated, null);
  assert.equal(queueOf(state).candidates.A.validation.status, 'stale');
  assert.equal(queueOf(state).candidates.A.validation.code, 'check-result-mismatch');
  assert.equal(queueOf(state).baseSha, B0, 'a mismatched check result never moves the target base');
  assert.deepEqual(queueOf(state).resourceHolders, {}, 'stale verification releases resource holds');
  assert.equal(queueOf(state).candidates.A.requeueCount, 1);
  assert.equal(queueOf(state).candidates.A.lastRequeueReason, 'stale-verification');
  assert.equal(queueOf(state).writerLease.token, 1);

  const second = integrateCandidate({
    state, ...TARGET, writerId: 'w1', token: 1, candidateId: 'A', now: at(200), operations: world.operations,
  });
  assert.equal(second.outcome.status, 'requeued');
  assert.equal(second.outcome.observed.baseSha, sha('other-base'));
  state = second.state;
  assert.equal(queueOf(state).baseSha, B0);

  const third = integrateCandidate({
    state, ...TARGET, writerId: 'w1', token: 1, candidateId: 'A', now: at(300), operations: world.operations,
  });
  assert.equal(third.outcome.status, 'requeued');
  assert.equal(third.outcome.observed.integratedSha, WRONG);
  state = third.state;
  assert.equal(queueOf(state).candidates.A.status, 'queued');
  assert.equal(queueOf(state).candidates.A.integrated, null);
  assert.equal(queueOf(state).baseSha, B0);

  const fourth = integrateCandidate({
    state, ...TARGET, writerId: 'w1', token: 1, candidateId: 'A', now: at(400), operations: world.operations,
    requiredChecks: ['combined'],
  });
  assert.equal(fourth.outcome.status, 'integrated');
  state = fourth.state;
  assert.equal(attempt, 4);
  assert.equal(queueOf(state).baseSha, fourth.outcome.integratedSha);
  assert.equal(queueOf(state).candidates.A.validation.status, 'passed');
  assert.deepEqual(queueOf(state).resourceHolders['port:8181'].candidateId, 'A');
  assert.equal(world.calls.filter((call) => call.op === 'disposeWorkspace').length, 4);
});

// ---------------------------------------------------------------------------
// Combined semantic failure with individually green candidates
// ---------------------------------------------------------------------------

test('two individually green candidates whose combination fails are blocked with diagnostics and owner/repair choices', () => {
  const world = makeWorld();
  world.register(B0, []);
  world.register(CA, ['A']);
  world.register(CB, ['B']);

  const solo = { repository: REPO, targetBranch: 'solo' };
  let state = openQueue();
  state = openQueue(state, solo);
  state = enqueueOne(state, TARGET, { candidateId: 'A', candidateSha: CA, baseSha: B0, changedFiles: ['a.js'] }).state;
  state = enqueueOne(state, TARGET, { candidateId: 'B', candidateSha: CB, baseSha: B0, changedFiles: ['b.js'] }).state;
  state = enqueueOne(state, solo, { candidateId: 'Bsolo', candidateSha: CB, baseSha: B0, changedFiles: ['b.js'] }).state;

  // Candidate B alone, on its own target, is green.
  let soloLease = acquireLease(state, { writerId: 'solo-writer', now: at(0), leaseMs: 60_000, target: solo });
  state = soloLease.state;
  const soloResult = integrateCandidate({
    state, ...solo, writerId: 'solo-writer', token: 1, candidateId: 'Bsolo', now: at(10),
    operations: world.operations, requiredChecks: ['combined'],
  });
  assert.equal(soloResult.outcome.status, 'integrated');
  assert.deepEqual(soloResult.outcome.checks.map((check) => check.passed), [true, true]);
  state = soloResult.state;

  // Candidate A alone on main is green.
  const mainLease = acquireLease(state, { writerId: 'main-writer', now: at(20), leaseMs: 60_000 });
  state = mainLease.state;
  const greenA = integrateCandidate({
    state, ...TARGET, writerId: 'main-writer', token: 1, candidateId: 'A', now: at(30),
    operations: world.operations, requiredChecks: ['combined'],
  });
  assert.equal(greenA.outcome.status, 'integrated');
  assert.deepEqual(greenA.outcome.checks.map((check) => check.passed), [true, true]);
  state = greenA.state;
  const mainBaseAfterA = queueOf(state).baseSha;
  assert.equal(mainBaseAfterA, greenA.outcome.integratedSha);
  const mainEventsBeforeB = queueOf(state).seq;

  // B is automatically requeued because main's base advanced; when rebased and
  // combined with A the combined check fails even though both were green alone.
  const blocked = integrateCandidate({
    state, ...TARGET, writerId: 'main-writer', token: 1, candidateId: 'B', now: at(40),
    operations: world.operations, requiredChecks: ['combined', 'unit'],
  });
  assert.equal(blocked.outcome.status, 'blocked');
  assert.equal(blocked.outcome.kind, 'combined_check_failed');
  state = blocked.state;
  const queue = queueOf(state);
  const candidate = queue.candidates.B;
  assert.equal(candidate.status, 'conflict');
  assert.equal(candidate.integrated, null);
  assert.equal(candidate.conflict.code, 'combined_check_failed');
  assert.equal(candidate.conflict.semantic, true);
  assert.equal(candidate.conflict.combined, true);
  assert.equal(candidate.conflict.candidateSha, candidate.candidateSha);
  assert.equal(candidate.conflict.baseSha, mainBaseAfterA);
  assert.deepEqual(candidate.conflict.failedChecks.map((check) => check.name), ['combined']);
  assert.deepEqual(candidate.conflict.failedChecks.map((check) => check.passed), [false]);
  assert.deepEqual(candidate.conflict.checks.map((check) => [check.name, check.passed]),
    [['combined', false], ['unit', true]]);
  assert.equal(candidate.conflict.integratedSha, blocked.outcome.diagnostic.integratedSha);
  assert.ok(candidate.conflict.integratedSha);
  assert.equal(candidate.conflict.missingRequiredChecks.length, 0);
  assert.equal(candidate.conflict.targetBranchUnchanged, true);
  assert.equal(candidate.conflict.ownerEditsPreserved, true);
  assert.deepEqual(candidate.conflict.resolution.choices.map((choice) => choice.id),
    INTEGRATION_RESOLUTION_CHOICES.map((choice) => choice.id));
  assert.deepEqual(candidate.conflict.resolution.choices.map((choice) => choice.action),
    ['requeue_candidate', 'reject_candidate', 'none']);
  assert.equal(candidate.conflict.diagnostics[0].code, 'semantic-conflict');
  assert.equal(candidate.validation.status, 'failed');
  assert.equal(candidate.validation.reportedPass, false);
  assert.equal(candidate.rebases.length, 1, 'B was rebased onto the integrated A base before checks');
  assert.equal(candidate.baseSha, mainBaseAfterA);

  assert.equal(queue.baseSha, mainBaseAfterA, 'a failing combined check never moves the target base');
  assert.equal(queue.events.some((event) => event.type === 'candidate_integrated' && event.candidateId === 'B'), false);
  assert.ok(queue.seq > mainEventsBeforeB);
  assert.equal(queue.resourceHolders && Object.keys(queue.resourceHolders).length, 0);
  assert.equal(queue.writerLease.token, 1);
  assert.equal(queue.writerLease.candidateId, null);

  // Owner repairs the candidate commit and requeues it: fresh checks then pass.
  world.register(CFIX, ['Bfix']);
  const requeued = requeueCandidate(state, {
    ...TARGET, candidateId: 'B', candidateSha: CFIX, baseSha: mainBaseAfterA, now: at(50),
    reason: 'owner repaired the semantic conflict',
  });
  assert.equal(requeued.requeued, true);
  assert.equal(requeued.candidate.status, 'queued');
  assert.equal(requeued.candidate.conflict, null);
  assert.equal(requeued.candidate.validation, null);
  assert.equal(requeued.candidate.candidateSha, CFIX);
  assert.equal(requeued.candidate.needsRebase, false);
  state = requeued.state;

  const repaired = integrateCandidate({
    state, ...TARGET, writerId: 'main-writer', token: 1, candidateId: 'B', now: at(60),
    operations: world.operations, requiredChecks: ['combined', 'unit'],
  });
  assert.equal(repaired.outcome.status, 'integrated');
  state = repaired.state;
  assert.equal(queueOf(state).candidates.B.status, 'integrated');
  assert.equal(queueOf(state).baseSha, repaired.outcome.integratedSha);
  const checkCalls = world.calls.filter((call) => call.op === 'runCombinedChecks');
  assert.equal(checkCalls.length, 4);
  // solo B, main A, main B(blocked), main B(repaired)
  assert.equal(checkCalls[2].baseSha, mainBaseAfterA);
  assert.notEqual(checkCalls[2].candidateSha, CB, 'the blocked run checked the rebased candidate SHA');
});

// ---------------------------------------------------------------------------
// Shared resource exclusivity
// ---------------------------------------------------------------------------

test('shared migration prefix, generated file, binary, port and deployment target claims are exclusive', () => {
  const world = makeWorld();
  world.register(B0, []);
  world.register(CA, ['resource-a']);
  world.register(CB, ['resource-b']);

  const resourcesA = [
    'migration:0007_add_users.sql',
    'generated:./docs/API.md',
    'binary:dist/app.dmg',
    'port:8080',
    { kind: 'deployment_target', value: 'Production/US-East' },
  ];
  const resourcesB = [
    { kind: 'migration_prefix', value: '0007' },
    { kind: 'generated_file', value: 'docs\\API.md' },
    { kind: 'binary', value: 'dist/./app.dmg' },
    { kind: 'port', value: '8080' },
    { kind: 'deployment_target', value: 'production / us-east' },
  ];

  let state = openQueue();
  state = enqueueOne(state, TARGET, { candidateId: 'A', candidateSha: CA, baseSha: B0, resourceKeys: resourcesA }).state;
  state = enqueueOne(state, TARGET, { candidateId: 'B', candidateSha: CB, baseSha: B0, resourceKeys: resourcesB }).state;
  const keys = queueOf(state).candidates.A.resourceKeys;
  assert.deepEqual(keys, queueOf(state).candidates.B.resourceKeys);
  assert.deepEqual(keys, [
    'binary:dist/app.dmg',
    'deployment_target:production/us-east',
    'generated_file:docs/API.md',
    'migration_prefix:0007',
    'port:8080',
  ]);

  const lease = acquireLease(state, { writerId: 'w1', now: at(0), leaseMs: 60_000 });
  state = lease.state;
  const integratedA = integrateCandidate({
    state, ...TARGET, writerId: 'w1', token: 1, candidateId: 'A', now: at(100),
    operations: world.operations, requiredChecks: ['unit'],
  });
  assert.equal(integratedA.outcome.status, 'integrated');
  state = integratedA.state;
  const baseAfterA = queueOf(state).baseSha;
  for (const key of keys) {
    assert.equal(queueOf(state).resourceHolders[key].candidateId, 'A', key);
  }
  assert.equal(Object.keys(queueOf(state).resourceHolders).length, keys.length);

  const callsBeforeB = world.calls.length;
  const blockedB = integrateCandidate({
    state, ...TARGET, writerId: 'w1', token: 1, candidateId: 'B', now: at(200),
    operations: world.operations, requiredChecks: ['unit'],
  });
  assert.equal(blockedB.outcome.status, 'blocked');
  assert.equal(blockedB.outcome.kind, 'shared_resource_conflict');
  state = blockedB.state;
  assert.equal(queueOf(state).candidates.B.status, 'conflict');
  assert.equal(queueOf(state).candidates.B.conflict.code, 'shared_resource_conflict');
  assert.equal(queueOf(state).candidates.B.conflict.resources.length, 5);
  assert.deepEqual(queueOf(state).candidates.B.conflict.resources.map((resource) => resource.resourceKey), keys);
  assert.equal(queueOf(state).candidates.B.conflict.resources.every((resource) => resource.holderCandidateId === 'A'), true);
  assert.equal(queueOf(state).candidates.B.conflict.resolution.status, 'blocked_awaiting_owner');
  assert.equal(queueOf(state).candidates.B.conflict.targetBranchUnchanged, true);
  assert.equal(queueOf(state).candidates.B.conflict.ownerEditsPreserved, true);
  assert.equal(world.calls.length, callsBeforeB, 'a resource conflict must not create or touch a workspace');
  assert.equal(queueOf(state).baseSha, baseAfterA);
  for (const key of keys) {
    assert.equal(queueOf(state).resourceHolders[key].candidateId, 'A', 'only one holder per resource key');
  }

  // Owner can free the integrated holder's resource keys, then requeue the blocked candidate.
  const released = releaseCandidateResources(state, { ...TARGET, candidateId: 'A', now: at(300), reason: 'owner released' });
  assert.deepEqual(released.released, keys);
  state = released.state;
  assert.deepEqual(queueOf(state).resourceHolders, {});
  const requeuedB = requeueCandidate(state, { ...TARGET, candidateId: 'B', now: at(310), reason: 'resources freed' });
  assert.equal(requeuedB.candidate.status, 'queued');
  assert.equal(requeuedB.candidate.needsRebase, true, 'B was built on the base before A integrated');
  state = requeuedB.state;

  const integratedB = integrateCandidate({
    state, ...TARGET, writerId: 'w1', token: 1, candidateId: 'B', now: at(400),
    operations: world.operations, requiredChecks: ['unit'],
  });
  assert.equal(integratedB.outcome.status, 'integrated');
  state = integratedB.state;
  for (const key of keys) {
    assert.equal(queueOf(state).resourceHolders[key].candidateId, 'B');
  }
  assert.equal(Object.keys(queueOf(state).resourceHolders).length, keys.length);
  assert.equal(queueOf(state).candidates.A.status, 'integrated');
});

// ---------------------------------------------------------------------------
// Merge/rebase conflict diagnostics
// ---------------------------------------------------------------------------

test('merge and rebase conflicts produce diagnostics and owner choices without moving the target', () => {
  const mergeWorld = makeWorld({
    mergeConflicts: ['src/z.js', { path: 'src/a.js', message: 'both branches edited the same function' }],
  });
  mergeWorld.register(B0, []); mergeWorld.register(CA, ['A']);
  let state = openQueue();
  state = enqueueOne(state, TARGET, { candidateId: 'A', candidateSha: CA, baseSha: B0, resourceKeys: ['port:7000'] }).state;
  const lease = acquireLease(state, { writerId: 'w1', now: at(0), leaseMs: 60_000 });
  state = lease.state;

  const mergeBlocked = integrateCandidate({
    state, ...TARGET, writerId: 'w1', token: 1, candidateId: 'A', now: at(100),
    operations: mergeWorld.operations, requiredChecks: ['unit'],
  });
  assert.equal(mergeBlocked.outcome.status, 'blocked');
  assert.equal(mergeBlocked.outcome.kind, 'merge_conflict');
  state = mergeBlocked.state;
  let candidate = queueOf(state).candidates.A;
  assert.equal(candidate.status, 'conflict');
  assert.equal(candidate.conflict.code, 'merge_conflict');
  assert.deepEqual(candidate.conflict.conflicts, [
    { path: 'src/a.js', message: 'both branches edited the same function', kind: null },
    { path: 'src/z.js', message: null, kind: null },
  ]);
  assert.deepEqual(candidate.conflict.resolution.choices.map((choice) => choice.id),
    ['owner_repair_and_requeue', 'reject_candidate', 'leave_blocked']);
  assert.equal(candidate.conflict.targetBranchUnchanged, true);
  assert.equal(candidate.conflict.ownerEditsPreserved, true);
  assert.equal(queueOf(state).baseSha, B0);
  assert.deepEqual(queueOf(state).resourceHolders, {});
  assert.equal(mergeWorld.calls.some((call) => call.op === 'runCombinedChecks'), false, 'checks never run after a failed merge');
  assert.equal(mergeWorld.calls.filter((call) => call.op === 'disposeWorkspace').length, 1);
  assert.equal(queueOf(state).writerLease.token, 1);
  assert.equal(queueOf(state).writerLease.candidateId, null);

  // A new rejected/requeued lifecycle can follow; conflict status cannot integrate directly.
  assertIqError(
    () => integrateCandidate({
      state, ...TARGET, writerId: 'w1', token: 1, candidateId: 'A', now: at(200),
      operations: mergeWorld.operations,
    }),
    'integration_queue/candidate_blocked',
  );
  const rejected = rejectCandidate(state, { ...TARGET, candidateId: 'A', now: at(200), reason: 'owner rejected conflicting commit' });
  assert.equal(rejected.rejected, true);
  state = rejected.state;
  assert.equal(queueOf(state).candidates.A.status, 'rejected');
  assert.equal(queueOf(state).candidates.A.rejected.reason, 'owner rejected conflicting commit');

  // Rebase conflict: base drifts first, then the injected rebase refuses.
  const rebaseWorld = makeWorld({ rebaseConflicts: [{ path: 'migrations/0042.sql', message: 'conflicts with owner edit' }] });
  rebaseWorld.register(B0, []); rebaseWorld.register(B1, ['owner-edit']); rebaseWorld.register(CC, ['C']);
  let state2 = openQueue();
  state2 = enqueueOne(state2, TARGET, { candidateId: 'C', candidateSha: CC, baseSha: B0, resourceKeys: ['migration:0042'] }).state;
  state2 = observeTargetBase(state2, { ...TARGET, baseSha: B1, now: at(10), source: 'owner-commit' }).state;
  const lease2 = acquireLease(state2, { writerId: 'w2', now: at(20), leaseMs: 60_000 });
  state2 = lease2.state;

  const rebaseBlocked = integrateCandidate({
    state: state2, ...TARGET, writerId: 'w2', token: 1, candidateId: 'C', now: at(30),
    operations: rebaseWorld.operations, requiredChecks: ['unit'],
  });
  assert.equal(rebaseBlocked.outcome.status, 'blocked');
  assert.equal(rebaseBlocked.outcome.kind, 'rebase_conflict');
  state2 = rebaseBlocked.state;
  candidate = queueOf(state2).candidates.C;
  assert.equal(candidate.status, 'conflict');
  assert.equal(candidate.conflict.code, 'rebase_conflict');
  assert.equal(candidate.conflict.integrationStage, 'rebase');
  assert.equal(candidate.conflict.ontoBaseSha, B1);
  assert.deepEqual(candidate.conflict.conflicts, [
    { path: 'migrations/0042.sql', message: 'conflicts with owner edit', kind: null },
  ]);
  assert.equal(queueOf(state2).baseSha, B1, 'owner edit stays on the target');
  assert.deepEqual(queueOf(state2).resourceHolders, {});
  assert.equal(rebaseWorld.calls.some((call) => call.op === 'mergeCandidate'), false);
  assert.equal(rebaseWorld.calls.filter((call) => call.op === 'disposeWorkspace').length, 1);
  assert.equal(candidate.conflict.resolution.choices.length, 3);
});

// ---------------------------------------------------------------------------
// Owner decisions / no destructive rollback
// ---------------------------------------------------------------------------

test('requeue/repair and reject work, while integrated candidates and known base history cannot be rolled back', () => {
  const world = makeWorld();
  world.register(B0, []);
  world.register(CA, ['feature-a']);
  world.register(CB, ['feature-b']);
  let state = openQueue();
  state = enqueueOne(state, TARGET, { candidateId: 'A', candidateSha: CA, baseSha: B0 }).state;
  const lease = acquireLease(state, { writerId: 'w1', now: at(0), leaseMs: 60_000 });
  state = lease.state;
  const integratedA = integrateCandidate({
    state, ...TARGET, writerId: 'w1', token: 1, candidateId: 'A', now: at(100), operations: world.operations,
  });
  assert.equal(integratedA.outcome.status, 'integrated');
  state = integratedA.state;
  const baseAfterA = queueOf(state).baseSha;

  assertIqError(
    () => rejectCandidate(state, { ...TARGET, candidateId: 'A', now: at(200), reason: 'nope' }),
    'integration_queue/cannot_reject_integrated',
  );
  assertIqError(
    () => requeueCandidate(state, { ...TARGET, candidateId: 'A', now: at(200) }),
    'integration_queue/cannot_requeue_integrated',
  );
  assertIqError(
    () => observeTargetBase(state, { ...TARGET, baseSha: B0, now: at(200) }),
    'integration_queue/base_rollback_refused',
  );
  assert.equal(queueOf(state).candidates.A.status, 'integrated');

  const enqueuedB = enqueueOne(state, TARGET, { candidateId: 'B', candidateSha: CB, baseSha: baseAfterA });
  assert.equal(enqueuedB.enqueued, true);
  state = enqueuedB.state;
  // Requeuing an already queued candidate without updates is a real no-op.
  const noop = requeueCandidate(state, { ...TARGET, candidateId: 'B', now: at(210) });
  assert.equal(noop.requeued, false);
  assert.equal(noop.state, state);

  const rejected = rejectCandidate(state, { ...TARGET, candidateId: 'B', now: at(220), reason: 'owner said no' });
  assert.equal(rejected.rejected, true);
  state = rejected.state;
  assert.equal(queueOf(state).candidates.B.status, 'rejected');
  assertIqError(
    () => integrateCandidate({
      state, ...TARGET, writerId: 'w1', token: 1, candidateId: 'B', now: at(230), operations: world.operations,
    }),
    'integration_queue/candidate_blocked',
  );

  const requeued = requeueCandidate(state, { ...TARGET, candidateId: 'B', now: at(240), reason: 'owner reversed decision' });
  assert.equal(requeued.requeued, true);
  state = requeued.state;
  assert.equal(queueOf(state).candidates.B.status, 'queued');
  assert.equal(queueOf(state).candidates.B.rejected, null);
  assert.equal(queueOf(state).candidates.B.needsRebase, false);
  assert.equal(queueOf(state).candidates.B.requeueCount, 1);

  const integratedB = integrateCandidate({
    state, ...TARGET, writerId: 'w1', token: 1, candidateId: 'B', now: at(250), operations: world.operations,
  });
  assert.equal(integratedB.outcome.status, 'integrated');
  state = integratedB.state;
  const baseAfterB = queueOf(state).baseSha;
  assert.equal(baseAfterB, integratedB.outcome.integratedSha);
  assert.deepEqual(queueOf(state).baseHistory, [B0, baseAfterA, baseAfterB]);
  assert.equal(queueOf(state).candidates.A.status, 'integrated');
  assert.equal(queueOf(state).candidates.B.status, 'integrated');
  assert.equal(queueOf(state).candidates.A.candidateSha, CA);
});

// ---------------------------------------------------------------------------
// Required checks / determinism / purity
// ---------------------------------------------------------------------------

test('a passing result that omits a required combined check is blocked fail-closed', () => {
  const world = makeWorld({
    checkOutput: () => ({ passed: true, checks: [{ name: 'unit', passed: true }] }),
  });
  world.register(B0, []);
  world.register(CA, ['A']);
  let state = openQueue();
  state = enqueueOne(state, TARGET, { candidateId: 'A', candidateSha: CA, baseSha: B0 }).state;
  state = acquireLease(state, { writerId: 'w1', now: at(0), leaseMs: 60_000 }).state;

  const result = integrateCandidate({
    state, ...TARGET, writerId: 'w1', token: 1, candidateId: 'A', now: at(100),
    operations: world.operations, requiredChecks: ['unit', 'combined'],
  });
  assert.equal(result.outcome.status, 'blocked');
  assert.equal(result.outcome.kind, 'combined_check_failed');
  state = result.state;
  const candidate = queueOf(state).candidates.A;
  assert.equal(candidate.status, 'conflict');
  assert.equal(candidate.conflict.reportedPass, true, 'the injected passed:true cannot hide the missing required check');
  assert.deepEqual(candidate.conflict.failedChecks, []);
  assert.deepEqual(candidate.conflict.missingRequiredChecks, ['combined']);
  assert.equal(candidate.conflict.semantic, true);
  assert.equal(queueOf(state).baseSha, B0);
  assert.equal(queueOf(state).candidates.A.integrated, null);
  assert.equal(world.calls.filter((call) => call.op === 'disposeWorkspace').length, 1);
});

test('deterministic snapshots, event seq, immutability and purity hold', () => {
  const run = () => {
    let state = openQueue();
    state = enqueueOne(state, TARGET, { candidateId: 'A', candidateSha: CA, baseSha: B0, resourceKeys: ['port:8080'] }).state;
    state = enqueueOne(state, TARGET, { candidateId: 'B', candidateSha: CB, baseSha: B0, changedFiles: ['b.js'] }).state;
    state = acquireLease(state, { writerId: 'w1', now: at(0), leaseMs: 10_000 }).state;
    state = heartbeatWriterLease(state, { ...TARGET, writerId: 'w1', token: 1, now: at(100), leaseMs: 10_000 }).state;
    state = claimFor(state, { writerId: 'w1', token: 1, candidateId: 'A', now: at(200) }).state;
    state = observeTargetBase(state, { ...TARGET, baseSha: B1, now: at(300) }).state;
    state = releaseLease(state, { writerId: 'w1', token: 1, now: at(400) }).state;
    return state;
  };
  const a = run();
  const b = run();
  assert.equal(integrationQueueDigest(a), integrationQueueDigest(b));
  assert.deepEqual(snapshotIntegrationQueue(a), snapshotIntegrationQueue(b));
  assert.deepEqual(JSON.parse(JSON.stringify(snapshotIntegrationQueue(a))), JSON.parse(JSON.stringify(snapshotIntegrationQueue(b))));
  assert.equal(integrationQueueDigest(a).startsWith('sha256:'), true);

  const queue = queueOf(a);
  assert.equal(queue.events.every((event, index) => event.seq === index + 1), true);
  assert.equal(queue.seq, queue.events.length);
  assert.equal(JSON.parse(JSON.stringify(queue)).seq, queue.seq);

  const snapshot = snapshotIntegrationQueue(a);
  assert.equal(Object.isFrozen(snapshot), true);
  assert.throws(() => { snapshot.queues[queue.key].baseSha = B2; }, TypeError);
  assert.equal(integrationQueueDigest(snapshot), integrationQueueDigest(a));

  // Prior states are untouched by later transitions.
  let s = createIntegrationQueueState();
  const before = integrationQueueDigest(s);
  const first = enqueueOne(s, TARGET, { candidateId: 'A', candidateSha: CA, baseSha: B0 });
  assert.equal(integrationQueueDigest(s), before);
  assert.notEqual(integrationQueueDigest(first.state), before);
  assert.equal(s.queues[first.candidate.queueKey], undefined);

  // Snapshot selection is deterministic and scoped.
  assert.deepEqual(JSON.parse(JSON.stringify(snapshotIntegrationQueue(first.state, TARGET))),
    JSON.parse(JSON.stringify(first.state.queues[first.candidate.queueKey])));
  assert.equal(snapshotIntegrationQueue(first.state, { repository: REPO, targetBranch: 'missing' }), null);
  assert.equal(getIntegrationCandidate(first.state, { ...TARGET, candidateId: 'A' }).id, 'A');
  assert.equal(getIntegrationCandidate(first.state, { ...TARGET, candidateId: 'missing' }), null);

  // Schema/status/export surface.
  assert.equal(a.schema, INTEGRATION_QUEUE_SCHEMA);
  assert.equal(queue.schema, INTEGRATION_QUEUE_TARGET_SCHEMA);
  assert.equal(queue.candidates.A.schema, INTEGRATION_QUEUE_CANDIDATE_SCHEMA);
  assert.deepEqual(INTEGRATION_CANDIDATE_STATUSES, ['queued', 'integrating', 'integrated', 'conflict', 'rejected']);
  assert.deepEqual(RESOURCE_KINDS, ['migration_prefix', 'generated_file', 'binary', 'port', 'deployment_target']);
  assert.deepEqual(REQUIRED_INTEGRATION_OPERATIONS,
    ['createWorkspace', 'rebaseCandidate', 'mergeCandidate', 'runCombinedChecks', 'disposeWorkspace']);

  // Purity guard over the module source itself.
  const source = readFileSync(new URL('../src/integrationQueue.js', import.meta.url), 'utf8');
  for (const forbidden of [
    /\bDate\.now\b/, /new\s+Date\s*\(\s*\)/, /\bMath\.random\b/, /node:fs\b/, /node:child_process\b/,
    /node:http\b/, /node:https\b/, /node:net\b/, /node:dgram\b/, /node:worker_threads\b/, /\bfetch\s*\(/,
  ]) {
    assert.equal(forbidden.test(source), false, `integrationQueue.js must stay pure (${forbidden})`);
  }
  const imports = [...source.matchAll(/^import .* from '([^']+)';\s*$/gm)].map((match) => match[1]);
  assert.deepEqual(imports, ['node:crypto']);
});

// ---------------------------------------------------------------------------
// No-op / unrelated queue isolation
// ---------------------------------------------------------------------------

test('operations on one target queue never mutate or advance an unrelated queue; no-ops return the same state', () => {
  const other = { repository: REPO, targetBranch: 'release' };
  let state = openQueue();
  state = openQueue(state, other);
  state = enqueueOne(state, TARGET, { candidateId: 'A', candidateSha: CA, baseSha: B0, resourceKeys: ['port:8080'] }).state;
  state = enqueueOne(state, other, { candidateId: 'R', candidateSha: CB, baseSha: B0, resourceKeys: ['port:8080'] }).state;

  const otherKey = integrationTargetKey(other);
  const otherQueue = state.queues[otherKey];
  const otherQueueJson = JSON.stringify(snapshotIntegrationQueue(state, other));
  const otherQueueDigest = integrationQueueDigest({ ...state, queues: { [otherKey]: otherQueue } });
  const assertOtherUntouched = (candidateState) => {
    assert.equal(candidateState.queues[otherKey], otherQueue, 'unrelated queue object identity is preserved');
    assert.equal(JSON.stringify(snapshotIntegrationQueue(candidateState, other)), otherQueueJson);
    assert.equal(integrationQueueDigest({ ...candidateState, queues: { [otherKey]: otherQueue } }), otherQueueDigest);
  };

  // No-op transitions return the same state object and do not bump event seq.
  const openedAgain = openIntegrationQueue(state, { ...TARGET, now: at(1_000) });
  assert.equal(openedAgain.created, false);
  assert.equal(openedAgain.state, state);
  const duplicate = enqueueOne(state, TARGET, { candidateId: 'A', candidateSha: CA, baseSha: B0, resourceKeys: ['port:8080'] });
  assert.equal(duplicate.duplicate, true);
  assert.equal(duplicate.state, state);
  const sameBase = observeTargetBase(state, { ...TARGET, baseSha: B0, now: at(1_000) });
  assert.equal(sameBase.changed, false);
  assert.equal(sameBase.state, state);
  const noExpiry = expireWriterLease(state, { ...TARGET, now: at(1_000) });
  assert.equal(noExpiry.expired, false);
  assert.equal(noExpiry.state, state);
  const seqBefore = queueOf(state).seq;
  assertOtherUntouched(state);

  // Mutating transitions on main leave the release queue byte-identical.
  const lease = acquireLease(state, { writerId: 'w-main', now: at(1_100), leaseMs: 5_000 });
  state = lease.state;
  assertOtherUntouched(state);
  const claimed = claimFor(state, { writerId: 'w-main', token: 1, candidateId: 'A', now: at(1_200) });
  state = claimed.state;
  assertOtherUntouched(state);
  const released = releaseLease(state, { writerId: 'w-main', token: 1, now: at(1_300) });
  state = released.state;
  assertOtherUntouched(state);
  const drift = observeTargetBase(state, { ...TARGET, baseSha: B1, now: at(1_400) });
  state = drift.state;
  assertOtherUntouched(state);
  assert.equal(queueOf(state).seq > seqBefore, true);
  assert.equal(queueOf(state, other).seq, otherQueue.seq);

  // Same canonical resource key on a different target queue is independent.
  const otherLease = acquireLease(state, { writerId: 'w-release', now: at(1_500), leaseMs: 5_000, target: other });
  state = otherLease.state;
  const otherClaim = claimFor(state, {
    writerId: 'w-release', token: otherLease.ownershipToken, candidateId: 'R', now: at(1_600), target: other,
  });
  state = otherClaim.state;
  assert.equal(queueOf(state, other).resourceHolders['port:8080'].candidateId, 'R');
  assert.deepEqual(queueOf(state, other).candidates.R.status, 'integrating');
  // main's lease/candidate state is unaffected by work on the release queue.
  assert.equal(queueOf(state).writerLease, null);
  assert.equal(queueOf(state).candidates.A.status, 'queued');
});
