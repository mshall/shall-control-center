// V7.1 P0-02 — ONE execution boundary facade over executionPolicy +
// spendingAuthority + egressPolicy.
//
// This module is a thin composition layer: it does NOT reimplement any policy,
// spending or egress rule. It owns the ORDER of a boundary decision and the ONE
// effective classification/destination snapshot handed to every layer:
//
//   policy decision  ->  spending reservation (claim only)  ->  egress final
//   destination/classification on the exact outbound payload
//
// It composes the existing runtime adapters:
//   * executionPolicyRuntime.js (P0-03) — facts from live DB rows
//   * spendingRuntime.js        (P0-04) — ONE durable SpendingAuthority
//   * egressRuntime.js          (P0-11) — final outbound gate + ledger
//
// Activation is explicit (SHALL_V7_BOUNDARY_FACADE=1 / createApp
// `v7BoundaryFacade:true`). With the facade ON the three component runtimes are
// activated and driven through this facade only: the app's legacy per-gate
// calls are skipped for prompt admission/claim/pre-dispatch/final side effect,
// the direct `POST /api/v1/execute/:workItemId` work-item path and the Night
// Shift / mobile prompt paths. That is what prevents a double hold and a
// double approval consumption.
//
// Honest limits (see docs/implementation/workstreams/v7-execution-boundary-facade.md):
//   * prompt / direct-execute facts are still derived by the existing runtime
//     adapters (this facade accepts their prompt-row shape rather than a new
//     persisted envelope store);
//   * the execution-policy approval is consumed once at the final side-effect
//     gate; the egress runtime consumes the exact egress approval in the SAME
//     atomic state transition as its allowed outbound ledger entry (W374-O1);
//     a policy approval already consumed before an egress denial is NOT
//     restored (W374-O2 documented honest limit);
//   * generic webhook/tool/plugin/repair/capture sinks without a call site in
//     app.js are NOT silently claimed as covered: only the egress webhook
//     wrapper is routed through the facade (delegating to its existing gate).

import {
  resolvePromptExecutionClassification,
  normalizeExecutionClassification,
} from './executionPolicyRuntime.js';
import {
  resolvePolicyPrecedence,
  mergePrecedence,
} from './policyPrecedence.js';

export const EXECUTION_BOUNDARY_FACADE_SCHEMA = 'shall.executionBoundary.facade.v1';
export const EXECUTION_BOUNDARY_ENVELOPE_SCHEMA = 'shall.executionBoundary.envelope.v1';

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function errorCode(error, fallback) {
  return typeof error?.code === 'string' && error.code ? error.code : fallback;
}

function errorMessage(error, fallback) {
  return String(error?.message ?? fallback ?? 'boundary evaluation failed').slice(0, 500);
}

function precedenceForFacadeResult(result) {
  if (isRecord(result?.precedence)) return result.precedence;
  const effect = result?.decision === 'requires_approval' ? 'requires_approval' : (result?.allowed === true ? 'allow' : 'deny');
  const layer = effect === 'allow' ? 'role_permission' : (effect === 'requires_approval' ? 'approval_requirement' : 'explicit_deny');
  return resolvePolicyPrecedence([{ layer, effect, ...(typeof result?.code === 'string' && result.code ? { code: result.code } : {}) }]);
}

function syntheticDeny(code, message, { classification = null, destination = null, boundary = null } = {}) {
  return {
    active: true,
    phase: null,
    boundary,
    allowed: false,
    decision: 'deny',
    code,
    reasons: [{ code, message }],
    approvalRequired: false,
    approvalConsumed: false,
    operation: null,
    classification,
    destination,
    publicDecision: null,
  };
}

/**
 * The facade's single effective classification snapshot for a prompt-shaped
 * row: max(execution-policy classification view, egress source view — prompt
 * metadata / declarations / attachments / context provenance included). The
 * egress helper takes the MAX with the policy view internally (W298-D1), so a
 * lower policy view never lowers an egress source. Unknown/missing fails closed
 * to 'unknown' (the execution policy core then denies; remote egress
 * quarantines).
 */
function resolveBoundaryClassification(egress, promptRow, { workItemId = null } = {}) {
  let policyClass = 'unknown';
  try { policyClass = normalizeExecutionClassification(resolvePromptExecutionClassification(promptRow)); }
  catch { policyClass = 'unknown'; }
  if (!egress) return 'unknown';
  let snapshot = 'unknown';
  try {
    if (workItemId && typeof egress.workItemBoundaryClassification === 'function') {
      // Direct execute (W298-D1): the work item's canonical classification
      // column and workItemId owner declarations are authoritative facts; the
      // egress work-item source model maxes them with the policy content view.
      snapshot = egress.workItemBoundaryClassification(workItemId, { classification: policyClass });
    } else if (typeof egress.promptBoundaryClassification === 'function') {
      snapshot = egress.promptBoundaryClassification(promptRow, { promptClassification: policyClass });
    } else {
      return 'unknown';
    }
  } catch { return 'unknown'; }
  return normalizeExecutionClassification(snapshot);
}

function envelopeFromPolicy(result, { classification = null, destination = null, tools = [] } = {}) {
  const pd = isRecord(result?.publicDecision) ? result.publicDecision : {};
  const op = isRecord(result?.operation) ? result.operation : {};
  return Object.freeze({
    schema: EXECUTION_BOUNDARY_ENVELOPE_SCHEMA,
    operationId: op.id ?? pd.operationId ?? null,
    operationRevision: op.revision ?? pd.operationRevision ?? null,
    operationDigest: op.digest ?? pd.operationDigest ?? null,
    principalId: pd.principalId ?? null,
    accountId: pd.accountId ?? null,
    workspaceId: pd.workspaceId ?? null,
    projectId: pd.projectId ?? null,
    action: op.action ?? pd.action ?? null,
    category: pd.category ?? null,
    destination: destination ?? result?.destination ?? null,
    classification: classification ?? result?.classification ?? pd.classification ?? null,
    tools: Object.freeze(Array.isArray(tools) ? tools.slice(0, 50) : []),
    cost: Object.freeze({
      basis: pd.costBasis ?? null,
      amountMinor: pd.costAmountMinor ?? null,
      ceilingMinor: pd.costCeilingMinor ?? null,
    }),
    approval: Object.freeze({
      approvalId: pd.approvalId ?? null,
      approvalExpiresAt: pd.approvalExpiresAt ?? null,
    }),
    grantId: pd.grantId ?? null,
    unattended: pd.unattended ?? null,
    boundary: result?.boundary ?? pd.boundary ?? null,
  });
}

export function createExecutionBoundaryFacade({
  db,
  policy,
  spending = null,
  egress = null,
  enabled = false,
  legacyBudgetGuard = null,
  now = () => Date.now(),
} = {}) {
  if (!db || typeof db.prepare !== 'function') throw new Error('createExecutionBoundaryFacade requires a database');
  if (!policy || typeof policy.evaluatePromptDispatch !== 'function') throw new Error('createExecutionBoundaryFacade requires the execution-policy runtime');
  const active = enabled === true;

  // Per-execution classification snapshot registered at the final policy gate
  // and consumed by the egress final gate through setBoundaryClassificationResolver.
  // Bounded so a long-lived runtime cannot grow without limit.
  const pendingClassification = new Map();

  function isEnforced() { return active; }

  function rememberClassification(executionId, classification) {
    if (typeof executionId !== 'string' || !executionId) return;
    if (pendingClassification.size >= 512) {
      const first = pendingClassification.keys().next().value;
      if (first !== undefined) pendingClassification.delete(first);
    }
    pendingClassification.set(executionId, classification);
  }

  /** Single effective classification snapshot for a prompt-shaped row. */
  function resolvePromptClassification(promptRow) {
    return resolveBoundaryClassification(egress, promptRow);
  }

  /** Single effective classification snapshot for a work item (W298-D1). */
  function resolveWorkItemClassification(workItemId, promptRow = null) {
    return resolveBoundaryClassification(egress, promptRow, { workItemId });
  }

  /** Egress runtime resolver (registered once in app.js). */
  function classificationForEgress(context, promptRun = null) {
    const executionId = typeof context?.executionId === 'string' ? context.executionId : null;
    if (executionId && pendingClassification.has(executionId)) return pendingClassification.get(executionId);
    if (promptRun) return resolvePromptClassification(promptRun);
    return null;
  }

  function combinePhase(result, phase, { classification = null, destination = null, spending = null, disposition = null, tools = [] } = {}) {
    const pd = isRecord(result?.publicDecision) ? result.publicDecision : null;
    const reasons = Array.isArray(pd?.reasons) ? pd.reasons : (Array.isArray(result?.reasons) ? result.reasons : []);
    const obligations = Array.isArray(pd?.obligations) ? pd.obligations : (Array.isArray(result?.obligations) ? result.obligations : []);
    const resolvedDisposition = disposition ?? (result?.allowed === true
      ? 'allow'
      : (result?.decision === 'requires_approval' ? 'requires_approval' : 'blocked'));
    return {
      ...result,
      schema: EXECUTION_BOUNDARY_FACADE_SCHEMA,
      version: 1,
      facade: true,
      phase,
      boundary: result?.boundary ?? pd?.boundary ?? null,
      allowed: result?.allowed === true,
      decision: result?.decision ?? 'deny',
      code: result?.code ?? pd?.code ?? 'execution_boundary/denied',
      reasons: reasons.slice(0, 40),
      obligations: obligations.slice(0, 20),
      operationId: result?.operation?.id ?? pd?.operationId ?? null,
      operationRevision: result?.operation?.revision ?? pd?.operationRevision ?? null,
      operationDigest: result?.operation?.digest ?? pd?.operationDigest ?? null,
      action: result?.operation?.action ?? pd?.action ?? null,
      category: pd?.category ?? null,
      classification: classification ?? result?.classification ?? pd?.classification ?? null,
      destination: destination ?? result?.destination ?? null,
      spending,
      disposition: resolvedDisposition,
      envelope: envelopeFromPolicy(result, { classification: classification ?? result?.classification ?? null, destination: destination ?? result?.destination ?? null, tools }),
      precedence: precedenceForFacadeResult(result),
      publicDecision: pd,
    };
  }

  function admissionRowFromPrompt(prompt) {
    let metadata = isRecord(prompt?.metadata) ? prompt.metadata : null;
    if (!metadata && typeof prompt?.metadataJson === 'string') {
      try { metadata = JSON.parse(prompt.metadataJson); } catch { metadata = {}; }
    }
    return {
      id: prompt.id,
      project_id: prompt.projectId,
      prompt_text: prompt.promptText,
      mode: prompt.mode,
      permission_mode: prompt.permissionMode ?? 'auto',
      metadata_json: JSON.stringify(isRecord(metadata) ? metadata : {}),
      attempts: 0,
      lease_owner: null,
      lease_expires_at: null,
    };
  }

  /**
   * Admission: ONE policy decision with the single classification snapshot.
   * No reservation and no egress record at admission.
   */
  function admitPrompt({ prompt, actor = {}, boundary = 'api', destination = null } = {}) {
    const row = admissionRowFromPrompt(prompt);
    const classification = resolvePromptClassification(row);
    let result;
    try {
      result = policy.evaluatePromptAdmission({ prompt, actor, boundary, destination, classification });
    } catch (error) {
      result = syntheticDeny(errorCode(error, 'execution_policy/admission_error'), errorMessage(error), { classification, destination, boundary });
    }
    return combinePhase(result, 'admission', { classification, destination: destination ?? result?.destination ?? null });
  }

  /**
   * Claim: fresh policy decision first, then ONE spending reservation. A policy
   * deny never reserves; a spending deny returns disposition 'waiting' (no
   * dispatch) with that layer's code in the one decision object.
   */
  function claimPrompt(promptRow) {
    const classification = resolvePromptClassification(promptRow);
    let result;
    try {
      result = policy.evaluatePromptDispatch(promptRow, { phase: 'claim', classification });
    } catch (error) {
      result = syntheticDeny(errorCode(error, 'execution_policy/evaluation_failed'), errorMessage(error), { classification });
    }
    let combined = combinePhase(result, 'claim', { classification });
    if (combined.allowed !== true) return combined;

    if (!spending || spending.enabled !== true || typeof spending.reservePromptDispatch !== 'function') {
      return { ...combined, spending: { allowed: true, skipped: true, code: 'unified_spending_disabled' } };
    }

    let gate = null;
    if (typeof legacyBudgetGuard === 'function') {
      try { gate = legacyBudgetGuard(); }
      catch (error) { gate = { allowed: false, code: 'legacy_budget_guard_error', reason: errorMessage(error) }; }
    }
    if (!gate) {
      try { gate = spending.reservePromptDispatch(promptRow); }
      catch (error) { gate = { allowed: false, code: errorCode(error, 'spending_gate_error'), reason: errorMessage(error) }; }
    }
    if (!gate || gate.allowed !== true) {
      const code = gate?.code ?? 'spending_blocked';
      const message = gate?.reason ?? gate?.message ?? 'spending authority refused the reservation';
      return {
        ...combined,
        allowed: false,
        decision: 'deny',
        code,
        reasons: [{ code, message: String(message).slice(0, 500) }],
        obligations: [],
        spending: gate ?? { allowed: false, code },
        disposition: 'waiting',
        precedence: mergePrecedence(combined.precedence, resolvePolicyPrecedence([{ layer: 'explicit_deny', effect: 'deny', code }])),
      };
    }
    return { ...combined, spending: gate, disposition: combined.disposition === 'allow' ? 'allow' : combined.disposition };
  }

  /** Re-evaluate policy immediately before dispatch (no second reservation). */
  function authorizePromptDispatch(promptRow) {
    const classification = resolvePromptClassification(promptRow);
    let result;
    try {
      result = policy.evaluatePromptDispatch(promptRow, { phase: 'dispatch', classification });
    } catch (error) {
      result = syntheticDeny(errorCode(error, 'execution_policy/evaluation_failed'), errorMessage(error), { classification });
    }
    return combinePhase(result, 'dispatch', { classification });
  }

  /**
   * Final pre-side-effect decision with the destination actually resolved by
   * routing. One effective classification is used for policy AND registered for
   * the egress final gate (which sees the exact outgoing payload bytes).
   */
  function authorizePromptSideEffect(promptRow, destination) {
    const classification = resolvePromptClassification(promptRow);
    let result;
    try {
      result = policy.evaluatePromptDispatch(promptRow, { phase: 'side_effect', destination, classification });
    } catch (error) {
      result = syntheticDeny(errorCode(error, 'execution_policy/evaluation_failed'), errorMessage(error), { classification, destination });
    }
    const combined = combinePhase(result, 'side_effect', { classification, destination });
    if (combined.allowed === true) {
      let executionId = null;
      try {
        const ctx = JSON.parse(promptRow?.context_json ?? '{}');
        if (typeof ctx?.executionId === 'string') executionId = ctx.executionId;
      } catch { executionId = null; }
      rememberClassification(executionId, classification);
    }
    return combined;
  }

  /**
   * V7.1 P0-03 SW-355 — the ONE explicit bootstrap final gate. Used only for
   * the first local workspace/project creation on a fresh database (zero
   * projects), when no project row exists yet to scope the ordinary prompt
   * operation. It is NOT a bypass: the policy adapter re-validates the complete
   * bootstrap contract (kind allowlist, zero projects, server-bound owner,
   * internal classification, local destination, cost included 0, unattended
   * false, workspace ownership) and evaluates the same admin policy rules and
   * exact-digest approval with projectId null. No fake project id is invented.
   */
  function authorizeBootstrapSideEffect(input = {}) {
    const classification = typeof input.classification === 'string' ? input.classification : null;
    const destination = isRecord(input.destination) ? input.destination : null;
    if (typeof policy.evaluateBootstrapOperation !== 'function') {
      return syntheticDeny('execution_boundary/bootstrap_unsupported',
        'the execution policy adapter does not support an explicit bootstrap scope',
        { classification, destination, boundary: 'api' });
    }
    let result;
    try {
      result = policy.evaluateBootstrapOperation({
        kind: input.kind,
        workspaceId: input.workspaceId,
        operationId: input.operationId,
        revision: input.revision,
        details: input.details,
        classification,
        destination,
        userId: input.userId,
        sessionId: input.sessionId ?? null,
        deviceKind: input.deviceKind ?? 'local-instance',
      });
    } catch (error) {
      result = syntheticDeny(errorCode(error, 'execution_policy/evaluation_failed'), errorMessage(error), { classification, destination, boundary: 'api' });
    }
    return combinePhase(result, 'side_effect', {
      classification: result?.classification ?? classification,
      destination: result?.destination ?? destination,
    });
  }

  /** Release the claim-time spending reservation (goal gate / dispatch deny). */
  function releasePromptClaim(promptRowOrId, { reason = 'boundary denied before dispatch' } = {}) {
    const runId = typeof promptRowOrId === 'string' ? promptRowOrId : promptRowOrId?.id;
    if (!runId) return { ok: false, code: 'boundary/invalid_release' };
    if (!spending || spending.enabled !== true || typeof spending.releasePromptDispatch !== 'function') {
      return { ok: true, skipped: true };
    }
    try { return spending.releasePromptDispatch(runId, { reason }); }
    catch (error) { return { ok: false, code: errorCode(error, 'spending_release_failed'), reason: errorMessage(error) }; }
  }

  /** Settle the claim-time reservation from the real worker outcome. */
  function settlePrompt(promptRowOrId, outcome, options = {}) {
    const runId = typeof promptRowOrId === 'string' ? promptRowOrId : promptRowOrId?.id;
    if (!runId) return { ok: false, code: 'boundary/invalid_settle' };
    if (!spending || spending.enabled !== true || typeof spending.finalizePromptDispatch !== 'function') {
      return { ok: true, skipped: true };
    }
    try { return spending.finalizePromptDispatch(runId, outcome, options); }
    catch (error) { return { ok: false, code: errorCode(error, 'spending_settle_failed'), reason: errorMessage(error) }; }
  }

  /**
   * Direct `POST /api/v1/execute/:workItemId` work-item boundary (previously
   * unwrapped). The work item becomes a synthetic, immutable operation row:
   * action execute, revision 1, a held resource claim (the direct dispatch
   * itself), the server-derived principal/device facts and the same single
   * classification snapshot. Deny/requires_approval happens BEFORE
   * executor.dispatch (no provider, checkpoint or context row is written).
   */
  function authorizeDirectExecute({ workItem, ctx = null, provider = 'codex', body = {}, userId = null, sessionId = null } = {}) {
    if (!isRecord(workItem) || typeof workItem.id !== 'string' || !workItem.id) {
      return { allowed: false, decision: 'deny', code: 'execution_boundary/work_item_required', reasons: [{ code: 'execution_boundary/work_item_required', message: 'a work item is required for direct execution' }], disposition: 'blocked', operationDigest: null };
    }
    const device = typeof sessionId === 'string' && sessionId
      ? { kind: 'session', sessionId }
      : { kind: 'local-instance' };
    const expiresAt = new Date(Number(now()) + 5 * 60 * 1000).toISOString();
    const promptText = String(workItem.description ?? workItem.title ?? '');
    const row = {
      id: `work-item:${workItem.id}`,
      project_id: workItem.project_id,
      work_item_id: workItem.id,
      prompt_text: promptText,
      mode: 'execute',
      permission_mode: 'auto',
      metadata_json: JSON.stringify({ v7ExecutionPolicy: { device } }),
      context_json: JSON.stringify({ initiatingUserId: userId ?? undefined, executionId: ctx?.executionId ?? null }),
      attempts: 1,
      lease_owner: `direct-execute:${ctx?.executionId ?? workItem.id}`,
      lease_expires_at: expiresAt,
    };
    // W298-D1: the ONE snapshot must include the work item's authoritative
    // classification facts (work_items.classification column + workItemId
    // owner declarations) and never lower a higher egress source.
    const classification = resolveWorkItemClassification(workItem.id, row);
    const destination = egress && typeof egress.providerCliDestination === 'function'
      ? egress.providerCliDestination(provider)
      : { id: `provider_cli:${provider}`, locality: 'remote', providerId: `provider_cli:${provider}` };
    let result;
    try {
      result = policy.evaluatePromptDispatch(row, { phase: 'side_effect', destination, classification, boundary: 'api' });
    } catch (error) {
      result = syntheticDeny(errorCode(error, 'execution_policy/evaluation_failed'), errorMessage(error), { classification, destination, boundary: 'api' });
    }
    const combined = combinePhase(result, 'side_effect', { classification, destination });
    // Register the snapshot for the egress final gate that runs on the exact
    // provider prompt bytes inside executor.dispatch.
    if (ctx && typeof ctx.executionId === 'string') rememberClassification(ctx.executionId, classification);
    // W298-D1: when the policy itself denies a local-only classification the
    // executor never runs, so the egress final gate would never record the
    // decision. Record the same content-free denial in the egress ledger with
    // the SAME max snapshot (the egress gate enforces it as local-only for any
    // remote destination, independent of policy). No provider is called.
    if (combined.allowed !== true
      && ['confidential', 'highly_confidential', 'unknown'].includes(classification)
      && egress && typeof egress.recordWorkItemBoundaryDenial === 'function') {
      try {
        egress.recordWorkItemBoundaryDenial({ workItemId: workItem.id, content: promptText, provider, destination, classification });
      } catch { /* the denial stands even if the ledger write fails */ }
    }
    if (combined.allowed !== true) return combined;
    // V7.1 P0-04 (SW-377): direct work-item execution reserves through the SAME
    // unified SpendingAuthority as prompt dispatch BEFORE executor.dispatch.
    // The identity is execution:<ctx.executionId>; ExecutionService reuses this
    // hold (idempotent) and refuses a settled replay instead of charging twice.
    if (spending && spending.enabled === true && typeof spending.reserveDirectExecute === 'function') {
      const executionId = typeof ctx?.executionId === 'string' ? ctx.executionId : null;
      let gate = null;
      if (typeof legacyBudgetGuard === 'function') {
        try { gate = legacyBudgetGuard(); }
        catch (error) { gate = { allowed: false, code: 'legacy_budget_guard_error', reason: errorMessage(error) }; }
      }
      if (!gate) {
        try { gate = spending.reserveDirectExecute({ workItemId: workItem.id, executionId, provider }); }
        catch (error) { gate = { allowed: false, code: errorCode(error, 'spending_gate_error'), reason: errorMessage(error) }; }
      }
      if (!gate || gate.allowed !== true) {
        const code = gate?.code ?? 'spending_blocked';
        const message = gate?.reason ?? gate?.message ?? 'spending authority refused the reservation';
        if (gate && typeof spending.recordAdmissionBlock === 'function'
          && typeof code === 'string' && code.startsWith('legacy_')) {
          try {
            spending.recordAdmissionBlock({
              code, reason: message, executionId, workItemId: workItem.id,
              projectId: workItem.project_id, amountMinor: null,
            });
          } catch { /* best effort audit */ }
        }
        return {
          ...combined,
          allowed: false,
          decision: 'deny',
          code,
          reasons: [{ code, message: String(message).slice(0, 500) }],
          obligations: [],
          spending: gate ?? { allowed: false, code },
          disposition: 'blocked',
          precedence: mergePrecedence(combined.precedence, resolvePolicyPrecedence([{ layer: 'explicit_deny', effect: 'deny', code }])),
        };
      }
      return { ...combined, spending: gate };
    }
    return combined;
  }

  /**
   * Facade-routed generic remote egress (delegates to the existing final
   * gate). The egress runtime's consume-once approval claim and allowed
   * ledger append happen atomically in that same call (W374-O1).
   */
  async function attemptRemote(args = {}, sink) {
    if (!egress || typeof egress.attemptRemote !== 'function') {
      return { allowed: false, enforced: true, decision: null, entry: null, code: 'execution_boundary/egress_unavailable' };
    }
    return egress.attemptRemote(args, sink);
  }

  /** Webhook fetch adapter routed through the facade (egress gate inside). */
  function wrapWebhookFetch(baseFetch) {
    if (!egress || typeof egress.wrapWebhookFetch !== 'function') {
      return async () => ({ status: 403, ok: false, statusText: 'egress policy unavailable' });
    }
    if (typeof egress.setBoundaryClassificationResolver === 'function') {
      egress.setBoundaryClassificationResolver(({ context, promptRun }) => classificationForEgress(context, promptRun));
    }
    return egress.wrapWebhookFetch(baseFetch);
  }

  function status() {
    return {
      schema: EXECUTION_BOUNDARY_FACADE_SCHEMA,
      enabled: active,
      flag: 'SHALL_V7_BOUNDARY_FACADE',
      policy: Boolean(policy),
      spending: Boolean(spending),
      egress: Boolean(egress),
      pendingClassifications: pendingClassification.size,
    };
  }

  return {
    isEnforced,
    status,
    resolvePromptClassification,
    resolveWorkItemClassification,
    classificationForEgress,
    admitPrompt,
    claimPrompt,
    authorizePromptDispatch,
    authorizePromptSideEffect,
    authorizeBootstrapSideEffect,
    releasePromptClaim,
    settlePrompt,
    authorizeDirectExecute,
    attemptRemote,
    wrapWebhookFetch,
  };
}
