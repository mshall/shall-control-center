/**
 * V10 R06 / E3 — pure deterministic performance & endurance evidence evaluator.
 *
 * This module is a data-in / data-out checker for predeclared performance budgets
 * and caller-supplied measured samples. It:
 *   - never measures anything, reads files, opens sockets, spawns processes,
 *     reads the wall clock or uses randomness;
 *   - the only import is `node:crypto` for SHA-256 digests;
 *   - takes every timestamp and fact from the caller (no defaults for missing
 *     facts: a missing fact is a blocker, never a plausible value);
 *   - computes p50 / p95 / max from the supplied samples with the nearest-rank
 *     method and never from a declared target, a headline field or a default;
 *   - reports a verdict of pass | fail | incomplete | unverified and never turns
 *     missing, stale, nonrepresentative, insufficient or unattributed evidence
 *     into a pass;
 *   - keeps in_process / headless / packaged / network contexts separate and
 *     never pools samples across them;
 *   - treats real elapsed 30m / 2h / 8h / 24h / 7d / 14d windows as elapsed-time
 *     facts (startedAt / endedAt / activeMs / gaps) and never as sample counts;
 *   - checks baseline-vs-candidate comparability (same hardware, fixture and
 *     context) and enforces a predeclared regression threshold;
 *   - requires provenance before reused evidence can count.
 *
 * It is deliberately NOT runtime wiring: no route, UI, scheduler, persistence,
 * measurement harness, package script or release decision. A `pass` only
 * describes the supplied samples against the supplied predeclared budget; it is
 * not a full R06 qualification, not independent verification and not a GO.
 *
 * Directive anchors:
 *   docs/implementation/V7_1_AUTHORITATIVE_CROSSWALK.md §16 R06
 *   docs/implementation/workstreams/v7-p012-qualification-runner.md
 *   docs/implementation/workstreams/v7-perf-targets.md
 *   docs/implementation/workstreams/v7-stress-rerun.md
 *
 * Usage sketch:
 *   const budget = createPerformanceBudget({
 *     declaredAt: T0, declaredBy: 'owner', optionalBudgets: ['memory_growth'],
 *     enduranceWindows: ['14d'], requireBaseline: true,
 *   });
 *   const report = evaluatePerformanceEvidence({
 *     budget, now: T1, evidence, baseline, endurance,
 *   });
 *   report.verdict; // 'pass' | 'fail' | 'incomplete' | 'unverified'
 */

import { createHash } from 'node:crypto';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const ISO_WITH_ZONE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;
const COMMIT_HEX = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;
const SHA256_HEX = /^[0-9a-f]{64}$/i;

export const PERFORMANCE_BUDGET_SCHEMA = 'shall.performanceBudget.v1';
export const PERFORMANCE_BUDGET_VALIDATION_SCHEMA = 'shall.performanceBudget.validation.v1';
export const PERFORMANCE_EVIDENCE_SCHEMA = 'shall.performanceEvidence.v1';
export const PERFORMANCE_EVALUATION_SCHEMA = 'shall.performanceEvaluation.v1';
export const PERFORMANCE_VERSION = 1;

/** In-process, headless-browser, packaged-app and network measurements never pool. */
export const PERFORMANCE_CONTEXTS = Object.freeze(['in_process', 'headless', 'packaged', 'network']);
export const PERFORMANCE_GAP_KINDS = Object.freeze(['paused', 'sleep', 'interrupted']);
export const PERFORMANCE_STATISTICS = Object.freeze(['p50', 'p95', 'max', 'mean']);
export const PERFORMANCE_VERDICTS = Object.freeze(['pass', 'fail', 'incomplete', 'unverified']);
export const PERFORMANCE_GATE_STATUSES = Object.freeze(['pass', 'fail', 'incomplete', 'unverified']);

export const PERFORMANCE_LIMITS = Object.freeze({
  percentileMethod: 'nearest-rank',
  maxSamplesPerMetric: 100000,
  defaultMaxEvidenceAgeMs: 24 * HOUR,
  defaultMaxBaselineAgeMs: 30 * DAY,
  defaultRegressionThresholdPercent: 10,
  maxEvidenceRecords: 1000,
  maxGapsPerWindow: 10000,
});

/**
 * Honest capability flags: every side-effect capability is false. This module
 * cannot observe a machine, verify a signature or authenticate a caller.
 */
export const PERFORMANCE_CAPABILITIES = Object.freeze({
  measuresAnything: false,
  readsFiles: false,
  hashesExternalArtifacts: false,
  verifiesSignatures: false,
  authenticatesProvenance: false,
  readsWallClock: false,
  usesRandomness: false,
  writesPersistence: false,
  isWired: false,
  replacesIndependentVerification: false,
});

export class PerformanceEvidenceError extends Error {
  constructor(code, message, details = null) {
    super(message);
    this.name = 'PerformanceEvidenceError';
    this.code = code;
    this.details = details === null ? null : deepFreeze(details);
  }
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function isPositiveInteger(value) {
  return Number.isInteger(value) && value > 0;
}

function isNonNegativeNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function deepFreeze(value) {
  if (value === null || typeof value !== 'object') return value;
  if (Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const key of Object.keys(value)) deepFreeze(value[key]);
  return value;
}

function sha256Hex(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/**
 * Deterministic JSON: object keys sorted by UTF-16 code unit, array order kept,
 * JSON values only. `undefined` object entries are omitted, like JSON.stringify.
 */
function canonicalJson(value) {
  if (value === null) return 'null';
  if (typeof value === 'boolean' || typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError('canonicalJson: non-finite number');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((entry) => (entry === undefined ? 'null' : canonicalJson(entry))).join(',')}]`;
  }
  if (isRecord(value)) {
    const keys = Object.keys(value).filter((key) => value[key] !== undefined).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  throw new TypeError('canonicalJson: unsupported value');
}

/** Deterministic time parsing: epoch ms, Date, or zone-qualified ISO-8601 only. */
export function performanceTimeMs(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value);
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof value === 'string' && ISO_WITH_ZONE.test(value)) {
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

export function performanceIso(ms) {
  const value = typeof ms === 'number' ? ms : performanceTimeMs(ms);
  if (value === null || value === undefined || !Number.isFinite(value)) return null;
  return new Date(value).toISOString();
}

/**
 * Nearest-rank percentile over actual numeric samples only:
 *   sorted[ceil(p / 100 * n) - 1]
 * Returns null for an empty list. Never returns a threshold or a default.
 */
export function percentileNearestRank(samples, percentile) {
  if (!Array.isArray(samples)) {
    throw new PerformanceEvidenceError('invalid-samples', 'samples must be an array of non-negative finite numbers');
  }
  if (typeof percentile !== 'number' || !Number.isFinite(percentile) || percentile <= 0 || percentile > 100) {
    throw new PerformanceEvidenceError('invalid-percentile', 'percentile must be a number in (0, 100]');
  }
  const values = [];
  for (let index = 0; index < samples.length; index += 1) {
    const entry = samples[index];
    if (typeof entry !== 'number' || !Number.isFinite(entry) || entry < 0) {
      throw new PerformanceEvidenceError('invalid-sample', `sample ${index} is not a non-negative finite number`, { index });
    }
    values.push(entry);
  }
  if (values.length === 0) return null;
  values.sort((left, right) => left - right);
  const rank = Math.ceil((percentile * values.length) / 100);
  return values[Math.min(Math.max(rank, 1), values.length) - 1];
}

/**
 * Summary over actual samples. Accepts numbers or `{ value: number, measuredAt? }`.
 * Empty input yields null statistics (never 0). Invalid samples throw.
 */
export function summarizePerformanceSamples(samples) {
  if (!Array.isArray(samples)) {
    throw new PerformanceEvidenceError('invalid-samples', 'samples must be an array');
  }
  const values = [];
  for (let index = 0; index < samples.length; index += 1) {
    const entry = samples[index];
    let value;
    if (typeof entry === 'number') {
      value = entry;
    } else if (isRecord(entry) && typeof entry.value === 'number') {
      value = entry.value;
    } else {
      throw new PerformanceEvidenceError('invalid-sample', `sample ${index} must be a number or { value: number }`, { index });
    }
    if (!Number.isFinite(value) || value < 0) {
      throw new PerformanceEvidenceError('invalid-sample', `sample ${index} is not a non-negative finite number`, { index });
    }
    values.push(value);
  }
  if (values.length === 0) {
    return deepFreeze({
      n: 0, min: null, p50: null, p95: null, max: null, mean: null, method: 'nearest-rank',
    });
  }
  const sorted = values.slice().sort((left, right) => left - right);
  const n = sorted.length;
  const sum = sorted.reduce((total, entry) => total + entry, 0);
  return deepFreeze({
    n,
    min: sorted[0],
    p50: percentileNearestRank(sorted, 50),
    p95: percentileNearestRank(sorted, 95),
    max: sorted[n - 1],
    mean: sum / n,
    method: 'nearest-rank',
  });
}

/* ------------------------------------------------------------------------- */
/* Predeclared budgets                                                        */
/* ------------------------------------------------------------------------- */

function makeBudget(budgetId, title, description, boundary, kind, statistic, threshold, unit, minSamples, allowedContexts, critical, thresholdSource) {
  return {
    budgetId,
    title,
    description,
    boundary,
    kind,
    statistic,
    operator: 'lte',
    threshold,
    unit,
    minSamples,
    allowedContexts,
    critical,
    required: critical,
    thresholdSource,
  };
}

/**
 * The three required budgets are the stated V7 E3 initial targets. Optional
 * budgets carry evaluator defaults, flagged `module-default-not-owner-ratified`;
 * a caller may override their threshold/sample count before samples exist.
 */
export const PERFORMANCE_BUDGET_CATALOG = deepFreeze({
  warm_feedback: makeBudget(
    'warm_feedback',
    'Warm interaction feedback',
    'Send control click to laid-out user message in an already-warm chat view.',
    'Includes prompt POST, conversation fetch and chat render; excludes compositor and display latency.',
    'latency', 'p95', 200, 'ms', 20, ['headless', 'packaged'], true, 'v7-e3-initial-target',
  ),
  cold_composer: makeBudget(
    'cold_composer',
    'Cold composer usable',
    'Navigation start to a visible, enabled composer with the explicit project and signed-in owner rendered.',
    'Fresh browser context with the signed-in session cookie; browser/runtime already warm; not OS cold start.',
    'latency', 'p95', 5000, 'ms', 12, ['headless', 'packaged'], true, 'v7-e3-initial-target',
  ),
  persisted_stop_barrier: makeBudget(
    'persisted_stop_barrier',
    'Persisted stop barrier',
    'Host receipt of a stop request to the durable commit that blocks new dispatch.',
    'Host-side receipt to SQLite COMMIT; not a remote/network cancellation measurement.',
    'latency', 'p95', 1000, 'ms', 12, ['in_process', 'packaged'], true, 'v7-e3-initial-target',
  ),
  memory_growth: makeBudget(
    'memory_growth',
    'Memory growth',
    'Maximum sampled growth (bytes) from the declared fixture starting point.',
    'Sample value is growth in bytes over the fixture baseline; measurement boundary belongs in environment.conditions.',
    'growth', 'max', 64 * 1024 * 1024, 'bytes', 12, ['in_process', 'packaged'], false, 'module-default-not-owner-ratified',
  ),
  cpu_usage: makeBudget(
    'cpu_usage',
    'CPU usage',
    'Sampled CPU utilisation percentage as measured by the harness.',
    'Sample value is percent CPU utilisation; measurement boundary belongs in environment.conditions.',
    'usage', 'p95', 80, 'percent', 12, ['in_process', 'headless', 'packaged'], false, 'module-default-not-owner-ratified',
  ),
  storage_growth: makeBudget(
    'storage_growth',
    'Storage growth',
    'Maximum sampled storage growth (bytes) over the declared fixture window.',
    'Sample value is growth in bytes; measurement boundary belongs in environment.conditions.',
    'growth', 'max', 64 * 1024 * 1024, 'bytes', 12, ['in_process', 'packaged'], false, 'module-default-not-owner-ratified',
  ),
  long_chat_render: makeBudget(
    'long_chat_render',
    'Long-chat render',
    'Latency to render a long conversation fixture at its declared size.',
    'Fixture size and render boundary belong in environment.conditions.',
    'latency', 'p95', 1500, 'ms', 12, ['headless', 'packaged'], false, 'module-default-not-owner-ratified',
  ),
  search_latency: makeBudget(
    'search_latency',
    'Search latency',
    'Search query latency on the declared fixture corpus.',
    'Query set and corpus belong in environment.conditions.',
    'latency', 'p95', 500, 'ms', 12, ['headless', 'packaged'], false, 'module-default-not-owner-ratified',
  ),
  resource_contention: makeBudget(
    'resource_contention',
    'Resource contention',
    'Latency while the declared concurrent workload is active.',
    'Contending workload description belongs in environment.conditions.',
    'latency', 'p95', 2000, 'ms', 12, ['headless', 'packaged'], false, 'module-default-not-owner-ratified',
  ),
  network_cancellation: makeBudget(
    'network_cancellation',
    'Network cancellation',
    'Remote / network cancellation latency, kept separate from the local persisted stop barrier.',
    'Sample value is a real network-path measurement; loopback must not be labelled network.',
    'latency', 'p95', 2000, 'ms', 12, ['network'], false, 'module-default-not-owner-ratified',
  ),
});

export const PERFORMANCE_REQUIRED_BUDGET_IDS = Object.freeze([
  'warm_feedback',
  'cold_composer',
  'persisted_stop_barrier',
]);
export const PERFORMANCE_BUDGET_IDS = Object.freeze(Object.keys(PERFORMANCE_BUDGET_CATALOG));
export const PERFORMANCE_OPTIONAL_BUDGET_IDS = Object.freeze(
  PERFORMANCE_BUDGET_IDS.filter((id) => !PERFORMANCE_REQUIRED_BUDGET_IDS.includes(id)),
);

/**
 * Real wall-time windows. `durationMs` is elapsed real time: sample counts,
 * outcomes, checkpoints or injected ticks can never shorten it.
 */
export const PERFORMANCE_ENDURANCE_WINDOWS = deepFreeze([
  {
    windowId: '30m',
    name: 'functional',
    title: '30-minute functional window',
    durationMs: 30 * MINUTE,
    condition: 'At least 30 real minutes and 30 real active minutes on the declared build; gaps recorded, not erased.',
  },
  {
    windowId: '2h',
    name: 'concurrent',
    title: '2-hour concurrent window',
    durationMs: 2 * HOUR,
    condition: 'At least 2 real hours and 2 real active hours; any pause/sleep/interruption is a separate gap bucket.',
  },
  {
    windowId: '8h',
    name: 'unattended',
    title: '8-hour unattended window',
    durationMs: 8 * HOUR,
    condition: 'At least 8 real hours and 8 real active hours on the declared build; host sleep is a gap, never active time.',
  },
  {
    windowId: '24h',
    name: 'endurance',
    title: '24-hour endurance window',
    durationMs: 24 * HOUR,
    condition: 'At least 24 real hours and 24 real active hours; gaps are accounted, never compressed.',
  },
  {
    windowId: '7d',
    name: 'recurring',
    title: '7-day recurring window',
    durationMs: 7 * DAY,
    condition: 'At least 7 real days and 7 real active days; gaps are accounted, never compressed.',
  },
  {
    windowId: '14d',
    name: 'final',
    title: '14-day final window',
    durationMs: 14 * DAY,
    condition: 'At least 14 real days and 14 real active days on the frozen build; any gap reduces active time.',
  },
]);

export const PERFORMANCE_ENDURANCE_WINDOW_IDS = Object.freeze(
  PERFORMANCE_ENDURANCE_WINDOWS.map((window) => window.windowId),
);

const ENDURANCE_BY_ID = Object.freeze(Object.fromEntries(
  PERFORMANCE_ENDURANCE_WINDOWS.map((window) => [window.windowId, window]),
));

export function resolvePerformanceEnduranceWindow(windowId) {
  if (typeof windowId !== 'string' || !Object.prototype.hasOwnProperty.call(ENDURANCE_BY_ID, windowId)) {
    throw new PerformanceEvidenceError('unknown-endurance-window', `unknown endurance window: ${String(windowId)}`);
  }
  return ENDURANCE_BY_ID[windowId];
}

function makeBlocker(code, message, extra = {}, category = 'incomplete') {
  return { ...extra, code, category, message };
}

function statusFromBlockers(blockers) {
  if (blockers.some((blocker) => blocker.category === 'fail')) return 'fail';
  if (blockers.some((blocker) => blocker.category === 'incomplete')) return 'incomplete';
  if (blockers.some((blocker) => blocker.category === 'unverified')) return 'unverified';
  return 'pass';
}

function assertValidDefinition(definition) {
  if (!isRecord(definition)) {
    throw new PerformanceEvidenceError('invalid-budget-definition', 'budget definition must be an object');
  }
  if (!isNonEmptyString(definition.budgetId)) {
    throw new PerformanceEvidenceError('invalid-budget-definition', 'budget definition needs budgetId');
  }
  const template = PERFORMANCE_BUDGET_CATALOG[definition.budgetId];
  if (!template) {
    throw new PerformanceEvidenceError('unknown-budget', `unknown budget id: ${definition.budgetId}`);
  }
  const required = PERFORMANCE_REQUIRED_BUDGET_IDS.includes(definition.budgetId);
  const threshold = definition.threshold === undefined ? template.threshold : definition.threshold;
  const minSamples = definition.minSamples === undefined ? template.minSamples : definition.minSamples;
  const statistic = definition.statistic === undefined ? template.statistic : definition.statistic;
  const allowedContexts = definition.allowedContexts === undefined ? template.allowedContexts : definition.allowedContexts;
  const critical = definition.critical === undefined ? template.critical : definition.critical;

  if (typeof threshold !== 'number' || !Number.isFinite(threshold) || threshold <= 0) {
    throw new PerformanceEvidenceError('invalid-budget-definition', 'threshold must be a positive finite number');
  }
  if (!Number.isInteger(minSamples) || minSamples < 1) {
    throw new PerformanceEvidenceError('invalid-budget-definition', 'minSamples must be a positive integer');
  }
  if (typeof statistic !== 'string' || !PERFORMANCE_STATISTICS.includes(statistic)) {
    throw new PerformanceEvidenceError('invalid-budget-definition', `statistic must be one of ${PERFORMANCE_STATISTICS.join(', ')}`);
  }
  if (!Array.isArray(allowedContexts) || allowedContexts.length === 0) {
    throw new PerformanceEvidenceError('invalid-budget-definition', 'allowedContexts must be a non-empty array');
  }
  if (new Set(allowedContexts).size !== allowedContexts.length) {
    throw new PerformanceEvidenceError('invalid-budget-definition', 'allowedContexts must be unique');
  }
  for (const context of allowedContexts) {
    if (!PERFORMANCE_CONTEXTS.includes(context)) {
      throw new PerformanceEvidenceError('invalid-budget-definition', `unknown context: ${String(context)}`);
    }
    if (!template.allowedContexts.includes(context)) {
      throw new PerformanceEvidenceError('invalid-budget-definition', `context ${context} is not allowed for ${definition.budgetId}`);
    }
  }
  if (typeof critical !== 'boolean') {
    throw new PerformanceEvidenceError('invalid-budget-definition', 'critical must be boolean');
  }
  if (required) {
    if (critical !== true) {
      throw new PerformanceEvidenceError('weakened-required-budget', `${definition.budgetId} is a required critical gate and cannot be non-critical`);
    }
    if (definition.unit !== undefined && definition.unit !== template.unit) {
      throw new PerformanceEvidenceError('weakened-required-budget', `${definition.budgetId} unit cannot change`);
    }
    if (definition.operator !== undefined && definition.operator !== 'lte') {
      throw new PerformanceEvidenceError('weakened-required-budget', `${definition.budgetId} operator cannot change`);
    }
    if (statistic !== template.statistic) {
      throw new PerformanceEvidenceError('weakened-required-budget', `${definition.budgetId} statistic must stay ${template.statistic}`);
    }
    if (threshold > template.threshold) {
      throw new PerformanceEvidenceError('weakened-required-budget', `${definition.budgetId} threshold may only be tightened (<= ${template.threshold})`);
    }
    if (minSamples < template.minSamples) {
      throw new PerformanceEvidenceError('weakened-required-budget', `${definition.budgetId} minSamples may only be raised (>= ${template.minSamples})`);
    }
  }
  if (threshold <= 0) {
    throw new PerformanceEvidenceError('invalid-budget-definition', 'threshold must be > 0');
  }
  return {
    budgetId: definition.budgetId,
    title: definition.title === undefined ? template.title : definition.title,
    description: definition.description === undefined ? template.description : definition.description,
    boundary: definition.boundary === undefined ? template.boundary : definition.boundary,
    kind: template.kind,
    statistic,
    operator: 'lte',
    threshold,
    unit: template.unit,
    minSamples,
    allowedContexts: [...allowedContexts],
    critical,
    required,
    thresholdSource: threshold === template.threshold ? template.thresholdSource : 'caller-override',
  };
}

function validateTargetBuild(targetBuild) {
  if (!isRecord(targetBuild)) {
    throw new PerformanceEvidenceError('invalid-target-build', 'targetBuild must be an object with buildId, commit and flags');
  }
  if (!isNonEmptyString(targetBuild.buildId)) {
    throw new PerformanceEvidenceError('invalid-target-build', 'targetBuild.buildId must be a non-empty string');
  }
  if (typeof targetBuild.commit !== 'string' || !COMMIT_HEX.test(targetBuild.commit)) {
    throw new PerformanceEvidenceError('invalid-target-build', 'targetBuild.commit must be 40 or 64 hex characters');
  }
  if (!isRecord(targetBuild.flags)) {
    throw new PerformanceEvidenceError('invalid-target-build', 'targetBuild.flags must be a record (it may be empty)');
  }
  return { buildId: targetBuild.buildId, commit: targetBuild.commit.toLowerCase(), flags: { ...targetBuild.flags } };
}

function normalizeEnduranceWindows(windows) {
  if (!Array.isArray(windows)) {
    throw new PerformanceEvidenceError('invalid-endurance-windows', 'enduranceWindows must be an array of window ids');
  }
  const chosen = new Set();
  for (const windowId of windows) {
    if (typeof windowId !== 'string' || !Object.prototype.hasOwnProperty.call(ENDURANCE_BY_ID, windowId)) {
      throw new PerformanceEvidenceError('invalid-endurance-windows', `unknown endurance window: ${String(windowId)}`);
    }
    if (chosen.has(windowId)) {
      throw new PerformanceEvidenceError('invalid-endurance-windows', `duplicate endurance window: ${windowId}`);
    }
    chosen.add(windowId);
  }
  return PERFORMANCE_ENDURANCE_WINDOW_IDS.filter((windowId) => chosen.has(windowId));
}

/**
 * Predeclare and seal budgets before any measured samples exist. The three
 * required budgets are always present; their thresholds may only be tightened.
 * Optional budgets are added by catalog id or by `{ budgetId, threshold?, ... }`.
 */
export function createPerformanceBudget(options = {}) {
  if (!isRecord(options)) throw new PerformanceEvidenceError('invalid-budget-options', 'options must be an object');
  const declaredAtMs = performanceTimeMs(options.declaredAt ?? options.now);
  if (declaredAtMs === null) {
    throw new PerformanceEvidenceError('declared-at-required', 'createPerformanceBudget needs an injected declaredAt (or now)');
  }
  if (!isNonEmptyString(options.declaredBy)) {
    throw new PerformanceEvidenceError('declared-by-required', 'declaredBy must be a non-empty string');
  }
  const regressionThresholdPercent = options.regressionThresholdPercent === undefined
    ? PERFORMANCE_LIMITS.defaultRegressionThresholdPercent
    : options.regressionThresholdPercent;
  if (typeof regressionThresholdPercent !== 'number' || !Number.isFinite(regressionThresholdPercent) || regressionThresholdPercent < 0) {
    throw new PerformanceEvidenceError('invalid-regression-threshold', 'regressionThresholdPercent must be a finite number >= 0');
  }
  const maxEvidenceAgeMs = options.maxEvidenceAgeMs === undefined
    ? PERFORMANCE_LIMITS.defaultMaxEvidenceAgeMs
    : options.maxEvidenceAgeMs;
  if (!Number.isFinite(maxEvidenceAgeMs) || maxEvidenceAgeMs <= 0) {
    throw new PerformanceEvidenceError('invalid-max-evidence-age', 'maxEvidenceAgeMs must be a positive finite number');
  }
  const maxBaselineAgeMs = options.maxBaselineAgeMs === undefined
    ? PERFORMANCE_LIMITS.defaultMaxBaselineAgeMs
    : options.maxBaselineAgeMs;
  if (!Number.isFinite(maxBaselineAgeMs) || maxBaselineAgeMs <= 0) {
    throw new PerformanceEvidenceError('invalid-max-baseline-age', 'maxBaselineAgeMs must be a positive finite number');
  }
  const requireBaseline = options.requireBaseline === true;
  if (options.requireBaseline !== undefined && typeof options.requireBaseline !== 'boolean') {
    throw new PerformanceEvidenceError('invalid-require-baseline', 'requireBaseline must be boolean when supplied');
  }
  const targetBuild = options.targetBuild === undefined || options.targetBuild === null
    ? null
    : validateTargetBuild(options.targetBuild);
  const enduranceWindows = normalizeEnduranceWindows(options.enduranceWindows ?? []);
  const budgetId = options.budgetId === undefined ? null : options.budgetId;
  if (budgetId !== null && !isNonEmptyString(budgetId)) {
    throw new PerformanceEvidenceError('invalid-budget-id', 'budgetId must be a non-empty string when supplied');
  }

  const definitions = [];
  const seen = new Set();
  const sourceDefinitions = options.budgets === undefined
    ? PERFORMANCE_REQUIRED_BUDGET_IDS.map((id) => PERFORMANCE_BUDGET_CATALOG[id])
    : options.budgets;
  if (!Array.isArray(sourceDefinitions)) {
    throw new PerformanceEvidenceError('invalid-budget-definition', 'budgets must be an array');
  }
  for (const definition of sourceDefinitions) {
    const normalized = assertValidDefinition(definition);
    if (seen.has(normalized.budgetId)) {
      throw new PerformanceEvidenceError('duplicate-budget', `duplicate budget definition: ${normalized.budgetId}`);
    }
    seen.add(normalized.budgetId);
    definitions.push(normalized);
  }
  for (const rawOptional of options.optionalBudgets ?? []) {
    const definition = typeof rawOptional === 'string' ? { budgetId: rawOptional } : rawOptional;
    const normalized = assertValidDefinition(definition);
    if (PERFORMANCE_REQUIRED_BUDGET_IDS.includes(normalized.budgetId) || seen.has(normalized.budgetId)) {
      throw new PerformanceEvidenceError('duplicate-budget', `duplicate budget definition: ${normalized.budgetId}`);
    }
    seen.add(normalized.budgetId);
    definitions.push(normalized);
  }
  for (const requiredId of PERFORMANCE_REQUIRED_BUDGET_IDS) {
    if (!seen.has(requiredId)) {
      throw new PerformanceEvidenceError('missing-required-budget', `required budget missing: ${requiredId}`);
    }
  }
  definitions.sort((left, right) => PERFORMANCE_BUDGET_IDS.indexOf(left.budgetId) - PERFORMANCE_BUDGET_IDS.indexOf(right.budgetId));

  const body = {
    schema: PERFORMANCE_BUDGET_SCHEMA,
    version: PERFORMANCE_VERSION,
    budgetId,
    declaredAt: new Date(declaredAtMs).toISOString(),
    declaredBy: options.declaredBy,
    regressionThresholdPercent,
    maxEvidenceAgeMs,
    maxBaselineAgeMs,
    requireBaseline,
    targetBuild,
    enduranceWindows,
    budgets: definitions,
  };
  if (body.budgetId === null) {
    body.budgetId = `perf-budget-${sha256Hex(canonicalJson(body)).slice(0, 16)}`;
  }
  const digest = `sha256:${sha256Hex(canonicalJson(body))}`;
  return deepFreeze({ ...body, digest });
}

/** SHA-256 over canonical JSON of every budget field except `digest`. */
export function digestPerformanceBudget(budget) {
  if (!isRecord(budget)) throw new PerformanceEvidenceError('invalid-budget', 'budget must be an object');
  const { digest: _ignored, ...rest } = budget;
  return `sha256:${sha256Hex(canonicalJson(rest))}`;
}

/** SHA-256 over canonical JSON of an evidence record except any `digest` field. */
export function digestPerformanceEvidence(evidence) {
  if (!isRecord(evidence)) throw new PerformanceEvidenceError('invalid-evidence', 'evidence must be an object');
  const { digest: _ignored, ...rest } = evidence;
  return `sha256:${sha256Hex(canonicalJson(rest))}`;
}

/**
 * Validate a sealed predeclared budget without throwing on malformed data.
 * Returns `{ ok, blockers }`; every blocker is `{ code, message, ... }`.
 */
export function validatePerformanceBudget(budget) {
  const blockers = [];
  const add = (code, message, extra = {}) => blockers.push({ ...extra, code, message });
  if (!isRecord(budget)) {
    add('invalid-budget', 'budget must be an object');
    return deepFreeze({
      schema: PERFORMANCE_BUDGET_VALIDATION_SCHEMA,
      ok: false,
      budgetId: null,
      digest: null,
      blockers,
    });
  }
  if (budget.schema !== PERFORMANCE_BUDGET_SCHEMA) add('invalid-schema', `schema must be ${PERFORMANCE_BUDGET_SCHEMA}`);
  if (budget.version !== PERFORMANCE_VERSION) add('invalid-version', `version must be ${PERFORMANCE_VERSION}`);
  if (!isNonEmptyString(budget.budgetId)) add('missing-budget-id', 'budgetId must be a non-empty string');
  if (performanceTimeMs(budget.declaredAt) === null) add('invalid-declared-at', 'declaredAt must be a zone-qualified ISO time');
  if (!isNonEmptyString(budget.declaredBy)) add('missing-declared-by', 'declaredBy must be a non-empty string');
  if (typeof budget.regressionThresholdPercent !== 'number' || !Number.isFinite(budget.regressionThresholdPercent) || budget.regressionThresholdPercent < 0) {
    add('invalid-regression-threshold', 'regressionThresholdPercent must be a finite number >= 0');
  }
  if (!Number.isFinite(budget.maxEvidenceAgeMs) || budget.maxEvidenceAgeMs <= 0) add('invalid-max-evidence-age', 'maxEvidenceAgeMs must be positive');
  if (!Number.isFinite(budget.maxBaselineAgeMs) || budget.maxBaselineAgeMs <= 0) add('invalid-max-baseline-age', 'maxBaselineAgeMs must be positive');
  if (typeof budget.requireBaseline !== 'boolean') add('invalid-require-baseline', 'requireBaseline must be boolean');
  if (budget.targetBuild !== null) {
    try {
      validateTargetBuild(budget.targetBuild);
    } catch (error) {
      add('invalid-target-build', error.message, { reason: error.code ?? null });
    }
  }
  if (!Array.isArray(budget.enduranceWindows) || new Set(budget.enduranceWindows).size !== budget.enduranceWindows.length
    || budget.enduranceWindows.some((id) => typeof id !== 'string' || !PERFORMANCE_ENDURANCE_WINDOW_IDS.includes(id))) {
    add('invalid-endurance-windows', 'enduranceWindows must be unique known window ids');
  }
  let definitionsValid = true;
  if (!Array.isArray(budget.budgets)) {
    add('invalid-budgets', 'budgets must be an array');
    definitionsValid = false;
  } else {
    const seen = new Set();
    for (const definition of budget.budgets) {
      const id = isRecord(definition) ? definition.budgetId ?? null : null;
      if (id === null || typeof id !== 'string') {
        definitionsValid = false;
        add('invalid-budget-definition', 'budget definition has no budgetId');
        continue;
      }
      if (seen.has(id)) {
        definitionsValid = false;
        add('duplicate-budget', `duplicate budget definition: ${id}`, { budgetId: id });
        continue;
      }
      seen.add(id);
      try {
        const normalized = assertValidDefinition(definition);
        // thresholdSource is derived metadata (it changes when a caller tightens
        // a default) and is not part of the canonical-shape identity check.
        const { thresholdSource: _normSource, ...normalizedRest } = normalized;
        const { thresholdSource: _givenSource, ...givenRest } = definition;
        if (canonicalJson(normalizedRest) !== canonicalJson(givenRest)) {
          definitionsValid = false;
          add('budget-definition-not-canonical', 'budget definition must be the canonical shape produced by createPerformanceBudget', { budgetId: id });
        }
      } catch (error) {
        definitionsValid = false;
        add('invalid-budget-definition', error.message, { budgetId: id, reason: error.code ?? null });
      }
    }
    for (const requiredId of PERFORMANCE_REQUIRED_BUDGET_IDS) {
      if (!seen.has(requiredId)) {
        definitionsValid = false;
        add('missing-required-budget', `required budget missing: ${requiredId}`, { budgetId: requiredId });
      }
    }
  }
  if (typeof budget.digest !== 'string') {
    add('missing-digest', 'budget digest must be a sha256 string');
  } else {
    try {
      const computed = digestPerformanceBudget(budget);
      if (computed !== budget.digest) add('digest-mismatch', 'budget digest does not match its canonical content', { computed });
    } catch (error) {
      add('invalid-digest', error.message);
    }
  }
  return deepFreeze({
    schema: PERFORMANCE_BUDGET_VALIDATION_SCHEMA,
    ok: blockers.length === 0 && definitionsValid,
    budgetId: typeof budget.budgetId === 'string' ? budget.budgetId : null,
    digest: typeof budget.digest === 'string' ? budget.digest : null,
    blockers,
  });
}

/* ------------------------------------------------------------------------- */
/* Evidence validation                                                        */
/* ------------------------------------------------------------------------- */

function hardwareSignature(hardware) {
  return canonicalJson({
    hardwareId: hardware.hardwareId,
    cpuModel: hardware.cpuModel,
    logicalCpuCount: hardware.logicalCpuCount,
    memoryBytes: hardware.memoryBytes,
    os: hardware.os,
    arch: hardware.arch,
  });
}

function validateHardware(hardware, add) {
  if (!isRecord(hardware)) {
    add('missing_hardware', 'environment.hardware is required');
    return false;
  }
  const issues = [];
  if (!isNonEmptyString(hardware.hardwareId)) issues.push('hardwareId');
  if (!isNonEmptyString(hardware.cpuModel)) issues.push('cpuModel');
  if (!isPositiveInteger(hardware.logicalCpuCount)) issues.push('logicalCpuCount');
  if (!isPositiveInteger(hardware.memoryBytes)) issues.push('memoryBytes');
  if (!isNonEmptyString(hardware.os)) issues.push('os');
  if (!isNonEmptyString(hardware.arch)) issues.push('arch');
  if (issues.length > 0) {
    add('missing_hardware', `environment.hardware is incomplete: ${issues.join(', ')}`, { issues });
    return false;
  }
  return true;
}

function validateBuild(build, add) {
  if (!isRecord(build)) {
    add('missing_build', 'environment.build is required');
    return false;
  }
  let ok = true;
  if (!isNonEmptyString(build.buildId)) {
    add('missing_build_id', 'environment.build.buildId is required');
    ok = false;
  }
  if (build.commit === undefined || build.commit === null) {
    add('missing_commit', 'environment.build.commit is required');
    ok = false;
  } else if (typeof build.commit !== 'string' || !COMMIT_HEX.test(build.commit)) {
    add('invalid_commit', 'environment.build.commit must be 40 or 64 hex characters');
    ok = false;
  }
  if (!isRecord(build.flags)) {
    add('missing_flags', 'environment.build.flags must be a record (it may be empty)');
    ok = false;
  }
  return ok;
}

function validateConditions(conditions, add) {
  if (conditions === undefined || conditions === null) {
    add('missing_conditions', 'environment.conditions is required');
    return false;
  }
  if (typeof conditions === 'string') {
    if (conditions.trim().length === 0) {
      add('missing_conditions', 'environment.conditions is empty');
      return false;
    }
    return true;
  }
  if (isRecord(conditions)) {
    if (Object.keys(conditions).length === 0) {
      add('missing_conditions', 'environment.conditions is empty');
      return false;
    }
    return true;
  }
  add('missing_conditions', 'environment.conditions must be a non-empty string or record');
  return false;
}

function validateEnvironment(environment, add) {
  if (!isRecord(environment)) {
    add('missing_environment', 'environment is required');
    return;
  }
  validateHardware(environment.hardware, add);
  validateBuild(environment.build, add);
  validateConditions(environment.conditions, add);
  if (!isNonEmptyString(environment.fixtureId)) add('missing_fixture', 'environment.fixtureId is required');
}

function validateProvenance(record, add) {
  if (record.reused !== true) return;
  const provenance = record.provenance;
  if (!isRecord(provenance)) {
    add('provenance_missing', 'reused evidence requires provenance', {}, 'unverified');
    return;
  }
  const issues = [];
  if (!isNonEmptyString(provenance.sourceEvidenceId)) issues.push('sourceEvidenceId');
  if (!isNonEmptyString(provenance.sourcePath)) issues.push('sourcePath');
  if (typeof provenance.sourceSha256 !== 'string' || !SHA256_HEX.test(provenance.sourceSha256)) issues.push('sourceSha256');
  if (performanceTimeMs(provenance.capturedAt) === null) issues.push('capturedAt');
  if (!isNonEmptyString(provenance.capturedBy)) issues.push('capturedBy');
  if (issues.length > 0) {
    add('provenance_invalid', `reused evidence provenance is incomplete: ${issues.join(', ')}`, { issues }, 'unverified');
  }
}

function validateTargetBuildMatch(environment, targetBuild, add) {
  if (!targetBuild) return;
  const mismatched = [];
  if (environment.build.buildId !== targetBuild.buildId) mismatched.push('buildId');
  if (typeof environment.build.commit !== 'string'
    || environment.build.commit.toLowerCase() !== targetBuild.commit) mismatched.push('commit');
  if (canonicalJson(environment.build.flags) !== canonicalJson(targetBuild.flags)) mismatched.push('flags');
  if (mismatched.length > 0) {
    add('nonrepresentative_build', `evidence build does not match the predeclared target build: ${mismatched.join(', ')}`, { mismatched });
  }
}

function validateBudgetEvidenceRecord(record, definition, budget, nowMs, options = {}) {
  const isBaseline = options.isBaseline === true;
  const maxAgeMs = options.maxAgeMs ?? budget.maxEvidenceAgeMs;
  const enforceDeclaration = options.enforceDeclaration !== false && !isBaseline;
  const enforceTargetBuild = options.enforceTargetBuild !== false && !isBaseline;
  const blockers = [];
  const add = (code, message, extra = {}, category = 'incomplete') => {
    blockers.push(makeBlocker(code, message, extra, category));
  };
  let summary = null;
  let measuredAtMs = null;
  if (!isRecord(record)) {
    add('invalid_evidence', 'evidence record must be an object');
    return { blockers, summary, measuredAtMs };
  }
  if (!isNonEmptyString(record.evidenceId)) add('missing_evidence_id', 'evidenceId must be a non-empty string');
  if (record.metricId !== definition.budgetId) add('metric_mismatch', `metricId must be ${definition.budgetId}`);
  if (!PERFORMANCE_CONTEXTS.includes(record.context)) {
    add('invalid_context', 'context must be one of in_process, headless, packaged, network');
  } else if (!definition.allowedContexts.includes(record.context)) {
    add('nonrepresentative_context', `context ${record.context} is not allowed for ${definition.budgetId}`, {
      context: record.context,
      allowedContexts: [...definition.allowedContexts],
    });
  }

  measuredAtMs = performanceTimeMs(record.measuredAt);
  if (measuredAtMs === null) {
    add('missing_measured_at', 'measuredAt must be a zone-qualified ISO time');
  } else {
    if (measuredAtMs > nowMs) add('evidence_from_future', 'evidence measuredAt is after now', { measuredAt: record.measuredAt });
    if (nowMs - measuredAtMs > maxAgeMs) {
      add(isBaseline ? 'stale_baseline_evidence' : 'stale_evidence', 'evidence is older than the predeclared freshness limit', {
        measuredAt: record.measuredAt, ageMs: nowMs - measuredAtMs, maxAgeMs,
      });
    }
    if (enforceDeclaration && performanceTimeMs(budget.declaredAt) !== null
      && measuredAtMs < performanceTimeMs(budget.declaredAt)) {
      add('budget_declared_after_measurement', 'the budget was declared after this evidence was measured', {
        declaredAt: budget.declaredAt, measuredAt: record.measuredAt,
      });
    }
  }

  const rawSamples = record.samples;
  if (!Array.isArray(rawSamples) || rawSamples.length === 0) {
    add('missing_samples', 'samples must be a non-empty array');
  } else if (rawSamples.length > PERFORMANCE_LIMITS.maxSamplesPerMetric) {
    add('sample_limit_exceeded', `samples exceed ${PERFORMANCE_LIMITS.maxSamplesPerMetric}`, { count: rawSamples.length });
  } else {
    let samplesValid = true;
    for (let index = 0; index < rawSamples.length; index += 1) {
      const entry = rawSamples[index];
      let value;
      let sampleMeasuredAt;
      if (typeof entry === 'number') {
        value = entry;
      } else if (isRecord(entry)) {
        value = entry.value;
        sampleMeasuredAt = entry.measuredAt;
      } else {
        samplesValid = false;
        add('invalid_sample', `sample ${index} must be a number or { value: number }`, { index });
        continue;
      }
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
        samplesValid = false;
        add('invalid_sample', `sample ${index} is not a non-negative finite number`, { index });
        continue;
      }
      if (sampleMeasuredAt !== undefined) {
        const sampleMs = performanceTimeMs(sampleMeasuredAt);
        if (sampleMs === null) {
          samplesValid = false;
          add('invalid_sample_timestamp', `sample ${index} measuredAt is not a zone-qualified ISO time`, { index });
        } else {
          if (sampleMs > nowMs) add('evidence_from_future', `sample ${index} measuredAt is after now`, { index });
          if (enforceDeclaration && performanceTimeMs(budget.declaredAt) !== null
            && sampleMs < performanceTimeMs(budget.declaredAt)) {
            add('budget_declared_after_measurement', `sample ${index} was measured before the budget was declared`, { index });
          }
        }
      }
    }
    if (samplesValid) {
      summary = summarizePerformanceSamples(rawSamples);
      if (summary.n < definition.minSamples) {
        add('insufficient_samples', `need at least ${definition.minSamples} samples, got ${summary.n}`, {
          observedSamples: summary.n, requiredSamples: definition.minSamples,
        });
      }
    } else {
      summary = null;
    }
  }

  validateEnvironment(record.environment, add);
  if (enforceTargetBuild && isRecord(record.environment) && isRecord(record.environment.build)) {
    validateTargetBuildMatch(record.environment, budget.targetBuild, add);
  }
  validateProvenance(record, add);
  return { blockers, summary, measuredAtMs };
}

/* ------------------------------------------------------------------------- */
/* Endurance windows                                                          */
/* ------------------------------------------------------------------------- */

function emptyElapsed() {
  return {
    wallMs: null,
    activeMs: null,
    pausedMs: null,
    sleepGapMs: null,
    interruptedMs: null,
    gapsMs: null,
    gapCount: null,
    accountedMs: null,
    accountingHolds: false,
    remainingWallMs: null,
    remainingActiveMs: null,
  };
}

function buildEnduranceGate(windowDef, record, options = {}) {
  const nowMs = options.nowMs;
  const declaredAtMs = options.declaredAtMs ?? null;
  const maxAgeMs = options.maxAgeMs ?? PERFORMANCE_LIMITS.defaultMaxEvidenceAgeMs;
  const blockers = [];
  const add = (code, message, extra = {}, category = 'incomplete') => {
    blockers.push(makeBlocker(code, message, extra, category));
  };
  const gate = {
    gateId: `endurance:${windowDef.windowId}`,
    gateType: 'endurance',
    budgetId: null,
    windowId: windowDef.windowId,
    title: windowDef.title,
    critical: true,
    threshold: null,
    unit: 'ms',
    statistic: 'elapsed',
    context: null,
    evidenceId: null,
    status: 'incomplete',
    met: false,
    requiredDurationMs: windowDef.durationMs,
    startedAt: null,
    endedAt: null,
    recordedAt: null,
    elapsed: emptyElapsed(),
    blockers,
  };
  if (!isRecord(record)) {
    add('invalid_endurance_evidence', 'endurance evidence record must be an object');
    gate.status = statusFromBlockers(blockers);
    return deepFreeze(gate);
  }
  if (isNonEmptyString(record.evidenceId)) gate.evidenceId = record.evidenceId;
  else add('missing_evidence_id', 'evidenceId must be a non-empty string');
  if (record.windowId !== windowDef.windowId) {
    add('window_mismatch', `windowId must be ${windowDef.windowId}`, { windowId: record.windowId ?? null });
  }
  if (!PERFORMANCE_CONTEXTS.includes(record.context)) {
    add('invalid_context', 'context must be one of in_process, headless, packaged, network');
  } else {
    gate.context = record.context;
  }
  validateEnvironment(record.environment, add);
  validateProvenance(record, add);

  const startedAtMs = performanceTimeMs(record.startedAt);
  const endedAtMs = performanceTimeMs(record.endedAt);
  const recordedAtMs = performanceTimeMs(record.recordedAt);
  if (startedAtMs === null || endedAtMs === null) {
    add('missing_window_bounds', 'startedAt and endedAt must be zone-qualified ISO times');
  } else {
    gate.startedAt = new Date(startedAtMs).toISOString();
    gate.endedAt = new Date(endedAtMs).toISOString();
    if (endedAtMs < startedAtMs) add('invalid_window_bounds', 'endedAt is before startedAt');
    if (endedAtMs > nowMs) add('evidence_from_future', 'endedAt is after now');
    if (declaredAtMs !== null && startedAtMs < declaredAtMs) {
      add('budget_declared_after_measurement', 'the budget was declared after this window started', {
        declaredAt: new Date(declaredAtMs).toISOString(), startedAt: new Date(startedAtMs).toISOString(),
      });
    }
  }
  if (recordedAtMs === null) {
    add('missing_recorded_at', 'recordedAt must be a zone-qualified ISO time');
  } else {
    gate.recordedAt = new Date(recordedAtMs).toISOString();
    if (recordedAtMs > nowMs) add('evidence_from_future', 'recordedAt is after now');
    if (endedAtMs !== null && recordedAtMs < endedAtMs) add('invalid_recorded_at', 'recordedAt is before endedAt');
    if (nowMs - recordedAtMs > maxAgeMs) {
      add('stale_evidence', 'endurance evidence is older than the predeclared freshness limit', {
        recordedAt: record.recordedAt, ageMs: nowMs - recordedAtMs, maxAgeMs,
      });
    }
  }

  const bucketNames = ['activeMs', 'pausedMs', 'sleepGapMs', 'interruptedMs'];
  const buckets = {};
  let bucketsValid = true;
  for (const name of bucketNames) {
    if (!isNonNegativeNumber(record[name])) {
      bucketsValid = false;
      add('missing_elapsed_accounting', `${name} must be a non-negative finite number`, { field: name });
    } else {
      buckets[name] = record[name];
    }
  }

  let gapsValid = Array.isArray(record.gaps);
  if (!gapsValid) add('missing_gaps', 'gaps must be an array (it may be empty only when there were no gaps)');
  const gaps = gapsValid ? record.gaps : [];
  if (gaps.length > PERFORMANCE_LIMITS.maxGapsPerWindow) {
    gapsValid = false;
    add('gap_limit_exceeded', `gaps exceed ${PERFORMANCE_LIMITS.maxGapsPerWindow}`, { count: gaps.length });
  }
  const parsedGaps = [];
  if (gapsValid) {
    for (let index = 0; index < gaps.length; index += 1) {
      const gap = gaps[index];
      if (!isRecord(gap) || !PERFORMANCE_GAP_KINDS.includes(gap.kind)) {
        gapsValid = false;
        add('invalid_gap', `gap ${index} needs kind paused|sleep|interrupted`, { index });
        continue;
      }
      const gapStartMs = performanceTimeMs(gap.startedAt);
      const gapEndMs = performanceTimeMs(gap.endedAt);
      if (gapStartMs === null || gapEndMs === null) {
        gapsValid = false;
        add('invalid_gap', `gap ${index} needs zone-qualified startedAt and endedAt`, { index });
        continue;
      }
      if (gapEndMs <= gapStartMs) {
        gapsValid = false;
        add('invalid_gap', `gap ${index} has non-positive duration`, { index });
        continue;
      }
      if (startedAtMs !== null && endedAtMs !== null
        && (gapStartMs < startedAtMs || gapEndMs > endedAtMs)) {
        gapsValid = false;
        add('gap_out_of_window', `gap ${index} lies outside the window`, { index });
        continue;
      }
      parsedGaps.push({ index, kind: gap.kind, startMs: gapStartMs, endMs: gapEndMs, durationMs: gapEndMs - gapStartMs });
    }
    parsedGaps.sort((left, right) => left.startMs - right.startMs || left.endMs - right.endMs);
    for (let index = 1; index < parsedGaps.length; index += 1) {
      if (parsedGaps[index].startMs < parsedGaps[index - 1].endMs) {
        gapsValid = false;
        add('gap_overlap', 'gaps must not overlap', {
          previousIndex: parsedGaps[index - 1].index, index: parsedGaps[index].index,
        });
      }
    }
  }

  const gapSums = { pausedMs: 0, sleepGapMs: 0, interruptedMs: 0 };
  for (const gap of parsedGaps) {
    if (gap.kind === 'paused') gapSums.pausedMs += gap.durationMs;
    else if (gap.kind === 'sleep') gapSums.sleepGapMs += gap.durationMs;
    else gapSums.interruptedMs += gap.durationMs;
  }

  let wallMs = null;
  if (startedAtMs !== null && endedAtMs !== null && endedAtMs >= startedAtMs) wallMs = endedAtMs - startedAtMs;
  let accountingHolds = false;
  if (wallMs !== null && bucketsValid && gapsValid) {
    const bucketTotal = buckets.activeMs + buckets.pausedMs + buckets.sleepGapMs + buckets.interruptedMs;
    let holds = true;
    const pairs = [
      ['pausedMs', buckets.pausedMs, gapSums.pausedMs],
      ['sleepGapMs', buckets.sleepGapMs, gapSums.sleepGapMs],
      ['interruptedMs', buckets.interruptedMs, gapSums.interruptedMs],
    ];
    for (const [kind, bucketMs, gapsMs] of pairs) {
      if (bucketMs !== gapsMs) {
        holds = false;
        add('elapsed_accounting_mismatch', `${kind} does not equal the sum of recorded ${kind} gaps`, { kind, bucketMs, gapsMs });
      }
    }
    if (bucketTotal !== wallMs) {
      holds = false;
      add('elapsed_accounting_mismatch', 'activeMs + pausedMs + sleepGapMs + interruptedMs must equal wallMs', {
        kind: 'total', bucketTotalMs: bucketTotal, wallMs,
      });
    }
    accountingHolds = holds;
  } else if (wallMs !== null && bucketsValid && !gapsValid) {
    // Accounting cannot hold without a valid gap ledger; blockers already say why.
    accountingHolds = false;
  }

  if (wallMs !== null && bucketsValid && gapsValid && accountingHolds) {
    const shortWall = wallMs < windowDef.durationMs;
    const shortActive = buckets.activeMs < windowDef.durationMs;
    if (shortWall) {
      add('endurance_wall_time_short', `wall time is ${wallMs}ms, needs ${windowDef.durationMs}ms`, {
        wallMs, requiredDurationMs: windowDef.durationMs, remainingMs: windowDef.durationMs - wallMs,
      });
    }
    if (shortActive) {
      add('endurance_active_time_short', `active time is ${buckets.activeMs}ms, needs ${windowDef.durationMs}ms`, {
        activeMs: buckets.activeMs, requiredDurationMs: windowDef.durationMs, remainingMs: windowDef.durationMs - buckets.activeMs,
      });
    }
  }

  if (wallMs !== null && bucketsValid) {
    const gapsMs = gapSums.pausedMs + gapSums.sleepGapMs + gapSums.interruptedMs;
    gate.elapsed = {
      wallMs,
      activeMs: buckets.activeMs,
      pausedMs: buckets.pausedMs,
      sleepGapMs: buckets.sleepGapMs,
      interruptedMs: buckets.interruptedMs,
      gapsMs,
      gapCount: gaps.length,
      accountedMs: buckets.activeMs + buckets.pausedMs + buckets.sleepGapMs + buckets.interruptedMs,
      accountingHolds,
      remainingWallMs: Math.max(0, windowDef.durationMs - wallMs),
      remainingActiveMs: Math.max(0, windowDef.durationMs - buckets.activeMs),
    };
  }

  gate.status = statusFromBlockers(blockers);
  gate.met = gate.status === 'pass';
  if (gate.met) gate.elapsed.accountingHolds = true;
  return deepFreeze(gate);
}

/**
 * Evaluate one endurance evidence record against one real elapsed window.
 * The elapsed duration is derived only from startedAt/endedAt and the recorded
 * gap/bucket accounting. A sample count, checkpoint count or caller `durationMs`
 * field is never consulted.
 */
export function evaluatePerformanceEnduranceWindow(windowId, record, options = {}) {
  if (!isRecord(options)) throw new PerformanceEvidenceError('invalid-options', 'options must be an object');
  const windowDef = resolvePerformanceEnduranceWindow(windowId);
  const nowMs = performanceTimeMs(options.now);
  if (nowMs === null) throw new PerformanceEvidenceError('clock-required', 'evaluatePerformanceEnduranceWindow needs an injected now');
  let declaredAtMs = null;
  if (options.declaredAt !== undefined && options.declaredAt !== null) {
    declaredAtMs = performanceTimeMs(options.declaredAt);
    if (declaredAtMs === null) throw new PerformanceEvidenceError('invalid-declared-at', 'declaredAt must be a zone-qualified ISO time');
  }
  const maxAgeMs = options.maxEvidenceAgeMs ?? PERFORMANCE_LIMITS.defaultMaxEvidenceAgeMs;
  if (!Number.isFinite(maxAgeMs) || maxAgeMs <= 0) {
    throw new PerformanceEvidenceError('invalid-max-evidence-age', 'maxEvidenceAgeMs must be positive');
  }
  return buildEnduranceGate(windowDef, record, { nowMs, declaredAtMs, maxAgeMs });
}

/* ------------------------------------------------------------------------- */
/* Evaluation                                                                 */
/* ------------------------------------------------------------------------- */

function countByStatus(gates) {
  const counts = { total: gates.length, pass: 0, fail: 0, incomplete: 0, unverified: 0 };
  for (const gate of gates) counts[gate.status] += 1;
  return counts;
}

function verdictFromCriticalGates(criticalGates) {
  if (criticalGates.some((gate) => gate.status === 'fail')) return 'fail';
  if (criticalGates.some((gate) => gate.status === 'incomplete')) return 'incomplete';
  if (criticalGates.some((gate) => gate.status === 'unverified')) return 'unverified';
  return 'pass';
}

/**
 * Evaluate caller-supplied measured samples against a sealed predeclared budget.
 * `context` is an optional claim scope: when supplied, only evidence carrying
 * exactly that context can count. Without it each gate uses one context and the
 * report lists every context it used; contexts are never pooled.
 */
export function evaluatePerformanceEvidence(options = {}) {
  if (!isRecord(options)) throw new PerformanceEvidenceError('invalid-options', 'options must be an object');
  const nowMs = performanceTimeMs(options.now);
  if (nowMs === null) {
    throw new PerformanceEvidenceError('clock-required', 'evaluatePerformanceEvidence needs an injected now');
  }
  const budget = options.budget;
  const validation = validatePerformanceBudget(budget);
  if (!validation.ok) {
    throw new PerformanceEvidenceError('invalid-budget', 'budget failed validation', { blockers: validation.blockers });
  }
  const claimContext = options.context === undefined ? null : options.context;
  if (claimContext !== null && !PERFORMANCE_CONTEXTS.includes(claimContext)) {
    throw new PerformanceEvidenceError('invalid-context', 'context must be one of in_process, headless, packaged, network');
  }
  const evidence = options.evidence === undefined ? [] : options.evidence;
  if (!Array.isArray(evidence)) throw new PerformanceEvidenceError('invalid-evidence', 'evidence must be an array');
  if (evidence.length > PERFORMANCE_LIMITS.maxEvidenceRecords) {
    throw new PerformanceEvidenceError('evidence-limit-exceeded', `evidence exceeds ${PERFORMANCE_LIMITS.maxEvidenceRecords} records`);
  }
  const baseline = options.baseline === undefined ? null : options.baseline;
  if (baseline !== null && !Array.isArray(baseline)) {
    throw new PerformanceEvidenceError('invalid-baseline', 'baseline must be an array of evidence records or null');
  }
  const endurance = options.endurance === undefined ? [] : options.endurance;
  if (!Array.isArray(endurance)) throw new PerformanceEvidenceError('invalid-endurance', 'endurance must be an array');

  const excludedEvidence = [];
  const gates = [];
  const declaredAtMs = performanceTimeMs(budget.declaredAt);

  for (const definition of budget.budgets) {
    const gate = {
      gateId: definition.budgetId,
      gateType: 'budget',
      budgetId: definition.budgetId,
      windowId: null,
      title: definition.title,
      critical: definition.critical === true,
      statistic: definition.statistic,
      operator: definition.operator,
      threshold: definition.threshold,
      unit: definition.unit,
      minSamples: definition.minSamples,
      allowedContexts: [...definition.allowedContexts],
      context: null,
      evidenceId: null,
      status: 'incomplete',
      met: false,
      observed: summarizePerformanceSamples([]),
      statisticValue: null,
      blockers: [],
      comparison: null,
    };
    const blockers = gate.blockers;
    const add = (code, message, extra = {}, category = 'incomplete') => {
      blockers.push(makeBlocker(code, message, extra, category));
    };

    const forMetric = evidence.filter((record) => isRecord(record) && record.metricId === definition.budgetId);
    let scoped = forMetric;
    if (claimContext !== null) {
      scoped = forMetric.filter((record) => record.context === claimContext);
      for (const record of forMetric) {
        if (record.context !== claimContext) {
          excludedEvidence.push({
            evidenceId: isNonEmptyString(record.evidenceId) ? record.evidenceId : null,
            metricId: definition.budgetId,
            windowId: null,
            context: typeof record.context === 'string' ? record.context : null,
            reason: 'outside_claim_context',
          });
        }
      }
    }
    if (scoped.length === 0) {
      if (forMetric.length > 0 && claimContext !== null) {
        add('nonrepresentative_context', `no ${definition.budgetId} evidence in claim context ${claimContext}`, {
          claimContext,
          availableContexts: [...new Set(forMetric.map((record) => record.context))],
        });
      } else {
        add('missing_evidence', `no evidence record for ${definition.budgetId}`);
      }
      gate.status = statusFromBlockers(blockers);
      gates.push(deepFreeze(gate));
      continue;
    }
    if (scoped.length > 1) {
      add('duplicate_evidence', `multiple evidence records match ${definition.budgetId}`, {
        evidenceIds: scoped.map((record) => (isNonEmptyString(record.evidenceId) ? record.evidenceId : null)),
      });
      gate.status = statusFromBlockers(blockers);
      gates.push(deepFreeze(gate));
      continue;
    }

    const record = scoped[0];
    gate.evidenceId = isNonEmptyString(record.evidenceId) ? record.evidenceId : null;
    gate.context = typeof record.context === 'string' ? record.context : null;
    const validationResult = validateBudgetEvidenceRecord(record, definition, budget, nowMs, {});
    for (const blocker of validationResult.blockers) blockers.push(blocker);
    if (validationResult.summary) {
      gate.observed = validationResult.summary;
      gate.statisticValue = validationResult.summary[definition.statistic];
    }

    if (blockers.length === 0 && validationResult.summary) {
      const statisticValue = validationResult.summary[definition.statistic];
      if (statisticValue > definition.threshold) {
        add('threshold_exceeded', `${definition.statistic} ${statisticValue} ${definition.unit} exceeds threshold ${definition.threshold} ${definition.unit}`, {
          observedValue: statisticValue, threshold: definition.threshold, statistic: definition.statistic,
        }, 'fail');
      }

      // Baseline comparison: same hardware, fixture and context are required.
      if (baseline === null) {
        if (budget.requireBaseline) {
          add('baseline_missing', `${definition.budgetId} has no baseline evidence and the budget requires a baseline`);
          gate.comparison = { compared: false, reason: 'baseline_missing' };
        } else {
          gate.comparison = { compared: false, reason: 'baseline_not_provided' };
        }
      } else {
        const baselineForMetric = baseline.filter((entry) => isRecord(entry) && entry.metricId === definition.budgetId);
        if (baselineForMetric.length === 0) {
          if (budget.requireBaseline) add('baseline_missing', `no baseline record for ${definition.budgetId}`);
          gate.comparison = { compared: false, reason: 'baseline_missing' };
        } else {
          const sameContext = baselineForMetric.filter((entry) => entry.context === record.context);
          if (sameContext.length === 0) {
            add('baseline_context_mismatch', 'baseline evidence uses a different measurement context', {
              candidateContext: record.context,
              baselineContexts: [...new Set(baselineForMetric.map((entry) => entry.context))],
            });
            gate.comparison = { compared: false, reason: 'baseline_context_mismatch' };
          } else if (sameContext.length > 1) {
            add('duplicate_baseline_evidence', `multiple baseline records match ${definition.budgetId}`, {
              evidenceIds: sameContext.map((entry) => (isNonEmptyString(entry.evidenceId) ? entry.evidenceId : null)),
            });
            gate.comparison = { compared: false, reason: 'duplicate_baseline_evidence' };
          } else {
            const baselineRecord = sameContext[0];
            const baselineValidation = validateBudgetEvidenceRecord(baselineRecord, definition, budget, nowMs, {
              isBaseline: true,
              maxAgeMs: budget.maxBaselineAgeMs,
            });
            for (const blocker of baselineValidation.blockers) blockers.push(blocker);
            if (baselineValidation.blockers.length > 0 || !baselineValidation.summary) {
              gate.comparison = { compared: false, reason: 'baseline_evidence_invalid' };
            } else if (blockers.some((blocker) => blocker.category !== 'fail')) {
              gate.comparison = { compared: false, reason: 'candidate_evidence_blocked' };
            } else {
              const comparable = [];
              if (isRecord(record.environment) && isRecord(record.environment.hardware)
                && isRecord(baselineRecord.environment) && isRecord(baselineRecord.environment.hardware)) {
                if (hardwareSignature(record.environment.hardware) !== hardwareSignature(baselineRecord.environment.hardware)) {
                  comparable.push('hardware');
                  add('hardware_mismatch', 'baseline and candidate hardware differ', {
                    candidateHardware: record.environment.hardware,
                    baselineHardware: baselineRecord.environment.hardware,
                  });
                }
              }
              if (record.environment.fixtureId !== baselineRecord.environment.fixtureId) {
                comparable.push('fixture');
                add('fixture_mismatch', 'baseline and candidate fixtureId differ', {
                  candidateFixtureId: record.environment.fixtureId,
                  baselineFixtureId: baselineRecord.environment.fixtureId,
                });
              }
              if (comparable.length > 0) {
                gate.comparison = { compared: false, reason: 'not_comparable', mismatched: comparable };
              } else {
                const baselineValue = baselineValidation.summary[definition.statistic];
                const candidateValue = statisticValue;
                const allowedValue = baselineValue * (1 + budget.regressionThresholdPercent / 100);
                const exceeded = candidateValue > allowedValue;
                const regressionPercent = baselineValue === 0
                  ? null
                  : ((candidateValue - baselineValue) / baselineValue) * 100;
                gate.comparison = {
                  compared: true,
                  comparable: true,
                  baselineEvidenceId: isNonEmptyString(baselineRecord.evidenceId) ? baselineRecord.evidenceId : null,
                  candidateEvidenceId: gate.evidenceId,
                  statistic: definition.statistic,
                  baselineValue,
                  candidateValue,
                  allowedValue,
                  regressionThresholdPercent: budget.regressionThresholdPercent,
                  regressionPercent,
                  exceeded,
                  baselineObserved: baselineValidation.summary,
                };
                if (exceeded) {
                  add('regression_exceeded', `${definition.statistic} ${candidateValue} exceeds the baseline-regression allowance ${allowedValue}`, {
                    baselineValue,
                    candidateValue,
                    allowedValue,
                    regressionPercent,
                    regressionThresholdPercent: budget.regressionThresholdPercent,
                  }, 'fail');
                }
              }
            }
          }
        }
      }
    }

    gate.status = statusFromBlockers(blockers);
    gate.met = gate.status === 'pass';
    gates.push(deepFreeze(gate));
  }

  for (const windowId of budget.enduranceWindows) {
    const windowDef = resolvePerformanceEnduranceWindow(windowId);
    const forWindow = endurance.filter((record) => isRecord(record) && record.windowId === windowId);
    let scoped = forWindow;
    if (claimContext !== null) {
      scoped = forWindow.filter((record) => record.context === claimContext);
      for (const record of forWindow) {
        if (record.context !== claimContext) {
          excludedEvidence.push({
            evidenceId: isNonEmptyString(record.evidenceId) ? record.evidenceId : null,
            metricId: null,
            windowId,
            context: typeof record.context === 'string' ? record.context : null,
            reason: 'outside_claim_context',
          });
        }
      }
    }
    if (scoped.length === 0) {
      const blockers = [];
      if (forWindow.length > 0 && claimContext !== null) {
        blockers.push(makeBlocker('nonrepresentative_context', `no ${windowId} endurance evidence in claim context ${claimContext}`, {
          claimContext, availableContexts: [...new Set(forWindow.map((record) => record.context))],
        }));
      } else {
        blockers.push(makeBlocker('missing_endurance_evidence', `no endurance evidence record for ${windowId}`));
      }
      gates.push(deepFreeze({
        gateId: `endurance:${windowId}`,
        gateType: 'endurance',
        budgetId: null,
        windowId,
        title: windowDef.title,
        critical: true,
        threshold: null,
        unit: 'ms',
        statistic: 'elapsed',
        context: null,
        evidenceId: null,
        status: statusFromBlockers(blockers),
        met: false,
        requiredDurationMs: windowDef.durationMs,
        startedAt: null,
        endedAt: null,
        recordedAt: null,
        elapsed: emptyElapsed(),
        blockers,
      }));
      continue;
    }
    if (scoped.length > 1) {
      const blockers = [makeBlocker('duplicate_endurance_evidence', `multiple endurance records match ${windowId}`, {
        evidenceIds: scoped.map((record) => (isNonEmptyString(record.evidenceId) ? record.evidenceId : null)),
      })];
      gates.push(deepFreeze({
        gateId: `endurance:${windowId}`,
        gateType: 'endurance',
        budgetId: null,
        windowId,
        title: windowDef.title,
        critical: true,
        threshold: null,
        unit: 'ms',
        statistic: 'elapsed',
        context: null,
        evidenceId: null,
        status: 'incomplete',
        met: false,
        requiredDurationMs: windowDef.durationMs,
        startedAt: null,
        endedAt: null,
        recordedAt: null,
        elapsed: emptyElapsed(),
        blockers,
      }));
      continue;
    }
    gates.push(buildEnduranceGate(windowDef, scoped[0], {
      nowMs, declaredAtMs, maxAgeMs: budget.maxEvidenceAgeMs,
    }));
  }

  const criticalGates = gates.filter((gate) => gate.critical);
  const optionalGates = gates.filter((gate) => !gate.critical);
  const verdict = verdictFromCriticalGates(criticalGates);
  const criticalGateFailed = criticalGates.some((gate) => gate.status === 'fail');
  const blockers = [];
  for (const gate of criticalGates) {
    for (const blocker of gate.blockers) blockers.push({ ...blocker, gateId: gate.gateId });
  }
  const advisories = [];
  for (const gate of optionalGates) {
    for (const blocker of gate.blockers) advisories.push({ ...blocker, gateId: gate.gateId });
    if (gate.status === 'fail') {
      advisories.push({ gateId: gate.gateId, code: 'optional_budget_failed', category: 'advisory', message: `${gate.gateId} failed but is not a critical gate` });
    }
  }
  const optionalFailures = optionalGates.filter((gate) => gate.status !== 'pass')
    .map((gate) => ({ gateId: gate.gateId, status: gate.status }));
  const contextsUsed = [...new Set(gates.map((gate) => gate.context).filter((value) => typeof value === 'string'))].sort();
  const comparedGates = gates.filter((gate) => gate.comparison && gate.comparison.compared === true);
  const limitations = [
    'Pure evaluation only: nothing is measured and nothing is authenticated; samples, environment facts and provenance are caller attestations.',
    'A pass covers only the declared budgets and the contexts used in this report; it is not a packaged qualification unless the claim context is packaged.',
    'Threshold checks are not full R06 qualification: baseline comparison is only exercised when baseline evidence is supplied; real elapsed windows only when enduranceWindows are declared.',
    'Provenance sha256 values are shape-checked, not re-hashed against external files; the caller remains responsible for the source artifact.',
  ];
  if (claimContext === null) {
    limitations.push('No claim context was supplied: gate contexts may differ (see contextsUsed). Supply context:"packaged" for a packaged-candidate claim.');
  }
  if (baseline === null) limitations.push('No baseline evidence was supplied; the regression threshold was not exercised.');
  if (budget.enduranceWindows.length === 0) limitations.push('No real elapsed endurance window was declared; a pass does not satisfy 30m/2h/8h/24h/7d/14d.');
  if (!budget.requireBaseline) limitations.push('requireBaseline is false; a pass does not assert absence of regression without baseline evidence.');

  const report = {
    schema: PERFORMANCE_EVALUATION_SCHEMA,
    version: PERFORMANCE_VERSION,
    evaluatedAt: new Date(nowMs).toISOString(),
    evaluatedAtMs: nowMs,
    budgetId: budget.budgetId,
    budgetDigest: budget.digest,
    budgetDeclaredAt: budget.declaredAt,
    claimContext,
    verdict,
    passed: verdict === 'pass',
    releaseBlocked: verdict !== 'pass',
    criticalGateFailed,
    allDeclaredGatesPassed: gates.every((gate) => gate.status === 'pass'),
    counts: {
      gates: gates.length,
      critical: countByStatus(criticalGates),
      optional: countByStatus(optionalGates),
    },
    gates,
    blockers,
    advisories,
    optionalFailures,
    excludedEvidence,
    contextsUsed,
    baseline: {
      provided: baseline !== null,
      requireBaseline: budget.requireBaseline,
      comparedGates: comparedGates.length,
    },
    limitations,
  };
  const reportDigest = `sha256:${sha256Hex(canonicalJson(report))}`;
  return deepFreeze({ ...report, reportDigest });
}
