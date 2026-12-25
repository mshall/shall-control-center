// P0 Device Provisioning — pure planner/validator tests. Synthetic fixtures;
// no SSH, no network, no filesystem writes and no credentials.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEVICE_PROVISIONING_PLAN_SCHEMA,
  PROVISIONING_STEP_IDS,
  DeviceProvisioningError,
  normalizeArch,
  normalizeNodeVersion,
  createNodeRelease,
  parseShasums256,
  compareSha256,
  assertSha256Matches,
  assessCompatibility,
  selectCompatibleNode,
  buildProvisioningPlan,
  reconcileProvisioningPlan,
  planRollback,
  validateProvisioningPlan,
  parseNodeTestSummary,
} from '../src/deviceProvisioning.js';

const SHA = 'ffd5ee293467927f3ee731a553eb88fd1f48cf74eebc2d74a6babe4af228673b';
const COMMIT = 'a26c2ad258c0018c6a1c99fca828ade510cfb399';
const RELEASE = createNodeRelease({ version: '24.15.0', platform: 'darwin', arch: 'x64', sha256: SHA });
const TEST_FILES = [
  'packages/shall-product/test/evidenceGate.test.js',
  'apps/local-runtime/test/v7-schedule-retry-policy.test.js',
];

const inventory = () => ({
  hostname: 'fixture-intel',
  platform: 'darwin',
  arch: 'x86_64',
  os: { version: '26.5.2', build: '25F84' },
  cpu: { brand: 'Intel(R) Core(TM) i7-9750H CPU @ 2.60GHz', physicalCores: 6, logicalCores: 12 },
  memoryBytes: 17179869184,
  memoryGb: 16,
  storage: { availableGb: 285 },
  power: { source: 'ac', percent: 100, charging: true },
  tools: {
    git: { path: '/usr/bin/git', version: 'git version 2.50.1' },
    python3: { path: '/usr/bin/python3', version: 'Python 3.9.6' },
    clang: { path: '/usr/bin/clang', version: 'Apple clang version 17.0.0' },
    swiftc: { path: '/usr/bin/swiftc', version: 'Swift version 6.3.2' },
    curl: { path: '/usr/bin/curl', version: 'curl 8.7.1' },
  },
});

const requirements = () => ({
  platform: 'darwin',
  arch: ['x64'],
  minLogicalCores: 4,
  minMemoryGb: 8,
  minAvailableStorageGb: 20,
  requireAcPower: true,
  requiredTools: ['git', 'python3', 'clang', 'swiftc'],
});

const plan = (overrides = {}) => buildProvisioningPlan({
  inventory: inventory(),
  requirements: requirements(),
  release: RELEASE,
  commit: COMMIT,
  testFiles: TEST_FILES,
  remoteRoot: '~/vanthor',
  ...overrides,
});

const fullyProvisioned = () => ({
  directoriesComplete: true,
  node: { version: 'v24.15.0', arch: 'x64', npmVersion: '11.6.2' },
  currentNodeLink: 'node-v24.15.0-darwin-x64',
  sourceCommit: COMMIT,
  workload: { commit: COMMIT, passed: true },
});

test('release descriptor: Node v24.15.0 darwin-x64 uses the official HTTPS URL and pinned SHA-256', () => {
  assert.equal(RELEASE.version, 'v24.15.0');
  assert.equal(RELEASE.platform, 'darwin');
  assert.equal(RELEASE.arch, 'x64');
  assert.equal(RELEASE.archiveName, 'node-v24.15.0-darwin-x64.tar.gz');
  assert.equal(RELEASE.url, 'https://nodejs.org/dist/v24.15.0/node-v24.15.0-darwin-x64.tar.gz');
  assert.equal(RELEASE.checksumsUrl, 'https://nodejs.org/dist/v24.15.0/SHASUMS256.txt');
  assert.equal(RELEASE.sha256, SHA);
  assert.equal(normalizeArch('x86_64'), 'x64');
  assert.equal(normalizeArch('AMD64'), 'x64');
  assert.equal(normalizeNodeVersion('24.15.0'), 'v24.15.0');
  assert.throws(() => createNodeRelease({ version: '24.15.0', arch: 'x64', sha256: 'not-a-digest' }), (e) => e.code === 'invalid-sha256');
  assert.throws(() => createNodeRelease({ version: '24.15.0', arch: 'x64', sha256: SHA, baseUrl: 'http://nodejs.org/dist' }), (e) => e.code === 'invalid-release-url');
});

test('SHASUMS256 parsing selects the exact archive line and rejects absent or ambiguous entries', () => {
  const doc = [
    '1111111111111111111111111111111111111111111111111111111111111111  node-v24.15.0-darwin-arm64.tar.gz',
    `${SHA}  node-v24.15.0-darwin-x64.tar.gz`,
    '2222222222222222222222222222222222222222222222222222222222222222  node-v24.15.0-linux-x64.tar.gz',
  ].join('\n');
  assert.equal(parseShasums256(doc, 'node-v24.15.0-darwin-x64.tar.gz'), SHA);
  assert.throws(() => parseShasums256(doc, 'node-v24.15.0-linux-arm64.tar.gz'), (e) => e.code === 'checksum-entry-missing');
  assert.throws(() => parseShasums256(`${doc}\n${'3'.repeat(64)}  node-v24.15.0-darwin-x64.tar.gz`, 'node-v24.15.0-darwin-x64.tar.gz'), (e) => e.code === 'checksum-entry-ambiguous');
});

test('checksum mismatch is a hard error before any install can be trusted', () => {
  const wrong = '0'.repeat(64);
  assert.deepEqual(compareSha256(SHA, SHA), { ok: true, expected: SHA, actual: SHA });
  assert.equal(compareSha256(SHA, wrong).ok, false);
  assert.throws(() => assertSha256Matches(SHA, wrong), (e) => e instanceof DeviceProvisioningError && e.code === 'checksum-mismatch');
  assert.throws(() => assertSha256Matches('zz', wrong), (e) => e.code === 'invalid-sha256');
});

test('compatibility assessment passes the fixture and names every missing required tool', () => {
  const ok = assessCompatibility(inventory(), requirements());
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.blockers, []);
  assert.equal(ok.checks.find((c) => c.id === 'tool:swiftc')?.ok, true);
  assert.equal(ok.checks.find((c) => c.id === 'arch')?.ok, true);

  const missing = inventory();
  delete missing.tools.swiftc;
  const missingResult = assessCompatibility(missing, requirements());
  assert.equal(missingResult.ok, false);
  assert.ok(missingResult.blockers.includes('tool:swiftc'));
  assert.ok(missingResult.checks.some((c) => c.id === 'tool:swiftc' && c.blocking && !c.ok));

  const emptyTools = assessCompatibility({ ...inventory(), tools: {} }, requirements());
  assert.equal(emptyTools.ok, false);
  assert.deepEqual(emptyTools.blockers.filter((id) => id.startsWith('tool:')).sort(), ['tool:clang', 'tool:git', 'tool:python3', 'tool:swiftc']);

  const wrongArch = assessCompatibility({ ...inventory(), arch: 'arm64' }, requirements());
  assert.ok(wrongArch.blockers.includes('arch'));

  const onBattery = assessCompatibility({ ...inventory(), power: { source: 'battery', percent: 50 } }, requirements());
  assert.ok(onBattery.blockers.includes('power-ac'));

  const small = assessCompatibility({ ...inventory(), storage: { availableGb: 2 }, memoryGb: 2, cpu: { logicalCores: 1 } }, requirements());
  assert.ok(small.blockers.includes('storage'));
  assert.ok(small.blockers.includes('memory'));
  assert.ok(small.blockers.includes('cpu-logical'));
});

test('plan is deterministic, user-prefix-scoped, sudo-free and refuses incompatible devices', () => {
  const a = plan();
  const b = plan();
  assert.deepEqual(a, b);
  assert.equal(a.schema, DEVICE_PROVISIONING_PLAN_SCHEMA);
  assert.deepEqual(a.steps.map((s) => s.id), [...PROVISIONING_STEP_IDS]);
  assert.equal(a.remoteRoot, '~/vanthor');
  assert.equal(a.paths.toolchainDir, '~/vanthor/toolchains/node-v24.15.0-darwin-x64');
  assert.equal(a.paths.currentLink, '~/vanthor/toolchains/current');
  assert.equal(a.paths.sourceDir, `~/vanthor/work/vanthor-${COMMIT}`);
  assert.equal(a.paths.sourceCommitFile, `~/vanthor/work/vanthor-${COMMIT}/SOURCE_COMMIT`);
  assert.equal(a.paths.workloadTap, `~/vanthor/evidence/workload-${COMMIT}.tap`);
  assert.equal(a.release.sha256, SHA);
  assert.deepEqual(a.workload.testFiles, TEST_FILES);
  assert.equal(a.preflight.requiresSudo, false);
  assert.equal(a.preflight.systemWideChanges, false);
  assert.equal(a.preflight.agentForwarding, false);
  assert.equal(a.preflight.sshHostVerification, 'strict');
  assert.equal(a.steps.find((s) => s.id === 'sync-source').details.trackedFilesOnly, true);
  assert.equal(a.steps.find((s) => s.id === 'create-directories').mutatesRemote, true);
  assert.equal(a.steps.find((s) => s.id === 'verify-node-toolchain').mutatesRemote, false);
  assert.equal(JSON.stringify(a.steps).includes('sudo'), false);
  assert.deepEqual(validateProvisioningPlan(a), { ok: true, issues: [] });

  assert.throws(() => plan({ remoteRoot: '/' }), (e) => e.code === 'unsafe-remote-root');
  assert.throws(() => plan({ remoteRoot: 'relative/path' }), (e) => e.code === 'unsafe-remote-root');
  assert.throws(() => plan({ remoteRoot: '~/vanthor/../etc' }), (e) => e.code === 'unsafe-remote-root');
  assert.throws(() => plan({ testFiles: ['../escape.test.js'] }), (e) => e.code === 'unsafe-relative-path');

  const missing = inventory();
  delete missing.tools.swiftc;
  assert.throws(
    () => buildProvisioningPlan({ inventory: missing, requirements: requirements(), release: RELEASE, commit: COMMIT, testFiles: TEST_FILES }),
    (e) => e.code === 'incompatible-device' && e.compatibility.blockers.includes('tool:swiftc'),
  );

  const tampered = JSON.parse(JSON.stringify(a));
  tampered.paths.toolchainDir = '/usr/local/lib/node';
  assert.equal(validateProvisioningPlan(tampered).ok, false);
});

test('plan can carry an optional workspace link without making it machine-specific', () => {
  const withLink = plan({ workspaceLinks: [{ path: 'node_modules/@shall/shall-store', target: 'packages/shall-store' }] });
  assert.deepEqual(withLink.workload.workspaceLinks, [{ path: 'node_modules/@shall/shall-store', target: 'packages/shall-store' }]);
  assert.throws(() => plan({ workspaceLinks: [{ path: '/abs', target: 'packages/shall-store' }] }), (e) => e.code === 'unsafe-relative-path');
});

test('idempotency: fresh state runs every step; a fully provisioned device skips every step', () => {
  const p = plan();
  const fresh = reconcileProvisioningPlan(p, {});
  assert.equal(fresh.complete, false);
  assert.deepEqual(fresh.pending, [...PROVISIONING_STEP_IDS]);
  assert.ok(fresh.steps.every((s) => s.action === 'run'));

  const warm = reconcileProvisioningPlan(p, fullyProvisioned());
  assert.equal(warm.complete, true);
  assert.deepEqual(warm.pending, []);
  assert.deepEqual(warm.skipped, [...PROVISIONING_STEP_IDS]);
  assert.ok(warm.steps.every((s) => s.action === 'skip'));
  assert.ok(warm.steps.every((s) => typeof s.reason === 'string' && s.reason.length > 0));
});

test('idempotency: partial state runs only the unsatisfied steps; force re-runs one chosen step', () => {
  const p = plan();
  const partial = reconcileProvisioningPlan(p, {
    directoriesComplete: true,
    node: { version: 'v24.15.0', arch: 'x64', npmVersion: '11.6.2' },
    currentNodeLink: 'node-v24.15.0-darwin-x64',
    sourceCommit: COMMIT,
    workload: null,
  });
  assert.deepEqual(partial.pending, ['run-workload']);
  assert.equal(partial.complete, false);

  const wrongVersion = reconcileProvisioningPlan(p, {
    ...fullyProvisioned(),
    node: { version: 'v22.0.0', arch: 'x64', npmVersion: '10.0.0' },
  });
  assert.deepEqual(wrongVersion.pending, ['install-node-toolchain', 'verify-node-toolchain']);

  const danglingCurrent = reconcileProvisioningPlan(p, { ...fullyProvisioned(), currentNodeLink: null });
  assert.deepEqual(danglingCurrent.pending, ['install-node-toolchain', 'verify-node-toolchain']);

  const newCommit = reconcileProvisioningPlan(p, { ...fullyProvisioned(), sourceCommit: 'someone-elses-commit', workload: null });
  assert.deepEqual(newCommit.pending, ['sync-source', 'run-workload']);

  const forced = reconcileProvisioningPlan(p, fullyProvisioned(), { force: ['run-workload'] });
  assert.deepEqual(forced.pending, ['run-workload']);
  assert.equal(forced.steps.find((s) => s.id === 'run-workload').reason, 'forced by caller');
  assert.equal(forced.steps.find((s) => s.id === 'sync-source').action, 'skip');
  assert.throws(() => reconcileProvisioningPlan(p, fullyProvisioned(), { force: ['nope'] }), (e) => e.code === 'unknown-step');
});

test('rollback dry-run reverses only created artifacts, in safe order, and never removes root/logs/evidence', () => {
  const p = plan();
  const rb = planRollback({
    plan: p,
    created: { nodeToolchain: true, sourceDirectory: true, archive: true, sourceArchive: true },
  });
  assert.equal(rb.schema, 'shall.device-provisioning.rollback.v1');
  assert.equal(rb.dryRun, true);
  const ops = rb.actions.map((a) => a.op);
  assert.ok(ops.indexOf('remove-symlink-if-target') < ops.indexOf('remove-directory'), 'current link is cleared before the directory is removed');
  assert.equal(rb.actions.find((a) => a.op === 'remove-directory' && a.path === p.paths.sourceDir).requireCommitMarker, COMMIT);
  assert.deepEqual(rb.preserved, [p.paths.logsRoot, p.paths.evidenceRoot]);
  for (const action of rb.actions) {
    assert.ok(action.path.startsWith(`${p.remoteRoot}/`));
    assert.notEqual(action.path, p.paths.root);
    assert.notEqual(action.path, p.paths.logsRoot);
    assert.notEqual(action.path, p.paths.evidenceRoot);
    assert.ok(!action.path.includes('..'));
  }
  assert.ok(rb.actions.some((a) => a.path === p.paths.toolchainDir));
  assert.ok(rb.actions.some((a) => a.path === p.paths.sourceDir));
  assert.ok(!rb.actions.some((a) => a.path === p.paths.workloadTap || a.path === p.paths.workloadSummary));
  assert.equal(planRollback({ plan: p, created: {} }).actions.length, 0);
  assert.equal(planRollback({ plan: p, created: {}, dryRun: false }).dryRun, false);
});

test('rollback dry-run restores a previous current link and refuses unsafe targets', () => {
  const p = plan();
  const rb = planRollback({
    plan: p,
    created: { nodeToolchain: true, previousCurrentTarget: 'node-v24.14.0-darwin-x64' },
  });
  assert.equal(rb.actions[0].op, 'switch-symlink');
  assert.equal(rb.actions[0].target, 'node-v24.14.0-darwin-x64');
  assert.equal(rb.actions[0].path, p.paths.currentLink);
  assert.ok(!rb.actions.some((a) => a.op === 'remove-symlink-if-target'));

  const same = planRollback({ plan: p, created: { nodeToolchain: true, previousCurrentTarget: p.paths.toolchainDirName } });
  assert.ok(!same.actions.some((a) => a.op === 'switch-symlink'));

  assert.throws(
    () => planRollback({ plan: p, created: { nodeToolchain: true, previousCurrentTarget: '../../outside' } }),
    (e) => e.code === 'unsafe-relative-path',
  );
});

test('TAP summary parser reports counts and never marks a failed or truncated stream as passed', () => {
  const tap = [
    'TAP version 13',
    '# Subtest: synthetic workload',
    'ok 1 - passes',
    'not ok 2 - fails',
    '1..2',
    '# tests 2',
    '# suites 0',
    '# pass 1',
    '# fail 1',
    '# cancelled 0',
    '# skipped 0',
    '# todo 0',
    '# duration_ms 12.5',
  ].join('\n');
  const summary = parseNodeTestSummary(tap);
  assert.deepEqual(summary, { tests: 2, suites: 0, pass: 1, fail: 1, cancelled: 0, skipped: 0, todo: 0, durationMs: 12.5, passed: false });
  const allPass = parseNodeTestSummary('TAP version 13\n# Subtest: a\nok 1 - a\n# tests 1\n# pass 1\n# fail 0\n# cancelled 0\n# skipped 1\n# todo 0\n# duration_ms 1.5');
  assert.equal(allPass.passed, true);
  assert.equal(allPass.skipped, 1);
  assert.equal(parseNodeTestSummary('not tap at all'), null);
  assert.equal(parseNodeTestSummary('TAP version 13\n# Subtest: a\nok 1 - a\n# tests 1\n# pass 1'), null);
  assert.equal(parseNodeTestSummary(null), null);
});

const REUSABLE_NODE = {
  path: '/usr/local/bin/node',
  resolvedPath: '/usr/local/bin/node',
  version: 'v24.15.0',
  arch: 'x86_64',
  npmPath: '/usr/local/bin/npm',
  npmVersion: '11.12.1',
};

test('compatible existing Node is reused; wrong version, arch, or missing npm is rejected', () => {
  const chosen = selectCompatibleNode({ nodeCandidates: [REUSABLE_NODE] }, RELEASE);
  assert.deepEqual(chosen, {
    path: '/usr/local/bin/node',
    npmPath: '/usr/local/bin/npm',
    version: 'v24.15.0',
    arch: 'x64',
    npmVersion: '11.12.1',
  });
  assert.equal(selectCompatibleNode({ nodeCandidates: [{ ...REUSABLE_NODE, arch: 'arm64' }] }, RELEASE), null);
  assert.equal(selectCompatibleNode({ nodeCandidates: [{ ...REUSABLE_NODE, version: 'v22.0.0' }] }, RELEASE), null);
  assert.equal(selectCompatibleNode({ nodeCandidates: [{ ...REUSABLE_NODE, npmVersion: null }] }, RELEASE), null);
  assert.equal(selectCompatibleNode({ nodeCandidates: [{ ...REUSABLE_NODE, path: 'relative/node' }] }, RELEASE), null);
  assert.equal(selectCompatibleNode({}, RELEASE), null);
});

test('reuse plan does not download Node, points verification at the existing binary, and keeps reuse idempotent', () => {
  const inv = { ...inventory(), nodeCandidates: [REUSABLE_NODE] };
  const p = plan({ inventory: inv });
  assert.equal(p.nodeSource.mode, 'reuse-existing');
  assert.equal(p.nodeSource.path, '/usr/local/bin/node');
  const install = p.steps.find((s) => s.id === 'install-node-toolchain');
  assert.equal(install.mutatesRemote, false);
  assert.equal(install.details.mode, 'reuse-existing');
  assert.equal(install.details.download, false);
  assert.equal(install.details.existingNodePath, '/usr/local/bin/node');
  assert.equal(p.steps.find((s) => s.id === 'verify-node-toolchain').details.nodeBin, '/usr/local/bin/node');
  assert.equal(validateProvisioningPlan(p).ok, true);

  const observed = {
    ...fullyProvisioned(),
    node: { version: 'v24.15.0', arch: 'x64', npmVersion: '11.12.1', path: '/usr/local/bin/node' },
    currentNodeLink: null,
  };
  const r = reconcileProvisioningPlan(p, observed);
  assert.equal(r.complete, true);
  assert.equal(r.steps.find((s) => s.id === 'install-node-toolchain').action, 'skip');
  assert.ok(r.steps.find((s) => s.id === 'install-node-toolchain').reason.includes('no duplicate install needed'));
  assert.equal(r.steps.find((s) => s.id === 'verify-node-toolchain').action, 'skip');
  // the orchestrator forces verify (read-only) so a reuse run always records fresh evidence
  assert.deepEqual(reconcileProvisioningPlan(p, observed, { force: ['verify-node-toolchain'] }).pending, ['verify-node-toolchain']);
  assert.throws(() => planRollback({ plan: p, created: { nodeToolchain: true } }), (e) => e.code === 'reused-node-not-owned');
  assert.equal(planRollback({ plan: p, created: { sourceDirectory: true } }).actions.some((a) => a.path === '/usr/local/bin/node'), false);
});
