// W813 — pure delivery-evidence helpers: strict mapping validation and
// derivation of criterion check results / negative-control outcomes ONLY from
// the actual measured CI result (never a request-supplied boolean).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  V7_MERGE_TRAIN_DELIVERY_EVIDENCE_SCHEMA,
  mergeTrainCriterionCheckName,
  mergeTrainCriterionGateId,
  normalizeDeliveryEvidenceSubmission,
  deliveryEvidenceAuthorizationBlockers,
  buildAttemptDeliveryEvidence,
} from '../src/mergeTrainDeliveryEvidence.js';

const SHA = (c) => c.repeat(40);
const TREE = (c) => c.repeat(40);

const commands = [
  { id: 'unit', category: 'test', argv: ['node', '--test', 'a.test.mjs'], timeoutMs: 1000, expectExitCode: 0 },
  { id: 'neg-a', category: 'test', argv: ['node', '--test', 'neg-a.test.mjs'], timeoutMs: 1000, expectExitCode: 1 },
  { id: 'neg-bad', category: 'test', argv: ['node', '--test', 'neg-bad.test.mjs'], timeoutMs: 1000, expectExitCode: 0 },
];

const runA = {
  runId: 'lr_a',
  tasks: [{
    id: 'task-impl', identity: 'engineer-1', attempt: 1,
    acceptanceCriteria: [
      { id: 'crit-artifact-0', verification: { type: 'artifact_sha256', name: 'a.txt', sha256: 'a'.repeat(64) } },
      { id: 'crit-tests', verification: { type: 'test', name: 't', command: 'node --test a.test.mjs', expectExitCode: 0 } },
    ],
  }],
  integration: { changedFiles: ['a.txt', 'a.test.mjs'] },
};
const runB = {
  runId: 'lr_b',
  tasks: [{
    id: 'task-impl', identity: 'engineer-2', attempt: 1,
    acceptanceCriteria: [
      { id: 'crit-artifact-0', verification: { type: 'artifact_sha256', name: 'b.txt', sha256: 'b'.repeat(64) } },
      { id: 'crit-tests', verification: { type: 'test', name: 't', command: 'node --test b.test.mjs', expectExitCode: 0 } },
    ],
  }],
  integration: { changedFiles: ['b.txt', 'b.test.mjs'] },
};

const entries = [
  { candidateId: 'cand-a', candidateSha: SHA('1'), treeHash: TREE('2'), runId: 'lr_a' },
  { candidateId: 'cand-b', candidateSha: SHA('3'), treeHash: TREE('4'), runId: 'lr_b' },
];
const runsByRunId = new Map([['lr_a', runA], ['lr_b', runB]]);
const runsByCandidate = { 'cand-a': runA, 'cand-b': runB };
const validBody = {
  criteria: [
    { runId: 'lr_a', taskId: 'task-impl', criterionId: 'crit-tests', commandId: 'unit' },
    { runId: 'lr_b', taskId: 'task-impl', criterionId: 'crit-tests', commandId: 'unit' },
  ],
  negativeControls: [
    { runId: 'lr_a', taskId: 'task-impl', criterionId: 'crit-artifact-0', commandId: 'neg-a' },
    { runId: 'lr_a', taskId: 'task-impl', criterionId: 'crit-tests', commandId: 'neg-a' },
    { runId: 'lr_b', taskId: 'task-impl', criterionId: 'crit-artifact-0', commandId: 'neg-a' },
    { runId: 'lr_b', taskId: 'task-impl', criterionId: 'crit-tests', commandId: 'neg-a' },
  ],
};

function codeOf(fn) { try { fn(); } catch (error) { return error.code; } return null; }

test('W813 delivery-evidence mapping: strict allowlist, complete coverage, trusted command ids and negative-control expectations', () => {
  const normalized = normalizeDeliveryEvidenceSubmission({ body: validBody, commands, entries, runsByRunId });
  assert.equal(normalized.criteria.length, 2);
  assert.equal(normalized.negativeControls.length, 4);
  assert.equal(codeOf(() => normalizeDeliveryEvidenceSubmission({
    body: { ...validBody, criteria: validBody.criteria.slice(0, 1) }, commands, entries, runsByRunId,
  })), 'merge_train/delivery_evidence_incomplete_criteria');
  assert.equal(codeOf(() => normalizeDeliveryEvidenceSubmission({
    body: { ...validBody, criteria: validBody.criteria.map((row, i) => (i === 0 ? { ...row, commandId: 'missing' } : row)) },
    commands, entries, runsByRunId,
  })), 'merge_train/delivery_evidence_unknown_command');
  assert.equal(codeOf(() => normalizeDeliveryEvidenceSubmission({
    body: { ...validBody, criteria: validBody.criteria.map((row, i) => (i === 0 ? { ...row, criterionId: 'missing' } : row)) },
    commands, entries, runsByRunId,
  })), 'merge_train/delivery_evidence_unknown_criterion');
  assert.equal(codeOf(() => normalizeDeliveryEvidenceSubmission({
    body: { ...validBody, criteria: [...validBody.criteria, validBody.criteria[0]] }, commands, entries, runsByRunId,
  })), 'merge_train/delivery_evidence_duplicate_mapping');
  assert.equal(codeOf(() => normalizeDeliveryEvidenceSubmission({
    body: { ...validBody, negativeControls: validBody.negativeControls.slice(0, 3) }, commands, entries, runsByRunId,
  })), 'merge_train/delivery_evidence_missing_negative_control');
  assert.equal(codeOf(() => normalizeDeliveryEvidenceSubmission({
    body: { ...validBody, negativeControls: validBody.negativeControls.map((row, i) => (i === 0 ? { ...row, commandId: 'neg-bad' } : row)) },
    commands, entries, runsByRunId,
  })), 'merge_train/delivery_evidence_negative_control_expects_success');
  // A request can never pass a verdict/boolean: the allowlist rejects unknown row keys.
  assert.equal(codeOf(() => normalizeDeliveryEvidenceSubmission({
    body: { ...validBody, criteria: validBody.criteria.map((row, i) => (i === 0 ? { ...row, passed: true } : row)) },
    commands, entries, runsByRunId,
  })), 'merge_train/delivery_evidence_mapping_field');
  assert.equal(mergeTrainCriterionCheckName('lr_a', 'task-impl', 'crit-tests'), 'criterion:lr_a:task-impl:crit-tests');
  assert.equal(mergeTrainCriterionGateId('task-impl', 'crit-tests'), 'lifecycle:task-impl:crit-tests');
});

test('W813 delivery-evidence authorization blockers: exact queue/base/policy/review/config/candidate-set/TTL binding', () => {
  const authorization = {
    schema: V7_MERGE_TRAIN_DELIVERY_EVIDENCE_SCHEMA,
    repository: '/tmp/repo', targetBranch: 'main', queueDigest: `sha256:${'a'.repeat(64)}`,
    baseSha: SHA('b'), policyDigest: `sha256:${'c'.repeat(64)}`, reviewAuthorizationId: 'mtrev_1',
    configDigest: `sha256:${'d'.repeat(64)}`, suiteId: 'suite', actorUserId: 'owner-1',
    approvedAt: '2026-12-25T10:00:00.000Z', expiresAt: '2026-12-25T10:30:00.000Z',
    entries: entries.map((entry) => ({ ...entry })),
  };
  const base = {
    authorization, repository: '/tmp/repo', targetBranch: 'main', queueDigest: authorization.queueDigest,
    baseSha: authorization.baseSha, policyDigest: authorization.policyDigest,
    reviewAuthorizationId: 'mtrev_1', configDigest: authorization.configDigest, suiteId: 'suite',
    entries: authorization.entries, nowMs: Date.parse('2026-12-25T10:05:00.000Z'), actorUserId: 'owner-1',
  };
  assert.deepEqual(deliveryEvidenceAuthorizationBlockers(base), []);
  assert.deepEqual(deliveryEvidenceAuthorizationBlockers({ ...base, authorization: null }), ['delivery_evidence_authorization_missing']);
  const cases = [
    ['queueDigest', `sha256:${'e'.repeat(64)}`, 'delivery_evidence_queue_changed'],
    ['baseSha', SHA('f'), 'delivery_evidence_base_changed'],
    ['policyDigest', `sha256:${'0'.repeat(64)}`, 'delivery_evidence_policy_changed'],
    ['reviewAuthorizationId', 'mtrev_2', 'delivery_evidence_review_changed'],
    ['configDigest', `sha256:${'1'.repeat(64)}`, 'delivery_evidence_config_changed'],
    ['suiteId', 'other-suite', 'delivery_evidence_suite_changed'],
    ['actorUserId', 'other-owner', 'delivery_evidence_actor_mismatch'],
  ];
  for (const [field, value, code] of cases) {
    assert.ok(deliveryEvidenceAuthorizationBlockers({ ...base, [field]: value }).includes(code), `${field} -> ${code}`);
  }
  assert.ok(deliveryEvidenceAuthorizationBlockers({ ...base, entries: entries.slice(0, 1) }).includes('delivery_evidence_candidate_set_changed'));
  assert.ok(deliveryEvidenceAuthorizationBlockers({ ...base, entries: [{ ...entries[0], treeHash: TREE('9') }, entries[1]] }).includes('delivery_evidence_candidate_changed'));
  assert.ok(deliveryEvidenceAuthorizationBlockers({ ...base, nowMs: Date.parse(authorization.expiresAt) + 1 }).includes('delivery_evidence_expired'));
});

function measured(overrides = {}) {
  return {
    id: 'unit', category: 'test', argv: ['node', '--test', 'a.test.mjs'], expectedExitCode: 0,
    exitCode: 0, signal: null, timedOut: false, outputLimitExceeded: false, pass: true, status: 'pass',
    startedAt: '2026-12-25T10:01:00.000Z', endedAt: '2026-12-25T10:01:01.000Z',
    ...overrides,
  };
}

function baseAttempt(ciCommands, authorizationOverride = {}) {
  const normalized = normalizeDeliveryEvidenceSubmission({ body: validBody, commands, entries, runsByRunId });
  const authorization = { suiteId: 'suite', criteria: normalized.criteria, negativeControls: normalized.negativeControls, ...authorizationOverride };
  const attemptEntries = [
    { candidateId: 'cand-a', runId: 'lr_a', appliedCommitSha: SHA('5'), appliedTreeHash: TREE('6'), parentSha: SHA('b'), sourceCommitSha: entries[0].candidateSha, sourceTreeHash: entries[0].treeHash },
  ];
  return buildAttemptDeliveryEvidence({
    authorization, ciResult: { status: 'pass', commands: ciCommands },
    commands, configDigest: `sha256:${'d'.repeat(64)}`, policyDigest: `sha256:${'c'.repeat(64)}`,
    entries: attemptEntries, runsByRunId,
  });
}

test('W813 actual measured CI derivation: criterion check passed only from the measured exit code; negative control outcome only from the measured (failing) exit', () => {
  const good = baseAttempt([measured(), measured({ id: 'neg-a', exitCode: 1, expectedExitCode: 1 })]);
  const per = good.perCandidate['cand-a'];
  assert.deepEqual(per.errors, []);
  assert.equal(per.criterionChecks.length, 1);
  assert.equal(per.criterionChecks[0].name, 'criterion:lr_a:task-impl:crit-tests');
  assert.equal(per.criterionChecks[0].passed, true);
  assert.equal(per.options.negativeControls.length, 2, 'one mandatory negative control per declared criterion (artifact + test)');
  assert.equal(per.options.negativeControls.find((c) => c.criterionId === 'lifecycle:task-impl:crit-tests').outcome, 'failed');
  assert.equal(per.options.negativeControls.find((c) => c.criterionId === 'lifecycle:task-impl:crit-artifact-0').outcome, 'failed');
  assert.match(per.options.testVersions['lifecycle:task-impl:crit-tests'], /^merge-train-ci:unit:sha256:/);
  assert.equal(per.options.bindingFacts.dependencies['git:tree'], TREE('6'));
  assert.equal(per.options.bindingFacts.dependencies['merge-train:ci-config'], `sha256:${'d'.repeat(64)}`);
  assert.equal(per.options.bindingFacts.dependencies['merge-train:policy'], `sha256:${'c'.repeat(64)}`);
  assert.deepEqual(per.options.bindingFacts.dataset['lifecycle:changed-files'], ['a.test.mjs', 'a.txt']);
  assert.deepEqual(per.options.declaredChangedFiles, ['a.test.mjs', 'a.txt']);

  // Measured criterion failure (nonzero exit when zero was expected; pass false) -> failed check, never pass.
  const failedCriterion = baseAttempt([measured({ exitCode: 1, pass: false, status: 'fail' }), measured({ id: 'neg-a', exitCode: 1, expectedExitCode: 1 })]);
  assert.equal(failedCriterion.perCandidate['cand-a'].criterionChecks[0].passed, false);

  // A negative control that did NOT actually fail is reported as "passed" -> the gate rejects negative_control_did_not_fail.
  const passingNegative = baseAttempt([measured(), measured({ id: 'neg-a', exitCode: 0, expectedExitCode: 1, pass: true, status: 'pass' })]);
  assert.equal(passingNegative.perCandidate['cand-a'].options.negativeControls.find((c) => c.criterionId === 'lifecycle:task-impl:crit-tests').outcome, 'passed');

  // An unmeasured criterion command is an explicit error and a failed check (fail closed).
  const unmeasured = baseAttempt([measured({ id: 'neg-a', exitCode: 1, expectedExitCode: 1 })]);
  assert.equal(unmeasured.perCandidate['cand-a'].criterionChecks[0].passed, false);
  assert.ok(unmeasured.perCandidate['cand-a'].errors.includes('delivery_evidence_criterion_unmeasured:task-impl:crit-tests'));

  // Missing authorization mapping cannot derive a passing check.
  const noMapping = baseAttempt([measured(), measured({ id: 'neg-a', exitCode: 1, expectedExitCode: 1 })], { criteria: [] });
  assert.equal(noMapping.perCandidate['cand-a'].criterionChecks[0].passed, false);
  assert.ok(noMapping.perCandidate['cand-a'].errors.includes('delivery_evidence_criterion_unmapped:task-impl:crit-tests'));
});

test('W821 F2 distinct-command rule: a criterion command can never also be a negative control (own criterion or cross-criterion); a distinct registered command is still accepted', () => {
  const commandsF = [
    ...commands,
    { id: 'fails', category: 'test', argv: ['node', '--test', 'c.test.mjs'], timeoutMs: 1000, expectExitCode: 1 },
    { id: 'fails-other', category: 'test', argv: ['node', '--test', 'd.test.mjs'], timeoutMs: 1000, expectExitCode: 1 },
  ];
  const runF = {
    runId: 'lr_f',
    tasks: [{
      id: 'task-impl', identity: 'engineer-1', attempt: 1,
      acceptanceCriteria: [
        { id: 'crit-fail', verification: { type: 'test', name: 't', command: 'node --test c.test.mjs', expectExitCode: 1 } },
        { id: 'crit-fail-other', verification: { type: 'test', name: 't2', command: 'node --test d.test.mjs', expectExitCode: 1 } },
        { id: 'crit-art', verification: { type: 'artifact_sha256', name: 'a.txt', sha256: 'a'.repeat(64) } },
      ],
    }],
    integration: { changedFiles: ['a.txt'] },
  };
  const entriesF = [{ candidateId: 'cand-f', candidateSha: SHA('5'), treeHash: TREE('6'), runId: 'lr_f' }];
  const runsF = new Map([['lr_f', runF]]);
  const critRow = { runId: 'lr_f', taskId: 'task-impl', criterionId: 'crit-fail', commandId: 'fails' };
  const otherRow = { runId: 'lr_f', taskId: 'task-impl', criterionId: 'crit-fail-other', commandId: 'fails-other' };
  const artRow = { runId: 'lr_f', taskId: 'task-impl', criterionId: 'crit-art', commandId: 'neg-a' };
  const normalizeF = (criteria, negativeControls) => normalizeDeliveryEvidenceSubmission({
    body: { criteria, negativeControls }, commands: commandsF, entries: entriesF, runsByRunId: runsF,
  });

  // Own criterion command reused as its own mandatory negative control -> rejected.
  assert.equal(codeOf(() => normalizeF([critRow, otherRow], [artRow, { ...critRow, commandId: 'fails' }, { ...otherRow, commandId: 'neg-a' }])),
    'merge_train/delivery_evidence_negative_control_reuses_criterion_command');
  // A criterion command mapped for a DIFFERENT criterion is also rejected as
  // a negative control (conflicting reuse anywhere in the submission).
  assert.equal(codeOf(() => normalizeF([critRow, otherRow], [artRow, { ...critRow, commandId: 'fails-other' }, { ...otherRow, commandId: 'neg-a' }])),
    'merge_train/delivery_evidence_negative_control_reuses_criterion_command');

  // A genuinely distinct non-zero expected-exit command stays accepted.
  const valid = normalizeF([critRow, otherRow], [artRow, { ...critRow, commandId: 'neg-a' }, { ...otherRow, commandId: 'neg-a' }]);
  assert.equal(valid.criteria.length, 2);
  assert.equal(valid.negativeControls.length, 3);
  assert.equal(valid.criteria.find((row) => row.criterionId === 'crit-fail').commandId, 'fails');
  assert.equal(valid.negativeControls.find((row) => row.criterionId === 'crit-fail').commandId, 'neg-a');
  assert.notEqual(
    valid.criteria.find((row) => row.criterionId === 'crit-fail').commandId,
    valid.negativeControls.find((row) => row.criterionId === 'crit-fail').commandId,
  );
});
