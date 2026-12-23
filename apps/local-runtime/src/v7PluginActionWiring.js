// V7.1 P0-11 / SW-473 — app.js wiring for the plugin action boundary (F-01).
//
// `POST /api/v1/plugins/:id/action` calls this helper with the existing
// `v7BoundaryFacadeOn` value. Flag OFF is a transparent pass-through to the
// caller's existing post-gate effect closure: no classification, no gate, no
// egress call and no audit/state write happens here. Flag ON routes the same
// invocation through `executePluginActionBoundary` (w418):
//   * `authorize` is the existing `v7SinkGate(c, gateInput)` policy gate;
//   * `attemptRemote` is the existing facade `v7Boundary.attemptRemote(args, sink)`;
//   * `invoke` is the closure around the existing post-gate body.
// The composition helper owns the ONE final egress decision and calls invoke
// at most once. A denial is returned through the shared `v7SinkBlocked`.
//
// `hostMetadata` is an optional HOST-OWNED supplier `(pluginId, actionId) =>
// metadata | undefined` (createApp option `pluginActionHostMetadata`). Request
// params and plugin manifests are never consulted for classification metadata.

import { executePluginActionBoundary } from './pluginActionBoundary.js';

/**
 * Run ONE plugin action route invocation, flag-aware.
 *
 * @param {object} input
 * @param {boolean} input.enabled  existing `v7BoundaryFacadeOn`
 * @param {object} input.c         Hono context (passed to the gate/denial)
 * @param {string} input.pluginId
 * @param {string} input.actionId
 * @param {object} [input.params]  exact parsed request params
 * @param {Function|null} [input.hostMetadata] host-owned metadata supplier
 * @param {Function} input.v7SinkGate
 * @param {object|null} input.v7Boundary
 * @param {Function} input.v7SinkBlocked
 * @param {() => Promise<*>|*} input.invoke closure around the existing body
 * @returns {Promise<*>} the existing Response object
 */
export async function runV7PluginActionWiring({
  enabled, c, pluginId, actionId, params, hostMetadata = null,
  v7SinkGate, v7Boundary, v7SinkBlocked, invoke,
}) {
  if (enabled !== true) return invoke();
  const metadata = typeof hostMetadata === 'function' ? hostMetadata(pluginId, actionId) : undefined;
  const outcome = await executePluginActionBoundary({
    pluginId,
    actionId,
    params: params ?? {},
    ...(metadata === undefined ? {} : { metadata }),
    authorize: (gateInput) => v7SinkGate(c, gateInput),
    attemptRemote: (args, sink) => v7Boundary.attemptRemote(args, sink),
    invoke,
  });
  if (outcome.allowed !== true) return v7SinkBlocked(c, outcome.denial);
  return outcome.result;
}
