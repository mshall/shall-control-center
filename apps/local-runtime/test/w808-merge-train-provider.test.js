// W808 — real server-owned merge-train provider: trusted CI config validation
// + deterministic node-only CI runner on a real temp git worktree.
//
// Local-only: real temp git repo, real `node --test`, synthetic files. No
// network, no provider credentials. The runner never uses a shell.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  MergeTrainCiConfigError,
  MERGE_TRAIN_CI_CONFIG_SCHEMA,
  MERGE_TRAIN_CI_RUN_SCHEMA,
  V7_MERGE_TRAIN_REVIEW_SCHEMA,
  createMergeTrainCiRunner,
  findMergeTrainReviewAuthorization,
  normalizeMergeTrainCiConfig,
  readMergeTrainCiConfigFile,
} from '../src/mergeTrainProviderRuntime.js';
import { localCISha256 } from '../../../packages/shall-product/src/localCIEvidenceGate.js';

const GIT_ENV = Object.freeze({
  ...process.env,
  GIT_TERMINAL_PROMPT: '0',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_AUTHOR_NAME: 'W808 Unit Fixture',
  GIT_AUTHOR_EMAIL: 'w808-unit@shall.invalid',
  GIT_COMMITTER_NAME: 'W808 Unit Fixture',
  GIT_COMMITTER_EMAIL: 'w808-unit@shall.invalid',
  GIT_AUTHOR_DATE: '2026-12-25T09:50:00.000Z',
  GIT_COMMITTER_DATE: '2026-12-25T09:50:00.000Z',
});

function git(dir, args) {
  return execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', env: GIT_ENV, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function initRepo() {
  const root = mkdtempSync(join(tmpdir(), 'shall-w808-unit-'));
  execFileSync('git', ['init', '-q', '-b', 'main', root]);
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'w808-unit', private: true, type: 'module' }));
  writeFileSync(join(root, 'a.txt'), 'alpha unit fixture\n');
  writeFileSync(join(root, 'a.test.mjs'), [
    "import { test } from 'node:test';",
    "import assert from 'node:assert/strict';",
    "import { readFileSync } from 'node:fs';",
    "test('a.txt has the expected content', () => {",
    "  assert.equal(readFileSync(new URL('./a.txt', import.meta.url), 'utf8'), 'alpha unit fixture\\n');",
    "});",
    '',
  ].join('\n'));
  git(root, ['add', '-A']);
  git(root, ['-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'unit fixture']);
  const head = git(root, ['rev-parse', 'HEAD']);
  const tree = git(root, ['rev-parse', 'HEAD^{tree}']);
  return { root, head, tree };
}

function baseConfig(overrides = {}) {
  return {
    schema: MERGE_TRAIN_CI_CONFIG_SCHEMA,
    suiteId: 'w808-unit-suite',
    deviceId: 'w808-unit-device',
    timeoutMs: 20_000,
    maxOutputBytes: 64 * 1024,
    commands: [{ id: 'unit', category: 'test', argv: ['node', '--test', 'a.test.mjs'] }],
    ...overrides,
  };
}

test('W808 CI config: strict allowlist rejects arbitrary programs, eval flags, absolute/traversal/URL args and unknown fields', () => {
  // A valid config normalises, has a stable digest and can be re-normalised.
  const valid = normalizeMergeTrainCiConfig(baseConfig());
  assert.match(valid.configDigest, /^sha256:[0-9a-f]{64}$/);
  const again = normalizeMergeTrainCiConfig(valid);
  assert.equal(again.configDigest, valid.configDigest);
  assert.deepEqual(valid.commands[0].argv, ['node', '--test', 'a.test.mjs']);

  const bad = [
    baseConfig({ commands: [{ id: 'unit', category: 'test', argv: ['sh', '-c', 'echo pwned'] }] }),
    baseConfig({ commands: [{ id: 'unit', category: 'test', argv: ['bash', 'a.test.mjs'] }] }),
    baseConfig({ commands: [{ id: 'unit', category: 'test', argv: ['node', '-e', 'console.log(1)'] }] }),
    baseConfig({ commands: [{ id: 'unit', category: 'test', argv: ['node', '--eval=1'] }] }),
    baseConfig({ commands: [{ id: 'unit', category: 'test', argv: ['node', '--require', 'x.mjs'] }] }),
    baseConfig({ commands: [{ id: 'unit', category: 'test', argv: ['node', '--test', '../outside.test.mjs'] }] }),
    baseConfig({ commands: [{ id: 'unit', category: 'test', argv: ['node', '--test', '/etc/passwd'] }] }),
    baseConfig({ commands: [{ id: 'unit', category: 'test', argv: ['node', '--test', 'https://evil.invalid/x.mjs'] }] }),
    baseConfig({ commands: [{ id: 'unit', category: 'test', argv: ['node', '--test', 'a.test.mjs; rm -rf /'] }] }),
    baseConfig({ commands: [{ id: 'unit', category: 'test', argv: ['node', '--test', 'a.test.mjs'], shell: true }] }),
    baseConfig({ unknown: true }),
    baseConfig({ commands: [{ id: 'unit', category: 'nonsense', argv: ['node', '--test', 'a.test.mjs'] }] }),
    baseConfig({ commands: [
      { id: 'unit', category: 'test', argv: ['node', '--test', 'a.test.mjs'] },
      { id: 'unit', category: 'test', argv: ['node', '--test', 'a.test.mjs'] },
    ] }),
    baseConfig({ commands: [] }),
    baseConfig({ schema: 'shall.something.else.v1' }),
  ];
  for (const input of bad) {
    assert.throws(() => normalizeMergeTrainCiConfig(input), (error) => error instanceof MergeTrainCiConfigError
      && error.code === 'merge_train/ci_config_invalid', `expected rejection for ${JSON.stringify(input).slice(0, 120)}`);
  }
});

test('W808 CI config file: reads a bounded trusted file, rejects invalid JSON', () => {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w808-config-'));
  try {
    const configPath = join(dir, 'ci.json');
    writeFileSync(configPath, JSON.stringify(baseConfig()));
    const loaded = readMergeTrainCiConfigFile(configPath);
    assert.equal(loaded.suiteId, 'w808-unit-suite');
    assert.equal(loaded.configDigest, normalizeMergeTrainCiConfig(baseConfig()).configDigest);

    const badPath = join(dir, 'bad.json');
    writeFileSync(badPath, '{not-json');
    assert.throws(() => readMergeTrainCiConfigFile(badPath), (error) => error instanceof MergeTrainCiConfigError
      && error.code === 'merge_train/ci_config_invalid');

    const escaped = join(dir, 'evil.json');
    writeFileSync(escaped, JSON.stringify(baseConfig({ commands: [{ id: 'unit', category: 'test', argv: ['sh', '-c', 'id'] }] })));
    assert.throws(() => readMergeTrainCiConfigFile(escaped), (error) => error instanceof MergeTrainCiConfigError);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('W808 real CI runner: runs node --test in the composed worktree only, records measured command facts, rejects a mismatched worktree, sanitises env', async () => {
  const repo = initRepo();
  const sentinel = 'W808_SENTINEL_SHOULD_NOT_REACH_CI';
  process.env.SHALL_TEST_SENTINEL = sentinel;
  writeFileSync(join(repo.root, 'env.test.mjs'), [
    "import { test } from 'node:test';",
    "import assert from 'node:assert/strict';",
    "import { existsSync } from 'node:fs';",
    "test('CI env is sanitised and cwd is the composed workspace', () => {",
    "  assert.equal(process.env.SHALL_TEST_SENTINEL, undefined);",
    "  assert.equal(process.env.NODE_OPTIONS, undefined);",
    "  assert.equal(process.env.NPM_TOKEN, undefined);",
    "  assert.ok(process.env.HOME && process.env.TMPDIR);",
    "  assert.equal(process.env.HOME, process.env.TMPDIR);",
    "  assert.equal(process.env.HOME.includes('ShallControlCenter'), false);",
    "  assert.equal(existsSync('a.test.mjs'), true, 'cwd is the composed worktree');",
    "  assert.ok(process.env.PATH);",
    "});",
    '',
  ].join('\n'));
  git(repo.root, ['add', '-A']);
  git(repo.root, ['-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'env probe']);
  const head = git(repo.root, ['rev-parse', 'HEAD']);
  const tree = git(repo.root, ['rev-parse', 'HEAD^{tree}']);
  let nowMs = Date.parse('2026-12-26T00:00:00.000Z');
  const now = () => { nowMs += 7; return nowMs; };
  try {
    const runner = createMergeTrainCiRunner({
      ciConfig: baseConfig({ commands: [
        { id: 'unit', category: 'test', argv: ['node', '--test', 'a.test.mjs'] },
        { id: 'env', category: 'security', argv: ['node', '--test', 'env.test.mjs'] },
      ] }),
      now,
    });
    const ctx = { workspacePath: repo.root, commitSha: head, treeHash: tree, trainId: 'mtt_unit', attempt: 1, ciAttempt: 1 };
    const result = await runner(ctx);
    assert.equal(result.schema, MERGE_TRAIN_CI_RUN_SCHEMA);
    assert.equal(result.status, 'pass', JSON.stringify(result));
    assert.equal(result.suiteId, 'w808-unit-suite');
    assert.equal(result.commands.length, 2);
    for (const command of result.commands) {
      assert.equal(command.pass, true);
      assert.equal(command.exitCode, 0);
      assert.equal(command.timedOut, false);
      assert.ok(command.startedAt && command.endedAt, 'start/end recorded');
      assert.match(command.stdoutSha256, /^sha256:[0-9a-f]{64}$/);
      assert.match(command.stderrSha256, /^sha256:[0-9a-f]{64}$/);
      assert.match(command.outputDigest, /^sha256:[0-9a-f]{64}$/);
      assert.ok(command.stdoutBytes > 0, 'real node --test produced output');
    }
    assert.deepEqual(result.checks.map((c) => `${c.category}:${c.id}:${c.status}`), ['test:unit:pass', 'security:env:pass']);
    assert.match(result.logDigest, /^sha256:[0-9a-f]{64}$/);
    assert.deepEqual(result.artifactHashes, { 'merge-train-ci-log': result.logDigest });
    assert.equal(result.runtimeVersions.node, process.version);
    assert.ok(Date.parse(result.endedAt) > Date.parse(result.startedAt));

    // The runner refuses a worktree whose HEAD/tree does not equal the ctx candidate.
    const wrongTree = await runner({ ...ctx, treeHash: '0'.repeat(40) });
    assert.equal(wrongTree.status, 'fail');
    assert.match(wrongTree.detail, /composed_worktree_does_not_match_commit_and_tree/);

    // A configured path missing from the composed tree fails closed (no shell fallback).
    const missingRunner = createMergeTrainCiRunner({
      ciConfig: baseConfig({ commands: [{ id: 'unit', category: 'test', argv: ['node', '--test', 'missing.test.mjs'] }] }),
      now,
    });
    const missing = await missingRunner(ctx);
    assert.equal(missing.status, 'fail');
    assert.match(missing.detail, /configured CI path is missing/);
  } finally {
    delete process.env.SHALL_TEST_SENTINEL;
    rmSync(repo.root, { recursive: true, force: true });
  }
});

test('W808 real CI runner: a failing node --test command is a deterministic fail, a hung command times out, excessive output is bounded and fails closed', async () => {
  const repo = initRepo();
  try {
    writeFileSync(join(repo.root, 'a.test.mjs'), [
      "import { test } from 'node:test';",
      "import assert from 'node:assert/strict';",
      "test('intentionally failing candidate content', () => { assert.equal(1, 2); });",
      '',
    ].join('\n'));
    git(repo.root, ['add', '-A']);
    git(repo.root, ['-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'failing test']);
    const failHead = git(repo.root, ['rev-parse', 'HEAD']);
    const failTree = git(repo.root, ['rev-parse', 'HEAD^{tree}']);
    let nowMs = Date.parse('2026-12-26T01:00:00.000Z');
    const now = () => { nowMs += 3; return nowMs; };
    const failRunner = createMergeTrainCiRunner({ ciConfig: baseConfig(), now });
    const failed = await failRunner({ workspacePath: repo.root, commitSha: failHead, treeHash: failTree });
    assert.equal(failed.status, 'fail');
    assert.equal(failed.commands[0].pass, false);
    assert.notEqual(failed.commands[0].exitCode, 0);
    assert.match(failed.detail, /command unit:/);

    writeFileSync(join(repo.root, 'slow.test.mjs'), [
      "import { test } from 'node:test';",
      "test('hung', async () => { await new Promise((resolve) => setTimeout(resolve, 5000)); });",
      '',
    ].join('\n'));
    writeFileSync(join(repo.root, 'loud.test.mjs'), [
      "import { test } from 'node:test';",
      "test('loud', () => { console.log('x'.repeat(200000)); });",
      '',
    ].join('\n'));
    git(repo.root, ['add', '-A']);
    git(repo.root, ['-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'slow and loud']);
    const head = git(repo.root, ['rev-parse', 'HEAD']);
    const tree = git(repo.root, ['rev-parse', 'HEAD^{tree}']);

    const timeoutRunner = createMergeTrainCiRunner({
      ciConfig: baseConfig({ timeoutMs: 100, commands: [{ id: 'slow', category: 'test', argv: ['node', '--test', 'slow.test.mjs'] }] }),
      now,
    });
    const timedOut = await timeoutRunner({ workspacePath: repo.root, commitSha: head, treeHash: tree });
    assert.equal(timedOut.status, 'fail');
    assert.equal(timedOut.commands[0].timedOut, true);
    assert.equal(timedOut.commands[0].pass, false);
    assert.match(timedOut.detail, /timeout/);

    const loudRunner = createMergeTrainCiRunner({
      ciConfig: baseConfig({ maxOutputBytes: 1024, timeoutMs: 5000, commands: [{ id: 'loud', category: 'test', argv: ['node', '--test', 'loud.test.mjs'] }] }),
      now,
    });
    const loud = await loudRunner({ workspacePath: repo.root, commitSha: head, treeHash: tree });
    assert.equal(loud.status, 'fail');
    assert.equal(loud.commands[0].outputLimitExceeded, true);
    assert.ok(loud.commands[0].stdoutBytes > 1024);
    assert.match(loud.detail, /output_limit_exceeded/);
  } finally { rmSync(repo.root, { recursive: true, force: true }); }
});

test('W808 provider runtime is local-only: no network client modules, no shell exec, no arbitrary program path', () => {
  const source = readFileSync(new URL('../src/mergeTrainProviderRuntime.js', import.meta.url), 'utf8');
  for (const needle of ['node:http', 'node:https', 'node:net', 'node:dns', 'node:tls', 'fetch(', 'WebSocket', 'XMLHttpRequest']) {
    assert.equal(source.includes(needle), false, `unexpected network client reference: ${needle}`);
  }
  assert.equal(source.includes('execSync'), false);
  assert.equal(source.includes('execFile'), false);
  assert.equal(source.includes('shell: false'), true, 'only explicit shell:false spawns are used');
  assert.equal(source.includes('process.execPath'), true, 'the CI runner executes only the local Node binary');
});

test('W808 composed-review coverage: an owner authorization only covers its exact base, policy digest, queue digest, candidate sha/tree and ordered entry list while live', () => {
  const sha = (seed) => seed.repeat(40).slice(0, 40);
  const policy = { policyId: 'w808-unit-policy', version: 1 };
  const nowMs = Date.parse('2026-12-26T00:30:00.000Z');
  const doc = {
    mergeTrainReviewAuthorizations: [{
      schema: V7_MERGE_TRAIN_REVIEW_SCHEMA,
      authorizationId: 'mtrev_unit',
      actorUserId: 'u_owner_unit',
      role: 'owner',
      repository: '/tmp/w808-unit-repo',
      targetBranch: 'main',
      baseSha: sha('a'),
      queueDigest: `sha256:${'1'.repeat(64)}`,
      policyDigest: localCISha256(policy),
      approvedAt: '2026-12-26T00:00:00.000Z',
      expiresAt: '2026-12-26T01:00:00.000Z',
      entries: [
        { candidateId: 'A', candidateSha: sha('b'), treeHash: sha('c') },
        { candidateId: 'B', candidateSha: sha('d'), treeHash: sha('e') },
      ],
    }],
  };
  const query = {
    repository: '/tmp/w808-unit-repo', targetBranch: 'main', baseSha: sha('a'),
    policy, nowMs, queueDigest: `sha256:${'1'.repeat(64)}`,
  };
  const found = findMergeTrainReviewAuthorization(doc, query);
  assert.equal(found?.authorizationId, 'mtrev_unit');
  assert.equal(findMergeTrainReviewAuthorization(doc, { ...query, baseSha: sha('f') }), null);
  assert.equal(findMergeTrainReviewAuthorization(doc, { ...query, targetBranch: 'dev' }), null);
  assert.equal(findMergeTrainReviewAuthorization(doc, { ...query, queueDigest: `sha256:${'2'.repeat(64)}` }), null);
  assert.equal(findMergeTrainReviewAuthorization(doc, { ...query, policy: { ...policy, version: 2 } }), null);
  assert.equal(findMergeTrainReviewAuthorization(doc, { ...query, nowMs: Date.parse('2026-12-26T01:00:00.000Z') }), null, 'expired review never matches');
  assert.equal(findMergeTrainReviewAuthorization(doc, { ...query, candidate: { id: 'A', candidateSha: sha('b'), treeHash: sha('c') } })?.authorizationId, 'mtrev_unit');
  assert.equal(findMergeTrainReviewAuthorization(doc, { ...query, candidate: { id: 'A', candidateSha: sha('b'), treeHash: sha('f') } }), null, 'candidate tree mismatch');
  assert.equal(findMergeTrainReviewAuthorization(doc, { ...query, candidate: { id: 'C', candidateSha: sha('b'), treeHash: sha('c') } }), null, 'unknown candidate');
  const entriesOk = [
    { candidateId: 'A', sourceCommitSha: sha('b'), sourceTreeHash: sha('c') },
    { candidateId: 'B', sourceCommitSha: sha('d'), sourceTreeHash: sha('e') },
  ];
  assert.equal(findMergeTrainReviewAuthorization(doc, { ...query, entries: entriesOk })?.authorizationId, 'mtrev_unit');
  assert.equal(findMergeTrainReviewAuthorization(doc, { ...query, entries: [entriesOk[0]] })?.authorizationId, 'mtrev_unit', 'a planned subset/prefix stays covered');
  assert.equal(findMergeTrainReviewAuthorization(doc, { ...query, entries: [entriesOk[1], entriesOk[0]] }), null, 'order mismatch never matches');
  assert.equal(findMergeTrainReviewAuthorization(doc, { ...query, entries: [{ ...entriesOk[0], sourceCommitSha: sha('f') }] }), null, 'source commit mismatch');
  assert.equal(findMergeTrainReviewAuthorization(doc, { ...query, entries: [{ ...entriesOk[0], candidateId: 'Z' }] }), null, 'unreviewed candidate never matches');
});
