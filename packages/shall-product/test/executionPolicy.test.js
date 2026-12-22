import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  EXECUTION_POLICY_STATE_SCHEMA,
  EXECUTION_POLICY_DECISION_SCHEMA,
  EXECUTION_POLICY_APPROVAL_SCHEMA,
  EXECUTION_POLICY_GRANT_SCHEMA,
  EXECUTION_BOUNDARIES,
  EXECUTION_CLASSIFICATIONS,
  EXECUTION_CLASSIFICATION_RANK,
  EXECUTION_ROLES,
  EXECUTION_ACCOUNT_ROLES,
  EXECUTION_CATEGORIES,
  EXECUTION_COST_BASES,
  EXECUTION_DECISIONS,
  EXECUTION_DECISION_SEVERITY,
  EXECUTION_ACTION_MATRIX,
  EXECUTION_ACTIONS,
  EXECUTION_ROLE_CAPABILITIES,
  FULL_ADMIN_GRANTABLE_ACTIONS,
  UNATTENDED_PROTECTIONS,
  UNATTENDED_FORBIDDEN_CATEGORIES,
  UNATTENDED_FORBIDDEN_ACTIONS,
  EXECUTION_APPROVAL_REQUIREMENT_CODES,
  ExecutionPolicyError,
  executionStableStringify,
  computeOperationDigest,
  resolvePolicyEffect,
  createExecutionPolicyState,
  addPolicyRule,
  grantFullAdmin,
  revokeGrant,
  createApprovalSnapshot,
  issueApproval,
  revokeApproval,
  consumeApproval,
  switchAccount,
  evaluateExecution,
} from '../src/executionPolicy.js';

const T0_MS = Date.parse('2026-12-23T00:00:00.000Z');
const T0 = new Date(T0_MS).toISOString();
const at = (offsetMs = 0) => new Date(T0_MS + offsetMs).toISOString();
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

const PROTECTIONS = Object.freeze(Object.fromEntries(UNATTENDED_PROTECTIONS.map((key) => [key, true])));

function freshState(extra = {}) {
  return createExecutionPolicyState({ accountId: 'acc-1', ...extra });
}

function makeRequest(overrides = {}) {
  const accountId = overrides.accountId ?? 'acc-1';
  const workspaceId = overrides.workspaceId ?? 'ws-1';
  const projectId = overrides.projectId === undefined ? 'proj-1' : overrides.projectId;
  const base = {
    now: T0,
    boundary: 'api',
    principal: {
      id: 'user-1',
      accountId,
      identityVerified: true,
      accountStatus: 'active',
      accountRoles: ['account_owner'],
    },
    workspaceId,
    projectId,
    membership: { accountId, workspaceId, projectId, role: 'owner', status: 'active' },
    device: { id: 'dev-1', accountId, status: 'active', trusted: true, workspaceIds: [workspaceId] },
    action: 'read',
    operation: { id: 'op-1', revision: 'r1', details: { path: 'notes/a.txt', bytes: 12 } },
    dataClassification: 'internal',
    destination: { id: 'local-1', locality: 'local' },
    cost: { basis: 'included', amountMinor: 0, ceilingMinor: 0, paidPermission: false },
    unattended: false,
    resourceClaims: { required: [], held: [] },
  };
  const merged = { ...base, ...overrides };
  for (const key of ['principal', 'membership', 'device', 'destination', 'cost', 'operation', 'resourceClaims']) {
    if (overrides[key] !== undefined && overrides[key] !== null
      && typeof overrides[key] === 'object' && !Array.isArray(overrides[key]) && base[key] !== undefined) {
      merged[key] = { ...base[key], ...overrides[key] };
    }
  }
  return merged;
}

function decide(overrides = {}, state = freshState()) {
  return evaluateExecution(state, makeRequest(overrides));
}

function digestOf(req) {
  return computeOperationDigest({
    action: req.action,
    accountId: req.principal.accountId,
    workspaceId: req.workspaceId,
    projectId: req.projectId ?? null,
    operationId: req.operation.id,
    revision: req.operation.revision,
    details: req.operation.details,
  });
}

function approvalFor(req, overrides = {}) {
  return createApprovalSnapshot({
    approvalId: 'ap-1',
    accountId: req.principal.accountId,
    workspaceId: req.workspaceId,
    projectId: req.projectId ?? null,
    operationDigest: digestOf(req),
    operationRevision: req.operation.revision,
    issuedBy: 'owner-1',
    issuedAt: at(-MINUTE),
    expiresAt: at(10 * MINUTE),
    ...overrides,
  });
}

function codes(decision) {
  return decision.reasons.map((entry) => entry.code);
}

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
}

function toolDef(overrides = {}) {
  return {
    id: 'tool-1',
    kind: 'plugin',
    enabled: true,
    workspaceIds: ['ws-1'],
    allowedActions: ['run_plugin'],
    ...overrides,
  };
}

function heldClaim(overrides = {}) {
  return {
    resourceKey: 'port:4000',
    operationId: 'op-1',
    accountId: 'acc-1',
    workspaceId: 'ws-1',
    expiresAt: at(HOUR),
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Constants, action/category matrix, boundaries
// ---------------------------------------------------------------------------

test('action/category matrix is complete, frozen and fails closed for unknown actions', () => {
  assert.ok(Object.isFrozen(EXECUTION_ACTION_MATRIX));
  assert.ok(Object.isFrozen(EXECUTION_ACTIONS));
  assert.ok(Object.isFrozen(EXECUTION_BOUNDARIES));
  assert.deepEqual([...EXECUTION_ACTIONS], [...EXECUTION_ACTIONS].sort());
  assert.equal(EXECUTION_ACTIONS.length, 19);
  assert.deepEqual([...EXECUTION_BOUNDARIES], ['ui', 'api', 'cli', 'plugin', 'agent', 'night_shift', 'retry', 'mobile']);
  assert.deepEqual([...EXECUTION_DECISIONS], ['allow', 'requires_approval', 'deny']);
  assert.equal(EXECUTION_DECISION_SEVERITY.deny > EXECUTION_DECISION_SEVERITY.requires_approval, true);
  assert.equal(EXECUTION_DECISION_SEVERITY.requires_approval > EXECUTION_DECISION_SEVERITY.allow, true);

  for (const action of EXECUTION_ACTIONS) {
    const entry = EXECUTION_ACTION_MATRIX[action];
    assert.equal(entry.name, action);
    assert.ok(EXECUTION_CATEGORIES.includes(entry.category), `${action} has known category`);
    assert.equal(typeof entry.stateChanging, 'boolean');
    assert.equal(typeof entry.requiresApproval, 'boolean');
    assert.equal(typeof entry.requiresTool, 'boolean');
    assert.ok(Object.isFrozen(entry));
  }
  // observe is the only non-state-changing category
  for (const action of EXECUTION_ACTIONS) {
    assert.equal(EXECUTION_ACTION_MATRIX[action].stateChanging, EXECUTION_ACTION_MATRIX[action].category !== 'observe');
  }
  assert.deepEqual(EXECUTION_ACTION_MATRIX.write.category, 'author');
  assert.deepEqual(EXECUTION_ACTION_MATRIX.execute.category, 'execute');
  assert.equal(EXECUTION_ACTION_MATRIX.deploy.category, 'deploy');
  assert.equal(EXECUTION_ACTION_MATRIX.delete.category, 'destroy');
  assert.equal(EXECUTION_ACTION_MATRIX.purchase.category, 'spend');
  assert.equal(EXECUTION_ACTION_MATRIX.manage_workspace.category, 'govern');
  assert.equal(EXECUTION_ACTION_MATRIX.manage_billing.governanceScope, 'account');
  assert.equal(EXECUTION_ACTION_MATRIX.manage_members.governanceScope, 'workspace');
  assert.equal(EXECUTION_ACTION_MATRIX.run_plugin.requiresTool, true);
  assert.equal(EXECUTION_ACTION_MATRIX.deploy.requiresApproval, true);
  assert.equal(EXECUTION_ACTION_MATRIX.read.stateChanging, false);

  // Full Admin never grants governance; role capabilities are explicit.
  assert.ok(FULL_ADMIN_GRANTABLE_ACTIONS.length > 0);
  for (const action of FULL_ADMIN_GRANTABLE_ACTIONS) {
    assert.notEqual(EXECUTION_ACTION_MATRIX[action].category, 'govern');
  }
  for (const action of EXECUTION_ACTIONS) {
    if (EXECUTION_ACTION_MATRIX[action].category === 'govern') {
      assert.equal(FULL_ADMIN_GRANTABLE_ACTIONS.includes(action), false);
    }
  }
  assert.deepEqual([...EXECUTION_ROLE_CAPABILITIES.viewer], ['observe']);
  assert.equal(EXECUTION_ROLE_CAPABILITIES.editor.includes('observe'), true);
  assert.equal(EXECUTION_ROLE_CAPABILITIES.editor.includes('deploy'), false);
  assert.equal(EXECUTION_ROLE_CAPABILITIES.owner.includes('destroy'), true);
  assert.deepEqual([...EXECUTION_ROLES], ['owner', 'editor', 'viewer']);
  assert.deepEqual([...EXECUTION_ACCOUNT_ROLES].includes('account_owner'), true);

  // Unattended defaults and the protected approval codes stay aligned.
  assert.ok(UNATTENDED_PROTECTIONS.includes('emergencyStop'));
  assert.ok(UNATTENDED_FORBIDDEN_CATEGORIES.includes('spend'));
  assert.ok(UNATTENDED_FORBIDDEN_ACTIONS.includes('publish'));
  for (const code of EXECUTION_APPROVAL_REQUIREMENT_CODES) {
    assert.equal(typeof code, 'string');
  }
  assert.equal(EXECUTION_CLASSIFICATION_RANK.unknown > EXECUTION_CLASSIFICATION_RANK.highly_confidential, true);
  assert.deepEqual([...EXECUTION_COST_BASES], ['measured', 'estimated', 'included', 'unpriced', 'unknown']);
  assert.ok(Object.isFrozen(EXECUTION_CLASSIFICATIONS));
});

test('the same decision core serves all eight execution boundaries', () => {
  for (const boundary of EXECUTION_BOUNDARIES) {
    const d = decide({ boundary });
    assert.equal(d.decision, 'allow', boundary);
    assert.equal(d.code, 'allow');
    assert.equal(d.boundary, boundary);
    assert.ok(d.reasons.length === 0);
    assert.ok(d.obligations.some((o) => o.type === 'revalidate_before_side_effect'));
  }
  const unknown = decide({ boundary: 'telepathy' });
  assert.equal(unknown.decision, 'deny');
  assert.equal(unknown.code, 'boundary_unknown');
});

// ---------------------------------------------------------------------------
// Role matrix
// ---------------------------------------------------------------------------

test('owner/editor/viewer role matrix admits only the role capabilities inside the workspace', () => {
  const viewerRead = decide({ membership: { role: 'viewer' } });
  assert.equal(viewerRead.decision, 'allow');

  for (const action of ['write', 'edit', 'execute', 'deploy', 'delete', 'purchase', 'run_tool']) {
    const d = decide({ action, membership: { role: 'viewer' } });
    assert.equal(d.decision, 'deny', `viewer ${action}`);
    assert.equal(d.code, 'role_not_permitted', `viewer ${action}`);
  }

  for (const action of ['read', 'preview', 'plan', 'write', 'edit', 'execute']) {
    const d = decide({ action, membership: { role: 'editor' } });
    assert.equal(d.decision, 'allow', `editor ${action}`);
  }
  for (const action of ['deploy', 'delete', 'purchase']) {
    const d = decide({ action, membership: { role: 'editor' } });
    assert.equal(d.decision, 'deny', `editor ${action}`);
    assert.equal(d.code, 'role_not_permitted');
  }
  const editorManage = decide({ action: 'manage_workspace', membership: { role: 'editor' } });
  assert.equal(editorManage.decision, 'deny');
  assert.equal(editorManage.code, 'role_not_permitted');

  for (const action of ['read', 'write', 'execute']) {
    assert.equal(decide({ action, membership: { role: 'owner' } }).decision, 'allow');
  }
  for (const action of ['deploy', 'delete', 'manage_workspace', 'manage_members']) {
    const d = decide({ action, membership: { role: 'owner' } });
    assert.equal(d.decision, 'requires_approval', `owner ${action}`);
  }
  const ownerPurchase = decide({
    action: 'purchase', membership: { role: 'owner' },
    cost: { basis: 'included', amountMinor: 0, ceilingMinor: 0, paidPermission: true },
  });
  assert.equal(ownerPurchase.decision, 'requires_approval');
  assert.equal(ownerPurchase.code, 'approval_required');

  // Workspace ownership is not account ownership.
  const billing = decide({ action: 'manage_billing', membership: { role: 'owner' }, principal: { accountRoles: ['account_member'] } });
  assert.equal(billing.decision, 'deny');
  assert.equal(billing.code, 'account_role_required');
  const org = decide({ action: 'manage_organization', principal: { accountRoles: ['account_admin'] } });
  assert.equal(org.decision, 'deny');
  assert.equal(org.code, 'account_role_required');

  // An unknown membership role grants nothing.
  const unknownRole = decide({ membership: { role: 'admin' } });
  assert.equal(unknownRole.decision, 'deny');
  assert.equal(unknownRole.code, 'role_unknown');
});

// ---------------------------------------------------------------------------
// Full Admin scoped, time-bound grants (never organization rights)
// ---------------------------------------------------------------------------

test('full_admin is a time-bound scoped grant inside the actual membership and never crosses workspace/project', () => {
  const baseReq = makeRequest({ action: 'deploy', membership: { role: 'editor' } });
  let state = freshState();
  assert.equal(evaluateExecution(state, baseReq).code, 'role_not_permitted');

  state = grantFullAdmin(state, {
    grantId: 'gr-1',
    accountId: 'acc-1',
    workspaceId: 'ws-1',
    projectId: 'proj-1',
    actions: ['deploy'],
    issuedBy: 'owner-1',
    issuedAt: at(-MINUTE),
    expiresAt: at(HOUR),
    reason: 'temporary release window',
  });
  const granted = evaluateExecution(state, makeRequest({ action: 'deploy', membership: { role: 'editor' }, approval: approvalFor(baseReq) }));
  assert.equal(granted.decision, 'allow');
  assert.equal(granted.grantId, 'gr-1');
  assert.ok(granted.obligations.some((o) => o.type === 'revalidate_grant' && o.grantId === 'gr-1'));

  // not valid yet
  const notYet = evaluateExecution(state, makeRequest({ action: 'deploy', membership: { role: 'editor' }, now: at(-2 * MINUTE) }));
  assert.equal(notYet.decision, 'deny');
  assert.equal(notYet.code, 'grant_not_yet_valid');

  // exactly at expiry -> expired
  const expired = evaluateExecution(state, makeRequest({ action: 'deploy', membership: { role: 'editor' }, now: at(HOUR) }));
  assert.equal(expired.decision, 'deny');
  assert.equal(expired.code, 'grant_expired');

  // a project-scoped grant never covers another project of the same workspace
  const otherProject = evaluateExecution(state, makeRequest({
    action: 'deploy', projectId: 'proj-2',
    membership: { role: 'editor', projectId: 'proj-2' },
    device: { projectIds: ['proj-2'] },
  }));
  assert.equal(otherProject.decision, 'deny');
  assert.equal(otherProject.code, 'grant_scope_violation');
  assert.ok(codes(otherProject).includes('role_not_permitted'));

  // a grant scoped to workspace A never authorizes workspace B
  const otherWorkspace = evaluateExecution(state, makeRequest({
    action: 'deploy', workspaceId: 'ws-2', membership: { role: 'editor' },
  }));
  assert.equal(otherWorkspace.decision, 'deny');
  assert.equal(otherWorkspace.code, 'grant_scope_violation');

  // governance / organization / account actions are never grantable
  for (const action of ['manage_workspace', 'manage_members', 'manage_billing', 'manage_account', 'manage_organization']) {
    assert.throws(
      () => grantFullAdmin(freshState(), {
        grantId: `gr-${action}`, accountId: 'acc-1', workspaceId: 'ws-1', projectId: 'proj-1',
        actions: [action], issuedBy: 'owner-1', issuedAt: at(-MINUTE), expiresAt: at(HOUR),
      }),
      (error) => error instanceof ExecutionPolicyError && error.code === 'grant_not_grantable',
    );
  }

  // the account boundary cannot be crossed at issuance either
  assert.throws(
    () => grantFullAdmin(freshState(), {
      grantId: 'gr-foreign', accountId: 'acc-2', workspaceId: 'ws-1', projectId: 'proj-1',
      actions: ['write'], issuedBy: 'owner-1', issuedAt: at(-MINUTE), expiresAt: at(HOUR),
    }),
    (error) => error instanceof ExecutionPolicyError && error.code === 'grant_account_mismatch',
  );

  // an account / workspace boundary mismatch at evaluation denies even when the grant exists
  const foreignAccountState = createExecutionPolicyState({ accountId: 'acc-2' });
  const foreign = evaluateExecution(foreignAccountState, makeRequest({ action: 'write', accountId: 'acc-1' }));
  assert.equal(foreign.decision, 'deny');
  assert.equal(foreign.code, 'account_mismatch');

  // a grant is time-bound: expiresAt must be after issuedAt
  assert.throws(
    () => grantFullAdmin(freshState(), {
      grantId: 'gr-bad', accountId: 'acc-1', workspaceId: 'ws-1', projectId: 'proj-1',
      actions: ['write'], issuedBy: 'owner-1', issuedAt: at(HOUR), expiresAt: at(HOUR),
    }),
    (error) => error instanceof ExecutionPolicyError && error.code === 'grant_invalid_window',
  );
});

test('revoking a scoped grant invalidates queued / pending work on the next boundary evaluation', () => {
  let state = freshState();
  state = grantFullAdmin(state, {
    grantId: 'gr-queued', accountId: 'acc-1', workspaceId: 'ws-1', projectId: 'proj-1',
    actions: ['deploy'], issuedBy: 'owner-1', issuedAt: at(-MINUTE), expiresAt: at(HOUR),
  });
  const admittedRequest = makeRequest({
    action: 'deploy', membership: { role: 'editor' },
    approval: approvalFor(makeRequest({ action: 'deploy', membership: { role: 'editor' } })),
  });
  const admitted = evaluateExecution(state, admittedRequest);
  assert.equal(admitted.decision, 'allow');

  const revoked = revokeGrant(state, { grantId: 'gr-queued', revokedAt: at(SECOND), reason: 'owner revoked' });
  assert.equal(revoked.grants[0].revokedAt, at(SECOND));
  const queuedRetry = evaluateExecution(revoked, { ...admittedRequest, now: at(2 * SECOND), boundary: 'retry' });
  assert.equal(queuedRetry.decision, 'deny');
  assert.equal(queuedRetry.code, 'grant_revoked');
  assert.ok(codes(queuedRetry).includes('role_not_permitted'));

  // the original snapshot/state is untouched and still admits at its own instant
  assert.equal(evaluateExecution(state, { ...admittedRequest, boundary: 'api' }).decision, 'allow');
  assert.equal(state.grants[0].revokedAt, null);
});

// ---------------------------------------------------------------------------
// Approval binding: digest + account + revision + expiry
// ---------------------------------------------------------------------------

test('approval is required for privileged actions and is bound to the exact operation, account, revision and expiry', () => {
  const state = freshState();
  const req = makeRequest({ action: 'deploy' });
  const missing = evaluateExecution(state, req);
  assert.equal(missing.decision, 'requires_approval');
  assert.equal(missing.code, 'approval_required');
  assert.ok(missing.reasons.every((entry) => EXECUTION_APPROVAL_REQUIREMENT_CODES.includes(entry.code)));
  const ask = missing.obligations.find((o) => o.type === 'obtain_approval');
  assert.ok(ask);
  assert.equal(ask.approvalBinding.accountId, 'acc-1');
  assert.equal(ask.approvalBinding.operationDigest, digestOf(req));
  assert.equal(ask.approvalBinding.operationRevision, 'r1');
  assert.equal(ask.approvalBinding.workspaceId, 'ws-1');
  assert.equal(ask.approvalBinding.projectId, 'proj-1');

  const snapshot = approvalFor(req);
  const allowed = evaluateExecution(state, { ...req, approval: snapshot });
  assert.equal(allowed.decision, 'allow');
  assert.equal(allowed.approvalId, 'ap-1');
  assert.equal(allowed.approvalExpiresAt, snapshot.expiresAt);
  const bind = allowed.obligations.find((o) => o.type === 'bind_approval');
  assert.ok(bind);
  assert.equal(bind.operationDigest, snapshot.operationDigest);
  assert.equal(bind.accountId, snapshot.accountId);
  assert.equal(bind.operationRevision, 'r1');
  assert.equal(bind.expiresAt, snapshot.expiresAt);

  // expired exactly at the boundary instant
  const expiredAt = evaluateExecution(state, { ...req, now: snapshot.expiresAt, approval: snapshot });
  assert.equal(expiredAt.decision, 'deny');
  assert.equal(expiredAt.code, 'approval_expired');

  // not valid before issuedAt
  const early = evaluateExecution(state, { ...req, now: at(-2 * MINUTE), approval: snapshot });
  assert.equal(early.decision, 'deny');
  assert.equal(early.code, 'approval_not_yet_valid');

  // revision changed -> stale
  const revisionChanged = makeRequest({ action: 'deploy', operation: { revision: 'r2' } });
  const staleRevision = evaluateExecution(state, { ...revisionChanged, approval: snapshot });
  assert.equal(staleRevision.decision, 'deny');
  assert.equal(staleRevision.code, 'approval_revision_mismatch');

  // same revision, operation details changed -> digest mismatch
  const detailsChanged = makeRequest({ action: 'deploy', operation: { details: { path: 'notes/a.txt', bytes: 13 } } });
  const staleDigest = evaluateExecution(state, { ...detailsChanged, approval: snapshot });
  assert.equal(staleDigest.decision, 'deny');
  assert.equal(staleDigest.code, 'approval_digest_mismatch');

  // account mismatch
  const wrongAccount = approvalFor(req, { accountId: 'acc-2' });
  const accountMismatch = evaluateExecution(state, { ...req, approval: wrongAccount });
  assert.equal(accountMismatch.decision, 'deny');
  assert.equal(accountMismatch.code, 'approval_account_mismatch');

  // scope mismatch
  const wrongScope = approvalFor(req, { workspaceId: 'ws-2' });
  const scopeMismatch = evaluateExecution(state, { ...req, approval: wrongScope });
  assert.equal(scopeMismatch.decision, 'deny');
  assert.equal(scopeMismatch.code, 'approval_scope_mismatch');

  // non-approved and malformed snapshots fail closed
  const rejected = JSON.parse(JSON.stringify(snapshot));
  rejected.status = 'rejected';
  const notApproved = evaluateExecution(state, { ...req, approval: rejected });
  assert.equal(notApproved.decision, 'deny');
  assert.equal(notApproved.code, 'approval_not_approved');
  const malformed = JSON.parse(JSON.stringify(snapshot));
  malformed.schema = 'shall.executionPolicy.approval.v0';
  const invalid = evaluateExecution(state, { ...req, approval: malformed });
  assert.equal(invalid.decision, 'deny');
  assert.equal(invalid.code, 'approval_invalid');

  // approval id that was never issued fails closed
  const missingId = evaluateExecution(state, { ...req, approval: 'ap-unknown' });
  assert.equal(missingId.decision, 'deny');
  assert.equal(missingId.code, 'approval_not_found');

  // a stale approval is never silently ignored for a non-approval-gated action either
  const readReq = makeRequest({ action: 'read' });
  const staleRead = evaluateExecution(state, { ...readReq, approval: approvalFor(readReq, { operationDigest: digestOf(req) }) });
  assert.equal(staleRead.decision, 'deny');
  assert.equal(staleRead.code, 'approval_digest_mismatch');
});

test('issued approval lookup and revocation invalidate approved pending work; old snapshots cannot bypass', () => {
  const req = makeRequest({ action: 'deploy' });
  const snapshot = approvalFor(req);
  let state = issueApproval(freshState(), snapshot);
  assert.equal(evaluateExecution(state, { ...req, approval: 'ap-1' }).decision, 'allow');

  state = revokeApproval(state, { approvalId: 'ap-1', revokedAt: at(SECOND), reason: 'owner revoked' });
  const byId = evaluateExecution(state, { ...req, now: at(2 * SECOND), approval: 'ap-1' });
  assert.equal(byId.decision, 'deny');
  assert.equal(byId.code, 'approval_revoked');
  const byOldSnapshot = evaluateExecution(state, { ...req, now: at(2 * SECOND), approval: snapshot });
  assert.equal(byOldSnapshot.decision, 'deny');
  assert.equal(byOldSnapshot.code, 'approval_revoked');

  // approval id from the original state is not found in a freshly created state
  const blank = evaluateExecution(freshState(), { ...req, approval: 'ap-1' });
  assert.equal(blank.decision, 'deny');
  assert.equal(blank.code, 'approval_not_found');
});

test('an approval is single-use: consuming it invalidates the next attempt', () => {
  const req = makeRequest({ action: 'deploy' });
  const snapshot = approvalFor(req);
  const issued = issueApproval(freshState(), snapshot);
  const allowed = evaluateExecution(issued, { ...req, approval: 'ap-1' });
  assert.equal(allowed.decision, 'allow');
  assert.ok(allowed.obligations.some((o) => o.type === 'consume_approval' && o.approvalId === 'ap-1'));

  const otherDetails = makeRequest({ action: 'deploy', operation: { details: { path: 'notes/other.txt' } } });
  assert.throws(
    () => consumeApproval(issued, {
      approvalId: 'ap-1', operationDigest: digestOf(otherDetails), operationRevision: 'r1', at: at(SECOND),
    }),
    (error) => error instanceof ExecutionPolicyError && error.code === 'approval_digest_mismatch',
  );

  const consumed = consumeApproval(issued, {
    approvalId: 'ap-1', operationDigest: digestOf(req), operationRevision: 'r1', at: at(SECOND),
  });
  assert.equal(consumed.consumedApprovals.length, 1);
  const secondSnapshot = evaluateExecution(consumed, { ...req, now: at(2 * SECOND), approval: snapshot });
  assert.equal(secondSnapshot.decision, 'deny');
  assert.equal(secondSnapshot.code, 'approval_consumed');
  const secondById = evaluateExecution(consumed, { ...req, now: at(2 * SECOND), approval: 'ap-1' });
  assert.equal(secondById.code, 'approval_consumed');

  // consuming the same approval again is idempotent and never creates a second record
  const again = consumeApproval(consumed, {
    approvalId: 'ap-1', operationDigest: digestOf(req), operationRevision: 'r1', at: at(2 * SECOND),
  });
  assert.equal(again, consumed);
  assert.equal(again.consumedApprovals.length, 1);
  // the original state was not mutated
  assert.equal(evaluateExecution(issued, { ...req, approval: 'ap-1' }).decision, 'allow');
});

// ---------------------------------------------------------------------------
// Account switching
// ---------------------------------------------------------------------------

test('account switching clears grants and approvals; old grants/approvals fail closed', () => {
  const reqA = makeRequest({ action: 'deploy', membership: { role: 'editor' } });
  let state = freshState();
  state = grantFullAdmin(state, {
    grantId: 'gr-acct', accountId: 'acc-1', workspaceId: 'ws-1', projectId: 'proj-1',
    actions: ['deploy'], issuedBy: 'owner-1', issuedAt: at(-MINUTE), expiresAt: at(HOUR),
  });
  state = issueApproval(state, approvalFor(reqA));
  assert.equal(evaluateExecution(state, { ...reqA, approval: 'ap-1' }).decision, 'allow');

  const switched = switchAccount(state, { toAccountId: 'acc-2', at: at(SECOND), actorId: 'user-2' });
  assert.equal(switched.accountId, 'acc-2');
  assert.equal(switched.accountGeneration, 1);
  assert.equal(switched.grants.length, 0);
  assert.equal(switched.approvals.length, 0);
  assert.equal(switched.switches.length, 1);
  assert.equal(switched.switches[0].fromAccountId, 'acc-1');

  const reqB = makeRequest({
    accountId: 'acc-2', action: 'deploy', membership: { role: 'editor' }, principal: { id: 'user-2' },
  });
  const afterSwitch = evaluateExecution(switched, { ...reqB, now: at(2 * SECOND) });
  assert.equal(afterSwitch.decision, 'deny');
  assert.equal(afterSwitch.code, 'role_not_permitted');

  // an old-account principal can no longer act against the switched state
  const stalePrincipal = evaluateExecution(switched, { ...reqA, now: at(2 * SECOND) });
  assert.equal(stalePrincipal.decision, 'deny');
  assert.equal(stalePrincipal.code, 'account_mismatch');

  // the cleared approval id is gone from the new account state
  const clearedApproval = evaluateExecution(switched, { ...reqB, now: at(2 * SECOND), approval: 'ap-1' });
  assert.equal(clearedApproval.decision, 'deny');
  assert.ok(codes(clearedApproval).includes('approval_not_found'));

  // an old-account approval snapshot cannot authorize the new account even if supplied directly
  const oldSnapshot = approvalFor(reqB, { accountId: 'acc-1' });
  const freshB = createExecutionPolicyState({ accountId: 'acc-2' });
  const ownerReadB = makeRequest({
    accountId: 'acc-2', action: 'read', membership: { role: 'owner' },
    principal: { id: 'user-2', accountRoles: ['account_owner'] },
  });
  const oldApproval = evaluateExecution(freshB, { ...ownerReadB, approval: oldSnapshot });
  assert.equal(oldApproval.decision, 'deny');
  assert.ok(codes(oldApproval).includes('approval_account_mismatch'));
});

// ---------------------------------------------------------------------------
// Conflicting policy layers
// ---------------------------------------------------------------------------

test('conflicting policy layers resolve to the most restrictive effect and unknown effects fail closed', () => {
  assert.equal(resolvePolicyEffect([]), 'allow');
  assert.equal(resolvePolicyEffect(['allow']), 'allow');
  assert.equal(resolvePolicyEffect(['allow', 'requires_approval']), 'requires_approval');
  assert.equal(resolvePolicyEffect(['allow', 'deny']), 'deny');
  assert.equal(resolvePolicyEffect(['requires_approval', 'deny']), 'deny');
  assert.equal(resolvePolicyEffect(['allow', 'mystery']), 'deny');
  assert.equal(resolvePolicyEffect(undefined), 'deny');

  const conflict = createExecutionPolicyState({
    accountId: 'acc-1',
    policies: [
      { policyId: 'org-allow', effect: 'allow' },
      { policyId: 'workspace-deny', effect: 'deny', workspaceId: 'ws-1' },
    ],
  });
  const denied = evaluateExecution(conflict, makeRequest({ action: 'read' }));
  assert.equal(denied.decision, 'deny');
  assert.equal(denied.code, 'policy_conflict_denied');
  const detail = denied.reasons.find((entry) => entry.code === 'policy_conflict_denied').detail;
  assert.deepEqual(detail.policyIds, ['org-allow', 'workspace-deny']);

  const approvalConflict = createExecutionPolicyState({
    accountId: 'acc-1',
    policies: [
      { policyId: 'org-allow', effect: 'allow' },
      { policyId: 'needs-approval', effect: 'requires_approval' },
    ],
  });
  const readReq = makeRequest({ action: 'read' });
  const needsApproval = evaluateExecution(approvalConflict, readReq);
  assert.equal(needsApproval.decision, 'requires_approval');
  assert.equal(needsApproval.code, 'policy_conflict_requires_approval');
  const approved = evaluateExecution(approvalConflict, { ...readReq, approval: approvalFor(readReq) });
  assert.equal(approved.decision, 'allow');

  const denyOnly = createExecutionPolicyState({
    accountId: 'acc-1', policies: [{ policyId: 'block', effect: 'deny' }],
  });
  const blocked = evaluateExecution(denyOnly, makeRequest({ action: 'read' }));
  assert.equal(blocked.code, 'policy_denied');

  // scoped policy for another project does not apply here
  const scoped = createExecutionPolicyState({
    accountId: 'acc-1', policies: [{ policyId: 'other-project', effect: 'deny', projectId: 'proj-2' }],
  });
  assert.equal(evaluateExecution(scoped, makeRequest({ action: 'read' })).decision, 'allow');

  // expired / revoked policy rules are not active
  const inactive = createExecutionPolicyState({
    accountId: 'acc-1',
    policies: [
      { policyId: 'expired', effect: 'deny', expiresAt: at(-SECOND) },
      { policyId: 'revoked', effect: 'deny', revokedAt: at(-SECOND) },
    ],
  });
  assert.equal(evaluateExecution(inactive, makeRequest({ action: 'read' })).decision, 'allow');

  // request-supplied conflicting rules are combined with the state rules
  const requestConflict = evaluateExecution(freshState(), makeRequest({
    action: 'read',
    policies: [
      { policyId: 'request-allow', effect: 'allow' },
      { policyId: 'request-deny', effect: 'deny', action: 'read' },
    ],
  }));
  assert.equal(requestConflict.decision, 'deny');
  assert.equal(requestConflict.code, 'policy_conflict_denied');

  // a malformed request policy / unknown effect fails closed
  const bogus = evaluateExecution(freshState(), makeRequest({
    action: 'read', policies: [{ policyId: 'bogus', effect: 'maybe' }],
  }));
  assert.equal(bogus.decision, 'deny');
  assert.equal(bogus.code, 'policy_invalid');

  // an allow policy never overrides a role denial
  const allowPolicy = createExecutionPolicyState({
    accountId: 'acc-1', policies: [{ policyId: 'allow-all', effect: 'allow' }],
  });
  const viewerWrite = evaluateExecution(allowPolicy, makeRequest({ action: 'write', membership: { role: 'viewer' } }));
  assert.equal(viewerWrite.decision, 'deny');
  assert.equal(viewerWrite.code, 'role_not_permitted');

  const added = addPolicyRule(freshState(), { policyId: 'late-deny', effect: 'deny', category: 'author' });
  assert.equal(evaluateExecution(added, makeRequest({ action: 'write' })).code, 'policy_denied');
  assert.throws(
    () => addPolicyRule(added, { policyId: 'late-deny', effect: 'allow' }),
    (error) => error instanceof ExecutionPolicyError && error.code === 'policy_exists',
  );
});

// ---------------------------------------------------------------------------
// Tool / plugin enabled state
// ---------------------------------------------------------------------------

test('a disabled plugin/tool blocks queued work; tool scope and expiry are enforced', () => {
  const enabled = decide({ action: 'run_plugin', tool: toolDef() });
  assert.equal(enabled.decision, 'allow');

  const disabledReq = makeRequest({ action: 'run_plugin', tool: toolDef({ enabled: false }), boundary: 'retry' });
  const disabled = evaluateExecution(freshState(), disabledReq);
  assert.equal(disabled.decision, 'deny');
  assert.equal(disabled.code, 'tool_disabled');

  const suspended = evaluateExecution(freshState(), makeRequest({
    action: 'run_plugin', tool: toolDef({ status: 'suspended' }),
  }));
  assert.equal(suspended.code, 'tool_disabled');

  const revoked = evaluateExecution(freshState(), makeRequest({
    action: 'run_plugin', tool: toolDef({ revokedAt: at(-SECOND) }),
  }));
  assert.equal(revoked.code, 'tool_revoked');

  const wrongWorkspace = evaluateExecution(freshState(), makeRequest({
    action: 'run_plugin', tool: toolDef({ workspaceIds: ['ws-2'] }),
  }));
  assert.equal(wrongWorkspace.code, 'tool_scope_violation');

  const wrongProject = evaluateExecution(freshState(), makeRequest({
    action: 'run_plugin', tool: toolDef({ projectIds: ['proj-2'] }),
  }));
  assert.equal(wrongProject.code, 'tool_scope_violation');

  const wrongAction = evaluateExecution(freshState(), makeRequest({
    action: 'run_plugin', tool: toolDef({ allowedActions: ['read'] }),
  }));
  assert.equal(wrongAction.code, 'tool_scope_violation');

  const expired = evaluateExecution(freshState(), makeRequest({
    action: 'run_plugin', tool: toolDef({ expiresAt: at(-SECOND) }),
  }));
  assert.equal(expired.code, 'tool_expired');

  const noTool = decide({ action: 'run_tool' });
  assert.equal(noTool.decision, 'deny');
  assert.equal(noTool.code, 'tool_required');

  const unknownKind = evaluateExecution(freshState(), makeRequest({
    action: 'run_plugin', tool: toolDef({ kind: 'daemon' }),
  }));
  assert.equal(unknownKind.code, 'tool_kind_unknown');

  const wrongAccount = evaluateExecution(freshState(), makeRequest({
    action: 'run_plugin', tool: toolDef({ accountId: 'acc-2' }),
  }));
  assert.equal(wrongAccount.code, 'tool_account_mismatch');
});

// ---------------------------------------------------------------------------
// Cost ceilings, paid permission, unpriced
// ---------------------------------------------------------------------------

test('cost ceiling, paid permission and unpriced fail-closed behavior', () => {
  const measuredOk = decide({ action: 'write', cost: { basis: 'measured', amountMinor: 500, currency: 'USD', ceilingMinor: 1000, paidPermission: true } });
  assert.equal(measuredOk.decision, 'allow');
  assert.equal(measuredOk.costBasis, 'measured');
  assert.equal(measuredOk.costAmountMinor, 500);
  assert.ok(measuredOk.obligations.some((o) => o.type === 'reconcile_actual_cost'));

  const over = decide({ action: 'write', cost: { basis: 'measured', amountMinor: 1500, currency: 'USD', ceilingMinor: 1000, paidPermission: true } });
  assert.equal(over.decision, 'deny');
  assert.equal(over.code, 'cost_ceiling_exceeded');

  const noCeiling = decide({ action: 'write', cost: { basis: 'measured', amountMinor: 500, currency: 'USD', ceilingMinor: undefined, paidPermission: true } });
  assert.equal(noCeiling.code, 'cost_ceiling_missing');

  const noPaid = decide({ action: 'write', cost: { basis: 'measured', amountMinor: 500, currency: 'USD', ceilingMinor: 1000, paidPermission: false } });
  assert.equal(noPaid.code, 'paid_permission_required');

  const free = decide({ action: 'write', cost: { basis: 'measured', amountMinor: 0, ceilingMinor: 0, paidPermission: false } });
  assert.equal(free.decision, 'allow');

  const estimated = decide({ action: 'write', cost: { basis: 'estimated', amountMinor: 400, currency: 'USD', ceilingMinor: 1000, paidPermission: true } });
  assert.equal(estimated.decision, 'allow');
  assert.ok(estimated.obligations.some((o) => o.type === 'reconcile_actual_cost' && o.basis === 'estimated'));

  const included = decide({ action: 'write', cost: { basis: 'included', amountMinor: 0, paidPermission: false } });
  assert.equal(included.decision, 'allow');

  const missingCurrency = decide({ action: 'write', cost: { basis: 'measured', amountMinor: 500, ceilingMinor: 1000, paidPermission: true, currency: undefined } });
  assert.equal(missingCurrency.code, 'cost_currency_missing');

  const inconsistent = decide({ action: 'write', cost: { basis: 'included', amountMinor: 12 } });
  assert.equal(inconsistent.code, 'cost_inconsistent');

  const unknownBasis = decide({ action: 'write', cost: { basis: 'vibes' } });
  assert.equal(unknownBasis.code, 'cost_basis_unknown');

  const unknown = decide({ action: 'write', cost: { basis: 'unknown' } });
  assert.equal(unknown.code, 'cost_basis_unknown');

  const unknownZero = decide({ action: 'write', cost: { basis: 'unknown', amountMinor: 0, ceilingMinor: 0 } });
  assert.equal(unknownZero.decision, 'deny');

  const missingCost = decide({ action: 'write', cost: null });
  assert.equal(missingCost.code, 'cost_missing');

  const unpricedReq = makeRequest({ action: 'write', cost: { basis: 'unpriced', ceilingMinor: 500, amountMinor: undefined, currency: undefined } });
  const unpriced = evaluateExecution(freshState(), unpricedReq);
  assert.equal(unpriced.decision, 'requires_approval');
  assert.equal(unpriced.code, 'cost_unpriced_requires_approval');
  const unpricedApproved = evaluateExecution(freshState(), { ...unpricedReq, approval: approvalFor(unpricedReq) });
  assert.equal(unpricedApproved.decision, 'allow');
  assert.ok(unpricedApproved.obligations.some((o) => o.type === 'record_unpriced_usage'));

  const unpricedNoCeiling = decide({ action: 'write', cost: { basis: 'unpriced', ceilingMinor: undefined, amountMinor: undefined } });
  assert.equal(unpricedNoCeiling.decision, 'deny');
  assert.equal(unpricedNoCeiling.code, 'cost_ceiling_missing');

  // spending category must carry explicit paid permission and a ceiling
  const purchaseNoPaid = decide({ action: 'purchase', cost: { basis: 'included', amountMinor: 0, ceilingMinor: 0, paidPermission: false } });
  assert.equal(purchaseNoPaid.decision, 'deny');
  assert.equal(purchaseNoPaid.code, 'paid_permission_required');
});

// ---------------------------------------------------------------------------
// Unattended execution
// ---------------------------------------------------------------------------

test('unattended execution requires protections, stronger approval and rejects unbounded / risky work', () => {
  const writeReq = makeRequest({ action: 'write', unattended: true, unattendedProtections: PROTECTIONS });
  const needsApproval = evaluateExecution(freshState(), writeReq);
  assert.equal(needsApproval.decision, 'requires_approval');
  assert.equal(needsApproval.code, 'unattended_approval_required');
  const approved = evaluateExecution(freshState(), { ...writeReq, approval: approvalFor(writeReq) });
  assert.equal(approved.decision, 'allow');

  const readUnattended = evaluateExecution(freshState(), makeRequest({
    action: 'read', unattended: true, unattendedProtections: PROTECTIONS,
  }));
  assert.equal(readUnattended.decision, 'allow');

  const missingOne = evaluateExecution(freshState(), makeRequest({
    action: 'write', unattended: true, unattendedProtections: { ...PROTECTIONS, emergencyStop: false },
  }));
  assert.equal(missingOne.decision, 'deny');
  assert.equal(missingOne.code, 'unattended_protection_missing');
  assert.deepEqual(missingOne.reasons.find((r) => r.code === 'unattended_protection_missing').detail.missing, ['emergencyStop']);

  const noProtections = evaluateExecution(freshState(), makeRequest({
    action: 'read', unattended: true, unattendedProtections: undefined,
  }));
  assert.equal(noProtections.code, 'unattended_protection_missing');

  for (const action of ['deploy', 'delete', 'purchase', 'publish', 'send_message', 'export_remote', 'manage_workspace']) {
    const req = makeRequest({
      action, unattended: true, unattendedProtections: PROTECTIONS,
      cost: { basis: 'included', amountMinor: 0, ceilingMinor: 0, paidPermission: true },
    });
    const d = evaluateExecution(freshState(), { ...req, approval: approvalFor(req) });
    assert.equal(d.decision, 'deny', `unattended ${action}`);
    assert.equal(d.code, 'unattended_forbidden_action', `unattended ${action}`);
  }

  const paidWrite = makeRequest({
    action: 'write', unattended: true, unattendedProtections: PROTECTIONS,
    cost: { basis: 'measured', amountMinor: 100, currency: 'USD', ceilingMinor: 1000, paidPermission: true },
  });
  const paidNoUnattendedPermission = evaluateExecution(freshState(), { ...paidWrite, approval: approvalFor(paidWrite) });
  assert.equal(paidNoUnattendedPermission.decision, 'deny');
  assert.equal(paidNoUnattendedPermission.code, 'unattended_paid_permission_required');
  const paidApproved = evaluateExecution(freshState(), {
    ...paidWrite,
    cost: { basis: 'measured', amountMinor: 100, currency: 'USD', ceilingMinor: 1000, paidPermission: true, unattendedPaidPermission: true },
    approval: approvalFor(paidWrite),
  });
  assert.equal(paidApproved.decision, 'allow');

  const unpricedUnattended = evaluateExecution(freshState(), {
    ...makeRequest({ action: 'write', unattended: true, unattendedProtections: PROTECTIONS }),
    cost: { basis: 'unpriced', ceilingMinor: 1000, amountMinor: 0 },
    approval: approvalFor(writeReq),
  });
  assert.equal(unpricedUnattended.decision, 'deny');
  assert.equal(unpricedUnattended.code, 'cost_unpriced_unattended');

  const flagMissing = decide({ action: 'write', unattended: undefined });
  assert.equal(flagMissing.decision, 'deny');
  assert.equal(flagMissing.code, 'unattended_flag_missing');
});

// ---------------------------------------------------------------------------
// Classification, destination and provider
// ---------------------------------------------------------------------------

test('data classification and destination/provider facts gate the decision', () => {
  assert.equal(decide({ action: 'read' }).decision, 'allow');
  assert.equal(decide({ action: 'read', dataClassification: 'highly_confidential' }).decision, 'allow');

  const remote = (overrides = {}) => makeRequest({
    action: 'read',
    destination: { id: 'remote-1', locality: 'remote', providerId: 'prov-1' },
    ...overrides,
  });
  assert.equal(evaluateExecution(freshState(), remote()).decision, 'allow');

  const confidentialRemote = evaluateExecution(freshState(), remote({ dataClassification: 'confidential' }));
  assert.equal(confidentialRemote.decision, 'deny');
  assert.equal(confidentialRemote.code, 'classification_remote_prohibited');

  const highlyRemote = evaluateExecution(freshState(), remote({ dataClassification: 'highly_confidential' }));
  assert.equal(highlyRemote.code, 'classification_remote_prohibited');

  const unknownClass = evaluateExecution(freshState(), makeRequest({ action: 'read', dataClassification: 'unknown' }));
  assert.equal(unknownClass.code, 'classification_unknown');
  const missingClass = evaluateExecution(freshState(), makeRequest({ action: 'read', dataClassification: undefined }));
  assert.equal(missingClass.code, 'classification_unknown');

  const noProvider = evaluateExecution(freshState(), makeRequest({
    action: 'read', destination: { id: 'remote-1', locality: 'remote' },
  }));
  assert.equal(noProvider.code, 'provider_missing');

  const limited = evaluateExecution(freshState(), makeRequest({
    action: 'read', destination: { id: 'local-1', locality: 'local', maxClassification: 'public' },
  }));
  assert.equal(limited.code, 'classification_exceeds_destination');

  const allowedList = evaluateExecution(freshState(), makeRequest({
    action: 'read', destination: { id: 'local-1', locality: 'local', allowedClassifications: ['public'] },
  }));
  assert.equal(allowedList.code, 'classification_not_allowed_for_destination');

  const destAllowlist = evaluateExecution(freshState(), makeRequest({ action: 'read', allowedDestinationIds: ['other-dest'] }));
  assert.equal(destAllowlist.code, 'destination_not_allowed');

  const providerAllowlist = evaluateExecution(freshState(), remote({ allowedProviders: ['other-provider'] }));
  assert.equal(providerAllowlist.code, 'provider_not_allowed');

  const disabledProvider = evaluateExecution(freshState(), remote({ provider: { id: 'prov-1', enabled: false } }));
  assert.equal(disabledProvider.code, 'provider_disabled');

  const mismatchedProvider = evaluateExecution(freshState(), remote({ provider: { id: 'prov-2' } }));
  assert.equal(mismatchedProvider.code, 'provider_mismatch');

  const foreignProvider = evaluateExecution(freshState(), remote({ provider: { id: 'prov-1', accountId: 'acc-2' } }));
  assert.equal(foreignProvider.code, 'provider_account_mismatch');

  const missingDestination = evaluateExecution(freshState(), makeRequest({ action: 'read', destination: null }));
  assert.equal(missingDestination.code, 'destination_missing');
});

// ---------------------------------------------------------------------------
// Resource claims
// ---------------------------------------------------------------------------

test('state-changing operations require live resource claims held by the same operation scope', () => {
  const claimed = evaluateExecution(freshState(), makeRequest({
    action: 'write',
    resourceClaims: { required: ['port:4000'], held: [heldClaim()] },
  }));
  assert.equal(claimed.decision, 'allow');

  const missingClaim = evaluateExecution(freshState(), makeRequest({
    action: 'write', resourceClaims: { required: ['port:4000'], held: [] },
  }));
  assert.equal(missingClaim.code, 'resource_claim_missing');

  const conflict = evaluateExecution(freshState(), makeRequest({
    action: 'write',
    resourceClaims: { required: ['port:4000'], held: [heldClaim({ operationId: 'op-other' })] },
  }));
  assert.equal(conflict.code, 'resource_claim_conflict');

  const expired = evaluateExecution(freshState(), makeRequest({
    action: 'write',
    resourceClaims: { required: ['port:4000'], held: [heldClaim({ expiresAt: at(-SECOND) })] },
  }));
  assert.equal(expired.code, 'resource_claim_expired');

  const exactExpiry = evaluateExecution(freshState(), makeRequest({
    action: 'write',
    resourceClaims: { required: ['port:4000'], held: [heldClaim({ expiresAt: T0 })] },
  }));
  assert.equal(exactExpiry.code, 'resource_claim_expired');

  const revoked = evaluateExecution(freshState(), makeRequest({
    action: 'write',
    resourceClaims: { required: ['port:4000'], held: [heldClaim({ revokedAt: at(-SECOND) })] },
  }));
  assert.equal(revoked.code, 'resource_claim_revoked');

  const noExpiry = evaluateExecution(freshState(), makeRequest({
    action: 'write',
    resourceClaims: { required: ['port:4000'], held: [heldClaim({ expiresAt: undefined })] },
  }));
  assert.equal(noExpiry.code, 'resource_claim_expiry_missing');

  const wrongScope = evaluateExecution(freshState(), makeRequest({
    action: 'write',
    resourceClaims: { required: ['port:4000'], held: [heldClaim({ accountId: 'acc-2' })] },
  }));
  assert.equal(wrongScope.code, 'resource_claim_scope_mismatch');

  const missingFacts = evaluateExecution(freshState(), makeRequest({ action: 'write', resourceClaims: undefined }));
  assert.equal(missingFacts.code, 'resource_claims_missing');

  // read-only actions do not require claims
  const readNoClaims = evaluateExecution(freshState(), makeRequest({ action: 'read', resourceClaims: undefined }));
  assert.equal(readNoClaims.decision, 'allow');
});

// ---------------------------------------------------------------------------
// Unknown / missing facts
// ---------------------------------------------------------------------------

test('unknown and missing facts fail closed with specific reasons', () => {
  const cases = [
    [{ principal: null }, 'principal_missing'],
    [{ principal: { identityVerified: false } }, 'identity_unverified'],
    [{ principal: { accountStatus: 'suspended' } }, 'account_inactive'],
    [{ principal: { accountRoles: undefined } }, 'account_roles_missing'],
    [{ principal: { accountRoles: ['account_owner', 'superadmin'] } }, 'account_role_unknown'],
    [{ action: 'launch_missiles' }, 'action_unknown'],
    [{ membership: null }, 'membership_missing'],
    [{ membership: { status: 'revoked' } }, 'membership_revoked'],
    [{ membership: { status: 'suspended' } }, 'membership_inactive'],
    [{ membership: { expiresAt: at(-SECOND) } }, 'membership_expired'],
    [{ membership: { expiresAt: 'not-a-time' } }, 'membership_expiry_invalid'],
    [{ membership: { role: 'admin' } }, 'role_unknown'],
    [{ membership: { accountId: 'acc-2' } }, 'membership_account_mismatch'],
    [{ membership: { workspaceId: 'ws-2' } }, 'membership_workspace_mismatch'],
    [{ membership: { projectId: 'proj-2' } }, 'membership_project_mismatch'],
    [{ device: null }, 'device_missing'],
    [{ device: { revokedAt: at(-SECOND) } }, 'device_revoked'],
    [{ device: { status: 'suspended' } }, 'device_inactive'],
    [{ device: { trusted: false } }, 'device_trust_required'],
    [{ device: { workspaceIds: ['ws-2'] } }, 'device_scope_violation'],
    [{ device: { projectIds: ['proj-2'] } }, 'device_scope_violation'],
    [{ device: { expiresAt: T0 } }, 'device_expired'],
    [{ device: { accountId: 'acc-2' } }, 'device_account_mismatch'],
    [{ operation: null }, 'operation_missing'],
    [{ operation: { revision: undefined } }, 'operation_revision_missing'],
    [{ dataClassification: 'unknown' }, 'classification_unknown'],
    [{ destination: null }, 'destination_missing'],
    [{ cost: null }, 'cost_missing'],
    [{ unattended: undefined }, 'unattended_flag_missing'],
    [{ now: 'not-a-time' }, 'invalid_now'],
    [{ now: undefined }, 'invalid_now'],
  ];
  for (const [overrides, expected] of cases) {
    const d = decide(overrides);
    assert.equal(d.decision, 'deny', JSON.stringify(overrides).slice(0, 80));
    assert.ok(codes(d).includes(expected), `${expected} in ${codes(d).join(',')}`);
  }

  // missing operation details / bad supplied digest
  const noDetails = makeRequest({ action: 'write' });
  delete noDetails.operation.details;
  assert.equal(evaluateExecution(freshState(), noDetails).code, 'operation_details_missing');

  const noDetailsRead = makeRequest({ action: 'read' });
  delete noDetailsRead.operation.details;
  assert.equal(evaluateExecution(freshState(), noDetailsRead).code, 'operation_details_missing');

  const wrongDigest = makeRequest({ action: 'read', operation: { digest: 'sha256:' + '0'.repeat(64) } });
  assert.equal(evaluateExecution(freshState(), wrongDigest).code, 'operation_digest_mismatch');
});

// ---------------------------------------------------------------------------
// Immutable operation digest
// ---------------------------------------------------------------------------

test('operation digest is deterministic, changes with every bound fact and never leaks operation details', () => {
  const details = { path: 'notes/a.txt', bytes: 12, nested: { b: 2, a: 1 } };
  const a = computeOperationDigest({
    action: 'write', accountId: 'acc-1', workspaceId: 'ws-1', projectId: 'proj-1',
    operationId: 'op-1', revision: 'r1', details,
  });
  const b = computeOperationDigest({
    details: { nested: { a: 1, b: 2 }, bytes: 12, path: 'notes/a.txt' },
    revision: 'r1', operationId: 'op-1', projectId: 'proj-1', workspaceId: 'ws-1',
    accountId: 'acc-1', action: 'write',
  });
  assert.match(a, /^sha256:[0-9a-f]{64}$/);
  assert.equal(a, b);
  const variants = [
    { action: 'edit' }, { accountId: 'acc-2' }, { workspaceId: 'ws-2' }, { projectId: 'proj-2' },
    { operationId: 'op-2' }, { revision: 'r2' }, { details: { ...details, bytes: 13 } },
  ];
  for (const variant of variants) {
    const changed = computeOperationDigest({
      action: 'write', accountId: 'acc-1', workspaceId: 'ws-1', projectId: 'proj-1',
      operationId: 'op-1', revision: 'r1', details, ...variant,
    });
    assert.notEqual(changed, a, JSON.stringify(variant));
  }
  assert.equal(executionStableStringify({ b: 1, a: [1, undefined, { d: 1, c: 2 }] }), '{"a":[1,null,{"c":2,"d":1}],"b":1}');

  // supplied matching digest is accepted; a changed detail invalidates the old digest
  const req = makeRequest({ action: 'write' });
  req.operation.digest = digestOf(req);
  assert.equal(evaluateExecution(freshState(), req).decision, 'allow');
  const tampered = makeRequest({ action: 'write', operation: { digest: digestOf(req), details: { path: 'notes/a.txt', bytes: 999 } } });
  const tamperDecision = evaluateExecution(freshState(), tampered);
  assert.equal(tamperDecision.decision, 'deny');
  assert.equal(tamperDecision.code, 'operation_digest_mismatch');

  // raw operation details are never echoed into the decision
  const marker = 'SYNTHETIC-CONFIDENTIAL-MARKER-279';
  const secretReq = makeRequest({ action: 'read', operation: { details: { marker } } });
  const secretDecision = evaluateExecution(freshState(), secretReq);
  assert.equal(JSON.stringify(secretDecision).includes(marker), false);
  assert.equal(secretDecision.operationDigest, digestOf(secretReq));
  assert.equal(secretDecision.decision, 'allow');
});

// ---------------------------------------------------------------------------
// Purity, immutability, determinism
// ---------------------------------------------------------------------------

test('pure core: no wall clock / IO / randomness, frozen state and decisions, no input mutation, deterministic', () => {
  const source = readFileSync(new URL('../src/executionPolicy.js', import.meta.url), 'utf8');
  assert.ok(!/\bDate\.now\b/.test(source));
  assert.ok(!/\bnew Date\s*\(\s*\)/.test(source));
  assert.ok(!/\bMath\.random\b/.test(source));
  assert.ok(!/\bsetTimeout\s*\(|\bsetInterval\s*\(/.test(source));
  assert.ok(!/\bfetch\s*\(/.test(source));
  assert.ok(!/node:(fs|net|http|https|dgram|tls|child_process|worker_threads|timers|dns|os)/.test(source));
  assert.ok(!/from\s+['"](fs|net|http|https|child_process|timers)['"]/.test(source));
  assert.ok(!/\brequire\s*\(/.test(source));
  const importLines = source.split('\n').filter((line) => /^\s*import\b/.test(line));
  assert.deepEqual(importLines, ["import { createHash } from 'node:crypto';"]);

  assert.ok(Object.isFrozen(freshState()));
  const state = freshState();
  const req = deepFreeze(makeRequest({ action: 'write' }));
  const requestBefore = JSON.stringify(req);
  const stateBefore = JSON.stringify(state);
  const first = evaluateExecution(state, req);
  const second = evaluateExecution(state, req);
  assert.equal(JSON.stringify(first), JSON.stringify(second));
  assert.equal(JSON.stringify(req), requestBefore);
  assert.equal(JSON.stringify(state), stateBefore);
  assert.ok(Object.isFrozen(first));
  assert.ok(Object.isFrozen(first.reasons));
  assert.ok(Object.isFrozen(first.obligations));
  assert.equal(first.schema, EXECUTION_POLICY_DECISION_SCHEMA);
  assert.equal(state.schema, EXECUTION_POLICY_STATE_SCHEMA);
  assert.equal(approvalFor(req).schema, EXECUTION_POLICY_APPROVAL_SCHEMA);

  const next = grantFullAdmin(state, {
    grantId: 'gr-1', accountId: 'acc-1', workspaceId: 'ws-1', projectId: 'proj-1',
    actions: ['deploy'], issuedBy: 'owner-1', issuedAt: at(-MINUTE), expiresAt: at(HOUR),
  });
  assert.equal(next.schema, EXECUTION_POLICY_STATE_SCHEMA);
  assert.equal(next.grants[0].schema, EXECUTION_POLICY_GRANT_SCHEMA);
  assert.equal(state.grants.length, 0, 'old state is not mutated by grantFullAdmin');
  assert.equal(next.grants.length, 1);
  assert.ok(Object.isFrozen(next.grants[0]));

  // malformed requests / states throw rather than silently allowing
  assert.throws(() => evaluateExecution(state, null), (error) => error instanceof ExecutionPolicyError && error.code === 'invalid_request');
  assert.throws(() => evaluateExecution({}, makeRequest()), (error) => error instanceof ExecutionPolicyError && error.code === 'invalid_state');
});
