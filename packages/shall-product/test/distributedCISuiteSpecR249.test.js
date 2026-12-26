// w871 — named r249 distributed CI suite spec (12 pure files, data-only) plus
// replay of the committed r249 Device B evidence. No clock/fetch/SSH is used by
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
const EVIDENCE = path.join(ROOT, 'reports/evidence/device-b-distributed-ci-r249');
const COMMIT = '4ce0e86d50a3b8c3c8ae279295007d140c31c6c3';
const TREE = '6ad8dc6e897895b7ec8407e4278bb389ccb87f3e';
const SUITE_NAME = 'device-b-expanded-pure-suite-r249';
const SUITE_ID = 'distributed-ci-expanded-pure-suite-r249';
const SUITE_SHA256 = '36c032c3b8708b8f23bc21b3554f259b016c6cffa6d03a9fb671dba321049623';
const EVIDENCE_DIGEST = 'sha256:388a73360edd4e47721c08ca573ba145fa6d77bbf8f5459cf1a623ca1088781a';
const LOG_DIGEST = 'sha256:d81883d0f0740d93394ed197fd84fd26c5566bbb5ebdac00b426ee6d39fdac7b';
const JOB_ID = 'w871-distributed-ci-4ce0e86d-r249';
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
  'packages/shall-product/test/localModelTaskRouter.test.js',
];
const PER_FILE_TESTS = [85, 31, 52, 106, 50, 61, 69, 72, 77, 71, 60, 76];

test('the r249 named suite resolves to twelve pure files and its own suiteId', () => {
  const suite = loadDistributedCISuite(SUITE_NAME);
  assert.equal(suite.suiteId, SUITE_ID);
  assert.deepEqual(suite.files, FILES);
  assert.equal(suite.files.length, 12);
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
  // The r249 suite is the r246 eleven plus localModelTaskRouter.
  assert.deepEqual(FILES.slice(0, 11), loadDistributedCISuite('device-b-expanded-pure-suite-r246').files);
  assert.equal(FILES[11], 'packages/shall-product/test/localModelTaskRouter.test.js');
  assert.equal(PER_FILE_TESTS.reduce((a, b) => a + b, 0), 810);
});

test('the committed r249 evidence is valid, commit/tree-bound, and reports the real 810-test Device B run', () => {
  const evidence = JSON.parse(fs.readFileSync(path.join(EVIDENCE, 'evidence-x86_64.json'), 'utf8'));
  const validation = validateLocalCIEvidence(evidence);
  assert.equal(validation.valid, true, JSON.stringify(validation.errors ?? validation));
  assert.equal(validation.digest, evidence.digest);
  assert.equal(validation.code, 'evidence/valid');
  assert.equal(evidence.digest, EVIDENCE_DIGEST);
  assert.equal(evidence.schema, 'shall.localCI.evidence.v1');
  assert.equal(evidence.commitSha, COMMIT);
  assert.equal(evidence.treeHash, TREE);
  assert.equal(evidence.baseSha, '974ae35d0ea7e9bad11ed9d934affa0dfcc42939');
  assert.equal(evidence.architecture, 'x86_64');
  assert.equal(evidence.deviceId, 'vanthor-intel-worker');
  assert.equal(evidence.suiteId, SUITE_ID);
  assert.equal(evidence.evidenceId, 'ev-4ce0e86d-x86_64-vanthor-intel-worker-distributed-ci-expanded-pure-suite-r249');
  assert.deepEqual(evidence.outcomes, { pass: 3, fail: 0, skip: 0 });
  assert.equal(evidence.checks.length, 3);
  for (const check of evidence.checks) {
    assert.equal(check.status, 'pass');
    assert.equal(check.mandatory, true);
    assert.ok(check.message.length <= 500);
  }
  const testCheck = evidence.checks.find((check) => check.category === 'test');
  assert.equal(testCheck.id, `${SUITE_ID}-unit`);
  assert.match(testCheck.message, /tests 810; pass 810; fail 0; skipped 0; cancelled 0/);
  assert.match(testCheck.message, /duration_ms 518\.487011/);
  assert.match(testCheck.message, /runner durationMs 633\.53/);
  assert.match(testCheck.message, /exit 0; timedOut false; failureReasons \[\]/);
  const sourceCheck = evidence.checks.find((check) => check.category === 'security');
  assert.match(sourceCheck.message, /12 suite files sha256 equal local git blobs/);
  assert.match(sourceCheck.message, /sha256:49a5389d315f50dad5b019e6be03acde7f499e5d0d4074b2e652374d989101dd/);
  const archCheck = evidence.checks.find((check) => check.category === 'architecture');
  assert.match(archCheck.message, /hostname Mohameds-MBP/);
  assert.match(archCheck.message, /node v24\.15\.0/);

  const result = JSON.parse(fs.readFileSync(path.join(EVIDENCE, 'raw/result.json'), 'utf8'));
  const stdout = fs.readFileSync(path.join(EVIDENCE, 'raw/stdout.tap'), 'utf8');
  const summary = parseTapSummary(stdout);
  assert.deepEqual(summary, result.summary);
  assert.equal(result.jobId, JOB_ID);
  assert.equal(result.commit, COMMIT);
  assert.equal(result.sourceCommitObserved, COMMIT);
  assert.equal(result.sourceCommitMatches, true);
  assert.equal(result.status, 'completed');
  assert.equal(result.exitCode, 0);
  assert.equal(result.timedOut, false);
  assert.equal(result.attempt, 1);
  assert.equal(result.startedAt, '2026-12-26T10:45:46.964Z');
  assert.equal(result.finishedAt, '2026-12-26T10:45:47.598Z');
  assert.equal(result.durationMs, 633.53);
  assert.deepEqual(result.failureReasons, []);
  assert.equal(summary.tests, 810);
  assert.equal(summary.pass, 810);
  assert.equal(summary.fail, 0);
  assert.equal(summary.skipped, 0);
  assert.equal(summary.cancelled, 0);
  assert.equal(summary.todo, 0);
  assert.equal(summary.durationMs, 518.487011);
  assert.equal(summary.passed, true);
  assert.equal(result.device.arch, 'x64');
  assert.equal(result.device.hostname, 'Mohameds-MBP');
  assert.equal(result.device.nodeVersion, 'v24.15.0');

  const combined = fs.readFileSync(path.join(EVIDENCE, 'raw/combined.log'));
  const stdoutBytes = fs.readFileSync(path.join(EVIDENCE, 'raw/stdout.tap'));
  const stderrBytes = fs.readFileSync(path.join(EVIDENCE, 'raw/stderr.txt'));
  assert.equal(stderrBytes.length, 0);
  assert.equal(stdoutBytes.length, 169856);
  assert.equal(combined.length, 169857);
  assert.equal(Buffer.compare(combined, Buffer.concat([stdoutBytes, Buffer.from('\n'), stderrBytes])), 0);
  assert.equal(evidence.logDigest, LOG_DIGEST);
  assert.equal(evidence.logDigest, `sha256:${sha256Hex(combined)}`);
  assert.equal(result.logDigests.combinedSha256, LOG_DIGEST.slice('sha256:'.length));
  assert.equal(result.logDigests.stdoutSha256, sha256Hex(stdoutBytes));
  assert.equal(result.logDigests.stderrSha256, sha256Hex(stderrBytes));
  assert.equal(evidence.artifactHashes['raw/stdout.tap'], `sha256:${sha256Hex(stdoutBytes)}`);
  assert.equal(evidence.artifactHashes['raw/stderr.txt'], `sha256:${sha256Hex(stderrBytes)}`);
  assert.equal(evidence.artifactHashes['raw/combined.log'], `sha256:${sha256Hex(combined)}`);
  assert.ok(evidence.artifactHashes['suite-spec.json']);
  assert.equal(Object.keys(evidence.artifactHashes).length, 36);
  assert.equal(Object.keys(evidence.artifactHashes).filter((key) => key.startsWith('suite/')).length, 12);
  for (const rel of FILES) {
    assert.equal(evidence.artifactHashes[`suite/${rel}`],
      `sha256:${sha256Hex(fs.readFileSync(path.join(ROOT, rel)))}`, rel);
  }

  const suiteSpec = JSON.parse(fs.readFileSync(path.join(EVIDENCE, 'suite-spec.json'), 'utf8'));
  assert.equal(suiteSpec.suiteId, SUITE_ID);
  assert.deepEqual(suiteSpec.files, FILES);
  const runSummary = JSON.parse(fs.readFileSync(path.join(EVIDENCE, 'run-summary.json'), 'utf8'));
  assert.equal(runSummary.status, 'completed');
  assert.equal(runSummary.jobId, JOB_ID);
  assert.equal(runSummary.commitSha, COMMIT);
  assert.equal(runSummary.treeHash, TREE);
  assert.equal(runSummary.baseSha, '974ae35d0ea7e9bad11ed9d934affa0dfcc42939');
  assert.equal(runSummary.branch, 'swarm/device-b-distributed-ci-r249');
  assert.equal(runSummary.suiteId, SUITE_ID);
  assert.equal(runSummary.suiteName, SUITE_NAME);
  assert.equal(runSummary.suiteSpecSha256, `sha256:${SUITE_SHA256}`);
  assert.deepEqual(runSummary.files, FILES);
  assert.deepEqual(runSummary.driver, { starts: 1, adoptedExisting: false });
  assert.equal(runSummary.result.exitCode, 0);
  assert.equal(runSummary.result.timedOut, false);
  assert.equal(runSummary.result.summary.tests, 810);
  assert.equal(runSummary.result.summary.pass, 810);
  assert.equal(runSummary.result.summary.fail, 0);
  assert.equal(runSummary.result.summary.skipped, 0);
  assert.equal(runSummary.result.summary.durationMs, 518.487011);
  assert.equal(runSummary.result.durationMs, 633.53);
  assert.equal(runSummary.result.sourceCommitMatches, true);
  assert.equal(runSummary.remote.worktreeCreated, true);
  assert.equal(runSummary.remote.worktreeReused, false);
  assert.equal(runSummary.remote.hostname, 'Mohameds-MBP');
  assert.equal(runSummary.remote.arch, 'x64');
  assert.equal(runSummary.remote.runnerSha256, '94ede4b287c67b187033a296b3901e85dd5a670c068005647b06b25e3778845f');
  assert.equal(runSummary.remote.manifestDigest, 'sha256:49a5389d315f50dad5b019e6be03acde7f499e5d0d4074b2e652374d989101dd');
  assert.equal(runSummary.placement.decision, 'placed');
  assert.equal(runSummary.placement.deviceId, 'device-b-intel');
  assert.equal(runSummary.placement.reasonCode, 'placed');
  assert.equal(runSummary.placement.fingerprint, 'w819-ci:ea5b1ae8b6d6976afb9bedad874947b87fe1e5a80c87115f4aed5e602abb7db9');

  const decision = JSON.parse(fs.readFileSync(path.join(EVIDENCE, 'placement/decision.json'), 'utf8'));
  assert.equal(decision.deviceId, 'device-b-intel');
  assert.equal(decision.reasonCode, 'placed');
  const considered = Object.fromEntries(decision.consideredDevices.map((entry) => [entry.deviceId, entry]));
  assert.equal(considered['device-b-intel'].eligible, true);
  assert.deepEqual(considered['device-b-intel'].blockers, []);
  assert.equal(considered['device-a-m5'].eligible, false);
  assert.deepEqual(considered['device-a-m5'].blockers.map((blocker) => blocker.code), [
    'defer_unknown_telemetry',
    'defer_unknown_telemetry',
    'defer_unknown_telemetry',
    'defer_architecture_mismatch',
    'defer_kiorly_priority',
    'defer_ci_capacity',
  ]);

  const sourceSync = JSON.parse(fs.readFileSync(path.join(EVIDENCE, 'source/source-sync.json'), 'utf8'));
  assert.equal(sourceSync.commitSha, COMMIT);
  assert.equal(sourceSync.treeHash, TREE);
  assert.equal(sourceSync.bundle.kind, 'incremental');
  assert.equal(sourceSync.bundle.prerequisiteSha, '2104731190df27498564d02f44b447a86c88e771');
  assert.equal(sourceSync.bundle.prerequisiteDistance, 11);
  assert.equal(sourceSync.bundle.bytes, 1239547);
  assert.equal(sourceSync.bundle.sha256, 'bc44f74605d3c7b95ab441fac3ec84ec0d122c1d82544d7fbac32b71a0d4967b');
  assert.equal(sourceSync.bundle.upload.uploaded, true);
  assert.equal(sourceSync.fetch.ok, true);
  assert.equal(sourceSync.fetch.fallbackFull, false);
  assert.equal(sourceSync.created, true);
  assert.equal(sourceSync.reused, false);
  assert.equal(sourceSync.worktreePath, `/Users/shall/vanthor/work/vanthor-${COMMIT}`);
  assert.equal(sourceSync.snapshotRef, `refs/vanthor-ci/${COMMIT}`);
  assert.equal(sourceSync.verify.ok, true);
  assert.equal(sourceSync.verify.head, COMMIT);
  assert.equal(sourceSync.verify.tree, TREE);
  assert.equal(sourceSync.verify.sourceCommit, COMMIT);
  assert.deepEqual(sourceSync.verify.worktreeStatus, ['?? SOURCE_COMMIT']);
  for (const ok of Object.values(sourceSync.verify.matches)) assert.equal(ok, true);
  const postVerify = JSON.parse(fs.readFileSync(path.join(EVIDENCE, 'source/post-run-verify.json'), 'utf8'));
  assert.equal(postVerify.ok, true);
  assert.equal(postVerify.head, COMMIT);
  assert.equal(postVerify.tree, TREE);
  assert.deepEqual(postVerify.worktreeStatus, ['?? SOURCE_COMMIT']);
  for (const ok of Object.values(postVerify.matches)) assert.equal(ok, true);

  const output = JSON.parse(fs.readFileSync(path.join(EVIDENCE, 'evidence-validation.json'), 'utf8'));
  assert.equal(output.valid, true);
  assert.equal(output.code, 'evidence/valid');
  assert.equal(output.digest, EVIDENCE_DIGEST);
});

test('the r249 idempotent rerun record shows 0 starts and byte-identical raw logs', () => {
  const idem = JSON.parse(fs.readFileSync(path.join(EVIDENCE, 'verification/idempotent-rerun.json'), 'utf8'));
  assert.equal(idem.schema, 'w851.distributed-ci.idempotency-check.v1');
  assert.equal(idem.jobId, JOB_ID);
  assert.equal(idem.commitSha, COMMIT);
  assert.equal(idem.treeHash, TREE);
  assert.equal(idem.throwawayEvidenceDir, '/tmp/w871-idem-evidence-r249');
  assert.equal(idem.driver.starts, 0);
  assert.equal(idem.driver.adoptedExisting, true);
  assert.equal(idem.driver.firstRunStarts, 1);
  assert.equal(idem.driver.firstRunAdoptedExisting, false);
  assert.equal(idem.events.length, 1);
  assert.equal(idem.events[0].kind, 'terminal');
  assert.equal(idem.events[0].state, 'completed');
  assert.equal(idem.events[0].attempt, 1);
  assert.equal(idem.resultTimestampsEqualFirstRun, true);
  assert.equal(idem.result.status, 'completed');
  assert.equal(idem.result.exitCode, 0);
  assert.equal(idem.result.startedAt, '2026-12-26T10:45:46.964Z');
  assert.equal(idem.result.finishedAt, '2026-12-26T10:45:47.598Z');
  assert.equal(idem.result.durationMs, 633.53);
  assert.equal(idem.result.attempt, 1);
  assert.equal(idem.result.tests, 810);
  assert.equal(idem.result.pass, 810);
  assert.equal(idem.result.fail, 0);
  assert.equal(idem.result.skipped, 0);
  assert.equal(idem.result.tapDurationMs, 518.487011);
  assert.equal(idem.remoteAttemptsAfterRerun.lines, 2);
  assert.equal(idem.remoteAttemptsAfterRerun.unchanged, true);
  assert.deepEqual(idem.remoteAttemptsAfterRerun.events.map((event) => event.event), ['started', 'finished']);
  assert.equal(idem.remoteAttemptsAfterRerun.events[0].attempt, 1);
  assert.equal(idem.remoteAttemptsAfterRerun.events[0].pid, 95658);
  assert.equal(idem.remoteAttemptsAfterRerun.events[1].state, 'completed');
  assert.equal(idem.remoteAttemptsAfterRerun.events[1].exitCode, 0);
  assert.equal(idem.sourceReuse.reused, true);
  assert.equal(idem.sourceReuse.created, false);
  assert.equal(idem.sourceReuse.bundleCreatedOnRerun, false);
  for (const entry of Object.values(idem.rawLogIdentity)) {
    assert.equal(entry.identical, true);
    assert.equal(entry.canonicalSha256, entry.rerunSha256);
  }
  assert.equal(Object.keys(idem.rawLogIdentity).length, 7);
  for (const rel of ['raw/stdout.tap', 'raw/stderr.txt', 'raw/combined.log', 'raw/result.json',
    'raw/request.json', 'raw/marker.json', 'raw/attempts.ndjson']) {
    assert.ok(idem.rawLogIdentity[rel], rel);
    assert.equal(idem.rawLogIdentity[rel].canonicalSha256,
      sha256Hex(fs.readFileSync(path.join(EVIDENCE, rel))), rel);
  }
  assert.equal(idem.canonicalResultIdenticalToRerun, true);
  assert.equal(idem.canonicalEvidenceValid, true);
  assert.equal(idem.rerunEvidenceValid, true);
  assert.equal(idem.canonicalEvidenceDigest, EVIDENCE_DIGEST);
  assert.match(idem.rerunEvidenceDigest, /^sha256:[0-9a-f]{64}$/);
  assert.equal(idem.rerunEvidenceDigest, 'sha256:6274c98e3349159a68b496874287363082e3021e7a88cd49a03056631d66885f');
  assert.notEqual(idem.rerunEvidenceDigest, idem.canonicalEvidenceDigest);
});

test('SHA256SUMS covers every committed r249 evidence file (except itself) with matching sha256', () => {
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
  assert.ok(rels.includes('raw/combined.log'));
  assert.ok(rels.includes('source/4ce0e86d50a3-incremental.bundle'));
  assert.equal(listed['raw/combined.log'], LOG_DIGEST.slice('sha256:'.length));
});
