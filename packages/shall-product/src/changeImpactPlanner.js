// Deterministic change-impact and conflict-prediction planner (PURE, unwired).
//
// Task: DEVICE-B-CHANGE-IMPACT-PLANNER · tree tree-5b69afa374319480
//
// Closes change-impact / conflict prediction BEFORE assignment. Given proposed
// changes/tasks, a caller-supplied repository graph, shared component map and
// the current ownership / worktree / queue snapshot, it predicts:
//
//   - per-task impact closure: direct files + reverse dependents (transitive)
//     + tests + public interfaces/contracts + schema/config/lockfile boundary
//     touches + owning packages;
//   - likely overlap with other proposed tasks;
//   - likely overlap with active worktrees, queued tasks and claims;
//   - an additive risk score with every factor visible;
//   - conflict pairs and connected conflict groups;
//   - shared-file ownership needs;
//   - dependency ordering (A before B when B depends on A's interface/file);
//   - a deterministic schedule (dependency waves, hard-conflict separation)
//     and required coordination (contract-first, split files, migration order,
//     lockfile single-writer, rebase order, ...);
//   - confidence / unknown fields;
//   - warnings for missing paths and unknown graph data. Missing data is
//     FAIL-CLOSED: it is never silently zero and never a clean bill of health.
//
// It never authorizes a merge, an assignment or any mutation, and never claims
// that an actual conflict occurred. Every conflict is a prediction:
// `predictionOnly: true`, `conflictObserved: false`.
//
// Purity / determinism
// --------------------
//   - ZERO imports. No filesystem, subprocess, network, timers, randomness or
//     ambient clock globals. `now` is injected and required. Date is used
//     only to parse the injected timestamp and to format ISO strings.
//   - Inputs are never mutated; deeply frozen inputs are accepted.
//   - Output is deeply frozen and contains no Date instances.
//   - All arrays are emitted in a total, input-order-independent order, and
//     JSON.stringify(plan) is byte-identical for reordered-but-equivalent
//     input arrays.
//   - sideEffects: false is always present.
//
// Input shape
// -----------
//   now: Date | ISO string | epoch milliseconds, REQUIRED.
//
//   changes: [{
//     id: string (required, unique),
//     taskId?: string,               // defaults to id; changes sharing a
//                                    // taskId are merged into one task
//     declaredFiles?: string[], files?: string[],   // `files` is an alias
//     estimatedFiles?: string[],     // uncertain; lowers confidence
//     tests?: string[],
//     interfaces?: (string | { id?, name?, path?, file? })[],
//     schemaTouches?: (string | { id?, name?, path?, file? })[],  // aliases:
//                                    // schema, migrations, migration
//     touchesSchema?: boolean, touchesMigration?: boolean,
//     configFiles?: string[], config?: string[], touchesConfig?: boolean,
//     lockfiles?: string[], lockfile?: string|string[],
//     touchesLockfile?: boolean,
//     dependsOn?: string[],          // other taskIds (or interface ids)
//     dependsOnInterfaces?: string[], dependsOnFiles?: string[]
//   }]
//
//   graph: {
//     complete?: boolean,            // false => partial graph => hold
//     knownFiles?: string[],         // nodes with no (or not yet given) edges
//     edges: [
//       { from, to, type }           // type: imports|import|deps|dependsOn|
//                                    //       tests|test|package|interface
//       { from, imports: [...] }     // inline form is also accepted
//     ],
//     files?: { [file]: { imports?, deps?, tests?, package?,
//                         interfaces?, dependents?  // reverse: these depend on file
//     } },
//     sharedComponents?: ...         // see below
//   }
//   `dependsOn`/`imports` edges point from the importer to the dependency.
//   `tests` edges point from a source file to the test file that covers it.
//   `package` edges point from a file to its package name or package.json.
//   `interface` edges point from a file to the interface id it exposes.
//   `dependents` lists files that depend on the key file (reverse edge).
//
//   sharedComponents (also accepted at top level or under ownership):
//     [ { id, files: [...], consumers?: [...], owners?: [...] } ]
//     or { [id]: { files: [...], ... } }
//     or { [file]: { id?, consumers?, ... } }
//
//   ownership: {
//     activeWorktrees?: [{ id?, taskId?, taskIds?, writer?, branch?,
//                          baseSha?, changedFiles: [...] }],
//     queues?: [ same shape ],       // aliases: queue, queued, pending
//     claims?: [{ path, taskId?, writer? }],   // aliases: assignments, owners
//     historicalConflictRates?: ...  // optional, caller-supplied actuals only
//   }
//   An omitted ownership snapshot is treated as UNKNOWN (blocking), never as
//   "no other work". Pass { activeWorktrees: [], queues: [] } to assert none.
//
//   historicalConflictRates entries (all require rate 0..1 AND samples >= 1):
//     [ { taskId, rate, samples } | { path, rate, samples }
//       | { pair: [a,b], rate, samples } ]
//     or { [taskId|path|'a|b']: { rate, samples } }
//     or { byTask: {...}, byFile: {...}, byPair: {...} }
//   Rates are never invented. Absent rates leave the factor `unavailable`
//   (points null) and widen risk.ceiling; they are not counted as zero.
//
//   policy: optional overrides for maxTraversalDepth, maxClosureFiles,
//   risk.weights, risk.thresholds, risk.fanoutPointsPerDependent and
//   confidence thresholds. Unknown policy fields are rejected. There is no
//   policy flag that can authorize a merge; attempts are rejected.
//
// Output
// ------
//   { schema, kind, generatedAt, now, sideEffects: false, advisoryOnly: true,
//     predictionOnly: true, conflictObserved: false, authorization, status,
//     tasks, conflictPairs, conflictGroups, ownershipConflicts,
//     sharedFileOwnership, sharedComponents, coordination, scheduling,
//     dependencyOrder, taskOrder, warnings, unknowns, confidence, dataQuality,
//     summary, counts, limits, policy }
//
// status: 'planned' | 'needs_verification' | 'needs_resolution' | 'needs_input'
// scheduling.strategy: 'parallel' | 'parallel_with_coordination' |
//   'parallel_in_waves' | 'sequential' | 'hold_for_verification' |
//   'resolve_cycles_first' | 'needs_input'

export const CHANGE_IMPACT_PLAN_SCHEMA = 'shall.change-impact-plan.v1';
export const CHANGE_IMPACT_POLICY_SCHEMA = 'shall.change-impact-policy.v1';

/* ------------------------------------------------------------------------- */
/* Errors, primitives and ordering helpers.                                   */
/* ------------------------------------------------------------------------- */

export class ChangeImpactPlannerError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ChangeImpactPlannerError';
    this.code = code;
  }
}

function fail(code, message) {
  throw new ChangeImpactPlannerError(code, message);
}

function invariant(condition, code, message) {
  if (!condition) fail(code, message);
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function compareStrings(a, b) {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

function sortedUniqueStrings(values) {
  return Array.from(new Set(values)).sort(compareStrings);
}

function clamp(value, min, max) {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function round4(value) {
  return Math.round(value * 10000) / 10000;
}

function deepFreeze(value) {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const key of Object.keys(value)) deepFreeze(value[key]);
  return value;
}

function toRawArray(value) {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

function firstDefined(object, keys) {
  for (const key of keys) {
    if (object[key] !== undefined && object[key] !== null) return object[key];
  }
  return undefined;
}

function insertSortedSortedArray(array, value) {
  let lo = 0;
  let hi = array.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (compareStrings(array[mid], value) < 0) lo = mid + 1;
    else hi = mid;
  }
  array.splice(lo, 0, value);
}

function intersectSorted(a, b) {
  const out = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      out.push(a[i]);
      i += 1;
      j += 1;
    } else if (a[i] < b[j]) i += 1;
    else j += 1;
  }
  return out;
}

function sortedObjectFromEntries(entries) {
  const keys = entries.map((entry) => entry[0]).sort(compareStrings);
  const out = {};
  for (const key of keys) out[key] = entries.find((entry) => entry[0] === key)[1];
  return out;
}

function looksLikePath(value) {
  return value.includes('/') || value.includes('\\') || /\.[A-Za-z0-9]+$/.test(value);
}

/* ------------------------------------------------------------------------- */
/* Policy.                                                                    */
/* ------------------------------------------------------------------------- */

const DEFAULT_WEIGHTS = Object.freeze({
  active_ownership_overlap: 25,
  config_boundary: 6,
  dependency_cycle: 20,
  direct_file_overlap: 25,
  historical_conflict_rate: 30,
  impact_overlap: 12,
  interface_overlap: 20,
  interface_touch: 8,
  lockfile_boundary: 20,
  queued_ownership_overlap: 12,
  reverse_dependent_fanout: 10,
  schema_boundary: 18,
  shared_component: 15,
  unknown_impact: 15,
});

const FACTOR_LABELS = Object.freeze({
  active_ownership_overlap: 'Touches files owned by an active worktree or claim',
  config_boundary: 'Touches configuration files',
  dependency_cycle: 'Participates in a dependency cycle',
  direct_file_overlap: 'Direct file overlap with another proposed task',
  historical_conflict_rate: 'Caller-supplied historical conflict rate',
  impact_overlap: 'Impact-closure overlap without a direct file overlap',
  interface_overlap: 'Shares a public interface/contract with another task',
  interface_touch: 'Touches a public interface/contract',
  lockfile_boundary: 'Touches a lockfile',
  queued_ownership_overlap: 'Touches files owned by a queued task',
  reverse_dependent_fanout: 'Reverse-dependent fan-out',
  schema_boundary: 'Touches schema or a migration',
  shared_component: 'Touches a shared component',
  unknown_impact: 'Impact data is incomplete (fail-closed charge)',
});

const WEIGHT_CODES = Object.freeze(Object.keys(DEFAULT_WEIGHTS).sort(compareStrings));

export const CHANGE_IMPACT_POLICY = deepFreeze({
  schema: CHANGE_IMPACT_POLICY_SCHEMA,
  maxTraversalDepth: 16,
  maxClosureFiles: 5000,
  risk: {
    weights: { ...DEFAULT_WEIGHTS },
    thresholds: { medium: 25, high: 50 },
    fanoutPointsPerDependent: 2,
  },
  confidence: { high: 0.75, medium: 0.5, low: 0.25 },
});

function validateNonNegativeInteger(value, label, max) {
  invariant(
    typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= max,
    'invalid_policy',
    `${label} must be an integer between 0 and ${max}.`,
  );
  return value;
}

/**
 * Resolve caller overrides against the frozen default policy. Unknown fields
 * are rejected so a misspelled safety knob cannot quietly do nothing; there is
 * deliberately no flag that authorizes merges or automatic approval.
 */
export function resolveChangeImpactPolicy(overrides = {}) {
  if (overrides === null || overrides === undefined) overrides = {};
  invariant(isRecord(overrides), 'invalid_policy', 'policy must be a plain object.');

  const allowedTop = ['schema', 'maxTraversalDepth', 'maxClosureFiles', 'risk', 'confidence'];
  for (const key of Object.keys(overrides)) {
    if (!allowedTop.includes(key)) {
      fail('invalid_policy', `Unknown policy field "${key}". There is no policy flag that authorizes merges or approval.`);
    }
  }
  if (overrides.schema !== undefined && overrides.schema !== CHANGE_IMPACT_POLICY_SCHEMA) {
    fail('invalid_policy', `Unsupported policy schema "${String(overrides.schema)}".`);
  }

  const depth = validateNonNegativeInteger(
    overrides.maxTraversalDepth === undefined ? CHANGE_IMPACT_POLICY.maxTraversalDepth : overrides.maxTraversalDepth,
    'maxTraversalDepth',
    64,
  );
  const files = overrides.maxClosureFiles === undefined ? CHANGE_IMPACT_POLICY.maxClosureFiles : overrides.maxClosureFiles;
  invariant(
    typeof files === 'number' && Number.isInteger(files) && files >= 1 && files <= 100000,
    'invalid_policy',
    'maxClosureFiles must be an integer between 1 and 100000.',
  );

  const riskIn = overrides.risk === undefined ? {} : overrides.risk;
  invariant(isRecord(riskIn), 'invalid_policy', 'policy.risk must be a plain object.');
  for (const key of Object.keys(riskIn)) {
    if (!['weights', 'thresholds', 'fanoutPointsPerDependent'].includes(key)) {
      fail('invalid_policy', `Unknown policy.risk field "${key}".`);
    }
  }
  const weightsIn = riskIn.weights === undefined ? {} : riskIn.weights;
  invariant(isRecord(weightsIn), 'invalid_policy', 'policy.risk.weights must be a plain object.');
  for (const key of Object.keys(weightsIn)) {
    if (!WEIGHT_CODES.includes(key)) fail('invalid_policy', `Unknown risk weight "${key}".`);
  }
  const weights = {};
  for (const code of WEIGHT_CODES) {
    const value = weightsIn[code] === undefined ? DEFAULT_WEIGHTS[code] : weightsIn[code];
    invariant(
      typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 100,
      'invalid_policy',
      `risk.weights.${code} must be an integer between 0 and 100.`,
    );
    weights[code] = value;
  }

  const thresholdsIn = riskIn.thresholds === undefined ? {} : riskIn.thresholds;
  invariant(isRecord(thresholdsIn), 'invalid_policy', 'policy.risk.thresholds must be a plain object.');
  for (const key of Object.keys(thresholdsIn)) {
    if (!['medium', 'high'].includes(key)) fail('invalid_policy', `Unknown risk threshold "${key}".`);
  }
  const medium = thresholdsIn.medium === undefined ? CHANGE_IMPACT_POLICY.risk.thresholds.medium : thresholdsIn.medium;
  const high = thresholdsIn.high === undefined ? CHANGE_IMPACT_POLICY.risk.thresholds.high : thresholdsIn.high;
  invariant(
    typeof medium === 'number' && Number.isFinite(medium) && medium >= 0 && medium <= 100,
    'invalid_policy',
    'risk.thresholds.medium must be a number between 0 and 100.',
  );
  invariant(
    typeof high === 'number' && Number.isFinite(high) && high >= 0 && high <= 100,
    'invalid_policy',
    'risk.thresholds.high must be a number between 0 and 100.',
  );
  invariant(medium <= high, 'invalid_policy', 'risk.thresholds.medium must be <= high.');

  const fanout = riskIn.fanoutPointsPerDependent === undefined
    ? CHANGE_IMPACT_POLICY.risk.fanoutPointsPerDependent
    : riskIn.fanoutPointsPerDependent;
  invariant(
    typeof fanout === 'number' && Number.isInteger(fanout) && fanout >= 0 && fanout <= 50,
    'invalid_policy',
    'risk.fanoutPointsPerDependent must be an integer between 0 and 50.',
  );

  const confidenceIn = overrides.confidence === undefined ? {} : overrides.confidence;
  invariant(isRecord(confidenceIn), 'invalid_policy', 'policy.confidence must be a plain object.');
  for (const key of Object.keys(confidenceIn)) {
    if (!['high', 'medium', 'low'].includes(key)) fail('invalid_policy', `Unknown confidence threshold "${key}".`);
  }
  const confidence = {};
  for (const key of ['low', 'medium', 'high']) {
    const value = confidenceIn[key] === undefined ? CHANGE_IMPACT_POLICY.confidence[key] : confidenceIn[key];
    invariant(
      typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1,
      'invalid_policy',
      `confidence.${key} must be a number between 0 and 1.`,
    );
    confidence[key] = value;
  }
  invariant(
    confidence.low <= confidence.medium && confidence.medium <= confidence.high,
    'invalid_policy',
    'confidence thresholds must satisfy low <= medium <= high.',
  );

  return deepFreeze({
    schema: CHANGE_IMPACT_POLICY_SCHEMA,
    maxTraversalDepth: depth,
    maxClosureFiles: files,
    risk: { weights, thresholds: { medium, high }, fanoutPointsPerDependent: fanout },
    confidence,
  });
}

/* ------------------------------------------------------------------------- */
/* Warning / unknown collection context.                                      */
/* ------------------------------------------------------------------------- */

function createContext() {
  return { warnings: [], unknowns: [] };
}

function addWarning(ctx, code, message, extra = {}) {
  ctx.warnings.push({ code, message, ...extra });
}

function addUnknown(ctx, code, detail, extra = {}) {
  ctx.unknowns.push({ code, detail, ...extra });
}

function finalizeWarnings(warnings) {
  const seen = new Set();
  const out = [];
  for (const warning of warnings) {
    const key = JSON.stringify(warning);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(warning);
  }
  out.sort((a, b) =>
    compareStrings(a.code, b.code)
    || compareStrings(a.taskId ?? '', b.taskId ?? '')
    || compareStrings(a.path ?? '', b.path ?? '')
    || compareStrings(a.where ?? '', b.where ?? '')
    || compareStrings(a.message, b.message));
  return out;
}

function finalizeUnknowns(unknowns) {
  const seen = new Set();
  const out = [];
  for (const unknown of unknowns) {
    const key = JSON.stringify(unknown);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(unknown);
  }
  out.sort((a, b) =>
    compareStrings(a.code, b.code)
    || compareStrings(a.scope ?? '', b.scope ?? '')
    || compareStrings(a.taskId ?? '', b.taskId ?? '')
    || compareStrings(a.path ?? '', b.path ?? '')
    || compareStrings(a.detail, b.detail)
    || Number(Boolean(b.blocking)) - Number(Boolean(a.blocking)));
  return out;
}

/* ------------------------------------------------------------------------- */
/* Path normalization.                                                        */
/* ------------------------------------------------------------------------- */

function normalizePathValue(raw, where, ctx) {
  if (typeof raw !== 'string') {
    addWarning(ctx, 'invalid_path', `Path entry at ${where} is not a string.`, { where });
    addUnknown(ctx, 'invalid_path', `Non-string path entry at ${where}.`, { blocking: true, where });
    return null;
  }
  let s = raw.trim();
  if (s === '') {
    addWarning(ctx, 'empty_path', `Empty path at ${where}.`, { where });
    addUnknown(ctx, 'empty_path', `Empty path at ${where}.`, { blocking: true, where });
    return null;
  }
  s = s.replace(/\\/g, '/').replace(/\/{2,}/g, '/');
  while (s.startsWith('./')) s = s.slice(2);
  if (s.startsWith('/') || /^[A-Za-z]:\//.test(s)) {
    addWarning(ctx, 'absolute_path', `Absolute path at ${where} is not allowed: ${raw}`, { where, path: raw });
    addUnknown(ctx, 'absolute_path', `Absolute path at ${where}: ${raw}`, { blocking: true, where, path: raw });
    return null;
  }
  const parts = s.split('/');
  if (parts.includes('..') || parts.includes('.')) {
    addWarning(ctx, 'path_traversal', `Path at ${where} contains a dot segment: ${raw}`, { where, path: raw });
    addUnknown(ctx, 'path_traversal', `Dot segment in path at ${where}: ${raw}`, { blocking: true, where, path: raw });
    return null;
  }
  if (s.endsWith('/') || /[*?{}[\]]/.test(s)) {
    addWarning(
      ctx,
      'unexpanded_path',
      `Path at ${where} is a directory or glob and cannot be expanded by this pure planner: ${raw}`,
      { where, path: raw },
    );
    addUnknown(ctx, 'unexpanded_path', `Unexpanded path at ${where}: ${raw}`, { blocking: true, where, path: raw });
    return null;
  }
  return s;
}

function normalizePathList(rawValues, where, ctx) {
  const out = [];
  for (let i = 0; i < rawValues.length; i += 1) {
    let item = rawValues[i];
    if (isRecord(item)) {
      const candidate = item.path ?? item.file;
      if (typeof candidate === 'string') item = candidate;
    }
    if (typeof item !== 'string') {
      addWarning(ctx, 'invalid_path', `Path entry at ${where}[${i}] is not a string.`, { where });
      addUnknown(ctx, 'invalid_path', `Non-string path entry at ${where}[${i}].`, { blocking: true, where });
      continue;
    }
    const normalized = normalizePathValue(item, `${where}[${i}]`, ctx);
    if (normalized !== null) out.push(normalized);
  }
  return sortedUniqueStrings(out);
}

/* ------------------------------------------------------------------------- */
/* Change / task normalization.                                               */
/* ------------------------------------------------------------------------- */

function normalizeInterfaceEntries(rawValues, where, ctx) {
  const ids = [];
  const files = [];
  for (let i = 0; i < rawValues.length; i += 1) {
    const item = rawValues[i];
    if (typeof item === 'string') {
      const trimmed = item.trim();
      if (trimmed === '') {
        addWarning(ctx, 'invalid_interface', `Empty interface id at ${where}[${i}].`, { where });
        continue;
      }
      ids.push(trimmed);
      continue;
    }
    if (isRecord(item)) {
      const idRaw = item.id ?? item.name ?? item.interface ?? item.contract;
      let id = typeof idRaw === 'string' && idRaw.trim() !== '' ? idRaw.trim() : null;
      const pathRaw = item.path ?? item.file;
      let path = null;
      if (typeof pathRaw === 'string') path = normalizePathValue(pathRaw, `${where}[${i}].path`, ctx);
      if (id === null) id = path;
      if (id !== null) ids.push(id);
      else addWarning(ctx, 'invalid_interface', `Interface entry at ${where}[${i}] has no id or path.`, { where });
      if (path !== null) files.push(path);
      continue;
    }
    addWarning(ctx, 'invalid_interface', `Interface entry at ${where}[${i}] is not a string or object.`, { where });
  }
  return { interfaces: sortedUniqueStrings(ids), files: sortedUniqueStrings(files) };
}

function normalizeSchemaEntries(rawValues, where, ctx) {
  const touches = [];
  const files = [];
  for (let i = 0; i < rawValues.length; i += 1) {
    const item = rawValues[i];
    if (typeof item === 'string') {
      const trimmed = item.trim();
      if (trimmed === '') {
        addWarning(ctx, 'invalid_schema_target', `Empty schema target at ${where}[${i}].`, { where });
        continue;
      }
      touches.push(trimmed);
      if (looksLikePath(trimmed)) {
        const path = normalizePathValue(trimmed, `${where}[${i}]`, ctx);
        if (path !== null) files.push(path);
      }
      continue;
    }
    if (isRecord(item)) {
      const idRaw = item.id ?? item.name ?? item.table ?? item.target;
      const id = typeof idRaw === 'string' && idRaw.trim() !== '' ? idRaw.trim() : null;
      const pathRaw = item.path ?? item.file;
      let path = null;
      if (typeof pathRaw === 'string') path = normalizePathValue(pathRaw, `${where}[${i}].path`, ctx);
      const label = id ?? path;
      if (label !== null) touches.push(label);
      else addWarning(ctx, 'invalid_schema_target', `Schema entry at ${where}[${i}] has no id or path.`, { where });
      if (path !== null) files.push(path);
      continue;
    }
    addWarning(ctx, 'invalid_schema_target', `Schema entry at ${where}[${i}] is not a string or object.`, { where });
  }
  return { schemaTouches: sortedUniqueStrings(touches), schemaFiles: sortedUniqueStrings(files) };
}

function normalizeStringRefs(rawValues, where, ctx) {
  const out = [];
  for (let i = 0; i < rawValues.length; i += 1) {
    let item = rawValues[i];
    if (isRecord(item)) item = item.taskId ?? item.id ?? item.interface ?? item.ref;
    if (typeof item !== 'string' || item.trim() === '') {
      addWarning(ctx, 'invalid_reference', `Reference at ${where}[${i}] is not a non-empty string.`, { where });
      continue;
    }
    out.push(item.trim());
  }
  return sortedUniqueStrings(out);
}

function readDeclaredFileValues(raw) {
  return [...toRawArray(raw.declaredFiles), ...toRawArray(raw.files)];
}

function normalizeChange(raw, index, ctx) {
  invariant(isRecord(raw), 'invalid_change', `changes[${index}] must be an object.`);
  invariant(typeof raw.id === 'string' && raw.id.trim() !== '', 'invalid_change', `changes[${index}].id must be a non-empty string.`);
  const id = raw.id.trim();
  let taskId = id;
  if (raw.taskId !== undefined && raw.taskId !== null) {
    invariant(
      typeof raw.taskId === 'string' && raw.taskId.trim() !== '',
      'invalid_change',
      `changes[${index}].taskId must be a non-empty string when supplied.`,
    );
    taskId = raw.taskId.trim();
  }
  const where = `change:${id}`;

  const declaredFiles = normalizePathList(readDeclaredFileValues(raw), `${where}.declaredFiles`, ctx);
  const estimatedFiles = normalizePathList(toRawArray(raw.estimatedFiles), `${where}.estimatedFiles`, ctx);

  const tests = normalizePathList(toRawArray(raw.tests), `${where}.tests`, ctx);

  const interfaceInfo = normalizeInterfaceEntries(toRawArray(raw.interfaces), `${where}.interfaces`, ctx);

  const schemaValues = [
    ...toRawArray(raw.schemaTouches),
    ...toRawArray(raw.schema),
    ...toRawArray(raw.migrations),
    ...toRawArray(raw.migration),
  ];
  const schemaInfo = normalizeSchemaEntries(schemaValues, `${where}.schemaTouches`, ctx);
  const schemaFlag = raw.touchesSchema === true || raw.touchesMigration === true || raw.schemaChange === true;

  const configFiles = normalizePathList(
    [...toRawArray(raw.configFiles), ...toRawArray(raw.config)],
    `${where}.configFiles`,
    ctx,
  );
  const configFlag = raw.touchesConfig === true || raw.configChange === true;

  const lockfiles = normalizePathList(
    [...toRawArray(raw.lockfiles), ...toRawArray(raw.lockfile)],
    `${where}.lockfiles`,
    ctx,
  );
  const lockfileFlag = raw.touchesLockfile === true || raw.lockfileChange === true;

  const explicitDependsOn = normalizeStringRefs(
    toRawArray(raw.dependsOn).length ? toRawArray(raw.dependsOn) : toRawArray(raw.dependsOnTasks),
    `${where}.dependsOn`,
    ctx,
  );
  const explicitDependsOnInterfaces = normalizeStringRefs(
    [
      ...toRawArray(raw.dependsOnInterfaces),
      ...toRawArray(raw.requiresInterfaces),
      ...toRawArray(raw.consumesInterfaces),
    ],
    `${where}.dependsOnInterfaces`,
    ctx,
  );
  const explicitDependsOnFiles = normalizePathList(
    [...toRawArray(raw.dependsOnFiles), ...toRawArray(raw.requiresFiles)],
    `${where}.dependsOnFiles`,
    ctx,
  );

  let boundaryPathUnknown = false;
  if (schemaFlag && schemaInfo.schemaTouches.length === 0) {
    boundaryPathUnknown = true;
    addWarning(ctx, 'schema_flag_without_path', `Change ${id} declares a schema touch without naming a target.`, { taskId, where });
    addUnknown(ctx, 'boundary_path_unknown', `Change ${id} declares a schema touch without naming a target.`, { blocking: true, scope: 'task', taskId });
  }
  if (configFlag && configFiles.length === 0) {
    boundaryPathUnknown = true;
    addWarning(ctx, 'config_flag_without_path', `Change ${id} declares a config touch without naming a file.`, { taskId, where });
    addUnknown(ctx, 'boundary_path_unknown', `Change ${id} declares a config touch without naming a file.`, { blocking: true, scope: 'task', taskId });
  }
  if (lockfileFlag && lockfiles.length === 0) {
    boundaryPathUnknown = true;
    addWarning(ctx, 'locks_flag_without_path', `Change ${id} declares a lockfile touch without naming a file.`, { taskId, where });
    addUnknown(ctx, 'boundary_path_unknown', `Change ${id} declares a lockfile touch without naming a file.`, { blocking: true, scope: 'task', taskId });
  }

  return {
    id,
    taskId,
    declaredFiles,
    estimatedFiles,
    tests,
    interfaces: interfaceInfo.interfaces,
    interfaceFiles: interfaceInfo.files,
    schemaTouches: schemaInfo.schemaTouches,
    schemaFiles: schemaInfo.schemaFiles,
    schemaFlag,
    configFiles,
    configFlag,
    lockfiles,
    lockfileFlag,
    explicitDependsOn,
    explicitDependsOnInterfaces,
    explicitDependsOnFiles,
    boundaryPathUnknown,
  };
}

function unionSorted(...lists) {
  const out = [];
  for (const list of lists) {
    for (const item of list) out.push(item);
  }
  return sortedUniqueStrings(out);
}

function normalizeTasks(changesRaw, ctx) {
  const byTask = new Map();
  const seenChangeIds = new Set();
  for (let i = 0; i < changesRaw.length; i += 1) {
    const change = normalizeChange(changesRaw[i], i, ctx);
    if (seenChangeIds.has(change.id)) fail('duplicate_change_id', `Duplicate change id "${change.id}".`);
    seenChangeIds.add(change.id);

    let acc = byTask.get(change.taskId);
    if (!acc) {
      acc = {
        taskId: change.taskId,
        changeIds: [],
        declaredFiles: [],
        estimatedFiles: [],
        tests: [],
        interfaces: [],
        interfaceFiles: [],
        schemaTouches: [],
        schemaFiles: [],
        schemaFlag: false,
        configFiles: [],
        configFlag: false,
        lockfiles: [],
        lockfileFlag: false,
        explicitDependsOn: [],
        explicitDependsOnInterfaces: [],
        explicitDependsOnFiles: [],
        boundaryPathUnknown: false,
      };
      byTask.set(change.taskId, acc);
    }
    acc.changeIds.push(change.id);
    acc.declaredFiles = unionSorted(acc.declaredFiles, change.declaredFiles);
    acc.estimatedFiles = unionSorted(acc.estimatedFiles, change.estimatedFiles);
    acc.tests = unionSorted(acc.tests, change.tests);
    acc.interfaces = unionSorted(acc.interfaces, change.interfaces);
    acc.interfaceFiles = unionSorted(acc.interfaceFiles, change.interfaceFiles);
    acc.schemaTouches = unionSorted(acc.schemaTouches, change.schemaTouches);
    acc.schemaFiles = unionSorted(acc.schemaFiles, change.schemaFiles);
    acc.schemaFlag = acc.schemaFlag || change.schemaFlag;
    acc.configFiles = unionSorted(acc.configFiles, change.configFiles);
    acc.configFlag = acc.configFlag || change.configFlag;
    acc.lockfiles = unionSorted(acc.lockfiles, change.lockfiles);
    acc.lockfileFlag = acc.lockfileFlag || change.lockfileFlag;
    acc.explicitDependsOn = unionSorted(acc.explicitDependsOn, change.explicitDependsOn);
    acc.explicitDependsOnInterfaces = unionSorted(acc.explicitDependsOnInterfaces, change.explicitDependsOnInterfaces);
    acc.explicitDependsOnFiles = unionSorted(acc.explicitDependsOnFiles, change.explicitDependsOnFiles);
    acc.boundaryPathUnknown = acc.boundaryPathUnknown || change.boundaryPathUnknown;
  }

  const tasks = [];
  for (const taskId of Array.from(byTask.keys()).sort(compareStrings)) {
    const acc = byTask.get(taskId);
    const directFiles = unionSorted(acc.declaredFiles, acc.estimatedFiles);
    tasks.push({
      taskId,
      changeIds: sortedUniqueStrings(acc.changeIds),
      declaredFiles: acc.declaredFiles,
      estimatedFiles: acc.estimatedFiles,
      directFiles,
      tests: acc.tests,
      interfaces: acc.interfaces,
      interfaceFiles: acc.interfaceFiles,
      schemaTouches: acc.schemaTouches,
      schemaFiles: acc.schemaFiles,
      schemaFlag: acc.schemaFlag,
      configFiles: acc.configFiles,
      configFlag: acc.configFlag,
      lockfiles: acc.lockfiles,
      lockfileFlag: acc.lockfileFlag,
      explicitDependsOn: acc.explicitDependsOn,
      explicitDependsOnInterfaces: acc.explicitDependsOnInterfaces,
      explicitDependsOnFiles: acc.explicitDependsOnFiles,
      boundaryPathUnknown: acc.boundaryPathUnknown,
    });
  }
  return tasks;
}

/* ------------------------------------------------------------------------- */
/* Repository graph index.                                                    */
/* ------------------------------------------------------------------------- */

const EDGE_TYPE_ALIASES = Object.freeze({
  import: 'dependsOn',
  imports: 'dependsOn',
  deps: 'dependsOn',
  dep: 'dependsOn',
  dependencies: 'dependsOn',
  dependency: 'dependsOn',
  dependson: 'dependsOn',
  depends: 'dependsOn',
  tests: 'tests',
  test: 'tests',
  testfiles: 'tests',
  package: 'package',
  packages: 'package',
  interface: 'interface',
  interfaces: 'interface',
  contract: 'interface',
  contracts: 'interface',
});

function normalizeEdgeType(raw) {
  if (typeof raw !== 'string') return null;
  return EDGE_TYPE_ALIASES[raw.trim().toLowerCase()] ?? null;
}

function createGraphIndex() {
  return {
    status: 'unavailable',
    nodes: new Set(),
    dependsOn: new Map(),
    dependents: new Map(),
    testsByFile: new Map(),
    packagesByFile: new Map(),
    interfaceByFile: new Map(),
    edgeCount: 0,
    edgeTypes: {},
  };
}

function addToSetMap(map, key, value) {
  let set = map.get(key);
  if (!set) {
    set = new Set();
    map.set(key, set);
  }
  set.add(value);
}

function buildGraphIndex(rawGraph, ctx) {
  const index = createGraphIndex();
  if (rawGraph === undefined || rawGraph === null) {
    addWarning(ctx, 'graph_unavailable', 'No repository graph was supplied; reverse dependents cannot be computed.', {});
    addUnknown(ctx, 'graph_unavailable', 'No repository graph supplied; reverse dependency closure cannot be computed.', { blocking: true, scope: 'plan' });
    return index;
  }
  invariant(isRecord(rawGraph), 'invalid_graph', 'graph must be an object when supplied.');

  let partial = rawGraph.complete === false || rawGraph.partial === true || rawGraph.truncated === true;

  const touchNode = (file) => {
    index.nodes.add(file);
  };

  const bumpEdge = (type) => {
    index.edgeCount += 1;
    index.edgeTypes[type] = (index.edgeTypes[type] ?? 0) + 1;
  };

  const addDependencyEdge = (fromRaw, toRaw, where) => {
    const from = normalizePathValue(fromRaw, `${where}.from`, ctx);
    const to = normalizePathValue(toRaw, `${where}.to`, ctx);
    if (from === null || to === null) {
      partial = true;
      return;
    }
    touchNode(from);
    touchNode(to);
    if (from === to) {
      addWarning(ctx, 'self_dependency_ignored', `Graph dependency edge ${from} -> ${to} is a self-loop and was ignored.`, { path: from });
      return;
    }
    addToSetMap(index.dependsOn, from, to);
    addToSetMap(index.dependents, to, from);
    bumpEdge('dependsOn');
  };

  const addTestEdge = (fromRaw, toRaw, where) => {
    const from = normalizePathValue(fromRaw, `${where}.from`, ctx);
    const to = normalizePathValue(toRaw, `${where}.to`, ctx);
    if (from === null || to === null) {
      partial = true;
      return;
    }
    touchNode(from);
    touchNode(to);
    addToSetMap(index.testsByFile, from, to);
    bumpEdge('tests');
  };

  const addPackageEdge = (fromRaw, toRaw, where) => {
    const from = normalizePathValue(fromRaw, `${where}.from`, ctx);
    if (from === null) {
      partial = true;
      return;
    }
    if (typeof toRaw !== 'string' || toRaw.trim() === '') {
      partial = true;
      addWarning(ctx, 'invalid_graph_target', `Graph package edge at ${where} has no target.`, { where });
      return;
    }
    const target = toRaw.trim();
    touchNode(from);
    if (looksLikePath(target)) {
      const to = normalizePathValue(target, `${where}.to`, ctx);
      if (to === null) {
        partial = true;
        return;
      }
      touchNode(to);
      addToSetMap(index.packagesByFile, from, to);
    } else {
      addToSetMap(index.packagesByFile, from, target);
    }
    bumpEdge('package');
  };

  const addInterfaceEdge = (fromRaw, toRaw, where) => {
    const from = normalizePathValue(fromRaw, `${where}.from`, ctx);
    if (from === null) {
      partial = true;
      return;
    }
    let id = null;
    if (typeof toRaw === 'string' && toRaw.trim() !== '') id = toRaw.trim();
    else if (isRecord(toRaw)) {
      const candidate = toRaw.id ?? toRaw.name;
      if (typeof candidate === 'string' && candidate.trim() !== '') id = candidate.trim();
    }
    if (id === null) {
      partial = true;
      addWarning(ctx, 'invalid_graph_target', `Graph interface edge at ${where} has no interface id.`, { where });
      return;
    }
    touchNode(from);
    addToSetMap(index.interfaceByFile, from, id);
    bumpEdge('interface');
  };

  // --- edges array ---------------------------------------------------------
  for (let i = 0; i < toRawArray(rawGraph.edges).length; i += 1) {
    const edge = toRawArray(rawGraph.edges)[i];
    const where = `graph.edges[${i}]`;
    if (!isRecord(edge)) {
      partial = true;
      addWarning(ctx, 'invalid_graph_edge', `Graph edge at ${where} is not an object.`, { where });
      continue;
    }
    const fromRaw = edge.from ?? edge.source ?? edge.file ?? edge.parent;
    let typeRaw = edge.type ?? edge.kind ?? edge.relation;
    if (typeRaw === undefined) {
      for (const candidate of ['imports', 'deps', 'dependsOn', 'tests', 'package', 'interfaces']) {
        if (edge[candidate] !== undefined) {
          typeRaw = candidate;
          break;
        }
      }
    }
    const type = normalizeEdgeType(typeRaw);
    if (type === null) {
      partial = true;
      addWarning(ctx, 'unknown_graph_edge_type', `Graph edge at ${where} has an unknown type "${String(typeRaw)}".`, { where });
      continue;
    }
    let tos = edge.to ?? edge.target ?? edge.toFiles;
    if (tos === undefined && typeof typeRaw === 'string') {
      const key = Object.keys(edge).find((candidate) => candidate.toLowerCase() === typeRaw.toLowerCase());
      if (key !== undefined) tos = edge[key];
    }
    if (tos === undefined) {
      const byType = type === 'dependsOn' ? (edge.imports ?? edge.deps ?? edge.dependsOn) : edge[type];
      tos = byType;
    }
    const targets = toRawArray(tos);
    if (fromRaw === undefined || targets.length === 0) {
      partial = true;
      addWarning(ctx, 'invalid_graph_edge', `Graph edge at ${where} is missing a from or to target.`, { where });
      continue;
    }
    for (let j = 0; j < targets.length; j += 1) {
      const targetWhere = `${where}.to[${j}]`;
      if (type === 'dependsOn') addDependencyEdge(fromRaw, targets[j], targetWhere);
      else if (type === 'tests') addTestEdge(fromRaw, targets[j], targetWhere);
      else if (type === 'package') addPackageEdge(fromRaw, targets[j], targetWhere);
      else addInterfaceEdge(fromRaw, targets[j], targetWhere);
    }
  }

  // --- files adjacency map -------------------------------------------------
  if (isRecord(rawGraph.files)) {
    const fileKeys = Object.keys(rawGraph.files).sort(compareStrings);
    for (const fileKey of fileKeys) {
      const spec = rawGraph.files[fileKey];
      const where = `graph.files[${fileKey}]`;
      const file = normalizePathValue(fileKey, `${where}.key`, ctx);
      if (file === null) {
        partial = true;
        continue;
      }
      touchNode(file);
      if (spec === undefined || spec === null) continue;
      if (Array.isArray(spec)) {
        for (let j = 0; j < spec.length; j += 1) addDependencyEdge(file, spec[j], `${where}.imports[${j}]`);
        continue;
      }
      if (!isRecord(spec)) {
        partial = true;
        addWarning(ctx, 'invalid_graph_spec', `Graph file spec at ${where} is not an object or array.`, { where });
        continue;
      }
      const depLists = [spec.imports, spec.deps, spec.dependsOn, spec.dependencies];
      for (const list of depLists) {
        for (let j = 0; j < toRawArray(list).length; j += 1) {
          addDependencyEdge(file, toRawArray(list)[j], `${where}.deps[${j}]`);
        }
      }
      for (let j = 0; j < toRawArray(spec.tests ?? spec.testFiles).length; j += 1) {
        addTestEdge(file, toRawArray(spec.tests ?? spec.testFiles)[j], `${where}.tests[${j}]`);
      }
      for (let j = 0; j < toRawArray(spec.package ?? spec.packages ?? spec.packageFile).length; j += 1) {
        addPackageEdge(file, toRawArray(spec.package ?? spec.packages ?? spec.packageFile)[j], `${where}.package[${j}]`);
      }
      for (let j = 0; j < toRawArray(spec.interfaces ?? spec.contracts ?? spec.exports).length; j += 1) {
        addInterfaceEdge(file, toRawArray(spec.interfaces ?? spec.contracts ?? spec.exports)[j], `${where}.interfaces[${j}]`);
      }
      for (let j = 0; j < toRawArray(spec.dependents ?? spec.reverseDependents ?? spec.importedBy).length; j += 1) {
        addDependencyEdge(toRawArray(spec.dependents ?? spec.reverseDependents ?? spec.importedBy)[j], file, `${where}.dependents[${j}]`);
      }
    }
  }

  // --- known files ---------------------------------------------------------
  for (let i = 0; i < toRawArray(rawGraph.knownFiles).length; i += 1) {
    const node = normalizePathValue(toRawArray(rawGraph.knownFiles)[i], `graph.knownFiles[${i}]`, ctx);
    if (node === null) {
      partial = true;
      continue;
    }
    touchNode(node);
  }

  if (index.nodes.size === 0) {
    addWarning(ctx, 'graph_unavailable', 'The supplied repository graph is empty; reverse dependents cannot be computed.', {});
    addUnknown(ctx, 'graph_unavailable', 'The supplied repository graph has no nodes or edges; reverse dependency closure cannot be computed.', { blocking: true, scope: 'plan' });
    return index;
  }

  if (partial) {
    addWarning(ctx, 'graph_partial', 'The supplied repository graph is partial or contains invalid entries; impact closure may be incomplete.', {});
    addUnknown(ctx, 'graph_partial', 'Repository graph is partial, truncated or contains invalid entries; impact closure cannot be certified complete.', { blocking: true, scope: 'plan' });
  }

  index.status = partial ? 'partial' : 'complete';
  return index;
}

/* ------------------------------------------------------------------------- */
/* Impact closure.                                                            */
/* ------------------------------------------------------------------------- */

function computeTaskClosure(task, graph, policy, ctx) {
  // Reasons map: normalized path -> Set of reason codes.
  const reasonMap = new Map();
  const depthMap = new Map();

  const mark = (file, reason, depth) => {
    let reasons = reasonMap.get(file);
    if (!reasons) {
      reasons = new Set();
      reasonMap.set(file, reasons);
    }
    reasons.add(reason);
    if (typeof depth === 'number') {
      const previous = depthMap.get(file);
      if (previous === undefined || depth < previous) depthMap.set(file, depth);
    }
  };

  for (const file of task.declaredFiles) mark(file, 'declared', 0);
  for (const file of task.estimatedFiles) mark(file, 'estimated', 0);
  for (const file of task.tests) mark(file, 'test', 0);
  for (const file of task.schemaFiles) mark(file, 'schema', 0);
  for (const file of task.configFiles) mark(file, 'config', 0);
  for (const file of task.lockfiles) mark(file, 'lockfile', 0);
  for (const file of task.interfaceFiles) mark(file, 'interface', 0);

  let truncatedDepth = false;
  let truncatedSize = false;

  let frontier = Array.from(reasonMap.keys()).sort(compareStrings);
  let level = 0;
  while (frontier.length > 0) {
    const next = new Set();
    for (const file of frontier) {
      const dependents = graph.dependents.get(file);
      if (!dependents) continue;
      for (const dependent of Array.from(dependents).sort(compareStrings)) {
        if (reasonMap.has(dependent)) {
          // Already in the closure (for example an estimated seed). Record the
          // reverse-dependency relationship without traversing it twice.
          reasonMap.get(dependent).add('reverse_dependent');
          continue;
        }
        if (level + 1 > policy.maxTraversalDepth) {
          truncatedDepth = true;
          continue;
        }
        next.add(dependent);
      }
    }
    if (next.size === 0) break;
    if (reasonMap.size + next.size > policy.maxClosureFiles) {
      truncatedSize = true;
      const room = Math.max(0, policy.maxClosureFiles - reasonMap.size);
      for (const file of Array.from(next).sort(compareStrings).slice(0, room)) mark(file, 'reverse_dependent', level + 1);
      break;
    }
    for (const file of Array.from(next).sort(compareStrings)) mark(file, 'reverse_dependent', level + 1);
    frontier = Array.from(next).sort(compareStrings);
    level += 1;
  }

  const dependencyClosureSnapshot = Array.from(reasonMap.keys()).sort(compareStrings);

  // Tests named by the task plus every test that the graph attaches to a
  // closure file. Tests do not expand the reverse-dependency traversal.
  const testSet = new Set(task.tests);
  for (const file of dependencyClosureSnapshot) {
    const attached = graph.testsByFile.get(file);
    if (!attached) continue;
    for (const testFile of attached) testSet.add(testFile);
  }
  for (const testFile of Array.from(testSet).sort(compareStrings)) {
    if (!reasonMap.has(testFile) && reasonMap.size >= policy.maxClosureFiles) {
      truncatedSize = true;
      continue;
    }
    mark(testFile, 'test', null);
  }

  const allFilesBeforeBoundary = Array.from(reasonMap.keys()).sort(compareStrings);

  // Interfaces exposed by any closure file are part of the closure surface.
  const interfaceSet = new Set(task.interfaces);
  for (const file of allFilesBeforeBoundary) {
    const exposed = graph.interfaceByFile.get(file);
    if (!exposed) continue;
    for (const id of exposed) interfaceSet.add(id);
  }

  // Packages that own any closure file.
  const packageNames = new Set();
  const packageFiles = new Set();
  for (const file of allFilesBeforeBoundary) {
    const targets = graph.packagesByFile.get(file);
    if (!targets) continue;
    for (const target of targets) {
      if (looksLikePath(target)) packageFiles.add(target);
      else packageNames.add(target);
    }
  }

  const allFiles = allFilesBeforeBoundary;
  const unknownFiles = [];
  for (const file of allFiles) {
    if (!graph.nodes.has(file)) unknownFiles.push(file);
  }

  const allFileReasons = allFiles.map((file) => ({
    path: file,
    reasons: Array.from(reasonMap.get(file)).sort(compareStrings),
    depth: depthMap.has(file) ? depthMap.get(file) : null,
  }));

  const truncated = truncatedDepth || truncatedSize;
  const truncationReasons = [];
  if (truncatedDepth) truncationReasons.push('max_traversal_depth');
  if (truncatedSize) truncationReasons.push('max_closure_files');

  const traversalComplete = graph.status !== 'unavailable' && !truncated && unknownFiles.length === 0;

  return {
    complete: traversalComplete,
    truncated,
    truncationReasons,
    declaredFiles: task.declaredFiles,
    estimatedFiles: task.estimatedFiles,
    directFiles: task.directFiles,
    reverseDependents: allFiles.filter((file) => reasonMap.get(file).has('reverse_dependent')),
    tests: Array.from(testSet).sort(compareStrings),
    interfaces: Array.from(interfaceSet).sort(compareStrings),
    schemaTouches: task.schemaTouches,
    schemaFiles: task.schemaFiles,
    configFiles: task.configFiles,
    lockfiles: task.lockfiles,
    packageNames: Array.from(packageNames).sort(compareStrings),
    packageFiles: Array.from(packageFiles).sort(compareStrings),
    allFiles,
    allFileReasons,
    unknownFiles,
  };
}

/* ------------------------------------------------------------------------- */
/* Shared components.                                                         */
/* ------------------------------------------------------------------------- */

function normalizeSharedComponents(raw, ctx) {
  const out = [];
  const pushSpec = (idRaw, filesRaw, value) => {
    const id = typeof idRaw === 'string' && idRaw.trim() !== '' ? idRaw.trim() : null;
    if (id === null) {
      addWarning(ctx, 'invalid_shared_component', 'Shared component without a non-empty id was ignored.', {});
      return;
    }
    const files = normalizePathList(toRawArray(filesRaw), `sharedComponents:${id}.files`, ctx);
    const consumers = normalizeStringRefs(
      [...toRawArray(value?.consumers), ...toRawArray(value?.tasks)],
      `sharedComponents:${id}.consumers`,
      ctx,
    );
    const owners = normalizeStringRefs(
      [...toRawArray(value?.owners), ...toRawArray(value?.writers)],
      `sharedComponents:${id}.owners`,
      ctx,
    );
    out.push({ id, files, consumers, owners });
  };

  const visit = (raw) => {
    if (raw === undefined || raw === null) return;
    if (Array.isArray(raw)) {
      for (let i = 0; i < raw.length; i += 1) {
        const item = raw[i];
        if (!isRecord(item)) {
          addWarning(ctx, 'invalid_shared_component', `Shared component at index ${i} is not an object.`, {});
          continue;
        }
        pushSpec(item.id ?? item.name, item.files, item);
      }
      return;
    }
    if (!isRecord(raw)) return;
    for (const key of Object.keys(raw).sort(compareStrings)) {
      const value = raw[key];
      if (isRecord(value) && Array.isArray(value.files)) {
        pushSpec(value.id ?? value.name ?? key, value.files, value);
      } else {
        pushSpec((isRecord(value) && (value.id ?? value.name)) || key, [key], isRecord(value) ? value : {});
      }
    }
  };

  visit(raw);
  return mergeSharedComponents(out);
}

function mergeSharedComponents(specs) {
  const byId = new Map();
  for (const spec of specs) {
    let acc = byId.get(spec.id);
    if (!acc) {
      acc = { id: spec.id, files: [], consumers: [], owners: [] };
      byId.set(spec.id, acc);
    }
    acc.files = unionSorted(acc.files, spec.files);
    acc.consumers = unionSorted(acc.consumers, spec.consumers);
    acc.owners = unionSorted(acc.owners, spec.owners);
  }
  return Array.from(byId.values())
    .sort((a, b) => compareStrings(a.id, b.id))
    .map((spec) => ({ ...spec }));
}

/* ------------------------------------------------------------------------- */
/* Ownership / worktree / queue / history normalization.                      */
/* ------------------------------------------------------------------------- */

const OWNERSHIP_FIELDS = Object.freeze([
  'activeWorktrees',
  'worktrees',
  'active',
  'activeTasks',
  'queues',
  'queue',
  'queued',
  'queuedTasks',
  'pending',
  'claims',
  'assignments',
  'owners',
  'historicalConflictRates',
  'history',
  'sharedComponents',
  'capturedAt',
  'observedAt',
  'generatedAt',
]);

function normalizeOwnerEntry(raw, index, activity, ctx) {
  if (!isRecord(raw)) {
    addWarning(ctx, 'invalid_ownership_entry', `Ownership entry ${index} in ${activity} is not an object.`, {});
    return null;
  }
  const taskIds = [];
  for (const candidate of [raw.taskId, ...toRawArray(raw.taskIds), raw.task]) {
    if (typeof candidate === 'string' && candidate.trim() !== '') taskIds.push(candidate.trim());
  }
  if (taskIds.length === 0 && typeof raw.id === 'string' && raw.id.trim() !== '') taskIds.push(raw.id.trim());

  const writer = [raw.writer, raw.owner, raw.assignee, raw.agent].find((v) => typeof v === 'string' && v.trim() !== '') ?? null;
  const branch = [raw.branch, raw.ref].find((v) => typeof v === 'string' && v.trim() !== '') ?? null;
  const baseSha = [raw.baseSha, raw.base, raw.baseCommit].find((v) => typeof v === 'string' && v.trim() !== '') ?? null;

  const filesRaw = raw.changedFiles ?? raw.files ?? raw.paths;
  let missingFiles = false;
  let files = [];
  if (filesRaw === undefined || filesRaw === null) {
    missingFiles = true;
    addWarning(ctx, 'ownership_entry_without_files', `Ownership entry ${index} in ${activity} lists no changedFiles; overlap cannot be ruled out.`, {});
    addUnknown(ctx, 'ownership_entry_without_files', `Ownership entry ${index} in ${activity} lists no changedFiles; overlap cannot be ruled out.`, { blocking: true, scope: 'plan' });
  } else {
    files = normalizePathList(toRawArray(filesRaw), `ownership.${activity}[${index}].changedFiles`, ctx);
  }

  const idPart = typeof raw.id === 'string' && raw.id.trim() !== '' ? raw.id.trim() : null;
  const fallbackKey = (writer ?? branch ?? (files.join(',') || `entry-${index}`));
  const entryKey = `${activity}:${idPart ?? (taskIds.length ? taskIds.join('+') : fallbackKey)}`;
  return { entryKey, id: idPart, taskIds: sortedUniqueStrings(taskIds), writer, branch, baseSha, activity, changedFiles: files, missingFiles };
}

function normalizeClaimEntry(raw, index, ctx) {
  if (typeof raw === 'string') {
    const file = normalizePathValue(raw, `ownership.claims[${index}]`, ctx);
    if (file === null) return null;
    return { entryKey: `claim:${file}`, id: null, taskIds: [], writer: null, branch: null, baseSha: null, activity: 'claim', changedFiles: [file], missingFiles: false };
  }
  if (!isRecord(raw)) {
    addWarning(ctx, 'invalid_ownership_entry', `Ownership claim ${index} is not an object or path string.`, {});
    return null;
  }
  const pathRaw = raw.path ?? raw.file ?? raw.files ?? raw.changedFiles;
  const taskIds = [];
  for (const candidate of [raw.taskId, ...toRawArray(raw.taskIds), raw.task]) {
    if (typeof candidate === 'string' && candidate.trim() !== '') taskIds.push(candidate.trim());
  }
  const writer = [raw.writer, raw.owner, raw.assignee].find((v) => typeof v === 'string' && v.trim() !== '') ?? null;
  if (pathRaw === undefined || pathRaw === null) {
    addWarning(ctx, 'ownership_entry_without_files', `Ownership claim ${index} has no path.`, {});
    addUnknown(ctx, 'ownership_entry_without_files', `Ownership claim ${index} has no path; overlap cannot be ruled out.`, { blocking: true, scope: 'plan' });
    return null;
  }
  const files = normalizePathList(toRawArray(pathRaw), `ownership.claims[${index}].path`, ctx);
  const idPart = typeof raw.id === 'string' && raw.id.trim() !== '' ? raw.id.trim() : null;
  return {
    entryKey: `claim:${idPart ?? (taskIds.length ? taskIds.join('+') : (writer ?? (files.join(',') || `entry-${index}`)))}`,
    id: idPart,
    taskIds: sortedUniqueStrings(taskIds),
    writer,
    branch: null,
    baseSha: null,
    activity: 'claim',
    changedFiles: files,
    missingFiles: false,
  };
}

function mergeOwnerEntries(entries) {
  const byKey = new Map();
  for (const entry of entries) {
    if (!entry) continue;
    let acc = byKey.get(entry.entryKey);
    if (!acc) {
      acc = { ...entry, taskIds: [...entry.taskIds], changedFiles: [...entry.changedFiles] };
      byKey.set(entry.entryKey, acc);
    } else {
      acc.taskIds = unionSorted(acc.taskIds, entry.taskIds);
      acc.changedFiles = unionSorted(acc.changedFiles, entry.changedFiles);
      acc.missingFiles = acc.missingFiles || entry.missingFiles;
      acc.writer = acc.writer ?? entry.writer;
      acc.branch = acc.branch ?? entry.branch;
      acc.baseSha = acc.baseSha ?? entry.baseSha;
    }
  }
  const activityRank = { active: 0, claim: 1, queued: 2 };
  return Array.from(byKey.values()).sort((a, b) =>
    (activityRank[a.activity] ?? 9) - (activityRank[b.activity] ?? 9)
    || compareStrings(a.entryKey, b.entryKey));
}

function normalizeOwnership(raw, ctx) {
  const result = { status: 'unavailable', entries: [], activeWorktrees: [], queues: [], claims: [] };
  if (raw === undefined || raw === null) {
    addWarning(ctx, 'ownership_unavailable', 'No ownership / active-worktree / queue snapshot was supplied; overlap with current work cannot be ruled out.', {});
    addUnknown(ctx, 'ownership_unavailable', 'No ownership / active-worktree / queue snapshot supplied; overlap with current work cannot be ruled out.', { blocking: true, scope: 'plan' });
    return result;
  }

  let activeRaw = [];
  let queueRaw = [];
  let claimsRaw = [];
  let partial = false;
  if (Array.isArray(raw)) {
    activeRaw = raw;
  } else if (isRecord(raw)) {
    for (const key of Object.keys(raw)) {
      if (!OWNERSHIP_FIELDS.includes(key)) {
        partial = true;
        addWarning(ctx, 'unrecognized_ownership_field', `Unrecognized ownership field "${key}" was not interpreted; overlap data may be missing.`, {});
        addUnknown(ctx, 'ownership_unknown_field', `Unrecognized ownership field "${key}" was not interpreted.`, { blocking: true, scope: 'plan' });
      }
    }
    activeRaw = raw.activeWorktrees ?? raw.worktrees ?? raw.active ?? raw.activeTasks ?? [];
    queueRaw = raw.queues ?? raw.queue ?? raw.queued ?? raw.queuedTasks ?? raw.pending ?? [];
    claimsRaw = raw.claims ?? raw.assignments ?? raw.owners ?? [];
  } else {
    fail('invalid_ownership', 'ownership must be an object or an array of active worktrees.');
  }

  invariant(Array.isArray(activeRaw), 'invalid_ownership', 'ownership.activeWorktrees must be an array.');
  invariant(Array.isArray(queueRaw), 'invalid_ownership', 'ownership.queues must be an array.');
  invariant(Array.isArray(claimsRaw), 'invalid_ownership', 'ownership.claims must be an array.');

  const entries = [];
  for (let i = 0; i < activeRaw.length; i += 1) {
    const entry = normalizeOwnerEntry(activeRaw[i], i, 'active', ctx);
    if (!entry) {
      partial = true;
      continue;
    }
    if (entry.missingFiles) partial = true;
    entries.push(entry);
  }
  for (let i = 0; i < queueRaw.length; i += 1) {
    const entry = normalizeOwnerEntry(queueRaw[i], i, 'queued', ctx);
    if (!entry) {
      partial = true;
      continue;
    }
    if (entry.missingFiles) partial = true;
    entries.push(entry);
  }
  for (let i = 0; i < claimsRaw.length; i += 1) {
    const entry = normalizeClaimEntry(claimsRaw[i], i, ctx);
    if (!entry) {
      partial = true;
      continue;
    }
    entries.push({ ...entry, activity: 'claim' });
  }

  const merged = mergeOwnerEntries(entries);
  result.entries = merged;
  result.activeWorktrees = merged.filter((entry) => entry.activity === 'active');
  result.claims = merged.filter((entry) => entry.activity === 'claim');
  result.queues = merged.filter((entry) => entry.activity === 'queued');
  result.status = partial ? 'partial' : 'available';

  if (partial) {
    addWarning(ctx, 'ownership_partial', 'The ownership snapshot is partial or contains invalid entries; overlap with current work cannot be ruled out.', {});
    addUnknown(ctx, 'ownership_partial', 'Ownership snapshot is partial or contains invalid entries; overlap with current work cannot be ruled out.', { blocking: true, scope: 'plan' });
  }
  return result;
}

const HISTORY_SCOPES = Object.freeze(['task', 'file', 'pair']);

function pairKeyFor(taskA, taskB) {
  return [taskA, taskB].sort(compareStrings).join('|');
}

function parseHistoricalEntry(value, scopeHint, keyHint, ctx, where) {
  let rate;
  let samples;
  if (typeof value === 'number') {
    rate = value;
    samples = null;
  } else if (isRecord(value)) {
    rate = value.rate ?? value.conflictRate ?? value.conflict_rate;
    samples = value.samples ?? value.sampleSize ?? value.sample_size ?? value.observations ?? value.merges ?? value.count ?? value.n ?? null;
  } else {
    addWarning(ctx, 'invalid_historical_conflict_rate', `Historical conflict rate at ${where} must be a number or an object.`, { where });
    return null;
  }
  if (typeof rate !== 'number' || !Number.isFinite(rate) || rate < 0 || rate > 1) {
    addWarning(ctx, 'invalid_historical_conflict_rate', `Historical conflict rate at ${where} must be a finite number between 0 and 1.`, { where });
    return null;
  }
  if (typeof samples !== 'number' || !Number.isInteger(samples) || samples < 1) {
    addWarning(ctx, 'historical_conflict_rate_missing_samples', `Historical conflict rate at ${where} needs an integer samples >= 1; the entry was ignored.`, { where });
    addUnknown(ctx, 'historical_conflict_rate_missing_samples', `Historical conflict rate at ${where} has no usable sample size and was ignored.`, { blocking: false, scope: 'plan' });
    return null;
  }
  if (typeof keyHint !== 'string' || keyHint.trim() === '') {
    addWarning(ctx, 'invalid_historical_conflict_rate', `Historical conflict rate at ${where} has no key.`, { where });
    return null;
  }
  return { scope: scopeHint, key: keyHint.trim(), rate, samples };
}

function normalizeHistoricalRates(raw, taskIds, ctx) {
  const history = { status: 'unavailable', entries: [], rawEntryCount: 0 };
  if (raw === undefined || raw === null) {
    addWarning(ctx, 'historical_conflict_rates_unavailable', 'No caller-supplied historical conflict rates were provided; the factor is unavailable (never invented).', {});
    addUnknown(ctx, 'historical_conflict_rates_unavailable', 'No caller-supplied historical conflict rates provided; historical factor is unavailable and never invented.', { blocking: false, scope: 'plan' });
    return history;
  }

  const collected = [];

  const addFromArray = (list) => {
    for (let i = 0; i < list.length; i += 1) {
      const item = list[i];
      const where = `ownership.historicalConflictRates[${i}]`;
      if (!isRecord(item)) {
        addWarning(ctx, 'invalid_historical_conflict_rate', `Historical conflict rate at ${where} is not an object.`, { where });
        continue;
      }
      history.rawEntryCount += 1;
      let scope = item.scope;
      let key;
      if (Array.isArray(item.pair) && item.pair.length === 2) {
        scope = 'pair';
        key = pairKeyFor(String(item.pair[0]), String(item.pair[1]));
      } else if (typeof item.taskId === 'string') {
        scope = 'task';
        key = item.taskId;
      } else if (typeof item.path === 'string' || typeof item.file === 'string') {
        scope = 'file';
        key = item.path ?? item.file;
      } else if (typeof item.key === 'string') {
        key = item.key;
      }
      if (!HISTORY_SCOPES.includes(scope) || typeof key !== 'string' || key.trim() === '') {
        addWarning(ctx, 'invalid_historical_conflict_rate', `Historical conflict rate at ${where} has no recognizable scope (taskId, path or pair).`, { where });
        continue;
      }
      const parsed = parseHistoricalEntry(item, scope, key, ctx, where);
      if (parsed) collected.push(parsed);
    }
  };

  const addFromMap = (map, scope, label) => {
    if (!isRecord(map)) return;
    for (const key of Object.keys(map).sort(compareStrings)) {
      history.rawEntryCount += 1;
      const parsed = parseHistoricalEntry(map[key], scope, key, ctx, `ownership.historicalConflictRates.${label}[${key}]`);
      if (parsed) collected.push(parsed);
    }
  };

  if (Array.isArray(raw)) {
    addFromArray(raw);
  } else if (isRecord(raw)) {
    if (raw.byTask !== undefined || raw.byFile !== undefined || raw.byPair !== undefined) {
      addFromMap(raw.byTask, 'task', 'byTask');
      addFromMap(raw.byFile, 'file', 'byFile');
      addFromMap(raw.byPair, 'pair', 'byPair');
    } else if (raw.entries !== undefined || raw.rates !== undefined) {
      const inner = raw.entries ?? raw.rates;
      if (Array.isArray(inner)) addFromArray(inner);
      else if (isRecord(inner)) {
        for (const key of Object.keys(inner).sort(compareStrings)) {
          history.rawEntryCount += 1;
          const scope = taskIds.has(key) ? 'task' : (key.includes('|') ? 'pair' : 'file');
          const parsed = parseHistoricalEntry(inner[key], scope, key, ctx, `ownership.historicalConflictRates[${key}]`);
          if (parsed) collected.push(parsed);
        }
      }
    } else {
      for (const key of Object.keys(raw).sort(compareStrings)) {
        history.rawEntryCount += 1;
        const scope = taskIds.has(key) ? 'task' : (key.includes('|') || key.includes('::') ? 'pair' : 'file');
        const normalizedKey = key.includes('::') ? key.split('::').sort(compareStrings).join('|') : key;
        const parsed = parseHistoricalEntry(raw[key], scope, normalizedKey, ctx, `ownership.historicalConflictRates[${key}]`);
        if (parsed) collected.push(parsed);
      }
    }
  } else {
    addWarning(ctx, 'invalid_historical_conflict_rate', 'ownership.historicalConflictRates must be an array or object.', {});
    return history;
  }

  // Deduplicate identical scope/key/rate/samples entries.
  const seen = new Set();
  const entries = [];
  for (const entry of collected) {
    const key = JSON.stringify(entry);
    if (seen.has(key)) continue;
    seen.add(key);
    entries.push(entry);
  }
  entries.sort((a, b) =>
    compareStrings(a.scope, b.scope)
    || compareStrings(a.key, b.key)
    || a.rate - b.rate
    || a.samples - b.samples);

  history.entries = entries;
  history.status = entries.length > 0 ? 'supplied' : 'unavailable';
  if (entries.length === 0) {
    addWarning(ctx, 'historical_conflict_rates_unavailable', 'No usable caller-supplied historical conflict rates; the factor is unavailable (not zero).', {});
    addUnknown(ctx, 'historical_conflict_rates_unavailable', 'No usable caller-supplied historical conflict rates; historical factor is unavailable and never invented.', { blocking: false, scope: 'plan' });
  }
  return history;
}

function historicalForTask(task, history) {
  const matched = [];
  for (const entry of history.entries) {
    if (entry.scope === 'task' && entry.key === task.taskId) matched.push(entry);
    else if (entry.scope === 'file' && task.directFiles.includes(entry.key)) matched.push(entry);
  }
  matched.sort((a, b) => b.rate - a.rate || a.samples - b.samples || compareStrings(a.scope, b.scope) || compareStrings(a.key, b.key));
  if (matched.length === 0) {
    return {
      available: false,
      provenance: 'unavailable',
      rate: null,
      samples: null,
      matched: [],
    };
  }
  const best = matched[0];
  return {
    available: true,
    provenance: 'caller_supplied',
    rate: best.rate,
    samples: best.samples,
    matched: matched.map((entry) => ({ scope: entry.scope, key: entry.key, rate: entry.rate, samples: entry.samples })),
  };
}

function historicalForPair(taskA, taskB, history) {
  const key = pairKeyFor(taskA, taskB);
  const matched = history.entries.filter((entry) => entry.scope === 'pair' && entry.key === key);
  if (matched.length === 0) {
    return { available: false, provenance: 'unavailable', rate: null, samples: null };
  }
  matched.sort((a, b) => b.rate - a.rate || b.samples - a.samples);
  const best = matched[0];
  return { available: true, provenance: 'caller_supplied', rate: best.rate, samples: best.samples };
}

/* ------------------------------------------------------------------------- */
/* Main planner.                                                              */
/* ------------------------------------------------------------------------- */

/**
 * Predict change impact and likely conflicts BEFORE assignment.
 * Pure, deterministic, deeply frozen output. Never mutates, never authorizes.
 */
export function planChangeImpact(input = {}) {
  invariant(isRecord(input), 'invalid_input', 'planChangeImpact expects a single input object.');

  // `now` is required: no ambient clock is ever read.
  if (input.now === undefined || input.now === null) {
    fail('now_required', 'planChangeImpact requires an injected `now` (Date, ISO string or epoch ms).');
  }
  let nowMs;
  if (input.now instanceof Date) nowMs = input.now.getTime();
  else if (typeof input.now === 'number') nowMs = input.now;
  else if (typeof input.now === 'string') nowMs = Date.parse(input.now);
  else nowMs = NaN;
  invariant(Number.isFinite(nowMs), 'invalid_now', '`now` must be a valid Date, ISO string or epoch millisecond number.');
  const nowIso = new Date(nowMs).toISOString();

  const policy = resolveChangeImpactPolicy(input.policy ?? {});
  const ctx = createContext();

  const topLevelKnown = new Set(['now', 'changes', 'graph', 'ownership', 'policy', 'sharedComponents']);
  for (const key of Object.keys(input)) {
    if (!topLevelKnown.has(key)) {
      addWarning(ctx, 'unrecognized_input_field', `Unrecognized top-level input field "${key}" was not interpreted.`, {});
    }
  }

  const changesRaw = input.changes === undefined || input.changes === null ? [] : input.changes;
  invariant(Array.isArray(changesRaw), 'invalid_changes', 'changes must be an array when supplied.');

  const tasks = normalizeTasks(changesRaw, ctx);
  const taskIdSet = new Set(tasks.map((task) => task.taskId));
  const taskById = new Map(tasks.map((task) => [task.taskId, task]));

  // ---- graph --------------------------------------------------------------
  const graph = buildGraphIndex(input.graph, ctx);

  // ---- shared components --------------------------------------------------
  const sharedSpecs = [];
  for (const source of [input.sharedComponents, input.graph?.sharedComponents, input.ownership?.sharedComponents]) {
    if (source === undefined || source === null) continue;
    sharedSpecs.push(...normalizeSharedComponents(source, ctx));
  }
  const sharedComponents = mergeSharedComponents(sharedSpecs);

  // ---- ownership + history ------------------------------------------------
  const ownership = normalizeOwnership(input.ownership, ctx);
  const historyRaw = isRecord(input.ownership)
    ? (input.ownership.historicalConflictRates ?? input.ownership.history ?? null)
    : null;
  let normalizedHistoryRaw = historyRaw;
  if (isRecord(historyRaw) && historyRaw.conflictRates !== undefined) normalizedHistoryRaw = historyRaw.conflictRates;
  const history = normalizeHistoricalRates(normalizedHistoryRaw, taskIdSet, ctx);

  // ---- closures -----------------------------------------------------------
  for (const task of tasks) {
    task.closure = computeTaskClosure(task, graph, policy, ctx);

    // merge task closure fields for convenience and downstream analysis
    task.impactFiles = task.closure.allFiles;
    task.reverseDependents = task.closure.reverseDependents;
    task.closureTests = task.closure.tests;
    task.closureInterfaces = task.closure.interfaces;
    task.closureSchemaTouches = task.closure.schemaTouches;
    task.closureConfigFiles = task.closure.configFiles;
    task.closureLockfiles = task.closure.lockfiles;
    task.packageNames = task.closure.packageNames;
    task.packageFiles = task.closure.packageFiles;
    task.unknownFiles = task.closure.unknownFiles;

    const hitComponents = sharedComponents
      .map((component) => ({ component, files: intersectSorted(component.files, task.impactFiles) }))
      .filter((entry) => entry.files.length > 0)
      .map((entry) => ({
        id: entry.component.id,
        files: entry.files,
        allFiles: entry.component.files,
        consumers: entry.component.consumers,
        owners: entry.component.owners,
      }));
    task.sharedComponents = hitComponents;
    task.sharedComponentIds = hitComponents.map((entry) => entry.id).sort(compareStrings);

    const blockers = [];
    if (graph.status !== 'complete') blockers.push(`graph_${graph.status}`);
    if (task.unknownFiles.length > 0) blockers.push('unknown_file');
    if (task.closure.truncated) blockers.push('closure_truncated');
    if (task.impactFiles.length === 0) blockers.push('task_without_files');
    if (task.boundaryPathUnknown) blockers.push('boundary_path_unknown');
    if (ownership.status !== 'available') blockers.push(`ownership_${ownership.status}`);
    task.blockingUnknownCodes = sortedUniqueStrings(blockers);
    task.blocking = task.blockingUnknownCodes.length > 0;

    task.historicalConflictRate = historicalForTask(task, history);
    task.estimated = task.estimatedFiles.length > 0;
  }

  // ---- cross-task overlap / conflict pairs --------------------------------
  const conflictPairs = [];
  for (let i = 0; i < tasks.length; i += 1) {
    for (let j = i + 1; j < tasks.length; j += 1) {
      const a = tasks[i];
      const b = tasks[j];
      const directOverlap = intersectSorted(a.directFiles, b.directFiles);
      const impactOverlap = intersectSorted(a.impactFiles, b.impactFiles);
      const impactOnly = impactOverlap.filter((file) => !directOverlap.includes(file));
      const interfaceOverlap = intersectSorted(a.closureInterfaces, b.closureInterfaces);
      const schemaOverlap = intersectSorted(a.closureSchemaTouches, b.closureSchemaTouches);
      const configOverlap = intersectSorted(a.closureConfigFiles, b.closureConfigFiles);
      const lockfileOverlap = intersectSorted(a.closureLockfiles, b.closureLockfiles);
      const sharedComponentOverlap = intersectSorted(a.sharedComponentIds, b.sharedComponentIds);
      const packageOverlap = intersectSorted(
        unionSorted(a.packageNames, a.packageFiles),
        unionSorted(b.packageNames, b.packageFiles),
      );
      const testOverlap = intersectSorted(a.closureTests, b.closureTests);

      if (directOverlap.length === 0 && impactOverlap.length === 0
        && interfaceOverlap.length === 0 && schemaOverlap.length === 0
        && configOverlap.length === 0 && lockfileOverlap.length === 0
        && sharedComponentOverlap.length === 0 && packageOverlap.length === 0
        && testOverlap.length === 0) continue;

      const reasons = [];
      if (directOverlap.length > 0) reasons.push('direct_file_overlap');
      if (impactOnly.length > 0) reasons.push('impact_file_overlap');
      if (interfaceOverlap.length > 0) reasons.push('interface_contract_overlap');
      if (schemaOverlap.length > 0) reasons.push('schema_target_overlap');
      if (configOverlap.length > 0) reasons.push('config_file_overlap');
      if (lockfileOverlap.length > 0) reasons.push('lockfile_overlap');
      if (sharedComponentOverlap.length > 0) reasons.push('shared_component_overlap');
      if (packageOverlap.length > 0) reasons.push('shared_package_scope');
      if (testOverlap.length > 0) reasons.push('shared_test_overlap');
      reasons.sort(compareStrings);

      let severity = 'low';
      if (directOverlap.length > 0 || schemaOverlap.length > 0 || lockfileOverlap.length > 0) severity = 'high';
      else if (interfaceOverlap.length > 0 || sharedComponentOverlap.length > 0 || impactOnly.length > 0 || configOverlap.length > 0) severity = 'medium';

      const codes = new Set();
      if (directOverlap.length > 0) codes.add('split_files');
      if (impactOnly.length > 0) codes.add('split_files');
      if (interfaceOverlap.length > 0) codes.add('contract_first');
      if (schemaOverlap.length > 0) codes.add('migration_order');
      if (lockfileOverlap.length > 0) codes.add('lockfile_single_writer');
      if (sharedComponentOverlap.length > 0) codes.add('shared_component_owner');
      if (configOverlap.length > 0) codes.add('config_coordination');
      if (packageOverlap.length > 0) codes.add('package_scope_coordination');
      if (testOverlap.length > 0 && impactOnly.length === 0 && directOverlap.length === 0) codes.add('test_overlap_review');

      conflictPairs.push({
        pairId: `${a.taskId}::${b.taskId}`,
        taskIds: [a.taskId, b.taskId],
        severity,
        predictionOnly: true,
        conflictObserved: false,
        reasons,
        directFileOverlap: directOverlap,
        impactFileOverlap: impactOverlap,
        impactOnlyOverlap: impactOnly,
        interfaceOverlap,
        schemaOverlap,
        configOverlap,
        lockfileOverlap,
        sharedComponentOverlap,
        packageOverlap,
        testOverlap,
        coordinationCodes: Array.from(codes).sort(compareStrings),
        historicalConflictRate: historicalForPair(a.taskId, b.taskId, history),
      });
    }
  }
  conflictPairs.sort((a, b) => compareStrings(a.taskIds[0], b.taskIds[0]) || compareStrings(a.taskIds[1], b.taskIds[1]));

  // ---- dependency edges ---------------------------------------------------
  for (const task of tasks) {
    const refs = task.explicitDependsOn;
    const remaining = [];
    for (const ref of refs) {
      if (taskIdSet.has(ref) && ref !== task.taskId) continue;
      if (ref === task.taskId) continue; // self dependency ignored
      remaining.push(ref);
    }
    if (remaining.length > 0) {
      const knownInterfaces = new Set();
      for (const other of tasks) for (const id of other.closureInterfaces) knownInterfaces.add(id);
      for (const ref of remaining) {
        if (knownInterfaces.has(ref)) {
          task.explicitDependsOnInterfaces = unionSorted(task.explicitDependsOnInterfaces, [ref]);
        } else {
          addWarning(ctx, 'unknown_dependency_reference', `Task ${task.taskId} dependsOn "${ref}", which is not a proposed task or known interface.`, { taskId: task.taskId });
          addUnknown(ctx, 'unknown_dependency_reference', `Task ${task.taskId} dependsOn "${ref}", which is not a proposed task or known interface.`, { blocking: false, scope: 'task', taskId: task.taskId });
        }
      }
      task.explicitDependsOn = refs.filter((ref) => taskIdSet.has(ref) && ref !== task.taskId);
    }
  }

  const depEdgeMap = new Map();
  const addDepEdge = (from, to, reason, evidence) => {
    if (from === to) return;
    const key = `${from}::${to}`;
    let edge = depEdgeMap.get(key);
    if (!edge) {
      edge = { from, to, reasons: new Set(), evidence: [] };
      depEdgeMap.set(key, edge);
    }
    edge.reasons.add(reason);
    edge.evidence.push(evidence);
  };

  for (const a of tasks) {
    for (const b of tasks) {
      if (a.taskId === b.taskId) continue;
      // (1) B directly changes a reverse dependent of A's files => B depends on A.
      for (const fileB of b.directFiles) {
        if (a.reverseDependents.includes(fileB)) {
          addDepEdge(a.taskId, b.taskId, 'file_dependency', { kind: 'file', file: fileB });
        }
      }
      // (2) explicit task dependency
      if (b.explicitDependsOn.includes(a.taskId)) addDepEdge(a.taskId, b.taskId, 'explicit_dependency', { kind: 'task', taskId: a.taskId });
      // (3) explicit interface dependency
      for (const id of b.explicitDependsOnInterfaces) {
        if (a.closureInterfaces.includes(id)) addDepEdge(a.taskId, b.taskId, 'interface_dependency', { kind: 'interface', interfaceId: id });
      }
      // (4) explicit file dependency
      const explicitFiles = intersectSorted(b.explicitDependsOnFiles, a.impactFiles);
      for (const file of explicitFiles) addDepEdge(a.taskId, b.taskId, 'explicit_file_dependency', { kind: 'file', file });
    }
  }

  const dependencyEdges = Array.from(depEdgeMap.values())
    .map((edge) => ({
      from: edge.from,
      to: edge.to,
      reasons: Array.from(edge.reasons).sort(compareStrings),
      evidence: edge.evidence.slice().sort((x, y) => compareStrings(JSON.stringify(x), JSON.stringify(y))),
    }))
    .sort((a, b) => compareStrings(a.from, b.from) || compareStrings(a.to, b.to));

  // dependency edge for a pair also yields a rebase_order coordination item.
  const pairHasDependency = (a, b) => dependencyEdges.some((edge) =>
    (edge.from === a && edge.to === b) || (edge.from === b && edge.to === a));

  for (const task of tasks) {
    const dependsOn = dependencyEdges.filter((edge) => edge.to === task.taskId).map((edge) => edge.from).sort(compareStrings);
    const requiredBy = dependencyEdges.filter((edge) => edge.from === task.taskId).map((edge) => edge.to).sort(compareStrings);
    task.dependsOnTaskIds = sortedUniqueStrings(dependsOn);
    task.requiredByTaskIds = sortedUniqueStrings(requiredBy);
  }

  // ---- topological order + cycles ----------------------------------------
  const adjacency = new Map(tasks.map((task) => [task.taskId, []]));
  const indegree = new Map(tasks.map((task) => [task.taskId, 0]));
  for (const edge of dependencyEdges) {
    if (!adjacency.has(edge.from) || !adjacency.has(edge.to)) continue;
    adjacency.get(edge.from).push(edge.to);
    indegree.set(edge.to, indegree.get(edge.to) + 1);
  }
  for (const list of adjacency.values()) list.sort(compareStrings);

  const available = tasks.map((task) => task.taskId).filter((id) => indegree.get(id) === 0).sort(compareStrings);
  const topologicalOrder = [];
  while (available.length > 0) {
    const node = available.shift();
    topologicalOrder.push(node);
    for (const next of adjacency.get(node) ?? []) {
      const nextDegree = indegree.get(next) - 1;
      indegree.set(next, nextDegree);
      if (nextDegree === 0) insertSortedSortedArray(available, next);
    }
  }
  const topoComplete = topologicalOrder.length === tasks.length;

  // Tarjan strongly connected components over task ids.
  const cycleComponents = [];
  if (!topoComplete) {
    const ids = tasks.map((task) => task.taskId);
    let nextIndex = 0;
    const indexes = new Map();
    const lowlinks = new Map();
    const onStack = new Set();
    const stack = [];
    const strongConnect = (node) => {
      indexes.set(node, nextIndex);
      lowlinks.set(node, nextIndex);
      nextIndex += 1;
      stack.push(node);
      onStack.add(node);
      for (const next of adjacency.get(node) ?? []) {
        const w = next;
        if (!indexes.has(w)) {
          strongConnect(w);
          lowlinks.set(node, Math.min(lowlinks.get(node), lowlinks.get(w)));
        } else if (onStack.has(w)) {
          lowlinks.set(node, Math.min(lowlinks.get(node), indexes.get(w)));
        }
      }
      if (lowlinks.get(node) === indexes.get(node)) {
        const component = [];
        while (stack.length > 0) {
          const w = stack.pop();
          onStack.delete(w);
          component.push(w);
          if (w === node) break;
        }
        const sorted = component.sort(compareStrings);
        const selfLoop = sorted.length === 1 && (adjacency.get(sorted[0]) ?? []).includes(sorted[0]);
        if (sorted.length > 1 || selfLoop) cycleComponents.push(sorted);
      }
    };
    for (const id of ids) {
      if (!indexes.has(id)) strongConnect(id);
    }
    cycleComponents.sort((a, b) => compareStrings(a[0], b[0]));
  }

  const cycles = cycleComponents.map((taskIds) => {
    const insideIds = new Set(taskIds);
    const edges = dependencyEdges
      .filter((edge) => insideIds.has(edge.from) && insideIds.has(edge.to))
      .map((edge) => ({ from: edge.from, to: edge.to, reasons: edge.reasons }));
    return { taskIds, edges };
  });
  const cycleTaskIds = sortedUniqueStrings(cycles.flatMap((cycle) => cycle.taskIds));

  const dependencyOrder = {
    complete: topoComplete,
    order: topoComplete ? topologicalOrder : [],
    cycles,
    cycleTaskIds,
    edges: dependencyEdges,
  };

  // ---- ownership conflicts ------------------------------------------------
  const ownershipConflicts = [];
  for (const task of tasks) {
    for (const entry of ownership.entries) {
      // If the entry is this very task's own worktree/claim, it is not a conflict.
      if (entry.taskIds.includes(task.taskId)) continue;
      const allOverlap = intersectSorted(task.impactFiles, entry.changedFiles);
      if (allOverlap.length === 0) continue;
      const directOverlap = intersectSorted(task.directFiles, entry.changedFiles);
      const severity = directOverlap.length > 0 ? 'high' : 'medium';
      ownershipConflicts.push({
        id: `${task.taskId}::${entry.entryKey}`,
        taskId: task.taskId,
        owner: {
          entryKey: entry.entryKey,
          taskIds: entry.taskIds,
          writer: entry.writer,
          branch: entry.branch,
          baseSha: entry.baseSha,
          activity: entry.activity,
        },
        activity: entry.activity,
        severity,
        predictionOnly: true,
        conflictObserved: false,
        allOverlapFiles: allOverlap,
        directOverlapFiles: directOverlap,
      });
      // record per-task ownership need evidence
      task.ownershipOverlaps = task.ownershipOverlaps ?? [];
      task.ownershipOverlaps.push({
        entryKey: entry.entryKey,
        activity: entry.activity,
        writer: entry.writer,
        branch: entry.branch,
        baseSha: entry.baseSha,
        severity,
        files: allOverlap,
        directFiles: directOverlap,
      });
    }
  }
  ownershipConflicts.sort((a, b) => compareStrings(a.taskId, b.taskId) || compareStrings(a.owner.entryKey, b.owner.entryKey));

  // ---- shared file ownership needs ---------------------------------------
  const sharedFileMap = new Map();
  for (const task of tasks) {
    for (const file of task.directFiles) {
      let record = sharedFileMap.get(file);
      if (!record) {
        record = { file, proposedDirect: new Set(), proposedImpact: new Set(), currentOwners: new Map() };
        sharedFileMap.set(file, record);
      }
      record.proposedDirect.add(task.taskId);
      record.proposedImpact.add(task.taskId);
    }
  }
  for (const task of tasks) {
    for (const conflict of ownershipConflicts.filter((c) => c.taskId === task.taskId)) {
      const entry = ownership.entries.find((e) => e.entryKey === conflict.owner.entryKey);
      for (const file of conflict.allOverlapFiles) {
        let record = sharedFileMap.get(file);
        if (!record) {
          record = { file, proposedDirect: new Set(), proposedImpact: new Set(), currentOwners: new Map() };
          sharedFileMap.set(file, record);
        }
        record.proposedImpact.add(task.taskId);
        record.currentOwners.set(conflict.owner.entryKey, {
          entryKey: conflict.owner.entryKey,
          taskIds: conflict.owner.taskIds,
          writer: conflict.owner.writer,
          branch: conflict.owner.branch,
          baseSha: conflict.owner.baseSha,
          activity: conflict.owner.activity,
        });
      }
    }
  }
  // Include impact-overlaps between proposed tasks on files that are already
  // in the map (direct-shared or ownership-shared).
  const sharedFileOwnership = [];
  for (const record of Array.from(sharedFileMap.values()).sort((a, b) => compareStrings(a.file, b.file))) {
    const proposedTaskIds = Array.from(record.proposedDirect).sort(compareStrings);
    const impactTaskIds = Array.from(record.proposedImpact).sort(compareStrings);
    const currentOwners = Array.from(record.currentOwners.values()).sort((a, b) => compareStrings(a.entryKey, b.entryKey));
    const ownerActivities = new Set(currentOwners.map((owner) => owner.activity));
    const proposedImpactTouching = tasks
      .filter((task) => task.impactFiles.includes(record.file))
      .map((task) => task.taskId)
      .sort(compareStrings);
    const needs = [];
    if (proposedTaskIds.length > 1) needs.push('assign_single_writer');
    if (ownerActivities.has('active') || ownerActivities.has('claim')) needs.push('coordinate_with_active_owner');
    if (ownerActivities.has('queued')) needs.push('coordinate_with_queued_owner');
    if (needs.length === 0) continue;
    sharedFileOwnership.push({
      file: record.file,
      proposedTaskIds,
      proposedImpactTaskIds: proposedImpactTouching,
      currentOwners,
      needs: needs.sort(compareStrings),
      status: 'unresolved',
    });
  }
  // Make sure impact-only overlap files are also visible as shared surfaces
  // when 2+ proposed tasks see the same closure file (not just direct files).
  for (const pair of conflictPairs) {
    for (const file of pair.impactOnlyOverlap) {
      if (sharedFileOwnership.some((entry) => entry.file === file)) continue;
      sharedFileOwnership.push({
        file,
        proposedTaskIds: [],
        proposedImpactTaskIds: tasks.filter((task) => task.impactFiles.includes(file)).map((task) => task.taskId).sort(compareStrings),
        currentOwners: [],
        needs: ['split_files_or_coordinate'],
        status: 'unresolved',
      });
    }
  }
  sharedFileOwnership.sort((a, b) => compareStrings(a.file, b.file));
  for (const task of tasks) {
    task.ownershipNeeds = sharedFileOwnership
      .filter((entry) => entry.proposedTaskIds.includes(task.taskId) || entry.proposedImpactTaskIds.includes(task.taskId))
      .map((entry) => ({
        file: entry.file,
        needs: entry.needs,
        currentOwners: entry.currentOwners,
        otherTaskIds: entry.proposedTaskIds.filter((id) => id !== task.taskId),
      }));
  }

  // ---- conflict groups ----------------------------------------------------
  const parent = new Map(tasks.map((task) => [task.taskId, task.taskId]));
  const find = (x) => {
    let current = x;
    while (parent.get(current) !== current) current = parent.get(current);
    let cursor = x;
    while (parent.get(cursor) !== current) {
      const next = parent.get(cursor);
      parent.set(cursor, current);
      cursor = next;
    }
    return current;
  };
  const union = (a, b) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(ra, rb);
  };
  for (const pair of conflictPairs) union(pair.taskIds[0], pair.taskIds[1]);
  const componentMap = new Map();
  for (const task of tasks) {
    const root = find(task.taskId);
    if (!componentMap.has(root)) componentMap.set(root, []);
    componentMap.get(root).push(task.taskId);
  }
  const rawGroups = [];
  for (const members of componentMap.values()) {
    if (members.length < 2) continue;
    rawGroups.push(members.sort(compareStrings));
  }
  rawGroups.sort((a, b) => compareStrings(a[0], b[0]));
  const conflictGroups = rawGroups.map((taskIds, index) => {
    const members = new Set(taskIds);
    const pairs = conflictPairs.filter((pair) => members.has(pair.taskIds[0]) && members.has(pair.taskIds[1]));
    const severityRank = { low: 0, medium: 1, high: 2 };
    const severity = pairs.reduce((acc, pair) => (severityRank[pair.severity] > severityRank[acc] ? pair.severity : acc), 'low');
    const reasons = sortedUniqueStrings(pairs.flatMap((pair) => pair.reasons));
    const coordinationCodes = sortedUniqueStrings(pairs.flatMap((pair) => pair.coordinationCodes));
    const hasDirect = pairs.some((pair) => pair.directFileOverlap.length > 0 || pair.schemaOverlap.length > 0 || pair.lockfileOverlap.length > 0);
    const hasInterface = pairs.some((pair) => pair.interfaceOverlap.length > 0);
    const hasSoftOverlap = pairs.some((pair) => pair.sharedComponentOverlap.length > 0 || pair.impactOnlyOverlap.length > 0 || pair.configOverlap.length > 0);
    let mode = 'parallel_with_notice';
    if (hasDirect) mode = 'serialize';
    else if (hasInterface) mode = 'contract_first';
    else if (hasSoftOverlap) mode = 'split_files';
    return {
      groupId: `conflict-group-${index + 1}`,
      taskIds,
      severity,
      pairIds: pairs.map((pair) => pair.pairId).sort(compareStrings),
      reasons,
      coordinationCodes,
      mode,
      predictionOnly: true,
      conflictObserved: false,
    };
  });

  // ---- coordination -------------------------------------------------------
  const coordinationMap = new Map();
  const addCoordination = (entry) => {
    const normalized = {
      code: entry.code,
      scope: entry.scope,
      taskIds: sortedUniqueStrings(entry.taskIds ?? []),
      files: sortedUniqueStrings(entry.files ?? []),
      components: sortedUniqueStrings(entry.components ?? []),
      ordering: entry.ordering ?? [],
      required: true,
      detail: entry.detail,
    };
    const key = JSON.stringify([normalized.code, normalized.scope, normalized.taskIds, normalized.files, normalized.components, normalized.ordering]);
    if (!coordinationMap.has(key)) coordinationMap.set(key, normalized);
  };

  for (const pair of conflictPairs) {
    const [a, b] = pair.taskIds;
    if (pair.directFileOverlap.length > 0) {
      addCoordination({
        code: 'split_files',
        scope: 'pair',
        taskIds: [a, b],
        files: pair.directFileOverlap,
        detail: 'Both tasks change the same file(s). Assign a single writer per file or split the change so file ownership is disjoint before either task starts.',
      });
    }
    if (pair.impactOnlyOverlap.length > 0) {
      addCoordination({
        code: 'split_files',
        scope: 'pair',
        taskIds: [a, b],
        files: pair.impactOnlyOverlap,
        detail: 'The impact closures share files without a direct overlap. Agree who owns the shared surface or sequence the work; do not assume the changes are independent.',
      });
    }
    if (pair.interfaceOverlap.length > 0) {
      addCoordination({
        code: 'contract_first',
        scope: 'pair',
        taskIds: [a, b],
        files: pair.interfaceOverlap,
        detail: 'Both tasks touch the same public interface/contract. Freeze and version that contract first; one owner makes the contract change before the others implement.',
      });
    }
    if (pair.schemaOverlap.length > 0) {
      addCoordination({
        code: 'migration_order',
        scope: 'pair',
        taskIds: [a, b],
        files: pair.schemaOverlap,
        detail: 'Both tasks touch the same schema/migration target. Sequence migrations under one migration owner; never apply concurrent migrations.',
      });
    }
    if (pair.lockfileOverlap.length > 0) {
      addCoordination({
        code: 'lockfile_single_writer',
        scope: 'pair',
        taskIds: [a, b],
        files: pair.lockfileOverlap,
        detail: 'Both tasks touch the same lockfile. One task regenerates the lockfile after the others rebase; never merge two lockfile edits concurrently.',
      });
    }
    if (pair.sharedComponentOverlap.length > 0) {
      addCoordination({
        code: 'shared_component_owner',
        scope: 'pair',
        taskIds: [a, b],
        components: pair.sharedComponentOverlap,
        files: pair.sharedComponentOverlap
          .flatMap((id) => sharedComponents.find((component) => component.id === id)?.files.filter((file) => pair.impactFileOverlap.includes(file)) ?? [])
          .sort(compareStrings),
        detail: 'Both tasks touch the same shared component. Coordinate with its owner and prefer an additive component API or split the component ownership.',
      });
    }
    if (pair.configOverlap.length > 0) {
      addCoordination({
        code: 'config_coordination',
        scope: 'pair',
        taskIds: [a, b],
        files: pair.configOverlap,
        detail: 'Both tasks touch the same configuration file. Assign a single writer and agree the final key order/values before merging.',
      });
    }
    if (pair.packageOverlap.length > 0) {
      addCoordination({
        code: 'package_scope_coordination',
        scope: 'pair',
        taskIds: [a, b],
        files: pair.packageOverlap,
        detail: 'Both tasks touch the same package scope. Coordinate version/dependency changes within that package.',
      });
    }
  }

  for (const dep of dependencyEdges) {
    addCoordination({
      code: 'rebase_order',
      scope: 'dependency',
      taskIds: [dep.from, dep.to],
      ordering: [dep.from, dep.to],
      detail: `${dep.from} must complete before ${dep.to}; ${dep.to} rebases onto ${dep.from}'s commit before it is considered complete.`,
    });
  }

  for (const task of tasks) {
    if (task.closureSchemaTouches.length > 0 || task.schemaFlag) {
      addCoordination({
        code: 'migration_order',
        scope: 'task',
        taskIds: [task.taskId],
        files: task.closure.schemaFiles,
        detail: 'This task touches a schema/migration target. Under a single migration owner, sequence the migration with the other schema-touching tasks before applying.',
      });
    }
    if (task.closureLockfiles.length > 0 || task.lockfileFlag) {
      addCoordination({
        code: 'lockfile_single_writer',
        scope: 'task',
        taskIds: [task.taskId],
        files: task.closureLockfiles,
        detail: 'This task touches a lockfile. A single writer regenerates the lockfile after rebasing on the other tasks in its wave.',
      });
    }
    for (const component of task.sharedComponents) {
      addCoordination({
        code: 'shared_component_owner',
        scope: 'task',
        taskIds: [task.taskId],
        components: [component.id],
        files: component.files,
        detail: `This task touches shared component "${component.id}". Coordinate with its owner/consumers before editing; prefer an additive API.`,
      });
    }
  }
  for (const conflict of ownershipConflicts) {
    const code = conflict.activity === 'queued' ? 'coordinate_with_queued_owner' : 'coordinate_with_active_owner';
    addCoordination({
      code,
      scope: 'task',
      taskIds: [conflict.taskId],
      files: conflict.allOverlapFiles,
      detail: `${conflict.taskId} overlaps ${conflict.activity} work held by ${conflict.owner.taskIds.join(', ') || conflict.owner.writer || conflict.owner.entryKey} on ${conflict.allOverlapFiles.join(', ')}. Coordinate with the owner or wait for handoff; do not edit a file owned by active work.`,
    });
  }
  for (const cycle of cycles) {
    addCoordination({
      code: 'break_dependency_cycle',
      scope: 'group',
      taskIds: cycle.taskIds,
      detail: `Tasks ${cycle.taskIds.join(', ')} form a dependency cycle. Extract the shared contract or split the files so the dependency becomes acyclic before assignment.`,
    });
  }
  if (tasks.filter((task) => task.closureSchemaTouches.length > 0 || task.schemaFlag).length > 1) {
    addCoordination({
      code: 'schema_migration_sequence',
      scope: 'plan',
      taskIds: tasks.filter((task) => task.closureSchemaTouches.length > 0 || task.schemaFlag).map((task) => task.taskId),
      detail: 'Multiple tasks touch schema/migrations. Sequence them under one migration owner before any migration is applied.',
    });
  }

  const coordination = Array.from(coordinationMap.values())
    .sort((a, b) =>
      compareStrings(a.code, b.code)
      || compareStrings(a.taskIds.join(','), b.taskIds.join(','))
      || compareStrings(a.files.join(','), b.files.join(','))
      || compareStrings(a.components.join(','), b.components.join(','))
      || compareStrings(a.ordering.join(','), b.ordering.join(',')))
    .map((entry, index) => ({ coordinationId: `coord-${index + 1}`, ...entry }));

  // ---- per-task overlap summaries ----------------------------------------
  for (const task of tasks) {
    const mine = conflictPairs.filter((pair) => pair.taskIds.includes(task.taskId));
    task.overlaps = mine.map((pair) => {
      const otherTaskId = pair.taskIds[0] === task.taskId ? pair.taskIds[1] : pair.taskIds[0];
      return {
        otherTaskId,
        severity: pair.severity,
        reasons: pair.reasons,
        directFileOverlap: pair.directFileOverlap,
        impactFileOverlap: pair.impactFileOverlap,
        interfaceOverlap: pair.interfaceOverlap,
        schemaOverlap: pair.schemaOverlap,
        lockfileOverlap: pair.lockfileOverlap,
        sharedComponentOverlap: pair.sharedComponentOverlap,
        coordinationCodes: pair.coordinationCodes,
      };
    });
  }

  // ---- risk factors -------------------------------------------------------
  const weights = policy.risk.weights;
  for (const task of tasks) {
    const factors = [];
    const push = (code, points, status, observed, rationale) => {
      factors.push({
        code,
        label: FACTOR_LABELS[code],
        points,
        status,
        observed,
        rationale,
      });
    };

    const fanoutCount = task.reverseDependents.length;
    const fanoutPoints = Math.min(weights.reverse_dependent_fanout, fanoutCount * policy.risk.fanoutPointsPerDependent);
    push(
      'reverse_dependent_fanout',
      fanoutCount > 0 ? fanoutPoints : 0,
      fanoutCount > 0 ? 'applied' : 'not_applicable',
      { reverseDependentCount: fanoutCount, pointsPerDependent: policy.risk.fanoutPointsPerDependent, weight: weights.reverse_dependent_fanout },
      fanoutCount > 0
        ? `${fanoutCount} transitive reverse dependent(s) at ${policy.risk.fanoutPointsPerDependent} point(s) each, capped at ${weights.reverse_dependent_fanout}.`
        : 'No reverse dependents entered the impact closure.',
    );

    const directPartners = sortedUniqueStrings(task.overlaps.filter((o) => o.directFileOverlap.length > 0).map((o) => o.otherTaskId));
    const directFilesUnion = sortedUniqueStrings(task.overlaps.flatMap((o) => o.directFileOverlap));
    push(
      'direct_file_overlap',
      directPartners.length > 0 ? weights.direct_file_overlap : 0,
      directPartners.length > 0 ? 'applied' : 'not_applicable',
      { overlappingTaskIds: directPartners, files: directFilesUnion },
      directPartners.length > 0
        ? `Direct file overlap with ${directPartners.join(', ')}; assign a single writer or serialize.`
        : 'No direct file overlap with another proposed task.',
    );

    const impactPartners = sortedUniqueStrings(task.overlaps.filter((o) => o.directFileOverlap.length === 0 && o.impactFileOverlap.length > 0).map((o) => o.otherTaskId));
    const impactFilesUnion = sortedUniqueStrings(task.overlaps.filter((o) => o.directFileOverlap.length === 0).flatMap((o) => o.impactFileOverlap));
    push(
      'impact_overlap',
      impactPartners.length > 0 ? weights.impact_overlap : 0,
      impactPartners.length > 0 ? 'applied' : 'not_applicable',
      { overlappingTaskIds: impactPartners, files: impactFilesUnion },
      impactPartners.length > 0
        ? `Impact closure overlaps ${impactPartners.join(', ')} without a direct file overlap.`
        : 'No non-direct impact-closure overlap with another proposed task.',
    );

    const sharedInterfaces = sortedUniqueStrings(task.overlaps.flatMap((o) => o.interfaceOverlap));
    const interfacePartners = sortedUniqueStrings(task.overlaps.filter((o) => o.interfaceOverlap.length > 0).map((o) => o.otherTaskId));
    push(
      'interface_touch',
      task.closureInterfaces.length > 0 ? weights.interface_touch : 0,
      task.closureInterfaces.length > 0 ? 'applied' : 'not_applicable',
      { interfaces: task.closureInterfaces },
      task.closureInterfaces.length > 0
        ? `Touches ${task.closureInterfaces.length} public interface/contract(s); contract-first coordination applies.`
        : 'No public interface/contract is touched by this closure.',
    );
    push(
      'interface_overlap',
      sharedInterfaces.length > 0 ? weights.interface_overlap : 0,
      sharedInterfaces.length > 0 ? 'applied' : 'not_applicable',
      { overlappingTaskIds: interfacePartners, interfaces: sharedInterfaces },
      sharedInterfaces.length > 0
        ? `Shares interface/contract ${sharedInterfaces.join(', ')} with ${interfacePartners.join(', ')}.`
        : 'No interface/contract is shared with another proposed task.',
    );

    const schemaTargets = task.closureSchemaTouches;
    push(
      'schema_boundary',
      schemaTargets.length > 0 || task.schemaFlag ? weights.schema_boundary : 0,
      schemaTargets.length > 0 || task.schemaFlag ? 'applied' : 'not_applicable',
      { schemaTouches: schemaTargets, schemaFiles: task.closure.schemaFiles, flag: task.schemaFlag },
      schemaTargets.length > 0 || task.schemaFlag
        ? 'Touches schema/migration boundary; sequence migrations under one owner.'
        : 'No schema/migration touch declared.',
    );

    push(
      'config_boundary',
      task.closureConfigFiles.length > 0 || task.configFlag ? weights.config_boundary : 0,
      task.closureConfigFiles.length > 0 || task.configFlag ? 'applied' : 'not_applicable',
      { configFiles: task.closureConfigFiles, flag: task.configFlag },
      task.closureConfigFiles.length > 0 || task.configFlag
        ? 'Touches configuration files; coordinate the final key order/values.'
        : 'No config touch declared.',
    );
    push(
      'lockfile_boundary',
      task.closureLockfiles.length > 0 || task.lockfileFlag ? weights.lockfile_boundary : 0,
      task.closureLockfiles.length > 0 || task.lockfileFlag ? 'applied' : 'not_applicable',
      { lockfiles: task.closureLockfiles, flag: task.lockfileFlag },
      task.closureLockfiles.length > 0 || task.lockfileFlag
        ? 'Touches a lockfile; a single writer regenerates it after rebase.'
        : 'No lockfile touch declared.',
    );
    push(
      'shared_component',
      task.sharedComponents.length > 0 ? weights.shared_component : 0,
      task.sharedComponents.length > 0 ? 'applied' : 'not_applicable',
      { components: task.sharedComponentIds, files: sortedUniqueStrings(task.sharedComponents.flatMap((c) => c.files)) },
      task.sharedComponents.length > 0
        ? `Touches shared component(s) ${task.sharedComponentIds.join(', ')}; coordinate with the component owner.`
        : 'No shared component is touched by this closure.',
    );

    const activeOwnerEntries = sortedUniqueStrings(task.ownershipOverlaps?.filter((o) => o.activity !== 'queued').map((o) => o.entryKey) ?? []);
    const activeOwnerFiles = sortedUniqueStrings(task.ownershipOverlaps?.filter((o) => o.activity !== 'queued').flatMap((o) => o.files) ?? []);
    push(
      'active_ownership_overlap',
      activeOwnerEntries.length > 0 ? weights.active_ownership_overlap : 0,
      activeOwnerEntries.length > 0 ? 'applied' : 'not_applicable',
      { entryKeys: activeOwnerEntries, files: activeOwnerFiles },
      activeOwnerEntries.length > 0
        ? `Overlaps active worktree/claim ${activeOwnerEntries.join(', ')}; coordinate with its owner before touching these files.`
        : 'No overlap with an active worktree or claim in the supplied ownership snapshot.',
    );
    const queuedEntries = sortedUniqueStrings(task.ownershipOverlaps?.filter((o) => o.activity === 'queued').map((o) => o.entryKey) ?? []);
    const queuedFiles = sortedUniqueStrings(task.ownershipOverlaps?.filter((o) => o.activity === 'queued').flatMap((o) => o.files) ?? []);
    push(
      'queued_ownership_overlap',
      queuedEntries.length > 0 ? weights.queued_ownership_overlap : 0,
      queuedEntries.length > 0 ? 'applied' : 'not_applicable',
      { entryKeys: queuedEntries, files: queuedFiles },
      queuedEntries.length > 0
        ? `Overlaps queued work ${queuedEntries.join(', ')}; coordinate order before assignment.`
        : 'No overlap with a queued task in the supplied ownership snapshot.',
    );

    const inCycle = cycleTaskIds.includes(task.taskId);
    push(
      'dependency_cycle',
      inCycle ? weights.dependency_cycle : 0,
      inCycle ? 'applied' : 'not_applicable',
      { inCycle, cycleTaskIds: inCycle ? cycleTaskIds : [] },
      inCycle
        ? 'Participates in a dependency cycle; extract the shared contract or split the files first.'
        : 'Not part of a dependency cycle.',
    );

    push(
      'unknown_impact',
      task.blocking ? weights.unknown_impact : 0,
      task.blocking ? 'applied' : 'not_applicable',
      { codes: task.blockingUnknownCodes },
      task.blocking
        ? `Impact data is incomplete (${task.blockingUnknownCodes.join(', ')}); a fail-closed charge is applied and the plan holds for verification.`
        : 'Impact data is complete for the supplied graph, ownership snapshot and paths.',
    );

    const hist = task.historicalConflictRate;
    if (hist.available) {
      const points = Math.min(weights.historical_conflict_rate, Math.round(hist.rate * weights.historical_conflict_rate));
      push(
        'historical_conflict_rate',
        points,
        'applied',
        { rate: hist.rate, samples: hist.samples, provenance: hist.provenance, matched: hist.matched },
        `Caller-supplied historical conflict rate ${hist.rate} (samples ${hist.samples}) scaled to ${points}/${weights.historical_conflict_rate} points.`,
      );
    } else {
      factors.push({
        code: 'historical_conflict_rate',
        label: FACTOR_LABELS.historical_conflict_rate,
        points: null,
        status: 'unavailable',
        observed: { rate: null, samples: null, provenance: 'unavailable' },
        rationale: 'No caller-supplied historical conflict rate matched this task; the factor is unavailable and was not invented.',
        maxPoints: weights.historical_conflict_rate,
      });
    }

    factors.sort((a, b) => compareStrings(a.code, b.code));
    const rawScore = factors.reduce((sum, factor) => sum + (typeof factor.points === 'number' ? factor.points : 0), 0);
    const score = Math.min(100, rawScore);
    const unknownFactors = factors.filter((factor) => factor.points === null);
    const ceiling = Math.min(100, score + unknownFactors.reduce((sum, factor) => sum + (factor.maxPoints ?? 0), 0));
    const thresholds = policy.risk.thresholds;
    let level = score >= thresholds.high ? 'high' : (score >= thresholds.medium ? 'medium' : 'low');
    let levelBasis = 'score';
    if (task.blocking && level === 'low') {
      level = 'medium';
      levelBasis = 'unknown_floor';
    }
    task.risk = {
      score,
      rawScore,
      capped: rawScore > 100,
      ceiling,
      level,
      levelBasis,
      thresholds: { medium: thresholds.medium, high: thresholds.high },
      factors,
      unknownFactorCodes: unknownFactors.map((factor) => factor.code).sort(compareStrings),
    };
  }

  // ---- confidence ---------------------------------------------------------
  const confidenceLevel = (score) => {
    const thresholds = policy.confidence;
    if (score >= thresholds.high) return 'high';
    if (score >= thresholds.medium) return 'medium';
    if (score >= thresholds.low) return 'low';
    return 'very_low';
  };

  for (const task of tasks) {
    let score = 1;
    const reasons = [];
    if (graph.status === 'complete') reasons.push('graph_complete');
    else if (graph.status === 'partial') {
      score *= 0.75;
      reasons.push('graph_partial');
    } else {
      score *= 0.35;
      reasons.push('graph_unavailable');
    }
    const directCount = task.directFiles.length;
    const unknownDirectCount = task.unknownFiles.filter((file) => task.directFiles.includes(file)).length;
    if (directCount === 0) {
      score *= 0.25;
      reasons.push('no_direct_files');
    } else if (unknownDirectCount > 0) {
      score *= Math.max(0.25, 1 - 0.5 * (unknownDirectCount / directCount));
      reasons.push('unknown_files_present');
    } else {
      reasons.push('all_direct_files_known');
    }
    if (task.estimatedFiles.length > 0) {
      score *= Math.max(0.5, 1 - 0.25 * (task.estimatedFiles.length / Math.max(1, directCount)));
      reasons.push('estimated_files_present');
    }
    if (task.closure.truncated) {
      score *= 0.6;
      reasons.push('closure_truncated');
    }
    if (ownership.status === 'available') reasons.push('ownership_available');
    else {
      score *= ownership.status === 'partial' ? 0.8 : 0.6;
      reasons.push(`ownership_${ownership.status}`);
    }
    if (task.historicalConflictRate.available) reasons.push('historical_conflict_rates_supplied');
    else {
      score -= 0.05;
      reasons.push('historical_conflict_rates_unavailable');
    }
    score = clamp(round4(score), 0, 1);
    task.confidence = {
      score,
      level: confidenceLevel(score),
      reasons: sortedUniqueStrings(reasons),
      unknownFiles: task.unknownFiles,
    };
  }

  // ---- waves / scheduling ------------------------------------------------
  const hardConflictNeighbors = new Map(tasks.map((task) => [task.taskId, new Set()]));
  for (const pair of conflictPairs) {
    if (pair.severity !== 'high') continue;
    hardConflictNeighbors.get(pair.taskIds[0])?.add(pair.taskIds[1]);
    hardConflictNeighbors.get(pair.taskIds[1])?.add(pair.taskIds[0]);
  }

  let waves = [];
  let waveByTask = {};
  let strategy;

  const blockingTasks = tasks.filter((task) => task.blocking);
  const blockingUnknown = blockingTasks.length > 0;

  if (tasks.length === 0) {
    strategy = 'needs_input';
  } else if (blockingUnknown) {
    strategy = 'hold_for_verification';
  } else if (cycles.length > 0) {
    strategy = 'resolve_cycles_first';
  } else {
    const waveOf = new Map();
    const incoming = new Map(tasks.map((task) => [task.taskId, []]));
    for (const edge of dependencyEdges) incoming.get(edge.to)?.push(edge.from);
    for (const id of topologicalOrder) {
      let wave = 0;
      for (const dep of incoming.get(id) ?? []) wave = Math.max(wave, (waveOf.get(dep) ?? 0) + 1);
      const neighbors = hardConflictNeighbors.get(id) ?? new Set();
      for (;;) {
        let clash = false;
        for (const other of neighbors) {
          if (waveOf.get(other) === wave) {
            clash = true;
            break;
          }
        }
        if (!clash) break;
        wave += 1;
      }
      waveOf.set(id, wave);
    }
    const maxWave = Math.max(0, ...Array.from(waveOf.values()));
    for (let w = 0; w <= maxWave; w += 1) {
      waves.push(tasks.map((task) => task.taskId).filter((id) => waveOf.get(id) === w).sort(compareStrings));
    }
    waveByTask = sortedObjectFromEntries(tasks.map((task) => [task.taskId, waveOf.get(task.taskId)]));
    const hasRequiredCoordination = coordination.some((entry) => entry.required);
    const anyWaveHasMultiple = waves.some((wave) => wave.length > 1);
    if (waves.length <= 1) strategy = hasRequiredCoordination ? 'parallel_with_coordination' : 'parallel';
    else strategy = anyWaveHasMultiple ? 'parallel_in_waves' : 'sequential';
  }

  if (blockingUnknown || cycles.length > 0) {
    waves = [];
    waveByTask = {};
  }

  const coordinationCodesForTask = (taskId) => sortedUniqueStrings(coordination.filter((entry) => entry.taskIds.includes(taskId)).map((entry) => entry.code));

  for (const task of tasks) {
    let posture;
    if (task.blocking) posture = 'verify_first';
    else if (cycleTaskIds.includes(task.taskId)) posture = 'resolve_cycle';
    else if (task.ownershipOverlaps?.some((o) => o.activity !== 'queued' && o.severity === 'high')) posture = 'coordinate_with_active_owner';
    else if (task.overlaps.some((o) => o.severity === 'high')) posture = 'serialize';
    else if (coordinationCodesForTask(task.taskId).length > 0) posture = 'coordinate_then_parallel';
    else posture = 'parallel';
    task.posture = posture;
    task.parallelEligible = posture === 'parallel' || posture === 'coordinate_then_parallel';
    task.wave = waveByTask[task.taskId] === undefined ? null : waveByTask[task.taskId];
    task.coordinationCodes = coordinationCodesForTask(task.taskId);
  }

  const rationale = [];
  if (tasks.length === 0) rationale.push({ code: 'no_changes', detail: 'No proposed changes were supplied; there is nothing to plan.' });
  if (blockingUnknown) rationale.push({ code: 'blocking_unknowns', detail: 'At least one task has incomplete graph/ownership/path data. The plan holds for verification instead of assuming no overlap.' });
  if (cycles.length > 0) rationale.push({ code: 'dependency_cycles', detail: `Dependency cycle(s) involve ${cycleTaskIds.join(', ')}; no parallel schedule is proposed until they are broken.` });
  if (tasks.length > 0 && !blockingUnknown && cycles.length === 0) {
    if (waves.length <= 1) rationale.push({ code: 'single_wave', detail: 'All tasks fit one dependency/hard-conflict wave.' });
    else rationale.push({ code: 'multiple_waves', detail: `${waves.length} waves follow dependency edges and high-severity file conflicts.` });
    if (conflictPairs.length === 0) rationale.push({ code: 'no_predicted_overlap', detail: 'No predicted overlap between proposed tasks was found in the supplied graph or ownership snapshot.' });
    else rationale.push({ code: 'predicted_overlaps', detail: `${conflictPairs.length} predicted conflict pair(s) in ${conflictGroups.length} conflict group(s); coordination is listed per pair and group.` });
    if (coordination.some((entry) => entry.required)) rationale.push({ code: 'coordination_required', detail: `${coordination.length} required coordination item(s) must be resolved before or during the scheduled waves.` });
    if (ownershipConflicts.length > 0) rationale.push({ code: 'ownership_overlap', detail: `${ownershipConflicts.length} overlap(s) with active, queued or claimed work require coordination with the current owner.` });
  }
  rationale.sort((a, b) => compareStrings(a.code, b.code));

  const scheduling = {
    strategy,
    waves,
    waveByTask,
    rationale,
    parallelizable: strategy === 'parallel' || strategy === 'parallel_with_coordination' || strategy === 'parallel_in_waves',
    note: 'Scheduling is advisory. It assigns no task, authorizes no merge and mutates nothing.',
  };

  // ---- data quality / unknowns / confidence ------------------------------
  const unknownTaskRecords = [];
  for (const task of tasks) {
    for (const file of task.unknownFiles) {
      unknownTaskRecords.push({
        code: 'unknown_file',
        scope: 'task',
        taskId: task.taskId,
        path: file,
        blocking: true,
        detail: `File ${file} is not present in the supplied repository graph; reverse dependents are unknown.`,
      });
      addWarning(ctx, 'unknown_file', `File ${file} is not present in the supplied repository graph (task ${task.taskId}); reverse dependents are unknown.`, { taskId: task.taskId, path: file });
    }
    if (task.impactFiles.length === 0) {
      unknownTaskRecords.push({
        code: 'task_without_files',
        scope: 'task',
        taskId: task.taskId,
        blocking: true,
        detail: `Task ${task.taskId} declares no files; its impact closure cannot be computed.`,
      });
      addWarning(ctx, 'task_without_files', `Task ${task.taskId} declares no files; its impact closure cannot be computed.`, { taskId: task.taskId });
    }
    if (task.closure.truncated) {
      unknownTaskRecords.push({
        code: 'closure_truncated',
        scope: 'task',
        taskId: task.taskId,
        blocking: true,
        detail: `Task ${task.taskId} impact closure was truncated (${task.closure.truncationReasons.join(', ')}); closure is incomplete.`,
      });
      addWarning(ctx, 'closure_truncated', `Task ${task.taskId} impact closure was truncated (${task.closure.truncationReasons.join(', ')}).`, { taskId: task.taskId });
    }
  }

  // Per-task unknowns that were collected during normalization are already in ctx.
  const unknowns = finalizeUnknowns([...ctx.unknowns, ...unknownTaskRecords]);
  const warnings = finalizeWarnings(ctx.warnings);
  const blockingUnknownCount = unknowns.filter((unknown) => unknown.blocking).length;

  const taskConfidenceScores = tasks.map((task) => task.confidence.score);
  const planConfidenceScore = tasks.length === 0
    ? 0
    : round4(taskConfidenceScores.reduce((sum, score) => sum + score, 0) / tasks.length);
  const confidenceReasons = sortedUniqueStrings(tasks.flatMap((task) => task.confidence.reasons));
  if (tasks.length === 0) confidenceReasons.push('no_changes');
  if (!history.entries.length) confidenceReasons.push('historical_conflict_rates_unavailable');

  const confidence = {
    score: planConfidenceScore,
    level: tasks.length === 0 ? 'very_low' : confidenceLevel(planConfidenceScore),
    reasons: sortedUniqueStrings(confidenceReasons),
    blockingUnknownCount,
    taskScores: sortedObjectFromEntries(tasks.map((task) => [task.taskId, task.confidence.score])),
  };

  const dataQuality = {
    graph: {
      status: graph.status,
      nodeCount: graph.nodes.size,
      edgeCount: graph.edgeCount,
      edgeTypes: sortedObjectFromEntries(Object.keys(graph.edgeTypes).sort(compareStrings).map((key) => [key, graph.edgeTypes[key]])),
    },
    ownership: {
      status: ownership.status,
      activeWorktreeCount: ownership.activeWorktrees.length,
      queuedCount: ownership.queues.length,
      claimCount: ownership.claims.length,
    },
    historicalConflictRates: {
      status: history.status,
      usableEntryCount: history.entries.length,
      rawEntryCount: history.rawEntryCount,
    },
  };

  // ---- status, summary, counts -------------------------------------------
  let status;
  if (tasks.length === 0) status = 'needs_input';
  else if (blockingUnknown) status = 'needs_verification';
  else if (cycles.length > 0) status = 'needs_resolution';
  else status = 'planned';

  const counts = {
    taskCount: tasks.length,
    changeCount: changesRaw.length,
    warningCount: warnings.length,
    unknownCount: unknowns.length,
    blockingUnknownCount,
    conflictPairCount: conflictPairs.length,
    conflictGroupCount: conflictGroups.length,
    highSeverityPairCount: conflictPairs.filter((pair) => pair.severity === 'high').length,
    dependencyEdgeCount: dependencyEdges.length,
    cycleCount: cycles.length,
    coordinationCount: coordination.length,
    ownershipConflictCount: ownershipConflicts.length,
    sharedFileOwnershipCount: sharedFileOwnership.length,
    sharedComponentCount: sharedComponents.length,
    waveCount: waves.length,
  };

  const summary = {
    status,
    strategy,
    taskCount: counts.taskCount,
    changeCount: counts.changeCount,
    conflictPairCount: counts.conflictPairCount,
    conflictGroupCount: counts.conflictGroupCount,
    highSeverityPairCount: counts.highSeverityPairCount,
    dependencyEdgeCount: counts.dependencyEdgeCount,
    cycleCount: counts.cycleCount,
    coordinationCount: counts.coordinationCount,
    ownershipConflictCount: counts.ownershipConflictCount,
    blockingUnknownCount,
    taskOrder: dependencyOrder.order,
    tasksNeedingVerification: blockingTasks.map((task) => task.taskId).sort(compareStrings),
    tasksWithHighRisk: tasks.filter((task) => task.risk.level === 'high').map((task) => task.taskId).sort(compareStrings),
    tasksNeedingCoordination: tasks.filter((task) => task.coordinationCodes.length > 0).map((task) => task.taskId).sort(compareStrings),
    parallelEligibleTaskIds: tasks.filter((task) => task.parallelEligible).map((task) => task.taskId).sort(compareStrings),
  };

  const limits = [
    'Predictions use only the caller-supplied graph, shared-component map, ownership snapshot and historical rates; no repository, filesystem or network inspection is performed.',
    'Historical conflict rates are used only when supplied with a rate and samples; they are never estimated or invented.',
    'Impact closure follows reverse dependency edges from declared/estimated files plus graph tests, interfaces, packages and declared schema/config/lockfile boundaries; unreferenced files are not discovered.',
    'Risk scores are additive, policy-weighted relative indicators, not calibrated probabilities.',
    'Conflicts are predictions only: conflictObserved is false and no actual merge conflict is claimed.',
    'No merge, assignment or repository mutation is authorized by this plan; requiresHumanReview is always true.',
  ];

  const plan = {
    schema: CHANGE_IMPACT_PLAN_SCHEMA,
    kind: 'change-impact-plan',
    generatedAt: nowIso,
    now: nowIso,
    sideEffects: false,
    advisoryOnly: true,
    predictionOnly: true,
    conflictObserved: false,
    authorization: {
      mergeAuthorized: false,
      autoMerge: false,
      autoApprove: false,
      assignmentAuthorized: false,
      mutationAllowed: false,
      requiresHumanReview: true,
      note: 'Advisory prediction only. This plan never authorizes a merge, assignment or repository mutation; a human integrator must review and decide.',
    },
    status,
    summary,
    counts,
    scheduling,
    taskOrder: dependencyOrder.order,
    dependencyOrder,
    tasks,
    conflictPairs,
    conflictGroups,
    ownershipConflicts,
    sharedFileOwnership,
    sharedComponents,
    coordination,
    warnings,
    unknowns,
    confidence,
    dataQuality,
    limits,
    policy,
  };

  return deepFreeze(plan);
}

export default planChangeImpact;
