// W876 G1 — shared SYNTHETIC fixture for existing app-level tests that exercise
// the ALLOWED local-model path now that app.js runs the W873 local-AI runtime
// admission gate in governed mode by default.
//
// This is test-only fixture data: a synthetic trusted qualification envelope for
// the exact model identifiers a test seeds, plus a synthetic healthy device
// telemetry snapshot. It is NOT product evidence, NOT persisted anywhere, and
// never used by production code. Tests that are about other gates (global
// swarm, crash recovery, ...) should instead pass `localAIAdmissionMode: 'off'`
// explicitly as their compat opt-out.

export const W876_TEST_GIB = 1024 ** 3;
export const W876_TEST_ALL_TASK_CLASSES = Object.freeze([
  'repo_summary', 'docs_prep', 'review_prep', 'structured_extraction', 'codegen', 'tool_driving',
]);
export const W876_TEST_ALL_TIERS = Object.freeze(['low', 'standard', 'high']);

/** Synthetic trusted qualification envelope for the given exact model ids. */
export function syntheticLocalAIQualityEvidence(modelIds, options = {}) {
  const {
    digest = 'c'.repeat(64),
    weightsBytes = 5 * W876_TEST_GIB,
    contextTokensPerSlot = 4096,
    taskClasses = W876_TEST_ALL_TASK_CLASSES,
    tiers = W876_TEST_ALL_TIERS,
  } = options;
  return {
    schema: 'shall.localAIQualityEvidence.v1',
    trusted: true,
    issuer: 'w876-test-fixture',
    models: modelIds.map((id) => ({
      id, digest, weightsBytes, contextTokensPerSlot,
      qualifiedTaskClasses: [...taskClasses],
      qualifiedQualityTiers: [...tiers],
    })),
  };
}

/** Synthetic healthy device-a telemetry snapshot; observedAt from the injected clock. */
export function syntheticLocalAITelemetry({ now }) {
  return {
    id: 'device-a', architecture: 'arm64', totalMemoryBytes: 64 * W876_TEST_GIB, availableMemoryBytes: 24 * W876_TEST_GIB,
    cpuCount: 18, loadAverage1m: 0.5, thermal: 'nominal', power: { onAc: true, source: 'ac' },
    kiorly: { active: false, priority: 'normal', loadPerCore: 0.1 },
    observedAt: typeof now === 'number' && Number.isFinite(now) ? now : Date.now(),
  };
}

/** Spread into createApp({...}) in tests that exercise the allowed local path. */
export function localAIAdmissionTestOptions(modelIds, options = {}) {
  return {
    localAIQualityEvidence: syntheticLocalAIQualityEvidence(modelIds, options),
    localAITelemetry: options.telemetry ?? syntheticLocalAITelemetry,
  };
}
