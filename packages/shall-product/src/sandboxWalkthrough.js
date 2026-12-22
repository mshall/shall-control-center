/**
 * V10 H02 / H03 / H05 — pure deterministic safe sandbox walkthrough core.
 *
 * An OPTIONAL, resumable and replayable first-time owner path described as a
 * small state machine. The core never creates a workspace, never contacts a
 * model, never runs a prompt, never writes or restores a file and never
 * deletes anything. Every step is a DATA-ONLY descriptor that the caller host
 * must perform; the snapshot only records receipts the host observed.
 *
 * Hard boundaries:
 *   - No filesystem, network, process, timer or randomness access. The only
 *     import is node:crypto's SHA-256 for a deterministic snapshot digest.
 *   - No ambient clock. `now` or `clock()` is injected by the caller; every
 *     state-changing operation needs a timestamp (falls back to the last
 *     injected `updatedAt` for continuation).
 *   - No real action: a step is never "done" because a descriptor was built.
 *     Progress, change status, restore status and cleanup confirmation only
 *     move after a matching host receipt is applied.
 *   - Receipts confirm "observed by the host"; this module cannot prove the
 *     host told the truth and does not try to. It is a record, not authority.
 *   - No ambient prompt content, secrets, paths or real project identifiers.
 *     Descriptor payloads are synthetic fixtures only.
 *   - Snapshots are JSON-serializable and deeply frozen. Digest verification
 *     detects accidental corruption; it is not a tamper-proof signature.
 *
 * Step order (role paths are filtered subsets, in this order):
 *   create-workspace → connect-local-model → submit-prompt → steer →
 *   review-change → reject-change → restore-state → cleanup
 *
 * Role paths (visible steps differ, as do permission descriptors):
 *   owner              all 8 steps, full local walkthrough
 *   developer          7 steps (everything except cleanup)
 *   reviewer           review-change, reject-change, restore-state
 *   operator           create-workspace, restore-state, cleanup
 *   restricted-mobile  review-change, reject-change (no undo/replay)
 *
 * Directive anchors:
 *   docs/implementation/V7_1_AUTHORITATIVE_CROSSWALK.md §16 H02, H03, H05
 *   docs/implementation/workstreams/v10-help-core.md (H01/H06/H07/H08 sibling)
 *   docs/implementation/workstreams/v10-h02-walkthrough.md
 */

import { createHash } from 'node:crypto';

export const SANDBOX_WALKTHROUGH_SCHEMA = 'shall.sandboxWalkthrough.v1';
export const SANDBOX_WALKTHROUGH_ACTION_SCHEMA = 'shall.sandboxWalkthrough.action.v1';
export const SANDBOX_WALKTHROUGH_VERSION = 1;

/** Capability declaration of the pure core. No false "it did the thing" flags. */
export const SANDBOX_WALKTHROUGH_CAPABILITIES = Object.freeze({
  performsHostActions: false,
  writesFiles: false,
  deletesFiles: false,
  usesNetwork: false,
  usesAmbientClock: false,
  usesRandomness: false,
  executesPrompts: false,
  connectsProviders: false,
  mutatesOutsideSnapshot: false,
  requiresHostExecutionForEffects: true,
  descriptorsAreDataOnly: true,
  receiptsAreObservedNotAuthority: true,
});

export const SANDBOX_WALKTHROUGH_ERRORS = Object.freeze({
  INVALID_ROLE: 'walkthrough/invalid-role',
  INVALID_ID: 'walkthrough/invalid-id',
  CLOCK_REQUIRED: 'walkthrough/clock-required',
  INVALID_SNAPSHOT: 'walkthrough/invalid-snapshot',
  DIGEST_MISMATCH: 'walkthrough/digest-mismatch',
  REVISION_CONFLICT: 'walkthrough/revision-conflict',
  STEP_MISMATCH: 'walkthrough/step-mismatch',
  PERMISSION_DENIED: 'walkthrough/permission-denied',
  RECEIPT_INVALID: 'walkthrough/receipt-invalid',
  RECEIPT_MISMATCH: 'walkthrough/receipt-mismatch',
  IDEMPOTENCY_CONFLICT: 'walkthrough/idempotency-conflict',
  ALREADY_COMPLETED: 'walkthrough/already-completed',
  UNKNOWN_CHECKPOINT: 'walkthrough/unknown-checkpoint',
  CHECKPOINT_IRREVERSIBLE: 'walkthrough/checkpoint-irreversible',
});

export const SANDBOX_WALKTHROUGH_RECEIPT_STATUSES = Object.freeze(['succeeded', 'failed']);

/** Errors thrown by constructors and read helpers (transitions return results). */
export class SandboxWalkthroughError extends Error {
  constructor(code, message) {
    super(message || code);
    this.name = 'SandboxWalkthroughError';
    this.code = code;
  }
}

const clone = (value) => JSON.parse(JSON.stringify(value));

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function canonicalValue(value) {
  if (Array.isArray(value)) return value.map(canonicalValue);
  if (isPlainObject(value)) {
    const out = {};
    for (const key of Object.keys(value).sort()) {
      if (value[key] !== undefined) out[key] = canonicalValue(value[key]);
    }
    return out;
  }
  return value;
}

function stableStringify(value) {
  return JSON.stringify(canonicalValue(value));
}

function digestOf(snapshot) {
  const rest = {};
  for (const key of Object.keys(snapshot)) {
    if (key !== 'digest') rest[key] = snapshot[key];
  }
  return createHash('sha256').update(stableStringify(rest)).digest('hex');
}

function seal(snapshot) {
  const copy = clone(snapshot);
  delete copy.digest;
  copy.digest = digestOf(copy);
  return deepFreeze(copy);
}

// ---------------------------------------------------------------------------
// Step definitions — explanation and recovery for every role-visible step.
// ---------------------------------------------------------------------------

const STEP_DEFINITIONS = [
  {
    id: 'create-workspace',
    order: 1,
    title: 'Create a disposable synthetic workspace',
    summary: 'Ask the host to create an empty sandbox workspace that contains no owner project, file or account data.',
    permission: 'workspace.create',
    expectedResult: 'The host returns a receipt for a new disposable synthetic workspace named sandbox-<walkthroughId>. No real workspace, project or user file is touched.',
    recovery: [
      { id: 'retry', description: 'Fix the host-side cause, then retry this step with the current revision and a fresh receipt.' },
      { id: 'start-new-walkthrough', description: 'If a synthetic workspace cannot be created at all, abandon this walkthrough and create a new one with a new walkthroughId.' },
    ],
  },
  {
    id: 'connect-local-model',
    order: 2,
    title: 'Approve a local model connection descriptor',
    summary: 'Select only the pre-approved local sandbox model descriptor. No remote provider, credential or paid route is involved.',
    permission: 'model.connect',
    expectedResult: 'The host confirms it selected the pre-approved local sandbox model descriptor and made no network call; the receipt is the only recorded proof.',
    recovery: [
      { id: 'retry', description: 'Retry with the approved local descriptor after fixing the host-side connection error.' },
      { id: 'stay-local', description: 'If only a remote, unapproved or paid model is available, stop: never substitute one for the approved local sandbox model.' },
    ],
  },
  {
    id: 'submit-prompt',
    order: 3,
    title: 'Submit a harmless synthetic prompt',
    summary: 'Send the fixed harmless prompt to the local sandbox run in the disposable workspace only.',
    permission: 'prompt.submit',
    expectedResult: 'The host confirms it submitted the harmless synthetic prompt to the sandbox workspace and observed a response; no real data and no paid provider were used.',
    recovery: [
      { id: 'retry', description: 'Retry the harmless prompt after fixing the local model or workspace error.' },
      { id: 'restart-from-checkpoint', description: 'If the run cannot start, undo or replay from the previous checkpoint and redo the failed step with a fresh receipt.' },
    ],
  },
  {
    id: 'steer',
    order: 4,
    title: 'Steer the synthetic run',
    summary: 'Send one bounded follow-up instruction to the running synthetic prompt and read back the steered result.',
    permission: 'steer.submit',
    expectedResult: 'The host receipt confirms the steer was submitted, delivered and incorporated into the synthetic run. Submission alone is not proof of delivery or incorporation.',
    recovery: [
      { id: 'retry', description: 'Resubmit the same steer after fixing the host-side failure and require a receipt that covers delivery and incorporation.' },
      { id: 'restart-from-checkpoint', description: 'If the running synthetic prompt is gone, replay from the previous checkpoint and redo prompt then steer.' },
    ],
  },
  {
    id: 'review-change',
    order: 5,
    title: 'Review the proposed synthetic diff',
    summary: 'Display the harmless proposed change for hello.txt and record that it was reviewed. Nothing is written; the change stays proposed.',
    permission: 'change.review',
    expectedResult: 'The host confirms the synthetic diff was shown for review. The walkthrough change becomes proposed and awaits a decision; no file is written.',
    recovery: [
      { id: 'retry', description: 'Retry showing the synthetic diff. If the host shows unexpected or non-synthetic paths, stop and reject instead of continuing.' },
      { id: 'reject-and-restore', description: 'If the diff cannot be trusted, go straight to reject-change and then restore-state from the last safe checkpoint.' },
    ],
  },
  {
    id: 'reject-change',
    order: 6,
    title: 'Reject the proposed change',
    summary: 'Tell the host to discard the proposed synthetic diff. This is the safe decision for the first walkthrough.',
    permission: 'change.reject',
    expectedResult: 'The host confirms the proposed change was rejected and discarded. The walkthrough change becomes rejected, safeState is true and nothing was applied.',
    recovery: [
      { id: 'retry', description: 'Retry the reject with the current revision and a fresh receipt; until then the change stays proposed, not rejected.' },
      { id: 'restore-from-checkpoint', description: 'If rejection cannot be confirmed, do not continue; restore the synthetic workspace from the last safe checkpoint and verify it with a receipt.' },
    ],
  },
  {
    id: 'restore-state',
    order: 7,
    title: 'Restore the synthetic workspace state',
    summary: 'Ask the host to restore the disposable workspace to the checkpoint taken before the proposed change and confirm it matches.',
    permission: 'state.restore',
    expectedResult: 'The host confirms the synthetic workspace matches the pre-change checkpoint. The walkthrough change becomes restored with safeState true.',
    recovery: [
      { id: 'retry', description: 'Retry restore from the same checkpoint and require a receipt that the state matches it.' },
      { id: 'manual-baseline', description: 'If restore keeps failing, leave restored unset, report the leftover synthetic workspace and do not claim recovery; delete only the disposable workspace via cleanup.' },
    ],
  },
  {
    id: 'cleanup',
    order: 8,
    title: 'Clean up the disposable workspace',
    summary: 'Ask the host to delete only the disposable synthetic workspace and its files.',
    permission: 'workspace.cleanup',
    expectedResult: 'The host confirms the disposable synthetic workspace was removed. Only then does cleanup.confirmed become true and the walkthrough complete.',
    recovery: [
      { id: 'retry', description: 'Retry cleanup with the current revision; cleanup.confirmed stays false until a success receipt is applied.' },
      { id: 'report-leftover', description: 'If cleanup fails, keep the walkthrough not completed and report the leftover synthetic workspace to its owner; never claim it was removed.' },
    ],
  },
];

export const SANDBOX_WALKTHROUGH_STEPS = deepFreeze(clone(STEP_DEFINITIONS));
export const SANDBOX_WALKTHROUGH_STEP_IDS = Object.freeze(STEP_DEFINITIONS.map((step) => step.id));

const STEP_BY_ID = new Map(STEP_DEFINITIONS.map((step) => [step.id, step]));

/** Permissions: one per step plus the checkpoint-only undo/replay controls. */
export const SANDBOX_WALKTHROUGH_PERMISSIONS = Object.freeze([
  ...STEP_DEFINITIONS.map((step) => step.permission),
  'walkthrough.undo',
  'walkthrough.replay',
]);

function makeRolePolicy(role, { label, summary, steps, granted, restrictions, disabledReasons }) {
  const permissions = {};
  for (const permission of SANDBOX_WALKTHROUGH_PERMISSIONS) permissions[permission] = granted.includes(permission);
  const disabledCapabilities = SANDBOX_WALKTHROUGH_PERMISSIONS.filter((permission) => !permissions[permission]).map((permission) => ({
    capability: permission,
    reason: disabledReasons[permission] || `Not part of the ${role} walkthrough path.`,
  }));
  return deepFreeze({
    role,
    label,
    summary,
    steps: [...steps],
    permissions,
    disabledCapabilities,
    restrictions: [...restrictions],
  });
}

const OWNER_STEPS = [...SANDBOX_WALKTHROUGH_STEP_IDS];

const ROLE_POLICIES = {
  owner: makeRolePolicy('owner', {
    label: 'Owner',
    summary: 'Full local walkthrough: every safe-path step from disposable workspace to confirmed cleanup.',
    steps: OWNER_STEPS,
    granted: SANDBOX_WALKTHROUGH_PERMISSIONS,
    restrictions: ['Still synthetic, descriptor-only and disposable: the core never touches a real owner environment.'],
    disabledReasons: {},
  }),
  developer: makeRolePolicy('developer', {
    label: 'Developer',
    summary: 'Build and review the synthetic walkthrough locally; cleanup is reserved for the owner or operator.',
    steps: OWNER_STEPS.filter((id) => id !== 'cleanup'),
    granted: SANDBOX_WALKTHROUGH_PERMISSIONS.filter((permission) => permission !== 'workspace.cleanup'),
    restrictions: ['May use only the approved local sandbox model descriptor and the disposable synthetic workspace.'],
    disabledReasons: {
      'workspace.cleanup': 'Cleanup is reserved for the owner or operator; the developer path ends after restore-state.',
    },
  }),
  reviewer: makeRolePolicy('reviewer', {
    label: 'Reviewer',
    summary: 'Review the proposed synthetic diff, reject it and confirm the restore. Creation and prompting belong to another role path.',
    steps: ['review-change', 'reject-change', 'restore-state'],
    granted: ['change.review', 'change.reject', 'state.restore'],
    restrictions: ['Reviewer path starts at the review step and assumes a synthetic proposed diff is already in the run.'],
    disabledReasons: {
      'workspace.create': 'The reviewer path starts at review; workspace creation is not a reviewer permission.',
      'model.connect': 'Model connection is not a reviewer permission.',
      'prompt.submit': 'Prompting is not a reviewer permission.',
      'steer.submit': 'Steering is not a reviewer permission.',
      'workspace.cleanup': 'Cleanup is reserved for the owner or operator.',
      'walkthrough.undo': 'Only the owner, developer or operator may undo to a checkpoint.',
      'walkthrough.replay': 'Only the owner, developer or operator may replay from a checkpoint.',
    },
  }),
  operator: makeRolePolicy('operator', {
    label: 'Operator',
    summary: 'Own the disposable environment lifecycle only: create the synthetic workspace, restore it and clean it up.',
    steps: ['create-workspace', 'restore-state', 'cleanup'],
    granted: ['workspace.create', 'state.restore', 'workspace.cleanup', 'walkthrough.undo', 'walkthrough.replay'],
    restrictions: ['Environment lifecycle only: no prompt, steer, review or reject authority.'],
    disabledReasons: {
      'model.connect': 'Model connection is not an operator permission.',
      'prompt.submit': 'Prompting is not an operator permission.',
      'steer.submit': 'Steering is not an operator permission.',
      'change.review': 'Reviewing the proposed diff is not an operator permission.',
      'change.reject': 'Rejecting the proposed diff is not an operator permission.',
    },
  }),
  'restricted-mobile': makeRolePolicy('restricted-mobile', {
    label: 'Restricted mobile',
    summary: 'Narrow touch path: view the proposed synthetic diff and reject it only. No workspace, model, prompt, steer, restore, cleanup, undo or replay.',
    steps: ['review-change', 'reject-change'],
    granted: ['change.review', 'change.reject'],
    restrictions: ['Restricted mobile hides workspace, model, prompt, steer, restore and cleanup steps.'],
    disabledReasons: {
      'workspace.create': 'Workspace creation is hidden and disabled on the restricted mobile path.',
      'model.connect': 'Model connection is hidden and disabled on the restricted mobile path.',
      'prompt.submit': 'Prompting is hidden and disabled on the restricted mobile path.',
      'steer.submit': 'Steering is hidden and disabled on the restricted mobile path.',
      'state.restore': 'Restore is hidden and disabled on the restricted mobile path.',
      'workspace.cleanup': 'Cleanup is hidden and disabled on the restricted mobile path.',
      'walkthrough.undo': 'Undo is not available on the restricted mobile path.',
      'walkthrough.replay': 'Replay is not available on the restricted mobile path.',
    },
  }),
};

export const SANDBOX_WALKTHROUGH_ROLES = Object.freeze(Object.keys(ROLE_POLICIES));

function requireRole(role) {
  if (!Object.prototype.hasOwnProperty.call(ROLE_POLICIES, role)) {
    throw new SandboxWalkthroughError(
      SANDBOX_WALKTHROUGH_ERRORS.INVALID_ROLE,
      `Unknown walkthrough role: ${String(role)}`,
    );
  }
  return ROLE_POLICIES[role];
}

/** Role policy descriptor: visible steps, permissions, disabled capabilities, restrictions. */
export function getSandboxWalkthroughRole(role) {
  return deepFreeze(clone(requireRole(role)));
}

/** All five role descriptors in a stable order. */
export function listSandboxWalkthroughRoles() {
  return deepFreeze(clone(SANDBOX_WALKTHROUGH_ROLES.map((role) => ROLE_POLICIES[role])));
}

// ---------------------------------------------------------------------------
// Injected clock and validation helpers.
// ---------------------------------------------------------------------------

function readNow(options) {
  if (options && isNonEmptyString(options.now)) return options.now;
  if (options && typeof options.clock === 'function') {
    const value = options.clock();
    if (isNonEmptyString(value)) return value;
    throw new SandboxWalkthroughError(
      SANDBOX_WALKTHROUGH_ERRORS.CLOCK_REQUIRED,
      'options.clock() must return a non-empty timestamp string',
    );
  }
  return null;
}

function clockFor(snapshot, options) {
  const now = readNow(options);
  if (now) return now;
  if (snapshot && isNonEmptyString(snapshot.updatedAt)) return snapshot.updatedAt;
  throw new SandboxWalkthroughError(SANDBOX_WALKTHROUGH_ERRORS.CLOCK_REQUIRED, 'An injected now/clock timestamp is required');
}

function validateWalkthroughId(walkthroughId) {
  if (typeof walkthroughId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(walkthroughId)) {
    throw new SandboxWalkthroughError(
      SANDBOX_WALKTHROUGH_ERRORS.INVALID_ID,
      'walkthroughId must be 1-128 characters of [A-Za-z0-9._:-] starting with a letter or digit',
    );
  }
  return walkthroughId;
}

function sandboxWorkspaceId(walkthroughId) {
  return `sandbox-${walkthroughId}`;
}

function checkpointIdFor(stepIndex, revision) {
  return `cp-${String(stepIndex).padStart(2, '0')}-${String(revision).padStart(3, '0')}`;
}

function actionIdFor(walkthroughId, stepId, revision) {
  return `swk:${walkthroughId}:${stepId}:r${revision}`;
}

// ---------------------------------------------------------------------------
// Digest / snapshot verification / persistence.
// ---------------------------------------------------------------------------

/** SHA-256 over the canonical JSON of the snapshot excluding its own digest. */
export function computeSandboxWalkthroughDigest(snapshot) {
  if (!isPlainObject(snapshot)) {
    throw new SandboxWalkthroughError(SANDBOX_WALKTHROUGH_ERRORS.INVALID_SNAPSHOT, 'Snapshot must be an object');
  }
  return digestOf(snapshot);
}

/** Verify schema/version/digest of a snapshot (or a JSON.parse-d result). */
export function verifySandboxWalkthrough(snapshot) {
  if (!isPlainObject(snapshot)) {
    return { ok: false, error: SANDBOX_WALKTHROUGH_ERRORS.INVALID_SNAPSHOT, message: 'Snapshot must be an object' };
  }
  if (snapshot.schema !== SANDBOX_WALKTHROUGH_SCHEMA || snapshot.version !== SANDBOX_WALKTHROUGH_VERSION) {
    return { ok: false, error: SANDBOX_WALKTHROUGH_ERRORS.INVALID_SNAPSHOT, message: 'Unsupported walkthrough snapshot schema/version' };
  }
  if (
    !Array.isArray(snapshot.progress) ||
    !Array.isArray(snapshot.checkpoints) ||
    !Array.isArray(snapshot.applied) ||
    !Array.isArray(snapshot.history) ||
    !isPlainObject(snapshot.change) ||
    !isPlainObject(snapshot.cleanup) ||
    !Number.isInteger(snapshot.stepIndex) ||
    !Number.isInteger(snapshot.revision)
  ) {
    return { ok: false, error: SANDBOX_WALKTHROUGH_ERRORS.INVALID_SNAPSHOT, message: 'Snapshot is missing required fields' };
  }
  if (!Object.prototype.hasOwnProperty.call(ROLE_POLICIES, snapshot.role)) {
    return { ok: false, error: SANDBOX_WALKTHROUGH_ERRORS.INVALID_SNAPSHOT, message: 'Snapshot has an unknown role' };
  }
  if (typeof snapshot.digest !== 'string' || snapshot.digest.length !== 64) {
    return { ok: false, error: SANDBOX_WALKTHROUGH_ERRORS.INVALID_SNAPSHOT, message: 'Snapshot digest is missing' };
  }
  let expected;
  try {
    expected = digestOf(snapshot);
  } catch {
    return { ok: false, error: SANDBOX_WALKTHROUGH_ERRORS.INVALID_SNAPSHOT, message: 'Snapshot is not serializable' };
  }
  if (expected !== snapshot.digest) {
    return { ok: false, error: SANDBOX_WALKTHROUGH_ERRORS.DIGEST_MISMATCH, message: 'Snapshot digest does not match its contents' };
  }
  return { ok: true, digest: snapshot.digest };
}

/** Serialize a verified snapshot to a JSON string (safe for caller-owned storage). */
export function serializeSandboxWalkthrough(snapshot) {
  const verified = verifySandboxWalkthrough(snapshot);
  if (!verified.ok) throw new SandboxWalkthroughError(verified.error, verified.message);
  return JSON.stringify(snapshot);
}

/** Parse a serialized snapshot and verify its digest before returning it frozen. */
export function deserializeSandboxWalkthrough(serialized) {
  let parsed;
  try {
    parsed = JSON.parse(serialized);
  } catch {
    throw new SandboxWalkthroughError(SANDBOX_WALKTHROUGH_ERRORS.INVALID_SNAPSHOT, 'Snapshot string is not valid JSON');
  }
  const verified = verifySandboxWalkthrough(parsed);
  if (!verified.ok) throw new SandboxWalkthroughError(verified.error, verified.message);
  return deepFreeze(parsed);
}

// ---------------------------------------------------------------------------
// Descriptor builders. Pure data; the host performs the described action.
// ---------------------------------------------------------------------------

function baselineCheckpointIdFor(snapshot) {
  return snapshot.change.baselineCheckpointId || snapshot.checkpoints[0].checkpointId;
}

function buildStepDescriptor(stepId, snapshot) {
  const workspaceId = sandboxWorkspaceId(snapshot.walkthroughId);
  const baselineCheckpointId = baselineCheckpointIdFor(snapshot);
  const common = { hostMustPerform: true, corePerformsAction: false };
  switch (stepId) {
    case 'create-workspace':
      return {
        kind: 'create-disposable-workspace',
        workspace: {
          workspaceId,
          synthetic: true,
          disposable: true,
          containsRealData: false,
          location: 'managed-by-caller-host-only',
          initialFiles: [{ path: 'hello.txt', content: 'Hello, sandbox.' }],
        },
        ...common,
      };
    case 'connect-local-model':
      return {
        kind: 'connect-approved-local-model',
        connection: {
          descriptorId: 'approved-local-sandbox-model-v1',
          provider: 'local',
          model: 'sandbox-local-chat',
          approved: true,
          approvalScope: 'sandbox-walkthrough-only',
          networkEgress: false,
          remote: false,
          credentialsRequired: false,
        },
        ...common,
      };
    case 'submit-prompt':
      return {
        kind: 'submit-harmless-prompt',
        prompt: {
          text: 'Say hello in one short sentence.',
          synthetic: true,
          containsRealData: false,
          workspaceId,
          cost: 0,
        },
        ...common,
      };
    case 'steer':
      return {
        kind: 'submit-steer',
        steer: {
          text: 'Keep the answer to one short sentence.',
          target: 'current-synthetic-run',
          synthetic: true,
          submissionIsNotDelivery: true,
          requiresDeliveryReceipt: true,
        },
        ...common,
      };
    case 'review-change':
      return {
        kind: 'review-proposed-change',
        changeId: 'sandbox-change-1',
        proposedChange: {
          diffId: 'sandbox-diff-1',
          summary: 'Append one harmless exclamation mark to the synthetic greeting.',
          applied: false,
          base: 'sandbox-baseline',
          files: [
            {
              path: 'hello.txt',
              synthetic: true,
              before: 'Hello, sandbox.',
              after: 'Hello, sandbox!',
              additions: 1,
              deletions: 1,
            },
          ],
        },
        lastSafeCheckpointId: snapshot.checkpoints[snapshot.checkpoints.length - 1].checkpointId,
        ...common,
      };
    case 'reject-change':
      return {
        kind: 'reject-proposed-change',
        changeId: 'sandbox-change-1',
        diffId: 'sandbox-diff-1',
        expectedEffect: 'Proposed change is discarded; no synthetic or real file is written.',
        ...common,
      };
    case 'restore-state':
      return {
        kind: 'restore-walkthrough-state',
        restoreFromCheckpointId: baselineCheckpointId,
        workspaceId,
        expectedEffect: 'Synthetic workspace matches the pre-change checkpoint state.',
        ...common,
      };
    case 'cleanup':
      return {
        kind: 'cleanup-disposable-workspace',
        workspaceId,
        removes: 'synthetic-workspace-only',
        confirmsWithReceiptOnly: true,
        ...common,
      };
    default:
      throw new SandboxWalkthroughError(SANDBOX_WALKTHROUGH_ERRORS.INVALID_SNAPSHOT, `Unknown step ${String(stepId)}`);
  }
}

// ---------------------------------------------------------------------------
// Create.
// ---------------------------------------------------------------------------

/**
 * Create the initial walkthrough snapshot for a role.
 * @param {{ role?: string, walkthroughId: string, now?: string, clock?: () => string }} options
 */
export function createSandboxWalkthrough(options = {}) {
  const role = options.role === undefined ? 'owner' : options.role;
  const policy = requireRole(role);
  const walkthroughId = validateWalkthroughId(options.walkthroughId);
  const createdAt = readNow(options);
  if (!createdAt) {
    throw new SandboxWalkthroughError(SANDBOX_WALKTHROUGH_ERRORS.CLOCK_REQUIRED, 'createSandboxWalkthrough requires options.now or options.clock()');
  }
  const workspaceId = sandboxWorkspaceId(walkthroughId);
  const progress = policy.steps.map((stepId) => ({
    stepId,
    state: 'pending',
    attempts: 0,
    receiptId: null,
    confirmedAt: null,
    checkpointId: null,
  }));
  const change = {
    status: 'none',
    diff: null,
    proposedAt: null,
    rejectedAt: null,
    restoredAt: null,
    safeState: true,
    baselineCheckpointId: null,
    restoredFromCheckpointId: null,
  };
  const cleanup = { confirmed: false, receiptId: null, at: null, workspaceId };
  const base = {
    schema: SANDBOX_WALKTHROUGH_SCHEMA,
    version: SANDBOX_WALKTHROUGH_VERSION,
    walkthroughId,
    role,
    status: 'active',
    stepIndex: 0,
    revision: 0,
    createdAt,
    updatedAt: createdAt,
    progress,
    checkpoints: [],
    change,
    cleanup,
    lastFailure: null,
    applied: [],
    history: [{ seq: 1, at: createdAt, type: 'walkthrough-created', role, revision: 0 }],
    undoCount: 0,
    replayCount: 0,
  };
  const initialCheckpoint = {
    checkpointId: checkpointIdFor(0, 0),
    stepIndex: 0,
    revision: 0,
    at: createdAt,
    label: 'initial',
    stepId: null,
    state: clone({ stepIndex: 0, progress, change, cleanup }),
  };
  base.checkpoints = [initialCheckpoint];
  return seal(base);
}

// ---------------------------------------------------------------------------
// Read views: role-visible steps, expected results, recovery, next descriptor.
// ---------------------------------------------------------------------------

function requireValidSnapshot(snapshot) {
  const verified = verifySandboxWalkthrough(snapshot);
  if (!verified.ok) throw new SandboxWalkthroughError(verified.error, verified.message);
  return verified;
}

/**
 * The next data-only action descriptor for the current step, or null when
 * the walkthrough is complete. Building it changes nothing.
 */
export function getNextSandboxWalkthroughAction(snapshot) {
  requireValidSnapshot(snapshot);
  const policy = requireRole(snapshot.role);
  if (snapshot.status === 'completed' || snapshot.stepIndex >= policy.steps.length) return null;
  const stepId = policy.steps[snapshot.stepIndex];
  const step = STEP_BY_ID.get(stepId);
  const progress = snapshot.progress[snapshot.stepIndex];
  const actionId = actionIdFor(snapshot.walkthroughId, stepId, snapshot.revision);
  const descriptor = buildStepDescriptor(stepId, snapshot);
  return deepFreeze({
    schema: SANDBOX_WALKTHROUGH_ACTION_SCHEMA,
    walkthroughId: snapshot.walkthroughId,
    role: snapshot.role,
    stepId,
    stepIndex: snapshot.stepIndex,
    position: snapshot.stepIndex + 1,
    stepOrder: step.order,
    revision: snapshot.revision,
    attempt: progress.attempts + 1,
    actionId,
    kind: descriptor.kind,
    title: step.title,
    summary: step.summary,
    permission: step.permission,
    requiresHostExecution: true,
    corePerformsAction: false,
    receiptRequired: true,
    receiptShape: {
      receiptId: 'string',
      actionId,
      stepId,
      status: 'succeeded | failed',
    },
    descriptor,
    expectedResult: step.expectedResult,
    recovery: clone(step.recovery),
  });
}

/**
 * Role-filtered view for UI/help surfaces: only the visible steps for this
 * role, each with expected result and recovery alternatives, plus permission
 * descriptors, disabled capabilities and checkpoint list.
 */
export function getSandboxWalkthroughView(snapshot) {
  requireValidSnapshot(snapshot);
  const policy = requireRole(snapshot.role);
  const visibleSteps = policy.steps.map((stepId, index) => {
    const step = STEP_BY_ID.get(stepId);
    const progress = snapshot.progress[index];
    return {
      order: index + 1,
      stepId,
      title: step.title,
      summary: step.summary,
      permission: step.permission,
      enabled: policy.permissions[step.permission] === true,
      state: progress ? progress.state : 'pending',
      enabledForRole: policy.permissions[step.permission] === true,
      expectedResult: step.expectedResult,
      recovery: clone(step.recovery),
    };
  });
  const hiddenSteps = SANDBOX_WALKTHROUGH_STEP_IDS.filter((id) => !policy.steps.includes(id)).map((stepId) => {
    const step = STEP_BY_ID.get(stepId);
    const disabled = policy.disabledCapabilities.find((entry) => entry.capability === step.permission);
    return {
      stepId,
      title: step.title,
      permission: step.permission,
      reason: disabled ? disabled.reason : `Not part of the ${snapshot.role} walkthrough path.`,
    };
  });
  const confirmed = snapshot.progress.filter((entry) => entry.state === 'confirmed').length;
  return deepFreeze({
    ok: true,
    schema: SANDBOX_WALKTHROUGH_SCHEMA,
    walkthroughId: snapshot.walkthroughId,
    role: snapshot.role,
    roleLabel: policy.label,
    summary: policy.summary,
    status: snapshot.status,
    stepIndex: snapshot.stepIndex,
    revision: snapshot.revision,
    visibleSteps,
    hiddenSteps,
    permissions: clone(policy.permissions),
    disabledCapabilities: clone(policy.disabledCapabilities),
    restrictions: clone(policy.restrictions),
    progress: { confirmed, total: policy.steps.length },
    change: clone(snapshot.change),
    cleanup: clone(snapshot.cleanup),
    lastFailure: snapshot.lastFailure ? clone(snapshot.lastFailure) : null,
    checkpoints: listSandboxWalkthroughCheckpoints(snapshot),
    nextAction: getNextSandboxWalkthroughAction(snapshot),
    canUndo: policy.permissions['walkthrough.undo'] === true && snapshot.cleanup.confirmed !== true,
    canReplay: policy.permissions['walkthrough.replay'] === true && snapshot.cleanup.confirmed !== true,
  });
}

/** Public checkpoint list (no embedded state copies). */
export function listSandboxWalkthroughCheckpoints(snapshot) {
  requireValidSnapshot(snapshot);
  return deepFreeze(
    snapshot.checkpoints.map((checkpoint) => ({
      checkpointId: checkpoint.checkpointId,
      stepIndex: checkpoint.stepIndex,
      revision: checkpoint.revision,
      at: checkpoint.at,
      label: checkpoint.label,
      stepId: checkpoint.stepId,
    })),
  );
}

// ---------------------------------------------------------------------------
// Advance — the only place receipts become progress.
// ---------------------------------------------------------------------------

function fail(error, message, snapshot, extra = {}) {
  return deepFreeze({ ok: false, error, message, snapshot, ...extra });
}

function validateReceipt(receipt, snapshot, stepId, expectedActionId) {
  if (!isPlainObject(receipt)) {
    return { ok: false, error: SANDBOX_WALKTHROUGH_ERRORS.RECEIPT_INVALID, message: 'A host receipt is required; no state changes without a receipt' };
  }
  for (const field of ['receiptId', 'actionId', 'stepId', 'status']) {
    if (!isNonEmptyString(receipt[field])) {
      return { ok: false, error: SANDBOX_WALKTHROUGH_ERRORS.RECEIPT_INVALID, message: `Receipt field ${field} is missing or invalid` };
    }
  }
  if (receipt.stepId !== stepId) {
    return { ok: false, error: SANDBOX_WALKTHROUGH_ERRORS.RECEIPT_MISMATCH, message: 'Receipt stepId does not match the current walkthrough step' };
  }
  if (receipt.actionId !== expectedActionId) {
    return { ok: false, error: SANDBOX_WALKTHROUGH_ERRORS.RECEIPT_MISMATCH, message: 'Receipt actionId does not match the current action descriptor' };
  }
  if (!SANDBOX_WALKTHROUGH_RECEIPT_STATUSES.includes(receipt.status)) {
    return { ok: false, error: SANDBOX_WALKTHROUGH_ERRORS.RECEIPT_INVALID, message: 'Receipt status must be succeeded or failed' };
  }
  if (receipt.walkthroughId !== undefined && receipt.walkthroughId !== snapshot.walkthroughId) {
    return { ok: false, error: SANDBOX_WALKTHROUGH_ERRORS.RECEIPT_MISMATCH, message: 'Receipt walkthroughId does not match this walkthrough' };
  }
  if (receipt.revision !== undefined && receipt.revision !== snapshot.revision) {
    return { ok: false, error: SANDBOX_WALKTHROUGH_ERRORS.RECEIPT_MISMATCH, message: 'Receipt revision does not match the current revision' };
  }
  return { ok: true };
}

/**
 * Apply an observed host receipt to the current step.
 *
 * @param {object} snapshot
 * @param {{ stepId: string, revision: number, receipt: object, now?: string, clock?: () => string }} options
 * @returns {{ ok: boolean, advanced?: boolean, idempotent?: boolean, snapshot: object, ... }}
 *
 * - A repeated advance with the same stepId + revision is idempotent: no
 *   second advance, no new checkpoint, snapshot returned unchanged.
 * - A stale/mismatched revision or step makes no change.
 * - A failed receipt records the failure + recovery alternatives, increments
 *   revision and leaves the step unconfirmed; the same step must be retried
 *   with the new revision and a fresh receipt.
 */
export function advanceSandboxWalkthrough(snapshot, options = {}) {
  const verified = verifySandboxWalkthrough(snapshot);
  if (!verified.ok) return fail(verified.error, verified.message, snapshot);

  const { stepId, revision, receipt } = options;

  // Idempotency is checked before the revision/step guards so retrying an
  // applied step/revision against the advanced snapshot is a safe no-op.
  if (isNonEmptyString(stepId) && Number.isInteger(revision)) {
    const applied = snapshot.applied.find((entry) => entry.stepId === stepId && entry.revision === revision);
    if (applied) {
      if (isPlainObject(receipt) && isNonEmptyString(receipt.receiptId) && receipt.receiptId !== applied.receiptId) {
        return fail(SANDBOX_WALKTHROUGH_ERRORS.IDEMPOTENCY_CONFLICT, 'This step/revision was already applied with a different receiptId', snapshot, {
          applied: clone(applied),
        });
      }
      return deepFreeze({
        ok: true,
        idempotent: true,
        advanced: false,
        outcome: applied.outcome,
        receiptId: applied.receiptId,
        checkpointId: applied.checkpointId || null,
        applied: clone(applied),
        snapshot,
      });
    }
  }

  const policy = requireRole(snapshot.role);
  if (snapshot.status === 'completed' || snapshot.stepIndex >= policy.steps.length) {
    return fail(SANDBOX_WALKTHROUGH_ERRORS.ALREADY_COMPLETED, 'The walkthrough is already completed', snapshot);
  }
  if (!isNonEmptyString(stepId)) {
    return fail(SANDBOX_WALKTHROUGH_ERRORS.STEP_MISMATCH, 'options.stepId is required', snapshot, {
      expectedStepId: policy.steps[snapshot.stepIndex],
    });
  }
  const currentStepId = policy.steps[snapshot.stepIndex];
  if (stepId !== currentStepId) {
    return fail(SANDBOX_WALKTHROUGH_ERRORS.STEP_MISMATCH, `Expected step ${currentStepId}, got ${stepId}`, snapshot, {
      expectedStepId: currentStepId,
      expectedRevision: snapshot.revision,
    });
  }
  const step = STEP_BY_ID.get(currentStepId);
  if (policy.permissions[step.permission] !== true) {
    return fail(SANDBOX_WALKTHROUGH_ERRORS.PERMISSION_DENIED, `Role ${snapshot.role} may not perform ${step.permission}`, snapshot);
  }
  if (!Number.isInteger(revision) || revision !== snapshot.revision) {
    return fail(SANDBOX_WALKTHROUGH_ERRORS.REVISION_CONFLICT, `Expected revision ${snapshot.revision}, got ${String(revision)}`, snapshot, {
      expectedRevision: snapshot.revision,
      expectedStepId: currentStepId,
    });
  }

  const expectedActionId = actionIdFor(snapshot.walkthroughId, currentStepId, snapshot.revision);
  const receiptCheck = validateReceipt(receipt, snapshot, currentStepId, expectedActionId);
  if (!receiptCheck.ok) {
    return fail(receiptCheck.error, receiptCheck.message, snapshot, {
      expectedStepId: currentStepId,
      expectedRevision: snapshot.revision,
      expectedActionId,
    });
  }

  const at = clockFor(snapshot, options);
  const nextRevision = snapshot.revision + 1;
  const progress = clone(snapshot.progress);
  const entry = progress[snapshot.stepIndex];
  entry.attempts += 1;
  entry.receiptId = receipt.receiptId;
  const historySeq = snapshot.history.length + 1;

  if (receipt.status === 'failed') {
    entry.state = 'failed';
    const lastFailure = {
      stepId: currentStepId,
      receiptId: receipt.receiptId,
      at,
      attempt: entry.attempts,
      recovery: clone(step.recovery),
    };
    const historyEntry = {
      seq: historySeq,
      at,
      type: 'step-failed',
      stepId: currentStepId,
      revision: nextRevision,
      fromRevision: snapshot.revision,
      receiptId: receipt.receiptId,
    };
    const nextSnapshot = seal({
      ...clone(snapshot),
      status: 'needs_recovery',
      revision: nextRevision,
      updatedAt: at,
      progress,
      lastFailure,
      applied: [
        ...clone(snapshot.applied),
        {
          stepId: currentStepId,
          revision: snapshot.revision,
          receiptId: receipt.receiptId,
          outcome: 'failed',
          appliedAt: at,
          checkpointId: null,
        },
      ],
      history: [...clone(snapshot.history), historyEntry],
    });
    return deepFreeze({
      ok: true,
      idempotent: false,
      advanced: false,
      outcome: 'failed',
      stepId: currentStepId,
      receiptId: receipt.receiptId,
      recovery: clone(step.recovery),
      failure: clone(lastFailure),
      expectedRevision: nextRevision,
      snapshot: nextSnapshot,
    });
  }

  // Success: receipt observed. Now (and only now) may state move.
  entry.state = 'confirmed';
  entry.confirmedAt = at;
  const nextStepIndex = snapshot.stepIndex + 1;
  const newCheckpointId = checkpointIdFor(nextStepIndex, nextRevision);
  entry.checkpointId = newCheckpointId;

  const change = clone(snapshot.change);
  const cleanup = clone(snapshot.cleanup);
  if (currentStepId === 'review-change') {
    const descriptor = buildStepDescriptor('review-change', snapshot);
    change.status = 'proposed';
    change.diff = descriptor.proposedChange;
    change.proposedAt = at;
    change.safeState = false;
    change.baselineCheckpointId = snapshot.checkpoints[snapshot.checkpoints.length - 1].checkpointId;
    change.restoredFromCheckpointId = null;
  } else if (currentStepId === 'reject-change') {
    change.status = 'rejected';
    change.rejectedAt = at;
    change.safeState = true;
  } else if (currentStepId === 'restore-state') {
    change.status = 'restored';
    change.restoredAt = at;
    change.safeState = true;
    change.restoredFromCheckpointId = baselineCheckpointIdFor(snapshot);
  } else if (currentStepId === 'cleanup') {
    cleanup.confirmed = true;
    cleanup.receiptId = receipt.receiptId;
    cleanup.at = at;
  }

  const completed = nextStepIndex === policy.steps.length;
  const checkpointState = clone({ stepIndex: nextStepIndex, progress, change, cleanup });
  const newCheckpoint = {
    checkpointId: newCheckpointId,
    stepIndex: nextStepIndex,
    revision: nextRevision,
    at,
    label: step.title,
    stepId: currentStepId,
    state: checkpointState,
  };
  const historyEntry = {
    seq: historySeq,
    at,
    type: 'step-confirmed',
    stepId: currentStepId,
    revision: nextRevision,
    fromRevision: snapshot.revision,
    receiptId: receipt.receiptId,
    checkpointId: newCheckpointId,
  };
  const nextSnapshot = seal({
    ...clone(snapshot),
    status: completed ? 'completed' : 'active',
    stepIndex: nextStepIndex,
    revision: nextRevision,
    updatedAt: at,
    progress,
    checkpoints: [...clone(snapshot.checkpoints), newCheckpoint],
    change,
    cleanup,
    lastFailure: null,
    applied: [
      ...clone(snapshot.applied),
      {
        stepId: currentStepId,
        revision: snapshot.revision,
        receiptId: receipt.receiptId,
        outcome: 'confirmed',
        appliedAt: at,
        checkpointId: newCheckpointId,
      },
    ],
    history: [...clone(snapshot.history), historyEntry],
  });
  return deepFreeze({
    ok: true,
    idempotent: false,
    advanced: true,
    outcome: 'confirmed',
    stepId: currentStepId,
    receiptId: receipt.receiptId,
    checkpointId: newCheckpointId,
    expectedRevision: nextRevision,
    nextAction: getNextSandboxWalkthroughAction(nextSnapshot),
    snapshot: nextSnapshot,
  });
}

// ---------------------------------------------------------------------------
// Undo / replay — only from an explicit recorded checkpoint.
// ---------------------------------------------------------------------------

function rewindFromCheckpoint(snapshot, options, mode) {
  const verified = verifySandboxWalkthrough(snapshot);
  if (!verified.ok) return fail(verified.error, verified.message, snapshot);
  if (snapshot.cleanup.confirmed === true) {
    return fail(SANDBOX_WALKTHROUGH_ERRORS.CHECKPOINT_IRREVERSIBLE, 'Cleanup was already confirmed; a cleaned-up walkthrough cannot be undone or replayed', snapshot);
  }
  const policy = requireRole(snapshot.role);
  const permission = mode === 'undo' ? 'walkthrough.undo' : 'walkthrough.replay';
  if (policy.permissions[permission] !== true) {
    return fail(SANDBOX_WALKTHROUGH_ERRORS.PERMISSION_DENIED, `Role ${snapshot.role} may not ${mode} this walkthrough`, snapshot);
  }
  if (!options || options.expectedRevision !== snapshot.revision) {
    return fail(SANDBOX_WALKTHROUGH_ERRORS.REVISION_CONFLICT, `Expected expectedRevision ${snapshot.revision}`, snapshot, {
      expectedRevision: snapshot.revision,
    });
  }
  const checkpointId = options.checkpointId;
  if (!isNonEmptyString(checkpointId)) {
    return fail(SANDBOX_WALKTHROUGH_ERRORS.UNKNOWN_CHECKPOINT, 'A recorded checkpointId is required; undo and replay are allowed only from checkpoints', snapshot);
  }
  const checkpointIndex = snapshot.checkpoints.findIndex((checkpoint) => checkpoint.checkpointId === checkpointId);
  if (checkpointIndex < 0) {
    return fail(SANDBOX_WALKTHROUGH_ERRORS.UNKNOWN_CHECKPOINT, `Unknown checkpoint ${checkpointId}`, snapshot);
  }
  const checkpoint = snapshot.checkpoints[checkpointIndex];
  const at = clockFor(snapshot, options);
  const nextRevision = snapshot.revision + 1;
  const restored = clone(checkpoint.state);
  const historyEntry = {
    seq: snapshot.history.length + 1,
    at,
    type: mode === 'undo' ? 'undo-to-checkpoint' : 'replay-from-checkpoint',
    checkpointId,
    fromRevision: snapshot.revision,
    revision: nextRevision,
    stepIndex: restored.stepIndex,
  };
  const nextSnapshot = seal({
    ...clone(snapshot),
    status: 'active',
    stepIndex: restored.stepIndex,
    revision: nextRevision,
    updatedAt: at,
    progress: restored.progress,
    checkpoints: clone(snapshot.checkpoints.slice(0, checkpointIndex + 1)),
    change: restored.change,
    cleanup: restored.cleanup,
    lastFailure: null,
    history: [...clone(snapshot.history), historyEntry],
    undoCount: snapshot.undoCount + (mode === 'undo' ? 1 : 0),
    replayCount: snapshot.replayCount + (mode === 'replay' ? 1 : 0),
  });
  return deepFreeze({
    ok: true,
    idempotent: false,
    [mode === 'undo' ? 'undone' : 'replayed']: true,
    checkpointId,
    restoredStepIndex: restored.stepIndex,
    expectedRevision: nextRevision,
    nextAction: getNextSandboxWalkthroughAction(nextSnapshot),
    snapshot: nextSnapshot,
  });
}

/**
 * Undo confirmed progress back to a recorded checkpoint. Earlier checkpoints
 * after the target are dropped; history and applied-advance records are kept
 * so old receipts stay idempotent and can never re-advance. Revision only
 * increases. Requires the current expectedRevision.
 */
export function undoSandboxWalkthrough(snapshot, options = {}) {
  return rewindFromCheckpoint(snapshot, options, 'undo');
}

/**
 * Replay from a recorded checkpoint: same restore semantics as undo, counted
 * separately in history/replayCount so a host can re-run the walkthrough from
 * a known-safe point with fresh action ids (new revision).
 */
export function replaySandboxWalkthrough(snapshot, options = {}) {
  return rewindFromCheckpoint(snapshot, options, 'replay');
}
