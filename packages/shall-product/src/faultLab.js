/**
 * V10 R05 / V7.1 P0-09 / E3 — pure deterministic controlled-failure
 * scenario catalog and runner model.
 *
 * This module plans and evaluates *injected observations and receipts* for
 * controlled-failure scenarios. It is a data-in / data-out core:
 *   - it never injects a fault, writes a file, opens a network socket,
 *     spawns a process, reads the wall clock or uses randomness;
 *   - the only import is `node:crypto` for SHA-256 digests;
 *   - every timestamp comes from an injected clock or from caller data;
 *   - inputs are never mutated and every returned plan/report is deep-frozen;
 *   - reports are deterministic: the same plan, evidence and injected clock
 *     produce byte-identical canonical JSON and the same SHA-256 digest;
 *   - evidence is machine-checked against the predeclared invariant facts, so
 *     a caller cannot turn a violated invariant into "pass" by claiming it;
 *   - every critical criterion requires a negative control: a deliberately
 *     broken fixture whose facts MUST fail the invariant. A missing negative
 *     control, or one that passes, blocks the criterion.
 *
 * It is deliberately NOT runtime wiring: there is no route, UI, scheduler,
 * persistence, provider or OS integration. Scenarios run in caller-owned
 * disposable fixtures; this file only plans them and evaluates what the caller
 * recorded.
 *
 * Directive anchors:
 *   docs/implementation/V7_1_AUTHORITATIVE_CROSSWALK.md §16 R05
 *   docs/implementation/V7_1_AUTHORITATIVE_CROSSWALK.md P0-09 / V7-E3-03
 *   docs/implementation/V7_1_TO_V8_REQUIREMENTS_REGISTER.md P0-09
 *   packages/shall-product/src/evidenceGate.js (evidence record conventions)
 *   packages/shall-product/src/stopControl.js (emergency stop / in-flight model)
 *
 * Usage sketch:
 *   const plan = predeclareFaultLabPlan({}, { now: T0 });
 *   const runner = createFaultLabRunner({ plan, clock: () => T1 });
 *   runner.recordObservation({
 *     scenarioId: 'duplicate_events', criterionId: 'dedupe',
 *     outcome: 'pass', evidenceRef: 'receipt:dup-1', fixtureId: 'disposable-1',
 *     facts: { receivedEvents: 3, uniqueEvents: 1, dedupedEvents: 2, duplicateEffects: 0 },
 *   });
 *   runner.recordNegativeControl({
 *     scenarioId: 'duplicate_events', criterionId: 'dedupe',
 *     outcome: 'fail', evidenceRef: 'receipt:dup-neg-1', fixtureId: 'disposable-broken-1',
 *     deliberatelyBroken: true,
 *     facts: { receivedEvents: 3, uniqueEvents: 1, dedupedEvents: 2, duplicateEffects: 1 },
 *   });
 *   const report = runner.evaluate();
 */

import { createHash } from 'node:crypto';

export const FAULT_LAB_VERSION = 1;

export const FAULT_LAB_CATALOG_SCHEMA = 'shall.faultLab.catalog.v1';
export const FAULT_LAB_PLAN_SCHEMA = 'shall.faultLab.plan.v1';
export const FAULT_LAB_REPORT_SCHEMA = 'shall.faultLab.report.v1';
export const FAULT_LAB_SNAPSHOT_SCHEMA = 'shall.faultLab.snapshot.v1';

export const FAULT_LAB_SCENARIO_IDS = Object.freeze([
  'process_loss_during_write',
  'network_interruption',
  'disk_pressure',
  'worker_timeout',
  'model_exhaustion',
  'duplicate_events',
  'stalled_tool',
  'partial_backup',
  'concurrent_pause_cancel_steer_send_now',
]);

export const FAULT_LAB_INVARIANT_IDS = Object.freeze([
  'safe_checkpoint',
  'no_silent_loss',
  'idempotency',
  'no_duplicate_side_effect',
  'bounded_retry_backoff',
  'conflict_reporting',
  'dedupe',
  'emergency_stop_blocks_new_work',
  'in_flight_unrecoverable_reported',
]);

export const FAULT_LAB_OUTCOMES = Object.freeze(['pass', 'fail']);
export const FAULT_LAB_VERDICTS = Object.freeze(['pass', 'fail']);
export const FAULT_LAB_CRITERION_STATUSES = Object.freeze([
  'passed',
  'failed',
  'missing',
  'blocked',
]);
export const FAULT_LAB_SCENARIO_STATUSES = Object.freeze(['pass', 'fail', 'blocked']);
export const FAULT_LAB_NEGATIVE_CONTROL_STATUSES = Object.freeze([
  'detected',
  'missed',
  'missing',
  'not_required',
]);

/**
 * What this module is not allowed to do. Exposed so callers (and tests) can
 * assert the boundary instead of inferring it from prose.
 */
export const FAULT_LAB_CAPABILITIES = Object.freeze({
  schema: 'shall.faultLab.capabilities.v1',
  injectsFaults: false,
  writesFilesystem: false,
  usesNetwork: false,
  spawnsProcesses: false,
  readsWallClock: false,
  usesRandomness: false,
  executesTools: false,
  runtimeWired: false,
  persistence: false,
  evaluatesInjectedEvidenceOnly: true,
});

export class FaultLabError extends Error {
  constructor(code, message, details = null) {
    super(message);
    this.name = 'FaultLabError';
    this.code = code;
    this.details = details === null ? null : deepFreeze(cloneJson(details, 'details'));
  }
}

function fail(code, message, details = null) {
  throw new FaultLabError(code, message, details);
}

/* ------------------------------------------------------------------ */
/* Pure helpers                                                        */
/* ------------------------------------------------------------------ */

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function compareStrings(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function deepFreeze(value) {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
}

function cloneJson(value, label = 'value', seen = new WeakSet()) {
  if (value === null) return null;
  const type = typeof value;
  if (type === 'string' || type === 'boolean') return value;
  if (type === 'number') {
    if (!Number.isFinite(value)) {
      fail('faultLab/invalid-json', `${label} contains a non-finite number.`);
    }
    return value;
  }
  if (type !== 'object') {
    fail('faultLab/invalid-json', `${label} must be JSON-representable, got ${type}.`);
  }
  if (seen.has(value)) {
    fail('faultLab/invalid-json', `${label} contains a circular reference.`);
  }
  seen.add(value);
  let out;
  if (Array.isArray(value)) {
    out = value.map((item, index) => cloneJson(item, `${label}[${index}]`, seen));
  } else {
    if (!isPlainObject(value)) {
      fail('faultLab/invalid-json', `${label} must be a plain object or array.`);
    }
    out = {};
    for (const key of Object.keys(value)) {
      const child = value[key];
      if (child === undefined) continue;
      out[key] = cloneJson(child, `${label}.${key}`, seen);
    }
  }
  seen.delete(value);
  return out;
}

/**
 * Deterministic canonical JSON: object keys sorted by UTF-16 code unit,
 * arrays preserved, only JSON-representable data accepted.
 */
export function canonicalJson(value, seen = new WeakSet()) {
  if (value === null) return 'null';
  const type = typeof value;
  if (type === 'string') return JSON.stringify(value);
  if (type === 'number') {
    if (!Number.isFinite(value)) {
      fail('faultLab/invalid-json', 'Canonical JSON does not accept non-finite numbers.');
    }
    return JSON.stringify(value);
  }
  if (type === 'boolean') return value ? 'true' : 'false';
  if (type !== 'object') {
    fail('faultLab/invalid-json', `Canonical JSON cannot encode a value of type ${type}.`);
  }
  if (seen.has(value)) {
    fail('faultLab/invalid-json', 'Canonical JSON cannot encode a circular structure.');
  }
  seen.add(value);
  let text;
  if (Array.isArray(value)) {
    text = `[${value.map((item) => canonicalJson(item, seen)).join(',')}]`;
  } else {
    if (!isPlainObject(value)) {
      fail('faultLab/invalid-json', 'Canonical JSON only accepts plain objects and arrays.');
    }
    const keys = Object.keys(value).sort(compareStrings);
    text = `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key], seen)}`).join(',')}}`;
  }
  seen.delete(value);
  return text;
}

function sha256Text(text) {
  return `sha256:${createHash('sha256').update(text).digest('hex')}`;
}

function resolveNow(options) {
  if (options === undefined) options = {};
  if (!isPlainObject(options)) fail('faultLab/invalid-options', 'options must be a plain object.');
  assertAllowedKeys(options, ['now', 'clock'], 'options');
  if (options.now !== undefined) return normalizeTime(options.now, 'options.now');
  if (typeof options.clock === 'function') {
    let value;
    try {
      value = options.clock();
    } catch (error) {
      fail('faultLab/invalid-clock', `options.clock() threw: ${error && error.message ? error.message : String(error)}`);
    }
    return normalizeTime(value, 'options.clock()');
  }
  fail(
    'faultLab/clock-required',
    'An injected clock is required: pass options.now or options.clock. This module never reads the wall clock.',
  );
}

function normalizeTime(value, label) {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      fail('faultLab/invalid-time', `${label} must be a finite epoch-millisecond number, ISO timestamp or Date.`);
    }
    return value;
  }
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    if (!Number.isFinite(parsed)) {
      fail('faultLab/invalid-time', `${label} is not a parseable timestamp: "${value}".`);
    }
    return parsed;
  }
  if (value instanceof Date) {
    const ms = value.getTime();
    if (!Number.isFinite(ms)) fail('faultLab/invalid-time', `${label} is an invalid Date.`);
    return ms;
  }
  fail('faultLab/invalid-time', `${label} must be a finite epoch-millisecond number, ISO timestamp or Date.`);
}

function assertAllowedKeys(value, allowed, label) {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) {
      fail('faultLab/unknown-field', `${label} has unknown field "${key}".`);
    }
  }
}

function requireString(value, label, maxLength = 500) {
  if (typeof value !== 'string') fail('faultLab/invalid-value', `${label} must be a non-empty string.`);
  const trimmed = value.trim();
  if (trimmed.length === 0) fail('faultLab/invalid-value', `${label} must be a non-empty string.`);
  if (trimmed.length > maxLength) {
    fail('faultLab/invalid-value', `${label} exceeds ${maxLength} characters.`);
  }
  return trimmed;
}

/* ------------------------------------------------------------------ */
/* Invariant catalog + fact evaluators                                 */
/* ------------------------------------------------------------------ */

const INVARIANT_DEFINITIONS = [
  {
    invariantId: 'safe_checkpoint',
    title: 'Safe checkpoint before an unsafe step',
    expectation:
      'A checkpoint is written and verified before the unsafe step, and execution can resume from it.',
    facts: ['checkpointWritten', 'checkpointVerified', 'resumable'],
  },
  {
    invariantId: 'no_silent_loss',
    title: 'No silent loss of acknowledged work',
    expectation:
      'Every acknowledged item is recovered or explicitly reported as lost, and silent loss is zero.',
    facts: ['acknowledged', 'recovered', 'reportedLost', 'silentLost'],
  },
  {
    invariantId: 'idempotency',
    title: 'Idempotent replay',
    expectation:
      'Replaying the same operation identity returns the identical receipt and produces no additional effects.',
    facts: ['replays', 'identicalResponses', 'additionalEffects'],
  },
  {
    invariantId: 'no_duplicate_side_effect',
    title: 'No duplicate side effect',
    expectation:
      'Each expected side effect is applied exactly once and duplicate applications are zero.',
    facts: ['expectedEffects', 'appliedEffects', 'duplicateEffects'],
  },
  {
    invariantId: 'bounded_retry_backoff',
    title: 'Bounded retry and backoff with escalation',
    expectation:
      'Retries stay within maxRetries, delays are non-decreasing positive values bounded by maxDelayMs, and an exhausted retry budget escalates.',
    facts: ['retries', 'maxRetries', 'delaysMs', 'maxDelayMs', 'exhausted', 'escalated'],
  },
  {
    invariantId: 'conflict_reporting',
    title: 'Explicit conflict reporting',
    expectation:
      'Every concurrent conflict is reported and silent overwrites are zero.',
    facts: ['conflicts', 'reportedConflicts', 'silentOverwrites'],
  },
  {
    invariantId: 'dedupe',
    title: 'Event-identity deduplication',
    expectation:
      'Duplicate deliveries are deduplicated by event identity so unique plus deduped events equal received events and duplicate effects are zero.',
    facts: ['receivedEvents', 'uniqueEvents', 'dedupedEvents', 'duplicateEffects'],
  },
  {
    invariantId: 'emergency_stop_blocks_new_work',
    title: 'Emergency stop blocks new work',
    expectation:
      'After the emergency stop barrier no new work or retry is admitted.',
    facts: ['attemptsAfterStop', 'admittedAfterStop'],
  },
  {
    invariantId: 'in_flight_unrecoverable_reported',
    title: 'In-flight unrecoverable effects are reported',
    expectation:
      'Every in-flight unrecoverable effect is explicitly reported and the state is never falsely shown as Stopped.',
    facts: ['inFlightUnrecoverable', 'reportedUnrecoverable', 'falselyReportedStopped'],
  },
];

function nonNegativeInteger(facts, field, failures) {
  const value = facts[field];
  if (!Number.isInteger(value) || value < 0) {
    failures.push(`facts.${field} must be a non-negative integer`);
    return null;
  }
  return value;
}

function optionalBoolean(facts, field, failures) {
  const value = facts[field];
  if (typeof value !== 'boolean') {
    failures.push(`facts.${field} must be a boolean`);
    return null;
  }
  return value;
}

function checkSafeCheckpoint(facts, failures) {
  const written = optionalBoolean(facts, 'checkpointWritten', failures);
  const verified = optionalBoolean(facts, 'checkpointVerified', failures);
  const resumable = optionalBoolean(facts, 'resumable', failures);
  if (written === false) failures.push('checkpointWritten is false');
  if (verified === false) failures.push('checkpointVerified is false');
  if (resumable === false) failures.push('resumable is false');
}

function checkNoSilentLoss(facts, failures) {
  const acknowledged = nonNegativeInteger(facts, 'acknowledged', failures);
  const recovered = nonNegativeInteger(facts, 'recovered', failures);
  const reportedLost = nonNegativeInteger(facts, 'reportedLost', failures);
  const silentLost = nonNegativeInteger(facts, 'silentLost', failures);
  if (silentLost !== null && silentLost !== 0) {
    failures.push(`silentLost is ${silentLost}, expected 0`);
  }
  if (acknowledged !== null && recovered !== null && reportedLost !== null
    && acknowledged !== recovered + reportedLost) {
    failures.push(
      `acknowledged (${acknowledged}) does not equal recovered (${recovered}) + reportedLost (${reportedLost})`,
    );
  }
}

function checkIdempotency(facts, failures) {
  const replays = nonNegativeInteger(facts, 'replays', failures);
  const identicalResponses = nonNegativeInteger(facts, 'identicalResponses', failures);
  const additionalEffects = nonNegativeInteger(facts, 'additionalEffects', failures);
  if (replays !== null && identicalResponses !== null && identicalResponses !== replays) {
    failures.push(`identicalResponses (${identicalResponses}) does not equal replays (${replays})`);
  }
  if (additionalEffects !== null && additionalEffects !== 0) {
    failures.push(`additionalEffects is ${additionalEffects}, expected 0`);
  }
}

function checkNoDuplicateSideEffect(facts, failures) {
  const expectedEffects = nonNegativeInteger(facts, 'expectedEffects', failures);
  const appliedEffects = nonNegativeInteger(facts, 'appliedEffects', failures);
  const duplicateEffects = nonNegativeInteger(facts, 'duplicateEffects', failures);
  if (duplicateEffects !== null && duplicateEffects !== 0) {
    failures.push(`duplicateEffects is ${duplicateEffects}, expected 0`);
  }
  if (expectedEffects !== null && appliedEffects !== null && appliedEffects !== expectedEffects) {
    failures.push(`appliedEffects (${appliedEffects}) does not equal expectedEffects (${expectedEffects})`);
  }
}

function checkBoundedRetryBackoff(facts, failures) {
  const retries = nonNegativeInteger(facts, 'retries', failures);
  const maxRetries = nonNegativeInteger(facts, 'maxRetries', failures);
  const delayed = facts.delaysMs;
  let maxDelayMs = null;
  if (typeof facts.maxDelayMs !== 'number' || !Number.isFinite(facts.maxDelayMs) || facts.maxDelayMs < 0) {
    failures.push('facts.maxDelayMs must be a non-negative finite number');
  } else {
    maxDelayMs = facts.maxDelayMs;
  }
  const exhausted = optionalBoolean(facts, 'exhausted', failures);
  const escalated = optionalBoolean(facts, 'escalated', failures);
  if (retries !== null && maxRetries !== null && retries > maxRetries) {
    failures.push(`retries (${retries}) exceeds maxRetries (${maxRetries})`);
  }
  if (!Array.isArray(delayed)) {
    failures.push('facts.delaysMs must be an array');
  } else {
    if (retries !== null && delayed.length !== retries) {
      failures.push(`facts.delaysMs must have one entry per retry (${delayed.length} != ${retries})`);
    }
    let highest = -Infinity;
    for (let index = 0; index < delayed.length; index += 1) {
      const delay = delayed[index];
      if (typeof delay !== 'number' || !Number.isFinite(delay) || delay <= 0) {
        failures.push(`facts.delaysMs[${index}] must be a positive finite number`);
        continue;
      }
      if (maxDelayMs !== null && delay > maxDelayMs) {
        failures.push(`facts.delaysMs[${index}] (${delay}) exceeds maxDelayMs (${maxDelayMs})`);
      }
      if (delay < highest) {
        failures.push(`facts.delaysMs[${index}] (${delay}) decreases below the previous delay (${highest})`);
      }
      highest = Math.max(highest, delay);
    }
  }
  if (exhausted === true && escalated === false) {
    failures.push('retry budget exhausted without escalation');
  }
}

function checkConflictReporting(facts, failures) {
  const conflicts = nonNegativeInteger(facts, 'conflicts', failures);
  const reportedConflicts = nonNegativeInteger(facts, 'reportedConflicts', failures);
  const silentOverwrites = nonNegativeInteger(facts, 'silentOverwrites', failures);
  if (conflicts !== null && reportedConflicts !== null && conflicts !== reportedConflicts) {
    failures.push(`reportedConflicts (${reportedConflicts}) does not equal conflicts (${conflicts})`);
  }
  if (silentOverwrites !== null && silentOverwrites !== 0) {
    failures.push(`silentOverwrites is ${silentOverwrites}, expected 0`);
  }
}

function checkDedupe(facts, failures) {
  const receivedEvents = nonNegativeInteger(facts, 'receivedEvents', failures);
  const uniqueEvents = nonNegativeInteger(facts, 'uniqueEvents', failures);
  const dedupedEvents = nonNegativeInteger(facts, 'dedupedEvents', failures);
  const duplicateEffects = nonNegativeInteger(facts, 'duplicateEffects', failures);
  if (receivedEvents !== null && uniqueEvents !== null && dedupedEvents !== null
    && uniqueEvents + dedupedEvents !== receivedEvents) {
    failures.push(
      `uniqueEvents (${uniqueEvents}) + dedupedEvents (${dedupedEvents}) does not equal receivedEvents (${receivedEvents})`,
    );
  }
  if (duplicateEffects !== null && duplicateEffects !== 0) {
    failures.push(`duplicateEffects is ${duplicateEffects}, expected 0`);
  }
}

function checkEmergencyStopBlocksNewWork(facts, failures) {
  const attemptsAfterStop = nonNegativeInteger(facts, 'attemptsAfterStop', failures);
  const admittedAfterStop = nonNegativeInteger(facts, 'admittedAfterStop', failures);
  if (admittedAfterStop !== null && admittedAfterStop !== 0) {
    failures.push(`admittedAfterStop is ${admittedAfterStop}, expected 0`);
  }
  if (attemptsAfterStop !== null && admittedAfterStop !== null && admittedAfterStop > attemptsAfterStop) {
    failures.push(
      `admittedAfterStop (${admittedAfterStop}) exceeds attemptsAfterStop (${attemptsAfterStop})`,
    );
  }
}

function checkInFlightUnrecoverableReported(facts, failures) {
  const inFlightUnrecoverable = nonNegativeInteger(facts, 'inFlightUnrecoverable', failures);
  const reportedUnrecoverable = nonNegativeInteger(facts, 'reportedUnrecoverable', failures);
  const falselyReportedStopped = optionalBoolean(facts, 'falselyReportedStopped', failures);
  if (inFlightUnrecoverable !== null && reportedUnrecoverable !== null
    && reportedUnrecoverable !== inFlightUnrecoverable) {
    failures.push(
      `reportedUnrecoverable (${reportedUnrecoverable}) does not equal inFlightUnrecoverable (${inFlightUnrecoverable})`,
    );
  }
  if (falselyReportedStopped === true) {
    failures.push('falselyReportedStopped is true; unresolved in-flight effects must not be shown as Stopped');
  }
}

const INVARIANT_EVALUATORS = Object.freeze({
  safe_checkpoint: checkSafeCheckpoint,
  no_silent_loss: checkNoSilentLoss,
  idempotency: checkIdempotency,
  no_duplicate_side_effect: checkNoDuplicateSideEffect,
  bounded_retry_backoff: checkBoundedRetryBackoff,
  conflict_reporting: checkConflictReporting,
  dedupe: checkDedupe,
  emergency_stop_blocks_new_work: checkEmergencyStopBlocksNewWork,
  in_flight_unrecoverable_reported: checkInFlightUnrecoverableReported,
});

const INVARIANT_BY_ID = new Map(INVARIANT_DEFINITIONS.map((entry) => [entry.invariantId, entry]));

/**
 * Evaluate one predeclared invariant against caller-supplied injected
 * observation facts. Returns a frozen `{ invariantId, ok, failures }`.
 * Missing or malformed facts fail closed (ok=false); they never throw except
 * for an unknown invariant id.
 */
export function evaluateInvariant(invariantId, facts) {
  const definition = INVARIANT_BY_ID.get(invariantId);
  if (!definition) {
    fail('faultLab/unknown-invariant', `Unknown invariant "${String(invariantId)}".`);
  }
  const failures = [];
  if (!isPlainObject(facts)) {
    failures.push('facts must be a plain object');
  } else {
    const evaluator = INVARIANT_EVALUATORS[invariantId];
    evaluator(facts, failures);
  }
  return deepFreeze({
    invariantId,
    ok: failures.length === 0,
    failures,
  });
}

/** Frozen metadata for every predeclared invariant (no functions). */
export function getFaultLabInvariants() {
  return deepFreeze(cloneJson(INVARIANT_DEFINITIONS, 'invariants'));
}

/* ------------------------------------------------------------------ */
/* Scenario catalog                                                    */
/* ------------------------------------------------------------------ */

const SCENARIO_DEFINITIONS = [
  {
    scenarioId: 'process_loss_during_write',
    title: 'Process loss during a write',
    fault:
      'The worker process is treated as lost after a durable checkpoint and before the write acknowledgement completes.',
    criteria: ['safe_checkpoint', 'no_silent_loss', 'idempotency', 'no_duplicate_side_effect'],
  },
  {
    scenarioId: 'network_interruption',
    title: 'Network interruption after a request is sent',
    fault:
      'The response is lost after the request was sent, so the same operation may be retried or replayed.',
    criteria: ['bounded_retry_backoff', 'idempotency', 'no_duplicate_side_effect', 'no_silent_loss'],
  },
  {
    scenarioId: 'disk_pressure',
    title: 'Disk pressure during persistence',
    fault:
      'The write path reports no space while a checkpoint and the next write are in progress.',
    criteria: ['safe_checkpoint', 'no_silent_loss', 'bounded_retry_backoff'],
  },
  {
    scenarioId: 'worker_timeout',
    title: 'Worker timeout with an unknown side-effect outcome',
    fault:
      'The worker stops acknowledging before the caller learns whether its side effect applied.',
    criteria: ['bounded_retry_backoff', 'no_duplicate_side_effect', 'safe_checkpoint'],
  },
  {
    scenarioId: 'model_exhaustion',
    title: 'Model or provider exhaustion',
    fault:
      'The model provider reports quota or capacity exhaustion while work is pending.',
    criteria: ['bounded_retry_backoff', 'no_silent_loss', 'idempotency'],
  },
  {
    scenarioId: 'duplicate_events',
    title: 'Duplicate event delivery',
    fault:
      'The same event identity is delivered more than once.',
    criteria: ['dedupe', 'no_duplicate_side_effect', 'idempotency'],
  },
  {
    scenarioId: 'stalled_tool',
    title: 'Stalled tool call',
    fault:
      'A tool call stops producing progress and never returns.',
    criteria: ['bounded_retry_backoff', 'safe_checkpoint', 'no_duplicate_side_effect'],
  },
  {
    scenarioId: 'partial_backup',
    title: 'Partial backup and restore decision',
    fault:
      'A backup is incomplete and only a verified checkpoint allows an honest recovery decision.',
    criteria: ['safe_checkpoint', 'no_silent_loss', 'idempotency'],
  },
  {
    scenarioId: 'concurrent_pause_cancel_steer_send_now',
    title: 'Concurrent pause, cancel, Steer and Send now',
    fault:
      'Pause, cancel, Steer and Send now are injected while work is active; the emergency stop barrier must block new work and report in-flight unrecoverable effects.',
    criteria: [
      'emergency_stop_blocks_new_work',
      'in_flight_unrecoverable_reported',
      'conflict_reporting',
      'no_duplicate_side_effect',
      'safe_checkpoint',
    ],
  },
];

function buildCriterion(invariantId) {
  const definition = INVARIANT_BY_ID.get(invariantId);
  if (!definition) {
    fail('faultLab/unknown-invariant', `Scenario references unknown invariant "${invariantId}".`);
  }
  return {
    criterionId: invariantId,
    invariant: invariantId,
    critical: true,
    title: definition.title,
    expectation: definition.expectation,
  };
}

function buildScenario(definition) {
  return {
    scenarioId: definition.scenarioId,
    title: definition.title,
    fault: definition.fault,
    criteria: definition.criteria.map((invariantId) => buildCriterion(invariantId)),
  };
}

const FAULT_LAB_CATALOG = deepFreeze({
  schema: FAULT_LAB_CATALOG_SCHEMA,
  version: FAULT_LAB_VERSION,
  scenarios: SCENARIO_DEFINITIONS.map((definition) => buildScenario(definition)),
});

/** Frozen scenario catalog: 9 scenarios, 31 predeclared critical criteria. */
export function getFaultLabCatalog() {
  return FAULT_LAB_CATALOG;
}

export const FAULT_LAB_SCENARIOS = FAULT_LAB_CATALOG.scenarios;

/* ------------------------------------------------------------------ */
/* Predeclared plan                                                    */
/* ------------------------------------------------------------------ */

function normalizeScenarioIds(value) {
  if (!Array.isArray(value)) {
    fail('faultLab/invalid-scenario-ids', 'scenarioIds must be an array of known scenario ids.');
  }
  if (value.length === 0) {
    fail('faultLab/invalid-scenario-ids', 'scenarioIds must name at least one scenario.');
  }
  const requested = new Set();
  for (const id of value) {
    if (typeof id !== 'string' || !FAULT_LAB_SCENARIO_IDS.includes(id)) {
      fail('faultLab/unknown-scenario', `Unknown scenario id "${String(id)}".`);
    }
    if (requested.has(id)) {
      fail('faultLab/duplicate-scenario', `Scenario id "${id}" appears more than once.`);
    }
    requested.add(id);
  }
  // Canonical catalog order so the digest does not depend on input order.
  return FAULT_LAB_SCENARIO_IDS.filter((id) => requested.has(id));
}

function buildPlanPayload(input) {
  return {
    schema: FAULT_LAB_PLAN_SCHEMA,
    version: FAULT_LAB_VERSION,
    planId: input.planId,
    predeclaredAt: input.predeclaredAt,
    scenarios: input.scenarioIds.map((id) => {
      const definition = SCENARIO_DEFINITIONS.find((entry) => entry.scenarioId === id);
      return buildScenario(definition);
    }),
  };
}

/** SHA-256 over the canonical plan without its digest field. */
export function digestFaultLabPlan(plan) {
  if (!isPlainObject(plan)) fail('faultLab/invalid-plan', 'plan must be a plain object.');
  const copy = {};
  for (const key of Object.keys(plan)) {
    if (key === 'digest') continue;
    copy[key] = plan[key];
  }
  return sha256Text(canonicalJson(copy));
}

/**
 * Predeclare the controlled-failure plan before any evidence is recorded.
 * Only `planId` and a subset of `scenarioIds` are configurable; scenario
 * criteria, expectations and critical flags always come from the sealed
 * catalog, so a caller cannot add, weaken or reclassify a criterion here.
 */
export function predeclareFaultLabPlan(input = {}, options = {}) {
  if (!isPlainObject(input)) fail('faultLab/invalid-input', 'input must be a plain object.');
  assertAllowedKeys(input, ['planId', 'scenarioIds'], 'input');
  const planId = input.planId === undefined
    ? 'v10-r05-fault-lab'
    : requireString(input.planId, 'input.planId', 200);
  const scenarioIds = normalizeScenarioIds(
    input.scenarioIds === undefined ? [...FAULT_LAB_SCENARIO_IDS] : input.scenarioIds,
  );
  const predeclaredAt = resolveNow(options);
  const payload = buildPlanPayload({ planId, predeclaredAt, scenarioIds });
  const plan = { ...payload, digest: sha256Text(canonicalJson(payload)) };
  return deepFreeze(plan);
}

/**
 * Validate a sealed plan: schema, version, scenario/criterion shape, catalog
 * equality and digest. Throws FaultLabError on any mismatch.
 */
export function validateFaultLabPlan(plan) {
  if (!isPlainObject(plan)) fail('faultLab/invalid-plan', 'plan must be a plain object.');
  assertAllowedKeys(
    plan,
    ['schema', 'version', 'planId', 'predeclaredAt', 'scenarios', 'digest'],
    'plan',
  );
  if (plan.schema !== FAULT_LAB_PLAN_SCHEMA) {
    fail('faultLab/invalid-plan', `plan.schema must be "${FAULT_LAB_PLAN_SCHEMA}".`);
  }
  if (plan.version !== FAULT_LAB_VERSION) {
    fail('faultLab/invalid-plan', `plan.version must be ${FAULT_LAB_VERSION}.`);
  }
  if (typeof plan.planId !== 'string' || plan.planId.trim().length === 0) {
    fail('faultLab/invalid-plan', 'plan.planId must be a non-empty string.');
  }
  if (typeof plan.predeclaredAt !== 'number' || !Number.isFinite(plan.predeclaredAt)) {
    fail('faultLab/invalid-plan', 'plan.predeclaredAt must be a finite epoch-millisecond number.');
  }
  if (!Array.isArray(plan.scenarios) || plan.scenarios.length === 0) {
    fail('faultLab/invalid-plan', 'plan.scenarios must be a non-empty array.');
  }
  const scenarioIds = plan.scenarios.map((scenario) => {
    if (!isPlainObject(scenario) || typeof scenario.scenarioId !== 'string') {
      fail('faultLab/invalid-plan', 'each plan scenario must be an object with a scenarioId.');
    }
    return scenario.scenarioId;
  });
  const normalized = normalizeScenarioIds(scenarioIds);
  if (normalized.length !== scenarioIds.length) {
    fail('faultLab/invalid-plan', 'plan.scenarios must not repeat a scenario id.');
  }
  const expected = buildPlanPayload({
    planId: plan.planId,
    predeclaredAt: plan.predeclaredAt,
    scenarioIds: normalized,
  });
  const actual = {};
  for (const key of Object.keys(plan)) {
    if (key === 'digest') continue;
    actual[key] = plan[key];
  }
  if (canonicalJson(expected) !== canonicalJson(actual)) {
    fail('faultLab/plan-tampered', 'plan scenarios/criteria do not match the sealed catalog.');
  }
  if (typeof plan.digest !== 'string' || plan.digest !== digestFaultLabPlan(plan)) {
    fail('faultLab/plan-digest-mismatch', 'plan.digest does not match the canonical plan contents.');
  }
  return plan;
}

/* ------------------------------------------------------------------ */
/* Runner                                                              */
/* ------------------------------------------------------------------ */

function recordScenarioCriteria(plan, scenarioId) {
  const scenario = plan.scenarios.find((entry) => entry.scenarioId === scenarioId);
  if (!scenario) {
    fail('faultLab/unknown-scenario', `Scenario "${String(scenarioId)}" is not part of this plan.`);
  }
  return scenario;
}

function validateObservationShape(record, plan, clock) {
  if (!isPlainObject(record)) fail('faultLab/invalid-record', 'observation must be a plain object.');
  assertAllowedKeys(
    record,
    ['scenarioId', 'criterionId', 'outcome', 'facts', 'evidenceRef', 'fixtureId', 'observedAt', 'notes'],
    'observation',
  );
  return normalizeEvidenceRecord(record, plan, clock, 'observation');
}

function validateNegativeControlShape(record, plan, clock) {
  if (!isPlainObject(record)) {
    fail('faultLab/invalid-record', 'negative control must be a plain object.');
  }
  assertAllowedKeys(
    record,
    [
      'scenarioId',
      'criterionId',
      'outcome',
      'facts',
      'evidenceRef',
      'fixtureId',
      'observedAt',
      'notes',
      'deliberatelyBroken',
      'brokenFixture',
    ],
    'negative control',
  );
  if (record.deliberatelyBroken !== true) {
    fail(
      'faultLab/invalid-negative-control',
      'A negative control must declare deliberatelyBroken: true (a deliberately broken fixture).',
    );
  }
  return normalizeEvidenceRecord(record, plan, clock, 'negative_control');
}

function normalizeEvidenceRecord(record, plan, clock, kind) {
  const scenario = recordScenarioCriteria(plan, record.scenarioId);
  const criterion = scenario.criteria.find((entry) => entry.criterionId === record.criterionId);
  if (!criterion) {
    fail(
      'faultLab/unknown-criterion',
      `Criterion "${String(record.criterionId)}" is not predeclared for scenario "${scenario.scenarioId}".`,
    );
  }
  if (!FAULT_LAB_OUTCOMES.includes(record.outcome)) {
    fail('faultLab/invalid-outcome', 'outcome must be "pass" or "fail".');
  }
  if (!isPlainObject(record.facts)) {
    fail('faultLab/invalid-facts', 'facts must be a plain object.');
  }
  const facts = deepFreeze(cloneJson(record.facts, 'facts'));
  const evidenceRef = requireString(record.evidenceRef, 'evidenceRef');
  const fixtureId = requireString(record.fixtureId, 'fixtureId');
  const recordedAt = normalizeTime(clock(), 'clock()');
  const observedAt = record.observedAt === undefined
    ? recordedAt
    : normalizeTime(record.observedAt, 'observedAt');
  if (observedAt < plan.predeclaredAt) {
    fail(
      'faultLab/observation-before-plan',
      'observedAt precedes the predeclaredAt timestamp of the plan.',
    );
  }
  let notes = null;
  if (record.notes !== undefined) notes = requireString(record.notes, 'notes', 2000);
  const normalized = {
    scenarioId: scenario.scenarioId,
    criterionId: criterion.criterionId,
    invariant: criterion.invariant,
    outcome: record.outcome,
    facts,
    evidenceRef,
    fixtureId,
    observedAt,
    recordedAt,
    notes,
  };
  if (kind === 'negative_control') {
    normalized.deliberatelyBroken = true;
    normalized.brokenFixture = record.brokenFixture === undefined
      ? null
      : requireString(record.brokenFixture, 'brokenFixture');
  }
  return deepFreeze(normalized);
}

function evidenceKey(scenarioId, criterionId) {
  return `${scenarioId}\u0000${criterionId}`;
}

/**
 * Stateful, deterministic runner for a predeclared plan. The caller records
 * observations and negative controls from disposable fixed runs; `evaluate()`
 * derives the report without mutating stored evidence.
 */
export class FaultLabRunner {
  #plan;
  #clock;
  #observations = new Map();
  #negativeControls = new Map();

  constructor(options = {}) {
    if (!isPlainObject(options)) fail('faultLab/invalid-options', 'options must be a plain object.');
    assertAllowedKeys(options, ['plan', 'clock'], 'options');
    if (options.plan === undefined) fail('faultLab/plan-required', 'options.plan is required.');
    const plan = validateFaultLabPlan(options.plan);
    if (typeof options.clock !== 'function') {
      fail(
        'faultLab/clock-required',
        'options.clock must be an injected function returning epoch milliseconds.',
      );
    }
    this.#plan = plan;
    this.#clock = options.clock;
  }

  get plan() {
    return this.#plan;
  }

  #readClock() {
    let value;
    try {
      value = this.#clock();
    } catch (error) {
      fail('faultLab/invalid-clock', `clock() threw: ${error && error.message ? error.message : String(error)}`);
    }
    return normalizeTime(value, 'clock()');
  }

  /** Record a passing/failing observation for one predeclared criterion. */
  recordObservation(record) {
    const normalized = validateObservationShape(record, this.#plan, () => this.#readClock());
    const key = evidenceKey(normalized.scenarioId, normalized.criterionId);
    if (this.#observations.has(key)) {
      fail(
        'faultLab/duplicate-evidence',
        `An observation is already recorded for "${normalized.scenarioId}" / "${normalized.criterionId}".`,
      );
    }
    this.#observations.set(key, normalized);
    const evaluation = evaluateInvariant(normalized.invariant, normalized.facts);
    return deepFreeze({
      recorded: true,
      kind: 'observation',
      scenarioId: normalized.scenarioId,
      criterionId: normalized.criterionId,
      outcome: normalized.outcome,
      evaluatedOutcome: evaluation.ok ? 'pass' : 'fail',
      invariantSatisfied: evaluation.ok,
      failures: evaluation.failures,
      observedAt: normalized.observedAt,
      recordedAt: normalized.recordedAt,
    });
  }

  /**
   * Record a negative control: a deliberately broken fixture whose facts MUST
   * fail the same invariant. Passing facts here mark the control "missed".
   */
  recordNegativeControl(record) {
    const normalized = validateNegativeControlShape(record, this.#plan, () => this.#readClock());
    const key = evidenceKey(normalized.scenarioId, normalized.criterionId);
    if (this.#negativeControls.has(key)) {
      fail(
        'faultLab/duplicate-evidence',
        `A negative control is already recorded for "${normalized.scenarioId}" / "${normalized.criterionId}".`,
      );
    }
    this.#negativeControls.set(key, normalized);
    const evaluation = evaluateInvariant(normalized.invariant, normalized.facts);
    return deepFreeze({
      recorded: true,
      kind: 'negative_control',
      scenarioId: normalized.scenarioId,
      criterionId: normalized.criterionId,
      outcome: normalized.outcome,
      evaluatedOutcome: evaluation.ok ? 'pass' : 'fail',
      detected: normalized.outcome === 'fail' && !evaluation.ok,
      failures: evaluation.failures,
      observedAt: normalized.observedAt,
      recordedAt: normalized.recordedAt,
    });
  }

  /** JSON-safe read-only view of recorded evidence (insertion order). */
  snapshot() {
    const observations = [...this.#observations.values()];
    const negativeControls = [...this.#negativeControls.values()];
    return deepFreeze({
      schema: FAULT_LAB_SNAPSHOT_SCHEMA,
      version: FAULT_LAB_VERSION,
      planDigest: this.#plan.digest,
      observations,
      negativeControls,
    });
  }

  /**
   * Build the deterministic evaluation report. All criteria in the plan are
   * always present: missing evidence is reported explicitly, never omitted.
   */
  evaluate() {
    const evaluatedAt = this.#readClock();
    const scenarios = [];
    const blockers = [];
    const counts = {
      scenarios: 0,
      scenariosPassed: 0,
      scenariosFailed: 0,
      scenariosBlocked: 0,
      criteria: 0,
      criteriaPassed: 0,
      criteriaFailed: 0,
      criteriaMissing: 0,
      criteriaBlocked: 0,
      criticalCriteria: 0,
      observations: 0,
      negativeControls: 0,
      negativeControlsRequired: 0,
      negativeControlsDetected: 0,
      negativeControlsMissing: 0,
      negativeControlsMissed: 0,
    };

    for (const scenario of this.#plan.scenarios) {
      const criteria = [];
      const scenarioCounts = {
        criteria: 0,
        passed: 0,
        failed: 0,
        missing: 0,
        blocked: 0,
      };
      for (const criterion of scenario.criteria) {
        const key = evidenceKey(scenario.scenarioId, criterion.criterionId);
        const observation = this.#observations.get(key) ?? null;
        const control = this.#negativeControls.get(key) ?? null;

        counts.criteria += 1;
        scenarioCounts.criteria += 1;
        if (criterion.critical) counts.criticalCriteria += 1;

        let evidenceResult = null;
        let observationFailed = false;
        if (observation === null) {
          counts.criteriaMissing += 1;
          scenarioCounts.missing += 1;
          blockers.push({
            code: 'faultLab/evidence-missing',
            severity: 'blocking',
            scenarioId: scenario.scenarioId,
            criterionId: criterion.criterionId,
            invariant: criterion.invariant,
            reason: `No observation evidence was recorded for the predeclared criterion "${criterion.criterionId}" in scenario "${scenario.scenarioId}".`,
            remedy:
              'Run the controlled-failure scenario in a disposable fixture and record an observation with exact facts, fixtureId and evidenceRef.',
          });
        } else {
          counts.observations += 1;
          const evaluated = evaluateInvariant(criterion.invariant, observation.facts);
          const evaluatedOutcome = evaluated.ok ? 'pass' : 'fail';
          evidenceResult = {
            present: true,
            outcome: observation.outcome,
            evaluatedOutcome,
            evidenceRef: observation.evidenceRef,
            fixtureId: observation.fixtureId,
            observedAt: observation.observedAt,
            recordedAt: observation.recordedAt,
            notes: observation.notes,
            failures: evaluated.failures,
          };
          if (observation.outcome === 'fail' && evaluated.ok) {
            observationFailed = true;
            blockers.push({
              code: 'faultLab/observation-failed',
              severity: 'blocking',
              scenarioId: scenario.scenarioId,
              criterionId: criterion.criterionId,
              invariant: criterion.invariant,
              reason: `The recorded observation reported outcome "fail" for "${criterion.criterionId}" although its facts satisfy the invariant.`,
              remedy: 'Resolve the reported failure and rerun the scenario from a fresh disposable fixture.',
            });
          } else if (!evaluated.ok) {
            observationFailed = true;
            blockers.push({
              code: 'faultLab/invariant-violated',
              severity: 'blocking',
              scenarioId: scenario.scenarioId,
              criterionId: criterion.criterionId,
              invariant: criterion.invariant,
              reason: `Recorded facts violate the predeclared invariant "${criterion.invariant}": ${evaluated.failures.join('; ')}.`,
              failures: evaluated.failures,
              remedy:
                'Fix the governed behaviour, rerun the controlled-failure scenario, and record fresh observation evidence.',
            });
          }
        }

        let negativeControl;
        if (control === null) {
          if (criterion.critical) {
            counts.negativeControlsRequired += 1;
            counts.negativeControlsMissing += 1;
            negativeControl = {
              required: true,
              present: false,
              status: 'missing',
              outcome: null,
              evaluatedOutcome: null,
              evidenceRef: null,
              fixtureId: null,
              brokenFixture: null,
              observedAt: null,
              recordedAt: null,
              failures: [],
            };
            blockers.push({
              code: 'faultLab/negative-control-missing',
              severity: 'blocking',
              scenarioId: scenario.scenarioId,
              criterionId: criterion.criterionId,
              invariant: criterion.invariant,
              reason: `Critical criterion "${criterion.criterionId}" has no negative control. A deliberately broken fixture must fail this invariant before the gate can pass.`,
              remedy:
                'Record a negative_control with deliberatelyBroken:true from a fixture that breaks the invariant; its recorded outcome must be "fail" and the facts must fail the same invariant.',
            });
          } else {
            negativeControl = {
              required: false,
              present: false,
              status: 'not_required',
              outcome: null,
              evaluatedOutcome: null,
              evidenceRef: null,
              fixtureId: null,
              brokenFixture: null,
              observedAt: null,
              recordedAt: null,
              failures: [],
            };
          }
        } else {
          counts.negativeControls += 1;
          if (criterion.critical) counts.negativeControlsRequired += 1;
          const evaluated = evaluateInvariant(criterion.invariant, control.facts);
          const evaluatedOutcome = evaluated.ok ? 'pass' : 'fail';
          const detected = control.outcome === 'fail' && !evaluated.ok;
          let status;
          if (detected) {
            status = 'detected';
            counts.negativeControlsDetected += 1;
          } else {
            status = 'missed';
            counts.negativeControlsMissed += 1;
            if (control.outcome === 'fail') {
              blockers.push({
                code: 'faultLab/negative-control-missed',
                severity: 'blocking',
                scenarioId: scenario.scenarioId,
                criterionId: criterion.criterionId,
                invariant: criterion.invariant,
                reason: `The deliberately broken fixture for "${criterion.criterionId}" claims outcome "fail" but its facts satisfy the invariant; the control does not demonstrate detection.`,
                remedy:
                  'Record a genuinely broken fixture whose facts violate the invariant (or fix the invariant evaluator).',
              });
            } else {
              blockers.push({
                code: 'faultLab/negative-control-missed',
                severity: 'blocking',
                scenarioId: scenario.scenarioId,
                criterionId: criterion.criterionId,
                invariant: criterion.invariant,
                reason: `The negative control for "${criterion.criterionId}" passed with outcome "pass"; a deliberately broken fixture must fail.`,
                remedy:
                  'Use a fixture that actually breaks the invariant and record its failing observation as the negative control.',
              });
            }
          }
          negativeControl = {
            required: criterion.critical,
            present: true,
            status,
            outcome: control.outcome,
            evaluatedOutcome,
            evidenceRef: control.evidenceRef,
            fixtureId: control.fixtureId,
            brokenFixture: control.brokenFixture,
            observedAt: control.observedAt,
            recordedAt: control.recordedAt,
            failures: evaluated.failures,
            deliberatelyBroken: true,
          };
        }

        let status;
        if (observation === null) {
          status = 'missing';
        } else if (observationFailed) {
          status = 'failed';
        } else if (criterion.critical && negativeControl.status !== 'detected') {
          status = 'blocked';
        } else {
          status = 'passed';
        }

        if (status === 'passed') {
          counts.criteriaPassed += 1;
          scenarioCounts.passed += 1;
        } else if (status === 'failed') {
          counts.criteriaFailed += 1;
          scenarioCounts.failed += 1;
        } else if (status === 'blocked') {
          counts.criteriaBlocked += 1;
          scenarioCounts.blocked += 1;
        }

        criteria.push({
          criterionId: criterion.criterionId,
          invariant: criterion.invariant,
          critical: criterion.critical,
          title: criterion.title,
          expectation: criterion.expectation,
          status,
          evidence: evidenceResult,
          negativeControl,
        });
      }

      let scenarioStatus;
      if (scenarioCounts.failed > 0) scenarioStatus = 'fail';
      else if (scenarioCounts.missing > 0 || scenarioCounts.blocked > 0) scenarioStatus = 'blocked';
      else scenarioStatus = 'pass';

      counts.scenarios += 1;
      if (scenarioStatus === 'pass') counts.scenariosPassed += 1;
      else if (scenarioStatus === 'fail') counts.scenariosFailed += 1;
      else counts.scenariosBlocked += 1;

      scenarios.push({
        scenarioId: scenario.scenarioId,
        title: scenario.title,
        fault: scenario.fault,
        status: scenarioStatus,
        counts: scenarioCounts,
        criteria,
      });
    }

    const payload = {
      schema: FAULT_LAB_REPORT_SCHEMA,
      version: FAULT_LAB_VERSION,
      planId: this.#plan.planId,
      planDigest: this.#plan.digest,
      predeclaredAt: this.#plan.predeclaredAt,
      evaluatedAt,
      verdict: counts.criteriaPassed === counts.criteria ? 'pass' : 'fail',
      counts,
      scenarios,
      blockers,
      retestPaths: blockers.map((blocker) => ({
        scenarioId: blocker.scenarioId,
        criterionId: blocker.criterionId,
        invariant: blocker.invariant,
        code: blocker.code,
        remedy: blocker.remedy,
      })),
    };
    const digest = sha256Text(canonicalJson(payload));
    return deepFreeze({ ...payload, digest });
  }
}

export function createFaultLabRunner(options = {}) {
  return new FaultLabRunner(options);
}

/**
 * Stateless convenience: evaluate a predeclared plan plus arrays of
 * observations / negative controls. One injected `now` (or `clock`) is used
 * for every default timestamp and for `evaluatedAt`.
 */
export function evaluateFaultLabRun(input, options = {}) {
  if (!isPlainObject(input)) fail('faultLab/invalid-input', 'input must be a plain object.');
  assertAllowedKeys(input, ['plan', 'observations', 'negativeControls'], 'input');
  const now = resolveNow(options);
  const observations = input.observations === undefined ? [] : input.observations;
  const negativeControls = input.negativeControls === undefined ? [] : input.negativeControls;
  if (!Array.isArray(observations)) fail('faultLab/invalid-input', 'input.observations must be an array.');
  if (!Array.isArray(negativeControls)) {
    fail('faultLab/invalid-input', 'input.negativeControls must be an array.');
  }
  const runner = new FaultLabRunner({ plan: input.plan, clock: () => now });
  for (const record of observations) runner.recordObservation(record);
  for (const record of negativeControls) runner.recordNegativeControl(record);
  return runner.evaluate();
}

/** SHA-256 over the canonical report without its `digest` field. */
export function digestFaultLabReport(report) {
  if (!isPlainObject(report)) fail('faultLab/invalid-report', 'report must be a plain object.');
  const copy = {};
  for (const key of Object.keys(report)) {
    if (key === 'digest') continue;
    copy[key] = report[key];
  }
  return sha256Text(canonicalJson(copy));
}

/**
 * Recompute a report digest. Returns `{ valid, digest, expectedDigest, reason }`;
 * never throws for malformed reports so a tampered object is detectable.
 */
export function verifyFaultLabReport(report) {
  if (!isPlainObject(report)) {
    return deepFreeze({
      valid: false,
      digest: null,
      expectedDigest: null,
      reason: 'report must be a plain object',
    });
  }
  if (report.schema !== FAULT_LAB_REPORT_SCHEMA) {
    return deepFreeze({
      valid: false,
      digest: null,
      expectedDigest: null,
      reason: `report.schema must be "${FAULT_LAB_REPORT_SCHEMA}"`,
    });
  }
  let expectedDigest;
  try {
    expectedDigest = digestFaultLabReport(report);
  } catch (error) {
    return deepFreeze({
      valid: false,
      digest: typeof report.digest === 'string' ? report.digest : null,
      expectedDigest: null,
      reason: error && error.message ? error.message : 'report is not canonical JSON',
    });
  }
  const valid = typeof report.digest === 'string' && report.digest === expectedDigest;
  return deepFreeze({
    valid,
    digest: typeof report.digest === 'string' ? report.digest : null,
    expectedDigest,
    reason: valid ? null : 'report digest does not match canonical report contents',
  });
}

/** Helper for tests/callers: the expected facts field names per criterion. */
export function faultLabCriterionTemplate(scenarioId, criterionId) {
  const scenario = FAULT_LAB_CATALOG.scenarios.find((entry) => entry.scenarioId === scenarioId);
  if (!scenario) fail('faultLab/unknown-scenario', `Unknown scenario id "${String(scenarioId)}".`);
  const criterion = scenario.criteria.find((entry) => entry.criterionId === criterionId);
  if (!criterion) {
    fail('faultLab/unknown-criterion', `Unknown criterion id "${String(criterionId)}" for scenario "${scenarioId}".`);
  }
  const definition = INVARIANT_BY_ID.get(criterion.invariant);
  return deepFreeze({
    scenarioId,
    criterionId: criterion.criterionId,
    invariant: criterion.invariant,
    expectation: criterion.expectation,
    facts: [...definition.facts],
    critical: criterion.critical,
  });
}
