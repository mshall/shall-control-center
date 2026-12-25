// STORAGE-PRESSURE-MANAGEMENT P0 — synthetic tests for the storage budget core.
// All filesystem mutations happen in per-test mkdtemp directories under the OS
// temp dir. No network, no credentials, no host repo data is touched.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  STORAGE_PLAN_SCHEMA,
  StoragePolicyError,
  StorageGuardError,
  normalizePolicy,
  snapshotFromStatfs,
  classifyPressure,
  computeQuotas,
  evaluateAdmission,
  buildPlan,
  planApprovalToken,
  worktreeRecordEligible,
  applyPlan,
  revalidateWorktreeCandidate,
  recoverWorktreeRecord,
  expandPolicyPaths,
} from '../src/storageBudget.js';

const GIB = 1024 ** 3;
const NOW = Date.parse('2026-12-25T20:00:00.000Z');

function categories(overrides = {}) {
  return {
    worktrees: { capBytes: 50 * GIB, reservedBytes: 0, evictable: true },
    caches: { capBytes: 20 * GIB, reservedBytes: 5 * GIB, evictable: true, roots: ['/managed/caches'] },
    'local-ai-models': { capBytes: 20 * GIB, reservedBytes: 5 * GIB, evictable: true, roots: ['/managed/models'] },
    downloads: { capBytes: 5 * GIB, reservedBytes: 0, evictable: true, roots: ['/managed/downloads'] },
    logs: { capBytes: 2 * GIB, reservedBytes: 0, evictable: true, roots: ['/managed/logs'] },
    'app-backups': { capBytes: 8 * GIB, reservedBytes: 0, evictable: true, roots: ['/managed/backups'] },
    kiorly: { capBytes: 30 * GIB, reservedBytes: 15 * GIB, protected: true, roots: ['/managed/kiorly'] },
    ci: { capBytes: 20 * GIB, reservedBytes: 5 * GIB, evictable: true, roots: ['/managed/ci'] },
    ...overrides,
  };
}

function makePolicy(deviceOverrides = {}) {
  return normalizePolicy({
    defaultDevice: 'device-a',
    devices: {
      'device-a': {
        label: 'Synthetic device A',
        budgetBytes: 100 * GIB,
        minFreeBytes: 20 * GIB,
        pressure: { warnFreeBytes: 45 * GIB, criticalFreeBytes: 30 * GIB, emergencyFreeBytes: 15 * GIB },
        categories: categories(),
        ...deviceOverrides,
      },
    },
  });
}

function snapshot(freeGiB, totalGiB = 100) {
  return { totalBytes: totalGiB * GIB, freeBytes: freeGiB * GIB };
}

function goodRecord(name = 'worker-901-storage-test', extra = {}) {
  return {
    name,
    relPath: `.worktrees/${name}`,
    branch: `swarm/${name}`,
    head: 'a'.repeat(40),
    state: 'cleanup-eligible',
    eligible: true,
    mergedIntoMain: true,
    uniqueCommits: 0,
    dirty: false,
    statusCounts: { trackedChanges: 0, stagedChanges: 0, unmergedEntries: 0, untrackedEntries: 0, ignoredEntries: 0 },
    recent: false,
    processRef: false,
    locked: false,
    currentWorker: false,
    leadLike: false,
    underWorktreeDir: true,
    workerName: true,
    canonical: true,
    branchRefExists: true,
    branchHeadMatch: true,
    opMarkers: [],
    lastActivityAt: '2026-12-24T10:00:00.000Z',
    diskKiB: 200000,
    ...extra,
  };
}

function planInventory(extra = {}) {
  return {
    schema: 'shall.storage-inventory.v1',
    generatedAt: '2026-12-25T19:00:00.000Z',
    snapshot: snapshot(40),
    categories: {
      worktrees: 42 * GIB,
      caches: 12 * GIB,
      downloads: 2 * GIB,
      logs: 1 * GIB,
      'app-backups': 3 * GIB,
      kiorly: 16 * GIB,
    },
    worktrees: { records: [goodRecord()] },
    ...extra,
  };
}

function runGit(repo, args, { env = {} } = {}) {
  const r = spawnSync('/usr/bin/git', ['-C', repo, ...args], {
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', ...env },
  });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr || r.stdout}`);
  return r.stdout.trim();
}

function makeTempRepo(t) {
  // macOS /var is a symlink to /private/var: canonicalize the synthetic repo
  // so the module's path-canonical check works like it does for the real repo.
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'shall-storage-budget-')));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const repo = path.join(tmp, 'repo');
  fs.mkdirSync(repo);
  runGit(repo, ['init', '-b', 'main']);
  runGit(repo, ['config', 'user.email', 'storage-test@example.invalid']);
  runGit(repo, ['config', 'user.name', 'Storage Test']);
  runGit(repo, ['config', 'commit.gpgsign', 'false']);
  fs.writeFileSync(path.join(repo, 'README.md'), 'base\n');
  runGit(repo, ['add', 'README.md']);
  runGit(repo, ['commit', '-m', 'base']);
  return { tmp, repo };
}

function addMergedWorktree(repo, name) {
  const wt = path.join(repo, '.worktrees', name);
  const branch = `swarm/${name}`;
  const baseHead = runGit(repo, ['rev-parse', 'HEAD']);
  runGit(repo, ['worktree', 'add', wt, '-b', branch]);
  fs.writeFileSync(path.join(wt, `${name}.txt`), 'work\n');
  runGit(wt, ['add', `${name}.txt`]);
  runGit(wt, ['commit', '-m', `work for ${name}`]);
  runGit(repo, ['merge', '--ff-only', branch]);
  const head = runGit(wt, ['rev-parse', 'HEAD']);
  assert.notEqual(head, baseHead);
  return { wt, branch, head };
}

function realRecord(name, branch, head) {
  return goodRecord(name, { branch, head, relPath: `.worktrees/${name}`, diskKiB: 4 });
}

function futureNow() {
  return Date.now() + 72 * 3600 * 1000;
}

// ---------------------------------------------------------------------------
// Pressure / snapshot
// ---------------------------------------------------------------------------

test('snapshotFromStatfs normalizes block counts into bytes and ratio inputs', () => {
  const snap = snapshotFromStatfs({ bsize: 4096, blocks: 1000, bfree: 250, bavail: 200, files: 100, ffree: 90 });
  assert.equal(snap.totalBytes, 4096000);
  assert.equal(snap.freeBytes, 819200);
  assert.equal(snap.usedBytes, 4096000 - 1024000);
  assert.deepEqual(snap.inodes, { total: 100, free: 90, available: 90 });
  assert.throws(() => snapshotFromStatfs({ bsize: 4096, blocks: 10, bfree: 1, bavail: 20 }), StoragePolicyError);
});

test('pressure thresholds classify ok / warn / critical / emergency at exact boundaries', () => {
  const device = makePolicy().devices['device-a'];
  const level = (free) => classifyPressure(snapshot(free), device).level;
  assert.equal(level(50), 'ok');
  assert.equal(level(45), 'warn'); // warnFreeBytes inclusive
  assert.equal(level(30), 'critical');
  assert.equal(level(15), 'emergency');
  assert.equal(level(5), 'emergency');
  assert.deepEqual(classifyPressure(snapshot(15), device).reasons, ['emergency-free-bytes', 'critical-free-bytes', 'warn-free-bytes', 'below-min-free-bytes']);
  const c = classifyPressure(snapshot(30), device);
  assert.equal(c.minFreeBytes, 20 * GIB);
  assert.equal(c.budgetBytes, 100 * GIB);
  assert.equal(c.usedRatio, 0.7);
});

test('minFreeBytes is an absolute floor (at least warn) and used-ratio thresholds are supported', () => {
  const floorDevice = makePolicy({ pressure: { warnFreeBytes: 1 * GIB, criticalFreeBytes: null, emergencyFreeBytes: null } }).devices['device-a'];
  const r = classifyPressure(snapshot(19), floorDevice);
  assert.equal(r.level, 'warn');
  assert.ok(r.reasons.includes('below-min-free-bytes'));
  assert.equal(classifyPressure(snapshot(2), floorDevice).level, 'warn');

  const ratioDevice = normalizePolicy({
    devices: {
      d: {
        budgetBytes: 100 * GIB,
        minFreeBytes: 0,
        pressure: { warnUsedRatio: 0.8, criticalUsedRatio: 0.9, emergencyUsedRatio: 0.95 },
        categories: categories(),
      },
    },
  }).devices.d;
  assert.equal(classifyPressure(snapshot(30), ratioDevice).level, 'ok'); // 70% used
  assert.equal(classifyPressure(snapshot(20), ratioDevice).level, 'warn'); // 80%
  assert.equal(classifyPressure(snapshot(10), ratioDevice).level, 'critical'); // 90%
  assert.equal(classifyPressure(snapshot(5), ratioDevice).level, 'emergency'); // 95%
});

test('device budget overrun escalates to critical; devices do not borrow from each other', () => {
  const policy = normalizePolicy({
    defaultDevice: 'a',
    devices: {
      a: {
        budgetBytes: 50 * GIB,
        minFreeBytes: 5 * GIB,
        pressure: { warnFreeBytes: 5 * GIB },
        categories: categories(),
      },
      b: {
        budgetBytes: 500 * GIB,
        minFreeBytes: 5 * GIB,
        pressure: { warnFreeBytes: 55 * GIB },
        categories: categories(),
      },
    },
  });
  const a = classifyPressure(snapshot(40), policy.devices.a);
  assert.equal(a.level, 'critical');
  assert.ok(a.reasons.includes('device-budget-exceeded'));
  // Same snapshot, separate device policy: B is merely warned by its own threshold.
  const b = classifyPressure(snapshot(40), policy.devices.b);
  assert.equal(b.level, 'warn');
  assert.ok(!b.reasons.includes('device-budget-exceeded'));
  assert.equal(policy.devices.a.minFreeBytes, 5 * GIB);
  assert.equal(policy.devices.b.minFreeBytes, 5 * GIB);
});

test('policy validation rejects bad thresholds, reservations and unknown devices', () => {
  assert.throws(
    () => makePolicy({ pressure: { warnFreeBytes: 10 * GIB, criticalFreeBytes: 20 * GIB, emergencyFreeBytes: 5 * GIB } }),
    /criticalFreeBytes must be <= warnFreeBytes/,
  );
  assert.throws(
    () => makePolicy({ categories: categories({ caches: { capBytes: 1 * GIB, reservedBytes: 2 * GIB } }) }),
    /reservedBytes exceeds capBytes/,
  );
  assert.throws(
    () => makePolicy({ pressure: {} }),
    /at least one pressure threshold/,
  );
  assert.throws(() => classifyPressure(snapshot(40), makePolicy({ pressure: {} }).devices['device-a']), StoragePolicyError);
  assert.equal(expandPolicyPaths({ devices: { d: { categories: { c: { roots: ['~/Caches', '$TMPDIR/x'] } } } } }, { home: '/h', tmpdir: '/t' }).devices.d.categories.c.roots[0], '/h/Caches');
});

// ---------------------------------------------------------------------------
// Quotas / reservations / admission
// ---------------------------------------------------------------------------

test('quota and reservation accounting: over-cap, reclaimable only above reserve and never protected', () => {
  const device = makePolicy({
    categories: categories({ caches: { capBytes: 10 * GIB, reservedBytes: 2 * GIB, evictable: true, roots: ['/managed/caches'] } }),
  }).devices['device-a'];
  const q = computeQuotas(device, {
    categories: {
      worktrees: 42 * GIB,
      caches: 12 * GIB,
      kiorly: 20 * GIB,
      logs: 1 * GIB,
    },
  });
  const by = Object.fromEntries(q.categories.map((c) => [c.id, c]));
  assert.equal(by.caches.overCapBytes, 2 * GIB);
  assert.equal(by.caches.reclaimableBytes, 10 * GIB); // 12 - reserve 2
  assert.equal(by.caches.status, 'over-cap');
  assert.equal(by.kiorly.reclaimableBytes, 0);
  assert.equal(by.kiorly.protected, true);
  assert.equal(by.kiorly.overCapBytes, 0);
  assert.equal(by.downloads.measured, false);
  assert.equal(by.downloads.usedBytes, null);
  assert.equal(by.downloads.reclaimableBytes, 0);
  assert.equal(by.worktrees.overCapBytes, 0);
  assert.equal(q.totals.reclaimableBytes, 10 * GIB + 42 * GIB + 1 * GIB);
  assert.deepEqual(q.totals.overCapCategories, ['caches']);
});

test('cache and model downloads block on low headroom; ok when healthy', () => {
  const device = makePolicy().devices['device-a'];
  const ok = evaluateAdmission({ device, snapshot: snapshot(60), category: 'caches', bytes: 1 * GIB, categoryUsedBytes: 3 * GIB });
  assert.equal(ok.allowed, true);
  assert.deepEqual(ok.reasons, []);
  assert.equal(ok.projectedFreeBytes, 59 * GIB);
  assert.equal(ok.projectedCategoryBytes, 4 * GIB);

  const warn = evaluateAdmission({ device, snapshot: snapshot(40), category: 'caches', bytes: 1 * GIB, categoryUsedBytes: 3 * GIB });
  assert.equal(warn.allowed, false);
  assert.ok(warn.reasons.includes('pressure-warn'));

  const model = evaluateAdmission({ device, snapshot: snapshot(29), category: 'local-ai-models', bytes: 1 * GIB, categoryUsedBytes: 4 * GIB });
  assert.equal(model.allowed, false);
  assert.ok(model.reasons.includes('pressure-critical'));

  const floor = evaluateAdmission({ device, snapshot: snapshot(21), category: 'ci', bytes: 2 * GIB, categoryUsedBytes: 1 * GIB });
  assert.equal(floor.allowed, false);
  assert.ok(floor.reasons.includes('min-free-floor'));

  const overCap = evaluateAdmission({ device, snapshot: snapshot(60), category: 'caches', bytes: 2 * GIB, categoryUsedBytes: 19 * GIB });
  assert.equal(overCap.allowed, false);
  assert.ok(overCap.reasons.includes('category-cap'));

  const unknown = evaluateAdmission({ device, snapshot: snapshot(60), category: 'not-in-policy', bytes: 1, categoryUsedBytes: 0 });
  assert.equal(unknown.allowed, false);
  assert.deepEqual(unknown.reasons, ['unknown-category']);
  assert.equal(evaluateAdmission({ device, snapshot: snapshot(60), category: 'caches', bytes: -1, categoryUsedBytes: 0 }).allowed, false);
});

test('Kiorly reservation is exempt from the pressure gate but never from the absolute min-free floor or its cap', () => {
  const device = makePolicy().devices['device-a'];
  // At warn (free 40) protected growth is still admitted.
  const admitted = evaluateAdmission({ device, snapshot: snapshot(40), category: 'kiorly', bytes: 1 * GIB, categoryUsedBytes: 16 * GIB });
  assert.equal(admitted.allowed, true);
  assert.deepEqual(admitted.reasons, []);
  // At free 21, a 2 GiB write would cross the 20 GiB floor.
  const floored = evaluateAdmission({ device, snapshot: snapshot(21), category: 'kiorly', bytes: 2 * GIB, categoryUsedBytes: 16 * GIB });
  assert.equal(floored.allowed, false);
  assert.ok(floored.reasons.includes('min-free-floor'));
  // Kiorly's quota cap still applies.
  const capped = evaluateAdmission({ device, snapshot: snapshot(60), category: 'kiorly', bytes: 15 * GIB, categoryUsedBytes: 16 * GIB });
  assert.equal(capped.allowed, false);
  assert.ok(capped.reasons.includes('category-cap'));
});

// ---------------------------------------------------------------------------
// Plan construction / exclusion / unknown safety
// ---------------------------------------------------------------------------

test('plan marks exactly the fully verified worktree records as auto-eligible and emits all advisory action kinds', () => {
  const policy = makePolicy();
  const inv = planInventory();
  const plan = buildPlan({ inventory: inv, policy, deviceId: 'device-a', now: NOW });
  assert.equal(plan.schema, STORAGE_PLAN_SCHEMA);
  assert.equal(plan.dryRun, true);
  assert.equal(plan.pressure.level, 'warn');
  const auto = plan.actions.filter((a) => a.execution === 'auto-eligible');
  assert.equal(auto.length, 1);
  assert.equal(auto[0].kind, 'worktree-cleanup');
  assert.equal(auto[0].target, '.worktrees/worker-901-storage-test');
  assert.equal(auto[0].branch, 'swarm/worker-901-storage-test');
  assert.equal(auto[0].estimatedBytes, 200000 * 1024);
  const review = plan.actions.filter((a) => a.execution === 'owner-review-only');
  for (const kind of ['cache-eviction', 'download-staging', 'log-rotation', 'retention']) {
    assert.ok(review.some((a) => a.kind === kind), `expected advisory kind ${kind}`);
  }
  assert.equal(review.every((a) => a.requiresOwnerApproval === true), true);
  assert.match(plan.approval.token, /^[0-9a-f]{64}$/);
  assert.equal(plan.approval.token, planApprovalToken(plan));
  assert.equal(planApprovalToken(plan), planApprovalToken({ ...plan }));
  assert.equal(plan.noDeletionPerformed, true);
});

test('worktree protection flags all block eligibility (dirty, untracked, unpushed, unmerged, active, locked, current worker, lead)', () => {
  const base = goodRecord();
  assert.equal(worktreeRecordEligible(base).eligible, true);
  const blockers = {
    dirty: { dirty: true },
    untracked: { statusCounts: { ...base.statusCounts, untrackedEntries: 1 } },
    ignored: { statusCounts: { ...base.statusCounts, ignoredEntries: 1 } },
    tracked: { statusCounts: { ...base.statusCounts, trackedChanges: 1 } },
    unpushed: { uniqueCommits: 1, mergedIntoMain: false, branchHeadMatch: true },
    unmerged: { mergedIntoMain: false, uniqueCommits: 2 },
    zeroUniqueUnknown: { uniqueCommits: 1 },
    recent: { recent: true },
    process: { processRef: true },
    locked: { locked: true },
    currentWorker: { currentWorker: true },
    leadLike: { leadLike: true },
    outside: { underWorktreeDir: false },
    nonWorkerName: { workerName: false },
    nonCanonical: { canonical: false },
    branchMissing: { branchRefExists: false },
    branchMismatch: { branchHeadMatch: false },
    opInProgress: { opMarkers: ['MERGE_HEAD'] },
    state: { state: 'dirty' },
    declared: { eligible: false },
  };
  for (const [label, over] of Object.entries(blockers)) {
    const r = worktreeRecordEligible(goodRecord('worker-905-x', over));
    assert.equal(r.eligible, false, `${label} must block eligibility`);
  }
  assert.equal(worktreeRecordEligible(goodRecord('worker-905-x'), { protectedPaths: ['/r/.worktrees/worker-905-x'] }).eligible, false);
  // A malformed record that claims eligible:true but is dirty is excluded by buildPlan.
  const plan = buildPlan({
    inventory: planInventory({ worktrees: { records: [goodRecord(), goodRecord('worker-906-x', { dirty: true }), goodRecord('worker-907-x', { currentWorker: true })] } }),
    policy: makePolicy(),
    now: NOW,
  });
  assert.equal(plan.summary.autoEligibleCount, 1);
  assert.equal(plan.excluded.length, 2);
  assert.ok(plan.actions.some((a) => a.target === '.worktrees/worker-901-storage-test'));
  assert.ok(!plan.actions.some((a) => a.target.includes('worker-906-x')));
  assert.ok(!plan.actions.some((a) => a.target.includes('worker-907-x')));
});

test('unverified, unknown-kind, unknown-category and out-of-root candidates are never planned or auto-applied', () => {
  const policy = normalizePolicy({
    defaultDevice: 'device-a',
    devices: {
      'device-a': {
        budgetBytes: 100 * GIB,
        minFreeBytes: 20 * GIB,
        pressure: { warnFreeBytes: 45 * GIB },
        categories: { caches: { capBytes: 20 * GIB, reservedBytes: 2 * GIB, evictable: true, roots: ['/managed/caches'] }, kiorly: { capBytes: 30 * GIB, reservedBytes: 10 * GIB, protected: true, roots: ['/managed/kiorly'] } },
      },
    },
  });
  const inv = {
    snapshot: snapshot(70),
    categories: { caches: 3 * GIB },
    candidates: [
      { id: 'ok', kind: 'cache-eviction', category: 'caches', target: '/managed/caches/npm/_cacache', estimatedBytes: 1024, verified: true },
      { id: 'unverified', kind: 'cache-eviction', category: 'caches', target: '/managed/caches/x', estimatedBytes: 1024, verified: false },
      { id: 'unknowncat', kind: 'cache-eviction', category: 'nope', target: '/managed/caches/y', estimatedBytes: 1024, verified: true },
      { id: 'outside', kind: 'cache-eviction', category: 'caches', target: '/home/user/important', estimatedBytes: 1024, verified: true },
      { id: 'prefix', kind: 'cache-eviction', category: 'caches', target: '/managed/caches-other/z', estimatedBytes: 1024, verified: true },
      { id: 'protected', kind: 'cache-eviction', category: 'kiorly', target: '/managed/kiorly/data', estimatedBytes: 1024, verified: true },
      { id: 'unknownkind', kind: 'rm-rf', category: 'caches', target: '/managed/caches/x', estimatedBytes: 1024, verified: true },
      { id: 'wt-here', kind: 'worktree-cleanup', category: 'caches', target: '/managed/caches/x', estimatedBytes: 1024, verified: true },
      { id: 'nosize', kind: 'cache-eviction', category: 'caches', target: '/managed/caches/x', verified: true },
    ],
  };
  const plan = buildPlan({ inventory: inv, policy, now: NOW });
  assert.equal(plan.summary.autoEligibleCount, 0);
  const review = plan.actions.filter((a) => a.kind === 'cache-eviction');
  assert.equal(review.length, 1);
  assert.equal(review[0].target, '/managed/caches/npm/_cacache');
  assert.equal(review[0].execution, 'owner-review-only');
  assert.equal(plan.excluded.length, 8);
  const reasons = plan.excluded.map((e) => e.reason);
  for (const r of ['not-verified', 'unknown-category', 'outside-managed-roots', 'protected-category', 'unsupported-kind', 'missing-size']) {
    assert.ok(reasons.includes(r), `expected exclusion reason ${r}`);
  }
  assert.ok(reasons.includes('outside-managed-roots'));
});

// ---------------------------------------------------------------------------
// Apply guards
// ---------------------------------------------------------------------------

test('apply is dry-run by default, needs --yes and a matching owner approval token', () => {
  const policy = makePolicy();
  const plan = buildPlan({ inventory: planInventory(), policy, deviceId: 'device-a', now: NOW });
  const token = plan.approval.token;
  let gitCalls = 0;
  const deps = { runGit: () => { gitCalls += 1; return { status: 1, stderr: 'must-not-run' }; } };

  const dry = applyPlan({ plan, repo: '/tmp/nonexistent-repo', deps });
  assert.equal(dry.dryRun, true);
  assert.equal(dry.applied, 0);
  assert.equal(dry.removed.length, 0);
  assert.equal(dry.wouldApply.length, 1);

  assert.throws(() => applyPlan({ plan, apply: true, repo: '/tmp/x', approvalToken: token, deps }), /requires --yes/);
  assert.throws(() => applyPlan({ plan, apply: true, yes: true, repo: '/tmp/x', approvalToken: 'f'.repeat(64), deps }), /approval token/);
  assert.throws(() => applyPlan({ plan, apply: true, yes: true, repo: '/tmp/x', deps }), /approval token/);

  const tampered = JSON.parse(JSON.stringify(plan));
  tampered.actions.find((a) => a.kind === 'worktree-cleanup').head = 'b'.repeat(40);
  assert.throws(() => applyPlan({ plan: tampered, apply: true, yes: true, repo: '/tmp/x', approvalToken: token, deps }), /approval token/);
  assert.equal(gitCalls, 0);
});

test('unknown auto-eligible action kinds and out-of-tree targets are refused after token recomputation', () => {
  const policy = makePolicy();
  const plan = buildPlan({ inventory: planInventory(), policy, deviceId: 'device-a', now: NOW });
  const evil = {
    id: 'evil',
    kind: 'rm-rf',
    target: '/tmp/should-not-exist',
    category: 'caches',
    execution: 'auto-eligible',
    estimatedBytes: 1,
  };
  const tampered = { ...plan, actions: [...plan.actions, evil] };
  tampered.approval = { ...plan.approval, token: planApprovalToken(tampered) };
  let gitCalls = 0;
  const res = applyPlan({
    plan: tampered,
    apply: true,
    yes: true,
    repo: '/tmp/nonexistent-repo',
    approvalToken: tampered.approval.token,
    processScan: { available: true, references: [] },
    deps: { runGit: () => { gitCalls += 1; return { status: 0 }; } },
  });
  assert.equal(res.applied, 0);
  assert.equal(gitCalls, 0);
  assert.ok(res.notExecuted.some((x) => x.id === 'evil' && x.reason === 'unsupported-auto-kind'));

  const escaped = {
    ...plan,
    actions: [{ ...plan.actions.find((a) => a.kind === 'worktree-cleanup'), target: '../../outside' }],
  };
  escaped.approval = { ...plan.approval, token: planApprovalToken(escaped) };
  const res2 = applyPlan({
    plan: escaped,
    apply: true,
    yes: true,
    repo: '/tmp/nonexistent-repo',
    approvalToken: escaped.approval.token,
    processScan: { available: true, references: [] },
    deps: { runGit: () => { gitCalls += 1; return { status: 0 }; } },
  });
  assert.equal(res2.applied, 0);
  assert.equal(gitCalls, 0);
  assert.ok(res2.skipped[0].failures.includes('inside-worktrees-dir'));
});

// ---------------------------------------------------------------------------
// Live re-validation + real git worktree removal in synthetic temp repos
// ---------------------------------------------------------------------------

test('apply re-validates a clean merged inactive worktree, removes it without force, keeps the branch, and archives a recovery record', (t) => {
  const { tmp, repo } = makeTempRepo(t);
  const name = 'worker-901-storage-test';
  const { wt, branch, head } = addMergedWorktree(repo, name);
  const archiveDir = path.join(tmp, 'archive');

  const inventory = {
    snapshot: snapshot(40),
    categories: { worktrees: 1 * GIB },
    worktrees: { records: [realRecord(name, branch, head)] },
  };
  const policy = makePolicy();
  const now = futureNow();
  const plan = buildPlan({ inventory, policy, deviceId: 'device-a', now });
  assert.equal(plan.summary.autoEligibleCount, 1);

  const res = applyPlan({
    plan,
    apply: true,
    yes: true,
    repo,
    approvalToken: plan.approval.token,
    now,
    activeHours: 24,
    mainRef: 'main',
    processScan: { available: true, references: [] },
    archiveDir,
  });
  assert.equal(res.applied, 1);
  assert.equal(res.removed.length, 1);
  assert.equal(res.removed[0].branchDeleted, false);
  assert.equal(res.forceUsed, false);
  assert.equal(res.branchesDeleted, 0);
  assert.equal(fs.existsSync(wt), false);
  assert.equal(runGit(repo, ['rev-parse', '--verify', `refs/heads/${branch}`]), head);
  assert.ok(!runGit(repo, ['worktree', 'list', '--porcelain']).includes(wt));

  const archiveFile = fs.readdirSync(archiveDir).find((f) => f.endsWith('.json'));
  assert.ok(archiveFile);
  const rec = JSON.parse(fs.readFileSync(path.join(archiveDir, archiveFile), 'utf8'));
  assert.equal(rec.branch, branch);
  assert.equal(rec.head, head);
  assert.equal(rec.path, wt);
  // Non-destructive recovery: re-add from the preserved branch.
  const recovered = recoverWorktreeRecord({ repo, record: rec });
  assert.equal(recovered.recovered, true);
  assert.equal(runGit(wt, ['rev-parse', 'HEAD']), head);
  assert.equal(fs.readFileSync(path.join(wt, `${name}.txt`), 'utf8'), 'work\n');
  // Recover refuses an occupied path: no force, no overwrite.
  assert.throws(() => recoverWorktreeRecord({ repo, record: rec }), /already exists/);
});

test('re-validation blocks dirty, untracked, recent, process-referenced, locked, unavailable-scan and moved-head worktrees', (t) => {
  const { repo } = makeTempRepo(t);
  const name = 'worker-902-protected-test';
  const { wt, branch, head } = addMergedWorktree(repo, name);
  const policy = makePolicy();
  const planFor = () =>
    buildPlan({
      inventory: { snapshot: snapshot(40), categories: { worktrees: 1 * GIB }, worktrees: { records: [realRecord(name, branch, head)] } },
      policy,
      deviceId: 'device-a',
      now: futureNow(),
    });
  const plan = planFor();
  const base = {
    plan,
    apply: true,
    yes: true,
    repo,
    approvalToken: plan.approval.token,
    activeHours: 24,
    mainRef: 'main',
  };
  const attempt = (over = {}) =>
    applyPlan({ ...base, now: futureNow(), processScan: { available: true, references: [] }, ...over });

  // Recent activity (now is the real clock; branch tip + mtime are just now).
  let r = attempt({ now: Date.now() });
  assert.equal(r.applied, 0);
  assert.ok(r.skipped[0].failures.includes('older-than-active-hours'));
  assert.equal(fs.existsSync(wt), true);

  // A process reference (open file / cwd / argv) blocks.
  r = attempt({ processScan: { available: true, references: [name] } });
  assert.equal(r.applied, 0);
  assert.ok(r.skipped[0].failures.includes('no-process-reference'));

  // Unavailable process scan fails closed.
  r = attempt({ processScan: null });
  assert.equal(r.applied, 0);
  assert.ok(r.skipped[0].failures.includes('process-scan-available'));

  // Locked worktree blocks.
  runGit(repo, ['worktree', 'lock', wt]);
  r = attempt();
  assert.equal(r.applied, 0);
  assert.ok(r.skipped[0].failures.includes('not-locked'));
  runGit(repo, ['worktree', 'unlock', wt]);

  // Untracked file after the plan was approved blocks.
  const untracked = path.join(wt, 'late-untracked.txt');
  fs.writeFileSync(untracked, 'do not lose me\n');
  r = attempt();
  assert.equal(r.applied, 0);
  assert.ok(r.skipped[0].failures.includes('worktree-clean'));
  assert.equal(fs.existsSync(untracked), true);
  fs.rmSync(untracked);

  // Modified tracked file blocks.
  fs.appendFileSync(path.join(wt, `${name}.txt`), 'dirty\n');
  r = attempt();
  assert.equal(r.applied, 0);
  assert.ok(r.skipped[0].failures.includes('worktree-clean'));
  assert.equal(fs.readFileSync(path.join(wt, `${name}.txt`), 'utf8'), 'work\ndirty\n');
  runGit(wt, ['checkout', '--', `${name}.txt`]);

  // A new commit after approval (moved head / no longer ancestor of main) blocks.
  fs.writeFileSync(path.join(wt, 'new.txt'), 'new commit\n');
  runGit(wt, ['add', 'new.txt']);
  runGit(wt, ['commit', '-m', 'post-approval commit']);
  const newHead = runGit(wt, ['rev-parse', 'HEAD']);
  assert.notEqual(newHead, head);
  r = attempt();
  assert.equal(r.applied, 0);
  assert.ok(r.skipped[0].failures.includes('head-matches'));
  assert.ok(r.skipped[0].failures.includes('branch-ref-head'));
  assert.equal(fs.existsSync(wt), true);
  assert.equal(runGit(repo, ['rev-parse', '--verify', `refs/heads/${branch}`]), newHead);

  // Branch still preserved, nothing force-removed.
  assert.ok(fs.existsSync(wt));
});

test('apply invokes only non-forced git worktree remove with an exact argv', (t) => {
  const { repo } = makeTempRepo(t);
  const name = 'worker-903-argv-test';
  const { wt, branch, head } = addMergedWorktree(repo, name);
  const plan = buildPlan({
    inventory: { snapshot: snapshot(40), categories: { worktrees: 1 * GIB }, worktrees: { records: [realRecord(name, branch, head)] } },
    policy: makePolicy(),
    deviceId: 'device-a',
    now: futureNow(),
  });
  const calls = [];
  const res = applyPlan({
    plan,
    apply: true,
    yes: true,
    repo,
    approvalToken: plan.approval.token,
    now: futureNow(),
    activeHours: 24,
    mainRef: 'main',
    processScan: { available: true, references: [] },
    deps: { runGit: (args) => { calls.push(args); return { status: 0, stdout: '', stderr: '' }; } },
  });
  assert.equal(res.applied, 1);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], ['worktree', 'remove', wt]);
  assert.ok(!calls[0].some((a) => a === '-f' || a === '--force'));
  assert.equal(fs.existsSync(wt), true); // fake runner did not remove anything
  assert.equal(revalidateWorktreeCandidate({ repo, candidate: plan.actions.find((a) => a.kind === 'worktree-cleanup'), mainRef: 'main', now: futureNow(), processScan: { available: true, references: [] } }).ok, true);
});

test('recoverWorktreeRecord refuses paths outside .worktrees and wrong preserved heads', (t) => {
  const { repo } = makeTempRepo(t);
  assert.throws(
    () => recoverWorktreeRecord({ repo, record: { path: '/tmp/not-in-repo', branch: 'main', head: 'a'.repeat(40) } }),
    /outside .worktrees/,
  );
  assert.throws(
    () => recoverWorktreeRecord({ repo, record: { path: path.join(repo, '.worktrees', 'worker-999-x'), branch: 'main', head: 'a'.repeat(40) } }),
    /does not match/,
  );
});

test('CLI help/bypass guards are present (no destructive run)', () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const cli = path.resolve(here, '../../../scripts/local/vanthor-storage-manager.mjs');
  const help = spawnSync(process.execPath, [cli, '--help'], { encoding: 'utf8' });
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /dry-run/i);
  assert.match(help.stdout, /--approval-token/);
  const applyNoYes = spawnSync(process.execPath, [cli, '--apply', '--inventory', '/tmp/does-not-exist.json'], { encoding: 'utf8' });
  assert.notEqual(applyNoYes.status, 0);
  assert.match(applyNoYes.stderr, /requires --yes/);
});

test('CLI --plan prints a dry-run JSON plan and --apply refuses a wrong approval token', (t) => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const cli = path.resolve(here, '../../../scripts/local/vanthor-storage-manager.mjs');
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'shall-storage-cli-')));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const policyFile = path.join(tmp, 'policy.json');
  const inventoryFile = path.join(tmp, 'inventory.json');
  fs.writeFileSync(policyFile, JSON.stringify(makePolicy()));
  fs.writeFileSync(inventoryFile, JSON.stringify(planInventory()));
  const plan = spawnSync(process.execPath, [cli, '--plan', '--json', '--inventory', inventoryFile, '--policy', policyFile], { encoding: 'utf8' });
  assert.equal(plan.status, 0, plan.stderr);
  const parsed = JSON.parse(plan.stdout);
  assert.equal(parsed.schema, STORAGE_PLAN_SCHEMA);
  assert.equal(parsed.dryRun, true);
  assert.equal(parsed.summary.autoEligibleCount, 1);
  assert.match(parsed.approval.token, /^[0-9a-f]{64}$/);
  const wrong = spawnSync(
    process.execPath,
    [cli, '--apply', '--yes', '--approval-token', '0'.repeat(64), '--inventory', inventoryFile, '--policy', policyFile, '--repo', tmp],
    { encoding: 'utf8' },
  );
  assert.equal(wrong.status, 2);
  assert.match(wrong.stderr, /approval token does not match/);
  // No files were deleted by either invocation.
  assert.deepEqual(fs.readdirSync(tmp).sort(), ['inventory.json', 'policy.json']);
});
