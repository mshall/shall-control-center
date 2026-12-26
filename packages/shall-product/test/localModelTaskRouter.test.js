// Deterministic tests for the pure local-model task router.
// Task: DEVICE-B-LOCAL-MODEL-TASK-ROUTER · tree tree-5b69afa374319480 · w866
//
// Run on Device B with:
//   /usr/local/bin/node --test packages/shall-product/test/localModelTaskRouter.test.js
//
// No network, no timers, no randomness, no file writes. Every clock value is
// injected. The only file read is this module's own source for the static
// purity guard.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  LOCAL_MODEL_TASK_ROUTER_COMPOSITION,
  LOCAL_MODEL_TASK_ROUTER_LIMITATIONS,
  LOCAL_MODEL_TASK_ROUTER_POLICY,
  LOCAL_MODEL_TASK_ROUTER_POLICY_VERSION,
  LOCAL_MODEL_TASK_ROUTER_REASON_CODES as RC,
  LOCAL_MODEL_TASK_ROUTER_REPORT_FORMAT,
  LOCAL_MODEL_TASK_ROUTER_REPORT_VERSION,
  LOCAL_MODEL_TASK_ROUTER_RISK_TIERS,
  LOCAL_MODEL_TASK_ROUTER_ROUTES,
  LOCAL_MODEL_TASK_ROUTER_STATE_VERSION,
  LOCAL_MODEL_TASK_ROUTER_TASK_CLASSES,
  LOCAL_MODEL_TASK_ROUTER_TIERS,
  LocalModelTaskRouterError,
  resolveLocalModelTaskRouterPolicy,
  routeLocalModelTasks,
} from '../src/localModelTaskRouter.js';
import {
  DEVICE_B_W818_STRICT_QUALITY_OBSERVATIONS,
  evaluateLocalModelQuality,
} from '../src/localModelQualityLedger.js';
import {
  planLocalModelConcurrency,
} from '../src/localModelConcurrencyPolicy.js';

const NOW = 1_800_000_000_000;
const HOUR = 60 * 60 * 1000;
const GIB = 1024 ** 3;
const MODEL = Object.freeze({ id: 'router-test-model', digest: 'sha256:w866-test-v1' });

const QUALITY_POLICY = Object.freeze({
  minSamples: 4,
  minPassRate: 0.75,
  maxAgeMs: 24 * HOUR,
  qualificationTtlMs: 12 * HOUR,
  requireStrict: true,
});

let obsSeq = 0;
function obs(taskClass, overrides = {}) {
  obsSeq += 1;
  return {
    id: `w866-obs-${obsSeq}`,
    modelId: MODEL.id,
    modelDigest: MODEL.digest,
    taskClass,
    passed: 4,
    total: 4,
    strict: true,
    harnessVersion: 'w866-harness-v1',
    baseline: 'w866-baseline-v1',
    recordedAt: NOW - HOUR,
    ...overrides,
  };
}

function qualityFor(entries, options = {}) {
  const observations = entries.map(([taskClass, overrides = {}]) => obs(taskClass, overrides));
  return evaluateLocalModelQuality({
    now: options.now ?? NOW,
    model: options.model ?? MODEL,
    observations,
    policy: QUALITY_POLICY,
  });
}

const Q_REPO = qualityFor([['repo_summary']]);
const Q_DOCS = qualityFor([['docs_prep']]);
const Q_CODEGEN = qualityFor([['codegen']]);
const Q_ALL = qualityFor(LOCAL_MODEL_TASK_ROUTER_TASK_CLASSES.map((taskClass) => [taskClass]));

const W818_MODEL = Object.freeze({
  id: 'qwen2.5:0.5b',
  digest: '6467b5fd1dd41b31569d53f7286b0db4250515449471171370b38a96ba2216fc',
});
const W818_NOW = 1798246409424 + HOUR;
const Q_W818 = evaluateLocalModelQuality({
  now: W818_NOW,
  model: W818_MODEL,
  observations: DEVICE_B_W818_STRICT_QUALITY_OBSERVATIONS,
});
const Q_W818_LOW_SAMPLES = evaluateLocalModelQuality({
  now: W818_NOW,
  model: W818_MODEL,
  observations: DEVICE_B_W818_STRICT_QUALITY_OBSERVATIONS,
  policy: { minSamples: 4 },
});

function req(taskId, overrides = {}) {
  return { taskId, taskClass: 'repo_summary', priority: 10, ...overrides };
}

function baseInput(overrides = {}) {
  return {
    now: NOW,
    device: { id: 'device-b' },
    model: MODEL,
    requests: [],
    quality: Q_REPO,
    capacity: { slotsAllowed: 2, slotsUsed: 0 },
    ...overrides,
  };
}

function route(overrides = {}) {
  return routeLocalModelTasks(baseInput(overrides));
}

function decisionOf(report, taskId) {
  const found = report.decisions.find((entry) => entry.taskId === taskId);
  assert.ok(found, `decision for ${taskId} exists`);
  return found;
}

function assertRouterError(fn, code) {
  assert.throws(fn, (error) => {
    assert.ok(error instanceof LocalModelTaskRouterError, 'expected LocalModelTaskRouterError');
    assert.equal(error.code, code);
    return true;
  });
}

function assertDeepFrozen(value) {
  if (value === null || typeof value !== 'object') return;
  assert.equal(Object.isFrozen(value), true, 'expected frozen value');
  for (const key of Object.keys(value)) assertDeepFrozen(value[key]);
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function deviceB(overrides = {}) {
  return {
    id: 'device-b',
    architecture: 'x64',
    totalMemoryBytes: 16 * GIB,
    availableMemoryBytes: 6 * GIB,
    cpuCount: 12,
    loadAverage1m: 2.4,
    ci: { running: 0, pending: 0 },
    thermal: 'nominal',
    power: { onAc: true },
    observedAt: NOW - 1000,
    ...overrides,
  };
}

function concurrencyModel() {
  return {
    id: MODEL.id,
    digest: MODEL.digest,
    weightsBytes: 397_822_176,
    contextTokensPerSlot: 2048,
    measuredParallelism: {
      deviceId: 'device-b',
      modelId: MODEL.id,
      contextTokensPerSlot: 2048,
      maxConcurrent: 2,
      testedLevels: [1, 2],
    },
    qualifiedTaskClasses: ['repo_summary'],
  };
}

// ---------------------------------------------------------------------------
// Exports, purity, immutability
// ---------------------------------------------------------------------------

test('exports, vocabularies and policy constants are frozen and consistent', () => {
  assert.equal(LOCAL_MODEL_TASK_ROUTER_REPORT_FORMAT, 'shall-local-model-task-router-plan');
  assert.equal(LOCAL_MODEL_TASK_ROUTER_REPORT_VERSION, 1);
  assert.equal(LOCAL_MODEL_TASK_ROUTER_STATE_VERSION, 1);
  assert.equal(LOCAL_MODEL_TASK_ROUTER_POLICY_VERSION, 1);
  assert.deepEqual([...LOCAL_MODEL_TASK_ROUTER_ROUTES], ['local', 'queue', 'escalate', 'blocked']);
  assert.deepEqual([...LOCAL_MODEL_TASK_ROUTER_TIERS], ['low', 'standard', 'high']);
  assert.deepEqual(
    [...LOCAL_MODEL_TASK_ROUTER_TASK_CLASSES],
    ['repo_summary', 'docs_prep', 'review_prep', 'structured_extraction', 'codegen', 'tool_driving'],
  );
  assert.equal(LOCAL_MODEL_TASK_ROUTER_RISK_TIERS.codegen, 'high');
  assert.equal(LOCAL_MODEL_TASK_ROUTER_RISK_TIERS.repo_summary, 'low');
  assert.equal(LOCAL_MODEL_TASK_ROUTER_RISK_TIERS.review_prep, 'standard');
  assert.equal(Object.isFrozen(LOCAL_MODEL_TASK_ROUTER_POLICY), true);
  assert.equal(LOCAL_MODEL_TASK_ROUTER_POLICY.agingIntervalMs, 60_000);
  assert.equal(LOCAL_MODEL_TASK_ROUTER_POLICY.agingBoost, 10);
  assert.equal(LOCAL_MODEL_TASK_ROUTER_POLICY.maxAgingBoost, 100);
  assert.equal(LOCAL_MODEL_TASK_ROUTER_POLICY.starvationDeadlineMs, 300_000);
  assert.equal(Object.isFrozen(RC), true);
  assert.equal(Object.isFrozen(LOCAL_MODEL_TASK_ROUTER_LIMITATIONS), true);
  assert.ok(LOCAL_MODEL_TASK_ROUTER_LIMITATIONS.length >= 5);
  assert.equal(LOCAL_MODEL_TASK_ROUTER_COMPOSITION.appliesAutomatically, false);
  assert.equal(LOCAL_MODEL_TASK_ROUTER_COMPOSITION.callerMustPassExplicitly, true);
  assert.equal(LOCAL_MODEL_TASK_ROUTER_COMPOSITION.qualityEvaluator, 'localModelQualityLedger.evaluateLocalModelQuality');
  assert.equal(LOCAL_MODEL_TASK_ROUTER_COMPOSITION.capacityPlanner, 'localModelConcurrencyPolicy.planLocalModelConcurrency');
});

test('report is deeply frozen, JSON-serialisable and advertises advisory-only no-side-effect boundaries', () => {
  const report = route({ requests: [req('a')] });
  assertDeepFrozen(report);
  assert.equal(Object.isFrozen(report.decisions[0]), true);
  assert.equal(report.advisoryOnly, true);
  assert.equal(report.sideEffects, false);
  assert.equal(report.performsModelCalls, false);
  assert.equal(report.spawnsWorkers, false);
  assert.equal(report.readsClock, false);
  assert.equal(report.mutatesInputs, false);
  assert.equal(report.boundaries.ticksPoolController, false);
  assert.equal(report.boundaries.leasesSlots, false);
  assert.equal(report.boundaries.readsClockOrRandomness, false);
  assert.equal(report.claims.measuredSpeedup, null);
  assert.equal(report.claims.speedupClaim, 'not_asserted');
  assert.equal(report.claims.throughputClaim, 'not_asserted');
  assert.deepEqual(JSON.parse(JSON.stringify(report)), report);
});

test('router source has no ambient clock, randomness, timers, filesystem, network or subprocess access', () => {
  const source = readFileSync(new URL('../src/localModelTaskRouter.js', import.meta.url), 'utf8');
  const banned = [
    /\bDate\.now\b/,
    /\bnew\s+Date\b/,
    /\bperformance\.now\b/,
    /\bMath\.random\b/,
    /\bsetTimeout\b/,
    /\bsetInterval\b/,
    /\bsetImmediate\b/,
    /\bqueueMicrotask\b/,
    /\bprocess\./,
    /\brequire\s*\(/,
    /\bfetch\s*\(/,
    /\bXMLHttpRequest\b/,
    /\bchild_process\b/,
    /\bfrom\s+['"]node:/,
    /\bfrom\s+['"](?:fs|net|http|https|os|path)['"]/,
  ];
  for (const pattern of banned) assert.equal(pattern.test(source), false, `forbidden pattern present: ${pattern}`);
  const imports = [...source.matchAll(/\bfrom\s+'([^']+)'/g)].map((match) => match[1]);
  assert.deepEqual(imports.sort(), [
    './localModelConcurrencyPolicy.js',
    './localModelQualityLedger.js',
  ]);
  assert.match(source, /advisoryOnly: true/);
  assert.match(source, /sideEffects: false/);
  assert.match(source, /performsModelCalls: false/);
});

test('inputs are not mutated and frozen inputs are accepted', () => {
  const input = baseInput({
    requests: [req('b', { priority: 5 }), req('a', { priority: 10 })],
    state: undefined,
  });
  const before = JSON.stringify(input);
  const report = routeLocalModelTasks(input);
  assert.equal(JSON.stringify(input), before);
  assert.ok(report);

  const frozenInput = baseInput({ requests: [req('a')] });
  (function freeze(value) {
    if (value === null || typeof value !== 'object') return;
    for (const key of Object.keys(value)) freeze(value[key]);
    Object.freeze(value);
  })(frozenInput);
  const frozenReport = routeLocalModelTasks(frozenInput);
  assert.equal(frozenReport.counts.local, 1);
});

test('report is independent of request input order', () => {
  const requests = [req('c', { priority: 5 }), req('a', { priority: 10 }), req('b', { priority: 10 })];
  const first = route({ requests });
  const second = route({ requests: [requests[2], requests[0], requests[1]] });
  const third = route({ requests: [requests[1], requests[2], requests[0]] });
  assert.equal(JSON.stringify(first), JSON.stringify(second));
  assert.equal(JSON.stringify(first), JSON.stringify(third));
  assert.equal(first.decisions[0].taskId, 'a');
  assert.equal(first.decisions[1].taskId, 'b');
  assert.equal(first.decisions[2].taskId, 'c');
});

test('invalid top-level input and clocks throw typed errors', () => {
  assertRouterError(() => routeLocalModelTasks(null), 'invalid_input');
  assertRouterError(() => routeLocalModelTasks('nope'), 'invalid_input');
  assertRouterError(() => routeLocalModelTasks({}), 'invalid_clock');
  assertRouterError(() => routeLocalModelTasks({ now: NaN }), 'invalid_clock');
  assertRouterError(() => routeLocalModelTasks({ now: '1800000000000' }), 'invalid_clock');
  assertRouterError(() => route({ now: Infinity }), 'invalid_clock');
});

test('policy overrides validate, apply and never mutate the default policy', () => {
  const resolved = resolveLocalModelTaskRouterPolicy({ agingBoost: 25, agingIntervalMs: 30_000 });
  assert.equal(resolved.agingBoost, 25);
  assert.equal(resolved.agingIntervalMs, 30_000);
  assert.equal(resolved.maxAgingBoost, 100);
  assert.equal(Object.isFrozen(resolved), true);
  assert.equal(LOCAL_MODEL_TASK_ROUTER_POLICY.agingBoost, 10);

  assertRouterError(() => resolveLocalModelTaskRouterPolicy({ unknownKey: 1 }), 'invalid_policy');
  assertRouterError(() => resolveLocalModelTaskRouterPolicy([]), 'invalid_policy');
  assertRouterError(() => resolveLocalModelTaskRouterPolicy({ agingIntervalMs: 0 }), 'invalid_policy');
  assertRouterError(() => resolveLocalModelTaskRouterPolicy({ agingBoost: -1 }), 'invalid_policy');
  assertRouterError(() => resolveLocalModelTaskRouterPolicy({ policyVersion: 99 }), 'invalid_policy');
  assertRouterError(() => route({ policy: { nope: true } }), 'invalid_policy');
});

test('state validation fails closed for malformed state, ignoring only malformed seen entries', () => {
  assertRouterError(() => route({ state: 'bad' }), 'invalid_state');
  assertRouterError(() => route({ state: { version: 99 } }), 'invalid_state');
  assertRouterError(() => route({ state: { completedTaskIds: 'a' } }), 'invalid_state');
  assertRouterError(() => route({ state: { completedTaskIds: [1] } }), 'invalid_state');
  const report = route({
    requests: [req('a')],
    state: { version: 1, seen: { a: { firstSeenAt: NaN }, junk: 'x' } },
  });
  assert.equal(decisionOf(report, 'a').firstSeenAt, NOW);
});

test('empty requests produce a valid zero-count plan', () => {
  const report = route({ requests: [] });
  assert.equal(report.counts.requested, 0);
  assert.equal(report.counts.considered, 0);
  assert.equal(report.counts.local + report.counts.queue + report.counts.escalate + report.counts.blocked, 0);
  assert.deepEqual(report.decisions, []);
  assert.deepEqual(report.admissionOrder, []);
  assert.deepEqual(report.queueOrder, []);
  assert.deepEqual(report.topologicalOrder, []);
  assert.deepEqual(report.barriers, []);
  assert.deepEqual(report.state.seen, {});
  assert.equal(report.slotAccounting.localAssigned, 0);
  assert.equal(report.slotAccounting.overAssigned, false);
});

// ---------------------------------------------------------------------------
// Request validation
// ---------------------------------------------------------------------------

test('missing taskId throws invalid_input', () => {
  assertRouterError(() => route({ requests: [{ taskClass: 'repo_summary', priority: 1 }] }), 'invalid_input');
  assertRouterError(() => route({ requests: [{ taskId: '   ', taskClass: 'repo_summary', priority: 1 }] }), 'invalid_input');
  assertRouterError(() => route({ requests: [null] }), 'invalid_input');
});

test('duplicate taskId throws invalid_input', () => {
  assertRouterError(
    () => route({ requests: [req('a'), req('a')] }),
    'invalid_input',
  );
});

test('non-array requests throws invalid_input', () => {
  assertRouterError(() => route({ requests: 'a' }), 'invalid_input');
  assertRouterError(() => route({ requests: { taskId: 'a' } }), 'invalid_input');
});

test('unknown/missing taskClass blocks only the invalid task with invalid_request', () => {
  const unknown = route({ requests: [req('good'), { taskId: 'bad', taskClass: 'unknown_class', priority: 10 }] });
  assert.equal(decisionOf(unknown, 'bad').route, 'blocked');
  assert.equal(decisionOf(unknown, 'bad').reasonCode, RC.BLOCKED_INVALID_REQUEST);
  assert.match(decisionOf(unknown, 'bad').detail, /task_class_unknown_or_invalid/);
  assert.equal(decisionOf(unknown, 'good').route, 'local');
  assert.equal(unknown.counts.local, 1);
  assert.equal(unknown.counts.blocked, 1);

  const missing = route({ requests: [{ taskId: 'missing', priority: 10 }] });
  assert.equal(missing.decisions[0].reasonCode, RC.BLOCKED_INVALID_REQUEST);
  assert.match(missing.decisions[0].detail, /task_class_missing/);
});

test('missing priority blocks the task with invalid_request', () => {
  const report = route({ requests: [req('a', { priority: undefined })] });
  assert.equal(report.decisions[0].route, 'blocked');
  assert.equal(report.decisions[0].reasonCode, RC.BLOCKED_INVALID_REQUEST);
  assert.match(report.decisions[0].detail, /priority_missing_or_invalid/);
  assert.equal(report.decisions[0].effectivePriority, null);
});

test('non-finite priority blocks the task with invalid_request', () => {
  const report = route({ requests: [req('a', { priority: NaN }), req('b', { priority: Infinity })] });
  assert.equal(report.counts.blocked, 2);
  for (const item of report.decisions) assert.match(item.detail, /priority_missing_or_invalid/);
});

test('invalid dependsOn types block with invalid_request', () => {
  const report = route({ requests: [req('a', { dependsOn: 'b' })] });
  assert.equal(report.decisions[0].route, 'blocked');
  assert.match(report.decisions[0].detail, /dependsOn_invalid/);
});

test('self dependency blocks with invalid_request', () => {
  const report = route({ requests: [req('a', { dependsOn: ['a'] })] });
  assert.equal(report.decisions[0].route, 'blocked');
  assert.equal(report.decisions[0].reasonCode, RC.BLOCKED_INVALID_REQUEST);
  assert.match(report.decisions[0].detail, /dependency_self_reference/);
});

test('invalid requiredCapabilities, contextTokens, tier and risk block with invalid_request', () => {
  const badCap = route({ requests: [req('cap', { requiredCapabilities: 'summarize' })] });
  assert.match(badCap.decisions[0].detail, /requiredCapabilities_invalid/);

  const badContext = route({ requests: [req('ctx', { contextTokens: 0 })] });
  assert.match(badContext.decisions[0].detail, /contextTokens_invalid/);

  const badTier = route({ requests: [req('tier', { tier: 'ultra' })] });
  assert.equal(badTier.decisions[0].route, 'blocked');
  assert.match(badTier.decisions[0].detail, /tier_invalid/);

  const badRisk = route({ requests: [req('risk', { risk: 'severe' })] });
  assert.match(badRisk.decisions[0].detail, /risk_invalid/);
});

test('ownerId is preserved on valid requests and invalid ownerId blocks', () => {
  const report = route({
    requests: [
      req('good', { ownerId: 'team-x' }),
      req('bad', { ownerId: 7 }),
    ],
  });
  assert.equal(decisionOf(report, 'good').ownerId, 'team-x');
  assert.equal(decisionOf(report, 'good').route, 'local');
  assert.equal(decisionOf(report, 'bad').route, 'blocked');
  assert.match(decisionOf(report, 'bad').detail, /ownerId_invalid/);
});

// ---------------------------------------------------------------------------
// Quality evidence gating (actual localModelQualityLedger reports)
// ---------------------------------------------------------------------------

test('missing quality blocks every otherwise-valid task with model_qualification_unknown', () => {
  const report = route({
    quality: null,
    requests: [req('a'), req('b', { taskClass: 'codegen', priority: 50 })],
  });
  assert.equal(report.counts.local, 0);
  assert.equal(report.counts.queue, 0);
  assert.equal(report.counts.blocked, 2);
  for (const item of report.decisions) {
    assert.equal(item.route, 'blocked');
    assert.equal(item.reasonCode, RC.BLOCKED_MODEL_QUALIFICATION_UNKNOWN);
  }
  assert.equal(report.quality.provided, false);
  assert.ok(report.globalGates.some((gate) => gate.reasonCode === RC.BLOCKED_MODEL_QUALIFICATION_UNKNOWN));
  assert.ok(report.barriers.some((barrier) => barrier.reasonCode === RC.BLOCKED_MODEL_QUALIFICATION_UNKNOWN));
});

test('missing selected-model identity blocks with model_identity_unknown', () => {
  const report = route({ model: null, requests: [req('a')], quality: Q_REPO });
  assert.equal(report.decisions[0].route, 'blocked');
  assert.equal(report.decisions[0].reasonCode, RC.BLOCKED_MODEL_IDENTITY_UNKNOWN);
  assert.equal(report.quality.identityMatched, false);
});

test('quality model id mismatch blocks with model_identity_mismatch', () => {
  const report = route({ model: { ...MODEL, id: 'different-model' }, requests: [req('a')] });
  assert.equal(report.decisions[0].route, 'blocked');
  assert.equal(report.decisions[0].reasonCode, RC.BLOCKED_MODEL_IDENTITY_MISMATCH);
  assert.match(report.decisions[0].detail, /quality_model_id=router-test-model;selected_model_id=different-model/);
});

test('quality digest mismatch or missing selected digest blocks with model_identity_mismatch', () => {
  const mismatch = route({ model: { ...MODEL, digest: 'sha256:other' }, requests: [req('a')] });
  assert.equal(mismatch.decisions[0].reasonCode, RC.BLOCKED_MODEL_IDENTITY_MISMATCH);
  const missingDigest = route({ model: { id: MODEL.id }, requests: [req('a')] });
  assert.equal(missingDigest.decisions[0].reasonCode, RC.BLOCKED_MODEL_IDENTITY_MISMATCH);
  assert.match(missingDigest.decisions[0].detail, /selected_model_digest=null/);
});

test('malformed quality reports throw invalid_quality', () => {
  assertRouterError(() => route({ quality: 'not-a-ledger', requests: [req('a')] }), 'invalid_quality');
  assertRouterError(() => route({ quality: {}, requests: [req('a')] }), 'invalid_quality');
  const noClasses = clone(Q_REPO);
  noClasses.classes = [];
  assertRouterError(() => route({ quality: noClasses, requests: [req('a')] }), 'invalid_quality');
  const unknownList = clone(Q_REPO);
  unknownList.qualifiedTaskClasses.push('unknown_class');
  assertRouterError(() => route({ quality: unknownList, requests: [req('a')] }), 'invalid_quality');
  const badFormat = clone(Q_REPO);
  badFormat.format = 'not-the-ledger';
  assertRouterError(() => route({ quality: badFormat, requests: [req('a')] }), 'invalid_quality');
});

test('a qualified repo_summary ledger routes local with the selected model and task class', () => {
  const report = route({ requests: [req('a')] });
  assert.equal(report.counts.local, 1);
  const decision = decisionOf(report, 'a');
  assert.equal(decision.route, 'local');
  assert.equal(decision.reasonCode, RC.LOCAL_ADMITTED);
  assert.equal(decision.taskClass, 'repo_summary');
  assert.equal(decision.requiredTier, 'low');
  assert.deepEqual(decision.selectedModel, { id: MODEL.id, digest: MODEL.digest });
  assert.equal(decision.admissionRank, 1);
  assert.equal(decision.queuePosition, null);
  assert.equal(decision.qualityBasis.qualified, true);
  assert.equal(decision.qualityBasis.status, 'qualified');
  assert.equal(decision.qualityBasis.passed, 4);
  assert.equal(decision.qualityBasis.total, 4);
  assert.equal(decision.qualityBasis.riskTier, 'low');
  assert.equal(decision.qualityBasis.requiredSamplesMet, true);
  assert.equal(report.quality.identityMatched, true);
  assert.deepEqual(report.quality.qualifiedTaskClasses, ['repo_summary']);
  assert.deepEqual(report.admissionOrder, ['a']);
});

test('w818 0/16 strict ledger qualifies nothing and all requested classes escalate, never local', () => {
  assert.deepEqual(Q_W818.qualifiedTaskClasses, []);
  const requests = LOCAL_MODEL_TASK_ROUTER_TASK_CLASSES.map((taskClass, index) =>
    req(`w818-${taskClass}`, { taskClass, priority: 100 - index }));
  const report = route({
    now: W818_NOW,
    model: W818_MODEL,
    quality: Q_W818,
    capacity: { slotsAllowed: 4, slotsUsed: 0 },
    requests,
  });
  assert.equal(report.counts.local, 0);
  assert.equal(report.counts.queue, 0);
  assert.equal(report.counts.escalate, 6);
  for (const item of report.decisions) {
    assert.equal(item.route, 'escalate');
    assert.equal(item.selectedModel, null);
    assert.equal(item.reasonCode, RC.ESCALATE_QUALITY_EVIDENCE_INSUFFICIENT);
    assert.match(item.detail, /quality_status:insufficient_data/);
  }
});

test('w818 with a lowered sample floor is unqualified -> task_class_unqualified escalate', () => {
  const codegen = Q_W818_LOW_SAMPLES.classes.find((bucket) => bucket.taskClass === 'codegen');
  assert.equal(codegen.status, 'unqualified');
  const report = route({
    now: W818_NOW,
    model: W818_MODEL,
    quality: Q_W818_LOW_SAMPLES,
    capacity: { slotsAllowed: 2 },
    requests: [req('code', { taskClass: 'codegen', priority: 1 })],
  });
  assert.equal(report.decisions[0].route, 'escalate');
  assert.equal(report.decisions[0].reasonCode, RC.ESCALATE_TASK_CLASS_UNQUALIFIED);
  assert.match(report.decisions[0].detail, /quality_status:unqualified/);
  assert.equal(report.counts.local, 0);
});

test('class qualification never leaks to another class or via the aggregate tier list', () => {
  assert.deepEqual(Q_REPO.qualifiedTaskClasses, ['repo_summary']);
  assert.deepEqual(Q_REPO.qualifiedQualityTiers, ['low']);
  const report = route({ requests: [req('docs', { taskClass: 'docs_prep' })] });
  assert.equal(report.decisions[0].route, 'escalate');
  assert.equal(report.decisions[0].reasonCode, RC.ESCALATE_QUALITY_EVIDENCE_INSUFFICIENT);
  assert.equal(report.counts.local, 0);
});

test('low-tier codegen evidence never qualifies a high-risk codegen task', () => {
  const lowTier = qualityFor([['codegen', { tier: 'low' }]]);
  const bucket = lowTier.classes.find((entry) => entry.taskClass === 'codegen');
  assert.notEqual(bucket.status, 'qualified');
  assert.equal(lowTier.qualifiedTaskClasses.includes('codegen'), false);
  const report = route({ quality: lowTier, requests: [req('code', { taskClass: 'codegen', tier: 'high' })] });
  assert.equal(report.decisions[0].route, 'escalate');
  assert.equal(report.decisions[0].reasonCode, RC.ESCALATE_QUALITY_EVIDENCE_INSUFFICIENT);
  assert.match(report.decisions[0].detail, /evidence_tier_below_task_class_risk/);
});

test('a low requested tier cannot downgrade the inherent risk tier', () => {
  const report = route({
    quality: Q_CODEGEN,
    requests: [req('code', { taskClass: 'codegen', tier: 'low', risk: 'low' })],
  });
  const decision = report.decisions[0];
  assert.equal(decision.requiredTier, 'high');
  assert.equal(decision.route, 'local');
  assert.equal(decision.qualityBasis.riskTier, 'high');
});

test('a requested tier above the qualified evidence tier escalates quality_tier_insufficient', () => {
  assert.equal(Q_DOCS.qualifiedQualityTiers.includes('low'), true);
  const report = route({
    quality: Q_DOCS,
    requests: [req('docs', { taskClass: 'docs_prep', tier: 'standard' })],
  });
  assert.equal(report.decisions[0].route, 'escalate');
  assert.equal(report.decisions[0].reasonCode, RC.ESCALATE_QUALITY_TIER_INSUFFICIENT);
  assert.match(report.decisions[0].detail, /evidence_tier=low;required_tier=standard/);
  assert.equal(report.decisions[0].requiredTier, 'standard');
});

test('qualifiedTaskClasses omission with a qualified bucket fails closed as inconsistent', () => {
  const mutated = clone(Q_CODEGEN);
  mutated.qualifiedTaskClasses = [];
  const report = route({ quality: mutated, requests: [req('code', { taskClass: 'codegen' })] });
  assert.equal(report.decisions[0].route, 'escalate');
  assert.equal(report.decisions[0].reasonCode, RC.ESCALATE_QUALITY_EVIDENCE_INCONSISTENT);
  assert.match(report.decisions[0].detail, /listed_as_qualified=false/);
});

test('bucket riskTier not matching the task class inherent risk fails closed as inconsistent', () => {
  const mutated = clone(Q_REPO);
  mutated.classes.find((entry) => entry.taskClass === 'repo_summary').riskTier = 'standard';
  const report = route({ quality: mutated, requests: [req('a')] });
  assert.equal(report.decisions[0].route, 'escalate');
  assert.equal(report.decisions[0].reasonCode, RC.ESCALATE_QUALITY_EVIDENCE_INCONSISTENT);
  assert.match(report.decisions[0].detail, /bucket_risk_tier=standard;task_class_risk_tier=low/);
});

test('requiredSamplesMet false or missing aggregate tier in a qualified bucket fails closed', () => {
  const noSamples = clone(Q_REPO);
  noSamples.classes.find((entry) => entry.taskClass === 'repo_summary').requiredSamplesMet = false;
  const report = route({ quality: noSamples, requests: [req('a')] });
  assert.equal(report.decisions[0].reasonCode, RC.ESCALATE_QUALITY_EVIDENCE_INCONSISTENT);
  assert.match(report.decisions[0].detail, /requiredSamplesMet_not_true/);

  const noTier = clone(Q_REPO);
  noTier.qualifiedQualityTiers = [];
  const report2 = route({ quality: noTier, requests: [req('a')] });
  assert.equal(report2.decisions[0].reasonCode, RC.ESCALATE_QUALITY_EVIDENCE_INCONSISTENT);
  assert.match(report2.decisions[0].detail, /qualified_quality_tiers_omits_low/);
});

test('a ledger bucket unqualified for low pass rate escalates task_class_unqualified', () => {
  const failed = qualityFor([['repo_summary', { passed: 0, total: 4 }]]);
  const bucket = failed.classes.find((entry) => entry.taskClass === 'repo_summary');
  assert.equal(bucket.status, 'unqualified');
  const report = route({ quality: failed, requests: [req('a')] });
  assert.equal(report.decisions[0].route, 'escalate');
  assert.equal(report.decisions[0].reasonCode, RC.ESCALATE_TASK_CLASS_UNQUALIFIED);
  assert.match(report.decisions[0].detail, /pass_rate_below_threshold/);
});

test('stale ledger evidence escalates instead of routing local', () => {
  const laterNow = NOW + 25 * HOUR;
  const stale = evaluateLocalModelQuality({
    now: laterNow,
    model: MODEL,
    observations: [obs('repo_summary', { recordedAt: NOW - HOUR })],
    policy: QUALITY_POLICY,
  });
  assert.equal(stale.classes.find((entry) => entry.taskClass === 'repo_summary').status, 'stale');
  const report = route({ now: laterNow, quality: stale, requests: [req('a')] });
  assert.equal(report.decisions[0].route, 'escalate');
  assert.equal(report.decisions[0].reasonCode, RC.ESCALATE_QUALITY_EVIDENCE_INSUFFICIENT);
  assert.match(report.decisions[0].detail, /quality_status:stale/);
  assert.equal(report.counts.local, 0);
});

// ---------------------------------------------------------------------------
// Required capabilities and context window
// ---------------------------------------------------------------------------

const CAP_MODEL = Object.freeze({
  ...MODEL,
  capabilities: ['summarize', 'json'],
  contextTokens: 4096,
});

test('a supported required capability allows local routing', () => {
  const report = route({
    model: CAP_MODEL,
    requests: [req('a', { requiredCapabilities: ['summarize'] })],
  });
  assert.equal(report.decisions[0].route, 'local');
});

test('a missing required capability escalates required_capability_unsupported', () => {
  const report = route({
    model: CAP_MODEL,
    requests: [req('a', { requiredCapabilities: ['tool_use'] })],
  });
  assert.equal(report.decisions[0].route, 'escalate');
  assert.equal(report.decisions[0].reasonCode, RC.ESCALATE_REQUIRED_CAPABILITY_UNSUPPORTED);
  assert.match(report.decisions[0].detail, /missing_capability:tool_use/);
});

test('required capabilities without model capability metadata block capability_evidence_missing', () => {
  const report = route({ requests: [req('a', { requiredCapabilities: ['summarize'] })] });
  assert.equal(report.decisions[0].route, 'blocked');
  assert.equal(report.decisions[0].reasonCode, RC.BLOCKED_CAPABILITY_EVIDENCE_MISSING);
});

test('contextTokens above the model context window escalates context_window_insufficient', () => {
  const report = route({
    model: CAP_MODEL,
    requests: [req('a', { contextTokens: 8192 })],
  });
  assert.equal(report.decisions[0].route, 'escalate');
  assert.equal(report.decisions[0].reasonCode, RC.ESCALATE_CONTEXT_WINDOW_INSUFFICIENT);
  assert.match(report.decisions[0].detail, /required_context_tokens=8192;available_context_tokens=4096/);
});

test('contextTokens without model context metadata blocks context_window_unknown', () => {
  const report = route({ requests: [req('a', { contextTokens: 100 })] });
  assert.equal(report.decisions[0].route, 'blocked');
  assert.equal(report.decisions[0].reasonCode, RC.BLOCKED_CONTEXT_WINDOW_UNKNOWN);
});

test('contextTokens equal to the context window is allowed and contextTokensPerSlot is accepted as window metadata', () => {
  const report = route({
    model: { ...MODEL, contextTokensPerSlot: 2048 },
    requests: [
      req('a', { contextTokens: 2048 }),
      req('b', { contextTokens: 2049, priority: 5 }),
    ],
  });
  assert.equal(decisionOf(report, 'a').route, 'local');
  assert.equal(decisionOf(report, 'b').route, 'escalate');
  assert.equal(decisionOf(report, 'b').reasonCode, RC.ESCALATE_CONTEXT_WINDOW_INSUFFICIENT);
});

// ---------------------------------------------------------------------------
// Capacity admission (supplied concurrency-plan shape or compact object)
// ---------------------------------------------------------------------------

test('missing capacity blocks eligible tasks with capacity_evidence_missing', () => {
  const report = route({ capacity: null, requests: [req('a')] });
  assert.equal(report.decisions[0].route, 'blocked');
  assert.equal(report.decisions[0].reasonCode, RC.BLOCKED_CAPACITY_EVIDENCE_MISSING);
  assert.equal(report.counts.local, 0);
  assert.ok(report.globalGates.some((gate) => gate.reasonCode === RC.BLOCKED_CAPACITY_EVIDENCE_MISSING));
});

test('capacity blocked by CI queues quality-qualified tasks with queue_ci_priority', () => {
  const report = route({
    requests: [req('a'), req('b', { priority: 5 })],
    capacity: {
      blocked: true,
      slotsAllowed: 0,
      blocker: { reasonCode: 'defer_ci_priority', detail: 'ci_running=1;ci_pending=0' },
    },
  });
  assert.equal(report.counts.queue, 2);
  assert.equal(report.counts.local, 0);
  const first = decisionOf(report, 'a');
  assert.equal(first.route, 'queue');
  assert.equal(first.reasonCode, RC.QUEUE_CI);
  assert.equal(first.detail, 'ci_running=1;ci_pending=0');
  assert.equal(first.queuePosition, 1);
  const second = decisionOf(report, 'b');
  assert.equal(second.queuePosition, 2);
  assert.deepEqual(report.queueOrder, ['a', 'b']);
  assert.equal(report.admissionOrder.length, 0);
});

test('memory, Kiorly, thermal, power, backpressure and capacity blockers queue with distinct reasons', () => {
  const cases = [
    ['defer_memory', RC.QUEUE_MEMORY, 'below_memory_floor'],
    ['defer_kiorly_priority', RC.QUEUE_KIORLY, 'kiorly_active'],
    ['defer_thermal', RC.QUEUE_THERMAL, 'thermal_serious'],
    ['defer_power', RC.QUEUE_POWER, 'on_battery_not_allowed'],
    ['defer_backpressure', RC.QUEUE_BACKPRESSURE, 'queue_depth_exceeded'],
    ['defer_capacity', RC.QUEUE_CAPACITY, 'cpu_load_per_core'],
  ];
  for (const [blockerCode, expectedReason, detail] of cases) {
    const report = route({
      requests: [req('a')],
      capacity: { blocked: true, slotsAllowed: 0, blocker: { reasonCode: blockerCode, detail } },
    });
    const decision = report.decisions[0];
    assert.equal(decision.route, 'queue', blockerCode);
    assert.equal(decision.reasonCode, expectedReason, blockerCode);
    assert.equal(decision.detail, detail, blockerCode);
    assert.equal(decision.queuePosition, 1, blockerCode);
  }
});

test('capacity blockers that are not temporary block instead of queueing', () => {
  const cases = [
    ['defer_unknown_telemetry', RC.BLOCKED_CAPACITY_TELEMETRY_UNKNOWN],
    ['defer_device_not_eligible', RC.BLOCKED_CAPACITY_DEVICE_NOT_ELIGIBLE],
    ['defer_incompatible', RC.BLOCKED_CAPACITY_DEVICE_INCOMPATIBLE],
    ['defer_unknown_model', RC.BLOCKED_CAPACITY_MODEL_UNKNOWN],
    ['defer_model_quality', RC.BLOCKED_CAPACITY_QUALITY_GATE],
    ['defer_invalid_request', RC.BLOCKED_CAPACITY_INVALID_REQUEST],
  ];
  for (const [blockerCode, expectedReason] of cases) {
    const report = route({
      requests: [req('a')],
      capacity: { blocked: true, slotsAllowed: 0, blocker: { reasonCode: blockerCode, detail: 'x' } },
    });
    const decision = report.decisions[0];
    assert.equal(decision.route, 'blocked', blockerCode);
    assert.equal(decision.reasonCode, expectedReason, blockerCode);
    assert.equal(decision.queuePosition, null, blockerCode);
  }
});

test('an unmapped capacity blocker fails closed as capacity_blocked_unknown', () => {
  const report = route({
    requests: [req('a')],
    capacity: { blocked: true, slotsAllowed: 0, blocker: { reasonCode: 'defer_unknown_thing', detail: 'weird' } },
  });
  assert.equal(report.decisions[0].route, 'blocked');
  assert.equal(report.decisions[0].reasonCode, RC.BLOCKED_CAPACITY_BLOCKED_UNKNOWN);
  assert.match(report.decisions[0].detail, /unmapped_capacity_blocker:defer_unknown_thing;weird/);
});

test('capacity model and device mismatches block', () => {
  const modelMismatch = route({
    requests: [req('a')],
    capacity: { slotsAllowed: 2, slotsUsed: 0, modelId: 'other-model' },
  });
  assert.equal(modelMismatch.decisions[0].route, 'blocked');
  assert.equal(modelMismatch.decisions[0].reasonCode, RC.BLOCKED_CAPACITY_MODEL_MISMATCH);

  const deviceMismatch = route({
    requests: [req('a')],
    capacity: { slotsAllowed: 2, slotsUsed: 0, deviceId: 'device-a' },
  });
  assert.equal(deviceMismatch.decisions[0].route, 'blocked');
  assert.equal(deviceMismatch.decisions[0].reasonCode, RC.BLOCKED_CAPACITY_DEVICE_MISMATCH);
});

test('malformed capacity reports throw invalid_capacity', () => {
  assertRouterError(() => route({ capacity: 'nope' }), 'invalid_capacity');
  assertRouterError(() => route({ capacity: { slotsAllowed: -1 } }), 'invalid_capacity');
  assertRouterError(() => route({ capacity: { slotsAllowed: 2, slotsUsed: -1 } }), 'invalid_capacity');
  assertRouterError(() => route({ capacity: { slotsAllowed: 2, slotsFree: -1 } }), 'invalid_capacity');
  assertRouterError(() => route({ capacity: { blocked: true, slotsAllowed: 0, blocker: {} } }), 'invalid_capacity');
  assertRouterError(() => route({ capacity: { slotsAllowed: 2, format: 'other-plan' } }), 'invalid_capacity');
});

test('zero free slots queue all eligible tasks in priority order with a queuePosition', () => {
  const zeroAllowed = route({ requests: [req('a')], capacity: { slotsAllowed: 0, slotsUsed: 0 } });
  assert.equal(zeroAllowed.decisions[0].route, 'queue');
  assert.equal(zeroAllowed.decisions[0].reasonCode, RC.QUEUE_CAPACITY);
  assert.equal(zeroAllowed.decisions[0].queuePosition, 1);

  const allUsed = route({
    requests: [req('a', { priority: 1 }), req('b', { priority: 5 })],
    capacity: { slotsAllowed: 2, slotsUsed: 2 },
  });
  assert.equal(allUsed.counts.queue, 2);
  assert.equal(allUsed.counts.local, 0);
  assert.deepEqual(allUsed.queueOrder, ['b', 'a']);
  assert.equal(decisionOf(allUsed, 'b').queuePosition, 1);
  assert.equal(decisionOf(allUsed, 'a').queuePosition, 2);
});

test('slotsUsed consumes capacity before admission', () => {
  const report = route({
    requests: [
      req('a', { priority: 30 }),
      req('b', { priority: 20 }),
      req('c', { priority: 10 }),
    ],
    capacity: { slotsAllowed: 2, slotsUsed: 1 },
  });
  assert.equal(report.counts.local, 1);
  assert.equal(report.counts.queue, 2);
  assert.deepEqual(report.admissionOrder, ['a']);
  assert.deepEqual(report.queueOrder, ['b', 'c']);
  assert.equal(report.slotAccounting.slotsFreeAtStart, 1);
  assert.equal(report.slotAccounting.slotsFreeAfterAdmission, 0);
  assert.equal(report.slotAccounting.overAssigned, false);
});

test('local assignments never exceed available slots; first N eligible tasks are local and the rest queue', () => {
  const report = route({
    requests: [
      req('t1', { priority: 50 }),
      req('t2', { priority: 40 }),
      req('t3', { priority: 30 }),
      req('t4', { priority: 20 }),
      req('t5', { priority: 10 }),
    ],
    capacity: { slotsAllowed: 2, slotsUsed: 0 },
  });
  assert.equal(report.counts.local, 2);
  assert.equal(report.counts.queue, 3);
  assert.deepEqual(report.admissionOrder, ['t1', 't2']);
  assert.deepEqual(report.queueOrder, ['t3', 't4', 't5']);
  assert.equal(report.counts.local <= 2, true);
  assert.equal(report.slotAccounting.overAssigned, false);
  assert.equal(report.slotAccounting.slotsFreeAfterAdmission, 0);
  for (const item of report.decisions) {
    if (item.route === 'local') assert.equal(item.admissionRank !== null, true);
    if (item.route === 'queue') assert.equal(item.queuePosition !== null, true);
  }
});

test('a smaller supplied slotsFree is respected (min with slotsAllowed - slotsUsed)', () => {
  const report = route({
    requests: [req('a'), req('b', { priority: 5 })],
    capacity: { slotsAllowed: 4, slotsUsed: 1, slotsFree: 1 },
  });
  assert.equal(report.capacity.slotsFreeAtStart, 1);
  assert.equal(report.counts.local, 1);
  assert.equal(report.counts.queue, 1);
  assert.equal(report.slotAccounting.slotsFreeAfterAdmission, 0);
});

test('a saturated capacity queue routes candidates to queue with queue_backpressure', () => {
  const report = route({
    requests: [req('a')],
    capacity: { slotsAllowed: 2, slotsUsed: 0, queue: { saturated: true } },
  });
  assert.equal(report.decisions[0].route, 'queue');
  assert.equal(report.decisions[0].reasonCode, RC.QUEUE_BACKPRESSURE);
  assert.equal(report.decisions[0].detail, 'capacity_queue_saturated');
  assert.equal(report.capacity.backpressure, true);
});

test('an actual planLocalModelConcurrency report drives capacity admission and local routing', () => {
  const plan = planLocalModelConcurrency({
    now: NOW,
    device: deviceB(),
    model: concurrencyModel(),
    requests: [],
  });
  assert.equal(plan.blocked, false);
  assert.equal(plan.slotsAllowed, 2);
  assert.equal(plan.format, 'shall-local-model-concurrency-plan');

  const report = route({
    requests: [req('a', { priority: 30 }), req('b', { priority: 20 }), req('c', { priority: 10 })],
    capacity: plan,
  });
  assert.equal(report.counts.local, 2);
  assert.equal(report.counts.queue, 1);
  assert.deepEqual(report.admissionOrder, ['a', 'b']);
  assert.deepEqual(report.queueOrder, ['c']);
  assert.equal(report.capacity.format, 'shall-local-model-concurrency-plan');
  assert.equal(report.capacity.slotsAllowed, 2);
});

test('an actual concurrency plan blocked by running CI queues with queue_ci_priority', () => {
  const plan = planLocalModelConcurrency({
    now: NOW,
    device: deviceB({ ci: { running: 1, pending: 0 } }),
    model: concurrencyModel(),
    requests: [],
  });
  assert.equal(plan.blocked, true);
  assert.equal(plan.blocker.reasonCode, 'defer_ci_priority');
  const report = route({ requests: [req('a')], capacity: plan });
  assert.equal(report.decisions[0].route, 'queue');
  assert.equal(report.decisions[0].reasonCode, RC.QUEUE_CI);
  assert.equal(report.decisions[0].detail, 'ci_running=1;ci_pending=0');
});

test('an actual concurrency plan blocked by memory queues with queue_memory', () => {
  const plan = planLocalModelConcurrency({
    now: NOW,
    device: deviceB({ availableMemoryBytes: 4 * GIB + 1_000_000 }),
    model: concurrencyModel(),
    requests: [],
  });
  assert.equal(plan.blocked, true);
  assert.equal(plan.blocker.reasonCode, 'defer_memory');
  const report = route({ requests: [req('a')], capacity: plan });
  assert.equal(report.decisions[0].route, 'queue');
  assert.equal(report.decisions[0].reasonCode, RC.QUEUE_MEMORY);
  assert.equal(report.decisions[0].detail, 'model_exceeds_memory_budget');
});

test('a same-request concurrency plan is honoured: admit outcomes are local, the deferred overflow is queued', () => {
  const planRequests = [
    { id: 'a', taskClass: 'repo_summary', priority: 30 },
    { id: 'b', taskClass: 'repo_summary', priority: 20 },
    { id: 'c', taskClass: 'repo_summary', priority: 10 },
  ];
  const plan = planLocalModelConcurrency({
    now: NOW,
    device: deviceB(),
    model: concurrencyModel(),
    requests: planRequests,
  });
  assert.equal(plan.slotsAllowed, 2);
  assert.equal(plan.slotsUsed, 2);
  assert.equal(plan.slotsFree, 0);
  assert.deepEqual(
    plan.decisions.map((entry) => [entry.requestId, entry.outcome]),
    [['a', 'admit'], ['b', 'admit'], ['c', 'defer']],
  );

  const report = route({
    requests: planRequests.map((entry) => req(entry.id, { priority: entry.priority })),
    capacity: plan,
  });
  assert.equal(report.capacity.decisionsProvided, true);
  assert.equal(report.capacity.decisionCount, 3);
  assert.equal(report.counts.local, 2);
  assert.equal(report.counts.queue, 1);
  assert.deepEqual(report.admissionOrder, ['a', 'b']);
  assert.deepEqual(report.queueOrder, ['c']);
  assert.equal(decisionOf(report, 'a').route, 'local');
  assert.equal(decisionOf(report, 'c').route, 'queue');
  assert.equal(decisionOf(report, 'c').reasonCode, RC.QUEUE_CAPACITY);
  assert.equal(decisionOf(report, 'c').detail, 'slots_busy_at_cap');
  assert.equal(report.slotAccounting.localAdmittedByCapacityDecision, 2);
  assert.equal(report.slotAccounting.localAdmittedFromFreeSlots, 0);
  assert.equal(report.slotAccounting.overAssigned, false);
});

test('a continue capacity decision is admitted without spending slotsFree', () => {
  const report = route({
    requests: [req('a')],
    capacity: {
      slotsAllowed: 1,
      slotsUsed: 1,
      decisions: [{ requestId: 'a', outcome: 'continue', reasonCode: 'continue_shared_model_slot', detail: null }],
    },
  });
  assert.equal(report.decisions[0].route, 'local');
  assert.equal(report.slotAccounting.localAdmittedByCapacityDecision, 1);
  assert.equal(report.slotAccounting.slotsFreeAfterAdmission, 0);
  assert.equal(report.slotAccounting.overAssigned, false);
});

test('capacity admission decisions cannot over-assign beyond slotsAllowed on an inconsistent report', () => {
  const report = route({
    requests: [req('a', { priority: 20 }), req('b', { priority: 10 })],
    capacity: {
      slotsAllowed: 1,
      slotsUsed: 1,
      decisions: [
        { requestId: 'a', outcome: 'admit', reasonCode: 'admit_shared_model_slot', detail: null },
        { requestId: 'b', outcome: 'admit', reasonCode: 'admit_shared_model_slot', detail: null },
      ],
    },
  });
  assert.equal(report.counts.local, 1);
  assert.equal(report.counts.queue, 1);
  assert.equal(decisionOf(report, 'a').route, 'local');
  assert.equal(decisionOf(report, 'b').route, 'queue');
  assert.match(decisionOf(report, 'b').detail, /capacity_admission_would_exceed_slots_allowed/);
  assert.equal(report.slotAccounting.overAssigned, false);
  assert.equal(report.slotAccounting.localAdmittedByCapacityDecision, 1);
});

test('per-request capacity decisions map defer reasons and unknown outcomes fail closed', () => {
  const memory = route({
    requests: [req('a')],
    capacity: {
      slotsAllowed: 2,
      slotsUsed: 0,
      decisions: [{ requestId: 'a', outcome: 'defer', reasonCode: 'defer_memory', detail: 'memory_budget_exhausted' }],
    },
  });
  assert.equal(memory.decisions[0].route, 'queue');
  assert.equal(memory.decisions[0].reasonCode, RC.QUEUE_MEMORY);
  assert.equal(memory.decisions[0].detail, 'memory_budget_exhausted');

  const unknownOutcome = route({
    requests: [req('a')],
    capacity: {
      slotsAllowed: 2,
      slotsUsed: 0,
      decisions: [{ requestId: 'a', outcome: 'mystery', reasonCode: null, detail: null }],
    },
  });
  assert.equal(unknownOutcome.decisions[0].route, 'blocked');
  assert.equal(unknownOutcome.decisions[0].reasonCode, RC.BLOCKED_CAPACITY_BLOCKED_UNKNOWN);
  assert.match(unknownOutcome.decisions[0].detail, /unknown_capacity_decision_outcome:mystery/);

  const unknownReason = route({
    requests: [req('a')],
    capacity: {
      slotsAllowed: 2,
      slotsUsed: 0,
      decisions: [{ requestId: 'a', outcome: 'defer', reasonCode: 'defer_unknown_thing', detail: 'weird' }],
    },
  });
  assert.equal(unknownReason.decisions[0].route, 'blocked');
  assert.equal(unknownReason.decisions[0].reasonCode, RC.BLOCKED_CAPACITY_BLOCKED_UNKNOWN);
});

// ---------------------------------------------------------------------------
// Dependencies
// ---------------------------------------------------------------------------

test('an in-batch dependency that is not completed blocks the dependent and consumes no slot', () => {
  const report = route({
    requests: [req('a'), req('b', { dependsOn: ['a'] })],
    capacity: { slotsAllowed: 2, slotsUsed: 0 },
  });
  assert.equal(decisionOf(report, 'a').route, 'local');
  const dependent = decisionOf(report, 'b');
  assert.equal(dependent.route, 'blocked');
  assert.equal(dependent.reasonCode, RC.BLOCKED_DEPENDENCY_UNMET);
  assert.deepEqual(dependent.blockedBy, ['a']);
  assert.equal(dependent.queuePosition, null);
  assert.equal(report.counts.local, 1);
  assert.equal(report.counts.blocked, 1);
  assert.equal(report.slotAccounting.slotsFreeAfterAdmission, 1);
});

test('completedTaskIds satisfies a dependency and allows local routing', () => {
  const report = route({
    requests: [req('a'), req('b', { dependsOn: ['a'] })],
    state: { completedTaskIds: ['a'] },
    capacity: { slotsAllowed: 2, slotsUsed: 0 },
  });
  assert.equal(decisionOf(report, 'a').route, 'local');
  assert.equal(decisionOf(report, 'b').route, 'local');
  assert.deepEqual(report.admissionOrder, ['a', 'b']);

  const external = route({
    requests: [req('only', { dependsOn: ['prep'] })],
    state: { completedTaskIds: ['prep'] },
  });
  assert.equal(external.decisions[0].route, 'local');
});

test('an unknown dependency blocks with dependency_unknown', () => {
  const report = route({ requests: [req('a', { dependsOn: ['ghost'] })] });
  const decision = report.decisions[0];
  assert.equal(decision.route, 'blocked');
  assert.equal(decision.reasonCode, RC.BLOCKED_DEPENDENCY_UNKNOWN);
  assert.deepEqual(decision.blockedBy, ['ghost']);
  assert.match(decision.detail, /unknown_dependency:ghost/);
});

test('a dependency outside the batch is met when listed as completed and unknown otherwise', () => {
  const unknown = route({ requests: [req('only', { dependsOn: ['prep'] })] });
  assert.equal(unknown.decisions[0].reasonCode, RC.BLOCKED_DEPENDENCY_UNKNOWN);
  const completed = route({
    requests: [req('only', { dependsOn: ['prep'] })],
    state: { completedTaskIds: ['prep'] },
  });
  assert.equal(completed.decisions[0].route, 'local');
});

test('a dependency cycle blocks every member with dependency_cycle', () => {
  const report = route({
    requests: [
      req('a', { dependsOn: ['b'] }),
      req('b', { dependsOn: ['a'] }),
    ],
  });
  for (const item of report.decisions) {
    assert.equal(item.route, 'blocked');
    assert.equal(item.reasonCode, RC.BLOCKED_DEPENDENCY_CYCLE);
    assert.equal(item.queuePosition, null);
  }
  assert.equal(report.counts.blocked, 2);
});

test('topologicalOrder and topologicalRank place dependencies before dependents', () => {
  const report = route({
    requests: [
      req('a', { priority: 1 }),
      req('b', { priority: 100, dependsOn: ['a'] }),
      req('c', { priority: 50, dependsOn: ['b'] }),
    ],
  });
  assert.deepEqual(report.topologicalOrder, ['a', 'b', 'c']);
  assert.equal(decisionOf(report, 'a').topologicalRank, 0);
  assert.equal(decisionOf(report, 'b').topologicalRank, 1);
  assert.equal(decisionOf(report, 'c').topologicalRank, 2);
  assert.equal(decisionOf(report, 'b').reasonCode, RC.BLOCKED_DEPENDENCY_UNMET);
  assert.equal(decisionOf(report, 'c').reasonCode, RC.BLOCKED_DEPENDENCY_UNMET);
});

// ---------------------------------------------------------------------------
// Priority aging, fairness and deterministic ordering
// ---------------------------------------------------------------------------

test('higher effective priority is admitted first and equal priorities fall back to taskId', () => {
  const report = route({
    requests: [
      req('a', { priority: 5 }),
      req('b', { priority: 10 }),
      req('c', { priority: 10 }),
    ],
    capacity: { slotsAllowed: 2, slotsUsed: 0 },
  });
  assert.deepEqual(report.admissionOrder, ['b', 'c']);
  assert.deepEqual(report.queueOrder, ['a']);
  assert.equal(decisionOf(report, 'a').queuePosition, 1);
});

test('aging boost lets an older lower-priority task overtake a newer higher-priority one', () => {
  const report = route({
    requests: [req('low', { priority: 5 }), req('high', { priority: 50 })],
    state: { seen: { low: { firstSeenAt: NOW - 600_000 } } },
    capacity: { slotsAllowed: 1, slotsUsed: 0 },
  });
  const low = decisionOf(report, 'low');
  const high = decisionOf(report, 'high');
  assert.equal(low.agingBoost, 100);
  assert.equal(low.effectivePriority, 105);
  assert.equal(high.effectivePriority, 50);
  assert.equal(low.route, 'local');
  assert.equal(high.route, 'queue');
  assert.deepEqual(report.admissionOrder, ['low']);
});

test('queuedAt supplies initial wait time and earns deterministic aging', () => {
  const report = route({
    requests: [
      req('old', { priority: 20, queuedAt: NOW - 180_000 }),
      req('new', { priority: 45 }),
    ],
    capacity: { slotsAllowed: 1, slotsUsed: 0 },
  });
  const old = decisionOf(report, 'old');
  assert.equal(old.waitedMs, 180_000);
  assert.equal(old.agingBoost, 30);
  assert.equal(old.effectivePriority, 50);
  assert.equal(old.firstSeenAt, NOW - 180_000);
  assert.equal(old.route, 'local');
  assert.equal(decisionOf(report, 'new').route, 'queue');
});

test('state round-trip preserves firstSeenAt and increases the aging boost on a later tick', () => {
  const first = route({
    requests: [req('a')],
    capacity: { slotsAllowed: 0, slotsUsed: 0 },
  });
  assert.equal(first.decisions[0].route, 'queue');
  assert.equal(first.state.seen.a.firstSeenAt, NOW);
  assert.equal(first.state.version, LOCAL_MODEL_TASK_ROUTER_STATE_VERSION);

  const later = NOW + 120_000;
  const second = route({
    now: later,
    requests: [req('a')],
    state: first.state,
    capacity: { slotsAllowed: 1, slotsUsed: 0 },
  });
  const decision = second.decisions[0];
  assert.equal(decision.firstSeenAt, NOW);
  assert.equal(decision.waitedMs, 120_000);
  assert.equal(decision.agingBoost, 20);
  assert.equal(decision.effectivePriority, 30);
  assert.equal(decision.route, 'local');
  assert.equal(second.state.seen.a.firstSeenAt, NOW);
});

test('starved is true at or beyond the starvation deadline', () => {
  const report = route({
    requests: [req('a', { queuedAt: NOW - 300_000 })],
    capacity: { slotsAllowed: 1, slotsUsed: 0 },
  });
  const decision = report.decisions[0];
  assert.equal(decision.waitedMs, 300_000);
  assert.equal(decision.starved, true);
});

test('malformed state.seen entries are ignored while valid aging carries', () => {
  const report = route({
    requests: [req('a', { priority: 5 }), req('b', { priority: 5 })],
    state: { seen: { a: { firstSeenAt: NaN }, b: { firstSeenAt: NOW - 600_000 } } },
    capacity: { slotsAllowed: 1, slotsUsed: 0 },
  });
  const a = decisionOf(report, 'a');
  const b = decisionOf(report, 'b');
  assert.equal(a.firstSeenAt, NOW);
  assert.equal(b.firstSeenAt, NOW - 600_000);
  assert.equal(b.effectivePriority, 105);
  assert.equal(b.route, 'local');
  assert.equal(a.route, 'queue');
});

// ---------------------------------------------------------------------------
// Counts, barriers, rationale, state
// ---------------------------------------------------------------------------

test('counts, byRoute, admissionOrder, queueOrder, barriers and routingRationale are mutually consistent', () => {
  const report = route({
    requests: [
      req('a'),
      req('b', { taskClass: 'codegen', priority: 50 }),
      req('c', { priority: 1 }),
      req('d', { dependsOn: ['a'] }),
    ],
    capacity: { slotsAllowed: 1, slotsUsed: 0 },
  });
  assert.deepEqual(report.counts, {
    requested: 4,
    considered: 4,
    local: 1,
    queue: 1,
    escalate: 1,
    blocked: 1,
  });
  assert.deepEqual(report.byRoute.local, ['a']);
  assert.deepEqual(report.byRoute.queue, ['c']);
  assert.deepEqual(report.byRoute.escalate, ['b']);
  assert.deepEqual(report.byRoute.blocked, ['d']);
  assert.deepEqual(report.admissionOrder, ['a']);
  assert.deepEqual(report.queueOrder, ['c']);
  assert.equal(report.decisions.length, 4);
  assert.deepEqual(report.decisions.map((item) => item.taskId), ['a', 'b', 'c', 'd']);
  assert.equal(report.globalGates.length, 0);
  assert.deepEqual(report.barriers.map((barrier) => barrier.reasonCode).sort(), [
    RC.BLOCKED_DEPENDENCY_UNMET,
    RC.ESCALATE_QUALITY_EVIDENCE_INSUFFICIENT,
    RC.QUEUE_CAPACITY,
  ]);
  for (const barrier of report.barriers) {
    assert.equal(barrier.count, barrier.taskIds.length);
    assert.ok(barrier.taskIds.length >= 1);
  }
  assert.equal(report.routingRationale.decisions.length, 4);
  assert.equal(report.routingRationale.decisions.filter((line) => line.includes('local_admitted_quality_and_capacity')).length, 1);
  assert.ok(report.routingRationale.ageFormula.includes('effectivePriority'));
  assert.ok(report.routingRationale.orderingRule.includes('effectivePriority desc'));
  for (const item of report.decisions) {
    assert.equal(typeof item.explanation, 'string');
    assert.ok(item.explanation.includes(item.reasonCode));
    assert.equal(item.recommendation !== null, true);
  }
  assert.equal(report.slotAccounting.slotsAllowed, 1);
  assert.equal(report.slotAccounting.slotsUsedAtStart, 0);
  assert.equal(report.slotAccounting.slotsFreeAtStart, 1);
  assert.equal(report.slotAccounting.localAssigned, 1);
  assert.equal(report.slotAccounting.slotsFreeAfterAdmission, 0);
  assert.equal(report.slotAccounting.overAssigned, false);
  assert.equal(report.limits.maxLocalAssignments, 1);
});

test('next state carries seen entries and completedTaskIds deterministically sorted', () => {
  const report = route({
    requests: [req('a'), req('b', { priority: 5 })],
    state: { completedTaskIds: ['zeta', 'alpha', 'zeta'] },
    capacity: { slotsAllowed: 2, slotsUsed: 0 },
  });
  assert.deepEqual(Object.keys(report.state.seen), ['a', 'b']);
  assert.deepEqual(report.state.seen.a, { firstSeenAt: NOW });
  assert.deepEqual(report.state.completedTaskIds, ['alpha', 'zeta']);
  assert.equal(report.state.deviceId, 'device-b');
  assert.equal(report.state.modelId, MODEL.id);
  assert.equal(report.state.updatedAt, NOW);
});

test('local decisions carry the model and quality/capacity basis while non-local decisions do not select a model', () => {
  const report = route({ requests: [req('a'), req('b', { taskClass: 'docs_prep' })] });
  const local = decisionOf(report, 'a');
  assert.deepEqual(local.selectedModel, { id: MODEL.id, digest: MODEL.digest });
  assert.equal(local.qualityBasis.qualified, true);
  assert.deepEqual(local.capacityBasis, { slotsAllowed: 2, slotsUsed: 0, slotsFree: 2 });
  const escalated = decisionOf(report, 'b');
  assert.equal(escalated.route, 'escalate');
  assert.equal(escalated.selectedModel, null);
  assert.equal(escalated.admissionRank, null);
  assert.equal(escalated.queuePosition, null);
  assert.equal(escalated.recommendation, 'escalate_to_stronger_model_or_gather_evidence');
});
