// w858 — named r246 distributed CI suite spec (11 pure files, data-only) plus
// replay of the committed r246 Device B evidence. No clock/fetch/SSH is used by
// these tests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { validateLocalCIEvidence } from '../src/localCIEvidenceGate.js';
import {
  loadDistributedCISuite,
  parseShasumOutput,
  parseTapSummary,
  resolveDistributedCISuite,
  sha256Hex,
} from '../../../scripts/local/distributed-ci-runner.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../../..');
const EVIDENCE = path.join(ROOT, 'reports/evidence/device-b-distributed-ci-r246');
const COMMIT = '46de42677b59ab8e77d72ab3b9bf4009319731c5';
const TREE = '40eefdbd50ef861d37cd89e17b103c623a6f1d90';
const SUITE_NAME = 'device-b-expanded-pure-suite-r246';
const SUITE_ID = 'distributed-ci-expanded-pure-suite-r246';
const SUITE_SHA256 = '0a40ae3e8e8525129c6298ac8274103c15544252acadd517b03201b31f44fa17';
const EVIDENCE_DIGEST = 'sha256:fcec06c289c7502de1fee50549c59507ccaf51f09ce596f7099488b328a53cba';
const LOG_DIGEST = 'sha256:2c9dd31bca103f40d770727b36220fbc352ee2952351ef95376f606068175273';
const FILES = [
  'packages/shall-product/test/worktreeOwnershipPlanner.test.js',
  'packages/shall-product/test/mergeTrainMissionView.test.js',
  'packages/shall-product/test/contextCompressionPlanner.test.js',
  'packages/shall-product/test/ciCachePolicy.test.js',
  'packages/shall-product/test/changeImpactPlanner.test.js',
  'packages/shall-product/test/ciWorkloadPlacement.test.js',
  'packages/shall-product/test/localModelConcurrencyPolicy.test.js',
  'packages/shall-product/test/budgetForecast.test.js',
  'packages/shall-product/test/localModelWorkerBroker.test.js',
  'packages/shall-product/test/localModelPoolController.test.js',
  'packages/shall-product/test/localModelQualityLedger.test.js',
];
const PER_FILE_TESTS = [85, 31, 52, 106, 50, 61, 69, 72, 77, 71, 60];

test('the r246 named suite resolves to eleven pure files and its own suiteId', () => {
  const suite = loadDistributedCISuite(SUITE_NAME);
  assert.equal(suite.suiteId, SUITE_ID);
  assert.deepEqual(suite.files, FILES);
  assert.equal(suite.files.length, 11);
  assert.match(suite.sha256, /^sha256:[0-9a-f]{64}$/);
  assert.equal(suite.sha256, `sha256:${sha256Hex(fs.readFileSync(suite.path))}`);
  assert.equal(suite.sha256, `sha256:${SUITE_SHA256}`);
  for (const rel of suite.files) {
    assert.equal(fs.existsSync(path.join(ROOT, rel)), true, `${rel} should exist in the checkout`);
  }
  const spec = JSON.parse(fs.readFileSync(suite.path, 'utf8'));
  assert.equal(spec.schema, 'w819.distributed-ci.suite.v1');
  assert.equal(spec.suiteId, SUITE_ID);
  assert.equal('command' in spec, false);
  assert.equal('shell' in spec, false);

  const resolved = resolveDistributedCISuite({ suite: SUITE_NAME });
  assert.equal(resolved.suiteName, SUITE_NAME);
  assert.equal(resolved.suiteId, SUITE_ID);
  assert.deepEqual(resolved.files, FILES);

  // The evidence copy must be the same suite spec that was loaded.
  const copied = fs.readFileSync(path.join(EVIDENCE, 'suite-spec.json'));
  assert.equal(Buffer.compare(copied, fs.readFileSync(suite.path)), 0);
  assert.deepEqual(JSON.parse(copied.toString('utf8')).files, FILES);
  assert.equal(PER_FILE_TESTS.reduce((a, b) => a + b, 0), 734);
});

test('the committed r246 evidence is valid, commit/tree-bound, and reports the real 734-test Device B run', () => {
  const evidence = JSON.parse(fs.readFileSync(path.join(EVIDENCE, 'evidence-x86_64.json'), 'utf8'));
  const validation = validateLocalCIEvidence(evidence);
  assert.equal(validation.valid, true, JSON.stringify(validation.errors ?? validation));
  assert.equal(validation.digest, evidence.digest);
  assert.equal(evidence.digest, EVIDENCE_DIGEST);
  assert.equal(evidence.schema, 'shall.localCI.evidence.v1');
  assert.equal(evidence.commitSha, COMMIT);
  assert.equal(evidence.treeHash, TREE);
  assert.equal(evidence.architecture, 'x86_64');
  assert.equal(evidence.deviceId, 'vanthor-intel-worker');
  assert.equal(evidence.suiteId, SUITE_ID);
  assert.deepEqual(evidence.outcomes, { pass: 3, fail: 0, skip: 0 });
  assert.equal(evidence.checks.length, 3);
  for (const check of evidence.checks) {
    assert.equal(check.status, 'pass');
    assert.ok(check.message.length <= 500);
  }
  const testCheck = evidence.checks.find((check) => check.category === 'test');
  assert.equal(testCheck.id, 'distributed-ci-expanded-pure-suite-r246-unit');
  assert.match(testCheck.message, /tests 734; pass 734; fail 0; skipped 0; cancelled 0/);
  assert.match(testCheck.message, /duration_ms 473\.183415/);

  const result = JSON.parse(fs.readFileSync(path.join(EVIDENCE, 'raw/result.json'), 'utf8'));
  const stdout = fs.readFileSync(path.join(EVIDENCE, 'raw/stdout.tap'), 'utf8');
  const summary = parseTapSummary(stdout);
  assert.deepEqual(summary, result.summary);
  assert.equal(result.commit, COMMIT);
  assert.equal(result.sourceCommitMatches, true);
  assert.equal(result.exitCode, 0);
  assert.equal(summary.tests, 734);
  assert.equal(summary.pass, 734);
  assert.equal(summary.fail, 0);
  assert.equal(summary.skipped, 0);
  assert.equal(summary.cancelled, 0);
  assert.equal(result.device.arch, 'x64');

  const combined = fs.readFileSync(path.join(EVIDENCE, 'raw/combined.log'));
  const stdoutBytes = fs.readFileSync(path.join(EVIDENCE, 'raw/stdout.tap'));
  const stderrBytes = fs.readFileSync(path.join(EVIDENCE, 'raw/stderr.txt'));
  assert.equal(Buffer.compare(combined, Buffer.concat([stdoutBytes, Buffer.from('\n'), stderrBytes])), 0);
  assert.equal(evidence.logDigest, LOG_DIGEST);
  assert.equal(evidence.logDigest, `sha256:${sha256Hex(combined)}`);
  assert.equal(evidence.artifactHashes['raw/stdout.tap'], `sha256:${sha256Hex(stdoutBytes)}`);
  assert.equal(evidence.artifactHashes['raw/stderr.txt'], `sha256:${sha256Hex(stderrBytes)}`);
  assert.ok(evidence.artifactHashes['suite-spec.json']);
  assert.equal(Object.keys(evidence.artifactHashes).length, 35);
  assert.equal(Object.keys(evidence.artifactHashes).filter((key) => key.startsWith('suite/')).length, 11);
  assert.equal(evidence.artifactHashes['suite/packages/shall-product/test/localModelQualityLedger.test.js'],
    `sha256:${sha256Hex(fs.readFileSync(path.join(ROOT, 'packages/shall-product/test/localModelQualityLedger.test.js')))}`);

  const suiteSpec = JSON.parse(fs.readFileSync(path.join(EVIDENCE, 'suite-spec.json'), 'utf8'));
  assert.equal(suiteSpec.suiteId, SUITE_ID);
  assert.deepEqual(suiteSpec.files, FILES);
  const runSummary = JSON.parse(fs.readFileSync(path.join(EVIDENCE, 'run-summary.json'), 'utf8'));
  assert.equal(runSummary.commitSha, COMMIT);
  assert.equal(runSummary.treeHash, TREE);
  assert.equal(runSummary.suiteId, SUITE_ID);
  assert.equal(runSummary.suiteName, SUITE_NAME);
  assert.deepEqual(runSummary.files, FILES);
  assert.deepEqual(runSummary.driver, { starts: 1, adoptedExisting: false });
  assert.equal(runSummary.result.exitCode, 0);
  assert.equal(runSummary.result.summary.tests, 734);
  assert.equal(runSummary.result.summary.pass, 734);
  assert.equal(runSummary.placement.decision, 'placed');
  assert.equal(runSummary.placement.deviceId, 'device-b-intel');
  assert.equal(runSummary.placement.reasonCode, 'placed');

  const sourceSync = JSON.parse(fs.readFileSync(path.join(EVIDENCE, 'source/source-sync.json'), 'utf8'));
  assert.equal(sourceSync.bundle.kind, 'incremental');
  assert.equal(sourceSync.bundle.prerequisiteSha, '684b53b12d84bd81d3d66a9d62b3112400ffe52f');
  assert.equal(sourceSync.bundle.prerequisiteDistance, 13);
  assert.equal(sourceSync.created, true);
  assert.equal(sourceSync.reused, false);
  assert.equal(sourceSync.verify.ok, true);
  assert.deepEqual(sourceSync.verify.worktreeStatus, ['?? SOURCE_COMMIT']);
  for (const ok of Object.values(sourceSync.verify.matches)) assert.equal(ok, true);
  const postVerify = JSON.parse(fs.readFileSync(path.join(EVIDENCE, 'source/post-run-verify.json'), 'utf8'));
  assert.equal(postVerify.ok, true);
  assert.equal(postVerify.head, COMMIT);
  assert.equal(postVerify.tree, TREE);
});

test('the r246 idempotent rerun record shows 0 starts and byte-identical raw logs', () => {
  const idem = JSON.parse(fs.readFileSync(path.join(EVIDENCE, 'verification/idempotent-rerun.json'), 'utf8'));
  assert.equal(idem.jobId, 'w858-distributed-ci-46de4267-r246');
  assert.equal(idem.commitSha, COMMIT);
  assert.equal(idem.treeHash, TREE);
  assert.equal(idem.driver.starts, 0);
  assert.equal(idem.driver.adoptedExisting, true);
  assert.equal(idem.driver.firstRunStarts, 1);
  assert.equal(idem.driver.firstRunAdoptedExisting, false);
  assert.equal(idem.resultTimestampsEqualFirstRun, true);
  assert.equal(idem.remoteAttemptsAfterRerun.lines, 2);
  assert.equal(idem.remoteAttemptsAfterRerun.unchanged, true);
  assert.equal(idem.sourceReuse.reused, true);
  assert.equal(idem.sourceReuse.created, false);
  assert.equal(idem.sourceReuse.bundleCreatedOnRerun, false);
  for (const entry of Object.values(idem.rawLogIdentity)) {
    assert.equal(entry.identical, true);
    assert.equal(entry.canonicalSha256, entry.rerunSha256);
  }
  assert.equal(Object.keys(idem.rawLogIdentity).length, 7);
  assert.equal(idem.result.tests, 734);
  assert.equal(idem.result.pass, 734);
  assert.equal(idem.result.fail, 0);
  assert.equal(idem.canonicalEvidenceDigest, EVIDENCE_DIGEST);
  assert.match(idem.rerunEvidenceDigest, /^sha256:[0-9a-f]{64}$/);
  assert.notEqual(idem.rerunEvidenceDigest, idem.canonicalEvidenceDigest);
});

test('SHA256SUMS covers every committed r246 evidence file (except itself) with matching sha256', () => {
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
  assert.equal(rels.length, 29);
  assert.ok(rels.includes('README.md'));
  assert.ok(rels.includes('verification/idempotent-rerun.json'));
});
