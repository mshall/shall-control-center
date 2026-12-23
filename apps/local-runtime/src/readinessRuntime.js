// V7.1 P0-07 — Execution Readiness runtime adapter.
//
// The pure evaluator (packages/shall-product/src/executionReadiness.js) owns
// every status/remedy/overall decision. This module owns only the runtime
// concerns: calling it with the caller's clock, wrapping each fresh evaluation
// with the P0-07 view fields (freshness, provenance, collection errors), and
// keeping the previous snapshot so POST /api/v1/v7/readiness/recheck can return
// the pure recheck diff.
//
// The adapter itself never reads the machine clock, filesystem, network or
// environment. app.js passes a `collect` callback that reads the REAL runtime
// state (effective createApp/env options, hardware report, auth session,
// scheduler/compute/spending leases, permissions, emergency service, backups).
// Any source that is missing or throws stays absent so the pure evaluator marks
// that check Unknown/Blocked — never Enabled.

import {
  evaluateExecutionReadiness,
  recheckExecutionReadiness,
  executionReadinessNeedsRecheck,
  READINESS_FLAG_IDS,
} from '../../../packages/shall-product/src/executionReadiness.js';

export const V7_READINESS_VIEW_SCHEMA = 'shall.v7ExecutionReadiness.view.v1';
export const V7_READINESS_ADAPTER_SCHEMA = 'shall.v7ExecutionReadiness.runtime.v1';

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const clone = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));

/** Convert a clock value (number, Date or zone-qualified ISO string) to epoch ms. */
export function readinessClockMs(value) {
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.getTime() : null;
  if (typeof value === 'number') return Number.isFinite(value) ? Math.trunc(value) : null;
  if (typeof value === 'string') {
    // Match the pure evaluator: only zone-qualified strings are accepted, so a
    // zone-less value can never depend on the host timezone.
    if (!/(?:Z|[+-]\d{2}:\d{2})$/i.test(value)) return null;
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

/**
 * Build the evaluator's effectiveConfig snapshot + the user-facing provenance
 * list from flags captured by the running app. `flags[i]` is
 * `{ id, value, source, envVar?, option?, detail?, flagValue?, note? }`.
 *
 * Only READINESS_FLAG_IDS are accepted. `value` must be a boolean; anything
 * else is deliberately left out so the evaluator reports it Unknown instead
 * of a guessed/disabled value. Each entry gets the SAME `observedAt` (the
 * moment this readiness read happened) while `capturedAt` on the provenance
 * says when the effective option value was captured at runtime boot.
 */
export function buildReadinessEffectiveConfig({ observedAt, capturedAt = null, flags } = {}) {
  if (typeof observedAt !== 'string' || !Number.isFinite(Date.parse(observedAt))) {
    throw new Error('buildReadinessEffectiveConfig requires a valid observedAt timestamp');
  }
  if (!Array.isArray(flags)) throw new Error('buildReadinessEffectiveConfig requires a flags array');
  const values = {};
  const provenance = [];
  const seen = new Set();
  for (const flag of flags) {
    if (!isRecord(flag) || typeof flag.id !== 'string' || !READINESS_FLAG_IDS.includes(flag.id)) continue;
    if (seen.has(flag.id)) throw new Error(`duplicate readiness flag ${flag.id}`);
    seen.add(flag.id);
    if (typeof flag.value !== 'boolean' || typeof flag.source !== 'string' || !flag.source) continue;
    // Optional per-flag prerequisites/evidence (SW-401): a flag can be on but
    // still not effective (e.g. budget gate with no configured limit). These
    // are plain data the pure evaluator reports verbatim; no decisions here.
    const valueEntry = { value: flag.value, source: flag.source, observedAt };
    if (Array.isArray(flag.blockers) && flag.blockers.length > 0) valueEntry.blockers = flag.blockers;
    if (isRecord(flag.evidence)) valueEntry.evidence = flag.evidence;
    values[flag.id] = valueEntry;
    provenance.push({
      id: flag.id,
      effectiveValue: flag.value,
      source: flag.source,
      detail: typeof flag.detail === 'string' ? flag.detail : null,
      envVar: typeof flag.envVar === 'string' ? flag.envVar : null,
      option: typeof flag.option === 'string' ? flag.option : null,
      flagValue: typeof flag.flagValue === 'boolean' ? flag.flagValue : flag.value,
      note: typeof flag.note === 'string' ? flag.note : null,
      observedAt,
      capturedAt,
    });
  }
  return {
    effectiveConfig: { observedAt, source: 'runtime', values },
    provenance,
  };
}

/**
 * In-memory readiness runtime for one createApp instance.
 *
 * `collect({ nowMs, nowIso, recheck, target, request })` must return:
 *   { effectiveConfig, observations, provenance?, sources?, collectionErrors? }
 * The callback is called synchronously on every read (no cached snapshot is
 * ever served as current). `recheck` only controls whether the response
 * includes the pure evaluator's diff against the previous snapshot.
 */
export function createExecutionReadinessRuntime({ now = Date.now, collect, policy = null } = {}) {
  if (typeof now !== 'function') throw new TypeError('createExecutionReadinessRuntime requires a now() clock');
  if (typeof collect !== 'function') throw new TypeError('createExecutionReadinessRuntime requires a collect() callback');
  const policyInput = isRecord(policy) ? policy : null;

  let previous = null;
  let checkNumber = 0;

  function check(options = {}) {
    const nowMs = readinessClockMs(now());
    if (nowMs === null) throw new Error('readiness clock must return a finite timestamp');
    const nowIso = new Date(nowMs).toISOString();
    const collected = collect({
      nowMs,
      nowIso,
      recheck: options.recheck === true,
      target: isRecord(options.target) ? options.target : null,
      request: isRecord(options.request) ? options.request : null,
    });
    const safe = isRecord(collected) ? collected : {};
    const input = {
      now: nowIso,
      effectiveConfig: safe.effectiveConfig ?? null,
      observations: isRecord(safe.observations) ? safe.observations : {},
      ...(policyInput ? { policy: policyInput } : {}),
    };

    let snapshot;
    let recheck = null;
    if (previous && options.recheck === true) {
      snapshot = recheckExecutionReadiness(previous, input);
      recheck = snapshot.recheck ?? null;
    } else {
      snapshot = evaluateExecutionReadiness(input);
    }
    // Evaluate the freshness against the same clock used for `now`; the pure
    // helper accepts a snapshot without a `recheck` block too.
    const needsRecheck = executionReadinessNeedsRecheck(snapshot, nowMs);
    previous = snapshot;
    checkNumber += 1;

    return {
      ...snapshot,
      viewSchema: V7_READINESS_VIEW_SCHEMA,
      adapterSchema: V7_READINESS_ADAPTER_SCHEMA,
      needsRecheck,
      recheck,
      checkNumber,
      provenance: Array.isArray(safe.provenance) ? clone(safe.provenance) : [],
      sources: Array.isArray(safe.sources) ? clone(safe.sources) : [],
      collectionErrors: Array.isArray(safe.collectionErrors) ? clone(safe.collectionErrors) : [],
    };
  }

  return {
    check,
    /** Last snapshot evaluated by this instance (or null). Used by tests/diagnostics only. */
    latest: () => previous,
    reset: () => { previous = null; checkNumber = 0; },
  };
}

/**
 * Pure helper: is a previously stored snapshot still usable at `now`?
 * Exposed so callers/tests do not re-implement the pure rule.
 */
export function readinessNeedsRecheck(snapshot, now = null) {
  return executionReadinessNeedsRecheck(snapshot, now);
}
