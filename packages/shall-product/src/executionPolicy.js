/**
 * V7.1 P0-03 — pure deterministic unified execution-policy decision core.
 *
 * One policy decision shape for every execution boundary. The module is a pure
 * decision layer: it never executes anything, never persists anything, never
 * reads a wall clock and never touches the network or the filesystem.
 *
 * Purity contract (enforced by tests):
 *   - no network, filesystem, database, timers, randomness or wall-clock read;
 *     every call takes an explicit `now` (ISO-8601 string, Date or epoch ms);
 *   - inputs are never mutated; every returned state and decision is deeply
 *     frozen;
 *   - identical inputs at the same clock instant always produce byte-identical
 *     results;
 *   - the only module import is the deterministic SHA-256 primitive from
 *     `node:crypto` (used for the immutable operation digest).
 *
 * Safety model (fail closed):
 *   - a request is decided from explicit, caller-supplied facts: principal
 *     identity/account/roles, workspace/project membership, device scope,
 *     action + immutable operation details, data classification, destination /
 *     provider, tool/plugin state + scope, cost ceiling + paid permission,
 *     resource claims, unattended flag and an optional approval snapshot;
 *   - any missing, malformed or unknown fact is a DENY reason. Unknown actions,
 *     roles, classifications, cost bases or policy effects never grant access;
 *   - a workspace role only grants its own category capabilities
 *     (owner/editor/viewer matrix below). The `full_admin` mode is an explicit,
 *     time-bound, workspace/project-scoped grant that is rechecked against the
 *     principal's ACTUAL membership on every evaluation. It never crosses an
 *     account, workspace or project boundary and never grants governance /
 *     organization / account rights;
 *   - every evaluation re-reads the state. Revoking a grant (or an approval)
 *     invalidates queued / pending work on the very next boundary evaluation;
 *     switching the mounted account clears grants and approvals;
 *   - approval is bound to the exact immutable operation digest, the account,
 *     the operation revision, the workspace/project scope and an expiry. Any
 *     mismatch (stale digest, revision, account, scope, expiry, revocation)
 *     denies the operation. Approval never auto-migrates to a new operation;
 *   - multiple policy layers are combined by the most restrictive effect
 *     (deny > requires_approval > allow) and an unknown effect fails closed;
 *   - unattended execution requires the mandatory protections, forbids the
 *     risky categories outright, requires an approval for every state-changing
 *     action and requires an explicit unattended paid permission for spend;
 *   - conflicting or multiple applicable rules never loosen the outcome.
 *
 * The result is always one of:
 *   allow | requires_approval | deny
 * with a primary `code`, a list of `reasons` and a list of `obligations`.
 *
 * Not in this slice: routes, middleware, scheduler, provider dispatch, storage,
 * authentication or UI wiring. Callers own the facts and the clock; this module
 * owns the deterministic decision. It is meant to be called at admission and
 * again immediately before any side effect.
 */

import { createHash } from 'node:crypto';

export const EXECUTION_POLICY_VERSION = 1;
export const EXECUTION_POLICY_STATE_SCHEMA = 'shall.executionPolicy.state.v1';
export const EXECUTION_POLICY_DECISION_SCHEMA = 'shall.executionPolicy.decision.v1';
export const EXECUTION_POLICY_APPROVAL_SCHEMA = 'shall.executionPolicy.approval.v1';
export const EXECUTION_POLICY_GRANT_SCHEMA = 'shall.executionPolicy.grant.v1';
export const EXECUTION_POLICY_OPERATION_SCHEMA = 'shall.executionPolicy.operation.v1';

/** Every execution boundary this single decision core is authoritative for. */
export const EXECUTION_BOUNDARIES = Object.freeze([
  'ui',
  'api',
  'cli',
  'plugin',
  'agent',
  'night_shift',
  'retry',
  'mobile',
]);

/** Data classification levels, ordered ascending by the rank table below. */
export const EXECUTION_CLASSIFICATIONS = Object.freeze([
  'public',
  'internal',
  'confidential',
  'highly_confidential',
  'unknown',
]);

export const EXECUTION_CLASSIFICATION_RANK = Object.freeze({
  public: 0,
  internal: 1,
  confidential: 2,
  highly_confidential: 3,
  unknown: 4,
});

/** Workspace / project membership roles. Unknown roles grant nothing. */
export const EXECUTION_ROLES = Object.freeze(['owner', 'editor', 'viewer']);

/** Account-level roles. Only account_owner grants account governance. */
export const EXECUTION_ACCOUNT_ROLES = Object.freeze([
  'account_owner',
  'account_admin',
  'account_member',
]);

export const EXECUTION_CATEGORIES = Object.freeze([
  'observe',
  'author',
  'execute',
  'external',
  'deploy',
  'destroy',
  'spend',
  'govern',
]);

export const EXECUTION_COST_BASES = Object.freeze([
  'measured',
  'estimated',
  'included',
  'unpriced',
  'unknown',
]);

export const EXECUTION_DESTINATION_LOCALITIES = Object.freeze(['local', 'remote']);

export const EXECUTION_DECISIONS = Object.freeze(['allow', 'requires_approval', 'deny']);

export const EXECUTION_DECISION_SEVERITY = Object.freeze({
  allow: 0,
  requires_approval: 1,
  deny: 2,
});

/**
 * Action / category matrix. `stateChanging`, `requiresApproval`,
 * `requiresTool` and `governanceScope` are all derived from this one table and
 * nothing else. Unknown action names are never granted.
 */
const ACTION_DEFINITIONS = Object.freeze({
  read: Object.freeze({ category: 'observe', stateChanging: false, requiresApproval: false, requiresTool: false }),
  preview: Object.freeze({ category: 'observe', stateChanging: false, requiresApproval: false, requiresTool: false }),
  plan: Object.freeze({ category: 'observe', stateChanging: false, requiresApproval: false, requiresTool: false }),

  write: Object.freeze({ category: 'author', stateChanging: true, requiresApproval: false, requiresTool: false }),
  edit: Object.freeze({ category: 'author', stateChanging: true, requiresApproval: false, requiresTool: false }),

  execute: Object.freeze({ category: 'execute', stateChanging: true, requiresApproval: false, requiresTool: false }),
  run_tool: Object.freeze({ category: 'execute', stateChanging: true, requiresApproval: false, requiresTool: true }),
  run_plugin: Object.freeze({ category: 'execute', stateChanging: true, requiresApproval: false, requiresTool: true }),

  send_message: Object.freeze({ category: 'external', stateChanging: true, requiresApproval: true, requiresTool: false }),
  publish: Object.freeze({ category: 'external', stateChanging: true, requiresApproval: true, requiresTool: false }),
  export_remote: Object.freeze({ category: 'external', stateChanging: true, requiresApproval: true, requiresTool: false }),

  deploy: Object.freeze({ category: 'deploy', stateChanging: true, requiresApproval: true, requiresTool: false }),
  delete: Object.freeze({ category: 'destroy', stateChanging: true, requiresApproval: true, requiresTool: false }),
  purchase: Object.freeze({ category: 'spend', stateChanging: true, requiresApproval: true, requiresTool: false }),

  manage_members: Object.freeze({ category: 'govern', stateChanging: true, requiresApproval: true, requiresTool: false, governanceScope: 'workspace' }),
  manage_workspace: Object.freeze({ category: 'govern', stateChanging: true, requiresApproval: true, requiresTool: false, governanceScope: 'workspace' }),
  manage_billing: Object.freeze({ category: 'govern', stateChanging: true, requiresApproval: true, requiresTool: false, governanceScope: 'account' }),
  manage_account: Object.freeze({ category: 'govern', stateChanging: true, requiresApproval: true, requiresTool: false, governanceScope: 'account' }),
  manage_organization: Object.freeze({ category: 'govern', stateChanging: true, requiresApproval: true, requiresTool: false, governanceScope: 'account' }),
});

/** Category capabilities granted by a membership role. Unknown roles: none. */
export const EXECUTION_ROLE_CAPABILITIES = Object.freeze({
  viewer: Object.freeze(['observe']),
  editor: Object.freeze(['observe', 'author', 'execute', 'external']),
  owner: Object.freeze(['observe', 'author', 'execute', 'external', 'deploy', 'destroy', 'spend', 'govern']),
});

function deepFreeze(value, seen = new WeakSet()) {
  if (value === null || (typeof value !== 'object' && typeof value !== 'function')) return value;
  if (seen.has(value)) return value;
  seen.add(value);
  if (typeof value === 'function') return value;
  for (const key of Object.keys(value)) deepFreeze(value[key], seen);
  return Object.freeze(value);
}

export const EXECUTION_ACTION_MATRIX = deepFreeze(Object.fromEntries(
  Object.entries(ACTION_DEFINITIONS).map(([name, definition]) => [name, Object.freeze({ name, ...definition })]),
));

export const EXECUTION_ACTIONS = Object.freeze(Object.keys(EXECUTION_ACTION_MATRIX).sort());

/**
 * Full Admin Access is a scoped elevation, never an organization/account
 * expansion. Only the non-governance categories can be listed in a scoped
 * grant; account / workspace governance can never be granted this way.
 */
export const FULL_ADMIN_GRANTABLE_ACTIONS = Object.freeze(
  EXECUTION_ACTIONS.filter((name) => EXECUTION_ACTION_MATRIX[name].category !== 'govern'),
);

/** Mandatory protections that must all be explicitly effective when unattended. */
export const UNATTENDED_PROTECTIONS = Object.freeze([
  'emergencyStop',
  'budgetCeiling',
  'approvalBinding',
  'revocationCheck',
  'toolAllowlist',
  'executionReadiness',
]);

/** Unattended execution fails closed for these categories (C1 defaults). */
export const UNATTENDED_FORBIDDEN_CATEGORIES = Object.freeze([
  'deploy',
  'destroy',
  'spend',
  'govern',
]);

/** ... and for these explicit external actions. */
export const UNATTENDED_FORBIDDEN_ACTIONS = Object.freeze([
  'send_message',
  'publish',
  'export_remote',
]);

/** Reasons that mean "a valid approval is the missing fact", not a denial. */
export const EXECUTION_APPROVAL_REQUIREMENT_CODES = Object.freeze([
  'approval_required',
  'unattended_approval_required',
  'cost_unpriced_requires_approval',
  'policy_requires_approval',
  'policy_conflict_requires_approval',
]);

const APPROVAL_REQUIREMENT_CODES = new Set(EXECUTION_APPROVAL_REQUIREMENT_CODES);

export const EXECUTION_REASON_MESSAGES = Object.freeze({
  invalid_now: 'A valid injected clock is required; time-bound facts cannot be trusted without it.',
  boundary_unknown: 'Execution boundary is missing or not one of the known boundaries.',
  principal_missing: 'Principal identity is missing.',
  principal_incomplete: 'Principal id and account id are required.',
  identity_unverified: 'Principal identity is not verified.',
  account_inactive: 'Principal account is not active.',
  account_roles_missing: 'Principal account roles are missing.',
  account_role_unknown: 'Principal lists an unknown account role.',
  account_mismatch: 'Principal account does not match the mounted policy account.',
  action_unknown: 'Action is missing or not in the action/category matrix.',
  workspace_missing: 'Workspace id is missing.',
  project_missing: 'Project id is missing for a project-scoped action.',
  operation_missing: 'Immutable operation id is missing.',
  operation_revision_missing: 'Immutable operation revision is missing.',
  operation_details_missing: 'Immutable operation details are missing.',
  operation_details_invalid: 'Immutable operation details cannot be canonically digested.',
  operation_digest_mismatch: 'Supplied operation digest does not match the immutable operation details.',
  membership_missing: 'Workspace/project membership facts are missing.',
  membership_account_mismatch: 'Membership belongs to a different account.',
  membership_workspace_mismatch: 'Membership belongs to a different workspace.',
  membership_project_mismatch: 'Membership is scoped to a different project.',
  membership_revoked: 'Membership has been revoked.',
  membership_inactive: 'Membership is not active.',
  membership_expiry_invalid: 'Membership expiry cannot be parsed.',
  membership_expired: 'Membership has expired.',
  role_unknown: 'Membership role is unknown; it grants nothing.',
  account_role_required: 'Account governance requires the account_owner role.',
  role_not_permitted: 'The membership role does not permit this action category and no valid scoped grant applies.',
  grant_revoked: 'The scoped Full Admin grant has been revoked.',
  grant_expired: 'The scoped Full Admin grant has expired.',
  grant_not_yet_valid: 'The scoped Full Admin grant is not valid yet.',
  grant_not_active: 'The scoped Full Admin grant is not active.',
  grant_scope_violation: 'The Full Admin grant is scoped to a different workspace or project.',
  grant_account_mismatch: 'The Full Admin grant belongs to a different account.',
  device_missing: 'Device identity is missing.',
  device_account_mismatch: 'Device belongs to a different account.',
  device_revoked: 'Device has been revoked.',
  device_inactive: 'Device is not active.',
  device_trust_required: 'Device is not explicitly trusted.',
  device_scope_violation: 'Device scope does not cover this workspace or project.',
  device_expired: 'Device authorization has expired.',
  classification_unknown: 'Data classification is missing or unknown; fail closed.',
  destination_missing: 'Execution destination is missing.',
  destination_locality_unknown: 'Destination locality is missing or unknown.',
  destination_account_mismatch: 'Destination belongs to a different account.',
  destination_denied: 'Destination is explicitly denied.',
  provider_missing: 'A remote destination requires an explicit provider id.',
  provider_invalid: 'Provider facts are malformed.',
  provider_mismatch: 'Provider facts do not match the destination provider id.',
  provider_disabled: 'Provider is disabled or revoked.',
  provider_inactive: 'Provider is not active.',
  provider_account_mismatch: 'Provider belongs to a different account.',
  provider_not_allowed: 'Provider is not in the explicit allowlist.',
  destination_not_allowed: 'Destination is not in the explicit allowlist.',
  destination_classification_limit_invalid: 'Destination classification limit is invalid.',
  classification_exceeds_destination: 'Data classification exceeds the destination limit.',
  classification_not_allowed_for_destination: 'Data classification is not allowed for this destination.',
  classification_remote_prohibited: 'Confidential or highly confidential data may not leave for a remote destination.',
  tool_required: 'This action requires a tool/plugin descriptor.',
  tool_invalid: 'Tool/plugin descriptor is malformed.',
  tool_kind_unknown: 'Tool/plugin kind is unknown.',
  tool_account_mismatch: 'Tool/plugin belongs to a different account.',
  tool_disabled: 'Tool/plugin is disabled or not active.',
  tool_revoked: 'Tool/plugin has been revoked.',
  tool_scope_violation: 'Tool/plugin scope does not cover this workspace, project or action.',
  tool_expired: 'Tool/plugin authorization has expired.',
  resource_claims_missing: 'A state-changing operation must state its resource claims.',
  resource_claims_invalid: 'Resource claims are malformed.',
  resource_claim_missing: 'A required resource has no held claim.',
  resource_claim_conflict: 'A required resource is held by another operation.',
  resource_claim_scope_mismatch: 'A required resource claim belongs to a different operation scope.',
  resource_claim_revoked: 'A required resource claim has been revoked.',
  resource_claim_expiry_missing: 'A required resource claim has no expiry.',
  resource_claim_expired: 'A required resource claim has expired.',
  cost_missing: 'Cost facts are missing; unknown cost is never zero.',
  cost_basis_unknown: 'Cost basis is missing or unknown; fail closed.',
  cost_ceiling_missing: 'A cost ceiling is required.',
  cost_ceiling_exceeded: 'Estimated or measured cost exceeds the cost ceiling.',
  cost_amount_missing: 'A measured or estimated cost amount is missing or invalid.',
  cost_currency_missing: 'A non-zero cost requires an explicit currency.',
  cost_inconsistent: 'Included cost must not carry a positive amount.',
  paid_permission_required: 'Paid work requires explicit paid/billing permission.',
  unattended_paid_permission_required: 'Unattended paid work requires explicit unattended paid permission.',
  cost_unpriced_unattended: 'Unpriced work is not allowed unattended; it cannot be bounded.',
  cost_unpriced_requires_approval: 'Unpriced work requires an explicit approval before it can run.',
  policy_invalid: 'A policy rule is malformed or has an unknown effect.',
  policy_conflict_denied: 'Conflicting policy layers include a deny; the most restrictive effect wins.',
  policy_denied: 'An applicable policy layer denies this operation.',
  policy_requires_approval: 'An applicable policy layer requires an approval.',
  policy_conflict_requires_approval: 'Conflicting policy layers include requires_approval; the most restrictive effect wins.',
  unattended_flag_missing: 'Unattended flag must be explicitly true or false.',
  unattended_protection_missing: 'Unattended execution is missing mandatory effective protections.',
  unattended_forbidden_action: 'This action category is forbidden while unattended by default.',
  approval_required: 'This action requires an approval snapshot bound to the exact operation.',
  unattended_approval_required: 'Every state-changing unattended action requires an approval snapshot.',
  approval_not_found: 'The referenced approval id was not issued by this policy state.',
  approval_invalid: 'The approval snapshot is malformed.',
  approval_revoked: 'The approval has been revoked.',
  approval_not_approved: 'The approval snapshot is not in the approved state.',
  approval_account_mismatch: 'The approval belongs to a different account.',
  approval_scope_mismatch: 'The approval belongs to a different workspace or project.',
  approval_revision_mismatch: 'The approval is for a different operation revision.',
  approval_digest_mismatch: 'The approval is bound to a different immutable operation digest.',
  approval_not_yet_valid: 'The approval is not valid yet.',
  approval_expired: 'The approval has expired.',
  approval_consumed: 'The approval has already been consumed (approve once).',
});

export class ExecutionPolicyError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'ExecutionPolicyError';
    this.code = code;
    this.details = details;
  }
}

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const nonEmpty = (value) => typeof value === 'string' && value.trim().length > 0;
const isRevision = (value) => nonEmpty(value) || (typeof value === 'number' && Number.isFinite(value));

function parseTime(value) {
  if (value === undefined || value === null) return null;
  let ms;
  if (value instanceof Date) ms = value.getTime();
  else if (typeof value === 'number') ms = value;
  else if (typeof value === 'string' && value.trim() !== '') ms = Date.parse(value);
  else return null;
  if (!Number.isFinite(ms)) return null;
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return null;
  return { ms, iso: date.toISOString() };
}

function assertKnownKeys(input, allowed, where) {
  for (const key of Object.keys(input)) {
    if (!allowed.includes(key)) {
      throw new ExecutionPolicyError('invalid_input', `${where} has unknown field "${key}"`);
    }
  }
}

function requireState(state) {
  if (!isRecord(state) || state.schema !== EXECUTION_POLICY_STATE_SCHEMA
    || state.version !== EXECUTION_POLICY_VERSION
    || !Array.isArray(state.grants) || !Array.isArray(state.approvals)
    || !Array.isArray(state.revokedApprovals) || !Array.isArray(state.policies)
    || !Array.isArray(state.consumedApprovals) || !Array.isArray(state.switches)) {
    throw new ExecutionPolicyError('invalid_state', 'state must be created by createExecutionPolicyState()');
  }
  return state;
}

/**
 * Deterministic JSON-stringify. Object keys are sorted; undefined object values
 * are omitted; undefined array slots become null. Non-JSON values throw.
 */
export function executionStableStringify(value) {
  if (value === null) return 'null';
  const type = typeof value;
  if (type === 'string' || type === 'boolean') return JSON.stringify(value);
  if (type === 'number') {
    if (!Number.isFinite(value)) throw new ExecutionPolicyError('invalid_value', 'non-finite number cannot be canonicalized');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => (item === undefined ? 'null' : executionStableStringify(item))).join(',')}]`;
  }
  if (isRecord(value)) {
    const keys = Object.keys(value).filter((key) => value[key] !== undefined).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${executionStableStringify(value[key])}`).join(',')}}`;
  }
  throw new ExecutionPolicyError('invalid_value', `value of type ${type} cannot be canonicalized`);
}

/**
 * Immutable operation digest. It binds the action, account, workspace, project,
 * operation id, revision and immutable operation details. Changing anything
 * (or changing the order of object keys inside details when the value is the
 * same) is deterministic; changing any value changes the digest.
 */
export function computeOperationDigest(input) {
  if (!isRecord(input)) throw new ExecutionPolicyError('invalid_input', 'operation digest input must be an object');
  const { action, accountId, workspaceId, operationId, revision } = input;
  const projectId = input.projectId ?? null;
  if (!nonEmpty(action)) throw new ExecutionPolicyError('invalid_input', 'action is required for the operation digest');
  if (!nonEmpty(accountId)) throw new ExecutionPolicyError('invalid_input', 'accountId is required for the operation digest');
  if (!nonEmpty(workspaceId)) throw new ExecutionPolicyError('invalid_input', 'workspaceId is required for the operation digest');
  if (projectId !== null && !nonEmpty(projectId)) throw new ExecutionPolicyError('invalid_input', 'projectId must be a string or null');
  if (!nonEmpty(operationId)) throw new ExecutionPolicyError('invalid_input', 'operationId is required for the operation digest');
  if (!isRevision(revision)) throw new ExecutionPolicyError('invalid_input', 'revision is required for the operation digest');
  if (!Object.prototype.hasOwnProperty.call(input, 'details')) {
    throw new ExecutionPolicyError('invalid_input', 'details are required for the operation digest');
  }
  const canonical = {
    schema: EXECUTION_POLICY_OPERATION_SCHEMA,
    action,
    accountId,
    workspaceId,
    projectId,
    operationId,
    revision,
    details: input.details,
  };
  const hash = createHash('sha256').update(executionStableStringify(canonical)).digest('hex');
  return `sha256:${hash}`;
}

/**
 * Combine policy effects by the most restrictive outcome:
 * deny > requires_approval > allow. An empty list is a neutral allow; an
 * unknown/absent effect fails closed as deny.
 */
export function resolvePolicyEffect(effects) {
  if (!Array.isArray(effects)) return 'deny';
  if (effects.length === 0) return 'allow';
  let result = 'allow';
  for (const effect of effects) {
    if (effect === 'deny') return 'deny';
    if (effect === 'requires_approval') result = 'requires_approval';
    else if (effect !== 'allow') return 'deny';
  }
  return result;
}

function normalizePolicyRule(rule) {
  if (!isRecord(rule)) throw new ExecutionPolicyError('policy_invalid', 'policy rule must be an object');
  assertKnownKeys(rule, ['policyId', 'effect', 'accountId', 'workspaceId', 'projectId', 'action', 'category', 'expiresAt', 'revokedAt'], 'policy rule');
  if (!nonEmpty(rule.policyId)) throw new ExecutionPolicyError('policy_invalid', 'policyId is required');
  if (!['allow', 'requires_approval', 'deny'].includes(rule.effect)) {
    throw new ExecutionPolicyError('policy_invalid', 'policy effect must be allow, requires_approval or deny');
  }
  const out = { policyId: rule.policyId, effect: rule.effect };
  for (const field of ['accountId', 'workspaceId', 'projectId']) {
    if (rule[field] !== undefined) {
      if (!nonEmpty(rule[field])) throw new ExecutionPolicyError('policy_invalid', `${field} must be a non-empty string`);
      out[field] = rule[field];
    }
  }
  if (rule.action !== undefined) {
    if (!EXECUTION_ACTIONS.includes(rule.action)) throw new ExecutionPolicyError('policy_invalid', 'policy action is unknown');
    out.action = rule.action;
  }
  if (rule.category !== undefined) {
    if (!EXECUTION_CATEGORIES.includes(rule.category)) throw new ExecutionPolicyError('policy_invalid', 'policy category is unknown');
    out.category = rule.category;
  }
  for (const field of ['expiresAt', 'revokedAt']) {
    if (rule[field] !== undefined) {
      const parsed = parseTime(rule[field]);
      if (!parsed) throw new ExecutionPolicyError('policy_invalid', `${field} must be a valid time`);
      out[field] = parsed.iso;
    }
  }
  return out;
}

/**
 * New, empty, frozen policy state. `accountId` optionally mounts the state to
 * one account; a mismatch at evaluation time denies. `policies` are scoped
 * policy rules evaluated on every decision.
 */
export function createExecutionPolicyState(input = {}) {
  if (!isRecord(input)) throw new ExecutionPolicyError('invalid_input', 'state input must be an object');
  assertKnownKeys(input, ['accountId', 'policies'], 'state input');
  let accountId = null;
  if (input.accountId !== undefined && input.accountId !== null) {
    if (!nonEmpty(input.accountId)) throw new ExecutionPolicyError('invalid_input', 'accountId must be a non-empty string');
    accountId = input.accountId;
  }
  const policies = [];
  const ids = new Set();
  if (input.policies !== undefined) {
    if (!Array.isArray(input.policies)) throw new ExecutionPolicyError('invalid_input', 'policies must be an array');
    for (const rule of input.policies) {
      const normalized = normalizePolicyRule(rule);
      if (ids.has(normalized.policyId)) throw new ExecutionPolicyError('policy_invalid', 'duplicate policyId');
      ids.add(normalized.policyId);
      policies.push(normalized);
    }
  }
  return deepFreeze({
    schema: EXECUTION_POLICY_STATE_SCHEMA,
    version: EXECUTION_POLICY_VERSION,
    accountId,
    accountGeneration: 0,
    grants: [],
    approvals: [],
    revokedApprovals: [],
    consumedApprovals: [],
    policies,
    switches: [],
  });
}

/** Append one validated policy rule to the state (new frozen state). */
export function addPolicyRule(state, rule) {
  const st = requireState(state);
  const normalized = normalizePolicyRule(rule);
  if (st.policies.some((entry) => entry.policyId === normalized.policyId)) {
    throw new ExecutionPolicyError('policy_exists', 'a policy rule with this policyId already exists');
  }
  return deepFreeze({ ...st, policies: [...st.policies, normalized] });
}

/**
 * Issue an explicit, time-bound, workspace/project-scoped Full Admin grant.
 * Cannot name governance actions and cannot be issued for another account.
 */
export function grantFullAdmin(state, input) {
  const st = requireState(state);
  if (!isRecord(input)) throw new ExecutionPolicyError('invalid_input', 'grant input must be an object');
  assertKnownKeys(input, ['grantId', 'kind', 'accountId', 'workspaceId', 'projectId', 'actions', 'issuedAt', 'expiresAt', 'issuedBy', 'reason'], 'grant');
  if (input.kind !== undefined && input.kind !== 'full_admin') throw new ExecutionPolicyError('invalid_input', 'only full_admin grants can be issued here');
  if (!nonEmpty(input.grantId)) throw new ExecutionPolicyError('invalid_input', 'grantId is required');
  if (!nonEmpty(input.accountId)) throw new ExecutionPolicyError('invalid_input', 'accountId is required');
  if (!nonEmpty(input.workspaceId)) throw new ExecutionPolicyError('invalid_input', 'workspaceId is required');
  if (input.projectId !== undefined && input.projectId !== null && !nonEmpty(input.projectId)) {
    throw new ExecutionPolicyError('invalid_input', 'projectId must be a non-empty string or null');
  }
  if (!nonEmpty(input.issuedBy)) throw new ExecutionPolicyError('invalid_input', 'issuedBy is required');
  if (!Array.isArray(input.actions) || input.actions.length === 0) {
    throw new ExecutionPolicyError('invalid_input', 'actions must be a non-empty array');
  }
  for (const action of input.actions) {
    if (!EXECUTION_ACTIONS.includes(action)) throw new ExecutionPolicyError('invalid_input', `unknown action ${String(action)} in grant`);
    if (!FULL_ADMIN_GRANTABLE_ACTIONS.includes(action)) {
      throw new ExecutionPolicyError('grant_not_grantable', `Full Admin cannot grant governance action ${action}`);
    }
  }
  const issued = parseTime(input.issuedAt);
  const expires = parseTime(input.expiresAt);
  if (!issued || !expires) throw new ExecutionPolicyError('invalid_input', 'issuedAt and expiresAt must be valid times');
  if (expires.ms <= issued.ms) throw new ExecutionPolicyError('grant_invalid_window', 'expiresAt must be after issuedAt');
  if (st.accountId !== null && st.accountId !== input.accountId) {
    throw new ExecutionPolicyError('grant_account_mismatch', 'grant account does not match the mounted policy account');
  }
  if (st.grants.some((grant) => grant.grantId === input.grantId)) {
    throw new ExecutionPolicyError('grant_exists', 'a grant with this grantId already exists');
  }
  const grant = {
    schema: EXECUTION_POLICY_GRANT_SCHEMA,
    grantId: input.grantId,
    kind: 'full_admin',
    accountId: input.accountId,
    workspaceId: input.workspaceId,
    projectId: input.projectId ?? null,
    actions: [...new Set(input.actions)].sort(),
    issuedBy: input.issuedBy,
    issuedAt: issued.iso,
    expiresAt: expires.iso,
    reason: typeof input.reason === 'string' ? input.reason : null,
    revokedAt: null,
    revokedReason: null,
  };
  return deepFreeze({ ...st, grants: [...st.grants, grant] });
}

/** Revoke a grant; the next evaluation re-reads the state and denies. */
export function revokeGrant(state, input) {
  const st = requireState(state);
  if (!isRecord(input)) throw new ExecutionPolicyError('invalid_input', 'revoke input must be an object');
  assertKnownKeys(input, ['grantId', 'revokedAt', 'reason'], 'revokeGrant');
  if (!nonEmpty(input.grantId)) throw new ExecutionPolicyError('invalid_input', 'grantId is required');
  const at = parseTime(input.revokedAt);
  if (!at) throw new ExecutionPolicyError('invalid_input', 'revokedAt must be a valid time');
  const index = st.grants.findIndex((grant) => grant.grantId === input.grantId);
  if (index === -1) throw new ExecutionPolicyError('grant_not_found', 'grant not found');
  if (st.grants[index].revokedAt !== null) return st;
  const next = {
    ...st.grants[index],
    revokedAt: at.iso,
    revokedReason: typeof input.reason === 'string' ? input.reason : 'revoked',
  };
  const grants = st.grants.slice();
  grants[index] = next;
  return deepFreeze({ ...st, grants });
}

/** Frozen approval snapshot bound to the immutable operation + account + revision + expiry. */
export function createApprovalSnapshot(input) {
  if (!isRecord(input)) throw new ExecutionPolicyError('invalid_input', 'approval input must be an object');
  assertKnownKeys(input, ['approvalId', 'accountId', 'workspaceId', 'projectId', 'operationDigest', 'operationRevision', 'issuedBy', 'issuedAt', 'expiresAt', 'basis'], 'approval');
  if (!nonEmpty(input.approvalId)) throw new ExecutionPolicyError('invalid_input', 'approvalId is required');
  if (!nonEmpty(input.accountId)) throw new ExecutionPolicyError('invalid_input', 'accountId is required');
  if (!nonEmpty(input.workspaceId)) throw new ExecutionPolicyError('invalid_input', 'workspaceId is required');
  if (input.projectId !== undefined && input.projectId !== null && !nonEmpty(input.projectId)) {
    throw new ExecutionPolicyError('invalid_input', 'projectId must be a non-empty string or null');
  }
  if (typeof input.operationDigest !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(input.operationDigest)) {
    throw new ExecutionPolicyError('approval_digest_invalid', 'operationDigest must be sha256:<64 hex>');
  }
  if (!isRevision(input.operationRevision)) throw new ExecutionPolicyError('invalid_input', 'operationRevision is required');
  if (!nonEmpty(input.issuedBy)) throw new ExecutionPolicyError('invalid_input', 'issuedBy is required');
  const issued = parseTime(input.issuedAt);
  const expires = parseTime(input.expiresAt);
  if (!issued || !expires) throw new ExecutionPolicyError('invalid_input', 'issuedAt and expiresAt must be valid times');
  if (expires.ms <= issued.ms) throw new ExecutionPolicyError('approval_invalid_window', 'expiresAt must be after issuedAt');
  return deepFreeze({
    schema: EXECUTION_POLICY_APPROVAL_SCHEMA,
    approvalId: input.approvalId,
    accountId: input.accountId,
    workspaceId: input.workspaceId,
    projectId: input.projectId ?? null,
    operationDigest: input.operationDigest,
    operationRevision: input.operationRevision,
    issuedBy: input.issuedBy,
    issuedAt: issued.iso,
    expiresAt: expires.iso,
    basis: typeof input.basis === 'string' && input.basis.trim() ? input.basis : 'owner_approval',
    status: 'approved',
    revokedAt: null,
  });
}

/** Issue a frozen approval snapshot into the state (new frozen state). */
export function issueApproval(state, input) {
  const st = requireState(state);
  let snapshot;
  if (isRecord(input) && input.schema === EXECUTION_POLICY_APPROVAL_SCHEMA) {
    // Accept a snapshot produced by createApprovalSnapshot() as well as raw input.
    if (input.status !== undefined && input.status !== 'approved') {
      throw new ExecutionPolicyError('approval_invalid', 'only an approved snapshot can be issued');
    }
    if (input.revokedAt !== undefined && input.revokedAt !== null) {
      throw new ExecutionPolicyError('approval_revoked', 'a revoked snapshot cannot be issued');
    }
    snapshot = createApprovalSnapshot({
      approvalId: input.approvalId,
      accountId: input.accountId,
      workspaceId: input.workspaceId,
      projectId: input.projectId,
      operationDigest: input.operationDigest,
      operationRevision: input.operationRevision,
      issuedBy: input.issuedBy,
      issuedAt: input.issuedAt,
      expiresAt: input.expiresAt,
      basis: input.basis,
    });
  } else {
    snapshot = createApprovalSnapshot(input);
  }
  if (st.accountId !== null && snapshot.accountId !== st.accountId) {
    throw new ExecutionPolicyError('approval_account_mismatch', 'approval account does not match the mounted policy account');
  }
  if (st.approvals.some((approval) => approval.approvalId === snapshot.approvalId)) {
    throw new ExecutionPolicyError('approval_exists', 'an approval with this approvalId already exists');
  }
  if (st.revokedApprovals.some((entry) => entry.approvalId === snapshot.approvalId)) {
    throw new ExecutionPolicyError('approval_revoked', 'this approvalId has been revoked and cannot be reissued');
  }
  if (st.consumedApprovals.some((entry) => entry.approvalId === snapshot.approvalId)) {
    throw new ExecutionPolicyError('approval_consumed', 'this approvalId has already been consumed and cannot be reissued');
  }
  return deepFreeze({ ...st, approvals: [...st.approvals, snapshot] });
}

/** Revoke an approval by id; stale snapshots cannot bypass the revocation. */
export function revokeApproval(state, input) {
  const st = requireState(state);
  if (!isRecord(input)) throw new ExecutionPolicyError('invalid_input', 'revoke input must be an object');
  assertKnownKeys(input, ['approvalId', 'revokedAt', 'reason'], 'revokeApproval');
  if (!nonEmpty(input.approvalId)) throw new ExecutionPolicyError('invalid_input', 'approvalId is required');
  const at = parseTime(input.revokedAt);
  if (!at) throw new ExecutionPolicyError('invalid_input', 'revokedAt must be a valid time');
  if (st.revokedApprovals.some((entry) => entry.approvalId === input.approvalId)) return st;
  const reason = typeof input.reason === 'string' ? input.reason : 'revoked';
  const record = { approvalId: input.approvalId, revokedAt: at.iso, reason };
  const approvals = st.approvals.map((approval) => (approval.approvalId === input.approvalId
    ? { ...approval, status: 'revoked', revokedAt: at.iso, revokedReason: reason }
    : approval));
  return deepFreeze({ ...st, approvals, revokedApprovals: [...st.revokedApprovals, record] });
}

/**
 * Consume an approval (approve once). The approval snapshot stays valid on
 * paper, but every later evaluation of the same approvalId is denied. The
 * consumption is bound to the exact operation digest + revision it approved.
 */
export function consumeApproval(state, input) {
  const st = requireState(state);
  if (!isRecord(input)) throw new ExecutionPolicyError('invalid_input', 'consume input must be an object');
  assertKnownKeys(input, ['approvalId', 'operationDigest', 'operationRevision', 'at'], 'consumeApproval');
  if (!nonEmpty(input.approvalId)) throw new ExecutionPolicyError('invalid_input', 'approvalId is required');
  const at = parseTime(input.at);
  if (!at) throw new ExecutionPolicyError('invalid_input', 'at must be a valid time');
  if (st.consumedApprovals.some((entry) => entry.approvalId === input.approvalId)) return st;
  if (st.revokedApprovals.some((entry) => entry.approvalId === input.approvalId)) {
    throw new ExecutionPolicyError('approval_revoked', 'a revoked approval cannot be consumed');
  }
  const stored = st.approvals.find((approval) => approval.approvalId === input.approvalId) ?? null;
  const operationDigest = input.operationDigest ?? stored?.operationDigest;
  const operationRevision = input.operationRevision ?? stored?.operationRevision;
  if (typeof operationDigest !== 'string' || !isRevision(operationRevision)) {
    throw new ExecutionPolicyError('invalid_input', 'operationDigest and operationRevision are required to consume an approval');
  }
  if (stored) {
    if (stored.operationRevision !== operationRevision) {
      throw new ExecutionPolicyError('approval_revision_mismatch', 'consumption revision does not match the stored approval');
    }
    if (stored.operationDigest !== operationDigest) {
      throw new ExecutionPolicyError('approval_digest_mismatch', 'consumption digest does not match the stored approval');
    }
    const expires = parseTime(stored.expiresAt);
    if (expires && at.ms >= expires.ms) throw new ExecutionPolicyError('approval_expired', 'an expired approval cannot be consumed');
  }
  const record = { approvalId: input.approvalId, operationDigest, operationRevision, consumedAt: at.iso };
  const approvals = st.approvals.map((approval) => (approval.approvalId === input.approvalId
    ? { ...approval, consumedAt: at.iso }
    : approval));
  return deepFreeze({ ...st, approvals, consumedApprovals: [...st.consumedApprovals, record] });
}

/**
 * Switch the mounted account. Grants and approvals from the previous account
 * are cleared; an old approval snapshot fails its account binding.
 */
export function switchAccount(state, input) {
  const st = requireState(state);
  if (!isRecord(input)) throw new ExecutionPolicyError('invalid_input', 'switch input must be an object');
  assertKnownKeys(input, ['toAccountId', 'fromAccountId', 'at', 'actorId'], 'switchAccount');
  if (!nonEmpty(input.toAccountId)) throw new ExecutionPolicyError('invalid_input', 'toAccountId is required');
  const at = parseTime(input.at);
  if (!at) throw new ExecutionPolicyError('invalid_input', 'at must be a valid time');
  if (input.fromAccountId !== undefined && st.accountId !== null && input.fromAccountId !== st.accountId) {
    throw new ExecutionPolicyError('account_switch_mismatch', 'fromAccountId does not match the mounted account');
  }
  if (st.accountId === input.toAccountId) return st;
  return deepFreeze({
    ...st,
    accountId: input.toAccountId,
    accountGeneration: st.accountGeneration + 1,
    grants: [],
    approvals: [],
    switches: [...st.switches, {
      fromAccountId: st.accountId,
      toAccountId: input.toAccountId,
      at: at.iso,
      actorId: typeof input.actorId === 'string' ? input.actorId : null,
    }],
  });
}

function findGrant(state, { action, accountId, workspaceId, projectId, now }) {
  const candidates = state.grants.filter((grant) => grant.kind === 'full_admin'
    && Array.isArray(grant.actions) && grant.actions.includes(action));
  if (candidates.length === 0 || accountId === null || workspaceId === null) return {};
  const scoped = candidates.filter((grant) => grant.accountId === accountId
    && grant.workspaceId === workspaceId
    && (grant.projectId === null || (projectId !== null && grant.projectId === projectId)));
  for (const grant of scoped) {
    const issued = parseTime(grant.issuedAt);
    const expires = parseTime(grant.expiresAt);
    if (grant.revokedAt === null && issued && expires && now.ms >= issued.ms && now.ms < expires.ms) {
      return { grant };
    }
  }
  if (scoped.length > 0) {
    const grant = scoped[0];
    if (grant.revokedAt !== null) return { code: 'grant_revoked', detail: { grantId: grant.grantId } };
    const issued = parseTime(grant.issuedAt);
    const expires = parseTime(grant.expiresAt);
    if (expires && now.ms >= expires.ms) return { code: 'grant_expired', detail: { grantId: grant.grantId, expiresAt: grant.expiresAt } };
    if (issued && now.ms < issued.ms) return { code: 'grant_not_yet_valid', detail: { grantId: grant.grantId, issuedAt: grant.issuedAt } };
    return { code: 'grant_not_active', detail: { grantId: grant.grantId } };
  }
  const otherScope = candidates.find((grant) => grant.accountId === accountId);
  if (otherScope) {
    return {
      code: 'grant_scope_violation',
      detail: { grantId: otherScope.grantId, workspaceId: otherScope.workspaceId, projectId: otherScope.projectId },
    };
  }
  return { code: 'grant_account_mismatch', detail: { grantId: candidates[0].grantId, accountId: candidates[0].accountId } };
}

function checkApprovalSnapshot(state, snapshot, context) {
  if (!isRecord(snapshot) || snapshot.schema !== EXECUTION_POLICY_APPROVAL_SCHEMA) {
    return { ok: false, code: 'approval_invalid' };
  }
  if (!nonEmpty(snapshot.approvalId) || !nonEmpty(snapshot.accountId)
    || !isRevision(snapshot.operationRevision) || typeof snapshot.operationDigest !== 'string') {
    return { ok: false, code: 'approval_invalid' };
  }
  const revoked = state.revokedApprovals.some((entry) => entry.approvalId === snapshot.approvalId)
    || snapshot.revokedAt !== null && snapshot.revokedAt !== undefined
    || snapshot.status === 'revoked';
  if (revoked) return { ok: false, code: 'approval_revoked' };
  if (snapshot.status === 'consumed'
    || state.consumedApprovals.some((entry) => entry.approvalId === snapshot.approvalId)
    || (snapshot.consumedAt !== undefined && snapshot.consumedAt !== null)) {
    return { ok: false, code: 'approval_consumed' };
  }
  if (snapshot.status !== 'approved') return { ok: false, code: 'approval_not_approved' };
  if (context.accountId === null || snapshot.accountId !== context.accountId) {
    return { ok: false, code: 'approval_account_mismatch' };
  }
  if (snapshot.operationRevision !== context.revision) return { ok: false, code: 'approval_revision_mismatch' };
  if (context.digest === null || snapshot.operationDigest !== context.digest) {
    return { ok: false, code: 'approval_digest_mismatch' };
  }
  if (snapshot.workspaceId !== context.workspaceId || (snapshot.projectId ?? null) !== (context.projectId ?? null)) {
    return { ok: false, code: 'approval_scope_mismatch' };
  }
  const issued = parseTime(snapshot.issuedAt);
  const expires = parseTime(snapshot.expiresAt);
  if (!issued || !expires || expires.ms <= issued.ms) return { ok: false, code: 'approval_invalid' };
  if (context.now.ms < issued.ms) return { ok: false, code: 'approval_not_yet_valid' };
  if (context.now.ms >= expires.ms) return { ok: false, code: 'approval_expired' };
  return { ok: true, approval: snapshot };
}

function makeDecision({ now, request, reasons, fields }) {
  const denyReasons = reasons.filter((entry) => !APPROVAL_REQUIREMENT_CODES.has(entry.code));
  let decision = 'allow';
  let code = 'allow';
  if (reasons.length > 0) {
    if (denyReasons.length > 0) {
      decision = 'deny';
      code = denyReasons[0].code;
    } else {
      decision = 'requires_approval';
      code = reasons[0].code;
    }
  }

  const obligations = [];
  if (decision === 'allow') {
    obligations.push({ type: 'revalidate_before_side_effect' });
    if (fields.grantId !== null) {
      obligations.push({ type: 'revalidate_grant', grantId: fields.grantId, expiresAt: fields.grantExpiresAt });
    }
    if (fields.approvalId !== null) {
      obligations.push({
        type: 'bind_approval',
        approvalId: fields.approvalId,
        accountId: fields.accountId,
        operationDigest: fields.operationDigest,
        operationRevision: fields.operationRevision,
        expiresAt: fields.approvalExpiresAt,
      });
      obligations.push({ type: 'consume_approval', approvalId: fields.approvalId });
    }
    if (fields.toolId !== null) {
      obligations.push({ type: 'revalidate_tool', toolId: fields.toolId });
    }
    if (fields.costBasis === 'measured' || fields.costBasis === 'estimated') {
      obligations.push({ type: 'reconcile_actual_cost', basis: fields.costBasis });
    }
    if (fields.costBasis === 'unpriced') {
      obligations.push({ type: 'record_unpriced_usage' });
    }
  } else if (decision === 'requires_approval') {
    obligations.push({
      type: 'obtain_approval',
      approvalBinding: {
        accountId: fields.accountId,
        workspaceId: fields.workspaceId,
        projectId: fields.projectId,
        operationDigest: fields.operationDigest,
        operationRevision: fields.operationRevision,
      },
    });
    obligations.push({ type: 'revalidate_before_side_effect' });
  }

  return deepFreeze({
    schema: EXECUTION_POLICY_DECISION_SCHEMA,
    version: EXECUTION_POLICY_VERSION,
    decision,
    allowed: decision === 'allow',
    code,
    reasons: reasons.map((entry) => ({ ...entry })),
    obligations,
    evaluatedAt: now ? now.iso : null,
    boundary: typeof request.boundary === 'string' ? request.boundary : null,
    action: typeof request.action === 'string' ? request.action : null,
    category: fields.category,
    principalId: fields.principalId,
    accountId: fields.accountId,
    workspaceId: fields.workspaceId,
    projectId: fields.projectId,
    operationId: fields.operationId,
    operationRevision: fields.operationRevision,
    operationDigest: fields.operationDigest,
    classification: fields.classification,
    destinationId: fields.destinationId,
    destinationLocality: fields.destinationLocality,
    costBasis: fields.costBasis,
    costAmountMinor: fields.costAmountMinor,
    costCeilingMinor: fields.costCeilingMinor,
    unattended: typeof request.unattended === 'boolean' ? request.unattended : null,
    grantId: fields.grantId,
    grantExpiresAt: fields.grantExpiresAt,
    approvalId: fields.approvalId,
    approvalExpiresAt: fields.approvalExpiresAt,
  });
}

/**
 * The one unified decision function. Call it at admission and again immediately
 * before any side effect (same request facts from the live source of truth).
 *
 * A request is `{ now, boundary, principal, workspaceId, projectId, membership,
 * device, action, operation, dataClassification, destination, provider?,
 * tool?, cost, resourceClaims?, unattended, unattendedProtections?, approval?,
 * approvalId?, policies? }`. See the workstream doc for exact field shapes.
 *
 * Never throws for a missing FACT: every missing/unknown fact becomes a DENY
 * reason. It only throws for a malformed STATE or a non-object request.
 */
export function evaluateExecution(state, request) {
  const st = requireState(state);
  if (!isRecord(request)) throw new ExecutionPolicyError('invalid_request', 'request must be a plain object');

  const reasons = [];
  const seenCodes = new Set();
  const add = (code, detail) => {
    if (seenCodes.has(code)) return;
    seenCodes.add(code);
    const entry = { code, message: EXECUTION_REASON_MESSAGES[code] ?? code };
    if (detail !== undefined) entry.detail = detail;
    reasons.push(entry);
  };

  const emptyFields = {
    principalId: null,
    accountId: null,
    workspaceId: null,
    projectId: null,
    category: null,
    operationId: null,
    operationRevision: null,
    operationDigest: null,
    classification: null,
    destinationId: null,
    destinationLocality: null,
    costBasis: null,
    costAmountMinor: null,
    costCeilingMinor: null,
    grantId: null,
    grantExpiresAt: null,
    approvalId: null,
    approvalExpiresAt: null,
    toolId: null,
  };

  const now = parseTime(request.now);
  if (!now) {
    add('invalid_now');
    return makeDecision({ now: null, request, reasons, fields: emptyFields });
  }

  if (!EXECUTION_BOUNDARIES.includes(request.boundary)) add('boundary_unknown');

  // ---- principal / account ------------------------------------------------
  const principal = isRecord(request.principal) ? request.principal : null;
  let accountId = null;
  let principalId = null;
  const accountRoles = principal
    ? (Array.isArray(principal.accountRoles) ? principal.accountRoles
      : (Array.isArray(principal.roles) ? principal.roles : null))
    : null;
  if (!principal) add('principal_missing');
  else {
    if (nonEmpty(principal.id)) principalId = principal.id;
    if (nonEmpty(principal.accountId)) accountId = principal.accountId;
    if (principalId === null || accountId === null) add('principal_incomplete');
    if (principal.identityVerified !== true) add('identity_unverified');
    if (principal.accountStatus !== 'active') add('account_inactive');
    if (!accountRoles) add('account_roles_missing');
    else {
      for (const roleName of accountRoles) {
        if (!EXECUTION_ACCOUNT_ROLES.includes(roleName)) {
          add('account_role_unknown', { role: typeof roleName === 'string' ? roleName : null });
        }
      }
    }
  }
  if (accountId !== null && st.accountId !== null && st.accountId !== accountId) {
    add('account_mismatch', { stateAccountId: st.accountId, requestAccountId: accountId });
  }

  // ---- action / scope ------------------------------------------------------
  const action = typeof request.action === 'string' ? request.action : null;
  const matrix = action !== null && Object.prototype.hasOwnProperty.call(EXECUTION_ACTION_MATRIX, action)
    ? EXECUTION_ACTION_MATRIX[action]
    : null;
  if (!matrix) add('action_unknown');
  const category = matrix ? matrix.category : null;

  const workspaceId = nonEmpty(request.workspaceId) ? request.workspaceId : null;
  if (workspaceId === null) add('workspace_missing');
  let projectId = null;
  if (request.projectId !== undefined && request.projectId !== null) {
    if (nonEmpty(request.projectId)) projectId = request.projectId;
    else add('project_missing');
  }
  if (projectId === null && category !== 'govern') add('project_missing');

  // ---- immutable operation + digest --------------------------------------
  const operation = isRecord(request.operation) ? request.operation : null;
  let operationId = null;
  let operationRevision = null;
  let digest = null;
  if (!operation) add('operation_missing');
  else {
    if (nonEmpty(operation.id)) operationId = operation.id; else add('operation_missing');
    if (isRevision(operation.revision)) operationRevision = operation.revision; else add('operation_revision_missing');
    const hasDetails = Object.prototype.hasOwnProperty.call(operation, 'details');
    if (!hasDetails) add('operation_details_missing');
    if (operationId !== null && operationRevision !== null && hasDetails && action !== null
      && accountId !== null && workspaceId !== null) {
      try {
        digest = computeOperationDigest({
          action,
          accountId,
          workspaceId,
          projectId,
          operationId,
          revision: operationRevision,
          details: operation.details,
        });
      } catch {
        add('operation_details_invalid');
      }
    }
    if (Object.prototype.hasOwnProperty.call(operation, 'digest')) {
      if (typeof operation.digest !== 'string' || digest === null || operation.digest !== digest) {
        add('operation_digest_mismatch');
      }
    }
  }

  // ---- membership + workspace role ---------------------------------------
  const membership = isRecord(request.membership) ? request.membership : null;
  let role = null;
  if (!membership) add('membership_missing');
  else {
    if (accountId !== null && membership.accountId !== accountId) add('membership_account_mismatch');
    if (workspaceId !== null && membership.workspaceId !== workspaceId) add('membership_workspace_mismatch');
    if (membership.projectId !== undefined && membership.projectId !== null
      && projectId !== null && membership.projectId !== projectId) add('membership_project_mismatch');
    if (membership.status === 'revoked' || (membership.revokedAt !== undefined && membership.revokedAt !== null)) {
      add('membership_revoked');
    } else if (membership.status !== 'active') add('membership_inactive');
    if (membership.expiresAt !== undefined && membership.expiresAt !== null) {
      const expires = parseTime(membership.expiresAt);
      if (!expires) add('membership_expiry_invalid');
      else if (now.ms >= expires.ms) add('membership_expired');
    }
    if (EXECUTION_ROLES.includes(membership.role)) role = membership.role;
    else add('role_unknown', { role: typeof membership.role === 'string' ? membership.role : null });
  }

  let usedGrant = null;
  if (role !== null && category !== null) {
    const accountGovernance = category === 'govern' && matrix.governanceScope === 'account';
    if (accountGovernance) {
      if (!accountRoles || !accountRoles.includes('account_owner')) add('account_role_required');
    } else if (!EXECUTION_ROLE_CAPABILITIES[role].includes(category)) {
      const grantOutcome = findGrant(st, { action, accountId, workspaceId, projectId, now });
      if (grantOutcome.grant) usedGrant = grantOutcome.grant;
      else {
        if (grantOutcome.code) add(grantOutcome.code, grantOutcome.detail);
        add('role_not_permitted', { role, category });
      }
    }
  }

  // ---- device scope --------------------------------------------------------
  const device = isRecord(request.device) ? request.device : null;
  if (!device) add('device_missing');
  else {
    if (!nonEmpty(device.id)) add('device_missing');
    if (accountId !== null && device.accountId !== accountId) add('device_account_mismatch');
    if (device.revokedAt !== undefined && device.revokedAt !== null) add('device_revoked');
    if (device.status !== 'active') add('device_inactive');
    if (device.trusted !== true) add('device_trust_required');
    if (!Array.isArray(device.workspaceIds) || workspaceId === null || !device.workspaceIds.includes(workspaceId)) {
      add('device_scope_violation');
    }
    if (device.projectIds !== undefined) {
      if (!Array.isArray(device.projectIds)) add('device_scope_violation');
      else if (projectId !== null && !device.projectIds.includes(projectId)) add('device_scope_violation');
    }
    if (device.expiresAt !== undefined && device.expiresAt !== null) {
      const expires = parseTime(device.expiresAt);
      if (!expires || now.ms >= expires.ms) add('device_expired');
    }
  }

  // ---- data classification + destination/provider --------------------------
  const classification = typeof request.dataClassification === 'string' ? request.dataClassification : null;
  let classificationValid = false;
  if (classification === null || classification === 'unknown' || !EXECUTION_CLASSIFICATIONS.includes(classification)) {
    add('classification_unknown');
  } else {
    classificationValid = true;
  }

  const destination = isRecord(request.destination) ? request.destination : null;
  let locality = null;
  if (!destination) add('destination_missing');
  else {
    locality = destination.locality ?? null;
    if (!EXECUTION_DESTINATION_LOCALITIES.includes(locality)) add('destination_locality_unknown');
    if (!nonEmpty(destination.id)) add('destination_missing');
    if (destination.accountId !== undefined && destination.accountId !== null
      && accountId !== null && destination.accountId !== accountId) add('destination_account_mismatch');
    if (destination.allowed === false) add('destination_denied');
    if (locality === 'remote' && !nonEmpty(destination.providerId)) add('provider_missing');
    if (destination.maxClassification !== undefined) {
      if (!EXECUTION_CLASSIFICATIONS.includes(destination.maxClassification) || destination.maxClassification === 'unknown') {
        add('destination_classification_limit_invalid');
      } else if (classificationValid
        && EXECUTION_CLASSIFICATION_RANK[classification] > EXECUTION_CLASSIFICATION_RANK[destination.maxClassification]) {
        add('classification_exceeds_destination');
      }
    }
    if (destination.allowedClassifications !== undefined) {
      if (!Array.isArray(destination.allowedClassifications)) add('destination_classification_limit_invalid');
      else if (!destination.allowedClassifications.includes(classification)) add('classification_not_allowed_for_destination');
    }
    if (Array.isArray(request.allowedDestinationIds) && !request.allowedDestinationIds.includes(destination.id)) {
      add('destination_not_allowed');
    }
    if (Array.isArray(request.allowedProviders) && nonEmpty(destination.providerId)
      && !request.allowedProviders.includes(destination.providerId)) add('provider_not_allowed');
  }
  if (classificationValid && locality === 'remote'
    && EXECUTION_CLASSIFICATION_RANK[classification] >= EXECUTION_CLASSIFICATION_RANK.confidential) {
    add('classification_remote_prohibited');
  }

  if (request.provider !== undefined && request.provider !== null) {
    const provider = request.provider;
    if (!isRecord(provider)) add('provider_invalid');
    else {
      if (destination && nonEmpty(destination.providerId) && provider.id !== destination.providerId) add('provider_mismatch');
      if (provider.enabled === false) add('provider_disabled');
      if (provider.status !== undefined && provider.status !== 'active') add('provider_inactive');
      if (provider.revokedAt !== undefined && provider.revokedAt !== null) add('provider_disabled');
      if (provider.accountId !== undefined && provider.accountId !== null
        && accountId !== null && provider.accountId !== accountId) add('provider_account_mismatch');
    }
  }

  // ---- tool / plugin enabled + scope --------------------------------------
  const tool = isRecord(request.tool) ? request.tool : null;
  if (matrix && matrix.requiresTool && !tool) add('tool_required');
  if (tool) {
    if (!nonEmpty(tool.id)) add('tool_invalid');
    if (tool.kind !== undefined && tool.kind !== 'tool' && tool.kind !== 'plugin') add('tool_kind_unknown');
    if (tool.accountId !== undefined && tool.accountId !== null
      && accountId !== null && tool.accountId !== accountId) add('tool_account_mismatch');
    if (tool.enabled !== true) add('tool_disabled');
    if (tool.revokedAt !== undefined && tool.revokedAt !== null) add('tool_revoked');
    if (tool.status !== undefined && tool.status !== 'active') add('tool_disabled');
    if (!Array.isArray(tool.workspaceIds) || workspaceId === null || !tool.workspaceIds.includes(workspaceId)) {
      add('tool_scope_violation');
    }
    if (tool.projectIds !== undefined) {
      if (!Array.isArray(tool.projectIds)) add('tool_scope_violation');
      else if (projectId !== null && !tool.projectIds.includes(projectId)) add('tool_scope_violation');
    }
    if (!Array.isArray(tool.allowedActions) || action === null || !tool.allowedActions.includes(action)) {
      add('tool_scope_violation');
    }
    if (tool.expiresAt !== undefined && tool.expiresAt !== null) {
      const expires = parseTime(tool.expiresAt);
      if (!expires || now.ms >= expires.ms) add('tool_expired');
    }
  }

  // ---- resource claims ----------------------------------------------------
  if (matrix && matrix.stateChanging) {
    const claims = request.resourceClaims;
    if (!isRecord(claims)) add('resource_claims_missing');
    else if (!Array.isArray(claims.required) || !Array.isArray(claims.held)) add('resource_claims_invalid');
    else {
      for (const resourceKey of claims.required) {
        if (!nonEmpty(resourceKey)) {
          add('resource_claims_invalid');
          continue;
        }
        const holders = claims.held.filter((claim) => isRecord(claim) && claim.resourceKey === resourceKey);
        if (holders.length === 0) {
          add('resource_claim_missing', { resourceKey });
          continue;
        }
        const own = holders.filter((claim) => claim.operationId === operationId
          && claim.accountId === accountId && claim.workspaceId === workspaceId);
        if (own.length === 0) {
          if (holders.some((claim) => claim.operationId !== operationId)) {
            add('resource_claim_conflict', { resourceKey });
          } else {
            add('resource_claim_scope_mismatch', { resourceKey });
          }
          continue;
        }
        const claim = own[0];
        if (claim.revokedAt !== undefined && claim.revokedAt !== null) {
          add('resource_claim_revoked', { resourceKey });
          continue;
        }
        if (claim.expiresAt === undefined || claim.expiresAt === null) {
          add('resource_claim_expiry_missing', { resourceKey });
          continue;
        }
        const expires = parseTime(claim.expiresAt);
        if (!expires || now.ms >= expires.ms) add('resource_claim_expired', { resourceKey });
      }
    }
  }

  // ---- cost ceiling + paid permission -------------------------------------
  const cost = isRecord(request.cost) ? request.cost : null;
  let unpricedNeedsApproval = false;
  if (!cost) add('cost_missing');
  else {
    const basis = cost.basis;
    if (!EXECUTION_COST_BASES.includes(basis) || basis === 'unknown') {
      add('cost_basis_unknown');
    } else if (basis === 'unpriced') {
      if (!Number.isFinite(cost.ceilingMinor) || cost.ceilingMinor < 0) add('cost_ceiling_missing');
      if (request.unattended === true) add('cost_unpriced_unattended');
      else unpricedNeedsApproval = true;
    } else if (basis === 'included') {
      if (cost.amountMinor !== undefined && cost.amountMinor !== null && cost.amountMinor !== 0) {
        add('cost_inconsistent');
      }
    } else if (basis === 'measured' || basis === 'estimated') {
      if (!Number.isFinite(cost.amountMinor) || cost.amountMinor < 0) add('cost_amount_missing');
      else {
        if (cost.amountMinor > 0 && !nonEmpty(cost.currency)) add('cost_currency_missing');
        if (cost.ceilingMinor === undefined || cost.ceilingMinor === null
          || !Number.isFinite(cost.ceilingMinor) || cost.ceilingMinor < 0) add('cost_ceiling_missing');
        else if (cost.amountMinor > cost.ceilingMinor) add('cost_ceiling_exceeded');
        if (cost.amountMinor > 0) {
          if (cost.paidPermission !== true) add('paid_permission_required');
          if (request.unattended === true && cost.unattendedPaidPermission !== true) {
            add('unattended_paid_permission_required');
          }
        }
      }
    }
    if (matrix && matrix.category === 'spend') {
      if (cost.paidPermission !== true) add('paid_permission_required');
      if (!Number.isFinite(cost.ceilingMinor)) add('cost_ceiling_missing');
    }
  }

  // ---- policy layers: most restrictive effect wins ------------------------
  const matchedPolicies = [];
  const considerPolicy = (rule) => {
    let normalized;
    try {
      normalized = normalizePolicyRule(rule);
    } catch {
      add('policy_invalid');
      return;
    }
    if (normalized.revokedAt !== undefined) return;
    if (normalized.expiresAt !== undefined) {
      const expires = parseTime(normalized.expiresAt);
      if (!expires || now.ms >= expires.ms) return;
    }
    if (normalized.accountId !== undefined && normalized.accountId !== accountId) return;
    if (normalized.workspaceId !== undefined && normalized.workspaceId !== workspaceId) return;
    if (normalized.projectId !== undefined && normalized.projectId !== projectId) return;
    if (normalized.action !== undefined && normalized.action !== action) return;
    if (normalized.category !== undefined && normalized.category !== category) return;
    matchedPolicies.push(normalized);
  };
  for (const rule of st.policies) considerPolicy(rule);
  if (request.policies !== undefined) {
    if (!Array.isArray(request.policies)) add('policy_invalid');
    else for (const rule of request.policies) considerPolicy(rule);
  }

  let policyNeedsApproval = false;
  let policyApprovalCode = null;
  if (matchedPolicies.length > 0) {
    const effects = matchedPolicies.map((entry) => entry.effect);
    const combined = resolvePolicyEffect(effects);
    const policyIds = [...new Set(matchedPolicies.map((entry) => entry.policyId))].sort();
    if (combined === 'deny') {
      add(effects.includes('allow') ? 'policy_conflict_denied' : 'policy_denied', { policyIds });
    } else if (combined === 'requires_approval') {
      policyNeedsApproval = true;
      policyApprovalCode = effects.includes('allow') ? 'policy_conflict_requires_approval' : 'policy_requires_approval';
    }
  }

  // ---- unattended stronger protections / approval -------------------------
  const unattended = request.unattended;
  let unattendedNeedsApproval = false;
  if (typeof unattended !== 'boolean') add('unattended_flag_missing');
  if (unattended === true) {
    const protections = isRecord(request.unattendedProtections) ? request.unattendedProtections : null;
    const missing = UNATTENDED_PROTECTIONS.filter((key) => !protections || protections[key] !== true);
    if (missing.length > 0) add('unattended_protection_missing', { missing });
    if (matrix) {
      if (UNATTENDED_FORBIDDEN_CATEGORIES.includes(category) || UNATTENDED_FORBIDDEN_ACTIONS.includes(action)) {
        add('unattended_forbidden_action');
      }
      if (matrix.stateChanging) unattendedNeedsApproval = true;
    }
  }

  // ---- approval snapshot ---------------------------------------------------
  const approvalRequirements = [];
  if (matrix && matrix.requiresApproval) approvalRequirements.push('approval_required');
  if (unattendedNeedsApproval) approvalRequirements.push('unattended_approval_required');
  if (unpricedNeedsApproval) approvalRequirements.push('cost_unpriced_requires_approval');
  if (policyNeedsApproval && policyApprovalCode) approvalRequirements.push(policyApprovalCode);

  let validApproval = null;
  let rawApproval = request.approval;
  if (rawApproval === undefined) rawApproval = request.approvalId;
  if (rawApproval !== undefined && rawApproval !== null) {
    let snapshot = rawApproval;
    if (typeof rawApproval === 'string') {
      snapshot = st.approvals.find((approval) => approval.approvalId === rawApproval) ?? null;
      if (snapshot === null) add('approval_not_found');
    }
    if (snapshot !== null) {
      if (isRecord(snapshot)) {
        const checked = checkApprovalSnapshot(st, snapshot, {
          now,
          accountId,
          workspaceId,
          projectId,
          revision: operationRevision,
          digest,
        });
        if (checked.ok) validApproval = checked.approval;
        else add(checked.code);
      } else {
        add('approval_invalid');
      }
    }
  }
  if (validApproval === null && approvalRequirements.length > 0) {
    for (const code of approvalRequirements) add(code);
  }

  return makeDecision({
    now,
    request,
    reasons,
    fields: {
      principalId,
      accountId,
      workspaceId,
      projectId,
      category,
      operationId,
      operationRevision,
      operationDigest: digest,
      classification: typeof classification === 'string' ? classification : null,
      destinationId: destination && typeof destination.id === 'string' ? destination.id : null,
      destinationLocality: typeof locality === 'string' ? locality : null,
      costBasis: cost && typeof cost.basis === 'string' ? cost.basis : null,
      costAmountMinor: cost && Number.isFinite(cost.amountMinor) ? cost.amountMinor : null,
      costCeilingMinor: cost && Number.isFinite(cost.ceilingMinor) ? cost.ceilingMinor : null,
      grantId: usedGrant ? usedGrant.grantId : null,
      grantExpiresAt: usedGrant ? usedGrant.expiresAt : null,
      approvalId: validApproval ? validApproval.approvalId : null,
      approvalExpiresAt: validApproval ? validApproval.expiresAt : null,
      toolId: tool && typeof tool.id === 'string' ? tool.id : null,
    },
  });
}
