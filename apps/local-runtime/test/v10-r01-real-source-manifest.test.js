// V10 R01 / SW-404/R01 — real checkout source-to-build manifest evidence.
// SW-416/R01 refreshes the readiness-flag premise after the SW-401 refactor:
// the budget flag is helper-emitted and the backup anchor left app.js.
//
// The synthetic repo cases exercise the script end to end in a temp git repo.
// The real-evidence case reads the committed reports/evidence JSON, revalidates
// its canonical manifest digest through the pure API, and re-hashes the current
// git-tracked source tree against the recorded source manifest.

import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

import {
  DEFAULT_EVIDENCE_PATH,
  EVIDENCE_LIMITS,
  HELP_SOURCE_PATH,
  READINESS_FLAG_IDS,
  SOURCE_EXCLUDED_PREFIXES,
  SOURCE_MANIFEST_EVIDENCE_SCHEMA,
  SOURCE_MANIFEST_EVIDENCE_TASK,
  buildSourceManifestEvidence,
  defaultChannelForBranch,
} from '../../../scripts/build-source-manifest-evidence.mjs';
import {
  SOURCE_TO_BUILD_MANIFEST_SCHEMA,
  digestSourceToBuildManifest,
  validateSourceToBuildManifest,
} from '../../../packages/shall-product/src/sourceToBuildManifest.js';
import { helpSourceHash } from '../../../packages/shall-product/src/helpBundle.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '../../..');
const SCRIPT = join(REPO, 'scripts', 'build-source-manifest-evidence.mjs');
const REAL_EVIDENCE_PATH = join(REPO, ...DEFAULT_EVIDENCE_PATH.split('/'));
const NOW = '2026-12-23T10:00:00.000Z';
const LATER = '2026-12-23T10:00:01.000Z';
const REAL_HELP_SOURCE_BYTES = readFileSync(join(REPO, ...HELP_SOURCE_PATH.split('/')));

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function git(directory, args) {
  return execFileSync('git', ['-C', directory, ...args], {
    encoding: 'utf8',
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function writeFile(root, relativePath, content) {
  const absolutePath = join(root, ...relativePath.split('/'));
  mkdirSync(dirname(absolutePath), { recursive: true });
  writeFileSync(absolutePath, content);
  return absolutePath;
}

function makeSyntheticRepo(t) {
  const root = mkdtempSync(join(tmpdir(), 'v10-r01-real-source-manifest-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const rootPackage = {
    name: 'synthetic-source-manifest',
    version: '9.8.7',
    private: true,
    type: 'module',
    workspaces: ['packages/*'],
    dependencies: { 'left-pad': '1.3.0' },
  };
  writeFile(root, 'package.json', `${JSON.stringify(rootPackage, null, 2)}\n`);
  writeFile(root, 'package-lock.json', `${JSON.stringify({
    name: 'synthetic-source-manifest',
    version: '9.8.7',
    lockfileVersion: 3,
    packages: {
      '': {
        name: 'synthetic-source-manifest',
        version: '9.8.7',
        dependencies: { 'left-pad': '1.3.0' },
      },
      'packages/demo': {
        name: '@synthetic/demo',
        version: '9.8.7',
        dependencies: { 'right-pad': '1.0.0' },
      },
      'node_modules/left-pad': { version: '1.3.0' },
      'node_modules/right-pad': { version: '1.0.0' },
    },
  }, null, 2)}\n`);
  writeFile(root, 'packages/demo/package.json', `${JSON.stringify({
    name: '@synthetic/demo',
    version: '9.8.7',
    dependencies: { 'right-pad': '1.0.0' },
  }, null, 2)}\n`);

  writeFile(root, 'packages/shall-store/migrations/0001_init.sql', 'CREATE TABLE one (id INTEGER PRIMARY KEY);\n');
  writeFile(root, 'packages/shall-store/migrations/0002_extra.sql', 'CREATE TABLE two (id INTEGER PRIMARY KEY);\n');
  writeFile(root, 'docs/help/shall-help.v1.json', REAL_HELP_SOURCE_BYTES);
  // Mirror the post-SW-401 shape: the budget flag is built by a local helper
  // (push(syntheticBudgetFlag())) while the other five flags stay inline.
  // The removed v7ReadinessBackupObservation anchor must not be needed.
  const helperFlagId = 'SHALL_V7_BUDGET_ENFORCEMENT';
  const inlineFlagIds = READINESS_FLAG_IDS.filter((id) => id !== helperFlagId);
  writeFile(root, 'apps/local-runtime/src/v7ReadinessWiring.js', [
    'export function syntheticBudgetFlag() {',
    `  return { id: '${helperFlagId}', value: false };`,
    '}',
    '',
  ].join('\n'));
  writeFile(root, 'apps/local-runtime/src/app.js', [
    "import { syntheticBudgetFlag } from './v7ReadinessWiring.js';",
    '',
    'const v7ReadinessFlags = () => {',
    '  const flags = [];',
    ...inlineFlagIds.map((id) => `  flags.push({ id: '${id}', value: false });`),
    '  flags.push(syntheticBudgetFlag());',
    '  return flags;',
    '};',
    '',
  ].join('\n'));
  writeFile(root, 'src/a.js', 'export const a = 1;\n');
  writeFile(root, 'src/b.txt', 'second source file\n');
  writeFile(root, 'README.md', '# synthetic temp repository\n');

  // Deliberately tracked generated/ignored-ish files: the script must filter
  // them even though git ls-files reports them.
  writeFile(root, 'reports/generated.json', '{"generated":true}\n');
  writeFile(root, 'node_modules/ignored-package/index.js', 'module.exports = 1;\n');

  git(root, ['init', '-b', 'main']);
  git(root, ['config', 'user.email', 'synthetic@example.invalid']);
  git(root, ['config', 'user.name', 'Synthetic Source Manifest Test']);
  git(root, ['config', 'commit.gpgsign', 'false']);
  git(root, ['add', '-A']);
  git(root, ['commit', '-m', 'synthetic source manifest fixture']);

  // Untracked files must never enter source.files.
  writeFile(root, 'src/untracked.js', 'export const untracked = true;\n');
  writeFile(root, 'notes.tmp', 'untracked scratch\n');

  return {
    root,
    commit: git(root, ['rev-parse', 'HEAD']),
    tree: git(root, ['rev-parse', 'HEAD^{tree}']),
    branch: git(root, ['branch', '--show-current']),
  };
}

function stripTimeAndDigest(evidence) {
  const copy = JSON.parse(JSON.stringify(evidence));
  delete copy.generatedAt;
  delete copy.manifest.assembledAt;
  delete copy.manifest.digest;
  delete copy.validation.manifestDigest;
  delete copy.validation.recomputedDigest;
  delete copy.summary.manifestDigest;
  delete copy.summary.recomputedDigest;
  return copy;
}

test('synthetic checkout: real file hashes, filtered source set, honest blocks and no signature/artifact claim', (t) => {
  const repo = makeSyntheticRepo(t);
  const evidence = buildSourceManifestEvidence({
    root: repo.root,
    now: NOW,
    evidenceReference: 'reports/evidence/synthetic.json',
  });
  const { manifest, validation } = evidence;

  assert.equal(evidence.schema, SOURCE_MANIFEST_EVIDENCE_SCHEMA);
  assert.equal(evidence.task, SOURCE_MANIFEST_EVIDENCE_TASK);
  assert.equal(evidence.generatedAt, NOW);
  assert.equal(manifest.schema, SOURCE_TO_BUILD_MANIFEST_SCHEMA);
  assert.equal(manifest.repo.commit, repo.commit);
  assert.equal(manifest.repo.tree, repo.tree);
  assert.equal(manifest.repo.branch, 'main');
  assert.equal(manifest.repo.channel, defaultChannelForBranch('main'));
  assert.equal(manifest.repo.channel, 'stable');
  assert.equal(evidence.channel.basis, 'branch-default');
  assert.equal(manifest.candidate.version, '9.8.7');
  assert.equal(manifest.candidate.version, JSON.parse(readFileSync(join(repo.root, 'package.json'), 'utf8')).version);
  assert.equal(manifest.candidate.build, repo.commit.slice(0, 12));
  assert.equal(manifest.build.builtAt, null, 'no build happened, so no builtAt may be invented');

  // Source manifest: tracked regular files only, with actual sizes and hashes.
  const paths = manifest.source.files.map((file) => file.path);
  assert.ok(paths.includes('src/a.js'));
  assert.ok(paths.includes('src/b.txt'));
  assert.ok(paths.includes('docs/help/shall-help.v1.json'));
  assert.ok(paths.includes('package-lock.json'));
  assert.equal(paths.includes('src/untracked.js'), false, 'untracked source must be excluded');
  assert.equal(paths.includes('notes.tmp'), false, 'untracked scratch must be excluded');
  assert.equal(paths.includes('reports/generated.json'), false, 'reports/ has generated output excluded');
  assert.equal(paths.includes('node_modules/ignored-package/index.js'), false, 'node_modules/ is excluded');
  assert.equal(paths.some((path) => path.startsWith('.git/')), false);
  assert.equal(manifest.source.fileCount, manifest.source.files.length);
  assert.equal(manifest.source.totalBytes, manifest.source.files.reduce((sum, file) => sum + file.size, 0));
  for (const file of manifest.source.files) {
    const bytes = readFileSync(join(repo.root, ...file.path.split('/')));
    assert.equal(file.size, bytes.length, `${file.path} size`);
    assert.equal(file.sha256, sha256(bytes), `${file.path} sha256`);
  }
  assert.equal(evidence.sourceSelection.trackedOnly, true);
  assert.equal(evidence.sourceSelection.untrackedExcluded, true);
  assert.deepEqual(evidence.sourceSelection.excludedPrefixes, [...SOURCE_EXCLUDED_PREFIXES]);
  assert.equal(evidence.sourceSelection.excludedTrackedFileCounts.reports, 1);
  assert.equal(evidence.sourceSelection.excludedTrackedFileCounts.node_modules, 1);
  assert.equal(evidence.sourceSelection.includedFileCount, manifest.source.fileCount);
  assert.equal(evidence.sourceSelection.includedTotalBytes, manifest.source.totalBytes);

  // Dependencies are the declared workspace set resolved to lockfile versions.
  assert.deepEqual(manifest.dependencies.packages, [
    { name: 'left-pad', version: '1.3.0' },
    { name: 'right-pad', version: '1.0.0' },
  ]);
  assert.equal(manifest.dependencies.lock.path, 'package-lock.json');
  assert.equal(manifest.dependencies.lock.sha256, sha256(readFileSync(join(repo.root, 'package-lock.json'))));

  // All real migration bytes are hashed and the head is the highest ordinal.
  assert.deepEqual(manifest.schemaState.migrations.map((migration) => migration.id), ['0001_init', '0002_extra']);
  assert.deepEqual(manifest.schemaState.migrations.map((migration) => migration.ordinal), [1, 2]);
  assert.equal(manifest.schemaState.head, '0002_extra');
  for (const migration of manifest.schemaState.migrations) {
    const bytes = readFileSync(join(repo.root, 'packages/shall-store/migrations', `${migration.id}.sql`));
    assert.equal(migration.sha256, sha256(bytes));
  }

  // The help source digest is both the raw file hash and the canonical logical source hash.
  const helpBytes = readFileSync(join(repo.root, ...HELP_SOURCE_PATH.split('/')));
  assert.equal(evidence.helpSource.path, HELP_SOURCE_PATH);
  assert.equal(evidence.helpSource.bytes, helpBytes.length);
  assert.equal(evidence.helpSource.fileSha256, sha256(helpBytes));
  assert.equal(evidence.helpSource.sourceHash, helpSourceHash(JSON.parse(helpBytes.toString('utf8'))));
  assert.equal(evidence.helpSource.sourceHash, helpSourceHash(JSON.parse(REAL_HELP_SOURCE_BYTES.toString('utf8'))));
  assert.equal(evidence.helpSource.schema, 'shall.help.source.v1');

  // Effective flags are the actual v7ReadinessFlags() ids, all default-false.
  assert.deepEqual(Object.keys(manifest.effectiveFlags), [...READINESS_FLAG_IDS].sort());
  assert.equal(Object.values(manifest.effectiveFlags).every((value) => value === false), true);
  assert.equal(evidence.effectiveFlagsBasis.liveRuntimeObserved, false);

  // No artifact or signing overclaim: the gate must stay blocked and not release-ready.
  assert.deepEqual(manifest.artifacts, []);
  assert.deepEqual(manifest.signing, { mode: 'unknown', developerId: null, notarized: null, verified: null });
  assert.equal(manifest.releaseGate.status, 'blocked');
  assert.equal(validation.gateStatus, 'blocked');
  assert.equal(validation.releaseReady, false);
  assert.equal(validation.digestValid, true);
  assert.equal(validation.valid, false, 'missing required release facts are error findings');
  assert.equal(validation.manifestDigest, manifest.digest);
  assert.equal(validation.recomputedDigest, digestSourceToBuildManifest(manifest));
  assert.equal(manifest.digest, digestSourceToBuildManifest(manifest));
  assert.equal(evidence.summary.manifestDigest, manifest.digest);
  assert.equal(evidence.summary.digestValid, true);
  assert.equal(evidence.summary.releaseReady, false);
  assert.equal(evidence.summary.valid, false);
  assert.deepEqual(evidence.validation, validateSourceToBuildManifest(manifest));
  assert.equal(validation.valid === true && validation.releaseReady === true, false);

  const blockCodes = manifest.releaseGate.blocks.map((block) => block.code);
  for (const code of [
    'artifact_missing',
    'artifact_missing_for_platform',
    'build_timestamp_missing_or_invalid',
    'signing_state_unknown',
    'release_gate_blocked',
    'release_gate_unverified',
  ]) {
    assert.ok(blockCodes.includes(code), `expected block code ${code}`);
  }
  assert.deepEqual(manifest.releaseGates.filter((gate) => gate.status === 'passed').map((gate) => gate.id), [
    'r01-help-source-digest',
    'r01-source-manifest',
  ]);
  const gateById = new Map(manifest.releaseGates.map((gate) => [gate.id, gate]));
  assert.equal(gateById.get('r01-artifact-freeze').status, 'blocked');
  assert.equal(gateById.get('r01-build-freeze').status, 'blocked');
  assert.equal(gateById.get('r01-release-signing').status, 'unverified');
  assert.equal(gateById.get('r01-test-profile').status, 'unverified');
  assert.ok(gateById.get('r01-help-source-digest').evidence.includes(evidence.helpSource.fileSha256));
  assert.ok(gateById.get('r01-help-source-digest').evidence.includes(evidence.helpSource.sourceHash));
  assert.ok(gateById.get('r01-source-manifest').evidence.includes('reports/evidence/synthetic.json'));
  assert.deepEqual(evidence.limits, [...EVIDENCE_LIMITS]);
});

test('synthetic checkout: dirty tracked files and detached HEAD are refused, not misdescribed', (t) => {
  const repo = makeSyntheticRepo(t);
  writeFileSync(join(repo.root, 'src', 'a.js'), 'export const a = 2;\n');
  assert.throws(
    () => buildSourceManifestEvidence({ root: repo.root, now: NOW }),
    /tracked-tree-dirty/,
  );
  git(repo.root, ['checkout', '--', 'src/a.js']);
  // A helper that emits a drifted flag id must fail closed instead of
  // recording the shared catalog with invented values.
  writeFileSync(
    join(repo.root, 'apps', 'local-runtime', 'src', 'v7ReadinessWiring.js'),
    "export function syntheticBudgetFlag() {\n  return { id: 'SHALL_V7_BUDGET_ENFORCEMENT_DRIFT', value: false };\n}\n",
  );
  git(repo.root, ['add', '-A']);
  git(repo.root, ['commit', '-m', 'synthetic readiness flag drift']);
  assert.throws(
    () => buildSourceManifestEvidence({ root: repo.root, now: NOW }),
    /readiness-flags-drift/,
  );
  git(repo.root, ['checkout', '--detach', 'HEAD']);
  assert.throws(
    () => buildSourceManifestEvidence({ root: repo.root, now: NOW }),
    /detached-head/,
  );
});

test('synthetic checkout: deterministic except generatedAt/assembledAt and the digest that commits to it', (t) => {
  const repo = makeSyntheticRepo(t);
  const first = buildSourceManifestEvidence({ root: repo.root, now: NOW });
  const again = buildSourceManifestEvidence({ root: repo.root, now: NOW });
  assert.deepEqual(again, first, 'same checkout and same injected clock must be byte-equivalent evidence');

  const later = buildSourceManifestEvidence({ root: repo.root, now: LATER });
  assert.equal(first.generatedAt, NOW);
  assert.equal(later.generatedAt, LATER);
  assert.equal(later.manifest.assembledAt, LATER);
  assert.notEqual(later.manifest.digest, first.manifest.digest);
  assert.deepEqual(stripTimeAndDigest(later), stripTimeAndDigest(first));
});

test('CLI writes the evidence JSON atomically, reports the blocked summary, and is repeatable with a fixed clock', (t) => {
  const repo = makeSyntheticRepo(t);
  const outRelative = 'reports/evidence/synthetic-cli.json';
  const argumentsList = [
    SCRIPT,
    '--root', repo.root,
    '--out', outRelative,
    '--now', LATER,
    '--channel', 'development',
  ];
  const stdout = execFileSync(process.execPath, argumentsList, { cwd: REPO, encoding: 'utf8' });
  const summary = JSON.parse(stdout.trim());
  assert.equal(summary.evidence, outRelative);
  assert.equal(summary.gateStatus, 'blocked');
  assert.equal(summary.releaseReady, false);
  assert.equal(summary.digestValid, true);
  assert.ok(summary.blocks > 0);

  const outPath = join(repo.root, ...outRelative.split('/'));
  const written = readFileSync(outPath, 'utf8');
  const evidence = JSON.parse(written);
  assert.equal(written, `${JSON.stringify(evidence, null, 2)}\n`);
  assert.equal(evidence.schema, SOURCE_MANIFEST_EVIDENCE_SCHEMA);
  assert.equal(evidence.manifest.repo.channel, 'development');
  assert.equal(evidence.channel.value, 'development');
  assert.equal(evidence.channel.basis, 'explicit --channel');
  assert.equal(evidence.manifest.repo.commit, repo.commit);
  assert.equal(evidence.manifest.repo.tree, repo.tree);
  assert.equal(evidence.validation.releaseReady, false);
  assert.equal(evidence.validation.gateStatus, 'blocked');
  assert.equal(evidence.summary.digestValid, true);
  assert.equal(evidence.manifest.source.files.some((file) => file.path.startsWith('reports/')), false);

  execFileSync(process.execPath, argumentsList, { cwd: REPO, encoding: 'utf8' });
  assert.equal(readFileSync(outPath, 'utf8'), written, 'a rerun with the same clock is byte-identical');
});

test('script source has no network path and its only subprocess is git', () => {
  const source = readFileSync(SCRIPT, 'utf8');
  assert.equal(/from ['"]node:(?:http|https|net|tls|dgram|dns)['"]/.test(source), false);
  assert.equal(/\bfetch\s*\(/.test(source), false);
  assert.equal(/\b(?:execSync|spawnSync|spawn)\s*\(/.test(source), false);
  const execCalls = [...source.matchAll(/execFileSync\s*\(/g)].length;
  const gitCalls = [...source.matchAll(/execFileSync\('git'/g)].length;
  assert.ok(execCalls >= 1);
  assert.equal(execCalls, gitCalls, 'every execFileSync call must be the git helper');
  assert.ok(source.includes("['--version']"), 'git version is read from the actual git binary');
  assert.equal(source.includes("node:child_process"), true);
});

test('committed real evidence: digest verifies, source manifest re-hashes to the current tracked tree, and the gate is honestly blocked', () => {
  assert.ok(existsSync(REAL_EVIDENCE_PATH), `missing ${DEFAULT_EVIDENCE_PATH}; generate it with scripts/build-source-manifest-evidence.mjs`);
  const raw = readFileSync(REAL_EVIDENCE_PATH, 'utf8');
  const evidence = JSON.parse(raw);
  const { manifest, validation } = evidence;

  assert.equal(raw, `${JSON.stringify(evidence, null, 2)}\n`);
  assert.equal(evidence.schema, SOURCE_MANIFEST_EVIDENCE_SCHEMA);
  assert.equal(evidence.kind, 'v10-r01-real-source-manifest');
  assert.equal(evidence.task, SOURCE_MANIFEST_EVIDENCE_TASK);
  assert.equal(evidence.generatedAt, manifest.assembledAt);
  assert.equal(manifest.schema, SOURCE_TO_BUILD_MANIFEST_SCHEMA);

  // Pure validator object, canonical digest and blocking findings are all rechecked here.
  const revalidated = validateSourceToBuildManifest(manifest);
  assert.deepEqual(evidence.validation, revalidated);
  assert.equal(revalidated.digestValid, true);
  assert.equal(revalidated.manifestDigest, manifest.digest);
  assert.equal(revalidated.recomputedDigest, digestSourceToBuildManifest(manifest));
  assert.equal(manifest.digest, digestSourceToBuildManifest(manifest));
  assert.equal(evidence.summary.manifestDigest, manifest.digest);
  assert.equal(evidence.summary.recomputedDigest, revalidated.recomputedDigest);
  assert.equal(evidence.summary.digestValid, true);
  assert.equal(revalidated.releaseReady, false);
  assert.equal(evidence.summary.releaseReady, false);
  assert.equal(evidence.summary.valid, false);
  assert.equal(revalidated.gateStatus, 'blocked');
  assert.equal(manifest.releaseGate.status, 'blocked');
  assert.equal(manifest.releaseGate.status === 'ready' || revalidated.releaseReady === true, false);

  const blockCodes = manifest.releaseGate.blocks.map((block) => block.code);
  for (const code of [
    'artifact_missing',
    'artifact_missing_for_platform',
    'build_timestamp_missing_or_invalid',
    'signing_state_unknown',
  ]) {
    assert.ok(blockCodes.includes(code), `real evidence must keep ${code} as a block`);
  }
  assert.deepEqual(manifest.releaseGates.filter((gate) => gate.status === 'passed').map((gate) => gate.id), [
    'r01-help-source-digest',
    'r01-source-manifest',
  ]);
  assert.ok(manifest.releaseGates.some((gate) => gate.status === 'blocked'));
  assert.ok(manifest.releaseGates.some((gate) => gate.status === 'unverified'));

  // No artifact, no signature upgrade, no build timestamp invented.
  assert.deepEqual(manifest.artifacts, []);
  assert.deepEqual(manifest.signing, { mode: 'unknown', developerId: null, notarized: null, verified: null });
  assert.equal(manifest.build.builtAt, null);
  assert.equal(manifest.effectiveFlags !== null && Object.values(manifest.effectiveFlags).every((value) => value === false), true);
  assert.deepEqual(Object.keys(manifest.effectiveFlags), [...READINESS_FLAG_IDS].sort());
  assert.equal(evidence.effectiveFlagsBasis.liveRuntimeObserved, false);

  // Package version is the real 0.1.0 and matches package.json.
  const packageJson = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8'));
  assert.equal(manifest.candidate.version, '0.1.0');
  assert.equal(manifest.candidate.version, packageJson.version);

  // The recorded source snapshot commit exists, its tree matches, and it is an
  // ancestor of the final branch tip (the evidence report commit adds only a
  // reports/ file that is excluded from the source manifest).
  assert.equal(git(REPO, ['cat-file', '-t', manifest.repo.commit]), 'commit');
  assert.equal(git(REPO, ['rev-parse', `${manifest.repo.commit}^{tree}`]), manifest.repo.tree);
  let isAncestor = true;
  try {
    execFileSync('git', ['-C', REPO, 'merge-base', '--is-ancestor', manifest.repo.commit, 'HEAD'], { stdio: 'ignore' });
  } catch {
    isAncestor = false;
  }
  assert.equal(isAncestor, true, 'recorded source commit must be HEAD or an ancestor of HEAD');
  const currentBranch = git(REPO, ['branch', '--show-current']);
  // The evidence records the branch it was generated on. Evidence generated
  // on a topic branch stays valid after that commit is merged into main, so
  // only main-generated evidence is compared to the current main checkout.
  assert.match(manifest.repo.branch, /^\S+$/);
  if (manifest.repo.branch === 'main' || manifest.repo.branch === 'master') {
    assert.equal(currentBranch, manifest.repo.branch, 'main-generated evidence must be checked on that main branch');
  }

  // A fresh build at the current tip must reproduce every recorded source
  // hash and all non-commit-specific facts. The source snapshot commit/tree
  // differ only because the report itself was committed after the snapshot.
  const fresh = buildSourceManifestEvidence({
    root: REPO,
    now: manifest.assembledAt,
    channel: manifest.repo.channel,
    evidenceReference: DEFAULT_EVIDENCE_PATH,
  });
  // Source-controlled facts must reproduce byte-for-byte on every host.
  for (const key of [
    'source',
    'dependencies',
    'schemaState',
    'testProfile',
    'effectiveFlags',
    'artifacts',
    'signing',
    'releaseGates',
  ]) {
    assert.deepEqual(fresh.manifest[key], manifest[key], `real evidence ${key} must match the current checkout`);
  }
  // Runtime, toolchain, platform, hardware and build-environment facts are
  // provenance of the generating host, not source-controlled facts. A local
  // rebuild on the same host must match them exactly. A fresh rebuild on a
  // different CI host must instead describe that current host accurately;
  // comparing macOS Node 24.15 evidence to a Linux Node 24.24 runner was a
  // false cross-host equality requirement.
  const hostKeys = ['runtime', 'toolchain', 'platforms', 'hardware', 'buildEnvironment'];
  const sameHostBuild = hostKeys.every((key) => isDeepStrictEqual(fresh.manifest[key], manifest[key]));
  if (sameHostBuild) {
    for (const key of hostKeys) assert.deepEqual(fresh.manifest[key], manifest[key], `real evidence ${key} must match this host`);
  } else {
    assert.equal(fresh.manifest.runtime.node, process.version);
    assert.equal(fresh.manifest.runtime.v8, process.versions.v8);
    assert.equal(fresh.manifest.runtime.modules, process.versions.modules);
    assert.equal(fresh.manifest.toolchain.platform, process.platform);
    assert.equal(fresh.manifest.toolchain.arch, process.arch);
    assert.deepEqual(fresh.manifest.platforms, [{ os: process.platform, arch: process.arch, support: 'supported' }]);
    assert.equal(fresh.manifest.buildEnvironment.node, process.version);
    assert.equal(fresh.manifest.buildEnvironment.v8, process.versions.v8);
    assert.equal(fresh.manifest.buildEnvironment.platform, process.platform);
    assert.equal(fresh.manifest.buildEnvironment.arch, process.arch);
    assert.equal(typeof fresh.manifest.toolchain.os, 'string');
    assert.equal(fresh.manifest.toolchain.os.length > 0, true);
    assert.equal(typeof manifest.runtime.node, 'string');
    assert.match(manifest.runtime.node, /^v\d+\./);
    assert.match(manifest.toolchain.platform, /^(darwin|linux|win32)$/);
    assert.match(manifest.toolchain.arch, /^(x64|arm64)$/);
    assert.equal(Number.isInteger(manifest.hardware.cpuCount) && manifest.hardware.cpuCount > 0, true);
    assert.equal(Number.isFinite(manifest.hardware.memoryBytes) && manifest.hardware.memoryBytes > 0, true);
    assert.equal(manifest.buildEnvironment.platform, manifest.toolchain.platform);
  }
  assert.deepEqual(fresh.helpSource, evidence.helpSource);
  assert.deepEqual(fresh.summary.blockCodes, evidence.summary.blockCodes);
  assert.equal(fresh.manifest.source.fileCount, fresh.manifest.source.files.length);
  assert.equal(fresh.manifest.source.fileCount > 1000, true);
  assert.equal(fresh.manifest.source.totalBytes, fresh.manifest.source.files.reduce((sum, file) => sum + file.size, 0));
  assert.equal(fresh.manifest.source.files.some((file) => file.path.startsWith('reports/')), false);
  assert.equal(fresh.manifest.source.files.some((file) => file.path.split('/').includes('node_modules')), false);
  assert.equal(fresh.manifest.source.files.some((file) => file.path.startsWith('.git/')), false);

  // The real help source digest: raw file hash and canonical logical source hash.
  const helpBytes = readFileSync(join(REPO, ...HELP_SOURCE_PATH.split('/')));
  assert.equal(evidence.helpSource.path, HELP_SOURCE_PATH);
  assert.equal(evidence.helpSource.bytes, helpBytes.length);
  assert.equal(evidence.helpSource.fileSha256, sha256(helpBytes));
  assert.equal(evidence.helpSource.sourceHash, helpSourceHash(JSON.parse(helpBytes.toString('utf8'))));
  assert.equal(evidence.helpSource.fileSha256, fresh.helpSource.fileSha256);
  assert.equal(evidence.helpSource.sourceHash, fresh.helpSource.sourceHash);

  // Records why gitlinks (the vendor/cezar submodule) are not hashed as files.
  if (existsSync(join(REPO, 'vendor', 'cezar'))) {
    assert.ok(evidence.sourceSelection.skippedNonRegular.some((entry) => entry.path === 'vendor/cezar' && entry.reason === 'gitlink'));
  }
});
