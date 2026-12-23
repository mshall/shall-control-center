// V7.1 P0-03 W374-F2 — permission-administration safety wiring.
//
// The shared boundary sink gate synthesises an `execute` prompt for every
// owner sink kind. A workspace `action: 'execute'` deny rule therefore also
// blocked the owner's own safety-reducing permission actions: grant revoke,
// revoke-all and manual-proposal reject. Those actions reduce authority and
// must remain available while an execution rule is active; grant creation and
// the proposal approve/execute direction stay on the execute-action gate.
//
// This module is the single pure classification used by app.js. It does NOT
// change authentication or ownership: the owner-only auth fallthrough and
// PermissionService's own grant/proposal ownership checks still run unchanged
// in the route.

/** The three safety-reducing permission-admin actions exempt from the
 * execute-action sink gate. Grant creation and proposal approval are not in
 * this set and remain gated. */
export const PERMISSION_ADMIN_SAFETY_REDUCING_ACTIONS = Object.freeze([
  'grant_revoke', 'revoke_all', 'proposal_reject',
]);

export function isSafetyReducingPermissionAdmin(action) {
  return PERMISSION_ADMIN_SAFETY_REDUCING_ACTIONS.includes(action);
}

/** Explicit reject decision forms. The decide route's default decision is
 * reject (`body.decision ?? 'reject'`), so a missing/null decision is the
 * safety-reducing direction too. Any other unknown decision stays gated. */
export function isRejectedProposalDecision(decision) {
  const effective = decision ?? 'reject';
  return effective === 'reject' || effective === 'rejected';
}

/** True when a proposal decide request must still pass the boundary sink
 * gate. approve_once/approved and every unknown decision stay gated; only an
 * explicit reject (or the reject default) is the safety-reducing direction. */
export function proposalDecisionRequiresSinkGate(decision) {
  return !isRejectedProposalDecision(decision);
}
