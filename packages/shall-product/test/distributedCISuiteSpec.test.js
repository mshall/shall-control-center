// w828 — named distributed CI suite specs (data-only, safe) + replay of the
// committed r237 Device B evidence. No clock/fetch/SSH is used by these tests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { validateLocalCIEvidence } from '../src/localCIEvidenceGate.js';
import {
  DISTRIBUTED_CI_SUITE_ID,
  DISTRIBUTED_CI_TEST_FILES,
  UsageError,
  loadDistributedCISuite,
  parseShasumOutput,
  parseTapSummary,
  resolveDistributedCISuite,
  sha256Hex,
  validateSuiteFiles,
} from '../../../scripts/local/distributed-ci-runner.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../../..');
const EVIDENCE = path.join(ROOT, 'reports/evidence/device-b-distributed-ci-r237');
const COMMIT = 'e3d06c629471899d19cf2804aa5cd6487b01ecf5';
const TREE = '4fddf5ba3615887526c20c24a9093817c01a3a2d';
const EXPANDED_SUITE_ID = 'distributed-ci-expanded-pure-suite';
const EXPANDED_FILES = [
  'packages/shall-product/test/worktreeOwnershipPlanner.test.js',
  'packages/shall-product/test/mergeTrainMissionView.test.js',
  'packages/shall-product/test/contextCompressionPlanner.test.js',
  'packages/shall-product/test/ciCachePolicy.test.js',
  'packages/shall-product/test/changeImpactPlanner.test.js',
  'packages/shall-product/test/ciWorkloadPlacement.test.js',
];

function withSuiteDir(specs, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'w828-suite-spec-'));
  try {
    for (const [name, value] of Object.entries(specs)) {
      fs.writeFileSync(path.join(dir, `${name}.json`), typeof value === 'string' ? value : JSON.stringify(value));
    }
    fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('the built-in default suite is preserved: same suiteId and the same four files', () => {
  assert.equal(DISTRIBUTED_CI_SUITE_ID, 'distributed-ci-pure-suite');
  assert.deepEqual([...DISTRIBUTED_CI_TEST_FILES], [
    'packages/shall-product/test/ciCachePolicy.test.js',
    'packages/shall-product/test/changeImpactPlanner.test.js',
    'packages/shall-product/test/contextCompressionPlanner.test.js',
    'packages/shall-product/test/ciWorkloadPlacement.test.js',
  ]);
  const defaults = resolveDistributedCISuite({});
  assert.equal(defaults.suiteName, null);
  assert.equal(defaults.suiteId, DISTRIBUTED_CI_SUITE_ID);
  assert.deepEqual(defaults.files, [...DISTRIBUTED_CI_TEST_FILES]);
});

test('the named expanded suite resolves to the six newer pure files and its own suiteId', () => {
  const suite = loadDistributedCISuite('device-b-expanded-pure-suite');
  assert.equal(suite.suiteId, EXPANDED_SUITE_ID);
  assert.deepEqual(suite.files, EXPANDED_FILES);
  assert.match(suite.sha256, /^sha256:[0-9a-f]{64}$/);
  const rawSpec = fs.readFileSync(suite.path);
  assert.equal(suite.sha256, `sha256:${sha256Hex(rawSpec)}`);
  for (const rel of suite.files) {
    assert.equal(fs.existsSync(path.join(ROOT, rel)), true, `${rel} should exist in the checkout`);
  }
  assert.ok(!suite.files.includes('packages/shall-product/test/distributedCIRunner.test.js'));

  const resolved = resolveDistributedCISuite({ suite: 'device-b-expanded-pure-suite' });
  assert.equal(resolved.suiteName, 'device-b-expanded-pure-suite');
  assert.equal(resolved.suiteId, EXPANDED_SUITE_ID);
  assert.deepEqual(resolved.files, EXPANDED_FILES);
});

test('unsafe suite names and unsafe/duplicate file lists fail closed before any remote use', () => {
  for (const bad of ['../x', 'a/b', 'a\\b', '', '..', 'UPPER', 'suite name', 'suite.json', 'x'.repeat(65)]) {
    assert.throws(() => loadDistributedCISuite(bad), UsageError, `expected UsageError for ${JSON.stringify(bad)}`);
  }
  assert.throws(() => resolveDistributedCISuite({ suite: 'device-b-expanded-pure-suite', files: 'a.test.js' }), UsageError);
  assert.throws(() => resolveDistributedCISuite({ suite: 'device-b-expanded-pure-suite', suiteId: 'x-suite' }), UsageError);
  assert.throws(() => resolveDistributedCISuite({ files: '../evil.test.js' }), UsageError);
  assert.throws(() => resolveDistributedCISuite({ files: '/etc/passwd.test.js' }), UsageError);
  assert.throws(() => resolveDistributedCISuite({ files: 'not-a-test.js' }), UsageError);
  assert.throws(() => resolveDistributedCISuite({ files: 'a.test.js,a.test.js' }), UsageError);
  assert.throws(() => validateSuiteFiles(Array.from({ length: 21 }, (_, i) => `x${i}.test.js`)), UsageError);
  assert.throws(() => validateSuiteFiles([]), UsageError);
});

test('malformed suite specs are rejected; a valid custom spec is data-only', () => {
  withSuiteDir({
    'bad-schema': { schema: 'nope', suiteId: 'custom-suite', files: ['a.test.js'] },
    'bad-id': { schema: 'w819.distributed-ci.suite.v1', suiteId: 'Bad Suite', files: ['a.test.js'] },
    'no-files': { schema: 'w819.distributed-ci.suite.v1', suiteId: 'custom-suite', files: [] },
    'not-array': { schema: 'w819.distributed-ci.suite.v1', suiteId: 'custom-suite', files: 'a.test.js' },
    'too-many': { schema: 'w819.distributed-ci.suite.v1', suiteId: 'custom-suite', files: Array.from({ length: 21 }, (_, i) => `x${i}.test.js`) },
    'traversal': { schema: 'w819.distributed-ci.suite.v1', suiteId: 'custom-suite', files: ['../evil.test.js'] },
    'abs-path': { schema: 'w819.distributed-ci.suite.v1', suiteId: 'custom-suite', files: ['/etc/passwd.test.js'] },
    'duplicate': { schema: 'w819.distributed-ci.suite.v1', suiteId: 'custom-suite', files: ['a.test.js', 'a.test.js'] },
    'invalid-json': '{not json',
    'valid-custom': {
      schema: 'w819.distributed-ci.suite.v1',
      suiteId: 'custom-suite',
      files: ['packages/x.test.js'],
      // Extra fields are ignored, never executed; the loader returns a fixed shape.
      command: 'touch /tmp/should-not-run',
      shell: true,
    },
  }, (dir) => {
    for (const bad of ['bad-schema', 'bad-id', 'no-files', 'not-array', 'too-many', 'traversal', 'abs-path', 'duplicate', 'invalid-json']) {
      assert.throws(() => loadDistributedCISuite(bad, { suitesDir: dir }), UsageError, `expected ${bad} to be rejected`);
    }
    assert.throws(() => loadDistributedCISuite('missing-suite', { suitesDir: dir }), UsageError);
    const good = loadDistributedCISuite('valid-custom', { suitesDir: dir });
    assert.equal(good.suiteId, 'custom-suite');
    assert.deepEqual(good.files, ['packages/x.test.js']);
    assert.deepEqual(Object.keys(good).sort(), ['description', 'files', 'name', 'path', 'sha256', 'suiteId']);
    assert.equal('command' in good, false);
    assert.equal('shell' in good, false);
  });
});

test('the committed r237 evidence is valid, commit/tree-bound, and reports the real 385-test Device B run', () => {
  const evidence = JSON.parse(fs.readFileSync(path.join(EVIDENCE, 'evidence-x86_64.json'), 'utf8'));
  const validation = validateLocalCIEvidence(evidence);
  assert.equal(validation.valid, true, JSON.stringify(validation.errors ?? validation));
  assert.equal(validation.digest, evidence.digest);
  assert.equal(evidence.schema, 'shall.localCI.evidence.v1');
  assert.equal(evidence.commitSha, COMMIT);
  assert.equal(evidence.treeHash, TREE);
  assert.equal(evidence.architecture, 'x86_64');
  assert.equal(evidence.deviceId, 'vanthor-intel-worker');
  assert.equal(evidence.suiteId, EXPANDED_SUITE_ID);
  assert.deepEqual(evidence.outcomes, { pass: 3, fail: 0, skip: 0 });
  assert.equal(evidence.checks.length, 3);
  for (const check of evidence.checks) {
    assert.equal(check.status, 'pass');
    assert.ok(check.message.length <= 500);
  }
  const testCheck = evidence.checks.find((check) => check.category === 'test');
  assert.match(testCheck.message, /tests 385; pass 385; fail 0; skipped 0; cancelled 0/);

  const result = JSON.parse(fs.readFileSync(path.join(EVIDENCE, 'raw/result.json'), 'utf8'));
  const stdout = fs.readFileSync(path.join(EVIDENCE, 'raw/stdout.tap'), 'utf8');
  const summary = parseTapSummary(stdout);
  assert.deepEqual(summary, result.summary);
  assert.equal(result.commit, COMMIT);
  assert.equal(result.sourceCommitMatches, true);
  assert.equal(result.exitCode, 0);
  assert.equal(summary.tests, 385);
  assert.equal(summary.pass, 385);
  assert.equal(summary.fail, 0);
  assert.equal(summary.skipped, 0);
  assert.equal(summary.cancelled, 0);
  assert.equal(result.device.arch, 'x64');

  const combined = fs.readFileSync(path.join(EVIDENCE, 'raw/combined.log'));
  assert.equal(evidence.logDigest, `sha256:${sha256Hex(combined)}`);
  assert.equal(evidence.artifactHashes['raw/stdout.tap'], `sha256:${sha256Hex(fs.readFileSync(path.join(EVIDENCE, 'raw/stdout.tap')))}`);
  assert.equal(evidence.artifactHashes['raw/stderr.txt'], `sha256:${sha256Hex(fs.readFileSync(path.join(EVIDENCE, 'raw/stderr.txt')))}`);
  assert.ok(evidence.artifactHashes['suite-spec.json']);

  const suiteSpec = JSON.parse(fs.readFileSync(path.join(EVIDENCE, 'suite-spec.json'), 'utf8'));
  assert.equal(suiteSpec.suiteId, EXPANDED_SUITE_ID);
  assert.deepEqual(suiteSpec.files, EXPANDED_FILES);
  const runSummary = JSON.parse(fs.readFileSync(path.join(EVIDENCE, 'run-summary.json'), 'utf8'));
  assert.equal(runSummary.commitSha, COMMIT);
  assert.equal(runSummary.treeHash, TREE);
  assert.equal(runSummary.suiteId, EXPANDED_SUITE_ID);
  assert.equal(runSummary.suiteName, 'device-b-expanded-pure-suite');
  assert.deepEqual(runSummary.files, EXPANDED_FILES);
});

test('SHA256SUMS covers every committed r237 evidence file (except itself) with matching sha256', () => {
  const sumsText = fs.readFileSync(path.join(EVIDENCE, 'SHA256SUMS.txt'), 'utf8');
  const listed = parseShasumOutput(sumsText);
  const files = [];
  const walk = (dir) => {
    for (const name of fs.readdirSync(dir).sort()) {
      const full = path.join(dir, name);
      if (fs.statSync(full).isDirectory()) walk(full);
      else files.push(full);
    }
  };
  walk(EVIDENCE);
  const rels = files.map((file) => path.relative(EVIDENCE, file).split(path.sep).join('/')).filter((rel) => rel !== 'SHA256SUMS.txt');
  assert.deepEqual(Object.keys(listed).sort(), rels.sort());
  for (const rel of rels) {
    assert.equal(listed[rel], sha256Hex(fs.readFileSync(path.join(EVIDENCE, rel))), rel);
  }
});
