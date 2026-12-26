// w819 DISTRIBUTED-CI-RUNNER — pure helper tests + replay of the committed
// real Device B run evidence.  No clock/fetch/SSH is used by these tests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { planCIWorkloadPlacement } from '../src/ciWorkloadPlacement.js';
import { validateLocalCIEvidence } from '../src/localCIEvidenceGate.js';
import {
  DISTRIBUTED_CI_TEST_FILES,
  buildCIWorkload,
  buildEvidenceChecks,
  buildPlacementInput,
  deriveTelemetryFacts,
  deriveWorkloadFingerprint,
  parseMemoryPressure,
  parsePmsetBatt,
  parsePmsetTherm,
  parseShasumOutput,
  parseTapSummary,
  parseVmStat,
  parseWorktreeList,
  sha256Hex,
} from '../../../scripts/local/distributed-ci-runner.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../../..');
const EVIDENCE = path.join(ROOT, 'reports/evidence/distributed-ci-real-r235');
const COMMIT = 'b467ecc05a4fc34d23835e6bbee9db89a77a645a';
const TREE = 'b7c96a4749a316aca1f64c7c91660e524a3680f6';
const EVIDENCE_DIGEST = 'sha256:1c9de64c9d76ba4896f6800726287c917312dcd59774a861e0ce2c1ac221bd8b';

const B_THERM = [
  'Note: No thermal warning level has been recorded',
  'Note: No performance warning level has been recorded',
  '2026-12-26 04:44:57 +0400 CPU Power notify',
  '\tCPU_Scheduler_Limit \t= 100',
  '\tCPU_Available_CPUs \t= 12',
  '\tCPU_Speed_Limit \t= 100',
].join('\n');

const A_THERM = [
  'Note: No thermal warning level has been recorded',
  'Note: No performance warning level has been recorded',
  'Note: No CPU power status has been recorded',
].join('\n');

const TAP_OK = [
  'TAP version 13',
  '# Subtest: example',
  'ok 1 - example',
  '1..1',
  '# tests 269',
  '# suites 0',
  '# pass 269',
  '# fail 0',
  '# cancelled 0',
  '# skipped 0',
  '# todo 0',
  '# duration_ms 66.910917',
].join('\n');

const TAP_FAIL = [
  'TAP version 13',
  '# Subtest: example',
  'not ok 1 - example',
  '1..1',
  '# tests 1',
  '# pass 0',
  '# fail 1',
  '# cancelled 0',
  '# skipped 0',
  '# todo 0',
  '# duration_ms 5.5',
].join('\n');

function readEvidenceJson(rel) {
  return JSON.parse(fs.readFileSync(path.join(EVIDENCE, rel), 'utf8'));
}

test('parsePmsetTherm derives state only from measured CPU limits; missing record stays unknown', () => {
  const b = parsePmsetTherm(B_THERM);
  assert.equal(b.state, 'nominal');
  assert.equal(b.cpuSpeedLimit, 100);
  assert.equal(b.cpuSchedulerLimit, 100);
  assert.equal(b.cpuAvailableCpus, 12);
  assert.equal(b.noWarningRecorded, true);

  const a = parsePmsetTherm(A_THERM);
  assert.equal(a.state, null);
  assert.equal(a.cpuSpeedLimit, null);
  assert.match(a.basis, /not reported/);

  assert.equal(parsePmsetTherm('CPU_Speed_Limit = 80\n').state, 'fair');
  assert.equal(parsePmsetTherm('CPU_Speed_Limit = 40\n').state, 'critical');
});

test('parsePmsetBatt / parseMemoryPressure / parseVmStat read real-shaped measurements', () => {
  const ac = parsePmsetBatt("Now drawing from 'AC Power'\n -InternalBattery-0 (id:1)\t100%; charged; 0:00 remaining present: true\n");
  assert.deepEqual(ac, { source: 'AC Power', onAc: true, batteryPercent: 100 });
  const battery = parsePmsetBatt("Now drawing from 'Battery Power'\n -InternalBattery-0 (id:1)\t42%; discharging; 1:00 remaining present: true\n");
  assert.equal(battery.onAc, false);
  assert.equal(battery.batteryPercent, 42);

  const nominal = parseMemoryPressure('The system has 17179869184 (4194304 pages with a page size of 4096).\nSystem-wide memory free percentage: 70%\n');
  assert.deepEqual(nominal, { freePercent: 70, state: 'nominal' });
  assert.equal(parseMemoryPressure('System-wide memory free percentage: 15%').state, 'warning');
  assert.equal(parseMemoryPressure('System-wide memory free percentage: 5%').state, 'critical');
  assert.equal(parseMemoryPressure('nope').state, null);

  const vm = parseVmStat([
    'Mach Virtual Memory Statistics: (page size of 4096 bytes)',
    'Pages free:                                    100.',
    'Pages active:                                  500.',
    'Pages inactive:                                200.',
    'Pages speculative:                              10.',
  ].join('\n'));
  assert.equal(vm.pageSize, 4096);
  assert.equal(vm.availableBytes, 310 * 4096);
});

test('parseTapSummary re-parses the real TAP summary and never treats failed TAP as passed', () => {
  const ok = parseTapSummary(TAP_OK);
  assert.equal(ok.tests, 269);
  assert.equal(ok.pass, 269);
  assert.equal(ok.fail, 0);
  assert.equal(ok.passed, true);
  assert.equal(ok.durationMs, 66.910917);

  const failed = parseTapSummary(TAP_FAIL);
  assert.equal(failed.tests, 1);
  assert.equal(failed.fail, 1);
  assert.equal(failed.passed, false);

  assert.equal(parseTapSummary('not tap output'), null);
});

test('parseWorktreeList and parseShasumOutput parse the remote verification formats', () => {
  const list = parseWorktreeList([
    'worktree /Users/shall/vanthor/repos/vanthor.git',
    'HEAD b7c96a4749a316aca1f64c7c91660e524a3680f6',
    'bare',
    '',
    `worktree /Users/shall/vanthor/work/vanthor-${COMMIT}`,
    `HEAD ${COMMIT}`,
    'detached',
    '',
  ].join('\n'));
  assert.equal(list.length, 2);
  assert.equal(list[0].bare, true);
  assert.equal(list[1].detached, true);
  assert.equal(list[1].head, COMMIT);

  const sums = parseShasumOutput(`${'a'.repeat(64)}  packages/x.test.js\n${'b'.repeat(64)}  packages/y.test.js\n`);
  assert.deepEqual(sums, {
    'packages/x.test.js': 'a'.repeat(64),
    'packages/y.test.js': 'b'.repeat(64),
  });
});

test('workload fingerprint is order-independent and commit-bound', () => {
  const one = deriveWorkloadFingerprint({
    commit: COMMIT, suiteId: 'suite', files: ['b.test.js', 'a.test.js'], configDigest: 'sha256:abc',
  });
  const two = deriveWorkloadFingerprint({
    commit: COMMIT, suiteId: 'suite', files: ['a.test.js', 'b.test.js'], configDigest: 'sha256:abc',
  });
  assert.equal(one, two);
  assert.match(one, /^w819-ci:[0-9a-f]{64}$/);
  assert.notEqual(one, deriveWorkloadFingerprint({
    commit: '0'.repeat(40), suiteId: 'suite', files: ['a.test.js', 'b.test.js'], configDigest: 'sha256:abc',
  }));
});

test('recorded telemetry builds a placement input that places x86_64 CI on Device B and blocks A on real gaps', () => {
  const telemetryA = readEvidenceJson('telemetry/telemetry-a.json');
  const telemetryB = readEvidenceJson('telemetry/telemetry-b.json');
  const now = '2026-12-26T01:00:00.000Z';
  const workload = buildCIWorkload({
    commit: COMMIT,
    suiteId: 'distributed-ci-pure-suite',
    files: [...DISTRIBUTED_CI_TEST_FILES],
    configDigest: `sha256:${'a'.repeat(64)}`,
    now,
    estimates: { cpuSec: 1, memoryBytes: 141557760, diskBytes: 268590460 },
    fingerprint: 'w819-ci:test',
  });
  const input = buildPlacementInput({
    now, workload, telemetryA, telemetryB, ciStateB: { running: 0, pending: 0 }, state: { running: [], completed: [] },
  });
  const deviceA = input.devices.find((device) => device.id === 'device-a-m5');
  const deviceB = input.devices.find((device) => device.id === 'device-b-intel');
  assert.equal(deviceA.thermal, null, 'A has no pmset CPU power record -> unknown, not invented nominal');
  assert.equal(deviceA.kiorlyObserved, false);
  assert.equal(deviceA.kiorly.active, true, 'unknown Kiorly is conservatively busy');
  assert.equal(deviceA.kiorly.foreground, true);
  assert.equal(deviceA.ci.running, null);
  assert.equal(deviceA.ci.pending, null);
  assert.equal(deviceB.thermal, 'nominal');
  assert.equal(deviceB.ci.running, 0);
  assert.equal(deviceB.ci.pending, 0);

  const plan = planCIWorkloadPlacement(input);
  const decision = plan.decisions[0];
  assert.equal(decision.decision, 'placed');
  assert.equal(decision.deviceId, 'device-b-intel');
  assert.equal(decision.reasonCode, 'placed');
  const consideredA = decision.consideredDevices.find((entry) => entry.deviceId === 'device-a-m5');
  const codes = consideredA.blockers.map((blocker) => blocker.code);
  assert.ok(codes.includes('defer_unknown_telemetry'));
  assert.ok(codes.includes('defer_kiorly_priority'));
  assert.ok(codes.includes('defer_architecture_mismatch'));
});

test('unknown Device B thermal fails closed in the real planner (no fake nominal fill-in)', () => {
  const telemetryA = readEvidenceJson('telemetry/telemetry-a.json');
  const telemetryB = readEvidenceJson('telemetry/telemetry-b.json');
  const badB = {
    ...telemetryB,
    tools: {
      ...telemetryB.tools,
      pmsetTherm: { ok: true, status: 0, stdout: 'Note: No thermal warning level has been recorded\n', stderr: '' },
    },
  };
  const now = '2026-12-26T01:00:00.000Z';
  const workload = buildCIWorkload({
    commit: COMMIT,
    suiteId: 'distributed-ci-pure-suite',
    files: [...DISTRIBUTED_CI_TEST_FILES],
    configDigest: `sha256:${'a'.repeat(64)}`,
    now,
    estimates: { cpuSec: 1, memoryBytes: 141557760, diskBytes: 268590460 },
    fingerprint: 'w819-ci:test',
  });
  const input = buildPlacementInput({
    now, workload, telemetryA, telemetryB: badB, ciStateB: { running: 0, pending: 0 }, state: { running: [], completed: [] },
  });
  const plan = planCIWorkloadPlacement(input);
  assert.equal(plan.decisions[0].decision, 'deferred');
  assert.equal(plan.decisions[0].reasonCode, 'defer_unknown_telemetry');
});

test('the committed x86_64 evidence record is valid, commit/tree-bound, and honest about outcomes', () => {
  const evidence = readEvidenceJson('evidence-x86_64.json');
  const validation = validateLocalCIEvidence(evidence);
  assert.equal(validation.valid, true);
  assert.equal(validation.digest, evidence.digest);
  assert.equal(evidence.digest, EVIDENCE_DIGEST);
  assert.equal(evidence.schema, 'shall.localCI.evidence.v1');
  assert.equal(evidence.commitSha, COMMIT);
  assert.equal(evidence.treeHash, TREE);
  assert.equal(evidence.baseSha, '45f42ad8ba80e03b0d4d9aa3fa47806c3870e4d9');
  assert.equal(evidence.architecture, 'x86_64');
  assert.equal(evidence.deviceId, 'vanthor-intel-worker');
  assert.equal(evidence.suiteId, 'distributed-ci-pure-suite');
  assert.equal(evidence.os, 'macOS 26.5.2 (Darwin x86_64; host Mohameds-MBP)');
  assert.equal(evidence.runtimeVersions.node, 'v24.15.0');
  assert.equal(evidence.toolchainVersions.git, '2.50.1');
  assert.deepEqual(evidence.outcomes, { pass: 3, fail: 0, skip: 0 });
  assert.equal(evidence.checks.length, 3);
  for (const check of evidence.checks) {
    assert.equal(check.status, 'pass');
    assert.ok(check.message.length <= 500);
  }
  const testCheck = evidence.checks.find((check) => check.category === 'test');
  assert.match(testCheck.message, /tests 269; pass 269; fail 0; skipped 0; cancelled 0/);
  assert.match(testCheck.message, /duration_ms 244\.931353/);
  assert.ok(evidence.logDigest.startsWith('sha256:'));
  assert.ok(evidence.artifactHashes['raw/stdout.tap'].startsWith('sha256:'));
  assert.ok(evidence.artifactHashes['raw/result.json'].startsWith('sha256:'));
  assert.ok(evidence.artifactHashes['telemetry/telemetry-b.json'].startsWith('sha256:'));
});

test('the committed placement input replays byte-identically to placed device-b-intel', () => {
  const input = readEvidenceJson('placement/placement-input.json');
  const saved = readEvidenceJson('placement/plan.json');
  const replay = planCIWorkloadPlacement(input);
  assert.deepEqual(replay, saved);
  const decision = replay.decisions[0];
  assert.equal(decision.decision, 'placed');
  assert.equal(decision.deviceId, 'device-b-intel');
  assert.equal(decision.reasonCode, 'placed');
});

test('the committed Device B result JSON and TAP agree with the evidence counts', () => {
  const result = readEvidenceJson('raw/result.json');
  const stdout = fs.readFileSync(path.join(EVIDENCE, 'raw/stdout.tap'), 'utf8');
  const summary = parseTapSummary(stdout);
  assert.deepEqual(summary, result.summary);
  assert.equal(result.commit, COMMIT);
  assert.equal(result.sourceCommitMatches, true);
  assert.equal(result.exitCode, 0);
  assert.equal(result.summary.tests, 269);
  assert.equal(result.summary.pass, 269);
  assert.equal(result.summary.fail, 0);
  assert.equal(result.summary.skipped, 0);
  assert.equal(result.summary.cancelled, 0);
  assert.equal(result.device.arch, 'x64');
  assert.equal(result.device.hostname, 'Mohameds-MBP');
  assert.equal(result.device.osVersion, '26.5.2');
  assert.equal(result.device.nodeVersion, 'v24.15.0');
});

test('SHA256SUMS lists every evidence file (except itself) with a matching sha256', () => {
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

test('buildEvidenceChecks marks failed tests / failed provenance as fail, not pass', () => {
  const checks = buildEvidenceChecks({
    suiteId: 'distributed-ci-pure-suite',
    files: [...DISTRIBUTED_CI_TEST_FILES],
    commit: COMMIT,
    tree: TREE,
    worktreePath: '/Users/shall/vanthor/work/vanthor-b467ecc0',
    hostname: 'Mohameds-MBP',
    arch: 'x86_64',
    osVersion: '26.5.2',
    nodeVersion: 'v24.15.0',
    gitVersion: '2.50.1',
    probeCollectedAt: '2026-12-26T00:00:00.000Z',
    result: {
      status: 'failed', exitCode: 1, timedOut: false, failureReasons: ['tests failed'], durationMs: 12,
      device: { arch: 'x64', hostname: 'Mohameds-MBP' },
    },
    summary: { tests: 2, pass: 1, fail: 1, skipped: 0, cancelled: 0, durationMs: 5, passed: false },
    verify: { ok: false },
    manifestDigest: 'sha256:test',
    runnerDurationMs: 12,
  });
  const byCategory = Object.fromEntries(checks.map((check) => [check.category, check]));
  assert.equal(byCategory.test.status, 'fail');
  assert.equal(byCategory.security.status, 'fail');
  assert.equal(byCategory.architecture.status, 'pass');
  for (const check of checks) assert.ok(check.message.length <= 500);
});

test('deriveTelemetryFacts leaves missing measurements null instead of inventing values', () => {
  const facts = deriveTelemetryFacts({
    hostname: 'x', arch: 'arm64', platform: 'darwin', cpuCores: 18, loadAvg: [1, 2, 3],
    tools: { pmsetTherm: { stdout: A_THERM }, pmsetBatt: { stdout: '' }, memoryPressure: { stdout: '' }, vmStat: { stdout: '' } },
    disk: {},
  });
  assert.equal(facts.thermal, null);
  assert.equal(facts.power.onAc, null);
  assert.equal(facts.memoryPressure, null);
  assert.equal(facts.availableMemoryBytes, null);
  assert.equal(facts.freeDiskBytes, null);
  assert.equal(facts.loadPerCore, 1 / 18);
});
