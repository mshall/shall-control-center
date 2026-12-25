// IMM-03 — ONE explicit precedence table for every execution-boundary decision.
//
// The runtime historically had several overlapping permission/approval
// authorities (membership roles, legacy permission modes, executionPolicy
// rules/grants/approvals, egress approvals, spending authority, schedule
// approvals). This module is the single, pure, deterministic explanation of
// how those authorities combine. It is NOT another policy engine: callers keep
// using the existing stores/evaluators; this helper only orders their outcomes.
//
// PRECEDENCE (highest first; see POLICY_PRECEDENCE_TABLE):
//   1. hard_platform_guard  — auth/session, emergency stop/lifecycle hold,
//                             tampered state, hard egress rules (confidential
//                             remote, unknown classification), invalid request
//   2. explicit_deny        — any deny rule/grant/approval outcome
//   3. approval_requirement — a valid exact-operation approval is still needed
//                             (execution policy, egress, spending, schedules)
//   4. scoped_policy        — workspace/project allow policy or allow-list
//   5. role_permission      — membership role capability / legacy permission
//   6. default              — default owner policy; unknown facts default DENY
//
// Combination rule: the MOST RESTRICTIVE effect wins
//   deny > requires_approval > allow
// and ties are attributed to the HIGHEST-ranked layer that produced the
// winning effect. An allow at a higher layer never overrides a deny at a
// lower layer (the table orders attribution, not an allow-override). If no
// layer grants anything the result is a fail-closed `default` deny. Unknown
// layer ids or effects also fail closed to deny.
//
// This is intentionally a pure function with no I/O, no clock, no randomness.

export const POLICY_PRECEDENCE_SCHEMA = 'shall.executionPolicy.precedence.v1';
export const POLICY_PRECEDENCE_VERSION = 1;

/** Ordered precedence table. `rank` 1 is highest authority. */
export const POLICY_PRECEDENCE_TABLE = Object.freeze([
  Object.freeze({
    rank: 1,
    id: 'hard_platform_guard',
    title: 'Hard platform guard',
    description: 'Authentication/session principal, emergency stop/lifecycle hold, tampered policy state and hard privacy/egress rules (confidential remote, unknown classification).',
  }),
  Object.freeze({
    rank: 2,
    id: 'explicit_deny',
    title: 'Explicit deny',
    description: 'An explicit deny from execution policy rules, grants/approvals state, egress policy, spending/budget authority or a legacy permission denial.',
  }),
  Object.freeze({
    rank: 3,
    id: 'approval_requirement',
    title: 'Approval requirement',
    description: 'A valid exact-operation approval is still required (execution policy, egress, spending or schedule approval).',
  }),
  Object.freeze({
    rank: 4,
    id: 'scoped_policy',
    title: 'Workspace/project policy',
    description: 'A scoped allow rule or allow-list (execution policy allow rule, destination allow-list).',
  }),
  Object.freeze({
    rank: 5,
    id: 'role_permission',
    title: 'Role / permission',
    description: 'Membership role capability (owner/editor/viewer) and the legacy permission mode/grant semantics.',
  }),
  Object.freeze({
    rank: 6,
    id: 'default',
    title: 'Default',
    description: 'Default owner policy for ordinary local reads/writes; unknown facts default to deny.',
  }),
]);

export const POLICY_PRECEDENCE_RANK = Object.freeze(
  Object.fromEntries(POLICY_PRECEDENCE_TABLE.map((entry) => [entry.id, entry.rank])),
);

export const POLICY_PRECEDENCE_ORDER = Object.freeze(POLICY_PRECEDENCE_TABLE.map((entry) => entry.id));

const EFFECT_SEVERITY = Object.freeze({ allow: 0, requires_approval: 1, deny: 2 });
const ALLOWED_EFFECTS = new Set(['allow', 'requires_approval', 'deny']);
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function failClosed(code, message, layers) {
  return Object.freeze({
    schema: POLICY_PRECEDENCE_SCHEMA,
    version: POLICY_PRECEDENCE_VERSION,
    decision: 'deny',
    allowed: false,
    code,
    decidedBy: 'hard_platform_guard',
    reasons: [{ code, message }],
    layers: Object.freeze(Array.isArray(layers) ? layers.slice(0, 50).map((entry) => Object.freeze({ ...entry })) : []),
  });
}

/**
 * Combine per-layer outcomes into ONE decision.
 *
 * @param {Array<{layer: string, effect: 'allow'|'requires_approval'|'deny', code?: string, detail?: object}>} input
 * @param {{ defaultEffect?: 'allow'|'requires_approval'|'deny' }} [options] defaultEffect defaults to 'deny' (fail closed)
 */
export function resolvePolicyPrecedence(input, options = {}) {
  if (!Array.isArray(input)) {
    return failClosed('precedence_layers_invalid', 'precedence layers must be an array', []);
  }
  const normalized = [];
  for (const raw of input) {
    if (!isRecord(raw) || typeof raw.layer !== 'string' || !Object.prototype.hasOwnProperty.call(POLICY_PRECEDENCE_RANK, raw.layer)) {
      return failClosed('precedence_layer_unknown', 'an unknown precedence layer was supplied; fail closed', []);
    }
    if (!ALLOWED_EFFECTS.has(raw.effect)) {
      return failClosed('precedence_effect_unknown', 'an unknown precedence effect was supplied; fail closed', []);
    }
    const entry = { layer: raw.layer, effect: raw.effect, rank: POLICY_PRECEDENCE_RANK[raw.layer] };
    if (typeof raw.code === 'string' && raw.code) entry.code = raw.code.slice(0, 160);
    if (isRecord(raw.detail)) entry.detail = raw.detail;
    normalized.push(Object.freeze(entry));
  }
  // Stable sort: highest authority first, then original input order.
  const ordered = normalized.slice().sort((a, b) => a.rank - b.rank);
  const defaultEffect = options && ALLOWED_EFFECTS.has(options.defaultEffect) ? options.defaultEffect : 'deny';

  let winner = null;
  let winnerSeverity = -1;
  for (const entry of ordered) {
    const severity = EFFECT_SEVERITY[entry.effect];
    if (severity > winnerSeverity) {
      winner = entry;
      winnerSeverity = severity;
    }
  }
  if (winner === null) {
    // No evidence from any layer: fail closed unless the caller explicitly
    // supplies a default (the runtime never does for a state-changing action).
    if (defaultEffect === 'allow') {
      return Object.freeze({
        schema: POLICY_PRECEDENCE_SCHEMA,
        version: POLICY_PRECEDENCE_VERSION,
        decision: 'allow',
        allowed: true,
        code: 'default_allow',
        decidedBy: 'default',
        reasons: [],
        layers: Object.freeze([]),
      });
    }
    return Object.freeze({
      schema: POLICY_PRECEDENCE_SCHEMA,
      version: POLICY_PRECEDENCE_VERSION,
      decision: defaultEffect === 'requires_approval' ? 'requires_approval' : 'deny',
      allowed: false,
      code: defaultEffect === 'requires_approval' ? 'precedence_requires_approval' : 'precedence_default_deny',
      decidedBy: 'default',
      reasons: [{ code: defaultEffect === 'requires_approval' ? 'precedence_requires_approval' : 'precedence_default_deny', message: 'no policy layer granted this operation; default is fail-closed' }],
      layers: Object.freeze([]),
    });
  }
  const allowed = winner.effect === 'allow';
  const reasons = allowed ? [] : ordered
    .filter((entry) => entry.effect === winner.effect)
    .map((entry) => ({
      code: entry.code ?? `precedence_${winner.effect}`,
      message: `${entry.layer} decided ${entry.effect} by the precedence table (rank ${entry.rank})`,
      ...(entry.detail ? { detail: entry.detail } : {}),
    }));
  return Object.freeze({
    schema: POLICY_PRECEDENCE_SCHEMA,
    version: POLICY_PRECEDENCE_VERSION,
    decision: winner.effect,
    allowed,
    code: winner.code ?? (allowed ? 'allow' : (winner.effect === 'requires_approval' ? 'precedence_requires_approval' : 'precedence_denied')),
    decidedBy: winner.layer,
    reasons: reasons.slice(0, 20),
    layers: Object.freeze(ordered),
  });
}

const GUARD_CODES = new Set([
  'principal_missing', 'principal_incomplete', 'identity_unverified', 'account_inactive',
  'account_roles_missing', 'account_role_unknown', 'account_mismatch', 'boundary_unknown',
  'invalid_now', 'invalid_request', 'execution_policy/state_corrupt',
  'classification_unknown', 'classification_remote_prohibited',
  'classification_exceeds_destination', 'classification_not_allowed_for_destination',
  'destination_locality_unknown', 'destination_denied', 'destination_missing',
  'resource_claim_expired', 'resource_claim_revoked', 'resource_claim_conflict',
  'approval_revoked', 'approval_expired', 'approval_consumed', 'approval_digest_mismatch',
  'approval_revision_mismatch', 'approval_scope_mismatch', 'approval_account_mismatch',
  'approval_not_found', 'approval_invalid', 'approval_not_approved', 'approval_not_yet_valid',
]);

const APPROVAL_CODES = new Set([
  'approval_required', 'unattended_approval_required', 'cost_unpriced_requires_approval',
  'policy_requires_approval', 'policy_conflict_requires_approval',
]);

const POLICY_CODES = new Set([
  'policy_denied', 'policy_conflict_denied', 'policy_invalid',
]);

const ROLE_PERMISSION_CODES = new Set([
  'role_not_permitted', 'role_unknown', 'account_role_required',
  'workspace_missing', 'project_missing', 'action_unknown',
  'operation_missing', 'operation_revision_missing', 'operation_details_missing',
  'operation_details_invalid', 'operation_digest_mismatch',
  'unattended_flag_missing', 'unattended_forbidden_action',
  'resource_claims_missing', 'resource_claims_invalid',
]);

/**
 * Map one pure `evaluateExecution` decision to the precedence layer that
 * produced its outcome. Deterministic and based only on the decision object.
 */
export function precedenceLayerForExecutionDecision(decision) {
  if (!isRecord(decision) || !ALLOWED_EFFECTS.has(decision.decision)) return 'hard_platform_guard';
  if (decision.decision === 'allow') {
    // The pure core does not expose matched allow rules; an allow is either a
    // scoped policy allow or a role capability. Default attribution is
    // role_permission, which is the only layer that can grant without a rule.
    return 'role_permission';
  }
  const codes = Array.isArray(decision.reasons)
    ? decision.reasons.map((reason) => (isRecord(reason) && typeof reason.code === 'string' ? reason.code : '')).filter(Boolean)
    : [];
  if (codes.some((code) => GUARD_CODES.has(code) || code.startsWith('precedence_'))) return 'hard_platform_guard';
  if (codes.some((code) => POLICY_CODES.has(code))) return 'explicit_deny';
  if (codes.some((code) => APPROVAL_CODES.has(code))) return 'approval_requirement';
  if (codes.some((code) => ROLE_PERMISSION_CODES.has(code)
    || /^(role_|grant_|membership_|device_|provider_|destination_|tool_|cost_|resource_claim_|workspace_|project_|action_|operation_|unattended_|target_)/.test(code))) {
    return 'role_permission';
  }
  if (decision.decision === 'requires_approval') return 'approval_requirement';
  if (decision.decision === 'deny') return 'explicit_deny';
  return 'role_permission';
}

/**
 * Build the precedence explanation for one pure execution-policy decision.
 * The returned `decision` mirrors the input decision (allow/requires_approval
 * /deny) so callers can attach it without changing the decision itself.
 */
export function precedenceForExecutionDecision(decision) {
  if (!isRecord(decision) || !ALLOWED_EFFECTS.has(decision.decision)) {
    return resolvePolicyPrecedence([]);
  }
  const layer = precedenceLayerForExecutionDecision(decision);
  return resolvePolicyPrecedence([{ layer, effect: decision.decision, code: decision.code }]);
}

/**
 * Merge two precedence explanations (e.g. execution policy + spending/egress)
 * by treating each winning layer as an extra layer in the combined decision.
 * Most-restrictive wins and ties go to the higher-authority layer.
 */
export function mergePrecedence(...explanations) {
  const layers = [];
  for (const explanation of explanations.flat()) {
    if (!isRecord(explanation)) continue;
    if (Array.isArray(explanation.layers)) {
      for (const entry of explanation.layers) {
        if (isRecord(entry) && typeof entry.layer === 'string' && ALLOWED_EFFECTS.has(entry.effect)) {
          layers.push({ layer: entry.layer, effect: entry.effect, ...(entry.code ? { code: entry.code } : {}) });
        }
      }
    } else if (typeof explanation.layer === 'string' && ALLOWED_EFFECTS.has(explanation.effect)) {
      layers.push({ layer: explanation.layer, effect: explanation.effect, ...(explanation.code ? { code: explanation.code } : {}) });
    }
  }
  return resolvePolicyPrecedence(layers);
}

/** Stable string form used in diagnostics/tests — never includes raw input. */
export function describePolicyPrecedenceTable() {
  return POLICY_PRECEDENCE_TABLE.map((entry) => `${entry.rank}. ${entry.id} — ${entry.title}`).join('\n');
}
