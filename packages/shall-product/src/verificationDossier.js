/**
 * V10 R07 / R08 — pure deterministic independent-vendor/reviewer verification
 * dossier core.
 *
 * This module evaluates *injected* candidate, evidence, independent reviewer
 * attestation, defect, prior-finding and prior-gate records. It is data-in /
 * data-out:
 *   - it never reads the filesystem, opens a network socket, spawns a
 *     process, reads the wall clock or uses randomness;
 *   - the only import is `node:crypto` for SHA-256 digests;
 *   - every timestamp is caller-supplied or comes from an injected clock;
 *   - inputs are never mutated and every returned plan/report is deep-frozen;
 *   - the same plan, candidate, records and injected time produce
 *     byte-identical canonical JSON and the same report digest;
 *   - no evidence can produce a GO without a valid independent reviewer
 *     attestation bound to the same exact candidate build/hash;
 *   - missing, failed, skipped, stale, inconsistent or wrongly bound evidence
 *     blocks; open critical/high defects and unresolved prior critical/high
 *     findings block; a stricter prior gate can only cap a scope verdict;
 *   - Kiorly real access is never authorized — synthetic or otherwise.
 *
 * It is deliberately NOT runtime wiring: there is no route, UI, scheduler,
 * persistence, signer, signature verifier, filesystem or network integration.
 * It never performs a review, never signs anything and never grants access.
 *
 * Directive anchors:
 *   docs/implementation/V7_1_AUTHORITATIVE_CROSSWALK.md §16 R07 and R08
 *   docs/implementation/V7_1_AUTHORITATIVE_CROSSWALK.md §16 gate ordering and
 *     the Kiorly non-access boundary
 *   packages/shall-product/src/evidenceGate.js (evidence/review conventions)
 *
 * Usage sketch:
 *   const plan = predeclareVerificationDossierPlan({
 *     scopes: [
 *       { kind: 'general' },
 *       { kind: 'sandbox', limited: true, limitations: ['Synthetic fixtures only'] },
 *     ],
 *   }, { now: T0 });
 *   const report = evaluateVerificationDossier({
 *     plan,
 *     candidate: { candidateId, buildId, buildHash, builtAt, implementerIds },
 *     evidence: [...],
 *     attestations: [...],
 *     defects: [...],
 *     priorFindings: [...],
 *     priorGates: [...],
 *   }, { now: T1 });
 */

import { createHash } from 'node:crypto';

export const VERIFICATION_DOSSIER_VERSION = 1;

export const VERIFICATION_DOSSIER_PLAN_SCHEMA = 'shall.verificationDossier.plan.v1';
export const VERIFICATION_DOSSIER_REPORT_SCHEMA = 'shall.verificationDossier.report.v1';

/** Required review areas, in the fixed order used by every report. */
export const VERIFICATION_DOSSIER_AREAS = Object.freeze([
  'functional',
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

export const VERIFICATION_DOSSIER_AREA_TITLES = Object.freeze({
  functional: 'Functional',
  architecture: 'Architecture',
  security: 'Security',
  performance: 'Performance',
  accessibility: 'Accessibility',
  ui: 'UI',
  data: 'Data',
  ai: 'AI',
  cost: 'Cost',
  recovery: 'Recovery',
});

export const VERIFICATION_DOSSIER_SCOPE_KINDS = Object.freeze(['sandbox', 'general', 'capability']);
export const VERIFICATION_DOSSIER_VERDICTS = Object.freeze(['NO-GO', 'LIMITED', 'GO']);
export const VERIFICATION_DOSSIER_STATUSES = Object.freeze(['pending', 'blocked', 'limited', 'verified']);
export const VERIFICATION_DOSSIER_EVIDENCE_STATUSES = Object.freeze(['passed', 'failed', 'skipped', 'inconsistent']);
export const VERIFICATION_DOSSIER_SEVERITIES = Object.freeze(['critical', 'high', 'medium', 'low']);
export const VERIFICATION_DOSSIER_DEFECT_STATUSES = Object.freeze(['open', 'closed']);
export const VERIFICATION_DOSSIER_ATTESTATION_VERDICTS = Object.freeze(['approved', 'rejected']);
export const VERIFICATION_DOSSIER_RECHECK_OUTCOMES = Object.freeze(['resolved', 'unresolved']);
export const VERIFICATION_DOSSIER_CHECK_STATUSES = Object.freeze(['passed', 'failed', 'skipped']);

/**
 * Reserved future restricted Kiorly scope. It can never be declared as a
 * plan scope and its verdict is always NO-GO with no real access.
 */
export const VERIFICATION_DOSSIER_KIORLY_SCOPE_ID = 'future-restricted-kiorly-review';

/** Default freshness window for evidence and reviewer attestations (24h). */
export const VERIFICATION_DOSSIER_DEFAULT_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/**
 * What this module is not allowed to do. Exposed so callers (and tests) can
 * assert the boundary instead of inferring it from prose.
 */
export const VERIFICATION_DOSSIER_CAPABILITIES = Object.freeze({
  schema: 'shall.verificationDossier.capabilities.v1',
  readsFilesystem: false,
  writesFilesystem: false,
  usesNetwork: false,
  spawnsProcesses: false,
  readsWallClock: false,
  usesRandomness: false,
  executesTools: false,
  performsReviews: false,
  signsAttestations: false,
  verifiesSignatures: false,
  runtimeWired: false,
  persistence: false,
  grantsKiorlyAccess: false,
  evaluatesInjectedEvidenceOnly: true,
});

export class VerificationDossierError extends Error {
  constructor(code, message, details = null) {
    super(message);
    this.name = 'VerificationDossierError';
    this.code = code;
    this.details = details === null ? null : deepFreeze(cloneJson(details, 'details'));
  }
}

function fail(code, message, details = null) {
  throw new VerificationDossierError(code, message, details);
}

/* ------------------------------------------------------------------ */
/* Pure helpers                                                        */
/* ------------------------------------------------------------------ */

const KIND_ORDER = Object.freeze({ sandbox: 0, general: 1, capability: 2 });
const VERDICT_RANK = Object.freeze({ 'NO-GO': 0, LIMITED: 1, GO: 2 });
const AREA_INDEX = new Map(VERIFICATION_DOSSIER_AREAS.map((area, index) => [area, index]));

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
      fail('verificationDossier/invalid-json', `${label} contains a non-finite number.`);
    }
    return value;
  }
  if (type !== 'object') {
    fail('verificationDossier/invalid-json', `${label} must be JSON-representable, got ${type}.`);
  }
  if (seen.has(value)) {
    fail('verificationDossier/invalid-json', `${label} contains a circular reference.`);
  }
  seen.add(value);
  let out;
  if (Array.isArray(value)) {
    out = value.map((item, index) => cloneJson(item, `${label}[${index}]`, seen));
  } else {
    if (!isPlainObject(value)) {
      fail('verificationDossier/invalid-json', `${label} must be a plain object or array.`);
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
      fail('verificationDossier/invalid-json', 'Canonical JSON does not accept non-finite numbers.');
    }
    return JSON.stringify(value);
  }
  if (type === 'boolean') return value ? 'true' : 'false';
  if (type !== 'object') {
    fail('verificationDossier/invalid-json', `Canonical JSON cannot encode a value of type ${type}.`);
  }
  if (seen.has(value)) {
    fail('verificationDossier/invalid-json', 'Canonical JSON cannot encode a circular structure.');
  }
  seen.add(value);
  let text;
  if (Array.isArray(value)) {
    text = `[${value.map((item) => canonicalJson(item, seen)).join(',')}]`;
  } else {
    if (!isPlainObject(value)) {
      fail('verificationDossier/invalid-json', 'Canonical JSON only accepts plain objects and arrays.');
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
  if (!isPlainObject(options)) fail('verificationDossier/invalid-options', 'options must be a plain object.');
  assertAllowedKeys(options, ['now', 'clock'], 'options');
  if (options.now !== undefined) return normalizeTime(options.now, 'options.now');
  if (typeof options.clock === 'function') {
    let value;
    try {
      value = options.clock();
    } catch (error) {
      fail(
        'verificationDossier/invalid-clock',
        `options.clock() threw: ${error && error.message ? error.message : String(error)}`,
      );
    }
    return normalizeTime(value, 'options.clock()');
  }
  fail(
    'verificationDossier/clock-required',
    'An injected clock is required: pass options.now or options.clock. This module never reads the wall clock.',
  );
}

function normalizeTime(value, label) {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      fail('verificationDossier/invalid-time', `${label} must be a finite epoch-millisecond number, ISO timestamp or Date.`);
    }
    return value;
  }
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    if (!Number.isFinite(parsed)) {
      fail('verificationDossier/invalid-time', `${label} is not a parseable timestamp: "${value}".`);
    }
    return parsed;
  }
  if (value instanceof Date) {
    const ms = value.getTime();
    if (!Number.isFinite(ms)) fail('verificationDossier/invalid-time', `${label} is an invalid Date.`);
    return ms;
  }
  fail(
    'verificationDossier/invalid-time',
    `${label} must be a finite epoch-millisecond number, ISO timestamp or Date.`,
  );
}

function requirePlainObject(value, label) {
  if (!isPlainObject(value)) fail('verificationDossier/invalid-input', `${label} must be a plain object.`);
  return value;
}

function assertAllowedKeys(value, allowed, label) {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) {
      fail('verificationDossier/invalid-input', `${label}.${key} is not an allowed field.`);
    }
  }
}

function requireString(value, label, maxLength = 200) {
  if (typeof value !== 'string' || value.trim().length === 0) {
    fail('verificationDossier/invalid-input', `${label} must be a non-empty string.`);
  }
  if (value.length > maxLength) {
    fail('verificationDossier/invalid-input', `${label} exceeds ${maxLength} characters.`);
  }
  return value.trim();
}

function requireEnum(value, allowed, label) {
  if (typeof value !== 'string' || !allowed.includes(value)) {
    fail('verificationDossier/invalid-input', `${label} must be one of: ${allowed.join(', ')}.`);
  }
  return value;
}

function requireDigest(value, label) {
  if (typeof value !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(value)) {
    fail('verificationDossier/invalid-digest', `${label} must be a sha256:<64 lowercase hex> digest.`);
  }
  return value;
}

function normalizeStringArray(raw, label, { min = 0, max = 100, maxLength = 2000 } = {}) {
  if (!Array.isArray(raw)) {
    fail('verificationDossier/invalid-input', `${label} must be an array of strings.`);
  }
  if (raw.length < min) {
    fail('verificationDossier/invalid-input', `${label} must contain at least ${min} item(s).`);
  }
  if (raw.length > max) {
    fail('verificationDossier/invalid-input', `${label} exceeds ${max} items.`);
  }
  const out = [];
  for (let index = 0; index < raw.length; index += 1) {
    const text = requireString(raw[index], `${label}[${index}]`, maxLength);
    if (!out.includes(text)) out.push(text);
  }
  out.sort(compareStrings);
  return out;
}

function normalizeIdentity(value) {
  return String(value).trim().toLowerCase();
}

function assertNoKiorly(value, label) {
  if (/kiorly/i.test(value)) {
    fail(
      'verificationDossier/reserved-scope',
      `${label} must not name Kiorly: real Kiorly access is never authorized by evidence or synthetic success. ` +
        'Use the reserved NO-GO Kiorly boundary reported by the dossier instead.',
    );
  }
}

/* ------------------------------------------------------------------ */
/* Plan                                                                 */
/* ------------------------------------------------------------------ */

const PLAN_KEYS = Object.freeze([
  'schema',
  'version',
  'dossierId',
  'predeclaredAt',
  'requiredAreas',
  'scopes',
  'policy',
  'digest',
]);
const PLAN_INPUT_KEYS = Object.freeze(['dossierId', 'scopes', 'policy']);
const SCOPE_KEYS = Object.freeze([
  'scopeId',
  'kind',
  'capabilityId',
  'label',
  'limited',
  'limitations',
]);
const POLICY_KEYS = Object.freeze(['maxAgeMs']);

function normalizePlanScope(raw, label) {
  const value = requirePlainObject(raw, label);
  assertAllowedKeys(value, SCOPE_KEYS, label);
  const kind = requireEnum(value.kind, VERIFICATION_DOSSIER_SCOPE_KINDS, `${label}.kind`);
  let capabilityId = null;
  if (kind === 'capability') {
    capabilityId = requireString(value.capabilityId, `${label}.capabilityId`, 120);
    assertNoKiorly(capabilityId, `${label}.capabilityId`);
  } else if (value.capabilityId !== undefined && value.capabilityId !== null) {
    fail('verificationDossier/invalid-plan', `${label}.capabilityId is only allowed when kind is "capability".`);
  }
  const defaultId = kind === 'capability' ? `capability:${capabilityId}` : kind;
  const scopeId = value.scopeId === undefined
    ? defaultId
    : requireString(value.scopeId, `${label}.scopeId`, 120);
  assertNoKiorly(scopeId, `${label}.scopeId`);
  let labelText;
  if (value.label === undefined || value.label === null) {
    if (kind === 'sandbox') labelText = 'Sandbox scope';
    else if (kind === 'general') labelText = 'General release scope';
    else labelText = `Capability scope: ${capabilityId}`;
  } else {
    labelText = requireString(value.label, `${label}.label`, 240);
  }
  let limited = false;
  if (value.limited !== undefined) {
    if (typeof value.limited !== 'boolean') {
      fail('verificationDossier/invalid-plan', `${label}.limited must be a boolean when present.`);
    }
    limited = value.limited;
  }
  const limitations = value.limitations === undefined
    ? []
    : normalizeStringArray(value.limitations, `${label}.limitations`, { min: 0, max: 20, maxLength: 400 });
  if (limited && limitations.length === 0) {
    fail(
      'verificationDossier/invalid-plan',
      `${label} is marked limited, so at least one explicit limitation string is required.`,
    );
  }
  if (!limited && limitations.length > 0) {
    fail(
      'verificationDossier/invalid-plan',
      `${label}.limitations is only valid when ${label}.limited is true.`,
    );
  }
  return {
    scopeId,
    kind,
    capabilityId,
    label: labelText,
    limited,
    limitations,
  };
}

function normalizePlanScopes(raw) {
  if (!Array.isArray(raw) || raw.length === 0) {
    fail('verificationDossier/invalid-plan', 'plan scopes must be a non-empty array.');
  }
  if (raw.length > 100) fail('verificationDossier/invalid-plan', 'plan scopes exceed 100 entries.');
  const scopes = raw.map((scope, index) => normalizePlanScope(scope, `scopes[${index}]`));
  const ids = new Set();
  const capabilities = new Set();
  for (const scope of scopes) {
    if (ids.has(scope.scopeId)) {
      fail('verificationDossier/invalid-plan', `plan scopes repeat scopeId "${scope.scopeId}".`);
    }
    ids.add(scope.scopeId);
    if (scope.capabilityId !== null) {
      if (capabilities.has(scope.capabilityId)) {
        fail('verificationDossier/invalid-plan', `plan scopes repeat capabilityId "${scope.capabilityId}".`);
      }
      capabilities.add(scope.capabilityId);
    }
  }
  scopes.sort((a, b) => (KIND_ORDER[a.kind] - KIND_ORDER[b.kind]) || compareStrings(a.scopeId, b.scopeId));
  return scopes;
}

function normalizePolicy(raw) {
  const value = raw === undefined || raw === null ? {} : requirePlainObject(raw, 'policy');
  assertAllowedKeys(value, POLICY_KEYS, 'policy');
  let maxAgeMs = VERIFICATION_DOSSIER_DEFAULT_MAX_AGE_MS;
  if (value.maxAgeMs !== undefined) {
    if (!Number.isInteger(value.maxAgeMs) || value.maxAgeMs <= 0) {
      fail('verificationDossier/invalid-plan', 'policy.maxAgeMs must be a positive integer.');
    }
    maxAgeMs = value.maxAgeMs;
  }
  return { maxAgeMs };
}

function buildPlanPayload(input) {
  return {
    schema: VERIFICATION_DOSSIER_PLAN_SCHEMA,
    version: VERIFICATION_DOSSIER_VERSION,
    dossierId: input.dossierId,
    predeclaredAt: input.predeclaredAt,
    requiredAreas: [...VERIFICATION_DOSSIER_AREAS],
    scopes: input.scopes,
    policy: input.policy,
  };
}

/** SHA-256 over the canonical plan without its `digest` field. */
export function digestVerificationDossierPlan(plan) {
  if (!isPlainObject(plan)) fail('verificationDossier/invalid-plan', 'plan must be a plain object.');
  const copy = {};
  for (const key of Object.keys(plan)) {
    if (key === 'digest') continue;
    copy[key] = plan[key];
  }
  return sha256Text(canonicalJson(copy));
}

/**
 * Predeclare the verification dossier plan: its scope matrix, the ten fixed
 * required review areas and the freshness policy. A caller cannot add,
 * reorder, remove or weaken a required area or a declared scope after sealing.
 */
export function predeclareVerificationDossierPlan(input = {}, options = {}) {
  if (!isPlainObject(input)) fail('verificationDossier/invalid-plan', 'plan input must be a plain object.');
  assertAllowedKeys(input, PLAN_INPUT_KEYS, 'plan input');
  const dossierId = input.dossierId === undefined
    ? 'v10-r07-r08-verification-dossier'
    : requireString(input.dossierId, 'input.dossierId', 200);
  const scopes = normalizePlanScopes(input.scopes);
  const policy = normalizePolicy(input.policy);
  const predeclaredAt = resolveNow(options);
  const payload = buildPlanPayload({ dossierId, predeclaredAt, scopes, policy });
  const plan = { ...payload, digest: sha256Text(canonicalJson(payload)) };
  return deepFreeze(plan);
}

/**
 * Validate a sealed plan: schema, version, fixed area matrix, scope shape,
 * policy and digest. Throws VerificationDossierError on any mismatch.
 */
export function validateVerificationDossierPlan(plan) {
  if (!isPlainObject(plan)) fail('verificationDossier/invalid-plan', 'plan must be a plain object.');
  assertAllowedKeys(plan, PLAN_KEYS, 'plan');
  if (plan.schema !== VERIFICATION_DOSSIER_PLAN_SCHEMA) {
    fail('verificationDossier/invalid-plan', `plan.schema must be "${VERIFICATION_DOSSIER_PLAN_SCHEMA}".`);
  }
  if (plan.version !== VERIFICATION_DOSSIER_VERSION) {
    fail('verificationDossier/invalid-plan', `plan.version must be ${VERIFICATION_DOSSIER_VERSION}.`);
  }
  if (typeof plan.dossierId !== 'string' || plan.dossierId.trim().length === 0) {
    fail('verificationDossier/invalid-plan', 'plan.dossierId must be a non-empty string.');
  }
  if (typeof plan.predeclaredAt !== 'number' || !Number.isFinite(plan.predeclaredAt)) {
    fail('verificationDossier/invalid-plan', 'plan.predeclaredAt must be a finite epoch-millisecond number.');
  }
  if (!Array.isArray(plan.requiredAreas)
    || canonicalJson(plan.requiredAreas) !== canonicalJson(VERIFICATION_DOSSIER_AREAS)) {
    fail(
      'verificationDossier/plan-tampered',
      'plan.requiredAreas must equal the fixed ten-area matrix; a caller cannot weaken it.',
    );
  }
  const scopes = normalizePlanScopes(plan.scopes);
  const policy = normalizePolicy(plan.policy);
  const expected = buildPlanPayload({
    dossierId: plan.dossierId,
    predeclaredAt: plan.predeclaredAt,
    scopes,
    policy,
  });
  const actual = {};
  for (const key of Object.keys(plan)) {
    if (key === 'digest') continue;
    actual[key] = plan[key];
  }
  if (canonicalJson(expected) !== canonicalJson(actual)) {
    fail('verificationDossier/plan-tampered', 'plan contents do not match the sealed scope matrix and policy.');
  }
  if (typeof plan.digest !== 'string' || plan.digest !== sha256Text(canonicalJson(expected))) {
    fail('verificationDossier/plan-digest-mismatch', 'plan.digest does not match the canonical plan contents.');
  }
  return plan;
}

/* ------------------------------------------------------------------ */
/* Evaluation input normalizers                                        */
/* ------------------------------------------------------------------ */

const CANDIDATE_KEYS = Object.freeze([
  'candidateId',
  'buildId',
  'buildHash',
  'builtAt',
  'implementerIds',
  'sourceRevision',
  'label',
  'version',
]);
const EVIDENCE_KEYS = Object.freeze([
  'evidenceId',
  'scopeId',
  'area',
  'candidateId',
  'buildId',
  'buildHash',
  'status',
  'observedAt',
  'evidenceRefs',
  'checks',
  'notes',
]);
const CHECK_KEYS = Object.freeze(['checkId', 'status']);
const ATTESTATION_KEYS = Object.freeze([
  'attestationId',
  'reviewerId',
  'reviewerName',
  'vendorId',
  'independent',
  'cleanContext',
  'scopeId',
  'area',
  'candidateId',
  'buildId',
  'buildHash',
  'verdict',
  'attestedAt',
  'signature',
  'evidenceRefs',
  'assignmentRef',
  'notes',
]);
const DEFECT_KEYS = Object.freeze([
  'defectId',
  'severity',
  'status',
  'scopeId',
  'area',
  'title',
  'evidenceRefs',
]);
const FINDING_KEYS = Object.freeze(['findingId', 'severity', 'scopeId', 'area', 'title', 'recheck']);
const RECHECK_KEYS = Object.freeze([
  'reviewerId',
  'reviewedAt',
  'candidateId',
  'buildId',
  'buildHash',
  'outcome',
  'evidenceRefs',
  'regressionProtectionRefs',
]);
const GATE_KEYS = Object.freeze(['gateId', 'verdict', 'scopeId', 'reason']);
const EVALUATE_INPUT_KEYS = Object.freeze([
  'plan',
  'candidate',
  'evidence',
  'attestations',
  'defects',
  'priorFindings',
  'priorGates',
]);

function optionalString(value, label, maxLength = 200) {
  if (value === undefined || value === null) return null;
  return requireString(value, label, maxLength);
}

function normalizeCandidate(raw, now) {
  const value = requirePlainObject(raw, 'candidate');
  assertAllowedKeys(value, CANDIDATE_KEYS, 'candidate');
  const candidateId = requireString(value.candidateId, 'candidate.candidateId', 200);
  const buildId = requireString(value.buildId, 'candidate.buildId', 200);
  const buildHash = requireDigest(value.buildHash, 'candidate.buildHash');
  const builtAt = normalizeTime(value.builtAt, 'candidate.builtAt');
  if (builtAt > now) {
    fail('verificationDossier/candidate-from-future', 'candidate.builtAt is later than the evaluation time.');
  }
  if (!Array.isArray(value.implementerIds) || value.implementerIds.length === 0) {
    fail('verificationDossier/invalid-candidate', 'candidate.implementerIds must be a non-empty array of identities.');
  }
  const implementerIds = normalizeStringArray(value.implementerIds, 'candidate.implementerIds', {
    min: 1,
    max: 100,
    maxLength: 200,
  });
  return {
    candidateId,
    buildId,
    buildHash,
    builtAt,
    implementerIds,
    sourceRevision: optionalString(value.sourceRevision, 'candidate.sourceRevision', 300),
    label: optionalString(value.label, 'candidate.label', 240),
    version: optionalString(value.version, 'candidate.version', 120),
  };
}

function normalizeChecks(raw, label) {
  if (!Array.isArray(raw) || raw.length === 0) {
    fail('verificationDossier/invalid-input', `${label} must be a non-empty array of check records.`);
  }
  if (raw.length > 200) fail('verificationDossier/invalid-input', `${label} exceeds 200 entries.`);
  const seen = new Set();
  const out = [];
  for (let index = 0; index < raw.length; index += 1) {
    const check = requirePlainObject(raw[index], `${label}[${index}]`);
    assertAllowedKeys(check, CHECK_KEYS, `${label}[${index}]`);
    const checkId = requireString(check.checkId, `${label}[${index}].checkId`, 200);
    if (seen.has(checkId)) {
      fail('verificationDossier/invalid-input', `${label} repeats checkId "${checkId}".`);
    }
    seen.add(checkId);
    if (typeof check.status !== 'string' || !VERIFICATION_DOSSIER_CHECK_STATUSES.includes(check.status)) {
      fail(
        'verificationDossier/invalid-input',
        `${label}[${index}].status must be one of: ${VERIFICATION_DOSSIER_CHECK_STATUSES.join(', ')}.`,
      );
    }
    out.push({ checkId, status: check.status });
  }
  out.sort((a, b) => compareStrings(a.checkId, b.checkId));
  return out;
}

function normalizeEvidenceRecord(raw, label) {
  const value = requirePlainObject(raw, label);
  assertAllowedKeys(value, EVIDENCE_KEYS, label);
  return {
    evidenceId: requireString(value.evidenceId, `${label}.evidenceId`, 200),
    scopeId: requireString(value.scopeId, `${label}.scopeId`, 120),
    area: requireEnum(value.area, VERIFICATION_DOSSIER_AREAS, `${label}.area`),
    candidateId: requireString(value.candidateId, `${label}.candidateId`, 200),
    buildId: requireString(value.buildId, `${label}.buildId`, 200),
    buildHash: requireDigest(value.buildHash, `${label}.buildHash`),
    status: requireEnum(value.status, VERIFICATION_DOSSIER_EVIDENCE_STATUSES, `${label}.status`),
    observedAt: normalizeTime(value.observedAt, `${label}.observedAt`),
    evidenceRefs: normalizeStringArray(value.evidenceRefs, `${label}.evidenceRefs`, {
      min: 1,
      max: 100,
      maxLength: 2000,
    }),
    checks: value.checks === undefined || value.checks === null
      ? null
      : normalizeChecks(value.checks, `${label}.checks`),
    notes: optionalString(value.notes, `${label}.notes`, 4000),
  };
}

function normalizeAttestationRecord(raw, label) {
  const value = requirePlainObject(raw, label);
  assertAllowedKeys(value, ATTESTATION_KEYS, label);
  if (typeof value.independent !== 'boolean') {
    fail('verificationDossier/invalid-input', `${label}.independent must be a boolean.`);
  }
  if (typeof value.cleanContext !== 'boolean') {
    fail('verificationDossier/invalid-input', `${label}.cleanContext must be a boolean.`);
  }
  return {
    attestationId: requireString(value.attestationId, `${label}.attestationId`, 200),
    reviewerId: requireString(value.reviewerId, `${label}.reviewerId`, 200),
    reviewerName: optionalString(value.reviewerName, `${label}.reviewerName`, 240),
    vendorId: optionalString(value.vendorId, `${label}.vendorId`, 200),
    independent: value.independent,
    cleanContext: value.cleanContext,
    scopeId: requireString(value.scopeId, `${label}.scopeId`, 120),
    area: requireEnum(value.area, VERIFICATION_DOSSIER_AREAS, `${label}.area`),
    candidateId: requireString(value.candidateId, `${label}.candidateId`, 200),
    buildId: requireString(value.buildId, `${label}.buildId`, 200),
    buildHash: requireDigest(value.buildHash, `${label}.buildHash`),
    verdict: requireEnum(value.verdict, VERIFICATION_DOSSIER_ATTESTATION_VERDICTS, `${label}.verdict`),
    attestedAt: normalizeTime(value.attestedAt, `${label}.attestedAt`),
    signature: requireString(value.signature, `${label}.signature`, 2000),
    evidenceRefs: normalizeStringArray(value.evidenceRefs, `${label}.evidenceRefs`, {
      min: 1,
      max: 100,
      maxLength: 200,
    }),
    assignmentRef: optionalString(value.assignmentRef, `${label}.assignmentRef`, 240),
    notes: optionalString(value.notes, `${label}.notes`, 4000),
  };
}

function normalizeDefectRecord(raw, label) {
  const value = requirePlainObject(raw, label);
  assertAllowedKeys(value, DEFECT_KEYS, label);
  let scopeId = null;
  if (value.scopeId !== undefined && value.scopeId !== null) {
    scopeId = requireString(value.scopeId, `${label}.scopeId`, 120);
  }
  let area = null;
  if (value.area !== undefined && value.area !== null) {
    area = requireEnum(value.area, VERIFICATION_DOSSIER_AREAS, `${label}.area`);
  }
  return {
    defectId: requireString(value.defectId, `${label}.defectId`, 200),
    severity: requireEnum(value.severity, VERIFICATION_DOSSIER_SEVERITIES, `${label}.severity`),
    status: requireEnum(value.status, VERIFICATION_DOSSIER_DEFECT_STATUSES, `${label}.status`),
    scopeId,
    area,
    title: optionalString(value.title, `${label}.title`, 400),
    evidenceRefs: value.evidenceRefs === undefined
      ? []
      : normalizeStringArray(value.evidenceRefs, `${label}.evidenceRefs`, { min: 0, max: 100, maxLength: 2000 }),
  };
}

function normalizeRecheck(raw, label) {
  const value = requirePlainObject(raw, label);
  assertAllowedKeys(value, RECHECK_KEYS, label);
  return {
    reviewerId: requireString(value.reviewerId, `${label}.reviewerId`, 200),
    reviewedAt: normalizeTime(value.reviewedAt, `${label}.reviewedAt`),
    candidateId: requireString(value.candidateId, `${label}.candidateId`, 200),
    buildId: requireString(value.buildId, `${label}.buildId`, 200),
    buildHash: requireDigest(value.buildHash, `${label}.buildHash`),
    outcome: requireEnum(value.outcome, VERIFICATION_DOSSIER_RECHECK_OUTCOMES, `${label}.outcome`),
    evidenceRefs: value.evidenceRefs === undefined
      ? []
      : normalizeStringArray(value.evidenceRefs, `${label}.evidenceRefs`, { min: 0, max: 100, maxLength: 2000 }),
    regressionProtectionRefs: value.regressionProtectionRefs === undefined
      ? []
      : normalizeStringArray(
        value.regressionProtectionRefs,
        `${label}.regressionProtectionRefs`,
        { min: 0, max: 100, maxLength: 2000 },
      ),
  };
}

function normalizeFindingRecord(raw, label) {
  const value = requirePlainObject(raw, label);
  assertAllowedKeys(value, FINDING_KEYS, label);
  let scopeId = null;
  if (value.scopeId !== undefined && value.scopeId !== null) {
    scopeId = requireString(value.scopeId, `${label}.scopeId`, 120);
  }
  let area = null;
  if (value.area !== undefined && value.area !== null) {
    area = requireEnum(value.area, VERIFICATION_DOSSIER_AREAS, `${label}.area`);
  }
  return {
    findingId: requireString(value.findingId, `${label}.findingId`, 200),
    severity: requireEnum(value.severity, VERIFICATION_DOSSIER_SEVERITIES, `${label}.severity`),
    scopeId,
    area,
    title: optionalString(value.title, `${label}.title`, 400),
    recheck: value.recheck === undefined || value.recheck === null
      ? null
      : normalizeRecheck(value.recheck, `${label}.recheck`),
  };
}

function normalizePriorGateRecord(raw, label) {
  const value = requirePlainObject(raw, label);
  assertAllowedKeys(value, GATE_KEYS, label);
  let scopeId = '*';
  if (value.scopeId !== undefined && value.scopeId !== null) {
    scopeId = requireString(value.scopeId, `${label}.scopeId`, 120);
  }
  return {
    gateId: requireString(value.gateId, `${label}.gateId`, 200),
    verdict: requireEnum(value.verdict, VERIFICATION_DOSSIER_VERDICTS, `${label}.verdict`),
    scopeId,
    reason: optionalString(value.reason, `${label}.reason`, 400),
  };
}

function ensureUniqueIds(records, key, label) {
  const seen = new Set();
  for (const record of records) {
    if (seen.has(record[key])) {
      fail('verificationDossier/duplicate-id', `${label} repeats id "${record[key]}".`);
    }
    seen.add(record[key]);
  }
}

/* ------------------------------------------------------------------ */
/* Evaluation                                                          */
/* ------------------------------------------------------------------ */

const REMEDIES = Object.freeze({
  evidence_missing:
    'Record passing evidence for this required scope/area, bound to the exact candidate build/hash and within the plan max age.',
  evidence_failed:
    'Resolve the failing check on the exact candidate, rerun it and record fresh passing evidence; or keep the scope NO-GO.',
  evidence_skipped:
    'Skipped is not a pass. Run the required check and record a passing result, or keep the scope NO-GO.',
  evidence_inconsistent:
    'Reconcile the contradictory evidence; rerun the check and record one consistent, candidate-bound result.',
  evidence_stale:
    'Rerun the check against this exact candidate within the plan max age and record fresh evidence.',
  evidence_binding_mismatch:
    'Obtain evidence produced against this exact candidateId, buildId and buildHash; an older build cannot be reused.',
  critical_defect_open:
    'Resolve or close the critical defect with candidate-bound evidence; critical defects are never waivable here.',
  high_defect_open:
    'Resolve or close the high defect with candidate-bound evidence; open high defects block GO.',
  prior_finding_not_rechecked:
    'Recheck the prior critical/high finding on this exact candidate with an independent recheck record.',
  prior_finding_unresolved:
    'Fix the unresolved prior critical/high finding, then recheck it on this exact candidate.',
  prior_finding_recheck_evidence_missing:
    'Attach candidate-bound evidence for the prior critical/high finding recheck.',
  regression_protection_missing:
    'Attach regression-protection evidence showing the prior critical/high finding cannot silently return.',
  prior_finding_recheck_not_independent:
    'Assign the prior-finding recheck to a reviewer distinct from every implementer.',
  prior_finding_binding_mismatch:
    'Recheck the prior finding against this exact candidateId, buildId and buildHash.',
  prior_finding_recheck_stale:
    'Recheck the prior finding again within the plan max age against this exact candidate.',
  prior_finding_recheck_inconsistent:
    'Reconcile the recheck timestamp with this candidate build time and evaluation time.',
  prior_gate_no_go:
    'A stricter prior gate is NO-GO. Do not advance this scope until that gate is separately resolved or re-opened.',
});

const PENDING_REMEDIES = Object.freeze({
  independent_review_missing:
    'Arrange an independent reviewer attestation for this scope/area, bound to the exact candidate and mapped evidence.',
  self_review_invalid:
    'Assign a reviewer whose identity is distinct from every implementer; self-review cannot certify anything.',
  reviewer_not_independent:
    'Obtain an attestation from a reviewer whose independent flag is true; an internal review stays pending.',
  reviewer_context_not_clean:
    'Use a reviewer with a clean context (no implementer context) and record cleanContext: true.',
  review_binding_mismatch:
    'Obtain an attestation bound to this exact candidateId, buildId and buildHash.',
  review_rejected:
    'Address the reviewer rejection, remediate and rerun on the exact candidate, then obtain a fresh approval.',
  attestation_stale:
    'Obtain a fresh attestation within the plan max age for this exact candidate.',
  attestation_from_future:
    'Correct the attestation timestamp; it cannot be later than the evaluation time.',
  attestation_before_evidence:
    'Re-attest after the referenced evidence was observed.',
  attestation_evidence_ref_missing:
    'Reference the mapped evidenceId in the attestation evidenceRefs.',
  attestation_evidence_ref_mismatch:
    'Reference only evidence ids mapped to this scope/area and exact candidate.',
  attestation_evidence_not_passing:
    'Reference only passing, fresh, candidate-bound evidence for this requirement.',
});

const REJECTION_PRIORITY = Object.freeze([
  'self_review',
  'not_independent',
  'context_not_clean',
  'review_rejected',
  'binding_mismatch',
  'from_future',
  'stale',
  'before_evidence',
  'evidence_not_passing',
  'evidence_ref_mismatch',
  'evidence_ref_missing',
]);

const PENDING_CODE_BY_REJECTION = Object.freeze({
  self_review: 'self_review_invalid',
  not_independent: 'reviewer_not_independent',
  context_not_clean: 'reviewer_context_not_clean',
  review_rejected: 'review_rejected',
  binding_mismatch: 'review_binding_mismatch',
  from_future: 'attestation_from_future',
  stale: 'attestation_stale',
  before_evidence: 'attestation_before_evidence',
  evidence_ref_missing: 'attestation_evidence_ref_missing',
  evidence_ref_mismatch: 'attestation_evidence_ref_mismatch',
  evidence_not_passing: 'attestation_evidence_not_passing',
});

const FINDING_CODE_ORDER = Object.freeze([
  'binding_mismatch',
  'not_independent',
  'unresolved',
  'evidence_missing',
  'regression_protection_missing',
  'inconsistent',
  'stale',
]);

const FINDING_BLOCKER_CODE = Object.freeze({
  binding_mismatch: 'prior_finding_binding_mismatch',
  not_independent: 'prior_finding_recheck_not_independent',
  unresolved: 'prior_finding_unresolved',
  evidence_missing: 'prior_finding_recheck_evidence_missing',
  regression_protection_missing: 'regression_protection_missing',
  inconsistent: 'prior_finding_recheck_inconsistent',
  stale: 'prior_finding_recheck_stale',
});

const FINDING_REASONS = Object.freeze({
  binding_mismatch: 'The prior-finding recheck is bound to a different candidateId/buildId/buildHash.',
  not_independent: 'The prior-finding recheck reviewer is the same identity as an implementer.',
  unresolved: 'The prior critical/high finding is still unresolved on this candidate.',
  evidence_missing: 'The prior-finding recheck has no candidate-bound evidenceRefs.',
  regression_protection_missing:
    'The prior-finding recheck has no regression-protection evidence (regressionProtectionRefs is empty).',
  inconsistent:
    'The prior-finding recheck time is later than the evaluation time and cannot be trusted.',
  stale: 'The prior-finding recheck predates the candidate build or is older than the plan max age.',
});

function bindingMatches(record, candidate) {
  return record.candidateId === candidate.candidateId
    && record.buildId === candidate.buildId
    && record.buildHash === candidate.buildHash;
}

function aggregateAreaCode(areaState, evidenceResults) {
  if (areaState.evidenceIds.length === 0) return 'missing';
  const codes = [];
  for (const id of areaState.evidenceIds) {
    for (const code of evidenceResults.get(id).codes) codes.push(code);
  }
  const has = (needle) => codes.includes(needle);
  if (has('failed')) return 'failed';
  if (has('binding_mismatch') || has('inconsistent') || has('checks_inconsistent') || has('future')) {
    return 'inconsistent';
  }
  if (has('stale') || has('pre_build')) return 'stale';
  if (has('skipped')) return 'skipped';
  if (areaState.evidenceIds.some((id) => evidenceResults.get(id).accepted)) return 'passed';
  return 'missing';
}

function severityBlocks(status, severity) {
  return status === 'open' && (severity === 'critical' || severity === 'high');
}

/**
 * Evaluate a sealed plan against injected candidate/evidence/attestation
 * records and produce a deterministic, deep-frozen dossier report with a
 * SHA-256 tamper-evidence digest.
 */
export function evaluateVerificationDossier(input, options = {}) {
  if (!isPlainObject(input)) fail('verificationDossier/invalid-input', 'evaluation input must be a plain object.');
  assertAllowedKeys(input, EVALUATE_INPUT_KEYS, 'input');
  const plan = validateVerificationDossierPlan(input.plan);
  const now = resolveNow(options);
  if (plan.predeclaredAt > now) {
    fail('verificationDossier/plan-from-future', 'plan.predeclaredAt is later than the evaluation time.');
  }
  const candidate = normalizeCandidate(input.candidate, now);

  const scopeStates = plan.scopes.map((scope) => {
    const areaStates = new Map();
    for (const area of VERIFICATION_DOSSIER_AREAS) {
      areaStates.set(area, {
        area,
        evidenceIds: [],
        validPassEvidenceIds: [],
        acceptedAttestationIds: [],
        rejectedAttestationIds: [],
        evidenceStatus: 'missing',
        reviewStatus: 'missing',
      });
    }
    return { scope, areaStates, blockers: [], pending: [] };
  });
  const scopeStateById = new Map(scopeStates.map((state) => [state.scope.scopeId, state]));
  const scopeIndexById = new Map(plan.scopes.map((scope, index) => [scope.scopeId, index]));
  const allBlockers = [];
  const allPending = [];

  function addBlocker(scopeState, fields) {
    const item = {
      code: fields.code,
      severity: 'blocking',
      scopeId: scopeState.scope.scopeId,
      area: fields.area === undefined ? null : fields.area,
      reason: fields.reason,
      remedy: REMEDIES[fields.code] || 'Resolve this blocker before claiming a GO verdict.',
    };
    for (const key of ['evidenceId', 'attestationId', 'defectId', 'findingId', 'gateId']) {
      if (fields[key] !== undefined && fields[key] !== null) item[key] = fields[key];
    }
    scopeState.blockers.push(item);
    allBlockers.push(item);
  }

  function addPending(scopeState, fields) {
    const item = {
      code: fields.code,
      scopeId: scopeState.scope.scopeId,
      area: fields.area === undefined ? null : fields.area,
      reason: fields.reason,
      remedy: PENDING_REMEDIES[fields.code] || 'Obtain a valid independent reviewer attestation for this requirement.',
      attestationIds: fields.attestationIds === undefined ? [] : fields.attestationIds,
    };
    if (fields.rejectionCodes !== undefined) item.rejectionCodes = fields.rejectionCodes;
    scopeState.pending.push(item);
    allPending.push(item);
  }

  /* ---------------------------- evidence --------------------------- */

  if (input.evidence !== undefined && !Array.isArray(input.evidence)) {
    fail('verificationDossier/invalid-input', 'input.evidence must be an array when present.');
  }
  const evidenceList = (input.evidence || [])
    .map((raw, index) => normalizeEvidenceRecord(raw, `evidence[${index}]`))
    .sort((a, b) => (scopeIndexById.get(a.scopeId) - scopeIndexById.get(b.scopeId))
      || (AREA_INDEX.get(a.area) - AREA_INDEX.get(b.area))
      || compareStrings(a.evidenceId, b.evidenceId));
  ensureUniqueIds(evidenceList, 'evidenceId', 'evidence');
  for (const record of evidenceList) {
    if (!scopeStateById.has(record.scopeId)) {
      fail(
        'verificationDossier/unknown-scope',
        `evidence "${record.evidenceId}" references unknown scope "${record.scopeId}".`,
      );
    }
  }
  const evidenceById = new Map(evidenceList.map((record) => [record.evidenceId, record]));
  const evidenceResults = new Map();

  for (const evidence of evidenceList) {
    const scopeState = scopeStateById.get(evidence.scopeId);
    const areaState = scopeState.areaStates.get(evidence.area);
    areaState.evidenceIds.push(evidence.evidenceId);
    const codes = [];
    let accepted = false;

    if (!bindingMatches(evidence, candidate)) {
      codes.push('binding_mismatch');
      addBlocker(scopeState, {
        code: 'evidence_binding_mismatch',
        area: evidence.area,
        evidenceId: evidence.evidenceId,
        reason: `Evidence "${evidence.evidenceId}" is bound to candidate "${evidence.candidateId}" / build ` +
          `"${evidence.buildId}" / hash ${evidence.buildHash}, not to the exact candidate under review.`,
      });
    } else if (evidence.status === 'failed') {
      codes.push('failed');
      addBlocker(scopeState, {
        code: 'evidence_failed',
        area: evidence.area,
        evidenceId: evidence.evidenceId,
        reason: `Evidence "${evidence.evidenceId}" for ${evidence.area} reports a failed result.`,
      });
    } else if (evidence.status === 'skipped') {
      codes.push('skipped');
      addBlocker(scopeState, {
        code: 'evidence_skipped',
        area: evidence.area,
        evidenceId: evidence.evidenceId,
        reason: `Evidence "${evidence.evidenceId}" for ${evidence.area} was skipped; a skip is not a pass.`,
      });
    } else if (evidence.status === 'inconsistent') {
      codes.push('inconsistent');
      addBlocker(scopeState, {
        code: 'evidence_inconsistent',
        area: evidence.area,
        evidenceId: evidence.evidenceId,
        reason: `Evidence "${evidence.evidenceId}" is self-reported as inconsistent.`,
      });
    } else {
      // status === 'passed'
      const failedCheck = evidence.checks === null
        ? null
        : evidence.checks.find((check) => check.status !== 'passed');
      if (failedCheck !== null && failedCheck !== undefined) {
        codes.push('checks_inconsistent');
        addBlocker(scopeState, {
          code: 'evidence_inconsistent',
          area: evidence.area,
          evidenceId: evidence.evidenceId,
          reason: `Evidence "${evidence.evidenceId}" claims status "passed" but check "${failedCheck.checkId}" ` +
            `is "${failedCheck.status}".`,
        });
      } else if (evidence.observedAt > now) {
        codes.push('future');
        addBlocker(scopeState, {
          code: 'evidence_inconsistent',
          area: evidence.area,
          evidenceId: evidence.evidenceId,
          reason: `Evidence "${evidence.evidenceId}" has observedAt later than the evaluation time; ` +
            'a future observation is inconsistent.',
        });
      } else if (evidence.observedAt < candidate.builtAt) {
        codes.push('pre_build');
        addBlocker(scopeState, {
          code: 'evidence_stale',
          area: evidence.area,
          evidenceId: evidence.evidenceId,
          reason: `Evidence "${evidence.evidenceId}" was observed before this candidate was built; ` +
            'earlier-build evidence cannot certify the exact candidate.',
        });
      } else if (now - evidence.observedAt > plan.policy.maxAgeMs) {
        codes.push('stale');
        addBlocker(scopeState, {
          code: 'evidence_stale',
          area: evidence.area,
          evidenceId: evidence.evidenceId,
          reason: `Evidence "${evidence.evidenceId}" is older than policy.maxAgeMs (${plan.policy.maxAgeMs} ms).`,
        });
      } else {
        accepted = true;
        areaState.validPassEvidenceIds.push(evidence.evidenceId);
      }
    }
    evidenceResults.set(evidence.evidenceId, { accepted, codes });
  }

  // Missing evidence is a mandatory-evidence blocker for every uncovered pair.
  for (const scopeState of scopeStates) {
    for (const area of VERIFICATION_DOSSIER_AREAS) {
      const areaState = scopeState.areaStates.get(area);
      if (areaState.evidenceIds.length === 0) {
        addBlocker(scopeState, {
          code: 'evidence_missing',
          area,
          reason: `No evidence record is mapped to scope "${scopeState.scope.scopeId}" / area "${area}" ` +
            'for the exact candidate.',
        });
      }
      areaState.evidenceStatus = aggregateAreaCode(areaState, evidenceResults);
    }
  }

  /* -------------------------- attestations -------------------------- */

  if (input.attestations !== undefined && !Array.isArray(input.attestations)) {
    fail('verificationDossier/invalid-input', 'input.attestations must be an array when present.');
  }
  const attestationList = (input.attestations || [])
    .map((raw, index) => normalizeAttestationRecord(raw, `attestations[${index}]`))
    .sort((a, b) => (scopeIndexById.get(a.scopeId) - scopeIndexById.get(b.scopeId))
      || (AREA_INDEX.get(a.area) - AREA_INDEX.get(b.area))
      || compareStrings(a.attestationId, b.attestationId));
  ensureUniqueIds(attestationList, 'attestationId', 'attestations');
  for (const record of attestationList) {
    if (!scopeStateById.has(record.scopeId)) {
      fail(
        'verificationDossier/unknown-scope',
        `attestation "${record.attestationId}" references unknown scope "${record.scopeId}".`,
      );
    }
  }

  const implementerIdentities = new Set(candidate.implementerIds.map(normalizeIdentity));
  const attestationResults = new Map();
  const attestationRejections = [];

  for (const attestation of attestationList) {
    const scopeState = scopeStateById.get(attestation.scopeId);
    const areaState = scopeState.areaStates.get(attestation.area);
    const codes = [];

    if (!bindingMatches(attestation, candidate)) codes.push('binding_mismatch');
    if (implementerIdentities.has(normalizeIdentity(attestation.reviewerId))) codes.push('self_review');
    if (attestation.independent !== true) codes.push('not_independent');
    if (attestation.cleanContext !== true) codes.push('context_not_clean');
    if (attestation.verdict !== 'approved') codes.push('review_rejected');
    if (attestation.attestedAt > now) codes.push('from_future');
    else if (attestation.attestedAt < candidate.builtAt) codes.push('stale');
    else if (now - attestation.attestedAt > plan.policy.maxAgeMs) codes.push('stale');

    const validPassSet = new Set(areaState.validPassEvidenceIds);
    const invalidRefs = attestation.evidenceRefs.filter((id) => !validPassSet.has(id));
    if (invalidRefs.length > 0) {
      const citesMappedButNotPassing = invalidRefs.some((id) => areaState.evidenceIds.includes(id));
      codes.push(citesMappedButNotPassing ? 'evidence_not_passing' : 'evidence_ref_mismatch');
    }
    if (codes.length === 0) {
      let latestObservedAt = -Infinity;
      for (const id of attestation.evidenceRefs) {
        const evidence = evidenceById.get(id);
        if (evidence.observedAt > latestObservedAt) latestObservedAt = evidence.observedAt;
      }
      if (attestation.attestedAt < latestObservedAt) codes.push('before_evidence');
    }

    const orderedCodes = REJECTION_PRIORITY.filter((code) => codes.includes(code));
    const accepted = orderedCodes.length === 0;
    if (accepted) {
      areaState.acceptedAttestationIds.push(attestation.attestationId);
    } else {
      areaState.rejectedAttestationIds.push(attestation.attestationId);
      attestationRejections.push({
        attestationId: attestation.attestationId,
        reviewerId: attestation.reviewerId,
        scopeId: attestation.scopeId,
        area: attestation.area,
        codes: orderedCodes,
      });
    }
    attestationResults.set(attestation.attestationId, { accepted, codes: orderedCodes });
  }

  // Missing/invalid independent review leaves the pair PENDING (NO-GO), never GO.
  for (const scopeState of scopeStates) {
    for (const area of VERIFICATION_DOSSIER_AREAS) {
      const areaState = scopeState.areaStates.get(area);
      if (areaState.acceptedAttestationIds.length > 0) {
        areaState.reviewStatus = 'verified';
        continue;
      }
      if (areaState.rejectedAttestationIds.length === 0) {
        areaState.reviewStatus = 'missing';
        addPending(scopeState, {
          code: 'independent_review_missing',
          area,
          reason: `No independent reviewer attestation is mapped to scope ` +
            `"${scopeState.scope.scopeId}" / area "${area}".`,
        });
        continue;
      }
      areaState.reviewStatus = 'invalid';
      const rejectionCodes = [];
      for (const id of areaState.rejectedAttestationIds) {
        for (const code of attestationResults.get(id).codes) {
          if (!rejectionCodes.includes(code)) rejectionCodes.push(code);
        }
      }
      const ordered = REJECTION_PRIORITY.filter((code) => rejectionCodes.includes(code));
      const primary = ordered[0] || 'evidence_ref_missing';
      const pendingCode = PENDING_CODE_BY_REJECTION[primary] || 'independent_review_missing';
      addPending(scopeState, {
        code: pendingCode,
        area,
        reason: `The attestation(s) for scope "${scopeState.scope.scopeId}" / area "${area}" do not qualify as ` +
          `independent review: ${ordered.join(', ') || 'invalid'}.`,
        attestationIds: [...areaState.rejectedAttestationIds].sort(compareStrings),
        rejectionCodes: ordered,
      });
    }
  }

  /* ----------------------------- defects ---------------------------- */

  if (input.defects !== undefined && !Array.isArray(input.defects)) {
    fail('verificationDossier/invalid-input', 'input.defects must be an array when present.');
  }
  const defectList = (input.defects || [])
    .map((raw, index) => normalizeDefectRecord(raw, `defects[${index}]`))
    .sort((a, b) => compareStrings(a.defectId, b.defectId));
  ensureUniqueIds(defectList, 'defectId', 'defects');
  for (const defect of defectList) {
    if (defect.scopeId !== null && !scopeStateById.has(defect.scopeId)) {
      fail('verificationDossier/unknown-scope', `defect "${defect.defectId}" references unknown scope "${defect.scopeId}".`);
    }
  }
  const defectReport = [];
  for (const defect of defectList) {
    const appliesTo = defect.scopeId === null
      ? scopeStates.map((state) => state.scope.scopeId)
      : [defect.scopeId];
    const blocking = severityBlocks(defect.status, defect.severity);
    if (blocking) {
      for (const scopeId of appliesTo) {
        addBlocker(scopeStateById.get(scopeId), {
          code: defect.severity === 'critical' ? 'critical_defect_open' : 'high_defect_open',
          area: defect.area,
          defectId: defect.defectId,
          reason: `Open ${defect.severity} defect "${defect.defectId}"${defect.title ? ` (${defect.title})` : ''} ` +
            'is unresolved.',
        });
      }
    }
    defectReport.push({ ...defect, appliesTo, blocking });
  }

  /* -------------------------- prior findings ------------------------ */

  if (input.priorFindings !== undefined && !Array.isArray(input.priorFindings)) {
    fail('verificationDossier/invalid-input', 'input.priorFindings must be an array when present.');
  }
  const findingList = (input.priorFindings || [])
    .map((raw, index) => normalizeFindingRecord(raw, `priorFindings[${index}]`))
    .sort((a, b) => compareStrings(a.findingId, b.findingId));
  ensureUniqueIds(findingList, 'findingId', 'priorFindings');
  for (const finding of findingList) {
    if (finding.scopeId !== null && !scopeStateById.has(finding.scopeId)) {
      fail(
        'verificationDossier/unknown-scope',
        `prior finding "${finding.findingId}" references unknown scope "${finding.scopeId}".`,
      );
    }
  }
  const findingReport = [];
  for (const finding of findingList) {
    const requiredRecheck = finding.severity === 'critical' || finding.severity === 'high';
    const appliesTo = finding.scopeId === null
      ? scopeStates.map((state) => state.scope.scopeId)
      : [finding.scopeId];
    let recheckStatus = requiredRecheck ? 'missing' : 'not_required';
    let issueCodes = [];

    if (requiredRecheck && finding.recheck === null) {
      issueCodes = ['not_rechecked'];
      for (const scopeId of appliesTo) {
        addBlocker(scopeStateById.get(scopeId), {
          code: 'prior_finding_not_rechecked',
          area: finding.area,
          findingId: finding.findingId,
          reason: `Prior ${finding.severity} finding "${finding.findingId}" has no recheck record on this candidate.`,
        });
      }
    } else if (requiredRecheck) {
      const recheck = finding.recheck;
      const codes = [];
      if (!bindingMatches(recheck, candidate)) codes.push('binding_mismatch');
      if (implementerIdentities.has(normalizeIdentity(recheck.reviewerId))) codes.push('not_independent');
      if (recheck.outcome !== 'resolved') codes.push('unresolved');
      if (recheck.evidenceRefs.length === 0) codes.push('evidence_missing');
      if (recheck.regressionProtectionRefs.length === 0) codes.push('regression_protection_missing');
      if (recheck.reviewedAt > now) codes.push('inconsistent');
      else if (recheck.reviewedAt < candidate.builtAt) codes.push('stale');
      else if (now - recheck.reviewedAt > plan.policy.maxAgeMs) codes.push('stale');
      issueCodes = FINDING_CODE_ORDER.filter((code) => codes.includes(code));
      if (issueCodes.length === 0) {
        recheckStatus = 'satisfied';
      } else if (issueCodes.includes('unresolved')) {
        recheckStatus = 'unresolved';
      } else {
        recheckStatus = 'invalid';
      }
      for (const code of issueCodes) {
        for (const scopeId of appliesTo) {
          addBlocker(scopeStateById.get(scopeId), {
            code: FINDING_BLOCKER_CODE[code],
            area: finding.area,
            findingId: finding.findingId,
            reason: `Prior finding "${finding.findingId}" recheck: ${FINDING_REASONS[code]}`,
          });
        }
      }
    }
    findingReport.push({
      findingId: finding.findingId,
      severity: finding.severity,
      scopeId: finding.scopeId,
      area: finding.area,
      title: finding.title,
      requiredRecheck,
      appliesTo,
      recheckStatus,
      issueCodes,
      recheck: finding.recheck,
    });
  }

  /* --------------------------- prior gates -------------------------- */

  if (input.priorGates !== undefined && !Array.isArray(input.priorGates)) {
    fail('verificationDossier/invalid-input', 'input.priorGates must be an array when present.');
  }
  const gateList = (input.priorGates || [])
    .map((raw, index) => normalizePriorGateRecord(raw, `priorGates[${index}]`))
    .sort((a, b) => compareStrings(a.gateId, b.gateId));
  ensureUniqueIds(gateList, 'gateId', 'priorGates');
  for (const gate of gateList) {
    if (gate.scopeId !== '*' && !scopeStateById.has(gate.scopeId)) {
      fail('verificationDossier/unknown-scope', `prior gate "${gate.gateId}" references unknown scope "${gate.scopeId}".`);
    }
  }

  /* ---------------------- finalize scope verdicts ------------------- */

  const appliedGateIds = new Set();
  const scopeReports = [];
  for (const scopeState of scopeStates) {
    const scope = scopeState.scope;
    const hasBlocker = scopeState.blockers.length > 0;
    const hasPending = scopeState.pending.length > 0;
    let computedVerdict = 'GO';
    if (hasBlocker || hasPending) computedVerdict = 'NO-GO';
    else if (scope.limited) computedVerdict = 'LIMITED';

    let status = computedVerdict === 'GO' ? 'verified' : computedVerdict === 'LIMITED' ? 'limited' : null;
    if (status === null) status = hasBlocker ? 'blocked' : 'pending';
    let verdict = computedVerdict;
    let priorGateCap = null;
    const appliedGatesForScope = [];
    for (const gate of gateList) {
      if (gate.scopeId !== '*' && gate.scopeId !== scope.scopeId) continue;
      if (priorGateCap === null || VERDICT_RANK[gate.verdict] < VERDICT_RANK[priorGateCap]) {
        priorGateCap = gate.verdict;
      }
    }
    if (priorGateCap !== null && VERDICT_RANK[priorGateCap] < VERDICT_RANK[computedVerdict]) {
      for (const gate of gateList) {
        if ((gate.scopeId === '*' || gate.scopeId === scope.scopeId) && gate.verdict === priorGateCap) {
          appliedGatesForScope.push(gate.gateId);
          appliedGateIds.add(gate.gateId);
        }
      }
      if (priorGateCap === 'NO-GO') {
        addBlocker(scopeState, {
          code: 'prior_gate_no_go',
          area: null,
          gateId: appliedGatesForScope[0],
          reason: `Stricter prior gate(s) ${appliedGatesForScope.join(', ')} cap scope ` +
            `"${scope.scopeId}" at NO-GO; fresh evidence cannot silently lift a prior NO-GO.`,
        });
        verdict = 'NO-GO';
        status = 'blocked';
      } else {
        verdict = 'LIMITED';
        if (computedVerdict === 'GO') status = 'limited';
      }
    }

    const areaReports = [];
    for (const area of VERIFICATION_DOSSIER_AREAS) {
      const areaState = scopeState.areaStates.get(area);
      const areaBlockers = scopeState.blockers.filter((item) => item.area === area);
      const areaPending = scopeState.pending.filter((item) => item.area === area);
      let areaStatus = 'blocked';
      if (areaBlockers.length === 0) {
        if (areaState.reviewStatus !== 'verified') areaStatus = 'pending';
        else if (areaState.evidenceStatus === 'passed') areaStatus = 'verified';
      }
      const issueCodes = [];
      for (const item of areaBlockers) if (!issueCodes.includes(item.code)) issueCodes.push(item.code);
      for (const item of areaPending) if (!issueCodes.includes(item.code)) issueCodes.push(item.code);
      areaReports.push({
        area,
        title: VERIFICATION_DOSSIER_AREA_TITLES[area],
        status: areaStatus,
        evidenceStatus: areaState.evidenceStatus,
        reviewStatus: areaState.reviewStatus,
        evidenceIds: [...areaState.evidenceIds].sort(compareStrings),
        validEvidenceIds: [...areaState.validPassEvidenceIds].sort(compareStrings),
        acceptedAttestationIds: [...areaState.acceptedAttestationIds].sort(compareStrings),
        rejectedAttestationIds: [...areaState.rejectedAttestationIds].sort(compareStrings),
        issueCodes,
      });
    }
    const areaCounts = { verified: 0, pending: 0, blocked: 0 };
    for (const area of areaReports) areaCounts[area.status] += 1;
    scopeReports.push({
      scopeId: scope.scopeId,
      kind: scope.kind,
      capabilityId: scope.capabilityId,
      label: scope.label,
      limited: scope.limited,
      limitations: scope.limitations,
      status,
      verdict,
      computedVerdict,
      priorGateCap,
      appliedPriorGateIds: appliedGatesForScope,
      blockerCodes: [...new Set(scopeState.blockers.map((item) => item.code))],
      pendingCodes: [...new Set(scopeState.pending.map((item) => item.code))],
      areaCounts,
      areas: areaReports,
    });
  }

  // Recompute allBlockers after prior-gate NO-GO blockers were appended: allBlockers
  // is shared by reference with scopeState.blockers, so it is already current.
  const strongestVerdict = scopeReports.reduce(
    (current, scope) => (VERDICT_RANK[scope.verdict] < VERDICT_RANK[current] ? scope.verdict : current),
    'GO',
  );
  let overallStatus = 'verified';
  if (scopeReports.some((scope) => scope.status === 'blocked')) overallStatus = 'blocked';
  else if (scopeReports.some((scope) => scope.status === 'pending')) overallStatus = 'pending';
  else if (scopeReports.some((scope) => scope.status === 'limited')) overallStatus = 'limited';

  const evidenceReport = evidenceList.map((record) => {
    const result = evidenceResults.get(record.evidenceId);
    return { ...record, accepted: result.accepted, codes: result.codes };
  });
  const attestationReport = attestationList.map((record) => {
    const result = attestationResults.get(record.attestationId);
    return { ...record, accepted: result.accepted, rejectionCodes: result.codes };
  });
  const priorGateReport = gateList.map((gate) => ({
    ...gate,
    appliesTo: gate.scopeId === '*'
      ? scopeReports.map((scope) => scope.scopeId)
      : [gate.scopeId],
    applied: appliedGateIds.has(gate.gateId),
  }));

  const countScopes = { pending: 0, blocked: 0, limited: 0, verified: 0 };
  const countVerdicts = { 'NO-GO': 0, LIMITED: 0, GO: 0 };
  const countAreas = { verified: 0, pending: 0, blocked: 0 };
  for (const scope of scopeReports) {
    countScopes[scope.status] += 1;
    countVerdicts[scope.verdict] += 1;
    countAreas.verified += scope.areaCounts.verified;
    countAreas.pending += scope.areaCounts.pending;
    countAreas.blocked += scope.areaCounts.blocked;
  }
  const requiredFindings = findingReport.filter((finding) => finding.requiredRecheck);
  const satisfiedFindings = requiredFindings.filter((finding) => finding.recheckStatus === 'satisfied');
  const counts = {
    scopes: scopeReports.length,
    scopesByStatus: countScopes,
    scopesByVerdict: countVerdicts,
    areasRequired: scopeReports.length * VERIFICATION_DOSSIER_AREAS.length,
    areasVerified: countAreas.verified,
    areasPending: countAreas.pending,
    areasBlocked: countAreas.blocked,
    evidenceRecords: evidenceList.length,
    acceptedEvidenceRecords: evidenceReport.filter((record) => record.accepted).length,
    attestations: attestationList.length,
    acceptedAttestations: attestationReport.filter((record) => record.accepted).length,
    rejectedAttestations: attestationRejections.length,
    blockers: allBlockers.length,
    pending: allPending.length,
    defects: defectReport.length,
    openDefects: defectReport.filter((defect) => defect.status === 'open').length,
    blockingDefects: defectReport.filter((defect) => defect.blocking).length,
    priorFindings: findingReport.length,
    requiredPriorFindings: requiredFindings.length,
    satisfiedPriorFindings: satisfiedFindings.length,
    blockingPriorFindings: requiredFindings.length - satisfiedFindings.length,
    priorGates: gateList.length,
    appliedPriorGates: appliedGateIds.size,
  };

  const kiorly = {
    scopeId: VERIFICATION_DOSSIER_KIORLY_SCOPE_ID,
    label: 'Future restricted Kiorly review',
    state: 'not_authorized',
    verdict: 'NO-GO',
    realAccessAuthorized: false,
    syntheticRehearsalOnly: true,
    syntheticSuccessGrantsAccess: false,
    reasonCode: 'verificationDossier/kiorly-never-authorized',
    reason:
      'No verification evidence — synthetic or otherwise — authorizes real Kiorly access. Kiorly is never a ' +
      'declared scope here; any future Kiorly step requires a separate explicit owner decision and restricted plan.',
  };

  const reportCore = {
    schema: VERIFICATION_DOSSIER_REPORT_SCHEMA,
    version: VERIFICATION_DOSSIER_VERSION,
    dossierId: plan.dossierId,
    planDigest: plan.digest,
    evaluatedAt: now,
    candidate,
    status: overallStatus,
    verdict: strongestVerdict,
    kiorlyAccessAuthorized: false,
    kiorly,
    scopes: scopeReports,
    blockers: allBlockers,
    pending: allPending,
    attestationRejections,
    evidence: evidenceReport,
    attestations: attestationReport,
    defects: defectReport,
    priorFindings: findingReport,
    priorGates: priorGateReport,
    counts,
    boundary: VERIFICATION_DOSSIER_CAPABILITIES,
  };
  const digest = sha256Text(canonicalJson(reportCore));
  return deepFreeze({ ...reportCore, digest });
}

/** SHA-256 over the canonical report without its `digest` field. */
export function digestVerificationDossierReport(report) {
  if (!isPlainObject(report)) fail('verificationDossier/invalid-report', 'report must be a plain object.');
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
export function verifyVerificationDossierReport(report) {
  if (!isPlainObject(report)) {
    return deepFreeze({
      valid: false,
      digest: null,
      expectedDigest: null,
      reason: 'report must be a plain object',
    });
  }
  if (report.schema !== VERIFICATION_DOSSIER_REPORT_SCHEMA) {
    return deepFreeze({
      valid: false,
      digest: null,
      expectedDigest: null,
      reason: `report.schema must be "${VERIFICATION_DOSSIER_REPORT_SCHEMA}"`,
    });
  }
  let expectedDigest;
  try {
    expectedDigest = digestVerificationDossierReport(report);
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
