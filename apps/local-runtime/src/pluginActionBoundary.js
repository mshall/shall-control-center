// V7.1 P0-11 / SW-418 — runtime composition helper for plugin actions.
//
// `classifyPluginAction` (packages/shall-product/src/pluginEgressClassification.js)
// is pure and deliberately unwired. This module is the additive runtime half an
// app.js owner can call from inside the existing `if (v7BoundaryFacadeOn)`
// branch: it classifies ONE exact action invocation, drives the injected
// v7SinkGate-like final side-effect authorization, performs at most ONE final
// `attemptRemote` egress decision for a remote action, and only then invokes
// the injected effect exactly once.
//
// FAIL-CLOSED CONTRACT
//   * unknown classification (or a classifier failure) denies BEFORE the gate
//     and BEFORE invoke; no policy approval is consumed and no egress entry is
//     written;
//   * every failure before a positive decision (bad gate result, thrown gate,
//     thrown/denied/missing final egress, malformed result, missing dependency)
//     denies WITHOUT invoking the effect;
//   * `authorize` is the existing v7SinkGate-like final side-effect gate. The
//     helper explicitly passes `remote: false` (a remote destination still
//     reaches the policy gate) because THIS helper owns the one final egress
//     call. A v7SinkGate call with `remote: true` would call
//     boundary.attemptRemote itself; that is refused here so the final egress
//     decision can never run twice for one helper call;
//   * `attemptRemote` is called once for remote actions only, with
//     `classification.egress.content` (the classifier's redacted canonical
//     operation descriptor), the exact origin-derived destination and channel
//     `tool_call`. Only `allowed === true` proceeds to invoke;
//   * no unredacted request params are copied into the gate input, denial or
//     egress content. Gate details carry the classifier's secret-redacted
//     digests and origin only; egress content is the classifier's canonical
//     redacted operation descriptor; `pluginEgress.redactedParams` is
//     available on the returned classification descriptor but should not be
//     sent to a client;
//   * the operation key / boundary operation id are deterministic: the same
//     action and redacted arguments produce the same operation id, so an exact
//     approval binds the same invocation. This is not a cross-call execution
//     de-duplicator (see the workstream doc "Limits").
//
// OFF FLAG: this module has no enabled switch and performs no classification
// unless it is called. The app.js owner MUST keep the call inside the existing
// `if (v7BoundaryFacadeOn)` branch. With the facade OFF the legacy route path is
// unchanged. Calling the helper with missing dependencies fails closed (deny),
// never through to the effect.
//
// No network, database, filesystem, timer, randomness, clock or global state is
// read here. `authorize`, `attemptRemote` and `invoke` are injected and are the
// only code paths with side effects.

import { classifyPluginAction } from '../../../packages/shall-product/src/pluginEgressClassification.js';

export const PLUGIN_ACTION_BOUNDARY_SCHEMA = 'shall.pluginActionBoundary.v1';

/** The existing v7SinkGate kind for POST /api/v1/plugins/:id/action. */
export const PLUGIN_ACTION_BOUNDARY_KIND = 'plugin_action';
export const PLUGIN_ACTION_BOUNDARY_ROUTE = 'POST /api/v1/plugins/:id/action';

/** Existing execution-policy content classification used by this route. */
export const PLUGIN_ACTION_POLICY_CLASSIFICATION = 'confidential';

/** Existing outbound channel for a plugin action's remote request. */
export const PLUGIN_ACTION_EGRESS_CHANNEL = 'tool_call';
export const PLUGIN_ACTION_EGRESS_SOURCE_KIND = 'telemetry';
export const PLUGIN_ACTION_EGRESS_SOURCE_TYPE = 'system';

export const PLUGIN_ACTION_BOUNDARY_CODES = Object.freeze({
  ALLOWED: 'plugin_action_boundary/allowed',
  CLASSIFICATION_FAILED: 'plugin_action_boundary/classification_failed',
  CLASSIFICATION_INVALID: 'plugin_action_boundary/classification_invalid',
  EGRESS_UNKNOWN: 'plugin_action_boundary/egress_unknown',
  AUTHORIZE_UNAVAILABLE: 'plugin_action_boundary/authorize_unavailable',
  GATE_FAILED: 'plugin_action_boundary/gate_failed',
  GATE_DENIED: 'plugin_action_boundary/gate_denied',
  GATE_DESTINATION_MISMATCH: 'plugin_action_boundary/gate_destination_mismatch',
  GATE_EGRESS_UNEXPECTED: 'plugin_action_boundary/gate_egress_unexpected',
  GATE_OPERATION_MISSING: 'plugin_action_boundary/gate_operation_missing',
  EGRESS_UNAVAILABLE: 'plugin_action_boundary/egress_unavailable',
  EGRESS_FAILED: 'plugin_action_boundary/egress_failed',
  EGRESS_DENIED: 'plugin_action_boundary/egress_denied',
  INVOKE_UNAVAILABLE: 'plugin_action_boundary/invoke_unavailable',
});

const MESSAGES = Object.freeze({
  [PLUGIN_ACTION_BOUNDARY_CODES.CLASSIFICATION_FAILED]:
    'the plugin action could not be classified; the action is blocked',
  [PLUGIN_ACTION_BOUNDARY_CODES.CLASSIFICATION_INVALID]:
    'the plugin action classification descriptor is invalid; the action is blocked',
  [PLUGIN_ACTION_BOUNDARY_CODES.EGRESS_UNKNOWN]:
    'the plugin action egress classification is unknown; the action is quarantined',
  [PLUGIN_ACTION_BOUNDARY_CODES.AUTHORIZE_UNAVAILABLE]:
    'the execution-boundary gate is unavailable; the action is blocked',
  [PLUGIN_ACTION_BOUNDARY_CODES.GATE_FAILED]:
    'the execution-boundary gate failed; the action is blocked',
  [PLUGIN_ACTION_BOUNDARY_CODES.GATE_DENIED]:
    'the execution-boundary gate denied the action',
  [PLUGIN_ACTION_BOUNDARY_CODES.GATE_DESTINATION_MISMATCH]:
    'the execution-boundary gate returned a different destination than requested; the action is blocked',
  [PLUGIN_ACTION_BOUNDARY_CODES.GATE_EGRESS_UNEXPECTED]:
    'the execution-boundary gate already attempted final egress; refusing to run the final egress twice',
  [PLUGIN_ACTION_BOUNDARY_CODES.GATE_OPERATION_MISSING]:
    'the execution-boundary gate returned no operation id; final egress cannot be bound',
  [PLUGIN_ACTION_BOUNDARY_CODES.EGRESS_UNAVAILABLE]:
    'the final egress gate is unavailable; the action is blocked',
  [PLUGIN_ACTION_BOUNDARY_CODES.EGRESS_FAILED]:
    'the final egress gate failed; the action is blocked',
  [PLUGIN_ACTION_BOUNDARY_CODES.EGRESS_DENIED]:
    'the final egress gate denied the remote action',
  [PLUGIN_ACTION_BOUNDARY_CODES.INVOKE_UNAVAILABLE]:
    'the plugin action effect is unavailable; the action is blocked',
});

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const noopSink = async () => null;

function errorCodeOf(error) {
  return error && typeof error.code === 'string' && error.code ? error.code : null;
}

function reasonList(reasons, fallbackCode, fallbackMessage) {
  if (Array.isArray(reasons)) {
    const out = [];
    for (const entry of reasons.slice(0, 10)) {
      if (!isRecord(entry) || typeof entry.code !== 'string' || !entry.code) continue;
      out.push({
        code: entry.code,
        message: typeof entry.message === 'string' ? entry.message.slice(0, 500) : '',
      });
    }
    if (out.length > 0) return out;
  }
  return [{ code: fallbackCode, message: fallbackMessage }];
}

/**
 * Validate the trusted classifier's descriptor before any side effect. The
 * pure classifier currently guarantees all of this; the check keeps the
 * runtime helper fail-closed if that module ever changes shape.
 */
function classificationProblem(classification) {
  if (classification.classification === 'local') {
    if (classification.effect !== 'read_only' && classification.effect !== 'local_mutation') {
      return 'local_effect_invalid';
    }
    if (!isRecord(classification.destination) || classification.destination.locality !== 'local') {
      return 'local_destination_invalid';
    }
    if (classification.egress !== null) return 'local_egress_present';
    if (classification.requiresPolicySideEffect !== (classification.effect === 'local_mutation')) {
      return 'local_side_effect_flag_invalid';
    }
    return null;
  }
  if (classification.classification === 'remote') {
    if (classification.effect !== 'network' || classification.requiresPolicySideEffect !== true) {
      return 'remote_effect_invalid';
    }
    if (!isRecord(classification.destination) || classification.destination.locality !== 'remote') {
      return 'remote_destination_invalid';
    }
    if (!isRecord(classification.egress) || classification.egress.required !== true) {
      return 'remote_egress_missing';
    }
    if (classification.egress.destination !== classification.destination) {
      return 'remote_egress_destination_mismatch';
    }
    if (classification.egress.channel !== PLUGIN_ACTION_EGRESS_CHANNEL) {
      return 'remote_egress_channel_invalid';
    }
    if (typeof classification.egress.content !== 'string' || classification.egress.content.length === 0) {
      return 'remote_egress_content_missing';
    }
    if (typeof classification.operationId !== 'string' || !classification.operationId
      || classification.egress.operationId !== classification.operationId) {
      return 'remote_operation_mismatch';
    }
    if (typeof classification.origin !== 'string' || !classification.origin) {
      return 'remote_origin_missing';
    }
    return null;
  }
  return 'unsupported_classification';
}

/**
 * Build the v7SinkGate-compatible input from the classifier descriptor.
 * Details are content-free: ids, booleans and secret-redacted digests/origin
 * only. `requiresPolicySideEffect` records the classifier's flag for gate
 * wrappers that consume it; the existing boundarySinks.gate is itself the
 * final side-effect gate (authorizePromptSideEffect) for every branch.
 */
function buildGateInput(classification) {
  const remote = classification.classification === 'remote';
  const pluginEgress = {
    schema: classification.schema,
    classification: classification.classification,
    effect: classification.effect,
    code: classification.code,
    origin: classification.origin,
    destinationDigest: classification.destinationDigest,
    operationDigest: classification.operationDigest,
    requiresPolicySideEffect: classification.requiresPolicySideEffect,
  };
  return {
    kind: PLUGIN_ACTION_BOUNDARY_KIND,
    operationKey: classification.operationId,
    classification: PLUGIN_ACTION_POLICY_CLASSIFICATION,
    destination: classification.destination,
    // The helper owns the single final egress call below. Never set this true:
    // v7SinkGate would call boundary.attemptRemote itself as well.
    remote: false,
    requiresPolicySideEffect: classification.requiresPolicySideEffect,
    effect: classification.effect,
    ...(remote ? {
      channel: PLUGIN_ACTION_EGRESS_CHANNEL,
      sourceKind: PLUGIN_ACTION_EGRESS_SOURCE_KIND,
      sourceType: PLUGIN_ACTION_EGRESS_SOURCE_TYPE,
    } : {}),
    details: {
      version: 2,
      route: PLUGIN_ACTION_BOUNDARY_ROUTE,
      pluginId: classification.pluginId,
      actionId: classification.actionId,
      pluginEgress,
    },
  };
}

function destinationConflict(gate, destination) {
  if (gate.destination === undefined || gate.destination === null) return false;
  if (!isRecord(gate.destination)) return true;
  return gate.destination.id !== destination.id || gate.destination.locality !== destination.locality;
}

/** Whitelisted, content-free view of the final egress result. */
function summarizeEgress(outbound, destination) {
  const decision = isRecord(outbound?.decision) ? outbound.decision : null;
  const code = typeof outbound?.code === 'string' && outbound.code
    ? outbound.code
    : (typeof decision?.code === 'string' && decision.code ? decision.code : null);
  return {
    allowed: outbound?.allowed === true,
    enforced: outbound?.enforced === true,
    code,
    decision: typeof decision?.decision === 'string' ? decision.decision : null,
    operationDigest: typeof decision?.operationDigest === 'string' ? decision.operationDigest : null,
    classification: typeof decision?.classification === 'string' ? decision.classification : null,
    destination,
    channel: PLUGIN_ACTION_EGRESS_CHANNEL,
    entrySeq: typeof outbound?.entry?.seq === 'number' || typeof outbound?.entry?.seq === 'string'
      ? outbound.entry.seq : null,
  };
}

/** Gate-shaped denial: safe to pass to boundarySinkBlockedResponse/v7SinkBlocked. */
function buildDenial({ classification = null, gate = null, egress = null, decision = 'deny', code, reasons }) {
  if (isRecord(gate)) {
    return {
      ...gate,
      allowed: false,
      decision,
      code,
      reasons,
      // Only the helper's own final-egress summary is exposed here. If a gate
      // returned one (the helper refuses to continue in that case), the raw
      // gate decision stays available on outcome.gate for diagnosis.
      egress: egress ?? null,
      httpStatus: 403,
    };
  }
  return {
    schema: PLUGIN_ACTION_BOUNDARY_SCHEMA,
    kind: PLUGIN_ACTION_BOUNDARY_KIND,
    scope: null,
    decision,
    allowed: false,
    code,
    boundary: 'plugin_action',
    operationId: classification?.operationId ?? null,
    operationRevision: 1,
    operationDigest: classification?.operationDigest ?? null,
    action: 'execute',
    category: 'execute',
    // This is the existing execution-policy content view, not the egress
    // classification (which may be unknown/quarantined here).
    classification: PLUGIN_ACTION_POLICY_CLASSIFICATION,
    destination: classification?.destination ?? null,
    cost: { basis: 'included', amountMinor: 0, ceilingMinor: null },
    claims: null,
    reasons,
    obligations: [],
    operation: null,
    egress: egress ?? null,
    httpStatus: 403,
  };
}

function deniedOutcome({ classification = null, gate = null, egress = null, decision = 'deny', stage, code, reasons, errorCode = null, invalidReason = null }) {
  const fallbackMessage = MESSAGES[code] ?? 'the plugin action boundary denied the action';
  const finalReasons = reasonList(reasons, code, fallbackMessage);
  const denial = buildDenial({ classification, gate, egress, decision, code, reasons: finalReasons });
  return {
    schema: PLUGIN_ACTION_BOUNDARY_SCHEMA,
    allowed: false,
    decision,
    stage,
    code,
    httpStatus: 403,
    pluginEgress: classification,
    operationId: classification?.operationId ?? null,
    operationDigest: classification?.operationDigest ?? null,
    destination: classification?.destination ?? null,
    boundaryOperationId: isRecord(gate) && typeof gate.operationId === 'string' && gate.operationId
      ? gate.operationId : null,
    redactedParams: classification?.redactedParams ?? null,
    gate: isRecord(gate) ? gate : null,
    egress: egress ?? null,
    invoked: false,
    denial,
    ...(errorCode ? { errorCode } : {}),
    ...(invalidReason ? { classificationProblem: invalidReason } : {}),
  };
}

function allowedOutcome({ classification, gate, egress, result }) {
  return {
    schema: PLUGIN_ACTION_BOUNDARY_SCHEMA,
    allowed: true,
    decision: 'allow',
    stage: 'complete',
    code: PLUGIN_ACTION_BOUNDARY_CODES.ALLOWED,
    httpStatus: 200,
    pluginEgress: classification,
    operationId: classification.operationId,
    operationDigest: classification.operationDigest,
    destination: classification.destination,
    boundaryOperationId: typeof gate.operationId === 'string' && gate.operationId ? gate.operationId : null,
    redactedParams: classification.redactedParams,
    gate,
    egress: egress ?? null,
    invoked: true,
    result,
    denial: null,
  };
}

/**
 * Classify, gate, (for remote only) run the one final egress decision, then
 * invoke the injected effect exactly once.
 *
 * @param {object} input
 * @param {string} input.pluginId  catalog / adapter slug
 * @param {string} input.actionId  adapter action id
 * @param {object} [input.params]  the EXACT arguments passed to the adapter
 * @param {object} [input.metadata] optional HOST-OWNED validated catalog metadata
 *                                 (never from a request body or plugin output)
 * @param {(gateInput: object) => Promise<object>|object} input.authorize
 *        v7SinkGate-like final side-effect gate. It receives the gate input
 *        with `remote:false`; it must NOT itself run the final egress (the
 *        helper does that with attemptRemote below).
 * @param {(args: object, sink: Function) => Promise<object>|object} [input.attemptRemote]
 *        boundary.attemptRemote-compatible final egress gate. Required for a
 *        remote classification (an unavailable egress gate denies before gate).
 * @param {() => Promise<*>|*} input.invoke
 *        the plugin adapter effect; called at most once, only after all gates
 *        allowed. Exceptions are not swallowed (the route's existing try/catch
 *        keeps handling them).
 *
 * @returns {Promise<object>} a `shall.pluginActionBoundary.v1` outcome:
 *   { schema, allowed, decision, stage, code, httpStatus, pluginEgress,
 *     operationId, operationDigest, destination, boundaryOperationId,
 *     redactedParams, gate, egress, invoked, result?, denial }
 *   `denial` is a gate-shaped denied decision suitable for the existing
 *   `v7SinkBlocked(c, outcome.denial)` helper; it never contains raw params.
 *   The full outcome carries the classification descriptor and redacted args
 *   and must not be serialized to an HTTP response.
 */
export async function executePluginActionBoundary(input) {
  if (!isRecord(input)) {
    return deniedOutcome({
      stage: 'classification',
      code: PLUGIN_ACTION_BOUNDARY_CODES.CLASSIFICATION_FAILED,
      errorCode: 'plugin_action_boundary/invalid_call',
    });
  }

  const { pluginId, actionId, params, metadata, authorize, attemptRemote, invoke } = input;
  const classifyInput = {
    pluginId,
    actionId,
    params: params === undefined ? {} : params,
  };
  if (metadata !== undefined) classifyInput.metadata = metadata;

  let classification;
  try {
    classification = classifyPluginAction(classifyInput);
  } catch (error) {
    return deniedOutcome({
      stage: 'classification',
      code: PLUGIN_ACTION_BOUNDARY_CODES.CLASSIFICATION_FAILED,
      errorCode: errorCodeOf(error),
    });
  }

  // Unknown / quarantined: deny BEFORE the policy gate and BEFORE invoke. No
  // gate approval is consumed and no egress ledger entry is written.
  if (!isRecord(classification)
    || (classification.classification !== 'local' && classification.classification !== 'remote')) {
    return deniedOutcome({
      classification: isRecord(classification) ? classification : null,
      stage: 'classification',
      code: PLUGIN_ACTION_BOUNDARY_CODES.EGRESS_UNKNOWN,
    });
  }

  const problem = classificationProblem(classification);
  if (problem) {
    return deniedOutcome({
      classification,
      stage: 'classification',
      code: PLUGIN_ACTION_BOUNDARY_CODES.CLASSIFICATION_INVALID,
      errorCode: problem,
      invalidReason: problem,
    });
  }

  const remote = classification.classification === 'remote';

  // Dependency availability is checked before the gate so a wiring mistake
  // cannot consume an execution-policy approval for an effect that cannot run.
  if (typeof authorize !== 'function') {
    return deniedOutcome({
      classification,
      stage: 'gate',
      code: PLUGIN_ACTION_BOUNDARY_CODES.AUTHORIZE_UNAVAILABLE,
    });
  }
  if (typeof invoke !== 'function') {
    return deniedOutcome({
      classification,
      stage: 'invoke',
      code: PLUGIN_ACTION_BOUNDARY_CODES.INVOKE_UNAVAILABLE,
    });
  }
  if (remote && typeof attemptRemote !== 'function') {
    return deniedOutcome({
      classification,
      stage: 'egress',
      code: PLUGIN_ACTION_BOUNDARY_CODES.EGRESS_UNAVAILABLE,
    });
  }

  const gateInput = buildGateInput(classification);

  let gate;
  try {
    gate = await authorize(gateInput);
  } catch (error) {
    return deniedOutcome({
      classification,
      stage: 'gate',
      code: PLUGIN_ACTION_BOUNDARY_CODES.GATE_FAILED,
      errorCode: errorCodeOf(error),
    });
  }

  if (!isRecord(gate)) {
    return deniedOutcome({
      classification,
      stage: 'gate',
      code: PLUGIN_ACTION_BOUNDARY_CODES.GATE_FAILED,
    });
  }
  if (gate.allowed !== true) {
    const decision = gate.decision === 'requires_approval' ? 'requires_approval' : 'deny';
    const code = typeof gate.code === 'string' && gate.code
      ? gate.code
      : PLUGIN_ACTION_BOUNDARY_CODES.GATE_DENIED;
    return deniedOutcome({
      classification,
      gate,
      decision,
      stage: 'gate',
      code,
      reasons: gate.reasons,
    });
  }

  if (destinationConflict(gate, classification.destination)) {
    return deniedOutcome({
      classification,
      gate,
      stage: 'gate',
      code: PLUGIN_ACTION_BOUNDARY_CODES.GATE_DESTINATION_MISMATCH,
    });
  }

  let egressSummary = null;

  if (remote) {
    // v7SinkGate with `remote:true` calls boundary.attemptRemote itself. The
    // helper never sets that flag; seeing its egress summary here means the
    // injected gate did not follow the contract, so refuse to call the final
    // egress a second time (fail closed, error on the side of no effect).
    if (gate.egress !== undefined && gate.egress !== null) {
      return deniedOutcome({
        classification,
        gate,
        stage: 'gate',
        code: PLUGIN_ACTION_BOUNDARY_CODES.GATE_EGRESS_UNEXPECTED,
      });
    }

    const boundaryOperationId = typeof gate.operationId === 'string' && gate.operationId
      ? gate.operationId : null;
    if (!boundaryOperationId) {
      return deniedOutcome({
        classification,
        gate,
        stage: 'gate',
        code: PLUGIN_ACTION_BOUNDARY_CODES.GATE_OPERATION_MISSING,
      });
    }

    let outbound;
    try {
      outbound = await attemptRemote({
        operationId: boundaryOperationId,
        content: classification.egress.content,
        destination: classification.destination,
        channel: PLUGIN_ACTION_EGRESS_CHANNEL,
        sourceId: null,
        sourceKind: PLUGIN_ACTION_EGRESS_SOURCE_KIND,
        sourceType: PLUGIN_ACTION_EGRESS_SOURCE_TYPE,
      }, noopSink);
    } catch (error) {
      return deniedOutcome({
        classification,
        gate,
        stage: 'egress',
        code: PLUGIN_ACTION_BOUNDARY_CODES.EGRESS_FAILED,
        errorCode: errorCodeOf(error),
      });
    }

    egressSummary = summarizeEgress(outbound, classification.destination);
    if (!isRecord(outbound) || outbound.allowed !== true) {
      const code = egressSummary.code ?? PLUGIN_ACTION_BOUNDARY_CODES.EGRESS_DENIED;
      const message = isRecord(outbound) && typeof outbound.error === 'string' && outbound.error
        ? outbound.error.slice(0, 500)
        : MESSAGES[PLUGIN_ACTION_BOUNDARY_CODES.EGRESS_DENIED];
      return deniedOutcome({
        classification,
        gate,
        egress: egressSummary,
        stage: 'egress',
        code,
        reasons: [{ code, message }],
      });
    }
  }

  // All boundary decisions allowed. Invoke the injected effect exactly once;
  // an exception from the effect itself is intentionally propagated.
  const result = await invoke();
  return allowedOutcome({ classification, gate, egress: egressSummary, result });
}
