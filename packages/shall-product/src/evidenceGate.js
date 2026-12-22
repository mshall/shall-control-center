/**
 * V10 QA-01 / V7.1 P0-08 — pure deterministic independent quality and
 * evidence gate.
 *
 * The gate evaluates a frozen, predeclared plan (mandatory weighted criteria,
 * numeric thresholds, exact test commands, negative controls) against
 * submitted evidence records, independent reviews and optional waivers for a
 * candidate that has already been integrated.
 *
 * It is deliberately a pure data-in/data-out core:
 *   - no filesystem, database, network, process, timer or randomness access;
 *   - no wall-clock or randomness calls — callers MUST inject a clock
 *     (`options.now` or `options.clock`) and every timestamp is caller data;
 *   - inputs are never mutated and reports are deeply frozen;
 *   - all digests are SHA-256 over a canonical JSON encoding.
 *
 * Fail-closed rules:
 *   - criteria are predeclared and sealed before dispatch; adding/changing a
 *     criterion breaks the plan digest and is rejected;
 *   - a criterion is "verified" only when its latest relevant evidence has a
 *     passing outcome, satisfies the declared numeric threshold, reports all
 *     mandatory negative controls as ACTUALLY FAILING, was produced against
 *     the exact integrated candidate, still matches the current source /
 *     dependency / model / dataset / policy / build / environment binding,
 *     is fresh, and has an independent reviewer whose identity is different
 *     from the implementer's;
 *   - skipped, flaky, unsupported, missing, failed, stale or invalid evidence
 *     is never counted as verified weight;
 *   - missing or stale evidence for a mandatory criterion blocks;
 *   - the exact declared changed-file set must equal the integrated diff;
 *   - the aggregate verified percentage is informational only — a blocker
 *     (critical or otherwise) always makes the verdict "blocked";
 *   - a worker/implementer cannot approve or waive its own work, and no waiver
 *     can satisfy a mandatory criterion.
 *
 * This module is NOT runtime wiring: it has no persistence, HTTP route, UI,
 * scheduler or provider integration. The caller supplies all records.
 *
 * Directive anchors:
 *   docs/implementation/V7_1_TO_V8_REQUIREMENTS_REGISTER.md P0-08
 *   docs/implementation/V7_1_AUTHORITATIVE_CROSSWALK.md QA-01 and §16 R01/R02/R07
 *   docs/implementation/workstreams/v10-qa01-evidence-gate.md
 */

import { createHash } from 'node:crypto';

export const EVIDENCE_GATE_VERSION = 1;
export const EVIDENCE_GATE_PLAN_SCHEMA = 'shall.evidenceGate.plan.v1';
export const EVIDENCE_GATE_REPORT_SCHEMA = 'shall.evidenceGate.report.v1';

export const EVIDENCE_GATE_RISKS = Object.freeze(['low', 'medium', 'high', 'critical']);
export const EVIDENCE_GATE_DOMAINS = Object.freeze([
  'correctness',
  'architecture',
  'security',
  'performance',
  'accessibility',
  'ui',
  'data',
  'ai',
  'cost',
  'recovery',
]);
export const EVIDENCE_GATE_OUTCOMES = Object.freeze(['passed', 'failed', 'skipped', 'flaky', 'unsupported', 'missing']);
export const EVIDENCE_GATE_COMPARATORS = Object.freeze(['gte', 'gt', 'lte', 'lt', 'eq']);
export const EVIDENCE_GATE_BINDING_FIELDS = Object.freeze([
  'sourceDigest',
  'dependencies',
  'model',
  'dataset',
  'policy',
  'build',
  'environment',
]);
export const EVIDENCE_GATE_STATUSES = Object.freeze([
  'verified',
  'failed',
  'missing',
  'stale',
  'skipped',
  'flaky',
  'unsupported',
  'pending_review',
  'rejected',
  'waived',
  'invalid',
]);
export const EVIDENCE_GATE_VERDICTS = Object.freeze(['pass', 'blocked']);
export const EVIDENCE_GATE_WAIVER_AUTHORITIES = Object.freeze(['quality_owner', 'release_owner']);
export const EVIDENCE_GATE_REVIEW_VERDICTS = Object.freeze(['approved', 'rejected']);

const RISK_RANK = Object.freeze({ critical: 0, high: 1, medium: 2, low: 3 });
const PLAN_BODY_KEYS = Object.freeze([
  'gateId',
  'predeclaredAt',
  'dispatchAt',
  'maxAgeMs',
  'requiredDomains',
  'declaredChangedFiles',
  'criteria',
]);
const PLAN_KEYS = Object.freeze([...PLAN_BODY_KEYS, 'schema', 'version', 'planDigest']);
const PLAN_INPUT_KEYS = Object.freeze([
  'gateId',
  'dispatchAt',
  'maxAgeMs',
  'requiredDomains',
  'declaredChangedFiles',
  'criteria',
]);
const CRITERION_KEYS = Object.freeze([
  'id',
  'title',
  'description',
  'domain',
  'risk',
  'mandatory',
  'weight',
  'threshold',
  'test',
  'negativeControls',
]);
const THRESHOLD_KEYS = Object.freeze(['metric', 'comparator', 'value']);
const TEST_KEYS = Object.freeze(['command', 'version']);
const NEGATIVE_DECLARATION_KEYS = Object.freeze(['id', 'command', 'version']);
const EVIDENCE_KEYS = Object.freeze([
  'id',
  'criterionId',
  'implementerId',
  'outcome',
  'observedAt',
  'expiresAt',
  'binding',
  'test',
  'metrics',
  'negativeControls',
  'integrated',
  'integrationId',
  'evidenceRef',
  'notes',
]);
const NEGATIVE_RESULT_KEYS = Object.freeze(['id', 'command', 'version', 'outcome', 'observedAt', 'exitCode']);
const REVIEW_KEYS = Object.freeze([
  'id',
  'reviewerId',
  'criterionId',
  'evidenceId',
  'evidenceDigest',
  'candidateDigest',
  'verdict',
  'reviewedAt',
  'notes',
]);
const WAIVER_KEYS = Object.freeze(['id', 'criterionId', 'actorId', 'authority', 'reason', 'approvedAt', 'expiresAt']);
const CANDIDATE_KEYS = Object.freeze(['id', 'sourceDigest', 'integrated', 'integrationId', 'actualChangedFiles']);
const EVALUATE_KEYS = Object.freeze(['plan', 'evidence', 'reviews', 'waivers', 'candidate', 'currentBinding']);

export class EvidenceGateError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'EvidenceGateError';
    this.code = code;
  }
}

function fail(code, message) {
  throw new EvidenceGateError(code.startsWith('evidenceGate/') ? code : `evidenceGate/${code}`, message);
}

function invalid(message) {
  fail('invalid-input', message);
}

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function assertAllowedKeys(value, allowed, label) {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) invalid(`${label} has unknown field "${key}".`);
  }
}

function compareStrings(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function normalizeIdentity(value) {
  return value.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');
}

function round6(value) {
  return Math.round(value * 1e6) / 1e6;
}

function requireString(value, label, maxLength = 2000) {
  if (typeof value !== 'string') invalid(`${label} must be a non-empty string.`);
  const trimmed = value.trim();
  if (trimmed.length === 0) invalid(`${label} must be a non-empty string.`);
  if (trimmed.length > maxLength) invalid(`${label} exceeds ${maxLength} characters.`);
  return trimmed;
}

function requireId(value, label) {
  return requireString(value, label, 200);
}

function requirePlainObject(value, label) {
  if (!isPlainObject(value)) invalid(`${label} must be a plain object.`);
  return value;
}

function requireArray(value, label, maxLength = 5000) {
  if (!Array.isArray(value)) invalid(`${label} must be an array.`);
  if (value.length > maxLength) invalid(`${label} exceeds ${maxLength} entries.`);
  return value;
}

function requireEnum(value, allowed, label) {
  if (typeof value !== 'string' || !allowed.includes(value)) {
    invalid(`${label} must be one of: ${allowed.join(', ')}.`);
  }
  return value;
}

function requirePositiveFinite(value, label) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    invalid(`${label} must be a positive finite number.`);
  }
  return value;
}

function normalizeTime(value, label) {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) invalid(`${label} must be a finite epoch-millisecond number, ISO timestamp or Date.`);
    return value;
  }
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    if (!Number.isFinite(parsed)) invalid(`${label} is not a parseable timestamp: "${value}".`);
    return parsed;
  }
  if (value instanceof Date) {
    const ms = value.getTime();
    if (!Number.isFinite(ms)) invalid(`${label} is an invalid Date.`);
    return ms;
  }
  invalid(`${label} must be a finite epoch-millisecond number, ISO timestamp or Date.`);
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
    if (!Number.isFinite(value)) invalid('Canonical JSON does not accept non-finite numbers.');
    return JSON.stringify(value);
  }
  if (type === 'boolean') return value ? 'true' : 'false';
  if (type !== 'object') invalid(`Canonical JSON cannot encode a value of type ${type}.`);
  if (seen.has(value)) invalid('Canonical JSON cannot encode a circular structure.');
  seen.add(value);
  let text;
  if (Array.isArray(value)) {
    text = `[${value.map((item) => canonicalJson(item, seen)).join(',')}]`;
  } else {
    if (!isPlainObject(value)) invalid('Canonical JSON only accepts plain objects and arrays.');
    const keys = Object.keys(value).sort(compareStrings);
    text = `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key], seen)}`).join(',')}}`;
  }
  seen.delete(value);
  return text;
}

function sha256Text(text) {
  return `sha256:${createHash('sha256').update(text).digest('hex')}`;
}

function digestValue(value) {
  return sha256Text(canonicalJson(value));
}

function deepFreeze(value) {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
}

function resolveNow(options) {
  if (options === undefined) options = {};
  if (!isPlainObject(options)) invalid('options must be a plain object.');
  assertAllowedKeys(options, ['now', 'clock'], 'options');
  if (options.now !== undefined) return normalizeTime(options.now, 'options.now');
  if (typeof options.clock === 'function') {
    return normalizeTime(options.clock(), 'options.clock()');
  }
  fail(
    'missing-clock',
    'An injected clock is required: pass options.now or options.clock. This module never reads the wall clock.',
  );
}

function normalizeChangedFiles(value, label) {
  const list = requireArray(value, label);
  const out = new Set();
  for (const item of list) {
    if (typeof item !== 'string') invalid(`${label} entries must be strings.`);
    let path = item.trim().replace(/\\/g, '/');
    if (path.length === 0) invalid(`${label} contains an empty path.`);
    if (path.includes('\u0000')) invalid(`${label} contains a NUL path.`);
    if (path.startsWith('/') || /^[A-Za-z]:\//.test(path)) invalid(`${label} must contain workspace-relative paths, got "${item}".`);
    path = path.replace(/\/+/g, '/');
    while (path.startsWith('./')) path = path.slice(2);
    const segments = [];
    for (const segment of path.split('/')) {
      if (segment === '' || segment === '.') continue;
      if (segment === '..') invalid(`${label} path traversal is not allowed: "${item}".`);
      segments.push(segment);
    }
    if (segments.length === 0 || path.endsWith('/')) invalid(`${label} contains an invalid file path: "${item}".`);
    out.add(segments.join('/'));
  }
  return [...out].sort(compareStrings);
}

function normalizeDependencies(value, label) {
  if (typeof value === 'string') return requireString(value, label, 4096);
  if (Array.isArray(value)) {
    const out = value.map((item, index) => {
      if (typeof item === 'string') return requireString(item, `${label}[${index}]`, 1000);
      if (!isPlainObject(item)) invalid(`${label}[${index}] must be a string or a { name, version, digest } object.`);
      assertAllowedKeys(item, ['name', 'version', 'digest'], `${label}[${index}]`);
      const normalized = { name: requireString(item.name, `${label}[${index}].name`, 500) };
      if (item.version !== undefined) normalized.version = requireString(item.version, `${label}[${index}].version`, 500);
      if (item.digest !== undefined) normalized.digest = requireString(item.digest, `${label}[${index}].digest`, 1000);
      return normalized;
    });
    const byKey = new Map();
    for (const item of out) byKey.set(canonicalJson(item), item);
    return [...byKey.keys()].sort(compareStrings).map((key) => byKey.get(key));
  }
  if (isPlainObject(value)) {
    // An explicit map (for example lockfile name -> version/digest) is kept as
    // data; canonical JSON ordering makes comparisons stable.
    canonicalJson(value);
    return JSON.parse(canonicalJson(value));
  }
  invalid(`${label} must be a non-empty digest string, an array of dependencies, or an explicit dependency map.`);
  return undefined;
}

function normalizeBinding(value, label) {
  const raw = requirePlainObject(value, label);
  assertAllowedKeys(raw, EVIDENCE_GATE_BINDING_FIELDS, label);
  const out = {};
  out.sourceDigest = requireString(raw.sourceDigest, `${label}.sourceDigest`, 512);
  out.dependencies = normalizeDependencies(raw.dependencies, `${label}.dependencies`);
  for (const field of ['model', 'dataset', 'policy', 'build', 'environment']) {
    const fieldValue = raw[field];
    if (typeof fieldValue === 'string') {
      out[field] = requireString(fieldValue, `${label}.${field}`, 1000);
    } else if (isPlainObject(fieldValue) && Object.keys(fieldValue).length > 0) {
      canonicalJson(fieldValue);
      out[field] = JSON.parse(canonicalJson(fieldValue));
    } else {
      invalid(`${label}.${field} must be a non-empty string or a non-empty plain object.`);
    }
  }
  return out;
}

function bindingFieldKey(value) {
  return canonicalJson(value);
}

/**
 * Compare an evidence record's binding with the current expected binding and
 * return the exact field names that changed.
 */
export function compareEvidenceBinding(evidenceBinding, currentBinding) {
  const a = normalizeBinding(evidenceBinding, 'evidenceBinding');
  const b = normalizeBinding(currentBinding, 'currentBinding');
  const mismatchedFields = EVIDENCE_GATE_BINDING_FIELDS.filter(
    (field) => bindingFieldKey(a[field]) !== bindingFieldKey(b[field]),
  );
  return { matches: mismatchedFields.length === 0, mismatchedFields };
}

function normalizeThreshold(value, label) {
  const raw = requirePlainObject(value, label);
  assertAllowedKeys(raw, THRESHOLD_KEYS, label);
  const metric = requireString(raw.metric, `${label}.metric`, 200);
  const comparator = requireEnum(raw.comparator, EVIDENCE_GATE_COMPARATORS, `${label}.comparator`);
  if (typeof raw.value !== 'number' || !Number.isFinite(raw.value)) invalid(`${label}.value must be a finite number.`);
  return { metric, comparator, value: raw.value };
}

function normalizeTest(value, label) {
  const raw = requirePlainObject(value, label);
  assertAllowedKeys(raw, TEST_KEYS, label);
  return {
    command: requireString(raw.command, `${label}.command`, 1000),
    version: requireString(raw.version, `${label}.version`, 300),
  };
}

function normalizeNegativeDeclarations(value, label) {
  if (value === undefined || value === null) return [];
  const list = requireArray(value, label, 1000);
  const out = [];
  const ids = new Set();
  for (let index = 0; index < list.length; index += 1) {
    const raw = requirePlainObject(list[index], `${label}[${index}]`);
    assertAllowedKeys(raw, NEGATIVE_DECLARATION_KEYS, `${label}[${index}]`);
    const id = requireId(raw.id, `${label}[${index}].id`);
    if (ids.has(id)) fail('duplicate_negative_control', `${label} repeats negative control id "${id}".`);
    ids.add(id);
    out.push({
      id,
      command: requireString(raw.command, `${label}[${index}].command`, 1000),
      version: requireString(raw.version, `${label}[${index}].version`, 300),
    });
  }
  out.sort((a, b) => compareStrings(a.id, b.id));
  return out;
}

function normalizeCriterion(raw, label) {
  const value = requirePlainObject(raw, label);
  assertAllowedKeys(value, CRITERION_KEYS, label);
  const id = requireId(value.id, `${label}.id`);
  const title = requireString(value.title, `${label}.title`, 500);
  const domain = requireEnum(value.domain, EVIDENCE_GATE_DOMAINS, `${label}.domain`);
  const risk = requireEnum(value.risk, EVIDENCE_GATE_RISKS, `${label}.risk`);
  const mandatory = value.mandatory === undefined ? true : value.mandatory;
  if (typeof mandatory !== 'boolean') invalid(`${label}.mandatory must be a boolean.`);
  if (risk === 'critical' && !mandatory) {
    fail('critical_criterion_must_be_mandatory', `${label} "${id}" has critical risk and must be mandatory.`);
  }
  const weight = value.weight === undefined ? 1 : requirePositiveFinite(value.weight, `${label}.weight`);
  const threshold = normalizeThreshold(value.threshold, `${label}.threshold`);
  const test = normalizeTest(value.test, `${label}.test`);
  const negativeControls = normalizeNegativeDeclarations(value.negativeControls, `${label}.negativeControls`);
  const description =
    value.description === undefined || value.description === null
      ? null
      : requireString(value.description, `${label}.description`, 2000);
  return { id, title, description, domain, risk, mandatory, weight, threshold, test, negativeControls };
}

function normalizeRequiredDomains(value, label) {
  const list = requireArray(value, label);
  if (list.length === 0) invalid(`${label} must name at least one required quality domain.`);
  const out = new Set();
  for (const domain of list) {
    requireEnum(domain, EVIDENCE_GATE_DOMAINS, `${label} entry`);
    out.add(domain);
  }
  return [...out].sort(compareStrings);
}

function normalizePlanBody(raw, label) {
  const value = requirePlainObject(raw, label);
  assertAllowedKeys(value, PLAN_BODY_KEYS, label);
  const gateId = requireId(value.gateId, `${label}.gateId`);
  const predeclaredAt = normalizeTime(value.predeclaredAt, `${label}.predeclaredAt`);
  const dispatchAt = normalizeTime(value.dispatchAt, `${label}.dispatchAt`);
  if (!(predeclaredAt < dispatchAt)) {
    fail(
      'criteria_not_predeclared_before_dispatch',
      `${label}.criteria must be predeclared strictly before dispatch (predeclaredAt ${predeclaredAt} is not before dispatchAt ${dispatchAt}).`,
    );
  }
  if (!Number.isSafeInteger(value.maxAgeMs) || value.maxAgeMs <= 0) {
    invalid(`${label}.maxAgeMs must be a positive safe integer number of milliseconds.`);
  }
  const maxAgeMs = value.maxAgeMs;
  const requiredDomains = normalizeRequiredDomains(value.requiredDomains, `${label}.requiredDomains`);
  const declaredChangedFiles = normalizeChangedFiles(value.declaredChangedFiles, `${label}.declaredChangedFiles`);
  const rawCriteria = requireArray(value.criteria, `${label}.criteria`);
  if (rawCriteria.length === 0) invalid(`${label}.criteria must contain at least one criterion.`);
  const criteria = rawCriteria.map((item, index) => normalizeCriterion(item, `${label}.criteria[${index}]`));
  const ids = new Set();
  for (const criterion of criteria) {
    if (ids.has(criterion.id)) fail('duplicate_criterion', `${label}.criteria repeats id "${criterion.id}".`);
    ids.add(criterion.id);
  }
  for (const domain of requiredDomains) {
    if (!criteria.some((criterion) => criterion.domain === domain && criterion.mandatory)) {
      fail(
        'required_domain_not_covered',
        `${label}.requiredDomains includes "${domain}" but no mandatory criterion covers that domain.`,
      );
    }
  }
  criteria.sort((a, b) => RISK_RANK[a.risk] - RISK_RANK[b.risk] || compareStrings(a.id, b.id));
  return { gateId, predeclaredAt, dispatchAt, maxAgeMs, requiredDomains, declaredChangedFiles, criteria };
}

/**
 * Freeze/predeclare the acceptance plan. `now` is caller-injected and must be
 * strictly before `dispatchAt`. The returned plan is deeply frozen and carries
 * a plan digest covering every field; editing it after the fact is detectable.
 */
export function predeclareEvidencePlan(input, options = {}) {
  const now = resolveNow(options);
  const raw = requirePlainObject(input, 'plan input');
  assertAllowedKeys(raw, PLAN_INPUT_KEYS, 'plan input');
  const body = normalizePlanBody(
    {
      gateId: raw.gateId,
      predeclaredAt: now,
      dispatchAt: raw.dispatchAt,
      maxAgeMs: raw.maxAgeMs,
      requiredDomains: raw.requiredDomains,
      declaredChangedFiles: raw.declaredChangedFiles,
      criteria: raw.criteria,
    },
    'plan',
  );
  const unsigned = {
    schema: EVIDENCE_GATE_PLAN_SCHEMA,
    version: EVIDENCE_GATE_VERSION,
    ...body,
  };
  const planDigest = digestValue(unsigned);
  return deepFreeze({ ...unsigned, planDigest });
}

function validatePlan(raw) {
  const value = requirePlainObject(raw, 'plan');
  assertAllowedKeys(value, PLAN_KEYS, 'plan');
  if (value.schema !== EVIDENCE_GATE_PLAN_SCHEMA) invalid(`plan.schema must be "${EVIDENCE_GATE_PLAN_SCHEMA}".`);
  if (value.version !== EVIDENCE_GATE_VERSION) invalid(`plan.version must be ${EVIDENCE_GATE_VERSION}.`);
  const body = normalizePlanBody(
    {
      gateId: value.gateId,
      predeclaredAt: value.predeclaredAt,
      dispatchAt: value.dispatchAt,
      maxAgeMs: value.maxAgeMs,
      requiredDomains: value.requiredDomains,
      declaredChangedFiles: value.declaredChangedFiles,
      criteria: value.criteria,
    },
    'plan',
  );
  const unsigned = {
    schema: EVIDENCE_GATE_PLAN_SCHEMA,
    version: EVIDENCE_GATE_VERSION,
    ...body,
  };
  const expectedDigest = digestValue(unsigned);
  if (value.planDigest !== expectedDigest) {
    fail('plan_digest_mismatch', 'plan digest does not match the sealed plan contents; refusing to evaluate a modified plan.');
  }
  return { ...unsigned, planDigest: value.planDigest };
}

function normalizeMetrics(value, label) {
  if (value === undefined || value === null) return {};
  const raw = requirePlainObject(value, label);
  const out = {};
  for (const key of Object.keys(raw)) {
    if (key.trim().length === 0) invalid(`${label} contains an empty metric name.`);
    const metric = raw[key];
    if (typeof metric !== 'number' || !Number.isFinite(metric)) {
      invalid(`${label}.${key} must be a finite number (missing/unknown values are not numeric evidence).`);
    }
    out[key] = metric;
  }
  return out;
}

function normalizeNegativeResults(value, label) {
  if (value === undefined || value === null) return [];
  const list = requireArray(value, label, 1000);
  const out = [];
  const ids = new Set();
  for (let index = 0; index < list.length; index += 1) {
    const raw = requirePlainObject(list[index], `${label}[${index}]`);
    assertAllowedKeys(raw, NEGATIVE_RESULT_KEYS, `${label}[${index}]`);
    const id = requireId(raw.id, `${label}[${index}].id`);
    if (ids.has(id)) fail('duplicate_negative_control', `${label} repeats negative control id "${id}".`);
    ids.add(id);
    const outcome = requireEnum(raw.outcome, EVIDENCE_GATE_OUTCOMES, `${label}[${index}].outcome`);
    let observedAt = null;
    if (raw.observedAt !== undefined && raw.observedAt !== null) {
      observedAt = normalizeTime(raw.observedAt, `${label}[${index}].observedAt`);
    }
    let exitCode = null;
    if (raw.exitCode !== undefined && raw.exitCode !== null) {
      if (typeof raw.exitCode !== 'number' || !Number.isFinite(raw.exitCode)) {
        invalid(`${label}[${index}].exitCode must be a finite number when present.`);
      }
      exitCode = raw.exitCode;
    }
    out.push({
      id,
      command: requireString(raw.command, `${label}[${index}].command`, 1000),
      version: requireString(raw.version, `${label}[${index}].version`, 300),
      outcome,
      observedAt,
      exitCode,
    });
  }
  out.sort((a, b) => compareStrings(a.id, b.id));
  return out;
}

function normalizeEvidenceRecord(raw, label) {
  const value = requirePlainObject(raw, label);
  assertAllowedKeys(value, EVIDENCE_KEYS, label);
  const id = requireId(value.id, `${label}.id`);
  const criterionId = requireId(value.criterionId, `${label}.criterionId`);
  const implementerId = requireString(value.implementerId, `${label}.implementerId`, 200);
  const outcome = requireEnum(value.outcome, EVIDENCE_GATE_OUTCOMES, `${label}.outcome`);
  const observedAt = normalizeTime(value.observedAt, `${label}.observedAt`);
  let expiresAt = null;
  if (value.expiresAt !== undefined && value.expiresAt !== null) {
    expiresAt = normalizeTime(value.expiresAt, `${label}.expiresAt`);
  }
  const binding = normalizeBinding(value.binding, `${label}.binding`);
  const test = normalizeTest(value.test, `${label}.test`);
  const metrics = normalizeMetrics(value.metrics, `${label}.metrics`);
  const negativeControls = normalizeNegativeResults(value.negativeControls, `${label}.negativeControls`);
  let integrated = false;
  if (value.integrated !== undefined) {
    if (typeof value.integrated !== 'boolean') invalid(`${label}.integrated must be a boolean.`);
    integrated = value.integrated;
  }
  let integrationId = null;
  if (value.integrationId !== undefined && value.integrationId !== null) {
    integrationId = requireString(value.integrationId, `${label}.integrationId`, 200);
  }
  let evidenceRef = null;
  if (value.evidenceRef !== undefined && value.evidenceRef !== null) {
    evidenceRef = requireString(value.evidenceRef, `${label}.evidenceRef`, 2000);
  }
  let notes = null;
  if (value.notes !== undefined && value.notes !== null) {
    if (typeof value.notes !== 'string') invalid(`${label}.notes must be a string when present.`);
    if (value.notes.length > 4000) invalid(`${label}.notes exceeds 4000 characters.`);
    notes = value.notes;
  }
  return {
    id,
    criterionId,
    implementerId,
    outcome,
    observedAt,
    expiresAt,
    binding,
    test,
    metrics,
    negativeControls,
    integrated,
    integrationId,
    evidenceRef,
    notes,
  };
}

function digestNormalizedEvidence(record) {
  return digestValue(record);
}

function bindingDigest(binding) {
  return digestValue(binding);
}

/**
 * SHA-256 digest of an evidence record over its canonical normal form. A
 * review binds to this digest so changing any evidence field invalidates it.
 */
export function digestEvidenceRecord(record) {
  return digestNormalizedEvidence(normalizeEvidenceRecord(record, 'evidence record'));
}

function normalizeReview(raw, label) {
  const value = requirePlainObject(raw, label);
  assertAllowedKeys(value, REVIEW_KEYS, label);
  const verdict = requireEnum(value.verdict, EVIDENCE_GATE_REVIEW_VERDICTS, `${label}.verdict`);
  let notes = null;
  if (value.notes !== undefined && value.notes !== null) {
    if (typeof value.notes !== 'string') invalid(`${label}.notes must be a string when present.`);
    notes = value.notes;
  }
  return {
    id: requireId(value.id, `${label}.id`),
    reviewerId: requireString(value.reviewerId, `${label}.reviewerId`, 200),
    criterionId: requireId(value.criterionId, `${label}.criterionId`),
    evidenceId: requireId(value.evidenceId, `${label}.evidenceId`),
    evidenceDigest: requireString(value.evidenceDigest, `${label}.evidenceDigest`, 200),
    candidateDigest: requireString(value.candidateDigest, `${label}.candidateDigest`, 512),
    verdict,
    reviewedAt: normalizeTime(value.reviewedAt, `${label}.reviewedAt`),
    notes,
  };
}

function normalizeWaiver(raw, label) {
  const value = requirePlainObject(raw, label);
  assertAllowedKeys(value, WAIVER_KEYS, label);
  let expiresAt = null;
  if (value.expiresAt !== undefined && value.expiresAt !== null) {
    expiresAt = normalizeTime(value.expiresAt, `${label}.expiresAt`);
  }
  return {
    id: requireId(value.id, `${label}.id`),
    criterionId: requireId(value.criterionId, `${label}.criterionId`),
    actorId: requireString(value.actorId, `${label}.actorId`, 200),
    authority: requireString(value.authority, `${label}.authority`, 200),
    reason: requireString(value.reason, `${label}.reason`, 2000),
    approvedAt: normalizeTime(value.approvedAt, `${label}.approvedAt`),
    expiresAt,
  };
}

function normalizeCandidate(raw) {
  const value = requirePlainObject(raw, 'candidate');
  assertAllowedKeys(value, CANDIDATE_KEYS, 'candidate');
  const id = requireId(value.id, 'candidate.id');
  const sourceDigest = requireString(value.sourceDigest, 'candidate.sourceDigest', 512);
  let integrated = false;
  if (value.integrated !== undefined) {
    if (typeof value.integrated !== 'boolean') invalid('candidate.integrated must be a boolean.');
    integrated = value.integrated;
  }
  let integrationId = null;
  if (value.integrationId !== undefined && value.integrationId !== null) {
    integrationId = requireString(value.integrationId, 'candidate.integrationId', 200);
  }
  if (integrated && integrationId === null) {
    invalid('candidate.integrationId is required when candidate.integrated is true.');
  }
  const actualChangedFiles = normalizeChangedFiles(value.actualChangedFiles, 'candidate.actualChangedFiles');
  return { id, sourceDigest, integrated, integrationId, actualChangedFiles };
}

function compareThreshold(observed, threshold) {
  switch (threshold.comparator) {
    case 'gte':
      return observed >= threshold.value;
    case 'gt':
      return observed > threshold.value;
    case 'lte':
      return observed <= threshold.value;
    case 'lt':
      return observed < threshold.value;
    case 'eq':
      return observed === threshold.value;
    default:
      return false;
  }
}

function issue(code, reason, remedy) {
  return { code, reason, remedy };
}

function formatList(items) {
  return items.length === 0 ? 'none' : items.map((item) => `"${item}"`).join(', ');
}

function buildHistory(records, selected, currentBinding, candidate) {
  return records
    .slice()
    .sort((a, b) => a.observedAt - b.observedAt || compareStrings(a.id, b.id))
    .map((record) => ({
      id: record.id,
      outcome: record.outcome,
      observedAt: record.observedAt,
      current: selected !== null && record.id === selected.id,
      bindingMatches: compareEvidenceBinding(record.binding, currentBinding).matches,
      integratedMatches:
        candidate.integrated === true &&
        record.integrated === true &&
        record.integrationId === candidate.integrationId,
      evidenceDigest: digestNormalizedEvidence(record),
    }));
}

/**
 * Evaluate the sealed plan against evidence, reviews, waivers and the exact
 * integrated candidate. Returns a deeply frozen, deterministic report whose
 * verdict is "pass" only when there are no blockers.
 */
export function evaluateEvidenceGate(input, options = {}) {
  const now = resolveNow(options);
  const value = requirePlainObject(input, 'evaluate input');
  assertAllowedKeys(value, EVALUATE_KEYS, 'evaluate input');
  const plan = validatePlan(value.plan);
  const currentBinding = normalizeBinding(value.currentBinding, 'currentBinding');
  const candidate = normalizeCandidate(value.candidate);
  if (candidate.sourceDigest !== currentBinding.sourceDigest) {
    fail(
      'candidate_source_mismatch',
      'candidate.sourceDigest must equal currentBinding.sourceDigest for the exact integrated candidate.',
    );
  }
  const evidenceRaw = value.evidence === undefined ? [] : requireArray(value.evidence, 'evidence');
  const evidence = evidenceRaw.map((item, index) => normalizeEvidenceRecord(item, `evidence[${index}]`));
  const reviewsRaw = value.reviews === undefined ? [] : requireArray(value.reviews, 'reviews');
  const reviews = reviewsRaw.map((item, index) => normalizeReview(item, `reviews[${index}]`)).sort((a, b) => compareStrings(a.id, b.id));
  const waiversRaw = value.waivers === undefined ? [] : requireArray(value.waivers, 'waivers');
  const waivers = waiversRaw.map((item, index) => normalizeWaiver(item, `waivers[${index}]`)).sort((a, b) => compareStrings(a.id, b.id));

  const criteriaById = new Map(plan.criteria.map((criterion) => [criterion.id, criterion]));

  const evidenceIds = new Set();
  for (const record of evidence) {
    if (evidenceIds.has(record.id)) fail('duplicate_evidence', `evidence repeats id "${record.id}".`);
    evidenceIds.add(record.id);
    if (!criteriaById.has(record.criterionId)) {
      fail('unknown_criterion', `evidence "${record.id}" references unknown criterion "${record.criterionId}".`);
    }
  }
  const reviewIds = new Set();
  for (const review of reviews) {
    if (reviewIds.has(review.id)) fail('duplicate_review', `reviews repeats id "${review.id}".`);
    reviewIds.add(review.id);
  }
  const waiverIds = new Set();
  for (const waiver of waivers) {
    if (waiverIds.has(waiver.id)) fail('duplicate_waiver', `waivers repeats id "${waiver.id}".`);
    waiverIds.add(waiver.id);
  }

  const recordsByCriterion = new Map(plan.criteria.map((criterion) => [criterion.id, []]));
  for (const record of evidence) recordsByCriterion.get(record.criterionId).push(record);
  for (const list of recordsByCriterion.values()) {
    list.sort((a, b) => b.observedAt - a.observedAt || compareStrings(b.id, a.id));
  }

  const implementersByCriterion = new Map();
  for (const criterion of plan.criteria) {
    implementersByCriterion.set(
      criterion.id,
      new Set((recordsByCriterion.get(criterion.id) || []).map((record) => normalizeIdentity(record.implementerId))),
    );
  }

  // --- Waiver classification -------------------------------------------------
  const waiverOutcomes = waivers.map((waiver) => {
    const reasonCodes = [];
    const criterion = criteriaById.get(waiver.criterionId);
    if (!criterion) reasonCodes.push('unknown_criterion');
    if (!EVIDENCE_GATE_WAIVER_AUTHORITIES.includes(waiver.authority)) reasonCodes.push('waiver_authority_not_allowed');
    if (implementersByCriterion.get(waiver.criterionId)?.has(normalizeIdentity(waiver.actorId))) {
      reasonCodes.push('self_waiver_rejected');
    }
    if (waiver.approvedAt > now) reasonCodes.push('waiver_from_future');
    if (waiver.expiresAt !== null && now > waiver.expiresAt) reasonCodes.push('waiver_expired');
    if (criterion && criterion.mandatory) reasonCodes.push('mandatory_criterion_cannot_be_waived');
    return {
      id: waiver.id,
      criterionId: waiver.criterionId,
      actorId: waiver.actorId,
      authority: waiver.authority,
      reason: waiver.reason,
      approvedAt: waiver.approvedAt,
      expiresAt: waiver.expiresAt,
      accepted: reasonCodes.length === 0,
      reasonCodes,
    };
  });
  const acceptedWaiverByCriterion = new Map();
  for (const outcome of waiverOutcomes.filter((item) => item.accepted).sort((a, b) => b.approvedAt - a.approvedAt || compareStrings(a.id, b.id))) {
    if (!acceptedWaiverByCriterion.has(outcome.criterionId)) acceptedWaiverByCriterion.set(outcome.criterionId, outcome);
  }

  // --- Reviews: default to not-evaluated, then classify for each criterion ----
  const reviewOutcomesById = new Map();
  for (const review of reviews) {
    reviewOutcomesById.set(review.id, {
      id: review.id,
      criterionId: review.criterionId,
      evidenceId: review.evidenceId,
      reviewerId: review.reviewerId,
      verdict: review.verdict,
      reviewedAt: review.reviewedAt,
      accepted: false,
      reasonCodes: [criteriaById.has(review.criterionId) ? 'criterion_not_verified' : 'unknown_criterion'],
      notes: review.notes,
    });
  }

  const results = [];
  const issuesByCriterion = new Map();
  const selectedByCriterion = new Map();

  for (const criterion of plan.criteria) {
    const records = recordsByCriterion.get(criterion.id) || [];
    const selected = records.length > 0 ? records[0] : null;
    if (selected) selectedByCriterion.set(criterion.id, selected);

    const issues = [];
    let status = null;
    let mismatchedBindingFields = [];
    const retest = { command: criterion.test.command, version: criterion.test.version };

    let evidenceSummary = null;
    if (selected) {
      evidenceSummary = {
        id: selected.id,
        outcome: selected.outcome,
        observedAt: selected.observedAt,
        expiresAt: selected.expiresAt,
        implementerId: selected.implementerId,
        integrated: selected.integrated,
        integrationId: selected.integrationId,
        evidenceDigest: digestNormalizedEvidence(selected),
        bindingDigest: bindingDigest(selected.binding),
        metrics: { ...selected.metrics },
        negativeControls: selected.negativeControls.map((nc) => ({ ...nc })),
        evidenceRef: selected.evidenceRef,
        notes: selected.notes,
      };
    }

    if (!selected) {
      status = 'missing';
      issues.push(
        issue(
          'evidence_missing',
          `No evidence was submitted for criterion "${criterion.title}" (${criterion.id}).`,
          `Run the predeclared test "${criterion.test.command}" (version ${criterion.test.version}) against the integrated candidate, submit a bound evidence record, then obtain an independent review.`,
        ),
      );
    } else {
      const cmp = compareEvidenceBinding(selected.binding, currentBinding);
      if (!cmp.matches) {
        status = 'stale';
        mismatchedBindingFields = cmp.mismatchedFields;
        issues.push(
          issue(
            'evidence_stale_binding',
            `Evidence "${selected.id}" is stale: it does not match the current integrated candidate in ${cmp.mismatchedFields.join(', ')}.`,
            `Re-run "${criterion.test.command}" (version ${criterion.test.version}) against the current integrated candidate and submit fresh evidence; do not reuse the old run.`,
          ),
        );
      } else if (candidate.integrated !== true) {
        status = 'stale';
        issues.push(
          issue(
            'candidate_not_integrated',
            `Candidate "${candidate.id}" is not marked as integrated, so evidence cannot be verified against an exact integrated candidate.`,
            'Integrate the candidate first, then rerun the predeclared check against that exact integrated result and submit fresh evidence.',
          ),
        );
      } else if (selected.integrated !== true) {
        status = 'stale';
        issues.push(
          issue(
            'evidence_not_integrated',
            `Evidence "${selected.id}" was not produced against an integrated candidate.`,
            `Rerun "${criterion.test.command}" on the exact integrated candidate and mark the evidence integrated with its integrationId.`,
          ),
        );
      } else if (selected.integrationId !== candidate.integrationId) {
        status = 'stale';
        issues.push(
          issue(
            'evidence_integration_mismatch',
            `Evidence "${selected.id}" was produced for integration "${selected.integrationId ?? 'none'}" but the candidate is integrated as "${candidate.integrationId}".`,
            `Rerun "${criterion.test.command}" on the exact integrated candidate "${candidate.integrationId}" and submit fresh evidence.`,
          ),
        );
      } else if (selected.observedAt < plan.predeclaredAt) {
        status = 'invalid';
        issues.push(
          issue(
            'evidence_before_predeclaration',
            `Evidence "${selected.id}" was observed before the acceptance criteria were predeclared.`,
            'Predeclare criteria before dispatch, then rerun the check after dispatch and submit new evidence.',
          ),
        );
      } else if (selected.observedAt < plan.dispatchAt) {
        status = 'invalid';
        issues.push(
          issue(
            'evidence_before_dispatch',
            `Evidence "${selected.id}" was observed before the candidate was dispatched.`,
            'Run the predeclared check after dispatch and submit evidence produced for this candidate.',
          ),
        );
      } else if (selected.observedAt > now) {
        status = 'invalid';
        issues.push(
          issue(
            'evidence_from_future',
            `Evidence "${selected.id}" has an observedAt after the evaluation clock (${now}).`,
            'Use the injected clock time when recording evidence; do not accept future-dated observations.',
          ),
        );
      } else if (now - selected.observedAt > plan.maxAgeMs) {
        status = 'stale';
        issues.push(
          issue(
            'evidence_expired',
            `Evidence "${selected.id}" is stale: it is ${now - selected.observedAt}ms old, exceeding the predeclared maxAgeMs ${plan.maxAgeMs}.`,
            `Rerun "${criterion.test.command}" (version ${criterion.test.version}) on the current integrated candidate and submit fresh evidence.`,
          ),
        );
      } else if (selected.expiresAt !== null && now > selected.expiresAt) {
        status = 'stale';
        issues.push(
          issue(
            'evidence_expired_explicit',
            `Evidence "${selected.id}" is stale: it expired at ${selected.expiresAt} before evaluation at ${now}.`,
            `Rerun "${criterion.test.command}" (version ${criterion.test.version}) on the current integrated candidate and submit fresh evidence.`,
          ),
        );
      }

      if (status === null) {
        if (selected.test.command !== criterion.test.command) {
          status = 'invalid';
          issues.push(
            issue(
              'test_command_mismatch',
              `Evidence "${selected.id}" ran "${selected.test.command}" but the predeclared test command is "${criterion.test.command}".`,
              `Rerun the exact predeclared command "${criterion.test.command}" and submit its evidence.`,
            ),
          );
        } else if (selected.test.version !== criterion.test.version) {
          status = 'invalid';
          issues.push(
            issue(
              'test_version_mismatch',
              `Evidence "${selected.id}" used test version "${selected.test.version}" but the predeclared version is "${criterion.test.version}".`,
              `Rerun "${criterion.test.command}" with test version "${criterion.test.version}" and submit its evidence.`,
            ),
          );
        }
      }

      if (status === null && selected.outcome !== 'passed') {
        status = selected.outcome;
        const outcomeMessages = {
          failed: `Evidence "${selected.id}" reports a failed outcome for criterion "${criterion.title}".`,
          skipped: `The check for criterion "${criterion.title}" was skipped; a skipped mandatory check is not a pass.`,
          flaky: `The check for criterion "${criterion.title}" was flaky; an intermittent result cannot verify the criterion.`,
          unsupported: `The check for criterion "${criterion.title}" is unsupported in this environment; no verified result exists.`,
          missing: `Evidence "${selected.id}" reports a missing result for criterion "${criterion.title}".`,
        };
        const outcomeRemedies = {
          failed: 'Fix the defect, rerun the predeclared test on the integrated candidate, and submit new evidence.',
          skipped: 'Enable and run the required check; a skip never satisfies a criterion, then submit new evidence.',
          flaky: 'Stabilize the check, rerun it cleanly on the integrated candidate, and submit non-flaky evidence.',
          unsupported: 'Run the check in a supported prepared environment, or predeclare an equivalent supported check before dispatch; then rerun and submit new evidence.',
          missing: 'Produce the missing result, rerun the predeclared test, and submit complete evidence.',
        };
        issues.push(issue(`evidence_${selected.outcome}`, outcomeMessages[selected.outcome], outcomeRemedies[selected.outcome]));
      }

      if (status === null) {
        const observed = selected.metrics[criterion.threshold.metric];
        if (typeof observed !== 'number' || !Number.isFinite(observed)) {
          status = 'invalid';
          issues.push(
            issue(
              'threshold_metric_missing',
              `Evidence "${selected.id}" does not report a numeric "${criterion.threshold.metric}" value required by the threshold ${criterion.threshold.comparator} ${criterion.threshold.value}.`,
              `Rerun the test so it reports the "${criterion.threshold.metric}" metric, then submit fresh evidence.`,
            ),
          );
        } else if (!compareThreshold(observed, criterion.threshold)) {
          status = 'failed';
          issues.push(
            issue(
              'threshold_not_met',
              `Threshold failed for criterion "${criterion.title}": required ${criterion.threshold.metric} ${criterion.threshold.comparator} ${criterion.threshold.value} but evidence measured ${observed}.`,
              'Fix the threshold breach, rerun the predeclared test on the integrated candidate, and submit fresh evidence.',
            ),
          );
        }
      }

      if (status === null) {
        for (const declaration of criterion.negativeControls) {
          const reported = selected.negativeControls.find((nc) => nc.id === declaration.id);
          if (!reported) {
            status = 'failed';
            issues.push(
              issue(
                'negative_control_missing',
                `Mandatory negative control "${declaration.id}" was not reported by evidence "${selected.id}".`,
                `Run the predeclared negative control command "${declaration.command}" (version ${declaration.version}); it must actually fail.`,
              ),
            );
            continue;
          }
          if (reported.command !== declaration.command) {
            status = 'failed';
            issues.push(
              issue(
                'negative_control_command_mismatch',
                `Negative control "${declaration.id}" ran "${reported.command}" but the predeclared command is "${declaration.command}".`,
                `Rerun negative control "${declaration.id}" with the predeclared command "${declaration.command}".`,
              ),
            );
            continue;
          }
          if (reported.version !== declaration.version) {
            status = 'failed';
            issues.push(
              issue(
                'negative_control_version_mismatch',
                `Negative control "${declaration.id}" used version "${reported.version}" but the predeclared version is "${declaration.version}".`,
                `Rerun negative control "${declaration.id}" with version "${declaration.version}".`,
              ),
            );
            continue;
          }
          if (reported.outcome !== 'failed') {
            status = 'failed';
            if (reported.outcome === 'passed') {
              issues.push(
                issue(
                  'negative_control_did_not_fail',
                  `Mandatory negative control "${declaration.id}" passed; it must actually fail to prove the check can detect the defect.`,
                  'Verify the injected defect is present, repair the control/test, and rerun; a passing negative control cannot verify the criterion.',
                ),
              );
            } else if (reported.outcome === 'skipped') {
              issues.push(
                issue(
                  'negative_control_skipped',
                  `Mandatory negative control "${declaration.id}" was skipped; it must actually fail and be observed.`,
                  `Run negative control "${declaration.id}" so it actually fails, then submit the observed failure.`,
                ),
              );
            } else if (reported.outcome === 'flaky') {
              issues.push(
                issue(
                  'negative_control_flaky',
                  `Mandatory negative control "${declaration.id}" was flaky; only a reliable failing control proves the check.`,
                  `Stabilize negative control "${declaration.id}" and rerun it until it reliably fails as expected.`,
                ),
              );
            } else if (reported.outcome === 'unsupported') {
              issues.push(
                issue(
                  'negative_control_unsupported',
                  `Mandatory negative control "${declaration.id}" is unsupported in this environment.`,
                  `Run the negative control in a supported environment, or predeclare an equivalent supported control before dispatch.`,
                ),
              );
            } else {
              issues.push(
                issue(
                  'negative_control_missing',
                  `Mandatory negative control "${declaration.id}" has a missing outcome.`,
                  `Run negative control "${declaration.id}" and report its actual observed outcome.`,
                ),
              );
            }
          }
        }
      }
    }

    // Declared negative controls, whether or not they were reached by the
    // primary evaluation, are always shown as their own surface.
    const negativeControls = criterion.negativeControls.map((declaration) => {
      const reported = selected ? selected.negativeControls.find((nc) => nc.id === declaration.id) : null;
      const matchesDeclaration =
        Boolean(reported) && reported.command === declaration.command && reported.version === declaration.version;
      return {
        id: declaration.id,
        command: declaration.command,
        version: declaration.version,
        reportedOutcome: reported ? reported.outcome : null,
        failsAsRequired: Boolean(matchesDeclaration && reported.outcome === 'failed'),
      };
    });

    let reviewSummary = null;

    if (status === null) {
      // Technical checks passed: now an independent reviewer must approve the
      // exact evidence digest for the exact candidate.
      const applicableReviews = reviews.filter((review) => review.criterionId === criterion.id);
      let validApproved = null;
      let validRejected = null;
      let sawSelfReview = false;
      for (const review of applicableReviews) {
        const reasonCodes = [];
        if (review.evidenceId !== selected.id) reasonCodes.push('review_evidence_mismatch');
        if (review.evidenceDigest !== evidenceSummary.evidenceDigest) reasonCodes.push('review_evidence_digest_mismatch');
        if (review.candidateDigest !== candidate.sourceDigest) reasonCodes.push('review_candidate_digest_mismatch');
        if (review.reviewedAt < selected.observedAt) reasonCodes.push('review_before_evidence');
        if (review.reviewedAt > now) reasonCodes.push('review_from_future');
        const selfReview = normalizeIdentity(review.reviewerId) === normalizeIdentity(selected.implementerId);
        if (selfReview) {
          reasonCodes.push('self_review_rejected');
          sawSelfReview = true;
        }
        const accepted = reasonCodes.length === 0;
        reviewOutcomesById.set(review.id, {
          id: review.id,
          criterionId: review.criterionId,
          evidenceId: review.evidenceId,
          reviewerId: review.reviewerId,
          verdict: review.verdict,
          reviewedAt: review.reviewedAt,
          accepted,
          reasonCodes,
          notes: review.notes,
        });
        if (accepted) {
          if (review.verdict === 'rejected') {
            if (validRejected === null) validRejected = review;
          } else if (validApproved === null) {
            validApproved = review;
          }
        }
      }

      if (validRejected !== null) {
        status = 'rejected';
        issues.push(
          issue(
            'independent_review_rejected',
            `Independent reviewer "${validRejected.reviewerId}" rejected evidence "${selected.id}" for criterion "${criterion.title}".`,
            'Address the review rejection, fix and rerun the check on the integrated candidate, then obtain a fresh independent review.',
          ),
        );
        reviewSummary = {
          id: validRejected.id,
          reviewerId: validRejected.reviewerId,
          verdict: validRejected.verdict,
          reviewedAt: validRejected.reviewedAt,
        };
      } else if (validApproved !== null) {
        status = 'verified';
        reviewSummary = {
          id: validApproved.id,
          reviewerId: validApproved.reviewerId,
          verdict: validApproved.verdict,
          reviewedAt: validApproved.reviewedAt,
        };
      } else {
        status = 'pending_review';
        if (sawSelfReview) {
          issues.push(
            issue(
              'self_review_rejected',
              `A review for criterion "${criterion.title}" was rejected because the reviewer identity equals the implementer "${selected.implementerId}".`,
              `Assign a reviewer whose identity differs from "${selected.implementerId}" and bind the approval to evidenceDigest ${evidenceSummary.evidenceDigest} and candidateDigest ${candidate.sourceDigest}.`,
            ),
          );
        } else {
          issues.push(
            issue(
              'independent_review_missing',
              `Criterion "${criterion.title}" has passing evidence "${selected.id}" but no valid independent review bound to its evidence digest and candidate digest.`,
              `Have a reviewer whose identity differs from "${selected?.implementerId ?? 'the implementer'}" record an approval bound to evidenceDigest ${evidenceSummary?.evidenceDigest ?? 'the evidence digest'} and candidateDigest ${candidate.sourceDigest}.`,
            ),
          );
        }
      }
    }

    // A valid waiver can only cover a non-mandatory criterion (waivers for
    // mandatory criteria are rejected above), and it never counts as verified
    // weight. It turns an otherwise-unverified optional criterion into
    // "waived" so the report distinguishes accepted risk from a pass.
    let appliedWaiver = null;
    let finalStatus = status;
    if (finalStatus !== 'verified' && acceptedWaiverByCriterion.has(criterion.id)) {
      appliedWaiver = acceptedWaiverByCriterion.get(criterion.id);
      finalStatus = 'waived';
      issues.length = 0;
      issues.push(
        issue(
          'waived_by_authority',
          `Criterion "${criterion.title}" is non-mandatory and was waived by ${appliedWaiver.authority} "${appliedWaiver.actorId}": ${appliedWaiver.reason}`,
          'No gate action; a waiver is accepted risk, is excluded from verified weight, and must be revisited before release if the criterion becomes mandatory.',
        ),
      );
    }

    const verified = finalStatus === 'verified';
    if (verified) issues.length = 0;
    const reasonCodes = issues.map((entry) => entry.code);
    const result = {
      id: criterion.id,
      title: criterion.title,
      domain: criterion.domain,
      risk: criterion.risk,
      mandatory: criterion.mandatory,
      weight: criterion.weight,
      threshold: { ...criterion.threshold },
      test: { command: criterion.test.command, version: criterion.test.version },
      status: finalStatus,
      verified,
      countedWeight: verified ? criterion.weight : 0,
      blocking: criterion.mandatory && !verified,
      reasonCodes,
      reasons: issues.map((entry) => entry.reason),
      remedy: issues.length > 0 ? issues[0].remedy : null,
      retest,
      mismatchedBindingFields,
      evidence: evidenceSummary,
      review: reviewSummary,
      waiver:
        appliedWaiver === null
          ? null
          : {
              id: appliedWaiver.id,
              actorId: appliedWaiver.actorId,
              authority: appliedWaiver.authority,
              reason: appliedWaiver.reason,
              approvedAt: appliedWaiver.approvedAt,
              expiresAt: appliedWaiver.expiresAt,
            },
      negativeControls,
      history: buildHistory(records, selected, currentBinding, candidate),
    };
    results.push(result);
    issuesByCriterion.set(criterion.id, issues);
  }

  // --- Diff check: declared changed files must equal actual integrated diff --
  const declaredSet = new Set(plan.declaredChangedFiles);
  const actualSet = new Set(candidate.actualChangedFiles);
  const unexpected = candidate.actualChangedFiles.filter((file) => !declaredSet.has(file));
  const missingFiles = plan.declaredChangedFiles.filter((file) => !actualSet.has(file));
  const diff = {
    matches: unexpected.length === 0 && missingFiles.length === 0,
    declared: [...plan.declaredChangedFiles],
    actual: [...candidate.actualChangedFiles],
    unexpected,
    missing: missingFiles,
  };

  const blockers = [];
  const warnings = [];
  if (!diff.matches) {
    blockers.push({
      code: 'changed_files_mismatch',
      severity: 'blocker',
      scope: 'gate',
      criterionId: null,
      domain: null,
      risk: 'critical',
      mandatory: true,
      reason: `The actual integrated diff does not match the predeclared changed-file set: unexpected ${formatList(unexpected)}; missing ${formatList(missingFiles)}.`,
      remedy:
        'Revert undeclared edits or correct the declared change set before review, then rerun the affected checks on the exact integrated candidate so evidence matches the final diff.',
      retest: null,
    });
  }
  for (const result of results) {
    if (result.status === 'waived') continue;
    if (result.verified) continue;
    const criterion = criteriaById.get(result.id);
    const issues = issuesByCriterion.get(result.id) || [];
    for (const entry of issues) {
      const finding = {
        code: entry.code,
        severity: criterion.mandatory ? 'blocker' : 'warning',
        scope: 'criterion',
        criterionId: criterion.id,
        domain: criterion.domain,
        risk: criterion.risk,
        mandatory: criterion.mandatory,
        reason: entry.reason,
        remedy: entry.remedy,
        retest: { command: criterion.test.command, version: criterion.test.version },
      };
      if (criterion.mandatory) blockers.push(finding);
      else warnings.push(finding);
    }
  }
  const findingOrder = (a, b) =>
    (RISK_RANK[a.risk] ?? 9) - (RISK_RANK[b.risk] ?? 9) ||
    compareStrings(a.criterionId ?? '', b.criterionId ?? '') ||
    compareStrings(a.code, b.code) ||
    compareStrings(a.reason, b.reason);
  blockers.sort(findingOrder);
  warnings.sort(findingOrder);

  // --- Surfaces for skipped / flaky / unsupported / missing / stale ---------
  const surfaceFromOutcome = (outcome) =>
    evidence
      .filter((record) => record.outcome === outcome)
      .map((record) => ({
        criterionId: record.criterionId,
        evidenceId: record.id,
        observedAt: record.observedAt,
        current: selectedByCriterion.get(record.criterionId)?.id === record.id,
      }))
      .sort(
        (a, b) =>
          compareStrings(a.criterionId, b.criterionId) ||
          a.observedAt - b.observedAt ||
          compareStrings(a.evidenceId, b.evidenceId),
      );
  const missingSurface = results
    .filter((result) => result.status === 'missing')
    .map((result) => ({
      criterionId: result.id,
      evidenceId: result.evidence === null ? null : result.evidence.id,
      observedAt: result.evidence === null ? null : result.evidence.observedAt,
    }));
  const staleSurface = results
    .filter((result) => result.status === 'stale')
    .map((result) => ({
      criterionId: result.id,
      evidenceId: result.evidence === null ? null : result.evidence.id,
      observedAt: result.evidence === null ? null : result.evidence.observedAt,
      mismatchedBindingFields: [...result.mismatchedBindingFields],
    }));
  const surfaces = {
    skipped: surfaceFromOutcome('skipped'),
    flaky: surfaceFromOutcome('flaky'),
    unsupported: surfaceFromOutcome('unsupported'),
    missing: missingSurface,
    stale: staleSurface,
  };

  const statusCounts = {};
  for (const status of EVIDENCE_GATE_STATUSES) statusCounts[status] = 0;
  for (const result of results) statusCounts[result.status] += 1;

  const declaredWeight = round6(results.reduce((sum, result) => sum + result.weight, 0));
  const verifiedWeight = round6(results.reduce((sum, result) => sum + result.countedWeight, 0));
  const mandatoryCriteria = results.filter((result) => result.mandatory).length;
  const mandatoryVerified = results.filter((result) => result.mandatory && result.verified).length;
  const optionalCriteria = mandatoryCriteria === 0 ? results.length : results.length - mandatoryCriteria;
  const scoring = {
    method: 'verified_outcomes_only',
    declaredWeight,
    verifiedWeight,
    unverifiedWeight: round6(declaredWeight - verifiedWeight),
    verifiedPercent:
      declaredWeight === 0 ? null : Math.round((verifiedWeight / declaredWeight) * 10000) / 100,
    mandatoryCriteria,
    mandatoryVerified,
    mandatoryUnverified: mandatoryCriteria - mandatoryVerified,
    optionalCriteria,
    optionalVerified: results.filter((result) => !result.mandatory && result.verified).length,
    statusCounts,
  };

  const verdict = blockers.length === 0 ? 'pass' : 'blocked';
  const retestPaths = results
    .filter((result) => result.blocking)
    .map((result) => ({
      criterionId: result.id,
      command: result.test.command,
      version: result.test.version,
      status: result.status,
    }));

  const reviewOutcomes = reviews.map((review) => reviewOutcomesById.get(review.id));
  const report = {
    schema: EVIDENCE_GATE_REPORT_SCHEMA,
    version: EVIDENCE_GATE_VERSION,
    gateId: plan.gateId,
    evaluatedAt: now,
    verdict,
    passed: verdict === 'pass',
    planDigest: plan.planDigest,
    predeclaredAt: plan.predeclaredAt,
    dispatchAt: plan.dispatchAt,
    maxAgeMs: plan.maxAgeMs,
    requiredDomains: [...plan.requiredDomains],
    declaredChangedFiles: [...plan.declaredChangedFiles],
    candidate: {
      id: candidate.id,
      sourceDigest: candidate.sourceDigest,
      integrated: candidate.integrated,
      integrationId: candidate.integrationId,
      actualChangedFiles: [...candidate.actualChangedFiles],
    },
    binding: currentBinding,
    bindingDigest: bindingDigest(currentBinding),
    diff,
    scoring,
    criteria: results,
    blockers,
    warnings,
    surfaces,
    reviewOutcomes,
    waiverOutcomes,
    retestPaths,
    hasCriticalBlocker: blockers.some((finding) => finding.risk === 'critical'),
  };
  report.reportDigest = digestValue(report);
  return deepFreeze(report);
}

/**
 * Convenience configured evaluator. It holds no state; each call delegates to
 * the pure functions above and uses the one injected clock function.
 */
export function createEvidenceGate(options = {}) {
  const value = requirePlainObject(options, 'createEvidenceGate options');
  assertAllowedKeys(value, ['clock'], 'createEvidenceGate options');
  if (typeof value.clock !== 'function') {
    fail(
      'missing-clock',
      'createEvidenceGate requires an injected clock function; this module never reads the wall clock.',
    );
  }
  const { clock } = value;
  return Object.freeze({
    schema: EVIDENCE_GATE_PLAN_SCHEMA,
    version: EVIDENCE_GATE_VERSION,
    predeclare(input) {
      return predeclareEvidencePlan(input, { clock });
    },
    evaluate(input) {
      return evaluateEvidenceGate(input, { clock });
    },
  });
}
