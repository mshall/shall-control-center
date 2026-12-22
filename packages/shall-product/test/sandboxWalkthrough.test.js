import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  SANDBOX_WALKTHROUGH_SCHEMA,
  SANDBOX_WALKTHROUGH_ACTION_SCHEMA,
  SANDBOX_WALKTHROUGH_VERSION,
  SANDBOX_WALKTHROUGH_CAPABILITIES,
  SANDBOX_WALKTHROUGH_ERRORS,
  SANDBOX_WALKTHROUGH_RECEIPT_STATUSES,
  SANDBOX_WALKTHROUGH_STEPS,
  SANDBOX_WALKTHROUGH_STEP_IDS,
  SANDBOX_WALKTHROUGH_PERMISSIONS,
  SANDBOX_WALKTHROUGH_ROLES,
  SandboxWalkthroughError,
  getSandboxWalkthroughRole,
  listSandboxWalkthroughRoles,
  computeSandboxWalkthroughDigest,
  verifySandboxWalkthrough,
  serializeSandboxWalkthrough,
  deserializeSandboxWalkthrough,
  createSandboxWalkthrough,
  getNextSandboxWalkthroughAction,
  getSandboxWalkthroughView,
  listSandboxWalkthroughCheckpoints,
  advanceSandboxWalkthrough,
  undoSandboxWalkthrough,
  replaySandboxWalkthrough,
} from '../src/sandboxWalkthrough.js';

const NOW = '2026-12-23T00:00:00.000Z';
const LATER = '2026-12-23T00:05:00.000Z';
const ID = 'walk-sandbox-01';
const OWNER_PATH = [
  'create-workspace',
  'connect-local-model',
  'submit-prompt',
  'steer',
  'review-change',
  'reject-change',
  'restore-state',
  'cleanup',
];
const ROLE_PATHS = {
  owner: OWNER_PATH,
  developer: OWNER_PATH.filter((id) => id !== 'cleanup'),
  reviewer: ['review-change', 'reject-change', 'restore-state'],
  operator: ['create-workspace', 'restore-state', 'cleanup'],
  'restricted-mobile': ['review-change', 'reject-change'],
};

function makeReceipt(action, status = 'succeeded', receiptId = `receipt-${action.stepId}-r${action.revision}-${status}`) {
  return {
    receiptId,
    actionId: action.actionId,
    stepId: action.stepId,
    walkthroughId: action.walkthroughId,
    revision: action.revision,
    status,
    observedBy: 'fixture-host',
  };
}

function succeed(snapshot, options = {}) {
  const action = getNextSandboxWalkthroughAction(snapshot);
  assert.ok(action, 'a next action descriptor is expected');
  const receipt = options.receipt || makeReceipt(action, 'succeeded', options.receiptId);
  const result = advanceSandboxWalkthrough(snapshot, {
    stepId: action.stepId,
    revision: action.revision,
    receipt,
    now: options.now || NOW,
  });
  assert.equal(result.ok, true, `advance failed: ${result.error} ${result.message || ''}`);
  assert.equal(result.advanced, true, `advance did not advance: ${result.error} ${result.message || ''}`);
  return result;
}

function failReceipt(snapshot, options = {}) {
  const action = getNextSandboxWalkthroughAction(snapshot);
  assert.ok(action);
  const receipt = makeReceipt(action, 'failed', options.receiptId || `receipt-fail-${action.stepId}-r${action.revision}`);
  const result = advanceSandboxWalkthrough(snapshot, {
    stepId: action.stepId,
    revision: action.revision,
    receipt,
    now: options.now || NOW,
  });
  assert.equal(result.ok, true, `failed receipt was not accepted as an observation: ${result.error}`);
  assert.equal(result.advanced, false);
  assert.equal(result.outcome, 'failed');
  return result;
}

/** Advance to the step with the given id (zero-based plan position). */
function advanceTo(snapshot, index) {
  let current = snapshot;
  for (let i = 0; i < index; i += 1) current = succeed(current).snapshot;
  return current;
}

// ---------------------------------------------------------------------------
// Contracts and purity
// ---------------------------------------------------------------------------

test('exports the schema, eight explained steps, five roles and all-false action capabilities', () => {
  assert.equal(SANDBOX_WALKTHROUGH_SCHEMA, 'shall.sandboxWalkthrough.v1');
  assert.equal(SANDBOX_WALKTHROUGH_ACTION_SCHEMA, 'shall.sandboxWalkthrough.action.v1');
  assert.equal(SANDBOX_WALKTHROUGH_VERSION, 1);
  assert.deepEqual(SANDBOX_WALKTHROUGH_STEP_IDS, OWNER_PATH);
  assert.deepEqual(SANDBOX_WALKTHROUGH_ROLES, ['owner', 'developer', 'reviewer', 'operator', 'restricted-mobile']);
  assert.deepEqual(SANDBOX_WALKTHROUGH_RECEIPT_STATUSES, ['succeeded', 'failed']);
  assert.equal(SANDBOX_WALKTHROUGH_STEPS.length, 8);
  for (const [index, step] of SANDBOX_WALKTHROUGH_STEPS.entries()) {
    assert.equal(step.order, index + 1);
    assert.equal(step.id, OWNER_PATH[index]);
    assert.ok(step.title && step.summary);
    assert.ok(step.expectedResult.length > 20, `${step.id} needs an expected result`);
    assert.ok(Array.isArray(step.recovery) && step.recovery.length >= 2, `${step.id} needs recovery alternatives`);
    for (const option of step.recovery) assert.ok(option.id && option.description);
    assert.ok(SANDBOX_WALKTHROUGH_PERMISSIONS.includes(step.permission));
  }
  assert.equal(SANDBOX_WALKTHROUGH_PERMISSIONS.length, 10);
  assert.equal(SANDBOX_WALKTHROUGH_CAPABILITIES.performsHostActions, false);
  assert.equal(SANDBOX_WALKTHROUGH_CAPABILITIES.writesFiles, false);
  assert.equal(SANDBOX_WALKTHROUGH_CAPABILITIES.deletesFiles, false);
  assert.equal(SANDBOX_WALKTHROUGH_CAPABILITIES.usesNetwork, false);
  assert.equal(SANDBOX_WALKTHROUGH_CAPABILITIES.usesAmbientClock, false);
  assert.equal(SANDBOX_WALKTHROUGH_CAPABILITIES.usesRandomness, false);
  assert.equal(SANDBOX_WALKTHROUGH_CAPABILITIES.executesPrompts, false);
  assert.equal(SANDBOX_WALKTHROUGH_CAPABILITIES.connectsProviders, false);
  assert.equal(SANDBOX_WALKTHROUGH_CAPABILITIES.mutatesOutsideSnapshot, false);
  assert.equal(SANDBOX_WALKTHROUGH_CAPABILITIES.requiresHostExecutionForEffects, true);
  assert.equal(SANDBOX_WALKTHROUGH_CAPABILITIES.descriptorsAreDataOnly, true);
});

test('core source has no fs/network/ambient clock/randomness/timer/process access', () => {
  const source = readFileSync(fileURLToPath(new URL('../src/sandboxWalkthrough.js', import.meta.url)), 'utf8');
  const imports = source.match(/^import .*$/gm) || [];
  assert.deepEqual(imports, ["import { createHash } from 'node:crypto';"]);
  for (const forbidden of [
    'node:fs',
    'node:net',
    'node:http',
    'child_process',
    'fetch(',
    'Date.now',
    'new Date',
    'Math.random',
    'setTimeout',
    'setInterval',
    'process.env',
    'process.cwd',
    'writeFileSync',
  ]) {
    assert.equal(source.includes(forbidden), false, `module must not contain ${forbidden}`);
  }
});

// ---------------------------------------------------------------------------
// Roles
// ---------------------------------------------------------------------------

test('five role policies give different visible steps, permissions and disabled capabilities', () => {
  const roles = listSandboxWalkthroughRoles();
  assert.deepEqual(roles.map((role) => role.role), SANDBOX_WALKTHROUGH_ROLES);
  for (const policy of roles) {
    assert.deepEqual(policy.steps, ROLE_PATHS[policy.role]);
    // Step order always follows the canonical global order.
    const globalOrder = policy.steps.map((id) => OWNER_PATH.indexOf(id));
    assert.deepEqual(globalOrder, [...globalOrder].sort((a, b) => a - b));
    for (const stepId of policy.steps) {
      const step = SANDBOX_WALKTHROUGH_STEPS.find((candidate) => candidate.id === stepId);
      assert.equal(policy.permissions[step.permission], true, `${policy.role} list step ${stepId} must be permitted`);
    }
    for (const permission of SANDBOX_WALKTHROUGH_PERMISSIONS) {
      assert.equal(typeof policy.permissions[permission], 'boolean');
      if (policy.permissions[permission] === false) {
        const disabled = policy.disabledCapabilities.find((entry) => entry.capability === permission);
        assert.ok(disabled, `${policy.role} must explain disabled ${permission}`);
        assert.ok(disabled.reason.length > 0);
      }
    }
    assert.equal(policy.disabledCapabilities.length, SANDBOX_WALKTHROUGH_PERMISSIONS.filter((p) => !policy.permissions[p]).length);
    assert.ok(Array.isArray(policy.restrictions));
  }
  const owner = getSandboxWalkthroughRole('owner');
  assert.deepEqual(owner.steps, OWNER_PATH);
  assert.ok(SANDBOX_WALKTHROUGH_PERMISSIONS.every((permission) => owner.permissions[permission] === true));
  assert.equal(owner.disabledCapabilities.length, 0);

  const developer = getSandboxWalkthroughRole('developer');
  assert.equal(developer.permissions['workspace.cleanup'], false);
  assert.equal(developer.permissions['workspace.create'], true);
  assert.equal(developer.steps.includes('cleanup'), false);
  assert.ok(developer.disabledCapabilities.some((entry) => entry.capability === 'workspace.cleanup'));

  const reviewer = getSandboxWalkthroughRole('reviewer');
  assert.deepEqual(reviewer.steps, ['review-change', 'reject-change', 'restore-state']);
  assert.equal(reviewer.permissions['walkthrough.undo'], false);
  assert.equal(reviewer.permissions['walkthrough.replay'], false);
  assert.equal(reviewer.permissions['model.connect'], false);

  const operator = getSandboxWalkthroughRole('operator');
  assert.deepEqual(operator.steps, ['create-workspace', 'restore-state', 'cleanup']);
  assert.equal(operator.permissions['walkthrough.undo'], true);
  assert.equal(operator.permissions['change.review'], false);

  const mobile = getSandboxWalkthroughRole('restricted-mobile');
  assert.deepEqual(mobile.steps, ['review-change', 'reject-change']);
  assert.equal(mobile.permissions['workspace.create'], false);
  assert.equal(mobile.permissions['state.restore'], false);
  assert.equal(mobile.permissions['walkthrough.undo'], false);
  assert.equal(mobile.permissions['walkthrough.replay'], false);

  assert.throws(
    () => getSandboxWalkthroughRole('intruder'),
    (error) => error instanceof SandboxWalkthroughError && error.code === SANDBOX_WALKTHROUGH_ERRORS.INVALID_ROLE,
  );
});

test('role views expose only role-visible steps, each with expected result and recovery', () => {
  for (const role of SANDBOX_WALKTHROUGH_ROLES) {
    const snapshot = createSandboxWalkthrough({ role, walkthroughId: `view-${role}`, now: NOW });
    const view = getSandboxWalkthroughView(snapshot);
    const policy = getSandboxWalkthroughRole(role);
    assert.equal(view.ok, true);
    assert.equal(view.role, role);
    assert.deepEqual(view.visibleSteps.map((step) => step.stepId), ROLE_PATHS[role]);
    assert.equal(view.visibleSteps.length, policy.steps.length);
    for (const step of view.visibleSteps) {
      assert.ok(step.title && step.summary);
      assert.ok(step.expectedResult.length > 20);
      assert.ok(step.recovery.length >= 2);
      assert.equal(step.enabled, true);
      assert.equal(step.state, 'pending');
    }
    assert.equal(view.hiddenSteps.length, 8 - policy.steps.length);
    assert.deepEqual(
      view.disabledCapabilities.map((entry) => entry.capability),
      policy.disabledCapabilities.map((entry) => entry.capability),
    );
    for (const hidden of view.hiddenSteps) assert.ok(hidden.reason.length > 0);
    assert.deepEqual(view.permissions, policy.permissions);
    assert.deepEqual(view.restrictions, policy.restrictions);
    assert.equal(view.nextAction.stepId, policy.steps[0]);
    assert.equal(view.canUndo, policy.permissions['walkthrough.undo']);
    assert.equal(view.canReplay, policy.permissions['walkthrough.replay']);
    assert.equal(view.progress.confirmed, 0);
    assert.equal(view.progress.total, policy.steps.length);
    assert.equal(view.checkpoints.length, 1);
    assert.equal(view.checkpoints[0].checkpointId, 'cp-00-000');
  }
  const mobile = getSandboxWalkthroughView(
    createSandboxWalkthrough({ role: 'restricted-mobile', walkthroughId: 'mobile-view', now: NOW }),
  );
  const hiddenIds = mobile.hiddenSteps.map((step) => step.stepId);
  for (const hidden of ['create-workspace', 'connect-local-model', 'submit-prompt', 'steer', 'restore-state', 'cleanup']) {
    assert.ok(hiddenIds.includes(hidden), `${hidden} must be hidden for restricted mobile`);
  }
  assert.equal(mobile.canUndo, false);
  assert.equal(mobile.canReplay, false);
  assert.ok(mobile.restrictions.some((text) => /restricted mobile/i.test(text)));

  const owner = getSandboxWalkthroughView(createSandboxWalkthrough({ walkthroughId: 'owner-view', now: NOW }));
  assert.equal(owner.hiddenSteps.length, 0);
  assert.equal(owner.role, 'owner');
});

// ---------------------------------------------------------------------------
// Happy path
// ---------------------------------------------------------------------------

test('owner happy path walks all eight descriptor steps and only a receipt changes state', () => {
  let snapshot = createSandboxWalkthrough({ walkthroughId: ID, now: NOW });
  assert.equal(snapshot.role, 'owner');
  assert.equal(snapshot.status, 'active');
  assert.equal(snapshot.stepIndex, 0);
  assert.equal(snapshot.revision, 0);
  assert.equal(snapshot.createdAt, NOW);
  assert.equal(snapshot.updatedAt, NOW);
  assert.equal(snapshot.change.status, 'none');
  assert.equal(snapshot.change.safeState, true);
  assert.equal(snapshot.cleanup.confirmed, false);
  assert.equal(snapshot.checkpoints.length, 1);
  assert.equal(snapshot.checkpoints[0].checkpointId, 'cp-00-000');
  assert.equal(snapshot.progress.every((entry) => entry.state === 'pending'), true);

  let baselineCheckpointId = null;
  for (let i = 0; i < 8; i += 1) {
    const action = getNextSandboxWalkthroughAction(snapshot);
    assert.equal(action.stepId, OWNER_PATH[i]);
    assert.equal(action.revision, snapshot.revision);
    assert.equal(action.stepIndex, i);
    assert.equal(action.position, i + 1);
    assert.equal(action.stepOrder, i + 1);
    assert.equal(action.actionId, `swk:${ID}:${OWNER_PATH[i]}:r${snapshot.revision}`);
    assert.equal(action.requiresHostExecution, true);
    assert.equal(action.corePerformsAction, false);
    assert.equal(action.receiptRequired, true);
    assert.equal(action.descriptor.hostMustPerform, true);
    assert.equal(action.descriptor.corePerformsAction, false);
    assert.equal(action.descriptor.kind, action.kind);
    assert.ok(action.expectedResult.length > 20);
    assert.ok(action.recovery.length >= 2);

    if (i === 0) {
      assert.equal(action.descriptor.workspace.synthetic, true);
      assert.equal(action.descriptor.workspace.disposable, true);
      assert.equal(action.descriptor.workspace.containsRealData, false);
      assert.equal(action.descriptor.workspace.workspaceId, `sandbox-${ID}`);
    }
    if (i === 1) {
      assert.equal(action.descriptor.connection.provider, 'local');
      assert.equal(action.descriptor.connection.approved, true);
      assert.equal(action.descriptor.connection.networkEgress, false);
      assert.equal(action.descriptor.connection.remote, false);
      assert.equal(action.descriptor.connection.credentialsRequired, false);
    }
    if (i === 2) {
      assert.equal(action.descriptor.prompt.synthetic, true);
      assert.equal(action.descriptor.prompt.containsRealData, false);
      assert.equal(action.descriptor.prompt.cost, 0);
    }
    if (i === 3) {
      assert.equal(action.descriptor.steer.synthetic, true);
      assert.equal(action.descriptor.steer.requiresDeliveryReceipt, true);
      assert.equal(action.descriptor.steer.submissionIsNotDelivery, true);
    }
    if (i === 4) {
      assert.equal(action.descriptor.proposedChange.applied, false);
      assert.equal(action.descriptor.proposedChange.files[0].path, 'hello.txt');
      assert.equal(action.descriptor.proposedChange.files[0].synthetic, true);
      assert.equal(action.descriptor.proposedChange.files[0].before, 'Hello, sandbox.');
      assert.equal(action.descriptor.proposedChange.files[0].after, 'Hello, sandbox!');
      assert.equal(action.descriptor.lastSafeCheckpointId, snapshot.checkpoints[4].checkpointId);
      baselineCheckpointId = snapshot.checkpoints[4].checkpointId;
    }
    if (i === 6) {
      assert.equal(action.descriptor.restoreFromCheckpointId, baselineCheckpointId);
      assert.equal(snapshot.change.status, 'rejected');
      assert.equal(snapshot.change.safeState, true);
      assert.equal(snapshot.change.restoredAt, null);
    }
    if (i === 7) {
      assert.equal(action.descriptor.confirmsWithReceiptOnly, true);
      assert.equal(snapshot.cleanup.confirmed, false);
      assert.equal(snapshot.status, 'active');
    }

    const result = succeed(snapshot, {
      receiptId: `receipt-owner-${i}`,
      now: NOW,
    });
    assert.equal(result.idempotent, false);
    assert.equal(result.outcome, 'confirmed');
    assert.equal(result.stepId, OWNER_PATH[i]);
    assert.equal(result.receiptId, `receipt-owner-${i}`);
    snapshot = result.snapshot;
    assert.equal(snapshot.stepIndex, i + 1);
    assert.equal(snapshot.revision, i + 1);
    assert.equal(snapshot.progress[i].state, 'confirmed');
    assert.equal(snapshot.progress[i].attempts, 1);
    assert.equal(snapshot.progress[i].receiptId, `receipt-owner-${i}`);
    assert.equal(snapshot.progress[i].checkpointId, result.checkpointId);
    assert.equal(snapshot.checkpoints.length, i + 2);
    assert.equal(snapshot.lastFailure, null);

    if (i === 4) {
      assert.equal(snapshot.change.status, 'proposed');
      assert.equal(snapshot.change.safeState, false);
      assert.equal(snapshot.change.baselineCheckpointId, baselineCheckpointId);
      assert.ok(snapshot.change.diff);
      assert.equal(snapshot.change.diff.applied, false);
      assert.equal(snapshot.change.rejectedAt, null);
    }
    if (i === 5) {
      assert.equal(snapshot.change.status, 'rejected');
      assert.equal(snapshot.change.safeState, true);
      assert.ok(snapshot.change.rejectedAt);
    }
    if (i === 6) {
      assert.equal(snapshot.change.status, 'restored');
      assert.equal(snapshot.change.safeState, true);
      assert.equal(snapshot.change.restoredFromCheckpointId, baselineCheckpointId);
      assert.ok(snapshot.change.restoredAt);
      assert.equal(snapshot.cleanup.confirmed, false);
    }
    if (i < 7) {
      assert.equal(snapshot.status, 'active');
      assert.equal(snapshot.cleanup.confirmed, false);
    }
  }

  assert.equal(snapshot.status, 'completed');
  assert.equal(snapshot.cleanup.confirmed, true);
  assert.equal(snapshot.cleanup.receiptId, 'receipt-owner-7');
  assert.equal(snapshot.cleanup.at, NOW);
  assert.equal(snapshot.checkpoints.length, 9);
  assert.equal(getNextSandboxWalkthroughAction(snapshot), null);
  assert.equal(snapshot.progress.every((entry) => entry.state === 'confirmed'), true);
  for (const entry of snapshot.progress) assert.ok(entry.confirmedAt);

  const view = getSandboxWalkthroughView(snapshot);
  assert.equal(view.status, 'completed');
  assert.equal(view.progress.confirmed, 8);
  assert.equal(view.progress.total, 8);
  assert.equal(view.nextAction, null);
  assert.equal(view.cleanup.confirmed, true);
  assert.equal(view.change.status, 'restored');
  assert.equal(view.canUndo, false);
  assert.equal(view.canReplay, false);
  assert.equal(view.checkpoints.length, 9);

  const checkpoints = listSandboxWalkthroughCheckpoints(snapshot);
  assert.equal(checkpoints.length, 9);
  assert.equal('state' in checkpoints[0], false, 'public checkpoint list must not leak embedded state');
  assert.deepEqual(checkpoints.map((checkpoint) => checkpoint.stepIndex), [0, 1, 2, 3, 4, 5, 6, 7, 8]);
});

test('a completed walkthrough refuses further advances but old step/revision stays idempotent', () => {
  let snapshot = createSandboxWalkthrough({ walkthroughId: 'done-guard', now: NOW });
  const beforeLast = advanceTo(snapshot, 7);
  const lastAction = getNextSandboxWalkthroughAction(beforeLast);
  const lastReceipt = makeReceipt(lastAction, 'succeeded', 'receipt-final');
  const finalResult = advanceSandboxWalkthrough(beforeLast, {
    stepId: lastAction.stepId,
    revision: lastAction.revision,
    receipt: lastReceipt,
    now: NOW,
  });
  assert.equal(finalResult.ok, true);
  assert.equal(finalResult.advanced, true);
  snapshot = finalResult.snapshot;
  assert.equal(snapshot.status, 'completed');

  // Re-applying the same pure input with the same clock is deterministic.
  const recomputed = advanceSandboxWalkthrough(beforeLast, {
    stepId: lastAction.stepId,
    revision: lastAction.revision,
    receipt: lastReceipt,
    now: NOW,
  });
  assert.equal(recomputed.ok, true);
  assert.equal(recomputed.advanced, true);
  assert.equal(recomputed.snapshot.digest, snapshot.digest);

  // Retrying the already-applied step/revision against the advanced snapshot is
  // idempotent: no second advance, no new checkpoint, snapshot unchanged.
  const again = advanceSandboxWalkthrough(snapshot, {
    stepId: lastAction.stepId,
    revision: lastAction.revision,
    receipt: lastReceipt,
    now: LATER,
  });
  assert.equal(again.ok, true);
  assert.equal(again.idempotent, true);
  assert.equal(again.advanced, false);
  assert.equal(again.snapshot, snapshot);
  assert.equal(again.checkpointId, finalResult.checkpointId);

  // A brand-new advance attempt at the completed revision is refused.
  const completedReceipt = {
    receiptId: 'receipt-extra',
    actionId: `swk:done-guard:cleanup:r${snapshot.revision}`,
    stepId: 'cleanup',
    status: 'succeeded',
  };
  const after = advanceSandboxWalkthrough(snapshot, {
    stepId: 'cleanup',
    revision: snapshot.revision,
    receipt: completedReceipt,
    now: LATER,
  });
  assert.equal(after.ok, false);
  assert.equal(after.error, SANDBOX_WALKTHROUGH_ERRORS.ALREADY_COMPLETED);
  assert.equal(after.snapshot, snapshot);
  assert.equal(snapshot.revision, 8);
  assert.equal(snapshot.checkpoints.length, 9);
});

// ---------------------------------------------------------------------------
// Receipt gates
// ---------------------------------------------------------------------------

test('a missing, malformed or mismatched receipt never advances or changes state', () => {
  const snapshot = createSandboxWalkthrough({ walkthroughId: 'receipt-gate', now: NOW });
  const action = getNextSandboxWalkthroughAction(snapshot);
  const good = makeReceipt(action, 'succeeded', 'receipt-good');
  const before = JSON.stringify(snapshot);

  const noReceipt = advanceSandboxWalkthrough(snapshot, { stepId: action.stepId, revision: 0, now: NOW });
  assert.equal(noReceipt.ok, false);
  assert.equal(noReceipt.error, SANDBOX_WALKTHROUGH_ERRORS.RECEIPT_INVALID);
  assert.equal(noReceipt.snapshot, snapshot);

  for (const receipt of [
    null,
    {},
    { ...good, receiptId: '' },
    { ...good, status: 'done' },
    { ...good, status: 'pending' },
  ]) {
    const result = advanceSandboxWalkthrough(snapshot, { stepId: action.stepId, revision: 0, receipt, now: NOW });
    assert.equal(result.ok, false);
    assert.equal(result.error, SANDBOX_WALKTHROUGH_ERRORS.RECEIPT_INVALID);
    assert.equal(result.snapshot, snapshot);
  }

  for (const receipt of [
    { ...good, stepId: 'steer' },
    { ...good, actionId: 'swk:receipt-gate:create-workspace:r99' },
    { ...good, revision: 9 },
    { ...good, walkthroughId: 'another-walkthrough' },
  ]) {
    const result = advanceSandboxWalkthrough(snapshot, { stepId: action.stepId, revision: 0, receipt, now: NOW });
    assert.equal(result.ok, false);
    assert.equal(result.error, SANDBOX_WALKTHROUGH_ERRORS.RECEIPT_MISMATCH);
    assert.equal(result.snapshot, snapshot);
  }

  // Wrong step / wrong (or missing) revision are also refused.
  const wrongStep = advanceSandboxWalkthrough(snapshot, { stepId: 'steer', revision: 0, receipt: good, now: NOW });
  assert.equal(wrongStep.ok, false);
  assert.equal(wrongStep.error, SANDBOX_WALKTHROUGH_ERRORS.STEP_MISMATCH);
  assert.equal(wrongStep.expectedStepId, 'create-workspace');

  const cleanupFirst = advanceSandboxWalkthrough(snapshot, { stepId: 'cleanup', revision: 0, receipt: good, now: NOW });
  assert.equal(cleanupFirst.ok, false);
  assert.equal(cleanupFirst.error, SANDBOX_WALKTHROUGH_ERRORS.STEP_MISMATCH);
  assert.equal(cleanupFirst.expectedStepId, 'create-workspace');

  const noStep = advanceSandboxWalkthrough(snapshot, { revision: 0, receipt: good, now: NOW });
  assert.equal(noStep.ok, false);
  assert.equal(noStep.error, SANDBOX_WALKTHROUGH_ERRORS.STEP_MISMATCH);

  const stale = advanceSandboxWalkthrough(snapshot, { stepId: action.stepId, revision: 1, receipt: good, now: NOW });
  assert.equal(stale.ok, false);
  assert.equal(stale.error, SANDBOX_WALKTHROUGH_ERRORS.REVISION_CONFLICT);
  assert.equal(stale.expectedRevision, 0);

  const noRevision = advanceSandboxWalkthrough(snapshot, { stepId: action.stepId, receipt: good, now: NOW });
  assert.equal(noRevision.ok, false);
  assert.equal(noRevision.error, SANDBOX_WALKTHROUGH_ERRORS.REVISION_CONFLICT);

  assert.equal(JSON.stringify(snapshot), before, 'no failed advance may mutate the input snapshot');
  assert.equal(snapshot.revision, 0);
  assert.equal(snapshot.stepIndex, 0);
  assert.equal(snapshot.applied.length, 0);
  assert.equal(snapshot.history.length, 1);
  assert.equal(snapshot.checkpoints.length, 1);
  assert.equal(snapshot.progress.every((entry) => entry.state === 'pending'), true);
  assert.equal(getSandboxWalkthroughView(snapshot).canUndo, true);
});

test('a failed receipt records recovery without advancing and retry uses the new revision', () => {
  const snapshot = createSandboxWalkthrough({ walkthroughId: 'fail-retry', now: NOW });
  const action = getNextSandboxWalkthroughAction(snapshot);
  const failed = failReceipt(snapshot);

  assert.equal(failed.ok, true);
  assert.equal(failed.idempotent, false);
  assert.equal(failed.stepId, 'create-workspace');
  assert.equal(failed.expectedRevision, 1);
  assert.ok(Array.isArray(failed.recovery) && failed.recovery.length >= 2);
  assert.equal(failed.recovery[0].id, 'retry');
  assert.equal(failed.failure.stepId, 'create-workspace');
  assert.equal(failed.failure.receiptId, `receipt-fail-create-workspace-r0`);

  let after = failed.snapshot;
  assert.equal(after.revision, 1);
  assert.equal(after.stepIndex, 0);
  assert.equal(after.status, 'needs_recovery');
  assert.equal(after.progress[0].state, 'failed');
  assert.equal(after.progress[0].attempts, 1);
  assert.equal(after.progress[0].receiptId, failed.receiptId);
  assert.equal(after.progress[0].checkpointId, null);
  assert.equal(after.lastFailure.stepId, 'create-workspace');
  assert.equal(after.lastFailure.at, NOW);
  assert.equal(after.applied.length, 1);
  assert.equal(after.applied[0].outcome, 'failed');
  assert.equal(after.checkpoints.length, 1);
  assert.equal(after.change.status, 'none');
  assert.equal(after.cleanup.confirmed, false);

  const view = getSandboxWalkthroughView(after);
  assert.equal(view.progress.confirmed, 0);
  assert.equal(view.lastFailure.stepId, 'create-workspace');
  assert.equal(view.visibleSteps[0].state, 'failed');
  assert.deepEqual(view.nextAction.recovery, failed.recovery);

  const retryAction = getNextSandboxWalkthroughAction(after);
  assert.equal(retryAction.stepId, 'create-workspace');
  assert.equal(retryAction.revision, 1);
  assert.notEqual(retryAction.actionId, action.actionId);
  assert.equal(retryAction.attempt, 2);
  assert.equal(retryAction.revision, after.revision);

  // Retrying the exact failed advance against the advanced snapshot is
  // idempotent and does not re-count the attempt.
  const repeatFail = advanceSandboxWalkthrough(after, {
    stepId: action.stepId,
    revision: action.revision,
    receipt: makeReceipt(action, 'failed', `receipt-fail-create-workspace-r0`),
    now: LATER,
  });
  assert.equal(repeatFail.ok, true);
  assert.equal(repeatFail.idempotent, true);
  assert.equal(repeatFail.outcome, 'failed');
  assert.equal(repeatFail.snapshot, after);
  assert.equal(after.progress[0].attempts, 1);
  assert.equal(after.revision, 1);

  const retried = succeed(after, { receiptId: 'receipt-retry-ok' });
  const done = retried.snapshot;
  assert.equal(done.stepIndex, 1);
  assert.equal(done.revision, 2);
  assert.equal(done.status, 'active');
  assert.equal(done.progress[0].state, 'confirmed');
  assert.equal(done.progress[0].attempts, 2);
  assert.equal(done.progress[0].receiptId, 'receipt-retry-ok');
  assert.equal(done.progress[0].checkpointId, retried.checkpointId);
  assert.equal(done.lastFailure, null);
  assert.equal(done.checkpoints.length, 2);
  assert.equal(done.applied.length, 2);
  assert.equal(getNextSandboxWalkthroughAction(done).stepId, 'connect-local-model');
});

test('failed receipts at review, reject, restore and cleanup never claim a state change', () => {
  let snapshot = createSandboxWalkthrough({ walkthroughId: 'fail-late', now: NOW });
  snapshot = advanceTo(snapshot, 4); // through steer; next is review-change

  // review-change failure: still no proposed change.
  let failed = failReceipt(snapshot);
  assert.equal(failed.snapshot.change.status, 'none');
  assert.equal(failed.snapshot.change.diff, null);
  assert.equal(failed.snapshot.change.safeState, true);
  assert.equal(failed.snapshot.stepIndex, 4);
  assert.equal(failed.snapshot.checkpoints.length, 5);
  snapshot = succeed(failed.snapshot, { receiptId: 'receipt-review-ok' }).snapshot;
  assert.equal(snapshot.change.status, 'proposed');
  assert.equal(snapshot.change.safeState, false);
  const baseline = snapshot.change.baselineCheckpointId;
  assert.equal(typeof baseline, 'string');

  // reject-change failure: proposed, not rejected.
  failed = failReceipt(snapshot);
  assert.equal(failed.snapshot.change.status, 'proposed');
  assert.equal(failed.snapshot.change.safeState, false);
  assert.equal(failed.snapshot.change.rejectedAt, null);
  assert.equal(failed.snapshot.stepIndex, 5);
  snapshot = succeed(failed.snapshot, { receiptId: 'receipt-reject-ok' }).snapshot;
  assert.equal(snapshot.change.status, 'rejected');
  assert.equal(snapshot.change.safeState, true);
  assert.ok(snapshot.change.rejectedAt);

  // restore-state failure: rejected, not restored.
  failed = failReceipt(snapshot);
  assert.equal(failed.snapshot.change.status, 'rejected');
  assert.equal(failed.snapshot.change.restoredAt, null);
  assert.equal(failed.snapshot.change.restoredFromCheckpointId, null);
  assert.equal(failed.snapshot.stepIndex, 6);
  snapshot = succeed(failed.snapshot, { receiptId: 'receipt-restore-ok' }).snapshot;
  assert.equal(snapshot.change.status, 'restored');
  assert.equal(snapshot.change.restoredFromCheckpointId, baseline);
  assert.equal(snapshot.cleanup.confirmed, false);
  assert.equal(snapshot.status, 'active');

  // cleanup failure: not confirmed, not completed.
  failed = failReceipt(snapshot);
  assert.equal(failed.snapshot.cleanup.confirmed, false);
  assert.equal(failed.snapshot.cleanup.receiptId, null);
  assert.equal(failed.snapshot.cleanup.at, null);
  assert.equal(failed.snapshot.status, 'needs_recovery');
  assert.equal(failed.snapshot.stepIndex, 7);
  assert.equal(failed.snapshot.revision, snapshot.revision + 1);
  snapshot = succeed(failed.snapshot, { receiptId: 'receipt-cleanup-ok' }).snapshot;
  assert.equal(snapshot.status, 'completed');
  assert.equal(snapshot.cleanup.confirmed, true);
  assert.equal(snapshot.cleanup.receiptId, 'receipt-cleanup-ok');
  assert.equal(snapshot.cleanup.at, NOW);
  for (const entry of snapshot.progress) assert.equal(entry.state, 'confirmed');
  // Every late step was attempted twice (one failure, one success).
  for (let i = 4; i < 8; i += 1) assert.equal(snapshot.progress[i].attempts, 2);
});

// ---------------------------------------------------------------------------
// Idempotency
// ---------------------------------------------------------------------------

test('advancing the same step and revision twice is idempotent and never double-advances', () => {
  const snapshot = createSandboxWalkthrough({ walkthroughId: 'idem', now: NOW });
  const action = getNextSandboxWalkthroughAction(snapshot);
  const receipt = makeReceipt(action, 'succeeded', 'receipt-idem-1');
  const request = { stepId: action.stepId, revision: action.revision, receipt, now: NOW };

  const first = advanceSandboxWalkthrough(snapshot, request);
  assert.equal(first.ok, true);
  assert.equal(first.advanced, true);
  assert.equal(first.idempotent, false);
  assert.equal(first.snapshot.revision, 1);
  assert.equal(first.snapshot.checkpoints.length, 2);

  // Re-applying the same pure input to the same snapshot with the same clock
  // produces the identical result (natural reducer idempotency).
  const recomputed = advanceSandboxWalkthrough(snapshot, request);
  assert.equal(recomputed.ok, true);
  assert.equal(recomputed.snapshot.digest, first.snapshot.digest);
  assert.deepEqual(recomputed.snapshot, first.snapshot);

  // Retrying an already-applied step/revision against the advanced snapshot is
  // a no-op: no second advance, no new checkpoint.
  const second = advanceSandboxWalkthrough(first.snapshot, request);
  assert.equal(second.ok, true);
  assert.equal(second.idempotent, true);
  assert.equal(second.advanced, false);
  assert.equal(second.outcome, 'confirmed');
  assert.equal(second.checkpointId, first.checkpointId);
  assert.equal(second.snapshot, first.snapshot, 'the advanced snapshot is returned unchanged');

  const third = advanceSandboxWalkthrough(first.snapshot, { ...request, now: LATER });
  assert.equal(third.ok, true);
  assert.equal(third.idempotent, true);
  assert.equal(third.advanced, false);
  assert.equal(third.snapshot, first.snapshot);

  assert.equal(first.snapshot.revision, 1);
  assert.equal(first.snapshot.stepIndex, 1);
  assert.equal(first.snapshot.checkpoints.length, 2);
  assert.equal(first.snapshot.history.length, 2);
  assert.equal(first.snapshot.applied.length, 1);
  assert.equal(first.snapshot.progress[0].attempts, 1);
  assert.equal(first.snapshot.progress.filter((entry) => entry.state === 'confirmed').length, 1);

  // Same applied step/revision but a different receipt id is not a silent replay.
  const conflicting = advanceSandboxWalkthrough(first.snapshot, {
    ...request,
    receipt: makeReceipt(action, 'succeeded', 'receipt-other'),
  });
  assert.equal(conflicting.ok, false);
  assert.equal(conflicting.error, SANDBOX_WALKTHROUGH_ERRORS.IDEMPOTENCY_CONFLICT);
  assert.equal(conflicting.snapshot, first.snapshot);

  // A different (new) revision with a fresh receipt is the real next advance.
  const nextAction = getNextSandboxWalkthroughAction(first.snapshot);
  const next = advanceSandboxWalkthrough(first.snapshot, {
    stepId: nextAction.stepId,
    revision: nextAction.revision,
    receipt: makeReceipt(nextAction, 'succeeded', 'receipt-idem-2'),
    now: NOW,
  });
  assert.equal(next.ok, true);
  assert.equal(next.advanced, true);
  assert.equal(next.idempotent, false);
  assert.equal(next.snapshot.revision, 2);
  assert.equal(next.snapshot.stepIndex, 2);
});

// ---------------------------------------------------------------------------
// Checkpoints: undo and replay
// ---------------------------------------------------------------------------

test('undo restores a recorded checkpoint, keeps audit, and old receipts stay idempotent', () => {
  let snapshot = createSandboxWalkthrough({ walkthroughId: 'undo-owner', now: NOW });
  snapshot = advanceTo(snapshot, 4); // through steer
  const steerCheckpoint = snapshot.checkpoints[4].checkpointId;
  assert.equal(steerCheckpoint, 'cp-04-004');

  const reviewAction = getNextSandboxWalkthroughAction(snapshot);
  const reviewReceipt = makeReceipt(reviewAction, 'succeeded', 'receipt-review-before-undo');
  const beforeUndoSnapshot = snapshot;
  const reviewed = advanceSandboxWalkthrough(snapshot, {
    stepId: reviewAction.stepId,
    revision: reviewAction.revision,
    receipt: reviewReceipt,
    now: NOW,
  });
  assert.equal(reviewed.snapshot.change.status, 'proposed');
  const afterReview = reviewed.snapshot;
  assert.equal(afterReview.stepIndex, 5);
  assert.equal(afterReview.revision, 5);
  assert.equal(afterReview.checkpoints.length, 6);

  // Undo requires the exact current revision and a known checkpoint id.
  const missingCheckpoint = undoSandboxWalkthrough(afterReview, { expectedRevision: 5, now: NOW });
  assert.equal(missingCheckpoint.ok, false);
  assert.equal(missingCheckpoint.error, SANDBOX_WALKTHROUGH_ERRORS.UNKNOWN_CHECKPOINT);
  const unknownCheckpoint = undoSandboxWalkthrough(afterReview, {
    checkpointId: 'cp-99-999',
    expectedRevision: 5,
    now: NOW,
  });
  assert.equal(unknownCheckpoint.ok, false);
  assert.equal(unknownCheckpoint.error, SANDBOX_WALKTHROUGH_ERRORS.UNKNOWN_CHECKPOINT);
  const staleUndo = undoSandboxWalkthrough(afterReview, {
    checkpointId: steerCheckpoint,
    expectedRevision: 4,
    now: NOW,
  });
  assert.equal(staleUndo.ok, false);
  assert.equal(staleUndo.error, SANDBOX_WALKTHROUGH_ERRORS.REVISION_CONFLICT);
  const noRevisionUndo = undoSandboxWalkthrough(afterReview, { checkpointId: steerCheckpoint, now: NOW });
  assert.equal(noRevisionUndo.ok, false);
  assert.equal(noRevisionUndo.error, SANDBOX_WALKTHROUGH_ERRORS.REVISION_CONFLICT);

  const undone = undoSandboxWalkthrough(afterReview, {
    checkpointId: steerCheckpoint,
    expectedRevision: 5,
    now: LATER,
  });
  assert.equal(undone.ok, true);
  assert.equal(undone.undone, true);
  assert.equal(undone.idempotent, false);
  assert.equal(undone.checkpointId, steerCheckpoint);
  assert.equal(undone.restoredStepIndex, 4);
  assert.equal(undone.expectedRevision, 6);
  let restored = undone.snapshot;
  assert.equal(restored.stepIndex, 4);
  assert.equal(restored.revision, 6);
  assert.equal(restored.status, 'active');
  assert.equal(restored.updatedAt, LATER);
  assert.equal(restored.change.status, 'none');
  assert.equal(restored.change.diff, null);
  assert.equal(restored.change.safeState, true);
  assert.equal(restored.change.proposedAt, null);
  assert.equal(restored.progress[4].state, 'pending');
  assert.equal(restored.progress[4].attempts, 0);
  assert.equal(restored.progress[4].receiptId, null);
  assert.equal(restored.progress[3].state, 'confirmed');
  assert.equal(restored.checkpoints.length, 5);
  assert.equal(restored.checkpoints[4].checkpointId, steerCheckpoint);
  assert.equal(restored.undoCount, 1);
  assert.equal(restored.replayCount, 0);
  assert.equal(restored.history[restored.history.length - 1].type, 'undo-to-checkpoint');
  assert.equal(restored.history[restored.history.length - 1].checkpointId, steerCheckpoint);
  assert.equal(restored.history.length, afterReview.history.length + 1);
  assert.equal(restored.applied.length, 5);
  assert.equal(restored.lastFailure, null);

  // Replaying the old review advance (old step/revision) does not re-advance.
  const staleReplay = advanceSandboxWalkthrough(restored, {
    stepId: reviewAction.stepId,
    revision: reviewAction.revision,
    receipt: reviewReceipt,
    now: LATER,
  });
  assert.equal(staleReplay.ok, true);
  assert.equal(staleReplay.idempotent, true);
  assert.equal(staleReplay.snapshot, restored);
  assert.equal(restored.stepIndex, 4);

  // A fresh revision + fresh receipt advances again after the undo.
  const freshAction = getNextSandboxWalkthroughAction(restored);
  assert.equal(freshAction.stepId, 'review-change');
  assert.equal(freshAction.revision, 6);
  assert.notEqual(freshAction.actionId, reviewAction.actionId);
  const fresh = advanceSandboxWalkthrough(restored, {
    stepId: freshAction.stepId,
    revision: freshAction.revision,
    receipt: makeReceipt(freshAction, 'succeeded', 'receipt-review-after-undo'),
    now: LATER,
  });
  assert.equal(fresh.ok, true);
  assert.equal(fresh.advanced, true);
  assert.equal(fresh.snapshot.stepIndex, 5);
  assert.equal(fresh.snapshot.revision, 7);
  assert.equal(fresh.snapshot.change.status, 'proposed');
  assert.equal(fresh.snapshot.checkpoints.length, 6);
  assert.equal(fresh.snapshot.checkpoints[5].checkpointId, 'cp-05-007');
  assert.equal(fresh.snapshot.undoCount, 1);

  // The previous (pre-undo) snapshot object is untouched.
  assert.equal(afterReview.revision, 5);
  assert.equal(JSON.stringify(beforeUndoSnapshot), JSON.stringify(snapshot));
});

test('undo to the initial checkpoint resets all progress; only the listed checkpoint is accepted', () => {
  let snapshot = createSandboxWalkthrough({ walkthroughId: 'undo-initial', now: NOW });
  snapshot = advanceTo(snapshot, 3);
  assert.equal(snapshot.stepIndex, 3);
  const initial = snapshot.checkpoints[0].checkpointId;
  const undone = undoSandboxWalkthrough(snapshot, { checkpointId: initial, expectedRevision: snapshot.revision, now: NOW });
  assert.equal(undone.ok, true);
  const reset = undone.snapshot;
  assert.equal(reset.stepIndex, 0);
  assert.equal(reset.revision, snapshot.revision + 1);
  assert.equal(reset.checkpoints.length, 1);
  assert.equal(reset.checkpoints[0].checkpointId, 'cp-00-000');
  assert.equal(reset.progress.every((entry) => entry.state === 'pending' && entry.attempts === 0), true);
  assert.equal(reset.change.status, 'none');
  assert.equal(reset.history.length, snapshot.history.length + 1);
  assert.equal(getNextSandboxWalkthroughAction(reset).stepId, 'create-workspace');
  assert.equal(getNextSandboxWalkthroughAction(reset).revision, reset.revision);
});

test('replay from a checkpoint restarts the walkthrough path and still requires fresh receipts', () => {
  let snapshot = createSandboxWalkthrough({ walkthroughId: 'replay-owner', now: NOW });
  snapshot = advanceTo(snapshot, 6); // through reject-change
  assert.equal(snapshot.change.status, 'rejected');
  assert.equal(snapshot.stepIndex, 6);
  assert.equal(snapshot.revision, 6);
  const checkpoint = snapshot.checkpoints[4].checkpointId; // after steer

  const noCheckpoint = replaySandboxWalkthrough(snapshot, { expectedRevision: 6, now: NOW });
  assert.equal(noCheckpoint.ok, false);
  assert.equal(noCheckpoint.error, SANDBOX_WALKTHROUGH_ERRORS.UNKNOWN_CHECKPOINT);
  const unknown = replaySandboxWalkthrough(snapshot, {
    checkpointId: 'cp-00-999',
    expectedRevision: 6,
    now: NOW,
  });
  assert.equal(unknown.ok, false);
  assert.equal(unknown.error, SANDBOX_WALKTHROUGH_ERRORS.UNKNOWN_CHECKPOINT);
  const stale = replaySandboxWalkthrough(snapshot, { checkpointId: checkpoint, expectedRevision: 5, now: NOW });
  assert.equal(stale.ok, false);
  assert.equal(stale.error, SANDBOX_WALKTHROUGH_ERRORS.REVISION_CONFLICT);

  const replayed = replaySandboxWalkthrough(snapshot, {
    checkpointId: checkpoint,
    expectedRevision: 6,
    now: LATER,
  });
  assert.equal(replayed.ok, true);
  assert.equal(replayed.replayed, true);
  assert.equal(replayed.restoredStepIndex, 4);
  assert.equal(replayed.expectedRevision, 7);
  let current = replayed.snapshot;
  assert.equal(current.stepIndex, 4);
  assert.equal(current.revision, 7);
  assert.equal(current.replayCount, 1);
  assert.equal(current.undoCount, 0);
  assert.equal(current.status, 'active');
  assert.equal(current.change.status, 'none');
  assert.equal(current.change.rejectedAt, null);
  assert.equal(current.change.safeState, true);
  assert.equal(current.checkpoints.length, 5);
  assert.equal(current.progress[4].state, 'pending');
  assert.equal(current.progress[5].state, 'pending');
  assert.equal(current.progress[6].state, 'pending');
  assert.equal(current.progress[3].state, 'confirmed');
  assert.equal(current.history[current.history.length - 1].type, 'replay-from-checkpoint');
  assert.equal(current.history[current.history.length - 1].checkpointId, checkpoint);
  assert.equal(current.applied.length, 6);

  const action = getNextSandboxWalkthroughAction(current);
  assert.equal(action.stepId, 'review-change');
  assert.equal(action.revision, 7);
  assert.equal(action.attempt, 1);

  // Fresh receipt: no shortcut, a receipt is still required.
  const missingReceipt = advanceSandboxWalkthrough(current, { stepId: action.stepId, revision: 7, now: LATER });
  assert.equal(missingReceipt.ok, false);
  assert.equal(missingReceipt.error, SANDBOX_WALKTHROUGH_ERRORS.RECEIPT_INVALID);

  const advanced = advanceSandboxWalkthrough(current, {
    stepId: action.stepId,
    revision: action.revision,
    receipt: makeReceipt(action, 'succeeded', 'receipt-replay-review'),
    now: LATER,
  });
  assert.equal(advanced.ok, true);
  assert.equal(advanced.advanced, true);
  current = advanced.snapshot;
  assert.equal(current.stepIndex, 5);
  assert.equal(current.revision, 8);
  assert.equal(current.change.status, 'proposed');
  assert.equal(current.replayCount, 1);
  assert.equal(current.undoCount, 0);
});

test('undo/replay need role permission and are refused after cleanup is confirmed', () => {
  // Completed owner walkthrough is irreversible.
  let owner = createSandboxWalkthrough({ walkthroughId: 'undo-done', now: NOW });
  owner = advanceTo(owner, 8);
  assert.equal(owner.status, 'completed');
  assert.equal(owner.cleanup.confirmed, true);
  const checkpoint = owner.checkpoints[4].checkpointId;
  const terminalUndo = undoSandboxWalkthrough(owner, { checkpointId: checkpoint, expectedRevision: owner.revision, now: NOW });
  assert.equal(terminalUndo.ok, false);
  assert.equal(terminalUndo.error, SANDBOX_WALKTHROUGH_ERRORS.CHECKPOINT_IRREVERSIBLE);
  const terminalReplay = replaySandboxWalkthrough(owner, { checkpointId: checkpoint, expectedRevision: owner.revision, now: NOW });
  assert.equal(terminalReplay.ok, false);
  assert.equal(terminalReplay.error, SANDBOX_WALKTHROUGH_ERRORS.CHECKPOINT_IRREVERSIBLE);
  assert.equal(terminalUndo.snapshot, owner);
  assert.equal(owner.cleanup.confirmed, true);

  // Reviewer / restricted mobile have no undo/replay permission.
  let reviewer = createSandboxWalkthrough({ role: 'reviewer', walkthroughId: 'undo-reviewer', now: NOW });
  reviewer = succeed(reviewer).snapshot; // review-change confirmed
  assert.equal(reviewer.change.status, 'proposed');
  const reviewerUndo = undoSandboxWalkthrough(reviewer, {
    checkpointId: reviewer.checkpoints[0].checkpointId,
    expectedRevision: reviewer.revision,
    now: NOW,
  });
  assert.equal(reviewerUndo.ok, false);
  assert.equal(reviewerUndo.error, SANDBOX_WALKTHROUGH_ERRORS.PERMISSION_DENIED);
  const reviewerReplay = replaySandboxWalkthrough(reviewer, {
    checkpointId: reviewer.checkpoints[0].checkpointId,
    expectedRevision: reviewer.revision,
    now: NOW,
  });
  assert.equal(reviewerReplay.ok, false);
  assert.equal(reviewerReplay.error, SANDBOX_WALKTHROUGH_ERRORS.PERMISSION_DENIED);

  const mobile = createSandboxWalkthrough({ role: 'restricted-mobile', walkthroughId: 'undo-mobile', now: NOW });
  const mobileUndo = undoSandboxWalkthrough(mobile, {
    checkpointId: mobile.checkpoints[0].checkpointId,
    expectedRevision: mobile.revision,
    now: NOW,
  });
  assert.equal(mobileUndo.ok, false);
  assert.equal(mobileUndo.error, SANDBOX_WALKTHROUGH_ERRORS.PERMISSION_DENIED);

  // Operator may undo and replay an environment checkpoint.
  let operator = createSandboxWalkthrough({ role: 'operator', walkthroughId: 'undo-operator', now: NOW });
  operator = succeed(operator).snapshot; // create-workspace
  assert.equal(operator.stepIndex, 1);
  const operatorUndo = undoSandboxWalkthrough(operator, {
    checkpointId: operator.checkpoints[0].checkpointId,
    expectedRevision: operator.revision,
    now: NOW,
  });
  assert.equal(operatorUndo.ok, true);
  assert.equal(operatorUndo.snapshot.stepIndex, 0);
  assert.equal(operatorUndo.snapshot.undoCount, 1);
  const operatorReplay = replaySandboxWalkthrough(operatorUndo.snapshot, {
    checkpointId: operatorUndo.snapshot.checkpoints[0].checkpointId,
    expectedRevision: operatorUndo.snapshot.revision,
    now: NOW,
  });
  assert.equal(operatorReplay.ok, true);
  assert.equal(operatorReplay.snapshot.replayCount, 1);
  assert.equal(operatorReplay.snapshot.undoCount, 1);
  assert.equal(operatorReplay.snapshot.stepIndex, 0);
  assert.equal(operatorReplay.snapshot.cleanup.confirmed, false);

  // Developer completes the seven-step path without cleanup; undo still works before cleanup.
  let developer = createSandboxWalkthrough({ role: 'developer', walkthroughId: 'undo-developer', now: NOW });
  developer = advanceTo(developer, 7);
  assert.equal(developer.status, 'completed');
  assert.equal(developer.cleanup.confirmed, false);
  assert.equal(getNextSandboxWalkthroughAction(developer), null);
  const developerUndo = undoSandboxWalkthrough(developer, {
    checkpointId: developer.checkpoints[6].checkpointId,
    expectedRevision: developer.revision,
    now: NOW,
  });
  assert.equal(developerUndo.ok, true);
  assert.equal(developerUndo.snapshot.stepIndex, 6);
  assert.equal(developerUndo.snapshot.status, 'active');
  assert.equal(developerUndo.snapshot.change.status, 'rejected');
  assert.equal(developerUndo.snapshot.cleanup.confirmed, false);
});

// ---------------------------------------------------------------------------
// Role paths
// ---------------------------------------------------------------------------

test('developer path walks seven steps and never offers or confirms cleanup', () => {
  let snapshot = createSandboxWalkthrough({ role: 'developer', walkthroughId: 'dev-path', now: NOW });
  const completed = advanceTo(snapshot, 7);
  snapshot = completed;
  assert.equal(snapshot.status, 'completed');
  assert.equal(snapshot.stepIndex, 7);
  assert.deepEqual(snapshot.progress.map((entry) => entry.stepId), ROLE_PATHS.developer);
  assert.equal(snapshot.progress.every((entry) => entry.state === 'confirmed'), true);
  assert.equal(snapshot.cleanup.confirmed, false);
  assert.equal(snapshot.cleanup.receiptId, null);
  assert.equal(getNextSandboxWalkthroughAction(snapshot), null);
  const view = getSandboxWalkthroughView(snapshot);
  assert.equal(view.progress.confirmed, 7);
  assert.equal(view.visibleSteps.some((step) => step.stepId === 'cleanup'), false);
  assert.ok(view.hiddenSteps.some((step) => step.stepId === 'cleanup'));
  assert.equal(view.disabledCapabilities.some((entry) => entry.capability === 'workspace.cleanup'), true);
  assert.equal(view.change.status, 'restored');
  // Attempting a cleanup advance is impossible: the role path has no such step.
  const cleanupReceipt = {
    receiptId: 'receipt-nope',
    actionId: `swk:dev-path:cleanup:r${snapshot.revision}`,
    stepId: 'cleanup',
    status: 'succeeded',
  };
  const denied = advanceSandboxWalkthrough(snapshot, {
    stepId: 'cleanup',
    revision: snapshot.revision,
    receipt: cleanupReceipt,
    now: NOW,
  });
  assert.equal(denied.ok, false);
  assert.equal(denied.error, SANDBOX_WALKTHROUGH_ERRORS.ALREADY_COMPLETED);
  assert.equal(denied.snapshot, snapshot);
  assert.equal(denied.snapshot.cleanup.confirmed, false);
});

test('reviewer path is review → reject → restore with review baselined on its initial checkpoint', () => {
  let snapshot = createSandboxWalkthrough({ role: 'reviewer', walkthroughId: 'reviewer-path', now: NOW });
  assert.equal(getNextSandboxWalkthroughAction(snapshot).stepId, 'review-change');
  snapshot = succeed(snapshot).snapshot;
  assert.equal(snapshot.change.status, 'proposed');
  assert.equal(snapshot.change.safeState, false);
  assert.equal(snapshot.change.baselineCheckpointId, 'cp-00-000');
  snapshot = succeed(snapshot).snapshot;
  assert.equal(snapshot.change.status, 'rejected');
  assert.equal(snapshot.change.safeState, true);
  assert.equal(snapshot.stepIndex, 2);
  snapshot = succeed(snapshot).snapshot;
  assert.equal(snapshot.change.status, 'restored');
  assert.equal(snapshot.change.safeState, true);
  assert.equal(snapshot.change.restoredFromCheckpointId, 'cp-00-000');
  assert.equal(snapshot.status, 'completed');
  assert.deepEqual(snapshot.progress.map((entry) => entry.stepId), ROLE_PATHS.reviewer);
  assert.equal(snapshot.cleanup.confirmed, false);
  assert.equal(snapshot.checkpoints.length, 4);
  assert.equal(getNextSandboxWalkthroughAction(snapshot), null);
});

test('operator path is create → restore → cleanup and has no prompt, steer or review authority', () => {
  let snapshot = createSandboxWalkthrough({ role: 'operator', walkthroughId: 'operator-path', now: NOW });
  assert.equal(getNextSandboxWalkthroughAction(snapshot).stepId, 'create-workspace');
  snapshot = succeed(snapshot).snapshot;
  assert.equal(snapshot.change.status, 'none');
  assert.equal(snapshot.change.safeState, true);
  const view1 = getSandboxWalkthroughView(snapshot);
  assert.deepEqual(view1.visibleSteps.map((step) => step.stepId), ['create-workspace', 'restore-state', 'cleanup']);
  for (const hidden of ['connect-local-model', 'submit-prompt', 'steer', 'review-change', 'reject-change']) {
    assert.ok(view1.hiddenSteps.some((step) => step.stepId === hidden));
  }
  assert.equal(view1.permissions['prompt.submit'], false);
  assert.equal(view1.permissions['change.review'], false);
  assert.equal(view1.permissions['change.reject'], false);
  assert.equal(view1.canUndo, true);

  snapshot = succeed(snapshot).snapshot;
  assert.equal(snapshot.change.status, 'restored');
  assert.equal(snapshot.change.restoredFromCheckpointId, 'cp-00-000');
  assert.equal(snapshot.change.restoredAt, NOW);
  assert.equal(snapshot.cleanup.confirmed, false);

  snapshot = succeed(snapshot).snapshot;
  assert.equal(snapshot.status, 'completed');
  assert.equal(snapshot.cleanup.confirmed, true);
  assert.deepEqual(snapshot.progress.map((entry) => entry.stepId), ROLE_PATHS.operator);
  assert.equal(snapshot.checkpoints.length, 4);
});

test('restricted-mobile path exposes only review and reject, with no restore, cleanup, undo or replay', () => {
  let snapshot = createSandboxWalkthrough({ role: 'restricted-mobile', walkthroughId: 'mobile-path', now: NOW });
  const action = getNextSandboxWalkthroughAction(snapshot);
  assert.equal(action.stepId, 'review-change');
  assert.equal(action.permission, 'change.review');
  snapshot = succeed(snapshot).snapshot;
  assert.equal(snapshot.change.status, 'proposed');
  assert.equal(snapshot.change.safeState, false);
  snapshot = succeed(snapshot).snapshot;
  assert.equal(snapshot.change.status, 'rejected');
  assert.equal(snapshot.change.safeState, true);
  assert.equal(snapshot.status, 'completed');
  assert.equal(snapshot.progress.length, 2);
  assert.equal(snapshot.cleanup.confirmed, false);
  assert.equal(snapshot.checkpoints.length, 3);
  assert.equal(snapshot.change.restoredAt, null);
  assert.equal(getNextSandboxWalkthroughAction(snapshot), null);
  const view = getSandboxWalkthroughView(snapshot);
  assert.deepEqual(view.visibleSteps.map((step) => step.stepId), ['review-change', 'reject-change']);
  assert.equal(view.visibleSteps[0].expectedResult.length > 20, true);
  assert.equal(view.visibleSteps[0].recovery.length >= 2, true);
  assert.equal(view.canUndo, false);
  assert.equal(view.canReplay, false);
  assert.equal(view.permissions['state.restore'], false);
  assert.equal(view.permissions['workspace.cleanup'], false);
  assert.equal(view.hiddenSteps.length, 6);
});

// ---------------------------------------------------------------------------
// Persistence, restart, determinism, clock injection
// ---------------------------------------------------------------------------

test('a serialized snapshot round-trips and a restarted walkthrough resumes exactly', () => {
  const original = createSandboxWalkthrough({ walkthroughId: 'resume', now: NOW });
  let left = advanceTo(original, 3);
  const serialized = serializeSandboxWalkthrough(left);
  assert.equal(typeof serialized, 'string');
  const loaded = deserializeSandboxWalkthrough(serialized);
  assert.deepEqual(loaded, left);
  assert.equal(loaded.digest, left.digest);
  assert.equal(Object.isFrozen(loaded), true);
  assert.equal(verifySandboxWalkthrough(loaded).ok, true);
  assert.equal(computeSandboxWalkthroughDigest(loaded), loaded.digest);

  // Continue both copies with the same receipts; they stay identical.
  const leftAction = getNextSandboxWalkthroughAction(left);
  const loadedAction = getNextSandboxWalkthroughAction(loaded);
  assert.deepEqual(leftAction, loadedAction);
  const request = {
    stepId: leftAction.stepId,
    revision: leftAction.revision,
    receipt: makeReceipt(leftAction, 'succeeded', 'receipt-resume'),
    now: LATER,
  };
  const leftNext = advanceSandboxWalkthrough(left, request);
  const loadedNext = advanceSandboxWalkthrough(loaded, request);
  assert.equal(leftNext.ok, true);
  assert.equal(loadedNext.ok, true);
  assert.equal(leftNext.snapshot.digest, loadedNext.snapshot.digest);
  assert.deepEqual(loadedNext.snapshot, leftNext.snapshot);
  assert.equal(leftNext.snapshot.revision, 4);

  // A complete run from a deserialized initial snapshot equals the uninterrupted run.
  const initial = createSandboxWalkthrough({ walkthroughId: 'resume-full', now: NOW });
  let uninterrupted = initial;
  for (let i = 0; i < 8; i += 1) uninterrupted = succeed(uninterrupted).snapshot;
  let restarted = deserializeSandboxWalkthrough(serializeSandboxWalkthrough(initial));
  // Restart after every single step.
  for (let i = 0; i < 8; i += 1) {
    restarted = deserializeSandboxWalkthrough(serializeSandboxWalkthrough(restarted));
    restarted = succeed(restarted, { receiptId: `receipt-full-${i}` }).snapshot;
  }
  // Uninterrupted run used default receipt ids, so compare state rather than receipt ids.
  assert.equal(restarted.status, uninterrupted.status);
  assert.equal(restarted.stepIndex, uninterrupted.stepIndex);
  assert.equal(restarted.revision, uninterrupted.revision);
  assert.equal(restarted.change.status, uninterrupted.change.status);
  assert.equal(restarted.cleanup.confirmed, uninterrupted.cleanup.confirmed);
  assert.equal(restarted.checkpoints.length, uninterrupted.checkpoints.length);
  assert.equal(verifySandboxWalkthrough(restarted).ok, true);
});

test('tampered snapshots fail verification, deserialization and every transition', () => {
  const snapshot = createSandboxWalkthrough({ walkthroughId: 'tamper', now: NOW });
  const parsed = JSON.parse(JSON.stringify(snapshot));
  parsed.progress[0].state = 'confirmed';
  assert.equal(verifySandboxWalkthrough(parsed).ok, false);
  assert.equal(verifySandboxWalkthrough(parsed).error, SANDBOX_WALKTHROUGH_ERRORS.DIGEST_MISMATCH);
  assert.throws(
    () => deserializeSandboxWalkthrough(JSON.stringify(parsed)),
    (error) => error instanceof SandboxWalkthroughError && error.code === SANDBOX_WALKTHROUGH_ERRORS.DIGEST_MISMATCH,
  );
  assert.throws(
    () => getNextSandboxWalkthroughAction(parsed),
    (error) => error instanceof SandboxWalkthroughError && error.code === SANDBOX_WALKTHROUGH_ERRORS.DIGEST_MISMATCH,
  );
  assert.throws(
    () => getSandboxWalkthroughView(parsed),
    (error) => error instanceof SandboxWalkthroughError && error.code === SANDBOX_WALKTHROUGH_ERRORS.DIGEST_MISMATCH,
  );
  assert.throws(
    () => serializeSandboxWalkthrough(parsed),
    (error) => error instanceof SandboxWalkthroughError && error.code === SANDBOX_WALKTHROUGH_ERRORS.DIGEST_MISMATCH,
  );

  const action = getNextSandboxWalkthroughAction(snapshot);
  const receipt = makeReceipt(action, 'succeeded');
  const advance = advanceSandboxWalkthrough(parsed, {
    stepId: action.stepId,
    revision: 0,
    receipt,
    now: NOW,
  });
  assert.equal(advance.ok, false);
  assert.equal(advance.error, SANDBOX_WALKTHROUGH_ERRORS.DIGEST_MISMATCH);
  assert.equal(advance.snapshot, parsed);

  const undo = undoSandboxWalkthrough(parsed, {
    checkpointId: snapshot.checkpoints[0].checkpointId,
    expectedRevision: 0,
    now: NOW,
  });
  assert.equal(undo.ok, false);
  assert.equal(undo.error, SANDBOX_WALKTHROUGH_ERRORS.DIGEST_MISMATCH);

  assert.throws(
    () => deserializeSandboxWalkthrough('{not json'),
    (error) => error instanceof SandboxWalkthroughError && error.code === SANDBOX_WALKTHROUGH_ERRORS.INVALID_SNAPSHOT,
  );
  assert.equal(verifySandboxWalkthrough({}).error, SANDBOX_WALKTHROUGH_ERRORS.INVALID_SNAPSHOT);
  assert.equal(verifySandboxWalkthrough(null).error, SANDBOX_WALKTHROUGH_ERRORS.INVALID_SNAPSHOT);
  assert.equal(verifySandboxWalkthrough({ schema: 'other', version: 1 }).error, SANDBOX_WALKTHROUGH_ERRORS.INVALID_SNAPSHOT);
});

test('the digest is deterministic, changes with inputs, and no transition mutates its inputs', () => {
  const build = (walkthroughId, now = NOW) => {
    let snapshot = createSandboxWalkthrough({ walkthroughId, now });
    for (let i = 0; i < 3; i += 1) snapshot = succeed(snapshot, { now }).snapshot;
    return snapshot;
  };
  const a = build('determinism');
  const b = build('determinism');
  assert.equal(a.digest, b.digest);
  assert.notEqual(build('determinism-other').digest, a.digest);
  assert.notEqual(build('determinism', LATER).digest, a.digest);
  assert.equal(computeSandboxWalkthroughDigest(a), a.digest);

  const before = JSON.stringify(a);
  const action = getNextSandboxWalkthroughAction(a);
  const receipt = makeReceipt(action, 'succeeded');
  const receiptBefore = JSON.stringify(receipt);
  const result = advanceSandboxWalkthrough(a, {
    stepId: action.stepId,
    revision: action.revision,
    receipt,
    now: NOW,
  });
  assert.equal(result.ok, true);
  assert.equal(JSON.stringify(a), before, 'advance must not mutate the input snapshot');
  assert.equal(JSON.stringify(receipt), receiptBefore, 'advance must not mutate the receipt');
  assert.notEqual(result.snapshot.digest, a.digest);
  assert.notEqual(result.snapshot, a);
  assert.equal(Object.isFrozen(result.snapshot), true);
  assert.equal(Object.isFrozen(result.snapshot.progress), true);
  assert.equal(Object.isFrozen(result.snapshot.progress[0]), true);
  assert.equal(Object.isFrozen(a), true);

  // View and action builders do not mutate either.
  const viewBefore = JSON.stringify(result.snapshot);
  getSandboxWalkthroughView(result.snapshot);
  getNextSandboxWalkthroughAction(result.snapshot);
  assert.equal(JSON.stringify(result.snapshot), viewBefore);
});

test('time comes only from the injected now/clock; creation without it is refused', () => {
  assert.throws(
    () => createSandboxWalkthrough({ walkthroughId: 'no-clock' }),
    (error) => error instanceof SandboxWalkthroughError && error.code === SANDBOX_WALKTHROUGH_ERRORS.CLOCK_REQUIRED,
  );
  assert.throws(
    () => createSandboxWalkthrough({ walkthroughId: 'bad-clock', clock: () => 12345 }),
    (error) => error instanceof SandboxWalkthroughError && error.code === SANDBOX_WALKTHROUGH_ERRORS.CLOCK_REQUIRED,
  );
  const clocked = createSandboxWalkthrough({
    walkthroughId: 'clocked',
    clock: () => NOW,
  });
  assert.equal(clocked.createdAt, NOW);
  assert.equal(clocked.updatedAt, NOW);

  const laterSnapshot = createSandboxWalkthrough({
    walkthroughId: 'clocked-later',
    clock: () => NOW,
  });
  const action = getNextSandboxWalkthroughAction(laterSnapshot);
  const tick = () => LATER;
  const fresh = advanceSandboxWalkthrough(laterSnapshot, {
    stepId: action.stepId,
    revision: action.revision,
    receipt: makeReceipt(action, 'succeeded'),
    clock: tick,
  });
  assert.equal(fresh.ok, true);
  assert.equal(fresh.snapshot.updatedAt, LATER);
  assert.equal(fresh.snapshot.createdAt, NOW);

  // A continuation with no clock falls back to the last injected updatedAt.
  const nextAction = getNextSandboxWalkthroughAction(fresh.snapshot);
  const continued = advanceSandboxWalkthrough(fresh.snapshot, {
    stepId: nextAction.stepId,
    revision: nextAction.revision,
    receipt: makeReceipt(nextAction, 'succeeded'),
  });
  assert.equal(continued.ok, true);
  assert.equal(continued.snapshot.updatedAt, LATER);

  // Creation validations.
  assert.throws(
    () => createSandboxWalkthrough({ walkthroughId: 'bad id with spaces', now: NOW }),
    (error) => error instanceof SandboxWalkthroughError && error.code === SANDBOX_WALKTHROUGH_ERRORS.INVALID_ID,
  );
  assert.throws(
    () => createSandboxWalkthrough({ walkthroughId: '', now: NOW }),
    (error) => error instanceof SandboxWalkthroughError && error.code === SANDBOX_WALKTHROUGH_ERRORS.INVALID_ID,
  );
  assert.throws(
    () => createSandboxWalkthrough({ walkthroughId: 'bad-role', role: 'admin', now: NOW }),
    (error) => error instanceof SandboxWalkthroughError && error.code === SANDBOX_WALKTHROUGH_ERRORS.INVALID_ROLE,
  );
  // Role defaults to owner.
  assert.equal(createSandboxWalkthrough({ walkthroughId: 'default-role', now: NOW }).role, 'owner');
});

test('descriptor payloads are synthetic data only: no URLs, absolute paths, secrets or executable fields', () => {
  let snapshot = createSandboxWalkthrough({ walkthroughId: 'data-only', now: NOW });
  const descriptors = [];
  while (snapshot.stepIndex < 8) {
    const action = getNextSandboxWalkthroughAction(snapshot);
    descriptors.push(action);
    const serializedAction = JSON.stringify(action);
    assert.equal(/https?:\/\//i.test(serializedAction), false, `${action.stepId} descriptor must not include a URL`);
    assert.equal(serializedAction.includes('/Users/'), false);
    assert.equal(/AKIA|sk-[A-Za-z0-9]{20}|gh[pousr]_[A-Za-z0-9]{20}/.test(serializedAction), false);
    assert.equal(action.descriptor.hostMustPerform, true);
    assert.equal(action.descriptor.corePerformsAction, false);
    snapshot = succeed(snapshot).snapshot;
  }
  assert.equal(descriptors.length, 8);
  assert.equal(new Set(descriptors.map((action) => action.actionId)).size, 8);
  assert.equal(new Set(descriptors.map((action) => action.kind)).size, 8);
  for (const action of descriptors) {
    assert.equal(typeof action, 'object');
    assert.equal(typeof action.expectedResult, 'string');
    assert.equal(action.requiresHostExecution, true);
    // No functions, no callbacks, no execution handle anywhere in the action.
    assert.equal(JSON.stringify(JSON.parse(JSON.stringify(action))), JSON.stringify(action));
    const stack = [action];
    while (stack.length) {
      const value = stack.pop();
      assert.notEqual(typeof value, 'function');
      if (value && typeof value === 'object') for (const key of Object.keys(value)) stack.push(value[key]);
    }
  }
  // Read-only review descriptor explicitly says the proposed change is not applied.
  const review = descriptors.find((action) => action.stepId === 'review-change');
  assert.equal(review.descriptor.proposedChange.applied, false);
  const cleanup = descriptors.find((action) => action.stepId === 'cleanup');
  assert.equal(cleanup.descriptor.confirmsWithReceiptOnly, true);
  const connect = descriptors.find((action) => action.stepId === 'connect-local-model');
  assert.equal(connect.descriptor.connection.approved, true);
  assert.equal(connect.descriptor.connection.networkEgress, false);
});
